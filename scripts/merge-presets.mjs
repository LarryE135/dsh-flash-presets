#!/usr/bin/env node
// 跨平台 profile 补丁托管块合并器（install.sh 与 install.ps1 共用；--patch / --remove / --check；exit 3=非块状数组）。
import { BUNDLE_ONLY_PRESET_IDS, PRESET_IDS, STANDALONE_PRESET_IDS } from '../lib/preset-catalog.js';
import { readOptions } from './lib/cli-options.mjs';
import { tryDshVersion } from './lib/run-dsh.mjs';
import { backupPatch, replacePatch } from './lib/patch-file.mjs';
import { withoutRuntimeBlock } from './lib/runtime-block.mjs';
import { spawnSync } from 'node:child_process';
import { presetRows } from './lib/preset-profile.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractUserCompactionBasic, nonScalarStructureLines, resolvePlatformTags } from './platform-tags.mjs';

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
const BEGIN = '# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>';
const END = '# <<< dsh-flash-presets: managed block <<<';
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

// 独立安装只能写普通 YAML。0.4 起宿主移除了旧展示层，同时需要显式开启 retainTail。
// 只在安装器运行时查询一次 CLI，离线合并和未安装 CLI 时沿用旧格式。
const host = opts.installer && !opts.remove && /^v?(\d+)\.(\d+)\./.exec(tryDshVersion({ timeout: 10000 }) ?? '');
const modern = Boolean(host && (Number(host[1]) > 0 || Number(host[2]) >= 4));
function standaloneBody(source, userBasicCfg) {
  const body = resolvePlatformTags(source, process.platform, process.env, userBasicCfg, modern);
  return body.replace(
    /^([ \t]*)- id: tool-presentation\n\1  name: 'dsh-flash-presets\/hybrid'\s*$/m,
    modern
      ? "$1- id: tool-presentation\n$1  name: '@deepseek-ai/dsh-tool-registry-ptc'"
      : "$1- id: tool-presentation\n$1  name: '@deepseek-ai/dsh-agent-tool-presentation'\n$1  config:\n$1    mode: ptc",
  );
}

// 脚本安装无别名层：升级检测到旧 v3 / -lite / -balance 时追加 order:99 兼容行，全新安装不写
function buildCompatBody(id, name, desc, userBasicCfg = null) {
  const src = path.join(presetsDir, 'flash-lean-ptc-v3-5.patch.yml');
  if (!fs.existsSync(src)) throw new Error('缺少兼容行源文件: ' + src);
  const text = fs.readFileSync(src, 'utf8').replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n');
  const m = /^- insert:\n/m.exec(text);
  if (!m) throw new Error('flash-lean-ptc-v3-5.patch.yml: 找不到行首的 - insert: 条目');
  let body = standaloneBody(text.slice(m.index + m[0].length).replace(/\s+$/, ''), userBasicCfg);
  const before = body;
  body = body.replace(/^(\s*)- id: preset-flash-lean-ptc-v3-5\s*$/m, '$1- id: preset-' + id);
  body = body.replace(/^(\s*)id: flash-lean-ptc-v3-5\s*$/m, '$1id: ' + id);
  body = body.replace(/^(\s*)name: "精简·混合 v3\.5（lean-v3\.5）"\s*$/m, '$1name: "' + name + '"');
  body = body.replace(/^(\s*)order: 27\s*$/m, '$1order: 99');
  body = body.replace(/^(\s*)description: ".*"\s*$/m, '$1description: "' + desc + '"');
  if (body === before || !body.includes(id)) throw new Error('兼容行生成失败：v3.5 源文件的结构变了（' + id + '）');
  return body;
}
function buildV3CompatBody(userBasicCfg = null) {
  return buildCompatBody(
    'flash-lean-ptc-v3',
    '兼容行 · 旧 v3 会话（flash-lean-ptc-v3，勿选）',
    '兼容行：只为了让脚本安装用户的旧 v3 会话还能打开，规则与 精简·混合 v3.5（纯 PTC 版）相同；新建会话请选「精简·混合 v3.5（lean-v3.5）」。',
    userBasicCfg,
  );
}
function buildLiteCompatBody(userBasicCfg = null) {
  return buildCompatBody(
    'flash-lean-ptc-v3-lite',
    '兼容行 · 旧 lite 会话（flash-lean-ptc-v3-lite，勿选）',
    '兼容行：只为了让旧 lite 会话还能打开，规则与 精简·混合 v3.5（纯 PTC 版）相同；新建会话请选「精简·混合 v3.5（lean-v3.5）」。',
    userBasicCfg,
  );
}
function buildBalanceCompatBody(userBasicCfg = null) {
  return buildCompatBody(
    'flash-lean-ptc-v3-balance',
    '兼容行 · 旧 balance 会话（flash-lean-ptc-v3-balance，勿选）',
    '兼容行：只为了让脚本安装用户的旧 balance 会话还能打开，规则与 精简·混合 v3.5（纯 PTC 版）相同；建议换用插件包以获得 v3.5 balance 混合工具与无感别名兼容。',
    userBasicCfg,
  );
}

// 从一条预设正文里取出它的 preset id（"- id: preset-xxx"）。
function idOfBody(body) {
  const m = /^\s*-\s*id:\s*(preset-\S+)\s*(?:#.*)?$/m.exec(String(body));
  return m === null ? '' : m[1];
}

// opts.skipIds：用户改过的那几条 id —— 不再写我们的一份，否则同 id 会有两张卡。
function buildBlock(eol = '\n', opts = {}) {
  const skip = opts.skipIds instanceof Set ? opts.skipIds : new Set(opts.skipIds || []);
  const userBasicCfg = opts.userBasicCfg ?? null;
  const bodies = FILES.map(name => {
    const file = path.join(presetsDir, name);
    if (!fs.existsSync(file)) throw new Error('缺少预设文件: ' + file);
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n');
    const m = /^- insert:\n/m.exec(text);            // 只认行首的 - insert:（注释里也有这个词）
    if (!m) throw new Error(name + ': 找不到行首的 - insert: 条目');
    // 落盘前把 !!js 平台标签解成布尔，并将混合展示层转为宿主原生 PTC：用户机器上的独立补丁必须是普通 YAML
    return standaloneBody(text.slice(m.index + m[0].length).replace(/\s+$/, ''), userBasicCfg);
  }).filter((body) => !skip.has(idOfBody(body)));
  if (opts.legacyV3 === true) {
    const v3 = buildV3CompatBody(userBasicCfg);
    if (!skip.has(idOfBody(v3))) bodies.push(v3);
  }
  if (opts.legacyLite === true) {
    const lite = buildLiteCompatBody(userBasicCfg);
    if (!skip.has(idOfBody(lite))) bodies.push(lite);
  }
  if (opts.legacyBalance === true) {
    const bal = buildBalanceCompatBody(userBasicCfg);
    if (!skip.has(idOfBody(bal))) bodies.push(bal);
  }
  if (bodies.length === 0) return '';   // 全被 skipIds 跳过：不写空块，写出来是 insert: null
  return (BEGIN + '\n- insert:\n' + bodies.join('\n') + '\n' + END + '\n').replace(/\n/g, eol);
}

function stripBlock(raw) {
  let skip = false;
  let insertSeen = false;
  const out = [];
  for (const line of raw.split(/(?<=\n)/)) {
    if (line.trimEnd() === BEGIN) {
      if (skip) throw new Error('托管块嵌套或重复：BEGIN 标记出现两次且未闭合');
      insertSeen = false;
      skip = true;
      continue;
    }
    if (line.trimEnd() === END) {
      if (!skip) throw new Error('托管块存在孤儿结束标记（' + END + '），已中止，请先检查补丁文件');
      skip = false;
      continue;
    }
    if (skip && /^[^\s#]/.test(line)) {
      if (insertSeen || !/^-\s+insert:\s*(?:#.*)?$/.test(line.trimEnd()))
        throw new Error('托管块中存在其他顶层配置，取消写入以免误删。');
      insertSeen = true;
    }
    if (!skip) out.push(line);
  }
  if (skip) throw new Error('托管块缺少结束标记（' + END + '），已中止，避免误删文件其余内容');
  return out.join('');
}

// 仅认领本脚本安装器产出的独立行（v3.5 及升级期 v3 / -lite / -balance 兼容行），不动用户自加的行或仅组合包预设
const INSTALLER_IDS = new Set([
  ...STANDALONE_PRESET_IDS.map(id => 'preset-' + id),
  'preset-flash-lean-ptc-v3',
  'preset-flash-lean-ptc-v3-lite',
  'preset-flash-lean-ptc-v3-balance',
]);

// 去行尾空白、去空行、抹掉公共缩进：用户复制粘贴常改缩进，语义一样就不该算「改过」。
function normalizeEntry(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '');
  let min = Infinity;
  for (const l of lines) min = Math.min(min, l.match(/^(\s*)/)[1].length);
  if (!Number.isFinite(min)) return '';
  return lines.map((l) => l.slice(min)).join('\n');
}

// 按「- id: preset-xxx」切条目（indent 是条目行的缩进），返回 [{ id, text }]。
function splitEntries(lines, indent) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)-\s*id:\s*(\S+)\s*(?:#.*)?$/);
    if (!m || m[1].length !== indent) continue;
    const chunks = [lines[i]];
    let j = i + 1;
    while (j < lines.length && (lines[j].trim() === '' || lines[j].match(/^(\s*)/)[1].length > indent)) {
      chunks.push(lines[j]);
      j++;
    }
    out.push({ id: m[2], text: chunks.join('\n') });
    i = j - 1;
  }
  return out;
}

// 逐行认领：条目所有行必须均为安装器已知行（保留用户手改/增删过的预设行）
let installerEntries = null;
let installerEntriesKey = null;
function installerEntryMap(userBasicCfg = null) {
  const cacheKey = JSON.stringify(userBasicCfg ?? null);
  if (installerEntries !== null && installerEntriesKey === cacheKey) return installerEntries;
  const map = new Map();
  const block = buildBlock('\n', {
    legacyV3: keepLegacyV3 === true,
    legacyLite: keepLegacyLite === true,
    legacyBalance: keepLegacyBalance === true,
    userBasicCfg,
  });
  for (const e of splitEntries(block.split('\n'), 4)) map.set(e.id, normalizeEntry(e.text));
  installerEntries = map;
  installerEntriesKey = cacheKey;
  return map;
}

function unquoteId(raw) {
  const s = String(raw).trim();
  if (s.length >= 2 && ((s[0] === "'" && s[s.length - 1] === "'") || (s[0] === '"' && s[s.length - 1] === '"'))) {
    return s.slice(1, -1);
  }
  return s;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function isTopLevelPresetDef(entryText, expectedId = '') {
  const norm = String(entryText).replace(/\r\n/g, '\n');
  const rawLines = norm.split('\n');
  const struct = nonScalarStructureLines(norm);
  const m0 = /^(\s*)-\s+id:\s*(\S+)\s*(?:#.*)?$/.exec(rawLines[0] || '');
  const propIndent = m0 ? rawLines[0].indexOf('id:', m0[1].length) : 2;
  const bareId = (expectedId || (m0 ? unquoteId(m0[2]) : '')).replace(/^preset-/, '');
  if (!bareId) return false;
  const idValRe = new RegExp('^\\s+id:\\s*([\'"]?)' + escapeRe(bareId) + '\\1\\s*(?:#.*)?$');
  const flowIdRe = new RegExp('(?:^|,)\\s*[\'"]?id[\'"]?\\s*:\\s*([\'"]?)' + escapeRe(bareId) + '\\1(?:\\s*,|\\s*$)');
  let hasName = false;
  let hasConfigId = false;
  let inConfig = false;
  let cfgChildIndent = -1;
  for (let idx = 1; idx < rawLines.length; idx++) {
    if (!struct[idx] || !struct[idx].trim()) continue;
    const l = rawLines[idx];
    const ind = l.length - l.trimStart().length;
    if (ind === propIndent) {
      inConfig = false;
      cfgChildIndent = -1;
      if (/^\s+name:\s*(['"]?)@deepseek-ai\/dsh-agent-preset\1\s*(?:#.*)?$/.test(l)) hasName = true;
      else if (/^\s+config:\s*(?:#.*)?$/.test(l)) inConfig = true;
      else {
        const flow = /^\s+config:\s*\{([^}]*)\}\s*(?:#.*)?$/.exec(l);
        if (flow && flowIdRe.test(flow[1])) hasConfigId = true;
      }
    } else if (inConfig && ind > propIndent) {
      if (cfgChildIndent < 0) cfgChildIndent = ind;
      if (ind === cfgChildIndent && idValRe.test(l)) hasConfigId = true;
    }
  }
  return hasName && hasConfigId;
}

// 两层判据：结构匹配 + 条目每行均属于安装器已知行集 + 含根级与嵌套子插件 disabled 状态栈精确一致
function entryLineSet(text) {
  return new Set(normalizeEntry(text).split('\n').map((l) =>
    l.replace(/\s+/g, ' ').replace(/^( ?(?:-\s*)?(?:id|name): )(['"])([^'"\\]+)\2$/, '$1$3')
  ));
}

function pluginDisabledMap(text) {
  const map = new Map();
  const lines = normalizeEntry(text).split('\n');
  // 维护 (indent, propIndent, id) 栈：同时捕获顶层预设 disabled: true 与任意列对齐（2/3/4 空格）的子插件 disabled: true
  const stack = [];
  for (const line of lines) {
    const ind = (line.match(/^(\s*)/) || ['', ''])[1].length;
    while (stack.length > 0 && ind <= stack[stack.length - 1].indent) stack.pop();
    const mId = /^(\s*)-\s+id:\s*(\S+)\s*(?:#.*)?$/.exec(line);
    if (mId) {
      const id = unquoteId(mId[2]);
      const propIndent = line.indexOf('id:', mId[1].length);
      stack.push({ indent: mId[1].length, propIndent, id });
      if (!map.has(id)) map.set(id, null);
      continue;
    }
    const mDis = /^\s*disabled:\s*(.+?)\s*(?:#.*)?$/.exec(line);
    if (mDis && stack.length > 0) {
      // 只有挂在某 - id: 直接子级缩进（与 id: 列对齐）的 disabled 才属于该插件/预设条目
      for (let s = stack.length - 1; s >= 0; s--) {
        if (ind === stack[s].propIndent) {
          map.set(stack[s].id, mDis[1]);
          break;
        }
      }
    }
  }
  return map;
}

function isInstallerEntry(id, text, userBasicCfg = null) {
  if (!INSTALLER_IDS.has(id)) return false;
  const bare = id.replace(/^preset-/, '');
  const body = String(text);
  if (!/^\s*name:\s*['"]?@deepseek-ai\/dsh-agent-preset['"]?\s*$/m.test(body)) return false;
  if (!new RegExp('^\\s*id:\\s*[\'"]?' + bare + '[\'"]?\\s*$', 'm').test(body)) return false;
  const expect = installerEntryMap(userBasicCfg).get(id);
  if (expect === undefined) return false;
  const theirs = entryLineSet(expect);
  const bodyLines = entryLineSet(body);
  for (const line of bodyLines) if (!theirs.has(line)) return false;
  const bodyPlugins = pluginDisabledMap(body);
  const expectPlugins = pluginDisabledMap(expect);
  // 根预设自身的 disabled 状态必须一致（防用户给整个预设加 disabled: true 被覆盖）
  if ((bodyPlugins.get(id) ?? null) !== (expectPlugins.get(id) ?? null)) return false;
  // 除 4 行精简存根（无 plugins/suffix/disabled）外，完整条目必须与安装器子插件数和行集完全一致，
  // 避免用户删掉某个 disabled: true 插件或删掉部分规则后被静默认领覆盖。
  const isMinimalStub = bodyPlugins.size <= 1 && !/^\s*(?:plugins|suffix|disabled|description):/m.test(body);
  if (!isMinimalStub) {
    if (bodyPlugins.size !== expectPlugins.size) return false;
    for (const [pid, dis] of bodyPlugins) {
      if (!expectPlugins.has(pid) || expectPlugins.get(pid) !== dis) return false;
    }
    if (bodyLines.size !== theirs.size) return false;
  }
  return true;
}

const lead = (s) => (s.match(/^\s*/) || [''])[0].length;
const isCommentLine = (s) => s.trimStart().startsWith('#');

// 按缩进归零判定条目末行（内部可能含空行，如 suffix: |-）
function entryRange(lines, start, indent) {
  let end = start;
  let j = start + 1;
  while (j < lines.length) {
    const raw = lines[j].replace(/\r?\n$/, '');
    if (raw.trim() === '') {
      let k = j + 1;
      while (k < lines.length && lines[k].trim() === '') k++;
      if (k < lines.length && lead(lines[k].replace(/\n$/, '')) > indent) { j = k; continue; }
      break;
    }
    if (lead(raw) <= indent) break;
    end = j;
    j++;
  }
  return end;
}

// 逐条认领托管块外的历史残留预设行（按缩进算边界，保留同数组内其他条目与注释）
function adoptForeignRows(text, userBasicCfg = null) {
  const lines = text.split(/(?<=\n)/);
  // 去掉行尾的 CRLF/LF 再匹配：CRLF 文件里 \r 会让 (?:#.*)?$ 失配，带行尾注释的包装行就漏认，
  // 结果是同 id 两份（第五轮审计 P1-1，Windows 用户直接命中）。
  const bare = (i) => lines[i].replace(/\r?\n$/, '');
  const drop = new Set();
  const removed = [];
  const kept = [];
  const adoptOne = (start, indent, rawId) => {
    const id = unquoteId(rawId);
    const end = entryRange(lines, start, indent);
    const entryText = lines.slice(start, end + 1).join('');
    if (!isInstallerEntry(id, entryText, userBasicCfg)) {
      if (/^preset-flash-lean-ptc/.test(id) && (indent > 0 || isTopLevelPresetDef(entryText, id))) {
        kept.push(id);
      }
      return false;
    }
    removed.push(id);
    for (let k = start; k <= end; k++) drop.add(k);
    return true;
  };
  let i = 0;
  while (i < lines.length) {
    const line = bare(i);
    const isInsertHead = /^-\s+insert:\s*(?:#.*)?$/.test(line);
    const isAnchorHead = /^-\s+(?:before|after):\s*.+$/.test(line);
    const isGroupInsertHead = !isInsertHead && !isAnchorHead && /^-\s+id:\s*\S+\s*(?:#.*)?$/.test(line) && (() => {
      const keyInd = lead(line.replace(/^-/, ' '));
      for (let k = i + 1; k < lines.length; k++) {
        const bk = bare(k);
        if (bk.trim() === '' || isCommentLine(bk)) continue;
        const ind = lead(bk);
        if (ind === 0) break;
        if (ind === keyInd && /^\s*insert:\s*(?:#.*)?$/.test(bk)) return true;
      }
      return false;
    })();
    if (isInsertHead || isAnchorHead || isGroupInsertHead) {
      let j = i + 1;
      const bodyIdx = [];
      // 仅收集属于当前顶层 - insert: / - before: / - after: / - id: <group>\n  insert: 项的缩进行/空行/注释；遇顶层非注释非空行（含裸 `-`）停止
      while (j < lines.length) {
        const b = bare(j);
        if (b.trim() !== '' && !isCommentLine(b) && lead(b) === 0) break;
        bodyIdx.push(j);
        j++;
      }
      // 分离属于 insert 序列的条目 vs 同级兄弟键（如 before: / after: / id:，与 insert 同级缩进）
      const keyIndent = lead(line.replace(/^-/, ' '));
      const starts = [];
      let hasSiblingKey = isAnchorHead || isGroupInsertHead;
      let inInsertSeq = isInsertHead;
      const seqIdx = [];
      for (const k of bodyIdx) {
        const bk = bare(k);
        if (bk.trim() !== '' && !isCommentLine(bk) && lead(bk) === keyIndent && !/^\s*-/.test(bk)) {
          if (/^\s*insert:\s*(?:#.*)?$/.test(bk)) {
            inInsertSeq = true;
          } else {
            hasSiblingKey = true;
            inInsertSeq = false;
          }
          continue;
        }
        if (inInsertSeq) {
          seqIdx.push(k);
          if (/^\s*-\s+id:\s*\S+/.test(bk)) starts.push(k);
        }
      }
      if (starts.length > 0) {
        const minIndent = Math.min(...starts.map((k) => lead(bare(k))));
        let touched = false;
        for (const k of starts) {
          if (lead(bare(k)) !== minIndent) continue;
          const m = bare(k).match(/^\s*-\s+id:\s*(\S+)\s*(?:#.*)?$/);
          if (m && adoptOne(k, minIndent, m[1])) touched = true;
        }
        const survives = seqIdx.filter((k) => !drop.has(k) && bare(k).trim() !== '');
        if (touched && !survives.some((k) => /^\s*-(?:\s|$)/.test(bare(k)))) {
          if (hasSiblingKey) {
            // 若 - insert: 带 before:/after: 等同级键，仅在整块都无残留时一并删掉整个 wrapper，避免留下无 insert 的残缺对象
            for (const k of [i, ...bodyIdx]) {
              if (!isCommentLine(bare(k))) drop.add(k);
              else lines[k] = bare(k).trimStart() + eol;
            }
          } else {
            // 数组里只剩注释（或什么都不剩）：摘掉 - insert: 行本身；注释提到顶层，不连坐删除
            drop.add(i);
            for (const k of survives) {
              if (isCommentLine(bare(k))) lines[k] = bare(k).trimStart() + eol;
            }
          }
        }
      }
      i = j;
      continue;
    }
    const m = /^-\s*id:\s*(\S+)\s*(?:#.*)?$/.exec(line);
    if (m) {
      adoptOne(i, 0, m[1]);
      i = entryRange(lines, i, 0) + 1;
      continue;
    }
    i++;
  }
  return { text: lines.filter((_, k) => !drop.has(k)).join(''), removed, kept };
}

const original = fs.existsSync(patchPath) ? fs.readFileSync(patchPath) : null;
let raw;
try {
  raw = original === null ? '[]\n' : new TextDecoder('utf-8', { fatal: true }).decode(original);
  // 第六轮审计 P1-C10 + P2-21：先剥离全部前导 UTF-8 BOM（\uFEFF），确保 withoutRuntimeBlock 与缩进判定均不受多重 BOM 干扰。
  raw = raw.replace(/^\uFEFF+/, '');
  // 两个安装器共用。先在内存中撤常驻块，再撤预设块，任何一步失败都不碰原文件。
  if (opts.installer && opts.remove) raw = withoutRuntimeBlock(raw);
} catch (error) {
  console.error('✖ 无法处理原补丁，未写入。' + error.message);
  process.exit(1);
}
const eol = detectEol(raw);
// 旧托管块 / 旧裸行里出现过 -lite 或 -balance → 这次升级要带一行 order:99 兼容行（除非显式 --no-legacy-* 或 --remove）
const legacyDefinitions = new Set();
try {
  for (const row of presetRows(raw)) {
    if (row.name === '@deepseek-ai/dsh-agent-preset' && row.config?.id && row.id === 'preset-' + row.config.id)
      legacyDefinitions.add(row.config.id);
  }
} catch {
  // 其它插件可能使用额外 YAML 标签。仍只匹配已知预设行的直接子字段。
  for (const m of raw.matchAll(/^([ \t]*)- id: ['"]?preset-(flash-lean[\w-]+)['"]?[ \t]*(?:#.*)?\r?\n\1  name: ['"]?@deepseek-ai\/dsh-agent-preset['"]?[ \t]*\r?\n\1  config:\s*\r?\n\1    id: ['"]?\2['"]?[ \t]*\r?$/gm))
    legacyDefinitions.add(m[2]);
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
  raw = stripBlock(raw);
  const userBasicCfg = extractUserCompactionBasic(raw);
  const adopt = adoptForeignRows(raw, userBasicCfg);
  raw = adopt.text;
  adopted = adopt.removed;
  keptCustom = adopt.kept;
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
    const block = buildBlock(eol, {
      legacyV3: keepLegacyV3,
      legacyLite: keepLegacyLite,
      legacyBalance: keepLegacyBalance,
      skipIds: new Set(keptCustom),
      userBasicCfg,
    });
    if (body.length === 0 || (body.length === 1 && isEmptyArray(body[0]))) {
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
  console.log('已认领托管块外的历史残留: ' + adopted.join(', ') + '（内容与安装器写入的一致，已由托管块取代）');
}
if (keptCustom.length > 0) {
  const managed = keptCustom.filter((id) => INSTALLER_IDS.has(id));
  const foreign = keptCustom.filter((id) => !managed.includes(id));
  if (managed.length > 0) {
    console.log('你改过这几条 → 本次不覆盖、也不另写一份（同 id 只留你的）：' + managed.join(', '));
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
    if (check.status === 2) console.warn('⚠ YAML 校验已跳过（未安装 js-yaml）。');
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
