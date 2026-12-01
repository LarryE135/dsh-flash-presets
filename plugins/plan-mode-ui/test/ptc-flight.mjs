// 0.3.4 审计 P1：PTC 子调用（tool/ptc-dispatch-start → tool/ptc-dispatch）不能让 pendingTools 只加不减。
// 原来 start 走 onToolStart 会 +1，而 end 只摘 pendingPtc —— 计数净增，2×TTL 兜底就会误删长调用回合的记录。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "lib", "index.js");
const probe = join(here, "..", "lib", ".ptc-flight-probe-" + process.pid + ".js");
writeFileSync(probe, readFileSync(src, "utf8") + "\nexport { pendingTools as __pt, pendingPtc as __pp, phaseRecords as __pr, pruneStale as __prune };\n");
try {
  const root = mkdtempSync(join(tmpdir(), "pmui-ptc-"));
  const home = join(root, "h"); const cwd = join(root, "c");
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true }); mkdirSync(cwd, { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({ version: 1, default: { tier: "full", scope: "always", max: false }, sessions: {} }));
  process.env.DSH_HOME = home;
  const mod = await import(pathToFileURL(probe).href);
  const handlers = new Map();
  mod.default.apply({ effect(fn) { return fn(); }, on(ev, cb) { handlers.set(ev, cb); }, webServer: { register() { return () => {}; } }, systemPrompt: { section() { return {}; }, getSectionOrder() { return 500; } }, get() { return null; } });
  const emit = (ev, s) => handlers.get("session/event")(s, ev);
  const session = { id: "s1", cwd, delegationDepth: 0 };
  handlers.get("agent/created")({ agent: { session, steer() {} } });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "实现导出功能" }], turn: 1 }, session);
  emit({ type: "turn/start", turn: 1 }, session);
  emit({ type: "tool/call", name: "run_code", callId: "c1", turn: 1 }, session);
  for (let i = 0; i < 5; i++) {
    emit({ type: "tool/ptc-dispatch-start", data: { name: "read", subCallId: "s" + i } }, session);
    emit({ type: "tool/ptc-dispatch", data: { name: "read", subCallId: "s" + i } }, session);
  }
  emit({ type: "tool/result", turn: 1, message: {} }, session);
  const left = mod.__pt.get("id:s1") ?? 0;
  if (left !== 0) throw new Error("P1 5 个 PTC 子调用结束后 pendingTools 应为 0，实际 " + left);
  console.log("PASS P1a PTC 子调用不再让 pendingTools 只加不减");
  const hadRecord = mod.__pr.has("id:s1");
  if (!hadRecord) throw new Error("P1b 前置条件失败：未生成 phaseRecords");
  const realNow = Date.now; const t0 = realNow();
  try {
    // 1) 在 1×TTL 之后、2×TTL 之内，仍在飞行的 PTC 子调用应保留 phaseRecords
    Date.now = () => t0 + 1000;
    emit({ type: "tool/ptc-dispatch-start", name: "render", subCallId: "long" }, session); // 同时验证扁平 subCallId
    if ((mod.__pp.get("id:s1")?.size ?? 0) !== 1) throw new Error("P1b pendingPtc 应记录飞行中的 subCallId");
    Date.now = () => t0 + 20 * 60000;
    mod.__prune();
    if (!mod.__pr.has("id:s1")) throw new Error("P1b 飞行中的长 PTC 调用在 2×TTL 内被误删");
    // 2) 超过 2×TTL（31 分钟）仍无结束事件，兜底回收
    Date.now = () => t0 + 32 * 60000;
    mod.__prune();
    if (mod.__pr.has("id:s1")) throw new Error("P1b 超过 2×TTL 后未能兜底回收卡死的 PTC 记录");
  } finally { Date.now = realNow; }
  console.log("PASS P1b 长 PTC 调用在 2×TTL 内保留记录、超 2×TTL 后兜底回收");
  rmSync(root, { recursive: true, force: true });
} finally {
  rmSync(probe, { force: true });
}
