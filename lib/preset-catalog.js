// 发行包的现役 ID、展示元数据与无手动配置时的默认压缩阈值。历史及退役别名只在 legacy-preset-map.json 维护。
export const DEFAULT_RETAIN_TOKENS = 20000;

export const PRESET_CATALOG = Object.freeze([
  Object.freeze({
    id: 'flash-lean-ptc-v3-5',
    name: '精简·混合 v3.5',
    role: '效率优先',
    description: '默认效率预设（13 条强纪律、默认 25% / 20K），自适应混合工具',
    defaultRatio: 0.25,
    defaultRetainTokens: DEFAULT_RETAIN_TOKENS,
    defaultAuto: true,
    order: 27,
  }),
  Object.freeze({
    id: 'flash-lean-ptc-v3-5-balance',
    name: '精简·混合 v3.5 balance',
    role: '复杂长任务',
    description: '弱约束均衡预设（4 条底线规则、默认 35% / 20K），适合复杂排障、重构与长上下文',
    defaultRatio: 0.35,
    defaultRetainTokens: DEFAULT_RETAIN_TOKENS,
    defaultAuto: true,
    order: 30,
  }),
]);

export const PRESET_RATIOS = Object.freeze(
  Object.fromEntries(PRESET_CATALOG.map((p) => [p.id, p.defaultRatio])),
);
export const PRESET_IDS = Object.freeze(Object.keys(PRESET_RATIOS));
// v3.5 balance 仅随插件管理器（组合包）安装；v3.5 在组合包内使用自适应混合工具，脚本式纯 YAML 安装自动切为原生 PTC。
export const BUNDLE_ONLY_PRESET_IDS = Object.freeze(['flash-lean-ptc-v3-5-balance']);
export const STANDALONE_PRESET_IDS = Object.freeze(PRESET_IDS.filter(id => !BUNDLE_ONLY_PRESET_IDS.includes(id)));

export function presetMetaOf(id) {
  return PRESET_CATALOG.find((p) => p.id === id) ?? null;
}

export function defaultRatioFor(id) {
  return Object.hasOwn(PRESET_RATIOS, id) ? PRESET_RATIOS[id] : PRESET_RATIOS['flash-lean-ptc-v3-5'];
}
