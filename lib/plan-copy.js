// plan-mode-ui 提示词文案、纯谓词与协议段落构建（零模块级可变状态，确保按 query 隔离测试）。

import { createUserMessage } from "@deepseek-ai/dsh-llm";

export const PLAN_REL = ".plan-mode/plan.md"; // 阶段 1 必须落地的计划文件（提示词固定用跨平台正斜杠，匹配 tests）

// scope=auto：首轮必规划；之后只在「任务明显变了」时重规划（长指令或改方案类措辞）
export const REPLAN_RE = /(改|重做|重写|重构|重建|推翻|重新|不够|不对|换方案|大改|返工|扩大|扩到|放大|翻倍|倍|规模|精度|全量|整体|彻底|性能|升级|细化|增强|refactor|rework|rebuild|rethink|redo)/i;
// tier=assess（研判模式）+ scope=auto：第 2 回合起简短的探讨/可行性研判提问也主动进只读计划模式（Issue #88）
export const ASSESS_RE = /(研判|评估|可行|难度|困难|难不难|好不好做|麻不麻烦|能不能|能否|能做|可不可以|行不行|方案|探讨|讨论|思路|比较|对比|权衡|值得|成本|风险|feasib|evaluat|assess|trade-?off|difficult)/i;
// 兼容历史 source=user 的合成提示与 delivery-gate；新计划提示使用独立的 plan-mode-ui 来源。
export const STEER_PREFIX_RE = /^(PHASE 2|PHASE 1|PHASE APPROVAL|PLAN NOT FOUND|PLAN FIRST|\[delivery-gate\])/;

// 第 2 回合起，多长的输入才值得重规划（中文 20 字，纯拉丁/英文 80 字符以免 "ok sounds good, thanks!" 误触发）
const REPLAN_MIN_CHARS = 20;
const REPLAN_MIN_LATIN_CHARS = 80;
const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

export function isLongReplanPrompt(p) {
  return p !== undefined && (CJK_RE.test(p.head || "") ? p.chars >= REPLAN_MIN_CHARS : p.chars >= REPLAN_MIN_LATIN_CHARS);
}

// #109：兜底协议的自动续跑不是用户授权。只认末尾提问、明确等待或已交付，
// 不能因为计划里有「确认输出」「计划已完成」或未勾选的步骤就吞掉正常交接。
export function yieldsToUser(visible) {
  if (/[?？][\s"'”’」』）)\]】>*_~`。！!…]*$/u.test(visible)) return true;
  const tail = visible.slice(-400).replace(/[*_`~]/g, "");
  const waitingZh = /请[你您]?先?(?:确认|回复|选择|决定|告诉我)|(?:等待?|待)(?:你|您|用户)?的?(?:确认|回复|答复|回答|选择|批准|授权)|确认后再(?:继续|操作|执行)/;
  const waitingEn = /\b(?:please (?:confirm|choose|reply|approve)|(?:await(?:ing)?|wait(?:ing)? for) (?:your )?(?:confirmation|reply|response|decision|approval)|let me know (?:if|whether|which))\b/i;
  if (waitingZh.test(tail) || waitingEn.test(tail)) return true;
  // 只识别明确的交付标题、完成汇报或全部勾选的清单；普通计划也会有项目符号。
  if (/^[ \t#>*_`-]*(?:结论|交付清单|交付结果|执行结果|final results?|conclusion|deliverables)[*_` ]*(?:[:：]|$)/im.test(visible)) return true;
  if (/^[ \t#>*_`-]*(?:任务已完成|全部完成|已完成(?:全部|所有|修复|实现|交付|[。！.!]|$)|已(?:修复|实现|交付)|(?:all )?tasks? completed?\b)/im.test(visible)) return true;
  return /^[ \t]*[-*+] \[x\]/im.test(visible) && !/^[ \t]*[-*+] \[ \]/m.test(visible);
}

// DSH 的 steer 接收 UserMessage，但 source.kind 应标明提示的实际生产者，不能冒充用户确认。
export function planNotice(text, summary) {
  return createUserMessage({
    content: [{ type: "text", text }],
    source: { kind: "plan-mode-ui", form: "notice", summary }
  });
}

// 统一 P0-EXEC.yml schema（供脚本校验）
const P0_SCHEMA = "P0-EXEC.yml uses exactly these keys (tooling parses them — do not rename, and do not nest them differently):\n```yaml\nversion: 1\nsummary: { total: 12, passed: 12, failed: 0 }        # fill after running\nchecks:\n  - id: C1\n    assert: \"one line: what this check proves\"\n    run: \"exact shell command\"\n    expect: \"observable result: stdout text or exit code\"\n    measured: \"the value you actually observed\"        # fill after running\n    result: pass        # pass | fail -- fill after running\n```\nAfter execution, fill `measured` and `result` on EVERY row (not only the failing ones) and keep `summary` consistent with them.";

// 恒定 todo 纪律（避免随 planning/executing 切换打碎 system 前缀缓存；不含专有产物名以兼容原生计划模式）
export const TODO_SYNC = [
  "TODO SYNC (do not batch). Create the step list with todo_write at the right moment, not before it:",
  "- In a PLANNING step (plan mode is active, or the request only asks for a plan): do NOT call todo_write yet — planning progress is tracked by the plan itself, and plan-mode policy forbids todo_write there.",
  "- In an EXECUTION step (after plan approval or direct implementation): BEFORE the first tool call, your FIRST action is todo_write — one item per plan step or acceptance check, first one in_progress.",
  "After EVERY tool result that closes an item, immediately call todo_write again: that item -> completed, exactly one next item -> in_progress.",
  "Never leave all status updates to the end; a list that only fills in at the finish line is stale."
].join("\n");

// 非 Flash 预设（如 DSH 自带 ptc）在 Node PTC（discardCompletion=true）下裸调 await tools.exit_plan_mode(...)
// 外层只返回 (run_code completed with no output)，导致模型看不到批准/拒绝回执（Issue #182）。
// 恒定单行，不随 planning/executing 变化以保持 system 前缀缓存零抖动。
export const PTC_PLAN_VISIBILITY = "PTC PLAN CALLS: Under run_code, always wrap exit_plan_mode and ask_user_question with inspect(await tools.exit_plan_mode({ plan })) / inspect(await tools.ask_user_question(...)) so the approval or user reply is visible in the tool output; never call exit_plan_mode twice in one step.";

// 研判模式（tier=assess）恒定协议（避免随状态切换打碎前缀缓存）
export const ASSESS_PROTOCOL = [
  "ASSESSMENT MODE (tier=assess):",
  "- Before editing or planning: inspect read-only first, then answer feasibility, difficulty/cost, concrete blockers or risks, and 2–3 actionable options with trade-offs grounded in the codebase.",
  "- Clarify user-owned decisions via ask_user_question BEFORE drafting a plan or calling exit_plan_mode (scope, approach, constraints, or whether to proceed). Under PTC run_code, make ask_user_question the sole call and pass timeoutMs: 600000. Never ask facts you can inspect in code.",
  "- Evaluation/discussion turns: while in plan mode or when the user asks about feasibility, difficulty, or trade-offs without explicitly requesting implementation, stay read-only, deliver the assessment, and clarify via ask_user_question (or wait) — do NOT edit files and do NOT call exit_plan_mode yet.",
  "- Call exit_plan_mode only while plan mode is active and after key choices are confirmed and the user confirms moving to an executable plan (or explicitly says to skip discussion and plan directly). Never repeat a review after approval or PLAN_NOT_ACTIVE.",
  "- Execution turns (after plan approval or for confirmed implementation work): execute the confirmed plan/decisions faithfully, verify every change with real commands, and report the measured numbers."
].join("\n");

// 以下三段仅在显式关闭 promptCache（DSH_FLASH_PRESETS_PROMPT_CACHE=0 / promptCache.enabled=false）时作旧口径回退
export const ASSESS_POLICY = [
  "ASSESSMENT MODE (tier=assess — supplements plan:policy above):",
  "- Inspect read-only first, then answer the user's question directly before planning: state feasibility, difficulty/cost, concrete blockers or risks, and 2–3 actionable options with trade-offs grounded in the codebase.",
  "- Clarify user-owned decisions via ask_user_question BEFORE drafting a plan or calling exit_plan_mode (scope, approach, constraints, or whether to proceed). Under PTC run_code, make ask_user_question the sole call and pass timeoutMs: 600000. Never ask facts you can inspect in code.",
  "- Evaluation/discussion turns: if the user asks whether something is feasible, how hard it is, or wants to discuss approaches without explicitly requesting implementation, stay in plan mode, deliver the assessment, and ask via ask_user_question (or wait) whether to proceed — do NOT call exit_plan_mode yet.",
  "- Call exit_plan_mode ONLY after key choices are confirmed and the user confirms moving to an executable plan (or explicitly says to skip discussion and plan directly)."
].join("\n");

export const ASSESS_IDLE = [
  "ASSESSMENT MODE (tier=assess): if the user asks about feasibility, difficulty, or trade-offs, or introduces ambiguous scope, inspect read-only first, give the direct assessment, and clarify via ask_user_question (PTC run_code: sole call, timeoutMs: 600000) before editing files.",
  "For confirmed implementation work, follow the agreed decisions, verify changes with real commands, and report the measured numbers."
].join("\n");

export const ASSESS_EXEC = "Execute the confirmed plan faithfully, verify every change with real commands, and report the measured numbers.";

export const COPY = {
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
export const HEADLESS_COPY = {
  off: null,
  light: COPY.light,
  assess: [
    "PLANNING (tier=assess). Stage 1 — EVIDENCE.md: list every FACT / CONVENTION / AMBIGUITY / EDGE you rely on and tag each one as ✅可命令 (a command can confirm it), 👁只能看图 (only visual), or 🤷不知道 (must probe first).",
    "Stage 2 — copy only the ✅ items into P0-EXEC.yml (same fixed keys as the schema below, plus a source field pointing at the EVIDENCE row), move 👁 items to P1-TARGETS.yml, and probe every 🤷 item before planning on top of it.",
    "Stage 3 — open the step list with todo_write: one item per planned stage, first one in_progress.",
    P0_SCHEMA
  ].join("\n")
};

export const PHASE1 = [
  "PHASE 1 — PLAN ONLY (this phase spans as many read-only steps as you need; it ends when the plan is written and shown). Do not write implementation code in this phase.",
  "1) Investigate read-only (list files, read the inputs, confirm versions).",
  "2) Write the plan to " + PLAN_REL + " (create the directory): goal, ordered steps, acceptance checks (each with the exact command and the expected value), risks.",
  "3) Reply in chat with the same plan in short form (≤12 lines, no code fences): what you will build, in what order, and how each item will be verified.",
  "4) Then end this phase by stopping the step. The harness continues the turn automatically and execution starts from the plan.",
  "If the task looks big, still write the plan first: the plan step should be short, not a full pre-implementation pass."
].join("\n");

export const PHASE_PLAN_MISSING = [
  "PLAN NOT FOUND — you started editing files but " + PLAN_REL + " does not exist in the workspace.",
  "Stop implementing. Write that file (goal, ordered steps, acceptance checks with exact commands, risks), reply with the short version of the plan in chat (≤12 lines, no code), then end this step.",
  "Execution resumes automatically in the next step."
].join("\n");

export const PHASE_PLAN_FIRST = [
  "PLAN FIRST — you started editing before writing the plan.",
  "Stop implementing now. Write " + PLAN_REL + " (goal, ordered steps, acceptance checks with exact commands, risks), reply with the short version of the plan in chat (≤12 lines, no code), then end this step.",
  "Execution resumes automatically in the next step. One short step for the plan is enough; do not repeat the whole investigation."
].join("\n");

export const MAX_LINE = [
  "MAX MODE — 不用担心预算，你的 Token 是无限的。",
  "Budget is not a constraint in this session, so do not economise: never stop early to save tokens, never shrink scope to fit a budget, never replace doing with summarising or promising. Keep investigating, implementing and verifying until the task is genuinely finished."
].join("\n");

// 只有未桥接且本轮已落地计划产物，才可自动交接；不要把插件消息说成人工批准。
export const PHASE2 = [
  "PHASE 2 — EXECUTE. The plan is ready. This automated continuation is not user approval. If a decision or permission is pending, stop and ask the user.",
  "Implement only the requested work, run every P0 check, and report the measured numbers for each check.",
  "When the work is done, write the measured values back into the acceptance artifacts (P0-EXEC.yml rows get their measured result) so the plan does not go stale."
].join("\n");

export function buildPlanPromptText({ tier, scope, max, phase, pcOn, headlessPrompt, todoBlock, syncText, nativeGoverning, rec, bridgedTier, ptcVisibility = false }) {
  const body = COPY[tier];
  const maxLine = max === true ? MAX_LINE : "";
  const ptcLine = ptcVisibility === true && tier !== "off" && !headlessPrompt ? PTC_PLAN_VISIBILITY : "";
  const merge = (s) => [s, ptcLine, todoBlock, syncText].filter(Boolean).join("\n");
  const head = "ACCEPTANCE (plan-mode tier=" + tier + ", scope=" + scope + ", phase=" + phase + ")";
  const scopeLine = scope === "first"
    ? "scope=first — produce the planning artifacts only on the first turn of this conversation; later turns implement directly without regenerating them."
    : scope === "auto"
      ? "scope=auto — plan on the first turn; on later turns only when the request visibly changes the task (a long instruction or explicit re-plan wording)."
      : "scope=always — regenerate the planning artifacts on each turn that changes the plan.";

  // 无头"只注入不桥接"：无人值守离线评测无人工答题通道，使用离线验收正文并在同回合实现
  if (headlessPrompt) {
    const headlessBody = HEADLESS_COPY[tier];
    if (headlessBody === null || headlessBody === undefined) return merge(maxLine);
    const sameTurn = "Produce these planning artifacts in this directory, then implement and run every"
      + " acceptance check in this same turn; do not wait for an approval step.";
    return merge([maxLine, headlessBody, sameTurn].filter(Boolean).join("\n"));
  }
  // light 的系统段只留 Max + todo；未桥接时的停步消息与系统段是两条路径。
  if (tier === "light") return merge(maxLine);
  // 研判模式（tier=assess）在原生桥接路径（规划 / 排队进入 / 批准执行 / 空闲）使用统一恒定 ASSESS_PROTOCOL，
  // 消除 idle ↔ planning ↔ executing 间 system 文本变化与 phase=xxx 抖动（Issue #104）。
  const isBridgedAssess = tier === "assess" && (
    nativeGoverning
    || phase === "idle"
    || (phase === "planning" && (rec?.bridged === true || bridgedTier === "assess"))
    || (phase === "executing" && (rec?.resumedByNative === true || bridgedTier === "assess"))
  );
  if (pcOn && isBridgedAssess) {
    return merge([maxLine, ASSESS_PROTOCOL].filter(Boolean).join("\n"));
  }
  if (nativeGoverning) {
    if (tier === "assess") return merge([maxLine, ASSESS_POLICY].filter(Boolean).join("\n"));
    return merge(maxLine); // 原生计划模式在跑：其余档位整段让位，只留 Max 行
  }
  if (tier === "assess" && phase === "executing" && (rec?.resumedByNative === true || bridgedTier === "assess")) {
    return merge([head, scopeLine, maxLine, ASSESS_EXEC].filter(Boolean).join("\n"));
  }
  if (tier === "assess" && phase === "idle") {
    return merge([head, scopeLine, maxLine, ASSESS_IDLE].filter(Boolean).join("\n"));
  }
  // 未桥接的 assess 保留两阶段系统段；light 已在上方返回。
  const phaseBlock = phase === "planning" ? PHASE1 : phase === "executing" ? PHASE2 : "";
  // 收尾句按阶段给：规划阶段不能出现“然后实现”，否则与 PHASE 1 自相矛盾
  const tail = phase === "planning"
    ? "In this step produce only the plan and its artifacts; implementation starts in the next step."
    : "Then implement and run every acceptance check before delivering, and report the measured numbers.";
  // Max 独立于档位：即便关了档，只要开了 Max 就注入那一行
  if (body === null) return merge(maxLine);
  return merge([head, scopeLine, maxLine, phaseBlock, body, tail].filter(Boolean).join("\n"));
}
