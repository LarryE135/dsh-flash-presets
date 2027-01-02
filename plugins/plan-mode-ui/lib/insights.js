// 会话诊断只在面板请求时折叠，绝不订阅 token 流、修改历史或投递提示。
import { createChecklist, isShell, resultId } from "./acceptance.js?api=4";

const count = n => Number.isSafeInteger(n) && n >= 0;
const isPtcRunner = name => name === "run_code" || name === "cua_run_code";
const WINDOW = 20000;
const PAGE = 256;

function argumentsOf(d) {
  const raw = d.arguments ?? d.args;
  if (typeof raw !== "string") return raw;
  if (raw.length > 131072) return;
  try { return JSON.parse(raw); } catch { return; }
}

function usageOf() {
  const u = { reported: 0, missing: 0, input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0, cacheRate: null };
  let cacheKnown = true;
  return {
    add(value) {
      if (!count(value?.inputTokens) || !count(value.outputTokens)) { u.missing++; return; }
      u.reported++;
      // DSH 的 inputTokens 不含缓存读写；reasoningTokens 已含在 outputTokens 中。
      u.input += value.inputTokens;
      u.output += value.outputTokens;
      if (!count(value.cacheReadTokens)) cacheKnown = false;
      const read = count(value.cacheReadTokens) ? value.cacheReadTokens : 0;
      const write = count(value.cacheWriteTokens) ? value.cacheWriteTokens : 0;
      u.cacheRead += read;
      u.cacheWrite += write;
      u.total += count(value.totalTokens) ? value.totalTokens : value.inputTokens + value.outputTokens + read + write;
    },
    view() {
      const input = u.input + u.cacheRead + u.cacheWrite;
      return { ...u, cacheRate: cacheKnown && input > 0 ? u.cacheRead / input : null };
    },
  };
}

// 只比较同一文件、同一起始行；向后翻页不算返工。路径仅存在于本次请求中。
function readTarget(args) {
  const path = args?.file_path ?? args?.path;
  if (typeof path !== "string" || !path || path.length > 2048) return null;
  return JSON.stringify([path, args.offset ?? 1]);
}

// #157: each host registry acknowledges its own user/message id. Observe
// committed neighbours only, without filtering pre-step messages or their ids.
function resetTool(event, message) {
  if (event.type !== "user/message" || message?.source?.kind !== "ptc-mode") return;
  const block = message.content?.[0];
  if (block?.type !== "text" || typeof block.text !== "string") return;
  return /^<system-reminder>\r?\nThis session has a fresh persistent PTC environment for `(run_code|cua_run_code)`\./.exec(block.text)?.[1];
}

function createFold(evidence) {
  const usage = usageOf();
  const checklist = createChecklist();
  const stats = {
    steps: 0, retries: 0, compactions: 0, compactionErrors: 0, prunes: 0, rereads: 0,
    repeatReads: 0, postCompactionReads: 0,
    calls: 0, timed: 0, toolMs: 0, failures: 0, ptcRuns: 0, ptcActions: 0, ptcFailures: 0,
    repeatedFailures: 0, redeclarations: 0, ptcResetPairs: 0,
  };
  let completedRunActions = 0;
  const calls = new Map(), nested = new Map();
  const reads = new Map(), pruned = new Set(), summaries = new Set();
  const lastReads = new Map();
  let recent = [], afterSummary = null, action = 0, lastFailure = null, lastSeq = -1;
  function start(d, event, inner) {
    const id = inner ? d.subCallId : d.callId;
    if (typeof id !== "string" || typeof d.name !== "string") return;
    const args = d.name === "read" || d.name === "exit_plan_mode" || isShell(d.name) ? argumentsOf(d) : null;
    const call = { name: d.name, time: event.time, args, root: d.rootCallId, reads: [] };
    (inner ? nested : calls).set(id, call);
    if (isPtcRunner(d.name)) return;
    checklist.start(call);
    action++;
    const target = d.name === "read" ? readTarget(args) : null;
    if (target) {
      const previous = lastReads.get(target);
      if (previous !== undefined && action - previous <= 4) stats.repeatReads++;
      lastReads.delete(target);
      lastReads.set(target, action);
      if (lastReads.size > 16) lastReads.delete(lastReads.keys().next().value);
      if (afterSummary && action <= afterSummary.until && afterSummary.locations.delete(target)) {
        stats.postCompactionReads++;
      }
      call.reads.push(target);
      const outer = inner && calls.get(d.rootCallId);
      if (outer) outer.reads.push(target);
      const hit = recent.findIndex(entry => entry.targets.has(target));
      if (hit >= 0) {
        stats.rereads++;
        recent[hit].targets.delete(target);
        if (recent[hit].targets.size === 0) recent.splice(hit, 1);
      }
    }
    recent = recent.filter(entry => --entry.remaining > 0);
  }

  function finish(d, event, inner) {
    if (event.surfaceOp?.op === "replace") return;
    const id = resultId(event);
    const pending = inner ? nested : calls;
    const call = pending.get(id);
    if (!call) return; // 截断窗口的孤立结果、prune 替换记录或重复投递
    pending.delete(id);
    const result = inner ? d : d.message ?? d;
    const value = evidence?.get(event.seq);
    const fact = value?.name === call.name ? value : undefined;
    const textParts = Array.isArray(result.content)
      ? result.content.filter(p => p?.type === "text" && typeof p.text === "string").map(p => p.text)
      : [];
    const text = textParts.length ? textParts.join("\n") : (typeof result.content?.[0]?.text === "string" ? result.content[0].text : undefined);
    const tail = typeof text === "string" ? text.slice(-512) : "";
    const shell = isShell(call.name);
    const marker = shell && /\[exit code: (?!0\])\-?\d+\]\s*$/.test(tail);
    const failed = result.isError === true || fact?.status === "failed" || fact?.status === "blocked" || (!fact && marker);
    if (inner) {
      // 子调用有完整起止就同时计总量与失败量，外层跨窗口或尚未结束也一样。
      stats.ptcActions++;
      if (failed) stats.ptcFailures++;
      const outer = calls.get(call.root);
      if (isPtcRunner(outer?.name)) outer.actions = (outer.actions ?? 0) + 1;
    } else {
      stats.calls++;
      if (failed) stats.failures++;
      if (count(event.time) && count(call.time) && event.time >= call.time) {
        stats.toolMs += event.time - call.time;
        stats.timed++;
      }
      if (isPtcRunner(call.name)) {
        stats.ptcRuns++;
        completedRunActions += call.actions ?? 0;
      }
      if (call.reads.length) reads.set(event.seq, call.reads);
    }
    // 同一连续失败只看稳定信号；外层成功的 run_code 不打断内层失败序列。
    if (failed) {
      const redeclared = isPtcRunner(call.name) && typeof text === "string"
        && /Identifier .{1,160} has already been declared/.test(text.slice(0, 512) + "\n" + tail);
      if (redeclared) stats.redeclarations++;
      const identity = redeclared ? "redeclared" : d.error?.code ?? (shell ? call.args?.command : null);
      const key = identity ? call.name + ":" + identity : null;
      if (key && key === lastFailure) stats.repeatedFailures++;
      lastFailure = key;
    } else if (!call.actions) lastFailure = null;
    checklist.result(call, result, fact, event.seq, d.error?.code);
  }

  let previousReset;
  function push(event) {
    if (!event || (count(event.seq) && event.seq <= lastSeq)) return;
    const d = event.data ?? event;
    const reset = resetTool(event, d);
    if (reset && previousReset && reset !== previousReset && event.seq === lastSeq + 1) {
      stats.ptcResetPairs++;
      previousReset = undefined;
    } else previousReset = reset;
    if (count(event.seq)) lastSeq = event.seq;
    switch (event.type) {
      case "turn/start":
        calls.clear(); nested.clear(); recent = []; lastFailure = null;
        lastReads.clear(); afterSummary = null;
        checklist.event(event.type, d);
        break;
      case "todo/write":
      case "plan/mode": checklist.event(event.type, d); break;
      case "step/end": stats.steps++; break;
      case "assistant/message": usage.add(d.usage); break;
      case "llm/retry": stats.retries++; break;
      case "compaction/summary":
        if (d.compactionId != null && summaries.has(d.compactionId)) break;
        if (d.compactionId != null) summaries.add(d.compactionId);
        stats.compactions++;
        // 与裁切重读是两种可重叠的观察，不能相加视作额外成本。
        afterSummary = { until: action + 4, locations: new Set(lastReads.keys()) };
        usage.add(d.usage);
        break;
      case "compaction/end":
        if (d.error) stats.compactionErrors++;
        break;
      case "compaction/prune": {
        const seqs = [];
        if (Array.isArray(d.shadowedSeqs)) {
          for (const s of d.shadowedSeqs) if (count(s)) seqs.push(s);
        } else if (d.shadowedRange && count(d.shadowedRange.start)) {
          const rStart = d.shadowedRange.start;
          const rEnd = count(d.shadowedRange.end) && d.shadowedRange.end >= rStart
            ? Math.min(d.shadowedRange.end, rStart + 4096)
            : rStart;
          for (let s = rStart; s <= rEnd; s++) seqs.push(s);
        }
        const fresh = [];
        for (const s of seqs) {
          if (!pruned.has(s)) { pruned.add(s); fresh.push(s); }
        }
        if (fresh.length === 0) break;
        stats.prunes++;
        const targetSet = new Set();
        for (const s of fresh) {
          const ts = reads.get(s);
          if (ts) for (const t of ts) targetSet.add(t);
        }
        if (targetSet.size > 0) recent.push({ targets: targetSet, remaining: 4 });
        break;
      }
      case "tool/call": start(d, event, false); break;
      case "tool/ptc-dispatch-start": start(d, event, true); break;
      case "tool/result": finish(d, event, false); break;
      case "tool/ptc-dispatch": finish(d, event, true); break;
    }
  }
  return { push, view: () => ({
    stats, usage: usage.view(), acceptance: checklist.view(),
    ptcActionsPerRun: stats.ptcRuns ? completedRunActions / stats.ptcRuns : null,
  }) };
}

// 取一次 seq 水位，逐页读当前分支自己的事件。0.2.x 没有异步 API 才用其同步快照。
export async function inspectSession(session, evidence) {
  const end = session.seq;
  const inherited = session.inheritedEventCount ?? 0;
  const read = session.readEvents ?? session.snapshotEvents;
  if (!count(end) || !count(inherited) || inherited > end || typeof read !== "function") return null;
  const start = Math.max(inherited, end - WINDOW);
  const fold = createFold(evidence);
  for (let offset = start; offset < end; offset += PAGE) {
    const limit = Math.min(offset + PAGE, end);
    const events = await read.call(session, offset, limit);
    if (!Array.isArray(events) || events.length !== limit - offset) return null;
    for (const event of events) fold.push(event);
  }
  return { ...fold.view(), events: end - start, partial: start > inherited };
}
