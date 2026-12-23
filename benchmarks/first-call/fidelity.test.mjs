import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseCommand } from '../../lib/fl-bash.js';
import { arms, descriptions, fresh, groups, requests, schedule, tasks } from './fidelity.mjs';
import { blocks, comparisons, outcomes } from './fidelity-report.mjs';
import { descriptions as previous } from './paths.mjs';
import { jsonLines } from './stability.mjs';
import { usage } from './stability-report.mjs';

const archive = new URL('./wb-proxy-fidelity-20261223.jsonl', import.meta.url);

test('each task covers four orders, each arm position and each directed neighbour exactly once', () => {
  const plan = schedule();
  assert.equal(plan.length, 320);
  assert.deepEqual(Object.values(groups).flat(), Object.keys(tasks));
  assert.equal(new Set(fresh).size, 12);
  for (const task of Object.keys(tasks)) {
    const rows = plan.filter(r => r.task === task);
    assert.equal(rows.length, 16);
    const neighbours = new Set();
    for (const round of [1, 2]) {
      for (const preset of ['lean', 'balance']) {
        const block = rows.filter(r => r.preset === preset && r.round === round);
        assert.deepEqual(block.map(r => r.arm).sort(), [...arms].sort());
        for (let i = 1; i < block.length; i++) {
          assert.equal(block[i].n, block[i - 1].n + 1);
          neighbours.add(block[i - 1].arm + '/' + block[i].arm);
        }
      }
    }
    assert.equal(neighbours.size, 12);
    for (const arm of arms) assert.equal(new Set(rows.filter(r => r.arm === arm).map(r => r.n % 4)).size, 4);
  }
});

test('each description extends the previous one and the anchors are unchanged', () => {
  assert.equal(descriptions.rule, previous.rule);
  assert.equal(descriptions.example, previous.example);
  for (const [i, arm] of arms.slice(1).entries()) {
    assert.ok(descriptions[arm].startsWith(descriptions[arms[i]] + ' '));
  }
  assert.ok(tasks.double.includes('alpha  beta.json'));
  assert.throws(() => requests([]), /36/);
});

test('a preparation step is neither a successful read nor a demonstrated read fault', () => {
  const rows = schedule().map(row => ({
    ...row, input: 100, cached: 10, output: 5, ms: 10, calls: [{}], decision: 'pass',
  }));
  for (const r of rows.slice(0, 12)) {
    if (r.arm === 'exact') r.decision = 'setup-only';
    if (r.arm === 'direct' && r.n <= 8) r.decision = r.n <= 4 ? 'wrong-file' : 'invalid-code';
  }
  rows.find(r => r.arm === 'exact').setupIssue = 'embedded-path';
  const cells = blocks(rows).slice(0, 3);
  const pair = comparisons(cells).filter(r => r.a === 'exact' && r.b === 'direct');
  assert.deepEqual(pair.map(r => [r.metric, r.firstOnly, r.secondOnly]), [['faults', 0, 2], ['pass', 0, 1]]);
  assert.deepEqual(outcomes(cells).map(r => [r.pass, r['setup-only'], r.faults]),
    [[3, 0, 0], [3, 0, 0], [0, 3, 0], [1, 0, 2]]);
  assert.equal(outcomes(cells).find(r => r.arm === 'exact').setupIssues, 1);
  assert.throws(() => blocks(rows.slice(1)));
  for (const bad of [{ arm: 'old' }, { decision: 'pending' }, { setupIssue: 'embedded-path' }, { cached: 101 }, { calls: [] }]) {
    assert.throws(() => blocks([{ ...rows[0], ...bad }, ...rows.slice(1)]));
  }
});

test('archived results reconcile by fresh task type, anchor and control', () => {
  const rows = jsonLines(archive);
  const cells = blocks(rows);
  const subset = names => cells.filter(c => names.includes(c.task));
  const counts = names => outcomes(subset(names)).map(r => [r.pass, r['setup-only'], r.faults, r.setupIssues]);
  assert.deepEqual(counts(groups.one), [[14, 3, 7, 0], [22, 1, 1, 0], [22, 1, 1, 1], [22, 1, 1, 0]]);
  assert.deepEqual(counts(groups.many), [[13, 11, 0, 3], [14, 6, 4, 2], [14, 6, 4, 0], [17, 4, 3, 0]]);
  assert.deepEqual(counts(groups.repeated), [[7, 3, 6, 0], [8, 3, 5, 0], [13, 2, 1, 1], [15, 0, 1, 0]]);
  assert.deepEqual(counts(groups.controls), [[15, 1, 0, 0], [12, 3, 1, 0], [13, 3, 0, 0], [13, 3, 0, 0]]);
  const cases = comparisons(subset(fresh)).filter(r => r.a === 'example' && r.b === 'direct');
  assert.deepEqual(cases.map(r => [r.metric, r.firstOnly, r.secondOnly]), [['faults', 4, 3], ['pass', 6, 9]]);
  const { input, cached, output } = usage(rows);
  assert.deepEqual([input, cached, output], [4761056, 3711989, 214106]);
});

test('missing-file diagnostics on archived embedded paths use simulated results only', () => {
  const errors = jsonLines(archive).filter(r => r.decision === 'embedded-path');
  assert.equal(errors.length, 31);
  for (const row of errors) {
    // 这批样本只有 JSON 字符串和无插值的模板字面量。拒绝其他表达式，不运行归档代码。
    const token = row.calls[0].args.code.match(/command:\s*("(?:[^"\\]|\\.)*"|\x60(?:[^\x60$\\]|\\\\)*\x60)\s*[,}]/)?.[1];
    assert.ok(token, '#' + row.n);
    const cmd = token.startsWith('"') ? JSON.parse(token) : token.slice(1, -1).replaceAll('\\\\', '\\');
    const file = cmd.match(/['"](\/tmp\/[^'"]+)['"]/)?.[1];
    assert.ok(file && tasks[row.task].includes(file));
    const stderr = row.task === 'node'
      ? "Error: ENOENT: no such file or directory, open '" + file + "'"
      : "FileNotFoundError: [Errno 2] No such file or directory: '" + file + "'";
    assert.equal(diagnoseCommand(cmd, { exitCode: 1, stdout: '', stderr }), 'native-path');
    assert.equal(diagnoseCommand(cmd, { exitCode: 0, stdout: '', stderr: '' }), undefined);
  }
});
