// a66e498 计划状态与路由回归。每次挂载都在独立的临时 DSH_HOME 内，双实例用例显式共用。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, after } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createMonitorHandler } from "../lib/monitor-route.js";
import { createSessionInspector } from "../lib/plan-paths.js";

const root = mkdtempSync(join(tmpdir(), "plan-a66e498-"));
const originalHome = process.env.DSH_HOME;
process.env.DSH_HOME = root;
after(() => {
  if (originalHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = originalHome;
  rmSync(root, { recursive: true, force: true });
});
const parts = text => [{ type: "text", text }];
const message = text => ({ source: { kind: "user" }, content: parts(text) });
const statePath = "/api/plan-mode/state";
const progressPath = "/api/plan-mode/progress";
const monitorPath = "/api/flash-presets/monitor";
const tasks = globalThis[Symbol.for("dsh-flash-sh/active-tasks@1")] ??= new WeakMap();

function begin(handler, url, body) {
  const req = Object.assign(new EventEmitter(), {
    method: body === undefined ? "GET" : "POST", url,
    headers: { host: "localhost", "x-plan-mode-client": "1", "content-type": "application/json" },
  });
  let status = 200;
  const response = new Promise(resolve => handler(req, {
    writeHead(code) { status = code; },
    end(text) { resolve({ status, ...JSON.parse(text) }); },
  }, { principal: { kind: "owner" } }));
  return () => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
    return response;
  };
}

let generation = 0;
async function boot({ home, tier = "assess", autoApprove = true, scope = "auto", services = {}, config = {}, max = false } = {}) {
  const fresh = !home;
  home ??= mkdtempSync(join(root, "home-"));
  process.env.DSH_HOME = home;
  const dir = join(home, "plan-mode-ui");
  const file = join(dir, "state.json");
  const cwd = join(home, "work");
  const plan = join(cwd, ".plan-mode", "plan.md");
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(cwd, ".plan-mode"), { recursive: true });
  if (fresh) writeFileSync(file, JSON.stringify({ default: { tier, autoApprove, scope, max } }));
  const mod = await import("../lib/index.js?a66e498=" + ++generation);
  const handlers = new Map(), routes = new Map(), notices = [];
  const events = [];
  const session = { id: "main", cwd, delegationDepth: 0, seq: 0, readEvents: (lo, hi) => events.slice(lo, hi) };
  const agent = { session, steer(m) { notices.push(m.content[0].text); }, inject() {} };
  let dispose, section, guard;
  const fire = (type, ...args) => handlers.get(type)?.(...args);
  const ctx = {
    on(type, fn) { handlers.set(type, fn); return () => handlers.delete(type); },
    get(name) { return services[name]; }, inject() {},
    effect(fn, name) { const d = fn(); if (name === "plan-mode-ui: runtime state cleanup") dispose = d; },
    webServer: { register({ path, handler }) { routes.set(path, handler); } },
    systemPrompt: { section(s) { section = s; }, getSectionOrder: () => 500 },
    ...(services.tools === false ? {} : { tools: { guard(fn) { guard = fn; } } }),
    logger: { info() {}, warn() {} },
  };
  const mount = cfg => { mod.default.apply(ctx, { compositionCheck: false, ...cfg }); fire("agent/created", { agent }); };
  mount(config);
  const emit = (type, data = {}, s = session) => {
    const event = { type, data, seq: s.seq ?? 0 };
    s.seq = event.seq + 1;
    if (s === session) events.push(event);
    fire("session/event", s, event);
  };
  const mode = active => emit("plan/mode", { active });
  const ask = (id, next, extra = {}) => fire("user-questions/request", {
    agent, questions: [{ id: "choice", question: "Which?" }], wait: { callId: id, timed: true }, ...extra,
  }, next);
  const reply = (callId, outcome = "answered") => emit("user/message", {
    source: { kind: "user-question-reply", outcome, callId },
    content: parts(JSON.stringify({ callId, answers: [{ id: "choice", selected: ["A"] }] })),
  });
  const review = (callId = "review", signal) => fire("user-questions/request", {
    agent, signal, questions: [{ id: "plan-review", intent: { kind: "plan-review", approve: "Approve", callId } }],
  }, () => "manual")?.answers?.[0].selected[0] ?? "manual";
  const result = (name, callId, value, isError = false) => fire("tools/result", { name, callId, agent }, { isError, value });
  const query = (path, patch, suffix = "?session=main") => begin(routes.get(path), path + suffix, patch)();
  return {
    home, file, dir, cwd, plan, session, agent, emit, mode, fire, ask, reply, review, result, notices, query, routes,
    mount: cfg => { dispose(); mount(cfg); }, guard: exec => guard?.(exec),
    state: (patch, global = false) => query(statePath, patch, global ? "" : "?session=main"),
    progress: () => query(progressPath), stop: (turn = 1) => fire("agent/turn-stopping", { agent, turn }),
    protocol: () => section.text({ agent }), record: () => mod.__phaseRecordsForTest.get("id:main"),
  };
}

test("PLAN-01 仅明确的跟进确认能解锁研判，拒绝、延期、追问和空白均不增加 autoFires", async () => {
  const h = await boot();
  h.mode(true);
  h.emit("turn/start", { turn: 1 });
  h.emit("assistant/message", { message: { content: parts("正在分析") } });
  h.emit("turn/end", { turn: 1 });
  h.emit("turn/start", { turn: 2 });
  for (const text of ["先不要执行，等我确认", "这一步有风险吗？", "   ", "再等一下", "I do not approve", "同意吗", "可以，但先别做"]) {
    h.emit("user/message", message(text));
    assert.equal(h.review(), "manual", text);
    assert.equal((await h.state()).autoFires, 0);
  }
  h.emit("user/message", message("按方案 A 推进，出计划吧"));
  assert.equal(h.review(), "Approve");
  assert.equal((await h.state()).autoFires, 1);
});

test("PLAN-01 新提问的拒绝不能沿用旧回答，无论拒绝来自选项还是自由输入", async () => {
  const h = await boot();
  h.mode(true);
  for (const answer of [{ custom: "先不要执行，等我确认" }, { selected: ["A", "暂不执行"] }]) {
    h.ask("earlier", () => ({ answers: [{ id: "choice", selected: ["A"] }] }));
    h.ask("current", () => ({ answers: [{ id: "choice", ...answer }] }));
    assert.equal(h.review(), "manual");
  }
  h.ask("last", () => ({ answers: [{ id: "choice", custom: "confirm" }] }));
  assert.equal(h.review(), "Approve");
});

test("PLAN-01 并发提问有一项拒绝时，另一项肯定答复不能解锁评审", async () => {
  for (const refusalFirst of [true, false]) {
    const h = await boot();
    h.mode(true);
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const waiting = [h.ask("one", () => first.promise), h.ask("two", () => second.promise)];
    const yes = { answers: [{ id: "choice", selected: ["A"] }] };
    const no = { answers: [{ id: "choice", selected: ["暂不执行"] }] };
    first.resolve(refusalFirst ? no : yes);
    second.resolve(refusalFirst ? yes : no);
    await Promise.all(waiting);
    assert.equal(h.review(), "manual");
    assert.equal((await h.state()).autoFires, 0);
    h.ask("retry", () => yes);
    assert.equal(h.review(), "Approve");
  }
  const h = await boot();
  h.mode(true);
  h.ask("delayed", () => ({ pending: true, callId: "delayed" }));
  h.emit("user/message", message("等我确认再做"));
  h.reply("delayed");
  assert.equal(h.review(), "manual");
});

test("PLAN-02 旧 Promise、旧 callId、过期代理不能为新计划确认，合法跨轮回答仍有效", async () => {
  for (const change of ["reenter", "dispose", "replace"]) {
    const h = await boot();
    h.mode(true);
    const pending = Promise.withResolvers();
    const previous = h.ask("a", () => pending.promise);
    h.ask("late", () => ({ pending: true, callId: "late" }));
    if (change === "reenter") h.mode(false);
    else {
      if (change === "dispose") h.fire("agent/disposed", { agent: h.agent });
      h.fire("agent/created", { agent: { ...h.agent } });
    }
    h.mode(true);
    pending.resolve({ answers: [{ id: "choice", selected: ["A"] }] });
    await previous;
    h.reply("late");
    assert.equal(h.review(), "manual", change);
    assert.equal((await h.state()).autoFires, 0);
  }
  const h = await boot();
  h.mode(true);
  h.emit("turn/start", { turn: 1 });
  h.ask("current", () => ({ pending: true, callId: "current" }));
  h.emit("turn/end", { turn: 1 });
  h.emit("turn/start", { turn: 2 });
  h.reply("unknown");
  assert.equal(h.review(), "manual");
  h.reply("current");
  assert.equal(h.review(), "Approve");
});

test("PLAN-03 双实例撤销全局或会话授权立即生效，读失败时保持人工并支持恢复", async () => {
  for (const global of [true, false]) {
    const first = await boot({ tier: "light" });
    const second = await boot({ home: first.home });
    assert.equal((await second.state({ autoApprove: false }, global)).status, 200);
    assert.equal(first.review(), "manual");
    assert.equal((await first.state()).autoApprove, false);
    await second.state({ autoApprove: true }, global);
    assert.equal((await first.state()).autoApprove, true);
    renameSync(first.file, first.file + ".bak");
    mkdirSync(first.file);
    assert.equal(first.review(), "manual");
    assert.equal((await first.state()).status, 503);
    rmSync(first.file, { recursive: true });
    renameSync(first.file + ".bak", first.file);
    assert.equal(first.review(), "Approve");
  }
});

test("PLAN-04 两个返回次序下均不抢认同一文件，后续独占写入可恢复续跑", async () => {
  for (const reverse of [false, true]) {
    const h = await boot();
    const other = { ...h.session, id: "other" };
    const second = { session: other, steer() { assert.fail("other received a continuation"); } };
    h.fire("agent/created", { agent: second });
    const pair = reverse ? [second, h.agent] : [h.agent, second];
    const start = s => h.emit("tool/call", { name: "write_file", callId: "w", arguments: { path: ".plan-mode/plan.md" } }, s);
    const finish = s => h.emit("tool/result", { message: { toolCallId: "w", isError: false } }, s);
    for (const a of pair) { h.emit("turn/start", { turn: 1 }, a.session); start(a.session); }
    writeFileSync(h.plan, "plan A");
    writeFileSync(h.plan, "final plan B");
    finish(pair[0].session);
    await h.fire("agent/turn-stopping", { agent: pair[0], turn: 1 });
    finish(pair[1].session);
    for (const agent of pair) await h.fire("agent/turn-stopping", { agent, turn: 1 });
    assert.equal(h.notices.length, 0);
    start(h.session);
    writeFileSync(h.plan, "exclusive new plan A");
    finish(h.session);
    await h.stop();
    assert.match(h.notices[0], /PHASE 2/);
  }
});

function writePlan(h, { ptc, id, value, args = { command: "echo plan > .plan-mode/plan.md" }, write }) {
  const spec = { name: "fl_bash", arguments: args, turn: 1 };
  h.emit(ptc ? "tool/ptc-dispatch-start" : "tool/call", { ...spec, ...(ptc ? { subCallId: id } : { callId: id }) });
  if (write) write();
  else writeFileSync(h.plan, "plan " + id);
  if (value !== undefined) h.result(spec.name, id, value);
  if (ptc) h.emit("tool/ptc-dispatch", { name: spec.name, subCallId: id, isError: false });
  else h.emit("tool/result", { message: { source: { callId: id }, isError: false } });
}
const success = { exitCode: 0, timedOut: false };

test("PLAN-05 直调和 PTC 仅确认前台成功版本，失败、超时、取消、未启动和缺少结构化结果都不续跑", async () => {
  for (const ptc of [false, true]) {
    const h = await boot();
    h.emit("turn/start", { turn: 1 }, { ...h.session, id: "other" });
    h.emit("turn/start", { turn: 1 });
    for (const [i, value] of [undefined, null, { ...success, exitCode: 1 }, { ...success, timedOut: true },
      { ...success, aborted: true }, { ...success, started: false }, { ...success, kind: "background" }, success].entries()) {
      writePlan(h, { ptc, id: "command-" + i + "x".repeat(i), value });
      await h.stop();
      assert.equal(h.notices.length, value === success ? 1 : 0);
    }
  }
});

test("PLAN-06 尚待答复时暂停续跑和催办，前台超时的继续等待与取消分别结算", async () => {
  const h = await boot();
  h.emit("turn/start", { turn: 1 });
  h.emit("assistant/message", { message: { content: parts("计划初稿已写好") } });
  const waitForAnswer = Promise.withResolvers();
  const first = h.ask("one", () => waitForAnswer.promise);
  const timer = new AbortController();
  const timeout = Object.assign(new Error("timed out"), { code: "ASK_TIMED_OUT" });
  const second = h.ask("two", () => Promise.reject(timeout), { signal: timer.signal });
  timer.abort(timeout);
  await assert.rejects(second, /timed out/);
  h.result("ask_user_question", "two", { pending: true, callId: "two" });
  h.emit("tool/call", { callId: "business", name: "write", arguments: { path: "business.js" } });
  await wait(5);
  await h.stop();
  assert.equal(h.notices.length, 0);
  writeFileSync(h.plan, "plan");
  await h.stop();
  waitForAnswer.resolve({ pending: true, callId: "one" });
  await first;
  h.reply("one", "cancelled");
  await h.stop();
  assert.equal(h.notices.length, 0);
  h.reply("two");
  await h.stop();
  assert.match(h.notices[0], /PHASE 2/);
});

test("PLAN-08 旧注册路由在读正文后重载，不能改授权、排队提醒或停止任务", async () => {
  const h = await boot({ autoApprove: false });
  let stopped = 0;
  tasks.set(h.session, new Map([["task", { id: "task", visible: () => true, stop() { stopped++; } }]]));
  const pending = [
    [statePath, { autoApprove: true }],
    [progressPath, { action: "nudge" }],
    [monitorPath + "/abort", { taskId: "task" }],
  ].map(([path, body]) => begin(h.routes.get(path), path + "?session=main", body));
  h.mount({});
  for (const end of pending) assert.equal((await end()).status, 409);
  assert.equal(stopped, 0);
  assert.equal((await h.progress()).debug.nudges, 0);
  assert.equal(JSON.parse(readFileSync(h.file)).default.autoApprove, false);
  assert.equal((await h.state()).autoApprove, false);
});

test("PLAN-09 第 2 回合首条用户消息在工具与提示快照前触发重规划，重复认领和 pre-step 不重复调用", async () => {
  for (const enabled of [true, false]) {
    let pending, calls = 0;
    const planMode = { get: () => ({ active: false, pending }), set(_agent, on) { pending = on; calls++; return "queued"; } };
    const h = await boot({ services: { planMode }, config: { promptCache: { enabled } } });
    h.emit("turn/start", { turn: 2 });
    const msg = message("重新设计缓存层");
    const payload = { agent: h.agent, message: msg, turn: 2 };
    h.fire("agent/inbox/claimed", payload);
    assert.equal(pending, true);
    assert.match(h.protocol(), /ASSESSMENT MODE/);
    assert.equal(h.record().phase, "planning");
    h.fire("agent/inbox/claimed", payload);
    await h.fire("agent/pre-step", { ...payload, messages: [msg], step: 1 }, () => ({ kind: "enter", messages: [msg] }));
    h.emit("user/message", msg);
    assert.equal(calls, 1);
  }
});

test("PLAN-10 命令通道失败与显式 setter 抛错均恢复当前回合的文件探测", async () => {
  for (const mode of ["reject", "error", "setter"]) {
    let calls = 0;
    const services = mode === "setter"
      ? { planMode: { get: () => ({ active: false }), set() { calls++; throw Error("expected setter error"); } } }
      : { commands: { async execute() { calls++; if (mode === "reject") throw Error("expected refusal"); return { result: { kind: "error" } }; } } };
    const h = await boot({ tier: mode === "setter" ? "off" : "light", services });
    const turn = mode === "setter" ? 2 : 1;
    if (mode === "setter") await h.state({ tier: "assess" });
    h.emit("turn/start", { turn });
    const claimed = { agent: h.agent, message: message("继续"), turn };
    h.fire("agent/inbox/claimed", claimed);
    h.fire("agent/inbox/claimed", claimed);
    await wait(20);
    assert.equal(calls, 1);
    assert.equal((await h.state()).phase, "planning");
    assert.equal(h.record().bridged, false);
    writeFileSync(h.plan, "confirmed plan");
    await h.stop(turn);
    assert.match(h.notices[0], /PHASE 2/);
  }
});

test("PLAN-11 无工具守卫时只批准一次，不相干的回执不释放占位，取消与失败可重试", async () => {
  const h = await boot({ tier: "light", services: { tools: false } });
  h.mode(true);
  const controller = new AbortController();
  assert.equal(h.review("r1", controller.signal), "Approve");
  assert.equal(h.review("r2"), "manual");
  h.result("exit_plan_mode", "r2", null, true);
  assert.equal(h.review("r3"), "manual");
  assert.equal((await h.state()).autoFires, 1);
  controller.abort();
  assert.equal(h.review("r4"), "Approve");
  h.result("exit_plan_mode", "r4", null, true);
  assert.equal(h.review("r5"), "Approve");
  h.result("exit_plan_mode", "r5", { approved: true });
  assert.equal(h.review("r6"), "manual");
  h.mode(false);
  h.mode(true);
  assert.equal(h.review("r7"), "Approve");
});

test("PLAN-12 计划写入清除阴性缓存，秒内和跨秒实际开工均不再提示", async () => {
  for (const ptc of [true, false]) for (const delay of [0, 1200]) {
    const h = await boot();
    const real = Date.now;
    const start = real();
    try {
      Date.now = () => start;
      h.emit("turn/start", { turn: 1 });
      const read = () => h.emit("tool/call", { name: "read", callId: "r" });
      read();
      writePlan(h, { ptc, id: "write", value: success });
      Date.now = () => start + delay;
      read();
      read();
      assert.equal(h.record().callsAfterPlan, 2);
      await h.stop();
      assert.equal(h.notices.length, 0);
      assert.equal(h.record().resumedByWork, true);
    } finally { Date.now = real; }
  }
});

test("PLAN-13 续跑与缺计划提示在投递失败后仍可重试，成功一次后才记 scope=first", async () => {
  for (const missing of [false, true]) {
    const h = await boot({ scope: "first" });
    let attempts = 0;
    h.agent.steer = msg => {
      attempts++;
      if (attempts === 1) throw Error("expected delivery failure");
      if (attempts === 2) return Promise.reject(Error("expected delivery rejection"));
      h.notices.push(msg.content[0].text);
    };
    h.emit("turn/start", { turn: 1 });
    if (missing) h.emit("tool/call", { name: "write", arguments: { path: "business.js" } });
    else writeFileSync(h.plan, "plan");
    for (let i = 0; i < 2; i++) {
      await h.stop();
      assert.equal(h.record().phase, "planning");
      assert.equal(h.record().corrected, undefined);
      assert.equal((await h.progress()).plan.planned, false);
    }
    await Promise.all([h.stop(), h.stop()]);
    assert.equal(attempts, 3);
    assert.match(h.notices[0], missing ? /PLAN NOT FOUND/ : /PHASE 2/);
    h.emit("turn/end", { turn: 1 });
    assert.equal((await h.progress()).plan.planned, true);
  }
});

test("PLAN-19 匿名对象和字符串会话并存时全局切档成功且与磁盘一致", async () => {
  const h = await boot();
  h.emit("turn/start", { turn: 1 });
  const anonymous = { cwd: h.cwd, delegationDepth: 0 };
  h.fire("agent/created", { agent: { session: anonymous } });
  h.emit("turn/start", { turn: 1 }, anonymous);
  const updated = await h.state({ tier: "light" }, true);
  assert.equal(updated.status, 200);
  assert.equal(updated.tier, "light");
  assert.equal(updated.session, null);
  assert.equal(JSON.parse(readFileSync(h.file)).default.tier, "light");
  assert.equal((await h.state()).tier, "light");
});

test("PLAN-21 磁盘头、会话、嵌套 header 的子代理均不能进入规划、报告和监控", async () => {
  const registry = new Map();
  const h = await boot({ services: { agents: registry } });
  const folder = join(h.home, "sessions", "fixture", "session-disk");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "session.v4.jsonl"), JSON.stringify({ delegationDepth: 2 }) + "\n");
  for (const session of [{ id: "disk" }, { id: "object", delegationDepth: 1 }, { id: "nested", header: { origin: "subagent" } }]) {
    registry.set(session.id, { session });
    h.emit("turn/start", { turn: 1 }, session);
    const suffix = "?session=" + session.id;
    assert.equal((await h.query(statePath, undefined, suffix)).phase, "idle");
    for (const path of ["/api/plan-mode/insights", monitorPath]) {
      assert.equal((await h.query(path, undefined, suffix)).status, 404);
    }
  }
  registry.set("main", h.agent);
  for (const path of ["/api/plan-mode/insights", monitorPath]) {
    assert.equal((await h.query(path)).status, 200);
    registry.set("main", { session: { id: "main", origin: "subagent" } });
    assert.equal((await h.query(path)).status, 404);
    registry.set("main", h.agent);
  }
});

test("PLAN-22 审批事实超出图标有效期仍保留，本轮手动计划在 off 下也报告批准", async () => {
  for (const tier of ["assess", "off"]) {
    const h = await boot({ tier });
    const real = Date.now;
    let now = real();
    try {
      Date.now = () => now;
      h.emit("turn/start", { turn: 1 });
      h.mode(true);
      h.result("exit_plan_mode", "exit", { approved: true });
      h.mode(false);
      for (const minute of [0, 14, 28, 30, 31]) {
        now = real() + minute * 60_000;
        h.emit("step/start", { turn: 1 });
        const state = await h.state();
        if (tier === "assess") assert.equal(state.indicator, "executing");
        const progress = await h.progress();
        assert.equal(progress.plan.approved, true);
        assert.equal(progress.plan.planned, tier === "assess");
      }
      h.emit("turn/end", { turn: 1 });
      assert.equal((await h.state()).indicator, "off");
      h.emit("turn/start", { turn: 2 });
      assert.equal((await h.progress()).plan.approved, false);
    } finally { Date.now = real; }
  }
});

test("PLAN-25 无头三档均注入一次 MAX MODE，重载后 lagTurns 从环境或默认值重新读取", async () => {
  const previous = { mode: process.env.DSH_PLAN_MODE_UI_HEADLESS, lag: process.env.DSH_PLAN_LAG_TURNS };
  try {
    process.env.DSH_PLAN_MODE_UI_HEADLESS = "prompt";
    delete process.env.DSH_PLAN_LAG_TURNS;
    for (const tier of ["off", "light", "assess"]) {
      const h = await boot({ tier, max: true, config: { lagTurns: 9 } });
      assert.equal(h.protocol().match(/MAX MODE/g)?.length, 1);
      assert.equal((await h.progress()).lagThreshold, 9);
      h.mount({});
      assert.equal((await h.progress()).lagThreshold, 2);
    }
  } finally {
    if (previous.mode === undefined) delete process.env.DSH_PLAN_MODE_UI_HEADLESS;
    else process.env.DSH_PLAN_MODE_UI_HEADLESS = previous.mode;
    if (previous.lag === undefined) delete process.env.DSH_PLAN_LAG_TURNS;
    else process.env.DSH_PLAN_LAG_TURNS = previous.lag;
  }
});

test("SHELL-09 路径中的 RUNNER~1 是字面目录名，开头的 ~ 和变量仍不能作为写入证据", () => {
  const cwd = join(root, "RUNNER~1");
  mkdirSync(cwd, { recursive: true });
  const { isPlanArtifactWrite, workspaceOf } = createSessionInspector();
  const session = { cwd };
  const target = ".plan-mode/plan.md";
  const recognized = (workdir, dest = target) => isPlanArtifactWrite("fl_bash", { command: "echo plan > " + dest, workdir }, session);
  assert.equal(recognized(cwd), true);
  assert.equal(recognized(".", "../RUNNER~1/" + target), true);
  for (const dynamic of ["~", "$HOME"]) {
    assert.equal(recognized(dynamic + "/.."), false);
    assert.equal(recognized(".", dynamic + "/../" + target), false);
  }
  assert.equal(recognized(".."), false);
  assert.equal(workspaceOf(session), workspaceOf({ cwd: realpathSync.native(cwd) }));
});

test("SHELL-09 Windows /c/ 写入路径和工作目录在直调与 PTC 下都可归属", { skip: process.platform !== "win32" }, async () => {
  const source = fileURLToPath(new URL("../../flash-sh/vendor/win32-x64/flash-sh.exe", import.meta.url));
  const engine = process.arch === "x64" && existsSync(source);
  let bin;
  if (engine) {
    const { stageRuntimeBinary } = await import("../../flash-sh/lib/fl-bash/runtime-bin.js");
    const runtime = stageRuntimeBinary(source, readFileSync(source + ".sha256", "utf8").split(/\s+/)[0]);
    after(runtime.release);
    bin = runtime.bin;
  }
  const drive = p => p.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, d) => "/" + d.toLowerCase());
  for (const ptc of [true, false]) for (const workdir of [true, false]) {
    const h = await boot();
    h.emit("turn/start", { turn: 1 }, { ...h.session, id: "other" });
    h.emit("turn/start", { turn: 1 });
    const run = command => {
      const child = spawnSync(bin, ["--timeout", "10", "-c", command], { cwd: h.cwd, windowsHide: true, timeout: 15000, encoding: "utf8" });
      assert.equal(child.status, 0, child.stderr);
      return child.stdout.trim();
    };
    const cwd = engine ? run("pwd") : drive(h.cwd);
    assert.match(cwd, /^\/[a-z]\//i);
    const args = workdir ? { command: "echo plan > .plan-mode/plan.md", workdir: cwd }
      : { command: "echo plan > '" + cwd + "/.plan-mode/plan.md'" };
    const write = engine ? () => run((workdir ? "cd '" + cwd + "' && " : "") + args.command) : undefined;
    writePlan(h, { ptc, id: "drive", value: success, args, write });
    await h.stop();
    assert.match(h.notices[0], /PHASE 2/, JSON.stringify({ ptc, args }));
  }
});

test("SHELL-16 监控每页最多 32 项，保留选中进程，任务结束后收回空页", async () => {
  const h = await boot();
  const live = new Map();
  const add = i => live.set("t" + i, {
    id: "t" + i, pid: i, visible: () => true, snapshot: () => ({ id: "t" + i }),
    stop() { live.delete("t" + i); },
  });
  tasks.set(h.session, live);
  for (let i = 1; i <= 32; i++) add(i);
  const monitor = createMonitorHandler({}, new Map([["id:main", h.agent]]), { sampler: async pid => [{ pid }] });
  const read = suffix => begin(monitor, monitorPath + "?session=main" + suffix)();
  const full = await read("");
  assert.deepEqual([full.total, full.offset, full.tasks.length], [32, 0, 32]);
  add(33);
  assert.equal((await h.state()).longTasks, 33);
  const next = await read("&offset=32");
  assert.deepEqual([next.total, next.offset, next.tasks.length], [33, 32, 1]);
  const selected = await read("&processes=t33");
  assert.equal(selected.tasks[0].id, "t33");
  assert.equal(selected.tasks[0].processes[0].pid, 33);
  assert.equal(selected.offset, 32);
  for (const suffix of ["&offset=-1", "&offset=2.5", "&offset=2&offset=3", "&offset=9007199254740992"]) {
    assert.equal((await read(suffix)).status, 400);
  }
  assert.equal((await h.query(monitorPath + "/abort", { taskId: "t33" })).status, 202);
  const last = await read("&offset=32&processes=t33");
  assert.deepEqual([last.total, last.offset, last.tasks.length], [32, 0, 32]);
});
