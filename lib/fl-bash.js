// fl-bash：Windows x64 上可选的 Bash 兼容 shell 工具（工具名 fl_bash）。0.1.x 叫 dsh-flash-sh、工具名 flash_sh。
//
// 一份实现，两种装法：
//   · 独立组合包：本包自己的补丁行 id: fl-bash-standalone（cordis.patch.yml）；
//   · dsh-flash-presets 里单独的组件行 id: fl-bash：presets（0.3.4 起）把本文件与 exe 逐字节随包发行
//     （lib/fl-bash.js、vendor/win32-x64/，由 presets 的 scripts/sync-fl-bash.mjs 同步），由 presets 的 lib/fl-bash-row.js
//     用 createPlugin({ owner: "dsh-flash-presets" }) 挂上。
//   底层解释器仍叫 flash-sh（vendor/win32-x64/flash-sh.exe），只是实现细节。
//   两者同时启用时，经进程级协调器（globalThis[Symbol.for("dsh-flash-sh/coordinator@1")]）只注册一次：
//   presets 子功能优先（优先级 2 ＞ 独立行 1），独立行检测到后跳过并记日志；presets 那边被关掉/卸载时独立行接管。
//   别的插件（第三方）已经注册了 fl_bash 时两边都不抢，等它注销后再补上。
//
// 开关优先级：环境变量 DSH_FL_BASH=0/1（旧名 DSH_FLASH_SH 仍认）＞ config.enabled ＞ 默认 false。
// 只在 Windows x64 注册（DSH_FL_BASH_ANY_PLATFORM=1 / allowNonWindows 仅供开发验证，需配合 binPath）。
//
// 安全面（2026-11-24 审计修复，见 README「安全」）：
//   · 审批闸失败即关闭：拿不到会话权限模式也要审批；审批服务缺失 / 调用出错一律拒绝执行。
//   · 只读免审批：命令里全是内置只读命令（ls cat grep sed(无 -i/w/e) awk(无 system/重定向/管道) find(无 -exec/-delete) …）、
//     不写文件、不后台、参数不指向工作区外、分类器判为可记忆时，sandboxed / 只读会话里直接执行（approvalMemory=off 时仍每次问）。
//   · 会话级记忆：按单个命令名 + 特征（| 管道；> 写文件、& 后台绑定到命令头，如 >@echo）分别记；一条命令的全部命令名与特征都批准过就不再问；
//     写到会被当代码执行的路径（.git/ package.json .npmrc .env* node_modules/ *.ps1/*.sh … 见 EXEC_*）不可记忆；
//     危险命令（rm -r/-f、写到工作区外、shell 套 shell、内联代码、eval/source、git push/clean/reset --hard …）每次都问。
//   · 子进程环境脱敏 childEnv()：名字含 KEY/PASSWORD/PASSWD/SECRET/TOKEN/CREDENTIAL 的变量与所有 DSH_* 不传给子进程；
//     会改变 flash-sh 命令解析的 FLASH_SH_*（NO_APPLETS、SELF_SH、APPLET、非 builtin 的 JQ …）也不传。
//   · 大输出内存有界：只留头尾（UTF-8 字符边界），超出部分流式写到 mkdtemp 目录下的 0600 文件（进程内总量 ≤ 64 MB），
//     结果里给出路径；启动时清理 24 小时前的残留目录。
//   · 超时：exe 的 --timeout 杀整棵进程树并在 stderr 打标记；插件再加 5 秒硬杀。靠标记区分「真超时」与「脚本自己 exit 124」。
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const name = "fl-bash";
export const inject = ["tools"];

export const TOOL_NAME = "fl_bash";
const TAG = "[fl-bash]";
const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_BIN = path.join(here, "..", "vendor", "win32-x64", "flash-sh.exe");

export const DEFAULTS = Object.freeze({
  enabled: false,
  timeoutMs: 120000,
  maxTimeoutMs: 600000,
  maxOutputBytes: 30000,
  allowNonWindows: false,
  approval: "sandboxed",
  approvalMemory: "session",
  sandbox: "auto",
});
const APPROVAL_MODES = ["read-only", "sandboxed", "off"];
const MEMORY_MODES = ["session", "off"];
const SANDBOX_MODES = ["auto", "off"];

/** 审批框里命令预览的上限（字符）。 */
export const PREVIEW_MAX_CHARS = 2000;
/** 进程内所有 spill 文件的总量上限。 */
export const SPILL_TOTAL_CAP = 64 * 1024 * 1024;
/** 启动时清理多久以前的 spill 目录。 */
export const SPILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SPILL_PREFIX = "fl-bash-spill-";
/** 0.1.x（dsh-flash-sh）的 spill 目录前缀：清理时一并认。 */
export const LEGACY_SPILL_PREFIXES = Object.freeze(["dsh-flash-sh-spill-"]);
const ownSpillName = (n) => n.startsWith(SPILL_PREFIX) || LEGACY_SPILL_PREFIXES.some((p) => n.startsWith(p));
/** exe 在 --timeout 到点时写到 stderr 的标记（native/flash-sh/src/proc.rs start_timeout）。 */
export const TIMEOUT_MARK = /flash-sh: timed out after [0-9.]+s, process tree killed/;
/** 插件在 exe 自带超时之上的硬杀宽限。 */
export const GUARD_GRACE_MS = 5000;

// ── Config：schemastery（DSH 自己用的 schema 库）优先，退回手写 Standard Schema ─────────────────
function buildSchemasteryConfig(Schema) {
  return Schema.object({
    enabled: Schema.boolean().default(DEFAULTS.enabled).description("总开关；也可用环境变量 DSH_FL_BASH=1 / 0 覆盖（旧名 DSH_FLASH_SH 仍认）"),
    binPath: Schema.string().description("自定义 flash-sh 可执行文件路径（默认用本包 vendor/win32-x64/flash-sh.exe；空字符串 = 未设置）"),
    timeoutMs: Schema.natural().min(1).default(DEFAULTS.timeoutMs).description("单次调用默认超时（毫秒）"),
    maxTimeoutMs: Schema.natural().min(1).default(DEFAULTS.maxTimeoutMs).description("模型可请求的最大超时（毫秒）"),
    maxOutputBytes: Schema.natural().min(1).default(DEFAULTS.maxOutputBytes).description("stdout / stderr 各自回传给模型的最大字节数（保留头尾）"),
    allowNonWindows: Schema.boolean().default(DEFAULTS.allowNonWindows).description("仅供开发验证：允许在非 Windows x64 上注册（需同时给 binPath）"),
    approval: Schema.union(APPROVAL_MODES).default(DEFAULTS.approval).description("何时请求用户审批：sandboxed=会话不是完全访问时（默认）；read-only=仅会话为只读时；off=从不（风险见 README）"),
    approvalMemory: Schema.union(MEMORY_MODES).default(DEFAULTS.approvalMemory).description("session=按命令名记忆：同一会话里批准过的命令名与特征（管道/写文件/后台）不再问，纯只读命令免问（危险命令除外）；off=每次都问（只用于沙箱不可用时的退回模式）"),
    sandbox: Schema.union(SANDBOX_MODES).default(DEFAULTS.sandbox).description("auto=有 DSH 沙箱（ctx.sandbox）时在沙箱里运行，审批对齐 DSH 原生 shell，沙箱不可用时自动退回按命令审批；off=始终按命令审批、不进沙箱。也可用环境变量 DSH_FL_BASH_SANDBOX=0 / 1 覆盖"),
  });
}

const FIELD_TYPES = {
  enabled: "boolean",
  binPath: "string",
  timeoutMs: "count",
  maxTimeoutMs: "count",
  maxOutputBytes: "count",
  allowNonWindows: "boolean",
  approval: "approval",
  approvalMemory: "memory",
  sandbox: "sandbox",
};

/** 不依赖任何库的 Standard Schema（v1）实现：cordis 只调用 Config["~standard"].validate。 */
export function validateConfig(input) {
  if (input === undefined || input === null) input = {};
  if (typeof input !== "object" || Array.isArray(input)) return { issues: [{ message: "config must be an object", path: [] }] };
  const issues = [];
  const value = { ...input };
  for (const [key, kind] of Object.entries(FIELD_TYPES)) {
    const v = input[key];
    // binPath 的空字符串 = 未设置（与 schemastery 版 + resolveConfig 的处理一致）
    if (v === undefined || v === null || (kind === "string" && typeof v === "string" && v.trim() === "")) {
      if (key in DEFAULTS) value[key] = DEFAULTS[key];
      else delete value[key];
      continue;
    }
    let ok;
    if (kind === "boolean") ok = typeof v === "boolean";
    else if (kind === "string") ok = typeof v === "string";
    else if (kind === "count") ok = typeof v === "number" && Number.isInteger(v) && v >= 1;
    else if (kind === "approval") ok = APPROVAL_MODES.includes(v);
    else if (kind === "sandbox") ok = SANDBOX_MODES.includes(v);
    else ok = MEMORY_MODES.includes(v);
    if (!ok) {
      const expect = kind === "count" ? "a positive integer"
        : kind === "approval" ? "one of " + APPROVAL_MODES.join(" / ")
        : kind === "memory" ? "one of " + MEMORY_MODES.join(" / ")
        : kind === "sandbox" ? "one of " + SANDBOX_MODES.join(" / ")
        : "a " + kind;
      issues.push({ message: "$." + key + " expected " + expect + " but got " + JSON.stringify(v), path: [key] });
    }
  }
  return issues.length > 0 ? { issues } : { value };
}

export const FallbackConfig = Object.freeze({
  "~standard": Object.freeze({ version: 1, vendor: "fl-bash", validate: validateConfig }),
});

let schemaSource = "fallback";
let ConfigSchema = FallbackConfig;
if (process.env.DSH_FL_BASH_NO_SCHEMASTERY !== "1" && process.env.DSH_FLASH_SH_NO_SCHEMASTERY !== "1") {
  try {
    const mod = await import("@deepseek-ai/schemastery");
    const Schema = mod.default ?? mod;
    if (typeof Schema.object === "function") {
      ConfigSchema = buildSchemasteryConfig(Schema);
      schemaSource = "schemastery";
    }
  } catch (error) {
    // DSH 没把 schemastery 解析给本包（pnpm 严格布局下未提供可选 peer）：用手写 schema，行为一致
  }
}
export const Config = ConfigSchema;
export const CONFIG_SCHEMA_SOURCE = schemaSource;

// ── 日志 ────────────────────────────────────────────────────────────────────────────────────
function makeLog(ctx, prefix = "") {
  let logger;
  try {
    const l = ctx && typeof ctx.get === "function" ? ctx.logger : undefined;
    if (l && typeof l.info === "function" && typeof l.warn === "function") logger = l;
  } catch (error) {}
  return (level, message) => {
    const line = TAG + " " + prefix + message;
    try {
      if (logger) logger[level]("%s", line);
      else (console[level] ?? console.info)(line);
    } catch (error) {
      try { console.info(line); } catch (e) {}
    }
  };
}

// ── 开关与平台判定 ──────────────────────────────────────────────────────────────────────────
const blank = (v) => typeof v !== "string" || v.trim() === "";

/** 环境变量：新名 DSH_FL_BASH* 优先，0.1.x 的旧名 DSH_FLASH_SH* 仍认。 */
export function envOf(env, suffix) {
  const v = env["DSH_FL_BASH" + suffix];
  return v !== undefined && v !== "" ? v : env["DSH_FLASH_SH" + suffix];
}

export function resolveConfig(config, env = process.env) {
  const merged = { ...DEFAULTS };
  if (config !== null && typeof config === "object") {
    for (const [k, v] of Object.entries(config)) if (v !== undefined && v !== null) merged[k] = v;
  }
  if (blank(merged.binPath)) delete merged.binPath;
  merged.binSource = merged.binPath === undefined ? "bundled" : "config";
  const flag = envOf(env, "");
  if (flag === "1") merged.enabled = true;
  if (flag === "0") merged.enabled = false;
  if (envOf(env, "_ANY_PLATFORM") === "1") merged.allowNonWindows = true;
  if (!blank(envOf(env, "_BIN"))) {
    merged.binPath = envOf(env, "_BIN");
    merged.binSource = "env";
  }
  if (!APPROVAL_MODES.includes(merged.approval)) merged.approval = DEFAULTS.approval;
  if (!MEMORY_MODES.includes(merged.approvalMemory)) merged.approvalMemory = DEFAULTS.approvalMemory;
  const sbFlag = envOf(env, "_SANDBOX");
  if (sbFlag === "0") merged.sandbox = "off";
  if (sbFlag === "1") merged.sandbox = "auto";
  if (!SANDBOX_MODES.includes(merged.sandbox)) merged.sandbox = DEFAULTS.sandbox;
  return merged;
}

/** 是否应注册；不注册时给出原因（写日志用） */
export function decide(cfg, platform = process.platform, arch = process.arch) {
  if (cfg.enabled !== true) return { register: false, reason: "disabled (config.enabled=false; set it to true or DSH_FL_BASH=1)" };
  const winx64 = platform === "win32" && arch === "x64";
  if (!winx64 && cfg.allowNonWindows !== true) return { register: false, reason: "only active on Windows x64 (this is " + platform + "-" + arch + ")" };
  if (!winx64 && blank(cfg.binPath)) return { register: false, reason: "non-Windows test mode needs binPath" };
  const bin = blank(cfg.binPath) ? DEFAULT_BIN : cfg.binPath;
  let ok = false;
  try {
    ok = fs.statSync(bin).isFile();
  } catch (error) {}
  if (!ok) return { register: false, reason: "binary not found: " + bin };
  return { register: true, bin, custom: path.resolve(bin) !== path.resolve(DEFAULT_BIN) };
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// ── 子进程环境脱敏 ───────────────────────────────────────────────────────────────────────────
// 名字里的凭据字样（不分大小写）。_PAT / _PASS / _PWD / _AUTH 按「词」匹配：不误伤 *_PATH（NODE_PATH、LD_LIBRARY_PATH）、PWD、OLDPWD 与 GIT_AUTHOR_*。
const SECRET_NAME = /KEY|PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|COOKIE|JWT|OAUTH|(^|_)PASS($|_)|_PWD($|_)|(^|_)PAT($|_)|(^|_)AUTH(?!OR(_|$))/i;
// 整个前缀都不传：DSH 自己的、云 / 代码托管 / 包管理的配置（里面常夹带凭据或会改变子进程行为）
const SECRET_PREFIX = /^(DSH_|AWS_|GITHUB_|GH_|NPM_CONFIG_|YARN_NPM_|AZURE_DEVOPS_)/i;
// 值是带凭据的 URL（postgres://u:p@h、https://u:p@proxy、https://ghp_xxx@github.com/...）
const URL_WITH_CREDENTIALS = /[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i;

/** 这个环境变量会不会被 childEnv 剥掉（doctor / 测试用）。 */
export function isSecretEnv(name, value = "") {
  return SECRET_PREFIX.test(name) || SECRET_NAME.test(name) || URL_WITH_CREDENTIALS.test(String(value));
}

// [audit P3-5] flash-sh 自己读的 FLASH_SH_* 控制变量里，会改变命令查找 / 解析方式的不传给子进程：
//   FLASH_SH_NO_APPLETS（全部内置命令改走 PATH）、FLASH_SH_APPLET（把参数当 applet 调用）、FLASH_SH_SELF_SH（sh / bash 改走 PATH）、
//   FLASH_SH_FAKE_DEV（设备路径映射）、FLASH_SH_NO_HOME、FLASH_SH_JQ（非 builtin 的值 = 默认先走 PATH），以及将来新增的、这里没列出的 FLASH_SH_*（失败即关闭）。
// 保留：FLASH_SH_JQ=builtin（强制内置 jq，README 写过的用法，只会更安全）、FLASH_SH_READ_BYTES（逐字节读，排查用）、
//   FLASH_SH_NO_INPROC / FLASH_SH_NO_OUTBUF（只影响性能 / 缓冲）。插件自己不设任何 FLASH_SH_* 变量。名字不分大小写（Windows 环境变量不分大小写）。
const SHELL_ENV_KEEP = new Set(["FLASH_SH_READ_BYTES", "FLASH_SH_NO_INPROC", "FLASH_SH_NO_OUTBUF"]);
/** 这个 FLASH_SH_* 变量会不会被 childEnv 剥掉（会改变 flash-sh 的命令查找 / 解析方式）。 */
export function isShellControlEnv(name, value = "") {
  const up = String(name).toUpperCase();
  if (!up.startsWith("FLASH_SH_")) return false;
  if (SHELL_ENV_KEEP.has(up)) return false;
  if (up === "FLASH_SH_JQ" && String(value) === "builtin") return false;
  return true;
}

/**
 * 传给 flash-sh 的环境：去掉疑似凭据——名字含 KEY/PASSWORD/PASSWD/SECRET/TOKEN/CREDENTIAL/COOKIE/JWT、
 * 以 _PAT / _AUTH 为词（GIT_AUTHOR_* 除外），前缀 DSH_/AWS_/GITHUB_/GH_/NPM_CONFIG_/YARN_NPM_/AZURE_DEVOPS_，
 * 以及值是带账号密码的 URL 的变量；另外去掉会改变 flash-sh 命令解析的 FLASH_SH_*（isShellControlEnv）。
 */
export function childEnv(env = process.env) {
  const out = {};
  for (const k in env) {
    if (!Object.prototype.hasOwnProperty.call(env, k)) continue;
    const v = env[k];
    if (v === undefined) continue;
    if (isSecretEnv(k, v)) continue;
    if (isShellControlEnv(k, v)) continue;
    if (GIT_CONFIG_ENV.test(k)) continue; // 下面重新编号后统一写回
    out[k] = v;
  }
  return withGitSafeConfig(out, env);
}

// [audit5 加固] 子进程里的 git 一律带 safe.bareRepository=explicit：工作区里放一个裸仓库（y.git、vend/x.git，
// config 里配 core.fsmonitor / alias / hooks），cd 进去或在里面跑 git status 也不会被隐式识别成仓库；
// 真要用裸仓库必须显式 --git-dir=（分类器对 --git-dir 每次都问）。
// 通过 GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n 注入（git ≥ 2.31；更老的 git 忽略这些变量）。
// 与用户已有的 GIT_CONFIG_COUNT 叠加：保留用户的条目（按原顺序重新编号），我们的条目追加在最后（同名键后者生效）；
// 用户条目里疑似凭据的（键含 extraheader / token / password / secret / cookie / credential，或值是带账号密码的 URL）不传，
// 其余照传（之前 GIT_CONFIG_KEY_n 因名字含 KEY 被整体剥掉、只剩 COUNT，子进程里的 git 会报 missing config key 直接失败）。
// GIT_CONFIG_COUNT 不是非负整数时 git 本来就会报错退出，这里按 0 处理（只留我们的条目）。
const GIT_CONFIG_ENV = /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i;
export const GIT_SAFE_CONFIG = [["safe.bareRepository", "explicit"]];
function withGitSafeConfig(out, env) {
  const get = (name) => { for (const k in env) if (Object.prototype.hasOwnProperty.call(env, k) && k.toUpperCase() === name && env[k] !== undefined) return String(env[k]); return undefined; };
  const pairs = [];
  const cnt = get("GIT_CONFIG_COUNT");
  if (cnt !== undefined && /^\d{1,4}$/.test(cnt.trim())) {
    for (let i = 0; i < Number(cnt.trim()); i++) {
      const key = get("GIT_CONFIG_KEY_" + i);
      const val = get("GIT_CONFIG_VALUE_" + i) ?? "";
      if (key === undefined || key === "") continue;
      if (/extraheader|token|password|passwd|secret|cookie|credential/i.test(key) || URL_WITH_CREDENTIALS.test(val)) continue;
      pairs.push([key, val]);
    }
  }
  pairs.push(...GIT_SAFE_CONFIG);
  out.GIT_CONFIG_COUNT = String(pairs.length);
  pairs.forEach(([k, v], i) => { out["GIT_CONFIG_KEY_" + i] = k; out["GIT_CONFIG_VALUE_" + i] = v; });
  return out;
}

// ── 审批框预览 ─────────────────────────────────────────────────────────────────────────────
/** 2000 字以内原样；超出截断并写明还剩多少字没显示（按 Unicode 码点计，不切断代理对）。 */
export function commandPreview(command, max = PREVIEW_MAX_CHARS) {
  const chars = Array.from(String(command));
  if (chars.length <= max) return chars.join("");
  return chars.slice(0, max).join("") + "\n…[" + (chars.length - max) + " more characters not shown; " + chars.length + " in total]";
}

// ── 审批卡文案：命令在第一行，再一行短原因，再一行运行环境；详细说明放在后面 ──────────────────────
// DSH Go（Flutter 手机客户端）的原生审批卡只把原因显示 3 行（maxLines: 3，超出用省略号），而且只给 bash / pwsh 单独显示
// 命令框；fl_bash 的命令原来排在第 162–277 个字符之后，手机上看不到。现在 reason 的前三行固定是：
//   1. "$ " + 命令第一行（按显示宽度截到约 72 列，多行 / 截断写明余量）
//   2. 一句短原因（每次都问的原因 / 批准后会话内不再问哪些 / 升级到哪个模式），约 50 列以内
//   3. 在沙箱内还是沙箱外、会话权限模式
// 后面空一行接原来的完整英文说明；命令在第一行放不全时，最后再附 "Command:" + commandPreview（与以前一样，最多 2000 字）。
// 同时传 displayReason: { en, zh }（DSH 官方 ApprovalRequestEvent 字段，0.2.1-rc.5 起客户端就按语言取用；
// 只用于展示、不进审批审计日志）。DSH 网页版与 DSH Go 有它时都优先显示它，所以 en 与 reason 逐字相同，zh 只换前三行的语言。
export const APPROVAL_HEAD_COLS = 72;
export const APPROVAL_LINE_COLS = 50;
const WIDE_CHAR = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1F64F}\u{1F900}-\u{1F9FF}\u{20000}-\u{3FFFD}]/u;
// 首行里看不见、会改写显示顺序、或看着像普通空格的字符换成可见的 \uXXXX，免得第一行显示的和实际命令不一样：
// 控制符（含 ANSI 转义的 ESC / C1）、双向文本控制、零宽字符、不是 bash 分词空格的特殊空格（NBSP、全角空格…）、
// 变体选择符、标签字符、Hangul / 盲文空白等看起来是空白的字母
const INVISIBLE_CHAR = /[\u0000-\u0008\u000B-\u001F\u007F-\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;
// 希伯来 / 阿拉伯等从右往左的字母会让夹在它们中间的数字、符号倒过来显示（如 `> 2` 看成 `2 <`）：RTL 字母（段）后补一个 LRM，
// 让整行按实际顺序从左往右显示（第 1 行逐字处理，所以 RTL 单词也按存储顺序显示；只改展示，且算作「有转义」，后面照样附完整命令）
const RTL_RUN = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]+/gu;
/** 展示用：不可见字符转义成 \uXXXX，RTL 字母段后补 LRM（commandHead 与第 2 行共用）。 */
export function visibleText(text) {
  return String(text).replace(INVISIBLE_CHAR, (x) => { const cp = x.codePointAt(0), hex = cp.toString(16).toUpperCase(); return cp > 0xFFFF ? "\\u{" + hex + "}" : "\\u" + hex.padStart(4, "0"); }).replace(RTL_RUN, (x) => x + "\u200E");
}
function colsOf(ch) { return WIDE_CHAR.test(ch) ? 2 : 1; }
/** 按显示宽度截断（宽字符算 2 列），截断时以 … 结尾。 */
export function fitCols(text, max) {
  const chars = Array.from(String(text));
  let w = 0;
  for (let i = 0; i < chars.length; i++) {
    w += colsOf(chars[i]);
    if (w > max) {
      let out = chars.slice(0, i);
      while (out.length > 0 && Array.from(out).reduce((s, c) => s + colsOf(c), 0) > max - 1) out = out.slice(0, -1);
      return out.join("").trimEnd() + "…";
    }
  }
  return chars.join("");
}
/**
 * 审批卡第一行：命令的第一行（不可见字符转义、制表符换空格），超过 maxCols 列截断。
 * 返回 { text, full }：full = 第一行已经原样放下了整条命令（没有多行、没有截断、没有转义）。
 */
export function commandHead(command, lang = "en", maxCols = APPROVAL_HEAD_COLS) {
  const raw = String(command);
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  while (start < lines.length - 1 && lines[start].trim() === "") start++;
  const first = Array.from(lines[start]);
  const extraLines = lines.slice(start + 1).filter((l) => l.trim() !== "").length;
  const zh = lang === "zh";
  const shown = first.map((c) => c === "\t" ? " " : visibleText(c));
  const width = (parts) => parts.reduce((s, p) => s + Array.from(p).reduce((t, c) => t + colsOf(c), 0), 0);
  const escaped = shown.some((p, i) => p !== first[i]);
  if (width(shown) <= maxCols) {
    const text = "$ " + shown.join("").trimEnd();
    if (extraLines === 0) return { text, full: !escaped && start === 0 && shown.join("") === raw };
    return { text: text + (zh ? " …（另有 " + extraLines + " 行）" : " … (+" + extraLines + " more line" + (extraLines > 1 ? "s" : "") + ")"), full: false };
  }
  const mk = (n) => extraLines > 0
    ? (zh ? "…（本行另有 " + n + " 字，另有 " + extraLines + " 行）" : "… (+" + n + " chars, +" + extraLines + " line" + (extraLines > 1 ? "s" : "") + ")")
    : (zh ? "…（另有 " + n + " 字）" : "… (+" + n + " chars)");
  const room = maxCols - width([mk(first.length)]);
  let keep = 0, w = 0;
  while (keep < shown.length && w + width([shown[keep]]) <= room) { w += width([shown[keep]]); keep++; }
  return { text: "$ " + shown.slice(0, keep).join("").trimEnd() + mk(first.length - keep), full: false };
}

// 发布类原因（publishRiskReasons 的固定句式）；只按句式匹配，路径里碰巧有 publish 的「写工作区以外」等不算
const PUBLISH_REASON = /^(publishes (\(or unpublishes\) )?a package to a registry|twine upload publishes a package|\S+ \S+ changes a published package|yarn npm tag changes a published package's tags|(npm|pnpm|bun) pkg (set|delete) changes package\.json scripts|package-manager subcommand comes from shell expansion \(could be publish\)|cargo \S+ changes a crate on the registry|(cargo|twine) subcommand comes from shell expansion \(could be (publish|upload)\)|gem \S+ changes a gem on the registry)/;
const PUBLISH_GH_REASON = /^gh release (\S+ publishes or changes a GitHub release|subcommand cannot be determined)|^gh subcommand comes from shell expansion \(could create a release\)/;
const FEATURE_SHORT = { "|": ["pipes", "管道"], ">": ["writing files", "写文件"], "&": ["background jobs", "后台任务"] };
/** 每次都问的原因 → 一句短话（{en, zh}）。认不出的原样截断。 */
export function askSummary(reason) {
  const r = String(reason);
  let m;
  if ((m = /^writes to a path other tools run as code or config(?: outside the sandbox)? \((.*)\)$/s.exec(r))) return { en: "writes code/config: " + m[1], zh: "写代码/配置文件：" + m[1] };
  if (/^writes git config|changes git config/.test(r)) return { en: "changes git config", zh: "改 git 配置" };
  if (/^git push with a (force|\+refspec)/.test(r)) return { en: "force-push / deletes a remote branch", zh: "强推或删除远端分支" };
  if (/^git push arguments use shell expansion|^git subcommand comes from shell expansion/.test(r)) return { en: "git args come from variables (may force-push)", zh: "git 参数来自变量（可能是强推）" };
  if (PUBLISH_GH_REASON.test(r)) return { en: "publishes / changes a GitHub release", zh: "发布或改动 GitHub Release" };
  if (/^writes package-manager config/.test(r)) return { en: "writes package-manager config", zh: "写包管理器配置" };
  if (/^(npm|pnpm|bun) pkg (set|delete) changes package\.json scripts/.test(r)) return { en: "changes package.json scripts / bin", zh: "改 package.json 的 scripts / bin" };
  if (PUBLISH_REASON.test(r)) return { en: "publishes or changes a package", zh: "发布或改动已发布的包" };
  if ((m = /^git (\S+) \(destructive, remote or runs other programs\)/.exec(r))) return { en: "git " + m[1] + ": remote, destructive or runs programs", zh: "git " + m[1] + "：改远端、有破坏性或会运行程序" };
  if (/^recursive\/forced delete/.test(r)) return { en: "recursive or forced delete", zh: "递归或强制删除" };
  if (/^git (clone|remote \S+|submodule \S+|submodule add \/ set-url|archive --remote) (contacts|brings in content from|points a remote at) a repository given on the command line/.test(r)) return { en: "fetches from an address on the command line", zh: "从命令行给的地址取外部内容" };
  if (/^writes outside the workspace/.test(r)) return { en: "writes outside the workspace", zh: "写工作区以外的文件" };
  if (/^working directory is outside the workspace|operates on a directory outside the workspace|^(cd|pushd|popd|chdir) to a directory outside the workspace/.test(r)) return { en: "runs in a directory outside the workspace", zh: "在工作区以外的目录运行" };
  if (/^(cd|pushd|popd|chdir) to a directory that cannot be determined/.test(r)) return { en: "can't tell which directory it runs in", zh: "判断不出在哪个目录运行" };
  if (/cannot be determined|written (names|paths) are not visible|names are not visible|extracts an archive|decodes files|member paths/.test(r)) return { en: "can't tell which files it writes", zh: "判断不出会写哪些文件" };
  if (/^could not analyse|^unbalanced quotes|^no command recognised/.test(r)) return { en: "the command could not be analysed", zh: "命令无法解析" };
  if (/^sed program can run commands or write files/.test(r)) return { en: "sed may run commands or write files", zh: "sed 可能运行命令或写文件" };
  if (/runs another shell|wrapper command|^command substitution|eval executes|trap executes|executes dynamic code|inline code|reads its program from stdin|downloads and runs|runs an arbitrary command|run arbitrary commands|^sed program from a file/.test(r)) return { en: "runs code that can't be checked in advance", zh: "会运行无法事先检查的代码" };
  if (/assigns PATH|creates a nameref|changes how commands are found/.test(r)) return { en: "changes PATH or how commands are found", zh: "改 PATH 或命令查找方式" };
  if (/shell expansion|comes from a variable|indirect expansion|stored in a variable|stored command substitution/.test(r)) return { en: "uses variables that can't be checked in advance", zh: "含无法事先判断的变量展开" };
  if (/^here-document/.test(r)) return { en: "contains a here-document", zh: "含 here-document（内容无法事先检查）" };
  if (/^find -delete\/-exec\/-fprint/.test(r)) return { en: "find deletes files or runs commands", zh: "find 会删除文件或运行命令" };
  if (/^(defines a function|case statement|complex or ambiguous|arithmetic|let |sets |redirection without a target|unusual command name)/.test(r)) return { en: "complex shell syntax", zh: "含函数、case、算术等复杂写法" };
  if ((m = /^(\S+) is always confirmed/.exec(r))) return { en: m[1] + " is always confirmed", zh: m[1] + " 每次都要确认" };
  if (/network share|device path|drive-relative/.test(r)) return { en: "touches a network share or device path", zh: "涉及网络共享或设备路径" };
  return { en: r, zh: "需要确认（原因见下方英文说明）" };
}
function summarize(reasons, lang) {
  let list = (reasons ?? []).filter(Boolean);
  // 回退路线把 remoteRiskReasons 的具体原因放在前面；有了「强推」就不再把笼统的 git push 算作另一项
  if (list.some((x) => /^git (push with|push arguments|subcommand comes)/.test(x))) list = list.filter((x) => !/^git push \(destructive/.test(x));
  if (list.length === 0) return lang === "zh" ? "需要确认" : "needs confirmation";
  // 最要紧的放第 2 行：对外不可撤回（强推 / 发布）> 写代码或配置文件 > 改 git 配置 > 其余
  const rank = (r) => /^git push with|^git push arguments|^git subcommand comes/.test(r) || PUBLISH_REASON.test(r) || PUBLISH_GH_REASON.test(r) ? 0 : /run as code or config/.test(r) ? 1 : /git config/.test(r) ? 2 : 3;
  list = list.map((r, i) => [rank(r), i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  const first = askSummary(list[0])[lang];
  const more = new Set(list.map((x) => askSummary(x)[lang])).size - 1;
  return more > 0 ? first + (lang === "zh" ? " 等 " + (more + 1) + " 项" : " (+" + more + ")") : first;
}

/**
 * 组出一次审批的 reason 与 displayReason。
 *   kind: "sandbox"（沙箱路线每次都问）| "fallback"（沙箱外分类器审批）| "escalation"（单次沙箱升级）
 *   detail: 原来的完整英文说明（不含命令），接在前三行之后
 */
export function approvalText(input) {
  try { return approvalTextUnsafe(input); } catch (error) {
    // 只是展示文案，出错时退回以前的写法（说明 + 命令），绝不因此拦下或放过审批
    return { reason: String(input.detail) + "\nCommand:\n" + commandPreview(input.command) };
  }
}
function approvalTextUnsafe({ kind, command, detail, reasons, remember, scope, mode, standingMode, requestedMode, justification }) {
  const make = (lang) => {
    const zh = lang === "zh";
    const head = commandHead(command, lang);
    let line2, line3;
    if (kind === "escalation") {
      line2 = (zh ? "以 " + requestedMode + " 权限运行：" : "run with " + requestedMode + ": ") + String(justification ?? "").replace(/\s+/g, " ").trim();
      line3 = zh ? "单次沙箱升级，不记忆（当前 " + standingMode + "）" : "One-time sandbox escalation (now " + standingMode + ")";
    } else if (kind === "fallback" && remember) {
      const items = [...(scope?.names ?? []), ...(scope?.features ?? []).map((f) => { const at = f.indexOf("@"); const base = at > 0 ? f.slice(0, at) : f; const t = at > 0 && !zh ? base : FEATURE_SHORT[base]?.[zh ? 1 : 0] ?? base; return at > 0 ? f.slice(at + 1) + " " + t : t; })];
      line2 = items.length > 0 ? (zh ? "批准后本会话不再问：" + items.join("、") : "also allows this session: " + items.join(", ")) : (zh ? "批准后本会话不再问同类命令" : "approving also allows similar commands");
      line3 = zh ? "在 DSH 沙箱外运行（会话：" + (mode ?? "权限未知") + "）" : "Runs outside the DSH sandbox (" + (mode ?? "mode unknown") + ")";
    } else {
      line2 = (zh ? "每次都问：" : "always asked: ") + summarize(reasons, lang);
      line3 = kind === "sandbox"
        ? (zh ? "在 DSH 沙箱内运行（" + standingMode + (mode !== standingMode ? "，本次升级到 " + mode : "") + "）" : "Runs inside the DSH sandbox (" + standingMode + (mode !== standingMode ? ", escalated to " + mode : "") + ")")
        : (zh ? "在 DSH 沙箱外运行（会话：" + (mode ?? "权限未知") + "）" : "Runs outside the DSH sandbox (" + (mode ?? "mode unknown") + ")");
    }
    line2 = fitCols(visibleText(line2.charAt(0).toUpperCase() + line2.slice(1)), APPROVAL_LINE_COLS);
    const tail = head.full ? "" : "\n" + (zh ? "完整命令：" : "Command:") + "\n" + commandPreview(command);
    return head.text + "\n" + line2 + "\n" + line3 + "\n\n" + detail + tail;
  };
  const en = make("en");
  return { reason: en, displayReason: { en, zh: make("zh") } };
}

// ── 命令分类：会话级审批记忆的规则键 ＋ 危险判定 ─────────────────────────────────────────────
//
// 原则（2026-11-24 第二轮审计）：看不懂的写法一律每次都问。分类器只为「这一类是否已经批准过」服务，
// 不是沙箱：它只在「可记忆」与「每次都问」之间选，判不准时一律选后者。
// 命令名先归一化再比对名单：去掉路径（/usr/bin/rm、C:\…\cmd.exe）、盘符、结尾的点和空格、
// 扩展名（.exe/.com/.bat/.cmd/.ps1…），并转小写（Windows 上 RM.exe = rm）。规则键仍用原样的命令名，
// 所以 /usr/bin/rm、RM.exe 与 rm 是不同的类，彼此不能借用批准。
const OPERATORS = ["&&", "||", ";;", "|&", "|", ";", "&", "(", ")", "\n"];
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "csh", "tcsh", "ash", "yash", "flash-sh", "cmd", "powershell", "powershell_ise", "pwsh", "wsl", "busybox", "git-bash", "conhost", "wt"]);
const WRAPPERS = new Set(["sudo", "doas", "runas", "su", "runuser", "gosu", "env", "nohup", "xargs", "timeout", "command", "builtin", "exec", "nice", "renice", "time", "stdbuf", "watch", "start", "parallel", "coproc", "setsid", "chroot", "flock", "ionice", "taskset", "chrt", "numactl", "cpulimit", "strace", "ltrace", "gdb", "lldb", "valgrind", "script", "unbuffer", "faketime", "fakeroot", "firejail", "proot", "catchsegv", "entr", "vim", "vi", "nvim", "view", "ex", "ed", "emacs", "call", "npx", "bunx", "pnpx", "uvx", "pipx", "dotnet-script", "cmdkey", "psexec", "wmic", "forfiles", "at"]);
const EVALS = new Set(["eval", "source", ".", "trap", "alias", "enable", "hash", "fc", "bind", "complete", "compgen"]);
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}"]);
// 出现在命令位、且下一个词仍在命令位的保留字（parser.rs parse_pipeline 的 time / !，parse_command 的 { if while until，
// 以及 then / else / elif / do 之后的命令列表）
const CMDPOS_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"]);
// flash-sh applets/awk.rs KEYWORDS：这些词之后的 / 开始正则；普通名字 / 内建函数 / 数字 / 字符串 / ) ] $ ++ -- 之后的 / 是除号
const AWK_KW = new Set(["BEGIN", "END", "function", "func", "if", "else", "while", "for", "do", "break", "continue", "next", "nextfile", "exit", "return", "delete", "in", "getline", "print", "printf"]);
const AWK_DANGER = /system\s*\(|(^|[^|])\|(?!\|)|\b(print|printf)\b[^;}]*>|@load|@include|ENVIRON\s*\[/;
// 0.1.6 的 sed 判定，作为 sedScriptDangerous 的兜底（任一命中即每次都问）
// 命令原文（含引号内）里的命令替换：变量值在算术上下文里会被 bash 当下标求值
const STORED_SUBST = /\$\(|`/;
const SED_LEGACY_DANGER = /(^|[;\n{}])\s*([0-9$,]+|\/[^/]*\/)?\s*!?\s*[ewWrR](\s|$)|\/[gpiImMe0-9]*[ewW]\s*($|[;}\s])/;
const INTERPRETER_RE = /^(python[\d.]*|pythonw[\d.]*|py|pypy[\d.]*|node|nodejs|deno|bun|ts-node|tsx|ruby[\d.]*|irb|jruby|perl[\d.]*|php[\d.]*|lua[\d.]*|luajit|tclsh[\d.]*|wish[\d.]*|rscript|r|julia|osascript|jshell|groovy|scala|kotlin|kotlinc|swift|csi|jrunscript|cscript|wscript|mshta|awk|gawk|mawk|nawk)$/;
const AWKS = new Set(["awk", "gawk", "mawk", "nawk"]);
// 只读免审批的命令头（flash-sh 内置 applet / shell 内建，只读、不执行别的程序）。find / sed / awk / printf 另有参数检查；tee / xargs / env 等不在内。
// jq 不在内：flash-sh 默认先走 PATH 找外部 jq（FLASH_SH_JQ=builtin 才强制内置）。
const READONLY_HEADS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "sort", "uniq", "cut", "tr", "diff", "cmp", "basename", "dirname", "realpath", "pwd", "echo", "printf", "seq", "nl", "tac", "comm", "paste", "fold", "du", "md5sum", "sha256sum", "base64", "test", "[", "true", "false", "find", "sed", "awk"]);
// 这些命令的参数只是字面文本、不当作文件读，不做「参数指向工作区外」检查
const READONLY_TEXT_ONLY = new Set(["echo", "printf", "seq", "basename", "dirname", "true", "false"]);
// [#72 防御性加固] base64 / tr / fold / nl：flash-sh 内置 applet 目前都不认 -o / --output（报 invalid option、退出码 1、不写盘），
// 但只要以后加上（比如兼容 macOS 的 base64 -o），这些写法就会写文件。现在就按写文件处理：不算只读，输出文件当写入目标。
// 认的写法：短选项簇里任意位置的 o（-o X、-oX、-do X），--output X、--output=X 及其缩写（--o、--out、--outp=X …）；遇到 -- 之后不再当选项。
const OUTPUT_FLAG_HEADS = new Set(["base64", "tr", "fold", "nl"]);
const outputFlagOf = (a) => {
  const t = String(a);
  const lm = /^--([^=]+)(=([\s\S]*))?$/.exec(t);
  if (lm) return "output".startsWith(lm[1]) ? { inline: lm[2] !== undefined, value: lm[3] ?? "" } : null;
  const sm = /^-[a-zA-Z0-9]*o([\s\S]*)$/.exec(t);
  if (sm) return { inline: sm[1] !== "", value: sm[1] };
  return null;
};
const hasOutputFlag = (args) => {
  for (const a of args) { if (a === "--") return false; if (outputFlagOf(a)) return true; }
  return false;
};
// 改变权限 / 链接 / 系统状态 / 网络 / 进程 / 补丁：每次都问
const ALWAYS_DANGEROUS = new Set(["dd", "mkfs", "format", "diskpart", "fdisk", "parted", "mount", "umount", "reg", "regedit", "regsvr32", "rundll32", "msiexec", "certutil", "bitsadmin", "shutdown", "reboot", "halt", "poweroff", "kill", "killall", "pkill", "taskkill", "tskill", "setx", "schtasks", "sc", "net", "net1", "netsh", "fsutil", "subst", "msbuild", "pcalua", "icacls", "cacls", "takeown", "attrib", "bcdedit", "chsh", "crontab", "systemctl", "service", "launchctl", "curl", "wget", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "netcat", "socat", "telnet", "ftp", "tftp", "chmod", "chown", "chgrp", "chattr", "setfacl", "xattr", "ln", "mklink", "junction", "patch", "mshta", "wscript", "cscript", "explorer", "invoke-expression", "iex", "useradd", "userdel", "usermod", "passwd", "visudo", "apt", "apt-get", "yum", "dnf", "pacman", "brew", "choco", "winget", "scoop", "pip", "pip3", "uv", "robocopy", "xcopy"]);
// [audit5 C9] link（硬链接）：两个名字指向同一份数据，之后写任一个都会改另一个 → 两个参数都按写目标查（敏感路径 / 工作区外）
const WRITE_ALL_ARGS = new Set(["touch", "mkdir", "rm", "rmdir", "tee", "truncate", "unlink", "link", "shred", "del", "erase", "rd", "mv", "move", "ren", "rename"]);
const WRITE_LAST_ARG = new Set(["cp", "copy", "install"]);
// [audit4 C7] 解包 / 解码工具：写到哪些路径由归档内容决定，命令行上看不到 → 每次都问（tar / unzip / 7z / ar 另有细分判断）
const UNPACKERS = new Set(["star", "jar", "cpio", "bsdcpio", "pax", "unrar", "rar", "unar", "lha", "lhasa", "cabextract", "ditto", "uudecode", "uudeview", "expand", "extrac32", "bsdunzip", "unarj", "arj", "zpaq", "lrzip", "lrunzip", "dpkg-deb", "rpm2cpio", "msiextract"]);
// [audit4 C7] 压缩 / 解压工具：输入文件会被替换掉，解压出的文件名是去掉后缀的名字（或 -o 的值）→ 都当写入目标走敏感路径检查
const DECOMPRESSORS = new Set(["gzip", "gunzip", "pigz", "unpigz", "zstd", "unzstd", "zstdmt", "pzstd", "xz", "unxz", "lzma", "unlzma", "bzip2", "bunzip2", "pbzip2", "lbzip2", "lz4", "unlz4", "lzip", "plzip", "lzop", "brotli", "compress", "uncompress"]);
// 按名字给变量赋值的内建命令：给下面这些变量赋值会改变之后命令的查找 / 执行方式
const ASSIGNING_BUILTINS = new Set(["export", "declare", "typeset", "local", "readonly", "read", "printf", "mapfile", "readarray", "let", "getopts", "unset"]);
const DANGER_VAR = /^(PATH|PATHEXT|COMSPEC|IFS|ENV|BASH_ENV|BASH_LOADABLES_PATH|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|CDPATH|GLOBIGNORE|HOME|USERPROFILE|TMPDIR|TEMP|TMP|XDG_CONFIG_HOME|EDITOR|VISUAL|PAGER|MANPAGER|BROWSER|LESSOPEN|LESSCLOSE|LD_\w*|DYLD_\w*|NODE_OPTIONS|NODE_PATH|NODE_REPL_EXTERNAL_MODULE|PYTHON\w*|PERL\w*|RUBY\w*|GEM_\w*|GIT_\w*|NPM_CONFIG_\w*|SSH_\w*|BASH_FUNC_\w*|RUSTC_WRAPPER|CARGO_\w*|MAKEFLAGS|GNUMAKEFLAGS|GOFLAGS|DOTNET_STARTUP_HOOKS|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS)$/i;
const ARITH_ASSIGN_RE = /\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:[+\-*/%&|^]|<<|>>)?=(?!=)|\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:\+\+|--)|(?:\+\+|--)\s*([A-Za-z_][A-Za-z0-9_]*)\b/g;

/** 把命令切成词与运算符（理解引号与反斜杠；只为分类，不做展开）。 */
function lex(command) {
  const tokens = [];
  const flags = { substitution: false, heredoc: false, unbalanced: false, background: false, complexArith: false };
  let i = 0;
  let inCond = false;
  // 命令位：本条简单命令还没出现过普通词（只出现过 if/then/do/!/{ 这类保留字）。和 bash / flash-sh parser.rs 一样，
  // 只有命令位上的 [[ 才是条件块关键字、只有命令位上的 (( 才是算术命令；`echo [[`、`a=1 [[`、`>f [[` 里的 [[ 只是普通参数
  // （bash 实测：a=1 [[ 1 ]] 与 >/dev/null [[ 1 ]] 都是 "[[: command not found"；echo [[ && echo PWN 会执行 PWN）。
  let cmdPos = true;
  let lastWord = null; // 上一个普通词（判断 for (( … )) 用）
  const s = command;
  // text：去掉引号/转义后的字面；bare：未加引号、未转义的字符（判断 glob / 花括号 / ~ 展开用）；raw：原文
  let word = null;
  const flush = () => {
    if (word !== null) {
      const tok = { type: "word", ...word, raw: s.slice(word.start, i) };
      tokens.push(tok);
      if (!inCond && cmdPos && !tok.quoted && tok.text === "[[") { inCond = true; cmdPos = false; }
      else if (inCond && !tok.quoted && tok.text === "]]") inCond = false;
      else if (!inCond) cmdPos = cmdPos && !tok.quoted && CMDPOS_KEYWORDS.has(tok.text);
      lastWord = tok;
      word = null;
    }
  };
  const ensure = () => { if (word === null) word = { text: "", bare: "", quoted: false, dollar: false, ansiEscape: false, start: i }; return word; };
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      if (s[i + 1] === "\n") { i += 2; continue; }
      const w = ensure();
      w.text += s[i + 1] ?? "";
      w.bare += "\u0000"; // 占位：转义过的字符不参与展开
      i += 2;
      continue;
    }
    if (c === "$" && s[i + 1] === "'") {
      // ANSI-C 引号 $'...'：解码常见转义以便后续参数/子命令/脚本检查识别 $'\x2de' 等，并对十六进制/八进制/控制转义标 ansiEscape
      const w = ensure();
      w.quoted = true;
      w.dollar = true;
      w.bare += "\u0000";
      i += 2;
      let closed = false;
      while (i < s.length) {
        const d = s[i];
        if (d === "\\" && i + 1 < s.length) {
          const e = s[i + 1];
          if (e === "'" || e === '"' || e === "\\" || e === "?") { w.text += e; i += 2; continue; }
          if (e === "n") { w.text += "\n"; i += 2; continue; }
          if (e === "r") { w.text += "\r"; i += 2; continue; }
          if (e === "t") { w.text += "\t"; i += 2; continue; }
          if (e === "a") { w.text += "\x07"; w.ansiEscape = true; i += 2; continue; }
          if (e === "b") { w.text += "\x08"; w.ansiEscape = true; i += 2; continue; }
          if (e === "e" || e === "E") { w.text += "\x1b"; w.ansiEscape = true; i += 2; continue; }
          if (e === "f") { w.text += "\x0c"; w.ansiEscape = true; i += 2; continue; }
          if (e === "v") { w.text += "\x0b"; w.ansiEscape = true; i += 2; continue; }
          w.ansiEscape = true;
          if (e === "x") {
            const hm = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 2));
            if (hm) { w.text += String.fromCharCode(parseInt(hm[0], 16)); i += 2 + hm[0].length; continue; }
          } else if (e === "u" || e === "U") {
            const maxLen = e === "u" ? 4 : 8;
            const hm = new RegExp("^[0-9a-fA-F]{1," + maxLen + "}").exec(s.slice(i + 2));
            if (hm) {
              const cp = parseInt(hm[0], 16);
              if (cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) w.text += String.fromCodePoint(cp);
              else w.text += "\\" + e + hm[0];
              i += 2 + hm[0].length;
              continue;
            }
          } else if (e >= "0" && e <= "7") {
            const om = /^[0-7]{1,3}/.exec(s.slice(i + 1));
            if (om) { w.text += String.fromCharCode(parseInt(om[0], 8) & 0xff); i += 1 + om[0].length; continue; }
          } else if (e === "c" && i + 2 < s.length) {
            const ctrl = s[i + 2];
            if (ctrl === "'" || ctrl === "\\") { flags.unbalanced = true; }
            w.text += String.fromCharCode(ctrl.toUpperCase().charCodeAt(0) ^ 0x40);
            i += 3;
            continue;
          }
          w.text += "\\" + e;
          i += 2;
          continue;
        }
        if (d === "'") { closed = true; i += 1; break; }
        w.text += d;
        i += 1;
      }
      if (!closed) flags.unbalanced = true;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      const w = ensure();
      w.quoted = true;
      if (end < 0) { flags.unbalanced = true; w.text += s.slice(i + 1); i = s.length; continue; }
      w.text += s.slice(i + 1, end);
      w.bare += "\u0000";
      i = end + 1;
      continue;
    }
    if (c === '"') {
      const w = ensure(); w.quoted = true; w.bare += "\u0000";
      i += 1;
      let closed = false;
      while (i < s.length) {
        const d = s[i];
        if (d === "\\" && i + 1 < s.length) {
          // POSIX / bash / flash-sh：双引号内反斜杠只转义 " \ $ ` 与续行 \n，其余原样保留反斜杠（防止 "C:\Windows\win.ini" 剥离 \）
          const next = s[i + 1];
          if (next === "\n") { i += 2; continue; }
          if (next === '"' || next === "\\" || next === "$" || next === "`") { w.text += next; i += 2; continue; }
          w.text += "\\" + next;
          i += 2;
          continue;
        }
        if (d === '"') { closed = true; i += 1; break; }
        if (d === "`" || (d === "$" && s[i + 1] === "(")) flags.substitution = true;
        if (d === "$") w.dollar = true;
        w.text += d;
        i += 1;
      }
      if (!closed) flags.unbalanced = true;
      continue;
    }
    if (c === "`") { flags.substitution = true; const w = ensure(); w.text += c; w.bare += c; i += 1; continue; }
    if (c === "$") {
      if (s[i + 1] === "(") flags.substitution = true;
      const w = ensure(); w.dollar = true; w.text += c; w.bare += c; i += 1;
      continue;
    }
    if (c === "#" && word === null) {
      const nl = s.indexOf("\n", i);
      i = nl < 0 ? s.length : nl;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { flush(); i += 1; continue; }
    // 算术复合命令 (( ... ))：里面的 > < 不是重定向
    // 照 flash-sh parser.rs try_arith_command / parse_arith_until_close：第一个深度为 1 的 ")" 后面不是 ")" 就不是算术，
    // 而是嵌套子 shell（bash 实测 ((echo hi);(echo there)) 两条都执行）→ 退回普通词法，这个 "(" 按运算符处理。
    // 若 (( ... )) 内含引号/反斜杠/注释符，或闭合 )) 后面紧跟非分隔符词（如 ((echo "))echo "); sh -c ...），
    // 一律标记 complexArith（每次都问）并退回嵌套子 shell 词法，避免引号失步。
    const forArith = lastWord !== null && !lastWord.quoted && lastWord.text === "for" && tokens[tokens.length - 1] === lastWord;
    if (word === null && !inCond && (cmdPos || forArith) && c === "(" && s[i + 1] === "(") {
      let j = i + 2;
      let depth = 1;
      let closed = false;
      let nested = false;
      let sub = false;
      let hasQuoteOrEsc = false;
      while (j < s.length) {
        const ch = s[j];
        if (ch === '"' || ch === "'" || ch === "\\" || (ch === "#" && (j === i + 2 || /[\s;(]/.test(s[j - 1])))) hasQuoteOrEsc = true;
        if (ch === "`") sub = true;
        else if (ch === "$" && s[j + 1] === "(") sub = true;
        else if (ch === "(") depth += 1;
        else if (ch === ")") {
          if (depth === 1) {
            if (s[j + 1] === ")") { closed = true; j += 2; break; }
            nested = true;
            break;
          }
          depth -= 1;
        }
        j += 1;
      }
      const badFollow = closed && j < s.length && !/[\s;&|()<>#]/.test(s[j]) && !/^\d+[<>]/.test(s.slice(j));
      if (hasQuoteOrEsc || badFollow) {
        flags.complexArith = true;
        nested = true;
      }
      if (!nested) {
        if (sub) flags.substitution = true;
        if (!closed) flags.unbalanced = true;
        tokens.push({ type: "arith", text: s.slice(i + 2, closed ? j - 2 : j) });
        cmdPos = false;
        i = j;
        continue;
      }
      // nested：落到下面的运算符分支
    }
    // 进程替换 <(…) >(…)
    if ((c === "<" || c === ">") && s[i + 1] === "(") { flags.substitution = true; flush(); tokens.push({ type: "op", text: c + "(" }); i += 2; continue; }
    // 重定向：[n]> [n]>> &> &>> >| < << <<< <& >&（紧贴在词后面的 > 也算：echo hi>out；[[ ... ]] 里 < > 是比较符）
    if (!inCond) {
      const digitsWord = word !== null && /^\d+$/.test(word.text) && !word.quoted;
      const redir = word === null
        ? /^(\d*|&)(>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/.exec(s.slice(i))
        : /^()(>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/.exec(s.slice(i));
      if (redir) {
        let fd = redir[1];
        if (digitsWord) { fd = word.text; word = null; } else flush();
        tokens.push({ type: "redir", op: redir[2], fd });
        cmdPos = false;
        if (redir[2].startsWith("<<") && redir[2] !== "<<<") flags.heredoc = true;
        i += redir[0].length;
        continue;
      }
    }
    const op = OPERATORS.find((o) => s.startsWith(o, i));
    if (op) {
      flush();
      if (inCond && (op === "&&" || op === "||" || op === "(" || op === ")")) {
        // [[ a && b ]] 里的逻辑符/分组留在同一条件块里
        tokens.push({ type: "word", text: op, bare: op, quoted: false, dollar: false, raw: op });
      } else {
        // 条件块没遇到 ]] 就被 ; | & 换行截断：bash / flash-sh 都是语法错误，按看不懂处理
        if (inCond) flags.unbalanced = true;
        inCond = false;
        tokens.push({ type: "op", text: op });
        if (op === "&") flags.background = true;
        // ) 之后只能跟运算符 / 重定向；其余运算符之后是新命令的开头
        cmdPos = op !== ")";
      }
      i += op.length;
      continue;
    }
    const w = ensure();
    w.text += c;
    w.bare += c;
    i += 1;
  }
  flush();
  if (inCond) flags.unbalanced = true; // [[ 一直到串尾都没有 ]]
  return { tokens, flags };
}

/** 词里有没有会展开的东西（未加引号的 glob / 花括号 / 开头的 ~ / $）。 */
function expansionOf(word) {
  const b = word.bare ?? "";
  const kinds = [];
  if (word.dollar) kinds.push("$");
  if (/[*?[]/.test(b) || /[@!+*?]\(/.test(b)) kinds.push("glob");
  if (/\{[^}]*(,|\.\.)[^}]*\}/.test(b)) kinds.push("brace");
  if (b.startsWith("~")) kinds.push("~");
  return kinds;
}

/** 命令名归一化（只用于比对名单）：两种读法（反斜杠被 shell 吃掉 / 当作 Windows 路径分隔符）都算。 */
export function commandNames(text, raw = text) {
  const out = new Set();
  for (const candidate of [text, raw]) {
    if (typeof candidate !== "string") continue;
    let n = candidate.replace(/["']/g, "").replace(/\\/g, "/");
    n = n.slice(n.lastIndexOf("/") + 1);
    n = n.replace(/^[a-zA-Z]:/, "").replace(/[.\s]+$/, "").toLowerCase();
    out.add(n);
    out.add(n.replace(/\.(exe|com|bat|cmd|ps1|vbs|vbe|js|wsf|msc|cpl|scr)$/, ""));
  }
  out.delete("");
  return [...out];
}

const isMsysDrive = (p) => /^\/[a-zA-Z](\/|$)/.test(p);
const isUncLike = (p) => /^[\\/]{2}/.test(p);
const hasUncRef = (text) => /(^|=|^-[a-zA-Z]+)[\\/]{2}[^\\/\s]/.test(text);
const WIN_DEVICE = /^(con|prn|aux|com\d|lpt\d|conin\$|conout\$)([.:][^\\/]*)?$/i;
const hasArgExpansion = (w) => Boolean(w && (w.dollar || w.ansiEscape || expansionOf(w).includes("brace")));

/** 最深的已存在祖先做 realpath，再接上剩下的部分；任何异常返回 undefined（调用方按外部算）。 */
function realpathLoose(abs, P) {
  let cur = abs;
  const rest = [];
  for (let guard = 0; guard < 256; guard++) {
    try {
      const real = (fs.realpathSync.native ?? fs.realpathSync)(cur);
      return rest.length ? P.join(real, ...rest.reverse()) : real;
    } catch (error) {
      if (error && error.code !== "ENOENT" && error.code !== "ENOTDIR") return undefined;
      const parent = P.dirname(cur);
      if (parent === cur) return undefined;
      rest.push(P.basename(cur));
      cur = parent;
    }
  }
  return undefined;
}

/**
 * 写目标是否落在工作区外（或无法判定）。/dev/null、NUL 与临时目录（/tmp、os.tmpdir()）不算外部。
 * UNC（\\server\share、//server/share、\\.\设备）与 CON/COM1 等设备名一律算外部。
 * followLinks（默认：platform 与本机一致时开）：字面上落在工作区 / 临时目录内时，再按真实路径（解开符号链接 / 联接点）
 * 复核一次，必须仍落在某个允许的根里；UNC 路径不做 realpath（避免为了判定而去连网络共享）。
 */
export function isOutsideWorkspace(target, { cwd, workspace, platform = process.platform, tmpdir = os.tmpdir(), followLinks } = {}) {
  if (typeof target !== "string" || target === "") return true;
  if (/^\/dev\/(null|stdout|stderr|tty)$/.test(target) || /^nul$/i.test(target)) return false;
  if (/[$`]/.test(target) || target.startsWith("~")) return true; // 展开后才知道 → 按外部算
  if (workspace === undefined || cwd === undefined) return true;
  const win = platform === "win32";
  const P = win ? path.win32 : path.posix;
  let t = target;
  if (win && isMsysDrive(t)) t = t[1].toUpperCase() + ":" + (t.slice(2) || "\\");
  if (win && (isUncLike(t) || WIN_DEVICE.test(P.basename(t)))) return true;
  if (win && isUncLike(cwd) && !isUncLike(workspace)) return true;
  // flash-sh 在 Windows 上把 /tmp 映射到临时目录
  if (win && (t === "/tmp" || t.startsWith("/tmp/"))) t = P.join(tmpdir, t.slice(4) || ".");
  const abs = P.resolve(cwd, t);
  const roots = [workspace, tmpdir, ...(win ? [] : ["/tmp"])].map((r) => P.resolve(r));
  const inside = (root, p) => {
    const rel = P.relative(root, p);
    return rel === "" || (!rel.startsWith("..") && !P.isAbsolute(rel));
  };
  if (!roots.some((r) => inside(r, abs))) return true;
  const follow = followLinks ?? (platform === process.platform);
  if (!follow || isUncLike(abs)) return false;
  const realAbs = realpathLoose(abs, P);
  if (realAbs === undefined) return true;
  const realRoots = roots.map((r) => realpathLoose(r, P)).filter((r) => r !== undefined);
  return !realRoots.some((r) => inside(r, realAbs));
}

/** 带展开的写目标取「确定的前缀」：花括号 / $ / ~、或 glob 所在的那一段以 . 或 [ 开头（可能匹配 ..）、或中间目录段含 glob（可能匹配符号链接目录）→ undefined（无法判定）。 */
function globTargetPrefix(word) {
  const kinds = expansionOf(word);
  if (kinds.includes("brace") || kinds.includes("$") || kinds.includes("~") || word.ansiEscape) return undefined;
  if (!kinds.includes("glob")) return word.text;
  const parts = word.text.split(/[\\/]/);
  const bareParts = (word.bare ?? "").split(/[\\/]/);
  const out = [];
  for (let k = 0; k < parts.length; k++) {
    const b = bareParts[k] ?? "";
    if (/[*?[]/.test(b) || /[@!+*?]\(/.test(b)) {
      if (k < parts.length - 1) return undefined; // 中间目录通配（如 sub/*/pwn.txt）可能命中符号链接/联接点逃出工作区
      if (/^[.[]/.test(parts[k]) || parts[k] === "") return undefined;
      return out.length ? out.join("/") : ".";
    }
    out.push(parts[k]);
  }
  return word.text;
}

// [audit4] 一级路径里的通配按 bash 规则切成记号：* / ? / 单个字面字符；[...] 字符类一律当「任意一个字符」（偏保守，多匹配只会多问）。
// 字符类按 bash 规则找结尾：[ 之后可有 ! 或 ^，紧跟的 ] 是字面字符（[]e]、[!]x]），[:alpha:] [=a=] [.a.] 里的 ] 不算结尾。
// 判不清（找不到结尾的 [、不闭合的 [: 等）返回 null，调用方按「可能匹配敏感名 / 工作区外」处理。
export function globTokens(pat, win = false) {
  const toks = [];
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i];
    if (ch === "*") { if (toks[toks.length - 1] !== "*") toks.push("*"); }
    else if (ch === "?") toks.push("?");
    else if (ch === "\\" && i + 1 < pat.length) { i += 1; toks.push(win ? pat[i].toLowerCase() : pat[i]); }
    else if (ch === "[") {
      let j = i + 1;
      if (pat[j] === "!" || pat[j] === "^") j += 1;
      if (pat[j] === "]") j += 1;
      while (j < pat.length && pat[j] !== "]") {
        if (pat[j] === "[" && /[:=.]/.test(pat[j + 1] ?? "")) {
          const close = pat.indexOf(pat[j + 1] + "]", j + 2);
          if (close < 0) return null;
          j = close + 2;
        } else if (pat[j] === "\\") j += 2;
        else j += 1;
      }
      if (j >= pat.length) return null;
      toks.push("?");
      i = j;
    } else toks.push(win ? ch.toLowerCase() : ch);
  }
  return toks;
}
/** 经典「回到上一个 *」通配匹配，O(n·m)，不回溯爆炸。 */
export function globMatch(toks, name, win = false) {
  const s = win ? name.toLowerCase() : name;
  let i = 0, j = 0, star = -1, mark = 0;
  while (i < s.length) {
    if (j < toks.length && (toks[j] === "?" || toks[j] === s[i])) { i++; j++; }
    else if (j < toks.length && toks[j] === "*") { star = j++; mark = i; }
    else if (star >= 0) { j = star + 1; i = ++mark; }
    else return false;
  }
  while (j < toks.length && toks[j] === "*") j++;
  return j === toks.length;
}

// [audit P2] 写到「会被别的工具当代码 / 配置执行」的路径：不可记忆，每次都问（批准过同一条也再问）。
// 看路径的每一级（原样写法、相对工作区的解析结果、跟随符号链接后的真实路径），不分大小写；
// Windows 上先去掉每级结尾的点和空格、:stream 数据流后缀，带 ~数字 的级（8.3 短名）一律算。通配目标：模式可能匹配到下面任何名字就算。
const EXEC_DIRS = new Set([".git", ".husky", ".githooks", ".vscode", "node_modules", ".venv", "venv", ".cargo", ".idea", ".devcontainer", ".yarn"]);
const EXEC_NAMES = /^(package\.json|\.npmrc.*|\.yarnrc.*|\.pnpmfile\.[cm]?js|conftest\.py|sitecustomize\.py|usercustomize\.py|setup\.py|pyproject\.toml|build\.rs|\.pre-commit-config\.ya?ml|lefthook.*\.ya?ml|\.env.*|makefile|gnumakefile|\.gitattributes|\.gitmodules|\.gitconfig|\.bashrc|\.bash_profile|\.bash_login|\.profile|\.zshrc|\.zshenv|\.zprofile|\.inputrc)$/;
const EXEC_EXTS = /\.(ps1|psm1|psd1|bat|cmd|sh|bash|zsh|exe|com|vbs|vbe|wsf|wsh|msi|scr|lnk)$/;
const EXEC_SAMPLES = [...EXEC_DIRS, "conftest.py", "setup.py", "pyproject.toml", "build.rs", ".pre-commit-config.yaml", ".github", "package.json", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", ".env", ".env.local", "makefile", ".gitattributes", ".gitmodules", ".gitconfig", ".bashrc", ".profile", ".zshrc", "x.ps1", "x.bat", "x.cmd", "x.sh", "x.exe", "x.com", "x.vbs"];
function execPathHit(comps, win) {
  const cs = comps.map((c) => {
    let x = c.toLowerCase();
    if (win) x = x.replace(/:.*$/s, "").replace(/[.\s]+$/, "");
    return x;
  }).filter((x) => x !== "" && x !== ".");
  for (let k = 0; k < cs.length; k++) {
    const c = cs[k];
    if (win && /~\d/.test(c)) return "8.3 short name " + c;
    if (EXEC_DIRS.has(c)) return c + "/";
    // [audit4 C1] 名字以 .git 结尾的目录（y.git、vend/x.git）多半是裸仓库：里面的 config / hooks 会被 git --git-dir 等执行
    if (/\.git$/.test(c) && k < cs.length - 1) return c + "/";
    if (c === ".github" && /^(workflows|actions)$/.test(cs[k + 1] ?? "")) return ".github/" + cs[k + 1] + "/";
  }
  const base = cs[cs.length - 1] ?? "";
  if (EXEC_NAMES.test(base) || EXEC_EXTS.test(base)) return base;
  return undefined;
}
function execWriteTarget(word, dirs, ctx, plat) {
  const win = plat === "win32";
  const P = win ? path.win32 : path.posix;
  const raw = String(word.text ?? "");
  const kinds = expansionOf(word);
  if (kinds.includes("glob")) {
    // 通配：每一级里带通配的部分按 bash 规则（globTokens）匹配样本名；最后一级再匹配目录里现有的名字
    // （bash 只在有匹配时才展开：sed -i … run.s[[:alpha:]] 改的是现有的 run.sh）。判不清就按命中处理。
    const bareParts = (word.bare ?? raw).split(/[\\/]/);
    const rawParts = raw.split(/[\\/]/);
    for (let pi = 0; pi < bareParts.length; pi++) {
      const part = bareParts[pi];
      if (!/[*?[]|[@!+*?]\(/.test(part)) continue;
      if (/[@!+*?]\(/.test(part)) return "glob pattern " + raw;
      const toks = globTokens(rawParts[pi] ?? part, true);
      if (toks === null) return "glob pattern " + raw;
      if (EXEC_SAMPLES.some((n) => globMatch(toks, n, true))) return "glob pattern " + raw;
      if (pi === bareParts.length - 1 && ctx.workspace !== undefined) {
        const dirText = rawParts.slice(0, -1).join("/") || ".";
        for (const d of dirs) {
          if (d === undefined) continue;
          let entries = [];
          try { entries = fs.readdirSync(P.resolve(d, dirText)); } catch { continue; }
          for (const e of entries) {
            if (!globMatch(toks, e, win)) continue;
            const h = execPathHit([...rawParts.slice(0, -1), e], win);
            if (h) return "glob pattern " + raw + " matches " + h;
          }
        }
      }
    }
  }
  const hit = execPathHit(raw.split(/[\\/]/), win);
  if (hit) return hit;
  if (ctx.workspace === undefined) return undefined;
  for (const d of dirs) {
    if (d === undefined) continue;
    let t = raw;
    if (win && isMsysDrive(t)) t = t[1].toUpperCase() + ":" + (t.slice(2) || "\\");
    const abs = P.resolve(d, t);
    for (const cand of [abs, realpathLoose(abs, P)]) {
      if (typeof cand !== "string") continue;
      const rel = P.relative(ctx.workspace, cand);
      const h = execPathHit(rel.split(/[\\/]/).filter((x) => x !== ".."), win);
      if (h) return h;
      // [audit4 C1] 写进一个 git 目录（父级或再上两级里同时有 HEAD 和 objects/：git init --bare 出来的目录、工作区根被做成裸仓库）
      if (!win || plat === process.platform) {
        let up = P.dirname(cand);
        for (let n = 0; n < 3; n++, up = P.dirname(up)) {
          const r = P.relative(ctx.workspace, up);
          if (r.startsWith("..") || P.isAbsolute(r)) break;
          try { if (fs.statSync(P.join(up, "objects")).isDirectory() && fs.existsSync(P.join(up, "HEAD"))) return "git directory " + (r || "."); } catch {}
          if (r === "") break;
        }
      }
    }
  }
  return undefined;
}

// 解引号 / 去转义后以 - 开头（含 \-e、''-c、'-rf' 等：bash / flash-sh 都按选项传给命令）即算选项
const isFlag = (w) => w.text.startsWith("-") && w.text !== "-";

// [audit5 C10] git 子命令分类（白名单制）。GIT_KNOWN_SUBS：git 2.47 `git --list-cmds=builtins,main,others` 的全部子命令（另加几个旧名 / 新名）。
const GIT_KNOWN_SUBS = new Set(("add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-cache--daemon credential-store daemon describe diagnose diff diff-files diff-index diff-tree difftool difftool--helper fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep gui gitk hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes p4 pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace replay request-pull rerere reset restore rev-list rev-parse revert rm scalar send-email send-pack sh-i18n--envsubst shell shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule submodule--helper subtree svn switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version web--browse whatchanged worktree write-tree filter-repo").split(" "));
// 只读子命令：不写仓库、不写工作树、不外连（只受当前仓库 config 影响，和 git status 同一风险等级）
const GIT_RO_SUBS = new Set(("status log diff show blame annotate ls-files ls-tree rev-parse rev-list cat-file describe shortlog whatchanged show-branch show-ref for-each-ref name-rev merge-base count-objects diff-files diff-index diff-tree range-diff cherry check-ignore check-attr check-mailmap check-ref-format var version grep verify-commit verify-tag verify-pack get-tar-commit-id column stripspace show-index patch-id fsck fsck-objects").split(" "));
// [lfs] git lfs 子命令：按 sub:git lfs <子命令> 分别记忆的；以及每次都问的（install / uninstall 改 hook 与全局/仓库 config，update 改 hook，migrate 重写历史）
const GIT_LFS_MEMO = new Set("pull push fetch checkout ls-files status track untrack prune env version fsck locks lock unlock".split(" "));
const GIT_LFS_ALWAYS = new Set("install uninstall update migrate".split(" "));
/** 这次 git 调用是否只读（可共用 cmd:git）。sub 为 undefined（只有全局选项，如 git --version）也算只读。 */
function gitReadOnlyUse(sub, subArgsW) {
  if (sub === undefined) return true;
  const a = subArgsW.map((x) => x.text);
  const flags = a.filter((x) => x.startsWith("-") && x !== "-");
  const pos = [];
  for (let m = 0; m < subArgsW.length; m++) { const w = subArgsW[m]; if (!w.quoted && w.text === "--") { pos.push(...subArgsW.slice(m + 1).map((x) => x.text)); break; } if (!isFlag(w)) pos.push(w.text); }
  if (GIT_RO_SUBS.has(sub)) {
    if (sub === "fsck" || sub === "fsck-objects") return !a.some((x) => /^--lost-found$/.test(x));
    return true;
  }
  if (sub === "stash") return /^(list|show)$/.test(a[0] ?? "");
  if (sub === "submodule") return /^(status|summary)?$/.test(pos[0] ?? "") && (pos[0] !== undefined || flags.every((x) => /^(--quiet|-q|--cached|--recursive)$/.test(x)));
  if (sub === "worktree") return a[0] === "list"; // [audit5 C12]
  if (sub === "reflog") return a.length === 0 || /^(show|exists)$/.test(a[0]) || (a[0].startsWith("-") && flags.length === a.length);
  // remote show 会连远端查询（除非 -n），按子命令记忆；只列名字 / -v / get-url 只读
  if (sub === "remote") return a.every((x) => /^(-v|--verbose)$/.test(x)) || a[0] === "get-url";
  if (sub === "replace") return /^(-l|--list)$/.test(a[0] ?? "");
  if (sub === "config") return a.some((x) => /^(--get|--get-all|--get-regexp|--list|-l|--get-urlmatch|--get-color|--get-colorbool)$/.test(x)) || /^(get|list)$/.test(a[0] ?? "");
  if (sub === "notes") return /^(list|show)$/.test(a[0] ?? "") || a.length === 0;
  if (sub === "hash-object") return !a.some((x) => /^-[a-zA-Z]*w$/.test(x));
  if (sub === "interpret-trailers") return !a.some((x) => /^--in-place$/.test(x));
  if (sub === "symbolic-ref") return pos.length <= 1 && !a.some((x) => /^(-d|--delete|-m)$/.test(x));
  if (sub === "branch" || sub === "tag") {
    // 只列：带 -l/--list，或者没有位置参数（--contains/--merged/--points-at/--sort/--format 等带值选项的值不算位置参数）；
    // 删除 / 强制 / 改名 / 设上游 / 编辑说明等任何写操作选项都不算只读
    const VAL = sub === "branch" ? /^(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column|--color|-u|--set-upstream-to)$/ : /^(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column|--color|-m|-F|--message|--file|-u|--local-user|--cleanup)$/;
    const LIST_OK = sub === "branch"
      ? /^(-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|-q|--quiet|--show-current|--no-color|--no-column|--abbrev(=\d+)?|--no-abbrev|-i|--ignore-case|--omit-empty|(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column|--color)(=.*)?)$/
      : /^(-l|--list|-n\d*|-i|--ignore-case|--no-color|--no-column|--omit-empty|(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column|--color)(=.*)?)$/;
    let p = 0;
    for (let m = 0; m < subArgsW.length; m++) {
      const w = subArgsW[m];
      if (isFlag(w)) { if (!LIST_OK.test(w.text)) return false; if (VAL.test(w.text)) m += 1; continue; }
      p += 1;
    }
    return p === 0 || flags.some((x) => /^(-l|--list)$/.test(x));
  }
  return false;
}
/** 能改 hook / config / refs 而导致后续执行、或本身就执行别的程序 / 外连的 git 子命令：每次都问（返回原因），否则 undefined。 */
function gitAlwaysAsk(sub, subArgsW) {
  const a = subArgsW.map((x) => x.text);
  if (sub === "hook") return "runs repository hooks";
  if (sub === "update-ref") return "rewrites a ref (can point HEAD / branches at attacker-chosen commits)";
  if (sub === "symbolic-ref") return "rewrites a symbolic ref";
  if (sub === "replace") return "replaces objects (changes what every later git command sees)";
  if (sub === "fast-import") return "imports a stream that can rewrite refs";
  if (sub === "for-each-repo") return "runs a git command in other repositories";
  if (sub === "merge-index" || sub === "merge-one-file") return "runs a merge program";
  if (sub === "maintenance" && !/^(run)$/.test(a[0] ?? "")) return "registers / changes scheduled maintenance (config, scheduler)";
  if (sub === "config") return "changes git config (can make git run commands: core.fsmonitor, alias, hooksPath …)";
  if (sub === "remote-ext" || sub === "remote-fd" || sub === "imap-send" || sub === "request-pull" || sub === "http-push" || sub === "send-pack" || sub === "fetch-pack" || sub === "upload-pack" || sub === "receive-pack" || sub === "upload-archive" || sub === "upload-archive--writer" || sub === "http-backend" || sub === "http-fetch" || sub === "web--browse" || sub === "help" && a.some((x) => /^(-w|--web|-i|--info|-m|--man)$/.test(x)) || sub === "credential-cache--daemon" || sub === "fsmonitor--daemon" || sub === "submodule--helper" || sub === "sh-i18n--envsubst" || sub === "checkout--worker" || sub === "difftool--helper" || sub === "svn" || sub === "p4" || sub === "gui" || sub === "citool" || sub === "gitk" || sub === "scalar" || sub === "subtree" || /^merge-(octopus|resolve|subtree|recursive|recursive-ours|recursive-theirs|ours)$/.test(sub) || /^credential/.test(sub) || /^remote-/.test(sub)) return "runs other programs, helpers or contacts a remote";
  if (sub === "notes" && /^(merge|edit)$/.test(a[0] ?? "")) return "notes " + a[0] + " may run an editor / merge";
  return undefined;
}

const PYTHON_DANGER_MODS = new Set(["timeit", "code", "pdb", "cprofile", "profile", "trace", "runpy", "pip", "http.server", "webbrowser", "ensurepip", "pydoc", "doctest", "smtpd", "ftplib", "zipapp", "idlelib", "json.tool", "zipfile", "tarfile", "gzip", "compileall", "py_compile", "lib2to3", "site", "sqlite3", "asyncio"]);

/**
 * 照 flash-sh applets/awk.rs lex() 把 awk 程序里的字符串换成 ""、/re/ 字面量换成 //、去掉 # 注释，其余原样。
 * 词法错误（未闭合的字符串 / 正则、正则里换行）返回 undefined，调用方改看原文。
 */
function awkStripLiterals(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  let operand = false; // 上一个记号之后的 / 是除号（数字、字符串、正则、名字、内建函数、) ] $ ++ --）
  while (i < n) {
    const ch = src[i];
    if (ch === "\\" && src[i + 1] === "\n") { i += 2; continue; }
    if (ch === "\\" && src[i + 1] === "\r" && src[i + 2] === "\n") { i += 3; continue; }
    if (ch === " " || ch === "\t" || ch === "\r") { out += ch; i += 1; continue; }
    if (ch === "#") { while (i < n && src[i] !== "\n") i += 1; continue; }
    if (ch === "\n") { out += ch; operand = false; i += 1; continue; }
    if (ch === '"') {
      i += 1;
      while (i < n && src[i] !== '"') i += src[i] === "\\" && i + 1 < n ? 2 : 1;
      if (i >= n) return undefined;
      i += 1;
      out += '""';
      operand = true;
      continue;
    }
    if (ch === "/" && !operand) {
      i += 1;
      let inBr = false;
      while (i < n && (src[i] !== "/" || inBr)) {
        const c = src[i];
        if (c === "\n") return undefined;
        if (c === "\\" && i + 1 < n) { i += 2; continue; }
        if (c === "[" && !inBr) { inBr = true; i += 1; if (src[i] === "^") i += 1; if (src[i] === "]") i += 1; continue; }
        if (c === "[" && inBr && src[i + 1] === ":") { while (i < n && !(src[i] === "]" && src[i - 1] === ":")) i += 1; if (i < n) i += 1; continue; }
        if (c === "]" && inBr) inBr = false;
        i += 1;
      }
      if (i >= n) return undefined;
      i += 1;
      out += "//";
      operand = true;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j += 1;
      const w = src.slice(i, j);
      out += w;
      i = j;
      operand = !AWK_KW.has(w);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      while (i < n && /[0-9.]/.test(src[i])) { out += src[i]; i += 1; }
      operand = true;
      continue;
    }
    if (src.startsWith("++", i) || src.startsWith("--", i)) { out += src.slice(i, i + 2); i += 2; operand = true; continue; }
    out += ch;
    i += 1;
    operand = ch === ")" || ch === "]" || ch === "$";
  }
  return out;
}

/** 逐条解析 sed 脚本，识别 e/w/W/r/R 命令以及任意分隔符 s<d>pat<d>rep<d>flags 里的 e/w/W 标志。 */
function sedScriptDangerous(prog) {
  let i = 0;
  const n = prog.length;
  const skipWs = () => { while (i < n && (prog[i] === " " || prog[i] === "\t" || prog[i] === ";" || prog[i] === "\n" || prog[i] === "\r" || prog[i] === "{" || prog[i] === "}")) i += 1; };
  const skipDelim = (delim, allowBracket = true) => {
    let inBracket = false;
    while (i < n) {
      const ch = prog[i];
      if (!inBracket && ch === delim) { i += 1; return true; }
      if (ch === "\\" && i + 1 < n) { i += 2; continue; }
      if (allowBracket && !inBracket && ch === "[") {
        inBracket = true;
        i += 1;
        if (prog[i] === "^" || prog[i] === "!") i += 1;
        if (prog[i] === "]") i += 1; // 开头的 ] 是字面量
        continue;
      }
      if (inBracket) {
        if (ch === "[" && (prog[i + 1] === ":" || prog[i + 1] === "." || prog[i + 1] === "=")) {
          const kind = prog[i + 1];
          i += 2;
          while (i < n) { const cc = prog[i]; i += 1; if (cc === kind && prog[i] === "]") { i += 1; break; } }
          continue;
        }
        if (ch === "]") inBracket = false;
      }
      i += 1;
    }
    return false;
  };
  while (i < n) {
    skipWs();
    if (i >= n) break;
    if (prog[i] === "#") { while (i < n && prog[i] !== "\n") i += 1; continue; }
    // 跳过地址（数字、$、~、+、,、/re/、\c re c）与取反 !
    while (i < n) {
      while (i < n && (prog[i] === " " || prog[i] === "\t")) i += 1;
      if (i >= n) break;
      const ch = prog[i];
      if ((ch >= "0" && ch <= "9") || ch === "$" || ch === "," || ch === "~" || ch === "+" || ch === "!") { i += 1; continue; }
      if (ch === "/") { i += 1; if (!skipDelim("/")) return true; while (i < n && (prog[i] === "I" || prog[i] === "i")) i += 1; continue; }
      if (ch === "\\" && i + 1 < n) { const d = prog[i + 1]; i += 2; if (!skipDelim(d)) return true; while (i < n && (prog[i] === "I" || prog[i] === "i")) i += 1; continue; }
      break;
    }
    if (i >= n) break;
    const cmd = prog[i];
    i += 1;
    if (cmd === "{" || cmd === "}" || cmd === ";" || cmd === "\n") continue;
    if (cmd === "e" || cmd === "w" || cmd === "W" || cmd === "r" || cmd === "R") return true;
    if (cmd === "s" || cmd === "y") {
      if (i >= n) return true;
      const delim = prog[i];
      i += 1;
      if (!skipDelim(delim, cmd === "s")) return true; // y 的源集不是正则，没有方括号表达式
      if (!skipDelim(delim, false)) return true; // 替换段 / y 的目标集：没有方括号表达式
      if (cmd === "s") {
        while (i < n && prog[i] !== ";" && prog[i] !== "\n" && prog[i] !== "}" && prog[i] !== "#") {
          const fc = prog[i];
          if (fc === "e" || fc === "w" || fc === "W") return true;
          i += 1;
        }
      }
      continue;
    }
    if (cmd === "a" || cmd === "i" || cmd === "c") {
      while (i < n) {
        if (prog[i] === "\\" && prog[i + 1] === "\n") { i += 2; continue; }
        if (prog[i] === "\n") { i += 1; break; }
        i += 1;
      }
      continue;
    }
    while (i < n && prog[i] !== ";" && prog[i] !== "\n" && prog[i] !== "}") i += 1;
  }
  return false;
}

// [perf] 通配目录扫描的上限：超过就判「不算只读」（只会多问）。目录条目数（含不匹配的）与需要 realpath 的匹配项数分别计。
export const GLOB_SCAN_MAX_ENTRIES = 10000;
export const GLOB_SCAN_MAX_LINKS = 64;
/**
 * 通配命中的目录条目要不要按真实路径复核：符号链接、联接点（Windows 上 libuv 把所有重解析点都报成链接）、
 * 以及既不是普通文件也不是目录的条目（类型不明、FIFO、套接字、设备…）一律要；普通文件 / 目录只做词法判定。
 */
const PLAIN_ENTRY_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;
function plainEntryName(name) {
  return PLAIN_ENTRY_NAME.test(name) && !/[.]$/.test(name) && !WIN_DEVICE.test(name);
}
export function globEntryNeedsRealpath(dirent) {
  try {
    if (dirent.isSymbolicLink()) return true;
    return !(dirent.isFile() || dirent.isDirectory());
  } catch { return true; }
}

/**
 * 给一条命令归类：
 *   key        会话级记忆的规则键：命令名集合（排序去重，原样）＋特征（| 管道，> 写文件，& 后台）
 *   cacheable  可否「批准一次、本会话不再问」
 *   reasons    不可记忆的原因（危险 / 无法可靠分析）
 */
export function classifyCommand(command, ctx = {}) {
  const reasons = [];
  const why = (r) => { if (!reasons.includes(r)) reasons.push(r); };
  const { tokens, flags } = lex(String(command));
  if (flags.substitution) why("command substitution $(...) / `...` / <(...)");
  if (flags.heredoc) why("here-document");
  if (flags.unbalanced) why("unbalanced quotes");
  if (flags.complexArith) why("complex or ambiguous (( ... )) expression");
  const heads = new Set();
  const features = new Set();
  // 只读免审批判定：任何拿不准的地方都置 false（失败即关闭）；最终还要求 cacheable、无 > / & 特征
  // 原文任何位置（含单引号里）出现 $( 或反引号也不放行：变量值在算术 / 数组下标求值时可能触发存起来的命令替换。
  // 注意：这只是原文检查，printf 的 \x24 / for 赋值的 \$\( 能造出不含 $( 原文的载荷；真正的执行入口 ${!x} 另在 classifyCommand 末尾每次都问，
  // 赋值类写法（${x:=}、printf -v）也不算只读。
  let readOnly = !/\$\{[#!]?[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?:?=/.test(String(command)) && !flags.substitution && !flags.heredoc && !flags.unbalanced && !flags.complexArith && !flags.background && !STORED_SUBST.test(String(command));
  if (flags.background) features.add("&");
  // [audit P2] 写文件 > 绑定到具体命令头：哪一段（管道 / 列表里的一条简单命令）产生的写，记成 >@该命令头；
  // 产生写的段没有命令头（done > f、} > f、( … ) > f 这类整块重定向）→ 绑定到这条命令里的全部命令头。
  const writeHeads = new Set();
  let segWrote = false;
  let segHead;
  const addWrite = () => { features.add(">"); segWrote = true; };
  // [audit2 P3-2] 整块重定向（} > f、done > f、fi > f、) > f）只绑定到块内的命令头，不再外溢到块外（cat f; { echo hi; } > out 不记 >@cat）。
  // headSeq：按出现顺序记下每段的命令头；blockStack：块开始时 headSeq 的长度；segBlock：本段闭合的块里的命令头（undefined = 本段没闭合块）。
  const headSeq = [];
  const blockStack = [];
  let segBlock;
  // & 同理只绑定到被放到后台的那段列表里的命令头：ls & cat f 只记 &@ls
  const bgHeads = new Set();
  let segBg = false;
  let pipeStart = 0;
  const flushWrite = () => {
    if (segWrote) {
      if (segHead !== undefined) writeHeads.add(segHead);
      else if (segBlock !== undefined && segBlock.length > 0) for (const h of segBlock) writeHeads.add(h);
      else writeHeads.add("*");
    }
    if (segBg) {
      const hs = [...headSeq.slice(pipeStart), ...(segBlock ?? [])];
      if (hs.length > 0) for (const h of hs) bgHeads.add(h); else bgHeads.add("*");
    }
    segWrote = false; segHead = undefined; segBlock = undefined; segBg = false;
  };
  const openBlock = () => blockStack.push(headSeq.length);
  const closeBlock = () => { const at = blockStack.pop(); segBlock = at === undefined ? undefined : [...new Set([...(segBlock ?? []), ...headSeq.slice(at)])]; };
  // [audit2] 会改写工作树的 git 子命令按「git 子命令」分别记忆（sub:git checkout ≠ sub:git merge），不和 git status 等共用 cmd:git
  const subHeads = new Set();
  const plat = ctx.platform ?? process.platform;
  const PP = plat === "win32" ? path.win32 : path.posix;
  // 切段
  const segments = [];
  const segOps = []; // 每段前面的运算符（第一段 undefined）：( 开块，) 闭块
  let cur = [];
  let curOp;
  for (const t of tokens) {
    if (t.type === "op") {
      if (t.text === "|" || t.text === "|&") features.add("|");
      if (t.text === ";;") why("case statement");
      segments.push(cur);
      segOps.push(curOp);
      cur = [];
      curOp = t.text;
    } else cur.push(t);
  }
  segments.push(cur);
  segOps.push(curOp);
  // 写目标：{ w, cwds }；cwds 是这一段可能所在的目录（cd 之后会变；undefined = 不知道）
  const writeTargets = [];
  let cwds = [ctx.cwd];
  const addTarget = (w) => writeTargets.push({ w, cwds: cwds.slice() });
  const addTargetText = (text) => writeTargets.push({ w: { text, bare: text, dollar: /\$/.test(text), quoted: false }, cwds: cwds.slice() });
  const outsideFor = (text, dirs) => dirs.some((d) => isOutsideWorkspace(text, { ...ctx, cwd: d }));
  const valueWord = (text) => ({ text, bare: text, dollar: /\$/.test(text), quoted: false });
  // 只读命令的参数（路径）是否落在工作区外 / 无法判定：是 → 不算只读（走普通审批 / 记忆；只看命令行上可见的路径）
  // [perf] ctx.readOnly === false：调用方用不到只读结果（沙箱路线 sandboxAskReasons、gate 里不会放行只读的配置）
  // → 不碰文件系统，直接按「不算只读」（只会更严；readOnly 只影响只读免审批，不影响 key / cacheable / reasons / execHits）。
  const wantReadOnly = ctx.readOnly !== false;
  // [audit] 最后一级是通配的参数：列出所在目录，名字可能匹配的条目（按 * ? [..] 粗略匹配，含点文件）里只要有一个
  // 在工作区外（符号链接 / 联接点），就不算只读。目录不存在 → 没有条目 → 不影响。
  // [perf] 惰性：先记下，等整条命令走完、readOnly 仍为真时才去扫目录（> / & / 不可记忆 / 非只读命令头都不扫）。
  const pendingGlobs = [];
  const globHitsOutside = (cw, dirText, dirs) => {
    try {
      const last = cw.text.split(/[\\/]/).pop();
      if (/[@!+*?]\(/.test(last)) return true;
      // [audit2] 不再把通配编成 JS 正则（*a*a*a*… 会指数回溯、a[* 会直接抛 SyntaxError）。
      // 粗略且偏保守：[...] 一律当「任意一个字符」（含 []x]、[[:alpha:]]、[!x] 这类写法，多匹配只会让命令不算只读），线性时间匹配。
      // [audit4] 字符类按 bash 规则找结尾（globTokens）；判不清 → 不算只读
      const toks = globTokens(last, plat === "win32");
      if (toks === null) return true;
      const match = (name) => globMatch(toks, name, plat === "win32");
      for (const d of dirs) {
        // [perf] 目录本身按真实路径必须在允许的根里（readsOutside 已查过一次，这里自成前提再查一次，只是一次 realpath）
        if (outsideFor(dirText, [d])) return true;
        let dir;
        // 目录不存在 / 不是目录 → 通配没有命中，不影响；其他打不开的情况（权限不足、I/O 错误…）→ 拿不准，不算只读
        try { dir = fs.opendirSync(PP.resolve(d, dirText), { bufferSize: 128 }); } catch (error) {
          if (error && (error.code === "ENOENT" || error.code === "ENOTDIR")) continue;
          return true;
        }
        try {
          let seen = 0;
          let links = 0;
          for (let e = dir.readSync(); e !== null; e = dir.readSync()) {
            // [perf] 条目数上限：目录太大不再逐个看，直接判「不算只读」（只会多问）
            if (++seen > GLOB_SCAN_MAX_ENTRIES) return true;
            if (!match(e.name)) continue;
            const rel = PP.join(dirText, e.name);
            if (globEntryNeedsRealpath(e)) {
              if (++links > GLOB_SCAN_MAX_LINKS) return true;
              if (outsideFor(rel, [d])) return true; // 符号链接 / 联接点 / 其他重解析点 / 类型不明：按真实路径查
            } else if (!plainEntryName(e.name) && isOutsideWorkspace(rel, { ...ctx, cwd: d, followLinks: false })) return true;
            // 普通文件 / 目录：真实路径 = 目录的真实路径 + 名字，目录已确认在根里 → 只做词法判定（$ ~ 设备名等仍照旧算外部）；
            // 名字只含常见字符、不以 . / ~ 开头、不是 Windows 设备名时，词法结果与目录本身相同（已确认在内），连词法判定也省掉
          }
        } finally { try { dir.closeSync(); } catch {} }
      }
      return false;
    } catch { return true; } // 失败即关闭：拿不准 → 不算只读
  };
  const readsOutside = (word) => {
    if (!wantReadOnly) return true;
    if (word === undefined || word.dollar || word.ansiEscape) return true;
    const cands = [];
    if (isFlag(word)) {
      const t = word.text;
      const eq = t.indexOf("=");
      if (eq >= 0) cands.push(valueWord(t.slice(eq + 1)));
      else if (/^-[A-Za-z0-9]/.test(t) && /[\\/~]|\.\./.test(t)) cands.push(valueWord(t.replace(/^-[A-Za-z0-9]+?(?=[\\/~.])/, "")));
    } else cands.push(word);
    for (const cw of cands) {
      const text = globTargetPrefix(cw);
      if (text === undefined || text === "" || outsideFor(text, cwds)) return true;
      if (text !== cw.text) pendingGlobs.push({ cw, text, dirs: cwds.slice() }); // [audit] cat n* 命中 notes -> ~/.ssh/id_rsa（延后到末尾再扫）
      if (plat === "win32" && hasUncRef(cw.text)) return true;
    }
    return false;
  };
  let funcDef = /(^|[\s;&|({])function\s+[A-Za-z_]/.test(command) || /(^|[\s;&|({])[^\s;&|(){}<>'"`$]+\s*\(\s*\)/.test(command);
  let sawArith = false;
  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    flushWrite();
    // 后台的范围：bash 把 & 之前直到上一个 & 的整个列表（含 && / || / ; 连起来的命令和块）放到后台；宁可多绑，从上一个 & 之后算起
    if (segOps[si] === "&") pipeStart = headSeq.length;
    segBg = segOps[si + 1] === "&";
    if (segOps[si] === "(") openBlock();
    else if (segOps[si] === ")") closeBlock();
    // Windows 上任意位置的 UNC 路径（命令头、输入重定向 <、[[ ]]、for 列表、--opt=//... 等）都会触发 SMB 外连，整段统一拦
    if (plat === "win32" && seg.some((t) => t.type === "word" && hasUncRef(t.text))) {
      why("touches a network share or device path (UNC)");
    }
    // 先收重定向目标
    const words = [];
    for (let k = 0; k < seg.length; k++) {
      const t = seg[k];
      if (t.type === "arith") {
        // (( PATH=1 )) 等算术赋值碰到危险变量仍需确认；原文含 $( / ` 时变量下标求值也可能触发命令替换
        if (STORED_SUBST.test(command)) why("arithmetic command may evaluate a command substitution stored in a variable");
        for (const m of t.text.matchAll(ARITH_ASSIGN_RE)) {
          const nm = m[1] || m[2] || m[3];
          if (nm && DANGER_VAR.test(nm)) why("arithmetic assigns " + nm + " (changes how commands are found or run)");
        }
        sawArith = true;
        readOnly = false; // (( )) 只改 shell 变量，但不在只读免审批范围内（保守）
        continue;
      }
      if (t.type === "redir") {
        const target = seg[k + 1] && seg[k + 1].type === "word" ? seg[k + 1] : undefined;
        if (target) k += 1;
        // 只读判定：输入重定向 < 的文件也要在工作区内；<> 读写打开 → 不算只读；<<< 是字面文本
        if (t.op === "<" && readOnly && readsOutside(target)) readOnly = false;
        if (t.op === "<>") readOnly = false;
        if (t.op === ">&" || t.op === "<&") {
          if (target && !/^\d+-?$|^-$/.test(target.text)) { if (t.op === ">&") addWrite(); addTarget(target); }
          continue;
        }
        if (t.op.startsWith(">") || t.op === "<>") {
          if (!target) { addWrite(); why("redirection without a target"); }
          else {
            if (!(target.text === "/dev/null" || /^nul$/i.test(target.text))) addWrite();
            addTarget(target);
          }
        }
        continue;
      }
      words.push(t);
    }
    const scanSubscriptDanger = (text, label) => {
      const m = /^[A-Za-z_][A-Za-z0-9_]*\[([^\]]*)\]/.exec(text);
      if (!m) return;
      const subExpr = m[1];
      if (STORED_SUBST.test(command)) why(label + " subscript may evaluate a stored command substitution");
      for (const am of subExpr.matchAll(ARITH_ASSIGN_RE)) {
        const snm = am[1] || am[2] || am[3];
        if (snm && DANGER_VAR.test(snm)) why(label + " subscript assigns " + snm + " (changes how commands are found or run)");
      }
    };
    let w = 0;
    if (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(words[0].text)) readOnly = false; // 带前置赋值 / 纯赋值 → 不免审批
    // 前置赋值：给会改变命令查找 / 执行方式的变量赋值（PATH、LD_PRELOAD、BASH_ENV、IFS、GIT_*、NODE_OPTIONS…）→ 每次都问
    while (w < words.length && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(words[w].text) && !/^["']/.test(words[w].raw ?? "")) {
      const nm = words[w].text.replace(/(\[.*)?\+?=.*$/s, "");
      if (DANGER_VAR.test(nm)) why("sets " + nm + " (changes how commands are found or run)");
      scanSubscriptDanger(words[w].text, "assignment");
      w += 1;
    }
    while (w < words.length && KEYWORDS.has(words[w].text) && !words[w].quoted) {
      const kw = words[w].text;
      if (kw === "{" || kw === "if" || kw === "while" || kw === "until") openBlock();
      else if (kw === "}" || kw === "fi" || kw === "done") closeBlock();
      w += 1;
    }
    if (w >= words.length) continue;
    const hw = words[w];
    const head0 = hw.text;
    if ((head0 === "for" || head0 === "select") && !hw.quoted) {
      openBlock();
      const loopVar = words[w + 1];
      if (loopVar && (DANGER_VAR.test(loopVar.text) || hasArgExpansion(loopVar))) {
        why(head0 + " assigns " + loopVar.text + " (changes how commands are found or run)");
      }
      continue;
    }
    if (head0 === "[[" && !hw.quoted) {
      heads.add("[[");
      headSeq.push("[[");
      for (const x of words.slice(w + 1)) {
        if (x.type !== "word" || (!x.quoted && /^(\]\]|&&|\|\||\(|\)|!|==?|!=|=~|<|>|-[a-zA-Z]{1,2})$/.test(x.text))) continue;
        if (readOnly && readsOutside(x)) { readOnly = false; break; }
      }
      if (STORED_SUBST.test(command) && words.slice(w + 1).some((x) => /^-(eq|ne|lt|le|gt|ge)$/.test(x.text))) why("[[ arithmetic comparison may evaluate a command substitution stored in a variable");
      continue;
    }
    if (head0 === "case" && !hw.quoted) { why("case statement"); continue; }
    if (head0 === "function" || (words[w + 1] && words[w + 1].text === "()") || /\(\)$/.test(head0)) { funcDef = true; continue; }
    const head = head0; // 原样作为键
    const names = commandNames(head0, hw.raw);
    const is = (set) => names.some((n) => set.has(n));
    const lc = names[names.length - 1] ?? "";
    const hadHead = heads.has(head);
    heads.add(head);
    headSeq.push(head);
    segHead = head;
    const argsW = words.slice(w + 1);
    const args = argsW.map((x) => x.text);
    // 只读免审批：命令头必须是名单里的裸名字（不含路径、不来自变量）；find / sed / awk 再查危险参数；其余参数不能指向工作区外
    if (!READONLY_HEADS.has(head0) || hw.dollar || /[\\/]/.test(hw.raw ?? head0)) readOnly = false;
    else {
      if (head0 === "printf" && args.some((a) => /^-v/.test(a))) readOnly = false; // [audit] printf -v 给变量赋值
      if (head0 === "awk" && argsW.some((a) => /\bgetline\b|\bARGV\b|\bARGC\b/.test(a.text))) readOnly = false; // [audit] getline < 任意文件 / 改 ARGV
      if (/^(grep|ls|du|diff|find)$/.test(head0) && args.some((a) => /^-[a-zA-Z]*[RL]|^--(dereference|recursive|directories=recurse)|^-(follow|H)$/.test(a))) readOnly = false; // [audit] 跟随符号链接
      if (head0 === "diff" && args.some((a) => /^-[a-zA-Z]*r|^--recursive/.test(a))) readOnly = false; // [audit] flash-sh diff -r 会进入目录里的符号链接
      if (head0 === "find" && args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(a) || /^-(exec|ok|fprint|fls)/.test(a))) readOnly = false;
      if (head0 === "sed" && args.some((a) => /^-[a-zA-Z]*[if]/.test(a) || /^--(in-place|file)/.test(a))) readOnly = false;
      if (head0 === "awk" && args.some((a) => /^-[a-zA-Z]*[fEliWpdo]/.test(a) || /^--/.test(a) && !/^--(field-separator|assign)(=|$)/.test(a))) readOnly = false;
      if (head0 === "sort" && args.some((a) => /^-[a-zA-Z]*o/.test(a) || /^--(output|compress-program)/.test(a))) readOnly = false;
      if (head0 === "uniq" && args.filter((a) => !a.startsWith("-")).length >= 2) readOnly = false;
      if (OUTPUT_FLAG_HEADS.has(head0) && hasOutputFlag(args)) readOnly = false; // [#72] base64 / tr / fold / nl 带 -o / --output
      if (head0 === "jq" && args.some((a) => /^-[a-zA-Z]*f/.test(a) || /^--(from-file|rawfile|slurpfile|library-path)/.test(a) || /^-L/.test(a))) readOnly = false;
      if (!READONLY_TEXT_ONLY.has(head0)) {
        // 程序 / 模式参数（awk / sed / grep / jq 的第一个位置参数）不当路径检查，但不许带 $ 展开。
        // 用 -e / -f / --regexp / --expression / --source 等给程序时没有位置程序参数 → 全部参数都按路径查（宁可多问）
        let progIdx = -1;
        if (head0 === "grep" || head0 === "sed" || head0 === "awk" || head0 === "jq") {
          const viaFlag =
            (head0 === "grep" && args.some((a) => /^-[a-zA-Z]*[ef]/.test(a) || /^--(regexp|file)/.test(a))) ||
            (head0 === "sed" && args.some((a) => /^-[a-zA-Z]*[ef]/.test(a) || /^--(expression|file)/.test(a))) ||
            (head0 === "awk" && args.some((a) => /^-[a-zA-Z]*[ef]/.test(a) || /^--(source|file|exec)/.test(a))) ||
            (head0 === "jq" && args.some((a) => /^--(arg|argjson|args|jsonargs|indent)$/.test(a)));
          if (!viaFlag) {
            for (let k = 0; k < argsW.length; k++) {
              const a = argsW[k];
              if (!a.quoted && a.text === "--") { progIdx = k + 1 < argsW.length ? k + 1 : -1; break; }
              if (isFlag(a)) {
                if (head0 === "awk" && /^-[vF]$/.test(a.text)) k += 1; // -v x=1 / -F ,
                continue;
              }
              progIdx = k;
              break;
            }
          }
        }
        for (let k = 0; k < argsW.length; k++) {
          const a = argsW[k];
          if (k === progIdx) { if (a.dollar || a.ansiEscape) readOnly = false; continue; }
          if (head0 === "awk" && k > 0 && /^-[vF]$/.test(argsW[k - 1].text)) { if (a.dollar || a.ansiEscape) readOnly = false; continue; }
          if (!a.quoted && a.text === "--") continue;
          if (readOnly && readsOutside(a)) { readOnly = false; break; }
        }
      } else if (argsW.some((a) => a.ansiEscape)) readOnly = false;
    }
    const headExp = expansionOf(hw);
    if (hw.dollar) why("command name comes from a variable");
    else if (headExp.length && head0 !== "[") why("command name uses shell expansion (" + headExp.join(", ") + ")");
    if (/[=\u0000-\u001f]/.test(head0)) why("unusual command name");
    if (is(SHELLS)) why("runs another shell (" + lc + ")");
    if (is(WRAPPERS)) why("wrapper command (" + lc + ") runs an arbitrary command");
    if (is(EVALS)) why(lc + " executes dynamic code or changes command lookup");
    // [audit P2] 点号执行脚本 `. f`（含 \. '.' "."）与 source 相同：commandNames 会去掉结尾的点，名字变成空，上面那条匹配不到
    else if (/^\.[.\s]*$/.test(head0)) why(". (source) executes dynamic code or changes command lookup");
    if (is(ALWAYS_DANGEROUS)) why(lc + " is always confirmed");
    // [P1-2] 发布 / 撤包 / 改 owner·access·dist-tag / 发 GitHub Release：不可撤回，每次都问，不进会话记忆（不借用 cmd:npm 等批准）
    for (const r of publishRiskFor(names, argsW)) why(r);
    // [P3] csplit -f PREFIX / --prefix=PREFIX：按 PREFIX00、PREFIX01… 写文件（flash-sh 没有内置 csplit，走 PATH 上的外部程序）
    if (lc === "csplit" || lc === "gcsplit") {
      for (let k = 0; k < argsW.length; k++) {
        const t = argsW[k].text;
        let pre;
        if (t === "-f" || t === "--prefix") pre = argsW[k + 1];
        else if (/^-f./.test(t)) pre = { ...argsW[k], text: t.slice(2), bare: String(argsW[k].bare ?? t).slice(2) };
        else if (/^--prefix=/.test(t)) pre = { ...argsW[k], text: t.slice(9), bare: String(argsW[k].bare ?? t).slice(9) };
        if (pre === undefined) continue;
        addTarget({ ...pre, text: pre.text + "00", bare: String(pre.bare ?? pre.text) + "00" });
        addWrite();
      }
    }
    // npm / pnpm / yarn / bun init|create：写 package.json（scripts 在沙箱外被 npm 执行），不跟 cmd:npm 共用批准
    if (names.some((n) => /^(npm|pnpm|yarn|bun)$/.test(n))) {
      const sub0 = argsW.find((x) => !x.text.startsWith("-"));
      if (sub0 && /^(init|create|innit)$/i.test(sub0.text)) why(lc + " " + sub0.text.toLowerCase() + " writes package.json (its scripts run outside the sandbox)");
    }
    // 按名字赋值的内建命令碰到危险变量
    if (is(ASSIGNING_BUILTINS)) {
      if (lc === "let") {
        if (STORED_SUBST.test(command)) why("let may evaluate a command substitution stored in a variable");
        for (const a of argsW) {
          if (hasArgExpansion(a)) why("let expression uses shell expansion");
          for (const m of a.text.matchAll(ARITH_ASSIGN_RE)) {
            const nm = m[1] || m[2] || m[3];
            if (nm && DANGER_VAR.test(nm)) why("let assigns " + nm + " (changes how commands are found or run)");
          }
        }
      } else {
        const isNameref = (lc === "declare" || lc === "typeset" || lc === "local") && argsW.some((a) => isFlag(a) && /^-[a-zA-Z]*n/.test(a.text));
        if (isNameref) why(lc + " -n creates a nameref (can alias PATH or other sensitive variables)");
        if (lc === "printf") {
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (!a.quoted && a.text === "--") break;
            if (hasArgExpansion(a)) { why("printf options use shell expansion"); break; }
            if (a.text === "-v") { if (hasArgExpansion(argsW[k + 1])) why("printf -v target uses shell expansion"); k += 1; continue; }
            if (!isFlag(a)) break;
          }
        } else if (lc === "read" || lc === "mapfile" || lc === "readarray" || lc === "getopts" || lc === "unset") {
          if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
        } else {
          // export / declare / typeset / local / readonly：只检查选项位和变量名（= 左侧），不误伤 export FOO="$BAR"
          let dd = false;
          for (const a of argsW) {
            if (!dd && !a.quoted && a.text === "--") { dd = true; continue; }
            if (!dd && isFlag(a)) {
              if (hasArgExpansion(a)) why(lc + " options use shell expansion");
              continue;
            }
            const eq = a.text.indexOf("=");
            if (eq < 0) {
              if (hasArgExpansion(a)) why(lc + " variable name uses shell expansion");
            } else {
              const rawEq = (a.raw ?? a.text).indexOf("=");
              const lhsRaw = rawEq >= 0 ? (a.raw ?? a.text).slice(0, rawEq) : a.text.slice(0, eq);
              const lhsBare = (a.bare ?? "").slice(0, eq);
              if (a.ansiEscape || /[$`]/.test(lhsRaw) || /\{[^}]*(,|\.\.)[^}]*\}/.test(lhsBare)) {
                why(lc + " variable name uses shell expansion");
              }
            }
          }
        }
        const assigned = lc === "printf" ? argsW.filter((a, k) => (k > 0 && argsW[k - 1].text === "-v") || /^-v.+/.test(a.text)) : argsW;
        for (const a of assigned) {
          const rawText = lc === "printf" && /^-v.+/.test(a.text) ? a.text.slice(2) : a.text;
          const clean = rawText.replace(/^-+[A-Za-z]*\s*/, "");
          const nm = clean.replace(/(\[.*)?\+?=.*$/s, "");
          if (DANGER_VAR.test(nm)) why(lc + " assigns " + nm + " (changes how commands are found or run)");
          scanSubscriptDanger(clean, lc);
        }
        if ((lc === "mapfile" || lc === "readarray") && args.some((a) => /^-[a-zA-Z]*C/.test(a))) why(lc + " -C runs a callback");
      }
    }
    // 位置参数（-- 之后都是位置参数）
    const positional = [];
    {
      let dd = false;
      for (const a of argsW) {
        if (!dd && !a.quoted && a.text === "--") { dd = true; continue; }
        if (!dd && isFlag(a)) continue;
        positional.push(a);
      }
    }
    // 解释器：只认「解释器 + 脚本文件（+ 参数）」；内联代码、从 stdin 读代码、预加载模块 → 每次都问
    if (names.some((n) => INTERPRETER_RE.test(n)) && !is(SHELLS)) {
      const isAwk = is(AWKS);
      const isPython = /^(python[\d.]*|pythonw[\d.]*|py|pypy[\d.]*)$/.test(lc);
      const isPhp = /^php[\d.]*$/.test(lc);
      const isRuby = /^(ruby[\d.]*|jruby)$/.test(lc);
      const isStdinScript = (aw) => aw !== undefined && (aw.text === "-" || /^\/dev\/(stdin|fd\/0)$/.test(aw.text));
      let script;
      let inline = false;
      let sawUnknownValOpt = false;
      const awkProgs = [];
      for (let k = 0; k < argsW.length; k++) {
        const a = argsW[k];
        const x = a.text;
        if (!a.quoted && x === "--") {
          if (isAwk) {
            if (awkProgs.length === 0 && argsW[k + 1]) {
              if (hasArgExpansion(argsW[k + 1])) inline = true;
              awkProgs.push(argsW[k + 1]);
            }
          } else if (script === undefined && argsW[k + 1]) {
            if (hasArgExpansion(argsW[k + 1]) || isStdinScript(argsW[k + 1])) inline = true;
            else script = argsW[k + 1];
          }
          break;
        }
        if (isAwk) {
          if (isFlag(a)) {
            if (hasArgExpansion(a)) { inline = true; break; }
            if (/^-[a-zA-Z]*[fEliWpdo]/.test(x) || /^--(file|exec|load|include|profile|pretty-print|dump-variables|source-file|compat|sandbox)(=.*)?$/.test(x)) { inline = true; break; }
            if (/^-[a-zA-Z]*e$/.test(x) || x === "--source") {
              const prog = argsW[k + 1];
              if (!prog || hasArgExpansion(prog)) { inline = true; break; }
              awkProgs.push(prog);
              k += 1;
              continue;
            }
            const em = /^-[a-zA-Z]*e(.+)$/s.exec(x);
            if (em) { awkProgs.push(valueWord(em[1])); continue; }
            if (x.startsWith("--source=")) { awkProgs.push(valueWord(x.slice(9))); continue; }
            if (/^-[vF]$|^--(assign|field-separator)$/.test(x)) {
              const val = argsW[k + 1];
              if (!val || hasArgExpansion(val)) { inline = true; break; }
              k += 1;
            }
            continue;
          }
          if (awkProgs.length === 0) {
            if (hasArgExpansion(a)) { inline = true; break; }
            awkProgs.push(a);
          }
          continue;
        }
        if (hasArgExpansion(a)) { inline = true; break; }
        if (isFlag(a)) {
          if (/^--?(eval|print|command|exec|require|import|loader|experimental-loader|preload|input-type|interactive|encodedcommand|run|process-begin|process-code|process-end|process-file|define|zend-extension|server|redirect-warnings|cpu-prof-dir|heap-prof-dir|diagnostic-dir|report-directory|report-filename|env-file|env-file-if-exists|inspect|inspect-brk|inspect-wait)\b/i.test(x)) { inline = true; break; }
          if (isPhp && /^-[A-Za-z]*[rRBEFacdzS]/.test(x)) { inline = true; break; }
          if (isRuby && (x === "-C" || /^-C(.+)$/.test(x))) {
            const dir = x === "-C" ? argsW[k + 1] : valueWord(x.slice(2));
            if (dir === undefined || hasArgExpansion(dir) || outsideFor(globTargetPrefix(dir) ?? "$", cwds)) why(lc + " -C points outside the workspace");
            if (x === "-C") k += 1;
            continue;
          }
          if (isPython) {
            if (x !== "-m" && /^-[A-Za-z]*[ceEprM]/.test(x)) { inline = true; break; }
            const mm = /^-([A-Za-z]*?)m(.*)$/s.exec(x);
            if (mm && !x.startsWith("--")) {
              if (!/^[bBdEhiIOPqRsSuvx]*$/.test(mm[1])) {
                inline = true;
                break;
              }
              // -m mod、-mmod，以及 python 无参选项簇里的 m：-Im pip、-sm http.server、-Rm timeit
              const modWord = mm[2] === "" ? argsW[k + 1] : a;
              const modName = mm[2] === "" ? argsW[k + 1]?.text : mm[2];
              script = modWord;
              const mn = (modName ?? "").toLowerCase();
              if (!modName || hasArgExpansion(modWord) || PYTHON_DANGER_MODS.has(mn) || [...PYTHON_DANGER_MODS].some((d) => mn.startsWith(d + "."))) {
                inline = true;
              } else if (mn === "venv") {
                const modNext = mm[2] === "" ? k + 2 : k + 1;
                let ddVenv = false;
                for (let j = modNext; j < argsW.length; j++) {
                  const vw = argsW[j];
                  if (!ddVenv && !vw.quoted && vw.text === "--") { ddVenv = true; continue; }
                  if (hasArgExpansion(vw)) { inline = true; break; }
                  if (!ddVenv && isFlag(vw)) {
                    if (/^--(prompt)$/.test(vw.text)) j += 1;
                    continue;
                  }
                  if (outsideFor(globTargetPrefix(vw) ?? "$", cwds)) why("python -m venv points outside the workspace");
                }
              }
              break;
            }
          } else {
            if (/^-[A-Za-z]*[ceEprmM]/.test(x)) { inline = true; break; }
          }
          if (/^-[WXQIC]$/.test(x)) {
            if (hasArgExpansion(argsW[k + 1])) { inline = true; break; }
            k += 1;
            continue;
          }
          if (x.startsWith("--")) {
            if (!x.includes("=") && !/^--(version|help|check|no-warnings|trace-warnings|no-deprecation|throw-deprecation|pending-deprecation|frozen-intrinsics|enable-source-maps|isolated|verbose|quiet)$/i.test(x)) {
              sawUnknownValOpt = true; // 如 node --title foo -e ...、--experimental-default-type module -e ...
            }
          } else if (!/^-[vVhBuSOqdbwTtR]+$/.test(x) && /^-[A-Za-z]$/.test(x)) {
            sawUnknownValOpt = true; // 未知单字母短选项可能消费下一个参数
          }
          continue;
        }
        if (sawUnknownValOpt) {
          sawUnknownValOpt = false;
          continue;
        }
        if (isStdinScript(a)) {
          inline = true;
          break;
        }
        script = a;
        break;
      }
      if (isAwk && awkProgs.length > 0) script = awkProgs[0];
      if (isAwk && !inline && awkProgs.length > 0) {
        const external = lc !== "awk"; // gawk / mawk / nawk 可能是外部程序，词法细节不保证与 flash-sh 一致
        for (const pw of awkProgs) {
          const prog = pw.text;
          const stripped = awkStripLiterals(prog);
          if (stripped === undefined || external) { if (AWK_DANGER.test(prog) || AWK_DANGER.test(stripped ?? "")) inline = true; }
          else if (AWK_DANGER.test(stripped)) inline = true;
        }
      }
      const onlyInfo = args.length > 0 && args.every((a) => /^(--?version|-V|--help|-h|-v)$/.test(a));
      if (lc === "deno" && script && /^(eval|repl|x|run|install|task|compile|bundle|jupyter|serve)$/.test(script.text)) inline = true;
      if (lc === "bun" && script && /^(eval|repl|x)$/.test(script.text)) inline = true;
      if (inline) why(lc + " with inline code / preloaded modules");
      else if (script === undefined && !onlyInfo) why(lc + " reads its program from stdin or a hidden source");
    }
    if (/^(rm|del|erase|rd|rmdir)$/.test(lc) || names.includes("rm")) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      if (args.some((a) => /^-[a-zA-Z]*[rRf]/.test(a) || /^--(recursive|force|no-preserve-root)/.test(a) || /^\/[sSqQ]$/.test(a))) why("recursive/forced delete (" + lc + " " + args.filter((a) => a.startsWith("-") || a.startsWith("/")).join(" ") + ")");
    }
    if (lc === "find") {
      if (argsW.some(hasArgExpansion)) why("find arguments use shell expansion");
      if (args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(a))) why("find -delete/-exec/-fprint");
    }
    if (lc === "sed") {
      if (argsW.some(hasArgExpansion)) why("sed arguments use shell expansion");
      if (args.some((a) => /^-[a-hj-zA-Z]*f/.test(a) || a.startsWith("--file"))) why("sed program from a file");
      const scripts = [];
      for (let k = 0; k < argsW.length; k++) {
        const ak = args[k];
        if (!argsW[k].quoted && ak === "--") break;
        // -i 后的剩余字符都是备份后缀（如 -iex），绝不是 -e x；只在 i 之前出现 e 才按 -e 解析
        if (/^-[a-hj-zA-Z]*e$/.test(ak) || ak === "--expression") { if (argsW[k + 1]) scripts.push(args[k + 1]); k += 1; }
        else if (/^-[a-hj-zA-Z]*e(.+)$/.test(ak)) scripts.push(ak.replace(/^-[a-hj-zA-Z]*e/, ""));
        else if (ak.startsWith("--expression=")) scripts.push(ak.slice(13));
      }
      if (scripts.length === 0 && positional[0]) scripts.push(positional[0].text);
      if (scripts.some((p) => sedScriptDangerous(p) || SED_LEGACY_DANGER.test(p))) why("sed program can run commands or write files (e/w)");
    }
    if (lc === "git") {
      if (argsW.some(hasArgExpansion)) why("git arguments use shell expansion");
      // git 的全局选项：-C <dir>、-c k=v、--git-dir/--work-tree/--exec-path/--attr-source …；未知全局选项一律 fail-closed
      const GIT_GLOBAL_NOARG = /^(-p|--paginate|-P|--no-pager|--no-replace-objects|--bare|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-lazy-fetch|--no-advice|-v|--version|-h|--help|--html-path|--man-path|--info-path)$/;
      let k = 0;
      const dirs = [];
      while (k < args.length) {
        const a = args[k];
        // [audit4 C1] -C / --git-dir / --work-tree / --bare / --namespace / --super-prefix / --attr-source / --exec-path：
        // 换了仓库、工作树或帮助程序目录（那个仓库的 config 可配 core.fsmonitor、alias、hooks）→ 每次都问，不借用 cmd:git 的记忆
        if (a === "-C") { why("git -C runs git in another directory (its repository config/hooks may run commands)"); dirs.push(argsW[k + 1]); k += 2; continue; }
        if (/^-C(.+)$/.test(a)) { why("git -C runs git in another directory (its repository config/hooks may run commands)"); dirs.push(valueWord(a.slice(2))); k += 1; continue; }
        if (a === "--bare") { why("git --bare treats the current directory as a repository (its config/hooks may run commands)"); k += 1; continue; }
        if (a === "-c" || /^-c.+/.test(a) || a === "--config-env" || a.startsWith("--config-env=")) {
          why("git -c / --config-env can make git run arbitrary commands");
          k += (a === "-c" || a === "--config-env") ? 2 : 1;
          continue;
        }
        const m = /^--(git-dir|work-tree|exec-path|namespace|super-prefix|attr-source)(=(.*))?$/.exec(a);
        if (m) {
          const val = m[2] !== undefined ? valueWord(m[3]) : argsW[k + 1];
          if (m[1] === "exec-path") why("git --exec-path runs helpers from another directory");
          else why("git --" + m[1] + " selects another repository or work tree (its config/hooks may run commands)");
          if (m[1] === "git-dir" || m[1] === "work-tree") dirs.push(val);
          k += m[2] !== undefined || m[1] === "exec-path" ? 1 : 2;
          continue;
        }
        if (a.startsWith("-")) {
          if (!GIT_GLOBAL_NOARG.test(a)) why("git unknown global option " + a);
          k += 1;
          continue;
        }
        break;
      }
      for (const d of dirs) {
        if (d === undefined || outsideFor(globTargetPrefix(d) ?? "$", cwds)) why("git operates on a directory outside the workspace");
      }
      // [audit4 C1] 同一条命令里 cd 过再跑 git：新目录可能是另一个（裸）仓库 → 每次都问
      if (cwds.some((d) => d !== ctx.cwd)) why("git runs after cd: the new directory may be another repository (its config/hooks may run commands)");
      const sub = args[k];
      // [audit5 C10] git 记忆改为白名单：只有明确只读的子命令（及只读用法，如 branch/tag 只列、stash list、worktree list）共用 cmd:git；
      // 其余已知子命令按「git 子命令」分别记忆（sub:git commit ≠ sub:git checkout）；能改 hook / config / refs 而导致执行的每次都问；
      // 不认识的子命令（含 git co 这类别名、PATH 里的 git-<name> 外部程序）每次都问。
      const ro = gitReadOnlyUse(sub, argsW.slice(k + 1));
      // [lfs] git lfs：认识的子命令按 sub:git lfs <子命令> 分别记忆（pull / push / fetch / checkout / ls-files / status / track …，互不借用）；
      // 改 hook / config 或重写历史的（install / uninstall / update / migrate）和不认识的 lfs 子命令每次都问。git-lfs 是 PATH 里的外部程序，
      // 全局选项（-c / --git-dir / -C …）与 cd 之后的规则在上面已经照旧判过。
      if (sub === "lfs") {
        const lw = argsW.slice(k + 1);
        const ls = lw[0] && !isFlag(lw[0]) ? lw[0].text : undefined;
        if (ls !== undefined && GIT_LFS_ALWAYS.has(ls)) why("git lfs " + ls + " changes hooks / git config or rewrites history");
        else if (ls === undefined || !GIT_LFS_MEMO.has(ls)) why(lw[0] ? "git lfs " + lw[0].text + ": unknown git-lfs subcommand" : "git lfs without a subcommand");
        else {
          const la = lw.slice(1);
          // fetch / pull / push 的第一个位置参数是远程：写成 URL 或路径时与 git fetch 一样每次问（地址本身就能带出数据）
          if (/^(fetch|pull|push)$/.test(ls)) {
            const LFS_VAL = /^(-I|--include|-X|--exclude)$/;
            let repoArg;
            for (let m = 0; m < la.length; m++) {
              const sw = la[m];
              if (!sw.quoted && sw.text === "--") { repoArg = la[m + 1]; break; }
              if (isFlag(sw)) { if (!sw.text.includes("=") && LFS_VAL.test(sw.text)) m += 1; continue; }
              repoArg = sw;
              break;
            }
            if (repoArg !== undefined && (hasArgExpansion(repoArg) || /:\/\/|^[^\s\/:]+@[^\s:]+:|^[A-Za-z0-9._-]{2,}:|^[.\/\\~]|^[A-Za-z]:[\\/]|[\\/]/.test(repoArg.text) || /^ext::/i.test(repoArg.text))) {
              why("git lfs " + ls + " contacts a URL or path given on the command line (like curl)");
            }
          }
          // lock / unlock / locks 的 -r / --remote 指定远程：写成 URL 或路径时同样每次问
          if (/^(lock|unlock|locks)$/.test(ls)) {
            for (let m = 0; m < la.length; m++) {
              const t = la[m].text;
              if (!la[m].quoted && t === "--") break;
              let v;
              if (t === "-r" || t === "--remote") { v = la[m + 1]; m += 1; if (v === undefined) { why("git lfs " + ls + " " + t + " without a value"); continue; } }
              else if (t.startsWith("--remote=")) v = valueWord(t.slice(9));
              else if (/^-r.+/.test(t)) v = valueWord(t.slice(2));
              if (v !== undefined && (hasArgExpansion(v) || /:\/\/|^[^\s\/:]+@[^\s:]+:|^[A-Za-z0-9._-]{2,}:|^[.\/\\~]|^[A-Za-z]:[\\/]|[\\/]/.test(v.text) || /^ext::/i.test(v.text))) why("git lfs " + ls + " contacts a URL or path given on the command line (like curl)");
            }
          }
          // git lfs checkout --to <路径>：把对象写到任意路径 → 当写目标查
          if (ls === "checkout") {
            for (let m = 0; m < la.length; m++) {
              const t = la[m].text;
              if (!la[m].quoted && t === "--") break;
              if (t === "--to") { if (la[m + 1]) { addTarget(la[m + 1]); addWrite(); } else why("git lfs checkout --to without target"); m += 1; }
              else if (t.startsWith("--to=")) { addTargetText(t.slice(5)); addWrite(); }
            }
          }
        }
        if (!hadHead) heads.delete(head);
        subHeads.add(head + " lfs " + (ls ?? ""));
      } else if (sub !== undefined && !ro) {
        if (!GIT_KNOWN_SUBS.has(sub)) why("git " + sub + ": unknown subcommand (may be an alias or an external git-" + sub + " program)");
        const always = gitAlwaysAsk(sub, argsW.slice(k + 1));
        if (always) why("git " + sub + " " + always);
        if (!hadHead) heads.delete(head);
        subHeads.add(head + " " + sub);
      }
      const subArgsW = argsW.slice(k + 1);
      const rest = args.slice(k + 1);
      // [main 审计] git mv 与 mv 一样：源和目标都按写目标查（git mv p.json package.json、git mv x .husky 原来按子命令记忆、沙箱路线也不问）。
      // 不加 > 特征（记忆键不变）：普通路径照旧按 sub:git mv 记忆，只有敏感路径 / 工作区外 / 看不出的目标才每次问
      if (sub === "mv") {
        let dd = false;
        for (const w of subArgsW) {
          if (!dd && !w.quoted && w.text === "--") { dd = true; continue; }
          if (!dd && isFlag(w)) continue;
          addTarget(w);
        }
      }
      const has = (re) => rest.some((a) => re.test(a));
      const danger =
        sub === "push" || sub === "clean" || sub === "filter-branch" || sub === "filter-repo" || sub === "send-email" ||
        sub === "daemon" || sub === "instaweb" || sub === "credential" || sub === "restore" || sub === "prune" ||
        sub === "difftool" || sub === "mergetool" || sub === "shell" ||
        (sub === "reset" && has(/^--(hard|merge|keep)$/)) ||
        (sub === "checkout" && has(/^(--|\.|-f|--force|-B|--ours|--theirs|-p|--patch)$/)) ||
        (sub === "switch" && has(/^(-f|--force|--discard-changes|-C|--force-create)$/)) ||
        (sub === "stash" && has(/^(drop|clear)$/)) ||
        (sub === "branch" && has(/^(-[a-zA-Z]*[dDMf]|--delete|--force|--move)$/)) ||
        (sub === "tag" && has(/^(-[a-zA-Z]*[df]|--delete|--force)$/)) ||
        (sub === "rm" && has(/^(-[a-zA-Z]*[rf]|--force)$/)) ||
        (sub === "submodule" && has(/^(foreach|deinit)$/)) ||
        (sub === "rebase" && has(/^(-x|--exec(=.*)?|-[a-zA-Z]*x)$/)) ||
        (sub === "bisect" && has(/^run$/)) ||
        (sub === "config" && !has(/^(--get|--get-all|--get-regexp|--list|-l|--show-origin|--show-scope|--name-only|--get-urlmatch)$/)) ||
        (sub === "update-ref" && has(/^(-d|--stdin)$/)) ||
        (sub === "reflog" && has(/^(expire|delete)$/)) ||
        (sub === "gc" && has(/^--prune/)) ||
        (sub === "worktree" && has(/^(add|remove|prune|move)$/)) ||
        (sub === "remote" && has(/^(add|set-url|remove|rm|rename)$/)) ||
        (sub === "apply" && has(/^(--unsafe-paths|--directory(=.*)?)$/)) ||
        (sub === "am" && has(/^--directory(=.*)?$/)) || // git am --directory 透传给 git apply：补丁里的路径接到这个目录下
        (sub === "grep" && has(/^(-[a-zA-Z]*O|--open-files-in-pager(=|$))/)) ||
        ((sub === "diff" || sub === "log" || sub === "show") && has(/^--ext-diff$/));
      if (danger) why("git " + sub + " (destructive, remote or runs other programs)");
      // [audit4 C8] 外连：clone 总要从命令行给的地址取；fetch / pull / ls-remote 第一个位置参数是 URL 或路径时，地址本身就能带出数据
      // → 与 curl / wget 一样每次都问；fetch / ls-remote 按已配置的远程名时单独按子命令记忆（不借用 git status 的批准）
      if (sub === "clone") why("git clone contacts a repository given on the command line (like curl)");
      // [ebf2798 审计 P2-1] submodule add / set-url 与 clone 一样从命令行给的地址取，还写 .gitmodules：以前按 sub:git submodule 记忆，
      // 批准过一次 `git submodule update --init` 后就不再问
      if (sub === "submodule" && /^(add|set-url)$/.test(subArgsW.find((x) => !isFlag(x))?.text ?? "")) why("git submodule add / set-url contacts a repository given on the command line (like git clone) and writes .gitmodules");
      if (sub === "archive" && has(/^--remote(=.*)?$/)) why("git archive --remote contacts a repository given on the command line (like curl)");
      if (sub === "fetch" || sub === "pull" || sub === "ls-remote") {
        const FETCH_VAL = /^(--depth|--deepen|--shallow-since|--shallow-exclude|-j|--jobs|--refmap|-o|--server-option|--negotiation-tip|--recurse-submodules-default|--submodule-prefix|--filter|-s|--strategy|-X|--strategy-option|--sort)$/;
        let repoArg;
        for (let m = 0; m < subArgsW.length; m++) {
          const sw = subArgsW[m];
          if (!sw.quoted && sw.text === "--") { repoArg = subArgsW[m + 1]; break; }
          if (isFlag(sw)) { if (!sw.text.includes("=") && FETCH_VAL.test(sw.text)) m += 1; continue; }
          repoArg = sw;
          break;
        }
        if (repoArg !== undefined && (hasArgExpansion(repoArg) || /:\/\/|^[^\s\/:]+@[^\s:]+:|^[A-Za-z0-9._-]{2,}:|^[.\/\\~]|^[A-Za-z]:[\\/]|[\\/]/.test(repoArg.text) || /^ext::/i.test(repoArg.text))) {
          why("git " + sub + " contacts a URL or path given on the command line (like curl)");
        }
        if (sub !== "pull") { if (!hadHead) heads.delete(head); subHeads.add(head + " " + sub); }
      }
      const remoteish = /^(clone|fetch|pull|ls-remote|archive|submodule)$/.test(sub ?? "");
      if (has(/^--(upload-pack|receive-pack)(=.*)?$/) || (remoteish && has(/^-u(?![-])|^--exec(=.*)?$/)) || ((sub === "clone" || sub === "init") && has(/^-c(?![-])|^--(config|template)(=.*)?$/)) || rest.some((a) => /^ext::/i.test(a))) why("git option that runs other programs or loads foreign config");
      // 任意 git 子命令都检查 --output（log / show / diff / diff-tree / archive 等共享 diff_opt_parse）；特定子命令补查 -o / --output-directory / --prefix
      for (let m = 0; m < subArgsW.length; m++) {
        const sa = subArgsW[m].text;
        if (!subArgsW[m].quoted && sa === "--") break;
        if (sa === "--output" || (sub === "archive" && sa === "-o") || (sub === "format-patch" && (sa === "-o" || sa === "--output-directory")) || (sub === "checkout-index" && sa === "--prefix")) {
          if (subArgsW[m + 1]) { addTarget(subArgsW[m + 1]); addWrite(); } else why("git " + sub + " output option without target");
          m += 1;
        } else if (sa.startsWith("--output=")) { addTargetText(sa.slice(9)); addWrite(); }
        else if ((sub === "archive" || sub === "format-patch") && /^-o(.+)$/.test(sa)) { addTargetText(sa.slice(2)); addWrite(); }
        else if (sub === "format-patch" && sa.startsWith("--output-directory=")) { addTargetText(sa.slice(19)); addWrite(); }
        else if (sub === "checkout-index" && sa.startsWith("--prefix=")) { addTargetText(sa.slice(9)); addWrite(); }
      }
      if (sub === "format-patch" && !has(/^--stdout$/)) { addWrite(); addTargetText("."); }
      if (sub === "bundle" && rest[0] === "create") {
        const bTarget = subArgsW.slice(1).find((sa) => !isFlag(sa));
        addWrite();
        if (bTarget) addTarget(bTarget); else why("git bundle create without target");
      }
      if (sub === "clone" || sub === "init") {
        const pos = [];
        const CLONE_VAL_OPTS = /^(-b|--branch|-o|--origin|-j|--jobs|--depth|--shallow-since|--shallow-exclude|--reference|--reference-if-able|--separate-git-dir|--filter|--server-option|-u|--upload-pack|-c|--config|--template|--initial-branch|--object-format)$/;
        let dd = false;
        for (let m = 0; m < subArgsW.length; m++) {
          const sa = subArgsW[m];
          if (!dd && !sa.quoted && sa.text === "--") { dd = true; continue; }
          if (!dd && isFlag(sa)) {
            if (sa.text === "--separate-git-dir") {
              addWrite();
              if (subArgsW[m + 1]) addTarget(subArgsW[m + 1]); else why("git --separate-git-dir without target");
              m += 1;
              continue;
            }
            if (sa.text.startsWith("--separate-git-dir=")) {
              addWrite();
              addTargetText(sa.text.slice(19));
              continue;
            }
            if (CLONE_VAL_OPTS.test(sa.text)) m += 1;
            continue;
          }
          pos.push(sa);
        }
        const target = sub === "clone" ? (pos.length >= 2 ? pos[pos.length - 1] : undefined) : pos[0];
        if (target) { addWrite(); addTarget(target); }
        else if (sub === "clone") { addWrite(); addTargetText("."); why("git clone fetches from a remote and writes into the workspace"); }
      }
    }
    // make / npm / pnpm / yarn / cargo / cmake / go 换目录或换入口文件
    const DIR_OPTS = {
      make: { split: /^(-C|--directory|-f|--file|--makefile)(=(.*))?$/, attach: /^(-[Cf])(.+)$/ },
      npm: { split: /^(--prefix|-C|--dir|--cwd)(=(.*))?$/, attach: /^(-C)(.+)$/ },
      cargo: { split: /^(--manifest-path|-C)(=(.*))?$/, attach: /^(-C)(.+)$/ },
      cmake: { split: /^(-B|-S|-C)(=(.*))?$/, attach: /^(-[BSC])(.+)$/ },
      go: { split: /^(-C)(=(.*))?$/, attach: /^(-C)(.+)$/ },
    };
    const family = /^(make|gmake|mingw32-make|nmake)$/.test(lc) ? "make" : /^(npm|pnpm|yarn|bun)$/.test(lc) ? "npm" : /^(cargo|cmake|go)$/.test(lc) ? lc : undefined;
    if (family !== undefined) {
      for (let k = 0; k < argsW.length; k++) {
        if (!argsW[k].quoted && args[k] === "--") break;
        if (hasArgExpansion(argsW[k])) why(lc + " arguments use shell expansion");
        const m = DIR_OPTS[family].split.exec(args[k]);
        if (m) {
          const val = m[2] !== undefined ? valueWord(m[3]) : argsW[k + 1];
          if (val === undefined || outsideFor(globTargetPrefix(val) ?? "$", cwds)) why(lc + " " + m[1] + " points outside the workspace");
          continue;
        }
        const ma = DIR_OPTS[family].attach.exec(args[k]);
        if (ma) {
          const val = valueWord(ma[2]);
          if (outsideFor(globTargetPrefix(val) ?? "$", cwds)) why(lc + " " + ma[1] + " points outside the workspace");
        }
      }
      if (family === "make" && args.some((a) => /^(-E|--eval)(=.*)?$/.test(a) || /\$\(\s*shell\b/i.test(a) || /^SHELL\s*=/i.test(a))) why(lc + " runs arbitrary makefile or shell code");
      if (family === "cmake" && args.some((a) => /^-[EP](.+)?$/.test(a))) why("cmake -E/-P executes arbitrary commands or scripts");
      const p0 = positional[0] ? positional[0].text : "";
      if (family === "go") {
        if (/^(run|generate|install|tool)$/.test(p0)) why("go " + p0 + " executes code or installs binaries");
        for (let k = 0; k < argsW.length; k++) {
          if (!argsW[k].quoted && args[k] === "--") break;
          if (args[k] === "-o") { if (argsW[k + 1]) addTarget(argsW[k + 1]); else why("go -o without target"); addWrite(); k += 1; }
          else if (/^-o=(.+)$/.test(args[k])) { addTargetText(args[k].slice(3)); addWrite(); }
          else if (/^-o(.+)$/.test(args[k])) { addTargetText(args[k].slice(2)); addWrite(); }
        }
      }
      if (family === "npm" && (args.some((a) => a === "-g" || a === "--global" || /^--location=global$/i.test(a)) || (lc === "yarn" && p0 === "global"))) why(lc + " global install modifies outside the workspace");
      if ((lc === "npm" && /^(exec|x)$/.test(p0)) || ((lc === "pnpm" || lc === "yarn") && p0 === "dlx") || (lc === "bun" && p0 === "x")) why(lc + " " + p0 + " downloads and runs a package");
    }
    // 写文件参数
    const pushPositional = (list) => { for (const a of list) addTarget(a); if (list.length > 0) addWrite(); };
    const collectPosSkipping = (valFlagRe) => {
      const out = [];
      let dd = false;
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        if (!dd && !aw.quoted && aw.text === "--") { dd = true; continue; }
        if (!dd && isFlag(aw)) {
          if (!aw.text.includes("=") && valFlagRe.test(aw.text)) k += 1;
          continue;
        }
        out.push(aw);
      }
      return out;
    };
    // [audit4 C3/C5] cp / install / mv 的 -t DIR、-tDIR、--target-directory[=]DIR：写的是 DIR 和「DIR/每个源的最后一级」；
    // -T / --no-target-directory：cp -rT src dest 把 src 的内容铺进 dest，写到哪些名字看不到。
    const SHORT_VAL = { cp: "S", install: "gmoS", mv: "S" };
    const LONG_VAL = /^--(suffix|mode|owner|group|strip-program|context)$/;
    const parseTargetDir = () => {
      let dir; let noTarget = false; let recursive = false; let dd = false;
      const pos = [];
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = aw.text;
        if (!dd && !aw.quoted && a === "--") { dd = true; continue; }
        if (!dd && isFlag(aw)) {
          if (a === "--no-target-directory") noTarget = true;
          else if (/^--(recursive|archive)$/.test(a)) recursive = true;
          else if (a.startsWith("--target-directory=")) dir = valueWord(a.slice(19));
          else if (a === "--target-directory") { dir = argsW[k + 1] ?? null; k += 1; }
          else if (a.startsWith("--")) { if (!a.includes("=") && LONG_VAL.test(a)) k += 1; }
          else {
            for (let j = 1; j < a.length; j++) {
              const ch = a[j];
              if (ch === "T") noTarget = true;
              else if (ch === "r" || ch === "R" || ch === "a") recursive = true;
              else if (ch === "t") { const r = a.slice(j + 1); if (r) dir = valueWord(r); else { dir = argsW[k + 1] ?? null; k += 1; } break; }
              else if ((SHORT_VAL[lc] ?? "").includes(ch)) { if (!a.slice(j + 1)) k += 1; break; }
            }
          }
          continue;
        }
        pos.push(aw);
      }
      return { dir, noTarget, recursive, pos };
    };
    const addIntoDir = (dirW, srcs) => {
      addTarget(dirW);
      for (const src of srcs) {
        const base = String(src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
        if (base === "." || base === ".." || base === "") { why(lc + " copies directory contents whose names are not visible on the command line"); continue; }
        const bareBase = String(src.bare ?? src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
        addTarget({ text: String(dirW.text).replace(/[\\/]+$/, "") + "/" + base, bare: String(dirW.bare ?? dirW.text).replace(/[\\/]+$/, "") + "/" + bareBase, dollar: Boolean(dirW.dollar || src.dollar), quoted: false });
      }
    };
    if (is(WRITE_ALL_ARGS)) {
      pushPositional(positional); // mv 的源也会被删掉，所以 mv 的每个参数都算写
      if (lc === "mv") {
        const td = parseTargetDir();
        if (td.dir === null) why("mv -t without a directory");
        else if (td.dir !== undefined) { addIntoDir(td.dir, td.pos); addWrite(); }
      }
    } else if (is(WRITE_LAST_ARG)) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      let installDirMode = false;
      for (let k = 0; k < argsW.length; k++) {
        const a = args[k];
        if (!argsW[k].quoted && a === "--") break;
        if (!isFlag(argsW[k])) continue;
        if (lc === "install" && (/^-[a-zA-Z]*[dD]/.test(a) || a === "--directory")) installDirMode = true;
      }
      // [audit5 C9] cp -l/--link（硬链接）、-s/--symbolic-link：目标和源是同一份数据，之后写目标就是写源 → 源也按写目标查
      if (lc === "cp" && args.some((a, k) => isFlag(argsW[k]) && (/^-[a-zA-Z]*[ls]/.test(a) && !a.startsWith("--") || /^--(link|symbolic-link)$/.test(a)))) {
        pushPositional(positional);
        addWrite();
      }
      const td = parseTargetDir();
      if (td.noTarget && td.recursive) why(lc + " -T copies a directory's contents whose names are not visible on the command line");
      if (td.dir === null) why(lc + " -t / --target-directory without a directory");
      if (td.dir !== undefined && td.dir !== null) {
        addIntoDir(td.dir, td.pos);
        addWrite();
      } else if (td.dir === null) {
        addWrite();
      } else if (installDirMode) {
        const instPos = collectPosSkipping(/^(-[gomtSZ]|--(group|owner|mode|suffix|backup))$/);
        pushPositional(instPos);
      } else if (positional.length > 0) {
        const dest = positional[positional.length - 1];
        if (expansionOf(dest).includes("glob")) why(lc + " destination uses glob expansion");
        pushPositional([dest]);
        // [audit2] cp 到目录时真正写的是 dest/源的名字（cp -a src/.husky .、cp -r payload/. .）：按源的最后一级补一个写目标；
        // 源以 /. 结尾或带通配时写到哪些名字看不到 → 每次都问
        if (positional.length >= 2) {
          for (const src of positional.slice(0, -1)) {
            const base = String(src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
            if (base === "." || base === "..") { why(lc + " copies directory contents whose names are not visible on the command line"); continue; }
            const t = String(dest.text).replace(/[\\/]+$/, "") + "/" + base;
            const bareBase = String(src.bare ?? src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
            addTarget({ text: t, bare: String(dest.bare ?? dest.text).replace(/[\\/]+$/, "") + "/" + bareBase, dollar: false, quoted: false }); // 通配源：按模式可能匹配的名字查（execWriteTarget 的通配分支）
          }
        }
      }
    } else if (lc === "sed" && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"))) {
      const hasScriptFlag = args.some((a) => /^-[a-hj-zA-Z]*[ef]/.test(a) || a.startsWith("--expression") || a.startsWith("--file"));
      pushPositional(hasScriptFlag ? positional : positional.slice(1));
      addWrite();
    } else if (lc === "sort" || lc === "shuf") {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      for (let k = 0; k < argsW.length; k++) {
        const a = args[k];
        if (!argsW[k].quoted && a === "--") break;
        if (lc === "sort" && (a === "--compress-program" || a.startsWith("--compress-program="))) why("sort --compress-program runs an arbitrary command");
        if (a === "--output") { if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why(lc + " --output without a target"); addWrite(); }
        else if (a.startsWith("--output=")) { addTargetText(a.slice(9)); addWrite(); }
        else if (!a.startsWith("--")) {
          const om = /^-[a-zA-Z]*o(.*)$/.exec(a);
          if (om) {
            if (om[1]) addTargetText(om[1]);
            else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; }
            else why(lc + " -o without a target");
            addWrite();
          }
        }
      }
    } else if (OUTPUT_FLAG_HEADS.has(lc) && hasOutputFlag(args)) {
      // [#72] 与 sort -o 相同：输出文件当写入目标（查敏感路径 / 工作区外），并带上写文件特征
      for (let k = 0; k < argsW.length; k++) {
        if (args[k] === "--") break;
        const of = outputFlagOf(args[k]);
        if (!of) continue;
        if (of.inline) addTargetText(of.value);
        else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; }
        else why(lc + " output option without a target");
        addWrite();
      }
    } else if (lc === "uniq") {
      if (argsW.some(hasArgExpansion)) why("uniq arguments use shell expansion");
      const uPos = collectPosSkipping(/^(-[fsw]|--(skip-fields|skip-chars|check-chars))$/);
      if (uPos.length >= 2) pushPositional(uPos.slice(1));
    } else if (lc === "split") {
      if (argsW.some(hasArgExpansion)) why("split arguments use shell expansion");
      if (args.some((a) => a === "--filter" || a.startsWith("--filter="))) why("split --filter runs a shell command");
      const sPos = collectPosSkipping(/^(-[abClnt]|--(suffix-length|bytes|line-bytes|lines|number|separator|additional-suffix|filter))$/);
      if (sPos.length >= 2) pushPositional(sPos.slice(1));
      else { addTargetText("."); addWrite(); }
    } else if (lc === "mktemp") {
      if (argsW.some(hasArgExpansion)) why("mktemp arguments use shell expansion");
      for (let k = 0; k < argsW.length; k++) {
        if (!argsW[k].quoted && args[k] === "--") break;
        if (args[k] === "-p" || args[k] === "--tmpdir") { if (argsW[k + 1]) addTarget(argsW[k + 1]); else why("mktemp -p without a directory"); k += 1; }
        else if (/^-p(.+)$/.test(args[k])) addTargetText(args[k].slice(2));
        else if (args[k].startsWith("--tmpdir=")) addTargetText(args[k].slice(9));
      }
      const mkPos = collectPosSkipping(/^(-p|--tmpdir|--suffix)$/);
      for (const mp of mkPos) addTarget(mp);
      addWrite();
    } else if (lc === "tar" || lc === "bsdtar" || lc === "gtar") {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      let dirSet = false;
      let creating = false;
      let archiveFile;
      let startIdx = 0;
      if (argsW[0] && !isFlag(argsW[0]) && /^[a-zA-Z]+$/.test(args[0])) {
        // 旧式无短横选项簇（如 tar xCf /outside a.tar、tar cf out.tar .）：带参选项按顺序消费后续参数
        const cluster = args[0];
        startIdx = 1;
        if (/[PIF]/.test(cluster)) why("tar option that writes through absolute paths or runs commands");
        if (/[cru]/.test(cluster)) creating = true;
        let argPos = 1;
        for (const ch of cluster) {
          if (ch === "C") {
            dirSet = true;
            if (argsW[argPos]) addTarget(argsW[argPos]); else why("tar -C without a directory");
            argPos += 1;
          } else if (ch === "f") {
            archiveFile = argsW[argPos];
            argPos += 1;
          } else if ("bTXsLVgG".includes(ch)) {
            argPos += 1;
          }
        }
      }
      for (let k = startIdx; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = aw.text;
        if (!aw.quoted && a === "--") break;
        if (!isFlag(aw)) continue;
        if (a.startsWith("--")) {
          if (/^--(absolute-names|overwrite|unlink-first|to-command|use-compress-program|checkpoint-action|rsh-command|rmt-command|info-script|new-volume-script)(=.*)?$/.test(a)) {
            why("tar option that writes through absolute paths or runs commands");
          } else if (a === "--directory") {
            dirSet = true;
            if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why("tar --directory without a directory");
          } else if (a.startsWith("--directory=")) {
            dirSet = true;
            addTargetText(a.slice(12));
          } else if (a === "--file") {
            archiveFile = argsW[k + 1];
            k += 1;
          } else if (a.startsWith("--file=")) {
            archiveFile = valueWord(a.slice(7));
          } else if (/^--(create|append|update)$/.test(a)) {
            creating = true;
          }
          continue;
        }
        // 短选项簇（如 -xPf、-xCf /outside、-xC/outside、-cf/etc/x、-I cmd）
        for (let j = 1; j < a.length; j++) {
          const ch = a[j];
          if (ch === "P" || ch === "I" || ch === "F") {
            why("tar option that writes through absolute paths or runs commands");
            break;
          }
          if (ch === "c" || ch === "r" || ch === "u") creating = true;
          else if (ch === "C") {
            dirSet = true;
            const restC = a.slice(j + 1);
            if (restC) {
              addTargetText(restC);
              // 兼容部分实现把 -xCf /outside 视为 -x -C /outside -f：若残余是短选项字母，顺带检查下一个参数
              if (/^[a-zA-Z]+$/.test(restC) && argsW[k + 1]) addTarget(argsW[k + 1]);
            } else if (argsW[k + 1]) {
              addTarget(argsW[k + 1]);
              k += 1;
            } else {
              why("tar -C without a directory");
            }
            break;
          } else if (ch === "f") {
            const restF = a.slice(j + 1);
            if (restF) archiveFile = valueWord(restF);
            else { archiveFile = argsW[k + 1]; k += 1; }
            break;
          }
        }
      }
      if (creating) {
        if (archiveFile) addTarget(archiveFile);
      } else {
        if (!dirSet) addTargetText(".");
        // [audit2] 解包写到哪些路径由归档内容决定（可含 .git/hooks、package.json、.husky…），命令行上看不到 → 每次都问（-t/--list 只列目录除外）
        // [audit4 C11] 只列目录：有 t / --list，并且任何选项簇（或旧式第一个参数）里都没有 x / --extract / --get
        // （之前按所有参数找 t，tar -x -f p.tar test 里的成员名 test 会被当成 -t）
        const optLike = (a, idx) => (a.startsWith("-") && !a.startsWith("--")) || (idx === 0 && startIdx === 1);
        const listing = args.some((a, idx) => a === "--list" || (optLike(a, idx) && /^-?[A-Za-z]+$/.test(a) && /t/.test(a.replace(/^-/, ""))))
          && !args.some((a, idx) => /^--(extract|get|delete|append|update|catenate|concatenate|diff|compare)$/.test(a) || (optLike(a, idx) && /^-?[A-Za-z]+$/.test(a) && /x/.test(a.replace(/^-/, ""))));
        if (!listing) why(lc + " extracts an archive: member paths (e.g. .git/hooks, package.json) are not visible on the command line");
      }
      addWrite();
    } else if (lc === "unzip" || lc === "7z" || lc === "7za" || lc === "7zz" || lc === "7zr") {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      for (let k = 0; k < args.length; k++) {
        if (args[k] === "-d") { if (argsW[k + 1]) addTarget(argsW[k + 1]); else why(lc + " -d without a directory"); }
        else if (/^-d(.+)$/.test(args[k])) addTargetText(args[k].slice(2));
        else if (/^-o./.test(args[k])) addTargetText(args[k].slice(2));
      }
      // [audit4 C2] unzip 只有「全部选项都是列目录 / 输出到屏幕类（-l -v -t -z -Z -p -c -q），且至少有一个」才算不解包；
      // 归档名后面的参数也算（unzip -o p.zip -x -l：-x 后面的 -l 是排除名单，不是列目录）。
      // 7z：只有 l / t / h / i / b 不写盘；a / u / d / rn 改写归档；其余（e / x / 不认识）都当解包。
      const unzipListOnly = () => {
        const flags = argsW.filter((x) => isFlag(x)).map((x) => x.text);
        return flags.length > 0 && flags.every((f) => /^-[lvtzZpcq]+$/.test(f)) && flags.some((f) => /[lvtzZpc]/.test(f));
      };
      const sevenCmd = (positional[0]?.text ?? "").toLowerCase();
      if (lc !== "unzip" && positional.length >= 2 && /^(a|u|d|rn)$/.test(sevenCmd)) {
        addTarget(positional[1]);
      } else if (lc === "unzip" ? !unzipListOnly() : !/^(l|t|h|i|b)$/.test(sevenCmd)) {
        // [audit2] 解包：成员路径看不到 → 每次都问
        why(lc + " extracts an archive: member paths (e.g. .git/hooks, package.json) are not visible on the command line");
      }
      addWrite();
    } else if (UNPACKERS.has(lc)) {
      why(lc + " extracts an archive or decodes files: written paths are not visible on the command line");
      addWrite();
    } else if (lc === "ar") {
      if (argsW.some(hasArgExpansion)) why("ar arguments use shell expansion");
      const op = (args[0] ?? "").replace(/^-/, "");
      if (/x/.test(op)) why("ar x extracts members: written paths are not visible on the command line");
      else if (/[rqdmsu]/.test(op)) { if (positional[1]) addTarget(positional[1]); else why("ar without an archive"); addWrite(); }
    } else if (DECOMPRESSORS.has(lc)) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      if (args.some((a) => /^-[a-zA-Z0-9]*r/.test(a) || a === "--recursive")) why(lc + " -r works on a directory tree: written names are not visible on the command line");
      if (args.some((a) => /^-[a-zA-Z0-9]*S/.test(a) || /^--suffix/.test(a) || /^--output-dir/.test(a))) why(lc + " custom suffix / output directory: written names are not visible on the command line");
      for (let k = 0; k < argsW.length; k++) {
        if (!argsW[k].quoted && args[k] === "--") break;
        if (args[k].startsWith("--output=")) addTargetText(args[k].slice(9));
      }
      const toStdout = args.some((a) => /^-[a-zA-Z0-9]*c/.test(a) || a === "--stdout" || a === "--to-stdout");
      for (const pw of positional) {
        addTarget(pw);
        const out = String(pw.text).replace(/\.(t?gz|z|taz|t?zst|zstd|t?xz|t?lzma|tlz|t?bz2?|tbz2|lz4|t?lz|lzo|br)$/i, (m) => (/^\.t/i.test(m) && m.length > 3 ? ".tar" : ""));
        if (out !== pw.text && !toStdout) addTargetText(out);
      }
      addWrite();
    } else if (lc === "zip") {
      if (argsW.some(hasArgExpansion)) why("zip arguments use shell expansion");
      for (let k = 0; k < argsW.length; k++) {
        if (!argsW[k].quoted && args[k] === "--") break;
        if (args[k] === "-O" || args[k] === "--out" || args[k] === "-b") {
          if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why("zip " + args[k] + " without target");
          addWrite();
        } else if (args[k].startsWith("--out=")) { addTargetText(args[k].slice(6)); addWrite(); }
      }
      const zPos = collectPosSkipping(/^(-[btxiPnsO]|-tt|--out|--temp-path)$/);
      if (zPos[0]) pushPositional([zPos[0]]);
    } else if (lc === "cd" || lc === "pushd" || lc === "popd" || lc === "chdir") {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      // 改变之后各段的工作目录
      const dest = lc === "popd" ? undefined : positional[0];
      const destText = dest === undefined ? undefined : globTargetPrefix(dest);
      if (dest === undefined || destText === undefined || destText === "-") {
        cwds = [undefined];
        why(lc + " to a directory that cannot be determined");
      } else {
        const destAbs = plat === "win32" && isMsysDrive(destText) ? destText[1] + ":" + (destText.slice(2) || "\\") : destText;
        const next = cwds.map((d) => (d === undefined ? undefined : PP.resolve(d, destAbs)));
        if (next.some((d) => d === undefined || isOutsideWorkspace(d, { ...ctx, cwd: d }))) why(lc + " to a directory outside the workspace");
        cwds = [...new Set([...cwds, ...next])]; // cd 可能失败：之前的目录也还可能是当前目录
      }
    }
  }
  flushWrite();
  if (funcDef) why("defines a function");
  const outside = [];
  const execHits = [];
  // [sandbox] 写目标在命令行上定不下来（$ / ~ / 花括号展开、目录段通配、cd 到定不下来的目录之后）：沙箱模式下按「可能是敏感路径」每次问
  const opaqueWrites = [];
  for (const { w: tw, cwds: dirs } of writeTargets) {
    const text = globTargetPrefix(tw);
    if (text === undefined || dirs.some((d) => d === undefined)) opaqueWrites.push(tw.text);
    if (text === undefined || outsideFor(text, dirs)) outside.push(tw.text);
    // [ebf2798 审计 P1-1] cd 之后各段的工作目录是「可能的目录集合」（cd 可能失败，原目录也保留）。以前只要有一个候选目录让写目标落在
    // 工作区外，就整条按「写工作区外」处理、不再查敏感路径；沙箱路线又把「写工作区外」交给沙箱拦，于是
    // `cd src; echo x > ../package.json`（真正落点 = 工作区根的 package.json）一次都不问。现在对落在工作区内的那些候选目录照查敏感路径。
    const insideDirs = text === undefined ? [] : dirs.filter((d) => d !== undefined && !outsideFor(text, [d]));
    if (insideDirs.length > 0) {
      const hit = execWriteTarget(tw, insideDirs, ctx, plat);
      if (hit !== undefined) execHits.push(hit);
    }
  }
  // [P3] Windows 盘符相对路径（C:x 写到 C 盘的当前目录）与带上标数字的设备名（COM¹ / LPT² 被映射成 COM1 / LPT2）：每次都问
  for (const { w: tw } of writeTargets) {
    const t = String(tw.text ?? "");
    if (/^[A-Za-z]:(?![\\/])/.test(t) || /(^|[\\/])(com|lpt)[\u00b9\u00b2\u00b3](\.|$|[\\/])/i.test(t)) { why("writes to a drive-relative path or device name (" + t + ")"); break; }
  }
  if (execHits.length > 0) why("writes to a path other tools run as code or config (" + [...new Set(execHits)].slice(0, 3).join(", ") + ")");
  if (outside.length > 0) why("writes outside the workspace (" + outside.slice(0, 3).join(", ") + (outside.length > 3 ? ", …" : "") + ")");
  if (ctx.cwd !== undefined && ctx.workspace !== undefined && isOutsideWorkspace(ctx.cwd, { ...ctx, cwd: ctx.workspace })) why("working directory is outside the workspace");
  // 原文（含单引号内）有 $( / 反引号，且某个参数里有 ${name[...]} 数组下标展开：下标按算术求值，会执行存在变量里的命令替换
  // （x='a[$(rm x)]'; echo ${a[x]}）→ 每次都问
  if (STORED_SUBST.test(command) && tokens.some((t) => t.type === "word" && t.dollar && /\$\{[#!]?[A-Za-z_][A-Za-z0-9_]*\[/.test(t.raw ?? t.text))) why("array subscript may evaluate a command substitution stored in a variable");
  // [audit] ${!x} / ${!x[i]}：flash-sh 把 x 的值拼成 "${值}" 再整段解析执行（值里的 $(...) / 反引号会运行；
  // 值可来自 printf -v '\x24(...)'、for x in a}\$\(...\)、read、BASH_REMATCH…）。只放过 ${!prefix*} ${!prefix@} ${!arr[@]} ${!arr[*]}
  if (/\$\{!(?![A-Za-z_][A-Za-z0-9_]*(?:[*@]|\[[*@]\])\})/.test(String(command))) why("indirect expansion ${!name} re-parses a variable's value as shell code");
  // 原文（含单引号内）出现 $( 或反引号时不给："x='a[$(rm -rf ~)]'; (( x ))" 在 bash 里会执行 rm（数组下标求值）
  if (heads.size === 0 && sawArith && !STORED_SUBST.test(command)) heads.add("((");
  if (heads.size === 0 && subHeads.size === 0 && reasons.length === 0) why("no command recognised");
  const key = [...heads, ...subHeads].sort().join("+") + (features.size ? " [" + [...features].sort().join("") + "]" : "");
  const cacheable = reasons.length === 0;
  readOnly = wantReadOnly && readOnly && cacheable && heads.size > 0 && subHeads.size === 0 && !features.has(">") && !features.has("&");
  if (readOnly) for (const g of pendingGlobs) if (globHitsOutside(g.cw, g.text, g.dirs)) { readOnly = false; break; }
  // 记忆规则里的 > / & 绑定到命令头（>@echo、&@sleep）；| 仍是独立特征
  const headList = [...heads].sort();
  const allHeads = [...new Set([...headSeq, ...heads])].sort(); // 含按子命令记忆的 git 段的命令头（> / & 仍绑定到原样命令名）
  const bound = new Set();
  if (features.has(">")) for (const h of writeHeads.has("*") ? allHeads : [...writeHeads]) bound.add(">@" + h);
  if (features.has(">") && writeHeads.size === 0) for (const h of allHeads) bound.add(">@" + h); // 拿不准归属 → 全部命令头
  if (features.has("&")) for (const h of bgHeads.size === 0 || bgHeads.has("*") ? allHeads : [...bgHeads]) bound.add("&@" + h); // 拿不准 → 全部命令头
  return { key, heads: headList, subcommands: [...subHeads].sort(), features: [...features].sort(), boundFeatures: [...bound].sort(), cacheable, readOnly, reasons, execHits: [...new Set(execHits)], opaqueWrites };
}

// ── 会话级审批记忆 ─────────────────────────────────────────────────────────────────────────
const MAX_SESSIONS = 256;
const MAX_RULES_PER_SESSION = 256;

export class SessionApprovals {
  constructor() {
    this.byObject = new WeakMap();
    this.byId = new Map();
  }
  rulesOf(session, create) {
    if (session === null || typeof session !== "object") return undefined;
    const id = typeof session.id === "string" ? session.id : (session.header && typeof session.header.id === "string" ? session.header.id : undefined);
    if (id !== undefined) {
      let set = this.byId.get(id);
      if (!set && create) {
        if (this.byId.size >= MAX_SESSIONS) this.byId.delete(this.byId.keys().next().value);
        set = new Set();
        this.byId.set(id, set);
      }
      return set;
    }
    let set = this.byObject.get(session);
    if (!set && create) { set = new Set(); this.byObject.set(session, set); }
    return set;
  }
  has(session, key) {
    const set = this.rulesOf(session, false);
    return set !== undefined && set.has(key);
  }
  add(session, key) {
    const set = this.rulesOf(session, true);
    if (set === undefined) return false;
    if (set.size >= MAX_RULES_PER_SESSION) set.delete(set.values().next().value);
    set.delete(key); // 重新批准的规则挪到末尾，淘汰时最后才轮到
    set.add(key);
    return true;
  }
  /** 一组规则是否全部批准过（空组 → false，失败即关闭）。 */
  hasAll(session, keys) {
    const set = this.rulesOf(session, false);
    return set !== undefined && keys.length > 0 && keys.every((k) => set.has(k));
  }
  addAll(session, keys) {
    let ok = keys.length > 0;
    for (const k of keys) ok = this.add(session, k) && ok;
    return ok;
  }
}

/** 按单个命令名 + 特征拆出的会话记忆规则：cmd:<命令头原样>、sub:<git 改写工作树的子命令，如 git checkout>、feat:|、feat:>@<命令头>、feat:&@<命令头>。
 *  [audit P2] 写文件 > 与后台 & 绑定到产生它的命令头：批准 echo hi > notes.txt 只让 echo 的写重定向免问。 */
export function approvalRules(cls) {
  const bound = cls.boundFeatures ?? [];
  return [...cls.heads.map((h) => "cmd:" + h), ...(cls.subcommands ?? []).map((s) => "sub:" + s), ...cls.features.filter((f) => f === "|").map((f) => "feat:" + f), ...bound.map((f) => "feat:" + f)];
}

const FEATURE_TEXT = { "|": "| (pipes)", ">": "> (writing files inside the workspace)", "&": "& (background jobs)" };

// ── DSH 沙箱（路线 A：与原生 pwsh / bash 工具同一套边界与审批）────────────────────────────────
// 有 ctx.sandbox（@deepseek-ai/dsh-sandbox-local 等）且会话不是完全访问时，每次调用都用
//   ctx.sandbox.confine([flash-sh, "--timeout", s, "-c", command], 会话沙箱策略)
// 包一层再启动（与 pwsh-sandbox 的 confine 用法相同）。沙箱就是边界：命令分类器不再逐条审批，只保留两类每次都问：
//   (a) 写工作区内会被当代码 / 配置执行的路径（.git/、package.json、.npmrc、.env*、.vscode/、.github/workflows/、*.ps1/*.sh/*.bat/*.cmd …，
//       名单同 EXEC_*；写目标定不下来、解包、git config 写入也算），因为这些文件之后会在沙箱外被执行；
//   (b) 推送 / 发布类不可撤回的对外动作：git push --force/-f/--force-with-lease/--mirror/--delete/--prune、+refspec、:branch，
//       npm / yarn / pnpm publish（含 unpublish）。
// 被沙箱拒绝时结果里带 [sandbox: file access denied under <mode> mode]；模型对同一条命令带 sandbox_permissions + justification 重试时
// 走 ctx.approval（只认 allowed-once，单次有效，不记忆），与 @deepseek-ai/dsh-sandbox 的 approveEscalation 语义一致。
// 沙箱不可用（没有 ctx.sandbox、confine 抛错、拿不到会话策略、config.sandbox=off）→ 退回上面的命令分类器审批（行为与 c222b8a 相同），
// 绝不在沙箱外无审批地跑；退回原因写日志。
export const SANDBOX_MODE_ORDER = ["read-only", "workspace-write", "danger-full-access"];
/** 某个生效模式可以升级到的更宽模式（@deepseek-ai/dsh-sandbox WIDER_MODES）。 */
export const WIDER_MODES = Object.freeze({ "read-only": ["workspace-write", "danger-full-access"], "workspace-write": ["danger-full-access"] });
/** sandbox_permissions 的取值（@deepseek-ai/dsh-sandbox ESCALATION_TARGETS）。 */
export const ESCALATION_TARGETS = Object.freeze(["workspace-write", "danger-full-access"]);

/** 原生的拒绝标记与升级提示（@deepseek-ai/dsh-sandbox sandboxDenialMarker / escalationHintMarker，逐字相同）。 */
export function sandboxDenialMarker(mode) {
  return "[sandbox: file access denied under " + mode + " mode]";
}
export const ESCALATION_HINT = "[sandbox: escalation available — retry this exact command once with sandbox_permissions (the narrowest wider mode that suffices) + justification; the approval prompt asks the user]";

/** 升级参数配对校验（与 validateEscalationArgs 同文）。不合法抛错，什么都不执行。 */
export function validateEscalationArgs(sandboxPermissions, justification) {
  if (sandboxPermissions !== undefined && typeof sandboxPermissions !== "string") throw new Error("fl_bash: invalid sandbox_permissions: expected one of " + ESCALATION_TARGETS.join(" / "));
  if (justification !== undefined && typeof justification !== "string") throw new Error("fl_bash: invalid justification: expected a string");
  if (sandboxPermissions !== undefined && !ESCALATION_TARGETS.includes(sandboxPermissions)) throw new Error("fl_bash: invalid sandbox_permissions: expected one of " + ESCALATION_TARGETS.join(" / "));
  if (sandboxPermissions !== undefined && justification === undefined) throw new Error("fl_bash: invalid escalation: sandbox_permissions requires a justification");
  if (justification !== undefined && sandboxPermissions === undefined) throw new Error("fl_bash: invalid escalation: justification is only valid together with sandbox_permissions");
  if (justification !== undefined && justification.trim().length === 0) throw new Error("fl_bash: invalid justification: expected a non-empty sentence");
}

/**
 * 单次升级审批（@deepseek-ai/dsh-sandbox approveEscalation 的同义实现，不引入依赖）：
 * 申请的模式等于当前生效模式 → 不问；必须严格更宽；没有审批服务 / 没有 agent → 拒绝；只有 allowed-once 放行，且只对这一次调用有效。
 * 完全访问会话里没有更宽的模式：申请 workspace-write 报参数错误，申请 danger-full-access 等于当前模式、不问——与原生一致。
 */
export async function approveEscalation(approval, exec, { requestedMode, justification, effectiveMode, command }) {
  if (requestedMode === effectiveMode) return effectiveMode;
  if (!(WIDER_MODES[effectiveMode] ?? []).includes(requestedMode)) {
    throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" is not strictly wider than this call's current \"" + effectiveMode + "\" mode");
  }
  if (approval === undefined || typeof approval.request !== "function") throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" requires approval, but no approval service is composed");
  if (!exec || exec.agent === undefined) throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" requires approval, but the call has no agent to route it through");
  let outcome;
  try {
    outcome = await approval.request({
      agent: exec.agent,
      toolName: TOOL_NAME,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      ...approvalText({ kind: "escalation", command, detail: "escalate sandbox to " + requestedMode + ": " + justification, requestedMode, standingMode: effectiveMode, justification }),
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    });
  } catch (error) {
    throw new Error("fl_bash: not run — the approval request failed (" + errorText(error) + ")");
  }
  if (outcome === "allowed-once") return requestedMode;
  if (outcome === "rejected") throw new Error("fl_bash: the user rejected escalating this command to \"" + requestedMode + "\"; it stays denied, so stop and explain instead of working around it");
  if (outcome === "cancelled") {
    if (exec.signal && exec.signal.aborted) throw exec.signal.reason ?? new Error("fl_bash: cancelled");
    throw new Error("fl_bash: approval for escalating to \"" + requestedMode + "\" was cancelled");
  }
  throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" requires approval, but no approval channel is available (" + String(outcome) + ")");
}

// ── [P1-2] 发布类命令：每次都问、不进会话记忆，沙箱路线与回退路线同一判定 ─────────────────────────────
// 不可撤回 / 影响已发布包的动作：npm/pnpm/yarn/bun publish、unpublish、owner、access、dist-tag、deprecate、pkg set scripts…，
// cargo publish / yank / owner，twine upload，poetry / uv / flit / hatch publish，gem push / yank，gh release create / upload / delete / edit。
// npm 接受子命令的唯一前缀（npm pub、npm publ、npm unp 都会走 publish / unpublish，npm 10 lib/npm.js deref → abbrev）：按前缀匹配，
// 宁可多问（npm de 既可能是 dedupe 也可能是 deprecate，按问处理）。别名表里明确指向别的命令的（un = uninstall 等）不算。
const NPM_COMMANDS = ["access", "adduser", "audit", "bugs", "cache", "ci", "completion", "config", "dedupe", "deprecate", "diff", "dist-tag", "docs", "doctor", "edit", "exec", "explain", "explore", "find-dupes", "fund", "get", "help", "help-search", "hook", "init", "install", "install-ci-test", "install-test", "link", "ll", "login", "logout", "ls", "org", "outdated", "owner", "pack", "ping", "pkg", "prefix", "profile", "prune", "publish", "query", "rebuild", "repo", "restart", "root", "run-script", "sbom", "search", "set", "shrinkwrap", "star", "stars", "start", "stop", "team", "test", "token", "uninstall", "unpublish", "unstar", "update", "version", "view", "whoami"];
const NPM_ALIASES = { author: "owner", home: "docs", issues: "bugs", info: "view", show: "view", find: "search", add: "install", unlink: "uninstall", remove: "uninstall", rm: "uninstall", r: "uninstall", un: "uninstall", rb: "rebuild", list: "ls", ln: "link", create: "init", i: "install", it: "install-test", cit: "install-ci-test", up: "update", c: "config", s: "search", se: "search", tst: "test", t: "test", ddp: "dedupe", v: "view", run: "run-script", "clean-install": "ci", "clean-install-test": "install-ci-test", x: "exec", why: "explain", la: "ll", verison: "version", ic: "ci", innit: "init", in: "install", ins: "install", inst: "install", insta: "install", instal: "install", isnt: "install", isnta: "install", isntal: "install", isntall: "install", "install-clean": "ci", "isntall-clean": "ci", hlep: "help", "dist-tags": "dist-tag", upgrade: "update", udpate: "update", rum: "run-script", sit: "install-ci-test", urn: "run-script", ogr: "org", "add-user": "adduser" };
const NPM_RISKY = ["publish", "unpublish", "owner", "access", "dist-tag", "deprecate", "undeprecate", "set-script"];
// npm 带值的全局选项（--registry URL、-w pkg …）：值不是子命令
const NPM_VAL_OPTS = /^(--registry|--workspace|-w|--prefix|-C|--otp|--tag|--access|--userconfig|--globalconfig|--cache|--loglevel|--scope|--auth-type|--include|--omit|--before|--location|-L)$/;
const PUBLISH_TOOLS = new Set(["npm", "pnpm", "yarn", "bun", "cargo", "twine", "poetry", "uv", "flit", "hatch", "gem", "gh"]);
/** npm 子命令（含别名 / 唯一前缀）是否可能是发布类：返回展开后的名字，否则 undefined。 */
function npmRiskySub(sub) {
  const t = sub.toLowerCase();
  if (NPM_ALIASES[t] !== undefined) return NPM_RISKY.includes(NPM_ALIASES[t]) ? NPM_ALIASES[t] : undefined;
  if (NPM_RISKY.includes(t)) return t;
  if (NPM_COMMANDS.includes(t)) return undefined;
  if (t.length >= 2) { const hit = NPM_RISKY.find((c) => c.startsWith(t)); if (hit) return hit; }
  return undefined;
}
/**
 * 一条简单命令（命令名的候选名 names = commandNames(...)，参数词 words = [{ text, dollar }]）是不是发布类：返回原因列表（空 = 不是）。
 * 分类器（回退路线）与 remoteRiskReasons（沙箱路线）共用；原因文字相同，两边去重。
 */
export function publishRiskFor(names, words) {
  const out = [];
  const has = (n) => names.includes(n);
  const ws = (words ?? []).filter((x) => x && typeof x.text === "string");
  const nonOpt = ws.filter((x) => !x.text.startsWith("-"));
  const expanded = (x) => x !== undefined && (x.dollar || /[$`]/.test(x.text));
  const exact = (set) => nonOpt.find((x) => set.includes(x.text.toLowerCase()));
  if (has("npm")) {
    // 子命令：第一个非选项词；前面若有带值选项（或不认识、没写 = 的长选项）就把下一个词也当候选
    const cands = [];
    for (let k = 0; k < ws.length && cands.length < 2; k++) {
      const x = ws[k];
      if (x.text === "--") { if (ws[k + 1]) cands.push(ws[k + 1]); break; }
      if (x.text.startsWith("-")) {
        if (!x.text.includes("=") && (NPM_VAL_OPTS.test(x.text) || /^--[a-z]/.test(x.text)) && ws[k + 1] && !ws[k + 1].text.startsWith("-")) cands.push(ws[k + 1]), (k += 1);
        continue;
      }
      cands.push(x);
      break;
    }
    for (const c of cands) {
      if (expanded(c)) { out.push("package-manager subcommand comes from shell expansion (could be publish)"); continue; }
      const sub = npmRiskySub(c.text);
      if (sub === "publish" || sub === "unpublish") out.push("publishes (or unpublishes) a package to a registry");
      else if (sub !== undefined) out.push("npm " + sub + " changes a published package (owners, access, tags or deprecation)");
      else if (NPM_ALIASES[c.text.toLowerCase()] === undefined && "pkg".startsWith(c.text.toLowerCase()) && c.text.length >= 2) {
        // npm pkg set|delete scripts.* / bin.*：改发布出去的 package.json 里会被执行的字段
        const rest = ws.slice(ws.indexOf(c) + 1).filter((x) => !x.text.startsWith("-"));
        if (rest[0] && /^(set|delete)$/i.test(rest[0].text) && rest.slice(1).some((x) => expanded(x) || /^["']?(scripts|bin)([.[=]|$)/i.test(x.text))) out.push("npm pkg " + rest[0].text.toLowerCase() + " changes package.json scripts / bin");
      }
    }
    if (nonOpt.some((x) => /^(un)?publish$/i.test(x.text))) out.push("publishes (or unpublishes) a package to a registry");
  } else if (has("pnpm") || has("yarn") || has("bun")) {
    const tool = has("pnpm") ? "pnpm" : has("yarn") ? "yarn" : "bun";
    const hit = exact(["publish", "unpublish", "owner", "access", "dist-tag", "deprecate", "undeprecate"]);
    if (hit) out.push(/publish$/i.test(hit.text) ? "publishes (or unpublishes) a package to a registry" : tool + " " + hit.text.toLowerCase() + " changes a published package (owners, access, tags or deprecation)");
    else if (tool === "yarn" && nonOpt[0] && nonOpt[0].text === "npm" && nonOpt[1] && /^tag$/i.test(nonOpt[1].text)) out.push("yarn npm tag changes a published package's tags");
    // pnpm pkg / bun pm pkg set|delete scripts.* / bin.*：与 npm pkg 相同（pnpm 把 pkg 透传给 npm）
    {
      const pi = nonOpt.findIndex((x, i) => /^pkg$/i.test(x.text) && (i === 0 || (tool === "bun" && i === 1 && /^pm$/i.test(nonOpt[0].text))));
      const op = pi >= 0 ? nonOpt[pi + 1] : undefined;
      if (op && /^(set|delete)$/i.test(op.text) && nonOpt.slice(pi + 2).some((x) => expanded(x) || /^["']?(scripts|bin)([.[=]|$)/i.test(x.text))) out.push(tool + " pkg " + op.text.toLowerCase() + " changes package.json scripts / bin");
    }
    if (expanded(nonOpt[0])) out.push("package-manager subcommand comes from shell expansion (could be publish)");
  } else if (has("cargo")) {
    const hit = exact(["publish", "yank", "owner"]);
    if (hit) out.push("cargo " + hit.text.toLowerCase() + " changes a crate on the registry (irreversible)");
    else if (expanded(nonOpt[0])) out.push("cargo subcommand comes from shell expansion (could be publish)");
  } else if (has("twine")) {
    if (exact(["upload", "register"])) out.push("twine upload publishes a package to a registry");
    else if (expanded(nonOpt[0])) out.push("twine subcommand comes from shell expansion (could be upload)");
  } else if (has("poetry") || has("uv") || has("flit") || has("hatch")) {
    if (nonOpt[0] && /^publish$/i.test(nonOpt[0].text)) out.push("publishes a package to a registry");
  } else if (has("gem")) {
    if (nonOpt[0] && /^(push|yank|owner)$/i.test(nonOpt[0].text)) out.push("gem " + nonOpt[0].text.toLowerCase() + " changes a gem on the registry (irreversible)");
  } else if (has("gh")) {
    const ri = nonOpt.findIndex((x) => /^release$/i.test(x.text));
    if (ri >= 0) {
      const sub = nonOpt[ri + 1];
      if (sub === undefined || expanded(sub)) out.push("gh release subcommand cannot be determined (could create / delete a release)");
      else if (/^(create|new|upload|delete|delete-asset|edit)$/i.test(sub.text)) out.push("gh release " + sub.text.toLowerCase() + " publishes or changes a GitHub release");
    } else if (expanded(nonOpt[0])) out.push("gh subcommand comes from shell expansion (could create a release)");
  }
  // python -m twine upload
  if (names.some((n) => /^(python[\d.]*|py|pypy[\d.]*)$/.test(n))) {
    const mi = ws.findIndex((x) => x.text === "-m");
    if (mi >= 0 && ws[mi + 1] && /^twine$/i.test(ws[mi + 1].text) && ws.slice(mi + 2).some((x) => /^(upload|register)$/i.test(x.text))) out.push("twine upload publishes a package to a registry");
  }
  return [...new Set(out)];
}

// (b) 推送 / 发布：按 shell 运算符粗切成段（不看引号：bash -c 'git push -f'、$(git push -f) 也能切出来，多切只会多问），
// 每段里找 git … push 与 npm / yarn / pnpm … publish。
const PUSH_RISK_LONG = ["--force", "--force-with-lease", "--force-if-includes", "--mirror", "--delete", "--prune"];
function pushRiskOption(tok) {
  const t = tok.replace(/=.*$/s, "");
  if (/^--[a-z]/.test(t)) {
    // git 接受唯一前缀的长选项缩写（--mirr、--del、--pru）：是风险选项的前缀（至少 --xx）就算
    if (t.length < 4) return false;
    return PUSH_RISK_LONG.some((o) => o.startsWith(t));
  }
  if (/^-[A-Za-z0-9]+$/.test(t)) return /[fd]/.test(t.slice(1).split("o")[0]); // -o 之后是它的值
  return false;
}
function shellSegments(text) {
  return String(text).split(/&&|\|\||[;|&\n()`{}]|\$\(|<\(|>\(/).map((seg) => seg.trim()).filter(Boolean);
}
function segWords(seg) {
  return seg.split(/\s+/).map((w) => w.replace(/^["']+|["']+$/g, "").replace(/\\(.)/g, "$1")).filter(Boolean);
}
/** (b) 不可撤回的推送 / 发布：返回原因列表（空 = 不问）。 */
export function remoteRiskReasons(command) {
  const out = [];
  for (const seg of shellSegments(command)) {
    const w = segWords(seg);
    const gi = w.findIndex((x) => /(^|[\\/])git(\.exe)?$/i.test(x));
    if (gi >= 0) {
      const pi = w.findIndex((x, k) => k > gi && x === "push");
      if (pi >= 0) {
        const args = w.slice(pi + 1);
        const pos = args.filter((x) => !x.startsWith("-"));
        if (args.some(pushRiskOption)) out.push("git push with a force / mirror / delete / prune option rewrites or deletes remote branches");
        else if (pos.slice(1).some((x) => x.startsWith("+") || x.startsWith(":")) || (pos.length === 1 && /^[+:]/.test(pos[0]))) out.push("git push with a +refspec / :branch forces or deletes a remote branch");
        else if (args.some((x) => /[$`]/.test(x))) out.push("git push arguments use shell expansion (could be a force push)");
      } else if (w.slice(gi + 1).some((x) => /^[$`]/.test(x) || /^["']?\$/.test(x))) {
        // git $sub …：子命令要展开后才知道
        const sub = w.slice(gi + 1).find((x) => !x.startsWith("-"));
        if (sub !== undefined && /[$`]/.test(sub)) out.push("git subcommand comes from shell expansion (could be a force push)");
      }
    }
    // [P1-2] 发布类：与分类器同一判定（publishRiskFor），这里按粗切的词再跑一遍，bash -c 'npm publish'、$(npm pub) 也能切出来
    for (let k = 0; k < w.length; k++) {
      const names = commandNames(w[k]);
      if (!names.some((n) => PUBLISH_TOOLS.has(n))) continue;
      out.push(...publishRiskFor(names, w.slice(k + 1).map((x) => ({ text: x, dollar: /[$`]/.test(x) }))));
    }
  }
  return [...new Set(out)];
}

const OPAQUE_WRITE_REASON = /extracts an archive|decodes files|written (names|paths) are not visible|member paths/;

// ── [P1-1] 沙箱路线：分类器判「每次都问」(cacheable === false) 的命令 ──────────────────────────────────────────
// 沙箱只拦工作区外的写；工作区内 .git/hooks、package.json、*.sh 这类「沙箱外会被别的工具当代码 / 配置执行」的路径要靠
// (a) 规则每次问。(a) 原来只看分类器解析出来的写目标（execHits / opaqueWrites），而分类器对包装器（env / timeout / xargs …）、
// 另起的 shell（sh -c）、eval、内联解释器（python -c / node -e）、总是确认类（dd / curl / ln …）、find -exec、双引号或反引号里的
// 命令替换 根本不解析写目标 —— 回退路线靠 cacheable === false 每次问兜住，沙箱路线却一次都不问（0.3.5 审计 P1-1）。
// 这里对 cacheable === false 的每条原因分三类：
//   · 与写目标无关、或沙箱已经兜住的（写工作区外、rm -rf、here-document、case、破坏性 git …）：不问，与原生一致；
//   · 能把里面的命令拿出来再判一次的（包装器、sh -c、eval、xargs、find -exec、命令替换、npx / npm exec …）：展开后递归判定；
//   · 其余（写目标确实判不出：内联代码、${!x}、命令名来自变量、dd / ln / chmod 以外的总是确认类 …）：每次问。
// 只会比 #69 多问，不会少问；判不准一律问。
const SB_DEPTH_MAX = 8;
const SB_PLACEHOLDER = '"$FL_BASH_ARG"'; // xargs / find -exec 的运行时参数：$ 展开 → 若落在写目标位置即 opaqueWrites → 问
const SB_POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "yash", "flash-sh"]);
// 只在前面加一层、不改变内层命令写哪里的包装器：选项语法（flags 无值 / val 带值 / eq 写成 --x=v 或 -xV 的带值形式 / pos 固定位置参数个数）
const SB_PURE_WRAPPERS = {
  env: { flags: /^(-i|--ignore-environment|-0|--null|-|-v|--debug)$/, val: /^(-u|--unset)$/, eq: /^(--unset=|-u.)/, assign: true },
  nohup: {},
  timeout: { flags: /^(--preserve-status|--foreground|-v|--verbose)$/, val: /^(-s|--signal|-k|--kill-after)$/, eq: /^(--signal=|--kill-after=|-[sk].)/, pos: 1 },
  nice: { val: /^(-n|--adjustment)$/, eq: /^(--adjustment=|-n.|-\d+$)/ },
  time: { flags: /^(-p|--portability)$/ },
  stdbuf: { val: /^(-i|-o|-e|--input|--output|--error)$/, eq: /^(--input=|--output=|--error=|-[ioe].)/ },
  setsid: { flags: /^(-c|--ctty|-f|--fork|-w|--wait)$/ },
  command: { flags: /^-p$/, lookup: /^-[vV]$/ },
  builtin: {},
  exec: { flags: /^(-c|-l|-cl|-lc)$/, val: /^-a$/ },
  unbuffer: { flags: /^-p$/ },
  npx: { flags: /^(-y|--yes|--no|-q|--quiet|--no-install|--ignore-existing|--prefer-offline|--prefer-online|--offline)$/, val: /^(-p|--package)$/, eq: /^--package=/ },
  pnpx: { flags: /^(-y|--yes|-q|--quiet|-s|--silent)$/, val: /^(-p|--package)$/, eq: /^--package=/ },
  bunx: { flags: /^(--bun|-y|--yes|--no-install|--silent|-s)$/, val: /^(-p|--package)$/, eq: /^--package=/ },
  uvx: { flags: /^(-q|--quiet|-v|--verbose|--isolated|--offline|--no-cache|-n)$/, val: /^(--from|--with|--python|-p|--with-requirements|--with-editable)$/, eq: /^--(from|with|python|with-requirements|with-editable)=/ },
};
// npm exec / npm x / pnpm dlx|exec / yarn dlx|exec / bun x：同 npx（子命令后面是包里的程序）
const SB_PKG_EXEC = { npm: /^(exec|x)$/, pnpm: /^(dlx|exec)$/, yarn: /^(dlx|exec)$/, bun: /^x$/ };
const SB_XARGS = { flags: /^(-0|--null|-r|--no-run-if-empty|-t|--verbose|-x|--exit|-p|--interactive|-o|--open-tty)$/, val: /^(-I|-n|-L|-P|-s|-d|-E|-a|--process-slot-var)$/, eq: /^(--max-args=|--max-lines=|--max-procs=|--max-chars=|--delimiter=|--eof=|--arg-file=|--process-slot-var=|--replace(=|$)|-[nLPsdEa].|-i|-e.*|-l\d*$)/ };

// 不影响沙箱路线 (a)(b) 判定的原因（写到工作区外沙箱会拦；删除 / 改写普通文件沙箱允许；execHits / opaque / git config / 发布另有判定）
const SB_IGNORE = [
  /^writes outside the workspace/, /^working directory is outside the workspace$/, /^writes to a path other tools run as code or config/,
  /^here-document$/, /^recursive\/forced delete/, /^(rm|del|erase|rd|rmdir) arguments use shell expansion$/, /^case statement$/, /^no command recognised$/,
  /\(changes how commands are found or run\)$/, /points outside the workspace$/, / to a directory outside the workspace$/, / global install modifies outside the workspace$/,
  /^go (run|generate|install|tool) executes code or installs binaries$/,
  /^(source|\.) executes dynamic code or changes command lookup$/, /^\. \(source\) executes dynamic code/,
  /^git /, // git 子命令另有专门判定（下面 SB_GIT_ASK 先挑出改 hook / config 的）
];
// git 原因里仍要问的：会持久改 hook / config / 定时任务、或从外部带进 hook 模板的
const SB_GIT_ASK = /changes hooks \/ git config|registers \/ changes scheduled maintenance|loads foreign config|^git hook |unknown git-lfs subcommand|without (a )?(target|value)|^git (apply|am) /;

/** 把一条命令按运算符切成简单命令：words（不含重定向目标）、redirTargets、各词在原文里的位置。 */
function sbSegments(command) {
  const { tokens } = lex(String(command));
  const segs = [];
  let cur = { words: [], redirs: [] };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type === "op") { segs.push(cur); cur = { words: [], redirs: [] }; continue; }
    if (t.type === "redir") { const nx = tokens[k + 1]; if (nx && nx.type === "word") { cur.redirs.push(nx); k += 1; } continue; }
    if (t.type === "word") cur.words.push(t);
  }
  segs.push(cur);
  return segs.filter((s) => s.words.length > 0).map((s) => {
    let w = 0;
    while (w < s.words.length && /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(s.words[w].text) && !/^["']/.test(s.words[w].raw ?? "")) w += 1;
    while (w < s.words.length && KEYWORDS.has(s.words[w].text) && !s.words[w].quoted) w += 1;
    return { ...s, head: w };
  });
}
const sbEnd = (t) => t.start + String(t.raw ?? "").length;
const sbNames = (t) => (t ? commandNames(t.text, t.raw) : []);
const sbQuote = (text) => "'" + String(text).replace(/'/g, "'\\''") + "'";
/** 内层命令的词：xargs -I / find -exec 的替换串换成运行时参数占位（$ 展开），其余原样。 */
function sbInnerText(words, repl) {
  return words.map((t) => {
    if (repl === undefined || !t.text.includes(repl)) return t.raw;
    return t.text.split(repl).map((p) => (p === "" ? "" : sbQuote(p))).join(SB_PLACEHOLDER);
  }).join(" ");
}
/** 解析包装器自己的选项，返回内层命令第一个词的下标；看不懂返回 -1；没有内层命令返回 words.length。 */
function sbSkipOptions(words, i, spec) {
  let pos = spec.pos ?? 0;
  while (i < words.length) {
    const t = words[i];
    const x = t.text;
    if (t.dollar) return -1;
    if (x === "--" && !t.quoted) { i += 1; break; }
    if (spec.assign && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) { i += 1; continue; }
    if (x.startsWith("-") && x !== "-") {
      if (spec.lookup && spec.lookup.test(x)) return words.length; // command -v：只查找，不执行
      if (spec.flags && spec.flags.test(x)) { i += 1; continue; }
      if (spec.val && spec.val.test(x)) { i += 2; continue; }
      if (spec.eq && spec.eq.test(x)) { i += 1; continue; }
      return -1;
    }
    if (x === "-" && spec.flags && spec.flags.test(x)) { i += 1; continue; }
    if (pos > 0) { pos -= 1; i += 1; continue; }
    break;
  }
  return Math.min(i, words.length);
}

/** 原文里 $(…) / `…` / <(…) / >(…) 的内容（不含单引号里的）。看不懂（不配对、里面有 case）返回 undefined。 */
export function substitutionBodies(text) {
  const s = String(text);
  const out = [];
  // 从 i（指向开括号后一个字符）找到配对的 )，返回其下标；失败 -1
  const close = (i) => {
    let depth = 1;
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") { i += 2; continue; }
      if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return -1; i = e + 1; continue; }
      if (c === '"') {
        i += 1;
        while (i < s.length && s[i] !== '"') {
          if (s[i] === "\\") { i += 2; continue; }
          if (s[i] === "$" && s[i + 1] === "(") { const e = close(i + 2); if (e < 0) return -1; i = e + 1; continue; }
          if (s[i] === "`") { const e = tick(i + 1); if (e < 0) return -1; i = e + 1; continue; }
          i += 1;
        }
        if (i >= s.length) return -1;
        i += 1;
        continue;
      }
      if (c === "`") { const e = tick(i + 1); if (e < 0) return -1; i = e + 1; continue; }
      if (c === "(") depth += 1;
      else if (c === ")") { depth -= 1; if (depth === 0) return i; }
      i += 1;
    }
    return -1;
  };
  const tick = (i) => { while (i < s.length) { if (s[i] === "\\") { i += 2; continue; } if (s[i] === "`") return i; i += 1; } return -1; };
  let inDouble = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i += 1; continue; }
    if (c === "'" && !inDouble) { const e = s.indexOf("'", i + 1); if (e < 0) return undefined; i = e; continue; }
    if (c === '"') { inDouble = !inDouble; continue; }
    if (c === "`") { const e = tick(i + 1); if (e < 0) return undefined; out.push(s.slice(i + 1, e).replace(/\\([`\\$])/g, "$1")); i = e; continue; }
    const proc = !inDouble && (c === "<" || c === ">") && s[i + 1] === "(";
    if ((c === "$" && s[i + 1] === "(" && s[i + 2] !== "(") || proc) {
      const e = close(i + 2);
      if (e < 0) return undefined;
      out.push(s.slice(i + 2, e));
      i = e;
    }
  }
  if (out.some((b) => /(^|[\s;|&(])case(\s|$)/.test(b))) return undefined; // case 模式里的 ) 会配错
  return out;
}

// 只打印字面量 / 版本号的内联代码（node -e "console.log(1)"、python -c 'print(1)'）：不写文件，不问
const SB_LIT = String.raw`(?:-?\d+(?:\.\d+)?|'[^'\\$\x60]*'|"[^"\\$\x60]*")`;
// require('./package.json').version：只读一个 .json 文件（require 对 .json 只做 JSON.parse，不执行代码）
const SB_NODE_EXPR = String.raw`(?:${SB_LIT}|process\.(?:version|versions(?:\.[a-z0-9_]+)?|platform|arch)|require\(\s*(?:'[\w./@-]+\.json'|"[\w./@-]+\.json")\s*\)(?:\.[A-Za-z_$][\w$]*|\[(?:\d+|'[\w@./-]+'|"[\w@./-]+")\])*)`;
const SB_TRIVIAL_NODE = new RegExp(String.raw`^\s*console\.log\(\s*${SB_NODE_EXPR}\s*\)\s*;?\s*$`);
const SB_TRIVIAL_NODE_P = new RegExp(String.raw`^\s*${SB_NODE_EXPR}\s*;?\s*$`);
const SB_TRIVIAL_PY = new RegExp(String.raw`^\s*(?:import sys\s*[;\n]\s*)?print\(\s*(?:${SB_LIT}|sys\.(?:version|version_info|executable|platform))\s*\)\s*;?\s*$`);
function sbTrivialInline(seg) {
  const w = seg.words.slice(seg.head);
  if (w.length !== 3 || w.some((t) => t.dollar)) return false;
  const n = sbNames(w[0]);
  if (n.some((x) => /^(node|nodejs)$/.test(x))) return (/^(-e|--eval)$/.test(w[1].text) && SB_TRIVIAL_NODE.test(w[2].text)) || (/^(-p|--print)$/.test(w[1].text) && SB_TRIVIAL_NODE_P.test(w[2].text));
  if (n.some((x) => /^(python[\d.]*|py)$/.test(x))) return w[1].text === "-c" && SB_TRIVIAL_PY.test(w[2].text);
  return false;
}

const SB_CURL_OUT = ["--output", "--remote-name", "--remote-name-all", "--remote-header-name", "--dump-header", "--cookie-jar", "--trace", "--trace-ascii", "--libcurl", "--stderr", "--config", "--output-dir", "--create-dirs", "--etag-save", "--hsts", "--alt-svc", "--next"];
const SB_WGET_OK = /^(-q|--quiet|-nv|--no-verbose|-S|--server-response|--no-check-certificate|-O-|-qO-|-qO|-O|--output-document=-|--header=.*|--user-agent=.*|--timeout=\d+|--tries=\d+|--method=[A-Za-z]+|--body-data=.*|--post-data=.*|-T|-t|-U|--header)$/;
/**
 * 总是确认类命令在沙箱里还要不要问：返回 { ask: 原因 } / { text: 改写成的等价写目标命令 } / {}（不问）。
 * 只对常见、写目标能从命令行读出来的几个放行；其余每次问。
 */
function sbAlwaysConfirmed(lc, seg) {
  const args = seg.words.slice(seg.head + 1);
  if (args.some((t) => t.dollar && t.text.startsWith("-"))) return { ask: lc + " options use shell expansion" };
  const opts = (a) => a.filter((t) => t.text.startsWith("-") && t.text !== "-");
  const pos = (a) => a.filter((t) => !t.text.startsWith("-") || t.text === "-");
  const touch = (targets) => ({ text: "{ " + targets.map((t) => ": > " + t).join("; ") + "; }" });
  if (/^(kill|killall|pkill|taskkill|tskill)$/.test(lc)) return {}; // 不写文件
  if (lc === "curl") {
    // -o FILE / --output FILE：写目标看得见，按普通写判定；其余会写文件的选项（-O、-D、-c、--trace、-K …）每次问
    const outs = [];
    for (let k = 0; k < args.length; k++) {
      const t = args[k];
      if (!t.text.startsWith("-") || t.text === "-") continue;
      const x = t.text.replace(/=.*$/s, "");
      if (x === "--output") { if (t.text.includes("=")) outs.push(String(t.raw).replace(/^(["']?)--output=/, "$1")); else if (args[k + 1]) outs.push(args[++k].raw); continue; }
      if (x.startsWith("--")) { if (x.length >= 4 && SB_CURL_OUT.some((o) => o.startsWith(x))) return { ask: "curl " + x + " writes a file" }; continue; }
      // 短选项簇：-sSLo file、-ofile、-XPOST（X 之后是它的值，不再是选项）
      const cl = t.text.slice(1);
      for (let j = 0; j < cl.length; j++) {
        const ch = cl[j];
        if ("OJDcK:".includes(ch)) return { ask: "curl -" + ch + " may write a file" };
        if (ch === "o") {
          if (j < cl.length - 1) outs.push(sbQuote(cl.slice(j + 1)));
          else if (args[k + 1]) outs.push(args[++k].raw);
          else return { ask: "curl -o without a target" };
          break;
        }
        if ("HdXuUAeEFrTwxyzbCmYtQP".includes(ch)) { if (j === cl.length - 1) k += 1; break; }
      }
    }
    return outs.length ? touch(outs) : {};
  }
  if (lc === "wget") {
    // 只放行输出到标准输出的写法（-O - / -qO-）；默认会按 URL 起名写进当前目录
    const a = args.map((t) => t.text);
    let toStdout = false;
    for (let k = 0; k < a.length; k++) {
      const x = a[k];
      if (!x.startsWith("-")) { if (k > 0 && /^(-O|-qO|-T|-t|-U|--header)$/.test(a[k - 1])) { if (/O$/.test(a[k - 1])) { if (x !== "-") return { ask: "wget -O writes a file" }; toStdout = true; } } continue; }
      if (!SB_WGET_OK.test(x)) return { ask: "wget " + x + " may write a file" };
      if (/^(-O-|-qO-|--output-document=-)$/.test(x)) toStdout = true;
    }
    return toStdout ? {} : { ask: "wget saves the download under a name taken from the URL" };
  }
  if (lc === "dd") {
    const of = args.filter((t) => /^of=/.test(t.text));
    return of.length ? touch(of.map((t) => String(t.raw).replace(/^(["']?)of=/, "$1"))) : {};
  }
  if (lc === "chmod" || lc === "chown" || lc === "chgrp") {
    if (opts(args).some((t) => /^-[a-zA-Z]*R|^--recursive/.test(t.text))) return { ask: lc + " -R changes files whose names are not visible on the command line" };
    const ref = opts(args).some((t) => /^--reference=/.test(t.text));
    // chmod 的模式可以是 -x / -w 这种以 - 开头的写法
    const rest = args.filter((t) => !/^--?[a-zA-Z]/.test(t.text) || (lc === "chmod" && /^-[rwxXstugo,]+$/.test(t.text)));
    const okOpts = opts(args).every((t) => /^(-[vcfh]+|--(verbose|changes|silent|quiet|no-preserve-root|preserve-root|dereference|no-dereference|reference=.*|from=.*))$/.test(t.text) || (lc === "chmod" && /^-[rwxXstugo,]+$/.test(t.text)));
    if (!okOpts) return { ask: lc + " option not understood" };
    const targets = ref ? rest : rest.slice(1);
    return targets.length ? touch(targets.map((t) => t.raw)) : {};
  }
  if (lc === "ln") {
    const o = opts(args);
    if (o.some((t) => /^(-[a-zA-Z]*[tS]|--target-directory|--suffix)/.test(t.text))) return { ask: "ln -t / -S: link names are not visible on the command line" };
    if (!o.every((t) => /^(-[sfnvbirTLP]+|--(symbolic|force|no-dereference|verbose|interactive|relative|logical|physical|no-target-directory|backup(=.*)?))$/.test(t.text))) return { ask: "ln option not understood" };
    const p = pos(args);
    if (p.length === 0) return {};
    if (p.length === 1) return p[0].dollar ? touch([p[0].raw]) : touch([sbQuote(p[0].text.replace(/[\\/]+$/, "").split(/[\\/]/).pop())]);
    return touch(p.map((t) => t.raw)); // 源也算上（宁可多问）
  }
  if (lc === "pip" || lc === "pip3") {
    const p = pos(args);
    const sub = (p[0]?.text ?? "").toLowerCase();
    if (!/^(install|uninstall|list|show|freeze|check|inspect|index|help)$/.test(sub)) return { ask: "pip " + (sub || "without a subcommand") + " may write files whose names are not visible" };
    if (opts(args).some((t) => /^(-t|--target|--prefix|--root|--src|--log|--log-file|--report|-d|--dest|-w|--wheel-dir|--cache-dir)(=|$)/.test(t.text))) return { ask: "pip option writes to a directory given on the command line" };
    return {};
  }
  return { ask: lc + " is always confirmed (its write targets are not parsed)" };
}

/**
 * 沙箱模式下这条命令还要不要问（返回原因；空 = 不问）。只有 (a) 写工作区内敏感路径（含写目标判不出）与 (b) 推送 / 发布两类；
 * 其余（普通写、rm -rf、git push、网络、读工作区外…）都交给沙箱，与原生一致。
 */
export function sandboxAskReasons(command, where = {}, depth = 0) {
  const reasons = [];
  let cls;
  // [perf] 沙箱路线只看写入目标与发布类原因，不用只读结果：readOnly: false 跳过只读判定里的文件系统检查（通配目录扫描等）
  try { cls = classifyCommand(command, { ...where, readOnly: false }); } catch (error) { return ["could not analyse the command (" + errorText(error) + ")"]; }
  if (cls.execHits && cls.execHits.length > 0) reasons.push("writes to a path other tools run as code or config outside the sandbox (" + cls.execHits.slice(0, 3).join(", ") + ")");
  if (cls.opaqueWrites && cls.opaqueWrites.length > 0) reasons.push("writes to a path that cannot be determined from the command line (" + cls.opaqueWrites.slice(0, 3).join(", ") + "), which may be a path other tools run as code");
  for (const r of cls.reasons) {
    if (OPAQUE_WRITE_REASON.test(r)) reasons.push(r);
    else if (/changes git config/.test(r)) reasons.push("writes git config (.git/config is read by git outside the sandbox): " + r);
  }
  reasons.push(...remoteRiskReasons(command));
  reasons.push(...sandboxIndirectWriteReasons(String(command), where));
  if (cls.cacheable === false) reasons.push(...sandboxOpaqueReasons(String(command), cls, where, depth));
  return [...new Set(reasons)];
}

// [main 审计] 沙箱路线：写目标不在命令行上、而由补丁 / 手搓的 git 对象 / 外部仓库决定的 git 写法，以及写项目级包管理器配置的命令。
// 分类器按子命令记忆它们（cacheable），走不到 sandboxOpaqueReasons，原来一次都不问：
//   git apply x.patch / git am（补丁可改 package.json、.husky/、*.sh，与 patch -p1 同类）、
//   git update-index --cacheinfo / --index-info、read-tree、mktree、commit-tree、replace、fast-import（手搓索引 / 提交后 checkout 写出任意内容）、
//   merge / pull / cherry-pick / rebase / revert 用 subtree 策略（把整棵树挪进 .husky/ 等目录）、
//   git fetch / pull 命令行给地址（与 curl 一样从外部带进内容）、
//   yarn config set / set version / plugin、npm / pnpm config set --location project（写 .yarnrc.yml / .yarn/ / .npmrc）。
// 只会多问；日常的 git status / add / commit / push / checkout 分支 / pull（按已配置的远程）不受影响。
const SB_GIT_GLOBAL_VAL = /^(-c|-C|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env|--attr-source|--list-cmds)$/;
// [ebf2798 审计 P1-3] git 把检出内容写到「工作树」里；工作树 / 新仓库目录本身指向敏感目录时，从已有历史检出就等于写 hook：
// `echo evil > pre-commit; git add pre-commit; git commit -m x; git --work-tree=.git/hooks checkout HEAD -- pre-commit`
// 每一步在沙箱里都不问，最后一步把可执行的 .git/hooks/pre-commit 写出来（沙箱外下一次 git commit 就会执行）。
// 这里只看「工作树 / 目标目录」这一个路径：--work-tree、GIT_WORK_TREE=、-C、worktree add / clone / submodule add 的目标目录。
function sbGitDirHit(word, dir, where) {
  const text = String(word.text ?? "");
  if (word.dollar || /[`$~*?[{]/.test(word.bare ?? text)) return "a git work tree / target directory given by shell expansion";
  const plat = where.platform ?? process.platform;
  const P = plat === "win32" ? path.win32 : path.posix;
  const base = dir ?? where.cwd;
  const probe = { text: P.join(text, "x"), bare: P.join(text, "x"), dollar: false, quoted: false };
  const hit = execWriteTarget(probe, [base], { ...where, platform: plat }, plat);
  return hit === undefined ? undefined : "a git work tree / target directory under " + hit;
}
function sandboxIndirectWriteReasons(command, where = {}) {
  const out = [];
  const unknown = (r) => "its write targets cannot be determined from the command line (" + r + "), so it may write a path other tools run as code or config outside the sandbox";
  let segs;
  try { segs = sbSegments(command); } catch (error) { return []; }
  const plat = where.platform ?? process.platform;
  const P = plat === "win32" ? path.win32 : path.posix;
  for (const seg of segs) {
    // GIT_WORK_TREE=… 前缀赋值 / export / env 参数：之后的 git 都把检出写进那里
    for (const w of seg.words) {
      const m = /^GIT_WORK_TREE=(.*)$/s.exec(String(w.text ?? ""));
      if (!m) continue;
      const h = sbGitDirHit({ ...w, text: m[1], bare: (w.bare ?? String(w.text)).replace(/^GIT_WORK_TREE=/, "") }, undefined, where);
      if (h) out.push(h.startsWith("a git work tree / target directory given") ? unknown("GIT_WORK_TREE points at " + h) : "writes to a path other tools run as code or config outside the sandbox (GIT_WORK_TREE " + h.replace(/^a git work tree \/ target directory under /, "→ ") + ")");
    }
    const hw = seg.words[seg.head];
    if (hw === undefined) continue;
    const names = sbNames(hw);
    const ws = seg.words.slice(seg.head + 1);
    const txt = ws.map((w) => String(w.text ?? ""));
    if (names.includes("git")) {
      let k = 0;
      let gdir = where.cwd;
      const gitDirHit = (w, label) => { const h = sbGitDirHit(w, gdir, where); if (h) out.push(h.startsWith("a git work tree / target directory given") ? unknown("git " + label + " " + h) : "writes to a path other tools run as code or config outside the sandbox (git " + label + " " + h.replace(/^a git work tree \/ target directory under /, "→ ") + ")"); };
      for (; k < txt.length; k++) {
        const x = txt[k];
        if (!x.startsWith("-")) break;
        if (x === "-C" && ws[k + 1]) {
          const cw = ws[k + 1];
          gitDirHit(cw, "-C");
          if (!cw.dollar && gdir !== undefined) gdir = P.resolve(gdir, String(cw.text ?? ""));
        } else if (x === "--work-tree" && ws[k + 1]) gitDirHit(ws[k + 1], "--work-tree");
        else if (x.startsWith("--work-tree=")) gitDirHit({ ...ws[k], text: x.slice(12), bare: (ws[k].bare ?? x).replace(/^--work-tree=/, "") }, "--work-tree");
        if (!x.includes("=") && SB_GIT_GLOBAL_VAL.test(x)) k += 1;
      }
      const sub = txt[k];
      if (sub === undefined) continue;
      const rest = txt.slice(k + 1);
      const has = (re) => rest.some((a) => re.test(a));
      // 新工作树 / 克隆 / 子模块的目标目录（最后一个非选项参数；clone / submodule add 只有一个参数时目标由地址决定，不在命令行上 → 问）
      const subPos = (from, valOpts = /^$/) => {
        const pos = [];
        for (let m = from; m < ws.length; m++) {
          const x = String(ws[m].text ?? "");
          if (x === "--") { pos.push(...ws.slice(m + 1)); break; }
          if (x.startsWith("-")) { if (!x.includes("=") && valOpts.test(x)) m += 1; continue; }
          pos.push(ws[m]);
        }
        return pos;
      };
      // [ebf2798 审计 P1-4] #77 让 `git fetch / pull <地址>` 每次问（外部内容进来后 checkout / merge 可写出 package.json、.husky/ 等），
      // 但先 `git remote add evil <地址>`（或 set-url 改掉 origin）再按远程名 fetch / pull 就绕过了；clone / submodule add 同样直接带进外部仓库
      // （submodule add 还写 .gitmodules）。这几种在沙箱路线也每次问；按已配置的远程名 fetch / pull 照旧不问。
      if (sub === "remote" && /^(add|set-url)$/.test(rest.find((a) => !a.startsWith("-")) ?? "")) out.push("git remote " + rest.find((a) => !a.startsWith("-")) + " points a remote at a repository given on the command line (a later fetch / pull brings its content in, and checkout / merge can write package.json, .husky/ …)");
      else if (sub === "clone") out.push("git clone brings in content from a repository given on the command line (it can contain package.json, .husky/, *.sh …)");
      else if (sub === "submodule" && /^(add|set-url)$/.test(rest.find((a) => !a.startsWith("-")) ?? "")) out.push("git submodule " + rest.find((a) => !a.startsWith("-")) + " brings in content from a repository given on the command line and writes .gitmodules");
      if (sub === "worktree" && rest[0] === "add") {
        const pos = subPos(k + 2, /^(-b|-B|--reason)$/);
        if (pos[0]) gitDirHit(pos[0], "worktree add");
      } else if (sub === "clone" || (sub === "submodule" && rest.includes("add"))) {
        const pos = subPos(sub === "clone" ? k + 1 : k + 1 + rest.indexOf("add") + 1, /^(-b|--branch|-o|--origin|-u|--upload-pack|--depth|--template|-c|--config|--reference|--reference-if-able|--filter|-j|--jobs|--shallow-since|--shallow-exclude|--separate-git-dir|--bundle-uri|--server-option|--name)$/);
        if (pos.length >= 2) gitDirHit(pos[pos.length - 1], sub === "clone" ? "clone into" : "submodule add into");
      }
      if (sub === "apply") {
        const infoOnly = has(/^--(check|stat|numstat|summary)$/) && !has(/^--(apply|index|cached|3way)$|^-3$/);
        if (!infoOnly) out.push(unknown("git apply writes whatever paths the patch names"));
      } else if (sub === "am") {
        if (!rest.every((a) => /^--(abort|quit|show-current-patch(=.*)?)$/.test(a))) out.push(unknown("git am writes whatever paths the patches name"));
      } else if (sub === "update-index" && has(/^--(cacheinfo|index-info)(=.*)?$/)) {
        out.push(unknown("git update-index --cacheinfo / --index-info stages crafted content"));
      } else if (sub === "read-tree" || sub === "mktree" || sub === "commit-tree" || sub === "replace" || sub === "fast-import") {
        if (!(sub === "replace" && has(/^(-l|--list|-d|--delete)$/) )) out.push(unknown("git " + sub + " builds trees or commits whose content a later checkout writes"));
      } else if (/^(merge|pull|cherry-pick|rebase|revert)$/.test(sub) && rest.some((a, i) => /^(-X|--strategy-option)$/.test(a) ? /^subtree/.test(rest[i + 1] ?? "") : /^(-Xsubtree|--strategy-option=subtree)/.test(a) || (/^(-s|--strategy)$/.test(a) && /^subtree$/.test(rest[i + 1] ?? "")) || /^--strategy=subtree$/.test(a))) {
        out.push(unknown("git " + sub + " with the subtree strategy moves files under another directory"));
      }
      if (sub === "fetch" || sub === "pull") {
        const FETCH_VAL = /^(--depth|--deepen|--shallow-since|--shallow-exclude|-j|--jobs|--refmap|-o|--server-option|--negotiation-tip|--recurse-submodules-default|--submodule-prefix|--filter|-s|--strategy|-X|--strategy-option|--sort|--upload-pack)$/;
        let repo;
        for (let m = 0; m < rest.length; m++) {
          const x = rest[m];
          if (x === "--") { repo = ws[k + 2 + m]; break; }
          if (x.startsWith("-")) { if (!x.includes("=") && FETCH_VAL.test(x)) m += 1; continue; }
          repo = ws[k + 1 + m];
          break;
        }
        const rt = repo === undefined ? undefined : String(repo.text ?? "");
        if (repo !== undefined && (repo.dollar || /:\/\/|^[^\s\/:]+@[^\s:]+:|^[A-Za-z0-9._-]{2,}:|^[.\/\\~]|^[A-Za-z]:[\\/]|[\\/]|^ext::/i.test(rt))) out.push(unknown("git " + sub + " brings in content from a repository given on the command line"));
      }
    } else if (names.some((n) => /^(npm|pnpm|yarn|bun)$/.test(n))) {
      const tool = names.find((n) => /^(npm|pnpm|yarn|bun)$/.test(n));
      const nonOpt = txt.filter((x) => !x.startsWith("-"));
      const c0 = (nonOpt[0] ?? "").toLowerCase();
      const c1 = (nonOpt[1] ?? "").toLowerCase();
      if (tool === "yarn") {
        const home = txt.some((x) => x === "-H" || x === "--home");
        if ((c0 === "config" && /^(set|unset|delete)$/.test(c1) && !home) || (c0 === "set" && c1 === "version") || (c0 === "plugin" && /^(import|remove)$/.test(c1)) || (c0 === "policies" && c1 === "set-version")) {
          out.push("writes package-manager config that runs code outside the sandbox (yarn " + c0 + " " + c1 + ": .yarnrc.yml / .yarn/)");
        }
      } else if ((tool === "npm" || tool === "pnpm") && (c0 === "config" || c0 === "c" || (tool === "npm" && (c0 === "set" || c0 === "delete")))) {
        const op = c0 === "set" || c0 === "delete" ? c0 : c1;
        const project = txt.some((x, i) => /^--location=project$/.test(x) || ((x === "--location" || x === "-L") && txt[i + 1] === "project"));
        if (/^(set|delete|rm|edit|fix)$/.test(op) && project) out.push("writes package-manager config that runs code outside the sandbox (" + tool + " config " + op + " --location project: .npmrc)");
      }
    }
  }
  return out;
}

/** 写目标里有不在盘符位置的冒号（NTFS 备用流 f::$DATA、盘符相对 C:x）：Windows 上可能其实写在工作区里。 */
function sbColonTarget(command, reason) {
  const listed = (/\((.*)\)$/s.exec(reason)?.[1] ?? "").split(", ").map((text) => ({ text }));
  for (const t of [...sbSegments(command).flatMap((seg) => seg.redirs), ...listed]) {
    const x = t.text;
    if (!x.includes(":") || /^[a-z][a-z0-9+.-]*:\/\//i.test(x)) continue;
    if (/^[A-Za-z]:[\\/][^:]*$/.test(x)) continue;
    return true;
  }
  return false;
}
/** [P1-1] cacheable === false 的命令：把分类器没解析写目标的部分展开再判；判不出就问。 */
function sandboxOpaqueReasons(command, cls, where, depth) {
  const unknown = (r) => "its write targets cannot be determined from the command line (" + r + "), so it may write a path other tools run as code or config outside the sandbox";
  if (depth >= SB_DEPTH_MAX) return [unknown("nested too deeply")];
  const hasCd = /(^|[^A-Za-z0-9_.-])(cd|pushd|popd)([^A-Za-z0-9_.-]|$)/.test(command);
  const out = [];
  const handle = new Set();
  for (const r of cls.reasons) {
    if (OPAQUE_WRITE_REASON.test(r) || /changes git config/.test(r)) continue; // 上面已经问
    if (/^git /.test(r) && SB_GIT_ASK.test(r)) { out.push(r); continue; }
    if (/^defines a function$/.test(r)) { if (hasCd) out.push(unknown("a function body runs after a cd")); continue; }
    // Windows 上 package.json::$DATA、.git::$INDEX_ALLOCATION\\hooks、C:x 这类带冒号的写目标：分类器按「工作区外」处理，
    // 实际却落在工作区里（沙箱不拦）→ 不能当工作区外放过
    if (/^writes outside the workspace/.test(r) && sbColonTarget(command, r)) { out.push(unknown("a write target with a drive-relative or NTFS-stream ':' path")); continue; }
    if (SB_IGNORE.some((re) => re.test(r))) continue;
    // node --test / node --run <script>：跑工作区里的测试文件 / package.json 脚本，与 npm test 一样交给沙箱（stdin 喂程序的另算）
    if (/^(node|nodejs) reads its program from stdin or a hidden source$/.test(r) && /(^|[\s;&|(])(node|nodejs)(\.exe)?\s+(--test(=\S*)?|--run\s+[\w:.-]+)(\s+[\w./*:=-]+)*\s*($|[;&|)])/.test(command) && !/[<|]/.test(command)) continue;
    if (remoteRiskReasons(command).includes(r) || /publish|changes a published package|changes a crate|changes a gem|GitHub release|package\.json scripts/.test(r)) { out.push(r); continue; }
    if (/^command substitution /.test(r)) { handle.add("subst"); continue; }
    if (/^(runs another shell|wrapper command|eval executes|trap executes|find -delete\/-exec\/-fprint$)/.test(r) || / is always confirmed$/.test(r) || / with inline code \/ preloaded modules$/.test(r) || / downloads and runs a package$/.test(r)) { handle.add("seg"); continue; }
    out.push(unknown(r));
  }
  if (out.length > 0) return out;
  if (handle.has("subst")) {
    const bodies = substitutionBodies(command);
    if (bodies === undefined) return [unknown("command substitution that cannot be parsed")];
    const inner = hasCd ? { ...where, cwd: undefined } : where;
    for (const b of bodies) out.push(...sandboxAskReasons(b, inner, depth + 1));
    if (out.length > 0) return out;
  }
  if (!handle.has("seg")) return out;
  // 逐段找第一个要展开的简单命令，改写原文后整条再判（保留 cd 等上下文）
  for (const seg of sbSegments(command)) {
    const hw = seg.words[seg.head];
    if (hw === undefined) continue;
    const names = sbNames(hw);
    const lc = names[names.length - 1] ?? "";
    const args = seg.words.slice(seg.head + 1);
    const last = seg.words[seg.words.length - 1];
    const rewrite = (text, from = hw.start, to = sbEnd(last)) => sandboxAskReasons(command.slice(0, from) + text + command.slice(to), where, depth + 1);
    if (names.some((n) => SB_PURE_WRAPPERS[n])) {
      const spec = SB_PURE_WRAPPERS[names.find((n) => SB_PURE_WRAPPERS[n])];
      const k = sbSkipOptions(args, 0, spec);
      if (k < 0) return [unknown("wrapper " + lc + " with options that are not understood")];
      if (k >= args.length) return rewrite(":");
      return rewrite("", hw.start, args[k].start);
    }
    if (names.some((n) => SB_PKG_EXEC[n]) && args.length && SB_PKG_EXEC[names.find((n) => SB_PKG_EXEC[n])].test(args[0].text)) {
      const k = sbSkipOptions(args, 1, SB_PURE_WRAPPERS.npx);
      if (k < 0) return [unknown(lc + " " + args[0].text + " with options that are not understood")];
      if (k >= args.length) return rewrite(":");
      return rewrite("", hw.start, args[k].start);
    }
    if (names.includes("xargs")) {
      let repl;
      let k = 0;
      for (; k < args.length; k++) {
        const x = args[k].text;
        if (args[k].dollar) return [unknown("xargs options use shell expansion")];
        if (x === "--") { k += 1; break; }
        if (!x.startsWith("-")) break;
        if (x === "-I") { repl = args[k + 1]?.text; k += 1; continue; }
        if (/^-I./.test(x)) { repl = x.slice(2); continue; }
        if (x === "-i" || x === "--replace") { repl = "{}"; continue; }
        if (/^-i./.test(x)) { repl = x.slice(2); continue; }
        if (/^--replace=/.test(x)) { repl = x.slice(10); continue; }
        if (SB_XARGS.flags.test(x) || SB_XARGS.eq.test(x)) continue;
        if (SB_XARGS.val.test(x)) { k += 1; continue; }
        return [unknown("xargs option " + x + " not understood")];
      }
      if (k >= args.length) return rewrite(":");
      const inner = args.slice(k);
      const text = sbInnerText(inner, repl) + (repl === undefined ? " " + SB_PLACEHOLDER : "");
      return rewrite(text);
    }
    if (names.includes("find") && args.some((t) => /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/.test(t.text))) {
      if (args.some((t) => /^-(fprint0?|fprintf|fls)$/.test(t.text))) return [unknown("find -fprint / -fls writes a file")];
      const blocks = [];
      for (let k = 0; k < args.length; k++) {
        const m = /^-(exec|execdir|ok|okdir)$/.exec(args[k].text);
        if (!m) continue;
        const end = args.findIndex((t, j) => j > k && (t.text === ";" || t.text === "+"));
        if (end < 0) return [unknown("find -" + m[1] + " without a terminator")];
        const inner = args.slice(k + 1, end);
        if (inner.length === 0) return [unknown("find -" + m[1] + " without a command")];
        const body = sbInnerText(inner, "{}");
        blocks.push("( " + (/dir$/.test(m[1]) ? "cd " + SB_PLACEHOLDER + " && " : "") + body + " )");
        k = end;
      }
      return rewrite(blocks.length ? "{ " + blocks.join("; ") + "; }" : ":");
    }
    if (names.some((n) => SB_POSIX_SHELLS.has(n))) {
      let k = 0;
      let cmode = false;
      let stdin = false;
      for (; k < args.length; k++) {
        const t = args[k];
        const x = t.text;
        if (t.dollar) return [unknown(lc + " options use shell expansion")];
        if (x === "--" || x === "-") { k += 1; break; }
        if (/^--(norc|noprofile|posix|login|noediting|restricted|verbose|debugger|dump-strings|pretty-print)$/.test(x)) continue;
        if (/^--(rcfile|init-file)$/.test(x)) { k += 1; continue; }
        if (/^[-+][a-zA-Z]+$/.test(x)) {
          if (/[^ceuxvfnhabkmptBCEHPTlrsoO]/.test(x.slice(1))) return [unknown(lc + " option " + x + " not understood")];
          if (x[0] === "-" && x.includes("c")) cmode = true;
          if (x[0] === "-" && x.includes("s")) stdin = true;
          if (/[oO]/.test(x)) k += 1;
          continue;
        }
        if (x.startsWith("-")) return [unknown(lc + " option " + x + " not understood")];
        break;
      }
      if (cmode) {
        const script = args[k];
        if (script === undefined) return [unknown(lc + " -c without a command string")];
        return rewrite("( " + script.text + "\n)");
      }
      if (stdin || k >= args.length) return [unknown(lc + " reads its commands from stdin")];
      return rewrite(":"); // bash script.sh：跑工作区里的脚本文件，与 node script.js 一样交给沙箱
    }
    if (names.includes("eval")) {
      if (args.some((t) => t.dollar || t.ansiEscape)) return [unknown("eval arguments use shell expansion")];
      return rewrite(args.length ? "{ " + args.map((t) => t.text).join(" ") + "\n}" : ":");
    }
    if (names.includes("trap")) {
      const action = args.find((t) => !/^-[lp-]?$/.test(t.text) || t.quoted);
      if (action === undefined || action.text === "" || action.text === "-") { /* 列出 / 重置 */ }
      else {
        if (action.dollar || action.ansiEscape) return [unknown("trap action uses shell expansion")];
        // trap 的动作在以后（退出 / 收到信号时）才跑，那时的当前目录不一定是现在的：命令里有 cd 时按目录未知判定
        const r = sandboxAskReasons(action.text, hasCd ? { ...where, cwd: undefined } : where, depth + 1);
        if (r.length) return r;
      }
      return rewrite(":");
    }
    if (INTERPRETER_RE.test(lc) && cls.reasons.includes(lc + " with inline code / preloaded modules")) {
      if (sbTrivialInline(seg)) return rewrite(":");
      return [unknown(lc + " with inline code")];
    }
    if (ALWAYS_DANGEROUS.has(lc) || names.some((n) => ALWAYS_DANGEROUS.has(n))) {
      const r = sbAlwaysConfirmed(names.find((n) => ALWAYS_DANGEROUS.has(n)) ?? lc, seg);
      if (r.ask) return [unknown(r.ask)];
      return rewrite(r.text ?? ":");
    }
  }
  // 原因里点了名、却在各段里找不到对应的命令（写法太绕）：判不出 → 问
  return [unknown(cls.reasons.find((r) => !SB_IGNORE.some((re) => re.test(r))) ?? "unrecognised construct")];
}

/** 会话的完整沙箱策略（mode / workspaceRoot / sessionId …）；拿不到时 undefined。 */
function sandboxPolicyOf(ctx, exec, mode) {
  if (!exec || exec.agent === undefined) return undefined;
  const policy = serviceOf(ctx, exec, "sandboxPolicy");
  if (policy === undefined || typeof policy.resolve !== "function") return undefined;
  try {
    const r = policy.resolve({ session: exec.agent.session, ...(mode !== undefined ? { mode } : {}) });
    if (!r || typeof r.mode !== "string" || !SANDBOX_MODE_ORDER.includes(r.mode) || typeof r.workspaceRoot !== "string" || r.workspaceRoot === "") return undefined;
    return r;
  } catch (error) {
    return undefined;
  }
}

/** confine 结果是否可用（与 dsh-ops session-execution 的校验相同：enforcement 必须是 full / partial，argv 非空）。 */
function validConfinement(c) {
  return Boolean(c && Array.isArray(c.argv) && c.argv.length > 0 && c.argv.every((x) => typeof x === "string") && (c.enforcement === "full" || c.enforcement === "partial"));
}

/** 失败的结果是否命中当前后端的拒绝方言（@deepseek-ai/dsh-sandbox matchesSignature）。 */
export function matchesSignature(exitCode, stderr, signatures) {
  if (exitCode === 0 || exitCode === null || exitCode === undefined) return false;
  const text = String(stderr ?? "").toLowerCase();
  return (signatures ?? []).some((s) => typeof s === "string" && s.trim() !== "" && text.includes(s.toLowerCase()));
}

/** 沙箱 runner 自己失败（命令根本没跑）：@deepseek-ai/dsh-sandbox classifyRunnerFailure。 */
export function classifyRunnerFailure(exitCode, stderr, rules) {
  if (exitCode === null || exitCode === undefined || exitCode === 0) return undefined;
  const lines = String(stderr ?? "").split(/\r?\n/);
  for (const rule of rules ?? []) {
    if (Array.isArray(rule.allowedExitCodes) && !rule.allowedExitCodes.includes(exitCode)) continue;
    const info = new Set((rule.informationalLines ?? []).map((l) => String(l).toLowerCase()));
    const fatal = (rule.fatalSignatures ?? []).filter((s) => typeof s === "string" && s.trim().length > 0).map((s) => s.toLowerCase());
    for (const line of lines) {
      const l = line.toLowerCase();
      if (info.has(l)) continue;
      if (fatal.some((s) => l.includes(s))) return { detail: line };
    }
  }
  return undefined;
}

/**
 * 每个插件实例一份的沙箱状态：记下退回原因（同一原因只记一次日志），以及 runner 已被证明起不来（之后的调用直接退回分类器）。
 */
export class SandboxState {
  constructor(log) {
    this.log = log;
    this.logged = new Set();
    this.broken = undefined;
    this.confinedOnce = false;
  }
  note(level, key, message) {
    if (this.logged.has(key)) return;
    this.logged.add(key);
    if (this.log) this.log(level, message);
  }
}

/**
 * 决定这次调用怎么跑：
 *   { kind: "fallback", reason }                 → 走命令分类器审批（c222b8a 原样）
 *   { kind: "direct", mode, policy }              → 完全访问（会话本身，或升级批准到 danger-full-access）：不包裹直接跑
 *   { kind: "confined", mode, policy, sandbox }   → confine 后在沙箱里跑
 */
export function sandboxRoute(ctx, cfg, exec, state) {
  if (cfg.sandbox === "off") return { kind: "fallback", reason: "config.sandbox=off (or DSH_FL_BASH_SANDBOX=0)" };
  if (state && state.broken) return { kind: "fallback", reason: state.broken };
  const sandbox = serviceOf(ctx, exec, "sandbox");
  if (sandbox === undefined || typeof sandbox.confine !== "function") return { kind: "fallback", reason: "no ctx.sandbox provider in this composition" };
  const policy = sandboxPolicyOf(ctx, exec);
  if (policy === undefined) return { kind: "fallback", reason: "could not resolve the session sandbox policy (no agent / ctx.sandboxPolicy)" };
  return { kind: policy.mode === "danger-full-access" ? "direct" : "confined", mode: policy.mode, policy, sandbox };
}

// ── 工具定义 ────────────────────────────────────────────────────────────────────────────────
export const DESCRIPTION = [
  "Run a Bash-syntax command or script on Windows (flash-sh, a fast built-in Bash-compatible shell; no Git Bash/WSL needed).",
  "Supports: quotes/escapes, $var ${var:-x} ${#v} ${v%x} ${v//a/b} ${v:1:2}, $(...) `...` $((...)), globs, {a,b} {1..5},",
  "| && || ; &, redirects > >> < 2> 2>&1 &> <<EOF <<'EOF' <<<, <(cmd), if/elif/else, for/while/until/case, functions, local,",
  "arrays (indexed/assoc), [[ ]] incl =~, test/[ ], read, printf, set -euo pipefail, trap EXIT, source, BASH_SOURCE, FUNCNAME.",
  "Built-in subsets: ls cat head tail wc sort uniq cut tr grep(-E -F -r -n -o -i -v -l -c -b -I -A/-B) sed(-E -n -i) awk(no gensub/strftime/asort) jq(PATH jq preferred) diff(-u -q -r -N -B)",
  "cmp find(-name -type -L -exec) xargs mkdir rm cp mv touch basename dirname seq tee env date sleep realpath mktemp tac paste comm nl fold join split shuf du nproc base64 md5sum sha256sum.",
  "No fg/bg. bash/sh self-forward to flash-sh; Windows apps (git, node, python, npm...) run via PATH (; and : work); output is UTF-8.",
  "Paths: use / ; C:\\x and /c/x both work; ~ is user profile; /tmp maps to temp dir (incl. workdir); pwd/mktemp/realpath print /c/... style.",
  "Each call is a fresh non-interactive shell (no stdin) in the session workspace; exit code, stdout and stderr are returned.",
  "May run under the DSH file sandbox: a blocked write shows `[sandbox: file access denied under <mode> mode]`; do not work around it,",
  "retry the exact command once with sandbox_permissions + justification (asks the user) or keep writes in the workspace.",
].join(" ");

export const OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["exitCode", "stdout", "stderr", "timedOut", "truncated"],
  properties: {
    exitCode: { type: "integer" },
    stdout: { type: "string" },
    stderr: { type: "string" },
    timedOut: { type: "boolean" },
    truncated: { type: "boolean" },
    spillPath: { type: "string" },
    stderrSpillPath: { type: "string" },
    error: { type: "string" },
    sandbox: {
      type: "object",
      additionalProperties: false,
      required: ["mode", "denied"],
      properties: { mode: { type: "string" }, denied: { type: "boolean" }, enforcement: { type: "string" }, escalation: { type: "boolean" } },
    },
  },
});

export function renderResult(v) {
  let body = v.stdout ?? "";
  if (v.stderr) {
    if (body.length > 0 && !body.endsWith("\n")) body += "\n";
    body += "[stderr]\n" + v.stderr;
  }
  if (body.length === 0) body = "(no output)";
  const marks = [];
  if (v.truncated) {
    const files = [v.spillPath, v.stderrSpillPath].filter(Boolean);
    marks.push("[output truncated (head and tail kept); full output: " + (files.length ? files.join(" , ") : "(unavailable)") + "]");
  }
  if (v.error) marks.push("[error: " + v.error + "]");
  if (v.timedOut) marks.push("[timed out; process tree killed]");
  if (v.exitCode !== 0) marks.push("[exit code: " + v.exitCode + "]");
  if (v.sandbox && v.sandbox.denied) {
    marks.push(sandboxDenialMarker(v.sandbox.mode));
    if (v.sandbox.escalation) marks.push(ESCALATION_HINT);
  }
  return [body, ...marks].join("\n");
}

function serviceOf(ctx, exec, svc) {
  // 先看调用方 agent 的作用域（预设可能把服务挂在 agent 平面），再看本插件所在的 profile 根
  const candidates = [exec && exec.agent && exec.agent.ctx, ctx];
  for (const c of candidates) {
    try {
      const s = c && typeof c.get === "function" ? c.get(svc) : undefined;
      if (s !== undefined && s !== null) return s;
    } catch (error) {}
  }
  return undefined;
}

function cwdOf(agent) {
  const s = agent && agent.session;
  const c = (s && (s.cwd || s.workspace || (s.header && s.header.cwd))) || (agent && agent.cwd);
  return typeof c === "string" && c.length > 0 ? c : undefined;
}

/** 两个目录里更窄的那个（一个在另一个里面时取里面的）；互不包含时 undefined（= 没有工作区，一切都算工作区外）。 */
function narrowerWorkspace(a, b) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const P = /^[A-Za-z]:[\\/]|^[\\/]{2}/.test(a) ? path.win32 : path;
  const within = (root, p) => { const rel = P.relative(P.resolve(root), P.resolve(p)); return rel === "" || (!rel.startsWith("..") && !P.isAbsolute(rel)); };
  if (within(a, b)) return b;
  if (within(b, a)) return a;
  return undefined;
}

/** 会话的根目录：沙箱策略的 workspaceRoot（= 会话创建时的 cwd），拿不到时用会话头里的 cwd；都没有返回 undefined。 */
function sessionRootOf(ctx, exec) {
  const p = sandboxPolicyOf(ctx, exec);
  if (p && typeof p.workspaceRoot === "string" && p.workspaceRoot !== "") return p.workspaceRoot;
  const h = exec && exec.agent && exec.agent.session && exec.agent.session.header;
  return h && typeof h.cwd === "string" && h.cwd !== "" ? h.cwd : undefined;
}

async function resolveCwd(ctx, exec) {
  if (exec && exec.agent !== undefined) {
    const service = serviceOf(ctx, exec, "workingDirectory");
    if (service !== undefined && typeof service.ensure === "function") {
      try {
        const dir = await service.ensure(exec.agent, exec.signal);
        if (typeof dir === "string" && dir.length > 0) return dir;
      } catch (error) {}
    }
  }
  return cwdOf(exec && exec.agent);
}

/** 会话当前的沙箱模式（read-only / workspace-write / danger-full-access）；拿不到时 undefined。 */
function sandboxModeOf(ctx, exec) {
  if (!exec || exec.agent === undefined) return undefined;
  const policy = serviceOf(ctx, exec, "sandboxPolicy");
  if (policy === undefined || typeof policy.resolve !== "function") return undefined;
  try {
    const r = policy.resolve({ session: exec.agent.session });
    return r && typeof r.mode === "string" ? r.mode : undefined;
  } catch (error) {
    return undefined;
  }
}

/**
 * 这次调用要不要审批。失败即关闭：approval 不是 off 时，拿不到会话模式（undefined）一律要审批。
 *   sandboxed（默认）：会话不是 danger-full-access 就审批；read-only：只在只读会话审批；off：从不。
 */
export function needsApproval(approval, mode) {
  if (approval === "off") return false;
  if (mode === undefined || mode === null || mode === "") return true;
  if (approval === "read-only") return mode === "read-only";
  return mode !== "danger-full-access";
}

function errorText(error) {
  return String((error && error.message) || error).split("\n")[0];
}

/** 审批闸：返回时表示可以执行；任何异常路径都抛错（＝不执行）。 */
export async function gate(ctx, cfg, exec, command, where, memory, log) {
  const mode = sandboxModeOf(ctx, exec);
  if (!needsApproval(cfg.approval, mode)) return { asked: false, mode };
  const modeText = mode === undefined ? "unknown (could not read the session permission mode)" : mode;
  // [perf] 只读结果只在「会话模式读得到且按会话记忆」时用得上；否则跳过只读判定（readOnly 恒为 false，只会更严）
  const wantReadOnly = mode !== undefined && cfg.approvalMemory === "session";
  const cls = classifyCommand(command, wantReadOnly ? where : { ...where, readOnly: false });
  const session = exec && exec.agent ? exec.agent.session : undefined;
  // 只读免审批：会话模式必须读得到（拿不到 → 照旧审批）；approvalMemory=off（每次都问）时不放行
  if (cls.readOnly && mode !== undefined && cfg.approvalMemory === "session") return { asked: false, mode, readOnly: true };
  const remember = cfg.approvalMemory === "session" && cls.cacheable && session !== undefined;
  const rules = remember ? approvalRules(cls) : [];
  if (remember && memory.hasAll(session, rules)) return { asked: false, mode, remembered: cls.key };
  const approval = serviceOf(ctx, exec, "approval");
  if (approval === undefined || typeof approval.request !== "function" || !exec || exec.agent === undefined) {
    throw new Error("fl_bash: not run — this call needs user approval (session mode: " + modeText + "; fl_bash is not sandboxed) but no approval channel is available");
  }
  const scopeNote = remember
    ? "Approving also stops asking, for the rest of this session, about " +
      [(() => { const hs = [...cls.heads, ...(cls.subcommands ?? [])]; return hs.length ? "the command" + (hs.length > 1 ? "s " : " ") + hs.join(", ") : ""; })(), [...cls.features.filter((f) => f === "|"), ...(cls.boundFeatures ?? [])].map((f) => { const at = f.indexOf("@"); return at > 0 ? (FEATURE_TEXT[f.slice(0, at)] ?? f.slice(0, at)) + " by " + f.slice(at + 1) : FEATURE_TEXT[f] ?? f; }).join(", ")].filter(Boolean).join(" and ") +
      ": later commands that only use already-approved command names and features run without asking (dangerous commands are still confirmed every time)."
    : "This command will be confirmed every time" + (cls.reasons.length ? ": " + cls.reasons.join("; ") : "") + ".";
  let outcome;
  try {
    outcome = await approval.request({
      agent: exec.agent,
      toolName: TOOL_NAME,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      ...approvalText({ kind: "fallback", command, detail: "fl_bash runs outside the DSH sandbox (session mode: " + modeText + "). " + scopeNote, reasons: [...(() => { try { return remoteRiskReasons(command); } catch (error) { return []; } })(), ...cls.reasons], remember, scope: { names: [...cls.heads, ...(cls.subcommands ?? [])], features: [...cls.features.filter((f) => f === "|"), ...(cls.boundFeatures ?? [])] }, mode }),
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    });
  } catch (error) {
    throw new Error("fl_bash: not run — the approval request failed (" + errorText(error) + "); fl_bash refuses to run without an explicit approval");
  }
  if (outcome !== "allowed-once") {
    throw new Error("fl_bash: not run — approval " + String(outcome) + " (session mode: " + modeText + "; fl_bash is not sandboxed)");
  }
  if (remember && memory.addAll(session, rules) && log) log("info", "session approval remembered for: " + rules.join(", "));
  return { asked: true, mode, remembered: remember ? cls.key : undefined };
}

// ── 输出捕获：头尾有界 ＋ 磁盘溢出 ────────────────────────────────────────────────────────────
const spillState = { dir: undefined, dirError: undefined, used: 0, seq: 0, files: [] };

/** 测试用：重置 spill 状态（目录 / 总量计数）。 */
export function _resetSpill(opts = {}) {
  spillState.dir = opts.dir;
  spillState.dirError = undefined;
  spillState.used = opts.used ?? 0;
  spillState.files = [];
}
export function spillUsage() {
  return { dir: spillState.dir, used: spillState.used, cap: SPILL_TOTAL_CAP };
}

function evictOldSpills(needBytes) {
  while (spillState.used + needBytes > SPILL_TOTAL_CAP && spillState.files.length > 0) {
    const old = spillState.files.shift();
    try { fs.unlinkSync(old.file); } catch (error) {}
    spillState.used = Math.max(0, spillState.used - old.size);
  }
}

function spillDir() {
  if (spillState.dir !== undefined) return spillState.dir;
  spillState.dir = fs.mkdtempSync(path.join(os.tmpdir(), SPILL_PREFIX));
  try { fs.chmodSync(spillState.dir, 0o700); } catch (error) {}
  // 宿主进程退出时删掉本进程自己的 spill 目录（只删 spill 日志与空目录；别的 DSH 进程各有各的 mkdtemp 目录，互不影响）。
  // 进程被强杀时来不及删的，下次启动由 cleanupStaleSpills 按 24 小时清掉（0.1.2 实机报告 P3）。
  // 若需要退出后保留 spill 日志排错，可设置环境变量 DSH_FL_BASH_KEEP_SPILL=1。
  const own = spillState.dir;
  process.once("exit", () => {
    if (process.env.DSH_FL_BASH_KEEP_SPILL === "1") return;
    try { removeSpillDir(own); } catch (error) {}
  });
  return spillState.dir;
}

const SPILL_FILE = /^([0-9a-f]{32}|\d+-\d+-\d+-[0-9a-f]{6})\.(stdout|stderr)\.log$/;

/**
 * 删掉一个 spill 目录：名字须以 SPILL_PREFIX 开头、是真目录（不是链接）、里面只有 spill 日志文件；
 * 逐个 unlink 再 rmdir，不递归。混进了别的东西就不动，返回 false。
 */
export function removeSpillDir(dir) {
  if (typeof dir !== "string" || !ownSpillName(path.basename(dir))) return false;
  let st;
  try { st = fs.lstatSync(dir); } catch (error) { return false; }
  if (!st.isDirectory() || st.isSymbolicLink()) return false;
  const inner = fs.readdirSync(dir, { withFileTypes: true });
  if (!inner.every((f) => f.isFile() && SPILL_FILE.test(f.name))) return false;
  for (const f of inner) fs.unlinkSync(path.join(dir, f.name));
  fs.rmdirSync(dir);
  return true;
}

/**
 * 删掉 root 下本插件留下、修改时间早于 maxAgeMs 的 spill 目录；返回删掉的路径。
 * 只删「看起来确实是自己的」：名字以 SPILL_PREFIX 开头的真目录（不是符号链接 / 联接点）、
 * POSIX 上属主是当前用户、里面只有 spill 日志文件（名字符合 SPILL_FILE 的普通文件）；
 * 逐个 unlink 再 rmdir，不做递归删除——目录里混进了别的东西就整个跳过。
 */
export function cleanupStaleSpills(root = os.tmpdir(), maxAgeMs = SPILL_MAX_AGE_MS, now = Date.now()) {
  const removed = [];
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (error) { return removed; }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  for (const e of entries) {
    if (!ownSpillName(e.name)) continue;
    const p = path.join(root, e.name);
    if (p === spillState.dir) continue;
    try {
      const st = fs.lstatSync(p);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (uid !== undefined && st.uid !== uid) continue;
      if (now - st.mtimeMs <= maxAgeMs) continue;
      const inner = fs.readdirSync(p, { withFileTypes: true });
      if (!inner.every((f) => f.isFile() && SPILL_FILE.test(f.name))) continue;
      for (const f of inner) fs.unlinkSync(path.join(p, f.name));
      fs.rmdirSync(p);
      removed.push(p);
    } catch (error) {}
  }
  return removed;
}

/** 从 buf 的 end 往回退到 UTF-8 字符边界（不把多字节字符切开）。 */
export function utf8HeadEnd(buf, end) {
  if (end >= buf.length) return buf.length;
  let i = end;
  while (i > 0 && (buf[i] & 0xc0) === 0x80) i -= 1; // buf[i] 是续字节 → 字符从更前面开始
  return i;
}
/** 从 start 往后跳到下一个字符开头。 */
export function utf8TailStart(buf, start) {
  let i = Math.max(0, start);
  while (i < buf.length && (buf[i] & 0xc0) === 0x80) i += 1;
  return i;
}

export class Capture {
  constructor(limit, label) {
    this.limit = Math.max(2, limit);
    this.label = label;
    this.pre = [];        // 头 limit 个字节（未超限时就是全部）
    this.preSize = 0;
    this.tail = [];       // 最近的字节（环形，≤ limit/2 ＋ 一个块）
    this.tailSize = 0;
    this.total = 0;
    this.fd = undefined;
    this.file = undefined;
    this.spilledBytes = 0;
    this.spillRecorded = false;
    this.spillError = undefined;
    this.spillCapped = false;
    this.lastBytes = Buffer.alloc(0); // 最后 512 字节，用来找超时标记
    this.sawTimeoutMark = false;      // 增量流式匹配超时标记（防止末尾 >512 B 刷屏顶掉标记）
    this.markWindow = "";             // 跨分块重叠窗口（≤ 256 字符）
  }
  get truncated() { return this.total > this.limit; }
  openSpill() {
    evictOldSpills(1);
    if (spillState.used >= SPILL_TOTAL_CAP) {
      this.spillCapped = true;
      return;
    }
    try {
      const openInDir = () => {
        const dir = spillDir();
        spillState.seq += 1;
        // 文件名只含 128 位随机数（不带 pid / 时间 / 序号，猜不到）；目录本身是 mkdtemp 的 0700 目录，文件用 O_EXCL 0600 新建
        const file = path.join(dir, crypto.randomBytes(16).toString("hex") + "." + this.label + ".log");
        return { file, fd: fs.openSync(file, "wx", 0o600) };
      };
      let opened;
      try {
        opened = openInDir();
      } catch (error) {
        // 长跑进程超过 24h 后，若其他进程的 cleanupStaleSpills 删掉了本进程的空 spill 目录，重新创建并重试一次
        if (error && error.code === "ENOENT") {
          spillState.dir = undefined;
          opened = openInDir();
        } else {
          throw error;
        }
      }
      this.file = opened.file;
      this.fd = opened.fd;
      const head = Buffer.concat(this.pre);
      this.write(head);
    } catch (error) {
      this.spillError = errorText(error);
      this.fd = undefined;
      this.file = undefined;
    }
  }
  write(buf) {
    if (this.fd === undefined || buf.length === 0) return;
    evictOldSpills(buf.length);
    const room = SPILL_TOTAL_CAP - spillState.used;
    if (room <= 0) { this.capSpill(); return; }
    const part = buf.length > room ? buf.subarray(0, room) : buf;
    try {
      fs.writeSync(this.fd, part);
      spillState.used += part.length;
      this.spilledBytes += part.length;
    } catch (error) {
      this.spillError = errorText(error);
      this.closeSpill();
      return;
    }
    if (part.length < buf.length) this.capSpill();
  }
  capSpill() {
    if (this.fd === undefined) return;
    try { fs.writeSync(this.fd, Buffer.from("\n[flash-sh: spill stopped at the " + (SPILL_TOTAL_CAP >> 20) + " MB cap]\n")); } catch (error) {}
    this.spillCapped = true;
    this.closeSpill();
  }
  closeSpill() {
    if (this.fd === undefined) return;
    try { fs.closeSync(this.fd); } catch (error) {}
    this.fd = undefined;
  }
  push(buf) {
    const before = this.total;
    this.total += buf.length;
    // 流式检测超时标记（仅限 stderr/非 stdout，保留 256 字符跨块窗口，避免子进程末尾输出 >512 B 挤掉标记）
    if (this.label !== "stdout" && !this.sawTimeoutMark && buf.length > 0) {
      const text = this.markWindow + buf.toString("utf8");
      if (TIMEOUT_MARK.test(text)) {
        this.sawTimeoutMark = true;
        this.markWindow = "";
      } else {
        this.markWindow = text.length > 256 ? text.slice(-256) : text;
      }
    }
    // 最后 512 字节
    this.lastBytes = Buffer.concat([this.lastBytes, buf.length > 512 ? buf.subarray(buf.length - 512) : buf]);
    if (this.lastBytes.length > 512) this.lastBytes = this.lastBytes.subarray(this.lastBytes.length - 512);
    // 头
    if (this.preSize < this.limit) {
      const take = buf.subarray(0, this.limit - this.preSize);
      this.pre.push(take);
      this.preSize += take.length;
    }
    // 尾
    this.tail.push(buf);
    this.tailSize += buf.length;
    const keep = Math.ceil(this.limit / 2);
    while (this.tail.length > 1 && this.tailSize - this.tail[0].length >= keep) this.tailSize -= this.tail.shift().length;
    // 溢出到磁盘
    if (before <= this.limit && this.total > this.limit) {
      if (this.fd === undefined && this.file === undefined && this.spillError === undefined) this.openSpill();
      // pre 已经写入；本块超出 pre 的部分补上
      const inPre = Math.max(0, this.limit - before);
      this.write(buf.subarray(inPre));
    } else if (this.total > this.limit) {
      this.write(buf);
    }
  }
  finish() {
    this.closeSpill();
    if (this.file && !this.spillRecorded) {
      spillState.files.push({ file: this.file, size: this.spilledBytes });
      this.spillRecorded = true;
    }
  }
  text() {
    const pre = Buffer.concat(this.pre);
    if (!this.truncated) return pre.toString("utf8");
    const headBudget = Math.floor(this.limit / 2);
    const tailBudget = this.limit - headBudget;
    const head = pre.subarray(0, utf8HeadEnd(pre, headBudget));
    const all = Buffer.concat(this.tail);
    const tailBuf = all.subarray(utf8TailStart(all, all.length - tailBudget));
    const omitted = this.total - head.length - tailBuf.length;
    return head.toString("utf8") + "\n…[" + omitted + " bytes omitted]…\n" + tailBuf.toString("utf8");
  }
  endsWithTimeoutMark() {
    return this.sawTimeoutMark || TIMEOUT_MARK.test(this.lastBytes.toString("utf8"));
  }
}

/**
 * Windows 上杀整棵进程树的命令：用 %SystemRoot%\System32\taskkill.exe 的绝对路径（不走 PATH，防止被同名程序顶替），
 * 参数 /PID <pid> /T（连同子进程）/F（强制）。
 */
export function taskkillCommand(pid, env = process.env) {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR || "C:\\Windows";
  return { file: path.win32.join(root, "System32", "taskkill.exe"), args: ["/PID", String(pid), "/T", "/F"] };
}

function killTree(child, how) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const direct = () => { try { child.kill(how); } catch (error) {} };
  if (process.platform === "win32" && typeof child.pid === "number") {
    const { file, args } = taskkillCommand(child.pid);
    try {
      const k = spawn(file, args, { windowsHide: true, stdio: "ignore" });
      k.on("error", direct);
      // taskkill 失败（拒绝访问等）时退回直接杀；进程已经退出时它返回 128，再 kill 一次也无害
      k.on("exit", (code) => { if (code !== 0) direct(); });
      if (typeof k.unref === "function") k.unref();
      return;
    } catch (error) {
      direct();
      return;
    }
  }
  // POSIX（仅开发验证模式）：子进程是自己进程组的组长（spawn detached），杀整个组，孙进程一起走
  if (typeof child.pid === "number") {
    try { process.kill(-child.pid, how); return; } catch (error) {}
  }
  direct();
}

/** 杀掉之后最多再等这么久 close；还不来（孙进程攥着管道不放）就强行收尾，保证调用一定返回。 */
export const CLOSE_DEADLINE_MS = 3000;

/** 单预热待命进程空闲回收时限（毫秒）：超时无调用自动退出，不常驻占内存。 */
export const STANDBY_IDLE_MS = 60000;

const ACTIVE_STANDBY_POOLS = new Set();
let standbyExitHooked = false;
function ensureStandbyExitHook() {
  if (standbyExitHooked) return;
  standbyExitHooked = true;
  process.once("exit", () => {
    for (const p of [...ACTIVE_STANDBY_POOLS]) {
      try { p.dispose(true); } catch (error) {}
    }
  });
}

/** 将一次调用的参数编码为 FSH1 二进制帧（供 flash-sh --standby 从 stdin 读取）。 */
export function encodeStandbyFrame({ timeoutMs, cwd, command, env }) {
  const cwdBuf = Buffer.from(String(cwd ?? ""), "utf8");
  const cmdBuf = Buffer.from(String(command ?? ""), "utf8");
  const pairs = [];
  let envBytes = 0;
  if (env && typeof env === "object") {
    for (const k in env) {
      if (!Object.prototype.hasOwnProperty.call(env, k)) continue;
      const v = env[k];
      if (v === undefined || !k || k.includes("=") || k.includes("\0")) continue;
      const sv = String(v);
      if (sv.includes("\0")) continue;
      const kb = Buffer.from(k, "utf8");
      const vb = Buffer.from(sv, "utf8");
      pairs.push([kb, vb]);
      envBytes += 8 + kb.length + vb.length;
    }
  }
  const buf = Buffer.allocUnsafe(4 + 8 + 4 + cwdBuf.length + 4 + cmdBuf.length + 4 + envBytes);
  let off = 0;
  buf.write("FSH1", off, "ascii"); off += 4;
  buf.writeBigUInt64LE(BigInt(Math.max(0, Math.round(Number(timeoutMs) || 0))), off); off += 8;
  buf.writeUInt32LE(cwdBuf.length, off); off += 4;
  cwdBuf.copy(buf, off); off += cwdBuf.length;
  buf.writeUInt32LE(cmdBuf.length, off); off += 4;
  cmdBuf.copy(buf, off); off += cmdBuf.length;
  buf.writeUInt32LE(pairs.length, off); off += 4;
  for (const [kb, vb] of pairs) {
    buf.writeUInt32LE(kb.length, off); off += 4;
    kb.copy(buf, off); off += kb.length;
    buf.writeUInt32LE(vb.length, off); off += 4;
    vb.copy(buf, off); off += vb.length;
  }
  return buf;
}

const STANDBY_READY_MAGIC = Buffer.from("FSHR", "ascii");
const STANDBY_READY_TIMEOUT_MS = 5000;

/** 解析 `flash-sh --version` 输出，判断是否支持带 FSHR 就绪握手的 `--standby`（≥ 0.1.9）。 */
export function supportsStandbyVersion(versionText) {
  if (typeof versionText !== "string") return false;
  const m = versionText.match(/flash-sh\s+(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  return major > 0 || minor > 1 || (minor === 1 && patch >= 9);
}

/**
 * 单预热待命进程池（Phase 3 / 0.1.9 兼容加固）：
 * 每次命令结束后后台提前拉起 1 个干净的 `flash-sh --standby`（在系统临时目录挂起，不锁工作区目录；
 * 全程 unref 不阻塞宿主退出；60s 空闲自动回收）。
 * 兼容与安全约定：
 *   1) 仅对内置 exe（DEFAULT_BIN）直接启用；自定义 binPath / DSH_FL_BASH_BIN 会先异步探测
 *      `--version`，确认 ≥ 0.1.9 后才启用（旧版如 0.1.6 永不启动 --standby）；
 *   2) 待命进程就绪后向 stdout 写出 4 字节魔数 "FSHR"，收到并校验通过前 take() 返回 null，
 *      不会把未就绪或不支持的进程交给调用方；
 *   3) 任何通过 fl_bash 工具发起的调用均为非交互模式，插件从不向命令传 stdin：普通 `-c` 模式
 *      使用 `stdio: ["ignore", "pipe", "pipe"]`，`--standby` 模式在 exe 读完 FSH1 协议帧后
 *      立即把 fd 0 切到 NUL / /dev/null，两者下命令读到的 stdin 始终为 EOF。
 */
export class StandbyPool {
  constructor(bin, opts = {}) {
    this.bin = bin;
    this.idleMs = opts.idleMs ?? STANDBY_IDLE_MS;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? STANDBY_READY_TIMEOUT_MS;
    this.enabled = opts.enabled ?? (process.env.DSH_FL_BASH_NO_STANDBY !== "1" && process.env.DSH_FLASH_SH_NO_STANDBY !== "1");
    this.isBundled = opts.isBundled ?? (typeof bin === "string" && bin.length > 0 && path.resolve(bin) === path.resolve(DEFAULT_BIN));
    this.probeState = this.isBundled ? "ok" : "idle"; // "idle" | "probing" | "ok" | "unsupported"
    this.probeChild = null;
    this.probeTimer = undefined;
    this.probeGen = 0;
    this.slot = null;
    this.warmTimer = undefined;
    this.unsupported = false;
    this.disposed = false;
    this.hits = 0;
    this.misses = 0;
    if (this.enabled) {
      ensureStandbyExitHook();
      ACTIVE_STANDBY_POOLS.add(this);
    }
  }
  probeVersion() {
    if (!this.enabled || this.disposed || this.unsupported || this.probeState !== "idle") return;
    this.probeState = "probing";
    const gen = ++this.probeGen;
    let child;
    try {
      child = spawn(this.bin, ["--version"], {
        cwd: os.tmpdir(),
        env: childEnv(process.env),
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      this.probeState = "unsupported";
      this.unsupported = true;
      return;
    }
    this.probeChild = child;
    let out = "";
    let done = false;
    const finishProbe = (ok) => {
      if (done) return;
      done = true;
      if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
      if (this.probeChild === child) this.probeChild = null;
      if (this.disposed || this.probeGen !== gen) return;
      if (ok) {
        this.probeState = "ok";
        this.warm();
      } else {
        this.probeState = "unsupported";
        this.unsupported = true;
      }
    };
    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        if (out.length < 256) out += chunk.toString("utf8");
      });
      if (typeof child.stdout.unref === "function") child.stdout.unref();
    }
    child.on("error", () => finishProbe(false));
    child.on("close", (code) => finishProbe(code === 0 && supportsStandbyVersion(out)));
    if (typeof child.unref === "function") child.unref();
    this.probeTimer = setTimeout(() => {
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
      finishProbe(false);
    }, this.readyTimeoutMs);
    if (typeof this.probeTimer.unref === "function") this.probeTimer.unref();
  }
  scheduleWarm() {
    if (!this.enabled || this.disposed || this.unsupported || this.slot !== null || this.warmTimer !== undefined) return;
    if (this.probeState === "probing") return;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = undefined;
      if (this.probeState === "idle") this.probeVersion();
      else this.warm();
    }, 1);
    if (typeof this.warmTimer.unref === "function") this.warmTimer.unref();
  }
  warm() {
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (!this.enabled || this.disposed || this.unsupported || this.slot !== null) return false;
    if (this.probeState === "idle") {
      this.probeVersion();
      return false;
    }
    if (this.probeState !== "ok") return false;
    let child;
    try {
      child = spawn(this.bin, ["--standby"], {
        cwd: os.tmpdir(),
        env: childEnv(process.env),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      this.unsupported = true;
      return false;
    }
    const entry = {
      child,
      timer: undefined,
      readyTimer: undefined,
      ready: false,
      dead: false,
      onError: null,
      onExit: null,
      onStdinError: null,
      onReadyData: null,
    };
    const detach = () => {
      if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
      if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
      if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
      if (entry.onError) child.removeListener("error", entry.onError);
      if (entry.onExit) child.removeListener("exit", entry.onExit);
    };
    const drop = (markUnsupported) => {
      if (entry.dead) return;
      entry.dead = true;
      detach();
      if (this.slot === entry) this.slot = null;
      if (markUnsupported) this.unsupported = true;
    };
    let readyBuf = Buffer.alloc(0);
    entry.onReadyData = (chunk) => {
      if (entry.dead || entry.ready) return;
      readyBuf = readyBuf.length === 0 ? chunk : Buffer.concat([readyBuf, chunk]);
      if (readyBuf.length < STANDBY_READY_MAGIC.length) {
        if (STANDBY_READY_MAGIC.subarray(0, readyBuf.length).compare(readyBuf) !== 0) {
          drop(true);
          try { killTree(child, "SIGTERM"); } catch (error) {}
        }
        return;
      }
      if (readyBuf.length === STANDBY_READY_MAGIC.length && readyBuf.compare(STANDBY_READY_MAGIC) === 0) {
        if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
        child.stdout.removeListener("data", entry.onReadyData);
        entry.onReadyData = null;
        child.stdout.pause();
        entry.ready = true;
      } else {
        drop(true);
        try { killTree(child, "SIGTERM"); } catch (error) {}
      }
    };
    entry.onStdinError = () => {};
    entry.onError = () => drop(true);
    // 已收到 FSHR 握手（entry.ready=true）后被外部强杀不代表二进制不支持 --standby，不再永久置 unsupported
    entry.onExit = () => drop(!entry.ready);
    child.stdin.on("error", entry.onStdinError);
    child.stdout.on("data", entry.onReadyData);
    child.on("error", entry.onError);
    child.on("exit", entry.onExit);
    if (typeof child.unref === "function") child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.unref === "function") s.unref();
    }
    entry.readyTimer = setTimeout(() => {
      if (this.slot !== entry || entry.ready) return;
      drop(true);
      try { child.stdin.end(); } catch (error) {}
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
    }, this.readyTimeoutMs);
    if (typeof entry.readyTimer.unref === "function") entry.readyTimer.unref();
    entry.timer = setTimeout(() => {
      if (this.slot !== entry) return;
      this.evict();
    }, this.idleMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    this.slot = entry;
    return true;
  }
  take() {
    const entry = this.slot;
    // 未就绪（尚未收到 FSHR 握手）时不动槽位、直接回退普通启动，绝不把未确认的进程交给调用方
    if (!entry || !entry.ready) {
      this.misses += 1;
      return null;
    }
    this.slot = null;
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onError) child.removeListener("error", entry.onError);
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    if (entry.dead || child.exitCode !== null || child.signalCode !== null || child.killed || !child.stdin || child.stdin.destroyed) {
      this.misses += 1;
      return null;
    }
    if (typeof child.ref === "function") child.ref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.ref === "function") s.ref();
    }
    this.hits += 1;
    return child;
  }
  evict(sync = false) {
    const stopChild = (ch) => {
      if (!ch || ch.exitCode !== null || ch.signalCode !== null) return;
      if (sync) {
        if (process.platform !== "win32" && typeof ch.pid === "number") {
          try { process.kill(-ch.pid, "SIGKILL"); return; } catch (error) {}
        }
        try { ch.kill("SIGKILL"); } catch (error) {}
      } else {
        killTree(ch, "SIGTERM");
      }
    };
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
    this.probeGen += 1;
    if (this.probeState === "probing") this.probeState = "idle";
    if (this.probeChild) {
      const pc = this.probeChild;
      this.probeChild = null;
      try { stopChild(pc); } catch (error) {}
    }
    const entry = this.slot;
    this.slot = null;
    if (!entry) return;
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    entry.dead = true;
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onError) child.removeListener("error", entry.onError);
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    try { child.stdin.end(); } catch (error) {}
    try { stopChild(child); } catch (error) {}
  }
  dispose(sync = false) {
    this.disposed = true;
    ACTIVE_STANDBY_POOLS.delete(this);
    this.evict(sync);
  }
}

/** 沙箱预热待命池默认最大槽位数（按 confine 结果精确分桶，兼顾单会话切换模式 / 双会话并行）。 */
export const SANDBOX_STANDBY_MAX_SLOTS = 2;
/** 沙箱内预热握手时限（毫秒）：Windows ACL runner（node + koffi + 受限令牌）冷启动较直接拉起慢。 */
export const SANDBOX_STANDBY_READY_TIMEOUT_MS = 8000;
/** 沙箱预热在未收到 FSHR 前连续失败超过该次数后停止后台预热（不影响前台正常 confine 执行）。 */
export const SANDBOX_STANDBY_MAX_FAIL_STREAK = 3;

/**
 * 校验沙箱 confine 结果能否安全配合 `--standby` 的 FSH1 环境变量同步，并构造应写入 FSH1 帧的环境变量：
 *   - Windows ACL runner 的 `workspace-write` 模式下，runner.js 会在拉起子进程前把 TMP / TEMP 设为会话私有临时目录；
 *     由于 `flash-sh --standby` 在读入 FSH1 后会按帧内环境表全量对齐自身环境变量，因此：
 *       1) seam-managed（带 `--write-sid` 与 `--temp-write-sid`）时，私有临时目录即为 `--temp` 参数本身，
 *          把帧内 TEMP / TMP 同步为该目录即可与直启完全一致；
 *       2) agentless（`--mode workspace-write` 但无 SID 标记）时，runner.js 每次会在 `--temp` 下临时创建
 *          随机 `dsh-*` 子目录，父进程无法提前得知路径，此时返回 `{ supported: false, reason: "ephemeral-temp" }`，
 *          自动退回直启 confine，绝不破坏私有临时目录。
 *   - `read-only` / Linux bwrap / Landlock / macOS Seatbelt / 自定义 runner 不在 runner 内改写私有 TEMP，直接沿用 baseEnv。
 */
export function sandboxStandbyEnv(baseEnv, confinementArgv) {
  const argv = Array.isArray(confinementArgv) ? confinementArgv : [];
  const sep = argv.indexOf("--");
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  let mode;
  let temp;
  let hasWriteSid = false;
  let hasTempWriteSid = false;
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === "--mode" && i + 1 < head.length) { mode = head[i + 1]; i += 1; }
    else if (a.startsWith("--mode=")) mode = a.slice(7);
    else if (a === "--temp" && i + 1 < head.length) { temp = head[i + 1]; i += 1; }
    else if (a.startsWith("--temp=")) temp = a.slice(7);
    else if (a === "--write-sid" || a.startsWith("--write-sid=")) { hasWriteSid = true; if (a === "--write-sid" && i + 1 < head.length) i += 1; }
    else if (a === "--temp-write-sid" || a.startsWith("--temp-write-sid=")) { hasTempWriteSid = true; if (a === "--temp-write-sid" && i + 1 < head.length) i += 1; }
  }
  if (mode === "workspace-write" && typeof temp === "string" && temp.length > 0) {
    if (!hasWriteSid || !hasTempWriteSid) return { supported: false, reason: "ephemeral-temp" };
    const env = {};
    if (baseEnv && typeof baseEnv === "object") {
      for (const k in baseEnv) {
        if (!Object.prototype.hasOwnProperty.call(baseEnv, k)) continue;
        if (/^(temp|tmp)$/i.test(k)) continue;
        env[k] = baseEnv[k];
      }
    }
    env.TEMP = temp;
    env.TMP = temp;
    return { supported: true, env, tempDir: temp };
  }
  return { supported: true, env: baseEnv };
}

/** 沙箱待命槽位键：把完整的 confine argv（含 runner / mode / workspace / temp / SID / mount）与 enforcement 一起编码。 */
export function sandboxStandbyKey(confinement) {
  return JSON.stringify([confinement?.argv ?? [], confinement?.enforcement ?? ""]);
}

/**
 * 沙箱内单次待命进程池：
 * 保持与直接 `ctx.sandbox.confine` 完全相同的 OS 隔离边界（每个待命进程本身就是在 `confinement.argv` 下拉起的
 * 一次性 `flash-sh --standby`，执行完单条命令即 `process::exit`，绝不跨命令复用进程状态），
 * 把 Windows ACL runner（node + koffi + 受限令牌）和 `flash-sh` 启动开销移到上一条命令结束后的后台。
 *
 * 隔离与失效不变量：
 *   1) 按 `sandboxStandbyKey(confinement)` 精确分桶；每次前台取槽前都会先重新调用
 *      `route.sandbox.confine([bin, "--standby"], policy, signal)`，只要 runner / mode / workspaceRoot /
 *      privateTempDir / SID / mount / enforcement 任一字节变化即自然 miss，绝不跨策略或跨会话串用；
 *   2) 绝不在单次升级（`mode !== standing.mode`）上取槽或预热；
 *   3) 预热进程以 `os.tmpdir()` 为 cwd 启动，不占工作区或会话私有 temp 目录句柄；
 *   4) 后台预热失败只计数回退，绝不污染前台 `sandboxState.broken`；
 *   5) 空闲 60s、LRU 超出 `maxSlots`、收到 `agent/disposed` 或插件卸载/让位时立即回收。
 */
export class SandboxedStandbyPool {
  constructor(bin, opts = {}) {
    this.bin = bin;
    this.idleMs = opts.idleMs ?? STANDBY_IDLE_MS;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? SANDBOX_STANDBY_READY_TIMEOUT_MS;
    this.maxSlots = Math.max(1, Math.floor(opts.maxSlots ?? SANDBOX_STANDBY_MAX_SLOTS));
    this.maxFailStreak = Math.max(1, Math.floor(opts.maxFailStreak ?? SANDBOX_STANDBY_MAX_FAIL_STREAK));
    this.enabled = opts.enabled ?? (
      process.env.DSH_FL_BASH_NO_STANDBY !== "1"
      && process.env.DSH_FLASH_SH_NO_STANDBY !== "1"
      && process.env.DSH_FL_BASH_SANDBOX_STANDBY !== "0"
    );
    this.isBundled = opts.isBundled ?? (typeof bin === "string" && bin.length > 0 && path.resolve(bin) === path.resolve(DEFAULT_BIN));
    this.probeState = this.isBundled ? "ok" : "idle"; // "idle" | "probing" | "ok" | "unsupported"
    this.probeChild = null;
    this.probeTimer = undefined;
    this.probeGen = 0;
    this.slots = new Map();
    this.pendingWarm = null;
    this.warmTimer = undefined;
    this.unsupported = false;
    this.failStreak = 0;
    this.disposed = false;
    this.hits = 0;
    this.misses = 0;
    this.warms = 0;
    if (this.enabled) {
      ensureStandbyExitHook();
      ACTIVE_STANDBY_POOLS.add(this);
    }
  }
  canUse() {
    return this.enabled && !this.disposed && !this.unsupported;
  }
  get readyCount() {
    let n = 0;
    for (const entry of this.slots.values()) {
      const c = entry.child;
      if (entry.ready && !entry.dead && c.exitCode === null && c.signalCode === null && !c.killed && c.stdin && !c.stdin.destroyed) n += 1;
    }
    return n;
  }
  hasReady() {
    return this.readyCount > 0;
  }
  probeVersion() {
    if (!this.canUse() || this.probeState !== "idle") return;
    this.probeState = "probing";
    const gen = ++this.probeGen;
    let child;
    try {
      child = spawn(this.bin, ["--version"], {
        cwd: os.tmpdir(),
        env: childEnv(process.env),
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch (error) {
      this.probeState = "unsupported";
      this.unsupported = true;
      return;
    }
    this.probeChild = child;
    let out = "";
    let done = false;
    const finishProbe = (ok) => {
      if (done) return;
      done = true;
      if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
      if (this.probeChild === child) this.probeChild = null;
      if (this.disposed || this.probeGen !== gen) return;
      if (ok) {
        this.probeState = "ok";
        const next = this.pendingWarm;
        this.pendingWarm = null;
        if (next) void this.warm(next);
      } else {
        this.probeState = "unsupported";
        this.unsupported = true;
        this.pendingWarm = null;
      }
    };
    if (child.stdout) {
      child.stdout.on("data", (chunk) => {
        if (out.length < 256) out += chunk.toString("utf8");
      });
      if (typeof child.stdout.unref === "function") child.stdout.unref();
    }
    child.on("error", () => finishProbe(false));
    child.on("close", (code) => finishProbe(code === 0 && supportsStandbyVersion(out)));
    if (typeof child.unref === "function") child.unref();
    this.probeTimer = setTimeout(() => {
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
      finishProbe(false);
    }, this.readyTimeoutMs);
    if (typeof this.probeTimer.unref === "function") this.probeTimer.unref();
  }
  scheduleWarm(spec) {
    if (!this.canUse() || !spec || !spec.sandbox || !spec.policy) return;
    this.pendingWarm = {
      sandbox: spec.sandbox,
      policy: { ...spec.policy },
      sessionId: spec.sessionId !== undefined && spec.sessionId !== null ? String(spec.sessionId) : undefined,
    };
    if (this.probeState === "probing" || this.warmTimer !== undefined) return;
    this.warmTimer = setTimeout(() => {
      this.warmTimer = undefined;
      const next = this.pendingWarm;
      this.pendingWarm = null;
      if (!next || !this.canUse()) return;
      if (this.probeState === "idle") {
        this.pendingWarm = next;
        this.probeVersion();
      } else {
        void this.warm(next);
      }
    }, 1);
    if (typeof this.warmTimer.unref === "function") this.warmTimer.unref();
  }
  async warm(spec) {
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (!this.canUse() || !spec || !spec.sandbox || typeof spec.sandbox.confine !== "function" || !spec.policy) return false;
    if (this.probeState === "idle") {
      this.pendingWarm = {
        sandbox: spec.sandbox,
        policy: { ...spec.policy },
        sessionId: spec.sessionId !== undefined && spec.sessionId !== null ? String(spec.sessionId) : undefined,
      };
      this.probeVersion();
      return false;
    }
    if (this.probeState !== "ok") return false;
    let confinement;
    try {
      confinement = await spec.sandbox.confine([this.bin, "--standby"], spec.policy);
    } catch (error) {
      return false;
    }
    if (!this.canUse() || !validConfinement(confinement)) return false;
    const envSpec = sandboxStandbyEnv(childEnv(process.env), confinement.argv);
    if (!envSpec.supported) return false;
    const key = sandboxStandbyKey(confinement);
    const existing = this.slots.get(key);
    if (existing && !existing.dead) {
      // 刷新 LRU 顺序，不重复拉起同一槽位
      this.slots.delete(key);
      this.slots.set(key, existing);
      return false;
    }
    while (this.slots.size >= this.maxSlots) {
      const oldestKey = this.slots.keys().next().value;
      if (oldestKey === undefined) break;
      this.evictKey(oldestKey, false);
    }
    let child;
    try {
      child = spawn(confinement.argv[0], confinement.argv.slice(1), {
        cwd: os.tmpdir(),
        env: envSpec.env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      this.recordPreReadyFailure(false);
      return false;
    }
    this.warms += 1;
    const sessionId = spec.sessionId !== undefined && spec.sessionId !== null
      ? String(spec.sessionId)
      : (spec.policy.sessionId !== undefined && spec.policy.sessionId !== null ? String(spec.policy.sessionId) : undefined);
    const entry = {
      key,
      sessionId,
      child,
      timer: undefined,
      readyTimer: undefined,
      ready: false,
      dead: false,
      onError: null,
      onExit: null,
      onStdinError: null,
      onReadyData: null,
    };
    const detach = () => {
      if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
      if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
      if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
      if (entry.onError) child.removeListener("error", entry.onError);
      if (entry.onExit) child.removeListener("exit", entry.onExit);
    };
    const drop = (failureKind) => {
      if (entry.dead) return;
      entry.dead = true;
      detach();
      if (this.slots.get(key) === entry) this.slots.delete(key);
      if (failureKind === "protocol") this.recordPreReadyFailure(true);
      else if (failureKind === "pre-ready") this.recordPreReadyFailure(false);
    };
    let readyBuf = Buffer.alloc(0);
    entry.onReadyData = (chunk) => {
      if (entry.dead || entry.ready) return;
      readyBuf = readyBuf.length === 0 ? chunk : Buffer.concat([readyBuf, chunk]);
      if (readyBuf.length < STANDBY_READY_MAGIC.length) {
        if (STANDBY_READY_MAGIC.subarray(0, readyBuf.length).compare(readyBuf) !== 0) {
          drop("protocol");
          try { killTree(child, "SIGTERM"); } catch (error) {}
        }
        return;
      }
      if (readyBuf.length === STANDBY_READY_MAGIC.length && readyBuf.compare(STANDBY_READY_MAGIC) === 0) {
        if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
        child.stdout.removeListener("data", entry.onReadyData);
        entry.onReadyData = null;
        child.stdout.pause();
        entry.ready = true;
        this.failStreak = 0;
      } else {
        drop("protocol");
        try { killTree(child, "SIGTERM"); } catch (error) {}
      }
    };
    entry.onStdinError = () => {};
    entry.onError = () => drop(entry.ready ? null : "pre-ready");
    entry.onExit = () => drop(entry.ready ? null : "pre-ready");
    child.stdin.on("error", entry.onStdinError);
    child.stdout.on("data", entry.onReadyData);
    child.on("error", entry.onError);
    child.on("exit", entry.onExit);
    if (typeof child.unref === "function") child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.unref === "function") s.unref();
    }
    entry.readyTimer = setTimeout(() => {
      if (this.slots.get(key) !== entry || entry.ready) return;
      drop("pre-ready");
      try { child.stdin.end(); } catch (error) {}
      try { if (child.exitCode === null) killTree(child, "SIGTERM"); } catch (error) {}
    }, this.readyTimeoutMs);
    if (typeof entry.readyTimer.unref === "function") entry.readyTimer.unref();
    entry.timer = setTimeout(() => {
      if (this.slots.get(key) !== entry) return;
      this.evictKey(key, false);
    }, this.idleMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();
    this.slots.set(key, entry);
    return true;
  }
  recordPreReadyFailure(immediate) {
    if (immediate) {
      this.unsupported = true;
      return;
    }
    this.failStreak += 1;
    if (this.failStreak >= this.maxFailStreak) this.unsupported = true;
  }
  take(key) {
    const entry = this.slots.get(key);
    if (!entry || !entry.ready) {
      this.misses += 1;
      return null;
    }
    this.slots.delete(key);
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onError) child.removeListener("error", entry.onError);
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    if (entry.dead || child.exitCode !== null || child.signalCode !== null || child.killed || !child.stdin || child.stdin.destroyed) {
      this.misses += 1;
      return null;
    }
    if (typeof child.ref === "function") child.ref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.ref === "function") s.ref();
    }
    this.hits += 1;
    return child;
  }
  stopChild(ch, sync, gracefulEof) {
    if (!ch || ch.exitCode !== null || ch.signalCode !== null) return;
    if (sync) {
      if (process.platform !== "win32" && typeof ch.pid === "number") {
        try { process.kill(-ch.pid, "SIGKILL"); return; } catch (error) {}
      }
      try { ch.kill("SIGKILL"); } catch (error) {}
      return;
    }
    if (gracefulEof) {
      // flash-sh --standby 收到 stdin EOF 后会自行以 0 退出并让 runner.js 自然收尾，无需每次都拉 taskkill.exe；
      // 若 250ms 内未退再强制 killTree 兜底。
      let fallback = setTimeout(() => {
        fallback = undefined;
        try { if (ch.exitCode === null && ch.signalCode === null) killTree(ch, "SIGTERM"); } catch (error) {}
      }, 250);
      if (typeof fallback.unref === "function") fallback.unref();
      ch.once("exit", () => {
        if (fallback !== undefined) { clearTimeout(fallback); fallback = undefined; }
      });
      return;
    }
    killTree(ch, "SIGTERM");
  }
  stopEntry(entry, sync = false) {
    if (!entry) return;
    const wasReady = entry.ready;
    if (entry.timer !== undefined) { clearTimeout(entry.timer); entry.timer = undefined; }
    if (entry.readyTimer !== undefined) { clearTimeout(entry.readyTimer); entry.readyTimer = undefined; }
    entry.dead = true;
    const { child } = entry;
    if (entry.onReadyData && child.stdout) child.stdout.removeListener("data", entry.onReadyData);
    if (entry.onError) child.removeListener("error", entry.onError);
    if (entry.onExit) child.removeListener("exit", entry.onExit);
    try { child.stdin.end(); } catch (error) {}
    try { this.stopChild(child, sync, wasReady); } catch (error) {}
  }
  evictKey(key, sync = false) {
    const entry = this.slots.get(key);
    if (!entry) return;
    this.slots.delete(key);
    this.stopEntry(entry, sync);
  }
  evictSession(sessionId, sync = false) {
    if (sessionId === undefined || sessionId === null) return;
    const target = String(sessionId);
    if (this.pendingWarm && this.pendingWarm.sessionId === target) this.pendingWarm = null;
    for (const [key, entry] of [...this.slots.entries()]) {
      if (entry.sessionId === target) this.evictKey(key, sync);
    }
  }
  evict(sync = false) {
    if (this.warmTimer !== undefined) { clearTimeout(this.warmTimer); this.warmTimer = undefined; }
    if (this.probeTimer !== undefined) { clearTimeout(this.probeTimer); this.probeTimer = undefined; }
    this.pendingWarm = null;
    this.probeGen += 1;
    if (this.probeState === "probing") this.probeState = "idle";
    if (this.probeChild) {
      const pc = this.probeChild;
      this.probeChild = null;
      try { this.stopChild(pc, sync, false); } catch (error) {}
    }
    for (const [key, entry] of [...this.slots.entries()]) {
      this.slots.delete(key);
      this.stopEntry(entry, sync);
    }
  }
  dispose(sync = false) {
    this.disposed = true;
    ACTIVE_STANDBY_POOLS.delete(this);
    this.evict(sync);
  }
}

/** timeoutMs → exe 的 --timeout 参数（秒，最多 3 位小数，至少 0.001）。 */
export function timeoutSeconds(timeoutMs) {
  const ms = Math.max(1, Math.round(Number(timeoutMs) || 0));
  return String(ms / 1000);
}

/**
 * 统一解析子进程退出码：按 spawnError.code 字符串先判 ENOENT(127) / EACCES|EPERM(126)
 * （Node 在 spawn 失败的 close 回调里可能给出负 libuv errno 如 -13，必须先于数值 code 判断），
 * 其余情况保留真实退出码。
 */
export function spawnExitCode(code, spawnError, killedBy = null) {
  if (spawnError?.code === "ENOENT") return 127;
  if (spawnError?.code === "EACCES" || spawnError?.code === "EPERM") return 126;
  if (typeof code === "number") return code;
  if (killedBy === "abort") return 130;
  if (killedBy === "guard") return 124;
  return spawnError ? 1 : 124;
}

/**
 * 运行一次 flash-sh；与宿主无关，便于单测。支持传入 standbyPool 复用预热待命进程。
 * 注：工具调用始终非交互、stdin 关闭（普通模式 stdio[0]="ignore"；--standby 模式在读完 FSH1 帧后
 * 立刻切为 NUL / /dev/null），不向命令传递 stdin。
 */
export function runFlashSh(bin, { command, cwd, timeoutMs, maxOutputBytes, signal, env, graceMs = GUARD_GRACE_MS, closeDeadlineMs = CLOSE_DEADLINE_MS, standbyPool = null, standbyChild = null, retryRun = null, wrap = null }) {
  if (signal?.aborted) {
    if (standbyChild) {
      try { standbyChild.stdin?.end(); } catch (error) {}
      try { if (standbyChild.exitCode === null) killTree(standbyChild, "SIGTERM"); } catch (error) {}
    }
    return Promise.resolve({ exitCode: 130, stdout: "", stderr: "", timedOut: false, truncated: false, error: "cancelled" });
  }
  return new Promise((resolve, reject) => {
    // 按实际毫秒传（1600 ms → "1.6"），不再向上取整成整秒：exe 的提示是 "timed out after 1.6s"（0.1.2 实机报告 P5）
    const secs = timeoutSeconds(timeoutMs);
    const effEnv = env ?? childEnv(process.env);
    // wrap：沙箱直启模式下由 ctx.sandbox.confine 包好的完整 argv；standbyChild：已由调用方按同策略从 SandboxedStandbyPool 取出的受限待命子进程
    let child = standbyChild ?? (standbyPool && !wrap ? standbyPool.take() : null);
    const viaStandby = child !== null;
    if (!viaStandby) {
      try {
        const argv = wrap ? wrap.argv : [bin, "--timeout", String(secs), "-c", command];
        child = spawn(argv[0], argv.slice(1), {
          cwd,
          env: effEnv,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32", // POSIX：独立进程组，超时 / 取消时能连孙进程一起杀
        });
      } catch (error) {
        resolve({ exitCode: spawnExitCode(null, error, null), stdout: "", stderr: "", timedOut: false, truncated: false, error: errorText(error) });
        return;
      }
    }
    const out = new Capture(maxOutputBytes, "stdout");
    const err = new Capture(maxOutputBytes, "stderr");
    let gotOutput = false;
    child.stdout.on("data", (b) => { gotOutput = true; out.push(b); });
    child.stderr.on("data", (b) => { gotOutput = true; err.push(b); });
    // 待命进程握手后 stdout 被 pause()；显式 pause 过的流再挂 data 监听不会自动恢复流动，
    // 不 resume 的话输出一超过管道缓冲（约 64–100 KB）exe 就阻塞在 write，直到超时 124。
    if (viaStandby) { try { child.stdout.resume(); child.stderr.resume(); } catch (error) { /* 已关闭的流 */ } }
    let killedBy = null;
    let deadline;
    let settled = false;
    const armDeadline = () => {
      if (deadline !== undefined) return;
      deadline = setTimeout(() => {
        // 杀过了，close 还没来：多半是孙进程继承了 stdout/stderr 还活着。不再等，断开管道强行收尾。
        try { child.stdout.destroy(); } catch (error) {}
        try { child.stderr.destroy(); } catch (error) {}
        finish(null, null, "did not exit within " + closeDeadlineMs + " ms after being killed; output pipes closed by the plugin");
      }, closeDeadlineMs);
      if (typeof deadline.unref === "function") deadline.unref();
    };
    // 兜底：exe 自己会在 --timeout 到点时杀树并以 124 退出；这里多给 graceMs 宽限再硬杀
    const guard = setTimeout(() => {
      killedBy = "guard";
      killTree(child, "SIGKILL");
      armDeadline();
    }, Number(secs) * 1000 + graceMs);
    const onAbort = () => {
      killedBy = "abort";
      killTree(child, process.platform === "win32" ? "SIGTERM" : "SIGKILL");
      armDeadline();
    };
    const retryWithoutStandby = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (deadline !== undefined) clearTimeout(deadline);
      if (signal) signal.removeEventListener("abort", onAbort);
      try { child.stdout.destroy(); } catch (error) {}
      try { child.stderr.destroy(); } catch (error) {}
      try { if (child.exitCode === null) killTree(child, "SIGKILL"); } catch (error) {}
      // 沙箱待命进程传入 retryRun，确保重试也重新走 ctx.sandbox.confine，绝不降级成无沙箱直启
      const next = typeof retryRun === "function"
        ? Promise.resolve().then(() => retryRun())
        : runFlashSh(bin, { command, cwd, timeoutMs, maxOutputBytes, signal, env: effEnv, graceMs, closeDeadlineMs, standbyPool: null });
      next.then(resolve, reject);
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    let spawnError;
    child.on("error", (e) => { spawnError = e; });
    const finish = (code, sig, stuck) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (deadline !== undefined) clearTimeout(deadline);
      if (signal) signal.removeEventListener("abort", onAbort);
      out.finish();
      err.finish();
      // 按 spawnError.code 字符串判断（Node 在 spawn 失败的 close 回调里可能给出负 libuv errno 如 -13，必须先查 code）
      const exitCode = spawnExitCode(code, spawnError, killedBy);
      const truncated = out.truncated || err.truncated;
      const result = {
        exitCode,
        stdout: out.text(),
        stderr: err.text(),
        // 真超时：插件硬杀，或 exe 以 124 退出且 stderr 末尾有它的超时标记；脚本自己 exit 124 不算
        timedOut: killedBy === "guard" || (exitCode === 124 && killedBy === null && !spawnError && err.endsWithTimeoutMark()),
        truncated,
      };
      if (truncated) {
        if (out.truncated && out.file) result.spillPath = out.file;
        if (err.truncated && err.file) result.stderrSpillPath = err.file;
      }
      const problems = [];
      if (spawnError) problems.push(errorText(spawnError));
      else if (killedBy === "abort") problems.push("cancelled");
      else if (killedBy === "guard") problems.push("flash-sh did not stop at its own timeout; killed by the plugin after a " + graceMs + " ms grace");
      else if (sig) problems.push("terminated by " + sig);
      if (stuck) problems.push(stuck);
      for (const c of [out, err]) {
        if (c.truncated && c.spillError) problems.push("could not save the full " + c.label + " (" + c.spillError + ")");
        else if (c.truncated && !c.file) problems.push("full " + c.label + " not saved (spill cap reached)");
        else if (c.truncated && c.spillCapped) problems.push("full " + c.label + " saved only up to the " + (SPILL_TOTAL_CAP >> 20) + " MB spill cap");
      }
      if (problems.length) result.error = problems.join("; ");
      if (spawnError) Object.defineProperty(result, "spawnFailed", { value: true, enumerable: false });
      resolve(result);
      // 返回结果后再在下一事件循环 tick 异步预热下一条命令的待命进程（不阻塞本次调用返回）
      if (standbyPool && !spawnError) {
        try { standbyPool.scheduleWarm(); } catch (error) {}
      }
    };
    child.on("close", (code, sig) => finish(code, sig));
    if (viaStandby && !killedBy) {
      if (child.exitCode !== null || child.signalCode !== null || child.killed || !child.stdin || child.stdin.destroyed) {
        retryWithoutStandby();
        return;
      }
      child.stdin.on("error", () => {
        if (!settled && !gotOutput && !killedBy) retryWithoutStandby();
      });
      try {
        const frame = encodeStandbyFrame({ timeoutMs: Math.round(Number(secs) * 1000), cwd, command, env: effEnv });
        child.stdin.end(frame);
      } catch (error) {
        if (!gotOutput && !killedBy) {
          retryWithoutStandby();
          return;
        }
        spawnError = error;
        try { killTree(child, "SIGKILL"); } catch (e2) {}
      }
    }
  });
}

/**
 * 解析 workdir（绝对，或相对于会话工作区）。Windows 上把 /d/x 这种 MSYS 写法换成 D:\x（与 flash-sh 的理解一致，
 * 也与审批分类器一致）；UNC / \\.\ 设备路径只在工作区本身就在同一个网络共享下时才允许——
 * 否则连 stat 都不做就拒绝（在 Windows 上，访问 \\host\share 本身就会向对方发起 SMB 认证）。
 */
export function resolveWorkdir(workdir, base, workspace, platform = process.platform, tmpdir = os.tmpdir(), homedir = os.homedir()) {
  if (typeof workdir !== "string" || workdir.trim() === "") return base;
  const win = platform === "win32";
  const P = win ? path.win32 : path.posix;
  let wd = workdir;
  if (wd === "~" || wd.startsWith("~/") || (win && wd.startsWith("~\\"))) {
    wd = P.join(homedir, wd.slice(2) || ".");
  }
  if (win && isMsysDrive(wd)) wd = wd[1].toUpperCase() + ":" + (wd.slice(2) || "\\");
  if (win && (wd === "/tmp" || wd.startsWith("/tmp/"))) wd = P.join(tmpdir, wd.slice(4) || ".");
  if (win && /^\/(?!\/)/.test(wd)) {
    throw new Error("fl_bash: ambiguous POSIX-style workdir on Windows (use /c/... or C:\\... or a relative path): " + workdir);
  }
  const cwd = P.isAbsolute(wd) && !(win && /^\\(?!\\)/.test(wd)) ? P.resolve(wd) : P.resolve(base, wd);
  if (win && isUncLike(cwd)) {
    const rel = typeof workspace === "string" && isUncLike(workspace) ? P.relative(P.resolve(workspace), cwd) : "..";
    if (rel.startsWith("..") || P.isAbsolute(rel)) throw new Error("fl_bash: workdir on a network share or device path outside the workspace is not allowed: " + cwd);
  }
  return cwd;
}

export function toolDefinition(ctx, cfg, bin, opts = {}) {
  const known = ["command", "workdir", "timeoutMs", "description", "sandbox_permissions", "justification"];
  const memory = opts.memory ?? new SessionApprovals();
  const log = opts.log;
  const standbyPool = opts.standbyPool ?? null;
  const sandboxStandbyPool = opts.sandboxStandbyPool ?? null;
  const sandboxState = opts.sandboxState ?? new SandboxState(log);
  const runPlain = (command, cwd, timeoutMs, signal) => runFlashSh(bin, { command, cwd, timeoutMs, maxOutputBytes: cfg.maxOutputBytes, signal, env: childEnv(process.env), standbyPool });
  return {
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Bash command or multi-line script to run." },
        workdir: { type: "string", description: "Working directory (absolute, or relative to the session workspace). Defaults to the workspace." },
        timeoutMs: { type: "number", description: "Timeout in ms (default " + cfg.timeoutMs + ", max " + cfg.maxTimeoutMs + "); the whole process tree is killed on expiry." },
        description: { type: "string", description: "Optional short human-readable description." },
        sandbox_permissions: { type: "string", enum: [...ESCALATION_TARGETS], description: "The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval." },
        justification: { type: "string", description: "Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access." },
      },
      required: ["command"],
      additionalProperties: false,
    },
    // 宿主侧协作式上限（dsh-tool-call-timeout-policy 读它）：比模型可请求的最大超时多 10 秒，正常情况下 exe 先到点
    timeoutMs: cfg.maxTimeoutMs + 10000,
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec = {}) {
      const a = args !== null && typeof args === "object" ? args : {};
      const extra = Object.keys(a).filter((k) => !known.includes(k));
      if (extra.length > 0) throw new Error("fl_bash: unknown argument(s) " + extra.join(", ") + "; accepted: " + known.join(", "));
      if (typeof a.command !== "string" || a.command.trim() === "") throw new Error("fl_bash: command must be a non-empty string");
      validateEscalationArgs(a.sandbox_permissions, a.justification);
      let timeoutMs = a.timeoutMs === undefined ? cfg.timeoutMs : a.timeoutMs;
      if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("fl_bash: timeoutMs must be a positive number");
      timeoutMs = Math.min(timeoutMs, cfg.maxTimeoutMs);
      const workspace = await resolveCwd(ctx, exec);
      const base = workspace ?? process.cwd();
      const cwd = resolveWorkdir(a.workdir, base, workspace);
      // [ebf2798 审计 P1-5] 判「工作区内 / 外」用会话的根（沙箱策略的 workspaceRoot，退而求其次会话创建时的 cwd），不用当前工作目录：
      // DSH 的 working_directory 工具不经审批就能换到任意已存在目录（"without changing … permissions"），以前退回路线把换过去的目录
      // 当成工作区：working_directory → ~ 之后 `echo … > .config/…` 按 echo 的会话记忆不再问，「写工作区外每次问」形同虚设。
      const root = sessionRootOf(ctx, exec) ?? workspace;
      // 退回路线取两者的交集（只有同时在会话根和当前工作目录里才算工作区内）；沙箱路线两边各判一次取并集。都只会比以前更严。
      const narrow = narrowerWorkspace(root, workspace);
      const route = sandboxRoute(ctx, cfg, exec, sandboxState);
      if (route.kind === "fallback") {
        // ── 退回：沙箱不可用，按命令分类器审批（与 c222b8a 完全相同；sandbox_permissions 在这里没有意义，忽略）──
        sandboxState.note("info", "fallback:" + route.reason, "sandbox not used, falling back to per-command approval: " + route.reason);
        await gate(ctx, cfg, exec, a.command, { cwd, workspace: narrow }, memory, log);
        let isDir = false;
        try { isDir = (await fs.promises.stat(cwd)).isDirectory(); } catch (error) {}
        if (!isDir) throw new Error("fl_bash: workdir is not an existing directory: " + cwd);
        return runPlain(a.command, cwd, timeoutMs, exec.signal);
      }
      // ── 沙箱路线：先升级审批（单次、不记忆），再看 (a)(b) 两类每次都问，再 confine ──
      const standing = route.policy;
      let mode = standing.mode;
      if (a.sandbox_permissions !== undefined) {
        mode = await approveEscalation(serviceOf(ctx, exec, "approval"), exec, { requestedMode: a.sandbox_permissions, justification: a.justification, effectiveMode: standing.mode, command: a.command });
        if (mode !== standing.mode) {
          exec.signal?.throwIfAborted?.();
          const now = sandboxPolicyOf(ctx, exec);
          if (!now || now.mode !== standing.mode || now.workspaceRoot !== standing.workspaceRoot) throw new Error("fl_bash: not run — the session sandbox policy changed while the escalation approval was pending");
        }
      }
      if (needsApproval(cfg.approval, standing.mode)) {
        // [ebf2798 审计 P1-2] 敏感路径按沙箱真正的可写根（会话策略的 workspaceRoot = 会话创建时的 cwd）判，而不是当前工作目录：
        // 模型用 working_directory 工具 cd 到子目录后，`echo x > ../package.json` 以前被当成「写工作区外」放给沙箱，沙箱却允许（仍在根内）。
        const reasons = [...new Set([
          ...sandboxAskReasons(a.command, { cwd, workspace: standing.workspaceRoot }),
          ...(workspace !== undefined && workspace !== standing.workspaceRoot ? sandboxAskReasons(a.command, { cwd, workspace }) : []),
        ])];
        if (reasons.length > 0) {
          const approval = serviceOf(ctx, exec, "approval");
          if (approval === undefined || typeof approval.request !== "function" || exec.agent === undefined) {
            throw new Error("fl_bash: not run — this command needs user approval (" + reasons[0] + ") but no approval channel is available");
          }
          let outcome;
          try {
            outcome = await approval.request({
              agent: exec.agent,
              toolName: TOOL_NAME,
              ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
              ...approvalText({ kind: "sandbox", command: a.command, detail: "fl_bash runs inside the DSH sandbox (session mode: " + standing.mode + (mode !== standing.mode ? ", this call escalated to " + mode : "") + "), but this command is confirmed every time: " + reasons.join("; ") + ".", reasons, mode, standingMode: standing.mode }),
              ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
            });
          } catch (error) {
            throw new Error("fl_bash: not run — the approval request failed (" + errorText(error) + "); fl_bash refuses to run without an explicit approval");
          }
          if (outcome !== "allowed-once") throw new Error("fl_bash: not run — approval " + String(outcome) + " (" + reasons[0] + ")");
        }
      }
      let isDir = false;
      try { isDir = (await fs.promises.stat(cwd)).isDirectory(); } catch (error) {}
      if (!isDir) throw new Error("fl_bash: workdir is not an existing directory: " + cwd);
      const env = childEnv(process.env);
      if (mode === "danger-full-access") {
        // 会话本身是完全访问，或这次升级被批准到完全访问：与原生一样不包裹
        const r = await runFlashSh(bin, { command: a.command, cwd, timeoutMs, maxOutputBytes: cfg.maxOutputBytes, signal: exec.signal, env, standbyPool: route.kind === "direct" ? standbyPool : null });
        return { ...r, sandbox: { mode, denied: false } };
      }
      const secs = timeoutSeconds(timeoutMs);
      const canSandboxStandby = sandboxStandbyPool !== null && mode === standing.mode && sandboxStandbyPool.canUse();
      const confineDirect = async () => {
        const c = await route.sandbox.confine([bin, "--timeout", secs, "-c", a.command], { ...standing, mode }, exec.signal);
        if (!validConfinement(c)) throw new Error("invalid confinement result (no argv / unknown enforcement)");
        return c;
      };
      let confinement;
      let takenStandby = null;
      let standbyEnv = env;
      try {
        if (canSandboxStandby && sandboxStandbyPool.hasReady()) {
          const sc = await route.sandbox.confine([bin, "--standby"], { ...standing, mode }, exec.signal);
          if (!validConfinement(sc)) throw new Error("invalid confinement result (no argv / unknown enforcement)");
          const envSpec = sandboxStandbyEnv(env, sc.argv);
          if (envSpec.supported) {
            const candidate = sandboxStandbyPool.take(sandboxStandbyKey(sc));
            if (candidate !== null) {
              takenStandby = candidate;
              confinement = sc;
              standbyEnv = envSpec.env;
            }
          }
        }
        if (takenStandby === null) {
          confinement = await confineDirect();
        }
      } catch (error) {
        if (exec.signal && exec.signal.aborted) throw error;
        // confine 失败：这次不跑沙箱，退回分类器审批（绝不无审批地在沙箱外跑）。
        // [P2-5] 与 runner 失败一样置 broken：之后的调用直接走分类器（会话记忆照常生效），不再每次重试 confine、每次重问
        const why = (error && error.code ? error.code + ": " : "") + errorText(error);
        sandboxState.broken = "ctx.sandbox.confine failed (" + why + ")";
        sandboxState.note("warn", "confine:" + why, "ctx.sandbox.confine failed (" + why + "); this and later calls fall back to per-command approval");
        await gate(ctx, cfg, exec, a.command, { cwd, workspace: narrow }, memory, log);
        return runPlain(a.command, cwd, timeoutMs, exec.signal);
      }
      if (!sandboxState.confinedOnce) {
        sandboxState.confinedOnce = true;
        if (log) log("info", "running inside the DSH sandbox (mode " + mode + ", enforcement " + confinement.enforcement + "); per-command approval is off except for sensitive-path writes and force-push / publish");
      }
      let r;
      if (takenStandby !== null) {
        r = await runFlashSh(bin, {
          command: a.command,
          cwd,
          timeoutMs,
          maxOutputBytes: cfg.maxOutputBytes,
          signal: exec.signal,
          env: standbyEnv,
          standbyChild: takenStandby,
          retryRun: async () => {
            let direct;
            try {
              direct = await confineDirect();
            } catch (error) {
              if (exec.signal && exec.signal.aborted) throw error;
              const why = (error && error.code ? error.code + ": " : "") + errorText(error);
              sandboxState.broken = "ctx.sandbox.confine failed (" + why + ")";
              throw new Error("fl_bash: SANDBOX_UNAVAILABLE — ctx.sandbox.confine failed during standby retry (" + why + "); the command did not run.");
            }
            confinement = direct;
            return runFlashSh(bin, { command: a.command, cwd, timeoutMs, maxOutputBytes: cfg.maxOutputBytes, signal: exec.signal, env, wrap: { argv: direct.argv } });
          },
        });
      } else {
        r = await runFlashSh(bin, { command: a.command, cwd, timeoutMs, maxOutputBytes: cfg.maxOutputBytes, signal: exec.signal, env, wrap: { argv: confinement.argv } });
      }
      const failure = r.spawnFailed || r.exitCode === null ? undefined : classifyRunnerFailure(r.exitCode, r.stderr, confinement.runnerFailureRules);
      if (r.spawnFailed || failure !== undefined) {
        // runner 自己起不来：命令没有执行。和原生一样不重跑这一次；之后的调用退回分类器审批。
        const detail = failure ? failure.detail : (r.error ?? "spawn failed");
        sandboxState.broken = "the sandbox runner failed (" + detail + ")";
        if (log) log("warn", "sandbox runner failed before the command ran (" + detail + "); later calls fall back to per-command approval");
        throw new Error("fl_bash: SANDBOX_UNAVAILABLE — the sandbox runner failed before the command ran (" + detail + "); the command did not run. Later calls use per-command approval instead; retry once.");
      }
      if (canSandboxStandby) {
        try {
          sandboxStandbyPool.scheduleWarm({ sandbox: route.sandbox, policy: { ...standing, mode }, sessionId: standing.sessionId });
        } catch (error) {}
      }
      const denied = matchesSignature(r.exitCode, r.stderr, confinement.denialSignatures);
      return { ...r, sandbox: { mode, denied, enforcement: confinement.enforcement, ...(denied && (WIDER_MODES[mode] ?? []).length > 0 ? { escalation: true } : {}) } };
    },
  };
}

function lookup(registry, toolName) {
  try {
    return typeof registry.get === "function" ? registry.get(toolName) : undefined;
  } catch (error) {
    return undefined;
  }
}

// ── 进程级协调：两种装法同时启用时只注册一个 fl_bash ─────────────────────────────────────────
export const OWNERS = Object.freeze({
  "dsh-flash-presets": { priority: 2, label: "dsh-flash-presets（fl-bash 组件行）" },
  "fl-bash": { priority: 1, label: "fl-bash（单独安装，fl-bash-standalone 行）" },
});
const COORD_KEY = Symbol.for("dsh-flash-sh/coordinator@1");
/**
 * presets 一侧的意向（第二轮审计 T2：消除启动时的短暂双注册）。dsh-flash-presets 的 lib/bundle.js 按同一个 Symbol
 * 直接写这个全局对象（与本文件的 setPresetsIntent 等价）：
 *   pending  presets 的 fl-bash 组件行开始 apply，还没决定要不要提供 fl_bash
 *   loading  presets 的 fl-bash 组件行决定挂上，claim 稍后到
 *   none     不提供（fl-bash 行关 / 平台不对 / 加载失败 / 子功能不注册 / 行被卸载）
 *   claimed  presets 的 claim 已登记（由本文件的 createPlugin 写）
 * 字段：{ state, at, listeners: Set<fn> }；改 state 后逐个调用 listeners。
 */
export const PRESETS_INTENT_KEY = Symbol.for("dsh-flash-sh/presets-intent@1");
export function presetsIntent() {
  let o = globalThis[PRESETS_INTENT_KEY];
  if (!o || typeof o !== "object" || !(o.listeners instanceof Set)) {
    o = { state: undefined, at: undefined, listeners: new Set() };
    globalThis[PRESETS_INTENT_KEY] = o;
  }
  return o;
}
export function setPresetsIntent(state) {
  const o = presetsIntent();
  o.state = state;
  o.at = Date.now();
  for (const fn of [...o.listeners]) { try { fn(state); } catch (error) {} }
}

/** 独立行等 presets 表态的时限：知道 presets 的 fl-bash 行存在 / 已表态 pending 时等得久一些；完全不知道时只等一小会儿。 */
const DEFER = { long: 15000, short: 3000 };
/** 仅测试用：改等待时限。 */
export function _setDeferTimings(t = {}) { if (t.long !== undefined) DEFER.long = t.long; if (t.short !== undefined) DEFER.short = t.short; }

export function coordinator() {
  let c = globalThis[COORD_KEY];
  if (!c || !Array.isArray(c.claims)) {
    c = { claims: [], seq: 0, ours: new WeakSet() };
    globalThis[COORD_KEY] = c;
  }
  if (!(c.watchers instanceof Set)) c.watchers = new Set(); // 旧版协调器对象（同进程里还有旧版 dsh-flash-sh）没有这个字段
  return c;
}

/** 没有 layers 字段时的共同身份：DSH 每个进程只有一个工具注册表（cordis 根上的 ToolsService），各插件拿到的代理指向它。 */
export const SHARED_REGISTRY_KEY = Object.freeze({ toString: () => "[flash-sh shared tool registry]" });

/**
 * 工具注册表的身份。cordis 的 ctx.get("tools") 给每个插件上下文返回一个绑定了调用方的代理，
 * 代理对象各不相同；底层 ToolsService 的实例字段 layers（DSH 0.2.1-rc.5 / 0.2.2-rc.1 / 0.2.2-rc.3 都是
 * `layers = new ScopedLayers(...)`）经代理读出来是同一个对象，用它判同。
 * 字段不在（DSH 改了内部结构）时退回进程内共同的 SHARED_REGISTRY_KEY——仍然只注册一个、presets 仍然优先；
 * 绝不能退回代理对象本身（那样两边各算各的，第二个注册会撞名，谁先谁得）。
 */
export function registryKey(registry) {
  try {
    const layers = registry && registry.layers;
    if (layers !== null && layers !== undefined && (typeof layers === "object" || typeof layers === "function")) return layers;
  } catch (error) {}
  return SHARED_REGISTRY_KEY;
}

// 旧包 dsh-flash-sh（工具名 flash_sh）的 claim 没有 toolName 字段；按工具名分桶，避免跨工具名互相让位
const claimTool = (x) => (x && typeof x.toolName === "string" ? x.toolName : "flash_sh");

/** 在同一个工具注册表上的候选里选出应持有 fl_bash 的那个，并让其余的让位。 */
function elect(key) {
  const c = coordinator();
  const mine = c.claims.filter((x) => x.key === key && claimTool(x) === TOOL_NAME);
  if (mine.length === 0) return;
  const winner = mine.slice().sort((a, b) => b.priority - a.priority || a.seq - b.seq)[0];
  for (const x of mine) if (x !== winner && x.active) x.deactivate(winner);
  for (const x of mine) if (x !== winner) x.yieldTo(winner);
  winner.activate();
}

/** 供测试 / doctor：当前各候选的状态。 */
export function claimsSnapshot(registry) {
  const key = registry === undefined ? undefined : registryKey(registry);
  return coordinator().claims.filter((x) => (key === undefined || x.key === key) && claimTool(x) === TOOL_NAME).map((x) => ({ owner: x.owner, priority: x.priority, active: x.active, waiting: x.waiting }));
}

/**
 * 从加载器的配置树里找 flash-presets 那一行（cordis-plugin-loader：ctx.fiber.entry.parent 是所在的 EntryGroup，
 * .data 是同级各行的 options）。返回 present / disabled / absent / unknown（拿不到配置树）。只当提示用，不当真。
 */
export function presetsRowHint(ctx) {
  try {
    let group = ctx && ctx.fiber && ctx.fiber.entry ? ctx.fiber.entry.parent : undefined;
    let seen = false;
    for (let depth = 0; group && depth < 8; depth++) {
      if (Array.isArray(group.data)) {
        seen = true;
        const row = group.data.find((o) => o && (o.id === "fl-bash" || o.name === "dsh-flash-presets/fl-bash"));
        if (row) return row.disabled === true ? "disabled" : "present";
        // 旧版（预览版 / 0.3.4 之前）的 presets 挂在 id: flash-sh 或 flash-presets.config.flashSh 下
        const legacy = group.data.find((o) => o && (o.id === "flash-sh" || (o.id === "flash-presets" && o.config && typeof o.config === "object" && o.config.flashSh !== undefined)));
        if (legacy) return legacy.disabled === true ? "disabled" : "present";
      }
      const up = group.ctx && group.ctx.fiber && group.ctx.fiber.entry;
      group = up ? up.parent : undefined;
    }
    return seen ? "absent" : "unknown";
  } catch (error) {
    return "unknown";
  }
}

const COMPARED_FIELDS = ["approval", "approvalMemory", "sandbox", "timeoutMs", "maxTimeoutMs", "maxOutputBytes", "binPath", "allowNonWindows"];
/** 两边配置不同的字段（让位时写进 warn，告诉用户哪边生效）。 */
export function configDiff(a, b) {
  const out = [];
  for (const k of COMPARED_FIELDS) {
    const x = a ? a[k] : undefined;
    const y = b ? b[k] : undefined;
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push(k + " (" + JSON.stringify(x) + " here vs " + JSON.stringify(y) + ")");
  }
  return out;
}

/**
 * 生成一个插件对象。owner 决定日志前缀与协调优先级：
 *   "fl-bash"（默认，独立包那一行） / "dsh-flash-presets"（presets 里的 fl-bash 组件行，优先）。
 * 独立行不会立刻注册：先确认 presets 那边会不会提供（见 PRESETS_INTENT_KEY / presetsRowHint），
 * 这样两包同开时启动阶段也不会出现「独立行先注册、presets 随后接管」的双注册窗口。
 */
export function createPlugin({ owner = "fl-bash" } = {}) {
  const meta = OWNERS[owner] ?? { priority: 0, label: owner };
  const prefix = owner === "fl-bash" ? "" : "(" + owner + ") ";
  const isPresets = owner === "dsh-flash-presets";
  function applyPlugin(ctx, config) {
    const log = makeLog(ctx, prefix);
    const cfg = resolveConfig(config);
    const d = decide(cfg);
    if (!d.register) {
      log("info", "fl_bash not registered: " + d.reason);
      if (isPresets) setPresetsIntent("none");
      return;
    }
    if (cfg.binSource === "env") log("info", "binPath taken from the environment variable DSH_FL_BASH_BIN / DSH_FLASH_SH_BIN=" + cfg.binPath);
    if (d.custom) {
      let digest = "(unreadable)";
      try { digest = sha256File(d.bin); } catch (error) {}
      log("warn", "using a non-bundled flash-sh executable: " + d.bin + " sha256=" + digest + " — make sure you trust it");
    }
    try {
      const removed = cleanupStaleSpills();
      if (removed.length) log("info", "removed " + removed.length + " stale spill director" + (removed.length === 1 ? "y" : "ies") + " older than 24h");
    } catch (error) {}
    const registry = typeof ctx.get === "function" ? ctx.get("tools") : undefined;
    if (registry === undefined || typeof registry.register !== "function") {
      log("warn", "no tool registry; fl_bash not registered");
      if (isPresets) setPresetsIntent("none");
      return;
    }
    const standbyPool = new StandbyPool(d.bin);
    const sandboxStandbyPool = new SandboxedStandbyPool(d.bin);
    const definition = toolDefinition(ctx, cfg, d.bin, { log, standbyPool, sandboxStandbyPool });
    const c = coordinator();
    const key = registryKey(registry);
    if (key === SHARED_REGISTRY_KEY) log("info", "tool registry has no 'layers' field (DSH internals changed?); coordinating on the process-wide registry instead");
    c.seq += 1;
    let dispose;
    let yieldedTo;
    const claim = {
      owner,
      toolName: TOOL_NAME,
      priority: meta.priority,
      seq: c.seq,
      registry,
      key,
      cfg,
      active: false,
      waiting: false,
      activate() {
        if (claim.active) return;
        yieldedTo = undefined;
        const existing = lookup(registry, TOOL_NAME);
        if (existing !== undefined) {
          if (!claim.waiting) log("info", "fl_bash already registered by another plugin (not fl-bash / dsh-flash-presets); skipping, will take over if it goes away");
          claim.waiting = true;
          return;
        }
        try {
          dispose = registry.register(definition);
          c.ours.add(definition);
          claim.active = true;
          log("info", "fl_bash registered (" + d.bin + ")" + (claim.waiting ? " (took over after the other fl_bash went away)" : ""));
          // 只在真正生效时提醒（让位的那一行配置不生效，提醒它反而误导）
          if (cfg.approval === "off") log("warn", "approval is off: fl_bash never asks — inside the DSH sandbox the sandbox still applies, but when it is unavailable commands run outside it without asking");
          claim.waiting = false;
        } catch (error) {
          claim.waiting = true;
          // 撞名（对方与本插件同时注册）或 schema 被拒：只报告，不让插件激活失败
          log("warn", "fl_bash could not be registered: " + errorText(error));
        }
      },
      deactivate(winner) {
        if (!claim.active) return;
        claim.active = false;
        try { standbyPool.evict(); } catch (error) {}
        try { sandboxStandbyPool.evict(); } catch (error) {}
        try { if (typeof dispose === "function") dispose(); } catch (error) {}
        dispose = undefined;
        log("info", "fl_bash handed over to " + winner.label + "; this row stays idle");
      },
      yieldTo(winner) {
        if (yieldedTo === winner) return;
        yieldedTo = winner;
        const diff = configDiff(cfg, winner.cfg);
        if (diff.length) log("warn", "fl_bash is provided by " + winner.label + "; " + meta.label + " skips registering it. Its settings differ and are NOT in effect: " + diff.join(", "));
        else log("info", "fl_bash is provided by " + winner.label + "; " + meta.label + " skips registering it");
      },
      label: meta.label,
    };
    // ── 何时入场 ──
    let joined = false;
    let timer;
    let released = false;
    const intent = presetsIntent();
    const onChange = () => { if (!joined && !released && readyToJoin()) join("presets " + (presetsClaimed() ? "claimed fl_bash" : "will not provide fl_bash")); };
    const presetsClaimed = () => c.claims.some((x) => x.owner === "dsh-flash-presets" && x.key === key && claimTool(x) === TOOL_NAME);
    const readyToJoin = () => {
      if (isPresets || presetsClaimed()) return true;
      const st = intent.state;
      if (st === "none") return true;
      if (st === "pending" || st === "loading" || st === "claimed") return false;
      const hint = presetsRowHint(ctx);
      return hint === "absent" || hint === "disabled";
    };
    const unwatch = () => {
      intent.listeners.delete(onChange);
      c.watchers.delete(onChange);
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    };
    const join = (why) => {
      if (joined || released) return;
      joined = true;
      unwatch();
      if (!isPresets && why) log("info", "standalone row joins after waiting: " + why);
      c.claims.push(claim);
      if (isPresets) setPresetsIntent("claimed");
      for (const w of [...c.watchers]) { try { w(); } catch (error) {} }
      elect(key);
    };
    const release = () => {
      released = true;
      unwatch();
      try { standbyPool.dispose(); } catch (error) {}
      try { sandboxStandbyPool.dispose(); } catch (error) {}
      const i = c.claims.indexOf(claim);
      if (i >= 0) c.claims.splice(i, 1);
      if (claim.active) {
        claim.active = false;
        try { if (typeof dispose === "function") dispose(); } catch (error) {}
      }
      if (isPresets) setPresetsIntent("none");
      // 让剩下的候选接手（宿主自己也会因为注册随 ctx 释放而发 tools/change）
      if (joined) { try { elect(key); } catch (error) {} }
    };
    let bound = false;
    try {
      if (typeof ctx.effect === "function") { ctx.effect(() => release, "fl-bash claim"); bound = true; }
    } catch (error) {}
    if (!bound) {
      try { if (typeof ctx.on === "function") ctx.on("dispose", release); } catch (error) {}
    }
    if (readyToJoin()) join();
    else {
      const st = intent.state;
      const hint = presetsRowHint(ctx);
      const wait = st === "pending" || st === "loading" || st === "claimed" || hint === "present" ? DEFER.long : DEFER.short;
      log("info", "waiting up to " + wait + " ms for dsh-flash-presets to report whether it provides fl_bash (intent=" + (st ?? "none-yet") + ", presets fl-bash row: " + hint + ")");
      intent.listeners.add(onChange);
      c.watchers.add(onChange);
      timer = setTimeout(() => {
        timer = undefined;
        if (joined || released) return;
        log(hint === "present" || st !== undefined ? "warn" : "info", "dsh-flash-presets did not report within " + wait + " ms; the standalone row registers fl_bash (if presets claims it later, it takes over)");
        join();
      }, wait);
      if (typeof timer.unref === "function") timer.unref();
    }
    if (typeof ctx.on === "function") {
      // 第三方的 fl_bash 被注销后补上
      try {
        ctx.on("tools/change", () => {
          if (c.claims.includes(claim) && claim.waiting && !claim.active && lookup(registry, TOOL_NAME) === undefined) elect(key);
        });
      } catch (error) {}
      // 会话销毁时立刻回收该会话的沙箱待命进程，避免持有已释放会话的私有临时目录/令牌
      try {
        ctx.on("agent/disposed", (payload) => {
          const sid = payload?.agent?.session?.id ?? payload?.session?.id;
          if (sid !== undefined && sid !== null) sandboxStandbyPool.evictSession(sid);
        });
      } catch (error) {}
    }
  }
  return { name, inject, Config, apply: applyPlugin };
}

const standalone = createPlugin({ owner: "fl-bash" });
export const apply = standalone.apply;
export default standalone;
