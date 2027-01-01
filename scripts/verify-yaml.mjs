#!/usr/bin/env node
/**
 * YAML parse + value assertions for the Flash 精简 presets.
 *
 *   node scripts/verify-yaml.mjs                       # 校验仓库里的预设文件（默认）
 *   node scripts/verify-yaml.mjs <file.yml> [...]      # 校验指定文件，兼容旧托管块
 *   node scripts/verify-yaml.mjs <file.yml> --expect=id1,id2  # 安装后严格校验所选 ID
 *
 * Cross-platform (Windows / macOS / Linux): the script directory is resolved with
 * fileURLToPath — `new URL(import.meta.url).pathname` yields `/D:/...` on Windows.
 *
 * js-yaml is looked up in this order:
 *   1. $DSH_JS_YAML
 *   2. this repo's node_modules  (`npm i --no-save js-yaml@4`)
 *   3. next to a globally installed DSH (POSIX and Windows layouts)
 *   4. `npm root -g`
 *
 * `!!js <expr>` 是 DSH 加载器自己的标签（如 `!!js process.platform === 'win32'`），
 * 普通 YAML 解析器不认；这里先替换成字符串再解析，随后做结构与取值断言。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readItems } from './lib/patch-yaml.mjs';
import { stripBlock } from './lib/managed-block.mjs';
import { composedRows, presetDefinitions } from './lib/preset-profile.mjs';
import { resolvePlatformTags } from './platform-tags.mjs';
import { collectRowOverrides, effectiveConfig } from '../lib/row-overrides.js';
import { compactionExpression, resolveCompactionConfig } from '../lib/compaction-config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const require = createRequire(import.meta.url);

function loadYaml() {
  const tryRequire = spec => {
    try {
      return { mod: require(spec), from: spec };
    } catch {
      return null;
    }
  };

  if (process.env.DSH_JS_YAML) {
    const hit = tryRequire(process.env.DSH_JS_YAML);
    if (hit) return hit;
    console.log('DSH_JS_YAML 指向的 js-yaml 无法加载，继续按默认顺序查找：' + process.env.DSH_JS_YAML);
  }

  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const candidates = [
    path.join(repo, 'node_modules', 'js-yaml'),
    path.join(here, 'node_modules', 'js-yaml'),
    path.join(home, 'profiles', 'node_modules', 'js-yaml'),
    '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/js-yaml',
    '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/js-yaml',
  ];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', 'js-yaml'));
  }
  for (const c of candidates) {
    const hit = tryRequire(c);
    if (hit) return hit;
  }
  try {
    const isWin = process.platform === 'win32';
    const root = (isWin
      ? execFileSync('npm.cmd root -g', {
          encoding: 'utf8',
          shell: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        })
      : execFileSync('npm', ['root', '-g'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        })).trim();
    const hit = tryRequire(path.join(root, 'js-yaml'));
    if (hit) return hit;
  } catch { /* fallthrough */ }
  return null;
}

const found = loadYaml();
if (!found && process.argv.length === 2) {
  console.log('SKIP：未找到 js-yaml（npm i --no-save js-yaml@4，或用 DSH_JS_YAML=<路径> 指定）。');
  console.log('退出码 2 = 跳过，不等于通过。');
  process.exit(2);
}
const yaml = found?.mod;
console.log('平台: ' + process.platform + ' / node ' + process.versions.node);
console.log('YAML: ' + (found?.from ?? '内置块状解析器'));

const EXPECT = {
  'flash-lean-ptc-v3-5.patch.yml': {
    preset: 'flash-lean-ptc-v3-5', order: 27, rules: 13, ptcRow: true, hybridRow: true,
    thresholdRatio: 0.25, retainTokens: 20000,
  },
  'flash-lean-ptc-v3-5-balance.patch.yml': {
    preset: 'flash-lean-ptc-v3-5-balance', order: 30, rules: 4, ptcRow: true, hybridRow: true,
    thresholdRatio: 0.35, retainTokens: 20000,
  },
};
const BUNDLE_IDS = Object.values(EXPECT).map(exp => exp.preset);
const EXPECT_IDS = BUNDLE_IDS;

let failed = 0;
const check = (cond, msg) => {
  console.log((cond ? '  ✓ ' : '  ✖ ') + msg);
  if (!cond) failed++;
};
const load = file => parseYaml(fs.readFileSync(file, 'utf8'));
const jsTagSchema = yaml?.DEFAULT_SCHEMA.extend([
  new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: () => '__JS__' }),
]);
const parseYaml = text => yaml ? yaml.load(text, { schema: jsTagSchema }) : readItems(text, { allowEmpty: false });
// YAML 空字段解析为 null。新行、旧行与独立压缩设置都要遵守 Cordis 整段替换语义。
if (process.argv.length === 2) {
  const reset = collectRowOverrides(parseYaml(`
- id: flash-presets-core
  disabled: true
  config: {toolConcurrency: {enabled: true}}
- id: flash-presets
  config: {toolConcurrency: {enabled: true}}
- id: compaction-basic
  config: {thresholdRatio: 0.5}
- id: flash-presets-core
  config:
  disabled:
- id: flash-presets
  config:
- id: compaction-basic
  config:
`));
  check(effectiveConfig({}, reset).toolConcurrency.enabled === false && reset.compactionBasic === null,
    'YAML 空 config 和 disabled 清除早先的覆盖');
}
const evalJsTag = (expr, ctx, env, procExtra) => new Function('ctx', 'process', 'return (' + expr + ')')(ctx, { env, ...(procExtra || {}) });
const makeLoaderCtx = (compaction, basicCfg = undefined, opts = {}) => {
  const { disabled = false, useStore = true, subtreeBasic = { thresholdRatio: 0.11, retainTokens: 9999, auto: false } } = opts;
  const rootGroup = { kind: 'root' };
  const store = {};
  if (compaction !== undefined) store['flash-presets'] = { disabled, parent: rootGroup, options: { id: 'flash-presets', config: { compaction } } };
  if (basicCfg !== undefined) store['compaction-basic'] = { disabled: true, parent: rootGroup, options: { id: 'compaction-basic', config: basicCfg } };
  const subtreeEntry = { disabled: false, parent: { kind: 'preset-subtree' }, options: { id: 'compaction-basic', config: subtreeBasic } };
  const loader = useStore
    ? { root: rootGroup, store, entries: () => [...Object.values(store), subtreeEntry] }
    : { root: rootGroup, entries: () => [...Object.values(store), subtreeEntry] };
  // Web profile 可以由 include 挂载，根 store 不直接包含 profile 行。
  if (opts.include) loader.store = { include: { subtree: { store } } };
  return {
    get root() {
      if (opts.include) throw new Error('cannot get property "root" without inject');
      return { get: (name) => (name === 'loader' ? loader : undefined) };
    },
    get: (name) => name === 'loader' ? loader : name === 'profileContext' ? { runtimeVersion: opts.version } : undefined,
  };
};

// 预设里的行是嵌套的：`cordis:group` 行的 config 本身又是一串行（compaction / delegation 组）。
// 断言时先把它展平，再按 id 查找。
const flatten = rows => (rows || []).flatMap(r => {
  const kids = r && Array.isArray(r.config) ? flatten(r.config) : [];
  return [r, ...kids];
});

// 只约束随包补丁，不限制用户在 profile 里选择 per-call / 常驻 / vm-script。
function checkRuntimePolicy(doc, label) {
  const hasRuntime = value => value && typeof value === 'object'
    && (value.id === 'ptc-runtime' || Object.values(value).some(hasRuntime));
  check(Array.isArray(doc) && !hasRuntime(doc), label + '不插入或覆盖 ptc-runtime（跟随宿主与用户配置）');
}

function checkPatchFile(file, exp) {
  console.log('\n[' + path.relative(repo, file) + ']');
  let doc;
  try {
    doc = load(file);
  } catch (e) {
    check(false, 'YAML 解析: ' + String(e.message).split('\n')[0]);
    return;
  }
  check(Array.isArray(doc), '顶层是数组');
  const row = (doc || []).flatMap(e => (e && e.insert) || [])
    .find(r => String(r.name || '').includes('@deepseek-ai/dsh-agent-preset'));
  check(!!row, '含 @deepseek-ai/dsh-agent-preset 行');
  if (!row) return;

  const cfg = row.config || {};
  check(cfg.id === exp.preset, 'config.id = ' + cfg.id + '（期望 ' + exp.preset + '）');
  check(cfg.order === exp.order, 'order = ' + cfg.order + '（期望 ' + exp.order + '）');
  check(String(row.id || '').startsWith('preset-'), '行 id 以 preset- 开头（' + row.id + '）');

  const plugins = cfg.plugins || [];
  const flat = flatten(plugins);
  check(plugins.length >= 15, 'plugin 行数 ' + plugins.length + '（期望 ≥ 15）');
  check(flat.length >= plugins.length, '嵌套组可展开（展平后 ' + flat.length + ' 行）');
  // DSH 0.2.2-rc.1 起 list_agents 并入 @deepseek-ai/dsh-tool-subagent-control 主插件，
  // 子路径 ./list-agents 已从 exports 移除；再声明这一行会让整份预设 mount 失败，
  // GUI 的「Agent 预设」卡片显示「加载失败」（0.2.6 发布前的实际故障，见 CHANGELOG）。
  const removedPluginNames = ['@deepseek-ai/dsh-tool-subagent-control/list-agents'];
  const staleRows = flat.filter(p => removedPluginNames.includes(String((p && p.name) || '')));
  check(staleRows.length === 0, '不引用上游已移除的插件子路径（list-agents）');
  const persona = flat.find(p => p.id === 'persona');
  // rules === 0 的无人格对照版本已移出发布包；保留该分支以兼容历史源文件。
  if (exp.rules === 0) {
    check(!persona, 'persona 行不存在（对照版 none）');
  } else {
    check(!!persona, 'persona 行存在');
    const suffix = (persona && persona.config && persona.config.suffix) || '';
    const nums = [...suffix.matchAll(/^\s*(\d+)\. /gm)].map(m => Number(m[1]));
    check(nums.length === exp.rules, 'persona 规则条数 ' + nums.length + '（期望 ' + exp.rules + '）');
    check(nums.every((n, i) => n === i + 1), 'persona 规则编号连续无重复（1..' + exp.rules + '）');
    // 上下文纪律 / 转录敏感是 v3 与 v3 max 的必备两条；lite 只保留引擎无法替代的部分。
    if (exp.preset === 'flash-lean-ptc-v3-5-balance') {
      const v35 = load(path.join(repo, 'presets', 'flash-lean-ptc-v3-5.patch.yml'))[0].insert[0].config;
      const normalize = rows => rows.map(r => r.id === 'persona'
        ? { ...r, config: { ...r.config, suffix: null } }
        : r);
      check(/FLASH BALANCE RULES/.test(suffix)
            && /Verify, don't assume/.test(suffix)
            && /Pivot when stuck/.test(suffix)
            && /Keep tool use lean/.test(suffix)
            && /keep desktop separate from coding/i.test(suffix)
            && /Scope and secrets/.test(suffix)
            && /never place secrets/i.test(suffix),
            'v3.5 balance 含 4 条底线规则（实测验证、受阻换路、工具与上下文卫生、范围与密钥安全）');
      check(!/Target <=20 turns/.test(suffix)
            && !/SMALLEST artifact/.test(suffix)
            && !/Acting beats more planning/.test(suffix)
            && !/never use the shell to browse/i.test(suffix),
            'v3.5 balance 已移除早停、最小产物与硬禁 shell 浏览等强约束');
      check(JSON.stringify(normalize(plugins)) === JSON.stringify(normalize(v35.plugins)),
            'v3.5 balance 与 v3.5 共用工具、混合展示层、插件顺序和裁切配置（仅差异在 persona 与默认阈值）');
    } else if (exp.preset === 'flash-lean-ptc-v3-5') {
      check(/Context discipline/.test(suffix) && /Never put secrets, tokens/.test(suffix) && /Fold 3\+/.test(suffix) && /keep desktop access separate/i.test(suffix),
            'v3.5 含上下文纪律、转录敏感、3+ 折叠与混合规则 7');
    } else if (exp.rules >= 7) {
      check(/Context discipline/.test(suffix) && /(Transcript sensitivity|Never put secrets, tokens)/.test(suffix),
            'persona 含上下文纪律 / 转录敏感两条核心规则');
    } else {
      check(/Never put secrets, tokens/.test(suffix), 'persona 含转录敏感（不写入密钥）一条');
    }
  }

  const rawText = fs.readFileSync(file, 'utf8');
  const cc = (flat.find(p => p.id === 'compaction-basic') || {}).config || {};
  const expr = compactionExpression(exp.preset);
  const canonical = cc === '__JS__' && rawText.split(/\r?\n/).some(line => line.trim() === 'config: !!js ' + expr);
  check(canonical, '压缩配置使用预设对应的规范 !!js 表达式，按宿主支持的字段组装');
  if (canonical) {
    const modern = { fiber: { runtime: { Config: { dict: { retainTail: {} } } } } };
    const full = { fiber: { runtime: { Config: { dict: { retainTail: {}, quoteTokens: {} } } } } };
    const defaults = { thresholdRatio: exp.thresholdRatio, retainTokens: exp.retainTokens, auto: true };
    for (const [label, schema, basic, extra] of [
      ['旧版无 schema', {}, undefined, {}],
      ['0.3 严格键名', { fiber: { runtime: { Config: { dict: { compactionRetries: {} } } } } }, undefined, {}],
      ['0.4 开启保留近期原文', modern, undefined, { retainTail: true }],
      ['0.4 尊重顶层显式关闭', modern, { retainTail: false }, { retainTail: false }],
    ]) {
      const got = evalJsTag(expr, { ...makeLoaderCtx({}, basic), ...schema }, {});
      check(isDeepStrictEqual(got, { ...defaults, ...extra }), label + '，只传入兼容的配置键');
      const literal = resolvePlatformTags(rawText, process.platform, {}, basic, schema === modern);
      const installed = flatten(parseYaml(literal)[0].insert[0].config.plugins).find(p => p.id === 'compaction-basic');
      check(isDeepStrictEqual(installed?.config, got), label + '，脚本配置与组合包一致');
    }
    const quoted = { retainTail: false, quoteTokens: 5000 };
    for (const [version, basic, extra, env = {}] of [
      ['0.4.0-rc.2', undefined, quoted],
      ['0.4.0', undefined, quoted],
      ['0.4.0-rc.2', { retainTail: false, quoteTokens: 0 }, { retainTail: false, quoteTokens: 0 }],
      ['0.4.1-alpha.1', undefined, quoted],
      ['0.4.1', { thresholdRatio: 0.42 }, { ...quoted, thresholdRatio: 0.42 }],
      ['0.4.10-rc.2', { retainTail: true }, { retainTail: true }],
      ['0.5.0', { retainTokens: 20000 }, { retainTail: true }],
      ['1.0.0', { retainTail: false, quoteTokens: 3100, retainTokens: 12000 },
        { retainTail: false, quoteTokens: 3100, retainTokens: 12000 }],
      ['0.4.1-alpha.1', undefined, { retainTail: true, retainTokens: 0 }, { DSH_FLASH_PRESETS_COMPACTION_RETAIN: '0' }],
      ['0.4.1-alpha.1', undefined, quoted, { DSH_FLASH_PRESETS_COMPACTION_RETAIN: 'invalid' }],

    ]) {
      const got = evalJsTag(expr, { ...makeLoaderCtx({}, basic, { version }), ...full }, env);
      const literal = resolvePlatformTags(rawText, process.platform, env, basic, version);
      const installed = flatten(parseYaml(literal)[0].insert[0].config.plugins).find(p => p.id === 'compaction-basic');
      check(isDeepStrictEqual(got, { ...defaults, ...extra }) && isDeepStrictEqual(installed?.config, got),
            version + ' 的摘录和原文配置在插件与脚本安装中一致 ' + JSON.stringify(extra));
    }
    for (const version of ['unknown', '0.4.0-rc.1', undefined]) {
      const ctx = makeLoaderCtx({}, undefined, { version });
      check(isDeepStrictEqual(evalJsTag(expr, { ...ctx, ...full }, {}), { ...defaults, ...quoted }),
        '可用 schema 优先于版本号 ' + version);
    }
    const alpha = makeLoaderCtx({}, undefined, { version: '0.4.1-alpha.1' });
    check(evalJsTag(expr, { ...alpha, ...modern }, {}).retainTail === true, '摘录字段缺失时保留原文');
    const customProfile = makeLoaderCtx({ retainTail: false, quoteTokens: 900 }, { retainTail: true }, { version: '0.4.1' });
    check(isDeepStrictEqual(evalJsTag(expr, { ...customProfile, ...full }, {}), { ...defaults, retainTail: false, quoteTokens: 900 }),
          '预设手动指定摘录模式及预算时优先于顶层配置');
    for (const [env, ratio] of [
      [{}, exp.thresholdRatio],
      [{ DSH_FLASH_PRESETS_COMPACTION: 'eager' }, 0.25],
      [{ DSH_FLASH_PRESETS_COMPACTION: 'late' }, 0.9],
      [{ DSH_FLASH_PRESETS_COMPACTION_RATIO: '0.48' }, 0.48],
      [{ DSH_FLASH_PRESETS_COMPACTION_RATIO: 'invalid' }, exp.thresholdRatio],
    ]) {
      const literal = resolvePlatformTags(rawText, process.platform, env);
      check(Number(/^\s*thresholdRatio: (\S+)/m.exec(literal)?.[1]) === ratio &&
            Number(/^\s*retainTokens: (\S+)/m.exec(literal)?.[1]) === exp.retainTokens &&
            evalJsTag(expr, makeLoaderCtx({}, undefined), env).thresholdRatio === ratio,
            '脚本安装与组合包的阈值都是 ' + ratio + '，保留 ' + exp.retainTokens);
    }
    const cases = [
      { label: '预设默认值', env: {}, cfg: undefined, basic: undefined },
      { label: 'bundle 默认空对象 compaction:{}', env: {}, cfg: {}, basic: undefined },
      { label: 'env=off', env: { DSH_FLASH_PRESETS_COMPACTION: 'off' }, cfg: undefined, basic: undefined },
      { label: 'env=0', env: { DSH_FLASH_PRESETS_COMPACTION: '0' }, cfg: undefined, basic: undefined },
      { label: 'env=late', env: { DSH_FLASH_PRESETS_COMPACTION: 'late' }, cfg: { mode: 'eager' }, basic: { thresholdRatio: 0.6 } },
      { label: 'env=eager', env: { DSH_FLASH_PRESETS_COMPACTION: 'eager' }, cfg: { mode: 'late' }, basic: { thresholdRatio: 0.8 } },
      { label: 'env=default → 0.25', env: { DSH_FLASH_PRESETS_COMPACTION: 'default' }, cfg: { mode: 'late' }, basic: undefined },
      { label: 'env RATIO=0.65', env: { DSH_FLASH_PRESETS_COMPACTION: 'eager', DSH_FLASH_PRESETS_COMPACTION_RATIO: '0.65' }, cfg: undefined, basic: undefined },
      { label: 'env RETAIN=35000', env: { DSH_FLASH_PRESETS_COMPACTION_RETAIN: '35000' }, cfg: undefined, basic: undefined },
      { label: 'profile off+0.8+12000', env: {}, cfg: { mode: 'off', thresholdRatio: 0.8, retainTokens: 12000 }, basic: undefined },
      { label: 'profile late', env: {}, cfg: { mode: 'late' }, basic: { thresholdRatio: 0.6, retainTokens: 28000, auto: false } },
      { label: 'profile auto:false', env: {}, cfg: { auto: false }, basic: { auto: true } },
      { label: '顶层 compaction-basic 手动配置（store 模式）', env: {}, cfg: {}, basic: { thresholdRatio: 0.8, retainTokens: 32000, auto: false } },
      { label: 'Web include 内保留手动值', env: {}, cfg: {}, basic: { thresholdRatio: 0.45, retainTokens: 15432, auto: false }, opts: { include: true } },
      { label: 'Web include 内逐项叠加插件覆盖', env: {}, cfg: { thresholdRatio: 0.56 }, basic: { thresholdRatio: 0.45, retainTokens: 12345 }, opts: { include: true } },
      { label: 'Web include 未配置时不拾取其他预设的值', env: {}, cfg: {}, opts: { include: true } },
      { label: '顶层 compaction-basic 手动配置（entries 回退模式，不误读子树）', env: {}, cfg: {}, basic: { thresholdRatio: 0.72, retainTokens: 25000 }, opts: { useStore: false } },
      { label: '无顶层 compaction-basic 时 entries 回退不误读子树', env: {}, cfg: {}, basic: undefined, opts: { useStore: false } },
      { label: 'flash-presets disabled 时仍保留顶层 compaction-basic', env: {}, cfg: { mode: 'late' }, basic: { thresholdRatio: 0.78 }, opts: { disabled: true }, resolveCfg: undefined },
      { label: 'env=1 压过 profile off', env: { DSH_FLASH_PRESETS_COMPACTION: '1' }, cfg: { mode: 'off', thresholdRatio: 0.7 }, basic: undefined },
      { label: '非法值与超大 retain 安全回退', env: { DSH_FLASH_PRESETS_COMPACTION: 'bogus', DSH_FLASH_PRESETS_COMPACTION_RATIO: '2.5', DSH_FLASH_PRESETS_COMPACTION_RETAIN: '-5' }, cfg: { thresholdRatio: true, retainTokens: 1e20 }, basic: { thresholdRatio: -1, retainTokens: 'bad', auto: 'no' } },
    ];
    let allMatch = true;
    for (const tc of cases) {
      const ctx = makeLoaderCtx(tc.cfg, tc.basic, tc.opts);
      const got = evalJsTag(expr, ctx, tc.env);
      const want = resolveCompactionConfig('resolveCfg' in tc ? tc.resolveCfg : tc.cfg, tc.env, tc.basic, exp.preset);
      if (got.thresholdRatio !== want.thresholdRatio || got.retainTokens !== want.retainTokens || got.auto !== want.auto) {
        allMatch = false;
        check(false, 'compaction !!js [' + tc.label + '] 不一致: got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want));
      }
    }
    if (allMatch) check(true, 'compaction !!js 全部 ' + cases.length + ' 组用例与 resolveCompactionConfig() 逐分支一致');

    // 按预设分桶的面板设置（$DSH_HOME/flash-presets/settings.json）：验证 !!js 与 resolveCompactionConfig() 逐分支等价
    const panelHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-yaml-panel-'));
    try {
      const panelDir = path.join(panelHome, 'flash-presets');
      fs.mkdirSync(panelDir, { recursive: true });
      const panelDoc = {
        schemaVersion: 1,
        context: {
          presets: {
            'flash-lean-ptc-v3-5': { auto: false, thresholdRatio: 0.33, retainTokens: 15000 },
            'flash-lean-ptc-v3-5-balance': { auto: true, thresholdRatio: 0.62, retainTokens: 40000 },
          },
        },
      };
      fs.writeFileSync(path.join(panelDir, 'settings.json'), JSON.stringify(panelDoc, null, 2), 'utf8');
      const procReal = { getBuiltinModule: process.getBuiltinModule };
      const panelCases = [
        { label: '面板按预设覆盖压过 profile 与 compaction-basic', env: { DSH_HOME: panelHome }, cfg: { mode: 'late', retainTokens: 25000, auto: true }, basic: { thresholdRatio: 0.8, retainTokens: 32000, auto: true }, panel: panelDoc },
        { label: 'env 压过面板设置', env: { DSH_HOME: panelHome, DSH_FLASH_PRESETS_COMPACTION: '1', DSH_FLASH_PRESETS_COMPACTION_RATIO: '0.77', DSH_FLASH_PRESETS_COMPACTION_RETAIN: '12000' }, cfg: {}, basic: undefined, panel: panelDoc },
        { label: 'flash-presets disabled 时忽略面板设置并回退 compaction-basic', env: { DSH_HOME: panelHome }, cfg: { mode: 'late' }, basic: { thresholdRatio: 0.78, retainTokens: 28000, auto: false }, opts: { disabled: true }, resolveCfg: undefined, panel: null },
      ];
      let panelOk = true;
      for (const tc of panelCases) {
        const ctx = makeLoaderCtx(tc.cfg, tc.basic, tc.opts);
        const got = evalJsTag(expr, ctx, tc.env, procReal);
        const want = resolveCompactionConfig('resolveCfg' in tc ? tc.resolveCfg : tc.cfg, tc.env, tc.basic, exp.preset, tc.panel);
        if (got.thresholdRatio !== want.thresholdRatio || got.retainTokens !== want.retainTokens || got.auto !== want.auto) {
          panelOk = false;
          check(false, 'compaction 面板 !!js [' + tc.label + '] 不一致: got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want));
        }
      }
      if (panelOk) check(true, 'compaction !!js 按预设面板设置（settings.json）与 resolveCompactionConfig() 完全一致');
    } finally {
      fs.rmSync(panelHome, { recursive: true, force: true });
    }
  }
  const pc = (flat.find(p => p.id === 'tool-result-pruner') || {}).config || {};
  check(pc.thresholdChars === 8192 && pc.headChars === 4096 && pc.tailChars === 1024,
        '裁剪阈值保持出厂默认 8192/4096/1024');

  for (const id of ['tool-subagent-codex', 'tool-subagent-claude-code', 'workflow-ptc', 'tool-workflow', 'tool-ralph']) {
    check(!flat.some(p => p.id === id), '不再声明 ' + id);
  }
  check(flat.find(p => p.id === 'tool-subagent-control')?.config?.interrupt === false, '与原生 PTC 一致，禁用 interrupt_agent');

  const present = flat.find(p => p.id === 'tool-presentation');
  if (exp.hybridRow) {
    check(!!present && present.name === 'dsh-flash-presets/hybrid', exp.preset + ' 自适应混合展示层 dsh-flash-presets/hybrid');
  } else if (exp.ptcRow) {
    check(!!present && present.config && present.config.mode === 'ptc', 'PTC 展示层 tool-presentation: mode ptc');
  } else {
    check(!present, '不含 PTC 展示层（精简版为纯工具面）');
  }
  check(!/\/(home|Users)\/|[A-Za-z]:\\/.test(fs.readFileSync(file, 'utf8')), '不含本机绝对路径');
}

const args = process.argv.slice(2);
const selection = args.find(arg => arg.startsWith('--expect='));
// 独立纯 YAML 脚本默认只安装 v3.5；新安装器显式传入本次选择。
const required = selection ? selection.slice('--expect='.length).split(',').map(id => id.trim().replace(/\.patch\.yml$/, '')) : ['flash-lean-ptc-v3-5'];
if (selection) {
  args.splice(args.indexOf(selection), 1);
  if (!args.length || required.some(id => !BUNDLE_IDS.includes(id))) throw new Error('请指定有效的预设 ID 和补丁文件');
}
if (args.length) {
  // 安装器路径：校验目标文件（profile 补丁）——硬断言只有“能解析 + 含指定预设行”
  for (const raw of args) {
    const file = raw === '-' ? 0 : path.resolve(raw);
    console.log('\n[' + (file || '待写入的补丁') + ']');
    let doc = null, text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
      doc = parseYaml(text);
    } catch (e) {
      check(false, 'YAML 解析: ' + String(e.message).split('\n')[0]);
      continue;
    }
    check(Array.isArray(doc), '顶层是数组');
    if (!Array.isArray(doc)) continue;
    let rows, managed;
    try {
      managed = stripBlock(text).managed;
      // 结构校验接受用户主动禁用的定义。运行时校验另行要求行及其父组处于启用状态。
      const inserted = composedRows(doc, { patch: true, honorDelete: false, skipDisabledGroups: false });
      rows = [...presetDefinitions(inserted, { includeDisabled: true }).keys()];
    } catch (error) {
      check(false, error.message);
      continue;
    }
    // 只有「脚本安装写的托管块」才硬断言预设行：
    //  - 插件卡安装的 profile 补丁里根本没有本包的行（行在包的 cordis.patch.yml 里）；
    //  - 使用者在 profile 层自加的行（本机的 v2 / v3b / v3e）也不该被当成错误。
    // 以前写成「路径里带 profiles 就要求含 v3」，于是 bundle 安装的 profile 与任何自加行的 profile
    // 一律校验失败，连升级路径要写的 -lite 兼容行也写不进去。
    if (!selection && !managed) {
      console.log('  · 不是脚本安装的托管块（插件卡安装或手写），跳过预设行断言'
        + (rows.length ? '；本包预设行：' + rows.join(', ') : ''));
    } else {
      for (const id of required) check(rows.includes(id), '文件里有 ' + id + ' 预设行');
      const known = [...BUNDLE_IDS, 'flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v3-balance'];
      const unknown = [...new Set(rows.filter(id => !known.includes(id)))];
      if (unknown.length > 0) {
        console.log('  · 托管块外保留了使用者自加的预设行：' + unknown.join(', '));
      }
    }
  }
} else {
  for (const [name, exp] of Object.entries(EXPECT)) {
    const file = path.join(repo, 'presets', name);
    if (!fs.existsSync(file)) { console.log('\n[' + name + ']'); check(false, '文件缺失'); continue; }
    checkPatchFile(file, exp);
  }
  console.log('\n[cordis.patch.yml（合成产物）]');
  {
    const composed = path.join(repo, 'cordis.patch.yml');
    if (!fs.existsSync(composed)) {
      check(false, '合成产物缺失');
    } else {
      let cdoc = null;
      try {
        cdoc = load(composed);
        check(true, '可被 YAML 解析');
      } catch (e) {
        check(false, 'YAML 解析: ' + String(e.message).split('\n')[0]);
      }
      if (cdoc) {
        const ids = (cdoc || []).flatMap(e => (e && e.insert) || [])
          .filter(r => String(r.name || '').includes('@deepseek-ai/dsh-agent-preset'))
          .map(r => (r.config || {}).id);
        // 同时检查是否混入已退役的预设。
        check(EXPECT_IDS.every(id => ids.includes(id)),
              '合成产物含 ' + EXPECT_IDS.join('/') + '（实际: ' + (ids.join(', ') || '无') + '）');
        check(ids.length === EXPECT_IDS.length,
              '合成产物只含 ' + EXPECT_IDS.join('/') + '，不含对照版本（实际: ' + (ids.join(', ') || '无') + '）');
        // 0.3.4 起运行时功能（计划模式 / 优化 A / 别名层 / 交付门）只占一行 flash-presets，name 指向包根（lib/bundle.js）。
        const insertRows = (cdoc || []).flatMap(e => (e && e.insert) || []);
        const pluginRows = insertRows.filter(r => r && r.id === 'flash-presets');
        check(pluginRows.length === 1,
              '合成产物恰好一行 flash-presets（实际 ' + pluginRows.length + ' 行）');
        check(pluginRows[0] && pluginRows[0].name === 'dsh-flash-presets',
              'flash-presets 行指向本包 dsh-flash-presets');
        const oldRows = insertRows.filter(r => r && ['plan-mode-ui', 'flash-presets-core', 'flash-presets-alias', 'delivery-gate'].includes(r.id));
        check(oldRows.length === 0, '合成产物不再插入 0.3.2 的 4 个旧行（实际 ' + oldRows.map(r => r.id).join(', ') + '）');
        // 用户要求 Bash 工具 fl-bash 在插件页上单独成一个组件：除两个现役预设外恰好两行 flash-presets + fl-bash（插件页组件数 = 4）。
        const others = insertRows.filter(r => r && !/^preset-/.test(r.id)).map(r => r.id).sort();
        check(JSON.stringify(others) === '["fl-bash","flash-presets"]', '除两个现役预设外只插入 flash-presets 与 fl-bash 两行（插件页组件数 = 4；实际 ' + others.join(', ') + '）');
        const flRow = insertRows.find(r => r && r.id === 'fl-bash');
        check(flRow && flRow.name === 'dsh-flash-presets/fl-bash' && flRow.config && flRow.config.enabled === true, 'fl-bash 行指向本包子路径 dsh-flash-presets/fl-bash，默认 enabled: true');
        check(!String(JSON.stringify(pluginRows)).includes('dsh-plan-mode-ui'),
              '合成产物不再引用独立包 dsh-plan-mode-ui');
        // 客户端 bundle 的注册 id 必须等于包名：DSH 的 boot graph 用包名做行 id，
        // 写错就会 materialize 不到 factory，页面停在 “Failed to load plugins”（0.2.6 的事故）。
        const clientBundle = fs.existsSync(path.join(repo, 'lib', 'client.js'))
          ? fs.readFileSync(path.join(repo, 'lib', 'client.js'), 'utf8') : '';
        const regId = (clientBundle.match(/__ModuleLoader__\.load\(\{\s*id:\s*["']([^"']+)["']/) || [])[1] || '';
        check(regId === 'dsh-flash-presets',
              'lib/client.js 的注册 id = 包名（实际: ' + (regId || '未找到') + '）');
        checkRuntimePolicy(cdoc, '组合包');
      }
    }
  }
  // plugins/ 不随 npm 包和发行 ZIP 分发；在仓库里同时检查独立计划模式插件。
  const planDir = path.join(repo, 'plugins', 'plan-mode-ui');
  if (fs.existsSync(planDir)) checkRuntimePolicy(load(path.join(planDir, 'cordis.patch.yml')), '独立计划模式插件');
  check(!fs.existsSync(path.join(repo, 'presets', 'legacy-0.1.5')),
        '旧式目录 presets/legacy-0.1.5 已移除（0.2.6 起只保留 v3 与 v3 lite 两个插件行式预设）');
}

console.log('\n' + (failed ? 'YAML 校验失败：' + failed + ' 项。' : 'YAML 校验通过。'));
process.exit(failed ? 1 : 0);
