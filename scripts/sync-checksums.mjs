#!/usr/bin/env node
/**
 * 生成 / 校验随包文件完整性清单 package-checksums.json（Issue #101）。
 *
 *   node scripts/sync-checksums.mjs           # 生成/刷新 package-checksums.json
 *   node scripts/sync-checksums.mjs --check   # 校验与当前源码一致（CI / npm run verify 用）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MANIFEST_FILE, computePackageChecksums } from "../lib/package-integrity.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const target = path.join(root, MANIFEST_FILE);
const checkOnly = process.argv.includes("--check");

const computed = computePackageChecksums(root);
const serialized = JSON.stringify(computed, null, 2) + "\n";

if (checkOnly) {
  const actual = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (actual === serialized) {
    console.log("✓ " + MANIFEST_FILE + " 与当前包内文件一致（" + Object.keys(computed.files).length + " 个文件）");
    process.exit(0);
  }
  console.error("✖ " + MANIFEST_FILE + " 与当前包内文件不一致 —— 请运行: node scripts/sync-checksums.mjs");
  process.exit(1);
}

const prev = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
if (prev === serialized) {
  console.log("= " + MANIFEST_FILE + " 已是最新（" + Object.keys(computed.files).length + " 个文件）");
} else {
  fs.writeFileSync(target, serialized, "utf8");
  console.log("✓ 已更新 " + MANIFEST_FILE + "（" + Object.keys(computed.files).length + " 个文件）");
}
