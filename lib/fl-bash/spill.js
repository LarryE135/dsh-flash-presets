// fl-bash 有界输出捕获与磁盘溢出（64 MB FIFO 淘汰 + 24h 清理 + 流式超时标记）。
import { isUtf8 } from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { errorText } from "./env.js?api=5";

export const SPILL_TOTAL_CAP = 64 * 1024 * 1024;
export const SPILL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SPILL_PREFIX = "fl-bash-spill-";
export const LEGACY_SPILL_PREFIXES = Object.freeze(["dsh-flash-sh-spill-"]);
/** 显式 raw 模式和非法 UTF-8 共用同一内联上限及落盘配额。 */
export const RAW_INLINE_MAX = 2048;
const ownSpillName = (n) => n.startsWith(SPILL_PREFIX) || LEGACY_SPILL_PREFIXES.some((p) => n.startsWith(p));
export const TIMEOUT_MARK = /flash-sh: timed out after (\d+(?:\.\d+)?)s, process tree killed(?:\r?\n)?$/;

// 独立版和组合包分别加载模块，交接期间在途命令仍共用同一份配额和 FIFO。
const spillState = globalThis[Symbol.for("dsh-flash-sh/spill@1")] ??= {
  dir: undefined, dirError: undefined, used: 0, seq: 0, files: [],
  sessionSpills: new WeakMap(), ownedDirs: new Set(), cleanupRegistered: false,
};
const { sessionSpills, ownedDirs } = spillState;
function scopeFor(session) {
  if (!session || typeof session !== "object") return undefined;
  let scope = sessionSpills.get(session);
  if (!scope) {
    scope = { dir: undefined, active: new Set(), disposed: false };
    sessionSpills.set(session, scope);
  }
  return scope;
}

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
    if (old.pinned) { kept.push(old); continue; }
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
  if (!spillState.cleanupRegistered) {
    spillState.cleanupRegistered = true;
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
  constructor(limit, label, session, encoding = "utf-8") {
    this.scope = scopeFor(session);
    this.raw = encoding === "raw";
    this.limit = Math.max(1, limit);
    this.label = label;
    this.pre = [];
    this.preSize = 0;
    this.tail = [];
    this.tailSize = 0;
    this.total = 0;
    this.fd = undefined;
    this.file = undefined;
    this.spilledBytes = 0;
    this.spillRecord = undefined;
    this.spillError = undefined;
    this.spillCapped = false;
    this.lastBytes = Buffer.alloc(0);
    // 严格流式 UTF-8 校验：跨块保留未完成序列，结束时检查残缺尾字节。
    // 合法 U+FFFD（EF BF BD）按普通三字节字符通过；不按码页猜测或解码。
    this.invalidUtf8 = false;
    this.utf8Error = undefined;
    this.utf8Need = 0;
    this.utf8Min = 0x80;
    this.utf8Max = 0xbf;
    this.utf8SeqStart = 0;
  }
  get truncated() { return this.total > this.limit; }
  get needsSpill() {
    // 同时限制原始字节和编码后的正文，避免 Base64 膨胀绕开用户的小输出预算。
    return this.truncated || ((this.raw || this.invalidUtf8) && (this.total > RAW_INLINE_MAX || Math.ceil(this.total / 3) * 4 > this.limit));
  }
  scanUtf8(buf, base) {
    if (this.invalidUtf8) return;
    // 整块合法且没有跨块前缀时走原生校验，只有拆开的字符或非法输入需要逐字节定位。
    if (this.utf8Need === 0 && isUtf8(buf)) return;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      const off = base + i;
      if (this.utf8Need > 0) {
        if (b < this.utf8Min || b > this.utf8Max) {
          this.invalidUtf8 = true;
          this.utf8Error = { offset: off, reason: "invalid UTF-8 continuation byte 0x" + b.toString(16).padStart(2, "0") };
          return;
        }
        this.utf8Need -= 1;
        this.utf8Min = 0x80;
        this.utf8Max = 0xbf;
        continue;
      }
      if (b <= 0x7f) continue;
      if (b >= 0xc2 && b <= 0xdf) {
        this.utf8Need = 1; this.utf8Min = 0x80; this.utf8Max = 0xbf; this.utf8SeqStart = off; continue;
      }
      if (b === 0xe0) {
        this.utf8Need = 2; this.utf8Min = 0xa0; this.utf8Max = 0xbf; this.utf8SeqStart = off; continue;
      }
      if ((b >= 0xe1 && b <= 0xec) || b === 0xee || b === 0xef) {
        this.utf8Need = 2; this.utf8Min = 0x80; this.utf8Max = 0xbf; this.utf8SeqStart = off; continue;
      }
      if (b === 0xed) {
        this.utf8Need = 2; this.utf8Min = 0x80; this.utf8Max = 0x9f; this.utf8SeqStart = off; continue;
      }
      if (b === 0xf0) {
        this.utf8Need = 3; this.utf8Min = 0x90; this.utf8Max = 0xbf; this.utf8SeqStart = off; continue;
      }
      if (b >= 0xf1 && b <= 0xf3) {
        this.utf8Need = 3; this.utf8Min = 0x80; this.utf8Max = 0xbf; this.utf8SeqStart = off; continue;
      }
      if (b === 0xf4) {
        this.utf8Need = 3; this.utf8Min = 0x80; this.utf8Max = 0x8f; this.utf8SeqStart = off; continue;
      }
      this.invalidUtf8 = true;
      this.utf8Error = { offset: off, reason: "invalid UTF-8 leading byte 0x" + b.toString(16).padStart(2, "0") };
      return;
    }
  }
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
    this.scanUtf8(buf, before);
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
  static finishAll(...streams) {
    // 两条流都写完才进入 FIFO，避免写第二条流时淘汰同一次调用的第一份原文。
    for (const c of streams) c.finishCapture();
    for (const c of streams) {
      if (c.file && !c.spillRecord) {
        c.spillRecord = { file: c.file, size: c.spilledBytes };
        spillState.files.push(c.spillRecord);
      }
    }
  }
  // Jobs 合并两条流后可能超出展示预算。此时内联流的原文还在 pre，
  // 补写期间不能从 FIFO 淘汰本次已经保存的另一条流。
  static saveForJob(streams) {
    for (const c of streams) if (c.spillRecord) c.spillRecord.pinned = true;
    try {
      for (const c of streams) {
        if (c.total && !c.truncated && !c.file && !c.spillError && !c.spillCapped) c.openSpill();
      }
      Capture.finishAll(...streams);
    } finally {
      for (const c of streams) if (c.spillRecord) c.spillRecord.pinned = false;
    }
  }
  finish() { Capture.finishAll(this); }
  finishCapture() {
    if (!this.invalidUtf8 && this.utf8Need > 0) {
      this.invalidUtf8 = true;
      this.utf8Error = { offset: this.utf8SeqStart, reason: "incomplete UTF-8 sequence at end of stream" };
    }
    // 原文超过内联上限但未截断时，完整字节仍在 pre 里。
    if (this.needsSpill && !this.truncated && !this.file && this.spillError === undefined && !this.spillCapped) {
      this.openSpill();
    }
    this.closeSpill();
    this.scope?.active.delete(this);
  }
  text() {
    // raw 的结构化结果可直接做 Base64 解码，说明和路径由 renderResult 单独呈现。
    if (this.raw) return this.needsSpill ? "" : Buffer.concat(this.pre).toString("base64");
    return this.invalidUtf8 ? this.invalidNotice() : this.previewText();
  }
  previewText() {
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
  invalidNotice() {
    const e = this.utf8Error ?? { offset: 0, reason: "invalid UTF-8" };
    const lines = [
      "[fl_bash: " + this.label + " is not valid UTF-8 (" + e.reason + " at byte " + e.offset + "); " + this.total + " raw bytes. No code page was guessed.]",
    ];
    if (!this.needsSpill) {
      lines.push("[raw " + this.label + " base64: " + Buffer.concat(this.pre).toString("base64") + "]");
    } else if (this.spillError !== undefined || this.spillCapped) {
      const why = this.spillError ?? "spill cap reached";
      lines.push("[full raw output could not be saved: " + why + "]");
      if (this.file) lines.push("[partial raw output (" + this.spilledBytes + " bytes): " + this.file + "]");
    } else if (this.file) {
      lines.push("[full raw output saved: " + this.file + "]");
    } else {
      lines.push("[full raw output not saved]");
    }
    return lines.join("\n");
  }
  endsWithTimeoutMark(seconds) {
    if (this.label !== "stderr") return false;
    const match = TIMEOUT_MARK.exec(this.lastBytes.toString("utf8"));
    return !!match && (seconds === undefined || Number(match[1]) === Number(seconds));
  }
}
