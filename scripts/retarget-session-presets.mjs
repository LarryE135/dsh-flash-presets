#!/usr/bin/env node
/**
 * 一次性把会话日志里记录的历史 preset id 迁移到当前 id。**默认 dry-run**。
 *
 * 为什么需要它：alias 层（lib/preset-alias.js）能让旧会话正常打开，但会话里写的仍是旧 id。
 * 想彻底清掉兼容负担时，用本脚本把 header.agentPreset 与 agent-preset/selected 事件里的
 * 历史 id 就地改写成当前 id —— 之后 alias 表可以删，picker 也不会再多出东西。
 *
 * 安全约束（每条都对应一次真实事故，改动前请读完）
 *  1. 帧级改写：只重编码“确实含目标行”的帧，其余帧按字节原样拼接；
 *     0.2.6 的截断事故就是“整文件解码-重编码”把事件帧丢了。
 *  2. 首帧只允许是 header 一行（上游 materialize 的约定）；不符就跳过该会话并报告。
 *  3. 写前整份备份到 <DSH_HOME>/backups/preset-retarget-<ts>/<相对路径>，并写 manifest.json。
 *  4. 原子写：临时文件 → fsync → rename；写完立即做两遍独立校验：
 *       a) 逐行语义比对：除被改写的 agentPreset 字段外，其余行必须与原日志完全一致，行数一致；
 *       b) 从磁盘重读：header / 最后一条 selection 都不再残留旧 id。
 *     替换前核对原始摘要。写后不匹配时保留现场并报错，禁止用旧快照覆盖可能的续写。
 *  5. 同步清掉该会话的投影缓存（storages/session_projcache/…）。缓存是“按 seq 续算”的，
 *     改写了更早的事件而留着缓存，会让旧值一直被延续——这是 0.2.8 自愈没生效的原因。
 *  6. 幂等：已是目标 id 的会话不改写；重复跑不会产生第二次改动。
 *
 * 用法：
 *   node scripts/retarget-session-presets.mjs                        # dry-run，列出将改动什么
 *   --profile 默认 web。离线时按该 profile 的配置检查目标，也可传入预先导出的 --dump <文件>。
 *   --to 统一指定目标，写入时还需 --confirm-override。--force 仅确认停机，不跳过冲突检查。
 *   node scripts/retarget-session-presets.mjs --dsh-home /mnt/c/Users/X/.dsh
 *   node scripts/retarget-session-presets.mjs --apply --yes --force    # 真写（需停掉 DSH）
 *   node scripts/retarget-session-presets.mjs --revert ~/.dsh/backups/preset-retarget-<ts> --force
 *
 * 建议：先停掉 DSH（systemctl stop dsh-web 或关掉 Windows 端），再 --apply，然后重启。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { aliasCandidates, loadAliasMap } from '../lib/preset-alias.js';
import { readOptions } from './lib/cli-options.mjs';
import { decodeText, parseEvent, parseHeader, projectKey, sessionDirName } from './lib/session-scan.mjs';
import { inspectProfile } from './lib/preset-profile.mjs';
import { DEFAULT_MAX_ZSTD_BYTES, splitZstdFrames } from './lib/zstd-frames.mjs';

const opts = readOptions(['dsh-home', 'profile', 'dump', 'revert', 'limit', 'to', 'ids'],
  ['apply', 'yes', 'force', 'confirm-override']);
const HOME = path.resolve(opts['dsh-home'] ?? (process.env.DSH_HOME || path.join(os.homedir(), '.dsh')));
const { apply: APPLY, yes: YES, force: FORCE, revert: REVERT, to: OVERRIDE } = opts;
const LIMIT = Number(opts.limit ?? 0);
if (!Number.isSafeInteger(LIMIT) || LIMIT < 0 || (REVERT && Object.keys(opts).some(k => !['revert', 'dsh-home', 'force'].includes(k)))) {
  console.error('✖ --limit 应为非负整数，--revert 只能配合 --dsh-home 和 --force 使用。');
  process.exit(2);
}
const LOG = /^session(?:\.v([1-9]\d*))?\.jsonl(\.zstd)?$/;
const digest = buf => createHash('sha256').update(buf).digest('hex');
const sessionsRoot = path.join(HOME, 'sessions');
const NL = String.fromCharCode(10);

const mapDoc = loadAliasMap(undefined, { extraFile: null });
const ALIASES = mapDoc.aliases;
const targetFor = id => OVERRIDE ?? aliasCandidates(mapDoc, id)[0];
const WANTED = (() => {
  if (opts.ids === undefined) return Object.keys(ALIASES);
  const ids = opts.ids.split(',').map(s => s.trim());
  if (ids.some(id => !Object.hasOwn(ALIASES, id))) {
    console.error('✖ --ids 中有空值或不认识的历史预设 ID。');
    process.exit(2);
  }
  return [...new Set(ids)];
})();
const ALIAS_SET = new Set(WANTED);

if (REVERT) {
  try { process.exitCode = revert(REVERT) ? 0 : 1; }
  catch (error) { console.error('✖ 拒绝回滚：' + error.message); process.exitCode = 1; }
  process.exit(process.exitCode);
}
if (OVERRIDE && (!/^[\w.-]+$/.test(OVERRIDE ?? '') || Object.hasOwn(ALIASES, OVERRIDE)
    || (APPLY && !opts['confirm-override']))) {
  console.error('✖ --to 须指定非历史 ID 的已安装预设，写入时还须加 --confirm-override 确认统一覆盖目标。');
  process.exit(2);
}

function decodeFrames(buf, maxTotalBytes = DEFAULT_MAX_ZSTD_BYTES) {
  const { frames: rawFrames, skippableCount, truncated } = splitZstdFrames(buf);
  const frames = [];
  let remaining = maxTotalBytes;
  for (const slice of rawFrames) {
    let text = null;
    try {
      const out = zlib.zstdDecompressSync(slice, { maxOutputLength: Math.max(1, remaining) });
      if (out.length <= remaining) {
        remaining -= out.length;
        text = decodeText(out);
      }
    } catch { text = null; }
    frames.push({ slice, text });
  }
  return { frames, skippableCount, truncated };
}

/** 只改 header 与 agent-preset/selected 两类行；只替换字符串字面量，无法精确定位时拒绝写入。 */
function retargetLine(line, isHeaderLine) {
  let parsed;
  try { parsed = JSON.parse(line); } catch { return null; }
  const looksHeader = isHeaderLine && parsed !== null && typeof parsed === 'object' && typeof parsed.id === 'string';
  const isSelection = parsed !== null && typeof parsed === 'object' && parsed.type === 'agent-preset/selected';
  if (!looksHeader && !isSelection) return null;
  const current = isSelection ? (parsed.data && parsed.data.agentPreset) : parsed.agentPreset;
  if (typeof current !== 'string' || !ALIAS_SET.has(current)) return null;
  const target = targetFor(current);
  const field = isSelection ? parsed.data : parsed;
  field.agentPreset = target;
  // 元数据可能有同名字段和超出 JS 精度的数字。逐个验证候选位置，不重新序列化整行。
  const expected = JSON.stringify(parsed);
  for (const m of line.matchAll(/("agentPreset"\s*:\s*)"(?:[^"\\]|\\.)*"/g)) {
    const start = m.index + m[1].length;
    const result = line.slice(0, start) + JSON.stringify(target) + line.slice(m.index + m[0].length);
    try { if (JSON.stringify(JSON.parse(result)) === expected) return result; } catch {}
  }
  return null;
}

function analyze(buf) {
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0xfd2fb528) return { ok: false, reason: 'not-zstd' };
  const { frames, skippableCount, truncated } = decodeFrames(buf);
  if (truncated) return { ok: false, reason: 'truncated-or-corrupt-zstd' };
  if (skippableCount > 0) return { ok: false, reason: 'skippable-frame-unsupported' };
  if (frames.length === 0) return { ok: false, reason: 'no-frame' };
  if (frames.some((f) => f.text === null)) return { ok: false, reason: 'undecodable-frame' };
  // 手动写入保持帧边界。跨帧记录由只读扫描器支持，这里无法独立重编码时保留原文件。
  if (frames.some(f => !f.text.endsWith(NL))) return { ok: false, reason: 'split-or-incomplete-record' };
  if (frames[0].text.indexOf(NL) !== frames[0].text.length - 1) return { ok: false, reason: 'bad-first-frame' };
  const rawFirstLines = frames[0].text.split(NL);
  const headerLineIndex = 0;
  let header;
  try { header = parseHeader(rawFirstLines[headerLineIndex]); } catch { return { ok: false, reason: 'bad-header' }; }
  if (!Number.isSafeInteger(header.version) || header.version < 0) return { ok: false, reason: 'bad-version' };
  try { projectKey(header.cwd); } catch { return { ok: false, reason: 'bad-cwd' }; }
  // 收集所有 selection 行及其值；有效 preset = 最后一条 selection，没有则是 header。
  let lastSelection = null, lastSpot = null;
  for (let fi = 1; fi < frames.length; fi++) {
    for (const [li, line] of frames[fi].text.split(NL).entries()) {
      if (!line) continue;
      let ev;
      try { ev = parseEvent(line); } catch { return { ok: false, reason: 'bad-event@' + fi + ':' + li }; }
      if (ev.type !== 'agent-preset/selected') continue;
      lastSelection = ev.data.agentPreset;
      lastSpot = { frame: fi, line: li };
    }
  }
  const headerPreset = typeof header.agentPreset === 'string' ? header.agentPreset : null;
  const effective = lastSelection !== null ? lastSelection : headerPreset;
  // 只改写“决定解析结果”的那一处：有 selection 就改最后一条，否则改 header。
  // 中间过程出现过的旧 id 不影响解析（投影按顺序覆盖），不做无谓改写。
  let spot = null;
  if (lastSelection !== null) {
    if (ALIAS_SET.has(lastSelection)) spot = lastSpot;
  } else if (headerPreset !== null && ALIAS_SET.has(headerPreset)) {
    spot = { frame: 0, line: headerLineIndex };
  }
  const edits = [];
  if (spot !== null) {
    const line = frames[spot.frame].text.split(NL)[spot.line];
    const replaced = retargetLine(line, spot.frame === 0 && spot.line === headerLineIndex);
    if (replaced === null) return { ok: false, reason: 'retarget-unparsed' };
    edits.push({ frame: spot.frame, line: spot.line, before: line, after: replaced });
  }
  return { ok: true, buf, frames, header, edits, effective, headerPreset };
}
function rebuild(frames, edits) {
  const byFrame = new Map();
  for (const e of edits) {
    if (!byFrame.has(e.frame)) byFrame.set(e.frame, []);
    byFrame.get(e.frame).push(e);
  }
  const pieces = [];
  frames.forEach((frame, fi) => {
    if (!byFrame.has(fi)) { pieces.push(frame.slice); return; }
    const lines = frame.text.split(NL);
    for (const e of byFrame.get(fi)) lines[e.line] = e.after;
    pieces.push(zlib.zstdCompressSync(Buffer.from(lines.join(NL), 'utf8')));
  });
  return Buffer.concat(pieces);
}

/** 第一遍校验：逐行语义比对，只允许 agentPreset 字段变化。 */
function verifySemantics(oldBuf, newBuf, edits) {
  const { frames: oldFrames, truncated: oldTrunc } = decodeFrames(oldBuf);
  const { frames: newFrames, truncated: newTrunc } = decodeFrames(newBuf);
  if (oldTrunc || newTrunc) return 'truncated-zstd-frame';
  if (oldFrames.length !== newFrames.length) return 'frame-count ' + oldFrames.length + '->' + newFrames.length;
  const keyOf = (e) => e.frame + ':' + e.line;
  const expect = new Map(edits.map((e) => [keyOf(e), e.after]));
  for (let fi = 0; fi < oldFrames.length; fi++) {
    if (newFrames[fi].text === null) return 'undecodable-new-frame@' + fi;
    const a = oldFrames[fi].text.split(NL);
    const b = newFrames[fi].text.split(NL);
    if (a.length !== b.length) return 'line-count-frame' + fi + ' ' + a.length + '->' + b.length;
    for (let li = 0; li < a.length; li++) {
      const want = expect.get(fi + ':' + li);
      if (want === undefined) { if (a[li] !== b[li]) return 'unexpected-diff@' + fi + ':' + li; continue; }
      if (b[li] !== want) return 'edit-mismatch@' + fi + ':' + li;
      const before = JSON.parse(a[li]); const after = JSON.parse(b[li]);
      const strip = (o) => { const c = JSON.parse(JSON.stringify(o)); if (c.type === 'agent-preset/selected' && c.data) delete c.data.agentPreset; else delete c.agentPreset; return JSON.stringify(c); };
      if (strip(before) !== strip(after)) return 'non-preset-field-changed@' + fi + ':' + li;
    }
  }
  return null;
}

/** 第二遍校验：从磁盘重读，确认没有残留旧 id。 */
function checkIdentity(buf, row) {
  const info = analyze(buf);
  if (!info.ok || info.header.id !== row.sessionId || (info.header.version ?? 0) !== row.generation ||
      path.dirname(path.dirname(row.rel)) !== projectKey(info.header.cwd))
    throw new Error('会话身份或世代不符');
  return info;
}

function checkCurrent(row, expected) {
  const dest = path.resolve(sessionsRoot, row.rel);
  const match = LOG.exec(path.basename(dest));
  if (!isInsideDir(sessionsRoot, dest) || dest !== row.file || !match?.[2] ||
      path.basename(path.dirname(dest)) !== sessionDirName(row.sessionId) ||
      Number(match[1] ?? 0) !== row.generation || !fs.lstatSync(dest).isFile() ||
      path.relative(fs.realpathSync(sessionsRoot), fs.realpathSync(dest)) !== row.rel)
    throw new Error('会话路径或世代不符');
  if (fs.readdirSync(path.dirname(dest)).some(name => Number(LOG.exec(name)?.[1]) > row.generation))
    throw new Error('已有更新世代');
  const current = fs.readFileSync(dest);
  if (expected !== undefined && digest(current) !== expected) throw new Error('会话内容已变化，保留当前记录');
  return current;
}

function purgeProjectionCache(sessionId) {
  // DSH 的 per-record 存储按完整 session.id 取键，不补前缀，也不用会话目录的转义名。
  // 允许含点号与 Unicode 的合法会话 ID，同时拒绝路径分隔符、控制字符与目录穿越。
  if (typeof sessionId !== 'string' || !sessionId || sessionId === '.' || sessionId === '..' ||
      /[/\\\0:\x00-\x1f\x7f]/.test(sessionId)) return;
  const cacheDir = path.resolve(HOME, 'storages', 'session_projcache', 'sessions');
  const file = path.resolve(cacheDir, sessionId + '.json');
  if (!isInsideDir(cacheDir, file) || path.dirname(file) !== cacheDir) return;
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error('投影缓存不是普通文件');
    fs.unlinkSync(file);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function writeFullAtomic(dest, data, mode, beforeRename) {
  const tmp = dest + '.retarget-tmp-' + randomUUID();
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    let offset = 0;
    while (offset < data.length) {
      const n = fs.writeSync(fd, data, offset, data.length - offset);
      if (n <= 0) throw new Error('short write to ' + tmp);
      offset += n;
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    beforeRename?.();
    fs.renameSync(tmp, dest);
  } catch (err) {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

function isInsideDir(baseDir, candidate) {
  const base = path.resolve(baseDir);
  const rel = path.relative(base, path.resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function revert(dir) {
  if (!FORCE) {
    console.error('拒绝回滚：请先停掉 DSH，再加 --force 确认执行回滚。');
    process.exit(3);
  }
  const absBackupDir = path.resolve(dir);
  const manifestPath = path.join(absBackupDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.format !== 2 || !Array.isArray(manifest.files) || manifest.home !== HOME)
    throw new Error('清单缺少可核验的写后摘要或与当前 DSH_HOME 不符。请保留备份并人工比对。');
  let restored = 0, unchanged = 0, conflicts = 0;
  for (const row of manifest.files) {
    try {
      const backup = path.resolve(absBackupDir, row.rel);
      if (!isInsideDir(absBackupDir, backup) || !fs.lstatSync(backup).isFile() ||
          path.relative(fs.realpathSync(absBackupDir), fs.realpathSync(backup)) !== row.rel)
        throw new Error('备份路径不符');
      const data = fs.readFileSync(backup);
      if (digest(data) !== row.beforeHash) throw new Error('备份摘要不符');
      checkIdentity(data, row);
      if (!/^[0-9a-f]{64}$/.test(row.afterHash)) throw new Error('无写后摘要');
      const liveHash = digest(checkCurrent(row));
      if (liveHash === row.beforeHash) {
        checkCurrent(row, row.beforeHash);
        unchanged++;
        continue;
      }
      checkIdentity(checkCurrent(row, row.afterHash), row);
      const mode = fs.statSync(row.file).mode & 0o777;
      purgeProjectionCache(row.sessionId);
      writeFullAtomic(row.file, data, mode, () => checkCurrent(row, row.afterHash));
      checkCurrent(row, row.beforeHash);
      restored++;
    } catch (error) {
      conflicts++;
      console.error('✖ 回滚冲突 ' + row?.rel + '：' + error.message);
    }
  }
  console.log('已回滚 ' + restored + ' 个，已是原内容 ' + unchanged + ' 个，冲突 ' + conflicts + ' 个。');
  return conflicts === 0;
}

if (!fs.existsSync(sessionsRoot)) { console.log('没有 sessions 目录：' + sessionsRoot); process.exit(0); }

const profile = inspectProfile({ home: HOME, profile: opts.profile ?? 'web', dumpFile: opts.dump, offline: true });
const targets = [];
const conflicts = [];
const skipped = [];
let staleSkipped = 0;
let plainSkipped = 0;
// 与 DSH 的选取规则一致：同一个会话目录里只认世代号最大的那份日志（audit-align 用同一口径）。
// 历史世代的文件永远读不到，改写它们只会放大备份体积、并在报告里制造重复行。
const walk = (dir) => {
  const generations = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.isFile()) continue;
    const m = LOG.exec(e.name);
    if (!m) continue;
    generations.push({ file: p, version: m[1] === undefined ? 0 : Number(m[1]) });
  }
  if (generations.length === 0) return;
  generations.sort((a, b) => b.version - a.version ||
    Number(b.file.endsWith('.zstd')) - Number(a.file.endsWith('.zstd')));
  staleSkipped += generations.length - 1;
  const selected = generations[0];
  if (!selected.file.endsWith('.zstd')) { plainSkipped++; return; }
  const info = analyze(fs.readFileSync(selected.file));
  if (!info.ok) { skipped.push({ file: selected.file, reason: info.reason }); return; }
  if (!info.edits.length) return;
  const from = info.effective, to = targetFor(from);
  const reason = sessionDirName(info.header.id) !== path.basename(dir) ? '会话 ID 与目录不符'
    : path.relative(sessionsRoot, path.dirname(dir)) !== projectKey(info.header.cwd) ? '工作目录与会话路径不符'
    : (info.header.version ?? 0) !== selected.version ? '世代不符'
    : profile.ids.has(from) ? '有同名预设定义'
    : !profile.reliable || !profile.confirmedIds.has(to) ? (profile.error || '无法确认目标已安装')
    : !OVERRIDE && profile.aliasLayer && profile.targets[from] !== to ? '已安装别名映射不同'
    : null;
  if (reason) conflicts.push({ file: selected.file, from, to, reason });
  else targets.push({ ...selected, from, to, beforeHash: digest(info.buf), sessionId: info.header.id });
};
walk(sessionsRoot);

console.log('DSH home：' + HOME);
console.log('目标 id：' + (OVERRIDE ?? '按逐项映射') + '（参与迁移的历史 id：' + WANTED.length + ' 个）');
console.log('待改写会话：' + targets.length + '   跳过（结构异常）：' + skipped.length +
  '   跳过（未压缩 .jsonl）：' + plainSkipped + (staleSkipped > 0 ? '   历史世代文件（不动）：' + staleSkipped : ''));
const shown = LIMIT > 0 ? targets.slice(0, LIMIT) : targets;
for (const t of shown) {
  const id = path.basename(path.dirname(t.file));
  console.log('  ' + id + '  ' + '1 处  ' + t.from + ' → ' + t.to);
}
if (LIMIT > 0 && targets.length > LIMIT) console.log('  …（--limit 只列出前 ' + LIMIT + ' 条，实际 ' + targets.length + ' 条）');
for (const s of skipped.slice(0, 5)) console.log('  [跳过] ' + s.reason + '  ' + s.file.replace(HOME, '~/.dsh'));

for (const c of conflicts) console.error('✖ 迁移冲突 ' + c.file + '：' + c.from + ' → ' + c.to + '（' + c.reason + '）');
if (!APPLY) {
  console.log('');
  console.log('（dry-run：未写任何文件。先停掉 DSH，确认无误后加 --apply --yes --force。）');
  process.exit(conflicts.length || skipped.length ? 1 : 0);
}
if (!YES) { console.log(''); console.log('拒绝写入：需要同时给 --apply 与 --yes。'); process.exit(2); }
if (!FORCE) {
  console.log('');
  console.log('拒绝写入：DSH 正在运行时改写会话日志不安全（内存里的投影会覆盖你的改动）。');
  console.log('先停 DSH，或确认完全停掉后加 --force。');
  process.exit(3);
}

if (!targets.length) process.exit(conflicts.length || skipped.length ? 1 : 0);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.mkdirSync(path.join(HOME, 'backups'), { recursive: true, mode: 0o700 });
const backupDir = fs.mkdtempSync(path.join(HOME, 'backups', 'preset-retarget-' + stamp + '-'));
const manifest = { format: 2, stamp, home: HOME, override: OVERRIDE, aliases: WANTED, files: [] };
let changed = 0;
let failed = conflicts.length + skipped.length;

const manifestPath = path.join(backupDir, 'manifest.json');
const flushManifest = () => {
  writeFullAtomic(manifestPath, Buffer.from(JSON.stringify(manifest, null, 1), 'utf8'), 0o600);
};
flushManifest();

for (const t of targets) {
  const row = { file: t.file, rel: path.relative(sessionsRoot, t.file), sessionId: t.sessionId,
    generation: t.version, from: t.from, to: t.to, beforeHash: t.beforeHash };
  try {
    const before = fs.statSync(row.file);
    const info = checkIdentity(checkCurrent(row, row.beforeHash), row);
    const newBuf = rebuild(info.frames, info.edits);
    const semantic = verifySemantics(info.buf, newBuf, info.edits);
    if (semantic !== null || checkIdentity(newBuf, row).effective !== row.to)
      throw new Error('预校验失败：' + (semantic ?? '目标不符'));
    const backup = path.join(backupDir, row.rel);
    fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
    writeFullAtomic(backup, info.buf, 0o600);
    if (digest(fs.readFileSync(backup)) !== row.beforeHash) throw new Error('备份校验失败');
    row.afterHash = digest(newBuf);
    // 先持久化回滚索引。中断在 rename 之前时，回滚识别原始摘要并跳过。
    manifest.files.push(row);
    flushManifest();
    purgeProjectionCache(row.sessionId);
    writeFullAtomic(row.file, newBuf, before.mode & 0o777, () => checkCurrent(row, row.beforeHash));
    try { fs.utimesSync(row.file, before.atime, before.mtime); } catch {}
    const onDisk = checkIdentity(checkCurrent(row, row.afterHash), row);
    if (onDisk.effective !== row.to) throw new Error('写后目标不符');
    changed++;
  } catch (error) {
    failed++;
    console.error('✖ 迁移冲突 ' + row.rel + '：' + error.message);
  }
}

flushManifest();
console.log('');
console.log('完成：改写 ' + changed + ' 个会话，失败 ' + failed + ' 个。');
console.log('备份 + manifest：' + backupDir);
console.log('回滚：node scripts/retarget-session-presets.mjs --dsh-home ' + JSON.stringify(HOME) + ' --revert ' + JSON.stringify(backupDir) + ' --force');
process.exit(failed ? 1 : 0);
