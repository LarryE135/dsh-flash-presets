#!/usr/bin/env node
// 私有评测资产防泄漏守卫（7 道闸：指纹 / 命名 / 目录表格 / 同构表头 / 禁 Python / 目录行数 / 历史 git blob）。
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, dirname, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const GRADING = join(REPO, "benchmarks", "office", "grading", "公开评分标准", "文件校验.json");
const OFFICE = join(REPO, "benchmarks", "office");
const problems = [];

const git = (args, encoding = "utf8") => {
  try {
    const out = execFileSync("git", args, {
      cwd: REPO,
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return encoding === "binary" ? out.toString("binary") : out.toString("utf8");
  } catch { return null; }
};
const hasGit = existsSync(join(REPO, ".git"));

// ---- ① 黑名单：公开规则文档自证的私有库指纹 ----
const fingerprints = new Map();
if (!existsSync(GRADING)) {
  problems.push("找不到 " + relative(REPO, GRADING) + "：没有它就无法确定私有库指纹，守卫形同虚设");
} else {
  const doc = JSON.parse(readFileSync(GRADING, "utf8"));
  for (const s of doc.source_fingerprints || []) fingerprints.set(s.sha256, s.source);
  if (fingerprints.size === 0) problems.push("文件校验.json 里没有 source_fingerprints：守卫缺少黑名单");
}

// ---- ② 命名黑名单 ----
const NAME_PATTERNS = [
  /(^|\/)reference\//i,
  /(^|\/)(gold|expected|truth|answers?)(\/|$)/i,
  /truth\.json$/i,
  /private[-_]stage/i,
  /评测方私有材料/,
  /(^|\/)(bench|score|score_one|grade_batch|build_suite|oracle_check|selftest)\.py$/i,
];

// ---- 采集：将进仓库的文件集合 ----
let files = [];
let mode = "git";
if (hasGit && git(["rev-parse", "--git-dir"]) !== null) {
  const lsTracked = git(["ls-files", "-z"]);
  const lsUntracked = git(["ls-files", "-z", "-o", "--exclude-standard"]);
  const staged = git(["ls-files", "-s", "-z"]);
  if (lsTracked === null || lsUntracked === null || staged === null) {
    problems.push("git ls-files 执行失败或超缓冲，无法完整采集待入库文件（fail-closed）");
  } else {
    const listed = lsTracked + lsUntracked;
    files = listed.split("\0").filter(Boolean).map((p) => join(REPO, p));
    for (const entry of staged.split("\0").filter(Boolean)) {
      const tab = entry.indexOf("\t");
      const meta = entry.slice(0, tab);
      const path = entry.slice(tab + 1);
      if (meta.startsWith("120000") && path.startsWith("benchmarks/")) {
        problems.push("软链接：" + path + "（git 存链接不存内容，会让字节扫描失明）");
      }
    }
  }
} else {
  mode = "walk";
  const skip = new Set([".git", "node_modules"]);
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!skip.has(e.name)) walk(join(dir, e.name)); }
      else if (e.isFile()) files.push(join(dir, e.name));
    }
  };
  walk(REPO);
  problems.push("未检测到 git：改为遍历目录，软链与历史提交两道闸失效（请在仓库内运行）");
}

// ---- 结构性规则需要的元数据：每题的交付表头 ----
const taskDirs = [];
if (existsSync(OFFICE)) {
  for (const set of readdirSync(OFFICE, { withFileTypes: true })) {
    if (!set.isDirectory()) continue;
    for (const t of readdirSync(join(OFFICE, set.name), { withFileTypes: true })) {
      if (!t.isDirectory() || !/^[OP]\d\d$/.test(t.name)) continue;
      const dir = join(OFFICE, set.name, t.name);
      const tmPath = join(dir, "task_manifest.json");
      if (!existsSync(tmPath)) continue;
      const tm = JSON.parse(readFileSync(tmPath, "utf8"));
      const outHeaders = new Set(Object.values(tm.outputs || {}).map((o) => (o.headers || []).join("|")));
      taskDirs.push({ rel: "benchmarks/office/" + set.name + "/" + t.name, dir, outHeaders });
    }
  }
}
const normCsvHeader = (line) => line.split(",").map((s) => s.trim().replace(/^"(.*)"$/, "$1").trim()).join("|");
const readHeader = (p) => {
  const buf = readFileSync(p);
  if (buf.length > 4 * 1024 * 1024) return null;
  const line = buf.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/)[0] || "";
  return normCsvHeader(line);
};

const TABULAR = /\.(csv|tsv|xlsx?)$/i;
const isTaskInput = (rel) => /^benchmarks\/office\/[^/]+\/[^/]+\/inputs\//.test(rel);
const isCatalogCsv = (rel) => /^benchmarks\/office\/[^/]+\/任务目录\.csv$/.test(rel);

for (const file of files) {
  const rel = relative(REPO, file).split("\\").join("/");
  let st;
  try { st = statSync(file); } catch { continue; }
  if (!st.isFile()) continue;

  if (fingerprints.size > 0) {
    const h = createHash("sha256").update(readFileSync(file)).digest("hex");
    if (fingerprints.has(h)) {
      problems.push("私有资产泄漏：" + rel + " 与私有库 " + fingerprints.get(h) + " 字节相同（改名也拦得住）");
      continue;
    }
  }
  // 真值 JSON 伪装成别的名字（t.json / notes.md…）：按**结构**判，不按文件名判。
  if (st.size < 8 * 1024 * 1024 && /\.(json|txt|md|csv)$/i.test(rel)) {
    const text = readFileSync(file).toString("utf8").replace(/^\uFEFF/, "").trim();
    if (text.startsWith("{")) {
      try {
        const obj = JSON.parse(text);
        if (obj && typeof obj === "object" && obj.tables && obj.task_id && Array.isArray(obj.input_files)) {
          problems.push("真值 JSON 被伪装成：" + rel + "（结构含 tables/task_id/input_files）");
          continue;
        }
      } catch { /* 不是 JSON，忽略 */ }
    }
  }
  for (const re of NAME_PATTERNS) {
    if (re.test(rel)) { problems.push("可疑私有资产：" + rel + "（命中命名黑名单 " + String(re) + "）"); break; }
  }
  if (rel.startsWith("benchmarks/office/") && TABULAR.test(rel) && !isTaskInput(rel) && !isCatalogCsv(rel)) {
    problems.push("表格文件出现在 inputs/ 之外：" + rel + "（公开侧只发布输入件；真值/交付答案只能在私有仓库）");
  }
  if (isTaskInput(rel) && /\.csv$/i.test(rel)) {
    const h = readHeader(file);
    for (const t of taskDirs) {
      if (t.outHeaders.has(h)) {
        problems.push("输入件与交付件同构：" + rel + " 表头等于 " + t.rel + " 的交付表头（真值伪装成输入）");
        break;
      }
    }
  }
  if (rel.startsWith("benchmarks/office/") && extname(rel).toLowerCase() === ".py") {
    problems.push("benchmarks/office 下不应出现 Python：" + rel + "（公开侧只放 check.mjs）");
  }
  if (isCatalogCsv(rel)) {
    const jsonPath = file.replace(/\.csv$/, ".json");
    const header = readHeader(file);
    if (!header || !header.split("|").includes("task_id")) {
      problems.push("任务目录.csv 表头不像题目清单：" + rel);
    } else if (existsSync(jsonPath)) {
      const rows = readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0).length - 1;
      const expect = JSON.parse(readFileSync(jsonPath, "utf8")).length;
      if (rows !== expect) problems.push("任务目录.csv 行数 " + rows + " ≠ 任务目录.json 题目数 " + expect + "：" + rel);
    }
  }
}

// ---- ⑦ 历史闸：扫描所有可达 git blob（指纹 / 交付表头 / truth.json 结构）----
if (hasGit) {
  const objects = git(["rev-list", "--all", "--objects"]);
  if (objects === null) {
    problems.push("历史闸（git rev-list --all --objects）执行失败或超缓冲，无法扫描历史提交（fail-closed）");
  } else {
    const paths = new Map();
    for (const line of objects.split("\n")) {
      const sp = line.indexOf(" ");
      if (sp < 0) continue;
      const sha = line.slice(0, sp).trim();
      const path = line.slice(sp + 1).trim();
      if (sha && !paths.has(sha)) paths.set(sha, path);
    }
    const checkBlob = (sha, path, buf) => {
      const h = createHash("sha256").update(buf).digest("hex");
      if (fingerprints.has(h)) {
        problems.push("历史 blob 命中私有指纹：" + (path || sha.slice(0, 8)) + " ← " + fingerprints.get(h));
        return;
      }
      // 按 UTF-8 解码首行（支持中文表头与单行压缩 JSON；不再因缺少换行提前 return）
      const nlIdx = buf.indexOf(0x0a);
      const headSlice = nlIdx >= 0 ? buf.subarray(0, Math.min(nlIdx, 8192)) : buf.subarray(0, Math.min(buf.length, 8192));
      const firstLine = headSlice.toString("utf8").replace(/^\uFEFF/, "").replace(/\r$/, "");
      if (firstLine.includes(",") && firstLine.length < 4000) {
        const hv = normCsvHeader(firstLine);
        for (const t of taskDirs) {
          if (t.outHeaders.has(hv)) {
            problems.push("历史 blob 是交付件形状的表格：" + (path || sha.slice(0, 8)) + " 表头等于 " + t.rel + " 的交付表头");
            break;
          }
        }
      }
      // 真值 JSON（含单行压缩格式）：必须能解析成对象且带 tables/task_id/input_files 三个键。
      if (buf.length < 8 * 1024 * 1024 && /^\s*\{/.test(firstLine)) {
        try {
          const obj = JSON.parse(buf.toString("utf8").replace(/^\uFEFF/, ""));
          if (obj && typeof obj === "object" && obj.tables && obj.task_id && Array.isArray(obj.input_files)) {
            problems.push("历史 blob 是 truth.json 形状：" + (path || sha.slice(0, 8)));
          }
        } catch { /* 不是 JSON，忽略 */ }
      }
    };

    const validShas = [];
    for (const [sha, path] of paths) {
      // native/ 下是 flash-sh 解释器的 Rust 源码与它自己的微基准（如 native/flash-sh/bench/bench.py），
      // 不是评测资产；本地分支里有它会让 --all 历史扫描误报（0.3.4 审计 P2）。内容指纹检查照常执行。
      if (path && !path.startsWith("native/")) {
        for (const re of NAME_PATTERNS) {
          if (re.test(path)) { problems.push("历史提交里出现过私有资产：" + path + "（即使已删除，仍可从历史恢复）"); break; }
        }
      }
      if (/^[0-9a-f]{40,64}$/.test(sha)) validShas.push(sha);
    }

    // 单次 --batch-check 筛出非空 blob + 单进程流式 --batch 读取（替代逐对象 fork，Windows 上提速 >160×）
    let scanned = 0;
    const blobShas = [];
    if (validShas.length > 0) {
      const checkRes = spawnSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
        cwd: REPO,
        input: validShas.join("\n") + "\n",
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      if (checkRes.status === 0 && typeof checkRes.stdout === "string") {
        for (const line of checkRes.stdout.split("\n")) {
          if (!line) continue;
          const parts = line.split(" ");
          if (parts.length >= 3 && parts[1] === "blob" && Number(parts[2]) > 0) {
            blobShas.push(parts[0]);
          }
        }
      } else {
        problems.push("历史闸 git cat-file --batch-check 失败（status=" + String(checkRes.status) + "）");
      }
    }
    if (blobShas.length > 0) {
      await new Promise((resolve, reject) => {
        const child = spawn("git", ["cat-file", "--batch"], { cwd: REPO, stdio: ["pipe", "pipe", "pipe"] });
        let buf = Buffer.alloc(0);
        let state = "header";
        let curSha = "";
        let curSize = 0;
        let stderr = "";
        child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
        child.stdout.on("data", (chunk) => {
          buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
          while (true) {
            if (state === "header") {
              const nl = buf.indexOf(0x0a);
              if (nl < 0) break;
              const header = buf.subarray(0, nl).toString("utf8").trim();
              buf = buf.subarray(nl + 1);
              const parts = header.split(" ");
              if (parts.length >= 3 && parts[1] === "blob") {
                curSha = parts[0];
                curSize = Number(parts[2]);
                state = "body";
              }
            } else {
              if (buf.length < curSize + 1) break;
              const body = buf.subarray(0, curSize);
              buf = buf.subarray(curSize + 1); // 消费尾随换行
              scanned += 1;
              checkBlob(curSha, paths.get(curSha) || "", body);
              state = "header";
            }
          }
        });
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) reject(new Error("git cat-file --batch exited " + code + ": " + stderr.trim()));
          else if (state !== "header" || scanned !== blobShas.length) {
            problems.push("历史闸 git cat-file --batch 输出不完整（已扫 " + scanned + "/" + blobShas.length + "）");
            resolve();
          } else resolve();
        });
        child.stdin.end(blobShas.join("\n") + "\n");
      });
    }
    if (problems.length === 0) console.log("  （历史闸：扫了 " + scanned + " 个 blob）");
  }
}

if (problems.length === 0) {
  console.log("✓ 防泄漏守卫通过（" + mode + " 采集 " + files.length + " 个待入库文件，" +
    fingerprints.size + " 条私有指纹，" + taskDirs.length + " 题交付表头基线，0 命中）");
} else {
  const uniq = [...new Set(problems)];
  console.log("✗ 防泄漏守卫失败：" + uniq.length + " 个问题");
  for (const p of uniq) console.log("   - " + p);
  process.exit(1);
}