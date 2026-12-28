#!/usr/bin/env bash
# 真实宿主矩阵共用。Windows 路径转为正斜杠，避免 Git Bash 和 pnpm 的 file: 路径混用分隔符。
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RUNNER_TEMP:?}" "${DSH_VERSION:?}" "${PNPM_VERSION:?}"
T="${RUNNER_TEMP//\\//}"

install_pnpm() {
  bash .github/scripts/npm-retry.sh i -g --prefer-offline "pnpm@$PNPM_VERSION"
}

install_dsh() {
  bash .github/scripts/npm-retry.sh i --prefix "$T/dsh-host" --prefer-offline --no-audit --no-fund "@deepseek-ai/dsh@$DSH_VERSION"
}

if [[ "$RUNNER_OS" == Windows ]]; then
  # 全局 pnpm 和独立前缀的 DSH 可以同时安装。隔离同毫秒启动时重名的 npm 调试日志，
  # 等两边都结束后再输出 pnpm 日志，避免 Actions 分组交错。
  npm_config_logs_dir="$T/pnpm-logs" install_pnpm > "$T/install-pnpm.log" 2>&1 &
  pnpm_pid=$!
  status=0
  install_dsh || status=$?
  wait "$pnpm_pid" || status=$?
  cat "$T/install-pnpm.log"
  if (( status != 0 )); then exit "$status"; fi
else
  install_pnpm
  install_dsh
fi

bash .github/scripts/npm-retry.sh install --no-save --silent --ignore-scripts --prefer-offline js-yaml@4.1.0
echo "T=$T" >> "$GITHUB_ENV"
echo "DSH_NM=$T/dsh-host/node_modules" >> "$GITHUB_ENV"
echo "$T/dsh-host/node_modules/.bin" >> "$GITHUB_PATH"
