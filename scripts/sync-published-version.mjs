#!/usr/bin/env node
// 同步 publishedVersion、README 顶部版本与对外安装命令（marketplace / README / 安装脚本）。
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { dshBadge, dshBadgeUrl, readmeFiles, readmeVersionPrefixes } from "./readme-locales.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = join(REPO, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const prev = pkg.publishedVersion;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const allowPrerelease = process.argv.includes("--allow-prerelease");
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

if (typeof pkg.version !== "string" || !SEMVER_RE.test(pkg.version)) {
  console.error("✖ package.json version 非法：" + String(pkg.version));
  process.exit(1);
}
if (pkg.version.includes("-") && !allowPrerelease) {
  console.error("✖ 当前 package.json version 为预发行版（" + pkg.version + "），默认拒绝同步到正式发布引用；如确需同步请加 --allow-prerelease");
  process.exit(1);
}
if (typeof prev !== "string" || !SEMVER_RE.test(prev)) {
  console.error("✖ package.json publishedVersion 缺失或非法：" + String(prev));
  process.exit(1);
}

const dshRange = pkg.engines?.dsh;
if (!dshRange?.startsWith(">=") || !SEMVER_RE.test(dshRange.slice(2))) throw new Error("无效的 engines.dsh");
if (pkg.publishedVersion === pkg.version) {
  console.log("✓ publishedVersion 已是 " + pkg.version + "，无需改动");
} else {
  pkg.publishedVersion = pkg.version;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  console.log("✓ publishedVersion: " + prev + " → " + pkg.version);
}

// 安装引用：按边界精确匹配旧已发布版本（覆盖 @ver、#v<ver>、-b v<ver>、.tgz 与 marketplace version），避免误改含预发行后缀或历史号
const prevEsc = escRe(prev);
const reAt = new RegExp("dsh-flash-presets@" + prevEsc + "(?![0-9A-Za-z.-])", "g");
const reHash = new RegExp("dsh-flash-presets#v" + prevEsc + "(?![0-9A-Za-z.-])", "g");
const reBranch = new RegExp("(-b\\s+v)" + prevEsc + "(?![0-9A-Za-z.-])", "g");
const reTgz = new RegExp("dsh-flash-presets-" + prevEsc + "\\.tgz(?![0-9A-Za-z.-])", "g");
const reJsonVer = new RegExp('("version"\\s*:\\s*")' + prevEsc + '(")', "g");
const files = ["marketplace/plugin.json", ...readmeFiles, "scripts/install.sh", "scripts/install.ps1"];
let touched = 0;
for (const rel of files) {
  const p = join(REPO, rel);
  let t;
  try {
    t = readFileSync(p, "utf8");
  } catch {
    continue;
  }
  const before = t;
  const prefix = readmeVersionPrefixes[rel];
  if (prefix) {
    // 只更新顶部版本和兼容性徽章，保留历史说明。
    t = t.replace("<p><sub>" + prefix + prev + " ·", "<p><sub>" + prefix + pkg.version + " ·");
    t = t.replace(dshBadge, dshBadgeUrl(dshRange));
    t = t.replace(/(<p><sub>[^\n]* DSH )&gt;=[^<]+(?=<\/sub>)/, "$1" + dshRange.replace(">", "&gt;"));
  }
  t = t.replace(reAt, "dsh-flash-presets@" + pkg.version);
  t = t.replace(reHash, "dsh-flash-presets#v" + pkg.version);
  t = t.replace(reBranch, "$1" + pkg.version);
  t = t.replace(reTgz, "dsh-flash-presets-" + pkg.version + ".tgz");
  if (rel === "marketplace/plugin.json") {
    t = t.replace(reJsonVer, "$1" + pkg.version + "$2");
  }
  if (t !== before) {
    writeFileSync(p, t);
    touched += 1;
    console.log("✓ " + rel + "：版本引用 " + prev + " → " + pkg.version);
  }
}
if (touched === 0) console.log("  （安装引用已经指向 " + pkg.version + "，未改动）");
