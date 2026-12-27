# 发布流程（npm + GitHub）

面向维护者。仓库改动 → 自检 → 发 npm → 打标签 → 建 Release → 收尾。每一步都写明了**为什么**和**实测踩过的坑**。

## 发版前必跑：`npm run verify:full`

`npm run verify` 是第一步（17 个检查串联：sync-lib / sync-fl-bash / compose-bundle-patch / verify-fl-bash-release / 核心行 / 会话兼容 / 升级与回滚 / YAML / 结构 / 文本审计 / 基准防泄漏 / 版本一致 / 兼容闸门 / 办公基准校验 / bash 3.2 / ps1 / 包完整性清单）。CI 还会跑 `selftest.sh`（断言 README 必须有 `### v<当前版本>` 小节）、`selftest-integration.sh`、装完再校验的 `verify-presets`、`alias-vs-config`、`verify-release-hygiene` 等
—— 0.3.2 就因只跑 `verify` 而两次「本地绿、CI 红」。

两步容易混：`lint-presets.mjs` 查的是**预设文本**（规则编号 / 缩进 / 自相矛盾 / 平台路径）加**代码块里的版本引用**与 `marketplace/plugin.json` 的版本；`package.json` / lock / 版本表 / 各文件 git tag 引用这类「版本真源」对账在 `verify-versions.mjs` 里。

**因此发版前（以及任何改版号、README 版本行、install 脚本 tag 引用的提交前）请跑：**

```bash
npm run verify:full
```

它按 `.github/workflows/verify.yml` 的检查顺序串起 16 步不依赖装 DSH 的检查（`node scripts/verify-all.mjs` 里 `run()` 的条数；其中 Windows x64 额外执行随包引擎字节与路径回归，Linux/macOS 运行其余 15 步）。
Windows/macOS 专属步骤、plugin-tests、装 DSH 后的 `dsh-real` / `fl-bash-sandbox` / `integration`（以及发版前可选手动触发的 `dsh-compat-extended` / `plugin-tests-node22`）仍只在 CI 跑。

## 0. 前置

- 使用包含完整 Git 历史和标签的工作区，先经 PR 合入 `main`，再把本地 `main` 与 `origin/main` 对齐。
- Node ≥ 22.15（与 `package.json#engines.node` 对齐）、npm ≥ 10。Bash 脚本支持 Git Bash、WSL 和 macOS。Windows 也可用 `scripts/publish.ps1` 发布 GitHub Release。
- 在运行脚本的环境分别确认 Git、GitHub CLI 和 npm 的凭据。跨 Windows 与 WSL 操作时，两边的凭据和路径可能不同。请勿把 token 写进仓库或聊天记录。
- 本地发布和 Actions 都检查标签提交的 `verify.yml` 记录。至少要有一次成功的 `push` 或 `workflow_dispatch` 全平台检查，且没有未完成或失败的运行。仅通过 PR 检查不足以发布。本地 `ALLOW_UNKNOWN_CI=1` 可跳过缺失或未完成的记录。已知失败、格式错误、分页计数不一致、记录重复或截断都会阻止发布。跳过 CI 检查不会跳过 Release 附件比对。

## 0.5 历史发布状态（0.3.0 / 0.3.1 / 0.3.2 / 0.3.3）

> **0.4.1（2026-12-12）**：GitHub Release 提供 `.tgz` 和源码 `.zip`（内置 `fl-bash` 1.0.4）。npm 单独发布。实际 npm 版本以 `npm view dsh-flash-presets version` 为准。
>
> 以下保留 0.3.2 / 0.3.3 历史发布记录以供核对（**0.3.3 是误发版本**：原计划按 0.3.2 发布，`package.json` 被写成 0.3.3 且已 `npm publish`，tag `v0.3.3` = `54fc895`。处置：0.3.2 追认为正式版，tag 移到 `ea8c3d8` 后重发，0.3.3 已 `npm deprecate` 并删除 GitHub Release `v0.3.3`）。
> **历史残留 dist-tag 记录**：`restore032` → 0.3.2（2026-11-17 追认 0.3.2 时用它绕过「新版本号低于已发布最高版本」的限制）**已于 2026-12-25 清理，当前 npm 仅保留 `latest`**。（切勿再写回已 `deprecate` 的 `0.3.3`，registry 会以 E403 拒绝覆盖）。
> **预发布 dist-tag 策略**：`.github/workflows/release.yml` 与 `scripts/publish-npm.sh` 对带预发布后缀的版本（如 `-alpha` / `-rc`）默认发布到 `next`；如需另行指定渠道，可在 `scripts/publish-npm.sh` 中通过 `NPM_DIST_TAG` 显式覆盖（或按发版决策调整工作流 `dist-tag`）。当预发布版升为 `latest` 或正式版取代后，及时移除不再使用的预览 dist-tag，避免文档或用户误用过期渠道。
> **0.3.1（2026-11-12）**：npm 已发（当时的 `latest` = 0.3.1，`gitHead` = `5d02bee`（孤儿提交，与 `04b889e` 同树））、tag `v0.3.1` = `04b889e`、GitHub Release 已发（18:03Z）。上一版正式版。
> 下表是 **0.3.0（2026-11-07）** 当时的记录，原样保留作对照。

| 通道 | 状态 | 证据（可复跑） |
|---|---|---|
| GitHub `main` | 已推 | `gh api repos/LarryE135/dsh-flash-presets/commits/main --jq .sha` |
| GitHub tag | 已推 | `git rev-parse --short v0.3.0` → `5449ecb`。发布后想把它移到带文档订正的提交，被仓库的 tag 规则集拒绝（`push --force` 报 repository rule violations），所以 tag 留在 `5449ecb`，订正在 `main`（`f6ec4d7`）上——**发 npm 时从 tag 检出**，保证 npm == Release == tag |
| GitHub Release | 已发，latest | 附件 `dsh-flash-presets-v0.3.0.zip`，sha256 与 `git archive v0.3.0` 一致 |
| npm | **已发**（2026-11-07） | `npm view dsh-flash-presets version` → 0.3.0；`gitHead` = `5449ecb`（= tag）；39 个文件 / 解包 613 629 B / shasum `c276c00d`（现查：`npm view dsh-flash-presets@0.3.0 dist.*`） |

**npm 认证现状（2026-11-17 复核）**：认证书在 `~/.npmrc` 的 `//registry.npmjs.org/:_authToken=…`（granular token，勾了 Bypass 2FA），`npm whoami` 能正常返回用户名 —— 所以发布前先跑一次 `npm whoami` 确认登录态还在，别凭记忆假设。2026-11-07 那次 `E401 Unauthorized` 是旧 token 失效的现场记录（当时 Windows 侧 `%USERPROFILE%` 下也没有 `.npmrc`），现在不是常态；真报 E401 就说明 token 过期或被删，按 §3 重建 token 写回 `~/.npmrc` 再发。只有走网页授权（账号用 PIN、没有 TOTP）时，非 TTY 里 `npm publish` 才会以 `EOTP` 失败、授权 URL 被脱敏成 `***`，那种情形只能人在真终端做（见坑 1）。

## 0.6 本机的代理与网络（2026-11-07 实测，供发布时排障）

这台机器同时跑着两套代理，互不相干：

| 出口 | 监听 | 说明 |
|---|---|---|
| v2rayN（xray 核心） | `127.0.0.1:10808` | HTTP 与 SOCKS 同一端口都能用；**Windows 系统代理就是它**（`ProxyEnable=1`、`ProxyServer=127.0.0.1:10808`） |
| Clash Verge（verge-mihomo） | `127.0.0.1:7897` | WSL 里这些进程的 `http_proxy` / `https_proxy` 指向它 |

WSL 是 `networkingMode=mirrored` + `autoProxy=true`，所以 WSL 里的 `127.0.0.1` 就是 Windows 的 `127.0.0.1`；
但环境变量里写的是 7897（Clash）而不是 Windows 系统代理的 10808 —— 那是 WSL 启动那一刻的快照，后来系统代理换成 v2rayN 也不会跟着变。

**实测结论**：`api.github.com`、`github.com`、`registry.npmjs.org`、`raw.githubusercontent.com` 在「直连 / 7897 / 10808」三条路上都返回 200，
所以发布流程不需要为了网络去改全局代理；`gh.exe` 偶发的 `TLS handshake timeout` 是代理链路瞬时抖动（重试即可），不是配置错。

**按需桥接（都不动全局配置）**：

```bash
# 单条命令走 v2rayN；其它命令照常（不 export、不写 ~/.bashrc）
HTTPS_PROXY=http://127.0.0.1:10808 HTTP_PROXY=http://127.0.0.1:10808 gh run list

# 单条命令绕开代理（国内镜像、本来就直连的地址）
curl --noproxy '*' https://registry.npmmirror.com/dsh-flash-presets
npm view dsh-flash-presets version --noproxy=registry.npmmirror.com

# 只给 GitHub 这一个 URL 配 git 代理（不要用 git config --global http.proxy）
git config --global http.https://github.com.proxy http://127.0.0.1:10808
git config --global --unset http.https://github.com.proxy   # 用完撤掉
```

**发版脚本已经按这个口径接好**：`scripts/publish.sh` 的 `gh_()` 与 `scripts/publish.ps1` 的 `Invoke-Gh` 默认给 gh 加 `HTTPS_PROXY=http://127.0.0.1:10808`（可用环境变量 `GH_PROXY` 覆盖），并且先探测 10808 —— 端口没人监听就退回继承环境，不会因为 v2rayN 没开把发布弄断。`git push` / `npm` 等其它命令不受影响；`selftest.sh` 有两条断言锁住这个行为（含用假 gh 验证环境前缀随端口切换）。

**不要做的事**：把 `http_proxy` 写进 `~/.bashrc` / `/etc/environment`（会让本来直连的地址也失效）；
改 `.wslconfig` 的 `networkingMode` / `autoProxy`；给 Windows 加 TUN —— 三者都会把「按需」变成「全局」。

## 1. 改预设并重新合成

`presets/*.patch.yml` 是源，`cordis.patch.yml` 是合成产物（bundle 实际加载的是后者）。

```bash
npm run build      # 由 presets/* 重新合成 cordis.patch.yml
npm run check      # 断言合成结果与 presets/ 一致（CI 同款）
npm run verify     # 执行 17 项校验
bash scripts/selftest.sh
```

上面几步全绿再往下走。`prepublishOnly` 会把整条链（`npm run verify` 的 17 步 + `compose-bundle-patch --check` + `bench-release-checklist` + `verify-release-hygiene` + `selftest.sh`）再跑一遍，**任何一步失败都会中止本地普通目录发布**。

> 正式发布优先使用 `.github/workflows/release.yml`。`--ignore-scripts` 和直接发布 tarball 都会跳过 `prepublishOnly`，因此工作流的 `verify`、`publish-npm` 两个作业与 `scripts/publish-npm.sh` 的实发路径均直接运行 `node scripts/verify-release-hygiene.mjs --publish`。远端版本标签必须指向干净的当前提交，若有本地标签也要一致。npm 上的发布权限由 Trusted Publisher 和令牌配置控制。

另外**人工过一遍文档陈述**：README 与 `docs/` 都在包里，脚本查不出"这句话还与事实相反"。发布前对照实测核一遍安装渠道、版本号、依赖写法、已知限制——0.2.2 → 0.2.3 就是因为 `docs/版本与兼容性.md` 还写着"npm 未发布"才需要重发。

## 2. 升版本号（**三处**必须一致：`version` / `publishedVersion` / README「当前版本」）

```bash
npm version patch --no-git-tag-version      # package.json
```

同时把 `README.md` 与 `README.en.md` 顶部版本行改掉：

```html
<p><sub>当前版本：vX.Y.Z · 计划模式 1.0.0 · 内置 fl-bash A.B.C · 要求 DSH &gt;=0.2.1-rc.5</sub></p>
<p><sub>Current version: X.Y.Z · Plan Mode 1.0.0 · fl-bash A.B.C · Requires DSH &gt;=0.2.1-rc.5</sub></p>
```

**为什么两处**：`selftest.sh` 会从 README 解析版本去校验 `publish.sh` 取到的 tag，`verify-presets.mjs` 也会断言 README 里的版本串。漏改一处就报 `校验器未断言 vX.Y.Z`。

并在 `docs/CHANGELOG.md` 与 README 的「版本历史」各加一段——Release 正文就是从这里摘的。

## 3. 准备发布凭据

npm 现在**强制要求发布时存在 2FA**。三种情况：

| 账号状态 | 做法 |
|---|---|
| 已开 2FA | `npm publish --otp=123456`（验证码 30 秒过期） |
| 未开 2FA | 网页建 **Granular Access Token + Bypass 2FA**，短期用 |

建 token 的要点（<https://www.npmjs.com/settings/~/tokens>）：

- Permissions: **Read and write (publish and stage)**，`stage only` 发不出去。
- Expiration: **7 days**。
- Packages: 首版发布前包还不存在，下拉里选不到 → 只能 **All packages**；发过之后回来改成只限 `dsh-flash-presets`。
- 勾 **Bypass two-factor authentication (2FA)**。

仅在需要本地应急发布时，显式设置 `ALLOW_MANUAL_PUBLISH=1`。下面的示例使用临时凭据。脚本会在退出时删除临时配置并保留现有 `~/.npmrc`。

```bash
# 先试运行。使用权限为 0600 的令牌文件，避免命令行历史记录令牌。
NPM_TOKEN_FILE="/path/to/npm-token.txt" bash scripts/publish-npm.sh --dry-run

# 本地应急发布
ALLOW_MANUAL_PUBLISH=1 NPM_TOKEN_FILE="/path/to/npm-token.txt" bash scripts/publish-npm.sh
```

若已有可用的本机 npm 凭据，可以省略 `NPM_TOKEN_FILE`。脚本会先用 `npm whoami` 验证登录状态。

> 请勿将令牌写进仓库、命令行历史或聊天记录。

## 4. 发布

先按 §5 打标签并推送到 `origin`，再通过 `release.yml` 试运行。若需本地应急发布，按 §3 的命令执行。脚本会核对标签、工作树和 CI，并在已有同版 GitHub Release 时逐文件比对附件。

使用 `NPM_TOKEN` 或 `NPM_TOKEN_FILE` 时，脚本会将令牌写入本次发布专用的临时 npm 配置，移除子进程环境中的令牌变量，并在退出时清理配置。若已有同版 Release 附件，先用 `npm pack --ignore-scripts` 比对内容，避免提前改写生成文件。只有显式设置 `ALLOW_RELEASE_DIFF=1` 才会跳过附件查询、下载和比对。发布后脚本会在同一超时窗口内轮询 npm 官方 registry 的版本和 dist-tag。

先跑一次试发布（不改 registry，但会执行全部前置守卫与 `prepublishOnly` 整条链）：

```bash
bash scripts/publish-npm.sh --dry-run  # 推荐：完整跑前置守卫 + npm publish --dry-run
npm publish --dry-run                  # 或单独本地试打包：看 total files 与 shasum（dry-run 不触发手工发版阻断）
ALLOW_MANUAL_PUBLISH=1 npm publish --otp=<6 位码>  # 紧急本地兜底；正式发布请优先走 .github/workflows/release.yml（OIDC provenance）
```

成功标志：`+ dsh-flash-presets@X.Y.Z`。**发布不可逆**（72 小时内可 unpublish），所以 `--dry-run` 那一步不要跳。
`--dry-run` 打出来的 `total files` / `package size` / `shasum` 就是 `npm view dsh-flash-presets dist.fileCount dist.unpackedSize dist.shasum` 该对上的值。

**发完核对已发布版本号**：正常流程里 `publishedVersion` 在发版提交里就已经改成新号（`publish-npm.sh` 会断言它等于 `version`），所以这一步应为空操作；只有在补发/回滚时才需要它把白名单拉回来：

```bash
node scripts/sync-published-version.mjs   # 把 package.json 的 publishedVersion 写成当前 version
```

### 坑 1：网页授权流程在非交互 shell 里根本走不完（2026-11-06 实测）

账号用 passkey / 电脑 PIN 登录时没有 6 位 TOTP，走的是网页授权：npm 打印 `https://www.npmjs.com/auth/cli/<secret>`，
浏览器里用 PIN 批准后 npm 取回一个短期 token。实测（npm 11.17.0 / node 24.19）在**非 TTY** 的 shell 里：

- `npm publish` 直接以 `npm error code EOTP` 退出，不会去轮询；
- 那条 auth URL 被替换成 `***`，`~/.npm/_logs/` 的 debug 日志里也没有（所以 agent / CI 连“把链接转给人”都做不到）；
- EOTP 之后 registry 没有任何半成品（`npm view dsh-flash-presets version` 仍是上一版）。

两条可行路径：

| 做法 | 谁来做 | 说明 |
|---|---|---|
| 在**真终端**里跑 `npm publish` | 本人 | 有 TTY 才会打印真实 URL，浏览器用 PIN 批准即可 |
| 建 **Bypass 2FA** 的 granular token 写进 `~/.npmrc` | 本人 | 之后 agent/CI 可 `npm publish`；token 不要进聊天、不进仓库 |
| `npm publish --otp=<6 位码>` | 已开 TOTP 的账号 | 本机账号没有 TOTP，不适用 |

### 坑 2：会多出一个 `0.0.0-stage` 版本

首次用网页授权失败时，registry 上会留下一个 339 字节的空壳版本 `0.0.0-stage`（tarball 解压报 `Invalid checksum for TAR header`）。版本一旦发布删不掉，只能标废弃：

```bash
npm deprecate dsh-flash-presets@0.0.0-stage "staging placeholder; install <latest>"
```

### 坑 3：发布后立刻查不到

- **registry CDN 有缓存**：刚发完时 `npm view dsh-flash-presets version` 与直接请求 `https://registry.npmjs.org/dsh-flash-presets/latest` 都可能短时命中 CDN 边缘缓存；应使用 `npm view dsh-flash-presets@X.Y.Z version --prefer-online --registry=https://registry.npmjs.org/` 或 `node scripts/verify-published.mjs` 轮询直查目标版本与 `dist-tags`。
- **pnpm 元数据缓存**：刚发完就 `dsh plugin add dsh-flash-presets` 可能解析到上一个版本，用 `@X.Y.Z` 明确指定，或 `pnpm store prune` 后再装。
### 坑 4：profile 里会留下 pnpm 的 `minimumReleaseAgeExclude`

安装时 pnpm 11 会在该 profile 的 `pnpm-workspace.yaml` 里追加 `dsh-flash-presets@X.Y.Z`，**`dsh plugin remove` 不会清掉它**。这行由 pnpm 写入、不属于本包，也不影响配置合成——写文档时不要把"卸载无残留"说成绝对。

- 判断"到底发出去没有"最硬的证据：再 `npm publish` 一次，若报 `cannot publish over the previously published versions: X.Y.Z`，说明版本真实存在。

## 5. 打标签 + 推送

```bash
# 先经 PR 合并，确认 main 上的全平台检查通过
git switch main
git pull --ff-only origin main
TAG=vX.Y.Z
git tag -a "$TAG" -m "$TAG 版本说明"
git push origin "$TAG"
```

远端确认：`git ls-remote --tags origin | grep vX.Y.Z`。

## 6. 建 GitHub Release

从 `docs/CHANGELOG.md` 提取本次版本说明并保存到工作区外。默认先确认 npm 已生效。若先建 GitHub Release，设置 `ALLOW_MISSING_NPM=1` 或传入 PowerShell 的 `-AllowMissingNpm`，再按 §4 完成 npm 发布与附件比对。

```bash
RELEASE_NOTES=/tmp/notes.md bash scripts/publish.sh
```

脚本随同一个 Release 上传 `git archive` 生成的 `dsh-flash-presets-vX.Y.Z.zip`、`npm pack --ignore-scripts` 生成的 `dsh-flash-presets-X.Y.Z.tgz` 和这两个文件的 `SHA256SUMS.txt`。下载三份附件后，在同一目录运行 `sha256sum -c SHA256SUMS.txt` 可核对内容。校验清单不提供发布者身份认证。

### 插件（`dsh-plan-mode-ui`）不单独建 Release

插件版本号（`dsh-plan-mode-ui` 当前 `1.0.0`，见 `plugins/plan-mode-ui/package.json`；与 fl-bash 插件 `plugins/flash-sh` 的 1.2.3 无关）独立演进，但**发布面跟着主版本走**：

- **不打 `plan-mode-ui-*` tag**，也不单独建 Release。一旦打了，Releases 页会多出一条，
  而且按提交时间排序时它常常变成 `Latest`，把主版本顶下去（2026-10-31 实测踩过，已撤销）。
- 需要发插件时，**把打包产物（`.tgz` 或 `.zip`，文件名均不带 `v` 前缀：`dsh-plan-mode-ui-A.B.C.tgz` / `dsh-plan-mode-ui-A.B.C.zip`）作为主版本 Release 的附件**挂上去：

```bash
gh release upload vX.Y.Z dist/dsh-plan-mode-ui-A.B.C.tgz
# 若另附 zip 归档，文件名同样不带 v 前缀（与 scripts/verify-versions.mjs 对齐）：
# gh release upload vX.Y.Z dist/dsh-plan-mode-ui-A.B.C.zip
```

  并在正文里写一句「插件 `dsh-plan-mode-ui` A.B.C 见附件」。
- 插件源码在 `plugins/plan-mode-ui/`（`.gitattributes` 里 `export-ignore`，不进 npm 包），
  重新打包命令见下文 [§7.5](#75-026-起插件与本包一起发)（`node scripts/pack-plugin.mjs`，输出 `dist/dsh-plan-mode-ui-A.B.C.tgz`）。
- 有 `scripts/verify-release-hygiene.mjs` 守着这条约定，会在 `npm run verify:release`、`npm run verify:full`、`prepublishOnly` 以及 CI 的独立 Release 卫生检查步骤里运行。

## 7. 收尾：删 token

```bash
npm token list                          # 记下 id
npm token revoke <id>                   # 实测 403：CLI 删不掉
```

**必须去网页删**：<https://www.npmjs.com/settings/~/tokens>。bypass 2FA + 全包读写的 token 是长期凭证，发完即删；下次发版再临时建。

删掉后 `npm whoami` 失效是正常的。

## 7.5 0.2.6 起：插件与本包一起发

发布顺序固定为「先插件、再主包、最后 Release」，因为插件一旦上了 npm，主包 README 就能直接写
`dsh plugin add dsh-plan-mode-ui`（而不只是本地 tgz）：

```bash
# 0) 打包插件 + 自检（lib/ 下全部同步模块 + cordis.patch.yml、README.md、LICENSE、NOTICE.md、package.json）
node scripts/pack-plugin.mjs            # → dist/dsh-plan-mode-ui-A.B.C.tgz
npm test --prefix plugins/plan-mode-ui  # 54 个测试文件全跑（test/run.sh 遍历 test/*.mjs）

# 1) 插件先上 npm（需要 OTP；两个包用同一个 OTP 窗口内连发）
npm publish plugins/plan-mode-ui --otp <code> --access public

# 2) 主包
npm publish --otp <code>

# 3) 主版本 Release（正文写「插件 dsh-plan-mode-ui A.B.C 见附件」）
RELEASE_NOTES=/tmp/notes.md bash scripts/publish.sh

# 4) 插件产物作为同一 Release 的附件（不单独建 Release、不打 plan-mode-ui-* tag；文件名不带 v 前缀）
gh release upload vX.Y.Z dist/dsh-plan-mode-ui-A.B.C.tgz
# 若另附 zip：gh release upload vX.Y.Z dist/dsh-plan-mode-ui-A.B.C.zip

# 5) 核对：Releases / tags 里都不该出现 plan-mode-ui-*；两个包版本与文档一致
npm run verify:release && npm run verify:versions
```

0.2.6 起计划模式插件已并入主包：安装主包即带宿主与浏览器半边；安装脚本里的 `--with-plan-mode` 仅保留作 `--with-runtime` 的兼容别名（用于写入/移除 `ptc-runtime` 常驻块，不再安装或卸载独立计划模式插件）；
`dist/dsh-plan-mode-ui-*.tgz` 仍产出，供老用户单独装（升级须先 `dsh plugin remove dsh-plan-mode-ui`，否则同 id 双实例）。

## 8. 发布后验证（建议每次都做）

```bash
# a) registry 侧
curl -s https://registry.npmjs.org/dsh-flash-presets/latest | python3 -c "import sys,json;print(json.load(sys.stdin)['version'])"

# b) 真装一遍（临时 home，用完删）
dsh plugin --profile web add dsh-flash-presets@X.Y.Z
dsh --profile web --dump-config | grep -c 'id: preset-'        # 干净 profile：DSH 0.2.x = 6（两张卡 + 4 个内置），0.3.0+ = 7（两张卡 + 5 个内置）
dsh --profile web --dump-config | grep -c '^- id: flash-presets$' # 必须是 1（0.3.4 起别名层在这一行下面），否则旧会话打不开
rm -rf ~/.dsh/profiles/web

# b2) 与试发布时记下的数字对齐（0.2.9 的 dry-run：39 个文件；体积与 shasum 以当次输出为准）
npm view dsh-flash-presets dist.fileCount dist.unpackedSize dist.shasum
node scripts/sync-published-version.mjs      # publishedVersion 忘了跟进，lint 就拦不住旧版本号
```

预期：6 行（DSH 0.2.x）或 7 行（DSH 0.3.0+）预设、1 行 `flash-presets`（0.3.2 及以前是 `flash-presets-alias`）。**注意** `verify-presets.mjs` 的第二层（安装层）针对的是 `scripts/install.sh` 写的托管块；0.3.4 起它认得插件卡安装（profile 的 `dsh.profile.bundles` 含本包且没有托管块时跳过托管块与 PTC 展示层两项，不判失败），插件卡的安装层仍以 `doctor` 与 `dump-config` 为准。

```bash
# c) npm 页面内容（README 只在 publish 时刷新，必须单独核对）
curl -s https://registry.npmjs.org/dsh-flash-presets | python3 -c 'import sys,json;r=json.load(sys.stdin)["readme"];print(len(r));print("含基准节:", "DSH-Bench" in r);print("含 fl-bash:", "fl-bash" in r)'
```

README 是**发布那一刻的快照**：仓库改完不重新发布，npm 页面上就是旧内容（0.2.5 发布后仓库加了整节基准测试，npm 页面直到 0.2.6 才会变）。所以每次发版都要跑上面这条，确认 `含基准节: True`（README 有 `DSH-Bench` 那一节），否则说明发布的不是最新 README。

## 版本语义

- **patch**（0.2.1 → 0.2.2）：修 bug、改文档、发 npm。
- **minor**（0.2 → 0.3）：新增预设或改变预设的默认取值。
- **major**：不兼容的安装形态变更（如再次回到目录式）。

## 9. GitHub Actions OIDC + `npm publish --provenance` 自动化发布（推荐）

由于本包随包分发 Windows 可执行文件 `vendor/win32-x64/flash-sh.exe`，仓库已提供手动触发的 `.github/workflows/release.yml` 与上游校验脚本 `scripts/verify-fl-bash-release.mjs`：

1. **本地或 CI 校验随包 `flash-sh.exe` 与上游 `LarryE135/fl-bash` Release 一致性**：
   ```bash
   node scripts/verify-fl-bash-release.mjs --download-verify
   ```
   会自动核对包根与 `plugins/flash-sh` 两份 `flash-sh.exe`、两份 `.sha256`、`check-flash-sh.ps1`，并下载 `LarryE135/fl-bash` 对应 tag 的 Release 附件逐字节重算 SHA-256。
2. **首次启用 Trusted Publishing（OIDC，免长期密钥）**：
   - 在 npmjs.com 的 `dsh-flash-presets` → Settings → Trusted Publisher 绑定：Organization/User=`LarryE135`、Repository=`dsh-flash-presets`、Workflow=`release.yml`（或暂配置仓库 Secret `NPM_TOKEN` 作为回退）。
3. **发版操作**：
   - 先把带新版本号的提交经 PR 合并进 `main`、等 `verify.yml` 全绿，并推送 annotated tag `vX.Y.Z`；
   - 在 GitHub Actions 运行 **release** 工作流。先以 `dry_run=true` 演练门禁与上游 exe 下载核对。确认无误后再以 `dry_run=false` 签发带 SLSA provenance 证明的 npm 包。实发后自动复核版本、dist-tag、`gitHead` 和 `dist.attestations`，并从 npm 下载该版本与标签提交的打包结果逐文件比对。若复核失败，先调查 registry 上的内容，勿重复发布。
