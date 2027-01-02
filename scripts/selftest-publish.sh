#!/usr/bin/env bash
# 离线演练发版，在独立目录用函数替代远端与发布命令。解包和逐文件比对走真实实现。
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/scripts" "$work/marketplace" "$work/package" "$work/temp dir"
cp scripts/{publish.sh,publish-npm.sh,check-release-ci.mjs,check-publish-version.mjs,tar-parity.mjs,release-checksums.mjs} "$work/scripts/"
echo '{"name":"dsh-flash-presets","version":"1.2.3","publishedVersion":"1.2.3"}' > "$work/package.json"
echo '当前版本：v1.2.3 dsh-flash-presets@1.2.3' > "$work/README.md"
echo 'Current version: 1.2.3 dsh-flash-presets@1.2.3' > "$work/README.en.md"
touch "$work/scripts/install.sh" "$work/scripts/install.ps1" "$work/marketplace/plugin.json"
cp "$work/package.json" "$work/package/"
export COPYFILE_DISABLE=1
tar -czf - -C "$work" package > "$work/fixture.tgz"
asset=dsh-flash-presets-1.2.3.tgz
green='[{"status":"completed","event":"push","conclusion":"success"}]'
runs="$green"
unset NPM_TOKEN NPM_TOKEN_FILE ALLOW_RELEASE_DIFF ALLOW_UNKNOWN_CI NPM_DIST_TAG TAG RELEASE_NOTES SKIP_PREPUBLISH PUBLISH_VERIFY_TIMEOUT
export GH_PROXY=disabled TMPDIR="$work/temp dir"

git() {
  case "$1" in
    rev-parse) if [ "$2" = origin/main ]; then echo "${mainTip:-stub}"; else echo stub; fi ;;
    ls-remote) if [ "${noRemoteTag:-0}" = 0 ]; then printf 'stub\trefs/tags/v1.2.3\n'; fi ;;
    rev-list) echo 0 ;;
    status|merge-base|fetch|remote) : ;;
    archive) echo zip > "$4" ;;
    push) test -s "dist/$asset" && echo push >> "$work/steps" ;;
    *) return 80 ;;
  esac
}
gh() {
  case "$1 $2" in
    "run list") echo "$runs"; [ "$runError" = 0 ] ;;
    "auth status"|"repo view") : ;;
    "release view")
      echo query >> "$work/steps"
      if [ "${REL_VIEW_ERR:-0}" = "1" ]; then echo "HTTP 502 Bad Gateway" >&2; return 1; fi
      if [ "$viewError" != "" ]; then echo "$viewError" >&2; return 1; fi
      printf '%s\r\n' "$asset" ;;
    "release download")
      [ "$8" = -D ] && [ "$7" = "$asset" ] || return 81
      cp "$work/fixture.tgz" "$9/$asset" ;;
    "release create")
      [ -s "$4" ] && [ -s "$5" ] && [ "$5" = "dist/$asset" ] && [[ "$*" != *--prerelease* ]] || return 82
      [ "$6" = dist/SHA256SUMS.txt ] && [ -s "$6" ] || return 83
      [[ "$*" == *--verify-tag* ]] || return 84
      while [ "$#" -gt 1 ] && [ "$1" != "--notes-file" ]; do shift; done
      [ "$1" = "--notes-file" ] && grep -qF ALLOW_MISSING_NPM=1 "$2" || return 85
      cp "$2" "$work/body"
      echo release >> "$work/steps" ;;
    *) return 83 ;;
  esac
}
npm() {
  if [ "$1" = --userconfig ]; then
    [ "$3 $4" = '--registry https://registry.npmjs.org/' ] || return 84
    grep -qF '_authToken=fixture' "$2" || return 85
    if env | grep -qE '^(NPM_TOKEN|TOKEN_VAL|NPM_TOKEN_FILE)='; then return 86; fi
    echo "$2" > "$work/config"
    shift 4
  fi
  case "$1" in
    whoami) echo tester ;;
    view) echo '{"versions":["1.0.0"],"dist-tags":{"latest":"1.0.0"}}' ;;
    run)
      [ "$2" = prepublishOnly ] || return 89
      echo prepublish >> "$work/steps"
      [ "${prepublishError:-0}" = 0 ] ;;
    pack)
      [ "$2 $3" = '--ignore-scripts --pack-destination' ] || return 87
      tar -czf - package > "$4/$asset" ;;
    publish)
      [ "$2" = . ] && [ "$3" = --dry-run ] && [ "$4" = --ignore-scripts ] && [ "$5 $6" = '--access public' ] && [ "$7" = --tag ] && echo dry-run >> "$work/steps" ;;
    *) return 88 ;;
  esac
}
# 单独启动子 shell，让被测脚本自身的 set -e 和 EXIT trap 正常生效。
exercise() {
  : > "$work/steps"
  set +e
  (
    set --
    if [ "$script" = publish-npm ]; then export NPM_TOKEN=fixture; set -- --dry-run; fi
    export ALLOW_MISSING_NPM="${skipNpm:-1}" DRY_RUN="${dry:-0}"
    source "$work/scripts/$script.sh"
  ) > "$work/log" 2>&1
  result=$?
  set -e
  if [ "$1" = pass ]; then
    [ "$result" = 0 ] || { cat "$work/log"; exit 1; }
  else
    [ "$result" != 0 ] && grep -qF "$1" "$work/log" || { cat "$work/log"; exit 1; }
  fi
  if [ -s "$work/config" ]; then test ! -e "$(cat "$work/config")"; fi
  test -z "$(ls -A "$TMPDIR")"
}

runError=0
viewError=""
script=publish-npm
# 俄语版缺失或同时包含新旧安装命令时，应在试打包前失败。
exercise '缺少 README.ru.md'
echo 'dsh-flash-presets@1.2.2 dsh-flash-presets@1.2.3' > "$work/README.ru.md"
exercise 'README.ru.md 里还留着旧版本安装命令'
test ! -s "$work/steps"
echo 'Текущая версия: 1.2.3 dsh-flash-presets@1.2.3' > "$work/README.ru.md"
prepublishError=1 exercise 'prepublishOnly 未通过'
test "$(cat "$work/steps")" = prepublish
exercise pass
grep -q '逐文件一致' "$work/log"
test "$(cat "$work/steps")" = $'prepublish\nquery\ndry-run'
echo changed > "$work/package/extra"
exercise extra-local
ALLOW_RELEASE_DIFF=1 exercise pass
test "$(cat "$work/steps")" = $'prepublish\ndry-run'
REL_VIEW_ERR=1 exercise '非 404 错误'
viewError='host not found' exercise '非 404 错误'
viewError=$'partial response\nrelease not found' exercise '非 404 错误'
viewError='release not found' exercise pass
viewError=$'gh: Not Found (HTTP 404)\r' exercise pass
runError=1 exercise 'gh 拿不到'
NPM_TOKEN_FILE="$work" exercise '普通文件'
for script in publish-npm publish; do
  runs='[{"event":"pull_request","status":"completed","conclusion":"success"}]'
  exercise 'no successful push'
  runs='[{"status":"queued"},{"status":"completed","conclusion":"failure"}]'
  ALLOW_UNKNOWN_CI=1 exercise 'bad:failure'
  runs='{"total_count":2,"workflow_runs":[{"status":"completed","event":"push","conclusion":"success"}]}'
  ALLOW_UNKNOWN_CI=1 exercise 'truncated'
  runs='not-json'
  ALLOW_UNKNOWN_CI=1 exercise 'invalid-json'
  runs='[{"total_count":2,"workflow_runs":[{"id":1,"status":"completed","event":"push","conclusion":"success"}]},{"total_count":2,"workflow_runs":[{"id":1,"status":"completed","event":"push","conclusion":"success"}]}]'
  ALLOW_UNKNOWN_CI=1 exercise 'duplicate-run'
  runs='{"total_count":0,"workflow_runs":[{"status":"completed","event":"push","conclusion":"success"}]}'
  ALLOW_UNKNOWN_CI=1 exercise 'invalid-count'
done
runs="$green"
script=publish
mainTip=later exercise '远端 main 已前进'
mainTip=later noRemoteTag=1 skipNpm=0 exercise '需要已有远端标签'
echo 'if (!process.argv.includes("--historical")) process.exit(1)' > "$work/scripts/verify-published.mjs"
mainTip=later skipNpm=0 dry=1 exercise pass
test ! -s "$work/steps"
mkdir -p "$work/dist"
echo stale > "$work/dist/previous-release.zip"
exercise pass
test "$(cat "$work/steps")" = $'push\nrelease'
echo 'original notes' > "$work/notes.md"
RELEASE_NOTES="$work/notes.md" ALLOW_RELEASE_DIFF=1 ALLOW_UNKNOWN_CI=1 exercise pass
test "$(cat "$work/notes.md")" = 'original notes'
grep -qF 'original notes' "$work/body"
grep -qF 'ALLOW_UNKNOWN_CI=1 ALLOW_RELEASE_DIFF=1' "$work/body"
node -e '
  const fs = require("node:fs"), crypto = require("node:crypto");
  const dir = process.argv[1] + "/";
  const expected = ["dsh-flash-presets-v1.2.3.zip", "dsh-flash-presets-1.2.3.tgz"].map(file =>
    crypto.createHash("sha256").update(fs.readFileSync(dir + file)).digest("hex") + "  " + file + "\n"
  ).join("");
  require("node:assert/strict").equal(fs.readFileSync(dir + "SHA256SUMS.txt", "utf8"), expected);
' "$work/dist"
node "$work/scripts/release-checksums.mjs" "$work/dist" --check 1.2.3
echo tampered >> "$work/dist/dsh-flash-presets-v1.2.3.zip"
if node "$work/scripts/release-checksums.mjs" "$work/dist" --check 1.2.3 >/dev/null 2>&1; then
  echo "unexpected checksum success after modification" >&2; exit 1
fi
printf '{"workflow_runs":[{"status":"completed","event":"workflow_dispatch","conclusion":"success"}]}' |
  node scripts/check-release-ci.mjs | grep -qx 1
# INSTALL-13：审批后复检沿用相同的拒绝条件，模拟 CI 重跑、变红和发布渠道前进。
for state in '{"status":"queued"}' '{"status":"completed","conclusion":"failure"}'; do
  if printf '[{"status":"completed","event":"push","conclusion":"success"},%s]' "$state" |
    node scripts/check-release-ci.mjs >"$work/ci.log" 2>&1; then exit 1; fi
  grep -Eq 'pending:queued|bad:failure' "$work/ci.log"
done
if printf '{"versions":["1.2.4"],"dist-tags":{"latest":"1.2.4"}}' |
  node scripts/check-publish-version.mjs 1.2.3 latest >"$work/version.log" 2>&1; then exit 1; fi
grep -q 'latest 已指向 1.2.4' "$work/version.log"
# 第十一轮 P1-15：分页 slurp 通过、total_count 截断与触顶 --limit 均 fail-closed
printf '[{"total_count":2,"workflow_runs":[{"status":"completed","event":"push","conclusion":"success"}]},{"total_count":2,"workflow_runs":[{"status":"completed","event":"pull_request","conclusion":"success"}]}]' |
  node scripts/check-release-ci.mjs | grep -qx 1
if printf '{"total_count":35,"workflow_runs":[{"status":"completed","event":"push","conclusion":"success"}]}' |
  node scripts/check-release-ci.mjs >/dev/null 2>&1; then
  echo "expected truncated total_count failure" >&2; exit 1
fi
if printf '[{"status":"completed","event":"push","conclusion":"success"}]' |
  node scripts/check-release-ci.mjs --limit 1 >/dev/null 2>&1; then
  echo "expected truncated --limit failure" >&2; exit 1
fi

# 模拟 registry 延时、签名证明内容及 tarball 一致性，全程不联网。
cat > "$work/registry.cjs" <<'EOF'
const cp = require('node:child_process');
const fixture = require("node:fs").readFileSync(require("node:path").join(__dirname, "fixture.tgz"));
const hash = require("node:crypto").createHash("sha512").update(fixture).digest();
const commit = "a".repeat(40);
const spec = "dsh-flash-presets@1.2.3";
const url = "https://registry.npmjs.org/-/npm/v1/attestations/" + spec;
const predicateType = "https://slsa.dev/provenance/v1";
const bad = process.env.BAD_SOURCE;
let polls = 0;
let elapsed = 0, proofs = 0, downloads = 0;
// 虚拟时钟覆盖历史上约 247 秒的同步间隔，证明和下载也要共用预算。
if (bad) {
  Date.now = () => 1700000000000 + elapsed;
  Atomics.wait = (_array, _index, _value, ms) => { elapsed += ms; return 'timed-out'; };
}
cp.execFileSync = (file, args) => {
  if (file === 'git' && args[0] === 'rev-parse') return commit;
  const cmd = Array.isArray(args) ? args.join(' ') : file;
  if (!cmd.includes('--registry=https://registry.npmjs.org/')) throw Error('registry');
  if (bad === 'slow' && elapsed < 247000) return 'null';
  if (cmd.includes('dist-tags.latest')) return ++polls === 1 && !bad ? '"1.0.0"' : '"1.2.3"';
  return JSON.stringify({ version: '1.2.3', gitHead: bad === 'commit' ? 'b'.repeat(40) : commit, dist: {
    integrity: 'sha512-' + hash.toString('base64'),
    attestations: bad === 'missing' ? undefined : { url, provenance: { predicateType } },
    tarball: 'https://registry.npmjs.org/dsh-flash-presets/-/fixture.tgz',
  } });
};
globalThis.fetch = async (request, opts) => {
  if (opts.redirect !== "error") throw Error("redirect permitted");
  if (request === url) {
    proofs++;
    if (bad === "unavailable" || (bad === 'slow' && proofs === 1)) return new Response("", { status: 404 });
    const repository = "https://github.com/LarryE135/dsh-flash-presets";
    const ref = bad === "branch" ? "refs/heads/main" : "refs/tags/v1.2.3";
    const statement = { predicateType, subject: [{ name: "pkg:npm/" + spec, digest: { sha512: bad === "digest" ? "0".repeat(128) : hash.toString('hex') } }],
      predicate: { buildDefinition: { externalParameters: { workflow: { repository, ref, path: ".github/workflows/release.yml" } },
        resolvedDependencies: [{ uri: "git+" + repository + "@" + ref, digest: { gitCommit: commit } }] } } };
    const payload = Buffer.from(JSON.stringify(statement)).toString("base64");
    return Response.json({ attestations: [{ predicateType, bundle: { dsseEnvelope: { payload, signatures: [{ sig: "fixture" }] } } }] });
  }
  if (request !== "https://registry.npmjs.org/dsh-flash-presets/-/fixture.tgz") throw Error("unexpected tarball request");
  downloads++;
  if (bad === 'download' || (bad === 'slow' && downloads === 1)) return new Response("", { status: 503 });
  if (bad === 'slow' && downloads === 2) throw new TypeError('fetch failed');
  if (bad === 'tar-digest') return new Response('corrupt');
  return new Response(fixture);
};
require('node:module').syncBuiltinESMExports();
process.on('exit', () => { if (!bad && polls !== (process.argv.includes('--historical') ? 0 : 2)) process.exitCode = 1; });
process.on('exit', () => { if (bad) console.log({ elapsed, proofs, downloads }); });
EOF
verify_fixture() {
  node -r "$work/registry.cjs" scripts/verify-published.mjs --version 1.2.3 --tag latest --timeout "${2:-3}" --tarball "$1"
}
verify_fixture "$work/fixture.tgz" > "$work/registry.log"
grep -q '逐文件一致' "$work/registry.log"
BAD_SOURCE=slow node -r "$work/registry.cjs" scripts/verify-published.mjs --version 1.2.3 --tag latest --tarball "$work/fixture.tgz" > "$work/registry.log"
grep -q '逐文件一致' "$work/registry.log"
grep -q 'elapsed: 265000, proofs: 4, downloads: 3' "$work/registry.log"
if BAD_SOURCE=download verify_fixture "$work/fixture.tgz" 0.25 > "$work/registry.log" 2>&1; then exit 1; fi
grep -q 'HTTP 503' "$work/registry.log"
grep -q 'elapsed: 250,' "$work/registry.log"
for err in digest tar-digest; do
  if BAD_SOURCE="$err" verify_fixture "$work/fixture.tgz" 600 > "$work/registry.log" 2>&1; then exit 1; fi
  grep -q 'SHA-512' "$work/registry.log"
  grep -q 'elapsed: 0,' "$work/registry.log"
done
echo '✓ 延迟 247 秒、证明和下载瞬态失败恢复，持续不可用按预算退出，摘要错误立即拒绝'
node -r "$work/registry.cjs" scripts/verify-published.mjs --historical --version 1.2.3 --tarball "$work/fixture.tgz" > "$work/registry.log"
grep -q '逐文件一致' "$work/registry.log"
if BAD_SOURCE=commit node -r "$work/registry.cjs" scripts/verify-published.mjs --historical --version 1.2.3 > "$work/registry.log" 2>&1; then exit 1; fi
grep -q 'gitHead' "$work/registry.log"
if verify_fixture "$work/dist/$asset" > "$work/registry.log" 2>&1; then
  echo "unexpected registry parity success with a different local package" >&2; exit 1
fi
grep -q 'extra-local:package/extra' "$work/registry.log"
for err in missing unavailable commit branch digest; do
  if BAD_SOURCE="$err" verify_fixture "$work/fixture.tgz" 0.25 > "$work/registry.log" 2>&1; then
    echo "unexpected provenance success: $err" >&2; exit 1
  fi
  grep -qE 'provenance|gitHead|attestation HTTP 404' "$work/registry.log" || { cat "$work/registry.log"; exit 1; }
done
test -z "$(ls -A "$TMPDIR")"

# 发布态检查直接调用 git / gh。隔离子进程，覆盖轻量与附注标签、浅克隆以及本地试打包。
cat > "$work/hygiene.cjs" <<'EOF'
const cp = require("node:child_process");
cp.execFileSync = (file, args) => {
  if (file === "gh" && args[0] === "api" && args[1].endsWith("/environments/release")) return JSON.stringify({
    deployment_branch_policy: { custom_branch_policies: true },
    protection_rules: [{ type: "required_reviewers", reviewers: process.env.NO_REVIEWER ? [] : [{ type: "User" }] }],
  });
  if (file === "gh" && args[0] === "api" && args[1].endsWith("/deployment-branch-policies")) return JSON.stringify({
    total_count: 1, branch_policies: [{ type: process.env.ALLOW_BRANCH ? "branch" : "tag", name: "v*" }],
  });
  if (file === "gh" && args[0] === "api" && args[1].endsWith("/rulesets/26697084")) return JSON.stringify({
    target: "tag", enforcement: process.env.MUTABLE_TAGS ? "disabled" : "active",
    conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } }, rules: [{ type: "update" }, { type: "deletion" }],
  });
  if (file === "gh" && args[0] === "api") return JSON.stringify({
    verification: { verified: !process.env.FIXTURE_UNSIGNED }, tag: "v" + require(process.cwd() + "/package.json").version,
    sha: "b".repeat(40), object: { type: "commit", sha: "commit" },
  });
  if (file === "gh") return args[0] === "--version" ? "stub" : "[]";
  if (file !== "git") throw Error("unexpected command");
  if (args[0] === "status") return process.env.FIXTURE_DIRTY || "";
  if (args[0] === "rev-parse") {
    if (args[1] === "HEAD") return "commit";
    if (process.env.FIXTURE_SHALLOW) throw Error("no local tag");
    return "commit";
  }
  if (args[0] === "ls-remote") {
    const tag = "refs/tags/v" + require(process.cwd() + "/package.json").version;
    if (process.env.FIXTURE_NO_TAG) return "";
    if (process.env.FIXTURE_DRIFT) return "other\t" + tag;
    return "b".repeat(40) + "\t" + tag + "\ncommit\t" + tag + "^{}";
  }
  throw Error("unexpected git command");
};
require("node:module").syncBuiltinESMExports();
EOF
(
  unset GITHUB_ACTIONS ALLOW_MANUAL_PUBLISH npm_command npm_config_dry_run
  hygiene() { node -r "$work/hygiene.cjs" scripts/verify-release-hygiene.mjs "$@" > "$work/hygiene.log" 2>&1; }
  reject_hygiene() {
    local expected="$1"
    shift
    if hygiene "$@" || ! grep -qF "$expected" "$work/hygiene.log"; then cat "$work/hygiene.log"; exit 1; fi
  }
  npm_command=publish npm_config_dry_run=true FIXTURE_DIRTY=1 hygiene
  npm_command=publish reject_hygiene '实发仅允许'
  npm_config_dry_run=true reject_hygiene '实发仅允许' --publish
  ALLOW_MANUAL_PUBLISH=1 reject_hygiene '实发仅允许' --publish
  GITHUB_ACTIONS=true GITHUB_REF=refs/heads/main reject_hygiene '实发仅允许' --publish
  export GITHUB_ACTIONS=true GITHUB_SHA=commit GITHUB_EVENT_NAME=workflow_dispatch
  export GITHUB_REF="refs/tags/v$(node -p 'require("./package.json").version')"
  export GITHUB_WORKFLOW_REF="LarryE135/dsh-flash-presets/.github/workflows/release.yml@$GITHUB_REF"
  export RELEASE_TAG_OBJECT=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  NO_REVIEWER=1 reject_hygiene '部署审批人' --publish
  ALLOW_BRANCH=1 reject_hygiene '仅允许 v* 标签' --publish
  MUTABLE_TAGS=1 reject_hygiene 'freeze released tags' --publish
  FIXTURE_UNSIGNED=1 reject_hygiene '签名有效' --publish
  RELEASE_TAG_OBJECT=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa reject_hygiene '标签对象' --publish
  FIXTURE_NO_TAG=1 reject_hygiene '远端缺少版本 tag' --publish
  GITHUB_ACTIONS=true FIXTURE_DRIFT=1 reject_hygiene '已指向历史提交' --publish
  GITHUB_ACTIONS=true FIXTURE_DIRTY=1 reject_hygiene '工作树存在未提交改动' --publish
  GITHUB_ACTIONS=true FIXTURE_SHALLOW=1 hygiene --publish
  # 即便伪造 GitHub 上下文，也不能通过本地脚本实发或读取凭据。
  if (
    set --
    export SKIP_PREPUBLISH=1 DRY_RUN=0 NPM_TOKEN_FILE="$work/nonexistent"
    export ALLOW_MANUAL_PUBLISH=1
    source "$work/scripts/publish-npm.sh"
  ) >"$work/manual.log" 2>&1; then exit 1; fi
  grep -q '本地只支持 --dry-run' "$work/manual.log"
)
