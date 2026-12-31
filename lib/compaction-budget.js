// #145 只在官方引擎已根据目标路由算出压力线、且尚未裁剪或生成摘要时处理保留量错误。
import { DEFAULT_RETAIN_TOKENS } from './preset-catalog.js?api=2';

const active = new WeakMap();

function rejectedBudget(error, target) {
  // DSH 没有导出压力线计算函数。仅识别已验证的原生校验错误，避免重复执行裁剪或摘要。
  const key = target && target.provider + '/' + target.model;
  if (!key || error?.constructor?.name !== 'TargetPressureConfigError' || error.targetKey !== key) return null;
  const prefix = 'BasicCompactionConfig: ' + key + ' retainTokens (';
  if (!error.message?.startsWith(prefix)) return null;
  const match = /^(\d+)\) must be less than threshold tokens (\d+)$/.exec(error.message.slice(prefix.length));
  if (!match || Number(match[2]) < 1) return null;
  return { retain: Number(match[1]), threshold: Number(match[2]) };
}

function wrapPressure(original, policies, legacy) {
  return async function (...args) {
    const [agent, header, signal] = args;
    const resolved = policies.get(agent)?.resolved;
    // 0.2 通过同一个入口处理压力与溢出恢复，仅前者会验证保留量。
    if (legacy && header !== 'pressure') return original.apply(this, args);
    try {
      return await original.apply(this, args);
    } catch (error) {
      if (!resolved || signal?.aborted) throw error;
      const target = legacy ? agent.session?.requestHeader?.()?.config : header?.config;
      const budget = rejectedBudget(error, target);
      if (!budget) throw error;
      const cfg = this.config;
      const policy = cfg.modelPolicies.find(p => p.provider === target.provider && p.model === target.model);
      if (resolved.sources?.retainTokens !== 'default' || cfg.retainTokens !== DEFAULT_RETAIN_TOKENS
          || budget.retain !== DEFAULT_RETAIN_TOKENS || policy?.retainTokens != null || policy?.retainRatio != null) {
        // 保留原异常类型，让宿主在普通回合按目标去重，切换模型时仍可报告失败。
        try {
          error.message += '（当前目标的 retainTokens 可用范围为 0–' + (budget.threshold - 1) + '，请调整手动配置）';
        } catch {}
        throw error;
      }
      // 仅重试这次校验失败的请求。共享引擎的冻结配置、其他会话和后续大窗口请求均保持原值。
      const config = Object.freeze({ ...cfg, retainTokens: Math.floor(budget.threshold / 2) });
      return original.apply(Object.create(this, { config: { value: config } }), args);
    }
  };
}

const CORDIS_ORIGINAL = Symbol.for('cordis.original');

export function unwrapCordis(service) {
  let cur = service;
  for (let i = 0; i < 8 && cur && typeof cur === 'object'; i++) {
    const next = cur[CORDIS_ORIGINAL];
    if (!next || next === cur) break;
    cur = next;
  }
  return cur;
}

// 引擎可由多个 Agent 共用。仅在 pre-step 链内安装一次，最后一个并发调用退出时还原。
function enterPressureGuard(service, agent, resolved) {
  const engine = unwrapCordis(service);
  if (engine?.constructor?.name !== 'BasicCompactionEngine'
      || !engine.config?.auto || !Array.isArray(engine.config.modelPolicies)) return;
  const key = typeof engine.compactPressure === 'function' ? 'compactPressure' : 'compactIfNeeded';
  if (typeof engine[key] !== 'function') return;
  let state = active.get(engine);
  if (!state) {
    if (Object.hasOwn(engine, key) || !Object.isExtensible(engine)) return;
    const policies = new Map();
    const wrapper = wrapPressure(engine[key], policies, key === 'compactIfNeeded');
    Object.defineProperty(engine, key, { value: wrapper, writable: true, configurable: true });
    state = { policies, wrapper };
    active.set(engine, state);
  }
  const entry = state.policies.get(agent) ?? { resolved, count: 0 };
  entry.resolved = resolved;
  entry.count++;
  state.policies.set(agent, entry);
  return () => {
    if (--entry.count) return;
    state.policies.delete(agent);
    if (!state.policies.size) {
      if (engine[key] === state.wrapper) delete engine[key];
      active.delete(engine);
    }
  };
}

export async function withPressureBudget(service, agent, resolved, next) {
  let release;
  // 不兼容或只读的第三方服务保持原样。宿主的 next() 只能调用一次，异常原样传出。
  try { release = enterPressureGuard(service, agent, resolved); } catch {}
  try {
    return await next();
  } finally {
    release?.();
  }
}
