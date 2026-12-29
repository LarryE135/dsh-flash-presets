#!/usr/bin/env bash
# 同一临时 profile 顺序启动。每种配置独立出报告，避免误读上一次的结果。
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${T:?}" "${RUNNER_OS:?}"
export DSH_HOME="$T/home-card"
patch="$DSH_HOME/profiles/web/cordis.patch.yml"
mode=${1:?需要启动模式}

case "$mode" in
  default|extended)
    dsh plugin --profile web add ./tools/probe/host-boot
    mode=default ;;
  enabled)
    printf -- "- id: fl-bash\n  config:\n    enabled: true\n    approval: 'off'\n" > "$patch"
    if [ "$RUNNER_OS" = Windows ]; then mode=registered; else mode=skipped; fi ;;
  off)
    printf -- "- id: fl-bash\n  config:\n    enabled: false\n" > "$patch" ;;
  env-off)
    printf '[]\n' > "$patch"
    export DSH_FL_BASH=0 ;;
  *) echo "未知启动模式 $mode" >&2; exit 2 ;;
esac

report="$T/probe-$mode.json"
log="$T/boot-$mode.log"
rm -f -- "$report"
rc=0
DSH_HOST_PROBE_OUT="$report" timeout 150 dsh --profile web --port 0 --no-open < /dev/null > "$log" 2>&1 || rc=$?
echo "宿主模式 ${mode}，退出码 $rc"
grep -E '^\[(flash-presets|fl-bash|plan-mode-ui|preset-alias|composition-check|tool-concurrency)\]' "$log" | head -20 || true
if [ "$rc" -ne 0 ]; then
  tail -30 "$log" || true
  # 旧版扩展巡检允许宿主写完报告后非零退出。常规矩阵必须正常退出。
  if [ "$1" != extended ] || [ ! -s "$report" ]; then exit "$rc"; fi
fi
node tools/probe/host-boot-check.mjs "$report" --fl-bash "$mode"
