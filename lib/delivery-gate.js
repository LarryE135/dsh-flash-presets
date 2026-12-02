// 交付门（delivery-gate）：把「验收」从 persona 里的一句话，变成运行时机制。
//
// 为什么需要它：2026-11-08 的三臂实测里，三份实现都在结束语里如实写了「17–19 超时 / 未覆盖」，
// 然后照常交付 —— 说明「要求写清楚」这一层已经到位，缺的是「不达标就不许结束」。
// 10-19 的 C 臂之所以能从 16/19 走到 19/19，靠的正是外部把失败清单回灌进去重跑。
//
// 机制：
//   1. 工具 verify：跑一次验收脚本（默认工作区里的 verify.sh），回传 pass/fail 与尾部输出；
//   2. 回合收尾钩子：工作区里有验收脚本且本轮还没跑过 → 自动跑；不通过就 steer 一条
//      「失败清单 + 不要交付」的消息，同一会话最多补 maxRounds 次；
//   3. system prompt 里只有一行提示，规则文本不长在提示词里。
//
// 关掉：配置 enabled: false，或环境变量 DSH_DELIVERY_GATE=0。
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const name = 'delivery-gate';
export const inject = ['systemPrompt'];

export const Config = z.object({
  /** 总开关；也可用 DSH_DELIVERY_GATE=0 关掉 */
  // 默认关闭：插件卡/插件市场建行时不会带上本包的路由配置，schema 默认值就是唯一防线。
  // 0.3.1 是 true，于是有人装了之后普通对话也被验收门追着跑。
  enabled: z.boolean().default(false),
  /** 验收脚本候选名（按序找第一个存在的）；Windows 先找 verify.ps1，*nix 先找 verify.sh */
  scripts: z.array(z.string()).default(defaultScripts),
  /** 同一会话最多回灌几次 */
  maxRounds: z.number().default(2),
  /** 单次验收的超时（毫秒） */
  timeoutMs: z.number().default(900000),
  /** 回灌消息里引用多少字符的尾部输出 */
  tailChars: z.number().default(1200)
});

// Windows 上通常没有 verify.sh，而 pwsh 也跑不了 bash 脚本：默认候选跟平台走，
// 两个都写了的用户不受影响（按序取第一个存在的）。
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
  // 文档一直写着「或临时设 DSH_DELIVERY_GATE=1」，但代码以前只认 0 —— 设 1 根本不生效。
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

// 一次验收：拿退出码 + 尾部输出。不抛，失败也当数据。
// 三个坑（2026-11-17 审计）：
//   1. 只听 close 会被后台孙进程挂死 —— verify.sh 里跑 "npm run dev &" 时 stdout 管道不关，
//      close 永不触发，而 turn-stopping 是 await 的，整个回合就此卡住。改成听 exit + 排空宽限。
//   2. 只 kill bash 杀不掉孙进程 —— detached 起独立进程组，超时/取消时 kill(-pid)；Windows 在子进程存活时走 taskkill /T /F。
//   3. 输出无上限 —— 结果只用尾部 tailChars，这里按 128 KB 环形保留。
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
    // POSIX：脚本正常退出后清一次 detached 进程组（负 pid 只对同 PGID 生效，不会误杀无关 PID）。
    // Windows：绝对不能在 exit 200ms 后对已死亡 PID 调 taskkill（存在 PID 复用误杀风险）；
    // Windows 杀树只在子进程仍存活时由 killTree() 执行。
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
      // 解释器不存在（Windows 没有 pwsh / Git Bash）时先试下一个候选（如 pwsh → powershell.exe），都没有则跳过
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
  // 不要回落到 process.cwd()：那是宿主进程的启动目录，不是本会话的工作区。
  // 拿不到就返回 null，由调用方跳过验收（宁可少跑一次，也不要在错误目录里跑别人的 verify.sh）。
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

  // 关着的时候一个字都不注入：0.3.1 以前无条件注册，导致关掉交付门的人每次请求仍多出
  // 一段「the verify tool…」的指令（该工具根本不存在，模型只会去调它或编造验收结果）。
  // 宿主 PromptSection 只有 name/order/text（text 可为每次装配求值的 provider），
  // 没有 when 之类的条件字段，所以用 provider 返回空串 —— 空 section 在装配时会被丢掉。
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
