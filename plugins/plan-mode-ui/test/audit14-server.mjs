// 第十四轮审计（Plan-Mode Server & Auth）回归测试：
// P1-05 (?api=2 模块缓存破坏一致性 + Symbol.for 跨 query 状态共享)
// P1-06 (热重载重叠 apply(ctx2) 后旧 dispose(ctx1) 不误清 gen-2 状态 + 5 核 listener 走 ctx.effect 与 alive 守卫 + plan-routes/plan-bridge 过期 defer 守卫)
// P1-07 (同 tick POST off -> assess 在已有/无 cancelIntent 下不误删 cancelIntent，保障 updateBridgeTier 重入)
// P1-08 (sessionHeader 保留 disk origin + isSubagent 用 Number.isFinite 防 NaN 短路并识别 disk origin=subagent)
// P2-06 (dshHome trim 空白环境变量 + withLock 用 lstatSync 立即回收悬空符号链接/损坏 junction 锁)
// P2-08 (POST /monitor/abort 在 task.stop() 后失效 per-task samples 与 globalSnapshots 缓存)
// P2-09 (plan-paths / composition-check 损坏 .zstd JSON 首行回退未压缩 session.v4.jsonl)
// P2-10 (plan-store / mergeSessionMap 不将无 id 会话对象键强转为 "[object Object]" 落盘，也不在重载时驱逐有效内存对象键)
// P3-6  (host-auth sameOrigin 要求规范 Origin: parsed.origin === origin)
// P3-7  (monitor-route Windows PowerShell CIM 命令前置 $ProgressPreference='SilentlyContinue'; 且 maxBuffer=4MiB)
// P3-8  (preset-alias broken 判定对齐 + DSH_FLASH_PRESETS_ALIAS_EXTRA 多跳链式别名与环路检测)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdCompressSync } from "node:zlib";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (err) {
      if (specifier === "@deepseek-ai/dsh-llm") {
        return {
          shortCircuit: true,
          url: "data:text/javascript,export%20const%20createUserMessage%20=%20m%20=>%20({...m,%20role:%20'user'});",
        };
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:") && !specifier.startsWith("file:")) {
        return nextResolve(specifier, { ...context, parentURL: import.meta.url });
      }
      throw err;
    }
  },
});

const here = dirname(fileURLToPath(import.meta.url));
const libDir = join(here, "..", "lib");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
const ok = (cond, msg, detail = "") => {
  if (!cond) {
    failed += 1;
    console.error("FAIL " + msg + (detail ? " :: " + detail : ""));
  } else {
    passed += 1;
    console.log("PASS " + msg);
  }
};

// ── 1. P1-05: ?api=2 导入一致性与跨 query Symbol.for 状态共享 ──
{
  const indexSrc = readFileSync(join(libDir, "index.js"), "utf8");
  const insightsSrc = readFileSync(join(libDir, "insights-route.js"), "utf8");
  ok(
    indexSrc.includes('from "./prompt-cache.js?api=2"'),
    "P1-05: index.js 使用 ./prompt-cache.js?api=2",
  );
  ok(
    insightsSrc.includes('from "./tool-concurrency.js?api=2"') && insightsSrc.includes('from "./prompt-cache.js?api=2"'),
    "P1-05: insights-route.js 使用 ./tool-concurrency.js?api=2 与 ./prompt-cache.js?api=2",
  );

  // 裸导入标记 + ?api=2 读取共享 Symbol.for 状态
  const tcBare = await import("../lib/tool-concurrency.js");
  const tcApi2 = await import("../lib/tool-concurrency.js?api=2");
  const defs = [{ name: "glob", isConcurrencySafe: () => true }, { name: "grep" }];
  tcBare.markConcurrencySafe({ get: (n) => defs.find((d) => d.name === n) }, ["grep"]);
  const toolsView = tcApi2.sessionTools({ get: (n) => defs.find((d) => d.name === n) }, { id: "ag-1" });
  ok(
    toolsView.glob === "native" && toolsView.grep === "patched",
    "P1-05: tool-concurrency 裸导入与 ?api=2 导入共享 Symbol.for 标记",
    JSON.stringify(toolsView),
  );

  const pcBare = await import("../lib/prompt-cache.js");
  const pcApi2 = await import("../lib/prompt-cache.js?api=2");
  const fakeSp = { layers: {}, context: () => () => {} };
  const fakeCtx = { systemPrompt: fakeSp, on: () => () => {} };
  const detach = pcBare.attachPromptCacheStabilizer(fakeCtx, {});
  try {
    ok(
      pcApi2.promptCacheAttached(fakeSp) === true,
      "P1-05: prompt-cache 裸导入与 ?api=2 导入共享 globalThis WeakMap",
    );
  } finally {
    if (typeof detach === "function") detach();
  }
}

// ── 2. P1-06 & P1-07: 重叠热重载生命周期保护 + 同 tick off->assess cancelIntent 竞态 ──
{
  const home = mkdtempSync(join(tmpdir(), "pmui-a14-life-"));
  const oldHome = process.env.DSH_HOME;
  const oldHeadless = process.env.DSH_PLAN_MODE_UI_HEADLESS;
  process.env.DSH_HOME = home;
  delete process.env.DSH_PLAN_MODE_UI_HEADLESS;

  try {
    const plugin = (await import("../lib/index.js?a14=" + Date.now())).default;

    const makeHarness = ({ planModeSvc, commandSvc, agentsRegistry } = {}) => {
      const listeners = new Map();
      const routes = new Map();
      const cleanups = [];
      const sections = [];
      let guardFn = null;
      const ctx = {
        webServer: {
          register(spec) {
            routes.set(spec.path, spec.handler);
            return () => routes.delete(spec.path);
          },
        },
        connection: { admit: () => ({ peer: { principal: { kind: "owner" } } }) },
        systemPrompt: {
          section(spec) { sections.push(spec); return () => {}; },
          getSectionOrder: () => 500,
        },
        tools: {
          guard(fn) { guardFn = fn; return () => { guardFn = null; }; },
        },
        planMode: planModeSvc,
        commands: commandSvc,
        agents: agentsRegistry,
        get(name) { return ctx[name]; },
        on(ev, fn, opts) {
          const list = listeners.get(ev) ?? [];
          if (opts?.prepend) list.unshift(fn); else list.push(fn);
          listeners.set(ev, list);
          return () => {
            const arr = listeners.get(ev);
            if (!arr) return;
            const idx = arr.indexOf(fn);
            if (idx >= 0) arr.splice(idx, 1);
          };
        },
        effect(fn) {
          const res = fn();
          if (typeof res === "function") cleanups.push(res);
          return res;
        },
      };
      const emit = (ev, ...args) => {
        for (const fn of [...(listeners.get(ev) ?? [])]) fn(...args);
      };
      const callRoute = async (path, method, body) => {
        const handler = routes.get(path.split("?")[0]);
        const req = new EventEmitter();
        req.method = method;
        req.url = path;
        req.headers = {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json",
          "x-plan-mode-client": "1",
        };
        let status = 0;
        let headers = {};
        let raw = "";
        const res = {
          writeHead(s, h) { status = s; headers = h || {}; },
          setHeader(k, v) { headers[k.toLowerCase()] = v; },
          end(d) { raw = String(d ?? ""); },
        };
        const p = handler(req, res, { principal: { kind: "owner" } });
        if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
        req.emit("end");
        await p;
        return { status, headers, body: JSON.parse(raw || "{}") };
      };
      const disposeAll = () => {
        while (cleanups.length) {
          const fn = cleanups.pop();
          try { fn(); } catch {}
        }
      };
      return { ctx, emit, callRoute, disposeAll, sections, getGuard: () => guardFn, listeners };
    };

    // (2a) P1-06: apply(ctx1) -> apply(ctx2) -> dispose(ctx1) 不得清空 gen-2 状态；gen-1 旧监听全部走 ctx.effect 且被 alive() 屏蔽
    {
      const liveAgents = new Map();
      const setCalls = [];
      let planActive = false;
      const planSvc = {
        set(agent, on) {
          setCalls.push({ id: agent.session.id, on });
          if (on) { planActive = true; return "committed"; }
          return "queued";
        },
        get() { return { active: planActive }; },
      };
      const reg = { get: (id) => liveAgents.get(id), list: () => [...liveAgents.values()] };

      const h1 = makeHarness({ planModeSvc: planSvc, agentsRegistry: reg });
      plugin.apply(h1.ctx, { promptCache: { enabled: true } });
      // 验证 5 个核心监听已注册
      for (const ev of ["tools/result", "session/event", "agent/created", "agent/disposed", "agent/turn-stopping"]) {
        ok((h1.listeners.get(ev)?.length ?? 0) === 1, `P1-06: gen-1 注册了 ${ev}`);
      }

      // gen-1 创建一个挂起的 agent/pre-step（在 await next() 期间发生热重载）
      const s2 = { id: "g2-sess", cwd: home, delegationDepth: 0 };
      const a2 = { id: "ag-g2", session: s2, steer() {} };
      liveAgents.set("g2-sess", a2);
      const gen1PreStep = h1.listeners.get("agent/pre-step")[0];
      let releasePreStep;
      const preStepPromise = gen1PreStep(
        { step: 2, turn: 5, agent: a2, messages: [] },
        () => new Promise((resolve) => { releasePreStep = () => resolve({ kind: "enter", messages: [] }); }),
      );

      // 重叠启动 gen-2（尚未 dispose gen-1！）
      const h2 = makeHarness({ planModeSvc: planSvc, agentsRegistry: reg });
      plugin.apply(h2.ctx, { promptCache: { enabled: true } });

      // gen-2 建立活状态：agent、todo syncNudge、bridge、stats
      h2.emit("agent/created", { agent: a2 });
      await h2.callRoute("/api/plan-mode/state?session=g2-sess", "POST", { tier: "assess" });
      await sleep(20);
      h2.emit("session/event", s2, { type: "turn/start", data: { turn: 1 } });
      h2.emit("session/event", s2, { type: "todo/write", data: { turn: 1, todos: [{ content: "step 1", status: "pending" }] } });
      h2.emit("session/event", s2, { type: "turn/start", data: { turn: 5 } });
      // 在非 planning 状态下触发 turn/end 挂起 syncNudge
      planActive = false;
      h2.emit("session/event", s2, { type: "plan/mode", data: { active: false, reason: "cancel" } });
      h2.emit("session/event", s2, { type: "turn/end", data: { turn: 5 } });
      h2.sections[0]?.text({ agent: a2 });

      // 放行 gen-1 挂起的 agent/pre-step：由于 gen-1 已失活，不得消费 gen-2 的 syncNudge 或追加提醒
      releasePreStep();
      const g1Dec = await preStepPromise;
      ok(
        g1Dec.kind === "enter" && g1Dec.messages.length === 0,
        "P1-06: gen-1 挂起 pre-step 在 apply(ctx2) 后恢复时不消费 gen-2 syncNudge",
        JSON.stringify(g1Dec),
      );
      const progBefore = await h2.callRoute("/api/plan-mode/progress?session=g2-sess", "GET");
      ok(progBefore.body.debug.nudges === 1, "P1-06: gen-2 syncNudge 完好保留", JSON.stringify(progBefore.body.debug));

      // 在重叠窗口（未 dispose gen-1 前），通过 gen-1 触发陈旧事件：全部应被 !alive() 挡下
      let uqPassedNext = false;
      const g1Uq = h1.listeners.get("user-questions/request")[0];
      const uqRes = g1Uq(
        { agent: a2, questions: [{ id: "q1", options: [{ id: "ok" }], intent: { kind: "plan-review", approve: "ok" } }] },
        () => { uqPassedNext = true; return "delegated"; },
      );
      ok(uqPassedNext && uqRes === "delegated", "P1-06: gen-1 user-questions/request 失活后直接透传 next()");
      h1.emit("agent/disposed", { agent: a2 });
      h1.emit("session/event", { id: "g1-stale", cwd: home, delegationDepth: 0 }, { type: "turn/start", data: { turn: 1 } });

      // 关键：现在调用 dispose(ctx1)！必须解绑 gen-1 全部 5 个监听，且绝不擦除 gen-2 活状态！
      h1.disposeAll();
      const unsubscribedAll = ["tools/result", "session/event", "agent/created", "agent/disposed", "agent/turn-stopping"]
        .every((ev) => (h1.listeners.get(ev)?.length ?? 0) === 0);
      ok(unsubscribedAll, "P1-06: dispose(ctx1) 经 ctx.effect 解绑全部 5 个核心监听器");

      const stAfterG1Dispose = await h2.callRoute("/api/plan-mode/state?session=g2-sess", "GET");
      ok(
        stAfterG1Dispose.body.session === "g2-sess"
          && stAfterG1Dispose.body.debug.evals >= 1
          && stAfterG1Dispose.body.debug.gate.turnStart >= 2,
        "P1-06: 旧 dispose(ctx1) 在 apply(ctx2) 后不清空 gen-2 活状态与统计",
        JSON.stringify({ session: stAfterG1Dispose.body.session, evals: stAfterG1Dispose.body.debug.evals, gate: stAfterG1Dispose.body.debug.gate }),
      );
      const progAfterG1Dispose = await h2.callRoute("/api/plan-mode/progress?session=g2-sess", "GET");
      ok(progAfterG1Dispose.body.debug.nudges === 1 && progAfterG1Dispose.body.debug.tracked === 1,
        "P1-06: 旧 dispose(ctx1) 不清空 gen-2 的 todoTrack 与 syncNudge", JSON.stringify(progAfterG1Dispose.body.debug));

      // (2b) P1-06: plan-routes 过期 defer_off 不删除 gen-2 的 cancelIntent；plan-bridge 过期 command defer 不调用 store.unmarkOwned 抹掉 sessions.json
      const sOwn = { id: "g2-owned", cwd: home, delegationDepth: 0 };
      const aOwn = { id: "ag-g2-own", session: sOwn, steer() {} };
      liveAgents.set("g2-owned", aOwn);
      const h3 = makeHarness({
        commandSvc: { execute: () => Promise.resolve({ result: { kind: "success" } }) },
        agentsRegistry: reg,
      });
      plugin.apply(h3.ctx, { promptCache: { enabled: false } });
      h3.emit("agent/created", { agent: aOwn });
      await h3.callRoute("/api/plan-mode/state?session=g2-owned", "POST", { tier: "light" });
      // 在 h3 的 command defer 与 defer_off 落盘/排队期间立刻切到 h4（gen-4）！
      h3.emit("session/event", sOwn, { type: "turn/start", data: { turn: 1 } }); // 同步调用 nativeEnter(command) 写 sessions.json 并排入 command defer
      // 同时排入一个 gen-3 的 defer_off（模拟先 off，在 defer 执行前热重载到 gen-4）
      await h3.callRoute("/api/plan-mode/state?session=g2-owned", "POST", { tier: "off" });

      // 立刻启动 gen-4（在 gen-3 的 command defer 和 defer_off 触发前！）
      const g4SetCalls = [];
      const h4 = makeHarness({
        planModeSvc: {
          set(agent, on) { g4SetCalls.push({ id: agent.session.id, on }); return on ? "committed" : "queued"; },
          get() { return { active: true }; },
        },
        agentsRegistry: reg,
      });
      plugin.apply(h4.ctx, { promptCache: { enabled: false } });
      h4.emit("agent/created", { agent: aOwn });
      // gen-4 先在同会话上发起 plan-off 置位 cancelIntent
      const g4Off = await h4.callRoute("/api/plan-mode/state?session=g2-owned", "POST", { action: "plan-off" });
      ok(g4Off.status === 202, "P1-06 准备: gen-4 发起 plan-off 并置位 cancelIntent");
      // 等 gen-3 过期 defer_off 与 command defer 全部执行完
      await sleep(30);
      // 1) sessions.json 中的 bridged 归属必须未被 gen-3 过期 command defer 删掉！
      const sessJson = JSON.parse(readFileSync(join(home, "plan-mode-ui", "sessions.json"), "utf8"));
      ok(
        Boolean(sessJson.bridged?.["id:g2-owned"]),
        "P1-06: gen-3 过期 plan-bridge command defer 不调用 store.unmarkOwned 擦除 sessions.json 归属",
        JSON.stringify(sessJson),
      );
      // 2) gen-4 的 cancelIntent 必须未被 gen-3 过期 defer_off 删掉：现在 gen-4 切 assess 必须触发 nativeEnter(true) 撤销退出！
      g4SetCalls.length = 0;
      await h4.callRoute("/api/plan-mode/state?session=g2-owned", "POST", { tier: "assess" });
      await sleep(30);
      ok(
        g4SetCalls.some((c) => c.id === "g2-owned" && c.on === true),
        "P1-06: gen-3 过期 defer_off 不删除 gen-4 cancelIntent，gen-4 切 assess 正常撤销退出",
        JSON.stringify(g4SetCalls),
      );

      h3.disposeAll();
      h4.disposeAll();
      h2.disposeAll();
    }

    // (2c) P1-07: 同 tick POST { tier: "off" } -> POST { tier: "assess" }（已有 cancelIntent 与无 cancelIntent，单会话与全局）
    {
      const liveAgents = new Map();
      const setCalls = [];
      const planActiveById = new Map();
      const h = makeHarness({
        planModeSvc: {
          set(agent, on) {
            setCalls.push({ id: agent.session.id, on });
            if (on) { planActiveById.set(agent.session.id, true); return "committed"; }
            return "queued";
          },
          get(agent) { return { active: planActiveById.get(agent?.session?.id) === true }; },
        },
        agentsRegistry: { get: (id) => liveAgents.get(id), list: () => [...liveAgents.values()] },
      });
      plugin.apply(h.ctx, { promptCache: { enabled: false } });

      // 场景 1: 已有 cancelIntent（前一次 plan-off queued），同 tick POST off -> POST assess
      const s1 = { id: "race-1", cwd: home, delegationDepth: 0 };
      const a1 = { id: "ag-r1", session: s1, steer() {} };
      liveAgents.set("race-1", a1);
      h.emit("agent/created", { agent: a1 });
      await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { tier: "light" });
      await sleep(25);
      // 先通过 action=plan-off 触发 queued 退出（cancelIntent 置位）
      const qOff = await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { action: "plan-off" });
      ok(qOff.status === 202, "P1-07 准备: race-1 已有 queued cancelIntent");
      setCalls.length = 0;

      // 同 tick 连续发出 off -> assess（不要 await sleep！）
      await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { tier: "off" });
      await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { tier: "assess" });
      await sleep(30);
      ok(
        !setCalls.some((c) => c.id === "race-1" && c.on === false)
          && setCalls.some((c) => c.id === "race-1" && c.on === true),
        "P1-07: 已有 cancelIntent 时同 tick off->assess 不误删 cancelIntent 且触发 nativeEnter(true)",
        JSON.stringify(setCalls),
      );

      // 场景 2: 全局默认同 tick off -> assess（已有 cancelIntent）
      const s2 = { id: "race-g", cwd: home, delegationDepth: 0 };
      const a2 = { id: "ag-rg", session: s2, steer() {} };
      liveAgents.set("race-g", a2);
      h.emit("agent/created", { agent: a2 });
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "light" });
      h.emit("session/event", s2, { type: "turn/start", data: { turn: 1 } });
      await h.callRoute("/api/plan-mode/state?session=race-g", "POST", { action: "plan-off" });
      setCalls.length = 0;
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "off" });
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "assess" });
      await sleep(30);
      ok(
        !setCalls.some((c) => c.id === "race-g" && c.on === false)
          && setCalls.some((c) => c.id === "race-g" && c.on === true),
        "P1-07: 全局同 tick off->assess 在已有 cancelIntent 时仍触发 nativeEnter(true)",
        JSON.stringify(setCalls),
      );

      // 场景 3: 无预存 cancelIntent 时同 tick off -> assess（不触发 nativeLeave，且不遗留脏 cancelIntent）
      setCalls.length = 0;
      await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { tier: "off" });
      await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { tier: "assess" });
      await sleep(30);
      ok(
        !setCalls.some((c) => c.id === "race-1" && c.on === false)
          && setCalls.some((c) => c.id === "race-1" && c.on === true),
        "P1-07: 无预存 cancelIntent 时同 tick off->assess 跳过 nativeLeave 并干净重入",
        JSON.stringify(setCalls),
      );

      // 场景 4: 正常单独 POST off 仍正常触发 nativeLeave
      setCalls.length = 0;
      await h.callRoute("/api/plan-mode/state?session=race-1", "POST", { tier: "off" });
      await sleep(30);
      ok(
        setCalls.some((c) => c.id === "race-1" && c.on === false),
        "P1-07: 常规单次 POST off 正常触发 nativeLeave(false)",
        JSON.stringify(setCalls),
      );

      h.disposeAll();
    }
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    if (oldHeadless === undefined) delete process.env.DSH_PLAN_MODE_UI_HEADLESS; else process.env.DSH_PLAN_MODE_UI_HEADLESS = oldHeadless;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 3. P1-08 & P2-09: disk origin=subagent + NaN delegationDepth + 损坏 .zstd 回退 .jsonl ──
{
  const { createSessionInspector } = await import("../lib/plan-paths.js?api=2");
  const { headerPresetOf } = await import("../lib/composition-check.js?api=2");
  const home = mkdtempSync(join(tmpdir(), "pmui-a14-hdr-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;

  try {
    const ws = join(home, "sessions", "proj-a14");
    const mkSess = (id, files) => {
      const dir = join(ws, "session-" + id);
      mkdirSync(dir, { recursive: true });
      for (const [name, buf] of Object.entries(files)) writeFileSync(join(dir, name), buf);
    };

    // disk origin="subagent" with delegationDepth=0
    mkSess("sub-origin-disk", {
      "session.v4.jsonl.zstd": zstdCompressSync(Buffer.from(JSON.stringify({ cwd: home, delegationDepth: 0, origin: "subagent" }) + "\n")),
    });
    // disk delegationDepth=2 without origin
    mkSess("sub-depth-disk", {
      "session.v4.jsonl": Buffer.from(JSON.stringify({ cwd: home, delegationDepth: 2 }) + "\n"),
    });
    // normal main session on disk
    mkSess("main-disk", {
      "session.v4.jsonl": Buffer.from(JSON.stringify({ cwd: home, delegationDepth: 0, origin: "user" }) + "\n"),
    });
    // P2-09: corrupt JSON inside valid zstd frame + valid fallback session.v4.jsonl
    mkSess("corrupt-zstd-fallback", {
      "session.v4.jsonl.zstd": zstdCompressSync(Buffer.from('{"cwd":"/truncated\n')),
      "session.v4.jsonl": Buffer.from(JSON.stringify({ cwd: home, delegationDepth: 0, origin: "subagent", agentPreset: "flash-lean-ptc-v3-5" }) + "\n"),
    });
    // P2-09: JSON "null" primitive inside zstd frame + valid fallback session.v4.jsonl
    mkSess("null-zstd-fallback", {
      "session.v4.jsonl.zstd": zstdCompressSync(Buffer.from("null\n")),
      "session.v4.jsonl": Buffer.from(JSON.stringify({ cwd: home, delegationDepth: 1, agentPreset: "flash-lean-ptc-v3-5-balance" }) + "\n"),
    });

    const insp = createSessionInspector();

    const hSub = insp.sessionHeader({ id: "sub-origin-disk" });
    ok(hSub?.origin === "subagent" && hSub?.delegationDepth === 0, "P1-08: sessionHeader 保留 disk origin='subagent'", JSON.stringify(hSub));
    const hDepth = insp.sessionHeader({ id: "sub-depth-disk" });
    ok(hDepth?.origin === null && hDepth?.delegationDepth === 2, "P1-08: sessionHeader 缺 origin 时为 null", JSON.stringify(hDepth));

    ok(insp.isSubagent({ id: "sub-origin-disk" }) === true, "P1-08: isSubagent 识别仅落盘的 origin='subagent'");
    ok(insp.isSubagent({ id: "sub-origin-disk", delegationDepth: NaN }) === true, "P1-08: delegationDepth=NaN 不短路，回落读盘识别 origin='subagent'");
    ok(insp.isSubagent({ id: "sub-depth-disk", delegationDepth: NaN }) === true, "P1-08: delegationDepth=NaN 不短路，回落读盘识别 delegationDepth=2");
    ok(insp.isSubagent({ id: "sub-depth-disk", header: { delegationDepth: NaN } }) === true, "P1-08: header.delegationDepth=NaN 不短路");
    ok(insp.isSubagent({ id: "main-disk" }) === false, "P1-08: 正常主会话 disk origin='user' 返回 false");

    // P2-09: plan-paths & composition-check 均在损坏 .zstd 后继续扫描并命中 .jsonl
    const hFallback = insp.sessionHeader({ id: "corrupt-zstd-fallback" });
    ok(
      hFallback?.cwd === home && hFallback?.origin === "subagent",
      "P2-09: plan-paths 在损坏 JSON 的 .zstd 帧后继续回退到有效 session.v4.jsonl",
      JSON.stringify(hFallback),
    );
    const hNullFallback = insp.sessionHeader({ id: "null-zstd-fallback" });
    ok(
      hNullFallback?.cwd === home && hNullFallback?.delegationDepth === 1,
      "P2-09: plan-paths 在首行 JSON null 的 .zstd 帧后继续回退到有效 session.v4.jsonl",
      JSON.stringify(hNullFallback),
    );
    ok(
      headerPresetOf("corrupt-zstd-fallback") === "flash-lean-ptc-v3-5",
      "P2-09: composition-check 在损坏 JSON 的 .zstd 帧后继续回退到有效 session.v4.jsonl",
    );
    ok(
      headerPresetOf("null-zstd-fallback") === "flash-lean-ptc-v3-5-balance",
      "P2-09: composition-check 在首行 JSON null 的 .zstd 帧后继续回退到有效 session.v4.jsonl",
    );
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 4. P2-06: fs-lock dshHome trim + 悬空符号链接/损坏 junction 锁立即回收 ──
{
  const { dshHome, withLock } = await import("../lib/fs-lock.js");
  const oldHome = process.env.DSH_HOME;
  const dir = mkdtempSync(join(tmpdir(), "pmui-a14-lock-"));

  try {
    process.env.DSH_HOME = "   \t  ";
    ok(dshHome() === join(homedir(), ".dsh"), "P2-06: 纯空白 DSH_HOME 回落 ~/.dsh", dshHome());
    process.env.DSH_HOME = "  " + dir + "  ";
    ok(dshHome() === dir, "P2-06: 前后含空白的 DSH_HOME 自动 trim", dshHome());

    // 测试损坏符号链接 / Windows 损坏 NTFS junction 锁立即回收（无需等 3s）
    const lockPath = join(dir, "dangling.lock");
    let createdLink = false;
    const missingTarget = join(dir, "gone-target");
    if (process.platform === "win32") {
      // Windows 无管理员权限下用 NTFS junction 稳定构造损坏链接，并测试不跟随创建 target
      mkdirSync(missingTarget);
      symlinkSync(missingTarget, lockPath, "junction");
      rmSync(missingTarget, { recursive: true, force: true });
      createdLink = true;
    } else {
      symlinkSync(missingTarget, lockPath);
      createdLink = true;
    }
    assert.equal(createdLink, true);
    assert.equal(lstatSync(lockPath).isSymbolicLink(), true);

    const t0 = Date.now();
    const lockRes = withLock(lockPath, () => "acquired");
    const elapsed = Date.now() - t0;
    ok(
      lockRes === "acquired" && elapsed < 1500 && !existsSync(lockPath) && !existsSync(missingTarget),
      "P2-06: withLock 立即回收悬空符号链接/损坏 junction 锁且不跟随创建目标",
      JSON.stringify({ lockRes, elapsed, lockExists: existsSync(lockPath), targetCreated: existsSync(missingTarget) }),
    );

    // 若系统允许创建普通文件悬空符号链接（Linux/macOS 或开启开发者模式的 Windows），额外覆盖测试
    const fileLinkPath = join(dir, "dangling-file.lock");
    let fileLinkMade = false;
    try {
      symlinkSync(join(dir, "never-existed"), fileLinkPath, "file");
      fileLinkMade = true;
    } catch { /* Windows 无开发者模式时预期 EPERM */ }
    if (fileLinkMade) {
      const t1 = Date.now();
      const res2 = withLock(fileLinkPath, () => "file-sym-ok");
      ok(
        res2 === "file-sym-ok" && Date.now() - t1 < 1500 && !existsSync(fileLinkPath),
        "P2-06: withLock 立即回收悬空文件符号链接锁",
      );
    }
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 5. P2-08 & P3-7: monitor-route abort 失效缓存 + PowerShell CIM 命令与 4MiB maxBuffer ──
{
  const { createMonitorHandler } = await import("../lib/monitor-route.js?api=2");
  const monSrc = readFileSync(join(libDir, "monitor-route.js"), "utf8");
  const prefIdx = monSrc.indexOf("$ProgressPreference='SilentlyContinue';");
  const cimIdx = monSrc.indexOf("Get-CimInstance Win32_Process");
  ok(
    prefIdx > 0 && cimIdx > prefIdx && monSrc.includes("maxBuffer: 4 * 1024 * 1024") && !monSrc.includes("maxBuffer: 1024 * 1024"),
    "P3-7: monitor-route 在 CIM 命令前前置 $ProgressPreference='SilentlyContinue'; 且 maxBuffer 提升至 4MiB",
  );

  const TASK_SYM = Symbol.for("dsh-flash-sh/active-tasks@1");
  const prevGlobal = globalThis[TASK_SYM];
  try {
    const sess = { id: "mon-a14", delegationDepth: 0 };
    const agents = new Map([["id:mon-a14", { session: sess }]]);
    let stopped = false;
    const task = {
      id: "t-abort",
      pid: 4242,
      visible: () => true,
      snapshot: () => ({ id: "t-abort", stopped }),
      async stop() { stopped = true; },
    };
    const wm = new WeakMap();
    wm.set(sess, new Map([["t-abort", task]]));
    globalThis[TASK_SYM] = wm;

    const ownerCtx = {
      get: (n) => (n === "connection" ? { admit: () => ({ peer: { principal: { kind: "owner" } } }) } : undefined),
    };
    const mkRes = () => {
      const res = new EventEmitter();
      res.status = 0;
      res.body = "";
      res.writeHead = (s) => { res.status = s; };
      res.end = (d) => { res.body = String(d ?? ""); res.writableEnded = true; };
      return res;
    };
    const doGet = async (handler) => {
      const req = { method: "GET", url: "/api/flash-presets/monitor?session=mon-a14&processes=t-abort", headers: { host: "127.0.0.1:3000", "x-plan-mode-client": "1" } };
      const res = mkRes();
      await handler(req, res, { principal: { kind: "owner" } });
      return { status: res.status, body: JSON.parse(res.body) };
    };
    const doAbort = async (handler) => {
      const req = new EventEmitter();
      req.method = "POST";
      req.url = "/api/flash-presets/monitor/abort?session=mon-a14";
      req.headers = { host: "127.0.0.1:3000", "content-type": "application/json", "x-plan-mode-client": "1" };
      const res = mkRes();
      const p = handler(req, res, { principal: { kind: "owner" } });
      req.emit("data", Buffer.from(JSON.stringify({ taskId: "t-abort" })));
      req.emit("end");
      await p;
      return { status: res.status, body: JSON.parse(res.body) };
    };

    // (5a) per-task custom sampler 缓存失效
    let sampleCalls = 0;
    const getSampler = createMonitorHandler(ownerCtx, agents, {
      abort: false,
      sampler: async () => {
        sampleCalls += 1;
        return stopped ? [{ pid: 4242, depth: 0, name: "post-stop" }] : [{ pid: 4242, depth: 0, name: "pre-stop" }];
      },
    });
    const abortHandler = createMonitorHandler(ownerCtx, agents, { abort: true });
    const sBefore = await doGet(getSampler);
    const sCached = await doGet(getSampler);
    ok(sampleCalls === 1 && sCached.body.tasks[0].processes[0].name === "pre-stop", "P2-08 准备: abort 前 3s 内命中 samples 缓存");
    const ab1 = await doAbort(abortHandler);
    ok(ab1.status === 202 && stopped === true, "P2-08 准备: abort 返回 202 并完成 task.stop()");
    const sAfter = await doGet(getSampler);
    ok(
      sampleCalls === 2 && sAfter.body.tasks[0].processes[0].name === "post-stop",
      "P2-08: abort 后立即失效 per-task samples 缓存，下次轮询获取最新进程树",
      JSON.stringify({ sampleCalls, proc: sAfter.body.tasks[0].processes }),
    );

    // (5b) globalSnapshots (_fetchRows) 缓存失效
    stopped = false;
    let fetchCalls = 0;
    const fetchRows = async () => {
      fetchCalls += 1;
      return stopped
        ? [{ ProcessId: 4242, ParentProcessId: 0, Born: 10, Name: "post-global", WorkingSetSize: 1048576, KernelModeTime: 0, UserModeTime: 0 }]
        : [
            { ProcessId: 4242, ParentProcessId: 0, Born: 10, Name: "pre-global", WorkingSetSize: 1048576, KernelModeTime: 0, UserModeTime: 0 },
            { ProcessId: 4243, ParentProcessId: 4242, Born: 11, Name: "child", WorkingSetSize: 1048576, KernelModeTime: 0, UserModeTime: 0 },
          ];
    };
    const getGlobal = createMonitorHandler(ownerCtx, agents, { abort: false, _fetchRows: fetchRows });
    const abortGlobal = createMonitorHandler(ownerCtx, agents, { abort: true, _fetchRows: fetchRows });
    const gBefore = await doGet(getGlobal);
    const gCached = await doGet(getGlobal);
    ok(fetchCalls === 1 && gCached.body.tasks[0].processes.length === 2, "P2-08 准备: abort 前命中 globalSnapshots 缓存");
    await doAbort(abortGlobal);
    const gAfter = await doGet(getGlobal);
    ok(
      fetchCalls === 2 && gAfter.body.tasks[0].processes.length === 1 && gAfter.body.tasks[0].processes[0].name === "post-global",
      "P2-08: abort 后立即失效 globalSnapshots 缓存，下次轮询拿到终止后进程状态",
      JSON.stringify({ fetchCalls, procs: gAfter.body.tasks[0].processes }),
    );
  } finally {
    if (prevGlobal === undefined) delete globalThis[TASK_SYM]; else globalThis[TASK_SYM] = prevGlobal;
  }
}

// ── 6. P2-10: plan-store 无 id 会话对象键不落盘为 "[object Object]" 且重载不驱逐 ──
{
  const { createPlanStore, sessionKey } = await import("../lib/plan-store.js?api=2");
  const { mergeSessionMap } = await import("../lib/fs-lock.js");
  const home = mkdtempSync(join(tmpdir(), "pmui-a14-store-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;

  try {
    const anon1 = { cwd: home };
    const anon2 = { id: "" };
    const anon3 = { id: { nested: 1 } };
    ok(sessionKey(anon1) === anon1 && sessionKey(anon2) === anon2 && sessionKey(anon3) === anon3,
      "P2-10: 无有效 id 的会话对象返回对象自身作为键");

    const store = createPlanStore();
    store.markOwned(anon1);
    store.rememberPlanned(anon1);
    const sessPath = join(home, "plan-mode-ui", "sessions.json");
    ok(
      store.bridgeOwned.has(anon1) && store.plannedSessions.has(anon1) && !existsSync(sessPath),
      "P2-10: 对象键仅记录于内存，不触发落盘写入 [object Object]",
    );

    // 写入字符串会话键触发 savePlanned() 落盘与磁盘重载合并
    store.markOwned("id:real-s1");
    store.rememberPlanned("id:real-s1");
    const disk = JSON.parse(readFileSync(sessPath, "utf8"));
    const allDiskKeys = [...Object.keys(disk.planned || {}), ...Object.keys(disk.bridged || {})];
    ok(
      !allDiskKeys.includes("[object Object]")
        && Boolean(disk.planned?.["id:real-s1"])
        && Boolean(disk.bridged?.["id:real-s1"]),
      "P2-10: sessions.json 仅持久化字符串键，绝不含 '[object Object]'",
      JSON.stringify(disk),
    );
    ok(
      store.bridgeOwned.has(anon1) && store.plannedSessions.has(anon1)
        && store.bridgeOwned.has("id:real-s1") && store.plannedSessions.has("id:real-s1"),
      "P2-10: savePlanned() 磁盘重载合并后不驱逐有效内存对象键",
    );

    store.unmarkOwned(anon1);
    store.forgetPlanned(anon1);
    ok(!store.bridgeOwned.has(anon1) && !store.plannedSessions.has(anon1), "P2-10: unmarkOwned / forgetPlanned 正常清理内存对象键");

    // 直接测试 mergeSessionMap：传入对象键也不输出 "[object Object]" 且在 memMap 保留
    const now = Date.now();
    const mem = new Map([[anon2, now]]);
    const out = mergeSessionMap(new Map([["id:d1", now]]), mem, [anon3, now], undefined, now, 60000, 10);
    ok(
      Object.keys(out).length === 1 && out["id:d1"] === now && !Object.hasOwn(out, "[object Object]")
        && mem.has(anon2) && mem.has(anon3) && mem.has("id:d1"),
      "P2-10: mergeSessionMap 过滤非字符串键落盘并在 memMap 中保留未过期对象键",
      JSON.stringify(Object.keys(out)),
    );
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 7. P3-6: host-auth sameOrigin 要求规范 Origin (parsed.origin === origin) ──
{
  const { sameOrigin } = await import("../lib/host-auth.js?api=2");
  const mkReq = (headers, encrypted = false) => ({ headers, socket: { encrypted } });
  const badOrigins = [
    "http://127.0.0.1:3000/",
    "http://127.0.0.1:3000?",
    "http://127.0.0.1:3000#",
    "http://@127.0.0.1:3000",
    " http://127.0.0.1:3000",
    "http://127.0.0.1:3000 ",
    "HTTP://127.0.0.1:3000",
  ];
  for (const origin of badOrigins) {
    ok(
      sameOrigin(mkReq({ host: "127.0.0.1:3000", origin }), "GET") === false,
      `P3-6: sameOrigin 拒绝非规范 Origin: ${JSON.stringify(origin)}`,
    );
  }
  ok(
    sameOrigin(mkReq({ host: "127.0.0.1:80", origin: "http://127.0.0.1:80" }), "GET") === false,
    "P3-6: sameOrigin 拒绝含默认端口 :80 的非规范 Origin",
  );
  ok(
    sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }), "GET") === true
      && sameOrigin(mkReq({ host: "LOCALHOST:80", origin: "http://localhost" }), "GET") === true
      && sameOrigin(mkReq({ host: "[::1]:443", origin: "https://[::1]" }, true), "GET") === true,
    "P3-6: sameOrigin 仍放行标准规范 Origin（含 Host 大小写与默认端口归一）",
  );
}

// ── 8. P3-8: preset-alias broken 判定对齐 + DSH_FLASH_PRESETS_ALIAS_EXTRA 多跳链式与环路检测 ──
{
  const { loadAliasMap, aliasCandidates, installPresetAliases } = await import("../lib/preset-alias.js?api=3");
  const dir = mkdtempSync(join(tmpdir(), "pmui-a14-alias-"));
  try {
    const extraFile = join(dir, "extra-aliases.json");
    writeFileSync(extraFile, JSON.stringify({
      aliases: {
        // 3 跳链式别名 -> 落入内置均衡轨别名 -> [v3.5-balance, v3.5]
        "team-legacy-1": { target: "team-legacy-2" },
        "team-legacy-2": { target: "flash-lean-ptc-v3-balance" },
        // 纯 2-cycle 与 3-cycle
        "cyc-a": { target: "cyc-b" },
        "cyc-b": { target: "cyc-a" },
        "tri-1": { target: "tri-2" },
        "tri-2": { target: "tri-3" },
        "tri-3": { target: "tri-1" },
        // 主路径成环但带非环 fallback
        "cyc-with-fb": { target: "cyc-a", fallback: "flash-lean-ptc-v3-5" },
      },
    }));

    const map = loadAliasMap(undefined, { extraFile });
    assert.ok(map !== null);
    assert.deepEqual(
      aliasCandidates(map, "team-legacy-1"),
      ["flash-lean-ptc-v3-5-balance", "flash-lean-ptc-v3-5"],
    );
    ok(true, "P3-8: DSH_FLASH_PRESETS_ALIAS_EXTRA 多跳链式别名按优先级展开至最终目标与回退");

    assert.deepEqual(aliasCandidates(map, "cyc-a"), []);
    assert.deepEqual(aliasCandidates(map, "tri-1"), []);
    assert.deepEqual(aliasCandidates(map, "cyc-with-fb"), ["flash-lean-ptc-v3-5"]);
    ok(true, "P3-8: 环路检测拦截 2-cycle/3-cycle 不死循环，并保留非环 fallback");

    // 运行期 resolve / mount / presetForSession / selfCheck 验证多跳与环路
    const notFound = (id) => Object.assign(new Error("Unknown agent preset: " + id), { code: "agent-preset/not-found" });
    const defs = new Map([["flash-lean-ptc-v3-5", {}], ["flash-lean-ptc-v3-5-balance", {}]]);
    const svc = {
      definitions: defs,
      resolve(id) {
        if (!defs.has(id)) throw notFound(id);
        return { id, ...defs.get(id) };
      },
      retain(id) { return this.resolve(id); },
      mount(_ctx, id) { return this.retain(id); },
      presetForSession(s) { return s.preset; },
    };
    const stChain = installPresetAliases({ effect: () => {} }, svc, map, { verbose: false });
    ok(
      svc.resolve("team-legacy-1").id === "flash-lean-ptc-v3-5-balance"
        && svc.mount({}, "team-legacy-1").id === "flash-lean-ptc-v3-5-balance"
        && svc.presetForSession({ preset: "team-legacy-1" }) === "flash-lean-ptc-v3-5-balance"
        && svc.resolve("cyc-with-fb").id === "flash-lean-ptc-v3-5",
      "P3-8: installPresetAliases 支持多跳链式 resolve/mount/presetForSession 与环路回退",
    );
    assert.throws(() => svc.resolve("cyc-a"), (e) => e.code === "agent-preset/not-found");
    ok(true, "P3-8: 纯环路别名 resolve 安全抛 not-found");
    await sleep(30);
    ok(stChain.selfCheck === "ok", "P3-8: 含多跳与环路 extra 映射时自检不死循环且报告 ok", stChain.selfCheck);

    // broken 判定对齐：仅非空字符串 broken 视为损坏，与 isBrokenResolve 完全一致
    const mkBrokenSvc = (brokenVal) => ({
      definitions: new Map([
        ["t-primary", { id: "t-primary", broken: brokenVal }],
        ["t-fallback", { id: "t-fallback" }],
      ]),
      resolve(id) {
        if (!this.definitions.has(id)) throw notFound(id);
        return { ...this.definitions.get(id) };
      },
      retain(id) { return this.resolve(id); },
    });
    const bMap = {
      canonical: "t-fallback",
      aliases: { "old-x": { target: "t-primary", fallback: "t-fallback", rulesDiffer: false } },
    };
    const bMapOnly = {
      canonical: "t-primary",
      aliases: { "old-x": { target: "t-primary", rulesDiffer: false } },
    };
    // 非空字符串 -> resolve 回退且单目标 selfCheck=broken
    const sStr = mkBrokenSvc("missing runtime");
    installPresetAliases({ effect: () => {} }, sStr, bMap, { verbose: false });
    ok(sStr.resolve("old-x").id === "t-fallback", "P3-8: 非空字符串 broken 触发 resolve 回退");
    const sStrOnly = mkBrokenSvc("missing runtime");
    const stStrOnly = installPresetAliases({ effect: () => {} }, sStrOnly, bMapOnly, { verbose: false });
    await sleep(25);
    ok(stStrOnly.selfCheck === "broken", "P3-8: 非空字符串 broken 令自检报 broken", stStrOnly.selfCheck);

    // 非字符串 / 空字符串（如 broken: "" 或 broken: true）在 isBrokenResolve 与 selfCheck 之间保持一致（不分裂）
    for (const val of ["", false, true]) {
      const sNonStr = mkBrokenSvc(val);
      const stNonStr = installPresetAliases({ effect: () => {} }, sNonStr, bMapOnly, { verbose: false });
      const resolved = sNonStr.resolve("old-x");
      await sleep(25);
      ok(
        resolved.id === "t-primary" && stNonStr.selfCheck === "ok",
        `P3-8: broken=${JSON.stringify(val)} 在 resolve 与 selfCheck 判定一致`,
        JSON.stringify({ id: resolved.id, selfCheck: stNonStr.selfCheck }),
      );
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failed > 0) {
  console.error(`audit14-server FAILED: ${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`audit14-server ALL PASS (${passed} assertions)`);
