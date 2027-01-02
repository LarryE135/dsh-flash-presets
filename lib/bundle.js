// 单一运行时入口（id: flash-presets）：自身 inject=[]，动态加载并按各自服务独立挂载子插件，
// 避免任一子模块或宿主服务缺失拖累其余功能；旧行覆盖由 row-overrides.js 换算。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 热更新可能只重新加载入口。新增导出的依赖使用固定的接口版本，避免命中旧版 ESM 缓存。
import { BUNDLE_DEFAULTS, LEGACY_ROWS, ROW_ID, collectRowOverrides, deepMerge, effectiveConfig, readUserPatches, stripJsExpr } from './row-overrides.js?api=6';
import { PRESET_IDS } from './preset-catalog.js?api=2';
import { resolveCompactionConfig } from './compaction-config.js?api=5';
import { checkPackageIntegrity } from './package-integrity.js?api=4';
import { createSettingsStore } from './settings-store.js?api=6';
import { createCompactionSynchronizer, createSettingsHandler, mountSettingsRoute } from './settings-route.js?api=10';

let PKG = null;
try {
  PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
} catch (error) {
  PKG = null;
}
const VERSION = typeof PKG?.version === 'string' ? PKG.version : '0.0.0';
const TAG = '[flash-presets]';
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function load(spec) {
  try { return { mod: await import(spec) }; } catch (error) { return { error }; }
}

const [aliasM, coreM, planM, gateM, cacheM, shellM, guidanceM] = await Promise.all([
  load('./alias-plugin.js?api=6'), load('./core.js?api=7'), load('./index.js?api=14'), load('./delivery-gate.js?api=9'), load('./prompt-cache.js?api=4'),
  load('./shell-preference.js?api=5'), load('./guidance.js?api=12'),
]);

function say(level, message) {
  try { console[level](TAG + ' ' + message); } catch (error) {}
}

function errText(error) {
  return String((error && error.message) || error).split('\n')[0];
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

let lastState = null;
export function bundleState() { return lastState; }

export const name = 'dsh-flash-presets';
export const inject = [];
export { ROW_ID, LEGACY_ROWS, BUNDLE_DEFAULTS };

export async function apply(ctx, config) {
  let disposed = false;
  let myState = null;
  try {
    if (typeof ctx.effect === 'function') ctx.effect(() => () => { disposed = true; if (myState !== null && lastState === myState) lastState = null; }, 'flash-presets: lifecycle');
  } catch (error) {}
  const received = isObj(config) ? config : {};
  const read = await readUserPatches(ctx);
  if (disposed) return;
  const collected = collectRowOverrides(read.patches);
  const eff = effectiveConfig(received, collected);
  // 磁盘补丁里的 !!js 不能在这里执行。优先使用宿主已求值的顶层配置，
  // 保留静态字段作为回退，跳过各预设子树下的同名行。
  let userBasicCfg = collected.compactionBasic;
  let hostVersion;
  try { hostVersion = ctx.get?.('profileContext')?.runtimeVersion; } catch {}
  hostVersion ||= '0.4.0-rc.2'; // Headless profiles can omit the runtime version.
  try {
    const loader = ctx.get?.('loader') ?? ctx.root?.get?.('loader');
    const store = loader?.store?.include?.subtree?.store ?? loader?.store;
    let live = store?.['compaction-basic']?.options?.config;
    if (!isObj(live)) {
      for (const entry of loader?.entries?.() ?? []) {
        if (entry?.options?.id === 'compaction-basic' && (!entry.parent || entry.parent === loader.root)) {
          live = entry.options.config;
          break;
        }
      }
    }
    if (isObj(live)) userBasicCfg = deepMerge(userBasicCfg, stripJsExpr(live));
  } catch { /* 旧宿主可能没有 loader */ }

  const settingsStore = createSettingsStore({ env: process.env });
  // 复用同一个 presetCompactionById 引用，面板实时修改阈值后效率快照与热同步立即可见。
  const presetCompactionById = {};
  const recomputeCompaction = (panelSettings) => {
    const primary = resolveCompactionConfig(eff.compaction, process.env, userBasicCfg, 'flash-lean-ptc-v3-5', panelSettings, hostVersion);
    for (const id of PRESET_IDS) {
      const r = id === 'flash-lean-ptc-v3-5'
        ? primary
        : resolveCompactionConfig(eff.compaction, process.env, userBasicCfg, id, panelSettings, hostVersion);
      presetCompactionById[id] = {
        auto: r.auto,
        thresholdRatio: r.thresholdRatio,
        retainTokens: r.retainTokens,
        ...(r.retainTail !== undefined && { retainTail: r.retainTail }),
        ...(r.quoteTokens !== undefined && { quoteTokens: r.quoteTokens }),
        sources: r.sources,
      };
    }
    return primary;
  };
  let compaction = recomputeCompaction(settingsStore.getState());
  let integrity;
  try {
    integrity = checkPackageIntegrity(PKG_ROOT);
  } catch (error) {
    integrity = { ok: false, modified: [], extra: [], missing: [], error: errText(error) };
    say('warn', '包完整性自检失败（其余功能不受影响）：' + errText(error));
  }
  const state = {
    features: {},
    legacy: collected.found,
    patchRead: read.ok ? 'ok' : read.reason,
    compaction, presetCompactionById,
    modifiedFiles: integrity.modified,
  };

  if (!read.ok) {
    say('warn', '没能读取 profile 补丁（' + read.reason + '），按旧行 id（' + Object.keys(LEGACY_ROWS).join(' / ') +
      '）写的覆盖这次没有换算；doctor 会单独检查。');
  }
  for (const w of compaction.warnings) {
    say('warn', '自动压缩配置告警：' + w);
  }
  if (integrity.skipped === 'no-manifest') {
    say('warn', '缺少包完整性清单 package-checksums.json（no-manifest），无法检测包内手工改动；建议重装 dsh-flash-presets。');
  } else if (integrity.skipped === 'invalid-manifest' || integrity.skipped === 'empty-manifest') {
    say('warn', '包完整性清单 package-checksums.json 损坏或为空（' + integrity.skipped + '），无法检测包内手工改动；建议重装 dsh-flash-presets。');
  } else if (!integrity.ok && (integrity.modified.length > 0 || integrity.missing.length > 0 || (integrity.extra && integrity.extra.length > 0))) {
    const touched = [
      ...integrity.modified,
      ...integrity.missing.map((f) => f + '(缺失)'),
      ...(integrity.extra || []).map((f) => f + '(未登记)'),
    ];
    say('warn', '检测到包内文件被手工改动：' + touched.join(', ') +
      ' —— 下次 dsh plugin update 会静默覆盖 node_modules 下的这些文件！建议把调参迁到设置页（Flash 预设 → 上下文管理）、profile 补丁（- id: ' +
      ROW_ID + ' 的 config.compaction / config.promptCache，或顶层 - id: compaction-basic）或环境变量（DSH_FLASH_PRESETS_COMPACTION / DSH_FLASH_PRESETS_PROMPT_CACHE），' +
      '或升级前运行 doctor.mjs --backup-local-edits 备份。');
  }
  for (const item of collected.found) {
    if (item.key === 'flashSh') continue; // 属于单独的 fl-bash 组件，由 lib/fl-bash-row.js 读回并提示
    say(item.note ? 'warn' : 'info', '沿用旧行 ' + item.id + ' 的覆盖（' + item.fields.join(', ') + '）→ 现在作用于「' + item.label + '」。' +
      (item.note ? ' 注意：' + item.note + '。' : '') +
      ' 建议改写到 id: ' + ROW_ID + ' 的 config.' + (item.key === 'core' ? 'toolConcurrency' : item.key) +
      ' 下（DSH 启动时那条 entry "' + item.id + '" not found 警告就是它）。');
  }

  const validateMod = (mod, cfg) => {
    try {
      const std = mod && mod.Config && mod.Config['~standard'];
      if (!std || typeof std.validate !== 'function') return [];
      const r = std.validate(cfg);
      if (!r || typeof r.then === 'function' || !Array.isArray(r.issues)) return [];
      return r.issues.map((i) => String((i && i.message) || i));
    } catch (error) {
      return [];
    }
  };
  const mount = (key, loaded, enabled, plugin, cfg) => {
    if (!enabled) { state.features[key] = 'off'; return; }
    if (loaded.error !== undefined) {
      state.features[key] = 'load-failed: ' + errText(loaded.error);
      say('error', key + ' 模块加载失败（其余功能不受影响）：' + errText(loaded.error));
      return;
    }
    const targetPlugin = plugin(loaded.mod);
    const issues = validateMod(targetPlugin, cfg);
    if (issues.length > 0) {
      state.features[key] = 'config-invalid: ' + issues.join('; ');
      say('warn', key + ' 配置不合法，已跳过挂载：' + issues.join('; '));
      return;
    }
    try {
      ctx.plugin(targetPlugin, cfg);
      state.features[key] = 'mounted';
    } catch (error) {
      state.features[key] = 'mount-failed: ' + errText(error);
      say('error', key + ' 启动失败（其余功能不受影响）：' + errText(error));
    }
  };

  const toToggleObj = (v, fallback) => (v === true ? { enabled: true } : v === false ? { enabled: false } : (isObj(v) ? v : fallback));
  const planObj = toToggleObj(eff.planMode, {});
  const { enabled: planOn, ...planCfg } = planObj;
  const aliasObj = toToggleObj(eff.alias, {});
  const { enabled: aliasOn } = aliasObj;
  const promptCacheCfg = toToggleObj(eff.promptCache, { enabled: true });
  const toolConcurrencyCfg = toToggleObj(eff.toolConcurrency, {});
  const deliveryGateCfg = toToggleObj(eff.deliveryGate, {});
  const hybridGuidanceCfg = toToggleObj(eff.hybridGuidance, { enabled: false });
  const hybridGuidanceOn = guidanceM.mod?.isHybridGuidanceEnabled?.(hybridGuidanceCfg) !== false;
  const dgEnv = process.env.DSH_DELIVERY_GATE;
  const dgRequested = dgEnv === '0' ? false : (dgEnv === '1' ? true : deliveryGateCfg.enabled === true);
  const preferFlBash = shellM.mod?.isEnabled(toToggleObj(eff.preferFlBash, {})) === true;
  mount('core', coreM, true, (m) => m.default, { toolConcurrency: toolConcurrencyCfg });
  mount('promptCache', cacheM, true, (m) => m.default, promptCacheCfg);
  // preferFlBash 沿用原有开关。子插件在两种状态下都撤回 rc.2 的旧提示。
  let shellStatus = () => ({ registered: false, isolatedAgents: 0 });
  mount('preferFlBash', shellM, true, (m) => m, {
    enabled: preferFlBash, report: read => { shellStatus = read; },
  });
  if (!preferFlBash && state.features.preferFlBash === 'mounted') state.features.preferFlBash = 'off';
  mount('hybridGuidance', guidanceM, hybridGuidanceOn, (m) => m.default, hybridGuidanceCfg);
  // 先挂载 deliveryGate 再挂载 planMode，确保配置校验失败时 planMode 与日志不会误报交付门已启用
  mount('deliveryGate', gateM, true, (m) => m, deliveryGateCfg);
  const dgActive = dgRequested && (deliveryGateCfg.maxRounds ?? 2) > 0 && state.features.deliveryGate === 'mounted';
  mount('planMode', planM, planOn !== false, (m) => m.default, {
    ...planCfg, promptCache: promptCacheCfg, presetCompactionById,
    deliveryGateEnabled: dgActive,
  });
  mount('alias', aliasM, aliasOn !== false, (m) => m.default, {});

  // 统一设置端点（/api/flash-presets/settings）+ 运行期压缩热同步
  const compactionSync = createCompactionSynchronizer(ctx, {
    getPresetCompactionById: () => presetCompactionById,
  });
  const onSettingsChanged = (nextPanelSettings, opts = {}) => {
    compactionSync.captureActive();
    compaction = recomputeCompaction(nextPanelSettings);
    state.compaction = compaction;
    if (myState) myState.compaction = compaction;
    if (opts.sync === true) return compactionSync.syncAll();
    return null;
  };
  const legacyCount = collected.found.filter((x) => x.key !== 'flashSh').length;
  const getRuntimeInfo = () => {
    const shellIsolation = shellStatus();
    return {
      features: { ...state.features },
      deliveryGateEnabled: dgActive,
      preferFlBash: preferFlBash && shellIsolation.registered,
      shellPreferenceConfigured: preferFlBash,
      shellIsolation,
      promptCacheEnabled: state.features.promptCache === 'mounted' && cacheM.mod?.isPromptCacheEnabled?.(promptCacheCfg) === true,
      flBashPlatform: process.platform === 'win32' && process.arch === 'x64',
      modifiedFilesCount: integrity.modified.length + integrity.missing.length + (integrity.extra ? integrity.extra.length : 0),
      legacyOverridesCount: legacyCount,
    };
  };
  const settingsHandler = createSettingsHandler({
    version: VERSION,
    store: settingsStore,
    profileCompactionCfg: eff.compaction,
    hostVersion,
    userBasicCfg,
    env: process.env,
    onSettingsChanged,
    getLiveCompaction: (targetCtx) => compactionSync.inspectLive(targetCtx),
    getRuntimeInfo,
    isDisposed: () => disposed,
  });
  mountSettingsRoute(ctx, settingsHandler);
  if (typeof ctx.on === 'function') {
    const attachSync = () => ctx.on('agent/created', (payload) => {
      if (disposed || !payload?.agent) return;
      compactionSync.syncAgent(payload.agent);
    });
    const attachBudget = () => ctx.on('agent/pre-step', (payload, next) => (
      disposed || !payload?.agent ? next() : compactionSync.withBudget(payload, next)
    ), { prepend: true });
    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(attachSync, 'flash-presets: compaction live sync');
        ctx.effect(attachBudget, 'flash-presets: compaction pressure budget');
      } else {
        attachSync();
        attachBudget();
      }
    } catch {}
  }
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['agents', 'agentPresets'], (child) => {
        if (!disposed) compactionSync.syncAll(child);
      });
    } catch {}
  }
  try { compactionSync.syncAll(); } catch {}

  if (aliasOn === false) say('warn', '历史 preset id 兼容已关闭（alias.enabled=false）：0.2.6 及更早建的会话可能打不开。');
  myState = { ...state, effective: eff };
  lastState = myState;
  const f = state.features;
  say('info', '单行组合 ' + ROW_ID + '｜core=' + f.core + ' promptCache=' + f.promptCache + ' planMode=' + f.planMode + ' alias=' + f.alias +
    ' preferFlBash=' + f.preferFlBash + ' hybridGuidance=' + f.hybridGuidance + ' deliveryGate=' + f.deliveryGate + (dgActive ? '(启用)' : '(默认关)') +
    '｜compaction=' + compaction.mode + '(auto=' + compaction.auto + ',ratio=' + compaction.thresholdRatio + ',v3.5-balance=' + presetCompactionById['flash-lean-ptc-v3-5-balance'].thresholdRatio + (compaction.retainTail === false ? ',quote=' + (compaction.quoteTokens ?? 'host') : ',retain=' + compaction.retainTokens) + ',src=' + compaction.source + ')' +
    '｜旧行覆盖 ' + legacyCount + ' 处');
}

export default { name, inject, apply };
