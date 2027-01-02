// plan-mode-ui 持久化状态存储（state.json + sessions.json）与会话键规范化。
// 零模块级可变状态：调用 createPlanStore() 获取独立实例，保证按 query 隔离测试。

import { randomBytes } from "node:crypto";
import { writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { dshHome, withLock, mergeSessionMap, renameAtomicSync } from "./fs-lock.js?api=2";
import { readFileRetrySync } from "./fs-retry.js";

export const TIERS = new Set(["off", "light", "assess"]);
export const SCOPES = new Set(["always", "auto", "first"]);
export const SETTINGS_MAX = 50; // 每会话覆盖条数上限
export const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export const PLANNED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PLANNED_MAX = 1000;

export const isSafeSessionId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !UNSAFE_KEYS.has(id);
// 单向兼容历史 tier="full"：旧 state.json 或旧客户端发来的 "full" 自动迁移为 "assess"（研判模式）
export const pickTier = (v) => (v === "full" ? "assess" : TIERS.has(v) ? v : undefined);
export const pickScope = (v) => (SCOPES.has(v) ? v : undefined);
export const sidOfKey = (key) => (typeof key === "string" && key.startsWith("id:") ? key.slice(3) : null);

// 会话键：优先用 id 字符串，拿不到 id 才退回对象身份——
// session/event 给的 session 与 context.agent.session 未必是同一个对象
export function sessionKey(session) {
  if (session === undefined || session === null) return undefined;
  // 字符串输入统一补 "id:" 前缀（幂等）：sidOfKey 只认带前缀的键，
  // 任何裸 id 通路都会静默回落到全局默认档 —— 这种坑查起来极费时间。
  if (typeof session === "string") return session.startsWith("id:") ? session : "id:" + session;
  const id = session.id !== undefined ? session.id
    : session.sessionId !== undefined ? session.sessionId
    : session.key !== undefined ? session.key : undefined;
  if (typeof id === "string" && id.length > 0) return "id:" + id;
  if (typeof id === "number" && Number.isFinite(id)) return "id:" + String(id);
  return session;
}

// 首次启动可无文件。已有文件无法解析时，刷新或锁内合并必须中止，不能把空表写回。
function readPlanFile(path, fields, strict) {
  try {
    const raw = JSON.parse(readFileRetrySync(path, "utf8").replace(/^\uFEFF/, ""));
    const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
    if (!record(raw) || fields.some(key => Object.hasOwn(raw, key) && !record(raw[key]))) {
      throw new TypeError("invalid plan data");
    }
    return raw;
  } catch (error) {
    if (strict && error?.code !== "ENOENT") throw error;
    return null;
  }
}

export function createPlanStore() {
  const dirPath = join(dshHome(), "plan-mode-ui");
  const storePath = () => join(dirPath, "state.json");
  const sessionsPath = () => join(dirPath, "sessions.json");
  let tmpSeq = 0;

  function writeJsonAtomic(target, data) {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    tmpSeq += 1;
    const tmp = target + "." + process.pid + "." + Date.now() + "." + tmpSeq + "." + randomBytes(6).toString("hex") + ".tmp";
    try {
      writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", flag: "wx", mode: 0o600 });
      renameAtomicSync(tmp, target);
    } catch (error) {
      if (error?.code !== "EEXIST") {
        try { unlinkSync(tmp); } catch {}
      }
      throw error;
    }
  }

  // 设置分两层：default（全局默认）+ sessions（按会话覆盖）。
  // 旧格式 { tier, scope } 自动迁移成 default，会话覆盖为空。
  function load(opts = {}) {
    const raw = readPlanFile(storePath(), ["default", "sessions"], opts?.strict === true);
    if (!raw) return { default: { tier: "off", scope: "auto", max: false, autoApprove: false }, sessions: Object.create(null), updatedAt: null };
    const dfltRaw = raw.default ?? raw; // v1 兼容
    const sessions = Object.create(null);
    if (raw.sessions) {
      for (const [id, v] of Object.entries(raw.sessions)) {
        if (!isSafeSessionId(id) || v === null || typeof v !== "object" || Array.isArray(v)) {
          if (opts.strict) throw new TypeError("invalid plan session");
          continue;
        }
        const tier = pickTier(v.tier), scope = pickScope(v.scope);
        const max = typeof v.max === "boolean" ? v.max : undefined;
        const autoApprove = typeof v.autoApprove === "boolean" ? v.autoApprove : undefined;
        // 会话行存在即代表显式覆盖；旧版 pinned 仅读不写回
        const empty = tier === undefined && scope === undefined && max === undefined && autoApprove === undefined;
        // 首次冷启动可降级。刷新或锁内合并不得把坏字段替换成默认值再写回。
        if (opts.strict && (empty || (v.tier !== undefined && tier === undefined)
            || (v.scope !== undefined && scope === undefined) || (v.max !== undefined && max === undefined)
            || (v.autoApprove !== undefined && autoApprove === undefined))) throw new TypeError("invalid plan session settings");
        if (empty) continue;
        sessions[id] = {
          ...(tier === undefined ? {} : { tier }),
          ...(scope === undefined ? {} : { scope }),
          ...(max === undefined ? {} : { max }),
          ...(autoApprove === undefined ? {} : { autoApprove })
        };
      }
    }
    const dflt = { tier: pickTier(dfltRaw.tier) ?? "off", scope: pickScope(dfltRaw.scope) ?? "auto", max: dfltRaw.max === true, autoApprove: dfltRaw.autoApprove === true };
    // 每个会话行都整份冻结：早期版本只记用户动过的那几个字段，其余跟着默认走，
    // 于是"别的会话一改全局，这个对话也被带着跑"。缺项按当前默认补齐一次。
    for (const over of Object.values(sessions)) {
      if (over.tier === undefined) over.tier = dflt.tier;
      if (over.scope === undefined) over.scope = dflt.scope;
      if (over.max === undefined) over.max = dflt.max;
      // autoApprove 故意不补齐：未显式设置时始终跟随全局默认
    }
    return {
      default: dflt,
      sessions,
      sessionOrder: Array.isArray(raw.sessionOrder) ? raw.sessionOrder : [],
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null
    };
  }

  let state = load();

  // 批准前必须读到共享设置的当前版本。读取故障时保留运行配置，但本次不能代答。
  function refresh() {
    try { state = load({ strict: true }); return true; }
    catch { return false; }
  }

  function save(targetState = state, touched = null) {
    // 整数键枚举时会自动升序。把写入顺序独立落盘，旧文件首次按原有键序迁移。
    const rows = targetState.sessions;
    const order = new Set((targetState.sessionOrder ?? []).filter(id => isSafeSessionId(id) && Object.hasOwn(rows, id)));
    for (const id of Object.keys(rows)) order.add(id);
    if (touched !== null && order.delete(touched)) order.add(touched);
    const ids = [...order];
    targetState.sessionOrder = ids.slice(-SETTINGS_MAX);
    if (ids.length > SETTINGS_MAX) {
      targetState.sessions = Object.assign(Object.create(null), rows);
      for (const id of ids.slice(0, -SETTINGS_MAX)) delete targetState.sessions[id];
    }
    try {
      writeJsonAtomic(storePath(), targetState);
    } catch (error) {
      console.error("[plan-mode-ui] persist failed:", error);
      throw error;
    }
  }

  // state.json 的锁沿用 ./fs-lock.js 提供的 withLock
  function withStateLock(fn) {
    mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    return withLock(storePath() + ".lock", fn);
  }

  // 会话生效设置：会话覆盖优先，缺项落回全局默认
  function settingsFor(key) {
    const sid = sidOfKey(key);
    const over = sid !== null && isSafeSessionId(sid) && Object.prototype.hasOwnProperty.call(state.sessions, sid)
      ? state.sessions[sid] : undefined;
    return {
      tier: over !== undefined && over.tier !== undefined ? over.tier : state.default.tier,
      scope: over !== undefined && over.scope !== undefined ? over.scope : state.default.scope,
      max: over !== undefined && over.max !== undefined ? over.max === true : state.default.max === true,
      autoApprove: over !== undefined && over.autoApprove !== undefined ? over.autoApprove === true : state.default.autoApprove === true,
      // 只要有"本会话行"就是 session 来源：行的存在即"钉住本会话"，
      // 不能再用"值与默认是否相同"来推断（否则勾了仅本会话、值恰好等于默认时会被误判为全局）。
      source: over !== undefined ? "session" : "default"
    };
  }

  function sessionMap(rows, now, strict) {
    const map = new Map();
    for (const [key, ts] of Object.entries(rows ?? {})) {
      if (!key || UNSAFE_KEYS.has(key) || !Number.isSafeInteger(ts) || ts < 0) {
        if (strict) throw new TypeError("invalid plan session timestamp");
        continue;
      }
      if (now - ts < PLANNED_TTL_MS) map.set(key, ts);
    }
    return map;
  }

  // 同一份快照中的 scope=first 已规划记忆和本插件开启的原生计划模式归属。
  function loadSessions(strict = false) {
    const raw = readPlanFile(sessionsPath(), ["planned", "bridged"], strict);
    const now = Date.now();
    return { planned: sessionMap(raw?.planned, now, strict), bridged: sessionMap(raw?.bridged, now, strict) };
  }
  const { planned: plannedSessions, bridged: bridgeOwned } = loadSessions();
  // 只重放尚未提交的显式变更。直接合并整份内存会复活其他实例已删除的记录。
  const pendingPlanned = new Map();
  const pendingOwned = new Map();

  function applyPending(disk, pending) {
    let changed = false;
    for (const [key, { at, remove }] of pending) {
      if (disk.get(key) > at) continue; // 暂时无法写入期间，别的实例已经设置过更新的值。
      if (disk.delete(key)) changed = true;
      if (!remove) {
        disk.set(key, at);
        changed = true;
      }
    }
    return changed;
  }

  function mergeSessions(commit) {
    const now = Date.now();
    const { planned: diskPlanned, bridged: diskOwned } = loadSessions(true);
    const changedPlanned = applyPending(diskPlanned, pendingPlanned);
    const changedOwned = applyPending(diskOwned, pendingOwned);
    const planned = mergeSessionMap(diskPlanned, plannedSessions, undefined, undefined, now, PLANNED_TTL_MS, PLANNED_MAX);
    const bridged = mergeSessionMap(diskOwned, bridgeOwned, undefined, undefined, now, PLANNED_TTL_MS, PLANNED_MAX);
    if (!commit) return;
    if (changedPlanned || changedOwned) writeJsonAtomic(sessionsPath(), { version: 1, planned, bridged });
    pendingPlanned.clear();
    pendingOwned.clear();
  }

  function refreshSessions() {
    try { mergeSessions(false); return true; }
    catch { return false; }
  }

  function updateSession(memory, pending, key, remove) {
    if (key == null) return;
    const at = Date.now();
    memory.delete(key);
    if (!remove) {
      memory.set(key, at);
      while (memory.size > PLANNED_MAX) memory.delete(memory.keys().next().value);
    }
    if (typeof key !== "string") return;
    // 本地没有该键也要到锁内核对，手动进入等操作可能撤销的是其他实例的归属。
    pending.delete(key);
    pending.set(key, { at, remove });
    while (pending.size > PLANNED_MAX) pending.delete(pending.keys().next().value);
    try {
      mkdirSync(dirPath, { recursive: true, mode: 0o700 });
      withLock(sessionsPath() + ".lock", () => mergeSessions(true));
    } catch (error) {
      console.error("[plan-mode-ui] persist sessions failed:", error);
    }
  }

  function markOwned(key) { updateSession(bridgeOwned, pendingOwned, key, false); }
  function unmarkOwned(key) { updateSession(bridgeOwned, pendingOwned, key, true); }
  function rememberPlanned(key) { updateSession(plannedSessions, pendingPlanned, key, false); }
  function forgetPlanned(key) { updateSession(plannedSessions, pendingPlanned, key, true); }

  return {
    load,
    refresh,
    refreshSessions,
    save,
    withStateLock,
    getState: () => state,
    setState: (next) => { state = next; },
    settingsFor,
    plannedSessions,
    bridgeOwned,
    markOwned,
    unmarkOwned,
    rememberPlanned,
    forgetPlanned,
  };
}
