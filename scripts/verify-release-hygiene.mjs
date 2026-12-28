#!/usr/bin/env node
// 发布面卫生检查：插件（dsh-plan-mode-ui）不得单独出现在 Releases / tags 里。
// 约定见 docs/PUBLISHING.md「插件不单独建 Release」：插件 zip 作为主版本 Release 的附件发布。
// 网络或 gh 不可用时不假装通过，打印「未验证」。
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_TAG = /^plan-mode-ui-/;
const problems = [];
const unverified = [];

const run = (cmd, args) => {
  try { return execFileSync(cmd, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return null; }
};
const ghBin = () => {
  if (run("gh", ["--version"]) !== null) return "gh";
  const cands = process.platform === "win32"
    ? ["C:\\Program Files\\GitHub CLI\\gh.exe", "C:\\Program Files (x86)\\GitHub CLI\\gh.exe"]
    : ["/mnt/c/Program Files/GitHub CLI/gh.exe"];
  for (const c of cands) if (existsSync(c) && run(c, ["--version"]) !== null) return c;
  return null;
};

// ① Releases 里不许有插件条目
const gh = ghBin();
if (gh === null) {
  unverified.push("gh 不可用，Releases 列表未检查");
} else {
  const out = run(gh, ["release", "list", "--limit", "1000", "--json", "tagName"]);
  if (out === null) {
    unverified.push("gh release list 失败（未登录或无网络），Releases 列表未检查");
  } else {
    const tags = JSON.parse(out).map((r) => r.tagName);
    const bad = tags.filter((t) => PLUGIN_TAG.test(t));
    if (bad.length > 0) problems.push("Releases 里出现了插件条目：" + bad.join(", ") + "（应改为主版本 Release 的附件）");
    else console.log("  ✓ Releases 无插件条目（共 " + tags.length + " 条主版本）");
  }
}

// ② 远端 tags 里不许有插件 tag
const tagOut = run("git", ["ls-remote", "--tags", "origin"]);
if (tagOut === null) {
  unverified.push("git ls-remote 失败（无网络），远端 tags 未检查");
} else {
  const names = tagOut.split(/\r?\n/).map((l) => l.split("refs/tags/")[1] || "").filter(Boolean).filter((n) => !n.endsWith("^{}"));
  const bad = names.filter((n) => PLUGIN_TAG.test(n));
  if (bad.length > 0) problems.push("远端 tags 里有插件 tag：" + bad.join(", ") + "（会让 Releases 页多一条并可能抢走 Latest）");
  else console.log("  ✓ 远端 tags 无插件 tag（共 " + names.length + " 个）");
}

// ③ 文档里不许出现插件 Release 的可下载链接
const walk = (dir, acc = []) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules" || (dir === REPO && e.name === "dist")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(md|txt|json|ya?ml)$/i.test(e.name)) acc.push(p);
  }
  return acc;
};
const linkHits = [];
for (const f of walk(REPO)) {
  const rel = relative(REPO, f).split("\\").join("/");
  const body = readFileSync(f, "utf8");
  for (const line of body.split(/\r?\n/)) {
    if (/releases\/(tag|download)\/plan-mode-ui-/.test(line)) linkHits.push(rel + "  " + line.trim().slice(0, 80));
  }
}
if (linkHits.length > 0) {
  for (const hit of linkHits) problems.push("文档里有指向插件 Release 的链接：" + hit);
} else console.log("  ✓ 文档里没有插件 Release 链接");

// ④ 约定本身要在文档里写着（防止下一个人不知道又打 tag）
const pub = join(REPO, "docs", "PUBLISHING.md");
if (!existsSync(pub) || !/插件（\x60dsh-plan-mode-ui\x60）不单独建 Release/.test(readFileSync(pub, "utf8"))) {
  problems.push("docs/PUBLISHING.md 缺少「插件不单独建 Release」约定（这条规则会失传）");
} else {
  console.log("  ✓ PUBLISHING.md 记录了该约定");
}

// ⑤ 发布链路与版本漂移守卫（H-01 / H-02 / P1-2 / P2-5）：
//   - 在发布态（显式 --publish 或 npm_command=publish）时 fail-closed：
//     1. 检查项目工作流、事件、标签与提交。环境变量只能防误操作，认证由 npm 和受保护部署环境执行。
//     2. 必须能读取 git HEAD 且工作树完全干净（git status --porcelain 为空）；
//     3. 远端必须存在 v<version> tag 并指向 HEAD；浅克隆可能没有本地 tag，有则必须一致。
const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
const targetTag = "v" + pkg.version;
const headSha = run("git", ["rev-parse", "HEAD"]);
const localTagSha = run("git", ["rev-parse", targetTag + "^{commit}"]);
const statusOut = run("git", ["status", "--porcelain"]);
let remoteTagSha = null;
let remoteTagObject = null;
if (tagOut !== null) {
  let light = null;
  let peeled = null;
  for (const line of tagOut.split(/\r?\n/)) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref) continue;
    if (ref === "refs/tags/" + targetTag) light = sha;
    else if (ref === "refs/tags/" + targetTag + "^{}") peeled = sha;
  }
  remoteTagSha = peeled || light;
  if (peeled) remoteTagObject = light;
}
const isDryRun = process.env.npm_config_dry_run === "true";
const isPublishMode = process.argv.includes("--publish") || (process.env.npm_command === "publish" && !isDryRun);
// 先在无发布权限的 verify 作业核对，避免 environment 名称拼错时自动创建无保护的环境。
const releaseApi = endpoint => {
  if (!gh) return null;
  try { return JSON.parse(run(gh, ["api", "repos/LarryE135/dsh-flash-presets/" + endpoint])); }
  catch { return null; }
};
if (isPublishMode || process.argv.includes("--policy")) {
  const env = releaseApi("environments/release");
  const policies = env && releaseApi("environments/release/deployment-branch-policies");
  if (!env?.protection_rules?.some(r => r.type === "required_reviewers" && r.reviewers?.length > 0)) {
    problems.push("release 环境缺少必需的部署审批人，或无法读取环境");
  }
  if (!env?.deployment_branch_policy?.custom_branch_policies || policies?.total_count !== 1 ||
      policies.branch_policies?.[0]?.type !== "tag" || policies.branch_policies[0].name !== "v*") {
    problems.push("release 环境必须仅允许 v* 标签部署");
  }
  const freeze = releaseApi("rulesets/26697084");
  const refs = freeze?.conditions?.ref_name;
  if (freeze?.target !== "tag" || freeze.enforcement !== "active" || !refs?.include?.includes("refs/tags/v*") ||
      refs.exclude?.length || !["update", "deletion"].every(kind => freeze.rules?.some(rule => rule.type === kind))) {
    problems.push("无法确认 freeze released tags 已对 v* 标签禁止改写和删除");
  }
}
if (isPublishMode) {
  const ref = "refs/tags/" + targetTag;
  const workflow = "LarryE135/dsh-flash-presets/.github/workflows/release.yml@" + ref;
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      process.env.GITHUB_REF !== ref || process.env.GITHUB_WORKFLOW_REF !== workflow || process.env.GITHUB_SHA !== headSha) {
    problems.push("实发仅允许从对应版本标签运行 release.yml，手工发布开关无效");
  }
  // 同时锁定标签对象与解引用后的提交，防止同一提交被替换为未签名或其它标签。
  const expectedTag = process.env.RELEASE_TAG_OBJECT;
  if (!/^[a-f0-9]{40}$/.test(expectedTag ?? "") || remoteTagObject !== expectedTag) {
    problems.push("远端必须是已锁定的附注标签，标签对象缺失或发生改变");
  } else if (gh) {
    const tag = releaseApi("git/tags/" + expectedTag);
    if (tag?.verification?.verified !== true || tag.tag !== targetTag || tag.sha !== expectedTag ||
        tag.object?.type !== "commit" || tag.object.sha !== headSha) {
      problems.push("GitHub 未确认标签签名有效，或签名所指的标签、提交不一致");
    }
  }
  if (headSha === null) {
    problems.push("发布态无法读取 git HEAD（git 不可用或被沙箱拒绝），已 fail-closed 阻断");
  }
  if (statusOut === null) {
    problems.push("发布态无法检查 git 工作树状态（git status 失败），已 fail-closed 阻断");
  } else if (statusOut.length > 0) {
    problems.push("发布态工作树存在未提交改动，禁止发布漂移内容");
  }
  if (tagOut === null) {
    problems.push("发布态无法校验远端 tag（git ls-remote 失败），已 fail-closed 阻断");
  }
  if (headSha !== null) {
    if (localTagSha && localTagSha !== headSha) {
      problems.push("本地 tag " + targetTag + " 已指向历史提交 " + localTagSha.slice(0, 7) + "（当前 HEAD 为 " + headSha.slice(0, 7) + "），禁止复用该版本号发布漂移内容");
    }
    if (remoteTagSha && remoteTagSha !== headSha) {
      problems.push("远端 tag " + targetTag + " 已指向历史提交 " + remoteTagSha.slice(0, 7) + "（当前 HEAD 为 " + headSha.slice(0, 7) + "），禁止复用该版本号发布漂移内容");
    }
    if (tagOut !== null && !remoteTagSha) {
      problems.push("远端缺少版本 tag " + targetTag + "，请先核对并推送 tag 后再发布");
    }
  }
} else {
  const driftSha = (remoteTagSha && headSha && remoteTagSha !== headSha)
    ? remoteTagSha
    : ((localTagSha && headSha && localTagSha !== headSha) ? localTagSha : null);
  if (driftSha) {
    console.log("  · 提示：tag " + targetTag + " 已指向 " + driftSha.slice(0, 7) + "，当前 HEAD (" + headSha.slice(0, 7) + ") 含未发布改动（发版前须先升版本号）");
  }
}

for (const u of unverified) console.log("  ! 未验证：" + u);
// CI 里默认 fail-closed：任何未验证项（含缺 GH_TOKEN）一律失败；
// 只有显式传 ALLOW_UNVERIFIED_HYGIENE=1（如无网络/无 token 的本地打包演练）才允许放行。
if ((isPublishMode || process.argv.includes("--policy") || (process.env.CI === 'true' && process.env.ALLOW_UNVERIFIED_HYGIENE !== '1')) && unverified.length > 0) {
  console.log("✗ 严格核验中有 " + unverified.length + " 项未验证（缺 GH_TOKEN 或网络不可达）");
  process.exit(1);
}
if (problems.length === 0) {
  console.log(unverified.length === 0 ? "✓ 发布面卫生检查通过" : "✓ 可检查部分通过（有 " + unverified.length + " 项未验证）");
} else {
  console.log("✗ 发布面卫生检查失败：" + problems.length + " 项");
  for (const p of problems) console.log("   - " + p);
  process.exit(1);
}
