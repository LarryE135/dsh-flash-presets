// Round 13 Web Client UI & State 全面回归测试
// 覆盖：P1-13, P1-14, P1-15, P2-11, P2-12, P2-13, P2-14, P2-15, P3-13, P3-14, P3-15, P3-16
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT_SRC = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");

let failed = 0;
let passed = 0;
function ok(name, cond, extra) {
  if (!cond) {
    console.error("✗ " + name + (extra === undefined ? "" : "  -> " + JSON.stringify(extra)));
    failed += 1;
  } else {
    console.log("✓ " + name);
    passed += 1;
  }
}

function flushMicrotasks(n = 4) {
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => new Promise((r) => setImmediate(r)));
  return p;
}

// 支持依赖数组（deps）对比与 cleanup 追踪的轻量 React 桩，精确模拟真实挂载/重渲染/切依赖/卸载
function createTestReact() {
  const Fragment = Symbol("Fragment");
  let hookIdx = 0;
  let hookStore = [];
  let pendingEffects = [];
  let activeStateMap = null;

  function useState(initial) {
    const store = hookStore;
    const i = hookIdx++;
    if (!(i in store)) store[i] = typeof initial === "function" ? initial() : initial;
    const set = (next) => {
      const val = typeof next === "function" ? next(store[i]) : next;
      store[i] = val;
    };
    return [store[i], set];
  }
  function useRef(initial) {
    const i = hookIdx++;
    if (!(i in hookStore)) hookStore[i] = { current: initial };
    return hookStore[i];
  }
  function depsChanged(prev, next) {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i++) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }
  function useEffect(fn, deps) {
    const store = hookStore;
    const i = hookIdx++;
    const prev = store[i];
    if (!prev || deps === undefined || depsChanged(prev.deps, deps)) {
      const slot = prev || { deps: null, cleanup: null };
      store[i] = slot;
      pendingEffects.push({ slot, fn, deps });
    }
  }
  function createElement(type, props, ...children) {
    return {
      type,
      props: props || {},
      children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
    };
  }
  function renderComponent(Comp, props, stateMap, keyPath) {
    const prevHooks = hookStore;
    const prevIdx = hookIdx;
    if (!stateMap.has(keyPath)) stateMap.set(keyPath, []);
    hookStore = stateMap.get(keyPath);
    hookIdx = 0;
    const out = Comp(props);
    hookStore = prevHooks;
    hookIdx = prevIdx;
    return expand(out, stateMap, keyPath);
  }
  function expand(node, stateMap, keyPath) {
    if (node === null || node === undefined || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((c, idx) => expand(c, stateMap, keyPath + "." + idx));
    if (typeof node.type === "function") {
      const k = node.props && node.props.key !== undefined ? String(node.props.key) : (node.type.name || "fn");
      return renderComponent(node.type, node.props, stateMap, keyPath + "/" + k);
    }
    return { ...node, children: (node.children || []).map((c, idx) => expand(c, stateMap, keyPath + "." + idx)) };
  }
  function mount(Comp, initialProps = {}) {
    const stateMap = new Map();
    activeStateMap = stateMap;
    let lastTree = null;
    function runEffects() {
      const batch = pendingEffects.splice(0);
      for (const item of batch) {
        if (typeof item.slot.cleanup === "function") {
          try { item.slot.cleanup(); } catch {}
          item.slot.cleanup = null;
        }
        item.slot.deps = item.deps;
        const ret = item.fn();
        item.slot.cleanup = typeof ret === "function" ? ret : null;
      }
    }
    function render(props = initialProps) {
      pendingEffects = [];
      lastTree = renderComponent(Comp, props, stateMap, "root");
      return lastTree;
    }
    function unmount() {
      for (const hooks of stateMap.values()) {
        for (const h of hooks) {
          if (h && typeof h === "object" && typeof h.cleanup === "function") {
            try { h.cleanup(); } catch {}
            h.cleanup = null;
          }
        }
      }
    }
    return { render, runEffects, unmount, get tree() { return lastTree; } };
  }
  function findAll(tree, pred, acc = []) {
    if (!tree || typeof tree !== "object") return acc;
    if (Array.isArray(tree)) { for (const x of tree) findAll(x, pred, acc); return acc; }
    if (pred(tree)) acc.push(tree);
    if (Array.isArray(tree.children)) { for (const c of tree.children) findAll(c, pred, acc); }
    return acc;
  }
  function textOf(tree) {
    if (tree === null || tree === undefined) return "";
    if (typeof tree === "string" || typeof tree === "number") return String(tree);
    if (Array.isArray(tree)) return tree.map(textOf).join("");
    if (typeof tree === "object" && Array.isArray(tree.children)) return tree.children.map(textOf).join("");
    return "";
  }
  return {
    React: { Fragment, createElement, useState, useRef, useEffect, useLayoutEffect: useEffect },
    mount,
    findAll,
    textOf,
  };
}

function createHarness({ bundled = false, fetchImpl, withBody = false, mutationObserver = null } = {}) {
  const react = createTestReact();
  const timers = [];
  const headEls = [];
  const docListeners = new Map();
  const winListeners = new Map();
  let hiddenFlag = false;
  let activeElement = null;
  let queryHosts = [];
  const confirmCalls = [];
  let confirmResult = true;

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    __ModuleLoader__: { load: (m) => { win._mod = m; } },
    setTimeout: (fn, ms) => {
      const t = { id: timers.length + 1, fn, ms, cleared: false };
      timers.push(t);
      return t.id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 0,
    clearInterval: () => {},
    addEventListener: (ev, fn, cap) => {
      winListeners.set(ev, (winListeners.get(ev) || []).concat({ fn, cap: !!cap }));
    },
    removeEventListener: (ev, fn, cap) => {
      winListeners.set(ev, (winListeners.get(ev) || []).filter((x) => !(x.fn === fn && x.cap === !!cap)));
    },
    confirm: (msg) => {
      confirmCalls.push(msg);
      return confirmResult;
    },
    matchMedia: () => ({ matches: false }),
  };

  const doc = {
    get hidden() { return hiddenFlag; },
    set hidden(v) { hiddenFlag = v; },
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    body: withBody ? { tagName: "BODY" } : undefined,
    documentElement: withBody ? { tagName: "HTML" } : undefined,
    head: {
      appendChild(el) {
        el.parentNode = {
          removeChild(n) {
            const idx = headEls.indexOf(n);
            if (idx >= 0) headEls.splice(idx, 1);
          },
        };
        headEls.push(el);
      },
    },
    createElement: (tag) => ({ tag, id: "", textContent: "", parentNode: null }),
    getElementById: (id) => headEls.find((e) => e.id === id) || null,
    querySelectorAll: (sel) => {
      if (sel.includes("pmo-style")) return headEls.slice();
      if (sel.includes("data-conversation-session")) return queryHosts.slice();
      return [];
    },
    addEventListener: (ev, fn, cap) => {
      docListeners.set(ev, (docListeners.get(ev) || []).concat({ fn, cap: !!cap }));
    },
    removeEventListener: (ev, fn, cap) => {
      docListeners.set(ev, (docListeners.get(ev) || []).filter((x) => !(x.fn === fn && x.cap === !!cap)));
    },
  };

  let curFetch = fetchImpl || (async () => ({ ok: false, status: 404, json: async () => ({ ok: false }) }));
  const code = bundled
    ? CLIENT_SRC.replace('id: "dsh-plan-mode-ui"', 'id: "dsh-flash-presets"').replace("var BUNDLE_CLIENT = false;", "var BUNDLE_CLIENT = true;")
    : CLIENT_SRC;
  const sandbox = {
    window: win,
    document: doc,
    fetch: (u, o) => curFetch(u, o),
    AbortController,
    AbortSignal,
    MutationObserver: mutationObserver || undefined,
    console: { info() {}, warn() {}, error() {}, log() {} },
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    Date, Object, Array, Set, Map, Promise, Error, Number, String, Boolean, Math, JSON, encodeURIComponent, isFinite,
  };
  vm.runInNewContext(code, sandbox);
  const client = win._mod.factory(() => react.React);
  const registered = {};
  const apply = (extraCtx = {}) => {
    client.apply({
      slots: {
        inject: (_n, fn) => fn(),
        register: (meta, comp) => { registered[meta.id] = { meta, comp }; return () => {}; },
      },
      ...extraCtx,
    });
  };

  return {
    client,
    S: client.__debug,
    react,
    win,
    doc,
    timers,
    headEls,
    docListeners,
    winListeners,
    confirmCalls,
    registered,
    apply,
    setFetch: (fn) => { curFetch = fn; },
    setConfirmResult: (v) => { confirmResult = v; },
    setQueryHosts: (arr) => { queryHosts = arr; },
    emitDoc: (ev, payload) => { for (const h of (docListeners.get(ev) || []).slice()) h.fn(payload); },
    emitWin: (ev, payload) => { for (const h of (winListeners.get(ev) || []).slice()) h.fn(payload); },
  };
}

function makeBundleSnap({ planMode = true, presets = null } = {}) {
  return {
    ok: true,
    schemaVersion: 1,
    version: "0.4.5",
    capabilities: { planMode, context: true, runtime: true },
    context: {
      limits: { ratioMin: 0.10, ratioMax: 0.95, ratioStep: 0.01, retainMin: 0, retainMax: 500000 },
      envLocks: { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] },
      presets: presets || [
        {
          id: "p-a", name: "Preset A", role: "效率",
          defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
          effective: { auto: true, thresholdRatio: 0.50, retainTokens: 20000 },
          sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" },
          override: { thresholdRatio: 0.50 },
          modified: true,
        },
        {
          id: "p-b", name: "Preset B", role: "均衡",
          defaults: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 },
          effective: { auto: true, thresholdRatio: 0.60, retainTokens: 20000 },
          sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" },
          override: { thresholdRatio: 0.60 },
          modified: true,
        },
      ],
    },
    runtime: { features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: planMode ? "mounted" : "off" } },
    liveSync: { activeAgents: 1, syncedAgents: 1, readOnlyAgents: 0 },
  };
}

// =====================================================================
// 1. P1-13: capabilities.planMode === false 启动抑制、404 降级、动态切关清错误、standalone 保持
// =====================================================================
{
  // 1a. BUNDLE_CLIENT=true, settings 404 (unavailable) -> 回退启用，注入 hide-native，Entry 渲染并拉 state
  const calls = [];
  let resolveSettings;
  const h = createHarness({
    bundled: true,
    fetchImpl: (url) => {
      calls.push(String(url));
      if (String(url).includes("/api/flash-presets/settings")) {
        return new Promise((r) => { resolveSettings = r; });
      }
      if (String(url).includes("/api/plan-mode/state")) {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
    },
  });
  const host = { getAttribute: (k) => (k === "data-conversation-session" ? "s-404" : null) };
  const root = { isConnected: true, closest: (sel) => (sel === "[data-conversation-session]" ? host : null) };
  h.setQueryHosts([host]);
  h.apply();
  const entry = h.react.mount(h.client.__Entry);
  const t0 = entry.render();
  entry.runEffects();
  ok("P1-13(404降级): loading 期间不注入 hide-native 且 Entry 返回 null",
    t0 === null && !h.headEls.some((e) => e.id === "pmo-style-hide-native") && !calls.some((u) => u.includes("/api/plan-mode/state")));

  resolveSettings({ ok: false, status: 404, json: async () => ({ ok: false }) });
  await flushMicrotasks();
  const t1 = entry.render();
  t1.props.ref(root);
  entry.runEffects();
  ok("P1-13(404降级): settings 404 后自动回退启用、注入 hide-native、渲染按钮并拉取 state",
    h.S.bundleSettingsStatus === "unavailable"
    && h.headEls.some((e) => e.id === "pmo-style-hide-native")
    && t1 !== null
    && calls.filter((u) => u.includes("/api/plan-mode/state")).length === 1,
    { status: h.S.bundleSettingsStatus, calls });
  entry.unmount();
  h.client.dispose();

  // 1b. BUNDLE_CLIENT=true, planMode true -> false 动态切换：移除 hide-native、停轮询、清错误、关浮层
  const h2 = createHarness({
    bundled: true,
    fetchImpl: (url) => {
      if (String(url).includes("/api/flash-presets/settings")) {
        return Promise.resolve({ ok: true, status: 200, json: async () => makeBundleSnap({ planMode: true }) });
      }
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, phase: "planning", native: false, indicator: "planning", settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }),
      });
    },
  });
  h2.apply();
  await flushMicrotasks();
  const entry2 = h2.react.mount(h2.client.__Entry);
  entry2.render();
  entry2.runEffects();
  h2.S.open = true;
  h2.S.panelSid = "s-dyn";
  h2.S.error = "stale-pull-err";
  h2.S.commitError = "stale-commit-err";
  h2.S.globalCommitError = "stale-global-err";
  const pollTimerBefore = h2.timers.filter((t) => !t.cleared).at(-1);
  h2.setFetch((url) => {
    if (String(url).includes("/api/flash-presets/settings")) {
      return Promise.resolve({ ok: true, status: 200, json: async () => makeBundleSnap({ planMode: false }) });
    }
    return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
  });
  await h2.client.__fetchBundleSettings();
  ok("P1-13(动态切关): planMode true->false 移除 hide-native、停轮询、关浮层并清空全部错误",
    !h2.headEls.some((e) => e.id === "pmo-style-hide-native")
    && (!pollTimerBefore || pollTimerBefore.cleared === true)
    && h2.S.loaded === false
    && h2.S.open === false
    && h2.S.error === "" && h2.S.commitError === "" && h2.S.globalCommitError === "",
    { headIds: h2.headEls.map((e) => e.id), err: h2.S.error, cerr: h2.S.commitError, gerr: h2.S.globalCommitError });
  entry2.unmount();
  h2.client.dispose();

  // 1c. Standalone (BUNDLE_CLIENT=false): apply() 立刻注入 hide-native，Entry 立刻渲染（100% 保持原行为）
  const callsSt = [];
  const hSt = createHarness({
    bundled: false,
    fetchImpl: (url) => {
      callsSt.push(String(url));
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }),
      });
    },
  });
  hSt.apply();
  const entrySt = hSt.react.mount(hSt.client.__Entry);
  const tSt = entrySt.render();
  entrySt.runEffects();
  ok("P1-13(standalone): BUNDLE_CLIENT=false 保持 apply() 立即隐藏原生胶囊且不主动请求 settings",
    hSt.headEls.some((e) => e.id === "pmo-style-hide-native")
    && tSt !== null
    && !callsSt.some((u) => u.includes("/api/flash-presets/settings"))
    && callsSt.filter((u) => u.includes("/api/plan-mode/state")).length === 1,
    { headIds: hSt.headEls.map((e) => e.id), callsSt });
  entrySt.unmount();
  hSt.client.dispose();
}

// =====================================================================
// 2. P1-14: PlanSettings 首次获取设置失败（401/500/超时）不再吞掉 bundleSettingsError
// =====================================================================
{
  for (const [label, fetchImpl, expectSubstr] of [
    ["401", async () => ({ ok: false, status: 401, json: async () => ({ ok: false }) }), "401"],
    ["500", async () => ({ ok: false, status: 500, json: async () => ({ ok: false, message: "internal settings boom" }) }), "internal settings boom"],
    ["network", async () => { throw new Error("ECONNREFUSED"); }, "ECONNREFUSED"],
  ]) {
    const h = createHarness({
      bundled: true,
      fetchImpl: (url) => {
        if (String(url).includes("/api/flash-presets/settings")) return fetchImpl(url);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) });
      },
    });
    h.apply();
    await flushMicrotasks();
    const ps = h.react.mount(h.client.__PlanSettings);
    const tree = ps.render();
    const errNodes = h.react.findAll(tree, (n) => n.props && n.props.className === "pmo-err");
    const errTxt = h.react.textOf(errNodes);
    ok(`P1-14(${label}): !hasTabs 且 bundleSettingsStatus==='error' 时展示 bundleSettingsError`,
      h.S.bundleSettingsStatus === "error" && errTxt.includes(expectSubstr),
      { status: h.S.bundleSettingsStatus, errTxt });
    ps.unmount();
    h.client.dispose();
  }

  // 404 (unavailable) 仍静默降级不报红错
  const h404 = createHarness({
    bundled: true,
    fetchImpl: async (url) => {
      if (String(url).includes("/api/flash-presets/settings")) return { ok: false, status: 404, json: async () => ({ ok: false }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) };
    },
  });
  h404.apply();
  await flushMicrotasks();
  const ps404 = h404.react.mount(h404.client.__PlanSettings);
  const t404 = ps404.render();
  const err404 = h404.react.findAll(t404, (n) => n.props && n.props.className === "pmo-err");
  ok("P1-14(404): unavailable 降级不渲染错误横幅", h404.S.bundleSettingsStatus === "unavailable" && err404.length === 0);
  ps404.unmount();
  h404.client.dispose();
}

// =====================================================================
// 3. P1-15: resetAll 失败后 bundleWriteErrors["*"] 不永久钉死
// =====================================================================
{
  const unmodifiedSnap = makeBundleSnap({
    planMode: true,
    presets: [
      { id: "p-a", name: "A", defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" }, override: null, modified: false },
      { id: "p-b", name: "B", defaults: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" }, override: null, modified: false },
    ],
  });
  const partialSnap = makeBundleSnap({
    planMode: true,
    presets: [
      { id: "p-a", name: "A", defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" }, override: null, modified: false },
      { id: "p-b", name: "B", defaults: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: 0.60, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" }, override: { thresholdRatio: 0.60 }, modified: true },
    ],
  });
  let postMode = "fail-resetAll";
  const h = createHarness({
    bundled: false,
    fetchImpl: async (_url, init = {}) => {
      if ((init.method || "GET") === "POST") {
        if (postMode === "fail-resetAll") return { ok: false, status: 500, json: async () => ({ ok: false, message: "resetAll-500" }) };
        if (postMode === "partial") return { ok: true, status: 200, json: async () => partialSnap };
        return { ok: true, status: 200, json: async () => unmodifiedSnap };
      }
      return { ok: true, status: 200, json: async () => unmodifiedSnap };
    },
  });
  h.apply();
  // 先让 resetAll 失败，钉入 bundleWriteErrors["*"]
  await h.client.__saveBundleSettings({ context: { resetAll: true } });
  ok("P1-15: resetAll 失败写入 bundleSettingsError", h.S.bundleSettingsError.includes("resetAll-500"));

  // 重置 p-a 但 p-b 仍 modified -> "*" 错误保持
  postMode = "partial";
  await h.client.__saveBundleSettings({ context: { presets: { "p-a": { reset: true } } } });
  ok("P1-15: 尚有 modified 预设时保留 resetAll 错误", h.S.bundleSettingsError.includes("resetAll-500"));

  // 重置最后一个预设 p-b 后全部 !anyModified -> 清除 "*" 错误并进入 saved
  postMode = "all-clean";
  await h.client.__saveBundleSettings({ context: { presets: { "p-b": { reset: true } } } });
  ok("P1-15: 单项保存返回全部预设 unmodified 后自动清除 bundleWriteErrors['*'] 并进入 saved",
    h.S.bundleSettingsError === "" && h.S.bundleSaveState === "saved",
    { err: h.S.bundleSettingsError, state: h.S.bundleSaveState });

  // 再次让 resetAll 失败，然后通过干净的 fetchBundleSettings()（无在途写）刷新权威状态 -> 清除陈旧错误
  postMode = "fail-resetAll";
  await h.client.__saveBundleSettings({ context: { resetAll: true } });
  ok("P1-15: 再次 resetAll 失败进入 error 状态", h.S.bundleSaveState === "error" && h.S.bundleSettingsError.includes("resetAll-500"));
  await h.client.__fetchBundleSettings();
  ok("P1-15: fetchBundleSettings() 在无在途写时加载权威快照后清除陈旧 bundleWriteErrors",
    h.S.bundleSettingsError === "" && h.S.bundleSaveState === "",
    { err: h.S.bundleSettingsError, state: h.S.bundleSaveState });
  h.client.dispose();
}

// =====================================================================
// 4. P2-11 & P3-15: ContextTab resetAll 失败不清空新拖动预设与不破坏 inFlightCountRef；
//    重置乐观值优先用 fallbackRatio，非默认 source 删除 lastQueuedRatioRef
// =====================================================================
{
  const posts = [];
  const pendingPosts = [];
  const snapInit = makeBundleSnap({
    planMode: true,
    presets: [
      {
        id: "p-a", name: "Preset A",
        defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
        effective: { auto: true, thresholdRatio: 0.50, retainTokens: 20000 },
        sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" },
        fallbackRatio: 0.40,
        override: { thresholdRatio: 0.50 },
        modified: true,
      },
      {
        id: "p-b", name: "Preset B",
        defaults: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 },
        effective: { auto: true, thresholdRatio: 0.60, retainTokens: 20000 },
        sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" },
        override: { thresholdRatio: 0.60 },
        modified: true,
      },
      {
        id: "p-prof", name: "Preset Profile",
        defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
        effective: { auto: true, thresholdRatio: 0.45, retainTokens: 20000 },
        sources: { auto: "default", thresholdRatio: "profile", retainTokens: "default" },
        override: { auto: false },
        modified: true,
      },
    ],
  });
  const h = createHarness({
    bundled: false,
    fetchImpl: (_url, init = {}) => {
      if ((init.method || "GET") === "POST") {
        const body = JSON.parse(init.body);
        posts.push(body);
        return new Promise((resolve) => pendingPosts.push({ body, resolve }));
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => snapInit });
    },
  });
  h.apply();
  h.S.bundleSettings = structuredClone(snapInit);
  h.S.bundleSettingsStatus = "ready";
  h.S.settingsTab = "context";

  const ps = h.react.mount(h.client.__PlanSettings);
  let tree = ps.render();
  ps.runEffects();

  // P2-11: 点击「全部恢复默认」进入在途 -> 期间用户拖动 p-b 到 72% -> 然后 resetAll 失败
  const resetAllBtn = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "全部恢复默认")[0];
  const sliders = h.react.findAll(tree, (n) => n.type === "input" && n.props.type === "range");
  resetAllBtn.props.onClick();
  // p-b 在 resetAll 仍在途时被拖到 72% 并松手
  sliders[1].props.onChange({ target: { value: "72" } });
  sliders[1].props.onPointerUp();
  await flushMicrotasks();

  // 第 1 笔（resetAll）失败！
  pendingPosts.shift().resolve({ ok: false, status: 500, json: async () => ({ ok: false, message: "resetAll failed" }) });
  await flushMicrotasks();

  // 第 2 笔（p-b=0.72）现已发出且仍在途；若用户再次对 p-b 提交 72%，因 lastQueuedRatioRef["p-b"] 未被 resetAll 失败清空，应被去重不重复 POST
  const countBeforeDup = posts.length;
  sliders[1].props.onChange({ target: { value: "72" } });
  sliders[1].props.onPointerUp();
  // 而对 p-a（未新拖动、seq 匹配）其 lastQueuedRatioRef 已清，重新拖到 40%（即使等于 fallbackRatio）也会排队发 POST
  sliders[0].props.onChange({ target: { value: "40" } });
  sliders[0].props.onPointerUp();
  // 放行第 2 笔（p-b=0.72），检查紧随其后排队的第 3 笔正是 p-a=0.40（无重复 p-b=0.72）
  pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit });
  await flushMicrotasks();
  ok("P2-11: resetAll 失败不清空在途期间新拖动的 p-b=0.72，但清空未动过的 p-a 以便重试",
    countBeforeDup === 2
    && posts.length === 3
    && posts[2].context?.presets?.["p-a"]?.thresholdRatio === 0.40,
    posts);

  // 放行剩余 POST
  while (pendingPosts.length) {
    const item = pendingPosts.shift();
    item.resolve({ ok: true, status: 200, json: async () => snapInit });
    await flushMicrotasks();
  }

  // P3-15: 单项重置 p-a（有 fallbackRatio: 0.40）时乐观比率为 0.40 而非 defaults 0.25：
  // 在途期间拖动到 40% 被去重，紧接着拖动到 25% 不会被误判成“已在 25% 跳过”
  posts.length = 0;
  tree = ps.render();
  const resetBtns = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "重置");
  const sliders2 = h.react.findAll(tree, (n) => n.type === "input" && n.props.type === "range");
  resetBtns[0].props.onClick(); // p-a reset (fallbackRatio = 0.40, defaults = 0.25)
  sliders2[0].props.onChange({ target: { value: "40" } });
  sliders2[0].props.onPointerUp(); // 命中 fallbackRatio=0.40 去重
  sliders2[0].props.onChange({ target: { value: "25" } });
  sliders2[0].props.onPointerUp(); // 不同于 fallbackRatio=0.40，应正常入队
  await flushMicrotasks();
  pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit });
  await flushMicrotasks();
  ok("P3-15(fallbackRatio): 有 fallbackRatio=0.40 时重置后拖到 40% 去重、拖到 default 25% 不被误去重",
    posts.length === 2 && posts[0].context?.presets?.["p-a"]?.reset === true && posts[1].context?.presets?.["p-a"]?.thresholdRatio === 0.25,
    posts);
  while (pendingPosts.length) { pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit }); await flushMicrotasks(); }

  // P3-15: source === "profile" 无 fallbackRatio 时重置删除 lastQueuedRatioRef，拖到 default 25% 同样不被误去重
  posts.length = 0;
  resetBtns[2].props.onClick(); // p-prof reset (source = "profile", defaults = 0.25)
  sliders2[2].props.onChange({ target: { value: "25" } });
  sliders2[2].props.onPointerUp();
  await flushMicrotasks();
  pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit });
  await flushMicrotasks();
  ok("P3-15(non-default source): source='profile' 重置时删除 lastQueuedRatioRef，拖动 25% 正常发 POST",
    posts.length === 2 && posts[0].context?.presets?.["p-prof"]?.reset === true && posts[1].context?.presets?.["p-prof"]?.thresholdRatio === 0.25,
    posts);
  while (pendingPosts.length) { pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit }); await flushMicrotasks(); }

  ps.unmount();
  h.client.dispose();
}

// =====================================================================
// 5. P2-12: Entry SPA MutationObserver 在初始 Draft 挂载且跨 Session->Draft->Session2 不脱落 + popstate
// =====================================================================
{
  const observed = [];
  let disconnects = 0;
  class TrackingMO {
    constructor(cb) { this.cb = cb; this.disconnected = false; }
    observe(target, opts) { observed.push({ mo: this, target, opts }); }
    disconnect() { this.disconnected = true; disconnects += 1; }
  }
  const pulled = [];
  const h = createHarness({
    bundled: false,
    withBody: true,
    mutationObserver: TrackingMO,
    fetchImpl: async (url) => {
      const u = new URL(url, "http://127.0.0.1:3081");
      if (u.pathname === "/api/plan-mode/state") {
        pulled.push(u.searchParams.get("session") || "");
        return { ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    },
  });
  h.apply();
  // 初始 Draft：DOM 上没有任何 [data-conversation-session]
  let curSid = null;
  const host = { getAttribute: (k) => (k === "data-conversation-session" ? curSid : null) };
  const root = { isConnected: true, closest: (sel) => (sel === "[data-conversation-session]" && curSid !== null ? host : null) };
  const entry = h.react.mount(h.client.__Entry);
  const t0 = entry.render();
  t0.props.ref(root);
  entry.runEffects();
  ok("P2-12(初始Draft): 初始草稿态仍成功挂载 MutationObserver（subtree + attributeFilter）",
    observed.length === 1
    && observed[0].target === h.doc.body
    && observed[0].opts.subtree === true
    && observed[0].opts.attributeFilter?.[0] === "data-conversation-session",
    observed[0]?.opts);

  // Draft -> Session 1
  pulled.length = 0;
  curSid = "sess-1";
  observed[0].mo.cb();
  entry.render();
  entry.runEffects();
  ok("P2-12(Draft->S1): 草稿转会话 1 被实时检测并拉取 sess-1", pulled.includes("sess-1") && !observed[0].mo.disconnected, { pulled, disconnects });

  // Session 1 -> Draft（置空/移除属性）
  pulled.length = 0;
  curSid = null;
  observed[0].mo.cb();
  entry.render();
  entry.runEffects();
  ok("P2-12(S1->Draft): 切回草稿时 MutationObserver 不脱落不断开",
    !observed[0].mo.disconnected && disconnects === 0 && h.S.sid === null,
    { disconnected: observed[0].mo.disconnected, disconnects, sid: h.S.sid });

  // Draft -> Session 2
  pulled.length = 0;
  curSid = "sess-2";
  observed[0].mo.cb();
  entry.render();
  entry.runEffects();
  ok("P2-12(Draft->S2): 同一观察者继续检测草稿转会话 2 并拉取 sess-2", pulled.includes("sess-2"), pulled);

  // popstate 兜底也能触发切换
  pulled.length = 0;
  curSid = "sess-3";
  h.emitWin("popstate", {});
  ok("P2-12(popstate): window popstate 兜底触发会话切换并拉取 sess-3", pulled.includes("sess-3"), pulled);

  // 卸载清理 observer 与 popstate
  entry.unmount();
  ok("P2-12(unmount): 卸载断开 MutationObserver 并移除 popstate 监听",
    observed[0].mo.disconnected === true && (h.winListeners.get("popstate") || []).length === 0);
  h.client.dispose();
}

// =====================================================================
// 6. P2-13 & P3-14 & P3-16(404): MonitorView.stop() 跨任务竞态、定时器防泄漏、404 专属文案、sanitize/confirm
// =====================================================================
{
  const abortQueue = [];
  const longSummary = "line1\nline2\r\n" + "\x1bP1$r0m\x1b\\\x1b_apc\x1b\\\x1b^pm\x07\x1bXsos\x1b\\\x9b31m" + "A".repeat(220) + "\x1b]0;unterminated";
  const taskList = [
    { id: "task-1", jobId: "\x1b[31mjob-1\x1b[0m\u202E\nX", summary: longSummary, elapsedMs: 15000, idleMs: 2000, timeoutMs: 60000, stdoutBytes: 10, stderrBytes: 0, stdout: "ok", stderr: "" },
    { id: "task-2", jobId: "job-2", summary: "second task", elapsedMs: 20000, idleMs: 1000, timeoutMs: 60000, stdoutBytes: 10, stderrBytes: 0, stdout: "ok2", stderr: "" },
  ];
  const h = createHarness({
    bundled: false,
    fetchImpl: (url) => {
      if (String(url).includes("/abort")) {
        return new Promise((resolve) => abortQueue.push({ resolve }));
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, session: "mon-1", tasks: taskList }) });
    },
  });
  h.apply();

  // P3-14: sanitizeMonitorText 覆盖 8-bit C1 / DCS / APC / PM / SOS / 未终止 OSC
  const san = h.client.__sanitizeMonitorText;
  ok("P3-14: sanitizeMonitorText 剥离 8-bit C1、DCS/APC/PM/SOS 与未终止 OSC",
    san("a\x80\x85\x9fb") === "ab"
    && san("\x9b31mred\x9b0m") === "red"
    && san("x\x1bP1$r0m\x1b\\y") === "xy"
    && san("x\x1b_secret\x1b\\y") === "xy"
    && san("x\x1b^pm\x07y") === "xy"
    && san("x\x1bXsos\x1b\\y") === "xy"
    && san("keep\x1b]0;unterminated-osc") === "keep",
    { c1: san("a\x80\x85\x9fb"), csi8: san("\x9b31mred\x9b0m"), osc: san("keep\x1b]0;unterminated-osc") });

  const mv = h.react.mount(h.client.__MonitorView, { sid: "mon-1" });
  mv.render();
  mv.runEffects();
  await flushMicrotasks();
  let tree = mv.render();
  mv.runEffects();

  // P3-14: task.jobId 经过清洗且折叠换行
  const headerStrong = h.react.findAll(tree, (n) => n.type === "strong" && h.react.textOf(n).includes("后台"))[0];
  const jobHeaderTxt = h.react.textOf(headerStrong);
  ok("P3-14: task.jobId 清洗 ANSI/Bidi/换行后渲染",
    jobHeaderTxt === "后台 · job-1 X" && !/[\x1b\u202E\n]/.test(jobHeaderTxt),
    JSON.stringify(jobHeaderTxt));

  // P3-14: confirm() 折叠换行并截断超长 summary
  const stopBtn1 = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "中止任务")[0];
  stopBtn1.props.onClick();
  const confirmArg = h.confirmCalls[0] || "";
  const confirmSecondLine = confirmArg.split("\n").slice(1).join("\n");
  ok("P3-14: confirm() 折叠摘要换行、剥离逃逸序列并截断长度至 160+1",
    !confirmSecondLine.includes("\n") && !confirmSecondLine.includes("\r")
    && !/[\x1b\x9b]/.test(confirmSecondLine)
    && confirmSecondLine.length <= 161 && confirmSecondLine.endsWith("…"),
    { len: confirmSecondLine.length, tail: confirmSecondLine.slice(-10) });

  // P2-13: task-1 的 abort 仍在途时切换到 task-2，然后 task-1 的 abort 分别返回 500（不污染 task-2）
  const sel = h.react.findAll(tree, (n) => n.type === "select")[0];
  sel.props.onChange({ target: { value: "task-2" } });
  tree = mv.render();
  mv.runEffects();
  abortQueue.shift().resolve({ ok: false, status: 500 });
  await flushMicrotasks();
  tree = mv.render();
  ok("P2-13: 旧任务 task-1 的中止报错不写入已切换的 task-2 的 abortError",
    !h.react.textOf(tree).includes("中止请求未确认"), h.react.textOf(tree));

  // P2-13: task-2 发起 abort 后切回 task-1，task-2 的 202 返回不得注册 6s 定时器
  const stopBtn2 = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "中止任务")[0];
  stopBtn2.props.onClick();
  const sel2 = h.react.findAll(tree, (n) => n.type === "select")[0];
  sel2.props.onChange({ target: { value: "task-1" } });
  tree = mv.render();
  mv.runEffects();
  const timersBeforeStale202 = h.timers.length;
  abortQueue.shift().resolve({ ok: true, status: 202 });
  await flushMicrotasks();
  const stale6s = h.timers.slice(timersBeforeStale202).filter((t) => !t.cleared && t.ms === 6000);
  ok("P2-13: 旧任务 task-2 的 202 返回在切走后不注册 6s 定时器", stale6s.length === 0, stale6s);

  // P3-16: stop() 遇 HTTP 404 显示「任务已结束，无需中止」
  tree = mv.render();
  const stopBtn404 = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "中止任务")[0];
  stopBtn404.props.onClick();
  abortQueue.shift().resolve({ ok: false, status: 404 });
  await flushMicrotasks();
  tree = mv.render();
  ok("P3-16: MonitorView.stop() 遇 HTTP 404 展示「任务已结束，无需中止」",
    h.react.textOf(tree).includes("任务已结束，无需中止"), h.react.textOf(tree));

  mv.unmount();
  h.client.dispose();
}

// =====================================================================
// 7. P2-14: 亮暗主题覆盖对称性检查（@media dark / [data-theme='dark'] / .dark / [data-theme='light']）
// =====================================================================
{
  const h = createHarness({ bundled: false });
  const css = h.client.__css;
  const requiredSelectors = [
    ".pmo-panel",
    ".pmo-title",
    ".pmo-label[data-active='true']",
    ".pmo-seg",
    ".pmo-segbtn[data-active='true']",
    ".pmo-track",
    ".pmo-tasks select",
    ".pmo-tasks select option",
    ".pmo-insights",
    ".pmo-err",
    ".pmo-set-tab[aria-selected='true']",
  ];
  const missingDark = requiredSelectors.filter((s) => !css.includes("[data-theme='dark'] " + s));
  const missingDotDark = requiredSelectors.filter((s) => !css.includes(".dark " + s));
  const missingDsDark = requiredSelectors.filter((s) => !css.includes("body[data-ds-dark-theme] " + s));
  const missingLight = requiredSelectors.filter((s) => !css.includes("[data-theme='light'] " + s));
  const hasRemovedTokens = /--dsw-alias-(?:bg-elevated|bg-primary|border-primary)\b/.test(css);
  const lastMediaDarkIdx = css.lastIndexOf("@media (prefers-color-scheme:dark)");
  const firstExplicitDarkIdx = css.indexOf("[data-theme='dark'] .pmo-panel");
  const firstExplicitLightIdx = css.indexOf("[data-theme='light'] .pmo-panel");
  ok("P2-14 / M-02: [data-theme='dark'] / .dark / body[data-ds-dark-theme] / [data-theme='light'] 完整镜像全部 11 个核心控件选择器且无废弃 token",
    missingDark.length === 0 && missingDotDark.length === 0 && missingDsDark.length === 0 && missingLight.length === 0
    && !hasRemovedTokens
    && firstExplicitDarkIdx > lastMediaDarkIdx && firstExplicitLightIdx > lastMediaDarkIdx,
    { missingDark, missingDotDark, missingDsDark, missingLight, hasRemovedTokens, lastMediaDarkIdx, firstExplicitDarkIdx, firstExplicitLightIdx });
  h.client.dispose();
}

// =====================================================================
// 8. P2-15: CORE_API / MonitorView.poll / SessionReport 走 fetchWithTimeout（同步抛错/卸载中止/runGen）；
//    dispose 全状态重置；apply 重入先清理旧控制器与定时器
// =====================================================================
{
  // 8a. PlanSettings CORE_API 走 fetchWithTimeout（10s 超时 + 卸载中止 + 同步抛错不炸）
  let coreSignal = null;
  let coreTimeoutSeen = false;
  const hCore = createHarness({
    bundled: false,
    fetchImpl: (url, opts) => {
      if (String(url) === "/api/flash-presets/core") {
        coreSignal = opts && opts.signal;
        return new Promise(() => {});
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
    },
  });
  hCore.apply();
  const tBeforeCore = hCore.timers.length;
  const psCore = hCore.react.mount(hCore.client.__PlanSettings);
  psCore.render();
  psCore.runEffects();
  coreTimeoutSeen = hCore.timers.slice(tBeforeCore).some((t) => !t.cleared && t.ms === 10000);
  psCore.unmount();
  ok("P2-15(CORE_API): PlanSettings CORE_API 使用 fetchWithTimeout(10s) 并在卸载时中止信号",
    coreTimeoutSeen && coreSignal && coreSignal.aborted === true,
    { coreTimeoutSeen, aborted: coreSignal?.aborted });
  hCore.client.dispose();

  // 8b. MonitorView.poll() 同步 fetch() 抛错时通过 fetchWithTimeout 捕获，不卡死 inFlight 且继续退避重试
  let throwOnce = true;
  let pollHits = 0;
  const hMon = createHarness({
    bundled: false,
    fetchImpl: () => {
      pollHits += 1;
      if (throwOnce) {
        throwOnce = false;
        throw new Error("sync-fetch-boom");
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, session: "sync-m", tasks: [] }) });
    },
  });
  hMon.apply();
  const mvSync = hMon.react.mount(hMon.client.__MonitorView, { sid: "sync-m" });
  const tBeforeMon = hMon.timers.length;
  mvSync.render();
  mvSync.runEffects();
  await flushMicrotasks();
  const retryTimer = hMon.timers.slice(tBeforeMon).find((t) => !t.cleared && t.ms === 2400);
  if (retryTimer) retryTimer.fn();
  await flushMicrotasks();
  ok("P2-15(MonitorView.poll): 同步 fetch() 抛错被安全捕获、释放 inFlight 并按退避 2400ms 重试恢复",
    !!retryTimer && pollHits === 2, { hasRetry: !!retryTimer, pollHits });
  mvSync.unmount();
  hMon.client.dispose();

  // 8c. SessionReport 同步 fetch() 抛错 + P3-16 缺 runtime.plan / runtime.tools 防御
  let reportMode = "throw-sync";
  const hRep = createHarness({
    bundled: false,
    fetchImpl: () => {
      if (reportMode === "throw-sync") throw new Error("sync-report-boom");
      if (reportMode === "missing-plan") {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ ok: true, session: "rep-1", runtime: { tools: {} }, usage: {}, stats: {}, acceptance: { rows: [] } }),
        });
      }
      return Promise.resolve({
        ok: true, status: 200,
        json: async () => ({ ok: true, session: "rep-1", runtime: { plan: { tier: "off" } }, usage: {}, stats: {}, acceptance: { rows: [] } }),
      });
    },
  });
  hRep.apply();
  const rep1 = hRep.react.mount(hRep.client.__SessionReport, { sid: "rep-1", page: "efficiency" });
  rep1.render();
  rep1.runEffects();
  await flushMicrotasks();
  const txtSyncErr = hRep.react.textOf(rep1.render());
  rep1.unmount();

  reportMode = "missing-plan";
  const rep2 = hRep.react.mount(hRep.client.__SessionReport, { sid: "rep-1", page: "efficiency" });
  rep2.render();
  rep2.runEffects();
  await flushMicrotasks();
  const txtNoPlan = hRep.react.textOf(rep2.render());
  rep2.unmount();

  reportMode = "missing-tools";
  const rep3 = hRep.react.mount(hRep.client.__SessionReport, { sid: "rep-1", page: "efficiency" });
  rep3.render();
  rep3.runEffects();
  await flushMicrotasks();
  const txtNoTools = hRep.react.textOf(rep3.render());
  rep3.unmount();

  ok("P2-15 & P3-16(SessionReport): 同步抛错与缺 runtime.plan/tools 均安全进入错误态不崩渲染",
    txtSyncErr.includes("暂时无法读取会话") && txtNoPlan.includes("暂时无法读取会话") && txtNoTools.includes("暂时无法读取会话"),
    { txtSyncErr, txtNoPlan, txtNoTools });
  hRep.client.dispose();

  // 8d. dispose() 重置 slotEl / S.by / S.byOrder / S.sid / errors / S.core
  const hDisp = createHarness({ bundled: false });
  hDisp.apply();
  hDisp.S.by["s-old"] = { tier: "light" };
  hDisp.S.byOrder = ["s-old"];
  hDisp.S.sid = "s-old";
  hDisp.S.error = "e1";
  hDisp.S.commitError = "e2";
  hDisp.S.globalCommitError = "e3";
  hDisp.S.core = { version: "0.4.5" };
  hDisp.client.dispose();
  ok("P2-15(dispose): 重置 S.by/S.byOrder/S.sid/errors/S.core 且 S.by 为无原型对象",
    Object.getPrototypeOf(hDisp.S.by) === null
    && Object.keys(hDisp.S.by).length === 0
    && hDisp.S.byOrder.length === 0
    && hDisp.S.sid === null
    && hDisp.S.error === "" && hDisp.S.commitError === "" && hDisp.S.globalCommitError === ""
    && hDisp.S.core === null);

  // 8e. apply(ctx) 未经 dispose 重入时先中止旧控制器并清理旧轮询定时器，且不把 bundleSettingsStatus 卡死在 loading
  const signals = [];
  const hRe = createHarness({
    bundled: true,
    fetchImpl: (_url, opts) => {
      signals.push(opts && opts.signal);
      return new Promise(() => {});
    },
  });
  hRe.apply();
  ok("P2-15(apply重入): 首次 apply 发起 settings 请求（loading）", signals.length === 1 && hRe.S.bundleSettingsStatus === "loading");
  hRe.apply();
  ok("P2-15(apply重入): 二次 apply 自动中止首次请求并重新发起新一轮 settings 请求",
    signals.length === 2 && signals[0]?.aborted === true && signals[1]?.aborted === false && hRe.S.bundleSettingsStatus === "loading",
    { count: signals.length, s0: signals[0]?.aborted, s1: signals[1]?.aborted, status: hRe.S.bundleSettingsStatus });
  hRe.client.dispose();
}

// =====================================================================
// 9. P3-13: 首次挂载 Entry 只发 1 次 GET /api/plan-mode/state?session=<id>
// =====================================================================
{
  const stateUrls = [];
  const h = createHarness({
    bundled: false,
    fetchImpl: async (url) => {
      if (String(url).includes("/api/plan-mode/state")) stateUrls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) };
    },
  });
  const host = { getAttribute: (k) => (k === "data-conversation-session" ? "init-once" : null) };
  const root = { isConnected: true, closest: (sel) => (sel === "[data-conversation-session]" ? host : null) };
  h.setQueryHosts([host]);
  h.apply();
  const entry = h.react.mount(h.client.__Entry);
  const t = entry.render();
  t.props.ref(root);
  entry.runEffects();
  await flushMicrotasks();
  ok("P3-13: Entry 首次挂载仅发起 1 次 GET /api/plan-mode/state?session=init-once（无双发）",
    stateUrls.length === 1 && stateUrls[0] === "/api/plan-mode/state?session=init-once",
    stateUrls);
  entry.unmount();
  h.client.dispose();
}

// =====================================================================
// 10. P3-16: Escape 不误关 <select>、commit() disabled/disposed 守卫、
//     pullOne() 强制 !r.ok -> d.ok=false、PlanSettings 阶段清除 & Tablist 键盘导航/ARIA
// =====================================================================
{
  // 10a. Panel Escape 处理器：焦点或事件目标在 <select> 时不关闭整个面板；普通元素照常关闭并 stopPropagation
  const hEsc = createHarness({ bundled: false });
  hEsc.apply();
  hEsc.S.open = true;
  hEsc.S.panelSid = "s-esc";
  const panel = hEsc.react.mount(hEsc.client.__Panel);
  panel.render();
  panel.runEffects();

  let stopped = 0;
  const selectEl = { tagName: "SELECT" };
  hEsc.doc.activeElement = selectEl;
  hEsc.emitDoc("keydown", { key: "Escape", target: selectEl, stopPropagation: () => { stopped += 1; } });
  ok("P3-16(Escape): 焦点在 <select> 时首次按 Escape 不关闭 Panel 且不截断事件（留给原生下拉关闭）",
    hEsc.S.closing === false && hEsc.S.open === true && stopped === 0);

  // I-02: 非 Escape 键或 pointerdown 重置后，仍先放行首次 Escape；连续第二次 Escape 关闭面板（不再永被忽略）
  hEsc.emitDoc("keydown", { key: "ArrowDown", target: selectEl, stopPropagation: () => { stopped += 1; } });
  hEsc.emitDoc("keydown", { key: "Escape", target: selectEl, stopPropagation: () => { stopped += 1; } });
  ok("I-02(Escape select): 操作后再次按首次 Escape 仍保护原生下拉",
    hEsc.S.closing === false && hEsc.S.open === true && stopped === 0);
  hEsc.emitDoc("keydown", { key: "Escape", target: selectEl, stopPropagation: () => { stopped += 1; } });
  ok("I-02(Escape select): 焦点在 <select> 时连续第二次按 Escape 正常关闭面板并 stopPropagation",
    hEsc.S.closing === true && stopped === 1);
  // 重开面板验证普通控件首次 Escape 即关闭
  hEsc.S.closing = false;
  hEsc.S.open = true;
  stopped = 0;
  hEsc.doc.activeElement = { tagName: "BUTTON" };
  hEsc.emitDoc("keydown", { key: "Escape", target: { tagName: "BUTTON" }, stopPropagation: () => { stopped += 1; } });
  ok("P3-16(Escape): 焦点在普通控件时按 Escape 触发关闭并调用 stopPropagation",
    hEsc.S.closing === true && stopped === 1);
  panel.unmount();
  hEsc.client.dispose();

  // 10a-2. L-04: 外部 pointerdown 关闭绝不在 120ms 后把焦点抢回触发按钮；Escape 关闭保留焦点恢复
  {
    const hFoc = createHarness({ bundled: false });
    hFoc.apply();
    let triggerFocusCount = 0;
    const insideNode = { tagName: "DIV" };
    const panelDom = { contains: (n) => n === insideNode };
    hFoc.S.el = { isConnected: true, focus: () => { triggerFocusCount += 1; } };
    hFoc.S.open = true;
    hFoc.S.panelSid = "s-foc";
    const pFoc = hFoc.react.mount(hFoc.client.__Panel);
    const tFoc = pFoc.render();
    if (tFoc && tFoc.props.ref && typeof tFoc.props.ref === "object") tFoc.props.ref.current = panelDom;
    pFoc.runEffects();

    // 焦点仍在面板内部时，点击外部输入框触发 pointerdown
    hFoc.doc.activeElement = insideNode;
    const tBeforeOutside = hFoc.timers.length;
    hFoc.emitDoc("pointerdown", {
      target: { closest: () => null },
      composedPath: () => [{ classList: { contains: () => false } }],
    });
    const closeTimer1 = hFoc.timers.slice(tBeforeOutside).find((t) => !t.cleared && t.ms === 120);
    if (closeTimer1) closeTimer1.fn();
    ok("L-04(外部 pointerdown): 点击面板外部关闭 120ms 后不抢回触发按钮焦点",
      hFoc.S.open === false && triggerFocusCount === 0,
      { open: hFoc.S.open, triggerFocusCount });

    // 重新打开，改由 Escape 关闭：120ms 后应将焦点恢复到触发按钮
    hFoc.S.open = true;
    hFoc.S.panelSid = "s-foc";
    const tFoc2 = pFoc.render();
    if (tFoc2 && tFoc2.props.ref && typeof tFoc2.props.ref === "object") tFoc2.props.ref.current = panelDom;
    pFoc.runEffects();
    hFoc.doc.activeElement = insideNode;
    const tBeforeEsc = hFoc.timers.length;
    hFoc.emitDoc("keydown", { key: "Escape", target: insideNode, stopPropagation: () => {} });
    const closeTimer2 = hFoc.timers.slice(tBeforeEsc).find((t) => !t.cleared && t.ms === 120);
    if (closeTimer2) closeTimer2.fn();
    ok("L-04(Escape 关闭): Escape 关闭 120ms 后正确将焦点恢复至触发按钮",
      hFoc.S.open === false && triggerFocusCount === 1,
      { open: hFoc.S.open, triggerFocusCount });
    pFoc.unmount();
    hFoc.client.dispose();
  }

  // 10a-3. I-02: sanitizeMonitorText 剥离零宽/软连字符/Unicode Tags/\r；state 回包校验 session 匹配；off/idle 对齐
  {
    const hI2 = createHarness({
      bundled: false,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          session: "sess-wrong",
          tier: "assess",
          scope: "always",
          max: true,
          autoApprove: true,
          phase: "planning",
          native: true,
          indicator: "planning",
          settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } },
        }),
      }),
    });
    hI2.apply();
    const san = hI2.client.__sanitizeMonitorText;
    const tagPayload = "a" + "\u200B\u200C\u200D\u200E\u200F\u2060\uFEFF\u00AD" + String.fromCodePoint(0xE0001, 0xE0041, 0xE007F) + "b\rc\r\nd";
    ok("I-02(sanitizeMonitorText): 剥离零宽字符、软连字符、Unicode Tags 与 \\r（保留 \\n）",
      san(tagPayload) === "abc\nd",
      JSON.stringify(san(tagPayload)));

    // /api/plan-mode/state 回包 session !== sid 时忽略，绝不串台
    hI2.S.sid = "sess-right";
    hI2.S.panelSid = "sess-right";
    hI2.S.open = true;
    await hI2.client.__pull("sess-right");
    ok("I-02(session校验): /api/plan-mode/state 回包 session 与请求 sid 不匹配时忽略不串台",
      hI2.S.tier === "off" && hI2.S.phase === "idle" && !hI2.S.by["sess-right"],
      { tier: hI2.S.tier, phase: hI2.S.phase, cached: hI2.S.by["sess-right"] });

    // indicator off 与 idle 对齐（CSS 与 why() 均识别 off）
    const prevQsa = hI2.doc.querySelectorAll;
    hI2.doc.querySelectorAll = (sel) => (sel === ".pmo-glyph"
      ? [{ getAttribute: () => "off", getAnimations: () => [], getBoundingClientRect: () => ({ width: 15 }) }]
      : prevQsa(sel));
    const whyOff = hI2.client.__pmoDebug.why();
    ok("I-02(off/idle对齐): indicator='off' 时 why() 正确识别且 CSS 匹配 [data-phase='off']",
      whyOff.includes("计划模式未开启") && !whyOff.includes("未知 phase")
      && hI2.client.__css.includes(".pmo-glyph[data-phase='off'] .pmo-pen"),
      { whyOff });
    hI2.client.dispose();
  }

  // 10b. commit() 在 disposed 或 planMode===false 时提前返回不发请求
  let commitFetches = 0;
  const hCom = createHarness({
    bundled: false,
    fetchImpl: async () => { commitFetches += 1; return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  });
  hCom.apply();
  hCom.S.bundleSettings = makeBundleSnap({ planMode: false });
  hCom.client.__commit({ tier: "light" }, "global");
  ok("P3-16(commit): planMode===false 时 commit() 提前返回不改 gTier 不发请求",
    commitFetches === 0 && hCom.S.gTier === "off");
  hCom.S.bundleSettings = makeBundleSnap({ planMode: true });
  hCom.client.dispose();
  hCom.client.__commit({ tier: "light" }, "global");
  ok("P3-16(commit): disposed 后 commit() 提前返回不发请求", commitFetches === 0 && hCom.S.gTier === "off");

  // 10c. pullOne() 当 !r.ok 时强制 d.ok=false，即使服务端返回了 { ok: true }
  const hPull = createHarness({
    bundled: false,
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      json: async () => ({ ok: true, tier: "assess", scope: "always", settings: { source: "session" } }),
    }),
  });
  hPull.apply();
  hPull.S.sid = "s-bad500";
  hPull.S.panelSid = "s-bad500";
  hPull.S.open = true;
  await hPull.client.__pull("s-bad500");
  ok("P3-16(pullOne): HTTP 500 即使 JSON 带 ok:true 也强制视为失败并写入 S.error",
    hPull.S.tier === "off" && hPull.S.error === "HTTP 500",
    { tier: hPull.S.tier, error: hPull.S.error });
  hPull.client.dispose();

  // 10d. PlanSettings 阶段指示器：离开会话或收到无会话全局状态时清除陈旧 S.phase / S.indicator
  const hPhase = createHarness({
    bundled: false,
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }),
    }),
  });
  hPhase.apply();
  hPhase.S.phase = "planning";
  hPhase.S.indicator = "planning";
  hPhase.S.native = true;
  await hPhase.client.__pull(); // 无活动会话的全局 GET
  ok("P3-16(phase): 全局 GET 清除陈旧 S.phase / S.indicator / S.native",
    hPhase.S.phase === "idle" && hPhase.S.indicator === null && hPhase.S.native === false,
    { phase: hPhase.S.phase, indicator: hPhase.S.indicator, native: hPhase.S.native });

  // 10e. PlanSettings tablist 键盘导航（ArrowRight / ArrowLeft / Home / End）+ aria-controls / role="tabpanel"
  hPhase.S.bundleSettings = makeBundleSnap({ planMode: true });
  hPhase.S.bundleSettingsStatus = "ready";
  hPhase.S.settingsTab = "plan";
  const psTab = hPhase.react.mount(hPhase.client.__PlanSettings);
  let tabTree = psTab.render();
  const focusedIds = [];
  const bindTabRefs = (tree) => {
    const btns = hPhase.react.findAll(tree, (n) => n.props && n.props.role === "tab");
    for (const b of btns) {
      if (typeof b.props.ref === "function") b.props.ref({ focus: () => focusedIds.push(b.props.id) });
    }
    return btns;
  };
  let btns = bindTabRefs(tabTree);
  let panelDiv = hPhase.react.findAll(tabTree, (n) => n.props && n.props.role === "tabpanel")[0];
  ok("P3-16(tablist ARIA): Tab 声明 id/aria-controls 且内容区声明 role='tabpanel' 与对应 id/aria-labelledby",
    btns.length === 3
    && btns[0].props["aria-controls"] === "pmo-set-panel-plan"
    && panelDiv && panelDiv.props.id === "pmo-set-panel-plan"
    && panelDiv.props["aria-labelledby"] === "pmo-set-tab-plan",
    { btn0: btns[0]?.props, panelProps: panelDiv?.props });

  // ArrowRight: plan -> context
  let prevented = 0;
  btns[0].props.onKeyDown({ key: "ArrowRight", preventDefault: () => { prevented += 1; } });
  tabTree = psTab.render();
  btns = bindTabRefs(tabTree);
  panelDiv = hPhase.react.findAll(tabTree, (n) => n.props && n.props.role === "tabpanel")[0];
  ok("P3-16(tablist ArrowRight): 右方向键切至 context 并移动焦点",
    hPhase.S.settingsTab === "context" && panelDiv?.props?.id === "pmo-set-panel-context"
    && focusedIds.at(-1) === "pmo-set-tab-context" && prevented === 1);

  // ArrowLeft: context -> plan -> (wrap) runtime
  btns[1].props.onKeyDown({ key: "ArrowLeft", preventDefault: () => { prevented += 1; } });
  tabTree = psTab.render();
  btns = bindTabRefs(tabTree);
  btns[0].props.onKeyDown({ key: "ArrowLeft", preventDefault: () => { prevented += 1; } });
  tabTree = psTab.render();
  panelDiv = hPhase.react.findAll(tabTree, (n) => n.props && n.props.role === "tabpanel")[0];
  ok("P3-16(tablist ArrowLeft): 左方向键循环切换至末尾 runtime 分区",
    hPhase.S.settingsTab === "runtime" && panelDiv?.props?.id === "pmo-set-panel-runtime"
    && focusedIds.at(-1) === "pmo-set-tab-runtime");

  psTab.unmount();
  hPhase.client.dispose();
}

// 11. 兼容既有 audit10.mjs 源码契约（Escape 120 字符窗口等）
{
  const escIdx = CLIENT_SRC.indexOf('e.key === "Escape"');
  ok("契约自检: audit10 Escape stopPropagation 120 字符窗口保持通过",
    escIdx >= 0 && /e\.stopPropagation\(\)/.test(CLIENT_SRC.slice(escIdx, escIdx + 120)));
}

console.log(`audit13-client: passed ${passed}, failed ${failed}`);
if (failed > 0) process.exit(1);
