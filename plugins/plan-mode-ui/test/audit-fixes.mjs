// 审计修复回归：D1 off 档只关"自己开的" / D2 原生已在跑不注入 / D3 重启后状态重建 / H1 会话回收
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";

let seq = 0;
const tempHomes = [];
process.on("exit", () => { for (const d of tempHomes) { try { rmSync(d, { recursive: true, force: true }); } catch {} } });

async function boot(opts) {
  const o = opts || {};
  const tier = o.tier || "light";
  const home = mkdtempSync(join(tmpdir(), "pmui-audit-"));
  tempHomes.push(home);
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"),
    JSON.stringify({ version: 1, default: { tier, scope: "always", max: false }, sessions: {} }));
  process.env.DSH_HOME = home;
  const handlers = new Map();
  let route = null;
  const seen = [];
  const commands = { execute: (agent, line) => { seen.push(line); return Promise.resolve({ commandId: "c", result: { kind: "success" } }); } };
  let sectionSpec = null;
  const { default: plugin } = await import("../lib/index.js?audit" + (++seq) + "-" + Date.now());
  const connection = { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined };
  const ctx = {
    get: (n) => (n === "commands" ? commands : n === "connection" ? connection : undefined),
    on: (n, fn) => handlers.set(n, fn),
    inject: () => {}, effect: (fn) => { try { fn(); } catch (e) {} },
    webServer: { register: (spec) => { if (String(spec.path).endsWith("/state")) route = spec.handler; return () => {}; } },
    systemPrompt: { section: (spec) => { sectionSpec = spec; return () => {}; }, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} }
  };
  if (o.projections) ctx.sessionProjections = o.projections;
  plugin.apply(ctx);
  const session = { id: "audit-" + seq, delegationDepth: 0 };
  const register = () => handlers.get("agent/created")?.({ agent: { session, steer() {}, inject() {} } });
  register();
  const call = (method, body) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = "/api/plan-mode/state?session=" + encodeURIComponent(session.id);
    req.headers = method === "POST"
      ? { host: "127.0.0.1:3081", "content-type": "application/json", "x-plan-mode-client": "1" }
      : { host: "127.0.0.1:3081" };
    const res = { writeHead() {}, end(text) { resolve(JSON.parse(text)); } };
    route(req, res);
    if (method === "POST") { req.emit("data", Buffer.from(JSON.stringify(body || {}))); }
    req.emit("end");
  });
  return {
    fire: (n, ...a) => handlers.get(n)?.(...a), session, seen, register,
    state: () => call("GET"), post: (b) => call("POST", b), section: () => sectionSpec,
    dispose: () => handlers.get("agent/disposed")?.({ agent: { session } })
  };
}

const userMsg = (turn) => ({ type: "user/message", data: { turn, content: [{ type: "text", text: "继续" }], source: { kind: "user" } } });
const tick = () => new Promise((r) => setTimeout(r, 20));
// 稳定等待：插件把 /plan、/plan off 等会写会话的动作挪到宏任务里执行（defer = setTimeout 0），
// 主动退出等路径还要连续 defer 两层。慢机器（CI 的 Windows runner、CPU 被占满）上
// 固定只等一个 20ms tick 可能赶在第二层 defer 之前检查，造成偶发失败（PR #79 run #535 的 A6）。
// 这里改成轮询：每 POLL_MS 查一次，条件成立立即继续；超过 WAIT_MS 仍不成立才判失败。
// 只用于"最终必须发生"的正向断言；"不得发生"的反向断言仍按原样在 tick 之后检查。
const WAIT_MS = 2000;
const POLL_MS = 15;
async function waitFor(cond, failMessage) {
  const start = Date.now();
  let polls = 0;
  for (;;) {
    polls += 1;
    if (await cond()) return;
    const waited = Date.now() - start;
    if (waited >= WAIT_MS) {
      const msg = typeof failMessage === "function" ? await failMessage() : failMessage;
      throw new Error(msg + "（已等待 " + waited + "ms / 轮询 " + polls + " 次仍不成立，上限 " + WAIT_MS + "ms）");
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}
const seenMsg = (c, text) => () => text + "，seen=" + JSON.stringify(c.seen);

// A1（D1）：用户手动 /plan 开的原生，切到「关闭」不得被误关
{
  const c = await boot({ tier: "light" });
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: true } });
  if ((await c.state()).native !== true) throw new Error("A1 前置：手动原生没记上");
  await c.post({ tier: "off" });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("agent/inbox/claimed", { agent: { session: c.session }, turn: 1 });
  await tick();
  if (c.seen.includes("/plan off")) throw new Error("A1 切关闭时误关了用户手动开的原生计划，seen=" + JSON.stringify(c.seen));
  if ((await c.state()).native !== true) throw new Error("A1 簿记被越权清掉（native 应仍为 true）");
  console.log("PASS A1 切「关闭」只关插件自己开的，不误关手动 /plan");
}

// A2（D1 正向 + C2）：插件自己桥接的，切「关闭」要真的发 /plan off 并清桥接簿记
{
  const c = await boot({ tier: "light" });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  await waitFor(() => c.seen.includes("/plan"), seenMsg(c, "A2 前置：没桥接上"));
  await c.post({ tier: "off" });
  if (c.seen.includes("/plan off")) throw new Error("A2 不应在 POST 时退出");
  c.fire("agent/inbox/claimed", { agent: { session: c.session }, turn: 1 });
  await waitFor(() => c.seen.includes("/plan off"), seenMsg(c, "A2 切关闭后没发 /plan off"));
  let sessions;
  await waitFor(async () => (sessions = (await c.state()).debug.bridge.sessions) === 0, () => "A2 桥接簿记没清，debug.bridge.sessions=" + sessions);
  console.log("PASS A2 桥接中的会话切「关闭」→ 下一步 /plan off 且簿记清零");
}

// A3（D2）：投影明确说"原生已在跑"时，full 档不得再注入 PHASE 1（也不该白发一次 /plan）
{
  const c = await boot({ tier: "full", projections: { stateOf: (s, n) => (n === "plan" ? { active: true } : undefined) } });
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: true } });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 2 } });
  c.fire("session/event", c.session, userMsg(2));
  await tick();
  if (c.seen.includes("/plan")) throw new Error("A3 原生已在跑却又发了一次 /plan，seen=" + JSON.stringify(c.seen));
  const d = await c.state();
  if (d.phase === "planning") throw new Error("A3 原生已在跑却建了 planning 记录（会注入 PHASE 1）");
  if ((d.debug.gate.builtin || 0) < 1) throw new Error("A3 gate.builtin 没有计数，压制没走到");
  console.log("PASS A3 原生已在跑 → 不注入 PHASE 1、不重复 /plan（gate.builtin=" + d.debug.gate.builtin + "）");
}

// A4（D3）：重启/热重载后从会话投影校准原生状态（不依赖 plan/mode 事件）
{
  const c = await boot({ tier: "light", projections: { stateOf: (s, name) => (name === "plan" ? { active: true } : undefined) } });
  const d = await c.state();
  if (d.native !== true) throw new Error("A4 没有从会话投影重建原生状态，native=" + d.native);
  console.log("PASS A4 agent 就绪时按会话投影校准原生状态（native=true，无 plan/mode 事件）");
}

// A5（H1）：会话销毁后决策簿记被回收，同一个回合号能重新决策
{
  const c = await boot({ tier: "light" });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  const plans = () => c.seen.filter((x) => x === "/plan").length;
  await waitFor(() => plans() >= 1, seenMsg(c, "A5 前置：第一轮应桥接 1 次，实际 0 次"));
  const first = plans();
  if (first !== 1) throw new Error("A5 前置：第一轮应桥接 1 次，实际 " + first);
  c.dispose();
  c.register();
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  await waitFor(() => plans() >= 2, () => "A5 disposed 后 decidedTurn 没回收，同一回合号被旧决策挡住（实际 " + plans() + "）");
  const second = plans();
  if (second !== 2) throw new Error("A5 disposed 后 decidedTurn 没回收，同一回合号被旧决策挡住（实际 " + second + "）");
  console.log("PASS A5 会话销毁后决策簿记回收，重建后同一回合号可重新决策");
}

// A6：面板立即显示选择，下一次请求捕获工具之前才进入原生计划模式
{
  const c = await boot({ tier: "off" });
  if ((await c.state()).native !== false) throw new Error("A6 前置：off 档不该有原生");
  await c.post({ tier: "light" });
  await tick();
  if (c.seen.length || (await c.state()).native) throw new Error("A6 发消息前不应进入原生模式");
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("agent/inbox/claimed", { agent: { session: c.session }, turn: 1 });
  await waitFor(() => c.seen.includes("/plan"), seenMsg(c, "A6 下一步未进入计划模式"));
  let native;
  await waitFor(async () => (native = (await c.state()).native) === true, () => "A6 切到轻量后 native 仍为 " + native);
  console.log("PASS A6 切到轻量后在下一步进入原生模式");
}

// A7（D4）：full 档"主动退出"不能被当成批准（否则退出即开始执行）
{
  const c = await boot({ tier: "full" });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  await waitFor(() => c.seen.includes("/plan"), seenMsg(c, "A7 前置：full 档没桥接上"));
  await c.post({ action: "plan-off" });
  // 真实宿主里 plan/mode active=false 事件是 /plan off 执行后才来的：等插件真的发出 /plan off 再模拟该事件
  await waitFor(() => c.seen.includes("/plan off"), seenMsg(c, "A7 主动退出后没有发出 /plan off"));
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: false } });
  const d = await c.state();
  if (d.indicator === "planned" || d.indicator === "executing") {
    throw new Error("A7 主动退出被当成了批准（indicator=" + d.indicator + "），会直接投递执行阶段");
  }
  if (d.debug.records !== 0) throw new Error("A7 取消后仍留着执行阶段记录：" + d.debug.records);
  console.log("PASS A7 full 档主动退出 = 取消（不记已计划、不建执行记录，indicator=" + d.indicator + "）");
}

// A8：无头降级开关 —— 没有审批通道时不桥接，任务照常完成
{
  process.env.DSH_PLAN_MODE_UI_HEADLESS = "off";
  try {
    const c = await boot({ tier: "light" });
    c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
    c.fire("session/event", c.session, userMsg(1));
    await tick();
    if (c.seen.includes("/plan")) throw new Error("A8 无头环境下仍桥接了，seen=" + JSON.stringify(c.seen));
    const d = await c.state();
    if (d.debug.headless !== true) throw new Error("A8 状态里没有 headless 标记");
    if (d.indicator !== "off") throw new Error("A8 无头环境 indicator 应为 off，实际 " + d.indicator);
    console.log("PASS A8 无头开关 =off → 不桥接、无注入、indicator=off");
  } finally { delete process.env.DSH_PLAN_MODE_UI_HEADLESS; }
}

// A9（自愈）：簿记说"开着"、投影说"已关" —— 必须以真相为准重新进入计划模式
{
  const c = await boot({ tier: "light", projections: { stateOf: (s, n) => (n === "plan" ? { active: false } : undefined) } });
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: true } });   // 造出陈旧簿记
  // 0.6.6 起 /state.native 以会话投影为准（单一判据）：这里投影故意说"已关"，
  // 所以 native 必须是 false —— 恰恰证明陈旧簿记不再能让状态说谎。
  if ((await c.state()).native !== false) throw new Error("A9 前置：陈旧簿记仍在冒充 native=true");
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  await waitFor(() => c.seen.includes("/plan"), seenMsg(c, "A9 投影说已关，却没有重新进入计划模式"));
  const d = await c.state();
  if (d.debug.plan && d.debug.plan.available !== true) throw new Error("A9 状态里没有暴露投影真相");
  console.log("PASS A9 簿记陈旧时按会话投影自愈并重新进入计划模式");
}

// A10：投影说"开着" —— 不得重复桥接
{
  const c = await boot({ tier: "light", projections: { stateOf: (s, n) => (n === "plan" ? { active: true } : undefined) } });
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  await tick();
  if (c.seen.includes("/plan")) throw new Error("A10 投影说已在计划模式，却又发了一次 /plan");
  const d = await c.state();
  if (d.debug.gate.builtin < 1) throw new Error("A10 没有走『沿用』分支");
  console.log("PASS A10 投影说已开 → 不再重复 /plan（沿用）");
}

// A12（本次线上故障的第二半）：原生计划模式在跑时，本插件的系统提示段必须整段让位
{
  const c = await boot({ tier: "light", projections: { stateOf: (s, n) => (n === "plan" ? { active: true } : undefined) } });
  const spec = c.section();
  if (spec === null || typeof spec.text !== "function") throw new Error("A12 没抓到系统提示段");
  const text = spec.text({ agent: { session: c.session } });
  if (text.includes("ACCEPTANCE")) throw new Error("A12 light 档在原生计划模式下仍注入了验收段（会和只读约束打架）");
  if (text.includes("P0-EXEC")) throw new Error("A12 仍注入了 P0-EXEC 产物指令");
  console.log("PASS A12 light 档 + 原生计划模式在跑 → 系统提示段让位（不注入验收/产物指令）");
}

// A13：assess（兼容旧 full）档、原生已退出（批准后）→ 保持统一研判与执行实测纪律（不带动态 phase= 破坏缓存）
{
  const c = await boot({ tier: "full", projections: { stateOf: (s, n) => (n === "plan" ? { active: false } : undefined) } });
  const spec = c.section();
  const text = spec.text({ agent: { session: c.session } });
  if (!text.includes("ASSESSMENT MODE (tier=assess)") || !/measured numbers/i.test(text) || !text.includes("TODO SYNC")) {
    throw new Error("A13 assess 档原生已退出却缺少统一研判/实测执行纪律: " + text.slice(0, 120));
  }
  console.log("PASS A13 assess 档 + 原生已退出 → 保持统一研判与执行实测纪律");
}

// A11（本次线上故障的回归）：读不到投影 + 簿记说"开着" —— 仍必须每轮重发 /plan
{
  const c = await boot({ tier: "light" });   // 不传 projections：模拟 planMode 被 isolate
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: true } });  // 制造"簿记说开着"
  if ((await c.state()).native !== true) throw new Error("A11 前置：簿记没建起来");
  c.fire("session/event", c.session, { type: "turn/start", data: { turn: 1 } });
  c.fire("session/event", c.session, userMsg(1));
  await waitFor(() => c.seen.includes("/plan"), seenMsg(c, "A11 读不到投影时被陈旧簿记挡住了，没有重发 /plan（线上故障复现）"));
  console.log("PASS A11 读不到投影时不抑制，每轮重发 /plan（计划模式重新断言）");
}
