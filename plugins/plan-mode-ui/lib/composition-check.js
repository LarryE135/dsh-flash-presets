// 预设组合的运行期自检（0.2.6 起）。
//
// 背景（2026-11-06 实测事故）：某次插件热重载后，之前已经打开的 22 条会话的 agent
// 预设组合层（tool executor / compaction / command-compact / command-goal / plan-mode）
// 被 cordis 连同旧插件图一起 dispose 掉，且不会自动重挂。用户的体感是
//   · 斜杠菜单里「压缩 compact」「计划 plan」「目标 goal」凭空消失；
//   · 再发一句就报 "The selected tool executor is unavailable."，会话彻底跑不动。
// 会话文件本身完全无损，重启 dsh（或重选一次预设）即恢复 —— 但那需要人**先发现**。
//
// 本模块只做两件事：
//   1. 检测：定时扫一遍**已挂载**的 agent，用两个只读探针判断组合是否还在
//        · commands.list(agent)        → 预设组合提供的命令（默认「自适应」：只对**这个会话
//                                          曾经出现过**的 compact/goal 要求它还在，见下方 #67 说明）
//        · tools.selectExecutor(agent) → 工具执行器是否仍被选中（纯查找：会抛错但不改状态）
//      「命令层只剩 profile 全局命令」正是事故的指纹（全局 export/feedback/permission 还在）。
//   2. 可选重挂：DSH_FLASH_PRESETS_SELFCHECK_HEAL=1 时，用会话首帧里的 preset id 调一次
//      agentPresets.select(agent, id) 强制重挂。注意这一步**会往会话日志写一条
//      agent-preset/selected 事件**（等同用户在选择器里点了一下），所以默认关闭。
//
// 不改任何会话文件（除非显式开了 heal）；任何异常都只记一条日志，绝不影响宿主。
//
// #67（0.3.5）：以前不配 expect 时硬性要求每个会话都有 compact。可 compact 在不少部署里
// 根本不存在 —— 上游 web profile 默认关掉 command-compact、第三方方案接管压缩、或者会话用的
// 根本不是本包的预设 —— 于是一装上就对每个会话报「缺 compact」，永远不会好。现在：
//   · 不配 expect（也没有 DSH_FLASH_PRESETS_SELFCHECK_EXPECT）= 自适应：每个会话第一次被扫到
//     时记下它实际有哪些候选命令（compact/goal）作为基线，之后只在「基线里有、现在没了」时
//     才算命令层失效。从没出现过的命令（被上游禁用、没装）永远不期望、不报警。执行器探针
//     照旧对所有会话生效 —— 热重载事故里执行器一定一起丢，所以基线还没建立时也能抓到。
//   · 显式配了 expect = 和以前一样严格检查（用户自己声明的就是本 profile 应有的命令）。
//   · 报警去重放在进程级（globalThis），插件重载 / inject 回调重跑也不会每轮重报；同一会话
//     只有「缺的东西变了」才再报一次，一轮里坏的会话多于 3 个时合并成一条汇总。

import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

const TAG = "[composition-check]";
// 自适应模式下的候选命令：都是本包预设组合提供的（command-compact / command-goal）。
const AUTO_CANDIDATES = ["compact", "goal"];
const DETAIL_LIMIT = 3;               // 一轮里逐条报警的会话数上限，多的合并成一条
const DEFAULT_INTERVAL_MS = 120000;   // 2 分钟扫一次，代价是几十次内存查表
const WARMUP_MS = 6000;               // 激活后先等插件图铺平
const HEAD_CHUNK = 256 * 1024;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const CACHE_MAX = 500;

const say = (level, text) => { try { (level === "error" ? console.error : console.info)(text); } catch (e) {} };
const short = (id) => String(id).slice(0, 20);

function dshHome() {
  const fromEnv = process.env.DSH_HOME;
  return fromEnv !== undefined && fromEnv !== "" ? fromEnv : join(homedir(), ".dsh");
}

function capSet(map, key, value) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= CACHE_MAX) map.delete(map.keys().next().value);
  map.set(key, value);
}

/**
 * 期望命令。返回 null = 自适应（没有显式声明）；数组 = 用户显式声明、严格检查。
 * 显式值可以是逗号分隔字符串或字符串数组；解析后为空的一律当没配（自适应）。
 */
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

// 进程级状态：插件重载时本模块可能被重新 import、inject 回调也可能重跑，
// 放在 globalThis 上才能让基线和「已报过」跨实例保留（否则每次重启自检都会重报一遍）。
const GLOBAL_KEY = Symbol.for("dsh-flash-presets.composition-check.v2");
function sharedState() {
  let st = globalThis[GLOBAL_KEY];
  if (st === undefined || st === null || typeof st !== "object") {
    st = { baseline: new Map(), warned: new Map(), healed: new Set(), lastHealthy: 0, lastTotal: 0 };
    try { Object.defineProperty(globalThis, GLOBAL_KEY, { value: st, configurable: true, writable: true }); }
    catch (error) { globalThis[GLOBAL_KEY] = st; }
  }
  return st;
}

/** 这个会话这一轮应当有的命令。显式 expect 原样返回；自适应时 = 候选 ∩ 该会话基线（首次扫到时建立）。 */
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

// 会话首帧（只读开头一小段；会话日志是多帧 zstd，整文件解压必然失败）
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
    const end = buf.indexOf(ZSTD_MAGIC, 4);
    const candidates = [];
    if (end > 4) candidates.push(buf.subarray(0, end));
    candidates.push(buf);
    for (const slice of candidates) {
      try { return zstdDecompressSync(slice).toString("utf8"); } catch (error) {}
    }
    return null;
  } catch (error) {
    return null;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch (error) {} }
  }
}

/** 会话首帧里的 preset id（重挂用）；读不到返回 null，30 秒内不重复重试。 */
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
    const names = [String(sessionId), "session-" + String(sessionId)];
    outer: for (const dir of readdirSync(root)) {
      for (const name of names) {
        const file = join(root, dir, name, "session.v4.jsonl.zstd");
        if (!existsSync(file)) continue;
        const text = firstFrameText(file);
        if (text === null) continue;
        const meta = JSON.parse(text.split("\n")[0]);
        const id = meta.agentPreset;
        preset = typeof id === "string" && id.length > 0 ? id : null;
        break outer;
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

/** 命令层探针：该 agent 可见的命令名；服务不可用时 null。 */
function commandNamesOf(commands, agent) {
  if (commands === undefined || commands === null) return null;
  try { return commands.list(agent).map((c) => c.name); } catch (error) { return null; }
}

/** 执行器探针：selectExecutor 是纯查找（缺失时抛 ToolExecutorUnavailableError）。 */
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

function heal(child, agent, id, cfg, names, missing, executor) {
  const presets = serviceOf(child, "agentPresets");
  const preset = headerPresetOf(id);
  if (presets === undefined || typeof presets.select !== "function" || preset === null) {
    say("error", TAG + " ⚠ 会话 " + short(id) + " 组合失效（" + describe(names, missing, executor)
      + "），但无法自动重挂（" + (preset === null ? "读不到会话首帧的 preset id" : "缺少 agentPresets.select") + "）→ 请重启 dsh。");
    return;
  }
  Promise.resolve()
    .then(() => presets.select(agent, preset))
    .then(() => {
      const after = commandNamesOf(serviceOf(child, "commands"), agent) ?? [];
      const still = (Array.isArray(cfg.expect) ? cfg.expect : missing).filter((name) => !after.includes(name));
      if (still.length > 0) {
        say("error", TAG + " ✗ 重挂 " + preset + " 后会话 " + short(id) + " 仍缺 " + still.join("/") + "（命令层 = " + (after.join(",") || "(空)") + "）→ 请重启 dsh。");
      } else {
        say("info", TAG + " ✓ 已用 " + preset + " 重挂会话 " + short(id) + "，命令层恢复（写入了 1 条 agent-preset/selected 事件）。");
      }
    })
    .catch((error) => {
      say("error", TAG + " ✗ 重挂会话 " + short(id) + " 失败：" + String((error && error.message) || error) + " → 请重启 dsh。");
    });
}

function scan(child, cfg, state) {
  const agents = serviceOf(child, "agents");
  const commands = serviceOf(child, "commands");
  if (agents === undefined || commands === undefined || typeof agents.list !== "function") return;
  let list;
  try { list = agents.list(); } catch (error) { return; }
  if (!Array.isArray(list) || list.length === 0) return;
  const tools = serviceOf(child, "tools");
  if (!(state.baseline instanceof Map)) state.baseline = new Map();
  if (!(state.warned instanceof Map)) state.warned = new Map();
  if (!(state.healed instanceof Set)) state.healed = new Set();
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
    if (cfg.heal && !state.healed.has(id)) {
      state.healed.add(id);
      heal(child, agent, id, cfg, names, missing, executor);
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
  const pass = () => {
    try { scan(child, cfg, state); }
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
      child.effect(() => () => { clearTimeout(warmup); clearInterval(timer); }, "composition-check: timers");
    }
  } catch (error) {}
  say("info", TAG + " 已启用：每 " + Math.round(cfg.intervalMs / 1000) + "s 扫一次已挂载会话（期望命令 " + (Array.isArray(cfg.expect) ? cfg.expect.join("/") + "（显式）" : "自适应：会话里出现过的 " + AUTO_CANDIDATES.join("/") + "；执行器每次都查") + "，自动重挂 " + (cfg.heal ? "开" : "关") + "）");
}

/**
 * 等 agents/commands 就绪后启动自检；任何异常都只记一条日志。
 * @param ctx - 插件上下文（本插件不 inject 这两个服务，用 ctx.inject 等它们出现）
 * @param options - {enabled?: boolean, expect?: string[] | string, intervalMs?: number, heal?: boolean}
 */
export function scheduleCompositionCheck(ctx, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  if (opts.enabled === false || process.env.DSH_FLASH_PRESETS_SELFCHECK === "0") {
    say("info", TAG + " 未启用（compositionCheck.enabled=false 或 DSH_FLASH_PRESETS_SELFCHECK=0）");
    return;
  }
  const cfg = {
    expect: parseExpect(opts.expect),
    intervalMs: Number.isFinite(Number(opts.intervalMs)) && Number(opts.intervalMs) >= 10000 ? Number(opts.intervalMs) : DEFAULT_INTERVAL_MS,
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
