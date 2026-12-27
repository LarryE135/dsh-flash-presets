// 第九轮全面审计回归测试：host-auth / plan-paths (UNC & .jsonl) / prompt-cache (所有权移交 & 顺序) /
// acceptance (spill 告警 & 4 反引号围栏) / insights (cua_run_code) / fs-lock / preset-alias / delivery-gate。
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

let failed = 0;
const ok = (cond, msg, detail = "") => {
  if (!cond) {
    failed += 1;
    console.error("FAIL " + msg + (detail ? " :: " + detail : ""));
  } else {
    console.log("PASS " + msg);
  }
};

// 1. host-auth: normalizeHost 拒绝 authority 注入与畸形 Host；readBody 处理预结束流
{
  const ha = await import("../lib/host-auth.js");
  ok(ha.normalizeHost("127.0.0.1:3000@attacker.example", "http:") === "", "host-auth: 拒绝 @ userinfo 注入");
  ok(ha.normalizeHost("localhost:3000/ignored", "http:") === "", "host-auth: 拒绝路径注入");
  ok(ha.normalizeHost("localhost:3000?x=1", "http:") === "", "host-auth: 拒绝 query 注入");
  ok(ha.normalizeHost("bad host:::", "http:") === "", "host-auth: 畸形 Host fail-closed 返回空串");
  ok(ha.normalizeHost("127.0.0.1:80", "http:") === "127.0.0.1", "host-auth: 正常默认端口归一化");
  ok(ha.sameOrigin({ headers: { host: "127.0.0.1:3000@attacker.example", origin: "http://attacker.example" } }, "GET") === false, "host-auth: sameOrigin 拦截 @ authority 绕过");
  const ended = new EventEmitter();
  ended.readableEnded = true;
  const rEnded = await ha.readBody(ended, 1024, 500);
  ok(rEnded.ok === true && rEnded.text === "", "host-auth: readBody 对已结束流立即 resolve");
  const aborted = new EventEmitter();
  aborted.aborted = true;
  const rAborted = await ha.readBody(aborted, 1024, 500);
  ok(rAborted.ok === false && rAborted.aborted === true, "host-auth: readBody 对已中止流立即返回 aborted");
}

// 2. plan-paths: Windows UNC 路径与未压缩 session.v4.jsonl
{
  const pp = await import("../lib/plan-paths.js");
  ok(pp.stripWinExtended("//?/UNC/server/share/repo") === "//server/share/repo", "plan-paths: stripWinExtended 支持 //?/UNC/");
  const uncOut = pp.realpathLoose("//server/share/repo/.plan-mode/plan.md");
  ok(uncOut.startsWith("//server/share/"), "plan-paths: realpathLoose 不把 UNC 路径破坏成本地盘符", uncOut);
  ok(pp.isPlanArtifactPath(".plan-mode/plan.md", "\\\\server\\share\\repo") === true, "plan-paths: UNC 工作区相对路径识别 .plan-mode/plan.md");
  ok(pp.isPlanArtifactPath("\\\\server\\share\\repo\\.plan-mode\\plan.md", "\\\\server\\share\\repo") === true, "plan-paths: UNC 工作区绝对路径识别 .plan-mode/plan.md");
  ok(pp.isPlanArtifactPath("\\\\other\\share\\repo\\.plan-mode\\plan.md", "\\\\server\\share\\repo") === false, "plan-paths: 跨 UNC 共享不误判为计划产物");

  const home = mkdtempSync(join(tmpdir(), "pmui-a9-jsonl-"));
  const oldHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const sdir = join(home, "sessions", "2026-12", "session-plain-1");
    mkdirSync(sdir, { recursive: true });
    writeFileSync(join(sdir, "session.v4.jsonl"), JSON.stringify({ cwd: home, delegationDepth: 2 }) + "\n");
    const insp = pp.createSessionInspector();
    const head = insp.sessionHeader({ id: "plain-1" });
    ok(head && head.cwd === home && head.delegationDepth === 2, "plan-paths: 支持读取未压缩 session.v4.jsonl", JSON.stringify(head));
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
    rmSync(home, { recursive: true, force: true });
  }
}

// 3. prompt-cache: 首挂载 fiber 销毁时所有权移交 + 置尾 order 抬升 + retire 跳过 + sp.context interpolate:false
{
  const pc = await import("../lib/prompt-cache.js");
  ok(pc.isPromptCacheEnabled({ enabled: true }, { DSH_FLASH_PRESETS_PROMPT_CACHE: " OFF " }) === false, "prompt-cache: 环境变量大小写空白归一化");
  const stab = pc.stabilizePlanPromptAssembly({
    sections: [
      { name: "plan:policy", order: 500, text: "POLICY" },
      { name: "custom:late", order: 10500, text: "LATE" },
      { name: "plan-mode:protocol", order: 10211, text: "PROTO" },
      { name: "plan:policy", order: 501, text: "RETIRED", retire: true },
    ],
  }, { relocatePlanPolicy: false });
  const orderOf = (n, retired) => stab.sections.find((s) => s.name === n && !!s.retire === !!retired)?.order;
  ok(orderOf("plan:policy", false) > 10500 && orderOf("plan-mode:protocol", false) > orderOf("plan:policy", false),
    "prompt-cache: 置尾节抬升 order 高于稳定区最大 order（防 DSH 0.3 重排）", JSON.stringify(stab.sections.map((s) => [s.name, s.order, !!s.retire])));
  ok(orderOf("plan:policy", true) === 501, "prompt-cache: retire:true 节保持原地不被迁出");

  // 所有权移交测试
  const registeredContexts = [];
  const sp = {
    layers: {},
    context(spec) {
      registeredContexts.push(spec);
      return () => { const i = registeredContexts.indexOf(spec); if (i >= 0) registeredContexts.splice(i, 1); };
    },
  };
  let h1Count = 0;
  let h2Count = 0;
  const ctx1 = { get: (n) => (n === "systemPrompt" ? sp : undefined), on: () => { h1Count += 1; return () => { h1Count -= 1; }; } };
  const ctx2 = { get: (n) => (n === "systemPrompt" ? sp : undefined), on: () => { h2Count += 1; return () => { h2Count -= 1; }; } };
  const d1 = pc.attachPromptCacheStabilizer(ctx1, { enabled: true });
  const d2 = pc.attachPromptCacheStabilizer(ctx2, { enabled: true });
  ok(h1Count === 1 && h2Count === 0 && registeredContexts.length === 2
    && registeredContexts.some((c) => c.name === "plan:policy")
    && registeredContexts.some((c) => c.name === "plan:status")
    && registeredContexts.every((c) => c.interpolate === false && c.required === true),
    "prompt-cache: 首次挂载在 ctx1 且 sp.context 为 plan:policy 与 plan:status 设置 interpolate:false / required:true");
  d1();
  ok(h1Count === 0 && h2Count === 1 && pc.promptCacheAttached(sp) === true && registeredContexts.length === 2,
    "prompt-cache: ctx1 销毁后监听所有权无缝移交至 ctx2（无僵尸条目）");
  d2();
  ok(h2Count === 0 && pc.promptCacheAttached(sp) === false && registeredContexts.length === 0,
    "prompt-cache: 全部持有者释放后彻底清理");
}

// 4. acceptance & insights: fl_bash exitCode=0 溢出告警不判 blocked；4 反引号围栏；cua_run_code 重声明计数
{
  const acc = await import("../lib/acceptance.js");
  const ins = await import("../lib/insights.js");
  const ev = acc.createEvidence();
  const sess = { id: "s-acc-9" };
  ev.observe({ agent: { session: sess }, callId: "c1", name: "fl_bash" }, {
    isError: false,
    value: { exitCode: 0, timedOut: false, error: "full stdout saved only up to the 64 MB spill cap" },
  });
  ev.commit(sess, { seq: 10, type: "tool/result", data: { callId: "c1" } });
  ok(ev.forSession(sess)?.get(10)?.status === "verified", "acceptance: fl_bash exitCode=0 伴 spill 告警仍判 verified", JSON.stringify(ev.forSession(sess)?.get(10)));

  const events = [
    { seq: 0, type: "turn/start", data: { turn: 1 } },
    { seq: 1, type: "tool/call", data: { callId: "p1", name: "exit_plan_mode", arguments: JSON.stringify({ plan: "# Plan\n````md\n```\n- 运行 `fake`\n```\n````\n## 验收\n- 运行 `npm test`\n" }) } },
    { seq: 2, type: "tool/result", data: { message: { source: { callId: "p1" }, isError: false, content: [{ type: "text", text: "Plan approved — plan mode exited; carry out the plan starting with your next step." }] } } },
    { seq: 3, type: "tool/call", data: { callId: "cua1", name: "cua_run_code", arguments: JSON.stringify({ code: "const x = 1;" }) } },
    { seq: 4, type: "tool/result", data: { message: { source: { callId: "cua1" }, isError: true, content: [{ type: "text", text: "SyntaxError: Identifier 'x' has already been declared" }] } } },
  ];
  const fakeSession = { seq: events.length, snapshotEvents: (lo, hi) => events.slice(lo, hi) };
  const snap = await ins.inspectSession(fakeSession, null);
  ok(snap && snap.acceptance.rows.length === 1 && snap.acceptance.rows[0].label.includes("npm test"),
    "acceptance: 4 反引号围栏内嵌套 3 反引号不提前闭合", JSON.stringify(snap?.acceptance?.rows));
  ok(snap && snap.stats.redeclarations === 1, "insights: cua_run_code 顶层重声明计入 stats.redeclarations", JSON.stringify(snap?.stats));
}

// 5. fs-lock: mergeSessionMap 屏蔽原型键
{
  const fl = await import("../lib/fs-lock.js");
  const mem = new Map();
  const res = fl.mergeSessionMap(new Map([["__proto__", Date.now()], ["ok-1", Date.now()]]), mem, ["constructor", Date.now()], undefined, Date.now(), 60000, 10);
  ok(Object.getPrototypeOf(res) === null && !("__proto__" in res) && !("constructor" in res) && "ok-1" in res,
    "fs-lock: mergeSessionMap 返回 null-prototype 对象并过滤原型危险键");
}

// 6. preset-alias: 用户自定义同名 flash-lean-ptc-v3-lite 时自检仍 ok
{
  const pa = await import("../lib/preset-alias.js");
  const raw = {
    definitions: new Map([
      ["flash-lean-ptc-v3-lite", { id: "flash-lean-ptc-v3-lite" }],
      ["flash-lean-ptc-v3-5", { id: "flash-lean-ptc-v3-5" }],
      ["flash-lean-ptc-v3-5-balance", { id: "flash-lean-ptc-v3-5-balance" }],
    ]),
    resolve: async (id) => {
      if (raw.definitions.has(id)) return raw.definitions.get(id);
      throw new Error("agent-preset/not-found: " + id);
    },
    retain: () => {},
    acquireScope: () => {},
    mount: () => {},
    select: () => {},
  };
  const st = pa.installPresetAliases({ effect: () => {} }, raw, pa.loadAliasMap(), { verbose: false });
  await new Promise((r) => setTimeout(r, 20));
  ok(st.selfCheck === "ok", "preset-alias: 用户自定义 flash-lean-ptc-v3-lite 时自检跳过该项并保持 ok", JSON.stringify(st));
}

// 7. delivery-gate: 跳过 session.header.delegationDepth>0 子代理；steer source.kind='delivery-gate'
{
  const dg = await import("../../../lib/delivery-gate.js");
  const ws = mkdtempSync(join(tmpdir(), "dg-a9-"));
  try {
    writeFileSync(join(ws, "verify.sh"), "#!/bin/sh\necho '/computer-use fail'\nexit 1\n");
    writeFileSync(join(ws, "verify.ps1"), "Write-Output '/computer-use fail'\nexit 1\n");
    let stopFn;
    const fakeCtx = {
      systemPrompt: { section: () => () => {} },
      on: (ev, fn) => { if (ev === "agent/turn-stopping") stopFn = fn; return () => {}; },
      effect: (fn) => fn(),
    };
    dg.apply(fakeCtx, { enabled: true, maxRounds: 1, tailChars: 200 });
    const subSteers = [];
    await stopFn({ agent: { session: { id: "sub-1", cwd: ws, header: { delegationDepth: 1, origin: "subagent" } }, steer(m) { subSteers.push(m); } }, turn: 1 });
    ok(subSteers.length === 0, "delivery-gate: 跳过 session.header.delegationDepth>0 的 DSH 0.3 子代理");
    const mainSteers = [];
    await stopFn({ agent: { session: { id: "main-1", cwd: ws, header: { delegationDepth: 0 } }, steer(m) { mainSteers.push(m); } }, turn: 1 });
    ok(mainSteers.length === 1 && mainSteers[0]?.source?.kind === "delivery-gate",
      "delivery-gate: steer 使用专用 source.kind='delivery-gate' 而非 'user'", JSON.stringify(mainSteers[0]?.source));
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

process.exit(failed === 0 ? 0 : 1);
