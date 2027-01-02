// 安装、卸载和只读诊断共用同一套托管块边界与行身份检查。
import { isDeepStrictEqual } from 'node:util';
import { loadAliasMap } from '../../lib/preset-alias.js';
import { STANDALONE_PRESET_IDS } from '../../lib/preset-catalog.js';
import { PRESET_PLUGIN } from './preset-profile.mjs';
import { readItems } from './patch-yaml.mjs';

export const BEGIN = '# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>';
export const END = '# <<< dsh-flash-presets: managed block <<<';

// 标记块还可能来自已退役的发行版。个人别名和相同前缀的用户预设不属于安装器。
const MANAGED_IDS = new Set([...STANDALONE_PRESET_IDS, ...Object.keys(loadAliasMap(undefined, { extraFile: null })?.aliases ?? {})]);

export function assertEquivalent(text, expected) {
  if (!isDeepStrictEqual(readItems(text), expected))
    throw new Error('候选补丁改变了未托管内容，取消写入。');
}

// 只管理一个 insert 及其定位条件。目标组和顺序必须随块原样带回，不能丢弃其他操作。
export function insertTarget(patch) {
  const { insert, ...target } = patch;
  for (const [key, value] of Object.entries(target)) {
    if (!['id', 'name', 'before', 'after'].includes(key) || typeof value !== 'string' || !value.trim())
      throw new Error('历史安装行含无法确认的定位条件，取消写入。');
  }
  return target;
}

// 只认顶层成对标记，记录原位置。重复块之间可能夹有覆盖，不能无损合并时拒写。
export function stripBlock(text) {
  text = text.replace(/^\uFEFF+/, '');
  const lines = text.split(/(?<=\n)/);
  let start, end;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimEnd() === BEGIN) {
      if (start !== undefined) throw new Error('托管块嵌套或重复，无法确定覆盖顺序');
      start = i;
    }
    if (lines[i].trimEnd() === END) {
      if (start === undefined || end !== undefined) throw new Error('托管块存在孤儿结束标记');
      end = i;
    }
  }
  if (start === undefined) return { text };
  if (end === undefined) throw new Error('托管块缺少结束标记');
  const ranges = new WeakMap();
  const all = readItems(text, { ranges });
  const block = readItems(lines.slice(start, end + 1).join(''));
  const idx = all.findIndex(item => ranges.get(item)?.[0] > start && ranges.get(item)?.[0] < end);
  if (block.length !== 1 || idx < 0 || !isDeepStrictEqual(all[idx], block[0]) ||
      !Array.isArray(block[0].insert) ||
      !block[0].insert.length || block[0].insert.some(row => row.name !== PRESET_PLUGIN ||
        !MANAGED_IDS.has(row.config?.id) || row.id !== 'preset-' + row.config.id))
    throw new Error('托管块中有无法识别的配置，请先核对行 ID 和预设 ID。');
  all.splice(idx, 1);
  lines.splice(start, end - start + 1);
  const rest = lines.join('');
  assertEquivalent(rest, all);
  return { text: rest, anchor: start, managed: block[0].insert, target: insertTarget(block[0]) };
}
