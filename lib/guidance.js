// v3.5 / v3.5 balance 混合工具按需示例（Windows Flash）与 R2b 显式并列工具纠错（跨平台）。
// 开关：DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0 或 flash-presets.config.hybridGuidance.enabled=false。
import {
  directNote, shortNote, cuePostSkill, cuePreSkill, cueSkill, cueReverse,
  cueListWindows, cueAwaitWindow, cueShell, shellHints,
} from './hybrid-text.js?api=2';
import { coordinator, TOOL_NAME } from './fl-bash/coordinator.js?api=2';
import { PRESET_IDS } from './preset-catalog.js?api=2';

export const name = 'dsh-flash-presets/hybrid-guidance';
export const inject = ['agentPresets', 'systemPrompt', 'tools'];

const PRESET_SET = new Set(PRESET_IDS);
const CUA_MISUSE_RE = /\bcua(?:_run_code)? is not defined\b|\btools\.(?:cua_run_code|cua) is not a function\b/;
const SKILL_MISUSE_RE = /\btools\.skill is not a function\b|\bskill is not defined\b/;
const REVERSE_TOOLS_RE = /\btools is not defined\b|\btools\.(?!cua\b)[A-Za-z_$][\w$]* is not a function\b/;
const LIST_WINDOWS_RE = /\blistWindows is not (?:a function|defined)\b|\bcua\.getWindows is not a function\b/;
const WINDOW_METHOD_RE = /\bTypeError: ([$\w]+)\.(?:getScreenshot|getAccessibilityTree|invoke|click|show) is not a function\b/;
const SHELL_MISUSE_RE = /\btools\.(pwsh|powershell|bash|shell|exec) is not a function\b/;
const READY_SID_CAP = 512;

const FLASH_MODEL_RE = /^(?:deepseek\/)?deepseek(?:-v4(?:\.1)?)?-flash$/i;
const normalize = s => (typeof s === 'string' ? s.replaceAll('\r\n', '\n') : '');

// 只提示本次程序中直接拿 getWindow 的返回值当窗口用的同名变量。
function missedWindowAwait(header, code) {
  const receiver = WINDOW_METHOD_RE.exec(header)?.[1];
  if (!receiver || typeof code !== 'string') return false;
  const assignments = /(?:^|[;,{}\n])[ \t]*(?:(?:const|var|let)\s+)?([\w$]+)\s*=\s*[\w$]+\.getWindow\s*\(/g;
  for (const match of code.matchAll(assignments)) if (match[1] === receiver) return true;
  return false;
}

// 只匹配错误头部，剥离 PTC 附加的 Captured output 日志，防止普通代码输出里刚好含同名报错文本触发误提示
function errorHeaderOf(text) {
  const idx = text.indexOf('\nCaptured output:\n');
  return idx >= 0 ? text.slice(0, idx) : text;
}

function sdkBindings(a, step) {
  try {
    const tools = a?.ctx?.get?.('tools') ?? a?.ctx?.tools;
    const bindings = tools.selectBaseRoot(a).bindings(a, step);
    return Array.isArray(bindings) ? bindings : [];
  } catch { return []; }
}

function hasShellAlternative(a, step, header) {
  const missing = SHELL_MISUSE_RE.exec(header)?.[1];
  if (!missing) return false;
  const bindings = sdkBindings(a, step);
  return !bindings.some(t => t.name === missing) &&
    bindings.some(t => t.name === TOOL_NAME && coordinator().ours.has(t));
}

function sidOf(sess) {
  if (!sess || typeof sess !== 'object') return undefined;
  const id = sess.id ?? sess.sessionId;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

export function isHybridGuidanceEnabled(config, env = process.env) {
  const raw = typeof env?.DSH_FLASH_PRESETS_HYBRID_GUIDANCE === 'string'
    ? env.DSH_FLASH_PRESETS_HYBRID_GUIDANCE.trim().toLowerCase()
    : '';
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  if (config && typeof config === 'object' && config.enabled === false) return false;
  return true;
}

export function apply(ctx, config) {
  if (!isHybridGuidanceEnabled(config)) return;

  const readyByAgent = new WeakSet();
  const readyBySession = new WeakMap();
  const readyBySid = new Map();
  const markReady = (a, sess = a?.session) => {
    if (a) readyByAgent.add(a);
    if (sess && typeof sess === 'object') {
      const sid = sidOf(sess);
      if (sid !== undefined) {
        readyBySid.delete(sid);
        while (readyBySid.size >= READY_SID_CAP) readyBySid.delete(readyBySid.keys().next().value);
        readyBySid.set(sid, a ?? null);
      } else {
        readyBySession.set(sess, a ?? null);
      }
    }
  };
  const clearReady = (a, sess = a?.session, { onlyOwned = false } = {}) => {
    if (a) readyByAgent.delete(a);
    if (sess && typeof sess === 'object') {
      const sid = sidOf(sess);
      if (sid !== undefined) {
        if (!onlyOwned || (a && readyBySid.get(sid) === a)) readyBySid.delete(sid);
      } else {
        if (!onlyOwned || (a && readyBySession.get(sess) === a)) readyBySession.delete(sess);
      }
    }
  };
  const isReady = (a) => {
    if (!a) return false;
    const sess = a.session;
    if (sess && typeof sess === 'object') {
      const sid = sidOf(sess);
      if (sid !== undefined) return readyBySid.has(sid);
      return readyBySession.has(sess);
    }
    return readyByAgent.has(a);
  };

  function isPreset(a) {
    try {
      return !!a?.ctx && PRESET_SET.has(ctx.agentPresets.composedPreset(a.ctx));
    } catch { return false; }
  }
  function visibleSet(a, step) {
    try {
      const tools = a?.ctx?.get?.('tools') ?? a?.ctx?.tools;
      const list = step?.declarations ?? tools?.getAll?.(a) ?? [];
      return new Set(list.map(t => t.name));
    } catch { return new Set(); }
  }
  function hasCuaStack(names) {
    return names.has('skill') && names.has('cua_run_code') && names.has('run_code');
  }

  ctx.on('tools/result', (e, result) => {
    const a = e?.agent;
    if (!a || e.parent?.token) return;
    if (e.name !== 'skill' || e.arguments?.name !== 'computer-use') return;
    clearReady(a);
    if (!isPreset(a) || result?.isError !== false) return;
    const skill = result.value;
    const body = normalize(skill?.content);
    if (skill?.provider !== 'dsh-cua' || skill.name !== 'computer-use' || !body.trim()) return;
    if (result.content?.some(x => x.type === 'text' && normalize(x.text).includes(body))) markReady(a);
  });
  ctx.on('session/event', (session, event) => {
    if (!session || !event || typeof event !== 'object') return;
    if (event.type === 'compaction/summary') {
      clearReady(null, session);
      return;
    }
    if (event.type === 'user/message') {
      const src = event.data?.source ?? event.source;
      // DSH 0.3 的斜杠命令不一定携带 provider。显式指定其他来源时不能视为 dsh-cua。
      const child = session.delegationDepth > 0 || session.header?.delegationDepth > 0 ||
        session.origin === 'subagent' || session.header?.origin === 'subagent';
      if (!child && src?.kind === 'skill-invocation' && src?.name === 'computer-use' &&
          (src.provider === undefined || src.provider === 'dsh-cua')) {
        markReady(null, session);
      }
    }
  });
  ctx.on('agent/disposed', (payload) => { const agent = payload?.agent; if (agent) clearReady(agent, agent.session, { onlyOwned: true }); });

  // 按需示例正文面向 Windows 桌面操作；仅在 win32 且宿主支持 systemPrompt.context（DSH 0.3+）时挂载
  if (process.platform === 'win32' && typeof ctx.systemPrompt?.context === 'function') {
    const registerContext = () => {
      const dispose = ctx.systemPrompt.context({
        name: 'flash-presets:hybrid-cua',
        order: 950,
        interpolate: false,
        text: (input) => {
          const { agent: a, modelSelection, toolStep } = input && typeof input === 'object' ? input : {};
          if (!isHybridGuidanceEnabled(config)) return '';
          if (!isReady(a) || !isPreset(a) || !FLASH_MODEL_RE.test(modelSelection?.model)) return '';
          const names = visibleSet(a, toolStep);
          if (!hasCuaStack(names)) return '';
          // 复用同一个按需上下文，保持已验证的 OpenCode Go 路由原样，其他 Flash 路由只给短提示。
          if (modelSelection.provider !== 'opencodego' || modelSelection.model !== 'deepseek-v4.1-flash') return shortNote;
          const bindings = new Set(sdkBindings(a, toolStep).map(x => x.name));
          return bindings.has('read') && bindings.has('read_image')
            ? directNote
            : directNote.slice(0, directNote.lastIndexOf('\n'));
        },
      });
      return () => { try { if (typeof dispose === 'function') dispose(); } catch {} };
    };
    if (typeof ctx.effect === 'function') ctx.effect(registerContext, 'flash-presets: hybrid-cua context');
    else registerContext();
  }

  // PTC 子调用通过 additionalContexts 送到下一步，即使程序只取了 .stdout 或没 inspect 也可见。
  // 同一步并行调用合并同类提示，不保留命令或输出。旧宿主缺少可选依赖时原样返回。
  const sentByStep = new WeakMap();
  async function shellDecision(e, result, decision) {
    const command = e.arguments?.command;
    if (process.platform !== 'win32' || result?.isError !== false || e.signal?.aborted ||
        !coordinator().ours.has(e.definition) || typeof command !== 'string' ||
        (!result.value?.stderr && !command.includes('2>&1'))) return decision;
    try {
      const { diagnoseCommand } = await import('./fl-bash.js?api=10');
      const kind = diagnoseCommand(command, result.value);
      if (!kind) return decision;
      const { createUserMessage } = await import('@deepseek-ai/dsh-llm');
      if (e.signal?.aborted || sentByStep.get(e.toolStep)?.has(kind)) return decision;
      const context = createUserMessage({
        content: [{ type: 'text', text: shellHints[kind] }],
        source: { kind: 'flash-presets:fl-bash' },
      });
      if (e.toolStep) {
        const sent = sentByStep.get(e.toolStep) ?? new Set();
        sent.add(kind);
        sentByStep.set(e.toolStep, sent);
      }
      return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), context] };
    } catch { return decision; }
  }

  // R2b：双向 + 读技能前后并列工具纠错（跨平台，Windows / macOS CUA 均适用）。
  // 严格保留原始错误、审批结果和下游拦截决策，绝不自动重试任何桌面或会话动作。
  ctx.on('tools/post-execute', async (e, result, next) => {
    const decision = await next();
    if (!isHybridGuidanceEnabled(config)) return decision;
    const a = e?.agent;
    if (!a || decision?.kind !== 'accept' || 'content' in decision || 'value' in decision) return decision;
    if (e.name === TOOL_NAME) return isPreset(a) ? shellDecision(e, result, decision) : decision;
    if (e.parent?.token || !result?.isError) return decision;
    if (!isPreset(a)) return decision;
    const texts = (result.content ?? []).filter(x => x.type === 'text' && typeof x.text === 'string').map(x => x.text);
    if (!texts.length) return decision;
    const combined = errorHeaderOf(normalize(texts.join('\n')));
    const names = visibleSet(a, e.toolStep);

    let hint = null;
    if (e.name === 'run_code') {
      if (SKILL_MISUSE_RE.test(combined) && names.has('skill') && names.has('run_code')) {
        hint = cueSkill;
      } else if (CUA_MISUSE_RE.test(combined) && hasCuaStack(names)) {
        hint = isReady(a) ? cuePostSkill : cuePreSkill;
      } else if (names.has('run_code') && hasShellAlternative(a, e.toolStep, combined)) {
        hint = cueShell;
      }
    } else if (e.name === 'cua_run_code' && hasCuaStack(names)) {
      if (REVERSE_TOOLS_RE.test(combined)) {
        hint = cueReverse;
      } else if (LIST_WINDOWS_RE.test(combined)) {
        hint = cueListWindows;
      } else if (missedWindowAwait(combined, e.arguments?.code)) {
        hint = cueAwaitWindow;
      }
    }
    if (!hint) return decision;
    return { ...decision, content: [...result.content, { type: 'text', text: hint }] };
  });
}

export default { name, inject, apply };
