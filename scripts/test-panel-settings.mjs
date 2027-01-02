// Offline settings and report regressions. Fetch is an in-process request to the settings handler.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import vm from 'node:vm';
import { compactionExpression } from '../lib/compaction-config.js';
import { inspectSession } from '../lib/insights.js';
import { PRESET_IDS } from '../lib/preset-catalog.js';
import { collectRowOverrides, effectiveConfig } from '../lib/row-overrides.js';
import { createSettingsHandler, SETTINGS_API_PATH } from '../lib/settings-route.js';
import { createSettingsStore } from '../lib/settings-store.js';

const [A, B] = PRESET_IDS;
const presets = {
  [A]: { auto: true, thresholdRatio: 0.4, retainTokens: 20000 },
  [B]: { auto: false, thresholdRatio: 0.72, retainTokens: 9000 },
};
const features = { sample: [12, { note: 'a\uFEFFb' }] };
const original = JSON.stringify({ schemaVersion: 1, context: { presets }, features });
const patch = (id, fields) => ({ context: { presets: { [id]: fields } } });
const response = (status, body) => ({ status, ok: status === 200, json: async () => body });

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { DSH_HOME: home }, store = createSettingsStore({ env });
  const file = store.filePath(), calls = [];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const write = raw => fs.writeFileSync(file, raw);
  write('\uFEFF' + original);
  const handle = createSettingsHandler({ store, env, onSettingsChanged: (_, opts) => { calls.push(opts.sync); } });
  const request = body => new Promise(resolve => {
    const req = Object.assign(new EventEmitter(), {
      url: SETTINGS_API_PATH, method: body ? 'POST' : 'GET',
      headers: { host: 'localhost', 'x-plan-mode-client': '1', 'content-type': 'application/json' },
    });
    let status;
    handle(req, {
      writeHead: code => { status = code; },
      end: text => resolve(response(status, JSON.parse(text))),
    }, {}, { principal: { kind: 'owner' } });
    if (body) req.emit('data', JSON.stringify(body));
    req.emit('end');
  });
  return { file, env, store, request, write, calls, disk: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

test('FR02 / FR01 — BOM loads in both presets and the locked merge preserves other settings', async t => {
  const f = fixture(t);
  for (const id of [A, B]) {
    const expr = compactionExpression(id);
    const yaml = fs.readFileSync(new URL('../presets/' + id + '.patch.yml', import.meta.url), 'utf8');
    assert.ok(yaml.includes('config: !!js ' + expr));
    const policy = vm.runInNewContext(expr, { ctx: {}, process: { env: f.env, getBuiltinModule: process.getBuiltinModule } });
    assert.deepEqual({ ...policy }, presets[id]);
  }
  assert.deepEqual(createSettingsStore({ env: f.env }).presetRow(B), presets[B]);
  assert.equal((await f.request()).status, 200);
  assert.equal((await f.request(patch(A, { retainTokens: 12345 }))).status, 200);
  assert.deepEqual(f.calls, [false, true]);
  assert.deepEqual(f.disk().context.presets[B], presets[B]);
  assert.deepEqual(f.disk().features, features);
  assert.equal(f.disk().context.presets[A].retainTokens, 12345);

  for (const raw of ['\uFEFF' + original, original.slice(0, -1), '[]', '{"context":{"presets":[]}}',
    original.replace('"schemaVersion":1', '"schemaVersion":2'), original.replace('"auto":false', '"auto":"false"')]) {
    const bytes = Buffer.from('\uFEFF' + raw);
    f.write(bytes);
    for (const body of [undefined, patch(A, { auto: false })]) {
      const r = await f.request(body);
      assert.equal(r.status, 503);
      assert.equal((await r.json()).code, 'SETTINGS_UNAVAILABLE');
      assert.deepEqual(fs.readFileSync(f.file), bytes);
      assert.deepEqual(f.calls, [false, true]);
    }
    assert.throws(() => f.store.save());
    assert.deepEqual(fs.readFileSync(f.file), bytes);
  }
  f.write('\uFEFF' + original);
  assert.equal((await f.request(patch(A, { auto: false }))).status, 200);
  assert.deepEqual(f.disk().features, features);
});

test('FR07 — conditional legacy rows skip both config and disabled on a name mismatch', () => {
  for (const [id, name, key] of [
    ['plan-mode-ui', 'dsh-flash-presets', 'planMode'],
    ['delivery-gate', 'dsh-flash-presets/delivery-gate', 'deliveryGate'],
    ['flash-presets-alias', 'dsh-flash-presets/alias', 'alias'],
    ['flash-presets-core', 'dsh-flash-presets/core', 'toolConcurrency'],
    ['flash-sh', 'dsh-flash-sh', 'flashSh'],
  ]) {
    const mismatch = { id, name: 'different-plugin', disabled: true, config: null };
    assert.deepEqual(collectRowOverrides([mismatch]).found, []);
    const config = key === 'toolConcurrency' ? { toolConcurrency: { enabled: true } } : { enabled: true };
    const result = collectRowOverrides([{ id, name, config }, mismatch]);
    assert.deepEqual(result.legacy[key], { enabled: true });
    for (const condition of [{}, { name }]) {
      const old = { id, ...condition, disabled: true };
      const active = { [key]: { enabled: true } };
      const cfg = patches => effectiveConfig(active, collectRowOverrides(patches))[key];
      assert.equal(cfg([old, { ...mismatch, disabled: false }]).enabled, false);
      assert.equal(cfg([old, { id: 'flash-presets', config: active }]).enabled, true);
    }
  }
});

// Reuse the client factory in an isolated global. Only the settings and report hooks are needed.
function panel(t, fetch, tab = 'context') {
  let factory, lang = 'zh', index, state = [], effects;
  const window = { __ModuleLoader__: { load: m => { factory = m.factory; } }, setTimeout: () => 0, clearTimeout() {} };
  vm.runInNewContext(fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), { window, fetch, AbortController });
  function useState(value) {
    const i = index++;
    if (!(i in state)) state[i] = typeof value === 'function' ? value() : value;
    return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
  }
  const client = factory(() => ({
    Fragment: Symbol('Fragment'), useState, useRef: value => useState({ current: value })[0],
    useEffect: fn => effects.push(fn),
    createElement: (type, props, ...children) => typeof type === 'function'
      ? type(props) : { type, props: props || {}, children: children.flat(Infinity) },
  }));
  client.__debug.settingsTab = tab;
  client.apply({ locale: { getLocale: () => ({ active: lang }) } });
  t.after(() => client.dispose());
  const render = (component = client.__PlanSettings, props = {}) => {
    index = 0;
    effects = [];
    return component(props);
  };
  return { client, render, locale: code => { lang = code; }, mount: () => effects.map(fn => fn()) };
}

function find(tree, match) {
  if (!tree?.children) return;
  if (match(tree.props)) return tree;
  for (const child of tree.children) {
    const hit = find(child, match);
    if (hit) return hit;
  }
}
const textOf = node => node?.children ? node.children.map(textOf).join('') : String(node ?? '');

for (const failAt of [0, 1, 4]) {
  const outcome = failAt ? 'failed POST #' + failAt : 'success';
  test('RT02 — delayed undo, two cards, repeated toggles, ' + outcome, async t => {
    const f = fixture(t), gate = Promise.withResolvers(), posts = [];
    const { client, render } = panel(t, async (url, opts) => {
      assert.equal(url, SETTINGS_API_PATH);
      if (opts.method !== 'POST') return f.request();
      const body = JSON.parse(opts.body);
      posts.push(body.context.presets);
      if (posts.length === 1) await gate.promise;
      if (posts.length === failAt) return response(503, { code: 'SETTINGS_UNAVAILABLE' });
      return f.request(body);
    });
    await client.__fetchBundleSettings();
    function card(id, predicate) {
      const group = find(render(), p => p['data-preset'] === id);
      return find(group, predicate).props;
    }
    for (const id of [A, B]) card(id, p => p.className === 'pmo-ctx-advbtn').onClick();
    const input = id => card(id, p => p.type === 'number');
    const edit = (id, value) => input(id).onBlur({ currentTarget: { value: String(value) } });
    const toggle = card(A, p => p.role === 'switch');
    edit(A, 30000);
    await tick();
    edit(B, 15000);
    toggle.onClick();
    assert.equal(card(A, p => p.role === 'switch')['aria-checked'], 'false');
    edit(A, 20000);
    edit(A, 20000);
    toggle.onClick();
    assert.equal(posts.length, 1);
    assert.equal(input(A).value, 20000);
    assert.equal(input(B).value, 15000);
    input(B).onChange({ currentTarget: { value: '165' } });
    gate.resolve();
    await tick();
    assert.deepEqual(posts, [{ [A]: { retainTokens: 30000 } }, { [B]: { retainTokens: 15000 } },
      { [A]: { auto: false } }, { [A]: { retainTokens: 20000 } }, { [A]: { auto: true } }]);
    assert.equal(input(B).value, '165', 'a late response cannot replace the next unfinished draft');
    assert.equal(f.disk().context.presets[B].retainTokens, 15000);
    if (failAt === 4) {
      assert.equal(client.__debug.bundleSaveState, 'error');
      assert.equal(input(A).value, 30000, 'last confirmed value after failed undo');
      edit(A, 20000);
      await tick();
    }
    assert.deepEqual(f.disk().context.presets[A], presets[A]);
    assert.equal(client.__debug.bundleSettings.context.presets[0].effective.retainTokens, 20000);
    assert.equal(client.__debug.bundleSaveState, 'saved');
    assert.equal(client.__debug.bundleSettingsError, '');
  });
}

test('RT02 — a reset followed by the previous value must reapply the override', async t => {
  const f = fixture(t), gate = Promise.withResolvers(), posts = [];
  const { client, render } = panel(t, async (_, opts) => {
    if (!opts.body) return f.request();
    const body = JSON.parse(opts.body);
    posts.push(body);
    if (posts.length === 1) await gate.promise;
    return f.request(body);
  });
  await client.__fetchBundleSettings();
  const card = () => find(render(), p => p['data-preset'] === B);
  find(card(), p => p.className === 'pmo-ctx-advbtn').props.onClick();
  const input = () => find(card(), p => p.type === 'number').props;
  const reset = client.__saveBundleSettings({ context: { resetAll: true } });
  await tick();
  assert.equal(input().value, 20000);
  input().onBlur({ currentTarget: { value: '9000' } });
  gate.resolve();
  await reset;
  await tick();
  assert.equal(posts.length, 2);
  assert.deepEqual(f.disk().context.presets, { [B]: { retainTokens: 9000 } });
  assert.equal(input().value, 9000);
});

test('RT04 — GET and POST errors relocalize on screen and clear after recovery', async t => {
  const f = fixture(t);
  const { client, render, locale } = panel(t, (_, opts) => f.request(opts.body && JSON.parse(opts.body)));
  await client.__fetchBundleSettings();
  f.write('{"context":');
  for (const send of [() => client.__fetchBundleSettings(), () => client.__saveBundleSettings(patch(A, { auto: false }))]) {
    await send();
    for (const [lang, expected] of [['zh', '设置暂时不可用'], ['ru', 'Настройки временно недоступны'], ['en', 'Settings temporarily unavailable']]) {
      locale(lang);
      assert.ok(textOf(render()).includes(expected));
    }
  }
  f.write(original);
  assert.ok((await client.__saveBundleSettings(patch(A, { auto: false }))).ok);
  assert.equal(client.__debug.bundleSettingsError, '');
  assert.equal(find(render(), p => p.role === 'alert'), undefined);
});

test('FR09 — plan storage failure rolls back and does not display a host authentication error', async t => {
  let failure;
  const { client, render, locale } = panel(t, async (url, opts) => {
    if (url === SETTINGS_API_PATH) return response(200, { ok: true, capabilities: { planMode: true } });
    if (opts.method === 'POST' && failure) return response(503, failure);
    return response(200, { ok: true, tier: failure ? 'off' : 'light' });
  }, 'plan');
  await client.__fetchBundleSettings();
  for (failure of [{ code: 'PLAN_SETTINGS_UNAVAILABLE', message: 'changed text' }, { message: 'plan settings unavailable' }]) {
    client.__commit({ tier: 'light' }, 'global');
    await tick();
    assert.equal(client.__debug.gTier, 'off');
    for (const [lang, expected] of [['zh', '计划设置存储暂时不可用'], ['en', 'Plan settings storage'], ['ru', 'Хранилище настроек плана']]) {
      locale(lang);
      assert.ok(textOf(render()).includes(expected));
    }
  }
  failure = { message: 'host authentication unavailable' };
  client.__commit({ tier: 'light' }, 'global');
  await tick();
  locale('zh');
  assert.match(textOf(render()), /宿主认证服务不可用/);
  failure = null;
  client.__commit({ tier: 'light' }, 'global');
  await tick();
  assert.equal(client.__debug.globalCommitError, '');
});

test('RT03 — paired dispatches count immediately, averages use only completed runs', async t => {
  const events = [];
  const add = (type, data) => events.push({ type, seq: events.length, data });
  const inspect = () => inspectSession({ seq: events.length, readEvents: (a, b) => events.slice(a, b) });
  const child = (rootCallId, subCallId, isError) => {
    const data = { name: 'read', rootCallId, subCallId };
    add('tool/ptc-dispatch-start', data);
    add('tool/ptc-dispatch', { ...data, isError });
  };
  const counts = report => [report.stats.ptcActions, report.stats.ptcFailures, report.stats.ptcRuns, report.ptcActionsPerRun];
  add('tool/call', { name: 'run_code', callId: 'a' });
  child('a', '1', true);
  assert.deepEqual(counts(await inspect()), [1, 1, 0, null]);
  add('tool/result', { message: { source: { callId: 'a' } } });
  add('tool/call', { name: 'cua_run_code', callId: 'b' });
  child('b', '2', false);
  add('tool/ptc-dispatch', { name: 'read', subCallId: '2', isError: true });
  const result = await inspect();
  assert.deepEqual(counts(result), [2, 1, 1, 1]);
  const body = { ...result, session: 's', ok: true, runtime: { plan: {}, tools: {} } };
  const { client, render, mount } = panel(t, async () => response(200, body));
  const page = () => textOf(render(client.__SessionReport, { sid: 's', page: 'efficiency' }));
  page();
  mount();
  await tick();
  assert.match(page(), /2 次 \/ 1\.0/);
  while (events.length < 20001) add('step/end', {});
  assert.deepEqual(counts(await inspect()), [2, 1, 0, null]);
  add('step/end', {});
  assert.deepEqual(counts(await inspect()), [1, 0, 0, null]);
});

test('RT01 — a truncated plan and a full 24-item display have distinct labels', async t => {
  const acceptance = { source: 'plan', rows: [{ label: 'item' }], truncated: true, sourceTruncated: true };
  const body = { session: 's', ok: true, runtime: { plan: {}, tools: {} }, usage: {}, stats: {}, acceptance };
  const { client, render, mount, locale } = panel(t, async () => response(200, body));
  const page = () => textOf(render(client.__SessionReport, { sid: 's', page: 'acceptance' }));
  page();
  mount();
  await tick();
  for (const [lang, phrase] of [['zh', '计划过长'], ['ru', 'план слишком длинный'], ['en', 'plan too long']]) {
    locale(lang);
    const text = page();
    assert.ok(text.includes(phrase) && !text.includes('24'), 'RT01 source truncation takes precedence');
  }
  delete acceptance.sourceTruncated;
  assert.match(page(), /first 24 items/);
});
