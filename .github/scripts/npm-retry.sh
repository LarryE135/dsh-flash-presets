#!/usr/bin/env bash
# CI 用：带重试、每次单独限时地跑一条 npm 命令（只给 .github/workflows/verify.yml 用，不随包发布）。
# 用法：bash .github/scripts/npm-retry.sh <npm 参数...>
#   NPM_RETRY_ATTEMPTS  尝试次数（默认 3）
#   NPM_RETRY_TIMEOUT   每次的上限秒数（默认 210；平时 Linux 约 30–60s、Windows 约 90–120s）
#   NPM_RETRY_SLEEP     失败后的基础等待秒数（默认 5，第 n 次失败后等 n*该值）
# 背景：npm 偶发卡死在拉包上（push run 47148629299 的 ubuntu、#69 的 Windows 各超时过一次 5 分钟），
# 整步超时会直接判红；这里把一次卡死缩成一次重试。任一次成功即 exit 0，全部失败 exit 1（不吞失败）。
# Windows（Git Bash）上直接用 node 跑 npm-cli.js，这样 timeout 杀的是 node.exe 本身，而不是 npm 的 sh 包装。
set -u

attempts="${NPM_RETRY_ATTEMPTS:-3}"
per="${NPM_RETRY_TIMEOUT:-210}"
pause="${NPM_RETRY_SLEEP:-5}"

node_dir="$(dirname "$(command -v node)")"
npm_cmd=(npm)
for cli in "$node_dir/node_modules/npm/bin/npm-cli.js" "$node_dir/../lib/node_modules/npm/bin/npm-cli.js"; do
  if [ -f "$cli" ]; then npm_cmd=(node "$cli"); break; fi
done

# 网络层的重试与超时（npm 自己的，作用于单个请求；外层循环兜住整体卡死）
export npm_config_fetch_retries="${npm_config_fetch_retries:-5}"
export npm_config_fetch_retry_mintimeout="${npm_config_fetch_retry_mintimeout:-10000}"
export npm_config_fetch_retry_maxtimeout="${npm_config_fetch_retry_maxtimeout:-60000}"
export npm_config_fetch_timeout="${npm_config_fetch_timeout:-120000}"
export npm_config_audit=false
export npm_config_fund=false
export npm_config_update_notifier=false

i=1
while [ "$i" -le "$attempts" ]; do
  start=$(date +%s)
  echo "::group::npm $* （第 ${i}/${attempts} 次，上限 ${per}s）"
  timeout --kill-after=20 "$per" "${npm_cmd[@]}" "$@"
  rc=$?
  echo "::endgroup::"
  echo "npm 第 ${i} 次：退出码 ${rc}，耗时 $(( $(date +%s) - start ))s"
  if [ "$rc" -eq 0 ]; then
    exit 0
  fi
  if [ "$i" -lt "$attempts" ]; then
    [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ] && echo "::warning::npm $* 第 ${i} 次超时（${per}s），重试"
    [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ] || echo "::warning::npm $* 第 ${i} 次失败（退出码 ${rc}），重试"
    sleep $(( pause * i ))
  fi
  i=$(( i + 1 ))
done
echo "::error::npm $* 连续 ${attempts} 次失败"
exit 1
