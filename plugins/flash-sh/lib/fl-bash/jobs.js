// DSH owns admission, output retention, job ids and per-agent access checks.
// This adapter never starts a second process or consumes the model's cursor.
import os from "node:os";
import path from "node:path";
import { Capture, SPILL_PREFIX } from "./spill.js?api=6";
import { isFrameUnsent, isReadFailed, isSpawnFailed } from "./standby.js?api=8";
export const BACKGROUND_SCHEMA = {
  type: "object", additionalProperties: false, required: ["kind", "jobId", "cwd"],
  properties: {
    kind: { type: "string", const: "background" },
    jobId: { type: "string" }, cwd: { type: "string" },
  },
};

// raw 在结束时才发送。即便用户只准内联 1 个字节，宿主也需要足够的空间
// 显示两个文件名和状态行。正文仍严格按 options.maxOutputBytes 选择内联或落盘。
function rawNoticeBytes() {
  const dir = path.join(os.tmpdir(), SPILL_PREFIX + "XXXXXX");
  const stem = "0".repeat(32);
  return Buffer.byteLength("partial raw in " + dir + ":\n" + stem + ".stdout.log\n" + stem + ".stderr.log" +
    "\n[status: completed, exit code: -2147483648 (timed out) (sandbox denied)]");
}

// DSH 合并 stdout、[stderr]、正文和状态后才从头截断，且读取会推进游标。
// 优先保留完整路径，长路径的公共目录只显示一次。只拿到部分字节时明确标出。
function recoveryText(captures, budget, incomplete) {
  Capture.saveForJob(captures);
  const saved = captures.filter(c => c.file);
  const missing = captures.filter(c => !c.file).map(c => c.label);
  const partial = incomplete || missing.length > 0 || saved.some(c => c.spilledBytes !== c.total);
  if (!saved.length) return "[raw output unavailable: spill failed or cap reached]";
  const prefix = (partial ? "partial raw" : "raw") + (missing.length ? " (" + missing.join(", ") + " unavailable)" : "");
  const paths = saved.map(c => c.file);
  const full = prefix + ":\n" + paths.join("\n");
  if (Buffer.byteLength(full) <= budget || paths.length === 1) return full;
  const dir = path.dirname(paths[0]);
  if (!paths.every(file => path.dirname(file) === dir)) return full;
  return prefix + " in " + dir + ":\n" + paths.map(file => path.basename(file)).join("\n");
}

export function startBackground(jobs, exec, options, description, signalFor, run, { resultMarks, renderRawStream }) {
  const owner = exec.agent?.id;
  if (typeof owner !== "string" || !owner || !jobs || typeof jobs.start !== "function" || typeof jobs.kill !== "function") {
    throw new Error("fl_bash: background execution requires a live agent and DSH jobs with job_output and job_kill");
  }
  exec.signal?.throwIfAborted();
  const jobId = jobs.start({
    kind: "fl_bash", label: options.command, owner,
    ...(typeof description === "string" ? { description } : {}),
    ...(exec.callId ? { toolCall: { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId } } : {}),
    outputLimitBytes: options.encoding === "raw" ? Math.max(options.maxOutputBytes, rawNoticeBytes()) : options.maxOutputBytes,
    run(job) {
      const cancel = new AbortController();
      // The tool call may end immediately after admission. Agent disposal and
      // plugin unload still cancel the process, as does the host's job_kill.
      const signal = signalFor ? signalFor(exec.agent, cancel.signal) : cancel.signal;
      const streams = new Map();
      const captures = new Map();
      let streamedBytes = 0;
      const channelState = (channel) => {
        let st = streams.get(channel);
        if (!st) {
          st = { decoder: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }), streamed: false, endedWithNewline: true };
          streams.set(channel, st);
        }
        return st;
      };
      let outputError;
      const append = (text, channel) => {
        if (text && !outputError) {
          try { job.append(text, { channel }); }
          catch (error) { outputError = error; }
        }
      };
      const onData = (stream, buffer) => {
        if (stream instanceof Capture) captures.set(stream.label, stream);
        if (stream.raw || stream.invalidUtf8) return;
        const st = channelState(stream.label);
        const text = st.decoder.decode(buffer, { stream: true });
        if (text) {
          st.streamed = true;
          st.endedWithNewline = text.endsWith("\n");
          streamedBytes += Buffer.byteLength(text);
          append(text, stream.label);
        }
      };
      const stopJob = () => {
        const stopReason = "Stopped from fl_bash monitor";
        try {
          const r = jobs.kill(job.id, owner, stopReason);
          if (r && typeof r.then === "function") {
            return r.then(
              (res) => {
                if (!res || res?.ok === false) cancel.abort(stopReason);
                return res;
              },
              () => {
                cancel.abort(stopReason);
                return false;
              },
            );
          }
          if (!r || r?.ok === false) cancel.abort(stopReason);
          return r;
        } catch {
          cancel.abort(stopReason);
          return false;
        }
      };
      const done = (async () => {
        try {
          signal.throwIfAborted();
          const r = await run({ ...options, signal, onData, jobId: job.id, stopJob });
          // Raw data and invalid sequences use Capture's byte-preserving final
          // representation. Never re-emit the preview of a streamed channel.
          const raw = r.encoding === "raw";
          const pending = { stdout: "", stderr: "" };
          for (const channel of ["stdout", "stderr"]) {
            const st = streams.get(channel);
            if (raw || r[channel + "InvalidUtf8"]) {
              const file = channel === "stdout" ? r.spillPath : r.stderrSpillPath;
              const bytes = r[channel + "Bytes"];
              if (!raw) {
                const prefix = st?.streamed && !st.endedWithNewline ? "\n" : "";
                pending[channel] = prefix + r[channel];
              } else {
                pending[channel] = renderRawStream(channel, bytes, r[channel], file);
              }
            } else {
              pending[channel] = st?.decoder.decode() ?? "";
            }
          }
          const notes = resultMarks(r, true).join("\n");
          if (notes) pending.stderr += "\n" + notes;
          const failure = isSpawnFailed(r) ? "could not start process" : isFrameUnsent(r) ? "script not sent" : isReadFailed(r) ? "output read failed" : "";
          const detail = (failure ? failure + "; " : "") + "exit code: " + r.exitCode +
            (r.timedOut ? " (timed out)" : "") + (r.sandbox?.denied ? " (sandbox denied)" : "");
          const status = failure ? "failed" : "completed";
          const budget = options.maxOutputBytes - Buffer.byteLength("\n[status: " + status + ", " + detail + "]");
          const out = streams.get("stdout"), err = streams.get("stderr");
          const hasStderr = pending.stderr || err?.streamed;
          const separator = pending.stdout ? !pending.stdout.endsWith("\n") : out?.streamed && !out.endedWithNewline;
          const trailingNewline = hasStderr
            ? (pending.stderr ? pending.stderr.endsWith("\n") : err.endedWithNewline)
            : (pending.stdout ? pending.stdout.endsWith("\n") : out?.streamed && out.endedWithNewline);
          const size = streamedBytes + Buffer.byteLength(pending.stdout) + Buffer.byteLength(pending.stderr) +
            (hasStderr ? Buffer.byteLength("[stderr]\n") + (separator ? 1 : 0) : 0) - (trailingNewline ? 1 : 0);
          if (!signal.aborted && captures.size && size > budget) {
            const text = recoveryText([...captures.values()], budget, r.pipeDrainTruncated || isReadFailed(r));
            // UTF-8 可能已分段读走，保留错误和沙箱诊断，把定位信息放在最后。
            const diagnostics = resultMarks(r, true, false).join("\n");
            const withNotes = diagnostics ? diagnostics + "\n" + text : text;
            if (streamedBytes) append("\n" + withNotes, "stderr");
            else append(Buffer.byteLength(withNotes) <= budget ? withNotes : text, "stdout");
          } else {
            append(pending.stdout, "stdout");
            append(pending.stderr, "stderr");
          }
          if (signal.aborted) return { status: "killed", detail: "cancelled" };
          if (failure) return { status, detail };
          if (outputError) return { status: "failed", detail: "job output unavailable; exit code: " + r.exitCode };
          return { status, exitCode: r.exitCode, detail };
        } catch (error) {
          return signal.aborted ? { status: "killed", detail: "cancelled" } :
            { status: "failed", detail: error instanceof Error ? error.message : String(error) };
        }
      })();
      return { done, cancel: reason => cancel.abort(reason) };
    },
  });
  return { kind: "background", jobId, cwd: options.cwd };
}
