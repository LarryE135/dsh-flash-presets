#!/usr/bin/env node
// 输出 UTF-8 严格校验（#164）与根进程退出后有界排空（#156）回归测试。
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const mod = await import(pathToFileURL(path.join(here, '..', 'lib', 'index.js')).href);
let passed = 0;
let failed = 0;
const ok = (cond, label, extra = '') => {
  if (cond) { passed += 1; console.log('  ✓ ' + label); }
  else { failed += 1; console.log('  ✖ ' + label + (extra ? '  ' + String(extra).slice(0, 500) : '')); }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-output-exit-'));
const cleanTmp = () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
process.on('exit', cleanTmp);
let seq = 0;
const helper = (body) => {
  seq += 1;
  const file = path.join(tmp, 'helper-' + seq + '.mjs');
  fs.writeFileSync(file, body);
  return { argv: [process.execPath, file] };
};
const runWrap = (opts) => mod.runFlashSh('x', { command: 'x', cwd: os.tmpdir(), timeoutMs: 5000, maxOutputBytes: 30000, ...opts });

console.log('fl-bash 输出解码与退出排空回归');

// ── #164 Capture 严格 UTF-8 校验 ──
{
  const c = new mod.Capture(100, 'stdout');
  c.push(Buffer.from([0xba]));
  c.push(Buffer.from([0xcf]));
  c.finish();
  const t = c.text();
  ok(c.invalidUtf8 === true && /not valid UTF-8/.test(t) && /2 raw bytes/.test(t) && t.includes('us8=') && !t.includes('\ufffd'), '跨块非法字节 BA CF：标记无效、原始长度、短输出 base64 恢复', t);

  const valid = new mod.Capture(100, 'stdout');
  const raw = Buffer.from('中文\n', 'utf8');
  for (let i = 0; i < raw.length; i++) valid.push(raw.subarray(i, i + 1));
  valid.finish();
  ok(valid.invalidUtf8 === false && valid.text() === '中文\n', '合法多字节字符逐字节跨块不误报');

  const fffd = new mod.Capture(100, 'stdout');
  fffd.push(Buffer.from([0xef, 0xbf, 0xbd]));
  fffd.finish();
  ok(fffd.invalidUtf8 === false && fffd.text() === '\ufffd', '合法 U+FFFD 不误报', JSON.stringify(fffd.text()));

  const incomplete = new mod.Capture(100, 'stderr');
  incomplete.push(Buffer.from([0xe4, 0xb8]));
  incomplete.finish();
  ok(incomplete.invalidUtf8 === true && /incomplete UTF-8 sequence at end of stream/.test(incomplete.text()), '流结束不完整多字节序列报错');

  for (const [bytes, label] of [[[0xc0, 0xaf], '过长编码'], [[0xed, 0xa0, 0x80], '代理码点'], [[0xf4, 0x90, 0x80, 0x80], '超出 U+10FFFF']]) {
    const x = new mod.Capture(100, 'stdout');
    x.push(Buffer.from(bytes));
    x.finish();
    ok(x.invalidUtf8 === true, '严格 UTF-8 拒绝：' + label, JSON.stringify(x.text()));
  }

  // 阈值 30,000 前后：仅中段非法也参与校验；路径展示与截断分开。
  const mkMiddle = (total, maxBytes = 30000) => {
    const c2 = new mod.Capture(maxBytes, 'stdout');
    const b = Buffer.alloc(total, 0x61);
    if (total > 2) b[Math.floor(total / 2)] = 0xba;
    for (let off = 0; off < b.length; off += 4096) c2.push(b.subarray(off, off + 4096));
    c2.finish();
    return c2;
  };
  const c29999 = mkMiddle(29999);
  const c30000 = mkMiddle(30000);
  const c30001 = mkMiddle(30001);
  ok(c29999.invalidUtf8 && !c29999.truncated && c29999.file && fs.statSync(c29999.file).size === 29999, '29,999 字节中段非法：未截断但落盘完整原文');
  ok(c30000.invalidUtf8 && !c30000.truncated && c30000.file && fs.statSync(c30000.file).size === 30000, '30,000 字节中段非法：阈值边界未截断且落盘完整原文');
  ok(c30001.invalidUtf8 && c30001.truncated && c30001.file && fs.statSync(c30001.file).size === 30001, '30,001 字节中段非法：截断且落盘完整原文');
  const render29999 = mod.renderResult({ exitCode: 0, stdout: c29999.text(), stderr: '', timedOut: false, truncated: false, spillPath: c29999.file });
  ok(render29999.includes(c29999.file) && !/\[output truncated/.test(render29999), '未截断时也单独展示原文路径', render29999);
  const render30001 = mod.renderResult({ exitCode: 5, stdout: c30001.text(), stderr: '', timedOut: false, truncated: true, spillPath: c30001.file });
  ok(render30001.includes(c30001.file) && /\[output truncated/.test(render30001) && /\[exit code: 5\]/.test(render30001), '截断、路径与真实退出码分别展示');
  ok(!c30001.text().includes('\ufffd') && c30001.text().includes('30001 raw bytes'), '长输出预览不出现乱码替换字符');
  for (const c3 of [c29999, c30000, c30001]) { try { fs.rmSync(c3.file, { force: true }); } catch {} }
}

// ── #164 runFlashSh 两流独立校验与恢复 ──
{
  const both = await runWrap({ wrap: helper("process.stdout.write(Buffer.from([0xba,0xcf])); process.stderr.write(Buffer.from([0xba,0xcf])); process.exitCode = 0;\n") });
  ok(both.exitCode === 0 && !both.timedOut && !both.truncated && both.stdoutInvalidUtf8 === true && both.stderrInvalidUtf8 === true, '两个流各自标记非 UTF-8，退出码保留', JSON.stringify(both));
  ok(/stdout is not valid UTF-8/.test(both.stdout) && both.stdout.includes('us8=') && !both.stdout.includes('\ufffd'), 'stdout 提示原始长度并可 base64 恢复', both.stdout);
  ok(/stderr is not valid UTF-8/.test(both.stderr) && both.stderr.includes('us8='), 'stderr 独立提示与恢复', both.stderr);

  const onlyErr = await runWrap({ wrap: helper("process.stdout.write('ok\\n'); process.stderr.write(Buffer.from([0xba,0xcf])); process.exitCode = 7;\n") });
  ok(onlyErr.exitCode === 7 && onlyErr.stdout === 'ok\n' && !onlyErr.stdoutInvalidUtf8 && onlyErr.stderrInvalidUtf8 === true, '仅 stderr 异常不影响 stdout 与退出码', JSON.stringify(onlyErr));

  const fffdRun = await runWrap({ wrap: helper("process.stdout.write(Buffer.from([0xef,0xbf,0xbd])); process.exitCode = 0;\n") });
  ok(fffdRun.exitCode === 0 && !fffdRun.stdoutInvalidUtf8 && fffdRun.stdout === '\ufffd', 'runFlashSh 中合法 U+FFFD 原样返回');

  const long = await runWrap({ maxOutputBytes: 30000, wrap: helper("const b = Buffer.alloc(40000, 0x61); b[20000] = 0xba; process.stdout.write(b); process.exitCode = 5;\n") });
  ok(long.exitCode === 5 && long.truncated === true && long.stdoutInvalidUtf8 === true && typeof long.spillPath === 'string', '长输出仅中段非法：提示无效并返回全部原文路径，退出码 5', JSON.stringify({ code: long.exitCode, truncated: long.truncated, path: long.spillPath }));
  const rawLong = fs.readFileSync(long.spillPath);
  const expected = Buffer.alloc(40000, 0x61);
  expected[20000] = 0xba;
  ok(rawLong.equals(expected) && !long.stdout.includes('\ufffd'), '落盘原文逐字节完整且预览不混入乱码');
  const renderLong = mod.renderResult(long);
  ok(renderLong.split(long.spillPath).length === 2 && !renderLong.includes('head and tail kept') && /\[output truncated/.test(renderLong) && /\[exit code: 5\]/.test(renderLong), '长输出渲染路径只显示一次，保留截断标记与退出码');
  try { fs.rmSync(long.spillPath, { force: true }); } catch {}

  // 落盘失败：打开 spill 文件抛错时不崩溃，提示无法保存并仍报告无效原因。
  const origOpen = fs.openSync;
  try {
    fs.openSync = (...args) => {
      if (args[1] === 'wx' && String(args[0]).endsWith('.stdout.log')) throw Object.assign(new Error('simulated spill open failure'), { code: 'EACCES' });
      return origOpen(...args);
    };
    const failing = await runWrap({ maxOutputBytes: 30000, wrap: helper("const b = Buffer.alloc(5000, 0x61); b[100] = 0xba; process.stdout.write(b); process.exitCode = 0;\n") });
    ok(failing.exitCode === 0 && failing.stdoutInvalidUtf8 === true && /could not be saved/.test(failing.stdout) && /could not save the full stdout/.test(failing.error ?? ''), '落盘失败：明确提示不可恢复，不崩溃且保留退出码', JSON.stringify(failing));
  } finally { fs.openSync = origOpen; }

  // 配额耗尽时复用既有 spill 限制并提示。
  mod._resetSpill({ used: mod.SPILL_TOTAL_CAP });
  try {
    const capped = await runWrap({ maxOutputBytes: 30000, wrap: helper("const b = Buffer.alloc(5000, 0x61); b[100] = 0xba; process.stdout.write(b); process.exitCode = 0;\n") });
    ok(capped.stdoutInvalidUtf8 === true && /spill cap reached/.test(capped.stdout) && /not saved \(spill cap reached\)/.test(capped.error ?? ''), 'spill 配额耗尽：提示未保存并保留退出码', JSON.stringify({ err: capped.error, out: capped.stdout }));
  } finally { mod._resetSpill({ dir: undefined, used: 0 }); }
  // 两流均小于内联原文上限，但编码后超出用户预算，第二条流仅有部分空间。
  const spillSession = {};
  mod._resetSpill({ used: mod.SPILL_TOTAL_CAP - 105 });
  try {
    const partial = await runWrap({ maxOutputBytes: 100, spillSession, wrap: helper('for (const s of [process.stdout,process.stderr]) s.write(Buffer.alloc(90, 0xba));') });
    ok(!partial.truncated && fs.readFileSync(partial.spillPath).equals(Buffer.alloc(90, 0xba)), '小预算下 Base64 放不下则落盘，同一调用的两条流不互相淘汰');
    ok(fs.readFileSync(partial.stderrSpillPath).length === 15 && partial.stderr.includes('partial raw output') && !partial.stderr.includes('full raw output saved') && !mod.renderResult(partial).includes('[full output:'), '配额只够部分原文，不能声称保存了全文');
  } finally { mod.cleanupSessionSpill(spillSession); mod._resetSpill(); }
}

// ── #164 显式 raw：即使旧码页字节碰巧是合法 UTF-8 也能无歧义地往返 ──
{
  const session = {};
  const raw = (body, opts = {}) => runWrap({ encoding: 'raw', spillSession: session, wrap: helper(body), ...opts });
  try {
    const both = await raw('process.stdout.write(Buffer.from([0xcf,0xba,0,13,10])); process.stderr.write(Buffer.from([0xba,0xcf])); process.exitCode=7;');
    ok(both.encoding === 'raw' && both.exitCode === 7 && both.stdoutBytes === 5 && both.stderrBytes === 2 &&
       !both.stdoutInvalidUtf8 && both.stderrInvalidUtf8 && Buffer.from(both.stdout, 'base64').equals(Buffer.from([0xcf, 0xba, 0, 13, 10])) &&
       Buffer.from(both.stderr, 'base64').equals(Buffer.from([0xba, 0xcf])), 'raw：合法 UTF-8、NUL、CRLF 和非法 stderr 均逐字节往返');
    const rendered = mod.renderResult(both);
    ok(rendered.includes('raw stdout (5 bytes) base64: ' + both.stdout) && rendered.includes('raw stderr (2 bytes) base64: ' + both.stderr) &&
       Object.keys(both).every(k => Object.hasOwn(mod.OUTPUT_SCHEMA.properties, k)), 'raw：结构化字段符合 schema，渲染时两条流标明字节数和 Base64');
    const edge = await raw('process.stdout.write(Buffer.alloc(2048,65)); process.stderr.write(Buffer.alloc(2049,66))');
    ok(!edge.truncated && !edge.spillPath && Buffer.from(edge.stdout, 'base64').equals(Buffer.alloc(2048, 65)) &&
       edge.stderr === '' && edge.stderrBytes === 2049 && fs.readFileSync(edge.stderrSpillPath).equals(Buffer.alloc(2049, 66)),
       'raw：2048 字节内联，2049 字节落盘，两条流独立');
    const large = await raw('process.stdout.write(Buffer.alloc(30100,0xff))');
    ok(large.truncated && large.stdout === '' && large.stdoutBytes === 30100 && large.stderrBytes === 0 &&
       fs.readFileSync(large.spillPath).equals(Buffer.alloc(30100, 0xff)) && mod.renderResult(large).split(large.spillPath).length === 2 &&
       !mod.renderResult(large).includes('head and tail kept'), 'raw：超过预算的流只给一次路径，保留原始字节');
    const small = await raw('process.stdout.write("abc")', { maxOutputBytes: 3 });
    ok(!small.truncated && small.stdout === '' && small.stdoutBytes === 3 && fs.readFileSync(small.spillPath, 'utf8') === 'abc',
       'raw：编码后的正文不能超出 maxOutputBytes');
    const synthetic = await raw('process.stderr.write("flash-sh: timed out after 5s, process tree killed"); process.exitCode=124');
    ok(!synthetic.timedOut && synthetic.exitCode === 124, '过早退出不算超时，即使脚本输出了相同时限的标记');
    const partial = await raw('setTimeout(() => { process.stderr.write("flash-sh: timed out after 0.25s, process tree killed"); process.exitCode=124; }, 250)', { timeoutMs: 250 });
    ok(partial.timedOut && partial.exitCode === 124, 'raw：真实超时标记仍从原始 stderr 识别');
    ok(partial.timeoutInfo?.stderrBytes > 0 && partial.timeoutInfo.idleMs === partial.timeoutInfo.elapsedMs, '超时诊断不把引擎写入的超时标记算成命令的新输出');
    const deliberate = await raw('process.exitCode=124');
    ok(!deliberate.timedOut && !('timeoutInfo' in deliberate), '主动 exit 124 没有超时诊断');
  } finally { mod.cleanupSessionSpill(session); }
  ok(mod.spillUsage().used === 0, 'raw：会话结束释放两条流的落盘配额');
  ok(mod.validateConfig({}).value.encoding === 'utf-8' && mod.validateConfig({ encoding: 'raw' }).value.encoding === 'raw' &&
     mod.validateConfig({ encoding: 'unknown' }).issues?.length === 1, 'encoding 配置仅接受 utf-8、raw，默认 utf-8');
}

// ── #156 退出后有界排空 ──
{
  // 确定事件顺序，不靠卡点启动系统进程。根进程在 guard 前已退出，管道在 guard 后仍占用。
  const simulate = (opts = {}) => {
    const c = Object.assign(new EventEmitter(), {
      exitCode: null, signalCode: null, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    const result = runWrap({ timeoutMs: 20, graceMs: 0, exitDrainGraceMs: 80, exitDrainMaxMs: 500, standbyChild: c, ...opts });
    c.exitCode = 7;
    c.emit('exit', 7, null);
    return { c, result };
  };
  const nearDeadline = await simulate().result;
  ok(nearDeadline.exitCode === 7 && !nearDeadline.timedOut && nearDeadline.pipeDrainTruncated, '退出已发生，运行时限不能覆盖排空期间的真实退出码');
  const hardLimit = await simulate({ exitDrainGraceMs: 400, exitDrainMaxMs: 50 }).result;
  ok(hardLimit.pipeDrainTruncated && /50ms drain limit/.test(hardLimit.error), '绝对上限小于静默宽限时仍按上限收尾');
  const ac = new AbortController();
  const cancelling = simulate({ signal: ac.signal });
  ac.abort();
  const cancelled = await cancelling.result;
  ok(!cancelled.timedOut && cancelled.error === 'cancelled' && cancelling.c.stdout.destroyed && cancelling.c.stderr.destroyed, '排空时取消立即释放管道，不误报超时');
  const tail = simulate();
  tail.c.stdout.write('late');
  tail.c.stderr.write('warning');
  tail.c.emit('close', 7, null);
  const complete = await tail.result;
  ok(!complete.error && complete.stdout === 'late' && complete.stderr === 'warning', 'exit 与 close 之间两条流的尾部数据均保留');

  // 正常 close：不额外等待（用较大的 grace 证明零额外延迟）。
  // WSL 同步系统时间时墙钟可能回拨。用单调时钟测量排空耗时。
  const tNormal = performance.now();
  const normal = await runWrap({ exitDrainGraceMs: 1500, wrap: helper("process.stdout.write('DONE\\n'); process.stderr.write('ERR\\n'); process.exitCode = 7;\n") });
  const normalMs = Math.round(performance.now() - tNormal);
  ok(normal.exitCode === 7 && !normal.pipeDrainTruncated && !normal.error && normal.stdout === 'DONE\n' && normal.stderr === 'ERR\n' && normalMs < 900, '正常 close 零额外排空延迟（' + normalMs + 'ms）', JSON.stringify(normal));

  const holder = `import { spawn } from 'node:child_process';
const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 1500)'], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: true });
c.unref();
process.stdout.write('ROOT_DONE\\n');
process.stderr.write('ROOT_ERR\\n');
process.exitCode = 7;`;
  const tDrain = performance.now();
  const drain = await runWrap({ wrap: helper(holder) });
  const drainMs = Math.round(performance.now() - tDrain);
  ok(drain.exitCode === 7 && drain.timedOut === false && drain.truncated === false && drain.stdout === 'ROOT_DONE\n' && drain.stderr === 'ROOT_ERR\n', '根进程退出码与输出保留', JSON.stringify(drain));
  ok(drain.pipeDrainTruncated === true && /^pipe_drain_truncated: process exited \(code 7\), output pipes still held open after 400ms grace/.test(drain.error ?? '') && drainMs >= 350 && drainMs < 1300, '默认 400ms 静默排空并标记 pipe_drain_truncated（' + drainMs + 'ms）', JSON.stringify(drain));

  const tCustom = performance.now();
  const custom = await runWrap({ exitDrainGraceMs: 100, exitDrainMaxMs: 500, wrap: helper(holder) });
  const customMs = Math.round(performance.now() - tCustom);
  ok(custom.exitCode === 7 && custom.pipeDrainTruncated === true && /after 100ms grace/.test(custom.error ?? '') && customMs >= 80 && customMs < 700, '可调整排空宽限（100ms，实测 ' + customMs + 'ms）', JSON.stringify(custom));

  const holderShort = holder.replace('1500', '300');
  const tDisabled = performance.now();
  const disabled = await runWrap({ exitDrainGraceMs: 0, wrap: helper(holderShort) });
  const disabledMs = Math.round(performance.now() - tDisabled);
  ok(disabled.exitCode === 7 && !disabled.pipeDrainTruncated && !disabled.error && disabledMs >= 250, '禁用排空（0）时等待真实 close，不截断（' + disabledMs + 'ms）', JSON.stringify(disabled));

  // 持续输出：静默宽限有限续期，但不超过绝对上限。
  const ticker = path.join(tmp, 'ticker.mjs');
  fs.writeFileSync(ticker, [
    "process.stdout.on('error', () => process.exit(0));",
    "let n = 0;",
    "const t = setInterval(() => { process.stdout.write('tick ' + (++n) + String.fromCharCode(10)); }, 70);",
    "setTimeout(() => { clearInterval(t); process.exit(0); }, 2500);",
  ].join(String.fromCharCode(10)) + String.fromCharCode(10));
  const spitter = [
    "import { spawn } from 'node:child_process';",
    "import os from 'node:os';",
    "const c = spawn(process.execPath, [" + JSON.stringify(ticker) + "], { cwd: os.tmpdir(), stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: true });",
    "c.unref();",
    "process.stdout.write('ROOT_START');",
    "process.exit(0);",
  ].join(String.fromCharCode(10));
  const tSpit = performance.now();
  const spit = await runWrap({ exitDrainGraceMs: 150, exitDrainMaxMs: 450, wrap: helper(spitter) });
  const spitMs = Math.round(performance.now() - tSpit);
  ok(spit.exitCode === 0 && spit.timedOut === false && spit.pipeDrainTruncated === true && spitMs >= 300 && spitMs < 1500, '持续输出有限续期，命中绝对上限（实际 ' + spitMs + 'ms）', JSON.stringify(spit));
  ok(spit.stdout.includes('ROOT_START') && /tick \d+/.test(spit.stdout), '绝对上限前保留已排空的续期输出', spit.stdout.slice(0, 300));
}

// ── 配置来源：不读用户设置文件，由插件 config 一次解析后传入 runFlashSh ──
ok(mod.DEFAULTS.exitDrainGraceMs === 400 && mod.DEFAULTS.exitDrainMaxMs === 2000 && mod.EXIT_DRAIN_GRACE_MS === 400 && mod.EXIT_DRAIN_MAX_MS === 2000, '退出排空默认值 400ms / 2000ms');
ok(mod.validateConfig({ exitDrainGraceMs: 0 }).value?.exitDrainGraceMs === 0 && mod.validateConfig({ exitDrainMaxMs: 50 }).value?.exitDrainMaxMs === 50 && mod.validateConfig({ exitDrainGraceMs: -1 }).issues?.length === 1 && mod.validateConfig({ exitDrainGraceMs: 1.5 }).issues?.length === 1, 'validateConfig 接受 0/正整数、拒绝负数与小数');
ok(mod.resolveConfig({ exitDrainGraceMs: 50, exitDrainMaxMs: 500 }, {}).exitDrainGraceMs === 50 && mod.resolveConfig({ exitDrainGraceMs: 50 }, { DSH_FL_BASH_EXIT_DRAIN_GRACE_MS: '120' }).exitDrainGraceMs === 120 && mod.resolveConfig({ exitDrainGraceMs: 50 }, { DSH_FL_BASH_EXIT_DRAIN: '0' }).exitDrainGraceMs === 0, 'resolveConfig 统一配置与环境变量覆盖，热路径不读盘');
cleanTmp();
process.off('exit', cleanTmp);
ok(!fs.existsSync(tmp), '退出前清理 helper 和 ticker 的临时目录');
console.log('output-exit：' + passed + ' 通过，' + failed + ' 失败');
process.exit(failed === 0 ? 0 : 1);
