// Optional real-host probe. DSH_HOST_NM must include dsh-jobs-local and
// dsh-tool-jobs in addition to the peers used by host.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const requireHost = createRequire(path.resolve(process.env.DSH_HOST_NM, "index.js"));
const load = name => import(pathToFileURL(requireHost.resolve("@deepseek-ai/" + name)));
const { Context } = await load("cordis");
const { ToolRuntime } = await load("dsh-tools");
const { SystemPrompt } = await load("dsh-system-prompt");
const mod = await import(process.env.FLASH_SH_TEST_MODULE ? pathToFileURL(path.resolve(process.env.FLASH_SH_TEST_MODULE)) : "../lib/index.js");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fl-host-jobs-"));
process.env.DSH_HOME = dir;
mod.setPresetsIntent("none");
const ctx = new Context();
const events = [];
const owner = "session-A";
const agent = { id: owner, ctx, session: { id: owner, cwd: dir, header: {}, append: (...args) => events.push(args) },
  inbox: { nextStep: [], insert() {}, push() {} } };
ctx.provide("agents", { get: id => id === owner ? agent : undefined });
let seq = 0;
async function call(name, args = {}, signal = new AbortController().signal) {
  const calls = [{ name, id: "c-" + ++seq, arguments: JSON.stringify(args) }];
  const r = (await ctx.tools.execute({ calls, agent, signal })).results[0].result;
  assert(!r.isError, JSON.stringify(r));
  return r.value ?? r.structured ?? r.output ?? r.result;
}
try {
  if (SystemPrompt.inject?.includes("sessionProjections")) {
    await ctx.plugin((await load("dsh-session-data-persisted")).default);
    await ctx.plugin((await load("dsh-session-projection")).default);
  }
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(ToolRuntime, {});
  await ctx.plugin(await load(typeof ctx.tools.setRoot === "function" ? "dsh-tool-registry-native" : "dsh-tool-executor-native"));
  const local = (await load("dsh-jobs-local")).default;
  const install = () => ctx.plugin(mod, { enabled: true, binPath: process.env.FLASH_SH_TEST_BIN || mod.DEFAULT_BIN, approval: "off", allowNonWindows: true });
  const late = !!process.env.FLASH_SH_JOBS_LATE;
  if (late) {
    await install();
    assert.equal(ctx.tools.get("fl_bash").parameters.properties.run_in_background, undefined);
  }
  await ctx.plugin(local, { maxConcurrentJobsPerOwner: 1 });
  await ctx.plugin(await load("dsh-tool-jobs"), { completionDelivery: "quiet", inlineOutputBytes: 0 });
  if (!late) await install();
  await delay(10);
  const bg = { run_in_background: true, workdir: dir };
  const ac = new AbortController();
  const first = await call("fl_bash", { ...bg, command: "echo START; sleep 1; echo END >&2; exit 7" }, ac.signal);
  assert.equal(first.kind, "background");
  assert(first.jobId && first.cwd === dir);
  const job_id = first.jobId;
  ac.abort();
  assert.equal(ctx.jobs.get(job_id, owner).status, "running");
  assert.throws(() => ctx.jobs.read(job_id, "session-B"));
  assert.throws(() => ctx.jobs.kill(job_id, "session-B"));
  assert.match(JSON.stringify(await call("job_list")), new RegExp(job_id));
  await assert.rejects(call("fl_bash", { ...bg, command: "echo BAD > duplicate" }), /limit/i);
  assert.equal((await call("fl_bash", { command: "echo FG", workdir: dir })).stdout, "FG\n");
  await delay(150);
  const part = await call("job_output", { job_id });
  assert.match(part.text, /START/);
  assert.equal(part.job.status, "running");
  const finish = await call("job_output", { job_id, wait: true });
  assert.match(finish.text, /END/);
  assert.doesNotMatch(finish.text, /START/);
  assert.match(finish.job.detail, /exit code: 7/);
  assert(!fs.existsSync(path.join(dir, "duplicate")));
  for (const [args, expected] of [
    [{ command: "printf '\\272\\317'" }, /us8=/],
    [{ command: "printf 'abc'", encoding: "raw" }, /YWJj/],
    [{ command: "sleep 2", timeoutMs: 120 }, /timed out/],
  ]) {
    const { jobId } = await call("fl_bash", { ...bg, ...args });
    const result = await call("job_output", { job_id: jobId, wait: true });
    assert.match(JSON.stringify(result), expected);
  }
  const last = await call("fl_bash", { ...bg, command: "sleep 30" });
  await call("job_kill", { job_id: last.jobId });
  assert.equal((await ctx.jobs.wait(last.jobId, 5000, owner)).status, "killed");
  ctx.registry.delete(local);
  await delay(20);
  assert.equal(ctx.tools.get("fl_bash").parameters.properties.run_in_background, undefined);
  assert.equal((await call("fl_bash", { command: "echo BACK", workdir: dir })).stdout, "BACK\n");
  console.log("host-jobs: PASS", events.length, "session events");
} finally {
  await ctx.dispose?.();
  fs.rmSync(dir, { recursive: true, force: true });
}
