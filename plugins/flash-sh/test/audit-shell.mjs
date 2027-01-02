// SHELL-01..08 / 12 / 17：真实子进程与可控事件交错，所有配置和输出均位于临时目录。
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test, after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as mod from "../lib/index.js";
import { startBackground } from "../lib/fl-bash/jobs.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flb-audit-"));
process.env.DSH_HOME = dir;
for (const k of Object.keys(process.env)) if (/^DSH_(?:FLASH_SH|FL_BASH)(?:_|$)/.test(k)) delete process.env[k];
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const windows = process.platform === "win32" && process.arch === "x64";
const options = { command: "echo ok", cwd: dir, timeoutMs: 5000, maxOutputBytes: 256 };
const config = (extra = {}) => mod.resolveConfig({ enabled: true, allowNonWindows: true, approval: "off", ...extra }, {});
const agent = { id: "flb-test", session: { id: "flb-test", cwd: dir } };
const policy = { mode: "workspace-write", workspaceRoot: dir, sessionId: agent.id };
const sandbox = (confine, p = policy) => ({ sandbox: { confine }, sandboxPolicy: { resolve: () => p } });
const jobTools = { get: (name, owner) => owner === agent && ["job_output", "job_kill"].includes(name) ? { name } : undefined };
const makeTool = (services, opts = {}, cfg = {}, bin = process.execPath) =>
  mod.toolDefinition({ get: key => key === "tools" && services.jobs ? jobTools : services[key] }, config(cfg), bin, opts);
const timed = async (p, ms = 1000) => {
  let timer;
  try {
    return await Promise.race([p, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error("test timed out")), ms); })]);
  } finally { clearTimeout(timer); }
};
const until = async condition => {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await delay(15);
  }
  assert.fail("condition did not become true");
};
const fakeChild = () => Object.assign(new EventEmitter(), {
  stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  exitCode: null, signalCode: null, kill() {},
});
async function withSpawn(fn) {
  const original = childProcess.spawn;
  const children = [];
  childProcess.spawn = () => {
    const child = fakeChild();
    children.push(child);
    return child;
  };
  syncBuiltinESMExports();
  try { await fn(children); }
  finally { childProcess.spawn = original; syncBuiltinESMExports(); }
}
function jobsFixture() {
  const jobs = {
    start(spec) {
      jobs.log = "";
      const run = spec.run({ id: "job-1", append: text => { jobs.log += text; } });
      jobs.done = run.done;
      return "job-1";
    },
    kill() {},
  };
  return jobs;
}

test("SHELL-01: read errors settle once on direct, FSHR and adopted pipes", () => withSpawn(async children => {
  for (const channel of ["stdout", "stderr"]) {
    for (const mode of ["direct", "handshake", "adopted"]) {
      const ac = new AbortController();
      const adopted = mode === "adopted" ? fakeChild() : null;
      const n = children.length;
      const pending = mod.runFlashSh("mock", {
        ...options, signal: ac.signal, standbyChild: adopted,
        wrap: mode === "handshake" ? { argv: ["mock"], commandFrame: true } : null,
      });
      const child = adopted ?? children.at(-1);
      child[channel].emit("error", new Error("read fault"));
      child.stdout.emit("data", Buffer.from("FSHR"));
      child.stderr.emit("error", new Error("second fault"));
      ac.abort();
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
      child.emit("close", 7, null);
      child.stdout.emit("error", new Error("late"));
      const result = await timed(pending);
      assert.equal(result.exitCode, 1);
      assert.equal(result.truncated, true);
      assert.match(result.error, new RegExp(channel + " read failed"));
      assert.equal(children.length, n + (adopted ? 0 : 1));
      if (mode === "handshake") {
        assert.equal(child.stdin.readableLength, 0);
        assert.match(result.error, /script not sent/);
      }
    }
  }
  for (const cause of ["guard", "abort", "no-close"]) {
    const ac = new AbortController();
    const pending = mod.runFlashSh("mock", { ...options, signal: ac.signal, timeoutMs: 5, graceMs: 0, closeDeadlineMs: 25 });
    const child = children.at(-1);
    if (cause === "abort") ac.abort();
    if (cause === "guard") await delay(10);
    child.stderr.emit("error", new Error("bad pipe"));
    if (cause !== "no-close") child.emit("close", 0, null);
    const r = await timed(pending);
    assert.equal(r.exitCode, cause === "abort" ? 130 : cause === "guard" ? 124 : 1);
    assert.equal(r.timedOut, cause === "guard");
  }
}));

test("SHELL-01: broken version probes and idle slots cannot be adopted", () => withSpawn(async children => {
  for (const Pool of [mod.StandbyPool, mod.SandboxedStandbyPool]) {
    const probe = new Pool("mock", { enabled: true, isBundled: false });
    try {
      probe.probeVersion();
      const p = children.at(-1);
      p.stdout.write("flash-sh 1.2.7");
      p.stdout.emit("error", new Error("probe failed"));
      p.emit("close", 0);
      assert.equal(probe.probeState, "unsupported");
      assert.equal(probe.probeTimer, undefined);
    } finally { probe.dispose(); }
    for (const mode of ["waiting", "ready", "destroyed"]) {
      const pool = new Pool("mock", { enabled: true, isBundled: true });
      try {
        await pool.warm({ policy, sandbox: { confine: argv => ({ argv, enforcement: "partial" }) } });
        const child = children.at(-1);
        const key = pool.slots?.keys().next().value;
        if (mode !== "waiting") child.stdout.write("FSHR");
        if (mode === "destroyed") child.stderr.destroy();
        else child.stderr.emit("error", new Error("idle failed"));
        assert.equal(pool.take(key), null);
        child.stdout.emit("error", new Error("late"));
        child.emit("error", new Error("late child error"));
        assert.equal(pool.slots?.size ?? Number(!!pool.slot), 0);
      } finally { pool.dispose(); }
    }
  }
}));

const runnerFailureRules = [{ allowedExitCodes: [127], fatalSignatures: ["runner: init failure"], informationalLines: ["runner: init failure ignored"] }];
test("SHELL-02: cancellation wins over late workspace, approval, confine and standby providers", () => withSpawn(async children => {
  for (const stage of ["cwd", "approval", "escalation", "confine", "read-only", "standby"]) {
    const waiting = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const block = () => { entered.resolve(); return waiting.promise; };
    const state = new mod.SandboxState();
    const ac = new AbortController();
    const p = stage === "read-only" ? { ...policy, mode: "read-only" } : policy;
    const services = { ...sandbox(block, p), approval: { request: block } };
    if (stage === "cwd") services.workingDirectory = { ensure: block };
    const pool = stage === "standby" ? { canUse: () => true, hasReady: () => true, take: () => assert.fail("cancelled standby taken") } : null;
    const tool = makeTool(services, { sandboxState: state, sandboxStandbyPool: pool }, { approval: "sandboxed" });
    const args = { command: stage === "approval" || stage === "read-only" ? "echo x > package.json" : "pwd" };
    if (stage === "escalation") Object.assign(args, { sandbox_permissions: "danger-full-access", justification: "test" });
    const pending = tool.execute(args, { agent, signal: ac.signal });
    await timed(entered.promise);
    ac.abort();
    await assert.rejects(timed(pending), { name: "AbortError" });
    if (stage === "cwd") waiting.reject(new Error("late rejection"));
    else waiting.resolve(stage === "approval" || stage === "escalation" ? "allowed-once" : { argv: ["mock"], enforcement: "full" });
    await delay(0);
    assert.equal(state.confinedOnce, false);
    assert.equal(children.length, 0);
  }
}));

test("SHELL-02/08: cancellation preserves first-run diagnosis, independent of preview and encoding", () => withSpawn(async children => {
  for (const encoding of ["utf-8", "raw"]) {
    const state = new mod.SandboxState();
    const entered = Promise.withResolvers();
    const ac = new AbortController();
    const blocked = Promise.withResolvers();
    const services = sandbox(() => { entered.resolve(); return blocked.promise; });
    const tool = makeTool(services, { sandboxState: state }, { encoding, maxOutputBytes: 20 });
    const pending = tool.execute({ command: "pwd" }, { agent, signal: ac.signal });
    await timed(entered.promise);
    ac.abort();
    await assert.rejects(timed(pending), { name: "AbortError" });
    blocked.resolve({ argv: ["mock"], enforcement: "full" });
    services.sandbox.confine = argv => ({ argv, enforcement: "partial", runnerFailureRules, denialSignatures: ["access denied"] });
    const simulate = async (chunks, command = "pwd") => {
      const before = children.length;
      const run = tool.execute({ command }, { agent });
      await until(() => children.length > before);
      const child = children.at(-1);
      for (const chunk of chunks) child.stderr.write(chunk);
      child.emit("close", 127, null);
      return run;
    };
    const fatal = [Buffer.alloc(100000, 88), Buffer.from([0xff]), "Runner: Ini", "t failure", Buffer.alloc(100000, 89)];
    await assert.rejects(simulate(fatal), /SANDBOX_UNAVAILABLE.*runner failure/);
    assert.equal(state.confinedOnce, false);
    const info = await simulate(["Runner: init failure ign", "ored\r", "\nxx ACCESS DE", "NIED\n"]);
    assert.equal(info.sandbox.denied, true);
    assert.equal(state.confinedOnce, true);
    if (windows) await assert.rejects(simulate(fatal, "echo " + "x".repeat(17000)), /before handshake; script not sent/);
    mod.cleanupSessionSpill(agent.session);
  }
}));

test("SHELL-07: jobs fail on spawn/handshake failure, executed 1, 7 and 127 stay completed", async () => {
  const jobs = jobsFixture();
  const args = { command: "pwd", run_in_background: true };
  for (const routes of [{}, sandbox(() => {}, { ...policy, mode: "danger-full-access" })]) {
    const tool = makeTool({ ...routes, jobs }, {}, {}, path.join(dir, "does-not-exist.exe"));
    await tool.execute(args, { agent });
    const outcome = await jobs.done;
    assert.equal(outcome.status, "failed");
    assert.match(outcome.detail, /could not start process/);
  }
  for (const code of [1, 7, 127]) {
    const services = sandbox(() => ({ argv: [process.execPath, "-e", "process.exit(" + code + ")"], enforcement: "partial" }));
    await makeTool({ ...services, jobs }).execute(args, { agent });
    const outcome = await jobs.done;
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.exitCode, code);
  }
  const wrap = { argv: [process.execPath, "-e", "process.exit(1)"], enforcement: "partial", commandFrame: true };
  const other = await import("../lib/fl-bash/standby.js?other-provider");
  startBackground(jobs, { agent }, options, "", null, opts => other.runFlashSh("mock", { ...opts, wrap }), { resultMarks: () => [] });
  const unsent = await jobs.done;
  assert.equal(unsent.status, "failed");
  assert.match(unsent.detail, /script not sent/);
  if (windows) {
    await makeTool({ ...sandbox(() => wrap), jobs }).execute({ ...args, command: "echo " + "x".repeat(17000) }, { agent });
    assert.equal((await jobs.done).status, "failed");
    assert.match(jobs.log, /script not sent/);
  }
});

function registryFixture() {
  mod.setPresetsIntent("none");
  const listeners = [];
  const reg = {
    layers: {}, calls: 0, get: () => reg.current,
    register(def) {
      reg.calls++;
      reg.beforeRegister?.(def);
      assert.ok(!reg.current);
      reg.current = def;
      return () => {
        if (reg.current !== def) return;
        reg.current = undefined;
        reg.changed();
      };
    },
    changed() { for (const listener of listeners) listener(); },
    add(owner, services = {}, cfg = {}) {
      const hooks = {};
      const ctx = {
        get: key => key === "tools" ? reg : services[key],
        logger: { info() {}, warn() {}, error() {} },
        effect(fn) { ctx.release = fn(); },
        on(event, fn) { if (event === "tools/change") listeners.push(fn); else hooks[event] = fn; },
        inject(_deps, fn) { ctx.loadJobs = () => fn({ jobs: jobsFixture(), effect(factory) { ctx.unloadJobs = factory(); } }); },
        disposeAgent() { hooks["agent/disposed"]({ agent }); },
      };
      mod.createPlugin({ owner }).apply(ctx, config({ binPath: process.execPath, ...cfg }));
      return ctx;
    },
    owner() { return mod.claimsSnapshot(reg).find(c => c.active)?.owner; },
  };
  return reg;
}

test("SHELL-02: agent and plugin disposal release a non-cooperative confine provider", async () => {
  for (const action of ["disposeAgent", "release"]) {
    const reg = registryFixture();
    const entered = Promise.withResolvers();
    const ctx = reg.add("fl-bash", sandbox((_argv, _policy, signal) => {
      entered.resolve(signal);
      return new Promise(() => {});
    }));
    try {
      const pending = reg.current.execute({ command: "pwd" }, { agent });
      const signal = await timed(entered.promise);
      ctx[action]();
      await assert.rejects(timed(pending), { name: "AbortError" });
      assert.ok(signal.aborted);
    } finally { if (action !== "release") ctx.release(); }
  }
});

test("SHELL-04: failed registration retries once or restores the live provider without masking third parties", () => {
  for (const fail of ["once", "persistent", "third-party"]) {
    const reg = registryFixture();
    const first = reg.add("fl-bash");
    const previous = reg.current;
    const foreign = { name: "fl_bash" };
    reg.beforeRegister = def => {
      if (def === previous || (fail === "once" && reg.calls !== 2)) return;
      if (fail === "third-party") reg.current = foreign;
      throw new Error("fixture registration failed");
    };
    const bundle = reg.add("dsh-flash-presets");
    try {
      assert.ok(reg.calls <= 4);
      if (fail === "third-party") {
        assert.equal(reg.current, foreign);
        assert.equal(reg.owner(), undefined);
        reg.current = undefined;
        reg.beforeRegister = undefined;
        reg.changed();
      }
      assert.equal(reg.owner(), fail === "persistent" ? "fl-bash" : "dsh-flash-presets");
      assert.equal(typeof reg.current.execute, "function");
    } finally {
      reg.beforeRegister = undefined;
      bundle.release();
      assert.equal(reg.owner(), "fl-bash");
      first.release();
      assert.equal(reg.current, undefined);
    }
  }
  const reg = registryFixture();
  const ctx = reg.add("fl-bash");
  try {
    for (const action of ["loadJobs", "unloadJobs"]) {
      let transient = true;
      reg.beforeRegister = () => {
        if (transient) { transient = false; throw new Error("temporary"); }
      };
      ctx[action]();
      assert.equal(!!reg.current.parameters.properties.run_in_background, action === "loadJobs");
      assert.equal(reg.owner(), "fl-bash");
    }
    reg.beforeRegister = d => { if (d.parameters.properties.run_in_background) throw new Error("unsupported"); };
    ctx.loadJobs();
    assert.equal(typeof reg.current.execute, "function");
    assert.equal(reg.owner(), "fl-bash");
  } finally { ctx.release(); }
});

test("SHELL-05: old commands finish without rewarming after handover or hand-back", async () => {
  for (const confined of [false, true]) {
    const Pool = confined ? mod.SandboxedStandbyPool : mod.StandbyPool;
    const original = Pool.prototype.scheduleWarm;
    let scheduled = 0;
    Pool.prototype.scheduleWarm = () => { scheduled++; };
    try {
      await withSpawn(async children => {
        const reg = registryFixture();
        const services = confined ? sandbox(argv => ({ argv, enforcement: "partial" })) : {};
        const first = reg.add("fl-bash", services);
        try {
          for (const handBack of [false, true]) {
            const n = children.length;
            const pending = reg.current.execute({ command: "echo tracked" }, { agent });
            await until(() => children.length > n);
            const bundle = reg.add("dsh-flash-presets");
            if (handBack) bundle.release();
            children[n].stdout.write("finished");
            children[n].emit("close", 0);
            assert.equal((await pending).stdout, "finished");
            assert.equal(scheduled, 0);
            if (!handBack) bundle.release();
          }
          const n = children.length;
          const active = reg.current.execute({ command: "echo active" }, { agent });
          await until(() => children.length > n);
          children[n].emit("close", 0);
          await active;
          assert.equal(scheduled, 1);
        } finally { first.release(); }
      });
    } finally { Pool.prototype.scheduleWarm = original; }
  }
});

test("SHELL-05: eviction cancels in-flight warmup even if confine returns late", () => withSpawn(async children => {
  const pool = new mod.SandboxedStandbyPool("mock", { enabled: true, isBundled: true });
  const pending = Promise.withResolvers();
  try {
    const warm = pool.warm({ sandbox: { confine: () => pending.promise }, policy });
    pool.evict();
    pending.resolve({ argv: ["mock"], enforcement: "partial" });
    assert.equal(await warm, false);
    assert.equal(children.length, 0);
    assert.equal(pool.readyCount, 0);
  } finally { pool.dispose(); }
}));

test("SHELL-03/06: actual Windows /tmp, private runner, background cwd and relative executable", { skip: !windows }, async () => {
  const relative = path.relative(process.cwd(), mod.DEFAULT_BIN);
  const cfg = config({ binPath: relative });
  assert.equal(cfg.binPath, mod.DEFAULT_BIN);
  assert.equal(mod.resolveConfig({}, { DSH_FL_BASH_BIN: relative }).binPath, mod.DEFAULT_BIN);
  const bin = mod.decide(cfg).bin;
  const pool = new mod.StandbyPool(bin, { enabled: true, isBundled: false });
  const confinedPool = new mod.SandboxedStandbyPool(bin, { enabled: true, isBundled: true });
  const host = path.join(dir, "host-tmp");
  const priv = path.join(dir, "private-tmp");
  const child = path.join(priv, "private-only");
  fs.mkdirSync(host);
  fs.mkdirSync(child, { recursive: true });
  const old = process.env.TMPDIR;
  const runner = path.join(dir, "runner.cjs");
  fs.writeFileSync(runner, [
    "const argv = process.argv.slice(process.argv.indexOf('--') + 1);",
    "const r = require('node:child_process').spawnSync(argv[0], argv.slice(1), { stdio:'inherit', windowsHide:true });",
    "process.exit(r.status ?? 1);",
  ].join("\n"));
  const jobs = jobsFixture();
  const services = sandbox(argv => ({
    argv: [process.execPath, runner, "--mode", "workspace-write", "--temp", priv,
      "--write-sid", "workspace", "--temp-write-sid", "temp", "--", ...argv],
    enforcement: "partial",
  }));
  function checkPwd(text, expected) {
    const lines = text.trim().split(/\r?\n/);
    assert.equal(lines.length, 2, text);
    assert.equal(lines[0], lines[1]);
    assert.equal(mod.resolveWorkdir(lines[0], dir).toLowerCase(), expected.toLowerCase());
  }
  try {
    process.env.TMPDIR = host;
    const plain = mod.toolDefinition({ get() {} }, cfg, bin, { standbyPool: pool });
    const args = { command: "pwd; cd /tmp; pwd", workdir: "/tmp" };
    checkPwd((await plain.execute(args, { agent })).stdout, host);
    await until(() => pool.slot?.ready);
    checkPwd((await plain.execute(args, { agent })).stdout, host);
    assert.equal(pool.hits, 1);
    const tool = makeTool({ ...services, jobs }, { sandboxStandbyPool: confinedPool }, {}, bin);
    checkPwd((await tool.execute(args, { agent })).stdout, priv);
    await until(() => confinedPool.hasReady());
    const nested = { workdir: "/tmp/private-only", command: "pwd; cd /tmp/private-only; pwd" };
    checkPwd((await tool.execute(nested, { agent })).stdout, child);
    assert.equal(confinedPool.hits, 1);
    const handle = await tool.execute({ ...nested, run_in_background: true }, { agent });
    assert.equal(handle.cwd, child);
    assert.equal((await jobs.done).status, "completed");
    checkPwd(jobs.log, child);
    await assert.rejects(tool.execute({ ...nested, workdir: "/tmp/no-such-dir" }, { agent }), e => e.message.includes(path.join(priv, "no-such-dir")));
    const dead = { canUse: () => true, hasReady: () => true, scheduleWarm() {}, take: () => Object.assign(fakeChild(), { exitCode: 1 }) };
    const retry = makeTool(services, { sandboxStandbyPool: dead }, {}, bin);
    checkPwd((await retry.execute(nested, { agent })).stdout, child);
  } finally {
    if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old;
    pool.dispose(true);
    confinedPool.dispose(true);
  }
});

test("SHELL-12/17: one-byte capture, cross-module quota, FIFO, shared session cleanup and exit", async () => {
  const a = await import("../lib/fl-bash/spill.js?standalone");
  const b = await import("../lib/fl-bash/spill.js?presets");
  const session = {};
  const cap = a.SPILL_TOTAL_CAP;
  a._resetSpill({ used: cap - 2 });
  try {
    const active = new a.Capture(1, "stdout", session);
    active.push(Buffer.from("AB"));
    assert.ok(active.truncated);
    assert.ok(active.text().endsWith("B"));
    assert.equal(b.spillUsage().used, cap);
    const denied = new b.Capture(1, "stderr", session);
    denied.push(Buffer.from("CD"));
    denied.finish();
    assert.equal(denied.spillCapped, true);
    active.finish();
    assert.equal(fs.readFileSync(active.file, "utf8"), "AB");
    const next = new b.Capture(1, "stdout", session);
    next.push(Buffer.from("EF"));
    assert.equal(fs.existsSync(active.file), false);
    assert.equal(a.spillUsage().used, cap);
    assert.equal(a.cleanupSessionSpill(session), true);
    assert.equal(next.fd, undefined);
    assert.equal(b.spillUsage().used, cap - 2);
    assert.equal(b.cleanupSessionSpill(session), false);
  } finally { a.cleanupSessionSpill(session); a._resetSpill(); }
  const url = new URL("../lib/fl-bash/spill.js", import.meta.url);
  const script = [
    "const count = process.listenerCount('exit'); const files = [];",
    "for(const key of ['standalone','presets']) {",
    "  const mod = await import(" + JSON.stringify(url.href) + " + '?' + key);",
    "  const c = new mod.Capture(1, 'stdout', {}); c.push(Buffer.from('AB')); c.finish(); files.push(c.file);",
    "}",
    "console.log(JSON.stringify([process.listenerCount('exit') - count, ...files]));",
  ].join("\n");
  const exit = childProcess.spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(exit.status, 0, exit.stderr);
  const [listeners, ...files] = JSON.parse(exit.stdout);
  assert.equal(listeners, 1);
  for (const file of files) assert.equal(fs.existsSync(file), false);
});
