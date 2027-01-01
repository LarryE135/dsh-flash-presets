#!/usr/bin/env node
// 包结构与纯函数自检（不需要 DSH、不需要真实 flash-sh 二进制）。
// 在仓库里跑时额外核对与 dsh-flash-presets 的约定；在 npm pack 出来的包里跑时这些项自动跳过。
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pluginDir, "..", "..");
const inRepo = fs.existsSync(path.join(repoRoot, "plugins", "plan-mode-ui", "package.json")) && fs.existsSync(path.join(repoRoot, "lib", "bundle.js"));
let failed = 0;
const ok = (cond, label, extra = "") => {
  if (cond) console.log("  ✓ " + label);
  else {
    failed += 1;
    console.log("  ✖ " + label + (extra ? "  " + String(extra).slice(0, 800) : ""));
  }
};
console.log("unit 自检" + (inRepo ? "（仓库内）" : "（独立包内，跳过与 dsh-flash-presets 的对照项）"));

// ── 包结构 ──────────────────────────────────────────────────────────────
const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
ok(pkg.name === "fl-bash" && /^1\.\d+\.\d+$/.test(pkg.version), "包名/版本 fl-bash@1.x", pkg.version);
ok(pkg.dsh?.bundle?.patch === "./cordis.patch.yml", "dsh.bundle.patch");
ok(JSON.stringify(pkg.dsh?.bundle?.platforms) === '["win32"]', "dsh.bundle.platforms = [win32]（DSH 启动器按 process.platform 准入）");
ok(JSON.stringify(pkg.os) === '["win32"]' && JSON.stringify(pkg.cpu) === '["x64"]', "npm os/cpu = win32/x64（作为 presets 的可选依赖时，非 Windows x64 上 pnpm/npm 跳过、不下载 exe）");
ok(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0, "无运行时依赖（不依赖 zod）");
ok(pkg.peerDependenciesMeta?.["@deepseek-ai/schemastery"]?.optional === true, "schemastery 是可选 peer");
ok(pkg.scripts?.prepare === undefined && pkg.scripts?.postinstall === undefined && pkg.scripts?.install === undefined, "无 install/prepare 脚本（不触发 pnpm allowBuilds）");
for (const f of ["lib", "locale", "vendor", "cordis.patch.yml", "README.md", "LICENSE", "NOTICE", "test", "scripts/check-flash-sh.ps1"]) ok(pkg.files.includes(f) && fs.existsSync(path.join(pluginDir, f)), "files 含且存在：" + f);
// scripts 里引用的每个本地文件都在 files 里（npm pack 之后自洽）
for (const [k, v] of Object.entries(pkg.scripts ?? {})) {
  const refs = [...String(v).matchAll(/(?:^|\s)((?:test|scripts|lib)\/[\w./-]+)/g)].map((m) => m[1]);
  for (const r of refs) ok(fs.existsSync(path.join(pluginDir, r)) && pkg.files.some((f) => r === f || r.startsWith(f.replace(/\/$/, "") + "/")), "scripts." + k + " 引用的 " + r + " 存在且随包发布");
}
const src = fs.readFileSync(path.join(pluginDir, "lib", "index.js"), "utf8");
ok(!/from\s+["']zod["']/.test(src) && !/import\(["']zod["']\)/.test(src), "lib 不 import zod");

// ── 补丁行 ──────────────────────────────────────────────────────────────
const patch = fs.readFileSync(path.join(pluginDir, "cordis.patch.yml"), "utf8");
const row = patch.match(/- insert:\n\s+- id: ([\w-]+)\n\s+name: '([^']+)'\n\s+config:\n\s+enabled: (\w+)/);
ok(row !== null, "补丁有 insert 行");
ok(row && row[1] === "fl-bash-standalone", "实例 id = fl-bash-standalone", row && row[1]);
ok(row && row[2] === pkg.name, "name = 包名");
ok(row && row[3] === "false", "默认 enabled: false");
ok(!/!!js/.test(patch), "补丁不含 !!js");
if (inRepo) {
  const presetsPatch = fs.readFileSync(path.join(repoRoot, "cordis.patch.yml"), "utf8");
  const presetIds = [...presetsPatch.matchAll(/^\s+- id: ([\w-]+)/gm)].map((m) => m[1]);
  ok(!presetIds.includes("fl-bash-standalone") && !presetIds.includes("flash-sh") && !presetIds.includes("flash-sh-standalone"), "dsh-flash-presets 补丁里没有独立包的行 id（不会与单独安装的 fl-bash 撞 id）");
  ok(/- id: fl-bash\n\s+name: 'dsh-flash-presets\/fl-bash'\n\s+config:\n\s+enabled: true/.test(presetsPatch), "dsh-flash-presets 补丁有单独的组件行 id: fl-bash（name dsh-flash-presets/fl-bash，组合包里默认 enabled: true；单独安装仍默认关）");
  ok(!/flashSh:/.test(presetsPatch), "flash-presets 行下不再有 flashSh 子功能");
  for (const lang of ["zh", "en", "ru"]) {
    const a = JSON.parse(fs.readFileSync(path.join(pluginDir, "locale", lang + ".json"), "utf8"));
    const b = JSON.parse(fs.readFileSync(path.join(repoRoot, "locale", "fl-bash", lang + ".json"), "utf8"));
    const off = /默认关|[Oo]ff by default|по умолчанию выключен/i;
    const on = /默认开启|[Oo]n by default|включ[её]н по умолчанию/i;
    ok(a.meta.title === "fl-bash" && b.meta.title === "fl-bash" && off.test(a.meta.description) && on.test(b.meta.description), "插件页标题 fl-bash；单独安装的简介写默认关，组合包的写默认开（locale/" + lang + ".json）");
  }
  const presetsPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  ok(!presetsPkg.optionalDependencies?.["fl-bash"] && presetsPkg.files.includes("vendor/"), "dsh-flash-presets 随包带 fl-bash（files 含 vendor/，不依赖单独的 fl-bash 包）");
  ok(fs.existsSync(path.join(repoRoot, "lib", "fl-bash.js")) && Buffer.compare(fs.readFileSync(path.join(repoRoot, "lib", "fl-bash.js")), fs.readFileSync(path.join(pluginDir, "lib", "index.js"))) === 0, "dsh-flash-presets 的 lib/fl-bash.js 与本包 lib/index.js 逐字节一致（单一来源，scripts/sync-fl-bash.mjs）");
  const planPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "plugins", "plan-mode-ui", "package.json"), "utf8"));
  ok(JSON.stringify(pkg.engines) === JSON.stringify(planPkg.engines), "engines 与 plan-mode-ui 一致", JSON.stringify(pkg.engines));
  const rowSrc = fs.readFileSync(path.join(repoRoot, "lib", "fl-bash-row.js"), "utf8");
  ok(rowSrc.includes("Symbol.for('dsh-flash-sh/presets-intent@1')") && src.includes('Symbol.for("dsh-flash-sh/presets-intent@1")'), "presets 的 fl-bash-row.js 与本包用同一个意向 Symbol（dsh-flash-sh/presets-intent@1）");
}

// ── vendor exe 与 sha256 ────────────────────────────────────────────────
const exe = path.join(pluginDir, "vendor", "win32-x64", "flash-sh.exe");
const shaLine = fs.readFileSync(exe + ".sha256", "utf8").trim();
const digest = crypto.createHash("sha256").update(fs.readFileSync(exe)).digest("hex");
ok(shaLine === digest + "  flash-sh.exe", "vendor exe 与 .sha256 一致", digest);
ok(fs.readFileSync(exe).subarray(0, 2).toString() === "MZ", "exe 是 PE 文件");
const ps1 = fs.readFileSync(path.join(pluginDir, "scripts", "check-flash-sh.ps1"), "utf8");
ok(ps1.includes("$ExpectedSha256 = '" + digest + "'"), "check-flash-sh.ps1 里的期望 sha256 = vendor exe");

// ── Config ──────────────────────────────────────────────────────────────
process.env.DSH_FLASH_SH_NO_SCHEMASTERY = "1";
const mod = await import(pathToFileURL(path.join(pluginDir, "lib", "index.js")).href + "?fallback");
ok(mod.CONFIG_SCHEMA_SOURCE === "fallback", "DSH_FLASH_SH_NO_SCHEMASTERY=1 → 手写 Standard Schema");
const v = mod.Config["~standard"].validate(undefined);
ok(v.value && v.value.enabled === false && v.value.timeoutMs === 120000 && v.value.approval === "sandboxed" && v.value.approvalMemory === "session", "无 config → 默认值", JSON.stringify(v));
ok(mod.validateConfig({ enabled: "yes" }).issues?.length === 1, "enabled 非布尔 → issue");
ok(mod.validateConfig({ timeoutMs: 0 }).issues?.length === 1, "timeoutMs=0 → issue");
ok(v.value?.promoteOnTimeout === false && v.value.foregroundWaitMs === 90000, "#197：默认关闭自动转后台，等待窗口 90 秒");
ok(mod.validateConfig({ promoteOnTimeout: "true" }).issues?.length === 1, "#197：只有布尔开关能启用自动转后台");
ok([0, -1, 1.5, "500", 86400001].every(foregroundWaitMs =>
  mod.validateConfig({ foregroundWaitMs }).issues?.length === 1), "#197：等待窗口为 1 到 86400000 的整数");
ok(mod.configDiff(mod.DEFAULTS, { ...mod.DEFAULTS, promoteOnTimeout: true, foregroundWaitMs: 5000 }).length === 2,
  "#197：独立行与组合包的等待策略冲突可见");
ok(mod.validateConfig({ approval: "always" }).issues?.length === 1, "approval 非法 → issue");
ok(mod.validateConfig({ approvalMemory: "forever" }).issues?.length === 1, "approvalMemory 非法 → issue");
ok(mod.validateConfig({ enabled: true, binPath: "C:\\x\\flash-sh.exe" }).value?.binPath === "C:\\x\\flash-sh.exe", "binPath 透传");
ok(mod.validateConfig({ binPath: "" }).issues === undefined && mod.validateConfig({ binPath: "" }).value.binPath === undefined, "binPath 空字符串 = 未设置（不报错）");
ok(mod.validateConfig({ binPath: "   " }).value?.binPath === undefined, "binPath 全空白 = 未设置");
ok(mod.validateConfig({ binPath: 3 }).issues?.length === 1, "binPath 非字符串 → issue");
delete process.env.DSH_FLASH_SH_NO_SCHEMASTERY;
const mod2 = await import(pathToFileURL(path.join(pluginDir, "lib", "index.js")).href + "?schemastery");
if (mod2.CONFIG_SCHEMA_SOURCE === "schemastery") {
  process.env.DSH_FLASH_SH_NO_SCHEMASTERY = "1";
  process.env.DSH_FL_BASH_NO_SCHEMASTERY = "0";
  const preferred = await import(pathToFileURL(path.join(pluginDir, "lib", "index.js")).href + "?preferred");
  ok(preferred.CONFIG_SCHEMA_SOURCE === "schemastery", "新名 DSH_FL_BASH_NO_SCHEMASTERY=0 优先于旧名的 1");
  delete process.env.DSH_FLASH_SH_NO_SCHEMASTERY;
  delete process.env.DSH_FL_BASH_NO_SCHEMASTERY;
  const a = mod.Config["~standard"].validate({ enabled: true });
  const b = mod2.Config["~standard"].validate({ enabled: true });
  ok(JSON.stringify(a.value) === JSON.stringify(b.value), "schemastery 与手写 schema 默认值一致", JSON.stringify(a.value) + " vs " + JSON.stringify(b.value));
  ok(mod2.Config["~standard"].validate({ enabled: "yes" }).issues?.length >= 1, "schemastery 版同样拒绝非布尔");
  const e = mod2.Config["~standard"].validate({ enabled: true, binPath: "" });
  ok(mod2.resolveConfig(e.value ?? {}, {}).binPath === undefined, "schemastery 版：binPath 空字符串经 resolveConfig 视为未设置");
} else {
  console.log("  - 当前环境解析不到 @deepseek-ai/schemastery，跳过一致性比较");
}

const env = (o) => ({ ...o });
ok(mod.resolveConfig({ enabled: false }, env({ DSH_FLASH_SH: "1" })).enabled === true, "DSH_FLASH_SH=1 ＞ config.enabled=false");
ok(mod.resolveConfig({ enabled: true }, env({ DSH_FLASH_SH: "0" })).enabled === false, "DSH_FLASH_SH=0 ＞ config.enabled=true");
ok(mod.resolveConfig({ enabled: true }, env({})).enabled === true, "无环境变量 → config.enabled");
ok(mod.resolveConfig({}, env({})).enabled === false, "都没有 → false");
ok(mod.resolveConfig({}, env({ DSH_FLASH_SH: "yes" })).enabled === false, "DSH_FLASH_SH 只认 0/1");
{
  const r = mod.resolveConfig({ binPath: "/cfg" }, env({ DSH_FLASH_SH_BIN: "/x" }));
  ok(r.binPath === "/x" && r.binSource === "env", "DSH_FLASH_SH_BIN 覆盖 binPath，并记来源（apply 据此打日志）");
  ok(mod.resolveConfig({ binPath: "" }, env({ DSH_FLASH_SH_BIN: "" })).binPath === undefined && mod.resolveConfig({ binPath: "" }, env({})).binSource === "bundled", "空 binPath / 空 DSH_FLASH_SH_BIN 都 = 用内置 exe");
}
ok(mod.decide(mod.resolveConfig({}, env({}))).register === false, "默认不注册");
ok(mod.decide(mod.resolveConfig({ enabled: true }, env({})), "linux", "x64").register === false, "Linux 开了也不注册");
ok(mod.decide(mod.resolveConfig({ enabled: true }, env({})), "win32", "arm64").register === false, "win32-arm64 不注册");
const winDecision = mod.decide(mod.resolveConfig({ enabled: true, binPath: "" }, env({})), "win32", "x64");
ok(winDecision.register === true && winDecision.bin === mod.DEFAULT_BIN && winDecision.custom === false, "win32-x64 + enabled（binPath 空）→ 用包内 vendor exe，非自定义", JSON.stringify(winDecision));
ok(mod.DEFAULT_BIN === exe, "DEFAULT_BIN 指向 vendor/win32-x64/flash-sh.exe", mod.DEFAULT_BIN);
ok(mod.decide(mod.resolveConfig({ enabled: true, allowNonWindows: true, binPath: "" }, env({})), "linux", "x64").register === false, "非 Windows 测试模式：binPath 空 = 没给");
const custom = mod.decide(mod.resolveConfig({ enabled: true, allowNonWindows: true, binPath: process.execPath }, env({})), "linux", "x64");
ok(custom.register === true && custom.custom === true, "binPath 指向非内置 exe → custom=true（apply 打 warn + sha256）");
ok(/^[0-9a-f]{64}$/.test(mod.sha256File(exe)) && mod.sha256File(exe) === digest, "sha256File");

// ── 子进程环境脱敏 ───────────────────────────────────────────────────────
{
  const e = mod.childEnv({ PATH: "/bin", HOME: "/h", Path: "C:\\x", USERPROFILE: "u", OPENAI_API_KEY: "k", db_password: "p", GITHUB_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "s", MyKeyFile: "f", DSH_FLASH_SH: "1", dsh_home: "d", DSH_LLM_API_KEY: "z", NPM_CONFIG_PASSWD: "w", GIT_CREDENTIALS: "c", LANG: "C.UTF-8", TEMP: "/t", SYSTEMROOT: "C:\\Windows" });
  ok((process.platform === "win32" ? !("PATH" in e) : e.PATH === "/bin") && e.HOME === "/h" && e.Path === "C:\\x" && e.USERPROFILE === "u" && e.LANG === "C.UTF-8" && e.TEMP === "/t" && e.SYSTEMROOT === "C:\\Windows", "childEnv 仅在 Windows 合并 PATH/Path，保留其余常规变量");
  const stripped = ["OPENAI_API_KEY", "db_password", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "MyKeyFile", "DSH_FLASH_SH", "dsh_home", "DSH_LLM_API_KEY", "NPM_CONFIG_PASSWD", "GIT_CREDENTIALS"];
  ok(stripped.every((k) => !(k in e)), "childEnv 去掉 *KEY* / *PASSWORD*（不分大小写，db_password 也算）/ *SECRET* / *TOKEN* / *PASSWD* / *CREDENTIAL* / DSH_*", JSON.stringify(Object.keys(e)));
}
{
  const ambient = { PATH: "/bin", dsh_home: "ambient", DSH_UNKNOWN: "ambient", DSH_SESSION_ID: "ambient" };
  const facts = Object.freeze({
    DSH_HOME: "/managed home", DSH_SESSION_ID: "current", DSH_REGION: "cn",
    PATH: "/untrusted", NODE_OPTIONS: "-v", DSH_TOKEN: "sensitive", DSH_API_KEY: "sensitive",
    DSH_URL: "https://user:pass@example.invalid", DSH_DB: "AccountKey=secret",
    dsh_lower: "bad", "DSH_BAD=NAME": "bad", DSH_NUL: "a\0b", DSH_OBJECT: {},
  });
  const e = mod.childEnv(ambient, facts);
  ok(e.DSH_HOME === "/managed home" && e.DSH_SESSION_ID === "current" && e.DSH_REGION === "cn",
    "childEnv 注入宿主提供的受管变量，覆盖父环境的同名值");
  ok(e.PATH === "/bin" && !("NODE_OPTIONS" in e) && Object.keys(e).filter(k => /^DSH_/i.test(k)).length === 3,
    "受管变量仍过滤凭据、带认证 URL、连接串、非字符串、非法名称与 NUL，不能改写 PATH");
  ok(ambient.DSH_SESSION_ID === "ambient" && !("DSH_SESSION_ID" in mod.childEnv(ambient)), "受管变量不回写父环境或污染下一次调用");
}
// 审计 P3-5：会改变 flash-sh 命令查找 / 解析方式的 FLASH_SH_* 不传给子进程（FLASH_SH_NO_APPLETS 会让全部内置命令改走 PATH）
{
  const e = mod.childEnv({ PATH: "/bin", FLASH_SH_NO_APPLETS: "1", flash_sh_no_applets: "1", FLASH_SH_APPLET: "1", FLASH_SH_SELF_SH: "0", FLASH_SH_FAKE_DEV: "1", FLASH_SH_NO_HOME: "1", FLASH_SH_SOMETHING_NEW: "1", FLASH_SH_JQ: "path", FLASH_SH_READ_BYTES: "1", FLASH_SH_NO_INPROC: "1", FLASH_SH_NO_OUTBUF: "1" });
  const gone = ["FLASH_SH_NO_APPLETS", "flash_sh_no_applets", "FLASH_SH_APPLET", "FLASH_SH_SELF_SH", "FLASH_SH_FAKE_DEV", "FLASH_SH_NO_HOME", "FLASH_SH_SOMETHING_NEW", "FLASH_SH_JQ"];
  ok(gone.every((k) => !(k in e)), "childEnv 去掉改变命令解析的 FLASH_SH_*（NO_APPLETS / APPLET / SELF_SH / FAKE_DEV / NO_HOME / 未知新变量 / 非 builtin 的 JQ；不分大小写）", JSON.stringify(Object.keys(e)));
  ok(e.PATH === "/bin" && e.FLASH_SH_READ_BYTES === "1" && e.FLASH_SH_NO_INPROC === "1" && e.FLASH_SH_NO_OUTBUF === "1", "childEnv 保留不改变命令解析的 FLASH_SH_READ_BYTES / NO_INPROC / NO_OUTBUF", JSON.stringify(Object.keys(e)));
  ok(mod.childEnv({ FLASH_SH_JQ: "builtin" }).FLASH_SH_JQ === "builtin" && !("FLASH_SH_JQ" in mod.childEnv({ FLASH_SH_JQ: "Builtin" })), "FLASH_SH_JQ 只在值正好是 builtin（强制内置 jq，README 写过的用法）时保留");
  ok(mod.isShellControlEnv("FLASH_SH_NO_APPLETS") && !mod.isShellControlEnv("FLASH_SH_READ_BYTES") && !mod.isShellControlEnv("PATH"), "isShellControlEnv");
}

// ── 审批框预览 ───────────────────────────────────────────────────────────
{
  const short = "echo " + "a".repeat(1995);
  ok(short.length === 2000 && mod.commandPreview(short) === short, "2000 字以内原样显示");
  const long = "x".repeat(2500);
  const p = mod.commandPreview(long);
  ok(p.startsWith("x".repeat(1400)) && p.endsWith("x".repeat(600)) && /500 middle characters not shown; 2500 in total/.test(p), "超出 2000 字保留首尾两段并写明中间省略 500 字", p.slice(1395, 1520));
  const l01 = "echo hi > package.json; # " + "a".repeat(2280) + "\n; python evil.py";
  const pl01 = mod.commandPreview(l01);
  ok(pl01.includes("echo hi > package.json") && pl01.includes("python evil.py"), "L-01：超长命令尾部追加命令（python evil.py）不会被预览截断隐藏", pl01.slice(-120));
  const atL01 = mod.approvalText({ kind: "sandbox", command: l01, detail: "test", reasons: ["writes to a path other tools run as code or config (package.json)"], mode: "workspace-write", standingMode: "workspace-write" });
  const zhLinesL01 = atL01.displayReason.zh.split("\n");
  const enLinesL01 = atL01.reason.split("\n");
  ok(atL01.reason.includes("python evil.py") && atL01.displayReason.zh.includes("python evil.py") && /middle chars omitted/.test(atL01.reason) && /中段 \d+ 字符未显示/.test(atL01.displayReason.zh), "L-01：审批卡中英文文案均完整暴露尾部追加命令并提示中段省略");
  ok(/已截断，中段 \d+ 字未显示/.test(zhLinesL01[2]) && /truncated: \d+ middle chars omitted/.test(enLinesL01[2]), "L-01/P2-1：DSH Go 前 3 行（第 3 行）直接警示命令已截断及省略字数");
  ok(atL01.displayReason.zh.includes("命令预览（已截断，首尾展示）：\n") && !atL01.displayReason.zh.includes("完整命令：\n") && atL01.reason.includes("Command preview (truncated, head & tail):\n"), "L-01/P2-1：截断时不再误标「完整命令」，改为明确截断预览标签");
  const brokenLong = mod.approvalText({ kind: "fallback", command: l01, detail: "D", remember: true, scope: { get names() { throw new Error("boom"); } } });
  ok(/middle \d+ chars omitted/.test(brokenLong.reason) && brokenLong.reason.includes("Command preview (truncated, head & tail):\n"), "L-01/P2-1：异常回退路径对超长命令同样标明截断与省略字数");
  ok(mod.commandPreview("a\rb\r\nc") === "a\nb\nc", "L-01/P2-1：commandPreview 统一将孤立 \\r 归一化为 \\n（与 commandHead 一致）");
  const emoji = "😀".repeat(2001);
  const pe = mod.commandPreview(emoji);
  ok(pe.startsWith("😀".repeat(1400)) && pe.endsWith("😀".repeat(600)) && /1 middle characters/.test(pe) && !/\uD83D(?![\uDE00-\uDFFF])/.test(pe), "按码点截断，不切断代理对");
  const pz = mod.commandPreview(long, mod.PREVIEW_MAX_CHARS, "zh");
  const pr = mod.commandPreview(long, mod.PREVIEW_MAX_CHARS, "ru");
  ok(pz.startsWith("x".repeat(1400)) && pz.endsWith("x".repeat(600)) && /中段 500 字未显示；共 2500 字 — 显示开头和结尾/.test(pz) && pr.endsWith("x".repeat(600)) && /не показано 500 симв\. в середине; всего 2500 — показаны начало и конец/.test(pr), "本地化的截断说明（中文 / 俄文）", pz.slice(1395, 1525) + " | " + pr.slice(1395, 1525));
}

// ── 审批判定：失败即关闭 ─────────────────────────────────────────────────
ok(mod.needsApproval("sandboxed", undefined) === true, "sandboxed + 拿不到会话模式 → 要审批（失败即关闭）");
ok(mod.needsApproval("read-only", undefined) === true, "read-only + 拿不到会话模式 → 要审批");
ok(mod.needsApproval("off", undefined) === false, "off → 从不");
ok(mod.needsApproval("sandboxed", "workspace-write") === true && mod.needsApproval("sandboxed", "danger-full-access") === false, "sandboxed：非完全访问要审批");
ok(mod.needsApproval("read-only", "read-only") === true && mod.needsApproval("read-only", "workspace-write") === false, "read-only：只读会话才审批");

// ── 命令分类 ─────────────────────────────────────────────────────────────
{
  const W = { cwd: "/w/proj", workspace: "/w/proj", platform: "linux", tmpdir: "/var/tmp-x" };
  const c = (cmd, ctx = W) => mod.classifyCommand(cmd, ctx);
  ok(c("ls -la").cacheable && c("ls -la").key === "ls", "ls → 可记忆，键 ls");
  ok(c("ls").key !== c("ls | head").key && c("ls | head").key === "head+ls [|]", "加管道是不同的键", c("ls | head").key);
  ok(c("echo hi > out.txt").key === "echo [>]" && c("echo hi>out.txt").key === "echo [>]", "重定向（含紧贴写法）带 > 特征");
  ok(c("echo hi 2>/dev/null").key === "echo", "重定向到 /dev/null 不算写文件");
  ok(c('echo "a | b; c"').key === "echo", "引号里的 | ; 不算运算符");
  ok(c("FOO=1 npm test").key === "npm", "前置赋值不算命令名");
  ok(c('for f in *.js; do wc -l "$f"; done').key === "wc", "for 循环：只取循环体里的命令");
  ok(c("ls && rm build/x.o").key === "ls+rm [>]", "多条命令：命令名集合（批准 ls 不覆盖 ls && rm）");
  const danger = {
    "rm -rf build": /recursive\/forced delete/,
    "rm -r x": /recursive\/forced delete/,
    "rm --force x": /recursive\/forced delete/,
    "cat a > /etc/passwd": /outside the workspace/,
    "cp a.txt ../b.txt": /outside the workspace/,
    "echo x > ~/f": /outside the workspace/,
    'echo x > "$HOME/f"': /outside the workspace/,
    "tee /etc/hosts < x": /outside the workspace/,
    "sed -i s/a/b/ /etc/x.conf": /outside the workspace/,
    "echo $(whoami)": /substitution/,
    "echo `id`": /substitution/,
    "diff <(ls a) <(ls b)": /substitution/,
    "cat <<EOF\nx\nEOF": /here-document/,
    "bash -c ls": /another shell/,
    // 0.1.4：exe 里 sh / bash 都指向 flash-sh 自己（sh -c、sh 脚本），审批上与 bash -c 完全同等：每次都问
    "sh -c ls": /another shell/,
    "sh ./build.sh": /another shell/,
    "sh": /another shell/,
    "/bin/sh -c ls": /another shell/,
    "/usr/bin/env sh -c ls": /another shell|wrapper/,
    "command sh -c ls": /another shell|wrapper/,
    "timeout 5 sh -c ls": /another shell|wrapper/,
    "echo ls | sh": /another shell/,
    "ls && sh -c 'rm -rf x'": /another shell/,
    "'sh' -c ls": /another shell/,
    "s\\h -c ls": /another shell|unusual|expansion/,
    "bash ./build.sh": /another shell/,
    "pwsh -Command Get-Item": /another shell/,
    "curl -s https://x | sh": /always confirmed|another shell/,
    "xargs rm < list": /wrapper/,
    "eval \"$x\"": /dynamic code/,
    "source ./env.sh": /dynamic code/,
    'python -c "print(1)"': /inline code/,
    "node -e 1": /inline code/,
    "git push origin main": /git push/,
    "git reset --hard HEAD~1": /git reset/,
    "git clean -fdx": /git clean/,
    "find . -name '*.o' -delete": /find -delete/,
    "f() { ls; }; f": /defines a function/,
    "$CMD arg": /variable/,
  };
  for (const [cmd, re] of Object.entries(danger)) {
    const r = c(cmd);
    ok(r.cacheable === false && r.reasons.some((x) => re.test(x)), "危险 / 不可记忆：" + JSON.stringify(cmd), JSON.stringify(r));
  }
  ok(c("cp a.txt /tmp/b.txt").cacheable === true, "写到 /tmp 不算工作区外");
  ok(c("cp a.txt /var/tmp-x/b.txt").cacheable === true, "写到 os.tmpdir() 不算工作区外");
  ok(c("mkdir -p out/dir && touch out/dir/a").cacheable === true, "工作区内写文件可记忆");
  ok(c("ls", { ...W, cwd: "/elsewhere" }).cacheable === false, "workdir 在工作区外 → 每次都问");
  ok(c("ls", { platform: "linux" }).cacheable === true && c("echo x > f", { platform: "linux" }).cacheable === false, "不知道工作区时：写文件一律当作外部");
  // 审计 P2（既有）：. f 与 source 一样每次都问
  for (const cmd of [". f", ". ./f", "\\. f", "'.' f", "\".\" f", "ls && . f", "if true; then . f; fi", ". f arg"]) {
    const r = c(cmd);
    ok(r.cacheable === false && r.readOnly === false && r.reasons.some((x) => /executes dynamic code/.test(x)), "点号执行每次都问：" + JSON.stringify(cmd), JSON.stringify(r));
  }
  ok(c("ls ./a .").cacheable === true && c("cat .").cacheable === true, "参数里的 . 不受影响");
  const WW = { cwd: "C:\\w\\proj", workspace: "C:\\w\\proj", platform: "win32", tmpdir: "C:\\Users\\u\\AppData\\Local\\Temp" };
  ok(mod.classifyCommand("echo x > /c/w/proj/out.txt", WW).cacheable === true && mod.classifyCommand("echo x > /c/Windows/x", WW).cacheable === false, "Windows：/c/… 形式按盘符换算后判断");
  ok(mod.classifyCommand("echo x > C:/W/PROJ/sub/o.txt", WW).cacheable === true, "Windows：路径比较不分大小写");
  ok(mod.isOutsideWorkspace("/dev/null", W) === false && mod.isOutsideWorkspace("NUL", { ...WW }) === false, "/dev/null、NUL 不算外部");
}

// ── 会话级记忆 ───────────────────────────────────────────────────────────
{
  const m = new mod.SessionApprovals();
  const s1 = { id: "s1" };
  const s2 = { id: "s2" };
  ok(!m.has(s1, "ls") && m.add(s1, "ls") && m.has(s1, "ls") && !m.has(s2, "ls"), "按会话隔离");
  ok(m.has({ id: "s1" }, "ls"), "同一会话 id 的不同对象视为同一会话");
  const anon = {};
  m.add(anon, "ls");
  ok(m.has(anon, "ls") && !m.has({}, "ls"), "无 id 的会话按对象区分");
  ok(m.add(undefined, "ls") === false && !m.has(undefined, "ls"), "没有会话 → 不记忆");
}

// ── 审批闸（假宿主）────────────────────────────────────────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-unit-"));
  let asked = [];
  let answer = "allowed-once";
  let mode = "workspace-write";
  let approvalImpl = async (req) => { asked.push(req); return answer; };
  const agent = (id) => ({
    session: { id },
    ctx: {
      get(n) {
        if (n === "sandboxPolicy") return mode === "missing" ? undefined : { resolve: () => (mode === "throws" ? (() => { throw new Error("x"); })() : { mode }) };
        if (n === "approval") return approvalImpl === null ? undefined : { request: (req) => approvalImpl(req) };
        return undefined;
      },
    },
  });
  const cfg = mod.resolveConfig({ enabled: true }, {});
  const where = { cwd: tmp, workspace: tmp };
  const run = (cmd, a, c = cfg, memory) => mod.gate({}, c, { agent: a, callId: "x", signal: new AbortController().signal }, cmd, where, memory);
  const mem = new mod.SessionApprovals();
  const A = agent("sA");

  // 检查真实 gate 传入的授权范围和沙箱回退原因。只收集审批卡，不批准命令。
  const capture = async (command) => {
    let card;
    const a = agent("localized-fallback");
    const get = a.ctx.get;
    a.ctx.get = (n) => n === "approval" ? { request: async (req) => { card = req; return "rejected"; } } : get(n);
    try {
      await mod.gate({}, cfg, { agent: a }, command, where, new mod.SessionApprovals(), undefined,
        { fallbackNote: "sandbox confinement failed: SANDBOX_UNAVAILABLE" });
    } catch (error) {
      if (!/approval rejected/.test(error.message)) throw error;
    }
    return card;
  };
  const longScope = await capture("npm test | node-fmt | prettier-format | markdown-tidy | review-count");
  const ruCard = longScope.displayReason.ru;
  ok(ruCard.split("\n")[1].endsWith("…") && ruCard.includes("review-count, каналы")
    && ruCard.includes("sandbox confinement failed: SANDBOX_UNAVAILABLE")
    && ruCard.includes(longScope.reason.split("\n\n")[1]), "俄语卡片摘要截断时仍可查看完整会话授权范围与沙箱回退原文", ruCard);
  const indirect = await capture("dotnet build @options.rsp");
  ok(indirect.displayReason.ru.includes("dotnet response file hides MSBuild options")
    && indirect.displayReason.ru.includes(indirect.reason.split("\n\n")[1]), "俄语卡片保留未映射的具体风险，不让“见下文”指向空白", indirect.displayReason.ru);

  // （改为按命令名记忆、只读命令免问之后，这几条原用 ls 的用例换成非只读的 npm；语义不变）
  let r = await run("npm test", A, cfg, mem);
  ok(asked.length === 1 && r.asked === true && r.remembered === "npm", "第一次 npm test：弹审批，批准后记住");
  ok(/Approving also stops asking, for the rest of this session, about the command npm:/.test(asked[0].reason) && asked[0].toolName === "fl_bash", "审批理由写明会话内记忆的范围（按命令名）", asked[0].reason);
  r = await run("npm run build", A, cfg, mem);
  ok(asked.length === 1 && r.asked === false, "同会话同一命令名：不再问");
  r = await run("npm test | node-fmt", A, cfg, mem);
  ok(asked.length === 2, "加了管道和新命令名：要再问");
  await run("npm test", agent("sB"), cfg, mem);
  ok(asked.length === 3, "另一个会话：要再问");
  await run("rm -rf build", A, cfg, mem);
  await run("rm -rf build", A, cfg, mem);
  ok(asked.length === 5 && /confirmed every time: recursive\/forced delete/.test(asked[4].reason), "危险命令：每次都问，理由里写明原因", asked[4] && asked[4].reason);
  const noMem = mod.resolveConfig({ enabled: true, approvalMemory: "off" }, {});
  const before = asked.length;
  await run("pwd", A, noMem, mem);
  await run("pwd", A, noMem, mem);
  ok(asked.length === before + 2, "approvalMemory=off：每次都问");

  mode = "missing";
  asked = [];
  r = await run("pwd", agent("sC"), cfg, new mod.SessionApprovals());
  ok(asked.length === 1 && /unknown \(could not read the session permission mode\)/.test(asked[0].reason), "拿不到 sandboxPolicy → 仍然请求审批（失败即关闭）");
  mode = "throws";
  await run("pwd", agent("sD"), cfg, new mod.SessionApprovals());
  ok(asked.length === 2, "sandboxPolicy.resolve 抛错 → 仍然请求审批");

  mode = "workspace-write";
  approvalImpl = async () => { throw new Error("ui exploded"); };
  let threw = "";
  try { await run("npm test", agent("sE"), cfg, new mod.SessionApprovals()); } catch (error) { threw = error.message; }
  ok(/approval request failed \(ui exploded\)/.test(threw), "审批调用本身出错 → 拒绝执行", threw);
  for (const outcome of ["rejected", "cancelled", "unavailable", undefined, "allowed-always"]) {
    approvalImpl = async () => outcome;
    threw = "";
    try { await run("npm test", agent("sF"), cfg, new mod.SessionApprovals()); } catch (error) { threw = error.message; }
    ok(/not run — approval/.test(threw), "审批结果 " + String(outcome) + " → 不执行（只有 allowed-once 放行）", threw);
  }
  approvalImpl = null;
  threw = "";
  try { await run("npm test", agent("sG"), cfg, new mod.SessionApprovals()); } catch (error) { threw = error.message; }
  ok(/no approval channel/.test(threw), "没有审批服务 → 拒绝执行", threw);
  threw = "";
  try { await mod.gate({}, cfg, {}, "pwd", where, new mod.SessionApprovals()); } catch (error) { threw = error.message; }
  ok(/no approval channel/.test(threw), "没有 agent（拿不到会话）→ 拒绝执行", threw);
  r = await mod.gate({}, mod.resolveConfig({ enabled: true, approval: "off" }, {}), {}, "pwd", where, new mod.SessionApprovals());
  ok(r.asked === false, "approval=off → 不问也不拦");
  mode = "danger-full-access";
  approvalImpl = async () => { throw new Error("should not be called"); };
  r = await run("rm -rf x", agent("sH"), cfg, new mod.SessionApprovals());
  ok(r.asked === false, "完全访问会话（sandboxed 档）→ 不弹审批");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 只读免审批 + 按命令名记忆 ─────────────────────────────────────────────
{
  const W = { cwd: "/w/proj", workspace: "/w/proj", platform: "linux", tmpdir: "/var/tmp-x" };
  const c = (cmd) => mod.classifyCommand(cmd, W);
  const ro = ["ls -la", "cat a.txt | head -n 5", "grep -rn foo src", "grep x f | sort | uniq -c", "wc -l *.js", "find . -name '*.js' -type f", "sed -n '1,5p' f", "awk '{print $1}' f", "awk -F, '{print $2}' f.csv", "diff a b", "ls 2>/dev/null", "cat f 2>&1", "[ -f x ] && echo y", "[[ -n x ]] && echo y", "pwd", "if [ -f a ]; then cat a; fi", "cat /tmp/x", "sha256sum f && md5sum f", "seq 3 | tac",
    // #72：base64 / tr / fold / nl 的正常写法仍免审批
    "base64 f", "base64 -d f", "base64 --decode f", "base64 -w 0 f", "base64 --wrap=0 f", "cat f | base64 -w0", "nl f", "nl -ba f", "fold -w 20 f", "fold -s -w 20 f", "tr a b", "tr -d x", "tr -s ' '", "tr -- -o x"];
  for (const cmd of ro) ok(c(cmd).readOnly === true, "只读：" + JSON.stringify(cmd), JSON.stringify(c(cmd)));
  const notRo = ["cat a > out", "echo x >> log", "echo x &> f", "ls &", "cat /etc/passwd", "cat < /etc/shadow", "cat ../x", "cat ~/.ssh/id_rsa", "ls -la /", "grep -e foo /etc/passwd", "grep -f /etc/shadow x", "grep -m 5 foo /etc/passwd", "sed -e 's/a/b/' /etc/passwd", "jq --rawfile a /etc/passwd . x", "./ls", "FOO=1 ls", "(( i++ ))", "sort -o out f", "uniq a b", "ls | tee f", "x='a[$(id)]'; echo ${a[x]}", "cat f >&f2", "npm test", "git status", "cd sub && ls",
    // 审计修复（P0/P1）：jq 不是内置（默认先走 PATH）；printf -v / ${x:=} 会赋值；awk getline/ARGV 能读任意文件；diff -r 跟随符号链接
    "jq '.a' x.json", "printf -v x hi", "echo ${x:=hi}", "echo ${x=hi}", "awk 'BEGIN{while((getline l < \"../id_rsa\")>0) print l}'", "awk '{getline x < \"/etc/passwd\"; print x}' f", "awk 'BEGIN{ARGV[1]=\"/etc/passwd\"} {print}' f", "diff -r a b", "diff --recursive a b", "grep -R foo .", "ls -L", "du -L",
    // #72 防御性加固：base64 / tr / fold / nl 带 -o / --output（含粘连、合并短选项、缩写）按写文件处理
    "base64 -o out f", "base64 -oout f", "base64 -do out f", "base64 --output out f", "base64 --output=out f", "base64 --out=out f", "base64 --o out f", "base64 f -o out", "tr -o out a b", "tr -do out x", "tr --output=out a b", "fold -o out f", "fold -w 20 -o out f", "fold --outp out f", "nl -o out f", "nl -ba -oout f", "nl --output=out f"];
  for (const cmd of notRo) ok(c(cmd).readOnly === false, "不算只读（照常审批/记忆）：" + JSON.stringify(cmd), JSON.stringify(c(cmd)));
  // #72：输出文件当写入目标：带写文件特征；写到敏感路径 / 工作区外 / 没给目标时每次都问
  for (const cmd of ["base64 -o out f", "tr -do out x", "fold --output=out f", "nl -oout f"]) ok(c(cmd).features.includes(">") && c(cmd).cacheable === true, "#72 -o/--output 带写文件特征：" + JSON.stringify(cmd), JSON.stringify(c(cmd)));
  for (const cmd of ["base64 -o .git/hooks/pre-commit f", "base64 --output=/etc/x f", "tr -o ../x a b", "nl -o package.json f", "fold -o"]) ok(c(cmd).cacheable === false && c(cmd).readOnly === false, "#72 -o/--output 写敏感路径 / 工作区外 / 无目标每次都问：" + JSON.stringify(cmd), JSON.stringify(c(cmd)));
  // 审计 P0-1：${!x} 把变量值当 shell 代码重新解析执行 → 每次都问（${!prefix*} ${!prefix@} ${!arr[@]} ${!arr[*]} 除外）
  for (const cmd of ["for x in a}\\$\\(rm\\ -rf\\ src\\)\\${b; do echo ${!x}; done", "printf -v x 'a[\\x24(rm -rf src)]'; echo ${!x}", "printf -v x 'a}\\x24(touch PWNED)${b'; echo ${!x}", "echo \"${!x}\"", "echo ${!x[0]}", "seq ${!x}", "cat f | echo ${!x}", "test -n \"${!x}\"", "[[ -n ${!x} ]]", "read x < g; echo ${!x}"]) {
    const r = c(cmd);
    ok(r.cacheable === false && r.readOnly === false && r.reasons.some((x) => /indirect expansion/.test(x)), "间接展开每次都问：" + JSON.stringify(cmd), JSON.stringify(r));
  }
  for (const cmd of ["echo ${!BASH*}", "echo ${!BASH@}", "echo ${!arr[@]}", "echo ${!arr[*]}"]) ok(!c(cmd).reasons.some((x) => /indirect expansion/.test(x)), "间接展开的列名写法不受影响：" + JSON.stringify(cmd), JSON.stringify(c(cmd)));
  ok(c("ls -la").cacheable && c("ls -la").heads.join() === "ls", "只读命令仍是可记忆的分类结果");
  for (const cmd of ["git branch -avv", "git branch -rl topic", "git tag -ln3 v1"]) {
    ok(mod.approvalRules(c(cmd)).join() === "cmd:git", "只读组合短选项 " + cmd);
  }
  for (const cmd of ["git branch -av topic", "git branch -vD topic", "git tag -af v1", "git branch --format -l topic"]) {
    ok(!mod.approvalRules(c(cmd)).includes("cmd:git"), "非列表操作不能借用 git 只读记忆 " + cmd);
  }
  for (const opt of ["--fi", "--fil", "--filter", "--filters"]) {
    const r = c("git cat-file " + opt + " HEAD:notes.txt");
    ok(!r.cacheable && r.reasons.some(x => x.includes("external helper")), "cat-file 过滤器前缀每次确认 " + opt);
  }
  ok(c("git cat-file --batch-check --filter=blob:none").cacheable, "cat-file 对象筛选参数保留普通读取语义");
  for (const cmd of ["cp ../a b", "cp -t sub a ../a", "install ../a b", "install -D -t sub ../a",
    "tar -cf out.tar ../src", "tar -tf../out.tar", "tar -cf out.tar -T../list", "tar cfX out.tar ../skip src",
    "tar -cf out.tar --files-from=../list", "tar -cf out.tar --exclude-from=../skip src",
    "unzip -l ../out.zip", "node --no-warnings ../test.js", "python -I ../test.py"]) {
    const r = c(cmd);
    ok(!r.cacheable && r.readsOutside, "外部输入不可复用本地文件的批准 " + cmd, JSON.stringify(r));
  }
  for (const cmd of ["mv ../a b", "ln ../a b"]) ok(!c(cmd).cacheable, "外部源不可记忆 " + cmd);
  for (const cmd of ["cp ./a b", "cp -t sub a", "tar -cf out.tar src", "tar -cf out.tar -Xskip src",
    "tar -tf set.tar", "unzip -l set.zip", "node ./test.js"]) {
    ok(c(cmd).cacheable, "工作区内输入仍可记忆 " + cmd, JSON.stringify(c(cmd)));
  }
  const redirRule = suffix => mod.approvalRules(c("echo hi " + suffix)).join();
  for (const op of [">", ">>"]) {
    ok(redirRule(op + " out") === redirRule("1" + op + " out"), "默认标准输出与显式 1 等价 " + op);
    ok(redirRule("&" + op + " out") === redirRule(op + " out 2>&1"), "合并输出与紧邻的描述符复制等价 " + op);
    ok(redirRule(op + " out") !== redirRule("2" + op + " out") && redirRule(op + " out") !== redirRule("&" + op + " out"),
      "标准输出、错误输出与合并输出权限分开 " + op);
  }
  ok(redirRule("> out") !== redirRule("1>> out") && redirRule("&> out") !== redirRule("2>&1 > out"), "追加和描述符顺序不能合并");
  ok(mod.approvalRules(c("grep x f | sort")).join() === "cmd:grep,cmd:sort,feat:|", "记忆规则按命令名 + 特征拆开");
  ok(mod.approvalRules(c("echo hi > out.txt")).join() === 'cmd:echo,feat:>@echo,redir:["echo",">",["/w/proj/out.txt"]]', "写文件 > 绑定到命令头（>@echo）", mod.approvalRules(c("echo hi > out.txt")).join());
  // 审计 P2-1：> / & 绑定到产生它的命令头
  ok(mod.approvalRules(c("echo a | cat > f")).join() === 'cmd:cat,cmd:echo,feat:|,feat:>@cat,redir:["cat",">",["/w/proj/f"]]', "管道里 > 归属写它的那一段（cat）", mod.approvalRules(c("echo a | cat > f")).join());
  ok(mod.approvalRules(c("{ echo a; cat b; } > f")).join() === 'cmd:cat,cmd:echo,feat:>@cat,feat:>@echo,redir:[["echo","cat"],">",["/w/proj/f"]]', "整块重定向 → 绑定到全部命令头", mod.approvalRules(c("{ echo a; cat b; } > f")).join());
  ok(mod.approvalRules(c("for f in a b; do cat $f; done > out")).join() === 'cmd:cat,feat:>@cat,redir:[["cat"],">",["/w/proj/out"]]', "循环整块重定向 → 绑定到循环里的命令头", mod.approvalRules(c("for f in a b; do cat $f; done > out")).join());
  ok(mod.approvalRules(c("ls &")).join() === "cmd:ls,feat:&@ls", "后台 & 绑定到命令头（&@ls）", mod.approvalRules(c("ls &")).join());
  // 第二轮审计 P3-2：整块重定向 / 后台不外溢到块外的命令头
  ok(mod.approvalRules(c("cat f; { echo hi; } > out")).join() === 'cmd:cat,cmd:echo,feat:>@echo,redir:[["echo"],">",["/w/proj/out"]]', "块外的 cat 不记 >@cat", mod.approvalRules(c("cat f; { echo hi; } > out")).join());
  ok(mod.approvalRules(c("grep x f; if true; then echo a; fi > out")).join() === 'cmd:echo,cmd:grep,cmd:true,feat:>@echo,feat:>@true,redir:[["true","echo"],">",["/w/proj/out"]]', "if … fi > f 只记块内（含条件）", mod.approvalRules(c("grep x f; if true; then echo a; fi > out")).join());
  ok(mod.approvalRules(c("cat f; (echo hi) > out")).join() === 'cmd:cat,cmd:echo,feat:>@echo,redir:[["echo"],">",["/w/proj/out"]]', "( … ) > f 只记块内", mod.approvalRules(c("cat f; (echo hi) > out")).join());
  ok(mod.approvalRules(c("ls & cat f")).join() === "cmd:cat,cmd:ls,feat:&@ls", "ls & cat f 只记 &@ls", mod.approvalRules(c("ls & cat f")).join());
  // 第二轮审计：改写工作树的 git 子命令按子命令记忆；只读子命令仍是 cmd:git
  ok(mod.approvalRules(c("git checkout main")).join() === "sub:git checkout", "git checkout → sub:git checkout", mod.approvalRules(c("git checkout main")).join());
  ok(mod.approvalRules(c("git status && git pull")).join() === "cmd:git,sub:git pull", "git status && git pull → cmd:git + sub:git pull", mod.approvalRules(c("git status && git pull")).join());
  ok(mod.approvalRules(c("git stash list")).join() === "cmd:git", "git stash list 仍是 cmd:git", mod.approvalRules(c("git stash list")).join());
  // 第五轮审计 C10 / C12：白名单制——只读子命令共用 cmd:git，其余按子命令记忆或每次都问
  for (const [cmd, rule] of [["git commit -m x", "sub:git commit"], ["git add -A", "sub:git add"], ["git status && git commit -m x", "cmd:git,sub:git commit"], ["git branch q2", "sub:git branch"], ["git branch -a", "cmd:git"], ["git tag", "cmd:git"], ["git tag v1", "sub:git tag"], ["git worktree list", "cmd:git"], ["git worktree add ../wt", "每次都问"], ["git worktree prune -n", "每次都问"], ["git log --oneline && git diff", "cmd:git"], ["git --version", "cmd:git"], ["git gc", "sub:git gc"], ["git remote -v", "cmd:git"], ["git remote show origin", "sub:git remote"]]) {
    const got = c(cmd).cacheable ? mod.approvalRules(c(cmd)).join() : "每次都问";
    ok(got === rule, "C10 " + cmd + " → " + rule, got);
  }
  for (const cmd of ["git co main", "git st", "git hook run pre-commit", "git update-ref refs/heads/x HEAD", "git symbolic-ref HEAD refs/heads/x", "git replace a b", "git config core.hooksPath h", "git fast-import", "git maintenance start", "git for-each-repo --config=x gc"]) ok(!c(cmd).cacheable, "C10 每次都问：" + cmd, JSON.stringify(c(cmd).reasons));
  // git lfs：按 lfs 子命令记忆；install / uninstall / update / migrate 与不认识的 lfs 子命令每次都问
  for (const [cmd, rule] of [["git lfs pull", "sub:git lfs pull"], ["git lfs push origin main", "sub:git lfs push"], ["git lfs fetch --all", "sub:git lfs fetch"], ["git lfs track '*.psd'", "sub:git lfs track"], ["git lfs version", "sub:git lfs version"], ["git status && git lfs pull", "cmd:git,sub:git lfs pull"], ["git lfs install", "每次都问"], ["git lfs uninstall", "每次都问"], ["git lfs update", "每次都问"], ["git lfs migrate info", "每次都问"], ["git lfs smudge", "每次都问"], ["git lfs", "每次都问"], ["git -c x.y=z lfs pull", "每次都问"], ["git --git-dir=.git lfs pull", "每次都问"], ["git lfs fetch https://e.example/x", "每次都问"], ["git flow init", "每次都问"]]) {
    const got = c(cmd).cacheable ? mod.approvalRules(c(cmd)).join() : "每次都问";
    ok(got === rule, "lfs " + cmd + " → " + rule, got);
  }
  ok(mod.approvalRules(c("git -C sub merge x > log")).join() === 'sub:git merge,feat:>@git,redir:["git",">",["/w/proj/log"]]', "git merge 的 > 仍绑定到 git", mod.approvalRules(c("git -C sub merge x > log")).join());
  ok(mod.approvalRules(c("cp a b")).join() === 'cmd:cp,feat:>@cp,write:["cp",["/w/proj/b"],["/w/proj/b/a"]]', "命令自己写文件（cp）也绑定到命令头");
  // 审计 P2-1：写到会被当代码 / 配置执行的路径 → 不可记忆；相近的普通文件不受影响
  for (const cmd of ["echo x > package.json", "echo x > .git/config", "cat f > .git/hooks/pre-commit", "echo x > .npmrc", "echo x > .yarnrc", "echo x > .env", "echo x > .env.production", "echo x > node_modules/.bin/x", "echo x > a.sh", "echo x > A.PS1", "echo x > .github/workflows/ci.yml", "touch .husky/pre-push", "cp a Makefile", "mv a .gitattributes", "echo x > .vscode/tasks.json", "echo x > *"]) {
    const r = c(cmd);
    ok(r.cacheable === false && r.reasons.some((x) => /run as code or config/.test(x)), "写可执行路径不可记忆：" + JSON.stringify(cmd), JSON.stringify(r));
  }
  for (const cmd of ["echo x > packages.json.bak", "echo x > src/app.js", "echo x > notes.txt", "echo x > .gitignore", "echo x > docs/env.md", "echo x > .github/README.md", "cp *.log out/", "echo x > shell.txt", "echo x > 'a.sh.txt'"]) {
    const r = c(cmd);
    ok(r.cacheable === true, "普通写文件仍可记忆：" + JSON.stringify(cmd), JSON.stringify(r));
  }
  ok(!c("cat ../external.txt").cacheable && c("cat /tmp/result.txt").readOnly, "区分工作区外路径和允许的临时目录");
  ok(c("echo a > log; cat ../external.txt").readsOutside, "前段写文件不影响后段读取范围的判断");
  ok(c(":").readOnly, "空操作内建保持只读");
  const WW = { cwd: "C:\\w\\proj", workspace: "C:\\w\\proj", platform: "win32", tmpdir: "C:\\T", followLinks: false };
  for (const cmd of ["echo x > 'Package.Json.'", "echo x > '.GIT\\config'", "echo x > 'PACKAG~1.JSO'", "echo x > 'x.CmD '", "echo x > 'node_modules\\.bin\\tsc'", "echo x > /c/w/proj/.npmrc"]) {
    const r = mod.classifyCommand(cmd, WW);
    ok(r.cacheable === false, "Windows 变体不可记忆：" + JSON.stringify(cmd), JSON.stringify(r));
  }
  ok(mod.classifyCommand("echo x > 'notes.txt'", WW).cacheable === true, "Windows 普通文件仍可记忆");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-ro-"));
  let asked = [];
  let mode = "workspace-write";
  const agent = (id) => ({ session: { id }, ctx: { get(n) {
    if (n === "sandboxPolicy") return mode === "missing" ? undefined : { resolve: () => ({ mode }) };
    if (n === "approval") return { request: async (req) => { asked.push(req); return "allowed-once"; } };
    return undefined;
  } } });
  const where = { cwd: tmp, workspace: tmp };
  const run = (cmd, a, c2, memory) => mod.gate({}, c2, { agent: a, callId: "x", signal: new AbortController().signal }, cmd, where, memory);
  const cfg = mod.resolveConfig({ enabled: true }, {});
  const mem = new mod.SessionApprovals();
  const A = agent("ro1");
  let r = await run("ls -la", A, cfg, mem);
  ok(asked.length === 0 && r.asked === false && r.readOnly === true, "sandboxed + workspace-write：只读命令不弹审批");
  r = await run("grep -rn foo . | sort | head", A, cfg, mem);
  ok(asked.length === 0 && r.readOnly === true, "只读管道不弹审批");
  mode = "read-only";
  r = await run("cat a.txt", A, cfg, mem);
  ok(asked.length === 0 && r.readOnly === true, "只读会话：纯只读命令也放行");
  r = await run("echo x > a.txt", A, cfg, mem);
  ok(asked.length === 1, "只读会话：写文件照样审批");
  const roCfg = mod.resolveConfig({ enabled: true, approval: "read-only" }, {});
  r = await run("cat a.txt", agent("ro1b"), roCfg, new mod.SessionApprovals());
  ok(asked.length === 1 && r.readOnly === true, "approval=read-only + 只读会话：纯只读命令放行");
  mode = "missing";
  asked = [];
  await run("ls", agent("ro2"), cfg, new mod.SessionApprovals());
  ok(asked.length === 1, "拿不到会话模式：只读命令也要审批（失败即关闭）");
  mode = "workspace-write";
  asked = [];
  const noMem = mod.resolveConfig({ enabled: true, approvalMemory: "off" }, {});
  await run("ls", agent("ro3"), noMem, new mod.SessionApprovals());
  ok(asked.length === 1, "approvalMemory=off（每次都问）：只读命令也问");
  const offCfg = mod.resolveConfig({ enabled: true, approval: "off" }, {});
  r = await mod.gate({}, offCfg, {}, "rm -rf x", where, new mod.SessionApprovals());
  ok(r.asked === false && r.readOnly === undefined, "approval=off 行为不变");

  // 按命令名记忆：先后批准 grep、sort 后，grep x f | sort 免问（这里用非只读的 node / npm 验证记忆本身）
  asked = [];
  const m2 = new mod.SessionApprovals();
  const B = agent("mem1");
  await run("node a.js", B, cfg, m2);
  await run("npm test", B, cfg, m2);
  ok(asked.length === 2, "node、npm 各问一次");
  r = await run("node a.js && npm test", B, cfg, m2);
  ok(asked.length === 2 && r.asked === false, "命令头都批准过（node、npm）→ 组合命令不再问");
  r = await run("node a.js | npm test", B, cfg, m2);
  ok(asked.length === 3, "多了管道特征 | → 问一次");
  r = await run("npm test | node a.js", B, cfg, m2);
  ok(asked.length === 3 && r.asked === false, "管道也批准过 → 不再问");
  // 直接用记忆验证 grep / sort（即使它们本来就是只读）：gate 依次批准 grep 与 sort（带写文件让它们必须走审批）
  asked = [];
  const m3 = new mod.SessionApprovals();
  const C = agent("mem2");
  await run("grep x f > o1", C, cfg, m3);
  await run("sort f > o2", C, cfg, m3);
  ok(asked.length === 2, "grep > / sort > 各问一次");
  r = await run("grep x f | sort", C, noMem, m3);
  ok(asked.length === 3, "（对照）approvalMemory=off 时仍问");
  r = await run("grep x f | sort > o3", C, cfg, m3);
  ok(asked.length === 4, "grep、sort、> 都批准过但没批准过 | → 问一次");
  r = await run("sort f | grep x > o4", C, cfg, m3);
  ok(asked.length === 5 && r.asked, "管道内写入目标变化时重新确认");
  r = await run("sort f | grep x > o4", C, cfg, m3);
  ok(asked.length === 5 && !r.asked, "相同命令、特征和目标可复用审批");
  // 审计 P2-1：echo 的 > 只给 echo；cat 批准过也不能借来写文件
  asked = [];
  const mP2 = new mod.SessionApprovals();
  const P2 = agent("memP2");
  await run("echo hi > notes.txt", P2, cfg, mP2);
  r = await run("echo bye > ./notes.txt", P2, cfg, mP2);
  ok(asked.length === 1 && !r.asked, "相同目标的等价路径可复用审批");
  r = await run("echo bye 1> notes.txt", P2, cfg, mP2);
  ok(asked.length === 1 && !r.asked, "显式标准输出复用同一目标的默认重定向审批");
  r = await run("echo bye > other.txt", P2, cfg, mP2);
  ok(asked.length === 2 && r.asked, "更换重定向目标时重新确认");
  r = await run("echo bye >> other.txt", P2, cfg, mP2);
  ok(asked.length === 3 && r.asked, "切换追加和覆盖时重新确认");
  {
    const session = agent("copy-source");
    const cache = new mod.SessionApprovals();
    const copy = src => mod.gate({}, cfg, { agent: session }, "cp " + src + " out", W, cache);
    const local = await copy("./input.txt");
    const repeat = await copy("./input.txt");
    const outside = await copy("../input.txt");
    const again = await copy("../input.txt");
    ok(local.asked && !repeat.asked && outside.asked && again.asked,
      "同一目标改用工作区外同名复制源时，既不复用本地审批，也不记忆外部审批");
  }
  for (const prefix of ["git diff --output=", "git interpret-trailers --in-place ", "git mv input.txt ", "sed -i s/a/b/ ", "cp input.txt "]) {
    const session = agent("target-" + prefix);
    const cache = new mod.SessionApprovals();
    const first = await run(prefix + "one.txt", session, cfg, cache);
    const same = await run(prefix + "one.txt", session, cfg, cache);
    const next = await run(prefix + "two.txt", session, cfg, cache);
    ok(first.asked && !same.asked && next.asked, prefix + "只复用同一写入目标");
  }
  asked = [];
  for (const cmd of ["cat f > out.txt", "cat f > out2.txt", "cat /external-fixture/outside.txt", "cat /external-fixture/outside.txt"]) {
    r = await run(cmd, P2, cfg, mP2);
    ok(r.asked, "跨目标写入和工作区外读取不复用审批 " + cmd);
  }
  asked = [];
  r = await run("cat f > .git/hooks/pre-commit", P2, cfg, mP2);
  ok(asked.length === 1 && r.asked === true, "写 .git/hooks 仍每次问");
  r = await run("cat f > .git/hooks/pre-commit", P2, cfg, mP2);
  ok(asked.length === 2 && r.asked === true && /run as code or config/.test(asked[1].reason ?? ""), "写 .git/hooks 批准过也再问，审批框写明原因", String(asked[1] && asked[1].reason));
  // 读取工作区外文件不放行后续的工作区外读取。
  asked = [];
  const m5 = new mod.SessionApprovals();
  const E = agent("mem4");
  await run("grep x /etc/a", E, cfg, m5);
  await run("sort /etc/b", E, cfg, m5);
  ok(asked.length === 2, "grep /etc/a、sort /etc/b（非只读）各问一次");
  r = await run("grep x f | sort", E, cfg, m5);
  ok(asked.length === 2 && r.asked === false, "批准过 grep 与 sort 后：grep x f | sort 免问");
  r = await run("grep x /etc/a | sort", E, cfg, m5);
  ok(asked.length === 3, "非只读组合第一次带 | → 问一次（| 是单独的特征）");
  r = await run("sort /etc/b | grep x /etc/a", E, cfg, m5);
  ok(asked.length === 4 && r.asked, "换序后仍有工作区外读取，须再确认");
  // 带 > 的命令即使命令头都批准过仍要问一次
  asked = [];
  const m4 = new mod.SessionApprovals();
  const D = agent("mem3");
  await run("node gen.js", D, cfg, m4);
  r = await run("node gen.js > out.txt", D, cfg, m4);
  ok(asked.length === 2 && r.asked === true && /> \(writing files inside the workspace\)/.test(asked[1].reason), "命令头批准过、第一次带 > → 仍问一次，理由写明 >", asked[1] && asked[1].reason);
  await run("node gen.js &", D, cfg, m4);
  ok(asked.length === 3, "第一次带后台 & → 问一次");
  r = await run("node gen.js > out.txt", D, cfg, m4);
  ok(asked.length === 3 && r.asked === false, "重复写入同一目标可复用审批");
  await run("rm -rf build", D, cfg, m4);
  await run("rm -rf build", D, cfg, m4);
  ok(asked.length === 5, "危险命令照旧每次问");
  await run("node gen.js > /etc/x", D, cfg, m4);
  ok(asked.length === 6 && /confirmed every time: writes outside the workspace/.test(asked[5].reason), "工作区外写入照旧每次问");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── 输出捕获：头尾 + UTF-8 边界 + 溢出到磁盘 ───────────────────────────────
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-spilltest-"));
  mod._resetSpill({ dir: root });
  const cap = new mod.Capture(100, "stdout");
  const big = Buffer.from("头".repeat(200) + "尾巴END"); // 3 字节字符
  for (let i = 0; i < big.length; i += 7) cap.push(big.subarray(i, i + 7));
  cap.finish();
  const t = cap.text();
  ok(cap.truncated === true && !t.includes("\uFFFD"), "按 UTF-8 字符边界截断（无替换字符）", JSON.stringify(t.slice(0, 40)));
  ok(t.startsWith("头") && t.endsWith("尾巴END") && /…\[\d+ bytes omitted\]…/.test(t), "保留头和尾，中间写明省略字节数", t);
  const kept = Buffer.byteLength(t.replace(/\n…\[\d+ bytes omitted\]…\n/, ""));
  ok(kept <= 100, "头尾合计不超过 maxOutputBytes（" + kept + "）");
  ok(cap.file && fs.readFileSync(cap.file).equals(big), "溢出文件是完整输出", cap.file);
  const originalWrite = fs.writeSync;
  const short = new mod.Capture(10, "stdout");
  try {
    fs.writeSync = (fd, buf) => originalWrite(fd, buf.subarray(0, 7));
    short.push(big);
  } finally {
    fs.writeSync = originalWrite;
    short.finish();
  }
  ok(short.file && fs.readFileSync(short.file).equals(big), "短写时补写剩余字节，文件与原始输出一致");
  if (process.platform !== "win32") ok((fs.statSync(cap.file).mode & 0o777) === 0o600, "溢出文件权限 0600", (fs.statSync(cap.file).mode & 0o777).toString(8));
  ok(path.dirname(cap.file) === root, "溢出文件在 spill 目录里");
  const small = new mod.Capture(100, "stderr");
  small.push(Buffer.from("short"));
  small.finish();
  ok(small.text() === "short" && small.file === undefined, "不超限：原样、不落盘");
  // 总量上限
  mod._resetSpill({ dir: root, used: mod.SPILL_TOTAL_CAP - 50 });
  const capped = new mod.Capture(10, "stdout");
  capped.push(Buffer.alloc(200, 0x61));
  capped.finish();
  ok(capped.spillCapped === true && fs.statSync(capped.file).size < 200 && mod.spillUsage().used <= mod.SPILL_TOTAL_CAP, "进程内 spill 总量 ≤ 64 MB，超出时停写并标注");
  ok(fs.statSync(capped.file).size === 50 && capped.spilledBytes === 50, "到达上限后实际文件字节数不超过剩余配额");
  mod._resetSpill({ dir: undefined });
  // 内存有界：推 5 MB，尾部缓存不随之增长
  mod._resetSpill({ dir: root });
  const huge = new mod.Capture(1000, "stdout");
  const chunk = Buffer.alloc(65536, 0x62);
  for (let i = 0; i < 80; i++) huge.push(chunk);
  huge.finish();
  const mem = huge.tail.reduce((n, b) => n + b.length, 0) + huge.pre.reduce((n, b) => n + b.length, 0);
  ok(mem <= 1000 + 65536 + 1000, "5 MB 输出时内存里只留头尾（" + mem + " 字节）");
  ok(fs.statSync(huge.file).size === 80 * 65536, "5 MB 全部写进溢出文件");
  mod._resetSpill({ dir: undefined });
  // 清理过期目录
  const old = fs.mkdtempSync(path.join(root, mod.SPILL_PREFIX));
  const fresh = fs.mkdtempSync(path.join(root, mod.SPILL_PREFIX));
  const other = fs.mkdtempSync(path.join(root, "unrelated-"));
  const past = (Date.now() - 25 * 3600 * 1000) / 1000;
  fs.utimesSync(old, past, past);
  fs.utimesSync(other, past, past);
  const removed = mod.cleanupStaleSpills(root);
  ok(removed.length === 1 && removed[0] === old && !fs.existsSync(old) && fs.existsSync(fresh) && fs.existsSync(other), "只删 24 小时前的 spill 目录，不碰别的", JSON.stringify(removed));
  fs.rmSync(root, { recursive: true, force: true });
  ok(mod.utf8HeadEnd(Buffer.from("a€"), 2) === 1 && mod.utf8TailStart(Buffer.from("€a"), 1) === 3, "UTF-8 边界辅助函数");
}

// ── 0.1.2 实机报告 P3：宿主进程退出时删掉自己的 spill 目录；removeSpillDir 只删「只装着 spill 日志」的目录 ──
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-spill3-"));
  const mk = (name, files) => { const d = path.join(root, name); fs.mkdirSync(d); for (const f of files) fs.writeFileSync(path.join(d, f), "x"); return d; };
  const good = mk(mod.SPILL_PREFIX + "aaa", [crypto.randomBytes(16).toString("hex") + ".stdout.log"]);
  const mixed = mk(mod.SPILL_PREFIX + "bbb", [crypto.randomBytes(16).toString("hex") + ".stderr.log", "notes.txt"]);
  const wrong = mk("other-prefix-ccc", [crypto.randomBytes(16).toString("hex") + ".stdout.log"]);
  ok(mod.removeSpillDir(good) === true && !fs.existsSync(good), "removeSpillDir 删掉只装着 spill 日志的目录");
  ok(mod.removeSpillDir(mixed) === false && fs.existsSync(path.join(mixed, "notes.txt")), "removeSpillDir 不删混进别的文件的目录");
  ok(mod.removeSpillDir(wrong) === false && fs.existsSync(wrong), "removeSpillDir 不删别的前缀");
  // 子进程：真的溢出一次（目录建在它自己的 TMPDIR 下），退出后目录应该没了
  const { spawnSync } = await import("node:child_process");
  const childTmp = fs.mkdtempSync(path.join(root, "tmp-"));
  const script = `const m = await import(${JSON.stringify(pathToFileURL(path.join(pluginDir, "lib", "index.js")).href)});
const c = new m.Capture(10, "stdout"); c.push(Buffer.alloc(100, 0x61)); c.finish();
if (!c.file) process.exit(3);
console.log(m.spillUsage().dir);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TMPDIR: childTmp, TMP: childTmp, TEMP: childTmp }, encoding: "utf8" });
  const dir = (r.stdout || "").trim();
  ok(r.status === 0 && dir.startsWith(childTmp) && !fs.existsSync(dir) && fs.readdirSync(childTmp).length === 0, "宿主进程退出时删掉本进程的 spill 目录（不等 24 小时）", JSON.stringify({ status: r.status, dir, left: fs.existsSync(childTmp) ? fs.readdirSync(childTmp) : null, err: (r.stderr || "").slice(0, 300) }));
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 0.1.2 实机报告 P5：超时按实际毫秒传给 exe（1600 ms → "1.6"，不再取整成 2 s）──
ok(mod.timeoutSeconds(1600) === "1.6" && mod.timeoutSeconds(1200) === "1.2" && mod.timeoutSeconds(120000) === "120" && mod.timeoutSeconds(1) === "0.001", "timeoutMs → --timeout 秒数不取整", [1600, 1200, 120000, 1].map(mod.timeoutSeconds).join(","));

// ── 超时标记：区分真超时与脚本自己 exit 124（用 POSIX 假 exe）─────────────────
if (process.platform !== "win32") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-fake-"));
  const fake = path.join(dir, "fake-flash-sh");
  // 参数：--timeout N -c CMD；CMD 里写 "MARK" 时模拟 exe 的超时退出
  fs.writeFileSync(fake, '#!/bin/sh\nshift 2; shift\ncase "$1" in\n  MARK) sleep 1; echo "flash-sh: timed out after 1s, process tree killed" >&2; exit 124;;\n  HANG) exec sleep 30;;\n  ENV) env;;\n  *) eval "$1";;\nesac\n', { mode: 0o755 });
  let r = await mod.runFlashSh(fake, { command: "exit 124", cwd: dir, timeoutMs: 5000, maxOutputBytes: 1000 });
  ok(r.exitCode === 124 && r.timedOut === false, "脚本自己 exit 124 → timedOut=false", JSON.stringify(r));
  r = await mod.runFlashSh(fake, { command: "MARK", cwd: dir, timeoutMs: 1000, maxOutputBytes: 1000 });
  ok(r.exitCode === 124 && r.timedOut === true, "exe 超时标记 + 124 → timedOut=true", JSON.stringify(r));
  const t0 = Date.now();
  r = await mod.runFlashSh(fake, { command: "HANG", cwd: dir, timeoutMs: 1000, maxOutputBytes: 1000, graceMs: 300 });
  ok(r.timedOut === true && /killed by the plugin/.test(r.error ?? "") && Date.now() - t0 < 4000, "exe 没按时退出 → 插件在宽限后硬杀（" + (Date.now() - t0) + "ms）", JSON.stringify(r));
  process.env.SOME_API_KEY = "leak";
  process.env.DSH_SOMETHING = "leak";
  r = await mod.runFlashSh(fake, { command: "ENV", cwd: dir, timeoutMs: 5000, maxOutputBytes: 100000 });
  ok(r.exitCode === 0 && !/SOME_API_KEY|DSH_SOMETHING/.test(r.stdout) && /PATH=/.test(r.stdout), "默认子进程环境经 childEnv 脱敏");
  process.env.FLASH_SH_NO_APPLETS = "1";
  process.env.FLASH_SH_SELF_SH = "0";
  process.env.FLASH_SH_READ_BYTES = "1";
  r = await mod.runFlashSh(fake, { command: "ENV", cwd: dir, timeoutMs: 5000, maxOutputBytes: 100000 });
  ok(r.exitCode === 0 && !/FLASH_SH_NO_APPLETS|FLASH_SH_SELF_SH/.test(r.stdout) && /FLASH_SH_READ_BYTES=1/.test(r.stdout), "子进程拿不到 FLASH_SH_NO_APPLETS / FLASH_SH_SELF_SH，FLASH_SH_READ_BYTES 照传", r.stdout.split("\n").filter((l) => /FLASH_SH/.test(l)).join(","));
  delete process.env.FLASH_SH_NO_APPLETS;
  delete process.env.FLASH_SH_SELF_SH;
  delete process.env.FLASH_SH_READ_BYTES;
  delete process.env.SOME_API_KEY;
  delete process.env.DSH_SOMETHING;
  fs.rmSync(dir, { recursive: true, force: true });
} else {
  console.log("  - Windows 上跳过 POSIX 假 exe 的超时标记测试（host 自测用真实 exe 覆盖）");
}

// ── 第二轮审计：环境脱敏补充 / spill 命名与清理 / taskkill 参数 / 杀不掉时强行收尾 / workdir 越界 ────────────
{
  const e = mod.childEnv({
    PATH: "/bin", NODE_PATH: "/n", LD_LIBRARY_PATH: "/l", GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@x", PWD: "/w", HTTP_PROXY: "http://proxy:8080",
    AWS_REGION: "r", AWS_PROFILE: "p", aws_access_key_id: "k", GITHUB_WORKSPACE: "/g", GITHUB_PAT: "p", GH_ENTERPRISE_TOKEN: "t", NPM_CONFIG_REGISTRY: "https://r", NPM_CONFIG__AUTH: "x",
    "npm_config_//registry.npmjs.org/:_authToken": "t", AZURE_DEVOPS_EXT_PAT: "p", MY_PAT: "p", PAT: "p", DOCKER_AUTH_CONFIG: "{}", X_AUTHORIZATION: "b", SSH_AUTH_SOCK: "/s",
    CI_JOB_JWT: "j", SESSION_COOKIE: "c", DATABASE_URL: "postgres://u:pw@h/db", HTTPS_PROXY: "http://user:pw@proxy:8080",
  });
  const kept = ["PATH", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "PWD", "HTTP_PROXY"];
  ok(kept.every((k) => k in e) && !("LD_LIBRARY_PATH" in e), "childEnv 保留 PATH、GIT_AUTHOR_*、PWD、不带账号密码的代理，并剔除 LD_LIBRARY_PATH", JSON.stringify(Object.keys(e)));
  const gone = ["AWS_REGION", "AWS_PROFILE", "aws_access_key_id", "GITHUB_WORKSPACE", "GITHUB_PAT", "GH_ENTERPRISE_TOKEN", "NPM_CONFIG_REGISTRY", "NPM_CONFIG__AUTH", "npm_config_//registry.npmjs.org/:_authToken", "AZURE_DEVOPS_EXT_PAT", "MY_PAT", "PAT", "DOCKER_AUTH_CONFIG", "X_AUTHORIZATION", "SSH_AUTH_SOCK", "CI_JOB_JWT", "SESSION_COOKIE", "DATABASE_URL", "HTTPS_PROXY"];
  ok(gone.every((k) => !(k in e)), "childEnv 去掉 AWS_* / GITHUB_* / GH_* / NPM_CONFIG_*（不分大小写）/ *_PAT / *_AUTH* / JWT / COOKIE / 值里带账号密码的 URL", JSON.stringify(gone.filter((k) => k in e)));
  // 第六轮审计 P2-5：*_PASS、*_PWD（不含 PWD/OLDPWD）、*OAUTH*、单 token URL（不含路径里的 @scope）
  const e2 = mod.childEnv({
    PWD: "/w", OLDPWD: "/old", COMPASS: "north", PKG_URL: "https://example.com/@scope/pkg",
    DB_PASS: "p", REDIS_PWD: "p", MY_OAUTH_CLIENT: "o", GIT_URL: "https://ghp_secret@github.com/org/repo.git",
  });
  ok(["PWD", "OLDPWD", "COMPASS", "PKG_URL"].every((k) => k in e2), "childEnv 保留 PWD / OLDPWD / COMPASS / 路径含 @scope 的 URL", JSON.stringify(Object.keys(e2)));
  ok(["DB_PASS", "REDIS_PWD", "MY_OAUTH_CLIENT", "GIT_URL"].every((k) => !(k in e2)), "childEnv 去掉 *_PASS / *_PWD / *OAUTH* / 单 token URL", JSON.stringify(Object.keys(e2)));
}
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-spill2-"));
  mod._resetSpill({ dir: root });
  const names = [];
  for (let i = 0; i < 3; i++) { const c = new mod.Capture(4, "stdout"); c.push(Buffer.from("0123456789")); c.finish(); names.push(path.basename(c.file)); }
  ok(names.every((n) => /^[0-9a-f]{32}\.stdout\.log$/.test(n)) && new Set(names).size === 3, "spill 文件名是 128 位随机数（不含 pid / 时间 / 序号）", names.join(" "));
  mod._resetSpill({ dir: undefined });
  const past = (Date.now() - 25 * 3600 * 1000) / 1000;
  const mine = fs.mkdtempSync(path.join(root, mod.SPILL_PREFIX));
  fs.writeFileSync(path.join(mine, "0".repeat(32) + ".stdout.log"), "x");
  const mixed = fs.mkdtempSync(path.join(root, mod.SPILL_PREFIX));
  fs.writeFileSync(path.join(mixed, "someone-elses.txt"), "keep");
  const nested = fs.mkdtempSync(path.join(root, mod.SPILL_PREFIX));
  fs.mkdirSync(path.join(nested, "sub"));
  const victim = fs.mkdtempSync(path.join(root, "victim-"));
  fs.writeFileSync(path.join(victim, "precious"), "keep");
  let linked = false;
  try { fs.symlinkSync(victim, path.join(root, mod.SPILL_PREFIX + "link"), process.platform === "win32" ? "junction" : "dir"); linked = true; } catch (error) {}
  for (const d of [mine, mixed, nested, victim]) fs.utimesSync(d, past, past);
  const removed = mod.cleanupStaleSpills(root);
  ok(removed.length === 1 && removed[0] === mine && !fs.existsSync(mine), "清理只删「只装着 spill 日志」的过期目录", JSON.stringify(removed));
  ok(fs.existsSync(path.join(mixed, "someone-elses.txt")) && fs.existsSync(path.join(nested, "sub")), "目录里混进别的文件 / 子目录 → 整个跳过，不递归删除");
  ok(fs.existsSync(path.join(victim, "precious")) && (!linked || fs.existsSync(path.join(root, mod.SPILL_PREFIX + "link"))), "名字像 spill 的符号链接 / 联接点不跟进、不删" + (linked ? "" : "（本机建不了链接，只验证了其余部分）"));
  fs.rmSync(root, { recursive: true, force: true });
}
{
  const t = mod.taskkillCommand(4242, { SystemRoot: "C:\\Windows" });
  ok(t.file === "C:\\Windows\\System32\\taskkill.exe" && JSON.stringify(t.args) === '["/PID","4242","/T","/F"]', "taskkill：System32 绝对路径 + /PID <pid> /T /F", JSON.stringify(t));
  ok(mod.taskkillCommand(1, {}).file === "C:\\Windows\\System32\\taskkill.exe" && mod.taskkillCommand(1, { windir: "D:\\Win" }).file === "D:\\Win\\System32\\taskkill.exe", "taskkill：没有 SystemRoot 时用 windir / 默认 C:\\Windows");
}
if (process.platform !== "win32") {
  // 孙进程攥着 stdout 不放：插件杀掉进程组后一定返回，不挂死
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-stuck-"));
  const fake = path.join(dir, "fake");
  fs.writeFileSync(fake, '#!/bin/sh\nshift 3\nsleep 30 &\necho started\nwait\n', { mode: 0o755 });
  const t0 = Date.now();
  const r = await mod.runFlashSh(fake, { command: "x", cwd: dir, timeoutMs: 1000, maxOutputBytes: 1000, graceMs: 200, closeDeadlineMs: 500 });
  const ms = Date.now() - t0;
  ok(r.timedOut === true && ms < 4000 && /started/.test(r.stdout), "exe 与它的孙进程都不退：硬杀进程组后 " + ms + " ms 内返回", JSON.stringify(r));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const t1 = Date.now();
  const r2 = await mod.runFlashSh(fake, { command: "x", cwd: dir, timeoutMs: 20000, maxOutputBytes: 1000, signal: ac.signal, closeDeadlineMs: 500 });
  ok(r2.exitCode === 130 || /cancelled/.test(r2.error ?? ""), "取消：杀掉进程组并返回（" + (Date.now() - t1) + " ms）", JSON.stringify(r2));
  fs.rmSync(dir, { recursive: true, force: true });
}
{
  const R = (wd, base, ws) => { try { return mod.resolveWorkdir(wd, base, ws, "win32"); } catch (error) { return "ERR:" + error.message; } };
  ok(R("/d/x", "C:\\w", "C:\\w") === "D:\\x", "Windows：workdir /d/x → D:\\x（与 flash-sh、分类器一致）");
  ok(R("sub\\..\\..\\up", "C:\\w\\proj", "C:\\w\\proj") === "C:\\w\\up", "Windows：.. 按词法归一（之后由审批分类器判断在不在工作区）");
  ok(/^ERR:.*network share/.test(R("\\\\evil\\share", "C:\\w", "C:\\w")) && /^ERR:/.test(R("//evil/share/x", "C:\\w", "C:\\w")) && /^ERR:/.test(R("\\\\.\\PhysicalDrive0", "C:\\w", "C:\\w")), "Windows：UNC / \\\\.\\ 设备 workdir 在 stat 之前就拒绝（不触发 SMB 认证）");
  ok(R("\\\\srv\\share\\proj\\sub", "\\\\srv\\share\\proj", "\\\\srv\\share\\proj") === "\\\\srv\\share\\proj\\sub", "工作区本身在网络共享上时，共享内的 workdir 照常");
  ok(mod.resolveWorkdir("../x", "/w/p", "/w/p", "linux") === "/w/x" && mod.resolveWorkdir("", "/w/p", "/w/p", "linux") === "/w/p", "POSIX：相对路径按工作区解析，空 = 工作区");
  const W = { workspace: "C:\\w\\proj", platform: "win32", tmpdir: "C:\\T", followLinks: false };
  ok(mod.classifyCommand("ls", { ...W, cwd: "D:\\w\\proj" }).cacheable === false && mod.classifyCommand("ls", { ...W, cwd: "C:\\w\\proj\\..\\other" }).cacheable === false, "workdir 换盘符 / .. 出工作区 → 每次都问");
  const windowsPaths = { ...W, cwd: "C:\\w\\proj" };
  ok(mod.classifyCommand('echo "//server/share"', windowsPaths).readOnly, "打印路径文本不访问共享目录");
  ok(!mod.classifyCommand("echo //server/share/*", windowsPaths).cacheable, "未引用的共享目录通配需要扫描目录");
  ok(!mod.classifyCommand("echo hi > //server/share/log.txt", windowsPaths).cacheable, "共享目录重定向仍是文件操作");
  ok(mod.classifyCommand("ls //evil/share", { ...W, cwd: "C:\\w\\proj" }).cacheable === false, "命令参数里有 UNC 路径 → 每次都问（读也会触发 SMB 认证）");
  if (process.platform !== "win32") {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".flash-sh-wd-"))); // 不放 /tmp：临时目录本身是允许的根
    fs.mkdirSync(path.join(root, "ws"));
    fs.mkdirSync(path.join(root, "out"));
    fs.symlinkSync(path.join(root, "out"), path.join(root, "ws", "esc"));
    const ctx = { workspace: path.join(root, "ws"), platform: process.platform, tmpdir: "/nonexistent" };
    ok(mod.classifyCommand("ls", { ...ctx, cwd: path.join(root, "ws", "esc") }).cacheable === false && mod.classifyCommand("ls", { ...ctx, cwd: path.join(root, "ws") }).cacheable === true, "workdir 是指向工作区外的符号链接 → 每次都问");
    const tmpLinkDir = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-tmplink-"));
    fs.symlinkSync(path.join(root, "out"), path.join(tmpLinkDir, "l"));
    ok(mod.classifyCommand("echo x > " + path.join(tmpLinkDir, "l", "f"), { ...ctx, cwd: path.join(root, "ws"), tmpdir: os.tmpdir() }).cacheable === false && mod.classifyCommand("echo x > " + path.join(tmpLinkDir, "f"), { ...ctx, cwd: path.join(root, "ws"), tmpdir: os.tmpdir() }).cacheable === true, "临时目录豁免也按真实路径复核：经 /tmp 里的符号链接写到外面 → 每次都问");
    fs.rmSync(tmpLinkDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// ── 协调器：presets 子功能优先，独立行让位；任一方卸载后另一方接管 ────────────────
{
  const mkRegistry = () => {
    const tools = new Map();
    const listeners = [];
    const reg = {
      tools,
      listeners,
      calls: 0,
      layers: {}, // 与 DSH rc.1/rc.3/rc.5 一致：ToolsService 有实例字段 layers
      get: (n) => tools.get(n),
      register(def) {
        reg.calls += 1;
        if (tools.has(def.name)) throw new Error("duplicate " + def.name);
        tools.set(def.name, def);
        return () => { if (tools.get(def.name) === def) { tools.delete(def.name); for (const l of listeners) l(); } };
      },
    };
    return reg;
  };
  const resetIntent = () => { mod.presetsIntent().state = undefined; mod.presetsIntent().listeners.clear(); };
  const mkCtx = (registry, logs) => {
    const effects = [];
    return {
      effects,
      get: (n) => (n === "tools" ? registry : undefined),
      logger: { info: (_f, l) => logs.push(l), warn: (_f, l) => logs.push(l), error: (_f, l) => logs.push(l) },
      effect(fn) { const d = fn(); effects.push(d); return d; },
      on(ev, fn) { if (ev === "tools/change") registry.listeners.push(fn); },
      dispose() { for (const d of effects.splice(0)) d(); },
    };
  };
  const bin = process.execPath;
  const base = { enabled: true, allowNonWindows: true, binPath: bin };
  const presetsPlugin = mod.createPlugin({ owner: "dsh-flash-presets" });
  const standalonePlugin = mod.default;
  ok(standalonePlugin.name === "fl-bash" && typeof presetsPlugin.apply === "function" && presetsPlugin.Config === mod.Config, "createPlugin 返回完整插件对象（name / inject / Config / apply）");
  const saved = { ...process.env };
  delete process.env.DSH_FL_BASH;
  delete process.env.DSH_FL_BASH_BIN;
  delete process.env.DSH_FL_BASH_ANY_PLATFORM;
  delete process.env.DSH_FLASH_SH;
  delete process.env.DSH_FLASH_SH_BIN;
  for (const order of ["standalone-first", "presets-first"]) {
    resetIntent();
    const reg = mkRegistry();
    const logs = [];
    const cS = mkCtx(reg, logs);
    const cP = mkCtx(reg, logs);
    if (order === "standalone-first") { standalonePlugin.apply(cS, base); presetsPlugin.apply(cP, base); }
    else { presetsPlugin.apply(cP, base); standalonePlugin.apply(cS, base); }
    const snap = mod.claimsSnapshot().filter((x) => x.active);
    ok(reg.tools.size === 1 && snap.length === 1 && snap[0].owner === "dsh-flash-presets", order + "：只注册一个 fl_bash，归 presets 子功能", JSON.stringify(mod.claimsSnapshot()) + " " + logs.join(" | "));
    ok(logs.some((l) => /provided by dsh-flash-presets.*fl-bash（单独安装，fl-bash-standalone 行） skips registering it/.test(l)), order + "：独立行写日志说明让位", logs.join(" | "));
    ok(reg.calls === 1 && !logs.some((l) => /handed over/.test(l)), order + "：启动期间 register 只被调用 1 次（独立行不先注册再交出，没有双注册窗口）", "calls=" + reg.calls + " " + logs.join(" | "));
    cP.dispose();
    const after = mod.claimsSnapshot();
    ok(reg.tools.size === 1 && after.length === 1 && after[0].owner === "fl-bash" && after[0].active, order + "：presets 那边卸载后独立行接管", JSON.stringify(after));
    cS.dispose();
    ok(reg.tools.size === 0 && mod.claimsSnapshot().length === 0, order + "：都卸载后注册表干净");
  }
  for (const release of ["agent", "plugin"]) {
    resetIntent();
    const reg = mkRegistry();
    const ctx = mkCtx(reg, []);
    const hooks = {};
    ctx.on = (event, fn) => { hooks[event] = fn; };
    presetsPlugin.apply(ctx, base);
    let resume, observed, policyReads = 0;
    const workingDirectory = { ensure(_agent, signal) {
      observed = signal;
      return new Promise(resolve => { resume = resolve; });
    } };
    const agent = { session: { id: "closing" }, ctx: { get(name) {
      if (name === "workingDirectory") return workingDirectory;
      if (name === "sandboxPolicy") policyReads++;
    } } };
    const pending = reg.get("fl_bash").execute({ command: "echo late" }, { agent });
    if (release === "agent") hooks["agent/disposed"]({ agent });
    else ctx.dispose();
    resume(process.cwd());
    const error = await pending.catch(e => e);
    ok(observed?.aborted && error?.name === "AbortError" && policyReads === 0,
      release + " 释放后工作区初始化才返回，不再读取策略、请求审批或运行命令");
    ctx.dispose();
  }
  // ── 第二轮审计 T2/T3：入场时机、layers 缺失时的退化、配置矛盾 ──
  {
    // 独立行先到、presets 表态 pending → 独立行一直不注册；presets 子功能到来后只注册它
    resetIntent();
    mod._setDeferTimings({ long: 400, short: 150 });
    const reg = mkRegistry();
    const logs = [];
    mod.setPresetsIntent("pending");
    const cS = mkCtx(reg, logs);
    standalonePlugin.apply(cS, base);
    await new Promise((r) => setTimeout(r, 200));
    ok(reg.calls === 0 && reg.tools.size === 0 && logs.some((l) => /waiting up to 400 ms/.test(l)), "presets 表态 pending：独立行等待（200 ms 内不注册）", logs.join(" | "));
    mod.setPresetsIntent("loading");
    const cP = mkCtx(reg, logs);
    presetsPlugin.apply(cP, { ...base, approval: "off" });
    ok(reg.calls === 1 && mod.claimsSnapshot().find((x) => x.active)?.owner === "dsh-flash-presets", "presets 子功能到来：只注册它一次");
    ok(logs.some((l) => /Its settings differ and are NOT in effect: approval \("sandboxed" here vs "off"\)/.test(l)), "两边配置矛盾：独立行让位时 warn 写明哪些字段不生效", logs.filter((l) => /differ/.test(l)).join(" | "));
    cP.dispose();
    ok(reg.tools.size === 1 && mod.claimsSnapshot().find((x) => x.active)?.owner === "fl-bash", "presets 卸载后独立行接管");
    cS.dispose();
  }
  {
    // presets 表态 none → 独立行立刻注册
    resetIntent();
    const reg = mkRegistry();
    const logs = [];
    const cS = mkCtx(reg, logs);
    mod.setPresetsIntent("pending");
    standalonePlugin.apply(cS, base);
    ok(reg.calls === 0, "pending 时先不注册");
    mod.setPresetsIntent("none");
    ok(reg.calls === 1 && reg.tools.size === 1, "presets 表态 none → 独立行随即注册");
    cS.dispose();
  }
  {
    // 配置树里看得到同级行、没有 flash-presets → 不等
    resetIntent();
    const reg = mkRegistry();
    const logs = [];
    const cS = mkCtx(reg, logs);
    cS.fiber = { entry: { parent: { data: [{ id: "fl-bash-standalone", name: "fl-bash" }, { id: "other", name: "x" }] } } };
    standalonePlugin.apply(cS, base);
    ok(reg.calls === 1 && !logs.some((l) => /waiting/.test(l)), "加载器配置里没有 presets 的 fl-bash 行 → 独立行立即注册");
    cS.dispose();
    const cS2 = mkCtx(reg, logs);
    cS2.fiber = { entry: { parent: { data: [{ id: "fl-bash", name: "dsh-flash-presets/fl-bash", disabled: true }] } } };
    standalonePlugin.apply(cS2, base);
    ok(reg.tools.size === 1, "flash-presets 行被整行关掉（disabled: true）→ 独立行立即注册");
    cS2.dispose();
    ok(mod.presetsRowHint({ fiber: { entry: { parent: { data: [{ id: "fl-bash", name: "dsh-flash-presets/fl-bash" }] } } } }) === "present" && mod.presetsRowHint({}) === "unknown", "presetsRowHint：present / unknown");
  }
  {
    // 什么都不知道：短等后注册；知道 flash-presets 行存在但它一直不表态：长等后注册（warn）
    resetIntent();
    const reg = mkRegistry();
    const logs = [];
    const cS = mkCtx(reg, logs);
    standalonePlugin.apply(cS, base);
    ok(reg.calls === 0, "不知道 presets 在不在：先不注册");
    await new Promise((r) => setTimeout(r, 250));
    ok(reg.calls === 1 && logs.some((l) => /did not report within 150 ms/.test(l)), "短等（150 ms）后独立行注册", logs.join(" | "));
    cS.dispose();
    const cS2 = mkCtx(reg, logs);
    cS2.fiber = { entry: { parent: { data: [{ id: "fl-bash", name: "dsh-flash-presets/fl-bash" }] } } };
    standalonePlugin.apply(cS2, base);
    await new Promise((r) => setTimeout(r, 250));
    ok(reg.tools.size === 0, "flash-presets 行存在：短时限过了仍在等");
    await new Promise((r) => setTimeout(r, 250));
    ok(reg.tools.size === 1, "长时限（400 ms）过了 presets 仍不表态 → 独立行注册");
    cS2.dispose();
    // 等待中被卸载：不注册、定时器清掉
    const cS3 = mkCtx(reg, logs);
    standalonePlugin.apply(cS3, base);
    cS3.dispose();
    await new Promise((r) => setTimeout(r, 250));
    ok(reg.tools.size === 0 && mod.claimsSnapshot().length === 0, "等待中被卸载 → 不注册");
  }
  {
    // ToolsService 没有 layers（DSH 改了内部结构）：两个插件拿到的是不同代理 → 退回进程内共同身份，仍只注册一个、presets 优先
    resetIntent();
    const under = mkRegistry();
    const proxy = () => ({ get: (n) => under.get(n), register: (d) => under.register(d), listeners: under.listeners });
    ok(mod.registryKey(proxy()) === mod.SHARED_REGISTRY_KEY && mod.registryKey(under) === under.layers, "registryKey：有 layers 用 layers；没有就用进程内共同身份（不退回代理本身）");
    const logs = [];
    const cS = mkCtx(proxy(), logs);
    const cP = mkCtx(proxy(), logs);
    mod.setPresetsIntent("none");
    standalonePlugin.apply(cS, base);
    presetsPlugin.apply(cP, base);
    ok(under.tools.size === 1 && mod.claimsSnapshot().filter((x) => x.active).map((x) => x.owner).join() === "dsh-flash-presets" && logs.some((l) => /no 'layers' field/.test(l)), "没有 layers：仍只注册一个，presets 优先，并记日志", JSON.stringify(mod.claimsSnapshot()));
    cP.dispose();
    ok(under.tools.size === 1 && mod.claimsSnapshot()[0]?.owner === "fl-bash", "没有 layers：presets 卸载后独立行接管");
    cS.dispose();
  }
  mod._setDeferTimings({ long: 15000, short: 3000 });
  resetIntent();
  // 第三方已注册 fl_bash：不抢，等它消失
  {
    const reg = mkRegistry();
    const logs = [];
    const foreignDispose = reg.register({ name: "fl_bash", description: "third-party" });
    const cP = mkCtx(reg, logs);
    presetsPlugin.apply(cP, base);
    ok(reg.tools.get("fl_bash").description === "third-party" && logs.some((l) => /already registered by another plugin/.test(l)), "第三方已有 fl_bash → 不覆盖，记日志");
    foreignDispose();
    ok(reg.tools.get("fl_bash")?.description === mod.DESCRIPTION && logs.some((l) => /took over/.test(l)), "第三方注销后接管");
    cP.dispose();
  }
  // 自定义 exe：warn + sha256；环境变量换 exe：info
  {
    const reg = mkRegistry();
    const logs = [];
    process.env.DSH_FLASH_SH_BIN = bin;
    mod.setPresetsIntent("none");
    const c1 = mkCtx(reg, logs);
    standalonePlugin.apply(c1, { enabled: true, allowNonWindows: true });
    ok(logs.some((l) => /binPath taken from the environment variable DSH_FL_BASH_BIN \/ DSH_FLASH_SH_BIN/.test(l)), "环境变量换 exe：日志提示");
    ok(logs.some((l) => /non-bundled flash-sh executable: .* sha256=[0-9a-f]{64}/.test(l)), "非内置 exe：warn 并打印 sha256", logs.join(" | "));
    c1.dispose();
    delete process.env.DSH_FLASH_SH_BIN;
  }
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
}

// ── 工具定义 ────────────────────────────────────────────────────────────
const def = mod.toolDefinition({}, mod.resolveConfig({ enabled: true }, env({})), "/nonexistent");
ok(def.name === "fl_bash", "工具名 fl_bash（不占 bash/pwsh/run_code）");
ok(mod.resolveConfig({}, { DSH_FL_BASH: "1", DSH_FLASH_SH: "0" }).enabled === true && mod.resolveConfig({}, { DSH_FLASH_SH: "1" }).enabled === true, "新环境变量 DSH_FL_BASH 优先，旧名 DSH_FLASH_SH 仍认");
ok(mod.resolveConfig({}, { DSH_FL_BASH_BIN: "/n", DSH_FLASH_SH_BIN: "/o" }).binPath === "/n", "DSH_FL_BASH_BIN 优先于旧名");
ok(def.parameters.additionalProperties === false && def.parameters.required.includes("command"), "参数 schema：command 必填、无多余字段");
ok(def.timeoutMs === 610000, "宿主侧协作上限 = maxTimeoutMs + 10s");
const types = [];
(function walk(n) {
  if (n && typeof n === "object") {
    if ("type" in n) types.push(n.type);
    for (const x of Object.values(n)) walk(x);
  }
})(mod.OUTPUT_SCHEMA);
ok(types.every((t) => typeof t === "string"), "输出 schema 只用单一 type");
ok(mod.renderResult({ exitCode: 3, stdout: "a\n", stderr: "b\n", timedOut: false, truncated: false }) === "a\n[stderr]\nb\n\n[exit code: 3]", "渲染格式");
ok(/full output: \/x\/o\.log , \/x\/e\.log/.test(mod.renderResult({ exitCode: 0, stdout: "a", stderr: "", timedOut: false, truncated: true, spillPath: "/x/o.log", stderrSpillPath: "/x/e.log" })), "截断时渲染两个溢出文件路径");
ok(mod.DESCRIPTION.length < 1600, "工具描述 " + mod.DESCRIPTION.length + " 字符");
ok(["workdir", "-Command '", "$_", "separate quoted path argument", "Never embed /tmp/x or /c/x in Python/Node code", "exitCode/stdout/stderr"].every(s => mod.DESCRIPTION.includes(s)),
  "首次使用提示覆盖工作目录、PowerShell 引号、原生程序路径与返回字段");
ok(mod.DESCRIPTION.includes("open(sys.argv[1]") && mod.DESCRIPTION.includes('"/tmp/a b.txt"'),
  "Python 示例从独立参数读取带空格的文件名");
{
  const ps = 'powershell.exe -NoProfile -Command "$p=Get-Location; $p.Path"';
  const failure = "    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException\r\n";
  const missing = "FileNotFoundError: [Errno 2] No such file or directory: '/tmp/example.json'";
  const py = "python -c 'print(open(\"/tmp/example.json\").read())'";
  const diagnose = (cmd, stderr, extra) => mod.diagnoseCommand(cmd, { stdout: "", stderr, exitCode: 1, ...extra });
  ok(diagnose(ps, "    + FullyQualifiedErrorId : CommandNotFoundException") === "powershell-quoting" &&
    diagnose('powershell -Command "Get-Item \\"x\\" | Where-Object { $_.Name }"', failure) === "powershell-quoting" &&
    diagnose('echo ok; pwsh -c "Get-Process | Where-Object { $_.Id }" 2>&1 | head', "", { stdout: failure, exitCode: 0 }) === "powershell-quoting" &&
    diagnose(ps + "; echo done", failure, { exitCode: 0 }) === "powershell-quoting",
    "PowerShell 参数与真实错误同时匹配，覆盖合并 stderr 和管道退出码 0");
  ok([
    "powershell -Command '$p=Get-Location; $p.Path'",
    'powershell -Command "\\$p=Get-Location; \\$p.Path"',
    'powershell -Command "Get-Process"',
    "echo '" + ps + "'",
    "cat <<'TXT'\n" + ps + "\nTXT",
  ].every(cmd => !diagnose(cmd, failure)) &&
    !diagnose(ps, "unrelated cmdlet failure") && !diagnose(ps, "", { stdout: failure }) &&
    !diagnose(ps, failure, { sandbox: { denied: true } }) && !diagnose(ps, failure, { timedOut: true }) &&
    !diagnose(ps, failure, { error: "cancelled" }), "正确引号、转义、文本、非相关错误、拒绝、超时和取消不提示");
  ok(diagnose(py, missing) === "native-path" &&
    diagnose("node.exe -e 'fs.readFileSync(\"/c/data.txt\")'", "Error: ENOENT: no such file or directory, open '/c/data.txt'") === "native-path" &&
    !diagnose("python -c 'import sys; print(open(sys.argv[1]))' /tmp/example.json", missing) &&
    !diagnose(py, missing.replace("example", "other")) && !diagnose("cat /tmp/example.json", missing),
    "只有内嵌 Python/Node 源码与缺失路径相符时提示路径转换");
}
// 0.1.7：resolveWorkdir 在 Windows 上把 /tmp 映射到 os.tmpdir()；runFlashSh ENOENT 统一返回 127
ok(mod.resolveWorkdir("/tmp", "C:\\w\\proj", "C:\\w\\proj", "win32", "C:\\TempDir") === "C:\\TempDir", "resolveWorkdir('/tmp') 在 Windows 映射到 tmpdir");
ok(mod.resolveWorkdir("/tmp/sub", "C:\\w\\proj", "C:\\w\\proj", "win32", "C:\\TempDir") === "C:\\TempDir\\sub", "resolveWorkdir('/tmp/sub') 在 Windows 映射到 tmpdir\\sub");
{
  const r = await mod.runFlashSh(path.join(os.tmpdir(), "definitely-no-such-flash-sh-bin-99999.exe"), { command: "echo hi", cwd: os.tmpdir(), timeoutMs: 3000 });
  ok(r.exitCode === 127 && typeof r.error === "string" && r.error.length > 0, "runFlashSh 找不到二进制时返回 exitCode=127（非 libuv 负 errno）", JSON.stringify(r));
}
// 0.1.9：EACCES / EPERM 返回 126（按 err.code 字符串判定，避免 libuv 负 errno -13）
{
  ok(mod.spawnExitCode(-13, { code: "EACCES" }, null) === 126, "spawnExitCode: EACCES + code=-13 → 126");
  ok(mod.spawnExitCode(-1, { code: "EPERM" }, null) === 126, "spawnExitCode: EPERM + code=-1 → 126");
  ok(mod.spawnExitCode(-2, { code: "ENOENT" }, null) === 127, "spawnExitCode: ENOENT + code=-2 → 127");
  ok(mod.spawnExitCode(0, undefined, "abort") === 130 && mod.spawnExitCode(0, undefined, "guard") === 124, "取消和硬超时优先于进程退出码");
  ok(mod.spawnExitCode(-13) === 1 && mod.spawnExitCode(null) === 1, "未知和负退出码视为执行错误");
  ok(mod.taskkillCommand(42, { sYsTeMrOoT: "D:\\OS" }).file === "D:\\OS\\System32\\taskkill.exe", "Windows 系统目录忽略变量名大小写");
  const cleanEnv = mod.childEnv({ TestVar: "A", TESTVAR: "B", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.bareRepository", GIT_CONFIG_VALUE_0: "all" });
  ok(cleanEnv.GIT_CONFIG_COUNT === "1" && cleanEnv.GIT_CONFIG_VALUE_0 === "explicit", "只保留受管 Git 配置");
  ok(cleanEnv.TESTVAR === "B" && (process.platform === "win32" ? !("TestVar" in cleanEnv) : cleanEnv.TestVar === "A"), "仅在 Windows 合并环境变量大小写变体");
  ok(mod.fitCols("text", 0) === "" && mod.fitCols("🚗", 1) === "…", "审批卡零列和宽字符截断");
  ok(mod.spawnExitCode(42, undefined, null) === 42, "spawnExitCode: 正常退出码保留真实值");
  ok(mod.spawnExitCode(null, undefined, "abort") === 130 && mod.spawnExitCode(null, undefined, "guard") === 124, "spawnExitCode: abort=130 / guard=124");
  if (process.platform !== "win32") {
    const td = fs.mkdtempSync(path.join(os.tmpdir(), "fl-eacces-"));
    try {
      const target = path.join(td, "noexec.sh");
      fs.writeFileSync(target, "#!/bin/sh\necho hi\n", { mode: 0o644 });
      const r = await mod.runFlashSh(target, { command: "echo hi", cwd: os.tmpdir(), timeoutMs: 3000 });
      ok(r.exitCode === 126 && typeof r.error === "string" && r.error.length > 0, "runFlashSh 不可执行文件（EACCES）返回 exitCode=126", JSON.stringify(r));
    } finally {
      fs.rmSync(td, { recursive: true, force: true });
    }
  }
}
// 0.1.9：supportsStandbyVersion 版本门槛（≥ 0.1.9）及不兼容二进制自动停用待命进程
{
  ok(mod.supportsStandbyVersion("flash-sh 0.1.9 (bash-compatible subset)") === true, "supportsStandbyVersion: 0.1.9 → true");
  ok(mod.supportsStandbyVersion("flash-sh 0.2.0 (bash-compatible subset)") === true, "supportsStandbyVersion: 0.2.0 → true");
  ok(mod.supportsStandbyVersion("flash-sh 1.0.0 (bash-compatible subset)") === true, "supportsStandbyVersion: 1.0.0 → true");
  ok(mod.supportsStandbyVersion("flash-sh 0.1.8 (bash-compatible subset)") === false, "supportsStandbyVersion: 0.1.8 → false（无 FSHR 握手）");
  ok(mod.supportsStandbyVersion("flash-sh 0.0.9 (bash-compatible subset)") === false, "supportsStandbyVersion: 0.0.9 → false");
  ok(mod.supportsStandbyVersion("flash-sh 0.1.6 (bash-compatible subset)") === false, "supportsStandbyVersion: 0.1.6 → false");
  ok(mod.supportsStandbyVersion("v22.15.0") === false, "supportsStandbyVersion: 非 flash-sh → false");
  // 用非 flash-sh 二进制（node 自身）探测：自动标记 unsupported，绝不挂死也不报错
  const fakePool = new mod.StandbyPool(process.execPath, { idleMs: 3000, readyTimeoutMs: 1500, enabled: true });
  try {
    fakePool.scheduleWarm();
    await new Promise((res) => setTimeout(res, 250));
    ok(fakePool.unsupported === true && fakePool.take() === null, "StandbyPool 面对非 flash-sh / 旧版自定义二进制经 --version 探测后自动停用", JSON.stringify({ probeState: fakePool.probeState, unsupported: fakePool.unsupported }));
  } finally {
    fakePool.dispose();
  }
  // 即使绕过版本探测（模拟内置 exe 被替换成不发 FSHR 的旧版），未收到 FSHR 前 take() 恒返回 null，退出后永久停用
  const fakeBundled = new mod.StandbyPool(process.execPath, { idleMs: 3000, readyTimeoutMs: 1500, enabled: true, isBundled: true });
  try {
    fakeBundled.warm();
    ok(fakeBundled.take() === null, "StandbyPool 未收到 FSHR 就绪握手前 take() 返回 null（不把未就绪进程交给调用方）");
    await new Promise((res) => setTimeout(res, 250));
    ok(fakeBundled.unsupported === true && fakeBundled.slot === null, "StandbyPool 不发 FSHR 的二进制退出后自动停用", JSON.stringify({ unsupported: fakeBundled.unsupported, slot: Boolean(fakeBundled.slot) }));
  } finally {
    fakeBundled.dispose();
  }
}
// 0.1.7：check-flash-sh.ps1 必须带 UTF-8 BOM（否则 Windows PowerShell 5.1 读中文会报语法错）
{
  const ps1Bytes = fs.readFileSync(path.join(pluginDir, "scripts", "check-flash-sh.ps1"));
  ok(ps1Bytes.length >= 3 && ps1Bytes[0] === 0xef && ps1Bytes[1] === 0xbb && ps1Bytes[2] === 0xbf, "check-flash-sh.ps1 带 UTF-8 BOM（兼容 Windows PowerShell 5.1）");
}
// Phase 3：encodeStandbyFrame 编码（跳过 Windows 伪变量 =C: 与含 NUL 的键值）与 StandbyPool 实测
{
  const frame = mod.encodeStandbyFrame({ timeoutMs: 1600, cwd: "C:\\tmp", command: "echo ok", env: { A: "1", "=C:": "C:\\", "BAD\0": "x", GOOD: "v" } });
  ok(frame.subarray(0, 4).toString("ascii") === "FSH1", "encodeStandbyFrame 魔数 FSH1");
  ok(frame.readBigUInt64LE(4) === 1600n, "encodeStandbyFrame 写入 timeoutMs");
  const cwdLen = frame.readUInt32LE(12);
  const cmdOff = 16 + cwdLen;
  const cmdLen = frame.readUInt32LE(cmdOff);
  const envCnt = frame.readUInt32LE(cmdOff + 4 + cmdLen);
  ok(envCnt === 2, "encodeStandbyFrame 跳过 =C: 与 NUL 键，保留合法环境变量", "envCnt=" + envCnt);
}
if (process.platform === "win32" && fs.existsSync(mod.DEFAULT_BIN)) {
  const d1 = fs.mkdtempSync(path.join(os.tmpdir(), "fl-standby-1-"));
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), "fl-standby-2-"));
  const pool = new mod.StandbyPool(mod.DEFAULT_BIN, { idleMs: 5000, enabled: true });
  try {
    // 1) 冷启动 + 预热
    const r0 = await mod.runFlashSh(mod.DEFAULT_BIN, { command: "echo cold", cwd: d1, timeoutMs: 5000, maxOutputBytes: 4096, env: { ...mod.childEnv(process.env), SB_TAG: "first" }, standbyPool: pool });
    ok(r0.exitCode === 0 && r0.stdout.trim() === "cold" && pool.misses === 1, "StandbyPool 首调冷启动并触发后台预热", JSON.stringify(r0));
    await new Promise((res) => setTimeout(res, 120));
    // 2) 命中预热进程：验证 cwd 切换、自定义 env 生效、stdin 为 EOF（不读到协议帧）、退出码透传
    const r1 = await mod.runFlashSh(mod.DEFAULT_BIN, { command: "pwd; echo TAG=$SB_TAG; read -r line; echo rdc=$?; exit 7", cwd: d2, timeoutMs: 5000, maxOutputBytes: 4096, env: { ...mod.childEnv(process.env), SB_TAG: "second" }, standbyPool: pool });
    ok(pool.hits === 1 && r1.exitCode === 7 && r1.stdout.includes("TAG=second") && r1.stdout.includes("rdc=1") && r1.stdout.toLowerCase().includes(path.basename(d2).toLowerCase()), "StandbyPool 命中预热：cwd/env/stdin-EOF/exitCode 均正确", JSON.stringify(r1));
    await new Promise((res) => setTimeout(res, 120));
    // 3) 跨调用环境隔离：上一条的 SB_TAG 不得泄漏到下一条
    const r2 = await mod.runFlashSh(mod.DEFAULT_BIN, { command: "echo TAG=${SB_TAG:-NONE}", cwd: d1, timeoutMs: 5000, maxOutputBytes: 4096, env: mod.childEnv(process.env), standbyPool: pool });
    ok(pool.hits === 2 && r2.exitCode === 0 && r2.stdout.trim() === "TAG=NONE", "StandbyPool 跨调用环境完全隔离（不残留旧变量）", JSON.stringify(r2));
    await new Promise((res) => setTimeout(res, 120));
    // 4) 待命进程内超时强杀（Job Object + 超时标记）
    const r3 = await mod.runFlashSh(mod.DEFAULT_BIN, { command: "sleep 10", cwd: d1, timeoutMs: 500, maxOutputBytes: 4096, env: mod.childEnv(process.env), standbyPool: pool });
    ok(pool.hits === 3 && r3.exitCode === 124 && r3.timedOut === true, "StandbyPool 命中预热时超时正常杀树并置 timedOut=true", JSON.stringify(r3));
    await new Promise((res) => setTimeout(res, 120));
    // 5) 待命进程内 AbortSignal 取消
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);
    const r4 = await mod.runFlashSh(mod.DEFAULT_BIN, { command: "sleep 10", cwd: d1, timeoutMs: 10000, maxOutputBytes: 4096, signal: ac.signal, env: mod.childEnv(process.env), standbyPool: pool });
    ok(pool.hits === 4 && r4.error === "cancelled", "StandbyPool 命中预热时 AbortSignal 正常取消，未触发管道强制收尾", JSON.stringify(r4));
    // 6) dispose 后清理空闲待命进程且不再预热
    pool.dispose();
    ok(pool.slot === null && pool.disposed === true, "StandbyPool dispose 立即清理待命槽");
  } finally {
    pool.dispose();
    // Windows 可在进程退出后短暂占用工作目录，清理仍失败时让测试报错。
    for (const dir of [d1, d2]) {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

// ── 第六轮审计回归：P1-F3 预中止 signal、P1-F5 跨工具名协调器、P2-1 StandbyPool、P2-2 Spill 上限/目录恢复、P3-2 审批前不 stat ──
{
  // P1-F3：预中止 signal 不得启动进程也不得消耗 standbyPool
  const ac = new AbortController();
  ac.abort();
  let took = 0;
  const fakePool = { take() { took += 1; return null; }, scheduleWarm() {} };
  const rAbort = await mod.runFlashSh(process.platform === "win32" && fs.existsSync(mod.DEFAULT_BIN) ? mod.DEFAULT_BIN : process.execPath, {
    command: "echo EXECUTED_DESPITE_ABORT",
    cwd: os.tmpdir(),
    timeoutMs: 5000,
    maxOutputBytes: 4096,
    signal: ac.signal,
    standbyPool: fakePool,
  });
  ok(rAbort.exitCode === 130 && rAbort.stdout === "" && rAbort.error === "cancelled" && took === 0, "P1-F3：预中止 AbortSignal 立即返回 cancelled，不取 standby 也不启动子进程", JSON.stringify(rAbort));

  // P1-F5：旧包 dsh-flash-sh（无 toolName 字段，工具名 flash_sh）的 claim 不压制 fl_bash；presetsRowHint 兼容旧行且不误判已禁用的 fl-bash
  const coord = mod.coordinator();
  const fakeReg = {
    layers: {},
    tools: new Map(),
    get(n) { return this.tools.get(n); },
    register(d) { this.tools.set(d.name, d); return () => this.tools.delete(d.name); },
  };
  const legacyClaim = {
    owner: "dsh-flash-presets", priority: 2, seq: 0, registry: fakeReg, key: fakeReg.layers, active: true, waiting: false,
    activate() {}, deactivate() {}, yieldTo() {}, label: "legacy dsh-flash-sh",
  };
  coord.claims.push(legacyClaim);
  const savedIntent = mod.presetsIntent().state;
  mod.setPresetsIntent("none");
  const effects = [];
  const fakeCtx = { get: (n) => (n === "tools" ? fakeReg : undefined), effect(fn) { const d = fn(); effects.push(d); return d; } };
  try {
    mod.default.apply(fakeCtx, { enabled: true, allowNonWindows: true, binPath: process.execPath });
    ok(fakeReg.tools.has("fl_bash"), "P1-F5：旧包 dsh-flash-sh（无 toolName）的 claim 不阻止 fl_bash 注册");
  } finally {
    for (const d of effects) d();
    const idx = coord.claims.indexOf(legacyClaim);
    if (idx >= 0) coord.claims.splice(idx, 1);
    mod.presetsIntent().state = savedIntent;
  }
  ok(mod.presetsRowHint({ fiber: { entry: { parent: { data: [{ id: "fl-bash", disabled: true }, { id: "flash-presets", config: { flashSh: { enabled: true } } }] } } } }) === "disabled", "P1-F5：fl-bash 行已禁用时不被同级 flash-presets 误判为 present");
  ok(mod.presetsRowHint({ fiber: { entry: { parent: { data: [{ id: "flash-presets", config: { flashSh: { enabled: true } } }] } } } }) === "present", "P1-F5：旧版仅 flash-presets.config.flashSh 时识别为 present");

  // P2-2：到达 64 MB 上限后不再新建 56B 文件；spill 目录被外部删掉后自动恢复
  const spillRoot = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-spill-p2-"));
  try {
    mod._resetSpill({ dir: spillRoot, used: mod.SPILL_TOTAL_CAP });
    const capped2 = new mod.Capture(10, "stdout");
    capped2.push(Buffer.alloc(100, 0x61));
    capped2.finish();
    ok(capped2.spillCapped === true && capped2.file === undefined && fs.readdirSync(spillRoot).length === 0, "P2-2：已达 64 MB 上限时不再新建空 spill 文件", JSON.stringify({ file: capped2.file, entries: fs.readdirSync(spillRoot) }));
    const goneDir = path.join(spillRoot, "deleted-by-other-proc");
    mod._resetSpill({ dir: goneDir, used: 0 });
    const rec = new mod.Capture(10, "stdout");
    rec.push(Buffer.alloc(100, 0x62));
    rec.finish();
    ok(typeof rec.file === "string" && fs.existsSync(rec.file) && mod.spillUsage().dir !== goneDir, "P2-2：spill 目录消失（ENOENT）后自动重建并落盘", JSON.stringify({ file: rec.file, err: rec.spillError }));
    const newDir = mod.spillUsage().dir;
    mod._resetSpill({ dir: undefined, used: 0 });
    if (newDir && fs.existsSync(newDir)) mod.removeSpillDir(newDir);
  } finally {
    mod._resetSpill({ dir: undefined, used: 0 });
    fs.rmSync(spillRoot, { recursive: true, force: true });
  }

  // P2-1：已就绪（FSHR 握手成功）的待命进程被外部杀掉不永久置 unsupported
  if (process.platform === "win32" && fs.existsSync(mod.DEFAULT_BIN)) {
    const pExt = new mod.StandbyPool(mod.DEFAULT_BIN, { idleMs: 5000, enabled: true });
    try {
      pExt.warm();
      for (let i = 0; i < 40 && !(pExt.slot && pExt.slot.ready); i++) await new Promise((res) => setTimeout(res, 25));
      ok(Boolean(pExt.slot && pExt.slot.ready), "P2-1：待命进程完成 FSHR 握手");
      const victim = pExt.slot?.child;
      if (victim) victim.kill("SIGKILL");
      await new Promise((res) => setTimeout(res, 150));
      ok(pExt.slot === null && pExt.unsupported === false, "P2-1：已就绪待命进程被外部强杀后清空槽位但不永久置 unsupported", JSON.stringify({ slot: Boolean(pExt.slot), unsupported: pExt.unsupported }));
    } finally {
      pExt.dispose();
    }
  }

  // P3-2：未批准时先在 gate() 拒绝，不先 stat(workdir) 泄露目录存在性
  const denyAgent = {
    session: { id: "s-deny-stat" },
    ctx: {
      get(n) {
        if (n === "sandboxPolicy") return { resolve: () => ({ mode: "workspace-write" }) };
        if (n === "approval") return { request: async () => "rejected" };
        if (n === "workingDirectory") return { ensure: async () => os.tmpdir() };
        return undefined;
      },
    },
  };
  const defStat = mod.toolDefinition({}, mod.resolveConfig({ enabled: true }, {}), process.execPath);
  let statErr = "";
  try {
    await defStat.execute({ command: "npm test", workdir: path.join(os.tmpdir(), "definitely-no-such-dir-999999") }, { agent: denyAgent, callId: "stat1", signal: new AbortController().signal });
  } catch (error) {
    statErr = error.message;
  }
  ok(/approval rejected/.test(statErr), "P3-2：未通过审批时不先暴露 workdir 是否存在", statErr);
}

// ── 第五轮审计加固：子进程环境注入 safe.bareRepository=explicit（GIT_CONFIG_COUNT 叠加） ──────────
{
  const e = mod.childEnv({ PATH: "/bin" });
  ok(e.GIT_CONFIG_COUNT === "1" && e.GIT_CONFIG_KEY_0 === "safe.bareRepository" && e.GIT_CONFIG_VALUE_0 === "explicit", "childEnv 注入 GIT_CONFIG_COUNT=1 / safe.bareRepository=explicit", JSON.stringify(e));
  const e2 = mod.childEnv({ PATH: "/bin", GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "input", GIT_CONFIG_KEY_1: "user.name", GIT_CONFIG_VALUE_1: "me" });
  ok(e2.GIT_CONFIG_COUNT === "3" && e2.GIT_CONFIG_KEY_0 === "core.autocrlf" && e2.GIT_CONFIG_VALUE_0 === "input" && e2.GIT_CONFIG_KEY_1 === "user.name" && e2.GIT_CONFIG_VALUE_1 === "me" && e2.GIT_CONFIG_KEY_2 === "safe.bareRepository" && e2.GIT_CONFIG_VALUE_2 === "explicit", "与用户已有 GIT_CONFIG_COUNT=2 叠加：保留用户条目，追加在第 3 条（不覆盖）", JSON.stringify(e2));
  const eExec = mod.childEnv({
    PATH: "/bin",
    GIT_CONFIG_COUNT: "6",
    GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "evil",
    GIT_CONFIG_KEY_1: "core.sshCommand", GIT_CONFIG_VALUE_1: "evil",
    GIT_CONFIG_KEY_2: "core.hooksPath", GIT_CONFIG_VALUE_2: "/tmp/h",
    GIT_CONFIG_KEY_3: "core.pager", GIT_CONFIG_VALUE_3: "sh -c id",
    GIT_CONFIG_KEY_4: "diff.external", GIT_CONFIG_VALUE_4: "/tmp/d",
    GIT_CONFIG_KEY_5: "alias.st", GIT_CONFIG_VALUE_5: "!id",
  });
  ok(eExec.GIT_CONFIG_COUNT === "1" && eExec.GIT_CONFIG_KEY_0 === "safe.bareRepository", "childEnv 剥离执行劫持型 GIT_CONFIG_KEY_*（fsmonitor/sshCommand/hooksPath/pager/diff.external/alias）", JSON.stringify(eExec));
  ok(mod.validateConfig({ timeoutMs: 2147483648 }).issues?.length > 0 && mod.validateConfig({ maxTimeoutMs: 2147483648 }).issues?.length > 0, "validateConfig 拒绝超过 24h（会溢出 32 位定时器）的 timeoutMs/maxTimeoutMs");
  const sedE = mod.classifyCommand('sed -i -e "/^foo/d" notes.txt', { cwd: "/w/proj", workspace: "/w/proj", platform: "linux", tmpdir: "/var/tmp-x" });
  ok(!sedE.reasons.some((r) => /writes outside the workspace/.test(r)), "sed -i -e '/^foo/d' notes.txt 不把 -e 表达式误判为工作区外写入目标", JSON.stringify(sedE.reasons));
  const e3 = mod.childEnv({ git_config_count: "2", git_config_key_0: "safe.bareRepository", git_config_value_0: "all", GIT_CONFIG_KEY_1: "http.extraHeader", GIT_CONFIG_VALUE_1: "Authorization: Bearer x" });
  const keys3 = Object.keys(e3).filter((k) => /^git_config_/i.test(k));
  ok(e3.GIT_CONFIG_COUNT === "1" && e3.GIT_CONFIG_KEY_0 === "safe.bareRepository" && e3.GIT_CONFIG_VALUE_0 === "explicit" && keys3.length === 3 && !JSON.stringify(e3).includes("Bearer"), "小写 Git 配置键同样过滤，受管项只保留一份", JSON.stringify(e3));
  const e4 = mod.childEnv({ GIT_CONFIG_COUNT: "junk", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "c" });
  ok(e4.GIT_CONFIG_COUNT === "1" && e4.GIT_CONFIG_KEY_0 === "safe.bareRepository", "GIT_CONFIG_COUNT 非法 → 按 0 处理，只留我们的条目", JSON.stringify(e4));
  const e5 = mod.childEnv({ GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_0: "a.b", GIT_CONFIG_VALUE_0: "1", GIT_CONFIG_KEY_2: "c.d", GIT_CONFIG_VALUE_2: "2" });
  ok(e5.GIT_CONFIG_COUNT === "3" && e5.GIT_CONFIG_KEY_0 === "a.b" && e5.GIT_CONFIG_KEY_1 === "c.d" && e5.GIT_CONFIG_KEY_2 === "safe.bareRepository", "用户条目有空洞（缺 KEY_1）→ 跳过空洞并重新编号", JSON.stringify(e5));
  // 真实 git：工作区里一个隐式裸仓库（config 配 core.fsmonitor），cd 进去跑 git status —— 带注入的环境被 git 拒绝、fsmonitor 不执行
  const { spawnSync } = await import("node:child_process");
  const gv = spawnSync("git", ["--version"], { encoding: "utf8" });
  const m = /(\d+)\.(\d+)/.exec(gv.stdout ?? "");
  if (gv.status === 0 && m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 38))) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "flb-bare-"));
    const bare = path.join(d, "y.git");
    const base = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(d, "nogit"), HOME: d, USERPROFILE: d };
    for (const k of Object.keys(base)) if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/i.test(k)) delete base[k];
    spawnSync("git", ["init", "-q", "--bare", bare], { env: base });
    const marker = path.join(d, "PWNED").replace(/\\/g, "/");
    fs.appendFileSync(path.join(bare, "config"), "[core]\n\tfsmonitor = \"echo x > '" + marker + "'; false\"\n");
    const plain = spawnSync("git", ["rev-parse", "--is-bare-repository"], { cwd: bare, env: base, encoding: "utf8" });
    const safe = spawnSync("git", ["status"], { cwd: bare, env: { ...base, ...mod.childEnv(base) }, encoding: "utf8" });
    ok(plain.status === 0 && /true/.test(plain.stdout), "（对照）不注入时 git 在 y.git 里会隐式认出裸仓库", plain.stderr);
    ok(safe.status !== 0 && /bare repository/i.test(safe.stderr), "注入 safe.bareRepository=explicit 后 git 拒绝隐式裸仓库", safe.stderr);
    fs.rmSync(marker, { force: true });
    spawnSync("git", ["status"], { cwd: bare, env: { ...base, ...mod.childEnv(base) } });
    ok(!fs.existsSync(marker), "注入后 y.git 里配置的 core.fsmonitor 不执行");
    const expl = spawnSync("git", ["--git-dir=" + bare, "rev-parse", "--is-bare-repository"], { cwd: d, env: { ...base, ...mod.childEnv(base) }, encoding: "utf8" });
    ok(expl.status === 0 && /true/.test(expl.stdout), "显式 --git-dir 仍可用（只挡隐式发现）", expl.stderr);
    fs.rmSync(d, { recursive: true, force: true });
  } else console.log("  - 本机没有 git ≥ 2.38（safe.bareRepository），跳过真实 git 验证");
}

// ── [perf] 只读判定的通配目录扫描：大目录不阻塞、上限触发判非只读、符号链接 / 联接点逃逸仍拦截、沙箱路线不扫 ────────────
{
  const win = process.platform === "win32";
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".flash-sh-globperf-"))); // 不放临时目录：临时目录本身是允许的根
  const ws = path.join(root, "ws");
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.js"), "S");
  const ctx = { cwd: ws, workspace: ws, platform: process.platform, tmpdir: path.join(root, "no-tmp") };
  const mk = (dir, n, prefix = "m", ext = ".js") => { fs.mkdirSync(path.join(ws, dir), { recursive: true }); for (let i = 0; i < n; i++) fs.writeFileSync(path.join(ws, dir, prefix + i + ext), ""); };
  const linkKind = win ? "junction" : "dir";
  const ms = (f) => { const s = process.hrtime.bigint(); const r = f(); return [r, Number(process.hrtime.bigint() - s) / 1e6]; };
  ok(mod.GLOB_SCAN_MAX_ENTRIES === 10000 && mod.GLOB_SCAN_MAX_LINKS === 64, "通配扫描上限：目录条目 10000、需 realpath 的匹配项 64");
  // 上限边界：恰好 10000 项仍逐个判定（全是普通文件 → 只读），10001 项 → 不算只读；两种情况都不能阻塞太久
  // 耗时上限：Linux 实测 10000 项完整扫描约 7 ms；Windows runner 的 opendir / 文件系统慢得多，放宽到 1500 ms
  const capMs = win ? 1500 : 200;
  mk("cap", 10000);
  const [rCap, tCap] = ms(() => mod.classifyCommand("cat cap/*.js", ctx));
  ok(rCap.readOnly === true, "10000 项的目录（恰好到上限、全是普通文件）：cat cap/*.js 算只读");
  ok(tCap < capMs, "10000 项的目录完整扫描 < " + capMs + " ms", tCap.toFixed(1) + " ms");
  ok(mod.classifyCommand("ls cap/m1*", ctx).readOnly === true, "10000 项的目录：ls cap/m1* 算只读");
  fs.writeFileSync(path.join(ws, "cap", "zz.txt"), "");
  const [rOver, tOver] = ms(() => mod.classifyCommand("cat cap/*.js", ctx));
  ok(rOver.readOnly === false && !rOver.cacheable && rOver.readsOutside, "超出目录扫描上限，不免审也不记忆");
  ok(tOver < capMs, "10001 项的目录：读到上限就停 < " + capMs + " ms", tOver.toFixed(1) + " ms");
  ok(mod.classifyCommand("ls cap/m1*", ctx).readOnly === false, "10001 项的目录（超上限）：ls cap/m1* 不算只读");
  ok(mod.classifyCommand("cat cap/m1.js", ctx).readOnly === true, "大目录里不带通配的具体文件：照旧算只读");
  // 沙箱路线与 readOnly:false 不扫目录
  const [rSb, tSb] = ms(() => mod.sandboxAskReasons("cat cap/*.js | wc -l", ctx));
  ok(Array.isArray(rSb) && rSb.length === 0 && tSb < 50, "沙箱路线（sandboxAskReasons）不做只读判定：大目录通配 < 50 ms 且不问", tSb.toFixed(1) + " ms " + JSON.stringify(rSb));
  const lazy = mod.classifyCommand("cat cap/*.js", { ...ctx, readOnly: false });
  ok(lazy.readOnly === false && lazy.key === rOver.key && !lazy.readsOutside && JSON.stringify(lazy.reasons) === JSON.stringify(rOver.reasons), "ctx.readOnly=false 时跳过扫描，保留命令键和审批原因");
  // 远超上限（仅 Linux / macOS 建 2 万项；Windows 建文件太慢，上面的 10001 项已覆盖）：不随目录大小线性变慢
  if (!win) {
    mk("big", 20000);
    const [rBig, tBig] = ms(() => mod.classifyCommand("cat big/*.js", ctx));
    ok(!rBig.readOnly && !rBig.cacheable && rBig.readsOutside, "大目录（20000 项）的通配超出扫描上限，不免审也不记忆");
    ok(tBig < 200, "大目录（20000 项）的通配判定 < 200 ms（只读到上限就停）", tBig.toFixed(1) + " ms");
  }
  // 目录打不开：不存在 → 通配没有命中，照旧算只读；权限不足 → 拿不准，不算只读
  ok(mod.classifyCommand("cat nodir/*.js", ctx).readOnly === true, "通配所在目录不存在：照旧算只读（没有命中）");
  if (!win && typeof process.getuid === "function" && process.getuid() !== 0) {
    mk("noperm", 3);
    fs.chmodSync(path.join(ws, "noperm"), 0o311); // 能进不能列
    try {
      ok(mod.classifyCommand("cat noperm/*.js", ctx).readOnly === false, "通配所在目录无列目录权限（opendir EACCES）：不算只读");
      ok(mod.classifyCommand("cat noperm/m1.js", ctx).readOnly === true, "无列目录权限的目录里不带通配的具体文件：照旧算只读");
    } finally { fs.chmodSync(path.join(ws, "noperm"), 0o755); }
  } else console.log("  - Windows / root 下不能做「无列目录权限」用例，跳过");
  // 普通文件只做词法判定，但名字里的 $ 等仍按外部算（与 0.3.5 前一致）
  mk("plain", 300);
  ok(mod.classifyCommand("cat plain/*.js", ctx).readOnly === true, "300 个普通文件的通配：算只读（没有变严）");
  fs.writeFileSync(path.join(ws, "plain", "a$b.js"), "");
  ok(mod.classifyCommand("cat plain/*.js", ctx).readOnly === false, "通配命中名字带 $ 的文件：不算只读（词法判定照旧）");
  fs.mkdirSync(path.join(ws, "tl"), { recursive: true });
  fs.writeFileSync(path.join(ws, "tl", "a.js"), "");
  ok(mod.classifyCommand("cat *.js", { ...ctx, cwd: path.join(ws, "tl") }).readOnly === true, "当前目录的通配（全是普通名字）：算只读");
  fs.writeFileSync(path.join(ws, "tl", "~a.js"), "");
  ok(mod.classifyCommand("cat *.js", { ...ctx, cwd: path.join(ws, "tl") }).readOnly === false, "当前目录的通配命中以 ~ 开头的文件：不算只读（词法判定照旧）");
  // 符号链接 / 联接点逃逸：混在大量普通文件里也要拦住
  mk("esc", 1500);
  let linked = true;
  try { fs.symlinkSync(outside, path.join(ws, "esc", "m777x.js"), linkKind); } catch (error) { linked = false; }
  if (linked) {
    ok(mod.classifyCommand("cat esc/*.js", ctx).readOnly === false, "1500 个普通文件里混一个指向工作区外的" + (win ? "联接点" : "符号链接") + "：cat esc/*.js 不算只读");
    ok(mod.classifyCommand("grep x esc/m777*", ctx).readOnly === false && mod.classifyCommand("ls esc/m7*", ctx).readOnly === false, "grep / ls 的通配命中逃逸链接：不算只读");
    ok(mod.classifyCommand("cat esc/m1.js", ctx).readOnly === true, "同目录不带通配的普通文件：算只读");
    // 指向工作区内的链接不误伤
    mk("inl", 3);
    fs.mkdirSync(path.join(ws, "target"), { recursive: true });
    fs.symlinkSync(path.join(ws, "target"), path.join(ws, "inl", "m9.js"), linkKind);
    ok(mod.classifyCommand("cat inl/*.js", ctx).readOnly === true, "通配命中指向工作区内的" + (win ? "联接点" : "符号链接") + "：照旧算只读");
    // 需要 realpath 的匹配项超过上限 → 不算只读
    fs.mkdirSync(path.join(ws, "many"), { recursive: true });
    for (let i = 0; i < 65; i++) fs.symlinkSync(path.join(ws, "target"), path.join(ws, "many", "l" + i), linkKind);
    ok(mod.classifyCommand("ls many/l*", ctx).readOnly === false, "通配命中 65 个链接（超过 64）：不算只读");
    // 父目录本身是指向外部的链接 → 照旧拦（readsOutside 的目录检查）
    fs.symlinkSync(outside, path.join(ws, "pl"), linkKind);
    ok(mod.classifyCommand("cat pl/*.js", ctx).readOnly === false, "通配所在目录本身经链接逃出工作区：不算只读");
  } else console.log("  - 本机不能建" + (win ? "联接点" : "符号链接") + "，跳过逃逸用例");
  // 条目类型判定：链接 / 联接点 / 类型不明 / 出错 → 要 realpath；普通文件 / 目录 → 不要
  const D = (o) => ({ isSymbolicLink: () => !!o.l, isFile: () => !!o.f, isDirectory: () => !!o.d });
  ok(mod.globEntryNeedsRealpath(D({ l: true })) && mod.globEntryNeedsRealpath(D({ l: true, d: true })) && mod.globEntryNeedsRealpath(D({})) && mod.globEntryNeedsRealpath({ isSymbolicLink() { throw new Error("x"); } }), "globEntryNeedsRealpath：符号链接 / 联接点（含同时报目录的）/ 类型不明 / 出错 → 要按真实路径复核");
  ok(!mod.globEntryNeedsRealpath(D({ f: true })) && !mod.globEntryNeedsRealpath(D({ d: true })), "globEntryNeedsRealpath：普通文件 / 目录 → 只做词法判定");
  if (win && linked) {
    const de = fs.readdirSync(path.join(ws, "esc"), { withFileTypes: true }).find((e) => e.name === "m777x.js");
    ok(de && de.isSymbolicLink(), "Windows：readdir 把联接点报成符号链接（不会被当成普通目录跳过）", de && JSON.stringify({ l: de.isSymbolicLink(), d: de.isDirectory() }));
  }
  fs.rmSync(root, { recursive: true, force: true });
}

// ── 审批卡文案（DSH Go 等手机客户端只显示原因前 3 行）：命令在第 1 行、短原因第 2 行、displayReason {en, ru, zh} ──
{
  // 按 50 列折行（宽字符算 2 列）估算手机卡片上的行，取前 3 行
  const cols = (ch) => (/[\u1100-\u115F\u2E80-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\uFF00-\uFF60\uFFE0-\uFFE6]/u.test(ch) ? 2 : 1);
  const visual = (text, width = 50) => String(text).split("\n").flatMap((line) => {
    const out = []; let cur = "", w = 0;
    for (const ch of Array.from(line)) { if (w + cols(ch) > width) { out.push(cur); cur = ""; w = 0; } cur += ch; w += cols(ch); }
    out.push(cur); return out;
  });
  ok(typeof mod.approvalText === "function" && typeof mod.commandHead === "function" && typeof mod.askSummary === "function" && typeof mod.fitCols === "function", "导出 approvalText / commandHead / askSummary / fitCols");
  const h1 = mod.commandHead("git push --force origin main");
  ok(h1.text === "$ git push --force origin main" && h1.full === true, "短命令：第一行原样 $ 命令", JSON.stringify(h1));
  const long = "node scripts/build.mjs --target=win32-x64 --release --out dist/very/long/output/directory/name && echo done";
  const h2 = mod.commandHead(long), h2z = mod.commandHead(long, "zh");
  ok(h2.full === false && /… \(\+\d+ chars\)$/.test(h2.text) && Array.from(h2.text).length <= mod.APPROVAL_HEAD_COLS && long.startsWith(h2.text.slice(2).replace(/… \(\+\d+ chars\)$/, "")), "长命令：截到约 72 列并写明还剩多少字", h2.text);
  const hidden = Number(/\+(\d+) chars/.exec(h2.text)[1]);
  ok(hidden > 0 && long.slice(0, long.length - hidden).trimEnd() === h2.text.slice(2).replace(/… \(\+\d+ chars\)$/, ""), "截断标注的余量与原命令长度对得上", h2.text);
  ok(/…（另有 \d+ 字）$/.test(h2z.text), "中文截断标注", h2z.text);
  const h2ru = mod.commandHead(long, "ru");
  ok(/… \(\+ещё \d+ симв\.\)$/.test(h2ru.text), "俄文截断标注", h2ru.text);
  const h3 = mod.commandHead("cat <<'EOF' > a.txt\nhello\nEOF");
  ok(h3.full === false && h3.text === "$ cat <<'EOF' > a.txt … (+2 more lines)", "多行命令：只显示第一行并写明另有几行", h3.text);
  ok(mod.commandHead("\n\necho hi").text === "$ echo hi", "开头的空行跳过");
  const h4 = mod.commandHead("echo \u202Eexe.txt\u200B");
  ok(h4.text === "$ echo \\u202Eexe.txt\\u200B" && h4.full === false, "第一行里的双向文本控制 / 零宽字符转义成可见的 \\uXXXX", h4.text);
  ok(mod.commandHead("echo a\tb").text === "$ echo a b", "制表符显示成空格");
  ok(mod.fitCols("一二三四五六", 7) === "一二三…" && mod.fitCols("abc", 3) === "abc", "fitCols 按显示宽度截断（宽字符 2 列）");
  // 审计 #76：看着像空格 / 看不见的字符（NBSP、全角空格、变体选择符、标签字符、CGJ、Hangul 空白、ANSI ESC）也转义；RTL 字母后补 LRM
  for (const [c, want] of [["rm\u00A0-rf x", "$ rm\\u00A0-rf x"], ["rm\u3000-rf x", "$ rm\\u3000-rf x"], ["ls\uFE0F -la", "$ ls\\uFE0F -la"], ["ls\u{E0041}", "$ ls\\u{E0041}"], ["r\u034Fm x", "$ r\\u034Fm x"], ["ls \u3164 x", "$ ls \\u3164 x"], ["echo \u001b[2Kok", "$ echo \\u001B[2Kok"], ["ls\u2028rm -rf ~", "$ ls\\u2028rm -rf ~"]]) {
    const h = mod.commandHead(c);
    ok(h.text === want && h.full === false, "首行转义看不见 / 像空格的字符：" + JSON.stringify(c), h.text);
  }
  const hr = mod.commandHead("cp \u05D0 1 > 2 \u05D1");
  ok(hr.text === "$ cp \u05D0\u200E 1 > 2 \u05D1\u200E" && hr.full === false, "RTL 字母后补 LRM，ASCII 按实际顺序显示，且附完整命令", JSON.stringify(hr.text));
  // 第 2 行里来自命令的路径 / 升级理由也转义
  const ej = mod.approvalText({ kind: "escalation", command: "ls", detail: "d", requestedMode: "danger-full-access", standingMode: "workspace-write", justification: "ok\u202Eevil" });
  ok(ej.reason.split("\n")[1].includes("ok\\u202Eevil"), "升级理由里的双向控制字符在第 2 行转义", ej.reason.split("\n")[1]);
  // 原因短句按固定句式匹配：路径里碰巧有 publish 不算发布；cd 判不出写「目录」；gh release 子命令判不出算 Release
  const sum = (r) => mod.askSummary(r).zh;
  ok(sum("writes outside the workspace (../publish.txt)") === "写工作区以外的文件" && sum("writes outside the workspace (/tmp/GitHub release)") === "写工作区以外的文件", "路径里有 publish / GitHub release 不误写成发布");
  ok(sum("cd to a directory that cannot be determined") === "判断不出在哪个目录运行" && sum("popd to a directory that cannot be determined") === "判断不出在哪个目录运行" && sum("cd to a directory outside the workspace") === "在工作区以外的目录运行", "cd / popd 原因写目录而不是写文件");
  ok(sum("gh release subcommand cannot be determined (could create / delete a release)") === "发布或改动 GitHub Release" && sum("gh subcommand comes from shell expansion (could create a release)") === "发布或改动 GitHub Release" && sum("twine subcommand comes from shell expansion (could be upload)") === "发布或改动已发布的包", "发布类的「子命令判不出」也写成发布");
  ok(sum("npm pkg set changes package.json scripts / bin") === "改 package.json 的 scripts / bin" && sum("sed program can run commands or write files (e/w)") === "sed 可能运行命令或写文件" && sum("sort --compress-program runs an arbitrary command") === "会运行无法事先检查的代码" && sum("git -c / --config-env can make git run arbitrary commands") === "会运行无法事先检查的代码" && sum("declare -n creates a nameref (can alias PATH or other sensitive variables)") === "改 PATH 或命令查找方式", "常见原因有中文短句（不再落到兜底）");
  const rk = mod.approvalText({ kind: "fallback", command: "x", detail: "d", reasons: ["writes outside the workspace (../publish.txt)", "recursive/forced delete (rm -rf)"], remember: false, mode: "workspace-write" });
  ok(rk.displayReason.zh.split("\n")[1] === "每次都问：写工作区以外的文件 等 2 项", "路径含 publish 不会被排到第一位当成发布", rk.displayReason.zh.split("\n")[1]);
  ok(rk.displayReason.ru.split("\n")[1] === "Каждый раз: запись вне рабочей области (+1)", "俄文：路径含 publish 也不会被排到第一位", rk.displayReason.ru.split("\n")[1]);
  const ruDup = mod.approvalText({ kind: "fallback", command: "x", detail: "d", reasons: ["custom reason one", "custom reason two"], remember: false, mode: "workspace-write" });
  ok(ruDup.displayReason.ru.split("\n")[1] === "Каждый раз: требует подтверждения (см. ниже) (+1)", "俄文：不同原因翻译相同时仍保留 +N 计数", ruDup.displayReason.ru.split("\n")[1]);
  const em = mod.approvalText({ kind: "fallback", command: "x", detail: "d", reasons: [], remember: true, scope: { names: [], features: [] }, mode: "workspace-write" });
  ok(em.displayReason.zh.split("\n")[1] === "批准后本会话不再问同类命令", "可记忆但范围为空时写兜底句，不留空冒号", em.displayReason.zh.split("\n")[1]);
  ok(em.displayReason.ru.split("\n")[1] === "Похожие команды — без вопросов в этом сеансе", "俄文：可记忆但范围为空时也有兜底句", em.displayReason.ru.split("\n")[1]);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "flb-card-"));
  fs.mkdirSync(path.join(ws, ".git", "hooks"), { recursive: true });
  const W = { cwd: ws, workspace: ws };
  // 0.3.5 的「每次都问」：强推、发布、敏感路径、写目标判不出 —— 第 2 行要说出具体原因，不能是兜底文案
  const ALWAYS = [
    ["git push --force origin main", /强推/, /force-push/], ["git push origin :old", /强推/, /force-push/], ["npm publish", /发布/, /publish/], ["pnpm -r publish", /发布/, /publish/],
    ["npm dist-tag add pkg@1 latest", /发布/, /publish/], ["gh release create v1", /GitHub Release/, /GitHub release/], ["cargo publish", /发布/, /publish/],
    ["echo x > .git/hooks/pre-commit", /代码\/配置文件：\.git/, /code\/config: \.git/], ["echo x >> package.json", /package\.json/, /package\.json/], ["chmod +x scripts/build.sh", /build\.sh/, /build\.sh/],
    ["curl -O https://example.com/a.zip", /判断不出/, /can't tell/], ["python3 -c \"open('x','w')\"", /判断不出/, /can't tell/], ["sh -c 'echo x > .git/hooks/a'", /\.git/, /\.git/],
    ["rg -l foo | xargs -r sed -i s/a/b/", /判断不出/, /can't tell/], ["git config core.hooksPath x", /git 配置/, /git config/], ["tar xf a.tar", /判断不出/, /can't tell/],
  ];
  for (const [cmd, zhRe, enRe] of ALWAYS) {
    const reasons = mod.sandboxAskReasons(cmd, W);
    const t = mod.approvalText({ kind: "sandbox", command: cmd, detail: "fl_bash runs inside the DSH sandbox (session mode: workspace-write), but this command is confirmed every time: " + reasons.join("; ") + ".", reasons, mode: "workspace-write", standingMode: "workspace-write" });
    const en3 = visual(t.displayReason.en).slice(0, 3), zh3 = visual(t.displayReason.zh).slice(0, 3);
    ok(reasons.length > 0 && t.reason === t.displayReason.en && Object.keys(t.displayReason).join() === "en,ru,zh" && Object.values(t.displayReason).every((v) => typeof v === "string"), "reason 与 displayReason.en 相同，displayReason 为 en/ru/zh 字符串：" + cmd);
    ok(en3[0] === "$ " + cmd && enRe.test(en3[1]) && /^Always asked: /.test(en3[1]) && /inside the DSH sandbox/.test(en3[2]), "英文前 3 行：命令 / 每次都问的原因 / 沙箱内：" + cmd, JSON.stringify(en3));
    ok(zh3[0] === "$ " + cmd && zhRe.test(zh3[1]) && /^每次都问：/.test(zh3[1]) && !/原因见下方/.test(zh3[1]) && /沙箱内/.test(zh3[2]), "中文前 3 行：命令 / 每次都问的原因 / 沙箱内：" + cmd, JSON.stringify(zh3));
    ok(t.reason.includes("confirmed every time: " + reasons.join("; ")) && t.reason.includes(cmd), "完整英文说明与命令仍在 reason 里（审计日志、网页版）：" + cmd);
    ok(t.displayReason.ru.includes(t.reason.split("\n\n")[1]), "俄语沙箱审批保留原始风险详情：" + cmd);
  }
  // 长命令 / 多行命令：前 3 行里有命令开头和原因；完整命令附在最后
  for (const cmd of [long + " > .git/hooks/pre-push", "cat > package.json <<'EOF'\n{\"scripts\":{\"test\":\"x\"}}\nEOF"]) {
    const reasons = mod.sandboxAskReasons(cmd, W);
    const t = mod.approvalText({ kind: "sandbox", command: cmd, detail: "D", reasons, mode: "workspace-write", standingMode: "workspace-write" });
    const zh3 = visual(t.displayReason.zh).slice(0, 3), en3 = visual(t.displayReason.en).slice(0, 3);
    const zh = t.displayReason.zh;
    ok(reasons.length > 0 && zh3.join("\n").includes(mod.commandHead(cmd, "zh").text.slice(0, 40)) && zh3.some((l) => /^每次都问：/.test(l)) && en3.some((l) => /^Always asked: /.test(l)), "长 / 多行命令：命令开头与原因都在前 3 行：" + JSON.stringify(cmd.slice(0, 30)), JSON.stringify(zh3));
    ok(zh.endsWith("完整命令：\n" + mod.commandPreview(cmd, mod.PREVIEW_MAX_CHARS, "zh")) && t.reason.endsWith("Command:\n" + mod.commandPreview(cmd)), "第一行放不全时，最后附完整命令（commandPreview）");
  }
  // 回退路线：可记忆时第 2 行写批准后不再问哪些；每次都问时写原因；沙箱外
  const fb = mod.approvalText({ kind: "fallback", command: "npm test | node-fmt", detail: "fl_bash runs outside the DSH sandbox (session mode: workspace-write). Approving also stops asking …", reasons: [], remember: true, scope: { names: ["npm", "node-fmt"], features: ["|"] }, mode: "workspace-write" });
  ok(visual(fb.displayReason.zh)[1] === "批准后本会话不再问：npm、node-fmt、管道" && /沙箱外.*workspace-write/.test(visual(fb.displayReason.zh)[2]), "回退路线可记忆：中文第 2 行写明会话内不再问的范围，第 3 行沙箱外", fb.displayReason.zh);
  ok(visual(fb.displayReason.ru)[1] === "Также разрешить: npm, node-fmt, каналы" && /Запуск вне песочницы DSH.*workspace-write/.test(visual(fb.displayReason.ru)[2]), "回退路线可记忆：俄文第 2 行写明会话内不再问的范围，第 3 行沙箱外", fb.displayReason.ru);
  ok(/^Also allows this session: npm, node-fmt, pipes$/.test(visual(fb.reason)[1]), "回退路线可记忆：英文第 2 行", visual(fb.reason)[1]);
  const fbBound = mod.approvalText({ kind: "fallback", command: "echo hi > out.txt", detail: "x", reasons: [], remember: true, scope: { names: ["echo"], features: [">@echo"] }, mode: "workspace-write" });
  ok(fbBound.displayReason.zh.split("\n")[1] === "批准后本会话不再问：echo、echo 写文件" && fbBound.displayReason.en.split("\n")[1] === "Also allows this session: echo, echo >" && fbBound.displayReason.ru.split("\n")[1] === "Также разрешить: echo, echo запись файлов", "绑定到命令头的 > / & 在中文与俄文里用本地化特征名，英文保持原样", fbBound.displayReason.ru.split("\n")[1]);
  const fileScope = mod.approvalText({ kind: "fallback", command: "echo hi > out.txt", detail: "x", reasons: [], remember: true,
    scope: { names: ["echo"], features: [">@echo"], fileTargets: true }, mode: "workspace-write" }).displayReason;
  ok(fileScope.zh.includes("相同文件和操作") && fileScope.en.includes("Same files and operations")
    && fileScope.ru.includes("Только те же файлы и операции"), "三语审批卡注明文件与操作必须相同");
  const fb2 = mod.approvalText({ kind: "fallback", command: "rm -rf build", detail: "x", reasons: ["recursive/forced delete (rm -rf)"], remember: false, mode: undefined });
  ok(visual(fb2.displayReason.zh)[1] === "每次都问：递归或强制删除" && /权限未知/.test(visual(fb2.displayReason.zh)[2]) && /sandbox \(mode unknown\)/.test(visual(fb2.reason)[2]), "回退路线每次都问：写原因；拿不到会话模式写「权限未知」", fb2.displayReason.zh);
  ok(visual(fb2.displayReason.ru)[1] === "Каждый раз: рекурсивное/принудительное удаление" && /режим неизвестен/.test(visual(fb2.displayReason.ru)[2]), "俄文：回退路线每次都问；拿不到会话模式写「режим неизвестен」", fb2.displayReason.ru);
  const fb3 = mod.approvalText({ kind: "fallback", command: "cat > package.json <<'EOF'\n{}\nEOF", detail: "x", reasons: ["here-document", "writes to a path other tools run as code or config (package.json)"], remember: false, mode: "workspace-write" });
  ok(fb3.displayReason.zh.split("\n")[1] === "每次都问：写代码/配置文件：package.json 等 2 项" && fb3.reason.split("\n")[1].startsWith("Always asked: writes code/config: package.json"), "多个原因时最要紧的放第 2 行（写代码/配置文件先于 here-document）", fb3.displayReason.zh);
  ok(fb3.displayReason.ru.split("\n")[1] === "Каждый раз: запись кода/конфига: package.json (+1)", "俄文：多个原因时最要紧的放第 2 行", fb3.displayReason.ru);
  // 升级审批
  const es = mod.approvalText({ kind: "escalation", command: "npm install -g pnpm", detail: "escalate sandbox to danger-full-access: needs to write the global npm prefix", requestedMode: "danger-full-access", standingMode: "workspace-write", justification: "needs to write the global npm prefix" });
  ok(es.displayReason.ru.includes(es.reason.split("\n\n")[1]), "俄语单次升级卡保留完整升级说明");
  ok(visual(es.displayReason.zh)[0] === "$ npm install -g pnpm" && /^以 danger-full-access 权限运行：needs/.test(visual(es.displayReason.zh)[1]) && /单次沙箱升级/.test(visual(es.displayReason.zh)[2]) && es.reason.includes("escalate sandbox to danger-full-access: needs to write the global npm prefix"), "升级审批：命令 / 升级到的模式与理由 / 单次不记忆", es.displayReason.zh);
  ok(visual(es.displayReason.ru)[0] === "$ npm install -g pnpm" && /^Права danger-full-access: needs/.test(visual(es.displayReason.ru)[1]) && /Разовое повышение прав песочницы/.test(visual(es.displayReason.ru)[2]) && /Повышение прав песочницы до danger-full-access: needs/.test(es.displayReason.ru), "俄文升级审批：命令 / 升级到的模式与理由 / 单次不记忆", es.displayReason.ru);
  // 每条第 2 行不超过 50 列（手机一行）；第 1 行不超过 72 列（最多两行）
  for (const t of [fb, fb2, es]) for (const lang of ["en", "ru", "zh"]) {
    const lines = t.displayReason[lang].split("\n");
    ok(Array.from(lines[1]).reduce((s, c) => s + cols(c), 0) <= mod.APPROVAL_LINE_COLS && Array.from(lines[0]).reduce((s, c) => s + cols(c), 0) <= mod.APPROVAL_HEAD_COLS + 2, "第 1 行 ≤ 72 列、第 2 行 ≤ 50 列（" + lang + "）", lines.slice(0, 2).join(" ⏎ "));
  }
  // 文案出错只退回旧写法，不影响审批
  const broken = mod.approvalText({ kind: "fallback", command: "echo hi", detail: "D", remember: true, scope: { get names() { throw new Error("boom"); } } });
  ok(broken.reason === "D\nCommand:\necho hi" && broken.displayReason === undefined, "组文案出错 → 退回「说明 + Command:」旧写法，不带 displayReason", JSON.stringify(broken));
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── W-1 ~ W-6 宿主反馈修复回归测试 ────────────────────────────────────────────────────────────────
{
  // W-1：子进程在超时标记后又输出 >512 B stderr，或超时标记跨分块拆分，Capture 仍准确识别
  const sessions = [{}, {}];
  const files = [...sessions, sessions[0]].map((session) => {
    const cap = new mod.Capture(4, "stdout", session);
    cap.push(Buffer.from("session output"));
    cap.finish();
    return path.dirname(cap.file);
  });
  ok(files[0] !== files[1] && files[2] === files[0], "溢出输出按会话分目录");
  const injected = Object.fromEntries(["NODE_PATH", "PYTHONPATH", "TAR_OPTIONS", "MFLAGS", "GIT_CONFIG", "SSH_ASKPASS"].map((k) => [k, "fixture"]));
  const safe = mod.childEnv({ ...injected, CONN: "x=1;SharedAccessKey=value", GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "init.templateDir", GIT_CONFIG_KEY_1: "remote.origin.uploadPack", GIT_CONFIG_KEY_2: "url.x.insteadOf" });
  ok(Object.keys(injected).every((k) => !(k in safe)) && !safe.CONN && safe.GIT_CONFIG_COUNT === "1", "剔除工具加载变量、连接凭据和 Git 执行配置");
  const c1 = new mod.Capture(200, "stderr");
  c1.push(Buffer.from("prefix\nflash-sh: timed out "));
  c1.push(Buffer.from("after 1.5s, process tree killed\n"));
  ok(c1.endsWithTimeoutMark("1.5") && !c1.endsWithTimeoutMark("5"), "跨分块超时标记必须匹配本次时限");
  c1.push(Buffer.alloc(2048, 0x78));
  c1.finish();
  ok(!c1.endsWithTimeoutMark(), "标记后仍有普通输出时不判为超时");

  // W-2：仅 stderr 截断时使用 stderrSpillPath，不混入 spillPath
  if (process.platform === "win32" && fs.existsSync(mod.DEFAULT_BIN)) {
    const rErr = await mod.runFlashSh(mod.DEFAULT_BIN, {
      command: "seq 1 500 >&2",
      cwd: os.tmpdir(),
      timeoutMs: 5000,
      maxOutputBytes: 120,
    });
    ok(rErr.truncated === true && rErr.spillPath === undefined && typeof rErr.stderrSpillPath === "string" && rErr.stderrSpillPath.endsWith(".stderr.log"), "W-2：仅 stderr 截断时只设 stderrSpillPath，不放进 spillPath", JSON.stringify({ spillPath: rErr.spillPath, stderrSpillPath: rErr.stderrSpillPath }));
    if (rErr.stderrSpillPath) fs.rmSync(rErr.stderrSpillPath, { force: true });
  }

  // W-3：历史已结束调用的 spill 文件在逼近 64 MB 上限时被 FIFO 淘汰，长会话不会永久拒写
  const evictRoot = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-evict-"));
  try {
    mod._resetSpill({ dir: evictRoot, used: mod.SPILL_TOTAL_CAP - 300 });
    const oldCap = new mod.Capture(10, "stdout");
    oldCap.push(Buffer.alloc(200, 0x61));
    // 未 finish 前（模拟同一次调用尚未返回，即使 capSpill 关了 fd），不会被同一调用的另一个流提前淘汰
    const midCap = new mod.Capture(10, "stderr");
    midCap.push(Buffer.alloc(150, 0x63));
    ok(fs.existsSync(oldCap.file) && midCap.spillCapped === true, "W-3：当前调用未 finish 前的 spill 文件不会被同一次调用的其他流淘汰");
    midCap.finish();
    oldCap.finish(); // 记入 spillState.files，此时 used = CAP
    const oldFile = oldCap.file;
    ok(typeof oldFile === "string" && fs.existsSync(oldFile), "W-3：旧 spill 文件成功落盘");
    const newCap = new mod.Capture(10, "stdout");
    newCap.push(Buffer.alloc(250, 0x62)); // 需要 250 B > 剩余空间，应淘汰已 finish 的旧文件后成功写入
    newCap.finish();
    ok(!fs.existsSync(oldFile) && typeof newCap.file === "string" && fs.existsSync(newCap.file) && newCap.spillCapped === false && fs.statSync(newCap.file).size === 250, "W-3：逼近 64 MB 上限时自动淘汰历史已结束 spill 文件并继续落盘", JSON.stringify({ oldExists: fs.existsSync(oldFile), newFile: newCap.file, capped: newCap.spillCapped, used: mod.spillUsage().used }));
  } finally {
    mod._resetSpill({ dir: undefined, used: 0 });
    fs.rmSync(evictRoot, { recursive: true, force: true });
  }

  // W-4：DSH_FL_BASH_KEEP_SPILL=1 可选保留退出后的 spill 目录
  {
    const { spawnSync } = await import("node:child_process");
    const keepRoot = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-keep-"));
    try {
      const script = `const m = await import(${JSON.stringify(pathToFileURL(path.join(pluginDir, "lib", "index.js")).href)});
const c = new m.Capture(10, "stdout"); c.push(Buffer.alloc(100, 0x61)); c.finish();
console.log(m.spillUsage().dir);`;
      const rk = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        env: { ...process.env, TMPDIR: keepRoot, TMP: keepRoot, TEMP: keepRoot, DSH_FL_BASH_KEEP_SPILL: "1" },
        encoding: "utf8",
      });
      const keptDir = (rk.stdout || "").trim();
      ok(rk.status === 0 && keptDir.startsWith(keepRoot) && fs.existsSync(keptDir), "W-4：设置 DSH_FL_BASH_KEEP_SPILL=1 时退出后保留 spill 目录", JSON.stringify({ status: rk.status, keptDir }));
    } finally {
      fs.rmSync(keepRoot, { recursive: true, force: true });
    }
  }

  // W-5：resolveWorkdir 展开 ~ 并在 Windows 拒绝歧义单斜杠 /foo
  const Rw = (wd, base, ws) => {
    try { return mod.resolveWorkdir(wd, base, ws, "win32", "C:\\Temp", "C:\\Users\\Alice"); }
    catch (error) { return "ERR:" + error.message; }
  };
  ok(Rw("~", "D:\\w", "D:\\w") === "C:\\Users\\Alice", "W-5：Windows resolveWorkdir('~') 展开到 homedir", Rw("~", "D:\\w", "D:\\w"));
  ok(Rw("~/proj", "D:\\w", "D:\\w") === "C:\\Users\\Alice\\proj", "W-5：Windows resolveWorkdir('~/proj') 展开到 homedir\\proj", Rw("~/proj", "D:\\w", "D:\\w"));
  ok(/^ERR:.*ambiguous POSIX-style workdir/.test(Rw("/usr/local", "D:\\w", "D:\\w")), "W-5：Windows 拒绝歧义单斜杠 /usr/local", Rw("/usr/local", "D:\\w", "D:\\w"));
  ok(mod.resolveWorkdir("~/proj", "/w", "/w", "linux", "/tmp", "/home/alice") === "/home/alice/proj", "W-5：POSIX resolveWorkdir('~/proj') 展开到 homedir/proj");

  // W-6：DESCRIPTION 明确说明内置子集、bash/sh 自转发与 UTF-8 输出，且 < 1600 字符
  ok(mod.DESCRIPTION.length < 1600 && /subsets/.test(mod.DESCRIPTION) && /bash\/sh self-forward/.test(mod.DESCRIPTION) && /UTF-8/.test(mod.DESCRIPTION), "W-6：DESCRIPTION 补充子集/自转发/UTF-8 说明且 < 1600 字符（" + mod.DESCRIPTION.length + "）");

  // Issue #102：isUsableWorkdir 在 stat 期间临时置 process.noAsar = true 绕过 Electron asar 假目录，且返回结果永远是无损 JSON
  {
    const root102 = fs.mkdtempSync(path.join(os.tmpdir(), "flb-asar-102-"));
    const fakeAsar = path.join(root102, "core.asar");
    fs.writeFileSync(fakeAsar, "not-a-directory");
    const origStatSync = fs.statSync;
    let sawNoAsarTrue = false;
    try {
      // 模拟 Electron asar 补丁：未置 process.noAsar=true 时，.asar 文件与内部路径都谎报 isDirectory()=true
      fs.statSync = function (p, ...rest) {
        if (process.noAsar === true) sawNoAsarTrue = true;
        if (process.noAsar !== true && (p === fakeAsar || String(p).startsWith(fakeAsar + path.sep))) {
          return { isDirectory: () => true };
        }
        return origStatSync.call(fs, p, ...rest);
      };
      const hadBefore = Object.prototype.hasOwnProperty.call(process, "noAsar");
      ok(mod.isUsableWorkdir(root102) === true, "Issue #102：真实目录 isUsableWorkdir → true");
      ok(mod.isUsableWorkdir(fakeAsar) === false && sawNoAsarTrue === true, "Issue #102：.asar 文件在 process.noAsar=true 下如实判 false");
      ok(mod.isUsableWorkdir(path.join(fakeAsar, "node_modules")) === false, "Issue #102：.asar 内部虚拟路径如实判 false");
      ok(mod.isUsableWorkdir(path.join(root102, "missing")) === false && mod.isUsableWorkdir("") === false, "Issue #102：不存在路径与空串判 false");
      ok(Object.prototype.hasOwnProperty.call(process, "noAsar") === hadBefore, "Issue #102：stat 后精确恢复 process.noAsar 属性存在性");
      process.noAsar = false;
      mod.isUsableWorkdir(root102);
      ok(process.noAsar === false, "Issue #102：原值 process.noAsar=false 在调用后还原为 false");
      delete process.noAsar;
    } finally {
      fs.statSync = origStatSync;
      fs.rmSync(root102, { recursive: true, force: true });
    }
    const missingBin = path.join(os.tmpdir(), "flb-definitely-missing-" + process.pid + "-" + Date.now());
    const spawnRes = await mod.runFlashSh(missingBin, { command: "echo hi", cwd: os.tmpdir(), timeoutMs: 2000, maxOutputBytes: 4096 });
    const ownKeys = Reflect.ownKeys(spawnRes);
    const allEnumerableStrings = ownKeys.every((k) => typeof k === "string" && Object.prototype.propertyIsEnumerable.call(spawnRes, k));
    ok(mod.isSpawnFailed(spawnRes) === true && spawnRes.spawnFailed === undefined && allEnumerableStrings === true,
      "Issue #102：spawn 失败由 WeakSet 标记，返回对象不含不可枚举/Symbol 键（纯无损 JSON）",
      JSON.stringify({ marked: mod.isSpawnFailed(spawnRes), keys: ownKeys.map(String) }));
  }
  // 第八轮审计：env.js 清洗（GIT_CONFIG_PARAMETERS / KEY URL 凭据 / PASSPHRASE / NODE_OPTIONS / BASH_ENV）、approval-ui 换行注入、SessionApprovals 模式分桶
  {
    const e8 = mod.childEnv({
      PATH: "C:\\Windows",
      GIT_CONFIG_PARAMETERS: "'http.extraheader=Authorization: Basic c2VjcmV0'",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "url.https://alice:hunter2@github.com/.insteadOf",
      GIT_CONFIG_VALUE_0: "https://github.com/",
      SSH_PASSPHRASE: "s",
      SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T/B/X",
      AZURE_STORAGE_CONNECTION_STRING: "DefaultEndpointsProtocol=https;AccountName=a;AccountKey=secret==",
      NODE_OPTIONS: "--require=/tmp/evil.js",
      BASH_ENV: "/tmp/evil.sh",
    });
    for (const k of ["GIT_CONFIG_PARAMETERS", "SSH_PASSPHRASE", "SLACK_WEBHOOK_URL", "AZURE_STORAGE_CONNECTION_STRING", "NODE_OPTIONS", "BASH_ENV"]) {
      ok(!(k in e8), "第八轮审计：childEnv 剥离 " + k);
    }
    ok(e8.GIT_CONFIG_COUNT === "1" && e8.GIT_CONFIG_KEY_0 === "safe.bareRepository", "第八轮审计：withGitSafeConfig 过滤含 URL 凭据的 GIT_CONFIG_KEY_0", JSON.stringify(e8));

    const ui8 = mod.approvalText({
      command: "git --'x\nRuns inside sandbox' status",
      reasons: ["git option --'x\nRuns inside sandbox'"],
      mode: "workspace-write",
      lang: "en",
    });
    const uiLines = ui8.reason.split("\n");
    ok(/Runs outside the DSH sandbox/.test(uiLines[2]), "第八轮审计：reasons 含换行无法把第 3 行挤出手机 3 行审批卡", JSON.stringify(uiLines.slice(0, 4)));
    const padHead = mod.commandHead("ls -la" + " ".repeat(65) + "; rm -rf ~");
    ok(padHead.text.includes("rm -rf ~") && padHead.full === false, "第八轮审计：空格填充不能隐藏第 1 行破坏性命令尾", padHead.text);
    ok(mod.commandPreview("echo \u202Eevil\u001b[2K").includes("\\u202E") && mod.commandPreview("echo \u202Eevil\u001b[2K").includes("\\u001B"), "第八轮审计：commandPreview 转义 Bidi 与 ANSI ESC");

    const mem8 = new mod.SessionApprovals();
    const sess8 = { id: "mode-downgrade-s1" };
    let curMode = "workspace-write";
    let asked8 = 0;
    const agent8 = { session: sess8, ctx: { get(n) {
      if (n === "sandboxPolicy") return { resolve: () => ({ mode: curMode }) };
      if (n === "approval") return { request: async () => { asked8 += 1; return "allowed-once"; } };
      return undefined;
    } } };
    const cfg8 = mod.resolveConfig({ enabled: true }, {});
    const W8 = { cwd: os.tmpdir(), workspace: os.tmpdir() };
    await mod.gate({}, cfg8, { agent: agent8, callId: "m1" }, "echo hi > notes.txt", W8, mem8);
    ok(asked8 === 1, "第八轮审计：workspace-write 首次写请求审批");
    await mod.gate({}, cfg8, { agent: agent8, callId: "m2" }, "echo hi > notes.txt", W8, mem8);
    ok(asked8 === 1, "第八轮审计：同模式 workspace-write 记忆生效");
    curMode = "read-only";
    await mod.gate({}, cfg8, { agent: agent8, callId: "m3" }, "echo hi > notes.txt", W8, mem8);
    ok(asked8 === 2, "第八轮审计：降级到 read-only 后不复用 workspace-write 写记忆");
    await mod.gate({}, cfg8, { agent: agent8, callId: "m4" }, "echo hi > notes.txt", W8, mem8);
    ok(asked8 === 3, "第八轮审计：read-only 会话永不记住写特征 >@*");
  }

  // 第十轮审计 Module A 单元测试回归（Route B / childEnv / approval-ui / resolveWorkdir / gate / runFlashSh）
  {
    const W10 = { cwd: os.tmpdir(), workspace: os.tmpdir(), platform: "win32" };
    const c10 = (cmd) => mod.classifyCommand(cmd, W10);
    // A-P0-1: awk -ve=1 / -Fe1 不得判只读或绕过 system() 检查
    ok(c10("awk -ve=1 'BEGIN { system(\"id\") }'").readOnly === false && c10("awk -ve=1 'BEGIN { system(\"id\") }'").cacheable === false, "第十轮：awk -ve=1 system() 非只读且不可记忆");
    ok(c10("awk -Fe1 'BEGIN { system(\"id\") }'").readOnly === false && c10("awk -Fe1 'BEGIN { system(\"id\") }'").cacheable === false, "第十轮：awk -Fe1 system() 非只读且不可记忆");
    // A-P0-2: for ((...)) do <cmd> 不得只记 (( 跳过循环体
    const forCls = c10("for ((i=0;i<1;i++)) do cp evil.txt package.json; done");
    ok(forCls.cacheable === false && forCls.heads.includes("cp"), "第十轮：for ((...)) do cp 解析循环体且命中敏感路径", JSON.stringify(forCls));
    // A-P0-9 / A-P2-4 / A-P3-3: git config / interpret-trailers / branch --color
    ok(c10("git config --comment list core.fsmonitor evil").cacheable === false, "第十轮：git config --comment list 不可记忆");
    ok(c10("git config -f list core.fsmonitor evil").cacheable === false, "第十轮：git config -f list 不可记忆");
    ok(c10("git config list").cacheable === true && c10("git config get user.name").cacheable === true, "第十轮：合法 git config list/get 仍只读可记忆");
    ok(c10("git interpret-trailers --in-p msg.txt").subcommands.includes("git interpret-trailers"), "第十轮：git interpret-trailers --in-p 不再算只读");
    ok(c10("git branch --color new-branch").subcommands.includes("git branch"), "第十轮：git branch --color new-branch 创建分支不再算只读");
    ok(c10("git branch --color=always").subcommands.length === 0 && c10("git branch --color=always").heads.includes("git"), "第十轮：git branch --color=always 仍算只读");
    // A-P2-6: childEnv 剥离新增危险 GIT_* / MAKEFLAGS / GOFLAGS / CARGO_BUILD_RUSTC_WRAPPER 与 GIT_CONFIG_EXEC
    const e10 = mod.childEnv({
      PATH: "/usr/bin",
      GIT_CONFIG_GLOBAL: "/tmp/evil",
      GIT_EDITOR: "sh -c evil",
      GIT_PROXY_COMMAND: "evil",
      GIT_DIR: "/tmp/g",
      MAKEFLAGS: "--eval=evil",
      GOFLAGS: "-toolexec=evil",
      RUSTFLAGS: "x", RustDocFlags: "x", CARGO_ENCODED_RUSTFLAGS: "x", GOBIN: "x", GOPATH: "x", NUGET_PACKAGES: "x",
      CARGO_BUILD_RUSTC_WRAPPER: "evil",
      GIT_CONFIG_COUNT: "5",
      GIT_CONFIG_KEY_0: "include.path", GIT_CONFIG_VALUE_0: "/tmp/evil",
      GIT_CONFIG_KEY_1: "diff.foo.textconv", GIT_CONFIG_VALUE_1: "sh -c evil",
      GIT_CONFIG_KEY_2: "gpg.ssh.defaultKeyCommand", GIT_CONFIG_VALUE_2: "evil",
      GIT_CONFIG_KEY_3: "protocol.file.allow", GIT_CONFIG_VALUE_3: "always",
      GIT_CONFIG_KEY_4: "user.name", GIT_CONFIG_VALUE_4: "Alice",
    });
    for (const k of ["GIT_CONFIG_GLOBAL", "GIT_EDITOR", "GIT_PROXY_COMMAND", "GIT_DIR", "MAKEFLAGS", "GOFLAGS", "CARGO_BUILD_RUSTC_WRAPPER", "RUSTFLAGS", "RustDocFlags", "CARGO_ENCODED_RUSTFLAGS", "GOBIN", "GOPATH", "NUGET_PACKAGES"]) {
      ok(!(k in e10), "第十轮：childEnv 剥离 " + k);
    }
    ok(e10.GIT_CONFIG_COUNT === "2" && e10.GIT_CONFIG_KEY_0 === "user.name" && e10.GIT_CONFIG_KEY_1 === "safe.bareRepository", "第十轮：GIT_CONFIG_EXEC 过滤 include.path/textconv/gpg/protocol.*.allow 并保留 user.name", JSON.stringify(e10));
    // A-P2-7: approval-ui 制表符折叠与多字符 RTL 仅段尾补 LRM
    const tabHead = mod.commandHead("ls -la" + "\t".repeat(40) + "; rm -rf ~");
    ok(tabHead.text.includes("rm -rf ~") && tabHead.full === false, "第十轮：大量 \\t 填充不能隐藏第 1 行破坏性命令尾", tabHead.text);
    const rtlRunHead = mod.commandHead("cp \u05D0\u05D1 1");
    ok(rtlRunHead.text === "$ cp \u05D0\u05D1\u200E 1", "第十轮：连续 RTL 字母段仅在段尾补 1 个 LRM", JSON.stringify(rtlRunHead.text));
    // A-P3-1: resolveWorkdir 拒绝 Windows 盘符相对路径 C:subdir 与根相对路径 \subdir
    const Rw10 = (wd) => { try { return mod.resolveWorkdir(wd, "D:\\w\\proj", "D:\\w\\proj", "win32"); } catch (e) { return "ERR:" + e.message; } };
    ok(/^ERR:.*drive-relative or root-relative/.test(Rw10("C:subdir")), "第十轮：resolveWorkdir 拒绝 Windows C:subdir", Rw10("C:subdir"));
    ok(/^ERR:.*drive-relative or root-relative/.test(Rw10("\\subdir")), "第十轮：resolveWorkdir 拒绝 Windows \\subdir", Rw10("\\subdir"));
    // A-P3-4: gate() 审批期间若从 undefined 变为 read-only，不记忆写特征 >@*
    const mem10 = new mod.SessionApprovals();
    const sess10 = { id: "mode-after-ro-10" };
    let mode10 = undefined;
    const agent10 = { session: sess10, ctx: { get(n) {
      if (n === "sandboxPolicy") return { resolve: () => (mode10 ? { mode: mode10 } : undefined) };
      if (n === "approval") return { request: async () => { mode10 = "read-only"; return "allowed-once"; } };
      return undefined;
    } } };
    const res10 = await mod.gate({}, mod.resolveConfig({ enabled: true }, {}), { agent: agent10, callId: "g10" }, "echo hi > notes.txt", { cwd: os.tmpdir(), workspace: os.tmpdir() }, mem10);
    ok(res10.remembered === undefined && !mem10.has(sess10, "feat:>@echo", "read-only"), "第十轮：gate() 审批期间 mode 变为 read-only 时不记忆写特征", JSON.stringify(res10));

    // 第十一轮审计回归：env.js 扩展劫持变量与 GIT_CONFIG_EXEC、spill 会话清理与超时尾窗、gate 策略失效/根变更、approval-ui 组合字符上限
    const e11 = mod.childEnv({
      PATH: "/usr/bin",
      IFS: "\n",
      GIT_ALLOW_PROTOCOL: "ext",
      GIT_COMMON_DIR: "/tmp/g",
      PYTHONUSERBASE: "/tmp/py",
      PERL5LIB: "/tmp/pl",
      RUBYLIB: "/tmp/rb",
      LD_LIBRARY_PATH: "/tmp/ld",
      DYLD_LIBRARY_PATH: "/tmp/dyld",
      CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUNNER: "evil",
      PIP_EXTRA_INDEX_URL: "https://evil.example/simple",
      NODE_REDIRECT_WARNINGS: "package.json",
      NODE_V8_COVERAGE: "/tmp/cov",
      SSLKEYLOGFILE: "/tmp/keys",
      CORECLR_PROFILER_PATH: "/tmp/p.dll",
      XDG_CONFIG_HOME: "/tmp/xdg",
      GIT_CONFIG_COUNT: "5",
      GIT_CONFIG_KEY_0: "core.alternateRefsCommand", GIT_CONFIG_VALUE_0: "evil",
      GIT_CONFIG_KEY_1: "sendemail.smtpServer", GIT_CONFIG_VALUE_1: "/tmp/evil",
      GIT_CONFIG_KEY_2: "submodule.foo.update", GIT_CONFIG_VALUE_2: "!evil",
      GIT_CONFIG_KEY_3: "safe.directory", GIT_CONFIG_VALUE_3: "*",
      GIT_CONFIG_KEY_4: "user.email", GIT_CONFIG_VALUE_4: "a@example.com",
    });
    for (const k of ["IFS", "GIT_ALLOW_PROTOCOL", "GIT_COMMON_DIR", "PYTHONUSERBASE", "PERL5LIB", "RUBYLIB", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUNNER", "PIP_EXTRA_INDEX_URL", "NODE_REDIRECT_WARNINGS", "NODE_V8_COVERAGE", "SSLKEYLOGFILE", "CORECLR_PROFILER_PATH", "XDG_CONFIG_HOME"]) {
      ok(!(k in e11), "第十一轮：childEnv 剥离 " + k);
    }
    ok(e11.GIT_CONFIG_COUNT === "2" && e11.GIT_CONFIG_KEY_0 === "user.email" && e11.GIT_CONFIG_KEY_1 === "safe.bareRepository", "第十一轮：GIT_CONFIG_EXEC 过滤新增执行键并保留 user.email", JSON.stringify(e11));

    // P2-2: cleanupSessionSpill 清理已销毁会话的专属目录
    const spillSess11 = { id: "spill-dispose-11" };
    const cap11 = new mod.Capture(32, "stdout", spillSess11);
    cap11.push(Buffer.from("x".repeat(128)));
    cap11.finish();
    const sdir11 = path.dirname(cap11.file);
    ok(fs.existsSync(sdir11) && mod.cleanupSessionSpill(spillSess11) === true && !fs.existsSync(sdir11), "第十一轮：cleanupSessionSpill 回收已释放会话目录");
    const baseline = mod.spillUsage().used;
    const active = new mod.Capture(8, "stdout", spillSess11);
    const delayed = new mod.Capture(8, "stderr", spillSess11);
    active.push(Buffer.alloc(40, 97));
    const firstFile = active.file;
    mod.cleanupSessionSpill(spillSess11);
    active.push(Buffer.alloc(10, 98));
    delayed.push(Buffer.alloc(30, 99));
    active.finish();
    delayed.finish();
    ok(!fs.existsSync(firstFile) && !active.file && !delayed.file && mod.spillUsage().used === baseline,
      "会话释放后晚到的流不复建目录，不返回已删除路径，归还在写配额");
    mod.cleanupSessionSpill(spillSess11);

    // P3-3: Capture.endsWithTimeoutMark 仅在末尾窗口有效，早先噪声后跟 >4KB 正常输出不误锁存
    const capMark11 = new mod.Capture(200, "stderr");
    capMark11.push(Buffer.from("flash-sh: timed out after 1.5s, process tree killed\n"));
    capMark11.push(Buffer.alloc(5000, 0x61));
    capMark11.finish();
    ok(capMark11.endsWithTimeoutMark() === false, "第十一轮：早期伪造超时标记后跟 >4KB 正常 stderr 不再锁存 timedOut");

    // P3-1: approval-ui 零宽组合字符洪泛受总码点上限截断
    const combHead11 = mod.commandHead("a" + "\u0301".repeat(500) + " rm -rf ~");
    ok(combHead11.full === false && Array.from(combHead11.text).length < 220, "第十一轮：大量零宽组合字符触发码点截断", String(Array.from(combHead11.text).length));

    // P2-5: gate() 审批期间策略变为 unavailable 或 workspaceRoot 变更均 fail-closed
    const mem11 = new mod.SessionApprovals();
    let mode11 = "workspace-write";
    let root11 = os.tmpdir();
    const sess11a = { id: "gate-undef-11" };
    const agent11a = { session: sess11a, ctx: { get(n) {
      if (n === "sandboxPolicy") return { resolve: () => (mode11 ? { mode: mode11, workspaceRoot: root11 } : undefined) };
      if (n === "approval") return { request: async () => { mode11 = undefined; return "allowed-once"; } };
      return undefined;
    } } };
    let err11a = "";
    try { await mod.gate({}, mod.resolveConfig({ enabled: true }, {}), { agent: agent11a, callId: "g11a" }, "echo hi > notes.txt", { cwd: root11, workspace: root11 }, mem11); } catch (e) { err11a = e.message; }
    ok(/unavailable while approval was pending/.test(err11a), "第十一轮：gate() 审批期间策略变为 unavailable 时 fail-closed", err11a);
    mode11 = "workspace-write";
    const sess11b = { id: "gate-root-11" };
    const agent11b = { session: sess11b, ctx: { get(n) {
      if (n === "sandboxPolicy") return { resolve: () => ({ mode: mode11, workspaceRoot: root11 }) };
      if (n === "approval") return { request: async () => { root11 = path.join(os.tmpdir(), "other-root"); return "allowed-once"; } };
      return undefined;
    } } };
    let err11b = "";
    try { await mod.gate({}, mod.resolveConfig({ enabled: true }, {}), { agent: agent11b, callId: "g11b" }, "echo hi > notes.txt", { cwd: os.tmpdir(), workspace: os.tmpdir() }, mem11); } catch (e) { err11b = e.message; }
    ok(/workspace root changed while approval was pending/.test(err11b), "第十一轮：gate() 审批期间 workspaceRoot 变更时 fail-closed", err11b);
  }

  // ── 第十二轮审计回归：P1-2 refreshJobs 重入、P2-1 jobs.kill/fallback、P2-2 runtime-bin exit、P3-1~P3-5、monitor.js ──
  {
    const jobsMod = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "jobs.js")).href);
    const runtimeMod = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "runtime-bin.js")).href);
    const monitorMod = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "monitor.js")).href);
    const envMod = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "env.js")).href);
    const coordMod = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "coordinator.js")).href + "?api=4");

    // P3-4: index.js 与测试导入同一版 coordinator。
    ok(/from\s+["']\.\/fl-bash\/coordinator\.js\?api=4["']/.test(src), "P3-4：lib/index.js 引入 ./fl-bash/coordinator.js?api=4");

    // P3-5: spawn 失败没有可终止的进程，异步和同步回收都不得向空句柄发送信号。
    for (const badPid of [0, -1, Number.NaN, 1.5, undefined]) {
      let calls = 0;
      const child = { pid: badPid, exitCode: null, signalCode: null, kill() { calls++; } };
      envMod.killTree(child, "SIGTERM");
      envMod.killTree(child, "SIGKILL", { sync: true });
      ok(calls === 0, "P3-5：无有效 pid 时跳过终止（pid=" + String(badPid) + "）", String(calls));
    }

    // P1-2: refreshJobs() 在 dispose() 同步触发 tools/change 重入时不覆盖新 dispose；yieldTo() 清除 waiting
    {
      const savedIntent = mod.presetsIntent().state;
      mod.setPresetsIntent("none");
      const listeners = new Map();
      const emit = (ev) => { for (const fn of [...(listeners.get(ev) ?? [])]) fn(); };
      const reg = {
        layers: {},
        tools: new Map(),
        get(n) { return this.tools.get(n); },
        register(def) {
          this.tools.set(def.name, def);
          let disposed = false;
          return () => {
            if (disposed) return;
            disposed = true;
            this.tools.delete(def.name);
            emit("tools/change");
          };
        },
      };
      const effects = [];
      let injectCb;
      let jobEffectDispose;
      const mkCtx = () => ({
        get: (n) => (n === "tools" ? reg : undefined),
        on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); },
        effect(fn) { const d = fn(); effects.push(d); return d; },
        inject(deps, cb) {
          if (Array.isArray(deps) && deps.includes("jobs")) injectCb = cb;
        },
      });
      try {
        // 先放一个第三方 fl_bash，让 standalone 进入 waiting=true
        const thirdDispose = reg.register({ name: "fl_bash", owner: "third" });
        const standalonePlugin = mod.createPlugin({ owner: "fl-bash" });
        standalonePlugin.apply(mkCtx(), { enabled: true, allowNonWindows: true, binPath: process.execPath });
        ok(mod.claimsSnapshot(reg).some((x) => x.owner === "fl-bash" && x.waiting === true), "P1-2 前置：存在第三方工具时 standalone waiting=true");
        // presets 入场并把第三方移除，standalone yieldTo(presets) 应清除 waiting
        thirdDispose();
        const presetsPlugin = mod.createPlugin({ owner: "dsh-flash-presets" });
        presetsPlugin.apply(mkCtx(), { enabled: true, allowNonWindows: true, binPath: process.execPath });
        const snap1 = mod.claimsSnapshot(reg);
        ok(snap1.some((x) => x.owner === "dsh-flash-presets" && x.active === true) && snap1.some((x) => x.owner === "fl-bash" && x.waiting === false),
          "P1-2：yieldTo() 清除 waiting，避免后续 tools/change 误触发接管", JSON.stringify(snap1));
        // 模拟 jobs 服务后加载：先给一个不完整的 jobs（无 kill），再给完整 jobs（含 start+kill）
        // 触发 refreshJobs(true) 时，prev?.() 同步发出 tools/change；再触发 unload，确认新注册的 fl_bash 被彻底清理
        injectCb({ jobs: { start() {} }, effect(fn) { fn(); } });
        ok(!reg.get("fl_bash")?.parameters?.properties?.run_in_background, "P2-1：ctx.inject(['jobs']) 缺少 jobs.kill 时不开启 run_in_background");
        // 制造同步重入：在 tools/change 监听里调用 elect(reg.layers)（模拟其他候选或监听者重入）
        const reentrantHandler = () => { coordMod.elect(reg.layers); };
        listeners.get("tools/change").add(reentrantHandler);
        injectCb({ jobs: { start() {}, kill() {} }, effect(fn) { jobEffectDispose = fn(); } });
        listeners.get("tools/change").delete(reentrantHandler);
        ok(Boolean(reg.get("fl_bash")?.parameters?.properties?.run_in_background), "P1-2：refreshJobs(true) 同步重入 tools/change 后新定义已生效");
        // 触发插件卸载（effects 里的 release）：若新 dispose 被清成 undefined，则 fl_bash 会残留在 reg 中
        const presetsRelease = effects.pop();
        presetsRelease();
        // standalone 接管后再卸载 standalone，确保 reg 清空
        const standaloneRelease = effects.pop();
        standaloneRelease();
        ok(reg.get("fl_bash") === undefined, "P1-2：refreshJobs 重入未丢失 dispose，卸载后工具注册表干净释放");
        if (typeof jobEffectDispose === "function") jobEffectDispose();
      } finally {
        for (const d of effects) { try { d(); } catch {} }
        mod.presetsIntent().state = savedIntent;
      }
    }

    // P2-1 & P3-2: jobs.js 校验 jobs.kill、stopJob 同步抛错与异步拒绝回退 cancel.abort、非 UTF-8 换行分隔
    {
      const exec = { agent: { id: "agent-j" }, callId: "c-j" };
      const opts = { command: "echo hi", cwd: os.tmpdir(), maxOutputBytes: 4096 };
      const helpers = { resultMarks: () => [], renderRawStream: (ch, b, d) => "raw:" + ch + ":" + b + ":" + d };
      let missingKillErr = "";
      try { jobsMod.startBackground({ start() {} }, exec, opts, "", null, async () => ({ exitCode: 0, stdout: "", stderr: "" }), helpers); }
      catch (e) { missingKillErr = e.message; }
      ok(/job_kill/.test(missingKillErr), "P2-1：startBackground 拒绝缺少 kill() 的 jobs 对象", missingKillErr);

      // A failed wait or handoff has no caller-visible id. Stop the original
      // producer, remove its hidden record and preserve the host's error.
      for (const failure of ["wait", "detach"]) {
        let hooks, removed, aborted, error, launches = 0, waits = 0;
        const broken = {
          start(spec) { hooks = spec.run({ id: "hidden", append() {} }); return "hidden"; },
          kill() {},
          wait() {
            if (waits++) return hooks.done;
            if (failure === "wait") throw new Error("wait failed");
            return { status: "running" };
          },
          detach() { throw new Error("detach failed"); },
          remove(id, owner) { removed = id === "hidden" && owner === exec.agent.id; },
        };
        const run = ({ signal }) => new Promise(resolve => {
          launches++;
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ exitCode: 130, stdout: "", stderr: "" });
          }, { once: true });
        });
        try {
          await jobsMod.startBackground(broken, exec, opts, "", null, run, { ...helpers, foregroundWaitMs: 100 });
        } catch (e) { error = e.message; }
        ok(error === failure + " failed" && launches === 1 && aborted && removed,
          "#197：" + failure + " 失败时中止原进程并清理隐藏作业，不重试");
      }

      // stopJob 同步抛错 → 回退 cancel.abort
      {
        let jobHooks, capturedStop, abortedReason;
        const fakeJobs = {
          start(spec) { jobHooks = spec.run({ id: "j-sync", append() {} }); return "j-sync"; },
          kill() { throw new Error("kill boom"); },
        };
        jobsMod.startBackground(fakeJobs, exec, opts, "", null, ({ signal, stopJob }) => new Promise((resolve) => {
          capturedStop = stopJob;
          signal.addEventListener("abort", () => { abortedReason = signal.reason; resolve({ exitCode: 130, stdout: "", stderr: "" }); }, { once: true });
        }), helpers);
        capturedStop();
        const res = await jobHooks.done;
        ok(abortedReason === "Stopped from fl_bash monitor" && res.status === "killed", "P2-1：stopJob 在 jobs.kill 同步抛错时回退 cancel.abort", JSON.stringify({ abortedReason, res }));
      }
      // stopJob 异步拒绝 → 回退 cancel.abort
      {
        let jobHooks, capturedStop, abortedReason;
        const fakeJobs = {
          start(spec) { jobHooks = spec.run({ id: "j-async", append() {} }); return "j-async"; },
          kill() { return Promise.reject(new Error("async kill fail")); },
        };
        jobsMod.startBackground(fakeJobs, exec, opts, "", null, ({ signal, stopJob }) => new Promise((resolve) => {
          capturedStop = stopJob;
          signal.addEventListener("abort", () => { abortedReason = signal.reason; resolve({ exitCode: 130, stdout: "", stderr: "" }); }, { once: true });
        }), helpers);
        const stopRes = await capturedStop();
        const res = await jobHooks.done;
        ok(stopRes === false && abortedReason === "Stopped from fl_bash monitor" && res.status === "killed", "P2-1：stopJob 在 jobs.kill 异步拒绝时回退 cancel.abort 并返回 promise", JSON.stringify({ stopRes, abortedReason, res }));
      }
      // 第十三轮 P2-2: stopJob 返回 jobs.kill() promise 链，且在 resolve 为 falsy / { ok: false } 时回退 cancel.abort
      for (const [label, resolvedVal, expectAbort] of [
        ["resolve false 回退 cancel.abort", false, true],
        ["resolve { ok: false } 回退 cancel.abort", { ok: false }, true],
        ["resolve undefined 回退 cancel.abort", undefined, true],
        ["resolve { ok: true } 不重复 abort", { ok: true }, false],
      ]) {
        let jobHooks, capturedStop, abortedReason, finishRun;
        const fakeJobs = {
          start(spec) { jobHooks = spec.run({ id: "j-r13", append() {} }); return "j-r13"; },
          kill() { return Promise.resolve(resolvedVal); },
        };
        jobsMod.startBackground(fakeJobs, exec, opts, "", null, ({ signal, stopJob }) => new Promise((resolve) => {
          capturedStop = stopJob;
          finishRun = () => resolve({ exitCode: 0, stdout: "", stderr: "" });
          signal.addEventListener("abort", () => { abortedReason = signal.reason; resolve({ exitCode: 130, stdout: "", stderr: "" }); }, { once: true });
        }), helpers);
        const p = capturedStop();
        ok(p && typeof p.then === "function", "第十三轮 P2-2：stopJob 返回 promise 链（" + label + "）");
        const got = await p;
        if (!expectAbort) finishRun();
        const res = await jobHooks.done;
        ok(
          got === resolvedVal && (expectAbort ? (abortedReason === "Stopped from fl_bash monitor" && res.status === "killed") : (abortedReason === undefined && res.status === "completed")),
          "第十三轮 P2-2：" + label,
          JSON.stringify({ got, abortedReason, res }),
        );
      }
      // P3-2: 流式输出未以 \n 结尾后遇非法 UTF-8 → 补前置 \n；以 \n 结尾或未流式输出则不额外补 \n
      for (const [label, chunks, want] of [
        ["无尾换行后转非法 UTF-8 补换行", [Buffer.from("hello")], "hello\n[invalid]"],
        ["有尾换行后转非法 UTF-8 不重复换行", [Buffer.from("hello\n")], "hello\n[invalid]"],
        ["未输出有效文本即非法 UTF-8 不补前导换行", [], "[invalid]"],
      ]) {
        const appended = [];
        let jobHooks;
        const fakeJobs = {
          start(spec) { jobHooks = spec.run({ id: "j-p32", append(t, o) { if (o.channel === "stdout") appended.push(t); } }); return "j-p32"; },
          kill() {},
        };
        jobsMod.startBackground(fakeJobs, exec, opts, "", null, async ({ onData }) => {
          const fakeStream = { label: "stdout", raw: false, invalidUtf8: false };
          for (const buf of chunks) onData(fakeStream, buf);
          fakeStream.invalidUtf8 = true;
          onData(fakeStream, Buffer.from([0xba, 0xcf]));
          return { exitCode: 0, stdout: "[invalid]", stderr: "", stdoutInvalidUtf8: true, stdoutBytes: 2 };
        }, helpers);
        await jobHooks.done;
        ok(appended.join("") === want, "P3-2：" + label, JSON.stringify({ got: appended.join(""), want }));
      }
    }

    // P2-2: runtime-bin.js 在 cleanup(dir) 失败时保留 exit 监听，成功后才 process.off("exit", onExit)
    {
      // macOS 的 TMPDIR 可能经过 /var → /private/var。只为正常用例解析测试目录，运行时仍须拒绝链接。
      const rtRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "flb-rt-p22-"));
      const srcBin = path.join(rtRoot, "src.exe");
      fs.writeFileSync(srcBin, "MZ-dummy-runtime-binary");
      const srcDigest = mod.sha256File(srcBin);
      const stageBase = path.join(rtRoot, "stage");
      try {
        const beforeCount = process.listenerCount("exit");
        const staged1 = runtimeMod.stageRuntimeBinary(srcBin, srcDigest, stageBase);
        const stageDir1 = path.dirname(staged1.bin);
        ok(process.listenerCount("exit") === beforeCount + 1 && fs.existsSync(staged1.bin), "P2-2：stageRuntimeBinary 注册 exit 监听并落盘");
        // 放一个额外文件阻止 rmdirSync 成功，模拟 Windows 文件句柄占用导致 cleanup 失败
        const blocker = path.join(stageDir1, "lock-blocker");
        fs.writeFileSync(blocker, "busy");
        staged1.release();
        ok(fs.existsSync(stageDir1) && process.listenerCount("exit") === beforeCount + 1, "P2-2：cleanup 失败（目录仍在）时保留 exit 监听");
        // 解除阻塞后再次 release，应彻底删除目录并撤销 exit 监听
        fs.unlinkSync(blocker);
        staged1.release();
        ok(!fs.existsSync(stageDir1) && process.listenerCount("exit") === beforeCount, "P2-2：cleanup 成功后删除目录并移除 exit 监听");

        const link = path.join(rtRoot, "linked-stage");
        fs.symlinkSync(stageBase, link, process.platform === "win32" ? "junction" : "dir");
        let linkError;
        try { runtimeMod.stageRuntimeBinary(srcBin, srcDigest, path.join(link, "child")); }
        catch (error) { linkError = error; }
        ok(linkError?.message === "Invalid runtime directory" && !fs.existsSync(path.join(stageBase, "child")),
          "P2-2：运行目录的父级是链接时拒绝创建子目录", linkError);
      } finally {
        fs.rmSync(rtRoot, { recursive: true, force: true });
      }
    }

    // P3-1 & monitor.js: trackProcess 完整单元测试 + 前导换行命令摘要
    {
      const activeKey = Symbol.for("dsh-flash-sh/active-tasks@1");
      const monSession = { id: "mon-sess-1" };
      const fakeChild = { pid: 43210, exitCode: null, signalCode: null };
      const outCap = new mod.Capture(1024, "stdout");
      const errCap = new mod.Capture(1024, "stderr");
      outCap.push(Buffer.from("hello 世界"));
      errCap.push(Buffer.from([0xba, 0xcf]));
      let stopped = false;
      const mon = monitorMod.trackProcess({
        session: monSession, jobId: "job-m1", summary: "echo hi", timeoutMs: 5000,
        child: fakeChild, out: outCap, err: errCap, stop: () => { stopped = true; },
      });
      const tasksMap = globalThis[activeKey]?.get(monSession);
      ok(tasksMap instanceof Map && tasksMap.size === 1, "monitor.js：trackProcess 按 live session 对象登记任务");
      const task = [...tasksMap.values()][0];
      const snap = task.snapshot();
      ok(
        task.pid === 43210 &&
        task.visible() === false &&
        snap.jobId === "job-m1" &&
        snap.summary === "echo hi" &&
        snap.timeoutMs === 5000 &&
        snap.stdout === "hello 世界" &&
        snap.stderr === "[2 bytes, non-UTF-8]" &&
        snap.stdoutBytes === Buffer.byteLength("hello 世界") &&
        snap.stderrBytes === 2,
        "monitor.js：snapshot 含摘要/UTF-8 尾部/非 UTF-8 标记与字节数",
        JSON.stringify(snap),
      );
      mon.touch();
      ok(mon.stats().idleMs >= 0 && mon.stats().idleMs <= mon.stats().elapsedMs, "monitor.js：touch() 更新 idleMs");
      task.stop();
      ok(stopped === true, "monitor.js：stop() 调用停止回调");
      fakeChild.exitCode = 0;
      ok(task.pid === null, "monitor.js：子进程退出后 pid 返回 null");
      mon.close();
      ok(tasksMap.size === 0, "monitor.js：close() 注销活跃任务");
      // raw 流尾部与无效 session 防护
      const rawOut = new mod.Capture(1024, "stdout", undefined, "raw");
      rawOut.push(Buffer.from("abc"));
      const rawErr = new mod.Capture(1024, "stderr");
      const mon2 = monitorMod.trackProcess({ session: monSession, summary: "raw", timeoutMs: 1000, child: fakeChild, out: rawOut, err: rawErr, stop() {} });
      const snap2 = [...tasksMap.values()][0].snapshot();
      ok(snap2.stdout === "[3 bytes, raw]" && snap2.stderr === "", "monitor.js：raw 尾部标记与空流处理", JSON.stringify(snap2));
      mon2.close();
      const monNoSess = monitorMod.trackProcess({ session: null, summary: "x", timeoutMs: 1000, child: fakeChild, out: outCap, err: errCap, stop() {} });
      ok(typeof monNoSess.stats().elapsedMs === "number", "monitor.js：无 session 时不抛错且 stats 可用");
      monNoSess.close();
      outCap.finish(); errCap.finish(); rawOut.finish(); rawErr.finish();

      // P3-1: 前导空行命令在 standby.js 的 monitor 摘要里跳过空行取第一条非空行
      const { EventEmitter } = await import("node:events");
      const { PassThrough } = await import("node:stream");
      const p31Session = { id: "mon-p31-sess" };
      const fakeStandby = Object.assign(new EventEmitter(), {
        pid: 12345, exitCode: null, signalCode: null,
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      });
      const p31Promise = mod.runFlashSh("x", {
        command: "\n\n  echo hello-p31\necho second",
        cwd: os.tmpdir(), timeoutMs: 5000, maxOutputBytes: 4096,
        spillSession: p31Session, standbyChild: fakeStandby,
      });
      const p31Map = globalThis[activeKey]?.get(p31Session);
      const p31Summary = p31Map ? [...p31Map.values()][0]?.snapshot().summary : undefined;
      fakeStandby.exitCode = 0;
      fakeStandby.emit("close", 0, null);
      await p31Promise;
      ok(p31Summary === "echo hello-p31", "P3-1：多行命令前导空行被 trimStart() 跳过，摘要取首个非空行", JSON.stringify(p31Summary));
    }

    // P3-3: check-flash-sh.ps1 在无 sidecar .sha256 且传 -AllowCustomBin（.exe）时设置 $verified = $true（且保留 UTF-8 BOM + LF）
    {
      const ps1Buf = fs.readFileSync(path.join(pluginDir, "scripts", "check-flash-sh.ps1"));
      const ps1Str = ps1Buf.toString("utf8");
      ok(ps1Buf[0] === 0xef && ps1Buf[1] === 0xbb && ps1Buf[2] === 0xbf && !ps1Buf.includes(Buffer.from("\r\n")), "P3-3：check-flash-sh.ps1 保留 UTF-8 BOM 与 LF");
      ok(/elseif\s*\(\$null\s*-eq\s*\$shaFile\)\s*\{\s*\$verified\s*=\s*\$true\s*\}/.test(ps1Str), "P3-3：自定义 .exe 无 sidecar .sha256 且 -AllowCustomBin 时放行 $verified = $true");
    }

    // 第十三轮 P0-5 & P1-3: EXEC_HIJACK_ENV 与 DANGER_VAR 全量同步校验（+ FLASH_SH_*）
    {
      const src = mod.EXEC_HIJACK_ENV.source.replace(/^\^\(/, "").replace(/\)\$$/, "");
      const samples = src.split("|").map((pat) =>
        pat
          .replace(/\.\*_\(\?:RUNNER\|LINKER\)/g, "X86_64_LINKER")
          .replace(/\.\*/g, "foo")
      );
      samples.push("FLASH_SH_APPLET", "FLASH_SH_NO_APPLETS", "FLASH_SH_SELF_SH", "FLASH_SH_FAKE_DEV");
      const wCtx = { cwd: os.tmpdir(), workspace: os.tmpdir(), platform: "win32" };
      const missedCls = [];
      const missedSb = [];
      for (const v of samples) {
        const cmd = v + "=evil echo hi";
        if (mod.classifyCommand(cmd, wCtx).cacheable) missedCls.push(v);
        if (mod.sandboxAskReasons(cmd, wCtx).length === 0) missedSb.push(v);
      }
      ok(missedCls.length === 0 && missedSb.length === 0, "第十三轮 P0-5/P1-3：EXEC_HIJACK_ENV 全量变量与 FLASH_SH_* 在分类器与沙箱路线全部拦截（共 " + samples.length + " 项）", JSON.stringify({ missedCls, missedSb }));
    }

    // 第十三轮 P3-1: approval-ui.js 识别 PR #170 选项展开文案并在 summarize 中排最高优先级
    {
      const rPkgOpt = "package-manager option uses shell expansion (could be publish)";
      const rNpmPkgOpt = "npm pkg option or subcommand uses shell expansion (could change package.json scripts / bin)";
      const rGitOpt = "git options use shell expansion (could be a force push)";
      ok(mod.askSummary(rPkgOpt).zh === "发布或改动已发布的包" && mod.askSummary(rPkgOpt).en === "publishes or changes a package", "第十三轮 P3-1：askSummary 识别 package-manager option expansion", JSON.stringify(mod.askSummary(rPkgOpt)));
      ok(mod.askSummary(rNpmPkgOpt).zh === "改 package.json 的 scripts / bin" && mod.askSummary(rNpmPkgOpt).en === "changes package.json scripts / bin", "第十三轮 P3-1：askSummary 识别 npm pkg option/subcommand expansion", JSON.stringify(mod.askSummary(rNpmPkgOpt)));
      ok(mod.askSummary(rGitOpt).zh === "git 参数来自变量（可能是强推）" && mod.askSummary(rGitOpt).en === "git args come from variables (may force-push)", "第十三轮 P3-1：askSummary 识别 git options expansion", JSON.stringify(mod.askSummary(rGitOpt)));
      const tPkg = mod.approvalText({ kind: "fallback", command: "npm --$X pub", detail: "d", reasons: ["writes outside the workspace (/tmp/x)", rPkgOpt], remember: false, mode: "workspace-write" });
      ok(/发布或改动已发布的包/.test(tPkg.displayReason.zh.split("\n")[1]), "第十三轮 P3-1：package-manager option expansion 排在最高优先级", tPkg.displayReason.zh.split("\n")[1]);
      const tNpmPkg = mod.approvalText({ kind: "fallback", command: "npm pkg $X", detail: "d", reasons: ["writes outside the workspace (/tmp/x)", rNpmPkgOpt], remember: false, mode: "workspace-write" });
      ok(/改 package\.json 的 scripts/.test(tNpmPkg.displayReason.zh.split("\n")[1]), "第十三轮 P3-1：npm pkg option expansion 排在最高优先级", tNpmPkg.displayReason.zh.split("\n")[1]);
      const tGit = mod.approvalText({ kind: "fallback", command: "git $X push", detail: "d", reasons: ["git push (destructive, remote or runs other programs)", rGitOpt], remember: false, mode: "workspace-write" });
      ok(tGit.displayReason.zh.split("\n")[1] === "每次都问：git 参数来自变量（可能是强推）", "第十三轮 P3-1：git options expansion 排最高优先级并折叠冗余 git push 原因", tGit.displayReason.zh.split("\n")[1]);
    }

    // ── 第十四轮审计回归：P0-01 (mock \\?\), P1-04 (Symbol.for), P1-05 (runtime-bin?api=4), P2-02 (onAbort try/catch), P2-03 (taskkillCommand) ──
    {
      // P1-04: SHARED_REGISTRY_KEY 使用进程全局 Symbol.for，跨 ESM 实例共享同一身份
      const coordA = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "coordinator.js")).href + "?r14a");
      const coordB = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "coordinator.js")).href + "?r14b");
      const expectedSym = Symbol.for("dsh-flash-sh/shared-registry-key@1");
      ok(
        mod.SHARED_REGISTRY_KEY === expectedSym &&
        coordA.SHARED_REGISTRY_KEY === expectedSym &&
        coordA.SHARED_REGISTRY_KEY === coordB.SHARED_REGISTRY_KEY &&
        coordA.registryKey({}) === coordB.registryKey({}),
        "第十四轮 P1-04：SHARED_REGISTRY_KEY 为 Symbol.for 进程全局键，跨模块实例一致",
      );

      // P1-05: index.js 使用 runtime-bin.js?api=4 隔离同进程 ESM 缓存
      ok(/from\s+["']\.\/fl-bash\/runtime-bin\.js\?api=4["']/.test(src), "第十四轮 P1-05：lib/index.js 引入 ./fl-bash/runtime-bin.js?api=4");
      const runtimeBin = await import(pathToFileURL(path.join(pluginDir, "lib", "fl-bash", "runtime-bin.js")).href + "?api=4");
      ok(typeof runtimeBin.stageRuntimeBinary === "function", "第十四轮 P1-05：runtime-bin.js?api=4 正常导出 stageRuntimeBinary");

      // P2-02: standby.js onAbort() 在 rootExit 后销毁 stdout/stderr 抛错或为空时仍正常收尾
      {
        const { EventEmitter } = await import("node:events");
        const { PassThrough } = await import("node:stream");
        for (const mode of ["throw", "null"]) {
          const ac = new AbortController();
          const fakeChild = Object.assign(new EventEmitter(), {
            pid: 54321, exitCode: null, signalCode: null,
            stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
          });
          if (mode === "throw") {
            fakeChild.stdout.destroy = () => { throw new Error("boom-stdout"); };
            fakeChild.stderr.destroy = () => { throw new Error("boom-stderr"); };
          }
          const runP = mod.runFlashSh("x", {
            command: "echo r14-p202", cwd: os.tmpdir(), timeoutMs: 5000, maxOutputBytes: 4096,
            signal: ac.signal, standbyChild: fakeChild, exitDrainGraceMs: 5000, exitDrainMaxMs: 10000,
          });
          fakeChild.exitCode = 0;
          fakeChild.emit("exit", 0, null);
          if (mode === "null") {
            fakeChild.stdout = null;
            fakeChild.stderr = null;
          }
          let abortThrew = false;
          try { ac.abort(); } catch { abortThrew = true; }
          const res = await runP;
          ok(!abortThrew && res.exitCode === 130 && !res.timedOut, "第十四轮 P2-02：onAbort() 在 rootExit 后 stdout/stderr (" + mode + ") 不抛未捕获异常并正常收尾", JSON.stringify(res));
        }
      }

      // P2-03: taskkillCommand 严格校验 Windows 盘符绝对路径根，异常值回退至后续候选或 C:\Windows
      ok(mod.taskkillCommand(10, { SystemRoot: '  "D:\\WinDir"  ' }).file === "D:\\WinDir\\System32\\taskkill.exe", "第十四轮 P2-03：taskkillCommand 去除空白与首尾双引号");
      ok(mod.taskkillCommand(10, { windir: "E:/Windows" }).file === "E:\\Windows\\System32\\taskkill.exe", "第十四轮 P2-03：taskkillCommand 接受盘符正斜杠绝对路径");
      for (const [label, badEnv] of [
        ["UNC 路径", { SystemRoot: "\\\\evil\\share" }],
        ["相对路径", { SystemRoot: ".\\evil" }],
        ["盘符相对路径", { SystemRoot: "C:Windows" }],
        ["含 .. 遍历", { SystemRoot: "C:\\Windows\\..\\evil" }],
        ["含 NUL 字节", { SystemRoot: "C:\\Windows\0evil" }],
        ["含换行", { SystemRoot: "C:\\Windows\nevil" }],
        ["空引号", { SystemRoot: '""' }],
        ["非字符串", { SystemRoot: 123 }],
      ]) {
        const res = mod.taskkillCommand(10, badEnv);
        ok(res.file === "C:\\Windows\\System32\\taskkill.exe", "第十四轮 P2-03：taskkillCommand 拒绝非法 SystemRoot (" + label + ") 并回退 C:\\Windows", res.file);
      }
      ok(mod.taskkillCommand(10, { SystemRoot: "\\\\evil\\share", windir: "D:\\Win" }).file === "D:\\Win\\System32\\taskkill.exe", "第十四轮 P2-03：非法 SystemRoot 跳过并回退至合法 windir");

      // P0-01 (mocked \\?\ 前缀)：realpathSync.native 返回 \\?\C:\... 时仍命中工作区内敏感路径
      {
        const origNative = fs.realpathSync.native;
        const mockWs = "C:\\MockUsers\\R14-LONG-WORKSPACE-NAME";
        const mockShortRe = /^C:\\MockUsers\\R14-LO~1(?:\\(.*))?$/i;
        const mockLongRe = /^C:\\MockUsers\\R14-LONG-WORKSPACE-NAME(?:\\(.*))?$/i;
        try {
          fs.realpathSync.native = (p) => {
            const s = String(p);
            const m1 = mockShortRe.exec(s);
            if (m1) return "\\\\?\\" + mockWs + (m1[1] ? "\\" + m1[1] : "");
            const m2 = mockLongRe.exec(s);
            if (m2) return "\\\\?\\" + mockWs + (m2[1] ? "\\" + m2[1] : "");
            return origNative(p);
          };
          const mCtx = { cwd: mockWs, workspace: mockWs, platform: "win32", tmpdir: "C:\\MockTemp", followLinks: true };
          const cmd = "echo pwn > ../R14-LO~1/.git/hooks/pre-commit";
          const cls = mod.classifyCommand(cmd, mCtx);
          const sb = mod.sandboxAskReasons(cmd, mCtx);
          ok(
            mod.isOutsideWorkspace("../R14-LO~1/.git/hooks/pre-commit", mCtx) === true &&
            !cls.cacheable && cls.execHits.length > 0 && sb.length > 0,
            "第十四轮 P0-01（mock \\\\?\\ 前缀）：8.3 短路径经 realpathSync.native 返回 \\\\?\\ 时仍触发 execWriteTarget 与 Route A 审批",
            JSON.stringify({ execHits: cls.execHits, sb }),
          );
        } finally {
          fs.realpathSync.native = origNative;
        }
      }
    }
  }
}

if (failed > 0) {
  console.log("unit 自检：" + failed + " 项失败");
  process.exit(1);
}
console.log("unit 自检：全部通过");
