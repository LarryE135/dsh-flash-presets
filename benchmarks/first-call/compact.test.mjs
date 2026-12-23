import test from 'node:test';
import assert from 'node:assert/strict';
import { arms, descriptions, fresh, groups, requests, schedule, tasks } from './compact.mjs';
import { byTask, cellsFrom, contrasts, counts, readCueTable } from './compact-report.mjs';
import { descriptions as last, fourArmSchedule } from './fidelity.mjs';
import { completeBlocks } from './fidelity-report.mjs';
import { descriptions as base } from './paths.mjs';
import { digest, jsonLines } from './stability.mjs';
import { usage } from './stability-report.mjs';

const archive = new URL('./wb-proxy-compact-20261223.jsonl', import.meta.url);

test('compact removes exactly the filename paragraph without changing the example or the read cue', () => {
  assert.equal(descriptions.current, base.current);
  assert.equal(descriptions.example, last.example);
  assert.equal(descriptions.direct, last.direct);
  const cue = last.direct.slice(last.exact.length);
  assert.ok(cue.includes('authorized read'));
  assert.equal(descriptions.compact, last.example + cue);
  assert.equal(descriptions.direct.replace(last.exact.slice(last.example.length), ''), descriptions.compact);
  assert.deepEqual(arms.map(a => descriptions[a].length), [229, 318, 463, 588]);
  assert.throws(() => requests([]), /36/);
});

test('each item balances arms, ordered neighbours, presets and rounds', () => {
  assert.deepEqual(Object.values(groups).flat(), Object.keys(tasks));
  assert.equal(new Set(fresh).size, 20);
  assert.equal(new Set(Object.values(tasks)).size, 30);
  assert.ok(tasks.twins.includes('工  单.json'));
  const plan = schedule();
  assert.equal(plan.length, 480);
  for (const task of Object.keys(tasks)) {
    const rows = plan.filter(r => r.task === task);
    assert.equal(rows.length, 16);
    const neighbours = new Set();
    for (const preset of ['lean', 'balance']) {
      for (const round of [1, 2]) {
        const block = rows.filter(r => r.round === round && r.preset === preset);
        assert.deepEqual(block.map(r => r.arm).sort(), [...arms].sort());
        for (let j = 1; j < block.length; j++) {
          assert.equal(block[j].n, block[j - 1].n + 1);
          neighbours.add(block[j - 1].arm + '/' + block[j].arm);
        }
      }
    }
    assert.equal(neighbours.size, 12);
    for (const arm of arms) assert.equal(new Set(rows.filter(r => r.arm === arm).map(r => r.n % 4)).size, 4);
  }
  assert.throws(() => fourArmSchedule(tasks, arms.slice(1)));
  assert.equal(new Set(fourArmSchedule(Array(7).fill('x'), arms).map(r => r.task)).size, 7);
});

test('four repetitions of one task flip together, including when comparing failures', () => {
  const rows = schedule().map(r => ({
    ...r, input: 10, cached: 2, output: 1, ms: 20, decision: 'pass', calls: [{}],
  }));
  for (const r of rows) {
    if (r.task === 'binary' && r.arm === 'example') r.decision = 'embedded-path';
    if (r.task === 'csv' && r.arm === 'example' && r.round === 2) r.decision = 'setup-only';
  }
  const cells = cellsFrom(rows);
  const sample = cells.filter(c => ['binary', 'csv', 'amp'].includes(c.task));
  assert.deepEqual(byTask(sample, 'example', 'compact'), { first: 0, tied: 1, second: 2, pTask: 0.5 });
  assert.deepEqual(byTask(sample, 'current', 'compact'), { first: 0, tied: 3, second: 0, pTask: 1 });
  const pairs = contrasts(sample).filter(r => r.a === 'example' && r.b === 'compact');
  assert.deepEqual(pairs.map(r => [r.name, r.firstOnly, r.secondOnly, r.pTask]),
    [['pass', 0, 6, 0.5], ['setup', 2, 0, 1], ['hasFault', 4, 0, 1]]);
  assert.deepEqual(counts(sample).map(r => r.pass), [12, 6, 12, 12]);
  assert.throws(() => cellsFrom(rows.slice(1)));
  assert.throws(() => cellsFrom([rows[1], rows[0], ...rows.slice(2)]));
  assert.throws(() => cellsFrom([{ ...rows[0], decision: 'unreviewed' }, ...rows.slice(1)]));
});

test('empty or broken completions consume a trial but are not read errors', () => {
  const rows = jsonLines(archive);
  const incomplete = rows.filter(r => r.decision === 'no-call');
  assert.deepEqual(incomplete.map(r => [r.n, r.finish, r.calls.length]),
    [[291, 'length', 0], [299, 'stop', 0], [318, 'error', 1]]);
  const checkInvalid = (n, change) => assert.throws(() =>
    cellsFrom(rows.map(r => r.n === n ? { ...r, ...change } : r)));
  checkInvalid(1, { calls: [] });
  checkInvalid(1, { decision: 'no-call' });
  checkInvalid(1, { input: 0, cached: 0 });
  checkInvalid(291, { decision: 'setup-only' });
  checkInvalid(299, { calls: [{}] });
  checkInvalid(318, { decision: 'pass' });
  checkInvalid(318, { calls: [] });
  const complete = completeBlocks(cellsFrom(rows), arms);
  assert.equal(complete.length, 117);
  assert.deepEqual(arms.map(arm => {
    const { input, cached, output } = usage(complete.map(c => c[arm]));
    return [input, cached, output];
  }), [[1728012, 1329152, 85720], [1731570, 1389434, 76739], [1734435, 1262720, 83781], [1737888, 1401725, 83907]]);
});

test('archived scores, paired outcomes and task-level tests reconcile', () => {
  const rows = jsonLines(archive);
  assert.equal(digest(rows), '52dc26a6f2017d5036d99baf3c66323dc3afdbceea0e0e98c0a0a6c2fd49ede6');
  const all = cellsFrom(rows);
  const subset = names => all.filter(c => names.includes(c.task));
  const primary = subset(fresh);
  const scores = cells => counts(cells).map(r => [r.pass, r['setup-only'], r.faults, r['no-call']]);
  assert.deepEqual(scores(primary), [[31, 17, 32, 0], [58, 9, 12, 1], [56, 4, 19, 1], [56, 12, 12, 0]]);
  assert.deepEqual(scores(subset(groups.many)), [[10, 16, 14, 0], [26, 8, 6, 0], [26, 3, 10, 1], [26, 10, 4, 0]]);
  assert.deepEqual(scores(subset(groups.repeated)), [[6, 5, 5, 0], [9, 5, 1, 1], [5, 7, 4, 0], [11, 4, 1, 0]]);
  assert.deepEqual(scores(subset(groups.controls)), [[19, 3, 2, 0], [17, 3, 4, 0], [19, 4, 1, 0], [18, 2, 4, 0]]);
  assert.deepEqual(counts(primary).map(r => r.setupIssues), [0, 3, 1, 1]);
  assert.deepEqual(counts(completeBlocks(primary, arms)).map(r => r.pass), [30, 57, 55, 54]);
  assert.deepEqual(readCueTable(primary), {
    pass: { pass: 43, 'setup-only': 1, fault: 13, 'no-call': 1 },
    'setup-only': { pass: 7, 'setup-only': 1, fault: 1, 'no-call': 0 },
    fault: { pass: 5, 'setup-only': 2, fault: 5, 'no-call': 0 },
    'no-call': { pass: 1, 'setup-only': 0, fault: 0, 'no-call': 0 },
  });
  const pairs = contrasts(primary).filter(r => r.name === 'pass' && r.b === 'compact');
  assert.deepEqual(pairs.map(r => [r.a, r.firstOnly, r.secondOnly, r.pTask]),
    [['current', 9, 34, 0.00018310546875], ['example', 15, 13, 0.8267822265625], ['direct', 15, 15, 1]]);
});
