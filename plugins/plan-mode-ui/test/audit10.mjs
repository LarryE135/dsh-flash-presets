// 第十轮全面审计（Module B: plan-mode-ui）回归测试：
// review-guard (成员访问/计算属性/单遍转义解码) / index (planningProduced 清理 / svc.set cancelled /
// 子代理隔离 / 重启后 todoSync 滞后基线 / /plan 失败回滚 / !pcOn TODO SYNC 守卫 / turnOpening & callId) /
// acceptance (非零 exitCode spill / 围栏闭合 info-string / todo trim) /
// insights (shadowedSeqs/shadowedRange 全量 + 单目标删除 / cua_run_code 多块文本) /
// client (全局 POST 不覆写 S.by / hydrateActiveFrom 重置 / useCallback ref / stale commitError / visWake / dispose 空原型)。
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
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
let failed = 0;
const ok = (cond, msg, detail = "") => {
  if (!cond) {
    failed += 1;
    console.error("FAIL " + msg + (detail ? " :: " + detail : ""));
  } else {
    console.log("PASS " + msg);
  }
};

// ── 1. review-guard (B-P0-1 & B-P0-2) ──
{
  const rg = await import("../lib/review-guard.js");
  const blocked = (code) => rg.reviewTimeoutReason({ name: "run_code", arguments: { code, timeoutMs: 30000 } }) !== undefined;

  // B-P0-1: 成员属性 stats.in / mod.default
  ok(blocked('const r = stats.in / total; await exit_plan_mode({ plan: "x" }); const q = a / b;'),
    "B-P0-1: stats.in / total 后的 exit_plan_mode 不被误判为正则而绕过");
  ok(!blocked('const r = stats.in / total; const msg = "see / exit_plan_mode";'),
    "B-P0-1: stats.in / total 后字符串内的 exit_plan_mode 不误报");
  ok(blocked('await mod.default["exit_plan_mode"]({ plan: "x" });'),
    "B-P0-1: mod.default['exit_plan_mode'] 成员访问后方括号属性保留");
  ok(blocked('await obj.#in["exit_plan_mode"]({ plan: "x" });'),
    "B-P0-1: obj.#in['exit_plan_mode'] 私有成员后方括号属性保留");

  // B-P0-2: 嵌套方括号/括号/三元/模板/计算属性与单遍转义解码
  ok(blocked('await tools[("exit_plan_mode")]({ plan: "x" });'), "B-P0-2: tools[('exit_plan_mode')] 被拦截");
  ok(blocked('const o = { ["exit_plan_mode"]: go };'), "B-P0-2: 对象计算属性 { ['exit_plan_mode']: go } 被拦截");
  ok(blocked('const o = { a: 1, ["exit_plan_mode"]: go };'), "B-P0-2: 对象后续计算属性 { a: 1, ['exit_plan_mode']: go } 被拦截");
  ok(blocked('await tools[cond ? "exit_plan_mode" : "x"]({ plan: "x" });'), "B-P0-2: 三元属性 tools[c ? 'exit_plan_mode' : 'x'] 被拦截");
  ok(blocked('await tools[`${"exit_plan_mode"}`]({ plan: "x" });'), "B-P0-2: 模板插值属性 tools[`${'exit_plan_mode'}`] 被拦截");
  ok(blocked('await tools[["exit_plan_mode"][0]]({ plan: "x" });'), "B-P0-2: 嵌套数组属性 tools[['exit_plan_mode'][0]] 被拦截");
  ok(blocked('await tools["exit\\\r_plan_mode"]({ plan: "x" });'), "B-P0-2: \\r 续行字符串键解码拦截");
  ok(blocked('await tools["exit\\\u2028_plan_mode"]({ plan: "x" });'), "B-P0-2: U+2028 续行字符串键解码拦截");
  ok(!blocked('await tools["\\\\u0065xit_plan_mode"]({ plan: "x" });'), "B-P0-2: 字面反斜杠 \\\\u0065 不误解码成 exit_plan_mode");
  ok(!blocked('const arr = ["exit_plan_mode"]; console.log(arr);'), "B-P0-2: 普通数组字面量 ['exit_plan_mode'] 不误报");
}

// ── 2. acceptance (B-P2-2) ──
{
  const acc = await import("../lib/acceptance.js");
  const ev = acc.createEvidence();
  const sess = { id: "acc-10" };
  ev.observe(
    { name: "fl_bash", callId: "c-fail-spill", agent: { session: sess } },
    { isError: false, value: { exitCode: 2, timedOut: false, error: "full stdout not saved (spill cap reached)" } },
  );
  ev.commit(sess, { type: "tool/result", seq: 11, data: { callId: "c-fail-spill" } });
  const fact = ev.forSession(sess)?.get(11);
  ok(fact?.status === "failed" && fact?.exitCode === 2,
    "B-P2-2: 非零退出码 + spill 告警归类为 failed(exitCode=2) 而非 blocked", JSON.stringify(fact));

  // 围栏闭合不得接受带 info-string 的开围栏，且 todo 前后空格须 trim
  const cl = acc.createChecklist();
  cl.result(
    { name: "exit_plan_mode", args: { plan: "````md\n```bash\n- `npm run bad`\n```\n````\n## 验收\n- `npm test`" } },
    { isError: false, content: [{ type: "text", text: "Plan approved — plan mode exited; carry out the plan starting with your next step." }] },
    { approved: true }, 12,
  );
  const vPlan = cl.view();
  ok(vPlan.rows.length === 1 && vPlan.rows[0].label === "`npm test`",
    "B-P2-2: 外层 4 反引号围栏内的 ```bash 不提前闭合围栏", JSON.stringify(vPlan));

  const clTodo = acc.createChecklist();
  clTodo.event("todo/write", { todos: [{ content: "  `npm test`  ", status: "in_progress" }] });
  const callObj = { name: "fl_bash", args: { command: "npm test" } };
  clTodo.start(callObj);
  clTodo.result(callObj, { isError: false, content: [] }, { status: "verified", exitCode: 0 }, 20);
  ok(clTodo.view().rows[0]?.status === "verified",
    "B-P2-2: trackCommands 对 todo.content 做 trim 以匹配命令证据", JSON.stringify(clTodo.view()));
}

// ── 3. insights (B-P2-1) ──
{
  const ins = await import("../lib/insights.js");
  const events = [
    { type: "turn/start", seq: 0, time: 100, data: {} },
    { type: "tool/call", seq: 1, time: 110, data: { callId: "r1", name: "read", arguments: { path: "a.js", offset: 1 } } },
    { type: "tool/result", seq: 2, time: 120, data: { callId: "r1", message: { content: [{ type: "text", text: "ok" }] }, isError: false } },
    { type: "tool/call", seq: 3, time: 130, data: { callId: "r2", name: "read", arguments: { path: "b.js", offset: 1 } } },
    { type: "tool/result", seq: 4, time: 140, data: { callId: "r2", message: { content: [{ type: "text", text: "ok" }] }, isError: false } },
    { type: "compaction/prune", seq: 5, time: 150, data: { shadowedSeqs: [2, 4] } },
    { type: "tool/call", seq: 6, time: 160, data: { callId: "r3", name: "read", arguments: { path: "a.js", offset: 1 } } },
    { type: "tool/result", seq: 7, time: 170, data: { callId: "r3", message: { content: [{ type: "text", text: "ok" }] }, isError: false } },
    { type: "tool/call", seq: 8, time: 180, data: { callId: "r4", name: "read", arguments: { path: "b.js", offset: 1 } } },
    { type: "tool/result", seq: 9, time: 190, data: { callId: "r4", message: { content: [{ type: "text", text: "ok" }] }, isError: false } },
    { type: "tool/call", seq: 10, time: 200, data: { callId: "c1", name: "cua_run_code", arguments: {} } },
    { type: "tool/result", seq: 11, time: 210, data: { callId: "c1", message: { isError: true, content: [{ type: "image", data: "x" }, { type: "text", text: "SyntaxError: Identifier 'win' has already been declared" }] } } },
  ];
  const fakeSess = {
    seq: events.length,
    inheritedEventCount: 0,
    async readEvents(s, e) { return events.slice(s, e); },
  };
  const rep = await ins.inspectSession(fakeSess);
  ok(rep.stats.prunes === 1 && rep.stats.rereads === 2,
    "B-P2-1: compaction/prune 遍历全部 shadowedSeqs 且逐个移除命中的重读目标", JSON.stringify(rep.stats));
  ok(rep.stats.redeclarations === 1,
    "B-P2-1: cua_run_code 含 image+text 多块结果仍正确识别 Identifier redeclaration", JSON.stringify(rep.stats));
}

// ── 4. index.js (B-P0-3, B-P1-1, B-P1-2, B-P1-3, B-P2-3, B-P2-4, B-P2-5) ──
{
  const home = mkdtempSync(join(tmpdir(), "pmui-a10-idx-"));
  const oldHome = process.env.DSH_HOME;
  const oldHeadless = process.env.DSH_PLAN_MODE_UI_HEADLESS;
  const oldPc = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  process.env.DSH_HOME = home;
  delete process.env.DSH_PLAN_MODE_UI_HEADLESS;
  process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "0";

  try {
    const mod = (await import("../lib/index.js?a10=" + Date.now())).default;
    const listeners = new Map();
    const routes = new Map();
    const sections = [];
    let svcSetResult = "committed";
    let svcActive = false;
    const todosBySession = new Map();

    const ctx = {
      webServer: {
        register(spec) { routes.set(spec.path, spec.handler); return () => routes.delete(spec.path); },
      },
      connection: {
        admit: () => ({ peer: { principal: { kind: "owner" } } }),
      },
      systemPrompt: {
        section(spec) { sections.push(spec); return () => {}; },
        getSectionOrder: () => 500,
      },
      tools: { guard: () => () => {} },
      sessionProjections: {
        getProjections(sess, keys) {
          const values = {};
          if (keys.includes("plan")) values.plan = { active: svcActive };
          if (keys.includes("todos")) values.todos = todosBySession.get(sess?.id) ?? null;
          return { values };
        },
      },
      planMode: {
        set(_agent, on) {
          if (svcSetResult === "cancelled") return "cancelled";
          svcActive = on;
          return svcSetResult;
        },
        get: () => ({ active: svcActive }),
      },
      get(name) { return ctx[name]; },
      on(ev, fn, opts) {
        const list = listeners.get(ev) ?? [];
        if (opts?.prepend) list.unshift(fn); else list.push(fn);
        listeners.set(ev, list);
        return () => {};
      },
      effect(fn) { return fn(); },
    };

    mod.apply(ctx, { todoSync: "remind", lagTurns: 2, promptCache: { enabled: false } });

    const emit = (ev, ...args) => {
      for (const fn of listeners.get(ev) ?? []) fn(...args);
    };
    const callRoute = async (path, method, body) => {
      const handler = routes.get(path.split("?")[0]);
      const req = {
        method,
        url: path,
        headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json", "x-plan-mode-client": "1" },
        on(e, cb) {
          if (e === "data" && body !== undefined) cb(Buffer.from(JSON.stringify(body)));
          if (e === "end") cb();
        },
      };
      let status = 200;
      let raw = "";
      const res = {
        writeHead(s) { status = s; },
        setHeader() {},
        end(d) { raw = String(d ?? ""); },
      };
      await handler(req, res, { principal: { kind: "owner" } });
      return { status, body: JSON.parse(raw || "{}") };
    };

    const sess = { id: "main-a10", cwd: home, header: { id: "main-a10", cwd: home } };
    const agent = { id: "ag-main", session: sess, steer() {} };
    emit("agent/created", { agent });

    // B-P1-2: 205 个子代理 agent/created 与 session/event 不得驱逐主会话或污染 turnTrack
    for (let i = 0; i < 205; i++) {
      const subSess = { id: "sub-" + i, cwd: home, header: { id: "sub-" + i, delegationDepth: 1, origin: "subagent" } };
      emit("agent/created", { agent: { id: "ag-sub-" + i, session: subSess } });
      emit("session/event", subSess, { type: "turn/start", data: { turn: 99 } });
    }
    // 验证主会话 agent 仍在（plan-off 不报 409 agent not attached）
    svcActive = true;
    svcSetResult = "cancelled";
    const rCancel = await callRoute("/api/plan-mode/state?session=main-a10", "POST", { action: "plan-off" });
    ok(rCancel.status === 409 && rCancel.body.ok === false && /cancelled/.test(rCancel.body.message),
      "B-P1-1 & B-P1-2: 子代理不驱逐主会话且 svc.set(false)==='cancelled' 返回 409 不抹除 native", JSON.stringify(rCancel));

    // B-P0-3: tier=off 时 plan/mode active=false 后切 assess，首轮用户开场消息绝不能因陈旧 planningProduced 触发 assess 自动批准
    svcSetResult = "committed";
    svcActive = true;
    await callRoute("/api/plan-mode/state?session=main-a10", "POST", { tier: "off", autoApprove: true });
    // 模拟计划模式期间产生过助手文本，随后 plan/mode active=false
    emit("session/event", sess, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "draft plan" }] } } });
    emit("session/event", sess, { type: "plan/mode", data: { active: false } });
    // 切到 assess + autoApprove=true，进入新一轮计划模式，发首轮用户开场消息
    await callRoute("/api/plan-mode/state?session=main-a10", "POST", { tier: "assess", autoApprove: true });
    svcActive = true;
    emit("session/event", sess, { type: "plan/mode", data: { active: true } });
    emit("session/event", sess, { type: "turn/start", data: { turn: 1 } });
    emit("session/event", sess, { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "build feature X" }] } });
    // 首轮跳过提问直接提交 plan-review：assess 必须拦截（透传 next），不得自动批准
    let hitNext = false;
    const reqPlanReview = {
      agent,
      questions: [{ id: "plan-review", options: [{ id: "approve", label: "Approve" }, { id: "reject", label: "Reject" }], intent: { kind: "plan-review", approve: "approve", reject: "reject" } }],
    };
    const uqHandler = listeners.get("user-questions/request")?.[0];
    const uqRes = uqHandler(reqPlanReview, () => { hitNext = true; return "manual"; });
    const afterAssessGate = await callRoute("/api/plan-mode/state?session=main-a10", "GET");
    ok(hitNext === true && uqRes === "manual" && afterAssessGate.body.debug?.auto?.gatedAssess >= 1,
      "B-P0-3: 切 tier=assess 后陈旧 planningProduced 已清空，首轮跳过提问经 canAutoApprovePlan 拦截且绝不绕过条件自动批准",
      JSON.stringify({ hitNext, uqRes, auto: afterAssessGate.body.debug?.auto }));

    // B-P1-3: 重启后首次观测到投影 todos 时写入基线，经过 lagTurns 回合后正确检测滞后
    todosBySession.set("main-a10", [{ content: "task 1", status: "in_progress" }]);
    svcActive = false;
    emit("session/event", sess, { type: "plan/mode", data: { active: false } });
    emit("session/event", sess, { type: "turn/start", data: { turn: 10 } });
    emit("session/event", sess, { type: "turn/end", data: { turn: 10 } });
    const p10 = await callRoute("/api/plan-mode/progress?session=main-a10", "GET");
    emit("session/event", sess, { type: "turn/start", data: { turn: 12 } });
    emit("session/event", sess, { type: "turn/end", data: { turn: 12 } });
    const p12 = await callRoute("/api/plan-mode/progress?session=main-a10", "GET");
    ok(p10.body.lagTurns === 0 && p12.body.lagTurns === 2 && p12.body.health === "lagging",
      "B-P1-3: 重启恢复会话的投影 todos 写入合成基线后，2 回合未更新准确进入 lagging",
      JSON.stringify({ t10: p10.body.lagTurns, t12: p12.body.lagTurns, h12: p12.body.health }));

    // B-P2-4: promptCache=false 回退路径下，计划模式进行中不注入 TODO SYNC (auto) 滞后提醒
    svcActive = true;
    emit("session/event", sess, { type: "plan/mode", data: { active: true } });
    const protoTextInPlan = sections[0].text({ agent });
    ok(!/TODO SYNC \(auto\)/i.test(protoTextInPlan),
      "B-P2-4: !pcOn 回退路径在计划模式激活期间不注入 TODO SYNC (auto)", protoTextInPlan.slice(0, 120));
    svcActive = false;
    emit("session/event", sess, { type: "plan/mode", data: { active: false } });
    const protoTextExec = sections[0].text({ agent });
    ok(/TODO SYNC \(auto\)/i.test(protoTextExec), "B-P2-4: 退出计划模式后 !pcOn 正常投递 TODO SYNC (auto) 滞后提醒");
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    if (oldHeadless === undefined) delete process.env.DSH_PLAN_MODE_UI_HEADLESS; else process.env.DSH_PLAN_MODE_UI_HEADLESS = oldHeadless;
    if (oldPc === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = oldPc;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 5. client.js (B-P1-4, B-P1-5, B-P1-6, B-P2-6, B-P3-1, B-P3-2) ──
{
  const src = readFileSync(join(here, "../lib/client.js"), "utf8");
  const fetchQueue = [];
  const docListeners = new Map();
  let hiddenFlag = false;
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 800,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false }),
    __ModuleLoader__: {
      load(spec) {
        this._mod = spec.factory((id) => {
          if (id === "react") {
            return {
              useState: (init) => [typeof init === "function" ? init() : init, () => {}],
              useRef: (v) => ({ current: v }),
              useEffect: () => {},
              useCallback: (fn) => fn,
              createElement: () => null,
              Fragment: Symbol("Fragment"),
            };
          }
          throw new Error("unexpected require: " + id);
        });
      },
    },
  };
  const fakeDocument = {
    get hidden() { return hiddenFlag; },
    activeElement: null,
    head: { appendChild() {} },
    body: { appendChild() {} },
    getElementById: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, remove() {} }),
    addEventListener(ev, fn) { docListeners.set(ev, (docListeners.get(ev) ?? []).concat(fn)); },
    removeEventListener(ev, fn) { docListeners.set(ev, (docListeners.get(ev) ?? []).filter((f) => f !== fn)); },
  };
  const sandbox = {
    window: fakeWindow,
    document: fakeDocument,
    console,
    fetch(url, opts) {
      return new Promise((resolve, reject) => { fetchQueue.push({ url, opts, resolve, reject }); });
    },
    setTimeout,
    clearTimeout,
    Date,
    Object,
    Array,
    Set,
    Map,
    Promise,
    Error,
    Number,
    String,
    Boolean,
    Math,
    JSON,
    encodeURIComponent,
    isFinite,
  };
  vm.runInNewContext(src, sandbox);
  const client = fakeWindow.__ModuleLoader__._mod;
  const S = client.__debug;

  // B-P1-4: 全局 POST 在 activeNow === ""（设置页无对话 DOM）时不得覆写已单独配置的 S.by[sid]
  S.sid = "sess-custom";
  S.tier = "assess";
  S.source = "session";
  S.by["sess-custom"] = { tier: "assess", scope: "always", max: true, autoApprove: false, source: "session", phase: "idle", native: false, indicator: null, fire: "", fires: 0, firesReady: true };
  client.__commit({ tier: "light" }, "global");
  const postGlobal = fetchQueue.shift();
  postGlobal.resolve({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }),
  });
  await new Promise((r) => setTimeout(r, 20));
  ok(S.gTier === "light" && S.by["sess-custom"].tier === "assess" && S.by["sess-custom"].source === "session",
    "B-P1-4: 无活动对话 DOM 时全局 POST 响应只更新全局默认，绝不覆写已有会话覆盖", JSON.stringify({ gTier: S.gTier, custom: S.by["sess-custom"] }));

  const globalGet = fetchQueue.shift();
  globalGet.resolve({ ok: true, json: async () => ({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false }) });
  await new Promise((r) => setTimeout(r, 15));
  ok(S.by["sess-custom"].source === "session" && S.by["sess-custom"].tier === "assess",
    "设置页无活动对话时全局 GET 不得覆盖上一会话");

  // B-P2-6: 同字段请求按提交顺序发出，早先失败不覆盖之后的成功。
  fetchQueue.length = 0;
  client.__commit({ max: true }, "global");
  const oldReq = fetchQueue.shift();
  client.__commit({ max: false }, "global");
  ok(fetchQueue.length === 0, "B-P2-6: 全局 Max 的第二次写入等待第一次结束");
  oldReq.resolve({ ok: false, status: 500 });
  await new Promise((r) => setTimeout(r, 15));
  const newReq = fetchQueue.shift();
  newReq.resolve({
    ok: true, status: 200,
    json: async () => ({ ok: true, settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } } }),
  });
  await new Promise((r) => setTimeout(r, 15));
  ok(!S.commitError && !S.globalCommitError && !S.gMax, "B-P2-6: 新的全局 Max 提交成功，旧的失败不覆写状态");

  // B-P1-6 & B-P3-3 & B-P3-4 源码契约检查
  ok(/var setBtnElRef = React\.useRef\(null\)/.test(src) && /var setRootElRef = React\.useRef\(null\)/.test(src),
    "B-P1-6: Entry ref 回调已用 useRef 缓存稳定引用（兼容精简 React 夹具）");
  ok(/if \(nextOpen && e\.detail === 0\) S\.focusPanel = true/.test(src),
    "B-P3-3: 仅键盘打开面板时置位 S.focusPanel");
  ok(/e\.stopPropagation\(\)/.test(src.slice(src.indexOf('e.key === "Escape"'), src.indexOf('e.key === "Escape"') + 120)),
    "B-P3-3: Escape 关面板时调用 stopPropagation");

  // Module 4 审计契约（P1-7 / P2-15 / P3-14 / P3-15）
  ok(/document\.addEventListener\("keydown", onKey, true\)/.test(src)
    && /document\.removeEventListener\("keydown", onKey, true\)/.test(src),
    "P3-15: Panel keydown 监听绑定与移除均在捕获阶段");
  ok(!/background:\s*isDark\(\)/.test(src)
    && /\.pmo-tasks select option\{background:var\(--dsw-alias-bg-layer-2,[^}]*#ffffff[^}]*\);color:var\(--dsw-alias-label-primary,#111827\)\}/.test(src)
    && src.includes("color-scheme:light dark"),
    "P3-14: .pmo-panel 主题色已迁移至 CSS 变量且显式声明 select option 亮暗对比色");
  ok(/function mountedSessionIds\(\)\s*\{\s*var out = \[\];\s*var seen = Object\.create\(null\);/.test(src),
    "P3-15: mountedSessionIds 使用 Object.create(null) 避免原型键冲突");
  ok(client.__sanitizeMonitorText("\x1b[31mhi\x1b[0m\x1b]0;t\x07\x00\u202E!\u202C") === "hi!",
    "P3-14: sanitizeMonitorText 清洗 ANSI CSI/OSC、C0 与 Bidi 控制字符");
  ok(JSON.stringify(client.__resolveSettingsTabs({ planMode: false, context: true, runtime: true }).map((t) => t.id)) === '["context","runtime"]',
    "P2-15: capabilities.planMode===false 时过滤掉 plan 分区");

  // P1-7: 无 AbortController 沙箱下 apply(ctx.effect) 绑定 dispose 且正常清理
  let effectCleanup = null;
  client.apply({
    slots: { inject: (_n, fn) => fn(), register: () => () => {} },
    effect: (fn) => { effectCleanup = fn(); },
  });
  ok(typeof effectCleanup === "function", "P1-7: apply(ctx) 注册 ctx.effect 清理函数");
  effectCleanup();

  // B-P3-2: dispose() 后重置为无原型对象且清理 visibilitychange 监听
  ok(Object.getPrototypeOf(S.pendingBy) === null, "B-P3-2: dispose() 将 S.pendingBy 重置为 Object.create(null)");
  ok((docListeners.get("visibilitychange") ?? []).length === 0, "B-P3-1: dispose() 清理 visibilitychange 监听");
}

if (failed > 0) {
  console.error("audit10 FAILED: " + failed);
  process.exit(1);
}
console.log("audit10 ALL PASS");
