import { randomUUID } from "node:crypto";
import { utf8TailStart } from "./spill.js?api=3";

// The UI is a separate optional plugin. Key by the actual live session object,
// never a caller-supplied session id, PID, directory or call id.
const key = Symbol.for("dsh-flash-sh/active-tasks@1");
const active = globalThis[key] ??= new WeakMap();
const LONG_MS = 10000;

function tail(stream) {
  if (!stream.total) return "";
  if (stream.raw || stream.invalidUtf8) return "[" + stream.total + " bytes, " + (stream.raw ? "raw" : "non-UTF-8") + "]";
  const bytes = stream.lastBytes;
  const start = utf8TailStart(bytes, 0);
  const end = bytes.length - (stream.utf8Need ? stream.total - stream.utf8SeqStart : 0);
  return bytes.toString("utf8", start, Math.max(start, end));
}

// Capture already keeps a bounded 4 KiB suffix for each stream. Decode it
// only for a real observer, never drain a DSH job's consuming output cursor.
export function trackProcess({ session, jobId, summary, timeoutMs, child, out, err, stop }) {
  const started = performance.now();
  let lastOutput = started;
  const elapsed = () => Math.round(performance.now() - started);
  const stats = () => {
    const now = performance.now();
    return {
      elapsedMs: Math.round(now - started), idleMs: Math.round(now - lastOutput),
      stdoutBytes: out.total, stderrBytes: err.total,
    };
  };
  let tasks, task;
  if (session && typeof session === "object" && typeof session.id === "string" && session.id) {
    tasks = active.get(session);
    if (!tasks) active.set(session, tasks = new Map());
    task = {
      id: randomUUID(),
      visible: () => elapsed() >= LONG_MS,
      get pid() { return child.exitCode === null && child.signalCode === null ? child.pid : null; },
      snapshot: () => ({
        id: task.id, jobId, summary, timeoutMs, ...stats(),
        stdout: tail(out), stderr: tail(err),
      }),
      stop,
    };
    tasks.set(task.id, task);
  }
  return {
    touch() { lastOutput = performance.now(); },
    stats,
    close() {
      if (task) tasks.delete(task.id);
    },
  };
}
