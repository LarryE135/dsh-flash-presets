// Host half of dsh-plan-mode-ui: plan-tier state, system-prompt section, and HTTP API (/api/plan-mode/*).

import { createUserMessage } from "@deepseek-ai/dsh-llm";

import { deriveProgress, syncLine } from "./progress.js";
import { createEvidence, resultId } from "./acceptance.js?api=3";
import { createInsightsHandler } from "./insights-route.js?api=7";
import { scheduleCompositionCheck } from "./composition-check.js?api=2";
import { headlessForced, headlessPromptOnly } from "./fs-lock.js?api=2";
import { reviewTimeoutReason, planReviewOf, isInquiryRequest, confirmsDirection, createQuestionTracker } from "./review-guard.js?api=3";
import { WRITE_TOOL_RE, capSet, createSessionInspector } from "./plan-paths.js?api=4";
import { resolvePlanProtocolOrder, attachPromptCacheStabilizer, isPromptCacheEnabled, clearPromptCachePolicy } from "./prompt-cache.js?api=3";
import { REPLAN_RE, ASSESS_RE, STEER_PREFIX_RE, isLongReplanPrompt, yieldsToUser, planNotice, TODO_SYNC, COPY, PHASE_PLAN_MISSING, PHASE_PLAN_FIRST, PHASE2, buildPlanPromptText } from "./plan-copy.js?api=3";
import { isSafeSessionId, sessionKey, sidOfKey, createPlanStore } from "./plan-store.js?api=3";
import { readService } from "./host-auth.js?api=3";
import { defer, createNativeBridge } from "./plan-bridge.js?api=7";
import { createStateHandler, createProgressHandler } from "./plan-routes.js?api=9";
import { createMonitorHandler } from "./monitor-route.js?api=4";

const { sessionHeader, isSubagent, resolveCwd, workspaceOf, createPlanProbe, isPlanArtifactWrite } = createSessionInspector();

const API = "/api/plan-mode";
const STATE_MAP_CAP = 500;
const PLAN_PROBE_MS = 1000;                    // 计划落地后仍在调工具的探测节流
const ALREADY_EXECUTING_CALLS = 2;             // 计划交付后还调了这么多次工具 → 已在执行，收尾不再催
const PLANNING_TTL_MS = 15 * 60 * 1000;
const PLANNED_ICON_TTL_MS = 30 * 60 * 1000;
const ACTIVE_TURN_MAX_MS = 6 * 60 * 60 * 1000; // 回合进行中的兜底时限（崩溃未发 turn/end 时自动失效）

function capAdd(set, k, max = STATE_MAP_CAP) {
  if (set.has(k)) set.delete(k);
  else if (set.size >= max) set.delete(set.values().next().value);
  set.add(k);
}

// ── 持久化与运行时状态（均在此实例化，确保按 query 重载模块时完全隔离）──
const store = createPlanStore();
const phaseRecords = new Map();       // sessionKey → { phase, steeredTurn, planningAt, ... }
function deletePhase(key) {
  phaseRecords.get(key)?.planProbe?.dispose();
  phaseRecords.delete(key);
}

function setPhase(key, rec) {
  deletePhase(key);
  if (phaseRecords.size >= STATE_MAP_CAP) deletePhase(phaseRecords.keys().next().value);
  phaseRecords.set(key, rec);
}
const planningProduced = new Set();   // 助手发过言仅用于研判交互判定，不作为计划获批证据
// 下个 pre-step 可能在很久以后。批准由原生模式事件消费，取消、重新进入或会话释放时清除。
const pendingApproval = new Set();
const inFlightReviews = new Map();    // sessionKey → { exec, token, callId, at, signal, detach }（同一步 exit_plan_mode 互斥）
const plannedAt = new Map();          // sessionKey → 计划批准时间戳（受 PLANNED_ICON_TTL_MS 约束）
const approvedSessions = new Set();   // 本轮原生审批事实，含手动 /plan，独立于图标和 scope=first 的记忆
const assessEngaged = new Map();      // sessionKey → 本轮研判周期内已发生真实用户交互
const questions = createQuestionTracker({
  max: STATE_MAP_CAP,
  answered: key => capSet(assessEngaged, key, Date.now()),
});
const autoFires = new Map();          // sessionKey → 自动批准累计命中次数
const agents = new Map();             // sessionKey → Agent（用于中途纠正与桥接）
const userPrompts = new Map();        // sessionKey → { at, chars, head, used }
const activeTurns = new Map();        // sessionKey → { at, cwd, shared }
const turnOpening = new Map();        // sessionKey → 本回合尚未见到用户输入/助手输出
const decidedTurn = new Map();        // sessionKey → 已决策过的回合号（异步桥接幂等）
const pendingTools = new Map();       // sessionKey → 飞行中的工具调用数
const pendingTurn = new Map();        // sessionKey → 这批飞行调用所属回合
const pendingSince = new Map();       // sessionKey → 最早一次飞行的时间（TTL 兜底）
const pendingPtc = new Map();         // sessionKey → Set<subCallId>（PTC 事件不带 turn，按 id 配对）
const sectionProbe = new Map();       // sessionKey → 最近一次装配探针
const planChecks = new Map();         // sessionKey → 该会话最近一次拦门结果
const todoTrack = new Map();          // sessionKey → { todos, lastWriteTurn, at }
const turnTrack = new Map();          // sessionKey → 当前回合号
const syncNudge = new Map();          // sessionKey → 进度快照（单一来源）
const nudgeCount = new Map();         // sessionKey → 已提醒次数（todo/write 成功清零）

const sectionStats = { evals: 0, hits: 0 };
const gateStats = { turnStart: 0, noKey: 0, subagent: 0, builtin: 0, notUser: 0, scope: 0, seen: 0, off: 0, bridgeOk: 0, noAgent: 0, lastTurn: null, lastType: null };
const autoStats = { approved: 0, skipped: 0, gatedAssess: 0, failed: 0 };
const reviewGuardStats = { blocked: 0, deduped: 0, unavailable: false, disabled: false };

let lastSession = null;               // UI 轮询看“最近活跃会话”的阶段
let lastPlanCheck = { at: null, cwd: null, result: null };
let todoSyncMode = "remind";          // off | remind | strict
let lagTurnsThreshold = 2;
let lastPruneAt = 0;
let applyGeneration = 0;
let activeGeneration = 0;

function isPluginAlive(gen = activeGeneration) {
  return gen > 0 && gen === activeGeneration;
}

function captureAlive() {
  const gen = activeGeneration;
  return () => isPluginAlive(gen);
}

function isSubagentSession(session) {
  return isSubagent(session);
}

function agentFor(ctx, key) {
  if (!isPluginAlive()) return undefined;
  if (key === undefined || key === null) return undefined;
  const sid = sidOfKey(key);
  if (sid !== null) {
    let registry;
    try { registry = readService(ctx, "agents"); } catch { registry = undefined; }
    if (typeof registry?.get === "function") {
      try {
        const live = registry.get(sid);
        if (!live || !live.session || isSubagentSession(live.session)) return undefined;
        if (sessionKey(live.session) !== key) return undefined;
        return live;
      } catch {
        return undefined;
      }
    }
  }
  const local = agents.get(key);
  return local && !isSubagentSession(local.session) ? local : undefined;
}

const bridge = createNativeBridge({
  store,
  agents,
  agentFor,
  phaseRecords,
  deletePhase,
  clearAssessCycle,
  assessEngaged,
  planningProduced,
  gateStats,
  getLastSession: () => lastSession,
  capAdd,
  stateMapCap: STATE_MAP_CAP,
  isAlive: () => isPluginAlive(),
  captureAlive,
});

// 面板写入只改变设置。记住这批切换的起点，不排队每个中间值。
// 显式选择与每轮自动判定不同：即使是 auto 下的简短跟进也要响应。
const tierOrigins = new Map(); // sessionKey → { from } 或 { manualOff: true }
const pendingPlanCmds = new Map(); // sessionKey → { commandId, kind: "on" | "off", selection }
function selectTier(key, previous) {
  const from = tierOrigins.get(key)?.from ?? previous;
  if (store.settingsFor(key).tier === from && !bridge.cancelIntent.has(key)) tierOrigins.delete(key);
  else capSet(tierOrigins, key, { from }, STATE_MAP_CAP);
}

// 保留一次退出意图，避免首轮或 scope=always 在同一边界又自动进入。后续仍按保存的设置规划。
function supersedeTier(key) {
  if (tierOrigins.has(key)) tierOrigins.set(key, { manualOff: true });
}

// turn/start 和 step/end 早于 ToolStep.capture 与 systemPrompt.assemble。
// 此时原生 set 只选择 pending，是否提交和叙述由宿主的 accepted pre-step 决定。
// 仅命令可用时不能在 session.append 内重入，等 inbox/claimed 或 pre-step。
function applyTier(ctx, key, inEvent) {
  const selection = tierOrigins.get(key);
  if (!selection) return false;
  if (selection.manualOff) {
    tierOrigins.delete(key);
    return true;
  }
  const agent = agentFor(ctx, key);
  if (!agent) return false;
  const { tier, scope } = store.settingsFor(key);
  const owned = bridge.bridgeTier.has(key) || store.bridgeOwned.has(key);
  const disabled = tier === "off" || headlessForced() || headlessPromptOnly();
  const hasSetter = typeof bridge.planModeHandle(ctx, agent)?.set === "function";
  if (inEvent && !hasSetter && bridge.commandHandle(ctx, agent)) return true;
  tierOrigins.delete(key);
  const nativeActive = bridge.nativeState(ctx, agent.session, key).active;
  if (disabled) {
    // 非本插件归属的手动 /plan 不受面板「关闭」影响，保留其研判交互状态
    if (owned || !nativeActive) {
      clearAssessCycle(key);
      if (phaseRecords.get(key)?.phase === "planning") deletePhase(key);
    }
    if (owned && !pendingApproval.has(key)) {
      capAdd(bridge.cancelIntent, key);
      bridge.nativeLeave(ctx, agent, key, !inEvent);
    }
    return true;
  }
  if (tier === "assess" && (owned || !nativeActive || bridge.cancelIntent.has(key))) clearAssessCycle(key);
  if (bridge.bridgeTier.has(key)) capSet(bridge.bridgeTier, key, tier, STATE_MAP_CAP);
  if (pendingApproval.has(key)) return true;
  if (nativeActive && !bridge.cancelIntent.has(key)) return true;
  if (scope === "first" && store.plannedSessions.has(key) && !owned) return true;
  const entered = bridge.nativeEnter(ctx, agent, key, tier, !inEvent);
  if (entered === true && tier === "light") {
    gateStats.bridgeOk += 1;
    if (scope === "first") store.rememberPlanned(key);
    return true;
  }
  // 显式选择已生效，即使 setter 抛错也要保留本轮阶段，不能再交给短输入规则过滤。
  const bridged = entered !== false;
  const live = phaseRecords.get(key);
  if (live?.phase === "planning") live.bridged = bridged;
  else recordPlanning(agent.session, key, turnTrack.get(key), bridged);
  return true;
}

// ── 集中式生命周期清理（避免各分支漏清状态表）────────────────────
function clearFlight(key) {
  pendingTools.delete(key);
  pendingTurn.delete(key);
  pendingPtc.delete(key);
  pendingSince.delete(key);
}

function clearAssessCycle(key) {
  questions.clear(key);
  releaseInFlightReview(key);
  assessEngaged.delete(key);
  planningProduced.delete(key);
}

function clearTurnState(key) {
  deletePhase(key);
  activeTurns.delete(key);
  turnOpening.delete(key);
  releaseInFlightReview(key);
  clearFlight(key);
}

function clearSessionState(key, sess, ctx, evidence) {
  if (sess) evidence.forget(sess);
  if (sess) clearPromptCachePolicy(ctx, sess, { includeStatus: true });
  agents.delete(key);
  tierOrigins.delete(key);
  pendingPlanCmds.delete(key);
  bridge.clearSession(key);
  plannedAt.delete(key);
  approvedSessions.delete(key);
  pendingApproval.delete(key);
  releaseInFlightReview(key);
  clearAssessCycle(key);
  clearTurnState(key);
  userPrompts.delete(key);
  decidedTurn.delete(key);
}

function isPlanExitPending(ctx, key, ns = undefined) {
  if (key === undefined) return false;
  const pending = ctx !== undefined ? bridge.nativePending(ctx, key) : undefined;
  if (pending === true) return false;
  if (pendingApproval.has(key)) return true;
  if (pending === false) {
    const active = ns !== undefined ? ns.active : (ctx !== undefined && bridge.nativeState(ctx, agentFor(ctx, key)?.session, key).active);
    if (active) return true;
  }
  return false;
}

function detachInFlightEntry(entry) {
  if (entry && typeof entry.detach === "function") {
    try { entry.detach(); } catch {}
    entry.detach = null;
  }
}

function matchesInFlightEntry(entry, exec) {
  if (!entry) return false;
  if (!exec) return true;
  if (entry.exec === exec) return true;
  if (entry.fromRequest) {
    if (entry.exec.agent?.session !== exec.agent?.session) return false;
    return entry.callId === undefined || entry.callId === exec.callId;
  }
  if (entry.token !== undefined || exec.token !== undefined) return entry.token === exec.token;
  if (entry.callId !== undefined || exec.callId !== undefined) return entry.callId === exec.callId;
  return true;
}

function releaseInFlightReview(key, exec = undefined) {
  if (key === undefined) return;
  const entry = inFlightReviews.get(key);
  if (!entry) return;
  if (exec !== undefined && !matchesInFlightEntry(entry, exec)) return;
  detachInFlightEntry(entry);
  inFlightReviews.delete(key);
}

function clearAllInFlightReviews() {
  for (const entry of inFlightReviews.values()) detachInFlightEntry(entry);
  inFlightReviews.clear();
}

function activeInFlightReview(key) {
  if (key === undefined) return undefined;
  const entry = inFlightReviews.get(key);
  if (!entry) return undefined;
  if (entry.signal?.aborted === true || Date.now() - entry.at > ACTIVE_TURN_MAX_MS) {
    detachInFlightEntry(entry);
    inFlightReviews.delete(key);
    return undefined;
  }
  return entry;
}

function claimInFlightReview(key, exec, fromRequest = false) {
  const signal = exec?.signal;
  const entry = {
    exec,
    fromRequest,
    token: exec?.token,
    callId: exec?.callId,
    at: Date.now(),
    signal,
    detach: null,
  };
  if (signal && typeof signal.addEventListener === "function") {
    const onAbort = () => {
      if (inFlightReviews.get(key) === entry) {
        entry.detach = null;
        inFlightReviews.delete(key);
      }
    };
    try {
      signal.addEventListener("abort", onAbort, { once: true });
      entry.detach = () => {
        try { signal.removeEventListener?.("abort", onAbort); } catch {}
      };
    } catch {}
  }
  if (!inFlightReviews.has(key) && inFlightReviews.size >= STATE_MAP_CAP) {
    const oldestKey = inFlightReviews.keys().next().value;
    detachInFlightEntry(inFlightReviews.get(oldestKey));
    inFlightReviews.delete(oldestKey);
  }
  if (inFlightReviews.has(key)) detachInFlightEntry(inFlightReviews.get(key));
  inFlightReviews.set(key, entry);
  return entry;
}

function guardExitPlanMode(ctx, exec) {
  const sess = exec?.agent?.session;
  if (sess === undefined || sess === null || isSubagent(sess)) return undefined;
  const key = sessionKey(sess);
  if (key === undefined) return undefined;
  if (exec.signal?.aborted === true) return undefined;
  // 宿主权威状态已确认不在原生计划模式时，交由宿主返回 PLAN_NOT_ACTIVE，不加锁也不误报重复。
  const ns = bridge.nativeState(ctx, sess, key);
  if (ns.available && !ns.active) return undefined;
  const pending = bridge.nativePending(ctx, key);
  if (pending !== true && pendingApproval.has(key)) {
    reviewGuardStats.deduped += 1;
    return "Plan review was already approved in this step and plan mode is exiting on the next step. Do not call exit_plan_mode again; finish this step and carry out the approved plan in the next step.";
  }
  if (ns.active && pending === false) {
    reviewGuardStats.deduped += 1;
    return "Plan mode is already scheduled to exit on the next step. Do not call exit_plan_mode again; finish this step and continue in the next step.";
  }
  if (activeInFlightReview(key) !== undefined) {
    reviewGuardStats.deduped += 1;
    return "A plan review (exit_plan_mode) is already in progress for this session. Do not call exit_plan_mode concurrently or twice in one step; await the existing review result.";
  }
  claimInFlightReview(key, exec);
  return undefined;
}

function isFlashPresetAgent(ctx, agent, cfg) {
  if (!agent) return false;
  const byId = cfg && typeof cfg.presetCompactionById === "object" && cfg.presetCompactionById !== null
    ? cfg.presetCompactionById
    : null;
  let preset = null;
  try {
    const ap = readService(ctx, "agentPresets");
    if (typeof ap?.composedPreset === "function" && agent.ctx) {
      preset = ap.composedPreset(agent.ctx) ?? null;
    }
    if (!preset && typeof ap?.presetForSession === "function" && agent.session) {
      preset = ap.presetForSession(agent.session) ?? null;
    }
  } catch {}
  if (!preset) preset = agent.session?.header?.agentPreset ?? null;
  if (typeof preset !== "string" || preset.length === 0) return false;
  if (byId && Object.hasOwn(byId, preset)) return true;
  return /^flash-lean-ptc-/.test(preset);
}

function hasNodePtcRunCode(ctx, agent, context) {
  if (!agent) return false;
  let ap;
  try { ap = readService(ctx, "agentPresets"); } catch { ap = undefined; }
  try {
    const ptc = ap?.serviceFor?.(agent, "ptcRuntime")
      ?? (typeof agent.ctx?.get === "function" ? agent.ctx.get("ptcRuntime") : undefined)
      ?? readService(ctx, "ptcRuntime");
    if (ptc && typeof ptc.programFormat === "string" && !/^(?:function-body|repl|scoped-repl|script)$/.test(ptc.programFormat)) {
      return false;
    }
  } catch {}
  try {
    const decls = context?.toolStep?.declarations;
    if (Array.isArray(decls) && decls.some((t) => t?.name === "run_code")) return true;
  } catch {}
  try {
    const tools = ap?.serviceFor?.(agent, "tools")
      ?? (typeof agent.ctx?.get === "function" ? agent.ctx.get("tools") : undefined)
      ?? agent.ctx?.tools
      ?? readService(ctx, "tools");
    if (tools) {
      if (typeof tools.get === "function" && tools.get("run_code", agent)) return true;
      if (typeof tools.getAll === "function") {
        const list = tools.getAll(agent);
        if (Array.isArray(list) && list.some((t) => t?.name === "run_code")) return true;
      }
    }
  } catch {}
  return false;
}

function recordFor(session) {
  const key = sessionKey(session);
  return key === undefined ? undefined : phaseRecords.get(key);
}

function touchSession(session) {
  if (isSubagent(session)) return; // 子代理不抢 UI 的“当前会话”
  const key = sessionKey(session);
  if (key !== undefined) lastSession = key;
}

// 同回合才减飞行计数，防迟到 tool/result 误清导致 pruneStale 提前删记录
function noteToolFlight(key, delta, turn) {
  if (key === undefined) return;
  if (delta > 0) {
    capSet(pendingTools, key, (pendingTools.get(key) ?? 0) + 1, STATE_MAP_CAP);
    if (turn !== undefined) capSet(pendingTurn, key, turn, STATE_MAP_CAP);
    if (!pendingSince.has(key)) capSet(pendingSince, key, Date.now(), STATE_MAP_CAP);
    return;
  }
  const at = pendingTurn.get(key);
  if (turn !== undefined && at !== undefined && at !== turn) return;
  const n = (pendingTools.get(key) ?? 0) - 1;
  if (n > 0) pendingTools.set(key, n);
  else {
    pendingTools.delete(key);
    pendingTurn.delete(key);
    if (!pendingPtc.has(key)) pendingSince.delete(key);
  }
}

// PTC 的 start/end 事件不带 turn，按 subCallId 集合配对，免疫乱序与跨回合迟到
function notePtcStart(key, subCallId) {
  if (key === undefined || typeof subCallId !== "string" || subCallId.length === 0) return;
  const set = pendingPtc.get(key) ?? new Set();
  set.add(subCallId);
  capSet(pendingPtc, key, set, STATE_MAP_CAP);
  if (!pendingSince.has(key)) capSet(pendingSince, key, Date.now(), STATE_MAP_CAP);
}

function notePtcEnd(key, subCallId) {
  if (key === undefined) return;
  const set = pendingPtc.get(key);
  if (set === undefined) return;
  if (typeof subCallId === "string" && subCallId.length > 0) set.delete(subCallId);
  else if (set.size > 0) set.delete(set.values().next().value);
  if (set.size === 0) { pendingPtc.delete(key); if ((pendingTools.get(key) ?? 0) === 0) pendingSince.delete(key); }
}

function pruneStaleThrottled() {
  const now = Date.now();
  if (now - lastPruneAt < 60000) return;
  lastPruneAt = now;
  pruneStale();
}

function pruneStale() {
  const now = Date.now();
  // 仅清理「已计划」图标，轮询不能使尚待宿主提交的批准失效。
  for (const [k, at] of plannedAt) { if (now - at > PLANNED_ICON_TTL_MS) plannedAt.delete(k); }
  for (const [k, entry] of inFlightReviews) {
    if (entry.signal?.aborted === true || now - entry.at > ACTIVE_TURN_MAX_MS) {
      detachInFlightEntry(entry);
      inFlightReviews.delete(k);
    }
  }
  for (const [key, rec] of phaseRecords) {
    if (now - rec.planningAt <= PLANNING_TTL_MS) continue;
    // 活跃回合或仍有飞行工具调用时不清理；超 2×TTL 按 0 兜底防永久泄漏
    const inflight = (pendingTools.get(key) ?? 0) > 0 || (pendingPtc.get(key)?.size ?? 0) > 0;
    const since = pendingSince.get(key);
    if (inflight && now - (since ?? rec.planningAt) <= PLANNING_TTL_MS * 2) continue;
    if (inflight) clearFlight(key);
    deletePhase(key);
  }
  for (const [key, { at }] of activeTurns) {
    if (now - at > ACTIVE_TURN_MAX_MS) activeTurns.delete(key);
  }
}

// 仅供回归测试导出（保持历史接口完全兼容）
export { sessionHeader as __sessionHeaderForTest };
export { reviewTimeoutReason as __reviewTimeoutReasonForTest, reviewGuardStats as __reviewGuardStatsForTest };
export { pendingTools as __pendingToolsForTest, pendingPtc as __pendingPtcForTest, phaseRecords as __phaseRecordsForTest, inFlightReviews as __inFlightReviewsForTest, pruneStale as __pruneStaleForTest };

// ── todo 同步监测 ──────────────────────────────────────────────
function todoModeOf(value) {
  return value === "off" || value === "remind" || value === "strict" ? value : "remind";
}

function todosProjection(ctx, session) {
  try {
    let proj = null;
    try { if (typeof ctx.get === "function") proj = ctx.get("sessionProjections") ?? null; } catch (error) { proj = null; }
    if (proj === null || proj === undefined) proj = ctx.sessionProjections;
    if (proj !== null && proj !== undefined) {
      const read = typeof proj.getProjections === "function"
        ? () => proj.getProjections(session, ["todos"])
        : (typeof proj.snapshot === "function" ? () => proj.snapshot(session, ["todos"]) : null);
      if (read !== null) {
        const snap = read();
        const st = snap && snap.values && Object.prototype.hasOwnProperty.call(snap.values, "todos") ? snap.values.todos : null;
        if (Array.isArray(st)) return { available: true, todos: st, service: true };
        return { available: true, todos: [], service: true };
      }
      if (typeof proj.stateOf === "function") {
        const st = proj.stateOf(session, "todos");
        if (Array.isArray(st)) return { available: true, todos: st, service: true };
        return { available: true, todos: [], service: true };
      }
    }
  } catch (error) { /* 没有该投影 */ }
  return { available: false, todos: null, service: false };
}

function progressOf(ctx, key) {
  const agent = agentFor(ctx, key);
  const session = agent === undefined ? undefined : agent.session;
  const proj = session === undefined ? { available: false, todos: null } : todosProjection(ctx, session);
  let track = key === undefined ? undefined : todoTrack.get(key);
  const todos = proj.available ? proj.todos : (track?.todos ?? []);
  const turn = (key === undefined ? undefined : turnTrack.get(key)) ?? (track?.lastWriteTurn ?? 0);
  if (track === undefined && key !== undefined && proj.available && Array.isArray(proj.todos) && proj.todos.length > 0 && turnTrack.has(key)) {
    track = { todos: proj.todos, lastWriteTurn: turn, at: null };
    capSet(todoTrack, key, track);
  }
  const lastWrite = track === undefined ? turn : (track.lastWriteTurn ?? 0);
  const progress = deriveProgress({ todos, turn, lastWriteTurn: lastWrite, threshold: lagTurnsThreshold });
  return {
    ...progress,
    available: proj.available || track !== undefined,
    degraded: proj.service !== true,
    lastWriteTurn: lastWrite,
    lastUpdatedAt: track?.at ?? null,
    source: proj.available ? "projection" : (track === undefined ? "none" : "events"),
  };
}

// ── 规划决策、指示器与未桥接兜底工具监测 ────────────────────────
function decidePlanning(ctx, session, key, evTurn, prompt, immediate = false) {
  if (isSubagent(session)) { gateStats.subagent += 1; return; }
  // 同一回合内 turn/start、agent/pre-step 与 user/message 幂等保护
  if (evTurn !== undefined && decidedTurn.get(key) === evTurn) { gateStats.seen += 1; return; }
  if (evTurn !== undefined) {
    if (decidedTurn.size > 500) decidedTurn.delete(decidedTurn.keys().next().value);
    decidedTurn.set(key, evTurn);
  }
  const live = phaseRecords.get(key);
  if (live !== undefined && live.turn === evTurn) { gateStats.seen += 1; return; }
  const st = store.settingsFor(key);
  if (headlessForced() || headlessPromptOnly()) {
    gateStats.off += 1;
    if (bridge.bridgeTier.has(key) || store.bridgeOwned.has(key)) {
      const agent = agentFor(ctx, key);
      if (agent !== undefined) capAdd(bridge.cancelIntent, key);
      bridge.nativeLeave(ctx, agent, key);
    }
    return;
  }
  if (st.scope === "first" && evTurn !== undefined && evTurn !== 1) { gateStats.scope += 1; return; }
  if (st.scope === "auto" && evTurn !== undefined && evTurn !== 1) {
    const wantsReplan = prompt !== undefined && (
      isLongReplanPrompt(prompt)
      || REPLAN_RE.test(prompt.head)
      || (st.tier === "assess" && ASSESS_RE.test(prompt.head))
    );
    if (!wantsReplan) { gateStats.scope += 1; return; }
  }
  const alreadyPlanned = st.scope === "first" && store.plannedSessions.has(key);
  if (st.tier === "off") {
    gateStats.off += 1;
    bridge.releaseIfOff(ctx, key);
    return;
  }
  if (alreadyPlanned) return;
  if (bridge.reconcileNative(ctx, session, key)) {
    gateStats.builtin += 1;
    if (st.tier === "light" && st.scope === "first") store.rememberPlanned(key);
    return;
  }
  const bridgeAgent = agentFor(ctx, key);
  const wantBridge = !isSubagent(session) && bridgeAgent !== undefined
    && (st.tier === "light" || st.tier === "assess");
  const entered = wantBridge ? bridge.nativeEnter(ctx, bridgeAgent, key, st.tier, immediate) : false;
  if (bridgeAgent === undefined) gateStats.noAgent += 1;
  if (entered === true && st.tier === "light") {
    gateStats.bridgeOk += 1;
    if (st.scope === "first") store.rememberPlanned(key);
    return;
  }
  if (!entered && !bridge.nativeOpen.has(key)) clearAssessCycle(key);
  tierOrigins.delete(key);
  recordPlanning(session, key, evTurn, entered !== false, prompt);
}

// 消息认领先于 ToolStep.capture 和 systemPrompt.assemble。旧宿主不发认领事件时仍在 pre-step 兜底。
function decideOpening(ctx, agent, turn, messages) {
  const session = agent?.session;
  const key = sessionKey(session);
  if (!turnOpening.get(key) || isSubagent(session) || !Array.isArray(messages)) return;
  if (turn !== undefined && turnTrack.has(key) && turnTrack.get(key) !== turn) return;
  const text = messages.filter(m => m?.source?.kind === "user" && Array.isArray(m.content))
    .map(m => m.content.filter(p => p?.type === "text").map(p => String(p.text ?? "")).join(""))
    .filter(s => s.trim() && !STEER_PREFIX_RE.test(s)).join("\n");
  if (!text) return;
  const prompt = { at: Date.now(), chars: text.length, head: text.slice(0, 400), used: true };
  capSet(userPrompts, key, prompt, 200);
  turnOpening.set(key, false);
  decidePlanning(ctx, session, key, turn ?? turnTrack.get(key), prompt, true);
}

function beginTurn(session, key) {
  const cwd = workspaceOf(session);
  const entry = { at: Date.now(), cwd, shared: false };
  // 同目录的另一回合即使先结束，也不能把其写入的文件认作本轮产物。
  if (cwd) for (const [other, running] of activeTurns) {
    if (other !== key && running.cwd === cwd && turnRunning(other)) {
      running.shared = entry.shared = true;
    }
  }
  capSet(activeTurns, key, entry, STATE_MAP_CAP);
  return entry;
}

function recordPlanning(session, key, turn, bridged, prompt) {
  const startedAt = Date.now();
  const running = activeTurns.get(key) ?? beginTurn(session, key);
  setPhase(key, {
    phase: "planning", steeredTurn: null, planningAt: startedAt, startedAt, turn,
    planProbe: createPlanProbe(session, running, startedAt),
    promptChars: prompt === undefined ? null : prompt.chars,
    bridged,
  });
}

function canAutoApprovePlan(key, st, ctx = undefined) {
  // 切档尚未生效时不能用旧交互记录为新档位自动批准。
  if (headlessForced() || headlessPromptOnly() || tierOrigins.has(key) || questions.pending(key)) return false;
  if (st === undefined || st === null || st.autoApprove !== true || st.tier === "off") return false;
  if (st.tier === "assess" && (key === undefined || !assessEngaged.has(key))) return false;
  if (key !== undefined && isPlanExitPending(ctx, key)) return false;
  return true;
}

function turnRunning(key) {
  const at = activeTurns.get(key)?.at;
  return at !== undefined && Date.now() - at <= ACTIVE_TURN_MAX_MS;
}

function currentPhase() {
  pruneStale();
  const rec = lastSession === null ? undefined : phaseRecords.get(lastSession);
  return rec === undefined ? "idle" : rec.phase;
}

// 四态指示器权威：off | armed | planning | executing | planned
function indicatorOf(ctx, id) {
  const key = id === null ? lastSession : "id:" + id;
  if (key === null || key === undefined || key === "") return "off";
  const selection = tierOrigins.get(key);
  if (selection) {
    if (selection.manualOff) return "off";
    const st = store.settingsFor(key);
    const owned = bridge.bridgeTier.has(key) || store.bridgeOwned.has(key);
    const nativeActive = bridge.nativeOf(ctx, id);
    if (st.tier === "off") {
      if (!owned && nativeActive) return turnRunning(key) ? "planning" : "armed";
      return "off";
    }
    if (nativeActive && !bridge.cancelIntent.has(key)) return turnRunning(key) ? "planning" : "armed";
    if (st.scope === "first" && store.plannedSessions.has(key) && !owned) return "off";
    return "armed";
  }
  const rec = phaseRecords.get(key);
  if (rec !== undefined && rec.phase === "executing") return "executing";
  if (rec !== undefined && rec.phase === "planning") return "planning";
  const approved = plannedAt.get(key);
  if (approved !== undefined && Date.now() - approved <= PLANNED_ICON_TTL_MS) return "planned";
  const pending = bridge.nativePending(ctx, key);
  if (typeof pending === "boolean") return pending ? (turnRunning(key) ? "planning" : "armed") : "off";
  if (bridge.nativeOf(ctx, id)) return turnRunning(key) ? "planning" : "armed";
  return "off";
}

function probePlanSeen(live) {
  const now = Date.now();
  // 三态：true=已落地 / false=未落地 / undefined=节流跳过
  if (live.planProbeAt !== undefined && now - live.planProbeAt < PLAN_PROBE_MS) return live.planSeen || undefined;
  live.planProbeAt = now;
  if (live.planProbe.seen() === true) {
    live.planSeen = true;
    if (live.planSeenAt === undefined) live.planSeenAt = now;
    return true;
  }
  live.planSeen = false;
  return false;
}

function finishPlanWrite(live, id, success, fact) {
  const shellVerified = fact?.name === "fl_bash" && fact.status === "verified";
  if (live?.planProbe?.finish(id, success, shellVerified)) {
    // 落盘结果改变了本轮快照。下一次工具开始时立即探测，不能继续使用一秒内的旧阴性结果。
    live.planProbeAt = undefined;
  }
}

function rollbackPlanOnlyPtc(live, resultCallId) {
  const snap = live === undefined ? undefined : live.ptcOuterSnap;
  if (snap === undefined) return;
  if (resultCallId !== undefined && snap.callId !== undefined && snap.callId !== resultCallId) return;
  if (snap.hadPlanWrite === true && snap.hadOtherCall === false) {
    live.lastToolStartAt = snap.lastToolStartAt;
    live.callsAfterPlan = snap.callsAfterPlan;
  }
  live.ptcOuterSnap = undefined;
}

function runningAfterPlan(live) {
  if (live === undefined || live.planSeen !== true) return false;
  rollbackPlanOnlyPtc(live);
  if ((live.callsAfterPlan ?? 0) >= ALREADY_EXECUTING_CALLS) return true;
  return live.lastToolStartAt !== undefined && live.planSeenAt !== undefined && live.lastToolStartAt > live.planSeenAt;
}

function shouldYieldPlan(key, rec) {
  if (questions.pending(key) || rec.yieldToUser === true) return true;
  const track = todoTrack.get(key);
  return rec.turn !== undefined && track?.lastWriteTurn === rec.turn && track.todos.length > 0
    && track.todos.every((item) => item?.status === "completed");
}

function onToolStart(ctx, live, session, key, turn, name, countFlight = true, args = undefined, callId = undefined) {
  if (live === undefined || isSubagent(session)) return;
  if (countFlight) noteToolFlight(key, 1, turn);
  if (live.phase !== "planning") {
    live.lastToolStartAt = Date.now();
    return;
  }
  if (key !== undefined && store.settingsFor(key).tier === "off") return;
  const toolName = String(name !== undefined && name !== null ? name : "");
  // 记录外层 run_code 快照：若其子调用全为计划产物写入，结束时按 callId 精确回滚执行计数避免吞掉 PHASE 2
  if (countFlight && /^run_code$/i.test(toolName)) {
    rollbackPlanOnlyPtc(live);
    live.ptcOuterSnap = {
      callId,
      lastToolStartAt: live.lastToolStartAt,
      callsAfterPlan: live.callsAfterPlan ?? 0,
      hadPlanWrite: false,
      hadOtherCall: false,
    };
  }
  if (isPlanArtifactWrite(name, args, session)) {
    if (callId != null) live.planProbe.start((countFlight ? "direct:" : "ptc:") + callId, name, args);
    if (!countFlight && live.ptcOuterSnap !== undefined) live.ptcOuterSnap.hadPlanWrite = true;
    return;
  }
  if (!countFlight && live.ptcOuterSnap !== undefined) live.ptcOuterSnap.hadOtherCall = true;
  live.lastToolStartAt = Date.now();
  const seen = probePlanSeen(live);
  if (seen === true) live.callsAfterPlan = (live.callsAfterPlan ?? 0) + 1;
  if (!WRITE_TOOL_RE.test(toolName)) return;
  live.wroteDuringPlan = true;
  if (key !== undefined && bridge.bridgeTier.has(key)) return;
  if (live.nudged || live.nudgePending || live.corrected) return;
  const planned = seen === true ? true : live.planProbe.seen();
  if (planned === true) {
    live.planSeen = true;
    if (live.planSeenAt === undefined) live.planSeenAt = Date.now();
    return;
  }
  if (planned !== false) return;
  live.wroteBeforePlan = true;
  const agent = agentFor(ctx, key);
  if (agent === undefined) return;
  live.nudgePending = true;
  const stillAlive = captureAlive();
  defer(async () => {
    try {
      if (!stillAlive() || phaseRecords.get(key) !== live || live.phase !== "planning" || agentFor(ctx, key) !== agent
          || (key !== undefined && store.settingsFor(key).tier === "off")
          || live.corrected || live.steering || bridge.bridgeTier.has(key) || bridge.nativeOpen.has(key) || shouldYieldPlan(key, live)) return;
      const queued = await agent.steer(planNotice(PHASE_PLAN_FIRST, "PLAN FIRST — write the plan before editing"));
      if (queued !== false && stillAlive() && phaseRecords.get(key) === live) live.nudged = true;
    } catch (error) {
      console.error("[plan-mode-ui] mid-turn steer failed:", error);
    } finally {
      live.nudgePending = false;
    }
  });
}

// ── HTTP 路由处理器 ────────────────────────────────────────────
const handleState = createStateHandler({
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
  tierOrigins, selectTier, supersedeTier, clearAssessCycle,
  capAdd,
  stateMapCap: STATE_MAP_CAP,
  planningTtlMs: PLANNING_TTL_MS,
  activeTurnMaxMs: ACTIVE_TURN_MAX_MS,
  pruneStale,
  currentPhase,
  indicatorOf,
  getLastSession: () => lastSession,
  getLastPlanCheck: () => lastPlanCheck,
  isAlive: () => isPluginAlive(),
  captureAlive,
});

const handleProgress = createProgressHandler({
  store,
  bridge,
  agents,
  agentFor,
  todoTrack,
  turnTrack,
  syncNudge,
  nudgeCount,
  approvedSessions,
  progressOf,
  getTodoSyncMode: () => todoSyncMode,
  getLagTurnsThreshold: () => lagTurnsThreshold,
});

export default {
  inject: ["webServer", "connection", "systemPrompt", "tools"],
  apply(ctx, config) {
    const gen = ++applyGeneration;
    activeGeneration = gen;
    let disposed = false;
    const alive = () => !disposed && activeGeneration === gen;

    const cfg = config !== null && typeof config === "object" ? config : {};
    todoSyncMode = todoModeOf(cfg.todoSync ?? process.env.DSH_PLAN_TODO_SYNC);
    lagTurnsThreshold = 2;
    if (Number.isFinite(cfg.lagTurns)) lagTurnsThreshold = Math.max(1, Math.floor(cfg.lagTurns));
    else {
      const fromEnv = Number(process.env.DSH_PLAN_LAG_TURNS);
      if (Number.isFinite(fromEnv) && fromEnv >= 1) lagTurnsThreshold = Math.floor(fromEnv);
    }
    try { console.info("[plan-mode-ui] host ready (two-phase)"); } catch (e) {}
    try { scheduleCompositionCheck(ctx, cfg.compositionCheck); } catch (error) { try { console.error("[composition-check] 调度失败（已忽略）:", error); } catch (e2) {} }
    const evidence = createEvidence();

    // 热重载或晚挂载时，从宿主 agents 服务回填已有非子代理会话（同步尝试 + ctx.inject 延迟补挂）
    const seedExistingAgents = (scopeCtx) => {
      if (!alive()) return;
      try {
        let registry;
        try { registry = readService(scopeCtx, "agents"); } catch { registry = undefined; }
        if (registry === undefined && scopeCtx !== ctx) {
          try { registry = readService(ctx, "agents"); } catch { registry = undefined; }
        }
        const existing = typeof registry?.list === "function" ? registry.list() : null;
        if (Array.isArray(existing)) {
          for (const agent of existing) {
            if (!agent || !agent.session || isSubagentSession(agent.session)) continue;
            const k = sessionKey(agent.session);
            if (k !== undefined) {
              capSet(agents, k, agent, 200);
              try {
                const open = bridge.builtinPlanActive(scopeCtx, agent.session, agent)
                  || (scopeCtx !== ctx && bridge.builtinPlanActive(ctx, agent.session, agent));
                if (open) capAdd(bridge.nativeOpen, k);
              } catch (error) {}
            }
          }
        }
      } catch (error) {}
    };
    seedExistingAgents(ctx);
    if (typeof ctx.inject === "function") {
      try {
        ctx.inject(["agents"], (child) => {
          seedExistingAgents(child ?? ctx);
        });
      } catch (error) {}
    }

    ctx.effect(() => {
      const handler = createInsightsHandler(ctx, { config: cfg, evidence, agents, isSafeSessionId, settingsFor: store.settingsFor, alive });
      const dispose = ctx.webServer.register({ kind: "exact", auth: "required", path: API + "/insights", handler });
      return () => { if (typeof dispose === "function") dispose(); };
    }, "plan-mode-ui: session insights");
    for (const abort of [false, true]) {
      ctx.effect(() => {
        const path = "/api/flash-presets/monitor" + (abort ? "/abort" : "");
        const handler = createMonitorHandler(ctx, agents, { abort, alive });
        const dispose = ctx.webServer.register({ kind: "exact", auth: "required", path, handler });
        return () => { if (typeof dispose === "function") dispose(); };
      }, "plan-mode-ui: fl_bash monitor");
    }
    ctx.effect(() => {
      const dispose = ctx.webServer.register({ kind: "exact", auth: "required", path: API + "/state", handler: (req, res, peer) => handleState(req, res, ctx, peer, alive) });
      return () => { if (typeof dispose === "function") dispose(); };
    }, "plan-mode-ui: state route");
    ctx.effect(() => {
      const dispose = ctx.webServer.register({ kind: "exact", auth: "required", path: API + "/progress", handler: (req, res, peer) => handleProgress(req, res, ctx, peer, alive) });
      return () => { if (typeof dispose === "function") dispose(); };
    }, "plan-mode-ui: progress route");
    ctx.effect(() => () => {
      // 插件停用/热重载时清空运行时内存状态，释放对旧 Agent 实例的强引用并中止未落地的延迟回调
      disposed = true;
      if (activeGeneration !== gen) return;
      activeGeneration = 0;
      for (const k of [...agents.keys()]) bridge.clearSession(k);
      bridge.bridgeTier.clear();
      bridge.nativeOpen.clear();
      bridge.cancelIntent.clear();
      tierOrigins.clear();
      pendingPlanCmds.clear();
      bridge.resetStats();
      agents.clear();
      for (const key of phaseRecords.keys()) deletePhase(key);
      pendingApproval.clear();
      clearAllInFlightReviews();
      plannedAt.clear();
      approvedSessions.clear();
      activeTurns.clear();
      turnOpening.clear();
      decidedTurn.clear();
      pendingTools.clear();
      pendingTurn.clear();
      pendingPtc.clear();
      pendingSince.clear();
      userPrompts.clear();
      assessEngaged.clear();
      questions.clearAll();
      planningProduced.clear();
      autoFires.clear();
      sectionProbe.clear();
      planChecks.clear();
      todoTrack.clear();
      turnTrack.clear();
      syncNudge.clear();
      nudgeCount.clear();
      lastSession = null;
      lastPlanCheck = { at: null, cwd: null, result: null };
      lastPruneAt = 0;
      sectionStats.evals = 0;
      sectionStats.hits = 0;
      for (const k of Object.keys(gateStats)) delete gateStats[k];
      Object.assign(gateStats, { turnStart: 0, noKey: 0, subagent: 0, builtin: 0, notUser: 0, scope: 0, seen: 0, off: 0, bridgeOk: 0, noAgent: 0, lastTurn: null, lastType: null });
      autoStats.approved = 0;
      autoStats.skipped = 0;
      autoStats.gatedAssess = 0;
      autoStats.failed = 0;
      reviewGuardStats.blocked = 0;
      reviewGuardStats.deduped = 0;
      reviewGuardStats.unavailable = false;
      reviewGuardStats.disabled = false;
    }, "plan-mode-ui: runtime state cleanup");

    if (typeof ctx.on === "function") {
      // 结构化退出码只在执行时可见；仅记判据，不改变工具返回值。
      ctx.effect(() => ctx.on("tools/result", (exec, result) => {
        if (!alive()) return;
        evidence.observe(exec, result);
        if (exec?.name === "ask_user_question") questions.result(sessionKey(exec.agent?.session), exec, result);
        if (exec?.name !== "exit_plan_mode") return;
        const session = exec.agent?.session;
        const key = sessionKey(session);
        if (key === undefined || isSubagent(session)) return;
        releaseInFlightReview(key, exec);
        // 同时覆盖直调和 PTC 子调用。空 stdout、助手文字、超时及取消均不能替代结构化批准。
        if (result?.isError === false && result.value?.approved === true) capAdd(pendingApproval, key);
        // 同一步重复调用可能得到 PLAN_NOT_ACTIVE，不能抹掉尚待 pre-step 提交的批准。
        else if (result?.isError === false && result.value?.approved === false && !pendingApproval.has(key)) assessEngaged.delete(key);
      }, { global: true }), "plan-mode-ui: tools/result");

      ctx.effect(() => ctx.on("session/event", (session, event) => {
        if (!alive()) return;
        const type = event?.type;
        if (isSubagent(session)) {
          if (type === "turn/start") { gateStats.turnStart += 1; gateStats.subagent += 1; }
          return;
        }
        if (type === "turn/start" || type === "tool/call" || type === "tool/ptc-dispatch-start") evidence.start(session, event);
        const fact = type === "tool/result" || type === "tool/ptc-dispatch" ? evidence.commit(session, event) : undefined;
        touchSession(session);
        const key = sessionKey(session);
        const pd = event?.data !== undefined && event.data !== null && typeof event.data === "object" ? event.data : undefined;
        const evTurn = (event?.turn !== undefined ? event.turn : pd?.turn)
          ?? (key === undefined ? undefined : turnTrack.get(key));
        const live = key === undefined ? undefined : phaseRecords.get(key);
        if (type === "assistant/message" && live?.turn !== undefined && evTurn !== undefined && evTurn !== live.turn) return;

        if (key !== undefined) {
          if (typeof evTurn === "number" && Number.isFinite(evTurn)) {
            const curTurn = turnTrack.get(key);
            if (curTurn === undefined || evTurn >= curTurn) capSet(turnTrack, key, evTurn);
          }
          if (type === "todo/write") {
            const payload = event?.data !== undefined ? event.data : event;
            const list = Array.isArray(payload?.todos) ? payload.todos : null;
            if (list !== null) {
              const writeTurn = turnTrack.get(key) ?? evTurn ?? (todoTrack.get(key)?.lastWriteTurn ?? 0);
              capSet(todoTrack, key, { todos: list, lastWriteTurn: writeTurn, at: Date.now() });
              syncNudge.delete(key);
              nudgeCount.delete(key);
            }
          } else if (type === "turn/end" && todoSyncMode !== "off") {
            if (store.settingsFor(key).tier !== "off") {
              const pr = progressOf(ctx, key);
              const limit = pr.health === "stalled" ? 4 : 2;
              const wants = todoSyncMode === "strict"
                ? pr.counts.pending + pr.counts.inProgress > 0
                : (pr.health === "lagging" || pr.health === "stalled");
              if (wants && (nudgeCount.get(key) ?? 0) < limit) capSet(syncNudge, key, pr);
            }
          }
        }
        if (live !== undefined) live.planningAt = Date.now();

        // 原生已关闭时 /plan off 或已开启时 /plan <msg> 成功但不发 plan/mode。
        // 独立跟踪用户手动 /plan 命令，绑定当时选择快照：失败或命令执行期间新保存的档位不受该命令结算影响。
        if (type === "command/run" || type === "command/done") {
          const cmd = pd ?? event;
          if (!key || !cmd?.commandId) return;
          if (type === "command/run" && cmd.name === "plan") {
            const rawArg = typeof cmd.args === "string" ? cmd.args.trim() : "";
            const line = rawArg === "" ? "/plan" : "/plan " + rawArg;
            if (bridge.takeOwnCommand(key, line)) return;
            const kind = rawArg === "off" ? "off" : "on";
            capSet(pendingPlanCmds, key, { commandId: cmd.commandId, kind, selection: tierOrigins.get(key) ?? null }, STATE_MAP_CAP);
          } else if (type === "command/done") {
            const entry = pendingPlanCmds.get(key);
            if (!entry || entry.commandId !== cmd.commandId) return;
            pendingPlanCmds.delete(key);
            if (cmd.kind !== "success") return;
            const curSel = tierOrigins.get(key) ?? null;
            if (entry.kind === "off") {
              pendingApproval.delete(key);
              clearAssessCycle(key);
              if (curSel !== entry.selection) return;
              if (curSel !== null) {
                supersedeTier(key);
              } else if (
                (bridge.bridgeTier.has(key) || store.bridgeOwned.has(key))
                && !bridge.nativeState(ctx, session, key).active
                && bridge.nativePending(ctx, key) !== true
              ) {
                // step/end 排队 pending:true 后回合结束，空闲 /plan off 取消了 pending 且不发 plan/mode：清归属并压住下次边界自动重进
                bridge.bridgeTier.delete(key);
                store.unmarkOwned(key);
                bridge.cancelIntent.delete(key);
                clearAssessCycle(key);
                if (phaseRecords.get(key)?.phase === "planning") deletePhase(key);
                capSet(tierOrigins, key, { manualOff: true }, STATE_MAP_CAP);
              }
            } else {
              // 用户手动 /plan 或 /plan <msg>：撤销未落地的面板切档并将归属交还手动 /plan，防 turn/start 的 releaseIfOff 误关
              pendingApproval.delete(key);
              if (curSel === entry.selection && curSel !== null) tierOrigins.delete(key);
              bridge.bridgeTier.delete(key);
              store.unmarkOwned(key);
              bridge.cancelIntent.delete(key);
            }
          }
        } else if (type === "user/message") {
          const src = pd?.source?.kind !== undefined ? pd.source.kind : event?.source?.kind;
          const parts = pd?.content !== undefined ? pd.content : event?.content;
          if (src === "user-question-reply" && key !== undefined) {
            const replyText = Array.isArray(parts)
              ? parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("")
              : "";
            questions.reply(key, session, pd?.source ?? event.source, replyText);
          }
          const opening = key !== undefined && turnOpening.get(key) === true;
          if (opening) turnOpening.set(key, false);
          if (src === "user" && Array.isArray(parts) && key !== undefined) {
            const text = parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("");
            if (!STEER_PREFIX_RE.test(text) && (bridge.nativeState(ctx, session, key).active || live?.phase === "planning")) {
              const confirmed = confirmsDirection(text);
              if (!questions.pending(key) && planningProduced.has(key) && confirmed) {
                capSet(assessEngaged, key, Date.now());
              } else {
                assessEngaged.delete(key);
                if (!confirmed) questions.withhold(key);
              }
            }
            if (text.trim().length > 0 && !STEER_PREFIX_RE.test(text)) {
              if (userPrompts.size > 200) userPrompts.delete(userPrompts.keys().next().value);
              const midTurn = turnRunning(key);
              userPrompts.set(key, { at: Date.now(), chars: text.length, head: text.slice(0, 400), used: midTurn || opening });
              if (opening) {
                decidePlanning(ctx, session, key, evTurn, { at: Date.now(), chars: text.length, head: text.slice(0, 400), used: true });
              }
            }
          }
        } else if (type === "step/end" && key !== undefined) {
          applyTier(ctx, key, true);
        } else if (type === "turn/start") {
          pruneStaleThrottled();
          gateStats.turnStart += 1; gateStats.lastTurn = evTurn === undefined ? null : evTurn;
          if (key === undefined) { gateStats.noKey += 1; return; }
          if (isSubagent(session)) { gateStats.subagent += 1; return; }
          // 上一回合若异常中断漏发 turn/end，新回合开始时立即清掉陈旧阶段与飞行计数（Issue #133）
          const newTurn = evTurn === undefined || live?.turn !== evTurn;
          if (newTurn) {
            deletePhase(key);
            releaseInFlightReview(key);
            clearFlight(key);
            // turn/end 丢失时也收尾。仍在等原生退出提交的批准必须跨回合保留。
            if (!bridge.nativeState(ctx, session, key).active) {
              pendingApproval.delete(key);
              clearAssessCycle(key);
            }
          }
          if (newTurn || !activeTurns.has(key)) beginTurn(session, key);
          capSet(turnOpening, key, true, STATE_MAP_CAP);
          plannedAt.delete(key);
          approvedSessions.delete(key);
          const prompt = userPrompts.get(key);
          if (applyTier(ctx, key, true) || bridge.releaseIfOff(ctx, key)) {
            if (prompt !== undefined) prompt.used = true;
            turnOpening.delete(key);
            return;
          }
          if (bridge.builtinPlanActive(ctx, session)) {
            // 原生计划模式已开着：本回合已定性，消费当前用户输入，防止退出后插话或自动续跑误触重进计划模式（Issue #133）
            if (prompt !== undefined) prompt.used = true;
            turnOpening.set(key, false);
            if (evTurn !== undefined) capSet(decidedTurn, key, evTurn, STATE_MAP_CAP);
            gateStats.builtin += 1;
            return;
          }
          const fresh = prompt !== undefined && prompt.used !== true && Date.now() - prompt.at <= 600000;
          const fromUser = evTurn === undefined || evTurn === 1 || fresh;
          if (!fromUser) { gateStats.notUser += 1; return; }
          if (prompt !== undefined && fresh) prompt.used = true;
          turnOpening.set(key, false);
          decidePlanning(ctx, session, key, evTurn, fresh ? prompt : undefined);
        } else if (type === "assistant/message") {
          if (key !== undefined && !isSubagent(session)) capSet(turnOpening, key, false, STATE_MAP_CAP);
          const msgParts = pd?.message?.content !== undefined ? pd.message.content : event?.message?.content;
          const msgText = Array.isArray(msgParts)
            ? msgParts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("")
            : "";
          const visible = msgText.replace(/[\u200b-\u200d\u2060\ufeff]/g, "").trim();
          const hasText = visible.length > 0;
          if (key !== undefined && hasText && ((live !== undefined && live.phase === "planning") || bridge.nativeState(ctx, session, key).active)) {
            capAdd(planningProduced, key);
          }
          if (live?.phase === "planning" && hasText) live.yieldToUser = yieldsToUser(visible);
        } else if (type === "tool/call") {
          if (key !== undefined && !isSubagent(session)) capSet(turnOpening, key, false, STATE_MAP_CAP);
          const toolArgs = pd?.arguments !== undefined ? pd.arguments
            : event?.arguments !== undefined ? event.arguments
            : pd?.args !== undefined ? pd.args : event?.args;
          const callId = pd?.callId !== undefined ? pd.callId : event?.callId;
          onToolStart(ctx, live, session, key, evTurn, pd?.name !== undefined ? pd.name : event?.name, true, toolArgs, callId);
        } else if (type === "tool/ptc-dispatch-start") {
          if (key !== undefined && !isSubagent(session)) capSet(turnOpening, key, false, STATE_MAP_CAP);
          const subId = pd?.subCallId !== undefined ? pd.subCallId : event?.subCallId;
          if (!isSubagent(session)) notePtcStart(key, subId);
          const ptcArgs = pd?.arguments !== undefined ? pd.arguments
            : event?.arguments !== undefined ? event.arguments
            : pd?.args !== undefined ? pd.args : event?.args;
          onToolStart(ctx, live, session, key, evTurn, pd?.name !== undefined ? pd.name : event?.name, false, ptcArgs, subId);
        } else if (type === "tool/ptc-dispatch") {
          const subId = pd?.subCallId !== undefined ? pd.subCallId : event?.subCallId;
          if (!isSubagent(session)) notePtcEnd(key, subId);
          if (subId != null) finishPlanWrite(live, "ptc:" + subId, (pd ?? event).isError === false, fact);
        } else if (type === "tool/result") {
          if (event?.surfaceOp?.op === "replace") return;
          if (!isSubagent(session)) noteToolFlight(key, -1, evTurn);
          const id = resultId(event);
          const result = pd ?? event;
          if (id != null) finishPlanWrite(live, "direct:" + id, (result.message?.isError ?? result.isError) === false, fact);
          rollbackPlanOnlyPtc(live, id);
        } else if (type === "plan/mode") {
          const active = pd?.active ?? event?.active;
          if (typeof active !== "boolean") return;
          if (key !== undefined && !isSubagent(session)) capSet(turnOpening, key, false, STATE_MAP_CAP);
          const exitReason = pd?.reason !== undefined ? pd.reason : event?.reason;
          const explicitCancel = pd?.approved === false || event?.approved === false
            || exitReason === "cancel" || exitReason === "manual" || exitReason === "off" || exitReason === "command";
          const bridgedTier = key === undefined ? undefined : bridge.bridgeTier.get(key);
          const approved = !active && key !== undefined && pendingApproval.delete(key);
          if (key !== undefined) {
            releaseInFlightReview(key);
            if (active) {
              pendingApproval.delete(key);
              const wasNative = bridge.nativeOpen.has(key);
              capAdd(bridge.nativeOpen, key, STATE_MAP_CAP);
              if (!wasNative) clearAssessCycle(key);
              bridge.cancelIntent.delete(key);
              plannedAt.delete(key);
              approvedSessions.delete(key);
              if (live?.phase === "executing") deletePhase(key);
              // 闲置手动进入原生计划（含直接调用 planMode.set(agent, true)）或重新进入计划模式：清除滞留的 manualOff / 未生效 off 面板意图
              if (tierOrigins.get(key)?.manualOff === true || (!bridge.bridgeTier.has(key) && !store.bridgeOwned.has(key) && tierOrigins.has(key) && store.settingsFor(key).tier === "off")) {
                tierOrigins.delete(key);
              }
            } else {
              if (!approved && !bridge.cancelIntent.has(key)) supersedeTier(key);
              bridge.nativeOpen.delete(key);
              clearAssessCycle(key);
              clearPromptCachePolicy(ctx, session);
              bridge.bridgeTier.delete(key);
              store.unmarkOwned(key);
            }
          }
          const wasCancelled = !active && key !== undefined && (bridge.cancelIntent.delete(key) || explicitCancel || !approved);
          if (wasCancelled) {
            planningProduced.delete(key);
            plannedAt.delete(key);
            approvedSessions.delete(key);
            deletePhase(key);
            store.forgetPlanned(key);
          } else if (!active && key !== undefined) {
            capAdd(approvedSessions, key);
            const tierNow = store.settingsFor(key).tier;
            if (bridgedTier !== undefined || tierNow === "light" || tierNow === "assess") {
              const rec = phaseRecords.get(key);
              const turn = evTurn !== undefined ? evTurn : (rec !== undefined ? rec.turn : undefined);
              capSet(plannedAt, key, Date.now(), STATE_MAP_CAP);
              if (rec !== undefined) {
                rec.phase = "executing";
                rec.resumedByNative = true;
                rec.steeredTurn = turn;
              } else {
                setPhase(key, {
                  phase: "executing", steeredTurn: turn, planningAt: Date.now(), startedAt: Date.now(),
                  turn, resumedByNative: true, bridged: true,
                });
              }
              store.rememberPlanned(key);
              planningProduced.delete(key);
            }
          }
        } else if (type === "turn/end") {
          const stillNative = key !== undefined && bridge.nativeState(ctx, session, key).active;
          // 原生计划模式仍激活时保留 pendingApproval，等待 DSH 0.3 下一次 pre-step 提交 plan/mode（Issue #133）
          if (key !== undefined && !stillNative) {
            pendingApproval.delete(key);
            clearAssessCycle(key);
          }
          const rec = live;
          if (rec !== undefined && rec.phase === "planning") {
            if (rec.corrected === true || rec.nudged === true) store.rememberPlanned(key);
            else store.forgetPlanned(key);
          }
          if (key !== undefined) clearTurnState(key);
        }
      }), "plan-mode-ui: session/event");

      ctx.effect(() => ctx.on("agent/inbox/claimed", ({ agent, message, turn }) => {
        if (!alive() || !agent || isSubagent(agent.session)) return;
        const key = sessionKey(agent.session);
        if (!applyTier(ctx, key, false)) decideOpening(ctx, agent, turn, [message]);
      }), "plan-mode-ui: apply selected tier before tool capture");

      ctx.effect(() => ctx.on("agent/created", (payload) => {
        if (!alive()) return;
        const agent = payload?.agent;
        if (!agent || isSubagentSession(agent.session)) return;
        const key = sessionKey(agent.session);
        if (key !== undefined) {
          const previous = agents.get(key);
          if (previous && previous !== agent) {
            clearAssessCycle(key);
            pendingApproval.delete(key);
          }
          capSet(agents, key, agent, 200);
          try { if (bridge.builtinPlanActive(ctx, agent.session, agent)) capAdd(bridge.nativeOpen, key); } catch (error) {}
        }
      }), "plan-mode-ui: agent/created");

      ctx.effect(() => ctx.on("agent/disposed", (payload) => {
        if (!alive()) return;
        const disposedAgent = payload?.agent;
        const sess = disposedAgent === undefined ? undefined : disposedAgent.session;
        const key = sessionKey(sess);
        if (key === undefined) return;
        const curAgent = agents.get(key);
        if (curAgent !== undefined && disposedAgent !== undefined && curAgent !== disposedAgent) {
          const diffId = curAgent.id !== undefined && disposedAgent.id !== undefined && curAgent.id !== disposedAgent.id;
          const diffSess = curAgent.session !== undefined && disposedAgent.session !== undefined && curAgent.session !== disposedAgent.session;
          const bothReal = typeof curAgent.steer === "function" && typeof disposedAgent.steer === "function";
          if (diffId || diffSess || bothReal) {
            if (sess && sess !== curAgent.session) evidence.forget(sess);
            return;
          }
        }
        clearSessionState(key, sess, ctx, evidence);
      }), "plan-mode-ui: agent/disposed");

      // 非桥接兜底：light / assess 共用。仅本轮计划落地且不在等待用户、尚未交付时推进阶段。
      ctx.effect(() => ctx.on("agent/turn-stopping", async (payload) => {
        if (!alive()) return;
        const agent = payload?.agent;
        const key = sessionKey(agent === undefined ? undefined : agent.session);
        const rec = key === undefined ? undefined : phaseRecords.get(key);
        if (rec === undefined || rec.phase !== "planning" || agent === undefined) return;
        if (store.settingsFor(key).tier === "off") { deletePhase(key); return; }
        if (rec.turn !== undefined && payload.turn !== undefined && rec.turn !== payload.turn) return;
        if (isSubagent(agent.session)) return;
        if (payload?.signal?.aborted === true) return;
        if (bridge.nativeState(ctx, agent.session, key).active || bridge.bridgeTier.has(key)) return;
        touchSession(agent.session);
        rec.planningAt = Date.now();
        if (rec.steering || shouldYieldPlan(key, rec)) return;
        const planSeen = rec.planProbe.seen();
        const check = {
          at: new Date().toISOString(),
          cwd: resolveCwd(agent.session),
          depth: isSubagent(agent.session) ? 1 : 0,
          latePlan: rec.wroteBeforePlan === true,
          promptChars: rec.promptChars === undefined ? null : rec.promptChars,
          result: planSeen,
        };
        lastPlanCheck = check;
        if (key !== undefined) capSet(planChecks, key, check);
        if (planSeen === true && runningAfterPlan(rec)) {
          rec.phase = "executing";
          rec.resumedByWork = true;
          const t0 = rec.turn !== undefined ? rec.turn : payload?.turn;
          if (t0 !== undefined) rec.steeredTurn = t0;
          store.rememberPlanned(key);
          return;
        }
        const missing = planSeen === false && rec.wroteDuringPlan === true && !rec.corrected && !rec.nudged;
        if (!missing && planSeen !== true) return;
        const turn = rec.turn !== undefined ? rec.turn : payload?.turn;
        if (rec.steeredTurn === turn) return;
        rec.steering = true;
        try {
          const queued = await agent.steer(missing
            ? planNotice(PHASE_PLAN_MISSING, "PLAN NOT FOUND — missing plan for this turn")
            : planNotice(PHASE2, "PHASE 2 — automatic plan continuation"));
          if (queued === false || !alive() || phaseRecords.get(key) !== rec || rec.phase !== "planning") return;
          if (missing) rec.corrected = true;
          else {
            rec.steeredTurn = turn;
            rec.phase = "executing";
            store.rememberPlanned(key);
          }
        } catch (error) {
          console.error("[plan-mode-ui] steer failed:", error);
        } finally {
          rec.steering = false;
        }
      }), "plan-mode-ui: agent/turn-stopping");
    }

    // ── 自动批准：prepend 排在 Web 答题器前，仅短路单题 plan-review ──
    ctx.effect(() => ctx.on("user-questions/request", (request, next) => {
      if (!alive()) return next();
      let q;
      try {
        q = planReviewOf(request);
      } catch (error) {
        autoStats.failed += 1;
        return next();
      }
      if (q === undefined) {
        const agent = request?.agent;
        const sess = agent?.session;
        const key = sessionKey(sess);
        if (key === undefined || !isInquiryRequest(request) || isSubagent(sess)) return next();
        const current = () => alive() && agentFor(ctx, key) === agent
          && (phaseRecords.get(key)?.phase === "planning" || bridge.nativeState(ctx, sess, key).active);
        if (!current()) return next();
        assessEngaged.delete(key);
        return questions.watch(key, agent, request, next, current);
      }
      try {
        if (request.signal !== undefined && request.signal !== null && request.signal.aborted === true) return next();
        const sess = request.agent === undefined || request.agent === null ? undefined : request.agent.session;
        if (sess === undefined || sess === null || isSubagent(sess)) return next();
        const key = sessionKey(sess);
        if (key === undefined) return next();
        const fresh = store.refresh();
        const st = store.settingsFor(key);
        const review = activeInFlightReview(key);
        const callId = q.intent.callId ?? request.callId;
        const differentCall = review && callId !== undefined && review.callId !== undefined && callId !== review.callId;
        if (!fresh || review?.auto || differentCall || !canAutoApprovePlan(key, st, ctx)) {
          autoStats.skipped += 1;
          if (st.autoApprove === true && st.tier === "assess") autoStats.gatedAssess += 1;
          return next();
        }
        // 在返回答案前占位，覆盖 guard 不可用和 tools/result 尚未提交的窗口。
        const reservation = review ?? claimInFlightReview(key, { agent: request.agent, callId, signal: request.signal }, true);
        reservation.auto = true;
        autoStats.approved += 1;
        capSet(autoFires, key, (autoFires.get(key) ?? 0) + 1);
        return { answers: [{ id: q.id, selected: [q.intent.approve] }] };
      } catch (error) {
        autoStats.failed += 1;
        return next();
      }
    }, { prepend: true }));

    // ── PTC 评审超时守卫：拦下含 exit_plan_mode/ask_user_question 但 timeoutMs 不足的 run_code ──
    ctx.effect(() => {
      const tools = ctx.tools !== undefined
        ? ctx.tools
        : (() => { try { return typeof ctx.get === "function" ? ctx.get("tools") : undefined; } catch (error) { return undefined; } })();
      if (process.env.DSH_FLASH_PRESETS_REVIEW_GUARD === "0") {
        reviewGuardStats.disabled = true;
        return undefined;
      }
      if (tools === undefined || tools === null || typeof tools.guard !== "function") {
        reviewGuardStats.unavailable = true;
        try {
          if (typeof ctx.logger?.warn === "function") {
            ctx.logger.warn("plan-mode-ui: 宿主没有 tools.guard，#29 的评审超时守卫未启用（升级 DSH，或设 DSH_FLASH_PRESETS_REVIEW_GUARD=0 消除本告警）");
          }
        } catch (error) {}
        return undefined;
      }
      return tools.guard((exec) => {
        if (!alive()) return undefined;
        try {
          evidence.bind(exec);
          if (exec?.name === "exit_plan_mode") {
            return guardExitPlanMode(ctx, exec);
          }
          const reason = reviewTimeoutReason(exec, (agent, toolName) => {
            const sess = agent === undefined || agent === null ? undefined : agent.session;
            if (sess === undefined || sess === null || isSubagent(sess)) return true;
            if (toolName !== "exit_plan_mode") return false;
            const key = sessionKey(sess);
            // 宿主权威状态已确认不在原生计划模式时，exit_plan_mode 会立刻以 PLAN_NOT_ACTIVE 失败（Issue #133）
            const ns = bridge.nativeState(ctx, sess, key);
            if (ns.available && !ns.active) return true;
            if (key !== undefined && isPlanExitPending(ctx, key, ns)) return true;
            const st = key === undefined || !store.refresh() ? undefined : store.settingsFor(key);
            return canAutoApprovePlan(key, st, ctx);
          });
          if (reason !== undefined) reviewGuardStats.blocked += 1;
          return reason;
        } catch (error) {
          return undefined;
        }
      });
    }, "plan-mode-ui: review timeout guard");

    ctx.effect(() => attachPromptCacheStabilizer(ctx, cfg.promptCache), "plan-mode-ui: prompt cache stabilizer");

    // 单一 agent/pre-step（prepend）：step=1 提前决策（Issue #133）+ 执行态 todo 滞后提醒
    ctx.effect(() => {
      if (typeof ctx.on !== "function") return undefined;
      return ctx.on("agent/pre-step", async (payload, next) => {
        if (!alive()) return next();
        let deferCmdStep2 = false;
        try {
          if (!payload?.signal?.aborted) {
            const key = sessionKey(payload?.agent?.session);
            if (tierOrigins.has(key) && !bridge.planModeHandle(ctx, payload.agent)?.set) {
              // Step 2+ 的 ToolStep.capture 与 systemPrompt.assemble 已完成；若在 next() 前调 /plan 会造成本步提示词与切换旁白矛盾，
              // 延到 next() 返回后再排队供下一步完整装配。
              if (payload?.step > 1) deferCmdStep2 = true;
              else applyTier(ctx, key, false);
            }
          }
          if (payload?.step === 1 && !payload?.signal?.aborted) {
            decideOpening(ctx, payload.agent, payload.turn, payload.messages);
            const key = sessionKey(payload.agent?.session);
            if (turnOpening.has(key) && payload.messages?.length) turnOpening.set(key, false);
          }
        } catch (error) {}
        const decision = await next();
        if (!alive()) return decision;
        if (deferCmdStep2 && decision?.kind === "enter" && !payload?.signal?.aborted) {
          try {
            const key = sessionKey(payload?.agent?.session);
            if (key !== undefined && tierOrigins.has(key) && !bridge.planModeHandle(ctx, payload.agent)?.set) {
              applyTier(ctx, key, false);
            }
          } catch (error) {}
        }
        try {
          if (!isPromptCacheEnabled(cfg.promptCache)) return decision;
          if (!decision || decision.kind !== "enter" || payload?.signal?.aborted) return decision;
          if (headlessForced() || todoSyncMode === "off") return decision;
          const msgs = Array.isArray(decision.messages) ? decision.messages : [];
          const claimed = Array.isArray(payload?.messages) ? payload.messages : [];
          if (msgs.length === 0 && (payload?.step === 1 || claimed.length > 0)) return decision;
          const sess = payload?.agent?.session;
          const syncKey = sessionKey(sess);
          if (syncKey === undefined || isSubagent(sess)) return decision;
          const st = store.settingsFor(syncKey);
          if (st.tier === "off") return decision;
          if (bridge.nativeState(ctx, sess, syncKey).active || phaseRecords.get(syncKey)?.phase === "planning") return decision;
          const pending = syncNudge.get(syncKey);
          if (pending === undefined) return decision;
          const line = syncLine(pending);
          const lag = pending?.lagTurns ?? 0;
          const done = (pending?.counts?.completed ?? 0) + "/" + (pending?.counts?.total ?? 0);
          const rawSummary = "TODO SYNC (auto): " + lag + " turn(s) behind (" + done + " marked)";
          const summary = rawSummary.length <= 120 ? rawSummary : rawSummary.slice(0, 119) + "…";
          const msg = createUserMessage({
            content: [{ type: "text", text: "<system-reminder>\n" + line + "\n</system-reminder>" }],
            source: { kind: "plan-mode-ui", form: "notice", summary },
          });
          syncNudge.delete(syncKey);
          capSet(nudgeCount, syncKey, (nudgeCount.get(syncKey) ?? 0) + 1);
          return { ...decision, messages: [...msgs, msg] };
        } catch (error) {
          return decision;
        }
      }, { prepend: true });
    }, "plan-mode-ui: pre-step planner and todo sync");

    ctx.effect(() => ctx.systemPrompt.section({
      name: "plan-mode:protocol",
      order: isPromptCacheEnabled(cfg.promptCache)
        ? resolvePlanProtocolOrder(ctx.systemPrompt)
        : (() => {
          const base = typeof ctx.systemPrompt.getSectionOrder === "function"
            ? ctx.systemPrompt.getSectionOrder("PLAN_POLICY")
            : undefined;
          return typeof base === "number" && Number.isFinite(base) ? base + 1 : 501;
        })(),
      text: (context) => {
        if (!alive()) return "";
        if (headlessForced()) return "";
        const syncKey = sessionKey(context?.agent?.session);
        const st = store.settingsFor(syncKey);
        if (context?.agent?.session !== undefined && isSubagent(context.agent.session)) return "";
        if (COPY[st.tier] === null && st.max !== true) return "";
        const pcOn = isPromptCacheEnabled(cfg.promptCache);
        const rec = recordFor(context?.agent?.session);
        const phase = rec === undefined ? "idle" : rec.phase;
        sectionStats.evals += 1;
        if (rec !== undefined) sectionStats.hits += 1;
        const bridgedTier = syncKey === undefined ? undefined : bridge.bridgeTier.get(syncKey);
        const nsNow = bridge.nativeState(ctx, context?.agent?.session, syncKey);
        // 原生 plan:status 按本次选择装配，而投影仍是上一步；无论本插件桥接还是手动 /plan 均在提示词里对齐 pending 目标。
        let nativeGoverning = nsNow.active;
        if (context?.agent) {
          try {
            const selected = bridge.planModeHandle(ctx, context.agent)?.get?.(context.agent);
            if (typeof selected?.pending === "boolean") nativeGoverning = selected.pending;
          } catch { /* 旧宿主仍使用已提交状态 */ }
        }
        const planningNow = phase === "planning" || nativeGoverning;
        let syncText = "";
        if (!pcOn && syncKey !== undefined && todoSyncMode !== "off" && st.tier !== "off" && !planningNow) {
          const pending = syncNudge.get(syncKey);
          if (pending !== undefined) {
            syncNudge.delete(syncKey);
            syncText = syncLine(pending);
            capSet(nudgeCount, syncKey, (nudgeCount.get(syncKey) ?? 0) + 1);
          }
        }
        const todoBlock = todoSyncMode === "off" || st.tier === "off" ? "" : TODO_SYNC;
        if (syncKey !== undefined) capSet(sectionProbe, syncKey, {
          key: syncKey,
          tier: st.tier,
          mode: st.tier,
          phase,
          planning: planningNow,
          head: todoBlock.slice(0, 160),
          sources: { via: nsNow.source, available: nsNow.available },
          at: Date.now(),
        });
        const ptcVisibility = st.tier !== "off"
          && !headlessPromptOnly()
          && !isFlashPresetAgent(ctx, context?.agent, cfg)
          && hasNodePtcRunCode(ctx, context?.agent, context);
        return buildPlanPromptText({
          tier: st.tier,
          scope: st.scope,
          max: st.max,
          phase,
          pcOn,
          headlessPrompt: headlessPromptOnly(),
          todoBlock,
          syncText,
          nativeGoverning,
          rec,
          bridgedTier,
          ptcVisibility,
        });
      }
    }), "plan-mode-ui: prompt section");
  }
};
