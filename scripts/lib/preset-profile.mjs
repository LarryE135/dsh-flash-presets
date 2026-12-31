// 只读检查安装声明、实际补丁与别名目标。离线扫描不执行 YAML 中的 !!js。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { aliasCandidates, loadAliasMap } from '../../lib/preset-alias.js';
import { collectRowOverrides, effectiveConfig } from '../../lib/row-overrides.js';
import { dumpConfig, resolveDsh } from './run-dsh.mjs';
import { readItems } from './patch-yaml.mjs';

const pkg = 'dsh-flash-presets';
export const PRESET_PLUGIN = '@deepseek-ai/dsh-agent-preset';
const read = file => new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)).replace(/^\uFEFF+/, '');
function optionalRows(file) {
  try { return readItems(read(file), { allowEmpty: false }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error('无法读取配置 ' + file + '：' + error.message);
  }
}
const flatten = items => items.flatMap(item => Array.isArray(item.insert) ? item.insert : [item]).filter(Boolean);
export const blockRows = text => flatten(readItems(text, { blockOnly: true }));
export const presetRows = text => flatten(readItems(text));

// 只递归展开 group 的子行，预设 config 内的工具列表不属于顶层插件。
function indexRows(entries, skipDisabledGroups = false, strict = false) {
  const rows = new Map();
  const seen = new Set();
  function visit(list) {
    for (const row of list) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || seen.has(row))
        throw new Error('无法确定插件行或组层级');
      seen.add(row);
      if (row.id != null && typeof row.id !== 'string') throw new Error('无法确定插件行 ID');
      if (row.name != null && typeof row.name !== 'string') throw new Error('无法确定插件名称');
      if (row.group != null && typeof row.group !== 'boolean') throw new Error('无法确定插件组开关');
      if (strict && row.id && rows.has(row.id))
        throw new Error('重复插件行 ID：' + row.id);
      rows.set(row.id || Symbol(), row);
      if (strict && (row.group || row.name === PRESET_PLUGIN || row.name === pkg || row.name === pkg + '/alias') &&
          row.disabled != null && typeof row.disabled !== 'boolean') throw new Error('无法确定插件启用状态：' + row.id);
      if (skipDisabledGroups && row.disabled) continue;
      if (row.group && row.config != null) {
        if (!Array.isArray(row.config)) throw new Error('无法确定插件组内容：' + row.id);
        visit(row.config);
      }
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
function applyProfilePatches(entries, patches, { strict = false, honorDelete = true, skipDisabledGroups = true } = {}) {
  entries = structuredClone(entries);
  patches = structuredClone(patches);
  let rows = indexRows(entries);
  for (const patch of patches) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        (Object.hasOwn(patch, 'insert') && !Array.isArray(patch.insert)) ||
        (patch.delete != null && !['string', 'boolean'].includes(typeof patch.delete)) ||
        (patch.id != null && typeof patch.id !== 'string') || (patch.name != null && typeof patch.name !== 'string'))
      throw new Error('无法确定补丁的目标行或插入内容');
    const deleteId = typeof patch.delete === 'string' && patch.delete
      ? patch.delete
      : (patch.delete === true && typeof patch.id === 'string' && patch.id ? patch.id : null);
    if (honorDelete && deleteId !== null) {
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
  return indexRows(entries, skipDisabledGroups, strict);
}

// 先应用所有 insert 和覆盖，再按真正的插件名和 config.id 识别预设。
// 合成导出没有 insert，不能把补丁文件里的裸覆盖误当成合成后的行。
export function composedRows(items, { patch = items.some(item => item?.insert), ...options } = {}) {
  const rows = patch
    ? applyProfilePatches([], items, { strict: true, ...options })
    : indexRows(items, true, true);
  return [...rows.values()];
}

export function presetDefinitions(rows, { includeDisabled = false } = {}) {
  const presets = new Map();
  for (const row of rows) {
    if (row.name !== PRESET_PLUGIN || (!includeDisabled && row.disabled)) continue;
    const id = row.config?.id;
    if (typeof id !== 'string' || !id.trim()) throw new Error('预设缺少有效 config.id：' + row.id);
    if (presets.has(id)) throw new Error('重复预设 config.id：' + id);
    presets.set(id, row);
  }
  return presets;
}

export function aliasRuntime(rows) {
  const candidates = rows.filter(row => row.id === 'flash-presets' || row.id === 'flash-presets-alias');
  const runtime = candidates[0];
  const legacy = runtime?.id === 'flash-presets-alias';
  const config = runtime?.config;
  const literal = value => value && typeof value === 'object' && !Array.isArray(value) &&
    !Object.hasOwn(value, '__jsExpr') && !Object.hasOwn(value, '__expr');
  const alias = legacy ? config : config?.alias;
  return candidates.length === 1 && runtime.name === (legacy ? pkg + '/alias' : pkg) && !runtime.disabled &&
    (config == null || (literal(config) && (config.enabled === undefined || config.enabled === true))) &&
    (alias === undefined || alias === true || (literal(alias) && (alias.enabled === true || alias.enabled === undefined)));
}

// dump 是已合成的行。离线时从宿主的内建行开始，按顺序应用补丁。
export function resolveProfileRow(base, { dump, patches = [] }) {
  const rows = dump === undefined
    ? applyProfilePatches([{ ...base }], patches.flatMap(readItems))
    : indexRows(readItems(dump), true);
  return rows.get(base.id);
}

// dump 只包含合成后的行，不包含宿主内建的 canonicalId 规则。只读安装清单，不执行补丁。
function installAnchors(fromCli) {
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
  return anchors;
}

function webPresetIds(dir, anchors) {
  const webApp = '@deepseek-ai/dsh-web-app/package.json';
  for (const anchor of anchors) {
    try {
      const ids = manifestPresetIds(createRequire(anchor).resolve(webApp));
      if (ids) return ids;
    } catch { /* 尝试下一个宿主清单。 */ }
  }
  return manifestPresetIds(path.join(dir, 'node_modules', webApp));
}

function manifestPresetIds(file) {
  let patch;
  try { patch = JSON.parse(read(file))?.dsh?.bundle?.patch; } catch { return; }
  if (!Array.isArray(patch)) return;
  const ids = patch.map(file => /^\.\/presets\/([\w-]+)\.patch\.yml$/.exec(file)?.[1]).filter(Boolean);
  if (ids.includes('standard')) return ids;
}

export function readProfileBundles(dir) {
  const file = path.join(dir, 'package.json');
  let manifest;
  try { manifest = JSON.parse(read(file)); }
  catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error('profile 清单损坏：' + file + ' ' + err.message);
  }
  const bundles = manifest?.dsh?.profile?.bundles;
  if ([manifest, manifest?.dsh, manifest?.dsh?.profile].some(value =>
    value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) ||
      (bundles !== undefined && (!Array.isArray(bundles) ||
        bundles.some(name => typeof name !== 'string' || !/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)))))
    throw new Error('profile 清单的 dsh.profile.bundles 格式错误：' + file);
  return bundles ?? [];
}

// 宿主先查安装目录，再查 profile。直接定位清单，兼容未导出 package.json 的包。
function bundleLayer(name, anchors) {
  for (const anchor of anchors) {
    for (const modules of createRequire(anchor).resolve.paths(name) ?? []) {
      const root = path.join(modules, name);
      const file = path.join(root, 'package.json');
      if (!fs.existsSync(file)) continue;
      const bundle = JSON.parse(read(file))?.dsh?.bundle;
      const files = typeof bundle?.patch === 'string' ? [bundle.patch] : bundle?.patch;
      if (!Array.isArray(files) || files.some(f => typeof f !== 'string' || !f.trim()))
        throw new Error(name + ' 的 dsh.bundle.patch 声明无效');
      if (bundle.platforms !== undefined && (!Array.isArray(bundle.platforms) || !bundle.platforms.includes(process.platform)))
        throw new Error('无法确认当前平台可加载组合包：' + name);
      const texts = files.map(f => {
        const patch = path.join(root, f);
        const text = read(patch);
        if (!text.trim()) throw new Error('组合补丁为空：' + patch);
        return text;
      });
      return { root, texts };
    }
  }
  throw new Error('找不到已声明的组合包：' + name);
}

export function inspectProfile({ home, profile, dumpFile, offline = false, forceAlias, patchFile, dumpTimeout }) {
  const dir = path.resolve(home, 'profiles', profile);
  let root = path.join(dir, 'node_modules', pkg);
  let registered = false, bundled, error = null;
  const ids = new Set();
  const confirmedIds = new Set();
  let rows = new Map();
  let dump = null;
  let source = 'profiles/' + profile + (offline ? '（显式离线）' : '（未安装 CLI，离线配置）');
  const patches = [];
  let builtins;
  try {
    if (dumpFile) {
      source = 'dump:' + dumpFile;
      dump = read(dumpFile);
    } else if (!fs.existsSync(dir)) {
      if (fs.existsSync(path.join(home, 'profiles')) || fs.existsSync(path.join(home, 'sessions')))
        throw new Error('profile 不存在：' + dir);
      source = '空 DSH_HOME';
    } else if (!fs.statSync(dir).isDirectory()) {
      throw new Error('profile 不是目录：' + dir);
    } else if (!offline && !resolveDsh().how.endsWith('-fallback')) {
      source = 'dsh --profile ' + profile + ' --dump-config';
      dump = dumpConfig(profile, { home, timeout: dumpTimeout });
    }
    const anchors = installAnchors(!dumpFile && dump !== null);
    builtins = webPresetIds(dir, anchors);
    const bundles = readProfileBundles(dir);
    registered = bundles.includes(pkg);
    const packagePatches = [];
    for (const name of bundles) {
      if (dump !== null && name !== pkg) continue;
      const layer = bundleLayer(name, [...anchors, path.join(dir, 'package.json')]);
      if (name === pkg) {
        root = layer.root;
        bundled = layer.texts.join('\n');
      }
      if (dump === null) for (const text of layer.texts) packagePatches.push(...readItems(text, { allowEmpty: false }));
    }
    for (const file of new Set([patchFile || path.join(dir, 'cordis.patch.yml'), path.join(home, 'cordis.patch.yml')]))
      patches.push(...optionalRows(file));
    if (dump !== null) {
      const entries = readItems(dump);
      if (!entries.length || entries.some(row => row?.insert)) throw new Error('dump-config 未返回有效的合成插件行');
      rows = indexRows(entries, true, true);
    } else {
      const entries = optionalRows(path.join(dir, 'cordis.yml'));
      // 缺少实际宿主层时保留旧版只读推断。推断行不能授权 --to 写入。
      const all = [...packagePatches, ...patches];
      if (!bundles.includes('@deepseek-ai/dsh-web-app') && !entries.length)
        for (const id of builtins ?? ['standard', 'minimal', 'ptc'])
          if (!all.some(patch => patch.insert?.some(row => row?.id === 'preset-' + id)))
            entries.push({ id: 'preset-' + id, name: PRESET_PLUGIN, config: { id }, inferred: true });
      rows = applyProfilePatches(entries, all, { strict: true });
      // 0.4 的 applyPatches 可能忽略 delete。两种宿主给出不同注册表时禁止离线写入。
      if (all.some(row => row.delete)) {
        const other = applyProfilePatches(entries, all, { strict: true, honorDelete: false });
        const keys = tree => [...presetDefinitions(tree.values()).keys()].sort();
        if (JSON.stringify(keys(rows)) !== JSON.stringify(keys(other)))
          error = '无法确认宿主对 delete 的处理，请提供 --dump 合成配置';
      }
    }
    presetDefinitions(rows.values());
  } catch (err) { error = err.message; }
  const localMap = loadAliasMap();
  const installedMap = registered && loadAliasMap(root);
  const map = installedMap || localMap;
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
  const aliasLayer = forceAlias ?? Boolean(!error && present && aliasRuntime([...rows.values()]) && aliasEnabled &&
    process.env.DSH_FLASH_PRESETS_ALIAS !== '0');
  const known = new Set([...Object.keys(localMap?.aliases ?? {}), ...Object.keys(map?.aliases ?? {})]);
  const targets = Object.fromEntries([...known].map(id => [id, aliasCandidates(map, id, to => ids.has(to)).find(to => ids.has(to)) ?? null]));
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
