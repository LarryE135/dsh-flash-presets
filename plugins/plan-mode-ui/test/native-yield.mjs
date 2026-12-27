import { approvedReview } from "./helpers/plan-review.mjs";
// 接管官方胶囊：隐藏 [data-slot=conversation.input.plan]，本插件动画按状态驱动；
// 退出原生计划模式改由面板提供（POST {action:"plan-off"} → /plan off）。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";

const HERE = dirname(fileURLToPath(import.meta.url));
let seq = 0;
const tempHomes = [];
process.on("exit", () => { for (const d of tempHomes) { try { rmSync(d, { recursive: true, force: true }); } catch {} } });

async function boot(tier, withCommands) {
  const home = mkdtempSync(join(tmpdir(), "pmui-takeover-"));
  tempHomes.push(home);
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({ version: 1, default: { tier, scope: "always", max: false }, sessions: {} }));
  process.env.DSH_HOME = home;
  const handlers = new Map();
  const seen = [];
  let route = null;
  const commands = withCommands ? {
    execute(agent, line, attachments, signal) {
      if (signal === undefined) throw new TypeError("signal is required");
      seen.push(line);
      return Promise.resolve({ commandId: "c", result: { kind: "success" } });
    }
  } : null;
  const { default: plugin } = await import("../lib/index.js?takeover" + (++seq) + "-" + Date.now());
  const connection = { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined };
  const ctx = {
    get: (n) => (n === "commands" ? commands : n === "connection" ? connection : undefined),
    on: (n, fn) => handlers.set(n, fn),
    inject: () => {},
    effect: (fn) => { try { fn(); } catch (e) {} },
    webServer: { register: (spec) => { if (String(spec.path).endsWith("/state")) route = spec.handler; return () => {}; } },
    systemPrompt: { section: () => {}, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} }
  };
  plugin.apply(ctx);
  const session = { id: "takeover-" + seq, delegationDepth: 0 };
  handlers.get("agent/created")?.({ agent: { session, steer() {}, inject() {} } });
  const call = (sid, method, body) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = "/api/plan-mode/state" + (sid === null ? "" : "?session=" + encodeURIComponent(sid));
    req.headers = { host: "127.0.0.1:3081", "content-type": "application/json", "x-plan-mode-client": "1" };
    const res = { writeHead() {}, end(text) { resolve(JSON.parse(text)); } };
    route(req, res);
    if (method === "POST") {
      req.emit("data", Buffer.from(JSON.stringify(body || {})));
      req.emit("end");
    }
  });
  return { fire: (n, ...a) => handlers.get(n)?.(...a), session, seen, get: (sid) => call(sid, "GET"), post: (sid, body) => call(sid, "POST", body) };
}

const userMsg = (turn) => ({ type: "user/message", data: { turn, content: [{ type: "text", text: "继续" }], source: { kind: "user" } } });
const bridged = async (c) => {
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 2 } });
  c.fire("session/event", c.session, userMsg(2));
  return c.get(c.session.id);
};

// T1：light 桥接中 native=true（动画走书写态）
{
  const c = await boot("light", true);
  const d = await bridged(c);
  if (d.native !== true) throw new Error("T1 期望 native=true，实际 " + JSON.stringify(d.native));
  console.log("PASS T1 light 桥接中 native=true");
}

// T2：off 档 native=false
{
  const c = await boot("off", true);
  const d = await bridged(c);
  if (d.native !== false) throw new Error("T2 期望 native=false，实际 " + JSON.stringify(d.native));
  console.log("PASS T2 off 档 native=false");
}

// T3：full 档收到批准回执，原生再提交 plan/mode active=false → native=false 且 phase=executing
{
  const c = await boot("full", true);
  if ((await bridged(c)).native !== true) throw new Error("T3 前置失败：full 没桥接");
  // 计划正文不能代替 exit_plan_mode 的批准回执。
  c.fire("session/event", c.session, { type: "assistant/message", message: { content: [{ type: "text", text: "计划：先读源码，再改交付门默认值。" }] } });
  approvedReview(c);
  c.fire("session/event", c.session, { type: "plan/mode", data: { turn: 2, active: false } });
  const d = await c.get(c.session.id);
  if (d.native !== false || d.phase !== "executing") throw new Error("T3 期望 false/executing，实际 " + d.native + "/" + d.phase);
  console.log("PASS T3 full 批准后 native=false、phase=executing");
}

// T3b（0.3.2 回归）：没有计划产出时，plan/mode 关闭不算批准 —— 不投递 PHASE 2、不留执行记录。
// 这正是用户报的"普通对话里突然冒出一段 PHASE 2"。
{
  const c = await boot("full", true);
  if ((await bridged(c)).native !== true) throw new Error("T3b 前置失败：full 没桥接");
  c.fire("session/event", c.session, { type: "plan/mode", data: { turn: 2, active: false } });
  const d = await c.get(c.session.id);
  if (d.phase === "executing") throw new Error("T3b 期望不进 executing，实际 phase=" + d.phase);
  console.log("PASS T3b 空跑一场关闭不当批准（phase=" + d.phase + "）");
}

// T4：面板「退出」= POST action=plan-off → 真的执行 /plan off，native 立刻为 false
{
  const c = await boot("light", true);
  if ((await bridged(c)).native !== true) throw new Error("T4 前置失败");
  const r = await c.post(c.session.id, { action: "plan-off" });
  if (r.ok !== true || r.native !== false) throw new Error("T4 响应异常：" + JSON.stringify(r));
  // 轮询而不是固定等 20 ms：/plan off 先 setTimeout(0) 再经 Promise 链执行，CI runner 繁忙时 20 ms 偶尔不够
  for (let i = 0; i < 50 && !c.seen.includes("/plan off"); i++) await new Promise((res) => setTimeout(res, 10));
  if (!c.seen.includes("/plan off")) throw new Error("T4 没有真的执行 /plan off，seen=" + JSON.stringify(c.seen));
  if ((await c.get(c.session.id)).native !== false) throw new Error("T4 退出后 native 仍为 true");
  console.log("PASS T4 action=plan-off 执行 /plan off 且 native=false");
}

// T4b（P2-12）：命令回退 /plan off 在 !nativeOpen 时清干净 bridgeOwned、cancelIntent 与 planning phaseRecords
{
  const c = await boot("full", true);
  const start = await bridged(c);
  if (start.native !== true || start.phase !== "planning") {
    throw new Error("T4b 前置失败：期望 native=true/planning，实际 " + start.native + "/" + start.phase);
  }
  const r = await c.post(c.session.id, { action: "plan-off" });
  if (r.ok !== true || r.native !== false) throw new Error("T4b plan-off 响应异常：" + JSON.stringify(r));
  const afterOff = await c.get(c.session.id);
  if (afterOff.phase !== "idle" || afterOff.native !== false) {
    throw new Error("T4b 期望 phase=idle/native=false，实际 " + afterOff.phase + "/" + afterOff.native);
  }
  // 1) bridgeOwned 必须已清：切到 off 后新回合不得对用户手动开的计划再发 /plan off
  const seenBefore = c.seen.length;
  await c.post(c.session.id, { tier: "off" });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 3 } });
  await new Promise((res) => setTimeout(res, 30));
  if (c.seen.slice(seenBefore).includes("/plan off")) {
    throw new Error("T4b bridgeOwned 未清理，切 off 后误发了额外 /plan off：" + JSON.stringify(c.seen));
  }
  // 2) cancelIntent 必须已清：后续批准退出原生计划模式必须进入 executing 而非被误判取消
  await c.post(c.session.id, { tier: "light" });
  await new Promise((res) => setTimeout(res, 30));
  approvedReview(c);
  c.fire("session/event", c.session, { type: "plan/mode", data: { turn: 4, active: false } });
  const afterApprove = await c.get(c.session.id);
  if (afterApprove.phase !== "executing") {
    throw new Error("T4b cancelIntent 残留吞掉了后续批准，期望 phase=executing，实际 " + afterApprove.phase);
  }
  console.log("PASS T4b P2-12 命令回退 /plan off 清理 bridgeOwned、cancelIntent 与 phaseRecords");
}

// T5：action 的参数校验
{
  const c = await boot("light", true);
  await bridged(c);
  if ((await c.post(null, { action: "plan-off" })).ok !== false) throw new Error("T5 缺 session 应当 400");
  if ((await c.post(c.session.id, { action: "nope" })).ok !== false) throw new Error("T5 未知 action 应当 400");
  if ((await c.post(c.session.id, { action: "plan-off", tier: "full" })).ok !== false) throw new Error("T5 action+tier 应当 400");
  console.log("PASS T5 action 参数校验（缺 session / 未知值 / 混用 tier 全部拒绝）");
}

// T6：客户端让位规则已撤、官方胶囊被隐藏、动画按 glyphPhase 驱动
{
  const src = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");
  if (src.includes(".pmo-root[data-native='true']{display:none}")) throw new Error("T6 让位规则没删掉");
  if (!src.includes("[data-slot='conversation.input.plan']{display:none!important}")) throw new Error("T6 缺少隐藏官方胶囊的 CSS");
  if (!src.includes('"data-phase": glyphPhase(s)')) throw new Error("T6 data-phase 没走 glyphPhase");
  // 退出不走独立按钮：档位拖到「关闭」即为退出（服务端 POST tier=off 会立即 /plan off）
  if (src.includes("退出计划模式") || src.includes("取消本次计划")) throw new Error("T6 面板仍残留退出按钮（应与「关闭」档合一）");
  if (src.includes("action: \"plan-off\"")) throw new Error("T6 客户端仍会发 plan-off（应由档位=关闭代劳）");
  console.log("PASS T6 客户端隐藏官方胶囊并用 glyphPhase 驱动动画");
}

// T7：glyphPhase 的行为（直接调用模块工厂，不渲染）
{
  let mod = null;
  globalThis.window = { __ModuleLoader__: { load: (m) => { mod = m; } } };
  await import("../lib/client.js?glyph" + Date.now());
  const exp = mod.factory(() => ({}));
  const g = exp.__glyphPhase;
  const cases = [
    [{ native: true, phase: "idle" }, "planning"],
    [{ native: true, phase: "executing" }, "planning"],
    [{ native: false, phase: "executing" }, "executing"],
    [{ native: false, phase: "planning" }, "planning"],
    [{}, "idle"]
  ];
  for (const [input, want] of cases) {
    const got = g(input);
    if (got !== want) throw new Error("T7 glyphPhase(" + JSON.stringify(input) + ") = " + got + "，期望 " + want);
  }
  console.log("PASS T7 glyphPhase 状态映射（原生进行中→书写、执行→执行、其余→idle）");
}
