#!/usr/bin/env node
// gh run list 与 gh api 的两种输出。调用方可显式放行未知状态，失败的 run 绝不放行。
import { readFileSync } from 'node:fs';

function stop(code, message) {
  console.log(message);
  process.exit(code);
}

let data;
try { data = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')); }
catch { stop(2, 'invalid-json'); }
const runs = Array.isArray(data) ? data : data?.workflow_runs;
if (!Array.isArray(runs) || runs.some(r => !r || typeof r.status !== 'string')) stop(2, 'invalid-runs');
if (!runs.length) stop(3, 'empty');

// 先判红，再判未完成，避免 pending + failure 被 ALLOW_UNKNOWN_CI 放过。
const ignored = new Set(['skipped', 'neutral', 'cancelled']);
const red = runs.find(r => r.status === 'completed' && r.conclusion !== 'success' && !ignored.has(r.conclusion));
if (red) stop(5, 'bad:' + red.conclusion + ' (run ' + (red.databaseId ?? red.id) + ', ' + red.event + ')');
const pending = runs.filter(r => r.status !== 'completed');
if (pending.length) stop(4, 'pending:' + [...new Set(pending.map(r => r.status))].join(','));
const full = runs.filter(r => r.conclusion === 'success' && (r.event === 'push' || r.event === 'workflow_dispatch'));
if (!full.length) stop(6, 'no successful push / workflow_dispatch run (full platform matrix required)');
console.log(full.length);
