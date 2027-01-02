#!/usr/bin/env node
// 离线合成会话。所有写入只发生在本次的临时目录。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aliasCandidates, loadAliasMap } from '../lib/preset-alias.js';
import { readEffectivePreset, sessionDirName } from './lib/session-scan.mjs';
import { inspectProfile } from './lib/preset-profile.mjs';
import { readItems } from './lib/patch-yaml.mjs';
import { replacePatch } from './lib/patch-file.mjs';
import { checkPackageIntegrity, computePackageChecksums } from '../lib/package-integrity.js';
import { checkVersion, compareVersions } from './check-publish-version.mjs';
import { stageRuntimeBinary } from '../plugins/flash-sh/lib/fl-bash/runtime-bin.js';
import { sha256File } from '../plugins/flash-sh/lib/fl-bash/env.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
// macOS 上 os.tmpdir() 位于 /var/folders（/var -> private/var 符号链接），需规范化为真实路径以免误触发 stageRuntimeBinary 的祖先符号链接拦截。
const tmpRoot = fs.realpathSync(os.tmpdir());
const home = fs.mkdtempSync(path.join(tmpRoot, 'fp-upgrade-'));
const profile = path.join(home, 'profiles', 'web');
const patch = path.join(profile, 'cordis.patch.yml');
const installed = path.join(profile, 'node_modules', 'dsh-flash-presets');
const map = loadAliasMap(undefined, { extraFile: null });
const frame = obj => zlib.zstdCompressSync(Buffer.from(JSON.stringify(obj) + '\n'));
const env = { ...process.env, PATH: '', DSH_HOME: home };
delete env.Path;
delete env.DSH_INSTALL_DIR;
delete env.DSH_FLASH_PRESETS_ALIAS;
delete env.DSH_FLASH_PRESETS_ALIAS_EXTRA;
for (const key of Object.keys(env)) if (key.startsWith('DSH_FLASH_PRESETS_COMPACTION')) delete env[key];

function run(script, expected, ...args) {
  const result = spawnSync(process.execPath, [path.join(repo, 'scripts', script + '.mjs'), ...args],
    { cwd: home, env, encoding: 'utf8', timeout: 30000, windowsHide: true });
  assert.equal(result.status, expected, script + ' ' + result.stdout + result.stderr);
  return result.stdout;
}
function session(id, preset, select, folder = id) {
  const dir = path.join(home, 'sessions', '--fixture--', folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const data = [frame({ type: 'session', id, cwd: '/fixture', version: 4, agentPreset: select ? map.canonical : preset,
    meta: { agentPreset: preset } }), frame({ type: 'user/message', data: { text: 'keep' } })];
  if (select) data.push(frame({ type: 'agent-preset/selected', data: { agentPreset: preset } }));
  fs.writeFileSync(file, Buffer.concat(data));
  return file;
}

// 静态检查 lib/、plugins/plan-mode-ui/lib/ 与 plugins/flash-sh/lib/ 的传递 ?api= 图一致性：
// 同一目标模块绝不能同时以带 ?api= 与裸路径（或不同 ?api= 版本）被导入，避免双单例与热更新命中旧缓存。
function verifyImportApiParity() {
  const roots = [
    { label: 'lib', dir: path.join(repo, 'lib'), mapKey: (rel) => rel },
    { label: 'plugins/plan-mode-ui/lib', dir: path.join(repo, 'plugins', 'plan-mode-ui', 'lib'), mapKey: (rel) => rel },
    { label: 'plugins/flash-sh/lib', dir: path.join(repo, 'plugins', 'flash-sh', 'lib'), mapKey: (rel) => (rel === 'index.js' ? 'fl-bash.js' : rel) },
  ];
  const walk = (dir, out = []) => {
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, out);
      else if (/\.(?:js|mjs|cjs)$/i.test(ent.name)) out.push(full);
    }
    return out;
  };
  const extractSpecifiers = (src) => {
    const clean = src.replace(
      /("(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
      (m, str) => (str !== undefined ? m : ' '),
    );
    const specs = [];
    const patterns = [
      /(?:^|[\s;{}(),])(?:import|export)\s+(?:[^'"`;]*?\bfrom\s+)?(['"])(\.\.?\/[^'"]+\.m?js(?:\?[^'"]*)?)\1/g,
      /\b(?:import|load)\s*\(\s*(['"])(\.\.?\/[^'"]+\.m?js(?:\?[^'"]*)?)\1/g,
      /\bexport\s+const\s+\w+\s*=\s*(['"])(\.\.?\/[^'"]+\.m?js(?:\?[^'"]*)?)\1/g,
    ];
    for (const re of patterns) {
      for (const m of clean.matchAll(re)) specs.push(m[2]);
    }
    return specs;
  };

  const crossTree = new Map();
  const mismatches = [];
  for (const { label, dir, mapKey } of roots) {
    const byTarget = new Map();
    for (const file of walk(dir)) {
      const src = fs.readFileSync(file, 'utf8');
      const refRel = label + '/' + path.relative(dir, file).replace(/\\/g, '/');
      for (const spec of extractSpecifiers(src)) {
        const [relSpec, q = ''] = spec.split('?');
        const abs = path.resolve(path.dirname(file), relSpec);
        if (!fs.existsSync(abs)) continue;
        const targetRel = path.relative(dir, abs).replace(/\\/g, '/');
        const qKey = q ? '?' + q : '(bare)';
        if (!byTarget.has(targetRel)) byTarget.set(targetRel, new Map());
        const qMap = byTarget.get(targetRel);
        if (!qMap.has(qKey)) qMap.set(qKey, []);
        if (!qMap.get(qKey).includes(refRel)) qMap.get(qKey).push(refRel);

        const canonical = mapKey(targetRel);
        if (!crossTree.has(canonical)) crossTree.set(canonical, new Map());
        const cMap = crossTree.get(canonical);
        if (!cMap.has(qKey)) cMap.set(qKey, []);
        if (!cMap.get(qKey).includes(refRel)) cMap.get(qKey).push(refRel);
      }
    }
    for (const [target, qMap] of byTarget.entries()) {
      if (qMap.size > 1) {
        mismatches.push(`[${label}] ${target}: ${JSON.stringify(Object.fromEntries(qMap))}`);
      }
    }
  }
  for (const [canonical, qMap] of crossTree.entries()) {
    if (qMap.size > 1) {
      mismatches.push(`[cross-tree] ${canonical}: ${JSON.stringify(Object.fromEntries(qMap))}`);
    }
  }
  assert.equal(mismatches.length, 0, '发现 ?api= 传递导入分叉（可能导致双单例或热更新命中旧缓存）：\n  ' + mismatches.join('\n  '));
  console.log('✓ 静态 ?api= 依赖图一致（lib / plan-mode-ui / flash-sh 无分叉或混合裸导入）');
}

// 模拟同进程原地更新。入口重新加载时，Node 可能仍按原 URL 复用旧依赖的模块命名空间。
async function verifyHotUpgrade() {
  const dir = path.join(home, 'hot-upgrade');
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  try {
    await loadHotUpgrade(dir);
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
  }
}

async function loadHotUpgrade(dir) {
  const lib = path.join(dir, 'lib');
  const load = (name, query = '') => import(pathToFileURL(path.join(lib, name)).href + query);
  fs.mkdirSync(path.join(lib, 'fl-bash'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'package.json'), path.join(dir, 'package.json'));
  // 提供轻量宿主 @deepseek-ai/dsh-llm 与 zod 替身，使热更新校验真正解析 index.js 与 delivery-gate.js 及其全部传递依赖
  const dshLlmDir = path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-llm');
  fs.mkdirSync(dshLlmDir, { recursive: true });
  fs.writeFileSync(path.join(dshLlmDir, 'package.json'), '{"name":"@deepseek-ai/dsh-llm","type":"module","exports":"./index.js"}\n');
  fs.writeFileSync(path.join(dshLlmDir, 'index.js'), 'export const createUserMessage = (text) => ({ role: "user", content: text });\n');
  const zodDir = path.join(dir, 'node_modules', 'zod');
  fs.mkdirSync(zodDir, { recursive: true });
  fs.writeFileSync(path.join(zodDir, 'package.json'), '{"name":"zod","type":"module","exports":"./index.js"}\n');
  fs.writeFileSync(path.join(zodDir, 'index.js'), 'const c = () => ({ default: c, int: c, min: c, max: c, optional: c }); export const z = { object: c, boolean: c, array: c, string: c, number: c };\n');
  // 旧文件有锁和原子重命名，没有后来加的 readFileRetrySync。实际读盘，不能默默换成空设置。
  const oldLock = [
    'export const dshHome = () => ' + JSON.stringify(dir) + ';',
    'export const headlessForced = () => false, headlessPromptOnly = () => false;',
    'export const withLock = (_, fn) => fn(), mergeSessionMap = () => {}, renameAtomicSync = () => {};',
  ].join('\n');
  fs.writeFileSync(path.join(lib, 'fs-lock.js'), oldLock);
  await load('fs-lock.js');
  // 只保留旧接口，确保新入口拿到包含新增导出的版本。空白配置不得掩盖动态导入失败。
  const legacy = {
    'preset-catalog.js': 'export const PRESET_IDS = [], PRESET_RATIOS = {}, defaultRatioFor = () => 0.25;',
    'preset-alias.js': 'export const loadAliasMap = () => ({});',
    'compaction-config.js': 'export const resolveCompactionConfig = () => ({});',
    'row-overrides.js': 'export const collectRowOverrides = () => ({}), deepMerge = () => ({});',
    'hybrid-text.js': 'export const directNote = "old text";',
    'fl-bash.js': 'export const name = "fl-bash";',
    'fl-bash/coordinator.js': 'export const TOOL_NAME = "fl_bash", OWNERS = {}, PRESETS_INTENT_KEY = Symbol.for("dsh-flash-sh/presets-intent@1"), DEFER = { long: 15000, short: 3000 }, SHARED_REGISTRY_KEY = {}; export const presetsIntent = () => ({ state: undefined, listeners: new Set() }), setPresetsIntent = () => {}, _setDeferTimings = () => {}, coordinator = () => ({ claims: [], seq: 0, ours: new WeakSet(), watchers: new Set() }), registryKey = () => SHARED_REGISTRY_KEY, claimTool = () => "fl_bash", lookup = () => null, elect = () => null, claimsSnapshot = () => [], presetsRowHint = () => null, configDiff = () => [];',
    'fl-bash/env.js': 'export const childEnv = () => ({});',
    'fl-bash/monitor.js': 'export const __staleMonitor = true;',
    'fl-bash/runtime-bin.js': 'export const __staleBinary = true;',
    'fl-bash/jobs.js': 'export const __staleJobs = true;',
    'fl-bash/approval-ui.js': 'export const __staleApprovalUi = true;',
    'fl-bash/spill.js': 'export const SPILL_TOTAL_CAP = 0;',
    'fl-bash/standby.js': 'export const GUARD_GRACE_MS = 0;',
    'alias-plugin.js': 'export default { name: "old-alias", apply() {} };',
    'core.js': 'export default { name: "old-core", apply() {} };',
    'index.js': 'export default { name: "old-plan-mode", apply() {} };',
    'delivery-gate.js': 'export const name = "old-delivery-gate"; export function apply() {}',
    'package-integrity.js': 'export const checkPackageIntegrity = () => ({ ok: false, skipped: "stale-cache", checked: 0, modified: ["stale-cache"], missing: [], extra: [] });',
    'shell-preference.js': 'export const __stalePreference = true;',
    'compaction-budget.js': 'export const __staleBudget = true;',
    'plan-copy.js': 'export const __staleCopy = true;',
    'settings-route.js': 'export const __staleSettingsRoute = true;',
    'settings-store.js': 'export const __staleSettingsStore = true;',
    'host-auth.js': 'export const __staleHostAuth = true;',
    'monitor-route.js': 'export const __staleMonitorRoute = true;',
    'plan-routes.js': 'export const __stalePlanRoutes = true;',
    'plan-bridge.js': 'export const __stalePlanBridge = true;',
    'insights-route.js': 'export const __staleInsightsRoute = true;',
    'insights.js': 'export const __staleInsights = true;',
    'acceptance.js': 'export const __staleAcceptance = true;',
    'plan-paths.js': 'export const __stalePlanPaths = true;',
    'review-guard.js': 'export const __staleReviewGuard = true;',
    'plan-store.js': 'export const __stalePlanStore = true;',
    'composition-check.js': 'export const __staleCompositionCheck = true;',
    'prompt-cache.js': 'export const __stalePromptCache = true;',
    'tool-concurrency.js': 'export const installToolConcurrency = () => { throw new Error("stale tool-concurrency"); }; export const sessionTools = () => [];',
  };
  const legacyApis = {
    'fl-bash.js': [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    'fl-bash/approval-ui.js': [2, 3],
    'fl-bash/env.js': [2, 3],
    'fl-bash/runtime-bin.js': [2],
    'fl-bash/spill.js': [2, 3, 4, 5],
    'fl-bash/standby.js': [2, 3, 4, 5, 6, 7],
    'alias-plugin.js': [2, 3, 4, 5],
    'core.js': [2, 3, 4, 5, 6],
    'index.js': [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    'delivery-gate.js': [2, 3, 4, 5, 6, 7, 8],
    'package-integrity.js': [2, 3],
    'settings-route.js': [2, 3, 4, 5, 6, 7, 8, 9],
    'settings-store.js': [2, 3, 4, 5],
    'preset-alias.js': [2, 3, 4, 5],
    'row-overrides.js': [2, 3, 4, 5],
    'host-auth.js': [2],
    'tool-concurrency.js': [2, 3, 4, 5],
    'monitor-route.js': [2, 3, 4],
    'plan-paths.js': [2, 3],
    'plan-bridge.js': [2, 3, 4, 5, 6, 7, 8],
    'plan-routes.js': [2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    'insights-route.js': [2, 3, 4, 5, 6, 7, 8],
    'insights.js': [2, 3, 4],
    'prompt-cache.js': [2, 3],
    'fl-bash/coordinator.js': [2, 3],
    'fl-bash/jobs.js': [2, 3, 4, 5],
    'plan-store.js': [2, 3, 4],
    'review-guard.js': [2],
    'acceptance.js': [2, 3],
    'shell-preference.js': [2, 3, 4],
    'compaction-config.js': [2, 3, 4],
    'compaction-budget.js': [2, 3],
    'plan-copy.js': [2],
  };
  for (const [file, source] of Object.entries(legacy)) {
    fs.writeFileSync(path.join(lib, file), source);
    await load(file);
    const url = pathToFileURL(path.join(lib, file)).href;
    for (const ver of legacyApis[file] || []) await import(url + '?api=' + ver);
  }
  // 单独预热 guidance 的旧版本，避免污染裸模块。
  fs.writeFileSync(path.join(lib, 'guidance.js'), 'export const isHybridGuidanceEnabled = () => false; export default { name: "old-guidance", apply() {} };');
  for (const ver of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) await load('guidance.js', '?api=' + ver);
  fs.cpSync(path.join(repo, 'lib'), lib, { recursive: true });
  fs.mkdirSync(path.join(dir, 'plan-mode-ui'));
  fs.writeFileSync(path.join(dir, 'plan-mode-ui/state.json'), '{"default":{"tier":"assess"}}');
  const { createPlanStore } = await load('plan-store.js', '?api=5');
  assert.equal(createPlanStore().getState().default.tier, 'assess');
  fs.mkdirSync(path.join(dir, 'flash-presets'));
  fs.writeFileSync(path.join(dir, 'flash-presets/settings.json'), '{"context":{"presets":{"flash-lean-ptc-v3-5":{"retainTokens":12345}}}}');
  const { createSettingsStore } = await load('settings-store.js', '?api=6');
  const store = createSettingsStore({ env: { DSH_HOME: dir } });
  assert.equal(store.getState().context.presets['flash-lean-ptc-v3-5'].retainTokens, 12345);
  const bundleMod = await load('bundle.js');
  assert.equal(typeof bundleMod.apply, 'function');
  {
    const mounted = [];
    const cleanups = [];
    const saved = { info: console.info, warn: console.warn, error: console.error };
    console.info = console.warn = console.error = () => {};
    try {
      await bundleMod.apply({
        get: () => undefined,
        effect: fn => { const d = fn(); if (typeof d === 'function') cleanups.push(d); },
        plugin: (p, cfg) => { mounted.push({ name: p?.name, cfg }); },
      }, { ...bundleMod.BUNDLE_DEFAULTS, hybridGuidance: { enabled: true } });
    } finally {
      Object.assign(console, saved);
    }
    const st = bundleMod.bundleState();
    assert.equal(st.features.core, 'mounted', '热更新不应命中旧 core.js?api=2/?api=3、tool-concurrency.js?api=2 或 host-auth.js?api=2 缓存: ' + st.features.core);
    assert.ok(mounted.some(m => m.name === 'flash-presets-core'), '热更新不应命中旧 core.js?api=2/?api=3 缓存');
    assert.equal(st.features.promptCache, 'mounted', '热更新不应命中旧 prompt-cache.js?api=2 缓存: ' + st.features.promptCache);
    assert.ok(mounted.some(m => m.name === 'dsh-flash-presets/prompt-cache'), '热更新不应命中旧 prompt-cache.js?api=2 缓存');
    assert.equal(st.features.alias, 'mounted', '热更新不应命中旧 alias-plugin.js?api=2 或 preset-alias.js?api=2 缓存: ' + st.features.alias);
    assert.ok(mounted.some(m => m.name === 'dsh-flash-presets/alias'), '热更新不应命中旧 alias-plugin.js?api=2 缓存');
    assert.equal(st.features.hybridGuidance, 'mounted', '热更新不应命中旧 guidance.js?api=2/?api=3/?api=4 缓存: ' + st.features.hybridGuidance);
    assert.ok(mounted.some(m => m.name === 'dsh-flash-presets/hybrid-guidance'), '热更新不应命中旧 guidance.js?api=2/?api=3/?api=4 缓存');
    assert.equal(st.features.deliveryGate, 'mounted', '热更新不应命中旧 delivery-gate.js?api=2 或 fl-bash/env.js?api=2 缓存: ' + st.features.deliveryGate);
    assert.ok(mounted.some(m => m.name === 'delivery-gate') && !mounted.some(m => m.name === 'old-delivery-gate'), '热更新不应命中旧 delivery-gate.js?api=2 缓存');
    assert.equal(st.features.planMode, 'mounted', '热更新不应命中旧 index.js?api=7、plan-routes.js?api=6、monitor-route.js?api=2 或传递依赖缓存: ' + st.features.planMode);
    assert.ok(!mounted.some(m => m.name === 'old-plan-mode'), '热更新不应命中旧 index.js?api=7 缓存');
    assert.ok(!st.modifiedFiles.includes('stale-cache'), '热更新不应命中旧 package-integrity.js?api=2 缓存');
    assert.equal(st.compaction.retainTokens, 12345, '热更新不应命中旧 settings-store.js?api=2 缓存');
    for (const d of cleanups) d();
  }
  const row = await load('fl-bash-row.js');
  assert.equal(row.Config?.['~standard']?.validate({}).value.enabled, true);
  const shell = await import(new URL(row.FL_BASH_PACKAGE, pathToFileURL(path.join(lib, 'fl-bash-row.js'))));
  assert.equal(typeof shell.cleanupSessionSpill, 'function');
  assert.equal(typeof shell.diagnoseCommand, 'function');
  assert.equal(shell.DEFAULTS.exitDrainGraceMs, 400);
  assert.equal(shell.DEFAULTS.promoteOnTimeout, false);
  assert.equal(shell.DEFAULTS.foregroundWaitMs, 90000);
  assert.equal(typeof shell.Capture.finishAll, 'function');
  assert.ok(shell.configDiff({ encoding: 'utf-8' }, { encoding: 'raw' }).some(s => s.startsWith('encoding ')), '热更新不应命中旧 fl-bash/coordinator.js 缓存');
  assert.equal(typeof (await load('guidance.js')).apply, 'function');
  assert.equal(shell.childEnv({}, { DSH_SHELL: '1' }).DSH_SHELL, '1');
  console.log('✓ 旧版 ESM 依赖已缓存时可加载新版入口、计划状态、上下文设置和 fl-bash');
}

// 独立的临时 home，检查的是迁移程序是否真的写盘，以及回滚能否还原每个原始字节。
function verifyProfileSafety() {
  const isolated = path.join(home, 'profile-safety');
  const folder = path.join(isolated, 'profiles', 'web');
  const file = path.join(folder, 'cordis.patch.yml');
  const manifest = path.join(folder, 'package.json');
  const dump = path.join(isolated, 'dump.yml');
  const cache = path.join(isolated, 'storages', 'session_projcache', 'sessions');
  const legacy = 'flash-lean-ptc-v3', target = map.canonical;
  const row = (id, name) => "- id: " + name + "\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: " + id + "\n";
  const indent = text => text.replace(/^(?=.)/gm, '    ');
  const insert = text => '- insert:\n' + indent(text);
  const custom = row(legacy, 'custom-row');
  const current = row(target, 'current-row');
  const group = "- id: outer\n  group: true\n  config:\n    - id: inner\n      group: true\n      config:\n" + indent(indent(custom));
  const nested = group + current;
  fs.mkdirSync(isolated);
  env.DSH_HOME = isolated;
  try {
    for (const audit of ['audit-compat', 'audit-align']) run(audit, 0, '--json');
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(cache, { recursive: true });
    const records = ['..demo', 'abc.def', '文~😀'].map(id => {
      const log = path.join(isolated, 'sessions', '--fixture--', sessionDirName(id), 'session.v4.jsonl.zstd');
      const before = frame({ type: 'session', id, cwd: '/fixture', version: 4, agentPreset: legacy });
      fs.mkdirSync(path.dirname(log), { recursive: true });
      fs.writeFileSync(log, before);
      return { log, before, projection: path.join(cache, id + '.json') };
    });
    const script = 'retarget-session-presets';
    const apply = ['--apply', '--yes', '--force', '--ids', legacy];
    const unchanged = () => {
      for (const r of records) {
        assert.deepEqual(fs.readFileSync(r.log), r.before);
        if (fs.existsSync(r.projection) && fs.statSync(r.projection).isFile())
          assert.equal(fs.readFileSync(r.projection, 'utf8'), 'stale');
      }
    };
    const reject = (...args) => {
      const hadCache = records.map(r => fs.existsSync(r.projection));
      run(script, 1, ...apply, ...args);
      unchanged();
      assert.deepEqual(records.map(r => fs.existsSync(r.projection)), hadCache);
    };
    for (const r of records) fs.writeFileSync(r.projection, 'stale');
    const roster = () => inspectProfile({ home: isolated, profile: 'web', offline: true });
    fs.writeFileSync(file, insert(nested));
    const blockOnly = readItems(nested, { blockOnly: true });
    assert.equal(blockOnly[0].config[0].config[0].config.id, legacy);
    const wrapped = '- id: sample\n  config: !!js "enabled &&\n    ready"\n';
    assert.deepEqual(readItems(wrapped, { blockOnly: true })[0].config, { __jsExpr: 'enabled && ready' });
    assert.equal(roster().confirmedIds.has(legacy), true);
    reject();
    for (const text of [nested, custom + current]) {
      fs.writeFileSync(dump, text);
      reject('--dump', dump);
    }
    fs.writeFileSync(dump, nested.replace('  group: true', '  group: true\n  disabled: true'));
    run(script, 0, '--dump', dump);
    fs.writeFileSync(dump, nested.replace('  group: true', '  group: !!js someCondition'));
    reject('--dump', dump);
    fs.writeFileSync(file, insert(nested.replace('  group: true', '  group: true\n  disabled: True')));
    assert.equal(roster().confirmedIds.has(legacy), false);
    run(script, 0);
    console.log('✓ INSTALL-02 平铺、嵌套、多层、禁用与动态组，重名拒写后会话字节不变');

    const bundle = (name, files) => {
      const root = path.join(folder, 'node_modules', name);
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name,
        dsh: { bundle: { patch: files.map((_, i) => './' + i + '.yml') } } }));
      files.forEach((text, i) => fs.writeFileSync(path.join(root, i + '.yml'), text));
    };
    const bundles = names => fs.writeFileSync(manifest, '\uFEFF' + JSON.stringify({ dsh: { profile: { bundles: names } } }));
    fs.writeFileSync(file, insert(current));
    bundle('custom-presets', [insert(row('earlier', 'custom-row')), '- id: custom-row\n  config:\n    id: ' + legacy + '\n']);
    bundle('disable-custom', ['- id: custom-row\n  disabled: true\n']);
    bundles(['disable-custom', 'custom-presets']);
    assert.ok(roster().confirmedIds.has(legacy));
    reject();
    bundles(['custom-presets', 'disable-custom']);
    assert.equal(roster().confirmedIds.has(legacy), false);
    run(script, 0);
    bundle('disable-custom', ['- delete: custom-row\n']);
    assert.equal(roster().reliable, false);
    reject();
    bundle('disable-custom', ['- id: custom-row\n  name: wrong-name\n  disabled: true\n']);
    reject();
    for (const malformed of ['', '# truncated\n', 'null\n', '- insert:\n', '- insert: text\n',
      '- id: custom-row\n  config: value # end\n    stray\n',
      '- id: custom-row\n  disabled: [', '- insert:\n    - id: x\n      group: !!js unknown\n', Buffer.from([0xff])]) {
      // 本地定义本来可以授权迁移。独立的损坏层不能被当成空数组略过。
      bundle('disable-custom', [malformed]);
      bundles(['disable-custom']);
      assert.equal(roster().reliable, false, String(malformed));
      reject();
    }
    fs.unlinkSync(path.join(folder, 'node_modules', 'disable-custom', '0.yml'));
    reject();
    bundles(['missing-bundle']);
    reject();
    for (const bad of ['{broken', '{"dsh":{"profile":{"bundles":{}}}}']) {
      fs.writeFileSync(manifest, bad);
      assert.equal(roster().reliable, false);
      reject();
    }
    bundles([]);
    const globalPatch = path.join(isolated, 'cordis.patch.yml');
    for (const malformed of ['', '# truncated\n', 'null\n', '- insert: null\n', '- insert:\n    - bad\n',
      '- id: current-row\n  name: [', '- insert:\n    - id: old\n      group: true\n      config: !!js unknown\n']) {
      fs.writeFileSync(globalPatch, malformed);
      assert.equal(roster().reliable, false, String(malformed));
      reject();
    }
    fs.unlinkSync(globalPatch);
    assert.equal(fs.existsSync(path.join(isolated, 'backups')), false);
    console.log('✓ INSTALL-03 跨包新增、覆盖、禁用、删除和顺序，缺声明目标或清单损坏拒写');

    // 模拟版本查询能用而 dump 失败的 CLI。显式导出及明确选择离线应不受此故障影响。
    const bin = path.join(isolated, 'bin');
    const win = process.platform === 'win32';
    const cli = path.join(bin, win ? 'dsh.cmd' : 'dsh');
    fs.mkdirSync(bin);
    run('verify-runtime', 2);
    env.PATH = bin;
    fs.writeFileSync(cli, win ? '@echo off\r\nif "%1"=="--version" (echo 0.4.1&exit /b 0)\r\nexit /b 8\r\n'
      : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.4.1; exit 0; fi\nexit 8\n', { mode: 0o755 });
    fs.writeFileSync(dump, custom + current);
    fs.writeFileSync(file, insert(custom + current));
    for (const audit of ['audit-compat', 'audit-align']) {
      assert.ok(JSON.parse(run(audit, 1, '--json')).configError);
      assert.ok(JSON.parse(run(audit, 1, '--json', '--profile', 'typo')).configError);
      assert.equal(JSON.parse(run(audit, 0, '--json', '--offline')).configError, null);
      assert.equal(JSON.parse(run(audit, 0, '--json', '--dump', dump)).configError, null);
    }
    run('verify-runtime', 1);
    fs.writeFileSync(cli, (win ? '@echo off\r\n' : '#!/bin/sh\n') + '"' + process.execPath + '" -e "setTimeout(()=>{},500)"\n');
    const test = 'import { inspectProfile } from ' + JSON.stringify(pathToFileURL(path.join(repo, 'scripts/lib/preset-profile.mjs')).href) +
      '; console.log(inspectProfile({ home: process.env.DSH_HOME, profile: "web", dumpTimeout: 20 }).error)';
    const timeout = spawnSync(process.execPath, ['--input-type=module', '-e', test], { env, encoding: 'utf8', timeout: 10000 });
    assert.match(timeout.stdout, /ETIMEDOUT/);
    env.PATH = '';
    console.log('✓ INSTALL-09 CLI 缺失、执行失败、超时、显式离线、指定导出、错误 profile 和无会话空目录');

    fs.writeFileSync(file, insert(current));
    for (const r of records) fs.writeFileSync(r.projection, 'stale');
    run(script, 0, ...apply);
    for (const r of records) {
      assert.equal(readEffectivePreset(r.log).effective, target);
      assert.equal(fs.existsSync(r.projection), false);
      fs.writeFileSync(r.projection, 'stale after migration');
    }
    const backups = path.join(isolated, 'backups');
    run(script, 0, '--force', '--revert', path.join(backups, fs.readdirSync(backups)[0]));
    unchanged();
    for (const r of records) assert.equal(fs.existsSync(r.projection), false);
    for (const r of records) fs.mkdirSync(r.projection);
    reject();
    console.log('✓ INSTALL-12 双点开头、点号、Unicode 会话的迁移与回滚清缓存，无法清理时拒写');
  } finally {
    env.DSH_HOME = home;
    env.PATH = '';
  }
}

try {
  verifyImportApiParity();
  verifyProfileSafety();
  await verifyHotUpgrade();
  for (const f of ['package.json', 'cordis.patch.yml', 'presets/legacy-preset-map.json', 'lib/preset-alias.js', 'lib/bundle.js', 'lib/hybrid.js', 'lib/hybrid-text.js', 'lib/alias-plugin.js']) {
    fs.mkdirSync(path.dirname(path.join(installed, f)), { recursive: true });
    fs.copyFileSync(path.join(repo, f), path.join(installed, f));
  }
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: ['dsh-flash-presets'] } } }));
  fs.writeFileSync(patch, '[]\n');
  // 无法 dump 时按各代 Web 包的补丁清单推断，不能用 Flash 开关控制宿主内建别名。
  const webApp = path.join(profile, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'package.json');
  fs.mkdirSync(path.dirname(webApp), { recursive: true });
  const webPresets = (...ids) => fs.writeFileSync(webApp, JSON.stringify({
    dsh: { bundle: { patch: ['standard', 'ptc', 'minimal', ...ids].map(id => './presets/' + id + '.patch.yml') } },
  }));
  const chat = session('chat-case', 'chat');
  const cordis = session('cordis-case', 'cordis');
  webPresets('cordis');
  assert.equal(JSON.parse(run('audit-compat', 1, '--json')).orphanBy.chat, 1);
  webPresets('chat', 'cordis');
  assert.equal(JSON.parse(run('audit-compat', 0, '--json')).definedBy.chat, 1);
  assert.equal(JSON.parse(run('audit-align', 0, '--json')).preset.byRunsAs.cordis, 1);
  webPresets('chat');
  fs.writeFileSync(patch, '- id: preset-cordis\n  disabled: true\n');
  assert.equal(JSON.parse(run('audit-compat', 0, '--json', '--no-alias')).aliasedBy.cordis, 1);
  assert.equal(JSON.parse(run('audit-align', 0, '--json', '--no-alias')).preset.byAlias.cordis.runsAs, 'standard');
  const hostDump = path.join(home, 'host-dump.yml');
  const dumpPresets = (...ids) => fs.writeFileSync(hostDump, ids.map(id =>
    '- id: preset-' + id + "\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: " + id + '\n').join(''));
  const fromDump = ['--json', '--no-alias', '--dump', hostDump];
  dumpPresets('chat', 'standard');
  assert.equal(JSON.parse(run('audit-compat', 0, ...fromDump)).aliasedBy.cordis, 1);
  assert.equal(JSON.parse(run('audit-align', 0, ...fromDump)).preset.byAlias.cordis.runsAs, 'standard');
  dumpPresets('chat', 'standard', 'cordis');
  assert.equal(JSON.parse(run('audit-align', 0, ...fromDump)).preset.byRunsAs.cordis, 1);
  dumpPresets('chat');
  assert.equal(JSON.parse(run('audit-compat', 1, ...fromDump)).orphanBy.cordis, 1);
  dumpPresets('chat', 'standard');
  webPresets('chat', 'cordis');
  assert.equal(JSON.parse(run('audit-compat', 1, ...fromDump)).orphanBy.cordis, 1);
  webPresets('chat');
  fs.writeFileSync(patch, '- id: preset-standard\n  disabled: true\n');
  assert.equal(JSON.parse(run('audit-compat', 1, '--json')).orphanBy.cordis, 1);
  fs.writeFileSync(patch, '[]\n');
  // Desktop/独立安装可只提供 DSH_INSTALL_DIR，PATH 和 profile 都找不到宿主包。
  const standalone = path.join(home, 'standalone', 'node_modules', '@deepseek-ai');
  const standaloneManifest = path.join(standalone, 'dsh-web-app', 'package.json');
  fs.mkdirSync(path.dirname(standaloneManifest), { recursive: true });
  fs.renameSync(webApp, standaloneManifest);
  env.DSH_INSTALL_DIR = path.join(standalone, 'dsh');
  fs.mkdirSync(env.DSH_INSTALL_DIR);
  assert.equal(JSON.parse(run('audit-compat', 0, '--json')).definedBy.chat, 1);
  assert.equal(JSON.parse(run('audit-align', 0, ...fromDump)).preset.byAlias.cordis.runsAs, 'standard');
  delete env.DSH_INSTALL_DIR;
  const unknown = JSON.parse(run('audit-compat', 1, '--json'));
  assert.deepEqual(unknown.unresolvedBy, { chat: 1, cordis: 1 });
  assert.deepEqual(unknown.orphanBy, {});
  const unknownDump = JSON.parse(run('audit-align', 1, ...fromDump));
  assert.equal(unknownDump.preset.buckets.unresolved, 1);
  assert.equal(unknownDump.preset.buckets.orphan, 0);
  assert.match(run('audit-compat', 1), /DSH_INSTALL_DIR/);
  for (const file of [chat, cordis]) fs.rmSync(path.dirname(file), { recursive: true });
  console.log('✓ 离线与 dump 识别不同宿主的 chat 与 cordis，显式定义优先，缺少清单时标为待确认');
  const files = Object.keys(map.aliases).map((preset, i) => {
    const file = i === 7 ? session('文~😀', preset, true, '~6587~007E~D83D~DE00') : session('s' + i, preset, i % 2 === 1);
    return { file, preset, target: aliasCandidates(map, preset)[0], before: fs.readFileSync(file) };
  });
  const script = 'retarget-session-presets';
  const apply = ['--apply', '--force', '--yes'];
  run('migrate-legacy-preset-ids', 3, '--apply');
  run('migrate-legacy-preset-ids', 3, '--revert=unused');
  const plain = path.join(path.dirname(files[0].file), 'session.v5.jsonl');
  fs.writeFileSync(plain, '{}\n');
  assert.match(run(script, 0), /跳过（未压缩 .jsonl）：1/);
  assert.equal(JSON.parse(run('audit-align', 1, '--json')).sessions, files.length - 1);
  fs.unlinkSync(plain);
  const stale = files[0].file.replace('.v4.', '.v3.');
  fs.writeFileSync(stale, frame({ type: 'session', id: 's0', cwd: '/fixture', version: 3, agentPreset: 'stale-only' }));
  assert.equal(JSON.parse(run('audit-compat', 0, '--json')).sessionFiles, files.length);
  assert.equal(JSON.parse(run('audit-align', 0, '--json')).storage.staleGenerations, 1);
  fs.unlinkSync(stale);
  for (const audit of ['audit-align', 'audit-compat']) {
    const missing = run(audit, 1, '--json', '--dump', path.join(home, 'secret-dump.yml'));
    assert.ok(JSON.parse(missing).configError);
    assert.doesNotMatch(missing, /secret-dump|--fixture--/);
  }
  assert.match(run('audit-align', 0, '--json', '--include-private'), /--fixture--/);
  // 通过管道读取大报告，即使审计以 1 退出也必须输出完整 JSON。
  const longTitle = '标题'.repeat(65000);
  const large = session('large-report', 'unknown', false);
  fs.appendFileSync(large, frame({ type: 'session/title', data: { title: longTitle } }));
  for (const audit of ['audit-align', 'audit-compat']) {
    const result = JSON.parse(run(audit, 1, '--json', '--include-private'));
    const found = (result.rows ?? result.orphanSessions).some(row => row.title === longTitle);
    assert.ok(found, audit + ' 应输出完整标题');
  }
  fs.rmSync(path.dirname(large), { recursive: true });
  const dry = run(script, 0);
  for (const { file, before, preset, target } of files) {
    assert.ok(dry.includes(preset + ' → ' + target));
    assert.deepEqual(fs.readFileSync(file), before);
  }
  run(script, 2, ...apply, '--to', map.canonical);
  run(script, 2, ...apply, '--revert');
  run(script, 2, ...apply, '--ids', '--force');
  run(script, 2, ...apply, '--revert', home);
  run(script, 2, ...apply, '--id', files[0].preset);
  run(script, 2, ...apply, '--ids=unknown');
  run(script, 2, ...apply, '--ids', files[0].preset, '--ids', files[1].preset);
  run(script, 2, ...apply, '--profile');
  run(script, 2, ...apply, '--dump=   ');
  run('doctor', 2, '--fix', '--patch');
  run('tune-runtime', 2, '--apply', '--revert');
  run('tune-runtime', 2, '--profile', 'web', '--profile', 'other');
  run('merge-presets', 2, '--patch', patch, '--only', map.canonical + ',' + map.canonical);
  run('merge-presets', 2, '--patch', patch, '--only', map.canonical + ',');
  assert.ok(!fs.existsSync(path.join(home, 'backups')));
  fs.writeFileSync(patch, '- id: flash-presets\n  config:\n    alias: true\n');
  assert.equal(JSON.parse(run('audit-compat', 0, '--json')).counts.aliased, files.length);
  fs.writeFileSync(patch, '- id: flash-presets\n  config:\n    alias:\n      enabled: false\n');
  for (const audit of ['audit-align', 'audit-compat']) {
    const report = JSON.parse(run(audit, 1, '--json'));
    assert.equal(report.aliasLayer, false);
    assert.equal((report.counts ?? report.preset.buckets).unresolved, files.length);
  }
  assert.match(run('doctor', 1, '--sessions'), /未确认可用的会话预设.*balance/);
  fs.writeFileSync(patch, '[]\n');
  env.DSH_FLASH_PRESETS_ALIAS = '0';
  assert.equal(JSON.parse(run('audit-compat', 1, '--json')).counts.unresolved, files.length);
  delete env.DSH_FLASH_PRESETS_ALIAS;
  for (const rel of ['lib/bundle.js', 'lib/hybrid.js']) {
    const mod = path.join(installed, rel);
    fs.unlinkSync(mod);
    for (const audit of ['audit-align', 'audit-compat']) run(audit, 1, '--json');
    assert.match(run('doctor', 1, '--sessions'), /无法核实/);
    run(script, 1, ...apply);
    fs.copyFileSync(path.join(repo, rel), mod);
  }
  const entry = path.join(installed, 'lib', 'alias-plugin.js');
  fs.unlinkSync(entry);
  assert.equal(JSON.parse(run('audit-compat', 1, '--json')).aliasLayer, false);
  fs.copyFileSync(path.join(repo, 'lib', 'alias-plugin.js'), entry);
  const workspace = path.join(home, 'workspace.json');
  const escaped = path.basename(path.dirname(files[7].file));
  fs.writeFileSync(workspace, JSON.stringify({ sessionIds: [escaped, 's0'], archived: ['s0'] }));
  const audit = JSON.parse(run('audit-align', 0, '--json'));
  assert.equal(audit.visibility.listed, 1);
  assert.equal(audit.visibility.unlisted, files.length - 2);
  assert.equal(audit.visibility.unlistedWithContent, audit.rows.filter(r => r.events >= 2 && ![escaped, 's0'].includes(r.dirSid)).length);
  assert.equal(audit.titles.missingVisible, 1);
  fs.writeFileSync(workspace, JSON.stringify({ sessionIds: ['文~😀'], archived: [escaped] }));
  const archived = JSON.parse(run('audit-align', 0, '--json'));
  assert.equal(archived.visibility.archived, 1);
  assert.equal(archived.titles.missingVisible, 0);
  fs.unlinkSync(workspace);
  const ids = audit.aliases;
  for (const { preset, target } of files) assert.equal(ids[preset], target);
  const first = files[0].preset;
  const head = frame({ type: 'session', id: 's0', cwd: '/fixture', version: 4, agentPreset: map.canonical });
  const event = Buffer.from(JSON.stringify({ type: 'agent-preset/selected', data: { agentPreset: first, label: '中文' } }) + '\n');
  const cut = event.indexOf('中') + 1;
  const split = Buffer.concat([head, zlib.zstdCompressSync(event.subarray(0, cut)), zlib.zstdCompressSync(event.subarray(cut))]);
  fs.writeFileSync(files[0].file, split);
  assert.equal(readEffectivePreset(files[0].file).effective, first);
  for (const audit of ['audit-align', 'audit-compat']) {
    run(audit, 0, '--json', '--profile=web', '--dsh-home=' + home);
    run(audit, 2, '--no-alias', '--alias-layer');
    run(audit, 2, '--profile');
  }
  run(script, 1, ...apply, '--ids', first);
  assert.deepEqual(fs.readFileSync(files[0].file), split);
  const unfinished = Buffer.concat([head, zlib.zstdCompressSync(event.subarray(0, -1))]);
  fs.writeFileSync(files[0].file, unfinished);
  for (const audit of ['audit-align', 'audit-compat']) run(audit, 1, '--json');
  run(script, 1, ...apply, '--ids', first);
  assert.deepEqual(fs.readFileSync(files[0].file), unfinished);
  // 第十三轮 P3-18：空首帧（仅 "\n"）绝不能被跳过从而把第 1 帧误当 session header
  const emptyFirstFrame = Buffer.concat([zlib.zstdCompressSync(Buffer.from('\n')), head]);
  fs.writeFileSync(files[0].file, emptyFirstFrame);
  assert.throws(() => readEffectivePreset(files[0].file), /首帧/);
  const corrupt = Buffer.concat([files[0].before, zlib.zstdCompressSync(Buffer.from('{"type":"agent-preset/selected",\n'))]);
  fs.writeFileSync(files[0].file, corrupt);
  for (const audit of ['audit-align', 'audit-compat']) run(audit, 1, '--json');
  assert.match(run('doctor', 1, '--sessions'), /无法读取 1 个会话/);
  run(script, 1, ...apply, '--ids', first);
  assert.deepEqual(fs.readFileSync(files[0].file), corrupt);
  fs.writeFileSync(files[0].file, frame({ type: 'session', id: 's0', cwd: '/elsewhere', version: 4, agentPreset: first }));
  run(script, 1, ...apply, '--ids', first);
  const misplaced = frame({ type: 'session', id: 'other', version: 4, agentPreset: first });
  fs.writeFileSync(files[0].file, misplaced);
  run(script, 1, ...apply, '--ids', first);
  assert.deepEqual(fs.readFileSync(files[0].file), misplaced);
  fs.writeFileSync(files[0].file, files[0].before);
  fs.writeFileSync(patch, "- insert:\n    - id: user-row\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: " + first + "\n");
  run(script, 1, ...apply, '--ids', first);
  fs.writeFileSync(patch, '- id: preset-' + files[0].target + '\n  disabled: true\n');
  run(script, 1, ...apply, '--ids', first);
  // 只有 insert 才创建新行。对不存在的行写 name/config 不会注册预设。
  const phantom = "- id: missing-row\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: phantom\n";
  fs.writeFileSync(patch, phantom);
  assert.ok(!JSON.parse(run('audit-compat', 0, '--json')).roster.includes('phantom'));
  run(script, 1, ...apply, '--to', 'phantom', '--ids', first, '--confirm-override');
  const insert = "  insert:\n    - id: child-row\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: child-preset\n";
  const group = '- insert:\n    - id: custom-group\n      group: true\n';
  const nested = '- id: custom-group\n' + insert;
  for (const missing of [nested, '- id: flash-presets\n' + insert, group + nested + '- id: custom-group\n  disabled: true\n']) {
    fs.writeFileSync(patch, missing);
    assert.ok(!JSON.parse(run('audit-compat', 0, '--json')).roster.includes('child-preset'));
  }
  run(script, 1, ...apply, '--to', 'child-preset', '--ids', first, '--confirm-override');
  fs.writeFileSync(patch, group + nested);
  assert.ok(JSON.parse(run('audit-compat', 0, '--json')).roster.includes('child-preset'));
  assert.deepEqual(fs.readFileSync(files[0].file), files[0].before);
  assert.ok(!fs.existsSync(path.join(home, 'backups')));
  fs.writeFileSync(patch, '[]\n');
  run(script, 0, ...apply);
  run(script, 0, ...apply);
  for (const { file, target, preset } of files) {
    const info = readEffectivePreset(file);
    assert.equal(info.effective, target);
    assert.equal(info.header.meta.agentPreset, preset);
  }
  const backups = path.join(home, 'backups');
  assert.equal(fs.readdirSync(backups).length, 1);
  const dir = path.join(backups, fs.readdirSync(backups)[0]);
  const manifest = path.join(dir, 'manifest.json');
  const index = JSON.parse(fs.readFileSync(manifest));
  const revert = ['--revert', dir, '--force'];
  const migrated = files.map(x => fs.readFileSync(x.file));
  fs.appendFileSync(files[0].file, frame({ type: 'user/message', data: { text: 'later' } }));
  const later = fs.readFileSync(files[0].file);
  fs.unlinkSync(files[1].file);
  const damaged = path.join(dir, index.files.find(x => x.file === files[2].file).rel);
  fs.appendFileSync(damaged, 'corrupt');
  const newer = files[3].file.replace('.v4.', '.v5.');
  fs.writeFileSync(newer, 'new generation');
  run(script, 1, ...revert);
  assert.deepEqual(fs.readFileSync(files[0].file), later);
  assert.ok(!fs.existsSync(files[1].file));
  for (const i of [2, 3]) assert.deepEqual(fs.readFileSync(files[i].file), migrated[i]);
  for (const x of files.slice(4)) assert.deepEqual(fs.readFileSync(x.file), x.before);
  fs.writeFileSync(files[0].file, migrated[0]);
  fs.writeFileSync(files[1].file, migrated[1]);
  fs.writeFileSync(damaged, files[2].before);
  fs.unlinkSync(newer);
  run(script, 0, ...revert);
  run(script, 0, ...revert);
  for (const x of files) assert.deepEqual(fs.readFileSync(x.file), x.before);
  fs.writeFileSync(manifest, JSON.stringify({ ...index, files: [{ ...index.files[0], sessionId: 'other' }] }));
  run(script, 1, ...revert);
  fs.writeFileSync(manifest, JSON.stringify({ ...index, format: 1 }));
  run(script, 1, ...revert);
  console.log('✓ 九个历史 ID、同名行、缺失目标、关闭别名、追加消息、缺失文件、损坏备份、世代与重复回滚');

  // 显式覆盖仅在已确认且目标存在时生效，回滚仍按清单中的逐项摘要核验。
  run(script, 0, ...apply, '--to', map.canonical, '--ids', first, '--confirm-override');
  assert.equal(readEffectivePreset(files[0].file).effective, map.canonical);
  const override = fs.readdirSync(backups).find(name => name !== path.basename(dir));
  run(script, 0, '--revert', path.join(backups, override), '--force');
  assert.deepEqual(fs.readFileSync(files[0].file), files[0].before);

  const noCwdDir = path.join(home, 'sessions', '_no-cwd', 'unbound');
  fs.mkdirSync(noCwdDir, { recursive: true });
  const noCwdFile = path.join(noCwdDir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(noCwdFile, frame({ type: 'session', id: 'unbound', version: 4, agentPreset: 'ptc' }));
  run('audit-align', 0, '--json');
  fs.writeFileSync(patch, '- id: preset-ptc\n  disabled: true\n');
  assert.equal(JSON.parse(run('audit-compat', 1, '--json')).orphanBy.ptc, 1);
  fs.writeFileSync(patch, '[]\n');
  const cacheDir = path.join(home, 'storages', 'session_projcache', 'sessions');
  fs.mkdirSync(cacheDir, { recursive: true });
  for (const id of ['s0', 'session-s0', '文~😀']) fs.writeFileSync(path.join(cacheDir, id + '.json'), 'cached');
  const dotFile = session('s.dot', first, false, 's.dot');
  fs.writeFileSync(path.join(cacheDir, 's.dot.json'), 'cached-dot');
  const big = '{"type":"session","id":"s0","cwd":"/fixture","version":4,"meta":{"agentPreset":"' + first +
    '","value":9007199254740993},"agentPreset":"' + first + '"}\n';
  fs.writeFileSync(files[0].file, zlib.zstdCompressSync(Buffer.from(big)));
  run(script, 0, ...apply, '--ids=' + first);
  const expectedLine = big.slice(0, big.lastIndexOf(first)) + files[0].target + '"}\n';
  assert.equal(zlib.zstdDecompressSync(fs.readFileSync(files[0].file)).toString(), expectedLine);
  for (const x of files.slice(1)) assert.deepEqual(fs.readFileSync(x.file), x.before);
  assert.equal(fs.existsSync(path.join(cacheDir, 's0.json')), false);
  assert.equal(fs.existsSync(path.join(cacheDir, 's.dot.json')), false);
  assert.equal(fs.readFileSync(path.join(cacheDir, 'session-s0.json'), 'utf8'), 'cached');
  // 单独验证 Unicode 会话 ID 投影缓存清理（P2-14）
  run(script, 0, ...apply, '--ids=' + files[7].preset);
  assert.equal(fs.existsSync(path.join(cacheDir, '文~😀.json')), false);
  fs.rmSync(path.dirname(dotFile), { recursive: true, force: true });
  console.log('✓ 筛选参数、精确字段替换、缓存归属（含点号与 Unicode ID）、无 cwd 会话、损坏日志和缺失运行模块');

  // P1-18: fl-bash.js 存在且缺 .sha256 时 doctor 必须 fail-closed（exit 1 + 明确报错）
  fs.writeFileSync(path.join(installed, 'lib', 'fl-bash.js'), '// stub\n');
  fs.mkdirSync(path.join(installed, 'vendor', 'win32-x64'), { recursive: true });
  fs.writeFileSync(path.join(installed, 'vendor', 'win32-x64', 'flash-sh.exe'), 'fake-exe');
  assert.match(run('doctor', 1), /flash-sh\.exe\.sha256 缺失或无效/);
  fs.rmSync(path.join(installed, 'vendor'), { recursive: true, force: true });
  fs.unlinkSync(path.join(installed, 'lib', 'fl-bash.js'));

  const fileList = path.join(installed, 'package-checksums.json');
  const details = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).files
    .filter(rel => rel.startsWith('docs/plugin-detail.'));
  assert.ok(details.includes('docs/plugin-detail.ru.md'));
  fs.mkdirSync(path.join(installed, 'docs'), { recursive: true });
  for (const rel of details) fs.copyFileSync(path.join(repo, rel), path.join(installed, rel));
  fs.writeFileSync(fileList, JSON.stringify(computePackageChecksums(installed)));
  for (const rel of details) {
    const file = path.join(installed, rel);
    fs.appendFileSync(file, '\nlocal change to ' + rel);
    assert.deepEqual(checkPackageIntegrity(installed).modified, [rel]);
    fs.copyFileSync(path.join(repo, rel), file);
  }
  for (const rel of details) fs.appendFileSync(path.join(installed, rel), '\nlocal change to ' + rel);
  fs.writeFileSync(path.join(installed, 'lib', 'added.js'), 'extra');
  fs.appendFileSync(entry, '\n// changes');
  for (let i = 0; i < 2; i++) run('doctor', 1, '--backup-local-edits'); // 夹具没有 DSH CLI
  const localEdits = fs.readdirSync(backups).filter(x => x.startsWith('dsh-flash-presets-'));
  assert.equal(localEdits.length, 2);
  for (const dir of localEdits) for (const rel of ['lib/added.js', 'lib/alias-plugin.js', ...details])
    assert.deepEqual(fs.readFileSync(path.join(backups, dir, rel)), fs.readFileSync(path.join(installed, rel)));
  console.log('✓ INSTALL-15 逐语言检测发布白名单内的插件详情改动，核对连续两次 doctor 备份');

  const snippet = '- id: text\n  config:\n    message: |\n' +
    '      # >>> tune-runtime: PTC 常驻运行时\n      keep this text\n      # <<< tune-runtime <<<\n' +
    '      # >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>\n      keep too\n' +
    '      # <<< dsh-flash-presets: managed block <<<\n';
  fs.writeFileSync(patch, snippet);
  run('merge-presets', 0, '--remove', '--patch', patch);
  run('tune-runtime', 0, '--revert', '--profile', 'web');
  assert.equal(fs.readFileSync(patch, 'utf8'), snippet);
  const mixed = '# >>> tune-runtime: PTC 常驻运行时\n- id: ptc-runtime\n  config:\n' +
    '    executionMode: persistent-in-memory\n- id: keep\n# <<< tune-runtime <<<\n';
  fs.writeFileSync(patch, mixed);
  run('tune-runtime', 1, '--revert', '--profile', 'web');
  run('merge-presets', 1, '--patch', patch, '--installer', '--remove');
  assert.throws(() => replacePatch(patch, snippet, '[]\n'), /已变化/);
  assert.equal(fs.readFileSync(patch, 'utf8'), mixed);
  fs.writeFileSync(patch, mixed.split('- id: keep')[0]);
  run('tune-runtime', 0, '--revert', '--profile', 'web');
  assert.equal(fs.readFileSync(patch, 'utf8').trim(), '[]');
  const literal = '- id: custom\r\n  config:\r\n    text: |+\r\n      keep  \r\n\r\n\r\n';
  fs.writeFileSync(patch, literal);
  run('merge-presets', 0, '--patch', patch, '--installer');
  assert.ok(fs.readFileSync(patch, 'utf8').startsWith(literal + '# >>>'));
  run('merge-presets', 0, '--patch', patch, '--installer', '--remove');
  assert.equal(fs.readFileSync(patch, 'utf8'), literal);
  const deps = path.join(home, 'profiles', 'node_modules');
  fs.mkdirSync(deps, { recursive: true });
  run('tune-runtime', 0, '--apply', '--no-backup');
  assert.ok(!fs.existsSync(path.join(deps, 'cordis.patch.yml')));
  assert.ok(fs.readFileSync(patch, 'utf8').startsWith(literal + '# >>>'));
  run('tune-runtime', 0, '--revert', '--no-backup');
  assert.equal(fs.readFileSync(patch, 'utf8'), literal);
  const disabled = '- id: ptc-runtime\n  disabled: true\n- id: ptc-runtime\n  config:\n    executionMode: persistent-in-memory\n';
  fs.writeFileSync(patch, disabled);
  assert.match(run('tune-runtime', 1, '--apply', '--profile', 'web'), /disabled/);
  assert.equal(fs.readFileSync(patch, 'utf8'), disabled);
  for (const deleted of ['- delete: ptc-runtime\n', '- id: ptc-runtime\n  delete: true\n']) {
    fs.writeFileSync(patch, deleted);
    const before = fs.readdirSync(profile);
    assert.match(run('tune-runtime', 1, '--apply', '--profile', 'web'), /ptc-runtime.*无法生效/);
    assert.equal(fs.readFileSync(patch, 'utf8'), deleted);
    assert.deepEqual(fs.readdirSync(profile), before);
  }
  const homePatch = path.join(home, 'cordis.patch.yml');
  fs.writeFileSync(patch, literal);
  fs.writeFileSync(homePatch, '- id: ptc-runtime\n  disabled: true\n');
  assert.match(run('tune-runtime', 1, '--apply', '--profile', 'web'), /disabled/);
  fs.writeFileSync(homePatch, '- id: ptc-runtime\n  config:\n    executionMode: per-call\n');
  assert.match(run('tune-runtime', 1, '--apply', '--profile', 'web'), /主目录/);
  fs.writeFileSync(homePatch, '- id: ptc-runtime\n  config: { executionMode: per-call }\n');
  assert.match(run('tune-runtime', 1, '--apply', '--profile', 'web'), /主目录|js-yaml/);
  fs.writeFileSync(homePatch, '- id: ptc-runtime\n  config:\n    executionMode: persistent-in-memory\n');
  assert.match(run('tune-runtime', 0, '--apply', '--profile', 'web'), /already/);
  assert.equal(fs.readFileSync(patch, 'utf8'), literal);
  // 宿主忽略目标组不存在的插入，以及与内建运行时名称不匹配的覆盖。
  fs.writeFileSync(homePatch, '- id: missing-group\n  insert:\n    - id: ptc-runtime\n      config:\n        executionMode: persistent-in-memory\n' +
    '- id: ptc-runtime\n  name: different-runtime\n  disabled: true\n');
  assert.match(run('tune-runtime', 0, '--apply', '--profile', 'web'), /patched/);
  assert.ok(fs.readFileSync(patch, 'utf8').startsWith(literal + '# >>>'));
  fs.unlinkSync(homePatch);
  fs.writeFileSync(patch, '[ ]  # empty\n');
  assert.match(run('tune-runtime', 0, '--apply', '--profile', 'web'), /patched/);
  const suffix = mixed.replace('- id: keep\n', '') + '    keep: custom\n';
  fs.writeFileSync(patch, suffix);
  run('tune-runtime', 1, '--revert', '--profile', 'web');
  assert.equal(fs.readFileSync(patch, 'utf8'), suffix);
  const prior = Buffer.from('# keep\n[]\n');
  fs.writeFileSync(patch, prior);
  run('merge-presets', 0, '--patch', patch, '--installer');
  run('tune-runtime', 0, '--apply', '--profile', 'web', '--no-backup');
  const full = fs.readFileSync(patch);
  assert.ok(full.includes('persistent-in-memory') && full.includes('managed block'));
  // P2-15: 已有 # >>> tune-runtime 块后被显式覆盖为 per-call，再次 --apply 不应产生第二个托管块
  fs.writeFileSync(patch, full.toString('utf8') + '\n- id: ptc-runtime\n  config:\n    executionMode: per-call\n');
  run('tune-runtime', 0, '--apply', '--profile', 'web', '--no-backup');
  const reapplied = fs.readFileSync(patch, 'utf8');
  assert.equal((reapplied.match(/# >>> tune-runtime: PTC 常驻运行时/g) || []).length, 1);
  assert.equal((reapplied.match(/# <<< tune-runtime <<</g) || []).length, 1);
  fs.writeFileSync(patch, full);
  const malformed = Buffer.concat([full, Buffer.from('# <<< tune-runtime <<<\n')]);
  fs.writeFileSync(patch, malformed);
  run('merge-presets', 1, '--patch', patch, '--installer', '--remove');
  assert.deepEqual(fs.readFileSync(patch), malformed);
  fs.writeFileSync(patch, full);
  run('merge-presets', 0, '--patch', patch, '--installer', '--remove');
  assert.equal(fs.readFileSync(patch, 'utf8').trim(), '# keep\n[]');
  const snapshots = fs.readdirSync(profile).filter(f => /^cordis\.patch\.yml\.bak-\d/.test(f))
    .map(f => fs.readFileSync(path.join(profile, f)));
  assert.ok(snapshots.some(b => b.equals(prior)) && snapshots.some(b => b.equals(full)));
  const invalidUtf8 = Buffer.from([35, 32, 254, 10, 91, 93, 10]);
  fs.writeFileSync(patch, invalidUtf8);
  run('merge-presets', 1, '--patch', patch, '--installer');
  assert.deepEqual(fs.readFileSync(patch), invalidUtf8);
  console.log('✓ 额外文件备份、连续备份、保留多行正文、旧常驻块、异常块与并发修改');

  const exe = path.join(home, 'source.exe');
  const cache = path.join(home, 'runtime');
  fs.writeFileSync(exe, 'fixture');
  const hash = sha256File(exe);
  assert.throws(() => stageRuntimeBinary(exe, hash, 'relative-dir'), /Invalid runtime/);
  const redirected = path.join(home, 'runtime-link');
  fs.mkdirSync(cache);
  fs.symlinkSync(cache, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => stageRuntimeBinary(exe, hash, path.join(redirected, 'nested')), /Invalid runtime/);
  assert.equal(fs.existsSync(path.join(cache, 'nested')), false);
  fs.unlinkSync(redirected);
  const a = stageRuntimeBinary(exe, hash, cache);
  const b = stageRuntimeBinary(exe, hash, cache);
  assert.notEqual(a.bin, b.bin);
  fs.writeFileSync(exe, 'new contents');
  assert.equal(sha256File(a.bin), hash);
  assert.throws(() => stageRuntimeBinary(exe, hash, cache), /mismatch/);
  a.release();
  assert.ok(fs.existsSync(b.bin));
  b.release();
  assert.deepEqual(fs.readdirSync(cache), []);
  console.log('✓ 两个独立运行副本、摘要不符拒绝启动和清理');

  fs.writeFileSync(patch, '- id: compaction-basic\n  config:\n    thresholdRatio: 0.51\n    retainTokens: 15100\n    auto: false\n');
  run('merge-presets', 0, '--patch', patch);
  run('verify-runtime', 0, patch);
  run('verify-runtime', 1, patch, '--defaults');
  fs.writeFileSync(patch, fs.readFileSync(patch, 'utf8').replaceAll('thresholdRatio: 0.51', 'thresholdRatio: 1.7'));
  run('verify-runtime', 1, patch);

  // 用最终插件树校验，不以注释、同名行、禁用组或另一份 config.id 代替有效定义。
  {
    const bundle = fs.readFileSync(path.join(repo, 'cordis.patch.yml'), 'utf8');
    const fixture = path.join(home, 'runtime-config.yml');
    const target = map.canonical;
    const probe = path.join(repo, 'tools/probe/alias-vs-config.mjs');
    const checkConfig = (name, text, expected) => {
      fs.writeFileSync(fixture, text);
      run('verify-runtime', expected, fixture);
      const check = spawnSync(process.execPath, [probe, fixture], { cwd: home, env, encoding: 'utf8', windowsHide: true });
      assert.equal(check.status, expected, name + ': ' + check.stdout + check.stderr);
    };
    checkConfig('发行包', bundle, 0);
    checkConfig('自定义行 ID', bundle.replace('- id: preset-' + target + '\n', '- id: custom-row\n'), 0);
    checkConfig('禁用预设', bundle + '\n- id: preset-' + target + '\n  disabled: True\n', 1);
    checkConfig('错误的插件名', bundle.replace("name: '@deepseek-ai/dsh-agent-preset'", "name: 'other'"), 1);
    checkConfig('修改 config.id', bundle.replace('        id: ' + target + '\n', '        id: other\n'), 1);
    checkConfig('禁用运行时行', bundle + '\n- id: flash-presets\n  disabled: true\n', 1);
    checkConfig('别名关闭', bundle + '\n- id: flash-presets\n  config:\n    alias:\n      enabled: false\n', 1);
    checkConfig('别名启用状态无法确定', bundle + '\n- id: flash-presets\n  config:\n    alias: !!js conditionalAlias\n', 1);
    checkConfig('错名运行时行', bundle.replace("name: 'dsh-flash-presets'", "name: 'unrelated'"), 1);
    checkConfig('仅在注释中提及别名', bundle.replace('- id: flash-presets\n', '- id: unrelated\n') + '\n# flash-presets-alias\n', 1);
    checkConfig('重复预设', bundle + "\n- insert:\n    - id: extra\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: " + target + '\n', 1);
    checkConfig('禁用父组', bundle.replace('- insert:\n', '- insert:\n    - id: parent\n      group: true\n      disabled: true\n- id: parent\n  insert:\n'), 1);
    console.log('✓ INSTALL-10 合成校验与别名探针对错名、错误 ID、禁用行及组、注释、重复和关闭别名均拒绝');
  }

  // 在同一份独立安装上切换 CLI。只提供 --version，避免调用开发机的真实宿主。
  const bin = path.join(home, 'dsh-bin');
  fs.mkdirSync(bin);
  const win = process.platform === 'win32';
  const cli = path.join(bin, win ? 'dsh.cmd' : 'dsh');
  // 第一次 dump 成功但复核时宿主不可用，不能把未经验证的修改当作成功。
  fs.writeFileSync(cli, win
    ? '@echo off\r\nif exist dump-once exit /b 1\r\necho ok>dump-once\r\necho - id: ptc-runtime\r\n'
    : '#!/bin/sh\nif [ -f dump-once ]; then exit 1; fi\necho ok > dump-once\necho "- id: ptc-runtime"\n', { mode: 0o755 });
  env.PATH = bin;
  fs.writeFileSync(patch, '[]\n');
  assert.match(run('tune-runtime', 1, '--apply', '--no-backup', '--profile', 'web'), /无法再次调用 dump-config.*已回滚/);
  assert.equal(fs.readFileSync(patch, 'utf8'), '[]\n');
  env.PATH = '';
  const installFor = version => {
    fs.writeFileSync(cli, win ? '@echo ' + version + '\r\n' : '#!/bin/sh\necho ' + version + '\n', { mode: 0o755 });
    env.PATH = bin;
    try {
      run('merge-presets', 0, '--patch', patch, '--installer');
      run('verify-runtime', 0, patch);
    }
    finally { env.PATH = ''; }
    return fs.readFileSync(patch, 'utf8');
  };
  fs.writeFileSync(patch, '[]\n');
  const rc4 = installFor('0.3.0-rc.4');
  assert.match(rc4, /@deepseek-ai\/dsh-agent-tool-presentation/);
  assert.doesNotMatch(rc4, /retainTail:|compactionRetries:/);
  const alpha = installFor('0.4.0-alpha.1');
  assert.match(alpha, /@deepseek-ai\/dsh-tool-registry-ptc/);
  assert.doesNotMatch(alpha, /dsh-agent-tool-presentation|compactionRetries:|!!js/);
  assert.match(alpha, /retainTail: true/);
  fs.writeFileSync(patch, alpha.replace(/^ +retainTail: true\r?\n/m, ''));
  run('verify-runtime', 1, patch);
  fs.writeFileSync(patch, alpha.replace(/^( +)retainTail: true/m, '$1compactionRetries: 1\n$&'));
  run('verify-runtime', 1, patch);
  assert.equal(installFor('0.3.0-rc.4'), rc4);
  const rc2 = installFor('0.4.0-rc.2');
  assert.match(rc2, /retainTail: false\n +quoteTokens: 5000/);
  const quoted = installFor('0.4.1-alpha.1');
  assert.match(quoted, /retainTail: false\n +quoteTokens: 5000/);
  assert.equal(installFor('0.4.0-rc.2'), rc2);
  const optOut = '- id: compaction-basic\n  config: {retainTail: false}\n';
  fs.writeFileSync(patch, optOut + rc4);
  const custom = installFor('0.4.0-alpha.1');
  assert.ok(custom.startsWith(optOut));
  assert.match(custom, /^ +retainTail: false$/m);
  assert.equal(installFor('0.4.0-alpha.1'), custom);
  console.log('✓ 独立安装在 RC4 和 Alpha 间切换 PTC，校验保留开关并尊重手动关闭');

  const meta = { versions: ['0.4.2', '0.5.0-rc.7'], 'dist-tags': { latest: '0.4.2', next: '0.5.0-rc.7' } };
  for (const v of ['0.4.1', '0.5.0-rc.6', '0.5.0-rc.7']) assert.ok(checkVersion(v, 'next', meta));
  assert.equal(checkVersion('0.5.0-rc.8', 'next', meta), null);
  assert.equal(checkVersion('0.5.0', 'latest', meta), null);
  assert.ok(checkVersion('0.5.0-rc.8', 'latest', meta));
  assert.ok(checkVersion('0.5.0-rc.8', '--dry-run', meta));
  assert.equal(checkVersion('0.5.0-rc.8', 'beta', meta), null);
  assert.throws(() => checkVersion('0.5.0-rc.8', 'next', { ...meta, 'dist-tags': { next: '' } }));
  const checkOnly = spawnSync(process.execPath, [path.join(repo, 'scripts/check-publish-version.mjs'), '0.5.0-rc.6', 'next', '--dry-run'],
    { input: JSON.stringify(meta), encoding: 'utf8', windowsHide: true });
  assert.equal(checkOnly.status, 1);
  assert.ok(compareVersions('0.5.0-rc.10', '0.5.0-rc.9') > 0);
  assert.ok(compareVersions('0.5.0-rc.10', '0.5.0') < 0);
  assert.ok(checkVersion('0.5.0-rc.6', 'next', { ...meta, 'dist-tags': {} }));
  assert.ok(checkVersion('0.4.5-alpha1', 'next', { versions: ['0.4.4', '0.4.5-alpha2'], 'dist-tags': { latest: '0.4.4' } }));
  assert.equal(checkVersion('0.4.5-alpha3', 'next', { versions: ['0.4.4', '0.4.5-alpha2'], 'dist-tags': { latest: '0.4.4' } }), null);
  assert.throws(() => checkVersion('0.5.0-rc.01', 'next', meta));
  console.log('✓ 自定义压缩配置、默认值检查、非法阈值与发布版本序');
} finally {
  if (path.dirname(home) === tmpRoot && path.basename(home).startsWith('fp-upgrade-'))
    fs.rmSync(home, { recursive: true, force: true });
}
