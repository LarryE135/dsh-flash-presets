// 只读检查安装声明、实际补丁与别名目标。离线扫描不执行 YAML 中的 !!js。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { aliasCandidates, loadAliasMap } from '../../lib/preset-alias.js';
import { collectRowOverrides, effectiveConfig } from '../../lib/row-overrides.js';
import { runDsh, resolveDsh } from './run-dsh.mjs';

const require = createRequire(import.meta.url);
const pkg = 'dsh-flash-presets';
const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : '';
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

// 无 js-yaml 时只识别发行补丁与 dump 使用的块状行，跳过标量正文及嵌套工具。
function blockRows(text) {
  const rows = [];
  let row, indent, insert = false, scalar = -1, section, sub;
  for (const line of text.split(/\r?\n/)) {
    const n = line.length - line.trimStart().length;
    const value = line.trim().replace(/\s+#.*$/, '');
    if (!value || value.startsWith('#') || n > scalar && scalar >= 0) continue;
    scalar = -1;
    if (/:\s*[|>][-+\d]*$/.test(value)) scalar = n;
    if (!n) {
      row = undefined;
      insert = /^-\s+insert:$/.test(value);
      if (insert || value === '[]') continue;
    }
    if ((!n || insert && !row || n === indent) && /^-\s+id: /.test(value)) {
      row = { id: value.replace(/^-\s+id:\s*/, '').replace(/['"]/g, '') };
      rows.push(row);
      indent = n;
      section = sub = undefined;
      continue;
    }
    if (!row || n <= indent) throw new Error('请安装 js-yaml@4 以读取非标准补丁格式');
    const m = /^([\w-]+):\s*(.*)$/.exec(value);
    if (!m) continue;
    const [, key, raw] = m;
    const val = raw === 'true' ? true : raw === 'false' ? false : raw.replace(/^['"]|['"]$/g, '');
    if (n === indent + 2) {
      section = key;
      sub = undefined;
      if (key === 'config' && !raw) row.config = {};
      else if (key === 'name' || key === 'disabled') row[key] = val;
      else if (key === 'config' && raw.includes('alias')) throw new Error('需要 js-yaml 解析行内配置');
    } else if (section === 'config' && row.config && n === indent + 4) {
      sub = key;
      if (key === 'id' || key === 'enabled' || key === 'executionMode') row.config[key] = val;
      if (key === 'alias') {
        if (raw && typeof val !== 'boolean') throw new Error('需要 js-yaml 解析行内别名');
        row.config.alias = raw ? val : {};
      }
    } else if (section === 'config' && sub === 'alias' && n === indent + 6 && key === 'enabled') {
      row.config.alias.enabled = val;
    }
  }
  return rows;
}

export function presetRows(text) {
  if (!text.trim()) return [];
  if (!yaml) return blockRows(text);
  const schema = yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar', construct: value => ({ __jsExpr: value }),
  })]);
  const items = yaml.load(text, { schema }) ?? [];
  if (!Array.isArray(items)) throw new Error('补丁应是 YAML 数组');
  return items.flatMap(item => Array.isArray(item?.insert) ? item.insert : [item]).filter(Boolean);
}

export function inspectProfile({ home, profile, dumpFile, offline = false, forceAlias, patchFile }) {
  const dir = path.join(home, 'profiles', profile);
  const root = path.join(dir, 'node_modules', pkg);
  const bundles = parseJson(path.join(dir, 'package.json'))?.dsh?.profile?.bundles;
  const registered = Array.isArray(bundles) && bundles.includes(pkg);
  const installed = registered && parseJson(path.join(root, 'package.json'));
  const bundled = installed && read(path.join(root, 'cordis.patch.yml'));
  const localMap = loadAliasMap();
  const installedMap = installed && loadAliasMap(root);
  const map = installedMap || localMap;
  const ids = new Set();
  const confirmedIds = new Set();
  const rows = new Map();
  let dump = null, error = null;
  let source = 'profiles/' + profile + '（离线配置）';
  if (dumpFile) {
    dump = fs.readFileSync(dumpFile, 'utf8');
    source = 'dump:' + dumpFile;
  } else if (!offline && fs.existsSync(dir)) {
    try {
      dump = runDsh(['--profile', profile, '--dump-config'], { timeout: 120000, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'pipe', 'ignore'] });
      source = 'dsh --profile ' + profile + ' --dump-config';
    } catch { /* 继续离线检查 */ }
  }
  const patches = [];
  const patchPaths = new Set([patchFile || path.join(dir, 'cordis.patch.yml'), path.join(home, 'cordis.patch.yml')]);
  try {
    if (dump === null) {
      // 没有导出配置时只把各代共有的内建项作诊断基线，不能据此授权 --to 写入。
      for (const id of ['standard', 'minimal', 'ptc', 'cordis'])
        rows.set('preset-' + id, { id: 'preset-' + id, name: '@deepseek-ai/dsh-agent-preset', config: { id }, inferred: true });
    }
    for (const file of patchPaths) patches.push(...presetRows(read(file)));
    const input = dump !== null ? presetRows(dump) :
      [...presetRows(read(path.join(dir, 'cordis.yml'))), ...presetRows(bundled || ''), ...patches];
    for (const row of input) {
      if (!row.id) continue;
      const base = rows.get(row.id);
      if (base && row.name && row.name !== base.name) continue;
      rows.set(row.id, { ...base, ...row, inferred: base?.inferred && !row.name });
    }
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
  const aliasEnabled = config.alias === true || config.alias?.enabled === true;
  const aliasLayer = forceAlias ?? Boolean(!error && present && aliasEnabled &&
    process.env.DSH_FLASH_PRESETS_ALIAS !== '0');
  const known = new Set([...Object.keys(localMap?.aliases ?? {}), ...Object.keys(map?.aliases ?? {})]);
  const targets = Object.fromEntries([...known].map(id => [id, aliasCandidates(map, id).find(to => ids.has(to)) ?? null]));
  return { ids, confirmedIds, source, aliasLayer, map, targets, dump, error, reliable: !error && (dump !== null ||
    (fs.existsSync(dir) && (!registered || !!bundled))) };
}
