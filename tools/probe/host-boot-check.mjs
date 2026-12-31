#!/usr/bin/env node
// 断言 tools/probe/host-boot 探针在真实 DSH 宿主里采到的报告。CI 的 dsh-real job 用。
//   node tools/probe/host-boot-check.mjs <report.json> [--fl-bash default|off|env-off|skipped|registered|standalone|fallback]
//     standalone 独立安装后验证主预设
//     fallback   禁用 balance 后验证旧 ID 的回退目标
//     default    不传时：原样安装（0.3.4 起 fl-bash 行默认 enabled:true）→ Windows x64 上注册一次，其他平台优雅跳过
//     off        行被关掉（enabled:false）→ fl_bash 不注册
//     env-off    行保持 enabled:true，DSH_FL_BASH=0 → fl_bash 不注册
//     skipped    行已打开（enabled:true），但宿主不是 Windows x64 → 优雅跳过、不注册
//     registered 行已打开且在 Windows x64 上 → 注册一次，并经真实管线执行成功
// 退出码：0 全部通过 · 1 有失败 · 2 报告读不了
import fs from "node:fs";
import { compactionRetention } from "../../lib/compaction-config.js";
import { DESCRIPTION } from "../../lib/fl-bash.js";

const [file, ...rest] = process.argv.slice(2);
const flBash = rest.includes("--fl-bash") ? rest[rest.indexOf("--fl-bash") + 1] : "default";
if (!["default", "off", "env-off", "skipped", "registered", "standalone", "fallback"].includes(flBash)) { console.error("未知探针模式", flBash); process.exit(2); }
let r;
try { r = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { console.error("读不了探针报告 " + file + "：" + error.message); process.exit(2); }

let bad = 0;
const check = (cond, label, extra) => { console.log((cond ? "  ✓ " : "  ✖ ") + label + (cond || extra === undefined ? "" : "（" + extra + "）")); if (!cond) bad++; };
const rows = new Map((r.loaderRows || []).map((x) => [x.id, x]));
const errs = Object.keys(r).filter((k) => k.endsWith("Error"));
console.log("宿主 " + r.platform + "-" + r.arch + " / node " + r.node + " / 等待就绪 " + r.readyMs + " ms");
check(errs.length === 0, "探针各步无异常", errs.map((k) => k + ": " + r[k]).join("; "));
if (flBash === "standalone" || flBash === "fallback") {
  const expected = "flash-lean-ptc-v3-5";
  const id = flBash === "fallback" ? "flash-lean-ptc-v3-7" : expected;
  const m = r.presetMounts?.[id];
  check(r.resolveLegacy?.[id] === expected && m?.document === expected && m.mount === expected
    && m.header === id && m.reopened === expected && m.reopenedHeader === id
    && (r.runtimeVersion === "0.2.1-rc.5" || m.projected === expected)
    && m.compaction?.thresholdRatio === 0.25 && m.compaction?.retainTokens === 20000,
    flBash + " 解析、挂载、投影与重开一致", JSON.stringify(m));
  process.exit(bad ? 1 : 0);
}
if (flBash === "default") check(r.selection?.header === "flash-lean-ptc-v3-5"
  && r.selection.reopened === "flash-lean-ptc-v3-5-balance", "重开优先采用最后一次选择并保留原始会话头", JSON.stringify(r.selection));

// 插件页：本包 = 2 个现役预设行（v3.5 + v3.5 balance）+ flash-presets 一行 + fl-bash 一行；退役/旧行不应出现
for (const id of ["preset-flash-lean-ptc-v3-5", "preset-flash-lean-ptc-v3-5-balance", "flash-presets", "fl-bash"]) {
  check(rows.has(id) && rows.get(id).disabled === false, "插件行 " + id + " 在且未禁用");
}
for (const id of ["preset-flash-lean-ptc-v3", "preset-flash-lean-ptc-v3-7", "preset-flash-lean-ptc-v3-balance", "preset-flash-lean-ptc-v3-6"]) {
  check(!rows.has(id), "退役/已删除预设行 " + id + " 不在插件页");
}
for (const id of ["flash-presets-core", "plan-mode-ui", "flash-presets-alias", "delivery-gate"]) check(!rows.has(id), "旧运行时行 " + id + " 不在");
check(rows.get("fl-bash")?.config?.enabled === (flBash !== "off"), "fl-bash 行 config.enabled = " + (flBash !== "off"), JSON.stringify(rows.get("fl-bash")?.config));
const gate = rows.get("flash-presets")?.config?.deliveryGate;
if (flBash === "off") check(gate?.enabled === true && gate.maxRounds === 0, "零轮次交付门已配置");
else check(gate?.enabled === false, "交付门默认关闭");
const inv = new Map((r.inventory || []).map((e) => [e.moduleName, e]));
for (const m of ["dsh-flash-presets", "dsh-flash-presets/fl-bash"]) {
  const e = inv.get(m);
  check(e !== undefined && e.enabled === true && e.fiberPhase === "active" && !e.diagnostic, "插件清单 " + m + " active、无诊断", JSON.stringify(e));
}

// 预设：仅 v3.5 与 v3.5 balance 注册可见且未 broken；旧 v3 / v3.7 / balance / v3.6 不在 GUI 列表，由别名层按轨道解析
const presets = new Map((r.presets || []).map((p) => [p.id, p]));
for (const id of ["flash-lean-ptc-v3-5", "flash-lean-ptc-v3-5-balance"]) check(presets.has(id) && presets.get(id).broken === undefined, "预设 " + id + " 已注册且未 broken", JSON.stringify(presets.get(id)));
for (const id of ["flash-lean-ptc-v3", "flash-lean-ptc-v3-7", "flash-lean-ptc-v3-balance", "flash-lean-ptc-v3-6"]) check(!presets.has(id), "退役/删除预设 " + id + " 不显示在 GUI 列表", JSON.stringify(presets.get(id)));
check(r.resolveLegacy?.["flash-lean-ptc-v3-5-balance"] === "flash-lean-ptc-v3-5-balance", "v3.5 balance 按自身 ID 解析");
const legacy = JSON.parse(fs.readFileSync(new URL("../../presets/legacy-preset-map.json", import.meta.url), "utf8"));
// 自 0.4.1（含预览版）起，默认 Web 配置在 Windows 提供 cuaTools，Linux 不启动桌面服务。
const [major, minor, patch] = String(r.runtimeVersion).split(/[.+-]/, 3).map(Number);
const expectsCuaService = major > 0 || minor > 4 || (minor === 4 && patch >= 1);
if (expectsCuaService && ["win32", "linux"].includes(r.platform)) {
  check(r.cuaTools === (r.platform === "win32"), "默认 Web 宿主按平台提供桌面工具服务", r.cuaTools);
}
for (const id of [legacy.canonical, 'flash-lean-ptc-v3-5-balance', ...Object.keys(legacy.aliases)]) {
  const expected = legacy.aliases[id] ? legacy.aliases[id].target || legacy.canonical : id;
  const actual = r.presetMounts?.[id];
  check(r.resolveLegacy?.[id] === expected && actual?.mount === expected && actual?.document === expected,
    id + ' 解析、文档与挂载 → ' + expected, JSON.stringify({ resolve: r.resolveLegacy?.[id], ...actual }));
  // 最低支持版还没有 presetForSession，仍对每个 ID 实测挂载、重开和原始会话头。
  if (r.runtimeVersion === "0.2.1-rc.5") {
    check(actual?.header === id, id + ' 原始会话头未变（该版本无投影接口）', JSON.stringify(actual));
  } else {
    check(actual?.projected === expected && actual?.header === id,
      '#147 ' + id + ' 会话投影与挂载一致，原始会话头未变', JSON.stringify(actual));
  }
  check(actual?.reopened === expected && actual?.reopenedHeader === id,
    id + ' 释放后可从存储重新打开，挂载与会话头正确', JSON.stringify(actual));
  const cfg = actual?.compaction;
  const ratio = expected === "flash-lean-ptc-v3-5-balance" ? 0.35 : 0.25;
  const policy = compactionRetention(r.runtimeVersion, false);
  const budgetOk = policy.retainTail
    ? cfg?.retainTail === true && cfg.retainTokens === 20000
    : cfg?.retainTail === false && cfg.quoteTokens === 5000;
  check(cfg?.thresholdRatio === ratio && budgetOk,
    id + ' 隔离引擎的阈值为 ' + ratio + (policy.retainTail ? '，保留近期原文 20K' : '，摘录上限 5K'), JSON.stringify(cfg));
  if (r.cuaTools || (expectsCuaService && ["win32", "linux"].includes(r.platform))) {
    const top = r.cuaTools ? ["cua_run_code", "run_code", "skill"] : ["run_code"];
    check(JSON.stringify(actual?.top?.slice().sort()) === JSON.stringify(top),
      id + ' 按宿主桌面能力选择混合工具或纯 PTC', JSON.stringify(actual?.top));
  }
  if (actual?.top) {
    check(actual.top.includes('run_code') && actual.reachable.length === 3 && actual.reachable.every(name => !actual.top.includes(name)),
      '#146 ' + id + ' 可按名查询 read/glob/grep，顶层保留 PTC', JSON.stringify(actual));
  }
}

// #29 守卫在真实 tools 管线上
check(r.guard29?.denied === true, "#29：run_code 内 exit_plan_mode 未给 timeoutMs 被拒");
check(r.guard29?.allowedWith600000 === true, "#29：timeoutMs 600000 放行");

// 原生计划模式（#45 依赖的宿主契约）
const p = r.plan || r.planPartial || {};
check(p.service === true, "lean-v3.5 会话里拿得到 planMode 服务");
for (const name of ["exit_plan_mode", "ask_user_question"]) {
  check(p.planTools?.includes(name), "计划模式下可按名查询 " + name, JSON.stringify(p.planTools));
  if (p.planSdk) check(p.planSdk.includes(name), "计划模式下 run_code 可调用 " + name, JSON.stringify(p.planSdk));
}
check(p.setOn === "committed" && p.setOnAgain === "noop" && p.setOff === "committed", "planMode.set 返回 committed / noop / committed", [p.setOn, p.setOnAgain, p.setOff].join("/"));
check(p.cmdPlan === "success" && p.activeAfterPlan === true, "commands.execute(agent, \"/plan\") → success 且进入计划模式", p.cmdPlan + "/" + p.activeAfterPlan);
check(p.cmdPlanOff === "success" && p.activeAfterOff === false, "\"/plan off\" → success 且退出", p.cmdPlanOff + "/" + p.activeAfterOff);
const ev = p.events || [];
check(ev.includes("plan/mode:true") && ev.includes("plan/mode:false"), "session/event 上收到 plan/mode true / false", ev.join(","));

// HTTP 路由宿主身份鉴权实测（Issue #945）
const ha = r.httpAuth || {};
check(ha.skipped === undefined, "真实宿主已暴露 webServer，完成 HTTP 鉴权探测", ha.skipped);
check(ha.unauthGetState === 401 && ha.unauthPostState === 401, "无 Cookie 访问 /api/plan-mode/state GET/POST 均返回 401", JSON.stringify({ g: ha.unauthGetState, p: ha.unauthPostState }));
check(ha.unauthPostProgress === 401 && ha.unauthGetCore === 401, "无 Cookie 访问 /progress 与 /core 均返回 401", JSON.stringify({ prog: ha.unauthPostProgress, core: ha.unauthGetCore }));
check(ha.unauthGetSettings === 401 && ha.unauthPostSettings === 401, "无 Cookie 访问 /api/flash-presets/settings GET/POST 均返回 401", JSON.stringify({ g: ha.unauthGetSettings, p: ha.unauthPostSettings }));
check(ha.badHostPostState === 403, "伪造 Host 访问 POST /state 返回 403", ha.badHostPostState);
check(ha.hasAuthenticatedUrl === true && ha.authCookieAvailable === true, "通过 Web 入口取得宿主签名 Cookie");
if (ha.authCookieAvailable === true) {
  const rt = ha.runtime;
  const windows = r.platform === "win32" && r.arch === "x64";
  check(rt?.shellPreferenceConfigured === windows && rt.preferFlBash === r.flBashRegistered
    && rt.shellIsolation?.registered === r.flBashRegistered
    && (r.flBashRegistered ? rt.shellIsolation.isolatedAgents > 0 : rt.shellIsolation.isolatedAgents === 0),
    "设置页区分 Shell 偏好、实际注册和隔离对话", JSON.stringify(rt));
  check(rt?.deliveryGateEnabled === false && rt.promptCacheEnabled === (flBash !== "off"),
    "设置页按可执行轮次和实际开关报告交付门与前缀缓存", JSON.stringify(rt));
  check(ha.authGetState === 200 && ha.authGetStateOk === true, "携带真实 DSH 签名 Cookie 读取 /state → 200", JSON.stringify({ st: ha.authGetState, ok: ha.authGetStateOk }));
  check(ha.authPostState === 200 && ha.authPostStateTier === "light", "携带真实 DSH 签名 Cookie 写入 /state → 200 且生效", JSON.stringify({ st: ha.authPostState, tier: ha.authPostStateTier }));
  check(ha.authCrossOriginPost === 403 && ha.authNoClientHdrPost === 403, "带 Cookie 但跨源 Origin 或缺客户端头仍拒 403", JSON.stringify({ origin: ha.authCrossOriginPost, noHdr: ha.authNoClientHdrPost }));
  check(ha.authPostProgress === 200 && ha.authGetCore === 200 && ha.authGetCoreOk === true, "带 Cookie 访问 /progress 与 /core → 200", JSON.stringify({ prog: ha.authPostProgress, core: ha.authGetCore, ok: ha.authGetCoreOk }));
  check(ha.authGetSettings === 200 && ha.authGetSettingsContext === true && ha.authGetSettingsPresets === 2, "带 Cookie 读取 /api/flash-presets/settings → 200（含 2 个预设与 context 能力）", JSON.stringify({ st: ha.authGetSettings, ctx: ha.authGetSettingsContext, n: ha.authGetSettingsPresets }));
  check(ha.authPostSettings === 200 && ha.authPostSettingsV35 === 0.55 && ha.authPostSettingsBal === 0.35 && ha.authPostSettingsReset === 200 && ha.authPostSettingsResetV35 === 0.25, "带 Cookie 按预设读写并重置 /api/flash-presets/settings → 独立生效互不串改", JSON.stringify({ st: ha.authPostSettings, v35: ha.authPostSettingsV35, bal: ha.authPostSettingsBal, rst: ha.authPostSettingsResetV35 }));
  check(ha.authSettingsCrossOrigin === 403 && ha.authSettingsNoClient === 403, "/api/flash-presets/settings 拒绝跨源 Origin 与缺客户端头（403）", JSON.stringify({ origin: ha.authSettingsCrossOrigin, noHdr: ha.authSettingsNoClient }));
}

// fl-bash：关掉 / 非 Windows 上打开 → 不注册；Windows x64 上打开后 → 注册且经真实管线执行成功；
// 默认（原样安装，默认开）：Windows x64 上注册一次（默认审批模式下不在这里执行命令），其他平台不注册
if (r.flBashRegistered) {
  check(r.flBashDescription === DESCRIPTION, "宿主注册的 fl_bash 工具说明与组合包一致");
}
if (flBash === "default") {
  const winx64 = r.platform === "win32" && r.arch === "x64";
  check(r.flBashRegistered === winx64, winx64 ? "默认开：fl_bash 已注册" : "默认开：fl_bash 未注册（非 Windows x64，优雅跳过）");
  if (winx64) check((r.tools || []).filter((t) => t === "fl_bash").length === 1, "fl_bash 只注册一次");
} else if (flBash === "registered") {
  check(r.flBashRegistered === true, "fl_bash 已注册");
  check((r.tools || []).filter((t) => t === "fl_bash").length === 1, "fl_bash 只注册一次");
  check(r.flBashExec?.ok === true, "fl_bash 经 ctx.tools.execute 输出 probe-42、exitCode 0", r.flBashExec?.raw);
  check(r.flBashExec?.shellEnv === true, "fl_bash 收到 web profile 的 DSH_SHELL 和 DSH_PROFILE", r.flBashExec?.raw);
} else {
  check(r.flBashRegistered === false, flBash === "skipped" ? "fl_bash 未注册（非 Windows x64，优雅跳过）" : "fl_bash 未注册（已关掉）");
}

console.log(bad === 0 ? "宿主探针：全部通过" : "宿主探针：" + bad + " 项失败");
process.exit(bad === 0 ? 0 : 1);
