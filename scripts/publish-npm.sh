#!/usr/bin/env bash
# 发布 npm，并在发布后复核 registry 是否真的生效。
# 为什么单独成脚本：npm 报成功不等于上线（2026-11-12 实测 0.3.1 就卡在这里），
# 而 scripts/publish.sh 只管 git（main + tag + Release），两条路必须串起来走。
#
# 本机凭据隔离：
#   - 设置 NPM_TOKEN 或 NPM_TOKEN_FILE（指向 0600 密钥文件）时，脚本写入仅本次有效的
#     0600 临时 userconfig（trap EXIT 自动删除），不改写 ~/.npmrc，也不回显密钥。
#   - 支持 --dry-run（或 DRY_RUN=1）跑完全部前置守卫与 npm publish --dry-run。
set -euo pipefail
# 先移出导出环境，连 dirname / mktemp 也不应收到令牌。
set +x
set +a
unset TOKEN_VAL
TOKEN_VAL="${NPM_TOKEN:-}"
unset NPM_TOKEN
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$HERE"

fail() { echo "✖ $1" >&2; shift; for l; do echo "  $l" >&2; done; exit 1; }

usage() {
  cat <<'EOF'
用法：bash scripts/publish-npm.sh [--dry-run] [--help]

环境变量：
  NPM_TOKEN           一次性 npm Granular Access Token（需开启 Bypass 2FA）；写入 0600 临时 userconfig，不改 ~/.npmrc
  NPM_TOKEN_FILE      存放上述 token 的只读文件路径（优先级高于 NPM_TOKEN）
  NPM_DIST_TAG        显式指定 dist-tag（默认：预发布走 next，正式版走 latest）
  DRY_RUN=1           同 --dry-run：执行全部守卫与 npm publish --dry-run，不实际上传
  ALLOW_MANUAL_PUBLISH=1  紧急本地实发时显式启用，仍须通过发布检查
  GH_PROXY            gh 代理地址（默认 http://127.0.0.1:10808，仅端口可达时生效）
  ALLOW_UNKNOWN_CI=1  放行无 CI 记录或运行中的 verify.yml（红 run 永不放行）
  ALLOW_RELEASE_DIFF=1 跳过 GitHub Release .tgz 查询、下载与逐文件比对（输出警告）
EOF
}

DRY_RUN="${DRY_RUN:-0}"
for arg; do
  case "$arg" in
    -h|--help) usage; exit 0 ;;
    --dry-run) DRY_RUN=1 ;;
    *) fail "未知参数：${arg}" "运行 bash scripts/publish-npm.sh --help 查看用法" ;;
  esac
done

# 最后的 npm publish --ignore-scripts 不会触发生命周期钩子。
# 在读取凭据前单独执行发布检查，SKIP_PREPUBLISH 只能跳过后续重复自测。
if [ "$DRY_RUN" != "1" ]; then
  node scripts/verify-release-hygiene.mjs --publish || fail "发布检查未通过，请优先使用 release.yml"
fi

to_native_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1"
  elif [[ "$1" == /[a-zA-Z]/* ]] && [ "${OS:-}" = "Windows_NT" ]; then
    printf '%s:/%s' "${1:1:1}" "${1:3}"
  else
    printf '%s' "$1"
  fi
}

RAW_WORK=""
RAW_NPMRC=""
TMP_NPMRC=""
cleanup() {
  [ -n "$RAW_NPMRC" ] && rm -f "$RAW_NPMRC" 2>/dev/null || true
  [ -n "$RAW_WORK" ] && rm -rf "$RAW_WORK" 2>/dev/null || true
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 129' HUP

if [ -n "${NPM_TOKEN_FILE:-}" ]; then
  [ -f "$NPM_TOKEN_FILE" ] && [ -r "$NPM_TOKEN_FILE" ] || fail "NPM_TOKEN_FILE 必须是可读的普通文件"
  TOKEN_VAL="$(cat < "$NPM_TOKEN_FILE")"
  TOKEN_VAL="${TOKEN_VAL%$'\r'}"
  [ -n "$TOKEN_VAL" ] || fail "NPM_TOKEN_FILE 为空" "请写入有效的 npm 发布令牌"
fi
unset NPM_TOKEN_FILE

if [ -n "$TOKEN_VAL" ]; then
  case "$TOKEN_VAL" in
    *[[:space:]]*) fail "NPM_TOKEN 包含空白或换行字符，已拒绝写入临时凭据" "请去除首尾空白后重试" ;;
  esac
  RAW_NPMRC="$(umask 077 && mktemp "${TMPDIR:-/tmp}/dsh-npmrc.XXXXXX")"
  TMP_NPMRC="$(to_native_path "$RAW_NPMRC")"
  chmod 600 "$RAW_NPMRC" 2>/dev/null || true
  printf 'registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=%s\n' "$TOKEN_VAL" > "$RAW_NPMRC"
fi
unset TOKEN_VAL

npm_() {
  if [ -n "$TMP_NPMRC" ]; then
    npm --userconfig "$TMP_NPMRC" --registry https://registry.npmjs.org/ "$@"
  else
    npm --registry https://registry.npmjs.org/ "$@"
  fi
}

TAG="$(sed -n 's/.*当前版本：\(v[0-9][0-9A-Za-z.-]*\).*/\1/p' README.md | head -1)"
[ -n "$TAG" ] || fail "README 里没有「当前版本：vX.Y.Z」"
VER="${TAG#v}"
PKG_VER="$(node -p 'require("./package.json").version')"

[ -z "$(git status --porcelain)" ] || fail "工作区有未提交的改动" "发布物必须与仓库一致：先 commit 或 stash"
PUB_VER="$(node -p 'require("./package.json").publishedVersion || ""')"
[ "$PKG_VER" = "$VER" ] || fail "package.json 版本（${PKG_VER}）与 README 版本（${VER}）不一致" "改完再发"
# 只改 version 不够：verify-versions 允许引用属于 {version, publishedVersion}，publishedVersion 落后时
# 一串旧版本引用会被放行 —— 0.3.1 的包就是这样教用户装 0.3.0 的（第二轮审计 P1-1）。
[ "$PUB_VER" = "$VER" ] || fail "package.json.publishedVersion（${PUB_VER}）≠ 要发的 ${VER}" "发版提交里必须同时改它"
# 分支保护后 main 只能 squash 合并：在本地分支头打的 tag 不在 main 上，
# npm 的 gitHead 会指向一个别人拉不到的提交（0.3.1 的 5d02bee 就是这么来的）。
git fetch -q origin main || fail "取不到远端 main（git fetch origin main 失败）" "检查网络 / 凭据后重试；核对不了就不发"
git merge-base --is-ancestor origin/main HEAD 2>/dev/null || fail "本地 HEAD 落后于 origin/main" \
  "先 git switch main && git pull --ff-only origin main，对齐远端 main 再发"
git merge-base --is-ancestor "$TAG^{commit}" origin/main 2>/dev/null || fail "标签 ${TAG} 指向的提交不在 origin/main 上" \
  "PR squash 合并后本地 SHA ≠ main 上的提交：先 git switch main && git reset --hard origin/main，再在 main 头打 tag"
[ "$(git rev-parse HEAD)" = "$(git rev-parse "$TAG^{commit}")" ] || fail "标签 ${TAG} 不在 HEAD 上" \
  "publish.sh 有同样的守卫：tag 必须正好指在当前提交；不要移动已发布的 tag，宁可升版本号"
if git remote get-url origin >/dev/null 2>&1; then
  REMOTE_TAG_LINES="$(git ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}" 2>/dev/null || true)"
  [ -n "$REMOTE_TAG_LINES" ] || fail "远端没有标签 ${TAG}" "npm 的 gitHead 会指向一个别人拉不到的提交：先 git push origin ${TAG}"
  REMOTE_COMMIT="$(printf '%s\n' "$REMOTE_TAG_LINES" | awk '/\^\{\}$/{print $1; found=1} END{if(!found) exit 1}' 2>/dev/null || printf '%s\n' "$REMOTE_TAG_LINES" | awk 'NR==1{print $1}')"
  LOCAL_COMMIT="$(git rev-parse "$TAG^{commit}")"
  [ "$REMOTE_COMMIT" = "$LOCAL_COMMIT" ] || fail "远端标签 ${TAG} 指向 ${REMOTE_COMMIT}，与本地 ${LOCAL_COMMIT} 不一致" "不要移动已发布的 tag，请升版本号重新打标签"
fi

# README 口径守卫（第二轮审计 P1-1；第六轮补齐 README.en.md）：npm 包页面直接显示 README，里面的「当前版本」行与安装命令
# 必须就是本次要发的版本；0.3.1 就在这里吃过亏 —— 包里的 README 还在叫用户装 0.3.0，且已发出、改不了。
README_VER="$(sed -n 's/.*当前版本：v\([0-9][0-9A-Za-z.-]*\).*/\1/p' README.md | head -1)"
[ "$README_VER" = "$VER" ] || fail "README 的「当前版本」是 ${README_VER}，与要发的 ${VER} 不一致" "先改 README 顶部再发"
for rfile in README.md README.en.md; do
  [ -f "$rfile" ] || continue
  grep -qF "dsh-flash-presets@${VER}" "$rfile" || fail "${rfile} 里没有 dsh-flash-presets@${VER} 的安装命令" "npm 页面照抄会装到别的版本"
  STALE="$(grep -oE 'dsh-flash-presets@[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?' "$rfile" | sort -u | grep -vxF "dsh-flash-presets@${VER}" || true)"
  [ -z "$STALE" ] || fail "${rfile} 里还留着旧版本安装命令：${STALE}" "只允许出现 @${VER}"
done

# 安装器与市场清单同理（第二轮审计 P1-1）：命令里的包号/tag 必须就是本次版本，
# 否则用户照抄 install.sh 的输出会装回上一个版本。
BADCMD="$(grep -hoE 'dsh-flash-presets[@#](v)?[0-9]+[.][0-9]+[.][0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?' scripts/install.sh scripts/install.ps1 marketplace/plugin.json | sort -u | grep -vxF "dsh-flash-presets@${VER}" | grep -vxF "dsh-flash-presets#v${VER}" || true)"
[ -z "$BADCMD" ] || fail "安装器/市场清单里还留着旧版本引用：${BADCMD}" "只允许 @${VER} 与 #v${VER}"

# 登录态快速前置校验：在耗时 prepublishOnly / 上传前先验证凭据有效，避免 401 白跑一轮
NPM_USER="$(npm_ whoami 2>/dev/null || true)"
if [ -n "$NPM_USER" ]; then
  if [ -n "$TMP_NPMRC" ]; then
    echo "npm 认证通过（隔离临时凭据，不修改 ~/.npmrc）：${NPM_USER}"
  else
    echo "npm 认证通过（本机凭据）：${NPM_USER}"
  fi
elif [ "$DRY_RUN" = "1" ]; then
  echo "⚠ 当前未登录 npm（--dry-run 仅作本地试打包校验）"
else
  fail "npm 身份验证失败（npm whoami 未通过）" \
    "请传入临时 NPM_TOKEN / NPM_TOKEN_FILE（Granular Access Token 且启用 Bypass 2FA），或更新本机 ~/.npmrc"
fi

DIST_TAG="${NPM_DIST_TAG:-}"
if [ -z "$DIST_TAG" ]; then
  case "$VER" in
    *-*) DIST_TAG="next" ;;
    *) DIST_TAG="latest" ;;
  esac
fi
# CI 结果和版本顺序分别核对，不能用跳过 CI 的开关放行未知版本。
PUBLISHED="$(npm_ view dsh-flash-presets versions dist-tags --json --prefer-online --fetch-retries=0)" || fail "无法读取 npm 版本与标签" "检查网络或 npm 登录状态"
printf '%s' "$PUBLISHED" | node scripts/check-publish-version.mjs "$VER" "$DIST_TAG" || fail "版本序检查未通过" "请核对 registry 版本和目标标签"

# CI 守卫（与 publish.sh 同口径：支持 GH_PROXY 代理探测，兼容 flash-sh / IPv6 / disabled，任何已完成的 verify.yml run 红了就拦）
GH_USER="${GH_USER:-LarryE135}"
REPO="${REPO:-dsh-flash-presets}"
GH_PROXY="${GH_PROXY:-http://127.0.0.1:10808}"
gh_() {
  if [ -n "$GH_PROXY" ] && [ "$GH_PROXY" != "disabled" ] && [ "$GH_PROXY" != "none" ] && [ "$GH_PROXY" != "off" ] \
    && node -e '
      const net = require("node:net");
      let u; try { u = new URL(process.argv[1]); } catch { process.exit(1); }
      if (u.protocol !== "http:" && u.protocol !== "https:") process.exit(1);
      const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      const host = u.hostname.replace(/^\[|\]$/g, "");
      if (!host || !port) process.exit(1);
      const s = net.createConnection({ host, port });
      const t = setTimeout(() => { s.destroy(); process.exit(1); }, 300);
      s.once("connect", () => { clearTimeout(t); s.destroy(); process.exit(0); });
      s.once("error", () => { clearTimeout(t); process.exit(1); });
    ' "$GH_PROXY" 2>/dev/null; then
    HTTPS_PROXY="$GH_PROXY" HTTP_PROXY="$GH_PROXY" gh "$@"
  else
    gh "$@"
  fi
}

HAS_GH_RELEASE=0
RAW_WORK="$(mktemp -d "${TMPDIR:-/tmp}/dsh-npm-verify.XXXXXX")"
TMP_WORK="$(to_native_path "$RAW_WORK")"
mkdir -p "$RAW_WORK/gh" "$RAW_WORK/local"
REL_ASSET="dsh-flash-presets-${VER}.tgz"
# npm publish <tgz> 不会执行源码目录的生命周期脚本。试发布和实发共用检查，校验进程不需要发布用的临时凭据。
if [ "${SKIP_PREPUBLISH:-0}" != "1" ]; then
  npm run prepublishOnly || fail "发版前门禁 prepublishOnly 未通过"
  [ -z "$(git status --porcelain)" ] || fail "prepublishOnly 执行后工作区变脏" "请先同步提交再发布"
fi
npm_ pack --ignore-scripts --pack-destination "$TMP_WORK/local" >/dev/null \
  || fail "本地试打包 npm pack 失败"
[ -f "$RAW_WORK/local/$REL_ASSET" ] || fail "本地试打包未产出 ${REL_ASSET}"

if command -v gh >/dev/null 2>&1; then
  if RUNS="$(gh_ run list -R "$GH_USER/$REPO" --workflow verify.yml --commit "$(git rev-parse HEAD)" --limit 100 --json status,conclusion,event,createdAt,databaseId 2>/dev/null)" && [ -n "$RUNS" ]; then
    CI_RC=0
    CI_MSG="$(printf '%s' "$RUNS" | node scripts/check-release-ci.mjs --limit 100 2>&1)" || CI_RC=$?
    case "$CI_RC" in
      0) echo "CI 侧（verify.yml）：${CI_MSG} 个全平台 run 已通过，无未完成/失败" ;;
      3|6)
        if [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
          echo "⚠ 本次提交在 verify.yml 上没有已通过的 run（${CI_MSG}），已按 ALLOW_UNKNOWN_CI=1 跳过"
        else
          fail "本次提交在 verify.yml 上找不到任何已通过的 CI run（${CI_MSG}）" "等 verify.yml 跑完变绿再发；确要跳过：ALLOW_UNKNOWN_CI=1"
        fi ;;
      4)
        if [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
          echo "⚠ verify.yml 还有未结束的 run（${CI_MSG}），已按 ALLOW_UNKNOWN_CI=1 跳过"
        else
          fail "本次提交在 verify.yml 上还有未结束的 run（${CI_MSG}）" "等 Actions 里全部跑完（含 Windows dsh-real / fl-bash-sandbox）再发"
        fi ;;
      5) fail "本次提交的 verify.yml CI 有失败的 run（${CI_MSG}）" "等 CI 全绿再发；偶发的红 run 在 Actions 里 Re-run 变绿（后来别的 run 绿了也不算数）" ;;
      *) fail "verify.yml CI 数据无效或不完整（${CI_MSG}）" "请核对 gh 返回的完整 run 列表后重试" ;;
    esac
  else
    [ -z "$RUNS" ] || fail "gh 拿不到完整的 verify.yml run 列表" "查询失败且返回了部分 CI 数据，请重试"
    [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ] || fail "gh 拿不到本次提交的 verify.yml run 列表" "先在 Actions 里确认，或 ALLOW_UNKNOWN_CI=1 自担风险跳过"
    echo "⚠ gh 没有返回 verify.yml run 列表：已按 ALLOW_UNKNOWN_CI=1 跳过"
  fi

  # 若 GitHub Release 已先发布且附带 dsh-flash-presets-${VER}.tgz，则在发 npm 前纯内存逐文件+权限位比对一致性
  if [ "${ALLOW_RELEASE_DIFF:-0}" = "1" ]; then
    echo "⚠ 已按 ALLOW_RELEASE_DIFF=1 跳过 GitHub Release 附件查询、下载和比对" >&2
  else
    REL_VIEW_RC=0
    REL_VIEW_OUT="$(gh_ release view "$TAG" -R "$GH_USER/$REPO" --json assets --jq ".assets[].name" 2>&1)" || REL_VIEW_RC=$?
    if [ "$REL_VIEW_RC" -ne 0 ]; then
      if [[ "$REL_VIEW_OUT" != *$'\n'* ]] && printf '%s\n' "${REL_VIEW_OUT%$'\r'}" | grep -qiEx 'release not found|gh: Not Found \(HTTP 404\)'; then
        : # 尚未创建 GitHub Release，正常继续
      else
        fail "查询 GitHub Release ${TAG} 失败（非 404 错误）：${REL_VIEW_OUT}" "检查网络/gh 登录状态，或设 ALLOW_RELEASE_DIFF=1 跳过比对"
      fi
    elif printf '%s\n' "$REL_VIEW_OUT" | tr -d '\r' | grep -qxF "$REL_ASSET"; then
      HAS_GH_RELEASE=1
      gh_ release download "$TAG" -R "$GH_USER/$REPO" -p "$REL_ASSET" -D "$TMP_WORK/gh" --clobber \
        || fail "无法下载 GitHub Release ${TAG} 的 ${REL_ASSET}" "检查网络后重试，或设 ALLOW_RELEASE_DIFF=1 跳过比对"
      PARITY_ARGS=()
      case "${OSTYPE:-}:$(uname -s 2>/dev/null || true):${OS:-}" in
        *msys*|*cygwin*|*MSYS*|*MINGW*|*CYGWIN*|*Windows_NT*) PARITY_ARGS=(--no-exec-check) ;;
      esac
      PARITY_OUT="$(node scripts/tar-parity.mjs ${PARITY_ARGS[@]+"${PARITY_ARGS[@]}"} "$TMP_WORK/gh/$REL_ASSET" "$TMP_WORK/local/$REL_ASSET" 2>&1)" || {
        fail "待发布包与 GitHub Release ${TAG} 附件不一致：${PARITY_OUT}" "确保 npm 与 GitHub Release 产物一致"
      }
      if [ -n "$PARITY_OUT" ] && printf '%s' "$PARITY_OUT" | grep -qE '^[0-9]+$'; then
        echo "✓ 待发布包与 GitHub Release ${TAG} 的 ${REL_ASSET} 逐文件一致（${PARITY_OUT} 个文件）"
      fi
    fi
  fi
elif [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
  [ "${ALLOW_RELEASE_DIFF:-0}" = "1" ] || fail "没装 gh，无法核对 GitHub Release 附件" "安装 gh 后重试，或显式设置 ALLOW_RELEASE_DIFF=1"
  echo "⚠ 没装 gh：已按 ALLOW_UNKNOWN_CI=1 跳过 CI 核对（发出去之前请自己在 Actions 里确认）"
else
  fail "没装 gh，无法核对本次提交的 CI 是否全绿" "装 gh（gh auth login）后重跑；或 ALLOW_UNKNOWN_CI=1 自担风险跳过（与 publish.sh 同一口径）"
fi

# 再次确认工作区干净且 HEAD === TAG 提交：publish `.` 才会让 npm 写入 gitHead，同时保证与已核验的本地 tarball 一致
[ -z "$(git status --porcelain)" ] || fail "发布前检测到工作区有未提交改动" "请保持工作区干净后再发布"
TAG_SHA="$(git rev-parse "$TAG^{commit}")"
[ "$(git rev-parse HEAD)" = "$TAG_SHA" ] || fail "发布前检测到 HEAD 已偏离标签 ${TAG}" "请切回标签提交后再发布"

if [ "$DRY_RUN" = "1" ]; then
  echo "试发布 ${PKG_VER} 到 npm（--dry-run，dist-tag=${DIST_TAG}）…"
  npm_ publish . --dry-run --ignore-scripts --access public --tag "$DIST_TAG"
  echo "✓ --dry-run 完成（未上传到 npm）"
  exit 0
fi

echo "发布 ${PKG_VER} 到 npm（dist-tag=${DIST_TAG}，工作区已与 ${REL_ASSET} 核验一致）…"
npm_ publish . --ignore-scripts --access public --tag "$DIST_TAG"
echo "复核 registry…"
node scripts/verify-published.mjs --version "$VER" --tag "$DIST_TAG" --tarball "$TMP_WORK/local/$REL_ASSET"
# gitHead 复核（发版清单 §3.4）：registry 记录的提交必须就是 tag 指向的提交（fail-closed + 最多 6 次重试）。
GOT_HEAD=""
for attempt in 1 2 3 4 5 6; do
  GOT_HEAD="$(npm_ view "dsh-flash-presets@$VER" gitHead --prefer-online --fetch-retries=0 2>/dev/null | tr -d '\r\n' || true)"
  if [ "$GOT_HEAD" = "$TAG_SHA" ]; then
    break
  fi
  [ "$attempt" -lt 6 ] && sleep 5
done
if [ "$GOT_HEAD" = "$TAG_SHA" ]; then
  echo "gitHead 复核：${GOT_HEAD} = ${TAG}"
else
  fail "npm 上 ${VER} 的 gitHead（${GOT_HEAD:-缺失}）≠ ${TAG}（${TAG_SHA}）" "包已经发出，改不了：记进 Release 说明，下个版本从 tag 提交发"
fi
echo
if [ "$HAS_GH_RELEASE" = "1" ]; then
  echo "完成：GitHub Release ${TAG} 与 npm ${VER}（dist-tag=${DIST_TAG}）均已上线并通过一致性核验。"
else
  echo "完成。若尚未建 GitHub Release，可继续执行："
  echo "  RELEASE_NOTES=<说明.md> bash scripts/publish.sh     # 核对 tag 在 origin/main 上 + 推 tag + 建 GitHub Release"
fi
