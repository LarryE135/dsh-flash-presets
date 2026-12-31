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
    const strict = opts && opts.strict === true;
    const fallback = { default: { tier: "off", scope: "auto", max: false, autoApprove: false }, sessions: Object.create(null), updatedAt: null };
    try {
      const raw = JSON.parse(readFileRetrySync(storePath(), "utf8"));
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        if (opts.refresh) throw new TypeError("invalid plan settings");
        return fallback;
      }
      const dfltRaw = raw.default !== null && typeof raw.default === "object" ? raw.default : raw; // v1 兼容
      const sessions = Object.create(null);
      if (raw.sessions !== null && typeof raw.sessions === "object") {
        for (const [id, v] of Object.entries(raw.sessions)) {
          if (!isSafeSessionId(id) || v === null || typeof v !== "object") continue;
          const tier = pickTier(v.tier), scope = pickScope(v.scope);
          const max = typeof v.max === "boolean" ? v.max : undefined;
          const autoApprove = typeof v.autoApprove === "boolean" ? v.autoApprove : undefined;
          // 会话行存在即代表显式覆盖；旧版 pinned 仅读不写回
          if (tier === undefined && scope === undefined && max === undefined && autoApprove === undefined) continue;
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
    } catch (error) {
      // 写锁内仅对文件不存在（ENOENT）或损坏 JSON（SyntaxError）回退空表；瞬态 I/O 错误（EBUSY/EPERM 等）向上抛错中止写回
      if (strict && error && error.code !== "ENOENT" && (opts.refresh || !(error instanceof SyntaxError))) throw error;
      return fallback;
    }
  }

  let state = load();

  // 批准前必须读到共享设置的当前版本。读取故障时保留运行配置，但本次不能代答。
  function refresh() {
    try { state = load({ strict: true, refresh: true }); return true; }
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

  function loadSessionField(field, opts = {}) {
    const strict = opts && opts.strict === true;
    const map = new Map();
    try {
      const raw = JSON.parse(readFileRetrySync(sessionsPath(), "utf8"));
      const rows = raw !== null && typeof raw === "object" && raw[field] !== null && typeof raw[field] === "object"
        ? raw[field] : {};
      const now = Date.now();
      for (const [key, ts] of Object.entries(rows)) {
        if (UNSAFE_KEYS.has(key)) continue;
        if (typeof ts === "number" && now - ts < PLANNED_TTL_MS) map.set(key, ts);
      }
    } catch (error) {
      /* 首次运行或文件损坏：空表；写锁内遇到其他 I/O 错误向上抛错防清空 sessions.json */
      if (strict && error && error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    return map;
  }

  // scope=first 的“已规划”记忆：落盘，重启后仍然记得（键为 id 字符串）
  const plannedSessions = loadSessionField("planned");
  // 落盘记录本插件开启的原生计划模式归属（重启后切 off 仍可收回）
  const bridgeOwned = loadSessionField("bridged");
  // 暂时不能落盘的撤销在下次提交时重试。不能用过时的本地快照覆盖其他实例的新归属。
  const pendingPlannedDeletes = new Map();
  const pendingOwnedDeletes = new Map();

  function applyDeletes(disk, pending) {
    for (const [key, at] of pending) if (disk.get(key) <= at) disk.delete(key);
  }

  function savePlanned(mutation = {}) {
    if (mutation.plannedDel !== undefined) pendingPlannedDeletes.set(mutation.plannedDel, Date.now());
    if (mutation.ownedDel !== undefined) pendingOwnedDeletes.set(mutation.ownedDel, Date.now());
    if (mutation.plannedSet) pendingPlannedDeletes.delete(mutation.plannedSet[0]);
    if (mutation.ownedSet) pendingOwnedDeletes.delete(mutation.ownedSet[0]);
    try {
      mkdirSync(dirPath, { recursive: true, mode: 0o700 });
      // 跨进程锁内重读合并写回，避免多实例覆写 planned / bridged
      withLock(sessionsPath() + ".lock", () => {
        const now = Date.now();
        const diskPlanned = loadSessionField("planned", { strict: true });
        const diskOwned = loadSessionField("bridged", { strict: true });
        applyDeletes(diskPlanned, pendingPlannedDeletes);
        applyDeletes(diskOwned, pendingOwnedDeletes);
        const planned = mergeSessionMap(diskPlanned, plannedSessions, mutation.plannedSet, undefined, now, PLANNED_TTL_MS, PLANNED_MAX);
        const bridged = mergeSessionMap(diskOwned, bridgeOwned, mutation.ownedSet, undefined, now, PLANNED_TTL_MS, PLANNED_MAX);
        writeJsonAtomic(sessionsPath(), { version: 1, planned, bridged });
        pendingPlannedDeletes.clear();
        pendingOwnedDeletes.clear();
      });
    } catch (error) {
      console.error("[plan-mode-ui] persist sessions failed:", error);
    }
  }

  function markOwned(key) {
    if (key === undefined || key === null || bridgeOwned.has(key)) return;
    const now = Date.now();
    bridgeOwned.set(key, now);
    while (bridgeOwned.size > PLANNED_MAX) bridgeOwned.delete(bridgeOwned.keys().next().value);
    if (typeof key === "string") savePlanned({ ownedSet: [key, now] });
  }

  function unmarkOwned(key) {
    if (key === undefined || key === null) return;
    if (bridgeOwned.delete(key) && typeof key === "string") savePlanned({ ownedDel: key });
  }

  function rememberPlanned(key) {
    if (key === undefined || key === null) return;
    const now = Date.now();
    plannedSessions.set(key, now);
    for (const [k, ts] of plannedSessions) {
      if (now - ts > PLANNED_TTL_MS) plannedSessions.delete(k); // 过期清理
    }
    while (plannedSessions.size > PLANNED_MAX) plannedSessions.delete(plannedSessions.keys().next().value); // 有界
    if (typeof key === "string") savePlanned({ plannedSet: [key, now] });
  }

  function forgetPlanned(key) {
    if (key === undefined || key === null) return;
    if (plannedSessions.delete(key) && typeof key === "string") savePlanned({ plannedDel: key });
  }

  return {
    load,
    refresh,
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
