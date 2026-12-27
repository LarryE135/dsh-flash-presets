// Issue #100 / #104：计划模式前缀缓存稳定化回归测试
// 验证：
//   1. plan-mode:protocol 默认注册在 DEPLOYMENT_PERSONA_SUFFIX 之后（>= 10200），不再插在 501；
//   2. system-prompt/assemble 钩子在 assembly.contexts 可用时将原生 plan:policy 迁出 system sections
//      移至追加式 contexts（无 contexts 时保守退回稳定段尾），使 0.4 保留原前缀，退出时 system 提示词保持不变，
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
  extractSdkTailSections,
  stabilizePlanPromptAssembly,
  attachPromptCacheStabilizer,
  clearPromptCachePolicy,
  SDK_TAIL_SECTION,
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

  // DSH 0.3/0.4 在首次进入后保留 plan:policy，用单独的 plan:status 切换状态。
  // M-01：有 contexts 时 plan:status 也一并迁入追加式 contexts，彻底消除 system prompt 501 处的前缀抖动。
  const inactive = { name: "plan:status", order: 501, text: "Plan mode is inactive. The plan-mode instructions no longer apply." };
  const retained = { sections: [...planRaw.sections, inactive], contexts: planStab.contexts };
  const after = stabilizePlanPromptAssembly(retained);
  ok(!after.sections.some((s) => s.name === "plan:status") && !after.sections.some(s => s.name === "plan:policy")
    && after.contexts.length === 2
    && after.contexts[0] === retained.contexts[0]
    && after.contexts[1].name === "plan:status"
    && after.contexts[1].text === inactive.text
    && after.contexts[1].required === true
    && retained.contexts.length === 2,
    "#122 / M-01 明确退出时将原生 plan:status 迁入 contexts，移除本次和上次的 plan:policy，且不修改输入");
  const unknown = stabilizePlanPromptAssembly({ ...retained, sections: [...planRaw.sections, { name: "plan:status", order: 501, text: "Unknown" }] });
  ok(unknown.contexts.some(c => c.name === "plan:policy") && unknown.contexts.some(c => c.name === "plan:status" && c.text === "Unknown"),
    "未知状态不丢弃计划规则，同时迁入 contexts");
  // 无 contexts 时 plan:status 同样置尾到稳定段之后（不留在 501）
  const noCtxStatus = stabilizePlanPromptAssembly({
    sections: [
      { name: "harness:identity", order: -1000, text: "ID" },
      { name: "plan:policy", order: 500, text: planPolicyText },
      { name: "plan:status", order: 501, text: "Plan mode is active. Follow the plan-mode instructions." },
      { name: "deliverable:file-references", order: 9000, text: "DELIV" },
      { name: "deployment:persona-suffix", order: 10200, text: personaSuffix },
      { name: "plan-mode:protocol", order: 10211, text: unifiedProtocol },
    ],
  });
  const noCtxStatusOrder = noCtxStatus.sections.find((s) => s.name === "plan:status")?.order ?? 0;
  ok(noCtxStatusOrder > 10200 && noCtxStatus.sections.at(-1)?.name === "plan-mode:protocol",
    "M-01 无 contexts 时 plan:status 置尾到 maxStableOrder 之后", JSON.stringify(noCtxStatus.sections.map((s) => [s.name, s.order])));
  ok(stabilizePlanPromptAssembly(noCtxStatus) === noCtxStatus, "M-01 无 contexts plan:status 置尾路径幂等");

  // 3b. M-01 真实 DSH 0.4.0-rc.1 section 顺序（-1000/0/500/501/800/5000/9000/10000/10100/10200/10211）
  //     OFF → ON → EXIT：plan:policy & plan:status 迁出 sections，exit_plan_mode 剥离至 tools:sdk:tail（> 10211）
  {
    const build04Sdk = (includeExit) => {
      const blocks = [
        "```ts\ntype JsonValue = null | boolean | number | string\n```",
        "Available `run_code` tool `edit`:\n\nEdit a file.\n```ts\ntools.edit: (args: { path: string }) => Promise<{ ok: boolean }>\n```",
        ...(includeExit ? [
          "Available `run_code` tool `exit_plan_mode`:\n\nPresent the plan for review.\n```ts\ntools.exit_plan_mode: (args: { plan: string }) => Promise<{ approved: boolean }>\n```",
        ] : []),
        "Available `run_code` tool `fl_bash`:\n\nRun bash.\n```ts\ntools.fl_bash: (args: { command: string }) => Promise<{ exitCode: number }>\n```",
        "Available `run_code` tool `write`:\n\nWrite a file.\n```ts\ntools.write: (args: { path: string; content: string }) => Promise<{ ok: boolean }>\n```",
      ];
      return "## Writing code for run_code\n\nProgram-only SDK bindings:\n\n" + blocks.join("\n\n");
    };
    const split = extractSdkTailSections(build04Sdk(true));
    ok(split !== null && split.head === build04Sdk(false) && split.tail.startsWith("Available `run_code` tool `exit_plan_mode`:"),
      "M-01 extractSdkTailSections 剥离 exit_plan_mode 后 head 与未进入态 tools:sdk 逐字节一致");
    ok(extractSdkTailSections(build04Sdk(false)) === null && extractSdkTailSections(buildSampleSdk(true)) === null,
      "M-01 extractSdkTailSections 对无目标工具或 0.2/0.3 接口式 SDK 返回 null（fail-closed）");

    const make04Assembly = (mode) => ({
      sections: [
        { name: "harness:identity", order: -1000, text: "You are an AI agent powered by DeepSeek Harness." },
        { name: "deployment:persona-prefix", order: 0, text: "You are a coding agent." },
        { name: "plan:policy", order: 500, text: mode === "off" ? "" : planPolicyText },
        { name: "plan:status", order: 501, text: mode === "off" ? "" : (mode === "on" ? "Plan mode is active. Follow the plan-mode instructions." : "Plan mode is inactive. The plan-mode instructions no longer apply.") },
        { name: "tools:ptc-only", order: 800, text: "`run_code` is the only tool you can call directly." },
        { name: "tools:sdk", order: 5000, text: build04Sdk(mode !== "off"), interpolate: false },
        { name: "deliverable:file-references", order: 9000, text: "Deliverables guidance." },
        { name: "harness:source", order: 10000, text: "Harness source info." },
        { name: "web:surface", order: 10100, text: "Web surface info." },
        { name: "deployment:persona-suffix", order: 10200, text: personaSuffix },
        { name: "plan-mode:protocol", order: 10211, text: unifiedProtocol },
      ],
      contexts: [{ name: "working-directory", text: "/repo" }],
      variables: { model: "flash" },
    });

    const off04 = stabilizePlanPromptAssembly(make04Assembly("off"));
    const on04 = stabilizePlanPromptAssembly(make04Assembly("on"));
    const exit04 = stabilizePlanPromptAssembly(make04Assembly("exit"));
    const offText = renderSections(off04);
    const onText = renderSections(on04);
    const exitText = renderSections(exit04);
    const tailSec = on04.sections.find((s) => s.name === SDK_TAIL_SECTION);

    ok(tailSec && tailSec.order > 10211 && tailSec.interpolate === false && on04.sections.at(-1) === tailSec,
      "M-01 0.4.0-rc.1：exit_plan_mode 剥离至 tools:sdk:tail 且 order > 10211（位于 9000–10211 之后）",
      JSON.stringify(on04.sections.map((s) => [s.name, s.order])));
    ok(!on04.sections.some((s) => s.name === "plan:policy" || s.name === "plan:status")
      && !exit04.sections.some((s) => s.name === "plan:policy" || s.name === "plan:status"),
      "M-01 0.4.0-rc.1：ON/EXIT 的 system sections 均不含动态 plan:policy / plan:status");
    ok(commonPrefixLen(offText, onText) === offText.length && onText.startsWith(offText + "\n\nAvailable `run_code` tool `exit_plan_mode`:"),
      "M-01 0.4.0-rc.1：OFF→ON 公共前缀命中整个 OFF system prompt 100%（仅末尾追加 exit_plan_mode）",
      `prefix=${commonPrefixLen(offText, onText)}/${offText.length}`);
    ok(onText === exitText, "M-01 0.4.0-rc.1：ON→EXIT system prompt 全量 0 字节变动", `len ${onText.length} vs ${exitText.length}`);
    ok(on04.contexts.some((c) => c.name === "plan:policy" && c.text === planPolicyText)
      && on04.contexts.some((c) => c.name === "plan:status" && c.text.startsWith("Plan mode is active."))
      && !exit04.contexts.some((c) => c.name === "plan:policy")
      && exit04.contexts.some((c) => c.name === "plan:status" && c.text.startsWith("Plan mode is inactive.")),
      "M-01 0.4.0-rc.1：contexts 在 ON 包含 plan:policy+active status，在 EXIT 移除 plan:policy 并保留 inactive status");
    ok(stabilizePlanPromptAssembly(on04) === on04 && stabilizePlanPromptAssembly(exit04) === exit04,
      "M-01 0.4.0-rc.1：stabilizePlanPromptAssembly 对 ON/EXIT 均严格幂等");
  }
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
        const exitedCtx = renderContextSections(sp.refreshContext(exited, { agent: agentA }));
        ok(!renderPrompt(exited).includes("Plan mode is inactive.")
          && exited.contexts.some((c) => c.name === "plan:status" && c.text.includes("Plan mode is inactive."))
          && !exited.contexts.some((c) => c.name === "plan:policy")
          && !refresh(exited)
          && exitedCtx.some((c) => c.name === "plan:status" && c.text.includes("Plan mode is inactive.")),
          "#122 / M-01 退出后的装配和 refreshContext 都不重新注入规划规则，且 plan:status 经 contexts 投递");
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

      // 5b. 真实宿主 OFF→ON→EXIT。0.3 和 0.4 都提供会话投影与 renderToolsSdk，
      //     但只有分段式 SDK 能将 exit_plan_mode 从 tools:sdk 分离为独立尾节。
      let renderToolsSdk = null;
      try {
        ({ renderToolsSdk } = await import("@deepseek-ai/dsh-tool-registry-ptc"));
      } catch (error) {
        if (error.code !== "ERR_MODULE_NOT_FOUND" || process.env.DSH_TEST_PTC_REGISTRY === "1") throw error;
      }
      if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
        ok(typeof renderToolsSdk === "function", "真实 PTC 注册表提供 renderToolsSdk");
      }
      if (typeof renderToolsSdk === "function") {
        const ctx04 = new Context();
        const projected04 = SystemPrompt.inject?.includes("sessionProjections");
        if (projected04) {
          await ctx04.plugin((await import("@deepseek-ai/dsh-session-data-persisted")).default);
          await ctx04.plugin((await import("@deepseek-ai/dsh-session-projection")).default);
        }
        await ctx04.plugin(SystemPrompt, { includeRuntimeContext: false, personaPrefix: "PRE", personaSuffix: "SUF" });
        ctx04.plugin(promptCachePlugin, { enabled: true });
        await new Promise((r) => setTimeout(r, 30));
        const sp04 = ctx04.get("systemPrompt");
        let entered04 = false;
        let active04 = false;
        const baseSchemas = [
          { name: "edit", description: "Edit a file.", parameters: { type: "object", properties: { path: { type: "string" } } }, output: { type: "object", properties: { ok: { type: "boolean" } } } },
          { name: "fl_bash", description: "Run bash.", parameters: { type: "object", properties: { command: { type: "string" } } }, output: { type: "object", properties: { exitCode: { type: "number" } } } },
          { name: "write", description: "Write a file.", parameters: { type: "object", properties: { path: { type: "string" } } }, output: { type: "object", properties: { ok: { type: "boolean" } } } },
        ];
        const exitSchema = { name: "exit_plan_mode", description: "Present plan for review.", parameters: { type: "object", properties: { plan: { type: "string" } } }, output: { type: "object", properties: { approved: { type: "boolean" } } } };
        const sdkEmpty = renderToolsSdk([]);
        const sdkOnlyExit = renderToolsSdk([exitSchema]);
        const interfaceSdk = sdkEmpty.includes("interface ToolArgsMap {") && sdkEmpty.includes("interface ToolOutputMap {");
        const sdkBase = renderToolsSdk(baseSchemas);
        const sdkWithExit = renderToolsSdk([...baseSchemas, exitSchema]);

        sp04.section({
          name: "plan:policy",
          order: sp04.getSectionOrder("PLAN_POLICY"),
          text: () => (entered04 || active04 ? POLICY : ""),
        });
        sp04.section({
          name: "plan:status",
          order: sp04.getSectionOrder("PLAN_POLICY") + 1,
          text: () => (!entered04 && !active04 ? "" : (active04
            ? "Plan mode is active. Follow the plan-mode instructions."
            : "Plan mode is inactive. The plan-mode instructions no longer apply.")),
        });
        sp04.section({
          name: "tools:sdk",
          order: sp04.getSectionOrder("TOOLS_SDK"),
          interpolate: false,
          text: () => entered04 || active04 ? sdkWithExit : sdkBase,
        });
        sp04.section({ name: "deliverable:file-references", order: 9000, text: "DELIV" });
        sp04.section({ name: "harness:source", order: 10000, text: "SRC" });
        sp04.section({ name: "web:surface", order: 10100, text: "WEB" });
        sp04.section({ name: "plan-mode:protocol", order: resolvePlanProtocolOrder(sp04), text: "ASSESSMENT MODE\nTODO SYNC" });
        sp04.context({ name: "working-directory", order: 100, text: "/repo" });

        const sess04 = { id: "real-04-e2e" };
        const agent04 = { session: sess04 };

        const a04Off = await sp04.assemble({ agent: agent04 });
        const p04Off = renderPrompt(a04Off);
        const c04Off = renderContextSections(sp04.refreshContext(a04Off, { agent: agent04 }));

        entered04 = true;
        active04 = true;
        const a04On = await sp04.assemble({ agent: agent04 });
        const p04On = renderPrompt(a04On);
        const c04On = renderContextSections(sp04.refreshContext(a04On, { agent: agent04 }));

        active04 = false;
        const a04Exit = await sp04.assemble({ agent: agent04 });
        const p04Exit = renderPrompt(a04Exit);
        const c04Exit = renderContextSections(sp04.refreshContext(a04Exit, { agent: agent04 }));

        if (interfaceSdk) {
          const onSdk = a04On.sections.find((s) => s.name === "tools:sdk")?.text ?? "";
          const maps = [...onSdk.matchAll(/^interface Tool(?:Args|Output)Map \{([\s\S]*?)^\}/gm)];
          const members = maps.map(([, body]) => [...body.matchAll(/^  (\w+):/gm)].map((m) => m[1]));
          const expectedOrder = [...baseSchemas, exitSchema].map((s) => s.name).join();
          ok(members.length === 2 && members.every((keys) => keys.join() === expectedOrder)
            && onSdk.length === sdkWithExit.length && p04Off.includes(sdkBase)
            && p04On === p04Off.replace(sdkBase, () => onSdk)
            && !a04On.sections.some((s) => s.name === SDK_TAIL_SECTION),
            "M-01 接口式 SDK 只在两个接口内将 exit_plan_mode 置尾，保持其余提示不变", JSON.stringify(members));
        } else {
          ok(commonPrefixLen(p04Off, p04On) === p04Off.length && p04On.startsWith(p04Off + "\n\nAvailable `run_code` tool `exit_plan_mode`:"),
            "M-01 分段式 SDK 的 OFF→ON 仅在系统提示末尾追加 exit_plan_mode",
            `prefix=${commonPrefixLen(p04Off, p04On)}/${p04Off.length}`);
        }
        ok(p04On === p04Exit,
          "M-01 真实宿主 ON→EXIT system prompt 全量 0 字节变动",
          `len ${p04On.length} vs ${p04Exit.length}`);
        ok(c04Off.length === 0
          && c04On.some((c) => c.name === "plan:policy" && c.text === POLICY)
          && c04On.some((c) => c.name === "plan:status" && c.text.startsWith("Plan mode is active."))
          && !c04Exit.some((c) => c.name === "plan:policy")
          && c04Exit.some((c) => c.name === "plan:status" && c.text.startsWith("Plan mode is inactive.")),
          "M-01 真实宿主（includeRuntimeContext=false）：plan:policy 与 plan:status 均经 required contexts 正确投递与切换",
          JSON.stringify({ off: c04Off.map((c) => c.name), on: c04On.map((c) => c.name), exit: c04Exit.map((c) => c.name) }));

        await ctx04.stop?.();

        // 5c. P1-1 / P1-2 / P2-4 端到端回归：
        //   (a) P1-1: 旧会话已提交 plan:status / plan:policy 后升级，systemUpdates() 必须发出 retire 更新并从 systemSections 彻底清除，
        //       且 renderPrompt() 不含退休占位文本；新会话 OFF->ON->EXIT 不产生多余退休噪音；
        //       tools:sdk:tail 先提交、下一步消失时，systemUpdates() 正确退休并从 systemSections 清除；
        //   (b) P1-2: 退出当步 assemble() -> session/event(plan/mode active=false) + clearPromptCachePolicy -> refreshContext()
        //       仍保留 inactive plan:status 且不含 plan:policy；agent/disposed 清空两项；
        //   (c) P2-4: 单工具仅在分段式 SDK 中拆分，接口式 SDK 整体替换。
        if (projected04) {
          const { ArraySessionData } = await import("@deepseek-ai/dsh-session-data");
          const { createMessage } = await import("@deepseek-ai/dsh-llm");
          const ctxRetire = new Context();
          await ctxRetire.plugin((await import("@deepseek-ai/dsh-session-data-persisted")).default);
          await ctxRetire.plugin((await import("@deepseek-ai/dsh-session-projection")).default);
          await ctxRetire.plugin(SystemPrompt, { includeRuntimeContext: false, personaPrefix: "PRE", personaSuffix: "SUF" });
          const cacheScope = ctxRetire.plugin(promptCachePlugin, { enabled: true });
          await new Promise((r) => setTimeout(r, 30));
          const spR = ctxRetire.get("systemPrompt");
          const sessionDataSvc = ctxRetire.get("sessionData");
          const readCommittedNames = (sess) => {
            const entry = sess.readonlyView().getState("systemSections");
            return (entry?.value?.sections || []).map((s) => s.name);
          };
          const makeProjSession = (id, initialEvents = []) => {
            const data = new ArraySessionData({ header: { id }, events: initialEvents.slice(), inheritedEventCount: 0 }, sessionDataSvc);
            const surfaceNodes = initialEvents.map((ev, i) => ({ seq: i, isEmpty: false }));
            const sess = {
              id,
              readonlyView: () => data.readonlyView(),
              get seq() { return data.seq; },
              surface: { nodes: surfaceNodes, systemNodes: surfaceNodes.slice() },
              commitUpdates(updates) {
                for (const u of updates) {
                  const seq = data.seq;
                  data.append([{ seq, type: "system/message", data: { turn: 1, step: 1, message: u.message } }]);
                  surfaceNodes.push({ seq, isEmpty: u.message.content.length === 0 });
                  sess.surface.systemNodes.push({ seq, isEmpty: u.message.content.length === 0 });
                }
              },
              appendEvent(type, evData) {
                const ev = { seq: data.seq, type, data: evData };
                data.append([ev]);
                return ev;
              },
            };
            return sess;
          };

          let enteredR = true;
          let activeR = true;
          let includeExitTool = true;
          let singleToolMode = false;
          spR.section({
            name: "plan:policy",
            order: spR.getSectionOrder("PLAN_POLICY"),
            text: () => (enteredR || activeR ? POLICY : ""),
          });
          spR.section({
            name: "plan:status",
            order: spR.getSectionOrder("PLAN_POLICY") + 1,
            text: () => (!enteredR && !activeR ? "" : (activeR
              ? "Plan mode is active. Follow the plan-mode instructions."
              : "Plan mode is inactive. The plan-mode instructions no longer apply.")),
          });
          spR.section({
            name: "tools:sdk",
            order: spR.getSectionOrder("TOOLS_SDK"),
            interpolate: false,
            text: () => {
              if (singleToolMode) return includeExitTool ? sdkOnlyExit : sdkEmpty;
              return includeExitTool ? sdkWithExit : sdkBase;
            },
          });
          spR.section({ name: "plan-mode:protocol", order: resolvePlanProtocolOrder(spR), text: "ASSESSMENT MODE\nTODO SYNC" });

          // (a1) P1-1: 旧会话曾直接提交 plan:policy 与 plan:status
          const legacyMsg = createMessage({
            role: "system",
            content: [
              { type: "text", text: "You are an AI agent powered by DeepSeek Harness." },
              { type: "text", text: POLICY },
              { type: "text", text: "Plan mode is active. Follow the plan-mode instructions." },
            ],
            source: {
              kind: "system-prompt",
              sections: [
                { name: "harness:identity", order: -1000, state: "active", contentIndex: 0 },
                { name: "plan:policy", order: 500, state: "active", contentIndex: 1 },
                { name: "plan:status", order: 501, state: "active", contentIndex: 2 },
              ],
            },
          });
          const legacySess = makeProjSession("legacy-upgraded", [
            { seq: 0, type: "system/message", data: { turn: 1, step: 1, message: legacyMsg } },
          ]);
          const legacyAgent = { session: legacySess };
          ok(readCommittedNames(legacySess).includes("plan:status") && readCommittedNames(legacySess).includes("plan:policy"),
            "P1-1 准备：旧会话 systemSections 初始含已提交的 plan:policy 与 plan:status");
          const aUp = await spR.assemble({ session: legacySess, agent: legacyAgent });
          const pUp = renderPrompt(aUp);
          const uUp = aUp.systemUpdates(false);
          const retiredNames = uUp.flatMap((u) => (u.message.source?.sections || []).filter((s) => s.state === "retired").map((s) => s.name));
          legacySess.commitUpdates(uUp);
          const committedAfterUp = readCommittedNames(legacySess);
          const aUpNext = await spR.assemble({ session: legacySess, agent: legacyAgent });
          const uUpNext = aUpNext.systemUpdates(false);
          ok(retiredNames.includes("plan:status") && retiredNames.includes("plan:policy")
            && !committedAfterUp.includes("plan:status") && !committedAfterUp.includes("plan:policy")
            && !pUp.includes("no longer apply.")
            && uUpNext.length === 0,
            "P1-1: 旧会话升级后 systemUpdates() 退休并从 systemSections 彻底清除 plan:policy/plan:status，renderPrompt 不含退休占位文本且后续步无多余更新",
            JSON.stringify({ retiredNames, committedAfterUp, nextUpdates: uUpNext.length }));

          // (a2) P1-1: 只有确实提交了独立尾节的宿主，才应在工具消失时发出对应的退休更新。
          ok(committedAfterUp.includes("tools:sdk") && committedAfterUp.includes(SDK_TAIL_SECTION) === !interfaceSdk,
            "P1-1 准备：只为分段式 SDK 提交 tools:sdk:tail", JSON.stringify(committedAfterUp));
          includeExitTool = false;
          const aTailGone = await spR.assemble({ session: legacySess, agent: legacyAgent });
          const uTailGone = aTailGone.systemUpdates(false);
          const retiredTail = uTailGone.flatMap((u) => (u.message.source?.sections || []).filter((s) => s.state === "retired").map((s) => s.name));
          legacySess.commitUpdates(uTailGone);
          const committedAfterTailGone = readCommittedNames(legacySess);
          const aTailGone2 = await spR.assemble({ session: legacySess, agent: legacyAgent });
          ok(retiredTail.includes(SDK_TAIL_SECTION) === !interfaceSdk
            && !committedAfterTailGone.includes(SDK_TAIL_SECTION)
            && aTailGone.sections.find((s) => s.name === "tools:sdk")?.text === sdkBase
            && !renderPrompt(aTailGone).includes("The earlier instructions from tools:sdk:tail no longer apply.")
            && aTailGone2.systemUpdates(false).length === 0,
            "P1-1: 移除工具后恢复基础 SDK，按需退休 tools:sdk:tail 且不重复更新",
            JSON.stringify({ retiredTail, committedAfterTailGone }));

          // (a3) P1-1: 全新会话 OFF -> ON -> EXIT 不产生任何 plan:policy / plan:status 退休噪音
          enteredR = false; activeR = false; includeExitTool = false;
          const freshSess = makeProjSession("fresh-04");
          const freshAgent = { session: freshSess };
          const fOff = await spR.assemble({ session: freshSess, agent: freshAgent });
          const uFOff = fOff.systemUpdates(false);
          freshSess.commitUpdates(uFOff);
          enteredR = true; activeR = true; includeExitTool = true;
          const fOn = await spR.assemble({ session: freshSess, agent: freshAgent });
          const uFOn = fOn.systemUpdates(false);
          freshSess.commitUpdates(uFOn);
          activeR = false;
          const fExit = await spR.assemble({ session: freshSess, agent: freshAgent });
          const uFExit = fExit.systemUpdates(false);
          const freshRetired = [...uFOff, ...uFOn, ...uFExit].flatMap((u) => (u.message.source?.sections || []).filter((s) => s.state === "retired").map((s) => s.name));
          ok(freshRetired.length === 0 && uFExit.length === 0,
            "P1-1: 新会话 OFF->ON->EXIT 不产生多余退休噪音，且 ON->EXIT systemUpdates 为空",
            JSON.stringify({ freshRetired, uFExitLen: uFExit.length }));

          // (b) P1-2: 退出当步时序 assemble() -> session/event(plan/mode active=false) + clearPromptCachePolicy -> refreshContext()
          //     必须仍保留 inactive plan:status，同时清空 plan:policy；agent/disposed 才清空两项
          enteredR = true; activeR = true; includeExitTool = true;
          const exitStepSess = makeProjSession("exit-step-p12");
          const exitStepAgent = { session: exitStepSess };
          await spR.assemble({ session: exitStepSess, agent: exitStepAgent });
          // 退出当步：先 assemble()（产出 inactive status），随后 pre-step 触发 session/event(plan/mode active=false) 与 clearPromptCachePolicy
          activeR = false;
          const aExitStep = await spR.assemble({ session: exitStepSess, agent: exitStepAgent });
          const exitEv = exitStepSess.appendEvent("plan/mode", { active: false });
          ctxRetire.emit?.("session/event", exitStepSess, exitEv);
          clearPromptCachePolicy(ctxRetire, exitStepSess);
          const refreshedExit = renderContextSections(spR.refreshContext(aExitStep, { session: exitStepSess, agent: exitStepAgent }));
          ok(refreshedExit.some((c) => c.name === "plan:status" && c.text.includes("Plan mode is inactive. The plan-mode instructions no longer apply."))
            && !refreshedExit.some((c) => c.name === "plan:policy"),
            "P1-2: 退出当步 assemble() -> session/event(active=false) + clearPromptCachePolicy -> refreshContext() 保留 inactive plan:status 且不含 plan:policy",
            JSON.stringify(refreshedExit));
          // agent/disposed 时同时清空 policy 与 status
          ctxRetire.emit?.("agent/disposed", { agent: exitStepAgent });
          const afterDisposed = renderContextSections(spR.refreshContext(aExitStep, { session: exitStepSess, agent: exitStepAgent }));
          ok(!afterDisposed.some((c) => c.name === "plan:status") && !afterDisposed.some((c) => c.name === "plan:policy"),
            "P1-2: agent/disposed 清空 policy 与 status 两项缓存", JSON.stringify(afterDisposed));

          // (c) P2-4: 单工具不会触发段内重排，分段式 SDK 可拆出独立尾节。
          const singleSplit = extractSdkTailSections(sdkOnlyExit);
          ok(moveSdkToolsToTail(sdkOnlyExit) === sdkOnlyExit, "P2-4: 单工具不做段内重排");
          if (interfaceSdk) {
            ok(singleSplit === null, "P2-4: 接口式单工具 SDK 保持完整");
          } else {
            ok(singleSplit?.head === sdkEmpty && singleSplit.tail.startsWith("Available `run_code` tool `exit_plan_mode`:")
              && singleSplit.head + "\n\n" + singleSplit.tail === sdkOnlyExit,
              "P2-4: 分段式单工具 SDK 可无损分离空 SDK 导语与工具尾节", JSON.stringify(singleSplit));
            const bareTool = sdkOnlyExit.slice(sdkEmpty.length + 2);
            ok(extractSdkTailSections(bareTool) === null, "P2-4: 无导语的纯单工具段返回 null");
          }

          // 端到端验证：0 工具(OFF) -> 仅 exit_plan_mode(ON)
          singleToolMode = true;
          enteredR = false; activeR = false; includeExitTool = false;
          const singleSess = makeProjSession("single-tool-p24");
          const singleAgent = { session: singleSess };
          const s0Off = await spR.assemble({ session: singleSess, agent: singleAgent });
          const p0Off = renderPrompt(s0Off);
          enteredR = true; activeR = true; includeExitTool = true;
          const s1On = await spR.assemble({ session: singleSess, agent: singleAgent });
          const p1On = renderPrompt(s1On);
          if (interfaceSdk) {
            ok(p0Off.includes(sdkEmpty) && p1On === p0Off.replace(sdkEmpty, () => sdkOnlyExit)
              && !s1On.sections.some((s) => s.name === SDK_TAIL_SECTION),
              "P2-4 端到端：单工具仅更新接口式 SDK，不创建独立尾节");
          } else {
            ok(p1On.startsWith(p0Off + "\n\nAvailable `run_code` tool `exit_plan_mode`:")
              && s1On.sections.some((s) => s.name === SDK_TAIL_SECTION && s.order > 10211),
              "P2-4 端到端：分段式 SDK 从零到单工具时完整保留前缀且 tools:sdk:tail 置尾",
              `prefix=${commonPrefixLen(p0Off, p1On)}/${p0Off.length}`);
          }

          if (!interfaceSdk) {
            const onUpdates = s1On.systemUpdates(false);
            singleSess.commitUpdates(onUpdates);
            ok(readCommittedNames(singleSess).includes(SDK_TAIL_SECTION), "卸载前 SDK 尾节已提交");
            const saved = onUpdates.map((u, seq) => ({ seq, type: "system/message", data: { turn: 1, step: 1, message: u.message } }));
            enteredR = activeR = includeExitTool = false;
            await cacheScope.dispose();
            const assertRetired = async (session, label) => {
              const out = await spR.assemble({ session, agent: { session } });
              const updates = out.systemUpdates(false);
              session.commitUpdates(updates);
              ok(updates.some(u => u.message.source?.sections?.some(s => s.name === SDK_TAIL_SECTION && s.state === "retired"))
                && !readCommittedNames(session).includes(SDK_TAIL_SECTION) && !renderPrompt(out).includes("exit_plan_mode"),
                label);
              const next = await spR.assemble({ session, agent: { session } });
              ok(next.systemUpdates(false).length === 0, label + " 后续步骤不重复退休");
            };
            await assertRetired(singleSess, "卸载后宿主退休工具尾节");
            const envBefore = process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
            try {
              process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = "0";
              await ctxRetire.plugin(promptCachePlugin, { enabled: false });
              const restored = makeProjSession("restored-without-cache", saved);
              ok(readCommittedNames(restored).includes(SDK_TAIL_SECTION), "重新载入旧会话时投影仍含工具尾节");
              await assertRetired(restored, "禁用缓存后恢复旧会话只清理遗留尾节");
            } finally {
              if (envBefore === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE;
              else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = envBefore;
            }
          }
          await ctxRetire.stop?.();
        }
      }
    } finally {
      if (prevEnv === undefined) delete process.env.DSH_FLASH_PRESETS_PROMPT_CACHE; else process.env.DSH_FLASH_PRESETS_PROMPT_CACHE = prevEnv;
    }
  }
}

console.log(failed === 0 ? `prompt-cache: ${passed}/${passed} passed` : `prompt-cache: ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
