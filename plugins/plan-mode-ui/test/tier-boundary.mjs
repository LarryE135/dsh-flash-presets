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

// 第十五轮 P1-2：单会话已批准进入 executing 后，点「恢复全局默认」(reset: true) 不能被拖回计划模式。
{
  let active = false;
  const calls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_agent, on) => { calls.push(on); active = on; return "committed"; },
  };
  const h = await boot("light", { scope: "auto", services: { planMode } });
  await h.call("POST", "/api/plan-mode/state", { tier: "assess" }, h.session.id);
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { active: true });
  approvedReview(h);
  active = false;
  emit(h, "plan/mode", { active: false });
  assert.equal((await state(h)).indicator, "executing");
  const resetRes = await h.call("POST", "/api/plan-mode/state", { reset: true }, h.session.id);
  assert.equal(resetRes.status, 200);
  assert.equal((await state(h)).tier, "light");
  assert.equal((await state(h)).indicator, "executing");
  emit(h, "step/end", { turn: 1, step: 2 });
  assert.deepEqual(calls, [true], "单会话 reset:true 不得把 executing 会话拖回计划模式");
  assert.equal((await state(h)).phase, "executing");
}

// 第十五轮 P1-3：全局默认改档与单会话 off 不得隐藏活跃的手动 /plan 指示器，也不得清空其研判交互状态。
{
  let active = false;
  const planMode = {
    get: () => ({ active }),
    set: (_agent, on) => { active = on; return "committed"; },
  };
  const h = await boot("assess", { scope: "auto", services: { planMode } });
  active = true;
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { active: true });
  emit(h, "assistant/message", { message: { content: [{ type: "text", text: "方案如下" }] } });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "同意方案" }] });
  // 全局默认切 off：手动 /plan 非本插件归属，指示器必须保持 planning 而非被隐藏成 off
  await h.call("POST", "/api/plan-mode/state", { tier: "off" });
  assert.equal((await state(h)).indicator, "planning", "全局默认切 off 不隐藏手动 /plan");
  // 单会话显式点 off：同样不能隐藏手动 /plan
  await h.call("POST", "/api/plan-mode/state", { tier: "off" }, h.session.id);
  assert.equal((await state(h)).indicator, "planning", "单会话 off 不隐藏手动 /plan");
}

// 第十五轮 P1-4：仅命令通道在多步回合 Step 2+ 切档时，不得在 next() 前触发 /plan（避免 Step 2 工具/提示词与旁白矛盾），延到 next() 后再排队。
{
  const order = [];
  const commands = {
    find: (_agent, name) => (name === "plan" ? { name: "plan" } : undefined),
    execute: async (_agent, line) => { order.push("cmd:" + line); return { result: { kind: "success" } }; },
  };
  const h = await boot("off", { scope: "auto", services: { commands } });
  emit(h, "turn/start", { turn: 1 });
  await h.preStep({ turn: 1, step: 1 });
  await h.call("POST", "/api/plan-mode/state", { tier: "light" }, h.session.id);
  emit(h, "step/end", { turn: 1, step: 1 });
  assert.deepEqual(order, [], "step/end 不在 session.append 内重入命令");
  const preStepFn = h.handlers.get("agent/pre-step");
  await preStepFn({ agent: { session: h.session }, turn: 1, step: 2, messages: [], signal: new AbortController().signal }, async () => {
    order.push("next:step2");
    return { kind: "enter", messages: [] };
  });
  await tick(0);
  assert.deepEqual(order, ["next:step2", "cmd:/plan"], "Step 2+ 命令通道在 next() 之后再触发 /plan");
}

// 第十五轮 P1-5：插件打开计划模式后，闲置点 off，再手动 /plan fix the bug → 不得在 turn/start 被退出或 releaseIfOff 误关；闲置裸 /plan 清除滞留 off 指示器。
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
  emit(h, "step/end", { turn: 1, step: 1 });
  emit(h, "turn/end", { turn: 1 });
  calls.length = 0;
  await h.call("POST", "/api/plan-mode/state", { tier: "off" }, h.session.id);
  assert.equal((await state(h)).indicator, "off");
  // 用户手动输入 /plan fix the bug（原生已开着，set(true) 为 noop，不发 plan/mode）
  emit(h, "command/run", { name: "plan", args: "fix the bug", commandId: "p-on-1" });
  emit(h, "command/done", { commandId: "p-on-1", kind: "success" });
  assert.equal((await state(h)).indicator, "armed", "手动 /plan 后指示器恢复 armed");
  emit(h, "turn/start", { turn: 2 });
  await h.preStep({ turn: 2, step: 1 });
  assert.deepEqual(calls, [], "手动 /plan <msg> 不得被早先未落地的 off 或 releaseIfOff 退出");
}

// 第十五轮 P2-1 / P2-3 / P2-4：assess 切档同步 recordPlanning；action=plan-off 抑制同边界自动进入；scope=first 已规划不虚报 armed。
{
  let active = false;
  const calls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_agent, on) => { calls.push(on); const prev = active; active = on; return on ? "queued" : (prev ? "committed" : "noop"); },
  };
  const h = await boot("off", { scope: "always", services: { planMode } });
  await h.call("POST", "/api/plan-mode/state", { tier: "assess" }, h.session.id);
  emit(h, "turn/start", { turn: 1 });
  assert.equal((await state(h)).phase, "planning", "P2-1: hasSetter 下 UI 切 assess 同步写入 phase=planning");
  emit(h, "turn/end", { turn: 1 });
  active = false;
  calls.length = 0;
  // P2-3: 闲置切 light 后调 action=plan-off，下一轮不自动进入
  await h.call("POST", "/api/plan-mode/state", { tier: "light" }, h.session.id);
  const offRes = await h.call("POST", "/api/plan-mode/state", { action: "plan-off" }, h.session.id);
  assert.equal(offRes.status, 200);
  calls.length = 0;
  emit(h, "turn/start", { turn: 2 });
  await h.preStep({ turn: 2, step: 1 });
  assert.deepEqual(calls, [], "P2-3: action=plan-off 后下一边界不再自动重进");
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

    // 第十五轮 P1-1（真实 PlanModeController）：回合末步 step/end 排队 pending:true 后回合结束，
    // 空闲指示器必须反映 pending=true（armed），且空闲 /plan off 取消 pending 后必须清归属且不重进。
    await select("off");
    await request(5, 1, false, 0);
    await select("assess");
    emit("step/end", { turn: 5, step: 1 });
    emit("turn/end", { turn: 5 });
    open = false;
    assert.equal(ctx.planMode.get(agent).pending, true);
    assert.equal((await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body.indicator, "armed", "P1-1: 回合末步排队 pending:true 后空闲指示器应为 armed");
    // 模拟用户空闲执行 /plan off（PlanModeController 取消 pending，返回 cancelled 且不发 plan/mode）
    emit("command/run", { name: "plan", args: "off", commandId: "idle-off-1" });
    assert.equal(ctx.planMode.set(agent, false), "cancelled");
    emit("command/done", { commandId: "idle-off-1", kind: "success" });
    const afterIdleOff = (await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body;
    assert.equal(afterIdleOff.indicator, "off", "P1-1: 空闲 /plan off 后指示器回落 off");
    assert.equal(afterIdleOff.debug.bridge.sessions, 0, "P1-1: 空闲 /plan off 清理残留归属");
    // 下一回合即使长提示词/重规划也不应受旧选择影响意外重进
    await request(6, 1, false, 0);
    emit("step/end", { turn: 6, step: 1 });
    emit("turn/end", { turn: 6 });
    open = false;

    // 反向 P1-1：插件开启态末步切 off -> pending:false，回合结束后空闲指示器必须为 off（而非 armed）
    await select("light");
    await request(7, 1, true, 1);
    await select("off");
    emit("step/end", { turn: 7, step: 1 });
    emit("turn/end", { turn: 7 });
    open = false;
    assert.equal(ctx.planMode.get(agent).pending, false);
    assert.equal((await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body.indicator, "off", "P1-1 反向: 末步切 off 排队 pending:false 后空闲指示器应为 off");
    // 下一回合提交挂起退出，再验证闲置手动 /plan 清除滞留 off 指示器（P1-5 另一半）
    await request(8, 1, false, 1);
    emit("step/end", { turn: 8, step: 1 });
    emit("turn/end", { turn: 8 });
    open = false;
    await select("light");
    await select("off");
    assert.equal(ctx.planMode.set(agent, true), "committed");
    assert.equal((await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body.indicator, "armed", "P1-5: 闲置手动进入原生计划清除滞留 off，指示器为 armed");
    assert.equal(ctx.planMode.set(agent, false), "committed");
    console.log("PASS 真实 DSH：每次装配只应用最终档位，通知、工具、状态一致");
  } finally {
    off();
    root();
    await ctx.stop?.();
  }
}
