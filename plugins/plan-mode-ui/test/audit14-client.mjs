// Round 14 Web Client UI & State 全面回归测试
// 覆盖：P1-09, P1-10, P1-11(client), P1-12, P2-11(a-e), P2-12, P3-10, P3-11, P3-12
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

function flushMicrotasks(n = 5) {
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => new Promise((r) => setImmediate(r)));
  return p;
}

// 支持 deps 对比与 cleanup 的轻量 React 桩
function createTestReact() {
  const Fragment = Symbol("Fragment");
  let hookIdx = 0;
  let hookStore = [];
  let pendingEffects = [];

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

function createHarness({ bundled = false, fetchImpl, withBody = false, mutationObserver = null, disableAbortSignalAny = false } = {}) {
  const react = createTestReact();
  const timers = [];
  const headEls = [];
  const docListeners = new Map();
  const winListeners = new Map();
  let hiddenFlag = false;
  let activeElement = null;
  let queryHosts = [];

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
    confirm: () => true,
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
  const FakeAbortSignal = disableAbortSignalAny ? {} : AbortSignal;
  const sandbox = {
    window: win,
    document: doc,
    fetch: (u, o) => curFetch(u, o),
    AbortController,
    AbortSignal: FakeAbortSignal,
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
    registered,
    apply,
    setFetch: (fn) => { curFetch = fn; },
    setQueryHosts: (arr) => { queryHosts = arr; },
    emitDoc: (ev, payload) => { for (const h of (docListeners.get(ev) || []).slice()) h.fn(payload); },
    emitWin: (ev, payload) => { for (const h of (winListeners.get(ev) || []).slice()) h.fn(payload); },
  };
}

function makePaneDom(initialSid, rectLeft = 200) {
  let sid = initialSid;
  let connected = true;
  const host = {
    getAttribute: (k) => (k === "data-conversation-session" ? (sid || null) : null),
  };
  const closest = (sel) => (sel === "[data-conversation-session]" && sid ? host : null);
  const root = {
    get isConnected() { return connected; },
    closest,
  };
  const btn = {
    get isConnected() { return connected; },
    closest,
    getBoundingClientRect: () => ({
      left: rectLeft, top: 700, right: rectLeft + 26, bottom: 726, width: 26, height: 26,
    }),
  };
  return {
    host,
    root,
    btn,
    get sid() { return sid; },
    setSid(next) { sid = next; },
    setConnected(v) { connected = v; },
  };
}

function makeBundleSnap({ planMode = true, presets = null } = {}) {
  return {
    ok: true,
    schemaVersion: 1,
    version: "0.4.6",
    capabilities: { planMode, context: true, runtime: true },
    context: {
      limits: { ratioMin: 0.10, ratioMax: 0.95, ratioStep: 0.01, retainMin: 0, retainMax: 500000 },
      envLocks: { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] },
      presets: presets || [
        {
          id: "p-panel-only", name: "Preset Panel Only", role: "效率",
          defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
          effective: { auto: true, thresholdRatio: 0.55, retainTokens: 20000 },
          sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" },
          override: { thresholdRatio: 0.55 },
          modified: true,
        },
        {
          id: "p-fallback-obj", name: "Preset Fallback Obj", role: "均衡",
          defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
          effective: { auto: true, thresholdRatio: 0.65, retainTokens: 20000 },
          fallback: { auto: true, thresholdRatio: 0.42, retainTokens: 20000, mode: "custom" },
          sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" },
          override: { thresholdRatio: 0.65 },
          modified: true,
        },
      ],
    },
    runtime: { features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: planMode ? "mounted" : "off" } },
    liveSync: { activeAgents: 1, syncedAgents: 1, readOnlyAgents: 0 },
  };
}

// =====================================================================
// 1. P1-09: fetchWithTimeout 无 AbortSignal.any 时不重复绑定匿名 abort 监听器，结算后 0 残留
// =====================================================================
{
  let lastFetchSignal = null;
  const h = createHarness({
    bundled: false,
    disableAbortSignalAny: true,
    fetchImpl: (_url, opts) => {
      lastFetchSignal = opts && opts.signal;
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
    },
  });
  h.apply();

  function makeTrackingSignal() {
    const active = new Set();
    let adds = 0;
    let removes = 0;
    const sig = {
      aborted: false,
      addEventListener(ev, fn) {
        if (ev === "abort") { adds += 1; active.add(fn); }
      },
      removeEventListener(ev, fn) {
        if (ev === "abort") { removes += 1; active.delete(fn); }
      },
      fireAbort() {
        sig.aborted = true;
        for (const fn of Array.from(active)) {
          active.delete(fn);
          fn();
        }
      },
      get activeCount() { return active.size; },
      get adds() { return adds; },
      get removes() { return removes; },
    };
    return sig;
  }

  // 1a. 20 次成功请求复用同一个 extSignal：每次只绑 1 个监听且结算后全部清理（0 泄漏）
  const sharedSig = makeTrackingSignal();
  for (let i = 0; i < 20; i++) {
    await h.client.__fetchWithTimeout("/api/test/" + i, { signal: sharedSig }, 5000);
  }
  ok("P1-09(完成清理): 禁用 AbortSignal.any 时 20 次请求仅各绑 1 个监听且结束后 0 残留",
    sharedSig.adds === 20 && sharedSig.removes === 20 && sharedSig.activeCount === 0,
    { adds: sharedSig.adds, removes: sharedSig.removes, active: sharedSig.activeCount });

  // 1b. extSignal 在途触发 abort：仅 1 个监听即可同时中止底层 ctrl.signal 并以 AbortError 拒绝且 0 残留
  h.setFetch((_url, opts) => {
    lastFetchSignal = opts && opts.signal;
    return new Promise(() => {});
  });
  const abortSig = makeTrackingSignal();
  const pending = h.client.__fetchWithTimeout("/api/hang", { signal: abortSig }, 10000);
  const addsBeforeFire = abortSig.adds;
  abortSig.fireAbort();
  let caughtErr = null;
  try { await pending; } catch (e) { caughtErr = e; }
  ok("P1-09(在途abort): 单一 onExtAbort 正确中止内部 ctrl.signal、返回 AbortError 且清理无残留",
    addsBeforeFire === 1
    && lastFetchSignal && lastFetchSignal.aborted === true
    && caughtErr && caughtErr.name === "AbortError"
    && abortSig.activeCount === 0,
    { addsBeforeFire, innerAborted: lastFetchSignal?.aborted, errName: caughtErr?.name, active: abortSig.activeCount });

  h.client.dispose();
}

// =====================================================================
// 2. P1-10: BUNDLE_CLIENT 设置探测失败（error + bundleSettings===null）必须 fail-closed
//    + PlanSettings「重试」按钮恢复 + apply 重入重置 error + commit 守卫 + standalone/404 保持
// =====================================================================
{
  // 2a. BUNDLE_CLIENT=true 探测 500 失败 -> 保持原生胶囊可见、Entry/Panel=null、0 次 state 轮询、commit 拦截
  const calls = [];
  let settingsResp = async () => ({ ok: false, status: 500, json: async () => ({ ok: false, message: "settings 500 down" }) });
  const h = createHarness({
    bundled: true,
    fetchImpl: (url, init = {}) => {
      calls.push({ url: String(url), method: init.method || "GET" });
      if (String(url).includes("/api/flash-presets/settings")) return settingsResp(url, init);
      if (String(url).includes("/api/plan-mode/state")) {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "armed", settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
    },
  });
  h.apply();
  await flushMicrotasks();

  const pane = makePaneDom("s-err-boot");
  h.setQueryHosts([pane.host]);
  const entry = h.react.mount(h.client.__Entry);
  const entryTreeErr = entry.render();
  entry.runEffects();
  await flushMicrotasks();

  // 尝试 commit 与 pull 均应被安全拦截
  h.client.__commit({ tier: "assess" }, "global");
  await h.client.__pull("s-err-boot");
  const stateCallsDuringErr = calls.filter((c) => c.url.includes("/api/plan-mode/state"));
  const activePollTimers = h.timers.filter((t) => !t.cleared && (t.ms === 5000 || t.ms === 1200 || t.ms === 500));
  ok("P1-10(fail-closed): BUNDLE_CLIENT 设置探测失败时保持原生胶囊可见、Entry=null、零 /api/plan-mode/state 请求且 commit 不落盘",
    h.S.bundleSettingsStatus === "error"
    && h.S.bundleSettings === null
    && !h.headEls.some((e) => e.id === "pmo-style-hide-native")
    && entryTreeErr === null
    && stateCallsDuringErr.length === 0
    && activePollTimers.length === 0
    && h.S.gTier === "off",
    { status: h.S.bundleSettingsStatus, headIds: h.headEls.map((e) => e.id), stateCallsDuringErr, activePollTimers: activePollTimers.length, gTier: h.S.gTier });

  // 2b. PlanSettings 在 error + !bundleSettings 时展示可访问的「重试」按钮；点击后恢复全部能力
  const ps = h.react.mount(h.client.__PlanSettings);
  let psTree = ps.render();
  const retryBtns = h.react.findAll(psTree, (n) => n.type === "button" && n.props.type === "button" && h.react.textOf(n) === "重试");
  const errAlert = h.react.findAll(psTree, (n) => n.props && n.props.role === "alert");
  ok("P1-10(PlanSettings重试按钮): 无 Tab 降级错误态下渲染可访问的 button[type='button']「重试」",
    retryBtns.length === 1 && errAlert.length === 1 && h.react.textOf(errAlert[0]).includes("settings 500 down"),
    { retryCount: retryBtns.length, alertTxt: h.react.textOf(errAlert) });

  // 让 PlanSettings 挂载 effect 运行一次（仍失败），然后再切服务端恢复并点击「重试」
  ps.runEffects();
  await flushMicrotasks();
  ok("P1-10(PlanSettings挂载重试失败): 仍然不启动 /api/plan-mode/state 轮询且保留原生胶囊",
    calls.filter((c) => c.url.includes("/api/plan-mode/state")).length === 0
    && !h.headEls.some((e) => e.id === "pmo-style-hide-native"));

  // 服务端恢复，点击「重试」按钮 -> 立即进入 loading 并清错，响应后隐藏原生胶囊、渲染 3 Tab、Entry 可渲染并拉取 state
  settingsResp = async () => ({ ok: true, status: 200, json: async () => makeBundleSnap({ planMode: true }) });
  psTree = ps.render();
  const retryBtn2 = h.react.findAll(psTree, (n) => n.type === "button" && h.react.textOf(n) === "重试")[0];
  retryBtn2.props.onClick();
  ok("P1-10(点击重试): 点击后切回 loading 并清空旧错误",
    h.S.bundleSettingsStatus === "loading" && h.S.bundleSettingsError === "",
    { status: h.S.bundleSettingsStatus, err: h.S.bundleSettingsError });
  await flushMicrotasks();
  const psRecovered = ps.render();
  const tabsRecovered = h.react.findAll(psRecovered, (n) => n.props && n.props.role === "tab");
  const entryRecovered = entry.render();
  entryRecovered.props.ref(pane.root);
  entry.runEffects();
  await flushMicrotasks();
  ok("P1-10(重试成功): 恢复为 3 分区工作台、隐藏原生胶囊、渲染 Entry 并拉取 /api/plan-mode/state",
    h.S.bundleSettingsStatus === "ready"
    && tabsRecovered.length === 3
    && h.headEls.some((e) => e.id === "pmo-style-hide-native")
    && entryRecovered !== null
    && calls.some((c) => c.url.includes("/api/plan-mode/state")),
    { status: h.S.bundleSettingsStatus, tabs: tabsRecovered.length, headIds: h.headEls.map((e) => e.id) });

  // 2c. apply() 重入时若处于 error 状态，自动重置为 idle 并重新探测 /api/flash-presets/settings
  ps.unmount();
  entry.unmount();
  h.client.dispose();

  let probeCount = 0;
  let probeOk = false;
  const hRe = createHarness({
    bundled: true,
    fetchImpl: async (url) => {
      if (String(url).includes("/api/flash-presets/settings")) {
        probeCount += 1;
        if (!probeOk) return { ok: false, status: 503, json: async () => ({ ok: false, message: "boot-503" }) };
        return { ok: true, status: 200, json: async () => makeBundleSnap({ planMode: false }) };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    },
  });
  hRe.apply();
  await flushMicrotasks();
  ok("P1-10(apply重入): 首次 apply 探测 503 进入 error 且未隐藏原生胶囊",
    probeCount === 1 && hRe.S.bundleSettingsStatus === "error" && !hRe.headEls.some((e) => e.id === "pmo-style-hide-native"));
  probeOk = true;
  hRe.apply();
  await flushMicrotasks();
  ok("P1-10(apply重入): 二次 apply 重置 error 并重新探测成功（planMode=false 仍保持原生胶囊）",
    probeCount === 2 && hRe.S.bundleSettingsStatus === "ready" && !hRe.headEls.some((e) => e.id === "pmo-style-hide-native"),
    { probeCount, status: hRe.S.bundleSettingsStatus });
  hRe.client.dispose();

  // 2d. 重试遇 404 (unavailable) 时仍正常降级为独立 plan-mode
  let mode404 = "500";
  const calls404 = [];
  const h404 = createHarness({
    bundled: true,
    fetchImpl: async (url) => {
      calls404.push(String(url));
      if (String(url).includes("/api/flash-presets/settings")) {
        if (mode404 === "500") return { ok: false, status: 500, json: async () => ({ ok: false, message: "err" }) };
        return { ok: false, status: 404, json: async () => ({ ok: false }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) };
    },
  });
  h404.apply();
  await flushMicrotasks();
  const ps404 = h404.react.mount(h404.client.__PlanSettings);
  const retry404 = h404.react.findAll(ps404.render(), (n) => n.type === "button" && h404.react.textOf(n) === "重试")[0];
  mode404 = "404";
  retry404.props.onClick();
  await flushMicrotasks();
  ok("P1-10(404降级保持): 重试遇 404 降级 unavailable、隐藏原生胶囊并放行 state 拉取",
    h404.S.bundleSettingsStatus === "unavailable"
    && h404.headEls.some((e) => e.id === "pmo-style-hide-native")
    && h404.S.bundleSettingsError === "");
  ps404.unmount();
  h404.client.dispose();
}

// =====================================================================
// 3. P1-11 (Client half): optimisticResetRatio 在 sources.thresholdRatio==='panel'
//    且无 fallbackRatio / fallback.thresholdRatio 时返回 NaN，不误吞拖回 factory default 的滑块
// =====================================================================
{
  const posts = [];
  const pendingPosts = [];
  const snapInit = makeBundleSnap({ planMode: true });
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
  const resetBtns = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "重置");
  const sliders = h.react.findAll(tree, (n) => n.type === "input" && n.props.type === "range");

  // 3a. p-panel-only（source='panel' 且无 fallbackRatio/fallback）：重置在途期间拖到出厂默认 25% 绝不被吞掉！
  resetBtns[0].props.onClick();
  sliders[0].props.onChange({ target: { value: "25" } });
  sliders[0].props.onPointerUp();
  await flushMicrotasks();
  pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit });
  await flushMicrotasks();
  ok("P1-11(panel无fallback): 重置在途期间将滑块拖到 factory default 25% 正常发出 POST（不被误判无变化）",
    posts.length === 2
    && posts[0].context?.presets?.["p-panel-only"]?.reset === true
    && posts[1].context?.presets?.["p-panel-only"]?.thresholdRatio === 0.25,
    posts);
  while (pendingPosts.length) { pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit }); await flushMicrotasks(); }

  // 3b. p-fallback-obj（带 fallback.thresholdRatio=0.42）：重置在途拖到 42% 去重，拖到出厂默认 25% 正常发 POST
  posts.length = 0;
  resetBtns[1].props.onClick();
  sliders[1].props.onChange({ target: { value: "42" } });
  sliders[1].props.onPointerUp(); // 命中 fallback.thresholdRatio=0.42 去重
  sliders[1].props.onChange({ target: { value: "25" } });
  sliders[1].props.onPointerUp(); // 不同于 0.42，正常入队
  await flushMicrotasks();
  pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit });
  await flushMicrotasks();
  ok("P1-11(fallback对象): 读取 preset.fallback.thresholdRatio=0.42，42% 去重且 25% 不被误去重",
    posts.length === 2
    && posts[0].context?.presets?.["p-fallback-obj"]?.reset === true
    && posts[1].context?.presets?.["p-fallback-obj"]?.thresholdRatio === 0.25,
    posts);
  while (pendingPosts.length) { pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit }); await flushMicrotasks(); }

  // 3c. resetAll 对无 fallback 的 panel 预设在途期间拖到 25% 同样不误吞
  posts.length = 0;
  tree = ps.render();
  const resetAllBtn = h.react.findAll(tree, (n) => n.type === "button" && h.react.textOf(n) === "全部恢复默认")[0];
  const slidersAll = h.react.findAll(tree, (n) => n.type === "input" && n.props.type === "range");
  resetAllBtn.props.onClick();
  slidersAll[0].props.onChange({ target: { value: "25" } });
  slidersAll[0].props.onPointerUp();
  await flushMicrotasks();
  pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit });
  await flushMicrotasks();
  ok("P1-11(resetAll无fallback): resetAll 在途期间对 panel 预设拖回 25% 正常发出 POST",
    posts.length === 2
    && posts[0].context?.resetAll === true
    && posts[1].context?.presets?.["p-panel-only"]?.thresholdRatio === 0.25,
    posts);
  while (pendingPosts.length) { pendingPosts.shift().resolve({ ok: true, status: 200, json: async () => snapInit }); await flushMicrotasks(); }

  ps.unmount();
  h.client.dispose();
}

// =====================================================================
// 4. P1-12: pullOne / schedulePoll / visWakeListener 跨生命周期 runGen 隔离与 cleanupActiveResources
// =====================================================================
{
  // 4a. 生命周期 1 的在途 pullOne 被重入 apply() 中止：绝不能污染生命周期 2 的 S.error，也不复活 window.__pmoPoll
  let fetchReqs = [];
  const h = createHarness({
    bundled: false,
    fetchImpl: (url, opts) => new Promise((resolve, reject) => {
      fetchReqs.push({ url: String(url), signal: opts && opts.signal, resolve, reject });
    }),
  });
  const pane = makePaneDom("s-gen");
  h.setQueryHosts([pane.host]);
  h.apply();
  const entry = h.react.mount(h.client.__Entry);
  const t0 = entry.render();
  t0.props.ref(pane.root);
  entry.runEffects();
  await flushMicrotasks();

  // 触发一次生命周期 1 的 schedulePoll 定时器，使 pull().then(reschedule, reschedule) 在途
  const pollTimerGen1 = h.timers.filter((t) => !t.cleared && t.ms === 5000).at(-1);
  ok("P1-12(setup): 生命周期 1 已注册 5000ms 轮询并有在途 pull", !!pollTimerGen1 && fetchReqs.length >= 1);
  pollTimerGen1.fn();
  const gen1Reqs = fetchReqs.slice();

  // 未经 dispose 直接重入 apply()：中止旧控制器、清 poll、递增 lifecycleGen/globalGen、重置 pullSeqByKey
  h.apply();
  // 手动让旧请求的 Promise 既 reject 又模拟迟到 resolve（确认双路径都不污染新生命周期）
  gen1Reqs[0].reject(new Error("aborted-from-gen1"));
  if (gen1Reqs[1]) {
    gen1Reqs[1].resolve({
      ok: true, status: 200,
      json: async () => ({ ok: true, tier: "assess", scope: "always", max: true, autoApprove: true, phase: "planning", native: true, indicator: "planning", settings: { source: "session", default: { tier: "assess", scope: "always", max: true, autoApprove: true } } }),
    });
  }
  await flushMicrotasks();
  ok("P1-12(重入隔离): 旧生命周期中止与迟到响应不污染 S.error、不覆写状态、不复活 window.__pmoPoll",
    h.S.error === ""
    && h.S.tier === "off"
    && h.S.gTier === "off"
    && h.win.__pmoPoll === null,
    { error: h.S.error, tier: h.S.tier, gTier: h.S.gTier, poll: h.win.__pmoPoll });

  // 4b. visWakeListener 在途期间重入 apply()，旧 visWake 的 pull 完成后绝不复活新周期的 window.__pmoPoll
  const hVis = createHarness({
    bundled: false,
    fetchImpl: () => new Promise((resolve) => {
      fetchReqs.push({ resolve });
    }),
  });
  fetchReqs = [];
  hVis.apply();
  const eVis = hVis.react.mount(hVis.client.__Entry);
  eVis.render();
  eVis.runEffects();
  hVis.doc.hidden = false;
  hVis.emitDoc("visibilitychange");
  const visReq = fetchReqs.at(-1);
  hVis.apply(); // 重入：此时尚未再次 loadState()，window.__pmoPoll === null
  visReq.resolve({ ok: true, status: 200, json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }) });
  await flushMicrotasks();
  ok("P1-12(visWake隔离): 旧生命周期 visibilitychange 触发的 pull 完成后不复活新周期 window.__pmoPoll",
    hVis.win.__pmoPoll === null && hVis.S.gTier === "off",
    { poll: hVis.win.__pmoPoll, gTier: hVis.S.gTier });

  entry.unmount();
  h.client.dispose();
  eVis.unmount();
  hVis.client.dispose();
}

// =====================================================================
// 5. P2-11 (a-e): 分屏 / 原位切换 / 容器替换 / 草稿与会话互切全覆盖
// =====================================================================
{
  const observed = [];
  class TrackingMO {
    constructor(cb) { this.cb = cb; this.disconnected = false; }
    observe(target, opts) { observed.push({ mo: this, target, opts }); }
    disconnect() { this.disconnected = true; }
  }
  const payloads = {
    "sess-replaced": { ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "armed", settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } },
    "sess-shared": { ok: true, tier: "assess", scope: "always", max: true, autoApprove: false, phase: "planning", native: true, indicator: "planning", settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } },
    "sess-other": { ok: true, tier: "light", scope: "first", max: false, autoApprove: true, phase: "executing", native: false, indicator: "executing", settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } },
    "sess-B": { ok: true, tier: "light", scope: "always", max: false, autoApprove: false, phase: "planning", native: true, indicator: "planning", settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } },
  };
  const h = createHarness({
    bundled: false,
    withBody: true,
    mutationObserver: TrackingMO,
    fetchImpl: async (url) => {
      const u = new URL(url, "http://127.0.0.1:3081");
      if (u.pathname === "/api/plan-mode/state") {
        const sid = u.searchParams.get("session") || "";
        const data = payloads[sid] || { ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } };
        return { ok: true, status: 200, json: async () => data };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    },
  });
  h.apply();

  function mountEntryWithDom(pane) {
    const inst = h.react.mount(h.client.__Entry);
    const renderAndBind = () => {
      const tree = inst.render();
      if (tree) {
        tree.props.ref(pane.root);
        const btnNode = h.react.findAll(tree, (n) => n.type === "button")[0];
        if (btnNode && typeof btnNode.props.ref === "function") btnNode.props.ref(pane.btn);
      }
      return tree;
    };
    renderAndBind();
    inst.runEffects();
    return {
      inst,
      render: renderAndBind,
      btn: () => h.react.findAll(renderAndBind(), (n) => n.type === "button")[0],
      click() {
        const b = this.btn();
        b.props.onClick({ stopPropagation() {}, detail: 1, currentTarget: pane.btn });
        renderAndBind();
        inst.runEffects();
      },
      unmount() { inst.unmount(); },
    };
  }

  // (a) 容器替换后点击 Entry 打开面板：prevSidRef 已同步，re-render+effect 后绝不立刻闪关！
  const paneRep = makePaneDom("", 100);
  const eRep = mountEntryWithDom(paneRep);
  ok("P2-11(a MO childList): MutationObserver 在 document.body 启用 childList:true 以感知容器替换",
    observed.length >= 1 && observed[0].opts.childList === true && observed[0].opts.subtree === true,
    observed[0]?.opts);
  // 模拟容器直接被替换为 sess-replaced（MO 尚未回调即点击按钮）
  paneRep.setSid("sess-replaced");
  eRep.click();
  await flushMicrotasks();
  ok("P2-11(a 容器替换后点击): onClick 同步 prevSidRef 后面板保持打开不闪关",
    h.S.open === true && h.S.panelSid === "sess-replaced" && h.S.panelOwnerId > 0,
    { open: h.S.open, panelSid: h.S.panelSid, ownerId: h.S.panelOwnerId });
  eRep.unmount();

  // (b) 同会话分屏：Pane A 与 Pane B 都在 sess-shared，Pane A 打开面板后，Pane B 切到 sess-other
  const paneA = makePaneDom("sess-shared", 120);
  const paneB = makePaneDom("sess-shared", 720);
  h.setQueryHosts([paneA.host, paneB.host]);
  const eA = mountEntryWithDom(paneA);
  const eB = mountEntryWithDom(paneB);
  await flushMicrotasks();

  eA.click(); // Pane A 打开面板
  await flushMicrotasks();
  const ownerA = h.S.panelOwnerId;
  const btnAOpen = eA.btn();
  const btnBClosed = eB.btn();
  ok("P2-11(e 同会话高亮隔离): Pane A 打开面板时仅 Pane A data-open='true'，同会话 Pane B 为 'false'",
    ownerA > 0
    && btnAOpen.props["data-open"] === "true" && btnAOpen.props["aria-expanded"] === "true"
    && btnBClosed.props["data-open"] === "false" && btnBClosed.props["aria-expanded"] === "false",
    { ownerA, a: btnAOpen.props["data-open"], b: btnBClosed.props["data-open"] });

  // Pane B 原位切换到 sess-other
  paneB.setSid("sess-other");
  const moB = observed.at(-1).mo;
  moB.cb();
  eB.render();
  eB.inst.runEffects();
  await flushMicrotasks();
  ok("P2-11(b 同会话分屏隔离): Pane B 切走不关闭 Pane A 的面板、不覆写 S.sid/S.tier，且 Pane B 独立更新 S.by['sess-other']",
    h.S.open === true
    && h.S.panelOwnerId === ownerA
    && h.S.panelSid === "sess-shared"
    && h.S.sid === "sess-shared"
    && h.S.tier === "assess"
    && h.S.by["sess-other"]?.tier === "light",
    { open: h.S.open, owner: h.S.panelOwnerId, panelSid: h.S.panelSid, sid: h.S.sid, tier: h.S.tier, other: h.S.by["sess-other"]?.tier });

  // (c) Pane A 瞬时 DOM 脱离（root.isConnected=false）触发 checkSession()：忽略，绝不清空 Pane A！
  const moA = observed[observed.length - 2].mo;
  paneA.setConnected(false);
  moA.cb();
  ok("P2-11(c 瞬时脱树守卫): !root.isConnected 时 checkSession 直接返回，不关闭/清空 Pane A",
    h.S.open === true && h.S.panelSid === "sess-shared" && h.S.sid === "sess-shared" && h.S.panelOwnerId === ownerA,
    { open: h.S.open, panelSid: h.S.panelSid, sid: h.S.sid });
  paneA.setConnected(true);

  // (e) 会话面板打开时点击空白草稿 Entry -> 直接切到草稿面板而非关闭；反之点击会话 Entry -> 直接切回会话面板
  const paneDraft = makePaneDom("", 920);
  const eDraft = mountEntryWithDom(paneDraft);
  eDraft.click();
  await flushMicrotasks();
  const ownerDraft = h.S.panelOwnerId;
  ok("P2-11(e 会话->草稿切换): 会话面板打开时点击草稿 Entry 切换至草稿面板且仅草稿按钮高亮",
    h.S.open === true
    && h.S.panelSid === ""
    && h.S.sid === null
    && ownerDraft > 0 && ownerDraft !== ownerA
    && eDraft.btn().props["data-open"] === "true"
    && eA.btn().props["data-open"] === "false",
    { open: h.S.open, panelSid: h.S.panelSid, sid: h.S.sid, ownerDraft, ownerA });

  // (d) Pane A (eDraft) 打开在草稿（!S.panelSid）时，Pane B 切换会话到 sess-B -> 绝不劫持草稿面板或 S.sid！
  paneB.setSid("sess-B");
  moB.cb();
  eB.render();
  eB.inst.runEffects();
  await flushMicrotasks();
  ok("P2-11(d 草稿防劫持): 草稿面板打开时 Pane B 切到 sess-B 并拉取完成，绝不关闭草稿面板或劫持 S.sid",
    h.S.open === true
    && h.S.panelOwnerId === ownerDraft
    && h.S.panelSid === ""
    && h.S.sid === null
    && h.S.by["sess-B"]?.tier === "light",
    { open: h.S.open, owner: h.S.panelOwnerId, panelSid: h.S.panelSid, sid: h.S.sid, bTier: h.S.by["sess-B"]?.tier });

  // (e) 草稿面板打开时点击会话 Entry A -> 切换至会话 A 面板而非关闭；再点会话 Entry A 才关闭
  eA.click();
  await flushMicrotasks();
  ok("P2-11(e 草稿->会话切换): 草稿面板打开时点击会话 Entry 切换至会话面板且仅会话按钮高亮",
    h.S.open === true
    && h.S.panelSid === "sess-shared"
    && h.S.panelOwnerId === ownerA
    && eA.btn().props["data-open"] === "true"
    && eDraft.btn().props["data-open"] === "false",
    { open: h.S.open, panelSid: h.S.panelSid, owner: h.S.panelOwnerId });

  eA.click(); // 再次点击同一拥有者 -> 关闭
  ok("P2-11(e 同按钮再点关闭): 再次点击当前拥有面板的 Entry 正常关闭并清零 panelOwnerId",
    h.S.open === false && h.S.panelSid === "" && h.S.panelOwnerId === 0,
    { open: h.S.open, panelSid: h.S.panelSid, owner: h.S.panelOwnerId });

  eDraft.unmount();
  eB.unmount();
  eA.unmount();
  h.client.dispose();
}

// =====================================================================
// 6. P2-12: 全局 GET（sid===''）不把服务端 lastSession 的 phase/indicator 串到空白草稿
// =====================================================================
{
  const h = createHarness({
    bundled: false,
    fetchImpl: async (url) => {
      const u = new URL(url, "http://127.0.0.1:3081");
      if (u.pathname === "/api/plan-mode/state") {
        const sid = u.searchParams.get("session");
        if (!sid) {
          // 模拟服务端全局 GET 返回 lastSession 的活跃状态
          return {
            ok: true, status: 200,
            json: async () => ({
              ok: true, tier: "light", scope: "auto", max: false, autoApprove: false,
              phase: "planning", native: true, indicator: "planning",
              settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } },
            }),
          };
        }
        return {
          ok: true, status: 200,
          json: async () => ({
            ok: true, tier: "light", scope: "auto", max: false, autoApprove: false,
            phase: "executing", native: false, indicator: "executing",
            settings: { source: "session", default: { tier: "light", scope: "auto", max: false, autoApprove: false } },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ ok: false }) };
    },
  });
  h.apply();

  // 空白草稿 Entry 挂载并执行全局 GET
  const draftPane = makePaneDom("", 150);
  const draftEntry = h.react.mount(h.client.__Entry);
  let draftTree = draftEntry.render();
  draftTree.props.ref(draftPane.root);
  draftEntry.runEffects();
  await flushMicrotasks();

  draftTree = draftEntry.render();
  const draftBtn = h.react.findAll(draftTree, (n) => n.type === "button")[0];
  const draftText = h.react.textOf(draftBtn);
  ok("P2-12(全局GET不串草稿): 服务端全局 GET 带 lastSession planning/native，空白草稿仍保持 idle 且不显示「计划中」",
    h.S.gTier === "light"
    && h.S.phase === "idle" && h.S.native === false && h.S.indicator === null
    && draftBtn.props["data-phase"] === "idle"
    && draftBtn.props["data-labelled"] === "false"
    && !draftText.includes("计划中") && !draftText.includes("执行中"),
    { S: { gTier: h.S.gTier, phase: h.S.phase, native: h.S.native, ind: h.S.indicator }, btn: draftBtn.props, draftText });

  // 即使 S.phase/S.indicator 处于活跃态，viewForSession("") 仍隔离返回 idle
  h.S.phase = "executing";
  h.S.indicator = "executing";
  h.S.native = true;
  const blankView = h.client.__viewForSession("");
  ok("P2-12(viewForSession空串): 无论 S 当前态为何，viewForSession('') 恒返回 idle/非native/null",
    blankView.phase === "idle" && blankView.native === false && blankView.indicator === null && blankView.tier === "light",
    blankView);

  // 同屏另一活跃会话正常展示 executing，空白草稿不受影响
  await h.client.__pull("sess-busy");
  const busyView = h.client.__viewForSession("sess-busy");
  ok("P2-12(活跃会话独立): 指定 session 的拉取正常呈现 executing，不串染空白草稿",
    busyView.phase === "executing" && busyView.indicator === "executing"
    && h.client.__viewForSession("").phase === "idle",
    { busy: busyView, blank: h.client.__viewForSession("") });

  draftEntry.unmount();
  h.client.dispose();
}

// =====================================================================
// 7. P3-10: 暗色模式悬停/对比度修复 + 交互控件 :focus-visible 键盘焦点外框
// =====================================================================
{
  const h = createHarness({ bundled: false });
  const css = h.client.__css;

  const darkHoverContrastTargets = [
    ".pmo-label:hover",
    ".pmo-aa:hover",
    ".pmo-aa[data-on='true']",
    ".pmo-segbtn",
    ".pmo-set-tab-count",
  ];
  const beforeExplicit = css.slice(0, css.indexOf("[data-theme='dark'] .pmo-panel"));
  const mediaDarkLines = beforeExplicit.split("\n").filter((line) => line.startsWith("@media (prefers-color-scheme:dark)"));
  const missingMediaDark = darkHoverContrastTargets.filter((sel) => !mediaDarkLines.some((blk) => blk.includes(sel)));
  const missingDataDark = darkHoverContrastTargets.filter((sel) => !css.includes("[data-theme='dark'] " + sel));
  const missingDotDark = darkHoverContrastTargets.filter((sel) => !css.includes(".dark " + sel));
  const missingDsDark = darkHoverContrastTargets.filter((sel) => !css.includes("body[data-ds-dark-theme] " + sel));
  const missingDataLight = darkHoverContrastTargets.filter((sel) => !css.includes("[data-theme='light'] " + sel));

  ok("P3-10 / M-02(暗色对比度与悬停): @media(dark) / [data-theme='dark'] / .dark / body[data-ds-dark-theme] / [data-theme='light'] 均覆盖关键交互选择器",
    missingMediaDark.length === 0 && missingDataDark.length === 0 && missingDotDark.length === 0 && missingDsDark.length === 0 && missingDataLight.length === 0,
    { missingMediaDark, missingDataDark, missingDotDark, missingDsDark, missingDataLight });

  // M-02 + L-05: 4 象限主题组合（OS浅/深 × 宿主浅/深，含真实 DSH 0.4 design-platform.css token + 裸环境兜底）WCAG AA 对比度 ≥ 4.5:1
  {
    const DSH_LIGHT_TOKENS = {
      "--dsw-alias-bg-base": "rgb(255, 255, 255)",
      "--dsw-alias-bg-layer-1": "rgb(255, 255, 255)",
      "--dsw-alias-bg-layer-2": "rgb(255, 255, 255)",
      "--dsw-alias-bg-module-platform": "rgb(245, 246, 247)",
      "--dsw-alias-bg-overlay": "rgb(233, 236, 242)",
      "--dsw-alias-border-l2": "rgba(0, 0, 0, 0.1)",
      "--dsw-alias-button-elevated-fill": "rgb(255, 255, 255)",
      "--dsw-alias-interactive-bg-hover": "rgba(38, 49, 72, 0.06)",
      "--dsw-alias-label-primary": "rgb(15, 17, 21)",
      "--dsw-alias-label-secondary": "rgb(97, 102, 107)",
      "--dsw-alias-state-error-primary": "rgb(236, 19, 19)",
    };
    const DSH_DARK_TOKENS = {
      "--dsw-alias-bg-base": "rgb(21, 21, 23)",
      "--dsw-alias-bg-layer-1": "rgb(35, 35, 36)",
      "--dsw-alias-bg-layer-2": "rgb(44, 44, 46)",
      "--dsw-alias-bg-module-platform": "rgb(53, 54, 56)",
      "--dsw-alias-bg-overlay": "rgb(97, 102, 107)",
      "--dsw-alias-border-l2": "rgba(255, 255, 255, 0.12)",
      "--dsw-alias-button-elevated-fill": "rgb(67, 69, 74)",
      "--dsw-alias-interactive-bg-hover": "rgba(255, 255, 255, 0.08)",
      "--dsw-alias-label-primary": "rgb(249, 250, 251)",
      "--dsw-alias-label-secondary": "rgb(207, 211, 214)",
      "--dsw-alias-state-error-primary": "rgb(242, 90, 90)",
    };

    function resolveCssVar(val, tokens) {
      let cur = val.trim();
      for (let guard = 0; guard < 8 && cur.includes("var("); guard++) {
        const idx = cur.indexOf("var(");
        let depth = 0, end = -1, comma = -1;
        for (let i = idx + 4; i < cur.length; i++) {
          const ch = cur[i];
          if (ch === "(") depth++;
          else if (ch === ")") {
            if (depth === 0) { end = i; break; }
            depth--;
          } else if (ch === "," && depth === 0 && comma < 0) comma = i;
        }
        if (end < 0) break;
        const name = (comma < 0 ? cur.slice(idx + 4, end) : cur.slice(idx + 4, comma)).trim();
        const fb = comma < 0 ? "" : cur.slice(comma + 1, end).trim();
        const rep = Object.prototype.hasOwnProperty.call(tokens, name) ? tokens[name] : fb;
        cur = cur.slice(0, idx) + rep + cur.slice(end + 1);
      }
      return cur.trim();
    }
    function parseRgba(s) {
      const mHex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
      if (mHex) {
        const hex = mHex[1].length === 3 ? mHex[1].split("").map((c) => c + c).join("") : mHex[1];
        return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1];
      }
      const mRgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*\.?\d+))?\s*\)$/i.exec(s);
      if (mRgb) return [+mRgb[1], +mRgb[2], +mRgb[3], mRgb[4] === undefined ? 1 : +mRgb[4]];
      return null;
    }
    function blendOver(fgRgba, bgRgb) {
      const a = fgRgba[3];
      return [
        fgRgba[0] * a + bgRgb[0] * (1 - a),
        fgRgba[1] * a + bgRgb[1] * (1 - a),
        fgRgba[2] * a + bgRgb[2] * (1 - a),
      ];
    }
    function resolveColor(colorStr, currentColorRgb, backdropRgb) {
      if (!colorStr) return null;
      const s = colorStr.trim();
      const mix = /^color-mix\(\s*in\s+srgb\s*,\s*currentColor\s+(\d+(?:\.\d+)?)%\s*,\s*transparent\s*\)$/i.exec(s);
      if (mix && currentColorRgb) {
        const alpha = parseFloat(mix[1]) / 100;
        return blendOver([currentColorRgb[0], currentColorRgb[1], currentColorRgb[2], alpha], backdropRgb);
      }
      const rgba = parseRgba(s);
      if (!rgba) return null;
      return rgba[3] < 1 ? blendOver(rgba, backdropRgb) : [rgba[0], rgba[1], rgba[2]];
    }
    function contrastRatio(fgStr, bgStr, currentColorRgb = null, backdropRgb = null) {
      const baseBg = backdropRgb || (parseRgba(bgStr) ? parseRgba(bgStr).slice(0, 3) : null);
      if (!baseBg) return 0;
      const bg = resolveColor(bgStr, currentColorRgb, baseBg);
      if (!bg) return 0;
      const fg = resolveColor(fgStr, currentColorRgb, bg);
      if (!fg) return 0;
      const lum = (rgb) => rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      }).reduce((a, b, i) => a + b * [0.2126, 0.7152, 0.0722][i], 0);
      const l1 = lum(fg), l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    function parseRules(cssText, osDark) {
      const rules = [];
      for (const rawLine of cssText.split("\n")) {
        let line = rawLine.trim();
        if (!line || line.startsWith("@keyframes") || line.startsWith("@media (max-width") || line.startsWith("@media (prefers-reduced-motion")) continue;
        if (line.startsWith("@media (prefers-color-scheme:dark){")) {
          if (!osDark) continue;
          line = line.slice("@media (prefers-color-scheme:dark){".length, -1);
        }
        const re = /([^{}]+)\{([^{}]+)\}/g;
        let m;
        while ((m = re.exec(line)) !== null) {
          const decls = {};
          for (const part of m[2].split(";")) {
            const c = part.indexOf(":");
            if (c > 0) decls[part.slice(0, c).trim()] = part.slice(c + 1).trim();
          }
          for (const sel of m[1].split(",")) rules.push({ sel: sel.trim(), decls });
        }
      }
      return rules;
    }
    function selectorMatchesEnv(sel, target, env) {
      if (sel === target) return { match: true, spec: 10 };
      if (env.dsDark && sel === "body[data-ds-dark-theme] " + target) return { match: true, spec: 21 };
      if (env.themeAttr === "dark" && sel === "[data-theme='dark'] " + target) return { match: true, spec: 20 };
      if (env.themeAttr === "light" && sel === "[data-theme='light'] " + target) return { match: true, spec: 20 };
      if (env.dsThemeSource === "light" && !env.dsDark && sel === "html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) " + target) return { match: true, spec: 32 };
      return { match: false, spec: 0 };
    }
    function computeProps(target, env) {
      const rules = parseRules(css, env.osDark);
      const best = {};
      rules.forEach((r, order) => {
        const res = selectorMatchesEnv(r.sel, target, env);
        if (!res.match) return;
        for (const [k, v] of Object.entries(r.decls)) {
          if (!best[k] || res.spec >= best[k].spec) best[k] = { spec: res.spec, order, v };
        }
      });
      const out = {};
      for (const [k, item] of Object.entries(best)) out[k] = resolveCssVar(item.v, env.tokens);
      return out;
    }

    const scenarios = [
      { name: "OS浅 × 宿主浅(DSH)", osDark: false, dsDark: false, dsThemeSource: "light", tokens: DSH_LIGHT_TOKENS },
      { name: "OS浅 × 宿主深(DSH body[data-ds-dark-theme])", osDark: false, dsDark: true, dsThemeSource: "dark", tokens: DSH_DARK_TOKENS },
      { name: "OS深 × 宿主浅(DSH含theme-source)", osDark: true, dsDark: false, dsThemeSource: "light", tokens: DSH_LIGHT_TOKENS },
      { name: "OS深 × 宿主浅(仅DSH light tokens)", osDark: true, dsDark: false, dsThemeSource: "", tokens: DSH_LIGHT_TOKENS, tokensOnly: true },
      { name: "OS深 × 宿主深(DSH body[data-ds-dark-theme])", osDark: true, dsDark: true, dsThemeSource: "system", tokens: DSH_DARK_TOKENS },
      { name: "OS浅 × 裸环境", osDark: false, dsDark: false, dsThemeSource: "", tokens: {} },
      { name: "OS深 × 裸环境", osDark: true, dsDark: false, dsThemeSource: "", tokens: {} },
    ];
    const failures = [];
    for (const sc of scenarios) {
      const panel = computeProps(".pmo-panel", sc);
      const panelBg = panel.background;
      const panelBgRgb = parseRgba(panelBg).slice(0, 3);
      const panelFgRgb = parseRgba(panel.color).slice(0, 3);
      const cardBgRgb = resolveColor(computeProps(".pmo-ctx-card", sc).background, panelFgRgb, panelBgRgb);
      const tabBarBgRgb = resolveColor(computeProps(".pmo-set-tabs", sc).background, panelFgRgb, panelBgRgb);
      const checks = [
        [".pmo-panel", panel.color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-title", computeProps(".pmo-title", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-kicker", computeProps(".pmo-kicker", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-sub", computeProps(".pmo-sub", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-label", computeProps(".pmo-label", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-label[data-active='true']", computeProps(".pmo-label[data-active='true']", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-rowlbl", computeProps(".pmo-rowlbl", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-ctx-scale(on panel)", computeProps(".pmo-ctx-scale", sc).color, panelBg, panelFgRgb, panelBgRgb],
        [".pmo-ctx-scale(on card)", computeProps(".pmo-ctx-scale", sc).color, "rgba(0,0,0,0)", panelFgRgb, cardBgRgb],
        [".pmo-tasks select", computeProps(".pmo-tasks select", sc).color, computeProps(".pmo-tasks select", sc).background, panelFgRgb, panelBgRgb],
        [".pmo-segbtn[data-active='true']", computeProps(".pmo-segbtn[data-active='true']", sc).color, computeProps(".pmo-segbtn[data-active='true']", sc).background, panelFgRgb, panelBgRgb],
        [".pmo-set-tab[aria-selected='true']", computeProps(".pmo-set-tab[aria-selected='true']", sc).color, computeProps(".pmo-set-tab[aria-selected='true']", sc).background, panelFgRgb, panelBgRgb],
      ];
      // P2-2 [L-05]: 覆盖全部小字/标签/胶囊/phase 按钮（含 alpha 合成背景）在显式 light/dark 与 OS 主题下的对比度 ≥ 4.5:1
      if (!sc.tokensOnly) {
        checks.push([".pmo-err", computeProps(".pmo-err", sc).color, panelBg, panelFgRgb, panelBgRgb]);
        checks.push([".pmo-set-saved", computeProps(".pmo-set-saved", sc).color, panelBg, panelFgRgb, panelBgRgb]);
        checks.push([".pmo-set-link", computeProps(".pmo-set-link", sc).color, panelBg, panelFgRgb, panelBgRgb]);
        for (const phase of ["planning", "executing", "armed", "planned"]) {
          const btnProps = computeProps(`.pmo-btn[data-phase='${phase}']`, sc);
          const btnRgb = parseRgba(btnProps.color).slice(0, 3);
          checks.push([`.pmo-btn[data-phase='${phase}'](base)`, btnProps.color, panelBg, btnRgb, panelBgRgb]);
          checks.push([`.pmo-btn[data-phase='${phase}'](labelled 12%)`, btnProps.color, "color-mix(in srgb,currentColor 12%,transparent)", btnRgb, panelBgRgb]);
          checks.push([`.pmo-btn[data-phase='${phase}'](hover 19%)`, btnProps.color, "color-mix(in srgb,currentColor 19%,transparent)", btnRgb, panelBgRgb]);
        }
        const tabCount = computeProps(".pmo-set-tab-count", sc);
        checks.push([".pmo-set-tab-count(on tab bar)", tabCount.color, tabCount.background, panelFgRgb, tabBarBgRgb]);
        checks.push([".pmo-set-tab-count(on panel)", tabCount.color, tabCount.background, panelFgRgb, panelBgRgb]);
        for (const tone of ["custom", "locked", "active"]) {
          const b = computeProps(`.pmo-ctx-badge[data-tone='${tone}']`, sc);
          checks.push([`.pmo-ctx-badge[data-tone='${tone}'](on panel)`, b.color, b.background, panelFgRgb, panelBgRgb]);
          checks.push([`.pmo-ctx-badge[data-tone='${tone}'](on card)`, b.color, b.background, panelFgRgb, cardBgRgb]);
        }
        const qAct = computeProps(".pmo-ctx-quick[data-active='true']", sc);
        checks.push([".pmo-ctx-quick[data-active='true'](on card)", qAct.color, qAct.background, panelFgRgb, cardBgRgb]);
        const hReady = computeProps(".pmo-health-pill[data-tone='ready']", sc);
        checks.push([".pmo-health-pill[data-tone='ready'](on card)", hReady.color, hReady.background, panelFgRgb, cardBgRgb]);
        const hOk = computeProps(".pmo-health-pill[data-ok='true']", sc);
        checks.push([".pmo-health-pill[data-ok='true'](on card)", hOk.color, hOk.background, panelFgRgb, cardBgRgb]);
        const hActive = computeProps(".pmo-health-pill[data-tone='active']", sc);
        checks.push([".pmo-health-pill[data-tone='active'](on card)", hActive.color, hActive.background, panelFgRgb, cardBgRgb]);
      }
      for (const [el, fg, bg, curRgb, dropRgb] of checks) {
        const ratio = contrastRatio(fg, bg, curRgb, dropRgb);
        if (ratio < 4.5) failures.push(`${sc.name} ${el}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1`);
      }
    }
    ok("M-02 + L-05(4象限 WCAG AA 含合成背景): OS浅/深 × 宿主浅/深全部核心文本、小字、标签、胶囊与 phase 按钮对比度均 ≥ 4.5:1",
      failures.length === 0, failures);
  }

  const focusSelectors = [
    ".pmo-btn:focus-visible",
    ".pmo-label:focus-visible",
    ".pmo-segbtn:focus-visible",
    ".pmo-refresh:focus-visible",
    ".pmo-track:focus-visible",
    ".pmo-switch:focus-visible",
    ".pmo-aa:focus-visible",
    ".pmo-set-tab:focus-visible",
    ".pmo-set-link:focus-visible",
    ".pmo-ctx-quick:focus-visible",
    ".pmo-ctx-advbtn:focus-visible",
    ".pmo-ctx-input:focus-visible",
  ];
  const missingFocus = focusSelectors.filter((sel) => !css.includes(sel));
  const lastMediaDarkIdx = css.lastIndexOf("@media (prefers-color-scheme:dark)");
  const firstExplicitDarkIdx = css.indexOf("[data-theme='dark'] .pmo-panel");
  const firstExplicitLightIdx = css.indexOf("[data-theme='light'] .pmo-panel");
  ok("P3-10(键盘焦点外框与层叠顺序): 全部交互按钮/标签/滑块/开关声明 :focus-visible 且显式主题规则位于 @media(dark) 之后",
    missingFocus.length === 0 && firstExplicitDarkIdx > lastMediaDarkIdx && firstExplicitLightIdx > lastMediaDarkIdx,
    { missingFocus, lastMediaDarkIdx, firstExplicitDarkIdx, firstExplicitLightIdx });
  h.client.dispose();
}

// =====================================================================
// 8. P3-11: Entry 卸载清空 S.sid，防止后续 schedulePoll/stow 把归零状态写回 S.by[oldSid]
// =====================================================================
{
  const h = createHarness({
    bundled: false,
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({
        ok: true, tier: "assess", scope: "always", max: true, autoApprove: false,
        phase: "planning", native: true, indicator: "planning",
        settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } },
      }),
    }),
  });
  h.apply();
  const pane = makePaneDom("sess-old-keep");
  h.setQueryHosts([pane.host]);
  const entry = h.react.mount(h.client.__Entry);
  const tree = entry.render();
  tree.props.ref(pane.root);
  entry.runEffects();
  await flushMicrotasks();

  ok("P3-11(前置): 活跃会话已拉取为 planning/assess/native",
    h.S.sid === "sess-old-keep" && h.S.phase === "planning" && h.S.by["sess-old-keep"]?.phase === "planning",
    { sid: h.S.sid, phase: h.S.phase, cached: h.S.by["sess-old-keep"] });

  // 卸载 Entry（模拟切到设置页，页面中无会话 DOM）
  h.setQueryHosts([]);
  entry.unmount();
  ok("P3-11(卸载清理): 卸载后 S.sid 已清空为 null 且 S.by['sess-old-keep'] 完整保留 planning/native",
    h.S.sid === null
    && h.S.phase === "idle" && h.S.native === false && h.S.indicator === null
    && h.S.by["sess-old-keep"]?.phase === "planning"
    && h.S.by["sess-old-keep"]?.native === true
    && h.S.by["sess-old-keep"]?.indicator === "planning"
    && h.S.by["sess-old-keep"]?.tier === "assess",
    { sid: h.S.sid, phase: h.S.phase, cached: h.S.by["sess-old-keep"] });

  // 触发轮询定时器及切到新会话，验证绝不再回写污染 S.by["sess-old-keep"]
  const activePoll = h.timers.filter((t) => !t.cleared && (t.ms === 500 || t.ms === 5000)).at(-1);
  if (activePoll) activePoll.fn();
  await flushMicrotasks();
  await h.client.__pull("sess-brand-new");
  ok("P3-11(后续stow不污染): 后续轮询与拉取新会话后 S.by['sess-old-keep'] 仍完整保留 planning/native/assess",
    h.S.by["sess-old-keep"]?.phase === "planning"
    && h.S.by["sess-old-keep"]?.native === true
    && h.S.by["sess-old-keep"]?.indicator === "planning"
    && h.S.by["sess-old-keep"]?.tier === "assess",
    h.S.by["sess-old-keep"]);
  h.client.dispose();
}

// =====================================================================
// 9. P3-12: efficiencyView 缺失 runtime.compaction.sources 时安全渲染不抛 TypeError
// =====================================================================
{
  let reportPayload = {
    ok: true,
    session: "rep-nosrc",
    usage: { reported: true, total: 12000, input: 8000, output: 4000, cacheRate: 0.75, missing: 0 },
    stats: {
      calls: 5, timed: true, toolMs: 1200, steps: 3, retries: 0, ptcRuns: 1, ptcActions: 2,
      failures: 0, ptcFailures: 0, repeatedFailures: 0, ptcResetPairs: 0, redeclarations: 0,
      compactions: 0, compactionErrors: 0, repeatReads: 0, postCompactionReads: 0, prunes: 0, rereads: 0,
    },
    runtime: {
      preset: "flash-lean-ptc-v3-5",
      ptcMode: "persistent-in-memory",
      plan: { tier: "light", source: "session", autoApprove: false },
      tools: { glob: "native", grep: "patched", runCode: true, flBash: true },
      components: { promptCache: true, aliases: true, deliveryGateEnabled: false },
      // 故意缺失 sources
      compaction: { auto: true, thresholdRatio: 0.35, retainTokens: 20000, live: true },
    },
    acceptance: { source: "plan", rows: [], truncated: false },
  };
  const h = createHarness({
    bundled: false,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => reportPayload }),
  });
  h.apply();
  const rep = h.react.mount(h.client.__SessionReport, { sid: "rep-nosrc", page: "efficiency" });
  rep.render();
  rep.runEffects();
  await flushMicrotasks();

  let threw = false;
  let renderedText = "";
  try {
    renderedText = h.react.textOf(rep.render());
  } catch (e) {
    threw = true;
  }
  ok("P3-12(缺失sources): runtime.compaction.sources 缺失时不抛异常且以「未知」兜底不出现 undefined",
    !threw
    && renderedText.includes("自动压缩")
    && renderedText.includes("0.35 · 未知")
    && renderedText.includes("20000 · 未知")
    && !renderedText.includes("undefined"),
    { threw, snippet: renderedText.slice(renderedText.indexOf("自动压缩")) });
  rep.unmount();

  reportPayload.runtime.compaction = { live: true, retainRatio: 0.16, sources: { retainRatio: "host" } };
  const byRatio = h.react.mount(h.client.__SessionReport, { sid: "rep-nosrc", page: "efficiency" });
  byRatio.render();
  byRatio.runEffects();
  await flushMicrotasks();
  const ratioText = h.react.textOf(byRatio.render());
  ok("效率页按宿主实际比例显示保留策略", ratioText.includes("16% · 宿主") && !ratioText.includes("保留 tokens"));
  byRatio.unmount();

  // 含未知 source 键时同样安全兜底
  reportPayload = {
    ...reportPayload,
    runtime: {
      ...reportPayload.runtime,
      compaction: { auto: true, thresholdRatio: 0.4, retainTokens: 10000, live: true, sources: { auto: "future-layer", thresholdRatio: "panel" } },
    },
  };
  const rep2 = h.react.mount(h.client.__SessionReport, { sid: "rep-nosrc", page: "efficiency" });
  rep2.render();
  rep2.runEffects();
  await flushMicrotasks();
  const txt2 = h.react.textOf(rep2.render());
  ok("P3-12(部分/未知sources): 已知来源正常展示「面板设置」，未知或缺失键安全回退「未知」",
    txt2.includes("开 · 未知") && txt2.includes("0.4 · 面板设置") && txt2.includes("10000 · 未知") && !txt2.includes("undefined"),
    txt2.slice(txt2.indexOf("自动压缩")));
  rep2.unmount();
  h.client.dispose();
}

console.log(`audit14-client: passed ${passed}, failed ${failed}`);
if (failed > 0) process.exit(1);
