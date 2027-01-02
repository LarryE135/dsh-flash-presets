// fl-bash：Windows x64 Bash 兼容 shell 工具（fl_bash，底层内嵌 flash-sh.exe）。
// 支持独立包（fl-bash-standalone）与 dsh-flash-presets 组件行（id: fl-bash，优先），经进程级协调器防双注册。
// 开关：DSH_FL_BASH（兼容 DSH_FLASH_SH）> config.enabled > 默认 false；安全面均为 fail-closed（见 README）。
import fs from "node:fs";
import { stageRuntimeBinary } from "./fl-bash/runtime-bin.js?api=4";
import { BACKGROUND_SCHEMA, PROMOTED_SCHEMA, startBackground } from "./fl-bash/jobs.js?api=6";
import os from "node:os";
import path from "node:path";
// 同进程升级时与旧版 ESM 缓存隔离。待命池必须和入口共用同一份输出、环境模块。
import {
  envOf, errorText, sha256File, isSecretEnv, isShellControlEnv, childEnv, EXEC_HIJACK_ENV, GIT_SAFE_CONFIG,
  taskkillCommand, timeoutSeconds, spawnExitCode, validConfinement,
} from "./fl-bash/env.js?api=5";
import {
  PREVIEW_MAX_CHARS, APPROVAL_HEAD_COLS, APPROVAL_LINE_COLS,
  commandPreview, visibleText, fitCols, commandHead, askSummary, approvalText,
} from "./fl-bash/approval-ui.js?api=5";
import {
  SPILL_TOTAL_CAP, SPILL_MAX_AGE_MS, SPILL_PREFIX, LEGACY_SPILL_PREFIXES, TIMEOUT_MARK, RAW_INLINE_MAX,
  _resetSpill, spillUsage, removeSpillDir, cleanupSessionSpill, cleanupStaleSpills, utf8HeadEnd, utf8TailStart, Capture,
} from "./fl-bash/spill.js?api=6";
import {
  DEFAULT_BIN, GUARD_GRACE_MS, CLOSE_DEADLINE_MS, EXIT_DRAIN_GRACE_MS, EXIT_DRAIN_MAX_MS, STANDBY_IDLE_MS,
  SANDBOX_STANDBY_MAX_SLOTS, SANDBOX_STANDBY_READY_TIMEOUT_MS, SANDBOX_STANDBY_MAX_FAIL_STREAK,
  encodeStandbyFrame, supportsStandbyVersion, StandbyPool,
  sandboxStandbyEnv, sandboxStandbyKey, SandboxedStandbyPool, runFlashSh, isSpawnFailed,
  needsCommandFrame, isFrameUnsent, isReadFailed,
} from "./fl-bash/standby.js?api=8";
import {
  TOOL_NAME, OWNERS, PRESETS_INTENT_KEY, presetsIntent, setPresetsIntent,
  DEFER, _setDeferTimings, coordinator, SHARED_REGISTRY_KEY, registryKey,
  claimTool, lookup, elect, claimsSnapshot, presetsRowHint, configDiff,
} from "./fl-bash/coordinator.js?api=4";

export {
  envOf, sha256File, isSecretEnv, isShellControlEnv, childEnv, EXEC_HIJACK_ENV, GIT_SAFE_CONFIG,
  taskkillCommand, timeoutSeconds, spawnExitCode,
  PREVIEW_MAX_CHARS, APPROVAL_HEAD_COLS, APPROVAL_LINE_COLS,
  commandPreview, visibleText, fitCols, commandHead, askSummary, approvalText,
  SPILL_TOTAL_CAP, SPILL_MAX_AGE_MS, SPILL_PREFIX, LEGACY_SPILL_PREFIXES, TIMEOUT_MARK, RAW_INLINE_MAX,
  _resetSpill, spillUsage, removeSpillDir, cleanupSessionSpill, cleanupStaleSpills, utf8HeadEnd, utf8TailStart, Capture,
  DEFAULT_BIN, GUARD_GRACE_MS, CLOSE_DEADLINE_MS, EXIT_DRAIN_GRACE_MS, EXIT_DRAIN_MAX_MS, STANDBY_IDLE_MS,
  SANDBOX_STANDBY_MAX_SLOTS, SANDBOX_STANDBY_READY_TIMEOUT_MS, SANDBOX_STANDBY_MAX_FAIL_STREAK,
  encodeStandbyFrame, supportsStandbyVersion, StandbyPool,
  sandboxStandbyEnv, sandboxStandbyKey, SandboxedStandbyPool, runFlashSh, isSpawnFailed,
  TOOL_NAME, OWNERS, PRESETS_INTENT_KEY, presetsIntent, setPresetsIntent,
  _setDeferTimings, coordinator, SHARED_REGISTRY_KEY, registryKey,
  claimsSnapshot, presetsRowHint, configDiff,
};

export const name = "fl-bash";
export const inject = ["tools"];
const TAG = "[fl-bash]";

export const DEFAULTS = Object.freeze({
  enabled: false,
  timeoutMs: 120000,
  maxTimeoutMs: 600000,
  promoteOnTimeout: false,
  foregroundWaitMs: 90000,
  maxOutputBytes: 30000,
  encoding: "utf-8",
  allowNonWindows: false,
  approval: "sandboxed",
  approvalMemory: "session",
  sandbox: "auto",
  exitDrainGraceMs: EXIT_DRAIN_GRACE_MS,
  exitDrainMaxMs: EXIT_DRAIN_MAX_MS,
});
const APPROVAL_MODES = ["read-only", "sandboxed", "off"];
const MEMORY_MODES = ["session", "off"];
const SANDBOX_MODES = ["auto", "off"];
const OUTPUT_ENCODINGS = ["utf-8", "raw"];

const MAX_TIMEOUT_MS = 86400000;
const MAX_EXIT_DRAIN_MS = 600000;

// ── Config：schemastery（DSH 自己用的 schema 库）优先，退回手写 Standard Schema ─────────────────
function buildSchemasteryConfig(Schema) {
  return Schema.object({
    enabled: Schema.boolean().default(DEFAULTS.enabled).description("总开关；也可用环境变量 DSH_FL_BASH=1 / 0 覆盖（旧名 DSH_FLASH_SH 仍认）"),
    binPath: Schema.string().description("自定义 flash-sh 可执行文件路径（默认用本包 vendor/win32-x64/flash-sh.exe；空字符串 = 未设置）"),
    timeoutMs: Schema.natural().min(1).max(MAX_TIMEOUT_MS).default(DEFAULTS.timeoutMs).description("单次调用默认超时（毫秒）"),
    maxTimeoutMs: Schema.natural().min(1).max(MAX_TIMEOUT_MS).default(DEFAULTS.maxTimeoutMs).description("模型可请求的最大超时（毫秒）"),
    promoteOnTimeout: Schema.boolean().default(DEFAULTS.promoteOnTimeout).description("前台等待到期后将原命令转为 DSH 后台任务。需宿主支持。自动模式下未传 timeoutMs 时，以 maxTimeoutMs 为总上限"),
    foregroundWaitMs: Schema.natural().min(1).max(MAX_TIMEOUT_MS).default(DEFAULTS.foregroundWaitMs).description("开启自动转后台后，前台等待的毫秒数（默认 90000）"),
    maxOutputBytes: Schema.natural().min(1).default(DEFAULTS.maxOutputBytes).description("stdout / stderr 各自回传给模型的最大字节数（保留头尾）"),
    encoding: Schema.union(OUTPUT_ENCODINGS).default(DEFAULTS.encoding).description("默认用 UTF-8 显示输出。raw 以 Base64 或临时文件返回原始字节，可由单次调用覆盖"),
    allowNonWindows: Schema.boolean().default(DEFAULTS.allowNonWindows).description("仅供开发验证：允许在非 Windows x64 上注册（需同时给 binPath）"),
    approval: Schema.union(APPROVAL_MODES).default(DEFAULTS.approval).description("何时请求用户审批：sandboxed=会话不是完全访问时（默认）；read-only=仅会话为只读时；off=从不（风险见 README）"),
    approvalMemory: Schema.union(MEMORY_MODES).default(DEFAULTS.approvalMemory).description("session 按命令、特征和文件目标记忆，读取工作区及临时目录之外的文件不记忆。off 每次都问。仅用于退回模式"),
    sandbox: Schema.union(SANDBOX_MODES).default(DEFAULTS.sandbox).description("auto=有 DSH 沙箱（ctx.sandbox）时在沙箱里运行，审批对齐 DSH 原生 shell，沙箱不可用时自动退回按命令审批；off=始终按命令审批、不进沙箱。也可用环境变量 DSH_FL_BASH_SANDBOX=0 / 1 覆盖"),
    exitDrainGraceMs: Schema.natural().min(0).max(MAX_EXIT_DRAIN_MS).default(DEFAULTS.exitDrainGraceMs).description("根进程退出后，输出管道仍被后代占用时等待静默排空的毫秒数（默认 400；0=关闭该排空，恢复等待 close）。也可用环境变量 DSH_FL_BASH_EXIT_DRAIN_GRACE_MS 或 DSH_FL_BASH_EXIT_DRAIN=0 调整/关闭"),
    exitDrainMaxMs: Schema.natural().min(0).max(MAX_EXIT_DRAIN_MS).default(DEFAULTS.exitDrainMaxMs).description("根进程退出后排空的绝对上限（毫秒，默认 2000，0 关闭排空）。可用 DSH_FL_BASH_EXIT_DRAIN_MAX_MS 覆盖"),
  });
}

const FIELD_TYPES = {
  enabled: "boolean",
  binPath: "string",
  timeoutMs: "count",
  maxTimeoutMs: "count",
  promoteOnTimeout: "boolean",
  foregroundWaitMs: "count",
  maxOutputBytes: "count",
  encoding: "encoding",
  allowNonWindows: "boolean",
  approval: "approval",
  approvalMemory: "memory",
  sandbox: "sandbox",
  exitDrainGraceMs: "duration",
  exitDrainMaxMs: "duration",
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
    else if (kind === "count") ok = typeof v === "number" && Number.isInteger(v) && v >= 1 && (key === "maxOutputBytes" || v <= MAX_TIMEOUT_MS);
    else if (kind === "duration") ok = typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_EXIT_DRAIN_MS;
    else if (kind === "encoding") ok = OUTPUT_ENCODINGS.includes(v);
    else if (kind === "approval") ok = APPROVAL_MODES.includes(v);
    else if (kind === "sandbox") ok = SANDBOX_MODES.includes(v);
    else ok = MEMORY_MODES.includes(v);
    if (!ok) {
      const expect = kind === "count" ? "a positive integer"
        : kind === "duration" ? "a non-negative integer <= " + MAX_EXIT_DRAIN_MS
        : kind === "encoding" ? "one of " + OUTPUT_ENCODINGS.join(" / ")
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
if (envOf(process.env, "_NO_SCHEMASTERY") !== "1") {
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
  if (merged.binPath && !path.isAbsolute(merged.binPath)) merged.binPath = path.resolve(merged.binPath);
  if (!APPROVAL_MODES.includes(merged.approval)) merged.approval = DEFAULTS.approval;
  if (!OUTPUT_ENCODINGS.includes(merged.encoding)) merged.encoding = DEFAULTS.encoding;
  if (!MEMORY_MODES.includes(merged.approvalMemory)) merged.approvalMemory = DEFAULTS.approvalMemory;
  const sbFlag = envOf(env, "_SANDBOX");
  if (sbFlag === "0") merged.sandbox = "off";
  if (sbFlag === "1") merged.sandbox = "auto";
  if (!SANDBOX_MODES.includes(merged.sandbox)) merged.sandbox = DEFAULTS.sandbox;
  merged.promoteOnTimeout = merged.promoteOnTimeout === true;
  if (!Number.isInteger(merged.foregroundWaitMs) || merged.foregroundWaitMs < 1 || merged.foregroundWaitMs > MAX_TIMEOUT_MS) merged.foregroundWaitMs = DEFAULTS.foregroundWaitMs;
  if (!Number.isInteger(merged.exitDrainGraceMs) || merged.exitDrainGraceMs < 0 || merged.exitDrainGraceMs > MAX_EXIT_DRAIN_MS) merged.exitDrainGraceMs = DEFAULTS.exitDrainGraceMs;
  if (!Number.isInteger(merged.exitDrainMaxMs) || merged.exitDrainMaxMs < 0 || merged.exitDrainMaxMs > MAX_EXIT_DRAIN_MS) merged.exitDrainMaxMs = DEFAULTS.exitDrainMaxMs;
  const drainGraceEnv = envOf(env, "_EXIT_DRAIN_GRACE_MS");
  if (drainGraceEnv !== undefined && /^\d+$/.test(drainGraceEnv)) merged.exitDrainGraceMs = Math.min(MAX_EXIT_DRAIN_MS, Number(drainGraceEnv));
  const drainMaxEnv = envOf(env, "_EXIT_DRAIN_MAX_MS");
  if (drainMaxEnv !== undefined && /^\d+$/.test(drainMaxEnv)) merged.exitDrainMaxMs = Math.min(MAX_EXIT_DRAIN_MS, Number(drainMaxEnv));
  if (envOf(env, "_EXIT_DRAIN") === "0") merged.exitDrainGraceMs = 0;
  return merged;
}

/** 是否应注册；不注册时给出原因（写日志用） */
export function decide(cfg, platform = process.platform, arch = process.arch) {
  if (cfg.enabled !== true) return { register: false, reason: "disabled (config.enabled=false; set it to true or DSH_FL_BASH=1)" };
  const winx64 = platform === "win32" && arch === "x64";
  if (!winx64 && cfg.allowNonWindows !== true) return { register: false, reason: "only active on Windows x64 (this is " + platform + "-" + arch + ")" };
  if (!winx64 && blank(cfg.binPath)) return { register: false, reason: "non-Windows test mode needs binPath" };
  const bin = blank(cfg.binPath) ? DEFAULT_BIN : path.resolve(cfg.binPath);
  let ok = false;
  const hadNoAsar = Object.prototype.hasOwnProperty.call(process, "noAsar");
  const prevNoAsar = process.noAsar;
  let toggled = false;
  try { process.noAsar = true; toggled = true; } catch (error) {}
  try {
    ok = fs.statSync(bin).isFile();
  } catch (error) {} finally {
    if (toggled) {
      try { if (hadNoAsar) process.noAsar = prevNoAsar; else delete process.noAsar; } catch (error) { try { process.noAsar = prevNoAsar; } catch (e2) {} }
    }
  }
  if (!ok) return { register: false, reason: "binary not found: " + bin };
  return { register: true, bin, custom: path.resolve(bin) !== path.resolve(DEFAULT_BIN) };
}

// 子进程环境脱敏 / 审批卡文案已拆至 ./fl-bash/env.js 与 ./fl-bash/approval-ui.js

// ── 命令分类（fail-closed：判不准一律 cacheable=false；先归一化再比名单，规则键保原样）──
const OPERATORS = ["&&", "||", ";;", "|&", "|", ";", "&", "(", ")", "\n"];
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "csh", "tcsh", "ash", "yash", "flash-sh", "cmd", "powershell", "powershell_ise", "pwsh", "wsl", "busybox", "git-bash", "conhost", "wt"]);
const WRAPPERS = new Set(["sudo", "doas", "runas", "su", "runuser", "gosu", "env", "nohup", "xargs", "timeout", "command", "builtin", "exec", "nice", "renice", "time", "stdbuf", "watch", "start", "parallel", "coproc", "setsid", "chroot", "flock", "ionice", "taskset", "chrt", "numactl", "cpulimit", "strace", "ltrace", "gdb", "lldb", "valgrind", "script", "unbuffer", "faketime", "fakeroot", "firejail", "proot", "catchsegv", "entr", "vim", "vi", "nvim", "view", "ex", "ed", "emacs", "call", "npx", "bunx", "pnpx", "uvx", "pipx", "dotnet-script", "cmdkey", "psexec", "wmic", "forfiles", "at"]);
const EVALS = new Set(["eval", "source", ".", "trap", "alias", "enable", "hash", "fc", "bind", "complete", "compgen"]);
const KEYWORDS = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}"]);
// 出现在命令位、且下一个词仍在命令位的保留字（parser.rs parse_pipeline 的 time / !，parse_command 的 { if while until，
// 以及 then / else / elif / do 之后的命令列表）
const CMDPOS_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"]);
// flash-sh applets/awk.rs KEYWORDS + switch/case：这些词之后的 / 开始正则；普通名字 / 内建函数 / 数字 / 字符串 / ) ] $ ++ -- 之后的 / 是除号
const AWK_KW = new Set(["BEGIN", "END", "BEGINFILE", "ENDFILE", "function", "func", "if", "else", "while", "for", "do", "break", "continue", "next", "nextfile", "exit", "return", "delete", "in", "getline", "print", "printf", "case"]);
const AWK_DANGER = /system\s*\(|(^|[^|])\|(?!\|)|\b(print|printf)\b[^;}]*>|@load|@include|(?:^|[^A-Za-z0-9_])@[A-Za-z_]|\bENVIRON\b/;
// 0.1.6 的 sed 判定，作为 sedScriptDangerous 的兜底（任一命中即每次都问）
// 命令原文（含引号内）里的命令替换：变量值在算术上下文里会被 bash 当下标求值
const STORED_SUBST = /\$\(|`/;
const SED_LEGACY_DANGER = /(?:^|[;\n\r{}])\s*(?:[0-9$,~+]+|\/[^/]*\/[IM]*|\\[^\s\n\r][^\\\n\r]*[IM]*)?\s*!?\s*(?:e(?:\s|$|[;}{(./~'"`\\$])|[wWrR](?:\s|$|[^\s;}\n\r]))|\/[gpiImMe0-9]*(?:e(?:\s|$|[;}])|[wW](?:\s|$|[^\s;}\n\r]))|(?:^|[^A-Za-z0-9_\\])s([^\\\s\n\rA-Za-z0-9])(?:\\.|(?!\1)[^\n\r])*\1(?:\\.|(?!\1)[^\n\r])*\1[gpiImMe0-9]*(?:e(?:\s|$|[;}\n\r])|[wW](?:\s|$|[^\s;}\n\r]))|(?:^|[;\n\r{}/#!|@:,%~])\s*(?:[0-9$,~+]+\s*)?[dDpPnNhHgGx=Flz]\s+(?:e(?:\s|$|[;}{(./~'"`\\$])|[wWrR](?:\s|$))/;
const INTERPRETER_RE = /^(python[\d.]*t?|pythonw[\d.]*t?|py|pypy[\d.]*|node|nodejs|deno|bun|ts-node|tsx|ruby[\d.]*|irb|jruby|perl[\d.]*|php[\d.]*|lua[\d.]*|luajit|tclsh[\d.]*|wish[\d.]*|rscript|r|julia|osascript|jshell|groovy|scala|kotlin|kotlinc|swift|csi|jrunscript|cscript|wscript|mshta|awk|gawk|mawk|nawk)$/;
const AWKS = new Set(["awk", "gawk", "mawk", "nawk"]);
// 按 getopt 规则解析 awk 短选项簇：遇到 v/F 后剩余字符都是选项值，绝不再按 e/f/E/l/i/W/p/d/o 解读
function awkShortOptInfo(x) {
  if (!x.startsWith("-") || x.startsWith("--") || x === "-") return null;
  for (let j = 1; j < x.length; j++) {
    const ch = x[j];
    if (ch === "v" || ch === "F") return { kind: "val", attached: j + 1 < x.length };
    if (ch === "e") return { kind: "expr", attached: j + 1 < x.length, expr: x.slice(j + 1) };
    if ("fEliWpdo".includes(ch) || !/^[a-zA-Z]$/.test(ch)) return { kind: "danger" };
  }
  return { kind: "flag" };
}
// 只读免审批的命令头（flash-sh 内置 applet / shell 内建，只读、不执行别的程序）。find / sed / awk / printf 另有参数检查；tee / xargs / env 等不在内。
// jq 不在内：flash-sh 默认先走 PATH 找外部 jq（FLASH_SH_JQ=builtin 才强制内置）。
const READONLY_HEADS = new Set([":", "ls", "cat", "head", "tail", "wc", "grep", "sort", "uniq", "cut", "tr", "diff", "cmp", "basename", "dirname", "realpath", "readlink", "pwd", "echo", "printf", "seq", "nl", "tac", "comm", "paste", "fold", "du", "md5sum", "sha256sum", "base64", "test", "[", "true", "false", "find", "sed", "awk"]);
// 这些命令的参数只是字面文本、不当作文件读，不做「参数指向工作区外」检查
const READONLY_TEXT_ONLY = new Set([":", "echo", "printf", "seq", "basename", "dirname", "true", "false", "tr"]);
// base64/tr/fold/nl 带 -o/--output 提前按写文件处理（防御后续兼容带输出选项）
const OUTPUT_FLAG_HEADS = new Set(["base64", "tr", "fold", "nl"]);
const SORT_SHORT_VAL = "ktST";
const SHUF_SHORT_VAL = "ni";
const SORT_LONG_VAL = /^--(key|field-separator|buffer-size|parallel|temporary-directory|batch-size|random-source|files0-from|compress-program|sort)$/;
const SHUF_LONG_VAL = /^--(head-count|input-range|random-source)$/;
const outputFlagOf = (a, shortValChars = "") => {
  const t = String(a);
  const lm = /^--([^=]+)(=([\s\S]*))?$/.exec(t);
  if (lm) return "output".startsWith(lm[1]) ? { out: true, inline: lm[2] !== undefined, value: lm[3] ?? "" } : null;
  if (!t.startsWith("-") || t.startsWith("--") || t.length < 2) return null;
  for (let j = 1; j < t.length; j++) {
    const ch = t[j];
    if (ch === "o") return { out: true, inline: j + 1 < t.length, value: t.slice(j + 1) };
    if (shortValChars.includes(ch)) return { out: false, skipNext: j + 1 === t.length };
  }
  return null;
};
const hasOutputFlag = (args, shortValChars = "", longValRe = null) => {
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--") return false;
    const of = outputFlagOf(a, shortValChars);
    if (of) {
      if (of.out) return true;
      if (of.skipNext) k += 1;
      continue;
    }
    if (longValRe && !a.includes("=") && longValRe.test(a)) k += 1;
  }
  return false;
};
// 改变权限 / 链接 / 系统状态 / 网络 / 进程 / 补丁：每次都问
const ALWAYS_DANGEROUS = new Set(["dd", "mkfs", "format", "diskpart", "fdisk", "parted", "mount", "umount", "reg", "regedit", "regsvr32", "rundll32", "msiexec", "certutil", "bitsadmin", "shutdown", "reboot", "halt", "poweroff", "kill", "killall", "pkill", "taskkill", "tskill", "setx", "schtasks", "sc", "net", "net1", "netsh", "fsutil", "subst", "msbuild", "pcalua", "icacls", "cacls", "takeown", "attrib", "bcdedit", "chsh", "crontab", "systemctl", "service", "launchctl", "curl", "wget", "ssh", "ssh-keygen", "scp", "sftp", "rsync", "nc", "ncat", "netcat", "socat", "telnet", "ftp", "tftp", "chmod", "chown", "chgrp", "chattr", "setfacl", "xattr", "ln", "mklink", "junction", "patch", "mshta", "wscript", "cscript", "explorer", "invoke-expression", "iex", "useradd", "userdel", "usermod", "passwd", "visudo", "apt", "apt-get", "yum", "dnf", "pacman", "brew", "choco", "winget", "scoop", "pip", "pip3", "uv", "robocopy", "xcopy", "esentutl", "replace", "scalar", "gitk", "git-gui", "git-receive-pack", "git-upload-pack", "git-send-pack", "git-http-push", "git-remote-ext"]);
// 已知纯只读外部查验命令（不含命令执行或写文件选项）与常见壳控制内建：不触发未建模外部命令的敏感路径/写目标保守拦截
// （rg/ag/fd/bat/less/more/man 等带有 --pre/-x/--pager/-o/-P 等可执行/写选项的命令不放进此名单，由下方专用分支按选项 fail-closed 审计）
const READONLY_EXTERNAL = new Set(["stat", "file", "strings", "which", "where", "type", "uname", "whoami", "id", "hostname", "date", "nproc", "uptime", "df", "free", "ps", "jq", "help", "hexdump", "od", "readelf", "nm", "objdump", "otool", "pdfinfo", "sha1sum", "sha512sum", "cksum", "sum", "b2sum", "shopt", "set", "unset", "shift", "return", "exit", "break", "continue", "wait", "jobs", "fg", "bg", "dirs", "ulimit", "umask", "times", "getopts", ":", "true", "false", "[", "[["]);
// 常见会写出文件的外部编译器/链接器/密钥/媒体/打包/转换工具（H-03：显式按写工具建模，防 Route A 敏感写零审批与 Route B 越界记忆；sqlite3/psql/mysql/duckdb 由专用数据库分支建模）
const KNOWN_EXTERNAL_WRITERS_RE = /^(?:(?:[a-z0-9_.-]+-)?(?:gcc|g\+\+|cc|c\+\+|clang|clang\+\+|ld|lld|as|nasm|yasm|objcopy|strip|windres|dlltool|ranlib|rustc|zig|gfortran|tcc|dmd|ldc2|gdc|nim|crystal|ocamlopt|ocamlc|ghc)(?:-\d+(?:\.\d+)*)?|cl|clang-cl|link|lib|ml|ml64|rc|csc|vbc|fsc|javac|kotlinc|scalac|swiftc|openssl|gpg|gpg2|age|minisign|cosign|keytool|iconv|ffmpeg|magick|convert|mogrify|gm|gs|gswin64c|gswin32c|pandoc|pdflatex|xelatex|lualatex|typst|makecab|cabarc|wix|candle|light|esbuild|tsc|rollup|webpack|vite|swc|terser|uglifyjs|sass|scss|lessc|protoc|flatc|thrift|xxd|dot|neato|qpdf|pdftk|mutool|soffice|libreoffice|wkhtmltopdf)$/;
// 有专用解析器的命令也要检查响应文件与通用输出选项，不能依靠互斥分支兜底。
const WRITER_FAMILY_RE = /^(?:cargo|go|gh|bun|npm|pnpm|yarn|dotnet|nuget|gem|twine|poetry|uv|flit|hatch|pdm|pipenv|bundle|bundler|mise)$/;
const BUILD_RUNNER_RE = /^(?:make|gmake|mingw32-make|nmake|ninja|ninja-build|cmake|msbuild)$/;
const FAMILY_DEST_RE = /^(--?(?:out(?:put)?(?:[-_]?(?:file|dir|directory|path))?|pack-destination|install-dir|target-dir|dest(?:ination)?|cache|cache-dir|prefix|dir|cwd|bin-dir|bindir|path|root|artifacts-path)|-O)(?:=(.*))?$/is;
const EXTERNAL_COMPILER_NO_OUT_RE = /^(?:(?:[a-z0-9_.-]+-)?(?:gcc|g\+\+|cc|c\+\+|clang|clang\+\+|ld|lld|rustc|zig|gfortran|tcc)(?:-\d+(?:\.\d+)*)?|cl|clang-cl|link)$/;
const EXTERNAL_OUT_SPLIT = /^(?:-[ofOdKw]|--?out(?:put)?(?:[-_]?(?:file|dir|document|path))?|-keyout|--(?:dest|destination|target|target[-_]?dir|artifact[-_]?dir|artifacts[-_]?path|file|keyout|write[-_]?out|junit[-_]?xml|basetemp|cache[-_]?dir|report[-_]?(?:file|dir)|log[-_]?file|save|to|prefix))$/i;
const EXTERNAL_OUT_EQ = /^(?:--?(?:out(?:put)?(?:[-_]?(?:file|dir|document|path))?|keyout|dest(?:ination)?|target(?:[-_]?dir)?|artifact[-_]?dir|artifacts[-_]?path|file|write[-_]?out|junit[-_]?xml|basetemp|cache[-_]?dir|report[-_]?(?:file|dir)|log[-_]?file|save|to|prefix)|(?:of|out|output|file|dest|target))=(.*)$/is;
const EXTERNAL_MSVC_OUT = /^[-\/](?:(?:OUT|IMPLIB|PDB|MAP):|(?:Fe|Fo|Fd|Fi):?)(.+)$/i;
// [audit5 C9] link（硬链接）：两个名字指向同一份数据，之后写任一个都会改另一个 → 两个参数都按写目标查（敏感路径 / 工作区外）
const WRITE_ALL_ARGS = new Set(["touch", "mkdir", "rm", "rmdir", "tee", "truncate", "unlink", "link", "shred", "del", "erase", "rd", "mv", "move", "ren", "rename"]);
const WRITE_LAST_ARG = new Set(["cp", "copy", "install"]);
// [audit4 C7] 解包 / 解码工具：写到哪些路径由归档内容决定，命令行上看不到 → 每次都问（tar / unzip / 7z / ar 另有细分判断）
const UNPACKERS = new Set(["star", "jar", "cpio", "bsdcpio", "pax", "unrar", "rar", "unar", "lha", "lhasa", "cabextract", "ditto", "uudecode", "uudeview", "expand", "extrac32", "bsdunzip", "unarj", "arj", "zpaq", "lrzip", "lrunzip", "dpkg-deb", "rpm2cpio", "msiextract"]);
// [audit4 C7] 压缩 / 解压工具：输入文件会被替换掉，解压出的文件名是去掉后缀的名字（或 -o 的值）→ 都当写入目标走敏感路径检查
const DECOMPRESSORS = new Set(["gzip", "gunzip", "pigz", "unpigz", "zstd", "unzstd", "zstdmt", "pzstd", "xz", "unxz", "lzma", "unlzma", "bzip2", "bunzip2", "pbzip2", "lbzip2", "lz4", "unlz4", "lzip", "plzip", "lzop", "brotli", "compress", "uncompress"]);
// 按名字给变量赋值的内建命令：给下面这些变量赋值会改变之后命令的查找 / 执行方式
const ASSIGNING_BUILTINS = new Set(["export", "declare", "typeset", "local", "readonly", "read", "printf", "mapfile", "readarray", "let", "getopts", "unset", "wait"]);
// 与 env.js 的 EXEC_HIJACK_ENV 共享单一来源，并补齐路径/环境前缀族、OLDPWD/MSYS 路径转换、分页/检索配置劫持与 FLASH_SH_* 控制变量
const DANGER_VAR_EXTRA = /^(PATH|PATHEXT|COMSPEC|HOME|USERPROFILE|OLDPWD|MSYS_NO_PATHCONV|MSYS2_ARG_CONV_EXCL|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|LD_\w*|DYLD_\w*|PYTHON\w*|PERL\w*|RUBY\w*|GEM_\w*|GIT_\w*|NPM_CONFIG_\w*|SSH_\w*|BASH_FUNC_\w*|CARGO_\w*|PIP_\w*|YARN_\w*|FLASH_SH_\w*|RIPGREP_CONFIG_PATH|LESS|LESSOPEN|LESSCLOSE|LESSKEY|LESSKEYIN|LESSHISTFILE|PAGER|MANPAGER|MANOPT|BAT_PAGER|BAT_OPTS|BAT_CONFIG_PATH|BAT_CONFIG_DIR|PSQLRC|PSQL_PAGER|PSQL_HISTORY|MYSQL_PAGER|MYSQL_HISTFILE|SQLITE_HISTORY)$/i;
const DANGER_VAR = new RegExp(`(?:${EXEC_HIJACK_ENV.source})|(?:${DANGER_VAR_EXTRA.source})`, "i");
const ARITH_ASSIGN_RE = /\b([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[[^\[\]]*\])?\s*(?:[+\-*/%&|^]|<<|>>)?=(?!=)|\b([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[[^\[\]]*\])?\s*(?:\+\+|--)|(?:\+\+|--)\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[[^\[\]]*\])?/g;
function scanArithTargets(expr) {
  const raw = String(expr ?? "");
  const unescaped = raw.replace(/\\\r?\n/g, "").replace(/\\(.)/g, "$1");
  const unquoted = unescaped.replace(/['"]/g, "");
  const candidates = [...new Set([raw, unescaped, unquoted])];
  const vars = new Set();
  let unbalanced = false;
  let nestedBracket = false;
  for (const s of candidates) {
    for (const m of s.matchAll(ARITH_ASSIGN_RE)) {
      const nm = m[1] || m[2] || m[3];
      if (nm) vars.add(nm);
    }
    for (const m of s.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\[/g)) {
      let depth = 1;
      let j = m.index + m[0].length;
      while (j < s.length && depth > 0) {
        if (s[j] === "[") { depth += 1; nestedBracket = true; }
        else if (s[j] === "]") depth -= 1;
        j += 1;
      }
      if (depth > 0) {
        unbalanced = true;
        vars.add(m[1]);
      } else {
        const after = s.slice(j);
        const before = s.slice(0, m.index);
        if (/^\s*(?:(?:[+\-*/%&|^]|<<|>>)?=(?!=)|\+\+|--)/.test(after) || /(?:\+\+|--)\s*$/.test(before)) {
          vars.add(m[1]);
        }
      }
    }
  }
  return { vars: [...vars], unbalanced, nestedBracket };
}

/** 把命令切成词与运算符（理解引号与反斜杠；只为分类，不做展开）。 */
function lex(command) {
  const tokens = [];
  const flags = { substitution: false, heredoc: false, heredocSubst: false, heredocBadDelim: false, unbalanced: false, background: false, complexArith: false };
  const heredocSpans = [];
  let i = 0;
  let inCond = false;
  let cmdPos = true;
  let lastWord = null; // 上一个普通词（判断 for (( … )) 用）
  const pendingHeredocs = [];
  let expectHeredocDelim = null;
  const s = command;
  // text：去掉引号/转义后的字面；bare：未加引号、未转义的字符（判断 glob / 花括号 / ~ 展开用）；raw：原文
  let word = null;
  const flush = () => {
    if (word !== null) {
      const tok = { type: "word", ...word, raw: s.slice(word.start, i) };
      tokens.push(tok);
      if (expectHeredocDelim !== null) {
        if (tok.dollar || /[$`]/.test(tok.raw)) flags.heredocBadDelim = true;
        pendingHeredocs.push({
          delim: tok.text,
          stripTabs: expectHeredocDelim.stripTabs,
          // 只有真正的反斜杠转义或引号才给 heredoc 分隔符加引号；续行 \<newline> 不算
          quoted: tok.quoted || tok.escaped,
        });
        expectHeredocDelim = null;
      }
      if (!inCond && cmdPos && !tok.quoted && tok.text === "[[") { inCond = true; cmdPos = false; }
      else if (inCond && !tok.quoted && tok.text === "]]") inCond = false;
      else if (!inCond) cmdPos = cmdPos && !tok.quoted && CMDPOS_KEYWORDS.has(tok.text);
      lastWord = tok;
      word = null;
    }
  };
  const consumeHeredocs = () => {
    while (pendingHeredocs.length > 0) {
      const hd = pendingHeredocs.shift();
      let closed = false;
      let continued = false;
      const bodyStart = i;
      let bodyEnd = i;
      while (i < s.length) {
        const nl = s.indexOf("\n", i);
        const lineEnd = nl < 0 ? s.length : nl;
        let line = s.slice(i, lineEnd);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        const cmp = hd.stripTabs && !continued ? line.replace(/^\t+/, "") : line;
        bodyEnd = i;
        i = nl < 0 ? s.length : nl + 1;
        if (!continued && cmp === hd.delim) { closed = true; break; }
        if (!hd.quoted) {
          let bs = 0;
          for (let k = cmp.length - 1; k >= 0 && cmp[k] === "\\"; k--) bs += 1;
          continued = bs % 2 === 1;
        }
        bodyEnd = i;
      }
      heredocSpans.push({ start: bodyStart, bodyEnd, end: i, closed, quoted: hd.quoted });
      if (!closed) flags.unbalanced = true;
      if (!hd.quoted) {
        // 非引号 heredoc 正文内：单双引号都是普通字符，$(...) 与 `...` 均会真实展开
        const body = s.slice(bodyStart, bodyEnd);
        for (let bi = 0; bi < body.length; bi++) {
          if (body[bi] === "\\" && bi + 1 < body.length) { bi += 1; continue; }
          if (body[bi] === "`" || (body[bi] === "$" && body[bi + 1] === "(")) {
            flags.substitution = true;
            flags.heredocSubst = true;
            break;
          }
        }
      }
    }
  };
  const ensure = () => { if (word === null) word = { text: "", bare: "", quoted: false, escaped: false, dollar: false, ansiEscape: false, start: i }; return word; };
  const scanBacktick = (out) => {
    flags.substitution = true;
    out.text += "`";
    i += 1;
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) { out.text += s.slice(i, i + 2); i += 2; continue; }
      out.text += ch;
      i += 1;
      if (ch === "`") return true;
    }
    flags.unbalanced = true;
    return false;
  };
  const scanLegacyArith = (out) => {
    out.dollar = true;
    out.text += "$[";
    i += 2;
    let depth = 1;
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) { out.text += s.slice(i, i + 2); i += 2; continue; }
      if (ch === "`") { if (!scanBacktick(out)) return false; continue; }
      if (ch === "$" && s[i + 1] === "(") { if (!scanParen(out)) return false; continue; }
      if (ch === "$" && s[i + 1] === "{") { if (!scanBrace(out, false)) return false; continue; }
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        out.text += "]";
        i += 1;
        depth -= 1;
        if (depth === 0) return true;
        continue;
      }
      out.text += ch;
      i += 1;
    }
    flags.unbalanced = true;
    return false;
  };
  const scanSingleIn = (out, ansi) => {
    out.text += ansi ? "$'" : "'";
    i += ansi ? 2 : 1;
    while (i < s.length) {
      const ch = s[i];
      if (ansi && ch === "\\" && i + 1 < s.length) { out.text += s.slice(i, i + 2); i += 2; continue; }
      out.text += ch;
      i += 1;
      if (ch === "'") return true;
    }
    flags.unbalanced = true;
    return false;
  };
  const scanParen = (out) => {
    flags.substitution = true;
    out.dollar = true;
    out.text += "$(";
    i += 2;
    let depth = 1;
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) { out.text += s.slice(i, i + 2); i += 2; continue; }
      if (ch === "#" && (i === 0 || /[\s;|&(]/.test(s[i - 1]))) {
        const nl = s.indexOf("\n", i);
        const end = nl < 0 ? s.length : nl;
        out.text += s.slice(i, end);
        i = end;
        continue;
      }
      if (ch === "$" && s[i + 1] === "'") { if (!scanSingleIn(out, true)) return false; continue; }
      if (ch === "$" && s[i + 1] === '"') { out.text += "$"; i += 1; if (!scanDouble(out, true)) return false; continue; }
      if (ch === "'") { if (!scanSingleIn(out, false)) return false; continue; }
      if (ch === '"') { if (!scanDouble(out, true)) return false; continue; }
      if (ch === "`") { if (!scanBacktick(out)) return false; continue; }
      if (ch === "$" && s[i + 1] === "{") { if (!scanBrace(out, false)) return false; continue; }
      if (ch === "$" && s[i + 1] === "[") { if (!scanLegacyArith(out)) return false; continue; }
      if (ch === "$" && s[i + 1] === "(") { if (!scanParen(out)) return false; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        out.text += ")";
        i += 1;
        depth -= 1;
        if (depth === 0) return true;
        continue;
      }
      out.text += ch;
      i += 1;
    }
    flags.unbalanced = true;
    return false;
  };
  const scanBrace = (out, inDbl) => {
    out.dollar = true;
    out.text += "${";
    i += 2;
    while (i < s.length) {
      const ch = s[i];
      if (ch === "\\" && i + 1 < s.length) {
        const nx = s[i + 1];
        if (nx === "\n") { i += 2; continue; }
        if (nx === "\r" && s[i + 2] === "\n") { i += 3; continue; }
        out.text += s.slice(i, i + 2);
        i += 2;
        continue;
      }
      // 对齐 parser.rs::Mode::ParamDQ：双引号内 ${...} 同样识别 '...' / $'...' / $"..."，防止内部 }" 提前闭合；
      // 若双引号内单引号/ANSI-C 串包含 } 或 "（与 POSIX/GNU bash 存在分歧面），额外置 unbalanced 保守拦截。
      if (ch === "$" && s[i + 1] === "'") {
        const start = i;
        if (!scanSingleIn(out, true)) return false;
        if (inDbl && /[}"]/.test(s.slice(start + 2, i - 1))) flags.unbalanced = true;
        continue;
      }
      if (ch === "$" && s[i + 1] === '"') { out.text += "$"; i += 1; if (!scanDouble(out, true)) return false; continue; }
      if (ch === "'") {
        const start = i;
        if (!scanSingleIn(out, false)) return false;
        if (inDbl && /[}"]/.test(s.slice(start + 1, i - 1))) flags.unbalanced = true;
        continue;
      }
      if (ch === '"') { if (!scanDouble(out, true)) return false; continue; }
      if (ch === "`") { if (!scanBacktick(out)) return false; continue; }
      if (ch === "$" && s[i + 1] === "{") { if (!scanBrace(out, inDbl)) return false; continue; }
      if (ch === "$" && s[i + 1] === "(") { if (!scanParen(out)) return false; continue; }
      if (ch === "$" && s[i + 1] === "[") { if (!scanLegacyArith(out)) return false; continue; }
      out.text += ch;
      i += 1;
      if (ch === "}") return true;
    }
    flags.unbalanced = true;
    return false;
  };
  const scanDouble = (out, keepQuotes) => {
    if (keepQuotes) out.text += '"';
    i += 1;
    let closed = false;
    while (i < s.length) {
      const d = s[i];
      if (d === "\\" && i + 1 < s.length) {
        // POSIX / bash / flash-sh：双引号内反斜杠只转义 " \ $ ` 与续行 \n / \r\n，其余原样保留反斜杠（防止 "C:\Windows\win.ini" 剥离 \）
        const next = s[i + 1];
        if (next === "\n") { i += 2; continue; }
        if (next === "\r" && s[i + 2] === "\n") { i += 3; continue; }
        if (next === '"' || next === "\\" || next === "$" || next === "`") { out.text += keepQuotes ? "\\" + next : next; i += 2; continue; }
        out.text += "\\" + next;
        i += 2;
        continue;
      }
      if (d === '"') {
        if (keepQuotes) out.text += '"';
        closed = true;
        i += 1;
        break;
      }
      if (d === "`") { if (!scanBacktick(out)) return false; continue; }
      if (d === "$" && s[i + 1] === "(") { if (!scanParen(out)) return false; continue; }
      if (d === "$" && s[i + 1] === "{") { if (!scanBrace(out, true)) return false; continue; }
      if (d === "$" && s[i + 1] === "[") { if (!scanLegacyArith(out)) return false; continue; }
      if (d === "$") out.dollar = true;
      out.text += d;
      i += 1;
    }
    if (!closed) flags.unbalanced = true;
    return closed;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      if (s[i + 1] === "\n") { i += 2; continue; }
      if (s[i + 1] === "\r" && s[i + 2] === "\n") { i += 3; continue; }
      const w = ensure();
      w.escaped = true;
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
    if (c === "$" && s[i + 1] === '"') {
      // bash locale 双引号 $"..."：剥离前导 $，按双引号串扫描
      const w = ensure();
      w.quoted = true;
      w.bare += "\u0000";
      i += 1;
      scanDouble(w, false);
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
      scanDouble(w, false);
      continue;
    }
    if (c === "`") { flags.substitution = true; const w = ensure(); w.text += c; w.bare += c; i += 1; continue; }
    if (c === "$") {
      if (s[i + 1] === "{") {
        // 未引号 ${...} 按平衡花括号扫描整词（保留内部空格与嵌套引号，防 ${PWD: 0:PATH=1} 被空白截断）
        const w = ensure();
        w.bare += "$";
        scanBrace(w, false);
        continue;
      }
      if (s[i + 1] === "(") flags.substitution = true;
      const w = ensure(); w.dollar = true;
      if (s[i + 1] === "[") {
        // 旧式 $[...] 算术展开：按平衡方括号扫描整段
        w.text += "$["; w.bare += "$["; i += 2;
        let depth = 1;
        while (i < s.length) {
          const ch = s[i];
          if (ch === "\\" && i + 1 < s.length) { w.text += s.slice(i, i + 2); w.bare += "\u0000"; i += 2; continue; }
          if (ch === "`" || (ch === "$" && s[i + 1] === "(")) flags.substitution = true;
          if (ch === "[") depth += 1;
          else if (ch === "]") {
            w.text += "]"; w.bare += "]"; i += 1; depth -= 1;
            if (depth === 0) break;
            continue;
          }
          w.text += ch; w.bare += ch; i += 1;
        }
        if (depth > 0) flags.unbalanced = true;
        continue;
      }
      w.text += c; w.bare += c; i += 1;
      continue;
    }
    if (c === "#" && word === null) {
      const nl = s.indexOf("\n", i);
      i = nl < 0 ? s.length : nl;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { flush(); i += 1; continue; }
    // 算术命令 (( ... ))：首闭合 ")" 后非 ")" 为嵌套子 shell；含引号/反斜杠/注释或粘连尾词则标 complexArith 并退回子 shell 词法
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
        if (forArith) {
          // for ((...)) do <cmd> / for ((...)) { <cmd> } 不要求分号，补分段符防吞掉循环体
          tokens.push({ type: "op", text: ";", start: j });
          cmdPos = true;
        } else {
          cmdPos = false;
        }
        i = j;
        continue;
      }
      // nested：落到下面的运算符分支
    }
    // 进程替换 <(…) >(…)
    if ((c === "<" || c === ">") && s[i + 1] === "(") { flags.substitution = true; flush(); tokens.push({ type: "op", text: c + "(", start: i }); i += 2; continue; }
    // 重定向：[n]> [n]>> &> &>> >| < << <<< <& >&，以及命名 FD 重定向 {var}>...（紧贴在词后面的 > 也算：echo hi>out；[[ ... ]] 里 < > 是比较符）
    if (!inCond) {
      const digitsWord = word !== null && /^\d+$/.test(word.text) && !word.quoted;
      const rawWord = word !== null ? s.slice(word.start, i) : "";
      const namedFdWord = word !== null && isNamedFdRaw(rawWord);
      const redir = word === null
        ? /^(\d*|&)(>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/.exec(s.slice(i))
        : /^()(>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/.exec(s.slice(i));
      if (redir) {
        let fd = redir[1];
        let namedFd;
        if (digitsWord) { fd = word.text; word = null; }
        else if (namedFdWord) { fd = rawWord; namedFd = rawWord.slice(1, -1); word = null; }
        else flush();
        tokens.push({ type: "redir", op: redir[2], fd, ...(namedFd !== undefined ? { namedFd } : {}) });
        cmdPos = false;
        if (redir[2].startsWith("<<") && redir[2] !== "<<<") {
          flags.heredoc = true;
          expectHeredocDelim = { stripTabs: redir[2] === "<<-" };
        }
        i += redir[0].length;
        continue;
      }
    }
    const op = OPERATORS.find((o) => s.startsWith(o, i));
    if (op) {
      flush();
      if (expectHeredocDelim !== null) { flags.unbalanced = true; expectHeredocDelim = null; }
      if (inCond && (op === "&&" || op === "||" || op === "(" || op === ")")) {
        // [[ a && b ]] 里的逻辑符/分组留在同一条件块里
        tokens.push({ type: "word", text: op, bare: op, quoted: false, dollar: false, raw: op });
      } else {
        // 条件块没遇到 ]] 就被 ; | & 换行截断：bash / flash-sh 都是语法错误，按看不懂处理
        if (inCond) flags.unbalanced = true;
        inCond = false;
        tokens.push({ type: "op", text: op, start: i });
        if (op === "&") flags.background = true;
        // ) 之后只能跟运算符 / 重定向；其余运算符之后是新命令的开头
        cmdPos = op !== ")";
      }
      i += op.length;
      if (op === "\n" && pendingHeredocs.length > 0) consumeHeredocs();
      continue;
    }
    const w = ensure();
    w.text += c;
    w.bare += c;
    i += 1;
  }
  flush();
  if (inCond || expectHeredocDelim !== null || pendingHeredocs.length > 0) flags.unbalanced = true; // [[ 一直到串尾都没有 ]] 或未闭合 heredoc
  return { tokens, flags, heredocSpans };
}

/** 把紧贴在 name= / name+= 后的 ( ... ) 复合数组字面量收拢到该赋值词上，避免把数组元素误当成子 shell 命令。 */
function coalesceCompoundArrays(tokens, command) {
  const out = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    const nx = tokens[k + 1];
    if (
      t.type === "word" &&
      !/^["']/.test(t.raw ?? "") &&
      /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(t.text) &&
      /^[A-Za-z_][A-Za-z0-9_]*\+?=$/.test(t.bare ?? "") &&
      nx && nx.type === "op" && nx.text === "(" &&
      nx.start === t.start + (t.raw?.length ?? 0)
    ) {
      const elems = [];
      let depth = 1;
      let complex = false;
      let j = k + 2;
      let closeTok;
      for (; j < tokens.length; j++) {
        const cur = tokens[j];
        if (cur.type === "op") {
          if (cur.text === "(") { depth += 1; complex = true; continue; }
          if (cur.text === ")") {
            depth -= 1;
            if (depth === 0) { closeTok = cur; break; }
            complex = true;
            continue;
          }
          if (cur.text === "\n") continue;
          complex = true;
          continue;
        }
        if (cur.type === "word") elems.push(cur);
        else complex = true;
      }
      const unclosed = depth > 0;
      const raw = closeTok ? command.slice(t.start, closeTok.start + closeTok.text.length) : command.slice(t.start);
      out.push({ ...t, raw, arrayElems: elems, arrayComplex: complex || unclosed });
      k = closeTok ? j : tokens.length;
      continue;
    }
    out.push(t);
  }
  return out;
}

const BRACE_EXP_RE = /\{[^}]*(?:,|\.\.)[^}]*\}/;
const FD_SCRIPT_RE = /^(?:-|\/dev\/(?:stdin|fd\/\d+)|\/proc\/(?:self|thread-self|\d+)\/fd\/\d+)$/;
const isFdScript = (p) => typeof p === "string" && FD_SCRIPT_RE.test(p.replace(/\/{2,}/g, "/"));

/** 对齐 parser.rs::redir_var_end：仅外层 {...} 未引用且下标 [...] 平衡时识别命名 FD（允许下标内含反斜杠或引号）。 */
function isNamedFdRaw(raw) {
  if (typeof raw !== "string" || raw.length < 3 || raw[0] !== "{" || raw[raw.length - 1] !== "}") return false;
  let p = 1;
  if (!/[A-Za-z_]/.test(raw[p])) return false;
  p += 1;
  while (p < raw.length - 1 && /[A-Za-z0-9_]/.test(raw[p])) p += 1;
  if (raw[p] === "[") {
    p += 1;
    const subStart = p;
    let depth = 1;
    while (p < raw.length - 1 && depth > 0) {
      if (raw[p] === "\\") p += 2;
      else if (raw[p] === "[") { depth += 1; p += 1; }
      else if (raw[p] === "]") { depth -= 1; p += 1; }
      else if (raw[p] === "\n") return false;
      else p += 1;
    }
    if (depth !== 0 || p <= subStart + 1) return false;
  }
  return p === raw.length - 1;
}

/** 词里有没有会展开的东西（未加引号的 glob / 花括号 / 开头的 ~ 或 IDENT=...=~ / $）。 */
function expansionOf(word) {
  const b = word.bare ?? "";
  const kinds = [];
  if (word.dollar) kinds.push("$");
  if (/[*?[]/.test(b) || /[@!+*?]\(/.test(b)) kinds.push("glob");
  if (BRACE_EXP_RE.test(b)) kinds.push("brace");
  if (b.startsWith("~") || /^[A-Za-z_][A-Za-z0-9_]*=(?:~|[\s\S]*:~)/.test(b)) kinds.push("~");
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
const uncWord = (w) => hasUncRef(w.text) || hasUncRef((w.raw ?? "").replace(/["']/g, "")) ||
  w.arrayElems?.some(el => hasUncRef(el.text));
const WIN_DEVICE = /^(con|prn|aux|com\d|lpt\d|conin\$|conout\$)([.:][^\\/]*)?$/i;
const hasArgExpansion = (w) => Boolean(w && (w.dollar || w.ansiEscape || expansionOf(w).includes("brace")));
const isUnquotedDollar = (w) => Boolean(w && w.dollar && /\$/.test(w.bare ?? ""));
const hasMultiWordExpansion = (w) => Boolean(w && (w.ansiEscape || isUnquotedDollar(w) || expansionOf(w).some((k) => k === "brace" || k === "glob")));
const sbExpands = (w) => Boolean(w && (w.dollar || w.ansiEscape || expansionOf(w).length > 0));

const stripWinExtendedPrefix = (p) => (typeof p === "string" ? p.replace(/^\\\\\?\\(?=[A-Za-z]:[\\/])/, "") : p);

/** 最深的已存在祖先做 realpath，再接上剩下的部分；任何异常返回 undefined（调用方按外部算）。 */
function realpathLoose(abs, P) {
  let cur = abs;
  const rest = [];
  for (let guard = 0; guard < 256; guard++) {
    try {
      const rawReal = (fs.realpathSync.native ?? fs.realpathSync)(cur);
      const real = P === path.win32 ? stripWinExtendedPrefix(rawReal) : rawReal;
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

function resolveTarget(P, cwd, target, tmpdir = os.tmpdir()) {
  if (P === path.win32) {
    if (isMsysDrive(target)) target = target[1].toUpperCase() + ":" + (target.slice(2) || "\\");
    else if (target === "/tmp" || target.startsWith("/tmp/")) target = P.join(tmpdir, target.slice(4) || ".");
  }
  return P.resolve(cwd, target);
}

/** 按物理路径逐段解析 cd 目标：遇到 .. 先对当前前缀 realpath，再退回真实父目录（防止 link/../hooks 逻辑折叠掩盖符号链接）。 */
function resolvePhysicalDir(baseDir, rawTarget, P, tmpdir, win) {
  let t = String(rawTarget ?? "");
  if (win && (t === "/tmp" || t.startsWith("/tmp/"))) t = P.join(tmpdir, t.slice(4) || ".");
  let cur;
  let segs;
  if (P.isAbsolute(t)) {
    const parsed = P.parse(t);
    cur = parsed.root;
    segs = t.slice(parsed.root.length).split(/[\\/]+/);
  } else {
    cur = baseDir;
    segs = t.split(/[\\/]+/);
  }
  for (const seg of segs) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      const real = realpathLoose(cur, P);
      if (real === undefined) return undefined;
      cur = P.dirname(real);
    } else {
      cur = P.join(cur, seg);
    }
  }
  return realpathLoose(cur, P);
}

// 判定写目标是否越出工作区/临时目录（UNC 与设备名一律算外部；followLinks 时 realpath 复核但不解 UNC）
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
  const follow = followLinks ?? (platform === process.platform);
  if (roots.some((r) => inside(r, abs))) {
    if (!follow || isUncLike(abs)) return false;
    const realAbs = realpathLoose(abs, P);
    if (realAbs === undefined) return true;
    const realRoots = roots.map((r) => realpathLoose(r, P)).filter((r) => r !== undefined);
    return !realRoots.some((r) => inside(r, realAbs));
  }
  // 当 workspace/tmpdir 含 8.3 短名（如 RUNNER~1）或符号链接祖先、而 cwd 已由 resolvePhysicalDir 规范为长路径时，
  // 词法 roots 对比会误判外部并跳过敏感路径检查；先用 realCwd 做词法约束（不放宽 ../ 逃逸），再核对 realAbs。
  if (follow && !isUncLike(abs)) {
    const realCwd = realpathLoose(P.resolve(cwd), P);
    const realRoots = roots.map((r) => realpathLoose(r, P)).filter((r) => r !== undefined);
    if (realCwd !== undefined && realRoots.some((r) => inside(r, P.resolve(realCwd, t)))) {
      const realAbs = realpathLoose(abs, P);
      return realAbs === undefined || !realRoots.some((r) => inside(r, realAbs));
    }
  }
  return true;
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

// 按 bash 规则切分一级通配（判不清返回 null，调用方按命中处理）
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

// 写往代码/配置敏感路径（含 8.3 短名、NTFS :stream、符号链接目标与通配命中）一律不可记忆
const EXEC_DIRS = new Set([".git", ".husky", ".githooks", ".vscode", "node_modules", ".venv", "venv", ".cargo", ".idea", ".devcontainer", ".yarn", ".claude", ".cursor"]);
const EXEC_NAMES = /^(package\.json|cargo\.toml|bunfig\.toml|\.mcp\.json|directory\.build\.(props|targets)|\.npmrc.*|\.yarnrc.*|\.pnpmfile\.[cm]?js|conftest\.py|sitecustomize\.py|usercustomize\.py|setup\.py|pyproject\.toml|build\.rs|\.pre-commit-config\.ya?ml|lefthook.*\.ya?ml|\.envrc|\.env.*|makefile|gnumakefile|\.gitattributes|\.gitmodules|\.gitconfig|\.bashrc|\.bash_profile|\.bash_login|\.profile|\.zshrc|\.zshenv|\.zprofile|\.inputrc)$/;
const EXEC_EXTS = /\.(ps1|psm1|psd1|bat|cmd|sh|bash|zsh|exe|com|vbs|vbe|wsf|wsh|msi|scr|lnk|hta|cpl|msc|reg|url|pif)$/;
const BUILD_CONFIG = /^(?:.+\.(?:(?:cs|fs|vb|vcx|sql|wix)?proj|props|targets|config\.[cm]?[jt]sx?)|(?:ts|js)config(?:\..+)?\.json|cmakelists\.txt|cmake(?:user)?presets\.json|build\.ninja|(?:build|settings)\.gradle(?:\.kts)?|gradle\.properties|pom\.xml|\.?justfile|rakefile|gemfile|(?:dockerfile|containerfile)(?:\..*)?|\.gitlab-ci\.ya?ml|nuget\.config)$/;
const EXEC_SAMPLES = [...EXEC_DIRS, "x.csproj", "x.props", "x.targets", "vite.config.js", "vite.config.ts", "cmakelists.txt", "build.ninja", "dockerfile", "pom.xml", "conftest.py", "setup.py", "pyproject.toml", "cargo.toml", "bunfig.toml", ".mcp.json", "directory.build.props", "build.rs", ".pre-commit-config.yaml", ".github", "package.json", ".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", ".env", ".env.local", ".envrc", "makefile", ".gitattributes", ".gitmodules", ".gitconfig", ".bashrc", ".profile", ".zshrc", "x.ps1", "x.bat", "x.cmd", "x.sh", "x.exe", "x.com", "x.vbs", "x.hta", "x.reg"];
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
    // .github 目录本身（如 mv tmp .github / ln -s .github gh）与 .github/workflows|actions 均敏感，但不误伤 .github/README.md
    if (c === ".github" && (k === cs.length - 1 || /^(workflows|actions)$/.test(cs[k + 1] ?? ""))) {
      return k === cs.length - 1 ? ".github/" : ".github/" + cs[k + 1] + "/";
    }
  }
  const base = cs[cs.length - 1] ?? "";
  if (EXEC_NAMES.test(base) || EXEC_EXTS.test(base) || BUILD_CONFIG.test(base)) return base;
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
  const follow = ctx.followLinks ?? (plat === process.platform);
  const wsAbs = P.resolve(ctx.workspace);
  const realWs = follow ? realpathLoose(wsAbs, P) : undefined;
  const wsFor = (cand) => {
    const r = P.relative(wsAbs, cand);
    if (realWs && (r.startsWith("..") || P.isAbsolute(r))) {
      const rr = P.relative(realWs, cand);
      if (!rr.startsWith("..") && !P.isAbsolute(rr)) return realWs;
    }
    return wsAbs;
  };
  for (const d of dirs) {
    if (d === undefined) continue;
    let t = raw;
    if (win && isMsysDrive(t)) t = t[1].toUpperCase() + ":" + (t.slice(2) || "\\");
    if (win && (t === "/tmp" || t.startsWith("/tmp/"))) t = P.join(ctx.tmpdir ?? os.tmpdir(), t.slice(4) || ".");
    const abs = P.resolve(d, t);
    const cands = follow && !isUncLike(abs) ? [abs, realpathLoose(abs, P)] : [abs];
    for (const cand of cands) {
      if (typeof cand !== "string") continue;
      const wsRoot = wsFor(cand);
      const rel = P.relative(wsRoot, cand);
      const h = execPathHit(rel.split(/[\\/]/).filter((x) => x !== ".."), win);
      if (h) return h;
      // [audit4 C1] 写进一个 git 目录（父级或再上两级里同时有 HEAD 和 objects/：git init --bare 出来的目录、工作区根被做成裸仓库）
      if (!win || plat === process.platform) {
        let up = P.dirname(cand);
        for (let n = 0; n < 3; n++, up = P.dirname(up)) {
          const r = P.relative(wsRoot, up);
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
const hasExpandedOptBeforeDD = (words) => {
  for (const a of words) {
    if (a.text === "--") break;
    if ((isFlag(a) && hasArgExpansion(a)) || expansionOf(a).includes("brace") || isUnquotedDollar(a) || a.ansiEscape) return true;
  }
  return false;
};

// [audit5 C10] git 子命令分类（白名单制）。GIT_KNOWN_SUBS：git 2.47 `git --list-cmds=builtins,main,others` 的全部子命令（另加几个旧名 / 新名）。
const GIT_KNOWN_SUBS = new Set(("add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr check-ignore check-mailmap check-ref-format checkout checkout--worker checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree config count-objects credential credential-cache credential-cache--daemon credential-store daemon describe diagnose diff diff-files diff-index diff-tree difftool difftool--helper fast-export fast-import fetch fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck fsck-objects fsmonitor--daemon gc get-tar-commit-id grep gui gitk hash-object help hook http-backend http-fetch http-push imap-send index-pack init init-db instaweb interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-octopus merge-one-file merge-ours merge-recursive merge-recursive-ours merge-recursive-theirs merge-resolve merge-subtree merge-tree mergetool mktag mktree multi-pack-index mv name-rev notes p4 pack-objects pack-redundant pack-refs patch-id pickaxe prune prune-packed pull push quiltimport range-diff read-tree rebase receive-pack reflog refs remote remote-ext remote-fd remote-ftp remote-ftps remote-http remote-https repack replace replay request-pull rerere reset restore rev-list rev-parse revert rm scalar send-email send-pack sh-i18n--envsubst shell shortlog show show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule submodule--helper subtree svn switch symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive upload-archive--writer upload-pack var verify-commit verify-pack verify-tag version web--browse whatchanged worktree write-tree filter-repo").split(" "));
// 只读子命令：不写仓库、不写工作树、不外连（只受当前仓库 config 影响，和 git status 同一风险等级）
const GIT_RO_SUBS = new Set(("status log diff show blame annotate ls-files ls-tree rev-parse rev-list cat-file describe shortlog whatchanged show-branch show-ref for-each-ref name-rev merge-base count-objects diff-files diff-index diff-tree range-diff cherry check-ignore check-attr check-mailmap check-ref-format var version grep verify-commit verify-tag verify-pack get-tar-commit-id column stripspace show-index patch-id fsck fsck-objects").split(" "));
// [lfs] git lfs 子命令：按 sub:git lfs <子命令> 分别记忆的；以及每次都问的（install / uninstall 改 hook 与全局/仓库 config，update 改 hook，migrate 重写历史）
const GIT_LFS_MEMO = new Set("pull push fetch checkout ls-files status track untrack prune env version fsck locks lock unlock".split(" "));
const GIT_LFS_ALWAYS = new Set("install uninstall update migrate".split(" "));
/** 这次 git 调用是否只读（可共用 cmd:git）。sub 为 undefined（只有全局选项，如 git --version）也算只读。 */
function gitConfigFlagsBeforeDD(subArgsW) {
  const out = [];
  const CFG_VAL = /^(-f|--file|--blob|--type|--comment|--default|--value|--expiry-date)$/;
  for (let m = 0; m < subArgsW.length; m++) {
    const w = subArgsW[m];
    if (w.text === "--") break;
    if (isFlag(w)) {
      out.push(w.text);
      if (!w.text.includes("=") && CFG_VAL.test(w.text)) m += 1;
    }
  }
  return out;
}
function gitConfigIsReadOnly(subArgsW) {
  const isWriteFlag = (x) => /^(--add|--replace-all|--unset|--unset-all|--rename-section|--remove-section|-e|--edit|--set|--set-all|--comment|--append)$/.test(x.replace(/=.*$/s, ""));
  // Git 2.46+ 子命令语法：get / list 只能在 subArgsW[0]，后面不可混入写选项
  if (subArgsW[0] && !isFlag(subArgsW[0]) && subArgsW[0].text !== "--" && /^(get|list)$/.test(subArgsW[0].text)) {
    return !gitConfigFlagsBeforeDD(subArgsW.slice(1)).some(isWriteFlag);
  }
  const f = gitConfigFlagsBeforeDD(subArgsW);
  if (f.some(isWriteFlag)) return false;
  return f.some((x) => /^(--get|--get-all|--get-regexp|--list|-l|--get-urlmatch|--get-color|--get-colorbool)$/.test(x.replace(/=.*$/s, "")));
}
function gitReadOnlyUse(sub, subArgsW) {
  if (sub === undefined) return true;
  const a = subArgsW.map((x) => x.text);
  const flags = a.filter((x) => x.startsWith("-") && x !== "-");
  const pos = [];
  for (let m = 0; m < subArgsW.length; m++) { const w = subArgsW[m]; if (w.text === "--") { pos.push(...subArgsW.slice(m + 1).map((x) => x.text)); break; } if (!isFlag(w)) pos.push(w.text); }
  if (GIT_RO_SUBS.has(sub)) {
    if (sub === "fsck" || sub === "fsck-objects") return !a.some(x => x.startsWith("--l") && gitLongOption(x, ["--lost-found"]));
    return true;
  }
  if (sub === "stash") return /^(list|show)$/.test(a[0] ?? "");
  if (sub === "submodule") return /^(status|summary)?$/.test(pos[0] ?? "") && (pos[0] !== undefined || flags.every((x) => /^(--quiet|-q|--cached|--recursive)$/.test(x)));
  if (sub === "worktree") return a[0] === "list"; // [audit5 C12]
  if (sub === "reflog") return a.length === 0 || /^(show|exists)$/.test(a[0]) || (a[0].startsWith("-") && flags.length === a.length);
  // remote show 会连远端查询（除非 -n），按子命令记忆；只列名字 / -v / get-url 只读
  if (sub === "remote") return a.every((x) => /^(-v|--verbose)$/.test(x)) || a[0] === "get-url";
  if (sub === "replace") return /^(-l|--list)$/.test(a[0] ?? "");
  if (sub === "config") return gitConfigIsReadOnly(subArgsW);
  if (sub === "notes") return /^(list|show)$/.test(a[0] ?? "") || a.length === 0;
  if (sub === "hash-object") return !a.some((x) => /^-[a-zA-Z]*w/.test(x));
  if (sub === "interpret-trailers") return !a.some(x => x.startsWith("--in") && gitLongOption(x, ["--in-place"]));
  if (sub === "symbolic-ref") return pos.length <= 1 && !a.some((x) => /^(-d|--delete|-m)$/.test(x));
  if (sub === "branch" || sub === "tag") {
    // 只列：带 -l/--list，或者没有位置参数（--contains/--merged/--points-at/--sort/--format 等带值选项的值不算位置参数；
    // --color / --column 只支持 --color=when，不消费下一个位置参数）；
    // 删除 / 强制 / 改名 / 设上游 / 编辑说明等任何写操作选项都不算只读
    const VAL = /^(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format)$/;
    const LIST_OK = /^(--list|--ignore-case|--no-color|--no-column|--omit-empty|(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column|--color)(=.*)?)$/;
    const BRANCH_OK = /^(--all|--remotes|--verbose|--quiet|--show-current|--abbrev(=\d+)?|--no-abbrev)$/;
    const SHORT = sub === "branch" ? /^-[larvqi]+$/ : /^-(?:[li]+|[li]*n\d*)$/;
    let list = false, hasOperand = false;
    for (let m = 0; m < subArgsW.length; m++) {
      const w = subArgsW[m];
      if (!isFlag(w)) { hasOperand = true; continue; }
      if (SHORT.test(w.text)) {
        if (w.text.includes("l")) list = true;
      } else if (LIST_OK.test(w.text)) {
        if (w.text === "--list") list = true;
        // --format 等的值也可能恰好是 "-l"，不能据此把后面的名称当作列表筛选条件。
        if (VAL.test(w.text)) m += 1;
      } else if (sub !== "branch" || !BRANCH_OK.test(w.text)) return false;
    }
    return list || !hasOperand;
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

const PYTHON_DANGER_MODS = new Set(["timeit", "code", "pdb", "cprofile", "profile", "trace", "runpy", "pip", "http.server", "webbrowser", "ensurepip", "pydoc", "doctest", "smtpd", "ftplib", "zipapp", "idlelib", "json", "json.tool", "zipfile", "tarfile", "gzip", "compileall", "py_compile", "lib2to3", "site", "sqlite3", "asyncio", "uv", "pipx", "poetry", "pdm", "hatch", "xmlrpc.server", "ipython"]);

// SQL 只用于审批分类。保留关键字之间的边界，无法确定引号或注释的结束位置时交给用户确认。
// MySQL 的条件注释可能由服务器执行，不能像普通注释一样整段丢弃。
function normalizeSqlForAudit(s, dialect, inConditional = false) {
  const mysql = dialect === "mysql" || dialect === "mariadb";
  const sqlite = dialect === "sqlite3";
  const postgres = dialect === "psql";
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'" || ch === '"' || ((mysql || sqlite) && ch === "`") || (sqlite && ch === "[")) {
      const close = ch === "[" ? "]" : ch;
      const start = ++i;
      while (i < s.length) {
        // SQLite 中反斜杠是普通字符。其余客户端的引号转义会受会话设置影响。
        if (!sqlite && s[i] === "\\" && s[i + 1] === close) return null;
        if (s[i] !== close) { i += 1; continue; }
        if (close !== "]" && s[i + 1] === close) { i += 2; continue; }
        break;
      }
      if (i === s.length) return null;
      // 带引号的函数名仍有调用语义。其他字面量用占位符保留参数位置。
      const token = s.slice(start, i);
      if (ch !== "'" && /^(?:load_extension|writefile|pg_write_file|lo_export)$/i.test(token)) out += " " + token;
      else out += ch === "'" ? " '' " : ' "" ';
      i += 1;
      continue;
    }
    if ((postgres || dialect === "duckdb") && ch === "$" && !/[\w$]/.test(s[i - 1] ?? "")) {
      const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(s.slice(i))?.[0];
      if (tag) {
        const end = s.indexOf(tag, i + tag.length);
        if (end < 0) return null;
        i = end + tag.length;
        out += " '' ";
        continue;
      }
    }
    // MySQL 只有在第二个 - 后跟空白/控制字符时才以 -- 开始注释。
    if ((ch === "-" && s[i + 1] === "-" && (!mysql || /[\x00-\x20\x7f]/.test(s[i + 2] ?? ""))) ||
        (mysql && ch === "#")) {
      while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i += 1;
      out += " ";
      continue;
    }
    if (ch === "/" && s[i + 1] === "*") {
      const conditional = mysql && (s.startsWith("/*!", i) || s.startsWith("/*M!", i));
      i += 2;
      const start = i;
      let depth = 1;
      while (i < s.length && depth > 0) {
        if (postgres && s.startsWith("/*", i)) { depth += 1; i += 2; }
        else if (s.startsWith("*/", i)) { depth -= 1; i += 2; }
        else i += 1;
      }
      if (depth > 0) return null;
      if (conditional) {
        if (inConditional) return null;
        const body = s.slice(start, i - 2).replace(/^M?!\d*/, "");
        const sql = normalizeSqlForAudit(body, dialect, true);
        if (sql === null) return null;
        out += " " + sql;
      }
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

const DB_DOT_RE = /(?:^|[\r\n])\s*\./;
const EMBEDDED_DANGER_SQL_RE = /\b(?:load_extension\s*\(|attach\b|vacuum\s+into\b|writefile\s*\(|export\s+database\b|install\b|load\b)/i;
const CLIENT_META_RE = /(?:^|[\r\n;\s])\\(?:[!ogswieT.]|copy\b|setenv\b|lo_export\b|cd\b)|(?:^|[\r\n;])\s*(?:system|source|tee)\s+/i;
const CLIENT_DANGER_SQL_RE = /\b(?:into\s+(?:outfile|dumpfile)\b|pg_write_file\s*\(|lo_export\s*\()/i;
function needsSqlApproval(text, dialect) {
  const embedded = dialect === "sqlite3" || dialect === "duckdb";
  if ((embedded ? DB_DOT_RE : CLIENT_META_RE).test(text)) return true;
  const sql = normalizeSqlForAudit(text, dialect);
  if (sql === null || (embedded ? EMBEDDED_DANGER_SQL_RE : CLIENT_DANGER_SQL_RE).test(sql)) return true;
  // 从首个 COPY 向后扫描一次，避免对每个 COPY 重复回溯整段 SQL。
  const copy = sql.search(/\bcopy\b/i);
  return copy >= 0 && (embedded ? /\bto\b/i : /\bto\s+(?:program\b|['"$])/i).test(sql.slice(copy));
}

// 剥离 awk 字符串、正则与 # 注释；词法错误或未识别字符返回 undefined 交由调用方回看原文
const AWK_IDENT_START = /^[\p{Alphabetic}_]$/u;
const AWK_IDENT_CONT = /^[\p{Alphabetic}\p{N}_]$/u;
const AWK_OP_CHARS = "+-*/%^!&><|?:~$=()[]{},;";
function awkStripLiterals(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  let operand = false; // 上一个记号之后的 / 是除号（数字、字符串、正则、名字、内建函数、) ] $ ++ --）
  let lastTok = ""; // 前一个记号（用于精准对齐 awk.rs::lex 的 case 后正则判定）
  while (i < n) {
    const ch = src[i];
    if (ch === "\\" && src[i + 1] === "\n") { i += 2; continue; }
    if (ch === "\\" && src[i + 1] === "\r" && src[i + 2] === "\n") { i += 3; continue; }
    if (ch === " " || ch === "\t" || ch === "\r") { out += ch; i += 1; continue; }
    if (ch === "#") { while (i < n && src[i] !== "\n") i += 1; continue; }
    if (ch === "\n") { out += ch; operand = false; lastTok = "\n"; i += 1; continue; }
    if (ch === '"') {
      i += 1;
      while (i < n && src[i] !== '"') i += src[i] === "\\" && i + 1 < n ? 2 : 1;
      if (i >= n) return undefined;
      i += 1;
      out += ' "" ';
      operand = true;
      lastTok = "val";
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
      out += " // ";
      operand = true;
      lastTok = "val";
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && i + 1 < n && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      // 对齐 awk.rs::lex：先认 0x 十六进制，再认十进制 / 科学计数法；输出带空格避免与紧邻的 getline/ARGV 粘连
      if (ch === "0" && i + 2 < n && (src[i + 1] === "x" || src[i + 1] === "X") && /[0-9a-fA-F]/.test(src[i + 2])) {
        i += 2;
        while (i < n && /[0-9a-fA-F]/.test(src[i])) i += 1;
      } else {
        while (i < n && ((src[i] >= "0" && src[i] <= "9") || src[i] === ".")) i += 1;
        if (i < n && (src[i] === "e" || src[i] === "E")) {
          const save = i;
          i += 1;
          if (i < n && (src[i] === "+" || src[i] === "-")) i += 1;
          if (i < n && src[i] >= "0" && src[i] <= "9") {
            while (i < n && src[i] >= "0" && src[i] <= "9") i += 1;
          } else {
            i = save;
          }
        }
      }
      out += " 0 ";
      operand = true;
      lastTok = "val";
      continue;
    }
    const cp = src.codePointAt(i);
    const cpStr = String.fromCodePoint(cp);
    if (AWK_IDENT_START.test(cpStr)) {
      let j = i + cpStr.length;
      while (j < n) {
        const ncp = src.codePointAt(j);
        const nStr = String.fromCodePoint(ncp);
        if (!AWK_IDENT_CONT.test(nStr)) break;
        j += nStr.length;
      }
      const w = src.slice(i, j);
      out += " " + w + " ";
      i = j;
      if (w === "case") {
        // 对齐 awk.rs:62-66：仅在段首或 { ; : \n 后的 case 才允许紧跟 /regex/
        operand = !(lastTok === "" || lastTok === "{" || lastTok === ";" || lastTok === ":" || lastTok === "\n");
      } else {
        operand = !AWK_KW.has(w);
      }
      lastTok = w;
      continue;
    }
    if (src.startsWith("++", i) || src.startsWith("--", i)) { out += src.slice(i, i + 2); i += 2; operand = true; lastTok = "inc"; continue; }
    if (!AWK_OP_CHARS.includes(ch)) return undefined;
    out += ch;
    i += 1;
    operand = ch === ")" || ch === "]" || ch === "$";
    lastTok = ch;
  }
  return out;
}

/** 逐条解析 sed 脚本，识别 e/w/W/r/R 命令以及任意分隔符 s<d>pat<d>rep<d>flags 里的 e/w/W 标志。 */
function sedScriptDangerous(prog) {
  const n = prog.length;
  // 对齐 sed.rs::decode_sed_char_escape：\cX、\xHH、\oOOO、\dDDD 会消费多字符（可能吃掉分隔符或反斜杠）
  const advanceSedEscape = (idx) => {
    if (idx + 1 >= n) return n;
    const esc = prog[idx + 1];
    if (esc === "c") return Math.min(n, idx + 3);
    if (esc === "x") {
      let j = idx + 2;
      while (j < n && j < idx + 4 && /[0-9a-fA-F]/.test(prog[j])) j += 1;
      return j;
    }
    if (esc === "o") {
      let j = idx + 2;
      while (j < n && j < idx + 5 && /[0-7]/.test(prog[j])) j += 1;
      return j;
    }
    if (esc === "d") {
      let j = idx + 2;
      while (j < n && j < idx + 5 && /[0-9]/.test(prog[j])) j += 1;
      return j;
    }
    return idx + 2;
  };
  const skipDelimFrom = (start, delim, allowBracket = true, decodeEsc = false) => {
    let i = start;
    let inBracket = false;
    while (i < n) {
      const ch = prog[i];
      if (!inBracket && ch === delim) return i + 1;
      if (ch === "\\" && i + 1 < n) {
        // 对齐 GNU sed 与 sed.rs:2335-2346：[...] 内 \ 不转义 ]，留给下一轮关闭 inBracket
        if (inBracket && prog[i + 1] === "]") { i += 1; continue; }
        if (decodeEsc && !inBracket && !/[0-9uUlLE]/.test(prog[i + 1])) {
          i = advanceSedEscape(i);
          continue;
        }
        i += 2;
        continue;
      }
      if (allowBracket && !inBracket && ch === "[") {
        inBracket = true;
        i += 1;
        if (prog[i] === "^") i += 1;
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
    return -1;
  };
  const visited = new Set([0]);
  const queue = [0];
  while (queue.length > 0) {
    let i = queue.pop();
    const skipWs = () => { while (i < n && (prog[i] === " " || prog[i] === "\t" || prog[i] === ";" || prog[i] === "\n" || prog[i] === "\r" || prog[i] === "{" || prog[i] === "}")) i += 1; };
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
        if (ch === "/") { i = skipDelimFrom(i + 1, "/", true); if (i < 0) return true; while (i < n && (prog[i] === "I" || prog[i] === "M")) i += 1; continue; }
        if (ch === "\\" && i + 1 < n) { const d = prog[i + 1]; i = skipDelimFrom(i + 2, d, true); if (i < 0) return true; while (i < n && (prog[i] === "I" || prog[i] === "M")) i += 1; continue; }
        break;
      }
      if (i >= n) break;
      const cmd = prog[i];
      i += 1;
      // 无参命令（含 v1.0.10 新增 GNU F）之后无需分号即可紧接下一条命令（如 `F w file`、`p w file`）
      if ("{} ;\n\rdDpPnNhHgGx=Flz".includes(cmd)) continue;
      if (cmd === "e" || cmd === "w" || cmd === "W" || cmd === "r" || cmd === "R") return true;
      if (cmd === "s") {
        if (i >= n) return true;
        const delim = prog[i];
        const patEnd = skipDelimFrom(i + 1, delim, true, false);
        if (patEnd < 0) return true;
        // sed.rs::parse_repl 调用 decode_sed_char_escape，POSIX sed 按 2 字符转义：两条路径均须闭合、无 e/w/W 且后续安全
        const rPlain = skipDelimFrom(patEnd, delim, false, false);
        const rGnu = skipDelimFrom(patEnd, delim, false, true);
        if (rPlain < 0 || rGnu < 0) return true;
        const scanFlags = (pos) => {
          let p = pos;
          while (p < n && prog[p] !== ";" && prog[p] !== "\n" && prog[p] !== "\r" && prog[p] !== "}" && prog[p] !== "#") {
            const fc = prog[p];
            if (fc === "e" || fc === "w" || fc === "W") return -1;
            p += 1;
          }
          return p;
        };
        const fPlain = scanFlags(rPlain);
        const fGnu = rGnu === rPlain ? fPlain : scanFlags(rGnu);
        if (fPlain < 0 || fGnu < 0) return true;
        if (fGnu !== fPlain && !visited.has(fGnu)) { visited.add(fGnu); queue.push(fGnu); }
        if (visited.has(fPlain)) break;
        visited.add(fPlain);
        i = fPlain;
        continue;
      }
      if (cmd === "y") {
        if (i >= n) return true;
        const delim = prog[i];
        const yStart = i + 1;
        // sed.rs 用 parse_delimited（认 [...] 方括号），GNU/POSIX sed 不认方括号：两种语义都须合法且后续无危险命令
        const f1 = skipDelimFrom(yStart, delim, false);
        const f2 = f1 < 0 ? -1 : skipDelimFrom(f1, delim, false);
        const t1 = skipDelimFrom(yStart, delim, true);
        const t2 = t1 < 0 ? -1 : skipDelimFrom(t1, delim, true);
        if (f2 < 0 || t2 < 0) return true;
        if (t2 !== f2 && !visited.has(t2)) { visited.add(t2); queue.push(t2); }
        if (visited.has(f2)) break;
        visited.add(f2);
        i = f2;
        continue;
      }
      if (cmd === "a" || cmd === "i" || cmd === "c") {
        // 对齐 sed.rs::read_text_arg：前导反斜杠跳过可选 \r\n；正文同时按 2 字符转义与 decode_sed_char_escape（防 \c\ 终止后执行下一行）双路检查
        while (i < n && (prog[i] === " " || prog[i] === "\t")) i += 1;
        if (i < n && prog[i] === "\\") {
          i += 1;
          if (i < n && prog[i] === "\r") i += 1;
          if (i < n && prog[i] === "\n") i += 1;
        }
        const scanTextEnd = (start, decodeEsc) => {
          let p = start;
          while (p < n) {
            if (prog[p] === "\n") return p + 1;
            if (prog[p] === "\r" && prog[p + 1] === "\n") return p + 2;
            if (prog[p] === "\\" && p + 1 < n) {
              if (prog[p + 1] === "\n") { p += 2; continue; }
              if (prog[p + 1] === "\r" && prog[p + 2] === "\n") { p += 3; continue; }
              p = decodeEsc ? advanceSedEscape(p) : p + 2;
              continue;
            }
            p += 1;
          }
          return p;
        };
        const endPlain = scanTextEnd(i, false);
        const endGnu = scanTextEnd(i, true);
        if (endGnu !== endPlain && !visited.has(endGnu)) { visited.add(endGnu); queue.push(endGnu); }
        if (visited.has(endPlain)) break;
        visited.add(endPlain);
        i = endPlain;
        continue;
      }
      if (cmd === ":" || cmd === "b" || cmd === "t" || cmd === "T" || cmd === "q" || cmd === "Q") {
        while (i < n && prog[i] !== ";" && prog[i] !== "\n" && prog[i] !== "\r" && prog[i] !== "}") i += 1;
        continue;
      }
      return true;
    }
  }
  return false;
}

// [perf] 通配目录扫描的上限：超过就判「不算只读」（只会多问）。目录条目数（含不匹配的）与需要 realpath 的匹配项数分别计。
export const GLOB_SCAN_MAX_ENTRIES = 10000;
export const GLOB_SCAN_MAX_LINKS = 64;
// 仅对符号链接/重解析点/非常规条目做 realpath 复核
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

// 归类命令：返回 { key, cacheable, reasons, readOnly, ... }
export function classifyCommand(command, ctx = {}) {
  const reasons = [];
  const why = (r) => { if (!reasons.includes(r)) reasons.push(r); };
  const { tokens, flags, heredocSpans } = lex(String(command));
  if (flags.substitution) why("command substitution $(...) / `...` / <(...)");
  if (flags.heredoc) why("here-document");
  if (flags.heredocSubst) why("unquoted here-document with command substitution");
  if (flags.heredocBadDelim) why("heredoc delimiter uses shell syntax/expansion");
  if (flags.unbalanced) why("unbalanced quotes");
  if (flags.complexArith) why("complex or ambiguous (( ... )) expression");
  const heads = new Set();
  const features = new Set();
  // 只读免审批判定（fail-closed；原文含 $( / 反引号、赋值展开、> / & 一律为 false）
  let readOnly = !/\$\{[#!]?[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?:?=/.test(String(command)) && !flags.substitution && !flags.heredoc && !flags.heredocBadDelim && !flags.unbalanced && !flags.complexArith && !flags.background && !STORED_SUBST.test(String(command));
  if (flags.background) features.add("&");
  // [audit P2] 写文件 > 绑定到具体命令头：哪一段（管道 / 列表里的一条简单命令）产生的写，记成 >@该命令头；
  // 产生写的段没有命令头（done > f、} > f、( … ) > f 这类整块重定向）→ 绑定到这条命令里的全部命令头。
  const writeHeads = new Set();
  const redirections = new Set();
  const fileWrites = new Set();
  const segTargets = [];
  const segRedirections = [];
  let segWrote = false;
  let segFileWrite = false;
  let segHead;
  const addWrite = () => { features.add(">"); segWrote = true; if (segHead !== undefined) segFileWrite = true; };
  // 块级重定向仅绑定至块内命令头；ctx.readOnly===false 时跳过目录扫描
  const headSeq = [];
  const blockStack = [];
  let segBlock;
  // & 同理只绑定到被放到后台的那段列表里的命令头：ls & cat f 只记 &@ls
  const bgHeads = new Set();
  let segBg = false;
  let pipeStart = 0;
  const flushWrite = () => {
    for (const [role, targets] of segRedirections) {
      redirections.add(JSON.stringify([segHead ?? segBlock ?? "*", role, targets]));
    }
    segRedirections.length = 0;
    if (segFileWrite) fileWrites.add(JSON.stringify([segHead, ...segTargets]));
    segTargets.length = 0;
    segFileWrite = false;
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
  // 切段（先把复合数组字面量 name=( ... ) 收拢到赋值词上）
  const rawTokens = coalesceCompoundArrays(tokens, String(command));
  const segments = [];
  const segOps = []; // 每段前面的运算符（第一段 undefined）：( 开块，) 闭块
  let cur = [];
  let curOp;
  for (const t of rawTokens) {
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
  let unrememberableOutput = false;
  const intVars = new Set(); // declare/typeset/local -i 声明的整型变量：后续赋值或 read 会按算术表达式求值
  let cwds = [ctx.cwd];
  const valueWord = (text) => ({ text, bare: text, dollar: /\$/.test(text), quoted: false });
  const resolvedTargets = (w) => cwds.map(d => d === undefined ? w.text : resolveTarget(PP, d, w.text, ctx.tmpdir));
  const addTarget = (w) => {
    writeTargets.push({ w, cwds: cwds.slice() });
    // 重定向在命令头解析前处理，另外记录操作符和目标。
    if (segHead !== undefined) segTargets.push(resolvedTargets(w));
  };
  const addTargetText = (text) => addTarget(valueWord(text));
  const outsideFor = (text, dirs) => dirs.some((d) => isOutsideWorkspace(text, { ...ctx, cwd: d }));
  // 外部读取不能免审批或记忆。沙箱路线与禁用记忆时可以跳过读路径扫描。
  let outsideRead = false;
  const wantReadOnly = ctx.readOnly !== false;
  // [audit] 最后一级是通配的参数：列出所在目录，名字可能匹配的条目（按 * ? [..] 粗略匹配，含点文件）里只要有一个
  // 在工作区外（符号链接 / 联接点），就不算只读。目录不存在 → 没有条目 → 不影响。
  // 先记下候选目录，在整条命令结束时统一判断。
  const pendingGlobs = [];
  const globHitsOutside = (cw, dirText, dirs) => {
    try {
      const last = cw.text.split(/[\\/]/).pop();
      if (/[@!+*?]\(/.test(last)) return true;
      // 线性时间通配匹配（防正则回溯与非法 [...] 抛错）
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
  const readsOutside = (word, operand) => {
    if (word === undefined || word.dollar || word.ansiEscape) return true;
    const cands = [];
    if (!operand && isFlag(word)) {
      const t = word.text;
      const eq = t.indexOf("=");
      if (eq >= 0) cands.push(valueWord(t.slice(eq + 1)));
      else if (/^-[A-Za-z0-9]/.test(t) && /[\\/~:]|\.\./.test(t)) cands.push(valueWord(t.replace(/^-[A-Za-z0-9]+?(?=[\\/~.]|[A-Za-z]:)/, "")));
    } else cands.push(word);
    for (const cw of cands) {
      const text = globTargetPrefix(cw);
      if (text === undefined || text === "" || outsideFor(text, cwds)) return true;
      if (text !== cw.text) pendingGlobs.push({ cw, text, dirs: cwds.slice() }); // [audit] cat n* 命中 notes -> ~/.ssh/id_rsa（延后到末尾再扫）
      if (plat === "win32" && hasUncRef(cw.text)) return true;
    }
    return false;
  };
  const checkRead = (word, operand = false) => {
    if (wantReadOnly && !outsideRead && readsOutside(word, operand)) outsideRead = true;
  };
  let funcDef = /(^|[\s;&|({])function\s+[A-Za-z_]/.test(command) || /(^|[\s;&|({])[^\s;&|(){}<>'"`$]+\s*\(\s*\)/.test(command);
  const scanIntArith = (rhs, label, hasExp = false) => {
    if (STORED_SUBST.test(command)) why(label + " may evaluate a command substitution stored in a variable");
    if (hasExp) why(label + " assigns dynamic expression to integer variable");
    const ar = scanArithTargets(rhs);
    if (ar.unbalanced || ar.nestedBracket) {
      readOnly = false;
      why(label + " has nested or unbalanced brackets");
    }
    for (const snm of ar.vars) {
      readOnly = false;
      if (DANGER_VAR.test(snm)) why(label + " assigns " + snm + " (changes how commands are found or run)");
    }
  };
  const sliceBalancedBrace = (text, from) => {
    let depth = 1;
    let i = from;
    for (; i < text.length; i++) {
      if (text[i] === "\\" && i + 1 < text.length) { i += 1; continue; }
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    return text.slice(from, i);
  };
  const scanParamExpansion = (text, respectEscape = false) => {
    for (const match of text.matchAll(/\$\{[!#]?([A-Za-z_]\w*|[@*?$#!-]|\d+)(\[[^\]\[]*\])?(?::?=|:(?![-+?])|(?=\[)|(?<=\]))/g)) {
      if (respectEscape) {
        let bs = 0;
        for (let bi = match.index - 1; bi >= 0 && text[bi] === "\\"; bi--) bs += 1;
        if (bs % 2 === 1) continue;
      }
      const [, name, index] = match;
      const rest = sliceBalancedBrace(text, match.index + match[0].length);
      if (index) scanIntArith(index, "array subscript");
      if (!index && rest.startsWith("[")) why("unresolved array subscript");
      if (match[0].endsWith(":")) scanIntArith(rest, "substring offset");
      if (match[0].endsWith("=")) {
        readOnly = false;
        if (DANGER_VAR.test(name)) why("parameter expansion assigns " + name + " (changes how commands are found or run)");
        if (intVars.has(name)) scanIntArith(rest, "integer expansion " + name, !/^[+-]?\d+$/.test(rest));
      }
    }
    // 旧式 $[...] 算术展开（词、here-string 与非引号 heredoc 均会执行）
    for (let li = 0; li < text.length - 1; li++) {
      if (text[li] !== "$" || text[li + 1] !== "[") continue;
      if (respectEscape) {
        let bs = 0;
        for (let bi = li - 1; bi >= 0 && text[bi] === "\\"; bi--) bs += 1;
        if (bs % 2 === 1) continue;
      }
      readOnly = false;
      let depth = 1;
      let lj = li + 2;
      while (lj < text.length && depth > 0) {
        if (text[lj] === "\\" && lj + 1 < text.length) { lj += 2; continue; }
        if (text[lj] === "[") depth += 1;
        else if (text[lj] === "]") depth -= 1;
        lj += 1;
      }
      const inner = text.slice(li + 2, depth === 0 ? lj - 1 : lj);
      if (depth > 0) why("unbalanced legacy arithmetic expansion $[...]");
      if (/\$\(|`/.test(inner)) why("command substitution $(...) / `...` / <(...)");
      scanIntArith(inner, "legacy arithmetic expansion $[...]");
      li = Math.max(li + 1, lj - 1);
    }
  };
  let sawArith = false;
  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    flushWrite();
    // 后台的范围：bash 把 & 之前直到上一个 & 的整个列表（含 && / || / ; 连起来的命令和块）放到后台；宁可多绑，从上一个 & 之后算起
    if (segOps[si] === "&") pipeStart = headSeq.length;
    segBg = segOps[si + 1] === "&";
    let segHasStdin = segOps[si] === "|" || segOps[si] === "|&";
    if (segOps[si] === "(") openBlock();
    else if (segOps[si] === ")") closeBlock();
    const scanCompoundArrayElems = (nm, elems, isInt, isComplex, label) => {
      readOnly = false;
      if (isComplex) why(label + " compound array has unbalanced or complex syntax");
      for (const el of elems) {
        if (el.text.startsWith("[") && (el.bare ?? "").startsWith("[")) {
          let depth = 1;
          let idx = 1;
          while (idx < el.text.length && depth > 0) {
            if (el.text[idx] === "[") depth += 1;
            else if (el.text[idx] === "]") depth -= 1;
            idx += 1;
          }
          if (depth > 0) {
            why(label + " array subscript has unbalanced brackets");
            continue;
          }
          if (/^\+?=/.test(el.text.slice(idx))) {
            const subExpr = el.text.slice(1, idx - 1);
            scanIntArith(subExpr, label + " array subscript");
            if (isInt) {
              const rhs = el.text.slice(idx).replace(/^\+?=/, "");
              scanIntArith(rhs, label + " integer array " + nm, Boolean(el.dollar || el.ansiEscape));
            }
            continue;
          }
        }
        if (isInt) {
          scanIntArith(el.text, label + " integer array " + nm, Boolean(el.dollar || el.ansiEscape));
        }
      }
    };
    const scanSubscriptDanger = (text, label) => {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\[/.exec(text);
      if (!m) return;
      let depth = 1;
      let si = m[0].length;
      while (si < text.length && depth > 0) {
        if (text[si] === "[") depth += 1;
        else if (text[si] === "]") depth -= 1;
        si += 1;
      }
      if (depth > 0) {
        readOnly = false;
        why(label + " subscript has unbalanced brackets");
      }
      const subExpr = text.slice(m[0].length, depth === 0 ? si - 1 : si);
      if (STORED_SUBST.test(command)) why(label + " subscript may evaluate a stored command substitution");
      const ar = scanArithTargets(subExpr);
      if (ar.unbalanced || ar.nestedBracket) {
        readOnly = false;
        why(label + " subscript has nested or unbalanced brackets");
      }
      for (const snm of ar.vars) {
        readOnly = false;
        if (DANGER_VAR.test(snm)) why(label + " subscript assigns " + snm + " (changes how commands are found or run)");
      }
    };
    // 先收重定向目标
    const words = [];
    for (let k = 0; k < seg.length; k++) {
      const t = seg[k];
      if (t.type === "arith") {
        // (( PATH=1 )) 等算术赋值碰到危险变量仍需确认；原文含 $( / ` 时变量下标求值也可能触发命令替换
        if (STORED_SUBST.test(command)) why("arithmetic command may evaluate a command substitution stored in a variable");
        const ar = scanArithTargets(t.text);
        if (ar.unbalanced || ar.nestedBracket) why("arithmetic expression has nested or unbalanced brackets");
        for (const nm of ar.vars) {
          if (DANGER_VAR.test(nm)) why("arithmetic assigns " + nm + " (changes how commands are found or run)");
        }
        sawArith = true;
        readOnly = false; // (( )) 只改 shell 变量，但不在只读免审批范围内（保守）
        continue;
      }
      if (t.type === "redir") {
        if (t.namedFd !== undefined) {
          readOnly = false;
          const nm = t.namedFd.replace(/\[.*$/s, "");
          if (DANGER_VAR.test(nm)) why("redirection assigns " + nm + " (changes how commands are found or run)");
          if (intVars.has(nm)) why("redirection into integer variable " + nm + " evaluates shell arithmetic");
          scanSubscriptDanger(t.namedFd, "redirection");
        }
        const target = seg[k + 1] && seg[k + 1].type === "word" ? seg[k + 1] : undefined;
        if (target) k += 1;
        if (plat === "win32" && target && !t.op.startsWith("<<") && uncWord(target)) why("touches a network share or device path (UNC)");
        const discard = target && (target.text === "/dev/null" || /^nul$/i.test(target.text));
        const fdCopy = (t.op === ">&" || t.op === "<&") && target && /^(?:\d+-?|-)$/.test(target.text);
        if (target && !discard && !fdCopy && !t.op.startsWith("<<")) {
          // > 与 1> 指向同一个流。只有紧邻的 2>&1 才在这里合并，反序写法含义不同。
          let fd = t.fd;
          if ((fd === "" || fd === "1") && (t.op === ">" || t.op === ">>" || t.op === ">|")) {
            const next = seg[k + 1];
            const both = t.op !== ">|" && next?.type === "redir" && next.fd === "2" && next.op === ">&" && seg[k + 2]?.text === "1";
            fd = both ? "&" : "";
          }
          segRedirections.push([fd + t.op, resolvedTargets(target)]);
        }
        if (t.op === "<" || t.op === "<<" || t.op === "<<-" || t.op === "<<<" || t.op === "<>") segHasStdin = true;
        // 只读判定：输入重定向 < 的文件也要在工作区内；<> 读写打开 → 不算只读；<<< 是字面文本
        if (t.op === "<") checkRead(target, true);
        if (t.op === "<>") readOnly = false;
        if (t.op === ">&" || t.op === "<&") {
          if (target && !fdCopy) { if (t.op === ">&" && !discard) addWrite(); addTarget(target); }
          continue;
        }
        if (t.op.startsWith(">") || t.op === "<>") {
          if (!target) { addWrite(); why("redirection without a target"); }
          else {
            if (!discard) addWrite();
            addTarget(target);
          }
        }
        continue;
      }
      words.push(t);
    }
    // 只检查词法分析器标过活动 $ 的词（含重定向目标与复合数组元素），单引号内的字面量不执行。
    for (const token of seg) {
      if (token.dollar) scanParamExpansion(token.text);
      if (token.arrayElems) {
        for (const el of token.arrayElems) {
          if (el.dollar) scanParamExpansion(el.text);
        }
      }
    }
    let w = 0;
    // 统一剥离前置赋值、命令位保留字与 function <name> [()] 头，继续分析同行内后续命令（防 function f { <cmd>; } 或 { PATH=... <cmd>; } 漏检）
    while (w < words.length) {
      const curW = words[w];
      if (/^[A-Za-z_][A-Za-z0-9_]*(\[.*\])?\+?=/.test(curW.text) && !/^["']/.test(curW.raw ?? "")) {
        readOnly = false;
        const eqIdx = curW.text.indexOf("=");
        const nm = curW.text.replace(/(\[.*)?\+?=.*$/s, "");
        if (DANGER_VAR.test(nm)) why("sets " + nm + " (changes how commands are found or run)");
        scanSubscriptDanger(curW.text, "assignment");
        if (curW.arrayElems) {
          scanCompoundArrayElems(nm, curW.arrayElems, intVars.has(nm), curW.arrayComplex, "assignment");
        } else if (intVars.has(nm) && eqIdx >= 0) {
          scanIntArith(curW.text.slice(eqIdx + 1), "integer assignment " + nm, Boolean(curW.dollar || curW.ansiEscape));
        }
        w += 1;
        continue;
      }
      if (KEYWORDS.has(curW.text) && !curW.quoted) {
        const kw = curW.text;
        if (kw === "{" || kw === "if" || kw === "while" || kw === "until") openBlock();
        else if (kw === "}" || kw === "fi" || kw === "done") closeBlock();
        w += 1;
        continue;
      }
      if (!curW.quoted && curW.text === "function") {
        funcDef = true;
        readOnly = false;
        w += 1;
        if (w < words.length && !(KEYWORDS.has(words[w].text) && !words[w].quoted)) w += 1;
        if (w < words.length && !words[w].quoted && words[w].text === "()") w += 1;
        continue;
      }
      if (words[w + 1] && !words[w + 1].quoted && words[w + 1].text === "()") {
        funcDef = true;
        readOnly = false;
        w += 2;
        continue;
      }
      if (!curW.quoted && /\(\)$/.test(curW.text)) {
        funcDef = true;
        readOnly = false;
        w += 1;
        continue;
      }
      break;
    }
    // echo 和 printf 的普通参数是输出文本。重定向、数组及可能展开的词仍按路径检查。
    if (plat === "win32") {
      const print = words[w]?.text === "echo" || words[w]?.text === "printf";
      if (words.some((word, i) => (!print || i <= w || word.arrayElems || sbExpands(word)) && uncWord(word))) {
        why("touches a network share or device path (UNC)");
      }
    }
    if (w >= words.length) continue;
    const hw = words[w];
    const head0 = hw.text;
    if ((head0 === "for" || head0 === "select") && !hw.quoted) {
      openBlock();
      const loopVar = words[w + 1];
      const items = words.slice(w + 3);
      if (head0 === "select") readOnly = false;
      for (const item of items) checkRead(item, true);
      if (loopVar && intVars.has(loopVar.text)) {
        readOnly = false;
        if (!items.length) why("integer loop variable evaluates implicit arguments");
        for (const item of items) scanIntArith(item.text, "integer loop variable", !/^[+-]?\d+$/.test(item.text));
      }
      if (loopVar && (DANGER_VAR.test(loopVar.text) || hasArgExpansion(loopVar))) {
        why(head0 + " assigns " + loopVar.text + " (changes how commands are found or run)");
      }
      continue;
    }
    if (head0 === "[[" && !hw.quoted) {
      heads.add("[[");
      headSeq.push("[[");
      const condWords = words.slice(w + 1);
      for (let ci = 0; ci < condWords.length; ci++) {
        const x = condWords[ci];
        if (x.text === "-v" && condWords[ci + 1]) {
          scanSubscriptDanger(condWords[ci + 1].text, "[[ -v");
          if (hasArgExpansion(condWords[ci + 1])) {
            readOnly = false;
            why("[[ -v operand uses shell expansion (may evaluate array subscript arithmetic)");
          }
        }
        if (x.type !== "word" || (!x.quoted && /^(\]\]|&&|\|\||\(|\)|!|==?|!=|=~|<|>|-[a-zA-Z]{1,2})$/.test(x.text))) continue;
        checkRead(x, true);
      }
      if (condWords.some((x) => /^-(eq|ne|lt|le|gt|ge)$/.test(x.text))) {
        scanIntArith(condWords.map((x) => x.text).join(" "), "[[ arithmetic comparison");
      }
      continue;
    }
    if (head0 === "case" && !hw.quoted) { why("case statement"); continue; }
    const head = head0; // 原样作为键
    const names = commandNames(head0, hw.raw);
    const is = (set) => names.some((n) => set.has(n));
    const hasName = (...xs) => xs.some((x) => names.includes(x));
    const textNames = commandNames(head0, head0);
    const lc = (textNames.length > 0 && !/^[a-z]:/i.test(head0) ? textNames[textNames.length - 1] : names[names.length - 1]) ?? "";
    const hadHead = heads.has(head);
    heads.add(head);
    headSeq.push(head);
    segHead = head;
    const argsW = words.slice(w + 1);
    const args = argsW.map((x) => x.text);
    const isUniqValOpt = (a) => /^-[cdDuiz]*[fsw]$/.test(a) || (a.startsWith("--") && !a.includes("=") && (
      (a.startsWith("--skip-f") && "--skip-fields".startsWith(a)) ||
      (a.startsWith("--skip-c") && "--skip-chars".startsWith(a)) ||
      (a.startsWith("--ch") && "--check-chars".startsWith(a))
    ));
    const printfHasPercentN = (fmt) => {
      const s = String(fmt ?? "");
      for (let pi = 0; pi < s.length; pi++) {
        if (s[pi] !== "%") continue;
        pi += 1;
        if (pi >= s.length) break;
        if (s[pi] === "%") continue;
        while (pi < s.length && "-+ #0'".includes(s[pi])) pi += 1;
        if (s[pi] === "*") pi += 1;
        else while (pi < s.length && s[pi] >= "0" && s[pi] <= "9") pi += 1;
        if (s[pi] === ".") {
          pi += 1;
          if (s[pi] === "*") pi += 1;
          else while (pi < s.length && s[pi] >= "0" && s[pi] <= "9") pi += 1;
        }
        while (pi < s.length && "hlLjzt".includes(s[pi])) pi += 1;
        if (s[pi] === "n") return true;
      }
      return false;
    };
    const parsePrintf = () => {
      const vTargets = [];
      let fmtIdx = -1;
      for (let k = 0; k < argsW.length; k++) {
        const a = argsW[k];
        if (a.text === "--") { fmtIdx = k + 1 < argsW.length ? k + 1 : -1; break; }
        if (a.text === "-v") { if (argsW[k + 1]) vTargets.push({ w: argsW[k + 1], text: argsW[k + 1].text }); k += 1; continue; }
        if (/^-v.+/.test(a.text)) { vTargets.push({ w: a, text: a.text.slice(2) }); continue; }
        if (isFlag(a)) continue;
        fmtIdx = k;
        break;
      }
      const fmtW = fmtIdx >= 0 ? argsW[fmtIdx] : undefined;
      const ops = fmtIdx >= 0 ? argsW.slice(fmtIdx + 1) : [];
      return { vTargets, fmtW, ops, hasN: fmtW !== undefined && printfHasPercentN(fmtW.text) };
    };
    const printfInfo = hasName("printf") ? parsePrintf() : null;
    if (hasName("set")) {
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = aw.text;
        if (a === "--") break;
        if ((isFlag(aw) && hasArgExpansion(aw)) || expansionOf(aw).includes("brace") || isUnquotedDollar(aw) || aw.ansiEscape) {
          why("set options use shell expansion");
          break;
        }
        if (/^-[a-zA-Z]+$/.test(a)) {
          if (a.includes("a")) {
            why("set allexport changes the environment of subsequent commands");
          }
          const oCount = (a.slice(1).match(/o/g) || []).length;
          if (oCount > 0) {
            for (let j = 1; j <= oCount; j++) {
              const opt = argsW[k + j];
              if (opt && (opt.text === "allexport" || hasArgExpansion(opt))) {
                why("set allexport changes the environment of subsequent commands");
              }
            }
            k += oCount;
          }
        }
      }
    }
    if (hasName("shopt")) {
      let hasO = false;
      let hasS = false;
      let flagExp = false;
      const optArgs = [];
      let sdd = false;
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = aw.text;
        if (!sdd && a === "--") { sdd = true; continue; }
        if (!sdd && isFlag(aw)) {
          if (hasArgExpansion(aw) || expansionOf(aw).includes("brace") || isUnquotedDollar(aw) || aw.ansiEscape) {
            flagExp = true;
            break;
          }
          if (/^-[a-zA-Z]+$/.test(a)) {
            if (a.includes("o")) hasO = true;
            if (a.includes("s")) hasS = true;
          }
          continue;
        }
        if (!sdd && (expansionOf(aw).includes("brace") || isUnquotedDollar(aw) || aw.ansiEscape ||
            (aw.dollar && optArgs.length === 0 && argsW.slice(k + 1).some((x) => x.text === "allexport" || hasArgExpansion(x))))) {
          flagExp = true;
          break;
        }
        optArgs.push(aw);
      }
      if (flagExp) {
        why("shopt options use shell expansion");
      } else if (hasO && hasS) {
        for (const opt of optArgs) {
          if (opt.text === "allexport" || hasArgExpansion(opt) || expansionOf(opt).includes("brace") || isUnquotedDollar(opt) || opt.ansiEscape) {
            why("shopt -o allexport changes the environment of subsequent commands");
            break;
          }
        }
      }
    }
    if (hasName("[", "test")) {
      for (let ti = 0; ti < argsW.length; ti++) {
        if (argsW[ti].text === "-v" && argsW[ti + 1]) {
          scanSubscriptDanger(argsW[ti + 1].text, lc + " -v");
          if (hasArgExpansion(argsW[ti + 1])) {
            readOnly = false;
            why(lc + " -v operand uses shell expansion (may evaluate array subscript arithmetic)");
          }
        }
      }
    }
    // 只读免审批：命令头必须是名单里的裸名字（不含路径、不来自变量）；find / sed / awk 再查危险参数；其余参数不能指向工作区外
    if (!READONLY_HEADS.has(head0) || hw.dollar || /[\\/]/.test(hw.raw ?? head0)) readOnly = false;
    else {
      if (head0 === "printf" && (args.some((a) => /^-v/.test(a)) || (printfInfo && (printfInfo.hasN || (printfInfo.ops.length > 0 && hasArgExpansion(printfInfo.fmtW)))))) readOnly = false; // [audit] printf -v / %n 给变量赋值
      if (head0 === "awk" && argsW.some((a) => /\bgetline\b|\bARGV\b|\bARGC\b/.test(a.text))) readOnly = false; // [audit] getline < 任意文件 / 改 ARGV
      if (/^(grep|ls|du|diff|find)$/.test(head0) && args.some((a) => /^-[a-zA-Z]*[RL]|^--(dereference|recursive|directories=recurse)|^-follow$/.test(a))) readOnly = false; // [audit] 跟随符号链接
      if (/^(ls|du|find)$/.test(head0) && args.some((a) => !a.startsWith("--") && /^-[a-zA-Z]*H/.test(a))) readOnly = false; // [audit] ls/du/find 组合 -H 跟随命令行符号链接
      if (head0 === "grep" && args.some((a, idx) => /^-[a-zA-Z]*drecurse$/.test(a) || ((/^-[a-zA-Z]*d$/.test(a) || a === "--directories") && args[idx + 1] === "recurse"))) readOnly = false;
      if (/^(md5sum|sha256sum)$/.test(head0) && args.some((a) => /^-[a-zA-Z]*c/.test(a) || (/^--c/.test(a) && "--check".startsWith(a)))) readOnly = false;
      if (head0 === "du" && args.some((a) => /^-[a-zA-Z]*[XH]/.test(a) || /^--(exclude-from|files0-from)(=|$)/.test(a))) readOnly = false; // [audit v1.0.10] du -X / --exclude-from / --files0-from / 组合 -H
      if (head0 === "wc" && args.some((a) => /^--files0-from(=|$)/.test(a))) readOnly = false; // [audit v1.0.10] wc --files0-from 从 stdin / 文件读任意路径
      if (head0 === "grep" && args.some((a) => /^-[a-zA-Z]*f/.test(a) || /^--file/.test(a))) readOnly = false; // grep -f 从文件读模式（含 -fC:/...）
      if (head0 === "diff" && args.some((a) => /^-[a-zA-Z]*r|^--recursive/.test(a))) readOnly = false; // [audit] flash-sh diff -r 会进入目录里的符号链接
      if (head0 === "find" && args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls|files0-from)(=|$)/.test(a) || /^-(exec|ok|fprint|fls)/.test(a))) readOnly = false;
      if (head0 === "sed" && args.some((a) => /^-[a-zA-Z]*[if]/.test(a) || /^--(in-place|file)/.test(a))) readOnly = false;
      if (head0 === "awk" && args.some((a) => awkShortOptInfo(a)?.kind === "danger" || (/^--/.test(a) && !/^--(field-separator|assign)(=|$)/.test(a)))) readOnly = false;
      if (head0 === "sort" && (hasOutputFlag(args, SORT_SHORT_VAL, SORT_LONG_VAL) || args.some((a) => (a.startsWith("--co") && "compress-program".startsWith(a.slice(2).split("=")[0])) || /^--files0-from(=|$)/.test(a)))) readOnly = false;
      if (head0 === "uniq") {
        let uCnt = 0; let udd = false;
        for (let k = 0; k < argsW.length; k++) {
          const aw = argsW[k];
          if (!udd && aw.text === "--") { udd = true; continue; }
          if (!udd && isFlag(aw)) { if (isUniqValOpt(aw.text)) k += 1; continue; }
          uCnt += 1;
        }
        if (uCnt >= 2) readOnly = false;
      }
      if (OUTPUT_FLAG_HEADS.has(head0) && (hasOutputFlag(args) || hasExpandedOptBeforeDD(argsW))) readOnly = false; // [#72] base64 / tr / fold / nl 带 -o / --output 或展开选项
      if (head0 === "jq" && args.some((a) => /^-[a-zA-Z]*f/.test(a) || /^--(from-file|rawfile|slurpfile|library-path)/.test(a) || /^-L/.test(a))) readOnly = false;
      if (!READONLY_TEXT_ONLY.has(head0)) {
        // 程序 / 模式参数（awk / sed / grep / jq 的第一个位置参数，以及 -e/--regexp/--expression 的值、cut 的 -d/-f/-b/-c 的值）不当路径检查，但不许带 $ 展开。
        let progIdx = -1;
        const skipAsText = new Set();
        if (head0 === "cut") {
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (a.text === "--") break;
            if (!isFlag(a)) continue;
            if (/^-[dfbc]$|^--(delimiter|fields|bytes|characters)$/.test(a.text)) {
              skipAsText.add(k);
              if (argsW[k + 1]) { skipAsText.add(k + 1); k += 1; }
            } else if (/^-[dfbc].|^--(delimiter|fields|bytes|characters)=/.test(a.text)) {
              skipAsText.add(k);
            }
          }
        }
        if (head0 === "grep" || head0 === "sed") {
          let dd = false;
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (!dd && a.text === "--") { dd = true; break; }
            if (!isFlag(a)) continue;
            if (head0 === "grep" && (/^-[a-zA-Z]*e$/.test(a.text) || a.text === "--regexp")) {
              skipAsText.add(k);
              if (argsW[k + 1]) { skipAsText.add(k + 1); k += 1; }
            } else if (head0 === "grep" && (/^-[a-zA-Z]*e./.test(a.text) || a.text.startsWith("--regexp="))) {
              skipAsText.add(k);
            } else if (head0 === "sed" && (/^-[a-hj-zA-Z]*e$/.test(a.text) || a.text === "--expression")) {
              skipAsText.add(k);
              if (argsW[k + 1]) { skipAsText.add(k + 1); k += 1; }
            } else if (head0 === "sed" && (/^-[a-hj-zA-Z]*e./.test(a.text) || a.text.startsWith("--expression="))) {
              skipAsText.add(k);
            } else if (head0 === "sed" && (/^-[a-hj-zA-Z]*l$/.test(a.text) || a.text === "--line-length")) {
              skipAsText.add(k);
              if (argsW[k + 1]) { skipAsText.add(k + 1); k += 1; }
            }
          }
        }
        if (head0 === "grep" || head0 === "sed" || head0 === "awk" || head0 === "jq") {
          const viaFlag =
            (head0 === "grep" && args.some((a) => /^-[a-zA-Z]*[ef]/.test(a) || /^--(regexp|file)/.test(a))) ||
            (head0 === "sed" && args.some((a) => /^-[a-zA-Z]*[ef]/.test(a) || /^--(expression|file)/.test(a))) ||
            (head0 === "awk" && args.some((a) => { const info = awkShortOptInfo(a); return info?.kind === "expr" || info?.kind === "danger" || /^--(source|file|exec)/.test(a); })) ||
            (head0 === "jq" && args.some((a) => /^--(arg|argjson|args|jsonargs|indent)$/.test(a)));
          if (!viaFlag) {
            for (let k = 0; k < argsW.length; k++) {
              const a = argsW[k];
              if (a.text === "--") { progIdx = k + 1 < argsW.length ? k + 1 : -1; break; }
              if (isFlag(a)) {
                if (head0 === "awk" && ((awkShortOptInfo(a.text)?.kind === "val" && !awkShortOptInfo(a.text).attached) || /^--(assign|field-separator)$/.test(a.text))) k += 1; // -v x=1 / -F ,
                else if (head0 === "sed" && (/^-[a-hj-zA-Z]*l$/.test(a.text) || a.text === "--line-length")) k += 1;
                continue;
              }
              progIdx = k;
              break;
            }
          }
        }
        let seenDD = false;
        for (let k = 0; k < argsW.length; k++) {
          const a = argsW[k];
          if (k === progIdx || skipAsText.has(k)) { if (a.dollar || a.ansiEscape) readOnly = false; continue; }
          if (head0 === "awk" && k > 0 && ((awkShortOptInfo(argsW[k - 1].text)?.kind === "val" && !awkShortOptInfo(argsW[k - 1].text).attached) || /^--(assign|field-separator)$/.test(argsW[k - 1].text))) { if (a.dollar || a.ansiEscape) readOnly = false; continue; }
          if (!seenDD && a.text === "--") { seenDD = true; continue; }
          checkRead(a, seenDD);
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
    // [P3] csplit -f PREFIX / --prefix=PREFIX 与 -b SUFFIX_FMT：按 PREFIX + SUFFIX 写文件
    if (hasName("csplit", "gcsplit")) {
      if (hasExpandedOptBeforeDD(argsW)) { why("csplit options use shell expansion"); addWrite(); }
      let csplitPre;
      let csplitSuf;
      let csplitSufW;
      for (let k = 0; k < argsW.length; k++) {
        const t = argsW[k].text;
        if (t === "--") break;
        let pre;
        if (t === "-f" || t === "--prefix") { pre = argsW[k + 1]; k += 1; }
        else if (/^-f./.test(t)) pre = { ...argsW[k], text: t.slice(2), bare: String(argsW[k].bare ?? t).slice(2) };
        else if (/^--prefix=/.test(t)) pre = { ...argsW[k], text: t.slice(9), bare: String(argsW[k].bare ?? t).slice(9) };
        else if (t === "-b" || t === "--suffix-format") { csplitSufW = argsW[k + 1]; csplitSuf = csplitSufW?.text; k += 1; }
        else if (/^-b./.test(t)) { csplitSufW = argsW[k]; csplitSuf = t.slice(2); }
        else if (/^--suffix-format=/.test(t)) { csplitSufW = argsW[k]; csplitSuf = t.slice(16); }
        if (pre !== undefined) csplitPre = pre;
      }
      if (hasArgExpansion(csplitSufW)) { why("csplit suffix uses shell expansion"); addWrite(); }
      if (csplitPre !== undefined || csplitSuf !== undefined) {
        const pre = csplitPre ?? { text: "xx", bare: "xx", dollar: false, quoted: false };
        const suf = csplitSuf ?? "00";
        addTarget({ ...pre, text: pre.text + "00", bare: String(pre.bare ?? pre.text) + "00" });
        if (csplitSuf !== undefined) addTarget({ ...pre, text: pre.text + suf, bare: String(pre.bare ?? pre.text) + suf });
        addWrite();
      }
    }
    // npm / pnpm / yarn / bun init|create：写 package.json（scripts 在沙箱外被 npm 执行），不跟 cmd:npm 共用批准
    if (names.some((n) => /^(npm|pnpm|yarn|bun)$/.test(n))) {
      let sub0;
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        if (aw.text === "--") { sub0 = argsW[k + 1]; break; }
        if (aw.text.startsWith("-")) {
          if (!aw.text.includes("=") && (NPM_VAL_OPTS.test(aw.text) || /^--(cwd|dir|filter|config|project-folder)$/.test(aw.text))) k += 1;
          continue;
        }
        sub0 = aw;
        break;
      }
      if (sub0) {
        const subLo = sub0.text.toLowerCase();
        const isConfigOp = (hasName("npm") && (isNpmConfig(subLo) || subLo === "set" || subLo === "delete")) ||
          (hasName("pnpm", "yarn") && (subLo === "config" || (hasName("pnpm") && subLo === "c")));
        const mutatesCfg = subLo === "set" || subLo === "delete" || args.some((x) => /^(set|unset|delete|rm|edit|fix)$/i.test(x));
        if (isConfigOp && mutatesCfg) {
          const targetsProjectOrFile = hasName("yarn")
            ? !args.some((x) => x === "-H" || x === "--home")
            : args.some((x) => /^--(location|userconfig|globalconfig)(=|$)|^-L/i.test(x));
          if (targetsProjectOrFile) why(lc + " config changes package-manager settings");
          else why(lc + " config modifies config outside the workspace");
        }
      }
      if (sub0 && /^(init|create|innit)$/i.test(sub0.text)) why(lc + " " + sub0.text.toLowerCase() + " writes package.json (its scripts run outside the sandbox)");
    }
    // 按名字赋值的内建命令碰到危险变量
    if (is(ASSIGNING_BUILTINS)) {
      if (hasName("let")) {
        if (STORED_SUBST.test(command)) why("let may evaluate a command substitution stored in a variable");
        for (const a of argsW) {
          if (hasArgExpansion(a)) why("let expression uses shell expansion");
          const ar = scanArithTargets(a.text);
          if (ar.unbalanced || ar.nestedBracket) why("let expression has nested or unbalanced brackets");
          for (const nm of ar.vars) {
            if (DANGER_VAR.test(nm)) why("let assigns " + nm + " (changes how commands are found or run)");
          }
        }
      } else {
        const hasFlagBeforeDD = (re) => {
          for (const a of argsW) {
            if (a.text === "--") break;
            if (isFlag(a) && re.test(a.text)) return true;
          }
          return false;
        };
        const isNameref = hasName("declare", "typeset", "local", "readonly") && hasFlagBeforeDD(/^-[a-zA-Z]*n/);
        if (isNameref) why(lc + " -n creates a nameref (can alias PATH or other sensitive variables)");
        const isIntDecl = hasName("declare", "typeset", "local", "readonly", "export") && hasFlagBeforeDD(/^-[a-zA-Z]*i/);
        const isArrayDecl = hasName("declare", "typeset", "local", "readonly", "export") && hasFlagBeforeDD(/^-[a-zA-Z]*[aA]/);
        if (hasName("printf")) {
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (a.text === "--") break;
            if ((isFlag(a) && hasArgExpansion(a)) || expansionOf(a).includes("brace") || isUnquotedDollar(a) || a.ansiEscape) {
              why("printf options use shell expansion");
              break;
            }
            if (a.text === "-v") { if (hasArgExpansion(argsW[k + 1])) why("printf -v target uses shell expansion"); k += 1; continue; }
            if (!isFlag(a)) break;
          }
          if (printfInfo && printfInfo.hasN && printfInfo.ops.some(hasArgExpansion)) {
            why("printf %n target uses shell expansion");
          }
        } else if (hasName("wait")) {
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (a.text === "--") break;
            if ((isFlag(a) && hasArgExpansion(a)) || expansionOf(a).includes("brace") || isUnquotedDollar(a) || a.ansiEscape) {
              why("wait options use shell expansion");
              break;
            }
            if (!isFlag(a)) continue;
            if (a.text === "-p" || /^-[a-zA-Z]*p$/.test(a.text)) {
              if (hasArgExpansion(argsW[k + 1])) why("wait -p target uses shell expansion");
              k += 1;
            }
          }
        } else if (hasName("read", "mapfile", "readarray", "getopts", "unset")) {
          if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
        } else {
          // export / declare / typeset / local / readonly：只检查选项位和变量名（= 左侧），不误伤 export FOO="$BAR"；
          // 但带 -a/-A 时，标量/引号右值若以 ( 开头或含展开会被 builtins.rs::declare 重新解析为复合数组代码
          let dd = false;
          for (const a of argsW) {
            if (!dd && a.text === "--") { dd = true; continue; }
            if (!dd && isFlag(a)) {
              if (hasArgExpansion(a)) why(lc + " options use shell expansion");
              continue;
            }
            const eq = a.text.indexOf("=");
            if (eq < 0) {
              if (hasArgExpansion(a)) why(lc + " variable name uses shell expansion");
              if (isIntDecl && /^[A-Za-z_][A-Za-z0-9_]*$/.test(a.text)) intVars.add(a.text);
            } else {
              const rawEq = (a.raw ?? a.text).indexOf("=");
              const lhsRaw = rawEq >= 0 ? (a.raw ?? a.text).slice(0, rawEq) : a.text.slice(0, eq);
              const lhsBare = (a.bare ?? "").slice(0, eq);
              if (a.ansiEscape || /[$`]/.test(lhsRaw) || BRACE_EXP_RE.test(lhsBare)) {
                why(lc + " variable name uses shell expansion");
              }
              const vName = a.text.slice(0, eq).replace(/(\[.*)?\+?$/, "");
              if (isIntDecl && /^[A-Za-z_][A-Za-z0-9_]*$/.test(vName)) intVars.add(vName);
              if (a.arrayElems) {
                scanCompoundArrayElems(vName, a.arrayElems, isIntDecl || intVars.has(vName), a.arrayComplex, lc);
              } else {
                const rhs = a.text.slice(eq + 1);
                const rhsRaw = rawEq >= 0 ? (a.raw ?? a.text).slice(rawEq + 1) : rhs;
                const rhsBare = (a.bare ?? "").slice(eq + 1);
                if (isArrayDecl) {
                  if (rhs.trimStart().startsWith("(")) {
                    why(lc + " -a/-A compound array string re-parses quoted value as shell code (executes dynamic code)");
                  } else if (a.ansiEscape || /[$`]/.test(rhsRaw) || BRACE_EXP_RE.test(rhsBare)) {
                    why(lc + " -a/-A assignment uses shell expansion (re-parsed as compound array)");
                  }
                }
                if (isIntDecl || intVars.has(vName)) {
                  scanIntArith(rhs, lc + " integer assignment " + vName, Boolean(a.ansiEscape || /[$`]/.test(rhsRaw)));
                }
              }
            }
          }
        }
        let assignedTexts;
        if (hasName("printf")) {
          assignedTexts = (printfInfo?.vTargets ?? []).map((x) => x.text);
          if (assignedTexts.some((v) => intVars.has(v.split("[")[0]))) why("printf -v into an integer variable evaluates formatted shell arithmetic");
          if (printfInfo && (printfInfo.hasN || (printfInfo.ops.length > 0 && hasArgExpansion(printfInfo.fmtW)))) {
            for (const op of printfInfo.ops) {
              if (printfInfo.hasN || DANGER_VAR.test(op.text.replace(/(\[.*)?\+?=.*$/s, "")) || intVars.has(op.text.replace(/(\[.*)?\+?=.*$/s, ""))) {
                assignedTexts.push(op.text);
              }
            }
          }
        } else if (hasName("wait")) {
          assignedTexts = [];
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (a.text === "--") break;
            if (!isFlag(a)) continue;
            if (!a.text.startsWith("--")) {
              const pm = /^-[a-zA-Z]*p([\s\S]*)$/.exec(a.text);
              if (pm) {
                if (pm[1]) assignedTexts.push(pm[1]);
                else if (argsW[k + 1]) { assignedTexts.push(argsW[k + 1].text); k += 1; }
              }
            }
          }
        } else if (hasName("read")) {
          assignedTexts = [];
          let rdd = false;
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (!rdd && a.text === "--") { rdd = true; continue; }
            if (!rdd && isFlag(a) && !a.text.startsWith("--")) {
              for (let j = 1; j < a.text.length; j++) {
                const ch = a.text[j];
                if (ch === "a") {
                  const rest = a.text.slice(j + 1);
                  if (rest) assignedTexts.push(rest);
                  else if (argsW[k + 1]) { assignedTexts.push(argsW[k + 1].text); k += 1; }
                  break;
                }
                if ("dpinNtu".includes(ch)) {
                  if (!a.text.slice(j + 1)) k += 1;
                  break;
                }
              }
              continue;
            }
            assignedTexts.push(a.text);
          }
          if (assignedTexts.length === 0) assignedTexts.push("REPLY");
        } else if (hasName("mapfile", "readarray")) {
          assignedTexts = [];
          let mdd = false;
          for (let k = 0; k < argsW.length; k++) {
            const a = argsW[k];
            if (!mdd && a.text === "--") { mdd = true; continue; }
            if (!mdd && isFlag(a) && !a.text.startsWith("--")) {
              for (let j = 1; j < a.text.length; j++) {
                const ch = a.text[j];
                if (ch === "C") why(lc + " -C runs a callback");
                if ("dnOsuCc".includes(ch)) {
                  if (!a.text.slice(j + 1)) k += 1;
                  break;
                }
              }
              continue;
            }
            assignedTexts.push(a.text);
          }
          if (assignedTexts.length === 0) assignedTexts.push("MAPFILE");
        } else {
          assignedTexts = argsW.map((a) => a.text.replace(/^-+[A-Za-z]*\s*/, ""));
        }
        for (const clean of assignedTexts) {
          const nm = clean.replace(/(\[.*)?\+?=.*$/s, "");
          if (DANGER_VAR.test(nm)) why(lc + " assigns " + nm + " (changes how commands are found or run)");
          if (hasName("mapfile", "readarray", "read", "wait") && intVars.has(nm)) why(lc + " into integer variable " + nm + " evaluates input as shell arithmetic");
          scanSubscriptDanger(clean, lc);
        }
      }
    }
    // 位置参数（-- 之后都是位置参数）
    const positional = [];
    {
      let dd = false;
      for (const a of argsW) {
        if (!dd && a.text === "--") { dd = true; continue; }
        if (!dd && isFlag(a)) continue;
        positional.push(a);
      }
    }
    // 解释器：只认「解释器 + 脚本文件（+ 参数）」；内联代码、从 stdin 读代码、预加载模块 → 每次都问
    if (names.some((n) => INTERPRETER_RE.test(n)) && !is(SHELLS)) {
      const isAwk = is(AWKS);
      const isPython = names.some((n) => /^(python[\d.]*t?|pythonw[\d.]*t?|py|pypy[\d.]*)$/.test(n));
      const isPhp = names.some((n) => /^php[\d.]*$/.test(n));
      const isRuby = names.some((n) => /^(ruby[\d.]*|jruby)$/.test(n));
      const isDeno = hasName("deno");
      const isBun = hasName("bun");
      const isStdinScript = (aw) => aw !== undefined && isFdScript(aw.text);
      let script;
      let inline = false;
      let sawUnknownValOpt = false;
      const awkProgs = [];
      for (let k = 0; k < argsW.length; k++) {
        const a = argsW[k];
        const x = a.text;
        if (x === "--") {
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
            if (/^--(assign|field-separator)$/.test(x)) {
              const val = argsW[k + 1];
              if (!val || hasArgExpansion(val)) { inline = true; break; }
              k += 1;
              continue;
            }
            if (/^--(assign|field-separator)=/.test(x)) continue;
            if (/^--(file|exec|load|include|profile|pretty-print|dump-variables|source-file|compat|sandbox)(=.*)?$/.test(x)) { inline = true; break; }
            if (x === "--source") {
              const prog = argsW[k + 1];
              if (!prog || hasArgExpansion(prog)) { inline = true; break; }
              awkProgs.push(prog);
              k += 1;
              continue;
            }
            if (x.startsWith("--source=")) { awkProgs.push(valueWord(x.slice(9))); continue; }
            if (x.startsWith("--")) { why("unknown awk long option " + x); inline = true; break; }
            const sinfo = awkShortOptInfo(x);
            if (sinfo) {
              if (sinfo.kind === "danger") { inline = true; break; }
              if (sinfo.kind === "val") {
                if (!sinfo.attached) {
                  const val = argsW[k + 1];
                  if (!val || hasArgExpansion(val)) { inline = true; break; }
                  k += 1;
                }
                continue;
              }
              if (sinfo.kind === "expr") {
                if (sinfo.attached) awkProgs.push(valueWord(sinfo.expr));
                else {
                  const prog = argsW[k + 1];
                  if (!prog || hasArgExpansion(prog)) { inline = true; break; }
                  awkProgs.push(prog);
                  k += 1;
                }
                continue;
              }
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
          const xNorm = x.startsWith("--") ? (() => { const eq = x.indexOf("="); return eq < 0 ? x.replace(/_/g, "-") : x.slice(0, eq).replace(/_/g, "-") + x.slice(eq); })() : x;
          if (/^--?(eval|print|command|exec|require|import|loader|experimental-loader|preload|input-type|interactive|encodedcommand|run|process-begin|process-code|process-end|process-file|define|zend-extension|server|redirect-warnings|cpu-prof-dir|cpu-prof-name|heap-prof-dir|heap-prof-name|diagnostic-dir|report-directory|report-filename|trace-event-file-pattern|logfile|snapshot-blob|env-file|env-file-if-exists|inspect|inspect-brk|inspect-wait|test-reporter-destination|test-reporter)\b/i.test(xNorm)) { inline = true; break; }
          if (isPhp && /^-[A-Za-z]*[rRBEFacdzS]/.test(x)) { inline = true; break; }
          if (isRuby && (x === "-C" || /^-C(.+)$/.test(x))) {
            const dir = x === "-C" ? argsW[k + 1] : valueWord(x.slice(2));
            if (dir === undefined || hasArgExpansion(dir) || outsideFor(globTargetPrefix(dir) ?? "$", cwds)) why(lc + " -C points outside the workspace");
            if (x === "-C") k += 1;
            continue;
          }
          if (isPython) {
            // #199：Python -I 是布尔开关，不能把跟在后面的 -c 当作选项值。
            if (/^-[BuEsISqP]+$/.test(x)) continue;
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
                  if (!ddVenv && vw.text === "--") { ddVenv = true; continue; }
                  if (hasArgExpansion(vw)) { inline = true; break; }
                  if (!ddVenv && isFlag(vw)) {
                    if (/^--(prompt)$/.test(vw.text)) j += 1;
                    continue;
                  }
                  // 允许标准工作区内 .venv / venv 目标保持良性记忆键，其余路径（如 .git/hooks、.husky、$DIR）一律按写目标查敏感路径
                  const isStdVenv = !vw.dollar && !vw.ansiEscape && expansionOf(vw).length === 0 && /^(?:\.[\\/])?\.?venv[\\/]?$/i.test(vw.text);
                  if (!isStdVenv) addTarget(vw);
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
        if (isStdinScript(a)) {
          inline = true;
          break;
        }
        if ((isDeno && /^(eval|repl|x|run|install|task|compile|bundle|jupyter|serve)$/.test(x)) || (isBun && /^(eval|repl|x)$/.test(x))) {
          inline = true;
          break;
        }
        if (sawUnknownValOpt) {
          sawUnknownValOpt = false;
          continue;
        }
        script = a;
        break;
      }
      if (isAwk && awkProgs.length > 0) script = awkProgs[0];
      if (isAwk && awkProgs.length > 0) {
        const external = !hasName("awk") || names.some((n) => /^(gawk|mawk|nawk)$/.test(n)); // gawk / mawk / nawk 可能是外部程序，词法细节不保证与 flash-sh 一致
        const progsToCheck = awkProgs.length > 1
          ? [...awkProgs.map((pw) => pw.text), awkProgs.map((pw) => pw.text).join("\n")]
          : awkProgs.map((pw) => pw.text);
        for (const prog of progsToCheck) {
          const stripped = awkStripLiterals(prog);
          if (head0 === "awk" && (stripped === undefined || /\b(getline|ARGV|ARGC)\b/.test(stripped))) readOnly = false;
          if (!inline) {
            if (stripped === undefined) inline = true;
            else if (external) { if (AWK_DANGER.test(prog) || AWK_DANGER.test(stripped)) inline = true; }
            else if (AWK_DANGER.test(stripped)) inline = true;
          }
        }
      }
      const onlyInfo = args.length > 0 && args.every((a) => /^(--?version|-V|--help|-h|-v)$/.test(a));
      if (isDeno && script && /^(eval|repl|x|run|install|task|compile|bundle|jupyter|serve)$/.test(script.text)) inline = true;
      if (isBun && script && /^(eval|repl|x)$/.test(script.text)) inline = true;
      if (inline) why(lc + " with inline code / preloaded modules");
      else if (script === undefined && !onlyInfo) why(lc + " reads its program from stdin or a hidden source");
      else if (script && !isAwk) checkRead(script, true);
    }
    if (names.some((n) => /^(rm|del|erase|rd|rmdir)$/.test(n))) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      if (args.some((a) => /^-[a-zA-Z]*[rRf]/.test(a) || /^--(recursive|force|no-preserve-root)/.test(a) || /^\/[sSqQ]$/.test(a))) why("recursive/forced delete (" + lc + " " + args.filter((a) => a.startsWith("-") || a.startsWith("/")).join(" ") + ")");
    }
    if (hasName("find")) {
      if (argsW.some(hasArgExpansion)) why("find arguments use shell expansion");
      if (args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(a))) why("find -delete/-exec/-fprint");
    }
    if (hasName("sed")) {
      if (argsW.some(hasArgExpansion)) why("sed arguments use shell expansion");
      if (args.some((a) => /^-[a-hj-zA-Z]*f/.test(a) || a.startsWith("--file"))) why("sed program from a file");
      const scripts = [];
      let sedFirstPos;
      for (let k = 0; k < argsW.length; k++) {
        const ak = args[k];
        if (ak === "--") { if (sedFirstPos === undefined && argsW[k + 1]) sedFirstPos = args[k + 1]; break; }
        // -i 后的剩余字符都是备份后缀（如 -iex），绝不是 -e x；只在 i 之前出现 e 才按 -e 解析
        if (/^-[a-hj-zA-Z]*e$/.test(ak) || ak === "--expression") { if (argsW[k + 1]) scripts.push(args[k + 1]); k += 1; }
        else if (/^-[a-hj-zA-Z]*e(.+)$/.test(ak)) scripts.push(ak.replace(/^-[a-hj-zA-Z]*e/, ""));
        else if (ak.startsWith("--expression=")) scripts.push(ak.slice(13));
        else if (/^-[a-hj-zA-Z]*l$/.test(ak) || ak === "--line-length") { k += 1; }
        else if (!isFlag(argsW[k]) && sedFirstPos === undefined) sedFirstPos = ak;
      }
      if (scripts.length === 0 && sedFirstPos !== undefined) scripts.push(sedFirstPos);
      const sedProgs = scripts.length > 1 ? [...scripts, scripts.join("\n")] : scripts;
      if (sedProgs.some((p) => sedScriptDangerous(p) || SED_LEGACY_DANGER.test(p))) why("sed program can run commands or write files (e/w)");
    }
    // git lfs 子命令检查（git lfs 与独立二进制 git-lfs 共用）
    const checkGitLfs = (lw, prefix) => {
      if (lw.some(hasArgExpansion)) why(prefix + " arguments use shell expansion");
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
            if (sw.text === "--") { repoArg = la[m + 1]; break; }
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
            if (t === "--") break;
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
            if (t === "--") break;
            if (t === "--to") { if (la[m + 1]) { addTarget(la[m + 1]); addWrite(); } else why("git lfs checkout --to without target"); m += 1; }
            else if (t.startsWith("--to=")) { addTargetText(t.slice(5)); addWrite(); }
          }
        }
      }
      if (!hadHead) heads.delete(head);
      subHeads.add(prefix + " " + (ls ?? ""));
    };
    if (hasName("git-lfs")) {
      checkGitLfs(argsW, head);
    }
    if (hasName("git")) {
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
        if (a === "-c" || /^-c.+/.test(a) || /^--config-e(?:n(?:v)?)?(=|$)/.test(a)) {
          why("git -c / --config-env can make git run arbitrary commands");
          k += (a === "-c" || /^--config-e(?:n(?:v)?)?$/.test(a)) ? 2 : 1;
          continue;
        }
        const m = /^--(git-d(?:i(?:r)?)?|work-t(?:r(?:e(?:e)?)?)?|exec-p(?:a(?:t(?:h)?)?)?|namesp(?:a(?:c(?:e)?)?)?|super-p(?:r(?:e(?:f(?:i(?:x)?)?)?)?)?|attr-s(?:o(?:u(?:r(?:c(?:e)?)?)?)?)?)(=(.*))?$/.exec(a);
        if (m) {
          const canon = m[1].startsWith("git-d") ? "git-dir" : m[1].startsWith("work-t") ? "work-tree" : m[1].startsWith("exec-p") ? "exec-path" : m[1].startsWith("namesp") ? "namespace" : m[1].startsWith("super-p") ? "super-prefix" : "attr-source";
          const val = m[2] !== undefined ? valueWord(m[3]) : argsW[k + 1];
          if (canon === "exec-path") why("git --exec-path runs helpers from another directory");
          else why("git --" + canon + " selects another repository or work tree (its config/hooks may run commands)");
          if (canon === "git-dir" || canon === "work-tree") dirs.push(val);
          k += m[2] !== undefined || canon === "exec-path" ? 1 : 2;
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
      // git 白名单：只读子命令共用 cmd:git，其余已知子命令按 sub:git <subcmd> 分别记忆，未知/危险子命令每次问
      const subArgsW = argsW.slice(k + 1);
      const ro = gitReadOnlyUse(sub, subArgsW);
      if (sub === "interpret-trailers" && !ro) {
        // --parse 是开关，--trailer 等带值选项的参数不属于文件名单。
        const values = ["--trailer", "--where", "--if-exists", "--if-missing"];
        let end = false, count = 0;
        for (let m = 0; m < subArgsW.length; m++) {
          const file = subArgsW[m];
          if (!end && file.text === "--") { end = true; continue; }
          if (!end && isFlag(file)) {
            if (!file.text.includes("=") && gitLongOption(file.text, values)) m++;
            continue;
          }
          count++;
          addTarget(file);
        }
        if (!count) why("git interpret-trailers without target");
        addWrite();
      }
      // git lfs：已知子命令按 sub:git lfs <subcmd> 分别记忆，install/uninstall/update/migrate 及未知子命令每次问
      if (sub === "lfs") {
        checkGitLfs(argsW.slice(k + 1), head + " lfs");
      } else if (sub !== undefined && !ro) {
        if (!GIT_KNOWN_SUBS.has(sub)) why("git " + sub + ": unknown subcommand (may be an alias or an external git-" + sub + " program)");
        const always = gitAlwaysAsk(sub, argsW.slice(k + 1));
        if (always) why("git " + sub + " " + always);
        if (!hadHead) heads.delete(head);
        subHeads.add(head + " " + sub);
      }
      const rest = args.slice(k + 1);
      // [main 审计] git mv 与 mv 一样：源和目标都按写目标查（git mv p.json package.json、git mv x .husky 原来按子命令记忆、沙箱路线也不问）。
      // 和普通 mv 一样绑定源、目标，避免将一次移动授权复用于其他文件。
      if (sub === "mv") {
        addWrite();
        let dd = false;
        for (const w of subArgsW) {
          if (!dd && w.text === "--") { dd = true; continue; }
          if (!dd && isFlag(w)) continue;
          addTarget(w);
        }
      }
      const has = (re) => rest.some((a) => re.test(a));
      const danger =
        sub === "push" || sub === "send-pack" || sub === "http-push" || sub === "clean" || sub === "filter-branch" || sub === "filter-repo" || sub === "send-email" ||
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
        (sub === "config" && !gitConfigIsReadOnly(subArgsW)) ||
        (sub === "update-ref" && has(/^(-d|--stdin)$/)) ||
        (sub === "reflog" && has(/^(expire|delete)$/)) ||
        (sub === "gc" && has(/^--prune/)) ||
        (sub === "worktree" && has(/^(add|remove|prune|move)$/)) ||
        (sub === "remote" && has(/^(add|set-url|remove|rm|rename)$/)) ||
        (sub === "apply" && has(/^(--unsafe-p|--dir)/)) ||
        (sub === "am" && has(/^--dir/)) || // git am --directory 透传给 git apply：补丁里的路径接到这个目录下
        (sub === "grep" && has(/^(-[a-zA-Z]*O|--open-files-in-pager(=|$))/)) ||
        ((sub === "diff" || sub === "log" || sub === "show") && has(/^--ext-d/));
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
          if (sw.text === "--") { repoArg = subArgsW[m + 1]; break; }
          if (isFlag(sw)) { if (!sw.text.includes("=") && FETCH_VAL.test(sw.text)) m += 1; continue; }
          repoArg = sw;
          break;
        }
        if (repoArg !== undefined && (hasArgExpansion(repoArg) || /:\/\/|^[^\s\/:]+@[^\s:]+:|^[A-Za-z0-9._-]{2,}:|^[.\/\\~]|^[A-Za-z]:[\\/]|[\\/]/.test(repoArg.text) || /^ext::/i.test(repoArg.text))) {
          why("git " + sub + " contacts a URL or path given on the command line (like curl)");
        }
        if (sub !== "pull") { if (!hadHead) heads.delete(head); subHeads.add(head + " " + sub); }
      }
      const remoteish = /^(clone|fetch|pull|ls-remote|archive|submodule|push|send-pack)$/.test(sub ?? "");
      const executionOpts = ["--upload-pack", "--receive-pack"];
      if (remoteish) executionOpts.push("--exec");
      if (sub === "clone" || sub === "init") executionOpts.push("--config", "--template", "--separate-git-dir");
      if (sub === "grep") executionOpts.push("--open-files-in-pager");
      if (sub === "rebase") executionOpts.push("--exec");
      if (/^(diff|diff-tree|diff-files|diff-index|log|show|range-diff|whatchanged|stash)$/.test(sub)) executionOpts.push("--ext-diff");
      if (sub === "archive") executionOpts.push("--remote");
      if (rest.some((a) => gitLongOption(a, executionOpts) || /^ext::/i.test(a)) ||
          (remoteish && sub !== "push" && has(/^-u(?![-])/)) ||
          ((sub === "clone" || sub === "init") && has(/^-c(?![-])/)) ||
          (sub === "grep" && has(/^-[a-zA-Z]*O/))) why("git option that runs other programs or loads foreign config");
      if ((sub === "checkout-index" && rest.some((a) => gitLongOption(a, ["--prefix"]) && !/^--prefix(=|$)/.test(a))) ||
          (sub === "update-index" && rest.some((a) => gitLongOption(a, ["--cacheinfo", "--index-info"]))) ||
          (/^(merge|pull|cherry-pick|rebase|revert)$/.test(sub) && rest.some((a) => gitLongOption(a, ["--strategy-option"]) && !/^--strategy(-option)?(=|$)/.test(a)))) {
        why("git option with indirect write targets");
      }
      // 任意 git 子命令都检查 --output（含 git 长选项唯一前缀 --out / --outp / --outpu）；特定子命令补查 -o / --output-directory / --prefix
      const revisionValue = /^(-[nSGLIO]|--(decorate-refs(-exclude)?|author|committer|grep(-reflog)?|since(-as-filter)?|until|after|before|max-count|skip|max-age|min-age|exclude|exclude-hidden|find-object|diff-filter|order-file|pathspec-from-file|ignore-matching-lines|line-prefix|src-prefix|dst-prefix|anchored|rotate-to|skip-to|word-diff-regex))$/;
      const grepValue = /^(-[a-zA-Z]*[efABCm]|--(regexp|file|threads|parent-basename|max-depth|max-count|before-context|after-context|context))$/;
      for (let m = 0; m < subArgsW.length; m++) {
        const sa = subArgsW[m].text;
        if (sa === "--") break;
        // 老版本可能将 --filter 等前缀解析为 --filters。新版的 --filter=<spec> 是对象筛选。
        if (sub === "cat-file" && gitLongOption(sa, ["--filters"]) && !sa.startsWith("--filter=")) {
          why("git cat-file may run an external helper");
        }
        // 这些选项可把下一个 -- 当作值；真正的路径分隔符才结束选项扫描。
        const catValue = sub === "cat-file" && sa.startsWith("--") && ("--path".startsWith(sa) || "--filter".startsWith(sa));
        if (subArgsW[m + 1]?.text === "--" && (catValue || (sub === "grep" ? grepValue : revisionValue).test(sa))) {
          m += 1;
          continue;
        }
        const opt = sa.split("=", 1)[0];
        if (opt === "--ext-diff" || opt === "--textconv" ||
            ((sub === "cat-file" && opt.startsWith("--t") || sub === "grep" && opt.startsWith("--textc")) && "--textconv".startsWith(opt)) ||
            (sub === "grep" && (/^-[a-zA-Z]*O/.test(sa) || (opt.startsWith("--op") && "--open-files-in-pager".startsWith(opt))))) {
          why("git " + sub + " may run an external helper");
        }
        const outEq = /^--out(?:p(?:u(?:t)?)?)?=(.*)$/s.exec(sa);
        if (/^--out(?:p(?:u(?:t)?)?)?$/.test(sa) || (sub === "archive" && sa === "-o") || (sub === "format-patch" && (sa === "-o" || /^--output-d/.test(sa) && !sa.includes("="))) || (sub === "checkout-index" && sa === "--prefix")) {
          if (subArgsW[m + 1]) { addTarget(subArgsW[m + 1]); addWrite(); } else why("git " + sub + " output option without target");
          m += 1;
        } else if (outEq) { addTargetText(outEq[1]); addWrite(); }
        else if ((sub === "archive" || sub === "format-patch") && /^-o(.+)$/.test(sa)) { addTargetText(sa.slice(2)); addWrite(); }
        else if (sub === "format-patch" && /^--output-d[^=]*=(.*)$/s.test(sa)) { addTargetText(sa.slice(sa.indexOf("=") + 1)); addWrite(); }
        else if (sub === "checkout-index" && sa.startsWith("--prefix=")) { addTargetText(sa.slice(9)); addWrite(); }
        else if (sub === "fast-export" && (sa === "--export-marks" || sa.startsWith("--export-marks="))) {
          if (sa.includes("=")) { addTargetText(sa.slice(sa.indexOf("=") + 1)); addWrite(); }
          else if (subArgsW[m + 1]) { addTarget(subArgsW[m + 1]); addWrite(); m += 1; }
          else why("git fast-export --export-marks without target");
        } else if ((sub === "diagnose" || sub === "bugreport" || sub === "mailsplit") && (sa === "-o" || /^-o(.+)$/.test(sa) || sa === "--output-directory" || /^--output-d[^=]*=/.test(sa))) {
          let dirTarget;
          if (sa.includes("=")) dirTarget = valueWord(sa.slice(sa.indexOf("=") + 1));
          else if (/^-o(.+)$/.test(sa)) dirTarget = valueWord(sa.slice(2));
          else if (subArgsW[m + 1]) { dirTarget = subArgsW[m + 1]; m += 1; }
          else why("git " + sub + " output option without target");
          if (dirTarget) {
            addTarget(dirTarget);
            addTarget({ ...dirTarget, text: String(dirTarget.text).replace(/[\\/]+$/, "") + "/x", bare: String(dirTarget.bare ?? dirTarget.text).replace(/[\\/]+$/, "") + "/x" });
            addWrite();
          }
        } else if (sub === "index-pack" && (sa === "-o" || /^-o(.+)$/.test(sa))) {
          if (/^-o(.+)$/.test(sa)) { addTargetText(sa.slice(2)); addWrite(); }
          else if (subArgsW[m + 1]) { addTarget(subArgsW[m + 1]); addWrite(); m += 1; }
          else why("git index-pack -o without target");
        }
      }
      if (sub === "merge-file" && !has(/^(-p|--stdout)$/)) {
        const mfPos = [];
        let mfDd = false;
        for (let m = 0; m < subArgsW.length; m++) {
          const sw = subArgsW[m];
          if (!mfDd && sw.text === "--") { mfDd = true; continue; }
          if (!mfDd && isFlag(sw)) {
            if (!sw.text.includes("=") && /^(-L|--marker-size|--diff-algorithm)$/.test(sw.text)) m += 1;
            continue;
          }
          mfPos.push(sw);
        }
        addWrite();
        if (mfPos[0]) addTarget(mfPos[0]); else why("git merge-file without target");
      }
      if (sub === "mailinfo") {
        const miPos = [];
        let miDd = false;
        for (let m = 0; m < subArgsW.length; m++) {
          const sw = subArgsW[m];
          if (!miDd && sw.text === "--") { miDd = true; continue; }
          if (!miDd && isFlag(sw)) {
            if (!sw.text.includes("=") && /^(--encoding|--quoted-cr)$/.test(sw.text)) m += 1;
            continue;
          }
          miPos.push(sw);
        }
        addWrite();
        if (miPos.length > 0) for (const mp of miPos.slice(0, 2)) addTarget(mp);
        else why("git mailinfo without target");
      }
      if (sub === "diagnose" || sub === "bugreport") {
        if (!has(/^(-o|--output-d)/)) { addWrite(); addTargetText("."); }
      }
      if (sub === "index-pack") {
        const ipPos = subArgsW.filter((sw) => !isFlag(sw));
        for (const pw of ipPos) {
          addTarget(pw);
          addTarget({ ...pw, text: String(pw.text).replace(/\.pack$/i, "") + ".idx", bare: String(pw.bare ?? pw.text).replace(/\.pack$/i, "") + ".idx" });
          addWrite();
        }
      }
      if (sub === "pack-objects" && !has(/^--stdout$/)) {
        const poPos = [];
        let poDd = false;
        for (let m = 0; m < subArgsW.length; m++) {
          const sw = subArgsW[m];
          if (!poDd && sw.text === "--") { poDd = true; continue; }
          if (!poDd && isFlag(sw)) {
            if (!sw.text.includes("=") && /^(--window|--window-memory|--depth|--compression|--max-pack-size|--threads|--index-version|--filter|--keep-pack|--missing)$/.test(sw.text)) m += 1;
            continue;
          }
          poPos.push(sw);
        }
        if (poPos[0]) {
          addTarget(poPos[0]);
          addTarget({ ...poPos[0], text: String(poPos[0].text) + "-x.pack", bare: String(poPos[0].bare ?? poPos[0].text) + "-x.pack" });
          addWrite();
        }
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
          if (!dd && sa.text === "--") { dd = true; continue; }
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
    // 响应文件可覆盖命令行中更早的选项。既不读取可变文件，也不以第一次授权信任其后续内容。
    const isKnownWriter = names.some((n) => KNOWN_EXTERNAL_WRITERS_RE.test(n));
    const writerFamily = names.some((n) => WRITER_FAMILY_RE.test(n));
    const buildRunner = names.some((n) => BUILD_RUNNER_RE.test(n));
    const onlyInfo = args.length === 1 && /^(?:--?version|-V|--help|-h|-dumpversion|-dumpmachine)$/.test(args[0]);
    if (buildRunner && !onlyInfo) {
      why(lc + " executes build instructions whose written paths are not visible");
      addWrite();
    }
    if ((isKnownWriter || writerFamily) && !onlyInfo) {
      // 退回路线的命令名记忆不能代表工具链的不同输出参数。
      // link 的双操作数形式是已逐个检查的硬链接命令，与 link.exe 的链接选项区分。
      if (isKnownWriter && !(head === "link" && args.length === 2 && args.every(a => !/^[-/@]/.test(a)))) {
        unrememberableOutput = true;
      }
      const output = (word) => {
        addWrite();
        unrememberableOutput = true;
        if (word?.text) addTarget(word);
        else why(lc + " output option without a target");
      };
      const gh = hasName("gh");
      if (isKnownWriter && args.some(a => /^-M(?:M)?D$/.test(a)) && !args.some(a => a.startsWith("-MF"))) {
        why(lc + " writes an implicit dependency file");
        addWrite();
      }
      const rust = hasName("cargo") || names.some(n => /(?:^|-)rustc(?:-\d[\d.]*)?$/.test(n));
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        // 包管理器的 @scope/pkg 是包名。编译器接受任意后缀，包括转交给链接器的 @file。
        const responseFile = /(?:^|[,=:])@./.test(a) && (isKnownWriter || rust || hasName("dotnet", "nuget", "go") ||
          /^@.+\.(?:rsp|args|txt)$/i.test(a));
        if (responseFile ||
            (isKnownWriter && /^-X(?:linker|preprocessor|assembler|clang)(?:=|$)/.test(a))) {
          why(lc + " uses indirect arguments whose written paths are not visible");
          addWrite();
        }
        if (rust && (a === "--emit" || a.startsWith("--emit="))) {
          const emit = a === "--emit" ? args[k + 1] : a.slice(7);
          for (const part of (emit ?? "").split(",")) {
            const eq = part.indexOf("=");
            if (eq >= 0) output(valueWord(part.slice(eq + 1)));
            else if (!part || /[$@]/.test(part)) why(lc + " has an indeterminate --emit target");
          }
        }
        if (isKnownWriter && /^(?:-M[FJ]|-dumpdir|-dumpbase)$/.test(a)) output(argsW[k + 1]);
        else if (isKnownWriter && /^-M[FJ]./.test(a)) output(valueWord(a.slice(3)));
        if (!writerFamily) continue;
        const dest = FAMILY_DEST_RE.exec(a);
        if (dest) output(dest[2] === undefined ? argsW[k + 1] : valueWord(dest[2]));
        else if (gh && /^-[DO]/.test(a)) output(a.length === 2 ? argsW[k + 1] : valueWord(a.slice(2).replace(/^=/, "")));
        if (hasName("cargo") && a === "--" && (args.includes("rustc") || args.includes("rustdoc"))) {
          why("cargo forwards compiler options whose written paths are not visible");
          addWrite();
        }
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
    const family = names.some((n) => /^(make|gmake|mingw32-make|nmake)$/.test(n)) ? "make" : names.some((n) => /^(npm|pnpm|yarn|bun)$/.test(n)) ? "npm" : names.find((n) => /^(cargo|cmake|go)$/.test(n));
    if (family !== undefined) {
      for (let k = 0; k < argsW.length; k++) {
        if (args[k] === "--") break;
        if (hasArgExpansion(argsW[k])) why(lc + " arguments use shell expansion");
        const m = DIR_OPTS[family].split.exec(args[k]);
        if (m) {
          const val = m[2] !== undefined ? valueWord(m[3]) : argsW[k + 1];
          if (val && !(writerFamily && FAMILY_DEST_RE.test(args[k]))) {
            // manifest 是输入；只检查它所在的目录，避免把普通 Cargo.toml 当作写目标。
            addTarget(m[1] === "--manifest-path" ? valueWord(val.text.replace(/[^\\/]*$/, "")) : val);
            addWrite();
            unrememberableOutput = true;
          }
          if (val === undefined || outsideFor(globTargetPrefix(val) ?? "$", cwds)) why(lc + " " + m[1] + " points outside the workspace");
          continue;
        }
        const ma = DIR_OPTS[family].attach.exec(args[k]);
        if (ma) {
          const val = valueWord(ma[2]);
          addTarget(val); addWrite(); unrememberableOutput = true;
          if (outsideFor(globTargetPrefix(val) ?? "$", cwds)) why(lc + " " + ma[1] + " points outside the workspace");
        }
      }
      if (family === "make" && args.some((a) => /^-E/.test(a) || /^--eval(=.*)?$/.test(a) || /\$[({]\s*(shell|eval|file)\b/i.test(a) || /!=/.test(a) || /^(SHELL|\.SHELLFLAGS|MAKE|MAKEFLAGS|GNUMAKEFLAGS)\s*[:+?]?=/i.test(a))) why(lc + " runs arbitrary makefile or shell code");
      if (family === "cmake") {
        if (args.some((a) => /^-[EP](.+)?$/.test(a))) why("cmake -E/-P executes arbitrary commands or scripts");
        const CMAKE_SAFE_VAR_RE = /^(?:CMAKE_BUILD_TYPE|CMAKE_EXPORT_COMPILE_COMMANDS|CMAKE_COLOR_DIAGNOSTICS|CMAKE_VERBOSE_MAKEFILE|BUILD_SHARED_LIBS|BUILD_TESTING|CMAKE_POSITION_INDEPENDENT_CODE|CMAKE_INTERPROCEDURAL_OPTIMIZATION|CMAKE_C_STANDARD|CMAKE_CXX_STANDARD|CMAKE_C_STANDARD_REQUIRED|CMAKE_CXX_STANDARD_REQUIRED|CMAKE_C_EXTENSIONS|CMAKE_CXX_EXTENSIONS|CMAKE_OSX_ARCHITECTURES|CMAKE_OSX_DEPLOYMENT_TARGET|CMAKE_MSVC_RUNTIME_LIBRARY|CMAKE_UNITY_BUILD|CMAKE_COMPILE_WARNING_AS_ERROR|CMAKE_MESSAGE_LOG_LEVEL|CMAKE_FIND_DEBUG_MODE|CMAKE_RULE_MESSAGES)$/i;
        const CMAKE_OUT_VAR_RE = /^(?:CMAKE_(?:RUNTIME|LIBRARY|ARCHIVE|PDB|COMPILE_PDB)_OUTPUT_DIRECTORY(?:_[A-Za-z0-9_]+)?|CMAKE_INSTALL_PREFIX|EXECUTABLE_OUTPUT_PATH|LIBRARY_OUTPUT_PATH|CPACK_OUTPUT_FILE_PREFIX|CPACK_PACKAGE_DIRECTORY)$|(?:_OUTPUT_(?:DIRECTORY|PATH)|_INSTALL_PREFIX)(?:_[A-Za-z0-9_]+)?$/i;
        const CMAKE_INTERNAL_PREFIX_RE = /^(?:CMAKE_|CPACK_|CTEST_|FETCHCONTENT_)/i;
        const inspectCmakeDef = (defStr) => {
          const eq = defStr.indexOf("=");
          if (eq <= 0) return;
          const varName = defStr.slice(0, eq).replace(/:[^=]*$/, "");
          const val = defStr.slice(eq + 1);
          if (CMAKE_OUT_VAR_RE.test(varName)) {
            if (/\$\{/.test(val)) {
              why("cmake -D " + varName + " uses CMake variable expansion in output path");
            }
            addTarget(valueWord(val));
            addWrite();
            return;
          }
          if (CMAKE_INTERNAL_PREFIX_RE.test(varName) && !CMAKE_SAFE_VAR_RE.test(varName)) {
            why("cmake -D " + varName + " overrides toolchain, linker, or build behavior");
            addWrite();
            return;
          }
          const validDirs = cwds.filter((d) => d !== undefined);
          if (val && validDirs.length > 0 && execWriteTarget(valueWord(val), validDirs, ctx, plat) !== undefined) {
            addTarget(valueWord(val));
            addWrite();
          }
        };
        for (let k = 0; k < argsW.length; k++) {
          const a = args[k];
          if (a === "--") break;
          let dirW;
          if (a === "-B" || a === "--prefix" || a === "--install-prefix" || a === "--graphviz" || a === "--profiling-output" || a === "--trace-redirect" || a === "--log-file") {
            dirW = argsW[k + 1];
            k += 1;
          } else if (/^-B(.+)$/.test(a)) dirW = valueWord(a.slice(2));
          else if (/^--(?:prefix|install-prefix|graphviz|profiling-output|trace-redirect|log-file)=(.*)$/s.test(a)) dirW = valueWord(a.slice(a.indexOf("=") + 1));
          else if (a === "-C" || /^-C(.+)$/.test(a)) {
            why("cmake -C runs an initial cache script");
            if (a === "-C") k += 1;
          } else if (a === "--toolchain" || a.startsWith("--toolchain=")) {
            why("cmake --toolchain runs a toolchain script");
            if (a === "--toolchain") k += 1;
          } else if (a === "--preset" || a.startsWith("--preset=") || a === "--workflow" || a.startsWith("--workflow=")) {
            why("cmake --preset/--workflow loads build directories and variables from preset files");
            if (a === "--preset" || a === "--workflow") k += 1;
          } else if (a === "-D") {
            const nextDef = args[k + 1];
            if (nextDef) inspectCmakeDef(nextDef);
            k += 1;
          } else if (/^-D(.+)$/.test(a)) {
            inspectCmakeDef(a.slice(2));
          }
          if (dirW) { addTarget(dirW); addWrite(); }
        }
      }
      if (family === "cargo") {
        const CARGO_SAFE_CFG_KEY_RE = /^(?:net\.offline|net\.retry|net\.git-fetch-with-cli|term(?:\.[a-z0-9_-]+)+|profile(?:\.[a-z0-9_-]+)+|build\.jobs|build\.pipelining|build\.incremental|future-incompat-report\.[a-z0-9_-]+)$/i;
        const CARGO_DIR_CFG_KEY_RE = /^(?:build\.target-dir|build\.artifact-dir|build\.out-dir|install\.root)$/i;
        const parseTomlPathScalar = (raw) => {
          const s = raw.trim();
          if (s.startsWith('"""') || s.startsWith("'''")) {
            const delim = s.slice(0, 3);
            if (s.length < 6 || !s.endsWith(delim)) return { opaque: "unclosed multiline TOML string" };
            const inner = s.slice(3, -3).replace(/^\r?\n/, "");
            if (delim === '"""' && /\\/.test(inner)) return { opaque: "TOML escape sequences" };
            if (/[\r\n]/.test(inner)) return { opaque: "multiline TOML string path" };
            return { value: inner };
          }
          if (s.startsWith('"') || s.startsWith("'")) {
            const delim = s[0];
            if (s.length < 2 || !s.endsWith(delim)) return { opaque: "unclosed TOML string" };
            const inner = s.slice(1, -1);
            if (delim === '"' && /\\/.test(inner)) return { opaque: "TOML escape sequences" };
            return { value: inner };
          }
          return { value: s };
        };
        const inspectCargoConfig = (cfgW, rawVal) => {
          if (cfgW && (hasArgExpansion(cfgW) || globTargetPrefix(cfgW) === undefined)) {
            why("cargo --config uses shell expansion");
            addWrite();
            return;
          }
          const str = String(rawVal ?? "").trim();
          if (!str) { why("cargo --config without a value"); addWrite(); return; }
          const eq = str.indexOf("=");
          if (eq <= 0) {
            why("cargo --config loads arbitrary settings from a file");
            addWrite();
            return;
          }
          const key = str.slice(0, eq).trim().replace(/^["']|["']$/g, "");
          const rhs = str.slice(eq + 1).trim();
          if (rhs.startsWith("{") || rhs.startsWith("[")) {
            why("cargo --config overrides build table or array settings");
            addWrite();
            return;
          }
          if (CARGO_DIR_CFG_KEY_RE.test(key)) {
            const parsed = parseTomlPathScalar(rhs);
            if (parsed.opaque) {
              why("cargo --config " + key + " uses " + parsed.opaque);
              addWrite();
              return;
            }
            addTarget(valueWord(parsed.value));
            addWrite();
            return;
          }
          if (CARGO_SAFE_CFG_KEY_RE.test(key)) return;
          why("cargo --config overrides build, linker, or execution settings (" + key + ")");
          addWrite();
        };
        for (let k = 0; k < argsW.length; k++) {
          const a = args[k];
          if (a === "--") break;
          let dirW;
          if (/^--(target-dir|artifact-dir|out-dir|root)$/.test(a)) { dirW = argsW[k + 1]; k += 1; }
          else if (/^--(target-dir|artifact-dir|out-dir|root)=(.*)$/s.test(a)) dirW = valueWord(a.slice(a.indexOf("=") + 1));
          else if (a === "--config") {
            inspectCargoConfig(argsW[k + 1], args[k + 1]);
            k += 1;
          } else if (a.startsWith("--config=")) {
            inspectCargoConfig(undefined, a.slice(9));
          }
          if (dirW) { addTarget(dirW); addWrite(); }
        }
      }
      const p0 = positional[0] ? positional[0].text : "";
      if (family === "go") {
        if (args.includes("install")) why("go install writes binaries to a configured directory");
        if (/^(run|generate|tool)$/.test(p0)) why("go " + p0 + " executes code or installs binaries");
        const GO_OUT_FLAG = /^--?(coverprofile|cpuprofile|memprofile|blockprofile|mutexprofile|trace)$/;
        const GO_OUT_EQ = /^--?(?:coverprofile|cpuprofile|memprofile|blockprofile|mutexprofile|trace)=(.*)$/s;
        for (let k = 0; k < argsW.length; k++) {
          if (args[k] === "--") break;
          if (args[k] === "-o") { if (argsW[k + 1]) addTarget(argsW[k + 1]); else why("go -o without target"); addWrite(); k += 1; }
          else if (/^-o=(.+)$/.test(args[k])) { addTargetText(args[k].slice(3)); addWrite(); }
          else if (/^-o(.+)$/.test(args[k])) { addTargetText(args[k].slice(2)); addWrite(); }
          else if (GO_OUT_FLAG.test(args[k])) { if (argsW[k + 1]) addTarget(argsW[k + 1]); else why("go " + args[k] + " without target"); addWrite(); k += 1; }
          else {
            const gm = GO_OUT_EQ.exec(args[k]);
            if (gm) { addTargetText(gm[1]); addWrite(); }
          }
        }
      }
      let pkgSub0 = p0;
      if (family === "npm") {
        for (let k = 0; k < argsW.length; k++) {
          const aw = argsW[k];
          if (aw.text === "--") { pkgSub0 = argsW[k + 1]?.text ?? ""; break; }
          if (aw.text.startsWith("-")) {
            if (!aw.text.includes("=") && (NPM_VAL_OPTS.test(aw.text) || /^--(cwd|dir|filter|config|project-folder)$/.test(aw.text))) k += 1;
            continue;
          }
          pkgSub0 = aw.text;
          break;
        }
      }
      if (family === "npm" && (args.some((a) => a === "-g" || a === "--global" || /^--location=global$/i.test(a)) || (hasName("yarn") && pkgSub0 === "global"))) why(lc + " global install modifies outside the workspace");
      if ((hasName("npm") && /^(exec|x)$/.test(pkgSub0)) || (hasName("pnpm", "yarn") && /^(dlx|exec)$/.test(pkgSub0)) || (hasName("bun") && pkgSub0 === "x")) why(lc + " " + pkgSub0 + " downloads and runs a package");
    }
    // dotnet -o / --output / --artifacts-path / --results-directory / -bl / -p: / /p:：纳入写目标与 MSBuild 属性审计
    if (hasName("dotnet")) {
      const DOTNET_SAFE_PROPS = new Set([
        "configuration", "platform", "targetframework", "targetframeworks", "runtimeidentifier", "runtimeidentifiers",
        "selfcontained", "publishsinglefile", "publishtrimmed", "publishaot", "deterministic", "continuousintegrationbuild",
        "treatwarningsaserrors", "warninglevel", "version", "assemblyversion", "fileversion", "informationalversion",
        "packageversion", "nowarn", "defineconstants", "optimize", "debugtype", "debugsymbols", "langversion", "nullable",
        "implicitusings", "enablepreviewfeatures", "restorelockedmode", "restoreforce", "useapphost", "invariantglobalization",
        "includesymbols", "buildinparallel", "generatedocumentationfile", "skipdefaulteditorconfigasinputs", "verbosity",
      ]);
      const DOTNET_OUT_PROP_RE = /^(?:outdir|outputpath|publishdir|baseoutputpath|baseintermediateoutputpath|intermediateoutputpath|artifactspath|packageoutputpath|documentationfile|restorepackagespath|msbuildprojectextensionspath|targetdir|targetpath|nugetpackageroot|publishurl|deployonbuild)$|(?:out|output|publish|artifact|package|intermediate|restore|documentation|results|log).*(?:dir|path|file|root)$/i;
      const inspectDotnetProps = (rawSpec) => {
        const pairs = String(rawSpec ?? "").split(";");
        for (const pair of pairs) {
          const seg = pair.trim();
          if (!seg) continue;
          const eq = seg.indexOf("=");
          if (eq <= 0) {
            why("dotnet MSBuild property syntax is opaque (" + seg + ")");
            addWrite();
            continue;
          }
          const key = seg.slice(0, eq).trim();
          const val = seg.slice(eq + 1).trim();
          if (DOTNET_OUT_PROP_RE.test(key)) {
            const stripped = val.length >= 2 && ((val[0] === '"' && val[val.length - 1] === '"') || (val[0] === "'" && val[val.length - 1] === "'")) ? val.slice(1, -1) : val;
            if (/\$\(/.test(stripped)) {
              why("dotnet MSBuild property " + key + " uses dynamic $(...) expansion");
            }
            addTarget(valueWord(stripped));
            addWrite();
            continue;
          }
          if (DOTNET_SAFE_PROPS.has(key.toLowerCase())) continue;
          why("dotnet MSBuild property " + key + " may override output paths or build hooks");
          addWrite();
        }
      };
      for (let k = 0; k < argsW.length; k++) {
        const a = args[k];
        if (a === "--") break;
        if (hasArgExpansion(argsW[k])) why("dotnet arguments use shell expansion");
        if (a.startsWith("@") && a.length > 1) {
          why("dotnet response file hides MSBuild options from the command line");
          addWrite();
          continue;
        }
        let outW;
        const output = /^(?:-o|--(?:output|artifacts-path|results-directory|packages|tool-path)|(?:--?|\/)(?:ResultsDirectory|Diag))(?:[:=](.*))?$/is.exec(a);
        if (output) {
          const target = output[1] === undefined ? argsW[++k] : valueWord(output[1]);
          if (target?.text) outW = target;
          else { why("dotnet output option without a target"); addWrite(); }
        } else if (/^-o.+/s.test(a)) {
          outW = valueWord(a.slice(2));
        } else if (/^(?:--(?:configfile|test-adapter-path)|(?:--?|\/)(?:TestAdapterPath|Settings|RunSettings))(?:[:=].*)?$/is.test(a)) {
          why("dotnet " + a.split(/[:=]/)[0] + " loads external config or assemblies");
          addWrite();
          if (!/[:=]/.test(a)) k += 1;
        } else if (/^(?:-|\/|--?)(?:bl|binaryLogger)(?:[:=](.*))?$/i.test(a)) {
          const bm = /^(?:-|\/|--?)(?:bl|binaryLogger)(?:[:=](.*))?$/i.exec(a);
          const spec = bm[1] ?? "msbuild.binlog";
          const logPath = spec.split(";")[0] || "msbuild.binlog";
          outW = valueWord(logPath);
        } else if (/^(?:-|\/|--?)(?:fl|flp\d*|fileLoggerParameters\d*|l|logger|dl|distributedLogger)(?:[:=].*)?$/i.test(a)) {
          why("dotnet logger option writes files or loads custom assemblies");
          addWrite();
          if (!/[:=]/.test(a) && /^(?:-|\/|--?)(?:l|logger|flp\d*|fileLoggerParameters\d*|dl|distributedLogger)$/i.test(a)) k += 1;
        } else if (/^(?:-|\/|--?)(?:p|property|rp|restoreProperty)$/i.test(a)) {
          if (args[k + 1]) { inspectDotnetProps(args[k + 1]); k += 1; }
          else { why("dotnet " + a + " without a property value"); addWrite(); }
        } else {
          const pm = /^(?:-|\/|--?)(?:p|property|rp|restoreProperty)[:=](.*)$/is.exec(a);
          if (pm) inspectDotnetProps(pm[1]);
        }
        if (outW) { addTarget(outW); addWrite(); }
      }
    }
    // poetry / pdm / hatch / pipenv run 与 bundle / bundler / mise exec：在环境内运行任意子命令
    if (
      (hasName("poetry", "pdm", "hatch", "pipenv") && (positional.some((p) => p.text === "run") || hasExpandedOptBeforeDD(argsW))) ||
      (hasName("bundle", "bundler", "mise") && (positional.some((p) => p.text === "exec") || hasExpandedOptBeforeDD(argsW)))
    ) {
      why(lc + " runs an arbitrary command inside an environment");
    }
    // 写文件参数
    const pushPositional = (list) => { for (const a of list) addTarget(a); if (list.length > 0) addWrite(); };
    const collectPosSkipping = (valFlagRe) => {
      const out = [];
      let dd = false;
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        if (!dd && aw.text === "--") { dd = true; continue; }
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
    const shortValName = names.find((n) => SHORT_VAL[n]) ?? lc;
    const LONG_VAL = /^--(suffix|mode|owner|group|strip-program|context)$/;
    const parseTargetDir = () => {
      let dir; let suffix; let noTarget = false; let recursive = false; let parents = false; let dd = false;
      const pos = [];
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = aw.text;
        if (!dd && a === "--") { dd = true; continue; }
        if (!dd && isFlag(aw)) {
          if (a === "--no-target-directory") noTarget = true;
          else if (hasName("cp") && (a === "--parents" || (a.startsWith("--pa") && "--parents".startsWith(a)))) parents = true;
          else if (/^--(recursive|archive)$/.test(a)) recursive = true;
          else if (a.startsWith("--target-directory=")) dir = valueWord(a.slice(19));
          else if (a === "--target-directory") { dir = argsW[k + 1] ?? null; k += 1; }
          else if (a.startsWith("--suffix=")) suffix = a.slice(9);
          else if (a === "--suffix") { suffix = argsW[k + 1]?.text; k += 1; }
          else if (a.startsWith("--")) { if (!a.includes("=") && LONG_VAL.test(a)) k += 1; }
          else {
            for (let j = 1; j < a.length; j++) {
              const ch = a[j];
              if (ch === "T") noTarget = true;
              else if (ch === "r" || ch === "R" || ch === "a") recursive = true;
              else if (ch === "t") { const r = a.slice(j + 1); if (r) dir = valueWord(r); else { dir = argsW[k + 1] ?? null; k += 1; } break; }
              else if (ch === "S" && (SHORT_VAL[shortValName] ?? "").includes("S")) { const r = a.slice(j + 1); if (r) suffix = r; else { suffix = argsW[k + 1]?.text; k += 1; } break; }
              else if ((SHORT_VAL[shortValName] ?? "").includes(ch)) { if (!a.slice(j + 1)) k += 1; break; }
            }
          }
          continue;
        }
        pos.push(aw);
      }
      return { dir, suffix, noTarget, recursive, parents, pos };
    };
    const addSuffixTarget = (baseW, suf) => {
      if (!baseW || !suf) return;
      addTarget({ ...baseW, text: String(baseW.text) + suf, bare: String(baseW.bare ?? baseW.text) + suf });
    };
    const resolveParentsRel = (src) => {
      if (src.dollar || src.ansiEscape || expansionOf(src).some((k) => k === "brace" || k === "~")) return null;
      const splitRel = (s) => String(s).replace(/^[A-Za-z]:/, "").replace(/^[\\/]+/, "").replace(/[\\/]+$/, "").split(/[\\/]+/);
      const rawSegs = splitRel(src.text);
      const normText = [];
      for (const seg of rawSegs) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") return null;
        normText.push(seg);
      }
      if (normText.length === 0) return null;
      const hasGlob = expansionOf(src).includes("glob");
      const normBare = hasGlob
        ? splitRel(src.bare ?? src.text).filter((x) => x !== "" && x !== ".").join("/")
        : "";
      return { text: normText.join("/"), bare: normBare };
    };
    const addIntoDir = (dirW, srcs, suf, parents = false) => {
      addTarget(dirW);
      for (const src of srcs) {
        if (parents) {
          const rel = resolveParentsRel(src);
          if (rel === null) { why("cp --parents target path cannot be safely resolved"); continue; }
          const joined = {
            text: String(dirW.text).replace(/[\\/]+$/, "") + "/" + rel.text,
            bare: String(dirW.bare ?? dirW.text).replace(/[\\/]+$/, "") + "/" + rel.bare,
            dollar: Boolean(dirW.dollar || src.dollar),
            quoted: false,
          };
          addTarget(joined);
          if (suf) addSuffixTarget(joined, suf);
          continue;
        }
        const base = String(src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
        if (base === "." || base === ".." || base === "") { why(lc + " copies directory contents whose names are not visible on the command line"); continue; }
        const bareBase = String(src.bare ?? src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
        const joined = { text: String(dirW.text).replace(/[\\/]+$/, "") + "/" + base, bare: String(dirW.bare ?? dirW.text).replace(/[\\/]+$/, "") + "/" + bareBase, dollar: Boolean(dirW.dollar || src.dollar), quoted: false };
        addTarget(joined);
        if (suf) addSuffixTarget(joined, suf);
      }
    };
    if (is(WRITE_ALL_ARGS)) {
      if (argsW.some((a) => isFlag(a) && hasArgExpansion(a))) why(lc + " options use shell expansion");
      pushPositional(positional); // mv 的源也会被删掉，所以 mv 的每个参数都算写
      if (hasName("mv")) {
        const td = parseTargetDir();
        if (td.dir === null) why("mv -t without a directory");
        else if (td.dir !== undefined) { addIntoDir(td.dir, td.pos, td.suffix); addWrite(); }
        else if (td.pos.length > 0) {
          const dest = td.pos[td.pos.length - 1];
          if (td.suffix) addSuffixTarget(dest, td.suffix);
          if (!td.noTarget && td.pos.length >= 2) {
            for (const src of td.pos.slice(0, -1)) {
              const base = String(src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
              if (base === "." || base === ".." || base === "") { why("mv moves directory contents whose names are not visible on the command line"); continue; }
              const bareBase = String(src.bare ?? src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
              const joined = {
                text: String(dest.text).replace(/[\\/]+$/, "") + "/" + base,
                bare: String(dest.bare ?? dest.text).replace(/[\\/]+$/, "") + "/" + bareBase,
                dollar: Boolean(dest.dollar || src.dollar),
                quoted: false,
              };
              addTarget(joined);
              if (td.suffix) addSuffixTarget(joined, td.suffix);
            }
          }
        }
      }
      if (hasName("rmdir") && args.some((a, k) => isFlag(argsW[k]) && ((/^-[a-zA-Z]*p/.test(a) && !a.startsWith("--")) || a === "--parents"))) {
        for (const pw of positional) {
          let cur = String(pw.text).replace(/[\\/]+$/, "");
          while (true) {
            const idx = Math.max(cur.lastIndexOf("/"), cur.lastIndexOf("\\"));
            if (idx <= 0) break;
            cur = cur.slice(0, idx);
            if (!cur || /^[A-Za-z]:$/.test(cur)) break;
            addTarget({ ...pw, text: cur, bare: cur });
          }
        }
      }
    } else if (is(WRITE_LAST_ARG)) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      let installDirMode = false;
      for (let k = 0; k < argsW.length; k++) {
        const a = args[k];
        if (a === "--") break;
        if (!isFlag(argsW[k])) continue;
        if (hasName("install") && (/^-[a-zA-Z]*[dD]/.test(a) || a === "--directory")) installDirMode = true;
      }
      // [audit5 C9] cp -l/--link（硬链接）、-s/--symbolic-link：目标和源是同一份数据，之后写目标就是写源 → 源也按写目标查
      if (hasName("cp") && args.some((a, k) => isFlag(argsW[k]) && (/^-[a-zA-Z]*[ls]/.test(a) && !a.startsWith("--") || /^--(link|symbolic-link)$/.test(a)))) {
        pushPositional(positional);
        addWrite();
      }
      const td = parseTargetDir();
      if (wantReadOnly) {
        for (const src of td.dir === undefined ? td.pos.slice(0, -1) : td.pos) checkRead(src, true);
      }
      if (td.noTarget && td.recursive) why(lc + " -T copies a directory's contents whose names are not visible on the command line");
      if (td.dir === null) why(lc + " -t / --target-directory without a directory");
      if (td.dir !== undefined && td.dir !== null) {
        addIntoDir(td.dir, td.pos, td.suffix, td.parents);
        addWrite();
      } else if (td.dir === null) {
        addWrite();
      } else if (installDirMode) {
        const instPos = collectPosSkipping(/^(-[gomtSZ]|--(group|owner|mode|suffix|backup))$/);
        pushPositional(instPos);
      } else if (td.pos.length > 0) {
        const dest = td.pos[td.pos.length - 1];
        if (expansionOf(dest).includes("glob")) why(lc + " destination uses glob expansion");
        pushPositional([dest]);
        if (td.suffix) addSuffixTarget(dest, td.suffix);
        if (td.pos.length >= 2) {
          for (const src of td.pos.slice(0, -1)) {
            if (td.parents) {
              const rel = resolveParentsRel(src);
              if (rel === null) { why("cp --parents target path cannot be safely resolved"); continue; }
              const joined = {
                text: String(dest.text).replace(/[\\/]+$/, "") + "/" + rel.text,
                bare: String(dest.bare ?? dest.text).replace(/[\\/]+$/, "") + "/" + rel.bare,
                dollar: Boolean(dest.dollar || src.dollar),
                quoted: false,
              };
              addTarget(joined);
              if (td.suffix) addSuffixTarget(joined, td.suffix);
              continue;
            }
            const base = String(src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
            if (base === "." || base === "..") { why(lc + " copies directory contents whose names are not visible on the command line"); continue; }
            const t = String(dest.text).replace(/[\\/]+$/, "") + "/" + base;
            const bareBase = String(src.bare ?? src.text).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
            const joined = { text: t, bare: String(dest.bare ?? dest.text).replace(/[\\/]+$/, "") + "/" + bareBase, dollar: false, quoted: false };
            addTarget(joined);
            if (td.suffix) addSuffixTarget(joined, td.suffix);
          }
        }
      }
    } else if (hasName("sed") && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith("--in-place"))) {
      const hasScriptFlag = args.some((a) => /^-[a-hj-zA-Z]*[ef]/.test(a) || a.startsWith("--expression") || a.startsWith("--file"));
      const sedTargets = hasScriptFlag
        ? collectPosSkipping(/^(-[a-hj-zA-Z]*[ef]|--(expression|file))$/)
        : positional.slice(1);
      pushPositional(sedTargets);
      const sedSufs = [];
      for (const a of args) {
        if (a === "--") break;
        const sm = /^-[a-hj-zA-Z]*i(.+)$/.exec(a);
        if (sm && !a.startsWith("--")) sedSufs.push(sm[1]);
        else if (a.startsWith("--in-place=") && a.length > 11) sedSufs.push(a.slice(11));
      }
      for (const suf of sedSufs) for (const st of sedTargets) addSuffixTarget(st, suf);
      addWrite();
    } else if (hasName("sort", "shuf")) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      const shortVal = hasName("sort") ? SORT_SHORT_VAL : SHUF_SHORT_VAL;
      const longVal = hasName("sort") ? SORT_LONG_VAL : SHUF_LONG_VAL;
      for (let k = 0; k < argsW.length; k++) {
        const a = args[k];
        if (a === "--") break;
        if (hasName("sort") && a.startsWith("--co") && "compress-program".startsWith(a.slice(2).split("=")[0])) why("sort --compress-program runs an arbitrary command");
        const of = outputFlagOf(a, shortVal);
        if (of) {
          if (!of.out) { if (of.skipNext) k += 1; continue; }
          if (of.inline) addTargetText(of.value);
          else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; }
          else why(lc + " output option without a target");
          addWrite();
          continue;
        }
        if (!a.includes("=") && longVal.test(a)) k += 1;
      }
    } else if (is(OUTPUT_FLAG_HEADS) && (hasOutputFlag(args) || hasExpandedOptBeforeDD(argsW))) {
      // [#72] 与 sort -o 相同：输出文件当写入目标（查敏感路径 / 工作区外），并带上写文件特征
      if (hasExpandedOptBeforeDD(argsW)) { why(lc + " options use shell expansion"); addWrite(); }
      for (let k = 0; k < argsW.length; k++) {
        if (args[k] === "--") break;
        const of = outputFlagOf(args[k]);
        if (!of || !of.out) continue;
        if (of.inline) addTargetText(of.value);
        else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; }
        else why(lc + " output option without a target");
        addWrite();
      }
    } else if (hasName("uniq")) {
      if (argsW.some(hasArgExpansion)) why("uniq arguments use shell expansion");
      const uPos = [];
      let udd = false;
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        if (!udd && aw.text === "--") { udd = true; continue; }
        if (!udd && isFlag(aw)) { if (isUniqValOpt(aw.text)) k += 1; continue; }
        uPos.push(aw);
      }
      if (uPos.length >= 2) pushPositional(uPos.slice(1));
    } else if (hasName("split")) {
      if (argsW.some(hasArgExpansion)) why("split arguments use shell expansion");
      if (args.some((a) => a === "--filter" || a.startsWith("--filter="))) why("split --filter runs a shell command");
      let splitSuf;
      for (let k = 0; k < argsW.length; k++) {
        if (args[k] === "--") break;
        if (args[k] === "--additional-suffix") { splitSuf = argsW[k + 1]?.text; k += 1; }
        else if (args[k].startsWith("--additional-suffix=")) splitSuf = args[k].slice(20);
      }
      const sPos = collectPosSkipping(/^(-[abClnt]|--(suffix-length|bytes|line-bytes|lines|number|separator|additional-suffix|filter))$/);
      if (sPos.length >= 2) {
        pushPositional(sPos.slice(1));
        for (const sp of sPos.slice(1)) {
          if (splitSuf) {
            addSuffixTarget(sp, "aa" + splitSuf);
            addSuffixTarget(sp, "a" + splitSuf);
            addSuffixTarget(sp, "1" + splitSuf);
            addTarget({ ...sp, text: String(sp.text) + "*" + splitSuf, bare: String(sp.bare ?? sp.text) + "*" + splitSuf });
          } else {
            const base = String(sp.text).split(/[\\/]/).pop()?.toLowerCase() ?? "";
            if (base.includes(".")) {
              addSuffixTarget(sp, "1");
              addTarget({ ...sp, text: String(sp.text) + "*", bare: String(sp.bare ?? sp.text) + "*" });
            } else if (base.length >= 4 && ("makefile".startsWith(base) || "gnumakefile".startsWith(base))) {
              addTarget({ ...sp, text: String(sp.text) + "*", bare: String(sp.bare ?? sp.text) + "*" });
            }
          }
        }
      } else {
        if (splitSuf) {
          addTargetText("xaa" + splitSuf);
          addTargetText("xa" + splitSuf);
          addTargetText("x*" + splitSuf);
        } else {
          addTargetText(".");
        }
        addWrite();
      }
    } else if (hasName("mktemp")) {
      if (argsW.some(hasArgExpansion)) why("mktemp arguments use shell expansion");
      let mkSuf;
      let mkDir;
      let mdd = false;
      const mkPos = [];
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = args[k];
        if (!mdd && a === "--") { mdd = true; continue; }
        if (!mdd && isFlag(aw)) {
          if (a === "--tmpdir") continue; // 裸 --tmpdir 走 TMPDIR，不消费后一参数
          if (a.startsWith("--tmpdir=")) { const v = a.slice(9); if (v) { mkDir = v; addTargetText(v); } continue; }
          if (a === "--suffix") { mkSuf = argsW[k + 1]?.text; k += 1; continue; }
          if (a.startsWith("--suffix=")) { mkSuf = a.slice(9); continue; }
          if (!a.startsWith("--")) {
            const pm = /^-[a-zA-Z]*p([\s\S]*)$/.exec(a);
            if (pm) {
              if (pm[1]) { mkDir = pm[1]; addTargetText(pm[1]); }
              else if (argsW[k + 1]) { mkDir = argsW[k + 1].text; addTarget(argsW[k + 1]); k += 1; }
              else why("mktemp -p without a directory");
            }
          }
          continue;
        }
        mkPos.push(aw);
      }
      for (const mp of mkPos) {
        addTarget(mp);
        if (mkSuf) addSuffixTarget(mp, mkSuf);
        if (mkDir) addTargetText(mkDir.replace(/[\\/]+$/, "") + "/" + mp.text + (mkSuf ?? ""));
      }
      if (mkPos.length === 0) {
        if (mkDir) addTargetText(mkDir.replace(/[\\/]+$/, "") + "/tmp.XXXXXX" + (mkSuf ?? ""));
        else if (mkSuf) addTargetText("tmpXXXXXX" + mkSuf);
      }
      addWrite();
    } else if (hasName("tar", "bsdtar", "gtar")) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      if (wantReadOnly) for (const src of positional) checkRead(src, true);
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
          } else if (ch === "g") {
            if (argsW[argPos]) addTarget(argsW[argPos]); else why("tar -g without a snapshot file");
            argPos += 1;
          } else if (ch === "T" || ch === "X") {
            checkRead(argsW[argPos++], true);
          } else if ("bsLVG".includes(ch)) {
            argPos += 1;
          }
        }
      }
      for (let k = startIdx; k < argsW.length; k++) {
        const aw = argsW[k];
        const a = aw.text;
        if (a === "--") break;
        if (!isFlag(aw)) continue;
        if (a.startsWith("--")) {
          const tarOptName = a.split("=", 1)[0];
          const tarHasEq = a.includes("=");
          const tarVal = tarHasEq ? a.slice(a.indexOf("=") + 1) : undefined;
          const tarPrefix = (full, minLen) => tarOptName.length >= minLen && full.startsWith(tarOptName);
          if (tarPrefix("--absolute-names", 5) || tarPrefix("--overwrite", 7) || tarPrefix("--unlink-first", 6) ||
              tarPrefix("--to-command", 6) || tarPrefix("--use-compress-program", 7) || tarPrefix("--checkpoint-action", 14) ||
              tarPrefix("--rsh-command", 6) || tarPrefix("--rmt-command", 6) || tarPrefix("--info-script", 7) ||
              tarPrefix("--new-volume-script", 7)) {
            why("tar option that writes through absolute paths or runs commands");
          } else if (tarPrefix("--index-file", 7) || tarPrefix("--listed-incremental", 7)) {
            if (tarHasEq) addTargetText(tarVal);
            else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why("tar " + a + " without a target");
          } else if (tarPrefix("--directory", 5)) {
            dirSet = true;
            if (tarHasEq) addTargetText(tarVal);
            else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why("tar --directory without a directory");
          } else if (tarPrefix("--files-from", 7) || tarPrefix("--exclude-from", 11)) {
            checkRead(tarHasEq ? valueWord(tarVal) : argsW[++k], true);
          } else if (tarPrefix("--file", 4)) {
            if (tarHasEq) archiveFile = valueWord(tarVal);
            else { archiveFile = argsW[k + 1]; k += 1; }
          } else if (tarPrefix("--create", 4) || tarPrefix("--append", 5) || tarPrefix("--update", 4)) {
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
          } else if (ch === "T" || ch === "X") {
            const rest = a.slice(j + 1);
            checkRead(rest ? valueWord(rest) : argsW[++k], true);
            break;
          } else if (ch === "f") {
            const restF = a.slice(j + 1);
            if (restF) archiveFile = valueWord(restF);
            else { archiveFile = argsW[k + 1]; k += 1; }
            break;
          } else if (ch === "g") {
            const restG = a.slice(j + 1);
            if (restG) addTargetText(restG);
            else if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; }
            else why("tar -g without a snapshot file");
            break;
          }
        }
      }
      if (creating) {
        if (archiveFile) addTarget(archiveFile);
      } else {
        if (archiveFile) checkRead(archiveFile, true);
        if (!dirSet) addTargetText(".");
        // 解包类除纯列目录（-t/--list 且无 -x）外一律每次问
        const optLike = (a, idx) => (a.startsWith("-") && !a.startsWith("--")) || (idx === 0 && startIdx === 1);
        const listing = args.some((a, idx) => a === "--list" || (optLike(a, idx) && /^-?[A-Za-z]+$/.test(a) && /t/.test(a.replace(/^-/, ""))))
          && !args.some((a, idx) => /^--(extract|get|delete|append|update|catenate|concatenate|diff|compare)$/.test(a) || (optLike(a, idx) && /^-?[A-Za-z]+$/.test(a) && /x/.test(a.replace(/^-/, ""))));
        if (!listing) why(lc + " extracts an archive: member paths (e.g. .git/hooks, package.json) are not visible on the command line");
      }
      addWrite();
    } else if (hasName("unzip", "7z", "7za", "7zz", "7zr")) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      if (wantReadOnly) for (const src of positional) checkRead(src, true);
      for (let k = 0; k < args.length; k++) {
        if (args[k] === "-d") { if (argsW[k + 1]) addTarget(argsW[k + 1]); else why(lc + " -d without a directory"); }
        else if (/^-d(.+)$/.test(args[k])) addTargetText(args[k].slice(2));
        else if (/^-o./.test(args[k])) addTargetText(args[k].slice(2));
        else if (!hasName("unzip") && /^-u[^!]*!(.+)$/i.test(args[k])) addTargetText(/^-u[^!]*!(.+)$/i.exec(args[k])[1]);
      }
      const unzipListOnly = () => {
        const flags = argsW.filter((x) => isFlag(x)).map((x) => x.text);
        return flags.length > 0 && flags.every((f) => /^-[lvtzZpcq]+$/.test(f)) && flags.some((f) => /[lvtzZpc]/.test(f));
      };
      const sevenCmd = (positional[0]?.text ?? "").toLowerCase();
      if (!hasName("unzip") && positional.length >= 2 && /^(a|u|d|rn)$/.test(sevenCmd)) {
        addTarget(positional[1]);
      } else if (hasName("unzip") ? !unzipListOnly() : !/^(l|t|h|i|b)$/.test(sevenCmd)) {
        why(lc + " extracts an archive: member paths (e.g. .git/hooks, package.json) are not visible on the command line");
      }
      addWrite();
    } else if (is(UNPACKERS) && !isBuiltinPosixExpand(head0, hw.raw, args)) {
      why(lc + " extracts an archive or decodes files: written paths are not visible on the command line");
      addWrite();
    } else if (hasName("ar")) {
      if (argsW.some(hasArgExpansion)) why("ar arguments use shell expansion");
      const op = (args[0] ?? "").replace(/^-/, "");
      if (/x/.test(op)) why("ar x extracts members: written paths are not visible on the command line");
      else if (/[rqdmsu]/.test(op)) { if (positional[1]) addTarget(positional[1]); else why("ar without an archive"); addWrite(); }
    } else if (is(DECOMPRESSORS)) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      if (args.some((a) => /^-[a-zA-Z0-9]*r/.test(a) || a === "--recursive")) why(lc + " -r works on a directory tree: written names are not visible on the command line");
      if (args.some((a) => /^-[a-zA-Z0-9]*[SN]/.test(a) || /^--(suffix|output-dir|name)/.test(a))) why(lc + " custom suffix / original name / output directory: written names are not visible on the command line");
      for (let k = 0; k < argsW.length; k++) {
        const a = args[k];
        if (a === "--") break;
        if (a === "-o" || a === "--output") { if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why(lc + " " + a + " without a target"); }
        else if (a.startsWith("--output=")) addTargetText(a.slice(9));
        else if (!a.startsWith("--") && /^-[a-zA-Z0-9]*o(.+)$/.test(a)) addTargetText(/^-[a-zA-Z0-9]*o(.+)$/.exec(a)[1]);
      }
      const toStdout = args.some((a) => /^-[a-zA-Z0-9]*c/.test(a) || a === "--stdout" || a === "--to-stdout");
      for (const pw of positional) {
        addTarget(pw);
        const out = String(pw.text).replace(/\.(t?gz|z|taz|t?zst|zstd|t?xz|t?lzma|tlz|t?bz2?|tbz2|lz4|t?lz|lzo|br)$/i, (m) => (/^\.t/i.test(m) && m.length > 3 ? ".tar" : ""));
        if (out !== pw.text && !toStdout) addTargetText(out);
      }
      addWrite();
    } else if (hasName("zip")) {
      if (argsW.some(hasArgExpansion)) why("zip arguments use shell expansion");
      for (let k = 0; k < argsW.length; k++) {
        if (args[k] === "--") break;
        if (args[k] === "-TT" || args[k] === "--unzip-command" || args[k].startsWith("--unzip-command=")) {
          why("zip -TT / --unzip-command runs an arbitrary command");
          if (!args[k].includes("=")) k += 1;
        } else if (args[k] === "-O" || args[k] === "--out" || args[k] === "--output-file" || args[k] === "-b" || args[k] === "--temp-path") {
          if (argsW[k + 1]) { addTarget(argsW[k + 1]); k += 1; } else why("zip " + args[k] + " without target");
          addWrite();
        } else if (args[k].startsWith("--out=")) { addTargetText(args[k].slice(6)); addWrite(); }
        else if (args[k].startsWith("--output-file=")) { addTargetText(args[k].slice(14)); addWrite(); }
        else if (args[k].startsWith("--temp-path=")) { addTargetText(args[k].slice(12)); addWrite(); }
      }
      const zPos = collectPosSkipping(/^(-[btxiPnsO]|-tt|-TT|--out|--output-file|--temp-path|--unzip-command)$/);
      if (zPos[0]) pushPositional([zPos[0]]);
    } else if (hasName("cd", "pushd", "popd", "chdir")) {
      if (argsW.some(hasArgExpansion)) why(lc + " arguments use shell expansion");
      // 改变之后各段的工作目录
      const dest = hasName("popd") ? undefined : positional[0];
      const destText = dest === undefined ? undefined : globTargetPrefix(dest);
      if (dest === undefined || destText === undefined || destText === "-") {
        cwds = [undefined];
        why(lc + " to a directory that cannot be determined");
      } else {
        const destAbs = plat === "win32" && isMsysDrive(destText) ? destText[1] + ":" + (destText.slice(2) || "\\") : destText;
        const followCd = ctx.followLinks ?? (plat === process.platform);
        const cdPhysical = args.some((a, k) => isFlag(argsW[k]) && !a.startsWith("--") && /^-[a-zA-Z]*P/.test(a));
        const hasDotDot = /(^|[\\/])\.\.($|[\\/])/.test(destAbs);
        const next = [];
        for (const d of cwds) {
          if (d === undefined) { next.push(undefined); continue; }
          next.push(PP.resolve(d, destAbs));
          if (followCd && (cdPhysical || hasDotDot)) {
            next.push(resolvePhysicalDir(d, destAbs, PP, ctx.tmpdir ?? os.tmpdir(), plat === "win32"));
          }
        }
        if (next.some((d) => d === undefined || isOutsideWorkspace(d, { ...ctx, cwd: d }))) why(lc + " to a directory outside the workspace");
        cwds = [...new Set([...cwds, ...next])]; // cd 可能失败：之前的目录也还可能是当前目录
      }
    } else if (hasName("rg", "ag", "fd", "fdfind", "bat", "batcat", "less", "more", "man")) {
      // [P0-1] 常见查验/分页工具均带有可执行外部命令或写文件的选项（rg --pre、fd -x/-X、bat/ag --pager、less -o/-O/+、more +、man -P/-H/-C 等）：
      // 不能整类跳过审批，必须按命令级危险选项与 -- 前参数展开 fail-closed 审计；无危险选项时仍允许正常读取工作区文件（如 rg foo package.json）。
      const ddIdx = argsW.findIndex((x) => x.text === "--");
      const beforeDD = ddIdx >= 0 ? argsW.slice(0, ddIdx) : argsW;
      const beforeTexts = beforeDD.map((x) => x.text);
      // less 和 man 接受长选项前缀。仅在 -- 之前匹配，普通文件名不参与选项判断。
      const dangerousPrefix = (a, options) => {
        if (!a.startsWith("--")) return false;
        const name = a.slice(2).split("=", 1)[0].toLowerCase();
        return name.length >= 2 && options.some((full) => full.startsWith(name));
      };
      const lessOptions = ["cmd", "log-file", "lesskey-file", "lesskey-src", "lesskey-content"];
      const manOptions = ["pager", "html", "preprocessor", "troff-device", "troff", "recode", "ditroff", "gxditview", "config-file", "encoding"];
      if (beforeDD.some((x) => hasArgExpansion(x) || expansionOf(x).includes("~"))) {
        why(lc + " options use shell expansion (may pass exec or write flags)");
      } else if (hasName("rg") && beforeTexts.some((a) => /^--pre(?:-glob)?(?:=|$)/.test(a))) {
        why("rg --pre runs an arbitrary command");
      } else if (hasName("ag") && beforeTexts.some((a) => /^--pager(?:=|$)/.test(a))) {
        why("ag --pager runs an arbitrary command");
      } else if (hasName("fd", "fdfind") && beforeTexts.some((a) => /^(?:-[a-zA-Z]*[xX]|--exec(?:-batch)?(?:=|$))/.test(a))) {
        why(lc + " -x/-X/--exec runs an arbitrary command");
      } else if (hasName("bat", "batcat") && (beforeTexts.some((a) => /^--pager(?:=|$)/.test(a)) || positional.some((p) => p.text === "cache"))) {
        why(lc + " --pager or cache runs an arbitrary command or writes cache");
      } else if (hasName("less") && beforeTexts.some((a) => /^(?:-[a-zA-Z]*[oOk]|\+)/.test(a) || dangerousPrefix(a, lessOptions))) {
        why("less -o/-O/-k/+/--cmd/--lesskey writes files or runs an arbitrary command");
      } else if (hasName("more") && beforeTexts.some((a) => /^\+/.test(a))) {
        why("more + runs an arbitrary command");
      } else if (hasName("man") && beforeTexts.some((a) => /^-[a-zA-Z]*[PHpRTCXtZ]/.test(a) || dangerousPrefix(a, manOptions))) {
        why("man --pager/-P/-H/-X/-C runs an arbitrary command");
      }
    } else if (hasName("sqlite3", "duckdb", "psql", "mysql", "mariadb")) {
      // [P0-3] 数据库 CLI 专用分支：解析点命令（.shell/.output/.backup/.save/.once/.load）、元命令（\!/\o/\copy/system/source）、
      // 引号感知的 SQL 词法剥离（跳过 '...'/"..."/`...`/$tag$...$tag$、剥离 -- 与 /*...*/ 与 MySQL # 注释、展开 MySQL/MariaDB /*! / /*M! 可执行注释）及 stdin/文件脚本输入。
      const onlyInfo = args.length > 0 && args.every((a) => /^(--?version|-V|--help|-h)$/.test(a));
      if (!onlyInfo) {
        if (segHasStdin) {
          why(lc + " reads commands from stdin (written paths or shell escapes are not visible on the command line)");
          addWrite();
        }
        const dialect = names.find((n) => /^(?:sqlite3|duckdb|psql|mysql|mariadb)$/.test(n));
        const isEmbeddedDb = dialect === "sqlite3" || dialect === "duckdb";
        const sqlOption = isEmbeddedDb ? /^(?:-[cs](.*)|--(?:command|sql)(?:=(.*))?)$/s : /^(?:-[ce](.*)|--(?:command|execute)(?:=(.*))?)$/s;
        const dbPos = [];
        let dbDD = false;
        for (let k = 0; k < argsW.length; k++) {
          const aw = argsW[k];
          const t = aw.text;
          if (!dbDD && t === "--") { dbDD = true; continue; }
          if (hasArgExpansion(aw) || globTargetPrefix(aw) === undefined) {
            addTarget(aw);
            addWrite();
          }
          if (!dbDD && isFlag(aw)) {
            if (isEmbeddedDb) {
              if (/^--?(?:cmd|init|file|archive|A)(?:=|$)/.test(t) || /^-f(?:.*)?$/.test(t)) {
                why(lc + " " + t.split("=")[0] + " runs arbitrary dot-commands, archives, or scripts");
                addWrite();
                if (!t.includes("=") && /^--?(?:cmd|init|file|f)$/.test(t) && argsW[k + 1]) k += 1;
                continue;
              }
              if (!t.includes("=") && /^-(?:separator|newline|nullvalue|vfs|storage-version|max-temp-directory-size)$/.test(t)) {
                k += 1;
                continue;
              }
            } else {
              if (/^(?:--file|--init-command|--defaults-file|--defaults-extra-file|--pager)(?:=|$)/.test(t) || /^-f(?:.*)?$/.test(t)) {
                why(lc + " " + t.split("=")[0] + " executes commands, runs pager, or loads config from a file");
                addWrite();
                if (!t.includes("=") && /^(?:-f|--file|--init-command|--defaults-file|--defaults-extra-file|--pager)$/.test(t) && argsW[k + 1]) k += 1;
                continue;
              }
              if (/^(?:--output|--log-file|--tee)(?:=|$)/.test(t) || /^-[oL](?:.*)?$/.test(t)) {
                let outW;
                if (t.includes("=")) outW = valueWord(t.slice(t.indexOf("=") + 1));
                else if (/^-[oL](.+)$/.test(t)) outW = valueWord(t.slice(2));
                else {
                  outW = argsW[k + 1];
                  if (argsW[k + 1]) k += 1;
                }
                if (outW) addTarget(outW); else why(lc + " " + t + " without a target");
                addWrite();
                continue;
              }
              if (!t.includes("=") && /^(?:-[hUpPdDu]|--host|--port|--user|--username|--dbname|--database|--password|--set|-v|--variable)$/.test(t)) {
                k += 1;
                continue;
              }
            }
            // -cSQL / -eSQL 的 SQL 本身可以包含等号。仅剥离选项前缀，保留完整语句。
            const match = sqlOption.exec(t);
            let sql = match ? (match[1] || match[2]) : t;
            if (sql === undefined) {
              const value = argsW[++k];
              if (!value) { why(lc + " " + t + " without a statement"); addWrite(); continue; }
              if (hasArgExpansion(value) || globTargetPrefix(value) === undefined) { addTarget(value); addWrite(); }
              sql = value.text;
            }
            if (needsSqlApproval(sql, dialect)) {
              why(lc + " option may execute commands or write files");
              addWrite();
            }
            continue;
          }
          dbPos.push(aw);
        }
        if (isEmbeddedDb) {
          if (dbPos[0] && dbPos[0].text !== ":memory:") {
            addTarget(dbPos[0]);
            addWrite();
          }
          for (const stmtW of dbPos.slice(1)) {
            if (needsSqlApproval(stmtW.text, dialect)) {
              why(lc + " dot-command or SQL statement can execute shell programs or write files");
              addWrite();
            }
          }
        } else {
          for (const pw of dbPos) {
            if (needsSqlApproval(pw.text, dialect)) {
              why(lc + " command can execute shell programs or write files");
              addWrite();
            }
            const validDirs = cwds.filter((d) => d !== undefined);
            if (validDirs.length > 0 && execWriteTarget(pw, validDirs, ctx, plat) !== undefined) {
              addTarget(pw);
              addWrite();
            }
          }
        }
      }
    } else if (
      !is(READONLY_HEADS) && !is(READONLY_EXTERNAL) && !is(ALWAYS_DANGEROUS) && !is(SHELLS) &&
      !is(WRAPPERS) && !is(EVALS) && !is(KEYWORDS) && !is(ASSIGNING_BUILTINS) &&
      !names.some((n) => INTERPRETER_RE.test(n)) &&
      !hasName("git", "git-lfs", "npm", "pnpm", "yarn", "bun", "make", "gmake", "mingw32-make", "nmake", "cmake", "cargo", "go", "dotnet", "nuget", "twine", "poetry", "uv", "flit", "hatch", "gem", "gh", "csplit", "pdm", "pipenv", "bundle", "bundler", "mise") &&
      !/^\.[.\s]*$/.test(head0)
    ) {
      // [H-03 / P0-2] 未建模外部命令的通用写目标与敏感路径防御（覆盖 gcc/clang/rustc/javac/openssl/iconv/ffmpeg/magick/esbuild/自定义工具）：
      // (1) 显式输出选项（-o/--output/--outfile/-f/-d/-out/-keyout//OUT:///Fe: 等）一律按写目标审计（含变量展开 → opaqueWrites）；
      // (2) 已知写出工具族（编译器/密钥/转换/打包等）标记写特征并对其所有含展开参数或未知 cd 后的目标 fail-closed；
      // (3) 任意未建模外部命令的任一实参、选项或选项值只要含不可判定展开（$/brace/~/ANSI-C/中间通配/命令替换），一律记为不透明写目标（opaqueWrites）；
      //     若命中工作区内敏感代码/配置路径，立即作为写目标触发每次审批；命中工作区外路径时记入 writeTargets，防 Route B 记忆绕过。
      const sliceArg = (aw, prefixLen) => {
        const prefix = aw.text.slice(0, prefixLen);
        const rawBare = aw.bare ?? "";
        let nextBare;
        if (rawBare.startsWith(prefix)) nextBare = rawBare.slice(prefixLen);
        else if (prefixLen > 0) {
          const sep = aw.text[prefixLen - 1];
          const idx = (sep === "=" || sep === ":") ? rawBare.indexOf(sep) : -1;
          nextBare = idx >= 0 ? rawBare.slice(idx + 1) : rawBare;
        } else nextBare = rawBare;
        return { text: aw.text.slice(prefixLen), bare: nextBare, dollar: Boolean(aw.dollar), quoted: Boolean(aw.quoted), ansiEscape: Boolean(aw.ansiEscape) };
      };
      const isPlainUrl = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
      const isOutsideCand = (cw) => {
        const pfx = globTargetPrefix(cw);
        if (pfx === undefined || pfx === "" || isPlainUrl(pfx)) return false;
        return outsideFor(pfx, cwds);
      };
      const hitsSensitiveCand = (cw) => {
        const pfx = globTargetPrefix(cw);
        if (pfx === undefined) return false;
        const validDirs = cwds.filter((d) => d !== undefined);
        if (validDirs.length === 0) return false;
        return execWriteTarget(cw, validDirs, ctx, plat) !== undefined;
      };
      let sawExplicitOut = false;
      let extDD = false;
      if (isKnownWriter && !onlyInfo) {
        addWrite();
        if (cwds.some((d) => d === undefined)) addTargetText("$UNKNOWN_CWD");
      }
      for (let k = 0; k < argsW.length; k++) {
        const aw = argsW[k];
        const t = aw.text;
        if (!extDD && t === "--") { extDD = true; continue; }
        // (a) 显式分拆输出选项（-o PATH / --output PATH / -out PATH / -keyout PATH / -f PATH / -d DIR …）
        if (!extDD && isFlag(aw) && EXTERNAL_OUT_SPLIT.test(t)) {
          if (argsW[k + 1]) {
            const val = argsW[k + 1];
            addTarget(val);
            addWrite();
            sawExplicitOut = true;
            k += 1;
            continue;
          }
          if (isKnownWriter) { why(lc + " " + t + " without a target"); addWrite(); }
          continue;
        }
        // (b) 显式等号输出选项（--output=PATH / --outfile=PATH / of=PATH …）与 MSVC /OUT:PATH /Fe:PATH /Fo:PATH
        if (!extDD) {
          const eqM = EXTERNAL_OUT_EQ.exec(t);
          if (eqM) {
            addTarget(sliceArg(aw, t.indexOf("=") + 1));
            addWrite();
            sawExplicitOut = true;
            continue;
          }
          const msvcM = EXTERNAL_MSVC_OUT.exec(t);
          if (msvcM) {
            const idx = t.length - msvcM[1].length;
            addTarget(sliceArg(aw, idx));
            addWrite();
            sawExplicitOut = true;
            continue;
          }
          if (/^-o.+/s.test(t)) {
            const value = sliceArg(aw, /^-o[:=]/.test(t) ? 3 : 2);
            if (value.text) addTarget(value);
            else why(lc + " -o without a target");
            addWrite();
            sawExplicitOut = true;
            continue;
          }
          if (!onlyInfo && isFlag(aw) && (hasArgExpansion(aw) || globTargetPrefix(aw) === undefined)) {
            addTarget(aw);
            addWrite();
            continue;
          }
        }
        // (c) 通用实参/选项值候选提取：整词、= 后值、非盘符/非 URL 的 : 后值、以及 -f/-d/-O/-w 紧贴值
        const cands = [];
        if (extDD || !isFlag(aw)) cands.push(aw);
        else {
          const eqIdx = t.indexOf("=");
          if (eqIdx > 0 && eqIdx < t.length - 1) cands.push(sliceArg(aw, eqIdx + 1));
          if (/^-[fdw](.+)$/.test(t)) cands.push(sliceArg(aw, 2));
          else if (/^-O(.+)$/.test(t) && !/^(?:[0-3sgz]|fast)$/i.test(t.slice(2))) cands.push(sliceArg(aw, 2));
        }
        if (t.includes(":") && !isPlainUrl(t) && !/^[A-Za-z]:[\\/][^:]*$/.test(t)) {
          const colonIdx = t.lastIndexOf(":");
          if (colonIdx >= 0 && colonIdx < t.length - 1) cands.push(sliceArg(aw, colonIdx + 1));
        }
        if (/^-W[lpa],/.test(t)) {
          let offset = 4;
          for (const part of t.slice(4).split(",")) {
            if (part) {
              cands.push(sliceArg(aw, offset));
              const peq = part.indexOf("=");
              if (peq > 0 && peq < part.length - 1) cands.push(sliceArg(aw, offset + peq + 1));
            }
            offset += part.length + 1;
          }
        }
        for (const cand of cands) {
          if (cand.text === "") continue;
          const hasExp = hasArgExpansion(cand) || expansionOf(cand).length > 0;
          const pfx = globTargetPrefix(cand);
          if (!onlyInfo && (hasArgExpansion(cand) || pfx === undefined || (isKnownWriter && hasExp))) {
            addTarget(cand);
            addWrite();
            continue;
          }
          if (hitsSensitiveCand(cand)) {
            addTarget(cand);
            addWrite();
            continue;
          }
          if (isOutsideCand(cand)) {
            addTarget(cand);
          }
        }
      }
      // 编译器/链接器未指定 -o 且非纯编译/预处理（-c/-S/-E/-fsyntax-only/-M*）时，Windows 默认写出可执行文件 a.exe
      if (isKnownWriter && !onlyInfo && !sawExplicitOut && names.some((n) => EXTERNAL_COMPILER_NO_OUT_RE.test(n))) {
        const compileOnly = !names.some(n => /(?:^|-)rustc(?:-|$)/.test(n)) &&
          args.some(a => /^(?:-[cSE]|-MM?|-fsyntax-only)$/.test(a) || /^\/(?:c|E|P|Zs)$/i.test(a));
        if (!compileOnly && positional.length > 0 && plat === "win32") {
          addTargetText("a.exe");
          addWrite();
        }
      }
    }
  }
  flushWrite();
  // 非引号 heredoc 正文同样会求值参数赋值、数组下标与切片算术（如 `: <<EOF` 里的 `${CDPATH:=.git}`）。
  for (const span of heredocSpans) {
    if (!span.quoted) scanParamExpansion(String(command).slice(span.start, span.bodyEnd ?? span.end), true);
  }
  if (funcDef) why("defines a function");
  const outside = [];
  const execHits = [];
  // [sandbox] 写目标在命令行上定不下来（$ / ~ / 花括号展开、目录段通配、cd 到定不下来的目录之后）：沙箱模式下按「可能是敏感路径」每次问
  const opaqueWrites = [];
  const followWrites = ctx.followLinks ?? (plat === process.platform);
  const wsAbsForWrite = ctx.workspace === undefined ? undefined : PP.resolve(ctx.workspace);
  const realWsForWrite = wsAbsForWrite !== undefined && followWrites ? realpathLoose(wsAbsForWrite, PP) : undefined;
  const insideWsRoot = (root, p) => {
    if (root === undefined || p === undefined) return false;
    const rel = PP.relative(root, p);
    return rel === "" || (!rel.startsWith("..") && !PP.isAbsolute(rel));
  };
  const physicallyInsideWs = (text, d) => {
    if (!followWrites || wsAbsForWrite === undefined || d === undefined) return false;
    const win = plat === "win32";
    let t = text;
    if (win && isMsysDrive(t)) t = t[1].toUpperCase() + ":" + (t.slice(2) || "\\");
    if (win && (isUncLike(t) || WIN_DEVICE.test(PP.basename(t)))) return false;
    if (win && isUncLike(d) && !isUncLike(ctx.workspace)) return false;
    if (win && (t === "/tmp" || t.startsWith("/tmp/"))) t = PP.join(ctx.tmpdir ?? os.tmpdir(), t.slice(4) || ".");
    const abs = PP.resolve(d, t);
    if (isUncLike(abs)) return false;
    const realAbs = realpathLoose(abs, PP);
    if (realAbs === undefined) return false;
    return insideWsRoot(realWsForWrite ?? wsAbsForWrite, realAbs) || insideWsRoot(wsAbsForWrite, realAbs);
  };
  for (const { w: tw, cwds: dirs } of writeTargets) {
    const text = globTargetPrefix(tw);
    if (text === undefined || dirs.some((d) => d === undefined)) opaqueWrites.push(tw.text);
    if (text === undefined || outsideFor(text, dirs)) outside.push(tw.text);
    // cd 后的候选目录集：对词法或物理（如 Windows 8.3 短路径、外部符号链接回指）落在工作区内的候选目录都须检查敏感路径
    const insideDirs = text === undefined ? [] : dirs.filter((d) => d !== undefined && (!outsideFor(text, [d]) || physicallyInsideWs(text, d)));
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
  if (!outsideRead) outsideRead = pendingGlobs.some(g => globHitsOutside(g.cw, g.text, g.dirs));
  const cacheable = reasons.length === 0 && !unrememberableOutput && !outsideRead;
  readOnly = wantReadOnly && readOnly && cacheable && heads.size > 0 && subHeads.size === 0 && !features.has(">") && !features.has("&");
  // 记忆规则里的 > / & 绑定到命令头（>@echo、&@sleep）；| 仍是独立特征
  const headList = [...heads].sort();
  const allHeads = [...new Set([...headSeq, ...heads])].sort(); // 含按子命令记忆的 git 段的命令头（> / & 仍绑定到原样命令名）
  const bound = new Set();
  if (features.has(">")) for (const h of writeHeads.has("*") ? allHeads : [...writeHeads]) bound.add(">@" + h);
  if (features.has(">") && writeHeads.size === 0) for (const h of allHeads) bound.add(">@" + h); // 拿不准归属 → 全部命令头
  if (features.has("&")) for (const h of bgHeads.size === 0 || bgHeads.has("*") ? allHeads : [...bgHeads]) bound.add("&@" + h); // 拿不准 → 全部命令头
  return { key, heads: headList, subcommands: [...subHeads].sort(), features: [...features].sort(), boundFeatures: [...bound].sort(),
    redirections: [...redirections].sort(), fileWrites: [...fileWrites].sort(), cacheable, readOnly, readsOutside: outsideRead, reasons, execHits: [...new Set(execHits)], opaqueWrites };
}

// ── 会话级审批记忆 ─────────────────────────────────────────────────────────────────────────
const MAX_SESSIONS = 256;
const MAX_RULES_PER_SESSION = 256;

export class SessionApprovals {
  constructor() {
    this.byObject = new WeakMap();
    this.byId = new Map();
  }
  rulesOf(session, create, mode = "") {
    if (session === null || typeof session !== "object") return undefined;
    const scope = typeof mode === "string" && mode !== "" ? "\0" + mode : "";
    const id = typeof session.id === "string" ? session.id : (session.header && typeof session.header.id === "string" ? session.header.id : undefined);
    if (id !== undefined) {
      const fullId = id + scope;
      let set = this.byId.get(fullId);
      if (!set && create) {
        if (this.byId.size >= MAX_SESSIONS) this.byId.delete(this.byId.keys().next().value);
        set = new Set();
        this.byId.set(fullId, set);
      }
      return set;
    }
    let byMode = this.byObject.get(session);
    if (!byMode) {
      if (!create) return undefined;
      byMode = new Map();
      this.byObject.set(session, byMode);
    }
    let set = byMode.get(scope);
    if (!set && create) { set = new Set(); byMode.set(scope, set); }
    return set;
  }
  has(session, key, mode = "") {
    const set = this.rulesOf(session, false, mode);
    return set !== undefined && set.has(key);
  }
  add(session, key, mode = "") {
    const set = this.rulesOf(session, true, mode);
    if (set === undefined) return false;
    if (set.size >= MAX_RULES_PER_SESSION) set.delete(set.values().next().value);
    set.delete(key); // 重新批准的规则挪到末尾，淘汰时最后才轮到
    set.add(key);
    return true;
  }
  /** 一组规则是否全部批准过（空组 → false，失败即关闭）。 */
  hasAll(session, keys, mode = "") {
    const set = this.rulesOf(session, false, mode);
    return set !== undefined && keys.length > 0 && keys.every((k) => set.has(k));
  }
  addAll(session, keys, mode = "") {
    let ok = keys.length > 0;
    for (const k of keys) ok = this.add(session, k, mode) && ok;
    return ok;
  }
}

/** 分开记忆命令、特征、重定向与文件写入。相同命令换目标或操作符时重新确认。 */
export function approvalRules(cls) {
  return [
    ...cls.heads.map((h) => "cmd:" + h),
    ...(cls.subcommands ?? []).map((s) => "sub:" + s),
    ...cls.features.filter((f) => f === "|").map((f) => "feat:" + f),
    ...(cls.boundFeatures ?? []).map((f) => "feat:" + f),
    ...(cls.redirections ?? []).map((r) => "redir:" + r),
    ...(cls.fileWrites ?? []).map((r) => "write:" + r),
  ];
}

const FEATURE_TEXT = { "|": "| (pipes)", ">": "> (writing files inside the workspace)", "&": "& (background jobs)" };

// ── DSH 沙箱路线 A：confine 包裹执行，仅对 (a) 工作区内敏感代码/配置写与 (b) 不可撤回推送/发布每次问；不可用则退回分类器 ──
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

/** fl-bash 1.1.8+ 内置只读 POSIX expand（不写文件）；仅裸调用且不含 Windows CAB 参数时豁免 UNPACKERS。 */
function isBuiltinPosixExpand(head0, raw, args) {
  if (head0 !== "expand" || /[\\/]|\.exe$/i.test(String(raw ?? head0))) return false;
  let dd = false;
  for (const a of args) {
    if (!dd && a === "--") { dd = true; continue; }
    if (!dd && a.startsWith("-") && a !== "-") {
      if (!/^(-[it]+|-t\d+(?:,\d+)*|--(?:initial|tabs(?:=[\d,\s]+)?|help|version))$/.test(a)) return false;
      continue;
    }
    if (/\.cab$/i.test(a) || /^\/[a-zA-Z](?:$|:)/.test(a)) return false;
  }
  return true;
}

// 有些服务只接收信号却不响应。取消后不再等服务返回，也要接住迟到的拒绝。
async function prepare(signal, start) {
  if (!signal) return start();
  signal.throwIfAborted();
  let abort;
  try {
    const value = await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      Promise.resolve(start()).then(resolve, reject);
    });
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// 单次沙箱升级审批（与 dsh-sandbox approveEscalation 同义，只认 allowed-once 且不记忆；若同时命中敏感/不透明原因则合并进同一张卡，避免连弹两窗）
export async function approveEscalation(approval, exec, { requestedMode, justification, effectiveMode, command, reasons = [] }) {
  if (requestedMode === effectiveMode) return effectiveMode;
  if (!(WIDER_MODES[effectiveMode] ?? []).includes(requestedMode)) {
    throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" is not strictly wider than this call's current \"" + effectiveMode + "\" mode");
  }
  if (approval === undefined || typeof approval.request !== "function") throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" requires approval, but no approval service is composed");
  if (!exec || exec.agent === undefined) throw new Error("fl_bash: sandbox escalation to \"" + requestedMode + "\" requires approval, but the call has no agent to route it through");
  const extraReasons = Array.isArray(reasons) ? reasons.filter(Boolean) : [];
  const detail = extraReasons.length > 0
    ? "escalate sandbox to " + requestedMode + ": " + justification + ". fl_bash runs " +
      (requestedMode === "danger-full-access" ? "outside" : "inside") +
      " the DSH sandbox (session mode: " + effectiveMode + ", this call escalated to " + requestedMode +
      "), and this command is confirmed every time: " + extraReasons.join("; ") + "."
    : "escalate sandbox to " + requestedMode + ": " + justification;
  let outcome;
  try {
    outcome = await prepare(exec.signal, () => approval.request({
      agent: exec.agent,
      toolName: TOOL_NAME,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      ...approvalText({ kind: "escalation", command, detail, reasons: extraReasons, requestedMode, standingMode: effectiveMode, justification }),
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    }));
  } catch (error) {
    exec.signal?.throwIfAborted();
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

// ── 发布类命令：沙箱与回退路线共用，每次都问且不进记忆（npm 按子命令唯一前缀匹配） ──
const NPM_COMMANDS = ["access", "adduser", "audit", "bugs", "cache", "ci", "completion", "config", "dedupe", "deprecate", "diff", "dist-tag", "docs", "doctor", "edit", "exec", "explain", "explore", "find-dupes", "fund", "get", "help", "help-search", "hook", "init", "install", "install-ci-test", "install-test", "link", "ll", "login", "logout", "ls", "org", "outdated", "owner", "pack", "ping", "pkg", "prefix", "profile", "prune", "publish", "query", "rebuild", "repo", "restart", "root", "run-script", "sbom", "search", "set", "shrinkwrap", "star", "stars", "start", "stop", "team", "test", "token", "uninstall", "unpublish", "unstar", "update", "version", "view", "whoami"];
const NPM_ALIASES = { author: "owner", home: "docs", issues: "bugs", info: "view", show: "view", find: "search", add: "install", unlink: "uninstall", remove: "uninstall", rm: "uninstall", r: "uninstall", un: "uninstall", rb: "rebuild", list: "ls", ln: "link", create: "init", i: "install", it: "install-test", cit: "install-ci-test", up: "update", c: "config", s: "search", se: "search", tst: "test", t: "test", ddp: "dedupe", v: "view", run: "run-script", "clean-install": "ci", "clean-install-test": "install-ci-test", x: "exec", why: "explain", la: "ll", verison: "version", ic: "ci", innit: "init", in: "install", ins: "install", inst: "install", insta: "install", instal: "install", isnt: "install", isnta: "install", isntal: "install", isntall: "install", "install-clean": "ci", "isntall-clean": "ci", hlep: "help", "dist-tags": "dist-tag", upgrade: "update", udpate: "update", rum: "run-script", sit: "install-ci-test", urn: "run-script", ogr: "org", "add-user": "adduser" };
const NPM_RISKY = ["publish", "unpublish", "owner", "access", "dist-tag", "deprecate", "undeprecate", "set-script"];
// npm 带值的全局选项（--registry URL、-w pkg …）：值不是子命令
const isNpmConfig = (name) => name.length > 0 && "config".startsWith(name.toLowerCase());
const NPM_VAL_OPTS = /^(--registry|--workspace|-w|--prefix|-C|--otp|--tag|--access|--userconfig|--globalconfig|--cache|--loglevel|--scope|--auth-type|--include|--omit|--before|--location|-L)$/;
const PUBLISH_TOOLS = new Set(["npm", "pnpm", "yarn", "bun", "cargo", "twine", "poetry", "uv", "flit", "hatch", "gem", "gh", "dotnet", "nuget"]);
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
  const hasBrace = (x) => x !== undefined && BRACE_EXP_RE.test(x.bare !== undefined ? x.bare : x.text);
  const expanded = (x) => x !== undefined && (x.dollar || x.ansiEscape || /[$`]/.test(x.text) || hasBrace(x));
  const optValExp = (x) => x !== undefined && (expanded(x) || (x.bare !== undefined && (/[*?[]/.test(x.bare) || /[@!+*?]\(/.test(x.bare))));
  const exact = (set) => nonOpt.find((x) => set.includes(x.text.toLowerCase()));
  if (has("npm")) {
    // 跳过带值全局选项，直到找到真实子命令；未知无 = 长选项后的词也纳入候选，不设 2 个上限防被多选项顶出
    const cands = [];
    let optRisk = false;
    for (let k = 0; k < ws.length; k++) {
      const x = ws[k];
      if (x.text === "--") { if (ws[k + 1]) cands.push(ws[k + 1]); break; }
      if (x.text.startsWith("-")) {
        if (expanded(x)) { optRisk = true; break; }
        if (!x.text.includes("=") && (NPM_VAL_OPTS.test(x.text) || /^--[a-z]/.test(x.text)) && ws[k + 1] && !ws[k + 1].text.startsWith("-")) {
          if (optValExp(ws[k + 1])) { optRisk = true; break; }
          if (!NPM_VAL_OPTS.test(x.text)) cands.push(ws[k + 1]);
          k += 1;
        }
        continue;
      }
      cands.push(x);
      break;
    }
    if (optRisk) out.push("package-manager option uses shell expansion (could be publish)");
    for (const c of cands) {
      if (expanded(c)) { out.push("package-manager subcommand comes from shell expansion (could be publish)"); continue; }
      const sub = npmRiskySub(c.text);
      if (sub === "publish" || sub === "unpublish") out.push("publishes (or unpublishes) a package to a registry");
      else if (sub !== undefined) out.push("npm " + sub + " changes a published package (owners, access, tags or deprecation)");
      else if (NPM_ALIASES[c.text.toLowerCase()] === undefined && "pkg".startsWith(c.text.toLowerCase()) && c.text.length >= 2) {
        // npm pkg set|delete scripts.* / bin.*（跳过 -w foo 等带值选项，兼容 [scripts].postinstall 括号路径）
        const rest = [];
        let pkgOptRisk = false;
        for (let m = ws.indexOf(c) + 1; m < ws.length; m++) {
          const w = ws[m];
          if (w.text === "--") { rest.push(...ws.slice(m + 1)); break; }
          if (w.text.startsWith("-")) {
            if (expanded(w)) { pkgOptRisk = true; break; }
            if (!w.text.includes("=") && (NPM_VAL_OPTS.test(w.text) || /^--(cwd|dir|filter)$/.test(w.text))) {
              if (optValExp(ws[m + 1])) { pkgOptRisk = true; break; }
              m += 1;
            }
            continue;
          }
          rest.push(w);
        }
        if (pkgOptRisk || expanded(rest[0])) out.push("npm pkg option or subcommand uses shell expansion (could change package.json scripts / bin)");
        else if (rest[0] && /^(set|delete)$/i.test(rest[0].text) && rest.slice(1).some((x) => expanded(x) || /^["'\[]*(scripts|bin)(?:["'\]]*[.\[\]=]|["'\]]*$)/i.test(x.text))) out.push("npm pkg " + rest[0].text.toLowerCase() + " changes package.json scripts / bin");
      }
    }
    if (nonOpt.some((x) => /^(un)?publish$/i.test(x.text))) out.push("publishes (or unpublishes) a package to a registry");
  } else if (has("pnpm") || has("yarn") || has("bun")) {
    const tool = has("pnpm") ? "pnpm" : has("yarn") ? "yarn" : "bun";
    const hit = exact(["publish", "unpublish", "owner", "access", "dist-tag", "deprecate", "undeprecate"]);
    if (hit) out.push(/publish$/i.test(hit.text) ? "publishes (or unpublishes) a package to a registry" : tool + " " + hit.text.toLowerCase() + " changes a published package (owners, access, tags or deprecation)");
    else if (tool === "yarn" && nonOpt.some((x, i) => x.text === "npm" && nonOpt[i + 1] && /^tag$/i.test(nonOpt[i + 1].text))) out.push("yarn npm tag changes a published package's tags");
    // pnpm pkg / bun pm pkg set|delete scripts.* / bin.*（跳过 -C / -w / --cwd / --dir / --filter 等带值选项）
    {
      const pkgArgs = [];
      let optRisk = false;
      for (let m = 0; m < ws.length; m++) {
        const w = ws[m];
        if (w.text === "--") { pkgArgs.push(...ws.slice(m + 1)); break; }
        if (w.text.startsWith("-")) {
          if (pkgArgs.length === 0 && expanded(w)) { optRisk = true; break; }
          if (!w.text.includes("=") && (NPM_VAL_OPTS.test(w.text) || /^--(cwd|dir|filter|project-folder|config)$/.test(w.text))) {
            if (pkgArgs.length === 0 && optValExp(ws[m + 1])) { optRisk = true; break; }
            m += 1;
          }
          continue;
        }
        pkgArgs.push(w);
      }
      if (optRisk) out.push("package-manager option uses shell expansion (could be publish)");
      const pi = pkgArgs.findIndex((x) => /^pkg$/i.test(x.text));
      const op = pi >= 0 ? pkgArgs[pi + 1] : undefined;
      if (op && /^(set|delete)$/i.test(op.text) && pkgArgs.slice(pi + 2).some((x) => expanded(x) || /^["'\[]*(scripts|bin)(?:["'\]]*[.\[\]=]|["'\]]*$)/i.test(x.text))) out.push(tool + " pkg " + op.text.toLowerCase() + " changes package.json scripts / bin");
      else if (pi >= 0 && expanded(op)) out.push(tool + " pkg subcommand uses shell expansion (could change package.json scripts / bin)");
      if (expanded(nonOpt[0]) || expanded(pkgArgs[0]) || (tool === "yarn" && /^npm$/i.test(pkgArgs[0]?.text ?? "") && expanded(pkgArgs[1])) || (tool === "bun" && /^pm$/i.test(pkgArgs[0]?.text ?? "") && expanded(pkgArgs[1]))) {
        out.push("package-manager subcommand comes from shell expansion (could be publish)");
      }
    }
  } else if (has("cargo")) {
    const ddIdx = ws.findIndex((x) => x.text === "--");
    const preDD = ddIdx >= 0 ? ws.slice(0, ddIdx) : ws;
    const hit = exact(["publish", "yank", "owner"]);
    if (hit) out.push("cargo " + hit.text.toLowerCase() + " changes a crate on the registry (irreversible)");
    else if (preDD.some(expanded)) out.push("cargo subcommand comes from shell expansion (could be publish)");
  } else if (has("twine")) {
    if (exact(["upload", "register"])) out.push("twine upload publishes a package to a registry");
    else if (nonOpt.some(expanded)) out.push("twine subcommand comes from shell expansion (could be upload)");
  } else if (has("poetry") || has("uv") || has("flit") || has("hatch")) {
    if (exact(["publish"])) out.push("publishes a package to a registry");
    else if (nonOpt.some(expanded)) out.push("package-manager subcommand comes from shell expansion (could be publish)");
  } else if (has("gem")) {
    const hit = exact(["push", "yank", "owner"]);
    if (hit) out.push("gem " + hit.text.toLowerCase() + " changes a gem on the registry (irreversible)");
    else if (nonOpt.some(expanded)) out.push("gem subcommand comes from shell expansion (could be push)");
  } else if (has("dotnet")) {
    const ddIdx = ws.findIndex((x) => x.text === "--");
    const preDD = ddIdx >= 0 ? ws.slice(0, ddIdx) : ws;
    const ni = nonOpt.findIndex((x) => /^nuget$/i.test(x.text));
    if (ni >= 0 && nonOpt.slice(ni + 1).some((x) => /^(push|delete)$/i.test(x.text) || expanded(x))) out.push("publishes (or deletes) a NuGet package to a registry");
    else if (preDD.some(expanded)) out.push("dotnet subcommand comes from shell expansion (could publish a NuGet package)");
  } else if (has("nuget")) {
    if (exact(["push", "delete"]) || nonOpt.some(expanded)) out.push("publishes (or deletes) a NuGet package to a registry");
  } else if (has("gh")) {
    // 跳过 -R owner/repo 等带值选项定位真实 gh 一级子命令；跳过的值同样校验展开（防 -R {o/r,release} 移位）
    const ghNonOpt = [];
    let ghOptRisk = false;
    for (let k = 0; k < ws.length; k++) {
      const x = ws[k];
      if (x.text === "--") { ghNonOpt.push(...ws.slice(k + 1)); break; }
      if (x.text.startsWith("-")) {
        if (expanded(x)) { ghOptRisk = true; break; }
        if (!x.text.includes("=") && /^(-R|--repo|--hostname)$/.test(x.text)) {
          if (optValExp(ws[k + 1])) { ghOptRisk = true; break; }
          k += 1;
        }
        continue;
      }
      ghNonOpt.push(x);
    }
    const ri = ghNonOpt.findIndex((x) => /^release$/i.test(x.text));
    if (ghOptRisk) out.push("gh subcommand comes from shell expansion (could create a release)");
    else if (ri >= 0) {
      const sub = ghNonOpt[ri + 1];
      if (sub === undefined || expanded(sub)) out.push("gh release subcommand cannot be determined (could create / delete a release)");
      else if (/^(create|new|upload|delete|delete-asset|edit)$/i.test(sub.text)) out.push("gh release " + sub.text.toLowerCase() + " publishes or changes a GitHub release");
    } else if (expanded(ghNonOpt[0])) out.push("gh subcommand comes from shell expansion (could create a release)");
  }
  // python -m / -Im twine|flit|hatch|poetry|uv upload|publish
  if (names.some((n) => /^(python[\d.]*t?|py|pypy[\d.]*)$/.test(n))) {
    for (let k = 0; k < ws.length; k++) {
      const mm = /^-[A-Za-z]*m(.*)$/.exec(ws[k].text);
      if (!mm || ws[k].text.startsWith("--")) continue;
      const modName = (mm[1] || ws[k + 1]?.text || "").toLowerCase();
      const tail = ws.slice(mm[1] ? k + 1 : k + 2);
      if (modName === "twine" && tail.some((x) => /^(upload|register)$/i.test(x.text) || expanded(x))) out.push("twine upload publishes a package to a registry");
      else if (/^(flit|hatch|poetry|uv)$/.test(modName) && tail.some((x) => /^publish$/i.test(x.text) || expanded(x))) out.push("publishes a package to a registry");
      break;
    }
  }
  return [...new Set(out)];
}

// (b) 推送 / 发布：按 shell 运算符粗切成段（不看引号：bash -c 'git push -f'、$(git push -f) 也能切出来，多切只会多问），
// 每段里找 git … push 与 npm / yarn / pnpm … publish。
// git parse-options 支持唯一前缀，含单字符前缀与 --opt=value。
function gitLongOption(arg, options) {
  if (!/^--[a-z]/.test(arg)) return false;
  const key = arg.split("=", 1)[0];
  return options.some((opt) => opt.startsWith(key));
}
const PUSH_RISK_LONG = ["--force", "--force-with-lease", "--force-if-includes", "--mirror", "--delete", "--prune"];
function pushRiskOption(tok) {
  const t = tok.replace(/=.*$/s, "");
  if (gitLongOption(t, PUSH_RISK_LONG)) return true;
  if (/^-[A-Za-z0-9]+$/.test(t)) return /[fd]/.test(t.slice(1).split("o")[0]); // -o 之后是它的值
  return false;
}
function shellSegments(text) {
  return String(text).replace(/\\\r?\n/g, "").split(/&&|\|\||[;|&\n()`]|\$\(|<\(|>\(|(?:^|[\s;|&(])\{(?=\s|$)|(?:^|[\s;|&)])\}(?=[\s;|&)]|$)/).map((seg) => seg.trim()).filter(Boolean);
}
function segWords(seg) {
  return seg.split(/\s+/).map((w) => w.replace(/\\(.)/g, "$1").replace(/["']/g, "")).filter(Boolean);
}
function inspectRemoteWords(toks, out) {
  const hasBrace = (t) => Boolean(t && BRACE_EXP_RE.test(t.bare !== undefined ? t.bare : t.text));
  const hasExp = (t) => Boolean(t && (t.dollar || t.ansiEscape || /[$`]/.test(t.text) || hasBrace(t)));
  const optValRisk = (t) => Boolean(t && (hasExp(t) || (t.bare !== undefined && (/[*?[]/.test(t.bare) || /[@!+*?]\(/.test(t.bare)))));
  const gi = toks.findIndex((x) => /(^|[\\/])git(\.exe)?$/i.test(x.text));
  if (gi >= 0) {
    // 跳过 git 全局带值选项（-C / -c / --git-dir / --work-tree 等）再找真实子命令；跳过的值同样检查展开
    let subIdx = gi + 1;
    let globalExpRisk = false;
    for (; subIdx < toks.length; subIdx++) {
      const tok = toks[subIdx];
      const txt = tok.text;
      if (!txt.startsWith("-")) break;
      if (hasExp(tok)) { globalExpRisk = true; break; }
      if (!txt.includes("=") && /^(?:-[cC]$|--git-d|--work-t|--namesp|--super-p|--config-e|--attr-s)/.test(txt)) {
        if (optValRisk(toks[subIdx + 1])) { globalExpRisk = true; break; }
        subIdx += 1;
      }
    }
    const subTok = toks[subIdx];
    const sub = subTok?.text;
    if (globalExpRisk) {
      out.push("git options use shell expansion (could be a force push)");
    } else if (sub === "push" || sub === "send-pack" || sub === "http-push") {
      const args = toks.slice(subIdx + 1);
      let risk = "";
      let dd = false;
      for (let k = 0; k < args.length; k++) {
        const t = args[k];
        const x = t.text;
        if (!dd && x === "--") { dd = true; continue; }
        if (hasExp(t)) { risk = "git push arguments use shell expansion (could be a force push)"; break; }
        if (!dd && x.startsWith("-")) {
          if (pushRiskOption(x)) { risk = "git push with a force / mirror / delete / prune option rewrites or deletes remote branches"; break; }
          if (!x.includes("=") && (/^-[A-Za-z0-9]*o$/.test(x) || gitLongOption(x, ["--push-option", "--repo", "--receive-pack", "--exec"]))) {
            if (optValRisk(args[k + 1])) { risk = "git push arguments use shell expansion (could be a force push)"; break; }
            k += 1;
          }
          continue;
        }
        if (/^[+:]/.test(x)) { risk = "git push with a +refspec / :branch forces or deletes a remote branch"; break; }
      }
      if (risk) out.push(risk);
    } else if (subTok !== undefined && hasExp(subTok)) {
      out.push("git subcommand comes from shell expansion (could be a force push)");
    }
  }
  // [P1-2] 发布类：与分类器同一判定（publishRiskFor），这里按词再跑一遍，bash -c 'npm publish'、$(npm pub) 也能切出来
  for (let k = 0; k < toks.length; k++) {
    const names = commandNames(toks[k].text);
    if (!names.some((n) => PUBLISH_TOOLS.has(n))) continue;
    out.push(...publishRiskFor(names, toks.slice(k + 1)));
  }
}
/** (b) 不可撤回的推送 / 发布：返回原因列表（空 = 不问）。 */
export function remoteRiskReasons(command) {
  const out = [];
  // 先按引号感知的 lex() 分段扫描（含带空格的 git -C "my dir" / --git-dir="my dir/.git" 等，保留 bare/quoted/ansiEscape）
  for (const seg of sbSegments(command)) {
    const toks = seg.words.slice(seg.head).filter((t) => t && t.text);
    if (toks.length) inspectRemoteWords(toks, out);
  }
  // 再按粗切扫描，覆盖引号内嵌套命令（如 bash -c 'npm publish' / $(npm pub)）
  for (const seg of shellSegments(command)) {
    const toks = segWords(seg).map((x) => ({ text: x, dollar: /[$`]/.test(x), quoted: false, ansiEscape: false }));
    if (toks.length) inspectRemoteWords(toks, out);
  }
  return [...new Set(out)];
}

const OPAQUE_WRITE_REASON = /extracts an archive|decodes files|written (names|paths) are not visible|member paths/;

// ── 沙箱路线复核 cacheable=false 命令：沙箱已兜住的放行，可展开的包装/子 shell 递归判，其余不透明写每次问 ──
const SB_DEPTH_MAX = 8;
const SB_PLACEHOLDER = '"$FL_BASH_ARG"'; // xargs / find -exec 的运行时参数：$ 展开 → 若落在写目标位置即 opaqueWrites → 问
const SB_POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "yash", "flash-sh"]);
// 只在前面加一层、不改变内层命令写哪里的包装器：选项语法（flags 无值 / val 带值 / eq 写成 --x=v 或 -xV 的带值形式 / pos 固定位置参数个数）
const SB_PURE_WRAPPERS = {
  env: { flags: /^(-0|--null|-v|--debug)$/, val: /^(-u|--unset)$/, eq: /^(--unset=|-u.)/, assign: true, envWrap: true },
  nohup: {},
  timeout: { flags: /^(--preserve-status|--foreground|-v|--verbose)$/, val: /^(-s|--signal|-k|--kill-after)$/, eq: /^(--signal=|--kill-after=|-[sk].)/, pos: 1 },
  nice: { val: /^(-n|--adjustment)$/, eq: /^(--adjustment=|-n.|-\d+$)/ },
  time: { flags: /^(-p|--portability)$/ },
  stdbuf: { val: /^(-i|-o|-e|--input|--output|--error)$/, eq: /^(--input=|--output=|--error=|-[ioe].)/ },
  setsid: { flags: /^(-c|--ctty|-f|--fork|-w|--wait)$/ },
  command: { flags: /^-p$/, lookup: /^-[vV]$/ },
  builtin: {},
  exec: { flags: /^-l$/, val: /^-a$/ },
  unbuffer: { flags: /^-p$/ },
  npx: { flags: /^(-y|--yes|--no|-q|--quiet|--no-install|--ignore-existing|--prefer-offline|--prefer-online|--offline)$/, val: /^(-p|--package)$/, eq: /^--package=/ },
  pnpx: { flags: /^(-y|--yes|-q|--quiet|-s|--silent)$/, val: /^(-p|--package)$/, eq: /^--package=/ },
  bunx: { flags: /^(--bun|-y|--yes|--no-install|--silent|-s)$/, val: /^(-p|--package)$/, eq: /^--package=/ },
  uvx: { flags: /^(-q|--quiet|-v|--verbose|--isolated|--offline|--no-cache|-n)$/, val: /^(--from|--with|--python|-p|--with-requirements|--with-editable)$/, eq: /^--(from|with|python|with-requirements|with-editable)=/ },
};
// npm exec / npm x / pnpm dlx|exec / yarn dlx|exec / bun x：同 npx（子命令后面是包里的程序）
const SB_PKG_EXEC = { npm: /^(exec|x)$/, pnpm: /^(dlx|exec)$/, yarn: /^(dlx|exec)$/, bun: /^x$/ };
const SB_XARGS = { flags: /^(-0|--null|-r|--no-run-if-empty|-t|--verbose|-x|--exit|-p|--interactive|-o|--open-tty|--max-lines|--eof)$/, val: /^(-I|-n|-L|-P|-s|-d|-E|-a|--process-slot-var|--arg-file|--delimiter|--max-args|--max-chars|--max-procs)$/, eq: /^(--max-args=|--max-lines=|--max-procs=|--max-chars=|--delimiter=|--eof=|--arg-file=|--process-slot-var=|--replace(=|$)|-[nLPsdEa].|-i|-e.*|-l\d*$)/ };

// 不影响沙箱路线 (a)(b) 判定的原因（写到工作区外沙箱会拦；删除 / 改写普通文件沙箱允许；execHits / opaque / git config / 发布另有判定）
const SB_IGNORE = [
  /^writes outside the workspace/, /^working directory is outside the workspace$/, /^writes to a path other tools run as code or config/,
  /^here-document$/, /^recursive\/forced delete/, /^(rm|del|erase|rd|rmdir) arguments use shell expansion$/, /^case statement$/, /^no command recognised$/,
  /\(changes how commands are found or run\)$/, /points outside the workspace$/, / to a directory outside the workspace$/, / global install modifies outside the workspace$/, /config modifies config outside the workspace$/,
  /^go (run|generate|tool) executes code or installs binaries$/,
  /^git /, // git 子命令另有专门判定（下面 SB_GIT_ASK 先挑出改 hook / config / 任意执行的）
];
// git 原因里仍要问的：会持久改 hook / config / 定时任务、从外部带进 hook 模板、或经 -c/alias/rebase -x 等执行任意命令的
const SB_GIT_ASK = /may run an external helper|^git option with indirect write targets|changes hooks \/ git config|registers \/ changes scheduled maintenance|loads foreign config|^git hook |runs repository hooks|rewrites a (?:symbolic )?ref|replaces objects|imports a stream that can rewrite refs|runs a git command in other repositories|runs a merge program|runs other programs, helpers or contacts a remote|may run an editor \/ merge|unknown git-lfs subcommand|^git lfs (?:fetch|pull) contacts a URL or path given on the command line|without (a )?(target|value)|^git (apply|am) |^git -c |^git --exec-path|^git --git-dir |^git --bare |^git --(?:attr-source|namespace|super-prefix)|^git (send-pack|http-push|rebase|submodule|bisect|filter-branch|filter-repo|difftool|mergetool|shell) |unknown subcommand/;
// 与分类器共享敏感变量清单。沙箱允许常规 PATH 前置，算术和间接赋值仍需确认。
function sandboxEnvRisk(reason) {
  if (/^(?:set|shopt -o) allexport\b/i.test(reason)) return true;
  const name = /(?:sets|assigns) (\w+)\b/i.exec(reason)?.[1];
  return name && DANGER_VAR.test(name) && (!/^PATH$/i.test(name) || !/^(sets|export assigns) PATH /i.test(reason));
}

/** 把一条命令按运算符切成简单命令：words（不含重定向目标）、redirTargets、各词在原文里的位置。 */
function sbSegments(command) {
  const raw = String(command);
  const tokens = coalesceCompoundArrays(lex(raw).tokens, raw);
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
    while (w < s.words.length) {
      const curW = s.words[w];
      if (/^[A-Za-z_][A-Za-z0-9_]*(\[.*\])?\+?=/.test(curW.text) && !/^["']/.test(curW.raw ?? "")) { w += 1; continue; }
      if (KEYWORDS.has(curW.text) && !curW.quoted) { w += 1; continue; }
      if (!curW.quoted && curW.text === "function") {
        w += 1;
        if (w < s.words.length && !(KEYWORDS.has(s.words[w].text) && !s.words[w].quoted)) w += 1;
        if (w < s.words.length && !s.words[w].quoted && s.words[w].text === "()") w += 1;
        continue;
      }
      if (s.words[w + 1] && !s.words[w + 1].quoted && s.words[w + 1].text === "()") { w += 2; continue; }
      if (!curW.quoted && /\(\)$/.test(curW.text)) { w += 1; continue; }
      break;
    }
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
  let afterDD = false;
  while (i < words.length) {
    const t = words[i];
    const x = t.text;
    if (sbExpands(t)) return -1;
    if (!afterDD && x === "--") { afterDD = true; i += 1; continue; }
    if (spec.assign && /^[A-Za-z_][A-Za-z0-9_]*=/.test(x)) {
      if (spec.envWrap && DANGER_VAR.test(x.slice(0, x.indexOf("=")))) return -1;
      i += 1;
      continue;
    }
    if (!afterDD && x.startsWith("-") && x !== "-") {
      if (spec.lookup && spec.lookup.test(x)) return words.length; // command -v：只查找，不执行
      if (spec.flags && spec.flags.test(x)) { i += 1; continue; }
      if (spec.val && spec.val.test(x)) {
        const target = words[i + 1];
        if (!target || sbExpands(target)) return -1;
        if (spec.envWrap && DANGER_VAR.test(target.text)) return -1;
        i += 2;
        continue;
      }
      if (spec.eq && spec.eq.test(x)) {
        if (spec.envWrap) {
          const target = x.startsWith("--unset=") ? x.slice(8) : x.slice(2);
          if (!target || DANGER_VAR.test(target)) return -1;
        }
        i += 1;
        continue;
      }
      return -1;
    }
    if (!afterDD && x === "-" && spec.flags && spec.flags.test(x)) { i += 1; continue; }
    if (pos > 0) { pos -= 1; i += 1; continue; }
    break;
  }
  return Math.min(i, words.length);
}

/** 原文里 $(…) / `…` / <(…) / >(…) 的内容（不含单引号与 heredoc 正文里的）。看不懂（不配对、里面有 case）返回 undefined。 */
export function substitutionBodies(text) {
  const raw = String(text);
  const lexed = lex(raw);
  if (lexed.flags.heredocSubst) return undefined;
  let cleaned = raw;
  if (lexed.heredocSpans.length > 0) {
    if (lexed.heredocSpans.some((sp) => !sp.closed)) return undefined;
    let outStr = "";
    let pos = 0;
    for (const sp of lexed.heredocSpans) {
      if (sp.start > pos) outStr += raw.slice(pos, sp.start);
      pos = Math.max(pos, sp.end);
    }
    outStr += raw.slice(pos);
    cleaned = outStr;
  }
  const s = cleaned.replace(/\\\r?\n/g, "");
  const out = [];
  const skipAnsiSingle = (start) => {
    let k = start + 2; // 跳过 $'
    while (k < s.length) {
      if (s[k] === "\\" && k + 1 < s.length) { k += 2; continue; }
      if (s[k] === "'") return k;
      k += 1;
    }
    return -1;
  };
  const isCommentStart = (idx) => idx === 0 || /[\s;|&()]/.test(s[idx - 1]);
  // 从 i（指向开括号后一个字符）找到配对的 )，返回其下标；失败 -1
  const close = (i) => {
    let depth = 1;
    while (i < s.length) {
      const c = s[i];
      if (c === "\\") { i += 2; continue; }
      if (c === "#" && isCommentStart(i)) { const nl = s.indexOf("\n", i); i = nl < 0 ? s.length : nl + 1; continue; }
      if (c === "$" && s[i + 1] === "'") { const e = skipAnsiSingle(i); if (e < 0) return -1; i = e + 1; continue; }
      if (c === "$" && s[i + 1] === '"') { const e = skipDouble(i + 2, false); if (e < 0) return -1; i = e + 1; continue; }
      if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return -1; i = e + 1; continue; }
      if (c === '"') {
        const e = skipDouble(i + 1, false);
        if (e < 0) return -1;
        i = e + 1;
        continue;
      }
      if (c === "$" && s[i + 1] === "{") {
        const e = skipBrace(i + 2, false, false);
        if (e < 0) return -1;
        i = e + 1;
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
  // 跳过 ${...}（对齐 parser.rs::Mode::ParamDQ：双引号内外均认 '...' / $'...' / $"..."；双引号内含 }/" 时保守返回 -1）
  const skipBrace = (start, inDbl, collect) => {
    let k = start; // 指向 ${ 后的首字符
    while (k < s.length) {
      const ch = s[k];
      if (ch === "\\" && k + 1 < s.length) { k += 2; continue; }
      if (ch === "$" && s[k + 1] === "'") {
        const e = skipAnsiSingle(k);
        if (e < 0) return -1;
        if (inDbl && /[}"]/.test(s.slice(k + 2, e))) return -1;
        k = e + 1;
        continue;
      }
      if (ch === "$" && s[k + 1] === '"') { const e = skipDouble(k + 2, collect); if (e < 0) return -1; k = e + 1; continue; }
      if (ch === "'") {
        const e = s.indexOf("'", k + 1);
        if (e < 0) return -1;
        if (inDbl && /[}"]/.test(s.slice(k + 1, e))) return -1;
        k = e + 1;
        continue;
      }
      if (ch === '"') {
        const e = skipDouble(k + 1, collect);
        if (e < 0) return -1;
        k = e + 1;
        continue;
      }
      if (ch === "`") {
        const e = tick(k + 1);
        if (e < 0) return -1;
        if (collect) out.push(s.slice(k + 1, e).replace(inDbl ? /\\([`\\$"])/g : /\\([`\\$])/g, "$1"));
        k = e + 1;
        continue;
      }
      if (ch === "$" && s[k + 1] === "{") {
        const e = skipBrace(k + 2, inDbl, collect);
        if (e < 0) return -1;
        k = e + 1;
        continue;
      }
      if (ch === "$" && s[k + 1] === "(") {
        if (s[k + 2] === "(") {
          const e1 = close(k + 3);
          if (e1 < 0) return -1;
          if (s[e1 + 1] !== ")") {
            const eOuter = close(k + 2);
            if (eOuter < 0) return -1;
            if (collect) out.push(s.slice(k + 2, eOuter));
            k = eOuter + 1;
            continue;
          }
          if (collect) {
            const inner = s.slice(k + 3, e1);
            if (/['"\\;\n#]/.test(inner) || /[A-Za-z0-9_.]\s+[A-Za-z_/.]/.test(inner)) return -1;
            const ar = scanArithTargets(inner);
            if (ar.unbalanced || ar.nestedBracket || ar.vars.some((nm) => DANGER_VAR.test(nm))) return -1;
            if (STORED_SUBST.test(cleaned) && /\[/.test(inner)) return -1;
            if (/\$\(|`/.test(inner)) { k += 3; continue; }
          }
          k = e1 + 2;
          continue;
        }
        const e = close(k + 2);
        if (e < 0) return -1;
        if (collect) out.push(s.slice(k + 2, e));
        k = e + 1;
        continue;
      }
      if (ch === "}") return k;
      k += 1;
    }
    return -1;
  };
  const skipDouble = (start, collect) => {
    let k = start;
    while (k < s.length) {
      const ch = s[k];
      if (ch === "\\" && k + 1 < s.length) { k += 2; continue; }
      if (ch === '"') return k;
      if (ch === "`") {
        const e = tick(k + 1);
        if (e < 0) return -1;
        if (collect) out.push(s.slice(k + 1, e).replace(/\\([`\\$"])/g, "$1"));
        k = e + 1;
        continue;
      }
      if (ch === "$" && s[k + 1] === "{") {
        const e = skipBrace(k + 2, true, collect);
        if (e < 0) return -1;
        k = e + 1;
        continue;
      }
      if (ch === "$" && s[k + 1] === "(") {
        if (s[k + 2] === "(") {
          const e1 = close(k + 3);
          if (e1 < 0) return -1;
          if (s[e1 + 1] !== ")") {
            const eOuter = close(k + 2);
            if (eOuter < 0) return -1;
            if (collect) out.push(s.slice(k + 2, eOuter));
            k = eOuter + 1;
            continue;
          }
          if (collect) {
            const inner = s.slice(k + 3, e1);
            if (/['"\\;\n#]/.test(inner) || /[A-Za-z0-9_.]\s+[A-Za-z_/.]/.test(inner)) return -1;
            const ar = scanArithTargets(inner);
            if (ar.unbalanced || ar.nestedBracket || ar.vars.some((nm) => DANGER_VAR.test(nm))) return -1;
            if (STORED_SUBST.test(cleaned) && /\[/.test(inner)) return -1;
            if (/\$\(|`/.test(inner)) { k += 3; continue; }
          }
          k = e1 + 2;
          continue;
        }
        const e = close(k + 2);
        if (e < 0) return -1;
        if (collect) out.push(s.slice(k + 2, e));
        k = e + 1;
        continue;
      }
      k += 1;
    }
    return -1;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") { i += 1; continue; }
    if (c === "#" && isCommentStart(i)) { const nl = s.indexOf("\n", i); if (nl < 0) break; i = nl; continue; }
    if (c === "$" && s[i + 1] === "'") { const e = skipAnsiSingle(i); if (e < 0) return undefined; i = e; continue; }
    if (c === "$" && s[i + 1] === '"') { const e = skipDouble(i + 2, true); if (e < 0) return undefined; i = e; continue; }
    if (c === "'") { const e = s.indexOf("'", i + 1); if (e < 0) return undefined; i = e; continue; }
    if (c === '"') { const e = skipDouble(i + 1, true); if (e < 0) return undefined; i = e; continue; }
    if (c === "$" && s[i + 1] === "{") { const e = skipBrace(i + 2, false, true); if (e < 0) return undefined; i = e; continue; }
    if (c === "`") { const e = tick(i + 1); if (e < 0) return undefined; out.push(s.slice(i + 1, e).replace(/\\([`\\$])/g, "$1")); i = e; continue; }
    if (c === "$" && s[i + 1] === "(" && s[i + 2] === "(") {
      const e1 = close(i + 3);
      if (e1 < 0) return undefined;
      if (s[e1 + 1] !== ")") {
        // $((subshell); cmd2)：实为命令替换 $( (subshell); cmd2 )
        const eOuter = close(i + 2);
        if (eOuter < 0) return undefined;
        out.push(s.slice(i + 2, eOuter));
        i = eOuter;
        continue;
      }
      const inner = s.slice(i + 3, e1);
      if (/['"\\;\n#]/.test(inner) || /[A-Za-z0-9_.]\s+[A-Za-z_/.]/.test(inner)) return undefined;
      const ar = scanArithTargets(inner);
      if (ar.unbalanced || ar.nestedBracket || ar.vars.some((nm) => DANGER_VAR.test(nm))) return undefined;
      if (STORED_SUBST.test(cleaned) && /\[/.test(inner)) return undefined;
      if (/\$\(|`/.test(inner)) {
        // 算术展开内嵌命令替换：留给外层循环继续提取内层 $(...) / `...`
        i += 2;
        continue;
      }
      i = e1 + 1;
      continue;
    }
    const proc = (c === "<" || c === ">") && s[i + 1] === "(";
    if ((c === "$" && s[i + 1] === "(") || proc) {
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
  if (w.length < 3 || w.some(hasArgExpansion)) return false;
  const n = sbNames(w[0]);
  if (n.some((x) => /^(node|nodejs)$/.test(x))) {
    return w.length === 3 && ((/^(-e|--eval)$/.test(w[1].text) && SB_TRIVIAL_NODE.test(w[2].text)) ||
      (/^(-p|--print)$/.test(w[1].text) && SB_TRIVIAL_NODE_P.test(w[2].text)));
  }
  if (n.some((x) => /^(python[\d.]*t?|py)$/.test(x))) {
    for (let i = 1; i < w.length; i++) {
      const opt = w[i].text;
      if (/^-[BuEsISqP]+$/.test(opt) || /^-Xutf8(?:=[01])?$/.test(opt)) continue;
      if (opt === "-X" && /^utf8(?:=[01])?$/.test(w[i + 1]?.text ?? "")) { i++; continue; }
      return /^-[BuEsISqP]*c$/.test(opt) && i + 2 === w.length && SB_TRIVIAL_PY.test(w[i + 1].text);
    }
  }
  return false;
}

// 每种选项必须知道是否消耗下一词，不确定时不能继续猜参数边界。
const CURL_SWITCH = new Set(["--silent", "--show-error", "--fail", "--fail-with-body", "--location", "--head", "--include", "--verbose", "--insecure", "--compressed", "--get", "--globoff", "--ipv4", "--ipv6", "--http1.1", "--http2", "--no-buffer", "--disable", "--version", "--progress-bar"]);
const CURL_VALUE = new Set(["--user-agent", "--header", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--json", "--form", "--form-string", "--user", "--request", "--cookie", "--referer", "--url", "--connect-timeout", "--max-time", "--max-redirs", "--retry", "--retry-delay", "--proxy", "--noproxy", "--range", "--resolve", "--cacert", "--cert", "--key", "--upload-file"]);
const SB_WGET_OK = /^(-q|--quiet|-nv|--no-verbose|-S|--server-response|--no-check-certificate|-O-|-qO-|-qO|-O|--output-document=-|--header=.*|--user-agent=.*|--timeout=\d+|--tries=\d+|--method=[A-Za-z]+|--body-data=.*|--post-data=.*|-T|-t|-U|--header)$/;
/**
 * 总是确认类命令在沙箱里还要不要问：返回 { ask: 原因 } / { text: 改写成的等价写目标命令 } / {}（不问）。
 * 只对常见、写目标能从命令行读出来的几个放行；其余每次问。
 */
function sbAlwaysConfirmed(lc, seg) {
  if (/^(kill|killall|pkill|taskkill|tskill)$/.test(lc)) return {}; // 不写文件
  const args = seg.words.slice(seg.head + 1);
  if (args.some((t) => (hasArgExpansion(t) && t.text.startsWith("-")) || expansionOf(t).includes("brace") || isUnquotedDollar(t) || t.ansiEscape)) {
    return { ask: lc + " options use shell expansion" };
  }
  const opts = (a) => a.filter((t) => t.text.startsWith("-") && t.text !== "-");
  const pos = (a) => a.filter((t) => !t.text.startsWith("-") || t.text === "-");
  const touch = (targets) => ({ text: "{ " + targets.map((t) => ": > " + t).join("; ") + "; }" });
  if (lc === "curl") {
    // -o FILE / --output FILE：写目标看得见，按普通写判定；其余会写文件的选项（-O、-D、-c、--trace、-K、-w %output{...} …）每次问
    const outs = [];
    for (let k = 0; k < args.length; k++) {
      const t = args[k];
      if (!t.text.startsWith("-") || t.text === "-") continue;
      const x = t.text.replace(/=.*$/s, "");
      if (x === "--output") {
        if (t.text.includes("=")) {
          const val = t.text.slice(t.text.indexOf("=") + 1);
          if (hasArgExpansion(t) || expansionOf(t).length > 0 || /#[1-9]/.test(val)) return { ask: "curl --output uses shell expansion or URL globbing" };
          outs.push(sbQuote(val));
        } else if (args[k + 1]) {
          const next = args[++k];
          if (hasMultiWordExpansion(next) || /#[1-9]/.test(next.text)) return { ask: "curl --output uses shell expansion or URL globbing (#N)" };
          outs.push(next.raw);
        } else return { ask: "curl --output without a target" };
        continue;
      }
      if (x === "--write-out") {
        const valTok = t.text.includes("=") ? t : args[++k];
        const wv = t.text.includes("=") ? t.text.slice(t.text.indexOf("=") + 1) : (valTok?.text ?? "");
        if (!valTok || hasArgExpansion(valTok) || hasMultiWordExpansion(valTok) || wv.startsWith("@") || /%output\b/i.test(wv)) return { ask: "curl --write-out %output or @file writes a file" };
        continue;
      }
      if (x.startsWith("--")) {
        if (CURL_SWITCH.has(t.text)) continue;
        if (!CURL_VALUE.has(x)) return { ask: "curl " + x + " may write a file or change option parsing" };
        if (!t.text.includes("=")) {
          const val = args[++k];
          if (!val) return { ask: "curl " + x + " without a value" };
          if (hasMultiWordExpansion(val)) return { ask: "curl " + x + " value uses shell expansion" };
        }
        continue;
      }
      // 短选项簇：-sSLo file、-ofile、-XPOST（X 之后是它的值，不再是选项）
      const cl = t.text.slice(1);
      for (let j = 0; j < cl.length; j++) {
        const ch = cl[j];
        if ("OJDcK:".includes(ch)) return { ask: "curl -" + ch + " may write a file" };
        if (ch === "o") {
          if (j < cl.length - 1) {
            const val = cl.slice(j + 1);
            if (hasArgExpansion(t) || expansionOf(t).length > 0 || /#[1-9]/.test(val)) return { ask: "curl -o uses shell expansion or URL globbing" };
            outs.push(sbQuote(val));
          } else if (args[k + 1]) {
            const next = args[++k];
            if (hasMultiWordExpansion(next) || /#[1-9]/.test(next.text)) return { ask: "curl -o uses shell expansion or URL globbing (#N)" };
            outs.push(next.raw);
          } else return { ask: "curl -o without a target" };
          break;
        }
        if (ch === "w") {
          const valTok = j < cl.length - 1 ? t : args[++k];
          const wv = j < cl.length - 1 ? cl.slice(j + 1) : (valTok?.text ?? "");
          if (!valTok || hasArgExpansion(valTok) || hasMultiWordExpansion(valTok) || wv.startsWith("@") || /%output\b/i.test(wv)) return { ask: "curl -w %output or @file writes a file" };
          break;
        }
        if ("HdXuUAeEFrTxyzbCmYtQP".includes(ch)) {
          if (j === cl.length - 1) {
            const val = args[++k];
            if (!val) return { ask: "curl -" + ch + " without a value" };
            if (hasMultiWordExpansion(val)) return { ask: "curl -" + ch + " value uses shell expansion" };
          }
          break;
        }
        if (!"sSfLIivkGg46NqV#B".includes(ch)) return { ask: "unknown curl option -" + ch };
      }
    }
    return outs.length ? touch(outs) : {};
  }
  if (lc === "wget") {
    // 只放行输出到标准输出的写法（-O - / -qO-）；带值选项必须显式消费下一词并校验展开，防止 --header -O- 或 -U {a,-O} 错位
    let toStdout = false;
    for (let k = 0; k < args.length; k++) {
      const t = args[k];
      const x = t.text;
      if (x === "--") break;
      if (!x.startsWith("-")) continue;
      if (!SB_WGET_OK.test(x)) return { ask: "wget " + x + " may write a file" };
      if (/^(-O-|-qO-|--output-document=-)$/.test(x)) { toStdout = true; continue; }
      if (/^(-O|-qO)$/.test(x)) {
        const val = args[++k];
        if (!val || hasMultiWordExpansion(val) || val.text !== "-") return { ask: "wget -O writes a file" };
        toStdout = true;
        continue;
      }
      if (/^(-T|-t|-U|--header)$/.test(x)) {
        const val = args[++k];
        if (!val) return { ask: "wget " + x + " without a value" };
        if (hasMultiWordExpansion(val)) return { ask: "wget " + x + " value uses shell expansion" };
        continue;
      }
    }
    return toStdout ? {} : { ask: "wget saves the download under a name taken from the URL" };
  }
  if (lc === "dd") {
    const of = args.filter((t) => /^of=/.test(t.text));
    if (of.some((t) => hasArgExpansion(t) || expansionOf(t).length > 0)) return { ask: "dd of= uses shell expansion" };
    return of.length ? touch(of.map((t) => sbQuote(t.text.slice(3)))) : {};
  }
  if (lc === "chmod" || lc === "chown" || lc === "chgrp") {
    if (opts(args).some((t) => /^-[a-zA-Z]*R|^--recursive/.test(t.text))) return { ask: lc + " -R changes files whose names are not visible on the command line" };
    const ref = opts(args).some((t) => /^--reference=/.test(t.text));
    // chmod 的模式可以是 -x / -w 这种以 - 开头的写法
    const rest = args.filter((t) => !/^--?[a-zA-Z]/.test(t.text) || (lc === "chmod" && /^-[rwxXstugo,]+$/.test(t.text)));
    const okOpts = opts(args).every((t) => /^(-[vcfh]+|--(verbose|changes|silent|quiet|no-preserve-root|preserve-root|dereference|no-dereference|reference=.*|from=.*))$/.test(t.text) || (lc === "chmod" && /^-[rwxXstugo,]+$/.test(t.text)));
    if (!okOpts) return { ask: lc + " option not understood" };
    if (!ref && rest[0] && hasMultiWordExpansion(rest[0])) return { ask: lc + " mode uses shell expansion" };
    const targets = ref ? rest : rest.slice(1);
    return targets.length ? touch(targets.map((t) => t.raw)) : {};
  }
  if (lc === "ln") {
    const o = opts(args);
    if (o.some((t) => /^(-[a-zA-Z]*[tS]|--target-directory|--suffix)/.test(t.text))) return { ask: "ln -t / -S: link names are not visible on the command line" };
    if (!o.every((t) => /^(-[sfnvbirTLP]+|--(symbolic|force|no-dereference|verbose|interactive|relative|logical|physical|no-target-directory|backup(=.*)?))$/.test(t.text))) return { ask: "ln option not understood" };
    const p = pos(args);
    if (p.length === 0) return {};
    if (p.some((t) => hasArgExpansion(t) || expansionOf(t).length > 0)) return { ask: "ln arguments use shell expansion" };
    if (p.length === 1) return touch([p[0].raw, sbQuote(p[0].text.replace(/[\\/]+$/, "").split(/[\\/]/).pop())]);
    const targets = p.map((t) => t.raw);
    const dest = p[p.length - 1];
    for (const src of p.slice(0, -1)) {
      const base = src.text.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
      if (base && base !== "." && base !== "..") {
        targets.push(sbQuote(dest.text.replace(/[\\/]+$/, "") + "/" + base));
      }
    }
    // 故意把源、目标及目录拼装目标都纳入写目标审计（含 ln -s，对齐 [audit5 C9]）：
    // 防止建立悬空/同命令符号链接别名（如 `ln -s .git/hooks/pre-commit link` 后再写 `link` 绕过敏感路径检查，因悬空链接不会被 realpathLoose 解析）。
    return touch(targets);
  }
  if (lc === "ssh-keygen") {
    // 已知安全键生成/指纹查询选项（支持短选项合并簇，如 -lf / -yf / -vlf）；纯只读查询（-l/-y/-B/-F 且无写/生成选项）不产出文件；
    // 其余含 -f FILE 会产出 FILE 与 FILE.pub，走统一写目标/敏感路径审计；缺 -f 默认写 ~/.ssh/ 一律问。
    let targetFile;
    let sawOnlyReadOnlyFlag = false;
    let sawMutateFlag = false;
    for (let k = 0; k < args.length; k++) {
      const t = args[k];
      const x = t.text;
      if (x === "--") break;
      if (!x.startsWith("-") || x === "-" || x.startsWith("--")) return { ask: "ssh-keygen unexpected argument " + x };
      for (let j = 1; j < x.length; j++) {
        const ch = x[j];
        const rest = x.slice(j + 1);
        if (ch === "q" || ch === "v" || ch === "l" || ch === "y" || ch === "B") {
          if (ch === "l" || ch === "y" || ch === "B") sawOnlyReadOnlyFlag = true;
          continue;
        }
        if (ch === "f") {
          if (rest) {
            if (hasArgExpansion(t) || expansionOf(t).length > 0) return { ask: "ssh-keygen -f uses shell expansion" };
            targetFile = rest;
          } else {
            const val = args[++k];
            if (!val) return { ask: "ssh-keygen -f without a target file" };
            if (hasArgExpansion(val) || expansionOf(val).length > 0) return { ask: "ssh-keygen -f uses shell expansion" };
            targetFile = val.text;
          }
          break;
        }
        if (ch === "F" || ch === "E") {
          if (rest) {
            if (hasMultiWordExpansion(t)) return { ask: "ssh-keygen -" + ch + " value uses shell expansion" };
          } else {
            const val = args[++k];
            if (!val) return { ask: "ssh-keygen -" + ch + " without a value" };
            if (hasMultiWordExpansion(val)) return { ask: "ssh-keygen -" + ch + " value uses shell expansion" };
          }
          if (ch === "F") sawOnlyReadOnlyFlag = true;
          break;
        }
        if ("tbCNPmOaWK".includes(ch)) {
          if (rest) {
            if (hasMultiWordExpansion(t)) return { ask: "ssh-keygen -" + ch + " value uses shell expansion" };
          } else {
            const val = args[++k];
            if (!val) return { ask: "ssh-keygen -" + ch + " without a value" };
            if (hasMultiWordExpansion(val)) return { ask: "ssh-keygen -" + ch + " value uses shell expansion" };
          }
          sawMutateFlag = true;
          break;
        }
        return { ask: "ssh-keygen option -" + ch + " not understood" };
      }
    }
    if (sawOnlyReadOnlyFlag && !sawMutateFlag) return {};
    if (targetFile !== undefined) return touch([sbQuote(targetFile), sbQuote(targetFile + ".pub")]);
    return { ask: "ssh-keygen without -f writes to ~/.ssh/ (outside the workspace)" };
  }
  if (lc === "pip" || lc === "pip3") {
    if (opts(args).some((t) => (!t.text.startsWith("--") && /^-[A-Za-z]*[tdw]/.test(t.text)) || /^--(target|prefix|root|src|log|log-file|report|dest|wheel-dir|cache-dir|build)(=|$)/.test(t.text))) return { ask: "pip option writes to a directory given on the command line" };
    // 跳过已知 pip 全局选项，准确定位真实子命令（防 --proxy install download 绕过）
    const PIP_GLOBAL_NOARG = /^(-v|--verbose|-q|--quiet|--isolated|--no-cache-dir|--disable-pip-version-check|--no-color|--no-python-version-warning|--no-input|--require-virtualenv|-V|--version|-h|--help)$/;
    const PIP_GLOBAL_VAL = /^(--proxy|--retries|--timeout|--cert|--client-cert|--trusted-host|--exists-action|--use-feature|--use-deprecated|--python|--keyring-provider|--debug)$/;
    let subTok;
    for (let k = 0; k < args.length; k++) {
      const t = args[k];
      if (!t.text.startsWith("-") || t.text === "-") { subTok = t; break; }
      const flag = t.text.replace(/=.*$/s, "");
      if (PIP_GLOBAL_NOARG.test(t.text)) continue;
      if (PIP_GLOBAL_VAL.test(flag)) {
        if (!t.text.includes("=")) {
          const val = args[++k];
          if (!val || hasMultiWordExpansion(val)) return { ask: "pip global option " + flag + " value uses shell expansion or is missing" };
        }
        continue;
      }
      return { ask: "pip global option " + t.text + " not understood" };
    }
    if (subTok && hasArgExpansion(subTok)) return { ask: "pip subcommand uses shell expansion" };
    const sub = (subTok?.text ?? "").toLowerCase();
    if (!/^(install|uninstall|list|show|freeze|check|inspect|index|help)$/.test(sub)) return { ask: "pip " + (sub || "without a subcommand") + " may write files whose names are not visible" };
    return {};
  }
  return { ask: lc + " is always confirmed (its write targets are not parsed)" };
}

/**
 * 能静态确定的 PowerShell/Bash 语法误用（目前覆盖 if (cond) { ... } else { ... } 这种把 PowerShell 条件直接写进 Bash 的写法）。
 * 只检查词法器识别出的 shell 层关键字 token：引号里的文本、heredoc 正文、传给别的脚本/解释器的参数都不会命中。
 * 返回可读的纠正建议；没有把握或看起来是合法 Bash 时返回 undefined。
 */
export function detectBashSyntaxMistake(command) {
  if (typeof command !== "string" || command.length > 32768 || !/\bif\s*\(/.test(command)) return undefined;
  let lexed;
  try { lexed = lex(command); } catch (error) { return undefined; }
  if (!lexed || !Array.isArray(lexed.tokens) || lexed.flags.unbalanced) return undefined;
  const tokens = lexed.tokens;
  const commandPos = (i) => {
    if (i === 0) return true;
    const prev = tokens[i - 1];
    if (!prev) return true;
    if (prev.type === "op") return true;
    return prev.type === "word" && !prev.quoted && ["then", "else", "elif", "do", "{", "!", "time"].includes(prev.text);
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== "word" || t.quoted || t.escaped || t.text !== "if" || !commandPos(i)) continue;
    const open = tokens[i + 1];
    if (!open || open.type !== "op" || open.text !== "(") continue;
    let depth = 1;
    let j = i + 2;
    let sawThen = false;
    for (; j < tokens.length; j++) {
      const x = tokens[j];
      if (x.type === "op" && x.text === "(") depth += 1;
      else if (x.type === "op" && x.text === ")") {
        depth -= 1;
        if (depth === 0) break;
      } else if (x.type === "word" && !x.quoted && x.text === "then") sawThen = true;
    }
    if (depth !== 0 || sawThen) continue;
    // 分号/换行后的 { 可能是合法 Bash 条件列表中的下一条命令。
    const brace = tokens[j + 1];
    if (brace?.type !== "word" || brace.quoted || brace.escaped || brace.text !== "{") continue;
    const testPath = /^Test-Path$/i.test(tokens[i + 2]?.text);
    const arg = tokens[i + 3]?.text;
    const file = j === i + 4 && typeof arg === "string" && /^[./\w][./\w-]{0,255}$/.test(arg) ? arg : "PATH";
    return "PowerShell-style \"if (...) { ... }\" is not valid Bash syntax. Use " +
      (testPath ? "test -e instead of Test-Path, e.g. if test -e " + file : "if COMMAND") + "; then echo yes; else echo no; fi";
  }
  return undefined;
}

/** 沙箱路线原因分类：区分纯本地写风险与远端/无法确定行为，供只读强隔离时只去掉冗余的本地写审批。 */
function sandboxAskDetails(command, where = {}, depth = 0) {
  const details = [];
  const add = (reason, localWrite) => { if (reason) details.push({ reason, localWrite: localWrite === true }); };
  let cls;
  // [perf] 沙箱路线只看写入目标与发布类原因，不用只读结果：readOnly: false 跳过只读判定里的文件系统检查（通配目录扫描等）
  try { cls = classifyCommand(command, { ...where, readOnly: false }); } catch (error) { add("could not analyse the command (" + errorText(error) + ")", false); return details; }
  if (cls.execHits && cls.execHits.length > 0) add("writes to a path other tools run as code or config outside the sandbox (" + cls.execHits.slice(0, 3).join(", ") + ")", true);
  if (cls.opaqueWrites && cls.opaqueWrites.length > 0) add("writes to a path that cannot be determined from the command line (" + cls.opaqueWrites.slice(0, 3).join(", ") + "), which may be a path other tools run as code", false);
  for (const r of cls.reasons) {
    if (OPAQUE_WRITE_REASON.test(r)) add(r, false);
    else if (/changes git config/.test(r)) add("writes git config (.git/config is read by git outside the sandbox): " + r, true);
  }
  for (const r of remoteRiskReasons(command)) add(r, false);
  for (const r of sandboxIndirectWriteReasons(String(command), where)) add(r, false);
  if (cls.cacheable === false) for (const r of sandboxOpaqueReasons(String(command), cls, where, depth)) add(r, false);
  return details;
}
function mergeSandboxAskDetails(...lists) {
  const merged = new Map();
  for (const list of lists) {
    for (const d of list) {
      const prev = merged.get(d.reason);
      if (!prev) merged.set(d.reason, { ...d });
      else prev.localWrite = prev.localWrite && d.localWrite;
    }
  }
  return [...merged.values()];
}
/**
 * 沙箱模式下这条命令还要不要问（返回原因；空 = 不问）。只有 (a) 写工作区内敏感路径（含写目标判不出）与 (b) 推送 / 发布两类；
 * 其余（普通写、rm -rf、git push、网络、读工作区外…）都交给沙箱，与原生一致。
 */
export function sandboxAskReasons(command, where = {}, depth = 0) {
  return mergeSandboxAskDetails(sandboxAskDetails(command, where, depth)).map((d) => d.reason);
}

// 沙箱路线补充拦截：写目标来自补丁/git对象/外部地址或写项目级包管理器配置的命令每次问
const SB_GIT_GLOBAL_VAL = /^(-c|-C|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source|--list-cmds)$/;
// 工作树/目标目录（--work-tree / GIT_WORK_TREE / -C / worktree add / clone / submodule add）指向敏感目录时每次问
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
    // GIT_WORK_TREE=… 前缀赋值 / export / env 参数（Windows 环境变量不区分大小写）：之后的 git 都把检出写进那里
    for (const w of seg.words) {
      const m = /^GIT_WORK_TREE=(.*)$/is.exec(String(w.text ?? ""));
      if (!m) continue;
      const h = sbGitDirHit({ ...w, text: m[1], bare: (w.bare ?? String(w.text)).replace(/^GIT_WORK_TREE=/i, "") }, undefined, where);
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
        if (hasArgExpansion(ws[k]) || hasMultiWordExpansion(ws[k])) {
          out.push(unknown("git global options use shell expansion"));
          break;
        }
        if (x === "-C" && ws[k + 1]) {
          const cw = ws[k + 1];
          gitDirHit(cw, "-C");
          if (!cw.dollar && gdir !== undefined) gdir = P.resolve(gdir, String(cw.text ?? ""));
        } else if (/^-C(.+)$/.test(x)) {
          const ctext = x.slice(2);
          const cw = { ...ws[k], text: ctext, bare: (ws[k].bare ?? x).slice(2) };
          gitDirHit(cw, "-C");
          if (!cw.dollar && gdir !== undefined) gdir = P.resolve(gdir, ctext);
        } else if (/^--work(?:-t(?:r(?:e(?:e)?)?)?)?$/.test(x) && ws[k + 1]) gitDirHit(ws[k + 1], "--work-tree");
        else if (/^--work(?:-t(?:r(?:e(?:e)?)?)?)?=/.test(x)) gitDirHit({ ...ws[k], text: x.slice(x.indexOf("=") + 1), bare: (ws[k].bare ?? x).replace(/^--work[^=]*=/, "") }, "--work-tree");
        if (!x.includes("=") && (SB_GIT_GLOBAL_VAL.test(x) || /^--(git-d|work-t|namesp|super-p|config-e|attr-s)/.test(x))) {
          const val = ws[k + 1];
          if (!val || val.dollar || hasMultiWordExpansion(val)) out.push(unknown("git global option " + x + " value uses shell expansion"));
          k += 1;
        }
      }
      const subW = ws[k];
      if (subW === undefined) continue;
      if (hasArgExpansion(subW) || hasMultiWordExpansion(subW)) {
        out.push(unknown("git subcommand uses shell expansion"));
        continue;
      }
      const sub = txt[k];
      const subWs = ws.slice(k + 1);
      const rest = txt.slice(k + 1);
      // 沙箱路线补查 git 参数展开（SB_IGNORE 吞掉了分类器的 "git arguments use shell expansion"）：
      // 花括号 / ANSI-C 转义 / 未引号 $ 一律要求审批；引号内 $ 仅放行按子命令白名单明确消费下一参的选项值、-- 后路径及非高危引用参数。
      {
        const SB_GIT_SAFE_VAL_BY_SUB = {
          commit: /^(-m|--message)$/,
          tag: /^(-m|--message)$/,
          notes: /^(-m|--message)$/,
          log: /^(-n|--max-count|--skip|--since|--after|--until|--before|--author|--committer|--grep|-S|-G)$/,
          "rev-list": /^(-n|--max-count|--skip|--since|--after|--until|--before|--author|--committer|--grep|-S|-G)$/,
          shortlog: /^(--max-count|--skip|--since|--after|--until|--before|--author|--committer|--grep|-S|-G)$/,
          grep: /^(-e|-f|-C|-A|-B)$/,
          diff: /^(-S|-G)$/,
          show: /^(-S|-G)$/,
          checkout: /^(-b|-B)$/,
          switch: /^(-c|-C)$/,
        };
        const SB_GIT_SAFE_EQ = /^--(message|max-count|skip|since|after|until|before|author|committer|grep|format|pretty|unified|abbrev|diff-filter|max-depth|onto|contains|no-contains|merged|no-merged|sort)=/;
        const SB_GIT_STRICT_EXP = new Set([
          "apply", "am", "config", "remote", "submodule", "worktree", "archive", "bundle",
          "merge-file", "mailinfo", "fast-export", "diagnose", "bugreport", "index-pack",
          "pack-objects", "format-patch", "checkout-index", "update-index", "mv",
          "diff", "log", "show", "diff-tree", "diff-files", "diff-index", "range-diff",
          "whatchanged", "shortlog", "stash", "grep", "rebase",
        ]);
        const safeValRe = sub === "stash"
          ? (!subWs[0] || subWs[0].text === "push" || subWs[0].text.startsWith("-") ? /^(-m|--message)$/ : undefined)
          : SB_GIT_SAFE_VAL_BY_SUB[sub];
        let dd = false;
        let expRisk = false;
        for (let m = 0; m < subWs.length; m++) {
          const w = subWs[m];
          const x = String(w.text ?? "");
          if (expansionOf(w).includes("brace") || w.ansiEscape || isUnquotedDollar(w)) {
            expRisk = true;
            break;
          }
          if (!dd && x === "--") { dd = true; continue; }
          if (dd) continue;
          if (safeValRe && safeValRe.test(x)) {
            const val = subWs[m + 1];
            if (val && hasMultiWordExpansion(val)) { expRisk = true; break; }
            m += 1;
            continue;
          }
          if (x.startsWith("-")) {
            if (w.dollar && !SB_GIT_SAFE_EQ.test(x)) { expRisk = true; break; }
            continue;
          }
          if (w.dollar) {
            if (SB_GIT_STRICT_EXP.has(sub)) { expRisk = true; break; }
          }
        }
        if (expRisk) out.push(unknown("git " + sub + " arguments use shell expansion"));
      }
      const has = (re) => rest.some((a) => re.test(a));
      // 普通的分支和标签创建也可能按子命令记忆，复用分类器对列表选项及其参数的判断。
      if ((sub === "branch" || sub === "tag") && !gitReadOnlyUse(sub, ws.slice(k + 1))) {
        out.push("git " + sub + " may change references under .git/refs");
      } else if ((sub === "fsck" || sub === "fsck-objects") && !gitReadOnlyUse(sub, ws.slice(k + 1))) {
        out.push("git " + sub + " --lost-found writes objects under .git/lost-found");
      }
      // 新工作树 / 克隆 / 子模块的目标目录（最后一个非选项参数；clone / submodule add 只有一个参数时目标由地址决定，不在命令行上 → 问）
      const subPos = (from, valOpts = /^$/) => {
        const pos = [];
        for (let m = from; m < ws.length; m++) {
          const x = String(ws[m].text ?? "");
          if (x === "--") { pos.push(...ws.slice(m + 1)); break; }
          if (x.startsWith("-")) {
            if (!x.includes("=") && valOpts.test(x)) {
              if (hasMultiWordExpansion(ws[m + 1])) out.push(unknown("git " + sub + " option value uses shell expansion"));
              m += 1;
            }
            continue;
          }
          pos.push(ws[m]);
        }
        return pos;
      };
      // 禁止通过 remote add/set-url、clone 或 submodule add 绕过外连地址检查
      if (sub === "remote" && /^(add|set-url)$/.test(rest.find((a) => !a.startsWith("-")) ?? "")) out.push("git remote " + rest.find((a) => !a.startsWith("-")) + " points a remote at a repository given on the command line (a later fetch / pull brings its content in, and checkout / merge can write package.json, .husky/ …)");
      else if (sub === "clone") out.push("git clone brings in content from a repository given on the command line (it can contain package.json, .husky/, *.sh …)");
      else if (sub === "submodule" && /^(add|set-url)$/.test(rest.find((a) => !a.startsWith("-")) ?? "")) out.push("git submodule " + rest.find((a) => !a.startsWith("-")) + " brings in content from a repository given on the command line and writes .gitmodules");
      if (sub === "worktree" && /^(move|remove)$/.test(rest[0])) {
        out.push(unknown("git worktree " + rest[0] + " changes an entire work tree"));
      } else if (sub === "worktree" && rest[0] === "add") {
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
          if (x.startsWith("-")) {
            if (!x.includes("=") && FETCH_VAL.test(x)) {
              if (hasMultiWordExpansion(ws[k + 2 + m])) out.push(unknown("git " + sub + " option value uses shell expansion"));
              m += 1;
            }
            continue;
          }
          repo = ws[k + 1 + m];
          break;
        }
        const rt = repo === undefined ? undefined : String(repo.text ?? "");
        if (repo !== undefined && (repo.dollar || /:\/\/|^[^\s\/:]+@[^\s:]+:|^[A-Za-z0-9._-]{2,}:|^[.\/\\~]|^[A-Za-z]:[\\/]|[\\/]|^ext::/i.test(rt))) out.push(unknown("git " + sub + " brings in content from a repository given on the command line"));
      }
    } else if (names.some((n) => /^(npm|pnpm|yarn|bun)$/.test(n))) {
      const tool = names.find((n) => /^(npm|pnpm|yarn|bun)$/.test(n));
      // 跳过 --prefix / --cwd / -C / --dir / --location 等全局带值选项再取子命令
      const nonOpt = [];
      for (let m = 0; m < txt.length; m++) {
        const x = txt[m];
        if (x === "--") { nonOpt.push(...txt.slice(m + 1)); break; }
        if (x.startsWith("-")) {
          if (!x.includes("=") && (NPM_VAL_OPTS.test(x) || /^--(cwd|dir|filter|project-folder|config)$/.test(x))) m += 1;
          continue;
        }
        nonOpt.push(x);
      }
      const c0 = (nonOpt[0] ?? "").toLowerCase();
      const c1 = (nonOpt[1] ?? "").toLowerCase();
      if (tool === "yarn") {
        const home = txt.some((x) => x === "-H" || x === "--home");
        if ((c0 === "config" && /^(set|unset|delete)$/.test(c1) && !home) || (c0 === "set" && c1 === "version") || (c0 === "plugin" && /^(import|remove)$/.test(c1)) || (c0 === "policies" && c1 === "set-version")) {
          out.push("writes package-manager config that runs code outside the sandbox (yarn " + c0 + " " + c1 + ": .yarnrc.yml / .yarn/)");
        }
      } else if ((tool === "npm" || tool === "pnpm") && (c0 === "config" || c0 === "c" || (tool === "npm" && (isNpmConfig(c0) || c0 === "set" || c0 === "delete")))) {
        const op = c0 === "set" || c0 === "delete" ? c0 : c1;
        const project = txt.some((x, i) => /^--location=project$/i.test(x) || /^-Lproject$/i.test(x) || ((x === "--location" || x === "-L") && /^project$/i.test(txt[i + 1] ?? "")) || /^--(user|global)config(=|$)/i.test(x));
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
  const sbSegs = sbSegments(command);
  const hasCd = /(^|[^A-Za-z0-9_.-])(cd|pushd|popd|chdir)([^A-Za-z0-9_.-]|$)/.test(command) ||
    sbSegs.some((seg) => sbNames(seg.words[seg.head]).some((n) => /^(cd|pushd|popd|chdir)$/.test(n)));
  const out = [];
  const handle = new Set();
  for (const r of cls.reasons) {
    if (OPAQUE_WRITE_REASON.test(r) || /changes git config/.test(r)) continue; // 上面已经问
    if (/^git /.test(r) && SB_GIT_ASK.test(r)) { out.push(r); continue; }
    if (sandboxEnvRisk(r)) { out.push(unknown(r)); continue; }
    if (/^defines a function$/.test(r)) { if (hasCd) out.push(unknown("a function body runs after a cd")); continue; }
    // Windows 上 package.json::$DATA、.git::$INDEX_ALLOCATION\\hooks、C:x 这类带冒号的写目标：分类器按「工作区外」处理，
    // 实际却落在工作区里（沙箱不拦）→ 不能当工作区外放过
    if (/^writes outside the workspace/.test(r) && sbColonTarget(command, r)) { out.push(unknown("a write target with a drive-relative or NTFS-stream ':' path")); continue; }
    if (SB_IGNORE.some((re) => re.test(r))) continue;
    // node --test / node --run <script>：必须整条命令里每个无脚本的 node 段都匹配，且不含写入/预加载/代码执行选项
    if (/^(node|nodejs) reads its program from stdin or a hidden source$/.test(r) && !/[<|]/.test(command)) {
      const nodeSegs = sbSegments(command).filter((s) => sbNames(s.words[s.head]).some((n) => /^(node|nodejs)$/.test(n)));
      const unsafeNodeOpt = /^--?(eval|print|require|import|loader|experimental-loader|preload|env-file|env-file-if-exists|redirect-warnings|cpu-prof-dir|cpu-prof-name|heap-prof-dir|heap-prof-name|diagnostic-dir|report-directory|report-filename|trace-event-file-pattern|logfile|snapshot-blob|test-reporter-destination|test-reporter|inspect|inspect-brk|inspect-wait)\b|^-[A-Za-z]*[epr]/i;
      const normNodeOpt = (s) => { if (!s.startsWith("--")) return s; const eq = s.indexOf("="); return eq < 0 ? s.replace(/_/g, "-") : s.slice(0, eq).replace(/_/g, "-") + s.slice(eq); };
      if (nodeSegs.length > 0 && nodeSegs.every((s) => {
        const ws = s.words.slice(s.head + 1);
        const a = ws.map((w) => normNodeOpt(w.text));
        if (ws.some((w) => w.dollar || unsafeNodeOpt.test(normNodeOpt(w.text)))) return false;
        return a.length >= 1 && (/^--test(=|$)/.test(a[0]) || (a[0] === "--run" && a.length >= 2 && /^[\w:.-]+$/.test(a[1])));
      })) continue;
    }
    if (remoteRiskReasons(command).includes(r) || /publish|changes a published package|changes a crate|changes a gem|GitHub release|package\.json scripts/.test(r)) { out.push(r); continue; }
    if (/^command substitution /.test(r)) { handle.add("subst"); continue; }
    if (/^(runs another shell|wrapper command|eval executes|trap executes|find -delete\/-exec\/-fprint$)/.test(r) || /^(source|\.) executes dynamic code|^\. \(source\) executes dynamic code/.test(r) || / is always confirmed$/.test(r) || / with inline code \/ preloaded modules$/.test(r) || / downloads and runs a package$/.test(r)) { handle.add("seg"); continue; }
    out.push(unknown(r));
  }
  if (out.length > 0) return out;
  if (handle.has("subst")) {
    const bodies = substitutionBodies(command);
    if (bodies === undefined) return [unknown("command substitution that cannot be parsed")];
    // 词法器检测到命令替换但提取器返回空（除纯 $((...)) 算术外）：fail-closed，绝不静默放行
    if (bodies.length === 0 && !/\$\(\(/.test(command)) return [unknown("command substitution could not be extracted")];
    const inner = hasCd ? { ...where, cwd: undefined } : where;
    for (const b of bodies) out.push(...sandboxAskReasons(b, inner, depth + 1));
    if (out.length > 0) return out;
  }
  if (!handle.has("seg")) return out;
  // 逐段找第一个要展开的简单命令，改写原文后整条再判（保留 cd 等上下文）
  const rawTokens = lex(String(command)).tokens;
  for (const seg of sbSegments(command)) {
    const hw = seg.words[seg.head];
    if (hw === undefined) continue;
    const names = sbNames(hw);
    const textNames = commandNames(hw.text, hw.text);
    const lc = (textNames.length > 0 && !/^[a-z]:/i.test(hw.text) ? textNames[textNames.length - 1] : names[names.length - 1]) ?? "";
    const args = seg.words.slice(seg.head + 1);
    const last = seg.words[seg.words.length - 1];
    const rewrite = (text, from = hw.start, to = sbEnd(last)) => sandboxAskReasons(command.slice(0, from) + text + command.slice(to), where, depth + 1);
    if (names.includes("source") || names.includes(".") || /^\.[.\s]*$/.test(hw.text)) {
      const segTail = command.slice(hw.start, sbEnd(last) + 2);
      const ti = args[0] && args[0].text === "--" ? 1 : 0;
      const anchor = ti === 1 ? args[0] : hw;
      const anchorIdx = rawTokens.findIndex((t) => t.type === "word" && t.start === anchor.start);
      const nextOp = anchorIdx >= 0 ? rawTokens[anchorIdx + 1] : undefined;
      if (nextOp && nextOp.type === "op" && (nextOp.text === "<(" || nextOp.text === ">(")) {
        return [unknown(lc + " executes commands from process substitution")];
      }
      const target = args[ti];
      if (target === undefined || sbExpands(target) || isFdScript(target.text) || /[<>]\(/.test(segTail)) {
        return [unknown(lc + " executes dynamic or stdin commands")];
      }
      return rewrite(":");
    }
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
        if (sbExpands(args[k])) return [unknown("xargs options use shell expansion")];
        if (x === "--") { k += 1; break; }
        if (!x.startsWith("-")) break;
        if (x === "-I") {
          if (!args[k + 1] || sbExpands(args[k + 1])) return [unknown("xargs -I argument uses shell expansion or is missing")];
          repl = args[k + 1].text;
          k += 1;
          continue;
        }
        if (/^-I./.test(x)) { repl = x.slice(2); continue; }
        if (x === "-i" || x === "--replace") { repl = "{}"; continue; }
        if (/^-i./.test(x)) { repl = x.slice(2); continue; }
        if (/^--replace=/.test(x)) { repl = x.slice(10) || "{}"; continue; }
        // 对齐 xargs.rs / GNU xargs：后出现的 -n/--max-args/-L/-l/--max-lines 会覆盖先前的 -I/-i/--replace，改为末尾追加 stdin 参数
        if (/^(-n|-L|--max-args|--max-lines)$/.test(x)) {
          if (x !== "--max-lines") {
            if (!args[k + 1] || sbExpands(args[k + 1])) return [unknown("xargs option " + x + " argument uses shell expansion or is missing")];
            k += 1;
          }
          repl = undefined;
          continue;
        }
        if (/^(-[nL].|-l\d*$|--max-args=|--max-lines=)/.test(x)) {
          repl = undefined;
          continue;
        }
        if (SB_XARGS.flags.test(x) || SB_XARGS.eq.test(x)) continue;
        if (SB_XARGS.val.test(x)) {
          if (!args[k + 1] || sbExpands(args[k + 1])) return [unknown("xargs option " + x + " argument uses shell expansion or is missing")];
          k += 1;
          continue;
        }
        return [unknown("xargs option " + x + " not understood")];
      }
      if (k >= args.length) return rewrite(":");
      const inner = args.slice(k);
      const text = sbInnerText(inner, repl) + (repl === undefined ? " " + SB_PLACEHOLDER : "");
      return rewrite(text);
    }
    if (names.includes("find") && args.some((t) => /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/.test(t.text))) {
      // 跳过前导选项与搜索路径，定位到表达式起点
      let exprStart = 0;
      const searchPaths = [];
      while (exprStart < args.length) {
        const t = args[exprStart].text;
        if (/^-[HLP]$|^-O\d*$/.test(t)) { exprStart += 1; continue; }
        if (t === "-D") {
          if (exprStart + 1 >= args.length) return [unknown("find -D without an argument")];
          exprStart += 2;
          continue;
        }
        if (t.startsWith("-") || t === "(" || t === "!" || t === ",") break;
        searchPaths.push(args[exprStart]);
        exprStart += 1;
      }
      const FIND_ZERO_ARG = /^(?:[(),!]|-(?:a|and|o|or|not|empty|true|false|print|print0|ls|prune|quit|delete|depth|d|follow|xdev|mount|daystart|noleaf|nowarn|warn|ignore_readdir_race|noignore_readdir_race|readable|writable|executable|nouser|nogroup|version|-version|help|-help))$/;
      const FIND_ONE_ARG = /^-(?:i?(?:name|lname|path|wholename|regex)|regextype|x?type|size|[acm](?:time|min)|used|[ac]?newer|newer[aBcm][aBcmt]|printf|maxdepth|mindepth|perm|user|group|uid|gid|links|inum|samefile|fstype|context)$/;
      const FIND_FILE_WRITE = /^-(?:fprint0?|fprintf|fls)$/;
      const blocks = [];
      let hasDeletePrimary = false;
      for (let k = exprStart; k < args.length; k++) {
        const x = args[k].text;
        if (FIND_FILE_WRITE.test(x)) return [unknown("find -fprint / -fls writes a file")];
        if (x === "-delete") { hasDeletePrimary = true; continue; }
        const m = /^-(exec|execdir|ok|okdir)$/.exec(x);
        if (m) {
          const allowPlus = m[1] === "exec" || m[1] === "execdir";
          const end = args.findIndex((t, j) => j > k && (t.text === ";" || (allowPlus && t.text === "+" && j > k + 1 && args[j - 1].text === "{}")));
          if (end < 0) return [unknown("find -" + m[1] + " without a terminator")];
          const inner = args.slice(k + 1, end);
          if (inner.length === 0) return [unknown("find -" + m[1] + " without a command")];
          const body = sbInnerText(inner, "{}");
          blocks.push("( " + (/dir$/.test(m[1]) ? "cd " + SB_PLACEHOLDER + " && " : "") + body + " )");
          k = end;
          continue;
        }
        if (FIND_ONE_ARG.test(x)) {
          if (k + 1 >= args.length) return [unknown("find " + x + " without an argument")];
          k += 1;
          continue;
        }
        if (FIND_ZERO_ARG.test(x)) continue;
        return [unknown("find option " + x + " not understood")];
      }
      if (hasDeletePrimary) {
        const plat = where.platform ?? process.platform;
        const P = plat === "win32" ? path.win32 : path.posix;
        const roots = searchPaths.length > 0 ? searchPaths : [{ text: ".", bare: ".", dollar: false, quoted: false }];
        const baseDir = hasCd ? undefined : where.cwd;
        // 只豁免能证明在 -delete 之前生效的简单正向过滤。任意目录内均可能有
        // .git/config、hooks 等，不能用单个样例文件名代替整棵树。
        const predicates = args.slice(exprStart).map((a) => a.text);
        if (predicates.some((x) => /^(?:!|[(),]|-(?:not|o|or|i?regex|i?path|i?wholename|exec.*|ok.*|files0-from))$/.test(x))) {
          return [unknown("find -delete has a complex expression")];
        }
        let hasNameFilter = false;
        for (let k = exprStart; k < args.length; k++) {
          const x = args[k].text;
          if (x === "-delete") {
            if (!hasNameFilter) return [unknown("find -delete without a preceding safe name filter")];
            continue;
          }
          if (/^-i?name$/.test(x)) {
            const pat = args[++k];
            if (!pat || hasArgExpansion(pat) || pat.ansiEscape || expansionOf(pat).length) return [unknown("find -delete filter uses shell expansion")];
            const pt = pat.text;
            const glob = globTokens(pt, true);
            if (!glob || EXEC_SAMPLES.some((n) => globMatch(glob, n, true)) ||
                !/^(?:\*|[\w.-]+)\.(?:log|tmp|bak|pyc|o)$/i.test(pt)) {
              return [unknown("find -delete may match protected files")];
            }
            hasNameFilter = true;
          } else if (FIND_ONE_ARG.test(x)) {
            k += 1;
          }
        }
        for (const p of roots) {
          if (hasArgExpansion(p) || expansionOf(p).length > 0 || baseDir === undefined) return [unknown("find -delete search path cannot be determined")];
          const hitSelf = execWriteTarget(p, [baseDir], { ...where, platform: plat }, plat);
          const hitChild = execWriteTarget({ text: P.join(p.text, "x"), bare: P.join(p.text, "x"), dollar: false, quoted: false }, [baseDir], { ...where, platform: plat }, plat);
          if (hitSelf !== undefined || hitChild !== undefined) {
            return ["writes to a path other tools run as code or config outside the sandbox (find -delete " + (hitSelf ?? hitChild) + ")"];
          }
        }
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
        if (sbExpands(t)) return [unknown(lc + " options use shell expansion")];
        if (x === "--" || x === "-") { k += 1; break; }
        if (/^--(norc|noprofile|posix|login|noediting|restricted|verbose|debugger|dump-strings|pretty-print)$/.test(x)) continue;
        if (/^--(rcfile|init-file)$/.test(x)) {
          if (!args[k + 1] || sbExpands(args[k + 1])) return [unknown(lc + " option " + x + " argument uses shell expansion or is missing")];
          k += 1;
          continue;
        }
        if (/^[-+][a-zA-Z]+$/.test(x)) {
          if (/[^ceuxvfnhabkmptBCEHPTlrsoO]/.test(x.slice(1))) return [unknown(lc + " option " + x + " not understood")];
          if (x[0] === "-" && x.includes("c")) cmode = true;
          if (x[0] === "-" && x.includes("s")) stdin = true;
          const oCount = (x.slice(1).match(/[oO]/g) || []).length;
          if (oCount > 0) {
            if (k + oCount >= args.length) return [unknown(lc + " option " + x + " missing argument")];
            for (let j = 1; j <= oCount; j++) {
              if (sbExpands(args[k + j])) return [unknown(lc + " option " + x + " argument uses shell expansion")];
            }
            k += oCount;
          }
          continue;
        }
        if (x.startsWith("-")) return [unknown(lc + " option " + x + " not understood")];
        break;
      }
      if (cmode) {
        const script = args[k];
        if (script === undefined) return [unknown(lc + " -c without a command string")];
        if (sbExpands(script)) return [unknown(lc + " -c script uses shell expansion")];
        return rewrite("( " + script.text + "\n)");
      }
      if (stdin || k >= args.length || isFdScript(args[k].text) || sbExpands(args[k])) return [unknown(lc + " reads its commands from stdin")];
      return rewrite(":"); // bash script.sh：跑工作区里的脚本文件，与 node script.js 一样交给沙箱
    }
    if (names.includes("eval")) {
      if (args.some((t) => t.dollar || t.ansiEscape || expansionOf(t).length > 0)) return [unknown("eval arguments use shell expansion")];
      const script = args[0]?.text === "--" ? args.slice(1) : args;
      return rewrite(script.length ? "{ " + script.map((t) => t.text).join(" ") + "\n}" : ":");
    }
    if (names.includes("trap")) {
      const hasDD = args[0]?.text === "--";
      const trapArgs = hasDD ? args.slice(1) : args;
      const first = trapArgs[0];
      if (first === undefined || (!hasDD && (first.text === "-p" || first.text === "-P" || first.text === "-l"))) {
        /* 列出当前 trap / 信号列表 */
      } else if (trapArgs.length === 1 || first.text === "" || first.text === "-" || /^\d+$/.test(first.text)) {
        if (first.dollar || first.ansiEscape || expansionOf(first).length > 0) return [unknown("trap action uses shell expansion")];
      } else {
        if (first.dollar || first.ansiEscape || expansionOf(first).length > 0) return [unknown("trap action uses shell expansion")];
        // trap 的动作在以后（退出 / 收到信号时）才跑，那时的当前目录不一定是现在的：命令里有 cd 时按目录未知判定
        const r = sandboxAskReasons(first.text, hasCd ? { ...where, cwd: undefined } : where, depth + 1);
        if (r.length) return r;
      }
      return rewrite(":");
    }
    if (names.some((n) => INTERPRETER_RE.test(n)) && cls.reasons.some((r) => r.endsWith(" with inline code / preloaded modules"))) {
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
    const r = policy.resolve({
      session: exec.agent.session,
      ...(exec.parent?.token !== undefined ? { parent: exec.parent.token } : {}),
      ...(mode !== undefined ? { mode } : {}),
    });
    if (!r || typeof r.mode !== "string" || !SANDBOX_MODE_ORDER.includes(r.mode) || typeof r.workspaceRoot !== "string" || r.workspaceRoot === "") return undefined;
    return r;
  } catch (error) {
    return undefined;
  }
}


const signaturesOf = list => (list ?? []).filter(s => typeof s === "string" && s.trim()).map(s => s.toLowerCase());
const allowsCode = (rule, code) => !Array.isArray(rule.allowedExitCodes) || rule.allowedExitCodes.includes(code);

/** 失败的结果是否命中当前后端的拒绝方言（@deepseek-ai/dsh-sandbox matchesSignature）。 */
export function matchesSignature(exitCode, stderr, signatures) {
  if (exitCode === 0 || exitCode === null || exitCode === undefined) return false;
  const text = String(stderr ?? "").toLowerCase();
  return signaturesOf(signatures).some(s => text.includes(s));
}

/** 沙箱 runner 自己失败（命令根本没跑）：@deepseek-ai/dsh-sandbox classifyRunnerFailure。 */
export function classifyRunnerFailure(exitCode, stderr, rules) {
  if (exitCode === null || exitCode === undefined || exitCode === 0) return undefined;
  const lines = String(stderr ?? "").split(/\r?\n/);
  for (const rule of rules ?? []) {
    if (!allowsCode(rule, exitCode)) continue;
    const info = new Set((rule.informationalLines ?? []).map((l) => String(l).toLowerCase()));
    const fatal = signaturesOf(rule.fatalSignatures);
    for (const line of lines) {
      const l = line.toLowerCase();
      if (info.has(l)) continue;
      if (fatal.some((s) => l.includes(s))) return { detail: line };
    }
  }
  return undefined;
}

// 直接扫描原始 stderr，不依赖模型预览、Base64 或落盘。只保留跨块匹配所需的后缀。
// 信息行必须整行相等，故保留最长信息行外加 CR 和一个溢出字符，到换行时再确认命中。
function sandboxDiagnostics(confinement) {
  const denial = signaturesOf(confinement.denialSignatures);
  const rules = (confinement.runnerFailureRules ?? []).map(rule => ({
    rule, fatal: signaturesOf(rule.fatalSignatures),
    info: new Set((rule.informationalLines ?? []).map(line => String(line).toLowerCase())),
    pending: false, matched: false,
  }));
  let width = 1;
  for (const s of denial) width = Math.max(width, s.length);
  for (const { fatal, info } of rules) {
    for (const s of fatal) width = Math.max(width, s.length);
    for (const s of info) width = Math.max(width, s.length + 2);
  }
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let suffix = "", line = "", denied = false;
  const endLine = text => {
    for (const rule of rules) {
      if (rule.pending && !rule.info.has(text)) rule.matched = true;
      rule.pending = false;
    }
    line = "";
  };
  const scan = chunk => {
    if ((!denial.length || denied) && !rules.length) return;
    const text = decoder.decode(chunk, { stream: chunk !== undefined }).toLowerCase();
    if (!denied && denial.length) {
      const whole = suffix + text;
      denied = denial.some(s => whole.includes(s));
      suffix = whole.slice(-width);
    }
    if (!rules.length) return;
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      const part = line + text.slice(start, nl < 0 ? undefined : nl);
      for (const rule of rules) {
        if (!rule.matched && !rule.pending) rule.pending = rule.fatal.some(s => part.includes(s));
      }
      line = part.slice(-width);
      if (nl < 0) break;
      endLine(line.endsWith("\r") ? line.slice(0, -1) : line);
      start = nl + 1;
    }
  };
  return {
    push: scan,
    finish(code) {
      scan();
      endLine(line);
      return {
        denied: code !== 0 && denied,
        runnerFailed: code !== 0 && rules.some(r => r.matched && allowsCode(r.rule, code)),
      };
    },
  };
}

/**
 * 仅去重日志。一次调用的启动故障或输出不能改变其他调用的隔离策略。
 */
export class SandboxState {
  constructor(log) {
    this.log = log;
    this.logged = new Set();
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
export function sandboxRoute(ctx, cfg, exec) {
  if (cfg.sandbox === "off") return { kind: "fallback", reason: "config.sandbox=off (or DSH_FL_BASH_SANDBOX=0)" };
  const sandbox = serviceOf(ctx, exec, "sandbox");
  if (sandbox === undefined || typeof sandbox.confine !== "function") return { kind: "fallback", reason: "no ctx.sandbox provider in this composition" };
  const policy = sandboxPolicyOf(ctx, exec);
  if (policy === undefined) return { kind: "fallback", reason: "could not resolve the session sandbox policy (no agent / ctx.sandboxPolicy)" };
  return { kind: policy.mode === "danger-full-access" ? "direct" : "confined", mode: policy.mode, policy, sandbox };
}

// ── 工具定义 ────────────────────────────────────────────────────────────────────────────────
export const DESCRIPTION = [
  "Run Bash on Windows via bundled flash-sh. Use workdir (not cwd), ls, grep, $VAR and 2>/dev/null instead of CMD syntax.",
  "For PowerShell use outer single quotes: powershell -NoProfile -Command '$p=Get-Location; $p.Path'. Bash expands $p and $_ inside double quotes. Avoid -Command - (no interactive stdin).",
  "Shell and workdir accept C:/x, /c/x and /tmp. pwd/mktemp/realpath print /c/... paths. Never embed /tmp/x or /c/x in Python/Node code. Pass a separate quoted path argument for flash-sh to convert, or use C:/x in code.",
  "Example: python -c 'import sys; print(open(sys.argv[1], encoding=\"utf-8\").readline())' \"/tmp/a b.txt\"",
  "Supports pipes, redirects, <<'EOF', substitutions, globs, loops, functions, arrays, [[ ]], set -euo pipefail and trap. No fg/bg. bash/sh self-forward to flash-sh.",
  "Built-in subsets include ls cat head tail wc sort uniq cut tr grep sed awk jq diff find xargs mkdir rm cp mv tee env date mktemp readlink expand base64 sha256sum timeout. Windows apps run via PATH.",
  "Fresh shell per call with host-managed DSH_*. Invalid UTF-8 output includes a byte count and inline base64 or a file path when available. Check pipeDrainTruncated for missing trailing output after exit. Read exitCode/stdout/stderr directly without appending exit checks.",
  "May run under the DSH file sandbox: a blocked write shows `[sandbox: file access denied under <mode> mode]`; do not work around it,",
  "retry with sandbox_permissions + justification (on run_code when available, otherwise on fl_bash) or keep writes in the workspace.",
].join(" ");

// PTC 调用成功也可能包含子命令失败（例如管道的最后一段成功）。
// 仅返回固定分类，不把命令、路径或程序输出带入下一步提示，也不改变工具结果和审批。
const PS_FAILURE = /^[ \t]*(?:\+[ \t]*)?(?:CategoryInfo[ \t]*:[ \t]*ParserError\b|FullyQualifiedErrorId[ \t]*:[ \t]*CommandNotFoundException\b|ParserError:)/im;
const MISSING_NATIVE_PATH = /^(?:FileNotFoundError: \[Errno 2\]|Error: ENOENT:)[^\r\n'"]*['"](\/(?:tmp|[a-z])\/[^'"\r\n]+)['"]/im;

export function diagnoseCommand(command, value) {
  if (typeof command !== "string" || command.length > 32768 || !Number.isInteger(value?.exitCode) ||
      value.timedOut || value.error || value.sandbox?.denied || typeof value.stderr !== "string" || typeof value.stdout !== "string") return;
  const signals = text => {
    const tail = text.slice(-8192);
    const ps = PS_FAILURE.test(tail);
    const missing = MISSING_NATIVE_PATH.exec(tail)?.[1];
    return ps || missing ? { ps, missing } : undefined;
  };
  const stderr = signals(value.stderr);
  const merged = command.includes("2>&1") ? signals(value.stdout) : undefined;
  if (!stderr && !merged) return;
  // 复用分类器的分词与命令边界，跳过注释、echo 参数、heredoc 正文等非命令文本。
  for (const { words, head, redirs } of sbSegments(command)) {
    const redirected = redirs.some(t => t.text === "1" && command.slice(t.start - 3, t.start) === "2>&");
    const signal = redirected ? merged : stderr;
    if (!words[head] || !signal) continue;
    const program = path.win32.basename(words[head].text).replace(/\.exe$/i, "").toLowerCase();
    const args = words.slice(head + 1);
    if (signal.ps && (program === "powershell" || program === "pwsh")) {
      const i = args.findIndex(t => /^-(command|c)$/i.test(t.text));
      if (i < 0) continue;
      const script = args[i + 1];
      if (script?.raw?.startsWith('"') && script.dollar && /\$[a-z_{]/i.test(script.text)) {
        return "powershell-quoting";
      }
    } else if (signal.missing && (program === "node" || /^(?:py|python(?:3(?:\.\d+)?)?)$/.test(program))) {
      const flag = program === "node" ? /^(?:-e|--eval|-p|--print)$/ : /^-c$/;
      const i = args.findIndex(t => flag.test(t.text));
      if (i >= 0 && args[i + 1]?.text.includes(signal.missing)) return "native-path";
    }
  }
}

export const OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: false,
  required: ["exitCode", "stdout", "stderr", "timedOut", "truncated"],
  properties: {
    exitCode: { type: "integer" },
    stdout: { type: "string" },
    stderr: { type: "string" },
    timedOut: { type: "boolean" },
    timeoutInfo: {
      type: "object", additionalProperties: false,
      required: ["elapsedMs", "idleMs", "stdoutBytes", "stderrBytes"],
      properties: {
        elapsedMs: { type: "integer" }, idleMs: { type: "integer" },
        stdoutBytes: { type: "integer" }, stderrBytes: { type: "integer" },
      },
    },
    truncated: { type: "boolean" },
    spillPath: { type: "string" },
    stderrSpillPath: { type: "string" },
    encoding: { type: "string", enum: ["raw"] },
    stdoutBytes: { type: "integer" },
    stderrBytes: { type: "integer" },
    stdoutInvalidUtf8: { type: "boolean" },
    stderrInvalidUtf8: { type: "boolean" },
    pipeDrainTruncated: { type: "boolean" },
    error: { type: "string" },
    sandbox: {
      type: "object",
      additionalProperties: false,
      required: ["mode", "denied"],
      properties: { mode: { type: "string" }, denied: { type: "boolean" }, enforcement: { type: "string" }, escalation: { type: "boolean" } },
    },
  },
});

function renderRawStream(name, bytes, base64, file) {
  if (!bytes) return "";
  const source = file ? "file: " + file : base64 ? "base64: " + base64 : "unavailable";
  return "[raw " + name + " (" + bytes + " bytes) " + source + "]";
}

export function renderResult(v) {
  if (v.kind === "promoted") return ["Still running as job " + v.jobId + " (job_output / job_kill)", v.output].filter(Boolean).join("\n");
  if (v.kind === "background") return "Started background job " + v.jobId + " (job_output / job_kill)";
  const raw = v.encoding === "raw";
  let body = raw ? [
    renderRawStream("stdout", v.stdoutBytes, v.stdout, v.spillPath),
    renderRawStream("stderr", v.stderrBytes, v.stderr, v.stderrSpillPath),
  ].filter(Boolean).join("\n") : v.stdout ?? "";
  if (!raw && v.stderr) {
    if (body.length > 0 && !body.endsWith("\n")) body += "\n";
    body += "[stderr]\n" + v.stderr;
  }
  if (body.length === 0) body = "(no output)";
  return [body, ...resultMarks(v)].join("\n");
}

function resultMarks(v, streamed = false, includeFiles = true) {
  const raw = v.encoding === "raw";
  const marks = [];
  // raw 和非 UTF-8 的说明已包含路径，不能再宣称这条流保留了头尾。
  const files = raw || !includeFiles ? [] : [!v.stdoutInvalidUtf8 && v.spillPath, !v.stderrInvalidUtf8 && v.stderrSpillPath].filter(Boolean);
  if (v.truncated && !streamed) {
    if (raw || v.stdoutInvalidUtf8 || v.stderrInvalidUtf8 || v.error) {
      marks.push("[output truncated" + (files.length ? "; saved output: " + files.join(" , ") : "") + "]");
    } else {
      marks.push("[output truncated (head and tail kept); full output: " + (files.length ? files.join(" , ") : "(unavailable)") + "]");
    }
  } else if (files.length) {
    // 路径展示与截断分开：非 UTF-8 原文落盘、但未超过 maxOutputBytes 时也要给出恢复路径。
    marks.push((v.error ? "[saved output (may be partial): " : "[full output: ") + files.join(" , ") + "]");
  }
  if (v.error) marks.push("[error: " + v.error + "]");
  if (v.timedOut) marks.push("[timed out; process tree killed]");
  if (v.timedOut && v.timeoutInfo) {
    const t = v.timeoutInfo;
    marks.push("[elapsed " + t.elapsedMs + " ms, last output " + t.idleMs + " ms ago, stdout " + t.stdoutBytes + " bytes, stderr " + t.stderrBytes + " bytes]");
  }
  if (!streamed && v.exitCode !== 0) marks.push("[exit code: " + v.exitCode + "]");
  if (v.sandbox && v.sandbox.denied) {
    marks.push(sandboxDenialMarker(v.sandbox.mode));
    if (v.sandbox.escalation) marks.push(ESCALATION_HINT);
  }
  return marks;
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

function executionEnv(ctx, exec) {
  const shellEnv = serviceOf(ctx, exec, "shellEnv");
  let env;
  try {
    env = childEnv(process.env, typeof shellEnv?.collect === "function" ? shellEnv.collect(exec) : undefined);
  } catch {
    // 贡献项可能包含敏感值。不要透传异常正文，也不能把收集失败当成沙箱故障回退。
    throw new Error("fl_bash: shellEnv.collect failed; the command did not run.");
  }
  // 直启和待命帧共用本次调用的副本。仅调整 Python 管道编码，保留文件默认编码和宿主显式设置。
  if (process.platform === "win32" && !Object.keys(env).some(k => k.toUpperCase() === "PYTHONIOENCODING")) {
    env.PYTHONIOENCODING = "utf-8";
  }
  return env;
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
      const dir = await prepare(exec.signal, () => service.ensure(exec.agent, exec.signal));
      if (typeof dir === "string" && dir.length > 0) return dir;
      throw new Error("fl_bash: working directory is unavailable");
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
    const r = policy.resolve({
      session: exec.agent.session,
      ...(exec.parent?.token !== undefined ? { parent: exec.parent.token } : {}),
    });
    return r && typeof r.mode === "string" && SANDBOX_MODE_ORDER.includes(r.mode) ? r.mode : undefined;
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


/** 审批闸：返回时表示可以执行；任何异常路径都抛错（＝不执行）。 */
export async function gate(ctx, cfg, exec, command, where, memory, log, opts = {}) {
  const mode = sandboxModeOf(ctx, exec);
  if (!needsApproval(cfg.approval, mode)) return { asked: false, mode };
  const modeText = mode === undefined ? "unknown (could not read the session permission mode)" : mode;
  // [perf] 只读结果只在「会话模式读得到且按会话记忆」时用得上；否则跳过只读判定（readOnly 恒为 false，只会更严）
  const wantReadOnly = mode !== undefined && cfg.approvalMemory === "session";
  const cls = classifyCommand(command, wantReadOnly ? where : { ...where, readOnly: false });
  const session = exec && exec.agent ? exec.agent.session : undefined;
  // 只读免审批：会话模式必须读得到（拿不到 → 照旧审批）；approvalMemory=off（每次都问）时不放行
  if (cls.readOnly && mode !== undefined && cfg.approvalMemory === "session") return { asked: false, mode, readOnly: true };
  // 按会话模式分桶记忆，且 read-only 会话永不记住写特征 >@*，防止从 workspace-write 降级后沿用旧写许可
  const rulesAll = approvalRules(cls);
  const canRememberWrite = mode !== "read-only" || !rulesAll.some((r) => r.startsWith("feat:>@"));
  const remember = wantReadOnly && cls.cacheable && session !== undefined && canRememberWrite;
  const rules = remember ? rulesAll : [];
  if (remember && memory.hasAll(session, rules, mode)) return { asked: false, mode, remembered: cls.key };
  const fallbackCause = typeof opts?.fallbackNote === "string" && opts.fallbackNote.trim() !== "" ? "; " + opts.fallbackNote.trim() : "";
  const approval = serviceOf(ctx, exec, "approval");
  if (approval === undefined || typeof approval.request !== "function" || !exec || exec.agent === undefined) {
    throw new Error("fl_bash: not run — this call needs user approval (session mode: " + modeText + "; fl_bash is not sandboxed" + fallbackCause + ") but no approval channel is available");
  }
  const scopeNote = remember
    ? "Approving also stops asking, for the rest of this session, about " +
      [(() => { const hs = [...cls.heads, ...(cls.subcommands ?? [])]; return hs.length ? "the command" + (hs.length > 1 ? "s " : " ") + hs.join(", ") : ""; })(), [...cls.features.filter((f) => f === "|"), ...(cls.boundFeatures ?? [])].map((f) => { const at = f.indexOf("@"); return at > 0 ? (FEATURE_TEXT[f.slice(0, at)] ?? f.slice(0, at)) + " by " + f.slice(at + 1) : FEATURE_TEXT[f] ?? f; }).join(", ")].filter(Boolean).join(" and ") +
      ": later commands using only approved names, features and file targets run without asking (dangerous commands are still confirmed every time)."
    : "This command will be confirmed every time" + (cls.reasons.length ? ": " + cls.reasons.join("; ") : "") + ".";
  const rootBefore = sessionRootOf(ctx, exec);
  let outcome;
  try {
    outcome = await prepare(exec.signal, () => approval.request({
      agent: exec.agent,
      toolName: TOOL_NAME,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      ...approvalText({ kind: "fallback", command, detail: "fl_bash runs outside the DSH sandbox (session mode: " + modeText + fallbackCause + "). " + scopeNote, reasons: [...(() => { try { return remoteRiskReasons(command); } catch (error) { return []; } })(), ...cls.reasons], remember,
        scope: {
          names: [...cls.heads, ...cls.subcommands],
          features: [...cls.features.filter(f => f === "|"), ...cls.boundFeatures],
          fileTargets: cls.redirections.length > 0 || cls.fileWrites.length > 0,
        }, mode }),
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
    }));
  } catch (error) {
    exec.signal?.throwIfAborted();
    throw new Error("fl_bash: not run — the approval request failed (" + errorText(error) + "); fl_bash refuses to run without an explicit approval");
  }
  if (outcome !== "allowed-once") {
    throw new Error("fl_bash: not run — approval " + String(outcome) + " (session mode: " + modeText + "; fl_bash is not sandboxed" + fallbackCause + ")");
  }
  exec.signal?.throwIfAborted?.();
  const modeAfter = sandboxModeOf(ctx, exec);
  if (mode !== undefined && modeAfter === undefined) {
    throw new Error("fl_bash: not run — the session sandbox policy became unavailable while approval was pending");
  }
  if (mode !== undefined && modeAfter !== undefined && SANDBOX_MODE_ORDER.indexOf(modeAfter) < SANDBOX_MODE_ORDER.indexOf(mode)) {
    throw new Error("fl_bash: not run — the session sandbox mode tightened while approval was pending (" + mode + " → " + modeAfter + ")");
  }
  const rootAfter = sessionRootOf(ctx, exec);
  if (rootBefore !== undefined && rootAfter !== rootBefore) {
    throw new Error("fl_bash: not run — the session workspace root changed while approval was pending");
  }
  const effMode = modeAfter ?? mode;
  const canSave = remember && (effMode !== "read-only" || !rules.some((r) => r.startsWith("feat:>@")));
  if (canSave && memory.addAll(session, rules, effMode) && log) log("info", "session approval remembered for: " + rules.join(", "));
  return { asked: true, mode: effMode, remembered: canSave ? cls.key : undefined };
}

// 输出捕获、待命池与 runFlashSh 已拆至 ./fl-bash/spill.js 与 ./fl-bash/standby.js

function nativeDrivePath(value) {
  return isMsysDrive(value) ? value[1].toUpperCase() + ":" + (value.slice(2) || "\\") : value;
}

// 解析 workdir（兼容 MSYS /d/x；拒绝不在当前共享根下的 UNC/设备路径与 Windows 盘符相对/根相对路径，防触发隐式 SMB 认证或意外目录）
export function resolveWorkdir(workdir, base, workspace, platform = process.platform, tmpdir = os.tmpdir(), homedir = os.homedir()) {
  if (typeof workdir !== "string" || workdir.trim() === "") return base;
  const win = platform === "win32";
  const P = win ? path.win32 : path.posix;
  let wd = workdir;
  if (wd === "~" || wd.startsWith("~/") || (win && wd.startsWith("~\\"))) {
    wd = P.join(win ? nativeDrivePath(homedir) : homedir, wd.slice(2) || ".");
  }
  // win32.join 会先把 /F/... 折成根相对路径，必须在拼接子目录之前转换盘符。
  if (win && (wd === "/tmp" || wd.startsWith("/tmp/"))) wd = P.join(nativeDrivePath(tmpdir), wd.slice(4) || ".");
  else if (win) wd = nativeDrivePath(wd);
  if (win && /^\/(?!\/)/.test(wd)) {
    throw new Error("fl_bash: ambiguous POSIX-style workdir on Windows (use /c/... or C:\\... or a relative path): " + workdir);
  }
  if (win && (/^[A-Za-z]:(?![\\/])/.test(wd) || /^\\(?!\\)/.test(wd))) {
    throw new Error("fl_bash: ambiguous drive-relative or root-relative workdir on Windows (use C:\\... or a relative path): " + workdir);
  }
  const cwd = P.isAbsolute(wd) ? P.resolve(wd) : P.resolve(base, wd);
  if (win && isUncLike(cwd)) {
    const rel = typeof workspace === "string" && isUncLike(workspace) ? P.relative(P.resolve(workspace), cwd) : "..";
    if (rel.startsWith("..") || P.isAbsolute(rel)) throw new Error("fl_bash: workdir on a network share or device path outside the workspace is not allowed: " + cwd);
  }
  return cwd;
}

// 检测 OS 真实目录作为子进程 cwd（临时置 process.noAsar=true 绕过 Electron asar 虚拟层，防 spawn ENOENT）
export function isUsableWorkdir(p) {
  if (typeof p !== "string" || p === "") return false;
  const had = Object.prototype.hasOwnProperty.call(process, "noAsar");
  const prev = process.noAsar;
  let toggled = false;
  try {
    process.noAsar = true;
    toggled = true;
  } catch (error) {}
  try {
    return fs.statSync(p).isDirectory();
  } catch (error) {
    return false;
  } finally {
    if (toggled) {
      try {
        if (had) process.noAsar = prev;
        else delete process.noAsar;
      } catch (error) {
        try { process.noAsar = prev; } catch (e2) {}
      }
    }
  }
}

const hasJobsApi = (j) => typeof j?.start === "function" && typeof j?.kill === "function";

// The registry can be global while a preset omits or restricts its job tools.
// Only hand off work that this agent can still inspect and cancel.
function canManageJob(ctx, exec, jobs) {
  const agent = exec.agent;
  if (typeof agent?.id !== "string" || !agent.id || !hasJobsApi(jobs)) return false;
  const tools = serviceOf(ctx, exec, "tools");
  try {
    return !!(tools?.get?.("job_output", agent) && tools.get("job_kill", agent));
  } catch {
    return false;
  }
}

function canPromote(ctx, exec, jobs) {
  return canManageJob(ctx, exec, jobs)
    && ["wait", "detach", "remove", "read"].every(key => typeof jobs[key] === "function");
}

export function toolDefinition(ctx, cfg, bin, opts = {}) {
  const supportsJobs = opts.supportsJobs ?? hasJobsApi(serviceOf(ctx, null, "jobs"));
  const promote = supportsJobs && cfg.promoteOnTimeout === true;
  const known = ["command", "workdir", "timeoutMs", "encoding", "description", "sandbox_permissions", "justification", "run_in_background"];
  const memory = opts.memory ?? new SessionApprovals();
  const log = opts.log;
  const standbyPool = opts.standbyPool ?? null;
  const sandboxStandbyPool = opts.sandboxStandbyPool ?? null;
  const sandboxState = opts.sandboxState ?? new SandboxState(log);
  const runPlain = async (options, env, pool = standbyPool) => {
    const r = await runFlashSh(bin, { ...options, env, standbyPool: pool });
    if (isSpawnFailed(r) && !isUsableWorkdir(options.cwd)) throw new Error("fl_bash: workdir is not an existing directory: " + options.cwd);
    return r;
  };
  return {
    name: TOOL_NAME,
    description: DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Bash command or multi-line script to run." },
        workdir: { type: "string", description: "Working directory (absolute, or relative to the session workspace). Defaults to the workspace." },
        ...(supportsJobs ? { run_in_background: { type: "boolean", description: promote
          ? "True starts a job immediately, false waits in the foreground. Omit to wait " + cfg.foregroundWaitMs + " ms. If still running, kind=promoted returns jobId and output so far, no exitCode. Continue with job_output or job_kill; do not restart."
          : "Return a DSH jobId immediately. Use job_output, job_list or job_kill. Same timeout. Raw streams appear on completion." } } : {}),
        timeoutMs: { type: "number", description: promote
          ? "Total execution limit in ms, including time in the background. Default and cap in automatic mode: " + cfg.maxTimeoutMs + ". Otherwise defaults to " + cfg.timeoutMs + "."
          : "Timeout in ms (default " + cfg.timeoutMs + ", max " + cfg.maxTimeoutMs + "); the whole process tree is killed on expiry." },
        encoding: { type: "string", enum: [...OUTPUT_ENCODINGS], description: "Output only (default " + cfg.encoding + "). raw returns base64 in stdout/stderr or original bytes at spillPath/stderrSpillPath." },
        description: { type: "string", description: "Optional short human-readable description." },
        sandbox_permissions: { type: "string", enum: [...ESCALATION_TARGETS], description: "The narrowest wider sandbox mode for a one-shot retry of the exact command the sandbox just denied; the retry asks the user for approval." },
        justification: { type: "string", description: "Required with sandbox_permissions: one sentence for the user explaining why this exact command needs the wider access. Use the language of the user\u2019s current request." },
      },
      required: ["command"],
      additionalProperties: false,
    },
    // 宿主协作式上限包含硬杀宽限和退出排空时间，默认仍多留 10 秒。
    timeoutMs: cfg.maxTimeoutMs + Math.max(10000, GUARD_GRACE_MS + (cfg.exitDrainGraceMs ? cfg.exitDrainMaxMs : 0) + 1000),
    output: {
      schema: supportsJobs ? { oneOf: [OUTPUT_SCHEMA, BACKGROUND_SCHEMA, ...(promote ? [PROMOTED_SCHEMA] : [])] } : OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: "text", text: renderResult(value) }],
    },
    async execute(args, exec = {}) {
      const activation = opts.currentActivation?.();
      const canWarm = () => !opts.currentActivation || (activation !== undefined && activation === opts.currentActivation());
      const a = args !== null && typeof args === "object" ? args : {};
      const extra = Object.keys(a).filter((k) => !known.includes(k));
      if (extra.length > 0) throw new Error("fl_bash: unknown argument(s) " + extra.join(", ") + "; accepted: " + known.join(", "));
      if (typeof a.command !== "string" || a.command.trim() === "") throw new Error("fl_bash: command must be a non-empty string");
      if (a.run_in_background !== undefined && typeof a.run_in_background !== "boolean") throw new Error("fl_bash: run_in_background must be boolean");
      const background = a.run_in_background === true;
      if (background && !supportsJobs) throw new Error("fl_bash: background jobs unavailable in this host");
      if (background && !canManageJob(ctx, exec, serviceOf(ctx, exec, "jobs"))) {
        throw new Error("fl_bash: background execution requires a live agent with job_output and job_kill");
      }
      const encoding = a.encoding === undefined ? cfg.encoding : a.encoding;
      if (!OUTPUT_ENCODINGS.includes(encoding)) throw new Error("fl_bash: encoding must be utf-8 or raw");
      const justification = a.sandbox_permissions === undefined && typeof a.justification === "string" && a.justification.trim() === "" ? undefined : a.justification;
      if (a.sandbox_permissions !== undefined && (typeof a.sandbox_permissions !== "string" || !ESCALATION_TARGETS.includes(a.sandbox_permissions))) {
        throw new Error("fl_bash: invalid sandbox_permissions: expected one of " + ESCALATION_TARGETS.join(" / "));
      }
      if (justification !== undefined && typeof justification !== "string") {
        throw new Error("fl_bash: invalid justification: expected a string");
      }
      const route = sandboxRoute(ctx, cfg, exec);
      // 对齐原生 dsh-tool-bash：申请的模式等于当前生效模式且未给 justification 时按无操作处理；其余配对严格校验。
      if (!(route.kind !== "fallback" && a.sandbox_permissions !== undefined && a.sandbox_permissions === route.policy.mode && justification === undefined)) {
        validateEscalationArgs(a.sandbox_permissions, justification);
      }
      // Choose the hard deadline before building the sandbox argv or standby frame.
      // Only the DSH wait expires at foregroundWaitMs. Never restart the command.
      const automatic = promote && a.run_in_background === undefined && canPromote(ctx, exec, serviceOf(ctx, exec, "jobs"));
      const defaultTimeout = automatic ? cfg.maxTimeoutMs : cfg.timeoutMs;
      let timeoutMs = a.timeoutMs === undefined ? defaultTimeout : a.timeoutMs;
      if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("fl_bash: timeoutMs must be a positive number");
      timeoutMs = Math.min(timeoutMs, cfg.maxTimeoutMs);
      const foregroundWaitMs = automatic && cfg.foregroundWaitMs < timeoutMs ? cfg.foregroundWaitMs : undefined;
      const managed = background || foregroundWaitMs !== undefined;
      if (opts.signalFor) {
        const signal = opts.signalFor(exec.agent, exec.signal);
        signal.throwIfAborted();
        exec = { ...exec, signal };
      }
      const workspace = await resolveCwd(ctx, exec);
      exec.signal?.throwIfAborted?.();
      const base = workspace ?? process.cwd();
      // flash-sh 在 Windows 上按 TMPDIR、TMP、TEMP 解析 /tmp。workspace-write
      // 还可能在 confine 返回时指定本次私有目录，在那之前不要 stat 宿主同名子目录。
      const hostTemp = process.platform === "win32" ? nativeDrivePath(process.env.TMPDIR || process.env.TMP || os.tmpdir()) : os.tmpdir();
      const tempWorkdir = process.platform === "win32" && typeof a.workdir === "string" && /^\/tmp(?:\/|$)/.test(a.workdir);
      const cwd = resolveWorkdir(a.workdir, base, workspace, process.platform, hostTemp);
      const checkDirectory = dir => {
        if (!isUsableWorkdir(dir)) throw new Error("fl_bash: workdir is not an existing directory: " + dir);
        return dir;
      };
      // 工作区边界以会话根 workspaceRoot 为准（不受 working_directory 切换放宽）
      const root = sessionRootOf(ctx, exec) ?? workspace;
      // 退回路线取两者的交集（只有同时在会话根和当前工作目录里才算工作区内）；沙箱路线两边各判一次取并集。都只会比以前更严。
      const narrow = narrowerWorkspace(root, workspace);
      const syntaxMistake = detectBashSyntaxMistake(a.command);
      if (syntaxMistake) throw new Error("fl_bash: bash syntax error — not run: " + syntaxMistake);
      const runOptions = {
        command: a.command, cwd, timeoutMs, maxOutputBytes: cfg.maxOutputBytes, encoding,
        description: typeof a.description === "string" ? a.description.trim().slice(0, 160) : "",
        spillSession: exec.agent?.session, signal: exec.signal, canWarm,
        exitDrainGraceMs: cfg.exitDrainGraceMs, exitDrainMaxMs: cfg.exitDrainMaxMs,
      };
      // All paths reach dispatch after validation and approval. Keep fallback in the same sandbox.
      const dispatch = run => {
        exec.signal?.throwIfAborted();
        if (!managed) return run(runOptions);
        const jobs = serviceOf(ctx, exec, "jobs");
        if (!(background ? canManageJob(ctx, exec, jobs) : canPromote(ctx, exec, jobs))) {
          throw new Error("fl_bash: not run — DSH job controls changed while preparing the command");
        }
        return startBackground(jobs, exec, runOptions, a.description, opts.signalFor, run, {
          resultMarks, renderRawStream, foregroundWaitMs,
          onRefused: () => run({ ...runOptions, timeoutMs: a.timeoutMs === undefined ? Math.min(cfg.timeoutMs, cfg.maxTimeoutMs) : timeoutMs }),
        });
      };
      if (route.kind === "fallback") {
        // ── 退回：沙箱不可用，先按命令分类器审批再校 workdir（P3-2：未审批前不暴露工作区外目录是否存在；sandbox_permissions 忽略）──
        sandboxState.note("info", "fallback:" + route.reason, "sandbox not used, falling back to per-command approval: " + route.reason);
        await gate(ctx, cfg, exec, a.command, { cwd, workspace: narrow, tmpdir: hostTemp }, memory, log);
        checkDirectory(cwd);
        const env = executionEnv(ctx, exec);
        return dispatch(options => runPlain(options, env));
      }
      // ── 沙箱路线：仅对工作区根内的无效 workdir 提前拦截（工作区外路径含 tmpdir 留到审批后再校，防未授权目录探测）；提权时合并敏感原因进单卡 ──
      const standing = { ...route.policy };
      const cwdRelToRoot = typeof standing.workspaceRoot === "string"
        ? path.relative(path.resolve(standing.workspaceRoot), path.resolve(cwd))
        : "..";
      if (!tempWorkdir && (cwdRelToRoot === "" || (!cwdRelToRoot.startsWith("..") && !path.isAbsolute(cwdRelToRoot)))) checkDirectory(cwd);
      let mode = standing.mode;
      const confine = async (argv, commandFrame) => {
        const c = await prepare(exec.signal, () => route.sandbox.confine(argv, { ...standing, mode }, exec.signal));
        exec.signal?.throwIfAborted();
        if (!validConfinement(c)) throw new Error("invalid confinement result (no argv / unknown enforcement)");
        return { ...c, argv: [...c.argv], commandFrame };
      };
      const confineDirect = async (limit = timeoutMs) => {
        const direct = [bin, "--timeout", timeoutSeconds(limit), "-c", a.command];
        if (!needsCommandFrame(direct)) {
          const wrapped = await confine(direct, false);
          if (!needsCommandFrame(wrapped.argv)) return wrapped;
          // 这里只生成了参数，尚未启动任何进程。传输方式变化时由宿主重新包装，绝不改写 runner。
          exec.signal?.throwIfAborted?.();
        }
        return confine([bin, "--standby"], true);
      };
      let preparedConfinement = null;
      let preparedError = null;
      const checkPreparedPolicy = () => {
        exec.signal?.throwIfAborted?.();
        const now = sandboxPolicyOf(ctx, exec);
        if (!now || now.mode !== standing.mode || now.workspaceRoot !== standing.workspaceRoot || now.sessionId !== standing.sessionId) {
          throw new Error("fl_bash: not run — the session sandbox policy changed while preparing the sandbox");
        }
      };
      // [ebf2798 审计 P1-2] 敏感路径按沙箱真正的可写根（会话策略的 workspaceRoot = 会话创建时的 cwd）判，而不是当前工作目录：
      // 模型用 working_directory 工具 cd 到子目录后，`echo x > ../package.json` 以前被当成「写工作区外」放给沙箱，沙箱却允许（仍在根内）。
      const approvalDetails = (cwd, tmpdir) => needsApproval(cfg.approval, standing.mode)
        ? mergeSandboxAskDetails(
            sandboxAskDetails(a.command, { cwd, workspace: standing.workspaceRoot, tmpdir }),
            ...(workspace !== undefined && workspace !== standing.workspaceRoot ? [sandboxAskDetails(a.command, { cwd, workspace, tmpdir })] : []),
          )
        : [];
      const details = approvalDetails(cwd, hostTemp);
      let reasons = details.map((d) => d.reason);
      let escalatedApproved = false;
      if (a.sandbox_permissions !== undefined) {
        mode = await approveEscalation(serviceOf(ctx, exec, "approval"), exec, {
          requestedMode: a.sandbox_permissions,
          justification,
          effectiveMode: standing.mode,
          command: a.command,
          reasons,
        });
        if (mode !== standing.mode) {
          escalatedApproved = true;
          exec.signal?.throwIfAborted?.();
          const now = sandboxPolicyOf(ctx, exec);
          if (!now || now.mode !== standing.mode || now.workspaceRoot !== standing.workspaceRoot) throw new Error("fl_bash: not run — the session sandbox policy changed while the escalation approval was pending");
        }
      }
      if (needsApproval(cfg.approval, standing.mode) && !escalatedApproved) {
        // 有效只读 + 默认审批策略：只有隔离后端明确给出 full 强制时，纯本地写风险才由只读隔离兜底；
        // Windows ACL 是 partial，保守地继续要求审批；远端风险、未知行为和显式 approval=read-only 永不放宽。
        if (mode === "read-only" && cfg.approval === "sandboxed" && details.some((d) => d.localWrite)) {
          // 只准使用本次命令实际核验的隔离。保留同一个 Promise，失败时跳过「沙箱内运行」审批直接进入单次退回审批，避免连弹两窗。
          preparedConfinement = confineDirect();
          let prepared = null;
          try {
            prepared = await preparedConfinement;
          } catch (error) {
            if (exec.signal && exec.signal.aborted) throw error;
            preparedError = error;
          }
          checkPreparedPolicy();
          if (prepared?.enforcement === "full") {
            reasons = details.filter((d) => !d.localWrite).map((d) => d.reason);
          }
        }
        if (reasons.length > 0 && preparedError === null) await askSensitive(reasons);
      }
      async function askSensitive(reasons) {
        const approval = serviceOf(ctx, exec, "approval");
        if (approval === undefined || typeof approval.request !== "function" || exec.agent === undefined) {
          throw new Error("fl_bash: not run — this command needs user approval (" + reasons[0] + ") but no approval channel is available");
        }
        const sandboxDetail = mode === "danger-full-access"
          ? "fl_bash runs outside the DSH sandbox (session mode: " + standing.mode + ", this call escalated to " + mode + "), and this command is confirmed every time: " + reasons.join("; ") + "."
          : "fl_bash runs inside the DSH sandbox (session mode: " + standing.mode + (mode !== standing.mode ? ", this call escalated to " + mode : "") + "), but this command is confirmed every time: " + reasons.join("; ") + ".";
        let outcome;
        try {
          outcome = await prepare(exec.signal, () => approval.request({
            agent: exec.agent,
            toolName: TOOL_NAME,
            ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
            ...approvalText({ kind: "sandbox", command: a.command, detail: sandboxDetail, reasons, mode, standingMode: standing.mode }),
            ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
          }));
        } catch (error) {
          exec.signal?.throwIfAborted();
          throw new Error("fl_bash: not run — the approval request failed (" + errorText(error) + "); fl_bash refuses to run without an explicit approval");
        }
        if (outcome !== "allowed-once") {
          const hint = /with inline code/.test(reasons[0]) ? ". Do not retry the same script using another inline, stdin or heredoc form." : "";
          throw new Error("fl_bash: not run — approval " + String(outcome) + " (" + reasons[0] + ")" + hint);
        }
        exec.signal?.throwIfAborted?.();
        const nowAfter = sandboxPolicyOf(ctx, exec);
        if (!nowAfter || SANDBOX_MODE_ORDER.indexOf(nowAfter.mode) < SANDBOX_MODE_ORDER.indexOf(standing.mode) || nowAfter.workspaceRoot !== standing.workspaceRoot) {
          throw new Error("fl_bash: not run — the session sandbox policy changed while approval was pending");
        }
      }
      if (!tempWorkdir || mode === "danger-full-access") checkDirectory(cwd);
      const env = executionEnv(ctx, exec);
      if (mode === "danger-full-access") {
        // 会话本身是完全访问，或这次升级被批准到完全访问：与原生一样不包裹
        return dispatch(async options => {
          const r = await runPlain(options, env, route.kind === "direct" ? standbyPool : null);
          r.sandbox = { mode, denied: false };
          return r;
        });
      }
      const canSandboxStandby = !managed && !preparedConfinement && sandboxStandbyPool !== null && mode === standing.mode && canWarm() && sandboxStandbyPool.canUse();
      let confinement;
      let takenStandby = null;
      let standbyEnv = env;
      const fallbackAfterConfine = async error => {
        if (exec.signal && exec.signal.aborted) throw error;
        if (preparedConfinement) checkPreparedPolicy();
        // 仅默认审批策略可在启动前退回本次分类审核。后续调用仍重新请求隔离。
        const why = (error && error.code ? error.code + ": " : "") + errorText(error);
        if (cfg.approval !== "sandboxed") throw new Error("fl_bash: SANDBOX_UNAVAILABLE — ctx.sandbox.confine failed (" + why + "); the command did not run.");
        sandboxState.note("warn", "confine:" + why, "ctx.sandbox.confine failed (" + why + "); this call falls back to per-command approval");
        await gate(ctx, cfg, exec, a.command, { cwd, workspace: narrow, tmpdir: hostTemp }, memory, log, { fallbackNote: "sandbox confinement failed: " + why });
        runOptions.cwd = checkDirectory(cwd);
        return dispatch(options => runPlain(options, env));
      };
      const confinedCwd = async sc => {
        checkPreparedPolicy();
        if (!tempWorkdir) return cwd;
        const temp = sandboxStandbyEnv(env, sc.argv, { cold: true }).tempDir ?? hostTemp;
        const effective = resolveWorkdir(a.workdir, base, workspace, process.platform, temp);
        if (temp !== hostTemp && !escalatedApproved) {
          const extra = approvalDetails(effective, temp).map(d => d.reason).filter(reason => !reasons.includes(reason));
          if (extra.length) {
            await askSensitive(extra);
            reasons.push(...extra);
            checkPreparedPolicy();
          }
        }
        return checkDirectory(effective);
      };
      if (preparedError !== null) return fallbackAfterConfine(preparedError);
      if (canSandboxStandby && sandboxStandbyPool.hasReady()) {
        let sc;
        try { sc = await confine([bin, "--standby"], true); }
        catch (error) { return fallbackAfterConfine(error); }
        const envSpec = sandboxStandbyEnv(env, sc.argv);
        const key = sandboxStandbyKey(sc);
        if (envSpec.supported && canWarm() && sandboxStandbyPool.hasReady(key)) {
          runOptions.cwd = await confinedCwd(sc);
          exec.signal?.throwIfAborted();
          if (canWarm()) takenStandby = sandboxStandbyPool.take(key);
          if (takenStandby !== null) {
            confinement = sc;
            standbyEnv = envSpec.env;
          }
        }
      }
      if (takenStandby === null) {
        try { confinement = await (preparedConfinement ?? confineDirect()); }
        catch (error) { return fallbackAfterConfine(error); }
        runOptions.cwd = await confinedCwd(confinement);
      }
      if (preparedConfinement || managed) checkPreparedPolicy();
      return dispatch(runConfined);

      async function runConfined(runOptions) {
        if (runOptions.timeoutMs !== timeoutMs) {
          // A full job registry restored the ordinary foreground deadline.
          // Rebuild the confined argv before spawning. Never edit a host wrapper.
          checkPreparedPolicy();
          confinement = await confineDirect(runOptions.timeoutMs);
          runOptions.cwd = await confinedCwd(confinement);
          checkPreparedPolicy();
        }
        let diagnostics;
        const launch = launchOptions => {
          diagnostics = sandboxDiagnostics(confinement);
          return runFlashSh(bin, {
            ...runOptions, ...launchOptions,
            onData(stream, bytes) {
              if (stream.label === "stderr") diagnostics.push(bytes);
              runOptions.onData?.(stream, bytes);
            },
          });
        };
        let r;
        if (takenStandby !== null) {
          r = await launch({
            env: standbyEnv,
            standbyChild: takenStandby,
            retryRun: async () => {
              let direct;
              try {
                direct = await confineDirect();
              } catch (error) {
                if (exec.signal && exec.signal.aborted) throw error;
                const why = (error && error.code ? error.code + ": " : "") + errorText(error);
                throw new Error("fl_bash: SANDBOX_UNAVAILABLE — ctx.sandbox.confine failed during standby retry (" + why + "); the command did not run.");
              }
              runOptions.cwd = await confinedCwd(direct);
              takenStandby = null;
              confinement = direct;
              return launch({ env, wrap: direct });
            },
          });
        } else {
          r = await launch({ env, wrap: confinement });
        }
        const spawnFailed = isSpawnFailed(r);
        if (spawnFailed && !isUsableWorkdir(runOptions.cwd)) {
          // spawn 失败但 cwd 此时已不可用（如 Electron asar 或并发删除）：归因 workdir，绝不误判沙箱损坏（Issue #102）
          throw new Error("fl_bash: workdir is not an existing directory: " + runOptions.cwd);
        }
        if (spawnFailed) {
          throw new Error("fl_bash: SANDBOX_UNAVAILABLE — could not start the sandbox runner (" + (r.error ?? "spawn failed") + ")");
        }
        // 握手前可以确定脚本未发送。否则 stderr 和退出码也可能来自已执行的命令，
        // 仅在尚未确认隔离成功的冷启动时提示，不自动重试或关闭后续会话的沙箱。
        const { denied, runnerFailed } = diagnostics.finish(r.exitCode);
        const unsent = isFrameUnsent(r);
        if ((unsent || (!takenStandby && !sandboxState.confinedOnce)) && runnerFailed) {
          sandboxState.note("warn", "runner-signature", unsent
            ? "possible sandbox runner failure before handshake; script not sent"
            : "possible sandbox runner failure; command execution is uncertain");
          if (unsent) throw new Error("fl_bash: SANDBOX_UNAVAILABLE — possible sandbox runner failure before handshake; script not sent.");
          throw new Error("fl_bash: SANDBOX_UNAVAILABLE — possible sandbox runner failure. The command may have run; check its effects before retrying.");
        }
        const started = !unsent && !runOptions.signal?.aborted && !isReadFailed(r);
        if (started && !sandboxState.confinedOnce) {
          sandboxState.confinedOnce = true;
          if (log) log("info", "running inside the DSH sandbox (mode " + mode + ", enforcement " + confinement.enforcement + "); per-command approval is off except for sensitive-path writes and force-push / publish");
        }
        if (started && canSandboxStandby && canWarm()) {
          try {
            sandboxStandbyPool.scheduleWarm({ sandbox: route.sandbox, policy: { ...standing, mode }, sessionId: standing.sessionId ?? exec?.agent?.session?.id });
          } catch (error) {}
        }
        r.sandbox = { mode, denied, enforcement: confinement.enforcement, ...(denied && (WIDER_MODES[mode] ?? []).length > 0 ? { escalation: true } : {}) };
        return r;
      }
    },
  };
}

// 进程级协调已拆至 ./fl-bash/coordinator.js（共享 Symbol.for("dsh-flash-sh/presets-intent@1")）

// 创建插件实例（owner 决定协调优先级；独立行先等待 presets 意向表态以防双注册窗口）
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
    let runtime;
    if (cfg.binSource === "env") log("info", "binPath taken from the environment variable DSH_FL_BASH_BIN / DSH_FLASH_SH_BIN=" + cfg.binPath);
    if (d.custom) {
      let digest = "(unreadable)";
      try { digest = sha256File(d.bin); } catch (error) {}
      log("warn", "using a non-bundled flash-sh executable: " + d.bin + " sha256=" + digest + " — make sure you trust it");
    } else {
      // 随包二进制启动完整性校验：与同目录 flash-sh.exe.sha256 比对，缺失、格式异常或不匹配均 fail-closed 拒绝注册
      const shaPath = d.bin + ".sha256";
      try {
        if (!fs.existsSync(shaPath)) {
          log("error", "bundled flash-sh.exe.sha256 is missing; refusing to register fl_bash");
          if (isPresets) setPresetsIntent("none");
          return;
        }
        const expected = (fs.readFileSync(shaPath, "utf8").trim().split(/\s+/)[0] ?? "").toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(expected)) {
          log("error", "bundled flash-sh.exe.sha256 is malformed; refusing to register fl_bash");
          if (isPresets) setPresetsIntent("none");
          return;
        }
        const actual = sha256File(d.bin).toLowerCase();
        if (actual !== expected) {
          log("error", "bundled flash-sh.exe sha256 mismatch (expected " + expected.slice(0, 12) + "…, got " + actual.slice(0, 12) + "…); refusing to register fl_bash");
          if (isPresets) setPresetsIntent("none");
          return;
        }
        if (process.platform === "win32") runtime = stageRuntimeBinary(d.bin, expected);
      } catch (error) {
        log("error", "failed to verify or stage bundled flash-sh.exe sha256 (" + errorText(error) + "); refusing to register fl_bash");
        if (isPresets) setPresetsIntent("none");
        return;
      }
    }
    try {
      const removed = cleanupStaleSpills();
      if (removed.length) log("info", "removed " + removed.length + " stale spill director" + (removed.length === 1 ? "y" : "ies") + " older than 24h");
    } catch (error) {}
    const registry = typeof ctx.get === "function" ? ctx.get("tools") : undefined;
    if (registry === undefined || typeof registry.register !== "function") {
      runtime?.release();
      log("warn", "no tool registry; fl_bash not registered");
      if (isPresets) setPresetsIntent("none");
      return;
    }
    const bin = runtime?.bin ?? d.bin;
    const standbyPool = new StandbyPool(bin, { isBundled: !d.custom });
    const sandboxStandbyPool = new SandboxedStandbyPool(bin, { isBundled: !d.custom });
    // 等待工作区、审批或沙箱期间可能卸载插件或销毁会话。只有同一 agent 的调用共享取消信号。
    const lifetime = new AbortController();
    const agents = new WeakMap();
    function agentLifetime(agent) {
      if (!agent || typeof agent !== "object") return undefined;
      if (!agents.has(agent)) agents.set(agent, new AbortController());
      return agents.get(agent);
    }
    function signalFor(agent, signal) {
      return AbortSignal.any([lifetime.signal, agentLifetime(agent)?.signal, signal].filter(Boolean));
    }
    let activation;
    const endActivation = () => {
      activation = undefined;
      try { standbyPool.evict(); } catch {}
      try { sandboxStandbyPool.evict(); } catch {}
    };
    const shared = { log, standbyPool, sandboxStandbyPool, signalFor, memory: new SessionApprovals(), sandboxState: new SandboxState(log),
      currentActivation: () => activation };
    let definition = toolDefinition(ctx, cfg, bin, shared);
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
          activation = Symbol();
          claim.active = true;
          log("info", "fl_bash registered (" + bin + ")" + (claim.waiting ? " (took over after the other fl_bash went away)" : ""));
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
        endActivation();
        try { if (typeof dispose === "function") dispose(); } catch (error) {}
        dispose = undefined;
        log("info", "fl_bash handed over to " + winner.label + "; this row stays idle");
      },
      yieldTo(winner) {
        claim.waiting = false;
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
      const hint = presetsRowHint(ctx);
      if (st === "claimed") return hint === "absent" || hint === "disabled";
      if (st === "pending" || st === "loading") return false;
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
      activation = undefined;
      unwatch();
      lifetime.abort();
      try { standbyPool.dispose(true); } catch (error) {}
      try { sandboxStandbyPool.dispose(true); } catch (error) {}
      runtime?.release();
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
    // jobs may load after the shell, or unload independently. Keep the same
    // election claim and approval memory when the visible signature changes.
    function refreshJobs(supportsJobs) {
      if (released || !!definition.parameters.properties.run_in_background === supportsJobs) return;
      const previous = definition;
      definition = toolDefinition(ctx, cfg, bin, { ...shared, supportsJobs });
      if (!claim.active) return;
      const prev = dispose;
      dispose = undefined;
      claim.active = false;
      endActivation();
      try { prev?.(); } catch (error) { log("warn", "fl_bash unregister failed: " + errorText(error)); }
      if (released || claim.active) return;
      elect(key);
      if (!released && !claim.active && lookup(registry, TOOL_NAME) === undefined) {
        // 宿主持续拒绝新签名时保留原定义。后台入口运行时仍检查实时 jobs 服务。
        definition = previous;
        claim.activate();
      }
    }
    if (typeof ctx.inject === "function") {
      ctx.inject(["jobs"], jobCtx => {
        refreshJobs(hasJobsApi(jobCtx.jobs));
        jobCtx.effect(() => () => refreshJobs(false));
      });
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
      // 会话销毁时立刻回收该会话的沙箱待命进程与专属溢出目录，避免持有已释放会话的私有临时目录/令牌
      try {
        ctx.on("agent/disposed", (payload) => {
          agentLifetime(payload?.agent)?.abort();
          const sess = payload?.agent?.session ?? payload?.session;
          const sid = sess?.id;
          if (sid !== undefined && sid !== null) sandboxStandbyPool.evictSession(sid);
          if (sess) cleanupSessionSpill(sess);
        });
      } catch (error) {}
    }
  }
  return { name, inject, Config, apply: applyPlugin };
}

const standalone = createPlugin({ owner: "fl-bash" });
export const apply = standalone.apply;
export default standalone;
