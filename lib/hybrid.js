// 预设级自适应混合工具根注册表（V37-Adaptive，v3.5 与 v3.5 balance 共用）：
// - 当作用域同时可见 cua_run_code 与 skill 时：顶层暴露 run_code、skill、cua_run_code（J* 布局），内层隐藏它们；
// - 当 cua_run_code 不可用（CLI / Web / 禁用 Computer Use / restrict deny）时：自动退回纯 PTC（仅顶层 run_code，
//   skill 留在 SDK 内可折叠调用，注入标准 PTC_ONLY 说明），与纯编程体验完全一致。
import { instruction, ptcOnlyInstruction } from './hybrid-text.js?api=2';

// 0.2 没有独立的 PTC 注册表。交给该代宿主自带的工具展示插件，保留现役预设的规则和压缩阈值。
// 只对缺少可选模块降级，模块内部加载错误仍交给宿主诊断。
const registry = await import('@deepseek-ai/dsh-tool-registry-ptc').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes("'@deepseek-ai/dsh-tool-registry-ptc'")) return null;
  throw error;
});
const PtcToolRegistry = registry?.PtcToolRegistry;
const NativeToolRegistry = PtcToolRegistry ? (await import('@deepseek-ai/dsh-tools/pipeline')).NativeToolRegistry : null;
const legacy = PtcToolRegistry && NativeToolRegistry ? null : await import('@deepseek-ai/dsh-agent-tool-presentation');

export const name = 'dsh-flash-presets/hybrid';
export const inject = legacy ? legacy.inject : ['tools', 'systemPrompt', 'ptcRuntime'];

export function apply(ctx, config) {
  if (legacy) return legacy.apply(ctx, { mode: 'ptc' });
  const ptcConfig = config && typeof config === 'object' ? config : {};
  const ptc = new PtcToolRegistry(ctx, {
    name: 'run_code', host: 'bound', config: ptcConfig,
  });
  const entries = new NativeToolRegistry();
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

export default { name, inject, apply };
