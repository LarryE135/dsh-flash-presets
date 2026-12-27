// Issue #945 宿主身份鉴权回归测试：
// 覆盖 /api/plan-mode/state、/api/plan-mode/progress、/api/flash-presets/core 与 client.js，
// 断言未认证 401、不可信来源 403、非 owner peer 403、缺少/损坏/抛错认证服务 fail-closed（503/401）、
// DSH 0.2.1-rc.5/0.2.2-rc.5（admit + owner）及 0.2.3+（auth:"required" + peer）兼容，以及补充 CSRF/来源检查。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { EventEmitter } from "node:events";
import http from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");

let failed = 0;
let passed = 0;
function ok(label, cond, extra) {
  if (cond) {
    passed += 1;
    console.log("  ✓ " + label);
  } else {
    failed += 1;
    console.error("  ✗ " + label + (extra === undefined ? "" : " -> " + String(extra).slice(0, 240)));
  }
}

const OWNER_PEER = { principal: { kind: "owner" } };
const GUEST_PEER = { principal: { kind: "guest" } };

let seq = 0;
async function bootPlanMode(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), "pmui-auth-"));
  const home = join(root, "home");
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  const stateFile = join(home, "plan-mode-ui", "state.json");
  writeFileSync(stateFile, JSON.stringify({
    version: 1,
    default: { tier: "full", scope: "always", max: false, autoApprove: false },
    sessions: {},
  }));
  process.env.DSH_HOME = home;
  const mod = await import(pathToFileURL(join(here, "..", "lib", "index.js")).href + "?auth=" + (++seq) + "-" + Date.now());
  const routeSpecs = new Map();
  const handlers = new Map();
  let connProvider = typeof opts.connection === "function" ? opts.connection : () => opts.connection;
  const ctx = {
    get(name) {
      if (name === "connection") return connProvider();
      return undefined;
    },
    on(n, fn) { handlers.set(n, fn); return () => {}; },
    effect(fn) { try { return fn(); } catch { return undefined; } },
    webServer: {
      register(spec) {
        routeSpecs.set(spec.path, spec);
        return () => { routeSpecs.delete(spec.path); };
      },
    },
    systemPrompt: { section: () => () => {}, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} },
  };
  mod.default.apply(ctx);
  const session = { id: "auth-s-" + seq, cwd: root, delegationDepth: 0 };
  handlers.get("agent/created")?.({ agent: { session, steer() {} } });

  const call = (method, path, body, headers = {}, peer = undefined) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = path;
    req.headers = {
      host: "127.0.0.1:3081",
      origin: "http://127.0.0.1:3081",
      "sec-fetch-site": "same-origin",
      "x-plan-mode-client": "1",
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
      ...headers,
    };
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) delete req.headers[k];
    }
    req.resume = () => {};
    let status = 200;
    let resHeaders = {};
    const res = {
      writeHead(code, hdrs) { status = code; resHeaders = hdrs || {}; },
      setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
      end(text) {
        let parsed = text;
        try { parsed = JSON.parse(text); } catch {}
        resolve({ status, headers: resHeaders, body: parsed });
      },
    };
    const pathname = path.split("?")[0];
    const spec = routeSpecs.get(pathname);
    if (!spec) { resolve({ status: 0, body: { ok: false, message: "missing route" } }); return; }
    if (peer !== undefined) spec.handler(req, res, peer);
    else spec.handler(req, res);
    if (body !== undefined) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      req.emit("data", buf);
    }
    req.emit("end");
  });

  const readDiskState = () => JSON.parse(readFileSync(stateFile, "utf8"));
  return {
    root,
    mod,
    routeSpecs,
    session,
    call,
    readDiskState,
    setConnection: (fn) => { connProvider = typeof fn === "function" ? fn : () => fn; },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

// #155: live session identity, owner-only access and exact task cancellation.
{
  const h = await bootPlanMode({ connection: undefined });
  try {
    const session = h.session, sid = session.id;
    const q = "?session=" + sid, path = "/api/flash-presets/monitor";
    const url = path + q, stop = path + "/abort" + q;
    let stopped = 0, reads = 0;
    const key = Symbol.for("dsh-flash-sh/active-tasks@1");
    const active = globalThis[key] ??= new WeakMap();
    const entry = { id: "one", visible: () => true, stop: () => { stopped++; }, snapshot() { reads++; return { id: "one", stdout: "private" }; } };
    active.set(session, new Map([["one", entry], ["short", { ...entry, id: "short", visible: () => false }]]));
    active.set({ id: sid }, new Map([["other", { ...entry, id: "other" }]]));
    ok("监控路由需要认证", [path, path + "/abort"].every(p => h.routeSpecs.get(p)?.auth === "required"));
    ok("缺身份服务拒绝读取", (await h.call("GET", url)).status === 503);
    h.setConnection({ admit: () => ({ rejection: 401 }) });
    ok("旧宿主未登录拒绝", (await h.call("GET", url)).status === 401);
    const get = (p = url, headers = {}, peer = OWNER_PEER) => h.call("GET", p, undefined, headers, peer);
    const cancel = (taskId, headers = {}, peer = OWNER_PEER) => h.call("POST", stop, { taskId }, headers, peer);
    ok("访客不可读写", (await get(url, {}, GUEST_PEER)).status === 403 && (await cancel("one", {}, GUEST_PEER)).status === 403);
    ok("缺客户端头拒绝读写", (await get(url, { "x-plan-mode-client": undefined })).status === 403 && (await cancel("one", { "x-plan-mode-client": undefined })).status === 403);
    ok("跨站请求拒绝", (await get(url, { origin: "https://foreign.invalid" })).status === 403 && (await cancel("one", { "sec-fetch-site": "cross-site" })).status === 403);
    ok("中止只允许 JSON POST", (await get(stop)).status === 405 && (await cancel("one", { "content-type": "text/plain" })).status === 415);
    ok("明确选择会话", (await get(path)).status === 400 && (await get(url + "&session=b")).status === 400 && (await get(path + "?session=other")).status === 404);
    ok("拒绝其他会话及短任务中止", (await cancel("other")).status === 404 && (await cancel("short")).status === 404 && !stopped);
    const count = await get("/api/plan-mode/state" + q);
    ok("状态轮询只返回长任务数", count.body.longTasks === 1 && !reads && !JSON.stringify(count).includes("private"), count);
    const view = await get();
    ok("日志仅读取本会话长任务", view.body.tasks?.length === 1 && view.body.tasks[0].stdout === "private" && reads === 1, view);
    ok("中止只调用目标任务", (await cancel("one")).status === 202 && stopped === 1);
  } finally { h.cleanup(); }
}

async function bootCore(opts = {}) {
  const coreMod = await import(pathToFileURL(join(repoRoot, "lib", "core.js")).href + "?coreauth=" + (++seq) + "-" + Date.now());
  const routeSpecs = new Map();
  let connProvider = typeof opts.connection === "function" ? opts.connection : () => opts.connection;
  const webServer = {
    register(spec) {
      routeSpecs.set(spec.path, spec);
      return () => { routeSpecs.delete(spec.path); };
    },
  };
  const tools = { get: () => undefined, executable: () => undefined };
  const child = {
    tools,
    agents: { list: () => [] },
    on: () => {},
    effect: (fn) => fn(),
    get: (n) => (n === "webServer" ? webServer : n === "connection" ? connProvider() : undefined),
  };
  const ctx = {
    inject: (names, cb) => {
      if (Array.isArray(names) && names.includes("connection") && !connProvider()) return;
      cb(child);
    },
    effect: (fn) => fn(),
    get: (n) => {
      if (n === "webServer") return opts.directMount ? webServer : undefined;
      if (n === "connection") return connProvider();
      return undefined;
    },
  };
  coreMod.default.apply(ctx, {});

  const call = (method, headers = {}, peer = undefined) => {
    const spec = routeSpecs.get("/api/flash-presets/core");
    if (!spec) return { status: 0, body: null };
    const req = {
      method,
      url: "/api/flash-presets/core",
      headers: {
        host: "127.0.0.1:3081",
        origin: "http://127.0.0.1:3081",
        "sec-fetch-site": "same-origin",
        ...headers,
      },
    };
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) delete req.headers[k];
    }
    let out = "";
    const res = {
      statusCode: 200,
      setHeader() {},
      end(text) { if (text) out = text; },
    };
    if (peer !== undefined) spec.handler(req, res, peer);
    else spec.handler(req, res);
    let parsed = out;
    try { parsed = JSON.parse(out); } catch {}
    return { status: res.statusCode, body: parsed };
  };

  return {
    coreMod,
    routeSpecs,
    call,
    setConnection: (fn) => { connProvider = typeof fn === "function" ? fn : () => fn; },
  };
}

// 1. 插件依赖与路由注册契约
{
  const h = await bootPlanMode({ connection: { admit: () => ({ peer: OWNER_PEER }) } });
  try {
    ok("plan-mode-ui inject 包含 connection 与 webServer",
      Array.isArray(h.mod.default.inject) && h.mod.default.inject.includes("connection") && h.mod.default.inject.includes("webServer"),
      JSON.stringify(h.mod.default.inject));
    ok("/api/plan-mode/state 声明 auth: 'required'", h.routeSpecs.get("/api/plan-mode/state")?.auth === "required");
    ok("/api/plan-mode/progress 声明 auth: 'required'", h.routeSpecs.get("/api/plan-mode/progress")?.auth === "required");
    const url = "/api/plan-mode/insights?session=" + h.session.id;
    ok("会话诊断需要身份验证", h.routeSpecs.get("/api/plan-mode/insights")?.auth === "required");
    ok("会话诊断拒绝非 owner", (await h.call("GET", url, undefined, {}, GUEST_PEER)).status === 403);
    ok("会话诊断拒绝跨站读取", (await h.call("GET", url, undefined, { "sec-fetch-site": "cross-site" }, OWNER_PEER)).status === 403);
    ok("会话诊断只允许 GET", (await h.call("POST", url, {}, {}, OWNER_PEER)).status === 405);
    ok("必须明确指定单个会话", (await h.call("GET", url + "&session=b", undefined, {}, OWNER_PEER)).status === 400);
  } finally { h.cleanup(); }
}

// 2. 未认证请求（401）：即便伪造 Host / Origin / sec-fetch-site / x-plan-mode-client 与 TRUST_HOST=1，也全部 401 且不写盘
{
  const savedTrust = process.env.DSH_FLASH_PRESETS_TRUST_HOST;
  process.env.DSH_FLASH_PRESETS_TRUST_HOST = "1";
  const seenReqs = [];
  const h = await bootPlanMode({
    connection: {
      admit(req) {
        seenReqs.push(req);
        return { rejection: 401 };
      },
    },
  });
  try {
    const gState = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id);
    const pState = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off", max: true, autoApprove: true });
    const pGlobal = await h.call("POST", "/api/plan-mode/state", { tier: "off" });
    const pPlanOff = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { action: "plan-off" });
    const putState = await h.call("PUT", "/api/plan-mode/state", {});
    const gProg = await h.call("GET", "/api/plan-mode/progress?session=" + h.session.id);
    const pProg = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "reset" });
    ok("未认证 GET /state → 401", gState.status === 401 && gState.body.ok === false, JSON.stringify(gState));
    ok("未认证 POST /state（含伪造固定头与 TRUST_HOST=1）→ 401", pState.status === 401 && pState.body.ok === false, JSON.stringify(pState));
    ok("未认证 POST 全局默认 /state → 401", pGlobal.status === 401 && pGlobal.body.ok === false, JSON.stringify(pGlobal));
    ok("未认证 POST /state action=plan-off → 401", pPlanOff.status === 401 && pPlanOff.body.ok === false, JSON.stringify(pPlanOff));
    ok("未认证 PUT /state 先过认证返回 401（而非 405）", putState.status === 401, JSON.stringify(putState));
    ok("未认证 GET /progress → 401", gProg.status === 401 && gProg.body.ok === false, JSON.stringify(gProg));
    ok("未认证 POST /progress → 401", pProg.status === 401 && pProg.body.ok === false, JSON.stringify(pProg));
    ok("所有请求都委派给了 connection.admit", seenReqs.length === 7, seenReqs.length);
    const disk = h.readDiskState();
    ok("未认证 POST 未改动 state.json（default.tier 仍为 full，sessions 为空）",
      disk.default.tier === "full" && Object.keys(disk.sessions).length === 0, JSON.stringify(disk));
  } finally {
    if (savedTrust === undefined) delete process.env.DSH_FLASH_PRESETS_TRUST_HOST;
    else process.env.DSH_FLASH_PRESETS_TRUST_HOST = savedTrust;
    h.cleanup();
  }
}

// 3. 不可信来源（403）与非 owner peer（403）
{
  const h = await bootPlanMode({ connection: { admit: () => ({ rejection: 403 }) } });
  try {
    const r1 = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" });
    const r2 = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "nudge" });
    ok("connection.admit 拒绝来源 → /state 403", r1.status === 403, JSON.stringify(r1));
    ok("connection.admit 拒绝来源 → /progress 403", r2.status === 403, JSON.stringify(r2));

    // 非 owner peer（如访客/共享会话）一律拒绝 403
    h.setConnection({ admit: () => ({ peer: GUEST_PEER }) });
    const g1 = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" });
    const g2 = await h.call("GET", "/api/plan-mode/progress?session=" + h.session.id);
    ok("非 owner peer（admit）→ /state 403", g1.status === 403 && /owner/.test(g1.body.message), JSON.stringify(g1));
    ok("非 owner peer（admit）→ /progress 403", g2.status === 403 && /owner/.test(g2.body.message), JSON.stringify(g2));

    // DSH 0.2.3+ 传第 3 参数 peer 但非 owner → 403
    const pGuest = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, {}, GUEST_PEER);
    const pNull = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id, undefined, {}, null);
    ok("DSH 0.2.3+ 非 owner peer → 403", pGuest.status === 403, JSON.stringify(pGuest));
    ok("DSH 0.2.3+ null peer → 403", pNull.status === 403, JSON.stringify(pNull));
    ok("上述拒绝后 state.json 未被写入", h.readDiskState().default.tier === "full" && Object.keys(h.readDiskState().sessions).length === 0);
  } finally { h.cleanup(); }
}

// 4. Fail-closed：缺少 connection / 空对象 / get 抛错 / admit 抛错 / admit 返回非法值 / 仅暴露 requestRejection（无 owner 校验能力）
{
  const h = await bootPlanMode({ connection: undefined });
  try {
    const noConnState = await h.call("POST", "/api/plan-mode/state", { tier: "off" });
    const noConnProg = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "reset" });
    ok("缺少 connection → /state 503 fail-closed", noConnState.status === 503 && noConnState.body.ok === false, JSON.stringify(noConnState));
    ok("缺少 connection → /progress 503 fail-closed", noConnProg.status === 503 && noConnProg.body.ok === false, JSON.stringify(noConnProg));

    h.setConnection({});
    const emptyConn = await h.call("GET", "/api/plan-mode/state");
    ok("connection 缺 admit → 503 fail-closed", emptyConn.status === 503, JSON.stringify(emptyConn));

    h.setConnection(() => { throw new Error("service registry error"); });
    const getThrows = await h.call("POST", "/api/plan-mode/state", { tier: "off" });
    ok("ctx.get('connection') 抛错 → 503 fail-closed", getThrows.status === 503, JSON.stringify(getThrows));

    h.setConnection({ admit() { throw new Error("boom"); } });
    const admitThrows = await h.call("POST", "/api/plan-mode/state", { tier: "off" });
    ok("connection.admit 抛错 → 401 fail-closed", admitThrows.status === 401, JSON.stringify(admitThrows));

    h.setConnection({ admit: () => null });
    const admitNull = await h.call("GET", "/api/plan-mode/state");
    ok("connection.admit 返回 null → 401 fail-closed", admitNull.status === 401, JSON.stringify(admitNull));

    h.setConnection({ admit: () => ({}) });
    const admitEmpty = await h.call("GET", "/api/plan-mode/state");
    ok("connection.admit 返回空对象 → 403 fail-closed", admitEmpty.status === 403, JSON.stringify(admitEmpty));

    // L-03：DSH >= 0.2.1-rc.5 均提供 admit(req) 返回 peer；仅暴露 requestRejection(req) 无法验证 owner，一律 503 fail-closed
    h.setConnection({ requestRejection: () => undefined });
    const rrOnly = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" });
    ok("L-03：仅暴露 requestRejection（缺 admit）→ 503 fail-closed 不绕过 owner 校验",
      rrOnly.status === 503 && h.readDiskState().sessions[h.session.id] === undefined, JSON.stringify(rrOnly));
  } finally { h.cleanup(); }
}

// 5. DSH 0.2.1-rc.5 / 0.2.2-rc.5 admit 形态 + 0.2.3+ 仅通过 peer 传参形态
{
  let mode = "deny401";
  const h = await bootPlanMode({
    connection: {
      admit() {
        if (mode === "deny401") return { rejection: 401 };
        if (mode === "deny403") return { rejection: 403 };
        if (mode === "guest") return { peer: GUEST_PEER };
        return { peer: OWNER_PEER };
      },
    },
  });
  try {
    const r401 = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" });
    ok("admit 返回 rejection=401 → 401", r401.status === 401, JSON.stringify(r401));
    mode = "deny403";
    const r403 = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" });
    ok("admit 返回 rejection=403 → 403", r403.status === 403, JSON.stringify(r403));
    mode = "guest";
    const rGuest = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" });
    ok("admit 返回非 owner peer → 403", rGuest.status === 403, JSON.stringify(rGuest));
    mode = "allow";
    const r200 = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" });
    ok("admit 返回 owner peer → 200 并落盘", r200.status === 200 && r200.body.tier === "light" && h.readDiskState().sessions[h.session.id]?.tier === "light", JSON.stringify(r200));

    // DSH 0.2.3+：connection 无 admit，但 webServer 以 auth:"required" 认证后传入 owner peer
    h.setConnection({});
    const r203State = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, {}, OWNER_PEER);
    const r203Prog = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "nudge" }, {}, OWNER_PEER);
    const r203NoPeer = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "full" });
    ok("DSH 0.2.3+ owner peer → /state 200", r203State.status === 200 && r203State.body.tier === "off", JSON.stringify(r203State));
    ok("DSH 0.2.3+ owner peer → /progress 200", r203Prog.status === 200 && r203Prog.body.queued === true, JSON.stringify(r203Prog));
    ok("DSH 0.2.3+ 缺 peer 且无 admit → 503 fail-closed", r203NoPeer.status === 503, JSON.stringify(r203NoPeer));
  } finally { h.cleanup(); }
}

// 6. 认证通过后的补充浏览器来源与 CSRF 检查（含 trustedHosts 自定义主机名无需 TRUST_HOST）
{
  delete process.env.DSH_FLASH_PRESETS_TRUST_HOST;
  const h = await bootPlanMode({ connection: { admit: () => ({ peer: OWNER_PEER }) } });
  try {
    const lanOk = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" }, {
      host: "dsh.home.arpa:3080",
      origin: "https://dsh.home.arpa:3080",
    });
    ok("经 connection 放行的自定义主机名无需 DSH_FLASH_PRESETS_TRUST_HOST 即可 200", lanOk.status === 200 && lanOk.body.tier === "light", JSON.stringify(lanOk));

    const sameSite = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, {
      "sec-fetch-site": "same-site",
    });
    ok("认证通过后 sec-fetch-site=same-site 仍被补充校验拒 403", sameSite.status === 403, JSON.stringify(sameSite));

    const badOrigin = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, {
      origin: "https://evil.example",
    });
    ok("认证通过后跨源 Origin 仍被补充校验拒 403", badOrigin.status === 403, JSON.stringify(badOrigin));

    const jsOrigin = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id, undefined, {
      origin: "javascript://127.0.0.1:3081",
    });
    ok("认证通过后非 http(s) Origin 被拒 403", jsOrigin.status === 403, JSON.stringify(jsOrigin));

    const noHost = await h.call("GET", "/api/plan-mode/state?session=" + h.session.id, undefined, { host: undefined });
    ok("缺 Host 头被拒 403", noHost.status === 403, JSON.stringify(noHost));

    const noCsrfState = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, { "x-plan-mode-client": undefined });
    const noCsrfProg = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "reset" }, { "x-plan-mode-client": undefined });
    ok("认证通过后 POST /state 缺 x-plan-mode-client 仍拒 403", noCsrfState.status === 403, JSON.stringify(noCsrfState));
    ok("认证通过后 POST /progress 缺 x-plan-mode-client 仍拒 403", noCsrfProg.status === 403, JSON.stringify(noCsrfProg));

    // P3-13: 严格 Content-Type media-type 校验（不接受子串绕过）
    const ctUpperState = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "light" }, {
      "content-type": "Application/JSON; charset=utf-8",
    });
    const ctSmuggleState = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, {
      "content-type": "text/plain; application/json",
    });
    const ctPatchState = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, { tier: "off" }, {
      "content-type": "application/json-patch+json",
    });
    const ctSmuggleProg = await h.call("POST", "/api/plan-mode/progress", { session: h.session.id, action: "nudge" }, {
      "content-type": "text/plain; application/json",
    });
    ok("P3-13: POST /state 接受大小写混合 Application/JSON; charset=utf-8", ctUpperState.status === 200, JSON.stringify(ctUpperState));
    ok("P3-13: POST /state 拒绝 text/plain; application/json → 415", ctSmuggleState.status === 415, JSON.stringify(ctSmuggleState));
    ok("P3-13: POST /state 拒绝 application/json-patch+json → 415", ctPatchState.status === 415, JSON.stringify(ctPatchState));
    ok("P3-13: POST /progress 拒绝 text/plain; application/json → 415", ctSmuggleProg.status === 415, JSON.stringify(ctSmuggleProg));

    // P2-10: 413 响应返回 connection: close 且在真实 HTTP/1.1 keep-alive 连接上不阻塞
    const big = "x".repeat(9000);
    const bigState = await h.call("POST", "/api/plan-mode/state?session=" + h.session.id, big);
    const bigProg = await h.call("POST", "/api/plan-mode/progress", big);
    const bigMon = await h.call("POST", "/api/flash-presets/monitor/abort?session=" + h.session.id, big);
    ok("P2-10: /state 413 返回 connection: close", bigState.status === 413 && bigState.headers?.connection === "close", JSON.stringify(bigState));
    ok("P2-10: /progress 413 返回 connection: close", bigProg.status === 413 && bigProg.headers?.connection === "close", JSON.stringify(bigProg));
    ok("P2-10: /monitor/abort 413 返回 connection: close", bigMon.status === 413 && bigMon.headers?.connection === "close", JSON.stringify(bigMon));

    const srv = http.createServer((req, res) => {
      const p = String(req.url || "").split("?")[0];
      const spec = h.routeSpecs.get(p);
      if (spec) spec.handler(req, res, OWNER_PEER);
      else { res.writeHead(404); res.end(); }
    });
    await new Promise(resolve => srv.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = srv.address();
      for (const ep of ["/api/plan-mode/state?session=" + h.session.id, "/api/plan-mode/progress?session=" + h.session.id]) {
        const res413 = await new Promise((resolve, reject) => {
          const r = http.request({
            hostname: "127.0.0.1",
            port,
            path: ep,
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-plan-mode-client": "1",
              connection: "keep-alive",
            },
          }, (resp) => {
            let txt = "";
            resp.on("data", c => { txt += c; });
            resp.on("end", () => resolve({ status: resp.statusCode, connection: resp.headers.connection, body: JSON.parse(txt) }));
          });
          r.setTimeout(3000, () => r.destroy(new Error("keep-alive 413 stalled")));
          r.on("error", reject);
          r.end(JSON.stringify({ pad: "z".repeat(32768) }));
        });
        ok("P2-10: 真实 keep-alive 413 " + ep.split("?")[0] + " 及时返回并关闭连接",
          res413.status === 413 && res413.connection === "close" && res413.body.ok === false, JSON.stringify(res413));
      }
    } finally {
      await new Promise(resolve => srv.close(resolve));
    }
  } finally { h.cleanup(); }
}

// 7. /api/flash-presets/core 同样强制宿主身份鉴权 + fail-closed
{
  const cNoConn = await bootCore({ connection: undefined, directMount: true });
  ok("/api/flash-presets/core 缺 connection 时不挂载路由", !cNoConn.routeSpecs.has("/api/flash-presets/core"));

  let verdict = { rejection: 401 };
  const c = await bootCore({ connection: { admit: () => verdict }, directMount: true });
  ok("/api/flash-presets/core 声明 auth: 'required'", c.routeSpecs.get("/api/flash-presets/core")?.auth === "required");
  ok("/api/flash-presets/core 未认证 → 401", c.call("GET").status === 401);
  ok("/api/flash-presets/core 未认证 POST → 401（先认证后判方法）", c.call("POST").status === 401);
  verdict = { rejection: 403 };
  ok("/api/flash-presets/core 来源被拒 → 403", c.call("GET").status === 403);
  verdict = { peer: GUEST_PEER };
  ok("/api/flash-presets/core 非 owner peer → 403", c.call("GET").status === 403);
  verdict = { peer: OWNER_PEER };
  const okCore = c.call("GET");
  ok("/api/flash-presets/core owner 认证通过 → 200", okCore.status === 200 && okCore.body?.ok === true, JSON.stringify(okCore));
  ok("/api/flash-presets/core 认证后 POST → 405", c.call("POST").status === 405);
  ok("/api/flash-presets/core 认证后跨源 Origin → 403", c.call("GET", { origin: "http://evil.example" }).status === 403);
  // 运行期 connection 消失时 fail-closed 503
  c.setConnection(undefined);
  ok("/api/flash-presets/core 运行期缺 connection → 503 fail-closed", c.call("GET").status === 503);
  // DSH 0.2.3+ owner peer 通过
  ok("/api/flash-presets/core DSH 0.2.3+ owner peer → 200", c.call("GET", {}, OWNER_PEER).status === 200);
  ok("/api/flash-presets/core DSH 0.2.3+ 非 owner peer → 403", c.call("GET", {}, GUEST_PEER).status === 403);
}

// 8. client.js 携带同源凭据并清晰提示 401 / 403 / 503（不重复「设置未生效：」前缀）
{
  const clientSrc = readFileSync(join(here, "..", "lib", "client.js"), "utf8");
  const credCount = (clientSrc.match(/credentials:\s*"same-origin"/g) || []).length;
  ok("client.js GET 与 POST 均携带 credentials: 'same-origin'", credCount >= 2, credCount);
  ok("client.js 区分 401 / 403 / 503 错误提示且不含已移除的 DSH_FLASH_PRESETS_TRUST_HOST",
    clientSrc.includes("st === 401") && clientSrc.includes("st === 403") && clientSrc.includes("st === 503")
    && !clientSrc.includes("DSH_FLASH_PRESETS_TRUST_HOST"));
}

// 9. lib/core.js 与 plan-mode-ui（plan-routes.js）共享 host-auth.js，且支持 ctx.webServer / ctx.connection 直挂属性形态
{
  const coreSrc = readFileSync(join(repoRoot, "lib", "core.js"), "utf8");
  const idxSrc = readFileSync(join(here, "..", "lib", "index.js"), "utf8");
  const routesSrc = readFileSync(join(here, "..", "lib", "plan-routes.js"), "utf8");
  const hostAuthImportRe = /from ["']\.\/host-auth\.js(?:\?api=\d+)?["']/;
  ok("lib/core.js 与 plan-mode-ui 共享 ./host-auth.js（无重复 admitHostRequest 实现）",
    hostAuthImportRe.test(coreSrc) && hostAuthImportRe.test(routesSrc)
    && !coreSrc.includes("function admitHostRequest")
    && !idxSrc.includes("function admitHostRequest")
    && !routesSrc.includes("function admitHostRequest"));

  const coreMod = await import(pathToFileURL(join(repoRoot, "lib", "core.js")).href + "?prop=" + Date.now());
  const propRoutes = new Map();
  coreMod.default.apply({
    webServer: { register: (spec) => { propRoutes.set(spec.path, spec); return () => {}; } },
    connection: { admit: () => ({ peer: OWNER_PEER }) },
    effect: (fn) => fn(),
    get: () => undefined,
  }, { toolConcurrency: { enabled: false } });
  const spec = propRoutes.get("/api/flash-presets/core");
  ok("lib/core.js 在宿主仅直挂 ctx.webServer / ctx.connection 属性时也能挂载状态路由", Boolean(spec));
  if (spec) {
    let status = 0;
    let body = "";
    spec.handler(
      { method: "GET", headers: { host: "127.0.0.1:3081" } },
      { writeHead: (s) => { status = s; }, end: (t) => { body = t; } },
      undefined,
    );
    ok("直挂属性形态下 /api/flash-presets/core 经共享 host-auth 返回 200", status === 200 && JSON.parse(body).ok === true, status);
  }

  // 真实 Cordis Proxy 回归：未声明 inject 时直接读 ctx.webServer / ctx.connection 会抛错，
  // lib/core.js 不得因此中断，必须继续注册 ctx.inject(["webServer", "connection"], ...) 延迟补挂。
  const cordisRoutes = new Map();
  let delayedCb = null;
  const strictCordisCtx = new Proxy({
    get: () => undefined,
    effect: (fn) => fn(),
    inject: (names, cb) => {
      if (Array.isArray(names) && names.includes("webServer") && names.includes("connection")) delayedCb = cb;
    },
  }, {
    get(target, prop, receiver) {
      if (prop === "webServer" || prop === "connection") {
        throw new Error(`cannot get property "${String(prop)}" without inject`);
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  coreMod.default.apply(strictCordisCtx, { toolConcurrency: { enabled: false } });
  ok("真实 Cordis Proxy 读未 inject 属性抛错时，lib/core.js 仍成功挂出延迟 inject 回调", typeof delayedCb === "function");
  if (typeof delayedCb === "function") {
    const delayedWs = { register: (s) => { cordisRoutes.set(s.path, s); return () => {}; } };
    const delayedConn = { admit: () => ({ peer: OWNER_PEER }) };
    delayedCb({
      get: (n) => (n === "webServer" ? delayedWs : n === "connection" ? delayedConn : undefined),
      effect: (fn) => fn(),
    });
    const delayedSpec = cordisRoutes.get("/api/flash-presets/core");
    ok("延迟 inject 触发后 /api/flash-presets/core 正常挂载", Boolean(delayedSpec));
    if (delayedSpec) {
      let st = 0;
      let raw = "";
      delayedSpec.handler(
        { method: "GET", headers: { host: "127.0.0.1:3081" } },
        { writeHead: (s) => { st = s; }, end: (t) => { raw = t; } },
        undefined,
      );
      ok("延迟挂载的 /api/flash-presets/core 携带 owner 鉴权返回 200", st === 200 && JSON.parse(raw).ok === true, st);
    }
  }
}

console.log(`host-auth：${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
