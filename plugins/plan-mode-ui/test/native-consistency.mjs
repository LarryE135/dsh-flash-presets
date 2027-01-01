// 单一判据：段落 / /state.native / /progress.plan.native 必须同源（投影优先，服务次之，簿记兜底）
import { boot, report } from "./helpers/progress.mjs";

let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + extra)); failed += 1; }
  else console.log("✓ " + name);
}

// ① 投影不可读 + 服务说"计划模式开着" → 三处都判 true，段落给延后版
const svcOnly = { services: { planMode: { loggedActive: () => true } } };
const h1 = await boot("light", svcOnly);
const text1 = h1.section();                       // 先装配，探针才有内容
const s1 = (await h1.call("GET", "/api/plan-mode/state", null, h1.session.id)).body;
const p1 = (await h1.call("GET", "/api/plan-mode/progress", null, h1.session.id)).body;
ok("服务兜底：state.native=true", s1.native === true, String(s1.native));
ok("服务兜底：段落含统一 TODO SYNC 且探针记 planning=true", text1.includes("TODO SYNC (do not batch)") && (s1.debug.section || {}).planning === true, JSON.stringify({ head: text1.slice(0, 60), probe: s1.debug.section }));
ok("服务兜底：探针来源=service 或 bookkeeping", ["service", "bookkeeping"].includes((((s1.debug.section || {}).sources) || {}).via), JSON.stringify((s1.debug.section || {}).sources));

// ② 投影明确说"未激活"，但服务仍返回 true → 以投影为准，三处都必须 false
const svcPlusProj = {
  services: { planMode: { loggedActive: () => true } },
  projections: { getProjections: () => ({ values: { plan: { active: false } } }) }
};
const h2 = await boot("light", svcPlusProj);
const text2 = h2.section();                       // 先装配，探针才有内容
const s2 = (await h2.call("GET", "/api/plan-mode/state", null, h2.session.id)).body;
const p2 = (await h2.call("GET", "/api/plan-mode/progress", null, h2.session.id)).body;
ok("投影优先：state.native=false", s2.native === false, String(s2.native));
ok("投影优先：progress.plan.native=false", p2.plan.native === false, JSON.stringify(p2.plan));
ok("投影优先：段落含统一 TODO SYNC 且探针记 planning=false", text2.includes("TODO SYNC (do not batch)") && (s2.debug.section || {}).planning === false && text1 === text2, JSON.stringify({ head: text2.slice(0, 60), probe: s2.debug.section }));
ok("投影优先：探针来源=projection", (((s2.debug.section || {}).sources) || {}).via === "projection", JSON.stringify((s2.debug.section || {}).sources));

// ③ 非弃用 getProjections() 优先：提供 getProjections() 时绝不触碰已弃用的 stateOf()（plan 与 todos 均适用）
let stateOfCalls = 0;
const snapProj = {
  getProjections: (_s, keys) => ({
    asOfSeq: 1,
    values: {
      ...(keys.includes("plan") ? { plan: { active: true } } : {}),
      ...(keys.includes("todos") ? { todos: [{ content: "step 1", status: "in_progress" }] } : {}),
    },
  }),
  stateOf: () => { stateOfCalls += 1; throw new Error("deprecated stateOf should not be called when getProjections exists"); },
};
const h3 = await boot("light", { projections: snapProj });
const s3 = (await h3.call("GET", "/api/plan-mode/state", null, h3.session.id)).body;
const p3 = (await h3.call("GET", "/api/plan-mode/progress", null, h3.session.id)).body;
ok("getProjections 优先：state.native=true 且未调用 stateOf", s3.native === true && stateOfCalls === 0, JSON.stringify({ native: s3.native, stateOfCalls }));
ok("getProjections 优先：progress 读取 todos 成功且未调用 stateOf", p3.available === true && p3.counts.total === 1 && p3.source === "projection" && stateOfCalls === 0, JSON.stringify(p3));

// ④ isolate 预设下的 agentPresets.serviceFor(agent, "planMode") 能被动态解析且不缓存失效实例
let scopedActive = true;
const scopedSvc = { loggedActive: () => scopedActive, set: (_a, v) => { scopedActive = v; return "committed"; } };
const h4 = await boot("light", {
  services: {
    agentPresets: { serviceFor: (_agent, name) => (name === "planMode" ? scopedSvc : undefined) },
  },
});
const s4a = (await h4.call("GET", "/api/plan-mode/state", null, h4.session.id)).body;
scopedActive = false;
const s4b = (await h4.call("GET", "/api/plan-mode/state", null, h4.session.id)).body;
ok("agentPresets.serviceFor 解析 isolate planMode（true → false 实时反映）", s4a.native === true && s4b.native === false, JSON.stringify({ a: s4a.native, b: s4b.native }));

report(failed, "native-consistency");
