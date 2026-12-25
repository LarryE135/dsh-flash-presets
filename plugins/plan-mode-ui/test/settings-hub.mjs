// 可扩展设置中心（PlanSettings / ContextTab / RuntimeTab）与独立降级回归测试。
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + JSON.stringify(extra))); failed += 1; }
  else console.log("✓ " + name);
}

// 轻量无依赖 React 桩：支持 createElement / Fragment / useState / useEffect / useRef，用于直接断言 DOM 树结构与交互
function createMiniReact() {
  const Fragment = Symbol("Fragment");
  let hookIdx = 0;
  let hookStore = [];
  let effects = [];
  let onUpdate = null;

  function useState(initial) {
    const store = hookStore;
    const i = hookIdx++;
    if (!(i in store)) store[i] = typeof initial === "function" ? initial() : initial;
    const set = (next) => {
      const val = typeof next === "function" ? next(store[i]) : next;
      if (!Object.is(val, store[i])) {
        store[i] = val;
        if (onUpdate) onUpdate();
      }
    };
    return [store[i], set];
  }
  function useRef(initial) {
    const i = hookIdx++;
    if (!(i in hookStore)) hookStore[i] = { current: initial };
    return hookStore[i];
  }
  function useEffect(fn) {
    effects.push(fn);
  }
  function createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) };
  }
  function renderComponent(Comp, props = {}, stateMap = new Map(), keyPath = "root") {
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
    effects: () => effects.slice(),
    render: (Comp, stateMap = new Map()) => { effects = []; return { tree: renderComponent(Comp, {}, stateMap, "root"), stateMap, runEffects: () => effects.forEach((f) => { try { f(); } catch {} }) }; },
    findAll,
    textOf,
    setOnUpdate: (fn) => { onUpdate = fn; },
  };
}

let settingsMode = "404";
let postedBodies = [];
let mockBundleSnapshot = {
  ok: true,
  schemaVersion: 1,
  version: "0.4.3",
  capabilities: { planMode: true, context: true, runtime: true },
  context: {
    limits: { ratioMin: 0.10, ratioMax: 0.95, ratioStep: 0.01, retainMin: 0, retainMax: 500000 },
    envLocks: { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] },
    presets: [
      {
        id: "flash-lean-ptc-v3-5", name: "精简·混合 v3.5", role: "效率优先",
        defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
        effective: { auto: true, thresholdRatio: 0.25, retainTokens: 20000, mode: "eager" },
        sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" },
        override: null, modified: false,
      },
      {
        id: "flash-lean-ptc-v3-5-balance", name: "精简·混合 v3.5 balance", role: "复杂长任务",
        defaults: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 },
        effective: { auto: true, thresholdRatio: 0.35, retainTokens: 20000, mode: "custom" },
        sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" },
        override: null, modified: false,
      },
    ],
    updatedAt: null,
  },
  runtime: {
    features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: "mounted" },
    deliveryGateEnabled: false,
    preferFlBash: true,
    flBashPlatform: true,
    modifiedFilesCount: 0,
    legacyOverridesCount: 0,
  },
  liveSync: { activeAgents: 1, syncedAgents: 1, readOnlyAgents: 0 },
};

let loadedMod = null;
globalThis.window = {
  __ModuleLoader__: { load: (m) => { loadedMod = m; } },
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
};
globalThis.document = {
  hidden: false,
  querySelectorAll: () => [],
  getElementById: () => null,
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url, "http://127.0.0.1:3081");
  if (u.pathname === "/api/plan-mode/state") {
    return { ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) };
  }
  if (u.pathname === "/api/flash-presets/core") {
    if (settingsMode === "404") return { ok: false, status: 404, json: async () => ({ ok: false }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, core: { version: "0.4.3", installed: true, active: true, mode: "patched", targets: ["glob", "grep"], scopes: 1 } }) };
  }
  if (u.pathname === "/api/flash-presets/settings") {
    if (settingsMode === "404") return { ok: false, status: 404, json: async () => ({ ok: false }) };
    if (settingsMode === "403") return { ok: false, status: 403, json: async () => ({ ok: false, message: "forbidden" }) };
    if ((init.method || "GET") === "POST") {
      const parsed = JSON.parse(init.body || "{}");
      postedBodies.push(parsed);
      const next = structuredClone(mockBundleSnapshot);
      if (parsed.context?.resetAll) {
        next.context.presets.forEach((p) => { p.effective = { ...p.defaults, mode: "eager" }; p.modified = false; p.override = null; p.sources = { auto: "default", thresholdRatio: "default", retainTokens: "default" }; });
      } else if (parsed.context?.presets) {
        for (const [id, op] of Object.entries(parsed.context.presets)) {
          const target = next.context.presets.find((p) => p.id === id);
          if (!target) continue;
          if (op.reset) {
            target.effective = { ...target.defaults, mode: "eager" };
            target.modified = false;
            target.override = null;
            target.sources = { auto: "default", thresholdRatio: "default", retainTokens: "default" };
          } else {
            if (typeof op.thresholdRatio === "number") { target.effective.thresholdRatio = op.thresholdRatio; target.sources.thresholdRatio = "panel"; }
            if (typeof op.auto === "boolean") { target.effective.auto = op.auto; target.sources.auto = "panel"; }
            if (typeof op.retainTokens === "number") { target.effective.retainTokens = op.retainTokens; target.sources.retainTokens = "panel"; }
            target.modified = true;
          }
        }
      }
      mockBundleSnapshot = next;
      return { ok: true, status: 200, json: async () => next };
    }
    return { ok: true, status: 200, json: async () => mockBundleSnapshot };
  }
  return { ok: false, status: 404, json: async () => ({ ok: false }) };
};

// 1. 独立版 plugins/plan-mode-ui/lib/client.js：侧栏标签保持「计划模式」，404 优雅降级
const mini = createMiniReact();
await import(pathToFileURL(join(HERE, "..", "lib", "client.js")).href + "?hub1=" + Date.now());
const standalone = loadedMod.factory(() => mini.React);
const registeredStandalone = [];
standalone.apply({
  slots: {
    inject: (_name, fn) => fn(),
    register: (meta, comp) => { registeredStandalone.push({ meta, comp }); },
  },
});
const standaloneSec = registeredStandalone.find((r) => r.meta.name === "settings.section");
ok("独立版 client.js 侧栏标签默认保持「计划模式」", standaloneSec && standaloneSec.meta.label() === "计划模式", standaloneSec?.meta?.label?.());
ok("resolveSettingsTabs(null) 仅保留计划模式单页", JSON.stringify(standalone.__resolveSettingsTabs(null).map((t) => t.id)) === '["plan"]');
await standalone.__fetchBundleSettings();
ok("独立版遇 /api/flash-presets/settings 404 静默降级为 unavailable 且无报错",
  standalone.__debug.bundleSettingsStatus === "unavailable" && standalone.__debug.bundleSettingsError === "");
{
  const r0 = mini.render(standalone.__PlanSettings);
  const tabs = mini.findAll(r0.tree, (n) => n.props && n.props.role === "tablist");
  const title = mini.findAll(r0.tree, (n) => n.props && n.props.className === "pmo-set-title");
  ok("独立版降级渲染单页计划模式且不展示多 Tab 栏", tabs.length === 0 && mini.textOf(title) === "计划模式");
}
standalone.dispose();

// 2. 组合包版 lib/client.js：侧栏标签升级「Flash 预设」，展开三分区工作台与每预设独立滑块
settingsMode = "ok";
const mini2 = createMiniReact();
await import(pathToFileURL(join(HERE, "..", "..", "..", "lib", "client.js")).href + "?hub2=" + Date.now());
const bundled = loadedMod.factory(() => mini2.React);
const registeredBundle = [];
bundled.apply({
  slots: {
    inject: (_name, fn) => fn(),
    register: (meta, comp) => { registeredBundle.push({ meta, comp }); },
  },
});
const bundleSec = registeredBundle.find((r) => r.meta.name === "settings.section");
ok("组合包版 lib/client.js 侧栏标签升级为「Flash 预设」", bundleSec && bundleSec.meta.label() === "Flash 预设", bundleSec?.meta?.label?.());
await bundled.__fetchBundleSettings();
ok("组合包拉取设置成功并解析 3 个可扩展分区",
  bundled.__debug.bundleSettingsStatus === "ready"
  && JSON.stringify(bundled.__resolveSettingsTabs(bundled.__debug.bundleSettings.capabilities).map((t) => t.id)) === '["plan","context","runtime"]');

// 渲染完整工作台并切换至「上下文管理」与「组件与扩展」
{
  const sm = new Map();
  let cur = mini2.render(bundled.__PlanSettings, sm);
  const titleNode = mini2.findAll(cur.tree, (n) => n.props && n.props.className === "pmo-set-title");
  const tabBtns = mini2.findAll(cur.tree, (n) => n.props && n.props.role === "tab");
  ok("组合包设置页标题为「Flash 预设」且渲染 3 个 Tab（含预设数角标）",
    mini2.textOf(titleNode) === "Flash 预设"
    && tabBtns.length === 3
    && mini2.textOf(tabBtns[1]).includes("上下文管理") && mini2.textOf(tabBtns[1]).includes("2"));

  // 切到「上下文管理」Tab
  tabBtns[1].props.onClick();
  cur = mini2.render(bundled.__PlanSettings, sm);
  const sliders = mini2.findAll(cur.tree, (n) => n.type === "input" && n.props && n.props.type === "range");
  ok("上下文管理页为每个预设渲染独立滑块（10%–95%，步长 1%）",
    sliders.length === 2
    && sliders[0].props.min === 10 && sliders[0].props.max === 95 && sliders[0].props.step === 1 && sliders[0].props.value === 25
    && sliders[1].props.value === 35);

  // 滑块拖动松手：pointerup + mouseup + blur 连续触发只应发一次 POST（防重复提交）
  postedBodies = [];
  sliders[0].props.onChange({ target: { value: "62" } });
  sliders[0].props.onPointerUp();
  sliders[0].props.onMouseUp();
  sliders[0].props.onBlur();
  await new Promise((r) => setTimeout(r, 15));
  ok("滑块松手连续触发 pointerup/mouseup/blur 仅提交 1 次 POST",
    postedBodies.length === 1 && postedBodies[0].context?.presets?.["flash-lean-ptc-v3-5"]?.thresholdRatio === 0.62,
    postedBodies);

  // 点击第一张卡的快捷按钮「保守 90%」，验证 POST 仅修改该预设
  postedBodies = [];
  cur = mini2.render(bundled.__PlanSettings, sm);
  const quick90 = mini2.findAll(cur.tree, (n) => n.type === "button" && n.props && n.props.className === "pmo-ctx-quick" && mini2.textOf(n) === "保守 90%")[0];
  quick90.props.onClick();
  await new Promise((r) => setTimeout(r, 15));
  ok("点击快捷档位精确写入对应预设并更新热同步提示",
    postedBodies.length === 1
    && postedBodies[0].context?.presets?.["flash-lean-ptc-v3-5"]?.thresholdRatio === 0.9
    && bundled.__debug.bundleSaveNote.includes("同步到 1 个活跃对话"),
    { postedBodies, note: bundled.__debug.bundleSaveNote });

  // 展开「高级参数」验证 retainTokens 档位按钮
  cur = mini2.render(bundled.__PlanSettings, sm);
  const advBtn = mini2.findAll(cur.tree, (n) => n.type === "button" && n.props && n.props.className === "pmo-ctx-advbtn")[0];
  advBtn.props.onClick();
  cur = mini2.render(bundled.__PlanSettings, sm);
  const advBox = mini2.findAll(cur.tree, (n) => n.props && n.props.className === "pmo-ctx-adv");
  ok("展开高级参数展示 retainTokens 保留预算控制项", advBox.length === 1 && mini2.textOf(advBox[0]).includes("retainTokens") && mini2.textOf(advBox[0]).includes("40K"));

  // 动态扩展性：后端返回 3 个预设 + 环境变量锁定时，UI 自动渲染 3 根滑块并置灰锁定项 + 提示条
  mockBundleSnapshot.context.presets.push({
    id: "flash-future-v4", name: "未来预设 v4", role: "实验",
    defaults: { auto: true, thresholdRatio: 0.55, retainTokens: 20000 },
    effective: { auto: true, thresholdRatio: 0.90, retainTokens: 20000, mode: "late" },
    sources: { auto: "default", thresholdRatio: "env", retainTokens: "default" },
    override: null, modified: false,
  });
  mockBundleSnapshot.context.envLocks = { any: true, auto: false, thresholdRatio: true, retainTokens: false, vars: [{ name: "DSH_FLASH_PRESETS_COMPACTION_RATIO", value: "0.9" }] };
  await bundled.__fetchBundleSettings();
  cur = mini2.render(bundled.__PlanSettings, sm);
  const sliders3 = mini2.findAll(cur.tree, (n) => n.type === "input" && n.props && n.props.type === "range");
  const banner = mini2.findAll(cur.tree, (n) => n.props && n.props.className === "pmo-set-banner");
  ok("动态适配多预设列表且环境变量锁定时展示提示条并置灰滑块",
    sliders3.length === 3 && sliders3.every((s) => s.props.disabled === true)
    && banner.length === 1 && mini2.textOf(banner[0]).includes("DSH_FLASH_PRESETS_COMPACTION_RATIO=0.9"));

  // 切到「组件与扩展」Tab
  const tabsNow = mini2.findAll(cur.tree, (n) => n.props && n.props.role === "tab");
  tabsNow[2].props.onClick();
  cur = mini2.render(bundled.__PlanSettings, sm);
  const rtText = mini2.textOf(cur.tree);
  ok("组件与扩展页承接运行状态、Shell 隔离、前缀缓存/别名、交付门及扩展说明",
    rtText.includes("run_code 只读并发优化")
    && rtText.includes("Windows Shell 隔离")
    && rtText.includes("前缀缓存稳定器")
    && rtText.includes("交付门")
    && rtText.includes("统一注册表"));
}

// 3. formatLiveSyncNote 与错误处理
ok("formatLiveSyncNote 区分热同步 / 只读 / 默认新建",
  bundled.__formatLiveSyncNote({ syncedAgents: 2, readOnlyAgents: 0 }).includes("2 个活跃对话")
  && bundled.__formatLiveSyncNote({ syncedAgents: 0, readOnlyAgents: 1 }).includes("重启后生效")
  && bundled.__formatLiveSyncNote(null).includes("新建对话即生效"));

settingsMode = "403";
const errRes = await bundled.__saveBundleSettings({ context: { resetAll: true } });
ok("POST 遇 403 拒绝时记录错误状态而不静默成功",
  errRes.ok === false && bundled.__debug.bundleSaveState === "error" && bundled.__debug.bundleSettingsError.length > 0);

// #155: rendering other tabs must not trigger monitoring. Opening resources
// samples only the selected task and cleanup cancels the outstanding read.
{
  const original = globalThis.fetch;
  const requests = [], sid = "long-task";
  let confirmations = 0;
  window.confirm = () => ++confirmations > 1;
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, json: async () => ({ ok: true, session: sid, tasks: [{
      id: "id1", summary: "make", elapsedMs: 15200, idleMs: 5000, timeoutMs: 120000, stdoutBytes: 8,
      stderrBytes: 2, stdout: "<b>test</b>", stderr: "!!",
      processes: [{ pid: 123, name: "make.exe", depth: 0, memoryMiB: 8, cpuSeconds: 1.2 }],
    }] }) };
  };
  const page = () => bundled.__SessionPages({ sid, children: "plan" });
  const view = () => bundled.__MonitorView({ sid });
  const state = new Map(), render = () => mini2.render(view, state).tree;
  ok("没有长任务时隐藏监控页", !mini2.textOf(mini2.render(page).tree).includes("监控"));
  bundled.__debug.by[sid] = { longTasks: 1 };
  ok("监控角标不触发查询", mini2.textOf(mini2.render(page).tree).includes("监控 1") && !requests.length);
  render();
  const cleanup = mini2.effects()[0]();
  await new Promise(resolve => setImmediate(resolve));
  const first = render();
  ok("仅获取日志，文本保留，运行时间与静默时间分开", /monitor\?session=long-task$/.test(requests[0].url)
    && mini2.textOf(first).includes("<b>test</b>") && mini2.textOf(first).includes("15 秒 / 120 秒")
    && mini2.textOf(first).includes("5 秒") && !mini2.textOf(first).includes("make.exe"));
  const btn = (tree, label) => mini2.findAll(tree, n => n.type === "button" && mini2.textOf(n) === label)[0];
  btn(first, "查看进程树").props.onClick();
  cleanup();
  const tree = render();
  const dispose = mini2.effects()[0]();
  ok("切换资源视图取消旧请求，只采样所选进程树", requests[0].init.signal.aborted &&
    requests[1].url.endsWith("&processes=id1") && mini2.textOf(tree).includes("make.exe"));
  btn(tree, "中止任务").props.onClick();
  ok("拒绝中止确认时不发请求", requests.length === 2);
  btn(tree, "中止任务").props.onClick();
  const stop = requests[2];
  ok("确认中止锁定会话及任务，带宿主请求头", stop.init.method === "POST" &&
    stop.url.endsWith("/abort?session=long-task") && JSON.parse(stop.init.body).taskId === "id1" &&
    stop.init.headers["x-plan-mode-client"] === "1");
  dispose();
  ok("退出监控页时中止请求", requests[1].init.signal.aborted);
  globalThis.fetch = original;
}

bundled.dispose();
ok("dispose 清理组合包设置状态", bundled.__debug.bundleSettings === null && bundled.__debug.bundleSettingsStatus === "idle");

if (failed > 0) {
  console.error("settings-hub failed:", failed);
  process.exit(1);
}
console.log("✓ settings-hub 全部通过");
