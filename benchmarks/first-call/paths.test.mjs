import test from 'node:test';
import assert from 'node:assert/strict';
import { DESCRIPTION } from '../../lib/fl-bash.js';
import { arms, cases, descriptions, example, groups, requests, schedule } from './paths.mjs';
import { breakdown, paired, python, readError, scores, triples } from './paths-report.mjs';
import { jsonLines } from './stability.mjs';
import { usage } from './stability-report.mjs';

test('the bundled fl_bash description uses the tested rule and example exactly once', () => {
  assert.equal(DESCRIPTION.split(descriptions.example).length, 2);
  assert.ok(!DESCRIPTION.includes(descriptions.current));
});

test('each task sees all six orders and each preset rotates all three positions', () => {
  const plan = schedule();
  assert.equal(plan.length, 216);
  assert.deepEqual(Object.values(groups).flat(), Object.keys(cases));
  assert.equal(python.length, 8);
  for (const task of Object.keys(cases)) {
    const rows = plan.filter(r => r.task === task);
    const orders = new Set();
    for (const preset of ['lean', 'balance']) {
      const card = rows.filter(r => r.preset === preset);
      for (const round of [1, 2, 3]) {
        const three = card.filter(r => r.round === round);
        assert.deepEqual(three.map(r => r.arm).sort(), [...arms].sort());
        assert.equal(three[2].n, three[0].n + 2);
        orders.add(three.map(r => r.arm).join());
      }
      for (const arm of arms) {
        assert.equal(new Set(card.filter(r => r.arm === arm).map(r => r.n % 3)).size, 3);
      }
    }
    assert.equal(orders.size, 6);
  }
  assert.equal(descriptions.example, descriptions.rule + ' Example: ' + example);
  assert.throws(() => requests([]), /36/);
});

test('pairwise wins align on round, task and card, independent of which arm ran first', () => {
  const rows = schedule().map(r => ({ ...r, calls: [{}], decision: 'pass', input: 10, cached: 5, output: 1, ms: 1 }));
  for (const r of rows.slice(0, 9)) {
    if (r.arm === 'current') r.decision = 'embedded-path';
    if (r.arm === 'rule' && r.n < 7) r.decision = 'setup-only';
  }
  const cells = triples(rows).slice(0, 4);
  assert.deepEqual(scores(cells), { n: 4, current: 1, rule: 2, example: 4 });
  assert.deepEqual(paired(cells, 'current', 'example'),
    { a: 'current', b: 'example', firstOnly: 0, secondOnly: 3, p: 0.25 });
  assert.equal(breakdown(cells)[1]['setup-only'], 2);
  assert.throws(() => triples(rows.slice(1)));
  assert.throws(() => triples([rows[1], ...rows.slice(1)]));
  for (const bad of [{ decision: 'pending' }, { cached: 11 }, { calls: [] }, { preset: 'other' }]) {
    assert.throws(() => triples([{ ...rows[0], ...bad }, ...rows.slice(1)]));
  }
});

test('archived path results reconcile across arms, tasks and error categories', () => {
  const rows = jsonLines(new URL('./wb-proxy-paths-20261223.jsonl', import.meta.url));
  const all = triples(rows);
  const py = all.filter(c => python.includes(c.task));
  assert.deepEqual(scores(py), { n: 48, current: 17, rule: 23, example: 30 });
  assert.deepEqual(scores(py.filter(c => c.task !== 'drive')), { n: 42, current: 12, rule: 17, example: 25 });
  assert.deepEqual(scores(all.filter(c => groups.controls.includes(c.task))),
    { n: 24, current: 20, rule: 18, example: 21 });
  assert.deepEqual(breakdown(py).map(r => [r['embedded-path'], r['setup-only'], r['wrong-file'], r['invalid-js']]),
    [[22, 9, 0, 0], [16, 9, 0, 0], [11, 4, 2, 1]]);
  const result = paired(py, 'current', 'example');
  assert.deepEqual([result.firstOnly, result.secondOnly], [6, 19]);
  assert.ok(Math.abs(result.p - 0.01463329792022705) < 1e-12);
  const { input, cached, output } = usage(rows);
  assert.deepEqual([input, cached, output], [3236556, 2646781, 103995]);
});

test('read errors exclude setup and split differently across repeated and new Python tasks', () => {
  const cells = triples(jsonLines(new URL('./wb-proxy-paths-20261223.jsonl', import.meta.url)));
  const py = cells.filter(c => python.includes(c.task));
  const previous = py.filter(c => groups.previous.includes(c.task));
  const transfer = py.filter(c => groups.transfer.includes(c.task));
  const outcomes = subset => breakdown(subset).map(r => [r.pass, r['setup-only'], r.readErrors]);
  assert.deepEqual(outcomes(previous), [[7, 0, 11], [7, 0, 11], [13, 0, 5]]);
  assert.deepEqual(outcomes(transfer), [[10, 9, 11], [16, 9, 5], [17, 4, 9]]);
  const overall = paired(py, 'current', 'example', readError);
  assert.deepEqual([overall.firstOnly, overall.secondOnly], [18, 10]);
  assert.ok(Math.abs(overall.p - 0.1849333420395851) < 1e-12);
  const added = paired(transfer, 'rule', 'example', readError);
  assert.deepEqual([added.firstOnly, added.secondOnly], [4, 8]);
});
