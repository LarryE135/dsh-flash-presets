#!/usr/bin/env node
// node --test scripts/test-ab-run.mjs
// 可选 AB_TEST_DUMPS=<目录>，各版本子目录存放 base.yml 和 treat.yml 两份真实 --dump-config stdout。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const win = process.platform === 'win32';
const bash = process.env.AB_TEST_BASH || (win
  ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe')
  : '/bin/bash');
const posix = file => !win ? file : file.replaceAll('\\', '/').replace(/^([a-z]):/i, (_, d) => '/' + d.toLowerCase());
const base = 'presets/flash-lean-ptc-v3-5.patch.yml';
const balance = 'presets/flash-lean-ptc-v3-5-balance.patch.yml';
const cli = String.raw`#!/usr/bin/env bash
set -eu
dump=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dump-config) dump=1 ;;
    --patch) shift; overlay="$1" ;;
  esac
  shift
done
case "$overlay" in
  */base.overlay.yml) arm=base ;;
  */treat.overlay.yml) arm=treat ;;
  *) exit 71 ;;
esac
if [ "$dump" = 1 ]; then
  echo "$arm" >> "$FIX/dumps"
  case "$MODE" in
    host) cat "$SAMPLE/$arm.yml" ;;
    registered)
      printf '%s\n' '- id: preset-example' "  name: '@deepseek-ai/dsh-agent-preset'" '  config:' '    plugins:'
      sed 's/^/      /' "$overlay" ;;
    disabled) sed '/^- id: system-prompt/a\
  disabled: true' "$overlay" ;;
    dynamic) sed '/^- id: system-prompt/a\
  disabled: !!js process.env.UNRESOLVED' "$overlay" ;;
    wrong-plugin) sed 's/dsh-system-prompt/dsh-agent-preset/' "$overlay" ;;
    duplicate) cat "$overlay" "$overlay" ;;
    same) cat "$FIX/out/overlays/base.overlay.yml" ;;
    altered) sed 's/Verify, don/Ignore, don/' "$overlay" ;;
    failed) cat "$overlay"; if [ "$arm" = treat ]; then exit 3; fi ;;
    empty) echo '[]' ;;
    *) cat "$overlay" ;;
  esac
  exit 0
fi
echo "$arm" >> "$FIX/calls"
mkdir -p deliverables
echo "result $arm" > deliverables/result.txt
echo '{"type":"status","usage":{"totalTokens":47}}'
ledger="$FIX/out/runs.jsonl"
case "$MODE/$arm" in
  model/base) exit 7 ;;
  write/base) mv "$ledger" "$ledger.saved"; mkdir "$ledger" ;;
  truncated/treat) : > "$ledger" ;;
  replaced/treat) echo '{"rep":1,"arm":"treat","task":"T1","exit":0}' > "$ledger" ;;
esac
echo '{"type":"final"}'
`;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out');
  const put = (rel, data) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { mode: 0o700 });
    return posix(file);
  };
  const lines = rel => {
    const file = path.join(dir, rel);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).filter(Boolean) : [];
  };
  put('bench/T1/任务说明.md', '离线替身');
  put('bench/T2/readme.txt', '没有题面');
  put('cli', cli);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  // 只传运行工具所需的环境，不继承登录信息、真实 DSH 目录或用户的评分命令。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(systemroot|comspec|windir|pathext|node_options|dsh_js_yaml|lang|lc_all)$/i.test(key)));
  const gitBin = path.dirname(bash);
  const dirs = win ? [gitBin, path.resolve(gitBin, '../usr/bin')] : ['/usr/bin', '/bin'];
  Object.assign(env, {
    PATH: [...dirs, path.dirname(process.execPath)].join(path.delimiter),
    DSH_BIN: posix(path.relative(repo, path.join(dir, 'cli'))), FIX: posix(dir),
    HOME: posix(home), USERPROFILE: home,
    DSH_HOME: path.join(home, '.dsh'), DSH_AGENTS_HOME: path.join(home, '.agents'),
    TEMP: dir, TMP: dir, TMPDIR: dir,
  });
  function run(mode, { tasks = 'T1', reps = '1', treat = balance, sample = '', score = '' } = {}) {
    const result = spawnSync(bash, ['--noprofile', '--norc', 'scripts/ab-run.sh',
      '--treat', treat, '--bench', posix(path.join(dir, 'bench')), '--tasks', tasks,
      '--reps', reps, '--out', posix(out)], {
      cwd: repo, windowsHide: true, timeout: 60000, encoding: 'utf8',
      env: { ...env, MODE: mode, SAMPLE: posix(sample), SCORE_CMD: score },
    });
    assert.ifError(result.error);
    assert.notEqual(result.status, null);
    return { rc: result.status, log: result.stdout + result.stderr, calls: lines('calls'), dumps: lines('dumps') };
  }
  const records = () => lines('out/runs.jsonl').map(line => JSON.parse(line));
  return { run, put, out, records };
}

test('AX01 空目录可用，失败和正常参数重试均保全账本、覆盖层和答卷', t => {
  const { run, out, records } = fixture(t);
  fs.mkdirSync(out);
  const ok = run('normal', { score: 'test -f "{deliverables}/result.txt" && echo {task}' });
  assert.equal(ok.rc, 0, ok.log);
  assert.deepEqual(ok.calls, ['base', 'treat']);
  assert.match(ok.log, /base 规则 13 条，treat 规则 4 条/);
  assert.deepEqual(records().map(r => [r.arm, r.exit, r.tokens, r.turns, r.final, r.score]),
    ['base', 'treat'].map(arm => [arm, 0, 47, 1, 'final', 'T1']));
  const snapshot = () => fs.readdirSync(out, { recursive: true }).sort().map(rel => {
    const file = path.join(out, rel);
    return [rel, fs.statSync(file).isFile() && fs.readFileSync(file)];
  });
  const before = snapshot();
  for (const treat of [base, balance]) {
    const retry = run('normal', { treat });
    assert.notEqual(retry.rc, 0, retry.log);
    assert.deepEqual(retry.calls, ok.calls);
    assert.deepEqual(retry.dumps, ok.dumps);
    assert.deepEqual(snapshot(), before);
  }
});

test('AX01 只有旧答卷也拒绝复用输出目录', t => {
  const { run, put, out } = fixture(t);
  const file = 'runs/base/T1/r1/deliverables/result.txt';
  put('out/' + file, '旧答卷');
  const result = run('normal');
  assert.notEqual(result.rc, 0, result.log);
  assert.deepEqual(result.dumps, []);
  assert.deepEqual(result.calls, []);
  assert.equal(fs.readFileSync(path.join(out, file), 'utf8'), '旧答卷');
  assert.deepEqual(fs.readdirSync(out), ['runs']);
});

for (const mode of ['registered', 'disabled', 'dynamic', 'wrong-plugin', 'duplicate', 'same', 'altered', 'failed', 'empty']) {
  test('AX02 拒绝无效转储 ' + mode, t => {
    const { run, records } = fixture(t);
    const result = run(mode);
    assert.notEqual(result.rc, 0, result.log);
    assert.ok(result.dumps.length, result.log);
    assert.deepEqual(result.calls, []);
    assert.deepEqual(records(), []);
  });
}

test('AX02 只改空白拒绝派发，规则数相同但内容不同可以重试', t => {
  const { run, put } = fixture(t);
  const same = run('normal', { treat: put('same.yml', fs.readFileSync(path.join(repo, base), 'utf8')
    .replace('Turn budget,', 'Turn  budget,')) });
  assert.notEqual(same.rc, 0, same.log);
  assert.deepEqual(same.calls, []);
  const variant = put('variant.yml', fs.readFileSync(path.join(repo, base), 'utf8')
    .replace('Target <=20 turns', 'Target <=15 turns'));
  const ok = run('normal', { treat: variant });
  assert.equal(ok.rc, 0, ok.log);
  assert.match(ok.log, /base 规则 13 条，treat 规则 13 条/);
  assert.deepEqual(ok.calls, ['base', 'treat']);
});

test('AX03 后一题缺题面、空题面或计划为空均不派发', t => {
  const { run, put } = fixture(t);
  for (const tasks of ['T1,T2', 'T2', ' , ', 'T1,T1']) {
    const fail = run('normal', { tasks });
    assert.notEqual(fail.rc, 0, fail.log);
    assert.deepEqual(fail.calls, []);
    assert.deepEqual(fail.dumps, []);
    put('bench/T2/任务说明.md', '  \n');
  }
});

test('AX03 事件文件无法打开时传播子进程故障', t => {
  const { run, put, records } = fixture(t);
  put('bench/T1/events.jsonl/blocked', '');
  const result = run('normal');
  assert.notEqual(result.rc, 0, result.log);
  assert.deepEqual(result.dumps, ['base', 'treat']);
  assert.deepEqual(result.calls, []);
  assert.deepEqual(records(), []);
  assert.doesNotMatch(result.log, /^结果：/m);
});

test('AX03 模型错误按原退出码留档，继续交错派发后续题目', t => {
  const { run, put, records } = fixture(t);
  put('bench/T2/任务说明.md', '第二题');
  const result = run('model', { tasks: 'T1,T2', reps: '2' });
  assert.equal(result.rc, 0, result.log);
  assert.deepEqual(records().map(r => [r.rep, r.task, r.arm, r.exit, r.final]),
    [1, 2].flatMap(rep => ['T1', 'T2'].flatMap(task =>
      [[rep, task, 'base', 7, 'nofinal'], [rep, task, 'treat', 0, 'final']])));
});

for (const [mode, count] of [['write', 1], ['score', 1], ['truncated', 2], ['replaced', 2]]) {
  test('AX03 脚本或账本故障必须非零退出 ' + mode, t => {
    const { run, out } = fixture(t);
    const result = run(mode, { score: mode === 'score' ? 'echo invalid; exit 9' : '' });
    assert.notEqual(result.rc, 0, result.log);
    assert.equal(result.calls.length, count, result.log);
    assert.doesNotMatch(result.log, /^结果：/m);
    assert.ok(fs.existsSync(path.join(out, 'runs/base/T1/r1/deliverables/result.txt')));
  });
}

if (process.env.AB_TEST_DUMPS) {
  const root = path.resolve(process.env.AB_TEST_DUMPS);
  for (const version of fs.readdirSync(root)) {
    test('AX02 真实宿主配置回放 ' + version, t => {
      const { run, records } = fixture(t);
      const result = run('host', { sample: path.join(root, version) });
      assert.equal(result.rc, 0, result.log);
      assert.match(result.log, /base 规则 13 条，treat 规则 4 条/);
      assert.equal(records().length, 2);
    });
  }
}
