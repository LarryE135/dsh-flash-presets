// fl-bash 待命进程池（StandbyPool / SandboxedStandbyPool）、FSH1 帧编码与执行器。
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv, envOf, errorText, killTree, timeoutSeconds, spawnExitCode, validConfinement } from "./env.js?api=5";
import { Capture, SPILL_TOTAL_CAP, TIMEOUT_MARK } from "./spill.js?api=6";
import { trackProcess } from "./monitor.js?api=3";

const here = path.dirname(fileURLToPath(import.meta.url));
const rawDefaultBin = path.join(here, "..", "..", "vendor", "win32-x64", "flash-sh.exe");
// 若位于 Electron app.asar 内，重写到 app.asar.unpacked 以免 spawn 报 ENOENT
export const DEFAULT_BIN = rawDefaultBin.replace(/([\\/])app\.asar(?=[\\/])/i, "$1app.asar.unpacked");
/** 插件在 exe 自带超时之上的硬杀宽限。 */
export const GUARD_GRACE_MS = 5000;
/** 杀掉之后最多再等这么久 close；还不来（孙进程攥着管道不放）就强行收尾，保证调用一定返回。 */
export const CLOSE_DEADLINE_MS = 3000;
/** 根进程退出后，等待仍被后代占用的输出管道静默排空的默认宽限（毫秒）。 */
export const EXIT_DRAIN_GRACE_MS = 400;
/** 退出后排空的绝对上限（毫秒，含尾部持续输出续期）。 */
export const EXIT_DRAIN_MAX_MS = 2000;

/** 单预热待命进程空闲回收时限（毫秒）：超时无调用自动退出，不常驻占内存。 */
export const STANDBY_IDLE_MS = 60000;

const ACTIVE_STANDBY_POOLS = new Set();
let standbyExitHooked = false;
function ensureStandbyExitHook() {
  if (standbyExitHooked) return;
  standbyExitHooked = true;
  // 必须先停掉占用运行副本的进程，再由 runtime-bin 的 exit 钩子删文件。
  process.prependOnceListener("exit", () => {
    for (const p of [...ACTIVE_STANDBY_POOLS]) {
      try { p.dispose(true); } catch (error) {}
    }
  });
}

/** 将一次调用的参数编码为 FSH1 二进制帧（供 flash-sh --standby 从 stdin 读取）。 */
export function encodeStandbyFrame({ timeoutMs, cwd, command, env }) {
  const cwdBuf = Buffer.from(String(cwd ?? ""), "utf8");
  const cmdBuf = Buffer.from(String(command ?? ""), "utf8");
  const pairs = [];
  let envBytes = 0;
  if (env && typeof env === "object") {
    for (const k in env) {
      if (!Object.prototype.hasOwnProperty.call(env, k)) continue;
      const v = env[k];
      if (v === undefined || !k || k.includes("=") || k.includes("\0")) continue;
      const sv = String(v);
      if (sv.includes("\0")) continue;
      const kb = Buffer.from(k, "utf8");
      const vb = Buffer.from(sv, "utf8");
      pairs.push([kb, vb]);
      envBytes += 8 + kb.length + vb.length;
    }
  }
  const buf = Buffer.allocUnsafe(4 + 8 + 4 + cwdBuf.length + 4 + cmdBuf.length + 4 + envBytes);
  let off = 0;
  buf.write("FSH1", off, "ascii"); off += 4;
  buf.writeBigUInt64LE(BigInt(Math.max(0, Math.round(Number(timeoutMs) || 0))), off); off += 8;
  buf.writeUInt32LE(cwdBuf.length, off); off += 4;
  cwdBuf.copy(buf, off); off += cwdBuf.length;
  buf.writeUInt32LE(cmdBuf.length, off); off += 4;
  cmdBuf.copy(buf, off); off += cmdBuf.length;
  buf.writeUInt32LE(pairs.length, off); off += 4;
  for (const [kb, vb] of pairs) {
    buf.writeUInt32LE(kb.length, off); off += 4;
    kb.copy(buf, off); off += kb.length;
    buf.writeUInt32LE(vb.length, off); off += 4;
    vb.copy(buf, off); off += vb.length;
  }
  return buf;
}

// CreateProcessW 上限包含 runner、引号、分隔符和终止符。按每个 UTF-16 码元最多转义为两个估算。
export function needsCommandFrame(argv) {
  return process.platform === "win32" && argv.reduce((n, arg) => n + 2 * arg.length + 3, 0) >= 32767;
}

const STANDBY_READY_MAGIC = Buffer.from("FSHR", "ascii");
const STANDBY_READY_TIMEOUT_MS = 5000;

// 探测和空闲槽在交给执行器前也必须接住管道错误。交接后由执行器负责结算。
function watchIdlePipes(child, fail) {
  let stopped = false;
  const onError = () => {
    if (stopped || !fail()) return;
    stopped = true;
    try { killTree(child, "SIGKILL"); } catch {}
  };
  child.stdout?.on("error", onError);
  child.stderr?.on("error", onError);
  child.stdin?.on("error", onError);
}

function unusableStandby(child) {
  return child.exitCode !== null || child.signalCode !== null || child.killed ||
    !child.stdin || child.stdin.destroyed || child.stdout?.destroyed || child.stderr?.destroyed;
}

/** 解析 `flash-sh --version` 输出，判断是否支持带 FSHR 就绪握手的 `--standby`（≥ 0.1.9）。 */
export function supportsStandbyVersion(versionText) {
  if (typeof versionText !== "string") return false;
  const m = versionText.match(/flash-sh\s+(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  return major > 0 || minor > 1 || (minor === 1 && patch >= 9);
}

// 单预热待命进程池：后台预热 1 个 flash-sh --standby（挂起于 tmpdir、unref、60s 空闲回收）；
// 自定义 bin 须探测 >=0.1.9 且收到 "FSHR" 就绪魔数后才交付；读完 FSH1 帧后 fd 0 切至 NUL / /dev/null。
export class StandbyPool {
  constructor(bin, opts = {}) {
    this.bin = bin;
    this.idleMs = opts.idleMs ?? STANDBY_IDLE_MS;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? STANDBY_READY_TIMEOUT_MS;
    this.enabled = opts.enabled ?? (envOf(process.env, "_NO_STANDBY") !== "1");
    this.isBundled = opts.isBundled ?? (typeof bin === "string" && bin.length > 0 && path.resolve(bin) === path.resolve(DEFAULT_BIN));
    this.probeState = this.isBundled ? "ok" : "idle"; // "idle" | "probing" | "ok" | "unsupported"
    this.probeChild = null;
    this.probeTimer = undefined;
    this.probeGen = 0;
    this.slot = null;
    this.warmTimer = undefined;
    this.unsupported = false;
    this.disposed = false;
    this.hits = 0;
    this.misses = 0;
    if (this.enabled) {
      ensureStandbyExitHook();
      ACTIVE_STANDBY_POOLS.add(this);
    }
  }
  probeVersion() {
    if (!this.enabled || this.disposed || this.unsupported || this.probeState !== "idle") return;
    this.probeState = "probing";
    const gen = ++this.probeGen;
    let child;
    try {
      child = spawn(this.bin, ["--version"], {
        cwd: os.tmpdir(),
        env: childEnv(process.env),
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      this.probeState = "unsupported";
      this.unsupported = true;
      return;
    }
    this.probeChild = child;
    let out = "";
    let done = false;
    const finishProbe = (ok) => {
      if (done || this.disposed || this.probeGen !== gen) return;
      done = true;
      if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
      if (this.probeChild === child) this.probeChild = null;
      if (ok) {
        this.probeState = "ok";
        this.warm();
      } else {
        this.probeState = "unsupported";
        this.unsupported = true;
      }
    };
    watchIdlePipes(child, () => {
      if (done || this.probeChild !== child) return false;
      finishProbe(false);
      return true;
    });
    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        if (out.length < 256) out += chunk.toString("utf8");
      });
      if (typeof child.stdout.unref === "function") child.stdout.unref();
    }
    child.on("error", () => finishProbe(false));
    child.on("close", (code) => finishProbe(code === 0 && supportsStandbyVersion(out)));
    if (typeof child.unref === "function") child.unref();
    this.probeTimer = setTimeout(() => {
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
      finishProbe(false);
    }, this.readyTimeoutMs);
    if (typeof this.probeTimer.unref === "function") this.probeTimer.unref();
  }
  scheduleWarm() {
    if (!this.enabled || this.disposed || this.unsupported || this.slot !== null || this.warmTimer !== undefined) return;
    if (this.probeState === "probing") return;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = undefined;
      if (this.probeState === "idle") this.probeVersion();
      else this.warm();
    }, 1);
    if (typeof this.warmTimer.unref === "function") this.warmTimer.unref();
  }
  warm() {
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (!this.enabled || this.disposed || this.unsupported || this.slot !== null) return false;
    if (this.probeState === "idle") {
      this.probeVersion();
      return false;
    }
    if (this.probeState !== "ok") return false;
    let child;
    try {
      child = spawn(this.bin, ["--standby"], {
        cwd: os.tmpdir(),
        env: childEnv(process.env),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      this.unsupported = true;
      return false;
    }
    const entry = {
      child,
      timer: undefined,
      readyTimer: undefined,
      ready: false,
      dead: false,
      onError: null,
      onExit: null,
      onStderrDrain: null,
      onReadyData: null,
    };
    const detach = () => {
      if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
      if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
      if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
      if (entry.onStderrDrain && child.stderr) child.stderr.removeListener("data", entry.onStderrDrain);
      // 管道读错后还可能收到迟到的子进程错误，保留由 entry.dead 短路的处理器。
      if (entry.onExit) child.removeListener("exit", entry.onExit);
    };
    const drop = (markUnsupported) => {
      if (entry.dead) return;
      entry.dead = true;
      detach();
      if (this.slot === entry) this.slot = null;
      if (markUnsupported) this.unsupported = true;
    };
    let readyBuf = Buffer.alloc(0);
    entry.onReadyData = (chunk) => {
      if (entry.dead || entry.ready) return;
      readyBuf = readyBuf.length === 0 ? chunk : Buffer.concat([readyBuf, chunk]);
      if (readyBuf.length < STANDBY_READY_MAGIC.length) {
        if (STANDBY_READY_MAGIC.subarray(0, readyBuf.length).compare(readyBuf) !== 0) {
          drop(true);
          try { killTree(child, "SIGTERM"); } catch (error) {}
        }
        return;
      }
      if (readyBuf.length === STANDBY_READY_MAGIC.length && readyBuf.compare(STANDBY_READY_MAGIC) === 0) {
        if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
        child.stdout.removeListener("data", entry.onReadyData);
        entry.onReadyData = null;
        child.stdout.pause();
        entry.ready = true;
      } else {
        drop(true);
        try { killTree(child, "SIGTERM"); } catch (error) {}
      }
    };
    entry.onStderrDrain = () => {};
    entry.onError = () => drop(true);
    // 已收到 FSHR 握手（entry.ready=true）后被外部强杀不代表二进制不支持 --standby，不再永久置 unsupported
    entry.onExit = () => drop(!entry.ready);
    watchIdlePipes(child, () => {
      if (this.slot !== entry || entry.dead) return false;
      drop(!entry.ready);
      return true;
    });
    if (child.stderr) {
      child.stderr.on("data", entry.onStderrDrain);
    }
    child.stdout.on("data", entry.onReadyData);
    child.on("error", entry.onError);
    child.on("exit", entry.onExit);
    if (typeof child.unref === "function") child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.unref === "function") s.unref();
    }
    entry.readyTimer = setTimeout(() => {
      if (this.slot !== entry || entry.ready) return;
      drop(true);
      try { child.stdin.end(); } catch (error) {}
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
    }, this.readyTimeoutMs);
    if (typeof entry.readyTimer.unref === "function") entry.readyTimer.unref();
    entry.timer = setTimeout(() => {
      if (this.slot !== entry) return;
      this.evict();
    }, this.idleMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    this.slot = entry;
    return true;
  }
  take() {
    const entry = this.slot;
    // 未就绪（尚未收到 FSHR 握手）时不动槽位、直接回退普通启动，绝不把未确认的进程交给调用方
    if (!entry || !entry.ready) {
      this.misses += 1;
      return null;
    }
    this.slot = null;
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onStderrDrain && child.stderr) {
      child.stderr.removeListener("data", entry.onStderrDrain);
      child.stderr.pause();
    }
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    if (entry.dead || unusableStandby(child)) {
      entry.dead = true;
      try { if (child.exitCode === null && child.signalCode === null && !child.killed) killTree(child, "SIGKILL"); } catch {}
      this.misses += 1;
      return null;
    }
    if (entry.onError) child.removeListener("error", entry.onError);
    if (typeof child.ref === "function") child.ref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.ref === "function") s.ref();
    }
    this.hits += 1;
    return child;
  }
  evict(sync = false) {
    const stopChild = (ch) => killTree(ch, sync ? "SIGKILL" : "SIGTERM", { sync });
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
    this.probeGen += 1;
    if (this.probeState === "probing") this.probeState = "idle";
    if (this.probeChild) {
      const pc = this.probeChild;
      this.probeChild = null;
      try { stopChild(pc); } catch (error) {}
    }
    const entry = this.slot;
    this.slot = null;
    if (!entry) return;
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    entry.dead = true;
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onStderrDrain && child.stderr) child.stderr.removeListener("data", entry.onStderrDrain);
    // spawn 失败在下一 tick 发 error。保留已由 dead 短路的处理器，避免卸载时未捕获。
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    try { child.stdin.end(); } catch (error) {}
    try { stopChild(child); } catch (error) {}
  }
  dispose(sync = false) {
    this.disposed = true;
    ACTIVE_STANDBY_POOLS.delete(this);
    this.evict(sync);
  }
}

/** 沙箱预热待命池默认最大槽位数（按 confine 结果精确分桶，兼顾单会话切换模式 / 双会话并行）。 */
export const SANDBOX_STANDBY_MAX_SLOTS = 2;
/** 沙箱内预热握手时限（毫秒）：Windows ACL runner（node + koffi + 受限令牌）冷启动较直接拉起慢。 */
export const SANDBOX_STANDBY_READY_TIMEOUT_MS = 8000;
/** 沙箱预热在未收到 FSHR 前连续失败超过该次数后停止后台预热（不影响前台正常 confine 执行）。 */
export const SANDBOX_STANDBY_MAX_FAIL_STREAK = 3;

// 校验沙箱 confine 是否兼容 --standby FSH1 环境同步：seam-managed 同步私有 TEMP/TMP；
// agentless（随机 dsh-* 临时目录）返回 supported=false 退回直启 confine。
export function sandboxStandbyEnv(baseEnv, confinementArgv, { cold = false } = {}) {
  const argv = Array.isArray(confinementArgv) ? confinementArgv : [];
  const sep = argv.indexOf("--");
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  let mode;
  let temp;
  let hasWriteSid = false;
  let hasTempWriteSid = false;
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === "--mode" && i + 1 < head.length) { mode = head[i + 1]; i += 1; }
    else if (a.startsWith("--mode=")) mode = a.slice(7);
    else if (a === "--temp" && i + 1 < head.length) { temp = head[i + 1]; i += 1; }
    else if (a.startsWith("--temp=")) temp = a.slice(7);
    else if (a === "--write-sid" || a.startsWith("--write-sid=")) { hasWriteSid = true; if (a === "--write-sid" && i + 1 < head.length) i += 1; }
    else if (a === "--temp-write-sid" || a.startsWith("--temp-write-sid=")) { hasTempWriteSid = true; if (a === "--temp-write-sid" && i + 1 < head.length) i += 1; }
  }
  if (mode === "workspace-write" && typeof temp === "string" && temp.length > 0) {
    if (!cold && (!hasWriteSid || !hasTempWriteSid)) return { supported: false, reason: "ephemeral-temp" };
    const env = {};
    if (baseEnv && typeof baseEnv === "object") {
      for (const k in baseEnv) {
        if (!Object.prototype.hasOwnProperty.call(baseEnv, k)) continue;
        if (/^(temp|tmp|tmpdir)$/i.test(k)) continue;
        env[k] = baseEnv[k];
      }
    }
    env.TEMP = temp;
    env.TMP = temp;
    env.TMPDIR = temp;
    return { supported: true, env, tempDir: temp };
  }
  return { supported: true, env: baseEnv };
}

/** 沙箱待命槽位键：把完整的 confine argv（含 runner / mode / workspace / temp / SID / mount）与 enforcement 一起编码。 */
export function sandboxStandbyKey(confinement) {
  return JSON.stringify([confinement?.argv ?? [], confinement?.enforcement ?? ""]);
}

function warmSessionId(spec) {
  const id = spec.sessionId ?? spec.policy.sessionId;
  return id == null ? undefined : String(id);
}

// 沙箱内一次性待命池：按 confinement 精确分桶（单次升级不取槽/不预热；执行单条命令即退出；
// cwd=tmpdir 不锁工作区；后台失败不污染前台 sandboxState.broken；60s/LRU/dispose 回收）。
export class SandboxedStandbyPool {
  constructor(bin, opts = {}) {
    this.bin = bin;
    this.idleMs = opts.idleMs ?? STANDBY_IDLE_MS;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? SANDBOX_STANDBY_READY_TIMEOUT_MS;
    this.maxSlots = Math.max(1, Math.floor(opts.maxSlots ?? SANDBOX_STANDBY_MAX_SLOTS));
    this.maxFailStreak = Math.max(1, Math.floor(opts.maxFailStreak ?? SANDBOX_STANDBY_MAX_FAIL_STREAK));
    this.enabled = opts.enabled ?? (
      envOf(process.env, "_NO_STANDBY") !== "1"
      && process.env.DSH_FL_BASH_SANDBOX_STANDBY !== "0"
    );
    this.isBundled = opts.isBundled ?? (typeof bin === "string" && bin.length > 0 && path.resolve(bin) === path.resolve(DEFAULT_BIN));
    this.probeState = this.isBundled ? "ok" : "idle"; // "idle" | "probing" | "ok" | "unsupported"
    this.probeChild = null;
    this.probeTimer = undefined;
    this.probeGen = 0;
    this.slots = new Map();
    this.warming = new Set();
    this.pendingWarm = null;
    this.warmTimer = undefined;
    this.unsupported = false;
    this.failStreak = 0;
    this.disposed = false;
    this.hits = 0;
    this.misses = 0;
    this.warms = 0;
    if (this.enabled) {
      ensureStandbyExitHook();
      ACTIVE_STANDBY_POOLS.add(this);
    }
  }
  canUse() {
    return this.enabled && !this.disposed && !this.unsupported;
  }
  get readyCount() {
    let n = 0;
    for (const entry of this.slots.values()) {
      const c = entry.child;
      if (entry.ready && !entry.dead && c.exitCode === null && c.signalCode === null && !c.killed && c.stdin && !c.stdin.destroyed) n += 1;
    }
    return n;
  }
  hasReady(key) {
    return key === undefined ? this.readyCount > 0 : this.slots.get(key)?.ready === true;
  }
  probeVersion() {
    if (!this.canUse() || this.probeState !== "idle") return;
    this.probeState = "probing";
    const gen = ++this.probeGen;
    let child;
    try {
      child = spawn(this.bin, ["--version"], {
        cwd: os.tmpdir(),
        env: childEnv(process.env),
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      this.probeState = "unsupported";
      this.unsupported = true;
      return;
    }
    this.probeChild = child;
    let out = "";
    let done = false;
    const finishProbe = (ok) => {
      if (done || this.disposed || this.probeGen !== gen) return;
      done = true;
      if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
      if (this.probeChild === child) this.probeChild = null;
      if (ok) {
        this.probeState = "ok";
        const next = this.pendingWarm;
        this.pendingWarm = null;
        if (next) void this.warm(next);
      } else {
        this.probeState = "unsupported";
        this.unsupported = true;
        this.pendingWarm = null;
      }
    };
    watchIdlePipes(child, () => {
      if (done || this.probeChild !== child) return false;
      finishProbe(false);
      return true;
    });
    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        if (out.length < 256) out += chunk.toString("utf8");
      });
      if (typeof child.stdout.unref === "function") child.stdout.unref();
    }
    child.on("error", () => finishProbe(false));
    child.on("close", (code) => finishProbe(code === 0 && supportsStandbyVersion(out)));
    if (typeof child.unref === "function") child.unref();
    this.probeTimer = setTimeout(() => {
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
      finishProbe(false);
    }, this.readyTimeoutMs);
    if (typeof this.probeTimer.unref === "function") this.probeTimer.unref();
  }
  scheduleWarm(spec) {
    if (!this.canUse() || !spec || !spec.sandbox || !spec.policy) return;
    this.pendingWarm = {
      sandbox: spec.sandbox,
      policy: { ...spec.policy },
      sessionId: warmSessionId(spec),
    };
    if (this.probeState === "probing" || this.warmTimer !== undefined) return;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = undefined;
      const next = this.pendingWarm;
      this.pendingWarm = null;
      if (!next || !this.canUse()) return;
      if (this.probeState === "idle") {
        this.pendingWarm = next;
        this.probeVersion();
      } else {
        void this.warm(next);
      }
    }, 1);
    if (typeof this.warmTimer.unref === "function") this.warmTimer.unref();
  }
  async warm(spec) {
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (!this.canUse() || !spec || !spec.sandbox || typeof spec.sandbox.confine !== "function" || !spec.policy) return false;
    if (this.probeState === "idle") {
      this.pendingWarm = {
        sandbox: spec.sandbox,
        policy: { ...spec.policy },
        sessionId: warmSessionId(spec),
      };
      this.probeVersion();
      return false;
    }
    if (this.probeState !== "ok" || this.warming.size >= this.maxSlots) return false;
    const sessionId = warmSessionId(spec);
    const request = { sessionId, controller: new AbortController() };
    const { signal } = request.controller;
    this.warming.add(request);
    // 有些宿主不响应取消信号。到期释放预热名额，迟到的结果不得再创建进程。
    const cancelled = new Promise(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
    const timer = setTimeout(() => request.controller.abort(), this.readyTimeoutMs);
    timer.unref?.();
    let confinement;
    try {
      confinement = await Promise.race([
        spec.sandbox.confine([this.bin, "--standby"], spec.policy, signal),
        cancelled,
      ]);
    } catch (error) {
      return false;
    } finally {
      clearTimeout(timer);
      this.warming.delete(request);
    }
    if (signal.aborted || !this.canUse() || !validConfinement(confinement)) return false;
    const envSpec = sandboxStandbyEnv(childEnv(process.env), confinement.argv);
    if (!envSpec.supported) return false;
    const key = sandboxStandbyKey(confinement);
    const existing = this.slots.get(key);
    if (existing && !existing.dead) {
      // 刷新 LRU 顺序，不重复拉起同一槽位
      this.slots.delete(key);
      this.slots.set(key, existing);
      return false;
    }
    while (this.slots.size >= this.maxSlots) {
      const oldestKey = this.slots.keys().next().value;
      if (oldestKey === undefined) break;
      this.evictKey(oldestKey, false);
    }
    let child;
    try {
      child = spawn(confinement.argv[0], confinement.argv.slice(1), {
        cwd: os.tmpdir(),
        env: envSpec.env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      this.recordPreReadyFailure(false);
      return false;
    }
    this.warms += 1;
    const entry = {
      key,
      sessionId,
      child,
      timer: undefined,
      readyTimer: undefined,
      ready: false,
      dead: false,
      onError: null,
      onExit: null,
      onStderrDrain: null,
      onReadyData: null,
    };
    const detach = () => {
      if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
      if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
      if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
      if (entry.onStderrDrain && child.stderr) child.stderr.removeListener("data", entry.onStderrDrain);
      // 管道读错后还可能收到迟到的子进程错误，保留由 entry.dead 短路的处理器。
      if (entry.onExit) child.removeListener("exit", entry.onExit);
    };
    const drop = (failureKind) => {
      if (entry.dead) return;
      entry.dead = true;
      detach();
      if (this.slots.get(key) === entry) this.slots.delete(key);
      if (failureKind === "protocol") this.recordPreReadyFailure(true);
      else if (failureKind === "pre-ready") this.recordPreReadyFailure(false);
    };
    let readyBuf = Buffer.alloc(0);
    entry.onReadyData = (chunk) => {
      if (entry.dead || entry.ready) return;
      readyBuf = readyBuf.length === 0 ? chunk : Buffer.concat([readyBuf, chunk]);
      if (readyBuf.length < STANDBY_READY_MAGIC.length) {
        if (STANDBY_READY_MAGIC.subarray(0, readyBuf.length).compare(readyBuf) !== 0) {
          drop("protocol");
          try { killTree(child, "SIGTERM"); } catch (error) {}
        }
        return;
      }
      if (readyBuf.length === STANDBY_READY_MAGIC.length && readyBuf.compare(STANDBY_READY_MAGIC) === 0) {
        if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
        child.stdout.removeListener("data", entry.onReadyData);
        entry.onReadyData = null;
        child.stdout.pause();
        entry.ready = true;
        this.failStreak = 0;
      } else {
        drop("protocol");
        try { killTree(child, "SIGTERM"); } catch (error) {}
      }
    };
    entry.onStderrDrain = () => {};
    entry.onError = () => drop(entry.ready ? null : "pre-ready");
    entry.onExit = () => drop(entry.ready ? null : "pre-ready");
    watchIdlePipes(child, () => {
      if (this.slots.get(key) !== entry || entry.dead) return false;
      drop(entry.ready ? null : "pre-ready");
      return true;
    });
    if (child.stderr) {
      child.stderr.on("data", entry.onStderrDrain);
    }
    child.stdout.on("data", entry.onReadyData);
    child.on("error", entry.onError);
    child.on("exit", entry.onExit);
    if (typeof child.unref === "function") child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.unref === "function") s.unref();
    }
    entry.readyTimer = setTimeout(() => {
      if (this.slots.get(key) !== entry || entry.ready) return;
      drop("pre-ready");
      try { child.stdin.end(); } catch (error) {}
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
    }, this.readyTimeoutMs);
    if (typeof entry.readyTimer.unref === "function") entry.readyTimer.unref();
    entry.timer = setTimeout(() => {
      if (this.slots.get(key) !== entry) return;
      this.evictKey(key, false);
    }, this.idleMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    this.slots.set(key, entry);
    return true;
  }
  recordPreReadyFailure(immediate) {
    if (immediate) {
      this.unsupported = true;
      return;
    }
    this.failStreak += 1;
    if (this.failStreak >= this.maxFailStreak) this.unsupported = true;
  }
  take(key) {
    const entry = this.slots.get(key);
    if (!entry || !entry.ready) {
      this.misses += 1;
      return null;
    }
    this.slots.delete(key);
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onStderrDrain && child.stderr) {
      child.stderr.removeListener("data", entry.onStderrDrain);
      child.stderr.pause();
    }
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    if (entry.dead || unusableStandby(child)) {
      entry.dead = true;
      try { if (child.exitCode === null && child.signalCode === null && !child.killed) killTree(child, "SIGKILL"); } catch {}
      this.misses += 1;
      return null;
    }
    if (entry.onError) child.removeListener("error", entry.onError);
    if (typeof child.ref === "function") child.ref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.ref === "function") s.ref();
    }
    this.hits += 1;
    return child;
  }
  stopChild(ch, sync, gracefulEof) {
    if (!ch || ch.exitCode !== null || ch.signalCode !== null) return;
    if (sync) return killTree(ch, "SIGKILL", { sync });
    if (gracefulEof) {
      // flash-sh --standby 收到 stdin EOF 后会自行以 0 退出并让 runner.js 自然收尾，无需每次都拉 taskkill.exe；
      // 若 250ms 内未退再强制 killTree 兜底。
      let fallback = setTimeout(() => {
        fallback = undefined;
        try { if (ch.exitCode === null && ch.signalCode === null) killTree(ch, "SIGTERM"); } catch (error) {}
      }, 250);
      if (typeof fallback.unref === "function") fallback.unref();
      ch.once("exit", () => {
        if (fallback !== undefined) { clearTimeout(fallback); fallback = undefined; }
      });
      return;
    }
    killTree(ch, "SIGTERM");
  }
  stopEntry(entry, sync = false) {
    if (!entry) return;
    const wasReady = entry.ready;
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    entry.dead = true;
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onStderrDrain && child.stderr) child.stderr.removeListener("data", entry.onStderrDrain);
    // 与普通待命池一样，接住尚未送达的 spawn 错误。
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    try { child.stdin.end(); } catch (error) {}
    try { this.stopChild(child, sync, wasReady); } catch (error) {}
  }
  evictKey(key, sync = false) {
    const entry = this.slots.get(key);
    if (!entry) return;
    this.slots.delete(key);
    this.stopEntry(entry, sync);
  }
  evictSession(sessionId, sync = false) {
    if (sessionId === undefined || sessionId === null) return;
    const target = String(sessionId);
    for (const req of this.warming) {
      if (req.sessionId === target) {
        this.warming.delete(req);
        req.controller.abort();
      }
    }
    if (this.pendingWarm && this.pendingWarm.sessionId === target) this.pendingWarm = null;
    for (const [key, entry] of [...this.slots.entries()]) {
      if (entry.sessionId === target) this.evictKey(key, sync);
    }
  }
  evict(sync = false) {
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
    this.pendingWarm = null;
    for (const req of this.warming) req.controller.abort();
    this.warming.clear();
    this.probeGen += 1;
    if (this.probeState === "probing") this.probeState = "idle";
    if (this.probeChild) {
      const pc = this.probeChild;
      this.probeChild = null;
      try { this.stopChild(pc, sync, false); } catch (error) {}
    }
    for (const [key, entry] of [...this.slots.entries()]) {
      this.slots.delete(key);
      this.stopEntry(entry, sync);
    }
  }
  dispose(sync = false) {
    this.disposed = true;
    ACTIVE_STANDBY_POOLS.delete(this);
    this.evict(sync);
  }
}

// 记录 spawn 失败的返回对象（用 WeakSet 而非不可枚举属性，保证返回对象永远是纯无损 JSON，
// 满足 DSH @deepseek-ai/dsh-util-values snapshotJsonValue 的 Reflect.ownKeys 校验 — Issue #102）。
// 包装器可能通过不同的模块 URL 加载，仍需识别同一个执行结果。
const { SPAWN_FAILED, UNSENT_FRAMES, READ_FAILED } = globalThis[Symbol.for("dsh-flash-sh/run-flags@1")] ??= {
  SPAWN_FAILED: new WeakSet(), UNSENT_FRAMES: new WeakSet(), READ_FAILED: new WeakSet(),
};
export function isReadFailed(result) {
  return READ_FAILED.has(result);
}
export function isFrameUnsent(result) {
  return UNSENT_FRAMES.has(result);
}
export function isSpawnFailed(result) {
  return result !== null && typeof result === "object" && SPAWN_FAILED.has(result);
}

// 执行一次 flash-sh（非交互 stdin=EOF，可选复用 standbyPool）
export function runFlashSh(bin, { command, cwd, timeoutMs, maxOutputBytes, encoding = "utf-8", signal, env, spillSession, description, jobId, stopJob, onData, graceMs = GUARD_GRACE_MS, closeDeadlineMs = CLOSE_DEADLINE_MS, exitDrainGraceMs = EXIT_DRAIN_GRACE_MS, exitDrainMaxMs = EXIT_DRAIN_MAX_MS, standbyPool = null, canWarm = () => true, standbyChild = null, retryRun = null, wrap = null }) {
  const raw = encoding === "raw";
  const empty = raw ? { encoding, stdoutBytes: 0, stderrBytes: 0 } : {};
  if (signal?.aborted) {
    if (standbyChild) {
      try { standbyChild.stdin?.end(); } catch (error) {}
      try { if (standbyChild.exitCode === null) killTree(standbyChild, "SIGTERM"); } catch (error) {}
    }
    return Promise.resolve({ ...empty, exitCode: 130, stdout: "", stderr: "", timedOut: false, truncated: false, error: "cancelled" });
  }
  const drainGrace = Number.isFinite(Number(exitDrainGraceMs)) ? Math.max(0, Math.round(Number(exitDrainGraceMs))) : EXIT_DRAIN_GRACE_MS;
  const drainMax = Number.isFinite(Number(exitDrainMaxMs)) ? Math.max(0, Math.round(Number(exitDrainMaxMs))) : EXIT_DRAIN_MAX_MS;
  return new Promise((resolve, reject) => {
    // 按实际毫秒传（1600 ms → "1.6"），不再向上取整成整秒：exe 的提示是 "timed out after 1.6s"（0.1.2 实机报告 P5）
    const secs = timeoutSeconds(timeoutMs);
    const timeout = Math.round(Number(secs) * 1000);
    const started = performance.now();
    const baseEnv = env ?? childEnv(process.env);
    // Windows runner sets TEMP/TMP but leaves a host TMPDIR intact. Use its
    // private --temp for all three, including a retry after a standby miss.
    const effEnv = wrap && process.platform === "win32"
      ? sandboxStandbyEnv(baseEnv, wrap.argv, { cold: true }).env : baseEnv;
    // wrap：沙箱直启模式下由 ctx.sandbox.confine 包好的完整 argv；standbyChild：已由调用方按同策略从 SandboxedStandbyPool 取出的受限待命子进程
    let child = standbyChild ?? (standbyPool && !wrap && canWarm() ? standbyPool.take() : null);
    const viaStandby = child !== null;
    const direct = [bin, "--timeout", String(secs), "-c", command];
    const oneShot = !viaStandby && (wrap ? wrap.commandFrame === true : needsCommandFrame(direct));
    if (!viaStandby) {
      try {
        const argv = wrap ? wrap.argv : oneShot ? [bin, "--standby"] : direct;
        child = spawn(argv[0], argv.slice(1), {
          cwd,
          env: effEnv,
          windowsHide: true,
          stdio: [oneShot ? "pipe" : "ignore", "pipe", "pipe"],
          detached: process.platform !== "win32", // POSIX：独立进程组，超时 / 取消时能连孙进程一起杀
        });
      } catch (error) {
        const result = { ...empty, exitCode: spawnExitCode(null, error, null), stdout: "", stderr: "", timedOut: false, truncated: false, error: errorText(error) };
        SPAWN_FAILED.add(result);
        resolve(result);
        return;
      }
    }
    const out = new Capture(maxOutputBytes, "stdout", spillSession, encoding);
    const err = new Capture(maxOutputBytes, "stderr", spillSession, encoding);
    let rootExit = null;
    let drainTimer;
    let killedBy = null;
    let deadline;
    let settled = false;
    const armDeadline = () => {
      if (settled || deadline !== undefined) return;
      clearTimeout(drainTimer);
      clearTimeout(guard);
      deadline = setTimeout(() => {
        // 杀过了，close 还没来：多半是孙进程继承了 stdout/stderr 还活着。不再等，断开管道强行收尾。
        try { child.stdout.destroy(); } catch (error) {}
        try { child.stderr.destroy(); } catch (error) {}
        finish(null, null, "did not exit within " + closeDeadlineMs + " ms after being killed; output pipes closed by the plugin");
      }, closeDeadlineMs);
      if (typeof deadline.unref === "function") deadline.unref();
    };
    const drainExpired = (capReached) => {
      if (settled || !rootExit || deadline !== undefined) return;
      try { child.stdout.destroy(); } catch (error) {}
      try { child.stderr.destroy(); } catch (error) {}
      const detail = rootExit.code != null ? "code " + rootExit.code : "signal " + rootExit.signal;
      const wait = capReached ? drainMax + "ms drain limit" : drainGrace + "ms grace";
      finish(rootExit.code, rootExit.signal, "pipe_drain_truncated: process exited (" + detail + "), output pipes still held open after " + wait + "; parent pipes closed (detached descendants may still be running)", true);
    };
    const scheduleExitDrain = () => {
      if (settled || !rootExit || deadline !== undefined || drainGrace === 0 || drainMax === 0) return;
      clearTimeout(drainTimer);
      const remaining = rootExit.until - performance.now();
      if (remaining <= 0) return drainExpired(true);
      drainTimer = setTimeout(drainExpired, Math.min(drainGrace, Math.ceil(remaining)), remaining <= drainGrace);
    };
    const onRootExit = (code, sig) => {
      if (settled || rootExit || killedBy || deadline !== undefined || drainGrace === 0 || drainMax === 0) return;
      // exit 已确认根进程结束。此后只计排空时间，不能再被运行时限误判成超时。
      clearTimeout(guard);
      rootExit = { code, signal: sig, until: performance.now() + drainMax };
      scheduleExitDrain();
    };
    const capture = (stream) => (b) => {
      if (settled) return;
      stream.push(b);
      // The engine itself writes a final timeout marker. Do not count this
      // diagnostic as the command waking up just before it was killed.
      if (stream !== err || b.length > 128 || !TIMEOUT_MARK.test(b.toString("ascii"))) monitor.touch();
      if (onData) onData(stream, b);
      if (rootExit) scheduleExitDrain();
    };
    // 兜底：exe 自己会在 --timeout 到点时杀树并以 124 退出；这里多给 graceMs 宽限再硬杀（上限 2^31-1 防 32 位定时器溢出）
    const guardMs = Math.min(2147483647, Math.max(1, Math.round(timeout + graceMs)));
    const guard = setTimeout(() => {
      if (killedBy === null) killedBy = "guard";
      killTree(child, "SIGKILL");
      armDeadline();
    }, guardMs);
    const onAbort = () => {
      if (settled || killedBy !== null) return;
      killedBy = "abort";
      if (rootExit) {
        try { child.stdout?.destroy(); } catch (error) {}
        try { child.stderr?.destroy(); } catch (error) {}
        finish(rootExit.code, rootExit.signal);
        return;
      }
      killTree(child, process.platform === "win32" ? "SIGTERM" : "SIGKILL");
      armDeadline();
    };
    const monitor = trackProcess({
      session: spillSession, child, out, err, jobId, timeoutMs,
      summary: description || command.trimStart().split(/\r?\n/, 1)[0].trim().slice(0, 160),
      stop: stopJob ?? onAbort,
    });
    let readyBytes = 0;
    let readyTimer;
    let frameSubmitted = false;
    let readError;
    const captureStdout = capture(out);
    const onStdout = (chunk) => {
      if (!oneShot || readyBytes === STANDBY_READY_MAGIC.length) return captureStdout(chunk);
      if (settled || killedBy || frameError || rootExit || spawnError) return;
      const next = readyBytes + chunk.length;
      if (!STANDBY_READY_MAGIC.subarray(readyBytes, next).equals(chunk)) {
        failHandshake("unexpected flash-sh --standby handshake");
        return;
      }
      readyBytes = next;
      if (readyBytes === STANDBY_READY_MAGIC.length) {
        clearTimeout(readyTimer);
        sendFrame();
      }
    };
    const cleanup = () => {
      settled = true;
      monitor.close();
      clearTimeout(readyTimer);
      clearTimeout(guard);
      clearTimeout(deadline);
      clearTimeout(drainTimer);
      child.removeListener("exit", onRootExit);
      if (signal) signal.removeEventListener("abort", onAbort);
      Capture.finishAll(out, err);
    };
    const retryWithoutStandby = () => {
      if (settled) return;
      cleanup();
      try { child.stdout.destroy(); } catch (error) {}
      try { child.stderr.destroy(); } catch (error) {}
      try { if (child.exitCode === null) killTree(child, "SIGKILL"); } catch (error) {}
      // 沙箱待命进程传入 retryRun，确保重试也重新走 ctx.sandbox.confine，绝不降级成无沙箱直启
      const next = typeof retryRun === "function"
        ? Promise.resolve().then(() => retryRun())
        : runFlashSh(bin, { command, cwd, timeoutMs, maxOutputBytes, encoding, signal, env: effEnv, spillSession, description, jobId, stopJob, onData, graceMs, closeDeadlineMs, exitDrainGraceMs: drainGrace, exitDrainMaxMs: drainMax, standbyPool: null });
      next.then(resolve, reject);
    };
    let spawnError;
    let frameError;
    child.on("error", (e) => { spawnError = e; });
    const finish = (code, sig, stuck, pipeDrainTruncated = false) => {
      if (settled) return;
      cleanup();
      // 按 spawnError.code 字符串判断（Node 在 spawn 失败的 close 回调里可能给出负 libuv errno 如 -13，必须先查 code）
      const unsent = (oneShot || viaStandby) && !frameSubmitted;
      // runner 可能在 FSHR 前自行失败。保留它的非零退出码供沙箱诊断，握手缺失时不能报告成功。
      const failedFrame = unsent ? code === 0 : Boolean(frameError);
      if (unsent && !killedBy && !spawnError) {
        frameError ??= new Error("long commands require flash-sh with --standby (FSHR) support");
      }
      const exitCode = spawnExitCode(spawnError || failedFrame || (readError && code === 0) ? null : code, spawnError, killedBy);
      const truncated = !!readError || out.truncated || err.truncated;
      const result = {
        exitCode,
        stdout: out.text(),
        stderr: err.text(),
        // 真超时：插件硬杀，或 exe 以 124 退出且 stderr 末尾有它的超时标记；脚本自己 exit 124 不算
        timedOut: killedBy === "guard" || (!unsent && exitCode === 124 && killedBy === null && !spawnError &&
          performance.now() - started >= timeout * 0.95 && err.endsWithTimeoutMark(secs)),
        truncated,
      };
      if (result.timedOut) result.timeoutInfo = monitor.stats();
      if (out.file) result.spillPath = out.file;
      if (err.file) result.stderrSpillPath = err.file;
      if (raw) Object.assign(result, { encoding, stdoutBytes: out.total, stderrBytes: err.total });
      if (out.invalidUtf8) result.stdoutInvalidUtf8 = true;
      if (err.invalidUtf8) result.stderrInvalidUtf8 = true;
      if (pipeDrainTruncated) result.pipeDrainTruncated = true;
      const problems = [];
      if (spawnError) problems.push(errorText(spawnError));
      else if (killedBy === "abort") problems.push("cancelled");
      else if (killedBy === "guard") problems.push("flash-sh did not stop at its own timeout; killed by the plugin after a " + graceMs + " ms grace");
      else if (sig) problems.push("terminated by " + sig);
      if (readError) problems.push(readError + (unsent ? "; script not sent" : ""));
      if (frameError) problems.push(unsent
        ? "script not sent (" + errorText(frameError) + ")"
        : "standby write failed; command may have run (" + errorText(frameError) + ")");
      if (stuck) problems.push(stuck);
      for (const c of [out, err]) {
        if (!c.needsSpill) continue;
        if (c.spillError) problems.push("could not save the full " + c.label + " (" + c.spillError + ")");
        else if (!c.file) problems.push("full " + c.label + " not saved (spill cap reached)");
        else if (c.spillCapped) problems.push("full " + c.label + " saved only up to the " + (SPILL_TOTAL_CAP >> 20) + " MB spill cap");
      }
      if (problems.length) result.error = problems.join("; ");
      if (spawnError) SPAWN_FAILED.add(result);
      if (unsent) UNSENT_FRAMES.add(result);
      if (readError) READ_FAILED.add(result);
      resolve(result);
      // 返回结果后再在下一事件循环 tick 异步预热下一条命令的待命进程（不阻塞本次调用返回）
      if (standbyPool && !spawnError && !readError && !signal?.aborted && canWarm()) {
        try { standbyPool.scheduleWarm(); } catch (error) {}
      }
    };
    child.on("exit", onRootExit);
    child.on("close", (code, sig) => {
      if (rootExit) finish(rootExit.code, rootExit.signal);
      else finish(code, sig);
    });
    function failHandshake(message) {
      if (settled || killedBy || frameError) return;
      frameError = new Error(message);
      clearTimeout(readyTimer);
      try { killTree(child, "SIGKILL"); } catch {}
      armDeadline();
    }
    const onReadError = label => error => {
      if (settled || killedBy || readError) return;
      readError = label + " read failed: " + errorText(error);
      killedBy = "read";
      clearTimeout(readyTimer);
      armDeadline();
      try { killTree(child, "SIGKILL"); } catch {}
    };
    child.stdout.on("error", onReadError("stdout"));
    child.stderr.on("error", onReadError("stderr"));
    if (oneShot || viaStandby) child.stdin?.on("error", (error) => {
      if (settled || killedBy) return;
      if (!frameSubmitted) failHandshake(errorText(error));
      else frameError ??= error;
    });
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdout.on("data", onStdout);
    child.stderr.on("data", capture(err));
    // 待命进程握手后 stdout 被 pause()，恢复流动以免输出填满管道后阻塞。
    if (viaStandby) { try { child.stdout.resume(); child.stderr.resume(); } catch (error) { /* 已关闭的流 */ } }
    // 冷启动的长命令也只传一次。收到完整 FSHR 之前不写 stdin，握手不进入输出或任务日志。
    if (oneShot && !killedBy && !settled && !frameSubmitted) {
      readyTimer = setTimeout(() => failHandshake("flash-sh --standby handshake timed out"),
        wrap ? SANDBOX_STANDBY_READY_TIMEOUT_MS : STANDBY_READY_TIMEOUT_MS);
    } else if (viaStandby && !killedBy) {
      if (unusableStandby(child)) {
        retryWithoutStandby();
        return;
      }
      // 一旦把帧交给管道，EPIPE、信号或没有输出都无法证明命令未执行。
      sendFrame();
    }
    function sendFrame() {
      if (settled || killedBy || frameError || spawnError || rootExit || frameSubmitted) return;
      try {
        const frame = encodeStandbyFrame({ timeoutMs: timeout, cwd, command, env: effEnv });
        frameSubmitted = true;
        child.stdin.end(frame);
      } catch (error) {
        frameError = error;
        try { killTree(child, "SIGKILL"); } catch {}
        armDeadline();
      }
    }
  });
}
