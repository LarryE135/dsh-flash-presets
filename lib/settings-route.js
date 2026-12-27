// dsh-flash-presets 统一设置与扩展能力 HTTP 端点（/api/flash-presets/settings）及运行期压缩热同步。
// 鉴权与跨站防护沿用 host-auth.js（owner 身份校验 + 同源 + x-plan-mode-client: 1）。
import { admitHostRequest, readBody, readService, sameOrigin, sendJson } from './host-auth.js?api=3';
import { PRESET_CATALOG, PRESET_IDS } from './preset-catalog.js?api=2';
import { aliasCandidates, loadAliasMap } from './preset-alias.js?api=3';
import { compactionEnvLocks, resolveCompactionConfig } from './compaction-config.js?api=2';
import { withPressureBudget } from './compaction-budget.js?api=2';
import {
  RETAIN_TOKENS_MAX,
  RETAIN_TOKENS_MIN,
  SETTINGS_SCHEMA_VERSION,
  UI_RATIO_MAX,
  UI_RATIO_MIN,
  applyContextPatch,
  validateContextPatch,
} from './settings-store.js?api=3';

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

function readLiveCompactionConfig(compactionSvc, resolved) {
  if (!compactionSvc || typeof compactionSvc !== 'object') return null;
  const cfg = compactionSvc.config;
  const hasUpdater = typeof compactionSvc.updateConfig === 'function';
  if (!cfg || typeof cfg !== 'object') {
    return hasUpdater ? { readonly: false } : null;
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
    matchesSaved,
  };
}

function applyCompactionToService(compactionSvc, resolved) {
  if (!compactionSvc || typeof compactionSvc !== 'object' || !resolved) return 'missing';
  try {
    if (typeof compactionSvc.updateConfig === 'function') {
      compactionSvc.updateConfig({
        auto: resolved.auto,
        thresholdRatio: resolved.thresholdRatio,
        retainTokens: resolved.retainTokens,
      });
      return 'synced';
    }
    const cfg = compactionSvc.config;
    if (!cfg || typeof cfg !== 'object' || Object.isFrozen(cfg)) return 'readonly';
    const prev = { auto: cfg.auto, thresholdRatio: cfg.thresholdRatio, retainTokens: cfg.retainTokens };
    try {
      cfg.auto = resolved.auto;
      cfg.thresholdRatio = resolved.thresholdRatio;
      cfg.retainTokens = resolved.retainTokens;
      if (cfg.auto === resolved.auto
        && cfg.thresholdRatio === resolved.thresholdRatio
        && cfg.retainTokens === resolved.retainTokens) {
        return 'synced';
      }
    } catch {
      // 落入下方统一回滚
    }
    try { cfg.auto = prev.auto; } catch {}
    try { cfg.thresholdRatio = prev.thresholdRatio; } catch {}
    try { cfg.retainTokens = prev.retainTokens; } catch {}
    return 'readonly';
  } catch {
    return 'readonly';
  }
}

export function createCompactionSynchronizer(ctx, { getPresetCompactionById, aliases = loadAliasMap() }) {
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
    return { presetId, compactionSvc, resolved };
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
      matchesSaved: live.matchesSaved !== false,
      agents: 1,
    };
    const prev = presetsMap[presetId];
    if (!prev) {
      presetsMap[presetId] = entry;
      return;
    }
    // 同一预设存在多个活跃会话时，优先保留只读/与已保存值不一致的实态，避免掩盖漂移
    const preferNext = (!prev.readonly && entry.readonly)
      || (prev.matchesSaved && !entry.matchesSaved);
    presetsMap[presetId] = {
      ...(preferNext ? entry : prev),
      readonly: prev.readonly || entry.readonly,
      matchesSaved: prev.matchesSaved && entry.matchesSaved,
      agents: prev.agents + 1,
    };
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

  function syncAgent(agent, scopeCtx = ctx) {
    const target = lookup(agent, scopeCtx);
    return target ? applyCompactionToService(target.compactionSvc, target.resolved) : 'ignored';
  }

  function withBudget(payload, next) {
    const agent = payload?.agent;
    if (!agent) return next();
    const target = lookup(agent, ctx);
    return target ? withPressureBudget(target.compactionSvc, agent, target.resolved, next) : next();
  }

  function inspectLive(scopeCtx = ctx) {
    const summary = { activeAgents: 0, readOnlyAgents: 0, readonly: false, presets: {} };
    for (const agent of listAgents(scopeCtx)) {
      const target = lookup(agent, scopeCtx);
      if (!target) continue;
      summary.activeAgents += 1;
      const live = readLiveCompactionConfig(target.compactionSvc, target.resolved);
      if (!live) continue;
      if (live.readonly) summary.readOnlyAgents += 1;
      recordPresetLive(summary.presets, target.presetId, live, live.readonly ? 'readonly' : 'writable');
    }
    summary.readonly = summary.readOnlyAgents > 0 || (summary.activeAgents === 0 && isRootCompactionReadonly(scopeCtx));
    return summary;
  }

  function syncAll(scopeCtx = ctx) {
    const summary = { activeAgents: 0, syncedAgents: 0, readOnlyAgents: 0, readonly: false, presets: {} };
    for (const agent of listAgents(scopeCtx)) {
      const target = lookup(agent, scopeCtx);
      if (!target) continue;
      const outcome = applyCompactionToService(target.compactionSvc, target.resolved);
      summary.activeAgents += 1;
      if (outcome === 'synced') summary.syncedAgents += 1;
      else if (outcome === 'readonly') summary.readOnlyAgents += 1;
      const live = readLiveCompactionConfig(target.compactionSvc, target.resolved);
      if (live) recordPresetLive(summary.presets, target.presetId, live, outcome);
    }
    summary.readonly = summary.readOnlyAgents > 0 || (summary.activeAgents === 0 && isRootCompactionReadonly(scopeCtx));
    return summary;
  }

  return { syncAgent, syncAll, inspectLive, withBudget };
}

export function buildSettingsSnapshot({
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
    const resolved = resolveCompactionConfig(profileCompactionCfg, env, userBasicCfg, meta.id, disk);
    const withoutPanel = resolveCompactionConfig(profileCompactionCfg, env, userBasicCfg, meta.id, null);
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
        auto: withoutPanel.auto,
        thresholdRatio: withoutPanel.thresholdRatio,
        retainTokens: withoutPanel.retainTokens,
        mode: withoutPanel.mode,
      },
      fallbackRatio: withoutPanel.thresholdRatio,
      effective: {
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
        store.reload();
        if (typeof onSettingsChanged === 'function') onSettingsChanged(store.getState(), { sync: false });
        let liveCompaction = null;
        if (typeof getLiveCompaction === 'function') {
          try { liveCompaction = getLiveCompaction(targetCtx) || null; } catch {}
        }
        return sendJson(res, 200, buildSettingsSnapshot({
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

      const nextState = store.update((base) => applyContextPatch(base, validated));
      const liveSync = typeof onSettingsChanged === 'function'
        ? onSettingsChanged(nextState, { sync: true })
        : null;

      return sendJson(res, 200, buildSettingsSnapshot({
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
