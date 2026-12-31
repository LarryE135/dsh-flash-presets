// a66e498 文件锁、会话记忆与验收证据回归。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { withLock } from "../lib/fs-lock.js";
import { createPlanStore } from "../lib/plan-store.js";
import { createChecklist, createEvidence } from "../lib/acceptance.js";
import { inspectSession } from "../lib/insights.js";

const home = mkdtempSync(join(tmpdir(), "plan-a66-store-"));
const previous = process.env.DSH_HOME;
process.env.DSH_HOME = home;
after(() => {
  if (previous === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previous;
  rmSync(home, { recursive: true, force: true });
});
const dir = join(home, "plan-mode-ui");
const age = path => {
  const then = new Date(Date.now() - 5000);
  utimesSync(path, then, then);
};

test("PLAN-07 真实存活进程的超龄锁不可抢占，同一进程退出后遗留锁可恢复", () => {
  const lock = join(home, "slow.lock");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", [
    "import { withLock } from " + JSON.stringify(new URL("../lib/fs-lock.js", import.meta.url).href) + ";",
    "import { utimesSync } from 'node:fs';",
    "const lock = process.argv[1];",
    "withLock(lock, () => {",
    "  utimesSync(lock, 1, 1);",
    "  process.exit(0);",
    "});",
  ].join("\n"), lock], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(existsSync(lock), true);
  withLock(lock, () => {
    const token = readFileSync(lock, "utf8");
    age(lock);
    const other = spawnSync(process.execPath, ["--input-type=module", "-e", [
      "import { withLock } from " + JSON.stringify(new URL("../lib/fs-lock.js", import.meta.url).href) + ";",
      "try { withLock(process.argv[1], () => process.exit(2)); }",
      "catch (e) { if (!/timed out/.test(e.message)) throw e; }",
    ].join("\n"), lock], { encoding: "utf8", timeout: 15000 });
    assert.equal(other.status, 0, other.stderr);
    assert.equal(readFileSync(lock, "utf8"), token);
  });
  assert.equal(existsSync(lock), false);
});

test("PLAN-07 提交时令牌已丢失则重新获取并合并磁盘，不覆盖后写入的 Max", () => {
  const store = createPlanStore();
  const file = join(dir, "state.json");
  let reads = 0;
  store.withStateLock(() => {
    const base = store.load({ strict: true });
    if (++reads === 1) {
      unlinkSync(file + ".lock");
      writeFileSync(file, JSON.stringify({ default: { tier: "light", max: true } }));
    }
    base.default.scope = "first";
    store.save(base);
  });
  assert.equal(reads, 2);
  const result = JSON.parse(readFileSync(file));
  assert.deepEqual([result.default.tier, result.default.max, result.default.scope], ["light", true, "first"]);
});

test("PLAN-14 sessions.json 临时不可读时的删除经无关写入重试，重启后手动归属不复活", () => {
  const store = createPlanStore();
  store.markOwned("id:manual");
  store.rememberPlanned("id:manual");
  const file = join(dir, "sessions.json");
  renameSync(file, file + ".bak");
  mkdirSync(file);
  store.unmarkOwned("id:manual");
  store.forgetPlanned("id:manual");
  assert.equal(store.bridgeOwned.has("id:manual"), false);
  rmSync(file, { recursive: true });
  renameSync(file + ".bak", file);
  store.rememberPlanned("id:other");
  const restarted = createPlanStore();
  for (const view of [store, restarted]) {
    assert.equal(view.bridgeOwned.has("id:manual"), false);
    assert.equal(view.plannedSessions.has("id:manual"), false);
    assert.equal(view.plannedSessions.has("id:other"), true);
  }
});

test("PLAN-20 旧成功丢日志后同 ID 的后台、无结果或跨回合调用均不能借用旧判据", async () => {
  for (const ptc of [false, true]) for (const mode of ["background", "empty", "no-result", "late", "new-turn"]) {
    const evidence = createEvidence();
    const events = [];
    const session = { seq: 0, readEvents: (lo, hi) => events.slice(lo, hi) };
    const agent = { session };
    const name = "fl_bash", id = "reused";
    const append = (type, data) => {
      const event = { type, seq: session.seq++, data };
      events.push(event);
      if (type === "tool/result" || type === "tool/ptc-dispatch") evidence.commit(session, event);
      else if (type !== "todo/write") evidence.start(session, event);
    };
    const open = turn => {
      append("turn/start", { turn });
      append("todo/write", { todos: [{ content: "\x60npm test\x60", status: "pending" }] });
    };
    function start(turn) {
      const args = { command: "npm test" };
      const data = { turn, name, arguments: args };
      append(ptc ? "tool/ptc-dispatch-start" : "tool/call", ptc ? { ...data, subCallId: id } : { ...data, callId: id });
      const exec = { ...data, agent, callId: id, token: {} };
      evidence.bind(exec);
      return exec;
    }
    const finish = turn => append(ptc ? "tool/ptc-dispatch" : "tool/result",
      ptc ? { turn, name, subCallId: id, isError: false } : { turn, message: { toolCallId: id, isError: false } });
    const success = { isError: false, value: { exitCode: 0, timedOut: false } };
    open(1);
    const old = start(1);
    evidence.observe(old, success);
    const turn = mode === "new-turn" ? 2 : 1;
    if (turn === 2) open(2);
    const current = start(turn);
    if (mode === "background") evidence.observe(current, { isError: false, value: { kind: "background" } });
    if (mode === "empty") evidence.observe(current, { isError: false });
    if (mode === "late" || turn === 2) evidence.observe(old, success);
    finish(turn);
    const read = async () => (await inspectSession(session, evidence.forSession(session))).acceptance.rows[0];
    const row = await read();
    assert.equal(row.status, "unchecked", mode);
    assert.equal(row.exitCode, undefined);
    evidence.observe(start(turn), success);
    finish(turn);
    assert.equal((await read()).status, "verified");
  }
  const evidence = createEvidence(), session = {};
  const exec = { agent: { session }, name: "fl_bash", callId: "legacy" };
  evidence.observe(exec, { isError: false, value: { exitCode: 0, timedOut: false } });
  evidence.observe(exec, { isError: false, value: { kind: "background" } });
  evidence.commit(session, { type: "tool/result", seq: 1, data: { callId: "legacy" } });
  assert.equal(evidence.forSession(session)?.has(1), false);
});

const approve = (list, plan) => list.result({ name: "exit_plan_mode", args: { plan } }, { isError: false }, { approved: true });

test("PLAN-23 正文或围栏计划保留当期待办，审批前命令结论及上一周期待办失效", () => {
  for (const plan of ["# 正文\n执行验证", "~~~\n- 不是计划项\n~~~"]) {
    const checklist = createChecklist();
    checklist.event("turn/start", {});
    checklist.event("todo/write", { todos: [{ content: "\x60npm test\x60", status: "pending" }] });
    const call = { name: "fl_bash", args: { command: "npm test" } };
    checklist.start(call);
    checklist.result(call, { isError: false }, { status: "verified", exitCode: 0 }, 2);
    assert.equal(checklist.view().rows[0].status, "verified");
    approve(checklist, plan);
    assert.equal(checklist.view().source, "todos");
    assert.equal(checklist.view().rows[0].status, "unchecked");
    checklist.event("plan/mode", { active: true });
    approve(checklist, plan);
    assert.equal(checklist.view().source, "none");
  }
});

test("TODO 完成状态取自全表，第 24、25 项及超出展示行数的同名未完成项都参与判定", () => {
  const fillers = Array.from({ length: 24 }, (_, i) => ({ content: "task-" + i, status: "pending" }));
  const last = { content: "校验结果", status: "completed" };
  const list = createChecklist();
  for (const i of [23, 24]) {
    list.event("turn/start", {});
    list.event("todo/write", { todos: [...fillers.slice(0, i), last] });
    assert.equal(list.view().rows.length, 24);
    assert.equal(list.view().truncated, i === 24);
    approve(list, "## 验收\n- 校验结果");
    assert.equal(list.view().rows.length, 1);
    assert.equal(list.view().truncated, false);
    assert.equal(list.view().rows[0].status, "claimed");
    list.event("todo/write", { todos: [last, ...fillers, { ...last, status: "pending" }] });
    assert.equal(list.view().rows[0].status, "unchecked");
  }
});
