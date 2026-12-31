// 包内文件完整性自检与升级前备份（对比 package-checksums.json，提示手工改动会被 dsh plugin update 覆盖）。
import { PRESET_IDS } from "./preset-catalog.js?api=2";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const MANIFEST_FILE = "package-checksums.json";

const FIXED_FILES = [
  "package.json",
  "cordis.patch.yml",
  "presets/legacy-preset-map.json",
  "presets/compat-exceptions.json",
  "vendor/win32-x64/flash-sh.exe",
  "vendor/win32-x64/flash-sh.exe.sha256",
  "scripts/install.sh",
  "scripts/install.ps1",
  "scripts/merge-presets.mjs",
  "scripts/platform-tags.mjs",
  "scripts/verify-yaml.mjs",
  "scripts/verify-presets.mjs",
  "scripts/verify-runtime.mjs",
  "scripts/check-preset-compat.mjs",
  "scripts/compose-bundle-patch.mjs",
  "scripts/doctor.mjs",
  "scripts/tune-runtime.mjs",
  "scripts/diag-preset-load.mjs",
  "scripts/audit-align.mjs",
  "scripts/audit-compat.mjs",
  ...PRESET_IDS.map(id => "presets/" + id + ".patch.yml"),
];

function walkJs(rootDir, curDir, out, fileRe = /\.(?:js|mjs|cjs)$/i) {
  if (!fs.existsSync(curDir)) return;
  let entries;
  try {
    entries = fs.readdirSync(curDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch (error) {
    const rel = path.relative(rootDir, curDir).split(path.sep).join("/");
    if (rel) out.push(rel);
    return;
  }
  for (const entry of entries) {
    const abs = path.join(curDir, entry.name);
    if (entry.isSymbolicLink()) {
      // 符号链接本身也上报（若指向包外或未登记将被判为 extra / modified）
      out.push(path.relative(rootDir, abs).split(path.sep).join("/"));
    } else if (entry.isDirectory()) {
      walkJs(rootDir, abs, out, fileRe);
    } else if (entry.isFile() && fileRe.test(entry.name)) {
      out.push(path.relative(rootDir, abs).split(path.sep).join("/"));
    }
  }
}

export function listTrackedFiles(pkgRoot) {
  const files = [];
  for (const rel of FIXED_FILES) {
    if (fs.existsSync(path.join(pkgRoot, rel))) files.push(rel);
  }
  // 详情页语言随发布白名单变化，避免新增译本漏掉升级备份。
  let published;
  try { published = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")).files; }
  catch { /* 缺失或损坏的清单由完整性检查单独报告。 */ }
  if (Array.isArray(published)) {
    for (const rel of published) {
      if (typeof rel === "string" && /^docs\/plugin-detail\.[\w-]+\.md$/.test(rel) && fs.existsSync(path.join(pkgRoot, rel)))
        files.push(rel);
    }
  }
  walkJs(pkgRoot, path.join(pkgRoot, "lib"), files, /\.(?:js|mjs|cjs)$/i);
  walkJs(pkgRoot, path.join(pkgRoot, "locale"), files, /\.json$/i);
  walkJs(pkgRoot, path.join(pkgRoot, "presets"), files, /\.(?:ya?ml|json)$/i);
  walkJs(pkgRoot, path.join(pkgRoot, "scripts", "lib"), files, /\.(?:js|mjs|cjs)$/i);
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

function isSafeRelative(rootDir, absPath) {
  const rel = path.relative(rootDir, absPath);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function isRegularFileInside(rootReal, absPath) {
  let st;
  try { st = fs.lstatSync(absPath); } catch (error) { return { exists: false, regular: false }; }
  if (st.isSymbolicLink() || !st.isFile()) return { exists: true, regular: false, symlink: st.isSymbolicLink() };
  try {
    const fileReal = fs.realpathSync(absPath);
    if (!isSafeRelative(rootReal, fileReal)) return { exists: true, regular: false, outside: true };
  } catch (error) {
    return { exists: true, regular: false };
  }
  return { exists: true, regular: true };
}

export function checkPackageIntegrity(pkgRoot) {
  const manifestPath = path.join(pkgRoot, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    return { ok: true, skipped: "no-manifest", checked: 0, modified: [], missing: [], extra: [] };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return { ok: false, skipped: "invalid-manifest", checked: 0, modified: [], missing: [], extra: [] };
  }
  const expected = manifest && typeof manifest.files === "object" && manifest.files !== null && !Array.isArray(manifest.files) ? manifest.files : null;
  if (!expected || Object.keys(expected).length === 0) {
    return { ok: false, skipped: "empty-manifest", checked: 0, modified: [], missing: [], extra: [] };
  }
  // v0.4.2 ships the map but its manifest predates tracking it. Use the
  // tagged file's digest when a newer doctor checks that release.
  const map = "presets/legacy-preset-map.json";
  if (!Object.hasOwn(expected, map)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
      if (pkg.name === "dsh-flash-presets" && pkg.version === "0.4.2")
        expected[map] = "a0fd9f100dbe92ae05d19fdaeae225a63336e90be052df7a9ba72e82a4e3ac5d";
    } catch { /* No version match. Keep reporting untracked files. */ }
  }
  let rootReal;
  try { rootReal = fs.realpathSync(pkgRoot); } catch (error) { rootReal = path.resolve(pkgRoot); }
  const modified = [];
  const missing = [];
  let checked = 0;
  for (const [rel, wantHash] of Object.entries(expected)) {
    if (typeof wantHash !== "string" || !/^[0-9a-f]{64}$/i.test(wantHash)) {
      modified.push(rel);
      continue;
    }
    const abs = path.resolve(pkgRoot, rel);
    if (!isSafeRelative(pkgRoot, abs)) {
      modified.push(rel);
      continue;
    }
    checked += 1;
    const probe = isRegularFileInside(rootReal, abs);
    if (!probe.exists) {
      missing.push(rel);
      continue;
    }
    if (!probe.regular) {
      modified.push(rel);
      continue;
    }
    try {
      const actual = sha256File(abs);
      if (actual.toLowerCase() !== wantHash.toLowerCase()) modified.push(rel);
    } catch (error) {
      modified.push(rel);
    }
  }
  const extra = listTrackedFiles(pkgRoot).filter((rel) => !Object.prototype.hasOwnProperty.call(expected, rel));
  return { ok: modified.length === 0 && missing.length === 0 && extra.length === 0, checked, modified, missing, extra };
}

function ensureSafeBackupRoot(absBackupRoot) {
  let ancestor = absBackupRoot;
  const missingSegs = [];
  while (true) {
    try {
      const st = fs.lstatSync(ancestor);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
      break;
    } catch (e) {
      if (!e || e.code !== "ENOENT") return null;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) return null;
      missingSegs.unshift(path.basename(ancestor));
      ancestor = parent;
    }
  }
  let ancestorReal;
  try { ancestorReal = fs.realpathSync(ancestor); } catch { return null; }
  if (missingSegs.length > 0) {
    fs.mkdirSync(absBackupRoot, { recursive: true });
    let cur = ancestor;
    for (const seg of missingSegs) {
      cur = path.join(cur, seg);
      let st;
      try { st = fs.lstatSync(cur); } catch { return null; }
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    }
  }
  let backupReal;
  try {
    const st = fs.lstatSync(absBackupRoot);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    backupReal = fs.realpathSync(absBackupRoot);
  } catch { return null; }
  if (missingSegs.length > 0 && !isSafeRelative(ancestorReal, backupReal)) return null;
  return backupReal;
}

export function backupModifiedFiles(pkgRoot, relFiles, backupRoot) {
  const saved = [];
  let rootReal;
  try { rootReal = fs.realpathSync(pkgRoot); } catch (error) { rootReal = path.resolve(pkgRoot); }
  const absBackupRoot = path.resolve(backupRoot);
  let backupReal = null;
  for (const rel of relFiles) {
    if (typeof rel !== "string" || rel.length === 0) continue;
    const src = path.resolve(pkgRoot, rel);
    if (!isSafeRelative(pkgRoot, src)) continue;
    const probe = isRegularFileInside(rootReal, src);
    if (!probe.exists || !probe.regular) continue;
    const dest = path.resolve(absBackupRoot, rel);
    if (!isSafeRelative(absBackupRoot, dest)) continue;
    try {
      if (backupReal === null) {
        backupReal = ensureSafeBackupRoot(absBackupRoot);
        if (backupReal === null) break;
      }
      const destDir = path.dirname(dest);
      // 先沿 absBackupRoot 向下逐级核验已存在祖先不含外指符号链接，再 mkdirSync 防止在 backupRoot 外建目录
      const relDir = path.relative(absBackupRoot, destDir);
      let cur = absBackupRoot;
      let escaped = false;
      for (const seg of relDir ? relDir.split(path.sep) : []) {
        cur = path.join(cur, seg);
        let st;
        try { st = fs.lstatSync(cur); } catch (e) { if (e && e.code === 'ENOENT') break; escaped = true; break; }
        if (st.isSymbolicLink() || !st.isDirectory()) { escaped = true; break; }
        const curReal = fs.realpathSync(cur);
        if (curReal !== backupReal && !isSafeRelative(backupReal, curReal)) { escaped = true; break; }
      }
      if (escaped) continue;
      fs.mkdirSync(destDir, { recursive: true });
      const destDirReal = fs.realpathSync(destDir);
      if (destDirReal !== backupReal && !isSafeRelative(backupReal, destDirReal)) continue;
      try {
        if (fs.lstatSync(dest).isSymbolicLink()) continue;
      } catch (e) {}
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
      if (sha256File(src) !== sha256File(dest)) continue;
      saved.push({ rel, dest });
    } catch (error) {}
  }
  return saved;
}
