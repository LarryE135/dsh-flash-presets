#!/usr/bin/env bash
# 只读巡检。使用当前检出中的校验器，归档版本由 npm latest 决定。不要执行下载包中的脚本。
set -euo pipefail
cd "$(dirname "$0")/.."
pkg=dsh-flash-presets
registry=https://registry.npmjs.org/
view() { npm view "$@" --registry="$registry" --prefer-online --fetch-retries=1; }
version="$(view "$pkg@latest" version)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || exit 1
tag="v$version"
commit="$(git rev-parse --verify "refs/tags/$tag^{commit}")"
git merge-base --is-ancestor "$commit" HEAD
[ "$(view "$pkg@$version" gitHead)" = "$commit" ] || { echo "npm gitHead 与 $tag 不符" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/tag" "$tmp/build"
for asset in "$pkg-$tag.zip" "$pkg-$version.tgz" SHA256SUMS.txt; do
  curl --proto '=https' -fsSL --retry 2 --max-time 90 -o "$tmp/$asset" \
    "https://github.com/LarryE135/$pkg/releases/download/$tag/$asset"
done
node scripts/release-checksums.mjs "$tmp" --check "$version"
git archive --format=zip -o "$tmp/local.zip" "$commit"
# ZIP 时间戳和压缩器可能随平台不同，逐条比较归档内的路径、权限与正文。
python3 - "$tmp/local.zip" "$tmp/$pkg-$tag.zip" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as local, zipfile.ZipFile(sys.argv[2]) as remote:
    if sorted(local.namelist()) != sorted(remote.namelist()):
        raise SystemExit("Release ZIP paths differ from tag")
    for entry in local.infolist():
        other = remote.getinfo(entry.filename)
        if (entry.file_size != other.file_size or entry.external_attr != other.external_attr
                or local.read(entry) != remote.read(other)):
            raise SystemExit("Release ZIP differs from tag: " + entry.filename)
PY
git archive --format=tar "$commit" | tar -xf - -C "$tmp/tag"
(cd "$tmp/tag" && npm pack --ignore-scripts --silent --pack-destination "$tmp/build")
file="$pkg-$version.tgz"
node scripts/tar-parity.mjs "$tmp/$file" "$tmp/build/$file"
if [ "$version" = "0.4.5" ] && [ "$commit" = "2625df0de367cb652a7be929d7a511a4d831fca4" ]; then
  # 仅记录已公开的历史基线。发布入口的 verify-published.mjs 始终严格要求来源证明。
  node scripts/tar-parity.mjs --download "$(view "$pkg@$version" dist.tarball)" "$tmp/npm.tgz"
  node scripts/tar-parity.mjs "$tmp/npm.tgz" "$tmp/build/$file"
  echo "::warning::0.4.5 为手工发布，缺少 provenance，历史巡检仅核对提交与文件"
else
  node scripts/verify-published.mjs --version "$version" --tag latest --tarball "$tmp/build/$file"
fi
[ "$(view "$pkg@latest" version)" = "$version" ] || { echo "巡检期间 latest 已改变" >&2; exit 1; }
echo "✓ $pkg@$version 的 npm、GitHub 附件与 $tag 文件一致"
