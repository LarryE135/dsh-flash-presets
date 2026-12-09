// Issue #104：计划阶段 ↔ 执行阶段使用统一恒定 TODO SYNC 单版本，
// 既覆盖「规划期禁调 todo_write」与「执行期第一步建表」两种纪律，又保证 system prompt 0 字节变动不破坏前缀缓存。
import { boot, report } from "./helpers/progress.mjs";

let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + extra)); failed += 1; }
  else console.log("✓ " + name);
}

const nativeOn = { stateOf: (_s, name) => (name === "plan" ? { active: true } : null) };
const nativeOff = { stateOf: (_s, name) => (name === "plan" ? { active: false } : null) };

const a = await boot("light", { projections: nativeOn });
const aText = a.section();
ok("规划阶段含统一 TODO SYNC", aText.includes("TODO SYNC (do not batch)"), aText.slice(0, 80));
ok("规划阶段明确禁止在规划步调 todo_write", /PLANNING step[\s\S]*do NOT call todo_write yet/.test(aText), aText);
ok("执行阶段明确要求第一步调 todo_write", /EXECUTION step[\s\S]*FIRST action is todo_write/.test(aText), aText);

const b = await boot("light", { projections: nativeOff });
const bText = b.section();
ok("进出计划模式 system prompt 逐字节一致（零缓存失效）", aText === bText, `len ${aText.length} vs ${bText.length}`);

// 服务可用时（planMode.loggedActive 为真）同样保持统一恒定版本，且 state.native 准确反映服务判据
const svc = await boot("light", { services: { planMode: { loggedActive: () => true } } });
const sText = svc.section();
ok("服务可信时同样输出恒定 TODO SYNC 且不含 P0-EXEC.yml", sText === aText && !sText.includes("P0-EXEC.yml"), sText.slice(0, 80));

// 关档时不注入任何 todo 文案
const c = await boot("off", { projections: nativeOff });
ok("关档不注入", !c.section().includes("TODO SYNC"));

report(failed, "prompt-planning");
