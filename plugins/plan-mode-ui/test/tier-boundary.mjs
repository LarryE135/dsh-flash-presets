// 与 issue133.mjs 相同的真实宿主夹具，额外捕获 pre-step 前的工具和提示词。
import assert from "node:assert/strict";
import { setTimeout as tick } from "node:timers/promises";
import { boot } from "./helpers/progress.mjs";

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
    console.log("PASS 真实 DSH：每次装配只应用最终档位，通知、工具、状态一致");
  } finally {
    off();
    root();
    await ctx.stop?.();
  }
}
