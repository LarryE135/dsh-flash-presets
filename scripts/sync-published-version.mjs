#!/usr/bin/env node
// 发布成功后同步 publishedVersion 与对外安装命令（marketplace / README / 安装脚本）。
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = join(REPO, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const prev = pkg.publishedVersion;

if (pkg.publishedVersion === pkg.version) {
  console.log("✓ publishedVersion 已是 " + pkg.version + "，无需改动");
} else {
  pkg.publishedVersion = pkg.version;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  console.log("✓ publishedVersion: " + prev + " → " + pkg.version);
}

// 安装引用：只在「旧已发布版本」字面出现时替换，避免误改历史记录里的旧号
const files = ["marketplace/plugin.json", "README.md", "README.en.md", "scripts/install.sh", "scripts/install.ps1"];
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
  t = t.replaceAll("dsh-flash-presets@" + prev, "dsh-flash-presets@" + pkg.version);
  t = t.replaceAll("dsh-flash-presets#v" + prev, "dsh-flash-presets#v" + pkg.version);
  if (t !== before) {
    writeFileSync(p, t);
    touched += 1;
    console.log("✓ " + rel + "：安装引用 " + prev + " → " + pkg.version);
  }
}
if (touched === 0) console.log("  （安装引用已经指向 " + pkg.version + "，未改动）");
