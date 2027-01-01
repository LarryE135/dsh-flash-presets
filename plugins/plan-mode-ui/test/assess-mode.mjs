import { approvedReview } from "./helpers/plan-review.mjs";
// Issue #88 回归测试：研判模式（tier="assess"，彻底替代旧 "full" 档，单向兼容老配置 "full" -> "assess"）
// 验证：
// 1. 原生计划模式激活时，tier="assess" 紧随 plan:policy 注入精简 ASSESS_POLICY（先研判、先 ask_user_question、纯探讨不提前调 exit_plan_mode，不含 P0-EXEC.yml）
// 2. tier="light" 保持纯桥接让位，不注入 ASSESS_POLICY
// 3. scope="auto" 下第 2 回合简短研判/探讨提问（<20字）在 tier="assess" 主动重进原生只读保护，而 tier="light" 不额外重进
// 4. 原生批准（plan/mode active=false）后直接进入 executing 且无冗余合成 PHASE 2 催办；executing 提示段简洁执行（无 EVIDENCE.md / P0-EXEC.yml）
// 5. idle 回合仍注入 ACCEPTANCE + ASSESS_IDLE + TODO SYNC
// 6. 旧配置 state.json 里的 tier="full" 与 POST { tier: "full" } 均静默单向迁移为 "assess"
// 7. autoApprove=true + 研判模式条件自动批准：
//    - 首轮跳过提问直接交计划（未回答 ask_user_question 也无助手产出后的用户跟进确认）→ 退回人工评审卡，且 #29 守卫不放行 exit_plan_mode
//    - 权限审批弹窗 / 被取消或超时或全跳的 ask_user_question / 首轮开场输入均不得误解锁
//    - 实质回答 ask_user_question（同步/异步/延时 user-question-reply）或在助手研判后用户跟进确认 → 解锁自动批准且 #29 同步放行 exit_plan_mode（ask_user_question 仍受 #29 保护）
//    - 退出计划模式 / 切档进 assess 后状态干净复位；light 档不受影响
// 8. client.js UI：规范 id="assess" / 标签「研判」、phaseText 兼容与区分、无旧「全量」文案、自动批准文案同步说明研判模式条件生效
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + String(extra).slice(0, 220))); failed += 1; }
  else console.log("✓ " + name);
}

let seq = 0;
const tempHomes = new Set();
process.on("exit", () => {
  for (const dir of tempHomes) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  tempHomes.clear();
});
async function boot({ tier = "assess", scope = "auto", autoApprove = false, planActive = false, withProjection = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "pmui-assess-"));
  tempHomes.add(home);
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
    version: 1,
    default: { tier, scope, max: false, autoApprove },
    sessions: {},
  }));
  process.env.DSH_HOME = home;
  const mod = await import("../lib/index.js?assess=" + (++seq) + "-" + Date.now());
  const handlers = new Map();
  let sectionSpec = null;
  let stateHandler = null;
  let guardFn = null;
  const sets = [];
  const steers = [];
  let activeNow = planActive;
  const svc = {
    set(a, v) { sets.push(v); activeNow = v; return "committed"; },
    loggedActive() { return activeNow; },
  };
  const projections = {
    getProjections(_s, keys) {
      const values = {};
      if (keys.includes("plan")) values.plan = { active: activeNow };
      if (keys.includes("todos")) values.todos = [];
      return { values };
    },
  };
  const connection = { admit: () => ({ peer: { principal: { kind: "owner" } } }) };
  const ctx = {
    get(n) {
      if (n === "planMode") return svc;
      if (n === "sessionProjections") return withProjection ? projections : undefined;
      if (n === "connection") return connection;
      if (n === "tools") return { guard(fn) { guardFn = fn; return () => {}; } };
      return undefined;
    },
    on(n, fn) { handlers.set(n, fn); return () => {}; },
    effect(fn) { try { return fn(); } catch { return undefined; } },
    webServer: {
      register(spec) {
        if (String(spec.path).endsWith("/state")) stateHandler = spec.handler;
        return () => {};
      },
    },
    systemPrompt: { section: (s) => { sectionSpec = s; return () => {}; }, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} },
  };
  mod.default.apply(ctx);
  const session = { id: "assess-" + seq, delegationDepth: 0 };
  const agent = {
    session,
    steer(msg) { steers.push(msg?.content?.[0]?.text ?? JSON.stringify(msg)); },
    inject() {},
  };
  handlers.get("agent/created")?.({ agent });
  const callState = (method, sid, body) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = "/api/plan-mode/state" + (sid ? "?session=" + encodeURIComponent(sid) : "");
    req.headers = { host: "127.0.0.1:3081", "content-type": "application/json", "sec-fetch-site": "same-origin", "x-plan-mode-client": "1" };
    req.resume = () => {};
    let status = 200;
    const res = {
      writeHead(code) { status = code; },
      end(text) { resolve({ status, body: JSON.parse(text) }); },
    };
    stateHandler(req, res);
    if (method === "POST") {
      req.emit("data", Buffer.from(JSON.stringify(body || {})));
      req.emit("end");
    }
  });
  return {
    session,
    agent,
    sets,
    steers,
    setActive: (v) => { activeNow = v; },
    fire: (ev, ...args) => handlers.get(ev)?.(...args),
    prompt: () => String(sectionSpec?.text({ agent }) ?? ""),
    callState,
    guard: (exec) => (typeof guardFn === "function" ? guardFn(exec) : undefined),
    cleanup: () => { tempHomes.delete(home); try { rmSync(home, { recursive: true, force: true }); } catch {} },
  };
}

// 1. tier="assess" + 原生计划模式进行中 → 注入精简 ASSESS_POLICY + TODO SYNC (deferred)，不混入 P0-EXEC.yml / EVIDENCE.md
{
  const h = await boot({ tier: "assess", planActive: true });
  try {
    const p = h.prompt();
    ok("研判模式原生规划期注入 ASSESSMENT MODE (tier=assess)", p.includes("ASSESSMENT MODE (tier=assess"), p.slice(0, 140));
    ok("研判模式要求先回答可行性/难度与选项权衡", /feasibility/i.test(p) && /difficulty/i.test(p) && /trade-offs/i.test(p), p);
    ok("研判模式引导先调 ask_user_question 且注明 PTC timeoutMs: 600000", p.includes("ask_user_question") && p.includes("timeoutMs: 600000"), p);
    ok("研判模式明令纯探讨回合不得提前调 exit_plan_mode", /do NOT call exit_plan_mode yet/i.test(p), p);
    ok("研判模式规划期含统一 TODO SYNC（规划期禁调）且不含 P0-EXEC.yml / EVIDENCE.md",
      p.includes("TODO SYNC (do not batch)") && p.includes("do NOT call todo_write yet")
      && !p.includes("P0-EXEC.yml") && !p.includes("EVIDENCE.md"), p);
  } finally { h.cleanup(); }
}

// 2. tier="light" + 原生计划模式进行中 → 仍为纯桥接，不注入 ASSESS_POLICY
{
  const h = await boot({ tier: "light", planActive: true });
  try {
    const p = h.prompt();
    ok("light 档原生规划期保持纯桥接，不注入 ASSESSMENT MODE，含统一 TODO SYNC",
      !p.includes("ASSESSMENT MODE") && p.includes("TODO SYNC (do not batch)"), p);
  } finally { h.cleanup(); }
}

// 3. scope="auto" 第 2 回合简短探讨提问（<20字）：tier="assess" 命中 ASSESS_RE 进原生只读保护；tier="light" 不额外重进
{
  const ha = await boot({ tier: "assess", scope: "auto", planActive: false });
  const hl = await boot({ tier: "light", scope: "auto", planActive: false });
  try {
    const shortAssessMsg = { type: "user/message", data: { turn: 2, source: { kind: "user" }, content: [{ type: "text", text: "能做吗？难不难？" }] } };
    ha.fire("session/event", ha.session, { type: "turn/start", data: { turn: 2 } });
    ha.fire("session/event", ha.session, shortAssessMsg);
    ok("研判模式 scope=auto 第 2 回合 8 字研判提问（能做吗？难不难？）仍进原生只读模式",
      ha.sets.includes(true), JSON.stringify(ha.sets));

    hl.fire("session/event", hl.session, { type: "turn/start", data: { turn: 2 } });
    hl.fire("session/event", hl.session, shortAssessMsg);
    ok("轻量模式 scope=auto 第 2 回合 8 字短句保持原口径不强制重进",
      !hl.sets.includes(true), JSON.stringify(hl.sets));
  } finally { ha.cleanup(); hl.cleanup(); }
}

// 4. 研判模式确认方向并批准计划后（plan/mode active=false）：切入 executing 且无冗余合成 PHASE 2
{
  const h = await boot({ tier: "assess", scope: "always", planActive: false });
  try {
    h.fire("session/event", h.session, { type: "turn/start", data: { turn: 1 } });
    h.fire("session/event", h.session, { type: "user/message", data: { turn: 1, source: { kind: "user" }, content: [{ type: "text", text: "帮我研判并改造缓存层" }] } });
    h.fire("session/event", h.session, { type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "研判完成，已提交确认方案。" }] } } });
    h.setActive(false);
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { turn: 1, active: false } });
    await new Promise((r) => setTimeout(r, 10));
    const st = await h.callState("GET", h.session.id);
    ok("批准后状态切入 executing 且不向对话塞冗余合成 PHASE 2",
      st.body.phase === "executing" && st.body.indicator === "executing" && h.steers.length === 0,
      JSON.stringify({ phase: st.body.phase, ind: st.body.indicator, steers: h.steers }));
    const execPrompt = h.prompt();
    ok("executing 阶段提示词含统一 ASSESSMENT MODE + 实测回报 + TODO SYNC，不含动态 phase= / EVIDENCE.md / P0-EXEC.yml / 合成 PHASE 2",
      execPrompt.includes("ASSESSMENT MODE (tier=assess)") && /measured numbers/i.test(execPrompt)
      && execPrompt.includes("TODO SYNC (do not batch)")
      && !execPrompt.includes("phase=") && !execPrompt.includes("EVIDENCE.md")
      && !execPrompt.includes("P0-EXEC.yml") && !execPrompt.includes("PHASE 2"),
      execPrompt);
  } finally { h.cleanup(); }
}

// #120 人工评审超时不是退出事件。重试前继续遵从宿主，显式关闭后也不能因简短确认自动重开。
{
  const h = await boot({ tier: "assess", scope: "auto", planActive: true });
  try {
    const emit = (type, data) => h.fire("session/event", h.session, { type, data });
    const followup = turn => {
      emit("turn/start", { turn });
      emit("user/message", { turn, source: { kind: "user" }, content: [{ type: "text", text: "同意" }] });
    };
    emit("turn/start", { turn: 1 });
    emit("plan/mode", { active: true });
    const review = { agent: h.agent, questions: [{ id: "plan-review", intent: { kind: "plan-review", approve: "Approve" } }] };
    const timeout = Object.assign(new Error("timeout"), { code: "ASK_ABORTED" });
    const err = await h.fire("user-questions/request", review, async () => { throw timeout; }).catch(e => e);
    emit("turn/end", { turn: 1 });
    followup(2);
    const pending = (await h.callState("GET", h.session.id)).body;
    ok("#120 超时原样交回宿主，后续确认仍按原生规划态处理", err === timeout && pending.native === true
      && pending.phase !== "executing" && h.sets.length === 0 && h.steers.length === 0);
    h.setActive(false);
    emit("plan/mode", { active: false, reason: "command" });
    emit("turn/end", { turn: 2 });
    followup(3);
    const closed = (await h.callState("GET", h.session.id)).body;
    ok("#120 原生 /plan off 后不因简短确认重开或标记批准", !closed.native && closed.phase !== "executing"
      && h.sets.length === 0 && h.steers.length === 0);
  } finally { h.cleanup(); }
}

// 5. 研判模式 idle / planning / executing 三态系统提示逐字节完全一致（Issue #104 零前缀缓存失效）
{
  const hIdle = await boot({ tier: "assess", scope: "first", planActive: false });
  const hPlan = await boot({ tier: "assess", scope: "first", planActive: true });
  try {
    const idlePrompt = hIdle.prompt();
    const planPrompt = hPlan.prompt();
    ok("idle 回合注入统一 ASSESSMENT MODE（含 ask_user_question、实测回报与 TODO SYNC）且与规划期逐字节一致",
      idlePrompt === planPrompt
      && idlePrompt.includes("ASSESSMENT MODE (tier=assess)")
      && idlePrompt.includes("ask_user_question") && idlePrompt.includes("TODO SYNC (do not batch)")
      && !idlePrompt.includes("phase=") && !idlePrompt.includes("EVIDENCE.md"),
      idlePrompt);
  } finally { hIdle.cleanup(); hPlan.cleanup(); }
}

// 6. 单向兼容迁移：旧 state.json 中的 "full" 与 POST { tier: "full" } 均自动规范为 "assess"
{
  const h = await boot({ tier: "full", scope: "auto", planActive: false });
  try {
    const g = await h.callState("GET", h.session.id);
    ok("旧 state.json 中的 tier='full' 启动自动迁移为 'assess'", g.status === 200 && g.body.tier === "assess", JSON.stringify(g));
    const p1 = await h.callState("POST", h.session.id, { tier: "full" });
    ok("POST { tier: 'full' } 静默兼容并落盘规范为 'assess'", p1.status === 200 && p1.body.tier === "assess", JSON.stringify(p1));
    const bad = await h.callState("POST", h.session.id, { tier: "unknown" });
    ok("非法 tier 仍拒 400 且提示 off|light|assess", bad.status === 400 && /off\|light\|assess/.test(bad.body.message), JSON.stringify(bad));
  } finally { h.cleanup(); }
}

// 7a. autoApprove=true + 研判模式：未发生真实用户交互前，exit_plan_mode 绝不自动批准，#29 守卫也不放行
{
  const h = await boot({ tier: "assess", autoApprove: true, planActive: true });
  try {
    const reviewReq = {
      agent: h.agent,
      questions: [{ id: "plan-review", question: "Review", intent: { kind: "plan-review", approve: "Approve" } }],
    };
    // 首轮开场消息（助手尚未产出）不得解锁自动批准
    h.fire("session/event", h.session, { type: "turn/start", data: { turn: 1 } });
    h.fire("session/event", h.session, { type: "user/message", data: { turn: 1, source: { kind: "user" }, content: [{ type: "text", text: "评估并改造缓存层" }] } });

    const denyExitBefore = h.guard({ name: "run_code", arguments: { code: "await exit_plan_mode({ plan: '# p' })" }, agent: h.agent });
    const allowExitLong = h.guard({ name: "run_code", arguments: { code: "await exit_plan_mode({ plan: '# p' })", timeoutMs: 600000 }, agent: h.agent });
    ok("研判模式未交互前，#29 守卫仍拦截无 timeoutMs 的 exit_plan_mode（与条件自动批准同步）",
      typeof denyExitBefore === "string" && allowExitLong === undefined, JSON.stringify({ denyExitBefore, allowExitLong }));

    const gatedRes = h.fire("user-questions/request", reviewReq, () => "NEXT");
    const stBefore = await h.callState("GET", h.session.id);
    ok("研判模式首轮跳过提问直接交计划 → 不自动批准（退回人工评审卡并记 gatedAssess）",
      gatedRes === "NEXT" && stBefore.body.autoFires === 0
      && stBefore.body.debug.auto.gatedAssess >= 1 && stBefore.body.debug.auto.assessEngaged === false,
      JSON.stringify({ gatedRes, fires: stBefore.body.autoFires, auto: stBefore.body.debug.auto }));

    // 非实质/非提问信号均不得误解锁：权限审批弹窗、取消/超时 reject、pending、全跳
    const approvalReq = {
      agent: h.agent,
      questions: [{
        id: "perm-1",
        question: "Allow bash?",
        detail: "rm -rf tmp",
        options: [{ label: "Allow" }, { label: "Deny" }],
        intent: { kind: "approval", approve: "Allow", reject: "Deny" },
      }],
    };
    await h.fire("user-questions/request", approvalReq, () => Promise.resolve({ answers: [{ id: "perm-1", selected: ["Allow"] }] }));

    const askReq = {
      agent: h.agent,
      questions: [{ id: "q1", question: "先评估还是直接出方案？", options: [{ label: "先评估" }, { label: "直接出方案" }] }],
    };
    let rejCaught = false;
    try {
      await h.fire("user-questions/request", askReq, () => Promise.reject(new Error("ASK_ABORTED")));
    } catch { rejCaught = true; }
    await h.fire("user-questions/request", askReq, () => Promise.resolve({ pending: true, callId: "c-pend" }));
    await h.fire("user-questions/request", askReq, () => Promise.resolve({ answers: [{ id: "q1", selected: [] }] }));

    const stillGated = h.fire("user-questions/request", reviewReq, () => "NEXT");
    ok("权限审批弹窗 / 取消 reject / pending 超时 / 全跳回答均不解锁研判自动批准",
      rejCaught && stillGated === "NEXT", JSON.stringify({ rejCaught, stillGated }));
    h.fire("session/event", h.session, { type: "user/message", data: {
      source: { kind: "user-question-reply", callId: "c-pend", outcome: "cancelled" }, content: [],
    } });

    // 7b. ask_user_question 收到实质作答（异步 Promise）→ 透传不代答，并在作答完成后解锁 exit_plan_mode 自动批准
    let nextCalled = 0;
    const answerPayload = { answers: [{ id: "q1", selected: ["先评估"] }] };
    const askOut = await h.fire("user-questions/request", askReq, () => { nextCalled += 1; return Promise.resolve(answerPayload); });
    ok("autoApprove=true 下研判模式的 ask_user_question 绝不自动批准（原样透传给用户）",
      askOut === answerPayload && nextCalled === 1, JSON.stringify(askOut));

    const allowExitAfter = h.guard({ name: "run_code", arguments: { code: "await exit_plan_mode({ plan: '# p' })" }, agent: h.agent });
    const denyAsk = h.guard({ name: "run_code", arguments: { code: "await ask_user_question({ questions: [] })" }, agent: h.agent });
    const allowAsk = h.guard({ name: "run_code", arguments: { code: "await ask_user_question({ questions: [] })", timeoutMs: 600000 }, agent: h.agent });
    ok("用户实质回答提问后，#29 守卫放行 exit_plan_mode，但仍强制拦截无 timeoutMs 的 ask_user_question",
      allowExitAfter === undefined && typeof denyAsk === "string" && allowAsk === undefined,
      JSON.stringify({ allowExitAfter, denyAsk, allowAsk }));

    const reviewRes = h.fire("user-questions/request", reviewReq, () => "NEXT");
    const stAfter = await h.callState("GET", h.session.id);
    ok("autoApprove=true 下用户回答提问后的 exit_plan_mode 评审自动批准并递增 autoFires",
      reviewRes && reviewRes.answers?.[0]?.selected?.[0] === "Approve" && stAfter.body.autoFires === 1,
      JSON.stringify({ reviewRes, fires: stAfter.body.autoFires }));

    // 7c. 计划退出（plan/mode active=false）后复位，下一轮研判重新要求交互
    h.setActive(false);
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { turn: 1, active: false } });
    h.setActive(true);
    h.fire("session/event", h.session, { type: "plan/mode", data: { turn: 2, active: true } });
    const resetRes = h.fire("user-questions/request", reviewReq, () => "NEXT");
    const resetGuard = h.guard({ name: "run_code", arguments: { code: "await exit_plan_mode({ plan: '# p2' })" }, agent: h.agent });
    ok("计划模式退出重入后 assessEngaged 清零，下一轮研判重新门控",
      resetRes === "NEXT" && typeof resetGuard === "string", JSON.stringify({ resetRes, resetGuard }));
  } finally { h.cleanup(); }
}

// 7d. 延时回答（timed ask_user_question 的 user-question-reply 消息）解锁研判自动批准；全跳回复不解锁
{
  const h = await boot({ tier: "assess", autoApprove: true, planActive: true });
  try {
    const reviewReq = {
      agent: h.agent,
      questions: [{ id: "plan-review", question: "Review", intent: { kind: "plan-review", approve: "Approve" } }],
    };
    // 全跳的延时回答不解锁
    const ask = callId => h.fire("user-questions/request", {
      agent: h.agent, questions: [{ id: "q1", question: "选择方案" }], wait: { callId, timed: true },
    }, () => ({ pending: true, callId }));
    ask("c-late-1");
    h.fire("session/event", h.session, {
      type: "user/message",
      data: {
        source: { kind: "user-question-reply", callId: "c-late-1", outcome: "answered" },
        content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", answers: [{ id: "q1", selected: [] }] }) }],
      },
    });
    ok("全跳的延时 user-question-reply 不解锁自动批准",
      h.fire("user-questions/request", reviewReq, () => "NEXT") === "NEXT");

    // 带 custom 文本的延时回答解锁
    ask("c-late-2");
    h.fire("session/event", h.session, {
      type: "user/message",
      data: {
        source: { kind: "user-question-reply", callId: "c-late-2", outcome: "answered" },
        content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", answers: [{ id: "q1", selected: [], custom: "按方案 B 执行" }] }) }],
      },
    });
    const lateRes = h.fire("user-questions/request", reviewReq, () => "NEXT");
    ok("实质作答的延时 user-question-reply 解锁研判自动批准",
      lateRes && lateRes.answers?.[0]?.selected?.[0] === "Approve", JSON.stringify(lateRes));
  } finally { h.cleanup(); }
}

// 7e. 跨回合纯文字研判讨论：助手在第 1 回合输出研判后，第 2 回合用户跟进确认解锁自动批准（含隔离投影重断言不误清）
{
  for (const withProjection of [true, false]) {
    const h = await boot({ tier: "assess", scope: "always", autoApprove: true, planActive: false, withProjection });
    try {
      const reviewReq = {
        agent: h.agent,
        questions: [{ id: "plan-review", question: "Review", intent: { kind: "plan-review", approve: "Approve" } }],
      };
      // Turn 1：进入计划模式 → 开口提问 → 助手输出研判分析（不调 exit_plan_mode）→ 回合结束（原生计划保持开启）
      h.fire("session/event", h.session, { type: "turn/start", data: { turn: 1 } });
      h.fire("session/event", h.session, { type: "user/message", data: { turn: 1, source: { kind: "user" }, content: [{ type: "text", text: "帮我评估重构可行性" }] } });
      h.fire("session/event", h.session, { type: "plan/mode", data: { turn: 1, active: true } });
      h.fire("session/event", h.session, { type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "可行，有 A/B 两套方案，选哪套？" }] } } });
      h.fire("session/event", h.session, { type: "turn/end", data: { turn: 1 } });

      ok("纯文字研判第 1 回合结束尚未收到用户跟进时仍不自动批准（projection=" + withProjection + "）",
        h.fire("user-questions/request", reviewReq, () => "NEXT") === "NEXT");

      // Turn 2：用户跟进确认方向 → 解锁自动批准，即便无投影时 decidePlanning 幂等重断言也不清掉
      h.fire("session/event", h.session, { type: "turn/start", data: { turn: 2 } });
      h.fire("session/event", h.session, { type: "user/message", data: { turn: 2, source: { kind: "user" }, content: [{ type: "text", text: "按方案 A 推进，出计划吧" }] } });
      const t2Res = h.fire("user-questions/request", reviewReq, () => "NEXT");
      const t2Guard = h.guard({ name: "run_code", arguments: { code: "await exit_plan_mode({ plan: '# A' })" }, agent: h.agent });
      ok("助手研判后的第 2 回合用户跟进确认解锁自动批准与 #29 放行（projection=" + withProjection + "）",
        t2Res && t2Res.answers?.[0]?.selected?.[0] === "Approve" && t2Guard === undefined,
        JSON.stringify({ t2Res, t2Guard }));
    } finally { h.cleanup(); }
  }
}

// 7f. light 档首轮自动批准行为不变；从 light 显式切到 assess 会清掉此前遗留的交互标记
{
  const h = await boot({ tier: "light", autoApprove: true, planActive: true });
  try {
    const reviewReq = {
      agent: h.agent,
      questions: [{ id: "plan-review", question: "Review", intent: { kind: "plan-review", approve: "Approve" } }],
    };
    const lightRes = h.fire("user-questions/request", reviewReq, () => "NEXT");
    const lightGuard = h.guard({ name: "run_code", arguments: { code: "await exit_plan_mode({ plan: '# L' })" }, agent: h.agent });
    ok("light 档 + autoApprove=true 首轮无需前置提问仍直接自动批准与放行",
      lightRes && lightRes.answers?.[0]?.selected?.[0] === "Approve" && lightGuard === undefined,
      JSON.stringify({ lightRes, lightGuard }));

    // 先在 light 档答一次提问，再切到 assess 档 → 历史提问不得免除新切入的研判门控
    await h.fire("user-questions/request", {
      agent: h.agent,
      questions: [{ id: "q-light", question: "Continue?", options: [{ label: "Yes" }] }],
    }, () => Promise.resolve({ answers: [{ id: "q-light", selected: ["Yes"] }] }));
    await h.callState("POST", h.session.id, { tier: "assess" });
    const afterSwitch = h.fire("user-questions/request", reviewReq, () => "NEXT");
    ok("从 light 显式切换到 assess 时清空旧交互状态，不跳过研判门控",
      afterSwitch === "NEXT", JSON.stringify(afterSwitch));
  } finally { h.cleanup(); }
}

// 8. client.js UI：规范 id="assess" / 标签「研判」、phaseText 兼容与区分、设置页无旧「全量」文案
{
  let loadedMod = null;
  globalThis.window = { __ModuleLoader__: { load: (m) => { loadedMod = m; } } };
  await import("../lib/client.js?assessui=" + Date.now());
  const exp = loadedMod.factory(() => ({}));
  ok("client.js phaseText 1 参向后兼容（计划/计划中）",
    exp.__phaseText("armed") === "计划" && exp.__phaseText("planning") === "计划中");
  ok("client.js phaseText 研判模式（assess/旧full）返回「研判」「研判中」",
    exp.__phaseText("armed", "assess") === "研判"
    && exp.__phaseText("planning", "assess") === "研判中"
    && exp.__phaseText("planning", "full") === "研判中"
    && exp.__phaseText("executing", "assess") === "执行中");
  const src = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");
  ok("client.js 滑块第三档已规范为 id:'assess' / label:'研判' 且无旧「全量」文案与已注明研判条件自动批准",
    src.includes('id: "assess", get label() { return T("研判"); }') && !src.includes("全量")
    && src.includes("不影响研判模式的提问卡") && src.includes("研判模式下仅在本轮回答提问或跟进确认方向后生效"));
}

if (failed > 0) {
  console.error("assess-mode: " + failed + " failed");
  process.exit(1);
}
console.log("assess-mode: all passed");
