import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const repo = resolve(import.meta.dirname, '..');

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'flash-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('INSTALL-17 历史标签有一个树或文件无法读取时，不能判定兼容', t => {
  const dir = scratch(t);
  const env = { ...process.env, GIT_DIR: join(dir, 'history.git') };
  const git = (args, input) => execFileSync('git', args, { cwd: dir, env, input, encoding: 'utf8' }).trim();
  git(['init', '--bare', '--quiet', env.GIT_DIR]);
  const check = () => spawnSync(process.execPath, [join(repo, 'scripts/check-preset-compat.mjs')], { env, encoding: 'utf8' });
  const tag = (name, entry) => {
    const tree = git(['mktree', '--missing'], entry + '\n');
    git(['update-ref', 'refs/tags/' + name, tree]);
  };
  const file = git(['hash-object', '-w', '--stdin'], 'id: flash-lean-ptc-v3-5\n');
  tag('good', '100644 blob ' + file + '\tcordis.patch.yml');
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr + valid.stdout);
  const missing = '1'.repeat(file.length);
  tag('broken', '040000 tree ' + missing + '\tpresets');
  const tree = check();
  assert.equal(tree.status, 2, tree.stderr);
  assert.match(tree.stderr, /^broken\r?$/m);
  tag('broken', '100644 blob ' + missing + '\tcordis.patch.yml');
  const blob = check();
  assert.equal(blob.status, 2, blob.stderr);
  assert.match(blob.stderr, /^broken:cordis\.patch\.yml\r?$/m);
});

test('BENCH 题目编号重复、目录字段不符或整道追加题缺失均应失败', t => {
  const dir = scratch(t);
  const root = join(dir, 'benchmarks/office');
  cpSync(join(repo, 'benchmarks/office'), root, { recursive: true });
  copyFileSync(join(repo, '.gitattributes'), join(dir, '.gitattributes'));
  const check = (status, pattern) => {
    const r = spawnSync(process.execPath, [join(root, 'tools/check.mjs'), '--quiet'], { encoding: 'utf8' });
    assert.equal(r.status, status, r.stderr + r.stdout);
    if (pattern) assert.match(r.stdout, pattern);
  };
  check(0);
  const csv = join(root, 'base-v1/任务目录.csv');
  const original = readFileSync(csv, 'utf8');
  writeFileSync(csv, original.replace(/^O01,/m, 'O02,'));
  check(1, /编号重复 O02/);
  writeFileSync(csv, original.replace(/^O01,[^,]*/m, 'O01,改动题名'));
  check(1, /与 JSON 不符 title/);
  writeFileSync(csv, original);
  rmSync(join(root, 'addendum-v1/P05'), { recursive: true });
  check(1, /addendum-v1: 题目编号应为 .*P05/);
});
