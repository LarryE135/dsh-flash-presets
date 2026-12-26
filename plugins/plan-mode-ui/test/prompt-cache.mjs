// Issue #100 / #104：计划模式前缀缓存稳定化回归测试
// 验证：
//   1. plan-mode:protocol 默认注册在 DEPLOYMENT_PERSONA_SUFFIX 之后（>= 10200），不再插在 501；
//   2. system-prompt/assemble 钩子在 assembly.contexts 可用时将原生 plan:policy 迁出 system sections
//      移至追加式 contexts（无 contexts 时保守退回稳定段尾），使进出计划模式 system 提示词 0 字节变动，
//      彻底保住长会话 messages 前缀缓存（Issue #104）；
//   3. tools:sdk 中的 exit_plan_mode 移至 ToolArgsMap / ToolOutputMap 末尾，且 fail-closed 自检保证零损；
//   4. 真实 @deepseek-ai/cordis + @deepseek-ai/dsh-system-prompt 端到端验证 assemble / refreshContext /
//      suppressRuntimeContext（includeRuntimeContext=false）与多会话隔离；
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
  // Audit 8：支持 CRLF、// 注释、单引号键与可选属性 ?:
  const crlfSdk = "interface ToolArgsMap {\r\n  // plan exit\r\n  'exit_plan_mode'?: { plan: string };\r\n  read: { path: string };\r\n}";
  const movedCrlf = moveSdkToolsToTail(crlfSdk);
  ok(movedCrlf.indexOf("'exit_plan_mode'?:") > movedCrlf.indexOf("read:") && movedCrlf.length === crlfSdk.length,
    "moveSdkToolsToTail 支持 CRLF、// 注释、单引号键与 ?: 可选成员且字节无损");

  // 2b. DSH 0.4.0-rc.1+ 分段式 tools:sdk（Available `run_code` tool `<name>`:）
  const buildRc1Sdk = (includeExit, eol = "\n") => {
    const blocks = [
      "```ts" + eol + "type JsonValue = null | boolean | number | string" + eol + "```",
      "Available `run_code` tool `edit`:" + eol + eol + "Edit a file. Mentions Available `run_code` tool `fake`: inline." + eol + "```ts" + eol + "tools.edit: (args: { file_path: string }) => Promise<{ ok: boolean }>" + eol + "```",
      ...(includeExit ? [
        "Available `run_code` tool `exit_plan_mode`:" + eol + eol + "Present the plan for approval." + eol + "```ts" + eol + "tools.exit_plan_mode: (args: { plan: string }) => Promise<{ approved: boolean }>" + eol + "```",
      ] : []),
      "Available `run_code` tool `fl_bash`:" + eol + "```ts" + eol + "tools.fl_bash: (args: { command: string }) => Promise<{ exitCode: number }>" + eol + "```",
      "Available `run_code` tool `write`:" + eol + eol + "Write a file." + eol + "```ts" + eol + "tools.write: (args: { file_path: string; content: string }) => Promise<{ path: string }>" + eol + "```",
    ];
    return "Program-only SDK bindings:" + eol + eol + blocks.join(eol + eol);
  };
  const rc1With = buildRc1Sdk(true);
  const rc1Without = buildRc1Sdk(false);
  const rc1Moved = moveSdkToolsToTail(rc1With);
  const rc1IdxWrite = rc1Moved.indexOf("Available `run_code` tool `write`:");
  const rc1IdxExit = rc1Moved.indexOf("Available `run_code` tool `exit_plan_mode`:");
  ok(rc1IdxExit > rc1IdxWrite && rc1IdxWrite > 0, "0.4.0-rc.1 分段式 tools:sdk 中 exit_plan_mode 移至 write 之后");
  ok(rc1Moved.length === rc1With.length, "0.4.0-rc.1 分段式重排字节无损", `${rc1Moved.length} vs ${rc1With.length}`);
  ok(moveSdkToolsToTail(rc1Moved) === rc1Moved, "0.4.0-rc.1 分段式重排幂等");
  ok(commonPrefixLen(rc1Moved, rc1Without) === rc1Without.length, "0.4.0-rc.1 进出计划模式 tools:sdk 公共前缀 100% 命中未进入版本");
  const rc1Crlf = buildRc1Sdk(true, "\r\n");
  const rc1CrlfMoved = moveSdkToolsToTail(rc1Crlf);
  ok(rc1CrlfMoved.indexOf("tools.exit_plan_mode") > rc1CrlfMoved.indexOf("tools.write") && rc1CrlfMoved.length === rc1Crlf.length,
    "0.4.0-rc.1 分段式重排支持 CRLF 且字节无损");
  // Fail-closed：尾部存在非工具附加文本或未闭合围栏时不误改
  const rc1Trailing = rc1With + "\n\nTrailing footer prose";
  ok(moveSdkToolsToTail(rc1Trailing) === rc1Trailing, "0.4.0-rc.1 存在尾部附加段落时 fail-closed 原样返回");
  const rc1Unclosed = rc1With.slice(0, -3);
  ok(moveSdkToolsToTail(rc1Unclosed) === rc1Unclosed, "0.4.0-rc.1 围栏未闭合时 fail-closed 原样返回");
}

// 3. stabilizePlanPromptAssembly：
//    · 有 contexts 时（DSH 0.2.1+）：将 plan:policy 迁出 system sections 至 contexts，使进出计划模式 system 100% 逐字节一致；
//    · 无 contexts 时（降级兜底）：将 plan:policy 搬到稳定段尾、紧邻 plan-mode:protocol 之前。
{
  const personaSuffix = "FLASH OPERATING RULES\n" + "rule line\n".repeat(120);
  const planPolicyText = "You are in plan mode.\n" + "plan guidance\n".repeat(40);
  const unifiedProtocol = "ASSESSMENT MODE (tier=assess)\nTODO SYNC (do not batch)";
  const makeAssembly = ({ inPlan, entered, protocolText = unifiedProtocol, withContexts = true }) => ({
    sections: [
      { name: "harness:identity", text: "You are an AI agent powered by DeepSeek Harness." },
      { name: "deployment:persona-prefix", text: "You are a coding agent." },
      { name: "plan:policy", text: inPlan ? planPolicyText : "" },
      { name: "tools:ptc-only", text: "`run_code` is the only tool you can call directly." },
      { name: "tools:sdk", text: buildSampleSdk(inPlan || entered), interpolate: false },
      { name: "deployment:persona-suffix", text: personaSuffix },
      { name: "plan-mode:protocol", text: protocolText },
    ],
    ...(withContexts ? { contexts: [{ name: "working-directory", text: "/repo" }] } : {}),
    variables: { model: "flash" },
  });

  const beforeRaw = makeAssembly({ inPlan: false, entered: false });
  const planRaw = makeAssembly({ inPlan: true, entered: true });
  const execRaw = makeAssembly({ inPlan: false, entered: true });

  const beforeStab = stabilizePlanPromptAssembly(beforeRaw);
  const planStab = stabilizePlanPromptAssembly(planRaw);
  const execStab = stabilizePlanPromptAssembly(execRaw);

  const names = planStab.sections.map((s) => s.name);
  ok(!names.includes("plan:policy") && names[names.length - 1] === "plan-mode:protocol",
    "有 contexts 时将 plan:policy 迁出 system sections，plan-mode:protocol 留在段尾", names.join(", "));
  ok(planStab.contexts.some((c) => c.name === "plan:policy" && c.text === planPolicyText && c.required === true && c.order === 900)
    && planStab.contexts[0].name === "working-directory",
    "激活态 plan:policy 完整迁入 contexts（含 required:true 与 order:900）且保留已有 runtime contexts", JSON.stringify(planStab.contexts));
  ok(!execStab.contexts.some((c) => c.name === "plan:policy"),
    "退出计划模式后 contexts 中不再含 plan:policy", JSON.stringify(execStab.contexts.map((c) => c.name)));
  ok(planStab.variables === planRaw.variables, "variables 原样透传不受影响");
  ok(stabilizePlanPromptAssembly(planStab) === planStab, "stabilizePlanPromptAssembly 幂等（二次调用原样返回）");

  const rawPlanText = renderSections(planRaw);
  const rawExecText = renderSections(execRaw);
  const rawRatio = commonPrefixLen(rawPlanText, rawExecText) / rawPlanText.length;

  const stabBeforeText = renderSections(beforeStab);
  const stabPlanText = renderSections(planStab);
  const stabExecText = renderSections(execStab);
  const stabBeforePlanRatio = commonPrefixLen(stabBeforeText, stabPlanText) / stabBeforeText.length;

  ok(rawRatio < 0.1, "修复前 planning→executing 公共前缀率极低（复现 Issue #100/#104）", (rawRatio * 100).toFixed(1) + "%");
  ok(stabPlanText === stabExecText, "修复后 planning→executing system prompt 100% 逐字节一致（长会话 messages 零失效，Issue #104）",
    `len ${stabPlanText.length} vs ${stabExecText.length}`);
  ok(stabBeforePlanRatio > 0.85, "修复后首次进入计划模式 before→planning 公共前缀率 > 85%", (stabBeforePlanRatio * 100).toFixed(1) + "%");

  // 降级兜底：无 contexts 字段时仍将 plan:policy 搬至稳定段尾紧邻 plan-mode:protocol 之前，绝不丢失
  const noCtxPlan = makeAssembly({ inPlan: true, entered: true, withContexts: false });
  const noCtxStab = stabilizePlanPromptAssembly(noCtxPlan);
  const noCtxNames = noCtxStab.sections.map((s) => s.name);
  ok(noCtxNames[noCtxNames.length - 2] === "plan:policy" && noCtxNames[noCtxNames.length - 1] === "plan-mode:protocol",
    "无 contexts 时保守退回将 plan:policy 置稳定段尾（绝不丢弃）", noCtxNames.join(", "));
  ok(stabilizePlanPromptAssembly(noCtxStab) === noCtxStab, "无 contexts 降级路径同样幂等");

  // DSH 0.3 在首次进入后保留 plan:policy，用单独的 plan:status 切换状态。
  const inactive = { name: "plan:status", text: "Plan mode is inactive. The plan-mode instructions no longer apply." };
  const retained = { sections: [...planRaw.sections, inactive], contexts: planStab.contexts };
  const after = stabilizePlanPromptAssembly(retained);
  ok(after.sections.includes(inactive) && !after.sections.some(s => s.name === "plan:policy")
    && after.contexts.length === 1 && after.contexts[0] === retained.contexts[0] && retained.contexts.length === 2,
    "#122 明确退出时保留原生状态，移除本次和上次的规则，不修改输入");
  const unknown = stabilizePlanPromptAssembly({ ...retained, sections: [...planRaw.sections, { name: "plan:status", text: "Unknown" }] });
  ok(unknown.contexts.some(c => c.name === "plan:policy"), "未知状态不丢弃计划规则");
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
    // 幂等引用计数挂载：再次在同一个 systemPrompt 上调用 attachPromptCacheStabilizer 不挂第二套监听器，返回独立引用释放函数
    let assembleOnCalls = 0;
    const origOn = ctx.on;
    ctx.on = (ev, cb) => { if (ev === "system-prompt/assemble") assembleOnCalls += 1; return origOn(ev, cb); };
    const offSecond = attachPromptCacheStabilizer(ctx, {});
    ok(typeof offSecond === "function" && assembleOnCalls === 0,
      "同一 ctx.systemPrompt 上重复挂载复用底层实例且不注册第二套监听器");
    if (typeof offSecond === "function") offSecond();
    ctx.on = origOn;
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
    let strictOnCount = 0;
    const strictCtx = new Proxy({
      get: (k) => (k === "systemPrompt" ? strictSp : undefined),
      on: (ev, cb) => { if (ev === "system-prompt/assemble") { strictOnCount += 1; strictListener = cb; } return () => { if (ev === "system-prompt/assemble") strictListener = null; }; },
    }, {
      get(target, prop, receiver) {
        if (prop === "systemPrompt") throw new Error('cannot get property "systemPrompt" without inject');
        return Reflect.get(target, prop, receiver);
      },
    });
    const offStrict = attachPromptCacheStabilizer(strictCtx, {});
    ok(typeof offStrict === "function" && typeof strictListener === "function",
      "严格 Cordis Proxy 未 inject systemPrompt 时经 ctx.get 安全挂载");
    const offStrict2 = attachPromptCacheStabilizer(strictCtx, {});
    ok(typeof offStrict2 === "function" && strictOnCount === 1,
      "严格 Cordis Proxy 二次挂载共享底层监听（引用计数=2，不重复注册）");
    // 先释放第一个调用方：底层监听必须仍保持存活，直到第二个调用方也释放
    if (typeof offStrict === "function") offStrict();
    ok(typeof strictListener === "function", "引用计数>0 时先 dispose 首个调用方不提前卸载底层稳定器");
    if (typeof offStrict2 === "function") offStrict2();
    ok(strictListener === null, "最后一个调用方 dispose 后彻底卸载底层稳定器");
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome;
    if (prevEnv === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = prevEnv;
    try { rmSync(home, { recursive: true, force: true }); } catch {}
  }
}

// 5. 真实 @deepseek-ai/cordis + @deepseek-ai/dsh-system-prompt 端到端验证（Issue #104）：
//    assemble() + refreshContext() + renderPrompt() + renderContextSections() + includeRuntimeContext=false + 多会话隔离
{
  let Cordis, SysPromptMod;
  try {
    Cordis = await import("@deepseek-ai/cordis");
    SysPromptMod = await import("@deepseek-ai/dsh-system-prompt");
  } catch (error) {
    if (process.env.CI === "true" || process.env.DSH_NODE_MODULES) {
      ok(false, "CI / DSH_NODE_MODULES 环境下缺少 @deepseek-ai/cordis 或 @deepseek-ai/dsh-system-prompt", String(error && error.message));
    }
    Cordis = null;
    SysPromptMod = null;
  }
  if (Cordis && SysPromptMod) {
    const prevEnv = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
    delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
    try {
      const { default: promptCachePlugin } = await import("../lib/prompt-cache.js");
      const { Context } = Cordis;
      const { default: SystemPrompt, renderPrompt, renderContextSections } = SysPromptMod;
      const POLICY = "You are in plan mode. Read-only inspection only.";

      const runRealFlow = async (includeRuntimeContext) => {
        const ctx = new Context();
        // 新宿主的 SystemPrompt 通过会话投影读取已提交状态；旧版无此依赖。
        const projected = SystemPrompt.inject?.includes("sessionProjections");
        if (projected) {
          await ctx.plugin((await import("@deepseek-ai/dsh-session-data-persisted")).default);
          await ctx.plugin((await import("@deepseek-ai/dsh-session-projection")).default);
        }
        await ctx.plugin(SystemPrompt, { includeRuntimeContext, personaPrefix: "PRE", personaSuffix: "SUF" });
        ctx.plugin(promptCachePlugin, { enabled: true });
        // 模拟组合包同时加载 prompt-cache 子插件与 plan-mode-ui 子插件：
        // Cordis 对不同插件 fork 每次返回的 ctx.get("systemPrompt") 是不同 Traceable Proxy，
        // 必须解包到真实底层实例完成幂等去重，绝不能挂第二套监听器把 policyBySession 掏空。
        let secondAttachReturn = "NOT_CALLED";
        ctx.plugin({
          name: "second-stabilizer-caller",
          inject: ["systemPrompt"],
          apply(subCtx) {
            secondAttachReturn = attachPromptCacheStabilizer(subCtx, { enabled: true });
          },
        });
        await new Promise((r) => setTimeout(r, 30));
        const sp = ctx.get("systemPrompt");
        const activeSessions = new WeakSet();
        sp.section({
          name: "plan:policy",
          order: sp.getSectionOrder("PLAN_POLICY"),
          text: (c) => (c.agent && activeSessions.has(c.agent.session) ? POLICY : ""),
        });
        sp.section({ name: "tools:sdk", order: sp.getSectionOrder("TOOLS_SDK"), interpolate: false, text: buildSampleSdk(true) });
        sp.section({ name: "plan-mode:protocol", order: resolvePlanProtocolOrder(sp), text: "ASSESSMENT MODE\nTODO SYNC" });
        sp.context({ name: "working-directory", order: 100, text: "/repo" });

        const sessA = { id: "real-a" };
        const sessB = { id: "real-b" };
        const offEvent = { seq: 0, type: "plan/mode", data: { active: false } };
        if (projected) {
          const { ReadonlyArraySessionData } = await import("@deepseek-ai/dsh-session-data");
          const view = new ReadonlyArraySessionData({
            header: { id: sessA.id }, events: [offEvent], inheritedEventCount: 0,
          }, ctx.get("sessionData"));
          sessA.readonlyView = () => view;
          sessA.seq = view.seq;
        }
        const agentA = { session: sessA };
        const agentB = { session: sessB };

        const aOff = await sp.assemble({ agent: agentA });
        const pOff = renderPrompt(aOff);
        const cOff = renderContextSections(sp.refreshContext(aOff, { agent: agentA }));

        activeSessions.add(sessA);
        const aOn = await sp.assemble({ agent: agentA });
        const pOn = renderPrompt(aOn);
        const cOn = renderContextSections(sp.refreshContext(aOn, { agent: agentA }));

        // 并发会话 B 未开计划模式：绝不串用 A 的 plan:policy
        const bOff = await sp.assemble({ agent: agentB });
        const cBOff = renderContextSections(sp.refreshContext(bOff, { agent: agentB }));

        // 退出计划模式时发出 session/event plan/mode active=false，无需先跑 assemble，refreshContext 应立刻清空陈旧 plan:policy
        activeSessions.delete(sessA);
        ctx.emit?.("session/event", sessA, offEvent);
        const cImmediateClear = renderContextSections(sp.refreshContext(aOn, { agent: agentA }));

        const aExit = await sp.assemble({ agent: agentA });
        const pExit = renderPrompt(aExit);
        const cExit = renderContextSections(sp.refreshContext(aExit, { agent: agentA }));

        // 模拟 0.3 的 entered=true，审批退出后策略段依然非空。覆盖不同 session 包装对象和无事件的下一次装配。
        activeSessions.add(sessA);
        let active = true;
        sp.section({ name: "plan:status", order: sp.getSectionOrder("PLAN_POLICY") + 1,
          text: () => active ? "Plan mode is active. Follow the plan-mode instructions." : "Plan mode is inactive. The plan-mode instructions no longer apply." });
        const refresh = a => renderContextSections(sp.refreshContext(a, { agent: agentA })).some(c => c.name === "plan:policy");
        const again = await sp.assemble({ agent: agentA });
        ok(refresh(again), "#120 未收到退出时持续保留规划限制");
        ctx.emit?.("session/event", { ...sessA }, offEvent);
        ok(!refresh(again), "#122 同一会话的另一个包装对象退出时立即清空缓存");
        await sp.assemble({ agent: agentA });
        active = false;
        const exited = await sp.assemble({ agent: agentA });
        ok(renderPrompt(exited).includes("Plan mode is inactive.") && !exited.contexts.some(c => c.name === "plan:policy")
          && !refresh(exited), "#122 退出后的装配和 refreshContext 都不重新注入规划规则");
        active = true;
        ok(refresh(await sp.assemble({ agent: agentA })), "#122 用户重新进入计划模式后恢复规则");

        await ctx.stop?.();
        return { pOff, pOn, pExit, cOff, cOn, cBOff, cImmediateClear, cExit, secondAttachReturn };
      };

      const normal = await runRealFlow(true);
      ok(typeof normal.secondAttachReturn === "function",
        "真实 Cordis 跨插件作用域二次挂载经底层解包共享引用计数（不覆盖 refreshContext）",
        String(normal.secondAttachReturn));
      ok(!normal.cImmediateClear.some((c) => c.name === "plan:policy"),
        "Audit 8：session/event plan/mode(active=false) 后无需等待 assemble，refreshContext 立刻清空 plan:policy",
        JSON.stringify(normal.cImmediateClear.map((c) => c.name)));
      ok(normal.pOff === normal.pOn && normal.pOn === normal.pExit && !normal.pOn.includes(POLICY),
        "真实 SystemPrompt：OFF → ON → OFF 整个 system 提示词 100% 逐字节不变且不含 plan:policy");
      ok(!normal.cOff.some((c) => c.name === "plan:policy")
        && normal.cOn.some((c) => c.name === "plan:policy" && c.text === POLICY)
        && !normal.cExit.some((c) => c.name === "plan:policy"),
        "真实 SystemPrompt + refreshContext：plan:policy 仅在开启态出现在 runtime-context，退出后干净清除",
        JSON.stringify({ off: normal.cOff.map((c) => c.name), on: normal.cOn.map((c) => c.name), exit: normal.cExit.map((c) => c.name) }));
      ok(!normal.cBOff.some((c) => c.name === "plan:policy"),
        "真实 SystemPrompt：多会话并发时 Session B 绝不串用 Session A 的 plan:policy");

      const suppressed = await runRealFlow(false);
      ok(suppressed.pOff === suppressed.pOn && suppressed.pOn === suppressed.pExit,
        "真实 SystemPrompt（includeRuntimeContext=false）：system 仍 100% 逐字节不变");
      ok(suppressed.cOn.some((c) => c.name === "plan:policy" && c.text === POLICY)
        && !suppressed.cExit.some((c) => c.name === "plan:policy"),
        "真实 SystemPrompt（includeRuntimeContext=false）：required:true 保证 plan:policy 仍完整投递并可清除",
        JSON.stringify({ on: suppressed.cOn.map((c) => c.name), exit: suppressed.cExit.map((c) => c.name) }));
    } finally {
      if (prevEnv === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = prevEnv;
    }
  }
}

console.log(failed === 0 ? `prompt-cache: ${passed}/${passed} passed` : `prompt-cache: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
