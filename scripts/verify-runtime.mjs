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
import { createHash } from 'node:crypto';
import { dumpConfig } from './lib/run-dsh.mjs';
import { standaloneCompaction, standaloneHost } from './platform-tags.mjs';
import { readItems } from './lib/patch-yaml.mjs';
import { aliasRuntime, composedRows, presetDefinitions } from './lib/preset-profile.mjs';
import { compactionExpression, resolveCompactionConfig } from '../lib/compaction-config.js';
import { BUNDLE_ONLY_PRESET_IDS } from '../lib/preset-catalog.js';
const EXPECT = {
  'flash-lean-ptc-v3-5': { order: 27, rules: 13, thr: '0.25', retain: '20000', hybrid: true },
  'flash-lean-ptc-v3-5-balance': { order: 30, rules: 4, thr: '0.35', retain: '20000', hybrid: true },
};
const BUNDLE_ONLY = new Set(BUNDLE_ONLY_PRESET_IDS);
// 各发行标签 cordis.patch.yml 的 compaction-basic.config 原始表达式（不含标签本身）。
// 每行依次为 v0.4.5 / v0.4.6-alpha1 共用的版本和 v0.4.6-alpha2。只比对当前预设，不执行表达式。
const publishedCompaction = new Map([
  ['flash-lean-ptc-v3-5', [
    '30ec10de46b969a776072a875d34ecd7f96e35d58b7939c8cf1ff5b1298234c4',
    'f592ae7524ef6a285b40d06ad9f90606030742d06890aea71407ce10c917c424',
  ]],
  ['flash-lean-ptc-v3-5-balance', [
    '1adec50a23ac400bedd7e5b5478026e687d13b42d88ccd5e5e53dfb64c3f9e88',
    'ad953881526b0470ce589070ac1f2be9636859a292d5f9d540eab6429a6eb56f',
  ]],
]);
function knownCompaction(id, config) {
  const expr = config.__jsExpr;
  if (typeof expr !== 'string' || Object.keys(config).length !== 1) return false;
  return expr === compactionExpression(id) ||
    publishedCompaction.get(id)?.includes(createHash('sha256').update(expr).digest('hex'));
}
const argv = process.argv.slice(2);
const forceStandalone = argv.includes('--standalone');
const arg = argv.find((a) => !a.startsWith('--'));
let dump, rows, definitions;
try {
  dump = arg ? fs.readFileSync(arg, 'utf8') : dumpConfig(process.env.DSH_PROFILE || 'web');
  rows = composedRows(readItems(dump));
  definitions = presetDefinitions(rows);
} catch (error) {
  if (error.code === 'DSH_NOT_FOUND') {
    console.log('skip: 未安装 dsh CLI，退出码 2 = 跳过。');
    process.exit(2);
  }
  console.error('✖ 无法核实运行时合成配置：' + error.message);
  process.exit(1);
}

let failed = 0;
const check = (cond, msg) => {
  console.log((cond ? '  ✓ ' : '  ✖ ') + msg);
  if (!cond) failed++;
};

const isBundleDump = !forceStandalone && rows.some(r => ['flash-presets', 'flash-presets-alias'].includes(r.id));
if (isBundleDump) check(aliasRuntime(rows) && process.env.DSH_FLASH_PRESETS_ALIAS !== '0', '运行时插件与历史别名已启用');
const SHIPPED = new Set(Object.keys(EXPECT).filter((id) => isBundleDump || !BUNDLE_ONLY.has(id)));
// 只以顶层配置和安装环境推算脚本安装期的字面量。导入文件可用 DSH_INSTALL_DIR 指明来源。
const manual = !isBundleDump && !argv.includes('--defaults') ? standaloneCompaction(dump) : null;
let hostVersion;
try {
  hostVersion = !isBundleDump && standaloneHost([...SHIPPED].map(id => definitions.get(id)), { probeCli: !arg });
} catch (error) {
  console.error('✖ 无法核实宿主配置：' + error.message);
  process.exit(1);
}

console.log('dump 来源: ' + (arg || 'dsh --dump-config') + '（' + Buffer.byteLength(dump) + ' 字节，模式: ' + (isBundleDump ? '组合包' : '独立脚本') + '）');
for (const name of SHIPPED) {
  const exp = EXPECT[name];
  const preset = definitions.get(name)?.config;
  console.log('\n[' + name + ']');
  check(Boolean(preset), '已注册且启用');
  if (!preset) continue;
  check(preset.order === exp.order, 'order = ' + exp.order);
  let plugins;
  try { plugins = composedRows(preset.plugins, { patch: false }); }
  catch (error) { check(false, '预设插件结构无效：' + error.message); continue; }
  const plugin = id => plugins.find(p => p.id === id && !p.disabled);
  const presentation = plugin('tool-presentation');
  const nativePtc = presentation?.name === '@deepseek-ai/dsh-tool-registry-ptc';
  const compact = plugin('compaction-basic');
  check(compact?.name === '@deepseek-ai/dsh-compaction-basic', '压缩插件已启用');
  const actual = compact?.config ?? {};
  const cfg = resolveCompactionConfig(null, argv.includes('--defaults') ? {} : process.env, manual, name, null, hostVersion);
  if (!isBundleDump) {
    check(!cfg.warnings.length, '手动压缩参数合法' + (cfg.warnings.length ? ' ' + cfg.warnings.join('，') : ''));
    check(actual.auto === cfg.auto, '自动压缩 ' + cfg.auto);
    check(actual.retainTail === cfg.retainTail, '近期原文保留开关 ' + (cfg.retainTail ?? '未设置'));
    check(actual.quoteTokens === cfg.quoteTokens, '摘录预算符合宿主版本与手动配置');
    check(!Object.hasOwn(actual, 'compactionRetries'), '不写入已移除的 compactionRetries');
  }
  const dynamic = isBundleDump && Object.hasOwn(actual, '__jsExpr');
  const threshold = isBundleDump ? Number(exp.thr) : cfg.thresholdRatio;
  const retain = isBundleDump ? Number(exp.retain) : cfg.retainTokens;
  if (dynamic) {
    check(knownCompaction(name, actual), '压缩表达式与该预设的当前或已发行版本一致');
  } else {
    check(actual.thresholdRatio === threshold, '压缩阈值 ' + threshold);
    check(actual.retainTokens === retain, '保留预算 ' + retain);
  }
  const suffix = plugin('persona')?.config?.suffix;
  const rules = [...String(suffix || '').matchAll(/^\s*(\d{1,2})\. /gm)].map(m => Number(m[1]));
  check(rules.length === exp.rules && rules.every((n, i) => n === i + 1), '规则条数 ' + rules.length + '（期望 ' + exp.rules + '）');
  check(isBundleDump ? presentation?.name === 'dsh-flash-presets/hybrid' :
      hostVersion ? nativePtc : presentation?.name === '@deepseek-ai/dsh-agent-tool-presentation' && presentation.config?.mode === 'ptc',
    isBundleDump ? '自适应混合展示层 dsh-flash-presets/hybrid' : '宿主原生 PTC 展示层');
}
const installedIds = [...definitions.keys()].filter(id => id.startsWith('flash-lean-ptc-v'));
const compatAllowed = new Set(isBundleDump ? [] : ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v3-balance']);
const unexpected = installedIds.filter(id => !SHIPPED.has(id) && !(compatAllowed.has(id) && definitions.get(id).config.order === 99));
check(unexpected.length === 0, '已启用的预设：' + installedIds.join(' / ') + (unexpected.length ? '，未知行：' + unexpected.join(' / ') : ''));

console.log('');
if (failed === 0) { console.log('运行时合成断言通过'); process.exit(0); }
console.error('运行时合成断言失败：' + failed + ' 项');
process.exit(1);
