import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { admitHostRequest, readBody, readService, sameOrigin, sendJson } from "./host-auth.js?api=3";
import { isSafeSessionId } from "./plan-store.js?api=4";
import { createSessionInspector } from "./plan-paths.js?api=4";

const key = Symbol.for("dsh-flash-sh/active-tasks@1");
const { isSubagent } = createSessionInspector();
const PAGE_SIZE = 32;
const run = promisify(execFile);
const SAMPLE_TTL_MS = 3000;
const samples = new WeakMap();
let globalSnapshots = new WeakMap();

const finiteOrZero = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

function sessionOf(ctx, agents, id) {
  let registry;
  try { registry = readService(ctx, "agents"); } catch { registry = undefined; }
  const agent = typeof registry?.get === "function" ? registry.get(id) : agents.get("id:" + id);
  const s = agent?.session;
  if (!s || s.id !== id || isSubagent(s)) return;
  return s;
}

function tasksFor(session) {
  const live = globalThis[key]?.get(session);
  return live ? [...live.values()].filter(task => task.visible()) : [];
}

export function longTaskCount(ctx, agents, id) {
  if (!id) return 0;
  try { return tasksFor(sessionOf(ctx, agents, id)).length; }
  catch { return 0; }
}

// No command lines, user arguments, paths, or caller-supplied process ids.
// Compare creation times to reject stale parent links after PID reuse.
export function processTree(rows, rootPid) {
  const list = Array.isArray(rows) ? rows : (rows && typeof rows === "object" ? [rows] : []);
  const children = new Map();
  let root;
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    if (row.ProcessId === rootPid) root = row;
    if (!children.has(row.ParentProcessId)) children.set(row.ParentProcessId, []);
    children.get(row.ParentProcessId).push(row);
  }
  if (!root) return [];
  const queue = [[root, 0]], seen = new Set(), tree = [];
  for (const [row, depth] of queue) {
    if (tree.length >= 64) break;
    if (seen.has(row.ProcessId)) continue;
    seen.add(row.ProcessId);
    tree.push({
      pid: row.ProcessId, depth, name: row.Name == null ? "" : String(row.Name).slice(0, 96),
      memoryMiB: Math.round(finiteOrZero(row.WorkingSetSize) / 1048576),
      cpuSeconds: Math.round((finiteOrZero(row.KernelModeTime) + finiteOrZero(row.UserModeTime)) / 100000) / 100,
    });
    for (const child of children.get(row.ProcessId) ?? []) {
      if (typeof child.Born === "number" && Number.isFinite(child.Born)
          && typeof row.Born === "number" && Number.isFinite(row.Born)
          && child.Born >= row.Born) {
        queue.push([child, depth + 1]);
      }
    }
  }
  return tree;
}

async function fetchProcessRows(signal) {
  if (process.platform !== "win32") return [];
  const root = process.env.SystemRoot;
  if (!/^[A-Za-z]:[\\/]/.test(root)) return [];
  const exe = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ProgressPreference='SilentlyContinue';",
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate | " +
    "Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,@{n='Born';e={$_.CreationDate.Ticks}} | ConvertTo-Json -Compress",
  ].join("\n");
  const { stdout } = await run(exe, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { signal, cwd: win32.dirname(exe), windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" ? [parsed] : []);
}

export async function sampleProcesses(pid, signal) {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0) return [];
  return processTree(await fetchProcessRows(signal), pid);
}

function resClosed(res) {
  return res?.destroyed === true || res?.writableEnded === true;
}

function attachWaiter(entry, res, evict) {
  if (resClosed(res)) return false;
  const waiter = { res, onClose: null };
  const onClose = () => {
    if (!entry.waiters.delete(waiter)) return;
    if (entry.pending && entry.waiters.size === 0) {
      evict(entry);
      entry.controller.abort();
    }
  };
  waiter.onClose = onClose;
  entry.waiters.add(waiter);
  res?.once?.("close", onClose);
  return true;
}

function detachWaiters(entry) {
  for (const waiter of entry.waiters) {
    const r = waiter.res;
    if (typeof r?.off === "function") r.off("close", waiter.onClose);
    else if (typeof r?.removeListener === "function") r.removeListener("close", waiter.onClose);
  }
  entry.waiters.clear();
}

function runCoalesced(getEntry, setEntry, deleteEntry, res, load, isValid) {
  if (resClosed(res)) return Promise.resolve([]);
  const prev = getEntry();
  if (prev) {
    if (prev.pending && !prev.controller.signal.aborted) {
      if (!attachWaiter(prev, res, deleteEntry)) return Promise.resolve([]);
      return prev.value;
    }
    if (!prev.pending && performance.now() - prev.at < SAMPLE_TTL_MS) {
      return prev.value;
    }
  }
  const entry = {
    at: 0,
    pending: true,
    controller: new AbortController(),
    waiters: new Set(),
    value: null,
  };
  setEntry(entry);
  attachWaiter(entry, res, deleteEntry);
  entry.value = Promise.resolve()
    .then(() => load(entry.controller.signal))
    .then(
      (rows) => {
        if (entry.controller.signal.aborted || !isValid(rows)) {
          deleteEntry(entry);
          return [];
        }
        entry.at = performance.now();
        return rows;
      },
      () => {
        deleteEntry(entry);
        return [];
      },
    )
    .finally(() => {
      entry.pending = false;
      detachWaiters(entry);
    });
  return entry.value;
}

async function sample(task, res, sampler, fetchRows) {
  if (resClosed(res)) return [];
  const pid = task.pid;
  if (!pid) return [];
  if (sampler === sampleProcesses) {
    if ((fetchRows === fetchProcessRows && process.platform !== "win32") || !Number.isSafeInteger(pid) || pid <= 0) return [];
    const rows = await runCoalesced(
      () => globalSnapshots.get(fetchRows),
      (entry) => { globalSnapshots.set(fetchRows, entry); },
      (entry) => { if (globalSnapshots.get(fetchRows) === entry) globalSnapshots.delete(fetchRows); },
      res,
      async (signal) => {
        const raw = await fetchRows(signal);
        return Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? [raw] : []);
      },
      (rows) => Array.isArray(rows) && rows.length > 0,
    );
    return task.pid === pid && rows.length > 0 ? processTree(rows, pid) : [];
  }
  return runCoalesced(
    () => {
      const prev = samples.get(task);
      return prev && prev.pid === pid ? prev : undefined;
    },
    (entry) => { entry.pid = pid; samples.set(task, entry); },
    (entry) => { if (samples.get(task) === entry) samples.delete(task); },
    res,
    (signal) => sampler(pid, signal),
    (rows) => task.pid === pid && Array.isArray(rows) && rows.length > 0,
  );
}

export function createMonitorHandler(ctx, agents, { abort = false, sampler = sampleProcesses, _fetchRows = fetchProcessRows, alive = () => true } = {}) {
  return async function monitor(req, res, peer) {
    const fail = (status, message) => sendJson(res, status, { ok: false, message });
    if (!alive()) return fail(409, "plugin detached");
    const auth = admitHostRequest(ctx, req, peer);
    if (!auth.ok) return fail(auth.status, auth.message);
    if (req.method !== (abort ? "POST" : "GET")) return fail(405, "method not allowed");
    if (!sameOrigin(req, req.method) || req.headers["x-plan-mode-client"] !== "1") return fail(403, "forbidden");
    let params;
    try { params = new URL(req.url, "http://localhost").searchParams; }
    catch { return fail(400, "invalid url"); }
    const id = params.get("session");
    if (!isSafeSessionId(id) || params.getAll("session").length !== 1) return fail(400, "session required");
    const offsets = params.getAll("offset");
    let offset = Number(offsets[0] ?? 0);
    if (offsets.length > 1 || !/^\d+$/.test(offsets[0] ?? "0") || !Number.isSafeInteger(offset)) return fail(400, "invalid offset");
    try {
      const session = sessionOf(ctx, agents, id);
      if (!session) return fail(404, "session unavailable");
      if (abort) {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return fail(415, "JSON required");
        const body = await readBody(req);
        if (!alive()) return fail(409, "plugin detached");
        if (!body.ok) {
          if (body.tooLarge) {
            sendJson(res, 413, { ok: false, message: "invalid request" }, { connection: "close" });
            try { req.resume?.(); } catch {}
            return;
          }
          return sendJson(res, 400, { ok: false, message: "invalid request" }, { connection: "close" });
        }
        let taskId;
        try { taskId = JSON.parse(body.text)?.taskId; } catch {}
        if (typeof taskId !== "string" || !taskId) return fail(400, "taskId required");
        if (sessionOf(ctx, agents, id) !== session) return fail(404, "session unavailable");
        const task = tasksFor(session).find(t => t.id === taskId);
        if (!task) return fail(404, "task unavailable");
        if (!alive()) return fail(409, "plugin detached");
        await task.stop();
        if (!alive()) return fail(409, "plugin detached");
        samples.delete(task);
        globalSnapshots.delete(_fetchRows);
        globalSnapshots = new WeakMap();
        return sendJson(res, 202, { ok: true, session: id });
      }
      const selected = params.get("processes");
      const task = selected && tasksFor(session).find(t => t.id === selected);
      const processes = task ? await sample(task, res, sampler, _fetchRows) : undefined;
      if (!alive()) return fail(409, "plugin detached");
      if (sessionOf(ctx, agents, id) !== session) return fail(404, "session unavailable");
      // 采样期间任务可能已结束。以最新列表为准，返回包含目标的实际页，避免挤掉页尾任务。
      const visible = tasksFor(session);
      const total = visible.length;
      const index = task ? visible.indexOf(task) : -1;
      if (index >= 0 && (index < offset || index >= offset + PAGE_SIZE)) {
        offset = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
      } else if (offset >= total) {
        offset = Math.floor(Math.max(0, total - 1) / PAGE_SIZE) * PAGE_SIZE;
      }
      const tasks = visible.slice(offset, offset + PAGE_SIZE).map(t => ({
        ...t.snapshot(), ...(t === task ? { processes, degraded: processes.length === 0 } : {}),
      }));
      return sendJson(res, 200, { ok: true, session: id, tasks, total, offset });
    } catch { return fail(503, "monitor unavailable"); }
  };
}
