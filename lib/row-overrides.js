// 读回并换算旧行 id（flash-presets-core / plan-mode-ui / flash-presets-alias / delivery-gate / flash-sh）
// 的用户覆盖至单行 flash-presets，不修改用户文件；优先级：新行 > 旧行 > BUNDLE_DEFAULTS。

export const ROW_ID = 'flash-presets';

export const LEGACY_ROWS = Object.freeze(Object.assign(Object.create(null), {
  'flash-presets-core': { name: 'dsh-flash-presets/core', key: 'core', label: 'run_code 优化 A（glob/grep 并发）' },
  'plan-mode-ui': { name: 'dsh-flash-presets', key: 'planMode', label: '计划模式' },
  'flash-presets-alias': { name: 'dsh-flash-presets/alias', key: 'alias', label: '历史 preset id 兼容' },
  'delivery-gate': { name: 'dsh-flash-presets/delivery-gate', key: 'deliveryGate', label: '交付门' },
  'flash-sh': { name: 'dsh-flash-sh', key: 'flashSh', label: 'fl-bash（Windows Bash 工具）' },
}));

// 独立安装行不换算，仅提取供 doctor 提示
export const STANDALONE_FLASH_SH_ROW = 'fl-bash-standalone';
export const STANDALONE_ROW_IDS = Object.freeze(['fl-bash-standalone', 'flash-sh-standalone']);

export const BUNDLE_DEFAULTS = Object.freeze({
  toolConcurrency: Object.freeze({ enabled: false }),
  alias: Object.freeze({ enabled: true }),
  planMode: Object.freeze({ enabled: true }),
  promptCache: Object.freeze({ enabled: true }),
  preferFlBash: Object.freeze({ enabled: true }),
  hybridGuidance: Object.freeze({ enabled: false }),
  compaction: Object.freeze({}),
  deliveryGate: Object.freeze({ enabled: false, maxRounds: 2 }),
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isJsExprNode = (v) => isObj(v) && (typeof v.__jsExpr === 'string' || typeof v.__expr === 'string');

function hasJsExpr(value) {
  if (isJsExprNode(value)) return true;
  if (Array.isArray(value)) return value.some(hasJsExpr);
  if (isObj(value)) return Object.values(value).some(hasJsExpr);
  return false;
}

export function stripJsExpr(value) {
  if (!isObj(value)) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isJsExprNode(v)) continue;
    if (Array.isArray(v)) {
      if (hasJsExpr(v)) continue;
      out[k] = v;
      continue;
    }
    out[k] = isObj(v) ? stripJsExpr(v) : v;
  }
  return out;
}

export function omitMatchingPaths(target, mask) {
  if (!isObj(target) || !isObj(mask)) return target;
  const out = {};
  for (const [k, v] of Object.entries(target)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (!Object.prototype.hasOwnProperty.call(mask, k)) {
      out[k] = v;
      continue;
    }
    const mv = mask[k];
    if (isObj(v) && isObj(mv) && !isJsExprNode(mv)) {
      const sub = omitMatchingPaths(v, mv);
      if (Object.keys(sub).length > 0) out[k] = sub;
    }
  }
  return out;
}

export function deepMerge(...layers) {
  const out = {};
  for (const layer of layers) {
    if (!isObj(layer)) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : (isObj(v) ? deepMerge(v) : v);
    }
  }
  return out;
}

export function collectRowOverrides(patches) {
  const legacy = {};
  const rowDisabled = {};
  let own = {};
  const found = [];
  let standalone = null;
  let compactionBasic = null;
  if (!Array.isArray(patches)) return { legacy, own, found, standalone, compactionBasic };
  for (const item of patches) {
    if (!isObj(item) || item.insert !== undefined || typeof item.id !== 'string') continue;
    if (STANDALONE_ROW_IDS.includes(item.id)) {
      standalone = [...(standalone ?? []), ...(isObj(item.config) ? Object.keys(item.config).map((k) => 'config.' + k) : []), ...(item.disabled !== undefined ? ['disabled'] : [])];
      continue;
    }
    const hasConfig = Object.hasOwn(item, 'config');
    if (item.id === ROW_ID) {
      // Cordis skips a conditional override when the target name differs.
      if (item.name && item.name !== 'dsh-flash-presets') continue;
      // 对齐 Cordis applyPatches 语义：后层 patch 对同一 id 的 config 整段替换，不跨层复活已删除的旧键
      if (hasConfig) own = deepMerge(item.config);
      continue;
    }
    if (item.id === 'compaction-basic') {
      if (item.name && item.name !== '@deepseek-ai/dsh-compaction-basic') continue;
      if (hasConfig) compactionBasic = isObj(item.config) ? stripJsExpr(item.config) : null;
      continue;
    }
    const spec = Object.hasOwn(LEGACY_ROWS, item.id) ? LEGACY_ROWS[item.id] : undefined;
    if (spec === undefined || (item.name && item.name !== spec.name)) continue;
    const fields = [];
    let note;
    if (hasConfig && !isObj(item.config)) {
      delete legacy[spec.key === 'core' ? 'toolConcurrency' : spec.key];
    } else if (hasConfig) {
      // Cordis 按行替换整个 config（包括空对象）。单独的 disabled 补丁不覆盖 config。
      if (spec.key === 'core') {
        if (isObj(item.config.toolConcurrency)) {
          fields.push('config.toolConcurrency');
          legacy.toolConcurrency = deepMerge(item.config.toolConcurrency);
        } else delete legacy.toolConcurrency;
      } else {
        fields.push(...Object.keys(item.config).map((k) => 'config.' + k));
        legacy[spec.key] = deepMerge(item.config);
      }
      if ((spec.key === 'planMode' || spec.key === 'alias') && item.config.enabled === false) {
        note = 'config.enabled: false 在 0.3.2 里不起作用，0.3.4 起会真的关掉「' + spec.label + '」' +
          (spec.key === 'alias' ? '（历史 preset id 的旧会话可能打不开）' : '') + '；不想关就删掉这一项';
      }
    }
    // disabled 跨层追踪：disabled:true 压过 config.enabled，disabled:false 仅撤销前层关闭（不合成 enabled:true）
    if (item.disabled === true) { fields.push('disabled'); rowDisabled[spec.key] = true; }
    else if (item.disabled === false || item.disabled === null) { fields.push('disabled:false'); rowDisabled[spec.key] = false; }
    else if (item.disabled !== undefined) {
      const prev = note === undefined ? '' : note + '；';
      if (spec.key === 'flashSh') { rowDisabled[spec.key] = true; note = prev + 'disabled 不是字面量布尔值（如 !!js 表达式），无法换算；fl-bash 按关闭处理'; }
      else note = prev + 'disabled 不是字面量布尔值（如 !!js 表达式），无法换算，已忽略这一项';
    }
    if (fields.length === 0 && note === undefined) continue;
    found.push({ id: item.id, key: spec.key, label: spec.label, fields, ...(note ? { note } : {}) });
  }
  for (const [key, isOff] of Object.entries(rowDisabled)) {
    if (isOff !== true) continue;
    const targetKey = key === 'core' ? 'toolConcurrency' : key;
    legacy[targetKey] = deepMerge(legacy[targetKey], { enabled: false });
  }
  return { legacy, own, found, standalone, compactionBasic };
}

export function effectiveConfig(received, collected) {
  const c = collected || { legacy: {}, own: {} };
  // 若新行 id: flash-presets 显式写了某字段（含 !!js 表达式），旧行不得反向覆盖 Cordis 已求值的 received 字段
  const legacyFiltered = omitMatchingPaths(c.legacy, c.own);
  // 剥离磁盘补丁中未求值的 !!js AST 节点（含数组内节点），防止覆写 Cordis 已求值并传入 received 的真实配置值
  return deepMerge(BUNDLE_DEFAULTS, received, stripJsExpr(legacyFiltered), stripJsExpr(c.own));
}

export async function readUserPatches(ctx) {
  let profile;
  try { profile = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined; } catch (error) { profile = undefined; }
  if (!isObj(profile)) return { ok: false, reason: 'no-profile-context', patches: [] };
  let boot;
  try { boot = await import('@deepseek-ai/dsh-app-boot'); } catch (error) {
    return { ok: false, reason: 'app-boot-unavailable: ' + String((error && error.message) || error), patches: [] };
  }
  if (typeof boot.loadOptionalPatches !== 'function') return { ok: false, reason: 'loadOptionalPatches-missing', patches: [] };
  const { join, resolve } = await import('node:path');
  const patches = [];
  const errors = [];
  const rawFiles = [profile.patchPath, typeof profile.home === 'string' ? join(profile.home, 'cordis.patch.yml') : undefined];
  const seen = new Set();
  for (const file of rawFiles) {
    if (typeof file !== 'string' || file === '') continue;
    const norm = resolve(file);
    const dedupKey = process.platform === 'win32' ? norm.toLowerCase() : norm;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    try { patches.push(...(boot.loadOptionalPatches('dsh', file) ?? [])); } catch (error) { errors.push(file + ': ' + String((error && error.message) || error)); }
  }
  // DSH 0.3：CLI --patch 改为 profile.overlayPaths: readonly string[]；兼容 DSH 0.2 的 profile.overlays 对象数组
  if (Array.isArray(profile.overlayPaths)) {
    const loadOverlay = typeof boot.loadOverlayPatches === 'function' ? boot.loadOverlayPatches : boot.loadOptionalPatches;
    for (const file of profile.overlayPaths) {
      if (typeof file !== 'string' || file === '') continue;
      try { patches.push(...(loadOverlay('dsh', file) ?? [])); } catch (error) { errors.push(file + ': ' + String((error && error.message) || error)); }
    }
  }
  if (Array.isArray(profile.overlays)) patches.push(...profile.overlays);
  return { ok: errors.length === 0, fileErrors: errors.length > 0, reason: errors.join('; ') || undefined, patches };
}
