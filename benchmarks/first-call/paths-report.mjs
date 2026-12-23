// 离线汇总静态复核记录。每个单元由同轮、同卡、同题的三次独立请求构成。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { jsonLines } from './stability.mjs';
import { exactP, usage } from './stability-report.mjs';
import { arms, cases, groups, schedule } from './paths.mjs';

const labels = new Set(['pass', 'embedded-path', 'setup-only', 'invalid-js', 'wrong-file']);
export const python = [...groups.previous, ...groups.transfer];

export function triples(rows) {
  const expected = schedule();
  assert.equal(rows.length, expected.length);
  const result = [];
  for (const [i, row] of rows.entries()) {
    const { n, round, task, preset, arm } = row;
    assert.deepEqual({ n, round, task, preset, arm }, expected[i]);
    assert.ok(labels.has(row.decision), '未知判定 #' + n);
    assert.ok(Array.isArray(row.calls) && row.calls.length > 0);
    for (const k of ['input', 'cached', 'output', 'ms']) {
      assert.ok(Number.isSafeInteger(row[k]) && row[k] >= 0, k + ' #' + n);
    }
    assert.ok(row.input > 0 && row.cached <= row.input);
    if (i % arms.length === 0) result.push({ round, task, preset });
    result.at(-1)[arm] = row;
  }
  return result;
}

const passed = (cell, arm) => cell[arm].decision === 'pass';
export function scores(cells) {
  return { n: cells.length, ...Object.fromEntries(arms.map(arm => [arm, cells.filter(c => passed(c, arm)).length])) };
}

export function paired(cells, a, b) {
  const only = (x, y) => cells.filter(c => passed(c, x) && !passed(c, y)).length;
  const firstOnly = only(a, b), secondOnly = only(b, a);
  return { a, b, firstOnly, secondOnly, p: exactP(firstOnly, secondOnly) };
}

export function breakdown(cells) {
  return arms.map(arm => {
    const counts = Object.fromEntries([...labels].map(label => [label, cells.filter(c => c[arm].decision === label).length]));
    return { arm, ...counts };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('./wb-proxy-paths-20261223.jsonl', import.meta.url);
  const rows = jsonLines(file);
  const cells = triples(rows);
  const py = cells.filter(c => python.includes(c.task));
  const byGroup = { python: scores(py), tmp: scores(py.filter(c => c.task !== 'drive')) };
  for (const [group, tasks] of Object.entries(groups)) byGroup[group] = scores(cells.filter(c => tasks.includes(c.task)));
  for (const key of ['preset', 'round']) {
    for (const value of new Set(py.map(c => c[key]))) {
      byGroup['python/' + value] = scores(py.filter(c => c[key] === value));
    }
  }
  for (const task of Object.keys(cases)) byGroup[task] = scores(cells.filter(c => c.task === task));
  console.table(byGroup);
  console.table(breakdown(py));
  console.table([paired(py, 'current', 'example'), paired(py, 'current', 'rule'), paired(py, 'rule', 'example')]);
  console.table(arms.map(arm => ({ arm, ...usage(rows.filter(r => r.arm === arm)) })));
}
