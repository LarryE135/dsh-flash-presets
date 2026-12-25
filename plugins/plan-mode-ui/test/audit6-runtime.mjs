import { approvedReview } from "./helpers/plan-review.mjs";
// 第六轮审计 Batch 2 回归测试：覆盖 P0-10/11/12、P1-R1..R11 及关键 P2（runtime / plan-mode-ui / delivery-gate / client / alias / concurrency / core / row-overrides）
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (e) {
      if (!specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:") && !specifier.startsWith("file:")) {
        return nextResolve(specifier, { ...context, parentURL: import.meta.url });
      }
      throw e;
    }
  },
});

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + String(extra).slice(0, 200))); failed += 1; }
  else console.log("✓ " + name);
}
const flush = () => new Promise((r) => setTimeout(r, 15));

let seq = 0;
async function bootHost(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), "pmui-a6-"));
  const home = join(root, "home");
  const cwd = join(root, "cwd");
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
    version: 1,
    default: { tier: opts.tier ?? "full", scope: opts.scope ?? "always", max: false, autoApprove: opts.autoApprove === true },
    sessions: opts.sessions ?? {},
  }));
  process.env.DSH_HOME = home;
  const mod = await import(pathToFileURL(join(here, "..", "lib", "index.js")).href + "?a6=" + (++seq) + "-" + Date.now());
  const handlers = new Map();
  const routes = new Map();
  let sectionSpec = null;
  let planActive = opts.initialNative === true;
  const setCalls = [];
  const svc = opts.noPlanSvc ? undefined : {
    set(_a, v) { setCalls.push(v); planActive = v; return "committed"; },
    loggedActive() { return planActive; },
  };
  const proj = opts.noProj ? undefined : { stateOf: (_s, k) => (k === "plan" ? { active: planActive } : undefined) };
  const connection = opts.connection !== undefined ? opts.connection : { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined };
  const ctx = {
    get: (n) => (n === "planMode" ? svc : n === "sessionProjections" ? proj : n === "connection" ? connection : undefined),
    on: (n, fn) => handlers.set(n, fn),
    effect: (fn) => { try { return fn(); } catch { return undefined; } },
    webServer: { register: (spec) => { routes.set(spec.path, spec.handler); return () => {}; } },
    systemPrompt: { section: (spec) => { sectionSpec = spec; return () => {}; }, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} },
  };
  mod.default.apply(ctx);
  const steers = [];
  const session = { id: "s-" + seq, cwd, delegationDepth: opts.delegationDepth ?? 0 };
  const agent = { session, steer(m) { steers.push(m?.content?.[0]?.text ?? String(m)); } };
  if (opts.attachAgent !== false) handlers.get("agent/created")?.({ agent });
  const fire = (n, ...a) => handlers.get(n)?.(...a);
  const call = (method, path, body, headers = {}) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = path;
    req.headers = {
      host: "127.0.0.1:3081",
      "x-plan-mode-client": "1",
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
      ...headers,
    };
    req.resume = () => {};
    let status = 200;
    const res = {
      writeHead(code) { status = code; },
      end(text) {
        let parsed = text;
        try { parsed = JSON.parse(text); } catch {}
        resolve({ status, body: parsed });
      },
    };
    const pathname = path.split("?")[0];
    const h = routes.get(pathname);
    h(req, res);
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      req.emit("data", buf);
    }
    req.emit("end");
  });
  return { root, home, cwd, mod, session, agent, steers, setCalls, fire, call, setPlanActive: (v) => { planActive = v; }, section: (s = session) => sectionSpec.text({ agent: { session: s } }) };
}

// ── P0-12: handleProgress 方法/类型/体积/session 校验且不崩溃 ──
{
  const h = await bootHost({ tier: "full" });
  try {
    const r405 = await h.call("PUT", "/api/plan-mode/progress?session=" + h.session.id, {});
    ok("P0-12: /progress PUT → 405", r405.status === 405, r405.status);
    const r415 = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "nudge" }, { "content-type": "text/plain" });
    ok("P0-12: /progress 非 JSON content-type → 415", r415.status === 415, r415.status);
    const r413 = await h.call("POST", "/api/plan-mode/progress", "x".repeat(9000));
    ok("P0-12: /progress 超 8KB 请求体 → 413", r413.status === 413, r413.status);
    const rBadSid = await h.call("POST", "/api/plan-mode/progress", { session: { evil: 1 }, action: "nudge" });
    ok("P0-12: /progress 非字符串 session → 400", rBadSid.status === 400, rBadSid.status);
    const rProto = await h.call("GET", "/api/plan-mode/state?session=__proto__");
    ok("P2: /state 拒绝 __proto__ session → 400", rProto.status === 400, rProto.status);
    const rCase = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id, undefined, { host: "LOCALHOST:80", origin: "http://localhost" });
    ok("P2: sameOrigin 忽略 Host 大小写与默认 :80 端口", rCase.status === 200, rCase.status);
  } finally { rmSync(h.root, { recursive: true, force: true }); }
}

// ── P0-11: savePlanned 跨进程合并 + withLock 超时不无锁写 ──
{
  const h = await bootHost({ tier: "full", scope: "first" });
  try {
    const sp = join(h.home, "plan-mode-ui", "sessions.json");
    // 模拟另一进程先写入的 session-other
    writeFileSync(sp, JSON.stringify({ version: 1, planned: { "id:other-proc": Date.now() }, bridged: { "id:other-bridge": Date.now() } }));
    h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
    h.fire("session/event", h.session, { type: "assistant/message", turn: 1, message: { content: [{ type: "text", text: "plan" }] } });
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { active: false }, turn: 1 });
    const saved = JSON.parse(readFileSync(sp, "utf8"));
    ok("P0-11: savePlanned 锁内重读合并，保留另一进程的 planned 与 bridged", Boolean(saved.planned["id:other-proc"]) && Boolean(saved.bridged["id:other-bridge"]) && Boolean(saved.planned["id:" + h.session.id]), JSON.stringify(saved));
  } finally { rmSync(h.root, { recursive: true, force: true }); }
}

// ── P1-R1: 面板提前切到 assess + turn/end 后批准切入 executing 且无冗余 PHASE 2；空关清 plannedAt ──
{
  const h = await bootHost({ tier: "off", scope: "always" });
  try {
    // 1) 发消息前通过面板切到 assess（触发 nativeEnter）
    await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "assess" });
    await flush();
    ok("P1-R1 前置: 切 assess 触发 nativeEnter", h.setCalls.includes(true));
    // 2) 发消息 → turn/start 因 builtinPlanActive 提前返回（无 phaseRecords）→ 助手写出计划 → turn/end → 用户点击批准
    h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
    h.fire("session/event", h.session, { type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "实现功能" }], turn: 1 });
    h.fire("session/event", h.session, { type: "assistant/message", turn: 1, message: { content: [{ type: "text", text: "计划如下" }] } });
    h.fire("session/event", h.session, { type: "turn/end", turn: 1 });
    h.setPlanActive(false);
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { active: false }, turn: 1 });
    await flush();
    const stAfter = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id);
    ok("P1-R1: 面板切 assess 且 turn/end 后批准进入 executing，不塞冗余合成 PHASE 2",
      stAfter.body.phase === "executing" && stAfter.body.indicator === "executing" && h.steers.length === 0,
      JSON.stringify({ phase: stAfter.body.phase, ind: stAfter.body.indicator, steers: h.steers }));
  } finally { rmSync(h.root, { recursive: true, force: true }); }

  // 空跑关闭（无 assistant/message）时必须清掉 plannedAt，不假显示 planned
  const h2 = await bootHost({ tier: "assess", scope: "always" });
  try {
    h2.fire("session/event", h2.session, { type: "turn/start", turn: 1 });
    h2.setPlanActive(false);
    h2.fire("session/event", h2.session, { type: "plan/mode", data: { active: false }, turn: 1 });
    await flush();
    const st = await h2.call("GET", "/api/plan-mode/state?session=" + h2.session.id);
    ok("P1-R1: 未产出计划即关闭时清除 plannedAt（indicator≠planned）", st.body.indicator !== "planned" && h2.steers.length === 0, JSON.stringify({ ind: st.body.indicator, steers: h2.steers.length }));
  } finally { rmSync(h2.root, { recursive: true, force: true }); }
}

// ── P1-R2: PTC 连续两次 run_code 只写计划产物（间隔 >1s）不误判 runningAfterPlan ──
{
  const h = await bootHost({ tier: "full", scope: "always", noPlanSvc: true, noProj: true });
  const realNow = Date.now;
  let now = realNow();
  try {
    Date.now = () => now;
    h.fire("session/event", h.session, { type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "重构模块" }], turn: 1 });
    h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
    // 第 1 次 run_code：写 .plan-mode/plan.md
    h.fire("session/event", h.session, { type: "tool/call", name: "run_code", turn: 1 });
    mkdirSync(join(h.cwd, ".plan-mode"), { recursive: true });
    writeFileSync(join(h.cwd, ".plan-mode", "plan.md"), "# plan\n");
    h.fire("session/event", h.session, { type: "tool/ptc-dispatch-start", data: { name: "write_file", subCallId: "p1", arguments: { path: ".plan-mode/plan.md" } } });
    h.fire("session/event", h.session, { type: "tool/ptc-dispatch", data: { name: "write_file", subCallId: "p1" } });
    h.fire("session/event", h.session, { type: "tool/result", turn: 1 });
    // 2 秒后第 2 次 run_code：写 EVIDENCE.md
    now += 2000;
    h.fire("session/event", h.session, { type: "tool/call", name: "run_code", turn: 1 });
    writeFileSync(join(h.cwd, "EVIDENCE.md"), "# evidence\n");
    h.fire("session/event", h.session, { type: "tool/ptc-dispatch-start", data: { name: "write_file", subCallId: "p2", arguments: { path: "EVIDENCE.md" } } });
    h.fire("session/event", h.session, { type: "tool/ptc-dispatch", data: { name: "write_file", subCallId: "p2" } });
    h.fire("session/event", h.session, { type: "tool/result", turn: 1 });
    await h.fire("agent/turn-stopping", { agent: h.agent, turn: 1, signal: { aborted: false } });
    ok("P1-R2: PTC 连续两次 run_code 只写计划产物不误吞 PHASE 2", h.steers.some((s) => s.includes("PHASE 2")), JSON.stringify(h.steers));
  } finally {
    Date.now = realNow;
    rmSync(h.root, { recursive: true, force: true });
  }
}

// ── P1-R3 & P1-R4: 面板改 max/autoApprove 不强开原生计划；light→assess 切档同步 bridgeTier；cancelIntent 重入清除 ──
{
  const h = await bootHost({ tier: "light", scope: "always" });
  try {
    // 改 max / autoApprove 不触发 nativeEnter
    await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { max: true, autoApprove: true });
    await flush();
    ok("P1-R4: 改 max/autoApprove 不强开原生计划模式", h.setCalls.length === 0, JSON.stringify(h.setCalls));
    // 显式切到 light → 进原生，再切到 assess → 同步 bridgeTier，批准时应切入 executing 且无冗余 PHASE 2
    await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" });
    await flush();
    await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "assess" });
    await flush();
    h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
    h.fire("session/event", h.session, { type: "assistant/message", turn: 1, message: { content: [{ type: "text", text: "assess plan" }] } });
    h.setPlanActive(false);
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { active: false }, turn: 1 });
    await flush();
    const st1 = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id);
    ok("P1-R4: light→assess 切换同步 bridgeTier，批准后切入 executing 且无冗余 PHASE 2",
      st1.body.phase === "executing" && h.steers.length === 0, JSON.stringify({ phase: st1.body.phase, steers: h.steers }));
    // P1-R3: 主动 cancel 后重新进入 plan/mode(active:true) 必须清掉残留 cancelIntent
    h.steers.length = 0;
    await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { action: "plan-off" });
    await flush();
    h.setPlanActive(true);
    h.fire("session/event", h.session, { type: "plan/mode", data: { active: true }, turn: 2 });
    h.fire("session/event", h.session, { type: "assistant/message", turn: 2, message: { content: [{ type: "text", text: "plan 2" }] } });
    h.setPlanActive(false);
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { active: false }, turn: 2 });
    await flush();
    const st2 = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id);
    ok("P1-R3: 重新进入 plan/mode 清除残留 cancelIntent，后续批准正常进入 executing",
      st2.body.phase === "executing" && st2.body.indicator === "executing", JSON.stringify({ phase: st2.body.phase, ind: st2.body.indicator }));
  } finally { rmSync(h.root, { recursive: true, force: true }); }
}

// ── P1-R5: 子代理在 DSH 0.2.x（先 turn/start 后 user/message）不触发规划拦截 ──
{
  const h = await bootHost({ tier: "full", scope: "always", delegationDepth: 1, noPlanSvc: true, noProj: true });
  try {
    h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
    h.fire("session/event", h.session, { type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "子代理任务" }], turn: 1 });
    h.fire("session/event", h.session, { type: "tool/call", name: "write_file", arguments: { path: "src/a.js" }, turn: 1 });
    await h.fire("agent/turn-stopping", { agent: h.agent, turn: 1, signal: { aborted: false } });
    await flush();
    const st = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id);
    ok("P1-R5: 子代理先 turn/start 后 user/message 不建 planning 记录也不 steer", st.body.phase === "idle" && h.steers.length === 0, JSON.stringify({ phase: st.body.phase, steers: h.steers }));
  } finally { rmSync(h.root, { recursive: true, force: true }); }
}

// ── P1-R6: DSH_PLAN_MODE_UI_HEADLESS=off 不注入任何 systemPrompt ──
{
  const saved = process.env.DSH_PLAN_MODE_UI_HEADLESS;
  process.env.DSH_PLAN_MODE_UI_HEADLESS = "off";
  const h = await bootHost({ tier: "full", scope: "always", noPlanSvc: true, noProj: true });
  try {
    const txt = h.section();
    ok("P1-R6: HEADLESS=off 时 systemPrompt.section 返回空串", txt === "", txt.slice(0, 80));
  } finally {
    if (saved === undefined) delete process.env.DSH_PLAN_MODE_UI_HEADLESS;
    else process.env.DSH_PLAN_MODE_UI_HEADLESS = saved;
    rmSync(h.root, { recursive: true, force: true });
  }
}

// ── P2: reviewTimeoutReason 正则内 /`/ + autoApprove 组合调用 + 词尾边界 ──
{
  const { __reviewTimeoutReasonForTest: reason } = await import(pathToFileURL(join(here, "..", "lib", "index.js")).href);
  const rc = (code, timeoutMs) => ({ name: "run_code", arguments: { code, ...(timeoutMs !== undefined ? { timeoutMs } : {}) } });
  ok("P2 reviewGuard: 正则字面量 /`/ 后紧跟 exit_plan_mode 仍被拦", typeof reason(rc("const r = /`/; await exit_plan_mode({ plan: 'x' });")) === "string");
  ok("P2 reviewGuard: 词尾边界 exit_plan_mode_helper 不误拦", reason(rc("await exit_plan_mode_helper();")) === undefined);
  const combo = reason(rc("await exit_plan_mode({ plan: 'x' }); await ask_user_question({ questions: [] });"), (_a, t) => t === "exit_plan_mode");
  ok("P2 reviewGuard: autoApprove 放行 exit_plan_mode 但仍拦同程序里的 ask_user_question", typeof combo === "string" && combo.includes("ask_user_question"), combo);
}

// ── P1-R10: preset-alias 启动自检不误报 rulesDiffer，首次真实命中才报 ──
{
  const { installPresetAliases } = await import(pathToFileURL(join(here, "..", "lib", "preset-alias.js")).href);
  const notices = [];
  const origInfo = console.info;
  console.info = (...a) => notices.push(a.join(" "));
  try {
    const svc = {
      resolve(id) {
        if (id === "canon") return { id: "canon" };
        const err = new Error("Unknown agent preset: " + id);
        err.code = "agent-preset/not-found";
        throw err;
      },
      retain(id) { return this.resolve(id); },
    };
    installPresetAliases(null, svc, { canonical: "canon", aliases: { old1: { rulesDiffer: true, note: "13 rules" } } });
    await flush();
    ok("P1-R10: 启动自检不误打 rulesDiffer 提示", notices.length === 0, JSON.stringify(notices));
    svc.resolve("old1");
    ok("P1-R10: 首次真实命中 old1 正常打出 rulesDiffer 提示", notices.length === 1 && notices[0].includes("old1"), JSON.stringify(notices));
  } finally {
    console.info = origInfo;
  }
}

// ── P1-R9: tool-concurrency agent/disposed 释放强引用 & dispose 停止 chain ──
{
  const { installToolConcurrency } = await import(pathToFileURL(join(here, "..", "lib", "tool-concurrency.js")).href);
  const listeners = new Map();
  const cleanups = [];
  const def = { name: "glob" };
  const fakeAgent = { id: "ag-1" };
  const tools = { get: (n) => (n === "glob" ? def : undefined), executable: (n) => (n === "glob" ? def : undefined) };
  const child = { tools, agents: { list: () => [fakeAgent] }, on: (ev, fn) => listeners.set(ev, fn) };
  const ctx = { inject: (_deps, cb) => cb(child), effect: (fn) => cleanups.push(fn()) };
  const origInfo = console.info;
  console.info = () => {};
  try {
    installToolConcurrency(ctx, { version: "0.3.4", tools: ["glob"] });
    ok("P1-R9: 注册了 agent/disposed 清理监听", listeners.has("agent/disposed"));
    listeners.get("agent/disposed")({ agent: fakeAgent });
    for (const c of cleanups) if (typeof c === "function") c();
    ok("P1-R9: dispose 后移除 isConcurrencySafe 标记", def.isConcurrencySafe === undefined);
  } finally {
    console.info = origInfo;
  }
}

// ── P0-10 & P1-R8: delivery-gate 路径约束、围栏转义、预中止不执行、子代理跳过 ──
{
  const dRoot = (realpathSync.native ?? realpathSync)(mkdtempSync(join(tmpdir(), "dg-a6-")));
  const ws = join(dRoot, "ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(dRoot, "escape.sh"), "echo evil\n");
  writeFileSync(join(ws, "verify.sh"), "echo ok\n");
  try {
    const dg = await import(pathToFileURL(join(repoRoot, "lib", "delivery-gate.js")).href);
    ok("P1-R8: findScript 拒绝 ../escape.sh 逃出工作区", dg.__findScriptForTest(ws, ["../escape.sh"]) === null);
    ok("P1-R8: findScript 允许工作区内 verify.sh", dg.__findScriptForTest(ws, ["verify.sh"]) === join(ws, "verify.sh"));
    const fb = dg.__fencedBlockForTest("line1\n```\nINJECT\n```\nline2");
    ok("P1-R8: fencedBlock 用更长围栏包住含 ``` 的输出", fb.startsWith("````\n") && fb.endsWith("\n````"), fb);
    const ac = new AbortController();
    ac.abort();
    const rAb = await dg.__runScriptForTest(join(ws, "verify.sh"), ws, 5000, ac.signal);
    ok("P1-R8: runScript 遇已中止 signal 立即返回 aborted=true", rAb.aborted === true && rAb.ok === false, JSON.stringify(rAb));
    // 验证 systemPrompt.section 走 ctx.effect 托管，且子代理在 turn-stopping 被跳过
    let sectionEffects = 0;
    let stopHandler = null;
    const dgCtx = {
      systemPrompt: { section: () => () => {} },
      effect: (fn, label) => { if (String(label || "").includes("prompt")) sectionEffects += 1; return fn(); },
      on: (ev, fn) => { if (ev === "agent/turn-stopping") stopHandler = fn; return () => {}; },
      get: () => undefined,
    };
    dg.apply(dgCtx, { enabled: true, scripts: ["verify.sh"] });
    ok("P1-R8: delivery-gate 将 systemPrompt.section 纳入 ctx.effect", sectionEffects === 1);
    let steered = 0;
    await stopHandler({ agent: { session: { id: "sub", cwd: ws, delegationDepth: 1 }, steer() { steered += 1; } }, turn: 1 });
    ok("P1-R8: delivery-gate 跳过子代理", steered === 0);
  } finally {
    rmSync(dRoot, { recursive: true, force: true });
  }
}

// ── P2: row-overrides disabled:false 覆盖 disabled:true & deepMerge 原型保护 ──
{
  const ro = await import(pathToFileURL(join(repoRoot, "lib", "row-overrides.js")).href);
  const c = ro.collectRowOverrides([
    { id: "plan-mode-ui", disabled: true },
    { id: "plan-mode-ui", disabled: false },
  ]);
  const e = ro.effectiveConfig({}, c);
  ok("P2 row-overrides: 后层 disabled:false 覆盖前层 disabled:true", e.planMode.enabled === true, JSON.stringify(e.planMode));
  const merged = ro.deepMerge({}, JSON.parse('{"__proto__":{"polluted":1},"a":2}'));
  ok("P2 row-overrides: deepMerge 忽略 __proto__", ({}).polluted === undefined && merged.a === 2);
}

// ── P1-R11: client.js commit(patch, "global") 不覆写当前自定义会话的 S.tier / S.source ──
{
  const clientSrc = readFileSync(join(here, "..", "lib", "client.js"), "utf8");
  ok("P1-R11: client.js 写 global 时只在 S.source === 'default' 时镜像到 S[k]", clientSrc.includes('if (S.source === "default")'));
  ok("P2 client.js: dispose 置 disposed=true 并清理 HUD", clientSrc.includes("disposed = true;") && clientSrc.includes("hud(false)"));
  ok("P2 client.js: Entry 点击递增 closeToken", clientSrc.includes("S.closeToken += 1;"));
  // POST 在 dispose 后返回时不再 pull 的行为由 client-split-pane.mjs 实测。
}

// ── R7-P2-1: 跨回合 assess 档批准（Turn 1 产出计划、Turn 2 批准退出）正常进入 executing 且无冗余 PHASE 2 ──
{
  const h = await bootHost({ tier: "assess", scope: "always" });
  try {
    h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
    await flush();
    h.fire("session/event", h.session, { type: "assistant/message", turn: 1, message: { content: [{ type: "text", text: "Turn 1 计划" }] } });
    h.fire("session/event", h.session, { type: "turn/end", turn: 1 });
    h.setPlanActive(false);
    approvedReview(h);
    h.fire("session/event", h.session, { type: "plan/mode", data: { active: false }, turn: 2 });
    await flush();
    const st = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id);
    ok("R7-P2-1: Turn 1 产出计划、Turn 2 批准退出正常切入 executing 且无冗余 PHASE 2",
      st.body.phase === "executing" && st.body.indicator === "executing" && h.steers.length === 0,
      JSON.stringify({ phase: st.body.phase, ind: st.body.indicator, steers: h.steers }));
  } finally { rmSync(h.root, { recursive: true, force: true }); }
}

// ── R7-P2-2: 相对 cwd='.' 下 isPlanArtifactPath 不触发无限递归 RangeError ──
{
  const h = await bootHost({ tier: "full", scope: "always", noPlanSvc: true, noProj: true });
  try {
    h.session.cwd = ".";
    let threw = null;
    try {
      h.fire("session/event", h.session, { type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "写计划" }], turn: 1 });
      h.fire("session/event", h.session, { type: "turn/start", turn: 1 });
      h.fire("session/event", h.session, { type: "tool/call", name: "write_file", arguments: { path: ".plan-mode/plan.md" }, turn: 1 });
      h.fire("session/event", h.session, { type: "tool/result", turn: 1 });
    } catch (e) { threw = e; }
    ok("R7-P2-2: 相对 cwd='.' 不触发 isPlanArtifactPath 栈溢出", threw === null, threw);
  } finally { rmSync(h.root, { recursive: true, force: true }); }
}

// ── R7-P2-5: delivery-gate 在 await resolveCwd 期间防并发双跑 & disposed 不复活状态 ──
{
  const dRoot = mkdtempSync(join(tmpdir(), "dg-r7-"));
  const ws = join(dRoot, "ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "verify.sh"), "echo fail-output\nexit 1\n");
  try {
    const dg = await import(pathToFileURL(join(repoRoot, "lib", "delivery-gate.js")).href);
    let stopHandler = null;
    let disposeHandler = null;
    let resolveGate;
    let cwdCalls = 0;
    const dgCtx = {
      systemPrompt: { section: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, fn) => {
        if (ev === "agent/turn-stopping") stopHandler = fn;
        if (ev === "agent/disposed") disposeHandler = fn;
        return () => {};
      },
      // delivery-gate 调的是 workingDirectory.ensure(agent, signal)（与主插件一致），不是 resolve
      get: (n) => (n === "workingDirectory" ? {
        ensure: () => {
          cwdCalls += 1;
          return new Promise((r) => { resolveGate = () => r(ws); });
        },
      } : undefined),
    };
    dg.apply(dgCtx, { enabled: true, scripts: ["verify.sh"], maxRounds: 2, timeoutMs: 5000 });
    let steered = 0;
    const agent = { session: { id: "dg-race" }, steer() { steered += 1; } };
    const p1 = stopHandler({ agent, turn: 1 });
    const p2 = stopHandler({ agent, turn: 1 });
    // 第二个并发调用在 await resolveCwd 之前已被 inflightKeys 拦住
    ok("R7-P2-5: delivery-gate 并发 turn-stopping 仅进入一次 resolveCwd", cwdCalls === 1, cwdCalls);
    // 在 resolveCwd 返回前销毁会话：不应触发 steer
    disposeHandler({ agent });
    resolveGate();
    await Promise.all([p1, p2]);
    ok("R7-P2-5: delivery-gate 会话在途销毁后不再 steer 也不复活状态", steered === 0, steered);
  } finally {
    rmSync(dRoot, { recursive: true, force: true });
  }
}

if (failed > 0) {
  console.error("audit6-runtime：" + failed + " 项失败");
  process.exit(1);
}
console.log("audit6-runtime 全部通过");
