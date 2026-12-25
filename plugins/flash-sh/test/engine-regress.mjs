#!/usr/bin/env node
// #165 / #166 引擎回归探针（独立脚本，不加入 test/run.mjs 的默认全绿检查）。
// 用法：node test/engine-regress.mjs [flash-sh 可执行文件] [--json]
// 默认取 FLASH_SH_TEST_BIN，再默认随包 vendor/win32-x64/flash-sh.exe。
// 说明：随包 1.1.4 已知在 #165 命令替换（BA CF）与 #166 grep / GBK 相关用例上失败；
// 本探针如实报告失败并以非 0 退出，不掩盖已知问题，也不引入未发布二进制。
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const json = process.argv.includes('--json');
const argv = process.argv.slice(2).filter((a) => a !== '--json');
const bin = path.resolve(argv[0] || process.env.FLASH_SH_TEST_BIN || path.join(here, '..', 'vendor', 'win32-x64', 'flash-sh.exe'));
if (!fs.existsSync(bin)) {
  console.error('engine-regress：找不到可执行文件 ' + bin);
  process.exit(2);
}
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-engine-regress-'));
const gbkDir = path.join(root, 'gbk');
fs.mkdirSync(gbkDir);
// #165：真实单文件 合并.txt（UTF-8 / Unicode 文件名）+ GBK 字节模式文件。
fs.writeFileSync(path.join(gbkDir, '\u5408\u5e76.txt'), 'x\n');
fs.writeFileSync(path.join(root, 'target.bin'), Buffer.concat([
  Buffer.from('nomatch\n'),
  Buffer.from([0xba, 0xcf]), Buffer.from(' MARK\n'),
  Buffer.from('tail\n'),
]));
fs.writeFileSync(path.join(root, 'pattern.bin'), Buffer.from([0xba, 0xcf, 0x0a]));
fs.writeFileSync(path.join(root, 'valid-target.txt'), Buffer.from('alpha\n\u5408\u5e76\nomega\n', 'utf8'));
fs.writeFileSync(path.join(root, 'valid-pattern.txt'), Buffer.from('\u5408\u5e76\n', 'utf8'));
fs.writeFileSync(path.join(root, 'replacement-target.txt'), Buffer.from('x \ufffd y\n', 'utf8'));
fs.writeFileSync(path.join(root, 'replacement-pattern.txt'), Buffer.from('\ufffd\n', 'utf8'));

const run = (cmd, cwd = root) => {
  const r = spawnSync(bin, ['--timeout', '10', '-c', cmd], {
    cwd, env: process.env, windowsHide: true, encoding: null, timeout: 15000,
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout || Buffer.alloc(0), stderr: r.stderr || Buffer.alloc(0), error: r.error };
};
const text = (b) => b.toString('utf8');
const expOut = (title, cmd, expectedOut, expectedStatus, cwd) => ({
  title, cmd, cwd,
  check(r) {
    const got = text(r.stdout);
    const ok = !r.error && r.status === expectedStatus && r.stdout.equals(Buffer.from(expectedOut)) && r.stderr.length === 0;
    return { ok, detail: 'rc=' + r.status + ' stdout=' + JSON.stringify(got) + ' stderr=' + JSON.stringify(text(r.stderr)) };
  },
});
const cases = [
  // #165：管道透传不受影响；命令替换必须保留原始字节；合法 UTF-8 不受影响。
  expOut('#165 管道传递 BA CF', "printf '\\272\\317' | base64 -w0", 'us8=', 0),
  expOut('#165 命令替换保留 BA CF', "x=$(printf '\\272\\317'); printf '%s' \"$x\" | base64 -w0", 'us8=', 0),
  expOut('#165 从文件读入变量保留 BA CF', 'x=$(<pattern.bin); printf \'%s\' "$x" | base64 -w0', 'us8=', 0),
  expOut('#165 命令替换合法 UTF-8 对照', "x=$(printf '\\345\\220\\210'); printf '%s' \"$x\" | base64 -w0", '5ZCI', 0),
  // #166：内建 grep 的普通模式、-F、-f 文件、-f - 一致性，以及真实未命中与合法 UTF-8 对照。
  expOut('#166 grep 命令行普通模式', 'p=$(cat pattern.bin); grep -c "$p" target.bin', '1\n', 0),
  expOut('#166 grep -F 固定字符串', 'p=$(cat pattern.bin); grep -F -c "$p" target.bin', '1\n', 0),
  expOut('#166 grep 直接传入原始模式，不依赖命令替换', "grep -c $'\\272\\317' target.bin", '1\n', 0),
  expOut('#166 grep -f 文件', 'grep -f pattern.bin -c target.bin', '1\n', 0),
  expOut('#166 grep -f - 标准输入', 'grep -f - -c target.bin < pattern.bin', '1\n', 0),
  expOut('#166 grep 合法 UTF-8 命令行对照', 'p=$(cat valid-pattern.txt); grep -c "$p" valid-target.txt', '1\n', 0),
  expOut('#166 grep -F -f 合法 UTF-8 对照', 'grep -F -f valid-pattern.txt -c valid-target.txt', '1\n', 0),
  expOut('#166 grep -f - 合法 UTF-8 对照', 'grep -f - -c valid-target.txt < valid-pattern.txt', '1\n', 0),
  expOut('#166 grep 合法 U+FFFD 对照', 'p=$(cat replacement-pattern.txt); grep -c "$p" replacement-target.txt', '1\n', 0),
  expOut('#166 grep 真实未命中（非 UTF-8 模式）', 'p=$(cat pattern.bin); grep -c "$p" valid-target.txt', '0\n', 1),
  expOut('#166 grep 真实未命中（合法模式）', 'grep -F -c "no-such-pattern" valid-target.txt', '0\n', 1),
  // #165 的最终目标是能找到文件。不能用 TESTF=1 作为通过条件，或假定所有 Windows 都使用 CP936。
  expOut('#165 内建 ls 输出 UTF-8 文件名并可用于 test -f', 'f=$(ls -1); printf \'%s\' "$f" | base64 -w0; printf \'\\n\'; test -f "$f"; printf \'TESTF=%s\\n\' "$?"', '5ZCI5bm2LnR4dA==\nTESTF=0\n', 0, gbkDir),
  expOut('#165 CP936 文件名字节在命令替换中保持原样', "f=$(printf '\\272\\317\\262\\242.txt'); printf '%s' \"$f\" | base64 -w0", 'us+yoi50eHQ=', 0, gbkDir),
  expOut('#165 CP936 文件名可直接用于 test -f', "f=$(printf '\\272\\317\\262\\242.txt'); test -f \"$f\"", '', 0, gbkDir),
  expOut('#165 已知 CP936 时显式转码后可用于 test -f', "f=$(printf '\\272\\317\\262\\242.txt' | node -e \"process.stdout.write(new TextDecoder('gbk').decode(require('node:fs').readFileSync(0)))\"); test -f \"$f\"", '', 0, gbkDir),
];
if (process.platform === 'win32') {
  const native = spawnSync('cmd.exe', ['/d', '/c', 'dir /b'], { cwd: gbkDir, windowsHide: true, timeout: 10000 });
  if (native.status !== 0 || !native.stdout?.length) throw new Error('cmd.exe dir /b 读取对照文件失败');
  const raw = native.stdout.toString('latin1').replace(/[\r\n]+$/, '');
  const expected = Buffer.from(raw, 'latin1').toString('base64');
  cases.push(expOut('#165 cmd 原生输出字节保真', 'f=$(cmd.exe /d /c dir /b); printf \'%s\' "$f" | base64 -w0', expected, 0, gbkDir));
  cases.push(expOut('#165 cmd 原生文件名可直接用于 test -f', 'f=$(cmd.exe /d /c dir /b); test -f "$f"', '', 0, gbkDir));
}

const results = [];
for (const c of cases) {
  let r;
  try { r = run(c.cmd, c.cwd || root); }
  catch (error) { r = { status: null, stdout: Buffer.alloc(0), stderr: Buffer.from(String(error)), error }; }
  let verdict;
  try { verdict = c.check(r); } catch (error) { verdict = { ok: false, detail: 'check failed: ' + error }; }
  results.push({ title: c.title, cmd: c.cmd, ok: verdict.ok, detail: verdict.detail });
}
try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
const passed = results.filter((r) => r.ok).length;
if (json) {
  console.log(JSON.stringify({ bin, sha256, passed, total: results.length, results }, null, 2));
} else {
  console.log('engine-regress：' + bin);
  console.log('sha256=' + sha256);
  for (const r of results) console.log((r.ok ? '  PASS ' : '  FAIL ') + r.title + (r.ok ? '' : '  ' + r.detail));
  console.log('engine-regress：' + passed + '/' + results.length + ' 通过' + (passed === results.length ? '' : '（失败项如实报告，不掩盖随包已知问题）'));
}
process.exit(passed === results.length ? 0 : 1);
