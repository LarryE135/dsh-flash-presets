#!/usr/bin/env node
// 本地「与 CI 同源」的全量校验入口（npm run verify:full）。
// 背景：0.3.2 两次「本地绿、CI 红」——npm run verify 只是 CI 的第一步，
// lint-presets（版本真源）与 selftest.sh（README 必须有当前版本小节等断言）都在 verify 之外。
// 本脚本按 .github/workflows/verify.yml 的 ubuntu 分支顺序串起所有**不依赖 Windows/macOS、
// 不依赖安装 DSH** 的步骤；矩阵/装 DSH/Windows-cli 那几步本地跑不了，不在此列（见文末说明）。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { quoteWin } from "./lib/run-dsh.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IS_WIN = process.platform === "win32";
const NPM_BIN = IS_WIN ? "npm.cmd" : "npm";
// Windows 上优先选用 Git Bash（避免命中有路径语义差异的 System32/bash.exe WSL 包装器）
const BASH_BIN = (() => {
  if (!IS_WIN) return spawnSync("bash", ["-c", "true"], { cwd: REPO }).status === 0 ? "bash" : null;
  for (const cand of ["C:\\Program Files\\Git\\bin\\bash.exe", "C:\\Program Files (x86)\\Git\\bin\\bash.exe"]) {
    if (existsSync(cand) && spawnSync(cand, ["-c", "true"], { cwd: REPO, windowsHide: true }).status === 0) return cand;
  }
  const probe = spawnSync("bash", ["-c", "uname -s"], { cwd: REPO, encoding: "utf8", windowsHide: true });
  if (probe.status === 0 && /MINGW|MSYS|CYGWIN/i.test(probe.stdout || "")) return "bash";
  return null;
})();
const hasBash = BASH_BIN !== null;
const results = [];

const run = (label, cmd, args, env) => {
  process.stdout.write("\n\u001b[36m▶ " + label + "\u001b[0m\n");
  const isWinBatch = IS_WIN && /\.(cmd|bat)$/i.test(cmd);
  const childEnv = { ...process.env };
  if (env) {
    for (const [key, val] of Object.entries(env)) {
      if (IS_WIN) {
        const upper = key.toUpperCase();
        for (const existing of Object.keys(childEnv)) {
          if (existing.toUpperCase() === upper) delete childEnv[existing];
        }
      }
      if (val === undefined) delete childEnv[key];
      else childEnv[key] = val;
    }
  }
  const opts = {
    cwd: REPO,
    stdio: "inherit",
    windowsHide: true,
    env: childEnv,
  };
  const r = isWinBatch
    ? spawnSync([quoteWin(cmd), ...args.map(quoteWin)].join(" "), { ...opts, shell: true })
    : spawnSync(cmd, args, opts);
  const ok = r.status === 0;
  results.push({ label, ok });
  return ok;
};

// 1) 权威闸门（17 个检查串联：sync-lib / sync-fl-bash / compose-bundle-patch / verify-fl-bash-release --offline / 核心行 / 会话兼容 / 升级回归 / YAML / 结构 / 文本审计 / 基准防泄漏 / 版本 / 兼容闸门 / 办公基准校验 / bash3.2 / ps1 / checksums）
run("npm run verify", NPM_BIN, ["run", "verify"], { DSH_PROFILE: "web" });

// 1b) fl-bash 单元测试、安全对抗与沙箱回归（与 CI 对齐）
run("fl-bash 单元测试（unit.mjs）", "node", ["plugins/flash-sh/test/unit.mjs"]);
run("fl-bash 安全对抗回归（adversarial.mjs）", "node", ["plugins/flash-sh/test/adversarial.mjs"]);
run("fl-bash 沙箱策略回归（sandbox.mjs）", "node", ["plugins/flash-sh/test/sandbox.mjs"]);
run("fl-bash 待命沙箱池（sandbox-standby.mjs）", "node", ["plugins/flash-sh/test/sandbox-standby.mjs"]);
run("fl-bash 输出编码与退出排空（output-exit.mjs）", "node", ["plugins/flash-sh/test/output-exit.mjs"]);
run("fl-bash 生命周期、注册交接与配额", "node", ["plugins/flash-sh/test/audit-shell.mjs"]);
if (IS_WIN && process.arch === "x64") {
  run("fl-bash Windows 自检与配置覆盖", "node", ["plugins/flash-sh/test/check-flash-sh.mjs"]);
  run("fl-bash 随包引擎字节与路径回归", "node", ["plugins/flash-sh/test/engine-regress.mjs", "vendor/win32-x64/flash-sh.exe"]);
}

// 1c) first-call 基准脚本与协议单测（与 CI 对齐；通过 readdirSync 展开，兼容 Windows 无 shell 通配）
const firstCallDir = join(REPO, "benchmarks", "first-call");
const firstCallTests = [
  "benchmarks/first-call/test.mjs",
  ...readdirSync(firstCallDir)
    .filter((f) => f.endsWith(".test.mjs"))
    .sort()
    .map((f) => "benchmarks/first-call/" + f),
];
run("first-call 基准脚本与协议单测", "node", ["--test", ...firstCallTests]);

// 2) 别名表 × 合成配置
run("别名表 × 合成配置", "node", ["tools/probe/alias-vs-config.mjs", "--composed"]);

// 3) 发布面卫生 + 基准复核清单
run("发布面卫生", "node", ["scripts/verify-release-hygiene.mjs"]);
run("基准复核清单", "node", ["scripts/bench-release-checklist.mjs"]);

// 4) 全新 DSH_HOME 装一遍，再跑结构/跨平台校验（CI 用 RUNNER_TEMP）
const home = mkdtempSync(join(tmpdir(), "dsh-verify-"));
try {
  if (hasBash) {
    // 复刻 CI 的「Prepare a DSH home (0.1.7 layout)」：没有 profiles/web/cordis.patch.yml 时，
    // install.sh 会走 legacy 目录分支并直接拒绝（exit 3），后面的结构校验也无从谈起。
    // 显式固定 DSH_PROFILE=web，防止从桌面宿主继承 DSH_PROFILE=desktop 导致 verify-presets 读错 profile。
    mkdirSync(join(home, "profiles", "web"), { recursive: true });
    writeFileSync(join(home, "profiles", "web", "cordis.patch.yml"), "# verify:full profile patch\n[]\n");
    run("安装（bash，全新 DSH_HOME）", BASH_BIN, ["scripts/install.sh", "--profile", "web"], { DSH_HOME: home, DSH_PROFILE: "web" });
    run("全新安装后结构校验", "node", ["scripts/verify-presets.mjs"], { DSH_HOME: home, DSH_PROFILE: "web" });
  } else {
    console.log("\n(跳过 bash 安装步骤：当前环境没有可用的 POSIX/Git Bash)");
    results.push({ label: "安装与结构校验（需要 bash）", ok: process.env.CI !== "true", skipped: true });
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}

// 5) 模拟宿主分阶段启动、超时与插件失败，无需安装 DSH。
run("宿主启动探针、历史兼容与办公基准校验", "node", ["--test", "tools/probe/host-boot-ready.test.mjs", "scripts/test-audit-guards.mjs"]);
run("面板设置与 JS 作业调用层", "node", ["--test", "scripts/test-panel-settings.mjs", "plugins/flash-sh/test/js-jobs.mjs"]);

// 6) 端到端自测（含「README 必须有当前版本小节」这类断言，CI 里挂在 Self-test 步）
// 显式清除父进程 DSH_HOME 并固定 DSH_PROFILE=web，确保与桌面宿主环境彻底隔离。
if (hasBash) {
  run("A/B 预检与批处理", "node", ["--test", "scripts/test-ab-run.mjs"], { AB_TEST_BASH: BASH_BIN });
  run("Self-test（bash 端到端）", BASH_BIN, ["scripts/selftest.sh"], { DSH_HOME: undefined, DSH_PROFILE: "web" });
  run("整体组合自测", BASH_BIN, ["scripts/selftest-integration.sh"], { DSH_HOME: undefined, DSH_PROFILE: "web" });
} else {
  console.log("\n(跳过 bash 自测：当前环境没有可用的 POSIX/Git Bash)");
  results.push({ label: "bash 端到端自测（需要 bash）", ok: process.env.CI !== "true", skipped: true });
}

const failed = results.filter((r) => !r.ok);
const skipped = results.filter((r) => r.skipped);
console.log("\n" + "=".repeat(64));
for (const r of results) console.log("  " + (r.skipped ? (r.ok ? "-" : "\u2717") : (r.ok ? "\u2713" : "\u2717")) + " " + r.label + (r.skipped ? "（已跳过）" : ""));
console.log("=".repeat(64));
if (failed.length) {
  console.error("✖ verify:full 失败：" + failed.length + " / " + results.length + " 步未通过");
  console.error("  未通过：" + failed.map((r) => r.label).join("、"));
  process.exit(1);
}
if (skipped.length) {
  console.log("⚠ verify:full 可执行步骤通过（" + (results.length - skipped.length) + " 通过，" + skipped.length + " 项因缺 bash 跳过）。");
} else {
  console.log("✓ verify:full 全部通过（" + results.length + " 步）。");
}
console.log("  未覆盖：Windows/macOS 专属步骤、plugin-tests、dsh-real、fl-bash-sandbox、integration");
console.log("  —— 这些只在 CI 跑，改动涉及它们时请看 Actions 结果。");
