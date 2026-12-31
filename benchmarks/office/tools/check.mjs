#!/usr/bin/env node
// 办公基准测试 v1 / 办公追加测试 v1 的结构与完整性校验器（L1 结构分）。
// 判据：必备文件齐、每个输入文件 sha256 复算一致、prompt/input_manifest 哈希复算一致、
//       题面里声明的交付表头 == task_manifest.outputs 的 headers、目录清单哈希一致、
//       inputs 的字节保持策略（.gitattributes -text）存在。
// 用法：node benchmarks/office/tools/check.mjs [--quiet]
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..", "..");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha(readFileSync(p));
function parseCsvHeaderCols(line) {
  const cols = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"' && cur.trim() === "") {
      cur = "";
      inQuotes = true;
    } else if (ch === ",") {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}
const quiet = process.argv.includes("--quiet");
function requireTasks(ids, prefix, count, suite) {
  const expected = Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  if (ids.size !== count || expected.some(id => !ids.has(id))) fail(suite, "题目编号应为 " + expected.join(", "));
}

const problems = [];
const notes = [];
const fail = (where, msg) => problems.push(where + ": " + msg);

// 题面里「交付 x.csv：a,b,c。」的列序提取（容忍全角冒号与中英逗号混用）
function declaredHeaders(promptText) {
  const out = {};
  // 动词可能是「交付 / 另交 / 输出 / 写入」；字段表后面常跟「，覆盖…」「source_ref=…」等附加说明，
  // 所以只取开头连续的裸标识符，遇到第一个非标识符就停。
  const re = /(?:交付|另交|输出|写入)\s*([A-Za-z0-9_.\-]+\.csv)\s*[：:]\s*([^。\n]*)/g;
  let m;
  while ((m = re.exec(promptText)) !== null) {
    const cols = [];
    for (const raw of m[2].split(/[,，]/)) {
      const tok = raw.trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tok)) break;
      cols.push(tok);
    }
    if (cols.length > 0) out[m[1]] = cols;
  }
  return out;
}

function checkTask(where, dir) {
  const need = ["任务说明.md", "task_manifest.json", "input_manifest.json", "inputs"];
  const have = existsSync(dir) ? readdirSync(dir) : [];
  for (const n of need) if (!have.includes(n)) fail(where, "缺少 " + n);
  if (need.some((n) => !have.includes(n))) return { skipped: true };

  const promptPath = join(dir, "任务说明.md");
  const prompt = readFileSync(promptPath, "utf8");
  const manifest = JSON.parse(readFileSync(join(dir, "task_manifest.json"), "utf8"));
  const inputManifest = JSON.parse(readFileSync(join(dir, "input_manifest.json"), "utf8"));

  // 1) 输入逐文件 sha256（拒绝缺失/重复路径）
  let inputs = 0;
  let inputBytes = 0;
  const registered = new Set();
  for (const f of inputManifest.files || []) {
    const normPath = typeof f?.path === "string" ? f.path.replace(/\\/g, "/") : "";
    if (!normPath) { fail(where, "input_manifest.json 存在缺失或非法的 path"); continue; }
    if (registered.has(normPath)) { fail(where, "input_manifest.json 存在重复输入路径 " + normPath); continue; }
    registered.add(normPath);
    const p = join(dir, "inputs", normPath);
    if (!existsSync(p)) { fail(where, "输入缺文件 " + normPath); continue; }
    const buf = readFileSync(p);
    inputs += 1;
    inputBytes += buf.length;
    if (sha(buf) !== f.sha256) fail(where, "输入哈希不符 " + normPath);
    if (typeof f.bytes === "number" && buf.length !== f.bytes) fail(where, "输入字节数不符 " + normPath);
  }
  // 目录里多出来的输入（manifest 未登记）
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const rel = relative(join(dir, "inputs"), p).split("\\").join("/");
        if (!registered.has(rel)) fail(where, "输入未登记 " + rel);
      }
    }
  };
  walk(join(dir, "inputs"));

  // 1b) 文本件必须是 LF：git 的 * text=auto eol=lf 会在 clone/checkout 时把 CRLF 改成 LF，
  //     那样这些文件参与计算的 sha256 会漂移（inputs 已用 -text 例外保护，文本件则直接要求 LF）。
  for (const f of ["task_manifest.json", "input_manifest.json", "任务说明.md"]) {
    const p = join(dir, f);
    if (existsSync(p) && readFileSync(p).includes("\r\n")) {
      fail(where, f + " 含 CRLF：git 规范化后会与哈希不符，请先转成 LF 再回写哈希");
    }
  }

  // 2) 题面与 input_manifest 的哈希（缺失或为空即失败，避免删除字段绕过校验）
  if (typeof manifest.prompt_sha256 !== "string" || manifest.prompt_sha256.trim().length === 0) {
    fail(where, "task_manifest.json 缺少 prompt_sha256");
  } else if (shaFile(promptPath) !== manifest.prompt_sha256) {
    fail(where, "prompt_sha256 与 任务说明.md 不一致（改题面后要回写）");
  }
  if (typeof manifest.input_manifest_sha256 !== "string" || manifest.input_manifest_sha256.trim().length === 0) {
    fail(where, "task_manifest.json 缺少 input_manifest_sha256");
  } else if (shaFile(join(dir, "input_manifest.json")) !== manifest.input_manifest_sha256) {
    fail(where, "input_manifest_sha256 与 input_manifest.json 不一致");
  }

  // 3) 题面声明的交付表头 == manifest.headers
  const declared = declaredHeaders(prompt);
  for (const [file, spec] of Object.entries(manifest.outputs || {})) {
    const d = declared[file];
    if (d === undefined) { fail(where, "题面未声明交付表头 " + file); continue; }
    if (d.join(",") !== (spec.headers || []).join(",")) {
      fail(where, file + " 表头不一致：题面[" + d.join(",") + "] vs manifest[" + (spec.headers || []).join(",") + "]");
    }
  }
  for (const file of Object.keys(declared)) {
    if (!(file in (manifest.outputs || {}))) fail(where, "题面声明了 manifest 里没有的交付文件 " + file);
  }

  // 4) 输入件不得与交付件同构：inputs 里的 CSV 表头等于本题声明的交付表头，
  //    基本只可能是把真值伪装成输入（真值只应存在于私有仓库）。
  const outHeaderSet = new Set(Object.values(manifest.outputs || {}).map((o) => (o.headers || []).join(",")));
  for (const f of inputManifest.files || []) {
    if (!/\.csv$/i.test(f.path)) continue;
    const p = join(dir, "inputs", f.path);
    if (!existsSync(p)) continue;
    const line = readFileSync(p, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)[0] || "";
    const h = parseCsvHeaderCols(line).join(",");
    if (outHeaderSet.has(h)) {
      fail(where, "输入件与交付件同构：" + f.path + " 的表头等于本题交付表头（真值不能当输入）");
    }
  }

  return { inputs, inputBytes, outputs: Object.keys(manifest.outputs || {}) };
}

// ---- 基准套 ----
const baseRoot = join(ROOT, "base-v1");
if (!existsSync(baseRoot)) fail("base-v1", "目录不存在");
else {
  const catalog = JSON.parse(readFileSync(join(baseRoot, "任务目录.json"), "utf8"));
  if (!Array.isArray(catalog) || catalog.length === 0) {
    fail("base-v1", "任务目录.json 为空或格式错误");
  } else {
    const actualDirs = readdirSync(baseRoot, { withFileTypes: true })
      .filter((e) => {
        if (e.isDirectory()) return true;
        if (e.isSymbolicLink()) {
          try { return statSync(join(baseRoot, e.name)).isDirectory(); } catch { return true; }
        }
        return false;
      })
      .map((e) => e.name)
      .sort();
    const catalogIds = catalog.map((t) => (typeof t?.task_id === "string" ? t.task_id : ""));
    const catalogIdSet = new Set(catalogIds.filter(Boolean));
    if (catalogIdSet.size !== catalog.length) {
      fail("base-v1", "任务目录.json 存在缺失或重复的 task_id");
    }
    const actualDirSet = new Set(actualDirs);
    requireTasks(actualDirSet, "O", 8, "base-v1");
    for (const d of actualDirs) {
      if (!catalogIdSet.has(d)) {
        fail("base-v1", "发现未在 任务目录.json 中登记的目录：" + d);
      }
    }
    for (const id of catalogIdSet) {
      if (!actualDirSet.has(id)) {
        fail("base-v1", "任务目录.json 登记了不存在的题目目录：" + id);
      }
    }
    for (const t of catalog) {
      if (typeof t?.task_id !== "string" || t.task_id.length === 0) continue;
      const where = "base-v1/" + t.task_id;
      const dir = join(baseRoot, t.task_id);
      const r = checkTask(where, dir);
      if (r.skipped) continue;
      if (typeof t.manifest_sha256 !== "string" || t.manifest_sha256.trim().length === 0) {
        fail(where, "任务目录.json 缺少 manifest_sha256");
      } else if (shaFile(join(dir, "task_manifest.json")) !== t.manifest_sha256) {
        fail(where, "任务目录.json 的 manifest_sha256 与 task_manifest.json 不一致");
      }
      if (typeof t.input_files === "number" && t.input_files !== r.inputs) {
        fail(where, "任务目录 input_files=" + t.input_files + " 实际 " + r.inputs);
      }
      if (typeof t.input_bytes === "number" && t.input_bytes !== r.inputBytes) {
        fail(where, "任务目录 input_bytes=" + t.input_bytes + " 实际 " + r.inputBytes);
      }
      if (!quiet) console.log("  · " + t.task_id + " 输入 " + r.inputs + " 个 / " + r.inputBytes + " B，交付 " + r.outputs.join(","));
    }
    const catCsv = join(baseRoot, "任务目录.csv");
    if (!existsSync(catCsv)) {
      fail("base-v1", "缺少 任务目录.csv");
    } else {
      const lines = readFileSync(catCsv, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim().length > 0);
      const hdr = parseCsvHeaderCols(lines[0] || "");
      const columns = ["task_id", "title", "scale", "input_files", "input_bytes", "output_rows", "manifest_sha256"];
      if (hdr.length !== columns.length || columns.some(k => !hdr.includes(k))) fail("base-v1", "任务目录.csv 表头错误");
      const pending = new Map(catalog.map(task => [task?.task_id, task]));
      for (const line of lines.slice(1)) {
        const values = parseCsvHeaderCols(line);
        const id = values[hdr.indexOf("task_id")];
        const task = pending.get(id);
        if (!task || values.length !== hdr.length) {
          fail("base-v1", "任务目录.csv 记录无效或编号重复 " + id);
          continue;
        }
        pending.delete(id);
        const output = Object.entries(task.output_rows ?? {}).map(([file, rows]) => file + ":" + rows).join(";");
        for (const k of columns) {
          if (values[hdr.indexOf(k)] !== (k === "output_rows" ? output : String(task[k]))) {
            fail(id, "任务目录.csv 与 JSON 不符 " + k);
          }
        }
      }
      for (const id of pending.keys()) fail("base-v1", "任务目录.csv 缺少 " + id);
      if (lines.length - 1 !== catalog.length) {
        fail("base-v1", "任务目录.csv 行数 " + (lines.length - 1) + " ≠ 任务目录.json 题目数 " + catalog.length);
      }
    }
    notes.push("base-v1 题目数 " + catalog.length);
  }
}

// ---- 追加套 ----
const addRoot = join(ROOT, "addendum-v1");
if (!existsSync(addRoot)) fail("addendum-v1", "目录不存在");
else {
  const addDirs = readdirSync(addRoot, { withFileTypes: true })
    .filter((e) => {
      if (e.isDirectory()) return true;
      if (e.isSymbolicLink()) {
        try { return statSync(join(addRoot, e.name)).isDirectory(); } catch { return true; }
      }
      return false;
    })
    .map((e) => e.name)
    .sort();
  const ids = [];
  for (const d of addDirs) {
    if (/^[A-Z]\d+$/.test(d)) ids.push(d);
    else fail("addendum-v1", "发现非标准题目目录：" + d);
  }
  requireTasks(new Set(ids), "P", 5, "addendum-v1");
  for (const id of ids) {
    const where = "addendum-v1/" + id;
    const r = checkTask(where, join(addRoot, id));
    if (r.skipped) continue;
    if (!quiet) console.log("  · " + id + " 输入 " + r.inputs + " 个 / " + r.inputBytes + " B，交付 " + r.outputs.join(","));
  }
  notes.push("addendum-v1 题目数 " + ids.length);
}

// ---- 字节保持策略：inputs 不能被 git 规范化，否则 sha256 全部失效 ----
const gitattributes = existsSync(join(REPO, ".gitattributes")) ? readFileSync(join(REPO, ".gitattributes"), "utf8") : "";
if (!/benchmarks\/office\/\*\*\/inputs\/\*\*\s+-text/.test(gitattributes)) {
  fail(".gitattributes", "缺少 benchmarks/office/**/inputs/** -text：git 会把 CRLF 规范化成 LF，导致输入 sha256 全部失效");
}

// ---- 公开评分标准：自证哈希 + 私有指纹齐备 ----
const gradePath = existsSync(join(ROOT, "grading", "公开评分标准", "文件校验.json"))
  ? join(ROOT, "grading", "公开评分标准", "文件校验.json")
  : null;
if (gradePath === null) {
  fail("grading", "缺少 grading/公开评分标准/文件校验.json：评分规则没有版本锚点");
} else {
  const doc = JSON.parse(readFileSync(gradePath, "utf8"));
  const gradeFiles = Array.isArray(doc.files) ? doc.files : [];
  if (gradeFiles.length === 0) fail("grading", "文件校验.json 缺少 files 列表（评分规则文件清单为空）");
  for (const f of gradeFiles) {
    const p = join(dirname(gradePath), f.name);
    if (!existsSync(p)) { fail("grading", "缺少 " + f.name); continue; }
    const buf = readFileSync(p);
    if (sha(buf) !== f.sha256) fail("grading", f.name + " 内容与 文件校验.json 不符（规则被改动过）");
    if (typeof f.bytes === "number" && buf.length !== f.bytes) fail("grading", f.name + " 字节数不符");
  }
  if ((doc.source_fingerprints || []).length === 0) fail("grading", "文件校验.json 缺少 source_fingerprints（防泄漏守卫没有黑名单）");
  notes.push("评分规则 " + gradeFiles.length + " 个文件自证一致，私有指纹 " + (doc.source_fingerprints || []).length + " 条");
}

// ---- 汇总 ----
for (const n of notes) if (!quiet) console.log("  " + n);
if (problems.length === 0) {
  console.log("\n✓ 办公基准测试校验通过（结构 + 完整性 + 表头一致性）");
  process.exit(0);
} else {
  console.log("\n✗ 发现 " + problems.length + " 个问题：");
  for (const p of problems) console.log("   - " + p);
  process.exit(1);
}
