// 只读离线汇总。手工判定的 calls 始终是数据。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { jsonLines, schedule } from './stability.mjs';

const decisions = new Set(['pass', 'embedded-path', 'invalid-js', 'bare-powershell', 'missing-description']);

export function pairRows(rows) {
  const expected = schedule();
  assert.equal(rows.length, expected.length, '请求记录不完整');
  const pairs = [];
  for (const [i, row] of rows.entries()) {
    const { n, round, variant, preset, task, arm } = row;
    assert.deepEqual({ n, round, variant, preset, task, arm }, expected[i]);
    assert.ok(decisions.has(row.decision), '未复核的判定 #' + n);
    assert.ok(Array.isArray(row.calls) && row.calls.length > 0);
    for (const key of ['input', 'cached', 'output', 'ms']) {
      assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, key + ' #' + n);
    }
    assert.ok(row.input > 0 && row.cached <= row.input);
    if (i % 2 === 0) pairs.push({ round, variant, preset, task, first: arm });
    pairs.at(-1)[arm] = row;
  }
  return pairs;
}

// 双侧精确 McNemar 检验。仅统计一边通过的配对，重复题的相关性另看分轮和分题结果。
export function exactP(a, b) {
  const n = a + b;
  let term = 2 ** -n, tail = term;
  for (let i = 1; i <= Math.min(a, b); i++) {
    term *= (n - i + 1) / i;
    tail += term;
  }
  return Math.min(1, 2 * tail);
}

export function compare(pairs) {
  let both = 0, neither = 0, currentOnly = 0, movedOnly = 0;
  for (const pair of pairs) {
    const current = pair.guidance.decision === 'pass';
    const moved = pair['after-sdk'].decision === 'pass';
    if (current && moved) both++;
    else if (current) currentOnly++;
    else if (moved) movedOnly++;
    else neither++;
  }
  return {
    pairs: pairs.length, current: both + currentOnly, moved: both + movedOnly,
    currentOnly, movedOnly, both, neither,
  };
}

export function usage(rows) {
  const sum = key => rows.reduce((total, r) => total + r[key], 0);
  const input = sum('input'), cached = sum('cached');
  const times = rows.map(r => r.ms).sort((a, b) => a - b);
  const mid = times.length / 2;
  return {
    input, cached, hit: (100 * cached / input).toFixed(2) + '%', output: sum('output'),
    ms: sum('ms'), medianMs: (times[Math.floor(mid)] + times[Math.ceil(mid) - 1]) / 2,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('./wb-proxy-stability-20261223.jsonl', import.meta.url);
  const rows = jsonLines(file);
  const pairs = pairRows(rows);
  const all = compare(pairs);
  const summary = {
    all,
    firstSteps: compare(pairs.filter(p => p.task !== 'repair')),
    reworded: compare(pairs.filter(p => p.variant !== 'original')),
  };
  for (const key of ['variant', 'preset', 'task', 'first', 'round']) {
    for (const value of new Set(pairs.map(p => p[key]))) {
      summary[key + '/' + value] = compare(pairs.filter(p => p[key] === value));
    }
  }
  console.table(summary);
  console.log('McNemar (overall, two-sided, exact)', exactP(all.currentOnly, all.movedOnly));
  console.table(['guidance', 'after-sdk'].map(arm => ({ arm, ...usage(rows.filter(r => r.arm === arm)) })));
  console.table(rows.filter(r => r.decision !== 'pass').map(({ n, arm, preset, task, decision }) =>
    ({ n, arm, preset, task, decision })));
}
