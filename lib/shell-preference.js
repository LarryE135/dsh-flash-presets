// 用 Agent 自己的工具作用域限制继承的 PowerShell，不改预设共享的注册表。
import { coordinator, TOOL_NAME } from './fl-bash/coordinator.js?api=4';
import { PRESET_IDS } from './preset-catalog.js?api=2';

const POWERSHELL = ['pwsh', 'pwsh7', 'powershell', 'powershell7'];

export function isEnabled(config, env = process.env, platform = process.platform, arch = process.arch) {
  if (platform !== 'win32' || arch !== 'x64') return false;
  const flag = env.DSH_FLASH_PRESETS_PREFER_FL_BASH;
  if (flag === '0' || flag === '1') return flag === '1';
  return config?.enabled === true;
}

function findBashInRoot(root, scope) {
  try {
    if (typeof root?.bindings === 'function') {
      return root.bindings(scope).find(t => t.name === TOOL_NAME);
    }
    if (typeof root?.get === 'function') {
      return root.get(TOOL_NAME, scope);
    }
  } catch {}
  return undefined;
}

function registeredBash(tools, agent) {
  // 0.3 PTC 顶层只声明 run_code。这里不传 toolStep，避免提前固定本步 SDK。
  // 仅有预设根、无全局根时，若单会话 restrict 禁用了 fl_bash，直接调用 selectBaseRoot(undefined)
  // 会抛 ToolRegistryUnavailableError；需在已选中的预设根上做无作用域查询以区分“单会话禁用”与“插件卸载”。
  if (typeof tools.selectBaseRoot === 'function') {
    let root;
    try { root = tools.selectBaseRoot(agent); } catch { root = undefined; }
    if (root) {
      const hit = findBashInRoot(root, agent) ?? (agent !== undefined ? findBashInRoot(root, undefined) : undefined);
      if (hit !== undefined) return hit;
    }
    if (agent !== undefined) {
      let globalRoot;
      try { globalRoot = tools.selectBaseRoot(undefined); } catch { globalRoot = undefined; }
      if (globalRoot && globalRoot !== root) {
        const hit = findBashInRoot(globalRoot, undefined);
        if (hit !== undefined) return hit;
      }
    }
    return undefined;
  }
  try {
    return tools.get(TOOL_NAME, agent) ?? (agent !== undefined ? tools.get(TOOL_NAME) : undefined);
  } catch {
    return undefined;
  }
}

export const name = 'dsh-flash-presets/shell-preference';
export const inject = ['systemPrompt', 'agentPresets', 'tools', 'agents'];

export function apply(ctx, { enabled, report } = {}) {
  const suffix = ctx.systemPrompt.getSectionOrder?.('DEPLOYMENT_PERSONA_SUFFIX');
  // 撤回 rc.2 写进旧会话的双 Shell 指令。新会话不再注入偏好文本。
  if (Number.isFinite(suffix)) {
    const registerSection = () => {
      const dispose = ctx.systemPrompt.section({
        name: 'flash-presets:prefer-fl-bash', order: suffix + 1, interpolate: false, text: '',
      });
      return () => {
        try { if (typeof dispose === 'function') dispose(); } catch {}
      };
    };
    if (typeof ctx.effect === 'function') ctx.effect(registerSection, 'flash-presets: prefer-fl-bash section');
    else registerSection();
  }
  if (!enabled) return;

  const active = new Map();
  let disposed = false;
  let pending = false;
  // 设置页没有当前对话的工具作用域。分别报告注册状态和实际受限的会话数。
  if (typeof report === 'function') report(() => {
    if (disposed) return { registered: false, isolatedAgents: 0 };
    const ours = agent => coordinator().ours.has(registeredBash(ctx.tools, agent));
    const isolatedAgents = [...active.keys()].filter(ours).length;
    return { registered: isolatedAgents > 0 || ours(undefined), isolatedAgents };
  });
  function release(agent) {
    if (!agent) return;
    const masks = active.get(agent);
    active.delete(agent);
    if (masks) {
      for (const undo of new Set(masks.values())) {
        try { undo(); } catch {}
      }
    }
  }

  function sync(agent) {
    if (disposed || !agent?.ctx) return;
    try {
      if (!PRESET_IDS.includes(ctx.agentPresets.composedPreset(agent.ctx))) return release(agent);
      // 只有本组件或独立 fl-bash 注册成功才隔离。会话单独禁用 Bash 时仍尊重限制，
      // 不把权限收紧误判成插件卸载，也不会因命令失败或审批被拒而开放另一条路径。
      const bash = registeredBash(ctx.tools, agent);
      if (!coordinator().ours.has(bash)) return release(agent);
      const masks = active.get(agent) ?? new Map();
      // 0.2 拒绝未知的 deny 项，工具后注册时由 tools/change 补上。0.3 可预先限制。
      const modern = typeof ctx.tools.selectBaseRoot === 'function';
      const deny = POWERSHELL.filter(n => !masks.has(n) && (modern || ctx.tools.get(n, agent)));
      if (!deny.length) {
        active.set(agent, masks);
        return;
      }
      const scopedTools = (typeof agent.ctx.get === 'function' ? agent.ctx.get('tools') : undefined) ?? agent.ctx.tools;
      const undo = scopedTools.restrict({ deny });
      for (const n of deny) masks.set(n, undo);
      active.set(agent, masks);
    } catch (error) {
      ctx.logger?.warn?.('Flash Shell isolation: ' + error.message);
    }
  }

  // 限制本身会触发 tools/change。合并同一轮变更，等注册方标明工具归属再刷新。
  function refresh() {
    if (!disposed) for (const agent of ctx.agents.list()) sync(agent);
  }
  ctx.on('tools/change', () => {
    if (pending || disposed) return;
    pending = true;
    queueMicrotask(() => { pending = false; refresh(); });
  });
  // DSH registers the pwsh instructions independently of the tool bindings.
  // An empty contribution also withdraws a previous admission after a hot reload.
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const out = await next();
    if (disposed || !active.has(context?.agent) || !Array.isArray(out?.sections)) return out;
    const sections = out.sections.map(s => s?.name === 'tool:pwsh' && !s.retire && s.text
      ? { ...s, text: '' } : s);
    return { ...out, sections };
  });
  ctx.on('agent/created', (payload) => { const agent = payload?.agent; if (agent) sync(agent); });
  ctx.on('agent/disposed', (payload) => { const agent = payload?.agent; if (agent) release(agent); });
  // 附加的同作用域注册不受继承过滤影响。旧引用和此类调用也不得执行。
  const disposeGuard = ctx.tools.guard?.((context) => {
    if (active.has(context?.agent) && POWERSHELL.includes(context?.name)) return 'PowerShell tools are disabled for this Flash session.';
  });
  ctx.effect(() => () => {
    disposed = true;
    try { if (typeof disposeGuard === 'function') disposeGuard(); } catch (error) {}
    for (const agent of active.keys()) release(agent);
  }, 'flash-presets: shell isolation');
  refresh();
}
