import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { admitHostRequest, readBody, readService, sameOrigin, sendJson } from "./host-auth.js";
import { isSafeSessionId } from "./plan-store.js";

const key = Symbol.for("dsh-flash-sh/active-tasks@1");
const run = promisify(execFile);
const samples = new WeakMap();

function sessionOf(ctx, agents, id) {
  const registry = readService(ctx, "agents");
  const agent = typeof registry?.get === "function" ? registry.get(id) : agents.get("id:" + id);
  const s = agent?.session;
  if (!s || s.id !== id || s.delegationDepth > 0 || s.header?.delegationDepth > 0 || s.header?.origin === "subagent") return;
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
  const children = new Map();
  let root;
  for (const row of rows) {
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
      pid: row.ProcessId, depth, name: String(row.Name).slice(0, 96),
      memoryMiB: Math.round(Number(row.WorkingSetSize) / 1048576),
      cpuSeconds: Math.round((Number(row.KernelModeTime) + Number(row.UserModeTime)) / 100000) / 100,
    });
    for (const child of children.get(row.ProcessId) ?? []) {
      if (child.Born >= row.Born) queue.push([child, depth + 1]);
    }
  }
  return tree;
}

export async function sampleProcesses(pid, signal) {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0) return [];
  const root = process.env.SystemRoot;
  if (!/^[A-Za-z]:[\\/]/.test(root)) return [];
  const exe = win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference='Stop'",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate | " +
    "Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,@{n='Born';e={$_.CreationDate.Ticks}} | ConvertTo-Json -Compress",
  ].join("\n");
  const { stdout } = await run(exe, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { signal, cwd: win32.dirname(exe), windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 });
  return processTree(JSON.parse(stdout), pid);
}

async function sample(task, res, sampler) {
  const pid = task.pid;
  if (!pid) return [];
  const prev = samples.get(task);
  if (prev && (prev.pending || performance.now() - prev.at < 3000)) return prev.value;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once?.("close", cancel);
  const entry = { at: performance.now(), value: null, pending: true };
  entry.value = Promise.resolve().then(() => sampler(pid, controller.signal))
    .then(rows => task.pid === pid ? rows : []).catch(() => []).finally(() => {
      entry.pending = false;
      res.off?.("close", cancel);
    });
  samples.set(task, entry);
  return entry.value;
}

export function createMonitorHandler(ctx, agents, { abort = false, sampler = sampleProcesses } = {}) {
  return async function monitor(req, res, peer) {
    const fail = (status, message) => sendJson(res, status, { ok: false, message });
    const auth = admitHostRequest(ctx, req, peer);
    if (!auth.ok) return fail(auth.status, auth.message);
    if (req.method !== (abort ? "POST" : "GET")) return fail(405, "method not allowed");
    if (!sameOrigin(req, req.method) || req.headers["x-plan-mode-client"] !== "1") return fail(403, "forbidden");
    let params;
    try { params = new URL(req.url, "http://localhost").searchParams; }
    catch { return fail(400, "invalid url"); }
    const id = params.get("session");
    if (!isSafeSessionId(id) || params.getAll("session").length !== 1) return fail(400, "session required");
    try {
      const session = sessionOf(ctx, agents, id);
      if (!session) return fail(404, "session unavailable");
      if (abort) {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return fail(415, "JSON required");
        const body = await readBody(req);
        if (!body.ok) return fail(body.tooLarge ? 413 : 400, "invalid request");
        let taskId;
        try { taskId = JSON.parse(body.text)?.taskId; } catch {}
        if (typeof taskId !== "string" || !taskId) return fail(400, "taskId required");
        if (sessionOf(ctx, agents, id) !== session) return fail(404, "session unavailable");
        const task = tasksFor(session).find(t => t.id === taskId);
        if (!task) return fail(404, "task unavailable");
        task.stop();
        return sendJson(res, 202, { ok: true, session: id });
      }
      const selected = params.get("processes");
      const task = selected && tasksFor(session).find(t => t.id === selected);
      const processes = task ? await sample(task, res, sampler) : undefined;
      if (sessionOf(ctx, agents, id) !== session) return fail(404, "session unavailable");
      const tasks = tasksFor(session).slice(0, 32).map(t => ({
        ...t.snapshot(), ...(t === task ? { processes, degraded: processes.length === 0 } : {}),
      }));
      return sendJson(res, 200, { ok: true, session: id, tasks });
    } catch { return fail(503, "monitor unavailable"); }
  };
}
