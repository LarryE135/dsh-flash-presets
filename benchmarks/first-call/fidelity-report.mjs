// 只核对和汇总归档的人工判定。模型返回的代码始终作为数据处理。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { arms, fresh, groups, schedule, tasks } from './fidelity.mjs';
import { paired } from './paths-report.mjs';
import { jsonLines } from './stability.mjs';
import { usage } from './stability-report.mjs';

const faults = new Set(['embedded-path', 'wrong-file', 'invalid-code', 'wrong-task']);
const decisions = new Set(['pass', 'setup-only', ...faults]);
export const hasFault = (cell, arm) => faults.has(cell[arm].decision);
const setupIssues = new Set(['embedded-path', 'unsupported-ls-option']);

export function blocks(rows) {
  const plan = schedule();
  assert.equal(rows.length, plan.length, '请求记录不完整');
  const cells = [];
  for (const [i, row] of rows.entries()) {
    const { n, round, task, preset, arm } = row;
    assert.deepEqual({ n, round, task, preset, arm }, plan[i]);
    assert.ok(decisions.has(row.decision), '未知判定 #' + n);
    if (row.setupIssue !== undefined) {
      assert.ok(row.decision === 'setup-only' && setupIssues.has(row.setupIssue), '准备步骤标注有误 #' + n);
    }
    assert.ok(Array.isArray(row.calls) && row.calls.length, '缺少调用 #' + n);
    for (const key of ['input', 'cached', 'output', 'ms']) {
      assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, key + ' #' + n);
    }
    assert.ok(row.input > 0 && row.cached <= row.input);
    if (i % arms.length === 0) cells.push({ round, task, preset });
    cells.at(-1)[arm] = row;
  }
  return cells;
}

export function outcomes(cells) {
  return arms.map(arm => {
    const counts = Object.fromEntries([...decisions].map(d => [d, cells.filter(c => c[arm].decision === d).length]));
    const issues = cells.filter(c => c[arm].setupIssue).length;
    return { arm, n: cells.length, ...counts, faults: cells.filter(c => hasFault(c, arm)).length, setupIssues: issues };
  });
}

export function comparisons(cells) {
  const pairs = [['rule', 'example'], ['example', 'exact'], ['exact', 'direct'],
    ['example', 'direct'], ['rule', 'direct'], ['rule', 'exact']];
  return pairs.flatMap(([a, b]) => [
    { metric: 'faults', ...paired(cells, a, b, hasFault) },
    { metric: 'pass', ...paired(cells, a, b) },
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('./wb-proxy-fidelity-20261223.jsonl', import.meta.url);
  const rows = jsonLines(file);
  const all = blocks(rows);
  const subset = names => all.filter(c => names.includes(c.task));
  const primary = subset(fresh);
  const sections = { fresh: primary, python: subset([...fresh, ...groups.repeated]) };
  for (const [name, names] of Object.entries(groups)) sections[name] = subset(names);
  for (const key of ['preset', 'round']) {
    for (const value of new Set(primary.map(c => c[key]))) {
      sections['fresh/' + value] = primary.filter(c => c[key] === value);
    }
  }
  console.table(Object.entries(sections).flatMap(([group, cells]) =>
    outcomes(cells).map(row => ({ group, ...row }))));
  console.log('新题配对结果。firstOnly 和 secondOnly 分别对应仅 a 或仅 b 出现指定事件的次数。');
  console.table(comparisons(primary));
  console.log('各题依次列出首步通过、只做准备和目标调用有误的次数。');
  console.table(Object.fromEntries(Object.keys(tasks).map(task => [
    task, Object.fromEntries(outcomes(subset([task])).map(r => [r.arm, r.pass + '/' + r['setup-only'] + '/' + r.faults])),
  ])));
  console.table(arms.map(arm => ({ arm, ...usage(rows.filter(r => r.arm === arm)) })));
}
