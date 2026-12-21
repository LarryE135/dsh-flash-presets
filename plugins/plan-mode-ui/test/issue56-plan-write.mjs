// #56 回归测试：
// 1. 规划阶段写/更新计划产物本身（.plan-mode/plan.md、Windows 反斜杠路径、绝对路径、PTC 嵌套调用、
//    覆盖上一轮旧计划文件、EVIDENCE.md / P0-EXEC.yml / P1-TARGETS.yml / CONVENTIONS.md）不得误触发 PLAN FIRST；
// 2. 路径穿越（.plan-mode/../src/app.js）、子目录同名（src/.plan-mode/plan.md）、删除计划、混合 apply_patch
//    及业务文件写入仍必须触发 PLAN FIRST，且纠偏文案要求结束本步（不再写 "then carry on with the task"）；
// 3. full + scope=auto/always 在第 2 回合需要重规划时仍桥接原生计划评审卡，不得静默退回自动执行跳过用户审批。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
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
  return { session, agent, emit, stop, steers, sets };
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

const pass = rows.filter((r) => r.pass).length;
console.log("#56 回归：" + pass + "/" + rows.length);
for (const r of rows) console.log((r.pass ? "PASS " : "FAIL ") + r.name + (r.detail ? "  [" + r.detail + "]" : ""));
cleanup();
process.exit(pass === rows.length ? 0 : 1);
