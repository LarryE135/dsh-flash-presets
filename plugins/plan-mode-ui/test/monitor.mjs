import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createMonitorHandler, processTree } from "../lib/monitor-route.js";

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
console.log("✓ monitor: bounded descendant tree, no background sampling, shared reads, degradation, cancellation and session replacement");
