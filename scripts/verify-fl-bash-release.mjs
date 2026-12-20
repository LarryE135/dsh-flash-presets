#!/usr/bin/env node
/**
 * 核对随包分发的 flash-sh.exe 与上游开源仓库 LarryE135/fl-bash GitHub Release 附件逐字节一致：
 *   1) 本地五处一致：vendor/win32-x64/flash-sh.exe(.sha256)、plugins/flash-sh/vendor/win32-x64/flash-sh.exe(.sha256)、
 *      plugins/flash-sh/scripts/check-flash-sh.ps1 中的 $ExpectedSha256 与版本号。
 *   2) 远端一致（默认开启，--offline 可跳过）：查询 GitHub Release v<version> 的 flash-sh.exe 附件 size / digest
 *      与 flash-sh.exe.sha256；加 --download-verify 时实际下载 Release 附件并本地重算 SHA-256 逐字节比对。
 *
 * 用法：
 *   node scripts/verify-fl-bash-release.mjs                   # 本地五处 + GitHub Release 元数据与 .sha256 校验
 *   node scripts/verify-fl-bash-release.mjs --download-verify # 额外下载 Release 的 flash-sh.exe 实算 SHA-256
 *   node scripts/verify-fl-bash-release.mjs --offline         # 仅做本地五处一致性校验
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const args = new Set(process.argv.slice(2));
const offline = args.has("--offline");
const downloadVerify = args.has("--download-verify");
const UPSTREAM_REPO = process.env.FL_BASH_UPSTREAM_REPO || "LarryE135/fl-bash";
const TIMEOUT_MS = Number(process.env.FL_BASH_FETCH_TIMEOUT_MS || 20000);

function sha256Buf(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function fail(msg) {
  console.error("✖ " + msg);
  process.exit(1);
}

function ok(msg) {
  console.log("✓ " + msg);
}

const flashPkgPath = path.join(root, "plugins", "flash-sh", "package.json");
const flashPkg = JSON.parse(fs.readFileSync(flashPkgPath, "utf8"));
const version = flashPkg.version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version)) {
  fail("plugins/flash-sh/package.json version 非法：" + String(version));
}
const tag = "v" + version;

// ── 1. 本地五处一致性 ──
const rootExePath = path.join(root, "vendor", "win32-x64", "flash-sh.exe");
const pluginExePath = path.join(root, "plugins", "flash-sh", "vendor", "win32-x64", "flash-sh.exe");
const rootShaPath = rootExePath + ".sha256";
const pluginShaPath = pluginExePath + ".sha256";
const ps1Path = path.join(root, "plugins", "flash-sh", "scripts", "check-flash-sh.ps1");

for (const f of [rootExePath, pluginExePath, rootShaPath, pluginShaPath, ps1Path]) {
  if (!fs.existsSync(f)) fail("缺少文件：" + path.relative(root, f));
}

const rootExe = fs.readFileSync(rootExePath);
const pluginExe = fs.readFileSync(pluginExePath);
if (Buffer.compare(rootExe, pluginExe) !== 0) {
  fail("vendor/win32-x64/flash-sh.exe 与 plugins/flash-sh/vendor/win32-x64/flash-sh.exe 不一致");
}
const localSha = sha256Buf(rootExe);
const expectedLine = localSha + "  flash-sh.exe";

const rootShaLine = fs.readFileSync(rootShaPath, "utf8").trim();
const pluginShaLine = fs.readFileSync(pluginShaPath, "utf8").trim();
if (rootShaLine !== expectedLine) fail("vendor/win32-x64/flash-sh.exe.sha256 不匹配：" + rootShaLine);
if (pluginShaLine !== expectedLine) fail("plugins/flash-sh/vendor/win32-x64/flash-sh.exe.sha256 不匹配：" + pluginShaLine);

const ps1 = fs.readFileSync(ps1Path, "utf8");
const mSha = ps1.match(/\$ExpectedSha256\s*=\s*'([0-9a-f]{64})'/i);
if (!mSha || mSha[1].toLowerCase() !== localSha) {
  fail("check-flash-sh.ps1 中 $ExpectedSha256 不匹配（期望 " + localSha + "，实际 " + (mSha ? mSha[1] : "未找到") + "）");
}
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
if (!new RegExp("fl-bash\\s+" + escRe(version) + "(?![0-9A-Za-z.-])").test(ps1)) {
  fail("check-flash-sh.ps1 未包含精确版本号 fl-bash " + version);
}
ok(`本地五处一致（fl-bash ${version}，${rootExe.length} B，sha256=${localSha}）`);

if (offline) {
  console.log("（--offline：已跳过远端 GitHub Release 核对）");
  process.exit(0);
}

// ── 2. 远端 LarryE135/fl-bash Release 核对 ──
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
async function fetchWithTimeout(url, accept = "application/vnd.github+json") {
  const headers = { "user-agent": "dsh-flash-presets-verify-fl-bash", accept };
  if (token && url.startsWith("https://api.github.com/")) headers.authorization = "Bearer " + token;
  // AbortSignal.timeout 同时覆盖响应头与后续 body（.json()/.text()/.arrayBuffer()）读取，避免流式挂死
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res;
}

const apiUrl = `https://api.github.com/repos/${UPSTREAM_REPO}/releases/tags/${encodeURIComponent(tag)}`;
let release;
try {
  const res = await fetchWithTimeout(apiUrl);
  release = await res.json();
} catch (err) {
  fail(`无法读取上游 ${UPSTREAM_REPO} Release ${tag}：${err.message || err}`);
}

const assets = Array.isArray(release.assets) ? release.assets : [];
const exeAsset = assets.find((a) => a && a.name === "flash-sh.exe");
const shaAsset = assets.find((a) => a && a.name === "flash-sh.exe.sha256");
if (!exeAsset) fail(`上游 Release ${UPSTREAM_REPO}@${tag} 缺少附件 flash-sh.exe`);
if (exeAsset.size !== rootExe.length) {
  fail(`flash-sh.exe 大小不一致：本地 ${rootExe.length} B vs Release ${exeAsset.size} B`);
}
let hashVerified = false;
if (typeof exeAsset.digest === "string" && exeAsset.digest.startsWith("sha256:")) {
  const remoteDigest = exeAsset.digest.slice(7).toLowerCase();
  if (remoteDigest !== localSha) {
    fail(`GitHub Release digest 不一致：本地 ${localSha} vs Release ${remoteDigest}`);
  }
  hashVerified = true;
  ok(`上游 Release ${UPSTREAM_REPO}@${tag} digest 校验一致（${exeAsset.size} B）`);
}

if (shaAsset && typeof shaAsset.browser_download_url === "string") {
  const res = await fetchWithTimeout(shaAsset.browser_download_url, "application/octet-stream");
  const txt = (await res.text()).replace(/^\uFEFF+/, "").trim();
  const m = txt.match(/^([0-9a-f]{64})(?:\s+|$)/i);
  if (!m || m[1].toLowerCase() !== localSha) {
    fail(`上游 flash-sh.exe.sha256 不一致：${txt}`);
  }
  hashVerified = true;
  ok(`上游 Release ${UPSTREAM_REPO}@${tag} flash-sh.exe.sha256 校验一致`);
}

if (downloadVerify) {
  if (typeof exeAsset.browser_download_url !== "string") {
    fail("Release flash-sh.exe 缺少 browser_download_url");
  }
  const res = await fetchWithTimeout(exeAsset.browser_download_url, "application/octet-stream");
  const buf = Buffer.from(await res.arrayBuffer());
  const dlSha = sha256Buf(buf);
  if (buf.length !== rootExe.length || dlSha !== localSha) {
    fail(`下载校验失败：下载 ${buf.length} B (${dlSha}) vs 本地 ${rootExe.length} B (${localSha})`);
  }
  hashVerified = true;
  ok(`已下载上游 Release flash-sh.exe 并逐字节核对一致（${buf.length} B，sha256=${dlSha}）`);
}

if (!hashVerified) {
  fail(`上游 Release ${UPSTREAM_REPO}@${tag} 既无 digest 也无 flash-sh.exe.sha256，且未启用 --download-verify：拒绝仅凭字节数放行`);
}

console.log(`verify-fl-bash-release：通过（${UPSTREAM_REPO}@${tag}）`);
