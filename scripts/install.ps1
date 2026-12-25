# Install the Flash 精简 presets into a DSH home (Windows PowerShell 5.1+).
#
# DSH 0.1.7-rc.1 changed how presets are declared: the old per-preset directory
# ($DshHome\.agent-presets\<id>\) is no longer read; a preset is now a plugin row
# (`@deepseek-ai/dsh-agent-preset`) inserted into a profile's user patch layer.
# This script writes a managed block (standalone preset flash-lean-ptc-v3-5) into the profile patch file.
# 0.2.6 removed the pre-0.1.7 directory layout: -Legacy now exits 3.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install.ps1
#   ... -Profile desktop       # another profile
#   ... -WithRuntime           # also write the profile-level PTC resident runtime
#   ... -Uninstall             # remove the managed block (and the runtime override)
#   ... -Force                 # install even when the bundle already provides the presets (default: exit 4)
#   ... -DshHome "D:\dsh"      # custom DSH home (default: $env:DSH_HOME or ~\.dsh)
#   ... -Help                  # show this help
#
# Safe to run repeatedly: the managed block is replaced in place and the patch
# file is backed up as cordis.patch.yml.bak-<timestamp> before every write.
[CmdletBinding()]
param(
  [string]   $DshHome,
  [string]   $Profile = 'web',
  [string[]] $Presets = @('flash-lean-ptc-v3-5'),
  [switch]   $Help,
  [switch]   $Legacy,
  [switch]   $Uninstall,
  [Alias('WithPlanMode')][switch] $WithRuntime,
  [switch]   $AllPresets,
  [switch]   $Force
)

$ErrorActionPreference = 'Stop'

# 默认写入独立纯 YAML 预设 v3.5（脚本安装自动切回原生 PTC；v3.5 balance 与自适应混合运行时仅走插件卡安装；旧 v3 / balance / v3-lite 升级时自动保留 order:99 兼容行）。
# -AllPresets 与默认等价，保留只为兼容旧脚本
if ($AllPresets) { $Presets = @('flash-lean-ptc-v3-5') }

if ($Help) {
  $self = if ($PSCommandPath) { $PSCommandPath } else { $MyInvocation.MyCommand.Path }
  foreach ($line in Get-Content -LiteralPath $self) {
    if ($line -match '^#') { $line -replace '^# ?', '' } else { break }
  }
  exit 0
}

if (-not $DshHome) {
  if ($env:DSH_HOME)        { $DshHome = $env:DSH_HOME }
  elseif ($HOME)            { $DshHome = Join-Path $HOME '.dsh' }
  elseif ($env:USERPROFILE) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
  else                      { throw '无法确定 DSH 主目录，请用 -DshHome 指定。' }
}

# -DshHome 只是脚本参数，子进程（tune-runtime）读的是环境变量 DSH_HOME：这里统一一下。
# 不统一的话 `-DshHome X -WithRuntime` 会把 ptc-runtime 覆盖写进真实的用户目录（第四轮审计新发现）。
$prevDshHome = $env:DSH_HOME
$env:DSH_HOME = $DshHome

# 退出时还原：否则 dot-source 或交互式调用（含 throw 路径）会把 DSH_HOME 泄漏给整个会话（第六轮审计）。
function Restore-DshHome {
  if ($null -eq $prevDshHome) { Remove-Item Env:\DSH_HOME -ErrorAction SilentlyContinue }
  else { $env:DSH_HOME = $prevDshHome }
}

try {
# profile 只能是单层目录名：挡掉 "a/b"、".."、前导 "."、":" 之类，避免把补丁写到预期目录之外
if ([string]::IsNullOrWhiteSpace($Profile) -or $Profile -in @('.', '..') -or
    $Profile.StartsWith('.') -or $Profile -match '[\\/:]') {
  throw "非法 profile 名称：${Profile}（只接受单层目录名，如 web / desktop / headless）"
}

$here = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$patch = Join-Path $DshHome "profiles\$Profile\cordis.patch.yml"
$legacyDir = Join-Path $DshHome '.agent-presets'
$merge = Join-Path $here 'scripts\merge-presets.mjs'

# ── 选机制 ────────────────────────────────────────────────────────────────────
if ($Legacy) {
  $mode = 'legacy'
} elseif (Test-Path -LiteralPath $patch) {
  $mode = 'modern'
} elseif (Test-Path -LiteralPath $legacyDir) {
  $mode = 'legacy'
  Write-Host "未发现 ${patch}，但存在 $legacyDir → 按旧版（DSH < 0.1.7）目录式安装。"
} else {
  throw "找不到 ${patch}（也没有 ${legacyDir}）。请确认 -DshHome 是否正确（当前：${DshHome}）。"
}

function Invoke-Merge([string[]]$ExtraArgs) {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw '需要 Node（DSH 本身就依赖它）来改写补丁文件。'
  }
  $only = ($Presets -join ',')
  $argv = @($merge, '--installer', '--patch', $patch, '--only', $only) + $ExtraArgs
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & node @argv
    $mergeCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if ($mergeCode -ne 0) { Restore-DshHome; exit $mergeCode }
}

# ── 旧版：目录式 ──────────────────────────────────────────────────────────────
function Install-Legacy {
  foreach ($p in @('flash-lean-ptc-v1')) {
    $src = Join-Path $here "presets\legacy-0.1.5\$p"
    if (-not (Test-Path -LiteralPath $src)) {
      [Console]::Error.WriteLine('0.2.6 起不再提供旧式目录（presets/legacy-0.1.5 已移除）。旧版机制请装 0.2.5；新版机制用：scripts/install.ps1 -Profile <p>')
      Restore-DshHome; exit 3
    }
    $dst = Join-Path $legacyDir $p
    if (Test-Path -LiteralPath $dst) {
      Write-Host "已存在 $dst → 备份为 .bak-$stamp"
      Move-Item -LiteralPath $dst -Destination "$dst.bak-$stamp"
    }
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    Copy-Item -LiteralPath (Join-Path $src 'preset.yml') -Destination $dst
    Copy-Item -LiteralPath (Join-Path $src 'agent.cordis.yml') -Destination $dst
    Write-Host "已安装 ${dst}（旧版目录式）"
  }
  Write-Host ''
  Write-Host '安装完成（旧版机制）。重启 DSH 后在预设列表选择「Flash 精简·PTC v1」。'
}

function Uninstall-Legacy {
  foreach ($p in @('flash-lean-ptc-v1')) {
    $dst = Join-Path $legacyDir $p
    if (Test-Path -LiteralPath $dst) {
      Move-Item -LiteralPath $dst -Destination "$dst.removed-$stamp"
      Write-Host "已移走 $dst → .removed-$stamp"
    }
  }
}

# ── 新版：写 profile 补丁层 ───────────────────────────────────────────────────
# 该 profile 是否已用插件卡（dsh plugin add）装了本包？装了再写托管块 = 同一个预设注册两次。
function Test-BundleInstalled {
  $pkg = Join-Path (Join-Path (Join-Path $DshHome 'profiles') $Profile) 'package.json'
  if (-not (Test-Path -LiteralPath $pkg)) { return $false }
  try {
    $json = Get-Content -LiteralPath $pkg -Raw -Encoding UTF8 | ConvertFrom-Json
    $bundles = @($json.dsh.profile.bundles)
    return ($bundles -contains 'dsh-flash-presets')
  } catch { return $false }
}

function Invoke-NodeSafe([string[]]$NodeArgs) {
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $out = & node @NodeArgs 2>&1 | Out-String
    return @{ Code = $LASTEXITCODE; Output = $out }
  } finally {
    $ErrorActionPreference = $prevEap
  }
}

function Install-Modern {
  if (-not (Test-Path -LiteralPath $patch)) { throw "缺少 $patch" }
  # 第五轮审计 T3-6：默认拒绝与插件卡叠加（预设会重复注册），-Force 才继续。
  if (-not $Force -and (Test-BundleInstalled)) {
    Write-Host "✖ 这个 profile 已经用插件卡装了本包（profiles/$Profile/package.json 的 dsh.profile.bundles）。" -ForegroundColor Red
    Write-Host '  再跑脚本会把同一个预设注册两次。二选一：'
    Write-Host '    ① 只留插件卡：什么都不用做（插件卡已经带 v3.5 / v3.5 balance 预设 + 旧 id 兼容 + 计划模式）'
    Write-Host "    ② 只留脚本安装：dsh plugin --profile $Profile remove dsh-flash-presets"
    Write-Host "  确实要叠加（不推荐）：install.ps1 -Profile $Profile -Force"
    Restore-DshHome; exit 4
  }
  foreach ($presetId in $Presets) {
    $barePresetId = ($presetId.Trim() -replace '\.patch\.yml$', '')
    if ($barePresetId -eq 'flash-lean-ptc-v3-5-balance' -or $barePresetId -eq 'flash-lean-ptc-v3-7') {
      [Console]::Error.WriteLine("✖ 预设 ${barePresetId} 依赖组合包运行时插件（dsh-flash-presets/hybrid），不能通过脚本安装。")
      [Console]::Error.WriteLine("  请改用插件管理器安装组合包：dsh plugin --profile $Profile add dsh-flash-presets@0.4.5-alpha2")
      Restore-DshHome; exit 2
    }
  }
  Invoke-Merge @()
  Write-Host "已写入托管块：$patch"
  # 旧会话的 preset id 由插件卡的「别名层」（lib/preset-alias.js，只 inject agentPresets）在解析时兜底；
  # 脚本安装这条路没有别名层，升级时 merge-presets 会为旧托管块里出现过的 v3 / -lite / -balance 额外留一行 order:99 兼容行。
  Write-Host ''
  Write-Host '安装完成。web profile 是 live reload：无需重启，刷新 GUI 即可在预设列表看到'
  $names = @{
    'flash-lean-ptc-v3-5' = '精简·混合 v3.5（lean-v3.5）'
  }
  $displayNames = @($Presets | ForEach-Object {
    $bare = ($_.Trim() -replace '\.patch\.yml$', '')
    if ($names.ContainsKey($bare)) { $names[$bare] } else { $bare }
  })
  Write-Host ($displayNames -join ' / ')
  Write-Host '  已写入：独立纯 YAML 预设 v3.5（自动切为原生 PTC；旧托管块含 v3、v3 balance 或 v3-lite 时会自动保留 order:99 兼容行）。'
  Write-Host '  本脚本会整块替换旧托管块，移除已退役的 v1、v2、v3.6、v3.7。'
  Write-Host '  未安装：精简·混合 v3.5 balance、自适应混合展示层与 R2b 纠错、计划模式组件、旧 ID 兼容层、glob/grep 只读并发、fl-bash。'
  Write-Host '  上述功能仅随插件卡提供，如需完整功能请先卸载脚本预设，再运行：'
  Write-Host "    dsh plugin --profile $Profile add github:LarryE135/dsh-flash-presets#v0.4.5-alpha2"
  Write-Host '    两者二选一：本脚本写过预设之后要改装插件卡，请先 -Uninstall（都装会被默认拒绝：预设会重复注册）。'
  Write-Host "  自检：dsh --profile $Profile --dump-config | Select-String 'id: preset-flash-lean-ptc-v3-5'"
  Write-Host "  体检：node scripts\doctor.mjs --profile $Profile   （版本/重复行/!!js/解析 一次过）"
  Write-Host "  卸载：powershell -NoProfile -File scripts\install.ps1 -Uninstall -Profile $Profile"
  if ($WithRuntime) { Install-Runtime }
  Prune-Backups
}

# -WithRuntime：只写 profile 级的 ptc-runtime 覆盖（plan-mode 组件不在脚本路径里）。
# 这块内容落在托管块之外，卸载时要单独撤掉（见 Uninstall-Modern）。
function Install-Runtime {
  Write-Host ""
  Write-Host "-- PTC 常驻运行时（profile 级）-----------------------"
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "  未找到 node，已跳过（不影响预设安装）。"
    return
  }
  $tune = Join-Path $here 'scripts\tune-runtime.mjs'
  if (-not (Test-Path -LiteralPath $tune)) { Write-Host "  未找到 tune-runtime.mjs，已跳过（不影响预设安装）。"; return }
  # --no-backup：Install-Modern 开头已经整份备份过，不必再留一份 .bak-tune-*
  # 以 tune-runtime 退出码为准（含 already 状态）：它已完成写入与 dump-config 校验（与 install.sh 对齐）
  $tr = Invoke-NodeSafe @($tune, '--apply', '--profile', $Profile, '--no-backup')
  $tuneRc = $tr.Code
  $tuneOut = if ($tr.Output) { $tr.Output.Trim() } else { '' }
  if ($tuneRc -eq 0) {
    $escapedProfile = [regex]::Escape($Profile)
    $profileSep = if ($Profile.Length -ge 12) { '\s*' } else { '\s+' }
    $alreadyPattern = '(?m)^\s*' + $escapedProfile + $profileSep + 'already(?:\s|$)'
    if ($tuneOut -match $alreadyPattern) {
      Write-Host "  ptc-runtime 已处于常驻模式（persistent-in-memory），无需重复写入。"
    } else {
      Write-Host "  已写入 ptc-runtime: persistent-in-memory（profile 级覆盖，对该 profile 的所有预设生效）"
      Write-Host "  改过配置需重启 dsh 才生效；卸载时会被一并撤掉。"
    }
  } else {
    Write-Host "  ⚠ 未能写入常驻运行时（退出码 ${tuneRc}）；预设不受影响，可手动跑 node scripts\tune-runtime.mjs --apply --profile $Profile"
    if ($tuneOut) {
      $tuneOut -split "`r?`n" | Select-Object -First 6 | ForEach-Object { Write-Host "    $_" }
    }
  }
}

# 我们自己的备份会随每次装卸累积（.bak-<时间戳> 与 .bak-tune-<时间戳>）：只保留最近 10 个，
# 且只动这两类命名 —— 用户自己的备份不碰（与 bash 版的 prune_backups 同一口径）。
function Prune-Backups {
  $dir = Split-Path -Parent $patch
  $mine = @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^cordis\.patch\.yml\.bak-(tune-)?\d{8}-\d{6}(-\d+)?$' } |
    Sort-Object LastWriteTime -Descending)
  if ($mine.Count -le 10) { return }
  $mine | Select-Object -Skip 10 | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
  }
}

function Uninstall-Modern {
  if (-not (Test-Path -LiteralPath $patch)) { Write-Host "缺少 ${patch}（无需卸载）"; return }
  Invoke-Merge @('--remove')
  Prune-Backups
  Write-Host '已移除托管块和安装器写入的常驻运行时覆盖'
}

if ($mode -eq 'modern') {
  if ($Uninstall) { Uninstall-Modern } else { Install-Modern }
} else {
  if ($Uninstall) { Uninstall-Legacy } else { Install-Legacy }
}
}
finally {
  # 无论正常退出还是 throw 均还原 DSH_HOME（见脚本顶部说明）。
  Restore-DshHome
}
