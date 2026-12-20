#!/usr/bin/env node
// 旧会话 preset id 只读扫描器（--apply / --revert 已停用：DSH 会话为多帧 zstd，
// 原地重写会截断事件流；兼容统一走运行时别名层 lib/preset-alias.js）。
import { PRESET_IDS } from '../lib/preset-catalog.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readOptions } from './lib/cli-options.mjs';
import { fileURLToPath } from 'node:url';
import { readEffectivePreset, listSessionFiles, scanSessions as scanLegacySessions } from './lib/session-scan.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEGACY_MAP = (() => {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'presets', 'legacy-preset-map.json'), 'utf8'));
    if (doc && doc.aliases && typeof doc.aliases === 'object') return doc;
  } catch {}
  return null;
})();
const LEGACY_MAP_IDS = LEGACY_MAP ? new Set(Object.keys(LEGACY_MAP.aliases)) : null;

const TARGET = LEGACY_MAP?.canonical || 'flash-lean-ptc-v3-5';
function targetFor(id) {
  const entry = LEGACY_MAP?.aliases?.[id];
  return (typeof entry?.target === 'string' && entry.target) ? entry.target : TARGET;
}
// 现役预设（v3.5 / v3.5 balance）一律不迁移。
// 只剩「孤儿/退役 id」由别名层映射，改写它们才不等于替用户改预设。
const KEEP = new Set(PRESET_IDS);
const SKIP_MS = Number(process.env.PRESET_MIGRATE_SKIP_MS ?? 120000);
function isLegacy(id) {
  if (typeof id !== 'string') return false;
  if (LEGACY_MAP_IDS !== null) return LEGACY_MAP_IDS.has(id);
  return id.startsWith('flash-lean') && !KEEP.has(id);
}

export async function revert() {
  console.error('✖ --revert 已停用。旧工具不能安全回滚多帧日志。');
  return 3;
}

async function main() {
  const opts = readOptions(['dsh-home', 'revert'], ['apply', 'quiet']);
  if (opts.revert) return revert();
  if (opts.apply) {
    console.error('✖ --apply 已停用。请保留运行时别名层，旧工具不能安全改写多帧日志。');
    return 3;
  }
  const HOME = opts['dsh-home'] ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh');
  const log = (...a) => { if (!opts.quiet) console.log(...a); };
  const sessions = path.join(HOME, 'sessions');
  const files = listSessionFiles(sessions);
  if (!files.length) {
    console.log('找不到会话：' + sessions);
    return 2;
  }
  const counts = new Map();
  let hits = 0, damaged = 0;
  const skipped = [];
  for (const file of files) {
    let effective;
    try { ({ effective } = readEffectivePreset(file)); } catch (error) {
      damaged++;
      skipped.push([file, error.message]);
      continue;
    }
    if (!isLegacy(effective)) continue;
    if (Date.now() - fs.statSync(file).mtimeMs < SKIP_MS) {
      skipped.push([file, '最近 2 分钟写过（可能在跑）']);
      continue;
    }
    counts.set(effective, (counts.get(effective) ?? 0) + 1);
    hits++;
  }

  log('DSH home：' + HOME);
  log('会话文件：' + files.length + ' 个，命中历史/退役 id：' + hits + ' 个');
  for (const [id, n] of [...counts].sort((a, b) => b[1] - a[1])) log('  ' + String(n).padStart(5) + '  ' + id + ' → ' + targetFor(id));
  if (skipped.length) {
    log('跳过：' + skipped.length + ' 个（' + [...new Set(skipped.map((s) => s[1]))].slice(0, 3).join('；') + '）');
  }

  log('只读报告结束。日常升级无需迁移会话。');
  return damaged ? 1 : 0;
}

export const scanSessions = home => scanLegacySessions(home, isLegacy);

const invokedDirectly = process.argv[1]?.endsWith('migrate-legacy-preset-ids.mjs');
if (invokedDirectly) {
  main().then((code) => process.exit(code ?? 0), (error) => {
    console.error('✖ ' + (error?.message ?? error));
    process.exit(2);
  });
}
