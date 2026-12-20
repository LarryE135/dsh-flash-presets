<#
.SYNOPSIS
  把本仓库发布到 GitHub（核对 origin/main + 推 tag + 建 Release）。与 scripts/publish.sh 同口径、同守卫。
.DESCRIPTION
  需要 git 与 node；若安装了 GitHub CLI 并 gh auth login 过，可自动核对 CI、推 tag 并创建 Release。
  main 受分支保护，本脚本不推 main，只核对 tag 提交已在 origin/main 上。
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\publish.ps1 -DryRun
.EXAMPLE
  .\scripts\publish.ps1 -NotesFile notes.md -Title '0.4.0（正式版）'
#>
[CmdletBinding()]
param(
  [string] $GhUser = $(if ($env:GH_USER) { $env:GH_USER } else { 'LarryE135' }),
  [string] $Repo   = $(if ($env:REPO)    { $env:REPO }    else { 'dsh-flash-presets' }),
  [ValidateSet('public', 'private')]
  [string] $Visibility = 'public',
  [string] $Tag = $(if ($env:TAG) { $env:TAG } else { '' }),
  [string] $NotesFile = $(if ($env:RELEASE_NOTES) { $env:RELEASE_NOTES } else { '' }),
  [string] $Title = $(if ($env:RELEASE_TITLE) { $env:RELEASE_TITLE } else { '' }),
  [switch] $DryRun,
  [switch] $AllowUnknownCi,
  [switch] $AllowMissingNpm,
  # 远端地址与目标不一致时默认报错；确实要改写 origin 才加 -Force
  [switch] $Force
)

$ErrorActionPreference = 'Stop'
if ($env:DRY_RUN -eq '1') { $DryRun = $true }
if ($env:ALLOW_UNKNOWN_CI -eq '1') { $AllowUnknownCi = $true }
if ($env:ALLOW_MISSING_NPM -eq '1') { $AllowMissingNpm = $true }

# PowerShell 5.1 下 $ErrorActionPreference='Stop' 会把原生命令写 stderr 变成终止异常；
# 用本包装函数执行会向 stderr 输出的 git/gh/node 探测，再统一按 $LASTEXITCODE 判定。
function Invoke-NativeQuiet {
  param([scriptblock]$Script)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $Script 2>$null
  } finally {
    $ErrorActionPreference = $prev
  }
}

$repoDir = Split-Path -Parent $PSScriptRoot
Push-Location $repoDir
try {
  $remote = "https://github.com/$GhUser/$Repo.git"
  if (-not $Tag) {
    $m = Select-String -LiteralPath (Join-Path $repoDir 'README.md') -Pattern '当前版本：(v[0-9][0-9A-Za-z.-]*)' -Encoding UTF8 | Select-Object -First 1
    if ($m) { $Tag = $m.Matches[0].Groups[1].Value }
  }
  if (-not $Tag) { throw '无法从 README 解析当前版本，请显式传 -Tag' }
  $null = Invoke-NativeQuiet { git rev-parse -q --verify "refs/tags/$Tag" }
  if ($LASTEXITCODE -ne 0) {
    throw "本地没有标签 $Tag —— 请先提交并打标签：git tag -a $Tag -m '…'"
  }
  Write-Host "目标：$GhUser/$Repo（$Visibility），标签 $Tag"

  # ① 工作区必须干净
  $porcelain = @(git status --porcelain)
  if ($LASTEXITCODE -ne 0) { throw 'git status 失败' }
  if ($porcelain.Count -gt 0 -and ($porcelain -join '').Trim().Length -gt 0) {
    throw '工作区有未提交的改动（发布物必须与仓库一致）：先 git commit 或 git stash 再跑本脚本'
  }

  # ② package.json 的版本必须与标签一致
  $pkgObj = Get-Content -LiteralPath (Join-Path $repoDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $pkgVer = [string]$pkgObj.version
  if ($pkgVer -ne ($Tag -replace '^v', '')) {
    throw "package.json 版本（$pkgVer）与标签（$Tag）不一致：改完后重新打标签"
  }

  # ③ 标签必须正好指在 HEAD 上
  $headSha = (git rev-parse HEAD).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'git rev-parse HEAD 失败' }
  $tagCommit = (git rev-parse "$Tag^{commit}").Trim()
  if ($LASTEXITCODE -ne 0) { throw "git rev-parse $Tag^{commit} 失败" }
  if ($headSha -ne $tagCommit) {
    throw "标签 $Tag（$($tagCommit.Substring(0,7))）不是当前 HEAD（$($headSha.Substring(0,7))）：不要移动已发布的 tag，请升版本号重新打标签"
  }

  # 本机 GitHub 访问统一走 v2rayN 的 10808（可用 GH_PROXY 覆盖，自动解析自定义主机与端口）：
  # 只影响本进程环境，不改系统设置；代理不可达时照旧继承环境。
  $ghProxy = if ($env:GH_PROXY) { $env:GH_PROXY } else { 'http://127.0.0.1:10808' }
  function Invoke-Gh {
    $proxyHost = '127.0.0.1'
    $proxyPort = 10808
    try {
      $u = [uri]$ghProxy
      if ($u.Host -and $u.Port -gt 0) { $proxyHost = $u.Host; $proxyPort = $u.Port }
    } catch {}
    $probe = New-Object System.Net.Sockets.TcpClient
    $reachable = $false
    try { $reachable = $probe.ConnectAsync($proxyHost, $proxyPort).Wait(300) } catch { $reachable = $false }
    finally { $probe.Dispose() }
    if ($reachable) {
      $oldHttps = $env:HTTPS_PROXY; $oldHttp = $env:HTTP_PROXY
      $env:HTTPS_PROXY = $ghProxy; $env:HTTP_PROXY = $ghProxy
      try { & gh @args } finally { $env:HTTPS_PROXY = $oldHttps; $env:HTTP_PROXY = $oldHttp }
    } else { & gh @args }
  }

  # ③b 标签提交在 verify.yml 上的 CI 必须是绿的（fail-closed；与 publish.sh 同口径，原生 ConvertFrom-Json 兼容 PS 5.1）
  $gh = Get-Command gh -ErrorAction SilentlyContinue
  if ($gh) {
    $runsRaw = (Invoke-NativeQuiet { Invoke-Gh run list --workflow verify.yml --commit $tagCommit --limit 30 --json conclusion,status,event,name,createdAt,databaseId }) -join "`n"
    if ($LASTEXITCODE -eq 0 -and $runsRaw.Trim().Length -gt 0) {
      $ciRc = 0
      $ciMsg = ''
      try {
        $parsedRuns = $runsRaw | ConvertFrom-Json
        $runs = if ($null -eq $parsedRuns) { @() } elseif ($parsedRuns -is [System.Array]) { $parsedRuns } else { @($parsedRuns) }
        if ($runs.Count -eq 0) {
          $ciRc = 3; $ciMsg = 'empty'
        } else {
          $pending = @($runs | Where-Object { $_.status -ne 'completed' })
          if ($pending.Count -gt 0) {
            $statuses = @($pending | ForEach-Object { [string]$_.status } | Select-Object -Unique)
            $ciRc = 4; $ciMsg = 'pending:' + ($statuses -join ',')
          } else {
            $sorted = @($runs | Sort-Object @{ Expression = {
              if ($_.createdAt -is [DateTime]) { ([DateTimeOffset]$_.createdAt).ToUnixTimeMilliseconds() }
              elseif ($_.createdAt) { [DateTimeOffset]::Parse([string]$_.createdAt, [System.Globalization.CultureInfo]::InvariantCulture).ToUnixTimeMilliseconds() }
              else { 0 }
            }; Descending = $true }, @{ Expression = { [long]$_.databaseId }; Descending = $true })
            # [P2-3] 任何一个已完成的 run 红了都拦（与 publish.sh 同口径）：不能让后来一次更绿的 run 盖掉它；偶发的红 run 在 Actions 里 Re-run 变绿再发
            $red = $sorted | Where-Object { @('failure', 'timed_out', 'startup_failure', 'action_required', 'stale') -contains [string]$_.conclusion } | Select-Object -First 1
            $decisive = $sorted | Where-Object { @('skipped', 'neutral', 'cancelled') -notcontains [string]$_.conclusion } | Select-Object -First 1
            if ($null -ne $red) {
              $ciRc = 5; $ciMsg = 'bad:' + [string]$red.conclusion + ' (run ' + [string]$red.databaseId + ')'
            } elseif ($null -eq $decisive) {
              $ciRc = 6; $ciMsg = 'no-success'
            } elseif ([string]$decisive.conclusion -ne 'success') {
              $c = if ($decisive.conclusion) { [string]$decisive.conclusion } else { 'null' }
              $ciRc = 5; $ciMsg = 'bad:' + $c
            } else {
              $okRuns = @($sorted | Where-Object { [string]$_.conclusion -eq 'success' })
              $ciRc = 0; $ciMsg = [string]$okRuns.Count
            }
          }
        }
      } catch {
        $ciRc = 2; $ciMsg = 'invalid-json'
      }
      if ($ciRc -eq 0) {
        Write-Host "标签提交的 CI（verify.yml）：$($ciMsg.Trim()) 个 run 已通过（无红 run，最新已完成 run 为绿）"
      } elseif ($ciRc -eq 5) {
        throw "标签提交的 verify.yml CI 有未通过的 run（$ciMsg）：等 CI 全绿再发；偶发的红 run 请在 Actions 里 Re-run 变绿"
      } elseif ($AllowUnknownCi) {
        Write-Host "⚠ 标签提交的 verify.yml CI 状态未就绪（$ciMsg），已按 -AllowUnknownCi / ALLOW_UNKNOWN_CI=1 跳过"
      } else {
        throw "标签提交在 verify.yml 上未通过 CI 守卫（$ciMsg）：等 verify.yml 跑完变绿再发；确要跳过请传 -AllowUnknownCi"
      }
    } elseif ($AllowUnknownCi) {
      Write-Host '⚠ 查询标签提交的 verify.yml CI 失败，已按 -AllowUnknownCi / ALLOW_UNKNOWN_CI=1 跳过'
    } else {
      throw '查询标签提交的 verify.yml CI 状态失败（gh run list 出错）：确认 gh 已登录再重试，或传 -AllowUnknownCi'
    }
  } elseif ($AllowUnknownCi) {
    Write-Host '⚠ 没装 gh，无法核对标签 CI，已按 -AllowUnknownCi / ALLOW_UNKNOWN_CI=1 跳过'
  } else {
    throw '没装 gh，无法核对标签提交的 CI 是否绿：装 gh 并登录（gh auth login）后重试，或传 -AllowUnknownCi'
  }

  # ④ origin 检查与 origin/main 祖先核对（main 受分支保护，只经 PR 合入，不直推 main）
  $existing = (Invoke-NativeQuiet { git remote get-url origin })
  if ($LASTEXITCODE -ne 0 -or -not $existing) {
    git remote add origin $remote
    if ($LASTEXITCODE -ne 0) { throw "git remote add origin 失败" }
  } elseif ($existing.Trim() -ne $remote) {
    if (-not $Force) {
      throw "origin 指向 $existing，与目标 $remote 不一致。确认要改写请加 -Force，或先手工 git remote set-url。"
    }
    Write-Host "origin 由 $existing 改写为 $remote（-Force）"
    git remote set-url origin $remote
    if ($LASTEXITCODE -ne 0) { throw 'git remote set-url 失败' }
  }

  $null = Invoke-NativeQuiet { git fetch -q origin main }
  if ($LASTEXITCODE -ne 0) { throw '取不到远端 main（git fetch origin main 失败）：检查网络/凭据后重试' }
  $null = Invoke-NativeQuiet { git merge-base --is-ancestor origin/main HEAD }
  if ($LASTEXITCODE -ne 0) { throw '远端 main 有本地没有的提交：先 git pull --rebase origin main 再重试' }
  $ahead = ((Invoke-NativeQuiet { git rev-list --count 'origin/main..HEAD' }) -join '').Trim()
  if ($LASTEXITCODE -ne 0) { throw 'git rev-list origin/main..HEAD 失败' }
  if ($ahead -ne '0') {
    throw "本地有 $ahead 个提交不在 origin/main 上（main 受分支保护，直推会被拒）：请先经 PR 合入 main 再打 tag"
  }
  $null = Invoke-NativeQuiet { git merge-base --is-ancestor $tagCommit origin/main }
  if ($LASTEXITCODE -ne 0) {
    throw "标签 $Tag（$($tagCommit.Substring(0,7))）指向的提交不在远端 main 上：请勿发孤儿提交"
  }

  # ④b 与 publish.sh 对齐：远端已有的同名 tag 指向同一提交允许继续（publish-npm.sh 已推），指向别的提交一律拒绝
  $remoteLines = @(Invoke-NativeQuiet { git ls-remote --tags origin "refs/tags/$Tag" "refs/tags/$Tag^{}" })
  if ($LASTEXITCODE -ne 0) {
    throw "无法查询远端标签 $Tag（网络或权限问题）—— 查不到就不敢发"
  }
  $nonEmpty = @($remoteLines | Where-Object { $_ -and $_.Trim().Length -gt 0 })
  if ($nonEmpty.Count -gt 0) {
    $peeled = $nonEmpty | Where-Object { $_ -match '\^\{\}$' } | Select-Object -First 1
    $pick = if ($peeled) { $peeled } else { $nonEmpty[0] }
    $remoteCommit = ($pick -split '\s+')[0]
    if ($remoteCommit -eq $tagCommit) {
      Write-Host "✓ 远端标签 $Tag 已存在且指向本地同一提交（publish-npm.sh 推的），继续建 Release。"
    } else {
      throw "远端标签 $Tag 指向别的提交（$remoteCommit ≠ $tagCommit）—— 已发布的版本号不得复用，请升版本号后重新打标签"
    }
  }

  # ⑤ npm 必须先发（在推 tag 之前校验，避免 tag 推上去了却发现 npm 未上线）
  if (-not $AllowMissingNpm) {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
      throw '找不到 node，无法复核 npm 上是否已生效（确实不发 npm 请传 -AllowMissingNpm）'
    }
    $null = Invoke-NativeQuiet { & node scripts/verify-published.mjs --version $pkgVer --timeout 8 --quiet }
    if ($LASTEXITCODE -ne 0) {
      throw "npm 上查不到 $pkgVer（Release 会给出装不到的版本）：先跑 bash scripts/publish-npm.sh，或传 -AllowMissingNpm"
    }
    Write-Host "npm 侧已确认 $pkgVer 生效"
  }

  if ($NotesFile) {
    if (-not (Test-Path -LiteralPath $NotesFile) -or (Get-Item -LiteralPath $NotesFile).Length -eq 0) {
      throw "Release 说明文件不存在或为空：$NotesFile"
    }
  }

  Write-Host "前置守卫通过（版本 $pkgVer，标签在 origin/main 与 HEAD 上，远端标签未被移动）"
  if ($DryRun) {
    Write-Host 'DRY_RUN：全部前置守卫通过（含 CI / origin/main / 远端标签 / npm 检查），不推送、不建 Release。'
    return
  }

  if ($gh) {
    $null = Invoke-NativeQuiet { Invoke-Gh auth status }
    if ($LASTEXITCODE -ne 0) { throw 'gh 未登录，请先运行 gh auth login' }

    $null = Invoke-NativeQuiet { Invoke-Gh repo view "$GhUser/$Repo" }
    if ($LASTEXITCODE -ne 0) {
      Invoke-Gh repo create "$GhUser/$Repo" "--$Visibility" --description 'DSH agent presets tuned for token efficiency (精简·PTC v3 十三条 / v3 balance 三条)'
      if ($LASTEXITCODE -ne 0) { throw 'gh repo create 失败' }
    }

    git push origin $Tag
    if ($LASTEXITCODE -ne 0) { throw "git push $Tag 失败" }

    New-Item -ItemType Directory -Force -Path dist | Out-Null
    # 每次重打并清理旧附件，避免旧 zip 混入 Release
    Get-ChildItem -LiteralPath dist -Filter 'dsh-flash-presets-*.zip' -File -ErrorAction SilentlyContinue | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
    $zip = "dist\dsh-flash-presets-$Tag.zip"
    git archive --format=zip -o $zip $Tag
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $zip)) { throw "git archive 生成 $zip 失败" }

    $releaseTitle = if ($Title) { $Title } else { $Tag }
    $preArgs = if ($Tag -like '*-*') { @('--prerelease') } else { @() }
    if ($NotesFile) {
      Invoke-Gh release create $Tag $zip -R "$GhUser/$Repo" --title $releaseTitle --notes-file $NotesFile @preArgs
    } else {
      Write-Host '⚠ 没给 -NotesFile，Release 正文只写「见 README 版本历史」；发版后可在网页上补'
      Invoke-Gh release create $Tag $zip -R "$GhUser/$Repo" --title $releaseTitle --notes '见 README 版本历史' @preArgs
    }
    if ($LASTEXITCODE -ne 0) { throw 'gh release create 失败' }
    Write-Host "完成：https://github.com/$GhUser/$Repo"
  }
  else {
    throw '没有可用的 GitHub CLI（gh）。请安装并登录 gh（gh auth login）后重跑本脚本。'
  }
}
finally {
  Pop-Location
}
