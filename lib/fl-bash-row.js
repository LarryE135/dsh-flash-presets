// fl-bash 独立组件行（id: fl-bash）：随包加载 ./fl-bash.js 与 vendor/win32-x64/flash-sh.exe。
// 默认开启（仅在 Windows x64 注册工具）；优先级：DSH_FL_BASH（兼容 DSH_FLASH_SH）> config.enabled > 默认 true。
import { collectRowOverrides, deepMerge, omitMatchingPaths, readUserPatches, stripJsExpr } from './row-overrides.js?api=4';

const TAG = '[fl-bash]';
export const ROW_ID = 'fl-bash';
export const FL_BASH_PACKAGE = './fl-bash.js?api=12';
export const ROW_DEFAULTS = Object.freeze({ enabled: true });

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function say(level, message) { try { console[level](TAG + ' ' + message); } catch (error) {} }
function errText(error) { return String((error && error.message) || error).split('\n')[0]; }

export function envFlag(env, suffix = '') {
  const v = env['DSH_FL_BASH' + suffix];
  return v !== undefined && v !== '' ? v : env['DSH_FLASH_SH' + suffix];
}

// 进程内协调意图键（pending -> loading | none），防止与独立 fl-bash 启动竞态双注册；Symbol 名兼容 0.1.x。
export const INTENT_KEY = Symbol.for('dsh-flash-sh/presets-intent@1');
export function setIntent(state) {
  let o = globalThis[INTENT_KEY];
  if (!o || typeof o !== 'object' || !(o.listeners instanceof Set)) {
    o = { state: undefined, at: undefined, listeners: new Set() };
    globalThis[INTENT_KEY] = o;
  }
  o.state = state;
  o.at = Date.now();
  for (const fn of [...o.listeners]) { try { fn(state); } catch (error) {} }
}

let importedConfig;
try {
  const m = await import(FL_BASH_PACKAGE);
  const mod = m.default !== undefined && m.Config === undefined ? m.default : m;
  if (mod && mod.Config) importedConfig = mod.Config;
} catch (error) {
  importedConfig = undefined;
}
export const ROW_ENABLED_DESCRIPTION = '总开关（本组件默认开；只在 Windows x64 上注册工具）；也可用环境变量 DSH_FL_BASH=1 / 0 覆盖（旧名 DSH_FLASH_SH 仍认）';

export function withRowDefault(input) {
  if (input === undefined || input === null) return { enabled: ROW_DEFAULTS.enabled };
  if (!isObj(input)) return input;
  return input.enabled === undefined || input.enabled === null ? { ...input, enabled: ROW_DEFAULTS.enabled } : input;
}

// 覆盖 fl-bash 默认的 enabled=false，使本行 Config schema 默认 enabled=true
async function buildRowConfig(base) {
  if (!base) return undefined;
  if (base.type === 'object' && isObj(base.dict) && base.dict.enabled) {
    try {
      const m = await import('@deepseek-ai/schemastery');
      const Schema = m.default ?? m;
      if (typeof Schema.object === 'function') {
        return Schema.object({ ...base.dict, enabled: Schema.boolean().default(ROW_DEFAULTS.enabled).description(ROW_ENABLED_DESCRIPTION) });
      }
    } catch (error) { /* 退回下面的包装 */ }
  }
  const std = base['~standard'];
  if (std && typeof std.validate === 'function') {
    return Object.freeze({ '~standard': Object.freeze({ version: 1, vendor: 'dsh-flash-presets', validate: (input) => std.validate(withRowDefault(input)) }) });
  }
  return base;
}
export const Config = await buildRowConfig(importedConfig);

let loader = () => import(FL_BASH_PACKAGE);
export function _setLoader(fn) { loader = typeof fn === 'function' ? fn : () => import(FL_BASH_PACKAGE); }

export function plan(cfg, env = process.env, platform = process.platform, arch = process.arch) {
  const c = isObj(cfg) ? cfg : {};
  const flag = envFlag(env);
  const on = flag === '1' ? true : flag === '0' ? false : c.enabled === true;
  if (!on) return { load: false, state: 'off' };
  const winx64 = platform === 'win32' && arch === 'x64';
  const devMode = c.allowNonWindows === true || envFlag(env, '_ANY_PLATFORM') === '1';
  if (!winx64 && !devMode) {
    return { load: false, state: 'skipped: ' + platform + '-' + arch, log: 'fl-bash 已启用，但 fl_bash 只在 Windows x64 上可用（本机 ' + platform + '-' + arch + '）；跳过，不加载 fl-bash。' };
  }
  return { load: true, state: 'loading' };
}

export function validate(m, cfg) {
  try {
    const std = m && m.Config && m.Config['~standard'];
    if (!std || typeof std.validate !== 'function') return [];
    const r = std.validate(cfg);
    if (!r || typeof r.then === 'function' || !Array.isArray(r.issues)) return [];
    return r.issues.map((i) => String((i && i.message) || i));
  } catch (error) {
    return [];
  }
}

// 优先级：id: fl-bash 显式配置 > flash-presets.config.flashSh > 旧行 flash-sh > ROW_DEFAULTS
export function effective(received, patches) {
  const legacyFound = [];
  let legacy = {};
  let own;
  if (Array.isArray(patches)) {
    const c = collectRowOverrides(patches);
    if (isObj(c.legacy.flashSh)) { legacy = deepMerge(legacy, c.legacy.flashSh); legacyFound.push(...c.found.filter((x) => x.key === 'flashSh').map((x) => x.id + '（' + x.fields.join(', ') + '）')); }
    if (isObj(c.own.flashSh)) { legacy = deepMerge(legacy, c.own.flashSh); legacyFound.push('flash-presets 的 config.flashSh（' + Object.keys(c.own.flashSh).join(', ') + '）'); }
    for (const item of patches) {
      if (!isObj(item) || item.insert !== undefined || item.id !== ROW_ID || (item.name && item.name !== name)) continue;
      if (Object.hasOwn(item, 'config')) own = isObj(item.config) ? deepMerge(item.config) : {};
    }
  }
  const hasOwnKeys = own !== undefined && Object.keys(own).length > 0;
  const ownHasEnabled = own !== undefined && own.enabled !== undefined;
  const cleanLegacy = stripJsExpr(omitMatchingPaths(legacy, own));
  const cleanOwn = hasOwnKeys ? stripJsExpr(own) : {};
  // id: fl-bash 仅覆盖其它键（如 timeoutMs）而未显式写 enabled 时，Cordis 会把默认 enabled:true 塞进 received；
  // 此时必须保留旧行里的 enabled:false 与未被覆盖的旧配置，同时让 id: fl-bash 显式字段优先生效。
  const cfg = hasOwnKeys
    ? (ownHasEnabled ? deepMerge(ROW_DEFAULTS, received) : deepMerge(ROW_DEFAULTS, received, cleanLegacy, cleanOwn))
    : deepMerge(ROW_DEFAULTS, received, cleanLegacy);
  const found = hasOwnKeys && ownHasEnabled ? [] : legacyFound;
  const overridden = hasOwnKeys && ownHasEnabled ? legacyFound : [];
  return { cfg, found, overridden };
}

let lastState = null;
let currentOwner = null;
export function rowState() { return lastState; }

export const name = 'dsh-flash-presets/fl-bash';
export const inject = [];

export async function apply(ctx, config) {
  let disposed = false;
  let myState = null;
  const myOwner = Symbol('fl-bash-row');
  currentOwner = myOwner;
  const setOwnIntent = (state) => {
    if (currentOwner === myOwner) setIntent(state);
  };
  setOwnIntent('pending'); // await 前表态 pending，让独立行先等待
  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        disposed = true;
        if (myState !== null && lastState === myState) lastState = null;
        if (currentOwner === myOwner) {
          currentOwner = null;
          setIntent('none');
        }
      }, 'fl-bash intent');
    }
  } catch (error) {}
  const received = isObj(config) ? config : {};
  const read = await readUserPatches(ctx);
  if (disposed) return;
  if (!read.ok) say('warn', '没能读取 profile 补丁（' + read.reason + '），旧写法（flash-presets 的 config.flashSh / 行 id flash-sh）这次没有换算。');
  const { cfg, found, overridden } = effective(received, read.patches);
  for (const f of found) say('info', '沿用旧写法 ' + f + ' → 现在作用于 fl-bash 组件。建议改写到 id: ' + ROW_ID + ' 的 config 下。');
  for (const f of overridden) say('info', '检测到已失效的旧写法 ' + f + '（已被 id: ' + ROW_ID + ' 的配置覆盖，可安全清理）。');
  const st = { state: 'off', legacy: found };
  const patchReadFailed = read.fileErrors || (!read.ok && read.reason !== 'no-profile-context');
  if (patchReadFailed && envFlag(process.env) !== '1') {
    // 补丁文件读失败时 fail-closed，避免覆盖旧配置中的关闭开关
    st.state = 'patch-read-failed: ' + read.reason;
    say('warn', 'profile 补丁文件读取失败，为避免覆盖旧配置里的关闭开关，本次不启用 fl-bash（修复 cordis.patch.yml 或设 DSH_FL_BASH=1 后重试）。');
    setOwnIntent('none');
    myState = { ...st, effective: cfg };
    if (currentOwner === myOwner) lastState = myState;
    say('info', '组件 ' + ROW_ID + '｜' + st.state);
    return;
  }
  if (cfg.enabled !== undefined && typeof cfg.enabled !== 'boolean') {
    say('warn', 'fl-bash 的 config.enabled 应为布尔值（当前为 ' + JSON.stringify(cfg.enabled) + '），按关闭处理；请改 id: ' + ROW_ID + ' 的 config。');
  }
  const p = plan(cfg);
  st.state = p.state;
  if (p.log) say('info', p.log);
  if (p.load) {
    let mod;
    try { mod = await loader(); } catch (error) {
      st.state = 'unavailable: ' + errText(error);
      say('info', 'fl-bash 已启用，但加载不到 ' + FL_BASH_PACKAGE + '（包里的 lib/fl-bash.js 缺失？重装 dsh-flash-presets）：' + errText(error) + '；跳过。');
    }
    if (disposed) return;
    if (mod !== undefined) {
      const m = mod.default !== undefined && typeof mod.createPlugin !== 'function' && typeof mod.default.createPlugin === 'function' ? mod.default : mod;
      if (typeof m.createPlugin !== 'function') {
        st.state = 'unavailable: ' + FL_BASH_PACKAGE + ' 版本过旧（没有 createPlugin）';
        say('info', 'fl-bash 已启用，但已安装的版本过旧（没有 createPlugin）；跳过。');
      } else {
        // 预校验配置，避免 cordis 静默拒挂而本行误报 mounted
        const issues = validate(m, cfg);
        if (issues.length) {
          st.state = 'config-invalid: ' + issues.join('; ');
          say('warn', 'fl-bash 配置不合法，没有启用：' + issues.join('; ') + '。请改 id: ' + ROW_ID + ' 的 config。');
        } else {
          setOwnIntent('loading');
          try {
            ctx.plugin(m.createPlugin({ owner: 'dsh-flash-presets' }), cfg);
            st.state = 'mounted';
          } catch (error) {
            st.state = 'mount-failed: ' + errText(error);
            say('error', 'fl-bash 启动失败：' + errText(error));
          }
        }
      }
    }
  }
  if (disposed) return;
  if (st.state !== 'mounted') setOwnIntent('none');
  myState = { ...st, effective: cfg };
  if (currentOwner === myOwner) lastState = myState;
  say('info', '组件 ' + ROW_ID + '｜' + st.state + (found.length ? '｜旧写法 ' + found.length + ' 处' : ''));
}

export default Config === undefined ? { name, inject, apply } : { name, inject, Config, apply };
