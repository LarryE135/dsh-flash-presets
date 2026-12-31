#!/usr/bin/env node
// diag-preset-load.mjs —— 定位 GUI 里「Agent 预设」卡片显示「加载失败」的原因
// 用法：node scripts/diag-preset-load.mjs [--profile desktop] [--dsh-home <path>]
// 离线：node scripts/diag-preset-load.mjs --crash-log <crash-*-host.log>
// 它只读，不改任何文件。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { runDshCapture, resolveDsh } from './lib/run-dsh.mjs';
import { composedRows, presetDefinitions } from './lib/preset-profile.mjs';
import { readItems } from './lib/patch-yaml.mjs';
import { readOptions } from './lib/cli-options.mjs';
const args = process.argv.slice(2);
// 崩溃日志独立于当前安装环境。即使参数有误也不回退到会输出本机路径的 profile 扫描。
if (args.some((arg) => arg === '--crash-log' || arg.startsWith('--crash-log='))) {
  const { reportDesktopCrash } = await import('./lib/desktop-crash.mjs');
  process.exit(reportDesktopCrash(args));
}

const opts = readOptions(['profile', 'dsh-home'], ['help'],
  args.map((arg) => (arg === '-h' ? '--help' : arg)));
if (opts.help) {
  console.log('用法：node scripts/diag-preset-load.mjs [--profile <name>] [--dsh-home <path>]');
  console.log('离线：node scripts/diag-preset-load.mjs --crash-log <crash-*-host.log>');
  process.exit(0);
}
const profile = opts.profile ?? 'web';
const dshHome = path.resolve(opts['dsh-home'] ?? (process.env.DSH_HOME || path.join(os.homedir(), '.dsh')));
const profileDir = path.join(dshHome, 'profiles', profile);

let failures = 0;
const say = (s) => console.log(s);
const ok = (s) => console.log('  ✓ ' + s);
const bad = (s) => { failures += 1; console.log('  ✖ ' + s); };

say('profile : ' + profileDir);

// 1) 包内的预设文件
const pkgDir = path.join(profileDir, 'node_modules', 'dsh-flash-presets');
if (!fs.existsSync(pkgDir)) {
  bad('profile 里没有 dsh-flash-presets（未安装或装到别的 profile）');
  process.exit(1);
}
let version = null;
try {
  const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8').replace(/^\uFEFF+/, ''));
  version = typeof pj?.version === 'string' && pj.version ? pj.version : null;
} catch (err) {
  bad('无法读取或解析 dsh-flash-presets/package.json：' + String(err && err.message || err));
}
if (version) ok('dsh-flash-presets ' + version);
else if (failures === 0) bad('dsh-flash-presets/package.json 缺少有效的 version 字段');

// 2) 每个预设引用了哪些插件包（区分活跃依赖与跨版本禁用护栏 disabled: true）
const presetDir = path.join(pkgDir, 'presets');
const presets = fs.existsSync(presetDir) ? fs.readdirSync(presetDir).filter((f) => f.endsWith('.yml')) : [];
const names = new Set();
const disabledNames = new Set();
for (const f of presets) {
  const lines = fs.readFileSync(path.join(presetDir, f), 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(?:-\s+)?name:\s*(['"])(@deepseek-ai\/[^'"]+)\2/);
    if (!m) {
      if (/name:\s*['"]dsh-flash-presets\/hybrid['"]/.test(lines[i])) names.add('@deepseek-ai/dsh-tool-registry-ptc');
      continue;
    }
    const baseIndent = m[1].length;
    let isDisabled = false;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      if (!next.trim() || /^\s*#/.test(next)) continue;
      const ind = next.match(/^(\s*)/)[1].length;
      if (ind < baseIndent || (ind === baseIndent && /^\s*-\s/.test(next))) break;
      if (ind === baseIndent && /^\s*disabled:\s*true\b/.test(next)) { isDisabled = true; break; }
    }
    if (isDisabled) disabledNames.add(m[3]);
    else names.add(m[3]);
  }
}
for (const n of names) disabledNames.delete(n);
say('预设引用插件数 : ' + names.size + (disabledNames.size ? '（另含 ' + disabledNames.size + ' 个跨版本禁用护栏）' : '') + '（来自 ' + presets.length + ' 个预设文件）');

// 3) 这些包在 profile / 应用自带依赖里能不能找到
const pnpmDir = path.join(profileDir, 'node_modules', '.pnpm');
const have = new Set();
const addName = (n) => have.add(n);
const profileNm = path.join(profileDir, 'node_modules');
if (fs.existsSync(profileNm)) {
  for (const scope of fs.readdirSync(profileNm)) {
    if (!scope.startsWith('@')) continue;
    const scopeDir = path.join(profileNm, scope);
    try {
      if (!fs.statSync(scopeDir).isDirectory()) continue;
      for (const sub of fs.readdirSync(scopeDir)) addName(scope + '/' + sub);
    } catch {}
  }
}
if (fs.existsSync(pnpmDir)) {
  for (const d of fs.readdirSync(pnpmDir)) {
    const m = d.match(/^(@[^+]+)\+(.+?)@/);
    if (m) addName(m[1] + '/' + m[2]);
    else {
      const m2 = d.match(/^(.+?)@[^@]+$/);
      if (m2 && d.includes('@deepseek-ai')) addName(m2[1]);
    }
  }
}
const bundles = (() => {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8').replace(/^\uFEFF+/, ''));
    return pj['dsh'] && pj['dsh']['profile'] ? pj['dsh']['profile']['bundles'] || [] : [];
  } catch { return []; }
})();
say('bundles : ' + (bundles.length ? bundles.join(', ') : '(无)'));

// DSH 自身安装目录里的插件包也算“能找到”（解析 symlink 真实路径 + 扫描全局/本地 node_modules）
try {
  const roots = new Set();
  const dshFile = resolveDsh().file;
  if (dshFile && dshFile !== 'dsh') {
    const candidates = [dshFile];
    try { candidates.push(fs.realpathSync(dshFile)); } catch {}
    for (const f of candidates) {
      const dir = path.dirname(f);
      roots.add(path.join(dir, 'node_modules'));
      roots.add(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'node_modules'));
      roots.add(path.join(dir, '..', 'node_modules'));
      roots.add(path.join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules'));
      roots.add(path.join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules'));
      roots.add(path.join(dir, '..', '..', 'node_modules'));
    }
  }
  if (process.env.LOCALAPPDATA) roots.add(path.join(process.env.LOCALAPPDATA, 'dsh-alpha', 'node_modules'));
  for (const base of roots) {
    if (!fs.existsSync(base)) continue;
    for (const scope of fs.readdirSync(base)) {
      if (!scope.startsWith('@')) continue;
      const scopeDir = path.join(base, scope);
      try {
        if (!fs.statSync(scopeDir).isDirectory()) continue;
        for (const sub of fs.readdirSync(scopeDir)) addName(scope + '/' + sub);
      } catch {}
    }
  }
} catch {}
const baseName = (n) => n.split('/').slice(0, 2).join('/'); // 去掉 /tools 之类的子路径
// Desktop 的用户 profile 通常在 app.asar 外。扫描本机目录看不到归档内部的宿主依赖。
const desktop = profile === 'desktop' || /(?:^|[\\/])app\.asar(?:[\\/]|$)/i.test(fs.realpathSync(pkgDir));
const haveBase = new Set([...have].map(baseName));
const missing = [...names].filter((n) => !haveBase.has(baseName(n)));
const unverified = missing.filter(n => desktop && /^@deepseek-ai\/(?:dsh-|cordis(?:-|$))/.test(baseName(n)));
const unresolved = missing.filter(n => !unverified.includes(n));
const missingDisabled = [...disabledNames].filter((n) => !haveBase.has(baseName(n)));
if (missing.length === 0) {
  ok('在 profile 或 DSH 安装目录中找到了预设引用的全部活跃包名');
}
if (missingDisabled.length) {
  say('  · ' + missingDisabled.length + ' 个已停用的旧版护栏包未出现在当前宿主（预期，0.4.0-rc.1+ 已移除）：' + missingDisabled.sort().join(', '));
}
if (unverified.length) {
  say('  · ' + unverified.length + ' 个宿主包待核实。Desktop 可能从 app.asar 加载这些包，目录扫描无法确认是否缺失。');
  for (const n of unverified.sort()) say('      - ' + n);
}
if (unresolved.length) {
  bad('在扫描的目录中未找到 ' + unresolved.length + ' 个插件包，请结合宿主加载日志确认。');
  for (const n of unresolved.sort()) say('      - ' + n);
}

// 4) 客户端注册 id 是否等于包名（旧版「Failed to load plugins」的经典原因）
const client = path.join(pkgDir, 'lib', 'client.js');
if (fs.existsSync(client)) {
  const t = fs.readFileSync(client, 'utf8');
  const m = t.match(/__ModuleLoader__\.load\(\{\s*id:\s*['"]([^'"]+)['"]/);
  if (m && m[1] === 'dsh-flash-presets') ok('客户端注册 id = 包名（' + m[1] + '）');
  else bad('客户端注册 id 不等于包名：' + (m ? m[1] : '(未找到 load 调用)'));
} else {
  say('  · 包内没有 lib/client.js（只有计划模式才需要，属于正常）');
}

// 5) 组合配置能否解析（仅检查 stderr 告警，避免匹配 stdout 完整 YAML 中的预设提示正文）
{
  const r = runDshCapture(['--profile', profile, '--dump-config'], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DSH_HOME: dshHome },
  });
  if (r.status === 0) {
    const out = String(r.stdout || '');
    const err = String(r.stderr || '');
    let rows = [];
    try {
      rows = [...presetDefinitions(composedRows(readItems(out), { patch: false })).keys()].filter(id => id.startsWith('flash-lean-ptc-v'));
    } catch (error) { bad('无法核实合成配置：' + error.message); }
    if (rows.length === 0) {
      bad('--dump-config 解析成功，但未发现任何本包预设行（预设行 0 条）');
    } else {
      ok('--dump-config 解析成功，预设行 ' + rows.length + ' 条：' + [...new Set(rows)].join(', '));
    }
    const warns = err.split(/\r?\n/).filter((l) => /not found|mismatch|unknown|disabling profile plugin row/i.test(l));
    if (warns.length) { bad('组合期有 ' + warns.length + ' 条告警：'); warns.slice(0, 10).forEach((w) => say('      ' + w.trim())); }
  } else {
    const msg = String(r.stderr || (r.error && r.error.message) || ('exit ' + r.status)).split('\n')[0];
    if (/failed to parse (?:overlay|config)|YAMLParseError/i.test(String(r.stderr))) {
      bad('dsh --dump-config 报告配置解析失败。' + msg);
      say('    运行 node scripts/doctor.mjs --profile ' + profile + ' 检查补丁文件和 UTF-8 BOM。');
    } else {
      bad('dsh --dump-config 未完成，无法验证实际加载情况。' + msg);
    }
  }
}

if (failures > 0) process.exitCode = 1;

