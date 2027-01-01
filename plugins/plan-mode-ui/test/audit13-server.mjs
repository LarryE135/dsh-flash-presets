// 第十三轮审计（Worker 3: plan-mode-ui 服务端、鉴权与生命周期）回归测试：
// P1-9  (?api= 模块缓存破坏一致性)
// P1-10 (plan-paths / composition-check zstdDecompressSync maxOutputLength 炸弹防护 + magic 重试上限)
// P1-11 (plan-paths isSubagent 正向标志优先 + index isSubagentSession 统一)
// P1-12 (plan-routes updateBridgeTier 不预写 bridgeTier、不劫持非插件会话、全局改档不撤销用户 plan-off)
// P2-6  (monitor-route 预销毁/已结束 res 短路，不派生进程也不阻塞 ref-count abort)
// P2-7  (acceptance 多 H1 计划保留 # 验收标准，同时保留单 H1 标题与 P2-11 规则)
// P2-8  (host-auth readBody 超时 req.pause()；/state、/progress、/monitor/abort 400 带 connection: close)
// P2-9  (dispose 后取消挂起 defer 回调、重置统计、ctx.inject(["agents"]) 延迟回填)
// P3-8  (plan-store 0o700/0o600/wx/随机 tmp 与失败清理)
// P3-9  (acceptance CommonMark 行内三反引号代码片段不误开围栏)
// P3-10 (host-auth sameOrigin 严格校验 origin 组成部分与无 origin 时 host 归一化)
// P3-11 (preset-alias 自检识别 result.broken，不再误报 ok)
// P3-12 (monitor-route sessionOf 捕获 ctx.get("agents") 抛错并回退本地 agents Map)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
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

// ── 1. P1-9: ?api= 缓存破坏一致性 ──
{
  const expected = new Map([
    ["fs-lock.js", "./fs-lock.js?api=2"],
    ["review-guard.js", "./review-guard.js?api=3"],
    ["host-auth.js", "./host-auth.js?api=3"],
    ["plan-paths.js", "./plan-paths.js?api=4"],
    ["plan-store.js", "./plan-store.js?api=4"],
    ["composition-check.js", "./composition-check.js?api=2"],
    ["acceptance.js", "./acceptance.js?api=3"],
    ["insights.js", "./insights.js?api=4"],
    ["preset-alias.js", "./preset-alias.js?api=6"],
    ["monitor-route.js", "./monitor-route.js?api=4"],
    ["plan-copy.js", "./plan-copy.js?api=3"],
    ["plan-bridge.js", "./plan-bridge.js?api=8"],
    ["plan-routes.js", "./plan-routes.js?api=11"],
    ["insights-route.js", "./insights-route.js?api=8"],
    ["tool-concurrency.js", "./tool-concurrency.js?api=6"],
  ]);
  const mismatches = [];
  for (const file of readdirSync(libDir).filter((f) => f.endsWith(".js"))) {
    const src = readFileSync(join(libDir, file), "utf8");
    for (const m of src.matchAll(/\bfrom\s+["'](\.\/([^"'?]+)(?:\?[^"']*)?)["']/g)) {
      const fullSpec = m[1];
      const base = m[2];
      if (expected.has(base) && fullSpec !== expected.get(base)) {
        mismatches.push(`${file}: got ${fullSpec}, want ${expected.get(base)}`);
      }
    }
  }
  ok(mismatches.length === 0, "P1-9: plugins/plan-mode-ui/lib 下全部导入均使用统一的 ?api= 版本", mismatches.join("; "));
}

// ── 2. P1-10: zstd bomb maxOutputLength + ZSTD_MAGIC 碰撞重试上限 ──
{
  const { firstFrameText, createSessionInspector } = await import("../lib/plan-paths.js?api=4");
  const { headerPresetOf } = await import("../lib/composition-check.js?api=2");
  const home = mkdtempSync(join(tmpdir(), "pmui-a13-zstd-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const sessDir = join(home, "sessions", "ws1");
    const bombDir = join(sessDir, "session-bomb-1");
    const bombMultiDir = join(sessDir, "session-bomb-multi");
    const okDir = join(sessDir, "session-ok-1");
    const magicDir = join(sessDir, "session-magic-spam");
    mkdirSync(bombDir, { recursive: true });
    mkdirSync(bombMultiDir, { recursive: true });
    mkdirSync(okDir, { recursive: true });
    mkdirSync(magicDir, { recursive: true });

    // 2 MiB 全零载荷压成极小 zstd 帧（超过 1 MiB maxOutputLength 上限）
    const bombPayload = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const bombFrame = zstdCompressSync(bombPayload);
    const okFrame = zstdCompressSync(Buffer.from(JSON.stringify({ cwd: home, delegationDepth: 0, agentPreset: "flash-lean-ptc-v3-5" }) + "\n"));
    const bombFile = join(bombDir, "session.v4.jsonl.zstd");
    const bombMultiFile = join(bombMultiDir, "session.v4.jsonl.zstd");
    const okFile = join(okDir, "session.v4.jsonl.zstd");
    const magicFile = join(magicDir, "session.v4.jsonl.zstd");

    writeFileSync(bombFile, bombFrame);
    writeFileSync(bombMultiFile, Buffer.concat([bombFrame, okFrame]));
    writeFileSync(okFile, Buffer.concat([okFrame, zstdCompressSync(Buffer.from('{"type":"turn/start"}\n'))]));
    // 构造大量重复 ZSTD_MAGIC 触发重试上限
    const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
    writeFileSync(magicFile, Buffer.concat(Array.from({ length: 100 }, () => magic)));

    ok(firstFrameText(bombFile) === null, "P1-10: plan-paths.firstFrameText 拦截单帧 >1 MiB zstd 炸弹并返回 null");
    ok(firstFrameText(bombMultiFile) === null, "P1-10: plan-paths.firstFrameText 拦截多帧首帧 zstd 炸弹并返回 null");
    ok(headerPresetOf("bomb-1") === null, "P1-10: composition-check.headerPresetOf 拦截单帧 zstd 炸弹并返回 null");
    ok(headerPresetOf("bomb-multi") === null, "P1-10: composition-check.headerPresetOf 拦截多帧首帧 zstd 炸弹并返回 null");
    ok(firstFrameText(magicFile) === null && headerPresetOf("magic-spam") === null,
      "P1-10: 重复 ZSTD_MAGIC 碰撞受限次保护并安全返回 null");

    const inspector = createSessionInspector();
    const okHead = inspector.sessionHeader({ id: "ok-1" });
    ok(okHead?.cwd === home && okHead?.delegationDepth === 0, "P1-10: 正常 zstd 会话头仍正确解析", JSON.stringify(okHead));
    ok(headerPresetOf("ok-1") === "flash-lean-ptc-v3-5", "P1-10: 正常 zstd 会话 agentPreset 仍正确解析");
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 3. P1-11: isSubagent 正向指标优先 ──
{
  const { createSessionInspector } = await import("../lib/plan-paths.js?api=4");
  const { isSubagent } = createSessionInspector();
  ok(isSubagent({ delegationDepth: 0, origin: "subagent" }) === true,
    "P1-11: delegationDepth=0 + origin=subagent 识别为子代理");
  ok(isSubagent({ delegationDepth: 0, header: { origin: "subagent" } }) === true,
    "P1-11: delegationDepth=0 + header.origin=subagent 识别为子代理");
  ok(isSubagent({ delegationDepth: 0, header: { delegationDepth: 1 } }) === true,
    "P1-11: delegationDepth=0 + header.delegationDepth=1 识别为子代理");
  ok(isSubagent({ header: { delegationDepth: 0 }, origin: "subagent" }) === true,
    "P1-11: header.delegationDepth=0 + origin=subagent 识别为子代理");
  ok(isSubagent({ delegationDepth: 0 }) === false,
    "P1-11: 普通主会话 delegationDepth=0 返回 false");
  ok(isSubagent({ delegationDepth: 2 }) === true,
    "P1-11: delegationDepth=2 返回 true");
  ok(isSubagent(null) === false && isSubagent(undefined) === false,
    "P1-11: null/undefined 返回 false");
}

// ── 4. P2-7 & P3-9: acceptance.js 多 H1 计划 + 行内三反引号代码片段 ──
{
  const { createChecklist } = await import("../lib/acceptance.js?api=3");
  const APPROVED = "Plan approved — plan mode exited; carry out the plan starting with your next step.";
  const extract = (plan) => {
    const cl = createChecklist();
    cl.result(
      { name: "exit_plan_mode", args: { plan } },
      { isError: false, content: [{ type: "text", text: APPROVED }] },
      { approved: true },
      1,
    );
    return cl.view().rows.map((r) => r.label);
  };

  assert.deepEqual(
    extract("# 实现方案\n## 步骤一\n- 改代码\n# 验收标准\n- `npm test`\n- `npm run lint`"),
    ["`npm test`", "`npm run lint`"],
  );
  ok(true, "P2-7: 多 H1 计划（# 实现方案 / ## 步骤一 / # 验收标准）正确提取 # 验收标准");

  assert.deepEqual(
    extract("# 实现方案\n## 步骤一\n- 改代码\n# 验收标准\n## 单元测试\n- `npm test`\n# 风险\n- 回滚"),
    ["`npm test`"],
  );
  ok(true, "P2-7: 多 H1 计划中 # 验收标准 含子标题并在后续 # 风险 正确截止");

  assert.deepEqual(
    extract("# 验收方案\n## 步骤\n- 改文件\n## 验收标准\n- `npm test`"),
    ["`npm test`"],
  );
  ok(true, "P2-7: 单 H1 文档标题（# 验收方案 + ## 步骤 + ## 验收标准）保持原行为");

  assert.deepEqual(
    extract("# Fix unit test timeout\n- Intro note\n## Background\n- Old\n## Tasks\n- [ ] Run `npm test`"),
    ["Run `npm test`"],
  );
  ok(true, "P2-7: 单 H1 标题含 test 且后有非验收 H2 时仍丢弃顶层 Intro note 并回退任务框");

  assert.deepEqual(
    extract("# 验收\n- `npm test`\n# 风险\n## 详情\n- 回滚"),
    ["`npm test`"],
  );
  ok(true, "P2-7: 首个 H1 验收段后出现另一 H1 下的非验收 H2 不误伤首个 H1 验收项");

  assert.deepEqual(
    extract("# 方案\n```npm test```\n## 验收\n- `npm test`"),
    ["`npm test`"],
  );
  ok(true, "P3-9: 独立行内三反引号代码片段 ```npm test``` 不误判为未闭合围栏");

  assert.deepEqual(
    extract("```bash\n- `bad`\n```\n## 验收\n- `good`"),
    ["`good`"],
  );
  ok(true, "P3-9: 合法带 info-string 的围栏 ```bash 正常开关且过滤内部列表");
}

// ── 5. P2-8 & P3-10: host-auth.js readBody 超时 pause + sameOrigin 严格校验 ──
{
  const { readBody, sameOrigin } = await import("../lib/host-auth.js?api=3");
  const req = new EventEmitter();
  let paused = false;
  req.pause = () => { paused = true; };
  // readBody 内部 timer.unref()，纯 EventEmitter 单测须保活事件循环直至超时触发
  const keepAlive = setTimeout(() => {}, 2000);
  const bodyRes = await readBody(req, 8192, 25).finally(() => clearTimeout(keepAlive));
  ok(bodyRes.ok === false && bodyRes.aborted === true && paused === true,
    "P2-8: readBody 超时返回 aborted 并调用 req.pause()", JSON.stringify({ bodyRes, paused }));

  const mkReq = (headers, encrypted = false) => ({ headers, socket: { encrypted } });
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }), "GET") === true,
    "P3-10: sameOrigin 放行标准同源 Origin");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://user@127.0.0.1:3000" }), "GET") === false,
    "P3-10: sameOrigin 拒绝含 username 的 Origin");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://u:p@127.0.0.1:3000" }), "GET") === false,
    "P3-10: sameOrigin 拒绝含 user:pass 的 Origin");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000/extra" }), "GET") === false,
    "P3-10: sameOrigin 拒绝含非根 pathname 的 Origin");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000?a=1" }), "GET") === false,
    "P3-10: sameOrigin 拒绝含 query 的 Origin");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000#frag" }), "GET") === false,
    "P3-10: sameOrigin 拒绝含 hash 的 Origin");
  ok(sameOrigin(mkReq({ host: "evil@127.0.0.1:3000" }), "GET") === false,
    "P3-10: 无 Origin 时拒绝含 @ 的畸形 Host");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000/path" }), "GET") === false,
    "P3-10: 无 Origin 时拒绝含路径的畸形 Host");
  ok(sameOrigin(mkReq({ host: "127.0.0.1:3000" }), "GET") === true,
    "P3-10: 无 Origin 时放行合法 Host");
}

// ── 6. P2-6, P2-8, P3-12: monitor-route.js 预销毁 res / 400 close / ctx.get 抛错回退 ──
{
  const { createMonitorHandler, longTaskCount } = await import("../lib/monitor-route.js?api=4");
  const TASK_SYM = Symbol.for("dsh-flash-sh/active-tasks@1");
  const prevGlobal = globalThis[TASK_SYM];
  try {
    const sess = { id: "mon-a13", delegationDepth: 0 };
    const agentsMap = new Map([["id:mon-a13", { session: sess }]]);
    const task = {
      id: "t-1",
      pid: 12345,
      visible: () => true,
      snapshot: () => ({ id: "t-1", label: "build" }),
      async stop() {},
    };
    const wm = new WeakMap();
    wm.set(sess, new Map([["t-1", task]]));
    globalThis[TASK_SYM] = wm;

    // P3-12: ctx.get("agents") 抛错时回退本地 agents Map
    const throwingCtx = {
      get(name) {
        if (name === "agents") throw new Error("agents service unavailable");
        if (name === "connection") return { admit: () => ({ peer: { principal: { kind: "owner" } } }) };
        return undefined;
      },
    };
    ok(longTaskCount(throwingCtx, agentsMap, "mon-a13") === 1,
      "P3-12: longTaskCount 在 ctx.get('agents') 抛错时回退本地 agents Map");

    let samplerCalls = 0;
    const handlerGet = createMonitorHandler(throwingCtx, agentsMap, {
      abort: false,
      sampler: async () => { samplerCalls += 1; return [{ pid: 12345, depth: 0, name: "node" }]; },
    });
    const mkRes = (extra = {}) => {
      const res = new EventEmitter();
      res.status = 0;
      res.headers = {};
      res.body = "";
      res.writeHead = (s, h) => { res.status = s; res.headers = h || {}; };
      res.end = (d) => { res.body = String(d ?? ""); res.writableEnded = true; };
      Object.assign(res, extra);
      return res;
    };
    const mkReq = (method, url) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.headers = { host: "127.0.0.1:3000", "x-plan-mode-client": "1", "content-type": "application/json" };
      return req;
    };

    const rFallback = mkRes();
    await handlerGet(mkReq("GET", "/api/flash-presets/monitor?session=mon-a13"), rFallback);
    ok(rFallback.status === 200 && JSON.parse(rFallback.body).tasks.length === 1,
      "P3-12: monitor GET 在 ctx.get('agents') 抛错时回退本地 agents Map 并返回 200", `${rFallback.status} ${rFallback.body}`);

    // P2-6: 预销毁 res（destroyed: true）与已结束 res（writableEnded: true）不触发 sampler
    const rDestroyed = mkRes({ destroyed: true });
    await handlerGet(mkReq("GET", "/api/flash-presets/monitor?session=mon-a13&processes=t-1"), rDestroyed);
    const rEnded = mkRes({ writableEnded: true });
    await handlerGet(mkReq("GET", "/api/flash-presets/monitor?session=mon-a13&processes=t-1"), rEnded);
    ok(samplerCalls === 0, "P2-6: 预销毁/已结束 res 不调用 sampler（不派生进程）", String(samplerCalls));

    // P2-6: 合并期间预销毁第二等待者不得阻塞首等待者关闭触发 signal.abort()
    let seenSignal = null;
    let releaseSample = null;
    const slowHandler = createMonitorHandler(throwingCtx, agentsMap, {
      abort: false,
      sampler: async (_pid, signal) => {
        seenSignal = signal;
        return new Promise((resolve) => {
          releaseSample = () => resolve([]);
          signal.addEventListener("abort", () => resolve([]), { once: true });
        });
      },
    });
    const liveRes = mkRes();
    const p1 = slowHandler(mkReq("GET", "/api/flash-presets/monitor?session=mon-a13&processes=t-1"), liveRes);
    await sleep(10);
    const zombieRes = mkRes({ destroyed: true });
    await slowHandler(mkReq("GET", "/api/flash-presets/monitor?session=mon-a13&processes=t-1"), zombieRes);
    liveRes.emit("close");
    await p1;
    ok(seenSignal?.aborted === true, "P2-6: 预销毁第二请求不作为僵尸 waiter 阻塞首请求关闭后的 ref-count abort");
    if (releaseSample) releaseSample();

    // P2-8: monitor/abort 在 body 读取中止时返回 400 + connection: close
    const handlerAbort = createMonitorHandler(throwingCtx, agentsMap, { abort: true });
    const reqAborted = mkReq("POST", "/api/flash-presets/monitor/abort?session=mon-a13");
    reqAborted.aborted = true;
    const resAborted = mkRes();
    await handlerAbort(reqAborted, resAborted);
    ok(resAborted.status === 400 && resAborted.headers.connection === "close",
      "P2-8: /monitor/abort body 读取失败返回 400 且带 connection: close", JSON.stringify({ st: resAborted.status, h: resAborted.headers }));
  } finally {
    if (prevGlobal === undefined) delete globalThis[TASK_SYM]; else globalThis[TASK_SYM] = prevGlobal;
  }
}

// ── 7. P3-11: preset-alias 自检识别 result.broken ──
{
  const { installPresetAliases } = await import("../lib/preset-alias.js?api=6");
  const brokenOnly = {
    definitions: new Map([["target-only", { id: "target-only", broken: "missing plugin" }]]),
    resolve(id) {
      if (id === "target-only") return { id: "target-only", broken: "missing plugin" };
      const e = new Error("Unknown agent preset: " + id);
      e.code = "agent-preset/not-found";
      throw e;
    },
    retain(id) { return this.resolve(id); },
  };
  const map = { canonical: "target-only", aliases: { "legacy-a": { target: "target-only", rulesDiffer: false } } };
  const st = installPresetAliases({ effect: () => {} }, brokenOnly, map, { verbose: false });
  await sleep(25);
  ok(st.selfCheck === "broken", "P3-11: preset-alias 自检识别 result.broken 并报 broken 而非 ok", st.selfCheck);

  const fallbackHealthy = {
    definitions: new Map([
      ["target-broken", { id: "target-broken", broken: "missing ptc" }],
      ["target-ok", { id: "target-ok" }],
    ]),
    resolve(id) {
      if (id === "target-broken") return { id: "target-broken", broken: "missing ptc" };
      if (id === "target-ok") return { id: "target-ok" };
      const e = new Error("Unknown agent preset: " + id);
      e.code = "agent-preset/not-found";
      throw e;
    },
    retain(id) { return this.resolve(id); },
  };
  const mapFb = { canonical: "target-ok", aliases: { "legacy-b": { target: "target-broken", fallback: "target-ok", rulesDiffer: false } } };
  const stFb = installPresetAliases({ effect: () => {} }, fallbackHealthy, mapFb, { verbose: false });
  await sleep(25);
  ok(stFb.selfCheck === "ok", "P3-11: 主目标 broken 但 fallback 健康时自检仍为 ok", stFb.selfCheck);
}

// ── 8. P3-8: plan-store 临时文件加固与失败清理 ──
{
  const { createPlanStore } = await import("../lib/plan-store.js?api=4");
  const storeSrc = readFileSync(join(libDir, "plan-store.js"), "utf8");
  ok(storeSrc.includes("0o700") && storeSrc.includes("0o600") && storeSrc.includes('flag: "wx"') && storeSrc.includes("randomBytes(6)") && storeSrc.includes("unlinkSync"),
    "P3-8: plan-store 使用 0o700/0o600/wx/randomBytes(6) 与 unlinkSync 清理");

  const home = mkdtempSync(join(tmpdir(), "pmui-a13-store-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const store = createPlanStore();
    store.save({ default: { tier: "light", scope: "auto", max: false, autoApprove: false }, sessions: Object.create(null), updatedAt: "2026-01-01T00:00:00Z" });
    store.rememberPlanned("id:s1");
    const pmDir = join(home, "plan-mode-ui");
    const tmpsOk = readdirSync(pmDir).filter((f) => f.endsWith(".tmp"));
    ok(tmpsOk.length === 0, "P3-8: 正常写入 state.json 与 sessions.json 不残留 .tmp 文件", JSON.stringify(tmpsOk));

    // 用同名目录阻塞 state.json，触发 rename 失败并验证 .tmp 被立即清理
    rmSync(join(pmDir, "state.json"), { force: true });
    mkdirSync(join(pmDir, "state.json"));
    let threw = false;
    try {
      store.save({ default: { tier: "assess", scope: "auto", max: false, autoApprove: false }, sessions: Object.create(null), updatedAt: "2026-01-01T00:00:01Z" });
    } catch { threw = true; }
    const tmpsAfterErr = readdirSync(pmDir).filter((f) => f.endsWith(".tmp"));
    ok(threw && tmpsAfterErr.length === 0, "P3-8: 落盘失败时抛错且自动 unlink 清理临时文件", JSON.stringify({ threw, tmpsAfterErr }));
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 9. P1-12, P2-8 (/state & /progress 400 close), P2-9 (post-dispose defer / stats reset / late inject), P1-11 (index) ──
{
  const home = mkdtempSync(join(tmpdir(), "pmui-a13-idx-"));
  const oldHome = process.env.DSH_HOME;
  const oldHeadless = process.env.DSH_PLAN_MODE_UI_HEADLESS;
  process.env.DSH_HOME = home;
  delete process.env.DSH_PLAN_MODE_UI_HEADLESS;

  try {
    const plugin = (await import("../lib/index.js?a13=" + Date.now())).default;

    const makeHarness = ({ planModeSvc, commandSvc, agentsRegistry, provideInject = false } = {}) => {
      const listeners = new Map();
      const routes = new Map();
      const cleanups = [];
      const injectCallbacks = [];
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
          return () => {};
        },
        effect(fn) {
          const res = fn();
          if (typeof res === "function") cleanups.push(res);
          return res;
        },
        ...(provideInject ? {
          inject(names, cb) { injectCallbacks.push({ names, cb }); },
        } : {}),
      };
      const emit = (ev, ...args) => {
        for (const fn of listeners.get(ev) ?? []) fn(...args);
      };
      const callRoute = async (path, method, body, opts = {}) => {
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
        if (opts.aborted) req.aborted = true;
        let status = 0;
        let headers = {};
        let raw = "";
        const res = {
          writeHead(s, h) { status = s; headers = h || {}; },
          setHeader(k, v) { headers[k.toLowerCase()] = v; },
          end(d) { raw = String(d ?? ""); },
        };
        const p = handler(req, res, { principal: { kind: "owner" } });
        if (!opts.aborted) {
          if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
          req.emit("end");
        }
        await p;
        return { status, headers, body: JSON.parse(raw || "{}") };
      };
      const disposeAll = () => {
        while (cleanups.length) {
          const fn = cleanups.pop();
          try { fn(); } catch {}
        }
      };
      return { ctx, emit, callRoute, disposeAll, injectCallbacks, sections, getGuard: () => guardFn, listeners };
    };

    // (9a) P1-12: 非插件手动 /plan -> plan-off(queued) -> 全局切档不得撤销退出、不得劫持归属；失联后切档不得留下幽灵 native:true
    {
      const setCalls = [];
      let liveAgents = new Map();
      let planActive = true;
      let planSvcEnabled = true;
      const h = makeHarness({
        planModeSvc: {
          set(agent, on) {
            if (!planSvcEnabled) throw new Error("unavailable");
            setCalls.push({ id: agent.session.id, on });
            if (!on) return "queued";
            return "cancelled"; // 模拟 DSH 0.3 撤销排队中的退出
          },
          get() { return planSvcEnabled ? { active: planActive } : undefined; },
        },
        agentsRegistry: { get: (id) => liveAgents.get(id), list: () => [...liveAgents.values()] },
      });
      plugin.apply(h.ctx, { promptCache: { enabled: false } });

      const manualSess = { id: "manual-1", cwd: home, delegationDepth: 0 };
      const manualAgent = { id: "ag-m1", session: manualSess, steer() {} };
      liveAgents.set("manual-1", manualAgent);
      h.emit("agent/created", { agent: manualAgent });
      // 用户手动 /plan（不是插件开的）
      h.emit("session/event", manualSess, { type: "plan/mode", data: { active: true } });

      // P1-11: delegationDepth=0 + origin=subagent 在 index.js 中也被彻底忽略
      const trickySub = { id: "sub-zero", cwd: home, delegationDepth: 0, origin: "subagent" };
      h.emit("agent/created", { agent: { id: "ag-sub0", session: trickySub, steer() {} } });
      h.emit("session/event", trickySub, { type: "turn/start", data: { turn: 1 } });
      const stBefore = await h.callRoute("/api/plan-mode/state", "GET");
      ok(stBefore.body.session === "manual-1",
        "P1-11: index.js 对 delegationDepth=0+origin=subagent 子代理不抢占 lastSession", stBefore.body.session);

      // 用户在手动 /plan 上点 plan-off（排队中 -> cancelIntent 置位，但仍非插件归属）
      const rOff = await h.callRoute("/api/plan-mode/state?session=manual-1", "POST", { action: "plan-off" });
      ok(rOff.status === 202 && rOff.body.pending === true, "P1-12 准备: 手动 /plan 执行 plan-off 进入 queued(202)");

      // 全局默认改为 light：绝不能撤销非插件会话的 plan-off，也不得写进 bridgeTier
      setCalls.length = 0;
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "light" });
      h.emit("session/event", manualSess, { type: "step/end", data: { turn: 1 } });
      const stGlobal = await h.callRoute("/api/plan-mode/state?session=manual-1", "GET");
      ok(setCalls.length === 0 && stGlobal.body.debug.bridge.sessions === 0,
        "P1-12: 全局改档不撤销非插件手动 /plan 的 plan-off，且不污染 bridgeTier",
        JSON.stringify({ setCalls, sessions: stGlobal.body.debug.bridge.sessions }));

      // 单会话切 assess（agent 仍在线，svc.set(true) 返回 cancelled）：不得劫持归属（bridge.sessions 仍为 0）
      await h.callRoute("/api/plan-mode/state?session=manual-1", "POST", { tier: "assess" });
      h.emit("session/event", manualSess, { type: "step/end", data: { turn: 1 } });
      const stPerSess = await h.callRoute("/api/plan-mode/state?session=manual-1", "GET");
      ok(stPerSess.body.debug.bridge.sessions === 0,
        "P1-12: 单会话切档遇 cancelled 不预写/劫持非插件会话 bridgeTier", JSON.stringify(stPerSess.body.debug.bridge));

      // 再次测试离线幽灵：ghost-1 无原生投影/planMode.get（nativeOpen=false），plan-off 排队置 cancelIntent，随后 agent 离线再切 tier=light -> 不得预写 bridgeTier 产生幽灵 native:true
      const ghostSess = { id: "ghost-1", cwd: home, delegationDepth: 0 };
      const ghostAgent = { id: "ag-g1", session: ghostSess, steer() {} };
      liveAgents.set("ghost-1", ghostAgent);
      h.ctx.planMode = { set: () => "queued" };
      h.emit("agent/created", { agent: ghostAgent });
      const gOff = await h.callRoute("/api/plan-mode/state?session=ghost-1", "POST", { action: "plan-off" });
      ok(gOff.status === 202, "P1-12 幽灵准备: ghost-1 plan-off 排队");
      liveAgents.delete("ghost-1");
      h.ctx.planMode = undefined;
      await h.callRoute("/api/plan-mode/state?session=ghost-1", "POST", { tier: "light" });
      await sleep(25);
      const stGhost = await h.callRoute("/api/plan-mode/state?session=ghost-1", "GET");
      ok(stGhost.body.debug.bridge.sessions === 0 && stGhost.body.native === false,
        "P1-12: agent 离线 + cancelIntent 时切档不预写 bridgeTier，不产生幽灵 native:true",
        JSON.stringify({ native: stGhost.body.native, bridge: stGhost.body.debug.bridge }));

      // P2-8: /state 与 /progress POST body 中止返回 400 + connection: close
      const stAbort = await h.callRoute("/api/plan-mode/state?session=manual-1", "POST", undefined, { aborted: true });
      const prAbort = await h.callRoute("/api/plan-mode/progress?session=manual-1", "POST", undefined, { aborted: true });
      ok(stAbort.status === 400 && stAbort.headers.connection === "close",
        "P2-8: /api/plan-mode/state body 读取失败返回 400 + connection: close", JSON.stringify(stAbort));
      ok(prAbort.status === 400 && prAbort.headers.connection === "close",
        "P2-8: /api/plan-mode/progress body 读取失败返回 400 + connection: close", JSON.stringify(prAbort));

      h.disposeAll();
    }

    // (9b) P1-12 正向对照：插件自建的桥接会话在全局改档时仍正确更新 bridgeTier 并撤销排队中的退出
    {
      const setCalls = [];
      let planActive = false;
      const liveAgents = new Map();
      const h = makeHarness({
        planModeSvc: {
          set(agent, on) {
            setCalls.push({ id: agent.session.id, on });
            if (on) { planActive = true; return "committed"; }
            return "queued";
          },
          get() { return { active: planActive }; },
        },
        agentsRegistry: { get: (id) => liveAgents.get(id), list: () => [...liveAgents.values()] },
      });
      plugin.apply(h.ctx, { promptCache: { enabled: false } });
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "light" });

      const ownedSess = { id: "owned-1", cwd: home, delegationDepth: 0 };
      const ownedAgent = { id: "ag-o1", session: ownedSess, steer() {} };
      liveAgents.set("owned-1", ownedAgent);
      h.emit("agent/created", { agent: ownedAgent });
      h.emit("session/event", ownedSess, { type: "turn/start", data: { turn: 1 } });
      h.emit("session/event", ownedSess, { type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "refactor module" }] } });
      ok(setCalls.some((c) => c.id === "owned-1" && c.on === true), "P1-12 正向对照: 插件成功桥接 owned-1");

      // 全局切 off 排队退出，再立刻切 assess 撤销排队退出
      setCalls.length = 0;
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "off" });
      h.emit("session/event", ownedSess, { type: "step/end", data: { turn: 1 } });
      ok(setCalls.some((c) => c.id === "owned-1" && c.on === false), "P1-12 正向对照: 全局切 off 发起退出");
      setCalls.length = 0;
      await h.callRoute("/api/plan-mode/state", "POST", { tier: "assess" });
      h.emit("session/event", ownedSess, { type: "step/end", data: { turn: 1 } });
      ok(setCalls.some((c) => c.id === "owned-1" && c.on === true), "P1-12 正向对照: 插件归属会话在全局改档时正常撤销排队退出");
      h.disposeAll();
    }

    // (9c) P2-9: dispose 后取消全部挂起 defer（nativeEnter / nativeLeave / command / steer），即使宿主 ctx.get("agents") 仍存活
    {
      const planSetCalls = [];
      const cmdCalls = [];
      const steerCalls = [];
      const liveAgents = new Map();
      const h = makeHarness({
        planModeSvc: {
          set(agent, on) { planSetCalls.push({ id: agent.session.id, on }); return "committed"; },
          get() { return { active: false }; },
        },
        commandSvc: {
          execute(agent, line) { cmdCalls.push({ id: agent.session.id, line }); return Promise.resolve({ result: { kind: "success" } }); },
        },
        agentsRegistry: { get: (id) => liveAgents.get(id), list: () => [...liveAgents.values()] },
      });
      plugin.apply(h.ctx, { promptCache: { enabled: false } });

      const sEnter = { id: "disp-enter", cwd: home, delegationDepth: 0 };
      const aEnter = { id: "ag-de", session: sEnter, steer: (m) => steerCalls.push({ id: "disp-enter", m }) };
      liveAgents.set("disp-enter", aEnter);
      h.emit("agent/created", { agent: aEnter });

      // 触发统计累加（用于后续验证 dispose 重置）
      h.sections[0]?.text({ agent: aEnter });
      h.getGuard()?.({ name: "run_code", agent: aEnter, arguments: { code: "await ask_user_question({})", timeoutMs: 1000 } });
      const uq = h.listeners.get("user-questions/request")?.[0];
      uq?.({ agent: aEnter, questions: [{ id: "plan-review", options: [{ id: "ok" }], intent: { kind: "plan-review", approve: "ok" } }] }, () => "next");

      // 先为 sLeave 建立已桥接状态（放行它的进入 defer），再清零计数并一次性排入四类延迟回调后立刻 dispose
      const sLeave = { id: "disp-leave", cwd: home, delegationDepth: 0 };
      const aLeave = { id: "ag-dl", session: sLeave, steer: (m) => steerCalls.push({ id: "disp-leave", m }) };
      liveAgents.set("disp-leave", aLeave);
      h.emit("agent/created", { agent: aLeave });
      await h.callRoute("/api/plan-mode/state?session=disp-leave", "POST", { tier: "light" });
      await sleep(20);
      planSetCalls.length = 0;

      // 1) 排入 deferred nativeEnter（POST tier=light）
      await h.callRoute("/api/plan-mode/state?session=disp-enter", "POST", { tier: "light" });
      // 2) 排入 deferred nativeLeave（POST tier=off）
      await h.callRoute("/api/plan-mode/state?session=disp-leave", "POST", { tier: "off" });
      // 3) 排入命令通道 deferred /plan（nativeEnter command fallback，通过 turn/start 触发直接进入 command defer）
      const sCmd = { id: "disp-cmd", cwd: home, delegationDepth: 0 };
      const aCmd = { id: "ag-dc", session: sCmd, steer: () => {} };
      liveAgents.set("disp-cmd", aCmd);
      h.emit("agent/created", { agent: aCmd });
      const savedPlanMode = h.ctx.planMode;
      h.ctx.planMode = undefined;
      await h.callRoute("/api/plan-mode/state?session=disp-cmd", "POST", { tier: "light" });
      h.emit("session/event", sCmd, { type: "turn/start", data: { turn: 1 } });
      // 4) 排入未桥接兜底的 deferred agent.steer（写工具早于计划文件）
      const sSteer = { id: "disp-steer", cwd: home, delegationDepth: 0 };
      const aSteer = { id: "ag-ds", session: sSteer, steer: (m) => steerCalls.push({ id: "disp-steer", m }) };
      liveAgents.set("disp-steer", aSteer);
      h.emit("agent/created", { agent: aSteer });
      h.ctx.commands = undefined;
      await h.callRoute("/api/plan-mode/state?session=disp-steer", "POST", { tier: "assess" });
      h.emit("session/event", sSteer, { type: "turn/start", data: { turn: 1 } });
      h.emit("session/event", sSteer, { type: "tool/call", data: { turn: 1, callId: "w1", name: "write_file", args: { path: "src/app.js" } } });
      // 恢复服务，模拟宿主在插件停用后依然存活
      h.ctx.planMode = savedPlanMode;
      h.ctx.commands = { execute(agent, line) { cmdCalls.push({ id: agent.session.id, line }); return Promise.resolve({ result: { kind: "success" } }); } };

      // 立即停用插件（在 0ms defer 触发前！）
      h.disposeAll();
      await sleep(40);
      ok(planSetCalls.length === 0 && cmdCalls.length === 0 && steerCalls.length === 0,
        "P2-9: dispose 后宿主 agents 仍存活，挂起的 defer(nativeEnter/nativeLeave/command/steer) 全部被取消且零执行",
        JSON.stringify({ planSetCalls, cmdCalls, steerCalls }));

      // 验证 dispose 重置了所有统计对象，且 ctx.inject(["agents"]) 能延迟回填晚启动的会话
      const h2 = makeHarness({ provideInject: true });
      plugin.apply(h2.ctx, { promptCache: { enabled: false } });
      const stReset = await h2.callRoute("/api/plan-mode/state", "GET");
      const dbg = stReset.body.debug;
      ok(
        dbg.evals === 0 && dbg.hits === 0
          && dbg.gate.turnStart === 0 && dbg.auto.skipped === 0 && dbg.auto.approved === 0
          && dbg.reviewGuard.blocked === 0 && dbg.bridge.service === 0 && dbg.bridge.command === 0
          && dbg.planCheck.at === null,
        "P2-9: dispose 清零 sectionStats/gateStats/autoStats/reviewGuardStats/bridgeStats/lastPlanCheck",
        JSON.stringify(dbg),
      );

      // 模拟晚启动的 agents 服务经 ctx.inject(["agents"], cb) 回调回填已有会话（并过滤 subagent）
      const agentInject = h2.injectCallbacks.find((c) => Array.isArray(c.names) && c.names.length === 1 && c.names[0] === "agents");
      ok(Boolean(agentInject), "P2-9: apply(ctx) 在 ctx.inject 可用时订阅 agents 服务");
      const lateMain = { id: "late-main", cwd: home, delegationDepth: 0 };
      const lateSub = { id: "late-sub", cwd: home, delegationDepth: 0, origin: "subagent" };
      const lateRegistry = {
        list: () => [{ id: "ag-lm", session: lateMain }, { id: "ag-ls", session: lateSub }],
      };
      agentInject?.cb({
        get(n) {
          if (n === "agents") return lateRegistry;
          if (n === "planMode") return { get: () => ({ active: true }), set: () => "committed" };
          return undefined;
        },
      });
      const stLateMain = await h2.callRoute("/api/plan-mode/state?session=late-main", "GET");
      const stLateSub = await h2.callRoute("/api/plan-mode/state?session=late-sub", "GET");
      ok(stLateMain.body.native === true && stLateSub.body.native === false,
        "P2-9: ctx.inject(['agents']) 晚挂载正确回填已有主会话原生状态并过滤子代理",
        JSON.stringify({ main: stLateMain.body.native, sub: stLateSub.body.native }));
      h2.disposeAll();
    }
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
    if (oldHeadless === undefined) delete process.env.DSH_PLAN_MODE_UI_HEADLESS; else process.env.DSH_PLAN_MODE_UI_HEADLESS = oldHeadless;
    rmSync(home, { recursive: true, force: true });
  }
}

if (failed > 0) {
  console.error(`audit13-server FAILED: ${failed} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`audit13-server ALL PASS (${passed} assertions)`);
