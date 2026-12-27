#!/usr/bin/env node
// 用户侧一键体检与修复（--profile / --patch / --fix / --dump / --sessions / --all / --backup-local-edits / --warn-only）。
import { PRESET_IDS } from '../lib/preset-catalog.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runDsh, runDshCapture, resolveDsh, tryDshVersion } from './lib/run-dsh.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { extractUserCompactionBasic, nonScalarStructureLines, resolvePlatformTags, platformTagLines } from './platform-tags.mjs';
import { replacePatch } from './lib/patch-file.mjs';
import { readOptions } from './lib/cli-options.mjs';
import { inspectProfile } from './lib/preset-profile.mjs';
import { scanSessions } from './lib/session-scan.mjs';
import { loadAliasMap } from '../lib/preset-alias.js';
import { checkPackageIntegrity, backupModifiedFiles } from '../lib/package-integrity.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const opts = readOptions(['profile', 'patch'],
  ['help', 'sessions', 'all', 'dump', 'fix', 'fix-bom', 'backup-local-edits', 'warn-only'],
  process.argv.slice(2).map(arg => arg === '-h' ? '--help' : arg));
const flag = n => opts[n.slice(2)] === true;

const BEGIN = '# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>';
const END = '# <<< dsh-flash-presets: managed block <<<';
// 现役预设由补丁层/组合包提供；历史 id 只由运行时兼容层解析，不写入补丁（R3-9）。
const CURRENT = PRESET_IDS;
// 历史 id 一律从 presets/legacy-preset-map.json 读（第五轮审计 T2-4：以前硬编码三个，
// v1/v2 被写进补丁层也不报警）。读不到才退回硬编码，保证老安装上 doctor 仍能用。
const LEGACY_IDS = (() => {
  try {
    const m = loadAliasMap();
    const ids = m ? Object.keys(m.aliases) : [];
    if (ids.length > 0) return ids;
  } catch {}
  return ['flash-lean', 'flash-lean-ptc', 'flash-lean-ptc-v1', 'flash-lean-ptc-v2', 'flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v3-balance', 'flash-lean-ptc-v3-6', 'flash-lean-ptc-v3-7'];
})();
const PRESETS = [...CURRENT, ...LEGACY_IDS];

if (opts.help) {
  console.log([
    'dsh-flash-presets doctor —— 体检这套预设的安装状态（默认只读）',
    '',
    '  node scripts/doctor.mjs [选项]',
    '',
    '  --profile <名称>   profile 名，默认 web',
    '  --patch <路径>     直接指定补丁文件（默认 $DSH_HOME/profiles/<profile>/cordis.patch.yml）',
    '  --all              全部检查（含 --sessions 与 --dump）',
    '  --dump             顺带跑 dsh --dump-config，确认合成配置认得这些预设',
    '  --sessions         检查旧会话的 preset id（只读扫描，不改写任何会话文件）',
    '  --fix              把 !!js 平台标签解析成普通值后写回（写前备份）',
    '  --fix-bom          单独修复补丁文件头部的 UTF-8 BOM（请先退出 DSH，写前备份）',
    '  --backup-local-edits  将包内被手工改动过的文件按时间戳备份到 $DSH_HOME/backups/（升级前防覆盖）',
    '  --warn-only        发现问题也退出 0（默认退出码 1）',
    '  -h, --help         打印本帮助',
    '',
    '退出码：0 干净（或 --warn-only）· 1 发现 problems · 2 参数/环境错误',
  ].join('\n'));
  process.exit(0);
}

const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const explicitProfile = opts.profile;
const explicitPatch = opts.patch;
const inferredProfile = (() => {
  if (explicitProfile) return explicitProfile;
  if (explicitPatch) {
    const abs = path.resolve(explicitPatch);
    const profilesDir = path.resolve(home, 'profiles');
    const rel = path.relative(profilesDir, abs);
    const parts = rel.split(path.sep);
    if (parts.length === 2 && parts[0] && parts[0] !== '..' && parts[1] === 'cordis.patch.yml') return parts[0];
  }
  return 'web';
})();
const profile = inferredProfile;
const patchPath = path.resolve(explicitPatch || path.join(home, 'profiles', profile, 'cordis.patch.yml'));

const ok = m => console.log('  ✓ ' + m);
const warn = m => console.log('  ⚠ ' + m);
const bad = m => console.log('  ✗ ' + m);
const info = m => console.log('    ' + m);
const problems = [];

console.log('dsh-flash-presets doctor');
console.log('  平台 ' + process.platform + ' / node ' + process.versions.node);
console.log('  补丁 ' + patchPath);
console.log('');

// #124 宿主可能在解析 overlay 时就退出。此入口无需启动 dsh，也不解析或重排 YAML。
if (flag('--fix-bom')) {
  try {
    if (flag('--fix') || flag('--backup-local-edits')) throw new Error('--fix-bom 请单独执行');
    if (!explicitPatch && !explicitProfile) throw new Error('请用 --profile 或 --patch 指定修复目标');
    const stat = fs.lstatSync(patchPath);
    if (!stat.isFile()) throw new Error('请指定普通文件，不能直接替换链接或目录');
    const bytes = fs.readFileSync(patchPath);
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    let start = 0;
    while (bytes.subarray(start, start + bom.length).equals(bom)) start += bom.length;
    if (start === 0) {
      ok('文件开头没有 UTF-8 BOM，未修改');
    } else {
      const backup = patchPath + '.bak-doctor-bom-' + Date.now() + '-' + process.pid;
      fs.writeFileSync(backup, bytes, { flag: 'wx', mode: 0o600 });
      info('原文件备份到 ' + backup);
      replacePatch(patchPath, bytes, bytes.subarray(start));
      ok('已移除开头的 UTF-8 BOM，其余字节不变。请重新运行体检');
    }
  } catch (err) {
    bad('BOM 修复失败，未替换原文件。' + err.message);
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
}

// ── 1. DSH 版本 ──────────────────────────────────────────────────────────────
console.log('[1] DSH 版本');
let version = null;
try {
  const rawVer = runDsh(['--version'], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trim();
  const verLines = rawVer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  version = verLines.length > 0 ? verLines[verLines.length - 1] : null;
} catch (error) {
  // 区分「CLI 不存在」与「CLI 存在但调不起来」：两者的修法完全不同（issue #23）。
  // Windows 上找不到 dsh 时 resolveDsh 退回 shell-fallback，cmd.exe 返回 status=1 而非 ENOENT。
  const resolved = resolveDsh();
  const where = JSON.stringify(resolved);
  if (error.code === 'ENOENT' || resolved.how === 'shell-fallback' || resolved.how === 'path-fallback') {
    bad('找不到 dsh 命令（PATH 里没有）—— 这一步跳过，其余检查仍有效；解析结果 ' + where);
    problems.push('dsh 不在 PATH');
  } else {
    bad('dsh 能定位但调不起来（' + (error.code || error.status || error.message) + '）—— 解析结果 ' + where);
    problems.push('dsh 调用失败: ' + (error.code || error.status || 'error'));
  }
}
if (version) {
  const m = version.match(/(\d+)\.(\d+)\.(\d+)/);
  const [maj, min, pat] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  if (maj === 0 && (min < 1 || (min === 1 && pat < 7))) {
    bad(version + ' 太旧：插件行预设需要 0.1.7+');
    problems.push('DSH 版本过旧');
  } else {
    ok(version + '（支持插件行预设）');
  }
}

// ── 包内文件完整性自检与升级前备份（Issue #101，独立成函数供缺失 patchPath 时也可执行）──
const installedPkgPath = path.join(home, 'profiles', profile, 'node_modules', 'dsh-flash-presets');
function runPackageIntegrityCheck() {
  console.log('[10] 包内文件完整性（防升级静默覆盖）');
  const backupRequested = flag('--backup-local-edits');
  if (backupRequested && !fs.existsSync(path.join(installedPkgPath, 'package.json'))) {
    bad('未找到已安装的组合包，无法备份本地改动。');
    problems.push('备份目标缺失');
    return;
  }
  const pkgRoot = fs.existsSync(path.join(installedPkgPath, 'package.json'))
    ? installedPkgPath
    : path.resolve(here, '..');
  const integ = checkPackageIntegrity(pkgRoot);
  if (integ.skipped) {
    if (backupRequested || integ.skipped !== 'no-manifest') problems.push('无法核实包内校验清单');
    if (integ.skipped === 'invalid-manifest' || integ.skipped === 'empty-manifest') {
      warn('包内校验清单异常（' + integ.skipped + '），完整性未验证');
    } else {
      info('当前包目录无校验清单（' + integ.skipped + '），跳过');
    }
  } else if (integ.ok) {
    ok('核对 ' + integ.checked + ' 个包内文件全部与发行一致（升级不会丢失自定义）');
  } else {
    const extra = Array.isArray(integ.extra) ? integ.extra : [];
    if (integ.missing.length) problems.push('安装文件缺失 ' + integ.missing.join('、'));
    const touched = [
      ...integ.modified,
      ...integ.missing.map((f) => f + '（缺失）'),
      ...extra.map((f) => f + '（额外文件）'),
    ];
    warn('检测到 ' + touched.length + ' 个包内文件被手工改动（' + pkgRoot + '）：');
    for (const f of touched.slice(0, 8)) info('  - ' + f);
    info('dsh plugin update 会整目录覆盖 node_modules/dsh-flash-presets/！');
    info('建议把压缩/缓存调参迁到 ~/.dsh/profiles/' + profile + '/cordis.patch.yml 的 `- id: flash-presets`（config.compaction / config.promptCache）、顶层 `- id: compaction-basic` 或环境变量 DSH_FLASH_PRESETS_COMPACTION*');
    const changes = [...integ.modified, ...extra];
    if (backupRequested && changes.length) {
      const root = path.join(home, 'backups');
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const backupDir = fs.mkdtempSync(path.join(root, 'dsh-flash-presets-' + stamp + '-'));
      const saved = backupModifiedFiles(pkgRoot, changes, backupDir);
      const complete = new Set(saved.map(s => s.rel));
      const failed = changes.filter(rel => !complete.has(rel));
      if (failed.length) {
        bad('备份不完整，未保存 ' + failed.join('、'));
        problems.push('包内改动未全部备份');
      } else ok('已备份 ' + saved.length + ' 个改动文件到 ' + backupDir);
      for (const s of saved.slice(0, 8)) info('  → ' + s.dest);
    } else if (changes.length > 0) {
      info('升级前一键备份：node "' + path.join(here, 'doctor.mjs') + '" --profile ' + profile + ' --backup-local-edits');
    }
  }
}

// ── 2/3. 托管块与残留 ────────────────────────────────────────────────────────
console.log('[2] 托管块');
if (!fs.existsSync(patchPath)) {
  bad('补丁文件不存在 —— 没装，或 profile 名字不对（当前 profile=' + profile + '）');
  problems.push('补丁文件缺失');
  if (fs.existsSync(path.join(installedPkgPath, 'package.json')) || flag('--backup-local-edits')) {
    runPackageIntegrityCheck();
  }
  console.log('');
  console.log('结论：先确认 profile 名，再运行 scripts/install.sh 或 install.ps1。');
  process.exit(flag('--warn-only') ? 0 : 1);
}
const origBytes = fs.readFileSync(patchPath);
const raw = origBytes.toString('utf8');
if (raw.startsWith('\uFEFF')) {
  bad('补丁以 UTF-8 BOM 开头，DSH 0.3.0-rc.1 可能在第 1 行报 failed to parse overlay');
  problems.push('补丁开头含 UTF-8 BOM');
  info('退出 DSH 后单独运行 node "' + fileURLToPath(import.meta.url) + '" --patch "' + patchPath + '" --fix-bom');
}
const rawNorm = raw.replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n');
// 0.2.6 起预设也可以完全由组合包提供（dsh plugin add dsh-flash-presets），此时没有托管块。
const readJsonNoBom = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF+/, ''));
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bundleInstalled = (() => {
  try {
    const pj = readJsonNoBom(path.join(home, 'profiles', profile, 'package.json'));
    const bundles = (pj.dsh && pj.dsh.profile && pj.dsh.profile.bundles) || [];
    return bundles.includes('dsh-flash-presets');
  } catch { return false; }
})();
// 旧包没有 v3.5，当前仓库的名单不能代表正在检查的 profile。
const bundledPatch = path.join(installedPkgPath, 'cordis.patch.yml');
const installedRows = bundleInstalled && fs.existsSync(bundledPatch) ? fs.readFileSync(bundledPatch, 'utf8') : '';
const hasPresetRow = (text, id) => new RegExp('^\\s*-\\s+id:\\s*([\'"]?)preset-' + escRe(id) + '\\1\\s*(?:#.*)?$', 'm').test(text);
const blocks = rawNorm.split('\n').filter(l => l.trimEnd() === BEGIN).length;
const ends = rawNorm.split('\n').filter(l => l.trimEnd() === END).length;
if (blocks > 0 && bundleInstalled) {
  bad('脚本安装的托管块与插件卡同时存在 —— 同一个预设会被注册两次');
  problems.push('脚本安装 + 插件卡叠加（应先 --uninstall 再 dsh plugin add，或二选一）');
} else if (blocks === 0) {
  if (bundleInstalled) ok('没有托管块，但组合包 dsh-flash-presets 已装 —— 预设行由 bundle 提供');
  else warn('没有托管块 —— 这些预设不是用本仓库的安装脚本装的（可能是手抄或 bundle patch）');
} else if (blocks > 1 || ends !== blocks) {
  bad('托管块数量异常：BEGIN=' + blocks + ' / END=' + ends + ' —— 重复安装或块被截断');
  problems.push('托管块重复/截断');
} else {
  ok('托管块完整（1 个）');
}

console.log('[3] 托管块外的残留行');
const { insideBlock, outside } = (() => {
  const lines = rawNorm.split('\n');
  const startIdx = lines.findIndex(l => l.trimEnd() === BEGIN);
  if (startIdx < 0) return { insideBlock: '', outside: rawNorm };
  const endIdx = lines.findIndex((l, idx) => idx > startIdx && l.trimEnd() === END);
  if (endIdx < 0) return { insideBlock: '', outside: rawNorm };
  return {
    insideBlock: lines.slice(startIdx, endIdx + 1).join('\n'),
    outside: [...lines.slice(0, startIdx), ...lines.slice(endIdx + 1)].join('\n'),
  };
})();
// 区分真正的预设定义（同时带直接子字段 name: '@deepseek-ai/dsh-agent-preset' 与 config.id）与用户合法的顶层覆盖/条件覆写，同时跳过块标量正文
const isStrayDefinition = (text, id) => {
  const lines = text.split('\n');
  const struct = nonScalarStructureLines(text);
  const escId = escRe(id);
  const re = new RegExp('^(\\s*)-\\s+id:\\s*([\'"]?)(?:preset-)?' + escId + '\\2\\s*(?:#.*)?$');
  const cfgIdRe = new RegExp('^\\s+id:\\s*([\'"]?)' + escId + '\\1\\s*(?:#.*)?$');
  const flowIdRe = new RegExp('(?:^|,)\\s*[\'"]?id[\'"]?\\s*:\\s*([\'"]?)' + escId + '\\1(?:\\s*,|\\s*$)');
  for (let i = 0; i < lines.length; i++) {
    if (!struct[i] || !struct[i].trim()) continue;
    const m = re.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    if (indent > 0) return true; // 缩进在 - insert: 内的均为定义行
    // 顶层 - id: preset-xxx：必须同时声明直接子字段 name: '@deepseek-ai/dsh-agent-preset' 且直接子块 config 含匹配 id 才算残留定义；
    // 纯覆盖或 Cordis 条件覆盖（含 name + disabled/config 覆写但无 config.id）放行
    const propIndent = lines[i].indexOf('id:', indent);
    let hasName = false;
    let hasConfigId = false;
    let inConfig = false;
    let cfgChildIndent = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      const trimmed = l.trim();
      if (trimmed !== '' && !l.trimStart().startsWith('#') && l.length - l.trimStart().length <= indent) break;
      if (!struct[j] || !struct[j].trim()) continue;
      if (trimmed === '' || l.trimStart().startsWith('#')) continue;
      const lInd = l.length - l.trimStart().length;
      if (lInd === propIndent) {
        inConfig = false;
        cfgChildIndent = -1;
        if (/^\s+name:\s*(['"]?)@deepseek-ai\/dsh-agent-preset\1\s*(?:#.*)?$/.test(l)) hasName = true;
        else if (/^\s+config:\s*(?:#.*)?$/.test(l)) inConfig = true;
        else {
          const flow = /^\s+config:\s*\{([^}]*)\}\s*(?:#.*)?$/.exec(l);
          if (flow && flowIdRe.test(flow[1])) hasConfigId = true;
        }
      } else if (inConfig && lInd > propIndent) {
        if (cfgChildIndent < 0) cfgChildIndent = lInd;
        if (lInd === cfgChildIndent && cfgIdRe.test(l)) hasConfigId = true;
      }
      if (hasName && hasConfigId) return true;
    }
  }
  return false;
};
const strayRows = PRESETS.filter(id => isStrayDefinition(outside, id));
// (?![\w-]) 而不是 \\b：`id: flash-lean-ptc-v3` 是 `-v3-lite` / `-v3-balance` 的子串，
// 用 \\b 会把三个预设算成一个；允许可选成对单/双引号。
const insideCount = id => (insideBlock.match(new RegExp('(^|[^\\w-])id:\\s*([\'"]?)' + escRe(id) + '\\2(?![\\w-])', 'g')) || []).length;
for (const id of CURRENT) {
  const n = insideCount(id) + (strayRows.includes(id) ? 1 : 0);
  if (strayRows.includes(id)) warn(id + '：块内 ' + insideCount(id) + ' 份 + 块外残留 1 份 → 预设列表会重复');
  else if (n === 0 && bundleInstalled && hasPresetRow(installedRows, id)) ok(id + '：由组合包 dsh-flash-presets 提供');
  else if (n === 0) info(id + '：未安装');
  else if (n > 1) warn(id + '：出现 ' + n + ' 份（重复）');
  else ok(id + '：1 份');
}
// 历史 id 不写入补丁层（组合包里也没有这一行），出现才提示（R3-9）。
for (const id of LEGACY_IDS) {
  const inBlock = insideCount(id);
  const stray = strayRows.includes(id);
  if (inBlock > 0 && ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v3-balance'].includes(id) && !bundleInstalled) {
    // 脚本安装的升级路径：旧托管块里有 v3 / -lite / -balance 时，merge-presets 会额外留一行兼容行
    // （脚本安装没有别名层，删掉它旧会话就 not-found）。这是**预期**状态，不是问题。
    ok(id + '：兼容行在托管块里（脚本安装的升级路径，供旧会话使用）');
    continue;
  }
  if (inBlock > 0) info(id + '：补丁层里有 ' + inBlock + ' 行定义 → 该行优先，别名不生效（若是刻意保留可忽略；不是就删掉）');
  if (stray) warn(id + '：块外残留 1 行（重装即可自动认领）');
}
if (strayRows.length > 0) problems.push('块外残留 ' + strayRows.length + ' 行（重装即可自动认领）');

// ── 4. !!js ──────────────────────────────────────────────────────────────────
console.log('[4] 非标准 YAML 标签 !!js');
// 注释与引号字面量里的 !!js 不算非标准标签（与 platform-tags.mjs 同一口径）
const tagLines = platformTagLines(rawNorm);
if (tagLines.length === 0) {
  ok('没有 !!js（普通 YAML 解析器可以直接读这个文件）');
} else {
  warn(tagLines.length + ' 处 !!js（第 ' + tagLines.join(', ') + ' 行）');
  info('DSH 加载器能读，但 js-yaml / yamllint / GitHub 预览 / 第三方插件工具都会报 "unknown tag"');
  info('装到用户机器上时应由安装脚本解析成 true/false；用 --fix 就地修');
  problems.push('含 !!js 标签 ' + tagLines.length + ' 处');
}

// ── 5. YAML 能不能被标准解析器读通 ───────────────────────────────────────────
console.log('[5] 标准 YAML 解析');
const require = createRequire(import.meta.url);
const yamlCandidates = [
  ...(process.env.DSH_JS_YAML ? [process.env.DSH_JS_YAML] : []),
  path.join(here, '..', 'node_modules', 'js-yaml'),
  path.join(home, 'profiles', profile, 'node_modules', 'js-yaml'),
  path.join(home, 'profiles', 'node_modules', 'js-yaml'),
  '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/js-yaml',
  '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/js-yaml',
];
try {
  const dshResolved = resolveDsh().file;
  if (dshResolved && dshResolved !== 'dsh') {
    const realBin = fs.existsSync(dshResolved) ? fs.realpathSync(dshResolved) : dshResolved;
    const binDir = path.dirname(realBin);
    yamlCandidates.push(
      path.join(binDir, '..', 'node_modules', 'js-yaml'),
      path.join(binDir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', 'js-yaml'),
      path.join(binDir, '..', '..', 'node_modules', 'js-yaml'),
    );
  }
} catch {}
if (process.env.LOCALAPPDATA) yamlCandidates.push(path.join(process.env.LOCALAPPDATA, 'dsh-alpha', 'node_modules', 'js-yaml'));
if (process.env.APPDATA) yamlCandidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', 'js-yaml'));
let yaml = null;
for (const c of yamlCandidates) { try { yaml = require(c); break; } catch {} }
if (!yaml) {
  warn('本机没有 js-yaml，跳过（npm i --no-save js-yaml@4）');
} else {
  try {
    const doc = yaml.load(resolvePlatformTags(rawNorm));
    if (!Array.isArray(doc)) {
      bad('解析结果不是顶层 YAML 数组（实际为 ' + (doc === null ? 'null' : typeof doc) + '）');
      problems.push('YAML 顶层不是数组');
    } else {
      ok('解析通过（顶层 ' + doc.length + ' 个条目）');
    }
  } catch (e) {
    bad('解析失败：' + String(e.message).split('\n')[0]);
    problems.push('YAML 解析失败');
  }
}

// ── 6. 计划模式插件（可选组件）──────────────────────────────────────────────
console.log('[6] 计划模式组件（plan-mode v1，随 dsh-flash-presets 提供）');
const PLUGIN = 'dsh-flash-presets';
// 安装命令一律钉版本：裸包名在 npm 上可能是旧版本（R2-3）。版本号从本包的 package.json 读，不写死。
const pinnedSpec = () => {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    if (pj.publishedVersion && pj.version !== pj.publishedVersion) return './' + PLUGIN + '-' + pj.version + '.tgz';
    return 'github:LarryE135/dsh-flash-presets#v' + pj.version;
  } catch {
    return 'github:LarryE135/dsh-flash-presets#v<本包版本>';
  }
};
const profileDir = path.join(home, 'profiles', profile);
const pluginDir = path.join(profileDir, 'node_modules', PLUGIN);
const state = inspectProfile({ home, profile, patchFile: patchPath, offline: !flag('--dump') && !flag('--all') });
let required = [];
if (state.error) {
  bad('预设配置无法核实：' + state.error);
  problems.push('无法核实已安装预设或运行时');
}
if (fs.existsSync(path.join(pluginDir, 'package.json'))) {
  let pv = '?';
  try { pv = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8')).version; } catch {}
  ok('已装 ' + PLUGIN + '@' + pv);
  if (fs.existsSync(path.join(pluginDir, 'lib', 'client.js'))) ok('客户端入口存在（lib/client.js）');
  else { warn('缺少 lib/client.js —— 客户端不会加载'); problems.push('插件客户端入口缺失'); }
  if (fs.existsSync(path.join(pluginDir, 'lib', 'index.js'))) ok('宿主入口存在（lib/index.js）');
  else { warn('缺少 lib/index.js —— 计划模式组件不会加载'); problems.push('计划模式宿主入口缺失'); }
  if (bundleInstalled) {
    // 从版本契约确定最低清单，不能以可能已损坏的 cordis.patch.yml 自证完整。
    required = /^0\.(?:3\.|4\.[012](?:$|-))/.test(pv) ? ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-balance']
      : /^0\.5\.0-rc\.[1-5]$/.test(pv) ? ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-balance']
      : /^0\.5\.0-rc\.[67]$/.test(pv) ? ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-7']
      : /^0\.[012]\./.test(pv) ? [] : CURRENT;
    for (const id of required) if (!hasPresetRow(installedRows, id)) {
      bad('已安装的 ' + pv + ' 补丁缺少 preset-' + id);
      problems.push('组合包预设缺失 ' + id);
    }
    if (state.aliasLayer) ok('旧 id 兼容层配置已启用（' + state.source + '）');
    else warn('旧 id 兼容层已关闭、未安装完整或无法核实，需检查旧会话。');
    if (!installedRows || !fs.existsSync(path.join(pluginDir, 'lib', 'alias-plugin.js')) ||
        !fs.existsSync(path.join(pluginDir, 'presets', 'legacy-preset-map.json'))) problems.push('组合包补丁或兼容文件缺失');
  }
} else {
  let dep = null;
  try {
    const pkgFile = path.join(profileDir, 'package.json');
    if (fs.existsSync(pkgFile)) {
      const pj = readJsonNoBom(pkgFile);
      dep = (pj.dependencies || {})[PLUGIN] || null;
    }
  } catch {}
  if (dep || bundleInstalled) {
    warn('profile 依赖里有 ' + PLUGIN + '@' + dep + '，但 node_modules 里没有 —— 重装一次：dsh plugin --profile ' + profile + ' add ' + pinnedSpec());
    problems.push('插件声明存在但未落盘');
  } else {
    if (blocks > 0) {
      // 脚本安装的 profile：不能照「add <裸包名>」装第二遍 —— 会和托管块里的两行叠成重复注册（R2-3）。
      warn('本包未装成插件卡（当前是脚本安装：托管块里是预设行）');
      info('计划模式组件、旧 id 兼容层、glob/grep 只读并发只随插件卡提供。要换插件卡，先卸掉脚本写的行：');
      info('  bash scripts/install.sh --profile ' + profile + ' --uninstall');
      info('  dsh plugin --profile ' + profile + ' add ' + pinnedSpec());
    } else {
      warn('本包未安装：dsh plugin --profile ' + profile + ' add ' + pinnedSpec());
    }
  }
}
// 静态报告按旧 4 行 id 写的覆盖（运行时已由 lib/row-overrides.js 换算，提示用户迁移至 id: flash-presets）
{
  const OLD = { 'flash-presets-core': 'toolConcurrency', 'plan-mode-ui': 'planMode', 'flash-presets-alias': 'alias', 'delivery-gate': 'deliveryGate', 'flash-sh': 'fl-bash 行（id: fl-bash 的 config）' };
  let installedSingle = false;
  try { installedSingle = /\n\s*- id: flash-presets\n/.test(fs.readFileSync(path.join(pluginDir, 'cordis.patch.yml'), 'utf8').replace(/\r\n/g, '\n')); } catch {}
  const hits = [];
  let doc = null;
  if (yaml) { try { doc = yaml.load(resolvePlatformTags(rawNorm)); } catch {} }
  if (Array.isArray(doc)) {
    for (const e of doc) if (e && typeof e === 'object' && !e.insert && OLD[e.id]) hits.push(e.id + '（' + Object.keys(e).filter((k) => k !== 'id' && k !== 'name').join('/') + '）');
  } else {
    for (const id of Object.keys(OLD)) if (new RegExp('^- id: ' + id + '\\s*$', 'm').test(rawNorm)) hits.push(id);
  }
  if (hits.length === 0) ok('用户补丁里没有按 0.3.2 旧行 id 写的覆盖');
  else if (!installedSingle) info('用户补丁里有旧行覆盖：' + hits.join('、') + '（当前插件卡仍是 4 行结构，照常生效）');
  else {
    warn('用户补丁里有按 0.3.2 旧行 id 写的覆盖：' + hits.join('、'));
    info('它们仍然生效（插件启动时读回并换算，启动日志有 [flash-presets] 沿用旧行… 一行），DSH 会对每条打一句 entry not found。');
    info('建议改写到 id: flash-presets 的 config 下：' + Object.entries(OLD).map(([k, v]) => k + ' → ' + v).join('，') +
      '；disabled: true 改成对应段的 enabled: false（flash-presets-core 的 config.toolConcurrency 原样搬到 toolConcurrency）。');
    // 发布前审计 P3-2：0.3.2 的计划模式 / 别名层不读 config.enabled，0.3.4 换算后会真的关掉
    if (Array.isArray(doc)) {
      for (const e of doc) {
        if (e && typeof e === 'object' && !e.insert && (e.id === 'plan-mode-ui' || e.id === 'flash-presets-alias') &&
            e.config && typeof e.config === 'object' && e.config.enabled === false) {
          warn(e.id + ' 的 config.enabled: false 在 0.3.2 里不起作用，0.3.4 起会真的关掉' +
            (e.id === 'plan-mode-ui' ? '计划模式' : '别名层（历史 preset id 的旧会话可能打不开）') + '；不想关就删掉这一项');
        }
      }
    }
  }
}
// fl-bash：单独安装的 fl-bash 有自己的一行 fl-bash-standalone（0.1.x 的 dsh-flash-sh 是 flash-sh-standalone），覆盖不换算到本包的 fl-bash 行；
// flash-presets 行的 config.flashSh（预览版写法）仍会被 fl-bash 行读回，提示改写。
{
  for (const sid of ['fl-bash-standalone', 'flash-sh-standalone']) {
    if (!new RegExp('^- id: ' + sid + '\\s*$', 'm').test(rawNorm)) continue;
    const pkgName = sid === 'fl-bash-standalone' ? 'fl-bash' : 'dsh-flash-sh';
    const standaloneInstalled = fs.existsSync(path.join(path.dirname(pluginDir), pkgName, 'cordis.patch.yml')) &&
      (() => { try { return Object.keys(readJsonNoBom(path.join(path.dirname(path.dirname(pluginDir)), 'package.json')).dependencies || {}).includes(pkgName); } catch { return false; } })();
    if (standaloneInstalled) info('用户补丁里有 ' + sid + ' 的覆盖：属于单独安装的 ' + pkgName + ' 那一行（与本包的 fl-bash 行并存时只注册一个 fl_bash，本包那一行优先）');
    else warn('用户补丁里有 ' + sid + ' 的覆盖，但 ' + pkgName + ' 没有作为独立组合包安装：这条覆盖不起作用；改用本包时写到 id: fl-bash 的 config 下');
  }
  if (rawNorm.split('\n').some((l) => !l.trim().startsWith('#') && /flashSh\s*:/.test(l))) {
    info('用户补丁里有 flashSh（预览版写法）：仍由 fl-bash 组件行读回生效；建议改写到 id: fl-bash 的 config 下');
  }
}
// fl-bash 随包发行（0.3.4 起）：exe 是否完整（下载中断 / 杀软隔离时会缺或被截断）；旧的 dsh-flash-sh 0.1.x 同时作为组合包装着时提示
if (fs.existsSync(path.join(pluginDir, 'lib', 'fl-bash.js'))) {
  const exe = path.join(pluginDir, 'vendor', 'win32-x64', 'flash-sh.exe');
  let want = null;
  try {
    const rawHash = fs.readFileSync(exe + '.sha256', 'utf8').replace(/^\uFEFF/, '').trim().split(/\s+/)[0];
    if (rawHash && /^[0-9a-fA-F]{64}$/.test(rawHash)) want = rawHash.toLowerCase();
  } catch {}
  // 缺 exe / 缺或坏 .sha256 / 无法读取 exe / 哈希不符一律计入 problems（fail-closed）
  if (!fs.existsSync(exe)) {
    bad('fl-bash：包里缺 vendor/win32-x64/flash-sh.exe（被杀软隔离或安装不完整？）—— 打开 fl-bash 组件时不会注册工具；重装 ' + PLUGIN);
    problems.push('随包 flash-sh.exe 缺失');
  } else {
    let got = null;
    let readErr = null;
    try { got = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(exe)).digest('hex'); }
    catch (err) { readErr = err; }
    if (!want) {
      bad('fl-bash：包里缺有效 flash-sh.exe.sha256（缺失、损坏或无法读取），无法核对 exe 完整性 —— 安装可能不完整，建议重装 ' + PLUGIN);
      problems.push('随包 flash-sh.exe.sha256 缺失或无效');
    } else if (!got) {
      bad('fl-bash：无法读取 vendor/win32-x64/flash-sh.exe 计算 sha256（' + String(readErr?.code || readErr?.message || '读取失败') + '）—— 请排查权限/杀软拦截或重装 ' + PLUGIN);
      problems.push('随包 flash-sh.exe 无法读取');
    } else if (want !== got.toLowerCase()) {
      bad('fl-bash：flash-sh.exe 的 sha256 与包里记录的不一致（' + got.slice(0, 12) + '… ≠ ' + want.slice(0, 12) + '…）—— 文件被改动或截断，重装 ' + PLUGIN);
      problems.push('随包 flash-sh.exe 的 sha256 不一致');
    } else {
      ok('fl-bash：随包的 flash-sh.exe 完整（sha256 ' + got.slice(0, 12) + '…）');
    }
  }
  try {
    const deps = Object.keys(readJsonNoBom(path.join(path.dirname(path.dirname(pluginDir)), 'package.json')).dependencies || {});
    if (deps.includes('dsh-flash-sh')) warn('profile 里还装着旧的 dsh-flash-sh（0.1.x）：与本包的 fl-bash 同开时只注册一个工具，但可能留下旧名 flash_sh —— 建议在插件页删掉 dsh-flash-sh');
  } catch {}
}
const stateFile = path.join(home, 'plan-mode-ui', 'state.json');
if (fs.existsSync(stateFile)) {
  try {
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const n = st && st.sessions ? Object.keys(st.sessions).length : 0;
    ok('状态文件有 ' + n + ' 条会话记录（最多 50 条，LRU 淘汰）');
  } catch { warn('状态文件存在但解析失败：' + stateFile); }
}

// ── 7. 旧会话的预设 id（脚本安装形态下兼查托管块内定义）────────────────────
console.log('[7] 旧会话的预设 id');
if (!flag('--sessions') && !flag('--all')) {
  info('跳过（加 --sessions 或 --all 才扫会话；' + path.join(home, 'sessions') + '）');
} else {
  const scan = await scanSessions(home, id => Object.hasOwn(state.targets, id) || CURRENT.includes(id));
  const blocked = [];
  for (const [id, files] of scan.legacy) {
    if (state.ids.has(id)) continue;
    const target = state.aliasLayer && state.targets[id];
    if (target) info(id + ' ×' + files.length + ' → ' + target);
    else blocked.push(id + ' ×' + files.length);
  }
  if (blocked.length || scan.skipped.length || state.error) {
    const parts = [];
    if (blocked.length) parts.push('未确认可用的会话预设：' + blocked.join('、'));
    if (scan.skipped.length) parts.push('无法读取 ' + scan.skipped.length + ' 个会话');
    if (state.error) parts.push('配置核实失败（' + state.error + '）');
    bad(parts.join('；'));
    problems.push('会话预设不可用或无法核实');
  } else ok('已检查 ' + scan.files + ' 个会话，未发现缺失的本包预设或别名目标');
}

// ── 8. 可选 dump-config ──────────────────────────────────────────────────────
if (flag('--dump') || flag('--all')) {
  console.log('[8] dsh --dump-config 是否认得这些预设');
  try {
    if (!state.dump || state.error) throw new Error(state.error || '没有可用的合成结果');
    const hasRow = id => state.ids.has(id);
    const expected = bundleInstalled ? required : CURRENT.filter(id => insideCount(id) > 0 || strayRows.includes(id));
    for (const id of new Set([...CURRENT, ...expected])) {
      if (hasRow(id)) ok('preset-' + id + ' 出现在合成配置里');
      else if (!expected.includes(id)) info('preset-' + id + ' 未随当前版本或安装选择提供');
      else {
        bad('preset-' + id + ' 不在合成配置里');
        problems.push('合成配置缺少 preset-' + id);
      }
    }
    for (const id of LEGACY_IDS) {
      if (hasRow(id)) {
        // 有定义 = 该行优先，别名层对它是死代码。可能是刻意保留的本机行（例如自己维护 v1/v2），
        // 也可能是升级时忘了删 —— 提醒但不计入 problems。
        info('preset-' + id + ' 在补丁层里有定义：该行优先，别名对它不生效（刻意保留可忽略）');
      } else if (state.aliasLayer && state.targets[id]) ok('preset-' + id + ' 未出现（历史 id，由兼容层解析到 ' + state.targets[id] + '）');
      else if (state.aliasLayer && !Object.hasOwn(state.map.aliases, id))
        info('preset-' + id + ' 未随已安装版本提供');
      else warn('preset-' + id + ' 未出现，未确认有可用的兼容目标');
    }
  } catch (e) {
    bad('dump-config 失败：' + String(e.message).split('\n')[0]);
    problems.push('dump-config 失败');
  }
}

// ── 9. 因精确 peer 版本不兼容会被静默禁用的 @deepseek-ai/* 插件行，及遮蔽宿主核心包的局部副本（#186）──
console.log('[9] profile 里有没有与本机 dsh 版本对不上、或遮蔽宿主核心包的 @deepseek-ai/* 本地副本');
{
  const dshVersion = tryDshVersion({ timeout: 10000 });
  const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  const SHADOW_CORE = new Set(['dsh-tool-registry-ptc', 'dsh-ptc-runtime', 'dsh-ptc-runtime-node', 'dsh-tools']);
  const nm = path.join(home, 'profiles', profile, 'node_modules', '@deepseek-ai');
  const nestedNm = path.join(pluginDir, 'node_modules', '@deepseek-ai');
  const shadowed = [];
  for (const [label, dir] of [['profile', nm], ['dsh-flash-presets', nestedNm]]) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (!SHADOW_CORE.has(entry)) continue;
      const pkgFile = path.join(dir, entry, 'package.json');
      let ver = '?';
      try { ver = readJsonNoBom(pkgFile).version || '?'; } catch { continue; }
      shadowed.push(`${label}: @deepseek-ai/${entry}@${ver}`);
    }
  }
  if (shadowed.length > 0) {
    for (const s of shadowed) info(s);
    bad('检测到 ' + shadowed.length + ' 个宿主核心运行库局部副本（即使与本机 dsh 同版本也会形成双实例，导致 PtcInspectableValue instanceof 失配，run_code 内工具报 binding resolution must be lossless JSON）');
    info('排查建议：检查 profiles/' + profile + '/pnpm-workspace.yaml 是否含 autoInstallPeers: false，并从 profile 依赖/node_modules 中移除冗余的 @deepseek-ai/dsh-{tool-registry-ptc,ptc-runtime,ptc-runtime-node,tools} 后改用 dsh plugin --profile ' + profile + ' 安装');
    problems.push('profile 局部副本遮蔽宿主核心包 ' + shadowed.length + ' 处');
  }
  const findings = [];
  let scanned = 0;
  if (!dshVersion) {
    warn('读不到 dsh 版本，跳过 peer 版本比对');
  } else if (!fs.existsSync(nm)) {
    if (shadowed.length === 0) info('该 profile 没有本地上游副本（全部走 dsh 自带解析），跳过');
  } else {
    for (const entry of fs.readdirSync(nm)) {
      const pkgFile = path.join(nm, entry, 'package.json');
      let meta;
      try { meta = readJsonNoBom(pkgFile); } catch { continue; }
      scanned += 1;
      const peers = meta.peerDependencies || {};
      for (const [dep, range] of Object.entries(peers)) {
        if (!dep.startsWith('@deepseek-ai/dsh-')) continue;
        if (typeof range !== 'string' || !EXACT.test(range)) continue;
        if (range !== dshVersion) findings.push(meta.name + '@' + meta.version + ' 要求 ' + dep + '@' + range);
      }
    }
    if (findings.length === 0) {
      if (shadowed.length === 0) ok('扫过 ' + scanned + ' 个包，没有版本对不上或遮蔽宿主核心包的副本');
      else ok('peer 版本比对扫过 ' + scanned + ' 个包，无版本失配（但仍需处理上方遮蔽副本）');
    } else {
      for (const f of findings.slice(0, 4)) info(f);
      bad(findings.length + ' 处版本对不上（挂载时该插件行会被静默禁用，它提供的工具/命令整体缺失）');
      info('本机 dsh 版本 ' + dshVersion + '；修法：dsh plugin --profile ' + profile + ' add <包名>@' + dshVersion);
      problems.push('profile 里有版本对不上的插件 ' + findings.length + ' 处');
    }
  }
}

// ── 10. 包内文件完整性（Issue #101：升级防覆盖提醒与备份）────────────────────
runPackageIntegrityCheck();

// ── --fix ────────────────────────────────────────────────────────────────────
if (flag('--fix')) {
  console.log('[fix] 就地解析 !!js');
  if (!tagLines.length) {
    ok('无需修改');
  } else {
    let resolvedText;
    try {
      const host = /^v?(\d+)\.(\d+)\./.exec(version ?? '');
      const supportsRetainTail = Boolean(host && (Number(host[1]) > 0 || Number(host[2]) >= 4));
      resolvedText = resolvePlatformTags(raw, process.platform, process.env, extractUserCompactionBasic(raw), supportsRetainTail);
    } catch (err) {
      bad('解析 !!js 失败（未改动原文件也未生成空备份）：' + String(err && err.message || err));
      problems.push('!!js 自动解析失败');
      resolvedText = null;
    }
    if (resolvedText !== null) {
      try {
        const stat = fs.lstatSync(patchPath);
        if (!stat.isFile()) {
          bad('拒绝修改非普通文件（符号链接或目录）：' + patchPath);
          problems.push('!!js 自动解析失败（非普通文件）');
        } else if (!fs.readFileSync(patchPath).equals(origBytes)) {
          bad('写回前检测到补丁文件已变化（未生成备份，也未改动原文件）：' + patchPath);
          problems.push('!!js 自动解析失败（文件已变化）');
        } else {
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
          const backup = patchPath + '.bak-doctor-' + stamp + '-' + process.pid;
          fs.writeFileSync(backup, origBytes, { flag: 'wx', mode: 0o600 });
          replacePatch(patchPath, origBytes, resolvedText);
          // 已就地修复的 !!js 项移出 problems，避免 --fix 成功后仍返回退出码 1
          for (let i = problems.length - 1; i >= 0; i--) {
            if (problems[i].startsWith('含 !!js 标签')) problems.splice(i, 1);
          }
          tagLines.length = 0;
          ok('已解析并写回；原文件备份到 ' + path.basename(backup));
          info('如需回滚：cp "' + backup + '" "' + patchPath + '"');
        }
      } catch (err) {
        bad('!!js 自动写回失败（请检查原文件与备份状态）：' + String(err && err.message || err));
        problems.push('!!js 自动解析失败');
      }
    }
  }
}

console.log('');
if (problems.length === 0) {
  console.log('结论：本次检查未发现阻断问题。若 GUI 仍然异常，');
  console.log('      下一步看浏览器 Console 的错误，以及同一份配置下用默认预设是否也异常。');
} else {
  console.log('结论：发现 ' + problems.length + ' 项 —— ' + problems.join('；'));
  // 按问题类型给对应的修法：以前不分青红皂白就让人跑 merge-presets + --fix，
  // 对「插件卡旧了」「脚本安装与插件卡叠加」根本不对症（第五轮审计 T2-4）。
  const has = (needle) => problems.some((p) => p.includes(needle));
  if (has('脚本安装 + 插件卡') || has('托管块重复')) {
    console.log('      二选一：① 只留插件卡  bash scripts/install.sh --profile ' + profile + ' --uninstall  然后确认 dsh plugin --profile ' + profile + ' add ' + pinnedSpec());
    console.log('              ② 只留脚本安装  dsh plugin --profile ' + profile + ' remove ' + PLUGIN);
  }
  if (['组合包补丁或兼容文件缺失', '组合包预设缺失', '插件声明存在但未落盘',
       '插件客户端入口缺失', '计划模式宿主入口缺失'].some(has)) {
    console.log('      重新安装插件卡：dsh plugin --profile ' + profile + ' add ' + pinnedSpec());
  }
  if (has('块外残留') || has('托管块')) {
    if (bundleInstalled) {
      console.log('      已安装组合包：移除块外残留定义，切勿再跑脚本合并：node scripts/merge-presets.mjs --patch "' + patchPath + '" --remove');
    } else {
      console.log('      认领残留、重建托管块：node scripts/merge-presets.mjs --patch "' + patchPath + '"');
    }
  }
  if (has('遮蔽宿主核心包')) {
    console.log('      清理遮蔽的宿主核心包：确认 profiles/' + profile + '/pnpm-workspace.yaml 含 autoInstallPeers: false，移除 profile 中多余的 @deepseek-ai/dsh-{tool-registry-ptc,ptc-runtime,ptc-runtime-node,tools} 副本后重启 DSH');
  }
  if (tagLines.length > 0) {
    console.log('      就地解析 !!js：node scripts/doctor.mjs --profile ' + profile + ' --fix');
  }
  console.log('      如需回滚，请先确认同目录的 ' + path.basename(patchPath) + '.bak-* 备份可用且不含 BOM。');
}
// 有 problems 时退出码 1：CI 与「体检」才能真正失败（第三轮审计 R3-8）。
// --warn-only 保留旧的「只看输出、不影响退出码」用法。
if (problems.length > 0 && !flag('--warn-only')) process.exitCode = 1;
