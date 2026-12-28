#!/usr/bin/env bash
# 两个平台使用同一版真实沙箱。单独安装到临时目录，避免混用 Linux 宿主的依赖。
set -euo pipefail
cd "$(dirname "$0")/../.."
bin=${1:?需要 flash-sh 路径}
version=${SANDBOX_DSH_VERSION:?需要沙箱版本}
: "${RUNNER_TEMP:?需要 runner 临时目录}"
root="${RUNNER_TEMP//\\//}/fl-bash-sandbox"

"$bin" --version
bash .github/scripts/npm-retry.sh install --prefix "$root" --prefer-offline --ignore-scripts --no-audit --no-fund \
  "@deepseek-ai/dsh-sandbox-local@$version" "@deepseek-ai/dsh-shell-env@$version" '@deepseek-ai/cordis@~4.2.1'

export DSH_HOST_NM="$root/node_modules" FLASH_SH_TEST_BIN="$bin"
export SANDBOX_REQUIRE=1 SANDBOX_REPORT="$root/sandbox-real.json"
trap 'if [ -s "$SANDBOX_REPORT" ]; then cat "$SANDBOX_REPORT"; fi' EXIT
node plugins/flash-sh/test/sandbox-real.mjs
