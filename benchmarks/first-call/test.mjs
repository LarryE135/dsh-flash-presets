import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { instruction, ptcOnlyInstruction, shellHints, shortNote } from '../../lib/hybrid-text.js';
import { DESCRIPTION } from '../../lib/fl-bash.js';
import { PRESET_IDS } from '../../lib/preset-catalog.js';
import { layout, model, persona, replacementContext } from './layout.mjs';
import { plan, prompts } from './cases.mjs';
import { summarize } from './replay.mjs';
import { report } from './report.mjs';
import { jsonLines, schedule, variants } from './stability.mjs';
import { compare, exactP, pairRows, usage } from './stability-report.mjs';

const original = 'mock v0.4.4 shell description';
const fixture = {
  pre: [{ name: 'files', text: 'read files' }],
  cuText: 'desktop methods', sdk: 'tools: ' + original,
  post: [{ name: 'app:web-surface', text: 'Web' }],
  skill: '<skill_content name="computer-use">rules</skill_content>',
  catalog: 'computer-use',
  tools: ['cua_run_code', 'run_code', 'skill'].map(name => ({ name })),
};
const sections = [
  { name: 'tools:hybrid', text: instruction }, ...fixture.pre,
  { name: 'tools:sdk', text: fixture.sdk }, ...fixture.post,
  { name: 'deployment:persona-suffix', text: persona(PRESET_IDS[0], 'wb-proxy') },
];

test('only the hybrid instruction moves, PTC-only keeps the original order', () => {
  const previous = layout(sections, original, 'release');
  const current = layout(sections, original, 'guidance');
  const moved = layout(sections, original, 'after-sdk');
  assert.equal(previous.text.replace(original, () => DESCRIPTION), current.text);
  assert.ok(moved.offset > moved.text.indexOf(DESCRIPTION));
  assert.ok(moved.trailing < current.trailing);
  assert.equal(current.text.length, moved.text.length);
  assert.equal(current.text.replace(instruction + '\n\n', ''), moved.text.replace(instruction + '\n\n', ''));
  const plain = [{ name: 'tools:hybrid', text: ptcOnlyInstruction }, ...sections.slice(1)];
  assert.deepEqual(layout(plain, original, 'guidance'), layout(plain, original, 'after-sdk'));
  assert.throws(() => layout(sections, 'other', 'guidance'));
  assert.throws(() => layout([...sections, sections[0]], original, 'after-sdk'));
});

test('36 paired requests, balanced order, no recording or model needed', () => {
  const rows = plan(fixture, original);
  assert.equal(rows.length, 36);
  assert.equal(new Set(rows.map(r => JSON.stringify(r.body))).size, 36);
  for (const id of PRESET_IDS) {
    const orders = new Set();
    for (const task of Object.keys(prompts)) {
      const block = rows.filter(r => r.preset === id && r.task === task);
      orders.add(block.map(r => r.arm).join(','));
      const [a, b, c] = ['release', 'guidance', 'after-sdk'].map(key => block.find(r => r.arm === key).body);
      assert.deepEqual(b.tools, a.tools);
      assert.deepEqual(c.tools, b.tools);
      assert.deepEqual(c.messages.slice(1), b.messages.slice(1));
      const extra = task === 'capabilities' ? shortNote : task === 'repair' ? shellHints['powershell-quoting'] : null;
      assert.deepEqual(b.messages.slice(1, extra ? -1 : undefined), a.messages.slice(1));
      if (extra) assert.ok(b.messages.at(-1).content.includes(extra));
      assert.ok(!b.messages[0].content.includes('{{'));
    }
    assert.equal(orders.size, 6);
  }
});

function sample() {
  const source = { sections: sections.map(({ name }, i) => ({ name, contentIndex: sections.length - i - 1 })) };
  const content = sections.map(({ text }) => ({ type: 'text', text })).reverse();
  return [
    { type: 'session', delegationDepth: 0 },
    { type: 'system/message', data: { turn: 1, step: 1, message: { source, content } } },
    { type: 'user/message', data: { source: { kind: 'runtime-context', sections: [{ text: 'PRIVATE' }] } } },
    { type: 'request/header', data: { header: { config: { model, provider: 'wb-proxy' }, tools: fixture.tools } } },
    { type: 'tool/call', data: { turn: 1, step: 1, name: 'skill', arguments: '{"name":"computer-use"}', callId: 's' } },
    { type: 'tool/result', data: { message: { isError: false, toolCallId: 's', content: [{ text: fixture.skill }] } } },
    { type: 'tool/call', data: { turn: 1, step: 2, name: 'run_code', callId: 'rc' } },
    { type: 'tool/ptc-dispatch', data: { rootCallId: 'rc', name: 'fl_bash', isError: false,
      arguments: { command: 'powershell -Command "$p=Get-Process"' },
      content: [{ text: '[stderr]\n    + CategoryInfo : ParserError: PRIVATE' }] } },
    { type: 'turn/end' },
  ];
}

test('replay keeps only measurements and associates PTC with its first turn root', () => {
  const events = sample();
  const row = summarize(events, original);
  assert.equal(row.observed.afterSkill, 'run_code');
  assert.equal(row.observed.firstShellHint, 'powershell-quoting');
  assert.equal(row.snapshotChars, replacementContext(['PRIVATE', shortNote]).length);
  assert.ok(!JSON.stringify(row).includes('PRIVATE'));
  events[7].data.rootCallId = 'unrelated';
  assert.equal(summarize(events, original).observed.usedShell, false);
  events[5].data.message.isError = true;
  assert.equal(summarize(events, original).snapshotChars, null);
});

test('replay excludes child sessions, mismatched rules and non-Web prompts', () => {
  for (const change of [
    events => { events[0].delegationDepth = 1; },
    events => { events[1].data.message.content[0].text = 'old rules'; },
    events => { events[1].data.message.content[1].text = ''; },
    events => { events[3].data.header.tools = [{ name: 'run_code' }]; },
  ]) {
    const events = sample();
    change(events);
    assert.equal(summarize(events, original), undefined);
  }
});

test('archived labels follow the schedule and incomplete pairs fail closed', () => {
  const rows = readFileSync(new URL('./wb-proxy-20261223.jsonl', import.meta.url), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  const schedule = plan(fixture, original);
  for (const [i, row] of rows.entries()) {
    const { arm, task, preset } = schedule[i];
    assert.deepEqual([row.n, row.arm, row.task, row.preset], [i + 1, arm, task, preset === PRESET_IDS[0] ? 'lean' : 'balance']);
    assert.ok(row.calls.length > 0);
  }
  assert.deepEqual(report(rows).map(r => r.pass), [10, 9, 12]);
  assert.throws(() => report(rows.slice(1)));
  assert.throws(() => report([rows[1], ...rows.slice(1)]));
});

test('stability pairs swap order on each repeat of the same prompt and preset', () => {
  const rows = schedule();
  assert.equal(rows.length, 240);
  const first = new Map();
  for (let i = 0; i < rows.length; i += 2) {
    const { n, arm, ...cell } = rows[i];
    assert.equal(n, i + 1);
    assert.deepEqual(rows[i + 1], { ...cell, n: i + 2, arm: arm === 'guidance' ? 'after-sdk' : 'guidance' });
    const { variant, preset, task } = cell;
    assert.ok(variants[variant][task]);
    const key = [variant, preset, task].join('/');
    const orders = first.get(key) ?? [];
    assert.notEqual(orders.at(-1), arm);
    orders.push(arm);
    first.set(key, orders);
  }
  assert.equal(first.size, 36);
  for (const [key, orders] of first) assert.equal(orders.length, key.startsWith('original/') ? 6 : 2);
  for (const variant of Object.values(variants)) assert.equal(variant.repair, variant.powershell);
  for (let round = 1; round <= 10; round++) {
    const batch = rows.filter(r => r.round === round);
    assert.equal(new Set(batch.map(r => [r.preset, r.task, r.arm].join('/'))).size, 24);
    assert.equal(batch.filter(r => r.n % 2 && r.arm === 'guidance').length, 6);
  }
});

test('paired comparisons use arm labels, including reversed order and ties', () => {
  const rows = schedule().map(r => ({ ...r, calls: [{}], decision: 'pass', input: 10, cached: 8, output: 5, ms: 10 }));
  for (const i of [0, 3, 5, 6, 7]) rows[i].decision = 'invalid-js';
  assert.deepEqual(compare(pairRows(rows).slice(0, 4)),
    { pairs: 4, current: 1, moved: 2, currentOnly: 1, movedOnly: 2, both: 0, neither: 1 });
  assert.equal(exactP(0, 0), 1);
  assert.equal(exactP(4, 4), 1);
  assert.equal(exactP(6, 0), 0.03125);
  assert.equal(exactP(1, 7), 18 / 256);
  assert.equal(exactP(7, 1), exactP(1, 7));
  assert.throws(() => pairRows(rows.slice(1)));
  assert.throws(() => pairRows([rows[1], ...rows.slice(1)]));
  for (const invalid of [{ decision: 'unrated' }, { cached: 11 }, { ms: null }, { calls: [] }]) {
    assert.throws(() => pairRows([{ ...rows[0], ...invalid }, ...rows.slice(1)]));
  }
  const second = { ...rows[1], input: 30, cached: 0, ms: 20 };
  assert.deepEqual(usage([rows[0], second]), { input: 40, cached: 8, hit: '20.00%', output: 10, ms: 30, medianMs: 15 });
});

test('archived stability results reconcile by request, pair, and task', () => {
  const rows = jsonLines(new URL('./wb-proxy-stability-20261223.jsonl', import.meta.url));
  const pairs = pairRows(rows);
  assert.deepEqual(compare(pairs),
    { pairs: 120, current: 104, moved: 103, currentOnly: 6, movedOnly: 5, both: 98, neither: 11 });
  const first = compare(pairs.filter(p => p.task !== 'repair'));
  assert.deepEqual([first.pairs, first.current, first.moved], [100, 84, 86]);
  const scores = Object.keys(prompts).map(task => {
    const group = compare(pairs.filter(p => p.task === task));
    return [group.current, group.moved];
  });
  assert.deepEqual(scores, [[20, 20], [20, 20], [20, 19], [4, 7], [20, 17], [20, 20]]);
  const { input, cached, output } = usage(rows);
  assert.deepEqual([input, cached, output], [3691024, 3333376, 65351]);
});
