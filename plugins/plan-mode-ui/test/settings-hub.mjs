// 可扩展设置中心（PlanSettings / ContextTab / RuntimeTab）与独立降级回归测试。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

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

// 请求完成后切换语言：按当前语言重绘既有错误和保存提示，不再次发起请求。
{
  const render = createMiniReact();
  const mod = loadedMod.factory(() => render.React);
  let active = "ru", count = 0;
  const original = globalThis.fetch;
  mod.apply({ locale: { getLocale: () => ({ active }) }, slots: { inject: (_n, fn) => fn(), register: () => () => {} } });
  const text = () => render.textOf(render.render(mod.__PlanSettings).tree);
  try {
    globalThis.fetch = async () => {
      count++;
      return { ok: false, status: 400, json: async () => ({ ok: false, message: "unsupported field: my.key" }) };
    };
    await mod.__fetchBundleSettings();
    ok("俄语设置加载失败时显示翻译和字段名", text().includes("Неподдерживаемое поле: my.key"));
    active = "en";
    ok("切到英语后已有加载错误立即更新", text().includes("Unsupported field: my.key") && count === 1);
    await mod.__saveBundleSettings({ context: { resetAll: true } });
    active = "zh";
    ok("切回中文后已缓存的写入错误也更新", text().includes("不支持的字段：my.key") && count === 2);
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => mockBundleSnapshot });
    await mod.__saveBundleSettings({ context: { resetAll: true } });
    mod.__debug.settingsTab = "context";
    active = "en";
    ok("保存成功后切换语言仍显示原同步数", text().includes("Saved and synced to 1 active chats"));
    mod.__debug.settingsTab = "plan";
    for (const [status, en, zh] of [
      [401, "host login session expired", "宿主登录态失效"],
      [403, "request rejected by host origin", "请求被宿主来源或权限策略拒绝"],
      [503, "host authentication service unavailable", "宿主认证服务不可用"],
    ]) {
      globalThis.fetch = async () => ({ ok: false, status, json: async () => ({}) });
      active = "en";
      mod.__commit({ tier: "light" }, "global");
      await new Promise((resolve) => setImmediate(resolve));
      const english = text();
      active = "zh";
      const chinese = text();
      ok("全局写入 " + status + " 的鉴权提示随语言切换且只显示一次前缀",
        english.includes(status + ": " + en) && chinese.includes(status + "：" + zh)
        && chinese.split("设置未生效：").length === 2, { english, chinese });
    }
  } finally {
    mod.dispose();
    globalThis.fetch = original;
  }
}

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
  bundled.__debug.gTier = "off";
  bundled.__debug.gAutoApprove = true;
  cur = mini2.render(bundled.__PlanSettings, sm);
  const auto = mini2.findAll(cur.tree, n => n.props?.["aria-label"] === "自动批准")[0];
  ok("PLAN-17 全局档位关闭后仍能撤销自动批准，并说明单独启用计划的对话会继承开关",
    auto?.props.disabled === false && auto.props["aria-checked"] === "true"
    && mini2.textOf(cur.tree).includes("单独启用计划的对话仍可继承此开关"));
  bundled.__debug.gAutoApprove = false;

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
  const retainInput = () => mini2.findAll(mini2.render(bundled.__PlanSettings, sm).tree,
    n => n.type === "input" && n.props?.type === "number" && n.props["aria-label"]?.includes("retainTokens"))[0];
  postedBodies = [];
  for (const value of ["0", "23456", "500000", "", "-1", "1.5", "500001"]) {
    retainInput().props.onBlur({ currentTarget: { value } });
    await new Promise(r => setImmediate(r));
  }
  ok("PLAN-24 可设置零、非快捷值和上限，忽略空值、非整数与越界值",
    postedBodies.map(p => p.context.presets["flash-lean-ptc-v3-5"].retainTokens).join() === "0,23456,500000", postedBodies);
  mockBundleSnapshot.context.envLocks.retainTokens = true;
  await bundled.__fetchBundleSettings();
  const locked = retainInput();
  locked.props.onBlur({ currentTarget: { value: "1234" } });
  await new Promise(r => setImmediate(r));
  ok("PLAN-24 环境锁生效时不能通过数字输入覆盖", locked.props.disabled && postedBodies.length === 3);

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

// 3. formatLiveSyncNote 与 M-03 只读宿主实态展示、错误处理
ok("formatLiveSyncNote 区分热同步 / 只读 / 默认提示（M-03 准确文案）",
  bundled.__formatLiveSyncNote({ syncedAgents: 2, readOnlyAgents: 0 }).includes("2 个活跃对话")
  && bundled.__formatLiveSyncNote({ syncedAgents: 0, readOnlyAgents: 1 }).includes("当前宿主配置只读，需重启 DSH 或重载预设后生效")
  && bundled.__formatLiveSyncNote({ syncedAgents: 0, readOnlyAgents: 0, readonly: true }).includes("当前宿主配置只读，需重启 DSH 或重载预设后生效")
  && bundled.__formatLiveSyncNote(null).includes("重启 DSH 或重载预设后生效"));

// M-03：当宿主 compaction 配置只读且与已保存设置不一致时，ContextTab 清晰区分「已保存设置」与「宿主当前实际生效值」
{
  const prevSnap = mockBundleSnapshot;
  mockBundleSnapshot = structuredClone(mockBundleSnapshot);
  mockBundleSnapshot.context.envLocks = { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] };
  mockBundleSnapshot.context.presets[0].effective = { auto: true, thresholdRatio: 0.65, retainTokens: 40000, mode: "custom" };
  mockBundleSnapshot.context.presets[0].modified = true;
  mockBundleSnapshot.context.presets[0].live = {
    readonly: true, auto: true, thresholdRatio: 0.25, retainTokens: 20000, matchesSaved: false, agents: 1,
  };
  mockBundleSnapshot.liveSync = { activeAgents: 1, syncedAgents: 0, readOnlyAgents: 1, readonly: true, presets: { "flash-lean-ptc-v3-5": mockBundleSnapshot.context.presets[0].live } };
  mockBundleSnapshot.runtime.compactionSync = { readonly: true, activeAgents: 1, readOnlyAgents: 1, presets: mockBundleSnapshot.liveSync.presets };
  await bundled.__fetchBundleSettings();
  const smRo = new Map();
  bundled.__debug.settingsTab = "context";
  const roTree = mini2.render(bundled.__PlanSettings, smRo).tree;
  const roText = mini2.textOf(roTree);
  ok("M-03: 只读宿主配置漂移时展示只读提示条、待重启徽章、已保存设置与宿主当前实际生效值",
    roText.includes("当前宿主压缩配置只读")
    && roText.includes("待重启生效")
    && roText.includes("已保存设置")
    && roText.includes("宿主当前实际生效值：25%")
    && roText.includes("重启 DSH 或重载预设后生效"),
    roText.slice(0, 400));
  mockBundleSnapshot = prevSnap;
}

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

// 4. Module 4 审计回归（直接测试源码 plugins/plan-mode-ui/lib/client.js：P1-7..P3-15）
{
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevMO = globalThis.MutationObserver;
  try {
    let mod4 = null;
    const fakeTimers = [];
    const docEventMap = new Map();
    const headEls = [];
    let hiddenFlag = false;
    globalThis.window = {
      innerWidth: 1280,
      innerHeight: 800,
      __ModuleLoader__: { load: (m) => { mod4 = m; } },
      setTimeout: (fn, ms) => { const t = { id: fakeTimers.length + 1, fn, ms, cleared: false }; fakeTimers.push(t); return t.id; },
      clearTimeout: (id) => { const t = fakeTimers.find((x) => x.id === id); if (t) t.cleared = true; },
      setInterval: () => 0,
      clearInterval: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      confirm: () => true,
    };
    globalThis.document = {
      get hidden() { return hiddenFlag; },
      activeElement: null,
      head: {
        appendChild(el) {
          el.parentNode = {
            removeChild(node) {
              const i = headEls.indexOf(node);
              if (i >= 0) headEls.splice(i, 1);
            },
          };
          headEls.push(el);
        },
      },
      createElement: (tag) => ({ tag, id: "", textContent: "", parentNode: null }),
      getElementById: (id) => headEls.find((e) => e.id === id) || null,
      querySelectorAll: (sel) => (sel.includes("pmo-style") ? headEls.slice() : []),
      addEventListener: (ev, fn) => { docEventMap.set(ev, (docEventMap.get(ev) || []).concat(fn)); },
      removeEventListener: (ev, fn) => { docEventMap.set(ev, (docEventMap.get(ev) || []).filter((f) => f !== fn)); },
    };
    const emitDoc = (ev) => { for (const fn of (docEventMap.get(ev) || []).slice()) fn(); };

    await import(pathToFileURL(join(HERE, "..", "lib", "client.js")).href + "?m4=" + Date.now());
    const mini4 = createMiniReact();
    const m4 = mod4.factory(() => mini4.React);
    const S4 = m4.__debug;

    // 4a. P1-7: apply(ctx) 绑定 Cordis ctx.effect 生命周期，含热重载代数隔离与 ctx.on("dispose") 兜底
    {
      const effectDisposers = [];
      const noopSlots = { inject: (_n, fn) => fn(), register: () => () => {} };
      m4.apply({ slots: noopSlots, effect: (fn) => { effectDisposers.push(fn()); } });
      ok("P1-7: apply 注入主样式与独立 hide-native 样式表",
        headEls.some((e) => e.id.startsWith("pmo-style-v")) && headEls.some((e) => e.id === "pmo-style-hide-native"));
      // 第二次 apply（模拟热重载）：旧 effect disposer 延迟触发不得销毁新实例
      m4.apply({ slots: noopSlots, effect: (fn) => { effectDisposers.push(fn()); } });
      effectDisposers[0]();
      ok("P1-7: 热重载后旧代次 onDispose 不误杀新实例样式",
        headEls.some((e) => e.id === "pmo-style-hide-native"));
      effectDisposers[1]();
      ok("P1-7: 当前代次 ctx.effect 清理回调调用 dispose 并移除全部样式表",
        headEls.length === 0 && S4.loaded === false);

      // 无 ctx.effect 时兜底 ctx.on("dispose", ...)
      const onHandlers = [];
      m4.apply({ slots: noopSlots, on: (ev, fn) => { if (ev === "dispose") onHandlers.push(fn); } });
      ok("P1-7: 无 ctx.effect 时通过 ctx.on('dispose') 登记清理", onHandlers.length === 1 && headEls.length === 2);
      onHandlers[0]();
      ok("P1-7: ctx.on('dispose') 触发清理并移除样式表", headEls.length === 0);
    }

    // 4b. P1-8: saveBundleSettings 并发快照不丢失、部分失败不被后续成功吞掉、GET/POST 重挂竞争序列化
    {
      const noopSlots = { inject: (_n, fn) => fn(), register: () => () => {} };
      m4.apply({ slots: noopSlots });
      const mkSnap = (rA, rB) => ({
        ok: true, schemaVersion: 1, version: "0.4.3",
        capabilities: { planMode: true, context: true, runtime: true },
        context: {
          limits: { ratioMin: 0.10, ratioMax: 0.95, ratioStep: 0.01, retainMin: 0, retainMax: 500000 },
          envLocks: { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] },
          presets: [
            { id: "p-a", name: "Preset A", defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: rA, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" }, modified: rA !== 0.25 },
            { id: "p-b", name: "Preset B", defaults: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: rB, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "panel", retainTokens: "default" }, modified: rB !== 0.35 },
          ],
        },
        runtime: { features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: "mounted" } },
        liveSync: { activeAgents: 1, syncedAgents: 1, readOnlyAgents: 0 },
      });

      // 场景 1: POST A 失败 + 并发 POST B 成功 → B 快照必须生效，且 A 的错误不得被绿色已保存掩盖
      let postIdx = 0;
      const pendingPosts = [];
      globalThis.fetch = (url, init = {}) => {
        if ((init.method || "GET") === "POST") {
          const i = postIdx++;
          return new Promise((resolve) => pendingPosts.push({ i, body: JSON.parse(init.body), resolve }));
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => mkSnap(0.25, 0.55) });
      };
      const pFailA = m4.__saveBundleSettings({ context: { presets: { "p-a": { thresholdRatio: 0.40 } } } });
      const pOkB = m4.__saveBundleSettings({ context: { presets: { "p-b": { thresholdRatio: 0.55 } } } });
      await new Promise((r) => setImmediate(r));
      pendingPosts[0].resolve({ ok: false, status: 400, json: async () => ({ ok: false, message: "p-a 写入失败" }) });
      await pFailA;
      await new Promise((r) => setImmediate(r));
      pendingPosts[1].resolve({ ok: true, status: 200, json: async () => mkSnap(0.25, 0.55) });
      await pOkB;
      ok("P1-8: A 失败 + B 成功时 B 快照落盘且保留 A 的错误（不弹绿色已保存）",
        S4.bundleSettings?.context?.presets?.[1]?.effective?.thresholdRatio === 0.55
        && S4.bundleSettingsError.includes("p-a 写入失败")
        && S4.bundleSaveState === "error",
        { err: S4.bundleSettingsError, state: S4.bundleSaveState });

      // 重试 p-a 成功 → 错误清除且显示已保存
      const pRetryA = m4.__saveBundleSettings({ context: { presets: { "p-a": { thresholdRatio: 0.42 } } } });
      await new Promise((r) => setImmediate(r));
      pendingPosts[2].resolve({ ok: true, status: 200, json: async () => mkSnap(0.42, 0.55) });
      await pRetryA;
      ok("P1-8: 重试失败项 p-a 成功后清除错误并进入 saved",
        S4.bundleSettingsError === "" && S4.bundleSaveState === "saved"
        && S4.bundleSettings?.context?.presets?.[0]?.effective?.thresholdRatio === 0.42);

      // 场景 2: POST A 成功 + 并发 POST B 失败 → A 快照绝不因 gen !== bundleSettingsGen 被丢弃
      const pOkA2 = m4.__saveBundleSettings({ context: { presets: { "p-a": { thresholdRatio: 0.61 } } } });
      const pFailB2 = m4.__saveBundleSettings({ context: { presets: { "p-b": { thresholdRatio: 0.77 } } } });
      await new Promise((r) => setImmediate(r));
      pendingPosts[3].resolve({ ok: true, status: 200, json: async () => mkSnap(0.61, 0.55) });
      await pOkA2;
      await new Promise((r) => setImmediate(r));
      pendingPosts[4].resolve({ ok: false, status: 500, json: async () => ({ ok: false, message: "p-b 500" }) });
      await pFailB2;
      ok("P1-8: 先发 A 成功、后发 B 失败时保留 A 已落盘快照 0.61 并报告 B 错误",
        S4.bundleSettings?.context?.presets?.[0]?.effective?.thresholdRatio === 0.61
        && S4.bundleSettingsError.includes("p-b 500"));
      const pOtherField = m4.__saveBundleSettings({ context: { presets: { "p-b": { retainTokens: 12345 } } } });
      await new Promise(r => setImmediate(r));
      pendingPosts[5].resolve({ ok: true, status: 200, json: async () => mkSnap(0.61, 0.55) });
      await pOtherField;
      ok("PLAN-18 同一预设的保留量保存成功，仍显示阈值写入失败",
        S4.bundleSettingsError.includes("p-b 500") && S4.bundleSaveState === "error");

      // 场景 3: POST 在途期间重挂触发 GET → GET 排在 POST 之后且不丢弃 POST 快照
      const events = [];
      let releaseInFlightPost;
      globalThis.fetch = (_url, init = {}) => {
        const m = init.method || "GET";
        events.push(m);
        if (m === "POST") {
          return new Promise((resolve) => {
            releaseInFlightPost = () => resolve({ ok: true, status: 200, json: async () => mkSnap(0.80, 0.55) });
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => mkSnap(0.80, 0.55) });
      };
      const pReset = m4.__saveBundleSettings({ context: { resetAll: true } });
      const pRemountGet = m4.__fetchBundleSettings();
      await new Promise((r) => setImmediate(r));
      ok("P1-8: POST 在途期间调用 fetchBundleSettings 不会抢跑发 GET", events.length === 1 && events[0] === "POST", events);
      releaseInFlightPost();
      await Promise.all([pReset, pRemountGet]);
      ok("P1-8: POST 完成后串行执行 GET，最终状态为 0.80 且错误清零",
        events.join(",") === "POST,GET"
        && S4.bundleSettings?.context?.presets?.[0]?.effective?.thresholdRatio === 0.80
        && S4.bundleSettingsError === "");

      // 场景 4: GET 先发、POST 后发且先落盘 → 迟到的旧 GET 响应不得覆写新 POST 状态
      let releaseStaleGet;
      globalThis.fetch = (_url, init = {}) => {
        if ((init.method || "GET") === "GET") {
          return new Promise((resolve) => {
            releaseStaleGet = () => resolve({ ok: true, status: 200, json: async () => mkSnap(0.25, 0.35) });
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => mkSnap(0.88, 0.35) });
      };
      const pOldGet = m4.__fetchBundleSettings();
      await new Promise((r) => setImmediate(r));
      const pNewPost = m4.__saveBundleSettings({ context: { presets: { "p-a": { thresholdRatio: 0.88 } } } });
      await pNewPost;
      releaseStaleGet();
      await pOldGet;
      ok("P1-8: 迟到的旧 GET 不覆写后发 POST 的 0.88 新状态",
        S4.bundleSettings?.context?.presets?.[0]?.effective?.thresholdRatio === 0.88);
    }

    // 4c. P2-17: ContextTab 回拉撤销不被误判丢弃 & 切页卸载刷新脏滑块
    {
      const postsCtx = [];
      const pendingCtx = [];
      const baseBundle = {
        ok: true, schemaVersion: 1, version: "0.4.3",
        capabilities: { planMode: true, context: true, runtime: true },
        context: {
          limits: { ratioMin: 0.10, ratioMax: 0.95, ratioStep: 0.01, retainMin: 0, retainMax: 500000 },
          envLocks: { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] },
          presets: [
            { id: "p-undo", name: "Undo Preset", defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, effective: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 }, sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" }, modified: false },
          ],
        },
        runtime: { features: {} },
      };
      globalThis.fetch = (_url, init = {}) => {
        if ((init.method || "GET") === "POST") {
          const body = JSON.parse(init.body);
          postsCtx.push(body);
          return new Promise((resolve) => pendingCtx.push({ body, resolve }));
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => baseBundle });
      };
      S4.bundleSettings = baseBundle;
      S4.bundleSettingsStatus = "ready";
      S4.settingsTab = "context";
      const smCtx = new Map();
      const renderCtx = () => mini4.render(m4.__PlanSettings, smCtx);
      const r1 = renderCtx();
      const ctxEffects = mini4.effects();
      const ctxCleanups = ctxEffects.map((f) => { try { return f(); } catch { return null; } });
      const slider = mini4.findAll(r1.tree, (n) => n.type === "input" && n.props && n.props.type === "range")[0];
      // 从 25% 拖到 62% 松手（POST #1 在途，此时 prop 仍为 25%），立刻拉回 25% 松手
      slider.props.onChange({ target: { value: "62" } });
      slider.props.onPointerUp();
      slider.props.onChange({ target: { value: "25" } });
      slider.props.onPointerUp();
      await new Promise((r) => setImmediate(r));
      pendingCtx[0].resolve({ ok: true, status: 200, json: async () => baseBundle });
      await new Promise((r) => setImmediate(r));
      if (pendingCtx[1]) pendingCtx[1].resolve({ ok: true, status: 200, json: async () => baseBundle });
      await new Promise((r) => setImmediate(r));
      ok("P2-17: 在途 POST 期间滑块回拉到初始值 25% 不被丢弃（依次发出 0.62 与 0.25）",
        postsCtx.length === 2
        && postsCtx[0].context?.presets?.["p-undo"]?.thresholdRatio === 0.62
        && postsCtx[1].context?.presets?.["p-undo"]?.thresholdRatio === 0.25,
        postsCtx);

      // 键盘调整到 77% 后尚未过 240ms 防抖即切页卸载 → 卸载清理自动 flush
      postsCtx.length = 0;
      pendingCtx.length = 0;
      slider.props.onChange({ target: { value: "77" } });
      for (const c of ctxCleanups) { if (typeof c === "function") c(); }
      await new Promise((r) => setImmediate(r));
      if (pendingCtx[0]) pendingCtx[0].resolve({ ok: true, status: 200, json: async () => baseBundle });
      await new Promise((r) => setImmediate(r));
      ok("P2-17: ContextTab 卸载时自动刷新 240ms 防抖内的脏滑块 0.77",
        postsCtx.length === 1 && postsCtx[0].context?.presets?.["p-undo"]?.thresholdRatio === 0.77,
        postsCtx);
    }

    // 4d. P2-15: capabilities.planMode === false 隐藏计划 Tab、恢复原生胶囊、停轮询、Entry/Panel 返回 null、按 Tab 隔离错误
    {
      const noPlanSnap = {
        ok: true, schemaVersion: 1, version: "0.4.3",
        capabilities: { planMode: false, context: true, runtime: true },
        context: { limits: { ratioMin: 0.1, ratioMax: 0.95, ratioStep: 0.01 }, envLocks: { any: false, vars: [] }, presets: [] },
        runtime: { features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: "off" } },
      };
      let planStateHits = 0;
      globalThis.fetch = (url) => {
        if (String(url).includes("/api/plan-mode/state")) { planStateHits += 1; return Promise.resolve({ ok: true, json: async () => ({ ok: true }) }); }
        if (String(url).includes("/api/flash-presets/settings")) return Promise.resolve({ ok: true, status: 200, json: async () => noPlanSnap });
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
      };
      m4.__setNativePlanHidden(true);
      S4.open = true;
      S4.panelSid = "s-dis";
      await m4.__fetchBundleSettings();
      const tabIds = m4.__resolveSettingsTabs(S4.bundleSettings.capabilities).map((t) => t.id);
      const entryDisabled = mini4.render(m4.__Entry).tree;
      const panelDisabled = mini4.render(m4.__Panel).tree;
      await m4.__pull("s-dis");
      ok("P2-15: capabilities.planMode===false 移除 hide-native 样式、停轮询、隐藏 plan Tab、Entry/Panel 返回 null",
        !headEls.some((e) => e.id === "pmo-style-hide-native")
        && JSON.stringify(tabIds) === '["context","runtime"]'
        && entryDisabled === null && panelDisabled === null
        && S4.open === false && planStateHits === 0,
        { headIds: headEls.map((e) => e.id), tabIds, entryDisabled, panelDisabled, planStateHits });

      // 错误文案按激活 Tab 隔离
      S4.error = "PLAN_ERR_ONLY";
      S4.bundleSettingsError = "BUNDLE_ERR_ONLY";
      S4.settingsTab = "context";
      const ctxTabTree = mini4.render(m4.__PlanSettings).tree;
      const ctxErrTxt = mini4.textOf(mini4.findAll(ctxTabTree, (n) => n.props && n.props.className === "pmo-err"));
      ok("P2-15: context Tab 只显示 bundleSettingsError，不混入 plan-mode error",
        ctxErrTxt.includes("BUNDLE_ERR_ONLY") && !ctxErrTxt.includes("PLAN_ERR_ONLY"), ctxErrTxt);

      S4.bundleSettings = { ...noPlanSnap, capabilities: { planMode: true, context: true, runtime: true } };
      S4.settingsTab = "plan";
      const planTabTree = mini4.render(m4.__PlanSettings).tree;
      const planErrTxt = mini4.textOf(mini4.findAll(planTabTree, (n) => n.props && n.props.className === "pmo-err"));
      ok("P2-15: plan Tab 只显示 globalCommitError/error，不混入 bundleSettingsError",
        planErrTxt.includes("PLAN_ERR_ONLY") && !planErrTxt.includes("BUNDLE_ERR_ONLY"), planErrTxt);
      S4.error = "";
      S4.bundleSettingsError = "";
    }

    // 4e. P1-9 & P2-16 & P3-14: MonitorView document.hidden 暂停/恢复、401 停止+重试、500 指数退避、abortError 独立持久、202 6s 解锁与 ANSI/Bidi 清洗
    {
      const sidM = "mon-m4";
      let mode = "ok";
      let pollCount = 0;
      let abortMode = "500";
      const rawTask = {
        id: "t1", summary: "\x1b[31mbuild\x1b[0m \u202Eevil\u202C",
        elapsedMs: 12000, idleMs: 1000, timeoutMs: 60000, stdoutBytes: 20, stderrBytes: 5,
        stdout: "\x1b]0;bad\x07\x1b[32mOK\x1b[0m\x00\tline\n", stderr: "\x1b[31mWARN\x1b[0m\u2066",
      };
      globalThis.fetch = async (url, init = {}) => {
        if (String(url).includes("/abort")) {
          if (abortMode === "500") return { ok: false, status: 500 };
          return { ok: true, status: 202 };
        }
        if (!String(url).includes("/api/flash-presets/monitor")) {
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        pollCount += 1;
        if (mode === "401") return { ok: false, status: 401 };
        if (mode === "500") return { ok: false, status: 500 };
        return { ok: true, status: 200, json: async () => ({ ok: true, session: sidM, tasks: [rawTask] }) };
      };

      // document.hidden === true 时暂停轮询，切回可见立刻恢复，卸载清理 listener
      hiddenFlag = true;
      pollCount = 0;
      const visCountBefore = (docEventMap.get("visibilitychange") || []).length;
      const smM = new Map();
      const renderM = () => mini4.render(() => m4.__MonitorView({ sid: sidM }), smM).tree;
      renderM();
      const cleanupHidden = mini4.effects()[0]();
      const cleanupUnmount = mini4.effects()[3]();
      ok("P1-9: document.hidden===true 时 MonitorView 不发起轮询", pollCount === 0);
      hiddenFlag = false;
      emitDoc("visibilitychange");
      await new Promise((r) => setImmediate(r));
      ok("P1-9: visibilitychange 恢复可见后立刻触发轮询", pollCount === 1, pollCount);
      const renderedClean = renderM();
      const fullTxt = mini4.textOf(renderedClean);
      ok("P3-14: MonitorView 渲染前清洗 ANSI CSI/OSC、C0 控制字符与 Unicode Bidi 覆盖符",
        fullTxt.includes("build evil") && fullTxt.includes("OK\tline") && fullTxt.includes("WARN")
        && !/[\x1b\x00\u202E\u202C\u2066]/.test(fullTxt),
        JSON.stringify(fullTxt));

      // P2-16: stop() 失败写 abortError，后续 poll 成功绝不清除 abortError
      const stopBtn = mini4.findAll(renderedClean, (n) => n.type === "button" && mini4.textOf(n) === "中止任务")[0];
      abortMode = "500";
      stopBtn.props.onClick();
      await new Promise((r) => setImmediate(r));
      // 触发一次成功 poll（通过定时器回调）
      const nextPollTimer = fakeTimers.filter((t) => !t.cleared && t.ms === 1200).at(-1);
      if (nextPollTimer) nextPollTimer.fn();
      await new Promise((r) => setImmediate(r));
      const afterPollTree = renderM();
      ok("P2-16: stop() 报错写入独立 abortError，后续 poll 成功不冲掉 abortError",
        mini4.textOf(afterPollTree).includes("中止请求未确认"), mini4.textOf(afterPollTree));

      // P2-16: 202 Accepted 后 6s 自动解锁 stopping，允许重试
      abortMode = "202";
      const stopBtn2 = mini4.findAll(afterPollTree, (n) => n.type === "button" && mini4.textOf(n) === "中止任务")[0];
      const timersBefore202 = fakeTimers.length;
      stopBtn2.props.onClick();
      await new Promise((r) => setImmediate(r));
      const stoppingTree = renderM();
      const release6s = fakeTimers.slice(timersBefore202).find((t) => !t.cleared && t.ms === 6000);
      ok("P2-16: 202 Accepted 进入中止中并注册 6 秒自动解锁定时器",
        mini4.textOf(stoppingTree).includes("中止中…") && !!release6s);
      release6s.fn();
      const unlockedTree = renderM();
      ok("P2-16: 6 秒后任务仍存活时自动解锁中止按钮供重试",
        mini4.textOf(unlockedTree).includes("中止任务") && !mini4.textOf(unlockedTree).includes("中止中…"));

      // P2-16: 卸载前触发 stop() 后立刻卸载 → aliveRef 拦截后续状态更新且不新增 6s 定时器
      const timersBeforeUnmountStop = fakeTimers.length;
      let releaseSlowAbort;
      const prevMonFetch = globalThis.fetch;
      globalThis.fetch = (url, init) => String(url).includes("/abort")
        ? new Promise((r) => { releaseSlowAbort = () => r({ ok: true, status: 202 }); })
        : prevMonFetch(url, init);
      const stopBtn3 = mini4.findAll(unlockedTree, (n) => n.type === "button" && mini4.textOf(n) === "中止任务")[0];
      stopBtn3.props.onClick();
      cleanupUnmount();
      releaseSlowAbort();
      await new Promise((r) => setImmediate(r));
      const leaked6s = fakeTimers.slice(timersBeforeUnmountStop).filter((t) => !t.cleared && t.ms === 6000);
      ok("P2-16: MonitorView 卸载后在途 stop() 返回不再注册 6s 定时器（aliveRef 守卫）", leaked6s.length === 0);
      globalThis.fetch = prevMonFetch;

      cleanupHidden();
      ok("P1-9: MonitorView 卸载移除 visibilitychange 监听",
        (docEventMap.get("visibilitychange") || []).length === visCountBefore,
        { after: (docEventMap.get("visibilitychange") || []).length, before: visCountBefore });

      // P1-9: 500 瞬态错误采用有界指数退避（2400 -> 4800 -> 9600 -> 10000），成功后复位 1200
      mode = "500";
      const smBackoff = new Map();
      mini4.render(() => m4.__MonitorView({ sid: sidM }), smBackoff);
      const tStart = fakeTimers.length;
      const cleanBackoff = mini4.effects()[0]();
      const delays = [];
      for (let step = 0; step < 4; step++) {
        await new Promise((r) => setImmediate(r));
        const t = fakeTimers.slice(tStart).filter((x) => !x.cleared && x.ms !== 8000).at(-1);
        delays.push(t ? t.ms : -1);
        if (step === 3) mode = "ok";
        if (t) { t.cleared = true; t.fn(); }
      }
      await new Promise((r) => setImmediate(r));
      const tReset = fakeTimers.slice(tStart).filter((x) => !x.cleared && x.ms !== 8000).at(-1);
      cleanBackoff();
      ok("P1-9: 连续 500 瞬态错误按 2400->4800->9600->10000ms 有界指数退避，成功后复位 1200ms",
        JSON.stringify(delays) === "[2400,4800,9600,10000]" && tReset?.ms === 1200,
        { delays, reset: tReset?.ms });

      // P1-9: 401 终态错误停止自动轮询并展示「重试」按钮，点击「重试」可恢复轮询
      mode = "401";
      const sm401 = new Map();
      mini4.render(() => m4.__MonitorView({ sid: sidM }), sm401);
      const t401Start = fakeTimers.length;
      const clean401 = mini4.effects()[0]();
      await new Promise((r) => setImmediate(r));
      const activePollTimers = fakeTimers.slice(t401Start).filter((x) => !x.cleared && x.ms !== 8000);
      const tree401 = mini4.render(() => m4.__MonitorView({ sid: sidM }), sm401).tree;
      const retryBtn = mini4.findAll(tree401, (n) => n.type === "button" && mini4.textOf(n) === "重试")[0];
      ok("P1-9: 401 终态错误停止自动轮询、提示登录并渲染「重试」按钮",
        activePollTimers.length === 0
        && mini4.textOf(tree401).includes("已登录的宿主页面")
        && !!retryBtn,
        { activePollTimers: activePollTimers.length, txt: mini4.textOf(tree401) });
      clean401();
      mode = "ok";
      const beforeRetryPolls = pollCount;
      retryBtn.props.onClick();
      mini4.render(() => m4.__MonitorView({ sid: sidM }), sm401);
      const cleanRetry = mini4.effects()[0]();
      await new Promise((r) => setImmediate(r));
      ok("P1-9: 点击 401 提示旁的「重试」按钮后重新发起轮询并恢复数据",
        pollCount === beforeRetryPolls + 1 && mini4.textOf(mini4.render(() => m4.__MonitorView({ sid: sidM }), sm401).tree).includes("build evil"));
      cleanRetry();
    }

    // 4f. P1-10: fetchWithTimeout 超时恢复与 dispose 中止在途控制器
    {
      let capturedSignal = null;
      globalThis.fetch = (_url, init = {}) => {
        capturedSignal = init.signal || null;
        return new Promise(() => {});
      };
      const tBefore = fakeTimers.length;
      S4.sid = "s-to";
      S4.panelSid = "s-to";
      S4.open = true;
      S4.tier = "off";
      S4.by["s-to"] = { tier: "off", scope: "auto", max: false, autoApprove: false, source: "session", phase: "idle", native: false, indicator: "off", longTasks: 0, fire: "", fires: 0, firesReady: true };
      const pPullTo = m4.__pull("s-to");
      const pullTimer = fakeTimers.slice(tBefore).find((t) => !t.cleared && t.ms === 10000);
      ok("P1-10: pullOne 注册 10000ms 超时与 AbortController signal", !!pullTimer && !!capturedSignal);
      pullTimer.fn();
      await pPullTo;
      ok("P1-10: pullOne 超时后中止信号并报告超时、恢复状态",
        capturedSignal.aborted === true && S4.error === "请求超时", { aborted: capturedSignal.aborted, err: S4.error });

      // commit 15s 超时自动回滚乐观值
      const tBeforeC = fakeTimers.length;
      m4.__commit({ tier: "light" }, "session");
      ok("P1-10: commit 先乐观切换为 light", S4.tier === "light");
      const commitTimer = fakeTimers.slice(tBeforeC).find((t) => !t.cleared && t.ms === 15000);
      commitTimer.fn();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      ok("P1-10: commit 15s 超时后回滚回 off 并写入 commitError",
        S4.tier === "off" && S4.commitError === "请求超时", { tier: S4.tier, err: S4.commitError });

      // 响应头到达后读取正文挂起，同一超时仍须中止请求并让下一笔保存继续。
      const beforeBody = fakeTimers.length;
      let bodySignal;
      let writes = 0;
      globalThis.fetch = async (_url, init) => {
        if (++writes === 1) {
          bodySignal = init.signal;
          return { ok: true, json: () => new Promise(() => {}) };
        }
        return { ok: true, json: async () => ({ ok: true, capabilities: {} }) };
      };
      const slow = m4.__saveBundleSettings({ context: { resetAll: true } });
      const next = m4.__saveBundleSettings({ context: { resetAll: true } });
      await new Promise(resolve => setImmediate(resolve));
      const bodyTimer = fakeTimers.slice(beforeBody).find(t => !t.cleared && t.ms === 15000);
      ok("响应体未读完时保存超时仍有效", !!bodyTimer);
      if (bodyTimer) {
        bodyTimer.fn();
        ok("正文超时中止后释放保存队列", !(await slow).ok && bodySignal.aborted && (await next).ok && writes === 2);
      }

      // dispose 中止活跃控制器
      let disposeSig = null;
      globalThis.fetch = (_url, init = {}) => { disposeSig = init.signal; return new Promise(() => {}); };
      m4.__fetchWithTimeout("/api/test", {}, 15000).catch(() => {});
      m4.dispose();
      ok("P1-10: dispose() 立即中止所有在途 activeControllers", disposeSig && disposeSig.aborted === true);
    }

    // 4g. P2-18 & P2-19: Entry data-has-tasks/aria-label 与 SPA 原位切换会话（MutationObserver）
    {
      const noopSlots = { inject: (_n, fn) => fn(), register: () => () => {} };
      m4.apply({ slots: noopSlots });
      const pulledSids = [];
      globalThis.fetch = async (url) => {
        const u = new URL(url, "http://127.0.0.1:3081");
        if (u.pathname === "/api/plan-mode/state") {
          pulledSids.push(u.searchParams.get("session") || "");
          return { ok: true, status: 200, json: async () => ({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "off", longTasks: 2, settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) };
        }
        return { ok: false, status: 404, json: async () => ({ ok: false }) };
      };

      const moCallbacks = [];
      let moDisconnected = 0;
      globalThis.MutationObserver = class FakeMO {
        constructor(cb) { this.cb = cb; }
        observe(_el, opts) { moCallbacks.push({ cb: this.cb, opts }); }
        disconnect() { moDisconnected += 1; }
      };

      let curAttrSid = "spa-1";
      const fakeHost = { getAttribute: (k) => (k === "data-conversation-session" ? curAttrSid : null) };
      const fakeRoot = { isConnected: true, closest: (sel) => (sel === "[data-conversation-session]" ? fakeHost : null) };
      const fakeBtn = { isConnected: true, getBoundingClientRect: () => ({ left: 100, top: 600, right: 126, bottom: 626, width: 26, height: 26 }), closest: fakeRoot.closest };
      S4.by["spa-1"] = { tier: "off", scope: "auto", max: false, autoApprove: false, source: "default", phase: "idle", native: false, indicator: "off", longTasks: 2, fire: "", fires: 0, firesReady: true };

      const smE = new Map();
      const rE = mini4.render(m4.__Entry, smE);
      const btnE = mini4.findAll(rE.tree, (n) => n.type === "button")[0];
      rE.tree.props.ref(fakeRoot);
      btnE.props.ref(fakeBtn);
      const cleanupsE = mini4.effects().map((fn) => { try { return fn(); } catch { return null; } });
      const rE2 = mini4.render(m4.__Entry, smE);
      const btnE2 = mini4.findAll(rE2.tree, (n) => n.type === "button")[0];
      ok("P2-18: off 档存在长任务时 Entry 输出 data-has-tasks='true' 且 title/aria-label 含任务数",
        btnE2.props["data-has-tasks"] === "true"
        && btnE2.props["data-labelled"] === "false"
        && btnE2.props["aria-label"].includes("2 个长任务运行中")
        && btnE2.props.title.includes("2 个长任务运行中")
        && m4.__css.includes(".pmo-btn[data-has-tasks='true']{width:auto;min-width:26px;padding:0 6px;gap:4px}"),
        btnE2.props);

      // 打开 Panel 锚定到 spa-1，然后原位修改 data-conversation-session 为 spa-2
      S4.open = true;
      S4.panelSid = "spa-1";
      S4.el = fakeBtn;
      pulledSids.length = 0;
      curAttrSid = "spa-2";
      moCallbacks[moCallbacks.length - 1].cb();
      ok("P2-19: SPA 原位切换 data-conversation-session 立即收起旧 Panel 并拉取新会话 spa-2",
        S4.open === false && S4.panelSid === "" && pulledSids.includes("spa-2")
        && moCallbacks[0].opts.attributeFilter?.[0] === "data-conversation-session",
        { open: S4.open, panelSid: S4.panelSid, pulledSids });

      for (const c of cleanupsE) { if (typeof c === "function") c(); }
      ok("P2-19: Entry 卸载时断开 MutationObserver", moDisconnected >= 1);
      m4.dispose();
    }
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    globalThis.MutationObserver = prevMO;
  }
}

// 5. Round 13 真实启动链路回归（apply() -> Entry / PlanSettings：BUNDLE_CLIENT=true 与 standalone）
{
  const srcRaw = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");
  const loadClientVariant = (bundledMode, env) => {
    const code = bundledMode
      ? srcRaw.replace('id: "dsh-plan-mode-ui"', 'id: "dsh-flash-presets"').replace("var BUNDLE_CLIENT = false;", "var BUNDLE_CLIENT = true;")
      : srcRaw;
    let mod = null;
    const win = {
      innerWidth: 1280,
      innerHeight: 800,
      __ModuleLoader__: { load: (m) => { mod = m; } },
      setTimeout: env.setTimeout || (() => 0),
      clearTimeout: env.clearTimeout || (() => {}),
      setInterval: () => 0,
      clearInterval: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      confirm: () => true,
    };
    const sandbox = {
      window: win,
      document: env.document,
      fetch: env.fetch,
      AbortController,
      AbortSignal,
      console,
      setTimeout: win.setTimeout,
      clearTimeout: win.clearTimeout,
      Date, Object, Array, Set, Map, Promise, Error, Number, String, Boolean, Math, JSON, encodeURIComponent, isFinite,
    };
    vm.runInNewContext(code, sandbox);
    return mod.factory(() => env.react);
  };

  // 5a. BUNDLE_CLIENT=true + planMode:false：apply() 先查设置且不隐藏原生胶囊，Entry 渲染 null 且零 /api/plan-mode/state 请求
  {
    const headEls = [];
    const calls = [];
    let resolveSettings;
    const miniB = createMiniReact();
    const doc = {
      hidden: false,
      activeElement: null,
      head: {
        appendChild(el) {
          el.parentNode = { removeChild(n) { const i = headEls.indexOf(n); if (i >= 0) headEls.splice(i, 1); } };
          headEls.push(el);
        },
      },
      createElement: (tag) => ({ tag, id: "", textContent: "", parentNode: null }),
      getElementById: (id) => headEls.find((e) => e.id === id) || null,
      querySelectorAll: (sel) => (sel.includes("pmo-style") ? headEls.slice() : []),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const client = loadClientVariant(true, {
      document: doc,
      react: miniB.React,
      fetch: (url) => {
        calls.push(String(url));
        if (String(url).includes("/api/flash-presets/settings")) {
          return new Promise((r) => { resolveSettings = r; });
        }
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
      },
    });
    const registered = {};
    client.apply({
      slots: {
        inject: (_n, fn) => fn(),
        register: (meta, comp) => { registered[meta.id] = comp; return () => {}; },
      },
    });
    ok("R13-Boot(planMode=false): apply() 立即查设置但暂不注入 hide-native 样式",
      calls.length === 1 && calls[0] === "/api/flash-presets/settings"
      && !headEls.some((e) => e.id === "pmo-style-hide-native"),
      { calls, headIds: headEls.map((e) => e.id) });

    const smE = new Map();
    const rLoading = miniB.render(registered["plan-mode-ui"], smE);
    rLoading.runEffects();
    const smS = new Map();
    const rSetLoading = miniB.render(registered["plan-mode"], smS);
    rSetLoading.runEffects();
    ok("R13-Boot(planMode=false): loading 期间 Entry 返回 null 且 Entry/PlanSettings 均不请求 /api/plan-mode/state",
      rLoading.tree === null && !calls.some((u) => u.includes("/api/plan-mode/state")),
      { tree: rLoading.tree, calls });

    resolveSettings({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true, schemaVersion: 1, version: "0.4.5",
        capabilities: { planMode: false, context: true, runtime: true },
        context: { limits: { ratioMin: 0.1, ratioMax: 0.95, ratioStep: 0.01 }, envLocks: { any: false, vars: [] }, presets: [] },
        runtime: { features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: "off" } },
      }),
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const rSettled = miniB.render(registered["plan-mode-ui"], smE);
    ok("R13-Boot(planMode=false): 落定后仍不隐藏原生胶囊、Entry 保持 null、全程 0 次 /api/plan-mode/state",
      !headEls.some((e) => e.id === "pmo-style-hide-native")
      && rSettled.tree === null
      && !calls.some((u) => u.includes("/api/plan-mode/state")),
      { headIds: headEls.map((e) => e.id), calls });
    client.dispose();
  }

  // 5b. BUNDLE_CLIENT=true + planMode:true：loading 暂隐 -> 落定后隐藏原生胶囊、渲染按钮且仅发起 1 次 state GET
  {
    const headEls = [];
    const calls = [];
    let resolveSettings;
    const miniB2 = createMiniReact();
    const fakeHost = { getAttribute: (k) => (k === "data-conversation-session" ? "boot-s1" : null) };
    const fakeRoot = { isConnected: true, closest: (sel) => (sel === "[data-conversation-session]" ? fakeHost : null) };
    const doc = {
      hidden: false,
      activeElement: null,
      head: {
        appendChild(el) {
          el.parentNode = { removeChild(n) { const i = headEls.indexOf(n); if (i >= 0) headEls.splice(i, 1); } };
          headEls.push(el);
        },
      },
      createElement: (tag) => ({ tag, id: "", textContent: "", parentNode: null }),
      getElementById: (id) => headEls.find((e) => e.id === id) || null,
      querySelectorAll: (sel) => (sel.includes("pmo-style") ? headEls.slice() : sel.includes("data-conversation-session") ? [fakeHost] : []),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const client = loadClientVariant(true, {
      document: doc,
      react: miniB2.React,
      fetch: (url) => {
        calls.push(String(url));
        if (String(url).includes("/api/flash-presets/settings")) {
          return new Promise((r) => { resolveSettings = r; });
        }
        if (String(url).includes("/api/plan-mode/state")) {
          return Promise.resolve({
            ok: true, status: 200,
            json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: "armed", settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }),
          });
        }
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ ok: false }) });
      },
    });
    const registered = {};
    client.apply({
      slots: {
        inject: (_n, fn) => fn(),
        register: (meta, comp) => { registered[meta.id] = comp; return () => {}; },
      },
    });
    const smE = new Map();
    const r0 = miniB2.render(registered["plan-mode-ui"], smE);
    r0.runEffects();
    ok("R13-Boot(planMode=true): loading 期间不渲染且不拉 state", r0.tree === null && !calls.some((u) => u.includes("/api/plan-mode/state")));
    resolveSettings({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true, schemaVersion: 1, version: "0.4.5",
        capabilities: { planMode: true, context: true, runtime: true },
        context: { limits: { ratioMin: 0.1, ratioMax: 0.95, ratioStep: 0.01 }, envLocks: { any: false, vars: [] }, presets: [] },
        runtime: { features: { core: "mounted", promptCache: "mounted", alias: "mounted", planMode: "mounted" } },
      }),
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const r1 = miniB2.render(registered["plan-mode-ui"], smE);
    r1.tree.props.ref(fakeRoot);
    r1.runEffects();
    const stateGets = calls.filter((u) => u.includes("/api/plan-mode/state"));
    ok("R13-Boot(planMode=true): 落定后注入 hide-native、渲染按钮且仅发起 1 次 /api/plan-mode/state",
      headEls.some((e) => e.id === "pmo-style-hide-native")
      && r1.tree !== null
      && stateGets.length === 1 && stateGets[0] === "/api/plan-mode/state?session=boot-s1",
      { headIds: headEls.map((e) => e.id), stateGets });
    client.dispose();
  }
}

// 6. P2-3 [M-03]: lib/settings-route.js & plugins/plan-mode-ui/lib/client.js 支持宿主 retainRatio 保留模式
{
  const { createCompactionSynchronizer } = await import(pathToFileURL(join(HERE, "..", "..", "..", "lib", "settings-route.js")).href + "?p23=" + Date.now());
  const makeSyncCtx = (liveCfg) => {
    const agent = { session: { header: { agentPreset: "flash-lean-ptc-v3-5" } }, ctx: {} };
    const compSvc = { config: liveCfg };
    const registry = {
      composedPreset: () => "flash-lean-ptc-v3-5",
      serviceFor: (_ag, name) => (name === "compaction" ? compSvc : undefined),
    };
    return {
      get(name) {
        if (name === "agents") return { list: () => [agent] };
        if (name === "agentPresets") return registry;
        if (name === "compaction") return compSvc;
        return undefined;
      },
    };
  };

  // 6a. 宿主冻结 retainRatio=0.16（无 retainTokens）对照已保存 retainTokens=20000 -> matchesSaved: false + retainRatio: 0.16
  const syncRatioVsTokens = createCompactionSynchronizer(
    makeSyncCtx(Object.freeze({ auto: true, thresholdRatio: 0.25, retainRatio: 0.16 })),
    { getPresetCompactionById: () => ({ "flash-lean-ptc-v3-5": { auto: true, thresholdRatio: 0.25, retainTokens: 20000 } }) },
  );
  const liveInsp = syncRatioVsTokens.inspectLive();
  const liveAfterSync = syncRatioVsTokens.syncAll();
  const pInsp = liveInsp.presets["flash-lean-ptc-v3-5"];
  const pSync = liveAfterSync.presets["flash-lean-ptc-v3-5"];
  ok("P2-3(settings-route): 宿主冻结 retainRatio=0.16 对照 saved retainTokens=20000 返回 matchesSaved=false 与 retainRatio=0.16",
    pInsp && pInsp.readonly === true && pInsp.matchesSaved === false && pInsp.retainRatio === 0.16 && pInsp.retainTokens === undefined
    && pSync && pSync.readonly === true && pSync.matchesSaved === false && pSync.retainRatio === 0.16,
    { pInsp, pSync });

  // 6b. 两边均为 retainRatio 时按容差比较（相同 -> true，不同 -> false）
  const syncRatioMatch = createCompactionSynchronizer(
    makeSyncCtx(Object.freeze({ auto: true, thresholdRatio: 0.25, retainRatio: 0.16 })),
    { getPresetCompactionById: () => ({ "flash-lean-ptc-v3-5": { auto: true, thresholdRatio: 0.25, retainRatio: 0.16 } }) },
  );
  const syncRatioDiff = createCompactionSynchronizer(
    makeSyncCtx(Object.freeze({ auto: true, thresholdRatio: 0.25, retainRatio: 0.16 })),
    { getPresetCompactionById: () => ({ "flash-lean-ptc-v3-5": { auto: true, thresholdRatio: 0.25, retainRatio: 0.20 } }) },
  );
  ok("P2-3(settings-route): 双边 retainRatio 相同返回 matchesSaved=true，不同返回 matchesSaved=false",
    syncRatioMatch.inspectLive().presets["flash-lean-ptc-v3-5"]?.matchesSaved === true
    && syncRatioDiff.inspectLive().presets["flash-lean-ptc-v3-5"]?.matchesSaved === false,
    { same: syncRatioMatch.inspectLive().presets["flash-lean-ptc-v3-5"], diff: syncRatioDiff.inspectLive().presets["flash-lean-ptc-v3-5"] });

  // 6c. client.js ContextTab 清晰展示宿主 retainRatio 按比例保留模式与待重启提示
  const miniR = createMiniReact();
  let modR = null;
  const prevWinR = globalThis.window;
  globalThis.window = {
    __ModuleLoader__: { load: (m) => { modR = m; } },
    setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
  };
  try {
    await import(pathToFileURL(join(HERE, "..", "lib", "client.js")).href + "?p23ui=" + Date.now());
    const clientR = modR.factory(() => miniR.React);
    const ratioSnap = structuredClone(mockBundleSnapshot);
    ratioSnap.context.envLocks = { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] };
    ratioSnap.context.presets = [
      {
        id: "flash-lean-ptc-v3-5", name: "精简·混合 v3.5", role: "效率优先",
        defaults: { auto: true, thresholdRatio: 0.25, retainTokens: 20000 },
        effective: { auto: true, thresholdRatio: 0.25, retainTokens: 20000, mode: "eager" },
        live: { readonly: true, auto: true, thresholdRatio: 0.25, retainRatio: 0.16, matchesSaved: false, agents: 1 },
        sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" },
        override: null, modified: false,
      },
    ];
    ratioSnap.liveSync = { activeAgents: 1, syncedAgents: 0, readOnlyAgents: 1, readonly: true, presets: { "flash-lean-ptc-v3-5": ratioSnap.context.presets[0].live } };
    clientR.__debug.bundleSettings = ratioSnap;
    clientR.__debug.bundleSettingsStatus = "ready";
    clientR.__debug.settingsTab = "context";
    const ratioTree = miniR.render(clientR.__PlanSettings).tree;
    const ratioText = miniR.textOf(ratioTree);
    ok("P2-3(client.js ContextTab): 宿主按比例保留 retainRatio=0.16 时展示按比例保留 16%、与 retainTokens 不一致及待重启提示",
      ratioText.includes("待重启生效")
      && ratioText.includes("宿主当前实际生效值：25%")
      && ratioText.includes("按比例保留 16%")
      && ratioText.includes("与已保存 retainTokens 不一致")
      && ratioText.includes("需重启 DSH 或重载预设后生效"),
      ratioText.slice(0, 450));
    clientR.dispose();
  } finally {
    globalThis.window = prevWinR;
  }
}

if (failed > 0) {
  console.error("settings-hub failed:", failed);
  process.exit(1);
}
console.log("✓ settings-hub 全部通过");
