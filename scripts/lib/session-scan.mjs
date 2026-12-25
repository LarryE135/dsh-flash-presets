import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MAX_ZSTD_BYTES, decompressZstdFrames, splitZstdFrames } from './zstd-frames.mjs';

const SESSION_FILE_RE = /^session(?:\.v([1-9][0-9]*))?\.jsonl(\.zstd)?$/;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const decodeText = bytes => utf8.decode(bytes);

// 与 dsh-session-persistence-jsonl 的 encodeSegment / projectDir 一致（按 UTF-16 码元）。
function escapeUnit(ch) {
  return '~' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
}
export function sessionDirName(id) {
  if (typeof id !== 'string' || !id) throw new Error('无效的会话 ID');
  return id.replace(id === '.' || id === '..' ? /\./g : /[^A-Za-z0-9._-]/g, escapeUnit);
}
export function projectKey(cwd) {
  if (cwd === undefined) return '_no-cwd';
  if (typeof cwd !== 'string' || !cwd) throw new Error('无效的会话工作目录');
  const readable = cwd.replace(/[/\\:]+/g, '-').replace(/[^A-Za-z0-9._-]/g, escapeUnit);
  return '--' + ((readable.replace(/^-+/, '') || 'root').slice(0, 251)) + '--';
}

export function parseEvent(line) {
  const ev = JSON.parse(line);
  if (typeof ev?.type !== 'string' || !ev.type) throw new Error('无效的会话事件');
  if (ev.type === 'agent-preset/selected' && typeof ev.data?.agentPreset !== 'string')
    throw new Error('无效的预设选择事件');
  return ev;
}

// DSH 要求首帧正好是一条换行结尾的 header。后续帧是连续的 JSONL 字节流，
// 不能在帧之间补换行，也不能在 UTF-8 字符中间分别解码。
export function readEffectivePreset(file) {
  const compressed = file.endsWith('.zstd');
  if (!compressed && fs.statSync(file).size > DEFAULT_MAX_ZSTD_BYTES) {
    throw new Error('未压缩会话日志超过大小上限（' + DEFAULT_MAX_ZSTD_BYTES + ' 字节）');
  }
  let bytes = fs.readFileSync(file);
  if (compressed) {
    const { frames, truncated } = splitZstdFrames(bytes);
    if (truncated || !frames.length) throw new Error('zstd 帧不完整或为空');
    const parts = decompressZstdFrames(frames);
    if (parts[0].length <= 1 || parts[0].indexOf(10) !== parts[0].length - 1)
      throw new Error('首帧必须只有一条完整的 header');
    bytes = Buffer.concat(parts);
    if (bytes.at(-1) !== 10) throw new Error('末尾事件未写完');
  }
  const lines = decodeText(bytes).split('\n').filter(Boolean);
  if (!lines.length) throw new Error('空会话日志');
  const header = parseHeader(lines[0]);
  if (compressed && (!Number.isSafeInteger(header.version) || header.version < 0))
    throw new Error('无效的会话世代');
  const headerPreset = header.agentPreset ?? null;
  let lastSelection = null, title = null, firstUser = null;
  for (let i = 1; i < lines.length; i++) {
    let ev;
    try { ev = parseEvent(lines[i]); } catch { throw new Error('无效的会话事件，记录 ' + (i + 1)); }
    if (ev.type === 'agent-preset/selected') lastSelection = ev.data.agentPreset;
    if (ev.type === 'session/title') title = ev.data?.title || ev.data?.text || title;
    if (firstUser === null && (ev.type === 'user/message' || ev.type === 'message/user')) {
      const content = ev.data?.text ?? ev.data?.content ?? ev.data?.message?.content;
      const text = Array.isArray(content)
        ? content.find(part => part?.type === 'text' && typeof part.text === 'string')?.text : content;
      if (typeof text === 'string') firstUser = text.slice(0, 240).replace(/\s+/g, ' ').slice(0, 60);
    }
  }
  return { header, headerPreset, lastSelection, effective: lastSelection ?? headerPreset,
    events: lines.length - 1, title, firstUser };
}

export function parseHeader(line) {
  let header;
  try { header = JSON.parse(line); } catch { throw new Error('无效的会话 header'); }
  if (header?.type !== 'session' || typeof header.id !== 'string' || !header.id) throw new Error('首行不是 session header');
  if (header.agentPreset != null && typeof header.agentPreset !== 'string') throw new Error('无效的 header.agentPreset');
  return header;
}

// 同目录只处理当前世代，同世代优先选择压缩日志。
export function sessionGenerations(entries) {
  const generations = [];
  for (const { name } of entries) {
    const match = SESSION_FILE_RE.exec(name);
    if (match) generations.push({ name, version: Number(match[1] ?? 0), compressed: !!match[2] });
  }
  return generations.sort((a, b) => b.version - a.version || Number(b.compressed) - Number(a.compressed));
}

export function listSessionFiles(root) {
  const out = [];
  let slugEntries;
  try { slugEntries = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const slugEnt of slugEntries) {
    if (!slugEnt.isDirectory()) continue;
    const slugDir = path.join(root, slugEnt.name);
    let sessEntries;
    try { sessEntries = fs.readdirSync(slugDir, { withFileTypes: true }); } catch { continue; }
    for (const sessEnt of sessEntries) {
      if (!sessEnt.isDirectory()) continue;
      const dir = path.join(slugDir, sessEnt.name);
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      const [current] = sessionGenerations(entries.filter(ent => ent.isFile()));
      if (current) out.push(path.join(dir, current.name));
    }
  }
  return out;
}

/** 给 doctor/其它脚本用：只读扫描每个会话的有效 preset（最后一条 agent-preset/selected 优先，否则 header），不改文件。 */
export async function scanSessions(home, isLegacy) {
  const files = listSessionFiles(path.join(home, 'sessions'));
  const legacy = new Map();
  const skipped = [];
  for (const file of files) {
    let effective;
    try { ({ effective } = readEffectivePreset(file)); } catch (error) {
      skipped.push([file, error.message]);
      continue;
    }
    if (!isLegacy(effective)) continue;
    if (!legacy.has(effective)) legacy.set(effective, []);
    legacy.get(effective).push(file);
  }
  return { files: files.length, legacy, skipped };
}
