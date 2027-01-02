#!/usr/bin/env bash
# A/B 跑批：逐题交错；先校验全部题面和两臂实际生效的提示正文（允许规则数相同）。
#   bash scripts/ab-run.sh --treat path/to/variant.patch.yml --out /tmp/ab --reps 2
#   --route 可选（自定义模型路由）；SCORE_CMD 可选（{deliverables} 占位）。
#   --out 须为新目录或空目录。模型退出码记录在 runs.jsonl，批次自身出错则非零退出。
set -uo pipefail
set -f
unset CDPATH
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

TASKS="O01 O02 O03 O04 O05 O06 O07 O08"
REPS=2
BASE="presets/flash-lean-ptc-v3-5.patch.yml"
TREAT=""
OUT=""
ROUTE=""
PROFILE="headless"
BENCH="benchmarks/office/base-v1"
DSH_BIN="${DSH_BIN:-dsh}"
SCORE_CMD="${SCORE_CMD:-}"
# 每一臂都会 cd 到答题目录，带相对路径的本地 CLI 也必须与预检用同一份。
case "$DSH_BIN" in
  /*|[A-Za-z]:/*) ;;
  */*) DSH_BIN="$PWD/$DSH_BIN" ;;
esac

need_val() {
  if [ "$1" -lt 2 ] || [ -z "${3:-}" ]; then
    echo "✖ 参数 $2 缺少值" >&2
    exit 2
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --tasks)   need_val $# "$1" "${2:-}"; TASKS="${2//,/ }"; shift 2 ;;
    --reps)    need_val $# "$1" "${2:-}"; REPS="$2"; shift 2 ;;
    --base)    need_val $# "$1" "${2:-}"; BASE="$2"; shift 2 ;;
    --treat)   need_val $# "$1" "${2:-}"; TREAT="$2"; shift 2 ;;
    --out)     need_val $# "$1" "${2:-}"; OUT="$2"; shift 2 ;;
    --route)   need_val $# "$1" "${2:-}"; ROUTE="$2"; shift 2 ;;
    --profile) need_val $# "$1" "${2:-}"; PROFILE="$2"; shift 2 ;;
    --bench)   need_val $# "$1" "${2:-}"; BENCH="$2"; shift 2 ;;
    -h|--help) sed -n '2,/^set -uo/p' "$0" | sed '$d'; exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

case "$REPS" in
  ''|*[!0-9]*|0) echo "✖ --reps 须为正整数：$REPS" >&2; exit 2 ;;
esac

[ -n "$TREAT" ] || { echo "必须给 --treat <候选 patch>" >&2; exit 2; }
# 只按空白分词，禁用文件名展开。后续预检、派发和验账使用同一份任务列表。
set -- $TASKS
AUTO_OUT=0
if [ -z "$OUT" ]; then
  OUT="$(mktemp -d)" || exit 1
  AUTO_OUT=1
else
  mkdir -p -- "$OUT" || exit 1
fi
# 转为绝对路径，防止后续子 shell `cd "$dir"` 后相对路径失效
OUT="$(cd -- "$OUT" && pwd -P)" || exit 1
CLAIMED=0
cleanup_preflight() {
  if [ "$CLAIMED" = 1 ]; then
    rm -f "$OUT/overlays/base.overlay.yml" "$OUT/overlays/treat.overlay.yml"
    rmdir "$OUT/overlays"
  fi
  if [ "$AUTO_OUT" = 1 ]; then rmdir "$OUT"; fi
}
trap cleanup_preflight EXIT
node scripts/ab-batch.mjs prepare "$OUT" "$REPS" "$BENCH" "$@" || exit 1
CLAIMED=1
if [ -n "$ROUTE" ]; then
  ROUTE="$(node -e "console.log(require('node:path').resolve(process.argv[1]))" -- "$ROUTE")" || exit 1
fi

node scripts/ab-overlay.mjs --from "$BASE"  --out "$OUT/overlays/base.overlay.yml"  || exit 1
node scripts/ab-overlay.mjs --from "$TREAT" --out "$OUT/overlays/treat.overlay.yml" || exit 1

if cmp -s "$OUT/overlays/base.overlay.yml" "$OUT/overlays/treat.overlay.yml"; then
  echo "✖ base 与 treat 生成的 overlay 逐字节相同，两臂等价，中止" >&2
  exit 1
fi

check_arm() {
  local arm="$1"; shift
  local args=(--profile "$PROFILE")
  [ -n "$ROUTE" ] && args+=(--patch "$ROUTE")
  args+=(--patch "$OUT/overlays/$arm.overlay.yml" --dump-config)
  # pipefail 保证转储写出一部分甚至完整 YAML 后报错也会中止。
  "$DSH_BIN" "${args[@]}" 2>/dev/null |
    node scripts/ab-canary.mjs "$OUT/overlays/$arm.overlay.yml" "$@"
}

nb=$(check_arm base) || { echo "✖ base 臂配置转储或校验失败" >&2; exit 1; }
nt=$(check_arm treat "$OUT/overlays/base.overlay.yml") || { echo "✖ treat 臂配置转储或校验失败" >&2; exit 1; }
echo "金丝雀：base 规则 ${nb} 条，treat 规则 ${nt} 条"

# 派发后即使出错，也保留已经产生的账本和答卷，包括自动分配的目录。
trap - EXIT
echo "实验目录：$OUT"
mkdir "$OUT/runs" || exit 1
(set -C; : > "$OUT/runs.jsonl") || exit 1

run_with_timeout() {
  local secs="$1"; shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$secs" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$secs" "$@"
  else
    node -e '
      const { spawnSync } = require("node:child_process");
      const ms = Number(process.argv[1]) * 1000;
      const cmd = process.argv[2];
      const args = process.argv.slice(3);
      const r = spawnSync(cmd, args, { stdio: "inherit", timeout: ms });
      if (r.error && r.error.code === "ETIMEDOUT") process.exit(124);
      process.exit(r.status === null ? 1 : r.status);
    ' "$secs" "$@"
  fi
}

root="$(pwd)" || exit 1
for ((rep=1; rep<=10#$REPS; rep++)); do
  for task in "$@"; do
    for arm in base treat; do
      dir="$OUT/runs/$arm/$task/r$rep"
      mkdir -p "$OUT/runs/$arm/$task" && mkdir "$dir" || exit 1
      cp -R -- "$BENCH/$task/." "$dir/" || exit 1
      (
        cd "$dir" || exit 9
        if [ ! -f "任务说明.md" ] || [ ! -r "任务说明.md" ]; then
          echo "✖ 题目目录缺少可读的 任务说明.md：$BENCH/$task" >&2
          exit 1
        fi
        task_prompt="$(cat "任务说明.md")" || exit 1
        [[ "$task_prompt" =~ [^[:space:]] ]] || exit 1
        args=(--profile "$PROFILE")
        [ -n "$ROUTE" ] && args+=(--patch "$ROUTE")
        args+=(--patch "$OUT/overlays/$arm.overlay.yml" --json)
        start=$(date +%s) || exit 1
        {
          DSH_PERMISSION_MODE=danger-full-access run_with_timeout 2400 "$DSH_BIN" "${args[@]}" "$task_prompt"
          rc=$?
        } > events.jsonl 2> stderr.txt || exit 1
        end=$(date +%s) || exit 1
        secs=$((end - start))
        usage="$(node "$root/scripts/ab-usage.mjs" events.jsonl)" || exit 1
        score=""
        score_failed=0
        if [ -n "$SCORE_CMD" ] && [ -d deliverables ]; then
          # 通过环境变量传入路径与任务名并双引号保护，避免路径含空格拆词或注入
          # 开头双引号保留到原命令里的闭引号，兼容 "{deliverables}/文件"。
          cmd="${SCORE_CMD//\"\{deliverables\}/\"\$AB_DELIVERABLES}"
          cmd="${cmd//\'\{deliverables\}\'/\"\$AB_DELIVERABLES\"}"
          cmd="${cmd//\{deliverables\}/\"\$AB_DELIVERABLES\"}"
          cmd="${cmd//\"\{task\}/\"\$AB_TASK}"
          cmd="${cmd//\'\{task\}\'/\"\$AB_TASK\"}"
          cmd="${cmd//\{task\}/\"\$AB_TASK\"}"
          score="$(AB_DELIVERABLES="$dir/deliverables" AB_TASK="$task" bash -c "$cmd" 2>/dev/null | tail -1)" \
            || { score=""; score_failed=1; }
        fi
        node "$root/scripts/ab-batch.mjs" record "$OUT" "$arm" "$task" "$rep" "$rc" "$secs" "$usage" "$score" || exit 1
        if [ "$score_failed" = 1 ]; then echo "✖ SCORE_CMD 执行失败" >&2; exit 1; fi
      ) || { echo "✖ 批次中止：arm=$arm task=$task rep=$rep" >&2; exit 1; }
    done
  done
done

node scripts/ab-batch.mjs verify "$OUT" "$REPS" "$@" || exit 1
echo "结果：$OUT/runs.jsonl"
