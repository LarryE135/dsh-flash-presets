// 两个存储直接依赖此模块。热更新时宿主可能还缓存着未提供读取重试的旧版 fs-lock.js。
import { readFileSync } from "node:fs";

const WIN_TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export function isTransientFileError(error) {
  return process.platform === "win32" && WIN_TRANSIENT_CODES.has(error?.code);
}

export function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return;
  } catch (error) {}
  const until = Date.now() + Math.max(0, ms);
  while (Date.now() < until) { /* 极罕见无 SharedArrayBuffer 环境兜底 */ }
}

/** Windows 短暂占用时有限重试。永久错误交给调用方，避免把读取失败当成空配置写回。 */
export function readFileRetrySync(file, encoding = "utf8") {
  for (let attempt = 1; ; attempt++) {
    try {
      return readFileSync(file, encoding);
    } catch (error) {
      if (!isTransientFileError(error) || attempt >= 8) throw error;
      sleepSync(10 * attempt);
    }
  }
}
