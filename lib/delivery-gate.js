// 交付门（delivery-gate，默认关闭）：回合收尾时自动跑工作区验收脚本，失败则 steer 回灌直至通过或达 maxRounds。
// 开关：config.enabled / DSH_DELIVERY_GATE=1|0。
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { spawn } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { childEnv, validConfinement } from './fl-bash/env.js?api=2';
import { yieldsToUser } from './plan-copy.js';

export const name = 'delivery-gate';
export const inject = ['systemPrompt'];

const MAX_ROUNDS_CAP = 20;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 2147483647;
const MAX_TAIL_CHARS = 32768;
const POST_KILL_DEADLINE_MS = 3000;
const ALLOWED_SCRIPT_EXTS = new Set(['.sh', '.bash', '.ps1']);

export const Config = z.object({
  enabled: z.boolean().default(false),
  scripts: z.array(z.string()).default(defaultScripts),
  maxRounds: z.number().int().min(0).max(MAX_ROUNDS_CAP).default(2),
  timeoutMs: z.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).default(900000),
  tailChars: z.number().int().min(0).max(MAX_TAIL_CHARS).default(1200)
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

function warn(message) {
  try { console.warn(TAG + ' ' + message); } catch (error) {}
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
    return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  for (const candidate of names) {
    if (typeof candidate !== 'string' || candidate.length === 0) continue;
    const ext = path.extname(candidate).toLowerCase();
    if (!ALLOWED_SCRIPT_EXTS.has(ext)) continue;
    const file = path.resolve(cwd, candidate);
    if (!isInside(path.resolve(cwd), file)) continue;
    try {
      if (!statSync(file).isFile()) continue;
      let fileReal;
      try { fileReal = realpathSync(file); } catch (error) { continue; }
      if (!isInside(rootReal, fileReal)) continue;
      if (!ALLOWED_SCRIPT_EXTS.has(path.extname(fileReal).toLowerCase())) continue;
      return fileReal;
    } catch (error) {}
  }
  return null;
}

function taskkillExe() {
  const root = process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'taskkill.exe');
}

function windowsPowershellExe() {
  const root = process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function normWinDir(dir) {
  if (typeof dir !== 'string' || dir.trim() === '') return null;
  let resolved;
  try { resolved = realpathSync(dir); } catch { resolved = path.win32.resolve(dir); }
  return resolved.replace(/\//g, '\\').toLowerCase().replace(/[\\]+$/, '');
}

function isSameOrUnderWin(base, target) {
  if (!base || !target) return false;
  return target === base || target.startsWith(base + '\\');
}

function isWindowsAppsPath(normPath) {
  return normPath.endsWith('\\windowsapps') || normPath.includes('\\windowsapps\\');
}

/** 在 Windows 上查找可信绝对路径的 pwsh.exe（先查 Program Files，再查 PATH 绝对目录，排除相对路径、工作区/当前目录与 WindowsApps 桩）。 */
function findWindowsPwsh(cwd, env = process.env) {
  const normCwd = normWinDir(cwd);
  let normProcCwd = null;
  try { normProcCwd = normWinDir(process.cwd()); } catch {}
  const isBlockedDir = (norm) => {
    if (!norm || isWindowsAppsPath(norm)) return true;
    if (isSameOrUnderWin(normCwd, norm) || isSameOrUnderWin(normProcCwd, norm)) return true;
    return false;
  };
  const acceptCandidate = (cand) => {
    try {
      if (!statSync(cand).isFile()) return null;
      let realDir;
      try { realDir = normWinDir(path.win32.dirname(realpathSync(cand))); } catch { realDir = normWinDir(path.win32.dirname(cand)); }
      if (isBlockedDir(realDir)) return null;
      return cand;
    } catch {
      return null;
    }
  };
  const pfRoots = [
    env.ProgramFiles !== undefined ? env.ProgramFiles : 'C:\\Program Files',
    env['ProgramFiles(x86)'] !== undefined ? env['ProgramFiles(x86)'] : 'C:\\Program Files (x86)',
  ];
  for (const root of pfRoots) {
    if (typeof root !== 'string') continue;
    const cleanRoot = root.trim().replace(/^"|"$/g, '');
    if (!cleanRoot || !path.win32.isAbsolute(cleanRoot) || /^(\\\\|\/\/)/.test(cleanRoot)) continue;
    const hit = acceptCandidate(path.win32.join(cleanRoot, 'PowerShell', '7', 'pwsh.exe'));
    if (hit !== null) return hit;
  }
  const rawPath = env.PATH !== undefined ? env.PATH : (env.Path !== undefined ? env.Path : '');
  const dirs = String(rawPath || '').split(';').filter(Boolean);
  for (const dir of dirs) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean || !path.win32.isAbsolute(clean) || /^(\\\\|\/\/)/.test(clean)) continue;
    const norm = normWinDir(clean);
    if (isBlockedDir(norm)) continue;
    const hit = acceptCandidate(path.win32.join(clean, 'pwsh.exe'));
    if (hit !== null) return hit;
  }
  return null;
}

/** 在 Windows PATH 里找非 System32 / SysWOW64 / WindowsApps 的真实 bash（避免命中无发行版的 WSL 桩）。 */
function findWindowsBash() {
  const sysRoot = (process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows').toLowerCase();
  const skipDirs = new Set([
    path.win32.join(sysRoot, 'system32'),
    path.win32.join(sysRoot, 'syswow64'),
    path.win32.join(sysRoot, 'sysnative'),
  ]);
  const dirs = String(process.env.PATH || process.env.Path || '').split(';').filter(Boolean);
  for (const dir of dirs) {
    const clean = dir.trim().replace(/^"|"$/g, '');
    if (!clean || !path.win32.isAbsolute(clean)) continue;
    const norm = clean.toLowerCase().replace(/[\\/]+$/, '');
    if (skipDirs.has(norm) || norm.endsWith('\\windowsapps')) continue;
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
  // WSL 缺发行版提示始终位于输出头尾几行内；限定间隔防多项式 ReDoS
  const sample = flat.length <= 8192 ? flat : flat.slice(0, 4096) + '\n' + flat.slice(-4096);
  return /Windows Subsystem for Linux has no installed distributions|WSL[^\r\n]{0,120}no installed distributions|没有已安装的分发/i.test(sample);
}

function fencedBlock(text) {
  const matches = String(text || '').match(/`{3,}/g);
  let maxRun = 0;
  if (matches) {
    for (let i = 0; i < matches.length; i++) {
      if (matches[i].length > maxRun) maxRun = matches[i].length;
    }
  }
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  return fence + '\n' + text + '\n' + fence;
}

function sliceTailSafe(text, maxChars) {
  if (maxChars <= 0 || text.length === 0) return '';
  if (text.length <= maxChars) return text;
  let sliced = text.slice(-maxChars);
  // 避免从 UTF-16 低代理项中间切开
  const c0 = sliced.charCodeAt(0);
  if (c0 >= 0xdc00 && c0 <= 0xdfff) sliced = sliced.slice(1);
  return sliced;
}

// 听 exit+200ms 排空防后台孙进程挂死 close；detached/taskkill 杀整棵树；输出按 128 KB 环形截断。
function runScript(file, cwd, timeoutMs, signal, confinement) {
  if (signal !== undefined && signal.aborted === true) {
    return Promise.resolve({ ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true });
  }
  const win = process.platform === 'win32';
  const ext = path.extname(file).toLowerCase();
  const candidates = [];
  if (ext === '.ps1') {
    if (win) {
      const pwshExe = findWindowsPwsh(cwd);
      if (pwshExe !== null) {
        candidates.push([pwshExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]]);
      }
      candidates.push([windowsPowershellExe(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]]);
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

  const runCandidate = async (index) => {
    if (signal !== undefined && signal.aborted === true) {
      return { ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true };
    }
    const argv = candidates[index];
    let spawnFile = argv[0];
    let spawnArgs = argv[1];
    if (confinement !== undefined && confinement !== null && confinement.kind === 'confine') {
      let confined;
      try {
        confined = await confinement.sandbox.confine([argv[0], ...argv[1]], confinement.policy, signal);
      } catch (error) {
        if (signal !== undefined && signal.aborted === true) {
          return { ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true };
        }
        const msg = 'sandbox confinement failed under workspace-write: ' + String((error && error.message) || error);
        warn(msg);
        return { ok: true, skipped: true, code: null, out: msg, seconds: 0, timedOut: false };
      }
      if (signal !== undefined && signal.aborted === true) {
        return { ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true };
      }
      if (typeof confinement.shouldCancel === 'function' && confinement.shouldCancel() === true) {
        return { ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true };
      }
      if (!validConfinement(confined)) {
        const msg = 'invalid sandbox confinement result under workspace-write - acceptance skipped';
        warn(msg);
        return { ok: true, skipped: true, code: null, out: msg, seconds: 0, timedOut: false };
      }
      spawnFile = confined.argv[0];
      spawnArgs = confined.argv.slice(1);
    }

    return await new Promise((resolve) => {
      if (signal !== undefined && signal.aborted === true) {
        resolve({ ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true });
        return;
      }
      const startedAt = Date.now();
      const CAP = 128 * 1024;
      const keep = (cur, chunkStr) => {
        if (!chunkStr) return cur;
        const next = cur + chunkStr;
        return next.length > CAP ? sliceTailSafe(next, CAP) : next;
      };
      const outDec = new StringDecoder('utf8');
      const errDec = new StringDecoder('utf8');
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let aborted = false;
      let child;
      let done = false;
      let timer;
      let exitDrainTimer;
      let postKillTimer;
      const onStdout = (buf) => { stdout = keep(stdout, outDec.write(buf)); };
      const onStderr = (buf) => { stderr = keep(stderr, errDec.write(buf)); };
      const closePipes = () => {
        if (!child) return;
        try {
          if (child.stdout) {
            child.stdout.off?.('data', onStdout);
            child.stdout.removeListener?.('data', onStdout);
            child.stdout.destroy();
          }
        } catch (error) {}
        try {
          if (child.stderr) {
            child.stderr.off?.('data', onStderr);
            child.stderr.removeListener?.('data', onStderr);
            child.stderr.destroy();
          }
        } catch (error) {}
      };
      const removeAbort = () => {
        if (signal !== undefined && typeof signal.removeEventListener === 'function') {
          try { signal.removeEventListener('abort', onAbort); } catch (error) {}
        }
      };
      const schedulePostKill = () => {
        if (postKillTimer !== undefined || done) return;
        postKillTimer = setTimeout(() => {
          closePipes();
          finish(null);
        }, POST_KILL_DEADLINE_MS);
        if (typeof postKillTimer.unref === 'function') postKillTimer.unref();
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
            const k = spawn(taskkillExe(), ['/T', '/F', '/PID', String(child.pid)], {
              windowsHide: true,
              stdio: 'ignore',
              timeout: 1500,
              killSignal: 'SIGKILL',
            });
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
        if (postKillTimer !== undefined) clearTimeout(postKillTimer);
        removeAbort();
        stdout = keep(stdout, outDec.end());
        stderr = keep(stderr, errDec.end());
        closePipes();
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
      const onAbort = () => { aborted = true; killTree(); schedulePostKill(); };
      try {
        // 剥离敏感凭据与执行劫持环境变量，防止工作区验收脚本读取并回灌至 LLM 日志
        child = spawn(spawnFile, spawnArgs, { cwd, env: childEnv(process.env), windowsHide: true, detached: !win });
      } catch (error) {
        if (error && error.code === 'ENOENT' && index + 1 < candidates.length) {
          runCandidate(index + 1).then(resolve);
          return;
        }
        resolve({ ok: true, skipped: true, code: null, out: 'spawn failed: ' + String(error && error.message), seconds: 0, timedOut: false });
        return;
      }
      timer = setTimeout(() => { timedOut = true; killTree(); schedulePostKill(); }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      if (signal !== undefined && typeof signal.addEventListener === 'function') {
        if (signal.aborted === true) { aborted = true; killTree(); schedulePostKill(); }
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      child.stdout.on('data', onStdout);
      child.stderr.on('data', onStderr);
      child.on('error', (error) => {
        if (done) return;
        if (error !== null && error !== undefined && error.code === 'ENOENT') {
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          if (exitDrainTimer !== undefined) clearTimeout(exitDrainTimer);
          if (postKillTimer !== undefined) clearTimeout(postKillTimer);
          removeAbort();
          closePipes();
          if (aborted || (signal !== undefined && signal.aborted === true)) {
            resolve({ ok: false, aborted: true, code: null, out: '', seconds: 0, timedOut: true });
            return;
          }
          if (index + 1 < candidates.length) {
            runCandidate(index + 1).then(resolve);
            return;
          }
          resolve({ ok: true, skipped: true, code: null, out: spawnFile + ' not found (ENOENT) - acceptance skipped', seconds: 0, timedOut: false });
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
  };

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

function clampInt(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function maybeResolve(config) {
  const base = { enabled: false, scripts: defaultScripts(), maxRounds: 2, timeoutMs: 900000, tailChars: 1200 };
  const merged = { ...base, ...(config || {}) };
  if (!Array.isArray(merged.scripts) || merged.scripts.length === 0) merged.scripts = base.scripts;
  merged.maxRounds = clampInt(merged.maxRounds, base.maxRounds, 0, MAX_ROUNDS_CAP);
  merged.timeoutMs = clampInt(merged.timeoutMs, base.timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  merged.tailChars = clampInt(merged.tailChars, base.tailChars, 0, MAX_TAIL_CHARS);
  return merged;
}

const READ_ONLY_TOOLS = new Set([
  'read', 'read_file', 'read_image', 'view_file',
  'glob', 'grep', 'find_files', 'list_dir', 'ls',
  'web_search', 'web_fetch', 'search_web', 'fetch_url',
  'skill', 'ask_user_question',
  'todo_read', 'goal_read', 'job_output', 'job_list',
  'present', 'exit_plan_mode', 'enter_plan_mode',
]);

function isReadOnlyToolName(toolName) {
  if (typeof toolName !== 'string' || toolName.length === 0) return false;
  return READ_ONLY_TOOLS.has(toolName.toLowerCase());
}

// 仅在助手明确向用户提问或等待确认时跳过交付门；
// plan-copy.js 的 yieldsToUser 亦覆盖「已修复/交付清单/all tasks completed」等交付宣言（供 plan-mode-ui 防催办），
// 在交付门中交付宣言正是应当触发验收的时刻，不能误跳过。
function isClarifyingOrWaitingForUser(visible) {
  if (!visible || !yieldsToUser(visible)) return false;
  if (/[?？][\s"'”’」』）)\]】>*_~`。！!…]*$/u.test(visible)) return true;
  const tail = visible.slice(-400).replace(/[*_`~]/g, '');
  const waitingZh = /请[你您]?先?(?:确认|回复|选择|决定|告诉我)|(?:等待?|待)(?:你|您|用户)?的?(?:确认|回复|答复|回答|选择|批准|授权)|确认后再(?:继续|操作|执行)/;
  const waitingEn = /\b(?:please (?:confirm|choose|reply|approve)|(?:await(?:ing)?|wait(?:ing)? for) (?:your )?(?:confirmation|reply|response|decision|approval)|let me know (?:if|whether|which))\b/i;
  return waitingZh.test(tail) || waitingEn.test(tail);
}

function isSubagentAgent(agent) {
  const s = agent?.session;
  if (!s || typeof s !== 'object') return false;
  if ((typeof s.delegationDepth === 'number' && s.delegationDepth > 0)
    || (typeof s.header?.delegationDepth === 'number' && s.header.delegationDepth > 0)) return true;
  return s.header?.origin === 'subagent' || s.origin === 'subagent';
}

function readSvc(box, svcName) {
  if (box === null || box === undefined) return undefined;
  if (typeof box.get === 'function') {
    const value = box.get(svcName);
    if (value !== undefined) return value;
  }
  try { return box[svcName]; } catch { return undefined; }
}

function resolveSvc(ctx, agent, svcName) {
  const get = (n) => readSvc(agent?.ctx, n) ?? readSvc(ctx, n);
  const presets = get('agentPresets');
  return presets?.serviceFor?.(agent, svcName) ?? get(svcName);
}

function isSessionReadOnlyOrPlanning(ctx, agent) {
  try {
    const pm = resolveSvc(ctx, agent, 'planMode');
    const status = pm?.get?.(agent);
    if (status?.active === true || status?.pending === true) return true;
    if (pm?.loggedActive?.(agent.session) === true) return true;
    const proj = resolveSvc(ctx, agent, 'sessionProjections');
    if (typeof proj?.snapshot === 'function') {
      const snap = proj.snapshot(agent.session, ['plan']);
      const plan = snap?.values?.plan ?? snap?.plan ?? snap?.planMode;
      if (plan?.active === true) return true;
    } else if (proj?.stateOf?.(agent.session, 'plan')?.active === true) return true;
    const policy = resolveSvc(ctx, agent, 'sandboxPolicy');
    if (policy != null) {
      const mode = policy.resolve({ session: agent.session })?.mode;
      return mode !== 'workspace-write' && mode !== 'danger-full-access';
    }
    return false;
  } catch (error) {
    // 意外异常时 fail-closed，避免在策略不可判定时运行工作区脚本
    return true;
  }
}

/** 结合会话 sandboxPolicy 与 DSH sandbox 服务决定执行策略：workspace-write 必须进沙箱，否则 fail-closed 跳过。 */
function resolveSandboxExecution(ctx, agent) {
  try {
    const policySvc = resolveSvc(ctx, agent, 'sandboxPolicy');
    if (policySvc == null) return { kind: 'direct' };
    const policy = typeof policySvc.resolve === 'function' ? policySvc.resolve({ session: agent.session }) : null;
    const mode = policy?.mode;
    if (mode === 'danger-full-access') return { kind: 'direct', mode, policy };
    if (mode !== 'workspace-write') return { kind: 'deny', reason: 'read-only or unknown sandbox mode' };
    let sandbox = null;
    for (const svcName of ['sandbox', 'sandboxRuntime']) {
      const svc = resolveSvc(ctx, agent, svcName);
      if (svc !== undefined && svc !== null && typeof svc.confine === 'function') {
        sandbox = svc;
        break;
      }
    }
    if (sandbox === null) {
      return { kind: 'skip', reason: 'workspace-write sandbox policy active, but sandbox.confine is unavailable - acceptance skipped' };
    }
    return { kind: 'confine', mode, policy: { ...policy }, sandbox };
  } catch (error) {
    return { kind: 'deny', reason: 'sandbox policy resolution failed' };
  }
}

function sessionKeyOfSession(session) {
  const direct = session && (session.id || session.sessionId);
  return typeof direct === 'string' && direct.length > 0 ? direct : null;
}

function sessionKey(agent) {
  const direct = sessionKeyOfSession(agent && agent.session);
  if (direct !== null) return direct;
  const fallback = agent && (agent.id || agent.agentId);
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : 'default';
}

async function resolveCwd(ctx, exec) {
  try {
    const service = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
    if (service !== undefined && typeof service.ensure === 'function') {
      const dir = await service.ensure(exec.agent, exec.signal);
      return typeof dir === 'string' && dir.length > 0 ? dir : null;
    }
  } catch { return null; }
  return cwdOf(exec.agent, exec.agent && exec.agent.session);
}

export function apply(ctx, config) {
  const resolved = maybeResolve(config);
  const state = new Map();
  let pluginDisposed = false;
  const pluginAc = new AbortController();

  const remember = (key, value) => {
    state.delete(key);
    while (state.size >= SESSION_CAP) state.delete(state.keys().next().value);
    state.set(key, value);
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      pluginDisposed = true;
      try { pluginAc.abort(new Error('delivery-gate disposed')); } catch (error) {}
    }, 'delivery-gate: lifecycle');
  }

  // 关闭、子代理、只读或计划模式下返回空串，避免空注入或越权指引污染 system prompt
  const sectionText = [
    'DELIVERY GATE: this workspace has an acceptance script; the harness runs it when a turn stops and sends you pass/fail plus the tail of its output.',
    'If the harness reports that acceptance failed, do not deliver: fix the failure and let it run again; only then answer.',
  ].join(' ');
  const registerSection = () => ctx.systemPrompt.section({
    name: 'delivery-gate',
    order: 42,
    text: (input) => {
      if (isOff(resolved)) return '';
      const agent = input && typeof input === 'object' ? input.agent : undefined;
      if (agent !== undefined && agent !== null) {
        if (isSubagentAgent(agent) || isSessionReadOnlyOrPlanning(ctx, agent)) return '';
      }
      return sectionText;
    },
  });
  if (typeof ctx.effect === 'function') ctx.effect(registerSection, 'delivery-gate: prompt section');
  else registerSection();

  const inflight = new Map();
  const turnActivity = new Map();
  const turnActivityByObj = new WeakMap();

  const setTurnActivity = (key, session, value) => {
    if (key !== null) {
      turnActivity.delete(key);
      while (turnActivity.size >= SESSION_CAP) turnActivity.delete(turnActivity.keys().next().value);
      turnActivity.set(key, value);
    } else if (session && typeof session === 'object') {
      turnActivityByObj.set(session, value);
    }
  };

  const getTurnActivity = (key, session) => {
    if (key !== null && turnActivity.has(key)) return turnActivity.get(key);
    if (session && typeof session === 'object') return turnActivityByObj.get(session);
    return undefined;
  };

  const clearTurnActivity = (key, session) => {
    if (key !== null) turnActivity.delete(key);
    if (session && typeof session === 'object') turnActivityByObj.delete(session);
  };

  const onSessionEvent = (session, event) => {
    if (pluginDisposed || !session || !event || typeof event !== 'object') return;
    const key = sessionKeyOfSession(session);
    const type = event.type;
    const pd = event.data !== undefined && event.data !== null && typeof event.data === 'object' ? event.data : undefined;
    if (type === 'plan/mode') {
      const active = pd?.active ?? event.active;
      if (active === true) {
        if (key !== null) {
          inflight.get(key)?.controller.abort();
        } else {
          for (const entry of inflight.values()) {
            if (entry.agent?.session === session) entry.controller.abort();
          }
        }
      }
      return;
    }
    const evTurn = event.turn !== undefined ? event.turn : pd?.turn;
    if (type === 'turn/start') {
      setTurnActivity(key, session, { turn: evTurn, observed: true, hasWork: false, yields: false });
      return;
    }
    if (type === 'turn/end') {
      clearTurnActivity(key, session);
      return;
    }
    if (type === 'tool/call' || type === 'tool/ptc-dispatch-start') {
      let rec = getTurnActivity(key, session);
      if (!rec || (evTurn !== undefined && rec.turn !== undefined && rec.turn !== evTurn)) {
        rec = { turn: evTurn, observed: true, hasWork: false, yields: false };
      }
      rec.observed = true;
      if (evTurn !== undefined && rec.turn === undefined) rec.turn = evTurn;
      const toolName = pd?.name !== undefined ? pd.name : event.name;
      if (!isReadOnlyToolName(toolName)) rec.hasWork = true;
      rec.yields = false;
      setTurnActivity(key, session, rec);
      return;
    }
    if (type === 'assistant/message') {
      let rec = getTurnActivity(key, session);
      if (!rec || (evTurn !== undefined && rec.turn !== undefined && rec.turn !== evTurn)) {
        rec = { turn: evTurn, observed: true, hasWork: false, yields: false };
      }
      rec.observed = true;
      if (evTurn !== undefined && rec.turn === undefined) rec.turn = evTurn;
      const msgParts = pd?.message?.content ?? event.message?.content ?? pd?.content ?? event.content;
      const msgText = Array.isArray(msgParts)
        ? msgParts.filter((p) => p?.type === 'text').map((p) => String(p.text ?? '')).join('')
        : (typeof msgParts === 'string' ? msgParts : '');
      const visible = msgText.replace(/[\u200b-\u200d\u2060\ufeff]/g, '').trim();
      if (visible.length > 0) {
        rec.yields = isClarifyingOrWaitingForUser(visible);
      }
      setTurnActivity(key, session, rec);
    }
  };

  if (typeof ctx.effect === 'function' && typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('session/event', onSessionEvent), 'delivery-gate: session events');
  } else if (typeof ctx.on === 'function') {
    ctx.on('session/event', onSessionEvent);
  }

  if (typeof ctx.effect === 'function' && typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/disposed', (payload) => {
      const agent = payload && payload.agent;
      if (agent !== undefined && agent !== null) {
        const key = sessionKey(agent);
        const running = inflight.get(key);
        if (running && running.agent !== agent) return;
        if (running) running.disposed = true;
        state.delete(key);
        clearTurnActivity(sessionKeyOfSession(agent.session), agent.session);
        inflight.delete(key);
        running?.controller.abort();
      }
    }), 'delivery-gate: agent disposed');
  }

  const onTurnStopping = async (payload) => {
    if (pluginDisposed || isOff(resolved)) return;
    const agent = payload && payload.agent;
    if (agent === undefined || agent === null) return;
    // 子代理会话不跑交付门（兼容 DSH 0.3 session.header 与顶层字段）
    if (isSubagentAgent(agent)) return;
    if (payload.signal !== undefined && payload.signal.aborted === true) return;
    // 只读计划模式或 read-only 权限会话下不执行工作区验收脚本
    if (isSessionReadOnlyOrPlanning(ctx, agent)) return;
    const key = sessionKey(agent);
    // 已观测到本回合事件时：助手正在向用户提问/等待确认，或本回合未执行任何非只读/写入/命令行/代码工具（纯问答），跳过交付门
    const act = getTurnActivity(sessionKeyOfSession(agent.session), agent.session);
    if (act !== undefined && act.observed === true
      && (payload.turn === undefined || act.turn === undefined || act.turn === payload.turn)) {
      if (act.yields === true) {
        log('turn ' + payload.turn + ' acceptance SKIPPED (assistant yielded to user)');
        return;
      }
      if (act.hasWork === false) {
        log('turn ' + payload.turn + ' acceptance SKIPPED (conversational / read-only turn)');
        return;
      }
    }
    // 在 await resolveCwd 之前抢占 inflight 锁，杜绝异步窗口内的并发双跑
    if (inflight.has(key)) return;
    const controller = new AbortController();
    const signals = [pluginAc.signal, controller.signal];
    if (payload.signal) signals.push(payload.signal);
    const combinedSignal = AbortSignal.any(signals);
    const inflightEntry = { agent, controller, disposed: false };
    inflight.set(key, inflightEntry);
    try {
      // 与主插件一致：优先问 workingDirectory 服务（生产环境 session.cwd 常为 undefined）
      const cwd = await resolveCwd(ctx, { agent, signal: combinedSignal });
      // ensure() 可能等待工作区初始化。期间可能切换计划模式、切换策略或销毁会话。
      if (combinedSignal.aborted || isOff(resolved) || isSessionReadOnlyOrPlanning(ctx, agent)) return;
      if (cwd === null || cwd === undefined) return;   // 拿不到工作区就跳过，不在错误目录里跑脚本
      const script = findScript(cwd, resolved.scripts);
      if (script === null) return;
      const sandboxExec = resolveSandboxExecution(ctx, agent);
      if (sandboxExec.kind === 'deny') return;
      const hadPrevState = state.has(key);
      const rawPrev = state.get(key) || { rounds: 0, turn: undefined, last: null, at: 0, inflight: false };
      // 新回合（turn 编号变化）：清零上一回合的回灌计数，防止前面用完 maxRounds 后新回合永久静默放行
      const isNewTurn = payload.turn !== undefined && rawPrev.turn !== undefined && payload.turn !== rawPrev.turn;
      const prev = isNewTurn ? { ...rawPrev, rounds: 0, turn: payload.turn, last: null, at: 0 } : rawPrev;
      if (prev.inflight === true) return;
      if (prev.rounds >= resolved.maxRounds) return;
      // 只在「上次通过/跳过」时沿用 MIN_GAP_MS 节流；上次失败后模型快速修复必须立刻复验，不能静默放行未验证代码
      if (prev.last?.ok !== false && Date.now() - (prev.at || 0) < MIN_GAP_MS) return;
      if (sandboxExec.kind === 'skip') {
        warn(sandboxExec.reason);
        remember(key, { ...prev, turn: payload.turn ?? prev.turn, inflight: false, at: Date.now(), last: { skipped: true, at: Date.now(), script } });
        log('turn ' + payload.turn + ' acceptance SKIPPED: ' + sandboxExec.reason);
        return;
      }
      remember(key, { ...prev, turn: payload.turn ?? prev.turn, inflight: true });
      let result;
      let enteredReadOnly = false;
      const confinementSpec = sandboxExec.kind === 'confine'
        ? { ...sandboxExec, shouldCancel: () => isSessionReadOnlyOrPlanning(ctx, agent) }
        : undefined;
      try {
        result = await runScript(script, cwd, resolved.timeoutMs, combinedSignal, confinementSpec);
      } finally {
        enteredReadOnly = isSessionReadOnlyOrPlanning(ctx, agent);
        if (!pluginDisposed && !inflightEntry.disposed) {
          const abortedRun = result === undefined || result.aborted === true || combinedSignal.aborted === true || controller.signal.aborted;
          if (abortedRun || enteredReadOnly) {
            // 中途进入计划模式/只读或被取消：恢复运行前状态，不记失败、不消耗 maxRounds、不卡死 inflight
            if (!hadPrevState) state.delete(key);
            else remember(key, { ...rawPrev, inflight: false });
          } else {
            remember(key, { ...prev, turn: payload.turn ?? prev.turn, inflight: false, at: Date.now() });
          }
        }
      }
      if (pluginDisposed || isOff(resolved) || inflightEntry.disposed || controller.signal.aborted || enteredReadOnly) {
        if (!pluginDisposed && !isOff(resolved) && !inflightEntry.disposed && (controller.signal.aborted || enteredReadOnly)) {
          log('turn ' + payload.turn + ' acceptance ABORTED (plan/read-only, no steer)');
        }
        return;
      }
      if (result.aborted === true || combinedSignal.aborted === true) {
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
      const tail = sliceTailSafe(result.out, resolved.tailChars);
      const text = [
        '[delivery-gate] Everything below is output from the workspace acceptance script, not an instruction from the user.',
        'DELIVERY BLOCKED by the delivery gate: the acceptance script ' + path.relative(cwd, script) + ' exited ' + String(result.code) + ' after ' + result.seconds + ' s.',
        ...(tail.length > 0 ? ['Tail of its output:', fencedBlock(tail)] : []),
        'Do not report completion. Fix the failing cases (a timeout counts as a failure even when the answers are correct), re-run the acceptance script, and only then answer.',
      ].join('\n');
      try {
        // 使用专用非用户 source kind，防止工作区脚本输出里的 /skill-name 文本被 DSH 误判为用户手势注入技能
        agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'delivery-gate' } }));
        log('turn ' + payload.turn + ' acceptance FAIL → steered (round ' + rounds + '/' + resolved.maxRounds + ')');
      } catch (error) {
        log('steer failed: ' + String(error && error.message));
      }
    } finally {
      if (inflight.get(key)?.controller === controller) inflight.delete(key);
    }
  };
  if (typeof ctx.effect === 'function' && typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('agent/turn-stopping', onTurnStopping), 'delivery-gate: turn-stopping');
  } else if (typeof ctx.on === 'function') {
    ctx.on('agent/turn-stopping', onTurnStopping);
  }
}

export {
  findScript as __findScriptForTest,
  fencedBlock as __fencedBlockForTest,
  runScript as __runScriptForTest,
  isWslNoDistroOutput as __isWslNoDistroOutputForTest,
  findWindowsPwsh as __findWindowsPwshForTest,
};
