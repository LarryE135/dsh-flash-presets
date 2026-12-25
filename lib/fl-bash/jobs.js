// DSH owns admission, output retention, job ids and per-agent access checks.
// This adapter never starts a second process or consumes the model's cursor.
export const BACKGROUND_SCHEMA = {
  type: "object", additionalProperties: false, required: ["kind", "jobId", "cwd"],
  properties: {
    kind: { type: "string", const: "background" },
    jobId: { type: "string" }, cwd: { type: "string" },
  },
};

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
    outputLimitBytes: options.maxOutputBytes,
    run(job) {
      const cancel = new AbortController();
      // The tool call may end immediately after admission. Agent disposal and
      // plugin unload still cancel the process, as does the host's job_kill.
      const signal = signalFor ? signalFor(exec.agent, cancel.signal) : cancel.signal;
      const streams = new Map();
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
        if (stream.raw || stream.invalidUtf8) return;
        const st = channelState(stream.label);
        const text = st.decoder.decode(buffer, { stream: true });
        if (text) {
          st.streamed = true;
          st.endedWithNewline = text.endsWith("\n");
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
          for (const channel of ["stdout", "stderr"]) {
            const st = streams.get(channel);
            if (raw || r[channel + "InvalidUtf8"]) {
              const file = channel === "stdout" ? r.spillPath : r.stderrSpillPath;
              const bytes = r[channel + "Bytes"];
              if (!raw) {
                const prefix = st?.streamed && !st.endedWithNewline ? "\n" : "";
                append(prefix + r[channel], channel);
              } else {
                append(renderRawStream(channel, bytes, r[channel], file), channel);
              }
            } else {
              append(st?.decoder.decode(), channel);
            }
          }
          const notes = resultMarks(r, true).join("\n");
          if (notes) append("\n" + notes, "stderr");
          if (signal.aborted) return { status: "killed", detail: "cancelled" };
          if (outputError) return { status: "failed", detail: "job output unavailable; exit code: " + r.exitCode };
          return { status: "completed", exitCode: r.exitCode,
            detail: "exit code: " + r.exitCode + (r.timedOut ? " (timed out)" : "") + (r.sandbox?.denied ? " (sandbox denied)" : "") };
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
