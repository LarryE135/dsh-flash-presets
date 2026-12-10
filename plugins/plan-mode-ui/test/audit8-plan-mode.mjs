// Audit 8 回归测试：review-guard / fs-lock / host-auth / plan-paths / index / client 全面验证
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { EventEmitter } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;
function ok(name, cond, extra) {
  if (cond) { console.log("  ✓ " + name); passed += 1; }
  else { console.error("  ✗ " + name + (extra === undefined ? "" : " -> " + String(extra).slice(0, 240))); failed += 1; }
}

// 1. review-guard.js 词法/绕过与误报修复
{
  const rg = await import(pathToFileURL(join(here, "..", "lib", "review-guard.js")).href);
  const rc = (code) => ({ name: "run_code", arguments: { code } });

  ok("review-guard: `${\"}\"}` 模板插值字符串花括号不截断扫描，捕获 exit_plan_mode",
    typeof rg.reviewTimeoutReason(rc('const s = `${"}"}`; await exit_plan_mode({ plan: "x" });')) === "string");
  ok("review-guard: `${/* } */}` 模板插值块注释不截断扫描，捕获 exit_plan_mode",
    typeof rg.reviewTimeoutReason(rc('const s = `${/* } */ 1}`; await exit_plan_mode({ plan: "x" });')) === "string");
  ok("review-guard: 模板插值内部纯字符串 `${\"exit_plan_mode\"}` 不误报",
    rg.reviewTimeoutReason(rc('const s = `${"exit_plan_mode"}`;')) === undefined);
  ok("review-guard: x++ / 2 后置自增不误开正则字面量，捕获后续 exit_plan_mode",
    typeof rg.reviewTimeoutReason(rc('let x = 1; const y = x++ / 2; const s = "/"; await exit_plan_mode({ plan: "x" });')) === "string");
  ok("review-guard: if (cond) /`/ 控制头后正则正确识别，不吃掉 exit_plan_mode",
    typeof rg.reviewTimeoutReason(rc('if (cond) /`/; await exit_plan_mode({ plan: "x" });')) === "string");
  ok("review-guard: 跨换行属性访问 tools[\\n \"exit_plan_mode\"\\n]() 仍被拦",
    typeof rg.reviewTimeoutReason(rc('await tools[\n  "exit_plan_mode"\n]({ plan: "x" });')) === "string");
  ok("review-guard: 数组字面量 const arr = [\"exit_plan_mode\"] 不误报",
    rg.reviewTimeoutReason(rc('const arr = ["exit_plan_mode", "ask_user_question"];')) === undefined);
  ok("review-guard: Unicode 标识符转义 tools.\\u0065xit_plan_mode() 被拦",
    typeof rg.reviewTimeoutReason(rc('await tools.\\u0065xit_plan_mode({ plan: "x" });')) === "string");
  ok("review-guard: 方括号十六进制/Unicode 字符串键 tools[\"\\x65xit_plan_mode\"]() 被拦",
    typeof rg.reviewTimeoutReason(rc('await tools["\\x65xit_plan_mode"]({ plan: "x" });')) === "string");
  ok("review-guard: CRLF 字符串行续写 \"a\\\\\\r\\nb\" 正常收尾，捕获 exit_plan_mode",
    typeof rg.reviewTimeoutReason(rc('const s = "a\\\r\nb"; await exit_plan_mode({ plan: "x" });')) === "string");
}

// 2. fs-lock.js 任意路径锁、陈旧锁回收与 mergeSessionMap 权威合并不复活跨进程删除
{
  const fl = await import(pathToFileURL(join(here, "..", "lib", "fs-lock.js")).href);
  const root = mkdtempSync(join(tmpdir(), "pmui-a8-lock-"));
  try {
    const customLock = join(root, "nested", "sub", "custom.lock");
    const ret = fl.withLock(customLock, () => {
      ok("withLock 持锁期间创建了锁文件（位于自定义父目录）", existsSync(customLock));
      return 42;
    });
    ok("withLock 返回临界区结果并释放锁文件", ret === 42 && !existsSync(customLock));

    // 陈旧锁回收（mtime 超过 3s）
    writeFileSync(customLock, "999999:stale");
    const old = new Date(Date.now() - 10000);
    utimesSync(customLock, old, old);
    const recovered = fl.withLock(customLock, () => "ok");
    ok("withLock 原子回收陈旧锁并成功进入临界区", recovered === "ok" && !existsSync(customLock));

    // mergeSessionMap：disk 已删 k1，stale mem 仍有 k1 → 写入 k2 时不复活 k1
    const now = Date.now();
    const disk = new Map([["k2", now - 100], ["k3", now - 50]]);
    const mem = new Map([["k1", now - 10], ["k2", now - 100]]);
    const out = fl.mergeSessionMap(disk, mem, ["k4", now], undefined, now, 60000, 10);
    ok("mergeSessionMap 不复活跨进程已删除的 k1", out.k1 === undefined && out.k2 !== undefined && out.k4 === now, JSON.stringify(out));

    // LRU 队尾更新：更新队头键 k2，容量上限 2 时不淘汰刚更新的 k2
    const disk2 = new Map([["k2", now - 200], ["k3", now - 100]]);
    const mem2 = new Map();
    const out2 = fl.mergeSessionMap(disk2, mem2, ["k2", now], undefined, now, 60000, 2);
    const out3 = fl.mergeSessionMap(new Map(Object.entries(out2)), mem2, ["k4", now + 1], undefined, now + 1, 60000, 2);
    ok("mergeSessionMap 更新热键移至队尾，扩容淘汰时不误删刚更新的键",
      out3.k2 === now && out3.k4 === now + 1 && out3.k3 === undefined, JSON.stringify(out3));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 3. host-auth.js readBody aborted/error/close & sameOrigin HTTPS + IPv6
{
  const ha = await import(pathToFileURL(join(here, "..", "lib", "host-auth.js")).href);
  const reqAbort = new EventEmitter();
  const pAbort = ha.readBody(reqAbort);
  reqAbort.emit("data", Buffer.from('{"a":'));
  reqAbort.emit("aborted");
  const rAbort = await pAbort;
  ok("readBody 遇 aborted 返回 ok=false, aborted=true", rAbort.ok === false && rAbort.aborted === true, JSON.stringify(rAbort));

  const reqErr = new EventEmitter();
  const pErr = ha.readBody(reqErr);
  reqErr.emit("error", new Error("ECONNRESET"));
  const rErr = await pErr;
  ok("readBody 遇 error 返回 ok=false, aborted=true", rErr.ok === false && rErr.aborted === true, JSON.stringify(rErr));

  const reqClose = new EventEmitter();
  reqClose.complete = false;
  const pClose = ha.readBody(reqClose);
  reqClose.emit("close");
  const rClose = await pClose;
  ok("readBody 遇未完成 close 返回 ok=false, aborted=true", rClose.ok === false && rClose.aborted === true, JSON.stringify(rClose));

  ok("sameOrigin 在加密连接上拒绝降级 http Origin",
    ha.sameOrigin({ headers: { host: "127.0.0.1:443", origin: "http://127.0.0.1:443" }, socket: { encrypted: true } }, "GET") === false);
  ok("sameOrigin 在加密连接上放行同源 https Origin（含默认 :443 归一）",
    ha.sameOrigin({ headers: { host: "127.0.0.1:443", origin: "https://127.0.0.1" }, socket: { encrypted: true } }, "GET") === true);
  ok("sameOrigin 规范化 IPv6 Host 与 Origin（[0:0:0:0:0:0:0:1]:80 vs [::1]）",
    ha.sameOrigin({ headers: { host: "[0:0:0:0:0:0:0:1]:80", origin: "http://[::1]" } }, "GET") === true);
}

// 4. plan-paths.js 路径穿越拒绝与 apply_patch 大小写/rename/binary 阻断
{
  const pp = await import(pathToFileURL(join(here, "..", "lib", "plan-paths.js")).href);
  const insp = pp.createSessionInspector();
  ok("sessionHeader 拒绝 ../escape 与含斜杠/空字节的非法 id",
    insp.sessionHeader({ id: "../escape" }) === null
    && insp.sessionHeader({ id: "a/b" }) === null
    && insp.sessionHeader({ id: "a\0b" }) === null);
  ok("extractWriteTargets 大小写不敏感拦截 delete file",
    pp.extractWriteTargets("apply_patch", { patch: "*** delete file: .plan-mode/plan.md\n" }) === null);
  ok("extractWriteTargets 拒绝 git rename / GIT binary patch",
    pp.extractWriteTargets("apply_patch", { patch: "diff --git a/.plan-mode/a b/src/x.js\nrename from .plan-mode/a\nrename to src/x.js\n" }) === null
    && pp.extractWriteTargets("apply_patch", { patch: "GIT binary patch\nliteral 4\n" }) === null);
}

// 5. index.js 运行时状态机、JSON 校验、headless 自动批准、pre-step 与 queued assess 缓存稳态
{
  const root = mkdtempSync(join(tmpdir(), "pmui-a8-host-"));
  const home = join(root, "home");
  const cwd = join(root, "cwd");
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
    version: 1,
    default: { tier: "assess", scope: "auto", max: true, autoApprove: true },
    sessions: {},
  }));
  const prevHome = process.env.DSH_HOME;
  const prevHeadless = process.env.DSH_PLAN_MODE_UI_HEADLESS;
  const prevPc = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  process.env.DSH_HOME = home;
  delete process.env.DSH_PLAN_MODE_UI_HEADLESS;
  delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  try {
    const mod = await import(pathToFileURL(join(here, "..", "lib", "index.js")).href + "?a8=" + Date.now());
    const handlers = new Map();
    const routes = new Map();
    let sectionSpec = null;
    let planActive = false;
    const svc = {
      set(_a, v) {
        if (v) return "queued"; // 模拟回合内排队进入（nativeGoverning 仍为 false）
        planActive = false;
        return "committed";
      },
      loggedActive() { return planActive; },
    };
    const connection = { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined };
    const ctx = {
      get: (n) => (n === "planMode" ? svc : n === "connection" ? connection : undefined),
      on: (n, fn) => { handlers.set(n, fn); return () => {}; },
      effect: (fn) => { try { return fn(); } catch { return undefined; } },
      webServer: { register: (spec) => { routes.set(spec.path, spec.handler); return () => {}; } },
      systemPrompt: { section: (spec) => { sectionSpec = spec; return () => {}; }, getSectionOrder: () => 10200 },
      logger: { warn() {}, info() {} },
    };
    mod.default.apply(ctx);
    const session = { id: "s-a8", cwd, delegationDepth: 0 };
    const agent = { session, steer() {} };
    handlers.get("agent/created")({ agent });
    const fire = (n, ...a) => handlers.get(n)?.(...a);
    const call = (method, path, body) => new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = path;
      req.headers = { host: "127.0.0.1:3081", "x-plan-mode-client": "1", ...(method === "POST" ? { "content-type": "application/json" } : {}) };
      let status = 200;
      const res = {
        writeHead(s) { status = s; },
        end(txt) { resolve({ status, body: txt ? JSON.parse(txt) : null }); },
      };
      routes.get(path.split("?")[0])(req, res);
      if (body !== undefined) req.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
      req.emit("end");
    });

    // 非法 JSON 返回 400（不再静默 200）
    const badJson = await call("POST", "/api/plan-mode/state?session=s-a8", "{not-json");
    ok("handleState 拒绝非法 JSON 返回 400", badJson.status === 400, JSON.stringify(badJson));

    // queued assess 规划态仍保持恒定 ASSESS_PROTOCOL（不跌落 PHASE 1 打碎缓存）
    const idleText = sectionSpec.text({ agent });
    fire("session/event", session, { type: "turn/start", turn: 1 });
    fire("session/event", session, { type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "帮我研判方案" }], turn: 1 });
    const queuedText = sectionSpec.text({ agent });
    ok("queued assess 规划态（nativeGoverning=false, bridged=true）保持恒定 ASSESS_PROTOCOL 逐字节一致",
      queuedText === idleText && !queuedText.includes("PHASE 1"),
      `same=${queuedText === idleText}`);

    // 空内容（纯工具调用）assistant/message 不标为已产出；无 turn 的 plan/mode(active=false) 不误标 executing/planned
    fire("session/event", session, { type: "assistant/message", turn: 1, message: { content: [] } });
    fire("session/event", session, { type: "plan/mode", data: { active: false } });
    const stEmpty = await call("GET", "/api/plan-mode/state?session=s-a8");
    ok("纯工具调用消息 + 无 turn 的 plan/mode 关闭不误标 executing/planned",
      stEmpty.body.phase !== "executing" && stEmpty.body.indicator !== "executing" && stEmpty.body.indicator !== "planned",
      JSON.stringify({ phase: stEmpty.body.phase, indicator: stEmpty.body.indicator }));

    // pre-step 在规划态不追加 TODO SYNC 提醒
    await call("POST", "/api/plan-mode/progress", { session: "s-a8", action: "nudge" });
    planActive = true;
    const preStep = handlers.get("agent/pre-step");
    const decPlan = await preStep({ agent, step: 2, messages: [{ role: "user" }] }, async () => ({ kind: "enter", messages: [{ role: "user" }] }));
    ok("agent/pre-step 在活跃计划模式下跳过 TODO SYNC 提醒", decPlan.messages.length === 1, decPlan.messages.length);
    planActive = false;

    // HEADLESS=off 时关闭自动批准（走 next()）
    process.env.DSH_PLAN_MODE_UI_HEADLESS = "off";
    let nextCalled = 0;
    const uq = handlers.get("user-questions/request");
    uq({ agent, questions: [{ id: "plan-review", intent: { kind: "plan-review", approve: "approve" } }] }, () => { nextCalled += 1; return "manual"; });
    ok("DSH_PLAN_MODE_UI_HEADLESS=off 时禁用自动批准（交由 next() 处理）", nextCalled === 1);
    delete process.env.DSH_PLAN_MODE_UI_HEADLESS;

    // 纯拉丁短确认语（23 字符）在 scope=auto 第 2 回合不误触发重规划
    fire("session/event", session, { type: "turn/end", turn: 1 });
    let setsBefore = 0;
    const origSet = svc.set;
    svc.set = (a, v) => { if (v) setsBefore += 1; return origSet(a, v); };
    fire("session/event", session, { type: "turn/start", turn: 2 });
    fire("session/event", session, { type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "ok sounds good, thanks!" }], turn: 2 });
    ok("scope=auto 纯英文 23 字符确认短句不误触发重规划", setsBefore === 0, setsBefore);
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
    if (prevHeadless === undefined) delete process.env.DSH_PLAN_MODE_UI_HEADLESS; else process.env.DSH_PLAN_MODE_UI_HEADLESS = prevHeadless;
    if (prevPc === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = prevPc;
    rmSync(root, { recursive: true, force: true });
  }
}

// 6. client.js 过期 GET 丢弃、POST 失败立即回滚、dispose 清理样式与 transform:scale 缩放
{
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  try {
    let mod = null;
    const removedStyles = [];
    const fakeStyle = {
      id: "pmo-style-v53",
      parentNode: { removeChild(el) { removedStyles.push(el.id); } },
    };
    const fakeEl = {
      isConnected: true,
      closest: () => ({ getAttribute: () => "sess-1" }),
    };
    globalThis.document = {
      activeElement: fakeEl,
      hidden: false,
      querySelectorAll: (sel) => (sel.includes("pmo-style") ? [fakeStyle] : []),
      getElementById: () => null,
      body: { getAttribute: () => null },
    };
    let resolveSlowGet = null;
    let fetchMode = "slow-get";
    globalThis.fetch = (url, init) => {
      if (init && init.method === "POST") {
        return Promise.resolve({ ok: false, status: 500 });
      }
      if (fetchMode === "slow-get") {
        fetchMode = "fast-get";
        return new Promise((r) => {
          resolveSlowGet = () => r({ ok: true, json: () => Promise.resolve({ ok: true, tier: "off", scope: "auto", max: false, autoApprove: false, settings: { source: "default", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) });
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, tier: "light", scope: "auto", max: false, autoApprove: false, settings: { source: "session", default: { tier: "off", scope: "auto", max: false, autoApprove: false } } }) });
    };
    globalThis.window = {
      __ModuleLoader__: { load: (m) => { mod = m; } },
      setTimeout, clearTimeout,
      getComputedStyle: (el) => el.__cs || {},
    };
    await import(pathToFileURL(join(here, "..", "lib", "client.js")).href + "?a8=" + Date.now());
    const exp = mod.factory(() => ({}));

    // 乱序 GET：先发的慢 GET（tier=off）晚于后发的快 GET（tier=light）返回，不能覆写新状态
    const pSlow = exp.__pull("sess-1");
    await exp.__pull("sess-1");
    ok("client.js 快 GET 先落盘为 tier=light", exp.__debug.tier === "light", exp.__debug.tier);
    resolveSlowGet();
    await pSlow;
    ok("client.js 乱序到达的旧 GET 被单调序号丢弃，不覆写 tier=light", exp.__debug.tier === "light", exp.__debug.tier);

    // POST 失败立即回滚乐观状态并触发通知（含 commitError）
    let notified = 0;
    exp.__debug.listeners.add(() => { notified += 1; });
    fetchMode = "noop-get";
    globalThis.fetch = (_url, init) => (init && init.method === "POST"
      ? Promise.resolve({ ok: false, status: 500 })
      : new Promise(() => {})); // 挂起后续 pull，证明回滚不依赖 pull
    exp.__commit({ tier: "assess" }, "session");
    ok("client.js commit 先乐观设为 assess", exp.__debug.tier === "assess");
    await new Promise((r) => setTimeout(r, 20));
    ok("client.js POST 500 后即时回滚回 light 并写入 commitError 且通知 UI",
      exp.__debug.tier === "light" && exp.__debug.commitError === "HTTP 500" && notified >= 2,
      JSON.stringify({ tier: exp.__debug.tier, err: exp.__debug.commitError, notified }));

    // readPanelFrame 识别祖先 transform: matrix(0.8, 0, 0, 0.8, 0, 0) 缩放
    const ancestor = {
      __cs: { transform: "matrix(0.8, 0, 0, 0.8, 0, 0)" },
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }),
      parentElement: null,
    };
    const fakePanel = { __cs: {}, parentElement: ancestor };
    const frame = exp.__readPanelFrame(fakePanel);
    ok("client.js readPanelFrame 识别祖先 transform 缩放 0.8 与原点 (100, 50)",
      Math.abs(frame.zoom - 0.8) < 1e-6 && frame.originX === 100 && frame.originY === 50,
      JSON.stringify(frame));

    // dispose 移除注入的 style 标签、递增 closeToken、清零 inFlight
    const tokBefore = exp.__debug.closeToken;
    exp.dispose();
    ok("client.js dispose 移除 pmo-style 标签并递增 closeToken、清零 inFlight",
      removedStyles.includes("pmo-style-v53") && exp.__debug.closeToken === tokBefore + 1 && exp.__debug.inFlight === 0,
      JSON.stringify({ removedStyles, tokBefore, after: exp.__debug.closeToken, inFlight: exp.__debug.inFlight }));
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
}

console.log(`audit8-plan-mode: passed ${passed}, failed ${failed}`);
if (failed > 0) process.exit(1);
