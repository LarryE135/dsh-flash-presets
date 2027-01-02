#!/usr/bin/env bash
# 仓库自带端到端自测：不依赖 ~/.dsh，不联网，不改动仓库（只在临时目录里折腾）。
# 用法：bash scripts/selftest.sh [期望版本，默认从 README 解析]
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$HERE"
PASS=0; FAIL=0; SKIP=0
ok()   { PASS=$((PASS+1)); printf '  ok   %s\n' "$1"; }
skip() { SKIP=$((SKIP+1)); printf '  SKIP %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL %s\n' "$1"; }
step() { printf '\n[%s]\n' "$1"; }
if ! TMP="$(mktemp -d)" || [ -z "$TMP" ] || [ ! -d "$TMP" ]; then
  echo "mktemp 未能创建自测临时目录" >&2
  exit 1
fi
trap 'rm -rf -- "$TMP"' EXIT
hash_file() { node -e "const c=require('crypto'),f=require('fs');process.stdout.write(c.createHash('md5').update(f.readFileSync(process.argv[1])).digest('hex'))" "$1"; }
EXPECT="${1:-$(sed -n 's/.*当前版本：\(v[0-9][0-9A-Za-z.-]*\).*/\1/p' README.md | head -1)}"

step "临时目录故障保护"
for entry in scripts/selftest.sh scripts/selftest-integration.sh; do
  for mode in failed empty missing; do
    # 模拟失败时仍有输出、成功但为空、成功但目录不存在。任何清理或写入尝试都判失败。
    bash -c '
      mktemp() {
        case "$failure" in
          failed) echo "$probe"; return 1 ;;
          empty) return 0 ;;
          missing) echo "$probe/missing" ;;
        esac
      }
      trap() { exit 91; }
      mkdir() { exit 92; }
      failure=$2 probe=$3
      source "$1"
    ' _ "$entry" "$mode" "$TMP" > "$TMP/mktemp.log" 2>&1
    rc=$?
    if [ "$rc" = 1 ] && grep -qF "mktemp 未能创建" "$TMP/mktemp.log"; then
      ok "$entry 在 mktemp $mode 时立即退出"
    else
      bad "$entry 未拦截 mktemp ${mode}（exit ${rc}）"
    fi
  done
done

step "版本口径"
[ -n "$EXPECT" ] && ok "README 当前版本 = $EXPECT" || bad "README 里没有「当前版本：vX.Y.Z」"
grep -q "### $EXPECT" README.md && ok "版本历史里有 $EXPECT 条目" || bad "版本历史缺少 $EXPECT"
grep -q "package.json" scripts/verify-presets.mjs && ok "校验器按 package.json 判定版本" || bad "校验器没读 package.json 版本"

step "仓库层校验"
# 干净机器（CI / 新用户）上没有 ~/.dsh，先在一个临时 home 里装一遍再校验；
# 否则 verify-presets 会报「未检测到安装」，把环境问题当成仓库问题。
# 安装器固定写入 web，校验器也要读同一份临时配置，避免继承桌面宿主的 DSH_PROFILE。
export DSH_PROFILE=web
PRE="$TMP/pre"; mkdir -p "$PRE/profiles/web"; printf '# selftest pre\n[]\n' > "$PRE/profiles/web/cordis.patch.yml"
DSH_HOME="$PRE" bash scripts/install.sh --profile web >"$TMP/pre.install.log" 2>&1 \
  && ok "预安装（临时 DSH_HOME）" || { bad "预安装失败"; tail -4 "$TMP/pre.install.log"; }
if grep -q 'ptc-runtime' "$PRE/profiles/web/cordis.patch.yml"; then
  bad "默认安装不应写入 ptc-runtime"
else
  ok "默认安装不写入 ptc-runtime"
fi
DSH_HOME="$PRE" node scripts/verify-presets.mjs >"$TMP/vp.log" 2>&1 && ok "verify-presets 通过" || { bad "verify-presets 失败"; tail -5 "$TMP/vp.log"; }
_vyrc=0; node scripts/verify-yaml.mjs >"$TMP/vy.log" 2>&1 || _vyrc=$?
case "$_vyrc" in
  0) ok "verify-yaml 通过" ;;
  2) if [ "${CI:-}" = "true" ]; then bad "CI 下 verify-yaml 不得因缺 js-yaml 跳过"; else skip "verify-yaml 跳过（未装 js-yaml，退出码 2）"; fi ;;
  *) bad "verify-yaml 失败"; tail -5 "$TMP/vy.log" ;;
esac
node scripts/check-ps1.mjs     >"$TMP/cp.log" 2>&1 && ok "check-ps1 通过"     || { bad "check-ps1 失败";     tail -5 "$TMP/cp.log"; }
node scripts/check-bash32-cjk.mjs >"$TMP/cb.log" 2>&1 && ok "bash 3.2 多字节守卫通过" || { bad "bash 3.2 多字节守卫失败"; tail -5 "$TMP/cb.log"; }

# 三种 profile 形态：文件不存在 / 注释+空数组 / 注释+其他条目
shape() { # $1=名字 $2=文件内容（空串=不建文件）
  local name="$1" content="$2" home="$TMP/$1"
  mkdir -p "$home/profiles/web"
  [ -n "$content" ] && printf '%b' "$content" > "$home/profiles/web/cordis.patch.yml"
  [ -n "$content" ] && cp "$home/profiles/web/cordis.patch.yml" "$TMP/$1.orig" || : > "$TMP/$1.orig.absent"
}
roundtrip() { # $1=名字
  local name="$1" home="$TMP/$1"
  DSH_HOME="$home" bash scripts/install.sh --profile web >"$TMP/$1.install.log" 2>&1 \
    || { bad "${name}：安装退出码非 0"; return; }
  if [ "$name" = manual-ptc ]; then
    local patch="$home/profiles/web/cordis.patch.yml"
    if [ "$(grep -c 'id: ptc-runtime' "$patch")" = 1 ] && grep -q 'executionMode: per-call' "$patch" && ! grep -q 'persistent-in-memory' "$patch"; then
      ok "默认安装保留用户的 per-call 配置"
    else
      bad "默认安装改写了用户的 PTC 配置"
    fi
  fi
  local h1; h1="$(hash_file "$home/profiles/web/cordis.patch.yml")"
  if DSH_HOME="$home" bash scripts/install.sh --profile web >/dev/null 2>&1; then
    local h2; h2="$(hash_file "$home/profiles/web/cordis.patch.yml")"
    [ "$h1" = "$h2" ] && ok "${name}：重复安装幂等" || bad "${name}：重复安装不幂等"
  else
    bad "${name}：重复安装退出码非 0"
  fi
  DSH_HOME="$home" node scripts/verify-presets.mjs >"$TMP/$1.verify.log" 2>&1 \
    && ok "${name}：安装后校验通过" || { bad "${name}：安装后校验失败"; tail -4 "$TMP/$1.verify.log"; }
  if DSH_HOME="$home" bash scripts/install.sh --uninstall --profile web >/dev/null 2>&1; then
    cmp -s "$TMP/$1.orig" "$home/profiles/web/cordis.patch.yml" && ok "${name}：卸载后逐字节还原" || bad "${name}：卸载后与原始不一致"
  else
    bad "${name}：卸载退出码非 0"
  fi
}

# --with-runtime → --uninstall 往返（第三轮审计 R1-2）：撤块时不能把末行 `[]` 一起带走，
# 否则标准 profile 卸载后只剩注释，DSH 报 must be a top-level YAML array，整个 profile 起不来。
runtime_roundtrip() { # $1=名字 $2=初始内容
  local name="$1" home="$TMP/rt-$1"
  mkdir -p "$home/profiles/web"; printf '%b' "$2" > "$home/profiles/web/cordis.patch.yml"
  DSH_HOME="$home" bash scripts/install.sh --profile web --with-runtime >"$TMP/rt-$1.install.log" 2>&1 \
    || { bad "${name}：--with-runtime 安装退出码非 0"; return; }
  grep -q 'persistent-in-memory' "$home/profiles/web/cordis.patch.yml" \
    && ok "${name}：--with-runtime 写入了常驻运行时" || bad "${name}：--with-runtime 没写入"
  DSH_HOME="$home" bash scripts/install.sh --profile web --uninstall >"$TMP/rt-$1.uninstall.log" 2>&1 \
    || { bad "${name}：卸载退出码非 0"; return; }
  grep -q 'tune-runtime' "$home/profiles/web/cordis.patch.yml" \
    && bad "${name}：卸载后仍残留 tune-runtime 块" || ok "${name}：卸载撤掉了运行时覆盖"
  node -e '
    const fs = require("fs");
    const t = fs.readFileSync(process.argv[1], "utf8");
    const body = t.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).join("\n").trim();
    if (!(body === "[]" || /^-\s/m.test(body))) { console.error("不是顶层数组：" + JSON.stringify(body)); process.exit(1); }
  ' "$home/profiles/web/cordis.patch.yml" >/dev/null 2>&1 \
    && ok "${name}：卸载后仍是合法顶层数组" || bad "${name}：卸载后不是合法数组（profile 会起不来）"
  if command -v dsh >/dev/null 2>&1; then
    DSH_HOME="$home" dsh --profile web --dump-config >/dev/null 2>&1 \
      && ok "${name}：卸载后 --dump-config 正常" || bad "${name}：卸载后 --dump-config 失败"
  fi
}

step "--with-runtime 往返（标准补丁 / 空数组 / 只有注释）"
runtime_roundtrip standard '# 注释头\n[]\n'
runtime_roundtrip emptyarr '[]\n'
runtime_roundtrip comments '# 只有注释\n'

step "HOME 与 USERPROFILE 分离时只操作安装器选定的目录"
home_a="$TMP/home-a"
home_b="$TMP/home-b"
for base in "$home_a" "$home_b"; do
  mkdir -p "$base/.dsh/profiles/web"
  printf '[]\n' > "$base/.dsh/profiles/web/cordis.patch.yml"
done
patch_a="$home_a/.dsh/profiles/web/cordis.patch.yml"
patch_b="$home_b/.dsh/profiles/web/cordis.patch.yml"
if (
  unset DSH_HOME
  export HOME="$home_a" USERPROFILE="$home_b"
  bash scripts/install.sh --with-runtime --profile web &&
    grep -q 'persistent-in-memory' "$patch_a" && cmp -s "$patch_b" <(printf '[]\n') &&
    bash scripts/install.sh --uninstall --profile web &&
    ! grep -q 'tune-runtime' "$patch_a" && cmp -s "$patch_b" <(printf '[]\n')
) >"$TMP/split-home.log" 2>&1; then
  ok "安装和卸载共用 HOME，USERPROFILE 未被修改"
else
  bad "安装目录与运行时目录不一致"; tail -5 "$TMP/split-home.log"
fi

step "缺 profile 补丁层时的行为（按设计应当明确报错）"
mkdir -p "$TMP/absent/profiles/web"
if DSH_HOME="$TMP/absent" bash scripts/install.sh --profile web >"$TMP/absent.log" 2>&1; then
  bad "无 patch 层时竟然安装成功（应报错）"
else
  grep -q '找不到' "$TMP/absent.log" && ok "无 patch 层：报错并给出指引" || bad "无 patch 层：报错信息不清晰"
fi

step "现代安装（0.1.7+ 插件行）含手写 PTC 配置"
shape empty "# ci profile patch\n[]\n"
shape multi "# ci profile patch\n- insert:\n    - id: keep-me\n      name: '@keep/me'\n"
shape manual-ptc "- id: ptc-runtime\n  config:\n    executionMode: per-call\n"
for s in empty multi manual-ptc; do roundtrip "$s"; done

step "边界：CRLF 配置 / 托管块残缺 / 流式空数组"
CRLF="$TMP/crlf"; mkdir -p "$CRLF/profiles/web"
printf -- "- id: keep\r\n  name: '@keep/me'\r\n" > "$CRLF/profiles/web/cordis.patch.yml"
cp "$CRLF/profiles/web/cordis.patch.yml" "$TMP/crlf.orig"
if DSH_HOME="$CRLF" bash scripts/install.sh --profile web >/dev/null 2>&1 \
   && DSH_HOME="$CRLF" bash scripts/install.sh --profile web --uninstall >/dev/null 2>&1 \
   && cmp -s "$TMP/crlf.orig" "$CRLF/profiles/web/cordis.patch.yml"; then
  ok "CRLF 配置：安装→卸载后逐字节还原"
else
  bad "CRLF 配置：安装/卸载失败或还原后与原始不一致"
fi

BROKEN="$TMP/broken"; mkdir -p "$BROKEN/profiles/web"
printf -- "- id: keep\r\n# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>\r\n- insert:\r\n    - id: preset-x\r\n" > "$BROKEN/profiles/web/cordis.patch.yml"
cp "$BROKEN/profiles/web/cordis.patch.yml" "$TMP/broken.orig"
if DSH_HOME="$BROKEN" bash scripts/install.sh --profile web --uninstall >"$TMP/broken.log" 2>&1; then
  bad "托管块缺结束标记时仍然执行（应拒绝）"
else
  cmp -s "$TMP/broken.orig" "$BROKEN/profiles/web/cordis.patch.yml" \
    && ok "托管块缺结束标记：拒绝改动且文件未变" || bad "托管块缺结束标记：文件被改写"
fi

FLOW="$TMP/flow"; mkdir -p "$FLOW/profiles/web"
printf '[ ]\n' > "$FLOW/profiles/web/cordis.patch.yml"
DSH_HOME="$FLOW" bash scripts/install.sh --profile web >/dev/null 2>&1 \
  && grep -q 'preset-flash-lean-ptc-v3-5' "$FLOW/profiles/web/cordis.patch.yml" \
  && ok "流式空数组 [ ]：安装成功" || bad "流式空数组 [ ]：安装失败"

step "旧版入口（< 0.1.7 目录式，0.2.6 起不再提供）"
LEG="$TMP/legacy"; mkdir -p "$LEG/.agent-presets"
DSH_HOME="$LEG" bash scripts/install.sh --legacy >"$TMP/legacy.log" 2>&1
lrc=$?
[ "$lrc" -eq 3 ] && ok "legacy 明确报错（exit 3）" || { bad "legacy 退出码应为 3，实际 ${lrc}"; tail -4 "$TMP/legacy.log"; }
[ ! -d "$LEG/.agent-presets/flash-lean-ptc-v1" ] && ok "legacy 不再写目录" || bad "legacy 不应写入"

step "无 js-yaml 的安装、卸载和拒写保护"
FIXTURE="$TMP/installer"; mkdir -p "$FIXTURE"
cp -R scripts presets lib package.json "$FIXTURE/"
# 即使运行器装有 js-yaml，临时副本及它启动的子进程也只能走内置解析器。
cat > "$FIXTURE/no-yaml.cjs" <<'NO_YAML'
const { registerHooks } = require('node:module');
registerHooks({
  resolve(specifier, context, next) {
    if (/(?:^|[\\/])js-yaml(?:[\\/]|$)/.test(specifier))
      throw Object.assign(new Error('no js-yaml in fixture'), { code: 'MODULE_NOT_FOUND' });
    return next(specifier, context);
  },
});
NO_YAML
NO_YAML_HOME="$TMP/no-yaml-home"; mkdir -p "$NO_YAML_HOME/profiles/web"
NO_YAML_PATCH="$NO_YAML_HOME/profiles/web/cordis.patch.yml"
without_yaml() (
  cd "$FIXTURE" || exit 1
  unset DSH_JS_YAML
  export NODE_OPTIONS="${NODE_OPTIONS:-} --require=./no-yaml.cjs" DSH_HOME="$NO_YAML_HOME"
  "$@"
)
printf -- '- insert:\n    - name: other\n      config:\n        text: |+\n          - id: preset-flash-lean-ptc-v3-5\n\n' > "$NO_YAML_PATCH"
cp "$NO_YAML_PATCH" "$TMP/no-yaml.orig"
if without_yaml bash scripts/install.sh >"$TMP/no-yaml.log" 2>&1 &&
   without_yaml node scripts/verify-yaml.mjs "$NO_YAML_PATCH" --expect=flash-lean-ptc-v3-5 >>"$TMP/no-yaml.log" 2>&1 &&
   grep -q '内置块状解析器' "$TMP/no-yaml.log" &&
   without_yaml bash scripts/install.sh --uninstall >>"$TMP/no-yaml.log" 2>&1 &&
   cmp -s "$NO_YAML_PATCH" "$TMP/no-yaml.orig"; then
  ok "内置解析器校验实际安装结果，卸载还原用户多行文本"
else
  bad "无 js-yaml 的安装或卸载失败"; tail -8 "$TMP/no-yaml.log"
fi
printf -- '- id: keep\n  config: [\n' > "$NO_YAML_PATCH"
cp "$NO_YAML_PATCH" "$TMP/no-yaml.broken"
for action in --modern --uninstall; do
  if without_yaml bash scripts/install.sh "$action" >"$TMP/no-yaml-reject.log" 2>&1 ||
     ! cmp -s "$NO_YAML_PATCH" "$TMP/no-yaml.broken" ||
     ! grep -q 'js-yaml@4' "$TMP/no-yaml-reject.log"; then
    bad "内置解析器未安全拒绝损坏补丁 $action"; tail -4 "$TMP/no-yaml-reject.log"
  else
    ok "内置解析器拒绝损坏补丁 ${action}，原文件未变"
  fi
done

step "外部校验器不可用时仍检查候选结构"
# 以下故障注入只替换临时副本中的校验器。
printf 'process.exit(2);\n' > "$FIXTURE/scripts/verify-yaml.mjs"
NS="$TMP/ns"; mkdir -p "$NS/profiles/web"; printf '# ns\n[]\n' > "$NS/profiles/web/cordis.patch.yml"
if DSH_HOME="$NS" bash "$FIXTURE/scripts/install.sh" --profile web >"$TMP/ns.log" 2>&1; then
  ok "verify-yaml 退出 2 时安装器不中止（set -e 下）"
else
  bad "verify-yaml 退出 2 时安装器中止了"; tail -4 "$TMP/ns.log"
fi
grep -q '外部 YAML 校验已跳过.*结构检查' "$TMP/ns.log" && ok "安装器区分外部校验跳过和已完成的结构检查" || bad "安装器未说明外部校验状态"
grep -c 'dsh-flash-presets: managed block' "$NS/profiles/web/cordis.patch.yml" | grep -qx 2 \
  && ok "外部校验跳过时托管块仍完整写入" || bad "外部校验跳过时托管块不完整"

step "安装器失败即失败（P1-1）"
printf 'process.exit(1);\n' > "$FIXTURE/scripts/verify-yaml.mjs"
NF="$TMP/nf"; mkdir -p "$NF/profiles/web"; printf '# original\n[]\n' > "$NF/profiles/web/cordis.patch.yml"
BEFORE="$(hash_file "$NF/profiles/web/cordis.patch.yml")"
if DSH_HOME="$NF" bash "$FIXTURE/scripts/install.sh" --profile web >"$TMP/nf.log" 2>&1; then
  bad "verify-yaml 返回 1 时安装器竟然报成功"
else
  ok "verify-yaml 返回 1 时安装器失败退出"
fi
AFTER="$(hash_file "$NF/profiles/web/cordis.patch.yml")"
[ "$BEFORE" = "$AFTER" ] && ok "校验失败时 profile 保持原样" || bad "失败后 profile 内容被改动"

step "校验期间用户同时保存配置"
cat > "$FIXTURE/scripts/verify-yaml.mjs" <<'VALIDATOR'
import fs from 'node:fs';
import path from 'node:path';
fs.writeFileSync(path.join(process.env.DSH_HOME, 'profiles/web/cordis.patch.yml'), '- id: saved-by-user\n');
process.exit(Number(process.env.TEST_VERIFY_STATUS));
VALIDATOR
for result in 0 1; do
  printf '[]\n' > "$NF/profiles/web/cordis.patch.yml"
  if TEST_VERIFY_STATUS="$result" DSH_HOME="$NF" bash "$FIXTURE/scripts/install.sh" --profile web >"$TMP/conflict.log" 2>&1; then
    bad "校验期间用户保存后仍报告成功"
  elif [ "$(cat "$NF/profiles/web/cordis.patch.yml")" = '- id: saved-by-user' ]; then
    ok "校验返回 $result 时保留用户最新配置"
  else
    bad "校验返回 $result 时覆盖了用户最新配置"
  fi
done

step "升级路径：旧 -lite 会话 / 使用者自加行"
# (a) 插件卡安装的 profile 补丁里只有使用者自加的行 —— verify-yaml 不能判失败
#     （以前这里要求「路径里带 profiles 就必须含 v3」，于是 bundle 装法与任何自加行都被判失败）
UP1="$TMP/up1"; mkdir -p "$UP1/profiles/web"
printf -- "- insert:\n    - id: preset-flash-lean-ptc-v3b\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3b\n" > "$UP1/profiles/web/cordis.patch.yml"
_up1rc=0; node scripts/verify-yaml.mjs "$UP1/profiles/web/cordis.patch.yml" >"$TMP/up1.log" 2>&1 || _up1rc=$?
case "$_up1rc" in
  0) ok "只有自加行的 profile 补丁通过 verify-yaml" ;;
  *) bad "只有自加行的 profile 补丁被 verify-yaml 判失败"; tail -4 "$TMP/up1.log" ;;
esac

# (b) 旧托管块 / 旧裸行里有 -lite → 脚本安装要多写一行兼容行，且校验通过（T0-1）
UP2="$TMP/up2"; mkdir -p "$UP2/profiles/web"
printf -- "- insert:\n    - id: preset-flash-lean-ptc-v3-lite\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-lite\n" > "$UP2/profiles/web/cordis.patch.yml"
DSH_HOME="$UP2" bash scripts/install.sh --profile web >"$TMP/up2.log" 2>&1 \
  || { bad "旧 -lite 补丁安装退出码非 0"; tail -4 "$TMP/up2.log"; }
ROWS2="$(grep -c 'id: preset-' "$UP2/profiles/web/cordis.patch.yml" 2>/dev/null || echo 0)"
[ "$ROWS2" = "2" ] && ok "旧 -lite 补丁升级后写入 2 行（独立预设 v3.5 + 兼容行）" || bad "旧 -lite 补丁升级后是 $ROWS2 行（期望 2）"
grep -q "id: flash-lean-ptc-v3-lite" "$UP2/profiles/web/cordis.patch.yml" \
  && ok "兼容行 id 就是 flash-lean-ptc-v3-lite（旧会话才解析得到）" || bad "兼容行 id 不对"
grep -q "order: 99" "$UP2/profiles/web/cordis.patch.yml" \
  && ok "兼容行 order=99（排在所有预设卡后面，不影响默认选择）" || bad "兼容行 order 不是 99"
_up2rc=0; node scripts/verify-yaml.mjs "$UP2/profiles/web/cordis.patch.yml" >"$TMP/up2v.log" 2>&1 || _up2rc=$?
case "$_up2rc" in
  0) ok "升级后补丁通过 verify-yaml（兼容行不被当成外来行）" ;;
  *) bad "升级后补丁未通过 verify-yaml"; tail -4 "$TMP/up2v.log" ;;
esac

# (b2) 旧托管块里有 v3 与 v3-balance → 脚本升级自动留 order:99 兼容行，且校验通过
UP2B="$TMP/up2b"; mkdir -p "$UP2B/profiles/web"
printf -- "# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>\n- insert:\n    - id: preset-flash-lean-ptc-v3\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3\n    - id: preset-flash-lean-ptc-v3-balance\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v3-balance\n# <<< dsh-flash-presets: managed block <<<\n" > "$UP2B/profiles/web/cordis.patch.yml"
DSH_HOME="$UP2B" bash scripts/install.sh --profile web >"$TMP/up2b.log" 2>&1 \
  || { bad "旧 v3/balance 补丁安装退出码非 0"; tail -4 "$TMP/up2b.log"; }
ROWS2B="$(grep -c 'id: preset-' "$UP2B/profiles/web/cordis.patch.yml" 2>/dev/null || echo 0)"
[ "$ROWS2B" = "3" ] && ok "旧 v3/balance 补丁升级后写入 3 行（独立预设 v3.5 + v3 与 balance 兼容行）" || bad "旧 v3/balance 补丁升级后是 $ROWS2B 行（期望 3）"
grep -q "id: flash-lean-ptc-v3$" "$UP2B/profiles/web/cordis.patch.yml" && grep -q "id: flash-lean-ptc-v3-balance" "$UP2B/profiles/web/cordis.patch.yml" && grep -q "order: 99" "$UP2B/profiles/web/cordis.patch.yml" \
  && ok "v3 与 balance 兼容行带 id 与 order=99" || bad "v3/balance 兼容行结构异常"

# (c) 全新安装不该多出兼容行
UP3="$TMP/up3"; mkdir -p "$UP3/profiles/web"; printf '[]\n' > "$UP3/profiles/web/cordis.patch.yml"
DSH_HOME="$UP3" bash scripts/install.sh --profile web >/dev/null 2>&1 \
  || bad "全新安装退出码非 0"
ROWS3="$(grep -c 'id: preset-' "$UP3/profiles/web/cordis.patch.yml" 2>/dev/null || echo 0)"
[ "$ROWS3" = "1" ] && ok "全新安装只有 1 行（独立预设 v3.5，不带兼容行）" || bad "全新安装写出了 $ROWS3 行（期望 1）"

# (d) 该 profile 已用插件卡装了本包时，脚本必须拒绝叠加（exit 4），--force 才放行
UP4="$TMP/up4"; mkdir -p "$UP4/profiles/web"; printf '[]\n' > "$UP4/profiles/web/cordis.patch.yml"
printf '{"dsh":{"profile":{"bundles":["dsh-flash-presets"]}}}\n' > "$UP4/profiles/web/package.json"
if DSH_HOME="$UP4" bash scripts/install.sh --profile web >"$TMP/up4.log" 2>&1; then
  bad "插件卡已装时脚本仍然安装了（应 exit 4）"
else
  rc=$?; [ "$rc" = "4" ] && ok "插件卡已装时脚本拒绝叠加（exit 4）" || bad "拒绝叠加的退出码是 ${rc}（期望 4）"
fi
DSH_HOME="$UP4" bash scripts/install.sh --profile web --force >/dev/null 2>&1 \
  && ok "--force 可以显式叠加" || bad "--force 也没能叠加"
# (e) 使用者照 README 自己加回的 v1 行不能被安装器吞掉（第六轮 U1-2）
UP5="$TMP/up5"; mkdir -p "$UP5/profiles/web"
printf -- "- insert:\n    - id: preset-flash-lean-ptc-v1\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: flash-lean-ptc-v1\n        name: my-v1\n        order: 22\n" > "$UP5/profiles/web/cordis.patch.yml"
DSH_HOME="$UP5" bash scripts/install.sh --profile web >"$TMP/up5.log" 2>&1 \
  || { bad "自加 v1 行的升级安装退出码非 0"; tail -4 "$TMP/up5.log"; }
grep -q "id: flash-lean-ptc-v1" "$UP5/profiles/web/cordis.patch.yml" \
  && ok "使用者自加的 v1 行被保留（U1-2）" \
  || bad "使用者自加的 v1 行被安装器删掉了（U1-2 回归）"
grep -q "id: preset-flash-lean-ptc-v3-5$" "$UP5/profiles/web/cordis.patch.yml" \
  && ok "保留 v1 行的同时照常装上 v3.5 卡" || bad "保留 v1 行时没装上 v3.5 卡"

step "发布脚本的 gh 代理包装"
grep -q 'GH_PROXY="${GH_PROXY:-http://127.0.0.1:10808}"' scripts/publish.sh \
  && ok "publish.sh 的 gh 默认走 v2rayN 10808（不写全局）" || bad "publish.sh 缺 GH_PROXY 默认值"
# 第七轮 Batch B / 第十一轮 P2-10：探测主机/端口改为跨 shell 的 Node TCP 探测（兼容 flash-sh / IPv6 / GH_PROXY=disabled）
grep -q 'net.createConnection' scripts/publish.sh \
  && ok "代理端口不通时退回继承环境（跨 shell Node TCP 探测，兼容 flash-sh / IPv6 / disabled）" || bad "没有端口探测"
grep -q 'function Invoke-Gh' scripts/publish.ps1 \
  && ok "publish.ps1 有同样的 Invoke-Gh 包装" || bad "publish.ps1 缺 Invoke-Gh"
# 行为验证：用假的 gh 看它拿到的 HTTPS_PROXY 是否符合「开则加前缀、关/disabled 则不加」
STUBG="$TMP/ghbin"; mkdir -p "$STUBG"
printf '#!/bin/sh\necho "proxy=$HTTPS_PROXY"\n' > "$STUBG/gh"; chmod +x "$STUBG/gh"
FUNC="$(sed -n '/^GH_PROXY=/,/^}$/p' scripts/publish.sh)"
  # 继承的 HTTPS_PROXY 会污染断言（端口不通时 gh_ 按设计「继承环境」）：先清空再测
GOT="$(env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u all_proxy PATH="$STUBG:$PATH" bash -c "$FUNC; gh_ ping" 2>/dev/null)"
if node -e 'const s=require("node:net").createConnection({host:"127.0.0.1",port:10808});const t=setTimeout(()=>{s.destroy();process.exit(1)},300);s.once("connect",()=>{clearTimeout(t);s.destroy();process.exit(0)});s.once("error",()=>{clearTimeout(t);process.exit(1)})' 2>/dev/null; then WANT="proxy=http://127.0.0.1:10808"; else WANT="proxy="; fi
GOT_DIS="$(env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u all_proxy GH_PROXY=disabled PATH="$STUBG:$PATH" bash -c "$FUNC; gh_ ping" 2>/dev/null)"
[ "$GOT_DIS" = "proxy=" ] && ok "GH_PROXY=disabled 时绝不注入代理" || bad "GH_PROXY=disabled 误注入代理：$GOT_DIS"
[ "$GOT" = "$WANT" ] && ok "gh_ 的环境前缀随端口有无切换（当前期望 ${WANT}）" \
  || bad "gh_ 环境前缀不对：拿到 [$GOT]，期望 [$WANT]"
# 自定义 GH_PROXY 指向一个关着的端口：必须探测这个端口（而不是 10808），不通就不加代理
GOT2="$(env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY -u all_proxy GH_PROXY="http://user@127.0.0.1:9/" PATH="$STUBG:$PATH" bash -c "$FUNC; gh_ ping" 2>/dev/null)"
[ "$GOT2" = "proxy=" ] && ok "自定义 GH_PROXY（带账号/尾斜杠）按其主机端口探测，不通则不加代理" \
  || bad "自定义 GH_PROXY 探测不对：拿到 [$GOT2]，期望 [proxy=]"

step "merge-presets 认领/卸载回归（第四轮 P0 + 第六轮补强）"
if node scripts/test-merge-presets.mjs >"$TMP/merge.log" 2>&1; then
  _mc="$(grep -oE '[0-9]+/[0-9]+' "$TMP/merge.log" | head -1 || echo '全部')"
  ok "merger 回归用例全过（${_mc}）"
else
  bad "merger 回归用例失败"
  grep -E '^FAIL' "$TMP/merge.log" | head -4
fi

step "发布路径守卫"
if TAG=v9.9.9-test bash scripts/publish.sh >"$TMP/pub.log" 2>&1; then
  bad "publish.sh 对不存在的 tag 竟然放行"; tail -3 "$TMP/pub.log"
else
  ok "publish.sh 对不存在的 tag 拒绝发布（exit != 0）"
fi
grep -q 'sed -n' scripts/publish.sh && ok "publish.sh 从 README 解析版本" || bad "publish.sh 未从 README 解析版本"
bash -n scripts/publish-npm.sh \
  && ok "publish-npm.sh 语法检查通过" || bad "publish-npm.sh 存在语法错误"
if [ -f .github/scripts/npm-retry.sh ]; then
  bash -n .github/scripts/npm-retry.sh \
    && ok "npm-retry.sh 语法检查通过" || bad "npm-retry.sh 存在语法错误"
fi
if bash scripts/publish-npm.sh --help >"$TMP/pub-npm-help.log" 2>&1 \
   && grep -q 'NPM_TOKEN_FILE' "$TMP/pub-npm-help.log" \
   && grep -q -- '--dry-run' "$TMP/pub-npm-help.log"; then
  ok "publish-npm.sh --help 列出隔离令牌与 --dry-run 用法"
else
  bad "publish-npm.sh --help 失败或缺关键选项"
fi
if NPM_TOKEN_FILE="$TMP/nonexistent-token.txt" bash scripts/publish-npm.sh --dry-run >"$TMP/pub-npm-badfile.log" 2>&1; then
  bad "publish-npm.sh 未拒绝缺失的 NPM_TOKEN_FILE"
else
  ok "publish-npm.sh 拒绝缺失的 NPM_TOKEN_FILE（不触碰网络）"
fi
if NPM_TOKEN="bad token with space" bash scripts/publish-npm.sh --dry-run >"$TMP/pub-npm-badtok.log" 2>&1; then
  bad "publish-npm.sh 未拒绝含空白的 NPM_TOKEN"
else
  ok "publish-npm.sh 拒绝含空白的 NPM_TOKEN（不写入临时凭据）"
fi
grep -q -- '--userconfig' scripts/publish-npm.sh && grep -q 'umask 077' scripts/publish-npm.sh \
  && ok "publish-npm.sh 临时凭据使用 0600 隔离 --userconfig（不改写 ~/.npmrc）" \
  || bad "publish-npm.sh 缺少隔离 userconfig / umask 077 守卫"
bash scripts/selftest-publish.sh && ok "离线发版演练通过（CI / 附件 / 凭据隔离 / registry）" || bad "离线发版演练失败"

printf '\n自测结果：%d 项通过，%d 项跳过，%d 项失败（版本口径 %s）\n' "$PASS" "$SKIP" "$FAIL" "$EXPECT"
[ "$FAIL" -eq 0 ] || exit 1
