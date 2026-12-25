#!/usr/bin/env node
// 计划模式组件（plan-mode v1）的源码在 plugins/plan-mode-ui/，发布时同步到包根的 lib/。
// 包根 lib/ 是生成产物：改代码请改 plugins/plan-mode-ui/lib/，再跑本脚本。
//   node scripts/sync-lib.mjs           同步
//   node scripts/sync-lib.mjs --check   只校验是否一致（CI 用）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const srcDir = path.join(root, 'plugins', 'plan-mode-ui', 'lib');
const dstDir = path.join(root, 'lib');
const FILES = [
  'acceptance.js',
  'insights.js',
  'insights-route.js',
  'monitor-route.js',
  'alias-plugin.js',
  'index.js',
  'client.js',
  'progress.js',
  'preset-alias.js',
  'composition-check.js',
  'tool-concurrency.js',
  'host-auth.js',
  'review-guard.js',
  'fs-lock.js',
  'fs-retry.js',
  'plan-paths.js',
  'prompt-cache.js',
  'plan-copy.js',
  'plan-store.js',
  'plan-bridge.js',
  'plan-routes.js',
];
const checkOnly = process.argv.includes('--check');

const missing = FILES.filter((f) => !fs.existsSync(path.join(srcDir, f)));
if (missing.length) {
  console.error('✖ plugins/plan-mode-ui/lib 缺文件：' + missing.join(', '));
  process.exit(1);
}
const unlisted = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js') && !f.startsWith('.') && !FILES.includes(f));
if (unlisted.length) {
  console.error('✖ plugins/plan-mode-ui/lib 中存在未登记到 sync-lib.mjs FILES 的源文件：' + unlisted.join(', '));
  process.exit(1);
}

// 客户端 bundle 的注册 id 必须等于**本包名**：DSH 的 client-modules 以包名作为
// boot graph 的 row id，而源码 bundle 里 window.__ModuleLoader__.load({ id }) 写的是
// 源码包名 dsh-plan-mode-ui。原样拷贝会让本包这一行 import 失败，
// GUI 报 "Failed to load plugins / <包名>: import failed"。
const PKG_NAME = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name;
const FROM = 'id: "dsh-plan-mode-ui"';
const TO = 'id: "' + PKG_NAME + '"';
const BUNDLE_FLAG_FROM = 'var BUNDLE_CLIENT = false;';
const BUNDLE_FLAG_TO = 'var BUNDLE_CLIENT = true;';

function payloadOf(file, buf) {
  if (file !== 'client.js') return buf;
  const text = buf.toString('utf8');
  if (!text.includes(FROM)) {
    console.error('✖ client.js 中未找到注册 id（' + FROM + '），同步 id 改写逻辑需更新');
    process.exit(1);
  }
  if (!text.includes(BUNDLE_FLAG_FROM)) {
    console.error('✖ client.js 中未找到组合包标记（' + BUNDLE_FLAG_FROM + '），同步改写逻辑需更新');
    process.exit(1);
  }
  return Buffer.from(text.replace(FROM, TO).replace(BUNDLE_FLAG_FROM, BUNDLE_FLAG_TO), 'utf8');
}

if (!checkOnly) fs.mkdirSync(dstDir, { recursive: true });
const drift = [];
for (const f of FILES) {
  const src = payloadOf(f, fs.readFileSync(path.join(srcDir, f)));
  const dstPath = path.join(dstDir, f);
  if (checkOnly) {
    if (!fs.existsSync(dstPath)) { drift.push(f + '（缺失）'); continue; }
    if (!fs.readFileSync(dstPath).equals(src)) drift.push(f + '（内容不一致）');
    continue;
  }
  fs.writeFileSync(dstPath, src);
}

// 旧版遗留的 lib/index.mjs 会让解析器混淆，发现即删
const legacy = path.join(dstDir, 'index.mjs');
if (fs.existsSync(legacy)) {
  if (checkOnly) drift.push('lib/index.mjs（应删除）');
  else { fs.rmSync(legacy); console.log('  已删除 lib/index.mjs'); }
}

if (checkOnly) {
  if (drift.length) {
    console.error('✖ lib/ 与 plugins/plan-mode-ui/lib/ 不一致：' + drift.join('、'));
    console.error('  改法：node scripts/sync-lib.mjs');
    process.exit(1);
  }
  console.log('✓ lib/ 与 plugins/plan-mode-ui/lib/ 一致（' + FILES.length + ' 个文件，client 注册 id = ' + PKG_NAME + '）');
} else {
  console.log('✓ 已同步 ' + FILES.length + ' 个文件到 lib/（client 注册 id = ' + PKG_NAME + '）');
}
