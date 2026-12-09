// 计划模式前缀缓存稳定器（Issue #100）：
//
// 根因：Prompt caching 是严格前缀匹配（渲染顺序：tools → system → messages）。
//   1. DSH 原生 `plan:policy`（order 500）与旧版 `plan-mode:protocol`（order 501）位于
//      `tools:sdk`（order 5000，约 10 万字符）与 `deployment:persona-suffix`（order 10200）之前，
//      进入/退出计划模式或切换 phase 时，前面段落一变，后面 10 万字符全部错位、缓存命中率跌到 0–6%。
//   2. `exit_plan_mode` 仅在首次进入计划模式后注册，而 PTC `tools:sdk` 按字典序渲染工具目录，
//      `exit_plan_mode` 恰好插在 `edit` 与 `fl_bash` 之间（约第 1.3 万字符），使后面 86.9% 的工具目录错位。
//
// 方案（纯运行时无侵入，不改 node_modules/@deepseek-ai/*）：
//   1. 将 `plan-mode:protocol` 的默认 order 迁到 `DEPLOYMENT_PERSONA_SUFFIX` 之后（10211）；
//   2. 通过 DSH 官方 `system-prompt/assemble` waterfall 钩子：
//      · 把原生 `plan:policy` 搬到所有稳定段之后、紧贴 `plan-mode:protocol` 之前；
//      · 把 `tools:sdk` 的 `ToolArgsMap` / `ToolOutputMap` 中的 `exit_plan_mode` 移到接口末尾（fail-closed 校验）。
//   3. 可通过 `flash-presets.config.promptCache.enabled: false` 或环境变量 `DSH_FLASH_PRESETS_PROMPT_CACHE=0` 关闭。

const TAG = "[prompt-cache]";
const DEFAULT_TAIL_TOOLS = Object.freeze(["exit_plan_mode"]);
const PLAN_TAIL_SECTIONS = Object.freeze(["plan:policy", "plan-mode:protocol"]);
const ATTACHED_PROMPTS = new WeakSet();

/** 解析 `plan-mode:protocol` 的尾部段序（位于 `DEPLOYMENT_PERSONA_SUFFIX` 之后）。 */
export function resolvePlanProtocolOrder(systemPrompt) {
  try {
    if (systemPrompt && typeof systemPrompt.getSectionOrder === "function") {
      const suffix = systemPrompt.getSectionOrder("DEPLOYMENT_PERSONA_SUFFIX");
      if (typeof suffix === "number" && Number.isFinite(suffix) && suffix >= 10000) {
        return suffix + 11;
      }
    }
  } catch (error) {}
  return 10211;
}

/** 环境变量优先于插件行配置：DSH_FLASH_PRESETS_PROMPT_CACHE=0 关闭，=1 强制开启，默认开启。 */
export function isPromptCacheEnabled(config, env = process.env) {
  const raw = env && env.DSH_FLASH_PRESETS_PROMPT_CACHE;
  if (raw === "0" || raw === "false" || raw === "off") return false;
  if (raw === "1" || raw === "true" || raw === "on") return true;
  if (config && typeof config === "object" && config.enabled === false) return false;
  return true;
}

const KEY_LINE_RE = /^  ([A-Za-z_$][A-Za-z0-9_$]*|"(?:[^"\\]|\\.)*")\s*:\s/;

function parseMemberKey(token) {
  if (!token) return null;
  if (token.startsWith("\"")) {
    try { return JSON.parse(token); } catch (error) { return null; }
  }
  return token;
}

/**
 * 将单个 TypeScript interface 块（`interface ToolArgsMap {` / `interface ToolOutputMap {`）
 * 中指定工具的成员声明（含紧邻的 2 空格 JSDoc 注释）无损移至接口末尾。
 * 任何结构不符或回拼不能逐字节还原原正文时，立即 fail-closed 返回原文。
 */
function reorderInterfaceBlock(text, header, tailSet) {
  if (typeof text !== "string" || text.length === 0) return text;
  let startIdx = -1;
  if (text.startsWith(header + "\n")) {
    startIdx = 0;
  } else {
    const found = text.indexOf("\n" + header + "\n");
    if (found < 0) return text;
    startIdx = found + 1;
  }
  const bodyStart = startIdx + header.length + 1;
  const closeIdx = text.indexOf("\n}", bodyStart);
  if (closeIdx < 0) return text;
  const body = text.slice(bodyStart, closeIdx);
  if (body.length === 0) return text;

  const lines = body.split("\n");
  const members = [];
  let curLines = [];
  let curKey = null;
  let inDoc = false;

  const flush = () => {
    if (curLines.length === 0) return true;
    if (curKey === null) return false;
    members.push({ key: curKey, raw: curLines.join("\n") });
    curLines = [];
    curKey = null;
    return true;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (inDoc) {
      curLines.push(line);
      if (/\*\/\s*$/.test(line)) inDoc = false;
      continue;
    }
    if (/^  \/\*\*/.test(line)) {
      if (curKey !== null) {
        if (!flush()) return text;
      }
      curLines.push(line);
      if (!/\*\/\s*$/.test(line)) inDoc = true;
      continue;
    }
    const km = KEY_LINE_RE.exec(line);
    if (km) {
      if (curKey !== null) {
        if (!flush()) return text;
      }
      curKey = parseMemberKey(km[1]);
      if (curKey === null) return text;
      curLines.push(line);
      continue;
    }
    if (curLines.length === 0) return text;
    curLines.push(line);
  }
  if (inDoc || !flush()) return text;
  if (members.length < 2) return text;
  // Fail-closed 自检：所有切片按原顺序回拼必须与原正文逐字节一致，绝不截断或改写任何字符
  if (members.map((m) => m.raw).join("\n") !== body) return text;

  const head = [];
  const tail = [];
  for (const m of members) {
    if (tailSet.has(m.key)) tail.push(m);
    else head.push(m);
  }
  if (tail.length === 0 || head.length === 0) return text;
  const reordered = [...head, ...tail].map((m) => m.raw).join("\n");
  if (reordered === body) return text;
  return text.slice(0, bodyStart) + reordered + text.slice(closeIdx);
}

/**
 * 将 PTC `tools:sdk` 文本中模式相关工具（默认 `exit_plan_mode`）移到
 * `ToolArgsMap` 与 `ToolOutputMap` 的末尾，避免首次进入计划模式时破坏工具目录前段缓存。
 */
export function moveSdkToolsToTail(text, tailToolNames = DEFAULT_TAIL_TOOLS) {
  if (typeof text !== "string" || text.length === 0) return text;
  const tailSet = new Set(Array.isArray(tailToolNames) ? tailToolNames : DEFAULT_TAIL_TOOLS);
  if (tailSet.size === 0) return text;
  let hasAny = false;
  for (const name of tailSet) {
    if (text.includes(name)) { hasAny = true; break; }
  }
  if (!hasAny) return text;
  let out = reorderInterfaceBlock(text, "interface ToolArgsMap {", tailSet);
  out = reorderInterfaceBlock(out, "interface ToolOutputMap {", tailSet);
  return out;
}

/**
 * 稳定化一次 `system-prompt/assemble` 的装配结果：
 *   1. 把 `plan:policy` 与 `plan-mode:protocol` 移至所有稳定段之后，并保持 `plan:policy` 紧邻 `plan-mode:protocol` 之前；
 *   2. 把 `tools:sdk` 中的 `exit_plan_mode` 排至 `ToolArgsMap` / `ToolOutputMap` 末尾。
 * 幂等、无副作用；未发生变化时原样返回入参。
 */
export function stabilizePlanPromptAssembly(assembly, opts = {}) {
  if (!assembly || typeof assembly !== "object" || !Array.isArray(assembly.sections)) return assembly;
  const tailToolNames = opts.tailTools ?? DEFAULT_TAIL_TOOLS;
  const sections = assembly.sections;
  let changed = false;

  const stable = [];
  const planPolicy = [];
  const planProtocol = [];
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    if (!sec || typeof sec !== "object") {
      stable.push(sec);
      continue;
    }
    if (sec.name === "plan:policy") {
      planPolicy.push(sec);
      continue;
    }
    if (sec.name === "plan-mode:protocol") {
      planProtocol.push(sec);
      continue;
    }
    if (sec.name === "tools:sdk" && typeof sec.text === "string") {
      const nextText = moveSdkToolsToTail(sec.text, tailToolNames);
      if (nextText !== sec.text) {
        changed = true;
        stable.push({ ...sec, text: nextText });
        continue;
      }
    }
    stable.push(sec);
  }

  const nextSections = [...stable, ...planPolicy, ...planProtocol];
  if (!changed) {
    if (nextSections.length !== sections.length) changed = true;
    else {
      for (let i = 0; i < sections.length; i += 1) {
        if (nextSections[i] !== sections[i]) { changed = true; break; }
      }
    }
  }
  if (!changed) return assembly;
  return { ...assembly, sections: nextSections };
}

/**
 * 向 `ctx` 挂载 `system-prompt/assemble` 监听器（同一 `ctx.systemPrompt` 实例幂等，不重复挂载）。
 * 返回可交给 `ctx.effect` 托管的清理函数（或 undefined）。
 */
export function attachPromptCacheStabilizer(ctx, config) {
  if (!ctx || typeof ctx.on !== "function") return undefined;
  let sp;
  try { sp = typeof ctx.get === "function" ? ctx.get("systemPrompt") : undefined; } catch (error) { sp = undefined; }
  if (sp === undefined) {
    try { sp = ctx.systemPrompt; } catch (error) { sp = undefined; }
  }
  if (sp && ATTACHED_PROMPTS.has(sp)) return undefined;
  if (sp) ATTACHED_PROMPTS.add(sp);
  const off = ctx.on("system-prompt/assemble", async (assembly, context, next) => {
    const out = await next();
    if (!isPromptCacheEnabled(config)) return out;
    try {
      return stabilizePlanPromptAssembly(out);
    } catch (error) {
      return out;
    }
  });
  return () => {
    if (sp) ATTACHED_PROMPTS.delete(sp);
    if (typeof off === "function") off();
  };
}

export const name = "dsh-flash-presets/prompt-cache";
export const inject = ["systemPrompt"];

export function apply(ctx, config) {
  if (!isPromptCacheEnabled(config)) {
    try { console.info(TAG + " 已关闭（DSH_FLASH_PRESETS_PROMPT_CACHE=0 或 promptCache.enabled=false）"); } catch (error) {}
    return;
  }
  const mount = () => attachPromptCacheStabilizer(ctx, config);
  if (typeof ctx.effect === "function") ctx.effect(mount, "flash-presets: prompt-cache stabilizer");
  else mount();
}

export { DEFAULT_TAIL_TOOLS, PLAN_TAIL_SECTIONS };
export default { name, inject, apply };
