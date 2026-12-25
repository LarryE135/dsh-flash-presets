// plan-mode-ui HTTP API 路由处理器（/api/plan-mode/state 与 /api/plan-mode/progress）。
// 零模块级可变状态：通过 createStateHandler / createProgressHandler 注入实例状态。

import { headlessForced, headlessPromptOnly } from "./fs-lock.js";
import { sendJson, readBody, admitHostRequest, sameOrigin } from "./host-auth.js?api=2";
import { capSet } from "./plan-paths.js?api=2";
import { SCOPES, UNSAFE_KEYS, isSafeSessionId, pickTier } from "./plan-store.js?api=2";
import { defer } from "./plan-bridge.js?api=2";
import { longTaskCount } from "./monitor-route.js?api=2";

export function createStateHandler(deps) {
  const {
    store,
    bridge,
    agents,
    agentFor,
    phaseRecords,
    assessEngaged,
    planningProduced,
    autoFires,
    sectionProbe,
    planChecks,
    sectionStats,
    autoStats,
    reviewGuardStats,
    gateStats,
    isSubagent,
    capAdd,
    stateMapCap,
    planningTtlMs,
    activeTurnMaxMs,
    pruneStale,
    currentPhase,
    indicatorOf,
    getLastSession,
    getLastPlanCheck,
    isAlive,
    captureAlive,
  } = deps;
  const resolveAgent = typeof agentFor === "function" ? agentFor : (_ctx, k) => agents.get(k);
  const checkAlive = typeof isAlive === "function" ? isAlive : () => true;
  const guardAlive = typeof captureAlive === "function" ? captureAlive : () => checkAlive;
  const tierSeq = new Map();
  const bumpTierSeq = (key) => {
    const next = (tierSeq.get(key) ?? 0) + 1;
    capSet(tierSeq, key, next, stateMapCap);
    return next;
  };

  function updateBridgeTier(ctx, key, tier) {
    if (bridge.bridgeTier.has(key)) capSet(bridge.bridgeTier, key, tier, stateMapCap);
    // 回合内 set(false) 可能只排队。切回时必须覆盖待提交的退出意图。
    const agent = resolveAgent(ctx, key);
    if (!agent || !bridge.cancelIntent.has(key) || isSubagent(agent.session)) return;
    const mySeq = bumpTierSeq(key);
    const stillAlive = guardAlive();
    defer(() => {
      if (!stillAlive()) return;
      if (tierSeq.get(key) !== mySeq) return;
      if (resolveAgent(ctx, key) === agent && store.settingsFor(key).tier === tier && bridge.cancelIntent.has(key)) {
        bridge.nativeEnter(ctx, agent, key, tier);
      }
    });
  }

  function scheduleDeferredOff(ctx, offKey, offAgent) {
    const hadCancel = bridge.cancelIntent.has(offKey);
    const mySeq = bumpTierSeq(offKey);
    capAdd(bridge.cancelIntent, offKey, stateMapCap); // 只有确实发起退出时才记取消，避免无 agent 时遗留脏意图（P1-R3）
    const stillAlive = guardAlive();
    defer(() => {
      if (!stillAlive()) return;
      if (tierSeq.get(offKey) !== mySeq) return;
      if (resolveAgent(ctx, offKey) !== offAgent || store.settingsFor(offKey).tier !== "off") {
        if (!hadCancel) bridge.cancelIntent.delete(offKey);
        return;
      }
      bridge.nativeLeave(ctx, offAgent, offKey, true);
    });
  }

  return async function handleState(req, res, ctx, peer) {
    try {
      const auth = admitHostRequest(ctx, req, peer);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, message: auth.message });
      if (req.method !== "GET" && req.method !== "POST") {
        return sendJson(res, 405, { ok: false, message: "method not allowed" });
      }
      // 跨站提交补充防护（宿主身份验证之后）：只接受同源 + JSON + 写操作客户端头
      if (!sameOrigin(req, req.method)) return sendJson(res, 403, { ok: false, message: "cross-origin rejected" });
      // ?session=<id>：GET 只返回该会话的阶段；POST 把设置写到该会话（缺省写全局默认）
      let requested = null;
      try {
        const url = new URL(String(req.url ?? "/"), "http://localhost");
        const ids = url.searchParams.getAll("session");
        const q = ids[0];
        if (ids.length > 1 || q === "") return sendJson(res, 400, { ok: false, message: "invalid session id" });
        if (q !== undefined) {
          if (q.length > 200) return sendJson(res, 400, { ok: false, message: "session id too long (max 200)" });
          if (UNSAFE_KEYS.has(q)) return sendJson(res, 400, { ok: false, message: "invalid session id" });
          requested = q;
        }
      } catch (error) {
        return sendJson(res, 400, { ok: false, message: "invalid request url" });
      }
      if (req.method === "POST") {
        const ctype = String(req.headers["content-type"] ?? "");
        if (ctype.split(";")[0].trim().toLowerCase() !== "application/json") {
          return sendJson(res, 415, { ok: false, message: "content-type must be application/json" });
        }
        const body = await readBody(req);
        if (!body.ok) {
          if (body.tooLarge) {
            sendJson(res, 413, { ok: false, message: "body too large (max 8192 bytes)" }, { connection: "close" });
            try { req.resume?.(); } catch (error) {} // 排掉剩余数据，让 413 真的发出去
          } else {
            sendJson(res, 400, { ok: false, message: "request body aborted" }, { connection: "close" });
          }
          return;
        }
        const raw = body.text.trim();
        let patch = {};
        if (raw.length > 0) {
          try { patch = JSON.parse(raw); } catch { return sendJson(res, 400, { ok: false, message: "invalid JSON" }); }
          if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
            return sendJson(res, 400, { ok: false, message: "invalid JSON payload" });
          }
        }
        if (patch.tier !== undefined) {
          const normalizedTier = pickTier(patch.tier);
          if (normalizedTier === undefined) return sendJson(res, 400, { ok: false, message: "tier must be off|light|assess" });
          patch.tier = normalizedTier;
        }
        if (patch.scope !== undefined && !SCOPES.has(patch.scope)) return sendJson(res, 400, { ok: false, message: "scope must be always|auto|first" });
        if (patch.max !== undefined && typeof patch.max !== "boolean") return sendJson(res, 400, { ok: false, message: "max must be boolean" });
        if (patch.autoApprove !== undefined && typeof patch.autoApprove !== "boolean") return sendJson(res, 400, { ok: false, message: "autoApprove must be boolean" });
        if (patch.reset !== undefined && typeof patch.reset !== "boolean") return sendJson(res, 400, { ok: false, message: "reset must be boolean" });
        // pin 字段已在 0.5.1 退役：旧缓存客户端还会带它，这里静默忽略（不再有"取消勾选"的副作用）
        const keys = ["tier", "scope", "max", "autoApprove"].filter((k) => patch[k] !== undefined);
        // 动作型请求（与设置写入互斥）：目前只有退出原生计划模式一个。
        // 官方胶囊被本插件隐藏后，退出入口由面板提供，落到这里执行 /plan off。
        if (patch.action !== undefined) {
          if (patch.action !== "plan-off") return sendJson(res, 400, { ok: false, message: 'action must be "plan-off"' });
          if (keys.length > 0 || patch.reset !== undefined) return sendJson(res, 400, { ok: false, message: "action cannot be combined with tier/scope/max/autoApprove/reset" });
          if (requested === null) return sendJson(res, 400, { ok: false, message: "session required for action=plan-off" });
          const key = "id:" + requested;
          const agent = resolveAgent(ctx, key);
          if (agent === undefined) return sendJson(res, 409, { ok: false, message: "agent not attached (send a message in this session first)" });
          // 脱离当前派发栈再发退出请求。queued 只代表宿主已接收，下一次 pre-step 才真正切换。
          const stillAlive = guardAlive();
          await new Promise(resolve => defer(resolve));
          if (!stillAlive() || resolveAgent(ctx, key) !== agent) return sendJson(res, 409, { ok: false, message: "agent detached" });
          capAdd(bridge.cancelIntent, key, stateMapCap);
          const outcome = await bridge.nativeLeave(ctx, agent, key, true);
          const native = bridge.nativeOf(ctx, requested);
          if (outcome === "unavailable" || outcome === "cancelled") {
            return sendJson(res, 409, { ok: false, native, session: requested, message: outcome === "cancelled" ? "native /plan off cancelled" : "native /plan off unavailable" });
          }
          assessEngaged.delete(key);
          planningProduced.delete(key);
          const pending = outcome === "queued" || native;
          return sendJson(res, pending ? 202 : 200, { ok: true, native, pending, session: requested });
        }
        if (patch.reset === true && requested === null) return sendJson(res, 400, { ok: false, message: "session required for reset" });
        if (patch.reset === true && keys.length > 0) return sendJson(res, 400, { ok: false, message: "reset cannot be combined with tier/scope/max/autoApprove" });
        if (keys.length > 0 || patch.reset === true) store.withStateLock(() => {
          const baseState = store.load({ strict: true }); // 以磁盘现状为底，瞬态 I/O 错误直接中止而非以空表覆写磁盘
          store.setState(baseState);
          const prevTier = requested === null ? baseState.default.tier : store.settingsFor("id:" + requested).tier;
          let nextState = baseState;
          if (requested === null) {
            // 无 ?session= = 写全局默认（设置页专用）。已个性化的会话行一律保留：
            // 它们是用户对该对话的显式选择，不该被后续的全局改动冲掉。
            const dflt = { ...baseState.default };
            for (const k of keys) dflt[k] = patch[k];
            nextState = { ...baseState, default: dflt };
          } else if (patch.reset === true) {
            // 「恢复全局默认」：删掉本会话行，回到跟随全局（幂等）
            if (Object.prototype.hasOwnProperty.call(baseState.sessions, requested)) {
              const next = Object.assign(Object.create(null), baseState.sessions);
              delete next[requested];
              nextState = { ...baseState, sessions: next };
            }
          } else {
            // 写本会话行（隐式：面板 = 这个对话自己的设置）。
            // 三项整份写入，避免没改到的字段继续跟着全局而被别的会话带跑。
            const eff = store.settingsFor("id:" + requested);
            // 只冻结 tier/scope/max；autoApprove 仅在本次显式设置时才写入行（见下方 keys 循环）
            const prevRow = Object.prototype.hasOwnProperty.call(baseState.sessions, requested) ? baseState.sessions[requested] : {};
            // autoApprove 是本对话的独立开关：改档位/范围/Max 时必须原样带过来，
            // 否则用户只是拖了下档位，自动批准就静默回落成全局值（界面跟着变，但用户没关过）。
            const over = { tier: eff.tier, scope: eff.scope, max: eff.max };
            if (prevRow.autoApprove !== undefined) over.autoApprove = prevRow.autoApprove;
            for (const k of keys) over[k] = patch[k];
            const next = Object.assign(Object.create(null), baseState.sessions);
            next[requested] = over;
            nextState = { ...baseState, sessions: next };
          }
          nextState = { ...nextState, updatedAt: new Date().toISOString() };
          // 先落盘再提交内存状态，save() 抛错时不污染内存 state
          store.save(nextState, requested);
          store.setState(nextState);
          // 显式切档位时同步进/退原生计划模式（切 off 只关插件自开的；只改 max/autoApprove/scope 不强开）
          if (requested !== null && (patch.tier !== undefined || patch.reset === true)) {
            const onKey = "id:" + requested;
            const effAfter = store.settingsFor(onKey);
            const onTier = effAfter.tier;
            if (onTier === "off" || (onTier === "assess" && prevTier !== "assess")) {
              assessEngaged.delete(onKey);
              planningProduced.delete(onKey);
            }
            if ((onTier === "light" || onTier === "assess") && !headlessForced() && !headlessPromptOnly()) {
              const onAgent = resolveAgent(ctx, onKey);
              if (bridge.bridgeTier.has(onKey) || bridge.cancelIntent.has(onKey)) {
                updateBridgeTier(ctx, onKey, onTier);
              } else if (onAgent !== undefined && !bridge.nativeOpen.has(onKey) && !isSubagent(onAgent.session)
                  && !(effAfter.scope === "first" && store.plannedSessions.has(onKey))) {
                const mySeq = bumpTierSeq(onKey);
                const stillAlive = guardAlive();
                defer(() => {
                  if (!stillAlive()) return;
                  if (tierSeq.get(onKey) !== mySeq) return;
                  if (resolveAgent(ctx, onKey) !== onAgent || store.settingsFor(onKey).tier !== onTier) return;
                  bridge.nativeEnter(ctx, onAgent, onKey, onTier);
                });
              }
            }
          }
          if (requested === null && (patch.tier === "light" || patch.tier === "assess")) {
            for (const k of new Set([...bridge.bridgeTier.keys(), ...bridge.cancelIntent])) {
              if ((bridge.bridgeTier.has(k) || store.bridgeOwned.has(k))
                  && store.settingsFor(k).source === "default" && !headlessForced() && !headlessPromptOnly()) {
                updateBridgeTier(ctx, k, patch.tier);
              }
            }
          }
          if (requested === null && patch.tier === "assess" && prevTier !== "assess") {
            for (const k of [...assessEngaged.keys()]) {
              if (store.settingsFor(k).source === "default") assessEngaged.delete(k);
            }
            for (const k of [...planningProduced]) {
              if (store.settingsFor(k).source === "default") planningProduced.delete(k);
            }
          }
          if (requested !== null && store.settingsFor("id:" + requested).tier === "off") {
            const offKey = "id:" + requested;
            assessEngaged.delete(offKey);
            planningProduced.delete(offKey);
            if (phaseRecords.get(offKey)?.phase === "planning") phaseRecords.delete(offKey);
            if (bridge.bridgeTier.has(offKey) || store.bridgeOwned.has(offKey)) {
              const offAgent = resolveAgent(ctx, offKey);
              if (offAgent === undefined) bridge.bridgeTier.delete(offKey);
              if (offAgent !== undefined) scheduleDeferredOff(ctx, offKey, offAgent);
            }
          }
          // #45：改全局默认（设置页，无 ?session=）切到关闭时，跟随全局的会话同样立刻退出本插件开的计划模式
          if (requested === null && store.getState().default.tier === "off") {
            for (const k of [...assessEngaged.keys()]) {
              if (store.settingsFor(k).tier === "off") assessEngaged.delete(k);
            }
            for (const k of [...planningProduced]) {
              if (store.settingsFor(k).tier === "off") planningProduced.delete(k);
            }
            for (const [k, rec] of [...phaseRecords.entries()]) {
              if (rec?.phase === "planning" && store.settingsFor(k).tier === "off") phaseRecords.delete(k);
            }
            for (const offKey of new Set([...bridge.bridgeTier.keys(), ...store.bridgeOwned.keys()])) {
              if (store.settingsFor(offKey).tier !== "off") continue;
              const offAgent = resolveAgent(ctx, offKey);
              if (offAgent === undefined) { bridge.bridgeTier.delete(offKey); continue; } // 没有活的会话：清理残留桥接态，下次回合开头由 releaseIfOff 收回
              scheduleDeferredOff(ctx, offKey, offAgent);
            }
          }
        });
      }
      // 按会话取阶段：客户端带 ?session=<id> 时只返回那一会话的阶段；
      // 不带时退回“最近活跃会话”，并附上全部活跃会话的快照。
      pruneStale(); // 内含 15 分钟 TTL 兜底
      const phaseOf = (id) => {
        const rec = phaseRecords.get("id:" + id);
        return rec === undefined ? "idle" : rec.phase;
      };
      const phases = [];
      for (const [key, rec] of phaseRecords) {
        if (typeof key === "string" && key.startsWith("id:") && phases.length < 20) phases.push({ id: key.slice(3), phase: rec.phase, callsAfterPlan: rec.callsAfterPlan ?? 0, resumedByWork: rec.resumedByWork === true });
      }
      const phase = requested === null ? currentPhase() : phaseOf(requested);
      const lastSession = getLastSession();
      // session 统一用裸 id（与 phases[].id 同构）；lastSession 内部带 "id:" 前缀，出口处剥掉
      const sessionIdOut = requested !== null ? requested : (lastSession === null ? null : String(lastSession).replace(/^id:/, ""));
      const curState = store.getState();
      const eff = store.settingsFor(requested === null ? null : "id:" + requested);
      sendJson(res, 200, { ok: true, tier: eff.tier, scope: eff.scope, max: eff.max, autoApprove: eff.autoApprove,
        autoFires: requested === null ? 0 : (autoFires.get("id:" + requested) ?? 0), // 本会话累计命中次数
        native: bridge.nativeOf(ctx, requested), // 原生计划模式是否开着（权威判据；胶囊隐藏/退出按钮用它）
        indicator: indicatorOf(ctx, requested), // 原生接管时 phase 可以为空，图标仍反映真实开关
        settings: { source: eff.source, overrides: Object.keys(curState.sessions).length, default: curState.default },
        updatedAt: curState.updatedAt, phase, session: sessionIdOut, phases,
        longTasks: longTaskCount(ctx, agents, requested),
        planning: phase === "planning",
        headless: headlessForced(),
        debug: { ...sectionStats, section: requested === null ? null : (sectionProbe.get("id:" + requested) ?? null),
          headless: headlessForced(), auto: { ...autoStats, assessEngaged: requested === null ? null : assessEngaged.has("id:" + requested) }, reviewGuard: { ...reviewGuardStats },
          plan: (() => {
            const ag = requested === null ? undefined : resolveAgent(ctx, "id:" + requested);
            if (ag === undefined || ag === null) return { available: false, active: null };
            return bridge.planProjection(ctx, ag.session, ag);
          })(), bridge: { ...bridge.bridgeStats, sessions: bridge.bridgeTier.size }, gate: { ...gateStats }, records: phaseRecords.size, planned: store.plannedSessions.size,
          planCheck: requested === null ? getLastPlanCheck() : (planChecks.get("id:" + requested) ?? null),
          ttl: { planning: planningTtlMs, active: activeTurnMaxMs } } });
    } catch (error) {
      console.error("[plan-mode-ui] state handler failed:", error);
      sendJson(res, 500, { ok: false, message: "internal error" });
    }
  };
}

// ── 进度监测端点 ────────────────────────────────────────────────
// GET  /api/plan-mode/progress?session=<id>  -> 健康度 + 计数（面板轮询）
// POST /api/plan-mode/progress {session?, action:"nudge"|"reset"}
export function createProgressHandler(deps) {
  const {
    store,
    bridge,
    agents,
    agentFor,
    todoTrack,
    turnTrack,
    syncNudge,
    nudgeCount,
    plannedAt,
    progressOf,
    getTodoSyncMode,
    getLagTurnsThreshold,
    plannedIconTtlMs,
  } = deps;
  const resolveAgent = typeof agentFor === "function" ? agentFor : (_ctx, k) => agents.get(k);

  return async function handleProgress(req, res, ctx, peer) {
    try {
      const auth = admitHostRequest(ctx, req, peer);
      if (!auth.ok) { sendJson(res, auth.status, { ok: false, message: auth.message }); return; }
      let url;
      try { url = new URL(String(req.url ?? "/"), "http://localhost"); } catch (error) {
        return sendJson(res, 400, { ok: false, message: "invalid request url" });
      }
      const method = String(req.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "POST") {
        return sendJson(res, 405, { ok: false, message: "method not allowed" });
      }
      // 跨站补充防护与 /state 一致（宿主身份验证之后）
      if (!sameOrigin(req, method)) { sendJson(res, 403, { ok: false, message: "cross-origin rejected" }); return; }
      const ids = url.searchParams.getAll("session");
      const qs = ids[0];
      if (ids.length > 1 || (qs !== undefined && !isSafeSessionId(qs))) {
        sendJson(res, 400, { ok: false, message: "invalid session id" });
        return;
      }
      const key = qs === undefined ? undefined : "id:" + qs;

      if (method === "POST") {
        // 与 /state 同一考勤：不带客户端标记的跨站请求一律拒绝；复用 readBody 与 415/413 守卫（第六轮审计 P0-12）
        if (req.headers["x-plan-mode-client"] !== "1") { sendJson(res, 403, { ok: false, message: "forbidden" }); return; }
        const ctype = String(req.headers["content-type"] ?? "");
        if (ctype.split(";")[0].trim().toLowerCase() !== "application/json") {
          sendJson(res, 415, { ok: false, message: "content-type must be application/json" });
          return;
        }
        const body = await readBody(req);
        if (!body.ok) {
          if (body.tooLarge) {
            sendJson(res, 413, { ok: false, message: "body too large (max 8192 bytes)" }, { connection: "close" });
            try { req.resume?.(); } catch (error) {}
          } else {
            sendJson(res, 400, { ok: false, message: "request body aborted" }, { connection: "close" });
          }
          return;
        }
        let payload = {};
        try { payload = JSON.parse(body.text.length > 0 ? body.text : "{}"); } catch (error) { sendJson(res, 400, { ok: false, message: "invalid JSON" }); return; }
        if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
          sendJson(res, 400, { ok: false, message: "invalid payload" });
          return;
        }
        let target = key;
        if (payload.session !== undefined && payload.session !== null) {
          if (!isSafeSessionId(payload.session) || (qs !== undefined && qs !== payload.session)) {
            sendJson(res, 400, { ok: false, message: "invalid session id" });
            return;
          }
          target = "id:" + payload.session;
        }
        if (target === undefined) { sendJson(res, 400, { ok: false, message: "session required" }); return; }
        if (payload.action === "nudge") {
          const pr = progressOf(ctx, target);
          capSet(syncNudge, target, pr); // 手动 nudge 同样在送达时才扣额度
          sendJson(res, 200, { ok: true, action: "nudge", queued: true, progress: pr });
          return;
        }
        if (payload.action === "reset") {
          todoTrack.delete(target); turnTrack.delete(target); syncNudge.delete(target); nudgeCount.delete(target);
          sendJson(res, 200, { ok: true, action: "reset" });
          return;
        }
        sendJson(res, 400, { ok: false, message: "unknown action" });
        return;
      }

      const todoSyncMode = getTodoSyncMode();
      const lagTurnsThreshold = getLagTurnsThreshold();
      if (key === undefined) { sendJson(res, 200, { ok: true, session: null, available: false, reason: "no-session", mode: todoSyncMode, lagThreshold: lagTurnsThreshold }); return; }
      const pr = progressOf(ctx, key);
      const agent = resolveAgent(ctx, key);
      const native = bridge.nativeState(ctx, agent?.session, key).active;
      const approvedAt = plannedAt.get(key);
      sendJson(res, 200, { ok: true, session: key.slice(3), mode: todoSyncMode, lagThreshold: lagTurnsThreshold,
        ...pr, plan: { native, planned: store.plannedSessions.has(key),
          approved: !native && approvedAt !== undefined && Date.now() - approvedAt <= plannedIconTtlMs },
        debug: { tracked: todoTrack.size, turns: turnTrack.size, nudges: syncNudge.size, counters: nudgeCount.size } });
    } catch (error) {
      console.error("[plan-mode-ui] progress handler failed:", error);
      sendJson(res, 500, { ok: false, message: "internal error" });
    }
  };
}
