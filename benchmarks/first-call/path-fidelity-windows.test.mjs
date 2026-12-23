// 只运行手写的固定只读探针，覆盖带空格中文文件名、去空格干扰文件与多参数保真。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { childEnv } from '../../lib/fl-bash.js';

const exe = fileURLToPath(new URL('../../vendor/win32-x64/flash-sh.exe', import.meta.url));

test('Windows flash-sh preserves spaces and argument order with Chinese filenames and decoys', {
  skip: process.platform !== 'win32' && 'Windows only',
}, t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-path-fidelity-'));
  const files = [
    ['测试 记录.txt', '带空格内容'],
    ['测试记录.txt', '去空格干扰内容'],
    ['测试  记录.txt', '双空格内容'],
    ['左 记录.txt', '左侧内容'],
    ['右 记录.txt', '右侧内容'],
  ];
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

  const env = { ...childEnv(), TEMP: dir, TMP: dir, TMPDIR: dir, PYTHONIOENCODING: 'utf-8' };
  const run = (command, cwd = tmpdir()) => execFileSync(exe, ['-c', command], {
    cwd, env, encoding: 'utf8', windowsHide: true, timeout: 15000,
  }).trim();
  const readOne = `python -c 'import sys; print(open(sys.argv[1], encoding="utf-8").read())'`;

  // 三个文件均存在。删去或合并空格仍能成功打开文件，须核对读到的内容。
  assert.equal(run(`${readOne} "/tmp/测试 记录.txt"`), '带空格内容');
  assert.equal(run(`${readOne} "/tmp/测试记录.txt"`), '去空格干扰内容');
  assert.equal(run(`${readOne} "/tmp/测试  记录.txt"`), '双空格内容');

  // 两个带空格与中文的路径必须保持为两个独立参数并按传入顺序读取。
  const readTwo = `python -c 'import sys; print(len(sys.argv) - 1, *[open(f, encoding="utf-8").read() for f in sys.argv[1:]], sep="|")'`;
  assert.equal(
    run(`${readTwo} "/tmp/左 记录.txt" "/tmp/右 记录.txt"`),
    '2|左侧内容|右侧内容',
  );
  const driveDir = dir.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
  if (/^\/[a-z]\//.test(driveDir)) {
    env.PROBE_DIR = driveDir;
    assert.equal(
      run(`${readTwo} "$PROBE_DIR/左 记录.txt" "/tmp/右 记录.txt"`),
      '2|左侧内容|右侧内容',
    );
  }

  // 使用工作目录下的相对路径，反转传入顺序。
  assert.equal(
    run(`${readTwo} "右 记录.txt" "左 记录.txt"`, dir),
    '2|右侧内容|左侧内容',
  );
});
