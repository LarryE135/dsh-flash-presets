// 与 issue133.mjs 相同的真实宿主夹具，额外捕获 pre-step 前的工具和提示词。
import assert from "node:assert/strict";
import { setTimeout as tick } from "node:timers/promises";
import { boot } from "./helpers/progress.mjs";
import { approvedReview } from "./helpers/plan-review.mjs";

const state = async h => (await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body;
const emit = (h, type, data) => h.fire("session/event", h.session, { type, data });

// 修改默认档位不能让已经批准并开始执行的会话重新进入计划模式。
{
  let active = false;
  const calls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_agent, on) => { calls.push(on); active = on; return "committed"; },
  };
  const h = await boot("light", { scope: "auto", services: { planMode } });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { active: true });
  approvedReview(h);
  active = false;
  emit(h, "plan/mode", { active: false });
  assert.equal((await state(h)).indicator, "executing");
  await h.call("POST", "/api/plan-mode/state", { tier: "assess" });
  assert.equal((await state(h)).tier, "assess");
  assert.equal((await state(h)).indicator, "executing");
  emit(h, "step/end", { turn: 1, step: 2 });
  assert.deepEqual(calls, [true]);
  assert.equal((await state(h)).phase, "executing");
}

// 已关闭时 /plan off 不产生 plan/mode。只有成功的命令能撤销在它之前的选择。
for (const outcome of ["success", "error", "newer-selection"]) {
  const calls = [];
  const planMode = {
    get: () => ({ active: false }),
    set: (_agent, on) => { calls.push(on); return "queued"; },
  };
  const h = await boot("off", { scope: "always", services: { planMode } });
  const post = tier => h.call("POST", "/api/plan-mode/state", { tier }, h.session.id);
  await post("light");
  emit(h, "command/run", { name: "plan", args: "off", commandId: "off-1" });
  if (outcome === "newer-selection") await post("assess");
  emit(h, "command/done", { commandId: "off-1", kind: outcome === "error" ? "error" : "success" });
  emit(h, "turn/start", { turn: 1 });
  await h.preStep();
  assert.deepEqual(calls, outcome === "success" ? [] : [true], outcome);
  if (outcome === "success") {
    emit(h, "turn/end", { turn: 1 });
    emit(h, "turn/start", { turn: 2 });
    await h.preStep({ turn: 2 });
    assert.deepEqual(calls, [true], "手动退出不修改后续回合的规划范围");
  }
}

// 仅有命令通道时，未注册或执行失败应恢复插件的规划流程，不能重发 /plan。
for (const mode of ["missing", "unknown", "error"]) {
  const calls = [];
  const commands = {
    ...(mode === "missing" ? { find: () => undefined } : {}),
    execute: async (_agent, line) => {
      calls.push(line);
      return mode === "error" ? { result: { kind: "error" } } : undefined;
    },
  };
  const h = await boot("off", { scope: "auto", services: { commands } });
  await h.call("POST", "/api/plan-mode/state", { tier: "assess" }, h.session.id);
  emit(h, "turn/start", { turn: 2 });
  assert.deepEqual(calls, [], "session.append 内不能直接发命令");
  h.fire("agent/inbox/claimed", { agent: { session: h.session }, turn: 2 });
  if (mode === "missing") assert.match(h.section(), /PHASE 1/, "装配提示词前已知命令不可用");
  await h.preStep({ turn: 2 });
  await tick(0);
  const current = await state(h);
  assert.equal(current.phase, "planning", mode);
  assert.equal(current.native, false);
  assert.equal(current.debug.bridge.sessions, 0);
  assert.match(h.section(), /PHASE 1/);
  assert.deepEqual(calls, mode === "missing" ? [] : ["/plan"]);
}

// 不依赖 DSH_TEST_PTC_REGISTRY：同一实例内两个会话各自合并，重置跟随最新默认。
{
  const calls = [];
  const planMode = {
    get: () => ({ active: false }),
    set: (agent, active) => { calls.push([agent.session.id, active]); return "queued"; },
  };
  const h = await boot("off", { services: { planMode } });
  const other = { id: "other-session", delegationDepth: 0 };
  h.fire("agent/created", { agent: { session: other } });
  const post = async (id, patch) => {
    const result = await h.call("POST", "/api/plan-mode/state", patch, id);
    assert.equal(result.status, 200);
  };
  await post(h.session.id, { tier: "light" });
  await post(other.id, { tier: "assess" });
  await post(other.id, { reset: true });
  await post(h.session.id, { tier: "assess" });
  await tick(0);
  assert.deepEqual(calls, []);
  h.fire("session/event", other, { type: "turn/start", data: { turn: 1 } });
  assert.deepEqual(calls, []);
  h.fire("session/event", h.session, { type: "turn/start", data: { turn: 1 } });
  await h.preStep();
  assert.deepEqual(calls, [[h.session.id, true]]);
}

if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
  const { Context } = await import("@deepseek-ai/cordis");
  const { default: Tools } = await import("@deepseek-ai/dsh-tools");
  const { NativeToolRegistry, ToolStep } = await import("@deepseek-ai/dsh-tools/pipeline");
  const { PlanModeController, planProjectionDefinition: projection } = await import("@deepseek-ai/dsh-plan-mode");
  const ctx = new Context();
  let state = projection.init();
  let open = false;
  const events = [], injected = [], sections = [];
  const h = await boot("off", { scope: "auto", config: { promptCache: { enabled: false } }, services: {
    planMode: { get: a => ctx.planMode.get(a), set: (a, v) => ctx.planMode.set(a, v) },
  } });
  const emit = (type, data) => h.fire("session/event", h.session, { type, data });
  h.session.append = (type, data) => {
    state = projection.apply(state, { type, data });
    if (type === "plan/mode") events.push(data.active);
    emit(type, data);
  };
  const agent = { session: h.session, inject: m => injected.push(m.source.summary), steer() {} };
  h.fire("agent/created", { agent });
  ctx.provide("agents", { list: () => [agent], turnBoundaryOf: () => ({ openTurnStartSeq: open ? 1 : null }) });
  ctx.provide("systemPrompt", { tools() {}, section(s) { sections.push(s); }, getSectionOrder: () => 500 });
  ctx.provide("sessionProjections", { register: async () => ({ stateOf: () => state }) });
  await ctx.plugin(Tools);
  const root = ctx.tools.setRoot(new NativeToolRegistry());
  const off = ctx.on("agent/pre-step", h.handlers.get("agent/pre-step"), { prepend: true });
  const select = async tier => {
    const result = await h.call("POST", "/api/plan-mode/state", { tier }, h.session.id);
    assert.equal(result.status, 200);
    assert.equal(result.body.tier, tier);
    await tick(0); // 跨宏任务，不能靠同一 tick 的写入去重过关
  };
  const request = async (turn, step, active, notices) => {
    const messages = step === 1 ? [{ source: { kind: "user" }, content: [{ type: "text", text: "hi" }] }] : [];
    if (step === 1) { open = true; emit("turn/start", { turn }); }
    for (const message of messages) h.fire("agent/inbox/claimed", { agent, message, turn });
    const tools = ToolStep.capture(ctx.tools, agent).declarations.map(d => d.name);
    const guidance = sections.map(s => s.text({ agent })).join("\n");
    const protocol = h.section();
    const signal = new AbortController().signal;
    const decision = await ctx.waterfall("agent/pre-step", { agent, turn, step, messages, signal }, () => ({ kind: "enter", messages }));
    assert.equal(state.active, active);
    assert.equal(tools.includes("exit_plan_mode"), events.includes(true));
    assert.equal(guidance.includes("Plan mode is active."), active);
    const switches = decision.messages.filter(m => m.source?.kind === "plan-mode");
    assert.equal(switches.length, notices);
    if (notices) assert.match(switches[0].source.summary, active ? /to plan mode/ : /back to the default mode/);
    emit("step/start", { turn, step });
    return protocol;
  };
  try {
    await ctx.plugin(PlanModeController, { section: "Plan first." });
    await select("light");
    await select("off");
    assert.deepEqual({ events, injected }, { events: [], injected: [] });
    await request(1, 1, false, 0);
    emit("step/end", { turn: 1, step: 1 });
    emit("turn/end", { turn: 1 });
    open = false;
    await select("light");
    await select("off");
    await select("assess");
    assert.deepEqual(events, []);
    assert.match(await request(2, 1, true, 1), /supplements plan:policy/);
    await select("off");
    await select("light");
    emit("step/end", { turn: 2, step: 1 });
    await request(2, 2, true, 0);
    await select("off");
    emit("step/end", { turn: 2, step: 2 });
    await request(2, 3, false, 1);
    // 上一步结束时选择了进入，但宿主拒绝了下一步；在下一轮前又关闭。
    await select("light");
    emit("step/end", { turn: 2, step: 3 });
    const signal = new AbortController().signal;
    const rejected = await ctx.waterfall("agent/pre-step", { agent, turn: 2, step: 4, messages: [], signal }, () => ({ kind: "reject" }));
    assert.equal(rejected.kind, "reject");
    assert.equal(ctx.planMode.get(agent).pending, true);
    emit("turn/end", { turn: 2 });
    open = false;
    await select("off");
    await request(3, 1, false, 0);
    assert.deepEqual(events, [true, false]);
    assert.deepEqual(injected, []);
    emit("step/end", { turn: 3, step: 1 });
    emit("turn/end", { turn: 3 });
    open = false;
    // 已有手动 /plan 时先切面板，再手动 /plan off，后一次原生操作优先。
    assert.equal(ctx.planMode.set(agent, true), "committed");
    await select("assess");
    assert.equal(ctx.planMode.set(agent, false), "committed");
    await request(4, 1, false, 0);
    assert.deepEqual(events, [true, false, true, false]);
    assert.equal((await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body.debug.bridge.sessions, 0);
    console.log("PASS 真实 DSH：每次装配只应用最终档位，通知、工具、状态一致");
  } finally {
    off();
    root();
    await ctx.stop?.();
  }
}
