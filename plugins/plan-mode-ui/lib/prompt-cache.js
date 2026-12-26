// 前缀缓存稳定器：将 plan:policy 迁出 system 至追加式 contexts、plan-mode:protocol 置尾、
// tools:sdk 中的 exit_plan_mode 排至末尾，保持进出计划模式时 system 零变动；DSH_FLASH_PRESETS_PROMPT_CACHE=0 可关闭。

const TAG = "[prompt-cache]";
const DEFAULT_TAIL_TOOLS = Object.freeze(["exit_plan_mode"]);
const PLAN_TAIL_SECTIONS = Object.freeze(["plan:policy", "plan-mode:protocol"]);
const PLAN_POLICY_CONTEXT_ORDER = 900;
const CORDIS_ORIGINAL = Symbol.for("cordis.original");
const ATTACHED_KEY = Symbol.for("dsh-flash-presets.prompt-cache.attached.v2");
const ATTACHED_PROMPTS = globalThis[ATTACHED_KEY] instanceof WeakMap
  ? globalThis[ATTACHED_KEY]
  : (globalThis[ATTACHED_KEY] = new WeakMap());
const SESSION_POLICY_ID_CAP = 500;

// 解包 Cordis Proxy 取底层 SystemPrompt 标识用于幂等去重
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

// DSH 0.4.0-rc.1+ PTC tools:sdk 按独立分段 `Available `run_code` tool `<name>`:` 输出；
// 将目标工具段移至所有工具段末尾；仅在围栏闭合并能逐字节还原原文时生效，否则 fail-closed 返回原文。
function reorderToolSections(text, tailSet) {
  if (typeof text !== "string" || text.length === 0) return text;
  if (!text.includes("Available `run_code` tool `")) return text;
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
  if (inFence || starts.length < 2) return text;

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
      if (end < from + 2 || lines[end - 1] !== "") return text;
      end -= 1;
    }
    // 每段末行必须是闭合围栏 ```（最后一段后若存在非工具尾部文本，fail-closed 返回原文避免越界移动）
    const bodyLines = lines.slice(from, end);
    if (bodyLines[bodyLines.length - 1] !== "```") return text;
    sections.push({ key: starts[s].key, raw: bodyLines.join(eol) });
  }

  // Fail-closed 自检：按原顺序回拼必须与原文逐字节一致
  if (prefix + sections.map((s) => s.raw).join(sep) !== text) return text;

  const head = [];
  const tail = [];
  for (const sec of sections) {
    if (tailSet.has(sec.key)) tail.push(sec);
    else head.push(sec);
  }
  if (tail.length === 0 || head.length === 0) return text;
  const reordered = prefix + [...head, ...tail].map((s) => s.raw).join(sep);
  return reordered === text ? text : reordered;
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

// DSH 0.3 的 entered 在退出后仍为真，plan:policy 不再随开关清空。
// 以本次装配的 plan:status 为准（含即将提交的切换），未知或旧版状态保留原生规则。
function isInactivePlanStatus(sec) {
  return sec?.name === "plan:status" && typeof sec.text === "string"
    && /^\s*Plan mode is inactive\.(?:\s|$)/.test(sec.text);
}

// 稳定化 system-prompt/assemble：迁出 plan:policy 至 contexts（无 contexts 时置尾）、protocol 置尾、SDK 目标工具置尾
export function stabilizePlanPromptAssembly(assembly, opts = {}) {
  if (!assembly || typeof assembly !== "object" || !Array.isArray(assembly.sections)) return assembly;
  const tailToolNames = opts.tailTools ?? DEFAULT_TAIL_TOOLS;
  const relocate = opts.relocatePlanPolicy !== false && Array.isArray(assembly.contexts);
  const sections = assembly.sections;
  const inactive = sections.some(isInactivePlanStatus);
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
    if (sec.retire === true) {
      stable.push(sec);
      continue;
    }
    if (sec.name === "plan:policy") {
      if (inactive) continue;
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

  // DSH 0.3 在 waterfall 后按 order 重新排序 sections；把置尾节的 order 提升到 stable 最大 order 之后
  let maxStableOrder = -Infinity;
  for (let i = 0; i < stable.length; i += 1) {
    const s = stable[i];
    if (s && typeof s.order === "number" && Number.isFinite(s.order) && s.order > maxStableOrder) {
      maxStableOrder = s.order;
    }
  }
  const bumpTailOrder = (list) => list.map((sec) => {
    if (Number.isFinite(maxStableOrder) && typeof sec.order === "number" && Number.isFinite(sec.order) && sec.order <= maxStableOrder) {
      maxStableOrder += 1;
      changed = true;
      return { ...sec, order: maxStableOrder };
    }
    if (typeof sec.order === "number" && Number.isFinite(sec.order) && sec.order > maxStableOrder) {
      maxStableOrder = sec.order;
    }
    return sec;
  });

  let nextSections;
  let nextContexts = assembly.contexts;
  if (relocate && (planPolicy.length > 0 || (inactive && assembly.contexts.some(c => c?.name === "plan:policy")))) {
    nextSections = [...stable, ...bumpTailOrder(planProtocol)];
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
          order: PLAN_POLICY_CONTEXT_ORDER,
          required: true,
          text: mergedText,
          ...(allLiteral ? { interpolate: false } : {}),
        },
      ];
    } else {
      nextContexts = baseContexts;
    }
  } else {
    nextSections = [...stable, ...bumpTailOrder([...planPolicy, ...planProtocol])];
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

function sessionIdOf(sess) {
  if (!sess || typeof sess !== "object") return undefined;
  const id = sess.id !== undefined ? sess.id : sess.sessionId;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

export function clearPromptCachePolicy(ctxOrSp, sess) {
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
  if (entry && typeof entry.clearPolicy === "function") entry.clearPolicy(sess);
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
  const setPolicy = (sess, text) => {
    const sid = sessionIdOf(sess);
    if (sid === undefined) {
      policyBySession.set(sess, text);
    } else {
      policyById.delete(sid);
      while (policyById.size >= SESSION_POLICY_ID_CAP) policyById.delete(policyById.keys().next().value);
      policyById.set(sid, text);
    }
  };
  const clearPolicy = (sess) => {
    if (sess && typeof sess === "object") policyBySession.delete(sess);
    const sid = sessionIdOf(sess);
    if (sid !== undefined) policyById.delete(sid);
  };
  const readPolicy = (sess) => {
    if (!sess || typeof sess !== "object") return "";
    const sid = sessionIdOf(sess);
    return (sid === undefined ? policyBySession.get(sess) : policyById.get(sid)) ?? "";
  };

  let owner = null;
  let offContext;
  let off;
  let offSessionEvent;
  let offAgentDisposed;

  const teardownListeners = () => {
    if (typeof offContext === "function") { try { offContext(); } catch (error) {} }
    if (typeof off === "function") { try { off(); } catch (error) {} }
    if (typeof offSessionEvent === "function") { try { offSessionEvent(); } catch (error) {} }
    if (typeof offAgentDisposed === "function") { try { offAgentDisposed(); } catch (error) {} }
    offContext = off = offSessionEvent = offAgentDisposed = undefined;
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
    if (targetSp && typeof targetSp.context === "function") {
      try {
        offContext = targetSp.context({
          name: "plan:policy",
          order: PLAN_POLICY_CONTEXT_ORDER,
          required: true,
          interpolate: false,
          text: (context) => {
            if (!isPromptCacheEnabled(h.config)) return "";
            return readPolicy(context?.agent?.session);
          },
        });
      } catch (error) {
        offContext = undefined;
      }
    }
    const ownContext = typeof offContext === "function";
    try {
      off = h.ctx.on("system-prompt/assemble", async (assembly, context, next) => {
        const out = await next();
        if (!isPromptCacheEnabled(h.config)) return out;
        try {
          const policyText = extractPlanPolicyText(out);
          const sess = context?.agent?.session;
          let nextOut = out;
          if (sess && typeof sess === "object") {
            if (policyText !== null && policyText.length > 0) {
              setPolicy(sess, policyText);
            } else if (readPolicy(sess).length > 0) {
              clearPolicy(sess);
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
            if (sess) clearPolicy(sess);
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
  const entry = { holders, dispose: realDispose, clearPolicy, releaseHolder };
  if (spKey) ATTACHED_PROMPTS.set(spKey, entry);
  return () => releaseHolder(holder);
}

export const name = "dsh-flash-presets/prompt-cache";
export const inject = ["systemPrompt"];

export function apply(ctx, config) {
  if (!isPromptCacheEnabled(config)) {
    try { console.info(TAG + " 已关闭（DSH_FLASH_PRESETS_PROMPT_CACHE=0 或 promptCache.enabled=false）"); } catch (error) {}
    return;
  }
  const mount = () => attachPromptCacheStabilizer(ctx, config, { registerLifecycleListeners: true });
  if (typeof ctx.effect === "function") ctx.effect(mount, "flash-presets: prompt-cache stabilizer");
  else mount();
}

export { DEFAULT_TAIL_TOOLS, PLAN_TAIL_SECTIONS };
export default { name, inject, apply };
