/**
 * fl-bash 子进程环境脱敏、文件哈希、进程树终止与沙箱 confine 校验工具（无内部依赖）。
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function errorText(error) {
  return String((error && error.message) || error).split("\n")[0];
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
//   FLASH_SH_NO_APPLETS、FLASH_SH_APPLET、FLASH_SH_SELF_SH、FLASH_SH_FAKE_DEV、FLASH_SH_NO_HOME、
//   FLASH_SH_JQ（非 builtin 的值）以及将来新增的未知 FLASH_SH_*（失败即关闭）。
const SHELL_ENV_KEEP = new Set(["FLASH_SH_READ_BYTES", "FLASH_SH_NO_INPROC", "FLASH_SH_NO_OUTBUF"]);
/** 这个 FLASH_SH_* 变量会不会被 childEnv 剥掉（会改变 flash-sh 的命令查找 / 解析方式）。 */
export function isShellControlEnv(name, value = "") {
  const up = String(name).toUpperCase();
  if (!up.startsWith("FLASH_SH_")) return false;
  if (SHELL_ENV_KEEP.has(up)) return false;
  if (up === "FLASH_SH_JQ" && String(value) === "builtin") return false;
  return true;
}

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

/**
 * 传给 flash-sh 的环境：去掉疑似凭据与改变命令解析的 FLASH_SH_*，并注入 safe.bareRepository=explicit。
 */
export function childEnv(env = process.env) {
  const out = {};
  for (const k in env) {
    if (!Object.prototype.hasOwnProperty.call(env, k)) continue;
    const v = env[k];
    if (v === undefined) continue;
    if (isSecretEnv(k, v)) continue;
    if (isShellControlEnv(k, v)) continue;
    if (GIT_CONFIG_ENV.test(k)) continue;
    out[k] = v;
  }
  return withGitSafeConfig(out, env);
}

/**
 * Windows 上杀整棵进程树的命令：用 %SystemRoot%\System32\taskkill.exe 的绝对路径（不走 PATH，防止被同名程序顶替），
 * 参数 /PID <pid> /T（连同子进程）/F（强制）。
 */
export function taskkillCommand(pid, env = process.env) {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR || "C:\\Windows";
  return { file: path.win32.join(root, "System32", "taskkill.exe"), args: ["/PID", String(pid), "/T", "/F"] };
}

export function killTree(child, how) {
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

/** confine 结果是否可用（与 dsh-ops session-execution 的校验相同：enforcement 必须是 full / partial，argv 非空）。 */
export function validConfinement(c) {
  return Boolean(c && Array.isArray(c.argv) && c.argv.length > 0 && c.argv.every((x) => typeof x === "string") && (c.enforcement === "full" || c.enforcement === "partial"));
}
