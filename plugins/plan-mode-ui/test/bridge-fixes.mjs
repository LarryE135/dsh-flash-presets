import { approvedReview } from "./helpers/plan-review.mjs";
// 0.5.0 审计修复 + #56 的回归测试：scope 记账 / 驳回后批准 / full 后续规划仍走评审卡
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let seq = 0;
const tempHomes = [];
process.on("exit", () => { for (const d of tempHomes) { try { rmSync(d, { recursive: true, force: true }); } catch {} } });
function prepareHome(tier, scope) {
  const home = mkdtempSync(join(tmpdir(), "pmui-"));
  tempHomes.push(home);
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({ version: 1, default: { tier, scope, max: false }, sessions: {} }));
  return home;
}

async function boot(tier, scope) {
  process.env.DSH_HOME = prepareHome(tier, scope);
  const { default: plugin } = await import("../lib/index.js?case" + (++seq));
  const handlers = new Map();
  const sets = [];
  const steers = [];
  const svc = { set(a, v) { sets.push(v); return "committed"; }, loggedActive() { return false; } };
  const ctx = {
    get: (n) => (n === "planMode" ? svc : undefined),
    on: (n, fn) => { handlers.set(n, fn); },
    inject: () => {},
    effect: (fn) => { try { fn(); } catch (e) {} },
    webServer: { register: () => () => {} },
    systemPrompt: { section: () => {}, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} }
  };
  plugin.apply(ctx);
  const session = { id: "case-" + seq, delegationDepth: 0 };
  const agent = { session, steer(m) { steers.push(JSON.stringify(m)); }, inject() {} };
  handlers.get("agent/created")?.({ agent });
  const fire = (n, ...a) => handlers.get(n)?.(...a);
  return { fire, session, agent, sets, steers };
}

// F1：light + scope=first，第二回合（无 turn 号）不得再进计划模式
{
  const c = await boot("light", "first");
  c.fire("session/event", c.session, { type: "turn/start" });
  c.fire("session/event", c.session, { type: "turn/end" });
  c.fire("session/event", c.session, { type: "turn/start" });
  const enters = c.sets.filter((v) => v === true).length;
  if (enters !== 1) throw new Error("F1 期望只进 1 次计划模式，实际 " + enters);
  console.log("PASS F1 light+scope=first 第二回合不再重进计划模式");
}

// F2：assess 驳回后批准（阶段记录已被 turn/end 清理）由原生直接交接执行，不注入冗余合成 PHASE 2
{
  const c = await boot("assess", "always");
  c.fire("session/event", c.session, { type: "turn/start" });
  c.fire("session/event", c.session, { type: "turn/end" });          // 记录被清
  approvedReview(c);
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: false } }); // 之后才批准
  await new Promise((r) => setTimeout(r, 0));
  const hit = c.steers.filter((s) => s.includes("PHASE 2")).length;
  if (hit !== 0) throw new Error("F2 原生批准不再需要冗余合成 PHASE 2，实际投递了 " + hit + " 次");
  console.log("PASS F2 原生驳回后批准交由宿主执行，无冗余合成 PHASE 2");
}

// F3（#56）：full + scope=always 批准后再开新回合，仍桥接原生计划模式（走评审卡、不静默跳审批直奔执行）
{
  const c = await boot("full", "always");
  c.fire("session/event", c.session, { type: "turn/start" });
  approvedReview(c);
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: false } }); // 批准
  c.fire("session/event", c.session, { type: "turn/end" });
  const before = c.sets.filter((v) => v === true).length;
  c.fire("session/event", c.session, { type: "turn/start" });
  const after = c.sets.filter((v) => v === true).length;
  if (after !== before + 1) throw new Error("F3a full+always 第二回合没有桥接原生计划模式（#56 回归）");
  console.log("PASS F3a full+always 后续规划仍桥接原生计划模式（走评审卡）");
}

// F3b：full + scope=first 批准后再开新回合，不重进计划模式
{
  const c = await boot("full", "first");
  c.fire("session/event", c.session, { type: "turn/start", turn: 1 });
  approvedReview(c);
  c.fire("session/event", c.session, { type: "plan/mode", data: { active: false }, turn: 1 }); // 批准
  c.fire("session/event", c.session, { type: "turn/end", turn: 1 });
  const before = c.sets.filter((v) => v === true).length;
  c.fire("session/event", c.session, { type: "turn/start", turn: 2 });
  const after = c.sets.filter((v) => v === true).length;
  if (after !== before) throw new Error("F3b full+first 第二回合不该重进计划模式");
  console.log("PASS F3b full+first 批准后后续回合不再重进计划模式");
}
