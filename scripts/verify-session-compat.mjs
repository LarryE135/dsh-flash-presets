#!/usr/bin/env node
// 「升级之后旧会话还能不能打开」的自动化守卫（第七轮审计 A5）。
//
// 背景：0.2.6 改过 preset id，0.2.9 又退役过一批；这类回归的症状是「装上新版，旧会话直接打不开」，
// 而它是**静默**的 —— 只在打开那个会话时才炸。之前没有任何测试覆盖它，靠人肉开 GUI 碰运气。
//
// 这里用合成的会话文件（明文 jsonl，格式与 session.v4.jsonl 一致）造 17 类会话，
// 然后让真正的解析器（audit-compat）和 doctor 去判：
//   ① 9 个历史/退役 id    → 必须靠别名层解析（aliased）
//   ② 2 个现役 id + 内建  → 直接有定义（defined）
//   ③ 没有 agentPreset 的 → none（不算问题）
//   ④ 多条会话在事件中切换预设 → 以最后的 agent-preset/selected 为准（defined / aliased）
// 再配三个反向控制，防止断言变成空转：
//   - 旧两卡配置只拒绝最后仍选中 v3.5 / v3.5 balance 的会话。
//   - `--no-alias`（模拟脚本安装 / 没装插件卡）→ 那 9 类必须判「解析不到」，exit 1；
//   - 塞一个不存在的 id → 必须进 orphan，exit 1。
//
//   node scripts/verify-session-compat.mjs            # 0 = 通过
//   node scripts/verify-session-compat.mjs --keep     # 失败时保留临时 DSH_HOME 供排查
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { summarizeDesktopCrash } from './lib/desktop-crash.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP = process.argv.includes('--keep');
const problems = [];
const check = (ok, label, detail) => {
  if (ok) console.log('  ✓ ' + label);
  else problems.push(label + (detail ? '：' + detail : ''));
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-compat-'));
const profileDir = path.join(home, 'profiles', 'web');
fs.mkdirSync(profileDir, { recursive: true });
// 组合包形态：别名层随包发行，profile 清单里登记 bundle（audit-compat 与 doctor 都按这个判形态）。
const installed = path.join(profileDir, 'node_modules', 'dsh-flash-presets');
for (const file of ['package.json', 'cordis.patch.yml', 'presets/legacy-preset-map.json', 'lib/bundle.js', 'lib/hybrid.js', 'lib/hybrid-text.js', 'lib/alias-plugin.js', 'lib/preset-alias.js']) {
  fs.mkdirSync(path.dirname(path.join(installed, file)), { recursive: true });
  fs.copyFileSync(path.join(repo, file), path.join(installed, file));
}
fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '[]\n');
fs.writeFileSync(path.join(profileDir, 'package.json'),
  JSON.stringify({ name: 'web', dsh: { profile: { bundles: ['dsh-flash-presets'] } } }, null, 1));

const SESS = path.join(home, 'sessions', 'proj-a');
fs.mkdirSync(SESS, { recursive: true });
let seq = 0;
// 每个会话一个目录：DSH 的会话文件名是固定的（session.v4.jsonl / session.jsonl / …），
// audit-compat 的扫描器也只认这些名字，靠目录区分会话（project = 会话目录的父目录名）。
function session(agentPreset, { last, events = 3 } = {}) {
  const id = 'S' + String(++seq).padStart(3, '0');
  const dir = path.join(SESS, id);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({ type: 'session', id, agentPreset, createdAt: new Date().toISOString() })];
  for (let i = 0; i < events; i++) lines.push(JSON.stringify({ type: 'user/message', data: { text: 'q' + i } }));
  if (last !== undefined) lines.push(JSON.stringify({ type: 'agent-preset/selected', data: { agentPreset: last } }));
  const file = path.join(dir, 'session.v4.jsonl');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

const LEGACY_TO_V35 = ['flash-lean-ptc-v3', 'flash-lean-ptc-v3-lite', 'flash-lean-ptc-v1', 'flash-lean-ptc-v2', 'flash-lean-ptc', 'flash-lean'];
const LEGACY_TO_V35_BALANCE = ['flash-lean-ptc-v3-7', 'flash-lean-ptc-v3-balance', 'flash-lean-ptc-v3-6'];
const LEGACY = [...LEGACY_TO_V35, ...LEGACY_TO_V35_BALANCE];
for (const id of LEGACY) session(id);
session('flash-lean-ptc-v3-5');
session('flash-lean-ptc-v3-5-balance');
session('flash-lean-ptc-v3-5', { last: 'flash-lean-ptc-v3-5-balance' });
session('flash-lean-ptc-v3-balance', { last: 'flash-lean-ptc-v3-5' });
session('flash-lean-ptc-v3-5', { last: 'flash-lean-ptc-v3-balance' });
session('ptc');
session(undefined);                                   // 没有 agentPreset
session('flash-lean-ptc-v1', { last: 'flash-lean-ptc-v3-5' }); // 事件覆盖 header

const FIXTURES = seq;
const testEnv = { ...process.env, DSH_HOME: home, PATH: '' };
delete testEnv.Path;
delete testEnv.DSH_FLASH_PRESETS_ALIAS;
delete testEnv.DSH_FLASH_PRESETS_ALIAS_EXTRA;
function audit(extra = []) {
  const out = execFileSync(process.execPath,
    [path.join(repo, 'scripts/audit-compat.mjs'), '--dsh-home', home, '--json', ...extra],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: testEnv });
  return JSON.parse(out);
}
function auditExit(extra = []) {
  try {
    const out = execFileSync(process.execPath,
      [path.join(repo, 'scripts/audit-compat.mjs'), '--dsh-home', home, '--json', ...extra],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: testEnv });
    return { code: 0, json: JSON.parse(out) };
  } catch (error) {
    const out = String(error.stdout || '');
    let json = null; try { json = JSON.parse(out); } catch { /* 非 JSON 也给个空 */ }
    return { code: error.status, json };
  }
}

// ── 正向：装上组合包（含别名层）之后，17 类会话都能解析 ────────────────
console.log('[1] 组合包形态：' + FIXTURES + ' 类会话');
const pos = auditExit();
check(pos.code === 0, 'audit-compat exit 0（没有打不开的会话）', 'exit=' + pos.code);
const r = pos.json || {};
check(r.home === '<DSH_HOME>', 'P2-18：audit-compat 默认脱敏 DSH_HOME 路径', String(r.home));
check(!!r.counts, 'JSON 输出可解析（counts 存在）');
const aliased = Object.keys(r.aliasedBy || {}).sort();
check(LEGACY.slice().sort().join(',') === aliased.join(','), '9 个历史/退役 id（含 v3 / v3.7 / v3 balance / v3.6）全部走别名层', aliased.join(','));
check(r.aliasTargets?.['flash-lean-ptc-v3-7'] === 'flash-lean-ptc-v3-5-balance'
  && r.aliasTargets?.['flash-lean-ptc-v3-balance'] === 'flash-lean-ptc-v3-5-balance'
  && r.aliasTargets?.['flash-lean-ptc-v3-6'] === 'flash-lean-ptc-v3-5-balance'
  && r.aliasTargets?.['flash-lean-ptc-v3'] === 'flash-lean-ptc-v3-5'
  && r.aliasTargets?.['flash-lean-ptc-v3-lite'] === 'flash-lean-ptc-v3-5',
  '别名目标区分正确（v3.7/balance/v3.6 → v3.5 balance，v3 及更早效率轨 id → v3.5）', JSON.stringify(r.aliasTargets));
check(!Object.keys(r.unresolvedBy || {}).length, '没有「解析不到」的会话', JSON.stringify(r.unresolvedBy));
check(!Object.keys(r.orphanBy || {}).length, '没有孤儿 id', JSON.stringify(r.orphanBy));
check((r.counts || {}).defined === 6, '6 类按定义解析（2 个现役 / 内建 ptc / 3 条事件覆盖）', JSON.stringify(r.counts));
check((r.counts || {}).none === 1, '没有 agentPreset 的那类记 none，不算问题', JSON.stringify(r.counts));
check((r.counts || {}).aliased === 10, '别名层承接 10 个会话（9 类历史/退役 + 1 条事件切回 balance）', JSON.stringify(r.counts));
check(!(r.damagedCount > 0), '没有结构可疑会话');

// 降级检查以最后一次选择为准。降级回 0.4.2（仅有 v3 与 balance）时，使用 v3.5 与 v3.5 balance 的会话标为孤儿，
// 而仍为 v3 或 balance 的会话可继续使用。
const oldDump = path.join(home, 'two-presets.yml');
fs.writeFileSync(oldDump, ['ptc', 'flash-lean-ptc-v3', 'flash-lean-ptc-v3-balance'].map(id =>
  "- id: preset-" + id + "\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: " + id + "\n"
).join(''));
const downgrade = auditExit(['--dump', oldDump, '--no-alias']);
check(r.definedBy?.['flash-lean-ptc-v3-5'] === 3 && r.definedBy?.['flash-lean-ptc-v3-5-balance'] === 2 && downgrade.code === 1 &&
  downgrade.json?.orphanBy?.['flash-lean-ptc-v3-5'] === 3 && downgrade.json?.orphanBy?.['flash-lean-ptc-v3-5-balance'] === 2 && downgrade.json?.counts?.orphan === 5,
  '模拟降级至 0.4.2 后仅 v3.5 与 v3.5 balance 会话标为孤儿', JSON.stringify(downgrade.json?.orphanBy));

// ── 反向 1：没有别名层（脚本安装形态）必须判「解析不到」和 exit 1 ──────
console.log('[2] 反向控制：--no-alias（脚本安装形态）');
const neg = auditExit(['--no-alias']);
check(neg.code === 1, 'exit 1（不是静默通过）', 'exit=' + neg.code);
check(Object.keys((neg.json || {}).unresolvedBy || {}).length === 9, '9 个历史/退役 id 判为解析不到',
  JSON.stringify(Object.keys((neg.json || {}).unresolvedBy || {})));

// ── 反向 2：孤儿 id 必须被抓出来 ────────────────────────────────────────
console.log('[3] 反向控制：孤儿 id');
const ghost = path.join(SESS, 'S' + String(1).padStart(3, '0'), 'session.v4.jsonl');
const saved = fs.readFileSync(ghost, 'utf8');
fs.writeFileSync(ghost, [
  JSON.stringify({ type: 'session', id: 'SGHOST', agentPreset: 'ghost-preset-x' }),
  JSON.stringify({ type: 'user/message', data: { content: [{ type: 'text', text: 'SECRET_PROMPT_LEAK_GUARD' }] } }),
].join('\n') + '\n');
const orph = auditExit();
check(orph.code === 1, '孤儿 id → exit 1', 'exit=' + orph.code);
check(Object.keys((orph.json || {}).orphanBy || {}).includes('ghost-preset-x'), '孤儿 id 出现在 orphanBy',
  JSON.stringify(Object.keys((orph.json || {}).orphanBy || {})));
check(!JSON.stringify(orph.json).includes('SECRET_PROMPT_LEAK_GUARD') && !JSON.stringify(orph.json).includes(home)
    && orph.json.orphanSessions[0].project.startsWith('<project-'),
  'P2-18：audit-compat 默认不泄露用户首条提示词与本机绝对路径');
const orphPriv = auditExit(['--include-private']);
check(orphPriv.code === 1 && JSON.stringify(orphPriv.json).includes('SECRET_PROMPT_LEAK_GUARD'),
  'P2-18：audit-compat --include-private 显式开启后才输出标题/首条消息');
fs.writeFileSync(ghost, saved);

// ── doctor 的会话检查也要放行（同一份数据，两个入口） ──────────────────
// 这里只断言 [7]「旧会话的预设 id」这一段：fixture 的补丁是**未经 install.sh 解析**的原始组合补丁，
// [4] 会因为它带着 !!js 标签而报红 —— 那与「旧会话能不能打开」无关，别把两件事混在一个断言里。
console.log('[4] doctor --sessions 的 [7] 段');
let docOut = '';
let docStatus = 0;
try {
  docOut = execFileSync(process.execPath, [path.join(repo, 'scripts/doctor.mjs'), '--profile', 'web', '--sessions'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: testEnv });
} catch (error) {
  docStatus = error.status === undefined ? 1 : error.status;
  docOut = String(error.stdout || '') + String(error.stderr || '');
}
const sec7 = (() => {
  const i = docOut.indexOf('[7]');
  const j = docOut.indexOf('[8]');
  return i >= 0 ? docOut.slice(i, j > i ? j : undefined) : '';
})();
check(sec7.length > 0, 'doctor 输出了 [7] 段（没有提前退出）', docOut.split('\n').slice(-3).join(' / ').slice(0, 120));
check(/✓/.test(sec7), 'doctor 对这批会话给的是通过态', sec7.trim().split('\n').slice(0, 3).join(' / ').slice(0, 140));
check(!/✗/.test(sec7), '[7] 段里没有 ✗', sec7.trim().split('\n').slice(0, 3).join(' / ').slice(0, 140));

// #125 profile 在 app.asar 外也是正常桌面安装，不能把宿主内置包直接判成缺失。
const desktop = path.join(home, 'profiles', 'desktop', 'node_modules', 'dsh-flash-presets');
fs.mkdirSync(path.join(desktop, 'presets'), { recursive: true });
fs.writeFileSync(path.join(desktop, 'package.json'), '{"version":"0.0.0-test"}');
fs.writeFileSync(path.join(desktop, 'presets', 'test.yml'),
  "- name: '@deepseek-ai/dsh-test-bundled-125'\n- name: '@deepseek-ai/test-external-125'\n");
const diagRes = spawnSync(process.execPath, [path.join(repo, 'scripts/diag-preset-load.mjs'), '--profile', 'desktop'],
  { encoding: 'utf8', env: { ...process.env, DSH_HOME: home, PATH: '' } });
const diag = String(diagRes.stdout || '');
check(diagRes.status === 1, 'P2-16：diag-preset-load 检出外部缺包时返回非零退出码', 'status=' + diagRes.status);
check(diag.includes('1 个宿主包待核实') && diag.includes('app.asar') && !diag.includes('直接原因'),
  '#125 Desktop 目录扫描不能断定宿主缺包');
check(diag.includes('未找到 1 个插件包') && diag.includes('test-external-125'),
  '#125 仍单独列出未找到的外部插件包');
const diagBadArg = spawnSync(process.execPath, [path.join(repo, 'scripts/diag-preset-load.mjs'), '--bogus'],
  { encoding: 'utf8', env: { ...process.env, DSH_HOME: home, PATH: '' } });
const diagTrav = spawnSync(process.execPath, [path.join(repo, 'scripts/diag-preset-load.mjs'), '--profile', '../evil'],
  { encoding: 'utf8', env: { ...process.env, DSH_HOME: home, PATH: '' } });
check(diagBadArg.status === 2 && diagTrav.status === 2,
  'P2-16：diag-preset-load 拒绝未知参数与目录穿越 --profile（exit 2）',
  `bad=${diagBadArg.status},trav=${diagTrav.status}`);

// #125 离线模式只允许固定字段。用不存在的 profile、空 PATH 和合成日志验证整个 CLI。
const privateId = 'private-fixture-125';
const crashFile = path.join(home, privateId + '.log');
const runCrash = (...args) => spawnSync(process.execPath,
  [path.join(repo, 'scripts/diag-preset-load.mjs'), '--crash-log', ...args],
  { encoding: 'utf8', env: { ...process.env, DSH_HOME: path.join(home, privateId), PATH: '' } });
const hostLog = (error, detail = '') => [
  '\uFEFFtime: 2026-01-01T00:00:00.000Z', 'source: host', 'phase: running', 'app: ' + privateId,
  '', '--- error ---', error, '    at ' + privateId, '',
  ...(detail ? ['--- host diagnostic (as reported by the Host process) ---', detail, ''] : []),
  '--- renderer console (error level, oldest first) ---', 'FATAL ERROR: heap out of memory ' + privateId,
  '--- auxiliary diagnostics ---', '[preset-alias] 自检失败', 'failed to parse overlay',
].join('\r\n');
const exited = 'Error: dsh desktop host exited with ';
const notice = '[preset-alias] 注意：flash-lean-ptc-v3-lite 的规则与 flash-lean-ptc-v3 不同';
const report = hostLog(exited + '4294930435: ' + notice + ' hostRunId=' + privateId);
fs.writeFileSync(crashFile, report);
const summary = runCrash(crashFile);
check(summary.status === 0 && !summary.stderr && isDeepStrictEqual(JSON.parse(summary.stdout), {
  phase: 'running', exitCode: { unsigned: 4294930435, signed: -36861, hex: '0xFFFF7003' },
  hasHostDiagnostic: false,
  markers: { aliasNotice: true, aliasWarning: false, fatalError: false, heapOutOfMemory: false, overlayParseError: false },
}), '#125 只输出脱敏摘要，忽略渲染器和操作历史中的同名错误');
check(fs.readFileSync(crashFile, 'utf8') === report, '#125 原日志保持不变');
const fatal = summarizeDesktopCrash(hostLog(exited + '134', 'FATAL ERROR: JavaScript heap out of memory'));
check(fatal.exitCode?.hex === '0x00000086' && fatal.hasHostDiagnostic && fatal.markers.fatalError &&
  fatal.markers.heapOutOfMemory && !fatal.markers.aliasNotice, '#125 识别独立的宿主诊断段和退出码 134');
const embedded = summarizeDesktopCrash(hostLog(exited + '134\n--- custom divider ---\nmore stack', 'FATAL ERROR: embedded test'));
check(embedded?.exitCode?.hex === '0x00000086' && embedded?.hasHostDiagnostic === true && embedded?.markers?.fatalError === true,
  'P2-17：错误正文内嵌 --- custom --- 分隔行不截断宿主诊断段', JSON.stringify(embedded));
const startup = summarizeDesktopCrash(hostLog('Error: failed to parse overlay\n' + exited + '134',
  '[preset-alias] 自检失败').replace('running', 'startup'));
check(startup.phase === 'startup' && startup.exitCode === null && startup.markers.aliasWarning &&
  !startup.markers.aliasNotice && startup.markers.overlayParseError, '#125 区分挂载告警和迁移提示，不推断嵌套的退出码');
check(summarizeDesktopCrash(hostLog(exited + '-36861')).exitCode?.unsigned === 4294930435 &&
  summarizeDesktopCrash(hostLog(exited + '4294967296')).exitCode === null, '#125 支持有符号退出码，越界不截断');
fs.writeFileSync(crashFile, report.replace('source: host', 'source: renderer'));
const rejected = [runCrash(crashFile), runCrash(), runCrash(crashFile + '.missing'), runCrash(crashFile, '--profile', 'desktop')];
fs.truncateSync(crashFile, 2 * 1024 * 1024 + 1);
rejected.push(runCrash(crashFile));
check(rejected.every((r) => r.status === 1 && !r.stdout && r.stderr && !r.stderr.includes(privateId) &&
  !r.stderr.includes(home)), '#125 拒绝非 host、缺失、参数冲突和超大日志，错误不泄露路径');

if (problems.length > 0) {
  console.error('✖ 升级后旧会话能否打开：' + problems.length + ' 处不通过');
  for (const p of problems) console.error('  - ' + p);
  console.error('  临时 DSH_HOME：' + home);
  process.exit(1);
}
if (!KEEP) fs.rmSync(home, { recursive: true, force: true });
console.log('✓ 升级后 ' + FIXTURES + ' 类会话都能打开（别名层覆盖 9 个历史/退役 id；没有别名层时会被抓出来）');
