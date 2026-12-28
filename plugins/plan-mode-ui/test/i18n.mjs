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
  return loaded.factory(() => ({ createElement: (Component, props) => Component(props) }));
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

function applyClient(mod, locale, presetSlots = {}) {
  const emitted = [];
  const registered = [];
  const cleanups = [];
  const serviceListeners = new Set();
  const ctx = {
    emit: (event) => emitted.push(event),
    slots: {
      ...presetSlots,
      inject: (_name, fn) => fn(),
      register: (meta, comp) => {
        const slot = { meta, comp };
        registered.push(slot);
        return () => { const i = registered.indexOf(slot); if (i >= 0) registered.splice(i, 1); };
      },
    },
    effect: (fn) => { const off = fn(); if (typeof off === "function") cleanups.push(off); return off; },
    get: (name) => (name === "locale" ? locale : undefined),
    on: (name, fn) => {
      if (name === "internal/service") serviceListeners.add(fn);
      return () => serviceListeners.delete(fn);
    },
    // Locale must stay optional: using ctx.inject here would make it a required Cordis dependency.
    inject: () => { throw new Error("ctx.inject must not be used for optional locale"); },
  };
  mod.apply(ctx);
  return {
    registered, emitted,
    section: () => registered.find((r) => r.meta.name === "settings.section"),
    setService(next) {
      // Cordis 在服务撤销时可能仍保留旧属性，但 get("locale") 已返回 undefined。
      ctx.locale = locale;
      locale = next;
      for (const fn of [...serviceListeners]) fn("locale", next);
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

// 6) DSH 缓存的是原始数据。预设插槽只翻译本插件的出厂文案。
const lean = Object.freeze({
  id: "flash-lean-ptc-v3-5", name: "精简·混合 v3.5（lean-v3.5）", description: "效率最高的预设，面向简单短任务",
});
const balance = Object.freeze({
  id: "flash-lean-ptc-v3-5-balance", name: "精简·混合 v3.5 balance（自适应 + R2b）", description: "约束较弱的预设，面向复杂长任务",
});
const header = "conversation.session.header.actions";
function makePresetSlots() {
  let entries = [];
  const listeners = new Set();
  return {
    entries: (key) => key === header ? entries : [],
    subscribe(key, fn) {
      if (key === header) listeners.add(fn);
      return () => listeners.delete(fn);
    },
    replace(...next) { entries = next; for (const fn of listeners) fn(); },
    listenerCount: () => listeners.size,
  };
}
function makeHeader() {
  return {
    options: { id: "agent-preset" }, locale: "settings.agentPreset",
    module: "@deepseek-ai/dsh-client-ui-agent-preset",
    component: ({ useAgentPresets, readLabel }) => ({ state: useAgentPresets((s) => s), readLabel }),
  };
}

{
  const slots = makePresetSlots();
  const app = applyClient(await loadClient("../lib/client.js"), null, slots);
  const entry = makeHeader(), original = entry.component;
  const foreign = { ...makeHeader(), module: "other-plugin" }, untouched = foreign.component;
  const frozen = Object.freeze(makeHeader());
  slots.replace(frozen);
  ok("只读宿主条目不影响计划模式", !!app.section());
  slots.replace(foreign, entry);
  ok("晚到的宿主预设组件被识别，第三方同名插槽保持不变", entry.component !== original && foreign.component === untouched);
  const other = { ...lean, id: "other" };
  const options = [lean, balance, other, { ...lean, name: "My lean" }, { ...balance, description: "Custom" }];
  const state = Object.freeze({ options: Object.freeze(options), status: "ready" });
  const props = { useAgentPresets: (select) => select(state), readLabel: async (sid) => sid === "missing" ? null : lean };
  const render = () => entry.component(props);
  ok("缺少语言服务时保留原始中文", render().state.options[0].name === lean.name);
  const locale = makeLocale("ru");
  app.setService(locale);
  const ru = render();
  const [first, second, unchanged, renamed, edited] = ru.state.options;
  ok("俄语名称和描述均匹配", first.name === "Flash Lean v3.5 (lean-v3.5)"
    && second.name === "Flash Lean v3.5 balance (адаптивный + R2b)"
    && first.description === "Самый эффективный пресет для простых коротких задач"
    && second.description === "Менее ограничивающий пресет для сложных длинных задач");
  ok("其他预设不变，用户修改的名称和描述分别保留", unchanged === other
    && renamed.name === "My lean" && renamed.description === first.description
    && edited.name === second.name && edited.description === "Custom");
  const cached = await ru.readLabel("session-1");
  ok("列表失败后可回退到会话标签，缺失时保持 null", cached.name === first.name && await ru.readLabel("missing") === null);
  locale.set("en");
  const en = render();
  ok("切换语言不重复创建快照和读取函数", en.state === ru.state && en.readLabel === ru.readLabel);
  ok("切换英语时更新已有列表和缓存的会话标签", cached.name === "Lean Hybrid v3.5 (lean-v3.5)"
    && cached.description === "The most efficient preset for simple, short tasks"
    && en.state.options[1].name === "Lean Hybrid v3.5 balance (adaptive + R2b)"
    && en.state.options[1].description === "A less constrained preset for complex, long tasks");
  app.setService(null);
  ok("卸载语言服务后回退中文，无全局刷新", cached.name === lean.name && app.emitted.length === 0);
  const replacement = makeHeader(), replacedOriginal = replacement.component;
  slots.replace(replacement);
  ok("宿主重载后旧组件被还原，新组件接管", entry.component === original && replacement.component !== replacedOriginal);
  app.cleanup();
  ok("清理时撤销订阅并恢复原组件", slots.listenerCount() === 0 && replacement.component === replacedOriginal);
}

// 7) 两个独立的模块工厂交叠挂载，任意卸载顺序均须还原，不能覆盖后装的第三方组件。
for (const order of ["old-first", "new-first", "external"]) {
  const slots = makePresetSlots(), entry = makeHeader(), original = entry.component;
  slots.replace(entry);
  const old = applyClient(await loadClient("../lib/client.js"), makeLocale("ru"), slots);
  const wrapped = entry.component;
  const current = applyClient(await loadClient("../lib/client.js"), makeLocale("en"), slots);
  const name = () => entry.component({ useAgentPresets: (select) => select({ options: [lean] }) }).state.options[0].name;
  ok("交叠挂载只包装一层并采用新词典 " + order, wrapped === entry.component && name() === "Lean Hybrid v3.5 (lean-v3.5)");
  const oldFirst = order === "old-first";
  (oldFirst ? old : current).cleanup();
  ok("仍挂载的实例继续负责翻译 " + order, name() === (oldFirst ? "Lean Hybrid v3.5 (lean-v3.5)" : "Flash Lean v3.5 (lean-v3.5)"));
  const external = () => null;
  if (order === "external") entry.component = external;
  (oldFirst ? current : old).cleanup();
  ok("最终恢复正确组件且没有残留监听 " + order, entry.component === (order === "external" ? external : original) && slots.listenerCount() === 0);
}

if (failed > 0) { console.error("i18n: " + failed + " failed"); process.exit(1); }
console.log("i18n: all passed");
