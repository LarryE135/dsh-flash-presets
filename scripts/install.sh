#!/usr/bin/env bash
# Install the Flash 精简 presets into a DSH home.
#
# DSH 0.1.7-rc.1 changed how presets are declared: the old per-preset directory
# ($DSH_HOME/.agent-presets/<id>/) is no longer read; a preset is now a plugin row
# (`@deepseek-ai/dsh-agent-preset`) inserted into a profile's user patch layer.
# This script writes a managed block (standalone preset flash-lean-ptc-v3-5) into the profile patch file.
# 0.2.6 removed the pre-0.1.7 directory layout: --legacy now exits 3.
#
#   bash scripts/install.sh                        # profile "web" (autodetect)
#   bash scripts/install.sh --profile desktop      # another profile
#   bash scripts/install.sh --with-runtime         # 额外写入 profile 级 PTC 常驻运行时
#   bash scripts/install.sh --all-presets          # 与默认等价（写入独立纯 YAML 预设 v3.5），保留以兼容
#   bash scripts/install.sh --uninstall            # remove the managed block（含运行时覆盖）
#   bash scripts/install.sh --force                # 即使该 profile 已用插件卡装了本包也照装（默认 exit 4 拒绝）
#   DSH_HOME=/tmp/dsh bash scripts/install.sh       # custom DSH home
#
# Safe to run repeatedly: the managed block is replaced in place and the patch
# file is backed up as cordis.patch.yml.bak-<timestamp> before every write.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# P3-10：set -u 下 HOME 与 DSH_HOME 均未设时不能报 unbound variable
if [ -n "${DSH_HOME:-}" ]; then
  DSH_DIR="$DSH_HOME"
elif [ -n "${HOME:-}" ]; then
  DSH_DIR="$HOME/.dsh"
else
  DSH_DIR=""
fi
PROFILE="web"
MODE="auto"
ACTION="install"
STAMP="$(date +%Y%m%d-%H%M%S)"
# 默认写入独立纯 YAML 预设 v3.5（脚本安装自动切回原生 PTC；v3.5 balance 与自适应混合运行时仅走插件卡安装；旧 v3 / balance / v3-lite 升级时自动保留 order:99 兼容行）。
PRESETS=(flash-lean-ptc-v3-5)
FORCE=0
# --with-runtime（旧名 --with-plan-mode，保留为别名）：额外往 profile 补丁层追加
# ptc-runtime: persistent-in-memory。这是 profile 级覆盖，对该 profile 的所有预设生效，
# --uninstall 会一并撤掉。计划模式组件不在脚本路径里，它只随插件管理器安装。
WITH_RUNTIME=0

while [ $# -gt 0 ]; do
  case "$1" in
    --profile)   [ -n "${2:-}" ] || { echo "--profile 需要参数" >&2; exit 2; }
                 PROFILE="$2"; shift 2 ;;
    --legacy)    MODE="legacy"; shift ;;
    --modern)    MODE="modern"; shift ;;
    --force) FORCE=1; shift ;;   # 与插件卡叠加也照装（默认拒绝：会重复注册同一个预设）
    --all-presets) PRESETS=(flash-lean-ptc-v3-5); shift ;;  # 保留开关只为兼容旧脚本
    --with-runtime|--with-plan-mode) WITH_RUNTIME=1; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    -h|--help)   sed -n '2,/^set -euo/p' "$0" | sed '$d'; exit 0 ;;
    *) echo "未知参数: $1（用 --help 看用法）" >&2; exit 2 ;;
  esac
done

# profile 只能是单层目录名：挡掉 "a/b"、".."、前导 "."、":" 之类，避免把补丁写到预期目录之外
case "$PROFILE" in
  ""|.|..|.*|*/*|*\\*|*:*)
    echo "✖ 非法 profile 名称：${PROFILE}（只接受单层目录名，如 web / desktop / headless）" >&2
    exit 2 ;;
esac

if [ -z "$DSH_DIR" ]; then
  echo "✖ 无法确定 DSH 主目录（DSH_HOME 与 HOME 均未设置），请用 DSH_HOME=<路径> 指定。" >&2
  exit 2
fi

# Git Bash 的 HOME 与 Windows Node 的 USERPROFILE 可能不同。所有子进程沿用本次解析结果。
export DSH_HOME="$DSH_DIR"
PATCH="$DSH_DIR/profiles/$PROFILE/cordis.patch.yml"
LEGACY_DIR="$DSH_DIR/.agent-presets"

# ── 选机制 ────────────────────────────────────────────────────────────────────
if [ "$MODE" = "auto" ]; then
  if [ -e "$PATCH" ]; then
    MODE="modern"
  elif [ -e "$LEGACY_DIR" ]; then
    MODE="legacy"
    echo "未发现 ${PATCH}，但存在 $LEGACY_DIR → 按旧版（DSH < 0.1.7）目录式安装。"
  else
    echo "找不到 ${PATCH}（也没有 ${LEGACY_DIR}）。" >&2
    echo "请确认 DSH_HOME 是否正确（当前：${DSH_DIR}），或用 --profile 指定 profile 名。" >&2
    exit 1
  fi
fi

# ── 补丁改写（交给跨平台助手，Windows 安装器共用同一实现）──────────────────
require_node() {
  if ! command -v node >/dev/null 2>&1; then
    echo "✖ 需要 Node（DSH 本身就依赖它）来改写补丁文件。" >&2
    exit 1
  fi
}
merge_patch() {
  require_node
  node "$HERE/scripts/merge-presets.mjs" --installer --patch "$PATCH" --only "$(IFS=,; echo "${PRESETS[*]}")" "$@"
}

# 这个 profile 是不是已经用插件卡（dsh plugin add）装了本包？装了的话脚本再写托管块 = 同一个预设注册两次。
bundle_installed() {
  _pkg="$DSH_DIR/profiles/$PROFILE/package.json"
  [ -f "$_pkg" ] || return 1
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const fs=require("fs");try{const raw=fs.readFileSync(process.argv[1],"utf8").replace(/^\uFEFF/,"");const p=JSON.parse(raw);const b=p&&p.dsh&&p.dsh.profile&&p.dsh.profile.bundles;process.exit(Array.isArray(b)&&b.indexOf("dsh-flash-presets")>=0?0:1)}catch(e){process.exit(1)}' "$_pkg"
}

# ── 四个动作 ──────────────────────────────────────────────────────────────────
install_modern() {
  [ -f "$PATCH" ] || { echo "缺少 $PATCH" >&2; exit 1; }
  # 第五轮审计 T3-6：以前只提示"都装不会报错"，实际结果是同一个预设出现两次（预设列表里重复、
  # 选哪个都可能撞到不同的规则）。现在默认拒绝，--force 才继续。
  if [ "$FORCE" != "1" ] && bundle_installed; then
    echo "✖ 这个 profile 已经用插件卡装了本包（profiles/$PROFILE/package.json 的 dsh.profile.bundles）。" >&2
    echo "  再跑脚本会把同一个预设注册两次。二选一：" >&2
    echo "    ① 只留插件卡：什么都不用做（插件卡已经带 v3.5 / v3.5 balance 预设 + 旧 id 兼容 + 计划模式）" >&2
    echo "    ② 只留脚本安装：dsh plugin --profile $PROFILE remove dsh-flash-presets" >&2
    echo "  确实要叠加（不推荐）：bash scripts/install.sh --profile $PROFILE --force" >&2
    exit 4
  fi
  merge_patch
  echo "已写入托管块：$PATCH"
  echo
  echo "安装完成。web profile 是 live reload：无需重启，刷新 GUI 即可在预设列表看到"
  echo "「精简·混合 v3.5（lean-v3.5）」。"
  echo "  已写入：独立纯 YAML 预设 v3.5（自动切为原生 PTC；旧托管块含 v3、v3 balance 或 v3-lite 时会自动保留 order:99 兼容行）。"
  echo "  本脚本会整块替换旧托管块，移除已退役的 v1、v2、v3.6、v3.7。"
  echo "  未安装：精简·混合 v3.5 balance、自适应混合展示层与 R2b 纠错、计划模式组件、旧 ID 兼容层、glob/grep 只读并发、fl-bash。"
  echo "  上述功能仅随插件卡提供，如需完整功能请先卸载脚本预设，再运行："
  echo "    dsh plugin --profile $PROFILE add github:LarryE135/dsh-flash-presets#v0.4.6-alpha1"
  echo "    两者二选一：本脚本写过预设之后要改装插件卡，请先 --uninstall（都装会被默认拒绝：预设会重复注册）。"
  echo "  自检：dsh --profile $PROFILE --dump-config | grep -A3 'id: preset-flash-lean-ptc-v3-5'"
  echo "  体检：node scripts/doctor.mjs --profile $PROFILE   （版本/重复行/!!js/解析 一次过）"
  echo "  卸载：bash scripts/install.sh --uninstall --profile $PROFILE"
  if [ "$WITH_RUNTIME" = "1" ]; then install_runtime; fi
  # 备份文件只在安装/卸载时产生（.bak-<时间戳>），常规安装结束后即清理，避免连装累积（与 install.ps1 对齐）
  prune_backups
}

# --with-runtime：只写 profile 级的 ptc-runtime 覆盖（plan-mode 组件不在脚本路径里）。
# 这块内容落在托管块之外，卸载时要单独撤掉（见 uninstall_modern）。
install_runtime() {
  echo "-- PTC 常驻运行时（profile 级）-----------------------"
  if ! command -v node >/dev/null 2>&1 || [ ! -f "$HERE/scripts/tune-runtime.mjs" ]; then
    echo "  未找到 node 或 tune-runtime.mjs，已跳过（不影响预设安装）。"
    return 0
  fi
  # --no-backup：install_modern 开头已经整份备份过，不必再留一份 .bak-tune-*
  # 以 tune-runtime 退出码为准（含 already 状态）：它已完成写入与 dump-config 校验。
  local tune_out=""
  local tune_rc=0
  tune_out="$(node "$HERE/scripts/tune-runtime.mjs" --apply --profile "$PROFILE" --no-backup 2>&1)" || tune_rc=$?
  if [ "$tune_rc" -eq 0 ]; then
    if printf '%s\n' "$tune_out" | TUNE_PROFILE="$PROFILE" awk '
      {
        sub(/\r$/, "")
        p = ENVIRON["TUNE_PROFILE"]
        if (index($0, p) == 1) {
          rest = substr($0, length(p) + 1)
          if ((length(p) >= 12 || rest ~ /^[[:space:]]+/) && rest ~ /^[[:space:]]*already([[:space:]]|$)/) found = 1
        }
      }
      END { exit !found }
    '; then
      echo "  ptc-runtime 已处于常驻模式（persistent-in-memory），无需重复写入。"
    else
      echo "  已写入 ptc-runtime: persistent-in-memory（profile 级覆盖，对该 profile 的所有预设生效）"
      echo "  改过配置需重启 dsh 才生效；卸载时会被一并撤掉。"
    fi
  else
    echo "  ⚠ 未能写入常驻运行时（退出码 ${tune_rc}）；预设不受影响，可手动跑 node scripts/tune-runtime.mjs --apply --profile $PROFILE"
    if [ -n "$tune_out" ]; then
      printf '%s\n' "$tune_out" | head -n 6 | sed 's/^/    /'
    fi
  fi
}

install_legacy() {
  # legacy 只提供 v1 旧式目录：与 --all-presets 无关，固定走 v1
  for p in flash-lean-ptc-v1; do
    src="$HERE/presets/legacy-0.1.5/$p"
    if [ ! -d "$src" ]; then
      echo "0.2.6 起不再提供旧式目录（presets/legacy-0.1.5 已移除）。" >&2
      echo "旧版机制请装 0.2.5；新版机制用：bash scripts/install.sh --profile <p>" >&2
      exit 3
    fi
    if [ -e "$LEGACY_DIR/$p" ]; then
      echo "已存在 $LEGACY_DIR/$p → 备份为 .bak-$STAMP"
      mv "$LEGACY_DIR/$p" "$LEGACY_DIR/$p.bak-$STAMP"
    fi
    mkdir -p "$LEGACY_DIR/$p"
    cp "$src/preset.yml" "$src/agent.cordis.yml" "$LEGACY_DIR/$p/"
    echo "已安装 $LEGACY_DIR/${p}（旧版目录式）"
  done
  echo
  echo "安装完成（旧版机制）。重启 DSH 后在预设列表选择「Flash 精简·PTC v1」。"
}

# 我们自己的备份文件会随每次安装/卸载累积（.bak-<时间戳> 与 .bak-tune-<时间戳>）。
# 只保留最近 10 个普通文件、且用严格正则匹配命名，绝不碰目录或用户手工带后缀的备份。
prune_backups() {
  local dir
  dir="$(dirname "$PATCH")"
  command -v node >/dev/null 2>&1 || return 0
  node -e '
    const fs = require("fs");
    const path = require("path");
    const dir = process.argv[1];
    const re = /^cordis\.patch\.yml\.bak-(?:tune-)?\d{8}-\d{6}(?:-\d+)?$/;
    try {
      const files = fs.readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && re.test(d.name))
        .map((d) => { const p = path.join(dir, d.name); return { p, m: fs.statSync(p).mtimeMs }; })
        .sort((a, b) => b.m - a.m);
      for (const f of files.slice(10)) { try { fs.unlinkSync(f.p); } catch {} }
    } catch {}
  ' "$dir"
}

uninstall_modern() {
  [ -f "$PATCH" ] || { echo "缺少 ${PATCH}（无需卸载）" >&2; exit 0; }
  merge_patch --remove
  echo "已移除托管块和安装器写入的常驻运行时覆盖"
  prune_backups
}

uninstall_legacy() {
  # legacy 只提供 v1 旧式目录：与 --all-presets 无关，固定走 v1
  for p in flash-lean-ptc-v1; do
    if [ -e "$LEGACY_DIR/$p" ]; then
      mv "$LEGACY_DIR/$p" "$LEGACY_DIR/$p.removed-$STAMP"
      echo "已移走 $LEGACY_DIR/$p → .removed-$STAMP"
    fi
  done
}

case "$ACTION/$MODE" in
  install/modern)   install_modern ;;
  install/legacy)   install_legacy ;;
  uninstall/modern) uninstall_modern ;;
  uninstall/legacy) uninstall_legacy ;;
  *) echo "内部错误: $ACTION/$MODE" >&2; exit 1 ;;
esac
