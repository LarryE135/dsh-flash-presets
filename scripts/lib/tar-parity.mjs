#!/usr/bin/env node
// 纯内存 .tgz（gzip + ustar/PAX/GNU）一致性比对：不解压远端归档到磁盘，
// 同时核验路径安全、条目类型（拒绝软硬链接/设备节点）、空目录、可执行权限位与逐文件 SHA-256。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const MAX_TAR_BYTES = 128 * 1024 * 1024;

function readCString(buf, start, len) {
  let end = start + len;
  for (let i = start; i < start + len; i++) {
    if (buf[i] === 0) { end = i; break; }
  }
  return buf.subarray(start, end).toString('utf8');
}

function parseOctal(buf, start, len) {
  // GNU base-256 编码（首字节高位 0x80）
  if (buf[start] & 0x80) {
    let v = 0n;
    for (let i = start + 1; i < start + len; i++) v = (v << 8n) | BigInt(buf[i]);
    return Number(v);
  }
  const s = readCString(buf, start, len).trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) throw new Error('invalid tar octal field: ' + s);
  return parseInt(s, 8);
}

function parsePax(buf) {
  const out = {};
  let i = 0;
  while (i < buf.length) {
    const sp = buf.indexOf(0x20, i);
    if (sp <= i) break;
    const lenStr = buf.subarray(i, sp).toString('ascii');
    if (!/^\d+$/.test(lenStr)) break;
    const recLen = Number(lenStr);
    if (!Number.isSafeInteger(recLen) || recLen <= sp - i + 1 || i + recLen > buf.length) break;
    let end = i + recLen;
    if (buf[end - 1] === 0x0a) end -= 1;
    const eq = buf.indexOf(0x3d, sp + 1);
    if (eq > sp + 1 && eq < end) {
      const key = buf.subarray(sp + 1, eq).toString('utf8');
      if (key === 'path' || key === 'linkpath' || key === 'size') {
        out[key] = buf.subarray(eq + 1, end).toString('utf8');
      }
    }
    i += recLen;
  }
  return out;
}

function normalizeEntryPath(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.includes('\0')) {
    throw new Error('unsafe archive path: ' + JSON.stringify(raw));
  }
  const clean = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) {
    throw new Error('absolute archive path: ' + raw);
  }
  const parts = clean.split('/');
  if (parts.some(p => p === '' || p === '.' || p === '..')) {
    throw new Error('traversal archive path: ' + raw);
  }
  return clean;
}

export function inspectTgz(tgzPath) {
  const tar = zlib.gunzipSync(fs.readFileSync(tgzPath), { maxOutputLength: MAX_TAR_BYTES });
  const files = new Map();
  const dirs = new Set();
  let off = 0;
  let nextPax = null;
  let globalPax = {};
  let nextLongName = null;

  while (off + 512 <= tar.length) {
    const hdr = tar.subarray(off, off + 512);
    if (hdr.every(b => b === 0)) break;
    off += 512;

    const rawName = readCString(hdr, 0, 100);
    const prefix = readCString(hdr, 345, 155);
    const mode = parseOctal(hdr, 100, 8);
    let size = parseOctal(hdr, 124, 12);
    const typeFlag = hdr[156] === 0 ? '0' : String.fromCharCode(hdr[156]);
    const pax = nextPax ? { ...globalPax, ...nextPax } : globalPax;
    if (typeFlag !== 'x' && typeFlag !== 'g' && typeFlag !== 'L' && typeFlag !== 'K' && pax.size !== undefined) {
      size = Number(pax.size);
    }
    if (!Number.isSafeInteger(size) || size < 0 || off + size > tar.length) {
      throw new Error('truncated or invalid tar entry size for ' + rawName);
    }
    const payload = tar.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;

    if (typeFlag === 'x') { nextPax = parsePax(payload); continue; }
    if (typeFlag === 'g') { globalPax = { ...globalPax, ...parsePax(payload) }; continue; }
    if (typeFlag === 'L') { nextLongName = payload.toString('utf8').replace(/\0+$/, ''); continue; }
    if (typeFlag === 'K') { continue; } // GNU longlink target（随后会被硬/软链检查拦截）

    const rawFull = nextLongName ?? pax.path ?? (prefix ? prefix + '/' + rawName : rawName);
    nextPax = null;
    nextLongName = null;

    if (typeFlag === '5' || rawFull.endsWith('/')) {
      const cleanDir = normalizeEntryPath(rawFull);
      dirs.add(cleanDir);
      continue;
    }
    if (typeFlag !== '0' && typeFlag !== '\0') {
      throw new Error('disallowed archive entry type ' + JSON.stringify(typeFlag) + ': ' + rawFull);
    }
    const clean = normalizeEntryPath(rawFull);
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
    files.set(clean, { sha256, exec: (mode & 0o111) !== 0, mode: mode & 0o777 });
    // 同时登记父目录，以便统一识别仅存在的空目录差异
    const segs = clean.split('/');
    for (let d = 1; d < segs.length; d++) dirs.add(segs.slice(0, d).join('/'));
  }
  return { files, dirs };
}

export function compareTgz(pathA, pathB, labelA = 'remote', labelB = 'local', opts = {}) {
  const a = inspectTgz(pathA);
  const b = inspectTgz(pathB);
  const checkExec = opts.checkExec !== false;
  const diffs = [];
  for (const [k, infoA] of a.files) {
    const infoB = b.files.get(k);
    if (!infoB) diffs.push('missing-' + labelB + ':' + k);
    else if (infoA.sha256 !== infoB.sha256) diffs.push('mismatch:' + k);
    else if (checkExec && infoA.exec !== infoB.exec) diffs.push('mode:' + k + '(' + infoA.mode.toString(8) + '!=' + infoB.mode.toString(8) + ')');
  }
  for (const k of b.files.keys()) {
    if (!a.files.has(k)) diffs.push('extra-' + labelB + ':' + k);
  }
  for (const d of a.dirs) {
    if (!b.dirs.has(d)) diffs.push('missing-dir-' + labelB + ':' + d);
  }
  for (const d of b.dirs) {
    if (!a.dirs.has(d)) diffs.push('extra-dir-' + labelB + ':' + d);
  }
  return { ok: diffs.length === 0, count: a.files.size, diffs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  let checkExec = true;
  const pos = [];
  for (const arg of args) {
    if (arg === '--no-exec-check') checkExec = false;
    else pos.push(arg);
  }
  if (pos.length < 2) {
    console.error('usage: node scripts/lib/tar-parity.mjs [--no-exec-check] <remote.tgz> <local.tgz>');
    process.exit(2);
  }
  try {
    const res = compareTgz(pos[0], pos[1], 'remote', 'local', { checkExec });
    if (!res.ok) {
      console.error(res.diffs.slice(0, 10).join(', '));
      process.exit(1);
    }
    console.log(res.count);
  } catch (error) {
    console.error(String(error && error.message || error));
    process.exit(1);
  }
}
