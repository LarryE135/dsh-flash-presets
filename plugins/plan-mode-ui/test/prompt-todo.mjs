// 提示词：todo 纪律采用统一恒定单版本（Issue #104 不因规划/执行切换破坏缓存）；
// 滞后提醒默认走 agent/pre-step 追加式消息投递（不改 system）、一次性且有额度、同步后复位；
// 关闭 promptCache 时保留旧版在 system 内注入的回退口径。
import { boot, report } from "./helpers/progress.mjs";

let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + extra)); failed += 1; }
  else console.log("✓ " + name);
}

const nudgeTextOf = (decision) => (decision?.messages || [])
  .filter((m) => m?.source?.kind === "plan-mode-ui")
  .map((m) => (m.content || []).map((c) => c.text || "").join(""))
  .join("\n");

const full = await boot("full");
const text = full.section();
ok("full(assess) 档含 todo 纪律段", text.includes("TODO SYNC (do not batch)"), text.slice(0, 100));
ok("纪律段要求 todo_write", text.includes("todo_write"));
ok("纪律段禁止攒到最后", text.includes("finish line is stale"));
ok("纪律段要求逐项打勾", text.includes("After EVERY tool result"));
ok("无滞后时 system 不含自动提醒", !text.includes("TODO SYNC (auto)"));

const light = await boot("light");
const ltext = light.section();
ok("light 档也含 todo 纪律段", ltext.includes("TODO SYNC (do not batch)"), JSON.stringify(ltext.slice(0, 120)));
ok("light 档不再注入完整 P0 协议", !ltext.includes("P0-EXEC.yml uses exactly these keys"));

const nativeP = { stateOf: (session, keyName) => (keyName === "plan" ? { active: true } : null) };
const native = await boot("full", { projections: nativeP });
const ntext = native.section();
ok("原生接管时仍含统一 todo 段（规划期禁调 + 执行期首动）",
  ntext.includes("TODO SYNC (do not batch)") && ntext.includes("do NOT call todo_write yet"), JSON.stringify(ntext.slice(0, 120)));
ok("原生接管时与空闲期 system 逐字节一致（零前缀缓存失效）", ntext === text, `len ${ntext.length} vs ${text.length}`);
ok("原生接管时不再注入验收正文", !ntext.includes("P0-EXEC.yml uses exactly these keys"));

const off = await boot("off");
ok("off 档不注入 todo 段", !off.section().includes("TODO SYNC"));

const { session, fire, preStep } = full;
// 保留一个 in_progress：这样健康度是 lagging（额度 2），不会滑到 stalled（额度 4）
fire("session/event", session, { type: "todo/write", turn: 1, data: { todos: [
  { content: "A", status: "completed" }, { content: "B", status: "in_progress" }, { content: "C", status: "pending" }] } });
fire("session/event", session, { type: "turn/end", turn: 6 });

// 默认（promptCache 开启）：system prompt 保持不变，提醒经 agent/pre-step 追加到 messages
ok("滞后后 system prompt 仍不含 TODO SYNC (auto)（不破坏前缀缓存）", !full.section().includes("TODO SYNC (auto)"));
const emptyProbe = await preStep({ step: 1, messages: [] });
ok("空的首步探测不追加提醒（不唤醒空回合且不扣额度）", nudgeTextOf(emptyProbe) === "");
const cancelledStep = await preStep({
  step: 2,
  payloadMessages: [{ role: "user", content: [{ type: "text", text: "steer" }], source: { kind: "user" } }],
  messages: [],
});
ok("上游清空消息的取消步不追加提醒（不唤醒取消步且不扣额度）", nudgeTextOf(cancelledStep) === "");
const rejected = await preStep({ step: 1, kind: "reject" });
ok("被拒绝的 pre-step 不消费提醒", nudgeTextOf(rejected) === "");

const d1 = await preStep({ step: 1 });
const n1 = nudgeTextOf(d1);
const nudgeMsg = (d1?.messages || []).find((m) => m?.source?.kind === "plan-mode-ui");
ok("滞后后经 agent/pre-step 追加自动提醒", n1.includes("TODO SYNC (auto)") && n1.includes("<system-reminder>"), n1.slice(-140));
ok("提醒 source 遵守 DSH notice 协议且 summary <= 120 字符",
  nudgeMsg?.source?.form === "notice" && typeof nudgeMsg?.source?.summary === "string" && nudgeMsg.source.summary.length > 0 && nudgeMsg.source.summary.length <= 120,
  JSON.stringify(nudgeMsg?.source));
ok("提醒带落后轮数", /\d+ turn\(s\) behind/.test(n1));
ok("提醒带进度分数", /1\/3/.test(n1));
ok("提醒只投递一次", nudgeTextOf(await preStep({ step: 1 })) === "");

fire("session/event", session, { type: "turn/end", turn: 7 });
ok("第二次滞后在工具续跑步（step>1, messages=[]）正常投递（额度内）",
  nudgeTextOf(await preStep({ step: 2, payloadMessages: [], messages: [] })).includes("TODO SYNC (auto)"));
fire("session/event", session, { type: "turn/end", turn: 8 });
ok("额度用尽后不再提醒", nudgeTextOf(await preStep({ step: 1 })) === "");

fire("session/event", session, { type: "todo/write", turn: 9, data: { todos: [
  { content: "A", status: "completed" }, { content: "B", status: "in_progress" }] } });
fire("session/event", session, { type: "turn/end", turn: 14 });
ok("同步成功后可再次提醒（额度复位）", nudgeTextOf(await preStep({ step: 1 })).includes("TODO SYNC (auto)"));

// 显式关闭 promptCache 时回退旧行为：仍在 system section 一次性注入
const legacy = await boot("light", { config: { promptCache: { enabled: false } } });
legacy.fire("session/event", legacy.session, { type: "todo/write", turn: 1, data: { todos: [
  { content: "A", status: "completed" }, { content: "B", status: "in_progress" }] } });
legacy.fire("session/event", legacy.session, { type: "turn/end", turn: 6 });
ok("关闭 promptCache 时回退在 system 注入提醒", legacy.section().includes("TODO SYNC (auto)"));
ok("回退模式同样只注入一次", !legacy.section().includes("TODO SYNC (auto)"));

report(failed, "prompt-todo");
