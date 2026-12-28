// 客户端界面本地化回归：默认中文、俄文/英文切换、实时语言切换与组合包侧栏文案。
// 同时验证 DSH Client locale 服务路径（register 词典 + bind 翻译、slot locale 标记）与旧宿主回退路径。
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
let failed = 0;
const ok = (name, cond, extra) => {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + JSON.stringify(extra))); failed += 1; }
  else console.log("✓ " + name);
};

let loaded = null;
let seq = 0;
async function loadClient(rel) {
  loaded = null;
  globalThis.window = { __ModuleLoader__: { load: (m) => { loaded = m; } } };
  await import(pathToFileURL(join(HERE, rel)).href + "?i18n=" + (++seq));
  return loaded.factory(() => ({}));
}

// DSH Client locale 服务的最小实现：register(ns, locale, dict) / bind(ns) 与订阅。
// legacy=true 时只保留 getLocale/getSnapshot/subscribe，模拟没有词典服务的旧宿主。
function makeLocale(active, { legacy = false } = {}) {
  let current = active;
  let revision = 0;
  const listeners = new Set();
  const dictionaries = new Map();
  const service = {
    getSnapshot: () => ({ active: current, locales: [], revision }),
    getLocale: () => ({ active: current }),
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    set(next) { current = next; revision += 1; for (const fn of [...listeners]) fn({ active: current }); },
    listenerCount: () => listeners.size,
    dictionaries,
    localeCount: (ns) => Object.keys(dictionaries.get(ns) || {}).length,
  };
  if (!legacy) {
    service.register = (ns, langOrDicts, dict) => {
      const entries = typeof langOrDicts === "string" ? { [langOrDicts]: dict } : langOrDicts;
      let rec = dictionaries.get(ns);
      if (!rec) { rec = {}; dictionaries.set(ns, rec); }
      for (const [lang, table] of Object.entries(entries || {})) {
        if (Object.prototype.hasOwnProperty.call(rec, lang)) throw new Error("duplicate dictionary " + ns + "/" + lang);
        rec[lang] = table;
      }
      return () => {
        const cur = dictionaries.get(ns);
        if (!cur) return;
        for (const lang of Object.keys(entries || {})) delete cur[lang];
        if (Object.keys(cur).length === 0) dictionaries.delete(ns);
      };
    };
    service.bind = (ns) => (key, params) => {
      const rec = dictionaries.get(ns);
      if (!rec) return key;
      const lang = String((service.getLocale() || {}).active || "zh").split("-")[0];
      const table = rec[lang] || rec.en || rec.zh;
      if (!table || !Object.prototype.hasOwnProperty.call(table, key)) return key;
      return String(table[key]).replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name) => (params && params[name] != null ? String(params[name]) : m));
    };
  }
  return service;
}

function applyClient(mod, locale, options = {}) {
  const registered = [];
  const cleanups = [];
  const serviceListeners = new Set();
  const emitted = [];
  const remote = { service: options.remotePresetService || null };
  const fireService = (name, value) => { for (const fn of [...serviceListeners]) fn(name, value); };
  const ctx = {
    slots: {
      inject: (_name, fn) => fn(),
      register: (meta, comp) => {
        const slot = { meta, comp };
        registered.push(slot);
        return () => { const i = registered.indexOf(slot); if (i >= 0) registered.splice(i, 1); };
      },
    },
    effect: (fn) => { const off = fn(); if (typeof off === "function") cleanups.push(off); return off; },
    get: (name) => {
      if (name === "locale") return locale;
      if (name === "remote:agentPresets") return remote.service;
      return undefined;
    },
    emit: (event, ...args) => { emitted.push([event, ...args]); },
    on: (name, fn) => {
      if (name === "internal/service") serviceListeners.add(fn);
      return () => serviceListeners.delete(fn);
    },
    // Both locale and remote preset services are optional; the plugin must not
    // declare them as required injections.
    inject: () => { throw new Error("ctx.inject must not be used for optional locale"); },
  };
  mod.apply(ctx);
  return {
    registered,
    section: () => registered.find((r) => r.meta.name === "settings.section"),
    emitted,
    setService(next) {
      // Cordis 在服务撤销时可能仍保留旧属性，但 get("locale") 已返回 undefined。
      ctx.locale = locale;
      locale = next;
      fireService("locale", next);
    },
    setRemoteService(next) {
      remote.service = next;
      fireService("remote:agentPresets", next);
    },
    cleanup: () => { for (const fn of cleanups) fn(); },
  };
}

// 1) 没有 DSH locale 服务（独立测试 / 旧宿主）：保持原中文，避免破坏既有行为。
{
  const mod = await loadClient("../lib/client.js");
  const app = applyClient(mod, null);
  ok("无 locale 服务时默认中文", mod.__phaseText("planning", "light") === "计划中" && mod.__phaseText("armed", "assess") === "研判");
  ok("无 locale 服务时设置侧栏仍为「计划模式」", app.section().meta.label() === "计划模式", app.section().meta.label());
  // DSH standardKit 在 entry.locale 已声明但 host.locale 缺失时直接抛错，组件不会开始渲染。
  const noNamespace = () => app.registered.length === 3 && app.registered.every(({ meta }) => meta.locale === undefined);
  ok("无语言服务时三个插槽均不要求渲染器提供 locale", noNamespace());
  ok("无 locale 服务时中文 API 错误保留动态细节", mod.__localizeApiMessage("unsupported field: foo") === "不支持的字段：foo" && mod.__localizeApiMessage("unknown preset id: abc") === "未知的预置 ID：abc", mod.__localizeApiMessage("unsupported field: foo"));
  ok("仅声明 slots 注入，locale 通过可选 ctx.get 取得", Array.isArray(mod.inject) && mod.inject.join() === "slots", mod.inject);
  ok("占位符语义键不会被原样翻译输出", mod.__localizeApiMessage("api:unsupported field") === "api:unsupported field" && mod.__localizeApiMessage("{id}.reset must be boolean") === "{id}.reset must be boolean", mod.__localizeApiMessage("api:unsupported field"));
  const late = makeLocale("ru");
  app.setService(late);
  ok("语言服务延迟加载后注册词典并更新已有入口", late.localeCount("flash-presets") === 3
    && app.registered.length === 3 && app.section().meta.label() === "Режим планирования");
  app.setService(undefined);
  ok("语言服务卸载后恢复中文并移除命名空间", noNamespace() && app.section().meta.label() === "计划模式"
    && late.localeCount("flash-presets") === 0);
  app.cleanup();
  app.setService(late);
  ok("已卸载实例不会被服务事件复活", late.localeCount("flash-presets") === 0);
}

// 2) DSH locale 服务（俄语）：注册词典、绑定翻译、阶段标签、格式化、设置页和纯函数输出全部本地化。
{
  const mod = await loadClient("../lib/client.js");
  const locale = makeLocale("ru");
  const app = applyClient(mod, locale);
  const tables = locale.dictionaries.get("flash-presets");
  ok("向 DSH locale 注册 zh/en/ru 词典且为扁平对象", !!tables && ["zh", "en", "ru"].every((l) => tables[l] && typeof tables[l] === "object" && Object.keys(tables[l]).length > 250)
    && Object.values(tables.en).every((v) => typeof v === "string"), tables ? { zh: Object.keys(tables.zh).length, en: Object.keys(tables.en).length, ru: Object.keys(tables.ru).length } : null);
  ok("词典键沿用源文案，en/ru 有对应译文", tables && tables.en["计划模式"] === "Plan mode" && tables.ru["计划模式"] === "Режим планирования" && tables.en["{n} 秒"] === "{n} s" && tables.ru["保留比例"] === "Сохраняемая доля токенов" && tables.en["保留比例"] === "Retain ratio");
  ok("slot 注册带上 locale 命名空间，供宿主在切换语言时重渲染", app.registered.length === 3 && app.registered.every((r) => r.meta.locale === "flash-presets"), app.registered.map((r) => r.meta.locale));
  ok("俄语阶段标签", mod.__phaseText("planning", "light") === "Планирование…"
    && mod.__phaseText("armed", "assess") === "Оценка"
    && mod.__phaseText("executing", "assess") === "Выполнение…");
  ok("俄语设置分区标签", JSON.stringify(mod.__SETTINGS_TABS.map((t) => t.label))
    === JSON.stringify(["Режим планирования", "Управление контекстом", "Компоненты и расширения"]));
  ok("俄语设置侧栏标签", app.section().meta.label() === "Режим планирования", app.section().meta.label());
  ok("俄语保存提示带数量占位", mod.__formatLiveSyncNote({ syncedAgents: 2, readOnlyAgents: 0 }).includes("активных диалогов: 2"));
  const h = mod.__formatCoreHealth({ version: "0.4.4", installed: true, active: true, mode: "patched", targets: ["glob", "grep"], scopes: 2 });
  ok("俄语运行状态摘要", h.badge === "Оптимизация параллельности включена"
    && h.hint.includes("glob / grep — параллельное чтение помечено автоматически (активных диалогов: 2)"), h);
  ok("俄语预设来源徽标", mod.__presetSourceBadge({ effective: { auto: false }, sources: {} }, {}).text === "Автосжатие выключено");
  ok("服务端设置错误按俄语显示", mod.__localizeApiMessage("unsupported field: foo") === "Неподдерживаемое поле: foo"
    && mod.__localizeApiMessage("flash-lean-ptc-v3-5.thresholdRatio must be a number in [0.1, 0.9]") === "flash-lean-ptc-v3-5.thresholdRatio должен быть числом в диапазоне [0.1, 0.9]"
    && mod.__localizeApiMessage("flash-lean-ptc-v3-5.retainTokens must be an integer in [1000, 100000]") === "flash-lean-ptc-v3-5.retainTokens должен быть целым числом в диапазоне [1000, 100000]" && mod.__localizeApiMessage("flash-lean-ptc-v3-5.reset cannot be combined with other fields") === "flash-lean-ptc-v3-5.reset нельзя сочетать с другими полями");

  // 语言热切换：同一实例随 DSH locale 变化重新读取文案。
  locale.set("en");
  ok("切换到英语后阶段标签实时变化", mod.__phaseText("planning", "light") === "Planning…"
    && mod.__phaseText("armed", "assess") === "Assess");
  ok("切换到英语后设置标签实时变化", app.section().meta.label() === "Plan mode"
    && JSON.stringify(mod.__SETTINGS_TABS.map((t) => t.label)) === JSON.stringify(["Plan mode", "Context management", "Components & extensions"]));
  ok("切换到英语后服务端预设错误用英语显示", mod.__localizeApiMessage("flash-lean-ptc-v3-5.auto must be boolean or null") === "flash-lean-ptc-v3-5.auto must be boolean or null" && mod.__localizeApiMessage("flash-lean-ptc-v3-5.reset must be boolean") === "flash-lean-ptc-v3-5.reset must be boolean" && mod.__localizeApiMessage("flash-lean-ptc-v3-5.reset cannot be combined with other fields") === "flash-lean-ptc-v3-5.reset cannot be combined with other fields");
  locale.set("zh");
  ok("切回中文后恢复原标签", mod.__phaseText("planning", "light") === "计划中" && app.section().meta.label() === "计划模式");
  ok("切回中文后已知服务错误使用中文，未知诊断保留原文", mod.__localizeApiMessage(["internal error", "forbidden", "diagnostic #42"]) === "内部错误 · 禁止访问 · diagnostic #42");
  ok("切回中文后 API 错误保留动态细节", mod.__localizeApiMessage("unsupported field: foo") === "不支持的字段：foo" && mod.__localizeApiMessage("unknown preset id: abc") === "未知的预置 ID：abc", mod.__localizeApiMessage("unsupported field: foo"));
  app.cleanup();
  ok("清理时注销词典并回退中文", locale.localeCount("flash-presets") === 0 && mod.__phaseText("planning", "light") === "计划中", locale.localeCount("flash-presets"));
}

// 3) 旧宿主只有 getLocale/getSnapshot：没有词典服务时仍按当前语言读本地词典。
{
  const mod = await loadClient("../lib/client.js");
  const locale = makeLocale("ru", { legacy: true });
  const app = applyClient(mod, locale);
  ok("只有查询和订阅接口的旧宿主无需渲染器绑定词典", app.registered.every(({ meta }) => meta.locale === undefined));
  ok("旧宿主无 register/bind 时回退本地词典（俄语）", mod.__phaseText("planning", "light") === "Планирование…" && app.section().meta.label() === "Режим планирования", app.section().meta.label());
  let renders = 0;
  mod.__debug.listeners.add(() => { renders++; });
  locale.set("en");
  ok("旧宿主切换语言时通知界面刷新", renders === 1 && app.section().meta.label() === "Plan mode");
  app.cleanup();
  ok("旧宿主卸载时释放订阅", locale.listenerCount() === 0);
}

// 3b) 同一模块重新 apply 后，旧上下文的清理不能清掉新服务的词典与翻译。
{
  const mod = await loadClient("../lib/client.js");
  const first = makeLocale("ru");
  const appFirst = applyClient(mod, first);
  const second = makeLocale("en");
  const appSecond = applyClient(mod, second);
  ok("重新 apply 后使用新 locale 服务", mod.__phaseText("planning", "light") === "Planning…" && appSecond.section().meta.label() === "Plan mode", mod.__phaseText("planning", "light"));
  appFirst.cleanup();
  ok("旧上下文清理后仍使用新 locale 服务", mod.__phaseText("planning", "light") === "Planning…" && appSecond.section().meta.label() === "Plan mode", mod.__phaseText("planning", "light"));
  appSecond.cleanup();
  ok("新上下文清理后回退中文", mod.__phaseText("planning", "light") === "计划中", mod.__phaseText("planning", "light"));
}

// Cordis 热重载时两个上下文可能共享同一 LocaleRuntime。
{
  const mod = await loadClient("../lib/client.js");
  const shared = makeLocale("en");
  const first = applyClient(mod, shared);
  const second = applyClient(mod, shared);
  first.cleanup();
  ok("共享语言服务时旧实例卸载不会移除新词典", shared.localeCount("flash-presets") === 3
    && second.section().meta.label() === "Plan mode");
  shared.set("ru");
  ok("共享服务热重载后仍能切换俄语", second.section().meta.label() === "Режим планирования");
  const third = applyClient(mod, null);
  ok("重载到没有语言服务的上下文会释放旧词典", shared.localeCount("flash-presets") === 0
    && third.section().meta.label() === "计划模式");
  second.cleanup();
  third.cleanup();
}

// 4) 英语与未知语言回退：非中文未知语言回退英语（DSH 词典服务的回退链）。
{
  const mod = await loadClient("../lib/client.js");
  const app = applyClient(mod, makeLocale("en"));
  ok("英语阶段标签", mod.__phaseText("planning", "assess") === "Assessing…" && mod.__phaseText("executing", "off") === "Executing…");
  ok("英语设置侧栏", app.section().meta.label() === "Plan mode", app.section().meta.label());
  app.cleanup();
  const modDe = await loadClient("../lib/client.js");
  const appDe = applyClient(modDe, makeLocale("de"));
  ok("未知语言回退英语", modDe.__phaseText("planning", "light") === "Planning…", modDe.__phaseText("planning", "light"));
  appDe.cleanup();
}

// 5) 组合包入口：同一套文案，侧栏升级为「Пресеты Flash / Flash presets / Flash 预设」。
{
  const mod = await loadClient("../../../lib/client.js");
  const locale = makeLocale("ru");
  const app = applyClient(mod, locale);
  ok("组合包俄语侧栏", app.section().meta.label() === "Пресеты Flash", app.section().meta.label());
  ok("组合包俄语标题与预设名映射", mod.__phaseText("planned", "off") === "План готов");
  locale.set("en");
  ok("组合包英语侧栏", app.section().meta.label() === "Flash presets", app.section().meta.label());
  locale.set("zh");
  ok("组合包中文侧栏", app.section().meta.label() === "Flash 预设", app.section().meta.label());
  app.cleanup();
}

// 6) 自定义预设的 name/description 从 agentPresets remote 边界本地化。
//    模式选择器、输入框徽标、会话标题和设置页读到的都是同一份列表/标签/文档。
const RAW_LEAN_NAME = "精简·混合 v3.5（lean-v3.5）";
const RAW_LEAN_DESC = "效率最高的预设，面向简单短任务";
const RAW_BALANCE_NAME = "精简·混合 v3.5 balance（自适应 + R2b）";
const RAW_BALANCE_DESC = "约束较弱的预设，面向复杂长任务";

function makeAgentPresetRemote() {
  const payloads = {
    list: () => ({
      ok: true,
      value: {
        presets: [
          { id: "flash-lean-ptc-v3-5", name: RAW_LEAN_NAME, description: RAW_LEAN_DESC, isDefault: true },
          { id: "flash-lean-ptc-v3-5-balance", name: RAW_BALANCE_NAME, description: RAW_BALANCE_DESC, isDefault: false },
          { id: "other", name: "其他预设", description: "保持原样", isDefault: false },
        ],
      },
    }),
    label: (sessionId) => sessionId === "broken"
      ? { ok: false, error: { code: "agent-preset/not-found", message: "broken" } }
      : {
        ok: true,
        value: { id: "flash-lean-ptc-v3-5", name: RAW_LEAN_NAME, description: RAW_LEAN_DESC, sessionId },
      },
    read: (agentPreset) => ({
      ok: true,
      value: { agentPreset, content: "plugins: []\n", name: RAW_LEAN_NAME, description: RAW_LEAN_DESC },
    }),
  };
  const service = {};
  for (const method of ["list", "label", "read"]) {
    // Match the Host remote service shape: methods are configurable own accessors.
    Object.defineProperty(service, method, {
      configurable: true,
      enumerable: true,
      get() {
        return (...args) => Promise.resolve(payloads[method](...args));
      },
    });
  }
  return service;
}

{
  const mod = await loadClient("../lib/client.js");
  const locale = makeLocale("ru");
  const remote = makeAgentPresetRemote();
  const app = applyClient(mod, locale, { remotePresetService: remote });
  const listed = await remote.list();
  const byId = Object.fromEntries(listed.value.presets.map((p) => [p.id, p]));
  ok("俄语下自定义预设名被 remote 边界本地化",
    byId["flash-lean-ptc-v3-5"].name === "Flash Lean v3.5 (lean-v3.5)"
    && byId["flash-lean-ptc-v3-5-balance"].name === "Flash Lean v3.5 balance (адаптивный + R2b)",
    listed.value.presets.map((p) => p.name));
  ok("俄语下自定义预设描述被 remote 边界本地化",
    byId["flash-lean-ptc-v3-5"].description === "Самый эффективный пресет для простых коротких задач"
    && byId["flash-lean-ptc-v3-5-balance"].description === "Менее ограничивающий пресет для сложных длинных задач",
    listed.value.presets.map((p) => p.description));
  ok("只重写本插件的原始文案，其他预设保持原样",
    byId.other.name === "其他预设" && byId.other.description === "保持原样");
  ok("列表结果保留 isDefault 等宿主字段", listed.value.presets[0].isDefault === true && listed.value.presets[1].isDefault === false);
  const labelled = await remote.label("session-1");
  ok("label 结果本地化且不丢字段",
    labelled.value.name === "Flash Lean v3.5 (lean-v3.5)"
    && labelled.value.description === "Самый эффективный пресет для простых коротких задач"
    && labelled.value.sessionId === "session-1");
  const notFound = await remote.label("broken");
  ok("非 ok 的 remote 结果原样透传", notFound.ok === false && notFound.error.message === "broken");
  const read = await remote.read("flash-lean-ptc-v3-5");
  ok("read 结果本地化标题/描述但保留 composition 文本",
    read.value.name === "Flash Lean v3.5 (lean-v3.5)"
    && read.value.description === "Самый эффективный пресет для простых коротких задач"
    && read.value.content === "plugins: []\n");

  ok("安装 remote 包装后通知核心刷新一次", app.emitted.filter((e) => e[0] === "connection/reset").length === 1, app.emitted);
  locale.set("en");
  ok("语言热切换通知核心重读预设标签", app.emitted.filter((e) => e[0] === "connection/reset").length === 2, app.emitted);
  const listedEn = await remote.list();
  const byIdEn = Object.fromEntries(listedEn.value.presets.map((p) => [p.id, p]));
  ok("切换到英语后再次读取即为英语",
    byIdEn["flash-lean-ptc-v3-5"].name === "Lean Hybrid v3.5 (lean-v3.5)"
    && byIdEn["flash-lean-ptc-v3-5-balance"].description === "A less constrained preset for complex, long tasks",
    listedEn.value.presets.map((p) => [p.name, p.description]));

  locale.set("zh");
  const refreshesAfterSwitch = app.emitted.filter((e) => e[0] === "connection/reset").length;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  ok("延迟补刷新在核心读取在途时兜底",
    app.emitted.filter((e) => e[0] === "connection/reset").length === refreshesAfterSwitch + 1,
    app.emitted.filter((e) => e[0] === "connection/reset").length);

  app.cleanup();
  const restored = await remote.list();
  ok("清理后恢复原始 remote 方法", restored.value.presets[0].name === RAW_LEAN_NAME && Object.getOwnPropertyDescriptor(remote, "list").get !== undefined);
  ok("清理后不再监听语言切换", locale.listenerCount() === 0, locale.listenerCount());
}

// 7) remote 服务晚到、卸载与替换（贡献重挂）都要重新包装，不能只包装一次。
{
  const mod = await loadClient("../lib/client.js");
  const locale = makeLocale("en");
  const first = makeAgentPresetRemote();
  const app = applyClient(mod, locale);
  ok("没有 remote 服务时不崩溃也不刷新核心", app.emitted.length === 0);
  app.setRemoteService(first);
  ok("晚到的 agentPresets 服务被包装并通知核心", app.emitted.filter((e) => e[0] === "connection/reset").length === 1);
  ok("晚到服务同样得到英语预设名", (await first.list()).value.presets[0].name === "Lean Hybrid v3.5 (lean-v3.5)");
  app.setRemoteService(null);
  ok("服务卸载后恢复第一个服务的原始方法", (await first.list()).value.presets[0].name === RAW_LEAN_NAME);
  const second = makeAgentPresetRemote();
  app.setRemoteService(second);
  ok("新服务重新包装并再次通知核心", (await second.list()).value.presets[0].name === "Lean Hybrid v3.5 (lean-v3.5)"
    && app.emitted.filter((e) => e[0] === "connection/reset").length === 2);
  app.cleanup();
  ok("卸载后第二个服务恢复原始方法", Object.getOwnPropertyDescriptor(second, "list").get !== undefined);
}

// 8) 语言服务晚到：wrapper 已安装，但只有等 locale 到达后核心才读到正确语言。
{
  const mod = await loadClient("../lib/client.js");
  const remote = makeAgentPresetRemote();
  const app = applyClient(mod, null, { remotePresetService: remote });
  ok("没有语言服务时保持原始中文", (await remote.list()).value.presets[0].name === RAW_LEAN_NAME);
  const emittedBefore = app.emitted.filter((e) => e[0] === "connection/reset").length;
  const late = makeLocale("ru");
  app.setService(late);
  ok("语言服务晚到后通知核心重新读取", app.emitted.filter((e) => e[0] === "connection/reset").length === emittedBefore + 1);
  ok("语言服务晚到后预设名切到俄语", (await remote.list()).value.presets[0].name === "Flash Lean v3.5 (lean-v3.5)");
  app.cleanup();
}

if (failed > 0) { console.error("i18n: " + failed + " failed"); process.exit(1); }
console.log("i18n: all passed");
