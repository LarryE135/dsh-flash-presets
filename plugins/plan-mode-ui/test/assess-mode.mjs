// Issue #88 回归测试：研判模式（tier="assess"，彻底替代旧 "full" 档，单向兼容老配置 "full" -> "assess"）
// 验证：
// 1. 原生计划模式激活时，tier="assess" 紧随 plan:policy 注入精简 ASSESS_POLICY（先研判、先 ask_user_question、纯探讨不提前调 exit_plan_mode，不含 P0-EXEC.yml）
// 2. tier="light" 保持纯桥接让位，不注入 ASSESS_POLICY
// 3. scope="auto" 下第 2 回合简短研判/探讨提问（<20字）在 tier="assess" 主动重进原生只读保护，而 tier="light" 不额外重进
// 4. 原生批准（plan/mode active=false）后直接进入 executing 且无冗余合成 PHASE 2 催办；executing 提示段简洁执行（无 EVIDENCE.md / P0-EXEC.yml）
// 5. idle 回合仍注入 ACCEPTANCE + ASSESS_IDLE + TODO SYNC
// 6. 旧配置 state.json 里的 tier="full" 与 POST { tier: "full" } 均静默单向迁移为 "assess"
// 7. autoApprove=true 时：ask_user_question 绝不自动批准，且 PTC #29 守卫仍拦未带 timeoutMs>=600000 的 ask_user_question；exit_plan_mode 仍可自动批准
// 8. client.js UI：规范 id="assess" / 标签「研判」、phaseText 兼容与区分、无旧「全量」文案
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
async function boot({ tier = "assess", scope = "auto", autoApprove = false, planActive = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), "pmui-assess-"));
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
    snapshot(_s, keys) {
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
      if (n === "sessionProjections") return projections;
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
    cleanup: () => { try { rmSync(home, { recursive: true, force: true }); } catch {} },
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
    ok("研判模式规划期含 TODO SYNC (deferred) 且不含 P0-EXEC.yml / EVIDENCE.md",
      p.includes("TODO SYNC (deferred)") && !p.includes("P0-EXEC.yml") && !p.includes("EVIDENCE.md"), p);
  } finally { h.cleanup(); }
}

// 2. tier="light" + 原生计划模式进行中 → 仍为纯桥接，不注入 ASSESS_POLICY
{
  const h = await boot({ tier: "light", planActive: true });
  try {
    const p = h.prompt();
    ok("light 档原生规划期保持纯桥接，不注入 ASSESS_POLICY",
      !p.includes("ASSESSMENT MODE") && p.includes("TODO SYNC (deferred)"), p);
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
    h.fire("session/event", h.session, { type: "plan/mode", data: { turn: 1, active: false } });
    await new Promise((r) => setTimeout(r, 10));
    const st = await h.callState("GET", h.session.id);
    ok("批准后状态切入 executing 且不向对话塞冗余合成 PHASE 2",
      st.body.phase === "executing" && st.body.indicator === "executing" && h.steers.length === 0,
      JSON.stringify({ phase: st.body.phase, ind: st.body.indicator, steers: h.steers }));
    const execPrompt = h.prompt();
    ok("executing 阶段提示词含 ACCEPTANCE + 实测回报 + TODO SYNC，不含旧 EVIDENCE.md / P0-EXEC.yml / 合成 PHASE 2",
      execPrompt.includes("ACCEPTANCE") && /measured numbers/i.test(execPrompt)
      && execPrompt.includes("TODO SYNC (do not batch)")
      && !execPrompt.includes("EVIDENCE.md") && !execPrompt.includes("P0-EXEC.yml") && !execPrompt.includes("PHASE 2"),
      execPrompt);
  } finally { h.cleanup(); }
}

// 5. 研判模式 idle 回合（native=false, phase=idle）仍保留轻量研判与实测提醒
{
  const h = await boot({ tier: "assess", scope: "first", planActive: false });
  try {
    const idlePrompt = h.prompt();
    ok("idle 回合注入 ACCEPTANCE + ASSESS_IDLE（含 ask_user_question 与 TODO SYNC）且不含 EVIDENCE.md",
      idlePrompt.includes("ACCEPTANCE") && idlePrompt.includes("ASSESSMENT MODE (tier=assess)")
      && idlePrompt.includes("ask_user_question") && idlePrompt.includes("TODO SYNC (do not batch)")
      && !idlePrompt.includes("EVIDENCE.md"),
      idlePrompt);
  } finally { h.cleanup(); }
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

// 7. autoApprove=true + 研判模式：ask_user_question 绝不自动批准，且 #29 守卫仍强制 timeoutMs>=600000；exit_plan_mode 仍自动批准
{
  const h = await boot({ tier: "assess", autoApprove: true, planActive: true });
  try {
    let nextCalled = 0;
    const askReq = {
      agent: h.agent,
      questions: [{ id: "q1", question: "先评估还是直接出方案？", options: [{ label: "先评估" }, { label: "直接出方案" }] }],
    };
    const askRes = h.fire("user-questions/request", askReq, () => { nextCalled += 1; return "NEXT"; });
    ok("autoApprove=true 下研判模式的 ask_user_question 绝不自动批准（交给用户）",
      askRes === "NEXT" && nextCalled === 1, askRes);

    const reviewReq = {
      agent: h.agent,
      questions: [{ id: "plan-review", question: "Review", intent: { kind: "plan-review", approve: "Approve" } }],
    };
    const reviewRes = h.fire("user-questions/request", reviewReq, () => "NEXT");
    ok("autoApprove=true 下确认方向后的 exit_plan_mode 评审仍可自动批准",
      reviewRes && reviewRes.answers?.[0]?.selected?.[0] === "Approve", JSON.stringify(reviewRes));

    const denyAsk = h.guard({ name: "run_code", arguments: { code: "await ask_user_question({ questions: [] })" }, agent: h.agent });
    const allowAsk = h.guard({ name: "run_code", arguments: { code: "await ask_user_question({ questions: [] })", timeoutMs: 600000 }, agent: h.agent });
    ok("autoApprove=true 下 PTC 调 ask_user_question 未给 timeoutMs 仍被 #29 守卫拦截",
      denyAsk !== undefined && allowAsk === undefined, JSON.stringify({ denyAsk, allowAsk }));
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
  ok("client.js 滑块第三档已规范为 id:'assess' / label:'研判' 且无旧「全量」文案",
    src.includes('{ id: "assess", label: "研判"') && !src.includes("全量") && src.includes("不影响研判模式的提问卡"));
}

if (failed > 0) {
  console.error("assess-mode: " + failed + " failed");
  process.exit(1);
}
console.log("assess-mode: all passed");
