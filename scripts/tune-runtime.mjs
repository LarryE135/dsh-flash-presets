#!/usr/bin/env node
/**
 * 检查只读并发组件；仅在显式 --apply 时为 profile 选择常驻 PTC。
 *
 *   B  可选 PTC 常驻运行时：cordis.patch.yml 里 ptc-runtime.executionMode = persistent-in-memory
 *   A  只读并发：检查插件提供的 glob / grep 并发标记模块，不改宿主
 *
 *   node scripts/tune-runtime.mjs                 # = --check，只报告，不改文件
 *   node scripts/tune-runtime.mjs --revert --profile web  # 撤销托管的常驻覆盖
 *   node scripts/tune-runtime.mjs --apply --profile web
 *
 * 退出码：0 正常（常驻可选）；1 操作失败或已安装的并发组件不完整；2 参数或环境问题。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { runDshCapture, tryDshVersion } from './lib/run-dsh.mjs';
const A = process.argv.slice(2);
const APPLY = A.includes('--apply');
const REVERT = A.includes('--revert');
// --no-backup：安装器卸载时已经整份备份过补丁文件，撤块不必再留一份 .bak-tune-*
// （否则每装一次就多两个备份文件，永久累积）。
const NO_BACKUP = A.includes('--no-backup');
// --check 是默认行为（只体检不落盘）的显式写法：用法行一直写着它，但以前会被当成未知参数拒绝。
const CHECK = A.includes('--check');
if (CHECK && (APPLY || REVERT)) { console.error('--check 不能与 --apply / --revert 同时使用'); process.exit(2); }
// 不认识的参数直接报错退出：`-Profile web`（PowerShell 写法）曾被静默忽略，
// 于是 --apply 落到了每一个 profile 上（第三轮审计 R2-2）。
{
  const KNOWN = new Set(['--check', '--apply', '--revert', '--profile', '--no-backup']);
  const stray = [];
  for (let i = 0; i < A.length; i++) {
    if (A[i] === '--profile') { i++; continue; }
    if (!KNOWN.has(A[i])) stray.push(A[i]);
  }
  if (stray.length) {
    console.error('不认识的参数：' + stray.join(' ') + String.fromCharCode(10)
      + '用法：node scripts/tune-runtime.mjs [--check] [--apply | --revert] [--profile <名称>]');
    process.exit(2);
  }
}
// 只有显式 --profile 才收窄；环境里的 DSH_PROFILE 不参与，否则默认只查一个 profile 很坑。
const only = (() => {
  const i = A.indexOf('--profile');
  if (i < 0) return null;
  const v = A[i + 1];
  // 漏写值（或紧跟另一个开关）时，绝不能当成「所有 profile」：那会一次改掉全部 profile。
  if (v === undefined || v === '' || String(v).startsWith('--')) {
    console.error('--profile 需要一个值，例如 --profile web；只写 --profile 会作用于全部 profile，已中止。');
    process.exit(2);
  }
  return v;
})();

// 尊重 DSH_HOME：隔离环境（DSH_HOME=/tmp/x）里跑安装器时不能去改真实的 ~/.dsh。
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const ROOT = path.join(DSH_HOME, 'profiles');
const FS_PKG = path.join('node_modules', '@deepseek-ai', 'dsh-tool-fs-search', 'lib', 'index.js'); // 旧落点，仅留作历史参考

function semverAtLeast(version, min) {
  const parse = (v) => String(v).split('.').map((x) => Number.parseInt(x, 10) || 0);
  const a = parse(version);
  const b = parse(min);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return true;
}
const MARK = '# >>> tune-runtime: PTC 常驻运行时';
const MARK_END = '# <<< tune-runtime <<<';
const BLOCK = `
${MARK}
# 显式启用常驻 PTC；旧版 REPL 跨调用保留顶层变量，同名声明可能报错。
- id: ptc-runtime
  config:
    executionMode: persistent-in-memory
${MARK_END}
`;

function writeAtomic(file, content) {
  const tmp = file + '.tmp.' + process.pid + '.' + Date.now();
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function backup(file) {
  if (NO_BACKUP) return null;
  // 目标不存在就别备份：多 profile 循环里一个没有 cordis.patch.yml 的 profile 会把整轮打断。
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  let dst = `${file}.bak-tune-${stamp}`;
  if (fs.existsSync(dst)) dst = `${file}.bak-tune-${stamp}-${process.pid}`;
  fs.copyFileSync(file, dst);
  return dst;
}

/** 权威判据：dsh --dump-config 里 ptc-runtime 的实际取值（区分不可用 vs 报错）。 */
function dumpSaysPersistent(profile) {
  const r = runDshCapture(['--profile', profile, '--dump-config'], {
    encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error && r.error.code === 'ENOENT') return { status: 'unavailable' };
  if (r.status === 0) {
    const out = String(r.stdout || '');
    const i = out.indexOf('id: ptc-runtime');
    if (i < 0) return { status: 'ok', persistent: false };
    const block = out.slice(i, i + 400);
    return { status: 'ok', persistent: /executionMode:\s*persistent-in-memory/.test(block) };
  }
  // 非 0 退出：若本机根本没有可用 dsh 视为 unavailable，否则视为配置解析/执行错误（必须回滚）
  if (tryDshVersion() === null) return { status: 'unavailable' };
  return { status: 'error', detail: String(r.stderr || r.stdout || ('exit ' + r.status)).trim().slice(0, 120) };
}

function checkB(dir, profile) {
  const via = dumpSaysPersistent(profile);
  const f = path.join(dir, 'cordis.patch.yml');
  const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  if (via.status === 'ok') return { ok: via.persistent, file: f, text, source: 'dump-config' };
  if (via.status === 'error') return { ok: false, file: f, text, source: 'dump-config 报错', error: via.detail };
  const ok = /executionMode:\s*persistent-in-memory/.test(text);
  return { ok, file: f, text, source: 'patch 文件（dump 不可用）' };
}

function applyB(dir, st, profile) {
  if (st.ok) return 'already';
  const existed = fs.existsSync(st.file);
  const original = st.text ?? '';
  const eol = /\r\n/.test(original) ? '\r\n' : '\n';
  let body = original.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\s*$/, '');
  // 空补丁层常见写法是字面量 `[]` 或 `[ ]`（flow 数组，可能后面还跟着注释行）：
  // 直接追加 block sequence 会变成非法 YAML，若文件中没有其他实质条目则全部剥掉空数组行。
  const rawLines = body ? body.split('\n') : [];
  const realLines = rawLines.filter((l) => {
    const t = l.trim();
    return t.length > 0 && !t.startsWith('#') && !/^\[\s*\](?:\s*#.*)?$/.test(t);
  });
  if (realLines.length === 0 && rawLines.length > 0) {
    body = rawLines.filter((l) => !/^\s*\[\s*\](?:\s*#.*)?$/.test(l)).join('\n').replace(/\s*$/, '');
  } else if (realLines.length > 0 && !/^-(?:\s|$)/.test(realLines[0])) {
    return 'failed (非块状数组 YAML，例如流式 [{...}]，已拒绝写入)';
  }
  const nextLf = (body ? body + '\n' : '') + BLOCK + '\n';
  const next = eol === '\r\n' ? nextLf.replace(/\n/g, '\r\n') : nextLf;
  const bak = backup(st.file);
  writeAtomic(st.file, next);
  // 写完立刻用 dump-config 验一遍；配置坏了（含 dump-config 非 0 报错）一律回滚，不留半成品。
  const checkNow = dumpSaysPersistent(profile);
  if (checkNow.status === 'error' || (checkNow.status === 'ok' && !checkNow.persistent)) {
    if (!existed) {
      try { fs.unlinkSync(st.file); } catch {}
    } else if (typeof bak === 'string' && fs.existsSync(bak)) {
      fs.copyFileSync(bak, st.file);
    } else {
      writeAtomic(st.file, original);
    }
    return 'failed (' + (checkNow.status === 'error' ? 'dump-config 报错: ' + checkNow.detail : 'dump-config 未生效') + '，已回滚)';
  }
  return 'patched';
}

// --revert：把 --apply 追加的托管块撤掉（安装器卸载时调用；块在托管块之外，必须单独删）。
function revertB(dir, st) {
  const original = st.text || '';
  const eol = /\r\n/.test(original) ? '\r\n' : '\n';
  const text = original.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const start = text.indexOf(MARK);
  if (start < 0) return 'nothing';
  let end = -1;
  const endMarkIdx = text.indexOf(MARK_END, start);
  if (endMarkIdx >= 0) {
    const nl = text.indexOf('\n', endMarkIdx);
    end = nl < 0 ? text.length : nl + 1;
  } else {
    // 兼容旧版未写 MARK_END 的块：只允许在连续 6 行内匹配到 ptc-runtime 的 executionMode 行，避免误吞后续用户条目
    const at = text.indexOf('executionMode: persistent-in-memory', start);
    if (at < 0) return 'failed (找不到旧块结束位置，已中止以防误删)';
    const between = text.slice(start, at);
    const idCount = (between.match(/^- id:/gm) || []).length;
    if (between.split('\n').length > 8 || idCount > 1) {
      return 'failed (MARK 与 executionMode 之间存在其他条目，已中止以防误删)';
    }
    const nl = text.indexOf('\n', at);
    end = nl < 0 ? text.length : nl + 1;
  }
  let nextLf = text.slice(0, start) + text.slice(end);
  // 撤块之后如果只剩注释/空行，补回 `[]`：DSH 要求补丁文件是顶层数组，
  // 注释-only 会被解析成 undefined，整个 profile 起不来（第三轮审计 R1-2）。
  const hasEntry = nextLf.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'));
  if (!hasEntry) nextLf = nextLf.replace(/\s+$/, '') + (nextLf.trim() ? '\n' : '') + '[]\n';
  const next = eol === '\r\n' ? nextLf.replace(/\n/g, '\r\n') : nextLf;
  const bak = backup(st.file);
  writeAtomic(st.file, next);
  const left = fs.readFileSync(st.file, 'utf8');
  return left.indexOf(MARK) >= 0 ? 'failed (残块未删净' + (bak ? '，备份 ' + path.basename(bak) : '') + ')' : 'reverted';
}

// A 已改由插件提供（0.2.6 起）：glob/grep 的定义对象由插件（0.3.4 起是 flash-presets 行）的
// lib/tool-concurrency.js 在运行期补 isConcurrencySafe。以前的实现是改 profile 里的
// node_modules/@deepseek-ai/dsh-tool-fs-search/lib/index.js，但 0.2.2-rc.1 起该包不再
// 是 profile 依赖（从全局 dsh 安装解析），那条路径不存在，补丁静默失效。
const PLUGIN_PKG = path.join('node_modules', 'dsh-flash-presets', 'package.json');
const PLUGIN_MOD = path.join('node_modules', 'dsh-flash-presets', 'lib', 'tool-concurrency.js');
const MIN_PLUGIN = '0.2.6';

function checkA(dir) {
  const pkg = path.join(dir, PLUGIN_PKG);
  if (!fs.existsSync(pkg)) return { ok: false, reason: '未安装 dsh-flash-presets', version: null };
  let version = null;
  try { version = JSON.parse(fs.readFileSync(pkg, 'utf8')).version ?? null; } catch { version = null; }
  const hasModule = fs.existsSync(path.join(dir, PLUGIN_MOD));
  const ok = hasModule && typeof version === 'string' && semverAtLeast(version, MIN_PLUGIN);
  return { ok, version, hasModule, file: pkg };
}

function applyA(dir, st) {
  if (st.ok) return 'already（插件 ' + st.version + '）';
  if (st.version === null) return 'skip（未安装 dsh-flash-presets）';
  if (!st.hasModule) return 'needs-upgrade（插件 ' + st.version + ' 无 tool-concurrency.js）';
  return 'needs-upgrade（插件 ' + st.version + ' < ' + MIN_PLUGIN + '）';
}

if (!fs.existsSync(ROOT)) {
  console.log('找不到 ' + ROOT + '，先跑一次 dsh 让它初始化 profile。');
  process.exit(2);
}

const dirs = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => path.join(ROOT, d.name))
  .filter((d) => !only || path.basename(d) === only);

if (only && !dirs.length) {
  console.log('没有匹配的 profile：' + only + '（现有：' + fs.readdirSync(ROOT).filter((n) => fs.statSync(path.join(ROOT, n)).isDirectory()).join(', ') + '）');
  process.exit(2);
}

let missing = 0;
let failed = 0;
const rows = [];
for (const dir of dirs) {
  const name = path.basename(dir);
  const b = checkB(dir, name);
  const a = checkA(dir);
  // 未显式选择常驻不是故障，但不能吞掉真实的 dump-config 错误。
  const bAction = REVERT ? revertB(dir, b)
    : APPLY ? applyB(dir, b, name)
    : b.error !== undefined ? 'failed (' + b.error + ')'
    : b.ok ? '常驻' : '未显式常驻（可选）';
  const aAction = APPLY ? applyA(dir, a) : (a.ok ? 'ok（插件 ' + (a.version ?? '?') + '）' : (a.version === null ? 'n/a（未装插件）' : 'MISSING'));
  if (String(bAction).startsWith('failed')) failed++;
  if (!a.ok && a.version !== null) missing++;
  rows.push({ name, B: bAction, A: aAction, aCount: a.ok ? 2 : 0 });
}

const pad = (s, n) => String(s).padEnd(n);
console.log(pad('profile', 12) + pad('B 常驻运行时', 16) + pad('A 只读并发', 26) + 'isConcurrencySafe');
for (const r of rows) console.log(pad(r.name, 12) + pad(r.B, 16) + pad(r.A, 14) + r.aCount);
if (failed > 0) {
  console.error('\n✖ 有 ' + failed + ' 项操作失败（详见上表）。');
  process.exit(1);
}
if (!APPLY && !REVERT && missing) {
  console.log('\n有 ' + missing + ' 个 profile 的只读并发组件不可用，请升级或重装组合包。');
  process.exit(1);
}
if (APPLY) console.log('\n完成。改过 cordis.patch.yml 的 profile 需要重启 dsh 才生效。');
