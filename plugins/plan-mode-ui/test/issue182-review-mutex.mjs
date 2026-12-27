// Issue #182 与 #173 (Batch F) 回归测试：
// 1. 同一步顺序与并发重复调用 exit_plan_mode 互斥：仅放行/自动批准一次，重复调用返回明确不可重试提示并记 deduped；
// 2. 被拒绝并发调用的 tools/result 不得提前解锁正在进行中的第一条评审；
// 3. 拒绝/取消/超时/AbortSignal 中止后准确释放锁，修订后再次提交正常放行；
// 4. 跨回合 pendingApproval 保留、手动 /plan off 与 /plan 清理、多会话隔离、无 tools.guard 时 canAutoApprovePlan 兜底；
// 5. 非 Flash 预设且启用 Node PTC run_code 时在 plan-mode:protocol 注入恒定 PTC_PLAN_VISIBILITY（0 字节缓存漂移），Flash 预设与非 PTC 预设不重复注入；
// 6. DSH 0.4+ sessionProjections.getProjections() 优先于弃用 snapshot()，旧宿主无缝回退；
// 7. 真实 DSH（Cordis + Tools + PlanModeController + PtcToolRegistry）直调与 PTC 顺序/并发端到端验证。
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "./helpers/progress.mjs";
import { PTC_PLAN_VISIBILITY } from "../lib/plan-copy.js";

const tempDirs = new Set();
const makeTempHome = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
};
process.on("exit", () => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  tempDirs.clear();
});

const state = async (h, sid) => (await h.call("GET", "/api/plan-mode/state", null, sid ?? h.session.id)).body;
const progress = async (h, sid) => (await h.call("GET", "/api/plan-mode/progress", null, sid ?? h.session.id)).body;
const emit = (h, type, data, sess) => h.fire("session/event", sess ?? h.session, { type, data });

// ── 1. 顺序重复调用 exit_plan_mode：第一次批准后，同一步第二次被 guard 拦下且记 deduped ──
{
  let active = true;
  let pending;
  const guards = [];
  const planMode = {
    get: () => (pending === undefined ? { active } : { active, pending }),
    set: (_a, v) => { pending = v; return "queued"; },
  };
  const h = await boot("light", {
    services: { planMode },
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
    tools: { guard: (g) => { guards.push(g); return () => {}; } },
  });
  assert.equal(guards.length, 1, "只注册单一 tools.guard");
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });

  const exec1 = { name: "exit_plan_mode", callId: "c1", token: Symbol("t1"), agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](exec1), undefined, "首次 exit_plan_mode 放行");
  pending = false;
  h.fire("tools/result", exec1, { isError: false, value: { approved: true } });

  const exec2 = { name: "exit_plan_mode", callId: "c2", token: Symbol("t2"), agent: { session: h.session }, signal: new AbortController().signal };
  const denied = guards[0](exec2);
  assert.equal(typeof denied, "string", "同一步批准后第二次 exit_plan_mode 被拒");
  assert.match(denied, /already approved/i);
  assert.match(denied, /Do not call exit_plan_mode again/i);
  // 第二次被拒的 tools/result 不能冲掉第一次的 pendingApproval
  h.fire("tools/result", exec2, { isError: true, error: { message: denied } });
  const st = await state(h);
  assert.equal(st.debug.reviewGuard.deduped, 1, "debug.reviewGuard.deduped 记录去重次数");

  // 即使再次在 run_code 中提及 exit_plan_mode 且未给 600000ms，reviewTimeoutReason 也不诱导模型重调
  const rcAgain = { name: "run_code", arguments: { code: 'await tools.exit_plan_mode({ plan: "# p" })' }, agent: { session: h.session } };
  assert.equal(guards[0](rcAgain), undefined, "已待退出时不再诱导用 timeoutMs: 600000 重试 run_code");

  // 下一步提交 plan/mode { active: false } 正常进入 executing
  active = false;
  pending = undefined;
  emit(h, "plan/mode", { turn: 1, active: false });
  assert.equal((await state(h)).indicator, "executing");
  assert.equal((await progress(h)).plan.approved, true);
  console.log("PASS #182-1 顺序重复 exit_plan_mode 被 guard 拦下且正常进入 executing");
}

// ── 2. 并发重复调用：第 2/3 次在途被拒，且第 2 次被拒的 tools/result 不得提前释放第 1 次锁 ──
{
  let active = true;
  const guards = [];
  const h = await boot("light", {
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
    tools: { guard: (g) => { guards.push(g); return () => {}; } },
  });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });

  const e1 = { name: "exit_plan_mode", callId: "p1", token: Symbol("p1"), agent: { session: h.session }, signal: new AbortController().signal };
  const e2 = { name: "exit_plan_mode", callId: "p2", token: Symbol("p2"), agent: { session: h.session }, signal: new AbortController().signal };
  const e3 = { name: "exit_plan_mode", callId: "p3", token: Symbol("p3"), agent: { session: h.session }, signal: new AbortController().signal };

  assert.equal(guards[0](e1), undefined, "并发首个 exit_plan_mode 获锁");
  const d2 = guards[0](e2);
  assert.equal(typeof d2, "string", "并发第二个 exit_plan_mode 被拒");
  assert.match(d2, /already in progress/i);
  // 模拟管线为被拒的 e2 发出 tools/result：不得解掉 e1 的锁
  h.fire("tools/result", e2, { isError: true, error: { message: d2 } });
  const d3 = guards[0](e3);
  assert.equal(typeof d3, "string", "e2 失败回执后 e1 仍在途，e3 仍被拒");
  assert.equal((await state(h)).debug.reviewGuard.deduped, 2);

  // e1 遭用户拒绝修订（isError: true）后释放锁 -> 修订版 e4 放行
  h.fire("tools/result", e1, { isError: true, error: { info: { code: "PLAN_REVISION_REQUESTED" } } });
  const e4 = { name: "exit_plan_mode", callId: "p4", token: Symbol("p4"), agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](e4), undefined, "拒绝后释放锁，修订重提放行");
  h.fire("tools/result", e4, { isError: false, value: { approved: false } });
  const e5 = { name: "exit_plan_mode", callId: "p5", token: Symbol("p5"), agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](e5), undefined, "approved:false 取消后释放锁，再次提交放行");
  h.fire("tools/result", e5, { isError: false, value: { approved: true } });
  console.log("PASS #182-2 并发锁不被失败子调用误释，拒绝与取消后正常重试");
}

// ── 3. AbortSignal 中止立即释放锁（无需等待 tools/result）；未在计划模式时放行交由宿主报 PLAN_NOT_ACTIVE ──
{
  let active = true;
  const guards = [];
  const h = await boot("light", {
    projections: { getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: { active } } : {} }) },
    tools: { guard: (g) => { guards.push(g); return () => {}; } },
  });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });

  const ac = new AbortController();
  const e1 = { name: "exit_plan_mode", callId: "ab-1", agent: { session: h.session }, signal: ac.signal };
  assert.equal(guards[0](e1), undefined);
  ac.abort(new Error("timeout"));
  const e2 = { name: "exit_plan_mode", callId: "ab-2", agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](e2), undefined, "AbortSignal 中止后同步释放锁");
  h.fire("tools/result", e2, { isError: true });

  // 计划模式未激活时 guard 不加锁、不误报重复
  active = false;
  emit(h, "plan/mode", { turn: 1, active: false });
  const eOff1 = { name: "exit_plan_mode", callId: "off-1", agent: { session: h.session }, signal: new AbortController().signal };
  const eOff2 = { name: "exit_plan_mode", callId: "off-2", agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](eOff1), undefined, "计划未激活时不拦截");
  assert.equal(guards[0](eOff2), undefined, "计划未激活时不持锁");
  console.log("PASS #182-3 AbortSignal 立即解锁，非计划态不加锁不误报");
}

// ── 4. 手动 /plan off 与 /plan 清理待提交批准；两会话彻底隔离 ──
{
  let activeA = true;
  let activeB = true;
  const guards = [];
  const sessB = { id: "other-182", delegationDepth: 0 };
  const h = await boot("light", {
    projections: {
      getProjections: (s, keys) => ({
        values: keys.includes("plan") ? { plan: { active: s === sessB ? activeB : activeA } } : {},
      }),
    },
    tools: { guard: (g) => { guards.push(g); return () => {}; } },
  });
  h.fire("agent/created", { agent: { session: sessB, steer() {}, inject() {} } });
  emit(h, "turn/start", { turn: 1 });
  emit(h, "plan/mode", { turn: 1, active: true });
  emit(h, "turn/start", { turn: 1 }, sessB);
  emit(h, "plan/mode", { turn: 1, active: true }, sessB);

  const eA = { name: "exit_plan_mode", callId: "a1", agent: { session: h.session }, signal: new AbortController().signal };
  const eB = { name: "exit_plan_mode", callId: "b1", agent: { session: sessB }, signal: new AbortController().signal };
  assert.equal(guards[0](eA), undefined, "会话 A 获锁");
  assert.equal(guards[0](eB), undefined, "会话 B 独立获锁，不受会话 A 在途评审影响");
  h.fire("tools/result", eA, { isError: false, value: { approved: true } });
  h.fire("tools/result", eB, { isError: true });

  // 会话 A 手动 /plan 重新留驻计划模式后，清除 pendingApproval，允许重新提交计划
  emit(h, "command/run", { commandId: "cmd-on", name: "plan", args: "" });
  emit(h, "command/done", { commandId: "cmd-on", kind: "success" });
  const eA2 = { name: "exit_plan_mode", callId: "a2", agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](eA2), undefined, "手动 /plan 清除待提交批准后允许重新评审");
  h.fire("tools/result", eA2, { isError: false, value: { approved: true } });

  // 手动 /plan off 清理 pendingApproval 与 inFlightReviews
  emit(h, "command/run", { commandId: "cmd-off", name: "plan", args: "off" });
  emit(h, "command/done", { commandId: "cmd-off", kind: "success" });
  activeA = true;
  const eA3 = { name: "exit_plan_mode", callId: "a3", agent: { session: h.session }, signal: new AbortController().signal };
  assert.equal(guards[0](eA3), undefined, "手动 /plan off 清理待提交批准后不遗留脏锁");
  h.fire("tools/result", eA3, { isError: true });
  console.log("PASS #182-4 两会话隔离，手动 /plan 与 /plan off 准确清理状态");
}

// ── 5. 防御纵深：即使关闭 tools.guard (DSH_FLASH_PRESETS_REVIEW_GUARD=0)，自动批准也不在同一步重复放行 ──
{
  const home = makeTempHome("pmui-182-noguard-");
  try {
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
    version: 1, default: { tier: "light", scope: "always", max: false, autoApprove: true }, sessions: {},
  }));
  process.env.DSH_HOME = home;
  process.env.DSH_FLASH_PRESETS_REVIEW_GUARD = "0";
  const handlers = new Map();
  let pending;
  const planMode = { get: () => (pending === undefined ? { active: true } : { active: true, pending }) };
  const mod = await import("../lib/index.js?182noguard-" + Date.now());
  const ctx = {
    get: (n) => (n === "planMode" ? planMode : undefined),
    on: (n, fn) => { handlers.set(n, fn); return () => {}; },
    inject: () => {}, effect: (fn) => { try { fn(); } catch {} },
    webServer: { register: () => () => {} },
    systemPrompt: { section: () => () => {}, getSectionOrder: () => 500 },
    tools: { guard: () => () => {} },
    logger: { warn() {}, info() {} },
  };
  mod.default.apply(ctx);
  delete process.env.DSH_FLASH_PRESETS_REVIEW_GUARD;

  const sess = { id: "ng-1", delegationDepth: 0 };
  const agent = { session: sess, steer() {}, inject() {} };
  handlers.get("agent/created")?.({ agent });
  const req = {
    questions: [{ id: "plan-review", intent: { kind: "plan-review", approve: "Approve", callId: "ng-c1" } }],
    agent,
    signal: { aborted: false },
  };
  const ask = handlers.get("user-questions/request");
  const r1 = ask(req, () => "NEXT");
  assert.equal(r1?.answers?.[0]?.selected?.[0], "Approve", "首次自动批准成功");
  pending = false;
  handlers.get("tools/result")?.({ agent, name: "exit_plan_mode", callId: "ng-c1" }, { isError: false, value: { approved: true } });
  const r2 = ask(req, () => "NEXT");
  assert.equal(r2, "NEXT", "无 tools.guard 时 canAutoApprovePlan 仍拒绝同一步二次自动批准");
  console.log("PASS #182-5 关闭 tools.guard 时 canAutoApprovePlan 仍兜底阻止二次自动批准");
  } finally {
    tempDirs.delete(home);
    try { rmSync(home, { recursive: true, force: true }); } catch {}
  }
}

// ── 6. Node PTC 结果可见性提示：外部 PTC 预设恒定注入且 0 字节缓存变动；Flash / 非 PTC / off 不注入 ──
{
  const makePromptHost = async ({ tier = "light", presetId, hasRunCode, planActive = false }) => {
    const home = makeTempHome("pmui-182-ptc-");
    mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
    writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
      version: 1, default: { tier, scope: "auto", max: false, autoApprove: true }, sessions: {},
    }));
    process.env.DSH_HOME = home;
    let sectionSpec = null;
    let active = planActive;
    const mod = await import("../lib/index.js?182ptc-" + Math.random().toString(36).slice(2));
    const toolsSvc = { get: (name) => (hasRunCode && name === "run_code" ? { name: "run_code" } : undefined) };
    const agentPresets = {
      composedPreset: () => presetId,
      serviceFor: (_a, name) => (name === "tools" ? toolsSvc : name === "ptcRuntime" ? (hasRunCode ? { programFormat: "function-body" } : undefined) : undefined),
    };
    const ctx = {
      get: (n) => (n === "agentPresets" ? agentPresets : n === "tools" ? toolsSvc : n === "sessionProjections" ? { getProjections: () => ({ values: { plan: { active } } }) } : undefined),
      on: () => () => {},
      inject: () => {}, effect: (fn) => { try { fn(); } catch {} },
      webServer: { register: () => () => {} },
      systemPrompt: { section: (s) => { sectionSpec = s; return () => {}; }, getSectionOrder: () => 10200 },
      logger: { warn() {}, info() {} },
    };
    mod.default.apply(ctx, { presetCompactionById: { "flash-lean-ptc-v3-5": {}, "flash-lean-ptc-v3-5-balance": {} } });
    const agent = { session: { id: "ptc-s", delegationDepth: 0, header: { agentPreset: presetId } }, ctx: {} };
    const render = (nextActive) => {
      active = nextActive;
      return sectionSpec.text({ agent, toolStep: hasRunCode ? { declarations: [{ name: "run_code" }] } : { declarations: [{ name: "read" }] } });
    };
    return { render };
  };

  // 外部 PTC 预设（ptc）+ light：注入 PTC_PLAN_VISIBILITY 且进出计划模式逐字节一致
  const extPtc = await makePromptHost({ tier: "light", presetId: "ptc", hasRunCode: true });
  const extPlanning = extPtc.render(true);
  const extExecuting = extPtc.render(false);
  assert.ok(extPlanning.includes(PTC_PLAN_VISIBILITY), "外部 PTC 预设 + light 注入 inspect 提示");
  assert.equal(extPlanning, extExecuting, "外部 PTC 预设进出计划模式 system prompt 0 字节漂移");

  // 外部 PTC 预设 + assess：同样恒定注入
  const extAssess = await makePromptHost({ tier: "assess", presetId: "ptc", hasRunCode: true });
  assert.ok(extAssess.render(true).includes(PTC_PLAN_VISIBILITY), "外部 PTC 预设 + assess 注入 inspect 提示");
  assert.equal(extAssess.render(true), extAssess.render(false), "外部 PTC 预设 + assess 0 字节漂移");

  // Flash 预设自身已含 inspect 规则，不重复注入
  const flashV35 = await makePromptHost({ tier: "light", presetId: "flash-lean-ptc-v3-5", hasRunCode: true });
  assert.ok(!flashV35.render(true).includes(PTC_PLAN_VISIBILITY), "Flash v3.5 预设不重复注入");
  const flashBal = await makePromptHost({ tier: "light", presetId: "flash-lean-ptc-v3-5-balance", hasRunCode: true });
  assert.ok(!flashBal.render(true).includes(PTC_PLAN_VISIBILITY), "Flash balance 预设不重复注入");

  // 非 PTC 预设（无 run_code）不注入
  const stdNonPtc = await makePromptHost({ tier: "light", presetId: "standard", hasRunCode: false });
  assert.ok(!stdNonPtc.render(true).includes(PTC_PLAN_VISIBILITY), "非 PTC 预设不注入 run_code/inspect 提示");

  // tier=off 不注入
  const extOff = await makePromptHost({ tier: "off", presetId: "ptc", hasRunCode: true });
  assert.ok(!extOff.render(false).includes(PTC_PLAN_VISIBILITY), "关档时不注入");
  console.log("PASS #182-6 Node PTC 可见性提示按预设精准注入且 0 字节前缀缓存漂移");
}

// ── 7. #173 Batch F：sessionProjections.getProjections() 优先于弃用 snapshot()，覆盖 plan 与 todos ──
{
  let getProjCalls = 0;
  const proj = {
    getProjections: (_s, keys) => {
      getProjCalls += 1;
      const values = {};
      if (keys.includes("plan")) values.plan = { active: true };
      if (keys.includes("todos")) values.todos = [{ content: "step 1", status: "in_progress" }];
      return { values };
    },
    snapshot: () => { throw new Error("deprecated snapshot() must not be called when getProjections() exists"); },
    stateOf: () => { throw new Error("legacy stateOf() must not be called when getProjections() exists"); },
  };
  const h = await boot("light", { projections: proj });
  const st = await state(h);
  const pr = await progress(h);
  assert.equal(st.native, true, "plan-bridge 优先通过 getProjections() 读取 plan.active");
  assert.equal(pr.counts.total, 1, "todosProjection 优先通过 getProjections() 读取 todos");
  assert.equal(pr.source, "projection");
  assert.ok(getProjCalls >= 2, "实际调用了 getProjections()");
  console.log("PASS #173-F plan-bridge 与 todosProjection 优先调用 DSH 0.4+ getProjections()");
}

// ── 8. 真实 DSH 宿主端到端验证（直调 + 真实 PtcToolRegistry 顺序/并发重复调用 exit_plan_mode）──
if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
  const { Context } = await import("@deepseek-ai/cordis");
  const { default: Tools } = await import("@deepseek-ai/dsh-tools");
  const { NativeToolRegistry } = await import("@deepseek-ai/dsh-tools/pipeline");
  const { PtcToolRegistry } = await import("@deepseek-ai/dsh-tool-registry-ptc");
  const { PlanModeController, planProjectionDefinition: projection } = await import("@deepseek-ai/dsh-plan-mode");

  const runRealScenario = async ({ usePtc, mode }) => {
    const home = makeTempHome("pmui-182-real-");
    mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
    writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
      version: 1, default: { tier: "light", scope: "always", max: false, autoApprove: true }, sessions: {},
    }));
    process.env.DSH_HOME = home;

    const ctx = new Context();
    const routes = new Map();
    let open = false;
    let snapshot = projection.init();
    let askFallbackCalls = 0;
    const session = {
      id: "real-182-" + mode,
      delegationDepth: 0,
      header: { agentPreset: usePtc ? "ptc" : "standard" },
      append(type, data) {
        snapshot = projection.apply(snapshot, { type, data });
        ctx.emit("session/event", session, { type, data });
      },
    };
    const agent = { session, ctx, inject() {}, steer() {} };

    ctx.provide("agents", {
      list: () => [agent],
      get: (id) => (id === session.id ? agent : undefined),
      turnBoundaryOf: () => ({ openTurnStartSeq: open ? 1 : null }),
    });
    ctx.provide("webServer", { register: (spec) => { routes.set(spec.path, spec.handler); return () => {}; } });
    ctx.provide("connection", { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined });
    ctx.provide("systemPrompt", { tools() {}, section: () => () => {}, getSectionOrder: () => 10200 });
    ctx.provide("sessionProjections", {
      register: async () => ({ stateOf: () => snapshot }),
      getProjections: (_s, keys) => ({ values: keys.includes("plan") ? { plan: snapshot } : {} }),
    });
    ctx.provide("userQuestions", {
      ask: async (request) => ctx.waterfall("user-questions/request", request, async () => {
        askFallbackCalls += 1;
        return { answers: [{ id: "plan-review", selected: ["Approve"] }] };
      }),
    });
    if (usePtc) {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      ctx.provide("workingDirectory", { ensure: async () => home });
      ctx.provide("ptcRuntime", {
        language: "typescript",
        programFormat: "function-body",
        retainsState: false,
        timeout: { defaultMs: 120000, maxMs: 600000 },
        resolve: (spec) => ({ ...spec, timeoutMs: spec.timeoutMs ?? 120000 }),
        run: async (spec) => {
          const out = [];
          const toolsObj = spec.bindings?.[0]?.functions ?? {};
          const inspect = (v) => { out.push({ type: "text", text: JSON.stringify(v) + "\n" }); return v; };
          try {
            const fn = new AsyncFunction("tools", "inspect", spec.program);
            await fn(toolsObj, inspect);
            return { output: out, outputTruncated: false };
          } catch (err) {
            return { output: out, outputTruncated: false, error: { kind: "runtime", message: err?.message ?? String(err) } };
          }
        },
      });
    }

    await ctx.plugin(Tools);
    const tools = ctx.get("tools");
    const removeRoot = tools.setRoot(usePtc ? new PtcToolRegistry(ctx, { name: "run_code" }) : new NativeToolRegistry());
    await ctx.plugin(PlanModeController, { section: "You are in plan mode." });
    const mod = await import("../lib/index.js?182real-" + mode + "-" + Date.now());
    await ctx.plugin(mod.default);
    ctx.emit("agent/created", { agent });

    const signal = new AbortController().signal;
    const nextStep = () => ctx.waterfall("agent/pre-step", { agent, signal, step: 2, turn: 1, messages: [] }, () => ({ kind: "enter", messages: [] }));

    try {
      ctx.get("planMode").set(agent, true);
      open = true;
      session.append("turn/start", { turn: 1 });
      assert.equal(snapshot.active, true, "进入真实计划模式");

      if (!usePtc) {
        const res = await tools.execute({
          agent,
          signal,
          calls: [
            { type: "tool-call", name: "exit_plan_mode", id: "dir-1", arguments: JSON.stringify({ plan: "# Plan A" }) },
            { type: "tool-call", name: "exit_plan_mode", id: "dir-2", arguments: JSON.stringify({ plan: "# Plan B" }) },
          ],
        });
        assert.equal(res.results[0].result.isError, false, "直调第 1 次批准成功");
        assert.equal(res.results[0].result.value?.approved, true);
        assert.equal(res.results[1].result.isError, true, "直调同一步第 2 次被拒");
        assert.match(res.results[1].result.content[0].text, /already approved/i);
      } else {
        const program = mode === "ptc-seq"
          ? `
            const r1 = await tools.exit_plan_mode({ plan: "# Plan 1" });
            let err2 = null;
            try { await tools.exit_plan_mode({ plan: "# Plan 2" }); } catch (e) { err2 = e.message; }
            const val1 = r1?.value ?? r1;
            inspect({ approved1: val1?.approved, err2 });
          `
          : `
            const [s1, s2] = await Promise.allSettled([
              tools.exit_plan_mode({ plan: "# Plan 1" }),
              tools.exit_plan_mode({ plan: "# Plan 2" }),
            ]);
            inspect({
              ok: [s1, s2].filter(x => x.status === "fulfilled").length,
              err: [s1, s2].filter(x => x.status === "rejected").map(x => x.reason?.message ?? String(x.reason)),
            });
          `;
        const res = await tools.execute({
          agent,
          signal,
          calls: [{
            type: "tool-call",
            name: "run_code",
            id: "rc-" + mode,
            arguments: JSON.stringify({ code: program, description: "test duplicate exit_plan_mode", timeoutMs: 600000 }),
          }],
        });
        assert.equal(res.results[0].result.isError, false, mode + " run_code 应成功完成并捕获第 2 次拒绝: " + JSON.stringify(res.results[0].result));
        const text = res.results[0].result.content.map((b) => b.text ?? "").join("");
        const parsed = JSON.parse(text.trim());
        if (mode === "ptc-seq") {
          assert.equal(parsed.approved1, true);
          assert.match(parsed.err2, /already approved/i);
        } else {
          assert.equal(parsed.ok, 1, "Promise.allSettled 仅一次成功: " + text);
          assert.equal(parsed.err.length, 1);
          assert.match(parsed.err[0], /already (?:approved|in progress)/i);
        }
      }

      assert.equal(askFallbackCalls, 0, mode + " 未漏到人工答题器");
      assert.equal(mod.__reviewGuardStatsForTest.deduped, 1, mode + " deduped === 1");
      await nextStep();
      assert.equal(snapshot.active, false, mode + " 下一步 pre-step 正常退出计划模式");
      console.log("PASS #182-real (" + mode + ") 真实 DSH 端到端仅批准一次并正常退出");
    } finally {
      removeRoot();
      await ctx.stop?.();
      tempDirs.delete(home);
      try { rmSync(home, { recursive: true, force: true }); } catch {}
    }
  };

  await runRealScenario({ usePtc: false, mode: "direct-dup" });
  await runRealScenario({ usePtc: true, mode: "ptc-seq" });
  await runRealScenario({ usePtc: true, mode: "ptc-concurrent" });
}
