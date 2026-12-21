// fl-bash 有界输出捕获与磁盘溢出（64 MB FIFO 淘汰 + 24h 清理 + 流式超时标记）。
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { errorText } from "./env.js?api=2";

export const SPILL_TOTAL_CAP = 64 * 1024 * 1024;
export const SPILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SPILL_PREFIX = "fl-bash-spill-";
export const LEGACY_SPILL_PREFIXES = Object.freeze(["dsh-flash-sh-spill-"]);
const ownSpillName = (n) => n.startsWith(SPILL_PREFIX) || LEGACY_SPILL_PREFIXES.some((p) => n.startsWith(p));
export const TIMEOUT_MARK = /flash-sh: timed out after [0-9.]+s, process tree killed/;

// 会话对象只作弱键，目录使用随机名。总容量和淘汰仍按进程计。
const sessionSpills = new WeakMap();
function scopeFor(session) {
  if (!session || typeof session !== "object") return undefined;
  let scope = sessionSpills.get(session);
  if (!scope) {
    scope = { dir: undefined, active: new Set(), disposed: false };
    sessionSpills.set(session, scope);
  }
  return scope;
}
const ownedDirs = new Set();
let cleanupRegistered = false;
const spillState = { dir: undefined, dirError: undefined, used: 0, seq: 0, files: [] };

export function _resetSpill(opts = {}) {
  spillState.dir = opts.dir;
  spillState.dirError = undefined;
  spillState.used = opts.used ?? 0;
  spillState.files = [];
}

export function spillUsage() {
  return { dir: spillState.dir, used: spillState.used, cap: SPILL_TOTAL_CAP };
}

function evictOldSpills(needBytes) {
  const kept = [];
  const touchedDirs = new Set();
  while (spillState.used + needBytes > SPILL_TOTAL_CAP && spillState.files.length > 0) {
    const old = spillState.files.shift();
    let freed = false;
    try {
      fs.unlinkSync(old.file);
      freed = true;
    } catch (error) {
      if (error && error.code === "ENOENT") freed = true;
    }
    if (freed) {
      spillState.used = Math.max(0, spillState.used - old.size);
      touchedDirs.add(path.dirname(old.file));
    } else kept.push(old);
  }
  if (kept.length > 0) spillState.files.unshift(...kept);
  // 回收已被淘汰清空的非默认目录，避免长驻宿主持续累积空目录
  for (const dir of touchedDirs) {
    if (dir === spillState.dir || !ownedDirs.has(dir)) continue;
    try {
      if (fs.readdirSync(dir).length === 0) {
        fs.rmdirSync(dir);
        ownedDirs.delete(dir);
      }
    } catch {}
  }
}

/** 会话销毁时回收其专属 spill 目录与已登记的文件字节配额。 */
export function cleanupSessionSpill(session) {
  const scope = sessionSpills.get(session);
  if (!scope) return false;
  sessionSpills.delete(session);
  scope.disposed = true;
  // 先结清在写文件的配额、关闭句柄，迟到的流只保留内存头尾。
  for (const capture of scope.active) {
    capture.finish();
    capture.file = undefined;
    capture.spillError = "session disposed";
  }
  const dir = scope.dir;
  if (dir === undefined) return false;
  let removed = false;
  try { removed = removeSpillDir(dir); } catch { /* 占用中的文件留给 FIFO 或退出清理 */ }
  if (removed || !fs.existsSync(dir)) {
    ownedDirs.delete(dir);
    const keep = [];
    for (const f of spillState.files) {
      if (path.dirname(f.file) === dir) spillState.used = Math.max(0, spillState.used - f.size);
      else keep.push(f);
    }
    spillState.files = keep;
  }
  return removed;
}

function spillDir(scope) {
  const existing = scope ? scope.dir : spillState.dir;
  if (existing !== undefined) {
    const st = fs.lstatSync(existing, { throwIfNoEntry: false });
    if (st?.isDirectory() && !st.isSymbolicLink()) return existing;
    ownedDirs.delete(existing);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), SPILL_PREFIX));
  try { fs.chmodSync(dir, 0o700); } catch {}
  if (scope) scope.dir = dir;
  else spillState.dir = dir;
  ownedDirs.add(dir);
  if (!cleanupRegistered) {
    cleanupRegistered = true;
    process.once("exit", () => {
      if (process.env.DSH_FL_BASH_KEEP_SPILL === "1") return;
      for (const own of ownedDirs) {
        try { removeSpillDir(own); } catch {}
      }
    });
  }
  return dir;
}

const SPILL_FILE = /^([0-9a-f]{32}|\d+-\d+-\d+-[0-9a-f]{6})\.(stdout|stderr)\.log$/;

/**
 * 删掉一个 spill 目录：名字须以 SPILL_PREFIX 开头、是真目录（不是链接）、里面只有 spill 日志文件；
 * 逐个 unlink 再 rmdir，不递归。混进了别的东西就不动，返回 false。
 */
export function removeSpillDir(dir) {
  if (typeof dir !== "string" || !ownSpillName(path.basename(dir))) return false;
  let st;
  try { st = fs.lstatSync(dir); } catch (error) { return false; }
  if (!st.isDirectory() || st.isSymbolicLink()) return false;
  const inner = fs.readdirSync(dir, { withFileTypes: true });
  if (!inner.every((f) => f.isFile() && SPILL_FILE.test(f.name))) return false;
  for (const f of inner) fs.unlinkSync(path.join(dir, f.name));
  fs.rmdirSync(dir);
  return true;
}

/**
 * 删掉 root 下本插件留下、修改时间早于 maxAgeMs 的 spill 目录；返回删掉的路径。
 */
export function cleanupStaleSpills(root = os.tmpdir(), maxAgeMs = SPILL_MAX_AGE_MS, now = Date.now()) {
  const removed = [];
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (error) { return removed; }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  for (const e of entries) {
    if (!ownSpillName(e.name)) continue;
    const p = path.join(root, e.name);
    if (p === spillState.dir || ownedDirs.has(p)) continue;
    try {
      const st = fs.lstatSync(p);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (uid !== undefined && st.uid !== uid) continue;
      if (now - st.mtimeMs <= maxAgeMs) continue;
      const inner = fs.readdirSync(p, { withFileTypes: true });
      if (!inner.every((f) => f.isFile() && SPILL_FILE.test(f.name))) continue;
      for (const f of inner) fs.unlinkSync(path.join(p, f.name));
      fs.rmdirSync(p);
      removed.push(p);
    } catch (error) {}
  }
  return removed;
}

/** 从 buf 的 end 往回退到 UTF-8 字符边界（不把多字节字符切开）。 */
export function utf8HeadEnd(buf, end) {
  if (end >= buf.length) return buf.length;
  let i = end;
  while (i > 0 && (buf[i] & 0xc0) === 0x80) i -= 1;
  return i;
}

/** 从 start 往后跳到下一个字符开头。 */
export function utf8TailStart(buf, start) {
  let i = Math.max(0, start);
  while (i < buf.length && (buf[i] & 0xc0) === 0x80) i += 1;
  return i;
}

export class Capture {
  constructor(limit, label, session) {
    this.scope = scopeFor(session);
    this.limit = Math.max(2, limit);
    this.label = label;
    this.pre = [];
    this.preSize = 0;
    this.tail = [];
    this.tailSize = 0;
    this.total = 0;
    this.fd = undefined;
    this.file = undefined;
    this.spilledBytes = 0;
    this.spillRecorded = false;
    this.spillError = undefined;
    this.spillCapped = false;
    this.lastBytes = Buffer.alloc(0);
  }
  get truncated() { return this.total > this.limit; }
  openSpill() {
    if (this.scope?.disposed) {
      this.spillError = "session disposed";
      return;
    }
    evictOldSpills(1);
    if (spillState.used >= SPILL_TOTAL_CAP) {
      this.spillCapped = true;
      return;
    }
    try {
      const openInDir = () => {
        const dir = spillDir(this.scope);
        spillState.seq += 1;
        const file = path.join(dir, crypto.randomBytes(16).toString("hex") + "." + this.label + ".log");
        return { file, fd: fs.openSync(file, "wx", 0o600) };
      };
      let opened;
      try {
        opened = openInDir();
      } catch (error) {
        if (error && error.code === "ENOENT") {
          opened = openInDir();
        } else {
          throw error;
        }
      }
      this.file = opened.file;
      this.fd = opened.fd;
      this.scope?.active.add(this);
      const head = Buffer.concat(this.pre);
      this.write(head);
    } catch (error) {
      this.spillError = errorText(error);
      this.closeSpill();
      this.file = undefined;
    }
  }
  write(buf) {
    if (this.fd === undefined || buf.length === 0) return;
    evictOldSpills(buf.length);
    const room = SPILL_TOTAL_CAP - spillState.used;
    if (room <= 0) { this.capSpill(); return; }
    const part = buf.length > room ? buf.subarray(0, room) : buf;
    try {
      for (let offset = 0; offset < part.length;) {
        const n = fs.writeSync(this.fd, part.subarray(offset));
        if (!n) throw new Error("spill write made no progress");
        offset += n;
        spillState.used += n;
        this.spilledBytes += n;
      }
    } catch (error) {
      this.spillError = errorText(error);
      this.closeSpill();
      return;
    }
    if (part.length < buf.length) this.capSpill();
  }
  capSpill() {
    if (this.fd === undefined) return;
    // 达到硬上限后由工具结果标注截断，不能再往文件追加未计入配额的标记。
    this.spillCapped = true;
    this.closeSpill();
  }
  closeSpill() {
    if (this.fd === undefined) return;
    try { fs.closeSync(this.fd); } catch (error) {}
    this.fd = undefined;
  }
  push(buf) {
    const before = this.total;
    this.total += buf.length;
    const TAIL_MARK_WINDOW = 4096;
    this.lastBytes = Buffer.concat([this.lastBytes, buf.length > TAIL_MARK_WINDOW ? buf.subarray(buf.length - TAIL_MARK_WINDOW) : buf]);
    if (this.lastBytes.length > TAIL_MARK_WINDOW) this.lastBytes = this.lastBytes.subarray(this.lastBytes.length - TAIL_MARK_WINDOW);
    if (this.preSize < this.limit) {
      const take = buf.subarray(0, this.limit - this.preSize);
      this.pre.push(take);
      this.preSize += take.length;
    }
    const keep = Math.ceil(this.limit / 2);
    const tailBuf = buf.length > keep ? buf.subarray(buf.length - keep) : buf;
    this.tail.push(tailBuf);
    this.tailSize += tailBuf.length;
    while (this.tail.length > 1 && this.tailSize - this.tail[0].length >= keep) this.tailSize -= this.tail.shift().length;
    if (before <= this.limit && this.total > this.limit) {
      if (this.fd === undefined && this.file === undefined && this.spillError === undefined) this.openSpill();
      const inPre = Math.max(0, this.limit - before);
      this.write(buf.subarray(inPre));
    } else if (this.total > this.limit) {
      this.write(buf);
    }
  }
  finish() {
    this.closeSpill();
    this.scope?.active.delete(this);
    if (this.file && !this.spillRecorded) {
      spillState.files.push({ file: this.file, size: this.spilledBytes });
      this.spillRecorded = true;
    }
  }
  text() {
    const pre = Buffer.concat(this.pre);
    if (!this.truncated) return pre.toString("utf8");
    const headBudget = Math.floor(this.limit / 2);
    const tailBudget = this.limit - headBudget;
    const head = pre.subarray(0, utf8HeadEnd(pre, headBudget));
    const all = Buffer.concat(this.tail);
    const tailBuf = all.subarray(utf8TailStart(all, all.length - tailBudget));
    const omitted = this.total - head.length - tailBuf.length;
    return head.toString("utf8") + "\n…[" + omitted + " bytes omitted]…\n" + tailBuf.toString("utf8");
  }
  endsWithTimeoutMark() {
    return this.label !== "stdout" && TIMEOUT_MARK.test(this.lastBytes.toString("utf8"));
  }
}
