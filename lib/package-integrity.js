// 包内文件完整性自检与升级前备份助手（Issue #101）：
//
// 为什么需要它：用户在 node_modules/dsh-flash-presets/ 下手工改动 cordis.patch.yml 或 lib/*.js 后，
// 下一次 `dsh plugin update` 会整目录替换 node_modules，把手工调参静默冲掉。
// 本模块对比随包发行的 package-checksums.json：
//   · 启动时（lib/bundle.js）若发现包内文件被手工改过，打印一条明确的 warn 提示升级会覆盖，
//     并引导迁移到不会随升级丢失的 profile 补丁（- id: flash-presets）或环境变量；
//   · scripts/doctor.mjs 用它报告改动清单，并支持 --backup-local-edits 一键带时间戳备份。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MANIFEST_FILE = "package-checksums.json";

const FIXED_FILES = [
  "cordis.patch.yml",
  "presets/flash-lean-ptc-v3.patch.yml",
  "presets/flash-lean-ptc-v3-balance.patch.yml",
];

function walkJs(rootDir, curDir, out) {
  if (!fs.existsSync(curDir)) return;
  const entries = fs.readdirSync(curDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const abs = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      walkJs(rootDir, abs, out);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(path.relative(rootDir, abs).split(path.sep).join("/"));
    }
  }
}

export function listTrackedFiles(pkgRoot) {
  const files = [];
  for (const rel of FIXED_FILES) {
    if (fs.existsSync(path.join(pkgRoot, rel))) files.push(rel);
  }
  walkJs(pkgRoot, path.join(pkgRoot, "lib"), files);
  return [...new Set(files)].sort();
}

export function sha256File(absPath) {
  return crypto.createHash("sha256").update(fs.readFileSync(absPath)).digest("hex");
}

export function computePackageChecksums(pkgRoot) {
  const files = {};
  for (const rel of listTrackedFiles(pkgRoot)) {
    files[rel] = sha256File(path.join(pkgRoot, rel));
  }
  return { version: 1, files };
}

export function checkPackageIntegrity(pkgRoot) {
  const manifestPath = path.join(pkgRoot, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    return { ok: true, skipped: "no-manifest", checked: 0, modified: [], missing: [] };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return { ok: true, skipped: "invalid-manifest", checked: 0, modified: [], missing: [] };
  }
  const expected = manifest && typeof manifest.files === "object" && manifest.files !== null ? manifest.files : null;
  if (!expected) {
    return { ok: true, skipped: "empty-manifest", checked: 0, modified: [], missing: [] };
  }
  const modified = [];
  const missing = [];
  let checked = 0;
  for (const [rel, wantHash] of Object.entries(expected)) {
    if (typeof wantHash !== "string" || wantHash.length !== 64) continue;
    const abs = path.resolve(pkgRoot, rel);
    const relCheck = path.relative(pkgRoot, abs);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
    checked += 1;
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    try {
      const actual = sha256File(abs);
      if (actual !== wantHash) modified.push(rel);
    } catch (error) {
      modified.push(rel);
    }
  }
  return { ok: modified.length === 0 && missing.length === 0, checked, modified, missing };
}

export function backupModifiedFiles(pkgRoot, relFiles, backupRoot) {
  const saved = [];
  for (const rel of relFiles) {
    const src = path.resolve(pkgRoot, rel);
    const relCheck = path.relative(pkgRoot, src);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
    if (!fs.existsSync(src)) continue;
    const dest = path.join(backupRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    saved.push({ rel, dest });
  }
  return saved;
}
