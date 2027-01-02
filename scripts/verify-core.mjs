#!/usr/bin/env node
// 核心运行时与组合行单测（core / bundle / row-overrides / compaction / package-integrity / fl-bash-row）。
import { coreStatus } from "../lib/core.js";
import core from "../lib/core.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgJ = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

const problems = [];
const check = (ok, label, detail) => {
  if (ok) console.log("  ✓ " + label);
  else problems.push(label + (detail ? "：" + detail : ""));
};

function toolsWith(names) {
  const defs = new Map(names.map((n) => [n, { name: n }]));
  return {
    get: (n) => defs.get(n),
    executable: (n) => defs.get(n),
    register() { throw new Error("test stub: register 不该被调用"); },
  };
}

function mount(tools, enabled = true) {
  const logs = [];
  const info = console.info;
  const warn = console.warn;
  console.info = (...a) => logs.push(a.join(" "));
  console.warn = (...a) => logs.push(a.join(" "));
  const child = { tools, agents: { list: () => [] }, on: () => {} };
  const ctx = { inject: (names, cb) => cb(child), effect: (fn) => { fn(); }, get: () => undefined };
  try {
    core.apply(ctx, { toolConcurrency: { enabled } });
  } finally {
    console.info = info;
    console.warn = warn;
  }
  return logs;
}

// ① 结构：独立行、不注入宿主特有的服务
check(core && typeof core.apply === "function", "core 有 apply()");
check(Array.isArray(core.inject) && core.inject.join(",") === "tools,agents", "core 只 inject tools,agents", JSON.stringify(core.inject));
check(!(core.inject || []).some((n) => n === "webServer" || n === "systemPrompt"), "core 不依赖 webServer / systemPrompt");

// ② 仅显式启用时添加标记
delete process.env.DSH_FLASH_PRESETS_CONCURRENCY;
core.apply({ effect: f => f() }, {});
check(!coreStatus().installed && !coreStatus().active, "默认使用宿主的并发声明");
const okLogs = mount(toolsWith(["glob", "grep", "read"]));
const line = okLogs.find((l) => l.includes(`[tool-concurrency] v${pkgJ.version} 生效`)) || "";
check(line.length > 0, "装上即打出一行带版本的「生效」日志", okLogs.join(" | ").slice(0, 160));
check(/targets=glob,grep/.test(line), "日志里写明 targets=glob,grep", line);
check(/witness=glob=true grep=true/.test(line), "日志里 witness 为 true（调度器判据）", line);
check(coreStatus().active === true, "状态下 active=true");

// ③ 关掉必须显性
process.env.DSH_FLASH_PRESETS_CONCURRENCY = "0";
const offLogs = mount(toolsWith(["glob", "grep"]));
check(offLogs.some((l) => /未启用/.test(l) && /DSH_FLASH_PRESETS_CONCURRENCY/.test(l)), "关掉时打出「未启用 + 原因」", offLogs.join(" | ").slice(0, 160));
check(coreStatus().active === false, "关掉后 active=false");
delete process.env.DSH_FLASH_PRESETS_CONCURRENCY;

// ④ 工具还没注册：说清原因，不假装成功（warmup 在 1.2 s 后，捕获窗口要盖住它）
const missingLogs = [];
const info0 = console.info;
const warn0 = console.warn;
console.info = (...a) => missingLogs.push(a.join(" "));
console.warn = (...a) => missingLogs.push(a.join(" "));
try {
  mount(toolsWith(["read"]));
  await new Promise((r) => setTimeout(r, 1400));
} finally {
  console.info = info0;
  console.warn = warn0;
}
check(missingLogs.some((l) => /未生效/.test(l) && /工具尚未注册/.test(l)), "工具缺失时打「未生效 + 原因」", missingLogs.join(" | ").slice(0, 160));


// ⑤ 组合配置：核心行与冻结预设在行级（6 空格缩进）不可为 disabled
const composedPath = fileURLToPath(new URL("../cordis.patch.yml", import.meta.url));
const composed = (await readFile(composedPath, "utf8")).replace(/\r\n/g, "\n");
const rowBlocks = composed.split(/\n(?=- insert:)/);
const rowOf = (id) => rowBlocks.find((b) => new RegExp("^(?:\\s*)- id: " + id.replace(/[-]/g, "\\-") + "$", "m").test(b));
for (const id of ["flash-presets", "preset-flash-lean-ptc-v3-5", "preset-flash-lean-ptc-v3-5-balance"]) {
  const b = rowOf(id);
  check(!!b, "组合配置里有 " + id + " 这一行");
  if (b) check(!/^ {6}disabled: true/m.test(b), id + " 不是 disabled（行级）");
}
for (const retired of ["preset-flash-lean-ptc-v3", "preset-flash-lean-ptc-v3-7", "preset-flash-lean-ptc-v3-balance", "preset-flash-lean-ptc-v3-6"]) {
  check(!rowOf(retired), "组合配置里不再注册已退役/删除的预设行 " + retired + "（不显示在 GUI）");
}

// ⑥ 单行组合（flash-presets）与旧行覆盖换算断言
for (const old of ["flash-presets-core", "flash-presets-alias", "plan-mode-ui", "delivery-gate"]) {
  check(!new RegExp("^\\s*- id: " + old + "$", "m").test(composed), "组合配置里不再有旧行 " + old);
}
const ro = await import("../lib/row-overrides.js");
const flashRow = rowOf("flash-presets") || "";
const expectBlock = ["      config:", ...Object.entries(ro.BUNDLE_DEFAULTS).flatMap(([k, v]) => {
  const entries = Object.entries(v);
  return entries.length === 0
    ? ["        " + k + ": {}"]
    : ["        " + k + ":", ...entries.map(([k2, v2]) => "          " + k2 + ": " + v2)];
})].join("\n");
check(flashRow.includes("name: 'dsh-flash-presets'") && flashRow.includes(expectBlock), "flash-presets 行指向包根且默认值 = BUNDLE_DEFAULTS", flashRow.slice(0, 400));
{
  const c = ro.collectRowOverrides([
    { id: "delivery-gate", config: { enabled: true, scripts: ["v.sh"] } },
    { id: "flash-presets-core", config: { toolConcurrency: { enabled: false } } },
    { id: "flash-presets-alias", disabled: true },
    { id: "plan-mode-ui", disabled: true, config: { lagTurns: 5, enabled: true } },
    { id: "flash-presets", config: { deliveryGate: { maxRounds: 4 }, alias: { enabled: true } } },
    { insert: [{ id: "delivery-gate", name: "x" }] },
    { id: "unrelated", disabled: true },
  ]);
  const e = ro.effectiveConfig({ toolConcurrency: { enabled: true }, deliveryGate: { enabled: false, maxRounds: 2 } }, c);
  check(c.found.length === 4, "旧行覆盖识别 4 处（insert 与无关行不算）", JSON.stringify(c.found.map((f) => f.id)));
  check(e.deliveryGate.enabled === true && e.deliveryGate.scripts[0] === "v.sh" && e.deliveryGate.maxRounds === 4, "delivery-gate 旧覆盖生效，新 id 覆盖优先", JSON.stringify(e.deliveryGate));
  check(e.toolConcurrency.enabled === false, "flash-presets-core 的 toolConcurrency.enabled=false 沿用");
  check(e.planMode.enabled === false && e.planMode.lagTurns === 5, "plan-mode-ui 的 disabled:true → 计划模式关、其余配置保留", JSON.stringify(e.planMode));
  check(e.alias.enabled === true, "新 id 上显式 alias.enabled=true 压过旧行 disabled");
  const e2 = ro.effectiveConfig({ deliveryGate: { enabled: true } }, ro.collectRowOverrides([]));
  check(e2.toolConcurrency.enabled === false && e2.hybridGuidance.enabled === false && e2.alias.enabled === true && e2.planMode.enabled === true && e2.deliveryGate.maxRounds === 2,
    "用户整段替换新行 config 时，缺的键回落到组合包默认值", JSON.stringify(e2));
  const js = ro.collectRowOverrides([{ id: "delivery-gate", disabled: { __expr: "process.platform" } }]);
  check(js.found.length === 1 && /无法换算/.test(js.found[0].note || ""), "!!js 形式的 disabled 不静默吞掉，带说明");
  // D-P1-1 回归：旧行 disabled: false 不得把默认关闭的 delivery-gate 打开，也不得压过先前的 config.enabled: false
  const dgFalse = ro.effectiveConfig({}, ro.collectRowOverrides([{ id: "delivery-gate", disabled: false }]));
  const replaced = ro.collectRowOverrides([
    { id: "delivery-gate", disabled: true, config: { enabled: true, scripts: ["old.sh"], maxRounds: 5 } },
    { id: "delivery-gate", config: { enabled: true, scripts: ["new.sh"] } },
    { id: "delivery-gate", disabled: false },
    { id: "flash-presets-core", config: { toolConcurrency: { enabled: false } } },
    { id: "flash-presets-core", config: {} },
  ]);
  assert.deepEqual(replaced.legacy.deliveryGate, { enabled: true, scripts: ["new.sh"] });
  assert.equal(ro.effectiveConfig({}, replaced).toolConcurrency.enabled, false);
  assert.equal(ro.effectiveConfig({}, replaced).deliveryGate.maxRounds, 2);
  check(dgFalse.deliveryGate.enabled === false, "delivery-gate 旧行 disabled:false 不静默启用默认关闭的交付门", JSON.stringify(dgFalse.deliveryGate));
  const fsOffThenFalse = ro.collectRowOverrides([{ id: "flash-sh", config: { enabled: false } }, { id: "flash-sh", disabled: false }]);
  check(fsOffThenFalse.legacy.flashSh?.enabled === false, "flash-sh 先 config.enabled:false 再 disabled:false 保持关闭", JSON.stringify(fsOffThenFalse.legacy.flashSh));
  // Audit 8：磁盘 !!js 占位节点不得覆盖 Cordis 已求值的 received 字段
  const jsKeep = ro.effectiveConfig(
    { deliveryGate: { enabled: true, maxRounds: 3, scripts: ["custom.sh"] } },
    ro.collectRowOverrides([
      { id: "delivery-gate", disabled: true, config: { enabled: false, maxRounds: 9 } },
      { id: "flash-presets", config: { deliveryGate: { enabled: { __jsExpr: "process.env.X === '1'" }, scripts: [{ __jsExpr: "'custom.sh'" }], maxRounds: 3 } } },
    ]),
  );
  check(jsKeep.deliveryGate.enabled === true && jsKeep.deliveryGate.maxRounds === 3 && jsKeep.deliveryGate.scripts?.[0] === "custom.sh",
    "row-overrides：新行 !!js 字段（含数组内节点）压过旧行且不覆盖 Cordis 已求值的 received", JSON.stringify(jsKeep.deliveryGate));
  // D1-P1-1：同 id: flash-presets 后层 patch 整段替换前层（对齐 Cordis applyPatches，不复活已删键）
  const ownReplace = ro.collectRowOverrides([
    { id: "flash-presets", config: { deliveryGate: { enabled: true }, compaction: { mode: "late" } } },
    { id: "flash-presets", config: { compaction: { mode: "eager" } } },
  ]);
  check(ownReplace.own.compaction?.mode === "eager" && ownReplace.own.deliveryGate === undefined,
    "row-overrides：后层 flash-presets patch 按 Cordis 语义整段替换前层", JSON.stringify(ownReplace.own));
  // 用户顶层 compaction-basic 手动配置采集（按 Cordis patch 语义后写覆写前写）
  const cb = ro.collectRowOverrides([
    { id: "compaction-basic", config: { thresholdRatio: 0.7, retainTokens: 30000 } },
    { id: "compaction-basic", config: { thresholdRatio: 0.8, auto: false } },
  ]);
  check(cb.compactionBasic && cb.compactionBasic.thresholdRatio === 0.8 && cb.compactionBasic.auto === false && cb.compactionBasic.retainTokens === undefined,
    "row-overrides：采集顶层 compaction-basic 手动配置（后写替换前写）", JSON.stringify(cb.compactionBasic));
  // 第十四轮 P2-05：Object.prototype 属性名（toString / constructor / hasOwnProperty）不得命中 LEGACY_ROWS 污染 legacy["undefined"]
  for (const config of [null, false, 42, "reset", []]) {
    const clear = ro.collectRowOverrides([
      { id: "flash-presets-core", disabled: true, config: { toolConcurrency: { enabled: false } } },
      { id: "flash-presets", config: { toolConcurrency: { enabled: false } } },
      { id: "compaction-basic", config: { thresholdRatio: 0.5 } },
      { id: "delivery-gate", config: { enabled: true } },
      { id: "flash-presets-core", config, disabled: null },
      { id: "flash-presets", config }, { id: "compaction-basic", config }, { id: "delivery-gate", config },
    ]);
    assert.deepEqual(clear.own, {});
    assert.deepEqual(clear.legacy, {});
    assert.equal(clear.compactionBasic, null);
    assert.equal(ro.effectiveConfig({}, clear).toolConcurrency.enabled, false);
  }
  assert.equal(ro.collectRowOverrides([{ id: "flash-presets-core", config: { toolConcurrency: { enabled: false } } },
    { id: "flash-presets-core", disabled: null }]).legacy.toolConcurrency.enabled, false);
  check(true, "row-overrides：清空 config/disabled 复位，省略 config 保留旧值");
  {
    const matching = { id: "flash-presets", name: "dsh-flash-presets", config: { alias: { enabled: true } } };
    const cfg = ro.collectRowOverrides([
      { id: "flash-presets-alias", disabled: true }, matching,
      { ...matching, name: "wrong-package", config: { alias: { enabled: false } } },
      { id: "compaction-basic", config: { retainTokens: 17000 } },
      { id: "compaction-basic", name: "wrong-package", config: null },
    ]);
    assert.equal(ro.effectiveConfig({}, cfg).alias.enabled, true);
    assert.equal(cfg.compactionBasic.retainTokens, 17000);
    check(true, "NAME 错名条件行不覆盖前层，正确名称仍优先于兼容行");
  }

  const protoHit = ro.collectRowOverrides([
    { id: "toString", disabled: true, config: { enabled: false } },
    { id: "constructor", config: { maxRounds: 9 } },
    { id: "hasOwnProperty", disabled: true },
  ]);
  check(protoHit.found.length === 0 && Object.keys(protoHit.legacy).length === 0 && !Object.hasOwn(protoHit.legacy, "undefined") && ro.LEGACY_ROWS.toString === undefined,
    "第十四轮 P2-05：LEGACY_ROWS 防原型链命中（toString/constructor 不污染 legacy）", JSON.stringify(protoHit));
  // 第十四轮 P3-5：Windows 上 readUserPatches 去重大小写不敏感（patchPath 与 home/cordis.patch.yml 仅大小写不同时只加载一次）
  {
    const os = await import("node:os");
    const roDir = fs.mkdtempSync(path.join(os.tmpdir(), "fp-ro-dedup-"));
    try {
      fs.writeFileSync(path.join(roDir, "package.json"), '{"type":"module"}\n');
      fs.copyFileSync(path.join(root, "lib", "row-overrides.js"), path.join(roDir, "row-overrides.js"));
      const bootDir = path.join(roDir, "node_modules", "@deepseek-ai", "dsh-app-boot");
      fs.mkdirSync(bootDir, { recursive: true });
      fs.writeFileSync(path.join(bootDir, "package.json"), '{"name":"@deepseek-ai/dsh-app-boot","type":"module","exports":"./index.js"}\n');
      fs.writeFileSync(path.join(bootDir, "index.js"), 'export const calls = []; export function loadOptionalPatches(_app, file) { calls.push(file); return [{ id: "delivery-gate", config: { enabled: true } }]; }\n');
      const roCopy = await import(pathToFileURL(path.join(roDir, "row-overrides.js")).href);
      const bootCopy = await import(pathToFileURL(path.join(bootDir, "index.js")).href);
      const homeDir = path.join(roDir, "HomeDir");
      const upperPatch = path.join(homeDir.toUpperCase(), "CORDIS.PATCH.YML");
      const res = await roCopy.readUserPatches({
        get: (k) => k === "profileContext" ? { patchPath: upperPatch, home: homeDir } : undefined,
      });
      if (process.platform === "win32") {
        check(res.ok === true && bootCopy.calls.length === 1 && res.patches.length === 1,
          "第十四轮 P3-5：Windows 上 readUserPatches 大小写不敏感去重 patchPath 与 home/cordis.patch.yml",
          JSON.stringify({ calls: bootCopy.calls, count: res.patches.length }));
      } else {
        check(res.ok === true && bootCopy.calls.length === 2,
          "第十四轮 P3-5：非 Windows 保留大小写区分路径", JSON.stringify(bootCopy.calls));
      }
    } finally {
      fs.rmSync(roDir, { recursive: true, force: true });
    }
  }
}
{
  const os = await import("node:os");
  const isoHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-core-bundle-"));
  const prevHome = process.env.DSH_HOME;
  process.env.DSH_HOME = isoHome;
  try {
  const bundle = await import("../lib/bundle.js");
  check(Array.isArray(bundle.inject) && bundle.inject.length === 0, "flash-presets 行本身 inject 为空（桌面端缺 webServer 也立即运行）");
  const mounted = [];
  const logs = [];
  const fakeCtx = { get: () => undefined, plugin: (p, cfg) => { mounted.push({ name: p && p.name, inject: p && p.inject, cfg }); } };
  const saved = { info: console.info, warn: console.warn, error: console.error };
  console.info = console.warn = console.error = (...a) => logs.push(a.join(" "));
  try { await bundle.apply(fakeCtx, ro.BUNDLE_DEFAULTS); } finally { Object.assign(console, saved); }
  const st = bundle.bundleState();
  check(st.features.alias === "mounted" && st.features.core === "mounted" && st.features.promptCache === "mounted", "别名层、优化 A 与前缀缓存稳定器不受其他子模块加载失败影响", JSON.stringify(st.features));
  check(st.compaction && st.compaction.mode === "eager" && st.compaction.auto === true && st.compaction.thresholdRatio === 0.25 && st.compaction.retainTokens === 20000 && st.compaction.source === "default", "默认自动压缩配置为 eager（auto=true, 0.25, 20000）", JSON.stringify(st.compaction));
  check(logs.some((l) => /没能读取 profile 补丁/.test(l)), "读不到 profile 补丁时显性告警（不静默跳过旧覆盖）");
  const effectiveById = st.presetCompactionById;
  check(effectiveById['flash-lean-ptc-v3-5'].thresholdRatio === 0.25 &&
    effectiveById['flash-lean-ptc-v3-5-balance'].thresholdRatio === 0.35 &&
    Object.keys(effectiveById).length === 2 &&
    Object.values(effectiveById).every(x => x.retainTokens === 20000 && x.sources.thresholdRatio === 'default'),
    '组合包按会话预设区分默认压缩配置（v3.5=0.25 / v3.5 balance=0.35）');
  const aliasMount = mounted.find((m) => m.name === "dsh-flash-presets/alias");
  check(!!aliasMount && JSON.stringify(aliasMount.inject) === '["agentPresets"]', "别名层作为子插件只 inject agentPresets");
  const coreMount = mounted.find((m) => m.name === "flash-presets-core");
  check(!!coreMount && coreMount.cfg.toolConcurrency.enabled === false && st.features.hybridGuidance === "off", "优化 A 子插件拿到 toolConcurrency 配置");
  const pcMount = mounted.find((m) => m.name === "dsh-flash-presets/prompt-cache");
  check(!!pcMount && JSON.stringify(pcMount.inject) === '["systemPrompt"]', "前缀缓存稳定器作为子插件只 inject systemPrompt（CLI/Web/桌面通用）");
  const shellMount = mounted.find((m) => m.name === "dsh-flash-presets/shell-preference");
  check(shellMount && typeof shellMount.cfg.enabled === "boolean", "组合行独立挂载 Shell 隔离，关闭时仍能撤回旧指令");
  for (const [k, v] of Object.entries(st.features)) {
    if (k === "planMode" || k === "deliveryGate") check(v === "mounted" || /^load-failed/.test(v), k + " 已挂载或明确记为 load-failed", v);
  }
  // Audit 8：布尔 false 简写禁用子功能（如 planMode: false）不再崩溃或静默忽略；dispose 清理 lastState
  const mountedFalse = [];
  const cleanups = [];
  const fakeCtxFalse = {
    get: () => undefined,
    effect: (fn) => { const d = fn(); if (typeof d === "function") cleanups.push(d); },
    plugin: (p, cfg) => { mountedFalse.push({ name: p && p.name, cfg }); },
  };
  const saved2 = { info: console.info, warn: console.warn, error: console.error };
  console.info = console.warn = console.error = () => {};
  try { await bundle.apply(fakeCtxFalse, { ...ro.BUNDLE_DEFAULTS, planMode: false, alias: false, preferFlBash: false }); } finally { Object.assign(console, saved2); }
  const stFalse = bundle.bundleState();
  check(stFalse.features.planMode === "off" && stFalse.features.alias === "off",
    "bundle.js：布尔 false 子功能开关被安全识别为 off", JSON.stringify(stFalse.features));
  if (process.env.DSH_FLASH_PRESETS_PREFER_FL_BASH !== "1") {
    check(stFalse.features.preferFlBash === "off" && mountedFalse.some(m =>
      m.name === "dsh-flash-presets/shell-preference" && m.cfg.enabled === false), "关闭 Shell 隔离仍保留撤回通道");
  }
  for (const fn of cleanups) fn();
  check(bundle.bundleState() === null, "bundle.js：dispose 当前实例后清空 lastState");
  // loader.store 中存在用户手动 compaction-basic 配置时，bundle 启动状态保留用户手动配置而不被默认 0.25 覆盖
  const cleanupsBasic = [];
  const fakeCtxBasic = {
    get: (name) => (name === "loader" ? { store: { "compaction-basic": { disabled: true, options: { id: "compaction-basic", config: { thresholdRatio: 0.8, retainTokens: 35000 } } } } } : undefined),
    effect: (fn) => { const d = fn(); if (typeof d === "function") cleanupsBasic.push(d); },
    plugin: () => {},
  };
  const saved3 = { info: console.info, warn: console.warn, error: console.error };
  console.info = console.warn = console.error = () => {};
  try { await bundle.apply(fakeCtxBasic, ro.BUNDLE_DEFAULTS); } finally { Object.assign(console, saved3); }
  const stBasic = bundle.bundleState();
  check(Object.values(stBasic.presetCompactionById).every(x => x.thresholdRatio === 0.8 &&
    x.retainTokens === 35000 && x.sources.thresholdRatio === 'compaction-basic'), '顶层手动压缩参数对两张现役卡都有效');
  check(stBasic.compaction && stBasic.compaction.mode === "custom" && stBasic.compaction.thresholdRatio === 0.8 && stBasic.compaction.retainTokens === 35000 && stBasic.compaction.source === "compaction-basic",
    "bundle.js：保留用户顶层 compaction-basic 手动配置（即使宿主行 disabled:true）", JSON.stringify(stBasic.compaction));
  // 重叠热重载场景：旧实例重复 dispose 不得擦掉新实例的 lastState；销毁当前实例才清空
  for (const fn of cleanups) fn();
  check(bundle.bundleState() === stBasic, "bundle.js：旧实例延迟 dispose 不擦除新实例 lastState");
  for (const fn of cleanupsBasic) fn();
  check(bundle.bundleState() === null, "bundle.js：dispose 新实例后清空 lastState");
  const top = {};
  const legacyCtx = { ...fakeCtxBasic, get: (name) => name === "loader" ? {
    root: top, entries: () => [
      { parent: {}, options: { id: "compaction-basic", config: { thresholdRatio: 0.1 } } },
      { parent: top, options: { id: "compaction-basic", config: { thresholdRatio: 0.6 } } },
    ],
  } : undefined };
  await bundle.apply(legacyCtx, ro.BUNDLE_DEFAULTS);
  check(bundle.bundleState().compaction.thresholdRatio === 0.6, "loader.entries 只取旧宿主顶层的 compaction-basic");
  for (const fn of cleanupsBasic) fn();
  // 回归：bundle.js dispose 同步释放 agent/created 与 agent/pre-step 监听器（防热重载泄漏）
  {
    const preStepDisposed = [];
    const createdDisposed = [];
    const cleanupsPreStep = [];
    const fakeCtxPreStep = {
      get: () => undefined,
      on: (ev) => {
        if (ev === "agent/pre-step") return () => { preStepDisposed.push(ev); };
        if (ev === "agent/created") return () => { createdDisposed.push(ev); };
        return () => {};
      },
      effect: (fn) => { const d = fn(); if (typeof d === "function") cleanupsPreStep.push(d); },
      plugin: () => {},
    };
    const savedPre = { info: console.info, warn: console.warn, error: console.error };
    console.info = console.warn = console.error = () => {};
    try { await bundle.apply(fakeCtxPreStep, ro.BUNDLE_DEFAULTS); } finally { Object.assign(console, savedPre); }
    for (const fn of cleanupsPreStep) fn();
    check(createdDisposed.length === 1 && preStepDisposed.length === 1,
      "bundle.js：dispose 同步释放 agent/created 与 agent/pre-step 监听器",
      JSON.stringify({ createdDisposed, preStepDisposed }));
  }
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    fs.rmSync(isoHome, { recursive: true, force: true });
  }
}

// 运行时的限制要同时覆盖 SDK 和执行，不能污染其他预设或放宽宿主权限。
{
  const shell = await import("../lib/shell-preference.js");
  const { coordinator } = await import("../lib/fl-bash/coordinator.js");
  const { PRESET_IDS } = await import("../lib/preset-catalog.js");
  const on = ro.BUNDLE_DEFAULTS.preferFlBash;
  const off = { enabled: false };
  const force = { DSH_FLASH_PRESETS_PREFER_FL_BASH: "1" };
  check(shell.isEnabled(on, {}, "win32", "x64") && !shell.isEnabled(off, {}, "win32", "x64")
    && shell.isEnabled(off, force, "win32", "x64")
    && !shell.isEnabled(on, { DSH_FLASH_PRESETS_PREFER_FL_BASH: "0" }, "win32", "x64"),
    "Shell 隔离默认开，环境开关优先于配置");
  check(!shell.isEnabled(on, force, "linux", "x64") && !shell.isEnabled(on, force, "win32", "arm64"),
    "环境开关不越过 Windows x64 限制");

  for (const modern of [false, true]) {
    const host = modern ? "0.3" : "0.2";
    const events = new Map();
    const installed = new Map([["pwsh", { name: "pwsh" }], ["read", { name: "read" }]]);
    const bash = { name: "fl_bash" };
    const listeners = [];
    let guard, section;
    let added = 0, lifted = 0;
    const change = () => events.get("tools/change")?.();
    const settle = async () => { change(); await Promise.resolve(); await Promise.resolve(); };
    const visible = (name, agent) => agent?.deny.has(name) ? undefined : installed.get(name);
    const make = preset => {
      const agent = { ctx: { preset }, deny: new Set() };
      agent.ctx.tools = {
        restrict({ deny }) {
          if (!modern && deny.some(n => !installed.has(n))) throw Error("unknown inherited tool");
          for (const n of deny) agent.deny.add(n);
          added++;
          change();
          return () => {
            for (const n of deny) agent.deny.delete(n);
            lifted++;
            change();
          };
        },
      };
      return agent;
    };
    const agents = [make(PRESET_IDS[0]), make("other")];
    const [first, control] = agents;
    const ctx = {
      agents: { list: () => agents.slice() },
      agentPresets: { composedPreset: c => c.preset },
      on: (name, fn) => events.set(name, fn),
      effect: fn => { listeners.push(fn()); },
      systemPrompt: {
        getSectionOrder: () => 100,
        section: s => { section = s; },
      },
      tools: {
        get: modern ? () => undefined : visible,
        guard: fn => { guard = fn; },
        selectBaseRoot: modern ? () => ({
          bindings: (agent, step) => {
            if (step !== undefined) throw Error("premature step snapshot");
            return [...installed.values()].filter(t => visible(t.name, agent));
          },
        }) : undefined,
      },
      logger: { warn: m => { throw Error(m); } },
    };
    shell.apply(ctx, on);
    check(section.name === "flash-presets:prefer-fl-bash" && section.text === "", host + " 撤回旧指令，无偏好正文");
    check(!first.deny.size && !guard({ agent: first, name: "pwsh" }), host + " 缺少 Bash 时保留原生工具");
    installed.set("fl_bash", { name: "fl_bash" });
    await settle();
    check(!first.deny.size, host + " 同名第三方 Bash 不触发隔离");
    installed.set("fl_bash", bash);
    change(); // DSH 先发事件，注册返回后组件才认领工具。
    coordinator().ours.add(bash);
    await Promise.resolve();
    for (const id of PRESET_IDS.slice(1)) {
      const agent = make(id);
      agents.push(agent);
      events.get("agent/created")({ agent });
    }
    const flash = agents.filter(a => a !== control);
    const assembly = { sections: [{ name: "tool:pwsh", text: "PS" }, { name: "plan:policy", text: "PLAN" }] };
    const assemble = agent => events.get("system-prompt/assemble")(assembly, { agent }, () => assembly);
    const filtered = await assemble(first);
    check(filtered.sections[0].text === "" && filtered.sections[1] === assembly.sections[1]
      && await assemble(control) === assembly && assembly.sections[0].text === "PS",
      host + " 只对已隔离会话撤回 tool:pwsh 提示，不修改共享提示或其他会话");
    check(flash.every(a => !visible("pwsh", a) && visible("fl_bash", a) === bash && visible("read", a))
      && !control.deny.size, host + " 现役预设首次绑定即隔离，其他预设和非 Shell 工具不变");
    installed.set("pwsh7", { name: "pwsh7" });
    await settle();
    check(flash.every(a => !visible("pwsh7", a)) && visible("pwsh7", control), host + " 限制后注册的 pwsh7");
    const count = added;
    await settle();
    check(count === added && added === PRESET_IDS.length * (modern ? 1 : 2), host + " tools/change 不重复创建限制");
    check(["pwsh", "pwsh7", "powershell", "powershell7"].every(name =>
      guard({ name, agent: first }) && !guard({ name, agent: control }))
      && !guard({ name: "fl_bash", agent: first }) && !guard({ name: "read", agent: first }),
      host + " 执行守卫仅阻止目标会话的 PowerShell 调用");
    first.deny.add("fl_bash");
    await settle();
    check(!visible("pwsh", first) && !visible("fl_bash", first), host + " 宿主禁止 Bash 不会开放 PowerShell");
    first.ctx.preset = "other";
    await settle();
    check(visible("pwsh", first) && !visible("fl_bash", first) && !guard({ name: "pwsh", agent: first }),
      host + " 切出预设仅解除自身限制");
    const removed = make(PRESET_IDS[0]);
    agents.push(removed);
    events.get("agent/created")({ agent: removed });
    await settle();
    check(!visible("pwsh", removed), host + " 新建会话立即隔离");
    agents.pop();
    events.get("agent/disposed")({ agent: removed });
    check(!removed.deny.size && !guard({ name: "pwsh", agent: removed }), host + " 会话回收清理限制");
    installed.delete("fl_bash");
    await settle();
    check(await assemble(first) === assembly, host + " 卸载后恢复 PowerShell 提示");
    check(agents.every(a => visible("pwsh", a)) && lifted === added, host + " 卸载 Bash 时各限制精确撤回一次");
    installed.set("fl_bash", bash);
    await settle();
    check(!visible("pwsh", agents.at(-1)), host + " 重装后恢复隔离");
    change();
    for (const dispose of listeners) dispose();
    await Promise.resolve();
    check(added === lifted && agents.every(a => visible("pwsh", a)), host + " 待处理事件不会在插件卸载后重新限制");
    section = undefined;
    events.clear();
    shell.apply(ctx, off);
    check(!events.size && section.text === "", host + " 开关关闭只撤回旧提示");
  }

  // 0.3 仅预设根（无全局根）：selectBaseRoot(undefined) 抛 ToolRegistryUnavailableError 时，
  // 单会话禁用 fl_bash 仍须通过预设根无作用域绑定保持 PowerShell 隔离；卸载 fl_bash 后才撤回。
  {
    const events = new Map();
    const installed = new Map([["pwsh", { name: "pwsh" }], ["read", { name: "read" }]]);
    const bash = { name: "fl_bash" };
    coordinator().ours.add(bash);
    installed.set("fl_bash", bash);
    const listeners = [];
    let guard;
    const change = () => events.get("tools/change")?.();
    const settle = async () => { change(); await Promise.resolve(); await Promise.resolve(); };
    const visible = (name, agent) => agent?.deny.has(name) ? undefined : installed.get(name);
    const agent = { ctx: { preset: PRESET_IDS[0] }, deny: new Set() };
    agent.ctx.tools = {
      restrict({ deny }) {
        for (const n of deny) agent.deny.add(n);
        change();
        return () => { for (const n of deny) agent.deny.delete(n); change(); };
      },
    };
    const presetRoot = {
      bindings: (scope, step) => {
        if (step !== undefined) throw Error("premature step snapshot");
        return [...installed.values()].filter(t => visible(t.name, scope));
      },
    };
    const ctx = {
      agents: { list: () => [agent] },
      agentPresets: { composedPreset: c => c.preset },
      on: (name, fn) => events.set(name, fn),
      effect: fn => { listeners.push(fn()); },
      systemPrompt: { getSectionOrder: () => 100, section: () => {} },
      tools: {
        get: () => { throw Error("no global root"); },
        guard: fn => { guard = fn; },
        selectBaseRoot: scope => {
          if (!scope) throw Object.assign(new Error("The selected tool registry is unavailable"), { name: "ToolRegistryUnavailableError" });
          return presetRoot;
        },
      },
      logger: { warn: m => { throw Error(m); } },
    };
    shell.apply(ctx, on);
    await settle();
    check(!visible("pwsh", agent) && Boolean(guard({ agent, name: "pwsh" })), "0.3 仅预设根：初始即隔离 PowerShell");
    agent.deny.add("fl_bash");
    await settle();
    check(!visible("pwsh", agent) && !visible("fl_bash", agent) && Boolean(guard({ agent, name: "pwsh" })),
      "0.3 仅预设根：单会话禁用 fl_bash 不撤销 PowerShell 隔离与执行守卫");
    installed.delete("fl_bash");
    await settle();
    check(visible("pwsh", agent) && !guard({ agent, name: "pwsh" }),
      "0.3 仅预设根：真正卸载 fl_bash 后恢复 PowerShell");
    for (const dispose of listeners) dispose();
  }
}

// ⑥b 自动压缩配置与包内完整性检查（默认 0.25，不覆盖用户手动配置）
{
  const cc = await import("../lib/compaction-config.js");
  const rDef = cc.resolveCompactionConfig(undefined, {});
  check(rDef.mode === "eager" && rDef.auto === true && rDef.thresholdRatio === 0.25 && rDef.retainTokens === 20000 && rDef.source === "default" && rDef.warnings.length === 0, "compaction 默认值：eager / auto=true / 0.25 / 20000");
  const rOff = cc.resolveCompactionConfig(undefined, { DSH_FLASH_PRESETS_COMPACTION: "off" });
  check(rOff.mode === "off" && rOff.auto === false && rOff.thresholdRatio === 0.25 && rOff.source === "env", "compaction env=off 关自动压缩");
  const rLate = cc.resolveCompactionConfig({ mode: "late" }, {});
  check(rLate.mode === "late" && rLate.auto === true && rLate.thresholdRatio === 0.9 && rLate.source === "profile", "compaction profile mode=late → 0.9");
  const rUserBasic = cc.resolveCompactionConfig({}, {}, { thresholdRatio: 0.8, retainTokens: 32000, auto: false });
  check(rUserBasic.mode === "off" && rUserBasic.auto === false && rUserBasic.thresholdRatio === 0.8 && rUserBasic.retainTokens === 32000 && rUserBasic.source === "compaction-basic", "compaction 保留顶层 compaction-basic 手动配置");
  const rProfileOverBasic = cc.resolveCompactionConfig({ mode: "late" }, {}, { thresholdRatio: 0.6, retainTokens: 32000, auto: false });
  check(rProfileOverBasic.mode === "late" && rProfileOverBasic.auto === true && rProfileOverBasic.thresholdRatio === 0.9 && rProfileOverBasic.retainTokens === 32000 && rProfileOverBasic.source === "profile+compaction-basic", "compaction flash-presets 优先于 compaction-basic，未写项继续沿用 compaction-basic");
  check(rProfileOverBasic.sources.auto === "profile" && rProfileOverBasic.sources.thresholdRatio === "profile"
    && rProfileOverBasic.sources.retainTokens === "compaction-basic", "诊断逐项区分预设的压缩档位与用户自定义保留量");
  const rEnvOver = cc.resolveCompactionConfig({ mode: "off", thresholdRatio: 0.5 }, { DSH_FLASH_PRESETS_COMPACTION: "late", DSH_FLASH_PRESETS_COMPACTION_RATIO: "0.75", DSH_FLASH_PRESETS_COMPACTION_RETAIN: "15000" }, { thresholdRatio: 0.8 });
  check(rEnvOver.auto === true && rEnvOver.thresholdRatio === 0.75 && rEnvOver.retainTokens === 15000 && rEnvOver.source === "env", "compaction 环境变量优先于 profile 与 compaction-basic 配置");
  const rBad = cc.resolveCompactionConfig({ mode: "invalid", thresholdRatio: 2, retainTokens: -1 }, { DSH_FLASH_PRESETS_COMPACTION: "wat", DSH_FLASH_PRESETS_COMPACTION_RATIO: "0" }, { thresholdRatio: -0.5, retainTokens: "abc", auto: "no" });
  check(rBad.auto === true && rBad.thresholdRatio === 0.25 && rBad.retainTokens === 20000 && rBad.warnings.length >= 7, "compaction 非法配置安全回退至 0.25 并输出告警", JSON.stringify(rBad.warnings));
  // Audit 8：非布尔 auto 显性告警、mode=off + auto=true 冲突告警、超大 retainTokens 拒收
  const rAutoStr = cc.resolveCompactionConfig({ mode: "late", auto: "false" }, {});
  check(rAutoStr.auto === true && rAutoStr.warnings.some((w) => /auto/.test(w)), "compaction 非布尔 auto 输出告警并回退", JSON.stringify(rAutoStr));
  const rConflict = cc.resolveCompactionConfig({ mode: "off", auto: true }, {});
  check(rConflict.auto === true && rConflict.warnings.some((w) => /auto=true/.test(w)), "compaction mode=off 与 auto=true 冲突输出告警", JSON.stringify(rConflict));
  const rUnsafeInt = cc.resolveCompactionConfig({ retainTokens: 1e20 }, {});
  check(rUnsafeInt.retainTokens === 20000 && rUnsafeInt.warnings.some((w) => /retainTokens/.test(w)), "compaction 超出安全整数的 retainTokens 拒收并回退", JSON.stringify(rUnsafeInt));

  const pi = await import("../lib/package-integrity.js");
  const os = await import("node:os");
  const tmpPkg = fs.mkdtempSync(path.join(os.tmpdir(), "fp-int-"));
  const tmpBak = fs.mkdtempSync(path.join(os.tmpdir(), "fp-bak-"));
  try {
    fs.mkdirSync(path.join(tmpPkg, "lib"), { recursive: true });
    fs.writeFileSync(path.join(tmpPkg, "cordis.patch.yml"), "original\n");
    fs.writeFileSync(path.join(tmpPkg, "lib", "a.js"), "export const a = 1;\n");
    const manifest = pi.computePackageChecksums(tmpPkg);
    fs.writeFileSync(path.join(tmpPkg, pi.MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n");
    const clean = pi.checkPackageIntegrity(tmpPkg);
    check(clean.ok === true && clean.modified.length === 0 && clean.checked === 2, "package-integrity：未改动时通过", JSON.stringify(clean));
    fs.writeFileSync(path.join(tmpPkg, "cordis.patch.yml"), "user-edited\n");
    const dirty = pi.checkPackageIntegrity(tmpPkg);
    check(dirty.ok === false && dirty.modified.length === 1 && dirty.modified[0] === "cordis.patch.yml", "package-integrity：手工改动包内文件被准确检出", JSON.stringify(dirty));
    const backed = pi.backupModifiedFiles(tmpPkg, dirty.modified, tmpBak);
    check(backed.length === 1 && fs.readFileSync(backed[0].dest, "utf8") === "user-edited\n", "package-integrity：backupModifiedFiles 准确备份改动文件");
    // 第十四轮 P2-07：backupRoot 尚不存在时自动建目录并完整备份，且拒绝祖先符号链接逃逸
    const nonexistentBak = path.join(tmpBak, "fresh-backup", "nested");
    const backedFresh = pi.backupModifiedFiles(tmpPkg, ["cordis.patch.yml", "lib/a.js"], nonexistentBak);
    check(backedFresh.length === 2
      && fs.readFileSync(path.join(nonexistentBak, "cordis.patch.yml"), "utf8") === "user-edited\n"
      && fs.readFileSync(path.join(nonexistentBak, "lib", "a.js"), "utf8") === "export const a = 1;\n",
      "第十四轮 P2-07：backupRoot 不存在时 backupModifiedFiles 自动创建并成功备份（不再静默返回 []）",
      JSON.stringify(backedFresh));
    {
      const outsideTarget = fs.mkdtempSync(path.join(os.tmpdir(), "fp-bak-out-"));
      const symParent = path.join(tmpBak, "link-out");
      let symCreated = false;
      try { fs.symlinkSync(outsideTarget, symParent, process.platform === "win32" ? "junction" : "dir"); symCreated = true; } catch {}
      try {
        if (symCreated) {
          const escapedBak = pi.backupModifiedFiles(tmpPkg, ["cordis.patch.yml"], path.join(symParent, "sub"));
          check(escapedBak.length === 0 && !fs.existsSync(path.join(outsideTarget, "sub")),
            "第十四轮 P2-07：backupRoot 祖先含符号链接时拒绝创建与写入", JSON.stringify(escapedBak));
        }
      } finally {
        fs.rmSync(outsideTarget, { recursive: true, force: true });
      }
    }
    // Audit 8：未登记的额外 lib/*.js 检出；损坏/空清单 fail-closed (ok=false)；路径穿越被拒
    fs.writeFileSync(path.join(tmpPkg, "cordis.patch.yml"), "original\n");
    fs.writeFileSync(path.join(tmpPkg, "lib", "injected.js"), "export const evil = 1;\n");
    const withExtra = pi.checkPackageIntegrity(tmpPkg);
    check(withExtra.ok === false && Array.isArray(withExtra.extra) && withExtra.extra.includes("lib/injected.js"),
      "package-integrity：检出未登记的额外 lib/*.js 文件", JSON.stringify(withExtra));
    fs.rmSync(path.join(tmpPkg, "lib", "injected.js"));
    fs.writeFileSync(path.join(tmpPkg, pi.MANIFEST_FILE), "{bad-json");
    const badManifest = pi.checkPackageIntegrity(tmpPkg);
    check(badManifest.ok === false && badManifest.skipped === "invalid-manifest",
      "package-integrity：清单 JSON 损坏时返回 ok=false", JSON.stringify(badManifest));
    fs.writeFileSync(path.join(tmpPkg, pi.MANIFEST_FILE), JSON.stringify({ files: { "../escape.js": "0".repeat(64) } }));
    const escapeManifest = pi.checkPackageIntegrity(tmpPkg);
    check(escapeManifest.ok === false && escapeManifest.modified.includes("../escape.js"),
      "package-integrity：清单含路径穿越条目时标记为异常", JSON.stringify(escapeManifest));
  } finally {
    fs.rmSync(tmpPkg, { recursive: true, force: true });
    fs.rmSync(tmpBak, { recursive: true, force: true });
  }
}

// ⑦ fl-bash 独立组件行断言（随包副本、默认开启、跨平台跳过、旧写法换算、协调器意向）
{
  // 随包发行（用户决定：8 MB 不算负担，从 npm 装 presets 就能直接启用）：实现与 exe 在包里，不再依赖单独的 fl-bash 包
  check(!pkgJ.optionalDependencies?.["fl-bash"] && !pkgJ.dependencies?.["fl-bash"] && !pkgJ.optionalDependencies?.["dsh-flash-sh"], "不依赖单独的 fl-bash 包（随包发行）", JSON.stringify(pkgJ.optionalDependencies ?? {}));
  check(pkgJ.files.includes("vendor/") && pkgJ.files.includes("lib/") && !pkgJ.files.some((f) => /^plugins/.test(f)), "files 带 vendor/（flash-sh.exe）与 lib/（lib/fl-bash.js），不带 plugins/", JSON.stringify(pkgJ.files));
  check(pkgJ.files.includes("docs/plugin-detail.ru.md") && fs.existsSync(path.join(root, "docs", "plugin-detail.ru.md")), "files 包含俄语插件详情页 docs/plugin-detail.ru.md");
  check(!pkgJ.os && !pkgJ.cpu && !pkgJ.dsh?.bundle?.platforms, "presets 本身不限平台（exe 随包下载，只在 Windows x64 上注册工具）");
  check(/sync-fl-bash\.mjs/.test(pkgJ.scripts.prepack) && /sync-fl-bash\.mjs --check/.test(pkgJ.scripts.verify), "prepack 同步、verify 校验 fl-bash 随包副本");
  {
    const crypto = await import("node:crypto");
    const syncPairs = [
      ["lib/index.js", "lib/fl-bash.js"],
      ["lib/fl-bash/env.js", "lib/fl-bash/env.js"],
      ["lib/fl-bash/approval-ui.js", "lib/fl-bash/approval-ui.js"],
      ["lib/fl-bash/spill.js", "lib/fl-bash/spill.js"],
    ["lib/fl-bash/runtime-bin.js", "lib/fl-bash/runtime-bin.js"],
      ["lib/fl-bash/standby.js", "lib/fl-bash/standby.js"],
      ["lib/fl-bash/jobs.js", "lib/fl-bash/jobs.js"],
      ["lib/fl-bash/monitor.js", "lib/fl-bash/monitor.js"],
      ["lib/fl-bash/coordinator.js", "lib/fl-bash/coordinator.js"],
      ["vendor/win32-x64/flash-sh.exe", "vendor/win32-x64/flash-sh.exe"],
      ["vendor/win32-x64/flash-sh.exe.sha256", "vendor/win32-x64/flash-sh.exe.sha256"],
      ["NOTICE", "vendor/win32-x64/NOTICE"],
      ["THIRD_PARTY_LICENSES.md", "vendor/win32-x64/THIRD_PARTY_LICENSES.md"],
      ["THIRD_PARTY_LICENSE_TEXTS.txt", "vendor/win32-x64/THIRD_PARTY_LICENSE_TEXTS.txt"],
    ];
    let same = true;
    for (const [from, to] of syncPairs) {
      const a = path.join(root, "plugins", "flash-sh", from), b = path.join(root, to);
      if (!fs.existsSync(b) || Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) !== 0) { same = false; check(false, to + " 与 plugins/flash-sh/" + from + " 一致"); }
    }
    if (same) check(true, "lib/fl-bash.js、vendor/win32-x64/flash-sh.exe 及其第三方许可与 plugins/flash-sh 逐字节一致（单一来源）");
    const exe = fs.readFileSync(path.join(root, "vendor", "win32-x64", "flash-sh.exe"));
    const sha = crypto.createHash("sha256").update(exe).digest("hex");
    check(fs.readFileSync(path.join(root, "vendor", "win32-x64", "flash-sh.exe.sha256"), "utf8").trim() === sha + "  flash-sh.exe", "随包 exe 与 .sha256 一致", sha);
  }
  const flashPkg = JSON.parse(fs.readFileSync(path.join(root, "plugins", "flash-sh", "package.json"), "utf8"));
  check(flashPkg.name === "fl-bash", "plugins/flash-sh 的包名是 fl-bash", flashPkg.name);
  check(ro.BUNDLE_DEFAULTS.flashSh === undefined && !/flashSh:/.test(composed), "flash-presets 行不再有 flashSh 子功能");
  const flRow = rowOf("fl-bash") || "";
  check(/- id: fl-bash\n\s+name: 'dsh-flash-presets\/fl-bash'\n\s+config:\n\s+enabled: true/.test(composed), "组合配置里有单独的 fl-bash 组件行（默认 enabled: true）", flRow.slice(0, 200));
  for (const lang of ["zh", "en", "ru"]) {
    const m = JSON.parse(fs.readFileSync(path.join(root, "locale", lang + ".json"), "utf8"));
    const d = String(m?.meta?.description || "");
    check(d.length > 0 && !/v3\.6|v3\.7|0\.36|Five presets|五个预设/.test(d) && /v3\.5/.test(d) && /balance/.test(d),
      "locale/" + lang + ".json：插件页主简介仅宣传现役两张预设（v3.5 / v3.5 balance），不残留 v3.6/v3.7", d.slice(0, 120));
    check(typeof m?.meta?.detail === "string" && fs.existsSync(path.join(root, m.meta.detail)),
      "locale/" + lang + ".json：插件详情页路径存在（" + (m?.meta?.detail || "缺少 meta.detail") + "）");
  }
  {
    const mp = JSON.parse(fs.readFileSync(path.join(root, "marketplace", "plugin.json"), "utf8"));
    const combined = String(mp?.description || "") + "\n" + String(mp?.descriptionZh || "");
    check(!/v3\.6|v3\.7|0\.36|Five DSH/.test(combined) && /v3\.5/.test(combined) && /balance/.test(combined),
      "marketplace/plugin.json：中英简介与现役两张预设（v3.5 / v3.5 balance）口径一致", combined.slice(0, 120));
  }
  for (const lang of ["zh", "en", "ru"]) {
    const m = JSON.parse(fs.readFileSync(path.join(root, "locale", "fl-bash", lang + ".json"), "utf8"));
    check(m.meta && m.meta.title === "fl-bash" && typeof m.meta.description === "string" && !/默认关|[Oo]ff by default|по умолчанию выключен/i.test(m.meta.description) && /默认开启|[Oo]n by default|включ[её]н по умолчанию/i.test(m.meta.description), "locale/fl-bash/" + lang + ".json：插件页标题 fl-bash，简介写默认开启");
  }
  const row = await import("../lib/fl-bash-row.js");
  check(row.ROW_DEFAULTS.enabled === true, "fl-bash 行默认开");
  {
    const v = (x) => row.Config?.["~standard"]?.validate(x);
    const en = (x) => { const r = v(x); return r && !r.issues ? r.value.enabled : "issues:" + JSON.stringify(r && r.issues); };
    check(row.Config !== undefined && en({}) === true && en(undefined) === true && en({ approval: "off" }) === true && en({ enabled: false }) === false && en({ enabled: true }) === true,
      "本行导出的 Config：没写 enabled（含只改了别的设置）→ true；写 false 仍是 false", [en({}), en({ approval: "off" }), en({ enabled: false })].join("/"));
    const flMod = await import("../lib/fl-bash.js");
    const r0 = flMod.Config["~standard"].validate({});
    check(r0 && !r0.issues && r0.value.enabled === false, "fl-bash 自己的 Config 默认仍是关（单独安装的 fl-bash 不受影响）");
    check(row.effective({}, []).cfg.enabled === true && row.effective({ approval: "off" }, [{ id: "fl-bash", config: { approval: "off" } }]).cfg.enabled === true, "effective：没写 enabled → 默认开（含用户只在 id: fl-bash 上改了别的设置）");
  }
  const P = row.plan;
  check(P({}, {}, "win32", "x64").state === "off" && P({ enabled: true }, { DSH_FL_BASH: "0" }, "win32", "x64").state === "off" && P({ enabled: true }, { DSH_FLASH_SH: "0" }, "win32", "x64").state === "off", "plan 只认字面量 enabled: true（默认值由 effective / Config 补）；DSH_FL_BASH=0（旧名 DSH_FLASH_SH=0）压过 enabled");
  check(P({}, { DSH_FL_BASH: "1" }, "win32", "x64").load === true && P({}, { DSH_FLASH_SH: "1" }, "win32", "x64").load === true && P({}, { DSH_FL_BASH: "0", DSH_FLASH_SH: "1" }, "win32", "x64").load === false, "DSH_FL_BASH=1 打开；旧名仍认；新名优先");
  const lin = P({ enabled: true }, {}, "linux", "x64");
  check(lin.load === false && /^skipped: linux-x64$/.test(lin.state) && /只在 Windows x64/.test(lin.log), "Linux 上启用：跳过，不加载，一行 info");
  check(P({ enabled: true }, {}, "win32", "arm64").load === false, "Windows arm64：跳过");
  check(P({ enabled: true, allowNonWindows: true }, {}, "linux", "x64").load === true && P({ enabled: true }, { DSH_FL_BASH_ANY_PLATFORM: "1" }, "darwin", "arm64").load === true && P({ enabled: true }, { DSH_FLASH_SH_ANY_PLATFORM: "1" }, "darwin", "arm64").load === true, "allowNonWindows / DSH_FL_BASH_ANY_PLATFORM=1（旧名同）：开发模式照样加载");
  // 旧写法读回：flash-presets 的 config.flashSh、预览版行 id flash-sh；用户在 id: fl-bash 上写过就以它为准
  {
    let e = row.effective({ enabled: false }, [{ id: "flash-sh", config: { enabled: true, timeoutMs: 5000 } }]);
    check(e.cfg.enabled === true && e.cfg.timeoutMs === 5000 && e.found.length === 1, "旧行 flash-sh 的覆盖读回到 fl-bash 行", JSON.stringify(e));
    e = row.effective({ enabled: false }, [{ id: "flash-presets", config: { flashSh: { enabled: true } } }]);
    check(e.cfg.enabled === true && e.found.length === 1, "flash-presets 的 config.flashSh 读回到 fl-bash 行", JSON.stringify(e));
    e = row.effective({ enabled: false }, [{ id: "flash-sh", config: { enabled: true } }, { id: "flash-presets", config: { flashSh: { enabled: false } } }]);
    check(e.cfg.enabled === false, "旧行开、flash-presets.config.flashSh 关 → 后者优先");
    e = row.effective({ enabled: false }, [{ id: "flash-presets", config: { flashSh: { enabled: true } } }, { id: "fl-bash", config: { enabled: false } }]);
    check(e.cfg.enabled === false && e.found.length === 0 && e.overridden.length === 1, "用户在 id: fl-bash 上写的压过旧写法，且不再谎报沿用旧写法", JSON.stringify(e));
    e = row.effective({ enabled: false }, [{ id: "flash-sh", disabled: "yes", config: { enabled: true } }]);
    check(e.cfg.enabled === false, "旧行 flash-sh 的 disabled 不是字面量布尔 → 按关闭处理（失败即关闭）", JSON.stringify(e));
    e = row.effective({ enabled: false }, [{ id: "fl-bash-standalone", config: { enabled: true } }, { id: "flash-sh-standalone", config: { enabled: true } }]);
    check(e.cfg.enabled === false, "单独安装那一行（fl-bash-standalone / 旧 flash-sh-standalone）的覆盖不换算到本行");
    for (const [label, v] of [["字符串", { enabled: "true" }], ["数字", { enabled: 1 }]]) check(P(row.effective(v, []).cfg, {}, "win32", "x64").state === "off", "enabled 为 " + label + " → 关（只认字面量 true）");
  }
  // 挂载：用替身模块验证 owner、配置透传、失败只写 info
  const run = async (cfg, loader) => {
    row._setLoader(loader);
    const mounted = [];
    const logs = [];
    const fakeCtx = { get: () => undefined, plugin: (p, conf) => { mounted.push({ p, conf }); } };
    const saved = { info: console.info, warn: console.warn, error: console.error };
    console.info = console.warn = console.error = (...a) => logs.push(a.join(" "));
    try { await row.apply(fakeCtx, cfg); } finally { Object.assign(console, saved); row._setLoader(undefined); }
    return { mounted, logs, st: row.rowState() };
  };
  const savedEnv = {};
  for (const k of ["DSH_FL_BASH", "DSH_FLASH_SH", "DSH_FL_BASH_ANY_PLATFORM", "DSH_FLASH_SH_ANY_PLATFORM"]) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  let loads = 0;
  const owners = [];
  const stub = async () => { loads += 1; return { createPlugin: ({ owner }) => { owners.push(owner); return { name: "fl-bash", inject: ["tools"], apply() {} }; } }; };
  const intentOf = () => globalThis[Symbol.for("dsh-flash-sh/presets-intent@1")]?.state;
  let r = await run({ enabled: false }, stub);
  check(loads === 0 && r.st.state === "off" && r.mounted.length === 0, "关：不 import fl-bash");
  check(intentOf() === "none" && row.INTENT_KEY === Symbol.for("dsh-flash-sh/presets-intent@1"), "关：向独立行表态 none（独立行不必再等）", String(intentOf()));
  r = await run({ enabled: true, allowNonWindows: true, approval: "read-only" }, stub);
  check(loads === 1 && owners[0] === "dsh-flash-presets" && r.mounted[0]?.conf.approval === "read-only" && r.st.state === "mounted", "启用（开发模式）：动态 import，createPlugin({owner:'dsh-flash-presets'}) 挂载，配置原样透传", JSON.stringify(r.st));
  check(r.logs.some((l) => /\[fl-bash\] 组件 fl-bash｜mounted/.test(l)), "汇总日志带状态", r.logs.join(" | "));
  check(intentOf() === "loading", "挂上：表态 loading（claim 由 fl-bash 自己登记）", String(intentOf()));
  r = await run({ enabled: true, allowNonWindows: true }, async () => { throw new Error("Cannot find package 'fl-bash'"); });
  check(r.st.state.startsWith("unavailable") && r.logs.filter((l) => /加载不到 \.\/fl-bash\.js/.test(l)).length === 1 && intentOf() === "none", "实现文件缺失：一行 info、表态 none", JSON.stringify(r.st));
  {
    const realMod = await import("../plugins/flash-sh/lib/index.js");
    r = await run({ enabled: true, allowNonWindows: true, timeoutMs: 0 }, async () => realMod);
    check(r.st.state.startsWith("config-invalid") && r.mounted.length === 0 && intentOf() === "none" && r.logs.some((l) => /配置不合法/.test(l)), "timeoutMs:0：校验不过 → 不挂、warn、表态 none", JSON.stringify(r.st));
    r = await run({ enabled: true, allowNonWindows: true, approval: "always" }, async () => realMod);
    check(r.st.state.startsWith("config-invalid"), "approval 非法值 → config-invalid", JSON.stringify(r.st));
  }
  if (process.platform !== "win32" || process.arch !== "x64") {
    loads = 0;
    r = await run({ enabled: true }, stub);
    check(loads === 0 && r.st.state.startsWith("skipped:") && r.logs.filter((l) => /只在 Windows x64 上可用/.test(l)).length === 1, "本机（非 Windows x64）启用：不 import，一行 info", JSON.stringify(r.st));
  }
  r = await run({ enabled: true, allowNonWindows: true }, async () => ({ default: { name: "fl-bash", apply() {} } }));
  check(/版本过旧/.test(r.st.state), "装的是没有 createPlugin 的旧版：跳过并说明");
  // 第六轮审计 P1-F4：异步 loader 尚未返回时被 dispose → 不得再写 intent='loading' 或挂载插件
  {
    let releaseLoader;
    const waitLoader = () => new Promise((res) => { releaseLoader = () => res(stub()); });
    row._setLoader(waitLoader);
    const cleanups = [];
    const mountedLate = [];
    const fakeCtxD = {
      get: () => undefined,
      effect(fn) { cleanups.push(fn()); },
      plugin(p, conf) { mountedLate.push({ p, conf }); },
    };
    const saved = { info: console.info, warn: console.warn, error: console.error };
    console.info = console.warn = console.error = () => {};
    try {
      const pApply = row.apply(fakeCtxD, { enabled: true, allowNonWindows: true });
      await new Promise((res) => setTimeout(res, 20));
      for (const c of cleanups) if (typeof c === "function") c();
      if (releaseLoader) releaseLoader();
      await pApply;
    } finally {
      Object.assign(console, saved);
      row._setLoader(undefined);
    }
    check(intentOf() === "none" && mountedLate.length === 0, "P1-F4：异步 apply 期间被 dispose → intent 保持 none 且不再挂载", JSON.stringify({ intent: intentOf(), mounted: mountedLate.length }));
  }
  // 第十四轮 P3-4：旧 fiber 的 dispose 不得覆盖新活跃 fiber 的 intent 与 rowState
  {
    row._setLoader(stub);
    const cleanups1 = [];
    const cleanups2 = [];
    const saved = { info: console.info, warn: console.warn, error: console.error };
    console.info = console.warn = console.error = () => {};
    try {
      await row.apply({ get: () => undefined, effect: (fn) => cleanups1.push(fn()), plugin: () => {} }, { enabled: true, allowNonWindows: true });
      await row.apply({ get: () => undefined, effect: (fn) => cleanups2.push(fn()), plugin: () => {} }, { enabled: true, allowNonWindows: true });
      const st2 = row.rowState();
      for (const c of cleanups1) if (typeof c === "function") c();
      const intentAfterOldDispose = intentOf();
      const stAfterOldDispose = row.rowState();
      for (const c of cleanups2) if (typeof c === "function") c();
      check(intentAfterOldDispose === "loading" && stAfterOldDispose === st2 && intentOf() === "none" && row.rowState() === null,
        "第十四轮 P3-4：旧 fiber dispose 不清除新活跃 fiber 的 intent('loading')，新 fiber dispose 后再置 none",
        JSON.stringify({ intentAfterOldDispose, finalIntent: intentOf() }));
    } finally {
      Object.assign(console, saved);
      row._setLoader(undefined);
    }
  }
  for (const [k, v] of Object.entries(savedEnv)) if (v !== undefined) process.env[k] = v;
  // flash-presets 行本身不再碰 fl-bash
  const bundleSrc = fs.readFileSync(path.join(root, "lib", "bundle.js"), "utf8");
  check(!/import\(\s*['"]fl-bash|dsh-flash-sh['"]|createPlugin/.test(bundleSrc), "lib/bundle.js 不再加载 fl-bash（它是单独的组件）");
  const real = await import("../plugins/flash-sh/lib/index.js");
  check(typeof real.createPlugin === "function" && real.OWNERS["dsh-flash-presets"].priority > real.OWNERS["fl-bash"].priority && real.TOOL_NAME === "fl_bash" && real.name === "fl-bash", "fl-bash 导出 createPlugin、工具名 fl_bash，presets 的组件行优先于单独安装那一行");
}

// ⑨ #138：在没有 DSH 的 CI 中实际挂载 hybrid，通过 setRoot 取得第三方插件看到的根。
{
  const { tmpdir } = await import("node:os");
  const { instruction, ptcOnlyInstruction } = await import("../lib/hybrid-text.js");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "dsh-hybrid-"));
  try {
    const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
    write("package.json", '{"type":"module"}');
    fs.copyFileSync(path.join(root, "lib/hybrid-text.js"), path.join(dir, "hybrid-text.js"));
    const source = await readFile(path.join(root, "lib/hybrid.js"), "utf8");
    // 只替换导入路径，保留缺包判断所检查的原始包名。两种宿主用不同入口，隔离 ESM 缓存。
    function loadHybrid(ptc) {
      const modules = {
        "@deepseek-ai/dsh-tool-registry-ptc": "./" + ptc,
        "@deepseek-ai/dsh-tools/pipeline": "./native.mjs",
        "@deepseek-ai/dsh-scope": "./scope.mjs",
        "@deepseek-ai/dsh-agent-tool-presentation": "./legacy.mjs",
      };
      const file = "hybrid-" + ptc;
      write(file, source.replace(/(\bimport\s*\(\s*|\bfrom\s+)(["'])(@deepseek-ai\/[^"']+)\2/g,
        (_, prefix, quote, id) => prefix + quote + (modules[id] ?? id) + quote));
      return import(pathToFileURL(path.join(dir, file)));
    }

    const missing = id => `
      throw Object.assign(new Error("Cannot find package '${id}'"), { code: "ERR_MODULE_NOT_FOUND" });
    `;
    write("missing.mjs", missing("@deepseek-ai/dsh-tool-registry-ptc"));
    write("broken.mjs", missing("ptc-internal-dependency"));
    write("legacy.mjs", `
      export const inject = ["presentation"];
      export function apply(ctx, config) { ctx.calls.push(config); }
    `);
    const legacy = await loadHybrid("missing.mjs");
    const oldCtx = { calls: [] };
    await legacy.apply(oldCtx, { mode: "ignored" });
    assert.deepEqual(legacy.inject, ["presentation"]);
    assert.deepEqual(oldCtx.calls, [{ mode: "ptc" }]);
    await assert.rejects(loadHybrid("broken.mjs"), { code: "ERR_MODULE_NOT_FOUND", message: /ptc-internal-dependency/ });
    check(true, "hybrid：0.2 缺少独立 PTC 模块时交给宿主的 ptc 展示插件，内部缺包仍报错");

    write("scope.mjs", "export const scopeOf = ctx => ctx.presetScope;");
    write("native.mjs", `
      export class NativeToolRegistry {
        #tools = new Set();
        #sources = new Set();
        register(tool) { this.#tools.add(tool); return () => this.#tools.delete(tool); }
        include(source) { this.#sources.add(source); return () => this.#sources.delete(source); }
        get(name, scope) { return this.getAll(scope).find(t => t.name === name); }
        getAll(scope) { return [...this.#tools, ...[...this.#sources].flatMap(s => s.getAll(scope))]; }
      }
    `);
    // 私有字段要求方法和 getter 的接收者都是原实例。PTC 只接收混合层过滤后的视图。
    write("ptc.mjs", `
      export class PtcToolRegistry {
        #tag;
        #view;
        constructor(ctx, { name }) { this.ctx = ctx; this.#tag = { name }; }
        get(name) { return name === this.#tag.name ? this.#tag : undefined; }
        getAll() { return [this.#tag]; }
        register() { throw new Error("root.register 绕过了 NativeToolRegistry"); }
        include(view) {
          if (this.#view) throw new Error("root.include 绕过了 NativeToolRegistry");
          this.#view = view;
        }
        declaredBy(step) {
          this.ctx.declarationStep = step;
          return step?.declarations.includes(this.#tag) === true;
        }
        bindings(scope, step) {
          this.ctx.lookup = { scope, step };
          return this.#view.getAll(scope);
        }
        renderSdk(step) { return this.bindings(step.agent, step).map(t => t.name).join(","); }
        get programName() { return this.#tag.name; }
        customContractHelper() { return this.#tag; }
        toString() { return "PtcToolRegistry#" + this.#tag.name; }
      }
    `);
    const { PtcToolRegistry } = await import(pathToFileURL(path.join(dir, "ptc.mjs")));
    const { apply } = await loadHybrid("ptc.mjs");
    let baseRoot;
    const sections = {};
    const ctx = {
      tools: { setRoot(registry) { baseRoot = registry; } },
      systemPrompt: { getSectionOrder: () => 0, section(s) { sections[s.name] = s.text; } },
      effect(factory) { Array.from(factory()); },
    };
    await apply(ctx, {});
    const { declaredBy, bindings } = baseRoot;
    assert.equal(typeof declaredBy, "function", "#138: 混合根缺少 declaredBy");
    assert.equal(typeof bindings, "function", "#138: 混合根缺少 bindings");
    assert.equal(baseRoot.declaredBy, declaredBy, "WeakMap 绑定缓存应返回稳定引用");
    assert.equal(baseRoot instanceof PtcToolRegistry, true, "混合根应保持 instanceof PtcToolRegistry");
    assert.equal(baseRoot.constructor, PtcToolRegistry, "混合根 constructor 不得被 Object 遮蔽或改写");
    assert.equal(baseRoot.toString(), "PtcToolRegistry#run_code", "混合根 toString 不得被 Object.prototype 遮蔽");
    assert.equal("declaredBy" in baseRoot && "bindings" in baseRoot && "programName" in baseRoot, true);
    const run = baseRoot.get("run_code");
    assert.equal(baseRoot.programName, "run_code");
    assert.equal(baseRoot.customContractHelper(), run);
    const skill = { name: "skill" }, zotero = { name: "zotero_search" };
    const cua = { name: "cua" }, direct = { name: "cua_run_code" };
    const removeSkill = baseRoot.register(skill);
    const removeZotero = baseRoot.register(zotero);
    const removeCua = baseRoot.include({
      get(name, scope) { return this.getAll(scope).find(t => t.name === name); },
      getAll(scope) { return scope?.mode === "direct" ? [cua, direct] : scope?.mode === "raw" ? [cua] : []; },
    });
    for (const [mode, top, inner] of [
      ["direct", [run, skill, direct], [zotero]],
      ["off", [run], [skill, zotero]],
      ["raw", [run], [skill, zotero, cua]],
    ]) {
      const agent = { mode };
      const toolStep = { agent, declarations: baseRoot.getAll(agent) };
      assert.deepEqual(toolStep.declarations, top, mode);
      for (const tool of [run, skill, direct, zotero, cua]) {
        assert.equal(baseRoot.get(tool.name, agent), top.includes(tool) || inner.includes(tool) ? tool : undefined, mode + "/" + tool.name);
      }
      assert.equal(baseRoot.declaredBy(toolStep), true);
      assert.equal(declaredBy(toolStep), true);
      assert.equal(ctx.declarationStep, toolStep);
      assert.deepEqual(baseRoot.bindings(agent, toolStep), inner);
      assert.deepEqual(bindings(agent, toolStep), inner);
      assert.equal(ctx.lookup.scope, agent);
      assert.equal(ctx.lookup.step, toolStep);
      const sdk = inner.map(t => t.name).join(",");
      assert.equal(baseRoot.renderSdk(toolStep), sdk);
      assert.equal(sections["tools:sdk"]({ toolStep }), sdk);
      assert.equal(sections["tools:hybrid"]({ toolStep }), mode === "direct" ? instruction : ptcOnlyInstruction);
      check(true, "hybrid：CUA " + mode + " 顶层工具、Zotero 绑定、私有字段和提示段落");
    }
    for (const toolStep of [undefined, { declarations: [] }, { declarations: [skill] }, { declarations: [{ name: "run_code" }] }]) {
      assert.equal(declaredBy(toolStep), false);
      assert.equal(sections["tools:hybrid"]({ toolStep }), "");
      assert.equal(sections["tools:sdk"]({ toolStep }), "");
    }
    removeCua();
    removeSkill();
    removeZotero();
    assert.deepEqual(bindings({ mode: "direct" }), []);
    assert.equal(baseRoot.get("zotero_search", { mode: "direct" }), undefined);
    check(true, "hybrid：未声明本根的步骤不注入提示，register / include 可撤销");

    // #186：profile 局部 @deepseek-ai/dsh-tool-registry-ptc / dsh-tools 遮蔽时，
    // 必须按宿主 installation 作用域解析同源实例，且 apply 不得为构造函数（防 Cordis 4 走 new apply() 丢弃 Promise）。
    assert.equal(apply.prototype, undefined, "#186: apply 必须为非构造函数以便 Cordis 4 等待异步宿主解析");
    const installRoot = path.join(dir, "dsh-install");
    const installPtcDir = path.join(installRoot, "node_modules", "@deepseek-ai", "dsh-tool-registry-ptc");
    const installToolsDir = path.join(installRoot, "node_modules", "@deepseek-ai", "dsh-tools");
    const installDshDir = path.join(installRoot, "node_modules", "@deepseek-ai", "dsh");
    fs.mkdirSync(path.join(installPtcDir, "lib"), { recursive: true });
    fs.mkdirSync(path.join(installToolsDir, "lib"), { recursive: true });
    fs.mkdirSync(installDshDir, { recursive: true });
    fs.writeFileSync(path.join(installDshDir, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh", version: "0.3.0-rc.5" }));
    fs.writeFileSync(path.join(installPtcDir, "package.json"), JSON.stringify({
      name: "@deepseek-ai/dsh-tool-registry-ptc",
      type: "module",
      exports: { ".": { default: "./lib/index.js" } },
    }));
    fs.writeFileSync(path.join(installToolsDir, "package.json"), JSON.stringify({
      name: "@deepseek-ai/dsh-tools",
      type: "module",
      exports: { "./pipeline": { default: "./lib/pipeline.js" } },
    }));
    fs.writeFileSync(path.join(installPtcDir, "lib", "index.js"), `
      export class PtcToolRegistry {
        constructor(ctx, { name }) { this.ctx = ctx; this.tag = { name, fromInstall: true }; }
        get(name) { return name === this.tag.name ? this.tag : undefined; }
        getAll() { return [this.tag]; }
        include(view) { this.view = view; }
        declaredBy(step) { return step?.declarations?.includes(this.tag) === true; }
        bindings(scope) { return this.view?.getAll(scope) ?? []; }
        renderSdk() { return "install-sdk"; }
      }
    `);
    fs.writeFileSync(path.join(installToolsDir, "lib", "pipeline.js"), `
      export class NativeToolRegistry {
        #tools = new Set();
        #sources = new Set();
        register(tool) { this.#tools.add(tool); return () => this.#tools.delete(tool); }
        include(source) { this.#sources.add(source); return () => this.#sources.delete(source); }
        get(name, scope) { return this.getAll(scope).find(t => t.name === name); }
        getAll(scope) { return [...this.#tools, ...[...this.#sources].flatMap(s => s.getAll(scope))]; }
      }
    `);
    const { PtcToolRegistry: InstallPtc } = await import(pathToFileURL(path.join(installPtcDir, "lib", "index.js")));
    const fakeProfileDir = path.join(dir, "profiles", "desktop");
    fs.mkdirSync(fakeProfileDir, { recursive: true });
    const makeHostCtx = (services, fiber = { uid: 1, state: 1 }) => {
      let mounted = null;
      const warns = [];
      const hostCtx = {
        fiber,
        logger: { warn(m) { warns.push(String(m)); } },
        get(k) { return services[k]; },
        tools: { setRoot(r) { mounted = r; } },
        systemPrompt: { getSectionOrder: () => 0, section() {} },
        effect(factory) { Array.from(factory()); },
      };
      return { hostCtx, getMounted: () => mounted, warns };
    };

    // 路径 1：pluginPackages.resolution.entries（scope === 'installation'）优先，且二次挂载走同步缓存
    const c1 = makeHostCtx({
      profileContext: { dir: fakeProfileDir },
      pluginPackages: {
        resolution: {
          profileDir: fakeProfileDir,
          profilesDir: path.join(dir, "profiles"),
          entries: [
            { name: "@deepseek-ai/dsh-tool-registry-ptc", scope: "installation", packageDir: installPtcDir },
            { name: "@deepseek-ai/dsh-tools", scope: "installation", packageDir: installToolsDir },
          ],
        },
      },
    });
    const p1 = apply(c1.hostCtx, {});
    assert.equal(typeof p1?.then, "function", "#186: 首次切换宿主实例应返回 Promise 供 Cordis await");
    await p1;
    assert.equal(c1.getMounted() instanceof InstallPtc, true, "#186: 应加载宿主 installation 的 PtcToolRegistry");
    assert.equal(c1.getMounted() instanceof PtcToolRegistry, false, "#186: 不得继续使用被 profile 遮蔽的副本");
    assert.equal(c1.getMounted().get("run_code").fromInstall, true);
    assert.ok(c1.warns.some(w => w.includes("遮蔽")), "#186: 检测到遮蔽切换时应记录一次性告警");
    const c1Cached = makeHostCtx({
      profileContext: { dir: fakeProfileDir },
      pluginPackages: {
        resolution: {
          profileDir: fakeProfileDir,
          profilesDir: path.join(dir, "profiles"),
          entries: [
            { name: "@deepseek-ai/dsh-tool-registry-ptc", scope: "installation", packageDir: installPtcDir },
            { name: "@deepseek-ai/dsh-tools", scope: "installation", packageDir: installToolsDir },
          ],
        },
      },
    });
    assert.equal(apply(c1Cached.hostCtx, {}), undefined, "#186: 命中缓存后二次挂载应同步完成");
    assert.equal(c1Cached.getMounted() instanceof InstallPtc, true);

    // 路径 2：packageOf 兜底（拒绝落入 profileDir 内的局部副本，接受宿主目录）
    const c2Shadow = makeHostCtx({
      profileContext: { dir: fakeProfileDir },
      pluginPackages: { packageOf: () => ({ dir: path.join(fakeProfileDir, "node_modules", "@deepseek-ai", "dsh-tool-registry-ptc") }) },
    });
    await apply(c2Shadow.hostCtx, {});
    assert.equal(c2Shadow.getMounted() instanceof PtcToolRegistry, true, "#186: packageOf 落入 profileDir 内时应拒绝并安全回退");

    const c2Host = makeHostCtx({
      profileContext: { dir: fakeProfileDir },
      pluginPackages: {
        packageOf: (n) => ({ dir: n === "@deepseek-ai/dsh-tool-registry-ptc" ? installPtcDir : installToolsDir }),
      },
    });
    await apply(c2Host.hostCtx, {});
    assert.equal(c2Host.getMounted() instanceof InstallPtc, true, "#186: packageOf 返回宿主目录时应正确切换");

    // 路径 3：无 pluginPackages 时通过 profileContext.installAnchor 解析
    const c3 = makeHostCtx({
      profileContext: { dir: fakeProfileDir, installAnchor: path.join(installDshDir, "package.json") },
    });
    await apply(c3.hostCtx, {});
    assert.equal(c3.getMounted() instanceof InstallPtc, true, "#186: installAnchor 兜底应解析到宿主实例");

    // 路径 4：异步导入期间 fiber 已释放时，不得在失效作用域上调用 setRoot
    const installPtcDir2 = path.join(dir, "dsh-install-disposed", "node_modules", "@deepseek-ai", "dsh-tool-registry-ptc");
    fs.mkdirSync(path.join(installPtcDir2, "lib"), { recursive: true });
    fs.writeFileSync(path.join(installPtcDir2, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh-tool-registry-ptc", type: "module", main: "./lib/index.js" }));
    fs.writeFileSync(path.join(installPtcDir2, "lib", "index.js"), fs.readFileSync(path.join(installPtcDir, "lib", "index.js"), "utf8"));
    const c4 = makeHostCtx({
      profileContext: { dir: fakeProfileDir },
      pluginPackages: { resolution: { entries: [{ name: "@deepseek-ai/dsh-tool-registry-ptc", scope: "installation", packageDir: installPtcDir2 }] } },
    }, { uid: 9, state: 1 });
    const p4 = apply(c4.hostCtx, {});
    c4.hostCtx.fiber.state = 5;
    await p4;
    assert.equal(c4.getMounted(), null, "#186: 异步加载期间 fiber 已释放时不得再挂载 setRoot");
    // Cordis 4.3.1-alpha.1（DSH 0.4.1-alpha.1）：fiber.isLive === false 同样视为已释放
    const installPtcDir3 = path.join(dir, "dsh-install-notlive", "node_modules", "@deepseek-ai", "dsh-tool-registry-ptc");
    fs.mkdirSync(path.join(installPtcDir3, "lib"), { recursive: true });
    fs.writeFileSync(path.join(installPtcDir3, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh-tool-registry-ptc", type: "module", main: "./lib/index.js" }));
    fs.writeFileSync(path.join(installPtcDir3, "lib", "index.js"), fs.readFileSync(path.join(installPtcDir, "lib", "index.js"), "utf8"));
    const c4Live = makeHostCtx({
      profileContext: { dir: fakeProfileDir },
      pluginPackages: { resolution: { entries: [{ name: "@deepseek-ai/dsh-tool-registry-ptc", scope: "installation", packageDir: installPtcDir3 }] } },
    }, { uid: 10, state: 1, isLive: true });
    const p4Live = apply(c4Live.hostCtx, {});
    c4Live.hostCtx.fiber.isLive = false;
    await p4Live;
    assert.equal(c4Live.getMounted(), null, "Cordis 4.3.1-alpha.1: fiber.isLive === false 时不得再挂载 setRoot");

    // DSH 0.4.1-alpha.1：dsh-cua 通过 cuaTools 服务挂载 cua_run_code；hybrid 自动消费并在显式已有 cua 时让位
    {
      const mountCalls = [];
      let disposedCuaFork = 0;
      const cleanups = [];
      const cuaCtx = {
        fiber: { uid: 11, isLive: true },
        tools: { setRoot(r) { cuaCtx.mountedRoot = r; } },
        systemPrompt: { getSectionOrder: () => 0, section() {} },
        effect(factory) {
          for (const cleanup of factory()) if (typeof cleanup === "function") cleanups.push(cleanup);
        },
        inject(deps, fn) {
          assert.deepEqual(deps, ["cuaTools"]);
          let remove;
          queueMicrotask(() => fn({
            cuaTools: {
              mount(_scope, exposedTool) {
                mountCalls.push(exposedTool);
                remove = cuaCtx.mountedRoot.register({ name: exposedTool });
              },
            },
          }));
          return { dispose() { remove?.(); disposedCuaFork += 1; } };
        },
      };
      await apply(cuaCtx, {});
      cuaCtx.mountedRoot.register({ name: "skill" });
      assert.deepEqual(mountCalls, ["cua_run_code"], "0.4.1-alpha.1: hybrid 应向 cuaTools 请求挂载 cua_run_code");
      assert.deepEqual(cuaCtx.mountedRoot.getAll().map((t) => t.name).sort(), ["cua_run_code", "run_code", "skill"]);
      for (const cleanup of cleanups) cleanup();
      assert.deepEqual(cuaCtx.mountedRoot.getAll().map(t => t.name), ["run_code"], "释放后移除桌面工具注册");
      assert.equal(disposedCuaFork, 1, "0.4.1-alpha.1: effect 释放时应清理 cuaTools 注入分支");

      // Cordis 的同级行并行加载。显式声明本身就是选择，禁用时也不能重新挂回。
      for (const row of [
        { name: "@deepseek-ai/dsh-tool-cua", disabled: true },
        { name: "@deepseek-ai/dsh-tool-cua", config: { exposedTool: "cua" } },
        { group: true, config: [{ name: "@deepseek-ai/dsh-tool-cua", config: { exposedTool: "cua_run_code" } }] },
        ...["cordis:group", "@cordisjs/group", "@deepseek-ai/cordis-plugin-group"].map(name => ({
          name, config: [{ name: "@deepseek-ai/dsh-tool-cua", disabled: true }],
        })),
      ]) {
        const parent = { tree: { root: { data: [row] } } };
        const explicit = { ...cuaCtx, fiber: { uid: 11, isLive: true, entry: { parent } } };
        await apply(explicit, {});
        assert.deepEqual(mountCalls, ["cua_run_code"], "已声明桌面工具时自动挂载应让位");
      }

      // 若作用域内已有显式挂载的 cua / cua_run_code，不得重复挂载覆盖用户配置（含预设作用域内的隔离注册）
      const installScopeDir = path.join(dir, "dsh-install-scope", "node_modules", "@deepseek-ai", "dsh-scope");
      fs.mkdirSync(path.join(installScopeDir, "lib"), { recursive: true });
      fs.writeFileSync(path.join(installScopeDir, "package.json"), JSON.stringify({
        name: "@deepseek-ai/dsh-scope",
        type: "module",
        exports: { ".": { default: "./lib/index.js" } },
      }));
      fs.writeFileSync(path.join(installScopeDir, "lib", "index.js"), `
        export const kScope = Symbol("dsh.scope");
        export function scopeOf(ctx) { return ctx?.[kScope]; }
      `);
      const { kScope } = await import(pathToFileURL(path.join(installScopeDir, "lib", "index.js")));
      const skippedCalls = [];
      let deferredCuaFn = null;
      const presetKey = { preset: "custom-cua" };
      const sibling = { preset: "other" };
      const skipCtx = {
        fiber: { uid: 12, isLive: true },
        [kScope]: presetKey,
        get(k) {
          return {
            profileContext: { dir: fakeProfileDir },
            pluginPackages: {
              resolution: {
                entries: [
                  { name: "@deepseek-ai/dsh-scope", scope: "installation", packageDir: installScopeDir },
                ],
              },
            },
          }[k];
        },
        tools: { setRoot(r) { skipCtx.mountedRoot = r; } },
        systemPrompt: { getSectionOrder: () => 0, section() {} },
        effect(factory) { Array.from(factory()); },
        inject(_deps, fn) { deferredCuaFn = fn; return { dispose() {} }; },
      };
      await apply(skipCtx, {});
      // 当前作用域的显式工具应优先，兄弟预设的工具不应影响挂载。
      for (const name of ["cua", "cua_run_code"]) {
        const remove = skipCtx.mountedRoot.include({
          get(_name, scope) { return scope === presetKey && _name === name ? { name } : undefined; },
          getAll(scope) { return scope === presetKey ? [{ name }] : []; },
        });
        const injectCua = key => deferredCuaFn({
          [kScope]: key,
          cuaTools: { mount(_scope, exposedTool) { skippedCalls.push(exposedTool); } },
        });
        injectCua(presetKey);
        assert.deepEqual(skippedCalls, [], "预设作用域内已有 " + name + " 时不得重复挂载");
        injectCua(sibling);
        assert.deepEqual(skippedCalls.splice(0), ["cua_run_code"]);
        remove();
      }
      // 未声明 installation 时走模块自己的 scopeOf。模拟服务撤销后重新提供，不能沿用旧注册。
      await apply({ ...skipCtx, get: () => undefined }, {});
      const root = skipCtx.mountedRoot;
      let removeProgram;
      const reinject = () => deferredCuaFn({
        presetScope: presetKey,
        cuaTools: { mount(_scope, name) {
          skippedCalls.push(name);
          removeProgram = root.include({
            get(_name, scope) { return scope === presetKey && _name === name ? { name } : undefined; },
            getAll(scope) { return scope === presetKey ? [{ name }] : []; },
          });
        } },
      });
      reinject();
      reinject();
      assert.deepEqual(skippedCalls, ["cua_run_code"], "重复提供同一作用域的服务时不能再次注册");
      removeProgram();
      reinject();
      assert.deepEqual(skippedCalls, ["cua_run_code", "cua_run_code"], "提供者恢复后可以重新挂载");
      removeProgram();
      check(true, "hybrid：桌面工具分组声明、作用域让位、服务恢复与释放清理");
    }
    for (const [suffix, source, expected] of [
      ["broken", "throw new Error('host import failed')", /host import failed/],
      ["missing-export", "export const unrelated = 1", /PtcToolRegistry/],
    ]) {
      const badDir = path.join(dir, suffix);
      fs.mkdirSync(badDir);
      fs.writeFileSync(path.join(badDir, "package.json"), JSON.stringify({ type: "module", main: "./index.js" }));
      fs.writeFileSync(path.join(badDir, "index.js"), source);
      const broken = makeHostCtx({ pluginPackages: { resolution: { entries: [
        { name: "@deepseek-ai/dsh-tool-registry-ptc", scope: "installation", packageDir: badDir },
      ] } } });
      await assert.rejects(apply(broken.hostCtx, {}), expected);
      assert.equal(broken.getMounted(), null);
      const badScope = makeHostCtx({ pluginPackages: { resolution: { entries: [
        { name: "@deepseek-ai/dsh-scope", scope: "installation", packageDir: badDir },
      ] } } });
      await assert.rejects(apply(badScope.hostCtx, {}), suffix === "broken" ? expected : /scopeOf/);
      assert.equal(badScope.getMounted(), null, "已解析的宿主 scope 模块失效时不能混用 profile 副本");
    }
    check(true, "hybrid：#186 宿主 installation 作用域解析（entries / packageOf / installAnchor / 缓存 / 释放守卫）");
  } catch (error) {
    check(false, "hybrid 混合根契约（#138）", error.stack);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ⑩ v3.5 / v3.5 balance 混合按需提示与 R2b 显式并列工具纠错单测（不依赖 DSH 宿主）
{
  const g = await import("../lib/guidance.js");
  const ht = await import("../lib/hybrid-text.js");
  check(!g.isHybridGuidanceEnabled({}, {}) && g.isHybridGuidanceEnabled({ enabled: true }, {}) === true &&
    g.isHybridGuidanceEnabled({ enabled: false }, {}) === false &&
    g.isHybridGuidanceEnabled({ enabled: true }, { DSH_FLASH_PRESETS_HYBRID_GUIDANCE: "0" }) === false &&
    g.isHybridGuidanceEnabled({ enabled: true }, { DSH_FLASH_PRESETS_HYBRID_GUIDANCE: " OFF " }) === false &&
    g.isHybridGuidanceEnabled({ enabled: false }, { DSH_FLASH_PRESETS_HYBRID_GUIDANCE: "1" }) === true,
    "guidance：环境开关与配置开关优先级正确（含大小写与空白归一化）");
  // 文案约束：纠错文案不得含 JS 函数调用括号（防 Flash 留在 run_code 探测）
  for (const [k, text] of [["cuePreSkill", ht.cuePreSkill], ["cuePostSkill", ht.cuePostSkill], ["cueSkill", ht.cueSkill], ["cueReverse", ht.cueReverse]]) {
    check(!/\b(?:skill|cua_run_code)\s*\(\s*\{/.test(text), "hybrid-text：" + k + " 不含 JS 函数调用括号");
  }
  {
    const handlers = new Map();
    const contexts = [];
    const fakeCtx = {
      agentPresets: { composedPreset: (c) => c.presetId },
      on(ev, fn) { handlers.set(ev, fn); },
      systemPrompt: { context(spec) { contexts.push(spec); } },
    };
    g.apply(fakeCtx, { enabled: true });
    const onResult = handlers.get("tools/result");
    const onSession = handlers.get("session/event");
    const onPost = handlers.get("tools/post-execute");
    const noteProv = contexts.find((c) => c.name === "flash-presets:hybrid-cua");
    check(typeof onResult === "function" && typeof onPost === "function" && typeof onSession === "function" && (process.platform !== "win32" || !!noteProv),
      "guidance：注册 tools/result、session/event、tools/post-execute（win32 附注册 context）");
    const makeAgent = (presetId, names, bindingNames = ["read", "read_image"], session = null) => ({
      session: session ?? { id: "sess-" + presetId + "-" + Math.random().toString(36).slice(2) },
      ctx: {
        presetId,
        tools: {
          getAll: () => names.map((name) => ({ name })),
          selectBaseRoot: () => ({ bindings: () => bindingNames.map((name) => ({ name })) }),
        },
      },
      model: { current: () => ({ provider: "opencode-go", model: "deepseek-v4.1-flash" }) },
    });
    const a35 = makeAgent("flash-lean-ptc-v3-5", ["run_code", "skill", "cua_run_code"]);
    const a35b = makeAgent("flash-lean-ptc-v3-5-balance", ["run_code", "skill", "cua_run_code"]);
    const a36 = makeAgent("flash-lean-ptc-v3-6", ["run_code"]);
    const post = async (agent, name, text, extra = {}) => onPost(
      { agent, name, ...extra },
      { isError: true, content: [{ type: "text", text }] },
      async () => ({ kind: "accept" }),
    );
    const rPreCua35 = await post(a35, "run_code", "ReferenceError: cua is not defined");
    const rPreCua = await post(a35b, "run_code", "ReferenceError: cua is not defined");
    const rPreCuaBare = await post(a35b, "run_code", "ReferenceError: cua_run_code is not defined");
    const rSkill35 = await post(a35, "run_code", "TypeError: tools.skill is not a function");
    const rSkill = await post(a35b, "run_code", "TypeError: tools.skill is not a function");
    const rSkillBare = await post(a35b, "run_code", "ReferenceError: skill is not defined");
    const rRev = await post(a35b, "cua_run_code", "ReferenceError: tools is not defined");
    const rRevProp = await post(a35b, "cua_run_code", "TypeError: tools.read is not a function");
    const rListWin = await post(a35b, "cua_run_code", "TypeError: app.listWindows is not a function");
    const rListWinBare = await post(a35b, "cua_run_code", "ReferenceError: listWindows is not defined");
    const rOther = await post(a35b, "run_code", "ReferenceError: foo is not defined");
    const rCapturedFp = await post(a35b, "run_code", "ReferenceError: foo is not defined\nCaptured output:\ncua is not defined");
    const r36 = await post(a36, "run_code", "ReferenceError: cua is not defined");
    check(rPreCua35.content?.some((x) => x.text === ht.cuePreSkill) && rPreCua.content?.some((x) => x.text === ht.cuePreSkill) && rPreCuaBare.content?.some((x) => x.text === ht.cuePreSkill), "R2b：v3.5 与 v3.5 balance 读技能前 cua / cua_run_code is not defined 均附 cuePreSkill");
    check(rSkill35.content?.some((x) => x.text === ht.cueSkill) && rSkill.content?.some((x) => x.text === ht.cueSkill) && rSkillBare.content?.some((x) => x.text === ht.cueSkill), "R2b：v3.5 与 v3.5 balance tools.skill / bare skill 误用均附 cueSkill");
    check(rRev.content?.some((x) => x.text === ht.cueReverse) && rRevProp.content?.some((x) => x.text === ht.cueReverse), "R2b：cua_run_code 反向误用 tools 附 cueReverse");
    check(rListWin.content?.some((x) => x.text === ht.cueListWindows) && rListWinBare.content?.some((x) => x.text === ht.cueListWindows), "R2b：listWindows 误用附 cueListWindows");
    const windowError = (text, code) => post(a35b, "cua_run_code", "TypeError: " + text + " is not a function", { arguments: { code } });
    const badWindow = "const dw=dapp.getWindow(id); inspect(await dw.getScreenshot())";
    assert.equal((await windowError("cua.getWindows", "await cua.getWindows()")).content.at(-1).text, ht.cueListWindows);
    assert.equal((await windowError("dw.getScreenshot", badWindow)).content.at(-1).text, ht.cueAwaitWindow);
    for (const [method, code] of [
      ["dw.getScreenshot", badWindow.replace("=dapp", "=await dapp")], ["other.click", badWindow],
      ["app.getWindows", "await app.getWindows()"], ["dw.invoke", "const dw=someObject; dw.invoke(id)"],
    ]) assert.equal((await windowError(method, code)).content, undefined);
    assert.equal((await post(a35b, "cua_run_code", "other error\r\nCaptured output:\r\nTypeError: dw.getScreenshot is not a function",
      { arguments: { code: badWindow } })).content, undefined);
    check(true, "CU：区分 cua.getWindows、已 await、同名变量漏 await 和无关日志");
    const { coordinator } = await import("../lib/fl-bash/coordinator.js");
    const ours = { name: "fl_bash" };
    coordinator().ours.add(ours);
    const coding = makeAgent("flash-lean-ptc-v3-5", ["run_code"]);
    const step = { declarations: [{ name: "run_code" }] };
    let sdk = [ours];
    coding.ctx.tools.selectBaseRoot = () => ({ bindings: (agent, snapshot) => agent === coding && snapshot === step ? sdk : [] });
    const shellError = (name, extra) => post(coding, "run_code", "TypeError: tools." + name + " is not a function", { toolStep: step, ...extra });
    for (const name of ["pwsh", "powershell", "bash", "exec", "shell"]) assert.equal((await shellError(name)).content.at(-1).text, ht.cueShell);
    assert.equal((await shellError("read")).content, undefined);
    assert.equal((await shellError("bash", { parent: { token: Symbol() } })).content, undefined);
    for (const entries of [[], [{ name: "fl_bash" }], [ours, { name: "bash" }]]) {
      sdk = entries;
      assert.equal((await shellError("bash")).content, undefined);
    }
    sdk = [ours];
    check(true, "Shell 误调用只推荐当前步骤中确实可用的本插件 fl_bash，不误导受限会话");
    check(!("content" in rOther) && !("content" in r36) && !("content" in rCapturedFp), "R2b：无关报错、非现役预设与 Captured output 日志不误触发");
    if (noteProv) {
      // 完整读取可信 computer-use 技能后，directNote 激活且 cua 报错升级为 cuePostSkill（v3.5 与 v3.5 balance 均覆盖）
      check(noteProv.text({ agent: a35, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } }) === ""
        && noteProv.text({ agent: a35b, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } }) === "", "读技能前不注入 directNote");
      for (const a of [a35, a35b]) {
        onResult({ agent: a, name: "skill", arguments: { name: "computer-use" } }, {
          isError: false,
          value: { provider: "dsh-cua", name: "computer-use", content: "RULES_BODY" },
          content: [{ type: "text", text: "prefix\nRULES_BODY\nsuffix" }],
        });
      }
      check(noteProv.text({ agent: a35, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } }) === ht.directNote
        && noteProv.text({ agent: a35b, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } }) === ht.directNote, "读完可信技能后 v3.5 与 v3.5 balance 均注入 directNote");
      const short = (agent, provider, model = "deepseek-v4.1-flash", toolStep) => noteProv.text({ agent, modelSelection: { provider, model }, toolStep });
      assert.ok(ht.shortNote.length < 250 && ht.shortNote.includes("inspect(await cua.getCapabilities())") &&
        ht.shortNote.includes("await app.getWindow(") && ht.shortNote.includes("cua_run_code"));
      for (const provider of ["wb-proxy", "moonlink", "other"]) {
        for (const agent of [a35, a35b]) assert.equal(short(agent, provider), ht.shortNote);
      }
      assert.equal(short(a35b, "other", "deepseek/deepseek-v4-flash"), ht.shortNote);
      for (const provider of ["deepseek-official", "deepseek-account"]) {
        assert.equal(short(a35, provider, "deepseek-flash"), ht.shortNote);
        assert.equal(short(a35b, provider, "deepseek-pro"), "");
      }
      assert.equal(short(a35b, "other", "deepseek-v4.1-pro"), "");
      assert.equal(short(a35b, "other", "unrelated-flash"), "");
      assert.equal(short(a35b, "other", undefined, step), "");
      const untrusted = makeAgent("flash-lean-ptc-v3-5", ["run_code", "skill", "cua_run_code"]);
      const loadSkill = (provider, text, isError) => onResult({ agent: untrusted, name: "skill", arguments: { name: "computer-use" } }, {
        isError, value: { provider, name: "computer-use", content: "FULL_BODY" }, content: [{ type: "text", text }],
      });
      for (const args of [["other", "FULL_BODY", false], ["dsh-cua", "FULL", false], ["dsh-cua", "FULL_BODY", true]]) {
        loadSkill(...args);
        assert.equal(short(untrusted, "wb-proxy"), "");
      }
      loadSkill("dsh-cua", "FULL_BODY", false);
      assert.equal(short(untrusted, "wb-proxy"), ht.shortNote);
      handlers.get("agent/disposed")({ agent: untrusted });
      assert.equal(short(untrusted, "wb-proxy"), "");
      check(true, "跨供应商 Flash 只在完整可信技能和桌面可用时收到一条短提示");
      // selectBaseRoot 抛异常时 context 安全降级不崩溃
      const aThrowingRoot = {
        ...a35b,
        ctx: { presetId: "flash-lean-ptc-v3-5-balance", tools: { getAll: () => ["run_code", "skill", "cua_run_code"].map((name) => ({ name })), selectBaseRoot: () => { throw new Error("ToolRegistryUnavailableError"); } } },
      };
      const degradedNote = noteProv.text({ agent: aThrowingRoot, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } });
      check(degradedNote === ht.directNote.slice(0, ht.directNote.lastIndexOf("\n")), "guidance：selectBaseRoot 抛错时安全降级不中断装配");
      // compaction/summary 清掉 ready；/computer-use skill-invocation 重新激活 ready
      onSession(a35b.session, { type: "compaction/summary" });
      assert.equal(short(a35b, "moonlink"), "");
      check(noteProv.text({ agent: a35b, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } }) === "", "guidance：compaction/summary 清掉陈旧 ready 状态");
      const anon = { ...a35b, session: {} };
      const note = () => noteProv.text({ agent: anon, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } });
      onResult({ agent: anon, name: "skill", arguments: { name: "computer-use" } }, {
        isError: false, value: { provider: "dsh-cua", name: "computer-use", content: "BODY" },
        content: [{ type: "text", text: "BODY" }],
      });
      check(note() !== "", "无 ID 会话读取技能后激活");
      onSession(anon.session, { type: "compaction/summary" });
      check(note() === "", "无 ID 会话压缩后不得回退到 Agent 的旧标记");
      const invoke = (provider) => onSession(anon.session, { type: "user/message", data: { source: { kind: "skill-invocation", name: "computer-use", provider } } });
      invoke("other");
      check(note() === "", "忽略非 dsh-cua 技能");
      anon.session.delegationDepth = 1;
      invoke("dsh-cua");
      check(note() === "", "忽略子代理斜杠命令");
      onSession(a35b.session, { type: "user/message", data: { source: { kind: "skill-invocation", name: "computer-use" } } });
      check(noteProv.text({ agent: a35b, modelSelection: { provider: "opencode-go", model: "deepseek-v4.1-flash" } }) === ht.directNote, "guidance：/computer-use 斜杠调用激活 ready");
    } else {
      for (const a of [a35, a35b]) {
        onResult({ agent: a, name: "skill", arguments: { name: "computer-use" } }, {
          isError: false,
          value: { provider: "dsh-cua", name: "computer-use", content: "RULES_BODY" },
          content: [{ type: "text", text: "prefix\nRULES_BODY\nsuffix" }],
        });
      }
    }
    const rPostCua35 = await post(a35, "run_code", "TypeError: tools.cua_run_code is not a function");
    const rPostCua = await post(a35b, "run_code", "TypeError: tools.cua_run_code is not a function");
    check(rPostCua35.content?.some((x) => x.text === ht.cuePostSkill) && rPostCua.content?.some((x) => x.text === ht.cuePostSkill), "R2b：读技能后 v3.5 与 v3.5 balance 均附 cuePostSkill");
    // 无 CUA 工具时不提示 cua_run_code
    const aNoCua = makeAgent("flash-lean-ptc-v3-5", ["run_code"]);
    const rNoCua = await post(aNoCua, "run_code", "ReferenceError: cua is not defined");
    check(!("content" in rNoCua), "R2b：无 CUA 工具时不误提示 cua_run_code");
    // 非 accept 或已含 content 的下游决策不被覆盖
    const rBlocked = await onPost({ agent: a35b, name: "run_code" }, { isError: true, content: [{ type: "text", text: "cua is not defined" }] }, async () => ({ kind: "reject" }));
    check(rBlocked.kind === "reject" && !("content" in rBlocked), "R2b：尊重下游 reject 决策，不覆写");

    // 模拟宿主 PTC 子调用，工具成功但命令失败。临时安装只替换宿主的消息工厂。
    if (process.platform === "win32") {
      const { tmpdir } = await import("node:os");
      const dir = fs.mkdtempSync(path.join(tmpdir(), "dsh-shell-guidance-"));
      try {
        fs.cpSync(path.join(root, "lib"), path.join(dir, "lib"), { recursive: true });
        fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
        const llm = path.join(dir, "node_modules/@deepseek-ai/dsh-llm");
        fs.mkdirSync(llm, { recursive: true });
        fs.writeFileSync(path.join(llm, "package.json"), '{"type":"module","exports":"./index.js"}');
        fs.writeFileSync(path.join(llm, "index.js"), "export const createUserMessage = m => ({ ...m, role: 'user' });");
        const mod = await import(pathToFileURL(path.join(dir, "lib/guidance.js")));
        const cfg = { enabled: true };
        mod.apply(fakeCtx, cfg);
        const hook = handlers.get("tools/post-execute");
        const exec = { name: "fl_bash", definition: ours, parent: { token: Symbol() }, agent: coding, toolStep: step,
          arguments: { command: 'powershell -Command "$privateVar=42" 2>&1 | head' } };
        const value = Object.freeze({ exitCode: 0, stdout: "+ CategoryInfo : ParserError: privateOutput", stderr: "", timedOut: false });
        const result = Object.freeze({ isError: false, value, content: Object.freeze([]) });
        const prior = Object.freeze({ role: "user", content: [] });
        const accept = Object.freeze({ kind: "accept", additionalContexts: Object.freeze([prior]) });
        const run = (props = {}, r = result, decision = accept) => hook({ ...exec, ...props }, r, async () => decision);
        for (const decision of [{ kind: "block" }, { kind: "reject" }, { kind: "accept", value }, { kind: "accept", content: [] }]) {
          assert.equal(await run({}, result, decision), decision);
        }
        for (const props of [{ agent: a36 }, { definition: { name: "fl_bash" } }, { signal: AbortSignal.abort() }]) {
          assert.equal(await run(props), accept);
        }
        assert.equal(await run({}, { ...result, isError: true }), accept);
        assert.equal(await run({}, { ...result, value: { ...value, stdout: "ok" } }), accept);
        const replies = await Promise.all([run(), run()]);
        const annotated = replies.filter(d => d !== accept);
        assert.equal(annotated.length, 1);
        const expected = { role: "user", content: [{ type: "text", text: ht.shellHints["powershell-quoting"] }], source: { kind: "flash-presets:fl-bash" } };
        assert.deepEqual(annotated[0], { kind: "accept", additionalContexts: [prior, expected] });
        assert.ok(!JSON.stringify(annotated[0]).includes("private"));
        assert.deepEqual((await run({ toolStep: {} })).additionalContexts, [prior, expected]);
        const pathHint = await run({ arguments: { command: "python -c 'open(\"/tmp/example\")'" } },
          { ...result, value: { ...value, exitCode: 1, stderr: "FileNotFoundError: [Errno 2] Missing: '/tmp/example'" } });
        assert.equal(pathHint.additionalContexts.at(-1).content[0].text, ht.shellHints["native-path"]);
        cfg.enabled = false;
        assert.equal(await run({ toolStep: {} }), accept);
        check(true, "Shell 子调用只追加固定提示，按步骤去重，尊重开关、工具归属、下游决策与取消");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  // fl-bash-row 回归：id: fl-bash 仅改 timeoutMs 时保留旧行 enabled:false 且剥离旧行 !!js
  {
    const fbr = await import("../lib/fl-bash-row.js");
    const shell = patch => fbr.effective({ enabled: true, timeoutMs: 120000 }, [
      { id: "flash-sh", config: { enabled: false } },
      { id: "fl-bash", name: fbr.name, config: { timeoutMs: 34567 } },
      { id: "fl-bash", ...patch },
    ]).cfg;
    assert.equal(shell({ disabled: false }).timeoutMs, 34567);
    assert.equal(shell({ name: "obsolete", config: null }).timeoutMs, 34567);
    assert.deepEqual(shell({ config: null }), shell({ config: {} }));
    assert.equal(shell({ config: null }).timeoutMs, 120000);
    assert.equal(shell({ config: null }).enabled, false);
    check(true, "SHELL-10 仅命中目标的显式 config 重置前层，保留旧行独立开关");
    const expr = fbr.effective({ approval: "sandboxed" }, [
      { id: "flash-sh", config: { enabled: false, approval: "off" } },
      { id: "fl-bash", config: { approval: { __jsExpr: "approvalMode" } } },
    ]);
    check(expr.cfg.approval === "sandboxed" && expr.cfg.enabled === false, "fl-bash-row：保留已求值的 !!js 与未被覆盖的旧开关");
    const e1 = fbr.effective({ enabled: true, timeoutMs: 30000 }, [
      { id: "flash-sh", disabled: true },
      { id: "fl-bash", config: { timeoutMs: 30000 } },
    ]);
    check(e1.cfg.enabled === false && e1.cfg.timeoutMs === 30000, "fl-bash-row：仅配置 timeoutMs 时不覆写旧行 flash-sh 的关闭状态", JSON.stringify(e1.cfg));
    const e2 = fbr.effective({ enabled: true }, [
      { id: "flash-sh", config: { timeoutMs: { __jsExpr: "1000" }, approval: "read-only" } },
    ]);
    check(e2.cfg.timeoutMs === undefined && e2.cfg.approval === "read-only", "fl-bash-row：旧行 !!js 节点已剥离且非覆盖字段保留", JSON.stringify(e2.cfg));
  }
  // package-integrity 回归：空 files:{} 判 empty-manifest；不可读 lib 目录 / 非目录不抛未捕获异常
  {
    const os = await import("node:os");
    const pi = await import("../lib/package-integrity.js");
    const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pi-empty-"));
    try {
      fs.writeFileSync(path.join(tmpEmpty, "package-checksums.json"), JSON.stringify({ version: 1, files: {} }));
      const res = pi.checkPackageIntegrity(tmpEmpty);
      check(res.ok === false && res.skipped === "empty-manifest", "package-integrity：空 files:{} 判为 empty-manifest", JSON.stringify(res));
    } finally {
      fs.rmSync(tmpEmpty, { recursive: true, force: true });
    }
    const tmpUnreadable = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pi-unreadable-"));
    const lockedDirs = [];
    try {
      fs.writeFileSync(path.join(tmpUnreadable, "cordis.patch.yml"), "original\n");
      const manifest = pi.computePackageChecksums(tmpUnreadable);
      fs.writeFileSync(path.join(tmpUnreadable, "package-checksums.json"), JSON.stringify(manifest));
      // 跨平台：将 lib 建为普通文件触发 ENOTDIR
      fs.writeFileSync(path.join(tmpUnreadable, "lib"), "not-a-dir\n");
      let threw = false;
      let res = null;
      try { res = pi.checkPackageIntegrity(tmpUnreadable); } catch { threw = true; }
      check(!threw && res !== null && typeof res.ok === "boolean" && Array.isArray(res.extra),
        "package-integrity：lib 非目录/不可读时不抛未捕获异常", JSON.stringify(res));
      if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
        fs.rmSync(path.join(tmpUnreadable, "lib"), { force: true });
        const locked = path.join(tmpUnreadable, "lib", "locked");
        fs.mkdirSync(locked, { recursive: true });
        fs.chmodSync(locked, 0o000);
        lockedDirs.push(locked);
        let threwPosix = false;
        let resPosix = null;
        try { resPosix = pi.checkPackageIntegrity(tmpUnreadable); } catch { threwPosix = true; }
        check(!threwPosix && resPosix !== null && typeof resPosix.ok === "boolean",
          "package-integrity：lib 子目录 EACCES 时不抛未捕获异常", JSON.stringify(resPosix));
      }
    } finally {
      for (const d of lockedDirs) { try { fs.chmodSync(d, 0o700); } catch {} }
      fs.rmSync(tmpUnreadable, { recursive: true, force: true });
    }
    // L-02: 缺失 package-checksums.json (no-manifest) 时 doctor 必须明确告警并计入 problems；bundle.js 必须输出 warn（不再静默忽略）
    {
      const { spawnSync } = await import("node:child_process");
      const tmpNoManifest = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-l02-nomani-"));
      try {
        const prof = path.join(tmpNoManifest, "profiles", "web");
        const pkgDir = path.join(prof, "node_modules", "dsh-flash-presets");
        fs.mkdirSync(pkgDir, { recursive: true });
        fs.writeFileSync(path.join(prof, "cordis.patch.yml"), "[]\n");
        fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "dsh-flash-presets", version: "0.0.0-test" }));
        const docRes = spawnSync(process.execPath, [path.join(root, "scripts", "doctor.mjs"), "--profile", "web"], {
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, DSH_HOME: tmpNoManifest },
        });
        const docOut = String(docRes.stdout || "") + String(docRes.stderr || "");
        check(docRes.status === 1 && docOut.includes("no-manifest") && docOut.includes("包内校验清单缺失"),
          "L-02 doctor：缺失 package-checksums.json 时输出明确告警并计入 problems",
          docOut.slice(-240));
        const bundleSrc = fs.readFileSync(path.join(root, "lib", "bundle.js"), "utf8");
        check(bundleSrc.includes("integrity.skipped === 'no-manifest'") && /no-manifest[\s\S]{0,160}say\('warn'/.test(bundleSrc),
          "L-02 bundle.js：integrity.skipped === 'no-manifest' 时显式输出 warn");
      } finally {
        fs.rmSync(tmpNoManifest, { recursive: true, force: true });
      }
    }
  }
  // 第十轮审计 Module C 核心库回归：run-dsh quoteWin / zstd-frames 截断抛错 / platform-tags BOM+流式+块标量 / desktop-crash
  {
    const { quoteWin } = await import("./lib/run-dsh.mjs");
    const q1 = quoteWin('x"&echo INJECTED&rem ');
    check(q1 === '"x""&echo INJECTED&rem "', "第十轮 C-P0-1：quoteWin 使用成对双引号防 cmd.exe 注入", q1);
    const q2 = quoteWin("a%PATH%b");
    check(q2 === '"a"^%"PATH"^%"b"', "第十轮 C-P0-1：quoteWin 隔离 % 环境变量展开", q2);
    let rejNul = false;
    try { quoteWin("a\0b"); } catch { rejNul = true; }
    check(rejNul, "第十轮 C-P0-1：quoteWin 拒绝 NUL 字节");

    const { decompressZstdBuffer } = await import("./lib/zstd-frames.mjs");
    const zlib = await import("node:zlib");
    const validZ = zlib.zstdCompressSync(Buffer.from("ok\n"));
    let threwTrunc = false;
    try { decompressZstdBuffer(Buffer.concat([validZ, Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00])])); } catch { threwTrunc = true; }
    check(threwTrunc, "第十轮 C-P1-6：decompressZstdBuffer 对截断尾部帧抛错（fail-closed）");

    const pt = await import("./platform-tags.mjs");
    const extracted = pt.extractUserCompactionBasic("\uFEFF- id: compaction-basic\n  config: { thresholdRatio: 0.65 }\n- id: compaction-basic\n  config:\n    retainTokens: 28000\n");
    check(extracted?.thresholdRatio === 0.65 && extracted?.retainTokens === 28000,
      "第十轮 C-P1-2：extractUserCompactionBasic 支持 BOM、流式对象与多块合并", JSON.stringify(extracted));
    const scalarYaml = "- id: test\n  config:\n    suffix: |-\n      example: !!js process.platform\n";
    check(pt.platformTagLines(scalarYaml + '    enabled: !!js process.platform\n').join() === "5",
      "doctor 按完整文档识别 !!js 行号，跳过块标量正文");
    check(pt.hasPlatformTags(scalarYaml) === false && pt.resolvePlatformTags(scalarYaml) === scalarYaml,
      "第十轮 C-P2-4：hasPlatformTags / resolvePlatformTags 跳过 YAML 块标量正文中的 !!js");

    const dc = await import("./lib/desktop-crash.mjs");
    const sampleCrash = [
      "source: host",
      "phase: startup",
      "--- error ---",
      "Error: dsh desktop host exited with 1: failed to parse overlay",
      "--- host diagnostic (as reported by the Host process) ---",
      "FATAL ERROR: test",
      "--- renderer console ---",
      "ignored",
      "--- extra ---",
      "ignored2",
    ].join("\n");
    const sum = dc.summarizeDesktopCrash(sampleCrash);
    check(sum?.phase === "startup" && sum?.markers?.overlayParseError === true && sum?.markers?.fatalError === true,
      "第十轮 C-P3-1：summarizeDesktopCrash 正确解析含 5+ 节的报告", JSON.stringify(sum));
  }
  // 第十一轮审计 Batch B 回归：compaction LOADER_EXPRESSION、fs-lock 忙等修复、shell-preference guard 卸载
  {
    const os = await import("node:os");
    const cc = await import("../lib/compaction-config.js");
    const loaderEmptyStore = {
      store: {},
      entries: () => [{ parent: null, options: { id: "compaction-basic", config: { thresholdRatio: 0.72 } } }],
    };
    const expr = cc.thresholdRatioExpression("flash-lean-ptc-v3-5");
    const val = new Function("ctx", "process", "return (" + expr + ")")({ get: (k) => k === "loader" ? loaderEmptyStore : undefined }, { env: {} });
    check(val === 0.72, "第十一轮 P2-8：LOADER_EXPRESSION 在 loader.store 为空对象时仍回退 loader.entries()", String(val));

    // P1-10: fs-lock 过期锁存在新鲜 .recover 时必须 sleepSync(10) 而非瞬时忙等耗尽 350 次循环
    const { withLock } = await import("../lib/fs-lock.js");
    const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-fslock-11-"));
    try {
      const lf = path.join(lockDir, "state.json.lock");
      fs.writeFileSync(lf, "old-holder");
      const oldSec = (Date.now() - 10000) / 1000;
      fs.utimesSync(lf, oldSec, oldSec);
      fs.writeFileSync(lf + ".recover", "recovering");
      // 150ms 后模拟另一进程完成回收并删掉 lock 与 .recover：无忙等时 withLock 应成功拿到锁
      // 用子进程在后台移除，主线程同步 withLock 正常等待而不提前超时
      const { spawn } = await import("node:child_process");
      const helper = spawn(process.execPath, ["-e", `setTimeout(() => { const fs = require("node:fs"); try { fs.unlinkSync(process.argv[1]); } catch {} try { fs.unlinkSync(process.argv[2]); } catch {} }, 120);`, lf, lf + ".recover"], { stdio: "ignore", windowsHide: true });
      let got = false;
      try {
        withLock(lf, () => { got = true; });
      } finally {
        try { helper.kill(); } catch {}
      }
      check(got === true, "第十一轮 P1-10：fs-lock 陈旧锁遇 .recover 竞争时正常退避并成功拿锁（不忙等超时）");
    } finally {
      fs.rmSync(lockDir, { recursive: true, force: true });
    }

    // P2-9: shell-preference.js dispose 调用 tools.guard 返回的撤销函数
    // 第十四轮 P3-2: shell-preference.js 经 ctx.effect 注册 systemPrompt.section disposer 并防守 null/undefined 事件参数
    const shell = await import("../lib/shell-preference.js");
    let guardDisposed = false;
    let sectionDisposed = 0;
    const cleanups = [];
    const shellEvents = new Map();
    let shellGuard = null;
    shell.apply({
      agents: { list: () => [] },
      on: (ev, fn) => { shellEvents.set(ev, fn); return () => {}; },
      effect: (fn) => { const d = fn(); if (typeof d === "function") cleanups.push(d); },
      systemPrompt: { getSectionOrder: () => 100, section: () => () => { sectionDisposed += 1; } },
      tools: { get: () => undefined, guard: (fn) => { shellGuard = fn; return () => { guardDisposed = true; }; } },
      logger: { warn: () => {} },
    }, { enabled: true });
    let shellNullThrew = false;
    try {
      shellEvents.get("agent/created")?.(undefined);
      shellEvents.get("agent/created")?.(null);
      shellEvents.get("agent/disposed")?.(undefined);
      shellEvents.get("agent/disposed")?.(null);
      shellGuard?.(undefined);
      shellGuard?.(null);
    } catch { shellNullThrew = true; }
    for (const d of cleanups) d();
    check(guardDisposed === true, "第十一轮 P2-9：shell-preference dispose 释放 tools.guard 回调");
    check(sectionDisposed === 1 && !shellNullThrew, "第十四轮 P3-2：shell-preference 注册 section disposer 且防守 null/undefined 参数", JSON.stringify({ sectionDisposed, shellNullThrew }));
    // disabled 时也通过 ctx.effect 释放撤回 section
    const cleanupsOff = [];
    let sectionDisposedOff = 0;
    shell.apply({
      agents: { list: () => [] },
      on: () => () => {},
      effect: (fn) => { const d = fn(); if (typeof d === "function") cleanupsOff.push(d); },
      systemPrompt: { getSectionOrder: () => 100, section: () => () => { sectionDisposedOff += 1; } },
      tools: { get: () => undefined },
      logger: { warn: () => {} },
    }, { enabled: false });
    for (const d of cleanupsOff) d();
    check(sectionDisposedOff === 1, "第十四轮 P3-2：shell-preference 关闭时仍经 ctx.effect 释放 section disposer", String(sectionDisposedOff));

    // 第十四轮 P3-2：guidance.js 防守 agent/disposed 与 systemPrompt.context.text 的 null/undefined 参数
    {
      const gMod = await import("../lib/guidance.js");
      const gHandlers = new Map();
      let gCtxSpec = null;
      let gCtxDisposed = 0;
      const gCleanups = [];
      gMod.apply({
        agentPresets: { composedPreset: () => "flash-lean-ptc-v3-5" },
        on: (ev, fn) => { gHandlers.set(ev, fn); return () => {}; },
        effect: (fn) => { const d = fn(); if (typeof d === "function") gCleanups.push(d); },
        systemPrompt: { context: (spec) => { gCtxSpec = spec; return () => { gCtxDisposed += 1; }; } },
      }, { enabled: true });
      let gNullThrew = false;
      try {
        gHandlers.get("agent/disposed")?.(undefined);
        gHandlers.get("agent/disposed")?.(null);
        if (gCtxSpec) {
          gCtxSpec.text(undefined);
          gCtxSpec.text(null);
        }
      } catch { gNullThrew = true; }
      for (const d of gCleanups) d();
      check(!gNullThrew && (process.platform !== "win32" || gCtxDisposed === 1),
        "第十四轮 P3-2：guidance 防守 null/undefined 参数并经 ctx.effect 释放 context disposer",
        JSON.stringify({ gNullThrew, gCtxDisposed }));
    }

    // 第十四轮 P3-1：compaction-config !!js 表达式与预设 YAML 在 Windows EACCES 下重试读取 settings.json
    {
      const exprV35 = cc.compactionExpression("flash-lean-ptc-v3-5");
      const exprBal = cc.compactionExpression("flash-lean-ptc-v3-5-balance");
      let attempts = 0;
      const fakeProc = {
        env: { DSH_HOME: "/fake-dsh" },
        getBuiltinModule: (id) => {
          if (id === "node:fs") {
            return {
              readFileSync: () => {
                attempts += 1;
                if (attempts === 1) throw Object.assign(new Error("locked"), { code: "EACCES" });
                return JSON.stringify({ context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.44 } } } });
              },
            };
          }
          if (id === "node:path") return path;
          return undefined;
        },
      };
      const got = new Function("ctx", "process", "return (" + exprV35 + ")")({}, fakeProc);
      const ymlV35 = fs.readFileSync(path.join(root, "presets", "flash-lean-ptc-v3-5.patch.yml"), "utf8");
      const ymlBal = fs.readFileSync(path.join(root, "presets", "flash-lean-ptc-v3-5-balance.patch.yml"), "utf8");
      check(attempts === 2 && got.thresholdRatio === 0.44
        && ymlV35.includes("config: !!js " + exprV35)
        && ymlBal.includes("config: !!js " + exprBal),
        "第十四轮 P3-1：compaction !!js 在 EACCES 时重试成功且与两份预设补丁逐字节同步",
        JSON.stringify({ attempts, got }));
    }
  }
  // 第十一轮审计 Batch C 回归：zstd 边界、platform-tags、preset-profile、tar-parity
  {
    const zlib = await import("node:zlib");
    const os = await import("node:os");
    const { splitZstdFrames, decompressZstdFrames, decompressZstdBuffer } = await import("./lib/zstd-frames.mjs");
    // P1-17: RFC 8878 FHD bit 3 保留位非 0 必须判为截断/损坏
    const goodFrame = zlib.zstdCompressSync(Buffer.from("hello-zstd\n"));
    const badFhd = Buffer.from(goodFrame);
    badFhd[4] |= 0x08;
    check(splitZstdFrames(badFhd).truncated === true, "第十一轮 P1-17：zstd-frames 拒绝 FHD bit 3 保留位非 0 的帧");
    // P1-17: 单帧与跨帧累计解压上限（ERR_BUFFER_TOO_LARGE）
    const bomb = zlib.zstdCompressSync(Buffer.alloc(65536, 0x41));
    let bombErr = null;
    try { decompressZstdBuffer(bomb, 1024); } catch (e) { bombErr = e; }
    check(bombErr && bombErr.code === "ERR_BUFFER_TOO_LARGE", "第十一轮 P1-17：单帧超 maxTotalBytes 拒绝解压（防 OOM）");
    const f600 = zlib.zstdCompressSync(Buffer.alloc(600, 0x42));
    let sumErr = null;
    try { decompressZstdFrames([f600, f600], 1000); } catch (e) { sumErr = e; }
    check(sumErr && sumErr.code === "ERR_BUFFER_TOO_LARGE", "第十一轮 P1-17：多帧累计超 maxTotalBytes 拒绝解压");

    // P2-12: platform-tags 流式数组与列表项块标量
    const { platformTagLines } = await import("./platform-tags.mjs");
    check(JSON.stringify(platformTagLines("a: [!!js true]\nb: [1,!!js false]")) === "[1,2]",
      "第十一轮 P2-12：platformTagLines 检出流式数组中的 !!js");
    check(JSON.stringify(platformTagLines("- |-\n  !!js not a tag\n  plain text\n")) === "[]",
      "第十一轮 P2-12：platformTagLines 忽略列表项块标量内的 !!js");

    // P2-13: preset-profile blockRows 兼容 Cordis before/after/delete 与引号内 #
    // P1-15: applyProfilePatches 支持 - delete: <id> 与 - id / delete: true（含 group 递归摘除与多重 BOM）
    const { blockRows, resolveProfileRow, inspectProfile } = await import("./lib/preset-profile.mjs");
    const parsedRows = blockRows([
      "- before: preset-ptc",
      "  insert:",
      "    - id: preset-custom",
      "      name: '@deepseek-ai/dsh-agent-preset'",
      "      config:",
      '        id: "hash # kept" # trailing comment',
      "- delete: preset-old",
      "- insert:",
      "    - id: preset-second",
      "  after: preset-ptc",
    ].join("\n"));
    check(parsedRows.some((r) => r.id === "preset-custom" && r.config?.id === "hash # kept")
      && parsedRows.some((r) => r.delete === "preset-old")
      && parsedRows.some((r) => r.id === "preset-second"),
      "第十一轮 P2-13：blockRows 支持 Cordis before/after/delete 且保留引号内 #", JSON.stringify(parsedRows));
    const delBase = { id: "preset-foo", name: "@deepseek-ai/dsh-agent-preset", config: { id: "foo" } };
    check(resolveProfileRow(delBase, { patches: ["- delete: preset-foo\n"] }) === undefined,
      "P1-15：preset-profile 的 - delete: <id> 摘除目标行");
    check(resolveProfileRow(delBase, { patches: ["\uFEFF\uFEFF- id: preset-foo\n  delete: true\n"] }) === undefined,
      "P1-15：preset-profile 支持 - id / delete: true 与多重 BOM");
    // 第十三轮 P1-18：blockRows 直接剥离 BOM、解析反向 - delete: true/false + id、对列表 delete 及异常 config 缩进 fail-closed
    const bomDirect = blockRows("\uFEFF\uFEFF- id: preset-ptc\n  disabled: true\n");
    check(bomDirect.length === 1 && bomDirect[0].id === "preset-ptc" && bomDirect[0].disabled === true,
      "第十三轮 P1-18：blockRows 直接剥离前导 BOM", JSON.stringify(bomDirect));
    const revDelTrue = blockRows("- delete: true\n  id: preset-ptc\n");
    check(revDelTrue.length === 1 && revDelTrue[0].delete === true && revDelTrue[0].id === "preset-ptc",
      "第十三轮 P1-18：blockRows 将反向 - delete: true + id 解析为布尔与同项 id", JSON.stringify(revDelTrue));
    const revDelFalse = blockRows("- delete: false\n  id: preset-ptc\n  disabled: true\n");
    check(revDelFalse.length === 1 && revDelFalse[0].delete === false && revDelFalse[0].id === "preset-ptc" && revDelFalse[0].disabled === true,
      "第十三轮 P1-18：blockRows 将反向 - delete: false + id 解析为布尔并保留同项字段", JSON.stringify(revDelFalse));
    check(resolveProfileRow(delBase, { patches: ["- delete: true\n  id: preset-foo\n"] }) === undefined,
      "第十三轮 P1-18：resolveProfileRow 支持反向 - delete: true + id 摘除目标行");
    check(resolveProfileRow(delBase, { patches: ["- delete: false\n  id: preset-foo\n"] })?.id === "preset-foo",
      "第十三轮 P1-18：resolveProfileRow 反向 - delete: false + id 不误删目标行");
    const expectBlockFail = (yamlText, label) => {
      let threw = false;
      try { blockRows(yamlText); } catch (e) { threw = /js-yaml@4/.test(String(e?.message || e)); }
      check(threw, label);
    };
    expectBlockFail("- delete:\n    - preset-ptc\n", "第十三轮 P1-18：列表形态 - delete:\\n    - preset-ptc fail-closed");
    expectBlockFail("- id: preset-ptc\n  delete:\n    - foo\n", "第十三轮 P1-18：缩进列表形态 delete: fail-closed");
    expectBlockFail("- id: ptc-runtime\n  config:\n      executionMode: persistent-in-memory\n", "第十三轮 P1-18：ptc-runtime 4 空格嵌套 config fail-closed");
    expectBlockFail("- id: flash-presets\n  config:\n      alias: false\n", "第十三轮 P1-18：flash-presets 4 空格嵌套 alias fail-closed");
    expectBlockFail("- id: flash-presets\n  config:\n    alias:\n        enabled: false\n", "第十三轮 P1-18：alias 下 4 空格嵌套 enabled fail-closed");
    expectBlockFail("- id: ptc-runtime\n    config:\n      executionMode: persistent-in-memory\n", "第十三轮 P1-18：行属性 4 空格缩进 config fail-closed");
    check(blockRows(composed).some((r) => r.id === "flash-presets" && r.config?.alias?.enabled === true),
      "第十三轮 P1-18：标准 cordis.patch.yml 仍能被 blockRows 完整解析");
    const delHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-pp-del-"));
    try {
      const delProf = path.join(delHome, "profiles", "web");
      fs.mkdirSync(delProf, { recursive: true });
      fs.writeFileSync(path.join(delProf, "cordis.patch.yml"), [
        "- insert:",
        "    - id: grp",
        "      group: true",
        "- id: grp",
        "  insert:",
        "    - id: preset-in-group",
        "      name: '@deepseek-ai/dsh-agent-preset'",
        "      config:",
        "        id: in-group",
        "    - id: preset-keep-group",
        "      name: '@deepseek-ai/dsh-agent-preset'",
        "      config:",
        "        id: keep-group",
        "- delete: preset-in-group",
        "- delete: preset-ptc",
        "",
      ].join("\n"));
      const profInfo = inspectProfile({ home: delHome, profile: "web", offline: true });
      check(!profInfo.ids.has("in-group") && !profInfo.ids.has("ptc") && profInfo.ids.has("keep-group"),
        "P1-15：preset-profile delete 递归摘除 group 子行与内建行，保留同组其他行",
        JSON.stringify([...profInfo.ids]));
    } finally {
      fs.rmSync(delHome, { recursive: true, force: true });
    }

    // P1-16: tar-parity 内存比对（同内容通过、内容/权限/空目录差异拒绝、symlink/目录穿越拒绝）
    const { compareTgz } = await import("./tar-parity.mjs");
    const makeTarEntry = (name, body, mode = 0o644, typeflag = "0") => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, 100, "utf8");
      hdr.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
      hdr.write("0000000\0", 108, 8, "ascii");
      hdr.write("0000000\0", 116, 8, "ascii");
      hdr.write(body.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
      hdr.write("00000000000\0", 136, 12, "ascii");
      hdr.fill(0x20, 148, 156);
      hdr.write(typeflag, 156, 1, "ascii");
      hdr.write("ustar\0", 257, 6, "ascii");
      hdr.write("00", 263, 2, "ascii");
      let sum = 0;
      for (let i = 0; i < 512; i++) sum += hdr[i];
      hdr.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
      const pad = (512 - (body.length % 512)) % 512;
      return Buffer.concat([hdr, body, Buffer.alloc(pad, 0)]);
    };
    const packTgz = (entries) => zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024, 0)]));
    const tdir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-tarparity-"));
    try {
      const tA = path.join(tdir, "a.tgz");
      const tB = path.join(tdir, "b.tgz");
      const tMode = path.join(tdir, "mode.tgz");
      const tDir = path.join(tdir, "emptydir.tgz");
      const tSym = path.join(tdir, "sym.tgz");
      const tTrav = path.join(tdir, "trav.tgz");
      const tPax = path.join(tdir, "pax.tgz");
      const tPaxPlain = path.join(tdir, "pax-plain.tgz");
      const paxRec = (key, valBuf) => {
        const tail = Buffer.concat([Buffer.from(" " + key + "=", "utf8"), valBuf, Buffer.from("\n")]);
        let len = String(tail.length + 1).length + tail.length;
        while (String(len).length + tail.length !== len) len = String(len).length + tail.length;
        return Buffer.concat([Buffer.from(String(len), "ascii"), tail]);
      };
      const paxPayload = Buffer.concat([
        paxRec("LIBARCHIVE.xattr.com.apple.provenance", Buffer.from([0x01, 0xff, 0xfe, 0x80, 0x00, 0x02])),
        paxRec("path", Buffer.from("package/中文-file.txt", "utf8")),
      ]);
      fs.writeFileSync(tA, packTgz([makeTarEntry("package/bin.sh", Buffer.from("hi\n"), 0o644)]));
      fs.writeFileSync(tB, packTgz([makeTarEntry("package/bin.sh", Buffer.from("hi\n"), 0o644)]));
      fs.writeFileSync(tMode, packTgz([makeTarEntry("package/bin.sh", Buffer.from("hi\n"), 0o755)]));
      fs.writeFileSync(tDir, packTgz([makeTarEntry("package/bin.sh", Buffer.from("hi\n"), 0o644), makeTarEntry("package/empty/", Buffer.alloc(0), 0o755, "5")]));
      fs.writeFileSync(tSym, packTgz([makeTarEntry("package/link", Buffer.alloc(0), 0o777, "2")]));
      fs.writeFileSync(tTrav, packTgz([makeTarEntry("../escape", Buffer.from("x"), 0o644)]));
      fs.writeFileSync(tPax, packTgz([
        makeTarEntry("PaxHeader/placeholder", paxPayload, 0o644, "x"),
        makeTarEntry("package/placeholder", Buffer.from("ok\n"), 0o644),
      ]));
      fs.writeFileSync(tPaxPlain, packTgz([makeTarEntry("package/中文-file.txt", Buffer.from("ok\n"), 0o644)]));
      check(compareTgz(tA, tB).ok === true, "第十一轮 P1-16：tar-parity 相同 tarball 通过校验");
      check(compareTgz(tPax, tPaxPlain).ok === true, "macOS bsdtar PAX 二进制 xattr 与 UTF-8 path 按字节偏移准确解析");
      check(compareTgz(tA, tMode).ok === false, "第十一轮 P1-16：tar-parity 检出可执行权限位差异");
      check(compareTgz(tA, tDir).ok === false, "第十一轮 P1-16：tar-parity 检出多余空目录差异");
      const entry = makeTarEntry("package/bin.sh", Buffer.from("hi\n"));
      const corruptHeader = Buffer.from(entry);
      corruptHeader[136] ^= 1;
      const invalid = path.join(tdir, "invalid.tgz");
      for (const [label, bytes] of [
        ["损坏的头校验和", packTgz([corruptHeader])],
        ["截断的结束块", zlib.gzipSync(Buffer.concat([entry, Buffer.alloc(512)]))],
        ["结束标记后的非零数据", packTgz([entry, Buffer.alloc(1024), entry])],
        ["重复的同名文件", packTgz([entry, entry])],
        ["文件与父目录冲突", packTgz([entry, makeTarEntry("package/bin.sh/nested", Buffer.alloc(0))])],
        ["畸形 PAX 长度", packTgz([makeTarEntry("pax", Buffer.from("999 path=a\n"), 0o644, "x"), entry])],
        ["以斜杠结尾的非目录条目", packTgz([makeTarEntry("package/link/", Buffer.alloc(0), 0o777, "2")])],
      ]) {
        fs.writeFileSync(invalid, bytes);
        let rejected = false;
        try { compareTgz(tA, invalid); } catch { rejected = true; }
        check(rejected, "tar-parity 拒绝" + label);
      }
      let symRejected = false;
      try { compareTgz(tA, tSym); } catch { symRejected = true; }
      let travRejected = false;
      try { compareTgz(tA, tTrav); } catch { travRejected = true; }
      check(symRejected && travRejected, "第十一轮 P1-16：tar-parity 拒绝符号链接与目录穿越条目");
    } finally {
      fs.rmSync(tdir, { recursive: true, force: true });
    }
  }

  // 统一设置存储、按预设上下文滑块 API、安全鉴权与运行期热同步回归
  {
    const os = await import("node:os");
    const { EventEmitter } = await import("node:events");
    const ss = await import("../lib/settings-store.js");
    const sr = await import("../lib/settings-route.js");
    const cc = await import("../lib/compaction-config.js");

    const sHome = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-settings-hub-"));
    try {
      const env = { DSH_HOME: sHome };
      const store = ss.createSettingsStore({ env });
      check(Object.keys(store.getState().context.presets).length === 0, "settings-store：初始为空配置");

      // 校验器：拒绝非法预设、原型污染、越界比例、非法 retainTokens 与互斥字段
      check(!ss.validateContextPatch({ context: { presets: { unknown: { thresholdRatio: 0.5 } } } }).ok, "settings-store：拒绝未知 preset id");
      check(!ss.validateContextPatch(JSON.parse('{"context":{"presets":{"__proto__":{"thresholdRatio":0.5}}}}')).ok, "settings-store：拒绝 JSON 原型污染键");
      check(!ss.validateContextPatch({ context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.05 } } } }).ok, "settings-store：拒绝低于 0.10 的滑块值");
      check(!ss.validateContextPatch({ context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.99 } } } }).ok, "settings-store：拒绝高于 0.95 的滑块值");
      check(!ss.validateContextPatch({ context: { presets: { "flash-lean-ptc-v3-5": { retainTokens: -1 } } } }).ok, "settings-store：拒绝负 retainTokens");
      check(!ss.validateContextPatch({ context: { resetAll: true, presets: { "flash-lean-ptc-v3-5": { auto: false } } } }).ok, "settings-store：拒绝 resetAll 与 presets 混用");
      check(!ss.validateContextPatch({ context: { resetAll: false } }).ok, "settings-store：拒绝 resetAll: false 且无 presets 的空补丁");
      const vResetFalse = ss.validateContextPatch({ context: { resetAll: false, presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.42 } } } });
      check(vResetFalse.ok === true && vResetFalse.resetAll === false && vResetFalse.presets["flash-lean-ptc-v3-5"]?.thresholdRatio === 0.42,
        "settings-store：resetAll: false 搭配 presets 时正常校验并保留 presets 变更", JSON.stringify(vResetFalse));
      assert.equal(fs.existsSync(store.filePath()), false);
      store.update(base => ss.applyContextPatch(base, vResetFalse));
      assert.equal(ss.createSettingsStore({ env }).presetRow("flash-lean-ptc-v3-5").thresholdRatio, 0.42);
      check(true, "FR01 设置文件首次写入可初始化并重新加载");

      // 写入磁盘并保留未知未来 features 命名空间
      fs.mkdirSync(path.join(sHome, "flash-presets"), { recursive: true });
      fs.writeFileSync(ss.settingsPath(env), JSON.stringify({
        schemaVersion: 1,
        context: { presets: {} },
        features: { futureFlag: { enabled: true } },
      }), "utf8");
      const v1 = ss.validateContextPatch({ context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.36, retainTokens: 40000 } } } });
      check(v1.ok === true, "settings-store：合法单预设补丁通过校验");
      store.update((base) => ss.applyContextPatch(base, v1));
      const reloaded = ss.createSettingsStore({ env }).getState();
      check(reloaded.context.presets["flash-lean-ptc-v3-5"]?.thresholdRatio === 0.36
        && reloaded.context.presets["flash-lean-ptc-v3-5"]?.retainTokens === 40000
        && reloaded.context.presets["flash-lean-ptc-v3-5-balance"] === undefined
        && reloaded.features?.futureFlag?.enabled === true,
        "settings-store：原子落盘按预设隔离并保留未来 features 命名空间", JSON.stringify(reloaded));

      // compaction-config 优先级：env > panel > profile > compaction-basic > default
      const rPanel = cc.resolveCompactionConfig({ mode: "late", retainTokens: 12000 }, {}, { thresholdRatio: 0.8 }, "flash-lean-ptc-v3-5", reloaded);
      check(rPanel.thresholdRatio === 0.36 && rPanel.sources.thresholdRatio === "panel" && rPanel.retainTokens === 40000 && rPanel.sources.retainTokens === "panel",
        "compaction-config：面板设置优先于 profile 与 compaction-basic", JSON.stringify(rPanel));
      const rOther = cc.resolveCompactionConfig({}, {}, null, "flash-lean-ptc-v3-5-balance", reloaded);
      check(rOther.thresholdRatio === 0.35 && rOther.sources.thresholdRatio === "default",
        "compaction-config：未覆盖预设不受另一预设面板滑块影响", JSON.stringify(rOther));
      const rEnvLock = cc.resolveCompactionConfig({}, { DSH_FLASH_PRESETS_COMPACTION_RATIO: "0.75" }, null, "flash-lean-ptc-v3-5", reloaded);
      check(rEnvLock.thresholdRatio === 0.75 && rEnvLock.sources.thresholdRatio === "env" && rEnvLock.retainTokens === 40000 && rEnvLock.sources.retainTokens === "panel",
        "compaction-config：环境变量仅锁定对应字段且优先级高于面板", JSON.stringify(rEnvLock));
      const locks = cc.compactionEnvLocks({ DSH_FLASH_PRESETS_COMPACTION_RATIO: "0.75" });
      check(locks.any === true && locks.thresholdRatio === true && locks.auto === false && locks.retainTokens === false && locks.vars.length === 1,
        "compactionEnvLocks：精确识别字段级锁定状态", JSON.stringify(locks));

      // settings-route HTTP 鉴权 + GET/POST + 运行期热同步（含历史别名会话与只读配置回退）
      const byId = {
        "flash-lean-ptc-v3-5": { auto: true, thresholdRatio: 0.36, retainTokens: 40000, sources: { auto: "default", thresholdRatio: "panel", retainTokens: "panel" } },
        "flash-lean-ptc-v3-5-balance": { auto: true, thresholdRatio: 0.35, retainTokens: 20000, sources: { auto: "default", thresholdRatio: "default", retainTokens: "default" } },
      };
      const liveCfgV35 = { auto: true, thresholdRatio: 0.25, retainTokens: 20000 };
      const frozenCfgBal = Object.freeze({ auto: true, thresholdRatio: 0.35, retainTokens: 20000 });
      const otherCfg = { auto: true, thresholdRatio: 0.90, retainTokens: 20000 };
      const agentV35 = { id: "a1", session: { id: "s1", header: { agentPreset: "flash-lean-ptc-v3" } }, ctx: {} };
      const agentBal = { id: "a2", session: { id: "s2", header: { agentPreset: "flash-lean-ptc-v3-5-balance" } }, ctx: {} };
      const agentStd = { id: "a3", session: { id: "s3", header: { agentPreset: "standard" } }, ctx: {} };
      const fakeCtx = {
        get: (name) => {
          if (name === "agents") return { list: () => [agentV35, agentBal, agentStd] };
          if (name === "agentPresets") return {
            composedPreset: (c) => c === agentBal.ctx ? "flash-lean-ptc-v3-5-balance" : null,
            serviceFor: (ag, svc) => {
              if (svc !== "compaction") return undefined;
              if (ag === agentV35) return { config: liveCfgV35 };
              if (ag === agentBal) return { config: frozenCfgBal };
              return { config: otherCfg };
            },
          };
          if (name === "connection") return { admit: () => ({ peer: { principal: { kind: "owner" } } }) };
          return undefined;
        },
      };
      const syncer = sr.createCompactionSynchronizer(fakeCtx, { getPresetCompactionById: () => byId });
      let notifications = 0;
      const handler = sr.createSettingsHandler({
        version: pkgJ.version,
        store,
        profileCompactionCfg: {},
        userBasicCfg: null,
        env,
        onSettingsChanged: (nextState, opts) => {
          notifications++;
          for (const id of Object.keys(byId)) {
            const r = cc.resolveCompactionConfig({}, env, null, id, nextState);
            byId[id] = { auto: r.auto, thresholdRatio: r.thresholdRatio, retainTokens: r.retainTokens, sources: r.sources };
          }
          return opts.sync ? syncer.syncAll() : null;
        },
        getLiveCompaction: (targetCtx) => syncer.inspectLive(targetCtx),
        getRuntimeInfo: () => ({ features: { planMode: "mounted", core: "mounted", promptCache: "mounted", alias: "mounted" }, deliveryGateEnabled: false, preferFlBash: true, flBashPlatform: true, modifiedFilesCount: 0, legacyOverridesCount: 0 }),
      });

      const callRoute = async (method, body, opts = {}) => {
        const req = new EventEmitter();
        req.method = method;
        req.url = sr.SETTINGS_API_PATH;
        req.headers = {
          host: "127.0.0.1:3081",
          ...(opts.origin ? { origin: opts.origin } : {}),
          ...(opts.client === false ? {} : { "x-plan-mode-client": "1" }),
          ...(method === "POST" ? { "content-type": opts.ctype ?? "application/json" } : {}),
        };
        let status = 0;
        let text = "";
        const res = {
          writeHead: (s) => { status = s; },
          end: (t) => { text = String(t || ""); },
        };
        const p = handler(req, res, fakeCtx, opts.peer);
        if (body !== undefined) {
          req.emit("data", Buffer.from(typeof body === "string" ? body : JSON.stringify(body)));
        }
        req.emit("end");
        await p;
        return { status, body: text ? JSON.parse(text) : null };
      };

      const rNoOwner = await callRoute("GET", undefined, { peer: { principal: { kind: "guest" } } });
      check(rNoOwner.status === 403, "settings-route：非 owner 拒绝（403）", String(rNoOwner.status));
      const rNoHdr = await callRoute("GET", undefined, { client: false, peer: { principal: { kind: "owner" } } });
      check(rNoHdr.status === 403, "settings-route：缺 x-plan-mode-client 拒绝（403）", String(rNoHdr.status));
      const rBadOrigin = await callRoute("POST", { context: { resetAll: true } }, { origin: "https://evil.example", peer: { principal: { kind: "owner" } } });
      check(rBadOrigin.status === 403, "settings-route：跨站 Origin 拒绝（403）", String(rBadOrigin.status));
      const rBadType = await callRoute("POST", "{}", { ctype: "text/plain", peer: { principal: { kind: "owner" } } });
      check(rBadType.status === 415, "settings-route：非 JSON Content-Type 拒绝（415）", String(rBadType.status));
      const rSpoofType = await callRoute("POST", "{}", { ctype: "text/plain; x=application/json", peer: { principal: { kind: "owner" } } });
      check(rSpoofType.status === 415, "settings-route：伪造参数 text/plain; x=application/json 拒绝（415）", String(rSpoofType.status));
      const rUpperType = await callRoute("POST", { context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.48 } } } }, { ctype: "Application/JSON; charset=utf-8", peer: { principal: { kind: "owner" } } });
      check(rUpperType.status === 200 && rUpperType.body?.ok === true, "settings-route：大写 Application/JSON; charset=utf-8 正常放行（200）", String(rUpperType.status));

      const rGet = await callRoute("GET", undefined, { peer: { principal: { kind: "owner" } } });
      check(rGet.status === 200 && rGet.body?.ok === true && rGet.body?.capabilities?.context === true && rGet.body?.context?.presets?.length === 2,
        "settings-route：GET 返回完整 capabilities 与动态预设列表", JSON.stringify(rGet.body?.capabilities));
      {
        const file = store.filePath(), original = fs.readFileSync(file);
        const active = store.getState();
        const get = () => callRoute("GET", undefined, { peer: { principal: { kind: "owner" } } });
        for (const mode of ["directory", "broken-json"]) {
          fs.unlinkSync(file);
          if (mode === "directory") fs.mkdirSync(file);
          else fs.writeFileSync(file, "{");
          assert.equal((await get()).status, 503);
          assert.equal(store.getState(), active);
          assert.equal(byId["flash-lean-ptc-v3-5"].thresholdRatio, 0.48);
          if (mode === "directory") fs.rmdirSync(file);
          fs.writeFileSync(file, original);
        }
        assert.equal((await get()).status, 200);
        check(true, "PLAN-15 设置不可读时不发布空快照，恢复后继续同步");
      }
      {
        const file = store.filePath(), original = fs.readFileSync(file);
        const [a, b] = Object.keys(byId);
        const owner = { peer: { principal: { kind: "owner" } } };
        const get = () => callRoute("GET", undefined, owner);
        const post = () => callRoute("POST", { context: { presets: { [a]: { thresholdRatio: 0.61 } } } }, owner);
        const row = { auto: false, thresholdRatio: 0.72, retainTokens: 9000 };
        const presets = { [a]: { thresholdRatio: 0.46 }, [b]: row };
        const features = { sample: 12, future: [{ nested: [true, null] }] };
        const good = { schemaVersion: 1, context: { presets }, features };
        fs.writeFileSync(file, JSON.stringify(good));
        assert.equal((await get()).status, 200);
        const active = store.getState(), count = notifications;
        const bad = [
          [good], null, false, {}, { ...good, context: [] }, { ...good, context: {} },
          { ...good, context: { presets: [presets] } }, { ...good, context: { presets: null } },
          { ...good, features: [] }, { ...good, features: null }, { ...good, features: { nested: [{ constructor: 1 }] } },
          { ...good, schemaVersion: "1" }, { ...good, schemaVersion: null }, { ...good, schemaVersion: 2 },
          { ...good, updatedAt: 1 }, { ...good, extra: 42 }, { ...good, context: { presets, extra: 42 } },
          { ...good, context: { presets: { ...presets, unknown: row } } },
          ...[[row], null, {}, false, { ...row, extra: 42 }, { ...row, auto: 0 }, { ...row, thresholdRatio: 0 },
            { ...row, retainTokens: "2.5" }].map(value => ({ ...good, context: { presets: { ...presets, [b]: value } } })),
        ];
        const verifyRejected = async (bytes) => {
          assert.equal((await post()).status, 503);
          assert.equal(store.getState(), active);
          assert.equal(notifications, count);
          assert.deepEqual(fs.readFileSync(file), bytes);
        };
        for (const text of ["{", ...bad.map(value => JSON.stringify(value))]) {
          const bytes = Buffer.from(text);
          fs.writeFileSync(file, bytes);
          assert.equal((await get()).status, 503, text);
          assert.deepEqual(store.load(), active);
          await verifyRejected(bytes);
        }
        assert.throws(() => ss.createSettingsStore({ env }).save());
        assert.equal(byId[b].thresholdRatio, 0.72);
        assert.equal(byId[b].auto, false);
        check(true, "FR01 异常根、版本、容器、行或字段拒绝 GET/POST，原文件、最后快照和回调次数不变");

        // 提交前锁丢失，重试也失败，不能提交内存或广播已应用的假象。
        const bytes = Buffer.from(JSON.stringify(good));
        fs.writeFileSync(file, bytes);
        const update = store.update;
        try {
          store.update = mutate => update(base => {
            fs.unlinkSync(file + ".lock");
            return mutate(base);
          });
          await verifyRejected(bytes);
        } finally { store.update = update; }

        // 文件修复后直接 POST。较早的实例须在锁内读到另一实例最近保存的 B。
        const legacy = { context: { presets: { [b]: { thresholdRatio: "0.99", retainTokens: "600000" } } }, features };
        fs.writeFileSync(file, JSON.stringify(legacy));
        const other = ss.createSettingsStore({ env });
        other.update(base => ss.applyContextPatch(base, ss.validateContextPatch({ context: { presets: { [b]: { auto: false } } } })));
        assert.equal((await post()).status, 200);
        assert.equal(notifications, count + 1);
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(saved.schemaVersion, 1);
        assert.equal(saved.context.presets[a].thresholdRatio, 0.61);
        assert.deepEqual(saved.context.presets[b], { auto: false, thresholdRatio: 0.99, retainTokens: 600000 });
        assert.deepEqual(saved.features, features);
        assert.deepEqual(store.presetRow(b), saved.context.presets[b]);
        fs.writeFileSync(file, original);
        assert.equal((await get()).status, 200);
        check(true, "FR01 提交失败不广播，恢复后保留旧格式数值、嵌套 features 和其他实例的更新");
      }

      // 第十四轮 P1-11：buildSettingsSnapshot 输出 fallback / fallbackRatio（清掉 panel 层后的真实回退值）
      {
        const snapProfile = sr.buildSettingsSnapshot({
          version: pkgJ.version,
          store,
          profileCompactionCfg: { mode: "late", retainTokens: 16000 },
          userBasicCfg: { thresholdRatio: 0.72, auto: false },
          env: {},
        });
        const p35 = snapProfile.context.presets.find((p) => p.id === "flash-lean-ptc-v3-5");
        check(p35?.effective?.thresholdRatio === 0.48
          && p35?.fallback?.thresholdRatio === 0.9
          && p35?.fallback?.auto === true
          && p35?.fallback?.retainTokens === 16000
          && p35?.fallback?.mode === "late"
          && p35?.fallbackRatio === 0.9,
          "第十四轮 P1-11：buildSettingsSnapshot 在存在 profile 覆盖时准确输出 fallback 与 fallbackRatio",
          JSON.stringify({ effective: p35?.effective, fallback: p35?.fallback, fallbackRatio: p35?.fallbackRatio }));

        const snapBasic = sr.buildSettingsSnapshot({
          version: pkgJ.version,
          store,
          profileCompactionCfg: {},
          userBasicCfg: { thresholdRatio: 0.72, auto: false },
          env: {},
        });
        const p35Basic = snapBasic.context.presets.find((p) => p.id === "flash-lean-ptc-v3-5");
        check(p35Basic?.effective?.thresholdRatio === 0.48
          && p35Basic?.fallback?.thresholdRatio === 0.72
          && p35Basic?.fallback?.auto === false
          && p35Basic?.fallback?.mode === "off"
          && p35Basic?.fallbackRatio === 0.72,
          "第十四轮 P1-11：buildSettingsSnapshot 在存在 compaction-basic 覆盖时准确输出 fallback 与 fallbackRatio",
          JSON.stringify({ effective: p35Basic?.effective, fallback: p35Basic?.fallback, fallbackRatio: p35Basic?.fallbackRatio }));

        const snapDefault = sr.buildSettingsSnapshot({
          version: pkgJ.version,
          store,
          profileCompactionCfg: {},
          userBasicCfg: null,
          env: {},
        });
        const p35Def = snapDefault.context.presets.find((p) => p.id === "flash-lean-ptc-v3-5");
        const pBalDef = snapDefault.context.presets.find((p) => p.id === "flash-lean-ptc-v3-5-balance");
        check(p35Def?.fallbackRatio === 0.25 && pBalDef?.fallbackRatio === 0.35,
          "第十四轮 P1-11：buildSettingsSnapshot 无下层覆盖时 fallbackRatio 回退各预设默认值",
          JSON.stringify({ v35: p35Def?.fallbackRatio, bal: pBalDef?.fallbackRatio }));
      }

      const rPost = await callRoute("POST", { context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.52, auto: false } } } }, { peer: { principal: { kind: "owner" } } });
      check(rPost.status === 200 && rPost.body?.ok === true
        && liveCfgV35.thresholdRatio === 0.52 && liveCfgV35.auto === false
        && otherCfg.thresholdRatio === 0.90
        && rPost.body?.liveSync?.syncedAgents === 1 && rPost.body?.liveSync?.readOnlyAgents === 1
        && rPost.body?.liveSync?.readonly === true,
        "settings-route：POST 原子保存并热同步活跃 Flash 会话（含历史别名），不影响原生预设且安全识别只读配置",
        JSON.stringify({ liveCfgV35, otherCfg, liveSync: rPost.body?.liveSync }));

      // M-03：当只读宿主（frozenCfgBal=0.35/20000）的已保存配置被修改为 0.68/40000 时，POST 与 GET 均如实暴露宿主实际生效值与 readonly/matchesSaved=false
      const rPostBal = await callRoute("POST", { context: { presets: { "flash-lean-ptc-v3-5-balance": { thresholdRatio: 0.68, retainTokens: 40000 } } } }, { peer: { principal: { kind: "owner" } } });
      const balPost = rPostBal.body?.context?.presets?.find((p) => p.id === "flash-lean-ptc-v3-5-balance");
      const rGetBal = await callRoute("GET", undefined, { peer: { principal: { kind: "owner" } } });
      const balGet = rGetBal.body?.context?.presets?.find((p) => p.id === "flash-lean-ptc-v3-5-balance");
      check(balPost?.effective?.thresholdRatio === 0.68
        && balPost?.live?.readonly === true && balPost?.live?.thresholdRatio === 0.35 && balPost?.live?.retainTokens === 20000 && balPost?.live?.matchesSaved === false
        && balGet?.live?.readonly === true && balGet?.live?.thresholdRatio === 0.35 && balGet?.live?.matchesSaved === false
        && rGetBal.body?.runtime?.compactionSync?.readonly === true && rGetBal.body?.runtime?.compactionSync?.readOnlyAgents === 1,
        "M-03 settings-route：只读宿主（deepFreeze）在 POST/GET 均如实暴露当前实际生效值与只读状态",
        JSON.stringify({ balPostLive: balPost?.live, balGetLive: balGet?.live, compactionSync: rGetBal.body?.runtime?.compactionSync }));

      const rReset = await callRoute("POST", { context: { resetAll: true } }, { peer: { principal: { kind: "owner" } } });
      check(rReset.status === 200 && liveCfgV35.thresholdRatio === 0.25 && liveCfgV35.auto === true
        && rReset.body.context.presets.every((p) => p.modified === false),
        "settings-route：resetAll 清空面板覆盖并同步恢复出厂默认", JSON.stringify(liveCfgV35));

      // 部分只读配置回滚：thresholdRatio 不可写时必须回滚已赋值的 auto，避免半写入漂移
      const partialCfg = { auto: true, retainTokens: 20000 };
      Object.defineProperty(partialCfg, "thresholdRatio", { value: 0.25, writable: false, enumerable: true });
      const partialAgent = { id: "a4", session: { id: "s4", header: { agentPreset: "flash-lean-ptc-v3-5" } }, ctx: { get: (k) => k === "compaction" ? { config: partialCfg } : undefined } };
      const partialSync = sr.createCompactionSynchronizer({ get: () => undefined }, {
        getPresetCompactionById: () => ({ "flash-lean-ptc-v3-5": { auto: false, thresholdRatio: 0.65, retainTokens: 40000 } }),
      });
      check(partialSync.syncAgent(partialAgent) === "readonly" && partialCfg.auto === true && partialCfg.thresholdRatio === 0.25 && partialCfg.retainTokens === 20000,
        "settings-route：部分只读 compaction.config 失败时完整回滚已改字段", JSON.stringify(partialCfg));

      {
        const [id, balance] = Object.keys(byId);
        const cfg = ratio => ({ auto: true, thresholdRatio: ratio, retainTokens: 20000 });
        const make = (agentPreset, compaction) => ({ ctx: { compaction }, session: { header: { agentPreset } } });
        const quoteEngine = { config: { ...cfg(0.25), retainTail: true, quoteTokens: 32768 } };
        const quoteAgent = make(id, quoteEngine);
        let panel = { thresholdRatio: 0.42 };
        const quoteSync = sr.createCompactionSynchronizer({ agents: { list: () => [quoteAgent] } }, {
          getPresetCompactionById: () => ({ [id]: cc.resolveCompactionConfig({}, {}, {}, id, panel, '0.4.1-alpha.1') }),
        });
        for (const [saved, tail] of [[panel, false], [{ retainTokens: 20000 }, true], [null, false]]) {
          panel = saved;
          const status = quoteSync.syncAll();
          assert.equal(status.syncedAgents, 1);
          assert.equal(status.presets[id].retainTail, tail);
          assert.equal(quoteEngine.config.retainTail, tail);
          if (!tail) assert.equal(quoteEngine.config.quoteTokens, 5000);
        }
        check(true, "settings-route：只改阈值保持摘录，显式 20K 切换原文，重置恢复摘录");
        const shared = { config: cfg(0.61) };
        const agents = [make(id, shared), make(balance, shared)];
        const sync = sr.createCompactionSynchronizer({ agents: { list: () => agents } }, { getPresetCompactionById: () => byId });
        assert.equal(sync.syncAgent(agents[0]), "conflict");
        for (const second of [shared, { config: shared.config }]) {
          agents[1] = make(balance, second);
          const status = sync.syncAll();
          assert.equal(status.syncedAgents, 0);
          assert.ok(status.presets[id].conflict && status.presets[balance].conflict);
          assert.equal(shared.config.thresholdRatio, 0.61);
        }
        agents[1] = make(balance, { config: cfg(0.66), updateConfig() {} });
        const unchanged = sync.syncAll();
        assert.equal(unchanged.syncedAgents, 1);
        assert.equal(unchanged.presets[balance].matchesSaved, false);
        assert.equal(shared.config.thresholdRatio, 0.25);
        agents[1] = make(balance, { config: cfg(0.66), async updateConfig() { throw new Error('write rejected'); } });
        assert.equal(sync.syncAgent(agents[1]), "unconfirmed");
        const deferred = sync.syncAll();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(deferred.syncedAgents, 1);
        assert.equal(deferred.presets[balance].matchesSaved, false);
        let writes = 0;
        shared.updateConfig = next => { writes++; Object.assign(shared.config, next); };
        agents[1] = make(id, shared);
        assert.equal(sync.syncAll().syncedAgents, 2);
        assert.equal(writes, 1);
        check(true, "PLAN-16 共享配置冲突拒写，相同策略只写一次，按实际读回值报告");

        shared.config.thresholdRatio = 0.81;
        agents[1] = make(id, { config: Object.freeze(cfg(0.25)) });
        const first = sync.inspectLive().presets[id];
        agents.reverse();
        assert.deepEqual(sync.inspectLive().presets[id], first);
        assert.ok(first.mixed && first.readonly && !first.matchesSaved && !Object.hasOwn(first, "thresholdRatio"));
        check(true, "LIVE 多个会话实际值不一致时不依赖枚举顺序");
      }

      // disposed 后拒绝写入（503）
      const disposedHandler = sr.createSettingsHandler({
        version: pkgJ.version, store, profileCompactionCfg: {}, userBasicCfg: null, env,
        isDisposed: () => true,
      });
      const rDisp = await (async () => {
        const req = new EventEmitter(); req.method = "POST"; req.url = sr.SETTINGS_API_PATH;
        req.headers = { host: "127.0.0.1:3081", "x-plan-mode-client": "1", "content-type": "application/json" };
        let st = 0; const res = { writeHead: (s) => { st = s; }, end: () => {} };
        const p = disposedHandler(req, res, fakeCtx, { principal: { kind: "owner" } });
        req.emit("data", Buffer.from('{"context":{"resetAll":true}}')); req.emit("end");
        await p; return st;
      })();
      check(rDisp === 503, "settings-route：dispose 后拒绝请求（503）", String(rDisp));
    } finally {
      fs.rmSync(sHome, { recursive: true, force: true });
    }
  }
}

if (problems.length > 0) {
  console.error("✖ run_code 优化 A 的「安装即优化」未兑现（" + problems.length + " 处）：");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log("✓ 只读工具沿用原生并发声明，补充标记按需开启");
