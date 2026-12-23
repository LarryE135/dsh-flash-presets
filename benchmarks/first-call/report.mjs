// 只读汇总人工静态判定。返回代码仅作证据，不解释或执行。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { arms } from './layout.mjs';
import { prompts } from './cases.mjs';

export function report(rows) {
  const groups = [];
  for (const arm of arms) {
    const batch = rows.filter(r => r.arm === arm);
    const tasks = {};
    for (const task of Object.keys(prompts)) {
      const pair = batch.filter(r => r.task === task);
      assert.deepEqual(pair.map(r => r.preset).sort(), ['balance', 'lean'], arm + '/' + task);
      tasks[task] = pair.filter(r => r.decision === 'pass').length;
    }
    const sum = key => batch.reduce((n, r) => n + r[key], 0);
    const input = sum('input'), cached = sum('cached');
    groups.push({
      arm, pass: Object.values(tasks).reduce((n, v) => n + v, 0), ...tasks,
      input, cached, hit: (100 * cached / input).toFixed(2) + '%', output: sum('output'), ms: sum('ms'),
    });
  }
  assert.equal(rows.length, arms.length * Object.keys(prompts).length * 2);
  for (const r of rows) {
    assert.ok(['pass', 'mixed-capabilities', 'unnecessary-skill', 'embedded-path', 'undeclared'].includes(r.decision));
    for (const k of ['input', 'cached', 'output', 'ms']) assert.ok(Number.isSafeInteger(r[k]) && r[k] >= 0);
    assert.ok(r.input > 0 && r.cached <= r.input);
  }
  return groups;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('./wb-proxy-20261223.jsonl', import.meta.url);
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  console.table(report(rows));
  console.table(rows.filter(r => r.decision !== 'pass').map(({ n, preset, task, arm, decision }) =>
    ({ n, preset, task, arm, decision })));
}
