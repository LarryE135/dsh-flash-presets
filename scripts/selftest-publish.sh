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
touch "$work/scripts/install.sh" "$work/scripts/install.ps1" "$work/marketplace/plugin.json"
cp "$work/package.json" "$work/package/"
export COPYFILE_DISABLE=1
tar -czf - -C "$work" package > "$work/fixture.tgz"
asset=dsh-flash-presets-1.2.3.tgz
green='[{"status":"completed","event":"push","conclusion":"success"}]'
runs="$green"
unset NPM_TOKEN NPM_TOKEN_FILE ALLOW_RELEASE_DIFF ALLOW_UNKNOWN_CI NPM_DIST_TAG TAG RELEASE_NOTES SKIP_PREPUBLISH
export GH_PROXY=disabled TMPDIR="$work/temp dir"

git() {
  case "$1" in
    rev-parse) echo stub ;;
    ls-remote) printf 'stub\trefs/tags/v1.2.3\n' ;;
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
    export ALLOW_MISSING_NPM=1 DRY_RUN=0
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
mkdir -p "$work/dist"
echo stale > "$work/dist/previous-release.zip"
exercise pass
test "$(cat "$work/steps")" = $'push\nrelease'
node -e '
  const fs = require("node:fs"), crypto = require("node:crypto");
  const dir = process.argv[1] + "/";
  const expected = ["dsh-flash-presets-v1.2.3.zip", "dsh-flash-presets-1.2.3.tgz"].map(file =>
    crypto.createHash("sha256").update(fs.readFileSync(dir + file)).digest("hex") + "  " + file + "\n"
  ).join("");
  require("node:assert/strict").equal(fs.readFileSync(dir + "SHA256SUMS.txt", "utf8"), expected);
' "$work/dist"
printf '{"workflow_runs":[{"status":"completed","event":"workflow_dispatch","conclusion":"success"}]}' |
  node scripts/check-release-ci.mjs | grep -qx 1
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

# 模拟官方 registry 先返回新版本、再刷新 dist-tag。
cat > "$work/registry.cjs" <<'EOF'
const cp = require('node:child_process');
let polls = 0;
cp.execFileSync = (file, args) => {
  const cmd = Array.isArray(args) ? args.join(' ') : file;
  if (!cmd.includes('--registry=https://registry.npmjs.org/')) throw Error('registry');
  if (cmd.includes('dist-tags.latest') && ++polls === 1) return '"1.0.0"';
  if (cmd.includes('dist.tarball')) return '"https://registry.npmjs.org/dsh-flash-presets/-/fixture.tgz"';
  return '"1.2.3"';
};
globalThis.fetch = async (url, opts) => {
  if (url !== "https://registry.npmjs.org/dsh-flash-presets/-/fixture.tgz" || opts.redirect !== "error")
    throw Error("unexpected tarball request");
  return new Response(require("node:fs").readFileSync(require("node:path").join(__dirname, "fixture.tgz")));
};
require('node:module').syncBuiltinESMExports();
process.on('exit', () => { if (polls !== 2) process.exitCode = 1; });
EOF
verify_fixture() {
  node -r "$work/registry.cjs" scripts/verify-published.mjs --version 1.2.3 --tag latest --timeout 3 --tarball "$1"
}
verify_fixture "$work/fixture.tgz" > "$work/registry.log"
grep -q '逐文件一致' "$work/registry.log"
if verify_fixture "$work/dist/$asset" > "$work/registry.log" 2>&1; then
  echo "unexpected registry parity success with a different local package" >&2; exit 1
fi
grep -q 'extra-local:package/extra' "$work/registry.log"
test -z "$(ls -A "$TMPDIR")"

# 发布态检查直接调用 git / gh。隔离子进程，覆盖轻量与附注标签、浅克隆以及本地试打包。
cat > "$work/hygiene.cjs" <<'EOF'
const cp = require("node:child_process");
cp.execFileSync = (file, args) => {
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
    return "tag-object\t" + tag + "\ncommit\t" + tag + "^{}";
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
  npm_command=publish reject_hygiene 'ALLOW_MANUAL_PUBLISH'
  npm_config_dry_run=true reject_hygiene 'ALLOW_MANUAL_PUBLISH' --publish
  ALLOW_MANUAL_PUBLISH=1 FIXTURE_NO_TAG=1 reject_hygiene '远端缺少版本 tag' --publish
  GITHUB_ACTIONS=true FIXTURE_DRIFT=1 reject_hygiene '已指向历史提交' --publish
  GITHUB_ACTIONS=true FIXTURE_DIRTY=1 reject_hygiene '工作树存在未提交改动' --publish
  GITHUB_ACTIONS=true FIXTURE_SHALLOW=1 hygiene --publish
  # 本地脚本必须先执行发布检查。即使请求跳过自测，也不能读凭据或走到 npm。
  if (
    set --
    export SKIP_PREPUBLISH=1 DRY_RUN=0 NPM_TOKEN_FILE="$work/nonexistent"
    node() { [ "$*" = "scripts/verify-release-hygiene.mjs --publish" ] && echo checked; return 1; }
    source "$work/scripts/publish-npm.sh"
  ) >"$work/manual.log" 2>&1; then exit 1; fi
  grep -qx 'checked' "$work/manual.log"
  grep -q '发布检查未通过' "$work/manual.log"
)
