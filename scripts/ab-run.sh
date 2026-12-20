#!/usr/bin/env bash
# A/B 跑批：同一批题、两臂、逐题交错（减少环境漂移）；开跑前先做金丝雀确认两臂规则数不同。
#   bash scripts/ab-run.sh --treat path/to/variant.patch.yml --out /tmp/ab --reps 2
#   --route 可选（自定义模型路由）；SCORE_CMD 可选（{deliverables} 占位）。
set -uo pipefail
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
AUTO_OUT=0
if [ -z "$OUT" ]; then
  OUT="$(mktemp -d)"
  AUTO_OUT=1
fi
AB_FINISHED=0
cleanup_auto_out() {
  if [ "$AUTO_OUT" = "1" ] && [ "$AB_FINISHED" = "0" ] && [ -n "$OUT" ]; then
    rm -rf "$OUT"
  fi
}
trap cleanup_auto_out EXIT
mkdir -p "$OUT/overlays" "$OUT/runs"
# 转为绝对路径，防止后续子 shell `cd "$dir"` 后相对路径失效
OUT="$(cd "$OUT" && pwd)"
if [ -n "$ROUTE" ]; then
  ROUTE="$(node -e "console.log(require('node:path').resolve(process.argv[1]))" "$ROUTE")"
fi
: > "$OUT/runs.jsonl"

node scripts/ab-overlay.mjs --from "$BASE"  --out "$OUT/overlays/base.overlay.yml"  || exit 1
node scripts/ab-overlay.mjs --from "$TREAT" --out "$OUT/overlays/treat.overlay.yml" || exit 1

if cmp -s "$OUT/overlays/base.overlay.yml" "$OUT/overlays/treat.overlay.yml"; then
  echo "✖ base 与 treat 生成的 overlay 逐字节相同，两臂等价，中止" >&2
  exit 1
fi

dump_arm() {
  local arm="$1"
  local args=(--profile "$PROFILE")
  [ -n "$ROUTE" ] && args+=(--patch "$ROUTE")
  args+=(--patch "$OUT/overlays/$arm.overlay.yml" --dump-config)
  "$DSH_BIN" "${args[@]}" 2>/dev/null
}

nb=$(dump_arm base  | grep -cE '^[[:space:]]+[0-9]+\. ' || true)
nt=$(dump_arm treat | grep -cE '^[[:space:]]+[0-9]+\. ' || true)
echo "金丝雀：base 规则 ${nb} 条，treat 规则 ${nt} 条"
if [ "${nb:-0}" -lt 1 ]; then echo "✖ base 臂没有注入规则，中止" >&2; exit 1; fi
if [ "${nt:-0}" -lt 1 ]; then
  echo "✖ treat 臂没有注入规则，中止" >&2; exit 1
fi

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

for rep in $(seq 1 "$REPS"); do
  for task in $TASKS; do
    for arm in base treat; do
      dir="$OUT/runs/$arm/$task/r$rep"
      rm -rf "$dir"; mkdir -p "$dir"
      cp -r "$BENCH/$task/." "$dir/" 2>/dev/null || { echo "✖ 找不到题目 $BENCH/$task" >&2; exit 1; }
      root="$(pwd)"
      (
        cd "$dir" || exit 9
        if [ ! -r "任务说明.md" ]; then
          echo "✖ 题目目录缺少可读的 任务说明.md：$BENCH/$task" >&2
          exit 1
        fi
        task_prompt="$(cat "任务说明.md")"
        args=(--profile "$PROFILE")
        [ -n "$ROUTE" ] && args+=(--patch "$ROUTE")
        args+=(--patch "$OUT/overlays/$arm.overlay.yml" --json)
        start=$(date +%s)
        DSH_PERMISSION_MODE=danger-full-access run_with_timeout 2400 "$DSH_BIN" "${args[@]}" "$task_prompt" \
          > events.jsonl 2> stderr.txt
        rc=$?
        secs=$(( $(date +%s) - start ))
        read -r tok turns fin <<< "$(node "$root/scripts/ab-usage.mjs" events.jsonl)"
        score=""
        if [ -n "$SCORE_CMD" ] && [ -d deliverables ]; then
          # 通过环境变量传入路径与任务名并双引号保护，避免路径含空格拆词或注入
          cmd="${SCORE_CMD//\"\{deliverables\}\"/\"\$AB_DELIVERABLES\"}"
          cmd="${cmd//\'\{deliverables\}\'/\"\$AB_DELIVERABLES\"}"
          cmd="${cmd//\{deliverables\}/\"\$AB_DELIVERABLES\"}"
          cmd="${cmd//\"\{task\}\"/\"\$AB_TASK\"}"
          cmd="${cmd//\'\{task\}\'/\"\$AB_TASK\"}"
          cmd="${cmd//\{task\}/\"\$AB_TASK\"}"
          score="$(AB_DELIVERABLES="$dir/deliverables" AB_TASK="$task" bash -c "$cmd" 2>/dev/null | tail -1)"
        fi
        node -e '
          const [arm, task, rep, rc, secs, tok, turns, fin, score] = process.argv.slice(1);
          const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
          console.log(JSON.stringify({ arm, task, rep: num(rep), exit: num(rc), seconds: num(secs), tokens: num(tok), turns: num(turns), final: fin, score }));
        ' "$arm" "$task" "$rep" "$rc" "$secs" "$tok" "$turns" "$fin" "$score" >> "$OUT/runs.jsonl"
        echo "arm=$arm task=$task rep=$rep exit=$rc ${secs}s tok=$tok turns=$turns score=$score"
      )
    done
  done
done

AB_FINISHED=1
echo "结果：$OUT/runs.jsonl"
