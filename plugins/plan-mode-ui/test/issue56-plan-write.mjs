// #56 回归测试：
// 1. 规划阶段写/更新计划产物本身（.plan-mode/plan.md、Windows 反斜杠路径、绝对路径、PTC 嵌套调用、
//    覆盖上一轮旧计划文件、EVIDENCE.md / P0-EXEC.yml / P1-TARGETS.yml / CONVENTIONS.md）不得误触发 PLAN FIRST；
// 2. 路径穿越（.plan-mode/../src/app.js）、子目录同名（src/.plan-mode/plan.md）、删除计划、混合 apply_patch
//    及业务文件写入仍必须触发 PLAN FIRST，且纠偏文案要求结束本步（不再写 "then carry on with the task"）；
// 3. full + scope=auto/always 在第 2 回合需要重规划时仍桥接原生计划评审卡，不得静默退回自动执行跳过用户审批。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, symlinkSync } from "node:fs";
import { createSessionInspector } from "../lib/plan-paths.js";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pmo-i56-"));
const tmpHome = join(root, "home");
const tmpCwd = join(root, "cwd");
mkdirSync(join(tmpHome, "plan-mode-ui"), { recursive: true });
mkdirSync(tmpCwd, { recursive: true });
const cleanup = () => rmSync(root, { recursive: true, force: true });
process.on("exit", cleanup);

const rows = [];
const check = (name, ok, detail) => rows.push({
  name, pass: !!ok, detail: detail === undefined ? "" : String(detail).replace(/\s+/g, " ").slice(0, 80)
});
const tick = () => new Promise((r) => setTimeout(r, 0));

let seq = 0;
async function boot({ tier = "full", scope = "always", withPlanService = false } = {}) {
  const home = join(root, "home-" + (++seq));
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({
    version: 1, default: { tier, scope, max: false, autoApprove: false }, sessions: {}
  }));
  process.env.DSH_HOME = home;
  const mod = await import("../lib/index.js?i56-" + seq);
  const handlers = new Map();
  const sets = [];
  const svc = { set(_a, v) { sets.push(v); return "committed"; }, loggedActive() { return false; } };
  mod.default.apply({
    effect(fn) { return fn(); },
    on(ev, cb) { handlers.set(ev, cb); },
    webServer: { register() { return () => {}; } },
    systemPrompt: { section() { return {}; }, getSectionOrder() { return 500; } },
    get(n) { return withPlanService && n === "planMode" ? svc : null; },
    logger: { warn() {}, info() {} }
  });
  const steers = [];
  const session = { id: "i56-" + seq, cwd: tmpCwd, delegationDepth: 0 };
  const agent = {
    session,
    steer(msg) {
      const text = msg && msg.content && msg.content[0] ? String(msg.content[0].text) : String(msg);
      steers.push(text);
    }
  };
  handlers.get("agent/created")({ agent });
  const emit = (ev) => handlers.get("session/event")(session, ev);
  const stop = (turn) => handlers.get("agent/turn-stopping")({ agent, turn, signal: { aborted: false } });
  return { session, agent, emit, stop, steers, sets, handlers };
}

const clearPlan = () => rmSync(join(tmpCwd, ".plan-mode"), { recursive: true, force: true });

/* 1. 复现 #56：上一轮已有旧 .plan-mode/plan.md，本轮覆盖写入 .plan-mode\plan.md（Windows 反斜杠）不触发 PLAN FIRST */
{
  clearPlan();
  mkdirSync(join(tmpCwd, ".plan-mode"), { recursive: true });
  const oldFile = join(tmpCwd, ".plan-mode", "plan.md");
  writeFileSync(oldFile, "old plan\n");
  const past = new Date(Date.now() - 60_000);
  utimesSync(oldFile, past, past);

  const c = await boot({ tier: "full", scope: "always", withPlanService: false });
  c.emit({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "重构模块" }], turn: 1 } });
  c.emit({ type: "turn/start", data: { turn: 1 } });
  c.emit({ type: "tool/call", data: { name: "write", turn: 1, arguments: { file_path: ".plan-mode\\plan.md", content: "new plan" } } });
  c.emit({ type: "tool/result", data: { turn: 1 } });
  await tick();
  check("1a 写 .plan-mode\\plan.md（覆盖旧计划）不误触发 PLAN FIRST", c.steers.length === 0, c.steers.join(" | "));

  // 随后在同回合内再更新一次 .plan-mode/plan.md（模拟写完 plan 后补写 EVIDENCE.md），不该被误判成「已在执行」而丢掉 PHASE 2
  writeFileSync(oldFile, "new plan\n");
  c.emit({ type: "tool/ptc-dispatch-start", data: { name: "write", subCallId: "sub-1", arguments: { file_path: ".plan-mode/EVIDENCE.md", content: "facts" } } });
  c.emit({ type: "tool/ptc-dispatch", data: { name: "write", subCallId: "sub-1" } });
  await tick();
  check("1b PTC 写 .plan-mode/EVIDENCE.md 不误触发 PLAN FIRST", c.steers.length === 0, c.steers.join(" | "));
  await c.stop(1);
  check("1c 只写计划产物后停步 → 正常投递 PHASE 2", c.steers.length === 1 && c.steers[0].startsWith("PHASE 2"), c.steers[0]);
}

/* 2. 绝对路径 & 根目录协议产物（EVIDENCE.md / P0-EXEC.yml / P1-TARGETS.yml / CONVENTIONS.md）豁免 */
{
  clearPlan();
  const c = await boot({ tier: "full", scope: "always", withPlanService: false });
  c.emit({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "实现功能" }], turn: 1 } });
  c.emit({ type: "turn/start", data: { turn: 1 } });
  const absPlan = join(tmpCwd, ".plan-mode", "plan.md");
  c.emit({ type: "tool/call", data: { name: "write", turn: 1, arguments: { file_path: absPlan, content: "plan" } } });
  c.emit({ type: "tool/call", data: { name: "write", turn: 1, arguments: { path: "./EVIDENCE.md", content: "facts" } } });
  c.emit({ type: "tool/call", data: { name: "edit", turn: 1, arguments: { filePath: "P0-EXEC.yml" } } });
  c.emit({ type: "tool/call", data: { name: "apply_patch", turn: 1, arguments: { patch: "*** Begin Patch\n*** Update File: .plan-mode/plan.md\n@@\n+ok\n*** End Patch" } } });
  await tick();
  check("2 绝对路径与根目录计划产物、纯计划 apply_patch 均不误触发 PLAN FIRST", c.steers.length === 0, c.steers.join(" | "));
}

/* 3. 对抗用例：路径穿越 / 嵌套 .plan-mode / delete_file / 混合 apply_patch / 普通业务代码 → 仍触发 PLAN FIRST 且文案一致 */
{
  const cases = [
    ["3a 普通业务文件 src/index.js", { name: "write", arguments: { file_path: "src/index.js" } }],
    ["3b 路径穿越 .plan-mode/../src/index.js", { name: "write", arguments: { file_path: ".plan-mode/../src/index.js" } }],
    ["3c 子目录同名 src/.plan-mode/plan.md", { name: "write", arguments: { file_path: "src/.plan-mode/plan.md" } }],
    ["3d delete_file 删除计划不豁免", { name: "delete_file", arguments: { file_path: ".plan-mode/plan.md" } }],
    ["3e apply_patch 混改业务文件不豁免", {
      name: "apply_patch",
      arguments: { patch: "*** Begin Patch\n*** Update File: .plan-mode/plan.md\n*** Update File: src/app.js\n*** End Patch" }
    }],
    ["3f apply_patch *** Move to: src/app.js 不豁免", {
      name: "apply_patch",
      arguments: { patch: "*** Begin Patch\n*** Update File: .plan-mode/plan.md\n*** Move to: src/app.js\n@@\n+impl()\n*** End Patch" }
    }],
    ["3g apply_patch *** Delete File: .plan-mode/plan.md 不豁免", {
      name: "apply_patch",
      arguments: { patch: "*** Begin Patch\n*** Delete File: .plan-mode/plan.md\n*** End Patch" }
    }],
    ["3h unified diff 删除业务文件（+++ /dev/null）不豁免", {
      name: "apply_patch",
      arguments: { patch: "--- a/src/app.js\n+++ /dev/null\n--- /dev/null\n+++ b/.plan-mode/plan.md\n" }
    }],
    ["3i multi_edit 顶层计划路径 + edits 含业务路径不豁免", {
      name: "multi_edit",
      arguments: { file_path: ".plan-mode/plan.md", edits: [{ file_path: "src/app.js" }] }
    }],
    ["3j move_file 仅单侧路径不豁免", {
      name: "move_file",
      arguments: { source: ".plan-mode/plan.md" }
    }],
  ];
  for (const [label, data] of cases) {
    clearPlan();
    const c = await boot({ tier: "full", scope: "always", withPlanService: false });
    c.emit({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "实现功能" }], turn: 1 } });
    c.emit({ type: "turn/start", data: { turn: 1 } });
    c.emit({ type: "tool/call", data: { ...data, turn: 1 } });
    await tick();
    const ok = c.steers.length === 1
      && c.steers[0].startsWith("PLAN FIRST")
      && !/carry on with the task/i.test(c.steers[0])
      && /end this step/i.test(c.steers[0]);
    check(label, ok, c.steers[0]);
  }
}

/* 4. full + scope=auto：第 1 回合批准后，第 2 回合短指令不重规划，第 3 回合重规划请求仍桥接原生评审卡 */
{
  clearPlan();
  const c = await boot({ tier: "full", scope: "auto", withPlanService: true });
  c.emit({ type: "turn/start", data: { turn: 1 } });
  c.emit({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "实现初始版本" }], turn: 1 } });
  c.emit({ type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "计划好了" }] } } });
  c.emit({ type: "plan/mode", data: { active: false }, turn: 1 }); // 第 1 回合批准
  await tick();
  c.emit({ type: "turn/end", data: { turn: 1 } });
  const afterT1 = c.sets.filter((v) => v === true).length;
  check("4a 第 1 回合桥接原生计划模式", afterT1 === 1, afterT1);

  // 第 2 回合短句：scope=auto 不重规划
  c.emit({ type: "turn/start", data: { turn: 2 } });
  c.emit({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "继续" }], turn: 2 } });
  c.emit({ type: "turn/end", data: { turn: 2 } });
  check("4b 第 2 回合短句不重规划", c.sets.filter((v) => v === true).length === 1, c.sets.length);

  // 第 3 回合明显改方案：scope=auto 触发重规划 → 必须再次桥接原生评审卡，不能静默落回自动执行
  c.steers.length = 0;
  c.emit({ type: "turn/start", data: { turn: 3 } });
  c.emit({ type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "重构整个架构，拆成三个模块" }], turn: 3 } });
  check("4c 第 3 回合重规划仍桥接原生评审卡", c.sets.filter((v) => v === true).length === 2, c.sets.filter((v) => v === true).length);
  // 桥接期间 turn-stopping 不得擅自投递 PHASE 2 跳过用户审批
  await c.stop(3);
  await tick();
  check("4d 用户未批准前 turn-stopping 不擅自执行 PHASE 2", c.steers.length === 0, c.steers.join(" | "));
}

/* 5. 只回复文字且未调用工具，不能因此重复投递「收到执行请求」。 */
for (const withPlanService of [true, false]) {
  clearPlan();
  const c = await boot({ tier: "assess", scope: "always", withPlanService });
  c.emit({ type: "user/message", data: { turn: 1, source: { kind: "user" }, content: [{ type: "text", text: "规划一次模块拆分" }] } });
  c.emit({ type: "turn/start", data: { turn: 1 } });
  c.emit({ type: "assistant/message", data: { turn: 1, message: { content: [{ type: "text", text: "准备先梳理模块边界。" }] } } });
  await c.stop(1);
  await c.stop(1);
  await tick();
  check("5 " + (withPlanService ? "原生桥接" : "本地规划") + "纯文字停步不自动续跑或退出",
    c.steers.length === 0 && (withPlanService ? c.sets.length === 1 && c.sets[0] === true : c.sets.length === 0),
    JSON.stringify({ steers: c.steers, sets: c.sets }));
}

/* 6. 同目录并行规划，只接受本会话成功写入且未被替换的文件。 */
const workspaceLink = join(root, "linked");
symlinkSync(tmpCwd, workspaceLink, process.platform === "win32" ? "junction" : "dir");
for (const [ptc, shell] of [[false, false], [true, false], [false, true], [true, true]]) {
  clearPlan();
  mkdirSync(join(tmpCwd, ".plan-mode"));
  const file = join(tmpCwd, ".plan-mode", "plan.md");
  writeFileSync(file, "recent previous plan");
  const a = await boot();
  const b = { session: { ...a.session, id: "other" }, steers: [] };
  b.agent = { session: b.session, steer: msg => b.steers.push(msg.content[0].text) };
  b.emit = ev => a.handlers.get("session/event")(b.session, ev);
  const stopB = () => a.handlers.get("agent/turn-stopping")({ agent: b.agent, turn: 1 });
  const label = (ptc ? "PTC" : "直调") + (shell ? " fl_bash" : " write_file");
  b.emit({ type: "turn/start", turn: 1 });
  await stopB();
  check("6a " + label + " 前一轮刚写入的文件不触发续跑", b.steers.length === 0);
  a.emit({ type: "turn/start", turn: 1 });
  const target = ptc ? join(workspaceLink, ".plan-mode", "plan.md")
    : process.platform === "win32" ? file.toUpperCase() : file;
  const args = shell ? { name: "fl_bash", turn: 1, arguments: { command: "echo plan > .plan-mode/plan.md" } }
    : { name: "write_file", turn: 1, arguments: { path: target } };
  a.emit(ptc ? { type: "tool/ptc-dispatch-start", data: { ...args, subCallId: "a" } }
    : { type: "tool/call", data: { ...args, callId: "a" } });
  writeFileSync(file, "plan written by A");
  if (shell) a.handlers.get("tools/result")({ ...args, agent: a.agent, callId: "a" },
    { isError: false, value: { exitCode: 0, timedOut: false } });
  a.emit(ptc ? { type: "tool/ptc-dispatch", data: { subCallId: "a", isError: false } }
    : { type: "tool/result", data: { message: { source: { callId: "a" }, isError: false } } });
  b.emit({ type: "tool/call", data: { ...args, callId: "b" } });
  b.emit({ type: "tool/result", data: { message: { source: { callId: "b" }, isError: true } } });
  await a.stop(1);
  check("6b " + label + " A 的成功写入触发本会话 PHASE 2", a.steers.length === 1 && a.steers[0].startsWith("PHASE 2"));
  a.emit({ type: "turn/end", turn: 1 });
  b.emit({ type: "tool/call", data: { name: "edit", arguments: { path: "src/app.js" }, turn: 1 } });
  await stopB();
  check("6c " + label + " A 回合已结束，B 的写入失败仍不能认领 A 的文件",
    b.steers.length === 1 && b.steers[0].startsWith("PLAN NOT FOUND"), b.steers);
}

{
  clearPlan();
  mkdirSync(join(tmpCwd, ".plan-mode"));
  const file = join(tmpCwd, ".plan-mode", "plan.md");
  const { createPlanProbe } = createSessionInspector();
  const [a, b] = ["a", "b"].map(id => createPlanProbe({ cwd: tmpCwd, id }, { shared: true }, Date.now()));
  a.start(1, "write_file", { path: file });
  writeFileSync(file, "plan A");
  a.finish(1, true);
  check("6d 共享目录写入后可认领自己的文件", a.seen() && !b.seen());
  b.start(1, "write_file", { path: file });
  writeFileSync(file, "different plan B");
  b.finish(1, true);
  check("6e 同名计划被替换后只允许持有当前版本的会话续跑", !a.seen() && b.seen());
  a.start(2, "write_file", { path: file });
  b.start(2, "write_file", { path: file });
  writeFileSync(file, "overlapping writes to one plan");
  a.finish(2, true);
  b.finish(2, true);
  check("6f 两次重叠调用都报告同一版本时无法确认归属", !a.seen() && !b.seen());
}

for (const command of [
  "echo plan > .plan-mode/plan.md", "printf '%s' plan >>'.plan-mode/plan.md'",
  "cat <<'PLAN' > .plan-mode/plan.md\ntext\nPLAN", "cat > .plan-mode/plan.md <<EOF\nbody\nEOF",
  "echo plan | tee -a .plan-mode/plan.md", "cp draft.md .plan-mode/plan.md", "mv draft.md .plan-mode/plan.md",
]) {
  clearPlan();
  const { createPlanProbe, isPlanArtifactWrite } = createSessionInspector();
  const a = { cwd: tmpCwd }, b = { cwd: tmpCwd };
  const [pa, pb] = [a, b].map(s => createPlanProbe(s, { shared: true }, Date.now()));
  const args = JSON.stringify({ command });
  const recognized = isPlanArtifactWrite("fl_bash", args, a);
  pa.start("shell", "fl_bash", args);
  mkdirSync(join(tmpCwd, ".plan-mode"));
  writeFileSync(join(tmpCwd, ".plan-mode/plan.md"), "test plan");
  pa.finish("shell", true);
  check("6g 共享目录 shell 写入只归成功会话 " + command.split("\n")[0], recognized && pa.seen() && !pb.seen());
}
{
  const { isPlanArtifactWrite, createPlanProbe } = createSessionInspector();
  const session = { cwd: tmpCwd };
  const rejects = ["echo x 2> .plan-mode/plan.md", "echo 'x > .plan-mode/plan.md'", "echo test > $DEST", "echo x > .plan-mode/plan.md; true",
    "cat <<EOF\nx > .plan-mode/plan.md\nEOF", "cat <<EOF > .plan-mode/plan.md\nEOF\ntrue\nEOF",
    "echo text > .plan-mode/../src.md", "cat notes.md | grep 'tee .plan-mode/plan.md'"];
  check("6h 引用、动态目标和复合命令不得充当写入证据", rejects.every(command =>
    !isPlanArtifactWrite("fl_bash", { command }, session)));
  check("6h 后台任务不能证明当前轮已落盘", !isPlanArtifactWrite("fl_bash",
    { command: "echo x > .plan-mode/plan.md", run_in_background: true }, session));
  clearPlan();
  mkdirSync(join(tmpCwd, ".plan-mode"));
  const file = join(tmpCwd, ".plan-mode/plan.md");
  const probe = createPlanProbe(session, { shared: true }, Date.now());
  probe.start("bad", "fl_bash", { command: "echo hi > .plan-mode/plan.md" });
  writeFileSync(file, "external");
  probe.finish("bad", false);
  check("6i 失败命令和无归属的外部写入不能续跑", !probe.seen());
  clearPlan();
  mkdirSync(join(tmpCwd, ".plan-mode"));
  try {
    const linkProbe = createPlanProbe(session, {}, Date.now());
    const target = join(tmpCwd, ".plan-mode/target");
    symlinkSync(target, file, "file");
    writeFileSync(target, "plan");
    check("6j 跟随计划目录内的文件链接", linkProbe.seen());
    clearPlan();
    mkdirSync(join(tmpCwd, ".plan-mode"));
    const outside = join(tmpCwd, "unrelated.md");
    symlinkSync(outside, file, "file");
    writeFileSync(outside, "unrelated");
    check("6k 不将链接到其他目录的文件认作计划", !linkProbe.seen());
  } catch (e) {
    if (e.code !== "EPERM" || process.platform !== "win32") throw e;
    console.log("SKIP 文件符号链接需要 Windows 开发者模式");
  }
}

const pass = rows.filter((r) => r.pass).length;
console.log("#56 回归：" + pass + "/" + rows.length);
for (const r of rows) console.log((r.pass ? "PASS " : "FAIL ") + r.name + (r.detail ? "  [" + r.detail + "]" : ""));
cleanup();
process.exit(pass === rows.length ? 0 : 1);
