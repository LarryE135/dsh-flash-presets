#!/usr/bin/env bash
# 发布 npm，并在发布后复核 registry 是否真的生效。
# 为什么单独成脚本：npm 报成功不等于上线（2026-11-12 实测 0.3.1 就卡在这里），
# 而 scripts/publish.sh 只管 git（main + tag + Release），两条路必须串起来走。
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$HERE"

TAG="$(sed -n 's/.*当前版本：\(v[0-9][0-9A-Za-z.-]*\).*/\1/p' README.md | head -1)"
[ -n "$TAG" ] || { echo "✖ README 里没有「当前版本：vX.Y.Z」" >&2; exit 1; }
VER="${TAG#v}"
PKG_VER="$(node -p 'require("./package.json").version')"

fail() { echo "✖ $1" >&2; shift; for l in "$@"; do echo "  $l" >&2; done; exit 1; }

[ -z "$(git status --porcelain)" ] || fail "工作区有未提交的改动" "发布物必须与仓库一致：先 commit 或 stash"
PUB_VER="$(node -p 'require("./package.json").publishedVersion || ""')"
[ "$PKG_VER" = "$VER" ] || fail "package.json 版本（${PKG_VER}）与 README 版本（${VER}）不一致" "改完再发"
# 只改 version 不够：verify-versions 允许引用属于 {version, publishedVersion}，publishedVersion 落后时
# 一串旧版本引用会被放行 —— 0.3.1 的包就是这样教用户装 0.3.0 的（第二轮审计 P1-1）。
[ "$PUB_VER" = "$VER" ] || fail "package.json.publishedVersion（${PUB_VER}）≠ 要发的 $VER" "发版提交里必须同时改它"
# 分支保护后 main 只能 squash 合并：在本地分支头打的 tag 不在 main 上，
# npm 的 gitHead 会指向一个别人拉不到的提交（0.3.1 的 5d02bee 就是这么来的）。
git fetch -q origin main || fail "取不到远端 main（git fetch origin main 失败）" "检查网络 / 凭据后重试；核对不了就不发"
git merge-base --is-ancestor origin/main HEAD 2>/dev/null || fail "本地 HEAD 落后于 origin/main" \
  "先 git switch main && git pull --ff-only origin main，对齐远端 main 再发"
git merge-base --is-ancestor "$TAG^{commit}" origin/main 2>/dev/null || fail "标签 ${TAG} 指向的提交不在 origin/main 上" \
  "PR squash 合并后本地 SHA ≠ main 上的提交：先 git switch main && git reset --hard origin/main，再在 main 头打 tag"
[ "$(git rev-parse HEAD)" = "$(git rev-parse "$TAG^{commit}")" ] || fail "标签 $TAG 不在 HEAD 上" \
  "publish.sh 有同样的守卫：tag 必须正好指在当前提交；不要移动已发布的 tag，宁可升版本号"
if git remote get-url origin >/dev/null 2>&1; then
  REMOTE_TAG_LINES="$(git ls-remote --tags origin "refs/tags/$TAG" "refs/tags/$TAG^{}" 2>/dev/null || true)"
  [ -n "$REMOTE_TAG_LINES" ] || fail "远端没有标签 $TAG" "npm 的 gitHead 会指向一个别人拉不到的提交：先 git push origin $TAG"
  REMOTE_COMMIT="$(printf '%s\n' "$REMOTE_TAG_LINES" | awk '/\^\{\}$/{print $1; found=1} END{if(!found) exit 1}' 2>/dev/null || printf '%s\n' "$REMOTE_TAG_LINES" | awk 'NR==1{print $1}')"
  LOCAL_COMMIT="$(git rev-parse "$TAG^{commit}")"
  [ "$REMOTE_COMMIT" = "$LOCAL_COMMIT" ] || fail "远端标签 $TAG 指向 ${REMOTE_COMMIT}，与本地 ${LOCAL_COMMIT} 不一致" "不要移动已发布的 tag，请升版本号重新打标签"
fi

# README 口径守卫（第二轮审计 P1-1；第六轮补齐 README.en.md）：npm 包页面直接显示 README，里面的「当前版本」行与安装命令
# 必须就是本次要发的版本；0.3.1 就在这里吃过亏 —— 包里的 README 还在叫用户装 0.3.0，且已发出、改不了。
README_VER="$(sed -n 's/.*当前版本：v\([0-9][0-9.]*\).*/\1/p' README.md | head -1)"
[ "$README_VER" = "$VER" ] || fail "README 的「当前版本」是 ${README_VER}，与要发的 ${VER} 不一致" "先改 README 顶部再发"
for rfile in README.md README.en.md; do
  [ -f "$rfile" ] || continue
  grep -qF "dsh-flash-presets@${VER}" "$rfile" || fail "${rfile} 里没有 dsh-flash-presets@${VER} 的安装命令" "npm 页面照抄会装到别的版本"
  STALE="$(grep -oE 'dsh-flash-presets@[0-9]+\.[0-9]+\.[0-9]+' "$rfile" | sort -u | grep -v "@${VER}" || true)"
  [ -z "$STALE" ] || fail "${rfile} 里还留着旧版本安装命令：${STALE}" "只允许出现 @${VER}"
done

# 安装器与市场清单同理（第二轮审计 P1-1）：命令里的包号/tag 必须就是本次版本，
# 否则用户照抄 install.sh 的输出会装回上一个版本。
BADCMD="$(grep -hoE 'dsh-flash-presets[@#](v)?[0-9]+[.][0-9]+[.][0-9]+' scripts/install.sh scripts/install.ps1 marketplace/plugin.json | sort -u | grep -vE "^dsh-flash-presets[@#](v)?$VER$" || true)"
[ -z "$BADCMD" ] || fail "安装器/市场清单里还留着旧版本引用：$BADCMD" "只允许 @$VER 与 #v$VER"

# 版本序（第三轮全量审计 P2-2）：0.3.3 → 0.3.2 的倒挂当时只能靠临时 dist-tag 绕过，脚本自己
# 发现不了。现在发之前直接问 registry：VER 必须严格大于已发布的最大版本，且不在已发布列表里。
# 注意：npm view 的第一个参数是包名。0.3.4 审计 P1：这里曾写成 "$PKG_VER"（查的是名叫 0.3.4 的包），
# E404 + set -e 让脚本在 npm publish 之前静默退出。
PUBLISHED="$(npm view dsh-flash-presets versions --json 2>/dev/null || true)"
if [ -z "$PUBLISHED" ]; then
  [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ] || fail "npm view 拿不到 $PKG_VER 的已发布版本列表" "先确认网络/npm 登录，或 ALLOW_UNKNOWN_CI=1 自担风险跳过"
  echo "⚠ 拿不到已发布版本列表：已按 ALLOW_UNKNOWN_CI=1 跳过版本序检查"
else
  node -e '
const raw = JSON.parse(process.argv[1] || "[]");
const list = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
const ver = process.argv[2];
const parts = (v) => v.split(/[.+-]/).slice(0, 3).map((x) => Number(x));
const cmp = (a, b) => { const pa = parts(a); const pb = parts(b); for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d !== 0) return d; } return 0; };
const stable = list.filter((v) => /^[0-9]+[.][0-9]+[.][0-9]+$/.test(v));
if (list.includes(ver)) { console.error("  ✖ " + ver + " 已经发布过：换一个更高的版本号（不能重发同一个版本）"); process.exit(3); }
const max = stable.slice().sort(cmp).pop();
if (max !== undefined && cmp(ver, max) <= 0) { console.error("  ✖ 要发的 " + ver + " 不高于 registry 上的最大版本 " + max + "：倒挂发不上去，还会让用户停在缺修复的版本上"); process.exit(4); }
console.log("  registry 最大已发布版本：" + (max === undefined ? "（无）" : max) + "，本次 " + ver + " 更高");
' "$PUBLISHED" "$VER" || fail "版本序检查未通过" "新版本号必须严格大于 registry 上的最大版本，且不能重复发布"
fi

# CI 守卫（与 publish.sh 同口径：支持 GH_PROXY 代理探测，任何已完成的 verify.yml run 红了就拦、最新已完成 run 须为绿）
GH_PROXY="${GH_PROXY:-http://127.0.0.1:10808}"
gh_() {
  local _hp="${GH_PROXY#*://}"
  _hp="${_hp%%/*}"
  _hp="${_hp##*@}"
  local _h="${_hp%:*}"
  local _p="${_hp##*:}"
  if [ -n "$_h" ] && [ -n "$_p" ] && [ "$_h" != "$_p" ] && (exec 3<>"/dev/tcp/$_h/$_p") 2>/dev/null; then
    HTTPS_PROXY="$GH_PROXY" HTTP_PROXY="$GH_PROXY" gh "$@"
  else
    gh "$@"
  fi
}

if command -v gh >/dev/null 2>&1; then
  RUNS="$(gh_ run list --workflow verify.yml --commit "$(git rev-parse HEAD)" --limit 30 --json status,conclusion,event,name,createdAt,databaseId 2>/dev/null || true)"
  if [ -n "$RUNS" ]; then
    CI_RC=0
    CI_MSG="$(node -e '
const runs = JSON.parse(process.argv[1]);
if (!Array.isArray(runs)) { console.error("invalid-json"); process.exit(2); }
if (runs.length === 0) { console.error("empty"); process.exit(3); }
const pending = runs.filter((r) => r.status !== "completed");
if (pending.length > 0) { console.error("pending:" + [...new Set(pending.map((r) => r.status))].join(",")); process.exit(4); }
const sorted = runs.slice().sort((a, b) => {
  const ta = Date.parse(a.createdAt || "") || 0;
  const tb = Date.parse(b.createdAt || "") || 0;
  if (tb !== ta) return tb - ta;
  return (Number(b.databaseId) || 0) - (Number(a.databaseId) || 0);
});
// [P2-3] 任何一个已完成的 run 红了（失败 / 超时 / 起不来）都拦：不能让后来一次更绿（覆盖面可能更小）的 run 盖掉它。
// 红 run 是偶发的，就在 Actions 里对那个 run 点 Re-run（重跑会更新同一个 run 的结论），绿了再发。被并发取消的 run 照旧忽略。
const red = sorted.find((r) => ["failure", "timed_out", "startup_failure", "action_required", "stale"].includes(r.conclusion));
if (red) { console.error("bad:" + red.conclusion + " (run " + red.databaseId + ", " + (red.event || "?") + ")"); process.exit(5); }
const decisive = sorted.find((r) => !["skipped", "neutral", "cancelled"].includes(r.conclusion));
if (!decisive) { console.error("no-success"); process.exit(6); }
if (decisive.conclusion !== "success") { console.error("bad:" + (decisive.conclusion || "null")); process.exit(5); }
const ok = sorted.filter((r) => r.conclusion === "success");
console.log(ok.length);
' "$RUNS" 2>&1)" || CI_RC=$?
    case "$CI_RC" in
      0) echo "CI 侧（verify.yml）：${CI_MSG} 个 run 已通过，无未完成/失败" ;;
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
          fail "本次提交在 verify.yml 上还有未结束的 run（${CI_MSG}）" "等 Actions 里全部跑完（含 windows-cli）再发"
        fi ;;
      5) fail "本次提交的 verify.yml CI 有失败/取消的 run（${CI_MSG}）" "等 CI 全绿再发；偶发的红 run 在 Actions 里 Re-run 变绿（后来别的 run 绿了也不算数）" ;;
      *)
        if [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
          echo "⚠ 无法解析 verify.yml run 列表（${CI_MSG}），已按 ALLOW_UNKNOWN_CI=1 跳过"
        else
          fail "无法解析 verify.yml run 列表（${CI_MSG}）" "先在 Actions 里确认，或 ALLOW_UNKNOWN_CI=1 自担风险跳过"
        fi ;;
    esac
  else
    [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ] || fail "gh 拿不到本次提交的 verify.yml run 列表" "先在 Actions 里确认，或 ALLOW_UNKNOWN_CI=1 自担风险跳过"
    echo "⚠ gh 没有返回 verify.yml run 列表：已按 ALLOW_UNKNOWN_CI=1 跳过"
  fi
elif [ "${ALLOW_UNKNOWN_CI:-0}" = "1" ]; then
  echo "⚠ 没装 gh：已按 ALLOW_UNKNOWN_CI=1 跳过 CI 核对（发出去之前请自己在 Actions 里确认）"
else
  fail "没装 gh，无法核对本次提交的 CI 是否全绿" "装 gh（gh auth login）后重跑；或 ALLOW_UNKNOWN_CI=1 自担风险跳过（与 publish.sh 同一口径）"
fi

echo "发布 $PKG_VER 到 npm…"
npm publish
echo "复核 registry…"
node scripts/verify-published.mjs --version "$VER"
# gitHead 复核（发版清单 §3.4）：registry 记录的提交必须就是 tag 指向的提交。
WANT_HEAD="$(git rev-parse "$TAG^{commit}")"
GOT_HEAD="$(npm view "dsh-flash-presets@$VER" gitHead 2>/dev/null || true)"
if [ "$GOT_HEAD" = "$WANT_HEAD" ]; then
  echo "gitHead 复核：$GOT_HEAD = $TAG"
elif [ -z "$GOT_HEAD" ]; then
  echo "⚠ 暂时查不到 dsh-flash-presets@$VER 的 gitHead（registry 缓存）：稍后手动 npm view dsh-flash-presets@$VER gitHead，应为 $WANT_HEAD"
else
  fail "npm 上 $VER 的 gitHead（${GOT_HEAD}）≠ ${TAG}（${WANT_HEAD}）" "包已经发出，改不了：记进 Release 说明，下个版本从 tag 提交发"
fi
echo
echo "完成。下一步（顺序要紧，npm 已在才发 Release）："
echo "  RELEASE_NOTES=<说明.md> bash scripts/publish.sh     # 核对 tag 在 origin/main 上 + 推 tag + 建 GitHub Release"
