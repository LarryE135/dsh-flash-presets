// 与 tier-boundary 的真实宿主覆盖相同，专测自动重规划在 capture 前的可见性。
import assert from "node:assert/strict";
import { boot } from "./helpers/progress.mjs";

if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
  const { Context } = await import("@deepseek-ai/cordis");
  const { default: Tools } = await import("@deepseek-ai/dsh-tools");
  const { NativeToolRegistry, ToolStep } = await import("@deepseek-ai/dsh-tools/pipeline");
  const { PlanModeController, planProjectionDefinition: projection } = await import("@deepseek-ai/dsh-plan-mode");

  for (const enabled of [true, false]) {
    const ctx = new Context();
    let plan = projection.init();
    const sections = [];
    const h = await boot("assess", {
      scope: "auto", config: { promptCache: { enabled } },
      services: { planMode: { get: a => ctx.planMode.get(a), set: (a, v) => ctx.planMode.set(a, v) } },
    });
    const agent = { session: h.session, steer() {}, inject() {} };
    const emit = (type, data) => h.fire("session/event", h.session, { type, data });
    h.session.append = (type, data) => {
      plan = projection.apply(plan, { type, data });
      emit(type, data);
    };
    h.fire("agent/created", { agent });
    ctx.provide("agents", { list: () => [agent], turnBoundaryOf: () => ({ openTurnStartSeq: 1 }) });
    ctx.provide("systemPrompt", { tools() {}, section(s) { sections.push(s); }, getSectionOrder: () => 500 });
    ctx.provide("sessionProjections", { register: async () => ({ stateOf: () => plan }) });
    await ctx.plugin(Tools);
    const removeRoot = ctx.tools.setRoot(new NativeToolRegistry());
    const removePre = ctx.on("agent/pre-step", h.handlers.get("agent/pre-step"), { prepend: true });
    try {
      await ctx.plugin(PlanModeController, { section: "Plan first." });
      const message = { source: { kind: "user" }, content: [{ type: "text", text: "重新设计缓存层" }] };
      emit("turn/start", { turn: 2 });
      h.fire("agent/inbox/claimed", { agent, message, turn: 2 });
      const tools = ToolStep.capture(ctx.tools, agent).declarations.map(d => d.name);
      const native = sections.map(s => s.text({ agent })).join("\n");
      const protocol = h.section();
      assert.ok(tools.includes("exit_plan_mode"));
      assert.match(native, /Plan mode is active\./);
      assert.match(protocol, /ASSESSMENT MODE/);
      assert.doesNotMatch(protocol, /PHASE 1/);
      const payload = { agent, turn: 2, step: 1, messages: [message], signal: new AbortController().signal };
      const decision = await ctx.waterfall("agent/pre-step", payload, () => ({ kind: "enter", messages: [message] }));
      assert.equal(plan.active, true);
      assert.equal(decision.messages.filter(m => m.source?.kind === "plan-mode").length, 1);
      console.log("PASS PLAN-09 主机首步真实 ToolStep 与协议快照，promptCache=" + enabled);
    } finally {
      removePre();
      removeRoot();
      await ctx.stop?.();
    }
  }
} else console.log("SKIP PLAN-09 真实宿主需 DSH_TEST_PTC_REGISTRY=1");
