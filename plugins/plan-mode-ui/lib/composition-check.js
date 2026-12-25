// 预设组合运行期自检：定时检查已挂载会话的命令基线（自适应 compact/goal，或显式 expect）与工具执行器；
// 仅在 DSH_FLASH_PRESETS_SELFCHECK_HEAL=1 时通过 agentPresets.select 重挂（默认只报不改）。

import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

const TAG = "[composition-check]";
const AUTO_CANDIDATES = ["compact", "goal"];
const DETAIL_LIMIT = 3;
const DEFAULT_INTERVAL_MS = 120000;
const MAX_INTERVAL_MS = 86400000;
const WARMUP_MS = 6000;
const HEAD_CHUNK = 256 * 1024;
const MAX_HEAD_DECOMPRESSED = 1024 * 1024;
const MAX_MAGIC_RETRIES = 16;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const CACHE_MAX = 500;

const say = (level, text) => { try { (level === "error" ? console.error : console.info)(text); } catch (e) {} };
const short = (id) => String(id).slice(0, 20);

function dshHome() {
  const fromEnv = typeof process.env.DSH_HOME === "string" ? process.env.DSH_HOME.trim() : "";
  return fromEnv !== "" ? fromEnv : join(homedir(), ".dsh");
}

function capSet(map, key, value) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= CACHE_MAX) map.delete(map.keys().next().value);
  map.set(key, value);
}

// 返回 null 表示自适应模式；非空数组表示显式严格检查
function parseExpect(value) {
  let items = [];
  if (Array.isArray(value)) items = value.map((s) => String(s).trim());
  else {
    const raw = value === undefined || value === null ? (process.env.DSH_FLASH_PRESETS_SELFCHECK_EXPECT ?? "") : String(value);
    items = raw.split(",").map((s) => s.trim());
  }
  items = items.filter((s) => s.length > 0);
  return items.length > 0 ? Array.from(new Set(items)) : null;
}

// 进程级状态（挂 globalThis，插件热重载不丢基线与告警去重）
const GLOBAL_KEY = Symbol.for("dsh-flash-presets.composition-check.v2");
function sharedState() {
  let st = globalThis[GLOBAL_KEY];
  if (st === undefined || st === null || typeof st !== "object") {
    st = { baseline: new Map(), warned: new Map(), healed: new Map(), healing: new Set(), lastHealthy: 0, lastTotal: 0 };
    try { Object.defineProperty(globalThis, GLOBAL_KEY, { value: st, configurable: true, writable: true }); }
    catch (error) { globalThis[GLOBAL_KEY] = st; }
  }
  return st;
}

function expectedFor(cfg, state, id, names) {
  if (Array.isArray(cfg.expect)) return cfg.expect;
  if (!(state.baseline instanceof Map)) state.baseline = new Map();
  let base = state.baseline.get(id);
  if (base === undefined) {
    base = AUTO_CANDIDATES.filter((name) => names.includes(name));
    capSet(state.baseline, id, base);
  } else if (names.length > 0) {
    // 基线只增不减：会话后来才出现的候选命令（例如重选了预设）也纳入
    const grown = AUTO_CANDIDATES.filter((name) => base.includes(name) || names.includes(name));
    if (grown.length !== base.length) { base = grown; capSet(state.baseline, id, base); }
  }
  return base;
}

// 仅解首帧：会话日志是多帧 zstd
const presetCache = new Map();
const presetMiss = new Map();

function firstFrameText(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const chunk = Buffer.alloc(HEAD_CHUNK);
    const n = readSync(fd, chunk, 0, HEAD_CHUNK, 0);
    if (n <= 0) return null;
    const buf = chunk.subarray(0, n);
    let offset = 4;
    let attempts = 0;
    while (offset < n && attempts < MAX_MAGIC_RETRIES) {
      const end = buf.indexOf(ZSTD_MAGIC, offset);
      if (end < 0) break;
      attempts += 1;
      if (end > 4) {
        try { return zstdDecompressSync(buf.subarray(0, end), { maxOutputLength: MAX_HEAD_DECOMPRESSED }).toString("utf8"); } catch (error) {}
      }
      offset = end + 1;
    }
    try { return zstdDecompressSync(buf, { maxOutputLength: MAX_HEAD_DECOMPRESSED }).toString("utf8"); } catch (error) {}
    return null;
  } catch (error) {
    return null;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch (error) {} }
  }
}

export function headerPresetOf(sessionId) {
  if (sessionId === undefined || sessionId === null) return null;
  const key = dshHome() + "|" + String(sessionId);
  if (presetCache.has(key)) return presetCache.get(key);
  const missedAt = presetMiss.get(key);
  if (missedAt !== undefined && Date.now() - missedAt < 30000) return null;
  let preset = null;
  try {
    const root = join(dshHome(), "sessions");
    // 目录名就是会话 id（"session-<uuid>"）；老布局里也有裸 uuid 的写法，两种都试。
    const rawId = String(sessionId);
    if (!rawId || rawId === "." || rawId === ".." || /[\\/\0]/.test(rawId)) return null;
    const names = [rawId, "session-" + rawId];
    outer: for (const dir of readdirSync(root)) {
      for (const name of names) {
        for (const fname of ["session.v4.jsonl.zstd", "session.v4.jsonl"]) {
          const file = join(root, dir, name, fname);
          if (!existsSync(file)) continue;
          const text = fname.endsWith(".zstd") ? firstFrameText(file) : (() => {
            let fd;
            try {
              fd = openSync(file, "r");
              const chunk = Buffer.alloc(65536);
              const n = readSync(fd, chunk, 0, chunk.length, 0);
              return n > 0 ? chunk.subarray(0, n).toString("utf8") : null;
            } catch (error) { return null; } finally { if (fd !== undefined) { try { closeSync(fd); } catch (e2) {} } }
          })();
          if (text === null) continue;
          let meta;
          try {
            meta = JSON.parse(text.split("\n")[0]);
          } catch {
            continue;
          }
          if (meta === null || typeof meta !== "object") continue;
          const id = meta.agentPreset;
          preset = typeof id === "string" && id.length > 0 ? id : null;
          break outer;
        }
      }
    }
  } catch (error) { preset = null; }
  if (preset !== null) { capSet(presetCache, key, preset); presetMiss.delete(key); }
  else capSet(presetMiss, key, Date.now());
  return preset;
}

function sessionIdOf(agent) {
  if (agent === null || typeof agent !== "object") return null;
  const session = agent.session;
  const id = session !== undefined && session !== null
    ? (session.id !== undefined ? session.id : session.sessionId)
    : agent.id;
  return id === undefined || id === null ? null : id;
}

function serviceOf(ctx, name) {
  try {
    if (ctx[name] !== undefined) return ctx[name];
    if (typeof ctx.get === "function") return ctx.get(name);
  } catch (error) {}
  return undefined;
}

function commandNamesOf(commands, agent) {
  if (commands === undefined || commands === null) return null;
  try { return commands.list(agent).map((c) => c.name); } catch (error) { return null; }
}

function executorStateOf(tools, agent) {
  if (tools === undefined || tools === null || typeof tools.selectExecutor !== "function") return undefined;
  try { tools.selectExecutor(agent); return true; } catch (error) { return false; }
}

function describe(names, missing, executor) {
  const parts = [];
  if (names !== null) parts.push("命令层 = " + (names.length > 0 ? names.join(",") : "(空)"));
  if (missing.length > 0) parts.push("缺 " + missing.join("/"));
  if (executor === false) parts.push("工具执行器不可用");
  if (executor === undefined) parts.push("执行器未探测");
  return parts.join("，");
}

function resolvePresetForAgent(presets, agent, id) {
  try {
    if (presets && typeof presets.presetForSession === "function" && agent && agent.session !== undefined) {
      const fromSvc = presets.presetForSession(agent.session);
      if (typeof fromSvc === "string" && fromSvc.length > 0) return fromSvc;
    }
  } catch (error) {}
  return headerPresetOf(id);
}

function heal(child, agent, id, cfg, state, names, missing, executor, isDisposed) {
  const presets = serviceOf(child, "agentPresets");
  const preset = resolvePresetForAgent(presets, agent, id);
  const canSelect = presets !== undefined && typeof presets.select === "function";
  const canRecompose = presets !== undefined && typeof presets.recompose === "function" && agent && agent.ctx !== undefined;
  if ((!canSelect && !canRecompose) || preset === null) {
    say("error", TAG + " ⚠ 会话 " + short(id) + " 组合失效（" + describe(names, missing, executor)
      + "），但无法自动重挂（" + (preset === null ? "读不到会话当前的 preset id" : "缺少 agentPresets.select/recompose") + "）→ 请重启 dsh。");
    return;
  }
  state.healing.add(id);
  const attempt = () => {
    if (!canSelect && canRecompose) return Promise.resolve().then(() => presets.recompose(agent.ctx, preset)).then(() => "recompose");
    return Promise.resolve().then(() => presets.select(agent, preset)).then(() => "select").catch((error) => {
      const locked = error && (error.code === "agent-preset/locked" || /already started|locked/i.test(String(error.message || "")));
      if (locked && canRecompose) {
        return Promise.resolve().then(() => presets.recompose(agent.ctx, preset)).then(() => "recompose");
      }
      throw error;
    });
  };
  attempt()
    .then((via) => {
      if (typeof isDisposed === "function" && isDisposed()) return;
      const after = commandNamesOf(serviceOf(child, "commands"), agent) ?? [];
      const still = (Array.isArray(cfg.expect) ? cfg.expect : missing).filter((name) => !after.includes(name));
      const execStillBroken = executor === false && executorStateOf(serviceOf(child, "tools"), agent) === false;
      if (still.length > 0 || execStillBroken) {
        const detail = [
          ...(still.length > 0 ? ["仍缺 " + still.join("/")] : []),
          ...(execStillBroken ? ["工具执行器仍不可用"] : []),
        ].join("，");
        say("error", TAG + " ✗ 重挂 " + preset + " 后会话 " + short(id) + " " + detail + "（命令层 = " + (after.join(",") || "(空)") + "）→ 请重启 dsh。");
      } else {
        say("info", TAG + " ✓ 已用 " + preset + " 重挂会话 " + short(id) + "，命令层恢复（" + (via === "recompose" ? "原地 recompose" : "写入了 1 条 agent-preset/selected 事件") + "）。");
      }
    })
    .catch((error) => {
      if (typeof isDisposed === "function" && isDisposed()) return;
      say("error", TAG + " ✗ 重挂会话 " + short(id) + " 失败：" + String((error && error.message) || error) + " → 请重启 dsh。");
    })
    .finally(() => {
      state.healing.delete(id);
    });
}

function scan(child, cfg, state, isDisposed) {
  const agents = serviceOf(child, "agents");
  const commands = serviceOf(child, "commands");
  if (agents === undefined || commands === undefined || typeof agents.list !== "function") return;
  let list;
  try { list = agents.list(); } catch (error) { return; }
  if (!Array.isArray(list) || list.length === 0) return;
  const tools = serviceOf(child, "tools");
  if (!(state.baseline instanceof Map)) state.baseline = new Map();
  if (!(state.warned instanceof Map)) state.warned = new Map();
  if (!(state.healed instanceof Map) && !(state.healed instanceof Set)) state.healed = new Map();
  if (!(state.healing instanceof Set)) state.healing = new Set();
  const hasHealed = (k) => state.healed.has(k);
  const markHealed = (k) => {
    if (state.healed instanceof Map) capSet(state.healed, k, Date.now());
    else {
      if (state.healed.size >= CACHE_MAX) state.healed.delete(state.healed.values().next().value);
      state.healed.add(k);
    }
  };
  let healthy = 0;
  const fresh = [];
  for (const agent of list) {
    const rawId = sessionIdOf(agent);
    if (rawId === null) continue;
    const id = String(rawId);
    const names = commandNamesOf(commands, agent);
    if (names === null) continue;
    const executor = executorStateOf(tools, agent);
    // 执行器已经没了时，命令层很可能也是残缺的：不拿它建基线（否则基线是空的，以后也不会再期望 compact）
    const expect = executor === false && Array.isArray(cfg.expect) === false && !state.baseline.has(id)
      ? []
      : expectedFor(cfg, state, id, names);
    const missing = expect.filter((name) => !names.includes(name));
    const broken = missing.length > 0 || executor === false;
    if (!broken) { healthy += 1; state.warned.delete(id); continue; }
    if (state.healing.has(id)) continue;
    if (cfg.heal && !hasHealed(id)) {
      markHealed(id);
      heal(child, agent, id, cfg, state, names, missing, executor, isDisposed);
      continue;
    }
    // 去重：同一会话、缺的东西没变就不再报（签名变了 = 情况更糟或不同，才再报一次）
    const signature = missing.join("/") + "|" + (executor === false ? "x" : "");
    if (state.warned.get(id) === signature) continue;
    capSet(state.warned, id, signature);
    fresh.push({ id, text: describe(names, missing, executor) });
  }
  if (fresh.length > 0) {
    const tail = " → 该会话不能调工具或斜杠菜单缺命令。会话文件无损；处置：重启 dsh（推荐），"
      + "或在该会话的选择器里重选一次预设。自动重挂开关：DSH_FLASH_PRESETS_SELFCHECK_HEAL=1。"
      + "（同一会话不会重复报；若这是本 profile 本来就没有的命令，用 compositionCheck.expect 声明实际命令，或 compositionCheck.enabled=false 关掉自检）";
    if (fresh.length <= DETAIL_LIMIT) {
      for (const item of fresh) say("error", TAG + " ⚠ 会话 " + short(item.id) + " 的预设组合在运行期失效：" + item.text + tail);
    } else {
      say("error", TAG + " ⚠ " + fresh.length + " 个会话的预设组合在运行期失效（例：会话 " + short(fresh[0].id) + "：" + fresh[0].text + "）" + tail);
    }
  }
  state.lastHealthy = healthy;
  state.lastTotal = list.length;
}

function start(child, cfg) {
  const state = sharedState();
  let disposed = false;
  const isDisposed = () => disposed;
  const pass = () => {
    if (disposed) return;
    try { scan(child, cfg, state, isDisposed); }
    catch (error) { say("error", TAG + " 扫描失败（已忽略）:" + String((error && error.message) || error)); }
  };
  const warmup = setTimeout(pass, WARMUP_MS);
  const timer = setInterval(pass, cfg.intervalMs);
  try {
    if (typeof timer.unref === "function") timer.unref();
    if (typeof warmup.unref === "function") warmup.unref();
  } catch (error) {}
  try {
    if (typeof child.effect === "function") {
      child.effect(() => () => { disposed = true; clearTimeout(warmup); clearInterval(timer); }, "composition-check: timers");
    }
  } catch (error) {}
  say("info", TAG + " 已启用：每 " + Math.round(cfg.intervalMs / 1000) + "s 扫一次已挂载会话（期望命令 " + (Array.isArray(cfg.expect) ? cfg.expect.join("/") + "（显式）" : "自适应：会话里出现过的 " + AUTO_CANDIDATES.join("/") + "；执行器每次都查") + "，自动重挂 " + (cfg.heal ? "开" : "关") + "）");
}

export function scheduleCompositionCheck(ctx, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  if (opts.enabled === false || process.env.DSH_FLASH_PRESETS_SELFCHECK === "0") {
    say("info", TAG + " 未启用（compositionCheck.enabled=false 或 DSH_FLASH_PRESETS_SELFCHECK=0）");
    return;
  }
  const rawInterval = Number(opts.intervalMs);
  const cfg = {
    expect: parseExpect(opts.expect),
    intervalMs: Number.isFinite(rawInterval) && rawInterval >= 10000 ? Math.min(MAX_INTERVAL_MS, Math.floor(rawInterval)) : DEFAULT_INTERVAL_MS,
    heal: opts.heal === true || process.env.DSH_FLASH_PRESETS_SELFCHECK_HEAL === "1"
  };
  try {
    ctx.inject(["agents", "commands"], (child) => {
      try { start(child, cfg); }
      catch (error) { say("error", TAG + " 启动失败（已忽略）:" + String((error && error.message) || error)); }
    });
  } catch (error) {
    say("error", TAG + " inject 失败（已忽略）:" + String((error && error.message) || error));
  }
}

export const __internals = { scan, parseExpect, describe, sessionIdOf, expectedFor, sharedState, AUTO_CANDIDATES };
