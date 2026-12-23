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
import { runDsh } from './lib/run-dsh.mjs';
import { extractUserCompactionBasic } from './platform-tags.mjs';
import { compactionExpression, resolveCompactionConfig } from '../lib/compaction-config.js';
import { BUNDLE_ONLY_PRESET_IDS } from '../lib/preset-catalog.js';
const EXPECT = {
  'flash-lean-ptc-v3-5': { order: 27, rules: 13, thr: '0.25', retain: '20000', hybrid: true },
  'flash-lean-ptc-v3-5-balance': { order: 30, rules: 4, thr: '0.35', retain: '20000', hybrid: true },
};
const BUNDLE_ONLY = new Set(BUNDLE_ONLY_PRESET_IDS);
const argv = process.argv.slice(2);
const forceStandalone = argv.includes('--standalone');
const arg = argv.find((a) => !a.startsWith('--'));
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

// 检测是否为组合包安装（存在 id: flash-presets 运行时行）；独立脚本安装不含 BUNDLE_ONLY 预设（如 v3.7）
const isBundleDump = !forceStandalone && /^[ \t]*- id: flash-presets[ \t]*$/m.test(dump);
// 只以顶层配置和安装环境推算脚本安装期的字面量，绝不以待检预设本身作为预期。
const manual = !isBundleDump && !argv.includes('--defaults') ? extractUserCompactionBasic(dump) : null;
const SHIPPED = new Set(Object.keys(EXPECT).filter((id) => isBundleDump || !BUNDLE_ONLY.has(id)));

console.log('dump 来源: ' + (arg || 'dsh --dump-config') + '（' + dump.length + ' 字节，模式: ' + (isBundleDump ? '组合包' : '独立脚本') + '）');
for (const [name, exp] of Object.entries(EXPECT)) {
  const slice = sliceOf(name);
  console.log('\n[' + name + ']');
  check(slice !== '' || !SHIPPED.has(name), SHIPPED.has(name) ? '进入合成结果' : '未安装（仅组合包提供，脚本安装默认跳过）');
  if (!slice) continue;
  check(new RegExp('^\\s*order: ' + exp.order + '$', 'm').test(slice), 'order = ' + exp.order);
  const cfg = resolveCompactionConfig(null, argv.includes('--defaults') ? {} : process.env, manual, name);
  const nativePtc = slice.includes('@deepseek-ai/dsh-tool-registry-ptc');
  if (!isBundleDump) {
    check(!cfg.warnings.length, '手动压缩参数合法' + (cfg.warnings.length ? ' ' + cfg.warnings.join('，') : ''));
    exp.thr = cfg.thresholdRatio;
    exp.retain = cfg.retainTokens;
    check(fieldBlock(slice, 'auto').trim() === String(cfg.auto), '自动压缩 ' + cfg.auto);
    // 0.4 的独立补丁即使漏掉 retainTail 也能加载，但不会使用保留预算。
    if (nativePtc) {
      const retainTail = manual?.retainTail !== false;
      check(fieldBlock(slice, 'retainTail').trim() === String(retainTail), '近期原文保留开关 ' + retainTail);
      check(!/^\s*compactionRetries:/m.test(slice), '不写入已移除的 compactionRetries');
    }
  }
  const thrVal = fieldBlock(slice, 'thresholdRatio').trim();
  const retVal = fieldBlock(slice, 'retainTokens').trim();
  const thrNumOk = thrVal !== '' && Number.isFinite(Number(thrVal)) && Number(thrVal) === Number(exp.thr);
  const retNumOk = retVal !== '' && Number.isFinite(Number(retVal)) && Number(retVal) === Number(exp.retain);
  // 0.2 导出 !!js >- 块标量，0.3+ 直接按空格折行。核对压缩行的完整表达式。
  const compact = slice.indexOf('- id: compaction-basic');
  const expr = compact === -1 ? '' : fieldBlock(slice.slice(compact), 'config')
    .trim().replace(/^!!js\s+>-?\s+/, '!!js ').replace(/\s+/g, ' ');
  const dynamic = isBundleDump && expr === '!!js ' + compactionExpression(name);
  check(dynamic || thrNumOk, '压缩阈值 ' + exp.thr);
  check(dynamic || retNumOk, '保留预算 ' + exp.retain);
  const rules = [...slice.matchAll(/^\s+(\d{1,2})\. /gm)].map((m) => Number(m[1]))
    .filter((n, i, all) => all.indexOf(n) === i);
  check(rules.length === exp.rules, '规则条数 ' + rules.length + '（期望 ' + exp.rules + '）');
  const expectHybrid = Boolean(exp.hybrid && isBundleDump);
  check(expectHybrid ? /dsh-flash-presets\/hybrid/.test(slice) : nativePtc || /mode: ptc/.test(slice),
        expectHybrid ? '自适应混合展示层 dsh-flash-presets/hybrid' : '宿主原生 PTC 展示层');
}
const installedIds = [...dump.matchAll(/^[ \t]*- id: preset-(flash-lean-ptc-v[\w-]*)[ \t]*$/gm)].map((m) => m[1]);
const compatAllowed = new Set(isBundleDump ? [] : ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v3-balance']);
const compatIds = installedIds.filter((id) => !SHIPPED.has(id) && compatAllowed.has(id) && /^\s*order: 99$/m.test(sliceOf(id)));
const unexpectedIds = installedIds.filter((id) => !SHIPPED.has(id) && !compatIds.includes(id));
check(
  unexpectedIds.length === 0 && installedIds.length === SHIPPED.size + compatIds.length && new Set(installedIds).size === installedIds.length,
  '预设行数 ' + installedIds.length + '（现役 ' + [...SHIPPED].join(' / ') + (compatIds.length ? ' + 兼容行 order:99 ' + compatIds.join(' / ') : '') + '；期望 ' + (SHIPPED.size + compatIds.length) + '）',
);

console.log('');
if (failed === 0) { console.log('运行时合成断言通过'); process.exit(0); }
console.error('运行时合成断言失败：' + failed + ' 项');
process.exit(1);
