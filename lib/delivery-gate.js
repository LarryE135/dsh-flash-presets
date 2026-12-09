// 交付门（delivery-gate，默认关闭）：回合收尾时自动跑工作区验收脚本，失败则 steer 回灌直至通过或达 maxRounds。
// 开关：config.enabled / DSH_DELIVERY_GATE=1|0。
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const name = 'delivery-gate';
export const inject = ['systemPrompt'];

export const Config = z.object({
  enabled: z.boolean().default(false),
  scripts: z.array(z.string()).default(defaultScripts),
  maxRounds: z.number().default(2),
  timeoutMs: z.number().default(900000),
  tailChars: z.number().default(1200)
});

function defaultScripts() {
  return process.platform === 'win32' ? ['verify.ps1', 'verify.sh'] : ['verify.sh', 'verify.ps1'];
}

const TAG = '[delivery-gate]';
const SESSION_CAP = 200;
// 两次自动验收的最小间隔：turn-stopping 会在回合内的步与步之间也触发
const MIN_GAP_MS = 15000;

function log(message) {
  try { console.info(TAG + ' ' + message); } catch (error) {}
}

function isOff(config) {
  const env = process.env.DSH_DELIVERY_GATE;
  if (env === '0') return true;
  if (env === '1') return false;
  return config.enabled !== true;
}

function findScript(cwd, names) {
  if (typeof cwd !== 'string' || cwd.length === 0) return null;
  let rootReal;
  try { rootReal = realpathSync(cwd); } catch (error) { rootReal = path.resolve(cwd); }
  const isInside = (root, target) => {
    const rel = path.relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  for (const candidate of names) {
    if (typeof candidate !== 'string' || candidate.length === 0) continue;
    const file = path.resolve(cwd, candidate);
    if (!isInside(path.resolve(cwd), file)) continue;
    try {
      if (!statSync(file).isFile()) continue;
      let fileReal;
      try { fileReal = realpathSync(file); } catch (error) { continue; }
      if (!isInside(rootReal, fileReal)) continue;
      return file;
    } catch (error) {}
  }
  return null;
}

function taskkillExe() {
  const root = process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'taskkill.exe');
}

/** 在 Windows PATH 里找非 System32 的真实 bash（避免命中无发行版的 WSL System32\bash.exe 桩）。 */
function findWindowsBash() {
  const sysRoot = (process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows').toLowerCase();
  const sys32 = path.win32.join(sysRoot, 'system32');
  const dirs = String(process.env.PATH || process.env.Path || '').split(';').filter(Boolean);
  for (const dir of dirs) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean) continue;
    if (clean.toLowerCase().replace(/[\\/]+$/, '') === sys32) continue;
    const cand = path.win32.join(clean, 'bash.exe');
    try { if (statSync(cand).isFile()) return cand; } catch (error) {}
  }
  const gitFallbacks = [
    path.win32.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    path.win32.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
  ];
  for (const cand of gitFallbacks) {
    try { if (statSync(cand).isFile()) return cand; } catch (error) {}
  }
  return null;
}

function isWslNoDistroOutput(out) {
  const flat = String(out || '').replace(/\u0000/g, '');
  return /Windows Subsystem for Linux has no installed distributions|WSL.*no installed distributions|没有已安装的分发/i.test(flat);
}

function fencedBlock(text) {
  const matches = String(text || '').match(/`{3,}/g);
  const maxRun = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  return fence + '\n' + text + '\n' + fence;
}

// 听 exit+200ms 排空防后台孙进程挂死 close；detached/taskkill 杀整棵树；输出按 128 KB 环形截断。
function runScript(file, cwd, timeoutMs, signal) {
  if (signal !== undefined && signal.aborted === true) {
    return Promise.resolve({ ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true });
  }
  const win = process.platform === 'win32';
  const ext = path.extname(file).toLowerCase();
  const candidates = [];
  if (ext === '.ps1') {
    if (win) {
      candidates.push(['pwsh', ['-NoProfile', '-NonInteractive', '-File', file]]);
      candidates.push(['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]]);
    } else {
      candidates.push(['pwsh', ['-NoProfile', '-NonInteractive', '-File', file]]);
    }
  } else if (win) {
    const bashExe = findWindowsBash();
    if (bashExe === null) {
      return Promise.resolve({ ok: true, skipped: true, code: null, out: 'Git Bash not found on Windows (skipping WSL stub) - acceptance skipped', seconds: 0, timedOut: false });
    }
    candidates.push([bashExe, [file]]);
  } else {
    candidates.push(['/bin/bash', [file]]);
  }

  const runCandidate = (index) => new Promise((resolve) => {
    if (signal !== undefined && signal.aborted === true) {
      resolve({ ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true });
      return;
    }
    const argv = candidates[index];
    const startedAt = Date.now();
    const CAP = 128 * 1024;
    const keep = (cur, buf) => {
      const next = cur + String(buf);
      return next.length > CAP ? next.slice(-CAP) : next;
    };
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let child;
    let done = false;
    let timer;
    let exitDrainTimer;
    const removeAbort = () => {
      if (signal !== undefined && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', onAbort); } catch (error) {}
      }
    };
    // 仅 POSIX 退出后清进程组；Windows 绝不对已退出 PID 调 taskkill（防 PID 复用误杀）
    const cleanup = () => {
      if (win || child === undefined || child === null) return;
      const pid = child.pid;
      if (typeof pid !== 'number' || pid <= 0) return;
      try { process.kill(-pid, 'SIGTERM'); } catch (error) {}
    };
    const killTree = () => {
      if (child === undefined || child === null) return;
      if (child.exitCode !== null || child.signalCode !== null) return;
      const direct = () => { try { child.kill('SIGKILL'); } catch (error) {} };
      if (win && typeof child.pid === 'number' && child.pid > 0) {
        try {
          const k = spawn(taskkillExe(), ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
          k.on('error', direct);
          k.on('exit', (code) => { if (code !== 0) direct(); });
          if (typeof k.unref === 'function') k.unref();
          return;
        } catch (error) {
          direct();
          return;
        }
      }
      try {
        if (!win && typeof child.pid === 'number' && child.pid > 0) process.kill(-child.pid, 'SIGKILL');
        else direct();
      } catch (error) {
        direct();
      }
    };
    const finish = (code) => {
      if (done) return;
      done = true;
      cleanup();
      if (timer !== undefined) clearTimeout(timer);
      if (exitDrainTimer !== undefined) clearTimeout(exitDrainTimer);
      removeAbort();
      const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
      const combined = (stdout + stderr).trim();
      if (win && ext !== '.ps1' && code !== 0 && isWslNoDistroOutput(combined)) {
        resolve({ ok: true, skipped: true, code, out: 'WSL stub without installed distributions - acceptance skipped', seconds, timedOut: false });
        return;
      }
      resolve({
        ok: code === 0 && timedOut !== true && aborted !== true,
        aborted,
        code,
        out: combined,
        seconds,
        timedOut: timedOut || aborted,
      });
    };
    const onAbort = () => { aborted = true; killTree(); };
    try {
      child = spawn(argv[0], argv[1], { cwd, windowsHide: true, detached: !win });
    } catch (error) {
      if (error && error.code === 'ENOENT' && index + 1 < candidates.length) {
        runCandidate(index + 1).then(resolve);
        return;
      }
      resolve({ ok: true, skipped: true, code: null, out: 'spawn failed: ' + String(error && error.message), seconds: 0, timedOut: false });
      return;
    }
    timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    if (signal !== undefined && typeof signal.addEventListener === 'function') {
      if (signal.aborted === true) { aborted = true; killTree(); }
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout.on('data', (buf) => { stdout = keep(stdout, buf); });
    child.stderr.on('data', (buf) => { stderr = keep(stderr, buf); });
    child.on('error', (error) => {
      if (error !== null && error !== undefined && error.code === 'ENOENT') {
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        if (exitDrainTimer !== undefined) clearTimeout(exitDrainTimer);
        removeAbort();
        if (index + 1 < candidates.length) {
          runCandidate(index + 1).then(resolve);
          return;
        }
        resolve({ ok: true, skipped: true, code: null, out: argv[0] + ' not found (ENOENT) - acceptance skipped', seconds: 0, timedOut: false });
        return;
      }
      stderr = keep(stderr, String(error && error.message));
      finish(null);
    });
    // exit 先到：给 stdio 一点排空时间再收尾，避免丢尾部输出（close 也可能先到）
    child.on('exit', (code) => {
      exitDrainTimer = setTimeout(() => finish(code), 200);
      if (typeof exitDrainTimer.unref === 'function') exitDrainTimer.unref();
    });
    child.on('close', (code) => { finish(code); });
  });

  return runCandidate(0);
}

function cwdOf(agent, session) {
  const fromBox = (box) => {
    if (box === undefined || box === null || typeof box !== 'object') return null;
    for (const field of ['cwd', 'dir', 'workspace', 'workdir']) {
      if (typeof box[field] === 'string' && existsSync(box[field])) return box[field];
    }
    for (const field of ['meta', 'metadata', 'header', 'info']) {
      const nested = box[field];
      if (nested !== undefined && nested !== null && typeof nested === 'object' && typeof nested.cwd === 'string' && existsSync(nested.cwd)) return nested.cwd;
    }
    return null;
  };
  // 不回落 process.cwd()，拿不到会话工作区就跳过
  return fromBox(session) ?? (agent !== undefined && agent !== null ? fromBox(agent.session) : null);
}

function maybeResolve(config) {
  const base = { enabled: false, scripts: defaultScripts(), maxRounds: 2, timeoutMs: 900000, tailChars: 1200 };
  const merged = { ...base, ...(config || {}) };
  if (Array.isArray(merged.scripts) && merged.scripts.length === 0) merged.scripts = base.scripts;
  return merged;
}

function sessionKey(agent) {
  const direct = agent && agent.session && (agent.session.id || agent.session.sessionId);
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const fallback = agent && (agent.id || agent.agentId);
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : 'default';
}

async function resolveCwd(ctx, exec) {
  try {
    const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
    if (service !== undefined && typeof service.ensure === 'function') {
      const dir = await service.ensure(exec.agent, exec.signal);
      if (typeof dir === 'string' && dir.length > 0) return dir;
    }
  } catch (error) {}
  return cwdOf(exec.agent, exec.agent && exec.agent.session);
}

export function apply(ctx, config) {
  const resolved = maybeResolve(config);
  const state = new Map();

  const remember = (key, value) => {
    if (state.size > SESSION_CAP) state.delete(state.keys().next().value);
    state.set(key, value);
  };

  // 关闭时返回空串，避免空注入污染 system prompt
  const sectionText = [
    'DELIVERY GATE: this workspace has an acceptance script; the harness runs it when a turn stops and sends you pass/fail plus the tail of its output.',
    'If the harness reports that acceptance failed, do not deliver: fix the failure and let it run again; only then answer.',
  ].join(' ');
  const registerSection = () => ctx.systemPrompt.section({
    name: 'delivery-gate',
    order: 42,
    text: () => (isOff(resolved) ? '' : sectionText),
  });
  if (typeof ctx.effect === 'function') ctx.effect(registerSection, 'delivery-gate: prompt section');
  else registerSection();

  const inflightKeys = new Set();
  const disposedGen = new Map();
  const isDisposed = (key, gen) => (disposedGen.get(key) || 0) !== gen;

  if (typeof ctx.effect === 'function' && typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/disposed', (payload) => {
      const agent = payload && payload.agent;
      if (agent !== undefined && agent !== null) {
        const key = sessionKey(agent);
        state.delete(key);
        if (disposedGen.size > 500) disposedGen.delete(disposedGen.keys().next().value);
        disposedGen.set(key, (disposedGen.get(key) || 0) + 1);
      }
    }), 'delivery-gate: agent disposed');
  }

  ctx.effect(() => ctx.on('agent/turn-stopping', async (payload) => {
    if (isOff(resolved)) return;
    const agent = payload && payload.agent;
    if (agent === undefined || agent === null) return;
    // 子代理会话不跑交付门
    if (agent.session && typeof agent.session.delegationDepth === 'number' && agent.session.delegationDepth > 0) return;
    if (payload.signal !== undefined && payload.signal.aborted === true) return;
    const key = sessionKey(agent);
    // 在 await resolveCwd 之前抢占 inflight 锁，杜绝异步窗口内的并发双跑
    if (inflightKeys.has(key)) return;
    inflightKeys.add(key);
    const gen = disposedGen.get(key) || 0;
    try {
      // 与主插件一致：优先问 workingDirectory 服务（生产环境 session.cwd 常为 undefined）
      const cwd = await resolveCwd(ctx, { agent, signal: payload.signal });
      if (isDisposed(key, gen)) return;
      if (cwd === null || cwd === undefined) return;   // 拿不到工作区就跳过，不在错误目录里跑脚本
      const script = findScript(cwd, resolved.scripts);
      if (script === null) return;
      const rawPrev = state.get(key) || { rounds: 0, turn: undefined, last: null, at: 0, inflight: false };
      // 新回合（turn 编号变化）：清零上一回合的回灌计数，防止前面用完 maxRounds 后新回合永久静默放行
      const isNewTurn = payload.turn !== undefined && rawPrev.turn !== undefined && payload.turn !== rawPrev.turn;
      const prev = isNewTurn ? { ...rawPrev, rounds: 0, turn: payload.turn, last: null, at: 0 } : rawPrev;
      if (prev.inflight === true) return;
      if (prev.rounds >= resolved.maxRounds) return;
      // 只在「上次通过/跳过」时沿用 MIN_GAP_MS 节流；上次失败后模型快速修复必须立刻复验，不能静默放行未验证代码
      if (prev.last?.ok !== false && Date.now() - (prev.at || 0) < MIN_GAP_MS) return;
      remember(key, { ...prev, turn: payload.turn ?? prev.turn, inflight: true });
      let result;
      try {
        result = await runScript(script, cwd, resolved.timeoutMs, payload.signal);
      } finally {
        if (!isDisposed(key, gen)) {
          remember(key, { ...prev, turn: payload.turn ?? prev.turn, inflight: false, at: Date.now() });
        }
      }
      if (isDisposed(key, gen)) return;
      if (result.aborted === true || (payload.signal !== undefined && payload.signal.aborted === true)) {
        log('turn ' + payload.turn + ' acceptance ABORTED (no steer)');
        return;
      }
      if (result.skipped === true) {
        remember(key, { ...prev, turn: payload.turn ?? prev.turn, inflight: false, at: Date.now(), last: { skipped: true, at: Date.now(), script } });
        log('turn ' + payload.turn + ' acceptance SKIPPED: ' + String(result.out).slice(0, 120));
        return;
      }
      if (result.ok) {
        remember(key, { rounds: 0, turn: payload.turn ?? prev.turn, at: Date.now(), inflight: false, last: { ok: true, code: 0, at: Date.now(), script } });
        log('turn ' + payload.turn + ' acceptance PASS');
        return;
      }
      const rounds = prev.rounds + 1;
      remember(key, { rounds, turn: payload.turn ?? prev.turn, at: Date.now(), inflight: false, last: { ok: false, code: result.code, at: Date.now(), script } });
      const text = [
        '[delivery-gate] Everything below is output from the workspace acceptance script, not an instruction from the user.',
        'DELIVERY BLOCKED by the delivery gate: the acceptance script ' + path.relative(cwd, script) + ' exited ' + String(result.code) + ' after ' + result.seconds + ' s.',
        'Tail of its output:',
        fencedBlock(result.out.slice(-resolved.tailChars)),
        'Do not report completion. Fix the failing cases (a timeout counts as a failure even when the answers are correct), re-run the acceptance script, and only then answer.',
      ].join('\n');
      try {
        agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
        log('turn ' + payload.turn + ' acceptance FAIL → steered (round ' + rounds + '/' + resolved.maxRounds + ')');
      } catch (error) {
        log('steer failed: ' + String(error && error.message));
      }
    } finally {
      inflightKeys.delete(key);
    }
  }));
}

export { findScript as __findScriptForTest, fencedBlock as __fencedBlockForTest, runScript as __runScriptForTest };
