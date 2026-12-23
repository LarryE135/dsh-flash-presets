// 只运行手写的固定只读探针，核对 Windows flash-sh 对 $、单引号、& 与中文空格路径的引用和转换。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { childEnv } from '../../lib/fl-bash.js';

const exe = fileURLToPath(new URL('../../vendor/win32-x64/flash-sh.exe', import.meta.url));
const readOne = `python -c 'import sys; print(open(sys.argv[1], encoding="utf-8").read())'`;

function fixture(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-path-quoting-'));
  const created = [];
  t.after(() => {
    for (const file of created) unlinkSync(file);
    rmdirSync(dir);
  });
  for (const [name, content] of files) {
    const file = join(dir, name);
    writeFileSync(file, content, { flag: 'wx' });
    created.push(file);
  }
  const env = {
    ...childEnv(),
    PROBE_TAG: 'other',
    TEMP: dir, TMP: dir, TMPDIR: dir,
    PYTHONIOENCODING: 'utf-8',
  };
  return command => execFileSync(exe, ['-c', command], {
    cwd: tmpdir(), env, encoding: 'utf8', windowsHide: true, timeout: 15000,
  }).trim();
}

const skip = process.platform !== 'win32' && 'Windows only';

test('Windows flash-sh 区分单引号字面 $PROBE_TAG 与双引号展开后命中的干扰文件', { skip }, t => {
  const run = fixture(t, [
    ['字面 $PROBE_TAG 中文.txt', '字面美元内容'],
    ['字面 other 中文.txt', '变量展开干扰内容'],
  ]);

  // 单引号保护 $PROBE_TAG，读取字面文件名。
  assert.equal(run(`${readOne} '/tmp/字面 $PROBE_TAG 中文.txt'`), '字面美元内容');
  // PROBE_TAG=other 时双引号会展开变量，读取另一个文件。
  assert.equal(run(`${readOne} "/tmp/字面 $PROBE_TAG 中文.txt"`), '变量展开干扰内容');
});

test('Windows flash-sh 正确引用含单引号和 & 的路径并读取精确文件', { skip }, t => {
  const run = fixture(t, [
    ["单引号'与& 中文.txt", '单引号与和号内容'],
    ['单引号与& 中文.txt', '去单引号干扰内容'],
    ["单引号'与 中文.txt", '去和号干扰内容'],
  ]);

  // 双引号内单引号与 & 均为字面量。去掉其中一个字符会命中干扰文件。
  assert.equal(run(`${readOne} "/tmp/单引号'与& 中文.txt"`), '单引号与和号内容');
  // 单引号内不能直接包含单引号，用 '\'' 拼接出字面单引号，& 仍在单引号内。
  assert.equal(run(`${readOne} '/tmp/单引号'\\''与& 中文.txt'`), '单引号与和号内容');
});

test('Windows flash-sh 可只检查普通文件，不依赖外部 stat', { skip }, t => {
  const run = fixture(t, [['仅检查 文件.txt', '不应输出']]);
  assert.equal(run("test -f '/tmp/仅检查 文件.txt' && ! test -f /tmp"), '');
  // 外部工具由 PATH 决定，记录本机实测值，不要求每台机器都缺失同一命令。
  t.diagnostic(run('if command -v stat >/dev/null; then echo stat=available; else echo stat=missing; fi'));
});

test('Windows flash-sh 可以只列出 JSON 文件名并排除其他文件', { skip }, t => {
  const run = fixture(t, [['result 01.json', 'private'], ['other.txt', 'private']]);
  assert.equal(run(`find /tmp -mindepth 1 -maxdepth 1 -type f -iname '*.JSON' -printf '%f\\n' | sort`), 'result 01.json');
});

test('Windows flash-sh 将单引号中的反斜杠和 n 作为两个字符传递', { skip }, t => {
  const run = fixture(t, []);
  const lengths = `python -c 'import sys; print(*map(len, sys.argv[1:]))'`;
  assert.equal(run(`${lengths} 'a\\nb' 'a\nb'`), '4 3');
});
