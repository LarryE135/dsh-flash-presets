#!/usr/bin/env node
// #165 / #166 引擎回归。直接验证发行二进制，不经过工具输出层。
// 用法：node test/engine-regress.mjs [flash-sh 可执行文件] [--json]
// 默认取 FLASH_SH_TEST_BIN，再默认随包 vendor/win32-x64/flash-sh.exe。
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const json = process.argv.includes('--json');
const argv = process.argv.slice(2).filter((a) => a !== '--json');
const source = path.resolve(argv[0] || process.env.FLASH_SH_TEST_BIN || path.join(here, '..', 'vendor', 'win32-x64', 'flash-sh.exe'));
if (!fs.existsSync(source)) {
  console.error('engine-regress：找不到可执行文件 ' + source);
  process.exit(2);
}
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
// Use the same verified runtime copy as the plugin on Windows. A volume can
// label executables as low integrity, preventing writes to the test workspace.
const bin = process.platform === 'win32'
  ? (await import('../lib/fl-bash/runtime-bin.js')).stageRuntimeBinary(source, sha256).bin
  : source;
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
fs.writeFileSync(path.join(root, 'path.jq'), 'path(.a.b)\n');
if (process.platform === 'win32') {
  fs.writeFileSync(path.join(root, 'arithmetic.sh'), '((n = 1 +\r\n 2))\r\necho $((n +\r\n 4))\r\n');
}

// jq 默认优先使用 PATH 上的外部程序。这里要逐字节检查随包实现，避免 Windows 外部 jq 的 CRLF 干扰。
const engineEnv = { ...process.env, FLASH_SH_JQ: 'builtin' };
const run = (cmd, cwd = root) => {
  const r = spawnSync(bin, ['--timeout', '10', '-c', cmd], {
    cwd, env: engineEnv, windowsHide: true, encoding: null, timeout: 15000,
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout || Buffer.alloc(0), stderr: r.stderr || Buffer.alloc(0), error: r.error };
};
const text = (b) => b.toString('utf8');
const expOut = (title, cmd, expectedOut, expectedStatus, cwd) => ({
  title, cmd, cwd,
  check(r) {
    const got = Buffer.isBuffer(expectedOut) ? r.stdout.toString('hex') : text(r.stdout);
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
  // U+10FF7F、U+10FF80 是引擎内部转义区的边界。按原始字节比较，避免 UTF-8 解码掩盖差异。
  expOut('#165 合法 U+10FF80', "v=$(printf '\\364\\217\\276\\200'); printf '%s' \"$v\"", Buffer.from('f48fbe80', 'hex'), 0),
  expOut('#165 单独的原始 80', "v=$(printf '\\200'); printf '%s' \"$v\"", Buffer.from([0x80]), 0),
  expOut('#165 U+10FF7F、U+10FF80 与原始 80 经两次替换', "v=$(printf '\\364\\217\\275\\277\\364\\217\\276\\200\\200'); w=$(printf '%s' \"$v\"); printf '%s' \"$w\"", Buffer.from('f48fbdbff48fbe8080', 'hex'), 0),
  // #166：内建 grep 的普通模式、-F、-f 文件、-f - 一致性，以及真实未命中与合法 UTF-8 对照。
  expOut('#166 grep 命令行普通模式', 'p=$(cat pattern.bin); grep -c "$p" target.bin', '1\n', 0),
  expOut('#166 grep -F 固定字符串', 'p=$(cat pattern.bin); grep -F -c "$p" target.bin', '1\n', 0),
  expOut('#166 grep 直接传入原始模式，不依赖命令替换', "grep -c $'\\272\\317' target.bin", '1\n', 0),
  expOut('#166 grep -f 文件', 'grep -f pattern.bin -c target.bin', '1\n', 0),
  expOut('#166 grep -f - 标准输入', 'grep -f - -c target.bin < pattern.bin', '1\n', 0),
  expOut('#166 grep -F -o 输出匹配到的原始字节', "grep -oF $'\\272\\317' target.bin", Buffer.from([0xba, 0xcf, 0x0a]), 0),
  expOut('#166 grep 合法 UTF-8 命令行对照', 'p=$(cat valid-pattern.txt); grep -c "$p" valid-target.txt', '1\n', 0),
  expOut('#166 grep -F -f 合法 UTF-8 对照', 'grep -F -f valid-pattern.txt -c valid-target.txt', '1\n', 0),
  expOut('#166 grep -f - 合法 UTF-8 对照', 'grep -f - -c valid-target.txt < valid-pattern.txt', '1\n', 0),
  expOut('#166 grep 合法 U+FFFD 对照', 'p=$(cat replacement-pattern.txt); grep -c "$p" replacement-target.txt', '1\n', 0),
  expOut('#166 grep 真实未命中（非 UTF-8 模式）', 'p=$(cat pattern.bin); grep -c "$p" valid-target.txt', '0\n', 1),
  expOut('#166 grep 真实未命中（合法模式）', 'grep -F -c "no-such-pattern" valid-target.txt', '0\n', 1),
  // #165 的最终目标是能找到文件。不能用 TESTF=1 作为通过条件，或假定所有 Windows 都使用 CP936。
  expOut('#165 内建 ls 输出 UTF-8 文件名并可用于 test -f', 'f=$(ls -1); printf \'%s\' "$f" | base64 -w0; printf \'\\n\'; test -f "$f"; printf \'TESTF=%s\\n\' "$?"', '5ZCI5bm2LnR4dA==\nTESTF=0\n', 0, gbkDir),
  expOut('#165 CP936 文件名字节在命令替换中保持原样', "f=$(printf '\\272\\317\\262\\242.txt'); printf '%s' \"$f\" | base64 -w0", 'us+yoi50eHQ=', 0, gbkDir),
  expOut('#165 内建 ls 返回的中文路径可直接读取', 'f=$(ls -1); test -f "$f" && cat "$f"', 'x\n', 0, gbkDir),
  // #165 已知 CP936 时显式转码后可用于 test -f
  expOut('#165 已知 CP936 时显式转码后可用于 test -f', "f=$(printf '\\272\\317\\262\\242.txt' | node -e \"process.stdout.write(new TextDecoder('gbk').decode(require('node:fs').readFileSync(0)))\"); test -f \"$f\"", '', 0, gbkDir),
  // fl-bash 1.2.0~1.2.2 回归：jq -f / --raw-output0、#27/#28 文件保护与 exec 控制流重定向、#25 静态 --check=read-only
  expOut('1.2.0 jq -f 与 path() 内建', "printf '{\"a\":{\"b\":1}}\\n' | jq -c -f path.jq", '["a","b"]\n', 0),
  expOut('1.2.0 jq --raw-output0 内建', "printf '\"ok\"\\n' | jq --raw-output0 .", 'ok\0', 0),
  expOut('1.2.1 #27/#28 ln -f 同文件不丢内容', "printf 'keep\\n' > same.txt; ln -f same.txt same.txt 2>/dev/null || true; cat same.txt", 'keep\n', 0),
  expOut('1.2.1 #27/#28 exec 重定向在 if 内持久化', "if true; then exec 3>exec-if.txt; fi; echo persisted >&3; exec 3>&-; cat exec-if.txt", 'persisted\n', 0),
  // #30：用只读目录判断复现空路径解析，不在旧版引擎上执行危险的删除命令。
  expOut('1.2.3 #30 空路径不指向当前目录', 'test -d . && ! test -d "" && ! test -e ""', '', 0),
  expOut('1.2.3 #30 cp -b 保留非空备份目录和原目标', 'mkdir dst~ && echo keep >dst~/marker && echo old >dst && echo new >src && ! cp -b src dst 2>/dev/null && cat dst~/marker dst', 'keep\nold\n', 0),
  expOut('1.2.3 #30 mv -S 备份旧目标', 'echo before >old && echo after >new && mv -S .bak new old && cat old.bak old', 'before\nafter\n', 0),
  expOut('1.2.3 #30 command exec 重定向持续有效', 'command exec 4>cmd-exec && echo line >&4 && exec 4>&- && cat cmd-exec', 'line\n', 0),
  // 1.2.4–1.2.7：在临时目录检查批量操作的最终内容，不能只看命令退出码。
  expOut('批量 cp 的备份不得覆盖同一批已复制的文件',
    'mkdir batch out && echo first >batch/item~ && echo second >batch/item && echo original >out/item && ! cp -b batch/item~ batch/item out 2>/dev/null && cat out/item~ out/item',
    'first\noriginal\n', 0),
  expOut('sed 备份不得覆盖另一份输入',
    'echo before >config && echo prior >config.bak && ! sed -i.bak s/before/after/ config ./config.bak 2>/dev/null && cat config config.bak',
    'before\nprior\n', 0),
  expOut('grep -xl 只列出整行匹配的文件', 'echo foobar >long.txt && echo foo >short.txt && grep -xl foo long.txt short.txt', 'short.txt\n', 0),
  expOut('命令替换保留大于管道容量的输出', 'x=$(printf "%0300000d" 1); echo "${#x}"', '300000\n', 0),
  expOut('local 初始化读取外层同名变量', 'x=outer; f() { local x="$x"; echo "$x"; }; f', 'outer\n', 0),
  expOut('带引号的数组追加保留参数边界和空串', 'set -- "a b" "" c; a=(); a+=("$@"); printf "<%s>\\n" "${a[@]}"', '<a b>\n<>\n<c>\n', 0),
  // 1.2.9: Windows CRLF scripts and streaming jq fallback.
  ...(process.platform === 'win32' ? [
    expOut('Windows 多行算术语句与算术展开接受 CRLF', 'source ./arithmetic.sh', '7\n', 0),
  ] : []),
  expOut('内建 jq 的 // 逐项输出有效值且跳过空值', "jq -nc '(null, 1, false, 2) // 3'", '1\n2\n', 0),
  expOut('内建 jq 的 path 将负下标转换为实际位置', "echo '[1,2,3]' | jq -c 'path(.[-1])'", '[2]\n', 0),
  {
    title: '1.2.1 #25 --check=read-only 静态只读校验（零执行）',
    cmd: '--check=read-only',
    check() {
      const rRo = spawnSync(bin, ['--check=read-only', '--json', '-c', 'echo hi | wc -c'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      const rDeny = spawnSync(bin, ['--check=read-only', '--json', '-c', 'echo pwn > should-not-exist.txt'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      const exists = fs.existsSync(path.join(root, 'should-not-exist.txt'));
      const ok = rRo.status === 0 && rDeny.status === 1 && !exists && JSON.parse(rRo.stdout).safe === true && JSON.parse(rDeny.stdout).safe === false;
      return { ok, detail: 'ro=' + rRo.status + ' deny=' + rDeny.status + ' exists=' + exists };
    },
  },
];
const skipped = [];
if (process.platform === 'win32') {
  // fl-bash 1.2.2 #29：Windows NTFS 符号链接目标正斜杠规范化（需管理员或 Developer Mode；无权限时跳过）
  const symDir = path.join(root, 'sym29');
  fs.mkdirSync(symDir);
  fs.writeFileSync(path.join(symDir, 'target.txt'), 'sym-ok\n');
  let canSymlink = false;
  try { fs.symlinkSync('target.txt', path.join(symDir, 'probe-link')); fs.rmSync(path.join(symDir, 'probe-link')); canSymlink = true; } catch {}
  if (canSymlink) {
    cases.push(expOut('1.2.2 #29 ln -s ./target.txt 在 Windows NTFS 可读', 'ln -s ./target.txt rel-link && cat rel-link', 'sym-ok\n', 0, symDir));
    cases.push(expOut('1.2.2 #29 ln -sr 跨子目录相对符号链接可读', 'mkdir -p sub && ln -sr target.txt sub/link && cat sub/link', 'sym-ok\n', 0, symDir));
  } else skipped.push('本机无 Windows 符号链接创建权限，跳过 1.2.2 #29 NTFS symlink 回归');
  const native = spawnSync('cmd.exe', ['/d', '/c', 'dir /b'], { cwd: gbkDir, windowsHide: true, timeout: 10000 });
  if (native.status !== 0 || !native.stdout?.length) throw new Error('cmd.exe dir /b 读取对照文件失败');
  const raw = Buffer.from(native.stdout.toString('latin1').replace(/[\r\n]+$/, ''), 'latin1');
  cases.push(expOut('#165 cmd 原生输出字节保真', 'f=$(cmd.exe /d /c dir /b); printf \'%s\' "$f"', raw, 0, gbkDir));
  // 由独立的 cmd.exe 判定系统码页。英文 Windows 的 dir 可能已经把中文替换为问号。
  if (raw.equals(Buffer.from('bacfb2a22e747874', 'hex'))) {
    cases.push(expOut('#165 CP936 路径可直接用于 test -f 和 cat', "f=$(printf '\\272\\317\\262\\242.txt'); test -f \"$f\" && cat \"$f\"", 'x\n', 0, gbkDir));
    cases.push(expOut('#165 CP936 路径缺失时返回 1', "f=$(printf '\\272\\317\\262\\242.txt'); test -f \"$f.missing\"", '', 1, gbkDir));
  } else skipped.push('本机 dir 未输出 CP936，跳过固定 CP936 路径查找');
  if (!raw.includes(0x3f)) {
    cases.push(expOut('#165 cmd 中文文件名可直接用于 test -f 和 cat', 'f=$(cmd.exe /d /c dir /b); test -f "$f" && cat "$f"', 'x\n', 0, gbkDir));
  } else skipped.push('本机 dir 已将中文替换为问号，跳过该文件名的查找');
  const spacedDir = path.join(root, 'spaces');
  fs.mkdirSync(spacedDir);
  fs.writeFileSync(path.join(spacedDir, 'two words.txt'), 'ok\n');
  cases.push(expOut('#165 cmd 含空格文件名可直接读取', 'f=$(cmd.exe /d /c dir /b); test -f "$f" && cat "$f"', 'ok\n', 0, spacedDir));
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
  console.log(JSON.stringify({ bin: source, sha256, passed, total: results.length, skipped, results }, null, 2));
} else {
  console.log('engine-regress：' + source);
  console.log('sha256=' + sha256);
  for (const r of results) console.log((r.ok ? '  PASS ' : '  FAIL ') + r.title + (r.ok ? '' : '  ' + r.detail));
  for (const reason of skipped) console.log('  SKIP ' + reason);
  console.log('engine-regress：' + passed + '/' + results.length + ' 通过');
}
process.exit(passed === results.length ? 0 : 1);
