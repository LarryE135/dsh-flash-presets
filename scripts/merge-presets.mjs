#!/usr/bin/env node
// 跨平台 profile 补丁托管块合并器（install.sh 与 install.ps1 共用；--patch / --remove / --check；exit 3=非块状数组）。
import { BUNDLE_ONLY_PRESET_IDS, STANDALONE_PRESET_IDS } from '../lib/preset-catalog.js';
import { BEGIN, END, assertEquivalent, insertTarget, stripBlock } from './lib/managed-block.mjs';
import { readOptions } from './lib/cli-options.mjs';
import { isHistoricalInstallerRow } from './lib/standalone-history.mjs';
import { backupPatch, replacePatch } from './lib/patch-file.mjs';
import { withoutRuntimeBlock } from './lib/runtime-block.mjs';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { readItems } from './lib/patch-yaml.mjs';
import { composedRows, PRESET_PLUGIN, presetDefinitions, readProfileBundles } from './lib/preset-profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { standaloneCompaction, standaloneHost, resolvePlatformTags } from './platform-tags.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)); // never URL.pathname on Windows
const pkgInstallSpec = (() => {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
    const ver = pj.publishedVersion || pj.version;
    return ver ? 'dsh-flash-presets@' + ver : 'dsh-flash-presets';
  } catch {
    return 'dsh-flash-presets';
  }
})();
const ALL_FILES = STANDALONE_PRESET_IDS.map(id => id + '.patch.yml');
const BUNDLE_ONLY_SET = new Set(BUNDLE_ONLY_PRESET_IDS);
// --only a,b：只合并指定预设（不传时安装全部独立纯 YAML 预设；v3.5 balance 仅随插件包安装，不走脚本合并）
const opts = readOptions(['only', 'patch', 'presets-dir'], ['remove', 'check', 'installer', 'no-legacy-v3', 'no-legacy-lite', 'no-legacy-balance']);
const onlyArg = opts.only ?? null;
const FILES = onlyArg === null
  ? ALL_FILES
  : onlyArg.split(',').map(s => s.trim()).map(id => {
    const bare = id.replace(/\.patch\.yml$/, '');
    if (!bare) {
      console.error('✖ --only 中不能包含空 ID。');
      process.exit(2);
    }
    if (BUNDLE_ONLY_SET.has(bare)) {
      console.error('✖ 预设 ' + bare + ' 依赖组合包运行时插件（dsh-flash-presets/hybrid），不能通过脚本合并进独立补丁。');
      console.error('  请改用插件管理器安装组合包：dsh plugin --profile <名称> add ' + pkgInstallSpec);
      process.exit(2);
    }
    return id.endsWith('.patch.yml') ? id : id + '.patch.yml';
  });
if (new Set(FILES).size !== FILES.length || FILES.some(file => /[/\\]/.test(file))) {
  console.error('✖ --only 中不能包含重复 ID 或目录。');
  process.exit(2);
}

const flag = name => opts[name.slice(2)] === true;
const patchPath = opts.patch;
if (!patchPath) {
  console.error('用法: node scripts/merge-presets.mjs --patch <cordis.patch.yml> [--presets-dir <dir>] [--remove] [--check]');
  process.exit(1);
}
const presetsDir = path.resolve(opts['presets-dir'] ?? path.join(here, '..', 'presets'));

function detectEol(s) {
  const crlf = (s.match(/\r\n/g) || []).length;
  const lf = (s.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function standaloneBody(source, userBasicCfg, modernHost) {
  const body = resolvePlatformTags(source, process.platform, process.env, userBasicCfg, modernHost);
  return body.replace(
    /^([ \t]*)- id: tool-presentation\n\1  name: 'dsh-flash-presets\/hybrid'\s*$/m,
    modernHost
      ? "$1- id: tool-presentation\n$1  name: '@deepseek-ai/dsh-tool-registry-ptc'"
      : "$1- id: tool-presentation\n$1  name: '@deepseek-ai/dsh-agent-tool-presentation'\n$1  config:\n$1    mode: ptc",
  );
}

// 脚本安装无别名层：升级检测到旧 v3 / -lite / -balance 时追加 order:99 兼容行，全新安装不写
function buildCompatBody(id, name, desc, userBasicCfg, modernHost) {
  const src = path.join(presetsDir, 'flash-lean-ptc-v3-5.patch.yml');
  if (!fs.existsSync(src)) throw new Error('缺少兼容行源文件: ' + src);
  const text = fs.readFileSync(src, 'utf8').replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n');
  const m = /^- insert:\n/m.exec(text);
  if (!m) throw new Error('flash-lean-ptc-v3-5.patch.yml: 找不到行首的 - insert: 条目');
  let body = standaloneBody(text.slice(m.index + m[0].length).replace(/\s+$/, ''), userBasicCfg, modernHost);
  const before = body;
  body = body.replace(/^(\s*)- id: preset-flash-lean-ptc-v3-5\s*$/m, '$1- id: preset-' + id);
  body = body.replace(/^(\s*)id: flash-lean-ptc-v3-5\s*$/m, '$1id: ' + id);
  body = body.replace(/^(\s*)name: "精简·混合 v3\.5（lean-v3\.5）"\s*$/m, '$1name: "' + name + '"');
  body = body.replace(/^(\s*)order: 27\s*$/m, '$1order: 99');
  body = body.replace(/^(\s*)description: ".*"\s*$/m, '$1description: "' + desc + '"');
  if (body === before || !body.includes(id)) throw new Error('兼容行生成失败：v3.5 源文件的结构变了（' + id + '）');
  return body;
}
function buildV3CompatBody(userBasicCfg, modernHost) {
  return buildCompatBody(
    'flash-lean-ptc-v3',
    '兼容行 · 旧 v3 会话（flash-lean-ptc-v3，勿选）',
    '兼容行：只为了让脚本安装用户的旧 v3 会话还能打开，规则与 精简·混合 v3.5（纯 PTC 版）相同；新建会话请选「精简·混合 v3.5（lean-v3.5）」。',
    userBasicCfg, modernHost,
  );
}
function buildLiteCompatBody(userBasicCfg, modernHost) {
  return buildCompatBody(
    'flash-lean-ptc-v3-lite',
    '兼容行 · 旧 lite 会话（flash-lean-ptc-v3-lite，勿选）',
    '兼容行：只为了让旧 lite 会话还能打开，规则与 精简·混合 v3.5（纯 PTC 版）相同；新建会话请选「精简·混合 v3.5（lean-v3.5）」。',
    userBasicCfg, modernHost,
  );
}
function buildBalanceCompatBody(userBasicCfg, modernHost) {
  return buildCompatBody(
    'flash-lean-ptc-v3-balance',
    '兼容行 · 旧 balance 会话（flash-lean-ptc-v3-balance，勿选）',
    '兼容行：只为了让脚本安装用户的旧 balance 会话还能打开，规则与 精简·混合 v3.5（纯 PTC 版）相同；建议换用插件包以获得 v3.5 balance 混合工具与无感别名兼容。',
    userBasicCfg, modernHost,
  );
}

// 从一条预设正文里取出它的 preset id（"- id: preset-xxx"）。
function idOfBody(body) {
  const m = /^\s*-\s*id:\s*(preset-\S+)\s*(?:#.*)?$/m.exec(String(body));
  return m === null ? '' : m[1];
}

function buildBodies(opts) {
  const userBasicCfg = opts.userBasicCfg ?? null;
  const bodies = FILES.map(name => {
    const file = path.join(presetsDir, name);
    if (!fs.existsSync(file)) throw new Error('缺少预设文件: ' + file);
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n');
    const m = /^- insert:\n/m.exec(text);            // 只认行首的 - insert:（注释里也有这个词）
    if (!m) throw new Error(name + ': 找不到行首的 - insert: 条目');
    // 落盘前把 !!js 平台标签解成布尔，并将混合展示层转为宿主原生 PTC：用户机器上的独立补丁必须是普通 YAML
    return standaloneBody(text.slice(m.index + m[0].length).replace(/\s+$/, ''), userBasicCfg, opts.modern);
  });
  if (opts.legacyV3) bodies.push(buildV3CompatBody(userBasicCfg, opts.modern));
  if (opts.legacyLite) bodies.push(buildLiteCompatBody(userBasicCfg, opts.modern));
  if (opts.legacyBalance) bodies.push(buildBalanceCompatBody(userBasicCfg, opts.modern));
  return new Map(bodies.map(body => [idOfBody(body), body]));
}

function buildBlock(eol, bodies, target = {}) {
  if (!bodies.size) return ''; // 不写空块，写出来是 insert: null
  const fields = Object.entries(target).map(([key, value]) => key + ': ' + JSON.stringify(value));
  const header = '- ' + [...fields, 'insert:'].join('\n  ');
  return [BEGIN, header, ...bodies.values(), END, ''].join('\n').replace(/\n/g, eol);
}

const INSTALLER_IDS = new Set([
  ...STANDALONE_PRESET_IDS.map(id => 'preset-' + id),
  'preset-flash-lean-ptc-v3',
  'preset-flash-lean-ptc-v3-lite',
  'preset-flash-lean-ptc-v3-balance',
]);
// 比较解析后的完整行，包括数组顺序、规则正文和布尔开关。认领与生成采用独立版本选择。
function knownInstallerRows(userBasicCfg) {
  return [false, '0.4.0-alpha.1', '0.4.0-rc.2'].flatMap(modern => {
    const block = buildBlock('\n', buildBodies({ modern, legacyV3: true, legacyLite: true, legacyBalance: true, userBasicCfg }));
    return readItems(block)[0].insert;
  });
}

// 只遍历实际插入的插件组。预设内部的工具列表和顶层条件覆盖都不是注册位置。
function* insertionLists(doc) {
  const seen = new Set();
  function* visit(owner, key, parent) {
    const rows = owner[key];
    if (seen.has(rows)) throw new Error('插件组循环或重复引用，无法确定预设位置。');
    seen.add(rows);
    yield { owner, key, rows, parent };
    for (const row of rows) {
      if (row?.group === true && Array.isArray(row.config)) yield* visit(row, 'config', parent);
    }
  }
  for (const patch of doc) if (patch.insert) yield* visit(patch, 'insert', patch.id);
}

function adoptForeignRows(previous, userBasicCfg) {
  let { text, anchor, target } = previous;
  const lines = text.split(/(?<=\n)/);
  const ranges = new WeakMap();
  const doc = readItems(text, { ranges });
  const sources = [];
  let known;
  function installerRow(row, inInsert) {
    if (!INSTALLER_IDS.has(row?.id) || row.name !== PRESET_PLUGIN || row.id !== 'preset-' + row.config?.id) return false;
    // 仅 insert 内的历史四行存根是定义。顶层仅凭 name/config.id 不能区分条件覆盖。
    if (inInsert && isDeepStrictEqual(row, { id: row.id, name: row.name, config: { id: row.config.id } })) return true;
    if (isHistoricalInstallerRow(row)) return true;
    known ??= knownInstallerRows(userBasicCfg);
    return known.some(other => isDeepStrictEqual(row, other));
  }

  const custom = new Set(), conditional = [];
  for (const { owner, key, rows, parent } of insertionLists(doc)) {
    const mine = rows.filter(row => installerRow(row, true));
    if (mine.length) sources.push({ owner, key, mine });
    for (const row of rows) {
      if (row?.name !== PRESET_PLUGIN || !INSTALLER_IDS.has('preset-' + row.config?.id)) continue;
      if (!mine.includes(row)) custom.add('preset-' + row.config.id);
      if (parent) conditional.push({ parent, row });
    }
  }
  for (const owner of doc)
    if (!owner.insert && installerRow(owner, false)) sources.push({ owner, mine: [owner] });
  const adopted = sources.flatMap(({ mine }) => mine);
  const prior = [...(previous.managed ?? []), ...adopted];
  const bodies = new Map();
  if (!opts.remove) {
    // 不把几个位置的定义折叠到第一处。夹在其中的覆盖、父组和条件可能不同。
    if (sources.length + Number(!!previous.managed) > 1 || new Set(prior.map(row => row.id)).size !== prior.length)
      throw new Error('历史安装行分散或重复，无法确定原有分组和顺序，请先手动核对。');
    const registrations = composedRows(doc, { patch: true, skipDisabledGroups: false, honorDelete: false });
    const existing = presetDefinitions(registrations, { includeDisabled: true });
    for (const { parent, row } of conditional) {
      if (existing.get(row.config.id)?.id !== row.id)
        throw new Error('无法确认原有父组 ' + parent + ' 中的预设，取消写入。');
    }
    for (const id of existing.keys()) {
      if (id.startsWith('flash-lean-ptc') && !adopted.some(row => row.config.id === id))
        custom.add('preset-' + id);
    }
    const modern = standaloneHost(prior, { probeCli: opts.installer });
    const generated = buildBodies({ modern, userBasicCfg,
      legacyV3: keepLegacyV3, legacyLite: keepLegacyLite, legacyBalance: keepLegacyBalance });
    // 保留原有安装行之间的相对顺序，新增预设排在原有行之后。
    for (const id of [...prior.map(row => row.id), ...generated.keys()]) {
      if (!custom.has(id) && generated.has(id)) bodies.set(id, generated.get(id));
    }
  }

  function replace(item, replacement = '') {
    const range = ranges.get(item);
    if (!range || !/^\s*-(?:\s|$)/.test(lines[range[0]])) throw new Error('无法确定历史安装行的源范围，取消写入。');
    const [start, after] = range;
    // 不吞掉相邻条目的独立注释。删除后的结构还要与预期节点逐项比对。
    for (let i = start; i < Math.min(after, lines.length); i++) {
      if (!lines[i].trimStart().startsWith('#')) lines[i] = '';
    }
    lines[start] = replacement;
  }
  const expected = doc.slice();
  for (const { owner, key, mine } of sources) {
    if (!key || (key === 'insert' && mine.length === owner.insert.length)) {
      if (key) target = insertTarget(owner);
      anchor = ranges.get(owner)?.[0];
      replace(owner);
      expected.splice(expected.indexOf(owner), 1);
    } else {
      // 混合数组不能抽出另建根块。只替换对应行，不让托管标记包住用户的兄弟节点。
      const extra = [...bodies.keys()].filter(id => !mine.some(row => row.id === id));
      owner[key] = owner[key].flatMap(row => {
        if (!mine.includes(row)) return [row];
        const ids = [...(bodies.has(row.id) ? [row.id] : []), ...(row === mine.at(-1) ? extra : [])];
        const content = ids.map(id => bodies.get(id)).join('\n');
        const rows = content ? readItems('- insert:\n' + content)[0].insert : [];
        if (!isDeepStrictEqual(rows, [row])) {
          const start = ranges.get(row)?.[0];
          const indent = lines[start]?.match(/^ */)?.[0];
          const formatted = content.replace(/^    /gm, indent).replace(/\n/g, eol);
          replace(row, formatted ? formatted + eol : '');
        }
        return rows;
      });
      if (key === 'config' && !owner.config.length) {
        // 卸载组内最后一项也要保留父组的空数组和用户注释。
        let i = ranges.get(mine[0])[0] - 1;
        while (i >= 0 && (!lines[i].trim() || lines[i].trimStart().startsWith('#'))) i--;
        if (!/^ *config: *(?:#.*)?\s*$/.test(lines[i])) throw new Error('无法定位父组的 config，取消写入。');
        lines[i] = lines[i].replace('config:', 'config: []');
      }
      bodies.clear();
    }
  }
  const rest = lines.join('');
  assertEquivalent(rest, expected);
  const pos = anchor === undefined ? undefined : lines.slice(0, anchor).join('').length;
  return { text: rest, removed: adopted.map(row => row.id), custom: [...custom], pos, expected,
    block: buildBlock(eol, bodies, target), target };
}

const original = fs.existsSync(patchPath) ? fs.readFileSync(patchPath) : null;
let raw;
try {
  raw = original === null ? '[]\n' : new TextDecoder('utf-8', { fatal: true }).decode(original);
  // 第六轮审计 P1-C10 + P2-21：先剥离全部前导 UTF-8 BOM（\uFEFF），确保 withoutRuntimeBlock 与缩进判定均不受多重 BOM 干扰。
  raw = raw.replace(/^\uFEFF+/, '');
  // 两个安装器共用。先在内存中撤常驻块，再撤预设块，任何一步失败都不碰原文件。
  if (opts.installer && !opts.remove) readProfileBundles(path.dirname(path.resolve(patchPath)));
  if (opts.installer && opts.remove) {
    const cleaned = withoutRuntimeBlock(raw);
    if (cleaned !== raw) {
      const before = readItems(raw);
      const after = readItems(cleaned);
      const marker = { id: 'ptc-runtime', config: { executionMode: 'persistent-in-memory' } };
      let j = 0;
      for (const item of before) {
        if (isDeepStrictEqual(item, after[j])) j++;
        else if (!isDeepStrictEqual(item, marker)) throw new Error('撤销常驻块会改变用户配置');
      }
      if (j !== after.length) throw new Error('撤销常驻块会改变用户配置');
    }
    raw = cleaned;
  }
} catch (error) {
  console.error('✖ 无法处理原补丁，未写入。' + error.message);
  process.exit(1);
}
const eol = detectEol(raw);
// 旧托管块 / 旧裸行里出现过 -lite 或 -balance → 这次升级要带一行 order:99 兼容行（除非显式 --no-legacy-* 或 --remove）
const legacyDefinitions = new Set();
let previous;
try {
  const first = raw.split(/\r?\n/).find(l => l.trim() && !l.trimStart().startsWith('#'));
  if (first && !/^-(?:\s|$)/.test(first) && !/^\[ *\](?:\s*#.*)?$/.test(first)) {
    console.error('✖ 该补丁文件不是「块状数组」形式，未写入。');
    process.exit(3);
  }
  previous = stripBlock(raw);
  for (const row of previous.managed ?? []) legacyDefinitions.add(row.config.id);
  for (const { rows } of insertionLists(readItems(previous.text))) {
    for (const item of rows)
      if (item?.name === PRESET_PLUGIN && item.id === 'preset-' + item.config?.id)
        legacyDefinitions.add(item.config.id);
  }
} catch (error) {
  console.error('✖ 无法安全解析原补丁，未写入。' + error.message);
  process.exit(1);
}
const hadLegacyV3 = legacyDefinitions.has('flash-lean-ptc-v3');
const keepLegacyV3 = hadLegacyV3 && !flag('--no-legacy-v3');
if (hadLegacyV3 && !flag('--remove')) {
  console.log(keepLegacyV3
    ? '检测到旧安装写过 flash-lean-ptc-v3：本次会额外写一行 order:99 兼容行（脚本安装没有别名层，否则那些会话会打不开）；建议换用插件包（dsh plugin add）以获得 v3.5 混合工具与无感隐藏兼容。'
    : '检测到旧安装写过 flash-lean-ptc-v3，但已按 --no-legacy-v3 跳过兼容行');
}
const hadLegacyLite = legacyDefinitions.has('flash-lean-ptc-v3-lite');
const keepLegacyLite = hadLegacyLite && !flag('--no-legacy-lite');
if (hadLegacyLite && !flag('--remove')) {
  console.log(keepLegacyLite
    ? '检测到旧安装写过 flash-lean-ptc-v3-lite：本次会额外写一行兼容行（脚本安装没有别名层，否则那些会话会打不开）'
    : '检测到旧安装写过 flash-lean-ptc-v3-lite，但已按 --no-legacy-lite 跳过兼容行');
}
const hadLegacyBalance = legacyDefinitions.has('flash-lean-ptc-v3-balance');
const keepLegacyBalance = hadLegacyBalance && !flag('--no-legacy-balance');
if (hadLegacyBalance && !flag('--remove')) {
  console.log(keepLegacyBalance
    ? '检测到旧安装写过 flash-lean-ptc-v3-balance：本次会额外写一行 order:99 兼容行（脚本安装没有别名层，否则那些会话会打不开）；建议换用插件包（dsh plugin add）以获得 v3.5 balance 混合工具与无感隐藏兼容。'
    : '检测到旧安装写过 flash-lean-ptc-v3-balance，但已按 --no-legacy-balance 跳过兼容行');
}
const isEmptyArray = s => /^\[\s*\](?:\s*#.*)?$/.test(s.trim());
// 写盘前的结构闸：顶层只能是块状数组（每个顶层行都以 "-" 开头）或 "[]"。
// 卸载路径以前没有任何兜底 —— 半条残留会被静默写回，profile 直接起不来（第四轮审计 P0）。
const looksLikeYamlArray = (s) => {
  const rows = s.split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
  if (rows.length === 0) return false;
  if (rows.length === 1 && isEmptyArray(rows[0])) return true;
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i];
    if (/^\s/.test(line)) {
      // 缩进行只有在「已经出现过顶层 - 行」之后才算上一条目的续行；
      // 一上来就缩进 = 根序列缩进，YAML 非法（第五轮审计 P1-3）。
      if (i === 0) return false;
      continue;
    }
    if (isEmptyArray(line)) return false;                // "[]" 后面还跟着内容
    if (!/^-(?:\s|$)/.test(line)) return false;          // 顶层出现非数组行
  }
  return true;
};

// issue #25：脚本路径是整块替换旧托管块 —— 被移除的预设（v1/v2/v3.6/v3.7）会被换成现役预设，
// 而这条路径没有别名层，引用被移除 id 的旧会话会打不开。安装前先把「会被丢掉哪些」记下来。
const droppedLegacy = ['flash-lean-ptc-v1', 'flash-lean-ptc-v2', 'flash-lean-ptc-v3-6', 'flash-lean-ptc-v3-7']
  .filter(id => legacyDefinitions.has(id));
let out;
let adopted = [];
let keptCustom = [];
try {
  const userBasicCfg = standaloneCompaction(previous.text);
  const adopt = adoptForeignRows(previous, userBasicCfg);
  keptCustom = adopt.custom;
  raw = adopt.text;
  adopted = adopt.removed;
  if (flag('--remove')) {
    const body = raw.split(/\r?\n/).filter(l => l.trim() && !l.trimStart().startsWith('#'));
    if (body.length === 0) {
      const cmts = raw.split(/\r?\n/).filter(l => l.trim() && l.trimStart().startsWith('#')).join(eol);
      out = (cmts ? cmts.replace(/\s+$/, '') + eol : '') + '[]' + eol;
    } else {
      out = raw;                      // 原样保留用户原有内容与尾随空行
    }
  } else {
    const body = raw.split(/\r?\n/).filter(l => l.trim() && !l.trimStart().startsWith('#'));
    const block = adopt.block;
    if (adopt.pos !== undefined && block && !body.some(isEmptyArray)) {
      out = raw.slice(0, adopt.pos) + block + raw.slice(adopt.pos);
    } else if (body.length === 0 || (body.length === 1 && isEmptyArray(body[0]))) {
      const kept = raw.split(/\r?\n/).filter(l => !isEmptyArray(l)).join(eol).replace(/\s+$/, '');
      if (block === '') {
        // 全被跳过或空块时必须保留合法空数组 []，避免写出纯注释（js-yaml 解析为 undefined）
        out = (kept.trim() ? kept + eol : '') + '[]' + eol;
      } else {
        out = (kept.trim() ? kept + eol : '') + block;
      }
    } else if (/^-(?:\s|$)/.test(body[0].trimStart())) {
      // |+ 和 >+ 会保留行尾空格和空行。顶层标记本身已足以分隔两段。
      out = raw + (block && !raw.endsWith('\n') ? eol : '') + block;
    } else {
      console.error('✖ 该补丁文件不是「块状数组」形式（可能是 [{...}] 之类的流式写法）。');
      console.error('  请先把这个文件改回块状数组（形如 `[]` 或 `- ...` 开头），再跑一次。');
      process.exit(3);
    }
  }
  // 安装与卸载均在写盘前重新解析，确认只改了已认领节点，缺少 js-yaml 时同样执行。
  const candidate = stripBlock(out);
  assertEquivalent(candidate.text, adopt.expected);
  if (adopt.block && !isDeepStrictEqual(candidate.target, adopt.target ?? {}))
    throw new Error('原有预设的父组或定位条件发生变化，取消写入。');
  if (!opts.remove) {
    const result = composedRows(readItems(out), { patch: true, honorDelete: false, skipDisabledGroups: false });
    const installed = presetDefinitions(result, { includeDisabled: true });
    for (const file of FILES) {
      const id = file.replace(/\.patch\.yml$/, '');
      if (!installed.has(id)) throw new Error('无法确认插入预设：' + id);
    }
  }
} catch (e) {
  console.error('✖ ' + e.message);
  process.exit(1);
}

if (!looksLikeYamlArray(out)) {
  console.error('✖ 生成的结果不是块状数组 YAML，已中止（未写入任何内容）。');
  console.error('  如果原文件使用了流式 YAML（如 [{...}]），请先手工改成块状数组（每条以 `- ` 开头）后再试；');
  console.error('  否则请备份该文件后贴到 issue 里 —— 这类损坏我们宁可拒绝，也不写半个文件。');
  process.exit(3);
}

const rows = [...out.matchAll(/^\s+- id: ['"]?(preset-[^\s'"]+)['"]?\s*(?:#.*)?$/gm)].map(m => m[1]);
if (adopted.length > 0) {
  console.log('已认领托管块外的历史残留: ' + adopted.join(', ') + (opts.remove ? '（卸载）' : '（按原位置更新）'));
}
if (keptCustom.length > 0) {
  const managed = keptCustom.filter((id) => INSTALLER_IDS.has(id));
  const foreign = keptCustom.filter((id) => !managed.includes(id));
  if (managed.length > 0) {
    console.log('以下行未匹配安装器原文，已保留，请手动核对：' + managed.join(', '));
  }
  if (foreign.length > 0) {
    console.log('已保留你自己加的预设行: ' + foreign.join(', ') + '（不在安装器管理的 id 内；不动它）');
  }
}
if (flag('--check')) {
  console.log('将写入的预设行: ' + (rows.length ? rows.join(', ') : '（无）'));
  process.exit(0);
}
const absPatch = path.resolve(patchPath);
fs.mkdirSync(path.dirname(absPatch), { recursive: true });
// 校验候选文本，绝不把尚未通过校验的配置暴露给热重载，也不用旧备份强制回滚。
if (opts.installer) {
  if (original === null) throw new Error('待安装的补丁不存在');
  if (!opts.remove) {
    const check = spawnSync(process.execPath, [path.join(here, 'verify-yaml.mjs'), '-', '--expect=' + FILES.join(',')],
      { input: out, encoding: 'utf8', windowsHide: true });
    if (check.status === 2) console.warn('⚠ 外部 YAML 校验已跳过，候选补丁已通过合并器的结构检查。');
    else if (check.status !== 0) {
      console.error('✖ YAML 校验未通过，未写入。', check.error?.message || '', check.stdout || '', check.stderr || '');
      process.exit(1);
    } else console.log('YAML 校验通过。');
  }
  const backup = backupPatch(absPatch, original);
  console.log('已备份 ' + absPatch + ' → ' + path.basename(backup));
}
replacePatch(absPatch, original, out);
console.log('预设行: ' + (rows.length ? rows.join(', ') : '（无）'));

if (droppedLegacy.length > 0 && !flag('--remove')) {
  console.log('⚠ 旧托管块里还有 ' + droppedLegacy.join(' / ') + '：这次升级会移除它们。');
  console.log('  脚本安装没有旧 id 兜底（别名层只随插件卡发行）：引用这些 id 的旧会话会打不开。');
  console.log('  需要旧会话继续可打开，请改用插件卡安装：dsh plugin --profile <名称> add ' + pkgInstallSpec);
}
