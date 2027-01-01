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
let lastJobContent;
async function call(name, args = {}, signal = new AbortController().signal) {
  const callId = "c-" + ++seq;
  // DSH 0.2.1 executes one call directly. Newer runtimes delegate batches to a registry or executor.
  const r = typeof ctx.tools.setRoot === "function" || typeof ctx.tools.setExecutor === "function"
    ? (await ctx.tools.execute({ calls: [{ name, id: callId, arguments: JSON.stringify(args) }], agent, signal })).results[0].result
    : await ctx.tools.execute({ agent, callId, name, arguments: args, signal });
  assert(!r.isError, JSON.stringify(r));
  if (name === "job_output") lastJobContent = r.content.map(block => block.text).join("");
  return r.value ?? r.structured ?? r.output ?? r.result;
}

// FLASH_SH_PROMOTION_LONG=1 runs #197 at the 90 / 120 / 130 second
// boundaries. The normal host matrix exercises the same handoff in milliseconds.
async function checkPromotion(long) {
  const before = ctx.jobs.list(owner).length;
  const fast = await call("fl_bash", { command: "echo SHORT; echo ERR >&2; exit 7", workdir: dir });
  assert.equal(fast.exitCode, 7);
  assert.equal(fast.stdout, "SHORT\n");
  assert.equal(fast.stderr, "ERR\n");
  assert.equal(ctx.jobs.list(owner).length, before);

  const start = performance.now();
  const controller = new AbortController();
  const task = await call("fl_bash", { workdir: dir,
    command: "echo ONCE >> starts.txt; echo START; sleep " + (long ? 130 : 2) + "; echo END >&2; exit 7" }, controller.signal);
  const elapsed = () => Math.round(performance.now() - start);
  const handedOff = elapsed();
  assert.equal(task.kind, "promoted");
  assert.ok(task.jobId);
  assert.equal(ctx.jobs.list(owner).length, before + 1);
  controller.abort(); // The original tool call no longer owns the job.
  const job_id = task.jobId;
  assert.throws(() => ctx.jobs.read(job_id, "session-B"));
  const part = await call("job_output", { job_id });
  assert.equal(part.job.status, "running");
  assert.match(task.output, /START/);
  assert.doesNotMatch(part.text, /START/);
  assert.match(JSON.stringify(await call("job_list")), new RegExp(job_id));
  if (long) {
    assert.ok(handedOff >= 89900 && handedOff < 100000, String(handedOff));
    await delay(Math.max(0, 121000 - elapsed()));
    assert.equal(ctx.jobs.get(job_id, owner).status, "running");
    console.log("promotion:", job_id, "still running at", elapsed(), "ms");
  }
  await ctx.jobs.wait(job_id, long ? 30000 : 6000, owner);
  const finish = await call("job_output", { job_id, wait: true });
  assert.match(finish.text, /END/);
  assert.doesNotMatch(finish.text, /START/);
  assert.match(finish.job.detail, /exit code: 7/);
  assert.equal(fs.readFileSync(path.join(dir, "starts.txt"), "utf8").trim(), "ONCE");
  console.log("promotion: PASS", job_id, "handoff", handedOff, "ms, completed", elapsed(), "ms, single launch, both streams, exit 7");
}

async function checkPromotionStops() {
  const before = ctx.jobs.list(owner).length;
  const controller = new AbortController();
  const args = { workdir: dir, command: "echo ACTIVE; sleep 30" };
  const stopped = assert.rejects(ctx.tools.get("fl_bash").execute(args, { agent, signal: controller.signal }), /abort/i);
  for (let i = 0; i < 50 && ctx.jobs.list(owner).length === before; i++) await delay(5);
  const hidden = ctx.jobs.list(owner).find(job => job.attached);
  controller.abort();
  await stopped;
  assert.ok(hidden, "the foreground command was registered before abort");
  assert.equal(ctx.jobs.list(owner).length, before, "aborting before promotion leaves no job");

  const task = await call("fl_bash", args);
  assert.equal(task.kind, "promoted");
  const ordinary = await call("fl_bash", { command: "echo PASS >> full.txt; echo OK", workdir: dir });
  assert.equal(ordinary.stdout, "OK\n");
  assert.equal(fs.readFileSync(path.join(dir, "full.txt"), "utf8").trim(), "PASS");
  await assert.rejects(call("fl_bash", { command: "echo BAD >> full.txt", run_in_background: true, workdir: dir }), /limit/i);
  assert.equal(ctx.jobs.list(owner).length, before + 1);
  await call("job_kill", { job_id: task.jobId });
  assert.equal((await ctx.jobs.wait(task.jobId, 5000, owner)).status, "killed");

  const limited = await call("fl_bash", { ...args, timeoutMs: 1600 });
  assert.equal(limited.kind, "promoted");
  const end = await call("job_output", { job_id: limited.jobId, wait: true });
  assert.match(end.job.detail, /exit code: 124 \(timed out\)/);
  console.log("promotion: PASS abort before handoff, job_kill after handoff, explicit hard timeout");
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
  let shell;
  const install = (config = {}) => shell = ctx.plugin(mod, { enabled: true, binPath: process.env.FLASH_SH_TEST_BIN || mod.DEFAULT_BIN,
    approval: acl ? "sandboxed" : "off", allowNonWindows: true, ...config });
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
    if (process.platform === "win32") {
      policy.mode = "workspace-write";
      const handle = await call("fl_bash", { ...bg, command: "pwd; cd /tmp; pwd", workdir: "/tmp" });
      const pwd = await call("job_output", { job_id: handle.jobId, wait: true });
      const lines = pwd.text.trim().split(/\r?\n/);
      assert.equal(lines.length, 2, pwd.text);
      assert.equal(lines[0], lines[1]);
      assert.equal(mod.resolveWorkdir(lines[0], dir).toLowerCase(), handle.cwd.toLowerCase());
      assert.notEqual(handle.cwd.toLowerCase(), os.tmpdir().toLowerCase());
      console.log("ACL: PASS workspace-write private /tmp matches job cwd, pwd and cd /tmp");
    }
    policy.mode = "danger-full-access";
    console.log("ACL: PASS background read, enforced write denial, sensitive write refused before job admission");
  }
  // SHELL-11：真实宿主在推进游标后才按 outputLimitBytes 截 content。
  // 必须分别检查结构化结果、模型看到的文字和两份文件的原始内容。
  const withBudget = async maxOutputBytes => {
    ctx.registry.delete(mod);
    await delay(20);
    await install({ maxOutputBytes });
    await delay(10);
  };
  const rawJob = async n => {
    const pair = { stdout: "A".repeat(n), stderr: "B".repeat(n) };
    const { jobId } = await call("fl_bash", { ...bg, encoding: "raw",
      command: "printf " + pair.stdout + "; printf " + pair.stderr + " >&2" });
    const read = await call("job_output", { job_id: jobId, wait: true });
    assert.equal(read.job.status, "completed");
    assert.ok(Buffer.byteLength(lastJobContent) <= 256, lastJobContent);
    assert.ok(lastJobContent.includes(read.text), lastJobContent);
    assert.doesNotMatch(lastJobContent, /\[output truncated\]/);
    const second = await call("job_output", { job_id: jobId });
    assert.equal(second.text, "");
    assert.match(lastJobContent, /no new output/);
    return { pair, text: read.text };
  };
  await withBudget(1);
  const tiny = await rawJob(2);
  assert.doesNotMatch(tiny.text, /base64|unavailable/);
  assert.match(tiny.text, /\.stdout\.log/);
  assert.match(tiny.text, /\.stderr\.log/);
  mod.cleanupSessionSpill(agent.session);
  await withBudget(256);
  const small = await rawJob(18);
  for (const sample of Object.values(small.pair)) assert.ok(small.text.includes(Buffer.from(sample).toString("base64")));
  for (const room of [mod.SPILL_TOTAL_CAP, 173, 0]) {
    mod.cleanupSessionSpill(agent.session);
    mod._resetSpill({ used: mod.SPILL_TOTAL_CAP - room });
    try {
      const { pair, text } = await rawJob(150);
      if (!room) {
        assert.match(text, /unavailable/);
        assert.doesNotMatch(text, /full output|\.log/);
        continue;
      }
      if (room === 173) assert.match(text, /partial/);
      else assert.doesNotMatch(text, /partial|unavailable/);
      const [header, ...names] = text.split("\n");
      const dir = header.match(/ in (.*):$/)?.[1];
      assert.equal(names.length, 2, text);
      let total = 0;
      for (const channel of ["stdout", "stderr"]) {
        const file = names.find(f => f.endsWith("." + channel + ".log"));
        assert.ok(file, text);
        const bytes = fs.readFileSync(dir ? path.join(dir, file) : file);
        assert.deepEqual(bytes, Buffer.from(pair[channel]).subarray(0, bytes.length));
        total += bytes.length;
      }
      assert.equal(total, Math.min(300, room));
    } finally {
      mod.cleanupSessionSpill(agent.session);
      mod._resetSpill();
    }
  }
  console.log("host-jobs: PASS raw value/content, cursor, both spill files, partial, unavailable and 1-byte limit");
  const long = process.env.FLASH_SH_PROMOTION_LONG === "1";
  await shell.dispose();
  await install({ promoteOnTimeout: true, ...(long ? {} : { foregroundWaitMs: 750, timeoutMs: 1000, maxTimeoutMs: 10000 }) });
  await delay(10);
  if (typeof ctx.jobs.detach === "function" && typeof ctx.jobs.remove === "function") {
    await checkPromotion(long);
    if (!long) await checkPromotionStops();
  } else {
    assert(!long, "The long acceptance test requires DSH attached jobs");
    const count = ctx.jobs.list(owner).length;
    const ordinary = await call("fl_bash", { command: "sleep 3", workdir: dir });
    assert.equal(ordinary.timedOut, true);
    assert.equal(ordinary.jobId, undefined);
    assert.equal(ctx.jobs.list(owner).length, count);
    console.log("promotion: PASS legacy host retains foreground timeout");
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
