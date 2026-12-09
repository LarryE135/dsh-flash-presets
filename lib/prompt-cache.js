// 计划模式前缀缓存稳定器（Issue #100 / #104）：
//
// 根因：Prompt caching 是严格前缀匹配（渲染顺序：tools → system → messages）。
//   1. 任何一处 system prompt 文本随会话状态变动（即便位于 system 末尾），都会使后面整段 messages
//      对话历史缓存全部失效（长会话实测命中率 98% → 0–4%，Issue #104）。
//   2. DSH 原生 `plan:policy` 在进入/退出计划模式时在 2,358 字符与空串之间切换；
//      `exit_plan_mode` 首次进入计划模式后注册，按字典序插在 `edit` 与 `fl_bash` 之间破坏工具目录前段。
//
// 方案（纯运行时无侵入，不改 node_modules/@deepseek-ai/*）：
//   1. 将 `plan-mode:protocol` 的默认 order 迁到 `DEPLOYMENT_PERSONA_SUFFIX` 之后（10211）；
//   2. 通过 DSH 官方 `system-prompt/assemble` waterfall 钩子：
//      · 把原生 `plan:policy` 从 `assembly.sections` 迁出到 `assembly.contexts`（配合 `required: true`
//        的运行期上下文注册，由 DSH 原生 `RuntimeContextProjection` 仅在状态切换时追加到 `messages`
//        末尾的 `<system-reminder>`，保持 `system` 整段零变动；若无 `contexts` 通道则保守退回段尾）；
//      · 把 `tools:sdk` 的 `ToolArgsMap` / `ToolOutputMap` 中的 `exit_plan_mode` 移到接口末尾（fail-closed 校验）。
//   3. 可通过 `flash-presets.config.promptCache.enabled: false` 或环境变量 `DSH_FLASH_PRESETS_PROMPT_CACHE=0` 关闭。

const TAG = "[prompt-cache]";
const DEFAULT_TAIL_TOOLS = Object.freeze(["exit_plan_mode"]);
const PLAN_TAIL_SECTIONS = Object.freeze(["plan:policy", "plan-mode:protocol"]);
const PLAN_POLICY_CONTEXT_ORDER = 900;
const CORDIS_ORIGINAL = Symbol.for("cordis.original");
const ATTACHED_KEY = Symbol.for("dsh-flash-presets.prompt-cache.attached");
const ATTACHED_PROMPTS = globalThis[ATTACHED_KEY] instanceof WeakSet
  ? globalThis[ATTACHED_KEY]
  : (globalThis[ATTACHED_KEY] = new WeakSet());

/** 解包 Cordis Traceable Proxy，返回跨插件作用域唯一的底层 SystemPrompt 标识（用于幂等去重）。 */
function resolvePromptKey(sp) {
  if (!sp || (typeof sp !== "object" && typeof sp !== "function")) return undefined;
  let cur = sp;
  for (let i = 0; i < 8; i += 1) {
    let orig;
    try { orig = cur[CORDIS_ORIGINAL]; } catch (error) { orig = undefined; }
    if (!orig || orig === cur || (typeof orig !== "object" && typeof orig !== "function")) break;
    cur = orig;
  }
  try {
    if (cur.layers && typeof cur.layers === "object") return cur.layers;
  } catch (error) {}
  return cur;
}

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
 *   1. 当 `assembly.contexts` 可用（DSH 0.2.1+ 默认具备）且未显式禁用 `relocatePlanPolicy` 时，
 *      将 `plan:policy` 从 `assembly.sections` 移出至 `assembly.contexts`（非空时追加、为空时清除），
 *      由 DSH 原生 `RuntimeContextProjection` 以追加式 `<system-reminder>` 用户消息投递，
 *      使整个 `system` 提示词在进出计划模式时 0 字节变动，保住长会话 `messages` 前缀缓存（Issue #104）；
 *      若 `assembly.contexts` 不可用，则退回将 `plan:policy` 搬到稳定段尾、紧邻 `plan-mode:protocol` 之前（Issue #100）。
 *   2. 将 `plan-mode:protocol` 保持在所有稳定段之后；
 *   3. 将 `tools:sdk` 中的 `exit_plan_mode` 排至 `ToolArgsMap` / `ToolOutputMap` 末尾。
 * 幂等、无副作用；未发生变化时原样返回入参。
 */
export function stabilizePlanPromptAssembly(assembly, opts = {}) {
  if (!assembly || typeof assembly !== "object" || !Array.isArray(assembly.sections)) return assembly;
  const tailToolNames = opts.tailTools ?? DEFAULT_TAIL_TOOLS;
  const relocate = opts.relocatePlanPolicy !== false && Array.isArray(assembly.contexts);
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

  let nextSections;
  let nextContexts = assembly.contexts;
  if (relocate && planPolicy.length > 0) {
    // 将 plan:policy 移出 system sections，转由 contexts（RuntimeContextProjection）按变化追加投递
    nextSections = [...stable, ...planProtocol];
    changed = true;
    const baseContexts = assembly.contexts.filter((c) => !c || typeof c !== "object" || c.name !== "plan:policy");
    const activePolicies = planPolicy.filter((sec) => typeof sec.text === "string" && sec.text.length > 0);
    if (activePolicies.length > 0) {
      const mergedText = activePolicies.map((sec) => sec.text).join("\n\n");
      const allLiteral = activePolicies.every((sec) => sec.interpolate === false);
      nextContexts = [
        ...baseContexts,
        {
          name: "plan:policy",
          text: mergedText,
          ...(allLiteral ? { interpolate: false } : {}),
        },
      ];
    } else {
      nextContexts = baseContexts;
    }
  } else {
    nextSections = [...stable, ...planPolicy, ...planProtocol];
  }

  if (!changed) {
    if (nextSections.length !== sections.length) changed = true;
    else {
      for (let i = 0; i < sections.length; i += 1) {
        if (nextSections[i] !== sections[i]) { changed = true; break; }
      }
    }
  }
  if (!changed) return assembly;
  return nextContexts === assembly.contexts
    ? { ...assembly, sections: nextSections }
    : { ...assembly, sections: nextSections, contexts: nextContexts };
}

function extractPlanPolicyText(assembly) {
  if (!assembly || typeof assembly !== "object" || !Array.isArray(assembly.sections)) return null;
  let found = false;
  const parts = [];
  for (let i = 0; i < assembly.sections.length; i += 1) {
    const sec = assembly.sections[i];
    if (sec && typeof sec === "object" && sec.name === "plan:policy") {
      found = true;
      if (typeof sec.text === "string" && sec.text.length > 0) parts.push(sec.text);
    }
  }
  return found ? parts.join("\n\n") : null;
}

/**
 * 向 `ctx` 挂载 `system-prompt/assemble` 监听器与 `required: true` 的 `plan:policy` 运行期上下文提供者
 * （同一 `ctx.systemPrompt` 实例幂等，不重复挂载）。
 * 返回可交给 `ctx.effect` 托管的清理函数（或 undefined）。
 */
export function attachPromptCacheStabilizer(ctx, config) {
  if (!ctx || typeof ctx.on !== "function") return undefined;
  let sp;
  try { sp = typeof ctx.get === "function" ? ctx.get("systemPrompt") : undefined; } catch (error) { sp = undefined; }
  if (sp === undefined) {
    try { sp = ctx.systemPrompt; } catch (error) { sp = undefined; }
  }
  const spKey = resolvePromptKey(sp);
  if (spKey && ATTACHED_PROMPTS.has(spKey)) return undefined;
  if (spKey) ATTACHED_PROMPTS.add(spKey);
  // 按 session WeakMap 记录最近一次装配捕获到的 plan:policy 正文，供 refreshContext() 与
  // includeRuntimeContext=false（runtimeContextSuppressed）路径读取，session 销毁自动回收。
  const policyBySession = new WeakMap();
  let offContext;
  if (sp && typeof sp.context === "function") {
    try {
      offContext = sp.context({
        name: "plan:policy",
        order: PLAN_POLICY_CONTEXT_ORDER,
        required: true,
        text: (context) => {
          if (!isPromptCacheEnabled(config)) return "";
          const sess = context?.agent?.session;
          if (!sess || typeof sess !== "object") return "";
          return policyBySession.get(sess) ?? "";
        },
      });
    } catch (error) {
      offContext = undefined;
    }
  }
  const ownContext = typeof offContext === "function";
  const off = ctx.on("system-prompt/assemble", async (assembly, context, next) => {
    const out = await next();
    if (!isPromptCacheEnabled(config)) return out;
    try {
      const policyText = extractPlanPolicyText(out);
      const sess = context?.agent?.session;
      let nextOut = out;
      if (sess && typeof sess === "object") {
        if (policyText !== null && policyText.length > 0) {
          policyBySession.set(sess, policyText);
        } else if (policyBySession.has(sess)) {
          policyBySession.delete(sess);
          // 若 plan:policy section 被热卸载（policyText === null），仅当由本实例注册了 plan:policy context 时才清掉旧缓存
          if (ownContext && policyText === null && nextOut && Array.isArray(nextOut.contexts) && nextOut.contexts.some((c) => c && c.name === "plan:policy")) {
            nextOut = { ...nextOut, contexts: nextOut.contexts.filter((c) => !c || c.name !== "plan:policy") };
          }
        }
      }
      return stabilizePlanPromptAssembly(nextOut);
    } catch (error) {
      return out;
    }
  });
  return () => {
    if (spKey) ATTACHED_PROMPTS.delete(spKey);
    if (typeof offContext === "function") {
      try { offContext(); } catch (error) {}
    }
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
