// Run the published DSH preset controllers and components with local
// stand-ins for the transport, surrounding services, React and snapshot stores.
import assert from "node:assert/strict";
import presetPackage from "@deepseek-ai/dsh-client-ui-agent-preset/package.json" with { type: "json" };

let loaded;
globalThis.window = { __ModuleLoader__: { load: (definition) => { loaded = definition; } } };
function createSnapshotStore(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    set(next) { value = next; for (const listener of listeners) listener(); },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
function jsx(_, props) {
  return [props.children, props.title, props.label, props.text, props.anchor, props.items?.map((item) => item.label)];
}
const react = {
  createElement: (Component, props) => Component(props),
  useMemo: (make) => make(), useCallback: (fn) => fn, useRef: (current) => ({ current }),
  useState: (value) => [value, () => {}], useEffect() {}, useLayoutEffect() {},
};
function requireClient(id) {
  if (id === "react") return react;
  if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
  if (id === "@deepseek-ai/dsh-client-store") return { createSnapshotStore };
  if (id.startsWith("@deepseek-ai/dsh-client-ui-primitives")) return {};
  throw new Error("Unexpected preset client dependency " + id);
}

// DSH 0.2 bundles the slot registry into its frontend and lists its standalone
// package only as a devDependency. Supply the registration surface in that case.
// Always load the real preset UI, and let failures inside installed modules fail.
async function createSlots() {
  let url;
  try {
    url = import.meta.resolve("@deepseek-ai/dsh-client-ui-slots");
  } catch (error) {
    if (error.code !== "ERR_MODULE_NOT_FOUND" || !presetPackage.version.startsWith("0.2.")) throw error;
    const entries = new Set();
    return {
      register(options, component) {
        const entry = { options, component, locale: options.locale, inject: options.inject };
        entries.add(entry);
        return () => entries.delete(entry);
      },
      entries: (name) => [...entries].filter((entry) => entry.options.name === name),
      subscribe: () => () => {}, // All preset registrations precede plugin activation.
    };
  }
  let { SlotCore } = await import(url);
  if (!SlotCore) {
    await import("@deepseek-ai/dsh-client-ui-slots/client");
    SlotCore = loaded.factory(requireClient).SlotCore;
  }
  return new SlotCore();
}
const slots = await createSlots();
await import("@deepseek-ai/dsh-client-ui-agent-preset/client");
const presets = loaded.factory(requireClient);
await import("../lib/client.js");
const plugin = loaded.factory(requireClient);
const hero = "conversation.hero.agentPreset";
const header = "conversation.session.header.actions";
const composer = "conversation.input.left";
const settings = "settings.section";
slots.register({ name: "root", children: {
  [hero]: { kind: "single", scope: "session-maybe" },
  [header]: { kind: "list", scope: "session" },
  [composer]: { kind: "list", scope: "session" },
  [settings]: { kind: "list", scope: "root" },
  "plugins.add.actions": { kind: "list", scope: "root" },
  "shell.overlay": { kind: "list", scope: "root" },
} }, () => null);
slots.inject = (_, setup) => setup();

const row = Object.freeze({
  id: "flash-lean-ptc-v3-5", name: "精简·混合 v3.5（lean-v3.5）",
  description: "效率最高的预设，面向简单短任务", isDefault: true,
});
const roster = Promise.withResolvers();
const detail = Promise.withResolvers();
let reads = 0;
const remote = {
  list() { reads++; return roster.promise; },
  read() { return detail.promise; },
  async label() { return { ok: true, value: row }; },
};
const originals = Object.getOwnPropertyDescriptors(remote);
let active = "en";
const listeners = new Set();
function switchLanguage(lang) { active = lang; for (const listener of listeners) listener(); }
const bundles = new Map();
const locale = {
  getLocale: () => ({ active }),
  getSnapshot: () => ({ active }),
  register(ns, dicts) {
    if (bundles.has(ns)) throw new Error("duplicate locale namespace " + ns);
    bundles.set(ns, dicts);
    return () => { if (bundles.get(ns) === dicts) bundles.delete(ns); };
  },
  bind: (ns) => (key, vars) => {
    const dict = bundles.get(ns);
    let out = dict?.[active]?.[key] ?? dict?.en?.[key] ?? key;
    if (vars) out = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
    return out;
  },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};
const events = [];
const ctx = {
  slots, locale, configForms: { get: () => createSnapshotStore({}), developerTools: { enabled: createSnapshotStore(true) } },
  sessions: { binding: () => undefined },
  remote: { agentPresets: remote, $on: () => () => {} },
  get: (key) => ({ locale, "remote:agentPresets": remote })[key],
  inject: (_, setup) => setup(ctx), effect: (setup) => setup(),
  on: () => () => {}, emit: (event) => events.push(event),
};
presets.apply(ctx);
const surfaces = [hero, header, settings, composer].flatMap((name) => {
  const entry = slots.entries(name).find((item) => item.locale === "settings.agentPreset");
  if (!entry && name === composer && presetPackage.version.startsWith("0.2.")) return []; // No composer badge on 0.2.
  assert.ok(entry, name);
  const face = entry.inject();
  const props = {
    ...face, t: (key) => key, sessionId: "session-1", useMediaQuery: () => false,
    useSessionRetainInfo: (select) => select({ retainedBy: { mainView: 1 } }),
    useSessions: (select) => select({ byId: { "session-1": { projectionValues: {
      agentPreset: row.id, agentPresetSelectable: name === composer, sessionListMetadata: { blank: false },
    } } } }),
  };
  for (const [key, source] of Object.entries(face.hooks)) {
    props["use" + key[0].toUpperCase() + key.slice(1)] = (select) => select(source.getSnapshot());
  }
  return [{ name, entry, face, original: entry.component, render: () => JSON.stringify(entry.component(props)) }];
});

// The reads predate plugin activation. Hold them until after several language
// changes so neither a second read nor any wall-clock delay can fix stale data.
const pending = [];
for (const { name, face } of surfaces) {
  const before = reads;
  pending.push(face.load());
  // 0.4.1-alpha.1 的设置页用微任务发出请求。让每个入口单独发起读取，名单仍保持未返回。
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads - before, 1, name + " must read the initial roster exactly once");
}
const initialReads = reads;
const section = surfaces.find(({ name }) => name === settings);
const viewing = section.face.view(row.id);
plugin.apply(ctx);
assert.ok(bundles.has("flash-presets"));
assert.ok(slots.entries(composer).some(entry => entry.locale === "flash-presets"));
switchLanguage("zh");
switchLanguage("ru");
roster.resolve({ ok: true, value: { presets: [row] } });
await Promise.all(pending);
assert.equal(reads, initialReads, "language changes during initial load must not reload the roster");
detail.resolve({ ok: true, value: { agentPreset: row.id, name: row.name, content: "plugins: []" } });
await viewing;
assert.deepEqual(events, [], "plugin activation must not simulate a reconnect");
assert.deepEqual(Object.getOwnPropertyDescriptors(remote), originals);
for (const [language, expected] of [
  ["ru", "Flash Lean v3.5 (lean-v3.5)"], ["en", "Lean Hybrid v3.5 (lean-v3.5)"], ["zh", row.name],
]) {
  switchLanguage(language);
  for (const surface of surfaces) {
    assert.ok(surface.render().includes(expected), surface.name + " in " + language);
  }
  assert.ok(section.render().includes("view · " + expected));
  assert.ok(section.render().includes("plugins: []"));
  assert.equal(section.entry.component, section.original, "a remount would close the viewer");
  assert.equal(section.face.hooks.agentPresetSection.getSnapshot().rows[0].isDefault, true);
}
await new Promise(resolve => setImmediate(resolve));
assert.equal(reads, initialReads, "language changes must not reload the roster");
assert.deepEqual(events, []);
plugin.dispose();
assert.equal(bundles.has("flash-presets"), false, "plugin must release its locale namespace");
assert.equal(section.face.hooks.agentPresetSection.getSnapshot().rows[0], row);
assert.equal(section.face.hooks.agentPresetSection.getSnapshot().view.title, row.name);
// A late plugin load must also pick up the already open viewer without closing it.
switchLanguage("ru");
plugin.apply(ctx);
assert.ok(bundles.has("flash-presets"));
assert.ok(slots.entries(composer).some(entry => entry.locale === "flash-presets"));
assert.ok(section.render().includes("view · Flash Lean v3.5 (lean-v3.5)"));
assert.equal(section.entry.component, section.original);
plugin.dispose();
assert.equal(bundles.has("flash-presets"), false, "plugin must release its locale namespace");
assert.equal(section.face.hooks.agentPresetSection.getSnapshot().rows[0], row);
for (const { entry, original } of surfaces) assert.equal(entry.component, original);
assert.deepEqual(Object.getOwnPropertyDescriptors(remote), originals);
console.log("preset-labels: DSH " + presetPackage.version + ", " + surfaces.length + " preset surfaces passed");
