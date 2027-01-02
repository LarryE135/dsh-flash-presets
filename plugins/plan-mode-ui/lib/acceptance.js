// 只读验收。DSH 的 tool/result 日志不含执行期 value，不能从 stdout 猜测成功。
// 只缓存短小的判据，按真实 Session 对象 + 结果事件序号关联；永远不保存命令或输出。
const SHELL = new Set(["bash", "pwsh", "fl_bash"]);
export const isShell = name => SHELL.has(name);
const BLOCKED = new Set(["APPROVAL_REJECTED", "APPROVAL_CANCELLED", "APPROVAL_UNAVAILABLE"]);
const MAX_ROWS = 24;
const MAX_PLAN_CHARS = 65536;
const APPROVED = "Plan approved — plan mode exited; carry out the plan starting with your next step.";

const SPILL_WARNING_RE = /^(?:(?:full (?:stdout|stderr) (?:not saved|saved only)|could not save the full (?:stdout|stderr))[^;]*)(?:;\s*(?:full (?:stdout|stderr) (?:not saved|saved only)|could not save the full (?:stdout|stderr))[^;]*)*$/;

function outcome(name, result) {
  if (isShell(name) && BLOCKED.has(result?.error?.info?.code)) return { status: "blocked" };
  if (result?.isError !== false) return null;
  const v = result.value;
  if (name === "exit_plan_mode") return { approved: v?.approved === true };
  if (!isShell(name) || !v || (v.kind && v.kind !== "foreground")) return null;
  const spillOnlyError = typeof v.error === "string" && SPILL_WARNING_RE.test(v.error.trim());
  if (v.started === false || v.sandbox?.denied || v.sandbox?.runnerFailed || v.timedOut || v.aborted || v.stopped
      || v.cancelled || v.canceled || v.signal || (v.error && !spillOnlyError)) {
    return { status: "blocked" };
  }
  if (!Number.isInteger(v.exitCode) || v.timedOut !== false) return null;
  return { status: v.exitCode === 0 ? "verified" : "failed", exitCode: v.exitCode };
}

export function resultId(event) {
  const d = event?.data ?? event;
  return event?.type === "tool/ptc-dispatch" ? d?.subCallId
    : d?.message?.source?.callId ?? d?.message?.toolCallId ?? d?.callId;
}

function remember(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 256) map.delete(map.keys().next().value);
}

export function createEvidence() {
  const sessions = new WeakMap();
  function stateOf(session) {
    if (!session || typeof session !== "object") return;
    if (session.delegationDepth > 0 || session.header?.delegationDepth > 0 || session.header?.origin === "subagent" || session.origin === "subagent") return;
    let state = sessions.get(session);
    if (!state) {
      state = { pending: new Map(), committed: new Map() };
      sessions.set(session, state);
    }
    return state;
  }
  return {
    start(session, event) {
      const d = event.data ?? event;
      if (event.type === "turn/start") {
        const state = stateOf(session);
        if (state) {
          state.pending.clear();
          state.turn = event.turn ?? d.turn;
        }
        return;
      }
      const inner = event.type === "tool/ptc-dispatch-start";
      const id = inner ? d.subCallId : d.callId;
      if (typeof id !== "string") return;
      const state = stateOf(session);
      if (!state) return;
      // 每个开始事件创建新的调用记录，即使 ID 相同、上次提交丢失或新调用没有判据。
      remember(state.pending, id, { name: d.name, inner, turn: event.turn ?? d.turn ?? state.turn, seq: event.seq });
    },
    bind(exec) {
      const call = sessions.get(exec?.agent?.session)?.pending.get(exec?.callId);
      if (call && call.name === exec.name) call.token = exec.token;
    },
    observe(exec, result) {
      const session = exec?.agent?.session;
      if (typeof exec?.callId !== "string") return;
      const state = stateOf(session);
      if (!state) return;
      const call = state.pending.get(exec.callId) ?? { turn: exec.turn ?? state.turn };
      if ((call.token !== undefined && call.token !== exec.token)
          || (call.turn !== undefined && exec.turn !== undefined && call.turn !== exec.turn)) return;
      const fact = exec.signal?.aborted || exec.arguments?.background || exec.arguments?.run_in_background
        ? null : outcome(exec.name, result);
      call.fact = fact && (!call.name || call.name === exec.name) ? { name: exec.name, ...fact } : null;
      remember(state.pending, exec.callId, call);
    },
    commit(session, event) {
      const state = sessions.get(session);
      if (!state || event.surfaceOp?.op === "replace") return;
      const id = resultId(event);
      const call = state.pending.get(id);
      const turn = event.turn ?? event.data?.turn ?? state.turn;
      if (!call || (call.turn !== undefined && turn !== undefined && call.turn !== turn)
          || (call.inner !== undefined && call.inner !== (event.type === "tool/ptc-dispatch"))
          || (Number.isSafeInteger(event.seq) && event.seq <= call.seq)) return;
      state.pending.delete(id);
      if (call.fact && Number.isSafeInteger(event.seq)) remember(state.committed, event.seq, call.fact);
      return call.fact;
    },
    forSession: (session) => sessions.get(session)?.committed,
    forget: (session) => sessions.delete(session),
  };
}

const ACCEPTANCE_RE = /验收|验证|测试|acceptance|validation|verification|\btests?\b/i;

// 优先使用明确的验收段，其次是 Markdown 任务框，最后才是计划的普通列表。
// 代码块、正文和助手总结不能自动变成勾选项。
function planRows(markdown) {
  if (typeof markdown !== "string") return [];
  const subChecks = [], topChecks = [], boxes = [], steps = [];
  let fence = "", acceptanceLevel = 0, inTopAcceptance = false, topTitleOpen = false, topHasOtherSubheading = false, seenHeading = false;
  let pending;
  function flush(cut = false) {
    if (!pending) return;
    // 解析上限可能恰好落在命令末尾。被截断的项目不能与独立命令或已完成待办相匹配。
    const item = pending.parts.join(" ") + (cut ? "…" : "");
    if (acceptanceLevel) {
      if (subChecks.length <= MAX_ROWS) subChecks.push(item);
    } else {
      if (inTopAcceptance && topChecks.length <= MAX_ROWS) topChecks.push(item);
      const list = pending.box ? boxes : steps;
      if (list.length <= MAX_ROWS) list.push(item);
    }
    pending = undefined;
  }
  for (const line of markdown.slice(0, MAX_PLAN_CHARS).split(/\r?\n/)) {
    if (!fence) {
      const openMatch = /^\s*(?:(`{3,})[^`]*$|(~{3,}))/.exec(line);
      const openDelim = openMatch?.[1] ?? openMatch?.[2];
      if (openDelim) { flush(); fence = openDelim; continue; }
    } else {
      const closeDelim = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (closeDelim && closeDelim[0] === fence[0] && closeDelim.length >= fence.length) fence = "";
      continue;
    }
    const heading = /^ {0,3}(#{1,6})(?:\s|$)/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      const matches = ACCEPTANCE_RE.test(line);
      if (level === 1) {
        if (seenHeading) {
          // 多 H1 文档中后续 H1 是独立一级章节（如 # 实现方案 ... # 验收标准），命中验收关键词时按正式验收段收集。
          inTopAcceptance = false;
          topTitleOpen = false;
          acceptanceLevel = matches ? 1 : 0;
        } else {
          // 首个 H1 文档标题仅覆盖其直接下属项，不得锁死后续非验收的 H2+ 章节。
          acceptanceLevel = 0;
          inTopAcceptance = matches;
          topTitleOpen = matches;
          topHasOtherSubheading = false;
        }
      } else if (acceptanceLevel && level > acceptanceLevel) {
        // 验收段包括更深层子标题（#144）。只有同级或更高层级的标题才结束这一段。
        // 锚定最外层验收标题的层级：内部嵌套出现的验收/测试子标题不得覆盖或收紧 acceptanceLevel。
      } else {
        inTopAcceptance = false;
        if (matches) {
          acceptanceLevel = level;
        } else {
          acceptanceLevel = 0;
          if (topTitleOpen) topHasOtherSubheading = true;
        }
      }
      seenHeading = true;
      continue;
    }
    // 四空格或制表符缩进的代码示例不能另起验收项。
    const match = /^( {0,3}(?:[-*+]|\d+[.)、])\s+)(?:\[([ xX])\]\s+)?(.+)/.exec(line);
    if (match) {
      flush();
      const item = match[3].trim();
      if (item) pending = { box: match[2] !== undefined, indent: match[1].length, parts: [item] };
    } else if (pending) {
      const text = line.trim();
      if (!text) pending.blank = true;
      else if (/^ {0,3}(?:#|>|-{3,}\s*$)/.test(line)
          || (pending.blank && line.search(/\S/) < pending.indent)) flush();
      else {
        pending.parts.push(text);
        pending.blank = false;
      }
    }
  }
  flush(markdown.length > MAX_PLAN_CHARS);
  const checks = subChecks.length ? subChecks : (!topHasOtherSubheading && topChecks.length ? topChecks : []);
  return checks.length ? checks : boxes.length ? boxes : steps;
}

function commandFor(label) {
  // 不把“测试通过且部署正常”中的单个成功命令当作整项验收。
  return /^(?:(?:运行|执行|run)\s*[:：]?\s*)?`([^`\r\n]+)`[。.]?$/i.exec(label)?.[1]?.trim();
}

export function createChecklist() {
  let plan = [], todos = [], planTruncated = false, todosTruncated = false, sourceTruncated = false;
  const completed = new Map();
  const commands = new Map();
  function reset() {
    plan = [];
    todos = [];
    completed.clear();
    planTruncated = todosTruncated = sourceTruncated = false;
    commands.clear();
  }
  function trackCommands() {
    const current = new Set((plan.length ? plan : todos.map(t => t.content.trim())).map(commandFor).filter(Boolean));
    for (const key of commands.keys()) if (!current.has(key)) commands.delete(key);
    for (const key of current) if (!commands.has(key)) commands.set(key, null);
  }
  return {
    event(type, d) {
      if (type === "turn/start" || (type === "plan/mode" && d.active === true)) reset();
      if (type !== "todo/write" || !Array.isArray(d.todos)) return;
      todos = [];
      todosTruncated = false;
      completed.clear();
      for (const todo of d.todos) {
        if (typeof todo?.content !== "string" || !todo.content.trim()) continue;
        const label = todo.content.trim();
        completed.set(label, todo.status === "completed" && completed.get(label) !== false);
        if (todos.length < MAX_ROWS) todos.push(todo);
        else todosTruncated = true;
      }
      trackCommands();
    },
    start(call) {
      if (!isShell(call.name) || !commands.size || typeof call.args?.command !== "string") return;
      const command = call.args.command.trim();
      if (!commands.has(command)) return;
      // 只认清单建立后发起的最近一次调用。重跑时立即作废旧结论，迟到的结果不能覆盖新结论。
      call.attempt = {};
      commands.set(command, call.attempt);
    },
    result(call, result, fact, seq, code) {
      if (call.name === "exit_plan_mode") {
        // 历史回放只接受原生工具的完整批准回执，不根据 plan/mode 关闭或模型措辞推断。
        const content = result.content;
        const approved = fact ? fact.approved === true : content?.length === 1
          && content[0]?.type === "text" && content[0].text === APPROVED;
        if (result.isError === false && approved) {
          // 只清掉审批前的命令结论。纯正文或代码块没有计划项时仍显示本轮的待办。
          commands.clear();
          const rows = planRows(call.args?.plan);
          sourceTruncated = typeof call.args?.plan === "string" && call.args.plan.length > MAX_PLAN_CHARS;
          planTruncated = rows.length > MAX_ROWS;
          plan = rows.slice(0, MAX_ROWS);
          trackCommands();
        }
        return;
      }
      if (!call.attempt) return;
      const record = BLOCKED.has(code) || fact?.status === "blocked" ? { status: "blocked" }
        : result.isError === true ? { status: "failed" } : fact;
      if (record?.status) {
        call.attempt.evidence = { status: record.status, tool: call.name, seq, exitCode: record.exitCode };
      }
    },
    view() {
      const labels = plan.length ? plan : todos.map(t => t.content.trim());
      const rowsTruncated = plan.length ? planTruncated : todosTruncated;
      const rows = labels.map((label, i) => {
        const evidence = commands.get(commandFor(label))?.evidence;
        // 同名待办可以有不同状态。映射到计划时，只有全部同名项完成才标记。
        const claimed = plan.length ? completed.get(label) : todos[i].status === "completed";
        const status = claimed ? "claimed" : "unchecked";
        return { label: label.length > 180 ? label.slice(0, 179) + "…" : label, status, ...evidence };
      });
      return { source: plan.length ? "plan" : rows.length ? "todos" : "none",
        truncated: sourceTruncated || rowsTruncated, sourceTruncated, rowsTruncated, rows };
    },
  };
}
