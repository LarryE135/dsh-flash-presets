#!/usr/bin/env node
/**
 * 对齐审计（只读）：一次扫完「存储 → 解析 → 记录 → 可见性」四层，回答
 * 「为什么看起来没对齐」「哪些会话打开后样子会和别的会话不一样」。
 *
 *   node scripts/audit-align.mjs                 # 用 ~/.dsh + web profile
 *   node scripts/audit-align.mjs --json
 *   node scripts/audit-align.mjs --dsh-home /mnt/c/Users/X/.dsh --profile web
 *   node scripts/audit-align.mjs --limit 12      # 每类列出的样本数
 *
 * 与 audit-compat.mjs 的分工：
 *   两者只统计每个会话的最新日志。audit-compat 检查有效预设能否解析，
 *   本脚本另查存储结构、历史世代、标题和侧栏可见性。
 *
 * 退出码：存储层不变量被破坏（世代/身份/幽灵目录）或存在孤儿 preset id 时为 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readEffectivePreset, projectKey, sessionDirName, sessionGenerations } from './lib/session-scan.mjs';
import { inspectProfile, presetBucket } from './lib/preset-profile.mjs';
import { auditDisplay, auditOptions } from './lib/cli-options.mjs';

const opts = auditOptions();
const HOME = opts['dsh-home'] ?? (process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
const PROFILE = opts.profile ?? 'web';
const AS_JSON = !!opts.json;
const LIMIT = opts.limit;
const INCLUDE_PRIVATE = !!opts.includePrivate;
const display = auditDisplay(INCLUDE_PRIVATE);

function generationName(version) { return version === 0 ? 'session.jsonl' : 'session.v' + version + '.jsonl'; }

const roster = inspectProfile({ home: HOME, profile: PROFILE, dumpFile: opts.dump, offline: opts.offline, forceAlias: opts.forceAlias });
const { aliasLayer, targets } = roster;
if (roster.error) console.error('无法核实预设配置：' + display.configError(roster.error));

// ── 工作区可见性（与 GUI 侧栏同源：tables.*.sessionIds − *_archived*）
function loadWorkspace() {
  const listed = new Set();
  const archived = new Set();
  let doc = null;
  for (const candidate of [path.join(HOME, 'storages', 'workspace.json'), path.join(HOME, 'workspace.json')]) {
    if (!fs.existsSync(candidate)) continue;
    try { doc = JSON.parse(fs.readFileSync(candidate, 'utf8')); } catch { doc = null; }
    if (doc !== null) break;
  }
  const collect = (o) => {
    if (o === null || typeof o !== 'object') return;
    if (Array.isArray(o.sessionIds)) o.sessionIds.forEach((x) => listed.add(String(x)));
    for (const [k, v] of Object.entries(o)) {
      if (/archiv/i.test(k) && Array.isArray(v)) v.forEach((x) => archived.add(String(x)));
      else collect(v);
    }
  };
  if (doc !== null) collect(doc);
  return { listed, archived, found: doc !== null };
}

const workspace = loadWorkspace();

// ── 单遍扫描：每个会话目录只认世代号最大的那份日志
const root = path.join(HOME, 'sessions');
const rows = [];
const storage = { dirs: 0, ok: 0, legacyFlat: [], ghosts: [], unreadable: [], versionMismatch: [], identityMismatch: [], staleGenerations: 0, staleBytes: 0 };
const displayPath = file => display.relative(path.relative(root, file));
function entries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if (dir !== root || error.code !== 'ENOENT')
      storage.unreadable.push({ dir: displayPath(dir) || '.', reason: error.code });
    return null;
  }
}

for (const entry of entries(root) ?? []) {
  if (!entry.isDirectory()) continue;
  const project = entry.name;
  const projectPath = path.join(root, project);
  for (const ent of entries(projectPath) ?? []) {
    if (ent.isFile() && (ent.name.endsWith('.jsonl') || ent.name.endsWith('.jsonl.zstd'))) {
      const full = path.join(projectPath, ent.name);
      storage.legacyFlat.push(INCLUDE_PRIVATE ? full : displayPath(full));
    }
    if (!ent.isDirectory()) continue;
    const sid = ent.name;
    const dir = path.join(projectPath, sid);
    storage.dirs++;
    const contents = entries(dir);
    if (!contents) continue;
    const generations = sessionGenerations(contents.filter(file => file.isFile()));
    if (!generations.length) {
      storage.ghosts.push({ dir: displayPath(dir), files: INCLUDE_PRIVATE ? contents.map(e => e.name) : contents.length });
      continue;
    }
    if (generations.length > 1) {
      for (const stale of generations.slice(1)) {
        storage.staleGenerations++;
        try { storage.staleBytes += fs.statSync(path.join(dir, stale.name)).size; } catch { /* ignore */ }
      }
    }
    const selected = generations[0];
    if (!selected.compressed) {
      storage.versionMismatch.push({ dir: displayPath(dir), reason: '未压缩日志（编码不匹配）: ' + selected.name });
      continue;
    }
    const file = path.join(dir, selected.name);
    let info;
    try { info = readEffectivePreset(file); }
    catch (error) {
      storage.versionMismatch.push({ dir: displayPath(dir), reason: !INCLUDE_PRIVATE && error.path ? error.code : error.message });
      continue;
    }
    const { header, headerPreset, effective, events, title } = info;
    if (header.version !== selected.version) {
      storage.versionMismatch.push({ dir: displayPath(dir), file: selected.name, headerVersion: header.version });
      continue;
    }
    let expected;
    try { expected = path.join(projectKey(header.cwd), sessionDirName(header.id), generationName(selected.version) + '.zstd'); }
    catch (error) { storage.identityMismatch.push({ dir: displayPath(dir), reason: String(error.message) }); continue; }
    const actual = path.relative(root, file);
    if (expected !== actual) { storage.identityMismatch.push({ dir: displayPath(dir), expected: display.relative(expected) }); continue; }
    storage.ok++;
    const row = {
      sid: String(header.id),
      dirSid: sid,
      project: display.project(project),
      file: display.relative(actual),
      generation: selected.version,
      staleGenerations: generations.length - 1,
      events,
      hasTitle: title !== null,
      headerPreset,
      effective,
      delegationDepth: typeof header.delegationDepth === 'number' ? header.delegationDepth : 0,
      createdAt: header.createdAt ?? null,
    };
    if (INCLUDE_PRIVATE) {
      row.title = title;
      row.cwd = header.cwd ?? null;
    }
    rows.push(row);
  }
}

// ── 分层结论
const isListed = (row) => workspace.listed.has(row.sid) || workspace.listed.has(row.dirSid);
const isArchived = (row) => workspace.archived.has(row.sid) || workspace.archived.has(row.dirSid);
const isVisibleRow = (row) => isListed(row) && !isArchived(row);
const bucketOf = id => presetBucket(roster, id);
function runsAs(id, bucket) {
  if (bucket === 'none') return 'default';
  if (bucket === 'defined') return id;
  if (bucket === 'aliased') return Object.hasOwn(roster.hostAliases, id) ? roster.hostAliases[id] : targets[id];
  return null;
}
const buckets = { none: 0, defined: 0, aliased: 0, unresolved: 0, orphan: 0 };
const byAlias = Object.create(null);
const byRunsAs = Object.create(null);
for (const row of rows) {
  const bucket = bucketOf(row.effective);
  buckets[bucket]++;
  const target = runsAs(row.effective, bucket);
  byRunsAs[target === null ? '(不可解析)' : target] = (byRunsAs[target === null ? '(不可解析)' : target] ?? 0) + 1;
  if (bucket !== 'aliased') continue;
  const entry = byAlias[row.effective] ?? { total: 0, visible: 0, hidden: 0, runsAs: target };
  entry.total++;
  if (isVisibleRow(row)) entry.visible++;
  else entry.hidden++;
  byAlias[row.effective] = entry;
}
const visible = rows.filter(isVisibleRow);
const noTitle = rows.filter((row) => !row.hasTitle && row.events > 0);
const report = {
  generatedAt: new Date().toISOString(),
  home: INCLUDE_PRIVATE ? HOME : '<DSH_HOME>',
  profile: PROFILE,
  roster: { ids: [...roster.ids].sort(), source: display.source(roster.source) },
  aliasLayer,
  configError: display.configError(roster.error),
  hostAliases: roster.hostAliases,
  unconfirmedHostIds: roster.unconfirmedHostIds,
  aliases: targets,
  sessions: rows.length,
  storage,
  preset: { buckets, byAlias, byRunsAs },
  visibility: {
    workspaceFound: workspace.found,
    listed: visible.length,
    unlisted: rows.filter((row) => !isListed(row)).length,
    unlistedWithContent: rows.filter((row) => !isListed(row) && row.events >= 2).length,
    archived: rows.filter(isArchived).length
  },
  titles: { missing: noTitle.length, missingVisible: noTitle.filter(isVisibleRow).length },
  rows
};
const broken = storage.versionMismatch.length + storage.identityMismatch.length + storage.ghosts.length + storage.legacyFlat.length + storage.unreadable.length;
const failed = !!roster.error || broken > 0 || buckets.orphan > 0 || buckets.unresolved > 0;

// 让管道排空后再退出，大报告在 Linux 上可能只写出第一段。
process.exitCode = failed ? 1 : 0;
if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const pct = (n) => (rows.length === 0 ? '0%' : ((n / rows.length) * 100).toFixed(1) + '%');
  console.log('DSH home：' + (INCLUDE_PRIVATE ? HOME : '<DSH_HOME>（默认脱敏，加 --include-private 显示本机路径与标题）') + '（profile：' + PROFILE + '）');
  console.log('会话数：' + rows.length + '（每个会话只取世代号最大的日志；历史世代文件另计）');
  console.log('');
  console.log('① 存储层（能不能打开）');
  console.log('   目录 ' + storage.dirs + '，通过 ' + storage.ok + '｜reject 共 ' + broken);
  if (broken > 0) {
    for (const item of [...storage.unreadable, ...storage.versionMismatch, ...storage.identityMismatch, ...storage.ghosts].slice(0, LIMIT)) console.log('   ✗ ' + JSON.stringify(item));
    for (const file of storage.legacyFlat.slice(0, LIMIT)) console.log('   ✗ 旧扁平布局：' + file);
  } else {
    console.log('   ✓ 世代文件名与 header.version 一致、header 的 id/cwd 与目录路径一致、无幽灵目录');
  }
  if (storage.staleGenerations > 0) {
    console.log('   · 同一目录下另有 ' + storage.staleGenerations + ' 份历史世代日志（' + (storage.staleBytes / 1048576).toFixed(1) + ' MB），按选取规则被忽略');
  }
  console.log('');
  console.log('② 解析层（preset id 能不能解析）');
  console.log('   roster（' + report.roster.source + '）：' + [...roster.ids].sort().join(', '));
  console.log('   alias 表：' + Object.keys(targets).length + ' 个历史 id，按可用目标逐项匹配');
  console.log('   分布：defined ' + buckets.defined + '｜aliased ' + buckets.aliased + '｜unresolved ' + buckets.unresolved + '｜none ' + buckets.none + '｜orphan ' + buckets.orphan);
  if (buckets.unresolved > 0) {
    const unknown = rows.filter(r => roster.unconfirmedHostIds.includes(r.effective));
    if (unknown.length) console.log('   ✗ ' + unknown.length + ' 个会话的宿主预设待确认，请设置对应的 DSH_INSTALL_DIR 再检查');
    if (buckets.unresolved > unknown.length) console.log('   ✗ ' + (buckets.unresolved - unknown.length) + ' 个历史 id 会话缺少可用别名或目标');
  }
  if (buckets.orphan > 0) {
    for (const row of rows.filter((r) => bucketOf(r.effective) === 'orphan').slice(0, LIMIT)) console.log('   ✗ ' + row.sid + ' → ' + row.effective);
  }
  console.log('');
  console.log('③ 记录层（打开后头部标签写什么）');
  if (buckets.aliased === 0) console.log('   没有会话通过别名层解析');
  else {
    console.log('   ' + buckets.aliased + ' 个会话通过宿主或 Flash 别名解析（' + pct(buckets.aliased) + '），记录里仍保留原始 id。');
    for (const [id, entry] of Object.entries(byAlias).sort((a, b) => b[1].total - a[1].total)) {
      console.log('     ' + String(entry.total).padStart(4) + '  ' + id.padEnd(24) + ' 侧栏可见 ' + String(entry.visible).padStart(3) + '  不可见 ' + String(entry.hidden).padStart(3) + '  → 实际跑 ' + entry.runsAs);
    }
    console.log('   无需改写会话。确需离线迁移时，请先在源码仓库运行 node scripts/retarget-session-presets.mjs 预览。');
  }
  console.log('');
  console.log('④ 组合层（打开后实际跑哪个预设）');
  for (const [id, count] of Object.entries(byRunsAs).sort((a, b) => b[1] - a[1])) console.log('   ' + String(count).padStart(5) + '  ' + id);
  const noneRows = rows.filter((row) => row.effective === null);
  if (noneRows.length > 0) {
    console.log('   其中 ' + noneRows.length + ' 个会话没有记录 preset（多为自动化/实验会话）→ 解析时走 registry 的 selectedDefault');
  }
  console.log('');
  console.log('⑤ 可见性与标题');
  console.log('   侧栏可见 ' + visible.length + '｜不在任何工作区 ' + report.visibility.unlisted + '（其中 ≥2 事件 ' + report.visibility.unlistedWithContent + '）｜已归档 ' + report.visibility.archived);
  console.log('   有内容但没有 session/title 事件：' + noTitle.length + '（可见 ' + report.titles.missingVisible + '）→ 首次打开时由 DSH 用首句回填');
  console.log('');
  console.log(failed ? '结论：存在需要处理的问题（见 ①② 的 ✗）' : '结论：四层不变量全部成立；历史 ID 可保留');
}
