// 只运行这里手写的固定探针，不接受外部命令或模型回复。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { childEnv, resolveWorkdir } from '../../lib/fl-bash.js';
import { example } from './paths.mjs';

const exe = fileURLToPath(new URL('../../vendor/win32-x64/flash-sh.exe', import.meta.url));

test('Windows flash-sh converts path arguments before native Python and Node read them', {
  skip: process.platform !== 'win32' && 'Windows only',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-argv-'));
  const names = ['a b.txt', '中文 空格.txt', 'plain.txt'];
  t.after(() => {
    for (const name of names) unlinkSync(join(dir, name));
    rmdirSync(dir);
  });
  for (const [i, name] of names.entries()) writeFileSync(join(dir, name), '内容' + i);
  const env = { ...childEnv(), TEMP: dir, TMP: dir, TMPDIR: dir, PYTHONIOENCODING: 'utf-8' };
  const run = command => execFileSync(exe, ['-c', command], {
    cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 15000,
  }).trim();
  const read = `python -c 'import sys; print(open(sys.argv[1], encoding="utf-8").read())'`;
  assert.equal(run(example), '内容0');
  assert.equal(run(read + ' "/tmp/中文 空格.txt"'), '内容1');
  assert.equal(run(read + ' /tmp/plain.txt'), '内容2');
  assert.equal(run(`node -e 'console.log(require("fs").readFileSync(process.argv[1],"utf8"))' "/tmp/中文 空格.txt"`), '内容1');
  assert.equal(run(`python -c 'import sys; print(sys.stdin.read())' < /tmp/plain.txt`), '内容2');
  assert.equal(run(`python -c 'import sys; print(*(open(f, encoding="utf-8").read() for f in sys.argv[1:]))' "/tmp/a b.txt" /tmp/plain.txt`), '内容0 内容2');
  assert.equal(resolveWorkdir('/tmp', dir, dir, 'win32', dir), dir);

  // 盘符使用本机临时目录所在的实际分区，负例只做路径计算，不打开磁盘根目录下的文件。
  const drive = dir.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
  if (/^\/[a-z]\//.test(drive) && !/["$\x60]/.test(drive)) {
    assert.equal(run(read + ' "' + drive + '/中文 空格.txt"'), '内容1');
  }
  const embedded = run(`python -c 'import os; print(os.path.abspath("/tmp/plain.txt"))'`);
  const argument = run(`python -c 'import sys; print(sys.argv[1])' /tmp/plain.txt`);
  assert.equal(resolve(embedded), join(parse(dir).root, 'tmp', 'plain.txt'));
  assert.equal(resolve(argument), join(dir, 'plain.txt'));
});
