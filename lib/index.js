// Host half of dsh-plan-mode-ui: plan-tier state + system-prompt section + HTTP API.
//
//   GET  /api/plan-mode/state  -> { ok, tier, scope, updatedAt, phase, planning, debug }
//   POST /api/plan-mode/state  { tier?, scope? }  -> same shape
//
// The browser half (lib/client.js) draws the composer entry and panel; this half
// keeps the value on disk so it survives reloads and reaches the model through
// ctx.systemPrompt.

import { readFileSync, writeFileSync, writeSync, mkdirSync, renameSync, existsSync, statSync, readdirSync, openSync, readSync, closeSync, unlinkSync, realpathSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { deriveProgress, syncLine } from "./progress.js";
import { scheduleCompositionCheck } from "./composition-check.js";

const API = "/api/plan-mode";
const TIERS = new Set(["off", "light", "full"]);
const SCOPES = new Set(["always", "auto", "first"]);
// scope=auto：首轮必规划；之后只在「任务明显变了」时重规划（长指令或改方案类措辞）
const REPLAN_RE = /(改|重做|重写|重构|重建|推翻|重新|不够|不对|换方案|大改|返工|扩大|扩到|放大|翻倍|倍|规模|精度|全量|整体|彻底|性能|升级|细化|增强|refactor|rework|rebuild|rethink|redo)/i;
// 第 2 回合起，多长的输入才值得重规划（原来 30 字，对“扩大到十倍”这类短指令太钝）
const REPLAN_MIN_CHARS = 20;
// 计划落地后仍在调工具的探测节流（每次 tool/call 都 stat 一遍目录没必要）
const PLAN_PROBE_MS = 1000;
// 计划交付后还调了这么多次工具 → 它其实已经在执行，收尾时别再催一遍
const ALREADY_EXECUTING_CALLS = 2;

// P0-EXEC.yml 的键名定死：之前两次试跑分别写成 measured: 和 result:{stdout,exit,status}，
// 导致"回填实测值"这一步没法被脚本统一校验。这里给出唯一 schema。
const P0_SCHEMA = "P0-EXEC.yml uses exactly these keys (tooling parses them — do not rename, and do not nest them differently):\n```yaml\nversion: 1\nsummary: { total: 12, passed: 12, failed: 0 }        # fill after running\nchecks:\n  - id: C1\n    assert: \"one line: what this check proves\"\n    run: \"exact shell command\"\n    expect: \"observable result: stdout text or exit code\"\n    measured: \"the value you actually observed\"        # fill after running\n    result: pass        # pass | fail -- fill after running\n```\nAfter execution, fill `measured` and `result` on EVERY row (not only the failing ones) and keep `summary` consistent with them.";

// 计划阶段的 todo 纪律：原版的问题不是"没有列表"，而是列表只在收尾时打勾。
// 这段把"建条 + 逐项打勾 + 禁止攒到底"写死进计划要求，DSH 原生 TodoDock 才有内容可渲染。
// 注意：这段在任何档位都会注入（含 light 与原生接管），因此不能出现 P0-EXEC 之类的
// 本插件专有产物名 —— 否则原生计划模式在跑时会与验收正文冲突（测试 A12 盯着这点）。
const TODO_SYNC = [
  "TODO SYNC (do not batch). Before the first tool call, open the step list with todo_write —",
  "one item per plan step or acceptance check; full tier: one per planned stage.",
  "After EVERY tool result that closes an item, immediately call todo_write again:",
  "that item -> completed, exactly one next item -> in_progress.",
  "Never leave all status updates to the end; a list that only fills in at the finish line is stale."
].join("\n");

// 规划阶段的变体：原生 plan mode 明确禁止用 todo_write 记录"规划过程"，
// 而纪律版要求"第一个工具调用前就建列表"——两条同时注入时模型二选一，
// 通常服从 plan mode，于是列表永远不出现（用户看到的正是"没有 todo list"）。
// 所以按阶段分流：规划阶段只承诺"批准后的第一个动作就是建列表"。
const TODO_SYNC_DEFER = [
  "TODO SYNC (deferred). This step is a PLANNING step: do NOT open the step list yet — planning progress is",
  "tracked by the plan itself, and the plan-mode policy forbids using todo_write to track it.",
  "The moment the plan is approved (or an execution instruction arrives), your FIRST action is todo_write:",
  "one item per plan step or acceptance check, first one in_progress. Then after EVERY tool result that closes",
  "an item, immediately call todo_write again: that item -> completed, exactly one next item -> in_progress.",
  "Never leave all status updates to the end; a list that only fills in at the finish line is stale."
].join("\n");

const COPY = {
  off: null,
  light: [
    "PLANNING (tier=light). Before writing code, produce three small artifacts in the working directory:",
    "1. P0-EXEC.yml — 8 to 14 executable acceptance checks. Every check must be runnable by a command; no prose-only checks.",
    "2. CONVENTIONS.md — at most 20 rows, columns: ID | 约定 | 一句理由 | 违规如何被测出.",
    "3. the step list itself, created with todo_write (see the TODO SYNC section).",
    P0_SCHEMA
  ].join("\n"),
  full: [
    "PLANNING (tier=full). Stage 1 — EVIDENCE.md: list every FACT / CONVENTION / AMBIGUITY / EDGE you rely on and tag each one as ✅可命令 (a command can confirm it), 👁只能看图 (only visual), or 🤷不知道 (must probe first).",
    "Stage 2 — copy only the ✅ items into P0-EXEC.yml (same fixed keys as the schema below, plus a source field pointing at the EVIDENCE row), move 👁 items to P1-TARGETS.yml, and probe every 🤷 item before planning on top of it.",
    "Stage 3 — open the step list with todo_write: one item per planned stage, first one in_progress.",
    P0_SCHEMA
  ].join("\n")
};

function dshHome() {
  const v = process.env.DSH_HOME;
  return v !== undefined && v !== "" ? v : join(homedir(), ".dsh");
}
const storePath = () => join(dshHome(), "plan-mode-ui", "state.json");

// ── 无头降级开关 ────────────────────────────────────────────────────
// 无头会话（dsh headless / CI）没有"计划审批"的 UI 通道，exit_plan_mode 会报
//   no user-questions answerer accepted the request
// 于是 light/full 会卡在规划阶段、永远拿不到执行结果。设 DSH_PLAN_MODE_UI_HEADLESS=off
// 即让插件在这些进程里表现得像 off（不桥接、不注入），工作照常完成。
// 未设置 = 保持原行为（Web 端不受影响）。
const HEADLESS_ENV = "DSH_PLAN_MODE_UI_HEADLESS";
function headlessForced() {
  const v = String(process.env[HEADLESS_ENV] ?? "").trim().toLowerCase();
  return v === "off" || v === "0" || v === "false" || v === "no";
}
// 第三种无头语义（0.7.0）：=prompt —— 照常注入计划正文，但绝不桥接原生计划模式。
// 为什么需要它：light 与 full 的正文（P0-EXEC/CONVENTIONS vs EVIDENCE/P1-TARGETS）在默认无头里
// 因为"让位给原生计划"而一律不注入，两档表现完全一样，实验测不出差异；
// 而真的桥接又会在无头里卡死（没有评审通道）。这个模式只用于对照实验。
const HEADLESS_PROMPT_VALUES = new Set(["prompt", "prompt-only", "sections"]);
function headlessPromptOnly() {
  const v = String(process.env[HEADLESS_ENV] ?? "").trim().toLowerCase();
  return HEADLESS_PROMPT_VALUES.has(v);
}

const SETTINGS_MAX = 50;                  // 每会话覆盖条数上限
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isSafeSessionId = (id) => typeof id === "string" && id.length > 0 && id.length <= 200 && !UNSAFE_KEYS.has(id);
const pickTier = (v) => (TIERS.has(v) ? v : undefined);
const pickScope = (v) => (SCOPES.has(v) ? v : undefined);
// 设置分两层：default（全局默认）+ sessions（按会话覆盖）。
// 旧格式 { tier, scope } 自动迁移成 default，会话覆盖为空。
function load() {
  const fallback = { default: { tier: "light", scope: "auto", max: false, autoApprove: false }, sessions: Object.create(null), updatedAt: null };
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
    const dflt = { tier: pickTier(dfltRaw.tier) ?? "light", scope: pickScope(dfltRaw.scope) ?? "auto", max: dfltRaw.max === true, autoApprove: dfltRaw.autoApprove === true };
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

function mergeSessionMap(diskMap, memMap, setPair, delKey, now) {
  const merged = new Map();
  for (const [k, ts] of diskMap) {
    if (typeof ts === "number" && now - ts < PLANNED_TTL_MS) merged.set(k, ts);
  }
  for (const [k, ts] of memMap) {
    if (typeof ts === "number" && now - ts < PLANNED_TTL_MS) {
      const prev = merged.get(k);
      if (prev === undefined || ts > prev) merged.set(k, ts);
    }
  }
  if (setPair !== undefined) merged.set(setPair[0], setPair[1]);
  if (delKey !== undefined) merged.delete(delKey);
  while (merged.size > PLANNED_MAX) merged.delete(merged.keys().next().value);
  memMap.clear();
  for (const [k, ts] of merged) memMap.set(k, ts);
  const obj = {};
  for (const [k, ts] of merged) obj[k] = ts;
  return obj;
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
      const planned = mergeSessionMap(diskPlanned, plannedSessions, mutation.plannedSet, mutation.plannedDel, now);
      const bridged = mergeSessionMap(diskOwned, bridgeOwned, mutation.ownedSet, mutation.ownedDel, now);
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
const WRITE_TOOL_RE = /^(write|edit|multi_?edit|apply_?patch|create_?file|delete_?file|move_?file|rename_?file)/i;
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
// 计划文件是否落地：只读检查，读不到就当作没有
// 认可的计划落点：模型未必用我们指定的路径，所以几个常见落点都算数
// 会话工作目录：先看运行对象上的字段；都没有就从磁盘会话头里取（生产环境实测 session.cwd 为 undefined）
// 会话头（磁盘首帧）里带 cwd 与 delegationDepth：运行对象上没有这些字段时用它兜底
const headerCache = new Map();
const headerMiss = new Map();  // 未命中的重试节流
const CACHE_MAX = 500;         // header/cwd 缓存按会话增长，必须有界
function capSet(map, k, v) {
  // 命中时先删再插：刷新插入顺序，热点会话不会被新会话挤掉（LRU 近似）
  if (map.has(k)) map.delete(k);
  else if (map.size >= CACHE_MAX) map.delete(map.keys().next().value);
  map.set(k, v);
}
// 只读文件开头的一小段并解出首帧：会话日志是多帧 zstd 且会一直变长，
// 整文件 read + 整文件解压既慢又必然失败（实测多帧报 Unknown frame descriptor）。
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const HEAD_CHUNK = 256 * 1024;
function firstFrameText(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const chunk = Buffer.alloc(HEAD_CHUNK);
    const n = readSync(fd, chunk, 0, HEAD_CHUNK, 0);
    if (n <= 0) return null;
    const buf = chunk.subarray(0, n);
    // 压缩载荷内部偶发碰撞 ZSTD_MAGIC 4 字节序列：循环尝试后续边界，最后兜底整段（单帧）
    let offset = 4;
    while (offset < n) {
      const end = buf.indexOf(ZSTD_MAGIC, offset);
      if (end <= 4) break;
      try { return zstdDecompressSync(buf.subarray(0, end)).toString("utf8"); } catch (error) {}
      offset = end + 1;
    }
    try { return zstdDecompressSync(buf).toString("utf8"); } catch (error) {}
    return null;
  } catch (error) {
    return null;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch (error) {} }
  }
}
function sessionHeader(session) {
  const id = session !== undefined && session !== null
    ? (session.id !== undefined ? session.id : session.sessionId) : undefined;
  if (id === undefined || id === null) return null;
  const k = dshHome() + "|" + String(id); // 带上 home，避免不同 DSH_HOME 之间串味
  if (headerCache.has(k)) return headerCache.get(k);
  // 失败节流要在读盘之前判：否则每次装配都会重新读一遍文件
  const missedAt = headerMiss.get(k);
  if (missedAt !== undefined && Date.now() - missedAt < 30000) return null;
  let head = null;
  try {
    const root = join(dshHome(), "sessions");
    // 目录名就是会话 id（"session-<uuid>"）。DSH 的 ids 自带 "session-" 前缀，
    // 直接把前缀再拼一次会得到 "session-session-…" 而永远落空；老布局里也有裸
    // uuid 的写法，所以两种都试（与 composition-check 的取样口径一致）。
    const raw = String(id);
    const names = raw.startsWith("session-") ? [raw] : ["session-" + raw, raw];
    outer: for (const dir of readdirSync(root)) {
      for (const name of names) {
        const file = join(root, dir, name, "session.v4.jsonl.zstd");
        if (!existsSync(file)) continue;
        const text = firstFrameText(file);
        if (text === null) continue;
        const first = text.split("\n")[0];
        const meta = JSON.parse(first);
        head = {
          cwd: typeof meta.cwd === "string" && meta.cwd.length > 0 ? meta.cwd : null,
          delegationDepth: typeof meta.delegationDepth === "number" ? meta.delegationDepth : 0
        };
        break outer;
      }
    }
  } catch (error) { head = null; }
  // 命中才长缓存；没找到时 30 秒内不再重试（会话头可能稍后才落盘）
  if (head !== null) { capSet(headerCache, k, head); headerMiss.delete(k); }
  else capSet(headerMiss, k, Date.now());
  return head;
}
// 仅供回归测试：会话头解析（会话 id 自带 "session-" 前缀，目录名就是它）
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

// ── 原生计划模式桥接（0.5.0 混合工作）──────────────────────────────────────
// light：纯桥接 —— 不注入任何 PHASE 文本，DSH 自带 plan mode 全权接管
//        （政策段 / /plan off / exit_plan_mode / 对话框上方的计划评审卡）。
// full ：桥接 + 我们的执行层 —— 计划同样走原生评审卡，批准（plan/mode -> false）
//        之后再投递 PHASE 2，执行纪律仍由本插件提供。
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
    if (prompt === undefined || !(prompt.chars >= REPLAN_MIN_CHARS || REPLAN_RE.test(prompt.head))) { gateStats.scope += 1; return; }
  }
  const alreadyPlanned = st.scope === "first" && plannedSessions.has(key);
  if (st.tier === "off") {
    gateStats.off += 1;
    releaseIfOff(ctx, key);
    return;
  }
  if (alreadyPlanned) return;
  // D2：原生计划模式已经在跑（用户手动 /plan，或上一回合桥接后还没退出）。
  // 这时绝不能再注入 PHASE 文本 —— 两套纪律同时进上下文会互相打架。
  // light 档本来就不注入，这里只是省掉一次多余的 /plan。
  const nativeAgent = agents.get(key);
  // 以会话投影为准（真实状态），投影不可用时才退回本地簿记。
  const proj = planProjection(ctx, session);
  // 读不到投影（本 profile 里 planMode 被 isolate 时就是这样）→ 当作"未知"，
  // 不做任何抑制，直接每轮重发一次 /plan（幂等），让计划模式成为"每轮重新断言"，
  // 而不是"依赖上次记住的状态" —— 后者正是"一直开着却不出计划"的根因。
  const nativeActive = proj.available ? proj.active : false;
  // 自愈：簿记与真实状态不一致时，以真相覆盖簿记 —— 否则会出现
  // "插件以为在计划模式里、其实 DSH 早就关了"，于是每轮都不再进入、也不再出计划。
  if (proj.available && nativeActive !== nativeOpen.has(key)) {
    gateStats.reconcile = (gateStats.reconcile || 0) + 1;
    if (nativeActive) nativeOpen.add(key);
    else { nativeOpen.delete(key); bridgeTier.delete(key); unmarkOwned(key); }
  }
  if (nativeActive) {
    gateStats.builtin += 1;
    if (st.tier === "light" && st.scope === "first") rememberPlanned(key);
    flushPendingPhase2(key, nativeAgent, evTurn);
    return;
  }
  // 0.5.0 混合工作：把"计划"交给原生评审卡
  //   light / full → 凡是通过上方 scope（always / auto / first）决定本回合需要规划的，都桥接原生评审卡；
  //                  #56：此前 full 写死了 `!plannedSessions.has(key)`，导致第 2 回合起静默退回
  //                  0.4.x 自动续跑（写 .plan-mode/plan.md 后未经用户确认直接执行）。不想要弹窗的用户
  //                  现已有 scope=first/auto 与 autoApprove 开关，full 不应越过审批直接开干。
  const bridgeAgent = agents.get(key);
  const wantBridge = !isSubagent(session) && bridgeAgent !== undefined
    && (st.tier === "light" || st.tier === "full");
  const bridged = wantBridge ? nativeEnter(ctx, bridgeAgent, key, st.tier) : false;
  if (!bridged && bridgeAgent === undefined) gateStats.noAgent += 1;
  if (bridged && st.tier === "light") {
    gateStats.bridgeOk += 1;
    if (st.scope === "first") rememberPlanned(key);
    flushPendingPhase2(key, bridgeAgent, evTurn);
    return;
  }
  phaseRecords.set(key, {
    phase: "planning", steeredTurn: null, planningAt: Date.now(), startedAt: Date.now(), turn: evTurn,
    promptChars: prompt === undefined ? null : prompt.chars,
    bridged
  });
  flushPendingPhase2(key, bridgeAgent, evTurn);
}

const gateStats = { turnStart: 0, noKey: 0, subagent: 0, builtin: 0, notUser: 0, scope: 0, seen: 0, off: 0, bridgeOk: 0, noAgent: 0, lastTurn: null, lastType: null };
// 自动批准（设置页开关）：命中「计划评审」时直接回批准，短路后续答题器。
// 计数只用于状态自检（debug.auto），不影响行为。
const autoStats = { approved: 0, skipped: 0, failed: 0 };
// 每个会话「真正命中自动批准」的次数：客户端靠它给图标打一次 fire 冲击帧（a/b 交替以重置动画）。
const autoFires = new Map();
// #29：run_code 里等人答复（计划评审 / 提问）需要的最短截止时间。
// 600000 = ptc-runtime-node 的 maxTimeoutMs 默认值；超过上限的值会被宿主截到上限，所以要求"≥ 它"即可。
const REVIEW_MIN_TIMEOUT_MS = 600000;
// 判定标准：**代码里**出现工具名就要求 timeoutMs（注释与纯文本字符串先被抹掉）。
// 不再尝试逐字面识别「调用形态」—— 那永远漏（Reflect.apply、先取值后调用、解构别名、
// 模板串插值、正则字面量里的撇号），而误拦的代价只是模型多写一个 timeoutMs（第五轮审计 P3-1、
// 第三轮全量审计 P2-1）。
const REVIEW_WAIT_TOOLS = /(?<![\w$])(exit_plan_mode|ask_user_question)(?![\w$])/g;
const reviewGuardStats = { blocked: 0, unavailable: false, disabled: false };
// 扫描前把注释与「纯文本字符串」抹成空白（保留长度与换行），只保留方括号键里的字符串
// 与模板串 ${…} 插值里的代码。否则「在字符串或注释里写了一句调用形态」会被当成真调用拦下
// （写文档、写提示词、贴旧示例都会踩）；反过来，抹得太狠会把真调用一起吃掉：
// ① 模板串插值里的调用（${await exit_plan_mode(…)}）以前整段被抹掉 → 漏拦；
// ② 正则字面量里的撇号/反引号/斜杠星号（/`/ 或 /a*/）以前会被当成字符串/注释开头，
//    后面整段代码都被抹掉 → 漏拦。现在：先识别正则字面量并原样保留边界，再按行配对引号与模板插值。
const REGEX_PRECEDING_KW = new Set(["return", "case", "throw", "typeof", "void", "delete", "in", "of", "yield", "await", "new", "else", "do"]);
function maskCodeForReview(code) {
  let out = "";
  let i = 0;
  let lastSignificant = "";
  let lastWord = "";
  const closesOnThisLine = (from, quote) => {
    for (let k = from; k < code.length && code[k] !== "\n"; k++) {
      if (code[k] === "\\") { k++; continue; }
      if (code[k] === quote) return true;
    }
    return false;
  };
  const canStartRegex = () => (
    lastSignificant === ""
    || "([=,;:!?&|+*-~^%{}<>\n".includes(lastSignificant)
    || REGEX_PRECEDING_KW.has(lastWord)
  );
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (c === "/" && n === "/") {
      while (i < code.length && code[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (c === "/" && n === "*") {
      out += "  "; i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { out += code[i] === "\n" ? "\n" : " "; i++; }
      if (i < code.length) { out += "  "; i += 2; }
      continue;
    }
    // 正则字面量：防止 /`/ 或 /x\/y/ 误开模板串/注释吃掉后续真实调用
    if (c === "/" && n !== undefined && n !== "\n" && canStartRegex()) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < code.length && code[j] !== "\n") {
        const ch = code[j];
        if (ch === "\\" && j + 1 < code.length) { j += 2; continue; }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) { closed = true; j++; break; }
        j++;
      }
      if (closed) {
        while (j < code.length && /[a-z]/i.test(code[j])) j++;
        out += " ".repeat(j - i);
        i = j;
        lastSignificant = "/";
        lastWord = "";
        continue;
      }
    }
    if (c === "`") {
      const keep = lastSignificant === "[";
      out += c; i++;
      while (i < code.length && code[i] !== "`") {
        if (code[i] === "$" && code[i + 1] === "{") {
          // 插值里是代码：原样复制到配对的 }（按花括号深度配平）
          out += "${"; i += 2;
          let depth = 1;
          while (i < code.length && depth > 0) {
            const ch = code[i];
            if (ch === "{") depth++;
            else if (ch === "}") { depth--; if (depth === 0) { out += "}"; i++; break; } }
            out += ch; i++;
          }
          continue;
        }
        if (code[i] === "\\" && i + 1 < code.length) { out += keep ? code[i] + code[i + 1] : "  "; i += 2; continue; }
        out += keep ? code[i] : (code[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < code.length) { out += "`"; i++; }
      lastSignificant = "`";
      lastWord = "";
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      const keep = lastSignificant === "[";
      if (!closesOnThisLine(i + 1, quote)) { out += c; i++; lastSignificant = c; lastWord = ""; continue; }
      out += c; i++;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === "\\" && i + 1 < code.length) { out += keep ? code[i] + code[i + 1] : "  "; i += 2; continue; }
        out += keep ? code[i] : (code[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < code.length) { out += quote; i++; }
      lastSignificant = quote;
      lastWord = "";
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < code.length && /[\w$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      out += word;
      lastWord = word;
      lastSignificant = word[word.length - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(c)) { lastSignificant = c; lastWord = ""; }
    else if (c === "\n") { lastSignificant = "\n"; lastWord = ""; }
    out += c; i++;
  }
  return out;
}
/** 纯函数，便于测试：返回拒绝理由，或 undefined（放行）。skip(agent) 为 true 时放行。 */
function reviewTimeoutReason(exec, skip) {
  if (exec === null || exec === undefined || exec.name !== "run_code") return undefined;
  const args = exec.arguments;
  if (args === null || typeof args !== "object") return undefined;
  const code = typeof args.code === "string" ? args.code : "";
  // 遍历全部命中工具名：同段代码同时含 exit_plan_mode 与 ask_user_question 时，
  // 即使自动批准放行前者，后者仍须受 timeoutMs 守卫（第六轮审计 P2）。
  const masked = maskCodeForReview(code);
  const found = [];
  for (const m of masked.matchAll(REVIEW_WAIT_TOOLS)) {
    const tName = m[1];
    if (tName && !found.includes(tName)) found.push(tName);
  }
  if (found.length === 0) return undefined;
  const t = args.timeoutMs;
  if (typeof t === "number" && Number.isFinite(t) && t >= REVIEW_MIN_TIMEOUT_MS) return undefined;
  const tool = found.find((name) => !(typeof skip === "function" && skip(exec.agent, name) === true));
  if (tool === undefined) return undefined;
  return "run_code was not started: this program calls " + tool + ", which waits for the user, but run_code's default "
    + "deadline is 120000 ms and includes that wait, so the review would be aborted (ASK_ABORTED) while the user is still reading. "
    + "Re-send the same program unchanged with timeoutMs: " + REVIEW_MIN_TIMEOUT_MS + ". "
    + "Keep " + tool + " as the program's only and final call. If a review is ever aborted or times out, that is not a rejection: "
    + "do not resubmit the same plan on your own; tell the user the review timed out and wait for them.";
}
// 只接受"恰好一个问题且是计划评审"的请求：替用户答别的问题是不该发生的事。
function planReviewOf(request) {
  const qs = request === null || request === undefined ? undefined : request.questions;
  if (!Array.isArray(qs) || qs.length !== 1) return undefined;
  const q = qs[0];
  if (q === null || typeof q !== "object") return undefined;
  if (q.id !== "plan-review") return undefined;
  const intent = q.intent;
  if (intent === null || typeof intent !== "object" || intent.kind !== "plan-review") return undefined;
  if (typeof intent.approve !== "string" || intent.approve.length === 0) return undefined;   // 标签取自问题本身
  return q;
}
const bridgeTier = new Map();          // sessionKey → "light" | "full"（本插件开的）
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
const pendingPhase2 = new Map();       // sessionKey → turn：批准发生在阶段记录被清理之后时暂存
const phase2Turn = new Map();          // sessionKey → turn：同一回合只投递一次 PHASE 2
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

const PLAN_ROOT_FILES = new Set(["EVIDENCE.md", "P0-EXEC.yml", "P1-TARGETS.yml", "CONVENTIONS.md"]);
const PLAN_ROOT_FILES_LOWER = new Set([...PLAN_ROOT_FILES].map((s) => s.toLowerCase()));

function normalizePosixSegments(input) {
  const parts = String(input).split("/");
  const out = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0 || out[out.length - 1] === "..") out.push("..");
      else out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join("/");
}

function stripWinExtended(p) {
  if (/^\/\/\?\/[a-zA-Z]:\//.test(p)) return p.slice(4);
  return p;
}

function realpathLoose(absPath) {
  try { return realpathSync(absPath); } catch (error) { /* 目标尚未创建：逐级解析最近存在的父目录 */ }
  const norm = String(absPath).replace(/\\/g, "/");
  const isWin = /^[a-zA-Z]:\//.test(norm);
  const root = isWin ? norm.slice(0, 3) : (norm.startsWith("/") ? "/" : "");
  if (root === "") return absPath;
  const parts = norm.slice(root.length).split("/").filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const prefix = root + parts.slice(0, i).join("/");
    try {
      const rp = realpathSync(prefix).replace(/\\/g, "/").replace(/\/+$/, "");
      const rest = parts.slice(i).join("/");
      return rest.length > 0 ? rp + "/" + rest : rp;
    } catch (error) { /* 继续向上 */ }
  }
  return absPath;
}

function isPlanArtifactPath(rawPath, cwd) {
  if (typeof rawPath !== "string") return false;
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, "");
  if (cleaned.length === 0) return false;
  const norm = stripWinExtended(cleaned.replace(/\\/g, "/"));
  const isWinAbs = /^[a-zA-Z]:\//.test(norm);
  const isPosixAbs = norm.startsWith("/");
  const ci = isWinAbs || process.platform === "win32";
  const hasCwd = typeof cwd === "string" && cwd.length > 0;
  const absCwd = hasCwd ? resolve(cwd) : "";
  let rel = null;
  if (isWinAbs || isPosixAbs) {
    if (!hasCwd) return false;
    const normCwd = stripWinExtended(realpathLoose(absCwd).replace(/\\/g, "/"));
    const cwdIsWin = /^[a-zA-Z]:(\/|$)/.test(normCwd);
    const cwdIsPosix = normCwd.startsWith("/");
    if (isWinAbs && !cwdIsWin) return false;
    if (isPosixAbs && !cwdIsPosix) return false;
    const canonCwd = cwdIsWin
      ? normCwd.slice(0, 2) + "/" + normalizePosixSegments(normCwd.slice(2))
      : "/" + normalizePosixSegments(normCwd);
    const resolvedTarget = stripWinExtended(realpathLoose(norm).replace(/\\/g, "/"));
    const targetIsWin = /^[a-zA-Z]:\//.test(resolvedTarget);
    const canonTarget = targetIsWin
      ? resolvedTarget.slice(0, 2) + "/" + normalizePosixSegments(resolvedTarget.slice(2))
      : "/" + normalizePosixSegments(resolvedTarget);
    const prefix = canonCwd === "/" ? "/" : canonCwd.replace(/\/+$/, "") + "/";
    const cmpPrefix = ci ? prefix.toLowerCase() : prefix;
    const cmpTarget = ci ? canonTarget.toLowerCase() : canonTarget;
    if (!cmpTarget.startsWith(cmpPrefix)) return false;
    rel = canonTarget.slice(prefix.length);
  } else {
    const normalized = normalizePosixSegments(norm);
    if (normalized.length === 0 || normalized === ".." || normalized.startsWith("../")) return false;
    // 若 cwd 已知，先规范为绝对路径再复核以挡住 .plan-mode/link -> ../src 符号链接逃逸，且避免相对 cwd 触发无限递归
    if (hasCwd) {
      const joined = resolve(absCwd, normalized);
      return isPlanArtifactPath(joined, absCwd);
    }
    rel = normalized;
  }
  if (rel === null || rel.length === 0) return false;
  if (ci ? /^\.plan-mode\/.+$/i.test(rel) : /^\.plan-mode\/.+$/.test(rel)) return true;
  if (!rel.includes("/")) {
    return ci ? PLAN_ROOT_FILES_LOWER.has(rel.toLowerCase()) : PLAN_ROOT_FILES.has(rel);
  }
  return false;
}

function extractWriteTargets(toolName, args) {
  let obj = args;
  if (typeof obj === "string") {
    try { obj = JSON.parse(obj); } catch (error) { return null; }
  }
  if (obj === null || obj === undefined || typeof obj !== "object") return null;
  if (/^apply_?patch/i.test(toolName)) {
    const patch = typeof obj.patch === "string" ? obj.patch
      : typeof obj.input === "string" ? obj.input
      : typeof obj.content === "string" ? obj.content
      : typeof obj.diff === "string" ? obj.diff : "";
    if (patch.length === 0) return null;
    // 删除文件一律不豁免（含 apply_patch 的 Delete File 与 unified diff 的 +++ /dev/null）
    if (/^\*\*\*\s+Delete\s+File:/m.test(patch) || /^\+\+\+\s+\/dev\/null(?:\s|$)/m.test(patch)) return null;
    const targets = [];
    const seen = new Set();
    const push = (p) => {
      const t = String(p).split("\t")[0].trim();
      if (t.length === 0 || t === "/dev/null" || seen.has(t)) return;
      seen.add(t);
      targets.push(t);
    };
    // apply_patch 语法：*** Add File: <p> / *** Update File: <p> / *** Move to: <p>（无 File:）
    const patchRe = /^\*\*\*\s+(?:(?:Add|Update)\s+File|Move\s+to):\s*(.+)$/gm;
    let m;
    while ((m = patchRe.exec(patch)) !== null) push(m[1]);
    if (targets.length === 0) {
      const diffRe = /^(?:\+\+\+|---)\s+(?:[ab]\/)?(.+)$/gm;
      while ((m = diffRe.exec(patch)) !== null) push(m[1]);
    }
    return targets.length > 0 ? targets : null;
  }
  const paths = [];
  const push = (v) => { if (typeof v === "string" && v.trim().length > 0) paths.push(v); };
  if (/^(?:move|rename)_?file/i.test(toolName)) {
    for (const k of ["source", "src", "from", "old_path", "oldPath", "destination", "dest", "dest_path", "dst", "to", "new_path", "newPath", "target", "file_path", "filePath", "path"]) {
      push(obj[k]);
    }
    // 移动/重命名必须同时核对源与目标（至少 2 个路径），缺任一侧即按保守拦截处理
    return paths.length >= 2 ? paths : null;
  }
  for (const k of ["file_path", "filePath", "path", "target_file", "targetPath", "file", "filename"]) {
    push(obj[k]);
  }
  // multi_edit / 批量改写：无论顶层是否带路径，一律同时检查 edits / files 里的每条目标
  for (const listKey of ["edits", "files"]) {
    const list = obj[listKey];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item !== null && typeof item === "object") {
          for (const k of ["file_path", "filePath", "path", "target_file", "targetPath", "file", "filename"]) {
            push(item[k]);
          }
        }
      }
    }
  }
  return paths.length > 0 ? paths : null;
}

// #56：写/改计划产物本身（.plan-mode/*、EVIDENCE.md / P0-EXEC.yml / P1-TARGETS.yml / CONVENTIONS.md）
// 属于规划阶段的合法写入，不得触发「没写计划就动手」纠偏，也不得记入「计划后已在执行」。
// 删除文件（delete_file / apply_patch Delete）与缺参/混改业务文件的调用一律返回 false（宁可保守拦截，不放空）。
function isPlanArtifactWrite(name, args, session) {
  const toolName = String(name !== undefined && name !== null ? name : "");
  if (!WRITE_TOOL_RE.test(toolName) || /^delete_?file/i.test(toolName)) return false;
  const targets = extractWriteTargets(toolName, args);
  if (targets === null || targets.length === 0) return false;
  const cwd = resolveCwd(session);
  return targets.every((p) => isPlanArtifactPath(p, cwd));
}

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

function sendPhase2(agent, key, turn) {
  if (agent === undefined) return false;
  if (key !== undefined && turn !== undefined && phase2Turn.get(key) === turn) return false; // 同回合不重复
  if (key !== undefined && turn !== undefined) phase2Turn.set(key, turn);
  // 记账在投递之前：万一宏任务里 steer 抛错，必须把账撤掉，否则这一回合永久丢 PHASE 2
  // （原实现把异常吞成一条日志，症状从「同步抛」搬成了「异步静默丢」，本轮审计 P2）。
  const rollback = () => {
    if (key !== undefined && turn !== undefined && phase2Turn.get(key) === turn) phase2Turn.delete(key);
    gateStats.phase2Failed = (gateStats.phase2Failed || 0) + 1;
  };
  // 宿主 0.2.2-rc.3 的 session/event 监听器是在 append 窗口内被同步调用的（dsh-session
  // publicationEntry() 里有 appending 重入守卫），在那里同步 steer 一定抛
  // "session append cannot reenter while another append is being published"。
  // 异常会被 catch 吞掉，表现就是「计划批准了但模型没收到执行指令」，所以改到宏任务投递。
  try {
    defer(() => {
      try {
        agent.steer(createUserMessage({ content: [{ type: "text", text: PHASE2 }], source: { kind: "user" } }));
        gateStats.phase2Sent = (gateStats.phase2Sent || 0) + 1;
      } catch (error) {
        rollback();
        console.error("[plan-mode-ui] native-approved steer failed:", error);
      }
    });
  } catch (error) {
    rollback();
    console.error("[plan-mode-ui] defer failed:", error);
  }
  return true;
}
function flushPendingPhase2(key, agent, turn) {
  if (key === undefined || !pendingPhase2.has(key)) return;
  const stored = pendingPhase2.get(key);
  pendingPhase2.delete(key);
  // 只在同一回合补投：批准发生在上个回合、这个回合已经决定要重新规划时再塞「立即执行」，
  // 会把上一个任务的执行指令混进新任务（本轮审计 P2）。
  if (stored !== undefined && turn !== undefined && stored !== turn) {
    gateStats.phase2Dropped = (gateStats.phase2Dropped || 0) + 1;
    return;
  }
  sendPhase2(agent, key, stored !== undefined ? stored : turn);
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
  cancelIntent.delete(key);   // 重新进入计划模式：清掉此前遗留的取消意图，避免吞掉下次批准（第六轮审计 P1-R3）
  const svc = planModeHandle(ctx, agent);
  if (svc !== null && typeof svc.set === "function") {
    try {
      const r = svc.set(agent, true);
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

function isSubagent(session) {
  if (session !== undefined && session !== null && typeof session.delegationDepth === "number") return session.delegationDepth > 0;
  const head = sessionHeader(session);
  return (head === null ? 0 : head.delegationDepth) > 0;
}
const cwdCache = new Map();
function resolveCwd(session) {
  if (session === undefined || session === null) return null;
  const isDir = (v) => {
    if (typeof v !== "string" || v.length === 0) return false;
    try { return statSync(v).isDirectory(); } catch (e) { return false; }
  };
  const direct = ["cwd", "dir", "workspace", "workdir"];
  for (const f of direct) {
    if (isDir(session[f])) return resolve(session[f]);
  }
  for (const f of ["meta", "metadata", "header", "info", "state"]) {
    const box = session[f];
    if (box !== null && typeof box === "object" && isDir(box.cwd)) return resolve(box.cwd);
  }
  const id = session.id !== undefined ? session.id : session.sessionId;
  if (id === undefined || id === null) return null;
  const ck = dshHome() + "|" + String(id);
  if (cwdCache.has(ck)) return cwdCache.get(ck);
  const head = sessionHeader(session);
  const cwd = head === null || !head.cwd ? null : resolve(head.cwd);
  // 只缓存解析成功的 cwd：首轮会话头可能尚未落盘，不能把 null 永久焊死在缓存里（第六轮审计 P1-R7）
  if (cwd !== null) capSet(cwdCache, ck, cwd);
  return cwd;
}

// 返回 true/false；会话工作目录未知时返回 null（不做拦门，避免拿服务进程目录误判）
function hasPlanFile(session, since) {
  try {
    const cwd = resolveCwd(session);
    if (cwd === null) return null;
    // 只认本次回合之后写下的东西：上一轮留下的旧计划不算
    const fresh = (file) => {
      try {
        const st = statSync(file);
        return st.size > 0 && (since === undefined || since === null || st.mtimeMs >= since - 5000);
      } catch (error) { return false; }
    };
    if (fresh(join(cwd, ".plan-mode", "plan.md"))) return true;
    // 计划落在 .plan-mode/ 里但没叫 plan.md 也算（EVIDENCE.md / P1-TARGETS.yml …）；
    // 根目录的 P0-EXEC.yml、EVIDENCE.md 从不计入：项目自带的同名文件会把拦门放空。
    try {
      for (const name of readdirSync(join(cwd, ".plan-mode"))) {
        if (/\.(md|ya?ml)$/i.test(name) && fresh(join(cwd, ".plan-mode", name))) return true;
      }
    } catch (error) { /* 目录不存在：继续判 false */ }
    return false;
  } catch (error) {
    return null; // 读不到就当作未知：不拦门，也不误判为“没写计划”
  }
}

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

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (error) {}
}

// 跨进程写锁：同一 $DSH_HOME 上可能同时跑多个实例（桌面端 + CLI），
// 单纯 rename 覆盖会让最后写入者把别人的改动抹掉。加锁 + 写前以磁盘为准重载；
// 等锁超时绝不无锁硬写，陈旧锁先原子 rename 再 unlink（避免 TOCTOU 删掉别人刚拿到的新锁）。
function withLock(lock, fn) {
  const dir = join(dshHome(), "plan-mode-ui");
  const token = process.pid + ":" + Date.now() + ":" + Math.random().toString(36).slice(2);
  let fd = null;
  try { mkdirSync(dir, { recursive: true }); } catch (error) {}
  for (let i = 0; i < 120 && fd === null; i++) {
    try {
      fd = openSync(lock, "wx");
      try { writeSync(fd, token); } catch (error) {}
    } catch (error) {
      // 非 EEXIST（如 EACCES/EROFS/ENOENT）：立刻抛出真实错误，避免同步阻塞事件循环 1.2s
      if (error && error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 3000) {
          const stale = lock + ".stale." + process.pid + "." + Date.now();
          renameSync(lock, stale);
          try { unlinkSync(stale); } catch (error3) {}
          continue;
        }
      } catch (error2) {}
      sleepSync(10);
    }
  }
  if (fd === null) {
    throw new Error("[plan-mode-ui] lock acquisition timed out: " + lock);
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch (error) {}
    // 仅当锁文件仍归本调用方所有时才 unlink，防止因陈旧锁回收误删新持有者的锁
    try {
      if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
    } catch (error) {}
  }
}

// state.json 的锁沿用同一实现（原来这两处是各自一份代码，savePlanned 那份根本没有锁）。
function withStateLock(fn) {
  return withLock(storePath() + ".lock", fn);
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

const MAX_BODY_BYTES = 8192;

// 返回 { ok, text } 或 { ok: false, tooLarge: true }。按字节计数（不是 UTF-16 字符数），
// 超限时不销毁连接：让调用方先回 413，再 req.resume() 把剩余数据读掉。
function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    const collected = () => ({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    req.on("data", (chunk) => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > MAX_BODY_BYTES) { finish({ ok: false, tooLarge: true }); return; }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    req.on("end", () => finish(collected()));
    req.on("aborted", () => finish(collected()));
    req.on("error", () => finish({ ok: true, text: "" }));
  });
}

/**
 * 宿主身份鉴权（fail-closed）：
 * - DSH 0.2.3+：webServer 依据路由上的 `auth: "required"` 先过 Host/Origin 围栏与认证提供者，
 *   再将已认证的 `peer` 作为第 3 参数传入 handler；这里校验 `peer.principal.kind === "owner"`
 *   （对齐 @deepseek-ai/dsh-host-open-in-app，防止非 owner 共享/访客 peer 读写执行策略）。
 * - DSH 0.2.1-rc.5 ~ 0.2.2-rc.5：webServer 不传 `peer`，向 `ctx.connection` 问准入：
 *   优先调 `admit(req)`（同一次调用完成 Host/Origin 403、宿主会话凭据 401 与 owner 校验），
 *   仅有 `requestRejection(req)` 时退用它。
 * - 缺少 `connection`、方法不可用、返回值异常或抛错时一律 fail-closed 拒绝，绝不退回仅靠
 *   Host / Origin / 固定请求头放行。
 */
function admitHostRequest(ctx, req, peer) {
  if (peer !== undefined) {
    if (peer !== null && typeof peer === "object" && peer.principal && peer.principal.kind === "owner") {
      return { ok: true, peer };
    }
    return { ok: false, status: 403, message: "owner access required" };
  }
  let conn;
  try {
    conn = (ctx !== null && ctx !== undefined && typeof ctx.get === "function" ? ctx.get("connection") : undefined)
      ?? (ctx !== null && ctx !== undefined ? ctx.connection : undefined);
  } catch (error) {
    return { ok: false, status: 503, message: "host authentication unavailable" };
  }
  if (conn === null || conn === undefined || typeof conn !== "object") {
    return { ok: false, status: 503, message: "host authentication unavailable" };
  }
  if (typeof conn.admit === "function") {
    let admission;
    try {
      admission = conn.admit(req);
    } catch (error) {
      return { ok: false, status: 401, message: "host authentication failed" };
    }
    if (admission === null || admission === undefined || typeof admission !== "object") {
      return { ok: false, status: 401, message: "authentication required" };
    }
    if ("rejection" in admission && admission.rejection !== undefined) {
      const st = Number.isInteger(admission.rejection) && admission.rejection >= 400 && admission.rejection <= 599
        ? admission.rejection : 403;
      return { ok: false, status: st, message: st === 401 ? "authentication required" : "forbidden" };
    }
    if (admission.peer !== null && typeof admission.peer === "object" && admission.peer.principal && admission.peer.principal.kind === "owner") {
      return { ok: true, peer: admission.peer };
    }
    return { ok: false, status: 403, message: "owner access required" };
  }
  if (typeof conn.requestRejection === "function") {
    let rejection;
    try {
      rejection = conn.requestRejection(req);
    } catch (error) {
      return { ok: false, status: 401, message: "host authentication failed" };
    }
    if (rejection !== undefined) {
      const st = Number.isInteger(rejection) && rejection >= 400 && rejection <= 599 ? rejection : 403;
      return { ok: false, status: st, message: st === 401 ? "authentication required" : "forbidden" };
    }
    return { ok: true, peer: undefined };
  }
  return { ok: false, status: 503, message: "host authentication unavailable" };
}

function normalizeHost(rawHost, protocol) {
  const lower = String(rawHost ?? "").trim().toLowerCase();
  if (protocol === "http:" && lower.endsWith(":80")) return lower.slice(0, -3);
  if (protocol === "https:" && lower.endsWith(":443")) return lower.slice(0, -4);
  return lower;
}
// 浏览器来源与写操作 CSRF 补充检查（在 admitHostRequest 验证宿主身份之后执行；
// Host 信任列表由 DSH 宿主 connection 的 loopback / bindAddress / trustedHosts 统一把关）。
function sameOrigin(req, method) {
  const host = req && req.headers ? req.headers.host : undefined;
  if (typeof host !== "string" || host.trim().length === 0) return false;
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      if (normalizeHost(parsed.host, parsed.protocol) !== normalizeHost(host, parsed.protocol)) return false;
    } catch (error) { return false; }
  }
  // 写操作保留自定义头作补充（身份认证已由 admitHostRequest 先行把关）：
  // 跨站页面发不出该头（会先触发预检，而本端点不返回任何 CORS 头）。
  if (method === "POST" && req.headers["x-plan-mode-client"] !== "1") return false;
  return true;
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
      if (patch.tier !== undefined && !TIERS.has(patch.tier)) return sendJson(res, 400, { ok: false, message: "tier must be off|light|full" });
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
        cancelIntent.add(key);                  // 明确"这是取消，不是批准"
        defer(() => nativeLeave(ctx, agent, key));
        return sendJson(res, 200, { ok: true, native: false, session: requested });
      }
      if (patch.reset === true && requested === null) return sendJson(res, 400, { ok: false, message: "session required for reset" });
      if (patch.reset === true && keys.length > 0) return sendJson(res, 400, { ok: false, message: "reset cannot be combined with tier/scope/max/autoApprove" });
      if (keys.length > 0 || patch.reset === true) withStateLock(() => {
        state = load();   // 以磁盘现状为底，避免覆盖别的实例刚写进去的会话行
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
        // 与"关闭即退出"对称：仅在显式改档位（patch.tier 或 reset）切到轻量/全量时立刻进入原生计划模式；
        // 只改 max/autoApprove/scope 不强开原生计划模式，light↔full 切换同步更新 bridgeTier（第六轮审计 P1-R4）。
        if (requested !== null && (patch.tier !== undefined || patch.reset === true)) {
          const onKey = "id:" + requested;
          const effAfter = settingsFor(onKey);
          const onTier = effAfter.tier;
          if ((onTier === "light" || onTier === "full") && !headlessForced() && !headlessPromptOnly()) {
            const onAgent = agents.get(onKey);
            if (bridgeTier.has(onKey)) {
              bridgeTier.set(onKey, onTier);
            } else if (onAgent !== undefined && !nativeOpen.has(onKey) && !isSubagent(onAgent.session)
                && !(effAfter.scope === "first" && plannedSessions.has(onKey))) {
              defer(() => nativeEnter(ctx, onAgent, onKey, onTier));
            }
          }
        }
        if (requested !== null && settingsFor("id:" + requested).tier === "off") {
          const offKey = "id:" + requested;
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
        headless: headlessForced(), auto: { ...autoStats }, reviewGuard: { ...reviewGuardStats },
        plan: (function () {
          const ag = requested === null ? undefined : agents.get("id:" + requested);
          if (ag === undefined || ag === null) return { available: false, active: null };
          return planProjection(ctx, ag.session);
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
          if (src === "user" && Array.isArray(parts) && key !== undefined) {
            const text = parts.filter((p) => p?.type === "text").map((p) => String(p.text ?? "")).join("");
            if (text.length > 0 && !STEER_PREFIX_RE.test(text)) {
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
              nativeOpen.add(key);
              cancelIntent.delete(key);
              if (live !== undefined && live.phase === "executing" && evTurn !== undefined && live.turn !== undefined && evTurn !== live.turn) {
                phaseRecords.delete(key);
              }
            } else {
              nativeOpen.delete(key);
            }
          }
          if (!active && key !== undefined) { bridgeTier.delete(key); unmarkOwned(key); }   // 原生已退出：不再算"桥接中"（#45：也不再归本插件管）
          // 主动退出 ≠ 批准：真正的批准只来自 exit_plan_mode。
          if (!active && key !== undefined && cancelIntent.delete(key)) {
            planningProduced.delete(key);
            plannedAt.delete(key);
            phaseRecords.delete(key);     // 当作取消：不留执行阶段记录，也不投递 PHASE 2
            forgetPlanned(key);
          } else if (!active && key !== undefined && (function () {
            // 门闸看"本会话档位 + 是不是我们主动退出的"，不看有没有桥接过：
            // 投影说已开启时我们根本不桥接，bridgeTier 是空的，用它当门闸会让批准永远不被记账。
            const tierNow = settingsFor(key).tier;
            return bridgedTier !== undefined || tierNow === "light" || tierNow === "full";
          })()) {
            const rec = phaseRecords.get(key);
            const agent = agents.get(key);
            const turn = evTurn !== undefined ? evTurn : (rec !== undefined ? rec.turn : undefined);
            plannedAt.set(key, Date.now());   // 计划落地：图标此后显示「已计划」（执行中则显示执行动画）
            if (rec !== undefined) {
              rec.phase = "executing";
              rec.resumedByNative = true;
              rec.steeredTurn = turn;
            } else {
              // light 档纯桥接本来不建记录：这里补一条，否则 indicator 会掉回 off（就是"变回默认图标"的那个 bug）
              phaseRecords.set(key, {
                phase: "executing", steeredTurn: turn, planningAt: Date.now(), startedAt: Date.now(),
                turn, resumedByNative: true, bridged: true
              });
            }
            rememberPlanned(key);   // 计划已被批准：本会话后续回合不再重复弹评审卡
            // 只有 full 档需要投递 PHASE 2（light 纯桥接不注入任何文本）。
            // 档位同样以会话设置为准：没有桥接簿记时 bridgedTier 是空的，不能据此跳过投递。
            const governingTier = bridgedTier !== undefined ? bridgedTier : settingsFor(key).tier;
            // 3：只有"规划阶段真的写过东西"才把这次关闭当作批准。空跑一场（用户开了一下计划模式
            // 又关掉、或桥接开了随即退出）不该往普通对话里塞一段 PHASE 2，那会表现为"没让它规划，
            // 却突然收到一段执行指令"。没产出 → 当作取消：清掉执行阶段记录，下个回合照常判断。
            // 「已产出」的判据：本回合或规划期间更早回合的 planningProduced 命中（允许跨回合批准，
            // 如 Turn 1 产出计划、Turn 2 用户点击批准），或存的是 null（回合号未知），或记录里已标 produced。
            const producedVal = planningProduced.get(key);
            // 回合号与产出记录都拿不到（阶段记录已被 turn/end 清掉，如 full 档先驳回、之后才批准）时
            // 沿用 0.3.4 的口径按「已产出」处理，照常投递 PHASE 2（bridge-fixes F2）；#65 只是把跨回合批准补进来，不收紧这一条。
            const produced = (producedVal !== undefined && (producedVal === null || turn === undefined || producedVal <= turn))
              || (producedVal === undefined && turn === undefined)
              || (rec !== undefined && rec.produced === true);
            if (governingTier === "full" && !produced) {
              gateStats.phase2Skipped = (gateStats.phase2Skipped || 0) + 1;
              planningProduced.delete(key);
              plannedAt.delete(key);
              phaseRecords.delete(key);
              forgetPlanned(key);
              return;
            }
            planningProduced.delete(key);
            if (governingTier === "full" && !sendPhase2(agent, key, turn) && agent === undefined) pendingPhase2.set(key, turn);
          }
        } else if (type === "turn/end") {
          // 原生计划模式仍开启时保留 planningProduced，避免规划回合 turn/end 后用户再点击批准时误判未产出（第六轮审计 P1-R1）
          if (key !== undefined && !nativeState(ctx, session, key).active) planningProduced.delete(key);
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
          pendingPhase2.delete(key);
          phase2Turn.delete(key);
          decidedTurn.delete(key);     // H1：同样按会话回收，长跑进程里不随会话数线性增长
          pendingTools.delete(key);    // 会话没了，飞行计数不该继续挡着 TTL 回收
          pendingTurn.delete(key);
          pendingPtc.delete(key);
          pendingSince.delete(key);
          turnOpening.delete(key);
          cancelIntent.delete(key);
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
      try {
        const q = planReviewOf(request);
        if (q === undefined) return next();
        if (request.signal !== undefined && request.signal !== null && request.signal.aborted === true) return next();
        const sess = request.agent === undefined || request.agent === null ? undefined : request.agent.session;
        if (sess === undefined || sess === null || isSubagent(sess)) return next();
        const key = sessionKey(sess);
        if (key === undefined) return next();
        const st = settingsFor(key);
        if (st.autoApprove !== true || st.tier === "off") { autoStats.skipped += 1; return next(); }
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
            if (toolName !== "exit_plan_mode") return false;
            const key = sessionKey(sess);
            const st = key === undefined ? undefined : settingsFor(key);
            return st !== undefined && st.autoApprove === true && st.tier !== "off";
          });
          if (reason !== undefined) reviewGuardStats.blocked += 1;
          return reason;
        } catch (error) {
          return undefined;   // 守卫自身出错一律放行：宁可超时，不可把正常调用拦死
        }
      });
    }, "plan-mode-ui: review timeout guard");
    ctx.effect(() => ctx.systemPrompt.section({
      name: "plan-mode:protocol",
      // 排在 DSH 自带 PLAN_POLICY(500) 之后：内置 plan mode 的文本先讲，本插件作为其上的验收强化
      order: typeof ctx.systemPrompt.getSectionOrder === "function"
        ? ctx.systemPrompt.getSectionOrder("PLAN_POLICY") + 1
        : 501,
      text: (context) => {
        // DSH_PLAN_MODE_UI_HEADLESS=off：与 off 档等价，不桥接也不注入任何段落（第六轮审计 P1-R6）
        if (headlessForced()) return "";
        const st = settingsFor(sessionKey(context?.agent?.session));
        const body = COPY[st.tier];
        const maxLine = st.max === true ? MAX_LINE : "";
        // 子代理会话不注入任何内容（含 Max 行）：规划拦截只针对主对话
        if (context?.agent?.session !== undefined && isSubagent(context.agent.session)) return "";
        if (body === null && maxLine === "") return ""; // 关档且没开 Max → 不注入
        // 段落按会话取阶段：装配上下文里带 agent.session
        const rec = recordFor(context?.agent?.session);
        const phase = rec === undefined ? "idle" : rec.phase;
        sectionStats.evals += 1;
        if (rec !== undefined) sectionStats.hits += 1;
        // 滞后提醒：一次性取出并清除，避免每回合重复占字节
        const syncKey = sessionKey(context?.agent?.session);
        let syncText = "";
        if (syncKey !== undefined && todoSyncMode !== "off") {
          const pending = syncNudge.get(syncKey);
          if (pending !== undefined) {
            syncNudge.delete(syncKey);
            syncText = syncLine(pending);   // 单一快照：health / lagTurns / counts 同源
            // 真正送达才扣额度：被无关装配吞掉的提醒不消耗预算
            capSet(nudgeCount, syncKey, (nudgeCount.get(syncKey) ?? 0) + 1);
          }
        }
        // todo 纪律是独立段：light 档与「原生计划接管」时同样注入，
        // 否则用户切到 light 仍然看不到列表（这正是 v0.5.x 的坑）。
        let todoBlock = "";   // 规划/执行两版文案，取决于后文的投影判定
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
        // 否则 light 档会掉进下面的通用分支，注入 P0-EXEC/CONVENTIONS/“然后实现”那一整套，
        // 与原生 plan:policy 的"只读、只出计划"直接冲突 —— 模型会挑那个让它干活的。
        // 单一判据（见 nativeState）：投影权威 → 服务 → 簿记，并顺手校正簿记。
        const nsNow = nativeState(ctx, context?.agent?.session, bridgedNow);
        const nativeGoverning = nsNow.active;
        // 阶段分流：plan mode 生效（或本插件处于 planning）时用"延后建列表"版，
        // 否则用"立刻建列表 + 逐项打勾"版 —— 两版不会同时出现，避免指令打架。
        const planningNow = phase === "planning" || nativeGoverning;
        todoBlock = todoSyncMode === "off" || st.tier === "off" ? ""
          : planningNow ? TODO_SYNC_DEFER : TODO_SYNC;
        if (bridgedNow !== undefined) capSet(sectionProbe, bridgedNow, { key: bridgedNow, tier: st.tier, phase,
          planning: planningNow, head: todoBlock.slice(0, 160),
          sources: { via: nsNow.source, available: nsNow.available },
          at: Date.now() });
        // 无头"只注入不桥接"：照常给出计划正文，尾巴明说"就在本回合实现"，避免卡在规划阶段
        if (headlessPromptOnly()) {
          if (body === null) return merge(maxLine);
          const sameTurn = "Produce these planning artifacts in this directory, then implement and run every"
            + " acceptance check in this same turn; do not wait for an approval step.";
          return merge([body, sameTurn].filter(Boolean).join("\n"));
        }
        if (st.tier === "light") return merge(maxLine);       // 纯桥接档：不注入计划/验收文本（同步提醒仍要给）
        if (nativeGoverning) return merge(maxLine);           // 原生计划模式在跑：整段让位，只留 Max 行 + 提醒
        // full 桥接：规划指令归原生，批准后（executing）才恢复我们的执行段
        const phaseBlock = bridgedTier === "full"
          ? (phase === "executing" ? PHASE2 : "")
          : phase === "planning" ? PHASE1 : phase === "executing" ? PHASE2 : "";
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
