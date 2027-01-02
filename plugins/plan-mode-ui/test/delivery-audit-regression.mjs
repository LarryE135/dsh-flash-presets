import assert from "node:assert/strict";
import cp from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

// 独立插件测试从插件目录取得宿主依赖。交付门实现在组合包根目录。
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@deepseek-ai/dsh-llm" || specifier === "zod") {
      return next(specifier, { ...context, parentURL: import.meta.url });
    }
    return next(specifier, context);
  },
});
const { apply } = await import("../../../lib/delivery-gate.js");
hook.deregister();

test("FR08 / FR10 有改动并宣布交付后仍验收，系统提示有脚本依据", async t => {
  const tmp = mkdtempSync(join(tmpdir(), "plan-gate-"));
  const prev = process.env.DSH_DELIVERY_GATE;
  delete process.env.DSH_DELIVERY_GATE;
  const original = cp.spawn;
  t.after(() => {
    if (prev === undefined) delete process.env.DSH_DELIVERY_GATE;
    else process.env.DSH_DELIVERY_GATE = prev;
    cp.spawn = original;
    syncBuiltinESMExports();
    rmSync(tmp, { recursive: true, force: true });
  });
  let runs = 0, steers = 0;
  cp.spawn = () => {
    runs++;
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(() => {
      child.stdout.end("failed");
      child.stderr.end();
      child.emit("exit", 1);
      child.emit("close", 1);
    });
    return child;
  };
  syncBuiltinESMExports();
  const handlers = new Map();
  let section;
  const ctx = {
    on: (name, fn) => handlers.set(name, fn),
    effect: fn => fn(),
    get: key => key === "workingDirectory" ? { ensure: () => tmp } : undefined,
    systemPrompt: { section(spec) { section = spec; } },
  };
  apply(ctx, { enabled: true, scripts: ["custom.ps1"] });
  const agent = { session: { id: "g", cwd: tmp }, steer() { steers++; } };
  handlers.get("agent/created")({ agent });
  let turn = 0;
  async function deliver(content, tool = "write_file") {
    turn++;
    const before = [runs, steers];
    const send = (type, data = {}) => handlers.get("session/event")(agent.session, { type, data: { turn, ...data } });
    send("turn/start");
    send("tool/call", { name: tool });
    send("assistant/message", { content });
    await handlers.get("agent/turn-stopping")({ agent, turn });
    send("turn/end");
    return [runs - before[0], steers - before[1]];
  }
  assert.match(section.text(), /If .*acceptance script/);
  assert.equal(section.text({ agent }), "");
  writeFileSync(join(tmp, "verify.ps1"), "fixture");
  assert.equal(section.text({ agent }), "");
  assert.deepEqual(await deliver("修复完成。"), [0, 0]);
  writeFileSync(join(tmp, "custom.ps1"), "fixture");
  assert.match(section.text({ agent }), /acceptance script/);
  for (const text of ["修复完成。需要我整理变更说明吗？", "已修复。要继续吗？", "修复完成。", "修改完成，请确认结果。"]) {
    assert.deepEqual(await deliver(text), [1, 1], text);
  }
  for (const text of ["请确认修改范围？", "修复完成了吗？", "尚未修复完成。需要我扩大范围吗？"]) {
    assert.deepEqual(await deliver(text), [0, 0], text);
  }
  assert.deepEqual(await deliver("修复完成。需要我整理变更说明吗？", "read"), [0, 0]);
  rmSync(join(tmp, "custom.ps1"));
  assert.equal(section.text({ agent }), "");
});
