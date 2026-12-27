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
import { readOptions } from './lib/cli-options.mjs';
import { backupPatch, replacePatch } from './lib/patch-file.mjs';
import { BLOCK, withoutRuntimeBlock } from './lib/runtime-block.mjs';
import { resolveProfileRow } from './lib/preset-profile.mjs';

import { runDshCapture, tryDshVersion } from './lib/run-dsh.mjs';
const opts = readOptions(['profile'], ['check', 'apply', 'revert', 'no-backup']);
const { profile: only, apply: APPLY, revert: REVERT, 'no-backup': NO_BACKUP } = opts;
if ([opts.check, APPLY, REVERT].filter(Boolean).length > 1) {
  console.error('--check、--apply、--revert 只能选一个');
  process.exit(2);
}

// 尊重 DSH_HOME：隔离环境（DSH_HOME=/tmp/x）里跑安装器时不能去改真实的 ~/.dsh。
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const ROOT = path.join(DSH_HOME, 'profiles');

function semverAtLeast(version, min) {
  const split = (v) => {
    const [core, pre] = String(v).trim().replace(/^v/i, '').split('-', 2);
    const nums = core.split('.').map((x) => Number.parseInt(x, 10) || 0);
    return { nums, pre: pre ?? '' };
  };
  const a = split(version);
  const b = split(min);
  for (let i = 0; i < 3; i++) {
    if ((a.nums[i] ?? 0) > (b.nums[i] ?? 0)) return true;
    if ((a.nums[i] ?? 0) < (b.nums[i] ?? 0)) return false;
  }
  // 相同主次修订号时：正式版 > 预发行版（SemVer 2.0）
  if (!a.pre && b.pre) return true;
  if (a.pre && !b.pre) return false;
  return a.pre >= b.pre;
}

function runtimeState(options) {
  const runtime = resolveProfileRow({ id: 'ptc-runtime', name: '@deepseek-ai/dsh-ptc-runtime-node' }, options);
  const disabled = !!runtime?.disabled;
  return { disabled, persistent: !disabled && runtime?.config?.executionMode === 'persistent-in-memory' };
}

/** 权威判据：dsh --dump-config 里 ptc-runtime 的实际取值（区分不可用 vs 报错）。 */
function dumpSaysPersistent(profile) {
  const r = runDshCapture(['--profile', profile, '--dump-config'], {
    encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error && r.error.code === 'ENOENT') return { status: 'unavailable' };
  if (r.status === 0) {
    try { return { status: 'ok', ...runtimeState({ dump: String(r.stdout || '') }) }; }
    catch (error) { return { status: 'error', detail: error.message }; }
  }
  // 非 0 退出：若本机根本没有可用 dsh 视为 unavailable，否则视为配置解析/执行错误（必须回滚）
  if (tryDshVersion() === null) return { status: 'unavailable' };
  return { status: 'error', detail: String(r.stderr || r.stdout || ('exit ' + r.status)).trim().slice(0, 120) };
}

function checkB(dir, profile) {
  const via = dumpSaysPersistent(profile);
  const f = path.join(dir, 'cordis.patch.yml');
  const text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  if (via.status === 'ok') return { ok: via.persistent, disabled: via.disabled, file: f, text, source: 'dump-config' };
  if (via.status === 'error') return { ok: false, file: f, text, source: 'dump-config 报错', error: via.detail };
  try {
    // 主目录补丁最后生效。离线时也要识别显式禁用，并在写入前检查覆盖能否生效。
    const global = path.join(DSH_HOME, 'cordis.patch.yml');
    const homePatch = fs.existsSync(global) ? fs.readFileSync(global, 'utf8') : '';
    const state = runtimeState({ patches: [text ?? '', homePatch] });
    return { ok: state.persistent, disabled: state.disabled, file: f, text, homePatch, source: 'patch 文件（dump 不可用）' };
  } catch (error) {
    return { ok: false, file: f, text, error: error.message };
  }
}

function applyB(dir, st, profile) {
  if (st.ok) return 'already';
  if (st.error !== undefined) return 'failed (' + st.error + ')';
  if (st.disabled) return 'failed (ptc-runtime 已被 disabled 禁用，保留原配置)';
  const original = st.text ?? '';
  let cleaned = original;
  try {
    cleaned = withoutRuntimeBlock(original);
  } catch (error) {
    return 'failed (' + error.message + ')';
  }
  const eol = /\r\n/.test(original) ? '\r\n' : '\n';
  let body = cleaned.replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n');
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
  const nextLf = body + (body && !body.endsWith('\n') ? '\n' : '') + BLOCK.trim() + '\n';
  const next = eol === '\r\n' ? nextLf.replace(/\n/g, '\r\n') : nextLf;
  // 离线也要验证完整的候选补丁。profile 删除了内建行时，后续按 id 覆盖不会重新创建该行。
  if (st.homePatch !== undefined) {
    try {
      if (!runtimeState({ patches: [next, st.homePatch] }).persistent)
        return 'failed (profile 或主目录补丁使 ptc-runtime 覆盖无法生效，保留原配置)';
    } catch (error) {
      return 'failed (' + error.message + ')';
    }
  }
  if (!NO_BACKUP) backupPatch(st.file, st.text, 'tune-');
  replacePatch(st.file, st.text, next);
  // 写完立刻用 dump-config 验一遍；配置坏了（含 dump-config 非 0 报错）一律回滚，不留半成品。
  const checkNow = dumpSaysPersistent(profile);
  const lostHost = checkNow.status === 'unavailable' && st.homePatch === undefined;
  if (lostHost || checkNow.status === 'error' || (checkNow.status === 'ok' && !checkNow.persistent)) {
    replacePatch(st.file, next, st.text);
    const reason = lostHost ? '无法再次调用 dump-config'
      : checkNow.status === 'error' ? 'dump-config 报错: ' + checkNow.detail : 'dump-config 未生效';
    return 'failed (' + reason + '，已回滚)';
  }
  return 'patched';
}

// --revert 与两个安装器共用同一套常驻块识别规则。
function revertB(st) {
  if (!st.text) return 'nothing';
  let next;
  try { next = withoutRuntimeBlock(st.text); }
  catch (error) { return 'failed (' + error.message + ')'; }
  if (next === st.text) return 'nothing';
  if (!NO_BACKUP) backupPatch(st.file, st.text, 'tune-');
  replacePatch(st.file, st.text, next);
  return 'reverted';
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
  .filter((d) => d.isDirectory() && d.name.toLowerCase() !== 'node_modules' && (only || !d.name.startsWith('.')))
  .map((d) => path.join(ROOT, d.name))
  .filter((d) => !only || path.basename(d) === only);

if (only && !dirs.length) {
  console.log('没有匹配的 profile：' + only + '（现有：' + fs.readdirSync(ROOT, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).join(', ') + '）');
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
  const bAction = REVERT ? revertB(b)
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
