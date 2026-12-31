// #145 使用 DSH 原版引擎的 pre-step、目标策略、预算校验与切换异常处理。
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { compactionExpression, resolveCompactionConfig } from '../../../lib/compaction-config.js';
import { PRESET_IDS } from '../../../lib/preset-catalog.js';
import { createCompactionSynchronizer } from '../../../lib/settings-route.js';

const { Context } = await import('@deepseek-ai/cordis');
const { default: Basic } = await import('@deepseek-ai/dsh-compaction-basic');
const legacy = typeof Basic.prototype.compactPressure !== 'function';

// 0.4.0-rc.1 起上游压力线不再扣除 reservedCompletionTokens（默认 headroom=32768），
// 小上下文窗口才触发 retainTokens >= thresholdTokens；0.3.x / 0.4.0-alpha.1 则由 maxTokens 扣除触发。
const v04Budget = Boolean(Basic.Config?.dict?.minSummaryTokens);
const windowFor = maxTokens => {
  if (!v04Budget) return 131072;
  // 把旧版测试用的 maxTokens 档位映射到等价的 0.4.0-rc.1 压力线（20001 / 20000 / 16384 / <=0 / 25536）
  if (maxTokens === 45535) return 80004;     // 80004 * 0.25 = 20001
  if (maxTokens === 45536) return 80000;     // 80000 * 0.25 = 20000
  if (maxTokens === 49152 || maxTokens === undefined) return 65536; // 65536 * 0.25 = 16384
  if (maxTokens === 40000) return 102144;    // 102144 * 0.25 = 25536
  if (maxTokens === 65536) return 32768;     // 32768 - 32768 = 0 (leaving no pressure budget)
  return 131072;
};

function fixture(id, options = {}) {
  const ctx = new Context();
  const warnings = [];
  const compacted = [];
  const byId = { [id]: resolveCompactionConfig(options.profile, options.env ?? {}, options.basic, id, options.panel) };
  const { auto, thresholdRatio, retainTokens } = byId[id];
  ctx.provide('sessionProjections', { register: () => ({}) });
  if (options.registry) ctx.provide('agentPresets', options.registry);
  let activeWindow = options.contextWindow ?? 131072;
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: activeWindow }, defaultMaxTokens: 49152 }) });
  const nodes = (options.tokens ?? []).map((tokens, seq) => ({ seq, tokens }));
  const events = nodes.map(({ seq }) => seq % 2 && !options.unanswered
    ? { seq, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } } }
    : { seq, type: 'user/message' });
  ctx.provide('tokenMeter', { measure: session => ({ totalTokens: session.total, nodes }) });
  ctx.logger.exporter({ export(message) {
    if (message.type === 'warn') warnings.push(message.args[0]);
  } });
  // 用实际预设表达式探测宿主 schema。0.4 默认不保留尾部，0.3 则拒绝 retainTail 键。
  const defaults = runInNewContext(compactionExpression(id), { ctx: { fiber: { runtime: Basic } }, process: { env: {} } });
  const engine = new Basic(ctx, { ...defaults, auto, thresholdRatio, retainTokens, ...options.engine });
  if (nodes.length) {
    // 宿主负责选取实际摘要范围。只替换最后的摘要写入，0.4 自动压缩直接调用 compactRange。
    const method = typeof engine.compactRange === 'function' ? 'compactRange' : 'compactRegion';
    engine[method] = async function (start, end, agent) {
      compacted.push({ start, end, retain: this.config.retainTokens });
      const shadowedTokenCount = nodes.slice(start, end + 1).reduce((total, node) => total + node.tokens, 0);
      agent.session.total += 1000 - shadowedTokenCount;
      return {
        shadowedSeqs: agent.session.surface.nodes.slice(start, end + 1), shadowedRange: { start, end },
        shadowedTokenCount,
      };
    };
  }
  const method = legacy ? 'compactIfNeeded' : 'compactPressure';
  const original = engine[method];
  const config = engine.config;
  const agents = [];
  ctx.provide('agents', { list: () => agents });
  const sync = createCompactionSynchronizer(ctx, { getPresetCompactionById: () => byId });
  ctx.on('agent/pre-step', sync.withBudget, { prepend: true });
  const step = (maxTokens, model = 'other', agentPreset = id) => {
    if (options.contextWindow === undefined) activeWindow = windowFor(maxTokens);
    const previous = { config: { provider: 'demo', model: 'before', maxTokens } };
    const agent = { ctx, session: {
      seq: nodes.length, header: { agentPreset }, requestHeader: () => previous,
      total: options.total ?? 12000, surface: { nodes: nodes.map(n => n.seq) },
      eventAt: seq => events[seq], deriveEventMessage: event => event.data.message,
    } };
    agents.push(agent);
    return ctx.waterfall('agent/pre-step', {
      agent, signal: new AbortController().signal, modelSelection: { provider: 'demo', model },
    }, () => 'next');
  };
  return { step, warnings, compacted, warnedTargets: engine.warnedPressureConfigTargets, save(panel) {
    sync.captureActive();
    byId[id] = resolveCompactionConfig({}, {}, null, id, panel);
    return sync.syncAll();
  }, checkRestored() {
    assert.equal(engine.config, config);
    assert.equal(engine.config.retainTokens, retainTokens);
    assert.equal(engine[method], original);
    assert.equal(Object.hasOwn(engine, method), false);
  } };
}

// BUDGET / ENGINE：面板持久化与冻结引擎实际使用的来源要分开。
// 0.2 会吞掉校验失败并继续回合，必须断言确实选取了范围并进入压缩。
const id = PRESET_IDS[0];
const historyOptions = { total: 30000, tokens: [4000, 6000, 1000, 8000, 3000, 8000] };
{
  const running = fixture(id, historyOptions);
  assert.equal(await running.step(49152), 'next');
  const live = running.save({ retainTokens: 10000 });
  assert.equal(live.syncedAgents, 0);
  assert.equal(live.presets[id].retainTokens, 20000);
  assert.equal(live.presets[id].matchesSaved, false);
  assert.equal(await running.step(49152), 'next');
  assert.deepEqual(running.warnings, []);
  assert.deepEqual(running.compacted.map(r => r.retain), [8192, 8192]);
  running.checkRestored();

  const restarted = fixture(id, { ...historyOptions, panel: { retainTokens: 10000 } });
  await restarted.step(49152);
  assert.deepEqual(restarted.compacted.map(r => r.retain), [10000]);
  restarted.checkRestored();

  const manual = fixture(id, { ...historyOptions, panel: { retainTokens: 20000 } });
  await manual.step(40000);
  manual.save(null);
  if (legacy) {
    await manual.step(49152);
    assert.ok(manual.warnedTargets.has('demo/before'));
    assert.equal(manual.compacted.length, 1);
  } else {
    await assert.rejects(manual.step(49152), { code: 'MODEL_SWITCH_COMPACTION_FAILED' });
  }
  manual.checkRestored();
}
if (legacy) {
  console.log('compaction-budget: 0.2 compactIfNeeded 压力压缩、手动保留量与重载通过');
  process.exit(0);
}
// 0.4.0-rc.1+: 确认 128k 窗口 + 49152 maxTokens 不再塌陷至 20K 以下
if (v04Budget) {
  const f128 = fixture(PRESET_IDS[0], { contextWindow: 131072 });
  assert.equal(await f128.step(49152), 'next');
  assert.deepEqual(f128.warnings, []);
  f128.checkRestored();
}

for (const id of PRESET_IDS) {
  const f = fixture(id);
  // 分别对应压力线 20,001、20,000、16,384。省略输出上限时使用目标适配器默认值。
  const runs = [45535, 45536, 49152, undefined].map(n => f.step(n));
  assert.deepEqual(await Promise.all(runs), ['next', 'next', 'next', 'next']);
  assert.equal(await f.step(49152, 'before'), 'next');
  assert.deepEqual(f.warnings, []);
  f.checkRestored();
}

// 三轮完整问答分别占 10k、9k、11k。两档压力下均留出 1k 摘要空间。
const history = fixture(id, historyOptions);
assert.equal(await history.step(49152), 'next');
assert.equal(await history.step(40000), 'next');
assert.deepEqual(history.compacted, [
  { start: 0, end: 3, retain: 8192 },
  { start: 0, end: 1, retain: 20000 },
]);
history.checkRestored();

// 0.4 不允许把尚无任何回复的用户输入当作已回答的历史。
if (Basic.Config?.dict?.retainTail) {
  const pending = fixture(id, { total: 30000, tokens: [19000, 11000], unanswered: true });
  await assert.rejects(pending.step(49152), /no safe compaction range/);
  assert.deepEqual(pending.compacted, []);
  pending.checkRestored();
}

// 重挂载时日志可能仍指向 Flash。当前挂载的外部预设以及用户注册的同名预设都应走宿主原路径。
for (const registry of [
  { composedPreset: () => 'standard' },
  { composedPreset: () => 'flash-lean-ptc-v3', definitions: new Map([['flash-lean-ptc-v3', {}]]) },
]) {
  const outside = fixture(id, { registry });
  await assert.rejects(outside.step(49152), { code: 'MODEL_SWITCH_COMPACTION_FAILED' });
  outside.checkRestored();
}

for (const options of [
  { env: { DSH_FLASH_PRESETS_COMPACTION_RETAIN: '20000' } },
  { panel: { retainTokens: 20000 } },
  { profile: { retainTokens: 20000 } },
  { basic: { retainTokens: 20000 } },
  { engine: { modelPolicies: [{ provider: 'demo', model: 'other', retainTokens: 20000 }] } },
]) {
  const f = fixture(id, options);
  await assert.rejects(f.step(49152), { code: 'MODEL_SWITCH_COMPACTION_FAILED', message: /retainTokens.*0[–-]16383/ });
  assert.equal(await f.step(45535), 'next');
  f.checkRestored();
}
const manual = fixture(id, { profile: { retainTokens: 24000 } });
assert.equal(await manual.step(49152, 'before'), 'next');
assert.equal(await manual.step(49152, 'before'), 'next');
assert.equal(manual.warnings.length, 1);
assert.match(manual.warnings[0], /retainTokens.*0[–-]16383/);
manual.checkRestored();

const shared = fixture(id);
await Promise.all([
  shared.step(49152).then(result => assert.equal(result, 'next')),
  assert.rejects(shared.step(49152, 'other', 'standard'), { code: 'MODEL_SWITCH_COMPACTION_FAILED' }),
]);
await assert.rejects(shared.step(65536), /leaving no pressure budget/);
shared.checkRestored();

// 仍由宿主判定历史能否真正压缩。不可压缩的超限历史不能靠修改阈值强行放行。
const full = fixture(id, { total: 18000 });
await assert.rejects(full.step(49152), /no safe compaction range/);
full.checkRestored();

// P2-6: withBudget 对空 payload / 缺失 agent 安全透传 next()
{
  const sync = createCompactionSynchronizer({ get: () => undefined }, { getPresetCompactionById: () => ({}) });
  assert.equal(await sync.withBudget(null, () => 'safe-null'), 'safe-null');
  assert.equal(await sync.withBudget({}, () => 'safe-empty'), 'safe-empty');
}

// P3-6: 多跳 Cordis Proxy 解包（4 跳）+ 同 Agent 重入刷新 entry.resolved
{
  const CORDIS_ORIGINAL = Symbol.for('cordis.original');
  const wrapHops = (target, hops) => {
    let cur = target;
    for (let i = 0; i < hops; i++) {
      const inner = cur;
      cur = new Proxy(inner, {
        get(t, prop, recv) {
          if (prop === CORDIS_ORIGINAL) return inner;
          return Reflect.get(t, prop, recv);
        },
      });
    }
    return cur;
  };
  const ctx = new Context();
  ctx.provide('sessionProjections', { register: () => ({}) });
  ctx.provide('llm', { resolveModelInfo: async () => ({ context: { contextWindow: windowFor(49152) }, defaultMaxTokens: 49152 }) });
  ctx.provide('tokenMeter', { measure: session => ({ totalTokens: session.total, nodes: [] }) });
  const defaults = runInNewContext(compactionExpression(id), { ctx: { fiber: { runtime: Basic } }, process: { env: {} } });
  const byId = { [id]: resolveCompactionConfig(undefined, {}, null, id, null) };
  const engine = new Basic(ctx, { ...defaults, auto: true, thresholdRatio: byId[id].thresholdRatio, retainTokens: byId[id].retainTokens });
  const wrappedEngine = wrapHops(engine, 4);
  const original = engine.compactPressure;
  ctx.provide('agentPresets', {
    composedPreset: () => id,
    serviceFor: (_agent, svc) => (svc === 'compaction' ? wrappedEngine : undefined),
  });
  const sync = createCompactionSynchronizer(ctx, { getPresetCompactionById: () => byId });
  ctx.on('agent/pre-step', sync.withBudget, { prepend: true });
  const makeAgent = () => ({
    ctx,
    session: {
      seq: 0,
      header: { agentPreset: id },
      requestHeader: () => ({ config: { provider: 'demo', model: 'before', maxTokens: 49152 } }),
      total: 12000,
      surface: { nodes: [] },
      eventAt: () => undefined,
      deriveEventMessage: () => undefined,
    },
  });
  // 4 跳 Proxy 解包后，默认 retainTokens 在模型切换触发预算回退并还原原方法
  const a1 = makeAgent();
  const res1 = await ctx.waterfall('agent/pre-step', {
    agent: a1, signal: new AbortController().signal, modelSelection: { provider: 'demo', model: 'other' },
  }, () => 'next');
  assert.equal(res1, 'next');
  assert.equal(engine.compactPressure, original);
  assert.equal(Object.hasOwn(engine, 'compactPressure'), false);

  // 同 Agent 重入：外层持手动配置，内层刷新为默认配置后触发预算自适应成功
  const { withPressureBudget } = await import('../../../lib/compaction-budget.js?api=3');
  const a2 = makeAgent();
  const manualResolved = { ...byId[id], sources: { ...byId[id].sources, retainTokens: 'profile' } };
  const defaultResolved = { ...byId[id], sources: { ...byId[id].sources, retainTokens: 'default' } };
  const innerOutcome = await withPressureBudget(wrappedEngine, a2, manualResolved, async () => {
    return await withPressureBudget(wrappedEngine, a2, defaultResolved, async () => {
      return await engine.compactPressure(a2, { config: { provider: 'demo', model: 'other', maxTokens: 49152 } }, new AbortController().signal);
    });
  });
  assert.notEqual(innerOutcome, undefined);
  assert.equal(engine.compactPressure, original);
  assert.equal(Object.hasOwn(engine, 'compactPressure'), false);

  // P2-5: 冻结的 TargetPressureConfigError 保留原异常类型，绝不因 error.message += 抛出 TypeError
  class TargetPressureConfigError extends Error {
    constructor(message, targetKey) {
      super(message);
      this.targetKey = targetKey;
    }
  }
  const frozenErr = Object.freeze(new TargetPressureConfigError(
    'BasicCompactionConfig: demo/other retainTokens (24000) must be less than threshold tokens 16384',
    'demo/other',
  ));
  class BasicCompactionEngine {
    constructor() {
      this.config = Object.freeze({ auto: true, retainTokens: 24000, modelPolicies: [] });
    }
    async compactPressure() {
      throw frozenErr;
    }
  }
  const frozenEngine = new BasicCompactionEngine();
  let caught = null;
  try {
    await withPressureBudget(frozenEngine, a2, manualResolved, async () => {
      await frozenEngine.compactPressure(a2, { config: { provider: 'demo', model: 'other', maxTokens: 49152 } }, new AbortController().signal);
    });
  } catch (e) {
    caught = e;
  }
  assert.equal(caught, frozenErr, '冻结的 TargetPressureConfigError 必须原样透传而非抛出 TypeError');
  assert.equal(caught instanceof TargetPressureConfigError, true);
  assert.equal(Object.hasOwn(frozenEngine, 'compactPressure'), false);
}

console.log('compaction-budget: 真实 pre-step 预算边界、并发、手动来源、多跳解包、重入刷新与冻结异常路径通过');
