#!/usr/bin/env bash
# 把本仓库推到 GitHub（main + tag + release）。
#   最简单：先 `gh auth login`，再执行  bash scripts/publish.sh
#   Release 正文：RELEASE_NOTES=说明.md bash scripts/publish.sh（或把文件作第一个参数）；标题可用 RELEASE_TITLE 覆盖
#   或先改好下面的 GH_USER / REPO / VISIBILITY，或直接用环境变量覆盖它们。
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$HERE"

RUNS_JSON=""
NPM_VERIFY_DIR=""
DISCLOSURE_FILE=""
cleanup() {
  [ -n "$DISCLOSURE_FILE" ] && rm -f "$DISCLOSURE_FILE" 2>/dev/null || true
  [ -n "$RUNS_JSON" ] && rm -f "$RUNS_JSON" 2>/dev/null || true
  [ -n "$NPM_VERIFY_DIR" ] && rm -rf "$NPM_VERIFY_DIR" 2>/dev/null || true
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

GH_USER="${GH_USER:-LarryE135}"
REPO="${REPO:-dsh-flash-presets}"
VISIBILITY="${VISIBILITY:-public}"          # public | private
TAG="${TAG:-$(sed -n 's/.*当前版本：\(v[0-9][0-9A-Za-z.-]*\).*/\1/p' README.md | head -1)}"
if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "✖ 本地没有标签 $TAG —— 请先提交并打标签" >&2
  exit 1
fi
REMOTE="${REMOTE:-https://github.com/$GH_USER/$REPO.git}"
DRY_RUN="${DRY_RUN:-0}"

# ── 发布前置守卫（第五轮审计 T1-4）──────────────────────────────────────────────
# 事故形态：标签打在一个不在 main 上的提交（0.2.9 就是这样：tag → 536959e，而 main 早已往前走），
# 于是 `git push origin $TAG` 把一条孤儿提交推上去，GitHub Release 的压缩包与用户装的 main 完全不同。
# 这四条是 fail-closed 的：任一不满足就退出，不做任何推送。
echo "目标：${GH_USER}/${REPO}（${VISIBILITY}），标签 ${TAG}"

fail() { echo "✖ $1" >&2; shift; for line; do echo "  $line" >&2; done; exit 1; }

# ① 工作区必须干净：发布出去的东西必须就是仓库里的东西
[ -z "$(git status --porcelain)" ] || fail "工作区有未提交的改动（发布物必须与仓库一致）" "先 git commit 或 git stash 再跑本脚本"

# ② package.json 的版本必须与标签一致
PKG_VERSION="$(node -p 'require("./package.json").version' 2>/dev/null || echo '')"
[ "$PKG_VERSION" = "${TAG#v}" ] || fail "package.json 版本（${PKG_VERSION}）与标签（${TAG}）不一致" "改 package.json / README / CHANGELOG 后重新打标签"

# ③ 标签必须正好指在 HEAD 上（不是「祖先」）：0.2.9 就是从 tag 之后的提交发的 npm（第六轮 U2-1）。
if [ "$(git rev-parse HEAD)" != "$(git rev-parse "$TAG^{commit}")" ]; then
  fail "标签 ${TAG}（$(git rev-parse --short "$TAG^{commit}")）不是当前 HEAD（$(git rev-parse --short HEAD)）" \
    "要在新提交上发版：升版本号 + 重新打标签（git tag -s ${TAG}）；不要移动已发布的 tag" \
    "已经发过 npm 的版本，包内容不可改 —— 出问题就升版本号"
fi

# ③b 标签那次 CI 必须是绿的（0.2.9 的 tag run 是红的，npm 仍在 1 分钟后发出去了）。
# 判定：任何一个已完成的 verify.yml run 红了就拦（P2-3：不让更晚的绿 run 盖掉红 run），被并发取消的旧 run 忽略，最新已完成 run 须为绿；且解析自定义 GH_PROXY 主机/端口（兼容 flash-sh / IPv6 / disabled）。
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

if command -v gh >/dev/null 2>&1; then
  RUNS_JSON="$(mktemp)"
  if gh_ run list -R "$GH_USER/$REPO" --workflow verify.yml --commit "$(git rev-parse "$TAG^{commit}")" --limit 100 --json conclusion,status,event,createdAt,databaseId >"$RUNS_JSON" 2>/dev/null; then
    CI_RC=0
    CI_MSG="$(node scripts/check-release-ci.mjs --limit 100 < "$RUNS_JSON" 2>&1)" || CI_RC=$?
    rm -f "$RUNS_JSON"; RUNS_JSON=""
    case "$CI_RC" in
      0) echo "标签提交的 CI（verify.yml）：${CI_MSG} 个 run 已通过全平台检查，无失败/进行中" ;;
      5) fail "标签提交的 verify.yml CI 有失败/超时的 run（${CI_MSG}）" "等 main 的 CI 绿了再打标签；偶发的红 run 在 Actions 里 Re-run 变绿（后来别的 run 绿了也不算数）。红灯下发版正是 0.2.9 犯过的错" ;;
      3|6)
        if [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
          echo "⚠ 标签提交上找不到已通过的 verify.yml run（${CI_MSG}），已按 ALLOW_UNKNOWN_CI=1 跳过"
        else
          fail "标签提交上找不到任何已通过的 verify.yml CI run（${CI_MSG}，无法证明它是绿的）" \
            "等这个 tag 的 verify.yml 跑完再发；确要跳过：ALLOW_UNKNOWN_CI=1 bash scripts/publish.sh"
        fi ;;
      4)
        if [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
          echo "⚠ 标签提交的 verify.yml CI 还有未完成的 run（${CI_MSG}），已按 ALLOW_UNKNOWN_CI=1 跳过"
        else
          fail "标签提交的 verify.yml CI 还有未完成的 run（${CI_MSG}，现在发版等于赌它绿）" \
            "等跑完再发；确要跳过：ALLOW_UNKNOWN_CI=1 bash scripts/publish.sh"
        fi ;;
      *) fail "verify.yml CI 数据无效或不完整（${CI_MSG}）" "请核对 gh 返回的完整 run 列表后重试" ;;
    esac
  else
    if [ -s "$RUNS_JSON" ]; then
      rm -f "$RUNS_JSON"; RUNS_JSON=""
      fail "gh 查询失败且返回了部分 CI 数据" "请重试并核对完整 run 列表"
    fi
    rm -f "$RUNS_JSON"; RUNS_JSON=""
    if [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
      echo "⚠ 查询标签提交的 verify.yml CI 失败，已按 ALLOW_UNKNOWN_CI=1 跳过"
    else
      fail "查询标签提交的 verify.yml CI 状态失败（gh run list 出错）" \
        "确认 gh 已登录、代理可用后重试；确要跳过：ALLOW_UNKNOWN_CI=1 bash scripts/publish.sh"
    fi
  fi
elif [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
  echo "⚠ 没装 gh，无法核对标签 CI，已按 ALLOW_UNKNOWN_CI=1 跳过"
else
  fail "没装 gh，无法核对标签提交的 CI 是否绿" \
    "装 gh 并登录（gh auth login）后重试；确要跳过：ALLOW_UNKNOWN_CI=1 bash scripts/publish.sh"
fi


# ④ 远端 main 祖先核对（第六轮 P1-C13：移至 DRY_RUN 与 git push tag 之前，保证 dry-run 完整演练所有阻断闸）
git remote get-url origin >/dev/null 2>&1 || git remote add origin "$REMOTE" 2>/dev/null || true
if git remote get-url origin >/dev/null 2>&1; then
  git fetch -q origin main 2>/dev/null || fail "取不到远端 main（git fetch origin main 失败）" "检查网络 / 凭据后重试；核对不了就不发"
  git rev-parse -q --verify origin/main >/dev/null 2>&1 || fail "fetch 后仍找不到 origin/main 引用" "检查 remote 配置后重试"
  # 已发布的标签可能落后于 main，核实远端标签和 npm 后才能补建 Release。
  AHEAD="$(git rev-list --count origin/main..HEAD)" || fail "无法核实 HEAD 与 origin/main 的关系"
  if [ "${AHEAD:-0}" != "0" ]; then
    fail "本地有 $AHEAD 个提交不在 origin/main 上（main 受分支保护，直推会被拒）" \
      "改走 PR：git switch -c <branch> && git push -u origin <branch>，等四个必过检查绿了再合进 main，然后重跑本脚本"
  fi
  git merge-base --is-ancestor "$(git rev-parse "$TAG^{commit}")" origin/main || \
    fail "标签 ${TAG}（$(git rev-parse --short "$TAG^{commit}")）指向的提交不在远端 main 上" \
      "先经 PR 合进 main，再在 main 的那个提交上打 tag；不要发孤儿提交"
fi

# 硬规则：远端已有的同名 tag 不得移动。
# 第二轮审计 N1-1：v0.2.6 一晚被移过 5 次，同一个版本号对应了 6 个提交，按 tag 安装的用户
# 锁文件各不相同，却都叫 0.2.6。要重发请升版本号，不要 force-push 标签。
# 第三轮审计 R1-1：原来的 ALLOW_TAG_MOVE 逃生阀没有任何约束力（脚本的 push 不带 -f，开了阀也推不上去），
# 真正能拦住移动的是 GitHub 的 tag 规则集。这里改成 fail-closed：查不到远端就拒绝执行。
if ! remote_tags="$(git ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}" 2>/dev/null)"; then
  echo "✖ 无法查询远端标签 ${TAG}（网络或权限问题）—— 查不到就不敢发，避免覆盖已发布的版本。" >&2
  exit 1
fi
main_sha="$(git rev-parse origin/main)" || fail "无法读取 origin/main"
head_sha="$(git rev-parse HEAD)" || fail "无法读取 HEAD"
if [ "$main_sha" != "$head_sha" ]; then
  [ -n "$remote_tags" ] && [ "${ALLOW_MISSING_NPM:-0}" != 1 ] || \
    fail "远端 main 已前进，补建 Release 需要已有远端标签及 npm 上线复核"
fi
if [ -n "$remote_tags" ]; then
  # 签名 tag 先经 release.yml 发布到 npm，publish.sh 随后建 Release。
  # 所以「远端已有同名 tag」本身不是错误 —— 只有它指向别的提交（想移动已发布的版本）才是。
  remote_commit="$(printf '%s\n' "$remote_tags" | awk '/\^\{\}$/{print $1; found=1} END{if(!found) exit 1}' 2>/dev/null || printf '%s\n' "$remote_tags" | awk 'NR==1{print $1}')"
  local_commit="$(git rev-parse "$TAG^{commit}" 2>/dev/null || true)"
  if [ -n "$local_commit" ] && [ "$remote_commit" = "$local_commit" ]; then
    echo "✓ 远端标签 $TAG 已存在且指向本地同一提交，继续建 Release。"
  else
    echo "✖ 远端标签 $TAG 指向别的提交（$remote_commit ≠ ${local_commit}）—— 已发布的版本号不得复用。" >&2
    echo "  升版本号（package.json / README / CHANGELOG）后重新打标签再跑。" >&2
    exit 1
  fi
fi

# ⑤ npm 必须先发（第六轮 P1-C13：移至 DRY_RUN 与 git push tag 之前，避免先推 tag 后因 npm 未上线失败）
# 判定一律走 node scripts/verify-published.mjs（内部用 npm view）：直连 registry 会命中边缘缓存，别自写探测。
if [ "${ALLOW_MISSING_NPM:-0}" != "1" ]; then
  command -v node >/dev/null 2>&1 || fail "找不到 node，无法复核 npm 上是否已生效" "装 node 后重跑；确实只发 git 请设 ALLOW_MISSING_NPM=1"
  VERIFY_PUB_ARGS=(--version "$PKG_VERSION" --timeout 30 --quiet)
  if [ "$main_sha" != "$head_sha" ]; then VERIFY_PUB_ARGS+=(--historical); fi
  [ -n "${NPM_DIST_TAG:-}" ] && VERIFY_PUB_ARGS+=(--tag "$NPM_DIST_TAG")
  if ! node scripts/verify-published.mjs "${VERIFY_PUB_ARGS[@]}"; then
    fail "npm 版本 ${PKG_VERSION} 的上线状态或来源复核未通过，请勿重复发布" \
      "确认标签上的 release.yml 已成功发布，且 gitHead 和来源证明有效" \
      "确实只发 git、不发 npm：ALLOW_MISSING_NPM=1 bash scripts/publish.sh"
  fi
  echo "npm 侧已确认 ${PKG_VERSION} 生效"
fi

echo "前置守卫通过（版本 ${PKG_VERSION}，标签在 origin/main 与 HEAD 上，远端标签未被移动）"
if [ -n "${RELEASE_NOTES:-${1:-}}" ] && [ ! -s "${RELEASE_NOTES:-${1:-}}" ]; then
  fail "Release 说明文件不存在或为空：${RELEASE_NOTES:-${1:-}}" "推送前就检查，免得 tag 推上去了 Release 却建不出来"
fi
if [ "$DRY_RUN" = "1" ]; then echo "DRY_RUN=1：全部前置守卫通过（含 CI / origin/main / 远端标签 / npm 检查），不推送、不建 Release。"; exit 0; fi

if command -v gh >/dev/null 2>&1 && gh_ auth status >/dev/null 2>&1; then
  gh_ repo view "$GH_USER/$REPO" >/dev/null 2>&1 || \
    gh_ repo create "$GH_USER/$REPO" --"$VISIBILITY" --description "DSH agent presets tuned for token efficiency (v3.5 / v3.5 balance)"
  # 不再 `git push -u origin main`（main 受分支保护，只经 PR 合入；上面已核对 tag 在 origin/main 上）。
  mkdir -p dist
  # 打 tag 而不是 HEAD：HEAD 与 tag 不一致时附件就对不上（第三轮审计 R1-1 之⑤）。
  # 每次重打：复用 dist/ 里的旧附件会让 Release 内容与 tag 悄悄不一致（第六轮审计 U3-7）。
  git archive --format=zip -o "dist/dsh-flash-presets-$TAG.zip" "$TAG"
  TGZ="dist/dsh-flash-presets-$PKG_VERSION.tgz"
  npm pack --ignore-scripts --pack-destination dist >/dev/null
  [ -s "$TGZ" ] || fail "npm pack 未产出 $TGZ"
  # 默认发版顺序（先 npm 后 GitHub Release）下，回验待上传 .tgz 与已上线 npm tarball 逐文件一致
  if [ "${ALLOW_MISSING_NPM:-0}" != "1" ] && [ "${ALLOW_RELEASE_DIFF:-0}" != "1" ]; then
    NPM_TARBALL_URL="$(npm view "dsh-flash-presets@$PKG_VERSION" dist.tarball --prefer-online --registry=https://registry.npmjs.org/ 2>/dev/null | tr -d '\r\n' || true)"
    [ -n "$NPM_TARBALL_URL" ] || fail "无法获取 npm 上 dsh-flash-presets@${PKG_VERSION} 的 tarball 下载地址" "确要跳过请设 ALLOW_RELEASE_DIFF=1"
    NPM_VERIFY_DIR="$(mktemp -d "${TMPDIR:-/tmp}/dsh-gh-parity.XXXXXX")"
    if node scripts/tar-parity.mjs --download "$NPM_TARBALL_URL" "$NPM_VERIFY_DIR/npm.tgz"; then
      PARITY_ARGS=()
      case "${OSTYPE:-}:$(uname -s 2>/dev/null || true):${OS:-}" in
        *msys*|*cygwin*|*MSYS*|*MINGW*|*CYGWIN*|*Windows_NT*) PARITY_ARGS=(--no-exec-check) ;;
      esac
      PARITY_OUT="$(node scripts/tar-parity.mjs ${PARITY_ARGS[@]+"${PARITY_ARGS[@]}"} "$NPM_VERIFY_DIR/npm.tgz" "$TGZ" 2>&1)" || {
        fail "本地打包 $TGZ 与 npm 已上架 tarball 不一致：${PARITY_OUT}" "确保 GitHub Release 与 npm 产物一致，或设 ALLOW_RELEASE_DIFF=1 跳过"
      }
      cp "$NPM_VERIFY_DIR/npm.tgz" "$TGZ"  # 保留 registry 中原始 tarball 的权限和摘要
      rm -rf "$NPM_VERIFY_DIR"; NPM_VERIFY_DIR=""
      echo "✓ 待上传 $TGZ 与 npm 已上架 tarball 逐文件一致（${PARITY_OUT} 个文件）"
    else
      fail "下载 npm tarball 失败（${NPM_TARBALL_URL}）" "检查网络后重试，或设 ALLOW_RELEASE_DIFF=1 跳过"
    fi
  fi
  node scripts/release-checksums.mjs dist || fail "生成发布附件校验清单失败"
  git push origin "$TAG"
  # Release 正文：RELEASE_NOTES=<文件> 或第一个参数给出说明文件（建议写 pnpm 24 小时冷却、行为变化、已知遗留）；
  # 不给时退回固定一句。标题可用 RELEASE_TITLE 覆盖（默认就是 tag 名）；预发布 tag 自动带 --prerelease。
  NOTES_FILE="${RELEASE_NOTES:-${1:-}}"
  TITLE="${RELEASE_TITLE:-$TAG}"
  PRE_ARGS=()
  case "$TAG" in
    *-*) PRE_ARGS=(--prerelease) ;;
  esac
  overrides=""
  for flag in ALLOW_MISSING_NPM ALLOW_UNKNOWN_CI ALLOW_RELEASE_DIFF; do
    if [ "${!flag:-0}" = 1 ]; then overrides="$overrides $flag=1"; fi
  done
  if [ -n "$overrides" ]; then
    DISCLOSURE_FILE="$(mktemp)"
    if [ -n "$NOTES_FILE" ]; then cat "$NOTES_FILE" > "$DISCLOSURE_FILE"; fi
    printf '\n\n> 本次 GitHub Release 启用了以下发布例外%s。\n' "$overrides" >> "$DISCLOSURE_FILE"
    NOTES_FILE="$DISCLOSURE_FILE"
  fi
  if [ -n "$NOTES_FILE" ]; then
    [ -s "$NOTES_FILE" ] || fail "Release 说明文件不存在或为空：$NOTES_FILE" "RELEASE_NOTES=<非空的 markdown 文件> bash scripts/publish.sh"
    gh_ release create "$TAG" "dist/dsh-flash-presets-$TAG.zip" "$TGZ" dist/SHA256SUMS.txt -R "$GH_USER/$REPO" --verify-tag --title "$TITLE" --notes-file "$NOTES_FILE" ${PRE_ARGS[@]+"${PRE_ARGS[@]}"}
  else
    echo "⚠ 没给 RELEASE_NOTES，Release 正文只写「见 README 版本历史」；发版后可在网页上补"
    gh_ release create "$TAG" "dist/dsh-flash-presets-$TAG.zip" "$TGZ" dist/SHA256SUMS.txt -R "$GH_USER/$REPO" --verify-tag --title "$TITLE" --notes "见 README 版本历史" ${PRE_ARGS[@]+"${PRE_ARGS[@]}"}
  fi
  echo "完成：https://github.com/$GH_USER/$REPO"
else
  cat >&2 <<MSG
✖ 没有可用的 GitHub 凭据（未安装 gh 或未登录），Release 未创建。二选一：

A) 网页创建仓库后推送（无需装东西）
   1. 打开 https://github.com/new?name=$REPO （不要勾选 README/LICENSE）
   2. 然后在仓库目录执行：
        git push -u origin main
        git push origin $TAG
     用户名填 ${GH_USER}，密码填 Personal Access Token（Settings → Developer settings → Fine-grained tokens，需 Contents: Read and write）

B) 装上 GitHub CLI 后重跑本脚本（可自动建仓库 + 发布 Release）
       bash scripts/publish.sh
MSG
  exit 1
fi
