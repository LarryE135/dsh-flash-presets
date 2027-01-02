#!/usr/bin/env node
// 只消费 --dump-config 的 stdout。完整转储可能包含路由凭据，不写盘也不回显。
import fs from 'node:fs';
import { readItems } from './lib/patch-yaml.mjs';
import { composedRows } from './lib/preset-profile.mjs';

function suffix(file) {
  let rows;
  try {
    const items = readItems(fs.readFileSync(file, 'utf8'), { allowEmpty: false });
    // 转储已由宿主合成。只展开已启用的组，不能把注册预设里的插件当作运行中的插件。
    rows = composedRows(items, { patch: false });
  } catch {
    throw new Error('无法解析配置或插件行不唯一');
  }
  const name = '@deepseek-ai/dsh-system-prompt';
  const prompts = rows.filter(row => row.disabled !== true && (row.id === 'system-prompt' || row.name === name));
  const [row] = prompts;
  if (prompts.length !== 1 || row.id !== 'system-prompt' || row.name !== name ||
      (row.disabled != null && row.disabled !== false) || row.delete || row.insert ||
      typeof row.config?.personaSuffix !== 'string') {
    throw new Error('缺少唯一明确启用的 system-prompt.config.personaSuffix');
  }
  return row.config.personaSuffix;
}

const [expected, baseline] = process.argv.slice(2);
try {
  const actual = suffix(0);
  const rules = actual.match(/^[ \t]*\d+\.[ \t]+\S/gm)?.length ?? 0;
  if (!rules) throw new Error('生效提示没有编号规则');
  if (actual !== suffix(expected)) throw new Error('生效提示与该臂的 overlay 正文不一致');
  // base 已与自己的转储核对。仅排版不同不算新实验，规则条数相同但措辞有改动则允许。
  const normalize = text => text.trim().replace(/\s+/g, ' ');
  if (baseline && normalize(actual) === normalize(suffix(baseline)))
    throw new Error('base 与 treat 生效提示等价');
  console.log(rules);
} catch (error) {
  console.error('✖ ' + error.message);
  process.exitCode = 1;
}
