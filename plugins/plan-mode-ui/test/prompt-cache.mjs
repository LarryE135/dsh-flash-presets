// Regression coverage for segmented PTC tools, native SystemAdmission and Cordis ownership.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin, {
  attachPromptCacheStabilizer, extractSdkTailSections, isPromptCacheEnabled, resolvePlanProtocolOrder,
  SDK_TAIL_SECTION, stabilizePlanPromptAssembly,
} from "../lib/prompt-cache.js";

function ok(condition, label, info = "") {
  assert.ok(condition, label + " " + info);
  console.log("PASS", label);
}

for (const eol of ["\n", "\r\n"]) {
  const sep = eol + eol;
  const tool = (name, desc = "") => ["Available `run_code` tool `" + name + "`:",
    ...(desc ? ["", desc] : []), "```ts", "tools." + name + "({});", "```"].join(eol);
  const head = ["Types", tool("edit"), tool("write", "Write a file.")];
  const exit = tool("exit_plan_mode", "Propose {{plan}}.");
  const sdk = [head[0], head[1], exit, head[2]].join(sep);
  assert.deepEqual(extractSdkTailSections(sdk), { head: head.join(sep), tail: exit });
  for (const invalid of [sdk + sep + "footer", sdk.slice(0, -2), head.join(sep), "interface ToolArgsMap { exit_plan_mode: {}; }"]) {
    assert.equal(extractSdkTailSections(invalid), null);
  }
  const policy = Object.freeze({ name: "plan:policy", order: 500, text: "P" });
  const status = Object.freeze({ name: "plan:status", order: 501, text: "S" });
  const raw = Object.freeze({ sections: Object.freeze([policy, status, { name: "tools:sdk", text: sdk }]), contexts: [] });
  const next = stabilizePlanPromptAssembly(raw);
  assert.equal(next.sections[0], policy);
  assert.equal(next.sections[1], status);
  assert.equal(next.contexts, raw.contexts);
  assert.equal(next.sections[2].text, head.join(sep));
  assert.equal(next.sections.at(-1).text, exit);
  assert.equal(next.sections.at(-1).interpolate, false);
  assert.equal(stabilizePlanPromptAssembly(next), next);
  assert.equal(stabilizePlanPromptAssembly(raw, { enabled: false }), raw);
  const retired = { sections: [{ name: "tools:sdk", text: sdk, retire: true }] };
  assert.equal(stabilizePlanPromptAssembly(retired), retired);
}

// 4. 真实 plan-mode-ui 插件：验证注册的 plan-mode:protocol order >= 10200 且挂载 system-prompt/assemble 钩子
{
  const home = mkdtempSync(join(tmpdir(), "pmui-pc-"));
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({ version: 1, default: { tier: "assess", scope: "auto", max: false }, sessions: {} }));
  const prevHome = process.env.DSH_HOME;
  const prevEnv = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  process.env.DSH_HOME = home;
  try {
    const { default: plugin } = await import("../lib/index.js?pc=" + Date.now());
    let registeredSection = null;
    const listeners = new Map();
    const systemPrompt = {
      section(spec) { registeredSection = spec; return () => {}; },
      getSectionOrder(name) { return name === "DEPLOYMENT_PERSONA_SUFFIX" ? 10200 : 500; },
    };
    const ctx = {
      systemPrompt,
      webServer: { register: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, cb) => { listeners.set(ev, cb); return () => listeners.delete(ev); },
      get: () => undefined,
      inject: () => {},
      logger: { info() {}, warn() {} },
    };
    plugin.apply(ctx, {});
    ok(registeredSection && registeredSection.name === "plan-mode:protocol" && registeredSection.order === 10211,
      "plan-mode-ui 默认把 plan-mode:protocol 注册在 order=10211（稳定区之后）", String(registeredSection?.order));
    ok(typeof listeners.get("system-prompt/assemble") === "function",
      "plan-mode-ui 挂载了 system-prompt/assemble 前缀稳定钩子");
    // 幂等引用计数挂载：再次在同一个 systemPrompt 上调用 attachPromptCacheStabilizer 不挂第二套监听器，返回独立引用释放函数
    let assembleOnCalls = 0;
    const origOn = ctx.on;
    ctx.on = (ev, cb) => { if (ev === "system-prompt/assemble") assembleOnCalls += 1; return origOn(ev, cb); };
    const offSecond = attachPromptCacheStabilizer(ctx, {});
    ok(typeof offSecond === "function" && assembleOnCalls === 0,
      "同一 ctx.systemPrompt 上重复挂载复用底层实例且不注册第二套监听器");
    if (typeof offSecond === "function") offSecond();
    ctx.on = origOn;
    // 未识别的 SDK 与原生规则保持原样
    const wf = listeners.get("system-prompt/assemble");
    const sample = { sections: [{ name: "plan:policy", text: "P" }, { name: "tools:sdk", text: "SDK" }, { name: "plan-mode:protocol", text: "A" }] };
    const out = await wf(sample, {}, async () => sample);
    assert.equal(out, sample);

    // 环境变量关闭开关
    process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "0";
    ok(isPromptCacheEnabled({}) === false, "DSH_FLASH_PRESETS_PROMPT_CACHE=0 关闭前缀稳定化");
    const outOff = await wf(sample, {}, async () => sample);
    ok(outOff === sample, "关闭后 waterfall 原样放行不做重排");
    delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
    ok(isPromptCacheEnabled({ enabled: false }) === false, "promptCache.enabled=false 关闭前缀稳定化");
    process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "1";
    ok(isPromptCacheEnabled({ enabled: false }) === true, "DSH_FLASH_PRESETS_PROMPT_CACHE=1 优先于 promptCache.enabled=false");

    // 严格 Cordis Proxy（未声明 inject 时直接读 ctx.systemPrompt 抛错，必须优先经 ctx.get 读取且幂等）
    const strictSp = { id: "strict-sp" };
    let strictListener = null;
    let strictOnCount = 0;
    const strictCtx = new Proxy({
      get: (k) => (k === "systemPrompt" ? strictSp : undefined),
      on: (ev, cb) => { if (ev === "system-prompt/assemble") { strictOnCount += 1; strictListener = cb; } return () => { if (ev === "system-prompt/assemble") strictListener = null; }; },
    }, {
      get(target, prop, receiver) {
        if (prop === "systemPrompt") throw new Error('cannot get property "systemPrompt" without inject');
        return Reflect.get(target, prop, receiver);
      },
    });
    const offStrict = attachPromptCacheStabilizer(strictCtx, {});
    ok(typeof offStrict === "function" && typeof strictListener === "function",
      "严格 Cordis Proxy 未 inject systemPrompt 时经 ctx.get 安全挂载");
    const offStrict2 = attachPromptCacheStabilizer(strictCtx, {});
    ok(typeof offStrict2 === "function" && strictOnCount === 1,
      "严格 Cordis Proxy 二次挂载共享底层监听（引用计数=2，不重复注册）");
    // 先释放第一个调用方：底层监听必须仍保持存活，直到第二个调用方也释放
    if (typeof offStrict === "function") offStrict();
    ok(typeof strictListener === "function", "引用计数>0 时先 dispose 首个调用方不提前卸载底层稳定器");
    if (typeof offStrict2 === "function") offStrict2();
    ok(strictListener === null, "最后一个调用方 dispose 后彻底卸载底层稳定器");
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
    if (prevEnv === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = prevEnv;
    try { rmSync(home, { recursive: true, force: true }); } catch {}
  }
}


// Exercise DSH's real projection and rendered SDK. Assert the incremental
// system messages sent to the model, not just the assembled prompt text.
async function probe() {
  const { Context } = await import("@deepseek-ai/cordis");
  const { SystemPrompt, renderPrompt, renderContextSections } = await import("@deepseek-ai/dsh-system-prompt");
  const { renderToolsSdk } = await import("@deepseek-ai/dsh-tool-registry-ptc");
  const { ArraySessionData } = await import("@deepseek-ai/dsh-session-data");
  const ctxRetire = new Context();
  try {
    await ctxRetire.plugin((await import("@deepseek-ai/dsh-session-data-persisted")).default);
    await ctxRetire.plugin((await import("@deepseek-ai/dsh-session-projection")).default);
    await ctxRetire.plugin(SystemPrompt, { includeRuntimeContext: false });
    const scope = ctxRetire.plugin(plugin, { enabled: true });
    await scope;
    const sp = ctxRetire.get("systemPrompt");
    const sessionDataSvc = ctxRetire.get("sessionData");
    const readCommittedNames = (sess) => {
      const entry = sess.readonlyView().getState("systemSections");
      return (entry?.value?.sections || []).map((s) => s.name);
    };
    const makeProjSession = (id, initialEvents = []) => {
      const data = new ArraySessionData({ header: { id }, events: initialEvents.slice(), inheritedEventCount: 0 }, sessionDataSvc);
      const surfaceNodes = initialEvents.map((ev, i) => ({ seq: i, isEmpty: false }));
      const sess = {
        id,
        readonlyView: () => data.readonlyView(),
        get seq() { return data.seq; },
        surface: { nodes: surfaceNodes, systemNodes: surfaceNodes.slice() },
        commitUpdates(updates) {
          for (const u of updates) {
            const seq = data.seq;
            data.append([{ seq, type: "system/message", data: { turn: 1, step: 1, message: u.message } }]);
            surfaceNodes.push({ seq, isEmpty: u.message.content.length === 0 });
            sess.surface.systemNodes.push({ seq, isEmpty: u.message.content.length === 0 });
          }
        },
      };
      return sess;
    };

    const session = makeProjSession("cache");
    const other = makeProjSession("other");
    const schema = name => ({ name, description: "Run " + name,
      parameters: { type: "object", properties: { path: { type: "string" } } },
      output: { type: "object", properties: { ok: { type: "boolean" } } } });
    const tools = [schema("edit"), schema("write")];
    const exit = schema("exit_plan_mode");
    const base = renderToolsSdk(tools);
    const full = renderToolsSdk([...tools, exit]);
    assert.equal(extractSdkTailSections(full).head, base);
    assert.equal(extractSdkTailSections(renderToolsSdk([exit])).head, renderToolsSdk([]));
    let entered = false, active = false, includeExit = false;
    const policy = "Follow only while active. ".repeat(180).trim();
    sp.section({ name: "plan:policy", order: 500, text: c => c.session === session && entered ? policy : "" });
    sp.section({ name: "plan:status", order: 501, replacement: "",
      text: c => c.session === session && entered ? (active ? "active" : "inactive") : "" });
    sp.section({ name: "tools:sdk", order: 1000, interpolate: false,
      text: c => c.session === session && includeExit ? full : base });
    const step = async (s = session) => {
      const input = { agent: { session: s }, session: s };
      const assembly = await sp.assemble(input);
      const updates = assembly.systemUpdates(false);
      const names = updates.flatMap(u => u.message.source.sections.map(x => x.name));
      const text = updates.flatMap(u => u.message.content.map(b => b.text)).join("\n");
      assert.deepEqual(renderContextSections(sp.refreshContext(assembly, input)), []);
      assert.ok(!renderPrompt(assembly).includes("no longer apply"));
      s.commitUpdates(updates);
      return { names, text, assembly };
    };
    assert.ok((await step()).names.includes("tools:sdk"));
    entered = active = includeExit = true;
    const on = await step();
    assert.deepEqual(on.names, ["plan:policy", "plan:status", SDK_TAIL_SECTION]);
    assert.ok(on.text.includes(policy) && !on.text.includes("tools.edit"));
    assert.ok(!(await step(other)).text.includes("exit_plan_mode"));
    active = false;
    assert.deepEqual((await step()).names, ["plan:status"]);
    active = true;
    assert.deepEqual((await step()).names, ["plan:status"]);
    assert.deepEqual((await step()).names, []);
    includeExit = false;
    assert.deepEqual((await step()).names, [SDK_TAIL_SECTION]);
    assert.ok(!readCommittedNames(session).includes(SDK_TAIL_SECTION));
    assert.deepEqual((await step()).names, []);
    includeExit = true;
    assert.deepEqual((await step()).names, [SDK_TAIL_SECTION]);
    await scope.dispose();
    const unloaded = await step();
    assert.ok(unloaded.names.includes("tools:sdk") && unloaded.names.includes(SDK_TAIL_SECTION));
    assert.ok(!readCommittedNames(session).includes(SDK_TAIL_SECTION));
    assert.deepEqual((await step()).names, []);
    const enabled = ctxRetire.plugin(plugin, { enabled: true });
    await enabled;
    assert.ok((await step()).names.includes(SDK_TAIL_SECTION));
    process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "0";
    const disabled = await step();
    assert.ok(disabled.names.includes("tools:sdk") && !readCommittedNames(session).includes(SDK_TAIL_SECTION));
    assert.deepEqual((await step()).names, []);
    console.log("PASS native plan policy/status, SDK tail, isolation, repeated toggle, removal, unload and disable");
  } finally {
    await ctxRetire.stop?.();
  }
}

const saved = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
try {
  delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  await probe();
} catch (error) {
  if (process.env.CI === "true" || process.env.DSH_NODE_MODULES || process.env.DSH_TEST_PTC_REGISTRY === "1" || error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  console.log("SKIP real PTC host unavailable");
} finally {
  if (saved === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = saved;
}
