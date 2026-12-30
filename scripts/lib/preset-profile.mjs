// 只读检查安装声明、实际补丁与别名目标。离线扫描不执行 YAML 中的 !!js。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { aliasCandidates, loadAliasMap } from '../../lib/preset-alias.js';
import { collectRowOverrides, effectiveConfig } from '../../lib/row-overrides.js';
import { runDsh, resolveDsh } from './run-dsh.mjs';

const require = createRequire(import.meta.url);
const pkg = 'dsh-flash-presets';
const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF+/, '') : '';
const parseJson = file => { try { return JSON.parse(read(file)); } catch { return null; } };
const yaml = (() => {
  const { file } = resolveDsh();
  const bin = path.isAbsolute(file) && path.dirname(file);
  for (const spec of [process.env.DSH_JS_YAML, 'js-yaml', bin && path.resolve(bin, '../js-yaml'),
    bin && path.resolve(bin, 'node_modules/@deepseek-ai/dsh/node_modules/js-yaml')]) {
    if (!spec) continue;
    try { return require(spec); } catch {}
  }
})();

function stripInlineComment(s) {
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote !== null) {
      if (quote === '"' && c === '\\' && i + 1 < s.length) { i++; continue; }
      if (quote === "'" && c === "'" && s[i + 1] === "'") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

function unquoteYaml(raw) {
  if (raw.length >= 2 && raw[0] === "'" && raw.at(-1) === "'") return raw.slice(1, -1).replace(/''/g, "'");
  if (raw.length >= 2 && raw[0] === '"' && raw.at(-1) === '"') {
    try { return JSON.parse(raw); } catch { return raw.slice(1, -1); }
  }
  return raw;
}

const UNSUPPORTED_PATCH_ERR = '请安装 js-yaml@4 以读取非标准补丁格式';
const WATCHED_IDS = new Set(['ptc-runtime', 'flash-presets', 'flash-presets-alias']);
const isPresetRow = row => Boolean(
  row && (row.name === '@deepseek-ai/dsh-agent-preset' || String(row.id || '').startsWith('preset-'))
);
const isWatchedRow = row => Boolean(row && (WATCHED_IDS.has(row.id) || isPresetRow(row)));
const parseYamlBool = raw => (
  raw === 'true' || raw === 'True' || raw === 'TRUE' ? true
    : raw === 'false' || raw === 'False' || raw === 'FALSE' ? false
    : undefined
);
const parseYamlScalar = raw => {
  const b = parseYamlBool(raw);
  return b !== undefined ? b : unquoteYaml(raw);
};
const hasYamlAnchorOrTag = raw => /^[&*!]/.test(raw);
const isYamlNull = raw => /^(?:null|Null|NULL|~)$/.test(raw);
const isYamlEmptyMap = raw => /^\{\s*\}$/.test(raw);

// 无 js-yaml 时只识别发行补丁与 dump 使用的块状行（含标准 Cordis before/after/delete），跳过标量正文及嵌套工具。
function blockItems(text) {
  text = String(text).replace(/^\uFEFF+/, '');
  const rows = [];
  let row, indent, wrapper, scalar = -1, section, sub, configBlock = false, opaqueConfig = false;
  for (const line of text.split(/\r?\n/)) {
    const n = line.length - line.trimStart().length;
    const value = stripInlineComment(line.trim());
    if (!value || value.startsWith('#') || (n > scalar && scalar >= 0)) continue;
    scalar = -1;
    if (/(?:^-\s*|:\s*)[|>][-+\d]*$/.test(value)) scalar = n;
    if (!n) {
      row = undefined;
      indent = undefined;
      wrapper = undefined;
      section = sub = undefined;
      configBlock = false;
      opaqueConfig = false;
      if (/^\[\s*\]$/.test(value)) continue;
      if (/^-\s+(?:insert:|(?:before|after):\s*.+)$/.test(value)) {
        wrapper = { insert: [] };
        rows.push(wrapper);
        continue;
      }
      if (/^-\s+delete:(?:\s+.*)?$/.test(value)) {
        const delRaw = value.replace(/^-\s+delete:\s*/, '');
        if (!delRaw || /^[\[{&*!]/.test(delRaw)) throw new Error(UNSUPPORTED_PATCH_ERR);
        row = { delete: parseYamlScalar(delRaw) };
        rows.push(row);
        indent = 0;
        continue;
      }
    }
    if (n === 2 && value === 'insert:' && indent === 0) {
      wrapper = row;
      wrapper.insert = [];
    }
    if (wrapper && n === 2 && /^(?:insert:|(?:before|after|id):\s*.+)$/.test(value)) {
      if (value.startsWith('id:')) wrapper.id = unquoteYaml(value.slice(3).trim());
      row = undefined;
      indent = undefined;
      section = sub = undefined;
      configBlock = false;
      opaqueConfig = false;
      continue;
    }
    if ((!n || (wrapper && !row) || n === indent) && /^-\s+id:\s+/.test(value)) {
      const idRaw = value.replace(/^-\s+id:\s*/, '');
      if (hasYamlAnchorOrTag(idRaw)) throw new Error(UNSUPPORTED_PATCH_ERR);
      row = { id: unquoteYaml(idRaw) };
      (wrapper?.insert ?? rows).push(row);
      indent = n;
      section = sub = undefined;
      configBlock = false;
      opaqueConfig = false;
      continue;
    }
    if (!row || n <= indent) throw new Error(UNSUPPORTED_PATCH_ERR);
    const watched = isWatchedRow(row);
    const inPresetPlugins = isPresetRow(row) && !WATCHED_IDS.has(row.id) && section === 'config' && sub === 'plugins' && n > indent + 4;
    const m = /^([\w-]+):\s*(.*)$/.exec(value);
    if (!m) {
      if (inPresetPlugins) continue;
      if (watched) {
        if (section === 'config' || n === indent + 2) throw new Error(UNSUPPORTED_PATCH_ERR);
        continue;
      }
      if (section === 'config' && n >= indent + 4) {
        sub = '__opaque__';
        opaqueConfig = true;
      }
      continue;
    }
    const [, key, raw] = m;
    const val = parseYamlScalar(raw);
    if (n === indent + 2) {
      section = key;
      sub = undefined;
      configBlock = false;
      if (watched && hasYamlAnchorOrTag(raw)) throw new Error(UNSUPPORTED_PATCH_ERR);
      if (key === 'config') {
        if (!raw) {
          row.config = {};
          configBlock = true;
        } else if (isYamlEmptyMap(raw)) {
          row.config = {};
        } else if (isYamlNull(raw)) {
          row.config = null;
        } else {
          if (watched) throw new Error(UNSUPPORTED_PATCH_ERR);
          opaqueConfig = true;
          sub = '__opaque__';
        }
      } else if (key === 'delete') {
        if (!raw || /^[\[{&*!]/.test(raw)) throw new Error(UNSUPPORTED_PATCH_ERR);
        row.delete = val;
      } else if (key === 'id' || key === 'name' || key === 'disabled' || key === 'group') {
        if (watched && /^[\[{]/.test(raw)) throw new Error(UNSUPPORTED_PATCH_ERR);
        row[key] = (key === 'id' || key === 'name') ? unquoteYaml(raw) : val;
        if (key === 'name' && isWatchedRow(row) && opaqueConfig) throw new Error(UNSUPPORTED_PATCH_ERR);
      }
    } else if (section === undefined) {
      throw new Error(UNSUPPORTED_PATCH_ERR);
    } else if (section === 'config') {
      if (n < indent + 4) throw new Error(UNSUPPORTED_PATCH_ERR);
      if (!watched) {
        if (n === indent + 4) {
          sub = key;
          if (configBlock && row.config && (key === 'id' || key === 'enabled' || key === 'executionMode')) {
            if (hasYamlAnchorOrTag(raw) || /^[\[{]/.test(raw)) opaqueConfig = true;
            else row.config[key] = key === 'id' ? unquoteYaml(raw) : val;
          }
        } else if (sub === undefined) {
          sub = '__opaque__';
          opaqueConfig = true;
        }
        continue;
      }
      if (!configBlock || !row.config) throw new Error(UNSUPPORTED_PATCH_ERR);
      if (inPresetPlugins) continue;
      if (hasYamlAnchorOrTag(raw)) throw new Error(UNSUPPORTED_PATCH_ERR);
      if (n === indent + 4) {
        sub = key;
        if (key === 'id' || key === 'enabled' || key === 'executionMode') {
          if (/^[\[{]/.test(raw)) throw new Error(UNSUPPORTED_PATCH_ERR);
          row.config[key] = key === 'id' ? unquoteYaml(raw) : val;
        } else if (key === 'alias') {
          if (raw && typeof val !== 'boolean') throw new Error(UNSUPPORTED_PATCH_ERR);
          row.config.alias = raw ? val : {};
        } else if (raw && !isYamlEmptyMap(raw) && !isYamlNull(raw) && WATCHED_IDS.has(row.id) && /^[\[{]/.test(raw)) {
          throw new Error(UNSUPPORTED_PATCH_ERR);
        }
      } else if (sub === undefined) {
        throw new Error(UNSUPPORTED_PATCH_ERR);
      } else if (sub === 'alias') {
        if (n !== indent + 6 || typeof row.config.alias !== 'object' || row.config.alias === null) {
          throw new Error(UNSUPPORTED_PATCH_ERR);
        }
        if (key === 'enabled') {
          if (/^[\[{]/.test(raw)) throw new Error(UNSUPPORTED_PATCH_ERR);
          row.config.alias.enabled = val;
        }
      }
    } else if (n < indent + 2) {
      throw new Error(UNSUPPORTED_PATCH_ERR);
    }
  }
  return rows;
}

function readItems(text) {
  text = text.replace(/^\uFEFF+/, '');
  if (!text.trim()) return [];
  if (!yaml) return blockItems(text);
  const schema = yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar', construct: value => ({ __jsExpr: value }),
  })]);
  const items = yaml.load(text, { schema }) ?? [];
  if (!Array.isArray(items)) throw new Error('补丁应是 YAML 数组');
  return items.filter(Boolean);
}

const flatten = items => items.flatMap(item => Array.isArray(item.insert) ? item.insert : [item]).filter(Boolean);
export const blockRows = text => flatten(blockItems(text));
export const presetRows = text => flatten(readItems(text));

// 只递归展开 group 的子行，预设 config 内的工具列表不属于顶层插件。
function indexRows(entries, skipDisabledGroups = false) {
  const rows = new Map();
  const seen = new Set();
  function visit(list) {
    for (const row of list) {
      if (!row || seen.has(row)) continue;
      seen.add(row);
      if (row.id) rows.set(row.id, row);
      if (skipDisabledGroups && row.disabled) continue;
      if (row.group === true && Array.isArray(row.config)) visit(row.config);
    }
  }
  visit(entries);
  return rows;
}

function removeRowById(list, targetId, seen = new Set()) {
  if (!Array.isArray(list) || seen.has(list)) return false;
  seen.add(list);
  let removed = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const row = list[i];
    if (!row || typeof row !== 'object') continue;
    if (row.id === targetId) {
      list.splice(i, 1);
      removed = true;
      continue;
    }
    if (row.group === true && Array.isArray(row.config)) {
      if (removeRowById(row.config, targetId, seen)) removed = true;
    }
  }
  return removed;
}

// 对齐 Cordis 的覆盖顺序。未命中的覆盖不创建行，定向 insert 只允许挂到已有组，delete 按 id 递归摘除。
function applyProfilePatches(entries, patches) {
  let rows = indexRows(entries);
  for (const patch of patches) {
    if (!patch || typeof patch !== 'object') continue;
    const deleteId = typeof patch.delete === 'string' && patch.delete
      ? patch.delete
      : (patch.delete === true && typeof patch.id === 'string' && patch.id ? patch.id : null);
    if (deleteId !== null) {
      if (removeRowById(entries, deleteId)) rows = indexRows(entries);
      continue;
    }
    const base = rows.get(patch.id);
    if (Array.isArray(patch.insert)) {
      if (!patch.id) entries.push(...patch.insert);
      else if (base?.group === true) base.config = [...(Array.isArray(base.config) ? base.config : []), ...patch.insert];
      else continue;
      rows = indexRows(entries);
    } else if (base && (!patch.name || patch.name === base.name)) {
      for (const key of ['disabled', 'config', 'group']) if (Object.hasOwn(patch, key)) base[key] = patch[key];
      if (base.group || Object.hasOwn(patch, 'group')) rows = indexRows(entries);
    }
  }
  return indexRows(entries, true);
}

// dump 是已合成的行。离线时从宿主的内建行开始，按顺序应用补丁。
export function resolveProfileRow(base, { dump, patches = [] }) {
  const rows = dump === undefined
    ? applyProfilePatches([{ ...base }], patches.flatMap(readItems))
    : indexRows(readItems(dump), true);
  return rows.get(base.id);
}

// dump 只包含合成后的行，不包含宿主内建的 canonicalId 规则。只读安装清单，不执行补丁。
function webPresetIds(dir, fromCli) {
  const webApp = '@deepseek-ai/dsh-web-app/package.json';
  const installDir = process.env.DSH_INSTALL_DIR;
  const anchors = [];
  if (installDir && path.isAbsolute(installDir)) anchors.push(path.join(installDir, 'package.json'));
  const { file } = resolveDsh();
  if (path.isAbsolute(file)) {
    try {
      const cli = createRequire(fs.realpathSync(file)).resolve('@deepseek-ai/dsh/package.json');
      // 自动 dump 以实际执行的 CLI 为准。离线/外部 dump 优先采用指定的宿主安装。
      if (fromCli) anchors.unshift(cli);
      else anchors.push(cli);
    } catch { /* Desktop 或单文件 CLI 可能没有 npm shim。 */ }
  }
  for (const anchor of anchors) {
    try {
      const ids = manifestPresetIds(createRequire(anchor).resolve(webApp));
      if (ids) return ids;
    } catch { /* 尝试下一个宿主清单。 */ }
  }
  return manifestPresetIds(path.join(dir, 'node_modules', webApp));
}

function manifestPresetIds(file) {
  const patch = parseJson(file)?.dsh?.bundle?.patch;
  if (!Array.isArray(patch)) return;
  const ids = patch.map(file => /^\.\/presets\/([\w-]+)\.patch\.yml$/.exec(file)?.[1]).filter(Boolean);
  if (ids.includes('standard')) return ids;
}

export function inspectProfile({ home, profile, dumpFile, offline = false, forceAlias, patchFile }) {
  const dir = path.join(home, 'profiles', profile);
  const root = path.join(dir, 'node_modules', pkg);
  const bundles = parseJson(path.join(dir, 'package.json'))?.dsh?.profile?.bundles;
  const registered = Array.isArray(bundles) && bundles.includes(pkg);
  const installed = registered && parseJson(path.join(root, 'package.json'));
  let bundled, error = null;
  try { bundled = installed && read(path.join(root, 'cordis.patch.yml')); }
  catch (err) { error = err.message; }
  const localMap = loadAliasMap();
  const installedMap = installed && loadAliasMap(root);
  const map = installedMap || localMap;
  const ids = new Set();
  const confirmedIds = new Set();
  let rows = new Map();
  let dump = null;
  let source = 'profiles/' + profile + '（离线配置）';
  if (dumpFile) {
    source = 'dump:' + dumpFile;
    try { dump = fs.readFileSync(dumpFile, 'utf8'); }
    catch (err) { error = err.message; dump = ''; }
  } else if (!offline && fs.existsSync(dir)) {
    try {
      dump = runDsh(['--profile', profile, '--dump-config'], { timeout: 120000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'ignore'] });
      source = 'dsh --profile ' + profile + ' --dump-config';
    } catch { /* 继续离线检查 */ }
  }
  const builtins = webPresetIds(dir, !dumpFile && dump !== null);
  const patches = [];
  const patchPaths = new Set([patchFile || path.join(dir, 'cordis.patch.yml'), path.join(home, 'cordis.patch.yml')]);
  try {
    const entries = [];
    if (dump === null) {
      // 0.2 没有 chat，0.4.1 起 cordis 由宿主解析。推断行不能授权 --to 写入。
      for (const id of builtins ?? ['standard', 'minimal', 'ptc'])
        entries.push({ id: 'preset-' + id, name: '@deepseek-ai/dsh-agent-preset', config: { id }, inferred: true });
    }
    for (const file of patchPaths) patches.push(...readItems(read(file)));
    entries.push(...readItems(dump ?? read(path.join(dir, 'cordis.yml'))));
    rows = applyProfilePatches(entries, dump === null ? [...readItems(bundled || ''), ...patches] : []);
  } catch (err) { error = err.message; }
  const fileExists = rel => {
    try { return fs.statSync(path.join(root, rel)).isFile(); } catch { return false; }
  };
  const runtime = rows.get('flash-presets') ?? rows.get('flash-presets-alias');
  const config = effectiveConfig(runtime?.config, collectRowOverrides(patches));
  const bundledRuntime = runtime?.name === pkg;
  const entryOk = bundledRuntime ? fileExists('lib/bundle.js') : runtime?.name === pkg + '/alias';
  const present = Boolean(installedMap && bundled && entryOk && fileExists('lib/alias-plugin.js') &&
    fileExists('lib/preset-alias.js') && !runtime.disabled);
  if (registered && !dumpFile) {
    if (!bundled) error ??= '组合包未落盘或缺少组合补丁';
    else if (bundledRuntime && !entryOk) error ??= '组合包缺少 lib/bundle.js';
    else if (runtime && !runtime.disabled && !present) error ??= '组合包兼容层入口或映射缺失';
  }
  for (const row of rows.values()) {
    if (row.name !== '@deepseek-ai/dsh-agent-preset' || row.disabled || typeof row.config?.id !== 'string') continue;
    const id = row.config.id;
    if ((id === 'flash-lean-ptc-v3-5' || id === 'flash-lean-ptc-v3-5-balance' || id === 'flash-lean-ptc-v3-7') && registered && !dumpFile && bundled?.includes('dsh-flash-presets/hybrid') &&
        (!fileExists('lib/hybrid.js') || !fileExists('lib/hybrid-text.js'))) {
      error ??= '组合包缺少自适应混合工具展示模块';
      continue;
    }
    ids.add(id);
    if (!row.inferred) confirmedIds.add(id);
  }
  // 0.4.1 起 canonicalId 仅在没有显式 cordis 定义时回退到 standard，与 Flash 别名开关无关。
  const hostAliases = builtins && !builtins.includes('cordis') && !ids.has('cordis') && ids.has('standard')
    ? { cordis: 'standard' } : {};
  // 未定位宿主时，不能断言该代提供 chat 或将 cordis 映射到 standard。
  // dump 中缺失的普通预设就是未启用，只有内建别名仍需宿主信息。
  const unconfirmedHostIds = [];
  if (!builtins) {
    if (dump === null && !ids.has('chat')) unconfirmedHostIds.push('chat');
    if (!ids.has('cordis') && (dump === null || ids.has('standard'))) unconfirmedHostIds.push('cordis');
  }
  const aliasEnabled = config.alias === true || config.alias?.enabled === true;
  const aliasLayer = forceAlias ?? Boolean(!error && present && aliasEnabled &&
    process.env.DSH_FLASH_PRESETS_ALIAS !== '0');
  const known = new Set([...Object.keys(localMap?.aliases ?? {}), ...Object.keys(map?.aliases ?? {})]);
  const targets = Object.fromEntries([...known].map(id => [id, aliasCandidates(map, id).find(to => ids.has(to)) ?? null]));
  return { ids, confirmedIds, source, aliasLayer, map, targets, hostAliases, unconfirmedHostIds, dump, error, reliable: !error && (dump !== null ||
    (fs.existsSync(dir) && (!registered || !!bundled))) };
}

export function presetBucket(roster, id) {
  if (id === null) return 'none';
  if (roster.ids.has(id)) return 'defined';
  if (Object.hasOwn(roster.hostAliases, id)) return 'aliased';
  if (Object.hasOwn(roster.targets, id)) return roster.aliasLayer && roster.targets[id] ? 'aliased' : 'unresolved';
  return roster.unconfirmedHostIds.includes(id) ? 'unresolved' : 'orphan';
}
