// 发行包的现役 ID、展示元数据与无手动配置时的默认压缩阈值。历史及退役别名只在 legacy-preset-map.json 维护。
export const DEFAULT_RETAIN_TOKENS = 20000;

export const PRESET_CATALOG = Object.freeze([
  Object.freeze({
    id: 'flash-lean-ptc-v3-5',
    name: '精简·混合 v3.5',
    role: '效率优先',
    description: '保留 3+ 批量折叠与自适应混合工具（默认 25% / 20K）',
    defaultRatio: 0.25,
    defaultRetainTokens: DEFAULT_RETAIN_TOKENS,
    defaultAuto: true,
    order: 27,
  }),
  Object.freeze({
    id: 'flash-lean-ptc-v3-5-balance',
    name: '精简·混合 v3.5 balance',
    role: '长文均衡',
    description: '长文均衡阈值与自适应混合工具（默认 40% / 20K）',
    defaultRatio: 0.40,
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
