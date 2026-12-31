#!/usr/bin/env node
/**
 * 兼容性审计（只读）：回答「哪些会话在升级后会打不开」。
 *
 * 判定依据是 DSH 自己的解析语义，不是 header：
 *   header.agentPreset 只是投影的初值，随后每个 agent-preset/selected 事件都会覆盖它；
 *   resume 走 presetForObservation() → agentPresets.resolve(id)，取的是**最后一条事件的值**。
 * 所以「有效 preset = 日志里最后一条 agent-preset/selected，没有就用 header」，
 * 只扫 header 会把“header 已修好、事件里还写着旧 id”的会话误判成健康（0.2.8 的误判就是这样来的）。
 *
 *   node scripts/audit-compat.mjs                     # 用 ~/.dsh
 *   node scripts/audit-compat.mjs --dsh-home /mnt/c/Users/X/.dsh
 *   node scripts/audit-compat.mjs --json
 *   node scripts/audit-compat.mjs --limit 20          # 每类列出的样本数
 *
 * 退出码：存在孤儿或不可解析的预设、配置错误、损坏或不可读的会话时为 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readEffectivePreset, sessionGenerations } from './lib/session-scan.mjs';
import { inspectProfile, presetBucket } from './lib/preset-profile.mjs';
import { auditDisplay, auditOptions } from './lib/cli-options.mjs';

const opts = auditOptions();
const HOME = opts['dsh-home'] ?? (process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
const PROFILE = opts.profile ?? 'web';
const AS_JSON = !!opts.json;
const LIMIT = opts.limit;
const INCLUDE_PRIVATE = !!opts.includePrivate;
const display = auditDisplay(INCLUDE_PRIVATE);
const sessionsRoot = path.join(HOME, 'sessions');
const redactPath = (p) => {
  if (INCLUDE_PRIVATE || typeof p !== 'string') return p;
  return '<DSH_HOME>/sessions/' + display.relative(path.relative(sessionsRoot, p)).split(path.sep).join('/');
};
const roster = inspectProfile({ home: HOME, profile: PROFILE, dumpFile: opts.dump, offline: opts.offline, forceAlias: opts.forceAlias });
const { aliasLayer, targets, map } = roster;
if (roster.error) console.error('无法核实预设配置：' + display.configError(roster.error));
const defined = roster.ids;
const rows = [];
const damaged = [];
let files = 0;

function walk(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if (dir !== sessionsRoot || error.code !== 'ENOENT') damaged.push({ file: dir, issue: 'unreadable-directory' });
    return;
  }
  for (const ent of entries) if (ent.isDirectory()) walk(path.join(dir, ent.name));
  const [selected] = sessionGenerations(entries.filter(e => !e.isDirectory()));
  if (selected) {
    const p = path.join(dir, selected.name);
    files++;
    let st, info;
    try {
      st = fs.lstatSync(p);
      if (!st.isFile()) throw new Error('非普通会话文件');
      info = readEffectivePreset(p);
    } catch (error) {
      damaged.push({ file: p, issue: !INCLUDE_PRIVATE && error.path ? error.code : error.message });
      return;
    }
    const { header, headerPreset, lastSelection, effective, events, title, firstUser } = info;
    const row = {
      id: header.id,
      file: redactPath(p),
      project: display.project(path.relative(sessionsRoot, p).split(path.sep)[0]),
      events,
      kb: Math.round(st.size / 1024),
      date: new Date(st.mtimeMs).toISOString().slice(0, 10),
      headerPreset,
      lastSelection,
      effective,
      hasTitle: Boolean(title),
    };
    if (INCLUDE_PRIVATE) row.title = title || firstUser || '';
    rows.push(row);
  }
}
walk(sessionsRoot);

const buckets = { none: [], defined: [], aliased: [], unresolved: [], orphan: [] };
for (const r of rows) buckets[presetBucket(roster, r.effective)].push(r);
const groupBy = (list) => {
  const out = Object.create(null);
  for (const r of list) { const k = r.effective; out[k] = (out[k] || 0) + 1; }
  return out;
};
const headerVsEffective = rows.filter((r) => r.headerPreset !== r.effective).length;
const result = {
  home: INCLUDE_PRIVATE ? HOME : '<DSH_HOME>',
  sessionFiles: files,
  roster: [...defined].sort(),
  rosterSource: display.source(roster.source),
  aliasCanonical: map?.canonical,
  hostAliases: roster.hostAliases,
  unconfirmedHostIds: roster.unconfirmedHostIds,
  aliasTargets: targets,
  aliasIds: Object.keys(targets).sort(),
  counts: { none: buckets.none.length, defined: buckets.defined.length, aliased: buckets.aliased.length, unresolved: buckets.unresolved.length, orphan: buckets.orphan.length },
  aliasLayer,
  configError: display.configError(roster.error),
  headerVsEffectiveMismatch: headerVsEffective,
  definedBy: groupBy(buckets.defined),
  aliasedBy: groupBy(buckets.aliased),
  unresolvedBy: groupBy(buckets.unresolved),
  orphanBy: groupBy(buckets.orphan),
  orphanSessions: buckets.orphan.sort((a, b) => b.events - a.events).slice(0, LIMIT),
  damaged: damaged.slice(0, LIMIT).map((d) => ({ file: redactPath(d.file), issue: d.issue })),
  damagedCount: damaged.length,
};

if (AS_JSON) {
  console.log(JSON.stringify(result, null, 1));
} else {
  console.log('DSH home：' + (INCLUDE_PRIVATE ? HOME : '<DSH_HOME>（默认脱敏，加 --include-private 显示本机路径与标题）'));
  console.log('会话文件：' + files + '（首帧 header 不再是唯一依据：有效 preset = 最后一条 agent-preset/selected，否则 header）');
  console.log('roster（来源：' + result.rosterSource + '）：' + [...defined].sort().join(', '));
  console.log('alias 表：' + Object.keys(targets).length + ' 个历史/退役 id（默认 → ' + map?.canonical + '）');
  console.log('分布：' + JSON.stringify(result.counts) + '   header≠有效 preset：' + headerVsEffective);
  const v35 = result.definedBy['flash-lean-ptc-v3-5'] || result.orphanBy['flash-lean-ptc-v3-5'];
  if (v35) console.log('  ' + v35 + ' 个会话使用 lean-v3.5。降级到 0.4.2 前请在支持该 ID 的版本中切换这些会话。');
  const v35b = result.definedBy['flash-lean-ptc-v3-5-balance'] || result.orphanBy['flash-lean-ptc-v3-5-balance'];
  if (v35b) console.log('  ' + v35b + ' 个会话使用 lean-v3.5 balance。降级到 0.4.2 前请在支持该 ID 的版本中切换这些会话。');
  const v36 = result.definedBy['flash-lean-ptc-v3-6'] || result.orphanBy['flash-lean-ptc-v3-6'] || result.aliasedBy['flash-lean-ptc-v3-6'];
  if (v36) console.log('  ' + v36 + ' 个会话仍记着过渡 id lean-v3.6（当前由别名层解析至 v3.5 balance；降级到 0.4.2 前请先切换）。');
  const v37 = result.definedBy['flash-lean-ptc-v3-7'] || result.orphanBy['flash-lean-ptc-v3-7'] || result.aliasedBy['flash-lean-ptc-v3-7'];
  if (v37) console.log('  ' + v37 + ' 个会话仍记着过渡 id lean-v3.7（当前由别名层解析至 v3.5 balance；降级到 0.4.2 前请先切换）。');
  if (Object.keys(result.aliasedBy).length) console.log('经宿主或 Flash 别名可解析：' + JSON.stringify(result.aliasedBy));
  const hostUnknown = roster.unconfirmedHostIds.filter(id => result.unresolvedBy[id]);
  if (hostUnknown.length) console.log('✖ 无法确认宿主预设 ' + hostUnknown.join(', ') + '，请将 DSH_INSTALL_DIR 指向对应的 DSH 安装目录再检查。');
  const missingAliases = buckets.unresolved.filter(r => Object.hasOwn(targets, r.effective));
  if (missingAliases.length) {
    console.log('✖ 当前别名层或对应目标不可用，以下历史 id 无法确认解析：' + JSON.stringify(groupBy(missingAliases)));
    console.log('   修法：改装插件卡（自带别名层），或在 profile 补丁里加回原预设行；本包不改写任何会话文件。');
  }
  if (buckets.orphan.length) {
    console.log('');
    console.log('✖ 孤儿 id（既不在 roster 也不在 alias 表 → 这些会话一定打不开）：' + JSON.stringify(result.orphanBy));
    for (const r of result.orphanSessions) {
      console.log('   ' + r.effective + ' | ' + r.events + 'ev | ' + r.kb + 'KB | ' + r.date + ' | ' + r.project + (INCLUDE_PRIVATE && r.title ? ' | ' + r.title : ''));
    }
    console.log('   请恢复提供相应 ID 的组合包或预设行，再打开会话并按需切换预设。');
  } else if (!roster.error && !damaged.length && buckets.unresolved.length === 0) {
    console.log('✓ 本次检查未发现无法解析的 ID');
  } else if (buckets.unresolved.length) {
    console.log('   孤儿 id：0，仍有 ' + buckets.unresolved.length + ' 个会话待确认');
  }
  if (damaged.length) {
    console.log('✖ 结构可疑会话：' + damaged.length);
    for (const d of result.damaged) console.log('   ' + d.issue + '  ' + d.file);
  } else {
    console.log('✓ 首帧单行 header、帧链可解');
  }
}
process.exitCode = roster.error || buckets.orphan.length || buckets.unresolved.length || damaged.length ? 1 : 0;
