#!/usr/bin/env node
/**
 * merge-presets.mjs 的回归用例（第四轮审计 P0/P1 那一批）。
 *
 *   node scripts/test-merge-presets.mjs
 *
 * 指定文件时即使未安装 js-yaml 也会执行内置解析与注册表校验。
 *
 * 覆盖的是真实踩过的坑：
 *   ① 裸行完整条目（199 行）以前被截成 13 行 → 判成「安装器写的」→ 删头留尾、写出坏 YAML；
 *   ② 卸载路径没有兜底 → 半条残留静默落盘；
 *   ③ 包装行带行尾注释 → 同 id 两份，永久两份；
 *   ④ - insert: 数组里混别人的条目 / 注释 → 以前整数组连坐删除；
 *   ⑤ 两条都被用户改过 → 以前写一个空托管块（insert: null）。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withoutRuntimeBlock } from "./lib/runtime-block.mjs";
import { isDeepStrictEqual } from "node:util";
import { readItems } from "./lib/patch-yaml.mjs";
import { blockRows, composedRows, presetDefinitions, resolveProfileRow } from "./lib/preset-profile.mjs";
import { compactionExpression } from '../lib/compaction-config.js';
import { readmeFiles } from './readme-locales.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "..");
const MERGE = join(here, "merge-presets.mjs");
const VERIFY = join(here, "verify-yaml.mjs");
const PRESETS = join(REPO, "presets");
const dir = mkdtempSync(join(tmpdir(), "merge-presets-test-"));
process.env.DSH_HOME = dir;
process.env.DSH_PROFILE = "web";
delete process.env.DSH_INSTALL_DIR;
for (const key of Object.keys(process.env)) if (key.startsWith('DSH_FLASH_PRESETS_')) delete process.env[key];
const effective = text => presetDefinitions(composedRows(readItems(text), { patch: true }));
const insertRow = text => '- insert:\n' + text.replace(/^(?=.)/gm, '    ');
// 临时目录必须自己收：以前只建不删，CI（自托管 runner）与本地每跑一次漏一个目录
process.on("exit", () => { try { rmSync(dir, { recursive: true, force: true }); } catch (error) {} });
let seq = 0;
const rows = [];
const check = (name, cond, extra) => rows.push({ name, ok: !!cond, extra: extra === undefined ? "" : String(extra).slice(0, 120) });

// 同一张卡的重复：config.id 是缩进行，包装行是 "- id: preset-…"，两者都在同一文件里各出现一次
const verifyOk = (v) => v === 0;
const idCount = (text, id) => [...text.matchAll(new RegExp("^[ \\t]+id: " + id + "$", "gm"))].length;
const managedBlock = (text) => {
  const m = /# >>> dsh-flash-presets[^\n]*\n([\s\S]*?)# <<< dsh-flash-presets/.exec(text);
  return m === null ? null : m[1];
};

function run(text, args = [], label = "case") {
  const file = join(dir, label + "-" + (++seq) + ".yml");
  writeFileSync(file, text);
  let code = 0, err = "";
  try {
    execFileSync(process.execPath, [MERGE, "--patch", file, "--presets-dir", PRESETS, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    code = e.status === null ? -1 : e.status;
    err = String(e.stderr || "");
  }
  let verifyCode = 0;
  try {
    execFileSync(process.execPath, [VERIFY, file], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    verifyCode = e.status === null ? -1 : e.status;
  }
  return { code, err, verifyCode, after: readFileSync(file, "utf8") };
}

for (const [tag, input] of [
  ['comment', '# previously used preset-flash-lean-ptc-v3-balance and preset-flash-lean-ptc-v3\n[]\n'],
  ['override', '- id: preset-flash-lean-ptc-v3-lite\n  disabled: true\n'],
  ['description', '- id: user\n  config:\n    description: |-\n      preset-flash-lean-ptc-v3-balance\n'],
]) {
  const result = run(input, [], tag);
  check(tag + ' 不生成兼容定义', result.code === 0 && !/order: 99/.test(result.after), result.err);
}

// 全新安装（仅 v3.5，且脚本路径自动转为原生 PTC）、幂等重装、旧 v3/balance 托管块升级保留 order:99 兼容行与 --no-legacy-* 跳过。
{
  const fresh = run("[]\n", [], "fresh");
  check("全新安装只写 v3.5 一行且转为原生 PTC", fresh.code === 0 && idCount(fresh.after, "flash-lean-ptc-v3-5") === 1
    && idCount(fresh.after, "flash-lean-ptc-v3") === 0
    && idCount(fresh.after, "flash-lean-ptc-v3-balance") === 0
    && !/^\s*name:\s*['"]?dsh-flash-presets\/hybrid/m.test(fresh.after) && fresh.after.includes("mode: ptc"), fresh.err);
  const rerun = run(fresh.after, [], "rerun");
  check("全新安装后重装不改内容", rerun.code === 0 && rerun.after === fresh.after, rerun.err);
  const oldBalanceBlock = "# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>\n- insert:\n"
    + "    - id: preset-flash-lean-ptc-v3\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3\n"
    + "    - id: preset-flash-lean-ptc-v3-balance\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-balance\n"
    + "# <<< dsh-flash-presets: managed block <<<\n";
  const upgraded = run(oldBalanceBlock, [], "upgrade-balance");
  check("旧 v3/balance 托管块升级保留 v3.5 + order:99 v3/balance 兼容行", upgraded.code === 0
    && idCount(upgraded.after, "flash-lean-ptc-v3-5") === 1
    && idCount(upgraded.after, "flash-lean-ptc-v3") === 1
    && idCount(upgraded.after, "flash-lean-ptc-v3-balance") === 1
    && !/^\s*name:\s*['"]?dsh-flash-presets\/hybrid/m.test(upgraded.after)
    && /order: 99/.test(upgraded.after) && /勿选/.test(upgraded.after), upgraded.err);
  const upgradedRerun = run(upgraded.after, [], "upgrade-balance-rerun");
  check("带 v3/balance 兼容行重装幂等", upgradedRerun.code === 0 && upgradedRerun.after === upgraded.after, upgradedRerun.err);
  const noCompat = run(oldBalanceBlock, ["--no-legacy-v3", "--no-legacy-balance"], "no-legacy-balance");
  check("--no-legacy-v3 --no-legacy-balance 跳过兼容行", noCompat.code === 0
    && idCount(noCompat.after, "flash-lean-ptc-v3-5") === 1
    && idCount(noCompat.after, "flash-lean-ptc-v3") === 0
    && idCount(noCompat.after, "flash-lean-ptc-v3-balance") === 0, noCompat.err);
}

// 造「裸行完整条目」：先让安装器写出标准块，再把 v3.5 那段搬到顶层（等价于用户手工粘贴原文）
const base = run("[]\n", [], "base");
const blockText = managedBlock(base.after) || "";
const v35 = /(^    - id: preset-flash-lean-ptc-v3-5\n[\s\S]+)/m.exec(blockText);
const v35Bare = (v35 === null ? "" : v35[1]).replace(/^    /gm, "");

/* ① 裸行完整条目 */
{
  const r = run(v35Bare, [], "bare");
  check("裸行完整条目：exit 0", r.code === 0, "exit=" + r.code + " " + r.err.trim().slice(0, 60));
  check("裸行完整条目：YAML 合法", verifyOk(r.verifyCode), "verify=" + r.verifyCode);
  check("裸行完整条目：只有一张 v3.5 卡", idCount(r.after, "flash-lean-ptc-v3-5") === 1, "count=" + idCount(r.after, "flash-lean-ptc-v3-5"));
  check("裸行完整条目：托管块里是完整条目", /suffix/.test(managedBlock(r.after) || ""), "");
}

/* ①+② 前面还有用户行；卸载路径同样不许写坏 */
{
  const text = "- id: keep-me\n  name: '@me/keep'\n\n" + v35Bare;
  const r = run(text, [], "bare2");
  check("用户行在前：exit 0", r.code === 0, "exit=" + r.code);
  check("用户行在前：YAML 合法", verifyOk(r.verifyCode), "verify=" + r.verifyCode);
  check("用户行在前：用户行还在", /id: keep-me/.test(r.after), "");
  check("用户行在前：v3.5 只有一张", idCount(r.after, "flash-lean-ptc-v3-5") === 1, "count=" + idCount(r.after, "flash-lean-ptc-v3-5"));
  const rm = run(text, ["--remove"], "remove");
  check("--remove：exit 0", rm.code === 0, "exit=" + rm.code);
  check("--remove：YAML 合法", verifyOk(rm.verifyCode), "verify=" + rm.verifyCode);
  check("--remove：用户行还在", /id: keep-me/.test(rm.after), "");
  check("--remove：v3.5 残留清掉", !/preset-flash-lean-ptc-v3-5/.test(rm.after), rm.after.trim().slice(0, 60));
}

/* ③ 包装行带行尾注释 */
{
  const text = "- insert:\n    - id: preset-flash-lean-ptc-v3-5  # x\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n";
  const r = run(text, [], "cmt");
  check("包装行带注释：exit 0", r.code === 0, "exit=" + r.code);
  check("包装行带注释：v3.5 只有一张", idCount(r.after, "flash-lean-ptc-v3-5") === 1, "count=" + idCount(r.after, "flash-lean-ptc-v3-5"));
}

/* ④ 数组里混别人的条目 + 数组内注释 */
{
  const text = "- insert:\n    # 我的备注\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n    - id: preset-flash-lean-ptc-v3b\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3b\n";
  const r = run(text, [], "mixed");
  check("混合数组：exit 0", r.code === 0, "exit=" + r.code);
  check("混合数组：YAML 合法", verifyOk(r.verifyCode), "verify=" + r.verifyCode);
  check("混合数组：别人的条目还在", /preset-flash-lean-ptc-v3b/.test(r.after), "");
  check("混合数组：注释还在", /我的备注/.test(r.after), "");
  check("混合数组：v3.5 是完整卡", /name: "精简·混合 v3\.5（lean-v3\.5）"/.test(r.after), "");
}

/* ⑤ 全部被改过 → 不写空托管块 */
{
  const text = "- insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n        order: 99\n- insert:\n    - id: preset-flash-lean-ptc-v3-balance\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-balance\n        order: 98\n";
  const r = run(text, ["--only", "flash-lean-ptc-v3-5"], "empty-block");
  check("全被保留：exit 0", r.code === 0, "exit=" + r.code);
  check("全被保留：不写空托管块", !/^- insert:\s*$/m.test(managedBlock(r.after) || ""), "");
  check("全被保留：用户的表还在", /order: 99/.test(r.after) && /order: 98/.test(r.after), "");
}

/* ⑥ --check 不写盘 */
{
  const file = join(dir, "check.yml");
  writeFileSync(file, "- insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n");
  const before = readFileSync(file, "utf8");
  let code = 0;
  try {
    execFileSync(process.execPath, [MERGE, "--patch", file, "--presets-dir", PRESETS, "--check"], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    code = e.status === null ? -1 : e.status;
  }
  check("--check：exit 0", code === 0, "exit=" + code);
  check("--check：不写盘", readFileSync(file, "utf8") === before, "");
}

/* ⑦ 第五轮审计 P1-1：CRLF + 包装行行尾注释 —— 以前 CR 让 (?:#.*)?$ 失配，同一预设写成两份 */
{
  const CR = String.fromCharCode(13);
  const LF = String.fromCharCode(10);
  const text = ["- insert:", "    - id: preset-flash-lean-ptc-v3-5  # 我自己加的注释",
    "      name: '@deepseek-ai/dsh-agent-preset'", "      config:", "        id: flash-lean-ptc-v3-5", ""].join(CR + LF);
  const r = run(text, [], "crlf-comment");
  const lf = r.after.split(CR + LF).join(LF);
  check("CRLF+注释：exit 0", r.code === 0, "exit=" + r.code);
  check("CRLF+注释：只有一张 v3.5 卡", idCount(lf, "flash-lean-ptc-v3-5") === 1, "count=" + idCount(lf, "flash-lean-ptc-v3-5"));
  const lfOnly = r.after.split(LF).slice(0, -1).some((s) => !s.endsWith(CR));
  check("CRLF+注释：没有混入裸 LF 行", lfOnly === false, "");
  check("CRLF+注释：YAML 合法", verifyOk(r.verifyCode), "verify=" + r.verifyCode);
}

/* ⑧ 第五轮审计 P1-3：根序列整体缩进 = YAML 非法，宁可拒绝也不写半个文件 */
{
  const LF = String.fromCharCode(10);
  const text = ["  - id: preset-flash-lean-ptc-v3-5", "    name: '@deepseek-ai/dsh-agent-preset'",
    "    config:", "      id: flash-lean-ptc-v3-5", ""].join(LF);
  const r = run(text, [], "indented-root");
  check("缩进根序列：明确拒绝（exit 3）", r.code === 3, "exit=" + r.code);
  check("缩进根序列：文件一字未改", r.after === text, "");
}

/* ⑨ 空文件能装，且重装逐字节幂等 */
{
  const r1 = run("", [], "empty-file");
  check("空文件：exit 0", r1.code === 0, "exit=" + r1.code);
  const r2 = run(r1.after, [], "empty-file-again");
  check("重装幂等：第二次逐字节相同", r2.after === r1.after, "");
}

/* ⑩ 第六轮审计 P1-C10：UTF-8 BOM 补丁文件必须能正常安装，不被误判成缩进根数组（exit 3） */
{
  const bomText = "\uFEFF# win notepad bom\r\n[]\r\n";
  const r = run(bomText, [], "utf8-bom");
  check("UTF-8 BOM：exit 0", r.code === 0, "exit=" + r.code + " " + r.err.trim().slice(0, 60));
  check("UTF-8 BOM：写入 v3.5 预设", idCount(r.after.replace(/\r\n/g, "\n"), "flash-lean-ptc-v3-5") === 1, "");
  check("UTF-8 BOM：YAML 合法", verifyOk(r.verifyCode), "verify=" + r.verifyCode);
  check("写入预设后不带 BOM", !r.after.startsWith("\uFEFF"));
  const double = run("\uFEFF\uFEFF- id: ui-settings-account\r\n", [], "double-bom");
  check("#124 重复 BOM 一并去除，保留首行", double.code === 0 && double.after.startsWith("- id: ui-settings-account\r\n"));
  // P2-21: 多重 BOM + 开头常驻运行时块在 withoutRuntimeBlock 与 --installer --remove 下都能完整撤除
  const rtCore = "# >>> tune-runtime: PTC 常驻运行时\r\n"
    + "# 显式启用常驻 PTC；旧版 REPL 跨调用保留顶层变量，同名声明可能报错。\r\n"
    + "- id: ptc-runtime\r\n  config:\r\n    executionMode: persistent-in-memory\r\n"
    + "# <<< tune-runtime <<<\r\n";
  const directCleaned = withoutRuntimeBlock("\uFEFF\uFEFF" + rtCore);
  check("P2-21 withoutRuntimeBlock 剥离多重 BOM 并撤除开头常驻块",
    !directCleaned.includes("\uFEFF") && !directCleaned.includes("ptc-runtime") && directCleaned.trim() === "[]",
    JSON.stringify(directCleaned.slice(0, 60)));
  for (const [label, prefix] of [["双 BOM", "\uFEFF\uFEFF"], ["三 BOM", "\uFEFF\uFEFF\uFEFF"]]) {
    const rRt = run(prefix + rtCore, ["--installer", "--remove"], "multi-bom-rt");
    check("P2-21 " + label + " + 开头常驻块 --installer --remove 撤除干净",
      rRt.code === 0 && !rRt.after.startsWith("\uFEFF") && !rRt.after.includes("ptc-runtime") && rRt.after.trim() === "[]",
      "exit=" + rRt.code + " " + JSON.stringify(rRt.after.slice(0, 60)) + " " + rRt.err.trim().slice(0, 60));
  }
}

// #124 插件卡的 profile 无需安装脚本即可修复。原文件除头部字节外必须完全不变。
{
  const home = join(dir, "doctor-bom");
  const dest = join(home, "profiles", "desktop");
  mkdirSync(dest, { recursive: true });
  const patch = join(dest, "cordis.patch.yml");
  const body = Buffer.from("- id: ui-settings-account\r\n  # 中文与内嵌\uFEFF\r\n  config: !!js true");
  const original = Buffer.concat([Buffer.from("\uFEFF"), body]);
  writeFileSync(patch, original);
  const doctor = (...args) => execFileSync(process.execPath, [join(here, "doctor.mjs"), "--profile", "desktop", ...args], {
    encoding: "utf8", env: { ...process.env, DSH_HOME: home }, stdio: ["ignore", "pipe", "pipe"],
  });
  const backups = () => readdirSync(dest).filter(n => n.startsWith("cordis.patch.yml.bak-doctor-bom-"));
  const details = doctor("--warn-only");
  check("#124 默认只读并给出修复命令", details.includes("--fix-bom") && backups().length === 0 && readFileSync(patch).equals(original));
  doctor("--fix-bom");
  check("#124 仅移除开头的三个字节", readFileSync(patch).equals(body));
  check("#124 备份逐字节保留原件", backups().length === 1 && readFileSync(join(dest, backups()[0])).equals(original));
  doctor("--fix-bom");
  check("#124 重复执行不改写或另作备份", backups().length === 1 && readFileSync(patch).equals(body));
}

// #186 profile 或插件嵌套 node_modules 中存在宿主核心 PTC 包局部副本时，doctor 即使离线/同版本也必须告警并退出 1。
{
  const home = join(dir, "doctor-shadow-186");
  const dest = join(home, "profiles", "desktop");
  const shadowPtc = join(dest, "node_modules", "@deepseek-ai", "dsh-tool-registry-ptc");
  const shadowRt = join(dest, "node_modules", "@deepseek-ai", "dsh-ptc-runtime");
  mkdirSync(shadowPtc, { recursive: true });
  mkdirSync(shadowRt, { recursive: true });
  writeFileSync(join(dest, "cordis.patch.yml"), "[]\n");
  writeFileSync(join(shadowPtc, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh-tool-registry-ptc", version: "0.3.0-rc.5" }));
  writeFileSync(join(shadowRt, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh-ptc-runtime", version: "0.3.0-rc.5" }));
  const runDoctor = (...args) => {
    try {
      const out = execFileSync(process.execPath, [join(here, "doctor.mjs"), "--profile", "desktop", ...args], {
        encoding: "utf8", env: { ...process.env, DSH_HOME: home }, stdio: ["ignore", "pipe", "pipe"],
      });
      return { code: 0, out };
    } catch (e) {
      return { code: e.status === null ? -1 : e.status, out: String(e.stdout || "") + String(e.stderr || "") };
    }
  };
  const shadowedRes = runDoctor();
  check("#186 doctor 检出 profile 遮蔽宿主 PTC 核心包并退出 1",
    shadowedRes.code === 1
      && shadowedRes.out.includes("profile: @deepseek-ai/dsh-tool-registry-ptc@0.3.0-rc.5")
      && shadowedRes.out.includes("profile: @deepseek-ai/dsh-ptc-runtime@0.3.0-rc.5")
      && shadowedRes.out.includes("binding resolution must be lossless JSON")
      && shadowedRes.out.includes("profile 局部副本遮蔽宿主核心包"),
    "code=" + shadowedRes.code + " out=" + shadowedRes.out.slice(-300));
  rmSync(shadowPtc, { recursive: true, force: true });
  rmSync(shadowRt, { recursive: true, force: true });
  const nestedShadow = join(dest, "node_modules", "dsh-flash-presets", "node_modules", "@deepseek-ai", "dsh-tool-registry-ptc");
  mkdirSync(nestedShadow, { recursive: true });
  writeFileSync(join(nestedShadow, "package.json"), JSON.stringify({ name: "@deepseek-ai/dsh-tool-registry-ptc", version: "0.3.0-rc.5" }));
  const nestedRes = runDoctor();
  check("#186 doctor 检出插件嵌套 node_modules 遮蔽宿主核心包",
    nestedRes.code === 1 && nestedRes.out.includes("dsh-flash-presets: @deepseek-ai/dsh-tool-registry-ptc@0.3.0-rc.5"),
    "code=" + nestedRes.code + " out=" + nestedRes.out.slice(-300));
  rmSync(nestedShadow, { recursive: true, force: true });
  const cleanRes = runDoctor("--warn-only");
  check("#186 清理局部副本后 doctor 不再报遮蔽宿主核心包",
    !cleanRes.out.includes("profile 局部副本遮蔽宿主核心包") && !cleanRes.out.includes("binding resolution must be lossless JSON"),
    cleanRes.out.slice(-200));
}

/* ⑪ 第六轮审计 P2：--check 也必须走 looksLikeYamlArray 结构闸 */
{
  const file = join(dir, "check-bad.yml");
  const badText = "  - id: preset-flash-lean-ptc-v3-5\n    name: '@deepseek-ai/dsh-agent-preset'\n";
  writeFileSync(file, badText);
  let code = 0;
  try {
    execFileSync(process.execPath, [MERGE, "--patch", file, "--presets-dir", PRESETS, "--check"], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    code = e.status === null ? -1 : e.status;
  }
  check("--check 非法缩进根序列：exit 3", code === 3, "exit=" + code);
  check("--check 非法缩进根序列：不改原文件", readFileSync(file, "utf8") === badText, "");
}

/* ⑫ 第六轮审计 P2：CRLF 下注释提升不混入裸 LF，且 --remove 不打印「会额外写兼容行」 */
{
  const CR = String.fromCharCode(13);
  const LF = String.fromCharCode(10);
  const text = ["- insert:", "    # 独立注释", "    - id: preset-flash-lean-ptc-v3-5",
    "      name: '@deepseek-ai/dsh-agent-preset'", "      config:", "        id: flash-lean-ptc-v3-5", ""].join(CR + LF);
  const r = run(text, ["--remove"], "crlf-hoist-comment");
  const lfOnly = r.after.split(LF).slice(0, -1).some((s) => !s.endsWith(CR));
  check("CRLF 注释提升：没有混入裸 LF", lfOnly === false, "");
  check("CRLF 注释提升：保留原注释", /独立注释/.test(r.after), "");

  const liteFile = join(dir, "remove-lite-msg.yml");
  writeFileSync(liteFile, "- insert:\n    - id: preset-flash-lean-ptc-v3-lite\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-lite\n");
  const out = execFileSync(process.execPath, [MERGE, "--patch", liteFile, "--presets-dir", PRESETS, "--remove"], { encoding: "utf8" });
  check("--remove 不误报会写兼容行", !/本次会额外写一行兼容行/.test(out), out.trim().slice(0, 80));
}

/* ⑬ 第九轮审计回归：拒绝脚本合并仅组合包预设 v3.5 balance，并保留用户顶层 compaction-basic 覆盖 */
{
  const f1 = join(dir, "reject-v35b.yml");
  writeFileSync(f1, "[]\n");
  let code = 0;
  try {
    execFileSync(process.execPath, [MERGE, "--patch", f1, "--presets-dir", PRESETS, "--only", "flash-lean-ptc-v3-5-balance"], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    code = e.status === null ? -1 : e.status;
  }
  check("--only flash-lean-ptc-v3-5-balance 被拒绝（exit 2）", code === 2, "exit=" + code);
  check("--only flash-lean-ptc-v3-5-balance 不改动原文件", readFileSync(f1, "utf8") === "[]\n", "");

  const rBasic = run("- id: compaction-basic\n  config:\n    thresholdRatio: 0.72\n    retainTokens: 32000\n", [], "preserve-compaction-basic");
  check("脚本安装保留用户顶层 compaction-basic 的 thresholdRatio 与 retainTokens",
    rBasic.after.includes("thresholdRatio: 0.72") && rBasic.after.includes("retainTokens: 32000"),
    "");
}

/* ⑭ 第十轮审计 Module C 回归：用户 disabled:true/删除子插件保留、空 --only 拒绝、CRLF 预设源、doctor 不误报纯覆盖 */
{
  // C-P0-2a: 给根预设加 disabled: true 绝不被误认领覆盖
  const v35Disabled = v35Bare.replace(/^- id: preset-flash-lean-ptc-v3-5\n/, "- id: preset-flash-lean-ptc-v3-5\n  disabled: true\n");
  const rDis = run(insertRow(v35Disabled), [], "root-disabled");
  check("C-P0-2 根预设 disabled: true 保留不被覆盖",
    rDis.code === 0 && rDis.after === insertRow(v35Disabled) && !effective(rDis.after).has("flash-lean-ptc-v3-5") && idCount(rDis.after, "flash-lean-ptc-v3-5") === 1,
    rDis.err);

  // C-P0-2b: 用户从完整条目中删掉某个插件行，绝不被子集判据误认领覆盖
  const v35Trimmed = insertRow(v35Bare.replace(/^\s*- id: tool-bash\n\s*name: .*\n\s*disabled:.*\n/m, "\n"));
  const rTrim = run(v35Trimmed, [], "removed-plugin");
  check("C-P0-2 完整条目删掉子插件后被保留而不覆盖",
    rTrim.code === 0 && rTrim.after === v35Trimmed && !rTrim.after.includes("- id: tool-bash"),
    rTrim.err);

  // C-P1-1: 空 --only 拒绝（exit 2）
  const fEmptyOnly = join(dir, "empty-only.yml");
  writeFileSync(fEmptyOnly, "[]\n");
  let codeEmpty = 0;
  try {
    execFileSync(process.execPath, [MERGE, "--patch", fEmptyOnly, "--presets-dir", PRESETS, "--only", ","], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) { codeEmpty = e.status === null ? -1 : e.status; }
  check("C-P1-1 空 --only 拒绝（exit 2）", codeEmpty === 2, "exit=" + codeEmpty);

  // C-P1-1: CRLF 预设源文件正常合并，不产生 \r\r\n
  const crlfPresets = join(dir, "crlf-presets");
  mkdirSync(crlfPresets, { recursive: true });
  for (const name of readdirSync(PRESETS)) {
    if (!name.endsWith(".patch.yml")) continue;
    const txt = readFileSync(join(PRESETS, name), "utf8").replace(/\r?\n/g, "\r\n");
    writeFileSync(join(crlfPresets, name), "\uFEFF" + txt);
  }
  const fCrlfOut = join(dir, "crlf-preset-src.yml");
  writeFileSync(fCrlfOut, "[]\n");
  let crlfCode = 0;
  try {
    execFileSync(process.execPath, [MERGE, "--patch", fCrlfOut, "--presets-dir", crlfPresets], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) { crlfCode = e.status === null ? -1 : e.status; }
  const crlfAfter = readFileSync(fCrlfOut, "utf8");
  check("C-P1-1 CRLF+BOM 预设源文件正常合并且无 \\r\\r\\n",
    crlfCode === 0 && !crlfAfter.includes("\r\r\n") && idCount(crlfAfter, "flash-lean-ptc-v3-5") === 1,
    "code=" + crlfCode);

  // C-P1-3: doctor.mjs 不把顶层纯覆盖 `- id: preset-flash-lean-ptc-v3-5`（无 name）误报为块外残留定义
  const docHome = join(dir, "doctor-override");
  const docProf = join(docHome, "profiles", "web");
  mkdirSync(docProf, { recursive: true });
  writeFileSync(join(docProf, "package.json"), JSON.stringify({ dsh: { profile: { bundles: ["dsh-flash-presets"] } } }));
  const docPatch = join(docProf, "cordis.patch.yml");
  writeFileSync(docPatch, "- id: preset-flash-lean-ptc-v3-5\n  disabled: true\n");
  const docOut = execFileSync(process.execPath, [join(here, "doctor.mjs"), "--profile", "web", "--warn-only"], {
    encoding: "utf8", env: { ...process.env, DSH_HOME: docHome }, stdio: ["ignore", "pipe", "pipe"],
  });
  check("C-P1-3 doctor 不把顶层纯覆盖误报为块外残留定义", !docOut.includes("块外残留 1 份") && !docOut.includes("块外残留 1 行"), docOut.slice(0, 200));
}

/* ⑮ 第十三轮审计回归（P1-17 & P2-18）：顶层纯覆盖不阻止安装、before/after+insert 包装认领、引号包裹 id */
{
  // P1-17: 顶层纯覆盖 `- id: preset-flash-lean-ptc-v3-5\n  disabled: true` 不得阻断预设定义安装
  const topOverride = "- id: preset-flash-lean-ptc-v3-5\n  disabled: true\n";
  const rTop = run(topOverride, [], "top-override-v35");
  check("P1-17 顶层纯覆盖不阻断安装：exit 0 且 YAML 合法", rTop.code === 0 && verifyOk(rTop.verifyCode), "code=" + rTop.code + " verify=" + rTop.verifyCode + " " + rTop.err);
  check("P1-17 顶层纯覆盖保留且托管块写入 v3.5 定义",
    rTop.after.startsWith(topOverride)
    && idCount(rTop.after, "flash-lean-ptc-v3-5") === 1
    && /preset-flash-lean-ptc-v3-5/.test(managedBlock(rTop.after) || ""),
    "count=" + idCount(rTop.after, "flash-lean-ptc-v3-5"));

  // P2-18a: `- before:` / `- after:` 包装内含缩进 `insert:` 的认领与自定义保留
  const beforeStub = "- before: preset-ptc\n  insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n";
  const rBefore = run(beforeStub, [], "before-insert-stub");
  check("P2-18 - before: + insert: 未改存根被认领并替换为完整托管块",
    rBefore.code === 0 && verifyOk(rBefore.verifyCode)
    && idCount(rBefore.after, "flash-lean-ptc-v3-5") === 1
    && readItems(rBefore.after)[0]?.before === "preset-ptc"
    && /suffix/.test(managedBlock(rBefore.after) || ""),
    "code=" + rBefore.code + " " + rBefore.err);

  const afterCustom = "- after: preset-ptc\n  insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n        order: 99\n";
  const rAfter = run(afterCustom, [], "after-insert-custom");
  check("P2-18 - after: + insert: 用户自定义预设保留且不重复写入",
    rAfter.code === 0 && verifyOk(rAfter.verifyCode)
    && idCount(rAfter.after, "flash-lean-ptc-v3-5") === 1
    && /order: 99/.test(rAfter.after)
    && managedBlock(rAfter.after) === null,
    "count=" + idCount(rAfter.after, "flash-lean-ptc-v3-5"));

  const beforeMixed = "- before: preset-ptc\n  insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n    - id: preset-other\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: other\n";
  const rBeforeMixed = run(beforeMixed, [], "before-insert-mixed");
  check("P2-18 - before: + insert: 混合数组仅认领本包存根并保留他人条目",
    rBeforeMixed.code === 0 && verifyOk(rBeforeMixed.verifyCode)
    && idCount(rBeforeMixed.after, "flash-lean-ptc-v3-5") === 1
    && /- before: preset-ptc/.test(rBeforeMixed.after)
    && /preset-other/.test(rBeforeMixed.after),
    "code=" + rBeforeMixed.code + " " + rBeforeMixed.err);

  // P2-18b: 引号包裹的 id（单引号/双引号）
  const quotedCustom = "- insert:\n    - id: 'preset-flash-lean-ptc-v3-5'\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n        order: 88\n";
  const rQuotedCustom = run(quotedCustom, [], "quoted-id-custom");
  check("P2-18 单引号包裹的自定义 id 被识别保留且不重复",
    rQuotedCustom.code === 0 && verifyOk(rQuotedCustom.verifyCode)
    && idCount(rQuotedCustom.after, "flash-lean-ptc-v3-5") === 1
    && /order: 88/.test(rQuotedCustom.after)
    && managedBlock(rQuotedCustom.after) === null,
    "count=" + idCount(rQuotedCustom.after, "flash-lean-ptc-v3-5"));

  const quotedStub = '- insert:\n    - id: "preset-flash-lean-ptc-v3-5"\n      name: \'@deepseek-ai/dsh-agent-preset\'\n      config:\n        id: flash-lean-ptc-v3-5\n';
  const rQuotedStub = run(quotedStub, [], "quoted-id-stub");
  check("P2-18 双引号包裹的未改存根被认领并替换为完整托管块",
    rQuotedStub.code === 0 && verifyOk(rQuotedStub.verifyCode)
    && idCount(rQuotedStub.after, "flash-lean-ptc-v3-5") === 1
    && /suffix/.test(managedBlock(rQuotedStub.after) || ""),
    "code=" + rQuotedStub.code + " " + rQuotedStub.err);

  const quotedTopOverride = "- id: 'preset-flash-lean-ptc-v3-5'\n  disabled: true\n";
  const rQuotedTop = run(quotedTopOverride, [], "quoted-top-override");
  check("P1-17+P2-18 引号包裹的顶层纯覆盖同样不阻断预设安装",
    rQuotedTop.code === 0 && verifyOk(rQuotedTop.verifyCode)
    && rQuotedTop.after.startsWith(quotedTopOverride)
    && idCount(rQuotedTop.after, "flash-lean-ptc-v3-5") === 1
    && /preset-flash-lean-ptc-v3-5/.test(managedBlock(rQuotedTop.after) || ""),
    "count=" + idCount(rQuotedTop.after, "flash-lean-ptc-v3-5"));
}

/* ⑯ 第十四轮审计回归（P1-13 / P1-14 / P1-16 / P1-17 / P2-13 / P2-14 / P2-15 / P2-17 / P2-18 / P3-15 / P3-17） */
{
  // P1-13: tar-parity.mjs --download 校验非法 URL / 非 HTTPS / 非 registry.npmjs.org / 自定义端口 / 缺参
  const tarParity = join(here, "tar-parity.mjs");
  const dlDest = join(dir, "dl.tgz");
  for (const [label, dlArgs, expectCode, expectMsg] of [
    ["缺参数", ["--download"], 2, "usage:"],
    ["非法 URL", ["--download", "not-a-url", dlDest], 1, "invalid tarball URL"],
    ["HTTP 非 HTTPS", ["--download", "http://registry.npmjs.org/a.tgz", dlDest], 1, "disallowed tarball URL origin"],
    ["非官方域名", ["--download", "https://evil.example.com/a.tgz", dlDest], 1, "disallowed tarball URL origin"],
    ["自定义端口", ["--download", "https://registry.npmjs.org:8443/a.tgz", dlDest], 1, "disallowed tarball URL origin"],
  ]) {
    const r = spawnSync(process.execPath, [tarParity, ...dlArgs], { encoding: "utf8" });
    check("R14 P1-13 tar-parity --download 拒绝" + label,
      r.status === expectCode && String(r.stderr || "").includes(expectMsg),
      "status=" + r.status + " stderr=" + String(r.stderr || "").trim());
  }

  // P1-14: preset-profile.mjs 无 js-yaml 时放行 cordis:group 与用户非监控插件的点号/引号键，
  // 同时对 6 类监控行绕过 fail-closed 并支持 YAML 1.2 布尔与 config: null/~
  {
    const groupOk = blockRows([
      "- id: my-group",
      "  name: cordis:group",
      "  group: True",
      "  config:",
      "    - id: child-1",
      "      name: '@user/child'",
      "      config:",
      "        nested: 1",
      "- id: ptc-runtime",
      "  config:",
      "    executionMode: persistent-in-memory",
    ].join("\n"));
    check("R14 P1-14 cordis:group 含序列 config 正常解析且 group: True 为布尔 true",
      groupOk.length === 2 && groupOk[0].group === true && groupOk[1].config?.executionMode === "persistent-in-memory",
      JSON.stringify(groupOk));

    const dottedUserOk = blockRows([
      "- id: mcp-client",
      "  name: '@user/mcp'",
      "  config:",
      "    server.a:",
      "      url: https://example.com",
      '    "server b":',
      "      token: abc",
      "- id: flash-presets",
      "  config: null",
      "- id: flash-presets-alias",
      "  config: ~",
    ].join("\n"));
    check("R14 P1-14 非监控插件点号/引号键放行且 flash-presets config: null/~ 置 null",
      dottedUserOk.length === 3 && dottedUserOk[1].config === null && dottedUserOk[2].config === null,
      JSON.stringify(dottedUserOk));

    const boolRows = blockRows([
      "- id: preset-ptc",
      "  disabled: False",
      "- id: preset-minimal",
      "  disabled: TRUE",
      "- id: flash-presets",
      "  config:",
      "    alias:",
      "      enabled: FALSE",
    ].join("\n"));
    check("R14 P1-14 YAML 1.2 布尔 disabled: False/TRUE 与 enabled: FALSE 正确解析",
      boolRows[0].disabled === false && boolRows[1].disabled === true && boolRows[2].config?.alias?.enabled === false,
      JSON.stringify(boolRows));

    const delBase = { id: "preset-foo", name: "@deepseek-ai/dsh-agent-preset", config: { id: "foo" } };
    const delTrueRows = blockRows("- delete: True\n  id: preset-foo\n");
    check("R14 P1-14 - delete: True 解析为布尔 true 并摘除目标行",
      delTrueRows.length === 1 && delTrueRows[0].delete === true
      && resolveProfileRow(delBase, { patches: ["- delete: True\n  id: preset-foo\n"] }) === undefined,
      JSON.stringify(delTrueRows));

    const expectProfileFail = (yamlText, label) => {
      let msg = "";
      try { blockRows(yamlText); } catch (e) { msg = String(e?.message || e); }
      check("R14 P1-14 fail-closed: " + label, /js-yaml@4/.test(msg), msg || "未抛错");
    };
    expectProfileFail("- id: flash-presets\n  config: &cfg\n    alias: false\n", "flash-presets config: &cfg");
    expectProfileFail("- id: flash-presets\n  config: { enabled: false }\n", "flash-presets config: { enabled: false }");
    expectProfileFail("- id: preset-custom\n  name: '@deepseek-ai/dsh-agent-preset'\n  config: { id: custom }\n", "preset-* 行内 config: { id: ... }");
    expectProfileFail('- id: flash-presets\n  config:\n    alias:\n      "enabled": false\n', 'flash-presets alias 下引号键 "enabled": false');
    expectProfileFail('- id: ptc-runtime\n  config:\n    "executionMode": per-call\n', 'ptc-runtime 引号键 "executionMode": per-call');
    expectProfileFail("- id: flash-presets\n  config:\n    alias:\n      <<: *off\n", "flash-presets alias 下合并键 <<:");
    expectProfileFail("- id: flash-presets\n  config:\n    alias:\n      enabled: *flag\n", "flash-presets alias 下别名值 *flag");
    expectProfileFail("- id: custom-row\n  config: { id: x }\n  name: '@deepseek-ai/dsh-agent-preset'\n", "先写非标准 config 后写 preset name");
  }

  // P1-16: 3 空格与 4 空格 `-  id:` / `-   id:` 配合同列 `disabled: true` 保留不被覆写
  for (const [label, gap, pad] of [["3 空格", "  ", "   "], ["4 空格", "   ", "    "]]) {
    const customDis = `-${gap}id: preset-flash-lean-ptc-v3-5\n${pad}disabled: true\n${pad}name: '@deepseek-ai/dsh-agent-preset'\n${pad}config:\n${pad}  id: flash-lean-ptc-v3-5\n`;
    const r = run(customDis, [], "prop-indent-" + pad.length);
    check("R14 P1-16 " + label + " - id: + 同列 disabled: true 被保留不覆写",
      r.code === 0 && verifyOk(r.verifyCode) && r.after.startsWith(customDis) && effective(r.after).has("flash-lean-ptc-v3-5"),
      "code=" + r.code + " " + r.err);
  }

  // P1-17: Cordis 条件覆盖（同时含 name: '@deepseek-ai/dsh-agent-preset' 与 disabled: true，但无 config.id）
  // 既不阻断 merge-presets 安装，也不被 doctor 误报为块外残留定义
  {
    const condOverride = "- id: preset-flash-lean-ptc-v3-5\n  name: '@deepseek-ai/dsh-agent-preset'\n  disabled: true\n";
    const rCond = run(condOverride, [], "cond-override-v35");
    check("R14 P1-17 Cordis 条件覆盖保留且托管块正常安装 v3.5",
      rCond.code === 0 && verifyOk(rCond.verifyCode)
      && rCond.after.startsWith(condOverride)
      && idCount(rCond.after, "flash-lean-ptc-v3-5") === 1
      && /preset-flash-lean-ptc-v3-5/.test(managedBlock(rCond.after) || ""),
      "code=" + rCond.code + " count=" + idCount(rCond.after, "flash-lean-ptc-v3-5"));

    const condHome = join(dir, "doctor-cond-override");
    const condProf = join(condHome, "profiles", "web");
    mkdirSync(condProf, { recursive: true });
    // 同时验证 P3-17：带 BOM 的 profile package.json 能被 doctor 正确解析为组合包已安装
    writeFileSync(join(condProf, "package.json"), "\uFEFF" + JSON.stringify({ dsh: { profile: { bundles: ["dsh-flash-presets"] } } }));
    writeFileSync(join(condProf, "cordis.patch.yml"), condOverride);
    const condDoc = execFileSync(process.execPath, [join(here, "doctor.mjs"), "--profile", "web", "--warn-only"], {
      encoding: "utf8", env: { ...process.env, DSH_HOME: condHome }, stdio: ["ignore", "pipe", "pipe"],
    });
    check("R14 P1-17+P3-17 doctor 放行 Cordis 条件覆盖且正确解析带 BOM 的 profile package.json",
      !condDoc.includes("块外残留") && condDoc.includes("组合包 dsh-flash-presets 已装"),
      condDoc.slice(0, 260));

    // P2-13: 引号包裹的真实块外残留定义仍被 doctor 检出
    writeFileSync(join(condProf, "cordis.patch.yml"), insertRow('- id: "preset-flash-lean-ptc-v3-5"\n  name: "@deepseek-ai/dsh-agent-preset"\n  config:\n    id: \'flash-lean-ptc-v3-5\'\n'));
    const strayDoc = execFileSync(process.execPath, [join(here, "doctor.mjs"), "--profile", "web", "--warn-only"], {
      encoding: "utf8", env: { ...process.env, DSH_HOME: condHome }, stdio: ["ignore", "pipe", "pipe"],
    });
    check("R14 P1-17+P2-13 doctor 检出带引号的完整插入预设定义",
      strayDoc.includes("块外残留 1 份"),
      strayDoc.slice(0, 260));
  }

  // P2-15: 双引号 name 存根认领 + `- id: <group>\n  insert:` 包装认领与自定义保留
  {
    const dqNameStub = '- insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: "@deepseek-ai/dsh-agent-preset"\n      config:\n        id: flash-lean-ptc-v3-5\n';
    const rDq = run(dqNameStub, [], "dq-name-stub");
    check("R14 P2-15 双引号 name 存根被认领并替换为完整托管块",
      rDq.code === 0 && verifyOk(rDq.verifyCode) && idCount(rDq.after, "flash-lean-ptc-v3-5") === 1 && /suffix/.test(managedBlock(rDq.after) || ""),
      "code=" + rDq.code + " count=" + idCount(rDq.after, "flash-lean-ptc-v3-5"));

    const groupStub = "- id: custom-group\n  insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n";
    const rGrpStub = run(groupStub, [], "group-insert-stub");
    check("FR06 父组不存在时不能把存根提升到根层",
      rGrpStub.code !== 0 && rGrpStub.after === groupStub, rGrpStub.err);

    const groupCustom = "- id: custom-group\n  insert:\n    - id: preset-flash-lean-ptc-v3-5\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-5\n        order: 77\n";
    const missing = run(groupCustom, [], "group-insert-missing");
    check("FR06 不在缺失父组的自定义行之外新增根层定义",
      missing.code !== 0 && missing.after === groupCustom,
      missing.err);
    const rGrpCustom = run("- insert:\n    - id: custom-group\n      group: true\n" + groupCustom, [], "group-insert-custom");
    check("R14 P2-15 - id: <group> + insert: 用户自定义预设保留且不重复写入",
      rGrpCustom.code === 0 && verifyOk(rGrpCustom.verifyCode)
      && idCount(rGrpCustom.after, "flash-lean-ptc-v3-5") === 1
      && /order: 77/.test(rGrpCustom.after)
      && managedBlock(rGrpCustom.after) === null,
      "code=" + rGrpCustom.code + " count=" + idCount(rGrpCustom.after, "flash-lean-ptc-v3-5"));
  }

  // P2-14 & P2-17 & P3-17: 多行 dsh --version 解析 + diag-preset-load 0 预设行判失败 + @file/BOM 容错
  {
    const stubBin = join(dir, "dsh-multiline-bin");
    mkdirSync(stubBin, { recursive: true });
    const isWin = process.platform === "win32";
    const dshStub = join(stubBin, isWin ? "dsh.cmd" : "dsh");
    if (isWin) {
      writeFileSync(dshStub, [
        "@echo off",
        'if "%1"=="--version" goto ver',
        "echo []",
        "exit /b 0",
        ":ver",
        "echo (node:1^) ExperimentalWarning: banner",
        "echo 0.4.0-alpha.1",
        "exit /b 0",
        "",
      ].join("\r\n"));
    } else {
      writeFileSync(dshStub, [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then',
        '  echo "(node:1) ExperimentalWarning: banner"',
        '  echo "0.4.0-alpha.1"',
        "  exit 0",
        "fi",
        'echo "[]"',
        "exit 0",
        "",
      ].join("\n"), { mode: 0o755 });
    }
    const diagHome = join(dir, "diag-r14");
    const diagProf = join(diagHome, "profiles", "web");
    const diagPkg = join(diagProf, "node_modules", "dsh-flash-presets");
    mkdirSync(join(diagPkg, "presets"), { recursive: true });
    mkdirSync(join(diagPkg, "lib"), { recursive: true });
    writeFileSync(join(diagProf, "package.json"), "\uFEFF" + JSON.stringify({ dsh: { profile: { bundles: ["dsh-flash-presets"] } } }));
    writeFileSync(join(diagProf, "cordis.patch.yml"), "[]\n");
    writeFileSync(join(diagProf, "node_modules", "@not-a-dir"), "plain file");
    writeFileSync(join(diagPkg, "package.json"), '{"name":"dsh-flash-presets","version":"0.4.5-alpha2"}\n');
    writeFileSync(join(diagPkg, "lib", "client.js"), '__ModuleLoader__.load({ id: "dsh-flash-presets" });\n');
    const envStub = { ...process.env, DSH_HOME: diagHome, PATH: stubBin + (isWin ? ";" : ":") + (process.env.PATH || "") };
    if (isWin) envStub.Path = envStub.PATH;

    const docVer = spawnSync(process.execPath, [join(here, "doctor.mjs"), "--profile", "web", "--warn-only"], { encoding: "utf8", env: envStub });
    check("R14 P2-14 doctor 解析多行 dsh --version 的最后一行",
      docVer.status === 0 && /✓ 0\.4\.0-alpha\.1（支持插件行预设）/.test(String(docVer.stdout || "")),
      String(docVer.stdout || "").slice(0, 260));

    const diagRes = spawnSync(process.execPath, [join(here, "diag-preset-load.mjs"), "--profile", "web", "--dsh-home", diagHome], { encoding: "utf8", env: envStub });
    const diagOut = String(diagRes.stdout || "");
    check("R14 P2-17+P3-17 diag-preset-load 容忍 @file 与 BOM package.json 且 0 预设行判失败",
      diagRes.status === 1 && diagOut.includes("bundles : dsh-flash-presets") && diagOut.includes("未发现任何本包预设行"),
      "status=" + diagRes.status + " out=" + diagOut.slice(0, 260));
  }

  // P2-18 & P3-15: verify-published.mjs 参数校验与 semver 尾随点拒绝
  {
    const vp = join(here, "verify-published.mjs");
    for (const [label, vpArgs] of [
      ["尾随句点 semver", ["--version", "1.2.3-alpha1."]],
      ["空 --version", ["--version"]],
      ["--version 紧跟下一开关", ["--version", "--quiet"]],
      ["空 --tag=", ["--tag="]],
      ["未知参数", ["--ver", "1.2.3"]],
    ]) {
      const r = spawnSync(process.execPath, [vp, ...vpArgs], { encoding: "utf8" });
      check("R14 P2-18+P3-15 verify-published 拒绝" + label + "（exit 2）",
        r.status === 2,
        "status=" + r.status + " stderr=" + String(r.stderr || "").trim());
    }
  }
}

// INSTALL-01 / 04 / 05 / 06：比较解析后的节点和注册表，不把标量中的 YAML 当作代码。
{
  const id = 'flash-lean-ptc-v3-5';
  const row = "- id: preset-" + id + "\n  name: '@deepseek-ai/dsh-agent-preset'\n  config:\n    id: " + id + "\n";
  const template = insertRow(row);
  const mixed = "- insert:\n    - name: other\n      id: keep\n" + template.slice('- insert:\n'.length);
  const example = "- insert:\n    - name: other\n      config:\n        text: |+\n" + row.replace(/^(?=.)/gm, '          ') + '\n';
  for (const [name, input] of [
    ['同级注释', mixed + '    # user note\n        order: 98\n'],
    ['非 id 首键及多行标量', example],
    ['紧接用户插件', mixed + '    - name: plugin-b\n      id: other\n      config:\n        text: |\n          keep\n'],
  ]) {
    const result = run(input, ['--installer', '--remove'], 'uninstall-safe');
    const expected = readItems(input);
    if (name === '紧接用户插件') expected[0].insert.splice(1, 1);
    check('INSTALL-01 卸载后保留 ' + name, result.code === 0 && result.verifyCode === 0 &&
      isDeepStrictEqual(readItems(result.after), expected), result.err);
    check('INSTALL-01 内置解析器保留 ' + name,
      isDeepStrictEqual(readItems(input, { blockOnly: true }), readItems(input)));
  }
  const invalid = mixed + '   malformed: [\n';
  const rejected = run(invalid, ['--installer', '--remove'], 'unsafe-uninstall');
  check('INSTALL-01 无法解析时拒写', rejected.code !== 0 && rejected.after === invalid, rejected.err);
  const extra = base.after.replace('# <<< dsh-flash-presets',
    template.slice('- insert:\n'.length).replaceAll(id, 'flash-lean-private') + '# <<< dsh-flash-presets');
  const embedded = '- id: example\n  config:\n    notes: |\n' + base.after.replace(/^(?=.)/gm, '      ');
  const exampleResult = run(embedded, ['--installer', '--remove'], 'embedded-block');
  check('INSTALL-01 标量中的完整标记和示例不属于安装器',
    exampleResult.code === 0 && exampleResult.after === embedded && exampleResult.verifyCode === 0, exampleResult.err);
  for (const [name, input] of [
    ['不可解析的插入行', '- insert:\n    - not-a-row\n'],
    ['不完整的插入层', '- insert:\n'],
    ['行内注释后的非法续行', '- id: sample\n  config: value # end\n    stray\n'],
    ['前缀相同的用户预设', base.after.replaceAll(id, 'flash-lean-ptc-private')],
    ['夹在已知托管行之后的未知行', extra],
    ['不匹配的行 ID', base.after.replace('preset-' + id, 'user-owned')],
    ['非预设插件', base.after.replace('@deepseek-ai/dsh-agent-preset', 'some-other-plugin')],
  ]) {
    for (const args of [['--installer'], ['--installer', '--remove']]) {
      const result = run(input, args, 'unknown-managed-row');
      check('INSTALL-01 ' + name + ' 在' + (args.length === 1 ? '重装' : '卸载') + '时拒写',
        input !== base.after && result.code !== 0 && result.after === input && result.verifyCode === 1, result.err);
    }
  }
  for (const text of [invalid, extra]) {
    const path = join(dir, 'invalid-doctor.yml');
    const original = text + "- id: sample\n  disabled: !!js process.platform === 'win32'\n";
    writeFileSync(path, original);
    const doctor = spawnSync(process.execPath, [join(here, 'doctor.mjs'), '--patch', path, '--fix'], { encoding: 'utf8' });
    check('INSTALL-01 doctor --fix 对损坏补丁和未知托管预设也拒写',
      doctor.status === 1 && readFileSync(path, 'utf8') === original && !readdirSync(dir).some(f => f.startsWith('invalid-doctor.yml.bak-')));
  }

  const head = '- id: keep\n';
  for (const [key, after] of [
    ['disabled', '- id: preset-' + id + '\n  disabled: true\n'],
    ['delete', '- delete: preset-' + id + '\n'],
    ['config', row + '    order: 42\n'],
  ]) {
    const input = head + base.after + after;
    const result = run(input, ['--installer'], 'reinstall-' + key);
    check('INSTALL-04 重装后 ' + key + ' 覆盖顺序、结果不变',
      result.code === 0 && result.after.startsWith(head) && result.after.endsWith(after) &&
      isDeepStrictEqual(effective(result.after), effective(input)), result.err);
  }
  const duplicate = base.after + head + base.after;
  const refused = run(duplicate, ['--installer'], 'duplicate-block');
  check('INSTALL-04 重复托管块按原文拒写', refused.code !== 0 && refused.after === duplicate);

  const override = row + '    order: 42\n';
  const overrideOnly = run(override + override, ['--installer'], 'conditional-override');
  check('INSTALL-05 重复条件覆盖不能阻断实际定义',
    overrideOnly.code === 0 && overrideOnly.after.startsWith(override + override) &&
    effective(overrideOnly.after).get(id)?.config.order === 27, overrideOnly.err);
  const verifyText = input => spawnSync(process.execPath, [VERIFY, '-', '--expect=' + id], { input, encoding: 'utf8' });
  check('INSTALL-05 verify-yaml 不把条件覆盖计为插入', verifyText(override).status === 1);
  const custom = insertRow(row.replace('preset-' + id, 'custom-row') + '    order: 42\n');
  const kept = run(custom, ['--installer'], 'custom-row');
  check('INSTALL-05 不同插件行 ID 注册相同 config.id 时不增加第二份',
    kept.code === 0 && kept.after === custom && effective(kept.after).get(id)?.id === 'custom-row', kept.err);
  check('INSTALL-05 verify-yaml 接受自定义行 ID，拒绝重复预设 ID',
    verifyText(custom).status === 0 && verifyText(custom + template).status === 1);

  const unmarked = managedBlock(base.after);
  const reordered = unmarked.replace(/(          - id: tool-bash\n[\s\S]+?)(          - id: tool-pwsh\n[\s\S]+?)(?=          - id: tool-fs\n)/, '$2$1');
  const remove = run(reordered, ['--installer', '--remove'], 'reordered');
  check('INSTALL-06 只修改子插件顺序也保留用户条目', reordered !== unmarked &&
    remove.code === 0 && remove.after === reordered, remove.err);
}

// FR06 保留父组条件、覆盖顺序和同一 insert 内的用户行，反复执行不得提升或复制。
{
  const id = 'flash-lean-ptc-v3-5';
  const group = "- insert:\n    - id: holding\n      name: cordis:group\n      group: true\n      disabled: true\n      config: []\n";
  const target = "- id: holding\n  name: cordis:group\n  after: other\n  insert:\n";
  const stub = "    - id: preset-" + id + "\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: " + id + "\n";
  const other = "    - id: other\n      name: plugin-a\n";
  const last = "    - id: last\n      name: plugin-b\n";
  const tail = "- id: holding\n  disabled: true\n";
  for (const [name, body] of [['存根', stub], ['完整行', blockText.slice('- insert:\n'.length)], ['混合数组', other + stub + last]]) {
    const input = group + target + body + tail;
    const result = run(input, ['--installer'], 'nested');
    const items = readItems(result.after);
    const parent = items[1];
    const second = run(result.after, ['--installer'], 'nested-again');
    const uninstalled = run(result.after, ['--installer', '--remove'], 'nested-remove');
    const kept = name === '混合数组' ? target + other + last : '';
    check('FR06 ' + name + ' 仍在原停用组内，前后条件及兄弟顺序不变',
      result.code === 0 && verifyOk(result.verifyCode) && items.length === 3 &&
      parent.id === 'holding' && parent.name === 'cordis:group' && parent.after === 'other' &&
      result.after.startsWith(group) && result.after.endsWith(tail) && !effective(result.after).has(id) &&
      parent.insert.some(row => row.config?.id === id && row.config.order === 27) &&
      parent.insert.map(p => p.id).join(',') === (kept ? 'other,preset-' + id + ',last' : 'preset-' + id),
      result.err);
    check('FR06 ' + name + ' 重装幂等，卸载只移除预设',
      second.code === 0 && second.after === result.after && uninstalled.code === 0 &&
      isDeepStrictEqual(readItems(uninstalled.after), readItems(group + kept + tail)), second.err + uninstalled.err);
  }
  for (const input of [group + target + stub + '- insert:\n' + stub,
    group + target.replace('  insert:', '  unrecognized: true\n  insert:') + stub]) {
    const result = run(input, ['--installer'], 'ambiguous');
    check('FR06 分组重复或条件不明时拒绝写入', result.code !== 0 && result.after === input, result.err);
  }
  const nested = group.replace('      config: []\n', '      config:\n' +
    '        - id: inner\n          name: cordis:group\n          group: true\n          config: # keep\n');
  const inside = nested + stub.replace(/^    /gm, '            ');
  const upgraded = run(inside, ['--installer'], 'inline-group');
  const inner = readItems(upgraded.after)[0].insert[0].config[0];
  const removed = run(upgraded.after, ['--installer', '--remove'], 'inline-group-remove');
  check('FR06 两层内嵌 group.config 原位升级，保留父组开关和空组',
    upgraded.code === 0 && upgraded.after.startsWith(nested) && inner.config[0]?.config?.order === 27 &&
    !effective(upgraded.after).has(id) && removed.code === 0 && removed.after.includes('config: [] # keep') &&
    isDeepStrictEqual(readItems(removed.after), readItems(nested.replace('config: # keep', 'config: [] # keep'))),
    upgraded.err + removed.err);
}

// INSTALL-07 / 11 / 16：直接执行 doctor 输出的本平台命令，使用真实安装器及隔离 home。
{
  const win = process.platform === 'win32';
  const bin = join(dir, 'cli-bin');
  const home = join(dir, "doctor's home");
  const profile = 'ci-test';
  const root = join(home, 'profiles', profile);
  const patch = join(root, 'cordis.patch.yml');
  mkdirSync(root, { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, win ? 'dsh.cmd' : 'dsh'), win ? '@echo 0.4.1-alpha.1\r\n' :
    '#!/bin/sh\necho 0.4.1-alpha.1\n', { mode: 0o755 });
  const env = { ...process.env, DSH_HOME: home, DSH_PROFILE: profile,
    PATH: bin + (win ? ';' : ':') + process.env.PATH };
  if (win) env.Path = env.PATH;
  const script = (file, ...args) => spawnSync(process.execPath, [join(here, file + '.mjs'), ...args],
    { env, encoding: 'utf8', windowsHide: true });
  const original = managedBlock(base.after);
  writeFileSync(patch, original);
  const doc = script('doctor', '--profile', profile, '--warn-only');
  check('F05 doctor 区分可认领的旧行和需要手动核对的自定义行',
    doc.stdout.includes('自定义内容请手动核对') && !doc.stdout.includes('重装即可自动认领'));
  const command = doc.stdout.match(/认领残留、重建托管块：([^\r\n]+)/)?.[1] ?? '';
  const repair = spawnSync(win ? 'powershell.exe' : 'bash',
    win ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command] : ['-c', command],
    { cwd: dir, env, encoding: 'utf8', windowsHide: true });
  const installed = readFileSync(patch, 'utf8');
  const backup = readdirSync(root).find(f => f.startsWith('cordis.patch.yml.bak-'));
  check('INSTALL-07 执行 doctor 修复命令使用指定 home/profile，校验并原样备份',
    command && repair.status === 0 && backup && readFileSync(join(root, backup), 'utf8') === original &&
    script('verify-runtime', patch).status === 0, command + ' ' + repair.stderr);
  check('INSTALL-06 安装器将无标记旧行升级为现代 PTC', managedBlock(installed) &&
    installed.includes('@deepseek-ai/dsh-tool-registry-ptc') && installed.includes('retainTail: false') && installed.includes('quoteTokens: 5000') &&
    !installed.includes('dsh-agent-tool-presentation'));
  if (managedBlock(installed)) {
    const result = run(managedBlock(installed), ['--installer', '--remove'], 'modern-unmarked');
    check('INSTALL-06 无 CLI 也能卸载无标记现代行', result.code === 0 && readItems(result.after).length === 0, result.err);
  }

  const manual = '- id: compaction-basic\n  config: {thresholdRatio: 0.77, auto: true}\n' +
    '- id: compaction-basic\n  config:\n    auto: False\n    retainTail: FALSE\n    thresholdRatio: 0.5\n    retainTokens: 30000\n';
  writeFileSync(patch, manual);
  const install = () => script('merge-presets', '--installer', '--patch', patch);
  const cli = join(bin, win ? 'dsh.cmd' : 'dsh');
  const setVersion = version => writeFileSync(cli,
    (win ? '@' : '#!/bin/sh\n') + (version ? 'echo ' + version : win ? 'exit /b 1' : 'exit 1') + '\n', { mode: 0o755 });
  const originalPath = env.PATH;
  const pathOnly = path => { env.PATH = path; if (win) env.Path = path; };
  const read = () => readFileSync(patch, 'utf8');
  const write = text => writeFileSync(patch, text);
  const runtime = () => script('verify-runtime', patch, '--standalone');
  setVersion('0.4.0-rc.2');
  write('[]\n');
  const rc = install();
  const modern = read();
  for (const scenario of ['缺失', '失败', '非法版本']) {
    pathOnly(scenario === '缺失' ? '' : bin);
    setVersion(scenario === '非法版本' ? '0.4.bad' : null);
    write(modern);
    check('F04 CLI ' + scenario + ' 时离线核验和重装不降级',
      rc.status === 0 && modern.includes('quoteTokens: 5000') && runtime().status === 0 &&
      script('verify-presets', '--all').status === 0 && install().status === 0 && read() === modern);
  }
  for (const changed of [modern.replace('quoteTokens: 5000', 'quoteTokens: 1'),
    modern.replace('retainTail: false', 'retainTail: true'), modern.replace(/^ +quoteTokens: 5000\n/m, '')]) {
    write(changed);
    check('F04 离线时不能把错误预算或开关当作期望', changed !== modern && runtime().status === 1);
  }
  pathOnly('');
  env.DSH_INSTALL_DIR = join(dir, 'desktop');
  mkdirSync(env.DSH_INSTALL_DIR);
  writeFileSync(join(env.DSH_INSTALL_DIR, 'package.json'), '\uFEFF{"name":"@deepseek-ai/dsh","version":"0.4.0-rc.2"}');
  write(base.after);
  check('F04 Desktop 宿主清单比旧补丁优先', runtime().status === 1 && install().status === 0 && read() === modern);
  delete env.DSH_INSTALL_DIR;
  pathOnly(originalPath);
  setVersion('0.3.0-rc.4');
  check('F04 导出文件不沿用另一台机器的 CLI，安装时恢复真实旧宿主适配',
    runtime().status === 0 && install().status === 0 && read().includes('dsh-agent-tool-presentation'));
  setVersion('0.4.0-rc.2');
  check('F04 CLI 恢复后可重新升级', install().status === 0 && read() === modern);

  // 真实 v0.4.5 Windows 静态安装结果（与 alpha1 相同），非 Windows 只交换两个平台开关。
  let stable = readFileSync(join(here, 'fixtures/standalone-v0.4.5.yml'), 'utf8');
  if (!win) stable = stable.replace(/(- id: tool-(?:bash|pwsh)\n[^\n]+\n +disabled: )(true|false)/g,
    (_, head, flag) => head + (flag === 'true' ? 'false' : 'true'));
  const bare = managedBlock(stable);
  for (const [name, input] of [['有标记', stable], ['无标记', bare], ['无标记 CRLF', bare.replaceAll('\n', '\r\n')]]) {
    write(input);
    const up = install();
    check('F05 ' + name + ' 的 0.4.5 升级为当前托管块', up.status === 0 && !!managedBlock(read()) &&
      read().includes('quoteTokens: 5000') && !read().includes('id: tool-ralph') && runtime().status === 0, up.stderr);
    write(input);
    const remove = script('merge-presets', '--installer', '--remove', '--patch', patch);
    check('F05 ' + name + ' 的 0.4.5 可直接卸载', remove.status === 0 && readItems(read()).length === 0, remove.stderr);
  }
  for (const changed of [bare.replace('order: 27', 'order: 28'),
    bare.replace('1. Turn budget', '1. My own rule'),
    bare.replace('retainTail: true', 'retainTail: false'), bare.replace('modelDiscovery: true', 'modelDiscovery: 1'),
    bare.replace(/(          - id: tool-bash\n[\s\S]+?)(          - id: tool-pwsh\n[\s\S]+?)(?=          - id: tool-fs\n)/, '$2$1'),
    bare.replace('效率最高的预设', '我的预设')]) {
    write(changed);
    const up = install();
    const preserved = read() === changed;
    const remove = script('merge-presets', '--installer', '--remove', '--patch', patch);
    check('F05 旧行的用户修改在升级和卸载中都原样保留并提示核对', changed !== bare && preserved &&
      up.status === 0 && remove.status === 0 && read() === changed &&
      up.stdout.includes('手动核对') && remove.stdout.includes('手动核对'), up.stderr + remove.stderr);
  }
  write(manual);
  const custom = install();
  const literal = managedBlock(readFileSync(patch, 'utf8')) ?? '';
  check('INSTALL-11 支持 False/FALSE，尊重手动压缩值，两种校验一致', custom.status === 0 &&
    literal.includes('auto: false') && literal.includes('retainTail: false') && literal.includes('thresholdRatio: 0.5') &&
    literal.includes('retainTokens: 30000') && script('verify-runtime', patch).status === 0 &&
    script('verify-presets', '--all').status === 0, custom.stderr);
  writeFileSync(patch, manual + '- id: compaction-basic\n  config: {retainTokens: 31000}\n');
  const replacement = install();
  const last = managedBlock(readFileSync(patch, 'utf8')) ?? '';
  check('INSTALL-11 连续 config 整段替换，不复活更早的开关和阈值', replacement.status === 0 &&
    last.includes('auto: true') && last.includes('retainTail: true') && last.includes('thresholdRatio: 0.25') &&
    last.includes('retainTokens: 31000') && script('verify-runtime', patch).status === 0, replacement.stderr);

  writeFileSync(patch, '[]\n');
  const manifest = join(root, 'package.json');
  writeFileSync(manifest, '\uFEFF{"dsh":{"profile":{"bundles":["dsh-flash-presets"]}}}');
  const bom = script('verify-presets');
  check('INSTALL-16 带 BOM 的清单正确识别插件卡', bom.status === 0 && bom.stdout.includes('检测到: 插件卡'), bom.stderr);
  writeFileSync(patch, '- id: example\n  config:\n    notes: |\n' + base.after.replace(/^(?=.)/gm, '      '));
  const scalar = script('verify-presets');
  check('INSTALL-16 说明文本内的托管标记不改变插件卡安装方式',
    scalar.status === 0 && scalar.stdout.includes('检测到: 插件卡'), scalar.stderr);
  writeFileSync(patch, '[]\n');
  writeFileSync(manifest, '{broken');
  const corrupt = script('verify-presets');
  check('INSTALL-16 损坏清单与未声明组合包区分', corrupt.status === 1 && corrupt.stdout.includes('清单损坏') &&
    !corrupt.stdout.includes('有托管块标记'));
}

// 面板读取新增 BOM 处理后，已发行的组合包仍可验证。不能借用另一预设的表达式。
{
  const fixture = join(dir, 'published-bundle.yml');
  const lean = compactionExpression('flash-lean-ptc-v3-5');
  const balance = compactionExpression('flash-lean-ptc-v3-5-balance');
  const old = expression => expression.replace('JSON.parse(r.replace(/^\\uFEFF/,""))', 'JSON.parse(r)');
  const bundle = readFileSync(join(REPO, 'cordis.patch.yml'), 'utf8');
  const alpha2 = bundle.replace(lean, old(lean)).replace(balance, old(balance));
  const verify = text => {
    writeFileSync(fixture, text);
    return spawnSync(process.execPath, [join(here, 'verify-runtime.mjs'), fixture],
      { windowsHide: true, encoding: 'utf8' }).status;
  };
  check('F04 识别 alpha2 两个已发行的压缩表达式', alpha2 !== bundle && verify(alpha2) === 0);
  for (const [name, from, to] of [['Lean', old(lean), old(balance)], ['Balance', old(balance), old(lean)]]) {
    check('F04 ' + name + ' 拒绝另一预设的已发行表达式', verify(alpha2.replace(from, to)) === 1);
    check('F04 ' + name + ' 拒绝已发行表达式被改写', verify(alpha2.replace(from, from + '+1')) === 1);
  }
}

// 在隔离副本里更换声明下限，独立解码三种语言的实际生成结果。
{
  const root = join(dir, 'badge-demo');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  const range = '>=0.8.2-beta.1';
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.2.3', publishedVersion: '1.2.3', engines: { dsh: range } }));
  for (const file of ['scripts/readme-locales.mjs', 'scripts/sync-published-version.mjs', ...readmeFiles])
    writeFileSync(join(root, file), readFileSync(join(REPO, file)));
  const synced = spawnSync(process.execPath, [join(root, 'scripts/sync-published-version.mjs')], { windowsHide: true });
  for (const file of readmeFiles) {
    const text = readFileSync(join(root, file), 'utf8');
    const encoded = /\/badge\/DSH-([^"]+)-181f1b\?/.exec(text)?.[1];
    check('F11 ' + file + ' 徽章与版本行跟随 engines.dsh，历史内容不变',
      synced.status === 0 && decodeURIComponent(encoded).replaceAll('--', '-') === range &&
      text.includes('DSH ' + range.replace('>', '&gt;') + '</sub>') &&
      text.split('</sub>')[1] === readFileSync(join(REPO, file), 'utf8').split('</sub>')[1]);
  }
}

// 实际经过发布入口的 PowerShell 函数和原生命令边界。只提取函数和查询语句，不运行发布脚本。
if (process.platform === 'win32') {
  const source = readFileSync(join(here, 'publish.ps1'), 'utf8');
  const wrapper = /^  function Invoke-Gh \{[\s\S]*?^  \}$/m.exec(source)?.[0];
  const query = /Invoke-Gh run list [^}\r\n]+/.exec(source)?.[0];
  const command = [
    "$ErrorActionPreference = 'Stop'",
    "$ghProxy = 'disabled'; $GhUser = 'test'; $Repo = 'fixture'; $tagCommit = 'abcdef'",
    'function gh { & node.exe -p "JSON.stringify(process.argv.slice(1))" -- @args }',
    wrapper, query,
  ].join('\n');
  for (const shell of ['powershell.exe', 'pwsh.exe']) {
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    if (shell === 'pwsh.exe' && result.error?.code === 'ENOENT' && !process.env.CI) continue;
    const want = ['run', 'list', '-R', 'test/fixture', '--workflow', 'verify.yml', '--commit', 'abcdef',
      '--limit', '100', '--json', 'conclusion,status,event,createdAt,databaseId'];
    check('F10 ' + shell + ' --json 字段作为单个原生实参', wrapper && query &&
      result.status === 0 && result.stdout.trim() === JSON.stringify(want), result.stderr || result.stdout);
  }
}

const pass = rows.filter((r) => r.ok).length;
console.log("merge-presets 回归：" + pass + "/" + rows.length);
for (const r of rows) console.log((r.ok ? "PASS " : "FAIL ") + r.name + (r.extra ? "  [" + r.extra + "]" : ""));
process.exit(pass === rows.length ? 0 : 1);
