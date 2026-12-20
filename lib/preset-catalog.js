// 发行包的现役 ID 和无手动配置时的阈值。历史及退役别名只在 legacy-preset-map.json 维护。
export const PRESET_RATIOS = Object.freeze({
  'flash-lean-ptc-v3-5': 0.25,
  'flash-lean-ptc-v3-5-balance': 0.40,
});
export const PRESET_IDS = Object.freeze(Object.keys(PRESET_RATIOS));
// v3.5 balance 仅随插件管理器（组合包）安装；v3.5 在组合包内使用自适应混合工具，脚本式纯 YAML 安装自动切为原生 PTC。
export const BUNDLE_ONLY_PRESET_IDS = Object.freeze(['flash-lean-ptc-v3-5-balance']);
export const STANDALONE_PRESET_IDS = Object.freeze(PRESET_IDS.filter(id => !BUNDLE_ONLY_PRESET_IDS.includes(id)));

export function defaultRatioFor(id) {
  return Object.hasOwn(PRESET_RATIOS, id) ? PRESET_RATIOS[id] : PRESET_RATIOS['flash-lean-ptc-v3-5'];
}
