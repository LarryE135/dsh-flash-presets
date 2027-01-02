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
import { createHash } from "node:crypto";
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
const opts = readOptions(["version", "tag", "timeout", "tarball", "commit"], ["quiet", "historical"]);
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
const rawBudget = opts.timeout ?? process.env.PUBLISH_VERIFY_TIMEOUT ?? "600";
const budget = String(rawBudget).trim() ? Number(rawBudget) : NaN;
if (!Number.isSafeInteger(Math.ceil(budget * 1000)) || budget < 0) {
  console.error("✖ --timeout 必须是非负秒数");
  process.exit(2);
}
const quiet = opts.quiet === true;

// 发布作业传入验证阶段锁定的提交（发布作业可能是浅检出），本地复核使用版本标签。
let commit = opts.commit;
if (!commit) {
  try { commit = execFileSync("git", ["rev-parse", "--verify", "refs/tags/v" + want + "^{commit}"], { cwd: REPO, encoding: "utf8" }).trim(); }
  catch { console.error("✖ 无法解析本地版本标签 v" + want); process.exit(1); }
}
if (!/^[a-f0-9]{40}$/.test(commit)) { console.error("✖ 需要完整的版本提交 SHA"); process.exit(2); }

const view = (spec, ...fields) => {
  try {
    const npmArgs = ["view", spec, ...fields, "--json", "--registry=https://registry.npmjs.org/", "--prefer-online", "--fetch-retries=0"];
    const timeout = requestTimeout();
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
const requestTimeout = () => Math.max(1, Math.min(60000, Math.ceil(deadline - Date.now())));
class Pending extends Error {}
const retryable = err => err instanceof Pending || [404, 408, 425, 429].includes(err.status) ||
  (err.status >= 500 && err.status < 600) || ['TimeoutError', 'AbortError'].includes(err.name) ||
  (err instanceof TypeError && /fetch failed|terminated/.test(err.message));
// 补建历史 Release 时渠道可能已前进。显式指定的渠道仍需匹配，来源和提交始终复核。
const requireTag = (want === pkg.version && !opts.historical) || opts.tag !== undefined;

// npm 可见后立即比对已上传的内容，不依赖后续是否创建 GitHub Release。
async function verifyTarball(localFile, dist) {
  const url = dist.tarball;
  if (typeof url !== "string" || !url) throw new Pending("未查到已发布版本的 dist.tarball");
  const dir = mkdtempSync(join(tmpdir(), "dsh-published-"));
  try {
    const remoteFile = join(dir, "registry.tgz");
    await downloadNpmTarball(url, remoteFile, requestTimeout());
    const integrity = "sha512-" + createHash("sha512").update(readFileSync(remoteFile)).digest("base64");
    if (integrity !== dist.integrity) throw new Error("registry tarball SHA-512 与 dist.integrity 不符");
    const result = compareTgz(remoteFile, localFile, "registry", "local", { checkExec: !IS_WIN });
    if (!result.ok) throw new Error(result.diffs.slice(0, 10).join(", "));
    say("✓ registry 与本地打包内容逐文件一致（" + result.count + " 个文件）");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 核对 npm 提供的证明内容与本次发布是否一致。消费者端的签名验证另用 npm audit signatures。
async function verifyProvenance(dist) {
  const type = "https://slsa.dev/provenance/v1";
  const spec = pkg.name + "@" + want;
  const url = "https://registry.npmjs.org/-/npm/v1/attestations/" + spec;
  if (!dist?.attestations?.url || !dist.attestations.provenance?.predicateType) {
    throw new Pending("缺少 npm SLSA v1 provenance");
  }
  if (dist.attestations.url !== url || dist.attestations.provenance.predicateType !== type)
    throw new Error("npm SLSA v1 provenance 证明地址或类型不匹配");
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(requestTimeout()) });
  if (res.status !== 200) throw Object.assign(new Error("attestation HTTP " + res.status), { status: res.status });
  const data = await res.json();
  const envelope = data.attestations?.find(a => a.predicateType === type)?.bundle?.dsseEnvelope;
  if (!envelope?.signatures?.some(s => s.sig) || !envelope.payload) throw new Error("缺少签名的 provenance envelope");
  const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8"));
  const build = statement.predicate?.buildDefinition;
  const workflow = build?.externalParameters?.workflow;
  const repo = "https://github.com/LarryE135/dsh-flash-presets";
  const ref = "refs/tags/v" + want;
  if (statement.predicateType !== type || workflow?.repository !== repo || workflow.path !== ".github/workflows/release.yml" ||
      workflow.ref !== ref || !build.resolvedDependencies?.some(d => d.uri === "git+" + repo + "@" + ref && d.digest?.gitCommit === commit)) {
    throw new Error("provenance 工作流、标签或提交不匹配");
  }
  const digest = statement.subject?.find(s => s.name === "pkg:npm/" + spec)?.digest?.sha512;
  if (!/^[a-f0-9]{128}$/i.test(digest ?? "") || dist.integrity !== "sha512-" + Buffer.from(digest, "hex").toString("base64")) {
    throw new Error("provenance 包名、版本或 SHA-512 不匹配");
  }
}

// 每次都从同一份版本元数据核对来源和下载物。只有尚未同步或暂时不可达的情况才重试。
const spec = pkg.name + "@" + want;
async function verifyOnce() {
  const published = view(spec, "version", "gitHead", "dist");
  if (published?.version !== want) throw new Pending("registry 上仍查不到 " + spec);
  if (!published.gitHead) throw new Pending("缺少 npm gitHead");
  if (published.gitHead !== commit) throw new Error("npm gitHead 与标签提交不符");
  if (!published.dist?.integrity) throw new Pending("缺少 npm dist.integrity");
  if (requireTag) {
    const tagVal = view(pkg.name, "dist-tags." + wantTag);
    if (tagVal !== want) throw new Pending("已查到 " + want + "，但 dist-tags." + wantTag + " 仍为 " + String(tagVal));
  }
  await verifyProvenance(published.dist);
  if (opts.tarball) await verifyTarball(opts.tarball, published.dist);
  say("✓ npm gitHead 和 provenance 来源、版本、包摘要一致");
  say("✓ registry 已生效：" + spec + (requireTag ? "（" + wantTag + " = " + want + "）" : ""));
}

while (true) {
  try {
    await verifyOnce();
    break;
  } catch (error) {
    const remaining = deadline - Date.now();
    if (!retryable(error) || remaining <= 0) {
      console.error("✖ " + spec + " 复核失败，请勿重复发布。" + error.message);
      process.exitCode = 1;
      break;
    }
    say("… 等待 registry 生效（" + Math.round((Date.now() - started) / 1000) + "s / " + budget + "s）" + error.message);
    sleep(Math.min(remaining, 5000, Math.max(100, Math.floor(remaining / 3))));
    if (Date.now() >= deadline) {
      console.error("✖ " + spec + " 复核超时，请勿重复发布。" + error.message);
      process.exitCode = 1;
      break;
    }
  }
}
