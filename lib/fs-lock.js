/**
 * 计划模式跨进程文件锁、路径解析与持久化工具原语。
 */

import { readFileSync, writeSync, mkdirSync, renameSync, lstatSync, openSync, closeSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isTransientFileError, sleepSync } from "./fs-retry.js";
export { sleepSync, readFileRetrySync } from "./fs-retry.js";

export const HEADLESS_ENV = "DSH_PLAN_MODE_UI_HEADLESS";
const HEADLESS_PROMPT_VALUES = new Set(["prompt", "prompt-only", "sections"]);

export function dshHome() {
  const v = typeof process.env.DSH_HOME === "string" ? process.env.DSH_HOME.trim() : "";
  return v !== "" ? v : join(homedir(), ".dsh");
}

export function headlessForced() {
  const v = String(process.env[HEADLESS_ENV] ?? "").trim().toLowerCase();
  return v === "off" || v === "0" || v === "false" || v === "no";
}

export function headlessPromptOnly() {
  const v = String(process.env[HEADLESS_ENV] ?? "").trim().toLowerCase();
  return HEADLESS_PROMPT_VALUES.has(v);
}

const UNSAFE_MAP_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// withLock 的临界区是同步的。state、sessions 与统一设置共用的提交点必须仍持有对应令牌。
const heldLocks = new Map();
class LostLockError extends Error {}

function verifyOwner(dest) {
  const lock = resolve(dest + ".lock");
  const token = heldLocks.get(lock);
  if (!token) return;
  try {
    if (!lstatSync(lock).isSymbolicLink() && readFileSync(lock, "utf8") === token) return;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  throw new LostLockError("[plan-mode-ui] lost lock before commit: " + lock);
}

/** Windows 跨进程/杀毒瞬时占用重试的原子 rename；永久失败时清理 tmp 并向上抛错。 */
export function renameAtomicSync(tmp, dest) {
  const maxAttempts = process.platform === "win32" ? 8 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      verifyOwner(dest);
      renameSync(tmp, dest);
      return;
    } catch (error) {
      if (isTransientFileError(error) && attempt + 1 < maxAttempts) {
        sleepSync(10 * (attempt + 1));
        continue;
      }
      try { unlinkSync(tmp); } catch (error2) {}
      throw error;
    }
  }
}

function isStaleLock(p) {
  const st = lstatSync(p);
  if (st.isSymbolicLink()) return true;
  // 给刚创建、尚未写完令牌的进程留出时间。锁龄本身不能证明持有者已死。
  if (!st.isFile() || Date.now() - st.mtimeMs <= 3000) return false;
  const pid = Number(/^(\d+):/.exec(readFileSync(p, "utf8"))?.[1]);
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff) return true;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error?.code === "ESRCH"; } // 权限不足时保守等待
}

function tryRecoverStaleLock(lock) {
  let recovered = false;
  try {
    if (isStaleLock(lock)) {
      // 通过短命的 .recover 互斥锁串行化陈旧锁回收，消除双等待者 TOCTOU 抢删刚新建的活锁
      const recoverLock = lock + ".recover";
      let rfd = null;
      try {
        try {
          if (lstatSync(recoverLock).isSymbolicLink()) unlinkSync(recoverLock);
        } catch (e0) {}
        rfd = openSync(recoverLock, "wx");
        writeSync(rfd, process.pid + ":" + Date.now());
        if (isStaleLock(lock)) {
          const stale = lock + ".stale." + process.pid + "." + Date.now();
          renameSync(lock, stale);
          recovered = true;
          try { unlinkSync(stale); } catch (error3) {}
        }
      } catch (recErr) {
        if (recErr && recErr.code === "EEXIST") {
          try {
            if (isStaleLock(recoverLock)) unlinkSync(recoverLock);
          } catch (e4) {}
        }
      } finally {
        if (rfd !== null) {
          try { closeSync(rfd); } catch (e5) {}
          try { unlinkSync(recoverLock); } catch (e6) {}
        }
      }
    }
  } catch (error2) {}
  return recovered;
}

/**
 * 跨进程写锁：同一 $DSH_HOME 上可能同时跑多个实例（桌面端 + CLI），
 * 单纯 rename 覆盖会让最后写入者把别人的改动抹掉。加锁 + 写前以磁盘为准重载；
 * 等锁超时绝不无锁硬写，陈旧锁先原子 rename 再 unlink（避免 TOCTOU 删掉别人刚拿到的新锁）。
 */
export function withLock(lock, fn) {
  lock = resolve(lock);
  // 只有提交前发现令牌丢失才重试。重新执行锁内的读盘、合并，绝不重用旧 tmp。
  for (let retry = 0; ; retry++) {
    try { return runLocked(lock, fn); }
    catch (error) { if (!(error instanceof LostLockError) || retry >= 2) throw error; }
  }
}

function runLocked(lock, fn) {
  const dir = dirname(lock);
  const token = process.pid + ":" + Date.now() + ":" + Math.random().toString(36).slice(2);
  let fd = null;
  let winTransient = 0;
  try { mkdirSync(dir, { recursive: true }); } catch (error) {}
  for (let i = 0; i < 350 && fd === null; i++) {
    try {
      let isLink = false;
      try { isLink = lstatSync(lock).isSymbolicLink(); } catch (e0) {}
      if (isLink) {
        if (tryRecoverStaleLock(lock)) continue;
        sleepSync(10);
        continue;
      }
      fd = openSync(lock, "wx");
      try {
        writeSync(fd, token);
      } catch (writeErr) {
        try { closeSync(fd); } catch (e2) {}
        try { unlinkSync(lock); } catch (e3) {}
        fd = null;
        throw writeErr;
      }
    } catch (error) {
      let isLink = false;
      try { isLink = lstatSync(lock).isSymbolicLink(); } catch (e0) {}
      if (error && error.code !== "EEXIST" && !isLink) {
        // Windows 上刚 unlink 的锁文件偶发短暂 EPERM/EBUSY/EACCES（delete-pending / 杀软句柄）：有界重试
        if (isTransientFileError(error) && winTransient < 20) {
          winTransient += 1;
          sleepSync(10);
          continue;
        }
        throw error;
      }
      if (tryRecoverStaleLock(lock)) continue;
      sleepSync(10);
    }
  }
  if (fd === null) {
    throw new Error("[plan-mode-ui] lock acquisition timed out: " + lock);
  }
  const previous = heldLocks.get(lock);
  heldLocks.set(lock, token);
  try {
    return fn();
  } finally {
    if (previous) heldLocks.set(lock, previous);
    else heldLocks.delete(lock);
    try { closeSync(fd); } catch (error) {}
    // 存活者的锁不会被其他等待者回收。外部替换的令牌也不能误删。
    const maxDelAttempts = process.platform === "win32" ? 5 : 1;
    for (let a = 0; a < maxDelAttempts; a++) {
      try {
        if (!lstatSync(lock).isSymbolicLink() && readFileSync(lock, "utf8") === token) unlinkSync(lock);
        break;
      } catch (error) {
        if (isTransientFileError(error) && a + 1 < maxDelAttempts) {
          sleepSync(10);
          continue;
        }
        break;
      }
    }
  }
}

export function mergeSessionMap(diskMap, memMap, setPair, delKey, now, ttlMs, maxEntries) {
  // 以磁盘最新快照为权威基线，仅叠加本次显式变更（setPair / delKey），避免陈旧内存表复活跨进程已删除条目
  const merged = new Map();
  for (const [k, ts] of diskMap) {
    if (typeof k !== "string" || UNSAFE_MAP_KEYS.has(k)) continue;
    if (typeof ts === "number" && now - ts < ttlMs) merged.set(k, ts);
  }
  if (setPair !== undefined && typeof setPair[0] === "string" && !UNSAFE_MAP_KEYS.has(setPair[0])) {
    // 先删再插移到队尾，防止刚写入的热键在超出 maxEntries 时被首项淘汰
    merged.delete(setPair[0]);
    merged.set(setPair[0], setPair[1]);
  }
  if (typeof delKey === "string") merged.delete(delKey);
  while (merged.size > maxEntries) merged.delete(merged.keys().next().value);
  // 保留未过期的非字符串内存键（无 id 会话对象键），绝不落盘为 "[object Object]" 也不在重载时误清
  const ephemeral = [];
  for (const [k, ts] of memMap) {
    if (typeof k === "string") continue;
    if (delKey !== undefined && k === delKey) continue;
    if (typeof ts === "number" && now - ts < ttlMs) ephemeral.push([k, ts]);
  }
  if (setPair !== undefined && typeof setPair[0] !== "string" && setPair[0] !== undefined && setPair[0] !== null) {
    const idx = ephemeral.findIndex(([k]) => k === setPair[0]);
    if (idx >= 0) ephemeral.splice(idx, 1);
    ephemeral.push([setPair[0], setPair[1]]);
  }
  memMap.clear();
  for (const [k, ts] of merged) memMap.set(k, ts);
  for (const [k, ts] of ephemeral.slice(-maxEntries)) memMap.set(k, ts);
  const obj = Object.create(null);
  for (const [k, ts] of merged) obj[k] = ts;
  return obj;
}
