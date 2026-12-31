// Windows 上 `npm i -g @deepseek-ai/dsh` 装出来的是 dsh.cmd（没有 dsh.exe）：
//   execFileSync('dsh', …)     → 不走 shell，不做 PATHEXT 解析 → ENOENT
//   execFileSync('dsh.cmd', …) → 撞上 Node 的 CVE-2024-27980 修复 → EINVAL
// 唯一可行：先按 PATH/PATHEXT 解析出真实 shim，.cmd/.bat 交给 shell 并自己加引号。
// 这是 issue #23 的统一修法：7 处调用点都走这里，不要再各写一遍。
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

const IS_WIN = process.platform === 'win32';
const WIN_NAMES = ['dsh.exe', 'dsh.cmd', 'dsh.bat'];

function executableOnPosix(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

function pathDirs(env = process.env) {
  const src = env && typeof env === 'object' ? env : process.env;
  return (src.PATH || src.Path || '')
    .split(delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);
}

function isRegularFile(file) {
  try { return statSync(file).isFile(); } catch { return false; }
}

// 解析出要执行的命令形态：
//   POSIX  → PATH 里第一个可执行的 dsh（拿绝对路径，找不到就交给 shell 兜底）
//   Windows→ 按 PATH 目录优先、同目录内按 dsh.exe / dsh.cmd / dsh.bat 顺序解析；.cmd/.bat 必须走 shell（CVE-2024-27980）
export function resolveDsh(env = process.env) {
  const dirs = pathDirs(env);
  if (!IS_WIN) {
    for (const dir of dirs) {
      const candidate = join(dir, 'dsh');
      if (executableOnPosix(candidate)) return { file: candidate, shell: false, how: 'path' };
    }
    return { file: 'dsh', shell: false, how: 'path-fallback' };
  }
  for (const dir of dirs) {
    for (const name of WIN_NAMES) {
      const candidate = join(dir, name);
      if (isRegularFile(candidate)) return { file: candidate, shell: /\.(cmd|bat)$/i.test(name), how: 'pathext' };
    }
  }
  return { file: 'dsh', shell: true, how: 'shell-fallback' };
}

export const quoteWin = (value) => {
  const s = String(value);
  if (/[\r\n\0]/.test(s)) throw new Error('quoteWin: argument cannot contain CR, LF or NUL');
  if (s.length === 0) return '""';
  if (!/[\s"&|<>^()%!,;=]/.test(s)) return s;
  // cmd.exe 不认 \"，用 "" 保证双引号成对闭合（&|<>^ 等不会落到引号外被 cmd.exe 执行），
  // 同时兼顾 CommandLineToArgvW 反斜杠倍增与 % 展开隔离。
  return '"'
    + s.replace(/(\\*)"/g, '$1$1""')
      .replace(/(\\+)$/, '$1$1')
      .replace(/(\\*)(%)/g, '$1$1"^%"')
    + '"';
};

// 与 execFileSync 同签名（第一个参数是参数数组，不是命令）。
export function runDsh(args, options = {}) {
  const { file, shell } = resolveDsh(options.env);
  const opts = { encoding: 'utf8', ...options };
  if (!shell) return execFileSync(file, args, opts);
  const line = [quoteWin(file), ...args.map(quoteWin)].join(' ');
  return execFileSync(line, { ...opts, shell: true });
}

// 需要同时拿到 stdout 和 stderr 时用它（execFileSync 只回 stdout，而 dsh 的
// 「disabling profile plugin row …」告警只写在 stderr 上）。返回 { status, stdout, stderr }，不抛。
export function runDshCapture(args, options = {}) {
  const { file, shell } = resolveDsh(options.env);
  const opts = { encoding: 'utf8', ...options };
  if (!shell) return spawnSync(file, args, opts);
  const line = [quoteWin(file), ...args.map(quoteWin)].join(' ');
  return spawnSync(line, { ...opts, shell: true });
}

// 只想知道「CLI 在不在、能不能调起来」时用它：拿不到就返回 null，不抛。
export function tryDshVersion(options = {}) {
  try {
    const raw = runDsh(['--version'], { stdio: ['ignore', 'pipe', 'ignore'], ...options }).trim();
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return lines.length > 0 ? lines[lines.length - 1] : null;
  } catch {
    return null;
  }
}

// 未安装与导出失败是不同结果。CLI 已被定位后，超时、非零退出和空输出都不能转成离线成功。
export function dumpConfig(profile, { home, timeout = 120000 } = {}) {
  if (resolveDsh().how.endsWith('-fallback'))
    throw Object.assign(new Error('未安装 dsh CLI'), { code: 'DSH_NOT_FOUND' });
  const result = runDshCapture(['--profile', profile, '--dump-config'], {
    timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    env: home ? { ...process.env, DSH_HOME: home } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0 || !result.stdout?.trim())
    throw new Error('dsh --dump-config 失败（' + (result.error?.code ?? result.signal ??
      (result.status === 0 ? '输出为空' : '退出码 ' + result.status)) + '）');
  return result.stdout;
}
