// 预设级自适应混合工具根注册表（V37-Adaptive，v3.5 与 v3.5 balance 共用）：
// - 当作用域同时可见 cua_run_code 与 skill 时：顶层暴露 run_code、skill、cua_run_code（J* 布局），内层隐藏它们；
// - 当 cua_run_code 不可用（CLI / Web / 禁用 Computer Use / restrict deny）时：自动退回纯 PTC（仅顶层 run_code，
//   skill 留在 SDK 内可折叠调用，注入标准 PTC_ONLY 说明），与纯编程体验完全一致。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { instruction, ptcOnlyInstruction } from './hybrid-text.js?api=2';

// 0.2 没有独立的 PTC 注册表。交给该代宿主自带的工具展示插件，保留现役预设的规则和压缩阈值。
// 只对缺少可选模块降级，模块内部加载错误仍交给宿主诊断。
const registry = await import('@deepseek-ai/dsh-tool-registry-ptc').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes("'@deepseek-ai/dsh-tool-registry-ptc'")) return null;
  throw error;
});
const PtcToolRegistry = registry?.PtcToolRegistry;
const NativeToolRegistry = PtcToolRegistry ? (await import('@deepseek-ai/dsh-tools/pipeline')).NativeToolRegistry : null;
const scopeMod = PtcToolRegistry
  ? await import('@deepseek-ai/dsh-scope').catch(error => {
      if (error.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes("'@deepseek-ai/dsh-scope'")) return null;
      throw error;
    })
  : null;
const defaultScopeOf = typeof scopeMod?.scopeOf === 'function' ? scopeMod.scopeOf : undefined;
const legacy = PtcToolRegistry && NativeToolRegistry ? null : await import('@deepseek-ai/dsh-agent-tool-presentation');

export const name = 'dsh-flash-presets/hybrid';
export const inject = legacy ? legacy.inject : ['tools', 'systemPrompt', 'ptcRuntime'];

const hostRegistryCache = new Map();
const hostRegistryInflight = new Map();
let warnedShadow = false;

// 与 Node ESM 默认解析及 dsh-app-boot canonicalPath 保持一致：仅解符号链接（fs.realpathSync），
// 不调用 realpathSync.native 展开 Windows 8.3 短路径（如 RUNNER~1），避免与宿主 ESM 模块缓存键分叉。
function canonicalModulePath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

// 目录归属判定需要把 Windows 8.3 短路径与长路径归为同一目录，故使用 realpathSync.native。
function canonicalDirPath(file) {
  try {
    return typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(file)
      : fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

function isInsideDir(file, dir) {
  if (!dir || typeof dir !== 'string') return false;
  const norm = p => (process.platform === 'win32' ? p.toLowerCase() : p);
  const f = norm(canonicalDirPath(file));
  const d = norm(canonicalDirPath(dir));
  const prefix = d.endsWith(path.sep) ? d : d + path.sep;
  return f === d || f.startsWith(prefix);
}

function selectExportTarget(target) {
  if (typeof target === 'string') return target;
  if (Array.isArray(target)) {
    for (const item of target) {
      const picked = selectExportTarget(item);
      if (picked) return picked;
    }
    return null;
  }
  if (target && typeof target === 'object') {
    for (const cond of ['import', 'node', 'default']) {
      if (Object.hasOwn(target, cond)) {
        const picked = selectExportTarget(target[cond]);
        if (picked) return picked;
      }
    }
  }
  return null;
}

function resolvePackageEntry(pkgDir, subpath) {
  if (!pkgDir || typeof pkgDir !== 'string') return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    let rel = null;
    if (manifest.exports !== undefined) {
      if (typeof manifest.exports === 'string' || Array.isArray(manifest.exports)) {
        if (subpath === '.') rel = selectExportTarget(manifest.exports);
      } else if (manifest.exports && typeof manifest.exports === 'object') {
        const keys = Object.keys(manifest.exports);
        const hasSubpaths = keys.some(k => k === '.' || k.startsWith('./'));
        if (hasSubpaths) {
          if (Object.hasOwn(manifest.exports, subpath)) rel = selectExportTarget(manifest.exports[subpath]);
        } else if (subpath === '.') {
          rel = selectExportTarget(manifest.exports);
        }
      }
    }
    if (!rel && subpath === '.' && typeof manifest.main === 'string') rel = manifest.main;
    if (!rel) return null;
    const candidate = path.resolve(pkgDir, rel);
    return fs.existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function getService(ctx, serviceName) {
  try {
    const direct = typeof ctx?.get === 'function' ? ctx.get(serviceName) : undefined;
    if (direct !== undefined) return direct;
  } catch {}
  try {
    const root = ctx?.root;
    if (root && root !== ctx && typeof root.get === 'function') return root.get(serviceName);
  } catch {}
  return undefined;
}

// #186：当 profile 的 node_modules 存在局部 @deepseek-ai/dsh-tool-registry-ptc / dsh-ptc-runtime 副本时，
// 模块顶层裸 import 会命中 profile 局部副本而非 DSH 安装副本，导致 PtcToolRegistry 构造的
// PtcInspectableValue / PtcImage 在宿主 dsh-ptc-runtime-node 中 instanceof 失配，从而所有 PTC 工具调用报
// "binding resolution must be lossless JSON"。此处优先按宿主 installation 作用域解析同源实例。
function resolveInstallationUrl(ctx, pkgName, subpath = '.') {
  const specifier = subpath === '.' ? pkgName : `${pkgName}/${subpath.replace(/^\.\//, '')}`;
  const pluginPackages = getService(ctx, 'pluginPackages');
  const profileContext = getService(ctx, 'profileContext');
  const profileDir = typeof profileContext?.dir === 'string'
    ? profileContext.dir
    : typeof pluginPackages?.resolution?.profileDir === 'string'
      ? pluginPackages.resolution.profileDir
      : undefined;
  const profilesDir = typeof pluginPackages?.resolution?.profilesDir === 'string'
    ? pluginPackages.resolution.profilesDir
    : undefined;
  const isShadowed = file => isInsideDir(file, profileDir) || isInsideDir(file, profilesDir);

  const entries = pluginPackages?.resolution?.entries;
  if (Array.isArray(entries)) {
    const entry = entries.find(e => e?.name === pkgName && e?.scope === 'installation');
    if (entry) {
      const fromDir = resolvePackageEntry(entry.packageDir, subpath);
      if (fromDir && !isShadowed(fromDir)) return pathToFileURL(canonicalModulePath(fromDir)).href;
      if (typeof entry.declarer === 'string') {
        try {
          const fromDeclarer = createRequire(entry.declarer).resolve(specifier);
          if (!isShadowed(fromDeclarer)) return pathToFileURL(canonicalModulePath(fromDeclarer)).href;
        } catch {}
      }
    }
  }

  if (profileDir && typeof pluginPackages?.packageOf === 'function') {
    try {
      const parentUrl = pathToFileURL(profileDir.endsWith(path.sep) ? profileDir : profileDir + path.sep).href;
      const pkg = pluginPackages.packageOf(pkgName, parentUrl);
      if (pkg?.dir && !isShadowed(pkg.dir)) {
        const fromDir = resolvePackageEntry(pkg.dir, subpath);
        if (fromDir && !isShadowed(fromDir)) return pathToFileURL(canonicalModulePath(fromDir)).href;
      }
    } catch {}
  }

  const installAnchor = typeof profileContext?.installAnchor === 'string' ? profileContext.installAnchor : undefined;
  if (installAnchor) {
    try {
      const fromAnchor = createRequire(installAnchor).resolve(specifier);
      if (!isShadowed(fromAnchor)) return pathToFileURL(canonicalModulePath(fromAnchor)).href;
    } catch {}
  }

  return null;
}

function isDisposed(ctx) {
  const fiber = ctx?.fiber;
  return !!fiber && (fiber.isDisposed === true || fiber.isLive === false || fiber.uid === null || fiber.state === 4 || fiber.state === 5);
}

// Cordis 并行启动同一预设里的插件。先读该预设声明，避免在显式行尚未启动或被禁用时抢先挂载。
// 只沿当前 Loader 树里的分组查找，不读取其他预设或宿主默认预设的工具行。
const groupPlugins = new Set(['cordis:group', '@cordisjs/group', '@deepseek-ai/cordis-plugin-group']);
function declaresCua(rows, seen = new Set()) {
  if (!Array.isArray(rows) || seen.has(rows)) return false;
  seen.add(rows);
  return rows.some(row => row?.name === '@deepseek-ai/dsh-tool-cua' ||
    ((row?.group === true || groupPlugins.has(row?.name)) && declaresCua(row.config, seen)));
}

function mountHybrid(ctx, config, HostPtcToolRegistry, HostNativeToolRegistry, hostScopeOf = defaultScopeOf) {
  const ptcConfig = config && typeof config === 'object' ? config : {};
  const ptc = new HostPtcToolRegistry(ctx, {
    name: 'run_code', host: 'bound', config: ptcConfig,
  });
  const entries = new HostNativeToolRegistry();
  // setRoot 将宿主按 scope 应用 restrict 后的 registrations 注入 include。
  // 在根注册表内部回调 ctx.tools.get(All) 会递归进入自身。
  const hasCua = scope => !!(entries.get('cua_run_code', scope) && entries.get('skill', scope));
  // 仅当 cua_run_code 存在时隐藏内层 cua / cua_run_code，避免在 dsh-cua 原始工具模式下把 tools.cua 吞掉
  const isHiddenInPtc = (n, scope) =>
    n === 'cua_run_code'
    || (n === 'cua' && !!entries.get('cua_run_code', scope))
    || (n === 'skill' && hasCua(scope));

  const sdkEntries = {
    get: (n, scope) => isHiddenInPtc(n, scope) ? undefined : entries.get(n, scope),
    getAll: scope => entries.getAll(scope).filter(t => !isHiddenInPtc(t.name, scope)),
  };
  ptc.include(sdkEntries);

  function get(n, scope) {
    if (n === 'run_code') return scope === undefined ? ptc.get(n) : ptc.get(n, scope);
    if ((n === 'skill' || n === 'cua_run_code') && hasCua(scope)) return entries.get(n, scope);
    // #146 团队插件通过 get 预检工具是否可达。沿用同一作用域的 SDK 可见性，
    // 顶层声明仍由 getAll 决定，不查询未过滤的全局注册表。
    return sdkEntries.get(n, scope);
  }

  // 四个注册表入口只走混合逻辑（使用无原型 target 避免 Object.prototype 遮蔽 ptc）。
  // 其余 PTC 成员（含 declaredBy、bindings、renderSdk、原型与 Symbol）在原实例上读取并绑定，
  // 解构调用与 instanceof / constructor 检查均保持与原 PtcToolRegistry 契约一致。
  const boundMethods = new WeakMap();
  const overrides = Object.assign(Object.create(null), {
    get,
    register: t => entries.register(t),
    include: r => entries.include(r),
    getAll: scope => {
      const base = scope === undefined ? ptc.getAll() : ptc.getAll(scope);
      return hasCua(scope)
        ? [...base, entries.get('skill', scope), entries.get('cua_run_code', scope)].filter(Boolean)
        : [...base];
    },
  });
  const root = new Proxy(overrides, {
    getPrototypeOf: () => Reflect.getPrototypeOf(ptc),
    has: (target, key) => Object.hasOwn(target, key) || key in ptc,
    get(target, key) {
      if (Object.hasOwn(target, key)) return target[key];
      const value = Reflect.get(ptc, key, ptc);
      if (key === 'constructor' || typeof value !== 'function') return value;
      if (!boundMethods.has(value)) boundMethods.set(value, value.bind(ptc));
      return boundMethods.get(value);
    },
  });

  function ptcDeclarations(toolStep) {
    const declarations = toolStep?.declarations;
    return Array.isArray(declarations) && declarations.length > 0 && ptc.declaredBy(toolStep)
      ? declarations : undefined;
  }

  ctx.effect(function* () {
    yield ctx.tools.setRoot(root);
    // DSH 0.4.1-alpha.1 起 dsh-cua 不再自动向组合预设挂载 cua_run_code，改由预设消费 `cuaTools` 服务。
    // 用户自定义的工具行（包括 disabled: true）以及同作用域内已注册的工具均优先。
    const group = ctx.fiber?.entry?.parent;
    if (typeof ctx.inject === 'function' && !declaresCua(group?.tree?.root?.data ?? group?.data)) {
      const cuaFork = ctx.inject(['cuaTools'], (cuaScope) => {
        if (typeof cuaScope?.cuaTools?.mount !== 'function') return;
        const scopeKey = typeof hostScopeOf === 'function' ? hostScopeOf(cuaScope) : undefined;
        if (entries.get('cua_run_code', scopeKey) || entries.get('cua', scopeKey)) return;
        cuaScope.cuaTools.mount(cuaScope, 'cua_run_code');
      });
      if (typeof cuaFork === 'function') yield cuaFork;
      else if (typeof cuaFork?.dispose === 'function') yield () => cuaFork.dispose();
    }
    yield ctx.systemPrompt.section({
      name: 'tools:hybrid',
      order: ctx.systemPrompt.getSectionOrder('PTC_ONLY'),
      interpolate: false,
      text: ({ toolStep }) => {
        const declarations = ptcDeclarations(toolStep);
        if (!declarations) return '';
        if (declarations.length === 1 && declarations[0].name === 'run_code') return ptcOnlyInstruction;
        const hasDirectCua = declarations.some(d => d.name === 'cua_run_code');
        const hasDirectSkill = declarations.some(d => d.name === 'skill');
        return hasDirectCua && hasDirectSkill ? instruction : '';
      },
    });
    yield ctx.systemPrompt.section({
      name: 'tools:sdk',
      order: ctx.systemPrompt.getSectionOrder('TOOLS_SDK'),
      interpolate: false,
      text: ({ toolStep }) => ptcDeclarations(toolStep) ? ptc.renderSdk(toolStep) : '',
    });
  }, 'flash-presets: hybrid tools');
}

// 必须用非构造函数（箭头函数或 async function），否则 Cordis 4 会走 `new apply()` 分支
// 并丢弃返回的 Promise（参见 cordis isConstructor / Fiber._runner.execute）。
export const apply = (ctx, config) => {
  if (isDisposed(ctx)) return;
  if (legacy) return legacy.apply(ctx, { mode: 'ptc' });
  const ptcUrl = resolveInstallationUrl(ctx, '@deepseek-ai/dsh-tool-registry-ptc', '.');
  const pipelineUrl = resolveInstallationUrl(ctx, '@deepseek-ai/dsh-tools', './pipeline');
  const scopeUrl = resolveInstallationUrl(ctx, '@deepseek-ai/dsh-scope', '.');
  if (!ptcUrl && !pipelineUrl && !scopeUrl) {
    return mountHybrid(ctx, config, PtcToolRegistry, NativeToolRegistry, defaultScopeOf);
  }
  const cacheKey = `${ptcUrl ?? ''}\0${pipelineUrl ?? ''}\0${scopeUrl ?? ''}`;
  const cached = hostRegistryCache.get(cacheKey);
  if (cached) {
    return mountHybrid(ctx, config, cached.PtcToolRegistry, cached.NativeToolRegistry, cached.scopeOf);
  }
  let loading = hostRegistryInflight.get(cacheKey);
  if (!loading) {
    loading = Promise.all([
      ptcUrl ? import(ptcUrl) : null,
      pipelineUrl ? import(pipelineUrl) : null,
      scopeUrl ? import(scopeUrl) : null,
    ]).then(([ptcMod, pipeMod, hostScopeMod]) => {
      // 已解析的宿主模块必须成功加载并提供对应构造器，否则混用 profile 副本会分裂注册表身份。
      const HostPtc = ptcUrl ? ptcMod.PtcToolRegistry : PtcToolRegistry;
      const HostNative = pipelineUrl ? pipeMod.NativeToolRegistry : NativeToolRegistry;
      const HostScopeOf = scopeUrl ? hostScopeMod.scopeOf : defaultScopeOf;
      if (scopeUrl && typeof HostScopeOf !== 'function') {
        throw new TypeError('[flash-presets/hybrid] 宿主 dsh-scope 未提供 scopeOf');
      }
      if (typeof HostPtc !== 'function' || typeof HostNative !== 'function') {
        throw new TypeError('[flash-presets/hybrid] 宿主未提供 PtcToolRegistry 或 NativeToolRegistry');
      }
      const resolved = { PtcToolRegistry: HostPtc, NativeToolRegistry: HostNative, scopeOf: HostScopeOf };
      hostRegistryCache.set(cacheKey, resolved);
      if (!warnedShadow && HostPtc !== PtcToolRegistry) {
        warnedShadow = true;
        ctx?.logger?.warn?.('[flash-presets/hybrid] 检测到 profile 局部 @deepseek-ai/dsh-tool-registry-ptc 副本遮蔽，已切换至 DSH 安装目录实例（建议运行 doctor 检查并清理冗余副本）');
      }
      return resolved;
    }).finally(() => {
      hostRegistryInflight.delete(cacheKey);
    });
    hostRegistryInflight.set(cacheKey, loading);
  }
  return loading.then(({ PtcToolRegistry: HostPtc, NativeToolRegistry: HostNative, scopeOf: HostScopeOf }) => {
    if (isDisposed(ctx)) return;
    return mountHybrid(ctx, config, HostPtc, HostNative, HostScopeOf);
  });
}

export default { name, inject, apply };
