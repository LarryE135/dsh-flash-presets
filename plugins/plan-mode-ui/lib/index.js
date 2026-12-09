// Host half of dsh-plan-mode-ui: plan-tier state + system-prompt section + HTTP API.
//
//   GET  /api/plan-mode/state  -> { ok, tier, scope, updatedAt, phase, planning, debug }
//   POST /api/plan-mode/state  { tier?, scope? }  -> same shape
//
// The browser half (lib/client.js) draws the composer entry and panel; this half
// keeps the value on disk so it survives reloads and reaches the model through
// ctx.systemPrompt.

import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { join } from "node:path";

import { deriveProgress, syncLine } from "./progress.js";
import { scheduleCompositionCheck } from "./composition-check.js";
import { dshHome, headlessForced, headlessPromptOnly, withLock, mergeSessionMap } from "./fs-lock.js";
import { sendJson, readBody, admitHostRequest, sameOrigin } from "./host-auth.js";
import { REVIEW_MIN_TIMEOUT_MS, reviewTimeoutReason, planReviewOf, isInquiryRequest, hasSubstantiveAnswer, isSubstantiveQuestionReply } from "./review-guard.js";
import { WRITE_TOOL_RE, capSet, createSessionInspector } from "./plan-paths.js";
import { resolvePlanProtocolOrder, attachPromptCacheStabilizer, isPromptCacheEnabled } from "./prompt-cache.js";

const { sessionHeader, isSubagent, resolveCwd, hasPlanFile, isPlanArtifactWrite } = createSessionInspector();

const API = "/api/plan-mode";
const TIERS = new Set(["off", "light", "assess"]);
const SCOPES = new Set(["always", "auto", "first"]);
// scope=auto：首轮必规划；之后只在「任务明显变了」时重规划（长指令或改方案类措辞）
const REPLAN_RE = /(改|重做|重写|重构|重建|推翻|重新|不够|不对|换方案|大改|返工|扩大|扩到|放大|翻倍|倍|规模|精度|全量|整体|彻底|性能|升级|细化|增强|refactor|rework|rebuild|rethink|redo)/i;
// tier=assess（研判模式）+ scope=auto：第 2 回合起简短的探讨/可行性研判提问也主动进只读计划模式（Issue #88）
const ASSESS_RE = /(研判|评估|可行|难度|困难|难不难|好不好做|麻不麻烦|能不能|能否|能做|可不可以|行不行|方案|探讨|讨论|思路|比较|对比|权衡|值得|成本|风险|feasib|evaluat|assess|trade-?off|difficult)/i;
// 第 2 回合起，多长的输入才值得重规划（原来 30 字，对“扩大到十倍”这类短指令太钝）
const REPLAN_MIN_CHARS = 20;
// 计划落地后仍在调工具的探测节流（每次 tool/call 都 stat 一遍目录没必要）
const PLAN_PROBE_MS = 1000;
// 计划交付后还调了这么多次工具 → 它其实已经在执行，收尾时别再催一遍
const ALREADY_EXECUTING_CALLS = 2;

// P0-EXEC.yml 的键名定死：之前两次试跑分别写成 measured: 和 result:{stdout,exit,status}，
// 导致"回填实测值"这一步没法被脚本统一校验。这里给出唯一 schema。
const P0_SCHEMA = "P0-EXEC.yml uses exactly these keys (tooling parses them — do not rename, and do not nest them differently):\n```yaml\nversion: 1\nsummary: { total: 12, passed: 12, failed: 0 }        # fill after running\nchecks:\n  - id: C1\n    assert: \"one line: what this check proves\"\n    run: \"exact shell command\"\n    expect: \"observable result: stdout text or exit code\"\n    measured: \"the value you actually observed\"        # fill after running\n    result: pass        # pass | fail -- fill after running\n```\nAfter execution, fill `measured` and `result` on EVERY row (not only the failing ones) and keep `summary` consistent with them.";

// 计划/执行统一版 todo 纪律（Issue #104）：
// 把"规划阶段暂不建表"与"执行阶段第一步即建表并逐项打勾"写进同一段恒定文本，
// 避免随 planning/executing 状态来回切换文本而打碎 system prompt 前缀缓存。
// 注意：这段在任何非 off 档位都会注入（含 light 与原生接管），因此不能出现 P0-EXEC 之类的
// 本插件专有产物名 —— 否则原生计划模式在跑时会与验收正文冲突（测试 A12 盯着这点）。
const TODO_SYNC = [
  "TODO SYNC (do not batch). Create the step list with todo_write at the right moment, not before it:",
  "- In a PLANNING step (plan mode is active, or the request only asks for a plan): do NOT call todo_write yet — planning progress is tracked by the plan itself, and plan-mode policy forbids todo_write there.",
  "- In an EXECUTION step (after plan approval or direct implementation): BEFORE the first tool call, your FIRST action is todo_write — one item per plan step or acceptance check, first one in_progress.",
  "After EVERY tool result that closes an item, immediately call todo_write again: that item -> completed, exactly one next item -> in_progress.",
  "Never leave all status updates to the end; a list that only fills in at the finish line is stale."
].join("\n");

// 研判模式（tier=assess，UI 标签「研判」）统一恒定协议（Issue #88 / #104）：
// 合并规划期、探讨空闲期与批准执行期指令为单一静态段落，不再随 nativeGoverning / phase 切换文案或拼接 phase=xxx，
// 彻底消除 system prompt 变动引起的整段 messages 前缀缓存失效；不含 P0-EXEC.yml / EVIDENCE.md。
const ASSESS_PROTOCOL = [
  "ASSESSMENT MODE (tier=assess):",
  "- Before editing or planning: inspect read-only first, then answer feasibility, difficulty/cost, concrete blockers or risks, and 2–3 actionable options with trade-offs grounded in the codebase.",
  "- Clarify user-owned decisions via ask_user_question BEFORE drafting a plan or calling exit_plan_mode (scope, approach, constraints, or whether to proceed). Under PTC run_code, make ask_user_question the sole call and pass timeoutMs: 600000. Never ask facts you can inspect in code.",
  "- Evaluation/discussion turns: while in plan mode or when the user asks about feasibility, difficulty, or trade-offs without explicitly requesting implementation, stay read-only, deliver the assessment, and clarify via ask_user_question (or wait) — do NOT edit files and do NOT call exit_plan_mode yet.",
  "- Call exit_plan_mode ONLY after key choices are confirmed and the user confirms moving to an executable plan (or explicitly says to skip discussion and plan directly).",
  "- Execution turns (after plan approval or for confirmed implementation work): execute the confirmed plan/decisions faithfully, verify every change with real commands, and report the measured numbers."
].join("\n");

// 以下三段仅在显式关闭 promptCache（DSH_FLASH_PRESETS_PROMPT_CACHE=0 / promptCache.enabled=false）时作旧口径回退
const ASSESS_POLICY = [
  "ASSESSMENT MODE (tier=assess — supplements plan:policy above):",
  "- Inspect read-only first, then answer the user's question directly before planning: state feasibility, difficulty/cost, concrete blockers or risks, and 2–3 actionable options with trade-offs grounded in the codebase.",
  "- Clarify user-owned decisions via ask_user_question BEFORE drafting a plan or calling exit_plan_mode (scope, approach, constraints, or whether to proceed). Under PTC run_code, make ask_user_question the sole call and pass timeoutMs: 600000. Never ask facts you can inspect in code.",
  "- Evaluation/discussion turns: if the user asks whether something is feasible, how hard it is, or wants to discuss approaches without explicitly requesting implementation, stay in plan mode, deliver the assessment, and ask via ask_user_question (or wait) whether to proceed — do NOT call exit_plan_mode yet.",
  "- Call exit_plan_mode ONLY after key choices are confirmed and the user confirms moving to an executable plan (or explicitly says to skip discussion and plan directly)."
].join("\n");

const ASSESS_IDLE = [
  "ASSESSMENT MODE (tier=assess): if the user asks about feasibility, difficulty, or trade-offs, or introduces ambiguous scope, inspect read-only first, give the direct assessment, and clarify via ask_user_question (PTC run_code: sole call, timeoutMs: 600000) before editing files.",
  "For confirmed implementation work, follow the agreed decisions, verify changes with real commands, and report the measured numbers."
].join("\n");

const ASSESS_EXEC = "Execute the confirmed plan faithfully, verify every change with real commands, and report the measured numbers.";

const COPY = {
  off: null,
  light: [
    "PLANNING (tier=light). Before writing code, produce three small artifacts in the working directory:",
    "1. P0-EXEC.yml — 8 to 14 executable acceptance checks. Every check must be runnable by a command; no prose-only checks.",
    "2. CONVENTIONS.md — at most 20 rows, columns: ID | 约定 | 一句理由 | 违规如何被测出.",
    "3. the step list itself, created with todo_write (see the TODO SYNC section).",
    P0_SCHEMA
  ].join("\n"),
  assess: [
    "ASSESSMENT MODE (tier=assess). Inspect read-only first: directly evaluate feasibility, difficulty, blockers, and concrete options before committing to an implementation plan.",
    "If the user is asking for assessment/discussion or material choices remain ambiguous, clarify via ask_user_question (under PTC run_code, sole call with timeoutMs: 600000) and wait for confirmation before implementing.",
    "Once direction is confirmed, write the decision-complete plan to .plan-mode/plan.md with concrete verification commands and open the step list with todo_write on execution."
  ].join("\n")
};

// 无头 =prompt（无人值守离线评测专用）：没有人工回答 ask_user_question，保留离线验收产物正文
const HEADLESS_COPY = {
  off: null,
  light: COPY.light,
  assess: [
    "PLANNING (tier=assess). Stage 1 — EVIDENCE.md: list every FACT / CONVENTION / AMBIGUITY / EDGE you rely on and tag each one as ✅可命令 (a command can confirm it), 👁只能看图 (only visual), or 🤷不知道 (must probe first).",
    "Stage 2 — copy only the ✅ items into P0-EXEC.yml (same fixed keys as the schema below, plus a source field pointing at the EVIDENCE row), move 👁 items to P1-TARGETS.yml, and probe every 🤷 item before planning on top of it.",
    "Stage 3 — open the step list with todo_write: one item per planned stage, first one in_progress.",
    P0_SCHEMA
  ].join("\n")
};

const storePath = () => join(dshHome(), "plan-mode-ui", "state.json");

const SETTINGS_MAX = 50;                  // 每会话覆盖条数上限
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isSafeSessionId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !UNSAFE_KEYS.has(id);
// 单向兼容历史 tier="full"：旧 state.json 或旧客户端发来的 "full" 自动迁移为 "assess"（研判模式）
const pickTier = (v) => (v === "full" ? "assess" : TIERS.has(v) ? v : undefined);
const pickScope = (v) => (SCOPES.has(v) ? v : undefined);
// 设置分两层：default（全局默认）+ sessions（按会话覆盖）。
// 旧格式 { tier, scope } 自动迁移成 default，会话覆盖为空。
function load() {
  const fallback = { default: { tier: "off", scope: "auto", max: false, autoApprove: false }, sessions: Object.create(null), updatedAt: null };
  try {
    const raw = JSON.parse(readFileSync(storePath(), "utf8"));
    if (raw === null || typeof raw !== "object") return fallback;
    const dfltRaw = raw.default !== null && typeof raw.default === "object" ? raw.default : raw; // v1 兼容
    const sessions = Object.create(null);
    if (raw.sessions !== null && typeof raw.sessions === "object") {
      for (const [id, v] of Object.entries(raw.sessions)) {
        if (!isSafeSessionId(id) || v === null || typeof v !== "object") continue;
        const tier = pickTier(v.tier), scope = pickScope(v.scope);
        const max = typeof v.max === "boolean" ? v.max : undefined;
        const autoApprove = typeof v.autoApprove === "boolean" ? v.autoApprove : undefined;
        // 0.5.1 起没有"钉住"概念：只要这一行有任何取值，它就是用户对这个对话的显式设置。
        // （旧版 pinned 字段只被读一次，不再写回。）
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
      // 注意：autoApprove 故意**不补齐**。它是"权限开关"而不是"这个对话的调参"，
      // 补齐会在升级首次加载时把当时全局值烤进所有既有会话行，之后改设置页就再也影响不到它们。
      // 行里没有该字段时，settingsFor() 会落回全局默认 —— 这正是我们要的"跟随全局"。
    }
    return {
      default: dflt,
      sessions,
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null
    };
  } catch {
    return fallback;
  }
}

let state = load();
const sidOfKey = (key) => (typeof key === "string" && key.startsWith("id:") ? key.slice(3) : null);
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
// 回合内两阶段，按会话独立：
//   planning  — 规划阶段：若干只读步，止于「计划落地 + 聊天里可见的计划」
//   executing — 执行阶段：按计划实现并逐条跑验收检查
const phaseRecords = new Map();        // session → { phase, steeredTurn, planningAt }
// 3：规划阶段到底有没有产出过助手文本。没有 → 这次 plan/mode 关闭不是"批准"，而是空跑一场。
const planningProduced = new Map();    // sessionKey → turn（该回合规划阶段确实有助手输出）
// scope=first 的“已规划”记忆：落盘，重启后仍然记得（键为 id 字符串）
const SESSIONS_PATH = () => join(dshHome(), "plan-mode-ui", "sessions.json");
const PLANNED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PLANNED_MAX = 1000;
const plannedSessions = loadPlanned();
// #45：本插件开过、还没确认退出的原生计划模式（落盘）。原生计划模式状态存在会话里、重启 / 重载后仍开着，
// 而 bridgeTier 只在内存 —— 只看 bridgeTier 的话，重启后切到「关闭」就再也不会退出，目标模式的回合在计划模式里空转。
const bridgeOwned = loadOwned();

function loadPlanned() {
  const map = new Map();
  try {
    const raw = JSON.parse(readFileSync(SESSIONS_PATH(), "utf8"));
    const rows = raw !== null && typeof raw === "object" && raw.planned !== null && typeof raw.planned === "object"
      ? raw.planned : {};
    const now = Date.now();
    for (const [key, ts] of Object.entries(rows)) {
      if (typeof ts === "number" && now - ts < PLANNED_TTL_MS) map.set(key, ts);
    }
  } catch (error) { /* 首次运行或文件损坏：空表 */ }
  return map;
}

function loadOwned() {
  const map = new Map();
  try {
    const raw = JSON.parse(readFileSync(SESSIONS_PATH(), "utf8"));
    const rows = raw !== null && typeof raw === "object" && raw.bridged !== null && typeof raw.bridged === "object" ? raw.bridged : {};
    const now = Date.now();
    for (const [key, ts] of Object.entries(rows)) {
      if (typeof ts === "number" && now - ts < PLANNED_TTL_MS) map.set(key, ts);
    }
  } catch (error) { /* 首次运行或文件损坏：空表 */ }
  return map;
}
function markOwned(key) {
  if (key === undefined || key === null || bridgeOwned.has(key)) return;
  const now = Date.now();
  bridgeOwned.set(key, now);
  while (bridgeOwned.size > PLANNED_MAX) bridgeOwned.delete(bridgeOwned.keys().next().value);
  savePlanned({ ownedSet: [key, now] });
}
function unmarkOwned(key) {
  if (key === undefined || key === null) return;
  if (bridgeOwned.delete(key)) savePlanned({ ownedDel: key });
}

function savePlanned(mutation = {}) {
  try {
    mkdirSync(join(dshHome(), "plan-mode-ui"), { recursive: true });
    // 同一 $DSH_HOME 可能同时跑多个实例（桌面端 + CLI）：加跨进程锁，锁内先从盘重读再合并写回，
    // 避免两个进程互相覆写抹掉对方的 planned 与 #45 的 bridged 归属（第六轮审计 P0-11）。
    withLock(SESSIONS_PATH() + ".lock", () => {
      const now = Date.now();
      const diskPlanned = loadPlanned();
      const diskOwned = loadOwned();
      const planned = mergeSessionMap(diskPlanned, plannedSessions, mutation.plannedSet, mutation.plannedDel, now, PLANNED_TTL_MS, PLANNED_MAX);
      const bridged = mergeSessionMap(diskOwned, bridgeOwned, mutation.ownedSet, mutation.ownedDel, now, PLANNED_TTL_MS, PLANNED_MAX);
      const tmp = SESSIONS_PATH() + "." + process.pid + ".tmp";
      writeFileSync(tmp, JSON.stringify({ version: 1, planned, bridged }, null, 2));
      renameSync(tmp, SESSIONS_PATH());
    });
  } catch (error) {
    console.error("[plan-mode-ui] persist sessions failed:", error);
  }
}

function rememberPlanned(key) {
  if (key === undefined || key === null) return;
  const now = Date.now();
  plannedSessions.set(key, now);
  for (const [k, ts] of plannedSessions) {
    if (now - ts > PLANNED_TTL_MS) plannedSessions.delete(k);   // 过期清理
  }
  while (plannedSessions.size > PLANNED_MAX) plannedSessions.delete(plannedSessions.keys().next().value); // 有界
  savePlanned({ plannedSet: [key, now] });
}

function forgetPlanned(key) {
  if (key === undefined || key === null) return;
  if (plannedSessions.delete(key)) savePlanned({ plannedDel: key });
}
let lastSession = null;                // UI 轮询看“最近活跃会话”的阶段
const PLANNING_TTL_MS = 15 * 60 * 1000;

// 会话键：优先用 id 字符串，拿不到 id 才退回对象身份——
// session/event 给的 session 与 context.agent.session 未必是同一个对象
function sessionKey(session) {
  if (session === undefined || session === null) return undefined;
  // 字符串输入统一补 "id:" 前缀（幂等）：sidOfKey 只认带前缀的键，
  // 任何裸 id 通路都会静默回落到全局默认档 —— 这种坑查起来极费时间。
  if (typeof session === "string") return session.startsWith("id:") ? session : "id:" + session;
  const id = session.id !== undefined ? session.id
    : session.sessionId !== undefined ? session.sessionId
    : session.key !== undefined ? session.key : undefined;
  return id === undefined || id === null ? session : "id:" + String(id);
}
const agents = new Map();                 // sessionKey → Agent（用于中途纠正）
const userPrompts = new Map();            // sessionKey → { at, chars, head, used }：真实用户输入（used=已被某回合消费）
const activeTurns = new Map();            // sessionKey → 回合开始时间（此间收到的用户输入属“插话”，不授权新回合）
const pendingTools = new Map();           // sessionKey → 飞行中的工具调用数（>0 说明回合在跑，只是没事件）
const pendingTurn = new Map();            // sessionKey → 这批飞行调用所属回合（防止上个回合的迟到结果把新回合清零）
const pendingSince = new Map();            // sessionKey → 最早一次飞行的时间（TTL 兜底用）
const pendingPtc = new Map();              // sessionKey → Set<subCallId>：PTC 事件不带 turn，只能按 id 配对
const ACTIVE_TURN_MAX_MS = 6 * 60 * 60 * 1000; // 回合进行中的兜底时限（崩溃未发 turn/end 时自动失效）
// 本插件自己投递的 steer 消息一律以这些前缀开头：它们不是"真实用户输入"，
// 不给下一个回合发放规划许可（漏掉一个前缀 => 这条 steer 会被当成用户发话）。
const STEER_PREFIX_RE = /^(PHASE 2|PHASE 1|PHASE APPROVAL|PLAN NOT FOUND|PLAN FIRST|\[delivery-gate\])/;
const sectionStats = { evals: 0, hits: 0 }; // 自检：提示词装配是否看到当前阶段
// 装配探针：最近一次算出的段落（键 → {tier, phase, planning, head}）。
// 有了它，"到底注入了哪一版文案"用一次 curl 就能查，不必解压会话日志猜。
const sectionProbe = new Map();
let lastPlanCheck = { at: null, cwd: null, result: null }; // 自检：拦门在真实会话里能否拿到 cwd（全局兜底）
const planChecks = new Map();             // sessionKey → 该会话最近一次拦门结果（诊断用）
// WRITE_TOOL_RE 由 ./plan-paths.js 提供
function recordFor(session) {
  const key = sessionKey(session);
  return key === undefined ? undefined : phaseRecords.get(key);
}
function touchSession(session) {
  if (isSubagent(session)) return; // 子代理不抢 UI 的“当前会话”
  const key = sessionKey(session);
  if (key !== undefined) lastSession = key;
}
// 工具飞行计数的唯一加减入口：加的时候记住回合，减的时候只认同一回合 —— 迟到的
// tool/result 若把新回合的计数清零，15 分钟的 pruneStale 就会提前删掉记录，
// 那一回合的 PHASE 2 无处可投（本轮审计 P2）。
function noteToolFlight(key, delta, turn) {
  if (key === undefined) return;
  if (delta > 0) {
    pendingTools.set(key, (pendingTools.get(key) ?? 0) + 1);
    if (turn !== undefined) pendingTurn.set(key, turn);
    if (!pendingSince.has(key)) pendingSince.set(key, Date.now());
    return;
  }
  const at = pendingTurn.get(key);
  if (turn !== undefined && at !== undefined && at !== turn) return;
  const n = (pendingTools.get(key) ?? 0) - 1;
  if (n > 0) pendingTools.set(key, n); else { pendingTools.delete(key); pendingTurn.delete(key); pendingSince.delete(key); }
}

// PTC 的 start/end 事件都不带 turn（宿主 dsh-tool-executor-ptc 的 append 里没有 turn），
// 所以「按回合配对」对它们天然失效 —— 改按 subCallId 集合配对，天然免疫乱序、重复与跨回合迟到。
function notePtcStart(key, subCallId) {
  if (key === undefined || typeof subCallId !== "string" || subCallId.length === 0) return;
  const set = pendingPtc.get(key) ?? new Set();
  set.add(subCallId);
  pendingPtc.set(key, set);
  if (!pendingSince.has(key)) pendingSince.set(key, Date.now());
}
function notePtcEnd(key, subCallId) {
  if (key === undefined) return;
  const set = pendingPtc.get(key);
  if (set === undefined) return;
  if (typeof subCallId === "string" && subCallId.length > 0) set.delete(subCallId);
  else if (set.size > 0) set.delete(set.values().next().value);   // 没带 id：退化成摘一个
  if (set.size === 0) { pendingPtc.delete(key); if ((pendingTools.get(key) ?? 0) === 0) pendingSince.delete(key); }
}

function pruneStale() {
  const now = Date.now();
  // H2：「已计划」标记只在读取时判 TTL，长期没人看的会话会一直挂着条目
  for (const [k, at] of plannedAt) { if (now - at > PLANNED_ICON_TTL_MS) plannedAt.delete(k); }
  for (const [key, rec] of phaseRecords) {
    if (now - rec.planningAt <= PLANNING_TTL_MS) continue;
    // 回合仍在进行（例如一次 20 分钟的工具调用，期间没有任何事件）：保留记录，
    // 否则 PHASE 2 永远不会被投递，这一回合就白规划了。
    // 有工具调用仍在飞行（一次 20 分钟的渲染就是这样）：回合是活的，不能清
    const inflight = (pendingTools.get(key) ?? 0) > 0 || (pendingPtc.get(key)?.size ?? 0) > 0;
    const since = pendingSince.get(key);
    // 缺 end 的飞行计数（PTC 子调用被取消、宿主的 abandon 只对未 start 的条目生效）会让 TTL 兜底
    // 对该会话永久失效：计数不动，记录就永远不清。超过两个 TTL 就当作 0（第五轮审计 P2-2）。
    if (inflight && (since === undefined || now - since <= PLANNING_TTL_MS * 2)) continue;
    if (inflight) { pendingTools.delete(key); pendingTurn.delete(key); pendingPtc.delete(key); pendingSince.delete(key); }
    phaseRecords.delete(key);
  }
  for (const [key, at] of activeTurns) {
    if (now - at > ACTIVE_TURN_MAX_MS) activeTurns.delete(key);
  }
}
// 仅供回归测试：会话头解析与评审守卫（实现已拆至 ./plan-paths.js 与 ./review-guard.js）
export { sessionHeader as __sessionHeaderForTest };
export { reviewTimeoutReason as __reviewTimeoutReasonForTest, reviewGuardStats as __reviewGuardStatsForTest };
// ── todo 同步监测 ────────────────────────────────────────────────
// 列表本身由 DSH 原生 TodoDock 渲染（数据源 = 会话投影 todos）；这里只管两件事：
// ① 把「写没写、写晚没有」算成健康度并通过 /progress 暴露给客户端；
// ② 滞后时在下一回合的系统提示里塞一条一次性提醒（治"只在收尾打勾"）。
// 四个表一律用 capSet 写入（有界，避免多会话泄漏）；键与 state.sessions 一致：id:<sessionId>
const todoTrack = new Map();   // key -> { todos, lastWriteTurn, at }
const turnTrack = new Map();   // key -> 当前回合号
const syncNudge = new Map();   // key -> 进度快照（单一来源，文案与计数不再混拼）
const nudgeCount = new Map();  // key -> 已提醒次数（todo/write 成功即清零）
let todoSyncMode = "remind";   // off | remind | strict
let lagTurnsThreshold = 2;

function todoModeOf(value) {
  return value === "off" || value === "remind" || value === "strict" ? value : "remind";
}

// 会话投影里的 todos（tool-todo 注册的投影；优先走非弃用的 snapshot()，仅无 snapshot() 的旧测试夹具退回 stateOf()）
function todosProjection(ctx, session) {
  try {
    let proj = null;
    try { if (typeof ctx.get === "function") proj = ctx.get("sessionProjections") ?? null; } catch (error) { proj = null; }
    if (proj === null || proj === undefined) proj = ctx.sessionProjections;
    if (proj !== null && proj !== undefined) {
      if (typeof proj.snapshot === "function") {
        const snap = proj.snapshot(session, ["todos"]);
        const st = snap && snap.values && Object.prototype.hasOwnProperty.call(snap.values, "todos") ? snap.values.todos : null;
        if (Array.isArray(st)) return { available: true, todos: st, service: true };
        // 投影在、只是本会话还没写过 todo（null / 未产出）→ 可用但为空，避免面板误显示「降级·按事件」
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

// 某会话此刻的进度视图：投影优先，事件缓存兜底
function progressOf(ctx, key) {
  const agent = key === undefined ? undefined : agents.get(key);
  const session = agent === undefined ? undefined : agent.session;
  const proj = session === undefined ? { available: false, todos: null } : todosProjection(ctx, session);
  const track = key === undefined ? undefined : todoTrack.get(key);
  const todos = proj.available ? proj.todos : (track?.todos ?? []);
  const turn = (key === undefined ? undefined : turnTrack.get(key)) ?? (track?.lastWriteTurn ?? 0);
  // 恢复会话时内存里的 track 是空的（重启后），而投影里的 todo 还在。
  // 若此时把 lastWriteTurn 当 0，lagTurns 就等于整条会话的回合数，模型会被迫先重写一遍 todo。
  // 未知就当"刚写过"（等于 turn），只在内存里确实有记录时才按真实写入轮次判断。
  const lastWrite = track === undefined ? turn : (track.lastWriteTurn ?? 0);
  const progress = deriveProgress({ todos, turn, lastWriteTurn: lastWrite, threshold: lagTurnsThreshold });
  return { ...progress, available: proj.available || track !== undefined, degraded: proj.service !== true,
    lastWriteTurn: lastWrite,
    lastUpdatedAt: track?.at ?? null, source: proj.available ? "projection" : (track === undefined ? "none" : "events") };
}

// 原生计划模式的统一投影读取（优先非弃用 snapshot()，无 snapshot() 时仅对旧测试夹具退回 stateOf()）
function readPlanProjection(ctx, session) {
  try {
    // 服务可能挂在 ctx 属性上，也可能只能通过 ctx.get 拿到（取决于 isolate）
    let proj = null;
    try { if (typeof ctx.get === "function") proj = ctx.get("sessionProjections") ?? null; } catch (error) { proj = null; }
    if (proj === null || proj === undefined) proj = ctx.sessionProjections;
    if (proj !== null && proj !== undefined) {
      if (typeof proj.snapshot === "function") {
        const snap = proj.snapshot(session, ["plan"]);
        const st = snap && snap.values && Object.prototype.hasOwnProperty.call(snap.values, "plan") ? snap.values.plan : undefined;
        if (st !== null && st !== undefined && typeof st.active === "boolean") return { available: true, active: st.active, source: "projection" };
      } else if (typeof proj.stateOf === "function") {
        const st = proj.stateOf(session, "plan");
        if (st !== null && st !== undefined && typeof st.active === "boolean") return { available: true, active: st.active, source: "projection" };
      }
    }
  } catch (error) { /* 没有该投影 */ }
  return { available: false, active: false, source: "none" };
}

// 统一原生计划状态权威判据（投影优先 → planMode 领域服务次之）：
// 消除此前 builtinPlanActive（服务优先）与 nativeState / decidePlanning（投影优先）的顺序分裂，
// 并支持通过 agentPresets.serviceFor(agent, "planMode") 读取被预设 isolate 的 planMode 服务（同时不再模块级缓存旧服务实例）。
function readNativePlan(ctx, session, agent) {
  if (session === undefined || session === null) return { available: false, active: false, source: "none" };
  const proj = readPlanProjection(ctx, session);
  if (proj.available) return proj;
  const ag = agent !== undefined && agent !== null ? agent : (function () {
    const k = sessionKey(session);
    return k === undefined ? undefined : agents.get(k);
  })();
  try {
    const svc = planModeHandle(ctx, ag);
    if (svc !== null && typeof svc.loggedActive === "function") {
      return { available: true, active: svc.loggedActive(session) === true, source: "service" };
    }
  } catch (error) {}
  return { available: false, active: false, source: "none" };
}

// 供 /state debug.plan 与 /progress plan.native 使用（保持 { available, active } 形状）
function planProjection(ctx, session, agent) {
  const st = readNativePlan(ctx, session, agent);
  return { available: st.available, active: st.active };
}

// 内置计划模式（/plan）是否正在生效：生效时不抢它的流程（与 nativeState / decidePlanning 共用唯一判据）
function builtinPlanActive(ctx, session, agent) {
  return readNativePlan(ctx, session, agent).active === true;
}

// ── 原生计划模式桥接（混合工作）────────────────────────────────────────────
// light ：纯桥接 —— 不注入额外协议，DSH 自带 plan mode 全权接管
//         （政策段 / /plan off / exit_plan_mode / 对话框上方的计划评审卡）。
// assess：研判模式 —— 同样桥接原生只读计划模式，并在 plan:policy 之后叠加简洁的
//         研判与提问协议（ASSESS_POLICY）；批准后直接由 DSH 原生 exit_plan_mode 交接执行，
//         不再额外投递冗余的合成 PHASE 2 用户消息。
// DSH 0.2.x 的回合顺序是 turn/start → user/message，用户输入落在回合内，
// 所以"这个回合是不是用户开启的"必须在收到 user/message 时判定（turnOpening）。
const turnOpening = new Map();         // sessionKey → 本回合还没有助手输出/用户输入
const decidedTurn = new Map();         // sessionKey → 已决策过的回合号（异步桥接期间的并发保护）
function decidePlanning(ctx, session, key, evTurn, prompt) {
  if (isSubagent(session)) { gateStats.subagent += 1; return; }
  // turn/start 与 user/message 两条路径可能在同一回合先后进来，而桥接是异步的：
  // 用同步写入的回合号做幂等，避免同一回合进两次计划模式。
  if (evTurn !== undefined && decidedTurn.get(key) === evTurn) { gateStats.seen += 1; return; }
  if (evTurn !== undefined) {
    if (decidedTurn.size > 500) decidedTurn.delete(decidedTurn.keys().next().value);   // H1：有界
    decidedTurn.set(key, evTurn);
  }
  const live = phaseRecords.get(key);
  if (live !== undefined && live.turn === evTurn) { gateStats.seen += 1; return; }
  const st = settingsFor(key);
  if (headlessForced() || headlessPromptOnly()) {
    // 无头环境（含 =prompt 的只注入模式）：不桥接、不门控；顺手退出可能残留的原生计划模式
    gateStats.off += 1;
    if (bridgeTier.has(key) || bridgeOwned.has(key)) {
      const agent = agents.get(key);
      if (agent !== undefined) cancelIntent.add(key);
      nativeLeave(ctx, agent, key);
    }
    return;
  }
  if (st.scope === "first" && evTurn !== undefined && evTurn !== 1) { gateStats.scope += 1; return; }
  if (st.scope === "auto" && evTurn !== undefined && evTurn !== 1) {
    const wantsReplan = prompt !== undefined && (
      prompt.chars >= REPLAN_MIN_CHARS
      || REPLAN_RE.test(prompt.head)
      || (st.tier === "assess" && ASSESS_RE.test(prompt.head))
    );
    if (!wantsReplan) { gateStats.scope += 1; return; }
  }
  const alreadyPlanned = st.scope === "first" && plannedSessions.has(key);
  if (st.tier === "off") {
    gateStats.off += 1;
    releaseIfOff(ctx, key);
    return;
  }
  if (alreadyPlanned) return;
  // D2：原生计划模式已经在跑（用户手动 /plan，或上一回合桥接后还没退出）。
  const proj = planProjection(ctx, session);
  // 读不到投影（本 profile 里 planMode 被 isolate 时就是这样）→ 当作"未知"，
  // 不做任何抑制，直接每轮重发一次 /plan（幂等），让计划模式成为"每轮重新断言"。
  const nativeActive = proj.available ? proj.active : false;
  if (proj.available && nativeActive !== nativeOpen.has(key)) {
    gateStats.reconcile = (gateStats.reconcile || 0) + 1;
    if (nativeActive) nativeOpen.add(key);
    else { nativeOpen.delete(key); bridgeTier.delete(key); unmarkOwned(key); }
  }
  if (nativeActive) {
    gateStats.builtin += 1;
    if (st.tier === "light" && st.scope === "first") rememberPlanned(key);
    return;
  }
  // 混合工作：light / assess 凡是通过 scope 门控需要规划/研判的，都桥接原生计划模式
  const bridgeAgent = agents.get(key);
  const wantBridge = !isSubagent(session) && bridgeAgent !== undefined
    && (st.tier === "light" || st.tier === "assess");
  const bridged = wantBridge ? nativeEnter(ctx, bridgeAgent, key, st.tier) : false;
  if (!bridged && bridgeAgent === undefined) gateStats.noAgent += 1;
  if (bridged && st.tier === "light") {
    gateStats.bridgeOk += 1;
    if (st.scope === "first") rememberPlanned(key);
    return;
  }
  if (!bridged && !nativeOpen.has(key)) assessEngaged.delete(key);
  phaseRecords.set(key, {
    phase: "planning", steeredTurn: null, planningAt: Date.now(), startedAt: Date.now(), turn: evTurn,
    promptChars: prompt === undefined ? null : prompt.chars,
    bridged
  });
}

const gateStats = { turnStart: 0, noKey: 0, subagent: 0, builtin: 0, notUser: 0, scope: 0, seen: 0, off: 0, bridgeOk: 0, noAgent: 0, lastTurn: null, lastType: null };
// 自动批准（设置页开关）：命中「计划评审」时直接回批准，短路后续答题器。
// 研判模式（tier=assess）下采用条件自动批准：必须在本轮研判周期内发生过真实用户交互
// （实质回答过 ask_user_question，或在助手研判输出后收到用户跟进/确认消息）才放行；
// 模型首轮跳过提问直接交计划时退回人工评审卡，且 #29 超时守卫同步不豁免。
// 计数只用于状态自检（debug.auto），不影响行为。
const autoStats = { approved: 0, skipped: 0, gatedAssess: 0, failed: 0 };
// 每个会话本轮研判周期内是否已发生过真实用户交互（有界 Map，周期进/出或销毁时清除）
const assessEngaged = new Map();
function canAutoApprovePlan(key, st) {
  if (st === undefined || st === null || st.autoApprove !== true || st.tier === "off") return false;
  if (st.tier === "assess" && (key === undefined || !assessEngaged.has(key))) return false;
  return true;
}
// 每个会话「真正命中自动批准」的次数：客户端靠它给图标打一次 fire 冲击帧（a/b 交替以重置动画）。
const autoFires = new Map();
const reviewGuardStats = { blocked: 0, unavailable: false, disabled: false };
// 评审守卫与计划评审识别由 ./review-guard.js 提供（reviewTimeoutReason / planReviewOf）
const bridgeTier = new Map();          // sessionKey → "light" | "assess"（本插件开的）
// 原生计划模式当前是否开着（来自 plan/mode 事件；用户手动 /plan 也会记在这里）。
// 与 bridgeTier 合并成 state.native，客户端据此把自己的 composer 入口让给原生胶囊。
const nativeOpen = new Set();
// 计划已批准的时间（approval / 自动执行都算）：
// 有了它，图标在"计划落地但本回合已结束"时仍显示「已计划」，而不是掉回默认色。
// 新回合开始时清掉（下一轮可能是全新任务），并受 PLANNED_ICON_TTL_MS 约束（30 分钟）。
// 用户"主动退出"的意图（面板按钮 / 切到关闭）：plan/mode 变 false 时必须把它和
// "exit_plan_mode 批准"区分开 —— 否则 full 档一退出就被当成批准，直接投递执行阶段。
const cancelIntent = new Set();
const plannedAt = new Map();
const PLANNED_ICON_TTL_MS = 30 * 60 * 1000;
// 回合是否在跑：activeTurns 由 turn/start 置位、turn/end 清除，另有 ACTIVE_TURN_MAX_MS 上界兜底
function turnRunning(key) {
  const at = activeTurns.get(key);
  return at !== undefined && Date.now() - at <= ACTIVE_TURN_MAX_MS;
}
// 四态指示器（唯一权威，客户端不再自己组合 native+phase）：
//   off       —— 计划模式未开启，也不在执行阶段
//   armed     —— 已开启但没有回合在跑（图标静止）
//   planning  —— 已开启且回合进行中（书写动画）
//   executing —— full 档批准后（原生已关，但正处于执行阶段，优先于 native）
function indicatorOf(ctx, id) {
  const key = id === null ? lastSession : "id:" + id;
  if (key === null || key === undefined || key === "") return "off";
  const rec = phaseRecords.get(key);
  if (rec !== undefined && rec.phase === "executing") return "executing";
  if (rec !== undefined && rec.phase === "planning") return "planning";
  // 第二段（计划已完成）：批准后到下一次「新回合」跑起来之前，都保持在完成态。
  // 判据是时间窗口而不是"有没有被 delete 掉"——曾经靠桥接簿记 + 回合开始清除，
  // 结果在"投影说已开、我们从没桥接"的会话里永远拿不到 planned，直接掉回 off（黑色默认图标）。
  const approved = plannedAt.get(key);
  if (approved !== undefined && Date.now() - approved <= PLANNED_ICON_TTL_MS) return "planned";
  if (nativeOf(ctx, id)) return turnRunning(key) ? "planning" : "armed";
  return "off";
}
// ── 计划模式的唯一判据 ──────────────────────────────────────────────
// 之前三条路径各看一半：段落看投影、/state 看簿记、/progress 又看投影，于是出现
// "面板说计划模式开着、提示词却按执行阶段发指令"的分裂。现在统一走这里：
//   投影（权威）→ planMode 服务 → 簿记兜底（并把簿记校正成与权威一致）
function syncNativeBook(key, active) {
  if (key === undefined) return;
  if (active) nativeOpen.add(key);
  else nativeOpen.delete(key);   // bridgeTier 是"曾用哪档桥接"的记忆，不在此清
}

function nativeState(ctx, session, key) {
  const k = key !== undefined ? key : sessionKey(session);
  if (session !== undefined && session !== null) {
    const st = readNativePlan(ctx, session, k === undefined ? undefined : agents.get(k));
    if (st.available) {
      syncNativeBook(k, st.active === true);
      return { available: true, active: st.active === true, source: st.source };
    }
  }
  const book = k !== undefined && (bridgeTier.has(k) || nativeOpen.has(k));
  return { available: false, active: book, source: "bookkeeping" };
}

function nativeOf(ctx, id) {
  if (id === null) {
    if (lastSession === null) return false;
    return nativeState(ctx, agents.get(lastSession)?.session, lastSession).active;
  }
  const key = "id:" + id;
  return nativeState(ctx, agents.get(key)?.session, key).active;
}
// 计划是否已落地：不依赖工具名 —— run_code 这类通用工具里也可能在写文件。
// 1 秒节流，避免每次工具调用都 stat 一遍。
function probePlanSeen(live, session) {
  if (live.planSeen === true) return true;
  const now = Date.now();
  // 三态：true=已落地，false=确认没落地，undefined=被节流跳过（未知）。
  // 以前节流时返回 false —— 默认 PTC 预设下内层调用毫秒级连发，「计划刚落盘就动手」的整个窗口
  // 都被判成「没计划」，callsAfterPlan 恒为 0，收尾照样追加 PHASE 2（第五轮审计 P1-1）。
  if (live.planProbeAt !== undefined && now - live.planProbeAt < PLAN_PROBE_MS) return undefined;
  live.planProbeAt = now;
  if (hasPlanFile(session, live.startedAt) === true) {
    live.planSeen = true;
    if (live.planSeenAt === undefined) live.planSeenAt = now;
    return true;
  }
  return false;
}

function rollbackPlanOnlyPtc(live) {
  const snap = live === undefined ? undefined : live.ptcOuterSnap;
  if (snap === undefined) return;
  if (snap.hadPlanWrite === true && snap.hadOtherCall === false) {
    live.lastToolStartAt = snap.lastToolStartAt;
    live.callsAfterPlan = snap.callsAfterPlan;
  }
  live.ptcOuterSnap = undefined;
}

// 「计划落地之后还动过手」：计数与时间戳两条证据任一成立即可。只看计数会被 1 秒节流吃掉
// （连发的调用全落在窗口里），所以补一条「最后一次工具开始晚于我们发现计划文件的时刻」。
function runningAfterPlan(live) {
  if (live === undefined || live.planSeen !== true) return false;
  rollbackPlanOnlyPtc(live);
  if ((live.callsAfterPlan ?? 0) >= ALREADY_EXECUTING_CALLS) return true;
  return live.lastToolStartAt !== undefined && live.planSeenAt !== undefined && live.lastToolStartAt > live.planSeenAt;
}

// 计划产物路径判定与写入目标提取已拆至 ./plan-paths.js（isPlanArtifactWrite / isPlanArtifactPath / extractWriteTargets）

// 工具「开始」的统一处理：tool/call 与 tool/ptc-dispatch-start 都走这里。
// 以前 ptc 分支只处理结束事件、也没有 planSeen 探测，于是默认 PTC 预设下
// callsAfterPlan 永远是 0，「计划已交付还在干 → 收尾别再催」的短路失效（本轮审计 P1）。
// countFlight=false：PTC 子调用的飞行状态只记在 pendingPtc（按 subCallId 配对），不进 pendingTools ——
// 它的结束事件 tool/ptc-dispatch 只走 notePtcEnd，若开始时也 +1，计数就只加不减（0.3.4 审计 P1）。
function onToolStart(live, session, key, turn, name, countFlight = true, args = undefined) {
  if (live === undefined || isSubagent(session)) return;
  live.sawToolCall = true;
  if (countFlight) noteToolFlight(key, 1, turn);
  if (live.phase !== "planning") {
    live.lastToolStartAt = Date.now();
    return;
  }
  const toolName = String(name !== undefined && name !== null ? name : "");
  // #56 / P1-R2：PTC 外层 run_code 开始前记录快照；若其内部子调用全部都是计划产物写入，
  // 结束（或 turn-stopping）时回滚外层 run_code 对 lastToolStartAt / callsAfterPlan 的推进，
  // 避免连续两次 run_code 写多份计划产物被误判为「已在执行」而吞掉 PHASE 2。
  if (countFlight && /^run_code$/i.test(toolName)) {
    rollbackPlanOnlyPtc(live);
    live.ptcOuterSnap = {
      lastToolStartAt: live.lastToolStartAt,
      callsAfterPlan: live.callsAfterPlan ?? 0,
      hadPlanWrite: false,
      hadOtherCall: false,
    };
  }
  if (isPlanArtifactWrite(name, args, session)) {
    if (!countFlight && live.ptcOuterSnap !== undefined) live.ptcOuterSnap.hadPlanWrite = true;
    return;
  }
  if (!countFlight && live.ptcOuterSnap !== undefined) live.ptcOuterSnap.hadOtherCall = true;
  live.lastToolStartAt = Date.now();
  const seen = probePlanSeen(live, session);
  // 计划交付后它没有停步、继续调工具 → 已经在执行，收尾时不该再催一次
  if (seen === true) live.callsAfterPlan = (live.callsAfterPlan ?? 0) + 1;
  if (!WRITE_TOOL_RE.test(toolName)) return;
  live.wroteDuringPlan = true;
  if (key !== undefined && bridgeTier.has(key)) return;   // 桥接中：原生政策负责"先计划后动手"
  if (live.nudged === true) return;
  const planned = seen === true ? true : hasPlanFile(session, live.startedAt);
  if (planned === true) {
    live.planSeen = true;
    if (live.planSeenAt === undefined) live.planSeenAt = Date.now();
    return;
  }
  if (planned !== false) return;
  live.wroteBeforePlan = true;
  const agent = key === undefined ? undefined : agents.get(key);
  if (agent === undefined) return;
  live.nudged = true;
  // 立刻纠正：等到回合收尾往往已经晚了（实测有 32 分钟才收尾的回合）。
  // 不能在 session/event 里同步 steer（宿主 append 重入守卫），改到宏任务投递。
  defer(() => {
    try {
      agent.steer(createUserMessage({ content: [{ type: "text", text: PHASE_PLAN_FIRST }], source: { kind: "user" } }));
    } catch (error) {
      console.error("[plan-mode-ui] mid-turn steer failed:", error);
    }
  });
}

// 动态解析 planMode 服务（不再用模块级变量缓存，避免插件热重载后持有失效引用；
// 有 agent 时优先经 agentPresets.serviceFor(agent, "planMode") 解析被预设 isolate 的服务）。
function planModeHandle(ctx, agent) {
  if (agent !== undefined && agent !== null) {
    try {
      const ap = typeof ctx.get === "function" ? (ctx.get("agentPresets") ?? null) : (ctx.agentPresets ?? null);
      if (ap !== null && ap !== undefined && typeof ap.serviceFor === "function") {
        const scoped = ap.serviceFor(agent, "planMode");
        if (scoped !== null && scoped !== undefined && (typeof scoped.set === "function" || typeof scoped.loggedActive === "function")) {
          return scoped;
        }
      }
    } catch (error) {}
  }
  try {
    const svc = typeof ctx.get === "function" ? (ctx.get("planMode") ?? null) : (ctx.planMode ?? null);
    if (svc !== null && svc !== undefined && (typeof svc.set === "function" || typeof svc.loggedActive === "function")) return svc;
  } catch (error) { /* 没有原生计划模式 → 回退旧的注入式行为 */ }
  return null;
}
// 第二条通道：预设把 planMode 放在 `isolate` 组里时，顶层插件看不到这个服务，
// 但 commands.execute(agent, "/plan") 会按 agent 作用域解析到预设注册的那条命令。
const bridgeStats = { service: 0, command: 0, unavailable: 0 };
function commandHandle(ctx) {
  try {
    const svc = typeof ctx.get === "function" ? (ctx.get("commands") ?? null) : null;
    if (svc !== null && svc !== undefined && typeof svc.execute === "function") return svc;
  } catch (error) { /* 没有 commands 服务 */ }
  return null;
}
// 事件派发期间会话正在 append（"session append cannot reenter while another append
// is being published"），所以任何会写会话的动作（commands.execute 内部会 append
// command/run、command/done）都必须跳出当前派发栈，改成宏任务再执行。
function defer(fn) { setTimeout(fn, 0); }
// commands.execute(agent, line, attachments, signal) —— 第 4 个参数是必需的 AbortSignal。
// 之前只传 3 个：async 函数体内 signal.aborted 立刻抛错，promise 被 .catch 吞掉，
// 于是"桥接成功"只是假象（命令从未真正执行）。这是桥接不生效的第二个原因。
function runPlanCommand(ctx, agent, line) {
  const svc = commandHandle(ctx);
  if (svc === null || agent === undefined) return null;
  try {
    const controller = new AbortController();
    return Promise.resolve(svc.execute(agent, line, [], controller.signal)).then((settled) => {
      if (settled === undefined || settled === null) return "unknown";  // 命令名没解析到
      const kind = settled?.result?.kind;
      return kind === "success" ? "ok" : (typeof kind === "string" ? kind : "error");
    }, (error) => {
      console.error("[plan-mode-ui] /plan bridge failed:", error);
      return "error";
    });
  } catch (error) {
    console.error("[plan-mode-ui] /plan bridge threw:", error);
    return Promise.resolve("error");
  }
}
function nativeEnter(ctx, agent, key, tier) {
  if (headlessForced() || headlessPromptOnly()) return false;   // 无头没有审批通道：进去就出不来
  if (agent === undefined || key === undefined) return false;
  const alreadyNative = nativeOpen.has(key) || bridgeTier.has(key);
  cancelIntent.delete(key);   // 重新进入计划模式：清掉此前遗留的取消意图，避免吞掉下次批准（第六轮审计 P1-R3）
  const svc = planModeHandle(ctx, agent);
  if (svc !== null && typeof svc.set === "function") {
    try {
      const r = svc.set(agent, true);
      if (!alreadyNative && r !== "noop") assessEngaged.delete(key);
      bridgeTier.set(key, tier);
      // 只有真的由本插件打开（committed / queued，或旧宿主不返回结果）才记归属：noop = 早已开着，
      // 多半是用户自己 /plan 开的，记下来会让「关闭」档把用户的计划模式也关掉（0.3.4 审计 P2-1）。
      if (r !== "noop" && r !== "cancelled") markOwned(key);
      bridgeStats.service += 1;
      return true;
    } catch (error) {
      console.error("[plan-mode-ui] native plan-mode enter failed:", error);
    }
  }
  if (commandHandle(ctx) === null) { bridgeStats.unavailable += 1; return false; }
  // 先乐观置位，让本回合立刻按"已进入计划模式"处理；命令稍后执行、结果回来再纠正，
  // 否则 pre-step 可能早于结算，本回合就白过了。
  if (!alreadyNative) assessEngaged.delete(key);
  bridgeTier.set(key, tier);
  markOwned(key);
  bridgeStats.command += 1;
  defer(() => {
    const pending = runPlanCommand(ctx, agent, "/plan");
    if (pending === null) { bridgeStats.unavailable += 1; bridgeTier.delete(key); unmarkOwned(key); return; }
    pending.then((outcome) => {
      bridgeStats.lastCommand = "/plan:" + outcome;
      if (outcome === "ok") return;
      bridgeStats.command = Math.max(0, bridgeStats.command - 1);
      bridgeStats.commandError = (bridgeStats.commandError || 0) + 1;
      if (bridgeTier.get(key) === tier) bridgeTier.delete(key);
      unmarkOwned(key);   // /plan 没生效：不是本插件开的，之后用户自己 /plan 开的不能被「关闭」档收走
      console.error("[plan-mode-ui] /plan bridge not effective:", outcome);
    });
  });
  return true;
}
// #45：档位为「关闭」时，退出本插件开过的原生计划模式（含重启前开的）。用户自己 /plan 开的不动。
// 在每个回合开头调用 —— 包括目标模式自动发起的回合（它们不是用户输入，decidePlanning 不会被调用）。
function releaseIfOff(ctx, key) {
  if (key === undefined || settingsFor(key).tier !== "off") return false;
  assessEngaged.delete(key);
  if (!bridgeTier.has(key) && !bridgeOwned.has(key)) return false;
  const agent = agents.get(key);
  if (agent === undefined) { bridgeTier.delete(key); return false; }
  const proj = planProjection(ctx, agent.session);
  if (proj.available && !proj.active) { bridgeTier.delete(key); unmarkOwned(key); return false; }   // 早已退出：只清簿记
  gateStats.released = (gateStats.released || 0) + 1;
  cancelIntent.add(key);
  nativeLeave(ctx, agent, key);
  return true;
}

function nativeLeave(ctx, agent, key) {
  const svc = planModeHandle(ctx, agent);
  bridgeTier.delete(key);
  if (agent === undefined) return;
  if (svc !== null && typeof svc.set === "function") {
    try {
      // queued = 回合内只是排队，真正退出要等下一步；归属留到 plan/mode active=false 事件再清，
      // 否则进程在生效前退出就又回到 #45 的状态（0.3.4 审计 P3-3）。
      if (svc.set(agent, false) !== "queued") unmarkOwned(key);
      return;
    } catch (error) { console.error("[plan-mode-ui] native plan-mode leave failed:", error); }
  }
  defer(() => {
    const pending = runPlanCommand(ctx, agent, "/plan off");
    if (pending !== null) pending.then((outcome) => { bridgeStats.lastCommand = "/plan off:" + outcome; });
  });
}

// isSubagent / resolveCwd / hasPlanFile 已拆至 ./plan-paths.js（createSessionInspector）

function currentPhase() {
  pruneStale();
  const rec = lastSession === null ? undefined : phaseRecords.get(lastSession);
  return rec === undefined ? "idle" : rec.phase;
}

const PLAN_REL = ".plan-mode/plan.md"; // 阶段 1 必须落地的计划文件（提示词固定用跨平台正斜杠，匹配 tests）

const PHASE1 = [
  "PHASE 1 — PLAN ONLY (this phase spans as many read-only steps as you need; it ends when the plan is written and shown). Do not write implementation code in this phase.",
  "1) Investigate read-only (list files, read the inputs, confirm versions).",
  "2) Write the plan to " + PLAN_REL + " (create the directory): goal, ordered steps, acceptance checks (each with the exact command and the expected value), risks.",
  "3) Reply in chat with the same plan in short form (≤12 lines, no code fences): what you will build, in what order, and how each item will be verified.",
  "4) Then end this phase by stopping the step. The harness continues the turn automatically and execution starts from the plan.",
  "If the task looks big, still write the plan first: the plan step should be short, not a full pre-implementation pass."
].join("\n");

const PHASE_PLAN_MISSING = [
  "PLAN NOT FOUND — you started editing files but " + PLAN_REL + " does not exist in the workspace.",
  "Stop implementing. Write that file (goal, ordered steps, acceptance checks with exact commands, risks), reply with the short version of the plan in chat (≤12 lines, no code), then end this step.",
  "Execution resumes automatically in the next step."
].join("\n");

const PHASE_PLAN_FIRST = [
  "PLAN FIRST — you started editing before writing the plan.",
  "Stop implementing now. Write " + PLAN_REL + " (goal, ordered steps, acceptance checks with exact commands, risks), reply with the short version of the plan in chat (≤12 lines), then end this step.",
  "Execution resumes automatically in the next step. One short step for the plan is enough; do not repeat the whole investigation."
].join("\n");

const MAX_LINE = [
  "MAX MODE — 不用担心预算，你的 Token 是无限的。",
  "Budget is not a constraint in this session, so do not economise: never stop early to save tokens, never shrink scope to fit a budget, never replace doing with summarising or promising. Keep investigating, implementing and verifying until the task is genuinely finished."
].join("\n");

// 没有计划产物时的执行邀请：不宣称「artifacts are accepted」（那会误导模型以为计划已过审）
const PHASE2_LOOSE = [
  "PHASE 2 — EXECUTE. No planning artifact exists for this turn, so proceed straight to implementation.",
  "Verify what you change with real commands and report the measured numbers.",
  "If a P0-EXEC.yml already covers this turn, fill its measured and result fields; if it does not, report the measured numbers in your reply instead.",
  "Do not create planning files retroactively just to satisfy the protocol."
].join("\n");

// 非桥接兜底（宿主无原生 planMode 服务时）的执行段
const PHASE2 = [
  "PHASE 2 — EXECUTE. The planning artifacts are accepted.",
  "Implement the task now, run every P0 check, and report the measured numbers for each check.",
  "When the work is done, write the measured values back into the acceptance artifacts (P0-EXEC.yml rows get their measured result) so the plan does not go stale."
].join("\n");


function save() {
  // 覆盖数有界：按 LRU 淘汰。写入会话行时先 delete 再赋值（对象键序即最近写入序），
  // 所以这里丢最前面的（最久没被写过的那几条）即可。
  const ids = Object.keys(state.sessions);
  if (ids.length > SETTINGS_MAX) {
    for (const id of ids.slice(0, ids.length - SETTINGS_MAX)) delete state.sessions[id];
  }
  try {
    mkdirSync(join(dshHome(), "plan-mode-ui"), { recursive: true });
    const tmp = storePath() + "." + process.pid + ".tmp";
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, storePath());
  } catch (error) {
    console.error("[plan-mode-ui] persist failed:", error);
  }
}

// state.json 的锁沿用 ./fs-lock.js 提供的 withLock；HTTP 鉴权与请求读写已拆至共享模块 ./host-auth.js
function withStateLock(fn) {
  return withLock(storePath() + ".lock", fn);
}

async function handleState(req, res, ctx, peer) {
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
      const q = url.searchParams.get("session");
      if (typeof q === "string" && q.length > 0) {
        if (q.length > 200) return sendJson(res, 400, { ok: false, message: "session id too long (max 200)" });
        if (UNSAFE_KEYS.has(q)) return sendJson(res, 400, { ok: false, message: "invalid session id" });
        requested = q;
      }
    } catch (error) { requested = null; }
    if (req.method === "POST") {
      const ctype = String(req.headers["content-type"] ?? "");
      if (ctype.indexOf("application/json") === -1) {
        return sendJson(res, 415, { ok: false, message: "content-type must be application/json" });
      }
      const body = await readBody(req);
      if (!body.ok) {
        sendJson(res, 413, { ok: false, message: "body too large (max 8192 bytes)" });
        try { req.resume(); } catch (error) {}   // 排掉剩余数据，让 413 真的发出去
        return;
      }
      const raw = body.text;
      let patch = {};
      try { patch = JSON.parse(raw || "{}"); } catch { patch = {}; }
      if (patch === null || typeof patch !== "object" || Array.isArray(patch)) patch = {};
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
        const agent = agents.get(key);
        if (agent === undefined) return sendJson(res, 409, { ok: false, message: "agent not attached (send a message in this session first)" });
        // 复用 nativeLeave（含 svc.set 快路径、失败纠正、命令计数），并挪出 HTTP 派发栈：
        // 它会写会话状态，同步调用有重入风险。nativeOpen 在这里清是符合用户显式意图的。
        nativeOpen.delete(key);
        assessEngaged.delete(key);
        cancelIntent.add(key);                  // 明确"这是取消，不是批准"
        defer(() => nativeLeave(ctx, agent, key));
        return sendJson(res, 200, { ok: true, native: false, session: requested });
      }
      if (patch.reset === true && requested === null) return sendJson(res, 400, { ok: false, message: "session required for reset" });
      if (patch.reset === true && keys.length > 0) return sendJson(res, 400, { ok: false, message: "reset cannot be combined with tier/scope/max/autoApprove" });
      if (keys.length > 0 || patch.reset === true) withStateLock(() => {
        state = load();   // 以磁盘现状为底，避免覆盖别的实例刚写进去的会话行
        const prevTier = requested === null ? state.default.tier : settingsFor("id:" + requested).tier;
        if (requested === null) {
          // 无 ?session= = 写全局默认（设置页专用）。已个性化的会话行一律保留：
          // 它们是用户对该对话的显式选择，不该被后续的全局改动冲掉。
          const dflt = { ...state.default };
          for (const k of keys) dflt[k] = patch[k];
          state = { ...state, default: dflt };
        } else if (patch.reset === true) {
          // 「恢复全局默认」：删掉本会话行，回到跟随全局（幂等）
          if (Object.prototype.hasOwnProperty.call(state.sessions, requested)) {
            const next = Object.assign(Object.create(null), state.sessions);
            delete next[requested];
            state = { ...state, sessions: next };
          }
        } else {
          // 写本会话行（隐式：面板 = 这个对话自己的设置）。
          // 三项整份写入，避免没改到的字段继续跟着全局而被别的会话带跑。
          const eff = settingsFor("id:" + requested);
          // 只冻结 tier/scope/max；autoApprove 仅在本次显式设置时才写入行（见下方 keys 循环）
          const prevRow = Object.prototype.hasOwnProperty.call(state.sessions, requested) ? state.sessions[requested] : {};
          // autoApprove 是本对话的独立开关：改档位/范围/Max 时必须原样带过来，
          // 否则用户只是拖了下档位，自动批准就静默回落成全局值（界面跟着变，但用户没关过）。
          const over = { tier: eff.tier, scope: eff.scope, max: eff.max };
          if (prevRow.autoApprove !== undefined) over.autoApprove = prevRow.autoApprove;
          for (const k of keys) over[k] = patch[k];
          // LRU：先删再插，让这条成为对象里最新的一条（save() 按此淘汰）
          const next = Object.assign(Object.create(null), state.sessions);
          delete next[requested];
          next[requested] = over;
          state = { ...state, sessions: next };
        }
        state = { ...state, updatedAt: new Date().toISOString() };
        save();
        // 档位切到「关闭」= 全关：立刻退出原生计划模式，而不是等下一个回合才收尾。
        // （否则面板上会同时出现"关闭"和"退出计划模式"，看起来像两件互相打架的事。）
        // 判据与 decidePlanning 的 off 分支保持同一份：只关"插件自己开的"。
        // 用户手动 /plan 开的原生计划不归这个开关管（那是他自己的选择，退出走 action=plan-off）。
        // nativeOpen 不在这里清：以 plan/mode 事件为准，别让簿记比真实状态更干净。
        // 与"关闭即退出"对称：仅在显式改档位（patch.tier 或 reset）切到轻量/研判时立刻进入原生计划模式；
        // 只改 max/autoApprove/scope 不强开原生计划模式，light↔assess 切换同步更新 bridgeTier（第六轮审计 P1-R4）。
        if (requested !== null && (patch.tier !== undefined || patch.reset === true)) {
          const onKey = "id:" + requested;
          const effAfter = settingsFor(onKey);
          const onTier = effAfter.tier;
          if (onTier === "off" || (onTier === "assess" && prevTier !== "assess")) {
            assessEngaged.delete(onKey);
          }
          if ((onTier === "light" || onTier === "assess") && !headlessForced() && !headlessPromptOnly()) {
            const onAgent = agents.get(onKey);
            if (bridgeTier.has(onKey)) {
              bridgeTier.set(onKey, onTier);
            } else if (onAgent !== undefined && !nativeOpen.has(onKey) && !isSubagent(onAgent.session)
                && !(effAfter.scope === "first" && plannedSessions.has(onKey))) {
              defer(() => nativeEnter(ctx, onAgent, onKey, onTier));
            }
          }
        }
        if (requested === null && patch.tier === "assess" && prevTier !== "assess") {
          for (const k of [...assessEngaged.keys()]) {
            if (settingsFor(k).source === "default") assessEngaged.delete(k);
          }
        }
        if (requested !== null && settingsFor("id:" + requested).tier === "off") {
          const offKey = "id:" + requested;
          assessEngaged.delete(offKey);
          if (bridgeTier.has(offKey) || bridgeOwned.has(offKey)) {
            const offAgent = agents.get(offKey);
            bridgeTier.delete(offKey);              // 同步清簿记，避免下一回合重复发起
            if (offAgent !== undefined) {
              cancelIntent.add(offKey);             // 只有确实发起退出时才记取消，避免无 agent 时遗留脏意图（P1-R3）
              defer(() => nativeLeave(ctx, offAgent, offKey));
            }
          }
        }
        // #45：改全局默认（设置页，无 ?session=）切到关闭时，跟随全局的会话同样立刻退出本插件开的计划模式
        if (requested === null && state.default.tier === "off") {
          for (const k of [...assessEngaged.keys()]) {
            if (settingsFor(k).tier === "off") assessEngaged.delete(k);
          }
          for (const offKey of new Set([...bridgeTier.keys(), ...bridgeOwned.keys()])) {
            if (settingsFor(offKey).tier !== "off") continue;
            const offAgent = agents.get(offKey);
            if (offAgent === undefined) continue;   // 没有活的会话：下次回合开头由 releaseIfOff 收回
            bridgeTier.delete(offKey);
            cancelIntent.add(offKey);
            defer(() => nativeLeave(ctx, offAgent, offKey));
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
    // session 统一用裸 id（与 phases[].id 同构）；lastSession 内部带 "id:" 前缀，出口处剥掉
    const sessionIdOut = requested !== null ? requested : (lastSession === null ? null : String(lastSession).replace(/^id:/, ""));
    const eff = settingsFor(requested === null ? null : "id:" + requested);
    sendJson(res, 200, { ok: true, tier: eff.tier, scope: eff.scope, max: eff.max, autoApprove: eff.autoApprove,
      autoFires: requested === null ? 0 : (autoFires.get("id:" + requested) ?? 0),   // 本会话累计命中次数
      native: nativeOf(ctx, requested),   // 原生计划模式是否开着（权威判据；胶囊隐藏/退出按钮用它）
      indicator: indicatorOf(ctx, requested),   // 四态：off | armed | planning | executing（动画的唯一依据）
      settings: { source: eff.source, overrides: Object.keys(state.sessions).length, default: state.default },
      updatedAt: state.updatedAt, phase, session: sessionIdOut, phases,
      planning: phase === "planning",
      headless: headlessForced(),
      debug: { ...sectionStats, section: requested === null ? null : (sectionProbe.get("id:" + requested) ?? null),
        headless: headlessForced(), auto: { ...autoStats, assessEngaged: requested === null ? null : assessEngaged.has("id:" + requested) }, reviewGuard: { ...reviewGuardStats },
        plan: (function () {
          const ag = requested === null ? undefined : agents.get("id:" + requested);
          if (ag === undefined || ag === null) return { available: false, active: null };
          return planProjection(ctx, ag.session, ag);
        })(), bridge: { ...bridgeStats, sessions: bridgeTier.size }, gate: { ...gateStats }, records: phaseRecords.size, planned: plannedSessions.size,
        planCheck: requested === null ? lastPlanCheck : (planChecks.get("id:" + requested) ?? null),
        ttl: { planning: PLANNING_TTL_MS, active: ACTIVE_TURN_MAX_MS } } });
  } catch (error) {
    console.error("[plan-mode-ui] state handler failed:", error);
    sendJson(res, 500, { ok: false, message: String(error?.message ?? error) });
  }
}


// ── 进度监测端点 ────────────────────────────────────────────────
// GET  /api/plan-mode/progress?session=<id>  -> 健康度 + 计数（面板轮询）
// POST /api/plan-mode/progress {session?, action:"nudge"|"reset"}
async function handleProgress(req, res, ctx, peer) {
  try {
    const auth = admitHostRequest(ctx, req, peer);
    if (!auth.ok) { sendJson(res, auth.status, { ok: false, message: auth.message }); return; }
    const url = new URL(String(req.url ?? "/"), "http://localhost");
    const method = String(req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "POST") {
      return sendJson(res, 405, { ok: false, message: "method not allowed" });
    }
    // 跨站补充防护与 /state 一致（宿主身份验证之后）
    if (!sameOrigin(req, method)) { sendJson(res, 403, { ok: false, message: "cross-origin rejected" }); return; }
    const qs = url.searchParams.get("session");
    if (typeof qs === "string" && qs.length > 0 && !isSafeSessionId(qs)) {
      sendJson(res, 400, { ok: false, message: "invalid session id" });
      return;
    }
    const key = qs === null || qs === "" ? undefined : "id:" + qs;

    if (method === "POST") {
      // 与 /state 同一考勤：不带客户端标记的跨站请求一律拒绝；复用 readBody 与 415/413 守卫（第六轮审计 P0-12）
      if (req.headers["x-plan-mode-client"] !== "1") { sendJson(res, 403, { ok: false, message: "forbidden" }); return; }
      const ctype = String(req.headers["content-type"] ?? "");
      if (ctype.indexOf("application/json") === -1) {
        sendJson(res, 415, { ok: false, message: "content-type must be application/json" });
        return;
      }
      const body = await readBody(req);
      if (!body.ok) {
        sendJson(res, 413, { ok: false, message: "body too large (max 8192 bytes)" });
        try { req.resume(); } catch (error) {}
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
        if (!isSafeSessionId(payload.session)) {
          sendJson(res, 400, { ok: false, message: "invalid session id" });
          return;
        }
        target = "id:" + payload.session;
      }
      if (target === undefined) { sendJson(res, 400, { ok: false, message: "session required" }); return; }
      if (payload.action === "nudge") {
        const pr = progressOf(ctx, target);
        capSet(syncNudge, target, pr);   // 手动 nudge 同样在送达时才扣额度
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

    if (key === undefined) { sendJson(res, 200, { ok: true, session: null, available: false, reason: "no-session", mode: todoSyncMode, lagThreshold: lagTurnsThreshold }); return; }
    const pr = progressOf(ctx, key);
    const agent = agents.get(key);
    const proj = agent === undefined || agent === null ? { available: false, active: false } : planProjection(ctx, agent.session);
    sendJson(res, 200, { ok: true, session: key.slice(3), mode: todoSyncMode, lagThreshold: lagTurnsThreshold,
      ...pr, plan: { native: proj.available ? proj.active === true : false,
        planned: plannedSessions.has(key), approved: plannedSessions.has(key) },
      debug: { tracked: todoTrack.size, turns: turnTrack.size, nudges: syncNudge.size, counters: nudgeCount.size } });
  } catch (error) {
    console.error("[plan-mode-ui] progress handler failed:", error);
    sendJson(res, 500, { ok: false, message: String(error?.message ?? error) });
  }
}

export default {
  inject: ["webServer", "connection", "systemPrompt", "tools"],
  apply(ctx, config) {
    const cfg = config !== null && typeof config === "object" ? config : {};
    todoSyncMode = todoModeOf(cfg.todoSync ?? process.env.DSH_PLAN_TODO_SYNC);
    if (Number.isFinite(cfg.lagTurns)) lagTurnsThreshold = Math.max(1, Math.floor(cfg.lagTurns));
    else {
      const fromEnv = Number(process.env.DSH_PLAN_LAG_TURNS);
      if (Number.isFinite(fromEnv) && fromEnv >= 1) lagTurnsThreshold = Math.floor(fromEnv);
    }
    try { console.info("[plan-mode-ui] host ready (two-phase)"); } catch (e) {}
    // 历史 preset id 的解析兜底**不在这里**：它是独立插件 lib/alias-plugin.js，只 inject agentPresets
    // （0.2.9–0.3.2 在 cordis.patch.yml 里单独一行 flash-presets-alias；0.3.4 起由 lib/bundle.js 作为子插件挂上）。挂在这一行上的话，
    // 桌面端（Electron）会因为 webServer 缺失而停在 pending，别名层就不存在了（第五轮审计 T1-1）。
    // 组合自检（0.2.6）：插件热重载会让**已挂载**会话的预设组合（tool executor / compaction /
    // command-compact / command-goal / plan-mode）失效且不自动重挂 —— 体感就是「压缩、计划消失，
    // 一说话就报 tool executor unavailable」。这里每 2 分钟只读地探一次，发现即报警；
    // 需要自动重挂时开 DSH_FLASH_PRESETS_SELFCHECK_HEAL=1（会写一条 agent-preset/selected）。
    try { scheduleCompositionCheck(ctx, cfg.compositionCheck); } catch (error) { try { console.error("[composition-check] 调度失败（已忽略）:", error); } catch (e2) {} }
    // run_code 优化 A **不在这里**：0.3.x 它搭的是这一行的车，结果关掉计划模式或用精简组合时
    // 优化会静默消失，而且这一行 inject 了 webServer / systemPrompt，宿主缺任一个就停在 pending、
    // 连带 A 也不跑。现在它是独立插件 lib/core.js（只 inject tools/agents；0.3.2 是单独一行 flash-presets-core，0.3.4 起由 lib/bundle.js 作为子插件挂上），
    // 装上包就生效，与计划模式开不开无关。
    // 旧 preset id 自愈（改写会话首帧）已在 0.2.9 里**删除**：它改写用户数据、不清 DSH 的
    // 会话投影缓存所以基本无效、锁文件还不释放（第五轮审计 T2-3）。别名层已经覆盖同一件事，
    // 而且纯内存、不写文件。
    ctx.effect(() => {
      const dispose = ctx.webServer.register({ kind: "exact", auth: "required", path: API + "/state", handler: (req, res, peer) => handleState(req, res, ctx, peer) });
      return () => { if (typeof dispose === "function") dispose(); };
    }, "plan-mode-ui: state route");

    // 进度监测：面板轮询它；POST {action:"nudge"} 手动触发一次同步提醒
    ctx.effect(() => {
      const dispose = ctx.webServer.register({ kind: "exact", auth: "required", path: API + "/progress", handler: (req, res, peer) => handleProgress(req, res, ctx, peer) });
      return () => { if (typeof dispose === "function") dispose(); };
    }, "plan-mode-ui: progress route");

    // 计划进行中：turn/start..turn/end 之间置位，客户端据此切换图标动画。
    // 注意签名是 (session, event)；只收一个参数拿到的是 session，planning 会永远是 false。
    if (typeof ctx.on === "function") {
      ctx.on("session/event", (session, event) => {
        const type = event?.type;
        touchSession(session);
        const key = sessionKey(session);
        // 事件里的回合号：运行时给的是扁平对象，但日志里是 {type, data:{turn}}，两种都认
        // 宿主事件是 {type,seq,time,data}（dsh-acp 也按 event.data.* 读）；测试夹具与旧版是扁平对象。
        // user/message 自身不带 turn，只能取 turn/start 记下的当前回合 —— 否则 evTurn 恒为 undefined，
        // scope=first/auto 的门控（只在 evTurn !== undefined 时生效）会整段失效：
        // 默认 light+auto 下每条用户消息都会重新进计划模式、再弹一张评审卡。
        const pd = event?.data !== undefined && event.data !== null && typeof event.data === "object" ? event.data : undefined;
        const evTurn = (event?.turn !== undefined ? event.turn : pd?.turn)
          ?? (key === undefined ? undefined : turnTrack.get(key));
        // todo 同步：记写入轮次与整表；回合结束判定滞后，置一次性提醒
        if (key !== undefined) {
          if (evTurn !== undefined) capSet(turnTrack, key, evTurn);
          if (type === "todo/write") {
            const payload = event?.data !== undefined ? event.data : event;
            const list = Array.isArray(payload?.todos) ? payload.todos : null;
            if (list !== null) {
              // 关键：todo/write 事件本身不带 turn（session.append 只写 {type,seq,time,data}），
              // 当前回合只能从 turnTrack（由 turn/start|turn/end 的 data.turn 维护）取，
              // 否则 lastWriteTurn 恒为 0，lagTurns 会等于整条会话的回合数。
              const writeTurn = turnTrack.get(key) ?? evTurn ?? (todoTrack.get(key)?.lastWriteTurn ?? 0);
              capSet(todoTrack, key, { todos: list, lastWriteTurn: writeTurn, at: Date.now() });
              syncNudge.delete(key);
              nudgeCount.delete(key);   // 同步成功即清零额度：长任务不会因为早期用两次就永久哑火
            }
          } else if (type === "turn/end" && todoSyncMode !== "off") {
            const pr = progressOf(ctx, key);
            const limit = pr.health === "stalled" ? 4 : 2;
            // strict：只要还有未完成项就每回合提醒；remind：只在滞后时提醒
            const wants = todoSyncMode === "strict"
              ? pr.counts.pending + pr.counts.inProgress > 0
              : (pr.health === "lagging" || pr.health === "stalled");
            // 额度只在"真正送进提示词"时才扣（见提示段装配处），排队不扣
            if (wants && (nudgeCount.get(key) ?? 0) < limit) capSet(syncNudge, key, pr);
          }
        }
        // 只要有事件就刷新记录时间：长任务（>15 分钟）不会中途被 TTL 清掉
        const live = key === undefined ? undefined : phaseRecords.get(key);
        if (live !== undefined) live.planningAt = Date.now();
        if (type === "user/message") {
          // 记录“真实用户输入”：只有它开启的回合才允许规划；
          // 后台作业回执（src=tool-jobs）等系统回合一律不规划。
          const src = pd?.source?.kind !== undefined ? pd.source.kind : event?.source?.kind;
          const parts = pd?.content !== undefined ? pd.content : event?.content;
          // 延时回答（timed ask_user_question 前台超时转为 continued 后用户再作答）：计为研判周期内已交互
          if (src === "user-question-reply" && key !== undefined && !isSubagent(session)) {
            const outcome = pd?.source?.outcome !== undefined ? pd.source.outcome : event?.source?.outcome;
            const replyText = Array.isArray(parts)
              ? parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("")
              : "";
            if (isSubstantiveQuestionReply(replyText, outcome)) {
              capSet(assessEngaged, key, Date.now());
            }
          }
          if (src === "user" && Array.isArray(parts) && key !== undefined) {
            const text = parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("");
            if (text.length > 0 && !STEER_PREFIX_RE.test(text)) {
              // 研判模式条件自动批准：仅当当前已处于规划/研判周期且助手已给出过至少一轮产出时，
              // 后续用户回复（回合 2+ 或回合中确认）才计为已交互；首轮开场输入（planningProduced 为空）绝不计入。
              if (!isSubagent(session) && planningProduced.has(key)
                  && (nativeState(ctx, session, key).active || (live !== undefined && live.phase === "planning"))) {
                capSet(assessEngaged, key, Date.now());
              }
              if (userPrompts.size > 200) userPrompts.delete(userPrompts.keys().next().value); // 有界
              // 回合进行中的插话（steering）属于当前回合，不授权下一个回合
              const activeAt = activeTurns.get(key);
              // 回合进行中（且有兜底时限）的插话不授权新回合；turn/end 缺失时不至于永久堵死
              const midTurn = activeAt !== undefined && Date.now() - activeAt <= ACTIVE_TURN_MAX_MS;
              const opening = turnOpening.get(key) === true;
              userPrompts.set(key, { at: Date.now(), chars: text.length, head: text.slice(0, 400), used: midTurn || opening });
              if (opening) {
                // 这正是本回合的开口输入（DSH 0.2.x 先 turn/start 再 user/message）：现在才决定要不要规划
                turnOpening.set(key, false);
                decidePlanning(ctx, session, key, evTurn, { at: Date.now(), chars: text.length, head: text.slice(0, 400), used: true });
              }
            }
          }
        } else if (type === "turn/start") {
          gateStats.turnStart += 1; gateStats.lastTurn = evTurn === undefined ? null : evTurn;
          if (key === undefined) { gateStats.noKey += 1; return; }          // 无会话的事件不建记录
          if (isSubagent(session)) { gateStats.subagent += 1; return; }      // 子代理先挡住：不置 turnOpening，防止随后的 user/message 绕过（第六轮审计 P1-R5）
          activeTurns.set(key, Date.now());                                  // 先置位：本回合内的用户输入都算插话
          turnOpening.set(key, true);                                        // 本回合还没见到用户输入/助手输出
          plannedAt.delete(key);                                             // 新回合：上一轮的「已计划」不再代表当前状态（相位标记由批准重新建立）
          // #45：关档时先收回本插件开过的原生计划模式 —— 必须在「内置 /plan 生效就让路」与来源过滤之前，
          // 否则目标模式的自动回合（非用户输入）永远走不到 decidePlanning 的关档分支。
          if (releaseIfOff(ctx, key)) return;
          if (builtinPlanActive(ctx, session)) { gateStats.builtin += 1; return; } // 内置 /plan 生效时不抢流程
          // 来源过滤：第 1 回合视为用户开启；之后的回合必须紧跟一条真实用户输入
          // 注意：DSH 0.2.x 的顺序是 turn/start → user/message（用户输入落在回合内），
          // 所以这里通常拿不到 fresh，真正的决策点交给下面的 user/message 分支。
          const prompt = userPrompts.get(key);
          const fresh = prompt !== undefined && prompt.used !== true && Date.now() - prompt.at <= 600000;
          const fromUser = evTurn === undefined || evTurn === 1 || fresh;
          if (!fromUser) { gateStats.notUser += 1; return; }
          if (prompt !== undefined && fresh) prompt.used = true;
          decidePlanning(ctx, session, key, evTurn, prompt);
        } else if (type === "assistant/message") {
          if (key !== undefined) turnOpening.set(key, false);   // 本回合已有助手输出，不再是开口
          // 3 / P1-R1：规划阶段（或原生计划模式激活中，含面板提前切到 full 触发 nativeEnter 导致无 phaseRecords 的场景）
          // 的助手输出 = 计划文本确实写出来了，用于判断 plan/mode 关闭到底是"批准"还是"空跑"。
          if (key !== undefined && ((live !== undefined && live.phase === "planning") || nativeState(ctx, session, key).active)) {
            const pt = live !== undefined && live.phase === "planning" && live.turn !== undefined
              ? live.turn : (evTurn !== undefined ? evTurn : null);
            planningProduced.set(key, pt);
            if (live !== undefined) live.produced = true;
          }
          // 记住最后一段助手文本：模型在提问时不该被硬续到执行
          if (live !== undefined) {
            const parts = pd?.message?.content !== undefined ? pd.message.content : event?.message?.content;
            if (Array.isArray(parts)) {
              const text = parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("");
              if (text.length > 0) live.lastText = text.slice(-400);
            }
          }
        } else if (type === "tool/call") {
          const toolArgs = pd?.arguments !== undefined ? pd.arguments
            : event?.arguments !== undefined ? event.arguments
            : pd?.args !== undefined ? pd.args : event?.args;
          onToolStart(live, session, key, evTurn, pd?.name !== undefined ? pd.name : event?.name, true, toolArgs);
        } else if (type === "tool/ptc-dispatch-start") {
          const subId = pd?.subCallId !== undefined ? pd.subCallId : event?.subCallId;
          notePtcStart(key, subId);
          // 本包默认预设是 ptc 模式：run_code 内部调起的工具在宿主里**不发 tool/call**
          // （dsh-tools 的 pipeline.start() 在 input.log 缺失时直接返回），唯一信号是
          // dsh-tool-executor-ptc 的 tool/ptc-dispatch-start（开始）与 tool/ptc-dispatch（结束）。
          // 「动手」判定放在开始事件，与 tool/call 完全同一条路径（本轮审计 P1/P2）。
          const ptcArgs = pd?.arguments !== undefined ? pd.arguments
            : event?.arguments !== undefined ? event.arguments
            : pd?.args !== undefined ? pd.args : event?.args;
          onToolStart(live, session, key, evTurn, pd?.name !== undefined ? pd.name : event?.name, false, ptcArgs);
        } else if (type === "tool/ptc-dispatch") {
          const subId = pd?.subCallId !== undefined ? pd.subCallId : event?.subCallId;
          notePtcEnd(key, subId);
        } else if (type === "tool/result") {
          // 飞行中的工具调用计数：用来区分“回合在跑”与“回合已经死了”。
          // 只认同一回合（见 noteToolFlight）：上个回合迟到的结果不许清掉新回合的计数。
          noteToolFlight(key, -1, evTurn);
          rollbackPlanOnlyPtc(live);
        } else if (type === "plan/mode") {
          // 原生计划模式的开关（含 exit_plan_mode 批准后自动关）：full 档批准即转入执行阶段
          const active = (event?.data?.active !== undefined ? event.data.active : event?.active) === true;
          // 先记住"这次退出前是谁桥接的"，下面 full 分支还要用它判断要不要转执行阶段
          const bridgedTier = key === undefined ? undefined : bridgeTier.get(key);
          if (key !== undefined) {
            if (active) {
              const wasNative = nativeOpen.has(key);
              nativeOpen.add(key);
              if (!wasNative) assessEngaged.delete(key);
              cancelIntent.delete(key);
              if (live !== undefined && live.phase === "executing" && evTurn !== undefined && live.turn !== undefined && evTurn !== live.turn) {
                phaseRecords.delete(key);
              }
            } else {
              nativeOpen.delete(key);
              assessEngaged.delete(key);
            }
          }
          if (!active && key !== undefined) { bridgeTier.delete(key); unmarkOwned(key); }   // 原生已退出：不再算"桥接中"（#45：也不再归本插件管）
          // 主动退出 ≠ 批准：真正的批准只来自 exit_plan_mode。
          if (!active && key !== undefined && cancelIntent.delete(key)) {
            planningProduced.delete(key);
            plannedAt.delete(key);
            phaseRecords.delete(key);     // 当作取消：不留执行阶段记录
            forgetPlanned(key);
          } else if (!active && key !== undefined && (function () {
            // 门闸看"本会话档位 + 是不是我们主动退出的"，不看有没有桥接过：
            // 投影说已开启时我们根本不桥接，bridgeTier 是空的，用它当门闸会让批准永远不被记账。
            const tierNow = settingsFor(key).tier;
            return bridgedTier !== undefined || tierNow === "light" || tierNow === "assess";
          })()) {
            const rec = phaseRecords.get(key);
            const turn = evTurn !== undefined ? evTurn : (rec !== undefined ? rec.turn : undefined);
            const governingTier = bridgedTier !== undefined ? bridgedTier : settingsFor(key).tier;
            // 只有规划阶段确实产出过助手内容才记为批准；空跑开关（未产出即关闭）当作取消，不误标 executing/planned。
            const producedVal = planningProduced.get(key);
            const produced = (producedVal !== undefined && (producedVal === null || turn === undefined || producedVal <= turn))
              || (producedVal === undefined && turn === undefined)
              || (rec !== undefined && rec.produced === true);
            if (governingTier === "assess" && !produced) {
              planningProduced.delete(key);
              plannedAt.delete(key);
              phaseRecords.delete(key);
              forgetPlanned(key);
              return;
            }
            plannedAt.set(key, Date.now());   // 计划落地：图标此后显示「已计划」（执行中则显示执行动画）
            if (rec !== undefined) {
              rec.phase = "executing";
              rec.resumedByNative = true;
              rec.steeredTurn = turn;
            } else {
              // 桥接未建记录时补一条，确保 indicator 切到 executing 而不是掉回 off
              phaseRecords.set(key, {
                phase: "executing", steeredTurn: turn, planningAt: Date.now(), startedAt: Date.now(),
                turn, resumedByNative: true, bridged: true
              });
            }
            rememberPlanned(key);   // 计划已被批准：本会话后续回合不再重复弹评审卡
            planningProduced.delete(key);
            // 原生 exit_plan_mode 批准后 DSH 宿主自身会交接执行，不再额外投递合成 PHASE 2 用户消息。
          }
        } else if (type === "turn/end") {
          // 原生计划模式仍开启时保留 planningProduced 与 assessEngaged，避免跨回合继续研判/审批时丢失上下文（第六轮审计 P1-R1）
          if (key !== undefined && !nativeState(ctx, session, key).active) {
            planningProduced.delete(key);
            assessEngaged.delete(key);
          }
          const rec = live;
          // 规划没跑完就结束（取消/异常）：不记入 plannedSessions，下次仍可规划
          if (rec !== undefined && rec.phase === "planning") {
            // 纠正过一次：这一轮确实花在规划上，算“已规划”，scope=first 不再重来
            // corrected（收尾前要求补计划）或 nudged（规划期动手被中途纠正）都算“这一轮确实规划过”，
            // 否则 scope=first 会下一回合重新规划一遍。
            if (rec.corrected === true || rec.nudged === true) rememberPlanned(key); else forgetPlanned(key);
          }
          // 注意：agents 不在这里删。agent/created 每会话只来一次，
          // 删掉会让后续回合的“中途纠正”失去句柄；由 agent/disposed + 有界上限负责回收。
          if (key !== undefined) {
            phaseRecords.delete(key);
            activeTurns.delete(key);
            pendingTools.delete(key);
            pendingTurn.delete(key);
            pendingPtc.delete(key);
            pendingSince.delete(key);
          }
        }
      });
    }

    // 会话 → Agent：中途纠正需要 Agent 句柄（agent/turn-stopping 之外的时机拿不到）
    if (typeof ctx.on === "function") {
      ctx.on("agent/created", (payload) => {
        const agent = payload?.agent;
        const key = sessionKey(agent === undefined ? undefined : agent.session);
        if (key !== undefined) {
          if (agents.size > 200) agents.delete(agents.keys().next().value); // 有界
          agents.set(key, agent);
          // D3：重启/热重载后原生状态平时只能靠 plan/mode 事件补；这里主动校准一次，
          // 免得会话本来就在计划模式里，界面却按"未开启"渲染。
          try { if (builtinPlanActive(ctx, agent.session)) nativeOpen.add(key); } catch (error) {}
        }
      });
      // agent 销毁后不再持有引用
      ctx.on("agent/disposed", (payload) => {
        const key = sessionKey(payload?.agent === undefined ? undefined : payload.agent.session);
        if (key !== undefined) {
          agents.delete(key);
          bridgeTier.delete(key);      // 0.5.0：桥接簿记随会话回收，避免长跑进程里无界增长
          nativeOpen.delete(key);
          plannedAt.delete(key);
          planningProduced.delete(key);
          phaseRecords.delete(key);
          activeTurns.delete(key);
          userPrompts.delete(key);
          decidedTurn.delete(key);     // H1：同样按会话回收，长跑进程里不随会话数线性增长
          pendingTools.delete(key);    // 会话没了，飞行计数不该继续挡着 TTL 回收
          pendingTurn.delete(key);
          pendingPtc.delete(key);
          pendingSince.delete(key);
          turnOpening.delete(key);
          cancelIntent.delete(key);
          assessEngaged.delete(key);
        }
      });
    }

    // 规划阶段（若干只读步）跑完、回合即将关闭时投递“阶段 2”，让同一回合进入执行阶段
    if (typeof ctx.on === "function") {
      ctx.on("agent/turn-stopping", async (payload) => {
        const agent = payload?.agent;
        const key = sessionKey(agent === undefined ? undefined : agent.session);
        const rec = key === undefined ? undefined : phaseRecords.get(key);
        if (rec === undefined || rec.phase !== "planning" || agent === undefined) return;
        if (isSubagent(agent.session)) return;                  // 子代理不纠偏不续跑
        if (payload?.signal?.aborted === true) return;          // 用户取消：不续跑
        if (builtinPlanActive(ctx, agent.session)) return;      // 内置 /plan 生效时交给它
        if (key !== undefined && bridgeTier.has(key)) return;   // 0.5.0 桥接中：计划与批准由原生负责
        // 关档只影响“要不要开始规划”，不影响已经开始规划的回合：
        // 让它按原样跑完（否则别的会话一关档就会把这里的任务掐停在规划阶段）。
        touchSession(agent.session);
        rec.planningAt = Date.now();
        // 模型在向用户提问（末句是问号）→ 不续跑，交还控制权
        if (typeof rec.lastText === "string" && /[?？]\s*["'”’]?\s*$/.test(rec.lastText.trim())) return;
        // 只有在规划阶段已经开写文件、却没有本次计划时才纠一次；普通问答不打扰
        const planSeen = hasPlanFile(agent.session, rec.startedAt);
        const check = {
          at: new Date().toISOString(),
          cwd: resolveCwd(agent.session),
          depth: isSubagent(agent.session) ? 1 : 0,
          latePlan: rec.wroteBeforePlan === true,
          promptChars: rec.promptChars === undefined ? null : rec.promptChars,
          result: planSeen
        };
        lastPlanCheck = check;
        if (key !== undefined) capSet(planChecks, key, check);
        // 整步没有任何工具调用、也没有计划文件 → 大概是纯问答，不硬续一步
        if (rec.sawToolCall !== true && planSeen !== true) return;
        // 计划交付后它没有停步、一直在跑工具：执行早就开始了，这里再注入 PHASE 2
        // 只会变成“事后催办”（实测会把同一份交付汇报两遍）。静默转入执行阶段即可。
        if (planSeen === true && runningAfterPlan(rec)) {
          rec.phase = "executing";
          rec.resumedByWork = true;
          const t0 = rec.turn !== undefined ? rec.turn : payload?.turn;
          if (t0 !== undefined) rec.steeredTurn = t0;
          return;
        }
        if (planSeen === false && rec.wroteDuringPlan === true && rec.corrected !== true && rec.nudged !== true) {
          rec.corrected = true;
          try {
            agent.steer(createUserMessage({ content: [{ type: "text", text: PHASE_PLAN_MISSING }], source: { kind: "user" } }));
          } catch (error) {
            console.error("[plan-mode-ui] steer failed:", error);
          }
          return;
        }
        const turn = rec.turn !== undefined ? rec.turn : payload?.turn;
        if (rec.steeredTurn === turn) return;                    // 每回合只续跑一次
        rec.steeredTurn = turn;
        rec.phase = "executing";
        let steered = false;
        try {
          const phase2Text = planSeen === true ? PHASE2 : PHASE2_LOOSE;
        agent.steer(createUserMessage({ content: [{ type: "text", text: phase2Text }], source: { kind: "user" } }));
          steered = true;
        } catch (error) {
          console.error("[plan-mode-ui] steer failed:", error);
        }
        // 只有真的续跑成功才记“已规划”，否则 scope=first 会误以为规划完成
        if (steered) rememberPlanned(key);
      });
    }


    // ── 自动批准（设置页「计划模式」分区的开关）──────────────────────────────
    // 实现方式：注册 user-questions 瀑布监听器。exit_plan_mode 的评审就是走这条瀑布征询的，
    // 命中时直接返回批准答案即可短路后续答题器（含 Web 评审卡）。
    // 约束：只认 intent.kind === "plan-review" 且请求里恰好一个问题；任何不匹配、异常、
    // 已取消、子代理会话都 next() 退回人工 —— 宁可弹卡，不可误批。
    // prepend 是必需的，不是优化：瀑布按注册顺序依次调用，Web 答题器（dsh-api-remotes）
    // 一旦接到请求就会转发到浏览器并挂起等人点确认 —— 排在它后面等于永远轮不到我们，
    // 自动批准会 100% 静默失效。prepend 让我们与加载顺序无关地排在第一位。
    ctx.effect(() => ctx.on("user-questions/request", (request, next) => {
      let q;
      try {
        q = planReviewOf(request);
      } catch (error) {
        autoStats.failed += 1;
        return next();
      }
      if (q === undefined) {
        // 普通提问卡（ask_user_question，不含权限审批）：透传给人工答题器，并在收到实质作答后
        // 标记本轮研判周期已交互；取消、超时（reject/pending）或全跳（selected 为空且无 custom）不计入。
        const out = next();
        try {
          if (isInquiryRequest(request)) {
            const sess = request.agent === undefined || request.agent === null ? undefined : request.agent.session;
            const key = sess !== undefined && sess !== null && !isSubagent(sess) ? sessionKey(sess) : undefined;
            if (key !== undefined) {
              if (out !== undefined && out !== null && typeof out.then === "function") {
                out.then((resolved) => {
                  try {
                    if (request.signal?.aborted === true) return;
                    if (hasSubstantiveAnswer(resolved)) capSet(assessEngaged, key, Date.now());
                  } catch (e) {}
                }, () => {});
              } else if (request.signal?.aborted !== true && hasSubstantiveAnswer(out)) {
                capSet(assessEngaged, key, Date.now());
              }
            }
          }
        } catch (error) { /* 观察失败不影响人工提问正常返回 */ }
        return out;
      }
      try {
        if (request.signal !== undefined && request.signal !== null && request.signal.aborted === true) return next();
        const sess = request.agent === undefined || request.agent === null ? undefined : request.agent.session;
        if (sess === undefined || sess === null || isSubagent(sess)) return next();
        const key = sessionKey(sess);
        if (key === undefined) return next();
        const st = settingsFor(key);
        if (!canAutoApprovePlan(key, st)) {
          autoStats.skipped += 1;
          if (st.autoApprove === true && st.tier === "assess") autoStats.gatedAssess += 1;
          return next();
        }
        autoStats.approved += 1;
        capSet(autoFires, key, (autoFires.get(key) ?? 0) + 1);   // 只有真的批了才计数（走 next() 的人工路径不算）
        return { answers: [{ id: q.id, selected: [q.intent.approve] }] };
      } catch (error) {
        autoStats.failed += 1;
        return next();
      }
    }, { prepend: true }));

    // ── #29：PTC 预设下的评审超时守卫 ─────────────────────────────────────────
    // 背景：lean-v3 预设用 tool-presentation mode=ptc，run_code 是唯一能直接调的工具，
    // exit_plan_mode / ask_user_question 只能写在 run_code 里调用。run_code 默认 120 s 截止
    // （ptc-runtime-node timeoutMs 默认 120000，上限 maxTimeoutMs 600000），而这 120 s 包含
    // 等人点评审卡的时间 —— 用户读计划超过两分钟，评审就被 ASK_ABORTED 掐断；模型看到
    // "retained variables were preserved" 会拿同一份 plan 再交一次，于是出现两张同名计划卡。
    // 做法：在派发前用 tools.guard 拦下「含等人答复的调用、却没给足 timeoutMs」的 run_code，
    // 让模型带上 timeoutMs 重发。拦截发生在执行之前，不弹卡、不跑代码，只多一个回合。
    // 自动批准开着时评审瞬间返回，不拦；子代理会话不拦；宿主没有 guard API 时整段跳过。
    ctx.effect(() => {
      // ctx.get 在服务未注册时会抛（同文件另外 5 处都包了 try/catch）：这里漏包会让整个插件加载失败。
      const tools = ctx.tools !== undefined
        ? ctx.tools
        : (() => { try { return typeof ctx.get === "function" ? ctx.get("tools") : undefined; } catch (error) { return undefined; } })();
      if (process.env.DSH_FLASH_PRESETS_REVIEW_GUARD === "0") {
        reviewGuardStats.disabled = true;   // 自检要能区分「被关掉」与「开着但没命中」
        return undefined;
      }
      if (tools === undefined || tools === null || typeof tools.guard !== "function") {
        reviewGuardStats.unavailable = true;
        try {
          if (typeof ctx.logger?.warn === "function") {
            ctx.logger.warn("plan-mode-ui: 宿主没有 tools.guard，#29 的评审超时守卫未启用（升级 DSH，或设 DSH_FLASH_PRESETS_REVIEW_GUARD=0 消除本告警）");
          }
        } catch (error) { /* 日志失败不影响加载 */ }
        return undefined;
      }
      return tools.guard((exec) => {
        try {
          const reason = reviewTimeoutReason(exec, (agent, toolName) => {
            const sess = agent === undefined || agent === null ? undefined : agent.session;
            if (sess === undefined || sess === null || isSubagent(sess)) return true;   // 子代理：放行
            // 自动批准只处理「计划评审」这一种问题；ask_user_question 是普通提问，仍然要等人回答，
            // 自动批准开着也不能放行（否则 #29 在提问路径上原样复发）。
            // 研判模式（assess）下必须与条件自动批准使用完全一致的判定（canAutoApprovePlan）：
            // 本轮尚未发生用户交互时 exit_plan_mode 会退回人工评审卡，此时也不得豁免 timeoutMs>=600000。
            if (toolName !== "exit_plan_mode") return false;
            const key = sessionKey(sess);
            const st = key === undefined ? undefined : settingsFor(key);
            return canAutoApprovePlan(key, st);
          });
          if (reason !== undefined) reviewGuardStats.blocked += 1;
          return reason;
        } catch (error) {
          return undefined;   // 守卫自身出错一律放行：宁可超时，不可把正常调用拦死
        }
      });
    }, "plan-mode-ui: review timeout guard");
    // Issue #100 / #104：挂载前缀缓存稳定器（将原生 plan:policy 迁出 system 至追加式 runtime-context，
    // 并将 tools:sdk 中的 exit_plan_mode 排至末尾），避免进出计划模式打断 system 与长会话 messages 缓存。
    // 同一 ctx.systemPrompt 上已由 bundle 的 prompt-cache 子插件挂载时自动幂等跳过。
    ctx.effect(() => (isPromptCacheEnabled(cfg.promptCache)
      ? attachPromptCacheStabilizer(ctx, cfg.promptCache)
      : undefined), "plan-mode-ui: prompt cache stabilizer");
    // Issue #104：todo 同步滞后提醒（TODO SYNC (auto)）改由 agent/pre-step 以追加式 <system-reminder>
    // 消息投递到 messages 末尾，绝不修改 system prompt，避免单次提醒触发两次全会话缓存失效。
    ctx.effect(() => {
      if (typeof ctx.on !== "function") return undefined;
      return ctx.on("agent/pre-step", async (payload, next) => {
        const decision = await next();
        try {
          if (!isPromptCacheEnabled(cfg.promptCache)) return decision;
          if (!decision || decision.kind !== "enter" || payload?.signal?.aborted) return decision;
          if (headlessForced() || todoSyncMode === "off") return decision;
          const msgs = Array.isArray(decision.messages) ? decision.messages : [];
          const claimed = Array.isArray(payload?.messages) ? payload.messages : [];
          // 空的首步探测或被上游清空消息的取消步绝不凭空追加提醒唤醒额外模型回合（与 dsh-agent 一致）
          if (msgs.length === 0 && (payload?.step === 1 || claimed.length > 0)) return decision;
          const sess = payload?.agent?.session;
          const syncKey = sessionKey(sess);
          if (syncKey === undefined || isSubagent(sess)) return decision;
          const st = settingsFor(syncKey);
          if (st.tier === "off" && st.max !== true) return decision;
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
      });
    }, "plan-mode-ui: todo sync nudge pre-step");
    ctx.effect(() => ctx.systemPrompt.section({
      name: "plan-mode:protocol",
      // Issue #100 / #104：默认排在 DEPLOYMENT_PERSONA_SUFFIX(10200) 之后（10211），
      // 仅在显式关闭 promptCache（DSH_FLASH_PRESETS_PROMPT_CACHE=0 或 promptCache.enabled=false）时回退旧位 501。
      order: isPromptCacheEnabled(cfg.promptCache)
        ? resolvePlanProtocolOrder(ctx.systemPrompt)
        : (typeof ctx.systemPrompt.getSectionOrder === "function"
          ? ctx.systemPrompt.getSectionOrder("PLAN_POLICY") + 1
          : 501),
      text: (context) => {
        // DSH_PLAN_MODE_UI_HEADLESS=off：与 off 档等价，不桥接也不注入任何段落（第六轮审计 P1-R6）
        if (headlessForced()) return "";
        const st = settingsFor(sessionKey(context?.agent?.session));
        const body = COPY[st.tier];
        const maxLine = st.max === true ? MAX_LINE : "";
        // 子代理会话不注入任何内容（含 Max 行）：规划拦截只针对主对话
        if (context?.agent?.session !== undefined && isSubagent(context.agent.session)) return "";
        if (body === null && maxLine === "") return ""; // 关档且没开 Max → 不注入
        const pcOn = isPromptCacheEnabled(cfg.promptCache);
        // 段落按会话取阶段：装配上下文里带 agent.session
        const rec = recordFor(context?.agent?.session);
        const phase = rec === undefined ? "idle" : rec.phase;
        sectionStats.evals += 1;
        if (rec !== undefined) sectionStats.hits += 1;
        // 滞后提醒：默认（promptCache 开启）走 agent/pre-step 追加投递，绝不写入 system（Issue #104）；
        // 仅在显式关闭 promptCache 时保留旧版在 system 内一次性注入。
        const syncKey = sessionKey(context?.agent?.session);
        let syncText = "";
        if (!pcOn && syncKey !== undefined && todoSyncMode !== "off") {
          const pending = syncNudge.get(syncKey);
          if (pending !== undefined) {
            syncNudge.delete(syncKey);
            syncText = syncLine(pending);   // 单一快照：health / lagTurns / counts 同源
            // 真正送达才扣额度：被无关装配吞掉的提醒不消耗预算
            capSet(nudgeCount, syncKey, (nudgeCount.get(syncKey) ?? 0) + 1);
          }
        }
        // todo 纪律使用统一恒定单版本（Issue #104）：覆盖规划与执行两种情形，不再随状态切换破坏前缀缓存
        const todoBlock = todoSyncMode === "off" || st.tier === "off" ? "" : TODO_SYNC;
        const merge = (s) => [s, todoBlock, syncText].filter(Boolean).join("\n");
        const head = "ACCEPTANCE (plan-mode tier=" + st.tier + ", scope=" + st.scope + ", phase=" + phase + ")";
        const scopeLine = st.scope === "first"
          ? "scope=first — produce the planning artifacts only on the first turn of this conversation; later turns implement directly without regenerating them."
          : st.scope === "auto"
            ? "scope=auto — plan on the first turn; on later turns only when the request visibly changes the task (a long instruction or explicit re-plan wording)."
            : "scope=always — regenerate the planning artifacts on each turn that changes the plan.";
        const bridgedNow = sessionKey(context?.agent?.session);
        const bridgedTier = bridgedNow === undefined ? undefined : bridgeTier.get(bridgedNow);
        // 让位判据不能只看本地簿记（重启后它是空的）：以会话投影的真实状态为准。
        // 单一判据（见 nativeState）：投影权威 → 服务 → 簿记，并顺手校正簿记。
        const nsNow = nativeState(ctx, context?.agent?.session, bridgedNow);
        const nativeGoverning = nsNow.active;
        const planningNow = phase === "planning" || nativeGoverning;
        if (bridgedNow !== undefined) capSet(sectionProbe, bridgedNow, { key: bridgedNow, tier: st.tier,
          mode: st.tier, phase,
          planning: planningNow, head: todoBlock.slice(0, 160),
          sources: { via: nsNow.source, available: nsNow.available },
          at: Date.now() });
        // 无头"只注入不桥接"：无人值守离线评测无人工答题通道，使用离线验收正文并在同回合实现
        if (headlessPromptOnly()) {
          const headlessBody = HEADLESS_COPY[st.tier];
          if (headlessBody === null || headlessBody === undefined) return merge(maxLine);
          const sameTurn = "Produce these planning artifacts in this directory, then implement and run every"
            + " acceptance check in this same turn; do not wait for an approval step.";
          return merge([headlessBody, sameTurn].filter(Boolean).join("\n"));
        }
        if (st.tier === "light") return merge(maxLine);       // 纯桥接档：只留 Max 行 + 恒定 todo 纪律（零动态文本）
        // 研判模式（tier=assess）在原生桥接路径（规划 / 批准执行 / 空闲）使用统一恒定 ASSESS_PROTOCOL，
        // 消除 idle ↔ planning ↔ executing 间 system 文本变化与 phase=xxx 抖动（Issue #104）。
        const isBridgedAssess = st.tier === "assess" && (
          nativeGoverning
          || phase === "idle"
          || (phase === "executing" && (rec?.resumedByNative === true || bridgedTier === "assess"))
        );
        if (pcOn && isBridgedAssess) {
          return merge([maxLine, ASSESS_PROTOCOL].filter(Boolean).join("\n"));
        }
        if (nativeGoverning) {
          if (st.tier === "assess") return merge([maxLine, ASSESS_POLICY].filter(Boolean).join("\n"));
          return merge(maxLine);                              // 原生计划模式在跑：其余档位整段让位，只留 Max 行
        }
        if (st.tier === "assess" && phase === "executing" && (rec?.resumedByNative === true || bridgedTier === "assess")) {
          return merge([head, scopeLine, maxLine, ASSESS_EXEC].filter(Boolean).join("\n"));
        }
        if (st.tier === "assess" && phase === "idle") {
          return merge([head, scopeLine, maxLine, ASSESS_IDLE].filter(Boolean).join("\n"));
        }
        // 非桥接兜底（宿主无原生 planMode 服务时）：沿用两阶段 PHASE 1 / PHASE 2
        const phaseBlock = phase === "planning" ? PHASE1 : phase === "executing" ? PHASE2 : "";
        // 收尾句按阶段给：规划阶段不能出现“然后实现”，否则与 PHASE 1 自相矛盾
        const tail = phase === "planning"
          ? "In this step produce only the plan and its artifacts; implementation starts in the next step."
          : "Then implement and run every acceptance check before delivering, and report the measured numbers.";
        // Max 独立于档位：即便关了档，只要开了 Max 就注入那一行
        if (body === null) return merge(maxLine);
        return merge([head, scopeLine, maxLine, phaseBlock, body, tail].filter(Boolean).join("\n"));
      }
    }), "plan-mode-ui: prompt section");
  }
};
