#!/usr/bin/env bash
# 用本次提交生成的 npm 包走真实插件卡安装。相对路径可避开 Windows 盘符解析差异。
set -euo pipefail
cd "$(dirname "$0")/../.."
export DSH_HOME="${T:?}/home-card"
mkdir -p "$T/pkg"
tgz=$(npm pack --silent --ignore-scripts --pack-destination "$T/pkg")
(cd "$T/pkg" && dsh plugin --profile web add "./$tgz")
dsh --profile web --dump-config > "$T/dump-card.yml"
node scripts/verify-runtime.mjs "$T/dump-card.yml"
node tools/probe/alias-vs-config.mjs "$T/dump-card.yml"
node scripts/doctor.mjs --profile web --all
