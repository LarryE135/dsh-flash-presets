// 单一运行时入口（id: flash-presets）：自身 inject=[]，动态加载并按各自服务独立挂载 5 个子插件，
// 避免任一子模块或宿主服务缺失拖累其余功能；旧行覆盖由 row-overrides.js 换算。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLE_DEFAULTS, LEGACY_ROWS, ROW_ID, collectRowOverrides, effectiveConfig, readUserPatches } from './row-overrides.js';
import { resolveCompactionConfig } from './compaction-config.js';
import { checkPackageIntegrity } from './package-integrity.js';

const TAG = '[flash-presets]';
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function load(spec) {
  try { return { mod: await import(spec) }; } catch (error) { return { error }; }
}

const [aliasM, coreM, planM, gateM, cacheM] = await Promise.all([
  load('./alias-plugin.js'), load('./core.js'), load('./index.js'), load('./delivery-gate.js'), load('./prompt-cache.js'),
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
  try {
    if (typeof ctx.effect === 'function') ctx.effect(() => () => { disposed = true; }, 'flash-presets: lifecycle');
  } catch (error) {}
  const received = isObj(config) ? config : {};
  const read = await readUserPatches(ctx);
  if (disposed) return;
  const collected = collectRowOverrides(read.patches);
  const eff = effectiveConfig(received, collected);
  const compaction = resolveCompactionConfig(eff.compaction, process.env);
  const integrity = checkPackageIntegrity(PKG_ROOT);
  const state = {
    features: {},
    legacy: collected.found,
    patchRead: read.ok ? 'ok' : read.reason,
    compaction,
    modifiedFiles: integrity.modified,
  };

  if (!read.ok) {
    say('warn', '没能读取 profile 补丁（' + read.reason + '），按旧行 id（' + Object.keys(LEGACY_ROWS).join(' / ') +
      '）写的覆盖这次没有换算；doctor 会单独检查。');
  }
  for (const w of compaction.warnings) {
    say('warn', '自动压缩配置告警：' + w);
  }
  if (!integrity.ok && (integrity.modified.length > 0 || integrity.missing.length > 0)) {
    const touched = [...integrity.modified, ...integrity.missing.map((f) => f + '(缺失)')];
    say('warn', '检测到包内文件被手工改动：' + touched.join(', ') +
      ' —— 下次 dsh plugin update 会静默覆盖 node_modules 下的这些文件！建议把调参迁到 profile 补丁（- id: ' +
      ROW_ID + ' 的 config.compaction / config.promptCache）或环境变量（DSH_FLASH_PRESETS_COMPACTION / DSH_FLASH_PRESETS_PROMPT_CACHE），' +
      '或升级前运行 doctor.mjs --backup-local-edits 备份。');
  }
  for (const item of collected.found) {
    if (item.key === 'flashSh') continue; // 属于单独的 fl-bash 组件，由 lib/fl-bash-row.js 读回并提示
    say(item.note ? 'warn' : 'info', '沿用旧行 ' + item.id + ' 的覆盖（' + item.fields.join(', ') + '）→ 现在作用于「' + item.label + '」。' +
      (item.note ? ' 注意：' + item.note + '。' : '') +
      ' 建议改写到 id: ' + ROW_ID + ' 的 config.' + (item.key === 'core' ? 'toolConcurrency' : item.key) +
      ' 下（DSH 启动时那条 entry "' + item.id + '" not found 警告就是它）。');
  }

  const mount = (key, loaded, enabled, plugin, cfg) => {
    if (loaded.error !== undefined) {
      state.features[key] = 'load-failed: ' + errText(loaded.error);
      say('error', key + ' 模块加载失败（其余功能不受影响）：' + errText(loaded.error));
      return;
    }
    if (!enabled) { state.features[key] = 'off'; return; }
    try {
      ctx.plugin(plugin(loaded.mod), cfg);
      state.features[key] = 'mounted';
    } catch (error) {
      state.features[key] = 'mount-failed: ' + errText(error);
      say('error', key + ' 启动失败（其余功能不受影响）：' + errText(error));
    }
  };

  const { enabled: planOn, ...planCfg } = isObj(eff.planMode) ? eff.planMode : {};
  const { enabled: aliasOn } = isObj(eff.alias) ? eff.alias : {};
  const promptCacheCfg = isObj(eff.promptCache) ? eff.promptCache : { enabled: true };
  mount('core', coreM, true, (m) => m.default, { toolConcurrency: isObj(eff.toolConcurrency) ? eff.toolConcurrency : {} });
  mount('promptCache', cacheM, true, (m) => m.default, promptCacheCfg);
  mount('planMode', planM, planOn !== false, (m) => m.default, { ...planCfg, promptCache: promptCacheCfg });
  mount('alias', aliasM, aliasOn !== false, (m) => m.default, {});
  mount('deliveryGate', gateM, true, (m) => m, isObj(eff.deliveryGate) ? eff.deliveryGate : {});

  if (aliasOn === false) say('warn', '历史 preset id 兼容已关闭（alias.enabled=false）：0.2.6 及更早建的会话可能打不开。');
  lastState = { ...state, effective: eff };
  const f = state.features;
  say('info', '单行组合 ' + ROW_ID + '｜core=' + f.core + ' promptCache=' + f.promptCache + ' planMode=' + f.planMode + ' alias=' + f.alias +
    ' deliveryGate=' + f.deliveryGate + (eff.deliveryGate && eff.deliveryGate.enabled === true ? '(启用)' : '(默认关)') +
    '｜compaction=' + compaction.mode + '(auto=' + compaction.auto + ',ratio=' + compaction.thresholdRatio + ',retain=' + compaction.retainTokens + ',src=' + compaction.source + ')' +
    '｜旧行覆盖 ' + collected.found.filter((x) => x.key !== 'flashSh').length + ' 处');
}

export default { name, inject, apply };
