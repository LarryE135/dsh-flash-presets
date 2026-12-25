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
const stopForeground = new AbortController();
let foreground;
let seq = 0;
async function call(name, args = {}, signal = new AbortController().signal) {
  const callId = "c-" + ++seq;
  // DSH 0.2.1 executes one call directly. Newer runtimes delegate batches to a registry or executor.
  const r = typeof ctx.tools.setRoot === "function" || typeof ctx.tools.setExecutor === "function"
    ? (await ctx.tools.execute({ calls: [{ name, id: callId, arguments: JSON.stringify(args) }], agent, signal })).results[0].result
    : await ctx.tools.execute({ agent, callId, name, arguments: args, signal });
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
  if (typeof ctx.tools.setRoot === "function") {
    await ctx.plugin(await load("dsh-tool-registry-native"));
  } else if (typeof ctx.tools.setExecutor === "function") {
    await ctx.plugin(await load("dsh-tool-executor-native"));
  }
  const local = (await load("dsh-jobs-local")).default;
  const acl = !!process.env.FLASH_SH_JOBS_ACL;
  const policy = { mode: "danger-full-access", workspaceRoot: dir, sessionId: owner };
  const approvals = [];
  if (acl) {
    await ctx.plugin((await load("dsh-sandbox-local")).default, {});
    ctx.provide("sandboxPolicy", { resolve: () => policy });
    ctx.provide("approval", { request: async req => { approvals.push(req); return "denied"; } });
  }
  const install = () => ctx.plugin(mod, { enabled: true, binPath: process.env.FLASH_SH_TEST_BIN || mod.DEFAULT_BIN,
    approval: acl ? "sandboxed" : "off", allowNonWindows: true });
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
  const first = await call("fl_bash", { ...bg, timeoutMs: 15000,
    command: "echo START; until test -f release.flag; do sleep 0.05; done; echo END >&2; exit 7" }, ac.signal);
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
  for (let i = 0; i < 100 && !ctx.jobs.get(job_id, owner).output.total; i++) await delay(25);
  const part = await call("job_output", { job_id });
  assert.match(part.text, /START/);
  assert.equal(part.job.status, "running");
  fs.writeFileSync(path.join(dir, "release.flag"), "");
  const finish = await call("job_output", { job_id, wait: true });
  assert.match(finish.text, /END/);
  assert.doesNotMatch(finish.text, /START/);
  assert.match(finish.job.detail, /exit code: 7/);
  assert(!fs.existsSync(path.join(dir, "duplicate")));
  for (const [args, expected] of [
    [{ command: "printf '\\272\\317'" }, /us8=/],
    [{ command: "printf 'abc'", encoding: "raw" }, /YWJj/],
    [{ command: "v=$(printf '\\364\\217\\276\\200\\200'); printf '%s' \"$v\"", encoding: "raw" }, /9I\+\+gIA=/],
    [{ command: "sleep 2", timeoutMs: 120 }, /timed out/],
  ]) {
    const { jobId } = await call("fl_bash", { ...bg, ...args });
    const result = await call("job_output", { job_id: jobId, wait: true });
    assert.match(JSON.stringify(result), expected);
  }
  const last = await call("fl_bash", { ...bg, command: "sleep 30" });
  await call("job_kill", { job_id: last.jobId });
  assert.equal((await ctx.jobs.wait(last.jobId, 5000, owner)).status, "killed");
  if (process.env.FLASH_SH_MONITOR) {
    const { createMonitorHandler, longTaskCount } = await import("../../plan-mode-ui/lib/monitor-route.js");
    const api = async (query = "", taskId) => {
      const { Readable } = await import("node:stream");
      const req = Readable.from(taskId ? [JSON.stringify({ taskId })] : []);
      req.url = "/?session=" + owner + query;
      req.method = taskId ? "POST" : "GET";
      req.headers = { host: "localhost", "x-plan-mode-client": "1", "content-type": "application/json" };
      let result;
      const handler = createMonitorHandler(ctx, new Map(), { abort: !!taskId });
      await handler(req, { end: data => { result = JSON.parse(data); } }, { principal: { kind: "owner" } });
      assert.equal(result?.ok, true, JSON.stringify(result));
      return result.tasks;
    };
    const job = await call("fl_bash", { ...bg, command: "echo LIVE; sleep 60" });
    foreground = call("fl_bash", { command: "echo FORE >&2; sleep 60", workdir: dir }, stopForeground.signal);
    assert.equal((await api()).length, 0);
    await delay(10500);
    const tasks = await api();
    assert.equal(longTaskCount(ctx, new Map(), owner), 2);
    const liveJob = tasks.find(t => t.jobId === job.jobId);
    const liveFg = tasks.find(t => !t.jobId);
    assert.match(liveJob.stdout, /LIVE/);
    assert.match(liveFg.stderr, /FORE/);
    assert(!liveJob.processes);
    if (process.platform === "win32") {
      const inspect = async () => (await api("&processes=" + liveJob.id)).find(t => t.id === liveJob.id);
      let observed = await inspect();
      // A cold PowerShell/CIM query can time out. Poll once more after the
      // monitor's 3 s cache expires, just as the UI does for a degraded sample.
      if (observed?.degraded) {
        console.log("monitor: no process data on first sample, retrying after 3 s");
        await delay(3100);
        observed = await inspect();
      }
      assert(observed?.processes?.some(p => /flash-sh/i.test(p.name)),
        "monitor: missing flash-sh process: " + JSON.stringify(observed));
    }
    assert.match((await call("job_output", { job_id: job.jobId })).text, /LIVE/);
    await api("", liveJob.id);
    await api("", liveFg.id);
    assert.equal((await ctx.jobs.wait(job.jobId, 5000, owner)).status, "killed");
    assert.equal((await foreground).error, "cancelled");
    assert.equal((await api()).length, 0);
    console.log("monitor: PASS fore/background, non-consuming logs, process sampling, cancellation and cleanup");
  }
  if (acl) {
    policy.mode = "read-only";
    const read = await call("fl_bash", { ...bg, command: "echo OK" });
    assert.match((await call("job_output", { job_id: read.jobId, wait: true })).text, /OK/);
    const write = await call("fl_bash", { ...bg, command: "echo BAD > forbidden.tmp" });
    const result = await call("job_output", { job_id: write.jobId, wait: true });
    assert.match(result.text, /sandbox: file access denied under read-only/);
    assert(!fs.existsSync(path.join(dir, "forbidden.tmp")));
    const before = ctx.jobs.list(owner).length;
    await assert.rejects(call("fl_bash", { ...bg, command: "echo BAD > package.json" }), /approval denied/);
    assert.equal(approvals.length, 1);
    assert.equal(ctx.jobs.list(owner).length, before);
    assert(!fs.existsSync(path.join(dir, "package.json")));
    policy.mode = "danger-full-access";
    console.log("ACL: PASS background read, enforced write denial, sensitive write refused before job admission");
  }
  ctx.registry.delete(local);
  await delay(20);
  assert.equal(ctx.tools.get("fl_bash").parameters.properties.run_in_background, undefined);
  assert.equal((await call("fl_bash", { command: "echo BACK", workdir: dir })).stdout, "BACK\n");
  console.log("host-jobs: PASS", events.length, "session events");
} catch (error) {
  // Record the assertion before cleanup. Live shells hold their cwd open on Windows.
  console.error(error);
  process.exitCode = 1;
  stopForeground.abort();
  await foreground?.catch(() => {});
  const jobs = ctx.get("jobs");
  for (const job of jobs?.list(owner) ?? []) {
    if (job.status === "running") jobs.kill(job.id, owner);
    if (job.status === "running" || job.status === "stopping") await jobs.wait(job.id, 5000, owner);
  }
} finally {
  await ctx.dispose?.();
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
