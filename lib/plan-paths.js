/**
 * 会话头读取（zstd 首帧）、工作目录解析、计划产物路径判定与计划落地探测。
 */

import { existsSync, statSync, readdirSync, openSync, readSync, closeSync, realpathSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";
import { join, resolve } from "node:path";
import { dshHome } from "./fs-lock.js?api=2";

export const WRITE_TOOL_RE = /^(write|edit|multi_?edit|apply_?patch|create_?file|delete_?file|move_?file|rename_?file)/i;
export const PLAN_ROOT_FILES = new Set(["EVIDENCE.md", "P0-EXEC.yml", "P1-TARGETS.yml", "CONVENTIONS.md"]);
const PLAN_ROOT_FILES_LOWER = new Set([...PLAN_ROOT_FILES].map((s) => s.toLowerCase()));

const CACHE_MAX = 500;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const HEAD_CHUNK = 256 * 1024;
const MAX_HEAD_DECOMPRESSED = 1024 * 1024;
const MAX_MAGIC_RETRIES = 16;

export function capSet(map, k, v, max = CACHE_MAX) {
  // 命中时先删再插：刷新插入顺序，热点会话不会被新会话挤掉（LRU 近似）
  if (map.has(k)) map.delete(k);
  else if (map.size >= max) map.delete(map.keys().next().value);
  map.set(k, v);
}

// 只读文件开头的一小段并解出首帧：会话日志是多帧 zstd 且会一直变长，
// 整文件 read + 整文件解压既慢又必然失败（实测多帧报 Unknown frame descriptor）。
export function firstFrameText(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const chunk = Buffer.alloc(HEAD_CHUNK);
    const n = readSync(fd, chunk, 0, HEAD_CHUNK, 0);
    if (n <= 0) return null;
    const buf = chunk.subarray(0, n);
    // 压缩载荷内部偶发碰撞 ZSTD_MAGIC 4 字节序列：限次尝试后续边界，最后兜底整段（单帧）；限制解压输出上限防 zstd 炸弹
    let offset = 4;
    let attempts = 0;
    while (offset < n && attempts < MAX_MAGIC_RETRIES) {
      const end = buf.indexOf(ZSTD_MAGIC, offset);
      if (end < 0) break;
      attempts += 1;
      if (end > 4) {
        try { return zstdDecompressSync(buf.subarray(0, end), { maxOutputLength: MAX_HEAD_DECOMPRESSED }).toString("utf8"); } catch (error) {}
      }
      offset = end + 1;
    }
    try { return zstdDecompressSync(buf, { maxOutputLength: MAX_HEAD_DECOMPRESSED }).toString("utf8"); } catch (error) {}
    return null;
  } catch (error) {
    return null;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch (error) {} }
  }
}

export function normalizePosixSegments(input) {
  const parts = String(input).split("/");
  const out = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0 || out[out.length - 1] === "..") out.push("..");
      else out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join("/");
}

export function stripWinExtended(p) {
  if (/^\/\/\?\/UNC\//i.test(p)) return "//" + p.slice(8);
  if (/^\/\/\?\/[a-zA-Z]:\//.test(p)) return p.slice(4);
  return p;
}

function uncRootOf(norm) {
  const m = /^(\/\/[^/]+\/[^/]+)(?:\/|$)/.exec(norm);
  return m ? m[1] + "/" : "";
}

function canonicalizeAbs(norm) {
  const unc = uncRootOf(norm);
  if (unc) {
    const rest = normalizePosixSegments(norm.slice(unc.length));
    return rest.length > 0 ? unc + rest : unc;
  }
  if (/^[a-zA-Z]:(\/|$)/.test(norm)) {
    return norm.slice(0, 2) + "/" + normalizePosixSegments(norm.slice(2));
  }
  return "/" + normalizePosixSegments(norm);
}

// Windows 原生解析会把 RUNNER~1 等 8.3 短名还原为长名，保证两种写法共用文件归属记录。
const realpath = process.platform === "win32" ? realpathSync.native : realpathSync;

export function realpathLoose(absPath) {
  try { return realpath(absPath); } catch (error) { /* 目标尚未创建：逐级解析最近存在的父目录 */ }
  const norm = stripWinExtended(String(absPath).replace(/\\/g, "/"));
  const unc = uncRootOf(norm);
  const isWin = !unc && /^[a-zA-Z]:\//.test(norm);
  const root = unc || (isWin ? norm.slice(0, 3) : (norm.startsWith("/") ? "/" : ""));
  if (root === "") return absPath;
  const parts = norm.slice(root.length).split("/").filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i--) {
    const prefix = root + parts.slice(0, i).join("/");
    try {
      const rp = stripWinExtended(realpath(prefix).replace(/\\/g, "/")).replace(/\/+$/, "");
      const rest = parts.slice(i).join("/");
      return rest.length > 0 ? rp + "/" + rest : rp;
    } catch (error) { /* 继续向上 */ }
  }
  return absPath;
}

export function isPlanArtifactPath(rawPath, cwd) {
  if (typeof rawPath !== "string") return false;
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, "");
  if (cleaned.length === 0) return false;
  const norm = stripWinExtended(cleaned.replace(/\\/g, "/"));
  const isUncAbs = uncRootOf(norm) !== "";
  const isWinAbs = !isUncAbs && /^[a-zA-Z]:\//.test(norm);
  const isPosixAbs = !isUncAbs && norm.startsWith("/");
  const hasCwd = typeof cwd === "string" && cwd.length > 0;
  const rawCwdNorm = hasCwd ? stripWinExtended(cwd.replace(/\\/g, "/")) : "";
  const rawCwdUnc = uncRootOf(rawCwdNorm) !== "";
  const rawCwdWin = !rawCwdUnc && /^[a-zA-Z]:(\/|$)/.test(rawCwdNorm);
  const ci = isWinAbs || isUncAbs || rawCwdWin || rawCwdUnc || process.platform === "win32";
  // 在 Linux/macOS 上不能对 Windows UNC 或盘符 cwd 调 POSIX resolve()（会把 \\server\share 当成相对目录名）
  const absCwd = !hasCwd ? ""
    : (rawCwdUnc || rawCwdWin) ? canonicalizeAbs(rawCwdNorm)
    : resolve(cwd);
  let rel = null;
  if (isWinAbs || isUncAbs || isPosixAbs) {
    if (!hasCwd) return false;
    const normCwd = stripWinExtended(realpathLoose(absCwd).replace(/\\/g, "/"));
    const cwdIsUnc = uncRootOf(normCwd) !== "";
    const cwdIsWin = !cwdIsUnc && /^[a-zA-Z]:(\/|$)/.test(normCwd);
    const cwdIsPosix = !cwdIsUnc && normCwd.startsWith("/");
    if (isUncAbs && !cwdIsUnc) return false;
    if (isWinAbs && !cwdIsWin) return false;
    if (isPosixAbs && !cwdIsPosix) return false;
    const canonCwd = canonicalizeAbs(normCwd);
    const resolvedTarget = stripWinExtended(realpathLoose(norm).replace(/\\/g, "/"));
    const canonTarget = canonicalizeAbs(resolvedTarget);
    const prefix = canonCwd === "/" ? "/" : canonCwd.replace(/\/+$/, "") + "/";
    const cmpPrefix = ci ? prefix.toLowerCase() : prefix;
    const cmpTarget = ci ? canonTarget.toLowerCase() : canonTarget;
    if (!cmpTarget.startsWith(cmpPrefix)) return false;
    rel = canonTarget.slice(prefix.length);
  } else {
    const normalized = normalizePosixSegments(norm);
    if (normalized.length === 0 || normalized === ".." || normalized.startsWith("../")) return false;
    // 若 cwd 已知，先规范为绝对路径再复核以挡住 .plan-mode/link -> ../src 符号链接逃逸，且避免相对 cwd 触发无限递归
    if (hasCwd) {
      const joined = (rawCwdUnc || rawCwdWin)
        ? absCwd.replace(/\/+$/, "") + "/" + normalized
        : resolve(absCwd, normalized);
      return isPlanArtifactPath(joined, absCwd);
    }
    rel = normalized;
  }
  if (rel === null || rel.length === 0) return false;
  if (ci ? /^\.plan-mode\/.+$/i.test(rel) : /^\.plan-mode\/.+$/.test(rel)) return true;
  if (!rel.includes("/")) {
    return ci ? PLAN_ROOT_FILES_LOWER.has(rel.toLowerCase()) : PLAN_ROOT_FILES.has(rel);
  }
  return false;
}

// 仅为计划归属识别单一、字面量的 shell 写入。不要在引号内的示例、here-doc 正文、
// 动态路径、复合命令或后台任务中猜测目标。PTC 走实际子调用事件，不分析 run_code 源码。
function shellPlanTarget(args, cwd) {
  if (!cwd || typeof args.command !== "string" || args.command.length > 256 * 1024 || args.background || args.run_in_background) return null;
  const [line, ...body] = args.command.trim().split(/\r?\n/);
  const words = line.match(/'[^']*'|"[^"]*"|>>?|<<|\||[^\s"'<>|]+/g) ?? [];
  const tokens = [];
  let offset = 0;
  for (const word of words) {
    const start = line.indexOf(word, offset);
    if (line.slice(offset, start).trim()) return null;
    const adjacent = start === offset && tokens.length > 0;
    if (adjacent && word.startsWith(">") && /^\d+$/.test(words[tokens.length - 1])) return null;
    if (adjacent && !/^[<>|]/.test(word) && !/^[<>|]/.test(words[tokens.length - 1])) return null;
    offset = start + word.length;
    if (/^['"]/.test(word)) {
      if (word.startsWith('"') && /[$`\\]/.test(word)) return null;
      tokens.push(word.slice(1, -1));
    } else {
      // 只拒绝词首的主目录展开，路径段内部的 ~ 是字面字符。
      if (word.startsWith("~") || /[;&$`\\(){}*?!#[\]]/.test(word)) return null;
      tokens.push(word);
    }
  }
  if (line.slice(offset).trim()) return null;
  const heredoc = words.indexOf("<<");
  if (heredoc !== -1) {
    const delimiter = tokens[heredoc + 1];
    if (!/^\w+$/.test(delimiter ?? "") || body.indexOf(delimiter) !== body.length - 1 || !body.length) return null;
    tokens.splice(heredoc, 2);
    words.splice(heredoc, 2);
  } else if (body.length) return null;
  const pipe = words.indexOf("|");
  if (pipe !== -1) {
    if (!/^(?:echo|printf|cat)$/.test(tokens[0]) || tokens[pipe + 1] !== "tee" ||
        words.slice(0, pipe).some(w => /^[<>]/.test(w))) return null;
    tokens.splice(0, pipe + 1);
    words.splice(0, pipe + 1);
  }
  const dest = tokens.at(-1);
  if (!dest || !/\.(?:md|ya?ml)$/i.test(dest) || /^(?:-|~)/.test(dest)) return null;
  if (/^(?:echo|printf|cat)$/.test(tokens[0])) {
    if (!/^>>?$/.test(words.at(-2)) || words.slice(0, -2).some(w => /^[<>|]/.test(w))) return null;
  } else if (tokens[0] === "tee") {
    if (!tokens.slice(1, -1).every(w => w === "-a" || w === "--") || tokens.length < 2) return null;
  } else if (/^(?:cp|mv)$/.test(tokens[0])) {
    if (tokens.length !== 3 || /^[-<>|]/.test(tokens[1])) return null;
  } else return null;
  const base = args.workdir ?? ".";
  if (typeof base !== "string" || !base || base.startsWith("~") || base.includes("$")) return null;
  // flash-sh 的 pwd 会把 C:/work 打印成 /c/work。仅在 Windows 对字面量路径做相同转换。
  const drive = p => process.platform === "win32" ? p.replace(/^\/([a-z])(?:\/|$)/i, "$1:/") : p;
  const file = resolve(cwd, drive(base), drive(dest));
  return isPlanArtifactPath(file, cwd) ? [file] : null;
}

export function extractWriteTargets(toolName, args, cwd) {
  let obj = args;
  if (typeof obj === "string") {
    try { obj = JSON.parse(obj); } catch (error) { return null; }
  }
  if (obj === null || obj === undefined || typeof obj !== "object") return null;
  if (/^fl_bash$/i.test(toolName)) return shellPlanTarget(obj, cwd);
  if (/^apply_?patch/i.test(toolName)) {
    const patch = typeof obj.patch === "string" ? obj.patch
      : typeof obj.input === "string" ? obj.input
      : typeof obj.content === "string" ? obj.content
      : typeof obj.diff === "string" ? obj.diff : "";
    if (patch.length === 0) return null;
    // 删除文件、git 重命名或二进制补丁一律不豁免（含大小写变体的 Delete File 与 unified diff 的 +++ /dev/null）
    if (/^\*\*\*\s+Delete\s+File:/im.test(patch)
      || /^\+\+\+\s+\/dev\/null(?:\s|$)/m.test(patch)
      || /^(?:rename\s+(?:from|to)\s+|GIT\s+binary\s+patch)/m.test(patch)) return null;
    const targets = [];
    const seen = new Set();
    const push = (p) => {
      const t = String(p).split("\t")[0].trim();
      if (t.length === 0 || t === "/dev/null" || seen.has(t)) return;
      seen.add(t);
      targets.push(t);
    };
    // apply_patch 语法：*** Add File: <p> / *** Update File: <p> / *** Move to: <p>（无 File:）
    const patchRe = /^\*\*\*\s+(?:(?:Add|Update)\s+File|Move\s+to):\s*(.+)$/gim;
    let m;
    while ((m = patchRe.exec(patch)) !== null) push(m[1]);
    if (targets.length === 0) {
      const diffRe = /^(?:\+\+\+|---)\s+(?:[ab]\/)?(.+)$/gm;
      while ((m = diffRe.exec(patch)) !== null) push(m[1]);
    }
    return targets.length > 0 ? targets : null;
  }
  const paths = [];
  const push = (v) => { if (typeof v === "string" && v.trim().length > 0) paths.push(v); };
  if (/^(?:move|rename)_?file/i.test(toolName)) {
    for (const k of ["source", "src", "from", "old_path", "oldPath", "destination", "dest", "dest_path", "dst", "to", "new_path", "newPath", "target", "file_path", "filePath", "path"]) {
      push(obj[k]);
    }
    // 移动/重命名必须同时核对源与目标（至少 2 个路径），缺任一侧即按保守拦截处理
    return paths.length >= 2 ? paths : null;
  }
  for (const k of ["file_path", "filePath", "path", "target_file", "targetPath", "file", "filename"]) {
    push(obj[k]);
  }
  // multi_edit / 批量改写：无论顶层是否带路径，一律同时检查 edits / files 里的每条目标
  for (const listKey of ["edits", "files"]) {
    const list = obj[listKey];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item !== null && typeof item === "object") {
          for (const k of ["file_path", "filePath", "path", "target_file", "targetPath", "file", "filename"]) {
            push(item[k]);
          }
        }
      }
    }
  }
  return paths.length > 0 ? paths : null;
}

/** 构造带独立缓存实例的会话头 / cwd / 计划文件探测工具，避免测试动态重加载时串缓存。 */
export function createSessionInspector() {
  const headerCache = new Map();
  const headerMiss = new Map();
  const cwdCache = new Map();
  const planWrites = new Map(); // 规范路径 → 当前文件版本和确认写入它的规划阶段
  const writing = new Map(); // 规范路径 → 尚未结算的调用，不能用先返回者推断文件归属

  function sessionHeader(session) {
    const id = session !== undefined && session !== null
      ? (session.id !== undefined ? session.id : session.sessionId) : undefined;
    if (id === undefined || id === null) return null;
    const raw = String(id);
    if (raw.length === 0 || raw === "." || raw === ".." || /[\/\\\0]/.test(raw)) return null;
    const k = dshHome() + "|" + raw;
    if (headerCache.has(k)) return headerCache.get(k);
    const missedAt = headerMiss.get(k);
    if (missedAt !== undefined && Date.now() - missedAt < 1000) return null;
    let head = null;
    try {
      const root = join(dshHome(), "sessions");
      const names = raw.startsWith("session-") ? [raw] : ["session-" + raw, raw];
      outer: for (const dir of readdirSync(root)) {
        for (const name of names) {
          for (const fname of ["session.v4.jsonl.zstd", "session.v4.jsonl"]) {
            const file = join(root, dir, name, fname);
            if (!existsSync(file)) continue;
            const text = fname.endsWith(".zstd") ? firstFrameText(file) : (() => {
              let fd;
              try {
                fd = openSync(file, "r");
                const chunk = Buffer.alloc(65536);
                const n = readSync(fd, chunk, 0, chunk.length, 0);
                return n > 0 ? chunk.subarray(0, n).toString("utf8") : null;
              } catch (error) { return null; } finally { if (fd !== undefined) { try { closeSync(fd); } catch (e2) {} } }
            })();
            if (text === null) continue;
            const first = text.split("\n")[0];
            let meta;
            try {
              meta = JSON.parse(first);
            } catch {
              continue;
            }
            if (meta === null || typeof meta !== "object") continue;
            head = {
              cwd: typeof meta.cwd === "string" && meta.cwd.length > 0 ? meta.cwd : null,
              delegationDepth: typeof meta.delegationDepth === "number" && Number.isFinite(meta.delegationDepth) ? meta.delegationDepth : 0,
              origin: typeof meta.origin === "string" && meta.origin.length > 0 ? meta.origin : null,
            };
            break outer;
          }
        }
      }
    } catch (error) { head = null; }
    if (head !== null) { capSet(headerCache, k, head); headerMiss.delete(k); }
    else capSet(headerMiss, k, Date.now());
    return head;
  }

  function isSubagent(session) {
    if (session === undefined || session === null) return false;
    if (session.delegationDepth > 0 || session.header?.delegationDepth > 0) return true;
    if (session.header?.origin === "subagent" || session.origin === "subagent") return true;
    if (Number.isFinite(session.delegationDepth) || Number.isFinite(session.header?.delegationDepth)) return false;
    const head = sessionHeader(session);
    return head !== null && (head.delegationDepth > 0 || head.origin === "subagent");
  }

  function resolveCwd(session) {
    if (session === undefined || session === null) return null;
    const isDir = (v) => {
      if (typeof v !== "string" || v.length === 0) return false;
      try { return statSync(v).isDirectory(); } catch (e) { return false; }
    };
    const direct = ["cwd", "dir", "workspace", "workdir"];
    for (const f of direct) {
      if (isDir(session[f])) return resolve(session[f]);
    }
    for (const f of ["meta", "metadata", "header", "info", "state"]) {
      const box = session[f];
      if (box !== null && typeof box === "object" && isDir(box.cwd)) return resolve(box.cwd);
    }
    const id = session.id !== undefined ? session.id : session.sessionId;
    if (id === undefined || id === null) return null;
    const ck = dshHome() + "|" + String(id);
    if (cwdCache.has(ck)) return cwdCache.get(ck);
    const head = sessionHeader(session);
    const cwd = head === null || !head.cwd ? null : resolve(head.cwd);
    // 只缓存解析成功的 cwd：首轮会话头可能尚未落盘，不能把 null 永久焊死在缓存里（第六轮审计 P1-R7）
    if (cwd !== null) capSet(cwdCache, ck, cwd);
    return cwd;
  }

  function pathKey(file) {
    const path = resolve(realpathLoose(file));
    return process.platform === "win32" ? path.toLowerCase() : path;
  }

  function workspaceOf(session) {
    const cwd = resolveCwd(session);
    return cwd ? pathKey(cwd) : null;
  }

  // 每个规划阶段独立持有快照。文件名相同、修改时间接近不能证明由该会话写入。
  function createPlanProbe(session, turn, since) {
    const pending = new Map();
    const owner = Symbol();
    const before = new Map();
    const version = (file) => {
      try {
        const st = statSync(file, { bigint: true });
        if (st.isFile() && st.size > 0n && Number(st.mtimeMs) >= since - 2000) {
          return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
        }
      } catch {}
      return null;
    };
    function files(cwd) {
      const dir = join(cwd, ".plan-mode");
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter(e => (e.isFile() || e.isSymbolicLink()) && /\.(md|ya?ml)$/i.test(e.name))
          .map(e => join(dir, e.name))
          .filter(file => isPlanArtifactPath(file, cwd));
      } catch { return []; }
    }
    const initial = workspaceOf(session);
    if (initial) {
      for (const file of files(initial)) {
        const stamp = version(file);
        if (stamp) before.set(file, stamp);
      }
    }
    function finish(id, success, shellVerified = success) {
      const snapshots = pending.get(id);
      if (!snapshots) return false;
      pending.delete(id);
      for (const snapshot of snapshots) {
        const { key, file, previous, shell, ambiguous } = snapshot;
        const writers = writing.get(key);
        writers?.delete(snapshot);
        if (writers?.size === 0) writing.delete(key);
        const stamp = version(file);
        if (!stamp || stamp === previous) continue;
        const currentKey = pathKey(file);
        const certain = success && (!shell || shellVerified) && !ambiguous && key === currentKey;
        capSet(planWrites, currentKey, { stamp, owner: certain ? owner : null });
      }
      return true;
    }
    return {
      start(id, name, args) {
        const cwd = workspaceOf(session);
        if (!cwd || id == null) return;
        if (pending.has(id)) finish(id, false);
        if (pending.size >= CACHE_MAX) finish(pending.keys().next().value, false);
        const targets = extractWriteTargets(name, args, cwd) ?? [];
        const snapshots = targets.map(p => {
          const file = resolve(cwd, p.trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/"));
          const key = pathKey(file);
          const writers = writing.get(key) ?? new Set();
          const snapshot = { key, file, previous: version(file), owner, shell: /^fl_bash$/i.test(name) };
          for (const other of writers) {
            if (other.owner !== owner) other.ambiguous = snapshot.ambiguous = true;
          }
          writers.add(snapshot);
          writing.set(key, writers);
          return snapshot;
        });
        pending.set(id, snapshots);
      },
      finish,
      dispose() {
        for (const id of pending.keys()) finish(id, false);
      },
      seen() {
        const cwd = workspaceOf(session);
        if (!cwd) return null;
        if (initial && initial !== cwd) return false;
        return files(cwd).some(file => {
          const stamp = version(file);
          if (!stamp || before.get(file) === stamp) return false;
          const key = pathKey(file);
          if (writing.has(key)) return false;
          const write = planWrites.get(key);
          if (write?.stamp === stamp) return write.owner === owner;
          // 单会话保留未被工具事件覆盖的外部写入兼容，已知失败或仍在写入的版本不参与。
          return !turn?.shared;
        });
      },
    };
  }

  function isPlanArtifactWrite(name, args, session) {
    const toolName = String(name !== undefined && name !== null ? name : "");
    if ((!WRITE_TOOL_RE.test(toolName) && !/^fl_bash$/i.test(toolName)) || /^delete_?file/i.test(toolName)) return false;
    const cwd = resolveCwd(session);
    const targets = extractWriteTargets(toolName, args, cwd);
    if (targets === null || targets.length === 0) return false;
    return targets.every((p) => isPlanArtifactPath(p, cwd));
  }

  return { sessionHeader, isSubagent, resolveCwd, workspaceOf, createPlanProbe, isPlanArtifactWrite };
}
