// dsh-flash-presets 的单一运行时入口（0.3.4 起；组合包里的一行 id: flash-presets）。
//
// 为什么合成一行：0.3.2 的插件页上本包占 6 个组件（2 个预设 + 4 个运行时行），其中 4 个运行时行
// 标题都是裸模块名（dsh-flash-presets/core、…/alias、…/delivery-gate），用户看不出各管什么。
// 现在 5 个运行时子功能挂在同一行下面，各自作为**子插件**启动：
//
//   子插件           需要的宿主服务                  缺了会怎样
//   别名层 alias     agentPresets                    只有它等着，其余照常
//   优化 A core      tools, agents                   只有它等着，其余照常
//   前缀缓存稳定     systemPrompt                    只有它等着，其余照常（CLI/Web/桌面通用）
//   计划模式宿主     webServer, connection, systemPrompt, tools  只有它等着（纯 CLI 没有 webServer）
//   交付门           systemPrompt                    只有它等着
//
// 本行自己 inject 为空，任何宿主上都能立即进入运行状态；子插件各自按 inject 等待，
// 互不牵连 —— 这正是当初拆成 4 行要解决的问题（第五轮审计 T1-1：webServer 那一行在桌面端 pending，
// 别名层跟着不跑），合成一行后仍然成立。各子模块也是**动态 import**，任何一个文件/依赖
// 加载失败（比如 zod 解析不到）只影响它自己。
//
// Bash 工具 fl-bash 不在这一行下面：它是插件页上单独的组件（行 id fl-bash，见 lib/fl-bash-row.js）。
//
// 用户以前按旧行 id 写的覆盖由 row-overrides.js 读回并换算（见该文件头注释）。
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

// 顶层 await：五个子模块并行加载，失败各记各的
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

/** 供测试与 doctor 用：最近一次 apply 的结果。 */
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
    // 读不了用户补丁 ≠ 没有旧覆盖：说清楚，让人知道去哪儿看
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
  // 顺序与 0.3.2 的行序一致：core → 前缀缓存 → 计划模式 → 别名 → 交付门
  mount('core', coreM, true, (m) => m.default, { toolConcurrency: isObj(eff.toolConcurrency) ? eff.toolConcurrency : {} });
  mount('promptCache', cacheM, true, (m) => m.default, promptCacheCfg);
  mount('planMode', planM, planOn !== false, (m) => m.default, { ...planCfg, promptCache: promptCacheCfg });
  mount('alias', aliasM, aliasOn !== false, (m) => m.default, {});
  // 交付门：总是挂上，由它自己按 enabled / DSH_DELIVERY_GATE 决定做不做事（与 0.3.2 的独立行一致）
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
