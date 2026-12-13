// 历史 preset id 运行时别名层：读取 presets/legacy-preset-map.json，仅在解析失败或未定义时回落至 canonical，
// 不修改会话文件；rulesDiffer=true 首次命中时打印警告；DSH_FLASH_PRESETS_ALIAS=0 可关闭。
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const MARK = Symbol.for('dsh-flash-presets.preset-alias');
const STATUS = Symbol.for('dsh-flash-presets.alias-status');
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
const NOT_FOUND = 'agent-preset/not-found';
const REQUIRED = ['resolve', 'retain'];

function unwrapCordis(obj) {
  let cur = obj;
  for (let i = 0; i < 8 && cur !== null && cur !== undefined && typeof cur === 'object'; i++) {
    let orig;
    try { orig = cur[CORDIS_ORIGINAL]; } catch (error) { orig = undefined; }
    if (!orig || orig === cur) break;
    cur = orig;
  }
  return cur;
}

export function presetAliasesAttached(registry) {
  if (!registry) return null;
  try { return unwrapCordis(registry)?.[STATUS]?.installed === true; }
  catch { return null; }
}

function packageRoots() {
  // 装成包时 lib/ 与 presets/ 同级（包根）；在仓库里跑（plugins/plan-mode-ui/lib/）时要往上两层。
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, '..'), join(here, '..', '..', '..')];
}

function normalizeEntry(value) {
  if (typeof value === 'string') return { rulesDiffer: false, since: value, note: '' };
  if (value === null || typeof value !== 'object') return { rulesDiffer: false, since: '', note: '' };
  return {
    rulesDiffer: value.rulesDiffer === true,
    since: typeof value.since === 'string' ? value.since : '',
    note: typeof value.note === 'string' ? value.note : '',
  };
}

export function loadAliasMap() {
  let file = null;
  for (const root of packageRoots()) {
    const candidate = join(root, 'presets', 'legacy-preset-map.json');
    if (existsSync(candidate)) { file = candidate; break; }
  }
  if (file === null) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object') return null;
    const aliases = parsed.aliases;
    const canonical = parsed.canonical;
    if (aliases === null || typeof aliases !== 'object' || Array.isArray(aliases) || typeof canonical !== 'string' || canonical === '') return null;
    const clean = Object.create(null);
    for (const key of Object.keys(aliases)) {
      if (key === canonical || key.startsWith('$') || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      clean[key] = normalizeEntry(aliases[key]);
    }
    const extra = process.env.DSH_FLASH_PRESETS_ALIAS_EXTRA;
    if (typeof extra === 'string' && extra !== '') {
      if (!existsSync(extra)) {
        try { console.warn('[preset-alias] DSH_FLASH_PRESETS_ALIAS_EXTRA 指向的文件不存在，已忽略：' + extra); } catch (e) {}
      } else {
        try {
          const local = JSON.parse(readFileSync(extra, 'utf8'));
          const map = local && typeof local === 'object' && !Array.isArray(local) ? (local.aliases && typeof local.aliases === 'object' && !Array.isArray(local.aliases) ? local.aliases : local) : null;
          if (map && typeof map === 'object' && !Array.isArray(map)) {
            for (const key of Object.keys(map)) {
              if (key === canonical || key.startsWith('$') || key === '__proto__' || key === 'constructor' || key === 'prototype' || key in clean) continue;
              clean[key] = normalizeEntry(map[key]);
            }
          }
        } catch (error) {
          try { console.warn('[preset-alias] 外部映射文件解析失败，已忽略：' + extra); } catch (e) {}
        }
      }
    }
    return { canonical, aliases: clean };
  } catch { return null; }
}

function isNotFound(error) {
  if (error === null || error === undefined) return false;
  try {
    if (error.code === NOT_FOUND) return true;
    const message = typeof error.message === 'string' ? error.message : '';
    return message.indexOf(NOT_FOUND) !== -1 || message.indexOf('Unknown agent preset') !== -1;
  } catch { return false; }
}

function idOf(value) {
  if (value === null || typeof value !== 'object') return undefined;
  if (typeof value.id === 'string') return value.id;
  if (value.config !== null && typeof value.config === 'object' && typeof value.config.id === 'string') return value.config.id;
  if (value.definition !== null && typeof value.definition === 'object' && typeof value.definition.id === 'string') return value.definition.id;
  return undefined;
}

export function installPresetAliases(ctx, service, map, options) {
  const verbose = options === undefined || options.verbose !== false;
  if (service === null || typeof service !== 'object') return { installed: false, reason: 'service-missing', aliases: 0 };
  const raw = unwrapCordis(service);
  try { if (raw[MARK] === true) return { installed: false, reason: 'already-installed', aliases: 0 }; } catch (e) {}
  const has = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(map.aliases, id);
  const aliasOf = (id) => (has(id) ? map.canonical : id);
  const defaultId = () => {
    try { const d = raw.defaultId; return typeof d === 'string' && d !== '' ? d : undefined; } catch (e) { return undefined; }
  };
  const wantedOf = (args) => (args.length > 0 && args[0] !== undefined ? args[0] : defaultId());
  let baseResolve = null;
  try { baseResolve = typeof raw.resolve === 'function' ? raw.resolve : null; } catch (e) { baseResolve = null; }

  const noted = new Set();
  const warned = new Set();
  let disposed = false;
  const SILENT_TOKEN = Symbol('preset-alias-silent-probe');
  const note = (from, to) => {
    if (!warned.has(from)) {
      const entryW = map.aliases[from];
      if (entryW !== undefined && entryW.rulesDiffer === true) {
        warned.add(from);
        try {
          const why = entryW && typeof entryW.note === 'string' && entryW.note ? '（原规则：' + entryW.note + '）' : '';
          console.warn('[preset-alias] 注意：' + from + ' 的规则与 ' + to + ' 不同' + why + '，该会话现在按 ' + to + ' 的规则运行；'
            + '要保留原规则只有两条路：① 继续用 0.2.8 或更早的版本打开这段对话；'
            + '② 照上面的参数用当前语法自建一条同规则的预设（v1/v2 的原始行在 DSH 0.2.2 上本身就加载不了，照抄一遍也不生效）。');
        } catch (e) {}
      }
    }
    if (!verbose || noted.has(from)) return;
    noted.add(from);
    try { console.info('[preset-alias] ' + from + ' -> ' + to + '（旧会话继续可用）'); } catch (e) {}
  };
  const restored = [];
  const patch = (name, build) => {
    let original;
    try { original = raw[name]; } catch (e) { return false; }
    if (typeof original !== 'function') return false;
    try { if (original[MARK] === true) return false; } catch (e) {}
    const ownDesc = Object.getOwnPropertyDescriptor(raw, name);
    let replacement;
    try { replacement = build(original); } catch (e) { return false; }
    if (typeof replacement !== 'function') return false;
    try { replacement[MARK] = true; } catch (e) {}
    try { raw[name] = replacement; } catch (e) { return false; }
    restored.push([name, ownDesc, replacement]);
    return true;
  };
  // 保持上游同步/异步返回形态一致
  const isDefinedSync = (id) => {
    try {
      const defs = raw.definitions;
      if (defs && typeof defs.has === 'function') return defs.has(id) === true;
    } catch (e) {}
    return undefined;
  };
  const isPromise = (v) => v !== null && typeof v === 'object' && typeof v.then === 'function';
  // 「先按原 id 调，只有 not-found 才用 canonical 重试」：同步走同步、异步走异步，绝不改变返回形态。
  const wrapRetry = (original, kind) => function (...args) {
    const isSilentProbe = args.length > 0 && args[args.length - 1] === SILENT_TOKEN;
    const callArgs = isSilentProbe ? args.slice(0, -1) : args;
    const wanted = kind === 'id2' ? (callArgs.length > 1 ? callArgs[1] : undefined) : wantedOf(callArgs);
    const target = aliasOf(wanted);
    const retriedArgs = () => { const a = callArgs.slice(); a[kind === 'id2' ? 1 : 0] = target; return a; };
    const retry = () => { if (!isSilentProbe) note(wanted, target); return original.apply(this, retriedArgs()); };
    const canRetry = target !== wanted && target !== undefined;
    let result;
    try {
      result = original.apply(this, callArgs);
    } catch (error) {
      if (!canRetry || !isNotFound(error)) throw error;
      return retry();
    }
    if (!canRetry || !isPromise(result)) return result;
    return result.catch((error) => {
      if (!isNotFound(error)) throw error;
      return retry();
    });
  };
  // 仅当 id 确实未定义时才替换为 canonical，避免劫持用户同名自定义预设
  const wrapMount = (original) => function (...args) {
    const id = args.length > 1 ? args[1] : undefined;
    if (!has(id)) return original.apply(this, args);
    const fix = () => { args[1] = map.canonical; note(id, map.canonical); };
    const known = isDefinedSync(id);
    if (known === true) return original.apply(this, args);
    if (known === false) { fix(); return original.apply(this, args); }
    // definitions 拿不到：用未打补丁的 resolve 探一次，形态与原函数保持一致
    if (baseResolve === null) return original.apply(this, args);   // 无从判定 → 不乱动
    let probe;
    try { probe = baseResolve.call(raw, id); } catch (error) { if (isNotFound(error)) fix(); return original.apply(this, args); }
    if (isPromise(probe)) {
      return probe.then(() => original.apply(this, args),
        (error) => { if (isNotFound(error)) fix(); return original.apply(this, args); });
    }
    return original.apply(this, args);
  };
  for (const name of ['resolve', 'retain', 'acquireScope']) {
    patch(name, (original) => wrapRetry(original, 'id1'));
  }
  for (const name of ['readDocument', 'read']) {
    patch(name, (original) => wrapRetry(original, 'id1'));
  }
  for (const name of ['mount', 'select']) {
    patch(name, (original) => wrapMount(original));
  }
  const methods = restored.map(([n]) => n);
  const missing = REQUIRED.filter((name) => !methods.includes(name));
  const status = { installed: restored.length > 0, aliases: Object.keys(map.aliases).length, methods, missing, selfCheck: 'pending' };
  if (missing.length > 0) {
    try {
      console.warn('[preset-alias] 缺少必需入口 ' + missing.join(' / ') + '（上游可能改了方法名）：旧会话将打不开，请升级插件');
    } catch (e) {}
  }
  if (restored.length === 0) {
    status.reason = 'no-methods';
    try { console.info('[preset-alias] 未启用：no-methods'); } catch (e) {}
    return status;
  }
  try { Object.defineProperty(raw, MARK, { value: true, enumerable: false, configurable: true }); } catch (e) {}
  try { Object.defineProperty(raw, STATUS, { value: status, enumerable: false, configurable: true }); } catch (e) {}
  // 安装后静默自检一次解析（用独立 SILENT_TOKEN 避免共享 silent 吞掉并发真实告警，并等待 loader 就绪）
  const probe = Object.keys(map.aliases).find((k) => map.aliases[k] && map.aliases[k].rulesDiffer === false)
    ?? Object.keys(map.aliases)[0];
  if (probe !== undefined && typeof raw.resolve === 'function') {
    const waitLoader = () => {
      try {
        const loader = ctx && typeof ctx.get === 'function' ? ctx.get('loader') : undefined;
        if (loader && typeof loader.await === 'function') return Promise.resolve(loader.await()).catch(() => {});
      } catch (e) {}
      return Promise.resolve();
    };
    Promise.resolve().then(waitLoader).then(() => {
      if (disposed) return undefined;
      return raw.resolve(probe, SILENT_TOKEN);
    }).then((result) => {
      if (disposed) return;
      const got = idOf(result);
      if (got === map.canonical) { status.selfCheck = 'ok'; return; }
      status.selfCheck = 'mismatch';
      try { console.warn('[preset-alias] 自检失败：resolve("' + probe + '") 返回 ' + String(got) + '，不是 ' + map.canonical + ' —— 旧会话可能打不开'); } catch (e) {}
    }).catch((error) => {
      if (disposed) return;
      status.selfCheck = 'failed';
      try { console.warn('[preset-alias] 自检失败：resolve("' + probe + '") 抛错（' + String(error && error.message ? error.message : error) + '）—— 旧会话将打不开'); } catch (e) {}
    });
  }
  if (ctx !== null && ctx !== undefined && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        disposed = true;
        for (const [name, ownDesc, replacement] of restored) {
          try {
            if (raw[name] === replacement) {
              if (ownDesc !== undefined) Object.defineProperty(raw, name, ownDesc);
              else delete raw[name];
            }
          } catch (e) {}
        }
        try { delete raw[MARK]; } catch (e) {}
        try { delete raw[STATUS]; } catch (e) {}
      }, 'preset-alias');
    } catch (e) {}
  }
  status.installed = true;
  return status;
}

export function schedulePresetAliases(ctx, options) {
  if (process.env.DSH_FLASH_PRESETS_ALIAS === '0') {
    try { console.info('[preset-alias] 已按 DSH_FLASH_PRESETS_ALIAS=0 关闭'); } catch (e) {}
    return;
  }
  const map = loadAliasMap();
  if (map === null) {
    try { console.info('[preset-alias] 未找到 presets/legacy-preset-map.json，跳过'); } catch (e) {}
    return;
  }
  const run = (child) => {
    try {
      const service = child.agentPresets !== undefined ? child.agentPresets : child.get('agentPresets');
      const result = installPresetAliases(child, service, map, options);
      if (result.installed) {
        try { console.info('[preset-alias] 已启用 ' + result.aliases + ' 个历史 preset id 的解析兜底（' + result.methods.join('/') + '）'); } catch (e) {}
      } else if (result.reason !== 'already-installed') {
        try { console.info('[preset-alias] 未启用：' + result.reason); } catch (e) {}
      }
    } catch (error) {
      try { console.error('[preset-alias] 安装失败（已忽略）:', error); } catch (e) {}
    }
  };
  try {
    ctx.inject(['agentPresets'], run);
  } catch (error) {
    try { console.error('[preset-alias] inject 失败（已忽略）:', error); } catch (e) {}
  }
}
