import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPlanStore } from "../lib/plan-store.js";
import { boot } from "./helpers/progress.mjs";

const api = "/api/plan-mode/state";
const planFile = name => join(process.env.DSH_HOME, "plan-mode-ui", name);
const read = file => readFileSync(file, "utf8");

test("带 BOM 的设置按最新磁盘内容合并，首次保存和旧版设置仍可用", async () => {
  const h = await boot("off");
  const path = planFile("state.json");
  unlinkSync(path);
  assert.equal((await h.call("POST", api, { tier: "light" })).status, 200);
  writeFileSync(path, '\uFEFF{"tier":"full","scope":"first"}');
  assert.equal((await h.call("GET", api)).body.tier, "assess");

  writeFileSync(path, "\uFEFF" + JSON.stringify({
    default: { tier: "assess", scope: "always" },
    sessions: { older: { tier: "light", autoApprove: false } },
  }));
  const r = await h.call("POST", api, { max: true }, h.session.id);
  assert.equal(r.status, 200);
  const disk = JSON.parse(read(path));
  assert.equal(disk.default.tier, "assess");
  assert.equal(disk.default.scope, "always");
  assert.equal(disk.sessions.older.tier, "light");
  assert.equal(disk.sessions.older.autoApprove, false);
  assert.equal(disk.sessions[h.session.id].max, true);
});

test("损坏设置拒绝刷新和局部写回，保留原文件并允许修好后继续", async () => {
  const h = await boot("assess");
  const path = planFile("state.json");
  const original = read(path);
  for (const bad of [original.slice(0, -1), "", "null", "[]", "42", '{"default":null}', '{"sessions":[]}']) {
    writeFileSync(path, bad);
    assert.equal((await h.call("GET", api)).status, 503);
    for (const patch of [{ max: true }, { reset: true }]) {
      assert.equal((await h.call("POST", api, patch, h.session.id)).status, 503);
      assert.equal(read(path), bad);
    }
  }
  writeFileSync(path, original);
  assert.equal((await h.call("POST", api, { max: true })).body.tier, "assess");
});

test("两份会话记忆按同一份磁盘快照合并，损坏任一表都不覆盖", async () => {
  await boot("off");
  const path = planFile("sessions.json");
  const store = createPlanStore();
  const now = Date.now();
  const prior = JSON.stringify({ planned: { "id:old": now }, bridged: { "id:old": now } });
  writeFileSync(path, "\uFEFF" + prior);
  store.rememberPlanned("id:new");
  const saved = JSON.parse(read(path));
  assert.equal(saved.planned["id:old"], now);
  assert.equal(saved.bridged["id:old"], now);
  assert.ok(saved.planned["id:new"]);

  for (const bad of [prior.slice(0, -1), "null", "[]", '{"planned":false}', '{"bridged":[]}']) {
    writeFileSync(path, bad);
    store.rememberPlanned("id:later");
    assert.equal(read(path), bad);
  }
  writeFileSync(path, prior);
  store.markOwned("id:active");
  const reopened = createPlanStore();
  assert.equal(reopened.plannedSessions.get("id:old"), now);
  assert.equal(reopened.bridgeOwned.get("id:old"), now);
  assert.ok(reopened.bridgeOwned.has("id:active"));
});
