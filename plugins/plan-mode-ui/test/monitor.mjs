import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { createMonitorHandler, longTaskCount, processTree } from "../lib/monitor-route.js";

const row = (ProcessId, ParentProcessId, Born) => ({
  ProcessId, ParentProcessId, Born, Name: "p" + ProcessId, WorkingSetSize: 2097152,
  KernelModeTime: 1000000, UserModeTime: 2000000, CommandLine: "PRIVATE",
});
const rows = [row(99, 0, 1), row(1, 99, 10), row(2, 1, 12), row(3, 1, 8), row(4, 2, 12)];
const tree = processTree(rows, 1);
assert.deepEqual(tree.map(p => [p.pid, p.depth]), [[1, 0], [2, 1], [4, 2]]);
assert.equal(tree[0].memoryMiB, 2);
assert.equal(tree[0].cpuSeconds, 0.3);
assert.doesNotMatch(JSON.stringify(tree), /PRIVATE/);
assert.deepEqual(processTree(rows, 101), []);
assert.equal(processTree([row(1, 2, 1), row(2, 1, 1)], 1).length, 2);
assert.equal(processTree([row(1, 0, 1), ...Array.from({ length: 80 }, (_, i) => row(i + 2, 1, 2))], 1).length, 64);

// P3-13: single-object rows, finite numeric Born checks, and non-finite metrics default to 0.
{
  const single = processTree(row(7, 0, 10), 7);
  assert.deepEqual(single.map(p => [p.pid, p.depth]), [[7, 0]]);
  assert.deepEqual(processTree(null, 7), []);
  assert.deepEqual(processTree(undefined, 7), []);
  const badMetrics = processTree([
    { ProcessId: 10, ParentProcessId: 0, Born: 100, Name: "root", WorkingSetSize: "bad", KernelModeTime: undefined, UserModeTime: Infinity },
    { ProcessId: 11, ParentProcessId: 10, Born: null, Name: "null-born", WorkingSetSize: 0, KernelModeTime: 0, UserModeTime: 0 },
    { ProcessId: 12, ParentProcessId: 10, Born: NaN, Name: "nan-born", WorkingSetSize: 0, KernelModeTime: 0, UserModeTime: 0 },
    { ProcessId: 13, ParentProcessId: 10, Born: 105, Name: "ok-child", WorkingSetSize: null, KernelModeTime: NaN, UserModeTime: 100000 },
  ], 10);
  assert.deepEqual(badMetrics.map(p => p.pid), [10, 13], "non-finite/null Born must not link as child");
  assert.equal(badMetrics[0].memoryMiB, 0);
  assert.equal(badMetrics[0].cpuSeconds, 0);
  assert.equal(badMetrics[1].memoryMiB, 0);
  assert.equal(badMetrics[1].cpuSeconds, 0.01);
  // Both parent and child Born null must NOT pass null >= null.
  const bothNullBorn = processTree([
    { ProcessId: 20, ParentProcessId: 0, Born: null, Name: "p" },
    { ProcessId: 21, ParentProcessId: 20, Born: null, Name: "c" },
  ], 20);
  assert.deepEqual(bothNullBorn.map(p => p.pid), [20]);
}

const session = { id: "one" };
const agents = new Map([["id:one", { session }]]);
const key = Symbol.for("dsh-flash-sh/active-tasks@1");
const active = globalThis[key] ??= new WeakMap();
const make = id => ({ id, pid: 1, visible: () => true, snapshot: () => ({ id, stdout: "secret" }) });
const live = new Map(["a", "b", "c", "d"].map(id => [id, make(id)]));
active.set(session, live);
let samples = 0, release;
const sampler = async (pid, signal) => {
  samples++;
  assert.equal(pid, 1);
  if (samples === 1) return tree;
  if (samples === 2) throw Error("unavailable");
  if (samples === 3) return new Promise(resolve => signal.addEventListener("abort", () => resolve([])));
  return new Promise(resolve => { release = resolve; });
};
const handler = createMonitorHandler({}, agents, { sampler });
async function request(query = "", res = new EventEmitter()) {
  const req = { method: "GET", url: "/?session=one" + query, headers: { host: "localhost", "x-plan-mode-client": "1" } };
  let result;
  res.end = text => { result = JSON.parse(text); };
  await handler(req, res, { principal: { kind: "owner" } });
  return result;
}

await request();
await request("&processes=unknown");
assert.equal(samples, 0);
const [a, b] = await Promise.all([request("&processes=a"), request("&processes=a")]);
assert.equal(samples, 1);
assert.deepEqual(a.tasks[0].processes, tree);
assert.deepEqual(a, b);
assert(!a.tasks[1].processes);
const failed = await request("&processes=b");
assert.equal(failed.tasks[1].degraded, true);
assert.equal(failed.tasks[1].stdout, "secret");
const closed = new EventEmitter();
const pending = request("&processes=c", closed);
await Promise.resolve();
closed.emit("close");
assert.equal((await pending).tasks[2].degraded, true);
const raced = request("&processes=d");
await Promise.resolve();
agents.set("id:one", { session: { id: "one" } });
release(tree);
const stale = await raced;
assert.equal(stale.ok, false);
assert.doesNotMatch(JSON.stringify(stale), /secret/);
assert.deepEqual((await request()).tasks, []);

// P1-6: shared sample ref-counted waiter abort & never poisoning cache on abort/error/empty/pid-change.
{
  const s2 = { id: "two" };
  const a2 = new Map([["id:two", { session: s2 }]]);
  const task1 = make("t1");
  const task2 = make("t2");
  const task3 = make("t3");
  const task4 = make("t4");
  active.set(s2, new Map([["t1", task1], ["t2", task2], ["t3", task3], ["t4", task4]]));
  let calls = 0;
  let abortedCount = 0;
  let resolveSlow;
  const customSampler = async (pid, signal) => {
    calls++;
    signal.addEventListener("abort", () => { abortedCount++; });
    if (calls === 1) {
      return new Promise(resolve => { resolveSlow = resolve; });
    }
    if (calls === 2) {
      return new Promise(resolve => signal.addEventListener("abort", () => resolve([])));
    }
    if (calls === 3) return tree;
    if (calls === 4) throw new Error("transient");
    if (calls === 5) return [];
    return tree;
  };
  const h2 = createMonitorHandler({}, a2, { sampler: customSampler });
  const req2 = async (query, res = new EventEmitter()) => {
    const req = { method: "GET", url: "/?session=two" + query, headers: { host: "localhost", "x-plan-mode-client": "1" } };
    let result;
    res.end = text => { result = JSON.parse(text); };
    await h2(req, res, { principal: { kind: "owner" } });
    return result;
  };

  // Two waiters share in-flight sample: waiter 1 closes -> NOT aborted -> waiter 2 gets healthy tree.
  const res1 = new EventEmitter();
  const res2 = new EventEmitter();
  const p1 = req2("&processes=t1", res1);
  const p2 = req2("&processes=t1", res2);
  await Promise.resolve();
  assert.equal(calls, 1);
  res1.emit("close");
  assert.equal(abortedCount, 0, "must not abort while second waiter is live");
  resolveSlow(tree);
  const [, out2] = await Promise.all([p1, p2]);
  assert.equal(out2.tasks[0].degraded, false);
  assert.deepEqual(out2.tasks[0].processes, tree);
  assert.equal(res2.listenerCount("close"), 0, "close listener removed on settle");

  // Two waiters share in-flight sample: both close -> aborted -> immediate follow-up NOT poisoned!
  const res3 = new EventEmitter();
  const res4 = new EventEmitter();
  const p3 = req2("&processes=t2", res3);
  const p4 = req2("&processes=t2", res4);
  await Promise.resolve();
  assert.equal(calls, 2);
  res3.emit("close");
  assert.equal(abortedCount, 0);
  res4.emit("close");
  assert.equal(abortedCount, 1, "abort fires once last waiter closes");
  await Promise.all([p3, p4]);
  const recovered = await req2("&processes=t2");
  assert.equal(calls, 3, "aborted sample must not poison 3s cache");
  assert.equal(recovered.tasks[1].degraded, false);
  assert.deepEqual(recovered.tasks[1].processes, tree);

  // Rejected and empty attempts must not poison 3s cache either.
  const errOut = await req2("&processes=t3");
  assert.equal(calls, 4);
  assert.equal(errOut.tasks[2].degraded, true);
  const emptyOut = await req2("&processes=t3");
  assert.equal(calls, 5, "rejected sample not cached");
  assert.equal(emptyOut.tasks[2].degraded, true);
  const okOut = await req2("&processes=t3");
  assert.equal(calls, 6, "empty sample not cached");
  assert.equal(okOut.tasks[2].degraded, false);

  // pid change while cached invalidates cache entry cleanly.
  const firstT4 = await req2("&processes=t4");
  assert.equal(calls, 7);
  assert.equal(firstT4.tasks[3].degraded, false);
  task4.pid = 2;
  const secondT4 = await req2("&processes=t4");
  assert.equal(calls, 8, "changed pid bypasses stale cache");
  assert.equal(secondT4.tasks[3].degraded, false);
}

// P2-9: system-wide Win32_Process coalescing across different tasks & sessions.
{
  const sA = { id: "ga" };
  const sB = { id: "gb" };
  const aGlobal = new Map([["id:ga", { session: sA }], ["id:gb", { session: sB }]]);
  const tA = { id: "ta", pid: 100, visible: () => true, snapshot: () => ({ id: "ta" }) };
  const tB = { id: "tb", pid: 200, visible: () => true, snapshot: () => ({ id: "tb" }) };
  const tC = { id: "tc", pid: 300, visible: () => true, snapshot: () => ({ id: "tc" }) };
  active.set(sA, new Map([["ta", tA], ["tc", tC]]));
  active.set(sB, new Map([["tb", tB]]));
  const allRows = [
    row(100, 0, 1), row(101, 100, 2),
    row(200, 0, 1), row(201, 200, 3),
    row(300, 0, 1),
  ];
  let fetchCalls = 0;
  let releaseGlobal;
  const fetchRows = async (signal) => {
    fetchCalls++;
    if (fetchCalls === 1) return new Promise(resolve => { releaseGlobal = resolve; });
    if (fetchCalls === 2) return new Promise(resolve => signal.addEventListener("abort", () => resolve([])));
    return allRows;
  };
  const hGlobal = createMonitorHandler({}, aGlobal, { _fetchRows: fetchRows });
  const reqG = async (sid, proc, res = new EventEmitter()) => {
    const req = { method: "GET", url: `/?session=${sid}&processes=${proc}`, headers: { host: "localhost", "x-plan-mode-client": "1" } };
    let result;
    res.end = text => { result = JSON.parse(text); };
    await hGlobal(req, res, { principal: { kind: "owner" } });
    return result;
  };
  const gRes1 = new EventEmitter();
  const gRes2 = new EventEmitter();
  const gp1 = reqG("ga", "ta", gRes1);
  const gp2 = reqG("gb", "tb", gRes2);
  await Promise.resolve();
  assert.equal(fetchCalls, 1, "concurrent different-task/session requests coalesce to 1 global fetch");
  gRes1.emit("close");
  releaseGlobal(allRows);
  const [, gOut2] = await Promise.all([gp1, gp2]);
  assert.deepEqual(gOut2.tasks[0].processes.map(p => p.pid), [200, 201]);
  // Third task within 3s reuses cached global snapshot in memory with 0 new fetches.
  const gOut3 = await reqG("ga", "tc");
  assert.equal(fetchCalls, 1, "cached global rows reused for another task within 3s");
  assert.deepEqual(gOut3.tasks[1].processes.map(p => p.pid), [300]);

  // Separate global fetcher: aborting all waiters never poisons global cache.
  let fetchCalls2 = 0;
  const fetchRows2 = async (signal) => {
    fetchCalls2++;
    if (fetchCalls2 === 1) return new Promise(resolve => signal.addEventListener("abort", () => resolve([])));
    return allRows;
  };
  const hGlobal2 = createMonitorHandler({}, aGlobal, { _fetchRows: fetchRows2 });
  const reqG2 = async (sid, proc, res = new EventEmitter()) => {
    const req = { method: "GET", url: `/?session=${sid}&processes=${proc}`, headers: { host: "localhost", "x-plan-mode-client": "1" } };
    let result;
    res.end = text => { result = JSON.parse(text); };
    await hGlobal2(req, res, { principal: { kind: "owner" } });
    return result;
  };
  const abRes = new EventEmitter();
  const abP = reqG2("ga", "ta", abRes);
  await Promise.resolve();
  abRes.emit("close");
  assert.equal((await abP).tasks[0].degraded, true);
  const freshG = await reqG2("ga", "ta");
  assert.equal(fetchCalls2, 2, "aborted global snapshot not cached");
  assert.deepEqual(freshG.tasks[0].processes.map(p => p.pid), [100, 101]);
}

// P3-10 (origin=subagent) & P3-13 (await task.stop() async rejection) & P2-10 (413 connection: close + drain).
{
  const subSess = { id: "sub-direct", origin: "subagent" };
  const mainSess = { id: "abort-main" };
  const a3 = new Map([["id:sub-direct", { session: subSess }], ["id:abort-main", { session: mainSess }]]);
  const badTask = {
    id: "reject-stop",
    pid: 1,
    visible: () => true,
    snapshot: () => ({ id: "reject-stop" }),
    stop: () => Promise.reject(new Error("stop failed")),
  };
  active.set(subSess, new Map([["x", badTask]]));
  active.set(mainSess, new Map([["reject-stop", badTask]]));
  assert.equal(longTaskCount({}, a3, "sub-direct"), 0, "P3-10: origin=subagent excluded from longTaskCount");

  const getH = createMonitorHandler({}, a3);
  const subReq = { method: "GET", url: "/?session=sub-direct", headers: { host: "localhost", "x-plan-mode-client": "1" } };
  let subStatus = 0;
  await getH(subReq, { writeHead(c) { subStatus = c; }, end() {} }, { principal: { kind: "owner" } });
  assert.equal(subStatus, 404, "P3-10: origin=subagent rejected with 404");

  const abortH = createMonitorHandler({}, a3, { abort: true });
  let stopStatus = 0;
  const stopReq = new EventEmitter();
  stopReq.method = "POST";
  stopReq.url = "/?session=abort-main";
  stopReq.headers = { host: "localhost", "content-type": "application/json", "x-plan-mode-client": "1" };
  const stopP = abortH(stopReq, { writeHead(c) { stopStatus = c; }, end() {} }, { principal: { kind: "owner" } });
  stopReq.emit("data", Buffer.from(JSON.stringify({ taskId: "reject-stop" })));
  stopReq.emit("end");
  await stopP;
  assert.equal(stopStatus, 503, "P3-13: async rejection in task.stop() caught cleanly as 503");

  // Real HTTP/1.1 keep-alive 413 test: must send connection: close, drain, and never stall.
  const server = http.createServer((req, res) => abortH(req, res, { principal: { kind: "owner" } }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const res413 = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port,
        path: "/?session=abort-main",
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-plan-mode-client": "1",
          connection: "keep-alive",
        },
      }, (res) => {
        let data = "";
        res.on("data", c => { data += c; });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) }));
      });
      req.setTimeout(3000, () => req.destroy(new Error("413 keep-alive stalled")));
      req.on("error", reject);
      req.end(JSON.stringify({ taskId: "x".repeat(32768) }));
    });
    assert.equal(res413.status, 413);
    assert.equal(res413.headers.connection, "close", "P2-10: 413 sets connection: close");
    assert.equal(res413.body.ok, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

console.log("✓ monitor: bounded descendant tree, no background sampling, shared reads, global coalescing, degradation, cancellation, 413 close, and session replacement");
