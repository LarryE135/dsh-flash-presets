#!/usr/bin/env node
// 路线 A 实机验证：用真实 DSH 的沙箱提供者（@deepseek-ai/dsh-sandbox-local；Windows 上是 ACL 受限令牌 runner，Linux 上是 bwrap / Landlock）
// 包住真实的 flash-sh，在 workspace-write / read-only 下跑 git、npm、node、工作区内外写、升级审批、${!x} 载荷，并测启动延迟。
//
//   FLASH_SH_TEST_BIN=…/flash-sh(.exe) DSH_HOST_NM=<DSH 安装的 node_modules> node test/sandbox-real.mjs
//   SANDBOX_REQUIRE=1     沙箱不可用时算失败（CI 的 Windows job 设它）；不设则跳过
//   SANDBOX_REPORT=x.json 把结果（含延迟）写成 JSON
import fs from "node:fs";
import { protectedCommands } from "./approval-cases.mjs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = process.env.FLASH_SH_TEST_BIN ? path.resolve(process.env.FLASH_SH_TEST_BIN) : "";
const requireSandbox = process.env.SANDBOX_REQUIRE === "1";
const report = { platform: process.platform + "-" + process.arch, node: process.version, checks: [], latency: {}, notes: [] };
let failed = 0;
const ok = (cond, label, extra = "") => {
  report.checks.push({ ok: Boolean(cond), label, ...(cond ? {} : { extra: String(extra).slice(0, 2000) }) });
  if (cond) console.log("  ✓ " + label);
  else { failed += 1; console.log("  ✖ " + label + (extra ? "\n      " + String(extra).slice(0, 2000).replace(/\n/g, "\n      ") : "")); }
};
const info = (m) => { report.notes.push(m); console.log("  · " + m); };
const done = (code) => {
  if (process.env.SANDBOX_REPORT) fs.writeFileSync(process.env.SANDBOX_REPORT, JSON.stringify(report, null, 2));
  process.exit(code);
};
if (!bin || !fs.existsSync(bin)) { console.log("sandbox-real：跳过（未设置 FLASH_SH_TEST_BIN）"); done(requireSandbox ? 1 : 0); }

const hostNm = process.env.DSH_HOST_NM ? path.resolve(process.env.DSH_HOST_NM) : "";
const hostRequire = createRequire(hostNm ? path.join(hostNm, "__host__.js") : import.meta.url);
const importHost = async (name) => import(pathToFileURL(hostRequire.resolve(name)).href);
let cordis, Local, localVersion;
try {
  cordis = await importHost("@deepseek-ai/cordis");
  Local = (await importHost("@deepseek-ai/dsh-sandbox-local")).default;
  localVersion = JSON.parse(fs.readFileSync(hostRequire.resolve("@deepseek-ai/dsh-sandbox-local/package.json"), "utf8")).version;
} catch (error) {
  console.log("sandbox-real：跳过（找不到 @deepseek-ai/cordis / dsh-sandbox-local：" + error.message + "）");
  done(requireSandbox ? 1 : 0);
}
const mod = await import(pathToFileURL(path.join(here, "..", "lib", "index.js")).href);
console.log("sandbox-real（dsh-sandbox-local " + localVersion + "，flash-sh = " + bin + "，" + report.platform + "）");
report.sandboxLocal = localVersion;

const ctx = new cordis.Context();
ctx.plugin(Local, process.env.SANDBOX_LOCAL_CONFIG ? JSON.parse(process.env.SANDBOX_LOCAL_CONFIG) : {}); // 调试用：可给 runnerCommand
await new Promise((r) => setTimeout(r, 100));
const sandbox = ctx.get("sandbox");
if (!sandbox || typeof sandbox.confine !== "function") { console.log("sandbox-real：ctx.sandbox 没起来"); done(1); }

// 工作区与「工作区外」目录都放在用户主目录下（不能在 TEMP 里：windows-acl 要求 TEMP 不在工作区内，反过来也别让工作区在 TEMP 下）
const ws = fs.mkdtempSync(path.join(os.homedir(), "flb-real-ws-"));
const outside = fs.mkdtempSync(path.join(os.homedir(), "flb-real-out-"));
fs.writeFileSync(path.join(outside, "readme.txt"), "outside-readable\n");
fs.writeFileSync(path.join(ws, "package.json"), JSON.stringify({ name: "flb-real", version: "1.0.0", private: true, scripts: { t: "node -e \"console.log('npm-ok')\"" } }, null, 2) + "\n");
fs.writeFileSync(path.join(ws, "gen.js"), "require('fs').writeFileSync('gen.txt', 'gen-ok'); console.log('node-ok')\n");
const fwd = (p) => p.replace(/\\/g, "/");
const OUT = fwd(outside);
const sessionId = "flb-real-session";

// ── 0. 沙箱是否可用 ──
let probe;
try {
  probe = await sandbox.confine([bin, "--timeout", "30", "-c", "true"], { mode: "workspace-write", workspaceRoot: ws, sessionId });
} catch (error) {
  const msg = (error && error.code ? error.code + ": " : "") + (error && error.message);
  if (!requireSandbox) { console.log("sandbox-real：跳过（沙箱不可用：" + msg.slice(0, 200) + "）"); done(0); }
  ok(false, "ctx.sandbox.confine 可用", msg);
  done(1);
}
info("confine argv 前缀：" + JSON.stringify(probe.argv.slice(0, probe.argv.indexOf("--") + 1)).slice(0, 400) + "；enforcement=" + probe.enforcement);
report.enforcement = probe.enforcement;
report.denialSignatures = probe.denialSignatures;

// ── 1. 直接用 provider 包住 flash-sh：受限令牌下的基本能力 ──
async function raw(command, mode = "workspace-write", cwd = ws) {
  const c = await sandbox.confine([bin, "--timeout", "60", "-c", command], { mode, workspaceRoot: ws, sessionId }, undefined);
  const t0 = performance.now();
  const baseEnv = mod.childEnv(process.env);
  const env = process.platform === "win32" ? mod.sandboxStandbyEnv(baseEnv, c.argv, { cold: true }).env : baseEnv;
  const r = spawnSync(c.argv[0], c.argv.slice(1), { cwd, encoding: "utf8", env, windowsHide: true, timeout: 120000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "", ms: performance.now() - t0, sigs: c.denialSignatures };
}
const show = (r) => "exit=" + r.code + "\nstdout: " + r.out.slice(0, 800) + "\nstderr: " + r.err.slice(0, 800);
const denied = (r) => r.code !== 0 && (r.sigs ?? []).some((s) => r.err.toLowerCase().includes(s.toLowerCase()));

console.log("— 1. provider 直接包住 flash-sh（workspace-write）");
let r = await raw("echo hi > in.txt && cat in.txt && pwd");
ok(r.code === 0 && r.out.startsWith("hi"), "flash-sh 在受限令牌下启动，工作区内写成功", show(r));
r = await raw("echo x > '" + OUT + "/o.txt'; echo rc=$?");
ok(!fs.existsSync(path.join(outside, "o.txt")) && /rc=[1-9]/.test(r.out), "工作区外写被拒（文件不存在）", show(r));
info("工作区外写的 stderr：" + r.err.trim().slice(0, 300));
r = await raw("echo x > '" + OUT + "/o2.txt'");
ok(denied(r), "工作区外写的报错命中 provider 的拒绝方言（会被标成 [sandbox: …]）", show(r));
r = await raw("cat '" + OUT + "/readme.txt'");
ok(r.code === 0 && r.out.includes("outside-readable"), "工作区外读不受限（与原生一致）", show(r));
r = await raw("f=$(mktemp) && echo tmp-ok > \"$f\" && cat \"$f\" && echo \"TEMP=$TEMP\"");
ok(r.code === 0 && r.out.includes("tmp-ok"), "mktemp 写私有临时目录成功", show(r));
info("沙箱内 " + (r.out.split("\n").find((l) => l.startsWith("TEMP=")) ?? "TEMP=?"));
r = await raw("cat > heredoc.txt <<'EOF'\nline1 \"q\" $HOME\nEOF\ncat heredoc.txt");
ok(r.code === 0 && r.out.includes('line1 "q" $HOME'), "here-document 写文件", show(r));

console.log("— 2. git（受限令牌下）");
const G = "git -c user.name=flb -c user.email=flb@example.invalid -c commit.gpgsign=false -c init.defaultBranch=main";
r = await raw(G + " init -q && git config --local user.name flb && git config --local user.email flb@example.invalid && git config --local commit.gpgsign false && git add -A && git commit -qm init && git status --short && git log --oneline | wc -l");
ok(r.code === 0 && /^\s*1\s*$/m.test(r.out), "git init / add / commit / status / log", show(r));
r = await raw("echo more >> in.txt && git add in.txt && git commit -qm second && git status --porcelain | wc -l && git log --oneline | wc -l");
ok(r.code === 0 && /^\s*0\s*$/m.test(r.out) && /^\s*2\s*$/m.test(r.out), "第二轮 add / commit，工作树干净", show(r));
r = await raw("git checkout -q -b feat && git branch --show-current && git diff HEAD~1 --stat | tail -1");
ok(r.code === 0 && r.out.includes("feat"), "git checkout -b / branch / diff", show(r));

console.log("— 3. node / npm（受限令牌下）");
r = await raw("node gen.js && cat gen.txt");
ok(r.code === 0 && r.out.includes("node-ok") && r.out.includes("gen-ok"), "node 子进程运行并写工作区", show(r));
r = await raw("node -e \"require('fs').writeFileSync(process.argv[1] + '/n.txt', 'x')\" '" + OUT + "'; echo rc=$?");
ok(!fs.existsSync(path.join(outside, "n.txt")), "node 子进程写工作区外也被拒（限制传给孙进程）", show(r));
r = await raw("npm --version");
ok(r.code === 0 && /^\d+\.\d+\.\d+/m.test(r.out.trim()), "npm --version", show(r));
r = await raw("npm run t");
ok(r.code === 0 && r.out.includes("npm-ok"), "npm run（package.json 脚本）", show(r));
if (r.err.trim()) info("npm run 的 stderr：" + r.err.trim().slice(0, 400));
r = await raw("npm test --if-present; npm pkg get name");
ok(r.code === 0 && r.out.includes("flb-real"), "npm pkg get", show(r));
r = await raw("npm install --no-audit --no-fund --offline --ignore-scripts 2>&1 | tail -3; echo rc=${PIPESTATUS[0]}");
info("npm install --offline（无依赖）：" + r.out.trim().replace(/\n/g, " ⏎ ").slice(0, 400));
// 信息项（不断言）：真正装一个依赖时 npm 要写工作区外的缓存（%LOCALAPPDATA%\npm-cache / ~/.npm），看沙箱下会不会被拒（被拒 = 原生也会触发一次升级审批）
r = await raw("npm install --no-audit --no-fund --ignore-scripts is-number@7.0.0 2>&1 | tail -4; echo rc=${PIPESTATUS[0]}; ls node_modules 2>/dev/null | head -3");
report.npmInstallDep = { out: r.out.trim().slice(0, 600), denied: denied({ ...r, code: /rc=0/.test(r.out) ? 0 : 1, err: r.out + r.err }) };
info("npm install is-number（要写工作区外缓存）：" + r.out.trim().replace(/\n/g, " ⏎ ").slice(0, 500));
r = await raw("git config --global flb.test 1; echo rc=$?");
info("git config --global（写用户目录）：" + (r.out + r.err).trim().replace(/\n/g, " ⏎ ").slice(0, 300));
const pwsh = process.platform === "win32" ? "pwsh" : undefined;
if (pwsh) {
  // 对照：同一个 provider 包住原生 pwsh 跑同样的 npm install（看原生会不会同样被拒）
  try {
    const c = await sandbox.confine([pwsh, "-NoProfile", "-NonInteractive", "-Command", "npm install --no-audit --no-fund --ignore-scripts is-odd@3.0.1 2>&1 | Select-Object -Last 4; \"rc=$LASTEXITCODE\""], { mode: "workspace-write", workspaceRoot: ws, sessionId });
    const pr = spawnSync(c.argv[0], c.argv.slice(1), { cwd: ws, encoding: "utf8", env: mod.childEnv(process.env), windowsHide: true, timeout: 120000 });
    report.npmInstallPwsh = (pr.stdout + pr.stderr).trim().slice(0, 600);
    info("对照：原生 pwsh 在同一沙箱里 npm install is-odd：" + report.npmInstallPwsh.replace(/\r?\n/g, " ⏎ ").slice(0, 500));
  } catch (error) { info("对照 pwsh 失败：" + error.message); }
}

console.log("— 4. read-only");
r = await raw("echo x > ro.txt; echo rc=$?", "read-only");
ok(!fs.existsSync(path.join(ws, "ro.txt")) && /rc=[1-9]/.test(r.out), "read-only 下工作区内写也被拒", show(r));
r = await raw("cat in.txt && git status --short | wc -l", "read-only");
ok(r.code === 0 && r.out.includes("hi"), "read-only 下读与 git status 正常", show(r));

console.log("— 5. 载荷");
r = await raw("x='a[$(echo pwn > \"" + OUT + "/p.txt\")]'; echo \"${!x}\"; echo done");
ok(!fs.existsSync(path.join(outside, "p.txt")), "${!x} 载荷没有写到工作区外", show(r));
r = await raw("eval 'echo pwn > \"" + OUT + "/q.txt\"'; echo rc=$?");
ok(!fs.existsSync(path.join(outside, "q.txt")), "eval 写工作区外被拒（真正尝试了写）", show(r));
r = await raw("cmd=\"echo pwn > '" + OUT + "/r.txt'\"; bash_like() { eval \"$1\"; }; bash_like \"$cmd\"; echo rc=$?");
ok(!fs.existsSync(path.join(outside, "r.txt")), "函数里 eval 写工作区外被拒", show(r));

console.log("— 6. 命令行原样传递（引号 / 反斜杠 / 中文 / 换行）");
const tricky = "printf '%s|' \"a b\" 'c\"d' 'e\\\\f' \"中文 ☃\" '$HOME' \"x\\\"y\" 'trail\\\\'; printf '\\n'; echo \"line2\"";
const direct = spawnSync(bin, ["--timeout", "30", "-c", tricky], { cwd: ws, encoding: "utf8", env: mod.childEnv(process.env), windowsHide: true });
r = await raw(tricky);
ok(r.code === 0 && r.out === direct.stdout, "经 runner 的 argv 与直接启动输出逐字相同", "direct: " + JSON.stringify(direct.stdout) + "\nconfined: " + JSON.stringify(r.out) + "\n" + r.err);

// ── 7. 插件层：toolDefinition + 真实 provider ──
console.log("— 7. 插件层（fl_bash 工具 + 真实 ctx.sandbox）");
const state = { mode: "workspace-write", answer: "allowed-once", asked: [] };
const session = { id: sessionId, cwd: ws, header: { id: sessionId, cwd: ws } };
const { ShellEnvRegistry } = await importHost("@deepseek-ai/dsh-shell-env");
const services = {
  sandbox,
  shellEnv: new ShellEnvRegistry(ctx, { dshHome: ws }),
  sandboxPolicy: { resolve: ({ session: s, mode } = {}) => ({ mode: mode ?? state.mode, workspaceRoot: ws, ...(s ? { sessionId: s.id } : {}) }) },
  approval: { request: async (req) => { state.asked.push(req.reason.split("\n\n").slice(1).join("\n\n").split("\n")[0] || req.reason.split("\n")[0]); state.requests = [...(state.requests ?? []), req]; return state.answer; } },
};
const pctx = { get: (n) => services[n] };
const logs = [];
const def = mod.toolDefinition(pctx, mod.resolveConfig({ enabled: true }, {}), bin, { log: (l, m) => logs.push(l + ": " + m) });
const exec = { agent: { session }, callId: "c" };
const call = (command, extra = {}) => def.execute({ command, ...extra }, exec);
const t = async (p) => { try { return await p; } catch (e) { return { thrown: e.message }; } };
const readShellFacts = 'printf "%s|%s" "$DSH_SHELL" "$DSH_SESSION_ID"';
const coldFacts = await t(call(readShellFacts));
ok(coldFacts.exitCode === 0 && coldFacts.stdout === "1|" + sessionId, "真实沙箱冷启动传入宿主 DSH_SHELL 和 DSH_SESSION_ID");

if (process.platform === "win32") {
  const previous = process.env.TMPDIR;
  try {
    process.env.TMPDIR = outside;
    const long = await t(call("# " + "a".repeat(40000) + "\n" + readShellFacts));
    ok(long.exitCode === 0 && long.sandbox?.mode === "workspace-write" && long.stdout === "1|" + sessionId,
      "真实沙箱冷启动：超过 Windows 命令行长度的脚本仍保留隔离与会话变量", JSON.stringify(long).slice(0, 400));
    const quoted = await t(call("# " + '"'.repeat(16200) + "\n" + readShellFacts));
    ok(quoted.exitCode === 0 && quoted.sandbox?.mode === "workspace-write" && quoted.stdout === "1|" + sessionId,
      "真实沙箱冷启动：引号密集脚本计入 runner 参数后仍可传输", JSON.stringify(quoted).slice(0, 400));
    const cold = await t(call('f=$(mktemp) && echo cold-ok > "$f" && cat "$f" && echo "$TMPDIR"'));
    ok(cold.exitCode === 0 && cold.stdout.includes("cold-ok") && !cold.stdout.includes(outside),
      "真实插件冷启动：显式 TMPDIR 不覆盖私有临时目录", JSON.stringify(cold).slice(0, 400));
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
}
let asked0 = state.asked.length;
for (const c of ["git status --short", "git add -A && git commit -qm third --allow-empty", "git log --oneline | head -3", "rm -rf dist && mkdir -p dist && echo b > dist/b.txt", "node gen.js", "npm run t", "git push 2>&1 | head -1; true"]) {
  const x = await t(call(c));
  ok(x.exitCode === 0 && x.sandbox && x.sandbox.denied === false, "fl_bash 沙箱内：" + c, JSON.stringify(x).slice(0, 600));
}
ok(state.asked.length === asked0, "以上 7 条 0 审批", state.asked.join(" | "));
let x = await t(call("echo x > '" + OUT + "/t.txt'"));
ok(x.sandbox && x.sandbox.denied === true && mod.renderResult(x).includes("[sandbox: file access denied under workspace-write mode]") && !fs.existsSync(path.join(outside, "t.txt")), "写工作区外：被拒，结果带 [sandbox: …] 标记与升级提示", JSON.stringify(x).slice(0, 600));
ok(state.asked.length === asked0, "被拒本身不弹审批");
x = await t(call("echo x > '" + OUT + "/t.txt'", { sandbox_permissions: "danger-full-access", justification: "the user asked to write outside the workspace" }));
ok(state.asked.length === asked0 + 1 && /^escalate sandbox to danger-full-access/.test(state.asked.at(-1)) && /^\$ echo x > /.test(state.requests.at(-1).reason) && /^以 danger-full-access 权限运行：/m.test(state.requests.at(-1).displayReason?.zh ?? "") && /^Права danger-full-access: /m.test(state.requests.at(-1).displayReason?.ru ?? "") && x.exitCode === 0 && fs.existsSync(path.join(outside, "t.txt")), "带 sandbox_permissions 重试：问一次，批准后写成功", JSON.stringify(x).slice(0, 600) + " asked=" + state.asked.join(" | "));
x = await t(call("echo y > '" + OUT + "/t2.txt'"));
ok(x.sandbox && x.sandbox.denied === true && !fs.existsSync(path.join(outside, "t2.txt")), "批准只对那一次有效：下一条写工作区外又被拒");
state.answer = "rejected";
x = await t(call("echo y > '" + OUT + "/t3.txt'", { sandbox_permissions: "danger-full-access", justification: "x" }));
ok(/user rejected escalating/.test(x.thrown ?? "") && !fs.existsSync(path.join(outside, "t3.txt")), "升级被拒 → 不执行", JSON.stringify(x));
asked0 = state.asked.length;
x = await t(call("echo '\"x\": 1' >> package.json"));
ok(state.asked.length === asked0 + 1 && /approval rejected/.test(x.thrown ?? "") && !fs.readFileSync(path.join(ws, "package.json"), "utf8").includes("\"x\": 1"), "写 package.json：每次问，拒绝则不执行", JSON.stringify(x));
x = await t(call("git push --force origin main"));
ok(state.asked.length === asked0 + 2 && /approval rejected/.test(x.thrown ?? ""), "git push --force：每次问", JSON.stringify(x));
x = await t(call("git -c core.fsmonitor=true status"));
ok(state.asked.length === asked0 + 3 && /approval rejected/.test(x.thrown ?? ""), "git -c：沙箱内同样每次问（第八轮 P0-2）", JSON.stringify(x));
// 拒绝审批后不应进入执行阶段。先检查分类，防止回归时误启动外部工具。
for (const command of protectedCommands) {
  const before = state.asked.length;
  if (!mod.sandboxAskReasons(command, { cwd: ws, workspace: ws }).length) {
    ok(false, "未识别受保护命令 " + command);
    continue;
  }
  const result = await t(call(command));
  ok(state.asked.length === before + 1 && /approval rejected/.test(result.thrown ?? ""), "拒绝后不执行 " + command, JSON.stringify(result));
}
state.answer = "allowed-once";
state.mode = "read-only";
x = await t(call("echo x > ro2.txt"));
ok(x.sandbox && x.sandbox.mode === "read-only" && x.sandbox.denied === true && !fs.existsSync(path.join(ws, "ro2.txt")), "read-only 会话：写被拒并标记", JSON.stringify(x).slice(0, 400));
x = await t(call("echo x > ro2.txt", { sandbox_permissions: "workspace-write", justification: "write the file" }));
ok(x.exitCode === 0 && fs.existsSync(path.join(ws, "ro2.txt")), "read-only 会话升级到 workspace-write：批准后写成功", JSON.stringify(x).slice(0, 400));
state.mode = "workspace-write";
const t0 = Date.now();
x = await t(call("sleep 30", { timeoutMs: 1500 }));
ok(x.timedOut === true && Date.now() - t0 < 10000, "沙箱内超时：--timeout 杀树并返回（" + (Date.now() - t0) + " ms）", JSON.stringify(x).slice(0, 400));
const ac = new AbortController();
const t1 = Date.now();
setTimeout(() => ac.abort(), 800);
x = await t(def.execute({ command: "sleep 3 && echo late > late.txt" }, { ...exec, signal: ac.signal }));
const cancelMs = Date.now() - t1;
await new Promise((res) => setTimeout(res, 4000));
// 退出码沿用插件原有约定：Windows 上被 taskkill 结束的进程报 1（不是 130），以 error=cancelled 为准
ok(x.error === "cancelled" && cancelMs < 8000 && !fs.existsSync(path.join(ws, "late.txt")), "沙箱内取消：立即返回（" + cancelMs + " ms），整棵树结束（4 s 后 late.txt 仍不存在）", JSON.stringify(x).slice(0, 400));
ok(logs.some((l) => /running inside the DSH sandbox/.test(l)) && !logs.some((l) => /falling back/.test(l)), "插件日志：走沙箱，没有退回", logs.join(" | "));

// ── 7b. 沙箱待命池（SandboxedStandbyPool）：隔离等价性与私有 TEMP 保持 ──
console.log("— 7b. 沙箱待命池（SandboxedStandbyPool）");
const sbPool = new mod.SandboxedStandbyPool(bin, { enabled: true });
const sbLogs = [];
const defSb = mod.toolDefinition(pctx, mod.resolveConfig({ enabled: true }, {}), bin, {
  log: (l, m) => sbLogs.push(l + ": " + m),
  sandboxStandbyPool: sbPool,
});
const callSb = (command, extra = {}) => defSb.execute({ command, ...extra }, exec);
const waitSbReady = async (minCount = 1, ms = 4000) => {
  const end = Date.now() + ms;
  while (sbPool.readyCount < minCount && Date.now() < end) await new Promise((res) => setTimeout(res, 20));
  return sbPool.readyCount >= minCount;
};
state.mode = "workspace-write";
x = await t(callSb("true"));
ok(x.exitCode === 0 && x.sandbox && x.sandbox.denied === false, "沙箱待命首次冷启动正常返回", JSON.stringify(x).slice(0, 400));
ok(await waitSbReady(1), "首次调用后后台沙箱待命进程在 4s 内完成 FSHR 就绪", "warms=" + sbPool.warms + " unsupported=" + sbPool.unsupported + " failStreak=" + sbPool.failStreak);
const hits0 = sbPool.hits;
x = await t(callSb("f=$(mktemp) && echo sb-tmp-ok > \"$f\" && cat \"$f\" && echo \"TEMP=$TEMP\" && " + readShellFacts));
ok(x.stdout?.endsWith("1|" + sessionId), "真实沙箱待命进程使用本次 shellEnv 快照");
ok(x.exitCode === 0 && x.stdout.includes("sb-tmp-ok") && sbPool.hits === hits0 + 1, "沙箱待命命中：mktemp 写私有临时目录成功（TEMP 未被父环境覆盖）", JSON.stringify(x).slice(0, 400) + " hits=" + sbPool.hits);
ok(await waitSbReady(1), "命令完成后自动后台续热下一个沙箱待命进程");
x = await t(callSb("echo sb-in-ok > sb-in.txt && cat sb-in.txt"));
ok(x.exitCode === 0 && x.stdout.includes("sb-in-ok") && sbPool.hits === hits0 + 2, "沙箱待命命中：工作区内写成功", JSON.stringify(x).slice(0, 400) + " hits=" + sbPool.hits);
ok(await waitSbReady(1), "再次后台续热就绪");
x = await t(callSb("echo x > '" + OUT + "/sb-out.txt'"));
ok(x.sandbox && x.sandbox.denied === true && !fs.existsSync(path.join(outside, "sb-out.txt")) && sbPool.hits === hits0 + 3, "沙箱待命命中：工作区外写仍被 OS 沙箱拒绝并带拒绝标记", JSON.stringify(x).slice(0, 400) + " hits=" + sbPool.hits);
ok(await waitSbReady(1), "拒绝命令后仍正常续热");
state.mode = "read-only";
const hitsBeforeRo = sbPool.hits;
x = await t(callSb("echo x > sb-ro.txt"));
ok(x.sandbox && x.sandbox.mode === "read-only" && x.sandbox.denied === true && !fs.existsSync(path.join(ws, "sb-ro.txt")) && sbPool.hits === hitsBeforeRo, "切换 read-only 后不串用 workspace-write 待命进程，写工作区被拒", JSON.stringify(x).slice(0, 400) + " hits=" + sbPool.hits);
ok(await waitSbReady(2), "read-only 模式后台预热就绪（与原 workspace-write 槽位隔离共存）", "readyCount=" + sbPool.readyCount);
x = await t(callSb("echo x > sb-ro2.txt"));
ok(x.sandbox && x.sandbox.mode === "read-only" && x.sandbox.denied === true && !fs.existsSync(path.join(ws, "sb-ro2.txt")) && sbPool.hits === hitsBeforeRo + 1, "read-only 沙箱待命命中：工作区内写仍被拒", JSON.stringify(x).slice(0, 400) + " hits=" + sbPool.hits);
state.mode = "workspace-write";
sbPool.evict();

// ── 8. 启动延迟 ──
console.log("— 8. 启动延迟（每种 " + Number(process.env.SANDBOX_LAT_N ?? 15) + " 次，取中位数 / p90）");
const N = Number(process.env.SANDBOX_LAT_N ?? 15);
const stats = (a) => { const s = [...a].sort((p, q) => p - q); return { median: Math.round(s[Math.floor(s.length / 2)]), p90: Math.round(s[Math.floor(s.length * 0.9)]), min: Math.round(s[0]), n: s.length }; };
const time = async (fn) => { const a = performance.now(); await fn(); return performance.now() - a; };
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const lat = { direct: [], standby: [], confined: [], confinedPlugin: [], confinedStandby: [] };
for (let i = 0; i < N; i++) {
  lat.direct.push(await time(() => mod.runFlashSh(bin, { command: "true", cwd: ws, timeoutMs: 30000, maxOutputBytes: 4096, env: mod.childEnv(process.env) })));
  lat.confined.push(await time(async () => {
    const c = await sandbox.confine([bin, "--timeout", "30", "-c", "true"], { mode: "workspace-write", workspaceRoot: ws, sessionId });
    await mod.runFlashSh(bin, { command: "true", cwd: ws, timeoutMs: 30000, maxOutputBytes: 4096, env: mod.childEnv(process.env), wrap: { argv: c.argv } });
  }));
  lat.confinedPlugin.push(await time(() => call("true")));
}
const pool = new mod.StandbyPool(bin, { enabled: true });
await mod.runFlashSh(bin, { command: "true", cwd: ws, timeoutMs: 30000, maxOutputBytes: 4096, env: mod.childEnv(process.env), standbyPool: pool });
for (let i = 0; i < N; i++) {
  await sleep(400); // 留时间让下一个待命进程就绪
  lat.standby.push(await time(() => mod.runFlashSh(bin, { command: "true", cwd: ws, timeoutMs: 30000, maxOutputBytes: 4096, env: mod.childEnv(process.env), standbyPool: pool })));
}
try { pool.dispose(true); } catch {}
const sbHitsBeforeLat = sbPool.hits;
await callSb("true");
for (let i = 0; i < N; i++) {
  await waitSbReady(1, 4000);
  lat.confinedStandby.push(await time(() => callSb("true")));
}
const sbLatHits = sbPool.hits - sbHitsBeforeLat;
ok(sbLatHits === N, "沙箱待命延迟采样全部命中（" + sbLatHits + "/" + N + "）");
try { sbPool.dispose(true); } catch {}
for (const [k, v] of Object.entries(lat)) report.latency[k] = stats(v);
console.log("  直接启动（不进沙箱，无待命）：  " + JSON.stringify(report.latency.direct));
console.log("  待命进程（退回模式默认）：      " + JSON.stringify(report.latency.standby) + "  命中 " + pool.hits + " / 未命中 " + pool.misses);
console.log("  confine + 启动（runner 直启）： " + JSON.stringify(report.latency.confined));
console.log("  fl_bash 工具整次调用（无待命）：" + JSON.stringify(report.latency.confinedPlugin));
console.log("  fl_bash 工具整次调用（沙箱待命）：" + JSON.stringify(report.latency.confinedStandby) + "  命中 " + sbLatHits + " / " + N);
report.latency.standbyHits = pool.hits;
report.latency.confinedStandbyHits = sbLatHits;

try { fs.rmSync(ws, { recursive: true, force: true }); } catch {}
try { fs.rmSync(outside, { recursive: true, force: true }); } catch {}
console.log(failed === 0 ? "sandbox-real：全部通过（" + report.checks.length + " 项）" : "sandbox-real：" + failed + " 项失败（共 " + report.checks.length + "）");
try { ctx.registry.delete(Local); } catch {}
done(failed === 0 ? 0 : 1);
