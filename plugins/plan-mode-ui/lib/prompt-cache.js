// 前缀缓存稳定器：将 plan:policy 与 plan:status 迁出 system 至追加式 contexts、plan-mode:protocol 置尾、
// tools:sdk 中的 exit_plan_mode 剥离至独立尾部节（0.4 分段格式）或排至接口末尾（0.2/0.3），
// 保持进出计划模式时 system 稳定；DSH_FLASH_PRESETS_PROMPT_CACHE=0 可关闭。

const TAG = "[prompt-cache]";
const DEFAULT_TAIL_TOOLS = Object.freeze(["exit_plan_mode"]);
const PLAN_TAIL_SECTIONS = Object.freeze(["plan:policy", "plan:status", "plan-mode:protocol"]);
const SDK_TAIL_SECTION = "tools:sdk:tail";
const RETIREABLE_SECTIONS = Object.freeze(["plan:policy", "plan:status", SDK_TAIL_SECTION]);
const PLAN_POLICY_CONTEXT_ORDER = 900;
const PLAN_STATUS_CONTEXT_ORDER = 901;
const CORDIS_ORIGINAL = Symbol.for("cordis.original");
const ATTACHED_KEY = Symbol.for("dsh-flash-presets.prompt-cache.attached.v2");
const ATTACHED_PROMPTS = globalThis[ATTACHED_KEY] instanceof WeakMap
  ? globalThis[ATTACHED_KEY]
  : (globalThis[ATTACHED_KEY] = new WeakMap());
const SESSION_POLICY_ID_CAP = 500;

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

const KEY_LINE_RE = /^  ([A-Za-z_$][A-Za-z0-9_$]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\??:\s/;

function parseMemberKey(token) {
  if (!token) return null;
  if (token.startsWith("\"")) {
    try { return JSON.parse(token); } catch (error) { return null; }
  }
  if (token.startsWith("'")) {
    try {
      const inner = token.slice(1, -1).replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/"/g, '\\"');
      return JSON.parse('"' + inner + '"');
    } catch (error) { return null; }
  }
  return token;
}

// 将指定 TS interface 块中的目标工具成员移至末尾；回拼不能逐字节还原原正文则 fail-closed 返回原文
function reorderInterfaceBlock(text, header, tailSet) {
  if (typeof text !== "string" || text.length === 0) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let startIdx = -1;
  if (text.startsWith(header + eol)) {
    startIdx = 0;
  } else {
    const found = text.indexOf(eol + header + eol);
    if (found < 0) return text;
    startIdx = found + eol.length;
  }
  const bodyStart = startIdx + header.length + eol.length;
  const closeIdx = text.indexOf(eol + "}", bodyStart);
  if (closeIdx < 0) return text;
  const body = text.slice(bodyStart, closeIdx);
  if (body.length === 0) return text;

  const lines = body.split(eol);
  const members = [];
  let curLines = [];
  let curKey = null;
  let inDoc = false;

  const flush = () => {
    if (curLines.length === 0) return true;
    if (curKey === null) return false;
    members.push({ key: curKey, raw: curLines.join(eol) });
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
    if (/^  \/\*/.test(line)) {
      if (curKey !== null) {
        if (!flush()) return text;
      }
      curLines.push(line);
      if (!/\*\/\s*$/.test(line)) inDoc = true;
      continue;
    }
    if (/^  \/\//.test(line)) {
      if (curKey !== null) {
        if (!flush()) return text;
      }
      curLines.push(line);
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
  if (members.map((m) => m.raw).join(eol) !== body) return text;

  const head = [];
  const tail = [];
  for (const m of members) {
    if (tailSet.has(m.key)) tail.push(m);
    else head.push(m);
  }
  if (tail.length === 0 || head.length === 0) return text;
  const reordered = [...head, ...tail].map((m) => m.raw).join(eol);
  if (reordered === body) return text;
  return text.slice(0, bodyStart) + reordered + text.slice(closeIdx);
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

// DSH 0.4.0-rc.1+ PTC tools:sdk 按独立分段 `Available `run_code` tool `<name>`:` 输出；
// 将目标工具段移至所有工具段末尾；仅在围栏闭合并能逐字节还原原文时生效，否则 fail-closed 返回原文。
function reorderToolSections(text, tailSet) {
  const parsed = parseToolSections(text);
  if (!parsed || parsed.sections.length < 2) return text;
  const head = [];
  const tail = [];
  for (const sec of parsed.sections) {
    if (tailSet.has(sec.key)) tail.push(sec);
    else head.push(sec);
  }
  if (tail.length === 0 || head.length === 0) return text;
  const reordered = parsed.prefix + [...head, ...tail].map((s) => s.raw).join(parsed.sep);
  return reordered === text ? text : reordered;
}

// 将 DSH 0.4.0-rc.1+ 分段式 tools:sdk 中的目标工具段剥离为独立尾部正文；
// 当存在至少一个目标工具段且（存在其他稳定工具段或非空导语/preamble 前缀）并通过逐字节自检时返回 { head, tail }，否则 fail-closed 返回 null。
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
  out = reorderToolSections(out, tailSet);
  return out;
}

// DSH 0.3/0.4 的 entered 在退出后仍为真，plan:policy 不再随开关清空。
// 以本次装配的 plan:status 为准（含即将提交的切换），未知或旧版状态保留原生规则。
function isInactivePlanStatus(sec) {
  return sec?.name === "plan:status" && sec.retire !== true && typeof sec.text === "string"
    && /^\s*Plan mode is inactive\.(?:\s|$)/.test(sec.text);
}

// 稳定化 system-prompt/assemble：迁出 plan:policy 与 plan:status 至 contexts（无 contexts 时置尾）、
// protocol 置尾、0.4 分段式 SDK 目标工具剥离至独立尾部节 tools:sdk:tail（0.2/0.3 接口式仍在段内置尾）
export function stabilizePlanPromptAssembly(assembly, opts = {}) {
  if (!assembly || typeof assembly !== "object" || !Array.isArray(assembly.sections)) return assembly;
  const tailToolNames = opts.tailTools ?? DEFAULT_TAIL_TOOLS;
  const relocate = opts.relocatePlanPolicy !== false && Array.isArray(assembly.contexts);
  const splitSdkTail = opts.splitSdkTail !== false;
  const sections = assembly.sections;
  const inactive = sections.some(isInactivePlanStatus);
  const hasExistingSdkTail = sections.some((s) => s && typeof s === "object" && s.name === SDK_TAIL_SECTION);
  let changed = false;

  const stable = [];
  const planPolicy = [];
  const planStatus = [];
  const planProtocol = [];
  const sdkTail = [];
  for (let i = 0; i < sections.length; i += 1) {
    const sec = sections[i];
    if (!sec || typeof sec !== "object") {
      stable.push(sec);
      continue;
    }
    if (sec.retire === true) {
      stable.push(sec);
      continue;
    }
    if (sec.name === "plan:policy") {
      if (inactive) continue;
      planPolicy.push(sec);
      continue;
    }
    if (sec.name === "plan:status") {
      planStatus.push(sec);
      continue;
    }
    if (sec.name === "plan-mode:protocol") {
      planProtocol.push(sec);
      continue;
    }
    if (sec.name === SDK_TAIL_SECTION) {
      sdkTail.push(sec);
      continue;
    }
    if (sec.name === "tools:sdk" && typeof sec.text === "string") {
      if (splitSdkTail && !hasExistingSdkTail) {
        const split = extractSdkTailSections(sec.text, tailToolNames);
        if (split !== null) {
          changed = true;
          stable.push({ ...sec, text: split.head });
          const tailSec = {
            name: SDK_TAIL_SECTION,
            ...(typeof sec.order === "number" && Number.isFinite(sec.order) ? { order: sec.order } : {}),
            text: split.tail,
            interpolate: false,
          };
          sdkTail.push(tailSec);
          continue;
        }
      }
      const nextText = moveSdkToolsToTail(sec.text, tailToolNames);
      if (nextText !== sec.text) {
        changed = true;
        stable.push({ ...sec, text: nextText });
        continue;
      }
    }
    stable.push(sec);
  }

  // DSH 0.3/0.4 在 waterfall 后按 order 重新排序 sections；把置尾节的 order 提升到 stable 最大 order 之后
  let maxStableOrder = -Infinity;
  for (let i = 0; i < stable.length; i += 1) {
    const s = stable[i];
    if (s && s.retire !== true && typeof s.order === "number" && Number.isFinite(s.order) && s.order > maxStableOrder) {
      maxStableOrder = s.order;
    }
  }
  const bumpTailOrder = (list) => list.map((sec) => {
    if (Number.isFinite(maxStableOrder)) {
      if (!(typeof sec.order === "number" && Number.isFinite(sec.order)) || sec.order <= maxStableOrder) {
        maxStableOrder += 1;
        changed = true;
        return { ...sec, order: maxStableOrder };
      }
    }
    if (typeof sec.order === "number" && Number.isFinite(sec.order) && sec.order > maxStableOrder) {
      maxStableOrder = sec.order;
    }
    return sec;
  });

  let nextSections;
  let nextContexts = assembly.contexts;
  const shouldRelocatePolicy = relocate && (planPolicy.length > 0 || (inactive && assembly.contexts.some((c) => c?.name === "plan:policy")));
  const shouldRelocateStatus = relocate && (planStatus.length > 0 || assembly.contexts.some((c) => c?.name === "plan:status" && (!c.text || typeof c.text !== "string")));
  if (shouldRelocatePolicy || shouldRelocateStatus) {
    const tailSections = [
      ...(shouldRelocatePolicy ? [] : planPolicy),
      ...(shouldRelocateStatus ? [] : planStatus),
      ...planProtocol,
      ...sdkTail,
    ];
    nextSections = [...stable, ...bumpTailOrder(tailSections)];
    changed = true;
    const baseContexts = assembly.contexts.filter((c) => {
      if (!c || typeof c !== "object") return true;
      if (shouldRelocatePolicy && c.name === "plan:policy") return false;
      if (shouldRelocateStatus && c.name === "plan:status") return false;
      return true;
    });
    const appended = [];
    if (shouldRelocatePolicy) {
      const activePolicies = planPolicy.filter((sec) => typeof sec.text === "string" && sec.text.length > 0);
      if (activePolicies.length > 0) {
        const mergedText = activePolicies.map((sec) => sec.text).join("\n\n");
        const allLiteral = activePolicies.every((sec) => sec.interpolate === false);
        appended.push({
          name: "plan:policy",
          order: PLAN_POLICY_CONTEXT_ORDER,
          required: true,
          text: mergedText,
          ...(allLiteral ? { interpolate: false } : {}),
        });
      }
    }
    if (shouldRelocateStatus) {
      const activeStatuses = planStatus.filter((sec) => typeof sec.text === "string" && sec.text.length > 0);
      if (activeStatuses.length > 0) {
        const mergedText = activeStatuses.map((sec) => sec.text).join("\n\n");
        const allLiteral = activeStatuses.every((sec) => sec.interpolate === false);
        appended.push({
          name: "plan:status",
          order: PLAN_STATUS_CONTEXT_ORDER,
          required: true,
          text: mergedText,
          ...(allLiteral ? { interpolate: false } : {}),
        });
      }
    }
    nextContexts = appended.length > 0 ? [...baseContexts, ...appended] : baseContexts;
  } else {
    nextSections = [...stable, ...bumpTailOrder([...planPolicy, ...planStatus, ...planProtocol, ...sdkTail])];
  }

  // DSH 0.4+ 的 assembleSystemAdmission 规定：省略先前已提交的 section 会保持旧指令不变；
  // 对已存在于 committedSections 但本次已迁出/消失的托管节追加 retire: true，促使其从 systemSections projection 彻底清除。
  const committedRaw = opts.committedSections;
  if (committedRaw) {
    let committedByName = null;
    if (committedRaw instanceof Map) {
      committedByName = committedRaw;
    } else if (Array.isArray(committedRaw) && committedRaw.length > 0) {
      committedByName = new Map();
      for (let i = 0; i < committedRaw.length; i += 1) {
        const entry = committedRaw[i];
        if (entry && typeof entry === "object" && typeof entry.name === "string" && entry.name.length > 0) {
          committedByName.set(entry.name, entry);
        }
      }
    }
    if (committedByName && committedByName.size > 0) {
      const presentNames = new Set();
      for (let i = 0; i < nextSections.length; i += 1) {
        const s = nextSections[i];
        if (s && typeof s === "object" && typeof s.name === "string") presentNames.add(s.name);
      }
      for (let i = 0; i < RETIREABLE_SECTIONS.length; i += 1) {
        const secName = RETIREABLE_SECTIONS[i];
        if (presentNames.has(secName) || !committedByName.has(secName)) continue;
        const committedSec = committedByName.get(secName);
        const order = typeof committedSec?.order === "number" && Number.isFinite(committedSec.order)
          ? committedSec.order
          : (secName === "plan:policy" ? 500 : (secName === "plan:status" ? 501 : 10212));
        nextSections.push({
          name: secName,
          order,
          text: `The earlier instructions from ${secName} no longer apply.`,
          interpolate: false,
          retire: true,
        });
        presentNames.add(secName);
        changed = true;
      }
    }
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
    if (isInactivePlanStatus(sec)) return "";
    if (sec && typeof sec === "object" && sec.retire !== true && sec.name === "plan:policy") {
      found = true;
      if (typeof sec.text === "string" && sec.text.length > 0) parts.push(sec.text);
    }
  }
  return found ? parts.join("\n\n") : null;
}

function extractPlanStatusText(assembly) {
  if (!assembly || typeof assembly !== "object" || !Array.isArray(assembly.sections)) return null;
  let found = false;
  const parts = [];
  for (let i = 0; i < assembly.sections.length; i += 1) {
    const sec = assembly.sections[i];
    if (sec && typeof sec === "object" && sec.retire !== true && sec.name === "plan:status") {
      found = true;
      if (typeof sec.text === "string" && sec.text.length > 0) parts.push(sec.text);
    }
  }
  return found ? parts.join("\n\n") : null;
}

function sessionIdOf(sess) {
  if (!sess || typeof sess !== "object") return undefined;
  const id = sess.id !== undefined ? sess.id : sess.sessionId;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

function readCommittedSections(ctx, sp, sess) {
  if (!sess || typeof sess !== "object") return undefined;
  // 1. DSH 0.4+ SystemPrompt 内部持有的 ProjectionHandle（无废弃日志且可读取非 wire 宿主私有投影 systemSections）
  try {
    const rawSp = resolveRawPrompt(sp);
    const state = rawSp?.admission?.stateOf?.(sess);
    if (Array.isArray(state?.sections)) return state.sections;
  } catch (error) {}
  // 2. 直接经 Session.readonlyView().getState("systemSections") 读取（同样零副作用、不触发 stateOf 废弃告警）
  try {
    const view = typeof sess.readonlyView === "function" ? sess.readonlyView() : undefined;
    const entry = typeof view?.getState === "function" ? view.getState("systemSections") : undefined;
    if (entry && !entry.meta?.error && Array.isArray(entry.value?.sections)) return entry.value.sections;
  } catch (error) {}
  // 3. 回退经宿主 sessionProjections 服务读取（兼容 getProjections 与 stateOf 桩/扩展宿主）
  let projections;
  try { projections = typeof ctx?.get === "function" ? ctx.get("sessionProjections") : undefined; } catch (error) { projections = undefined; }
  if (projections === undefined) {
    try { projections = ctx?.sessionProjections; } catch (error) { projections = undefined; }
  }
  if (!projections || typeof projections !== "object") return undefined;
  try {
    if (typeof projections.getProjections === "function") {
      const snap = projections.getProjections(sess, ["systemSections"]);
      const sections = snap?.values?.systemSections?.sections ?? snap?.systemSections?.sections;
      if (Array.isArray(sections)) return sections;
    }
  } catch (error) {}
  try {
    if (typeof projections.stateOf === "function") {
      const state = projections.stateOf(sess, "systemSections");
      if (Array.isArray(state?.sections)) return state.sections;
    }
  } catch (error) {}
  return undefined;
}

export function clearPromptCachePolicy(ctxOrSp, sess, opts = {}) {
  if (!sess || typeof sess !== "object") return;
  let sp = ctxOrSp;
  if (ctxOrSp && typeof ctxOrSp === "object" && (typeof ctxOrSp.get === "function" || "systemPrompt" in ctxOrSp)) {
    try { sp = typeof ctxOrSp.get === "function" ? ctxOrSp.get("systemPrompt") : undefined; } catch (error) { sp = undefined; }
    if (sp === undefined) {
      try { sp = ctxOrSp.systemPrompt; } catch (error) { sp = undefined; }
    }
  }
  const spKey = resolvePromptKey(sp);
  if (!spKey) return;
  const entry = ATTACHED_PROMPTS.get(spKey);
  if (!entry) return;
  if (opts && opts.includeStatus === true && typeof entry.clearAll === "function") entry.clearAll(sess);
  else if (typeof entry.clearPolicy === "function") entry.clearPolicy(sess);
}

export function attachPromptCacheStabilizer(ctx, config, opts = {}) {
  if (!ctx || typeof ctx.on !== "function") return undefined;
  let sp;
  try { sp = typeof ctx.get === "function" ? ctx.get("systemPrompt") : undefined; } catch (error) { sp = undefined; }
  if (sp === undefined) {
    try { sp = ctx.systemPrompt; } catch (error) { sp = undefined; }
  }
  const spKey = resolvePromptKey(sp);
  const holder = { ctx, config, opts, released: false };
  if (spKey && ATTACHED_PROMPTS.has(spKey)) {
    const entry = ATTACHED_PROMPTS.get(spKey);
    entry.holders.push(holder);
    return () => entry.releaseHolder(holder);
  }
  // 同一 ID 的事件与装配可能拿到不同的 session 包装对象。只存一份，避免退出后从旧对象取回规则。
  const policyBySession = new WeakMap(); // 无 ID 的会话
  const policyById = new Map();
  const statusBySession = new WeakMap();
  const statusById = new Map();
  const setIn = (bySession, byId, sess, text) => {
    const sid = sessionIdOf(sess);
    if (sid === undefined) {
      bySession.set(sess, text);
    } else {
      byId.delete(sid);
      while (byId.size >= SESSION_POLICY_ID_CAP) byId.delete(byId.keys().next().value);
      byId.set(sid, text);
    }
  };
  const clearIn = (bySession, byId, sess) => {
    if (sess && typeof sess === "object") bySession.delete(sess);
    const sid = sessionIdOf(sess);
    if (sid !== undefined) byId.delete(sid);
  };
  const readIn = (bySession, byId, sess) => {
    if (!sess || typeof sess !== "object") return "";
    const sid = sessionIdOf(sess);
    return (sid === undefined ? bySession.get(sess) : byId.get(sid)) ?? "";
  };
  const setPolicy = (sess, text) => setIn(policyBySession, policyById, sess, text);
  const clearPolicyOnly = (sess) => clearIn(policyBySession, policyById, sess);
  const readPolicy = (sess) => readIn(policyBySession, policyById, sess);
  const setStatus = (sess, text) => setIn(statusBySession, statusById, sess, text);
  const clearStatusOnly = (sess) => clearIn(statusBySession, statusById, sess);
  const readStatus = (sess) => readIn(statusBySession, statusById, sess);
  // 退出计划模式（plan/mode active=false）当步处于 assemble() -> pre-step -> refreshContext() 之间，
  // 仅清除 policy 缓存，保留本步刚写入的 inactive status 缓存；仅在会话销毁（agent/disposed）时清空两项。
  const clearPolicy = (sess) => {
    clearPolicyOnly(sess);
  };
  const clearAll = (sess) => {
    clearPolicyOnly(sess);
    clearStatusOnly(sess);
  };

  let owner = null;
  let offContext;
  let offStatusContext;
  let offTail;
  let off;
  let offSessionEvent;
  let offAgentDisposed;

  const teardownListeners = () => {
    if (typeof offContext === "function") { try { offContext(); } catch (error) {} }
    if (typeof offStatusContext === "function") { try { offStatusContext(); } catch (error) {} }
    if (typeof off === "function") { try { off(); } catch (error) {} }
    if (typeof offSessionEvent === "function") { try { offSessionEvent(); } catch (error) {} }
    if (typeof offAgentDisposed === "function") { try { offAgentDisposed(); } catch (error) {} }
    if (typeof offTail === "function") { try { offTail(); } catch {} }
    offTail = offContext = offStatusContext = off = offSessionEvent = offAgentDisposed = undefined;
  };

  const bindHolder = (h) => {
    teardownListeners();
    owner = h;
    let hSp;
    try { hSp = typeof h.ctx.get === "function" ? h.ctx.get("systemPrompt") : undefined; } catch (error) { hSp = undefined; }
    if (hSp === undefined) {
      try { hSp = h.ctx.systemPrompt; } catch (error) { hSp = undefined; }
    }
    const targetSp = hSp ?? sp;
    // 在有 systemSections 投影的宿主上注册空定义，让宿主在最后一个持有者卸载时
    // 仍能找到本节的所有者。正文仍在 waterfall 里从这一轮的 SDK 中无损拆分。
    if (typeof targetSp?.section === "function" && resolveRawPrompt(targetSp)?.admission) {
      offTail = targetSp.section({ name: SDK_TAIL_SECTION, order: 10212, text: "", interpolate: false });
    }
    if (isPromptCacheEnabled(h.config) && targetSp && typeof targetSp.context === "function") {
      try {
        offContext = targetSp.context({
          name: "plan:policy",
          order: PLAN_POLICY_CONTEXT_ORDER,
          required: true,
          interpolate: false,
          text: (context) => {
            if (!isPromptCacheEnabled(h.config)) return "";
            return readPolicy(context?.session ?? context?.agent?.session);
          },
        });
      } catch (error) {
        offContext = undefined;
      }
      try {
        offStatusContext = targetSp.context({
          name: "plan:status",
          order: PLAN_STATUS_CONTEXT_ORDER,
          required: true,
          interpolate: false,
          text: (context) => {
            if (!isPromptCacheEnabled(h.config)) return "";
            return readStatus(context?.session ?? context?.agent?.session);
          },
        });
      } catch (error) {
        offStatusContext = undefined;
      }
    }
    const ownContext = typeof offContext === "function";
    const ownStatusContext = typeof offStatusContext === "function";
    try {
      off = h.ctx.on("system-prompt/assemble", async (assembly, context, next) => {
        let out = await next();
        try {
          if (offTail && Array.isArray(out?.sections)) {
            const sections = out.sections.filter(s => !(s?.name === SDK_TAIL_SECTION && s.text === "" && !s.retire));
            if (sections.length !== out.sections.length) out = { ...out, sections };
          }
          const sess = context?.session ?? context?.agent?.session;
          const committedSections = readCommittedSections(h.ctx, targetSp, sess);
          if (!isPromptCacheEnabled(h.config)) {
            // 重启后没有上一代的注册历史。只退休曾提交的尾节，当前原生 policy/status 原样保留。
            const tail = committedSections?.find(s => s?.name === SDK_TAIL_SECTION);
            if (!tail || !Array.isArray(out?.sections) || out.sections.some(s => s?.name === SDK_TAIL_SECTION)) return out;
            return { ...out, sections: [...out.sections, {
              name: SDK_TAIL_SECTION, order: tail.order ?? 10212, retire: true, interpolate: false,
              text: "The earlier instructions from tools:sdk:tail no longer apply.",
            }] };
          }
          const policyText = extractPlanPolicyText(out);
          const statusText = extractPlanStatusText(out);
          let nextOut = out;
          if (sess && typeof sess === "object") {
            if (policyText !== null && policyText.length > 0) {
              setPolicy(sess, policyText);
            } else if (readPolicy(sess).length > 0) {
              clearPolicyOnly(sess);
              // 若 plan:policy section 被热卸载（policyText === null），仅当由本实例注册了 plan:policy context 时才清掉旧缓存
              if (ownContext && policyText === null && nextOut && Array.isArray(nextOut.contexts) && nextOut.contexts.some((c) => c && c.name === "plan:policy")) {
                nextOut = { ...nextOut, contexts: nextOut.contexts.filter((c) => !c || c.name !== "plan:policy") };
              }
            }
            if (statusText !== null && statusText.length > 0) {
              setStatus(sess, statusText);
            } else if (readStatus(sess).length > 0) {
              clearStatusOnly(sess);
              if (ownStatusContext && statusText === null && nextOut && Array.isArray(nextOut.contexts) && nextOut.contexts.some((c) => c && c.name === "plan:status")) {
                nextOut = { ...nextOut, contexts: nextOut.contexts.filter((c) => !c || c.name !== "plan:status") };
              }
            }
          }
          return stabilizePlanPromptAssembly(nextOut, committedSections ? { committedSections } : undefined);
        } catch (error) {
          return out;
        }
      });
      // 仅在独立 Cordis 子插件（registerLifecycleListeners: true）里直接订阅 session/event 与 agent/disposed，
      // 避免复用同一 ctx 时覆盖极简测试桩里单槽位的 ctx.on("session/event")；plan-mode-ui 宿主改由自身事件处理器调用 clearPromptCachePolicy。
      if (h.opts && h.opts.registerLifecycleListeners === true) {
        try {
          offSessionEvent = h.ctx.on("session/event", (session, event) => {
            if (!event || event.type !== "plan/mode") return;
            const active = event.data && typeof event.data.active === "boolean" ? event.data.active : event.active;
            if (active === false) clearPolicy(session);
          });
        } catch (error) { offSessionEvent = undefined; }
        try {
          offAgentDisposed = h.ctx.on("agent/disposed", (payload) => {
            const sess = payload?.agent?.session;
            if (sess) clearAll(sess);
          });
        } catch (error) { offAgentDisposed = undefined; }
      }
    } catch (error) {
      teardownListeners();
      throw error;
    }
  };

  bindHolder(holder);

  const holders = [holder];
  let tornDown = false;
  const realDispose = () => {
    if (tornDown) return;
    tornDown = true;
    holders.length = 0;
    owner = null;
    if (spKey && ATTACHED_PROMPTS.get(spKey) === entry) ATTACHED_PROMPTS.delete(spKey);
    policyById.clear();
    statusById.clear();
    teardownListeners();
  };
  const releaseHolder = (h) => {
    if (h.released) return;
    h.released = true;
    const idx = holders.indexOf(h);
    if (idx >= 0) holders.splice(idx, 1);
    if (holders.length === 0) {
      realDispose();
      return;
    }
    // 首挂载 fiber 销毁时立即把监听所有权移交给下一个存活持有者，避免僵尸条目
    if (owner === h) {
      let rebound = false;
      while (holders.length > 0) {
        try {
          bindHolder(holders[0]);
          rebound = true;
          break;
        } catch (error) {
          holders.shift();
        }
      }
      if (!rebound) realDispose();
    }
  };
  const entry = { holders, dispose: realDispose, clearPolicy, clearAll, releaseHolder };
  if (spKey) ATTACHED_PROMPTS.set(spKey, entry);
  return () => releaseHolder(holder);
}

export const name = "dsh-flash-presets/prompt-cache";
export const inject = ["systemPrompt"];

export function apply(ctx, config) {
  if (!isPromptCacheEnabled(config)) {
    try { console.info(TAG + " 已关闭（DSH_FLASH_PRESETS_PROMPT_CACHE=0 或 promptCache.enabled=false）"); } catch (error) {}
  }
  const mount = () => attachPromptCacheStabilizer(ctx, config, { registerLifecycleListeners: true });
  if (typeof ctx.effect === "function") ctx.effect(mount, "flash-presets: prompt-cache stabilizer");
  else mount();
}

export { DEFAULT_TAIL_TOOLS, PLAN_TAIL_SECTIONS, SDK_TAIL_SECTION };
export default { name, inject, apply };
