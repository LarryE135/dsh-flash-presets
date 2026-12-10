#!/usr/bin/env node
/**
 * 运行时合成断言：直接检查 `dsh --dump-config` 的产物，证明预设装进去之后"真的生效"，
 * 而不只是进了补丁文件。
 *
 *   node scripts/verify-runtime.mjs                 # 自己跑 dump-config（需要 PATH 里有 dsh）
 *   node scripts/verify-runtime.mjs dump.txt        # 校验已导出的 dump
 *   DSH_PROFILE=ci node scripts/verify-runtime.mjs
 *
 * 没有 dsh 时退出码 2（跳过）—— 调用方应把它当「跳过」而不是「通过」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { runDsh, resolveDsh, tryDshVersion } from './lib/run-dsh.mjs';
const EXPECT = {
  // 0.2.9 起：两个现役（lite 的 id 稳定为 flash-lean-ptc-v3）+ 两张历史 id 兼容卡（v1/v2，原规则）
  'flash-lean-ptc-v3': { order: 27, rules: 13, thr: '0.25', retain: '20000' },
  'flash-lean-ptc-v3-balance': { order: 26, rules: 3, thr: '0.25', retain: '20000' },
};
// 0.2.6 起 bundle 默认装两个：v3 lite / v3 balance。v1/v2/v3(max) 是对照版本，装了才校验。
// 数量断言从 SHIPPED 推导，不写死 —— 增删预设时这里自动跟随，避免再出现「代码改了、断言没改」的假红。
const SHIPPED = new Set(['flash-lean-ptc-v3', 'flash-lean-ptc-v3-balance']);

const arg = process.argv[2];
let dump = '';
if (arg) {
  dump = fs.readFileSync(arg, 'utf8');
} else {
  const profile = process.env.DSH_PROFILE || 'web';
  try {
    dump = runDsh( ['--profile', profile, '--dump-config'], {
      encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    console.log('skip: 没有可用的 dsh CLI（' + (error.code || error.message) + '）');
    console.log('退出码 2 = 跳过，不等于通过。');
    process.exit(2);
  }
}
dump = dump.replace(/\r\n/g, '\n');

let failed = 0;
const check = (cond, msg) => {
  console.log((cond ? '  ✓ ' : '  ✖ ') + msg);
  if (!cond) failed++;
};

const sliceOf = (name) => {
  const m = new RegExp('^([ \\t]*)- id: preset-' + name + '[ \\t]*$', 'm').exec(dump);
  if (!m) return '';
  const indent = m[1].length;
  const after = m.index + m[0].length;
  const lines = dump.slice(after).split('\n');
  let off = 0;
  for (let i = 1; i < lines.length; i++) {
    off += lines[i - 1].length + 1;
    const line = lines[i];
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    const ind = line.length - line.trimStart().length;
    if (ind <= indent) return dump.slice(m.index, after + off);
  }
  return dump.slice(m.index);
};

const fieldBlock = (text, key) => {
  const m = new RegExp('^([ \\t]*)' + key + ':[ \\t]*([^\\n]*)(?:\\n((?:\\1[ \\t]+[^\\n]*\\n?)*))?', 'm').exec(text);
  return m ? (m[2] + ' ' + (m[3] || '')) : '';
};

console.log('dump 来源: ' + (arg || 'dsh --dump-config') + '（' + dump.length + ' 字节）');
for (const [name, exp] of Object.entries(EXPECT)) {
  const slice = sliceOf(name);
  console.log('\n[' + name + ']');
  check(slice !== '' || !SHIPPED.has(name), SHIPPED.has(name) ? '进入合成结果' : '未安装（对照版本，默认不装）');
  if (!slice) continue;
  check(new RegExp('^\\s*order: ' + exp.order + '$', 'm').test(slice), 'order = ' + exp.order);
  const thrVal = fieldBlock(slice, 'thresholdRatio');
  const retVal = fieldBlock(slice, 'retainTokens');
  check(thrVal.trim() === exp.thr || (/^!!js\b/.test(thrVal) && thrVal.includes('DSH_FLASH_PRESETS_COMPACTION_RATIO')), '压缩阈值 ' + exp.thr + '（或动态 !!js）');
  check(retVal.trim() === exp.retain || (/^!!js\b/.test(retVal) && retVal.includes('DSH_FLASH_PRESETS_COMPACTION_RETAIN')), '保留预算 ' + exp.retain + '（或动态 !!js）');
  const rules = [...slice.matchAll(/^\s+(\d{1,2})\. /gm)].map((m) => Number(m[1]))
    .filter((n, i, all) => all.indexOf(n) === i);
  check(rules.length === exp.rules, '规则条数 ' + rules.length + '（期望 ' + exp.rules + '）');
  check(/mode: ptc/.test(slice), 'PTC 展示层');
}
const installed = (dump.match(/id: preset-flash-lean-ptc-v/g) || []).length;
check(installed === SHIPPED.size, '预设行数 ' + installed + '（' + [...SHIPPED].join(' / ') + '，期望 ' + SHIPPED.size + '）');

console.log('');
if (failed === 0) { console.log('运行时合成断言通过'); process.exit(0); }
console.error('运行时合成断言失败：' + failed + ' 项');
process.exit(1);
