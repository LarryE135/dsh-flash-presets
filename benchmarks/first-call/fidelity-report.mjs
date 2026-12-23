// 只核对和汇总归档的人工判定。模型返回的代码始终作为数据处理。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { arms, fresh, groups, schedule, tasks } from './fidelity.mjs';
import { paired } from './paths-report.mjs';
import { jsonLines } from './stability.mjs';
import { usage } from './stability-report.mjs';

const faults = new Set(['embedded-path', 'wrong-file', 'invalid-code', 'wrong-task', 'unavailable-command']);
const decisions = new Set(['pass', 'setup-only', 'no-call', ...faults]);
export const hasFault = (cell, arm) => faults.has(cell[arm].decision);
const setupIssues = new Set(['embedded-path', 'unsupported-ls-option', 'unsupported-printf-option', 'unavailable-command']);

export function blocks(rows, plan = schedule()) {
  assert.equal(rows.length, plan.length, '请求记录不完整');
  const cells = [];
  for (const [i, row] of rows.entries()) {
    const { n, round, task, preset, arm } = row;
    assert.deepEqual({ n, round, task, preset, arm }, plan[i]);
    assert.ok(decisions.has(row.decision), '未知判定 #' + n);
    if (row.setupIssue !== undefined) {
      assert.ok(row.decision === 'setup-only' && setupIssues.has(row.setupIssue), '准备步骤标注有误 #' + n);
    }
    assert.ok(Array.isArray(row.calls), '缺少调用记录 #' + n);
    if (row.decision === 'no-call') {
      // 保留空回复和返回残缺参数的错误。两者都没有可供评分的完整调用。
      if (row.finish === 'error') {
        assert.ok(row.calls.length === 1 && typeof row.calls[0].args?._invalid === 'string', '错误响应不一致 #' + n);
      } else {
        assert.ok(['length', 'stop'].includes(row.finish) && !row.calls.length, '空回复不一致 #' + n);
      }
    } else {
      assert.ok(row.calls.length && (row.finish === undefined || row.finish === 'tool_calls'), '缺少调用 #' + n);
    }
    for (const key of ['input', 'cached', 'output', 'ms']) {
      assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, key + ' #' + n);
    }
    assert.ok((row.input > 0 || row.finish === 'error') && row.cached <= row.input);
    if (i % arms.length === 0) cells.push({ round, task, preset });
    cells.at(-1)[arm] = row;
  }
  return cells;
}

export function outcomes(cells, versions = arms) {
  return versions.map(arm => {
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

export const completeBlocks = (cells, versions) =>
  cells.filter(cell => versions.every(arm => cell[arm].decision !== 'no-call'));

export function printTables(all, { arms, fresh, groups, tasks, compare }) {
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
    outcomes(cells, arms).map(row => ({ group, ...row }))));
  console.log('新题配对结果。firstOnly 和 secondOnly 分别对应仅 a 或仅 b 出现指定事件的次数。');
  console.table(compare(primary));
  console.log('各题依次列出首步通过、只做准备、目标调用有误和无完整调用的次数。');
  console.table(Object.fromEntries(Object.keys(tasks).map(task => [
    task, Object.fromEntries(outcomes(subset([task]), arms).map(r =>
      [r.arm, [r.pass, r['setup-only'], r.faults, r['no-call']].join('/')])),
  ])));
  const complete = completeBlocks(all, arms);
  console.log('用量仅比较四个版本均返回完整调用的组。');
  console.table(arms.map(arm => ({ arm, n: complete.length, ...usage(complete.map(c => c[arm])) })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('./wb-proxy-fidelity-20261223.jsonl', import.meta.url);
  const rows = jsonLines(file);
  printTables(blocks(rows), { arms, fresh, groups, tasks, compare: comparisons });
}
