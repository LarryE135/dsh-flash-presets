// v3.5 / v3.5 balance 混合工具按需示例（OpenCode Go Windows Flash）与 R2b 显式并列工具纠错（跨平台）。
// 开关：DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0 或 flash-presets.config.hybridGuidance.enabled=false。
import { directNote, cuePostSkill, cuePreSkill, cueSkill, cueReverse, cueListWindows } from './hybrid-text.js';
import { PRESET_IDS } from './preset-catalog.js?api=2';

export const name = 'dsh-flash-presets/hybrid-guidance';
export const inject = ['agentPresets', 'systemPrompt', 'tools'];

const PRESET_SET = new Set(PRESET_IDS);
const CUA_MISUSE_RE = /\bcua(?:_run_code)? is not defined\b|\btools\.(?:cua_run_code|cua) is not a function\b/;
const SKILL_MISUSE_RE = /\btools\.skill is not a function\b|\bskill is not defined\b/;
const REVERSE_TOOLS_RE = /\btools is not defined\b|\btools\.(?!cua\b)[A-Za-z_$][\w$]* is not a function\b/;
const LIST_WINDOWS_RE = /\blistWindows is not (?:a function|defined)\b/;
const READY_SID_CAP = 512;

const matchesNoteRoute = m => m?.provider === 'opencodego' && m.model === 'deepseek-v4.1-flash';
const normalize = s => (typeof s === 'string' ? s.replaceAll('\r\n', '\n') : '');

// 只匹配错误头部，剥离 PTC 附加的 Captured output 日志，防止普通代码输出里刚好含同名报错文本触发误提示
function errorHeaderOf(text) {
  const idx = text.indexOf('\nCaptured output:\n');
  return idx >= 0 ? text.slice(0, idx) : text;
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
  const readyBySession = new WeakSet();
  const readyBySid = new Map();
  const markReady = (a, sess = a?.session) => {
    if (a) readyByAgent.add(a);
    if (sess && typeof sess === 'object') {
      const sid = sidOf(sess);
      if (sid !== undefined) {
        readyBySid.delete(sid);
        while (readyBySid.size >= READY_SID_CAP) readyBySid.delete(readyBySid.keys().next().value);
        readyBySid.set(sid, true);
      } else {
        readyBySession.add(sess);
      }
    }
  };
  const clearReady = (a, sess = a?.session) => {
    if (a) readyByAgent.delete(a);
    if (sess && typeof sess === 'object') {
      readyBySession.delete(sess);
      const sid = sidOf(sess);
      if (sid !== undefined) readyBySid.delete(sid);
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
      const list = step?.declarations ?? a?.ctx?.tools?.getAll?.(a) ?? [];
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
  ctx.on('agent/disposed', ({ agent }) => { if (agent) clearReady(agent); });

  // 按需示例正文面向 Windows 桌面操作；仅在 win32 挂载
  if (process.platform === 'win32') {
    ctx.systemPrompt.context({
      name: 'flash-presets:hybrid-cua',
      order: 950,
      interpolate: false,
      text: ({ agent: a, modelSelection, toolStep }) => {
        if (!isHybridGuidanceEnabled(config)) return '';
        if (!isReady(a) || !isPreset(a) || !matchesNoteRoute(modelSelection)) return '';
        const names = visibleSet(a, toolStep);
        if (!hasCuaStack(names)) return '';
        let bindings;
        try {
          const root = a?.ctx?.tools?.selectBaseRoot?.(a);
          bindings = new Set((root?.bindings?.(a, toolStep) ?? []).map(x => x.name));
        } catch {
          bindings = new Set();
        }
        return bindings.has('read') && bindings.has('read_image')
          ? directNote
          : directNote.slice(0, directNote.lastIndexOf('\n'));
      },
    });
  }

  // R2b：零成功路径开销的双向 + 读技能前后并列工具纠错（跨平台，Windows / macOS CUA 均适用）。
  // 严格保留原始错误、审批结果和下游拦截决策，绝不自动重试任何桌面或会话动作。
  ctx.on('tools/post-execute', async (e, result, next) => {
    const decision = await next();
    if (!isHybridGuidanceEnabled(config)) return decision;
    const a = e?.agent;
    if (!a || e.parent?.token || !result?.isError) return decision;
    if (decision?.kind !== 'accept' || 'content' in decision || 'value' in decision) return decision;
    if (!isPreset(a)) return decision;
    const texts = (result.content ?? []).filter(x => x.type === 'text' && typeof x.text === 'string').map(x => x.text);
    if (!texts.length) return decision;
    const combined = errorHeaderOf(texts.join('\n'));
    const names = visibleSet(a, e.toolStep);

    let hint = null;
    if (e.name === 'run_code') {
      if (SKILL_MISUSE_RE.test(combined) && names.has('skill') && names.has('run_code')) {
        hint = cueSkill;
      } else if (CUA_MISUSE_RE.test(combined) && hasCuaStack(names)) {
        hint = isReady(a) ? cuePostSkill : cuePreSkill;
      }
    } else if (e.name === 'cua_run_code' && hasCuaStack(names)) {
      if (REVERSE_TOOLS_RE.test(combined)) {
        hint = cueReverse;
      } else if (LIST_WINDOWS_RE.test(combined)) {
        hint = cueListWindows;
      }
    }
    if (!hint) return decision;
    return { ...decision, content: [...result.content, { type: 'text', text: hint }] };
  });
}

export default { name, inject, apply };
