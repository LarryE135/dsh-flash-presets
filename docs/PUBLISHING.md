# 发布流程（npm + GitHub）

面向维护者。合入主分支后，先创建签名标签，再从该标签运行发布工作流。npm 复核通过后创建 GitHub Release，最后独立复查附件。

## 发版前必跑：`npm run verify:full`

`npm run verify` 是第一步（17 个检查串联：sync-lib / sync-fl-bash / compose-bundle-patch / verify-fl-bash-release / 核心行 / 会话兼容 / 升级与回滚 / YAML / 结构 / 文本审计 / 基准防泄漏 / 版本一致 / 兼容闸门 / 办公基准校验 / bash 3.2 / ps1 / 包完整性清单）。CI 还会跑 `selftest.sh`（断言 README 必须有 `### v<当前版本>` 小节）、`selftest-integration.sh`、装完再校验的 `verify-presets`、`alias-vs-config`、`verify-release-hygiene` 等
—— 0.3.2 就因只跑 `verify` 而两次「本地绿、CI 红」。

两步容易混：`lint-presets.mjs` 查的是**预设文本**（规则编号 / 缩进 / 自相矛盾 / 平台路径）加**代码块里的版本引用**与 `marketplace/plugin.json` 的版本；`package.json` / lock / 版本表 / 各文件 git tag 引用这类「版本真源」对账在 `verify-versions.mjs` 里。

**因此发版前（以及任何改版号、README 版本行、install 脚本 tag 引用的提交前）请跑：**

```bash
npm run verify:full
```

它按 `.github/workflows/verify.yml` 的检查顺序串起 16 步不依赖装 DSH 的检查（`node scripts/verify-all.mjs` 里 `run()` 的条数；其中 Windows x64 额外执行随包引擎字节与路径回归，Linux/macOS 运行其余 15 步）。
Windows/macOS 专属步骤、`plugin-tests`、`dsh-real`、`fl-bash-sandbox`、`integration` 和发版前可选的 `dsh-compat-extended`、`plugin-tests-node22` 仍由 CI 运行。
实机沙箱测试单独安装沙箱依赖。Windows 的 `fl-bash-sandbox` 必须通过。Linux 在 `dsh-real` 中复用独立插件回归编译的 `flash-sh`，沙箱测试失败仅供参考，引擎编译和宿主回归失败仍会阻止发布。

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
> **渠道**。`release.yml` 的 `dist_tag=auto` 和本地演练默认把预发布版指向 `next`、正式版指向 `latest`。需要明确渠道时，工作流使用 `dist_tag` 输入，本地演练使用 `NPM_DIST_TAG`。
> **0.3.1（2026-11-12）**：npm 已发（当时的 `latest` = 0.3.1，`gitHead` = `5d02bee`（孤儿提交，与 `04b889e` 同树））、tag `v0.3.1` = `04b889e`、GitHub Release 已发（18:03Z）。上一版正式版。
> 下表是 **0.3.0（2026-11-07）** 当时的记录，原样保留作对照。

| 通道 | 状态 | 证据（可复跑） |
|---|---|---|
| GitHub `main` | 已推 | `gh api repos/LarryE135/dsh-flash-presets/commits/main --jq .sha` |
| GitHub tag | 已推 | `git rev-parse --short v0.3.0` → `5449ecb`。发布后想把它移到带文档订正的提交，被仓库的 tag 规则集拒绝（`push --force` 报 repository rule violations），所以 tag 留在 `5449ecb`，订正在 `main`（`f6ec4d7`）上——**发 npm 时从 tag 检出**，保证 npm == Release == tag |
| GitHub Release | 已发，latest | 附件 `dsh-flash-presets-v0.3.0.zip`，sha256 与 `git archive v0.3.0` 一致 |
| npm | **已发**（2026-11-07） | `npm view dsh-flash-presets version` → 0.3.0；`gitHead` = `5449ecb`（= tag）；39 个文件 / 解包 613 629 B / shasum `c276c00d`（现查：`npm view dsh-flash-presets@0.3.0 dist.*`） |

历史版本 `0.0.0-stage` 是占位包，`0.3.3` 已弃用。请使用 README 列明的精确版本。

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

上面几步全绿再往下走。`prepublishOnly` 依次运行 `npm run verify`（17 项，包含 `compose-bundle-patch --check`）、`bench-release-checklist`、`verify-release-hygiene` 和 `selftest.sh`。**任何一步失败都会中止本地普通目录发布**。

> `prepublishOnly` 只能防误操作。直接上传 tarball 或传 `--ignore-scripts` 都可跳过生命周期脚本。`release.yml` 在两个作业中显式核查发布条件。强制认证由 npm 和 GitHub 的线上策略执行。

另外**人工过一遍文档陈述**：README 与 `docs/` 都在包里，脚本查不出"这句话还与事实相反"。发布前对照实测核一遍安装渠道、版本号、依赖写法、已知限制——0.2.2 → 0.2.3 就是因为 `docs/版本与兼容性.md` 还写着"npm 未发布"才需要重发。

## 2. 升版本号（**三处**必须一致：`version` / `publishedVersion` / README「当前版本」）

```bash
npm version patch --no-git-tag-version      # package.json
```

准备正式发布时运行 `node scripts/sync-published-version.mjs`。它会更新 `publishedVersion`、市场清单、安装命令，以及 `README.md`、`README.en.md` 和 `README.ru.md` 顶部的主包版本。同步后核对三份版本行，计划模式和 fl-bash 的版本按实际依赖填写。

```html
<p><sub>当前版本：vX.Y.Z · 计划模式 1.0.0 · 内置 fl-bash A.B.C · 要求 DSH &gt;=0.2.1-rc.5</sub></p>
<p><sub>Current version: X.Y.Z · Plan Mode 1.0.0 · fl-bash A.B.C · Requires DSH &gt;=0.2.1-rc.5</sub></p>
<p><sub>Текущая версия: X.Y.Z · Режим планирования 1.0.0 · fl-bash A.B.C · Требуется DSH &gt;=0.2.1-rc.5</sub></p>
```

`verify-versions.mjs` 会核对三份 README 的版本和语言导航。`selftest.sh` 和发布脚本仍从中文 `README.md` 读取版本。CI 在解包后逐一比对三份文件。

在 `docs/CHANGELOG.md` 和三份 README 的版本历史中补充本次变更，并更新已经发布的功能说明。运行 `node scripts/sync-checksums.mjs` 后，按上文执行全量校验。

## 3. 核实发布权限

截至 2026-12-28，`0.4.5` 已经在 npm 上。工作流演练的 OIDC 认证失败，随后手工发布。该版本的 npm `gitHead`、安装包内容与 `v0.4.5` 一致，缺少 npm provenance，标签未签名。未观察到成功实发的 `release.yml` 运行。不能用后来的流程为旧包补记证明。

**新流程启用前须由维护者核实线上策略**。提交本仓库的文件不会配置这些权限。

- 在 [GitHub 部署环境](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) 中为 `release` 配置必需审批人，部署规则只允许 **Tag** 类型的 `v*`，禁止分支部署。确认有合适的审批人可以完成操作。工作流在进入该环境前先检查设置。
- 启用 `freeze released tags` 规则集（当前 ID `26697084`），禁止更新和删除 `refs/tags/v*`。更换规则集时同步更新核验器与测试。
- 在 [npm Trusted Publisher](https://docs.npmjs.com/trusted-publishers/) 配置 `LarryE135/dsh-flash-presets`、工作流 `release.yml` 和环境 `release`。核实可信发布可用后，在包设置中要求双因素认证并禁用传统令牌发布，清理不再需要的发布凭据。工作流只使用 OIDC，不读取仓库或环境中的 npm 令牌。
- 运行 `node scripts/verify-release-hygiene.mjs --policy` 只读检查 GitHub 设置。设置缺失、权限不足或查询失败都会阻止新流程。npm 的发布者绑定和可用凭据仍需在 npm 端核实。

## 4. 在通过检查的提交上签名并演练

确认当前是已合入 `origin/main` 的干净提交，已配置 Git 签名并在 GitHub 登记对应的公钥。核实新版本号未被发布。**不要重新打旧标签**。

```bash
tag="v$(node -p 'require("./package.json").version')"
git tag -s "$tag" -m "$tag"
git verify-tag "$tag"
git push origin "refs/tags/$tag"
gh workflow run release.yml --ref "$tag" -f tag="$tag" -f dry_run=true
```

派发引用必须与输入标签相同。第一阶段没有 OIDC 写权限，检查标签对象、GitHub 签名验证结果、提交、CI、版本顺序、预设和上游二进制，并生成及核验试打包附件的 `SHA256SUMS.txt`。第二阶段使用已锁定的提交，在 `release` 环境审批后运行。试运行可能交换 OIDC 令牌，演练成功也不能证明包已上传。

本地 `bash scripts/publish-npm.sh --dry-run` 只试打包，不验证 GitHub 身份。`ALLOW_MANUAL_PUBLISH` 不再允许实发。遇到代理、认证或权限失败应修复原因，避免手工上传。

## 5. 正式发布与复核

检查同一标签的演练结果和审批记录。仅在确认需要正式发布时执行一次。

```bash
gh workflow run release.yml --ref "$tag" -f tag="$tag" -f dry_run=false
```

工作流使用 npm ≥ 11.5.1 和 `--provenance`。上传前后核对远端标签对象与提交，随后从官方 registry 查询版本、渠道、`gitHead`、SLSA v1 证明和安装包。`verify-published.mjs` 检查证明中的仓库、工作流、标签、提交、包名和 SHA-512，并在提供 `--tarball` 时逐文件比对。检查证明内容与签名字段不能替代消费者在安装项目中执行 `npm audit signatures` 验签。

如果上传后复核失败，**先查询 registry，禁止盲目重发**。可在同一份干净的标签检出中单独复核，指定渠道时带上相同的 `--tag` 参数。

```bash
mkdir -p dist
npm pack --ignore-scripts --pack-destination dist
node scripts/verify-published.mjs --version "${tag#v}" --tarball "dist/dsh-flash-presets-${tag#v}.tgz"
```

## 6. 建 GitHub Release

npm 复核通过后，准备说明文件并运行 `RELEASE_NOTES=/path/to/notes.md bash scripts/publish.sh`。Windows 可执行 `.\scripts\publish.ps1 -NotesFile notes.md`。请把说明文件放在工作区外，保持检出干净。两种脚本都重新打包比对，使用 registry 原包作为安装附件，并为它和 Git 标签 ZIP 生成 `SHA256SUMS.txt`。ZIP 由 `git archive` 生成，按 `.gitattributes` 排除了 `plugins/`。查看完整源码和测试请检出标签。

若 npm 上线后主线已有新提交，可在对应标签的干净检出中补建 GitHub Release。脚本要求该提交仍在 `origin/main` 历史中，远端标签指向同一提交，并复核 npm 上该版本的 `gitHead` 和来源证明。补建时渠道可以已经前进，显式传入的 `NPM_DIST_TAG` 仍须匹配。

当标签仍在主线顶端时，仅制作 GitHub Release 可显式使用 `ALLOW_MISSING_NPM=1`。它跳过 npm 上线、证明和包比对检查。`ALLOW_RELEASE_DIFF=1` 只跳过附件比对，`ALLOW_UNKNOWN_CI=1` 放行缺失或未完成的 CI 记录。发布脚本会将启用的例外附到 Release 正文，保留原始说明文件。这些选项无法授权工作流上传 npm。

### 插件（`dsh-plan-mode-ui`）不单独建 Release

插件版本号（`dsh-plan-mode-ui` 当前 `1.0.0`，见 `plugins/plan-mode-ui/package.json`；与 fl-bash 插件 `plugins/flash-sh` 的 1.2.7 无关）独立演进，但**发布面跟着主版本走**：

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

## 7.5 0.2.6 起：插件与本包一起发

主包已包含计划模式插件。安装脚本的 `--with-plan-mode` 保留为 `--with-runtime` 的兼容别名，管理 `ptc-runtime` 常驻块。升级前先移除旧的独立 `dsh-plan-mode-ui`，避免重复实例。如需向老用户提供独立附件，先执行 `npm test --prefix plugins/plan-mode-ui` 和 `node scripts/pack-plugin.mjs`，再按上节上传到同一 Release。

## 8. 发布后验证（建议每次都做）

```bash
# a) Linux 从完整的主线检出复查当前 latest
bash scripts/audit-published.sh

# b) 临时目录中验证安装
(
  set -eu
  export DSH_HOME="$(mktemp -d)"
  trap 'rm -rf "$DSH_HOME"' EXIT
  dsh plugin --profile web add "dsh-flash-presets@${tag#v}"
  dsh --profile web --dump-config | grep -c 'id: preset-'
  dsh --profile web --dump-config | grep -c '^- id: flash-presets$'
)
```

预期：6 行（DSH 0.2.x）或 7 行（DSH 0.3.0+）预设、1 行 `flash-presets`（0.3.2 及以前是 `flash-presets-alias`）。**注意** `verify-presets.mjs` 的第二层（安装层）针对的是 `scripts/install.sh` 写的托管块；0.3.4 起它认得插件卡安装（profile 的 `dsh.profile.bundles` 含本包且没有托管块时跳过托管块与 PTC 展示层两项，不判失败），插件卡的安装层仍以 `doctor` 与 `dump-config` 为准。

独立巡检工作流 `audit-published.yml` 每周和手动运行，检查 npm `latest` 与同名标签、GitHub 两个附件、清单和重新打包结果。仅对 `0.4.5` 和其固定提交同时命中的历史例外，打印缺少来源证明的警告并核对内容。新版本按严格流程检查。预发布版若未指向 `latest`，用第 5 节的命令单独核实。

另查 npm 包页面是否显示当前 README。可用 `tar -tzf` 确认上传的安装包内有 `package/README.md`，并区分包内容和页面展示问题。

## 版本语义

- **patch**（0.2.1 → 0.2.2）：修 bug、改文档、发 npm。
- **minor**（0.2 → 0.3）：新增预设或改变预设的默认取值。
- **major**：不兼容的安装形态变更（如再次回到目录式）。
