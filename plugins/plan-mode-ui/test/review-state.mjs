import assert from "node:assert/strict";
import { boot } from "./helpers/progress.mjs";
import { approvedReview } from "./helpers/plan-review.mjs";
import { reviewTimeoutReason, maskCodeForReview } from "../lib/review-guard.js";

// 第十四轮 P2-04: review-guard.js 词法绕过与 O(N²) 回归测试
{
  const rc = (code) => ({ name: "run_code", arguments: { code, timeoutMs: 120000 } });
  // (a) `of` 不是正则前缀关键字：of / 2 不得开启假正则吞掉后续调用；of["exit_plan_mode"]() 也必须拦截
  assert.equal(typeof reviewTimeoutReason(rc('const of = 10; const x = of / 2; await tools.exit_plan_mode({ plan: "# p" }); // /')), "string",
    "P2-04(a): of / 2 不得误判为正则字面量从而绕过 exit_plan_mode 守卫");
  assert.equal(typeof reviewTimeoutReason(rc('const of = tools; await of["exit_plan_mode"]({ plan: "# p" });')), "string",
    "P2-04(a): of['exit_plan_mode']() 作为属性方括号访问被拦截");
  assert.equal(reviewTimeoutReason(rc('const of = 10; const x = of / 2; const s = "exit_plan_mode /";')), undefined,
    "P2-04(a): of / 2 后字符串里的 exit_plan_mode 不误报");

  // (b) `//` 单行注释遇到 \r / \u2028 / \u2029 必须终止，不得吞掉下一行真实调用
  for (const [label, sep] of [["CR (\\r)", "\r"], ["LS (\\u2028)", "\u2028"], ["PS (\\u2029)", "\u2029"]]) {
    assert.equal(typeof reviewTimeoutReason(rc("// comment" + sep + 'await tools.exit_plan_mode({ plan: "# p" });')), "string",
      "P2-04(b): 单行注释遇到 " + label + " 终止，捕获后续 exit_plan_mode");
    assert.equal(typeof reviewTimeoutReason(rc('const { "exit_plan_mode" // c' + sep + ': fn } = tools; await fn({ plan: "# p" });')), "string",
      "P2-04(b): followedByColon 单行注释遇到 " + label + " 终止，保留字符串键");
  }

  // (c) \u{...} 线性扫描（最多 12 位十六进制），防 O(N²) 回退；合法转义仍拦截
  assert.equal(typeof reviewTimeoutReason(rc('await tools.\\u{65}xit_plan_mode({ plan: "# p" });')), "string",
    "P2-04(c): 合法 \\u{65} 标识符转义仍被拦截");
  assert.equal(typeof reviewTimeoutReason(rc('await tools.\\u{000000000065}xit_plan_mode({ plan: "# p" });')), "string",
    "P2-04(c): 12 位前导零 \\u{000000000065} 仍被拦截");
  for (const [label, payload] of [
    ["20000x \\u{", "\\u{".repeat(20000)],
    ["10000x \\u{000000000000", "\\u{000000000000".repeat(10000)],
  ]) {
    const t0 = performance.now();
    maskCodeForReview(payload);
    const dt = performance.now() - t0;
    assert.ok(dt < 100, "P2-04(c): " + label + " 严格线性 O(N) < 100 ms（实测 " + dt.toFixed(1) + " ms）");
  }
}

const state = async h => (await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body;
const progress = async h => (await h.call("GET", "/api/plan-mode/progress", null, h.session.id)).body.plan;
const leave = h => h.call("POST", "/api/plan-mode/state", { action: "plan-off" }, h.session.id);
const emit = (h, type, data) => h.fire("session/event", h.session, { type, data });

// /plan off 只发 { active: false }，没有 reason。助手输出过文本或 scope=first 记过规划都不能证明用户点了批准。
for (const tier of ["light", "assess"]) {
  const h = await boot(tier);
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { active: true });
  emit(h, "assistant/message", { message: { content: [{ type: "text", text: "评审超时，请确认。" }] } });
  h.fire("tools/result", { agent: { session: h.session }, name: "exit_plan_mode", callId: "aborted" },
    { isError: true, error: { info: { code: "ASK_ABORTED" } } });
  assert.equal((await progress(h)).native, true);
  assert.equal((await state(h)).indicator, "planning");
  assert.equal((await progress(h)).approved, false);
  emit(h, "turn/end", { turn: 1 });
  emit(h, "turn/start", { turn: 2 });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "做" }] });
  emit(h, "plan/mode", { active: false });
  assert.equal((await state(h)).indicator, "off");
  assert.deepEqual(await progress(h), { native: false, planned: false, approved: false });
  emit(h, "plan/mode", { active: true });
  approvedReview(h);
  assert.equal((await progress(h)).approved, false, "批准待提交时仍由原生计划模式接管");
  emit(h, "plan/mode", { active: false });
  assert.equal((await state(h)).indicator, "executing", "纯 PTC 审批无需助手正文");
  assert.equal((await progress(h)).approved, true);
  emit(h, "plan/mode", { active: true });
  assert.equal((await state(h)).indicator, "planning", "同回合重进也要清除旧批准");
  emit(h, "plan/mode", { active: false });
  assert.equal((await state(h)).indicator, "off", "同一回执只消费一次");
  emit(h, "plan/mode", { active: true });
  h.fire("tools/result", { agent: { session: { id: "another-session" } }, name: "exit_plan_mode", callId: "foreign" },
    { isError: false, value: { approved: true } });
  emit(h, "plan/mode", { active: false });
  assert.equal((await state(h)).indicator, "off", "不消费其他会话的回执");
}

// 原生服务拒绝、仅排队或尚未落盘时，HTTP 响应不能提前宣布已退出。
{
  const noService = await boot("assess");
  emit(noService, "plan/mode", { active: true });
  const failed = await leave(noService);
  assert.equal(failed.status, 409);
  assert.equal(failed.body.native, true);
  assert.equal((await state(noService)).native, true);
  const h = await boot("light", { services: { planMode: { set: () => "queued", get: () => ({ active: true, pending: false }) } } });
  const queued = await leave(h);
  assert.equal(queued.status, 202);
  assert.equal(queued.body.native, true);
  assert.equal(queued.body.pending, true);
  assert.equal((await progress(h)).native, true);
}

// 0.3 宿主矩阵通过真实工具管线、投影归约、提示词段和 pre-step，模拟答题、会话和持久化。
if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
  const { Context } = await import("@deepseek-ai/cordis");
  const { default: Tools } = await import("@deepseek-ai/dsh-tools");
  const { NativeToolRegistry } = await import("@deepseek-ai/dsh-tools/pipeline");
  const { PlanModeController, planProjectionDefinition: projection } = await import("@deepseek-ai/dsh-plan-mode");
  const { stabilizePlanPromptAssembly } = await import("../lib/prompt-cache.js");
  const ctx = new Context();
  const sections = [];
  let allow = false, open = false, snapshot = projection.init();
  const planMode = { get: agent => ctx.get("planMode").get(agent), set: (agent, value) => ctx.get("planMode").set(agent, value) };
  const h = await boot("assess", { services: { planMode } });
  h.session.append = (type, data) => {
    snapshot = projection.apply(snapshot, { type, data });
    emit(h, type, data);
  };
  const agent = { session: h.session, inject() {} };
  const policy = () => stabilizePlanPromptAssembly({
    sections: sections.map(s => ({ name: s.name, text: s.text({ agent }) })), contexts: [],
  }).sections.some(s => s.name === "plan:status" && s.text.startsWith("Plan mode is active."));
  const signal = new AbortController().signal;
  const nextStep = () => ctx.waterfall("agent/pre-step", { agent, signal }, () => ({ kind: "enter", messages: [] }));
  ctx.provide("agents", { list: () => [agent], turnBoundaryOf: () => ({ openTurnStartSeq: open ? 1 : null }) });
  ctx.provide("systemPrompt", { tools() {}, section: s => sections.push(s), getSectionOrder: () => 500 });
  ctx.provide("sessionProjections", { register: async () => ({ stateOf: () => snapshot }) });
  ctx.provide("userQuestions", { ask: async () => {
    if (!allow) throw Object.assign(new Error("review expired"), { code: "ASK_ABORTED" });
    return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
  } });
  await ctx.plugin(Tools);
  const tools = ctx.get("tools");
  const removeRoot = tools.setRoot(new NativeToolRegistry());
  const off = ctx.on("tools/result", (exec, result) => h.fire("tools/result", exec, result), { global: true });
  try {
    await ctx.plugin(PlanModeController, { section: "You are in plan mode." });
    const run = async id => (await tools.execute({
      agent, signal, calls: [{ type: "tool-call", name: "exit_plan_mode", id, arguments: JSON.stringify({ plan: "# Test" }) }],
    })).results[0].result;
    planMode.set(agent, true);
    open = true;
    emit(h, "turn/start", { turn: 1 });
    const aborted = await run("expired");
    assert.ok(aborted.isError && JSON.stringify(aborted.content).includes("review expired"), JSON.stringify(aborted));
    emit(h, "turn/end", { turn: 1 });
    emit(h, "turn/start", { turn: 2 });
    assert.equal((await state(h)).native, true);
    assert.equal(policy(), true);
    allow = true;
    const result = await run("approved");
    assert.equal(result.value?.approved, true, JSON.stringify(result));
    assert.equal(policy(), false);
    await nextStep();
    assert.equal((await state(h)).indicator, "executing");
    assert.equal((await progress(h)).approved, true);
    assert.equal(policy(), false);
    planMode.set(agent, true);
    await nextStep();
    assert.equal(policy(), true);
    assert.equal((await leave(h)).status, 202);
    await nextStep();
    assert.equal((await state(h)).indicator, "off");
    assert.equal((await progress(h)).approved, false);
    assert.equal(policy(), false);
  } finally { off(); removeRoot(); await ctx.stop?.(); }
}
console.log("review-state: #120 评审超时、重试、真实批准与手动退出通过");
