// DSH 0.4 owns plan:policy and plan:status. Only the dynamic SDK member
// needs a separate admission identity to keep the main tools:sdk stable.
const DEFAULT_TAIL_TOOLS = Object.freeze(["exit_plan_mode"]);
export const SDK_TAIL_SECTION = "tools:sdk:tail";
const TAIL_ORDER = 10212;
const CORDIS_ORIGINAL = Symbol.for("cordis.original");
const ATTACHED_KEY = Symbol.for("dsh-flash-presets.prompt-cache.attached.v3");
const ATTACHED_PROMPTS = globalThis[ATTACHED_KEY] instanceof WeakMap
  ? globalThis[ATTACHED_KEY]
  : (globalThis[ATTACHED_KEY] = new WeakMap());

// 解包 Cordis Proxy 取底层 SystemPrompt 实例（不拆 .layers）
function resolveRawPrompt(sp) {
  if (!sp || (typeof sp !== "object" && typeof sp !== "function")) return undefined;
  let cur = sp;
  for (let i = 0; i < 8; i += 1) {
    let orig;
    try { orig = cur[CORDIS_ORIGINAL]; } catch (error) { orig = undefined; }
    if (!orig || orig === cur || (typeof orig !== "object" && typeof orig !== "function")) break;
    cur = orig;
  }
  return cur;
}

// 解包 Cordis Proxy 取底层 SystemPrompt 标识用于幂等去重
function resolvePromptKey(sp) {
  const cur = resolveRawPrompt(sp);
  if (!cur) return undefined;
  try {
    if (cur.layers && typeof cur.layers === "object") return cur.layers;
  } catch (error) {}
  return cur;
}

export function promptCacheAttached(systemPrompt) {
  if (!systemPrompt) return null;
  return ATTACHED_PROMPTS.has(resolvePromptKey(systemPrompt));
}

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

export function isPromptCacheEnabled(config, env = process.env) {
  const raw = typeof env?.DSH_FLASH_PRESETS_PROMPT_CACHE === "string"
    ? env.DSH_FLASH_PRESETS_PROMPT_CACHE.trim().toLowerCase()
    : "";
  if (raw === "0" || raw === "false" || raw === "off") return false;
  if (raw === "1" || raw === "true" || raw === "on") return true;
  if (config && typeof config === "object" && config.enabled === false) return false;
  return true;
}

const SECTION_HEADING_RE = /^Available `run_code` tool `((?:\\`|[^`])+)`:\s*$/;

// 解析 DSH 0.4.0-rc.1+ PTC 分段式 tools:sdk（`Available \`run_code\` tool \`<name>\`:`）；
// 仅在围栏闭合并能逐字节还原原文时返回切片结构，否则 fail-closed 返回 null。
function parseToolSections(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (!text.includes("Available `run_code` tool `")) return null;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const sep = eol + eol;
  const lines = text.split(eol);

  // 逐行扫描围栏，定位顶层（非围栏内、紧跟空行或文首）且后面紧接 ```ts 签名的工具段起点
  const starts = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (i > 0 && lines[i - 1] !== "") continue;
    const m = SECTION_HEADING_RE.exec(line);
    if (!m) continue;
    // 校验该标题后紧跟 ```ts（无描述）或空行 + 描述 + ```ts，避免工具说明正文误匹配
    const directFence = lines[i + 1] === "```ts";
    const descThenFence = lines[i + 1] === "" && typeof lines[i + 2] === "string" && lines[i + 2] !== "" && lines[i + 3] === "```ts";
    if (!directFence && !descThenFence) continue;
    starts.push({ lineIdx: i, key: m[1].replace(/\\`/g, "`") });
  }
  if (inFence || starts.length < 1) return null;

  // 第一段工具标题前的全部前缀（包含导语、preamble 代码块以及紧邻的空行分隔符）
  const firstLine = starts[0].lineIdx;
  const prefix = firstLine === 0 ? "" : lines.slice(0, firstLine).join(eol) + eol;
  const sections = [];
  for (let s = 0; s < starts.length; s += 1) {
    const from = starts[s].lineIdx;
    const nextStart = s + 1 < starts.length ? starts[s + 1].lineIdx : lines.length;
    // 相邻两段之间必须由单个空行（即 sep = eol + eol）分隔；最后一段取至末尾（保留可能存在的尾随换行之外不截断）
    let end = nextStart;
    if (s + 1 < starts.length) {
      if (end < from + 2 || lines[end - 1] !== "") return null;
      end -= 1;
    }
    // 每段末行必须是闭合围栏 ```（最后一段后若存在非工具尾部文本，fail-closed 返回 null 避免越界移动）
    const bodyLines = lines.slice(from, end);
    if (bodyLines[bodyLines.length - 1] !== "```") return null;
    sections.push({ key: starts[s].key, raw: bodyLines.join(eol) });
  }

  // Fail-closed 自检：按原顺序回拼必须与原文逐字节一致
  if (prefix + sections.map((s) => s.raw).join(sep) !== text) return null;
  return { eol, sep, prefix, sections };
}

export function extractSdkTailSections(text, tailToolNames = DEFAULT_TAIL_TOOLS) {
  if (typeof text !== "string" || text.length === 0) return null;
  const tailSet = new Set(Array.isArray(tailToolNames) ? tailToolNames : DEFAULT_TAIL_TOOLS);
  if (tailSet.size === 0) return null;
  let hasAny = false;
  for (const name of tailSet) {
    if (text.includes(name)) { hasAny = true; break; }
  }
  if (!hasAny) return null;
  const parsed = parseToolSections(text);
  if (!parsed) return null;
  const head = [];
  const tail = [];
  for (const sec of parsed.sections) {
    if (tailSet.has(sec.key)) tail.push(sec);
    else head.push(sec);
  }
  if (tail.length === 0) return null;
  if (head.length === 0 && parsed.prefix.trim().length === 0) return null;
  const headText = head.length > 0
    ? parsed.prefix + head.map((s) => s.raw).join(parsed.sep)
    : (parsed.prefix.endsWith(parsed.sep)
      ? parsed.prefix.slice(0, -parsed.sep.length)
      : parsed.prefix.trimEnd());
  return {
    head: headText,
    tail: tail.map((s) => s.raw).join(parsed.sep),
  };
}

// Keep native policy, status, protocol, existing owners and all contexts intact.
// A retirement is ignored by SystemAdmission unless the session committed a tail.
export function stabilizePlanPromptAssembly(assembly, { enabled = true, retire = false } = {}) {
  const sections = assembly?.sections;
  if (!Array.isArray(sections)) return assembly;
  const existing = sections.find(s => s?.name === SDK_TAIL_SECTION);
  if (existing && (existing.retire || existing.text !== "")) return assembly;
  const sdk = enabled && sections.find(s => s?.name === "tools:sdk" && !s.retire);
  const split = sdk && extractSdkTailSections(sdk.text);
  if (!split && !existing && !retire) return assembly;
  const next = sections.filter(s => s !== existing);
  if (split) {
    next[next.indexOf(sdk)] = { ...sdk, text: split.head };
    next.push({ name: SDK_TAIL_SECTION, order: TAIL_ORDER, text: split.tail, interpolate: false });
  } else if (retire) {
    next.push({ name: SDK_TAIL_SECTION, order: TAIL_ORDER, retire: true, interpolate: false,
      text: "The earlier instructions from tools:sdk:tail no longer apply." });
  }
  return { ...assembly, sections: next };
}

function bind(ctx, sp, config) {
  // Give Cordis an owner for automatic retirement when the plugin unloads.
  const unregister = resolveRawPrompt(sp)?.admission && sp.section?.({
    name: SDK_TAIL_SECTION, order: TAIL_ORDER, interpolate: false, text: "",
  });
  let off;
  try {
    off = ctx.on("system-prompt/assemble", async (_assembly, context, next) =>
      stabilizePlanPromptAssembly(await next(), {
        enabled: isPromptCacheEnabled(config), retire: !!context?.session,
      }));
  } catch (error) {
    unregister?.();
    throw error;
  }
  return () => {
    try { if (typeof off === "function") off(); }
    finally { if (typeof unregister === "function") unregister(); }
  };
}

// The bundle and standalone plan UI can share the same prompt. Keep one
// listener, transferring ownership if the first Cordis scope is disposed.
export function attachPromptCacheStabilizer(ctx, config) {
  if (typeof ctx?.on !== "function") return;
  let sp;
  try { sp = ctx.get?.("systemPrompt") ?? ctx.systemPrompt; } catch { return; }
  const key = resolvePromptKey(sp);
  if (!key) return;
  const holders = ATTACHED_PROMPTS.get(key) ?? new Map();
  const mount = () => bind(ctx, sp, config);
  holders.set(mount, holders.size ? null : mount());
  ATTACHED_PROMPTS.set(key, holders);
  return () => {
    const dispose = holders.get(mount);
    if (!holders.delete(mount) || !dispose) return;
    try { dispose(); } catch {}
    for (const next of holders.keys()) {
      try { holders.set(next, next()); return; }
      catch { holders.delete(next); }
    }
    ATTACHED_PROMPTS.delete(key);
  };
}

export const name = "dsh-flash-presets/prompt-cache";
export const inject = ["systemPrompt"];

export function apply(ctx, config) {
  const mount = () => attachPromptCacheStabilizer(ctx, config);
  if (typeof ctx.effect === "function") ctx.effect(mount, "flash-presets: SDK tail");
  else mount();
}

export default { name, inject, apply };
