#!/usr/bin/env node
// 核心运行时与组合行单测（core / bundle / row-overrides / compaction / package-integrity / fl-bash-row）。
import { coreStatus } from "../lib/core.js";
import core from "../lib/core.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

function mount(tools, env) {
  const logs = [];
  const info = console.info;
  const warn = console.warn;
  console.info = (...a) => logs.push(a.join(" "));
  console.warn = (...a) => logs.push(a.join(" "));
  const child = { tools, agents: { list: () => [] }, on: () => {} };
  const ctx = { inject: (names, cb) => cb(child), effect: (fn) => { fn(); }, get: () => undefined };
  try {
    core.apply(ctx, {});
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

// ② 装上即生效
delete process.env.DSH_FLASH_PRESETS_CONCURRENCY;
const okLogs = mount(toolsWith(["glob", "grep", "read"]));
const line = okLogs.find((l) => /\[tool-concurrency\] v\d+\.\d+\.\d+ 生效/.test(l)) || "";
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
for (const id of ["flash-presets", "preset-flash-lean-ptc-v3", "preset-flash-lean-ptc-v3-balance"]) {
  const b = rowOf(id);
  check(!!b, "组合配置里有 " + id + " 这一行");
  if (b) check(!/^ {6}disabled: true/m.test(b), id + " 不是 disabled（行级）");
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
  check(e2.toolConcurrency.enabled === true && e2.alias.enabled === true && e2.planMode.enabled === true && e2.deliveryGate.maxRounds === 2,
    "用户整段替换新行 config 时，缺的键回落到组合包默认值", JSON.stringify(e2));
  const js = ro.collectRowOverrides([{ id: "delivery-gate", disabled: { __expr: "process.platform" } }]);
  check(js.found.length === 1 && /无法换算/.test(js.found[0].note || ""), "!!js 形式的 disabled 不静默吞掉，带说明");
  // D-P1-1 回归：旧行 disabled: false 不得把默认关闭的 delivery-gate 打开，也不得压过先前的 config.enabled: false
  const dgFalse = ro.effectiveConfig({}, ro.collectRowOverrides([{ id: "delivery-gate", disabled: false }]));
  check(dgFalse.deliveryGate.enabled === false, "delivery-gate 旧行 disabled:false 不静默启用默认关闭的交付门", JSON.stringify(dgFalse.deliveryGate));
  const fsOffThenFalse = ro.collectRowOverrides([{ id: "flash-sh", config: { enabled: false } }, { id: "flash-sh", disabled: false }]);
  check(fsOffThenFalse.legacy.flashSh?.enabled === false, "flash-sh 先 config.enabled:false 再 disabled:false 保持关闭", JSON.stringify(fsOffThenFalse.legacy.flashSh));
  // Audit 8：磁盘 !!js 占位节点不得覆盖 Cordis 已求值的 received 字段
  const jsKeep = ro.effectiveConfig(
    { deliveryGate: { enabled: true, maxRounds: 3 } },
    ro.collectRowOverrides([{ id: "flash-presets", config: { deliveryGate: { enabled: { __jsExpr: "process.env.X === '1'" }, maxRounds: 3 } } }]),
  );
  // 用户顶层 compaction-basic 手动配置采集（按 Cordis patch 语义后写覆写前写）
  const cb = ro.collectRowOverrides([
    { id: "compaction-basic", config: { thresholdRatio: 0.7, retainTokens: 30000 } },
    { id: "compaction-basic", config: { thresholdRatio: 0.8, auto: false } },
  ]);
  check(cb.compactionBasic && cb.compactionBasic.thresholdRatio === 0.8 && cb.compactionBasic.auto === false && cb.compactionBasic.retainTokens === undefined,
    "row-overrides：采集顶层 compaction-basic 手动配置（后写替换前写）", JSON.stringify(cb.compactionBasic));
}
{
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
  const aliasMount = mounted.find((m) => m.name === "dsh-flash-presets/alias");
  check(!!aliasMount && JSON.stringify(aliasMount.inject) === '["agentPresets"]', "别名层作为子插件只 inject agentPresets");
  const coreMount = mounted.find((m) => m.name === "flash-presets-core");
  check(!!coreMount && coreMount.cfg.toolConcurrency.enabled === true, "优化 A 子插件拿到 toolConcurrency 配置");
  const pcMount = mounted.find((m) => m.name === "dsh-flash-presets/prompt-cache");
  check(!!pcMount && JSON.stringify(pcMount.inject) === '["systemPrompt"]', "前缀缓存稳定器作为子插件只 inject systemPrompt（CLI/Web/桌面通用）");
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
  try { await bundle.apply(fakeCtxFalse, { ...ro.BUNDLE_DEFAULTS, planMode: false, alias: false }); } finally { Object.assign(console, saved2); }
  const stFalse = bundle.bundleState();
  check(stFalse.features.planMode === "off" && stFalse.features.alias === "off",
    "bundle.js：布尔 false 子功能开关被安全识别为 off", JSON.stringify(stFalse.features));
  // loader.store 中存在用户手动 compaction-basic 配置时，bundle 启动状态保留用户手动配置而不被默认 0.25 覆盖
  const fakeCtxBasic = {
    get: (name) => (name === "loader" ? { store: { "compaction-basic": { disabled: true, options: { id: "compaction-basic", config: { thresholdRatio: 0.8, retainTokens: 35000 } } } } } : undefined),
    plugin: () => {},
  };
  const saved3 = { info: console.info, warn: console.warn, error: console.error };
  console.info = console.warn = console.error = () => {};
  try { await bundle.apply(fakeCtxBasic, ro.BUNDLE_DEFAULTS); } finally { Object.assign(console, saved3); }
  const stBasic = bundle.bundleState();
  check(stBasic.compaction && stBasic.compaction.mode === "custom" && stBasic.compaction.thresholdRatio === 0.8 && stBasic.compaction.retainTokens === 35000 && stBasic.compaction.source === "compaction-basic",
    "bundle.js：保留用户顶层 compaction-basic 手动配置（即使宿主行 disabled:true）", JSON.stringify(stBasic.compaction));
  for (const fn of cleanups) fn();
  check(bundle.bundleState() === null, "bundle.js：dispose 后清空 lastState");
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
  const pkgJ = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  // 随包发行（用户决定：8 MB 不算负担，从 npm 装 presets 就能直接启用）：实现与 exe 在包里，不再依赖单独的 fl-bash 包
  check(!pkgJ.optionalDependencies?.["fl-bash"] && !pkgJ.dependencies?.["fl-bash"] && !pkgJ.optionalDependencies?.["dsh-flash-sh"], "不依赖单独的 fl-bash 包（随包发行）", JSON.stringify(pkgJ.optionalDependencies ?? {}));
  check(pkgJ.files.includes("vendor/") && pkgJ.files.includes("lib/") && !pkgJ.files.some((f) => /^plugins/.test(f)), "files 带 vendor/（flash-sh.exe）与 lib/（lib/fl-bash.js），不带 plugins/", JSON.stringify(pkgJ.files));
  check(!pkgJ.os && !pkgJ.cpu && !pkgJ.dsh?.bundle?.platforms, "presets 本身不限平台（exe 随包下载，只在 Windows x64 上注册工具）");
  check(/sync-fl-bash\.mjs/.test(pkgJ.scripts.prepack) && /sync-fl-bash\.mjs --check/.test(pkgJ.scripts.verify), "prepack 同步、verify 校验 fl-bash 随包副本");
  {
    const crypto = await import("node:crypto");
    const syncPairs = [
      ["lib/index.js", "lib/fl-bash.js"],
      ["lib/fl-bash/env.js", "lib/fl-bash/env.js"],
      ["lib/fl-bash/approval-ui.js", "lib/fl-bash/approval-ui.js"],
      ["lib/fl-bash/spill.js", "lib/fl-bash/spill.js"],
      ["lib/fl-bash/standby.js", "lib/fl-bash/standby.js"],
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
  for (const lang of ["zh", "en"]) {
    const m = JSON.parse(fs.readFileSync(path.join(root, "locale", "fl-bash", lang + ".json"), "utf8"));
    check(m.meta && m.meta.title === "fl-bash" && typeof m.meta.description === "string" && !/默认关|[Oo]ff by default/.test(m.meta.description) && /默认开启|[Oo]n by default/.test(m.meta.description), "locale/fl-bash/" + lang + ".json：插件页标题 fl-bash，简介写默认开启");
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
  for (const [k, v] of Object.entries(savedEnv)) if (v !== undefined) process.env[k] = v;
  // flash-presets 行本身不再碰 fl-bash
  const bundleSrc = fs.readFileSync(path.join(root, "lib", "bundle.js"), "utf8");
  check(!/import\(\s*['"]fl-bash|dsh-flash-sh['"]|createPlugin/.test(bundleSrc), "lib/bundle.js 不再加载 fl-bash（它是单独的组件）");
  const real = await import("../plugins/flash-sh/lib/index.js");
  check(typeof real.createPlugin === "function" && real.OWNERS["dsh-flash-presets"].priority > real.OWNERS["fl-bash"].priority && real.TOOL_NAME === "fl_bash" && real.name === "fl-bash", "fl-bash 导出 createPlugin、工具名 fl_bash，presets 的组件行优先于单独安装那一行");
}

if (problems.length > 0) {
  console.error("✖ run_code 优化 A 的「安装即优化」未兑现（" + problems.length + " 处）：");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log("✓ run_code 优化 A：独立成行，装上即生效，关掉/缺失都有显性日志");
