import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createChecklist } from "../lib/acceptance.js";
import { createPlanStore } from "../lib/plan-store.js";
import { boot } from "./helpers/progress.mjs";

const api = "/api/plan-mode/state";
const file = name => join(process.env.DSH_HOME, "plan-mode-ui", name);
const event = (h, type, data) => h.fire("session/event", h.session, { type, data });
const change = (h, patch) => h.call("POST", api, patch, h.session.id);

test("F01 / FR09 损坏的行和部分字段拒绝读写，保留原件和旧客户端错误消息", async () => {
  const h = await boot("light");
  const path = file("state.json");
  for (const row of [null, [], {}, { tier: "LIGHT" }, { scope: 1 }, { tier: "light", max: "true" },
    { tier: "light", autoApprove: 0 }]) {
    const bytes = JSON.stringify({ default: { tier: "light" }, sessions: { older: row } });
    writeFileSync(path, bytes);
    for (const response of [await h.call("GET", api), await change(h, { max: true })]) {
      assert.equal(response.status, 503);
      assert.equal(response.body.code, "PLAN_SETTINGS_UNAVAILABLE");
      assert.equal(response.body.message, "plan settings unavailable");
      assert.equal(readFileSync(path, "utf8"), bytes);
    }
  }
  writeFileSync(path, JSON.stringify({ sessions: { older: { tier: "full", pinned: true } } }));
  assert.equal((await change(h, { max: true })).status, 200);
  assert.equal(JSON.parse(readFileSync(path)).sessions.older.tier, "assess");
});

test("FR03 两张表的新增和撤销驻留至写入成功，重试不覆盖另一个实例更新的值", async t => {
  t.mock.method(console, "error", () => {});
  for (const fault of ["directory", "truncated", "planned", "bridged"]) {
    await boot("off");
    const path = file("sessions.json");
    const old = Date.now();
    const rows = { planned: { older: old }, bridged: { older: old } };
    const raw = fault === "truncated" ? "{" : JSON.stringify({ ...rows, [fault]: { broken: String(old) } });
    if (fault === "directory") mkdirSync(path);
    else writeFileSync(path, raw);
    const store = createPlanStore();
    store.markOwned("id:keep");
    store.rememberPlanned("id:keep");
    store.markOwned("id:cancel");
    store.unmarkOwned("id:cancel");
    store.forgetPlanned("id:newer");
    if (fault === "directory") rmSync(path, { recursive: true });
    else assert.equal(readFileSync(path, "utf8"), raw);
    rows.planned["id:newer"] = Date.now() + 1000;
    writeFileSync(path, JSON.stringify(rows));
    store.rememberPlanned("id:other");
    for (const view of [store, createPlanStore()]) {
      assert(view.bridgeOwned.has("id:keep") && view.plannedSessions.has("id:keep"));
      assert(!view.bridgeOwned.has("id:cancel"));
      assert(view.plannedSessions.has("id:other") && view.plannedSessions.has("id:newer"));
      assert(view.bridgeOwned.has("older") && view.plannedSessions.has("older"));
    }
  }
});

test("FR04 早启动实例可以交还后来登记的归属，别的实例也不能复活它", async () => {
  const calls = [];
  const planMode = { get: () => ({ active: true }), set: (_agent, on) => calls.push(on) };
  const h = await boot("off", { services: { planMode } });
  const key = "id:" + h.session.id;
  const writer = createPlanStore(), stale = createPlanStore();
  writer.markOwned(key);
  writer.rememberPlanned(key);
  stale.forgetPlanned(key);
  event(h, "command/run", { name: "plan", args: "manual", commandId: "m" });
  event(h, "command/done", { commandId: "m", kind: "success" });
  writer.rememberPlanned("id:other");
  const current = createPlanStore();
  assert(!current.bridgeOwned.has(key));
  assert(!current.plannedSessions.has(key));
  event(h, "turn/start", { turn: 1 });
  assert.deepEqual(calls, []);
});

test("FR04 / FR05 不经 GET 的新回合应用跨实例档位并尊重归属交还", async () => {
  for (const manual of [false, true]) {
    let active = false;
    const calls = [];
    const planMode = {
      get: () => ({ active }),
      set(_agent, on) { calls.push(on); active = on; return "committed"; },
    };
    const h = await boot("off", { services: { planMode } });
    const other = createPlanStore();
    const update = tier => other.withStateLock(() => {
      const latest = other.load({ strict: true });
      latest.default.tier = tier;
      other.save(latest);
    });
    update("light");
    event(h, "turn/start", { turn: 1 });
    assert.deepEqual(calls, [true]);
    event(h, "turn/end", { turn: 1 });
    update("off");
    if (manual) other.unmarkOwned("id:" + h.session.id);
    event(h, "turn/start", { turn: 2 });
    assert.deepEqual(calls, manual ? [true] : [true, false]);
  }
});

test("F02 兼容退出撤销宿主排队进入，只抑制下一次自动规划", async () => {
  let pending;
  const calls = [];
  const planMode = {
    get: () => ({ active: false, pending }),
    set(_agent, on) { calls.push(on); pending = on || undefined; return on ? "queued" : "cancelled"; },
  };
  const h = await boot("off", { services: { planMode } });
  event(h, "turn/start", { turn: 1 });
  await change(h, { tier: "light" });
  event(h, "step/end", { turn: 1, step: 1 });
  event(h, "turn/end", { turn: 1 });
  assert.equal(pending, true);
  const result = await change(h, { action: "plan-off" });
  assert.equal(result.status, 200);
  assert.equal(result.body.pending, false);
  event(h, "turn/start", { turn: 2 });
  await h.preStep({ turn: 2 });
  assert.deepEqual(calls, [true, false]);
  event(h, "turn/end", { turn: 2 });
  event(h, "turn/start", { turn: 3 });
  await h.preStep({ turn: 3 });
  assert.deepEqual(calls, [true, false, true]);
});

test("F03 新 Agent 使用同一会话 ID 时，短消息也应用一次尚未落地的档位", async () => {
  const calls = [];
  const planMode = { get: () => ({ active: false }), set(agent, on) { calls.push([agent.id, on]); return "queued"; } };
  const h = await boot("off", { scope: "auto", services: { planMode } });
  const old = { id: "old", session: h.session };
  h.fire("agent/created", { agent: old });
  event(h, "turn/start", { turn: 1 });
  event(h, "turn/end", { turn: 1 });
  await change(h, { tier: "assess" });
  h.fire("agent/disposed", { agent: old });
  const agent = { id: "new", session: { ...h.session } };
  h.fire("agent/created", { agent });
  assert.equal((await h.call("GET", api, null, h.session.id)).body.indicator, "armed");
  event(h, "turn/start", { turn: 2 });
  await h.preStep({ turn: 2 });
  assert.deepEqual(calls, [["new", true]]);
});

test("RT01 只验证完整独立命令，区分续行、缩进代码、解析截断和行数上限", () => {
  function review(plan) {
    const list = createChecklist();
    list.result({ name: "exit_plan_mode", args: { plan } }, { isError: false }, { approved: true });
    const call = { name: "pwsh", args: { command: "verify" } };
    list.start(call);
    list.result(call, { isError: false }, { status: "verified", exitCode: 0 }, 5);
    return list.view();
  }
  const command = "- `verify`";
  const head = "## 验收\n";
  assert.equal(review(head + command).rows[0].status, "verified");
  for (const joiner of [" ", "\n", "\r\n  ", "\n\n  "]) {
    const view = review(head + command + joiner + "且需人工确认\n- 清理");
    assert.deepEqual(view.rows.map(row => row.label), ["`verify` 且需人工确认", "清理"]);
    assert.equal(view.rows[0].status, "unchecked");
  }
  for (const indent of ["    ", "\t"]) {
    assert.equal(review(head + indent + command).source, "none");
  }
  const end = "\n" + head + command;
  const cut = review("A".repeat(65536 - end.length) + end + " 且需人工确认");
  assert(cut.truncated && cut.sourceTruncated && !cut.rowsTruncated);
  assert.equal(cut.rows[0].status, "unchecked");
  const many = review(head + (command + "\n").repeat(25));
  assert(many.truncated && !many.sourceTruncated && many.rowsTruncated);
  assert.equal(many.rows.length, 24);
  assert.equal(many.rows[0].status, "verified");
});
