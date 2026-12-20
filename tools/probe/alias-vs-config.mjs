#!/usr/bin/env node
// 发行包 × 别名表一致性探针：断言 legacy-preset-map.json 指向的 canonical id 在合成配置中真实存在。
//   node tools/probe/alias-vs-config.mjs [--composed | <dump.txt>]
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAliasMap } from '../../lib/preset-alias.js';
import { PRESET_IDS } from '../../lib/preset-catalog.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = process.argv[2];
const text = (!arg || arg === '--composed'
  ? readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  : readFileSync(arg, 'utf8')).replace(/\r\n/g, '\n');

const map = loadAliasMap();
if (!map) {
  console.error('✖ 读不到 legacy-preset-map.json —— 别名表不存在，历史 id 无法解析');
  process.exit(1);
}

// 组合配置里「真的会被挂上」的 preset id：dump 里是 `id: preset-flash-lean-ptc-v3`，
// 源文件里是 `- id: flash-lean-ptc-v3`（在 @deepseek-ai/dsh-agent-preset 行内）。两种都认。
const KNOWN_PRESET_SET = new Set(PRESET_IDS);
const present = new Set();
for (const line of text.split(/\r?\n/)) {
  const m = /^\s*-?\s*id:\s*['"]?preset-([A-Za-z0-9._-]+)['"]?\s*$/.exec(line);
  if (m) { present.add(m[1]); continue; }
  const bare = /^\s*-?\s*id:\s*['"]?([A-Za-z0-9._-]+)['"]?\s*$/.exec(line);
  if (bare && KNOWN_PRESET_SET.has(bare[1])) present.add(bare[1]);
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
if (!/flash-presets-alias/.test(text) && !/- id: flash-presets\n\s+name: '?dsh-flash-presets'?\n/.test(text)) {
  problems.push('配置里既没有 flash-presets 行也没有 flash-presets-alias 行 —— 旧会话会以「预设不存在」失败');
} else if (/- id: flash-presets\n/.test(text) && /\n\s+alias:\n\s+enabled: false/.test(text)) {
  problems.push('flash-presets 行把 alias.enabled 设成了 false —— 旧会话会以「预设不存在」失败');
}

if (problems.length) {
  console.error('✖ 别名与配置不一致（' + problems.length + ' 项）');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log('✓ 别名表与配置一致（canonical ' + map.canonical + '，' + Object.keys(map.aliases).length + ' 个历史 id，别名行在）');
