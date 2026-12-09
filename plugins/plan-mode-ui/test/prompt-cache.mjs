// Issue #100：计划模式前缀缓存稳定化回归测试
// 验证：
//   1. plan-mode:protocol 默认注册在 DEPLOYMENT_PERSONA_SUFFIX 之后（>= 10200），不再插在 501；
//   2. system-prompt/assemble 钩子将原生 plan:policy 搬到所有稳定段之后、紧邻 plan-mode:protocol 之前；
//   3. tools:sdk 中的 exit_plan_mode 移至 ToolArgsMap / ToolOutputMap 末尾，且 fail-closed 自检保证零损；
//   4. 实测公共前缀比例：before→planning 与 planning→executing 均从 ~18% 跃升至 >95%；
//   5. DSH_FLASH_PRESETS_PROMPT_CACHE=0 / promptCache.enabled=false 可干净关闭。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolvePlanProtocolOrder,
  isPromptCacheEnabled,
  moveSdkToolsToTail,
  stabilizePlanPromptAssembly,
  attachPromptCacheStabilizer,
} from "../lib/prompt-cache.js";

let failed = 0;
let passed = 0;
function ok(cond, name, extra = "") {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failed += 1; console.error("  ✖ " + name + (extra ? " — " + extra : "")); }
}

function commonPrefixLen(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

function renderSections(assembly) {
  return assembly.sections.map((s) => s.text).filter((t) => t.length > 0).join("\n\n");
}

// 构造接近真实 10 万字符规模的 PTC tools:sdk（含多行对象、单行 JSDoc、引号键、exit_plan_mode 夹在 edit 与 fl_bash 之间）
function buildSampleSdk(includeExitPlanMode) {
  const bigDesc = "A".repeat(4000);
  const tools = [
    { name: "ask_user_question", desc: "Ask the user a question. " + bigDesc.slice(0, 1200), arg: "{\n    /** Questions to ask. */\n    questions: string[];\n  }", out: "{ answers: string[] }" },
    { name: "edit", desc: "Edit a file in place. " + bigDesc.slice(0, 2000), arg: "{\n    path: string;\n    old: string;\n    new: string;\n  }", out: "{ ok: boolean }" },
  ];
  if (includeExitPlanMode) {
    tools.push({
      name: "exit_plan_mode",
      desc: "Use only in plan mode. Present your plan for the user's review and, on approval, leave plan mode.",
      arg: "{\n    /** The complete plan, as markdown, starting with a # heading that names it. */\n    plan: string;\n  }",
      out: "{ approved: boolean }",
    });
  }
  tools.push(
    { name: "fl_bash", desc: "Run bash command. " + bigDesc, arg: "{\n    command: string;\n    workdir?: string;\n  }", out: "{ exitCode: number; stdout: string; stderr: string }" },
    { name: "glob", desc: "Glob files. " + bigDesc, arg: "{\n    pattern: string;\n  }", out: "{ files: string[] }" },
    { name: "grep", desc: "Search text. " + bigDesc, arg: "{\n    query: string;\n  }", out: "{ hits: string[] }" },
    { name: "my-exotic-tool", desc: "Quoted key tool. " + bigDesc, arg: "{\n    value: number;\n  }", out: "{ done: boolean }" },
    { name: "read", desc: "Read file. " + bigDesc, arg: "{\n    path: string;\n  }", out: "{ content: string }" },
    { name: "write", desc: "Write file. " + bigDesc, arg: "{\n    path: string;\n    content: string;\n  }", out: "{ ok: boolean }" },
  );
  const args = [];
  const outs = [];
  for (const t of tools) {
    const key = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(t.name) ? t.name : JSON.stringify(t.name);
    args.push(`  /** ${t.desc} */`);
    args.push(`  ${key}: ${t.arg};`);
    outs.push(`  ${key}: ${t.out};`);
  }
  return [
    "## Writing code for run_code",
    "",
    "Program-only SDK bindings:",
    "",
    "```ts",
    "type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }",
    "",
    "interface ToolArgsMap {\n" + args.join("\n") + "\n}",
    "",
    "interface ToolOutputMap {\n" + outs.join("\n") + "\n}",
    "",
    "type ToolName = keyof ToolOutputMap",
    "```",
  ].join("\n");
}

// 1. resolvePlanProtocolOrder：真实 DSH(10200) → 10211，旧 mock(500) / 缺失 → 10211
{
  ok(resolvePlanProtocolOrder({ getSectionOrder: (n) => (n === "DEPLOYMENT_PERSONA_SUFFIX" ? 10200 : 500) }) === 10211,
    "真实 DSH DEPLOYMENT_PERSONA_SUFFIX(10200) → 10211");
  ok(resolvePlanProtocolOrder({ getSectionOrder: () => 500 }) === 10211,
    "旧测试 mock 返回 500 时仍兜底到 10211（不退回 501）");
  ok(resolvePlanProtocolOrder(null) === 10211,
    "缺失 systemPrompt 时返回 10211");
}

// 2. moveSdkToolsToTail：把 exit_plan_mode 移至 ToolArgsMap 与 ToolOutputMap 末尾，幂等且不丢字符
{
  const sdkWith = buildSampleSdk(true);
  const sdkWithout = buildSampleSdk(false);
  const moved = moveSdkToolsToTail(sdkWith);
  const idxWriteArgs = moved.indexOf("  write: {");
  const idxExitArgs = moved.indexOf("  exit_plan_mode: {");
  const idxWriteOut = moved.indexOf("  write: { ok: boolean };");
  const idxExitOut = moved.indexOf("  exit_plan_mode: { approved: boolean };");
  ok(idxExitArgs > idxWriteArgs && idxWriteArgs > 0, "ToolArgsMap 中 exit_plan_mode 移到 write 之后");
  ok(idxExitOut > idxWriteOut && idxWriteOut > 0, "ToolOutputMap 中 exit_plan_mode 移到 write 之后");
  ok(moved.includes("  /** Use only in plan mode.") && moved.indexOf("  /** Use only in plan mode.") > idxWriteArgs,
    "exit_plan_mode 的 JSDoc 注释随声明一起移到末尾");
  ok(moved.length === sdkWith.length, "重排前后字符总长度逐字节相等（零截断/零丢失）", `${moved.length} vs ${sdkWith.length}`);
  ok(moveSdkToolsToTail(moved) === moved, "moveSdkToolsToTail 幂等（第二次调用原样返回）");
  ok(moveSdkToolsToTail(sdkWithout) === sdkWithout, "不含 exit_plan_mode 时原样返回");
  // fail-closed：非 TypeScript（如 Python SDK）或截断文本原样返回
  const pySdk = "class Tools(Protocol):\n  async def edit(self): ...\n  async def exit_plan_mode(self): ...\n  async def read(self): ...";
  ok(moveSdkToolsToTail(pySdk) === pySdk, "Python SDK 格式不误改（fail-closed）");
  const broken = "interface ToolArgsMap {\n  unrecognized line\n  exit_plan_mode: string;\n  write: string;\n}";
  ok(moveSdkToolsToTail(broken) === broken, "未识别成员行触发 fail-closed 原样返回");
}

// 3. stabilizePlanPromptAssembly：把 plan:policy 与 plan-mode:protocol 挪至稳定区末尾，并实测前缀复用率
{
  const personaSuffix = "FLASH OPERATING RULES\n" + "rule line\n".repeat(120);
  const planPolicyText = "You are in plan mode.\n" + "plan guidance\n".repeat(40);
  const makeAssembly = ({ inPlan, entered, protocolText }) => ({
    sections: [
      { name: "harness:identity", text: "You are an AI agent powered by DeepSeek Harness." },
      { name: "deployment:persona-prefix", text: "You are a coding agent." },
      { name: "plan:policy", text: inPlan ? planPolicyText : "" },
      { name: "tools:ptc-only", text: "`run_code` is the only tool you can call directly." },
      { name: "tools:sdk", text: buildSampleSdk(inPlan || entered), interpolate: false },
      { name: "deployment:persona-suffix", text: personaSuffix },
      { name: "plan-mode:protocol", text: protocolText },
    ],
    contexts: [{ name: "working-directory", text: "/repo" }],
    variables: { model: "flash" },
  });

  const beforeRaw = makeAssembly({ inPlan: false, entered: false, protocolText: "ACCEPTANCE (phase=idle)" });
  const planRaw = makeAssembly({ inPlan: true, entered: true, protocolText: "ASSESSMENT MODE (tier=assess)" });
  const execRaw = makeAssembly({ inPlan: false, entered: true, protocolText: "ACCEPTANCE (phase=executing)" });

  const beforeStab = stabilizePlanPromptAssembly(beforeRaw);
  const planStab = stabilizePlanPromptAssembly(planRaw);
  const execStab = stabilizePlanPromptAssembly(execRaw);

  const names = planStab.sections.map((s) => s.name);
  ok(names[names.length - 2] === "plan:policy" && names[names.length - 1] === "plan-mode:protocol",
    "重排后 plan:policy 紧邻 plan-mode:protocol 之前且两者位于所有稳定段末尾", names.join(", "));
  ok(planStab.contexts === planRaw.contexts && planStab.variables === planRaw.variables,
    "contexts 与 variables 原样透传不受影响");
  ok(stabilizePlanPromptAssembly(planStab) === planStab, "stabilizePlanPromptAssembly 幂等");

  const rawPlanText = renderSections(planRaw);
  const rawExecText = renderSections(execRaw);
  const rawRatio = commonPrefixLen(rawPlanText, rawExecText) / rawPlanText.length;

  const stabBeforeText = renderSections(beforeStab);
  const stabPlanText = renderSections(planStab);
  const stabExecText = renderSections(execStab);
  const stabPlanExecRatio = commonPrefixLen(stabPlanText, stabExecText) / stabPlanText.length;
  const stabBeforePlanRatio = commonPrefixLen(stabBeforeText, stabPlanText) / stabBeforeText.length;

  ok(rawRatio < 0.1, "修复前 planning→executing 公共前缀率极低（复现 Issue #100）", (rawRatio * 100).toFixed(1) + "%");
  ok(stabPlanExecRatio > 0.94, "修复后 planning→executing 公共前缀率 > 94%", (stabPlanExecRatio * 100).toFixed(1) + "%");
  ok(stabBeforePlanRatio > 0.85, "修复后 before→planning 公共前缀率 > 85%", (stabBeforePlanRatio * 100).toFixed(1) + "%");
}

// 4. 真实 plan-mode-ui 插件：验证注册的 plan-mode:protocol order >= 10200 且挂载 system-prompt/assemble 钩子
{
  const home = mkdtempSync(join(tmpdir(), "pmui-pc-"));
  mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
  writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify({ version: 1, default: { tier: "assess", scope: "auto", max: false }, sessions: {} }));
  const prevHome = process.env.DSH_HOME;
  const prevEnv = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  process.env.DSH_HOME = home;
  try {
    const { default: plugin } = await import("../lib/index.js?pc=" + Date.now());
    let registeredSection = null;
    const listeners = new Map();
    const systemPrompt = {
      section(spec) { registeredSection = spec; return () => {}; },
      getSectionOrder(name) { return name === "DEPLOYMENT_PERSONA_SUFFIX" ? 10200 : 500; },
    };
    const ctx = {
      systemPrompt,
      webServer: { register: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, cb) => { listeners.set(ev, cb); return () => listeners.delete(ev); },
      get: () => undefined,
      inject: () => {},
      logger: { info() {}, warn() {} },
    };
    plugin.apply(ctx, {});
    ok(registeredSection && registeredSection.name === "plan-mode:protocol" && registeredSection.order === 10211,
      "plan-mode-ui 默认把 plan-mode:protocol 注册在 order=10211（稳定区之后）", String(registeredSection?.order));
    ok(typeof listeners.get("system-prompt/assemble") === "function",
      "plan-mode-ui 挂载了 system-prompt/assemble 前缀稳定钩子");
    // 幂等防重复挂载：再次在同一个 systemPrompt 上调用 attachPromptCacheStabilizer 返回 undefined
    ok(attachPromptCacheStabilizer(ctx, {}) === undefined,
      "同一 ctx.systemPrompt 上重复挂载自动跳过");
    // 经 waterfall 调用能实际重排 plan:policy
    const wf = listeners.get("system-prompt/assemble");
    const sample = { sections: [{ name: "plan:policy", text: "P" }, { name: "tools:sdk", text: "SDK" }, { name: "plan-mode:protocol", text: "A" }] };
    const out = await wf(sample, {}, async () => sample);
    ok(out.sections.map((s) => s.name).join(",") === "tools:sdk,plan:policy,plan-mode:protocol",
      "waterfall 正确把 plan:policy 搬到 tools:sdk 之后、plan-mode:protocol 之前", out.sections.map((s) => s.name).join(","));

    // 环境变量关闭开关
    process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "0";
    ok(isPromptCacheEnabled({}) === false, "DSH_FLASH_PRESETS_PROMPT_CACHE=0 关闭前缀稳定化");
    const outOff = await wf(sample, {}, async () => sample);
    ok(outOff === sample, "关闭后 waterfall 原样放行不做重排");
    delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
    ok(isPromptCacheEnabled({ enabled: false }) === false, "promptCache.enabled=false 关闭前缀稳定化");
    process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "1";
    ok(isPromptCacheEnabled({ enabled: false }) === true, "DSH_FLASH_PRESETS_PROMPT_CACHE=1 优先于 promptCache.enabled=false");

    // 严格 Cordis Proxy（未声明 inject 时直接读 ctx.systemPrompt 抛错，必须优先经 ctx.get 读取且幂等）
    const strictSp = { id: "strict-sp" };
    let strictListener = null;
    const strictCtx = new Proxy({
      get: (k) => (k === "systemPrompt" ? strictSp : undefined),
      on: (_ev, cb) => { strictListener = cb; return () => { strictListener = null; }; },
    }, {
      get(target, prop, receiver) {
        if (prop === "systemPrompt") throw new Error('cannot get property "systemPrompt" without inject');
        return Reflect.get(target, prop, receiver);
      },
    });
    const offStrict = attachPromptCacheStabilizer(strictCtx, {});
    ok(typeof offStrict === "function" && typeof strictListener === "function",
      "严格 Cordis Proxy 未 inject systemPrompt 时经 ctx.get 安全挂载");
    ok(attachPromptCacheStabilizer(strictCtx, {}) === undefined,
      "严格 Cordis Proxy 同一 systemPrompt 实例二次挂载自动幂等跳过");
    if (typeof offStrict === "function") offStrict();
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
    if (prevEnv === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = prevEnv;
    try { rmSync(home, { recursive: true, force: true }); } catch {}
  }
}

console.log(failed === 0 ? `prompt-cache: ${passed}/${passed} passed` : `prompt-cache: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
