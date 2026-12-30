#!/usr/bin/env node
// SandboxedStandbyPool 跨平台单元测试（Windows / Linux 均可直接运行，不依赖真实 DSH）：
//   · sandboxStandbyEnv：seam-managed 私有 TEMP/TMP 同步、agentless 临时目录跳过、read-only / bwrap 透传
//   · sandboxStandbyKey：mode / workspace / temp / SID / enforcement 任一变化即分桶
//   · SandboxedStandbyPool：命中 / 未命中 / 续热 / 模式隔离 / LRU maxSlots / evictSession
//   · 单次升级（sandbox_permissions）绝不取槽也不预热
//   · 预热子进程写入前失效时 fail-closed retryRun（重新 confine 直启，绝不降级无沙箱；confine 失败则抛 SANDBOX_UNAVAILABLE）
//   · 坏魔数协议保护（仅停用待命池，绝不污染前台 sandboxState.broken）
//   · 环境变量开关（DSH_FL_BASH_SANDBOX_STANDBY=0 / DSH_FL_BASH_NO_STANDBY=1）与旧版 --version 探测
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
const mod = await import(pathToFileURL(path.join(here, "..", "lib", "index.js")).href);

let passed = 0;
let failed = 0;
const ok = (cond, label, extra = "") => {
  if (cond) { passed += 1; console.log("  ✓ " + label); }
  else { failed += 1; console.log("  ✖ " + label + (extra ? "  " + String(extra).slice(0, 400) : "")); }
};
const rejects = async (p, re, label) => {
  try { await p; ok(false, label, "did not throw"); } catch (e) { ok(re.test(String(e && e.message)), label, e && e.message); }
};
const waitUntil = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 15));
  return Boolean(fn());
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flb-sbs-"));
const ws = fs.mkdtempSync(path.join(os.homedir(), "flb-sbs-ws-"));
const fakeBin = path.join(tmp, "fake-standby-bin.mjs");
const fakeRunner = path.join(tmp, "fake-standby-runner.mjs");

// 在任何平台模拟 runner 于握手前退出。未收到握手时不能把 0 当成功，也不能覆盖实际的非零码。
for (const code of [0, 127]) {
  const r = await mod.runFlashSh(fakeBin, {
    cwd: ws, command: "echo fixture", timeoutMs: 5000, maxOutputBytes: 1024,
    wrap: { commandFrame: true, argv: [process.execPath, "-e", "process.exitCode = " + code] },
  });
  ok(r.exitCode === (code || 1) && !r.timedOut && /script not sent/.test(r.error),
    "握手前退出 " + code + " 保留失败状态并标记脚本未发送", JSON.stringify(r));
}

// 模拟 flash-sh：支持 --version、--standby（FSHR 握手 + FSH1 解码）与 -c 直启
fs.writeFileSync(fakeBin, `import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write("flash-sh ${version}\\n");
  process.exit(0);
}
if (args[0] === "--standby") {
  process.stdout.write("FSHR");
  const chunks = [];
  process.stdin.on("data", (c) => chunks.push(c));
  process.stdin.on("end", () => {
    const buf = Buffer.concat(chunks);
    if (buf.length === 0) process.exit(0);
    if (buf.length < 16 || buf.subarray(0, 4).toString("ascii") !== "FSH1") process.exit(2);
    let off = 4;
    const timeoutMs = Number(buf.readBigUInt64LE(off)); off += 8;
    const readStr = () => { const n = buf.readUInt32LE(off); off += 4; const s = buf.subarray(off, off + n).toString("utf8"); off += n; return s; };
    const cwd = readStr();
    const cmd = readStr();
    const envCount = buf.readUInt32LE(off); off += 4;
    const env = {};
    for (let i = 0; i < envCount; i++) env[readStr()] = readStr();
    process.stdout.write(JSON.stringify({ via: "standby", cmd, cwd, timeoutMs, temp: env.TEMP ?? null, tmp: env.TMP ?? null, tag: process.env.FAKE_SANDBOX_TAG ?? null, session: env.DSH_SESSION_ID, call: env.DSH_CALL, warmSession: process.env.DSH_SESSION_ID, encoding: env.PYTHONIOENCODING, utf8: env.PYTHONUTF8 }) + "\\n");
    process.exit(0);
  });
} else {
  const i = args.indexOf("-c");
  const cmd = i >= 0 ? args[i + 1] : "";
  process.stdout.write(JSON.stringify({ via: "direct", cmd, cwd: process.cwd(), temp: process.env.TEMP ?? null, tag: process.env.FAKE_SANDBOX_TAG ?? null, session: process.env.DSH_SESSION_ID, call: process.env.DSH_CALL, encoding: process.env.PYTHONIOENCODING, utf8: process.env.PYTHONUTF8 }) + "\\n");
  process.exit(0);
}
`);

// 跨平台假 runner：用 node.exe 执行 fakeBin（Windows/Linux 均可直接 spawn）
fs.writeFileSync(fakeRunner, `import { spawn } from "node:child_process";
const a = process.argv.slice(2);
const sep = a.indexOf("--");
const head = sep >= 0 ? a.slice(0, sep) : [];
const rest = sep >= 0 ? a.slice(sep + 1) : a;
const modeIdx = head.indexOf("--mode");
const mode = modeIdx >= 0 ? head[modeIdx + 1] : "workspace-write";
const tempIdx = head.indexOf("--temp");
const temp = tempIdx >= 0 ? head[tempIdx + 1] : "";
const banner = head.includes("--bad-banner");
if (banner) process.stdout.write("BAD!");
const env = { ...process.env, FAKE_SANDBOX_TAG: mode + "|" + temp };
if (mode === "workspace-write" && temp) { env.TEMP = temp; env.TMP = temp; }
const child = spawn(process.execPath, rest, { stdio: "inherit", env });
child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
`);

console.log("fl-bash 沙箱待命池（SandboxedStandbyPool）单元测试");

// ── 1. sandboxStandbyEnv ──
{
  const base = { PATH: "/usr/bin", Temp: "C:\\ambient\\tmp", tmp: "C:\\ambient\\tmp2", HOME: "C:\\Users\\x" };
  const seamArgv = [process.execPath, "runner.js", "--workspace", "C:\\ws", "--temp", "C:\\priv\\dsh-1", "--mode", "workspace-write", "--write-sid", "S-1-4-1", "--temp-write-sid", "S-1-4-2", "--", "flash-sh.exe", "--standby"];
  const r1 = mod.sandboxStandbyEnv(base, seamArgv);
  ok(r1.supported === true && r1.tempDir === "C:\\priv\\dsh-1" && r1.env.TEMP === "C:\\priv\\dsh-1" && r1.env.TMP === "C:\\priv\\dsh-1" && !("Temp" in r1.env) && !("tmp" in r1.env) && r1.env.HOME === "C:\\Users\\x", "seam-managed workspace-write：清除大小写变体并把 TEMP/TMP 同步为私有 --temp");

  const eqArgv = [process.execPath, "runner.js", "--workspace=C:\\ws", "--temp=C:\\priv\\dsh-2", "--mode=workspace-write", "--write-sid=S-1-4-1", "--temp-write-sid=S-1-4-2", "--", "flash-sh.exe", "--standby"];
  const r2 = mod.sandboxStandbyEnv(base, eqArgv);
  ok(r2.supported === true && r2.env.TEMP === "C:\\priv\\dsh-2" && r2.env.TMP === "C:\\priv\\dsh-2", "等号写法（--mode=... --temp=...）同样识别");

  const agentlessArgv = [process.execPath, "runner.js", "--workspace", "C:\\ws", "--temp", "C:\\ambient", "--mode", "workspace-write", "--", "flash-sh.exe", "--standby"];
  const r3 = mod.sandboxStandbyEnv(base, agentlessArgv);
  ok(r3.supported === false && r3.reason === "ephemeral-temp", "agentless workspace-write（无 SID）：返回 ephemeral-temp 跳过待命");

  const halfSidArgv = [process.execPath, "runner.js", "--workspace", "C:\\ws", "--temp", "C:\\ambient", "--mode", "workspace-write", "--write-sid", "S-1-4-1", "--", "flash-sh.exe", "--standby"];
  ok(mod.sandboxStandbyEnv(base, halfSidArgv).supported === false, "缺少 --temp-write-sid 时同样跳过待命");

  const roArgv = [process.execPath, "runner.js", "--workspace", "C:\\ws", "--temp", "C:\\ambient", "--mode", "read-only", "--", "flash-sh.exe", "--standby"];
  const r4 = mod.sandboxStandbyEnv(base, roArgv);
  ok(r4.supported === true && r4.env === base, "read-only 模式直接透传 baseEnv");

  const bwrapArgv = ["bwrap", "--ro-bind", "/", "/", "--tmpfs", "/tmp", "--bind", "/ws", "/ws", "--", "/bin/flash-sh", "--standby"];
  const r5 = mod.sandboxStandbyEnv(base, bwrapArgv);
  ok(r5.supported === true && r5.env === base, "Linux bwrap 直接透传 baseEnv");
}

// ── 2. sandboxStandbyKey ──
{
  const k1 = mod.sandboxStandbyKey({ argv: ["r", "--mode", "workspace-write", "--temp", "t1", "--", "b", "--standby"], enforcement: "partial" });
  const k2 = mod.sandboxStandbyKey({ argv: ["r", "--mode", "workspace-write", "--temp", "t1", "--", "b", "--standby"], enforcement: "partial" });
  const k3 = mod.sandboxStandbyKey({ argv: ["r", "--mode", "read-only", "--temp", "t1", "--", "b", "--standby"], enforcement: "partial" });
  const k4 = mod.sandboxStandbyKey({ argv: ["r", "--mode", "workspace-write", "--temp", "t2", "--", "b", "--standby"], enforcement: "partial" });
  const k5 = mod.sandboxStandbyKey({ argv: ["r", "--mode", "workspace-write", "--temp", "t1", "--", "b", "--standby"], enforcement: "full" });
  ok(k1 === k2 && k1 !== k3 && k1 !== k4 && k1 !== k5, "sandboxStandbyKey：同配置一致，mode / temp / enforcement 任一不同即分桶");
}

// ── 3. 完整工具链：冷启动 → 后台预热 → 命中（私有 TEMP 保持）→ 模式隔离 → 单次升级不预热 ──
{
  const confineCalls = [];
  const state = { mode: "workspace-write", banner: false, throwDirect: false };
  const tempOf = (sid) => path.join(tmp, "priv-" + sid);
  const sandbox = {
    async confine(argv, policy) {
      confineCalls.push({ argv: [...argv], policy: { ...policy } });
      if (state.throwDirect && argv.includes("-c")) throw Object.assign(new Error("confine boom"), { code: "SANDBOX_UNAVAILABLE" });
      const sid = policy.sessionId ?? "anon";
      const priv = tempOf(sid);
      const head = [process.execPath, fakeRunner, "--workspace", policy.workspaceRoot, "--temp", priv, "--mode", policy.mode];
      if (policy.mode === "workspace-write" && policy.sessionId) {
        head.push("--write-sid", "S-1-4-ws", "--temp-write-sid", "S-1-4-" + sid);
      }
      if (state.banner) head.push("--bad-banner");
      if (state.padding) head.push("--padding", state.padding);
      return {
        argv: [...head, "--", ...argv],
        enforcement: "partial",
        denialSignatures: ["permission denied"],
        runnerFailureRules: [{ allowedExitCodes: [127], fatalSignatures: ["windows-acl-run: "] }],
      };
    },
  };
  const services = {
    sandbox,
    shellEnv: { collect: exec => ({ DSH_SESSION_ID: exec.agent.session.id, DSH_CALL: exec.callId }) },
    sandboxPolicy: { resolve: ({ session: s, mode: m } = {}) => ({ mode: m ?? state.mode, workspaceRoot: ws, ...(s ? { sessionId: s.id } : {}) }) },
    approval: { request: async () => "allowed-once" },
  };
  const pool = new mod.SandboxedStandbyPool(fakeBin, { enabled: true, isBundled: true, maxSlots: 2 });
  const def = mod.toolDefinition({ get: (n) => services[n] }, mod.resolveConfig({ enabled: true }, {}), fakeBin, { sandboxStandbyPool: pool });
  const exec1 = { agent: { session: { id: "s1", header: { cwd: ws }, cwd: ws } }, callId: "c1" };

  // 长脚本冷启动不能依赖池命中。runner 仍负责隔离，只有一次握手、一次传输。
  if (process.platform === "win32") {
    const cold = mod.toolDefinition({ get: (n) => services[n] }, mod.resolveConfig({ enabled: true, maxOutputBytes: 200000 }, {}), fakeBin);
    const command = "# " + "x".repeat(40000) + "\necho long";
    const value = await cold.execute({ command }, exec1);
    const payload = JSON.parse(value.stdout);
    ok(value.exitCode === 0 && payload.via === "standby" && payload.cmd === command && payload.session === "s1"
      && payload.tag === "workspace-write|" + tempOf("s1") && payload.temp === tempOf("s1")
      && confineCalls.length === 1 && confineCalls[0].argv.join("|") === fakeBin + "|--standby",
      "Windows 长脚本经原沙箱传输，保留完整命令与私有 TEMP");
    state.banner = true;
    const bad = await cold.execute({ command }, exec1);
    ok(bad.exitCode === 1 && !bad.timedOut && bad.stdout === "" && /script not sent.*handshake/.test(bad.error)
      && confineCalls.length === 2, "坏握手不发送长脚本、不回退重放", bad.error);
    state.banner = false;
    confineCalls.length = 0;
    // 脚本自身的转义长度尚未超限，加上 runner 才越过 CreateProcessW 的上限。
    state.padding = "x".repeat(600);
    const quoted = "# " + '"'.repeat(16200) + "\necho quoted";
    const wrapped = await cold.execute({ command: quoted }, exec1);
    const framed = JSON.parse(wrapped.stdout);
    ok(wrapped.exitCode === 0 && framed.via === "standby" && framed.cmd === quoted
      && framed.tag === "workspace-write|" + tempOf("s1") && framed.temp === tempOf("s1")
      && confineCalls.at(-1).argv.join("|") === fakeBin + "|--standby",
      "Windows 引号密集脚本按完整 runner 命令行选择帧传输，保持沙箱与私有 TEMP");
    delete state.padding;
    confineCalls.length = 0;
  }

  // 第一次：冷启动走 direct，然后后台预热
  const oldEncoding = process.env.PYTHONIOENCODING;
  delete process.env.PYTHONIOENCODING;
  const r1 = await def.execute({ command: "echo first" }, exec1);
  const p1 = JSON.parse(r1.stdout);
  ok(p1.session === "s1" && p1.call === "c1", "沙箱冷启动传入本次调用的受管 DSH_*");
  ok(r1.exitCode === 0 && p1.via === "direct" && p1.cmd === "echo first" && pool.hits === 0, "首次冷启动走 direct confine");
  ok(await waitUntil(() => pool.readyCount === 1), "首次完成后后台预热 FSHR 就绪");

  // 第二次：命中沙箱待命，且 TEMP/TMP = 该会话私有目录
  const r2 = await def.execute({ command: "echo second" }, { ...exec1, callId: "next" });
  const p2 = JSON.parse(r2.stdout);
  const expectedEncoding = process.platform === "win32" ? "utf-8" : undefined;
  ok([p1, p2].every(p => p.encoding === expectedEncoding && p.utf8 === process.env.PYTHONUTF8) &&
    process.env.PYTHONIOENCODING === undefined, "沙箱直启和待命帧仅在 Windows 默认 Python 管道 UTF-8，不改变文件编码或宿主环境");
  if (oldEncoding !== undefined) process.env.PYTHONIOENCODING = oldEncoding;
  ok(p2.session === "s1" && p2.call === "next" && p2.warmSession === undefined, "待命进程预热不带会话信息，执行帧按次刷新 DSH_*");
  ok(r2.exitCode === 0 && p2.via === "standby" && p2.cmd === "echo second" && pool.hits === 1 && p2.temp === tempOf("s1") && p2.tmp === tempOf("s1") && p2.tag === "workspace-write|" + tempOf("s1"), "第二次命中沙箱待命并保持会话私有 TEMP/TMP", JSON.stringify(p2));
  ok(await waitUntil(() => pool.readyCount === 1), "命中后自动后台续热");

  // 切换到 read-only：不串用 workspace-write 槽位，且单次升级到 workspace-write 不取槽、不预热
  state.mode = "read-only";
  const r3 = await def.execute({ command: "echo ro1" }, exec1);
  const p3 = JSON.parse(r3.stdout);
  ok(p3.via === "direct" && p3.tag === "read-only|" + tempOf("s1") && pool.hits === 1, "切换 read-only 后不串用 workspace-write 槽位");
  ok(await waitUntil(() => pool.readyCount === 2), "read-only 预热后与 workspace-write 槽位共存（maxSlots=2）");

  const r4 = await def.execute({ command: "echo ro2" }, exec1);
  const p4 = JSON.parse(r4.stdout);
  ok(p4.via === "standby" && p4.tag === "read-only|" + tempOf("s1") && pool.hits === 2, "read-only 第二次命中 read-only 槽位");
  ok(await waitUntil(() => pool.readyCount === 2), "read-only 续热完成");

  // 单次升级（read-only → workspace-write）：绝不从池中取 workspace-write 槽位，也不额外预热
  const warmsBeforeEsc = pool.warms;
  const hitsBeforeEsc = pool.hits;
  const rEsc = await def.execute({ command: "echo esc", sandbox_permissions: "workspace-write", justification: "one-shot write" }, exec1);
  const pEsc = JSON.parse(rEsc.stdout);
  ok(pEsc.via === "direct" && pool.hits === hitsBeforeEsc && pool.warms === warmsBeforeEsc, "单次升级绝不取槽也不预热", JSON.stringify({ pEsc, hits: pool.hits, warms: pool.warms }));

  // LRU maxSlots=2 与 evictSession：引入 s2、s3
  state.mode = "workspace-write";
  const exec2 = { agent: { session: { id: "s2", header: { cwd: ws }, cwd: ws } }, callId: "c2" };
  const exec3 = { agent: { session: { id: "s3", header: { cwd: ws }, cwd: ws } }, callId: "c3" };
  await def.execute({ command: "echo s2" }, exec2);
  ok(await waitUntil(() => [...pool.slots.values()].some((e) => e.sessionId === "s2" && e.ready)), "s2 预热就绪");
  ok(pool.slots.size <= 2, "LRU 上限 maxSlots=2 严格生效", "size=" + pool.slots.size);
  await def.execute({ command: "echo s3" }, exec3);
  ok(await waitUntil(() => [...pool.slots.values()].some((e) => e.sessionId === "s3" && e.ready)), "s3 预热就绪");
  ok(pool.slots.size === 2 && ![...pool.slots.values()].some((e) => e.sessionId === "s1"), "最老的 s1 槽位被 LRU 淘汰", JSON.stringify([...pool.slots.values()].map((e) => e.sessionId)));

  pool.evictSession("s2");
  ok(![...pool.slots.values()].some((e) => e.sessionId === "s2") && [...pool.slots.values()].some((e) => e.sessionId === "s3"), "evictSession 只回收目标会话，保留其他会话槽位");
  pool.dispose(true);
}

// 静默命令提交后管道失败或进程收到信号，不能假设写操作没有发生。
for (const failure of ["EPIPE", "signal", "throw"]) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null, kill() {},
  });
  let attempts = 0;
  child.stdin.end = () => {
    attempts++;
    queueMicrotask(() => {
      if (failure === "EPIPE") child.stdin.emit("error", new Error("EPIPE"));
      child.emit("close", null, "SIGTERM");
    });
    if (failure === "throw") throw new Error("write failed");
  };
  const result = await mod.runFlashSh(fakeBin, {
    command: "echo test", cwd: ws, timeoutMs: 1000, maxOutputBytes: 128,
    standbyChild: child, retryRun: async () => { attempts++; return {}; },
  });
  ok(attempts === 1 && result.error, "提交后不重复执行 " + failure);
}

// ── 4. Fail-closed retryRun：预热子进程写入前失效时必须重新 confine，绝不无沙箱运行 ──
{
  const confineLog = [];
  let failDirectConfine = false;
  const sandbox = {
    async confine(argv, policy) {
      confineLog.push([...argv]);
      if (failDirectConfine && argv.includes("-c")) throw Object.assign(new Error("confine retry down"), { code: "SANDBOX_UNAVAILABLE" });
      return {
        argv: [process.execPath, fakeRunner, "--workspace", policy.workspaceRoot, "--temp", path.join(tmp, "priv-retry"), "--mode", policy.mode, "--write-sid", "S-1-4-ws", "--temp-write-sid", "S-1-4-r", "--", ...argv],
        enforcement: "partial",
        denialSignatures: [],
        runnerFailureRules: [],
      };
    },
  };
  const makeDeadChild = () => {
    const ch = new EventEmitter();
    ch.stdin = new PassThrough();
    ch.stdin.destroy();
    ch.stdout = new PassThrough();
    ch.stderr = new PassThrough();
    ch.exitCode = 1;
    ch.signalCode = null;
    ch.killed = true;
    ch.kill = () => {};
    return ch;
  };
  const fakeBrokenPool = {
    canUse: () => true,
    hasReady: () => true,
    take: () => makeDeadChild(),
    scheduleWarm: () => {},
  };
  const services = {
    sandbox,
    sandboxPolicy: { resolve: ({ session: s } = {}) => ({ mode: "workspace-write", workspaceRoot: ws, sessionId: s.id }) },
    approval: { request: async () => "allowed-once" },
  };
  const sbState = new mod.SandboxState();
  const def = mod.toolDefinition({ get: (n) => services[n] }, mod.resolveConfig({ enabled: true }, {}), fakeBin, { sandboxStandbyPool: fakeBrokenPool, sandboxState: sbState });
  const exec = { agent: { session: { id: "retry-s", header: { cwd: ws }, cwd: ws } }, callId: "cr" };

  const r = await def.execute({ command: "echo safe-retry" }, exec);
  const p = JSON.parse(r.stdout);
  ok(r.exitCode === 0 && p.via === "direct" && p.tag === "workspace-write|" + path.join(tmp, "priv-retry") && confineLog.some((a) => a.includes("--standby")) && confineLog.some((a) => a.includes("-c")), "预热子进程写入前失效时走 fail-closed retryRun（重新 confine，经 runner 执行）", JSON.stringify({ p, confineLog }));

  failDirectConfine = true;
  await rejects(def.execute({ command: "echo must-fail-closed" }, exec), /SANDBOX_UNAVAILABLE/, "retryRun 内 confine 失败时抛 SANDBOX_UNAVAILABLE，绝不降级无沙箱直启");
  ok(!sbState.broken, "retryRun confine 失败不影响后续沙箱调用");
}

// ── 5. 坏魔数协议保护：仅停用沙箱待命池，不污染前台沙箱 ──
{
  const sandbox = {
    async confine(argv, policy) {
      return {
        argv: [process.execPath, fakeRunner, "--bad-banner", "--workspace", policy.workspaceRoot, "--temp", path.join(tmp, "priv-bad"), "--mode", policy.mode, "--write-sid", "S-1-4-ws", "--temp-write-sid", "S-1-4-bad", "--", ...argv],
        enforcement: "partial",
        denialSignatures: [],
        runnerFailureRules: [],
      };
    },
  };
  const sbState = new mod.SandboxState();
  const pool = new mod.SandboxedStandbyPool(fakeBin, { enabled: true, isBundled: true });
  await pool.warm({ sandbox, policy: { mode: "workspace-write", workspaceRoot: ws, sessionId: "bad" }, sessionId: "bad" });
  ok(await waitUntil(() => pool.unsupported === true), "runner stdout 非 FSHR 魔数时立即停用沙箱待命池");
  ok(sbState.broken === undefined && pool.readyCount === 0, "协议不兼容只停用待命池，绝不污染 sandboxState.broken");
  pool.dispose(true);
}

// ── 6. 环境变量禁用 & 旧版自定义二进制探测 ──
{
  const saved = new Map(["DSH_FL_BASH_NO_STANDBY", "DSH_FLASH_SH_NO_STANDBY", "DSH_FL_BASH_SANDBOX_STANDBY"].map(k => [k, process.env[k]]));
  try {
    process.env.DSH_FL_BASH_SANDBOX_STANDBY = "1";
    process.env.DSH_FLASH_SH_NO_STANDBY = "1";
    for (const value of ["", "0", "1"]) {
      process.env.DSH_FL_BASH_NO_STANDBY = value;
      const pools = [new mod.StandbyPool(fakeBin), new mod.SandboxedStandbyPool(fakeBin)];
      ok(pools.every(p => p.enabled === (value === "0")), "两种待命池按新名优先、空值回退读取 DSH_FL_BASH_NO_STANDBY=" + JSON.stringify(value));
      for (const pool of pools) pool.dispose(true);
    }
  } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
{
  const prev = process.env.DSH_FL_BASH_SANDBOX_STANDBY;
  process.env.DSH_FL_BASH_SANDBOX_STANDBY = "0";
  const pOff = new mod.SandboxedStandbyPool(fakeBin, { isBundled: true });
  ok(pOff.enabled === false && pOff.canUse() === false, "DSH_FL_BASH_SANDBOX_STANDBY=0 关闭沙箱待命池");
  pOff.dispose(true);
  if (prev === undefined) delete process.env.DSH_FL_BASH_SANDBOX_STANDBY;
  else process.env.DSH_FL_BASH_SANDBOX_STANDBY = prev;

  // 自定义非内置旧版（模拟 node 执行 oldBin）：在非内置模式下用无效路径或旧版探测失败即停用
  let confinedOld = 0;
  const pOld = new mod.SandboxedStandbyPool(path.join(tmp, "nonexistent-old-flash-sh"), { enabled: true, isBundled: false });
  pOld.scheduleWarm({ sandbox: { confine: async () => { confinedOld += 1; return null; } }, policy: { mode: "workspace-write", workspaceRoot: ws, sessionId: "o" } });
  ok(await waitUntil(() => pOld.unsupported === true), "自定义二进制 --version 探测失败时停用待命池");
  ok(confinedOld === 0, "探测通过前绝不调用 sandbox.confine([bin, '--standby'])");
  pOld.dispose(true);
}

// ── 7. Issue #102：跨平台（含 Windows）验证 .asar workdir 与 TOCTOU cwd 消失不触发 SANDBOX_UNAVAILABLE / 不毒化沙箱 ──
{
  const asar102 = path.join(ws, "core.asar");
  const vanish102 = path.join(ws, "vanish-102");
  fs.writeFileSync(asar102, "asar-bytes");
  fs.mkdirSync(vanish102, { recursive: true });
  const sbState102 = new mod.SandboxState();
  let removed = false;
  const sandbox102 = {
    async confine(argv, policy) {
      if (!removed) {
        removed = true;
        fs.rmSync(vanish102, { recursive: true, force: true });
      }
      return {
        argv: [process.execPath, fakeRunner, "--workspace", policy.workspaceRoot, "--temp", path.join(tmp, "priv-102"), "--mode", policy.mode, "--write-sid", "S-1-4-ws", "--temp-write-sid", "S-1-4-102", "--", ...argv],
        enforcement: "partial",
        denialSignatures: [],
        runnerFailureRules: [],
      };
    },
  };
  const services102 = {
    sandbox: sandbox102,
    sandboxPolicy: { resolve: ({ mode: m } = {}) => ({ mode: m ?? "workspace-write", workspaceRoot: ws, sessionId: "s102" }) },
    workingDirectory: { ensure: async () => ws },
    approval: { request: async () => "allowed-once" },
  };
  const def102 = mod.toolDefinition({ get: (n) => services102[n] }, mod.resolveConfig({ enabled: true }, {}), fakeBin, { sandboxState: sbState102 });
  const exec102 = { agent: { session: { id: "s102", header: { cwd: ws }, cwd: ws } }, callId: "c102" };

  const cwdFailure = new Error("workspace unavailable");
  services102.workingDirectory.ensure = async () => { throw cwdFailure; };
  let ensureError;
  try { await def102.execute({ command: "echo hi" }, exec102); } catch (e) { ensureError = e; }
  ok(ensureError === cwdFailure && !sbState102.broken, "工作目录校验失败时不使用会话旧 cwd 执行命令");
  services102.workingDirectory.ensure = async () => ws;

  let eAsar = null;
  try { await def102.execute({ command: "echo hi", workdir: asar102 }, exec102); } catch (e) { eAsar = e; }
  ok(eAsar !== null && /workdir is not an existing directory/.test(eAsar.message) && !sbState102.broken,
    "Issue #102（跨平台）：.asar 文件 workdir 准确报错且不置 sandboxState.broken", eAsar && eAsar.message);

  let eVanish = null;
  try { await def102.execute({ command: "echo hi", workdir: vanish102 }, exec102); } catch (e) { eVanish = e; }
  ok(eVanish !== null && /workdir is not an existing directory/.test(eVanish.message) && !/SANDBOX_UNAVAILABLE/.test(eVanish.message) && !sbState102.broken,
    "Issue #102（跨平台）：confine 期间 cwd 消失引发 spawn ENOENT 仍报 workdir 且不置 broken", eVanish && eVanish.message);

  const okRes = await def102.execute({ command: "echo ok102", workdir: ws }, exec102);
  ok(okRes.exitCode === 0 && okRes.sandbox?.mode === "workspace-write" && !sbState102.broken,
    "Issue #102（跨平台）：workdir 报错后下一条命令照常在沙箱内执行", JSON.stringify({ exitCode: okRes.exitCode, sandbox: okRes.sandbox }));
  fs.rmSync(asar102, { force: true });
}

// ── 第十轮审计 A-P2-5：evict() 取消在途 warm()，不遗留孤儿槽位 ──
{
  let releaseConfine;
  const slowSandbox = {
    async confine(argv, policy) {
      await new Promise((r) => { releaseConfine = r; });
      return {
        argv: [process.execPath, fakeRunner, "--workspace", policy.workspaceRoot, "--temp", path.join(tmp, "priv-evict"), "--mode", policy.mode, "--write-sid", "S-1-4-ws", "--temp-write-sid", "S-1-4-evict", "--", ...argv],
        enforcement: "partial",
        denialSignatures: [],
        runnerFailureRules: [],
      };
    },
  };
  const poolEv = new mod.SandboxedStandbyPool(fakeBin, { isBundled: true, idleMs: 30000, readyTimeoutMs: 5000 });
  const warmP = poolEv.warm({ sandbox: slowSandbox, policy: { mode: "workspace-write", workspaceRoot: ws, sessionId: "s-ev" }, sessionId: "s-ev" });
  poolEv.evict(false);
  releaseConfine();
  const warmed = await warmP;
  ok(warmed === false && poolEv.slots.size === 0, "第十轮 A-P2-5：evict() 取消在途 warm()，不写入孤儿槽位", JSON.stringify({ warmed, slots: poolEv.slots.size }));
  const spec = { sandbox: slowSandbox, policy: { mode: "workspace-write", workspaceRoot: ws, sessionId: "s-ev" } };
  poolEv.scheduleWarm(spec);
  poolEv.evictSession("s-ev");
  ok(poolEv.pendingWarm === null, "仅 policy 带 sessionId 时同样能取消定时预热");
  const arriving = poolEv.warm({ ...spec, sessionId: "in-flight" });
  poolEv.evictSession("in-flight");
  for (let i = 0; i < 520; i++) poolEv.evictSession("other-" + i);
  releaseConfine();
  ok(await arriving === false && poolEv.slots.size === 0, "大量其他会话释放不能撤销在途预热的取消");
  poolEv.dispose(true);
}

// confine 也可能卡住或忽略 signal。后台工作不能无限积压。
{
  const pool = new mod.SandboxedStandbyPool(fakeBin, { enabled: true, isBundled: true, maxSlots: 1, readyTimeoutMs: 30 });
  const requests = [];
  const spec = {
    policy: { mode: "read-only" },
    sandbox: { confine: (_argv, _policy, signal) => new Promise(resolve => requests.push({ signal, resolve })) },
  };
  const first = pool.warm(spec);
  const second = pool.warm(spec);
  ok(requests.length === 1, "未完成的沙箱预热也受 maxSlots 限制");
  const timedOut = await waitUntil(() => requests[0].signal.aborted && pool.warming.size === 0, 500);
  for (const request of requests) request.resolve(null);
  ok(timedOut && !(await first) && !(await second), "confine 无响应时超时取消并归还预热名额");
  pool.dispose();
}

for (const Pool of [mod.StandbyPool, mod.SandboxedStandbyPool]) {
  const pool = new Pool(process.execPath, { isBundled: false, enabled: true });
  pool.probeVersion();
  const old = pool.probeChild;
  pool.evict();
  pool.probeVersion();
  const timer = pool.probeTimer;
  old.emit("close", 1);
  ok(timer !== undefined && pool.probeTimer === timer, Pool.name + " 旧版本探测的迟到回调不清除新探测的计时器");
  pool.dispose();
}

{
  // 拦住空句柄上的 kill，回归时也不能向测试进程组发信号。
  let attempted = 0;
  for (const sync of [false, true]) {
    const unavailable = new mod.StandbyPool(path.join(tmp, "absent-binary"), { isBundled: true, enabled: true });
    unavailable.warm();
    const child = unavailable.slot?.child;
    if (child && !child.pid) child.kill = () => { attempted++; return false; };
    unavailable.dispose(sync);
    await new Promise(resolve => setImmediate(resolve));
    if (unavailable.slot) throw Error("failed spawn left a standby slot");
  }
  ok(attempted === 0, "启动失败后立即卸载接收延迟的错误，不对空句柄发送信号");
}

try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(failed === 0 ? "沙箱待命池单元测试 " + passed + " 项：全部通过" : "沙箱待命池单元测试：" + failed + " 项失败（共 " + (passed + failed) + "）");
process.exit(failed === 0 ? 0 : 1);
