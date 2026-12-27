#!/usr/bin/env node
// 发布后复核：npm publish 报成功不等于 registry 已生效。
// 写成这个脚本的直接原因（2026-11-12 审计）：0.3.1 发布后，我用两种"看起来没问题"的取法
// 都读到"没有这个版本"，差点得出"发布没落地"的错误结论。三处陷阱都记在这里，别再踩：
//   1) 直接 fetch registry.npmjs.org 会拿到边缘缓存的旧 packument（time.modified 停在上一版），
//      必须走 npm CLI（它带正确的 cache/etag 处理）；
//   2) npm view <pkg>@<ver> version --json —— 如果把 "version" 拼进同一个 argv 元素，
//      npm 会把整份 packument 打出来，脚本拿对象跟字符串比就恒不相等。字段必须单独一个 argv；
//   3) （第二轮审计 P2-2）Windows 上 npm 是 npm.cmd、也没有 sleep 这个可执行文件，
//      所以调用要走 shell 包装，等待用 Atomics.wait 而不是 fork 一个 sleep。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { quoteWin } from "./lib/run-dsh.mjs";
import { readOptions } from "./lib/cli-options.mjs";
import { compareTgz, downloadNpmTarball } from "./tar-parity.mjs";

const IS_WIN = process.platform === "win32";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
const opts = readOptions(["version", "tag", "timeout", "tarball"], ["quiet"]);
const want = opts.version ?? pkg.version;
const wantTag = opts.tag ?? (want.includes("-") ? "next" : "latest");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(String(want))) {
  console.error("✖ 非法 semver 版本号：" + String(want));
  process.exit(2);
}
if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(String(wantTag))) {
  console.error("✖ 非法 npm dist-tag：" + String(wantTag));
  process.exit(2);
}
if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(String(pkg.name))) {
  console.error("✖ 非法 npm 包名：" + String(pkg.name));
  process.exit(2);
}
const rawBudget = opts.timeout ?? process.env.PUBLISH_VERIFY_TIMEOUT ?? "120";
const budget = String(rawBudget).trim() ? Number(rawBudget) : NaN;
if (!Number.isFinite(budget) || budget < 0) {
  console.error("✖ --timeout 必须是非负秒数");
  process.exit(2);
}
const quiet = opts.quiet === true;

const view = (spec, field) => {
  try {
    const npmArgs = ["view", spec, field, "--json", "--registry=https://registry.npmjs.org/", "--prefer-online", "--fetch-retries=0"];
    const timeout = Math.max(1, Math.ceil(deadline - Date.now()));
    const out = (IS_WIN
      ? execFileSync(["npm.cmd", ...npmArgs.map(quoteWin)].join(" "), {
        timeout, encoding: "utf8",
        shell: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
      : execFileSync("npm", npmArgs, {
        timeout, encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      })).trim();
    return JSON.parse(out);
  } catch {
    return null; // 404 / 网络抖动一律当作"还没生效"
  }
};

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const say = (...a) => { if (!quiet) console.log(...a); };
const started = Date.now();
const deadline = started + budget * 1000;
let last = null;
let tagVal = null;
const requireTag = want === pkg.version || opts.tag !== undefined;

// npm 可见后立即比对已上传的内容，不依赖后续是否创建 GitHub Release。
async function verifyTarball(localFile) {
  const url = view(pkg.name + "@" + want, "dist.tarball");
  if (typeof url !== "string" || !url) throw new Error("未查到已发布版本的 dist.tarball");
  const dir = mkdtempSync(join(tmpdir(), "dsh-published-"));
  try {
    const remoteFile = join(dir, "registry.tgz");
    await downloadNpmTarball(url, remoteFile);
    const result = compareTgz(remoteFile, localFile, "registry", "local", { checkExec: !IS_WIN });
    if (!result.ok) throw new Error(result.diffs.slice(0, 10).join(", "));
    say("✓ registry 与本地打包内容逐文件一致（" + result.count + " 个文件）");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

while (true) {
  last = view(pkg.name + "@" + want, "version");
  if (last === want) {
    tagVal = view(pkg.name, "dist-tags." + wantTag);
    if (!requireTag || tagVal === want) {
      if (opts.tarball) {
        try { await verifyTarball(opts.tarball); }
        catch (error) {
          console.error("✖ 已发布版本的包内容复核失败，请勿重复发布。" + error.message);
          process.exit(1);
        }
      }
      say("✓ registry 已生效：" + pkg.name + "@" + want + "（" + wantTag + " = " + String(tagVal) + "）");
      process.exit(0);
    }
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    if (last === want) {
      say("✖ 已查到 " + want + "，但 dist-tags." + wantTag + " 仍为 " + String(tagVal) + "。请核实标签，勿重复发布。");
    } else {
      say("✖ 已等 " + budget + " 秒，registry 上仍查不到 " + pkg.name + "@" + want);
      say("  当前 npm view 返回：" + JSON.stringify(last));
    }
    process.exit(1);
  }
  say("… 等待 registry 生效（" + Math.round((Date.now() - started) / 1000) + "s / " + budget + "s）");
  sleep(Math.min(5000, Math.max(100, Math.floor(remaining / 3))));
}
