// dsh-flash-presets 统一设置持久化存储（$DSH_HOME/flash-presets/settings.json）。
// 独立于用户 cordis.patch.yml，复用 fs-lock.js 跨进程文件锁 + tmp + rename 原子写，
// 升级 dsh-flash-presets 永不丢失，且为后续功能模块预留 schemaVersion 与 features 命名空间。
import { randomBytes } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { withLock, renameAtomicSync } from './fs-lock.js?api=2';
import { readFileRetrySync } from './fs-retry.js';
import { PRESET_IDS } from './preset-catalog.js?api=2';

export const SETTINGS_SCHEMA_VERSION = 1;
export const UI_RATIO_MIN = 0.10;
export const UI_RATIO_MAX = 0.95;
export const RETAIN_TOKENS_MIN = 0;
export const RETAIN_TOKENS_MAX = 500000;

const ALLOWED_PRESETS = new Set(PRESET_IDS);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function settingsDir(env = process.env) {
  const home = (env && typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '')
    ? env.DSH_HOME.trim()
    : join(homedir(), '.dsh');
  return join(home, 'flash-presets');
}

export function settingsPath(env = process.env) {
  return join(settingsDir(env), 'settings.json');
}

export function parseDiskRatio(v) {
  if (typeof v !== 'number' && (typeof v !== 'string' || v.trim() === '')) return NaN;
  const x = Number(v);
  return Number.isFinite(x) && x > 0 && x <= 1 ? x : NaN;
}

export function parseUiRatio(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return NaN;
  if (v < UI_RATIO_MIN || v > UI_RATIO_MAX) return NaN;
  const rounded = Math.round(v * 100) / 100;
  if (rounded < UI_RATIO_MIN || rounded > UI_RATIO_MAX) return NaN;
  return rounded;
}

export function parseDiskRetainTokens(v) {
  if (typeof v !== 'number' && (typeof v !== 'string' || v.trim() === '')) return NaN;
  const x = Number(v);
  return Number.isSafeInteger(x) && x >= 0 ? (x === 0 ? 0 : x) : NaN;
}

export function parseRetainTokens(v) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) return NaN;
  if (v < RETAIN_TOKENS_MIN || v > RETAIN_TOKENS_MAX) return NaN;
  return v === 0 ? 0 : v;
}

function sanitizePresetRow(raw, { strictRange = false } = {}) {
  if (!isObj(raw)) return null;
  const out = {};
  if (typeof raw.auto === 'boolean') out.auto = raw.auto;
  if (raw.thresholdRatio !== undefined) {
    const r = strictRange ? parseUiRatio(raw.thresholdRatio) : parseDiskRatio(raw.thresholdRatio);
    if (Number.isFinite(r)) out.thresholdRatio = r;
  }
  if (raw.retainTokens !== undefined) {
    const k = strictRange ? parseRetainTokens(raw.retainTokens) : parseDiskRetainTokens(raw.retainTokens);
    if (Number.isFinite(k)) out.retainTokens = k;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function clonePlainValue(v) {
  if (Array.isArray(v)) return v.map(clonePlainValue);
  if (isObj(v)) return clonePlainObject(v);
  return v;
}

function clonePlainObject(raw) {
  if (!isObj(raw)) return Object.create(null);
  const out = Object.create(null);
  for (const [k, v] of Object.entries(raw)) {
    if (UNSAFE_KEYS.has(k)) continue;
    out[k] = clonePlainValue(v);
  }
  return out;
}

function toJsonSafe(obj) {
  if (Array.isArray(obj)) return obj.map(toJsonSafe);
  if (!isObj(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (UNSAFE_KEYS.has(k)) continue;
    out[k] = toJsonSafe(v);
  }
  return out;
}

export function emptySettings() {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    context: { presets: Object.create(null) },
    features: Object.create(null),
    updatedAt: null,
  };
}

// 兼容旧文件省略 schemaVersion / features，以及磁盘上比滑块范围更宽的数值。
// 其余会被 normalizeSettings 忽略的内容必须在刷新或锁内合并前拒绝，避免局部保存抹掉其他设置。
function parseSettingsFile(text) {
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''), (key, value) => {
    if (UNSAFE_KEYS.has(key) || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new TypeError('invalid settings value');
    }
    return value;
  });
  if (!isObj(raw) || !isObj(raw.context) || !isObj(raw.context.presets)
    || (raw.features !== undefined && !isObj(raw.features))
    || (raw.schemaVersion !== undefined && raw.schemaVersion !== SETTINGS_SCHEMA_VERSION)
    || (raw.updatedAt != null && (typeof raw.updatedAt !== 'string' || !raw.updatedAt.trim()))
    || Object.keys(raw).some(k => !['schemaVersion', 'context', 'features', 'updatedAt'].includes(k))
    || Object.keys(raw.context).some(k => k !== 'presets')) {
    throw new TypeError('invalid settings document');
  }
  for (const [id, row] of Object.entries(raw.context.presets)) {
    const clean = sanitizePresetRow(row);
    if (!ALLOWED_PRESETS.has(id) || !clean || Object.keys(row).some(k => !Object.hasOwn(clean, k))) {
      throw new TypeError('invalid settings preset');
    }
  }
  return normalizeSettings(raw);
}

export function normalizeSettings(raw) {
  const base = emptySettings();
  if (!isObj(raw)) return base;
  const rawPresets = raw.context?.presets;
  if (isObj(rawPresets)) {
    for (const [id, row] of Object.entries(rawPresets)) {
      if (UNSAFE_KEYS.has(id) || !ALLOWED_PRESETS.has(id)) continue;
      const clean = sanitizePresetRow(row, { strictRange: false });
      if (clean !== null) base.context.presets[id] = clean;
    }
  }
  if (isObj(raw.features)) {
    base.features = clonePlainObject(raw.features);
  }
  if (typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0) {
    base.updatedAt = raw.updatedAt;
  }
  return base;
}

export function createSettingsStore({ env = process.env } = {}) {
  const filePath = () => settingsPath(env);
  const dirPath = () => settingsDir(env);
  let state;

  function load(opts = {}) {
    try {
      return parseSettingsFile(readFileRetrySync(filePath(), 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return emptySettings();
      if (opts?.strict === true) throw error;
      return normalizeSettings(state);
    }
  }

  state = load();
  let tmpSeq = 0;

  function persist(targetState) {
    const dir = dirPath();
    const target = filePath();
    const payload = {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      context: { presets: toJsonSafe(targetState.context?.presets ?? {}) },
      features: toJsonSafe(targetState.features ?? {}),
      updatedAt: typeof targetState.updatedAt === 'string' ? targetState.updatedAt : new Date().toISOString(),
    };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    tmpSeq += 1;
    const tmp = target + '.' + process.pid + '.' + Date.now() + '.' + tmpSeq + '.' + randomBytes(6).toString('hex') + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      renameAtomicSync(tmp, target);
    } catch (error) {
      if (error?.code !== 'EEXIST') {
        try { unlinkSync(tmp); } catch {}
      }
      throw error;
    }
    return normalizeSettings(payload);
  }

  function withSettingsLock(fn) {
    const dir = dirPath();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return withLock(filePath() + '.lock', fn);
  }

  function update(mutator) {
    return withSettingsLock(() => {
      const base = load({ strict: true });
      const next = mutator(base) || base;
      next.updatedAt = new Date().toISOString();
      const persisted = persist(next);
      state = persisted;
      return persisted;
    });
  }

  return {
    filePath,
    load,
    // 直接整份保存也不能用启动时的回退值覆盖异常文件。update 已在锁内完成同一次检查。
    save(targetState = state) {
      load({ strict: true });
      return persist(targetState);
    },
    update,
    withSettingsLock,
    getState: () => state,
    setState: (next) => { state = normalizeSettings(next); return state; },
    reload: () => { state = load({ strict: true }); return state; },
    presetRow: (presetId) => {
      if (typeof presetId !== 'string' || !ALLOWED_PRESETS.has(presetId)) return null;
      const row = state.context?.presets?.[presetId];
      return row ? { ...row } : null;
    },
  };
}

// 验证并构造对 context.presets 的变更指令，供 HTTP 路由直接复用。
export function validateContextPatch(payload) {
  if (!isObj(payload)) return { ok: false, message: 'invalid JSON payload' };
  const unknownTop = Object.keys(payload).filter((k) => k !== 'context');
  if (unknownTop.length > 0) return { ok: false, message: 'unsupported field: ' + unknownTop[0] };
  const ctxPatch = payload.context;
  if (!isObj(ctxPatch)) return { ok: false, message: 'context object required' };
  const unknownCtx = Object.keys(ctxPatch).filter((k) => k !== 'presets' && k !== 'resetAll');
  if (unknownCtx.length > 0) return { ok: false, message: 'unsupported context field: ' + unknownCtx[0] };

  if (ctxPatch.resetAll !== undefined) {
    if (typeof ctxPatch.resetAll !== 'boolean') return { ok: false, message: 'context.resetAll must be boolean' };
    if (ctxPatch.resetAll === true) {
      if (ctxPatch.presets !== undefined) {
        return { ok: false, message: 'context.resetAll cannot be combined with context.presets' };
      }
      return { ok: true, resetAll: true, presets: Object.create(null) };
    }
  }

  if (!isObj(ctxPatch.presets)) return { ok: false, message: 'context.presets object required' };
  const ids = Object.keys(ctxPatch.presets);
  if (ids.length === 0) return { ok: false, message: 'context.presets cannot be empty' };
  const presets = Object.create(null);
  for (const id of ids) {
    if (UNSAFE_KEYS.has(id) || !ALLOWED_PRESETS.has(id)) {
      return { ok: false, message: 'unknown preset id: ' + id };
    }
    const entry = ctxPatch.presets[id];
    if (entry === null) {
      presets[id] = { reset: true };
      continue;
    }
    if (!isObj(entry)) return { ok: false, message: 'preset entry must be an object or null: ' + id };
    const allowedFields = new Set(['auto', 'thresholdRatio', 'retainTokens', 'reset']);
    for (const k of Object.keys(entry)) {
      if (!allowedFields.has(k)) return { ok: false, message: 'unsupported preset field: ' + id + '.' + k };
    }
    if (entry.reset !== undefined) {
      if (typeof entry.reset !== 'boolean') return { ok: false, message: id + '.reset must be boolean' };
      if (entry.reset === true && Object.keys(entry).length > 1) {
        return { ok: false, message: id + '.reset cannot be combined with other fields' };
      }
      if (entry.reset === true) {
        presets[id] = { reset: true };
        continue;
      }
    }
    const op = {};
    if (entry.auto !== undefined) {
      if (entry.auto !== null && typeof entry.auto !== 'boolean') {
        return { ok: false, message: id + '.auto must be boolean or null' };
      }
      op.auto = entry.auto;
    }
    if (entry.thresholdRatio !== undefined) {
      if (entry.thresholdRatio === null) {
        op.thresholdRatio = null;
      } else {
        const ratio = parseUiRatio(entry.thresholdRatio);
        if (!Number.isFinite(ratio)) {
          return { ok: false, message: id + '.thresholdRatio must be a number in [' + UI_RATIO_MIN + ', ' + UI_RATIO_MAX + ']' };
        }
        op.thresholdRatio = ratio;
      }
    }
    if (entry.retainTokens !== undefined) {
      if (entry.retainTokens === null) {
        op.retainTokens = null;
      } else {
        const retain = parseRetainTokens(entry.retainTokens);
        if (!Number.isFinite(retain)) {
          return { ok: false, message: id + '.retainTokens must be an integer in [' + RETAIN_TOKENS_MIN + ', ' + RETAIN_TOKENS_MAX + ']' };
        }
        op.retainTokens = retain;
      }
    }
    if (Object.keys(op).length === 0) return { ok: false, message: 'no changes specified for preset: ' + id };
    presets[id] = op;
  }
  return { ok: true, resetAll: false, presets };
}

export function applyContextPatch(baseSettings, validated) {
  const next = normalizeSettings(baseSettings);
  if (validated.resetAll === true) {
    next.context.presets = Object.create(null);
    return next;
  }
  for (const [id, op] of Object.entries(validated.presets)) {
    if (op.reset === true) {
      delete next.context.presets[id];
      continue;
    }
    const cur = { ...(next.context.presets[id] ?? {}) };
    for (const field of ['auto', 'thresholdRatio', 'retainTokens']) {
      if (!Object.prototype.hasOwnProperty.call(op, field)) continue;
      if (op[field] === null) delete cur[field];
      else cur[field] = op[field];
    }
    if (Object.keys(cur).length === 0) delete next.context.presets[id];
    else next.context.presets[id] = cur;
  }
  return next;
}
