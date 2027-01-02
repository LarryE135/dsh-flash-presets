// JS caller only. Substitute spawn before loading the caller and use an in-memory job registry.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test, after } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobs-js-'));
const bin = 'JS_ONLY_FIXTURE';
const starts = [];
const originalSpawn = childProcess.spawn;
let chunks = [];
childProcess.spawn = (file, argv, opts) => {
  assert.equal(file, bin);
  assert.equal(opts.windowsHide, true);
  starts.push({ argv, cwd: opts.cwd });
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null,
  });
  setImmediate(() => {
    for (const [stream, data] of chunks) child[stream].write(data);
    child.stdout.end();
    child.stderr.end();
    child.exitCode = 7;
    child.emit('exit', 7, null);
    child.emit('close', 7, null);
  });
  return child;
};
syncBuiltinESMExports();
after(() => {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
  fs.rmSync(dir, { recursive: true, force: true });
});
const mod = await import('../lib/index.js');
const config = overrides => mod.resolveConfig({ enabled: true, approval: 'off', allowNonWindows: true, ...overrides }, {});
const agent = { id: 'owner', session: { id: 'owner', cwd: dir } };
const args = { command: 'fixture', workdir: dir, run_in_background: true };
const controls = (name, owner) => owner === agent && ['job_output', 'job_kill'].includes(name) ? { name } : undefined;
function fixture(get = controls, cfg) {
  const runs = [];
  const jobs = {
    start(spec) {
      const log = { stdout: '', stderr: '' };
      const handle = spec.run({ id: 'j', append: (text, { channel }) => { log[channel] += text; } });
      runs.push({ spec, log, done: handle.done });
      return 'j';
    },
    kill() {}, wait() { return runs.at(-1).done; }, detach() {}, read() { return { chunks: [] }; }, remove() {},
  };
  const services = { jobs, tools: { get } };
  const tool = mod.toolDefinition({ get: name => services[name] }, config(cfg), bin);
  return { tool, runs };
}

test('F06 — check both controls for this agent at admission, including removal during preparation', async () => {
  assert.equal(config({}).promoteOnTimeout, false);
  const begin = starts.length;
  for (const lookup of [
    () => undefined,
    (name, owner) => name === 'job_kill' && controls(name, owner),
    (name, owner) => name === 'job_output' && controls(name, owner),
    (name, owner) => owner?.id === 'different-owner' && { name },
    () => { throw new Error('registry detached'); },
  ]) {
    const { tool, runs } = fixture(lookup, { promoteOnTimeout: true });
    await assert.rejects(tool.execute(args, { agent }), /job_output.*job_kill/);
    assert.equal(runs.length, 0);
  }
  const { tool, runs } = fixture();
  const other = { ...agent, id: 'another', ctx: { get: name => name === 'tools' ? { get: controls } : undefined } };
  await assert.rejects(tool.execute(args, { agent: other }), /job_output.*job_kill/);
  assert.equal(runs.length, 0);
  let lookups = 0;
  const changed = fixture((name, owner) => ++lookups <= 2 && controls(name, owner));
  await assert.rejects(changed.tool.execute(args, { agent }), /job controls changed/);
  assert.equal(changed.runs.length, 0);
  assert.equal(starts.length, begin);

  const restricted = fixture(() => undefined, { promoteOnTimeout: true });
  const foreground = await restricted.tool.execute({ command: args.command, workdir: dir }, { agent });
  assert.equal(foreground.exitCode, 7);
  assert.equal(restricted.runs.length, 0);
  const ticket = await tool.execute(args, { agent });
  assert.equal(ticket.jobId, 'j');
  assert.equal(runs[0].spec.owner, agent.id);
  assert.equal((await runs[0].done).exitCode, 7);
  assert.equal(starts.length, begin + 2);
});

test('F07 — tiny UTF-8 limits reserve room for recovery paths without increasing inline data', async () => {
  for (const [limit, encoding, pair] of [[1, 'utf-8'], [64, 'utf-8'], [1, 'raw'], [1, 'utf-8', true], [512, 'utf-8']]) {
    const { tool, runs } = fixture(controls, { maxOutputBytes: limit });
    const output = 'Q' + '示'.repeat(26);
    const error = 'E'.repeat(79);
    const expectedStreams = [['stdout', output]];
    if (pair) expectedStreams.push(['stderr', error]);
    chunks = pair ? [['stdout', 'Q'], ['stdout', output.slice(1)], ['stderr', error]] : expectedStreams;
    try {
      await tool.execute({ ...args, encoding }, { agent });
      const { spec, log, done } = runs[0];
      const status = await done;
      assert.equal(status.exitCode, 7);
      const delta = log.stdout + (log.stderr ? '\n[stderr]\n' + log.stderr : '');
      const rendered = delta + '\n[status: ' + status.status + ', ' + status.detail + ']';
      assert.ok(Buffer.byteLength(rendered) <= spec.outputLimitBytes, rendered);
      if (limit === 512) {
        assert.equal(delta, output);
        assert.equal(mod.spillUsage().used, 0);
        continue;
      }
      assert.ok(!delta.includes(output));
      const paths = delta.split('\n');
      const base = paths.find(line => line.includes('raw in '))?.match(/ in (.*):$/)?.[1];
      for (const [channel, expected] of expectedStreams) {
        const name = paths.find(p => p.endsWith('.' + channel + '.log'));
        assert.ok(name, rendered);
        const file = base ? path.join(base, name) : name;
        assert.equal(fs.readFileSync(file, 'utf8'), expected);
      }
    } finally {
      mod.cleanupSessionSpill(agent.session);
      chunks = [];
    }
    assert.equal(mod.spillUsage().used, 0);
  }
});

test('F08 — /tmp accepts native and slash-drive paths, preserving the requested subdirectory', async () => {
  const resolve = (workdir, tmp) => mod.resolveWorkdir(workdir, 'C:\\work', 'C:\\work', 'win32', tmp);
  for (const tmp of ['F:\\tmp root', 'F:/tmp root', '/F/tmp root', '/f/tmp root']) {
    assert.equal(resolve('/tmp', tmp), resolve(tmp, tmp));
    assert.equal(resolve('/tmp/child', tmp), 'F:\\tmp root\\child');
  }
  assert.throws(() => resolve('/tmp', '/unknown/path'), /ambiguous/);
  assert.throws(() => resolve('/tmp', '\\\\remote\\share'), /network share/);
  if (process.platform !== 'win32') return;
  const names = ['TMPDIR', 'TMP', 'TEMP'];
  const saved = names.map(name => process.env[name]);
  const { tool, runs } = fixture();
  fs.mkdirSync(path.join(dir, 'child'));
  try {
    for (const name of names) {
      for (const k of names) delete process.env[k];
      for (const temp of [dir, dir.replace(/^([A-Za-z]):/, '/$1').replaceAll('\\', '/')]) {
        process.env[name] = temp;
        for (const workdir of [temp, '/tmp', '/tmp/child']) {
          const before = starts.length;
          await tool.execute({ command: 'fixture', workdir, run_in_background: false, timeoutMs: 1600 }, { agent });
          assert.equal(starts.length, before + 1);
          assert.equal(path.relative(workdir === '/tmp/child' ? path.join(dir, 'child') : dir, starts.at(-1).cwd), '');
          assert.deepEqual(starts.at(-1).argv, ['--timeout', '1.6', '-c', 'fixture']);
        }
      }
    }
  } finally {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
  }
  assert.equal(runs.length, 0);
});
