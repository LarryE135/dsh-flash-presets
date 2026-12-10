// 组合自检：探针判定（健康/失效）、日志措辞、异常不抛
import { scheduleCompositionCheck, headerPresetOf, __internals } from "../lib/composition-check.js";

let failed = 0;
function eq(name, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) { console.error("✗ " + name + "\n  got  " + a + "\n  want " + b); failed += 1; }
  else console.log("✓ " + name);
}
function ok(name, cond) { eq(name, Boolean(cond), true); }

// 捕获日志：模块在调用时才读 console，替换即可
function capture(fn) {
  const lines = [];
  const info = console.info, error = console.error;
  console.info = (...a) => lines.push("I " + a.join(" "));
  console.error = (...a) => lines.push("E " + a.join(" "));
  try { fn(); } finally { console.info = info; console.error = error; }
  return lines;
}

const GLOBALS = ["export", "feedback", "permission"];   // 事故现场只剩 profile 全局命令

function fakeChild(opts) {
  const sel = { calls: [] };
  return {
    sel,
    get(name) { return this[name]; },
    agents: { list: () => opts.agents },
    commands: { list: (agent) => (opts.commands(agent) || []).map((name) => ({ name })) },
    tools: { selectExecutor: (agent) => { if (opts.executorOk(agent)) return { ok: true }; throw new Error("The selected tool executor is unavailable."); } },
    agentPresets: { select: (agent, id) => { sel.calls.push([agent.session.id, id]); return Promise.resolve(id); } }
  };
}
const agentOf = (id) => ({ session: { id } });
const cfg = (over) => Object.assign({ expect: ["compact"], intervalMs: 120000, heal: false }, over);
const state = () => ({ warned: new Map(), healed: new Set(), lastHealthy: 0, lastTotal: 0 });

// ① 健康：命令齐、执行器在 → 不报警
{
  const child = fakeChild({
    agents: [agentOf("session-ok")],
    commands: () => ["compact", "plan", "goal", ...GLOBALS],
    executorOk: () => true
  });
  const st = state();
  const lines = capture(() => __internals.scan(child, cfg(), st));
  eq("健康会话不报警", lines.filter((l) => l.startsWith("E ")), []);
  eq("健康计数", st.lastHealthy, 1);
}

// ② 失效：只剩全局命令 + 执行器抛错 → 一条 error，且提到缺什么
{
  const child = fakeChild({ agents: [agentOf("session-93749935-4429-4d93-bbde")], commands: () => GLOBALS, executorOk: () => false });
  const st = state();
  const lines = capture(() => __internals.scan(child, cfg(), st));
  eq("失效会话报警一次", lines.filter((l) => l.startsWith("E ")).length, 1);
  ok("报警提到缺 compact", lines[0].includes("缺 compact"));
  ok("报警提到执行器不可用", lines[0].includes("工具执行器不可用"));
  ok("报警给出处置", lines[0].includes("重启 dsh"));
  // 第二轮不重复刷屏
  const again = capture(() => __internals.scan(child, cfg(), st));
  eq("同一会话不重复刷屏", again.filter((l) => l.startsWith("E ")), []);
}

// ③ 只有执行器缺、命令齐 → 也算失效（最容易漏的一种）
{
  const child = fakeChild({ agents: [agentOf("session-x")], commands: () => ["compact", "plan", ...GLOBALS], executorOk: () => false });
  const st = state();
  const lines = capture(() => __internals.scan(child, cfg(), st));
  eq("缺执行器也报警", lines.filter((l) => l.startsWith("E ")).length, 1);
  ok("只说执行器", lines[0].includes("工具执行器不可用") && !lines[0].includes("缺 compact"));
}

// ④ heal 开：会话不存在 → 拿不到 preset id，降级为「请重启」，且绝不抛
{
  const child = fakeChild({ agents: [agentOf("session-does-not-exist")], commands: () => GLOBALS, executorOk: () => false });
  const st = state();
  const lines = capture(() => __internals.scan(child, cfg({ heal: true }), st));
  eq("heal 分支只报一次", lines.filter((l) => l.startsWith("E ")).length, 1);
  ok("heal 降级提示重启", lines[0].includes("重启 dsh"));
  eq("没有真的调 select", child.sel.calls, []);
}

// ⑤ 探针容错：服务缺失 / list 抛错 / agent 没有 id → 一律静默返回
{
  const st = state();
  capture(() => __internals.scan({ get: () => undefined }, cfg(), st));
  capture(() => __internals.scan({ agents: { list: () => { throw new Error("boom"); } }, commands: { list: () => [] } }, cfg(), st));
  const noId = { agents: { list: () => [{}] }, commands: { list: () => [{ name: "compact" }] } };
  const lines = capture(() => __internals.scan(noId, cfg(), st));
  eq("没有 id 的 agent 不参与判定", lines.filter((l) => l.startsWith("E ")), []);
  eq("没有 id 的 agent 不计健康", st.lastHealthy, 0);
}

// ⑥ expect 解析：不配 = null（自适应，#67）；字符串逗号分隔；数组；空串当没配
eq("默认 expect = 自适应", __internals.parseExpect(undefined), null);
eq("自定义 expect", __internals.parseExpect("compact, plan ,goal"), ["compact", "plan", "goal"]);
eq("数组 expect", __internals.parseExpect(["goal", " compact ", "goal"]), ["goal", "compact"]);
eq("空串 = 自适应", __internals.parseExpect("  "), null);
{
  process.env.DSH_FLASH_PRESETS_SELFCHECK_EXPECT = "goal";
  eq("环境变量算显式声明", __internals.parseExpect(undefined), ["goal"]);
  delete process.env.DSH_FLASH_PRESETS_SELFCHECK_EXPECT;
}

// ⑦ sessionIdOf：session.id / session.sessionId / agent.id 三种都认
eq("session.id", __internals.sessionIdOf({ session: { id: "a" } }), "a");
eq("session.sessionId", __internals.sessionIdOf({ session: { sessionId: "b" } }), "b");
eq("agent.id 兜底", __internals.sessionIdOf({ id: "c" }), "c");
eq("null 安全", __internals.sessionIdOf(null), null);

// ⑧ 默认关闭：环境变量置 0 时不 inject（也不抛）
{
  process.env.DSH_FLASH_PRESETS_SELFCHECK = "0";
  let injected = false;
  const lines = capture(() => scheduleCompositionCheck({ inject: () => { injected = true; } }, {}));
  delete process.env.DSH_FLASH_PRESETS_SELFCHECK;
  eq("开关关闭时不 inject", injected, false);
  ok("关闭会说明原因", lines[0].includes("未启用"));
}

// ⑨ 坏 header 不抛：不存在的会话 id
eq("不存在的会话拿不到 preset", headerPresetOf("session-nope-0000"), null);
eq("null id 安全", headerPresetOf(null), null);

// ⑩ heal 成功路径（真读磁盘首帧 + 真调 select）：用临时 DSH_HOME 造一条会话
{
  const { mkdirSync, writeFileSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { zstdCompressSync } = await import("node:zlib");

  const home = mkdtempSync(join(tmpdir(), "dsh-selfcheck-"));
  const sid = "session-heal-success";
  const dir = join(home, "sessions", "--tmp-x--", sid);
  mkdirSync(dir, { recursive: true });
  const header = JSON.stringify({ type: "session", version: 4, id: sid, agentPreset: "flash-lean-ptc-v3" });
  const second = JSON.stringify({ type: "permission/preset", seq: 0, data: { preset: "danger-full-access" } });
  writeFileSync(join(dir, "session.v4.jsonl.zstd"),
    Buffer.concat([zstdCompressSync(Buffer.from(header + "\n", "utf8")), zstdCompressSync(Buffer.from(second + "\n", "utf8"))]));

  const before = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    eq("首帧能读出 preset", headerPresetOf(sid), "flash-lean-ptc-v3");
    let healed = false;
    const child = fakeChild({
      agents: [agentOf(sid)],
      commands: () => (healed ? ["compact", "plan", "goal", ...GLOBALS] : GLOBALS),
      executorOk: () => healed
    });
    child.agentPresets.select = (agent, id) => { healed = true; child.sel.calls.push([agent.session.id, id]); return Promise.resolve(id); };
    const st = state();
    const lines = capture(() => __internals.scan(child, cfg({ heal: true }), st));
    await new Promise((r) => setTimeout(r, 30));   // heal 是 promise 链路，等一拍
    eq("heal 用首帧里的 preset", child.sel.calls, [[sid, "flash-lean-ptc-v3"]]);
    eq("heal 期间不重复报警", lines.filter((l) => l.startsWith("E ")), []);
  } finally {
    if (before === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = before;
    try { rmSync(home, { recursive: true, force: true }); } catch (e) {}
  }
}

// ⑪ #67 回归：compact 被上游禁用（web profile 的 command-compact disabled:true）的 profile
//    · 自适应（不配 expect）下：从来没有 compact 的会话永不报警，多轮扫描也不报
//    · 基线里有的命令后来没了 → 照报（热重载事故仍能抓到）
//    · 执行器丢了 → 无论有没有基线都报；且不拿残缺命令层建基线
//    · 同一情况多轮只报一次；跨 start（插件重载）也只报一次；签名变了再报
//    · 一轮里多于 3 个会话坏了 → 合并成一条
{
  const auto = cfg({ expect: null });
  const WEB = ["goal", "plan", ...GLOBALS];   // 没有 compact
  const child = fakeChild({ agents: [agentOf("s-web-1"), agentOf("s-web-2")], commands: () => WEB, executorOk: () => true });
  const st = state();
  const lines = [];
  for (let round = 0; round < 5; round += 1) lines.push(...capture(() => __internals.scan(child, auto, st)));
  eq("#67 compact 被禁用：5 轮扫描 0 条报警", lines.filter((l) => l.startsWith("E ")), []);
  eq("#67 compact 被禁用：会话计为健康", st.lastHealthy, 2);
  eq("#67 基线只含实际存在的候选", st.baseline.get("s-web-1"), ["goal"]);

  // 同样的 profile，显式声明 expect=compact 仍按用户声明严格检查（不默默放过）
  const st2 = state();
  const strict = capture(() => __internals.scan(child, cfg({ expect: ["compact"] }), st2));
  eq("显式 expect 仍严格", strict.filter((l) => l.startsWith("E ")).length, 2);
}
{
  const auto = cfg({ expect: null });
  let alive = true;
  const child = fakeChild({
    agents: [agentOf("s-reload")],
    commands: () => (alive ? ["compact", "goal", "plan", ...GLOBALS] : GLOBALS),
    executorOk: () => alive
  });
  const st = state();
  eq("事故前健康", capture(() => __internals.scan(child, auto, st)).filter((l) => l.startsWith("E ")), []);
  alive = false;
  const hit = capture(() => __internals.scan(child, auto, st)).filter((l) => l.startsWith("E "));
  eq("热重载事故：报一次", hit.length, 1);
  ok("热重载事故：说出缺 compact/goal", hit[0].includes("缺 compact/goal") && hit[0].includes("工具执行器不可用"));
  const again = [];
  for (let round = 0; round < 4; round += 1) again.push(...capture(() => __internals.scan(child, auto, st)));
  eq("热重载事故：后续轮次不刷屏", again.filter((l) => l.startsWith("E ")), []);
}
{
  // 只有命令层缺（执行器还在）：基线里有 compact、后来没了
  const auto = cfg({ expect: null });
  let hasCompact = true;
  const child = fakeChild({ agents: [agentOf("s-cmd")], commands: () => (hasCompact ? ["compact", ...GLOBALS] : GLOBALS), executorOk: () => true });
  const st = state();
  capture(() => __internals.scan(child, auto, st));
  hasCompact = false;
  const hit = capture(() => __internals.scan(child, auto, st)).filter((l) => l.startsWith("E "));
  eq("基线命令消失：报警", hit.length, 1);
  ok("基线命令消失：只说缺 compact", hit[0].includes("缺 compact") && !hit[0].includes("goal") && !hit[0].includes("执行器不可用"));
}
{
  // 首次扫到时执行器已经丢了：照报，但不拿残缺命令层建基线
  const auto = cfg({ expect: null });
  let alive = false;
  const child = fakeChild({ agents: [agentOf("s-born-broken")], commands: () => (alive ? ["compact", ...GLOBALS] : GLOBALS), executorOk: () => alive });
  const st = state();
  const hit = capture(() => __internals.scan(child, auto, st)).filter((l) => l.startsWith("E "));
  eq("首扫即坏：执行器探针照报", hit.length, 1);
  eq("首扫即坏：不建基线", st.baseline.has("s-born-broken"), false);
  alive = true;
  capture(() => __internals.scan(child, auto, st));
  eq("恢复后才建基线", st.baseline.get("s-born-broken"), ["compact"]);
}
{
  // 签名变了再报一次
  const st = state();
  let mode = "goal-only";
  const child = fakeChild({ agents: [agentOf("s-sig")], commands: () => (mode === "goal-only" ? GLOBALS.concat(["compact"]) : GLOBALS), executorOk: () => mode === "goal-only" });
  const strict = cfg({ expect: ["compact", "goal"] });
  eq("签名①报一次", capture(() => __internals.scan(child, strict, st)).filter((l) => l.startsWith("E ")).length, 1);
  eq("签名①不重复", capture(() => __internals.scan(child, strict, st)).filter((l) => l.startsWith("E ")).length, 0);
  mode = "all";
  eq("签名变了再报", capture(() => __internals.scan(child, strict, st)).filter((l) => l.startsWith("E ")).length, 1);
}
{
  // 多于 3 个会话 → 合并成一条
  const ids = ["a1", "a2", "a3", "a4", "a5"].map(agentOf);
  const child = fakeChild({ agents: ids, commands: () => GLOBALS, executorOk: () => false });
  const lines = capture(() => __internals.scan(child, cfg({ expect: null }), state())).filter((l) => l.startsWith("E "));
  eq("5 个坏会话合并为 1 条", lines.length, 1);
  ok("汇总写明个数", lines[0].includes("5 个会话"));
}
{
  // 跨 start（插件重载 / inject 回调重跑）共享进程级状态：同一会话不因重启自检而重报
  const g = Symbol.for("dsh-flash-presets.composition-check.v2");
  const saved = globalThis[g];
  try {
    delete globalThis[g];
    const a = __internals.sharedState();
    const b = __internals.sharedState();
    ok("进程级状态是同一个对象", a === b);
    const child = fakeChild({ agents: [agentOf("s-shared")], commands: () => GLOBALS, executorOk: () => false });
    const first = capture(() => __internals.scan(child, cfg({ expect: null }), a)).filter((l) => l.startsWith("E "));
    const second = capture(() => __internals.scan(child, cfg({ expect: null }), __internals.sharedState())).filter((l) => l.startsWith("E "));
    eq("重载前报一次", first.length, 1);
    eq("重载后不重报", second.length, 0);
  } finally {
    if (saved === undefined) delete globalThis[g]; else globalThis[g] = saved;
  }
}
{
  // scheduleCompositionCheck：不配 expect 时启动日志写自适应，不再写「期望命令 compact」
  let started = null;
  const fake = { inject: (_deps, fn) => { started = fn; } };
  capture(() => scheduleCompositionCheck(fake, {}));
  const child = { agents: { list: () => [] }, commands: { list: () => [] }, effect: (fn) => { const d = fn(); if (typeof d === "function") d(); } };
  const lines = capture(() => started(child));
  ok("启动日志写自适应", lines.some((l) => l.includes("自适应")) && !lines.some((l) => l.includes("期望命令 compact，")));
}

{
  // Audit 8：自愈优先用 agentPresets.presetForSession(session)，遇 agent-preset/locked 时走 recompose 降级恢复
  const st = state();
  let recomposeCalls = [];
  const ag = {
    ...agentOf("s-locked-recompose"),
    ctx: { id: "agent-ctx" },
  };
  const child = {
    ...fakeChild({ agents: [ag], commands: () => GLOBALS, executorOk: () => false }),
    agentPresets: {
      presetForSession: () => "flash-lean-ptc-v3",
      select: async () => { const e = new Error("locked"); e.code = "agent-preset/locked"; throw e; },
      recompose: async (ctx, preset) => { recomposeCalls.push({ ctx, preset }); },
    },
  };
  capture(() => __internals.scan(child, cfg({ expect: ["compact"], heal: true }), st));
  await new Promise((r) => setTimeout(r, 20));
  eq("Audit 8：select 报 agent-preset/locked 时走 recompose 重挂", recomposeCalls.length, 1);
  eq("Audit 8：recompose 收到 presetForSession 返回的预设 id", recomposeCalls[0]?.preset, "flash-lean-ptc-v3");
}

if (failed > 0) { console.error("\n" + failed + " 项失败"); process.exit(1); }
console.log("\ncomposition-check: 全部通过");
