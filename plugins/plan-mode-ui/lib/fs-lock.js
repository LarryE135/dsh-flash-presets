/**
 * 计划模式跨进程文件锁、路径解析与持久化工具原语。
 */

import { readFileSync, writeSync, mkdirSync, renameSync, statSync, openSync, closeSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const HEADLESS_ENV = "DSH_PLAN_MODE_UI_HEADLESS";
const HEADLESS_PROMPT_VALUES = new Set(["prompt", "prompt-only", "sections"]);

export function dshHome() {
  const v = process.env.DSH_HOME;
  return v !== undefined && v !== "" ? v : join(homedir(), ".dsh");
}

export function headlessForced() {
  const v = String(process.env[HEADLESS_ENV] ?? "").trim().toLowerCase();
  return v === "off" || v === "0" || v === "false" || v === "no";
}

export function headlessPromptOnly() {
  const v = String(process.env[HEADLESS_ENV] ?? "").trim().toLowerCase();
  return HEADLESS_PROMPT_VALUES.has(v);
}

export function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (error) {}
}

/**
 * 跨进程写锁：同一 $DSH_HOME 上可能同时跑多个实例（桌面端 + CLI），
 * 单纯 rename 覆盖会让最后写入者把别人的改动抹掉。加锁 + 写前以磁盘为准重载；
 * 等锁超时绝不无锁硬写，陈旧锁先原子 rename 再 unlink（避免 TOCTOU 删掉别人刚拿到的新锁）。
 */
export function withLock(lock, fn) {
  const dir = join(dshHome(), "plan-mode-ui");
  const token = process.pid + ":" + Date.now() + ":" + Math.random().toString(36).slice(2);
  let fd = null;
  try { mkdirSync(dir, { recursive: true }); } catch (error) {}
  for (let i = 0; i < 120 && fd === null; i++) {
    try {
      fd = openSync(lock, "wx");
      try { writeSync(fd, token); } catch (error) {}
    } catch (error) {
      // 非 EEXIST（如 EACCES/EROFS/ENOENT）：立刻抛出真实错误，避免同步阻塞事件循环 1.2s
      if (error && error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 3000) {
          const stale = lock + ".stale." + process.pid + "." + Date.now();
          renameSync(lock, stale);
          try { unlinkSync(stale); } catch (error3) {}
          continue;
        }
      } catch (error2) {}
      sleepSync(10);
    }
  }
  if (fd === null) {
    throw new Error("[plan-mode-ui] lock acquisition timed out: " + lock);
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch (error) {}
    // 仅当锁文件仍归本调用方所有时才 unlink，防止因陈旧锁回收误删新持有者的锁
    try {
      if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
    } catch (error) {}
  }
}

export function mergeSessionMap(diskMap, memMap, setPair, delKey, now, ttlMs, maxEntries) {
  const merged = new Map();
  for (const [k, ts] of diskMap) {
    if (typeof ts === "number" && now - ts < ttlMs) merged.set(k, ts);
  }
  for (const [k, ts] of memMap) {
    if (typeof ts === "number" && now - ts < ttlMs) {
      const prev = merged.get(k);
      if (prev === undefined || ts > prev) merged.set(k, ts);
    }
  }
  if (setPair !== undefined) merged.set(setPair[0], setPair[1]);
  if (delKey !== undefined) merged.delete(delKey);
  while (merged.size > maxEntries) merged.delete(merged.keys().next().value);
  memMap.clear();
  for (const [k, ts] of merged) memMap.set(k, ts);
  const obj = {};
  for (const [k, ts] of merged) obj[k] = ts;
  return obj;
}
