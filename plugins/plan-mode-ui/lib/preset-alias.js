// 历史与退役 preset id 运行时别名层：读取 presets/legacy-preset-map.json，仅在解析失败或未定义时回落至 target（或 fallback / canonical），
// 不修改会话文件；rulesDiffer=true 首次命中时打印提示；DSH_FLASH_PRESETS_ALIAS=0 可关闭。
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ATTACH = Symbol.for('dsh-flash-presets.preset-alias.attach');
const MARK = Symbol.for('dsh-flash-presets.preset-alias');
const STATUS = Symbol.for('dsh-flash-presets.alias-status');
const CORDIS_ORIGINAL = Symbol.for('cordis.original');
const NOT_FOUND = 'agent-preset/not-found';
const INVALID = 'agent-preset/invalid';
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

function normalizeEntry(value, canonical) {
  if (typeof value === 'string') return { target: canonical, fallback: undefined, rulesDiffer: false, since: value, note: '' };
  if (value === null || typeof value !== 'object') return { target: canonical, fallback: undefined, rulesDiffer: false, since: '', note: '' };
  const target = typeof value.target === 'string' && value.target.trim() !== '' ? value.target.trim() : canonical;
  const rawFallback = typeof value.fallback === 'string' && value.fallback.trim() !== '' ? value.fallback.trim() : undefined;
  const fallback = rawFallback && rawFallback !== target ? rawFallback : undefined;
  return {
    target,
    fallback,
    rulesDiffer: value.rulesDiffer === true,
    since: typeof value.since === 'string' ? value.since : '',
    note: typeof value.note === 'string' ? value.note : '',
  };
}

export function loadAliasMap(packageRoot, { extraFile = process.env.DSH_FLASH_PRESETS_ALIAS_EXTRA } = {}) {
  let file = null;
  for (const root of packageRoot ? [packageRoot] : packageRoots()) {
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
      const norm = normalizeEntry(aliases[key], canonical);
      if (norm.target === key) continue;
      if (norm.fallback === key) norm.fallback = undefined;
      clean[key] = norm;
    }
    const extra = typeof extraFile === 'string' ? extraFile.trim() : extraFile;
    if (typeof extra === 'string' && extra !== '') {
      // 个人表可以引用内置别名，但不能把现役目标改成另一条别名。
      const reserved = new Set([canonical, ...Object.values(clean).flatMap(entry => [entry.target, entry.fallback])]);
      if (!existsSync(extra)) {
        try { console.warn('[preset-alias] DSH_FLASH_PRESETS_ALIAS_EXTRA 指向的文件不存在，已忽略：' + extra); } catch (e) {}
      } else {
        try {
          const local = JSON.parse(readFileSync(extra, 'utf8'));
          const map = local && typeof local === 'object' && !Array.isArray(local) ? (local.aliases && typeof local.aliases === 'object' && !Array.isArray(local.aliases) ? local.aliases : local) : null;
          if (map && typeof map === 'object' && !Array.isArray(map)) {
            for (const key of Object.keys(map)) {
              if (reserved.has(key) || key.startsWith('$') || key === '__proto__' || key === 'constructor' || key === 'prototype' || key in clean) continue;
              const norm = normalizeEntry(map[key], canonical);
              if (norm.target === key) continue;
              if (norm.fallback === key) norm.fallback = undefined;
              clean[key] = norm;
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

function isInvalid(error) {
  if (error === null || error === undefined) return false;
  try {
    if (error.code === INVALID) return true;
    const message = typeof error.message === 'string' ? error.message : '';
    return message.indexOf(INVALID) !== -1;
  } catch { return false; }
}

function isUnavailable(error) {
  return isNotFound(error) || isInvalid(error);
}

function isBrokenResolve(methodName, value) {
  return methodName === 'resolve' && value !== null && typeof value === 'object'
    && typeof value.broken === 'string' && value.broken.length > 0;
}

function idOf(value) {
  if (value === null || typeof value !== 'object') return undefined;
  if (typeof value.id === 'string') return value.id;
  if (value.config !== null && typeof value.config === 'object' && typeof value.config.id === 'string') return value.config.id;
  if (value.definition !== null && typeof value.definition === 'object' && typeof value.definition.id === 'string') return value.definition.id;
  return undefined;
}

const MAX_ALIAS_STEPS = 64;

// 运行时、离线诊断与手动迁移共用同一优先级。迁移只写首选目标，绝不固化临时回退。
// 支持多跳链式别名（如 DSH_FLASH_PRESETS_ALIAS_EXTRA 指向已有历史别名），带环路检测与步数上限。
export function aliasCandidates(map, id, isDefined = () => false) {
  if (typeof id !== 'string' || !map?.aliases || !Object.hasOwn(map.aliases, id)) return [];
  const out = [];
  const visited = new Set();
  const stack = [id];
  let steps = 0;
  while (stack.length > 0 && steps < MAX_ALIAS_STEPS) {
    const cur = stack.pop();
    // 访问时才去重，避免尚在栈底的 fallback 抢占主链的汇合点。
    if (visited.has(cur)) continue;
    visited.add(cur);
    const alias = Object.hasOwn(map.aliases, cur);
    if (cur !== id && (!alias || isDefined(cur) !== false)) out.push(cur);
    if (!alias) continue;
    steps += 1;
    const entry = map.aliases[cur];
    const primary = typeof entry?.target === 'string' && entry.target !== '' ? entry.target : map.canonical;
    if (typeof entry?.fallback === 'string' && entry.fallback) stack.push(entry.fallback);
    if (typeof primary === 'string' && primary) stack.push(primary);
  }
  return out;
}

export function installPresetAliases(ctx, service, map, options) {
  let verbose = options === undefined || options.verbose !== false;
  if (service === null || typeof service !== 'object') return { installed: false, reason: 'service-missing', aliases: 0 };
  const raw = unwrapCordis(service);
  // 同一个 Cordis 服务可短暂由不同版本的模块共用。只包装一次，按存活实例的安装顺序选表。
  if (typeof raw[STATUS]?.[ATTACH] === 'function') return raw[STATUS][ATTACH](ctx, map, verbose);
  if (raw[MARK] === true) {
    // 旧版没有 attach，卸载时会无条件删掉两个标记。等它恢复原方法后再接管。
    const legacy = raw[STATUS];
    if (legacy?.installed) ctx?.effect?.(() => {
      let stopped = false, timer, delay = 25;
      const resume = () => {
        if (stopped) return;
        try {
          if (raw[STATUS] === legacy && raw[MARK] === true) {
            timer = setTimeout(resume, delay);
            timer.unref?.();
            delay = Math.min(delay * 2, 1000);
            return;
          }
          installPresetAliases(ctx, raw, map, options);
        } catch (error) {
          console.warn('[preset-alias] 旧版卸载后接管失败', error);
        }
      };
      queueMicrotask(resume);
      return () => { stopped = true; clearTimeout(timer); };
    }, 'preset-alias-handoff');
    return { installed: false, reason: 'already-installed', aliases: 0 };
  }
  const candidatesOf = (id) => aliasCandidates(map, id, isDefinedSync);
  const defaultId = () => {
    try { const d = raw.defaultId; return typeof d === 'string' && d !== '' ? d : undefined; } catch (e) { return undefined; }
  };
  const wantedOf = (args) => (args.length > 0 && args[0] !== undefined ? args[0] : defaultId());
  let baseResolve = null;
  try { baseResolve = typeof raw.resolve === 'function' ? raw.resolve : null; } catch (e) { baseResolve = null; }

  const noted = new Set();
  const owners = new Set();
  let generation = 0;
  const SILENT_TOKEN = Symbol('preset-alias-silent-probe');
  const note = (from, to) => {
    if (noted.has(from)) return;
    noted.add(from);
    // #125 Desktop 会把 stderr 尾部拼到宿主退出错误中。兼容提示走与普通映射相同的 info 通道。
    const entry = map.aliases[from];
    try {
      if (entry?.rulesDiffer === true) {
        const why = typeof entry.note === 'string' && entry.note ? '（原规则：' + entry.note + '）' : '';
        const sinceHint = typeof entry.since === 'string' && entry.since ? entry.since + ' 或更早版本' : '旧版本';
        console.info('[preset-alias] ' + from + ' 的规则与 ' + to + ' 不同' + why + '，该会话现在按 ' + to + ' 的规则运行。'
          + '如需原规则，可用 ' + sinceHint + '打开旧会话，或按当前语法自建同规则的预设。');
      } else if (verbose) {
        console.info('[preset-alias] ' + from + ' -> ' + to + '（旧会话继续可用）');
      }
    } catch (e) {}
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
  // 部分宿主的定义未标 broken，直到 retain/mount 才抛 invalid。投影沿用真正成功的
  // 候选。每次调用仍从主目标试起，主目标恢复或定义重载后不沿用旧回退。
  const resolved = new Map();
  let mounted = new WeakMap();
  const definition = id => {
    try { return raw.definitions?.get?.(id); } catch { return undefined; }
  };
  const beginChoice = (id, candidates, session) => {
    const scoped = session && typeof session === 'object';
    const choices = scoped ? mounted : resolved;
    const key = scoped ? session : id;
    const records = candidates.map(key => {
      const record = definition(key);
      return { key, record, broken: isBrokenResolve('resolve', record) };
    });
    // 以发起次序为准。旧挂载迟到的成功回调不能覆盖同一会话更新的选择。
    const choice = { id, records };
    choices.set(key, choice);
    return (target, owner) => {
      if (choices.get(key) !== choice) return;
      choice.target = target;
      // 一个会话对象可跨 Agent 生命周期复用。旧 Agent 的释放也不能清掉后一次重挂。
      try {
        const scope = typeof owner?.effect === 'function' ? owner : owner?.ctx;
        scope?.effect?.(() => () => {
          if (choices.get(key) === choice) choices.delete(key);
        }, 'preset-alias.binding');
      } catch { /* 旧宿主没有可挂接的 Agent 生命周期。 */ }
    };
  };
  // 「先按原 id 调，只有 not-found 才按 target → fallback 重试」：同步走同步、异步走异步，绝不改变返回形态。
  // 当 target 在旧版 DSH 上不可用（not-found / agent-preset/invalid / resolve().broken）且配置了 fallback 时自动回落。
  const wrapRetry = (original, kind, methodName) => function (...args) {
    const isSilentProbe = args.length > 0 && args[args.length - 1] === SILENT_TOKEN;
    const callArgs = isSilentProbe ? args.slice(0, -1) : args;
    const wanted = kind === 'id2' ? (callArgs.length > 1 ? callArgs[1] : undefined) : wantedOf(callArgs);
    const cands = candidatesOf(wanted);
    const epoch = generation;
    if (!cands.length || isDefinedSync(wanted) === true) return original.apply(this, callArgs);
    const remember = !isSilentProbe && methodName !== 'read' && methodName !== 'readDocument'
      ? beginChoice(wanted, cands) : null;
    const withId = (target) => { const a = callArgs.slice(); a[kind === 'id2' ? 1 : 0] = target; return a; };
    let asyncCall = false;
    const tryCandidate = (idx) => {
      const target = cands[idx];
      const hasNext = idx + 1 < cands.length;
      const finish = (res) => {
        if (hasNext && isBrokenResolve(methodName, res)) return tryCandidate(idx + 1);
        if (!isSilentProbe && epoch === generation && !isBrokenResolve(methodName, res)) {
          remember?.(target);
          note(wanted, target);
        }
        return res;
      };
      const invoke = () => {
        let res;
        try {
          res = original.apply(this, withId(target));
        } catch (error) {
          if (hasNext && isUnavailable(error)) return tryCandidate(idx + 1);
          throw error;
        }
        if (!isPromise(res)) return finish(res);
        return res.then(finish, (error) => {
          if (hasNext && isUnavailable(error)) return tryCandidate(idx + 1);
          throw error;
        });
      };
      // 文档可能在预设启动失败后仍可读。别名先确认候选能解析，再读取对应声明。
      // 同名自定义定义仍由下方首次原样调用优先处理。
      if (hasNext && baseResolve && (methodName === 'readDocument' || methodName === 'read')) {
        let resolved;
        try { resolved = baseResolve.call(raw, target); }
        catch (error) { if (isUnavailable(error)) return tryCandidate(idx + 1); throw error; }
        if (isPromise(resolved)) {
          // read() 可能是同步入口，不把它改成 Promise。
          if (asyncCall) {
            return resolved.then(v => isBrokenResolve('resolve', v) ? tryCandidate(idx + 1) : invoke(),
              error => { if (isUnavailable(error)) return tryCandidate(idx + 1); throw error; });
          }
          resolved.catch(() => {});
        } else if (isBrokenResolve('resolve', resolved)) return tryCandidate(idx + 1);
      }
      return invoke();
    };
    let result;
    try {
      result = original.apply(this, callArgs);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      return tryCandidate(0);
    }
    if (!isPromise(result)) return result;
    asyncCall = true;
    return result.catch((error) => {
      if (!isNotFound(error)) throw error;
      return tryCandidate(0);
    });
  };
  // 仅当 id 确实未定义时才替换为 target（不可用时自动回落 fallback），避免劫持用户同名自定义预设
  const wrapMount = (original) => function (...args) {
    const rawId = args.length > 1 ? args[1] : undefined;
    const id = rawId !== undefined ? rawId : defaultId();
    const cands = candidatesOf(id);
    const epoch = generation;
    let session;
    try { session = unwrapCordis(args[0]?.session ?? args[0]?.agent?.session); } catch { /* 无会话的挂载上下文 */ }
    if (session && typeof session === 'object') mounted.delete(session);
    if (cands.length === 0) return original.apply(this, args);
    resolved.delete(id);
    const known = isDefinedSync(id);
    if (known === true) return original.apply(this, args);
    const remember = beginChoice(id, cands, session);
    const runCandidates = (idx) => {
      const target = cands[idx];
      const hasNext = idx + 1 < cands.length;
      const nextArgs = args.slice();
      nextArgs[1] = target;
      let res;
      try {
        res = original.apply(this, nextArgs);
      } catch (error) {
        if (hasNext && isUnavailable(error)) return runCandidates(idx + 1);
        throw error;
      }
      const finish = value => {
        if (epoch === generation) {
          remember(target, args[0]);
          note(id, target);
        }
        return value;
      };
      if (!isPromise(res)) return finish(res);
      return res.then(finish, (error) => {
        if (hasNext && isUnavailable(error)) return runCandidates(idx + 1);
        throw error;
      });
    };
    if (known === false) return runCandidates(0);
    // definitions 拿不到：用未打补丁的 resolve 探一次，形态与原函数保持一致
    if (baseResolve === null) return original.apply(this, args);   // 无从判定 → 不乱动
    let probe;
    try { probe = baseResolve.call(raw, id); } catch (error) { if (isNotFound(error)) return runCandidates(0); return original.apply(this, args); }
    if (isPromise(probe)) {
      return probe.then(() => original.apply(this, args),
        (error) => (isNotFound(error) ? runCandidates(0) : original.apply(this, args)));
    }
    return original.apply(this, args);
  };
  for (const name of ['resolve', 'retain', 'acquireScope']) {
    patch(name, (original) => wrapRetry(original, 'id1', name));
  }
  for (const name of ['readDocument', 'read']) {
    patch(name, (original) => wrapRetry(original, 'id1', name));
  }
  for (const name of ['mount', 'select', 'recompose']) {
    patch(name, (original) => wrapMount(original));
  }
  // #147 下游按会话投影选择已挂载的服务。每次查询当前注册表，保留原始会话与同名自定义预设。
  const projectPreset = (id, session) => {
    if (typeof id !== 'string' || isDefinedSync(id) !== false) return id;
    const candidates = candidatesOf(id);
    const binding = mounted.get(unwrapCordis(session));
    const choice = binding?.id === id ? binding : resolved.get(id);
    if (choice?.target && isDefinedSync(choice.target) === true && choice.records.length === candidates.length &&
        choice.records.every(({ key, record, broken }, i) => candidates[i] === key &&
          definition(key) === record && isBrokenResolve('resolve', record) === broken) &&
        !isBrokenResolve('resolve', definition(choice.target))) return choice.target;
    for (const target of candidates) {
      if (isDefinedSync(target) !== true) continue;
      try {
        if (!isBrokenResolve('resolve', raw.definitions.get?.(target))) return target;
      } catch { return id; }
    }
    return id;
  };
  patch('presetForSession', original => function (...args) {
    const result = original.apply(this, args);
    const project = id => projectPreset(id, args[0]);
    return isPromise(result) ? result.then(project) : project(result);
  });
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
  function activate(owner) {
    const current = ++generation;
    map = owner.map;
    verbose = owner.verbose;
    noted.clear();
    resolved.clear();
    mounted = new WeakMap();
    status.aliases = Object.keys(map.aliases).length;
    status.selfCheck = 'pending';
    const ctx = owner.ctx;
    // 安装后按不同目标各静默自检一次解析（在 loader 就绪后跳过用户已自定义的同名预设，允许目标回落至 fallback）
    const aliasKeys = Object.keys(map.aliases);
    if (aliasKeys.length === 0) {
      status.selfCheck = 'ok';
    } else if (typeof raw.resolve === 'function') {
      const waitLoader = () => {
        try {
          const loader = ctx && typeof ctx.get === 'function' ? ctx.get('loader') : undefined;
          if (loader && typeof loader.await === 'function') return Promise.resolve(loader.await()).catch(() => {});
        } catch (e) {}
        return Promise.resolve();
      };
      Promise.resolve().then(waitLoader).then(async () => {
        if (generation !== current) return;
        const probesByTarget = new Map();
        for (const k of aliasKeys) {
          if (isDefinedSync(k) === true) continue;
          const cands = candidatesOf(k);
          if (cands.length === 0) continue;
          const key = cands.join('->');
          const prev = probesByTarget.get(key);
          if (prev === undefined || (map.aliases[prev]?.rulesDiffer === true && map.aliases[k]?.rulesDiffer === false)) {
            probesByTarget.set(key, k);
          }
        }
        const probes = [...probesByTarget.values()];
        for (const probe of probes) {
          if (generation !== current) return;
          const allowed = candidatesOf(probe);
          try {
            const result = await raw.resolve(probe, SILENT_TOKEN);
            if (generation !== current) return;
            if (isBrokenResolve('resolve', result)) {
              status.selfCheck = 'broken';
              try { console.warn('[preset-alias] 自检失败：resolve("' + probe + '") 返回损坏预设（' + String(result.broken) + '）—— 旧会话可能打不开'); } catch (e) {}
              return;
            }
            const got = idOf(result);
            if (!allowed.includes(got)) {
              status.selfCheck = 'mismatch';
              try { console.warn('[preset-alias] 自检失败：resolve("' + probe + '") 返回 ' + String(got) + '，不是 ' + allowed.join(' / ') + ' —— 旧会话可能打不开'); } catch (e) {}
              return;
            }
          } catch (error) {
            if (generation !== current) return;
            status.selfCheck = 'failed';
            try { console.warn('[preset-alias] 自检失败：resolve("' + probe + '") 抛错（' + String(error && error.message ? error.message : error) + '）—— 旧会话将打不开'); } catch (e) {}
            return;
          }
        }
        if (generation === current) status.selfCheck = 'ok';
      });
    }
  }

  function attach(ctx, map, verbose) {
    const owner = { ctx, map, verbose };
    owners.add(owner);
    activate(owner);
    const release = () => {
      const active = [...owners].at(-1);
      if (!owners.delete(owner) || active !== owner) return;
      if (owners.size) return activate([...owners].at(-1));
      generation++;
      resolved.clear();
      mounted = new WeakMap();
      for (const [name, ownDesc, replacement] of restored) {
        try {
          if (raw[name] === replacement) {
            if (ownDesc !== undefined) Object.defineProperty(raw, name, ownDesc);
            else delete raw[name];
          }
        } catch (e) {}
      }
      if (raw[STATUS] === status) {
        try { delete raw[MARK]; } catch (e) {}
        try { delete raw[STATUS]; } catch (e) {}
      }
      status.installed = false;
    };
    try { ctx?.effect?.(() => release, 'preset-alias'); } catch (e) {}
    return status;
  }
  Object.defineProperty(status, ATTACH, { value: attach });
  return attach(ctx, map, verbose);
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
