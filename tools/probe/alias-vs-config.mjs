#!/usr/bin/env node
// 发行包 × 别名表一致性探针：断言 legacy-preset-map.json 指向的 canonical id 在合成配置中真实存在。
//   node tools/probe/alias-vs-config.mjs [--composed | <dump.txt>]
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAliasMap } from '../../lib/preset-alias.js';
import { aliasRuntime, composedRows, presetDefinitions } from '../../scripts/lib/preset-profile.mjs';
import { readItems } from '../../scripts/lib/patch-yaml.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = process.argv[2];
const text = (!arg || arg === '--composed'
  ? readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  : readFileSync(arg, 'utf8')).replace(/\r\n/g, '\n');

const map = loadAliasMap(undefined, { extraFile: null });
if (!map) {
  console.error('✖ 读不到 legacy-preset-map.json —— 别名表不存在，历史 id 无法解析');
  process.exit(1);
}

let rows, present;
try {
  rows = composedRows(readItems(text));
  present = presetDefinitions(rows);
} catch (error) {
  console.error('✖ 无法核实预设注册表：' + error.message);
  process.exit(1);
}

const problems = [];
if (!present.has(map.canonical)) {
  problems.push('canonical 预设 ' + map.canonical + ' 不在配置里 —— 别名解析出来的 id 会指向空');
}
for (const [from, entry] of Object.entries(map.aliases)) {
  const to = entry && entry.target ? entry.target : map.canonical;
  if (!present.has(to)) {
    problems.push('别名 ' + from + ' → ' + to + '，但 ' + to + ' 不在配置里');
  }
  if (entry && entry.fallback && !present.has(entry.fallback)) {
    problems.push('别名 ' + from + ' fallback → ' + entry.fallback + '，但 ' + entry.fallback + ' 不在配置里');
  }
}

// 别名层那一行本身也必须在：0.2.9–0.3.2 是独立行 flash-presets-alias，0.3.4 起是 flash-presets 行下的子功能。
if (!aliasRuntime(rows) || process.env.DSH_FLASH_PRESETS_ALIAS === '0')
  problems.push('别名插件缺失、重复、已禁用或名称不匹配，旧会话无法解析');

if (problems.length) {
  console.error('✖ 别名与配置不一致（' + problems.length + ' 项）');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log('✓ 别名表与配置一致（canonical ' + map.canonical + '，' + Object.keys(map.aliases).length + ' 个历史 id，别名行在）');
