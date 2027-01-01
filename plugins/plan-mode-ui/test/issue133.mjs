// Issue #133 回归测试：
// 1. 计划/执行期间用户插话（mid-turn steering）不得借助残留 turnOpening 重进计划模式；
// 2. exit_plan_mode 批准后若回合在 pre-step 提交前提前结束/打断，pendingApproval 保留，下次 pre-step 仍识别为批准而非取消；
// 3. 上一回合漏发 turn/end 时，新回合 turn/start 清理陈旧 phaseRecords，指示器不卡在「计划中」；
// 4. DSH 0.3.x 顺序下（turn/start -> pre-step(claimed) -> user/message），第 2 回合重规划在 step=1 pre-step 即同步提交，不延迟到执行中途；
// 5. 原生计划模式明确未激活时，review-guard 不再对提及 exit_plan_mode 的 run_code 误拦；计划激活时重试提示提醒保留 code 与 description。
import assert from "node:assert/strict";
import { boot } from "./helpers/progress.mjs";
import { approvedReview } from "./helpers/plan-review.mjs";

const state = async (h) => (await h.call("GET", "/api/plan-mode/state", null, h.session.id)).body;
const progress = async (h) => (await h.call("GET", "/api/plan-mode/progress", null, h.session.id)).body.plan;
const emit = (h, type, data) => h.fire("session/event", h.session, { type, data });

// ── 用例 1：builtinPlanActive 提前返回后退出计划模式，再插话绝不重进计划模式 ──
{
  let active = true;
  const setCalls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_ag, v) => { setCalls.push(v); active = v; return "committed"; },
  };
  const h = await boot("light", {
    scope: "always",
    services: { planMode },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
  });
  emit(h, "turn/start", { turn: 1 });
  // builtinPlanActive=true 提前返回后，计划被批准并退出，尚未有助手消息时用户插话
  approvedReview(h);
  active = false;
  emit(h, "plan/mode", { turn: 1, active: false });
  assert.equal((await state(h)).indicator, "executing");
  emit(h, "user/message", {
    source: { kind: "user" },
    content: [{ type: "text", text: "顺便把刚才说的日志格式也一起改一下并重新验证一遍" }],
  });
  assert.deepEqual(setCalls, [], "计划退出后同回合插话绝不能再次调用 planMode.set(true)");
  assert.equal((await state(h)).indicator, "executing", "插话后仍保持执行中而非切回计划中");
  emit(h, "turn/end", { turn: 1 });
  assert.equal((await state(h)).indicator, "planned", "执行结束后应为已计划而非计划中");
  console.log("PASS #133-1 计划退出后插话不重进计划模式，收尾保持 planned");
}

// ── 用例 2：批准后回合在 pre-step 提交前结束，下次 pre-step 提交 plan/mode{active:false} 仍识别为批准 ──
{
  let active = true;
  const setCalls = [];
  const planMode = {
    get: () => ({ active, pending: false }),
    set: (_ag, v) => { setCalls.push(v); active = v; return "committed"; },
  };
  const h = await boot("light", {
    scope: "first",
    services: { planMode },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
  });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });
  // 批准成功，但未及下次 pre-step 回合就被打断结束
  approvedReview(h);
  h.fire("tools/result", { agent: { session: h.session }, name: "exit_plan_mode" },
    { isError: true, value: { code: "PLAN_NOT_ACTIVE" } });
  emit(h, "turn/end", { turn: 1 });
  // 用户离开超过 5 分钟，期间面板轮询和新回合都可能触发 pruneStale。
  const now = Date.now;
  try {
    Date.now = () => now() + 6 * 60_000;
    await state(h);
    emit(h, "turn/start", { turn: 2 });
    active = false;
    emit(h, "plan/mode", { turn: 2, active: false });
  } finally { Date.now = now; }
  assert.equal((await state(h)).indicator, "executing", "延迟提交的批准仍应进入 executing 而非被误判取消");
  assert.equal((await progress(h)).approved, true);
  assert.equal((await progress(h)).planned, true);
  emit(h, "turn/end", { turn: 2 });
  assert.equal((await state(h)).indicator, "planned");
  // scope=first 下第 3 回合不应再重进计划模式
  emit(h, "turn/start", { turn: 3 });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "继续完善" }] });
  assert.deepEqual(setCalls, [], "scope=first 批准保留后第 3 回合不应重进计划模式");
  console.log("PASS #133-2 批准后回合提前结束，延迟提交 plan/mode{active:false} 仍识别为批准");
}

// ── 用例 3：上回合漏发 turn/end 时，新回合 turn/start 清除陈旧 phaseRecords ──
{
  const h = await boot("assess", { scope: "first" });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "先做个方案" }] });
  assert.equal((await state(h)).indicator, "planning");
  // 模拟 turn 1 漏发 turn/end，直接进入 turn 2（scope=first 不应再规划）
  emit(h, "turn/start", { turn: 2 });
  assert.equal((await state(h)).phase, "idle", "新回合开始时应清理上一回合残留的 planning 记录");
  assert.equal((await state(h)).indicator, "off", "不再卡在计划中");
  console.log("PASS #133-3 漏发 turn/end 后新回合立即清理陈旧 planning 状态");
}

// ── 用例 4：原生计划模式明确未激活时，review-guard 放行 exit_plan_mode；激活时提醒保留 code 与 description ──
{
  let active = false;
  const guards = [];
  const h = await boot("light", {
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
    tools: { guard: (g) => { guards.push(g); return () => {}; } },
  });
  assert.equal(guards.length, 1);
  const rcExit = {
    name: "run_code",
    arguments: { code: 'await tools.exit_plan_mode({ plan: "# Plan" });', description: "submit plan" },
    agent: { session: h.session },
  };
  const rcAsk = {
    name: "run_code",
    arguments: { code: "await tools.ask_user_question({ questions: [] });", description: "ask user" },
    agent: { session: h.session },
  };
  assert.equal(guards[0](rcExit), undefined, "原生计划模式已关闭时不再误拦 exit_plan_mode");
  assert.equal(typeof guards[0](rcAsk), "string", "ask_user_question 不受计划模式开关影响，仍需 timeoutMs: 600000");
  active = true;
  const reason = guards[0](rcExit);
  assert.equal(typeof reason, "string", "原生计划模式开启时仍拦截不足 timeoutMs 的 exit_plan_mode");
  assert.match(reason, /timeoutMs: 600000/);
  assert.match(reason, /keep both code and description/);
  console.log("PASS #133-4 计划模式关闭时 review-guard 不误拦 exit_plan_mode，开启时提示保留 description");
}

// 不带 turn 的首条事件、纯图片和合成消息都必须消费开场判定。
for (const prompt of [null, { type: "image" }, { type: "text", text: "PHASE 2 resumed" }]) {
  const calls = [];
  const planMode = { get: () => ({ active: false }), set: (_a, v) => { calls.push(v); return "queued"; } };
  const h = await boot("light", { services: { planMode } });
  emit(h, "turn/start", prompt ? { turn: 2 } : {});
  if (prompt) emit(h, "user/message", { source: { kind: "user" }, content: [prompt] });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "插话" }] });
  await h.preStep({ turn: 2 });
  assert.deepEqual(calls, prompt ? [] : [true]);
}

// 等待请求期间用户手动进入，插件不接管。
{
  let active = false;
  const calls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_agent, value) => { calls.push(value); return "noop"; },
  };
  const h = await boot("off", { services: { planMode } });
  await h.call("POST", "/api/plan-mode/state", { tier: "light" }, h.session.id);
  active = true;
  emit(h, "turn/start", { turn: 1 });
  await h.call("POST", "/api/plan-mode/state", { tier: "off" }, h.session.id);
  emit(h, "step/end", { turn: 1, step: 1 });
  assert.deepEqual(calls, [], "切 off 不应退出用户自己开的计划模式");
}

// 回合内排队退出后又切回，session 和默认设置都要覆盖待提交的退出。
for (const global of [false, true]) {
  let active = false;
  const calls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_a, value) => {
      calls.push(value);
      if (!value) return "queued";
      if (active) return "cancelled";
      active = true;
      return "committed";
    },
  };
  const h = await boot("light", { services: { planMode } });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });
  for (const tier of ["off", "light"]) {
    const res = await h.call("POST", "/api/plan-mode/state", { tier }, global ? undefined : h.session.id);
    assert.equal(res.status, 200);
    emit(h, "step/end", { turn: 1, step: tier === "off" ? 1 : 2 });
  }
  assert.deepEqual(calls, [true, false, true], "切回时撤销 queued leave");
}

// ── 第十一轮审计 P1-7：builtinPlanActive 提前返回消费 userPrompts，后续非用户自动续跑回合不重进计划模式 ──
{
  let active = true;
  const setCalls = [];
  const planMode = {
    get: () => ({ active }),
    set: (_ag, v) => { setCalls.push(v); active = v; return "committed"; },
  };
  const h = await boot("light", {
    scope: "auto",
    services: { planMode },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
  });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "请把整套计划重构并重新梳理一遍架构设计方案" }] });
  emit(h, "turn/start", { turn: 2 });
  approvedReview(h);
  active = false;
  emit(h, "plan/mode", { turn: 2, active: false });
  emit(h, "turn/end", { turn: 2 });
  // Turn 3 为无 user/message 的自动续跑（如 /goal），不能消费 Turn 2 遗留的 prompt 再次进入计划模式
  emit(h, "turn/start", { turn: 3 });
  assert.deepEqual(setCalls, [], "P1-7 builtinPlanActive 提前返回后不得在无用户输入续跑回合重进计划模式");
  console.log("PASS #133-6 P1-7 builtinPlanActive 消费 userPrompts，续跑回合不误重进");
}

// ── 第十一轮审计 P1-8：回合内切 tier->off 清除 phaseRecords，停止引导；全局 off 也清理已无活 agent 的 bridgeTier ──
{
  const steers = [];
  const h = await boot("light", { scope: "first" });
  const offAgent = { session: h.session, steer: (msg) => steers.push(msg) };
  h.fire("agent/created", { agent: offAgent });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "user/message", { source: { kind: "user" }, content: [{ type: "text", text: "写个方案" }] });
  assert.equal((await state(h)).indicator, "planning");
  const offRes = await h.call("POST", "/api/plan-mode/state", { tier: "off" }, h.session.id);
  assert.equal(offRes.status, 200);
  assert.equal((await state(h)).indicator, "off", "P1-8 回合内切 off 后立即清除 planning 指示器");
  await h.fire("agent/turn-stopping", { agent: offAgent, turn: 1 });
  assert.equal(steers.length, 0, "P1-8 切 off 后 turn-stopping 不再发引导");
  console.log("PASS #133-7 P1-8 回合内切 off 清理 phaseRecords 且停止引导");
}

// ── 第十一轮审计 P1-9：/plan off 命令回退排队后同回合切回 light，撤销排队退出 ──
{
  const cmds = [];
  const commands = { execute: async (_a, cmd) => { cmds.push(cmd); return { result: { kind: "success" } }; } };
  const h = await boot("light", { services: { commands } });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });
  await new Promise((r) => setTimeout(r, 50));
  await h.call("POST", "/api/plan-mode/state", { tier: "off" }, h.session.id);
  await h.preStep({ step: 2, messages: [] });
  await h.call("POST", "/api/plan-mode/state", { tier: "light" }, h.session.id);
  await h.preStep({ step: 3, messages: [] });
  assert.ok(cmds.includes("/plan off") && cmds.filter((c) => c === "/plan").length >= 2,
    "P1-9 /plan off 后未收到 active:false 前切回 light 应补发 /plan 撤销退出: " + JSON.stringify(cmds));
  console.log("PASS #133-8 P1-9 /plan off 回退排队后切回 light 撤销退出");
}

// 命令通道没有原生投影。延迟 /plan 期间切档不能留下假的 active，也不能让退出先完成。
for (const [tier, entered, left] of [
  ["assess", false, false],
  ["off", true, true],
  ["off", false, false],
  ["off", true, false],
]) {
  const lines = [];
  let resolveEnter;
  const commands = { execute(_agent, line) {
    lines.push(line);
    if (line === "/plan") return new Promise(resolve => { resolveEnter = resolve; });
    if (!left) return { result: { kind: "error" } };
    emit(h, "plan/mode", { turn: 1, active: false });
    return { result: { kind: "success" } };
  } };
  const h = await boot("light", { services: { commands }, scope: "first" });
  emit(h, "turn/start", { turn: 1 });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(lines, ["/plan"]);
  await h.call("POST", "/api/plan-mode/state", { tier }, h.session.id);
  await h.preStep({ step: 2, messages: [] });
  assert.deepEqual(lines, ["/plan"]);
  if (entered && left) emit(h, "plan/mode", { turn: 1, active: true });
  resolveEnter({ result: { kind: entered ? "success" : "error" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lines, tier === "off" ? ["/plan", "/plan off"] : ["/plan"]);
  emit(h, "turn/end", { turn: 1 });
  assert.equal((await state(h)).native, entered && !left, "命令成败必须分别结算 " + JSON.stringify({ tier, entered, left }));
  if (!entered) assert.equal((await progress(h)).planned, false);
}

// ── P2-12：service 路径 svc.set(agent, false) 已提交（active=false）时清理 cancelIntent ──
{
  let active = true;
  const planMode = {
    get: () => ({ active }),
    set: (_a, v) => { active = v; return "committed"; },
  };
  const h = await boot("light", {
    scope: "always",
    services: { planMode },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
  });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });
  // 主动退出且 svc.set 同步提交（无额外 plan/mode{active:false} 事件），必须清掉 cancelIntent
  const leaveRes = await h.call("POST", "/api/plan-mode/state", { action: "plan-off" }, h.session.id);
  assert.equal(leaveRes.status, 200);
  assert.equal(active, false);
  // 随后用户再次进入计划模式并批准退出：若 cancelIntent 残留会吞掉批准
  active = true;
  emit(h, "plan/mode", { turn: 2, active: true });
  approvedReview(h);
  active = false;
  emit(h, "plan/mode", { turn: 2, active: false });
  assert.equal((await state(h)).indicator, "executing", "P2-12: service 路径提交退出后 cancelIntent 已清，下次批准进入 executing");
  console.log("PASS #133-9 P2-12 service 路径提交退出清理 cancelIntent");
}

// ── P2-14：热重载时从宿主 agents.list() 回填并经 agents.get() 权威查找（同时过滤子代理）──
{
  const preSess = { id: "pre-existing-1", delegationDepth: 0 };
  const subSess = { id: "pre-sub-1", origin: "subagent" };
  let active = true;
  const setCalls = [];
  const preAgent = { session: preSess, steer() {}, inject() {} };
  const subAgent = { session: subSess, steer() {}, inject() {} };
  const planMode = {
    get: () => ({ active }),
    set: (ag, v) => { setCalls.push([ag.session.id, v]); active = v; return "committed"; },
  };
  // Case A: 仅有 agents.list()（热重载未再触发 agent/created）
  const hList = await boot("light", {
    services: {
      planMode,
      agents: { list: () => [preAgent, subAgent] },
    },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
  });
  const stPre = await hList.call("GET", "/api/plan-mode/state", null, preSess.id);
  assert.equal(stPre.body.native, true, "P2-14: list() 回填预存主会话并识别 native");
  assert.equal(stPre.body.debug.plan.available, true);
  const offPre = await hList.call("POST", "/api/plan-mode/state", { action: "plan-off" }, preSess.id);
  assert.equal(offPre.status, 200, "P2-14: list() 回填会话可直接执行 plan-off");
  assert.deepEqual(setCalls, [["pre-existing-1", false]]);
  const offSub = await hList.call("POST", "/api/plan-mode/state", { action: "plan-off" }, subSess.id);
  assert.equal(offSub.status, 409, "P2-14: list() 回填时过滤 origin=subagent");

  // Case B: 仅有 agents.get()（且销毁后返回 undefined 不再复活）
  const liveMap = new Map([[preSess.id, preAgent], [subSess.id, subAgent]]);
  active = true;
  const hGet = await boot("light", {
    services: {
      planMode,
      agents: { get: (id) => liveMap.get(id) },
    },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
  });
  assert.equal((await hGet.call("GET", "/api/plan-mode/state", null, preSess.id)).body.native, true, "P2-14: agents.get() 解析预存会话");
  assert.equal((await hGet.call("POST", "/api/plan-mode/state", { action: "plan-off" }, subSess.id)).status, 409, "P2-14: agents.get() 过滤 subagent");
  liveMap.delete(preSess.id);
  assert.equal((await hGet.call("POST", "/api/plan-mode/state", { action: "plan-off" }, preSess.id)).status, 409, "P2-14: 宿主 agents.get() 移除后不再命中");
  console.log("PASS #133-10 P2-14 热重载 agents.list() 回填与 agents.get() 解析正常");
}

// ── P3-12 & P3-13：tool/result replace 忽略 + dispose 清理 autoFires/sectionProbe/planChecks ──
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { EventEmitter } = await import("node:events");
  const home = mkdtempSync(join(tmpdir(), "pmui-p312-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"),
    JSON.stringify({ version: 1, default: { tier: "light", scope: "always", max: false, autoApprove: true }, sessions: {} }));
  try {
    const mod = await import("../lib/index.js?p312-" + Date.now());
    const handlers = new Map();
    const routes = new Map();
    const cleanups = [];
    let sectionSpec = null;
    const conn = { admit: () => ({ peer: { principal: { kind: "owner" } } }) };
    const ctx = {
      get: (n) => (n === "connection" ? conn : undefined),
      on: (n, fn) => { handlers.set(n, fn); return () => {}; },
      effect: (fn) => { const d = fn(); if (typeof d === "function") cleanups.push(d); },
      webServer: { register: (s) => { routes.set(s.path, s.handler); return () => {}; } },
      systemPrompt: { section: (s) => { sectionSpec = s; return () => {}; }, getSectionOrder: () => 500 },
      logger: { warn() {}, info() {} },
    };
    mod.default.apply(ctx, {});
    const sess = { id: "p312-s", cwd: home, delegationDepth: 0 };
    const ag = { session: sess, steer() {} };
    handlers.get("agent/created")?.({ agent: ag });
    handlers.get("session/event")?.(sess, { type: "turn/start", data: { turn: 1 } });
    handlers.get("session/event")?.(sess, { type: "user/message", data: { turn: 1, source: { kind: "user" }, content: [{ type: "text", text: "do task" }] } });
    handlers.get("session/event")?.(sess, { type: "tool/call", data: { turn: 1, callId: "c1", name: "read", arguments: {} } });
    assert.equal(mod.__pendingToolsForTest.get("id:p312-s"), 1);
    // P3-12: surfaceOp.op === "replace" 不得扣减 pendingTools
    handlers.get("session/event")?.(sess, { type: "tool/result", surfaceOp: { op: "replace" }, data: { turn: 1, message: { toolCallId: "c1" } } });
    assert.equal(mod.__pendingToolsForTest.get("id:p312-s"), 1, "P3-12: surfaceOp.replace 不扣减 pendingTools");
    handlers.get("session/event")?.(sess, { type: "tool/result", data: { turn: 1, message: { toolCallId: "c1" } } });
    assert.equal(mod.__pendingToolsForTest.get("id:p312-s"), undefined);

    // 填充 sectionProbe, planChecks, autoFires，再触发 dispose
    sectionSpec.text({ agent: ag });
    await handlers.get("agent/turn-stopping")?.({ agent: ag, turn: 1 });
    handlers.get("user-questions/request")?.({
      agent: ag,
      questions: [{ id: "plan-review", options: [{ id: "a" }, { id: "r" }], intent: { kind: "plan-review", approve: "a", reject: "r" } }],
    }, () => "manual");

    const getState = () => new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = "GET";
      req.url = "/api/plan-mode/state?session=" + sess.id;
      req.headers = { host: "127.0.0.1:3081", "x-plan-mode-client": "1" };
      routes.get("/api/plan-mode/state")(req, { writeHead() {}, end(t) { resolve(JSON.parse(t)); } });
      req.emit("end");
    });
    const before = await getState();
    assert.equal(before.autoFires, 1);
    assert.ok(before.debug.section !== null);
    assert.ok(before.debug.planCheck !== null);
    for (const d of cleanups) d();
    assert.equal((await getState()).ok, false, "已卸载路由不能继续读取运行态");
    mod.default.apply(ctx, {});
    const after = await getState();
    assert.equal(after.autoFires, 0, "P3-13: dispose 清空 autoFires");
    assert.equal(after.debug.section, null, "P3-13: dispose 清空 sectionProbe");
    assert.equal(after.debug.planCheck, null, "P3-13: dispose 清空 planChecks");
    console.log("PASS #133-11 P3-12 replace 忽略与 P3-13 dispose 清理全通过");
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 用例 5：DSH 0.3 真实管线（PlanModeController + pre-step prepend）：第 2 回合重规划在 step 1 即同步提交 ──
if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
  const { Context } = await import("@deepseek-ai/cordis");
  const { default: Tools } = await import("@deepseek-ai/dsh-tools");
  const { NativeToolRegistry } = await import("@deepseek-ai/dsh-tools/pipeline");
  const { PlanModeController, planProjectionDefinition: projection } = await import("@deepseek-ai/dsh-plan-mode");

  const ctx = new Context();
  let open = false;
  let snapshot = projection.init();
  const planMode = { get: (ag) => ctx.get("planMode").get(ag), set: (ag, v) => ctx.get("planMode").set(ag, v) };
  const h = await boot("light", {
    scope: "auto",
    services: { planMode },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: snapshot } : {} }) },
  });
  h.session.append = (type, data) => {
    snapshot = projection.apply(snapshot, { type, data });
    emit(h, type, data);
  };
  const agent = { session: h.session, inject() {}, steer() {} };
  h.fire("agent/created", { agent });

  ctx.provide("agents", { list: () => [agent], turnBoundaryOf: () => ({ openTurnStartSeq: open ? 1 : null }) });
  ctx.provide("systemPrompt", { tools() {}, section() {}, getSectionOrder: () => 500 });
  ctx.provide("sessionProjections", { register: async () => ({ stateOf: () => snapshot }) });
  ctx.provide("userQuestions", { ask: async () => ({ answers: [{ id: "plan-review", selected: ["Approve"] }] }) });
  await ctx.plugin(Tools);
  const tools = ctx.get("tools");
  const removeRoot = tools.setRoot(new NativeToolRegistry());
  const offResult = ctx.on("tools/result", (exec, result) => h.fire("tools/result", exec, result), { global: true });

  // 桥接本插件注册的 agent/pre-step（prepend）到真实的 Cordis ctx 上，验证先于 dsh-plan-mode.onBoundary 执行
  const pmPreStep = h.handlers.get("agent/pre-step");
  const offPreStep = pmPreStep ? ctx.on("agent/pre-step", pmPreStep, { prepend: true }) : () => {};

  try {
    await ctx.plugin(PlanModeController, { section: "You are in plan mode." });
    const signal = new AbortController().signal;
    const runPreStep = (turn, step, messages) =>
      ctx.waterfall("agent/pre-step", { agent, turn, step, messages, signal }, () => ({ kind: "enter", messages }));

    // Turn 1: 进入 -> 批准 -> 退出 -> 结束
    open = true;
    emit(h, "turn/start", { turn: 1 });
    await runPreStep(1, 1, [{ source: { kind: "user" }, content: [{ type: "text", text: "重构模块" }] }]);
    assert.equal(snapshot.active, true, "Turn 1 step 1 立即进入原生计划模式");
    const exitRes = (await tools.execute({
      agent, signal, calls: [{ type: "tool-call", name: "exit_plan_mode", id: "e1", arguments: JSON.stringify({ plan: "# Plan" }) }],
    })).results[0].result;
    assert.equal(exitRes.value?.approved, true);
    // 模拟 Turn 1 在 exit_plan_mode 批准后、下一次 pre-step 提交前就被用户打断结束
    emit(h, "turn/end", { turn: 1 });
    open = false;
    assert.equal(snapshot.active, true, "批准退出尚在 pendingIntents，logged active 仍为 true");

    // Turn 2: 开场 pre-step 提交延迟的 plan/mode{active:false}，且不因用户插话重进计划模式
    open = true;
    emit(h, "turn/start", { turn: 2 });
    await runPreStep(2, 1, [{ source: { kind: "user" }, content: [{ type: "text", text: "顺便补充一下细节，照刚批准的继续做" }] }]);
    assert.equal(snapshot.active, false, "Turn 2 step 1 提交延迟退出后原生计划模式应为关闭");
    assert.equal((await state(h)).indicator, "executing", "延迟批准在 Turn 2 识别为 executing 而非取消或计划中");
    emit(h, "turn/end", { turn: 2 });
    open = false;
    assert.equal((await state(h)).indicator, "planned", "Turn 2 结束后应为 planned");

    // Turn 3: 显式重构请求在 step 1 pre-step 同步提交进入计划模式，不再延迟到 step 2
    open = true;
    emit(h, "turn/start", { turn: 3 });
    await runPreStep(3, 1, [{ source: { kind: "user" }, content: [{ type: "text", text: "这个方案不对，推翻重构一下" }] }]);
    assert.equal(snapshot.active, true, "Turn 3 重规划在 step 1 pre-step 即同步提交，不滞后到执行中途");
    const change = body => h.call("POST", "/api/plan-mode/state", body, h.session.id);
    const leave = () => change({ action: "plan-off" });
    assert.equal((await leave()).status, 202);
    assert.equal((await leave()).status, 202, "重复退出仍处于排队状态");
    assert.equal((await state(h)).debug.bridge.sessions, 1, "重复退出不能丢掉归属");
    await change({ tier: "light" });
    emit(h, "step/end", { turn: 3, step: 1 });
    await runPreStep(3, 2, []);
    assert.equal(snapshot.active, true, "切回 light 撤销排队退出");
    await leave();
    await runPreStep(3, 3, []);
    assert.equal(snapshot.active, false);
    await change({ tier: "assess" });
    emit(h, "step/end", { turn: 3, step: 3 });
    assert.equal(planMode.get(agent).pending, true);
    assert.equal((await leave()).status, 200, "cancelled 表示已撤销排队进入");
    assert.equal((await state(h)).debug.bridge.sessions, 0);
    await runPreStep(3, 4, []);
    assert.equal(snapshot.active, false);
    console.log("PASS #133-5 DSH 0.3 真实 PlanModeController + pre-step 完整链路通过");
  } finally {
    offPreStep();
    offResult();
    removeRoot();
    await ctx.stop?.();
  }
}

console.log("issue133 ALL PASS");
