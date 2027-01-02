// dsh-flash-presets 统一设置与扩展能力 HTTP 端点（/api/flash-presets/settings）及运行期压缩热同步。
// 鉴权与跨站防护沿用 host-auth.js（owner 身份校验 + 同源 + x-plan-mode-client: 1）。
import { admitHostRequest, readBody, readService, sameOrigin, sendJson } from './host-auth.js?api=3';
import { PRESET_CATALOG, PRESET_IDS } from './preset-catalog.js?api=2';
import { aliasCandidates, loadAliasMap } from './preset-alias.js?api=6';
import { compactionEnvLocks, resolveCompactionConfig } from './compaction-config.js?api=5';
import { unwrapCordis, withPressureBudget } from './compaction-budget.js?api=4';
import {
  RETAIN_TOKENS_MAX,
  RETAIN_TOKENS_MIN,
  SETTINGS_SCHEMA_VERSION,
  UI_RATIO_MAX,
  UI_RATIO_MIN,
  applyContextPatch,
  validateContextPatch,
} from './settings-store.js?api=6';

export const SETTINGS_API_PATH = '/api/flash-presets/settings';

const MANAGED_SET = new Set(PRESET_IDS);

function optionalService(ctx, name) {
  try { return readService(ctx, name); } catch { return undefined; }
}

function resolveManagedPresetId(registry, agent, aliases) {
  if (!agent) return null;
  let composed = null;
  if (typeof registry?.composedPreset === 'function' && agent.ctx) {
    try { composed = registry.composedPreset(agent.ctx) ?? null; } catch {}
  }
  // 服务属于当前挂载的预设。切换尚未写入日志时，旧会话头不能替另一个预设选取压缩策略。
  let candidate = composed;
  if (typeof candidate !== 'string' || !candidate) {
    candidate = agent.session?.header?.agentPreset;
    if (typeof registry?.presetForSession === 'function' && agent.session) {
      try { candidate = registry.presetForSession(agent.session); } catch {}
    }
  }
  if (MANAGED_SET.has(candidate)) return candidate;
  if (typeof candidate === 'string' && aliases) {
    // 与别名层一致，尊重用户以历史 ID 单独注册的预设。
    try { if (registry?.definitions?.has?.(candidate)) return null; } catch { return null; }
    const mapped = aliasCandidates(aliases, candidate).find((id) => MANAGED_SET.has(id));
    if (mapped) return mapped;
  }
  return null;
}

function isFieldWritable(obj, key) {
  let cur = obj;
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(cur, key);
    if (desc) return desc.writable === true || typeof desc.set === 'function';
    cur = Object.getPrototypeOf(cur);
  }
  return Object.isExtensible(obj);
}

function retentionFields(cfg) {
  return {
    ...(typeof cfg?.retainTail === 'boolean' && { retainTail: cfg.retainTail }),
    ...(Number.isSafeInteger(cfg?.quoteTokens) && { quoteTokens: cfg.quoteTokens }),
  };
}

function readLiveCompactionConfig(compactionSvc, resolved) {
  if (!compactionSvc || typeof compactionSvc !== 'object') return null;
  const cfg = compactionSvc.config;
  const hasUpdater = typeof compactionSvc.updateConfig === 'function';
  if (!cfg || typeof cfg !== 'object') {
    return hasUpdater ? { readonly: false, matchesSaved: false } : null;
  }
  const writable = hasUpdater || (!Object.isFrozen(cfg)
    && isFieldWritable(cfg, 'auto')
    && isFieldWritable(cfg, 'thresholdRatio')
    && isFieldWritable(cfg, 'retainTokens'));
  const auto = typeof cfg.auto === 'boolean' ? cfg.auto : undefined;
  const thresholdRatio = typeof cfg.thresholdRatio === 'number' && Number.isFinite(cfg.thresholdRatio)
    ? cfg.thresholdRatio : undefined;
  const retainTokens = typeof cfg.retainTokens === 'number' && Number.isFinite(cfg.retainTokens)
    ? cfg.retainTokens : undefined;
  const retainRatio = typeof cfg.retainRatio === 'number' && Number.isFinite(cfg.retainRatio) && cfg.retainRatio > 0
    ? cfg.retainRatio : undefined;
  let matchesSaved = true;
  if (resolved) {
    if (auto !== undefined && auto !== resolved.auto) matchesSaved = false;
    if (resolved.retainTail !== undefined && cfg.retainTail !== resolved.retainTail) matchesSaved = false;
    if (resolved.quoteTokens !== undefined && cfg.quoteTokens !== resolved.quoteTokens) matchesSaved = false;
    if (thresholdRatio !== undefined && Math.abs(thresholdRatio - resolved.thresholdRatio) >= 1e-6) matchesSaved = false;
    const resolvedRetainTokens = typeof resolved.retainTokens === 'number' && Number.isFinite(resolved.retainTokens)
      ? resolved.retainTokens : undefined;
    const resolvedRetainRatio = typeof resolved.retainRatio === 'number' && Number.isFinite(resolved.retainRatio) && resolved.retainRatio > 0
      ? resolved.retainRatio : undefined;
    if (retainTokens !== undefined) {
      if (resolvedRetainTokens !== undefined && retainTokens !== resolvedRetainTokens) matchesSaved = false;
    } else if (retainRatio !== undefined) {
      if (resolvedRetainRatio !== undefined) {
        if (Math.abs(retainRatio - resolvedRetainRatio) >= 1e-6) matchesSaved = false;
      } else if (resolvedRetainTokens !== undefined) {
        matchesSaved = false;
      }
    }
  }
  return {
    readonly: !writable,
    ...(auto !== undefined ? { auto } : {}),
    ...(thresholdRatio !== undefined ? { thresholdRatio } : {}),
    ...(retainTokens !== undefined ? { retainTokens } : {}),
    ...(retainRatio !== undefined ? { retainRatio } : {}),
    ...retentionFields(cfg),
    matchesSaved,
  };
}

function applyCompactionToService(compactionSvc, resolved) {
  if (!compactionSvc || typeof compactionSvc !== 'object' || !resolved) return 'missing';
  try {
    const next = {
      auto: resolved.auto, thresholdRatio: resolved.thresholdRatio, retainTokens: resolved.retainTokens,
      ...retentionFields(resolved),
    };
    if (typeof compactionSvc.updateConfig === 'function') {
      const update = compactionSvc.updateConfig(next);
      // 同步 API 无法确认异步写入。由下一次面板读取返回实际值，拒绝时也不产生未处理的异常。
      if (typeof update?.then === 'function') {
        Promise.resolve(update).catch(() => {});
        return 'unconfirmed';
      }
      return 'synced';
    }
    const cfg = compactionSvc.config;
    if (!cfg || typeof cfg !== 'object' || Object.isFrozen(cfg)) return 'readonly';
    const fields = Object.keys(next);
    if (fields.some(k => !(k in cfg) && (k === 'retainTail' || k === 'quoteTokens'))) return 'readonly';
    const prev = Object.fromEntries(fields.map(k => [k, cfg[k]]));
    try {
      Object.assign(cfg, next);
      if (fields.every(k => cfg[k] === next[k])) {
        return 'synced';
      }
    } catch {
      // 落入下方统一回滚
    }
    for (const k of fields) {
      try { cfg[k] = prev[k]; } catch {}
    }
    return 'readonly';
  } catch {
    return 'readonly';
  }
}

export function createCompactionSynchronizer(ctx, { getPresetCompactionById, aliases = loadAliasMap() }) {
  // 面板的期望值可以早于引擎重载。来源与已挂载引擎相绑定，
  // 仅在实际写入并确认后更新，避免读到新来源却校验旧值。
  const applied = new WeakMap();
  function lookup(agent, scopeCtx) {
    const registry = optionalService(scopeCtx, 'agentPresets') ?? optionalService(ctx, 'agentPresets');
    const presetId = resolveManagedPresetId(registry, agent, aliases);
    if (!presetId) return null;
    const byId = getPresetCompactionById();
    const resolved = byId && Object.hasOwn(byId, presetId) ? byId[presetId] : null;
    if (!resolved) return null;
    let compactionSvc;
    try { compactionSvc = registry?.serviceFor?.(agent, 'compaction'); } catch {}
    if (!compactionSvc) compactionSvc = optionalService(agent.ctx ?? scopeCtx, 'compaction');
    const engine = unwrapCordis(compactionSvc);
    // 同一个引擎下，两张卡可能有相同的数值但不同的来源（如手动填入了默认值）。
    let policies = applied.get(engine);
    if (engine && typeof engine === 'object') {
      if (!policies) applied.set(engine, policies = new Map());
      if (!policies.has(presetId)) policies.set(presetId, resolved);
    }
    return { agent, presetId, compactionSvc, resolved, engine, policies };
  }

  function recordPresetLive(presetsMap, presetId, live, outcome) {
    if (!live) return;
    const isReadonly = outcome === 'readonly' || live.readonly === true;
    const entry = {
      readonly: isReadonly,
      ...(live.auto !== undefined ? { auto: live.auto } : {}),
      ...(live.thresholdRatio !== undefined ? { thresholdRatio: live.thresholdRatio } : {}),
      ...(live.retainTokens !== undefined ? { retainTokens: live.retainTokens } : {}),
      ...(live.retainRatio !== undefined ? { retainRatio: live.retainRatio } : {}),
      ...retentionFields(live),
      matchesSaved: live.matchesSaved !== false,
      agents: 1,
    };
    const prev = presetsMap[presetId];
    if (!prev) {
      presetsMap[presetId] = entry;
      return;
    }
    // 只显示所有会话一致的值，不拼接不同会话的状态。
    for (const field of ['auto', 'thresholdRatio', 'retainTokens', 'retainRatio', 'retainTail', 'quoteTokens']) {
      if (prev[field] !== entry[field]) {
        delete prev[field];
        prev.mixed = true;
      }
    }
    if (prev.readonly !== entry.readonly) prev.mixed = true;
    prev.readonly ||= entry.readonly;
    prev.matchesSaved &&= entry.matchesSaved;
    prev.agents++;
  }

  function listAgents(scopeCtx) {
    const agentsSvc = optionalService(scopeCtx, 'agents') ?? optionalService(ctx, 'agents');
    try {
      const raw = typeof agentsSvc?.list === 'function' ? agentsSvc.list() : [];
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  }

  function isRootCompactionReadonly(scopeCtx) {
    const rootSvc = optionalService(scopeCtx, 'compaction') ?? optionalService(ctx, 'compaction');
    const live = readLiveCompactionConfig(rootSvc, null);
    return live?.readonly === true;
  }

  function withBudget(payload, next) {
    const agent = payload?.agent;
    if (!agent) return next();
    const target = lookup(agent, ctx);
    return target ? withPressureBudget(target.compactionSvc, agent, target.policies?.get(target.presetId) ?? target.resolved, next) : next();
  }

  function collect(scopeCtx, write, onlyAgent) {
    const summary = { activeAgents: 0, readOnlyAgents: 0, readonly: false, presets: {} };
    if (write) summary.syncedAgents = 0;
    const agents = new Set(listAgents(scopeCtx));
    if (onlyAgent) agents.add(onlyAgent);
    const groups = new Map();
    for (const agent of agents) {
      const target = lookup(agent, scopeCtx);
      if (!target) continue;
      const cfg = target.engine?.config;
      const key = cfg && typeof cfg === 'object' && !Object.isFrozen(cfg) ? unwrapCordis(cfg) : target.engine ?? target;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(target);
    }
    const pending = [];
    for (const group of groups.values()) {
      if (onlyAgent && !group.some(t => t.agent === onlyAgent)) continue;
      const { compactionSvc, resolved } = group[0];
      const conflict = group.some(t => ['auto', 'thresholdRatio', 'retainTokens', 'retainTail', 'quoteTokens'].some(k => t.resolved[k] !== resolved[k]));
      const outcome = conflict ? 'conflict' : write ? applyCompactionToService(compactionSvc, resolved) : 'inspect';
      pending.push({ group, outcome });
    }
    // 服务可能共享底层配置，updateConfig 也可能没有效果。所有写入后再读回。
    let agentResult = 'ignored';
    for (const { group, outcome } of pending) {
      for (const target of group) {
        const { policies, compactionSvc, presetId, resolved } = target;
        const live = readLiveCompactionConfig(compactionSvc, resolved);
        const verified = live?.matchesSaved && live.auto === resolved.auto
          && live.thresholdRatio === resolved.thresholdRatio && live.retainTokens === resolved.retainTokens;
        const result = outcome === 'synced' && !verified ? 'unconfirmed' : outcome;
        if (result === 'synced') {
          policies.set(presetId, resolved);
          summary.syncedAgents++;
        } else if (result === 'readonly' || live?.readonly) summary.readOnlyAgents++;
        if (onlyAgent) {
          if (target.agent === onlyAgent) agentResult = result;
          continue;
        }
        summary.activeAgents++;
        if (!live) continue;
        if (result === 'unconfirmed') live.matchesSaved = false;
        recordPresetLive(summary.presets, presetId, live, result);
        if (result === 'conflict') summary.presets[presetId].conflict = true;
      }
    }
    if (onlyAgent) return agentResult;
    summary.readonly = summary.readOnlyAgents > 0 || (summary.activeAgents === 0 && isRootCompactionReadonly(scopeCtx));
    return summary;
  }

  return {
    withBudget,
    syncAgent: (agent, scopeCtx = ctx) => agent ? collect(scopeCtx, true, agent) : 'ignored',
    syncAll: (scopeCtx = ctx) => collect(scopeCtx, true),
    inspectLive: (scopeCtx = ctx) => collect(scopeCtx, false),
    captureActive: () => { for (const agent of listAgents(ctx)) lookup(agent, ctx); },
  };
}

export function buildSettingsSnapshot({
  hostVersion,
  version,
  store,
  profileCompactionCfg,
  userBasicCfg,
  env = process.env,
  getRuntimeInfo,
  liveSync = null,
  liveCompaction = null,
}) {
  const disk = store.getState();
  const envLocks = compactionEnvLocks(env);
  const liveInfo = liveSync || liveCompaction || null;
  const livePresets = liveInfo && typeof liveInfo.presets === 'object' && liveInfo.presets !== null
    ? liveInfo.presets : null;
  const presets = PRESET_CATALOG.map((meta) => {
    const resolved = resolveCompactionConfig(profileCompactionCfg, env, userBasicCfg, meta.id, disk, hostVersion);
    const withoutPanel = resolveCompactionConfig(profileCompactionCfg, env, userBasicCfg, meta.id, null, hostVersion);
    const override = store.presetRow(meta.id);
    const live = livePresets && Object.hasOwn(livePresets, meta.id) ? livePresets[meta.id] : null;
    return {
      id: meta.id,
      name: meta.name,
      role: meta.role,
      description: meta.description,
      order: meta.order,
      defaults: {
        auto: meta.defaultAuto,
        thresholdRatio: meta.defaultRatio,
        retainTokens: meta.defaultRetainTokens,
      },
      fallback: {
        ...retentionFields(withoutPanel),
        auto: withoutPanel.auto,
        thresholdRatio: withoutPanel.thresholdRatio,
        retainTokens: withoutPanel.retainTokens,
        mode: withoutPanel.mode,
      },
      fallbackRatio: withoutPanel.thresholdRatio,
      effective: {
        ...retentionFields(resolved),
        ...((profileCompactionCfg?.retainTail ?? userBasicCfg?.retainTail) === false && { tailDisabled: true }),
        auto: resolved.auto,
        thresholdRatio: resolved.thresholdRatio,
        retainTokens: resolved.retainTokens,
        mode: resolved.mode,
      },
      ...(live ? { live } : {}),
      sources: resolved.sources,
      override,
      modified: override !== null,
    };
  });
  const baseRuntime = typeof getRuntimeInfo === 'function' ? getRuntimeInfo() : {};
  const runtime = liveInfo
    ? {
      ...baseRuntime,
      compactionSync: {
        readonly: liveInfo.readonly === true || (liveInfo.readOnlyAgents ?? 0) > 0,
        activeAgents: liveInfo.activeAgents ?? 0,
        readOnlyAgents: liveInfo.readOnlyAgents ?? 0,
        ...(typeof liveInfo.syncedAgents === 'number' ? { syncedAgents: liveInfo.syncedAgents } : {}),
        presets: livePresets || {},
      },
    }
    : baseRuntime;
  return {
    ok: true,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    version: typeof version === 'string' ? version : '0.0.0',
    capabilities: {
      planMode: runtime?.features?.planMode !== 'off',
      context: true,
      runtime: true,
    },
    context: {
      limits: {
        ratioMin: UI_RATIO_MIN,
        ratioMax: UI_RATIO_MAX,
        ratioStep: 0.01,
        retainMin: RETAIN_TOKENS_MIN,
        retainMax: RETAIN_TOKENS_MAX,
      },
      envLocks,
      presets,
      updatedAt: disk.updatedAt,
    },
    runtime,
    ...(liveSync ? { liveSync } : {}),
  };
}

export function createSettingsHandler({
  hostVersion,
  version,
  store,
  profileCompactionCfg,
  userBasicCfg,
  env = process.env,
  onSettingsChanged,
  getLiveCompaction,
  getRuntimeInfo,
  isDisposed,
}) {
  return async function handleSettings(req, res, targetCtx, peer) {
    try {
      if (typeof isDisposed === 'function' && isDisposed()) {
        return sendJson(res, 503, { ok: false, message: 'service disposed' });
      }
      const auth = admitHostRequest(targetCtx, req, peer);
      if (!auth.ok) return sendJson(res, auth.status, { ok: false, message: auth.message });
      const method = String(req.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'POST') {
        return sendJson(res, 405, { ok: false, message: 'method not allowed' });
      }
      if (!sameOrigin(req, method)) {
        return sendJson(res, 403, { ok: false, message: 'cross-origin rejected' });
      }
      if (req.headers?.['x-plan-mode-client'] !== '1') {
        return sendJson(res, 403, { ok: false, message: 'forbidden' });
      }

      if (method === 'GET') {
        // 读取失败时保留最近一次已确认的快照，不能把默认值广播给运行中的代理。
        try { store.reload(); } catch {
          return sendJson(res, 503, { ok: false, code: 'SETTINGS_UNAVAILABLE', message: 'settings temporarily unavailable' });
        }
        if (typeof onSettingsChanged === 'function') onSettingsChanged(store.getState(), { sync: false });
        let liveCompaction = null;
        if (typeof getLiveCompaction === 'function') {
          try { liveCompaction = getLiveCompaction(targetCtx) || null; } catch {}
        }
        return sendJson(res, 200, buildSettingsSnapshot({
          hostVersion,
          version,
          store,
          profileCompactionCfg,
          userBasicCfg,
          env,
          getRuntimeInfo,
          liveCompaction,
        }));
      }

      const ctype = String(req.headers?.['content-type'] ?? '');
      if (!/^\s*application\/json(?:\s*;|$)/i.test(ctype)) {
        return sendJson(res, 415, { ok: false, message: 'content-type must be application/json' });
      }
      const body = await readBody(req);
      if (!body.ok) {
        if (body.tooLarge) {
          sendJson(res, 413, { ok: false, message: 'body too large (max 8192 bytes)' }, { connection: 'close' });
          try { req.resume?.(); } catch {}
        } else {
          sendJson(res, 400, { ok: false, message: 'request body aborted' }, { connection: 'close' });
          try { req.resume?.(); } catch {}
        }
        return;
      }
      let payload;
      try {
        payload = JSON.parse(body.text.trim() || '{}');
      } catch {
        return sendJson(res, 400, { ok: false, message: 'invalid JSON' });
      }
      const validated = validateContextPatch(payload);
      if (!validated.ok) {
        return sendJson(res, 400, { ok: false, message: validated.message });
      }
      if (typeof isDisposed === 'function' && isDisposed()) {
        return sendJson(res, 503, { ok: false, message: 'service disposed' });
      }

      let nextState;
      try {
        nextState = store.update((base) => applyContextPatch(base, validated));
      } catch {
        return sendJson(res, 503, { ok: false, code: 'SETTINGS_UNAVAILABLE', message: 'settings temporarily unavailable' });
      }
      const liveSync = typeof onSettingsChanged === 'function'
        ? onSettingsChanged(nextState, { sync: true })
        : null;

      return sendJson(res, 200, buildSettingsSnapshot({
        hostVersion,
        version,
        store,
        profileCompactionCfg,
        userBasicCfg,
        env,
        getRuntimeInfo,
        liveSync,
      }));
    } catch (error) {
      try { console.error('[flash-presets] settings handler failed:', error); } catch {}
      return sendJson(res, 500, { ok: false, message: 'internal error' });
    }
  };
}

export function mountSettingsRoute(ctx, handler) {
  let mountedWs = null;
  let mountedConn = null;
  const registerOn = (targetCtx) => {
    const ws = optionalService(targetCtx, 'webServer');
    const conn = optionalService(targetCtx, 'connection');
    if (!ws || !conn || typeof ws.register !== 'function' || typeof targetCtx.effect !== 'function') return false;
    if (ws === mountedWs && conn === mountedConn) return false;
    targetCtx.effect(() => {
      const dispose = ws.register({
        kind: 'exact',
        auth: 'required',
        path: SETTINGS_API_PATH,
        handler: (req, res, peer) => handler(req, res, targetCtx, peer),
      });
      return () => {
        if (mountedWs === ws && mountedConn === conn) {
          mountedWs = null;
          mountedConn = null;
        }
        if (typeof dispose === 'function') dispose();
      };
    }, 'flash-presets: settings route');
    mountedWs = ws;
    mountedConn = conn;
    return true;
  };
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer', 'connection'], (child) => { registerOn(child); });
    } else {
      registerOn(ctx);
    }
  } catch {}
}
