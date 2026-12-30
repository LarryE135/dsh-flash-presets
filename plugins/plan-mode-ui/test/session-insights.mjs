import assert from "node:assert/strict";
import { boot } from "./helpers/progress.mjs";
import { inspectSession } from "../lib/insights.js";
import { createEvidence } from "../lib/acceptance.js";
import { markConcurrencySafe } from "../lib/tool-concurrency.js";

const path = "/api/plan-mode/insights";
const presetCompaction = {
  auto: true, thresholdRatio: 0.25, retainTokens: 12000, warnings: ["PRIVATE"],
  sources: { auto: "default", thresholdRatio: "default", retainTokens: "compaction-basic" },
};
const v35Balance = { ...presetCompaction, thresholdRatio: 0.35, retainTokens: 20000 };
const presetCompactionById = { "flash-lean-ptc-v3-5-balance": v35Balance };
const services = {};
const { session, call, fire } = await boot("off", { config: { presetCompaction, presetCompactionById }, services });
const events = [];
const defs = [{ name: "glob", isConcurrencySafe: () => true }, { name: "grep" }, { name: "fl_bash" }];
const scoped = {
  tools: { get: name => name === "run_code" ? { name } : null, selectRoot: () => ({ bindings: () => defs }) },
  ptcRuntime: { programFormat: "scoped-repl" },
  compaction: { config: { auto: true, thresholdRatio: 0.4, retainTokens: 12000, private: "PRIVATE" } },
};
markConcurrencySafe({ get: () => defs[1] }, ["grep"]);
const agent = { session, ctx: { get: key => scoped[key] } };
fire("agent/created", { agent });
session.header = { agentPreset: "flash-lean-ptc-v3-5" };
session.readEvents = async (lo, hi) => events.slice(lo, hi);
session.snapshotEvents = () => assert.fail("must prefer readEvents");
session.seq = 0;
function emit(type, data, extra) {
  const event = { type, data, seq: events.length, time: 10 * events.length, ...extra };
  events.push(event);
  session.seq++;
  fire("session/event", session, event);
  return event;
}
function invoke(name, args, value, root = null, isError = false) {
  const id = "call-" + events.length;
  const spec = { name, arguments: args, rootCallId: root, subCallId: id };
  if (root) emit("tool/ptc-dispatch-start", spec);
  else emit("tool/call", { callId: id, name, arguments: JSON.stringify(args) });
  if (value) fire("tools/result", { agent, name, callId: id, arguments: args }, { isError, value });
  const result = { isError, content: [{ type: "text", text: "PRIVATE output" }] };
  return root ? emit("tool/ptc-dispatch", { ...spec, ...result })
    : emit("tool/result", { message: { source: { callId: id }, ...result } });
}
async function read() {
  const res = await call("GET", path, undefined, session.id);
  assert.equal(res.status, 200);
  assert.equal(res.body.session, session.id);
  assert.doesNotMatch(JSON.stringify(res.body), /PRIVATE/);
  return res.body;
}
assert.equal((await call("GET", path)).status, 400);
assert.equal((await call("GET", path, null, "another")).status, 404);
assert.equal((await call("GET", path, null, session.id, { client: false })).status, 403);
const empty = await read();
assert.equal(empty.usage.cacheRate, null);
assert.equal(empty.runtime.ptcMode, "persistent-in-memory");
assert.equal(empty.runtime.components.promptCache, true);
assert.equal(empty.runtime.components.aliases, null);
assert.equal(empty.runtime.components.deliveryGateEnabled, null);
assert.deepEqual(empty.runtime.tools, { glob: "native", grep: "patched", runCode: true, flBash: true });
assert.equal(empty.runtime.compaction.sources.retainTokens, "compaction-basic");
assert.equal(empty.runtime.compaction.sources.thresholdRatio, "host");
assert.equal(empty.runtime.compaction.thresholdRatio, 0.4);
const originalLive = scoped.compaction.config;
scoped.compaction.config = Object.freeze({ auto: true, thresholdRatio: 0.25, retainRatio: 0.16 });
const ratioOnly = (await read()).runtime.compaction;
assert.equal(ratioOnly.retainRatio, 0.16);
assert.equal(ratioOnly.sources.retainRatio, "host");
assert.equal(ratioOnly.retainTokens, undefined);
scoped.compaction.config = { auto: false };
const partial = (await read()).runtime.compaction;
assert.equal(partial.auto, false);
assert.equal(partial.retainTokens, 12000);
assert.equal(partial.sources.retainTokens, "compaction-basic");
scoped.compaction.config = originalLive;
services.agentPresets = {
  presetForSession: () => "flash-lean-ptc-v3-balance",
  serviceFor: (a, key) => a === agent && key === "compaction" ? { config: presetCompaction } : undefined,
};
const isolated = await read();
assert.equal(isolated.runtime.preset, "flash-lean-ptc-v3-balance");
assert.equal(isolated.runtime.compaction.live, true);
assert.equal(isolated.runtime.compaction.thresholdRatio, 0.25);
assert.equal(isolated.runtime.compaction.sources.thresholdRatio, "default");
// 旧 v3-balance 会话经别名层挂载至 v3.5 balance 后，效率面板按实际挂载的 v3.5 balance 展示 0.35 压缩配置
services.agentPresets.composedPreset = () => "flash-lean-ptc-v3-5-balance";
services.agentPresets.serviceFor = (_, key) => key === "compaction" ? { config: v35Balance } : undefined;
const aliasedBal = await read();
assert.equal(aliasedBal.runtime.preset, "flash-lean-ptc-v3-balance");
assert.equal(aliasedBal.runtime.compaction.thresholdRatio, 0.35);
assert.equal(aliasedBal.runtime.compaction.sources.thresholdRatio, "default");
// 面板设置覆盖（settings.json）透传 source="panel" 至效率快照
const panelOverride = { auto: true, thresholdRatio: 0.55, retainTokens: 40000, sources: { auto: "default", thresholdRatio: "panel", retainTokens: "panel" } };
presetCompactionById["flash-lean-ptc-v3-5-balance"] = panelOverride;
services.agentPresets.serviceFor = (_, key) => key === "compaction" ? { config: { auto: true, thresholdRatio: 0.55, retainTokens: 40000 } } : undefined;
const panelView = await read();
assert.equal(panelView.runtime.compaction.thresholdRatio, 0.55);
assert.equal(panelView.runtime.compaction.sources.thresholdRatio, "panel");
assert.equal(panelView.runtime.compaction.sources.retainTokens, "panel");
presetCompactionById["flash-lean-ptc-v3-5-balance"] = v35Balance;
// P2-13: composedPreset 切到非受管预设（如 standard）时无条件优先 composedPreset，不再回落旧会话头的压缩预设配置
services.agentPresets.composedPreset = () => "standard";
services.agentPresets.serviceFor = (_, key) => key === "compaction" ? { config: { auto: true, thresholdRatio: 0.35, retainTokens: 20000 } } : undefined;
const switchedStandard = await read();
assert.equal(switchedStandard.runtime.compaction.sources.thresholdRatio, "host", "P2-13: composed=standard 不得沿用旧预设来源");
assert.equal(switchedStandard.runtime.compaction.sources.retainTokens, "host");
// P2-13: 用户同名自定义历史预设（definitions.has 返回 true 或抛错）跳过 legacy/alias 映射
services.agentPresets.composedPreset = () => "flash-lean-ptc-v3-balance";
services.agentPresets.definitions = new Map([["flash-lean-ptc-v3-balance", {}]]);
services.agentPresets.serviceFor = (_, key) => key === "compaction" ? { config: { auto: true, thresholdRatio: 0.25, retainTokens: 12000 } } : undefined;
const customLegacy = await read();
assert.equal(customLegacy.runtime.compaction.sources.thresholdRatio, "host", "P2-13: 同名自定义预设不套用 legacy/alias 压缩配置");
services.agentPresets.definitions = { has() { throw new Error("boom"); } };
const throwingDefs = await read();
assert.equal(throwingDefs.runtime.compaction.sources.thresholdRatio, "host", "P2-13: definitions.has 抛错时安全跳过 legacy/alias");
delete services.agentPresets;
// P3-10: origin="subagent" 及宿主 agents.get 权威判空（不复活已销毁本地缓存）
{
  const sub = { id: "sub-origin-1", origin: "subagent", seq: 0, readEvents: async () => [] };
  fire("agent/created", { agent: { session: sub } });
  assert.equal((await call("GET", path, null, sub.id)).status, 404, "P3-10: origin=subagent 被 insights 拒绝");
  services.agents = { get: () => undefined };
  assert.equal((await call("GET", path, null, session.id)).status, 404, "P3-10: agents.get 返回 undefined 时不回退陈旧本地 Map");
  services.agents = { get: (id) => (id === sub.id ? { session: sub } : undefined) };
  assert.equal((await call("GET", path, null, sub.id)).status, 404, "P3-10: agents.get 返回 origin=subagent 时被过滤");
  delete services.agents;
}
{
  const old = await boot("off", { config: { presetCompactionById } });
  old.session.header = { agentPreset: "flash-lean-ptc-v3-balance" };
  old.session.seq = 0;
  old.session.readEvents = async () => [];
  const reply = await old.call("GET", path, null, old.session.id);
  assert.equal(reply.body.runtime?.compaction?.thresholdRatio, 0.35, "旧宿主无 composedPreset 时使用别名目标的压缩配置");
}

emit("assistant/message", { usage: { inputTokens: 900, outputTokens: 900 } });
session.inheritedEventCount = 1;
emit("turn/start", { turn: 1 });
const usage = { inputTokens: 10, cacheReadTokens: 80, cacheWriteTokens: 10, outputTokens: 20, reasoningTokens: 8 };
emit("assistant/message", { usage: { ...usage, totalTokens: 120 }, stream: [{ usage }], message: { content: ["PRIVATE"] } });
emit("assistant/attempt", { usage });
emit("llm/retry", {});
emit("step/end", { turn: 1, step: 1 });
emit("compaction/start", { compactionId: "1" });
emit("compaction/summary", { compactionId: "1", usage, summary: "PRIVATE" });
emit("compaction/end", { compactionId: "1", usage });
emit("compaction/end", { compactionId: "2", error: "PRIVATE" });
emit("tool/call", { name: "run_code", callId: "a", arguments: '{"code":"PRIVATE"}' });
invoke("read", { file_path: "PRIVATE" }, null, "a");
invoke("grep", {}, null, "a", true);
const outer = emit("tool/result", { message: { source: { callId: "a" }, isError: false } });
emit("compaction/prune", { shadowedSeqs: [outer.seq] });
emit("compaction/prune", { shadowedSeqs: [outer.seq] });
emit("tool/result", outer.data, { surfaceOp: { op: "replace" } });
invoke("read", { file_path: "PRIVATE", offset: 30 });
assert.equal((await read()).stats.rereads, 0);
invoke("read", { file_path: "PRIVATE", offset: 1 });
const first = await read();
assert.deepEqual(first.usage, { reported: 2, missing: 0, input: 20, output: 40, total: 240, cacheRead: 160, cacheWrite: 20, cacheRate: 0.8 });
assert.deepEqual(first.stats, {
  steps: 1, retries: 1, compactions: 1, compactionErrors: 1, prunes: 1, rereads: 1,
  repeatReads: 1, postCompactionReads: 0,
  calls: 3, timed: 3, toolMs: 70, failures: 0, ptcRuns: 1, ptcActions: 2,
  ptcFailures: 1, repeatedFailures: 0, redeclarations: 0, ptcResetPairs: 0,
});
assert.deepEqual(await read(), first, "手动刷新不累加");
{
  const reset = (name, kind = "ptc-mode") => ({
    type: "user/message", data: { source: { kind }, content: [{ type: "text",
      text: "<system-reminder>\nThis session has a fresh persistent PTC environment for `" + name + "`. PRIVATE",
    }] },
  });
  const a = reset("run_code"), b = reset("cua_run_code");
  // Include a cross-page pair, one in reverse order, an intervening event,
  // user-supplied lookalikes, repeated names and unrelated PTC messages.
  const messages = [...Array(255).fill({ type: "step/end" }), b, a, a, b, a, { type: "turn/start" }, b,
    reset("run_code", "user"), b, b, reset("other"), a, a];
  const snapshot = JSON.stringify(messages);
  const result = await inspectSession({ seq: messages.length, readEvents: (lo, hi) =>
    messages.slice(lo, hi).map((event, i) => ({ ...event, seq: lo + i })) });
  assert.equal(result.stats.ptcResetPairs, 2);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.equal(JSON.stringify(messages), snapshot);
}
for (const variable of ["x", "y"]) {
  emit("tool/call", { name: "run_code", callId: variable, arguments: "{}" });
  emit("tool/result", { message: { toolCallId: variable, isError: true,
    content: [{ type: "text", text: "Identifier '" + variable + "' has already been declared" }] } });
}
emit("assistant/message", {});
emit("assistant/message", { usage: { inputTokens: 0, outputTokens: 5 } });
const second = await read();
assert.equal(second.usage.cacheRate, null);
assert.equal(second.usage.missing, 1);
assert.equal(second.stats.redeclarations, 2);
assert.equal(second.stats.repeatedFailures, 1);
emit("compaction/summary", { compactionId: "3", usage });
invoke("read", { file_path: "PRIVATE", offset: 30 });
invoke("read", { file_path: "PRIVATE", offset: 30 });
for (let i = 0; i < 3; i++) invoke("glob", {});
invoke("read", { file_path: "PRIVATE" });
assert.equal((await read()).stats.postCompactionReads, 1, "摘要后每个位置只计一次，超出四次操作窗口不计");

// #144 子标题继承验收范围。内层标题再次出现“测试”不能缩短父级范围。
const groupedPlan = [
  "## 验收标准", "- 文件能打开", "### Windows", "- 运行 `npm test`",
  "#### 测试", "- 检查日志", "### Linux", "~~~", "## 备注", "- PRIVATE", "~~~", "- 核对输出",
  "## 备注", "- 记录耗时", "### Verification", "- 复核", "# 归档", "- 其它内容",
].join("\n");
invoke("exit_plan_mode", { plan: groupedPlan }, { approved: true });
invoke("bash", { command: "npm test" }, { exitCode: 1, timedOut: false });
const grouped = (await read()).acceptance;
assert.deepEqual(grouped.rows.map(r => r.label), ["文件能打开", "运行 `npm test`", "检查日志", "核对输出", "复核"]);
assert.equal(grouped.rows[1].status, "failed");
assert.equal(grouped.rows[1].exitCode, 1);
assert.equal(grouped.truncated, false);
// R9/R10/R11 回归：进入验收区后锚定最外层验收标题层级，嵌套同词子标题后的并列子标题、空子标题、重入与非标题井号不得截断。
{
  const siblingCases = [
    ["## 验收\n- a\n### 验证步骤\n- b\n### Windows\n- c\n## 总结\n- d", ["a", "b", "c"]],
    ["## Tests\n- a\n### validation\n- b\n### Mac\n- c\n## Later\n- d", ["a", "b", "c"]],
    ["## Tests\n- a\n###\n- b\n##\n- c", ["a", "b"]],
    ["## Tests\n- a\n##notheading\n- b\n## End\n- c", ["a", "b"]],
    ["## 验收\n### 验证\n- a\n### 其他\n- b\n## 备注\n- c\n### 测试\n- d\n#### 补充\n- e\n## 尾声\n- f", ["a", "b", "d", "e"]],
    ["  ### acceptance\r\n1. one\r\n#### test\r\n2. two\r\n#### misc\r\n3. three\r\n###\r\n- four", ["one", "two", "three"]],
  ];
  for (const [md, want] of siblingCases) {
    emit("turn/start", { turn: 99 });
    invoke("exit_plan_mode", { plan: md }, { approved: true });
    assert.deepEqual((await read()).acceptance.rows.map(r => r.label), want, "外层锚定回归失败: " + md.split(/\r?\n/)[0]);
  }
  emit("turn/start", { turn: 100 });
  invoke("exit_plan_mode", { plan: groupedPlan }, { approved: true });
}
emit("turn/start", { turn: 2 });
invoke("exit_plan_mode", { plan: "# PRIVATE\n- PRIVATE" }, { approved: false });
emit("plan/mode", { active: false });
assert.equal((await read()).acceptance.source, "none");
const plan = "# 一次发布\n1. 不作验收\n## 验收标准\n- [x] `npm test`\n- 核对页面\n- 运行 `npm run lint`\n- `pnpm build`\n- `npm test` 且发布成功\n```\n- PRIVATE\n```";
emit("tool/call", { name: "run_code", callId: "plan" });
invoke("exit_plan_mode", { plan }, { approved: true }, "plan");
emit("tool/result", { message: { toolCallId: "plan", isError: false } });
emit("plan/mode", { active: false });
emit("todo/write", { todos: [{ content: "核对页面", status: "completed" }] });
emit("tool/call", { name: "run_code", callId: "run" });
invoke("fl_bash", { command: "npm test" }, { exitCode: 0, timedOut: false, stdout: "PRIVATE" }, "run");
emit("tool/result", { message: { toolCallId: "run", isError: false } });
invoke("bash", { command: "npm run lint" }, { exitCode: 1, timedOut: false });
invoke("pwsh", { command: "pnpm build" }, { exitCode: 0, timedOut: true });
const checks = (await read()).acceptance;
assert.equal(checks.source, "plan");
assert.deepEqual(checks.rows.map(r => r.status), ["verified", "claimed", "failed", "blocked", "unchecked"]);
assert.equal(checks.rows[0].exitCode, 0);
assert.equal(checks.rows[0].tool, "fl_bash");
emit("tool/call", { name: "bash", callId: "old", arguments: { command: "npm test" } });
assert.equal((await read()).acceptance.rows[0].status, "unchecked", "重新执行期间撤回旧结论");
invoke("fl_bash", { command: "npm test" }, { exitCode: 2, timedOut: false });
fire("tools/result", { agent, name: "bash", callId: "old" }, { isError: false, value: { exitCode: 0, timedOut: false } });
emit("tool/result", { message: { toolCallId: "old", isError: false } });
assert.equal((await read()).acceptance.rows[0].status, "failed", "旧调用晚返回不覆盖新结果");
emit("tool/call", { name: "bash", callId: "denied", arguments: { command: "npm test" } });
emit("tool/result", { message: { toolCallId: "denied", isError: true }, error: { code: "APPROVAL_REJECTED" } });
assert.equal((await read()).acceptance.rows[0].status, "blocked");
invoke("bash", { command: "npm test" }, null);
assert.equal((await read()).acceptance.rows[0].status, "unchecked", "没有真实退出码时不得沿用上次通过");
emit("turn/start", { turn: 3 });
assert.equal((await read()).acceptance.source, "none");
emit("todo/write", { todos: [{ content: "核对页面", status: "completed" }, { content: "核对页面", status: "pending" }] });
assert.deepEqual((await read()).acceptance.rows.map(r => r.status), ["claimed", "unchecked"]);
emit("todo/write", { todos: [{ content: "核对页面", status: "completed" }] });
assert.equal((await read()).acceptance.source, "todos");
assert.equal((await read()).acceptance.rows[0].status, "claimed");
emit("tool/call", { name: "bash", callId: "premature", arguments: { command: "npm test" } });
emit("tool/call", { name: "exit_plan_mode", callId: "review", arguments: { plan: "# 验收\n- `npm test`" } });
emit("tool/result", { message: { toolCallId: "review", isError: false, content: [{
  type: "text", text: "Plan approved — plan mode exited; carry out the plan starting with your next step.",
}] } });
fire("tools/result", { agent, name: "bash", callId: "premature" }, { isError: false, value: { exitCode: 0, timedOut: false } });
emit("tool/result", { message: { toolCallId: "premature", isError: false } });
assert.equal((await read()).acceptance.rows[0].status, "unchecked", "批准前发起的调用不算验收");
invoke("bash", { command: "npm test" }, { exitCode: 0, timedOut: false });
assert.equal((await read()).acceptance.rows[0].status, "verified");
const cold = { seq: events.length, snapshotEvents: (lo, hi) => events.slice(lo, hi) };
const replay = await inspectSession(cold);
assert.equal(replay.stats.ptcActions, 4);
assert.equal(replay.acceptance.source, "plan");
assert.equal(replay.acceptance.rows[0].status, "unchecked", "宿主重启后不能从正文推断命令通过");
let release;
session.readEvents = () => new Promise(resolve => { release = resolve; });
const pending = call("GET", path, null, session.id);
fire("agent/disposed", { agent });
release(events.slice(1));
assert.equal((await pending).status, 404, "读取期间销毁会话，丢弃旧响应");
assert.equal((await call("GET", path, null, session.id)).status, 404);
const large = await inspectSession({
  seq: 21000, readEvents(lo, hi) {
    assert.ok(hi - lo <= 256 && lo >= 1000);
    return Array.from({ length: hi - lo }, (_, i) => ({ seq: lo + i, type: "step/end" }));
  },
});
assert.equal(large.partial, true);
assert.equal(large.stats.steps, 20000);
const facts = createEvidence();
const other = { id: session.id };
for (let seq = 1; seq <= 257; seq++) {
  facts.observe({ name: "fl_bash", agent, callId: String(seq) }, { isError: false, value: { exitCode: 0, timedOut: false } });
  facts.commit(session, { seq, type: "tool/result", data: { message: { toolCallId: String(seq) } } });
}
assert.equal(facts.forSession(other), undefined, "同名新会话不复用退出码");
assert.equal(facts.forSession(session).size, 256);
assert.equal(facts.forSession(session).has(1), false);
facts.forget(session);
assert.equal(facts.forSession(session), undefined);

// P3-10: acceptance evidence 忽略 origin="subagent"
{
  const subOrig = { id: "acc-sub-orig", origin: "subagent" };
  facts.observe({ name: "fl_bash", agent: { session: subOrig }, callId: "s1" }, { isError: false, value: { exitCode: 0, timedOut: false } });
  facts.commit(subOrig, { seq: 1, type: "tool/result", data: { message: { toolCallId: "s1" } } });
  assert.equal(facts.forSession(subOrig), undefined, "P3-10: acceptance 跳过 origin=subagent");
}

// P2-11: H1 标题含 test/验证/验收不得锁死后续非验收 H2+ 章节，同时保留单段 # 验收 与 #144 子标题规则
{
  const approvedMsg = [{ type: "text", text: "Plan approved — plan mode exited; carry out the plan starting with your next step." }];
  const parsePlan = async (plan) => {
    const evs = [
      { seq: 0, type: "turn/start", data: { turn: 1 } },
      { seq: 1, type: "tool/call", data: { callId: "ep", name: "exit_plan_mode", arguments: JSON.stringify({ plan }) } },
      { seq: 2, type: "tool/result", data: { message: { toolCallId: "ep", isError: false, content: approvedMsg } } },
    ];
    return (await inspectSession({ seq: evs.length, readEvents: (lo, hi) => evs.slice(lo, hi) })).acceptance;
  };
  const withSubVerify = await parsePlan([
    "# Fix unit test timeout",
    "- Intro note",
    "## Background",
    "- Old timeout was 5s",
    "## Implementation",
    "- Raise timeout to 30s",
    "## Verification",
    "- `npm test`",
  ].join("\n"));
  assert.deepEqual(withSubVerify.rows.map(r => r.label), ["`npm test`"], "P2-11: H1 含 test 不污染后续 H2 章节");

  const withBoxesOnly = await parsePlan([
    "# Fix unit test timeout",
    "- Intro note",
    "## Background",
    "- Old timeout was 5s",
    "## Tasks",
    "- [ ] Run `npm test`",
  ].join("\n"));
  assert.deepEqual(withBoxesOnly.rows.map(r => r.label), ["Run `npm test`"], "P2-11: 出现非验收 H2 后丢弃 topChecks，回退任务框");

  const noAcceptanceSub = await parsePlan([
    "# Fix unit test timeout",
    "## Background",
    "- Old timeout was 5s",
    "## Implementation",
    "- Raise timeout to 30s",
  ].join("\n"));
  assert.deepEqual(noAcceptanceSub.rows.map(r => r.label), ["Old timeout was 5s", "Raise timeout to 30s"], "P2-11: 无验收 H2 与任务框时回退普通步骤");

  const singleH1 = await parsePlan("# 验收\n- `npm test`\n- 核对日志");
  assert.deepEqual(singleH1.rows.map(r => r.label), ["`npm test`", "核对日志"], "P2-11: 单段 H1 验收继续保留");
}

// P3-9: cua_run_code 完整计入 ptcRuns / ptcActions 且不占用外层 action 计数
{
  const cuaEvents = [
    { seq: 0, type: "turn/start", data: { turn: 1 } },
    { seq: 1, type: "tool/call", time: 10, data: { callId: "cua1", name: "cua_run_code", arguments: "{}" } },
    { seq: 2, type: "tool/ptc-dispatch-start", time: 15, data: { rootCallId: "cua1", subCallId: "sub1", name: "read", arguments: { path: "f.js", offset: 1 } } },
    { seq: 3, type: "tool/ptc-dispatch", time: 20, data: { rootCallId: "cua1", subCallId: "sub1", isError: false, content: [] } },
    { seq: 4, type: "tool/ptc-dispatch-start", time: 25, data: { rootCallId: "cua1", subCallId: "sub2", name: "click", arguments: {} } },
    { seq: 5, type: "tool/ptc-dispatch", time: 30, data: { rootCallId: "cua1", subCallId: "sub2", isError: false, content: [] } },
    { seq: 6, type: "tool/result", time: 40, data: { message: { toolCallId: "cua1", isError: false, content: [] } } },
  ];
  const cuaRep = await inspectSession({ seq: cuaEvents.length, readEvents: (lo, hi) => cuaEvents.slice(lo, hi) });
  assert.equal(cuaRep.stats.ptcRuns, 1, "P3-9: cua_run_code 计入 ptcRuns");
  assert.equal(cuaRep.stats.ptcActions, 2, "P3-9: cua_run_code 子派发计入 ptcActions");
}
console.log("✓ 会话快照、运行来源、PTC/裁切去重、验收证据与跨会话隔离");
