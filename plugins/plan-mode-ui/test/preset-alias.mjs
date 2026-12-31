// preset-alias 回归测试：别名层的行为契约（含分目标 target + 旧宿主 fallback 自动回落）。
//
// 这里用假 registry，不依赖 DSH 运行时：CI 与本地都能跑。
//   - 效率轨历史 id（v3 / -lite / v1 / v2 / flash-lean / flash-lean-ptc）解析到 canonical（v3.5）；
//   - 均衡轨历史/退役 id（v3.7 / v3-balance / v3-6）定向解析到 v3.5 balance，且在目标缺失/invalid/broken 时自动回落 v3.5；
//   - resolve(id) / resolve() / mount(ctx)（默认 id 本身是历史/退役 id）都要能出来 —— T1-2；
//   - mount/select 只有在 id **真的没定义**时才替换（T2-2：不许劫持用户自己建的同名预设）；
//   - 完全陌生的 id 必须照原样抛 not-found；
//   - 上游同步函数必须仍然同步返回（返回 Promise 会把调用方全打坏）；
//   - rulesDiffer 的别名首次命中要打印 info 提示（T0-2：规则变化必须可见），且措辞不能给走不通的办法（A7）。
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { aliasCandidates, loadAliasMap, installPresetAliases } from '../lib/preset-alias.js';

const map = loadAliasMap();
assert.ok(map !== null, 'legacy-preset-map.json 必须能被读到');
assert.equal(map.canonical, 'flash-lean-ptc-v3-5');
for (const id of ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v1', 'flash-lean-ptc-v2', 'flash-lean-ptc', 'flash-lean']) {
  assert.ok(Object.prototype.hasOwnProperty.call(map.aliases, id), '别名表必须含 ' + id);
  assert.equal(map.aliases[id].target, 'flash-lean-ptc-v3-5');
}
for (const id of ['flash-lean-ptc-v3-7', 'flash-lean-ptc-v3-balance', 'flash-lean-ptc-v3-6']) {
  assert.ok(Object.prototype.hasOwnProperty.call(map.aliases, id), '别名表必须含 ' + id);
  assert.equal(map.aliases[id].target, 'flash-lean-ptc-v3-5-balance');
  assert.equal(map.aliases[id].fallback, 'flash-lean-ptc-v3-5');
}
assert.equal(map.aliases['flash-lean-ptc-v3-7'].rulesDiffer, true);
assert.equal(map.aliases['flash-lean-ptc-v3-balance'].rulesDiffer, true);
assert.equal(map.aliases['flash-lean-ptc-v3-6'].rulesDiffer, true);
assert.equal(map.aliases['flash-lean-ptc-v3'].rulesDiffer, true);
assert.equal(map.aliases['flash-lean-ptc-v3-lite'].rulesDiffer, true);
assert.equal(map.aliases['flash-lean-ptc-v1'].rulesDiffer, true);
assert.equal(map.aliases['flash-lean-ptc-v2'].rulesDiffer, true);

const notFound = (id) => Object.assign(new Error('Unknown agent preset: ' + id), { code: 'agent-preset/not-found' });
const invalid = (id, reason = 'missing ptc') => Object.assign(new Error(reason), { code: 'agent-preset/invalid', agentPreset: id });

function makeService({ defs = ['flash-lean-ptc-v3-5', 'flash-lean-ptc-v3-5-balance'], brokenIds = new Set(), defaultId = 'flash-lean-ptc-v3-lite' } = {}) {
  const definitions = new Map(defs.map((k) => [k, {}]));
  const mounted = [];
  const service = {
    defaultId,
    definitions,
    resolve(id) {
      const key = id === undefined ? this.defaultId : id;
      if (!definitions.has(key)) throw notFound(key);
      return brokenIds.has(key) ? { id: key, broken: 'missing ptc' } : { id: key };
    },
    retain(id) {
      const key = id === undefined ? this.defaultId : id;
      if (!definitions.has(key)) throw notFound(key);
      if (brokenIds.has(key)) throw invalid(key);
      return { id: key };
    },
    acquireScope(id) { return this.retain(id); },
    mount(ctx, id) {
      const key = id === undefined ? this.defaultId : id;
      mounted.push(key);
      return this.retain(key);
    },
    recompose(ctx, id) { return { id }; },
    select(agent, id) {
      mounted.push(id);
      return this.retain(id);
    },
    readDocument(id) {
      if (!definitions.has(id)) throw notFound(id);
      // 真实宿主可读取已声明但未激活的文档。
      return { id };
    },
  };
  return { service, mounted, definitions };
}

const notices = [];
// 重载时新旧模块可短暂共用同一服务。最后一个持有者卸载时才恢复原方法。
for (const newestFirst of [false, true]) {
  const registry = makeService().service;
  const orig = registry.resolve;
  const cleanups = [];
  const ctx = () => ({ effect: fn => cleanups.push(fn()) });
  const old = 'legacy-reload';
  const mapping = target => ({ aliases: { [old]: { target } } });
  const base = 'flash-lean-ptc-v3-5';
  const next = base + '-balance';
  installPresetAliases(ctx(), registry, mapping(base), { verbose: false });
  const reloaded = await import('../lib/preset-alias.js?reload');
  reloaded.installPresetAliases(ctx(), registry, mapping(next), { verbose: false });
  assert.equal(registry.resolve(old).id, next);
  assert.equal(cleanups.length, 2);
  const [first, last] = newestFirst ? cleanups.reverse() : cleanups;
  first();
  first();
  const active = newestFirst ? base : next;
  assert.equal(registry.resolve(old).id, active);
  assert.equal(registry.retain(old).id, active);
  assert.equal(registry.mount({}, old).id, active);
  last();
  assert.equal(registry.resolve, orig);
  assert.equal(registry[Symbol.for('dsh-flash-presets.preset-alias')], undefined);
}
// 已发布的旧版只有布尔标记。新版先挂载时，等旧版恢复方法再接管，先卸载则取消接管。
for (const cancelled of [false, true]) {
  const registry = makeService().service;
  const orig = registry.resolve;
  const mark = Symbol.for('dsh-flash-presets.preset-alias');
  const status = Symbol.for('dsh-flash-presets.alias-status');
  const legacy = registry.resolve = (...args) => orig.apply(registry, args);
  legacy[mark] = registry[mark] = true;
  registry[status] = { installed: true };
  const cleanups = [];
  const ctx = { effect: fn => cleanups.push(fn()) };
  installPresetAliases(ctx, registry, { aliases: { legacy: { target: map.canonical } } }, { verbose: false });
  assert.equal(registry.resolve, legacy);
  if (cancelled) cleanups.forEach(fn => fn());
  registry.resolve = orig;
  delete registry[mark];
  delete registry[status];
  await Promise.resolve();
  if (!cancelled) {
    assert.equal(registry.resolve('legacy').id, map.canonical);
    cleanups.forEach(fn => fn());
  }
  assert.equal(registry.resolve, orig);
  assert.equal(registry[mark], undefined);
}
const warnings = [];
const realWarn = console.warn;
const realInfo = console.info;
console.warn = (...a) => warnings.push(a.join(' '));
console.info = (...a) => notices.push(a.join(' '));

const { service, mounted, definitions } = makeService();
const status = installPresetAliases({ effect: () => {} }, service, map, { verbose: true });
assert.equal(status.installed, true);
assert.deepEqual(status.missing, [], '必需入口 resolve/retain 都必须在');
assert.ok(status.methods.includes('readDocument'), 'readDocument 也必须被包装（GUI 查看预设走它）');

// #147 Weave 按会话投影找引擎。只投影已注册的目标，不修改日志，也不抢占同名预设。
{
  const legacy = 'flash-lean-ptc-v3-balance';
  const primary = 'flash-lean-ptc-v3-5-balance', fallback = 'flash-lean-ptc-v3-5';
  const registry = makeService().service;
  const session = Object.freeze({ header: Object.freeze({ agentPreset: legacy }) });
  const original = registry.presetForSession = function (s) {
    assert.equal(this, registry);
    return Object.hasOwn(s, 'selected') ? s.selected : s.header.agentPreset;
  };
  let dispose;
  const installed = installPresetAliases({ effect: fn => { dispose = fn(); } }, registry, map);
  assert.equal(registry.presetForSession(session), primary);
  assert.ok(installed.methods.includes('presetForSession'));
  for (const selected of ['flash-lean-ptc-v3', primary, 'unknown', null, undefined]) {
    assert.equal(registry.presetForSession({ ...session, selected }), selected === 'flash-lean-ptc-v3' ? fallback : selected);
  }
  registry.definitions.set(legacy, {});
  assert.equal(registry.presetForSession(session), legacy);
  registry.definitions.delete(legacy);
  registry.definitions.set(primary, { broken: 'failed to activate' });
  assert.equal(registry.presetForSession(session), fallback);
  registry.definitions.delete(primary);
  assert.equal(registry.presetForSession(session), fallback);
  registry.definitions.delete(fallback);
  assert.equal(registry.presetForSession(session), legacy);
  registry.definitions = undefined;
  assert.equal(registry.presetForSession(session), legacy);
  dispose();
  assert.equal(registry.presetForSession, original);
  assert.equal(session.header.agentPreset, legacy);
}

// ① 历史 id → canonical（同步返回，不是 Promise）
const r = service.resolve('flash-lean-ptc-v3-lite');
assert.equal(r.id, 'flash-lean-ptc-v3-5');
assert.equal(typeof r.then, 'undefined', '上游同步，包装后必须仍然同步');
assert.equal(service.resolve('flash-lean-ptc-v3').id, 'flash-lean-ptc-v3-5', '旧 v3 → v3.5');

// ② 无参调用：默认 id 本身是历史 id（T1-2）
assert.equal(service.resolve().id, 'flash-lean-ptc-v3-5');
assert.equal(notices.filter(s => s.includes('flash-lean-ptc-v3-lite')).length, 1, '首次兼容提示仅一条');
assert.equal(warnings.length, 0, '正常兼容提示不写入 stderr');

// ③ 现役 id 原样，均衡轨历史/退役 id（v3.7 / balance / v3.6）定向映射至 v3.5 balance
assert.equal(service.resolve('flash-lean-ptc-v3-5').id, 'flash-lean-ptc-v3-5');
assert.equal(service.resolve('flash-lean-ptc-v3-5-balance').id, 'flash-lean-ptc-v3-5-balance');
for (const retired of ['flash-lean-ptc-v3-7', 'flash-lean-ptc-v3-balance', 'flash-lean-ptc-v3-6']) {
  assert.equal(service.resolve(retired).id, 'flash-lean-ptc-v3-5-balance', retired + ' resolve → v3.5 balance');
  assert.equal(service.retain(retired).id, 'flash-lean-ptc-v3-5-balance', retired + ' retain → v3.5 balance');
  assert.equal(service.acquireScope(retired).id, 'flash-lean-ptc-v3-5-balance', retired + ' acquireScope → v3.5 balance');
  assert.equal(service.readDocument(retired).id, 'flash-lean-ptc-v3-5-balance', retired + ' readDocument → v3.5 balance');
  service.mount({}, retired);
  assert.equal(mounted.at(-1), 'flash-lean-ptc-v3-5-balance', retired + ' mount → v3.5 balance');
  assert.equal(service.recompose({}, retired).id, 'flash-lean-ptc-v3-5-balance', retired + ' recompose → v3.5 balance');
  service.select({}, retired);
  assert.equal(mounted.at(-1), 'flash-lean-ptc-v3-5-balance', retired + ' select → v3.5 balance');
}

// ③b 默认预设曾设为 flash-lean-ptc-v3-balance 时，无参 resolve / mount 均自动落到 v3.5 balance
{
  const defBal = makeService({ defaultId: 'flash-lean-ptc-v3-balance' });
  installPresetAliases({ effect: () => {} }, defBal.service, map, { verbose: false });
  assert.equal(defBal.service.resolve().id, 'flash-lean-ptc-v3-5-balance', 'defaultId=balance 时无参 resolve → v3.5 balance');
  defBal.service.mount({}, undefined);
  assert.equal(defBal.mounted.at(-1), 'flash-lean-ptc-v3-5-balance', 'defaultId=balance 时 mount(ctx, undefined) → v3.5 balance');
}

// ③c 异常目标场景：v3.5 balance 缺失或 broken/invalid 时，v3.7/balance/v3.6 自动回落至 v3.5
{
  const brokenHost = makeService({ defs: ['flash-lean-ptc-v3-5', 'flash-lean-ptc-v3-5-balance'], brokenIds: new Set(['flash-lean-ptc-v3-5-balance']) });
  const stBroken = installPresetAliases({ effect: () => {} }, brokenHost.service, map, { verbose: false });
  assert.equal(brokenHost.service.resolve('flash-lean-ptc-v3-balance').id, 'flash-lean-ptc-v3-5', 'v3.5 balance broken 时 resolve(balance) 自动回落 v3.5');
  assert.equal(brokenHost.service.resolve('flash-lean-ptc-v3-7').id, 'flash-lean-ptc-v3-5', 'v3.5 balance broken 时 resolve(v3.7) 自动回落 v3.5');
  assert.equal(brokenHost.service.retain('flash-lean-ptc-v3-balance').id, 'flash-lean-ptc-v3-5', 'v3.5 balance invalid 时 retain(balance) 自动回落 v3.5');
  brokenHost.service.mount({}, 'flash-lean-ptc-v3-balance');
  assert.equal(brokenHost.mounted.at(-1), 'flash-lean-ptc-v3-5', 'v3.5 balance invalid 时 mount(balance) 自动回落 v3.5');
  assert.equal(brokenHost.service.readDocument('flash-lean-ptc-v3-balance').id, map.canonical);
  assert.equal(brokenHost.service.readDocument('flash-lean-ptc-v3-5-balance').id, 'flash-lean-ptc-v3-5-balance');
  // 异步 Promise 形态同样自动回落
  const asyncBroken = makeService({ defs: ['flash-lean-ptc-v3-5', 'flash-lean-ptc-v3-5-balance'], brokenIds: new Set(['flash-lean-ptc-v3-5-balance']) });
  const syncResolve = asyncBroken.service.resolve.bind(asyncBroken.service);
  const syncRetain = asyncBroken.service.retain.bind(asyncBroken.service);
  const read = asyncBroken.service.readDocument.bind(asyncBroken.service);
  asyncBroken.service.readDocument = async (id) => read(id);
  asyncBroken.service.resolve = async (id) => syncResolve(id);
  asyncBroken.service.retain = async (id) => syncRetain(id);
  asyncBroken.service.mount = async (ctx, id) => { asyncBroken.mounted.push(id); return syncRetain(id); };
  installPresetAliases({ effect: () => {} }, asyncBroken.service, map, { verbose: false });
  assert.equal((await asyncBroken.service.resolve('flash-lean-ptc-v3-balance')).id, 'flash-lean-ptc-v3-5', '异步 resolve(balance) 遇 broken 回落 v3.5');
  assert.equal((await asyncBroken.service.retain('flash-lean-ptc-v3-balance')).id, 'flash-lean-ptc-v3-5', '异步 retain(balance) 遇 invalid 回落 v3.5');
  assert.equal((await asyncBroken.service.mount({}, 'flash-lean-ptc-v3-balance')).id, 'flash-lean-ptc-v3-5', '异步 mount(balance) 遇 invalid 回落 v3.5');
  assert.equal((await asyncBroken.service.readDocument('flash-lean-ptc-v3-balance')).id, map.canonical);
  // v3.5 balance 完全缺失时同样回落 v3.5
  const missingBal = makeService({ defs: ['flash-lean-ptc-v3-5'] });
  installPresetAliases({ effect: () => {} }, missingBal.service, map, { verbose: false });
  assert.equal(missingBal.service.resolve('flash-lean-ptc-v3-balance').id, 'flash-lean-ptc-v3-5', 'v3.5 balance 缺失时 resolve(balance) 自动回落 v3.5');
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(stBroken.selfCheck, 'ok', 'v3.5 balance broken 但 fallback v3.5 可用时自检仍为 ok');
}

// ④ 用户自己定义的同名预设（含自定义 balance）不许被劫持（T2-2）
definitions.set('flash-lean-ptc-v2', {});
definitions.set('flash-lean-ptc-v3-balance', {});
service.mount({}, 'flash-lean-ptc-v2');
assert.equal(mounted.at(-1), 'flash-lean-ptc-v2');
service.mount({}, 'flash-lean-ptc-v3-balance');
assert.equal(mounted.at(-1), 'flash-lean-ptc-v3-balance', '用户自建同名 balance 时绝不劫持');
definitions.delete('flash-lean-ptc-v3-balance');

// ⑤ 没定义的历史 id：mount 才换成 canonical
service.mount({}, 'flash-lean');
assert.equal(mounted.at(-1), 'flash-lean-ptc-v3-5');

// ⑥ 读取类
assert.equal(service.readDocument('flash-lean-ptc-v3-lite').id, 'flash-lean-ptc-v3-5');

// ⑦ 陌生 id 照常抛错
assert.throws(() => service.resolve('totally-unknown'), (e) => e.code === 'agent-preset/not-found');

// ⑦b 上游 readDocument 的真实形态是「返回被拒绝的 Promise」（Promise.reject，不是同步 throw）：
{
  const p = makeService();
  p.service.readDocument = (id) => (p.definitions.has(id) ? Promise.resolve({ id })
    : Promise.reject(notFound(id)));
  installPresetAliases({ effect: () => {} }, p.service, map, { verbose: false });
  const doc = await p.service.readDocument('flash-lean-ptc-v3-lite');
  assert.equal(doc.id, 'flash-lean-ptc-v3-5', 'Promise.reject 形态也要能被别名层救回');
  const docBal = await p.service.readDocument('flash-lean-ptc-v3-balance');
  assert.equal(docBal.id, 'flash-lean-ptc-v3-5-balance', 'Promise.reject 形态 balance → v3.5 balance');
  await assert.rejects(() => p.service.readDocument('totally-unknown'), (e) => e.code === 'agent-preset/not-found');
}

// ⑧ 规则变化使用 info，真实挂载故障仍使用 warn
const ruleWarnings = notices.filter((w) => w.includes('规则与'));
assert.ok(ruleWarnings.length >= 2, 'rulesDiffer 的别名必须打印过提示');
assert.equal(warnings.length, 0);
installPresetAliases(null, {}, map);
assert.ok(warnings.some(s => s.includes('缺少必需入口')), '缺少实际入口仍应警告');
// ⑨ 警告措辞不给走不通的「加回那一行」，且动态标明对应版本（v0.2.6 / v0.2.1 / v0.4.2 / v0.4.3）
for (const w of ruleWarnings) {
  assert.ok(!/加回/.test(w), 'rulesDiffer 警告不该再让人「加回那一行」：' + w.slice(0, 80));
  assert.ok(/v0\.(2\.8|2\.6|2\.5|2\.1|1\.0|4\.2|4\.3)|0\.5\.0-rc/.test(w), 'rulesDiffer 警告要标明可回退的历史版本：' + w.slice(0, 80));
}

await new Promise((resolve) => setTimeout(resolve, 30));
assert.equal(status.selfCheck, 'ok', '多目标自检必须为 ok（T2-1）');

// ⑩ Audit 8：Cordis Proxy 解包安装与 dispose 完整恢复原方法并清除 STATUS
{
  const p = makeService();
  const origResolve = p.service.resolve;
  const cordisOriginal = Symbol.for('cordis.original');
  const proxySvc = new Proxy(p.service, {
    get(t, k, r) {
      if (k === cordisOriginal) return t;
      return Reflect.get(t, k, r);
    },
  });
  let cleanup = null;
  const st = installPresetAliases({ effect: (fn) => { cleanup = fn(); } }, proxySvc, map, { verbose: false });
  assert.equal(p.service.resolve('flash-lean-ptc-v3-lite').id, 'flash-lean-ptc-v3-5');
  assert.equal(p.service.resolve('flash-lean-ptc-v3-balance').id, 'flash-lean-ptc-v3-5-balance');
  assert.ok(typeof cleanup === 'function', 'installPresetAliases 必须返回 effect 清理函数');
  cleanup();
  assert.equal(p.service.resolve, origResolve, 'dispose 后真实服务上的 resolve 必须恢复原方法');
  assert.throws(() => p.service.resolve('flash-lean-ptc-v3-lite'), (e) => e.code === 'agent-preset/not-found');
  assert.throws(() => p.service.resolve('flash-lean-ptc-v3-balance'), (e) => e.code === 'agent-preset/not-found');
  assert.equal(st.aliases, Object.keys(map.aliases).length);
  assert.equal(p.service[Symbol.for('dsh-flash-presets.alias-status')], undefined, 'dispose 后清除 STATUS 标记');
}

// ⑪ P3-11：loader.await() 异步加载用户同名自定义历史预设时，自检推迟构建 probes，不得误报 mismatch 警告
{
  const asyncSvc = makeService({ defs: ['flash-lean-ptc-v3-5', 'flash-lean-ptc-v3-5-balance'] });
  let finishLoader;
  const loaderReady = new Promise((resolve) => { finishLoader = resolve; });
  const warnBefore = warnings.length;
  const fakeCtx = {
    get: (name) => (name === 'loader' ? { await: () => loaderReady } : undefined),
    effect: () => {},
  };
  const stAsync = installPresetAliases(fakeCtx, asyncSvc.service, map, { verbose: false });
  assert.equal(stAsync.selfCheck, 'pending', 'P3-11: loader 未就绪前自检保持 pending');
  // 模拟 loader 在异步初始化阶段才把用户自定义同名旧预设写入 definitions
  asyncSvc.definitions.set('flash-lean-ptc-v3-lite', {});
  asyncSvc.definitions.set('flash-lean-ptc-v3-balance', {});
  asyncSvc.definitions.set('flash-lean-ptc-v3', {});
  finishLoader();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(stAsync.selfCheck, 'ok', 'P3-11: loader 完成后跳过异步注册的自定义同名预设并自检 ok');
  assert.equal(warnings.length, warnBefore, 'P3-11: 不得发出伪 mismatch 告警: ' + JSON.stringify(warnings.slice(warnBefore)));

  // 全部别名均在 loader.await() 期间被用户自定义时同样 ok 且无告警
  const allCustomSvc = makeService({ defs: ['flash-lean-ptc-v3-5', 'flash-lean-ptc-v3-5-balance'] });
  let finishAll;
  const allReady = new Promise((resolve) => { finishAll = resolve; });
  const stAll = installPresetAliases(
    { get: (n) => (n === 'loader' ? { await: () => allReady } : undefined), effect: () => {} },
    allCustomSvc.service,
    map,
    { verbose: false },
  );
  for (const k of Object.keys(map.aliases)) allCustomSvc.definitions.set(k, {});
  finishAll();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(stAll.selfCheck, 'ok', 'P3-11: 所有别名均在 loader 期间被自定义时自检仍为 ok');
  assert.equal(warnings.length, warnBefore, 'P3-11: 全量自定义场景亦无伪告警');
}

// INSTALL-08：定义存在且没有 broken，实际调用才失败。投影须跟随成功候选，且不会固化临时回退。
for (const asyncMode of [false, true]) {
  const id = 'flash-lean-ptc-v3-7';
  const primary = map.aliases[id].target;
  const registry = makeService().service;
  const session = Object.freeze({ preset: id });
  let failing = true;
  const wrap = fn => asyncMode ? async (...args) => fn(...args) : fn;
  const invoke = target => {
    if (!registry.definitions.has(target)) throw notFound(target);
    if (target === primary && failing) throw invalid(target);
    return { id: target };
  };
  registry.resolve = registry.retain = wrap(invoke);
  registry.readDocument = wrap(target => {
    if (!registry.definitions.has(target)) throw notFound(target);
    return { id: target };
  });
  registry.mount = wrap((ctx, target) => invoke(target));
  registry.presetForSession = wrap(s => s.preset);
  let release;
  installPresetAliases({ effect: fn => { release = fn(); } }, registry, map, { verbose: false });
  for (const method of ['resolve', 'retain', 'readDocument']) {
    assert.equal((await registry[method](id)).id, map.canonical, method);
  }
  const mounted = registry.mount({}, id);
  assert.equal(typeof mounted?.then === 'function', asyncMode);
  assert.equal((await mounted).id, map.canonical);
  assert.equal(await registry.presetForSession(session), map.canonical);
  assert.equal(await registry.presetForSession({ ...session }), map.canonical);
  failing = false;
  assert.equal((await registry.resolve(id)).id, primary);
  assert.equal(await registry.presetForSession(session), primary);
  failing = true;
  await registry.mount({ session }, id);
  assert.equal(await registry.presetForSession(session), map.canonical);
  assert.equal(await registry.presetForSession({ ...session }), primary, '另一会话不继承当前会话的临时回退');
  failing = false;
  await registry.mount({ session }, id);
  assert.equal(await registry.presetForSession(session), primary);
  failing = true;
  await registry.mount({ session }, id);
  registry.definitions.set(primary, {});
  assert.equal(await registry.presetForSession(session), primary);
  const record = registry.definitions.get(primary);
  record.broken = 'unavailable';
  await registry.mount({ session }, id);
  assert.equal(await registry.presetForSession(session), map.canonical);
  delete record.broken;
  assert.equal(await registry.presetForSession(session), primary, '同一条定义原地修复也应使旧回退失效');
  const cleanups = [];
  const context = { session, effect: fn => cleanups.push(fn()) };
  await registry.mount(context, id);
  await registry.mount(context, id);
  cleanups[0]();
  assert.equal(await registry.presetForSession(session), map.canonical, '旧挂载释放时保留较新的绑定');
  cleanups[1]();
  assert.equal(await registry.presetForSession(session), primary, 'Agent 释放后重开会话不继承临时回退');
  release();
  assert.equal(await registry.presetForSession(session), id);
  installPresetAliases({ effect: fn => { release = fn(); } }, registry, map, { verbose: false });
  assert.equal(await registry.presetForSession(session), primary);
  release();
}

// 同一会话先发的挂载迟到完成时，沿用最近一次重挂的选择。
{
  const id = 'flash-lean-ptc-v3-7';
  const primary = map.aliases[id].target;
  const registry = makeService().service;
  const session = { preset: id };
  let unblock;
  const pending = new Promise(resolve => { unblock = resolve; });
  registry.mount = async (ctx, target) => {
    if (ctx.slow && target === primary) { await pending; throw invalid(target); }
    return { id: target };
  };
  registry.presetForSession = s => s.preset;
  let release;
  installPresetAliases({ effect: fn => { release = fn(); } }, registry, map, { verbose: false });
  const old = registry.mount({ session, slow: true }, id);
  assert.equal((await registry.mount({ session }, id)).id, primary);
  unblock();
  assert.equal((await old).id, map.canonical);
  assert.equal(registry.presetForSession(session), primary);
  release();
}

// INSTALL-14：主链优先于同时指向同一中间节点的 fallback，现役定义及用户定义优先。
{
  const dir = mkdtempSync(join(tmpdir(), 'alias-graph-'));
  try {
    const extraFile = join(dir, 'aliases.json');
    const primary = map.aliases['flash-lean-ptc-v3-7'].target;
    writeFileSync(extraFile, JSON.stringify({
      [primary]: { target: map.canonical },
      old: { target: 'left', fallback: 'shared' },
      left: { target: 'shared', fallback: map.canonical },
      shared: { target: primary },
      loop: { target: 'loop2' }, loop2: { target: 'loop', fallback: 'shared' },
    }));
    const local = loadAliasMap(undefined, { extraFile });
    assert.deepEqual(aliasCandidates(local, 'flash-lean-ptc-v3-7'), [primary, map.canonical]);
    assert.deepEqual(aliasCandidates(local, 'old'), [primary, map.canonical]);
    assert.deepEqual(aliasCandidates(local, 'loop'), [primary]);
    const registry = makeService().service;
    registry.presetForSession = s => s.preset;
    registry.definitions.set('shared', {});
    let release;
    installPresetAliases({ effect: fn => { release = fn(); } }, registry, local, { verbose: false });
    assert.equal(registry.resolve('old').id, 'shared');
    assert.equal(registry.mount({}, 'old').id, 'shared');
    assert.equal(registry.presetForSession({ preset: 'old' }), 'shared');
    registry.definitions.delete('shared');
    assert.equal(registry.presetForSession({ preset: 'old' }), primary);
    assert.equal(registry.resolve('old').id, primary);
    release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

console.warn = realWarn;
console.info = realInfo;
console.log('preset-alias: 全套断言通过（含双轨 v3.5 / v3.5 balance 映射、broken/invalid 自动回落与 Cordis Proxy 清理）');
