#!/usr/bin/env node
// gh run list 与 gh api（含 --paginate --slurp）的输出检查。调用方可显式放行未知状态，失败或被截断的 run 绝不放行。
import { readFileSync } from 'node:fs';

function stop(code, message) {
  console.log(message);
  process.exit(code);
}

let limit = 0;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--limit' && i + 1 < process.argv.length) {
    limit = Number(process.argv[++i]) || 0;
  }
}

let data;
try { data = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')); }
catch { stop(2, 'invalid-json'); }

let runs;
let expectedTotal = null;
if (Array.isArray(data) && data.length > 0 && data.every(p => p && typeof p === 'object' && Array.isArray(p.workflow_runs))) {
  // gh api --paginate --slurp 返回分页对象数组
  runs = data.flatMap(p => p.workflow_runs);
  for (const p of data) {
    if (typeof p.total_count === 'number') expectedTotal = Math.max(expectedTotal ?? 0, p.total_count);
  }
} else if (Array.isArray(data)) {
  runs = data;
} else if (data && typeof data === 'object' && Array.isArray(data.workflow_runs)) {
  runs = data.workflow_runs;
  if (typeof data.total_count === 'number') expectedTotal = data.total_count;
}
if (!Array.isArray(runs) || runs.some(r => !r || typeof r.status !== 'string')) stop(2, 'invalid-runs');
if (expectedTotal !== null && expectedTotal > runs.length) stop(2, 'truncated:' + runs.length + '/' + expectedTotal);
if (limit > 0 && runs.length >= limit) stop(2, 'truncated:>=' + limit);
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
