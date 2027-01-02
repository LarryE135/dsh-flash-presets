#!/usr/bin/env node
// 版本号一致性：以 package.json 与 plugins/plan-mode-ui/package.json 为唯一真源，
// 断言仓库里所有「对外可见版本」都与真源一致（README 版本行、marketplace、lock、版本表、dist 文件名）。
// 加进 npm run verify 后，任何一处漂移都会让校验变红。
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { dshBadge, dshBadgeUrl, readmeFiles, readmeVersionPrefixes } from "./readme-locales.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];
const read = (p) => readFileSync(join(REPO, p), "utf8");
const json = (p) => JSON.parse(read(p));

const pkg = json("package.json");
const base = pkg.version;
const pub = pkg.publishedVersion;
const plugin = json("plugins/plan-mode-ui/package.json").version;
const flBashVer = existsSync(join(REPO, "plugins/flash-sh/package.json")) ? json("plugins/flash-sh/package.json").version : null;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const check = (ok, label, detail) => {
  if (ok) console.log("  ✓ " + label);
  else problems.push(label + (detail ? "：" + detail : ""));
};

if (!SEMVER.test(base)) problems.push("package.json 的 version 不是合法语义版本：" + base);
if (!SEMVER.test(plugin)) problems.push("插件 package.json 的 version 不是合法语义版本：" + plugin);
if (flBashVer !== null) {
  check(SEMVER.test(flBashVer), "plugins/flash-sh/package.json 的 version 为合法语义版本（" + flBashVer + "）", flBashVer);
  const flCheck = read("plugins/flash-sh/scripts/check-flash-sh.ps1");
  check(flCheck.includes("fl-bash " + flBashVer), "check-flash-sh.ps1 引用 fl-bash 版本 = " + flBashVer);
}
console.log("  真源：主包 " + base + "（publishedVersion " + pub + "）· 插件 " + plugin + (flBashVer ? " · fl-bash " + flBashVer : ""));

// DSH 只设最低版本。组件、市场和 lock 不得另加上限或使用不同下限。
const dshRange = pkg.engines?.dsh;
check(typeof dshRange === "string" && dshRange.startsWith(">=") && SEMVER.test(dshRange.slice(2)), "主包只声明 DSH 最低版本", dshRange);
const checkRange = (field, value) => check(value === dshRange, field + " = " + dshRange, value);
const checkPeers = (file, manifest) => {
  for (const name of ["@deepseek-ai/dsh-llm", "@deepseek-ai/dsh-tools", "@deepseek-ai/dsh-tool-registry-ptc"]) {
    checkRange(file + " peer " + name, manifest.peerDependencies?.[name]);
  }
};
checkPeers("package.json", pkg);
const verifyWorkflow = read(".github/workflows/verify.yml");
const ciPins = [...verifyWorkflow.matchAll(/^  DSH_VERSION: '([^']+)'$/gm)];
check(ciPins.length === 1 && ">=" + ciPins[0][1] === dshRange, "CI 固定验证 DSH 声明下限 " + dshRange);
checkRange("计划模式 peer dsh-llm", json("plugins/plan-mode-ui/package.json").peerDependencies?.["@deepseek-ai/dsh-llm"]);
for (const dir of ["plan-mode-ui", "flash-sh"]) {
  const file = "plugins/" + dir + "/package.json";
  checkRange(file + " engines.dsh", json(file).engines?.dsh);
}

// ① lock 文件
if (existsSync(join(REPO, "package-lock.json"))) {
  const lock = json("package-lock.json");
  check(lock.version === base, "package-lock.json 顶层 version = " + base, lock.version);
  const rootPkg = (lock.packages && lock.packages[""]) || {};
  checkRange("package-lock.json engines.dsh", rootPkg.engines?.dsh);
  checkPeers("package-lock.json", rootPkg);
  check(rootPkg.version === base, "package-lock.json 根包 version = " + base, rootPkg.version);
}

// ② marketplace
const mp = json("marketplace/plugin.json");
checkRange("marketplace/plugin.json compatibility.dsh", mp.compatibility?.dsh);
check(mp.version === base, "marketplace/plugin.json version = " + base, mp.version);

// ③ 三语 README 必须随包发布、互相链接，且同时标明主包与插件版本。
for (const file of readmeFiles) {
  const body = existsSync(join(REPO, file)) ? read(file) : "";
  const prefix = "<p><sub>" + readmeVersionPrefixes[file];
  const line = body.split("\n").find((l) => l.startsWith(prefix)) || "";
  check(body.length > 0 && pkg.files.includes(file), file + " 存在且列入 package.json files");
  check(line.startsWith(prefix + base + " ·"), file + " 顶部版本 = " + base, line);
  check(line.includes(" " + plugin + " ·"), file + " 版本行含插件版本 " + plugin, line);
  check(line.includes("DSH " + dshRange.replace(">", "&gt;") + "</sub>"), file + " 标明 DSH 下限 " + dshRange, line);
  const badges = body.match(dshBadge) ?? [];
  check(badges.length === 1 && badges[0] === dshBadgeUrl(dshRange), file + " DSH 徽章 = " + dshRange, badges.join(", "));
  const missing = readmeFiles.filter((other) => other !== file && !body.includes('href="' + other + '"'));
  check(!missing.length, file + " 包含其他语言的入口", missing.join(", "));
}

// ④ 版本与兼容性表：必须有一行以当前版本开头，且标注为当前版本
const vtable = read("docs/版本与兼容性.md").split("\n").filter((l) => l.startsWith("| "));
const curRow = vtable.find((l) => l.split("|")[1] !== undefined && l.split("|")[1].trim() === base);
check(Boolean(curRow), "docs/版本与兼容性.md 有 " + base + " 这一行");
check(Boolean(curRow) && curRow.includes("当前版本"), "docs/版本与兼容性.md 的 " + base + " 行标注「当前版本」");
const staleCurrent = vtable.filter((l) => l.includes("当前版本") && l.split("|")[1] !== undefined && l.split("|")[1].trim() !== base);
check(staleCurrent.length === 0, "只有当前版本那一行标注「当前版本」", "多出 " + staleCurrent.length + " 行");

// ⑤ 插件兼容性文档里的写死版本（若有）必须等于插件真源
const compat = read("plugins/plan-mode-ui/兼容性-rc5.md");
const mentions = [...compat.matchAll(/dsh-plan-mode-ui\s*(\d+\.\d+\.\d+)/g)].map((m) => m[1]);
const wrong = mentions.filter((v) => v !== plugin);
check(wrong.length === 0, "兼容性-rc5.md 引用的插件版本 = " + plugin, "出现旧版本 " + wrong.join(", "));

// ⑥ dist 里的附件文件名：两类附件各有各的版本口径，别互相要求。
//    - 组合包附件（主版本 Release 的那个）按 tag 命名：dsh-flash-presets-v0.2.6.zip
//    - 插件附件（若要单独发）按插件版本命名：dsh-plan-mode-ui-1.0.0.zip
if (existsSync(join(REPO, "dist"))) {
  const zips = readdirSync(join(REPO, "dist")).filter((f) => f.endsWith(".zip"));
  const expectBundle = "dsh-flash-presets-v" + base + ".zip";
  const expectPlugin = "dsh-plan-mode-ui-" + plugin + ".zip";
  // 只拦「名字里带着当前版本、却又不完全对」的附件。上一版留下的 zip 是历史附件：
  // 旧写法会把它们一起判红，于是 npm 的 prepublishOnly 被自家 dist/ 卡死（本轮 P2）。
  // 正式版号也会出现在同一版本的预览包名中。只豁免版本表中有记录且命名准确的历史附件。
  const historicalBundles = new Set(vtable.map((row) => row.split("|")[1].trim())
    .filter((version) => SEMVER.test(version) && version !== base)
    .map((version) => "dsh-flash-presets-v" + version + ".zip"));
  const nearBundle = zips.filter((f) => f.startsWith("dsh-flash-presets-") && f.includes(base)
    && f !== expectBundle && !historicalBundles.has(f));
  const nearPlugin = zips.filter((f) => f.startsWith("dsh-plan-mode-ui-") && f.includes(plugin) && f !== expectPlugin);
  check(nearBundle.length === 0, "dist/ 组合包附件名必须是 " + expectBundle, nearBundle.join(", "));
  check(nearPlugin.length === 0, "dist/ 插件附件名必须是 " + expectPlugin, nearPlugin.join(", "));
  const stale = zips.filter((f) =>
    (f.startsWith("dsh-flash-presets-") && f !== expectBundle)
    || (f.startsWith("dsh-plan-mode-ui-") && f !== expectPlugin));
  if (stale.length > 0) console.log("  · dist/ 里的历史附件（不参与本次发版）：" + stale.join(", "));
}

// ⑦ 安装器 / marketplace / README 版本引用一致性校验（npm / .tgz / git tag / clone -b / 裸 #vX.Y.Z，支持预发布后缀）
const tagSources = ["scripts/install.sh", "scripts/install.ps1", "marketplace/plugin.json", ...readmeFiles];
const npmOk = new Set([base, pub].filter(Boolean));
for (const f of tagSources) {
  if (!existsSync(join(REPO, f))) continue;
  const text = read(f);
  const npmRefs = [...text.matchAll(/dsh-flash-presets@(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)].map((m) => m[1]);
  const tgzRefs = [...text.matchAll(/dsh-flash-presets-(\d[\dA-Za-z.-]*)\.tgz\b/g)].map((m) => m[1]);
  const gitRefs = [...text.matchAll(/dsh-flash-presets#v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)].map((m) => m[1]);
  // 离线安装入口（git clone --depth 1 -b vX.Y.Z）同样把用户钉在某个 tag 上：
  // 本轮审计发现 README 写着 0.3.2、clone 却还在拉 v0.3.0，而下面的闸门看不见这种写法。
  const cloneRefs = [...text.matchAll(/-b v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)].map((m) => m[1]);
  const badNpm = [...new Set(npmRefs.filter((v) => !npmOk.has(v)))];
  const badTgz = [...new Set(tgzRefs.filter((v) => !npmOk.has(v)))];
  const gitOk = new Set([base, pub].filter(Boolean));
  const badGit = [...new Set(gitRefs.filter((v) => !gitOk.has(v)))];
  check(badNpm.length === 0, f + " 的 npm 引用 ∈ {" + [...npmOk].join(", ") + "}", "出现 " + badNpm.join(", "));
  check(badTgz.length === 0, f + " 的 .tgz 引用 ∈ {" + [...npmOk].join(", ") + "}", "出现 " + badTgz.join(", "));
  check(badGit.length === 0, f + " 的 git tag 引用 ∈ {" + [...gitOk].join(", ") + "}", "出现 " + badGit.join(", "));
  const badClone = [...new Set(cloneRefs.filter((v) => !gitOk.has(v)))];
  check(badClone.length === 0, f + " 的 git clone -b 引用 ∈ {" + [...gitOk].join(", ") + "}", "出现 " + badClone.join(", "));
}

// ⑧ 裸 #vX.Y.Z 版本引用校验（支持预发布后缀）
const refOk = new Set([base, pub].filter(Boolean));
for (const f of tagSources) {
  if (!existsSync(join(REPO, f))) continue;
  const bareRefs = [...read(f).matchAll(/(?<![\w./-])#v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)].map((m) => m[1]);
  const badBare = [...new Set(bareRefs.filter((v) => !refOk.has(v)))];
  check(badBare.length === 0, f + " 的裸 #vX.Y.Z 引用 ∈ {" + [...refOk].join(", ") + "}", "出现 " + badBare.join(", "));
}

if (problems.length > 0) {
  console.error("✖ 版本号不一致（" + problems.length + " 处）：");
  for (const p of problems) console.error("  - " + p);
  console.error("  改法：以 package.json（及 plugins/plan-mode-ui/package.json）为真源，逐处手改；");
  console.error("        已发布版本的引用（npm 安装命令、marketplace 的 spec）用 node scripts/sync-published-version.mjs 同步。");
  process.exit(1);
}
console.log("✓ 版本号一致（主包 " + base + " · 插件 " + plugin + "）");
