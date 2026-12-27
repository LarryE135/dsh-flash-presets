#!/usr/bin/env bash
# 全量测试：遍历 test/*.mjs，逐个跑、逐个报告；任一失败整体失败。
# v0.5.3 起：之前只跑 smoke + features 两个，另外 9 个回归测试平时从不执行。
set -u
cd "$(dirname "$0")/.." || exit 1

# 依赖 @deepseek-ai/dsh-llm（peer）。优先用现成的 node_modules，否则用 Node 建符号链接（Windows 用 NTFS junction，免拷贝 80MB 且秒级清理）。
LINKED=""
LOG_DIR="$(mktemp -d)" || exit 1
cleanup() {
  [ -n "$LOG_DIR" ] && rm -rf "$LOG_DIR"
  if [ "$LINKED" = "link" ]; then
    node -e 'require("node:fs").unlinkSync("node_modules")' 2>/dev/null || rm -f node_modules
  elif [ "$LINKED" = "copy" ]; then
    rm -rf node_modules
  fi
}
trap cleanup EXIT

# 显式指定宿主时，已有依赖目录或 junction 不能悄悄覆盖本次选定的版本。
if [ -n "${DSH_NODE_MODULES:-}" ] && [ -e node_modules ]; then
  node -e '
    const { realpathSync } = require("node:fs");
    const actual = realpathSync("node_modules");
    const expected = realpathSync(process.argv[1]);
    if (require("node:path").relative(actual, expected)) {
      console.error("插件 node_modules 指向 " + actual + "，与 DSH_NODE_MODULES 指定的 " + expected + " 不一致");
      process.exit(2);
    }
  ' "$DSH_NODE_MODULES" || exit 2
fi

if [ ! -e node_modules ] && [ ! -L node_modules ]; then
  for cand in "${DSH_NODE_MODULES:-}" "$(npm root -g 2>/dev/null)/@deepseek-ai/dsh/node_modules" /usr/lib/node_modules/@deepseek-ai/dsh/node_modules; do
    if [ -n "$cand" ] && [ -d "$cand" ]; then
      if node -e 'const fs=require("node:fs");fs.symlinkSync(process.argv[1],"node_modules",process.platform==="win32"?"junction":"dir")' "$cand" 2>/dev/null; then
        LINKED="link"
        break
      elif ln -sfn "$cand" node_modules 2>/dev/null; then
        # MSYS2 在无 symlink 权限时会把 ln -s 静默降级为深拷贝目录，须按 [ -L ] 区分清理方式
        if [ -L node_modules ]; then LINKED="link"; else LINKED="copy"; fi
        break
      elif cp -R "$cand" node_modules 2>/dev/null; then
        LINKED="copy"
        break
      fi
    fi
  done
fi
if [ ! -e node_modules ]; then
  echo "找不到 @deepseek-ai/dsh 的 node_modules：先 npm i -g @deepseek-ai/dsh，或用 DSH_NODE_MODULES 指定路径"
  exit 2
fi

fail=0
pass=0
failed=""
for f in test/*.mjs; do
  name=$(basename "$f")
  log="$LOG_DIR/pmo-test-$name.log"
  if node "$f" >"$log" 2>&1; then
    printf "  OK   %s\n" "$name"
    pass=$((pass + 1))
  else
    printf "  FAIL %s\n" "$name"
    tail -12 "$log" | sed "s/^/       /"
    fail=$((fail + 1))
    failed="$failed $name"
  fi
done

echo "passed $pass, failed $fail"
if [ "$fail" -ne 0 ]; then
  echo "failed:$failed"
  exit 1
fi
