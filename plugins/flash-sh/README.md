# fl-bash

> 0.1.x 的包名是 `dsh-flash-sh`、工具名 `flash_sh`、行 id `flash-sh-standalone`、环境变量 `DSH_FLASH_SH*`。现在统一叫 fl-bash：包名 `fl-bash`、工具名 `fl_bash`、行 id `fl-bash-standalone`、环境变量 `DSH_FL_BASH*`（旧环境变量名仍认，旧 spill 目录也照常清理）。底层解释器仍是 `flash-sh.exe`。

给 DeepSeek Harness（DSH）Windows 桌面端加一个可选的 **Bash 兼容 shell 工具 `fl_bash`**。

Windows 版 DSH 的预设里只有 pwsh，模型却最熟 Bash。本插件自带 `flash-sh.exe`（Rust 写的单文件 Bash 兼容解释器，源码开源于 [LarryE135/fl-bash](https://github.com/LarryE135/fl-bash)，
coreutils / grep / sed / awk / diff / find / xargs 都编在 exe 里，与 GNU 版的差异见下文「内置命令的已知差异」），**不依赖 Git Bash / WSL / MSYS2**。

两种装法，二选一即可（都装也没关系，见「与 dsh-flash-presets 同时安装」）：

- **随 dsh-flash-presets（推荐；需要 presets ≥ 0.3.4）**：presets 自带本包的实现与 exe（从这里逐字节同步），0.3.4 起已随 npm 正式发行，装好 presets
  就有**单独的组件 fl-bash**（组合包里默认开）；仅更早的 presets（≤ 0.3.2）需要下面的单独安装。
- **单独安装**：本包自己是一个组合包（一行 `fl-bash-standalone`，插件页标题 fl-bash），见下面「安装」。

- 工具名 `fl_bash`，**不占用** `bash` / `pwsh` / `run_code`。
- **默认关闭**：它会在你的电脑上执行命令，必须你显式打开。
- **只在 Windows x64 上激活**：`package.json` 声明 `os: ["win32"]`、`cpu: ["x64"]`，组合包声明 `dsh.bundle.platforms: ["win32"]`，
  运行时还要求 `process.arch === 'x64'`（桌面端插件跑在 Electron 进程里，arch 是该 Electron 构建的架构）。
  实测（Linux 宿主、pnpm 11.22.0）：`dsh plugin add fl-bash` 时 **pnpm 仍会把包装进 profile**（并不按 `os` / `cpu` 跳过或拒绝），
  随后 DSH 在组合包激活阶段以 `Bundle supports Host platforms win32` 拒绝激活，最终不会激活、不注册任何工具；
  装错了平台用 `dsh plugin --profile <p> remove fl-bash` 清理即可。
- 包内无运行时依赖、无安装脚本（不会触发 pnpm 的 `allowBuilds` 拦截）。

版本要求：DSH `>=0.4.0-rc.2`（`engines.dsh`，与 dsh-flash-presets 相同）。

## 安装

### 桌面端（推荐：插件页）

1. 把 `fl-bash-1.2.9.tgz` 放到一个**不会被删的固定位置**，例如 `C:\Users\<你>\dsh-plugins\fl-bash-1.2.9.tgz`。
2. 打开 DSH 桌面端 → 侧边栏 **插件** → **添加插件**，填 tgz 的**绝对路径**（插件管理器只接受绝对路径；
   `C:\...\fl-bash-1.2.9.tgz` 或 `file:C:\...\fl-bash-1.2.9.tgz` 都行）。
3. 装好后**完全退出并重启**桌面端（桌面 profile 只在启动时应用补丁层）。

> 命令行 `dsh plugin --profile desktop …` 在 npm 装的 `dsh` 上会被拒绝（"profile "desktop" is managed exclusively by the
> Electron application"），桌面 profile 只能由桌面端自带的管理器改。web / 自定义 profile 可以用
> `dsh plugin --profile web add C:\...\fl-bash-1.2.9.tgz`。

### 手动安装（插件页不可用时）

1. 完全退出桌面端。
2. 把 tgz 解压（里面是 `package/` 目录），把 `package` 整个复制成
   `%USERPROFILE%\.dsh\profiles\desktop\node_modules\fl-bash`（设置了 `DSH_HOME` 时用 `%DSH_HOME%\profiles\desktop\...`）。
3. 在 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml` 末尾加：
   ```yaml
   - insert:
       - id: fl-bash-standalone
         name: 'fl-bash'
         config:
           enabled: true
   ```
   （文件若只有 `[]`，先把 `[]` 删掉再加。）
4. 重启桌面端。

手动方式不经过 pnpm：之后插件管理器做任何安装 / 卸载时，pnpm 可能把这个"未登记"的目录当多余包清掉，届时重做第 2 步即可。

## 启用

二选一（优先级：环境变量 `DSH_FL_BASH`（旧名 `DSH_FLASH_SH` 仍认）＞ 补丁里的 `enabled` ＞ 默认关）：

**A. 改 profile 补丁（推荐）** —— 在 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml` 末尾追加：

```yaml
- id: fl-bash-standalone
  config:
    enabled: true
```

profile 补丁会**整体替换**这一行的 `config`（DSH 的 patch 语义），要保留别的字段（如 `timeoutMs`）就一起写上。改完重启桌面端。
桌面端设置页里的插件清单是只读的，没有能改插件 config 的表单；插件页的开关只改整行的 `disabled`，不改 `enabled`。

**B. 用户环境变量** —— PowerShell 执行 `setx DSH_FL_BASH 1`，然后**完全退出**桌面端（含托盘）再从开始菜单启动。
不要把 `DSH_FL_BASH` 写进 `.env`：DSH 启动器拒绝 `.env` 里出现任何 `DSH_*` 变量（会直接启动失败）。
`DSH_FL_BASH=0` 可以强制关闭。

## 配置项

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `false` | 总开关 |
| `binPath` | 包内 `vendor/win32-x64/flash-sh.exe` | 换用别的 flash-sh 可执行文件（也可用环境变量 `DSH_FL_BASH_BIN`）。相对路径在解析配置时按宿主工作目录转为绝对路径 |
| `timeoutMs` | `120000` | 普通前台和显式后台的默认总时限（毫秒）。到期终止进程树，退出码 124 |
| `maxTimeoutMs` | `600000` | 总时限上限，也是自动转后台模式下未指定单次 `timeoutMs` 时的总时限 |
| `promoteOnTimeout` | `false` | 允许 DSH 在前台等待到期时接管仍在运行的命令 |
| `foregroundWaitMs` | `90000` | 自动模式下等待前台结果的毫秒数，取值为 1 到 86400000 的整数 |
| `maxOutputBytes` | `30000` | stdout 和 stderr 各自的预览预算，最小 1 字节。按 UTF-8 边界保留头尾，省略提示另计。超出预算的原文按配额写入临时文件 |
| `encoding` | `utf-8` | 控制工具如何返回输出。默认校验 UTF-8，`raw` 返回原始字节。调用时的同名参数优先，只对本次生效 |
| `approval` | `sandboxed` | 何时请求你审批：`sandboxed`＝会话权限不是「完全访问」时（默认）；`read-only`＝只在会话为只读时；`off`＝从不（风险见下文） |
| `approvalMemory` | `session` | 退回模式按命令、操作和文件目标记忆。`off` 每次都问，包括只读命令 |
| `sandbox` | `auto` | `auto`＝有 DSH 沙箱（`ctx.sandbox`）时在沙箱里运行，审批对齐 DSH 原生 shell（见下文）；沙箱不可用时自动退回按命令审批。`off`＝始终按命令审批、不进沙箱。环境变量 `DSH_FL_BASH_SANDBOX=0` / `1` 覆盖 |
| `exitDrainGraceMs` | `400` | 根进程退出后的静默等待时间，单位为毫秒。收到新数据后重新计时。可用 `DSH_FL_BASH_EXIT_DRAIN_GRACE_MS` 覆盖 |
| `exitDrainMaxMs` | `2000` | 根进程退出后总共最多等待的毫秒数。可用 `DSH_FL_BASH_EXIT_DRAIN_MAX_MS` 覆盖。两个时间值的范围均为 0 到 600000，任一设为 0 或设置 `DSH_FL_BASH_EXIT_DRAIN=0` 时恢复原有的 `close` 等待机制 |
| `allowNonWindows` | `false` | 仅供开发验证：非 Windows x64 也注册（需配 `binPath`；或 `DSH_FL_BASH_ANY_PLATFORM=1`） |

`binPath` 写成空字符串等于没写（用内置 exe）。用环境变量 `DSH_FL_BASH_BIN` 换了 exe 时启动日志会写一行说明；
`binPath` 指向**非内置** exe 时启动日志打一条 warn 并附上它的 sha256，便于核对来源。
默认启用单预热待命进程（`flash-sh --standby`，仅对内置 exe 或版本 ≥ 0.1.9 的自定义 exe 生效，并在收到 `FSHR` 就绪握手后才启用，异常时自动回退普通启动）：每次调用结束后异步预热 1 个位于系统临时目录的待命进程（60 秒无调用自动退出、不锁工作区目录，每条命令仍在独立进程与独立 Job Object 中执行完即退出；与普通工具调用一致，命令的 stdin 始终为 EOF）；退回模式下连续调用端到端延迟由 ~35 ms 降至 ~4 ms，沙箱模式下也会在 `ctx.sandbox.confine` 内部预热受限一次性待命进程（`SandboxedStandbyPool`，见下文）。设 `DSH_FL_BASH_NO_STANDBY=1` 可关闭全部待命池；仅关闭沙箱待命池可设 `DSH_FL_BASH_SANDBOX_STANDBY=0`。

随 dsh-flash-presets 用时，这些字段写在 presets 的 `- id: fl-bash` 那一行的 `config` 下（插件页上也能直接改）（例如 `config: { enabled: true, approval: sandboxed }`），含义相同。

### 安全提示与审批

#### 在 DSH 沙箱里运行（默认，`sandbox: auto`）

DSH 有沙箱提供者（`ctx.sandbox`，官方组合里是 `@deepseek-ai/dsh-sandbox-local`：Windows 上是 ACL 受限令牌 runner，Linux 上是 bwrap / Landlock）时，
fl_bash 先通过 `ctx.sandbox.confine` 应用会话策略，再启动引擎。Windows 长命令在没有可用待命进程时也会启动受限的 `flash-sh --standby`，握手成功后才通过标准输入发送脚本。握手前退出会保留非零退出码供沙箱诊断，脚本不会重放。

沙箱中的简单 Python 输出探针（例如 `python -B -c "print(1)"`）可以携带常用解释器开关。超出简单输出范围的脚本仍按原策略审批。

| 会话权限 | 文件效果 | 什么时候问你 |
|---|---|---|
| 只读 | 读随意；写（含工作区内）被拒 | 提权、发布、远端高风险操作、未知写目标仍需确认。已知本地敏感写入仅在默认审批策略和完整只读隔离下免审 |
| 工作区可写（默认） | 工作区和私有临时目录内随便写（含 `rm -rf`）；写工作区外被拒；读不受限；网络不管 | 同上；外加下面两类每次问 |
| 完全访问 | 不包裹，和原来一样直接跑 | 从不问（没有更宽的模式可升级） |

- 被沙箱拒绝时结果里带 `[sandbox: file access denied under <mode> mode]` 和升级提示（与原生逐字相同）。模型对**同一条命令**带上
  `sandbox_permissions`（`workspace-write` / `danger-full-access`）和 `justification` 重试，才会弹审批；只认「允许一次」，批准**只对这一次调用有效**，
  下一次还要再问。申请的模式等于当前模式不问；只能往更宽的模式升；等审批期间会话权限变了就不执行。
- **命令分类器的逐条审批在沙箱模式下全部关闭**（`git status`、`npm test`、`node -e "console.log(1)"`、heredoc、`rm -rf dist`、普通 `git push`、`curl -s URL`、读工作区外都不问），
  只保留两类**每次都问、不记忆**（这两类原生不问，是本插件比原生严的地方）：
  1. **写工作区内会被当代码 / 配置执行的路径**：名单同下文（`.git/` 含 hooks、`package.json`、`.npmrc*`、`.env*`、`.vscode/`、`.github/workflows/`、
     `*.ps1` / `*.sh` / `*.bat` / `*.cmd` 等）——这些文件之后会在**沙箱外**被执行（你自己在终端里 `git commit`、用 VS Code 打开）。
     写目标在命令行上定不下来（`> "$f"`、`~/…`、`cd "$d"` 之后的相对路径）、解包（`tar x` / `unzip` / `7z x` 等，成员路径看不到）、`git config` 写入也按这一类问。
     **写目标看不出来的写法也问**（0.3.5 发版前审计 P1-1）：包装器（`env` / `timeout` / `nice` / `nohup` / `time` / `setsid` / `stdbuf` / `npx` / `npm exec` …）先剥掉再按里面的命令判；
     `sh -c` / `bash -c` 的脚本、`eval` 的参数、`trap` 的动作、`$(…)` / 反引号 / `<(…)` 的内容展开后再判；`xargs` / `find -exec` 的命令把运行时参数当作写目标未知
     （`xargs sed -i …` 问，`xargs wc -l`、`find … -exec grep …` 不问）；`dd of=`、`curl -o`、`ln`、`chmod` / `chown` 按命令行上的文件判；
     内联代码（`python3 -c`、`node -e`、`perl -e`，只打印字面量 / 版本号 / `require('./x.json')` 的除外）、从 stdin 读程序的解释器或 shell（`curl … | sh`）、
     `${!x}`、命令名来自变量、`curl -O` / `wget`（按 URL 起名）、`find -fprint` 等写目标判不出的，每次问。
     写目标由补丁、手搓的 git 对象、外部仓库或包管理器配置决定的也问（main 审计）：`git apply` / `git am`（`--check` / `--stat` 等只看不写的除外）、
     `git update-index --cacheinfo` / `--index-info`、`read-tree`、`mktree`、`commit-tree`、`replace`、`fast-import`、`subtree` 合并策略、`git fetch` / `git pull` 命令行给地址、
     `git remote add` / `set-url`、`git clone`、`git submodule add` / `set-url`、`git --work-tree` / `GIT_WORK_TREE` / `git -C` / `git worktree add` 指向 `.git/`、`.husky/` 等敏感目录（ebf2798 审计）、
     `yarn config set` / `set version` / `plugin import`、`npm` / `pnpm config set --location project`；`git mv` 的源与目标按写目标查（`git mv p.json package.json` 问）。
     `cd sub; echo x > ../package.json`（cd 之后的候选目录里只要有一个落在工作区内就照查敏感路径）、working_directory 工具换到子目录后的 `../` 写目标都按会话的沙箱根判（ebf2798 审计）。
     编译器和链接器会检查 `-o`、`-MF`、`-Fo`、`-out:`、`--emit` 等输出选项。响应文件、部分间接参数和未指定 `-MF` 的隐式依赖输出需逐次审批。退回路线不会用先前编译的授权放行不同目标。
     `make`、`gmake`、`mingw32-make`、`nmake`、`ninja`、`cmake` 和 `msbuild` 可从构建文件读取任意指令，除单独查询帮助或版本外，每次询问。`go install` 也需逐次审批。
     `gh` 的下载目标及 npm 等工具的输出、安装和缓存目录都要经过敏感路径检查。受保护文件包括 `*.csproj`、`*.props`、`*.targets`、`*.config.js` 等配置、`CMakeLists.txt`、Gradle、Maven、Docker 和 CI 的常用入口文件。
     `RUSTFLAGS`、`RUSTDOCFLAGS`、`GOBIN`、`GOPATH` 等工具链环境变量从继承环境移除，命令中显式赋值会触发审批。
     分类器检查可识别的命令行参数，无法获知自定义程序、脚本、项目依赖和工具配置产生的全部间接写入。例如 `npm install` 可能改动清单，`dotnet build` 会执行工程中已有的构建任务。请先检查不受信任的项目。
     超过 2000 字符的超长命令在审批卡预览中保留首尾两段（前 70% + 后 30%）并标注中间省略字数，防止尾部追加命令被截断隐藏。
  2. **不可撤回的推送 / 发布**：`git push --force` / `-f` / `--force-with-lease` / `--force-if-includes` / `--mirror` / `--delete` / `-d` / `--prune`（含唯一前缀缩写）、
     `+refspec`、`:branch`，以及发布类：`npm` / `pnpm` / `yarn` / `bun` 的 `publish` / `unpublish` / `owner` / `access` / `dist-tag` / `deprecate` / `pkg set scripts.*`（含 `pnpm pkg` / `bun pm pkg`）
     （npm 子命令按唯一前缀展开，`npm pub` 也算）、`cargo publish` / `yank`、`twine upload`、`gh release create` / `upload` / `delete` 等；嵌在 `bash -c '…'`、`$(…)` 里，
     或参数来自变量（`git push $FLAGS`、`npm $CMD`）也问。**发布类在退回模式下同样每次问**，不借用 `cmd:npm` 等会话记忆。
- `approval: off` 时这两类也不问（沙箱照样包裹）；`approval: read-only` 时只在只读会话里问。`approvalMemory` 在沙箱模式下不起作用。
- 把 PowerShell 的 `if (Test-Path .codegraph) { ... } else { ... }` 直接传给 Bash 时，工具会在审批前指出语法错误并停止执行。等价的 Bash 示例为 `if test -e .codegraph; then echo yes; else echo no; fi`。引号和 heredoc 内的文本不触发这项检查。
- 默认审批策略下，只有本次命令确实以只读模式运行且后端返回 `full` 强制隔离，才免去已知本地敏感文件写入的确认。免审后使用同一次隔离，策略发生变化时停止执行。Windows ACL 返回 `partial`，保留敏感写入审批。强推、发布、未知写目标、提权、隔离失败后的分类审批和显式 `approval: read-only` 沿用原有保护。
- 沙箱模式下默认启用受限待命池（`SandboxedStandbyPool`）：每次在 `ctx.sandbox.confine([flash-sh, --standby], 会话策略)` 的**同一 OS 受限令牌 / 命名空间**里预热一次性待命进程（按完整 `confinement.argv` + `enforcement` 精确分桶，单次升级不取槽也不预热，Windows ACL seam-managed 自动保持私有 `TEMP`/`TMP`，agentless 自动回退直启，预热进程写入前失效时 fail-closed 重新 `confine` 直启，空闲 60s / `agent/disposed` / LRU 超限自动回收）。Windows CI 实测（`windows-latest`，`dsh-sandbox-local 0.2.2-rc.5`，15 次中位数）：沙箱整次调用由 **141 ms → 13 ms**（p90 147 → 14 ms，15/15 命中，退回模式待命约 4 ms；本机 Windows 实测 192 → 13 ms）；设 `DSH_FL_BASH_SANDBOX_STANDBY=0` 或 `DSH_FL_BASH_NO_STANDBY=1` 可关闭。
- Windows ACL 沙箱是 `partial` 强制（硬链接、读取不受限），与原生 pwsh 的边界相同。

#### 沙箱不可用时（退回模式）

没有 `ctx.sandbox`、拿不到会话沙箱策略或显式设置 `sandbox: off` / `DSH_FL_BASH_SANDBOX=0` 时，fl_bash 退回按命令审批。退回原因只记录一次，此时忽略 `sandbox_permissions`。

`confine` 启动前失败时，默认审批策略仅为本次调用启用分类审批，其他审批策略返回 `SANDBOX_UNAVAILABLE`。后续调用会重新请求隔离。命令输出也可能与 runner 故障消息相同，冷启动报错时请先核对执行结果。待命进程只在写入前已失效时重试，写入后中断不会自动重跑。

退回模式下 `fl_bash` 是一个普通子进程，**不受 DSH 文件沙箱约束**。
DSH 的工具管线默认不为任何工具弹审批（审批只用于沙箱升级，以及个别工具自己要求的场合），所以本插件自己做审批闸：

- **失败即关闭**：`approval` 不是 `off` 时，读不到会话权限模式也按「需要审批」处理；审批被拒绝 / 取消、审批策略为「从不」、
  没有审批渠道、**审批调用本身出错**，一律不执行。只有 `allowed-once` 放行。
- **会话内记住（`approvalMemory: session`，默认）**：DSH 0.2.1-rc.5 – 0.2.2-rc.x 的审批接口只有「允许一次 / 拒绝 / 取消 / 不可用」四种结果，
  会话策略只有 `ask` / `never`，**没有**「本会话记住」或「始终允许」（查过 `@deepseek-ai/dsh-user-approval` 与审批卡片的源码）。
  本插件按**命令名、操作和已识别的文件目标**分别记忆。批准一条命令后，记下它的每个命令名（原样）、`|` 管道，以及**绑定到命令名**的 `>` 写文件和 `&` 后台
  （记成「echo 的 `>`」「sleep 的 `&`」；管道里谁写文件就记谁，`{ …; } > f`、`done > f`、`fi > f`、`( … ) > f` 这类整块重定向只记到块里的命令名，块外的命令不沾光；
  `&` 记到被放到后台的那段列表里的命令名，`ls & cat f` 只记 ls 的 `&`）；
  **git 按白名单记**：只有明确只读的子命令共用「git」这一个命令名（`status` `log` `diff` `show` `blame` `ls-files` `ls-tree` `rev-parse` `rev-list` `cat-file` `describe` `shortlog` `grep`
  `show-ref` `for-each-ref` `merge-base` `name-rev` `var` `version` `fsck` 等，以及只读用法：`branch` / `tag` 只列、`remote [-v]`、`remote get-url`、`stash list/show`、
  `submodule [status/summary]`、`worktree list`、`config --get/--list`、`reflog [show]`、`notes [list/show]`）；其余子命令按子命令分别记：批准 `git commit` 只让 `git commit` 免问，
  `git add`、`git checkout`、`git branch 新分支`、`git tag v1` 各要再问一次；能改 hook / config / refs 而导致执行、或本身就执行别的程序的（`git hook` `update-ref` `symbolic-ref 名 目标`
  `replace` `fast-import` `config` 写 `maintenance start` `for-each-repo` `merge-index` `remote-*` `credential` `help -w` 等）**每次都问**；**不认识的子命令每次都问**
  （`git co` / `git st` 这类别名，`git flow` 等 PATH 里的 `git-<名>` 外部程序）；
  **`git lfs` 按 lfs 子命令分别记**（`sub:git lfs pull`、`sub:git lfs push` …，`pull` `push` `fetch` `checkout` `ls-files` `status` `track` `untrack` `prune` `env` `version` `fsck` `locks` `lock` `unlock`，互不借用），
  `git lfs install` / `uninstall` / `update` / `migrate`（改 hook / config、重写历史）和不认识的 lfs 子命令每次都问，远程写成 URL / 路径时也每次问；
  只有命令名、操作和已识别的文件目标都匹配时，才会复用此前的确认。例如先后批准过 `npm test` 和 `node a.js`，之后 `node a.js && npm test` 不再问；
  但 `node a.js | npm test` 多了 `|`、`node gen.js > out.txt` 多了 node 的 `>`、`node a.js && rm x` 多了 `rm`，各要再问一次。
  批准 `echo hi > notes.txt` 后，显式使用 `1>` 仍可复用这次批准。改写其他文件、追加写入或改写错误输出时会重新询问。
  对于能从命令行识别的输入路径，包括复制源文件、归档输入和解释器脚本，若路径位于工作区和临时目录之外，插件不会复用或保存审批。退回模式没有文件隔离，插件无法预判程序运行时自行打开的文件或清单中列出的路径。
  **写到会被别的工具当代码 / 配置执行的路径每次都问、不进记忆**：路径任意一级是 `.git`、`.husky`、`.githooks`、`.vscode`、`node_modules`，
  `.venv`、`venv`、`.cargo`、`.idea`、`.devcontainer`、`.yarn`，
  或在 `.github/workflows`、`.github/actions` 下；文件名是 `package.json`、`.npmrc*`、`.yarnrc*`、`.pnpmfile.[c|m]js`、`.env*`、`Makefile`、`.gitattributes`、`.gitmodules`、`.gitconfig`、
  `conftest.py`、`sitecustomize.py`、`usercustomize.py`、`setup.py`、`pyproject.toml`、`build.rs`、`.pre-commit-config.yaml`、`lefthook*.yml`、
  `.bashrc` / `.profile` / `.zshrc` 等；扩展名是 `.ps1` `.psm1` `.bat` `.cmd` `.sh` `.bash` `.exe` `.com` `.vbs` `.wsf` `.msi` `.lnk` 等。不分大小写；
  按原样写法、相对工作区的解析结果和真实路径（跟随符号链接）各查一遍；Windows 上先去掉每级结尾的点 / 空格和 `:stream` 后缀，带 `~数字` 的 8.3 短名一律算；
  通配写目标只要可能匹配到上述名字也算。检查的是**命令行上看得到的写目标**：重定向、`cp` / `mv` / `touch` / `tee` / `sed -i` 等的目标；
  `cp` 复制到目录时按「目标目录/源的名字」再查一遍（`cp -a src/.husky .` 算写 `./.husky`），源以 `/.` 结尾（复制目录内容、写入的名字看不到）每次都问。
  写到哪里由文件内容决定、命令行上看不到的写法另行处理：`tar` / `bsdtar` 解包（`-t` / `--list` 只列目录除外）、`unzip`（`-l` / `-v` / `-t` / `-p` / `-Z` 除外）、`7z x` / `7z e` **每次都问**；
  上面那些按子命令记的 git 子命令不逐个检查会写哪些文件（可能改到 `package.json`、`.husky/` 等），只是按子命令分别记忆，不会因为批准过 `git status` 就放行。插件给 flash-sh 子进程注入 `safe.bareRepository=explicit`（叠加在已有的 `GIT_CONFIG_COUNT` 后面），工作区里的裸仓库不会被 git 隐式识别。
  这份名单只挡最常见的「写了就会被自动执行」的入口，不保证写文件不会导致执行（例如已批准的 `npm test` 会运行测试文件本身）。
  审批框里会写明这次批准后本会话不再问哪些命令名 / 特征。记忆只在内存里，重启 DSH 或换会话就清空。
- **纯只读命令免审批**（`approvalMemory: session` 且读得到会话模式时；sandboxed 档的「工作区可写」会话和只读会话都适用）：命令里的每个命令名都在只读名单里
  （flash-sh 内置 applet 或 shell 内建：`ls cat head tail wc grep sort uniq cut tr diff cmp basename dirname realpath pwd echo printf seq nl tac comm paste fold du md5sum sha256sum base64 test [ [[ true false`，
  以及不带 `-exec/-execdir/-ok/-delete/-fprint*` 的 `find`、不带 `-i/-f` 且脚本里没有 `w/W/e/r` 的 `sed`、程序里没有 `system()` / 输出重定向 / 管道 / `getline` / `ARGV` / `ARGC` 的 `awk`），
  没有写重定向（写 `/dev/null`、`2>&1` 可以）、没有后台 `&`、没有 `$(...)` / heredoc 等不可记忆语法、没有前置赋值或赋值类写法（`printf -v`、`${x:=…}`），且文件参数都在工作区（或临时目录）内时，直接执行不弹审批。
  `jq` 不在名单里：flash-sh 默认先在 PATH 里找外部 jq，只有找不到才用内置版，所以它按普通命令名记忆。
  命令名必须是裸名字（`./ls`、`/bin/cat` 不算）。分类器按命令行上能看到的路径判断是否读到工作区外：直接点名的外部路径、经符号链接 / 联接点出去的路径、
  通配符实际命中的条目（逐个查真实路径）都会让命令不算只读，照常审批或按记忆处理；会跟随符号链接的递归选项（`diff -r`，`grep/ls/du` 的 `-R`/`-L`/`--dereference*`，`find -L/-H/-follow`）也不算只读。
  这是尽力而为的静态判断，不是沙箱：程序在运行中自己决定读什么（例如 `md5sum -c` 按清单读文件）时分类器看不到。
  `${!name}` / `${!name[i]}` 间接展开在 flash-sh 里会把变量值当 shell 代码再解析一遍，所以命令里出现它（`${!prefix*}`、`${!arr[@]}` 这类列名写法除外）就每次都问。`tee`、`xargs` 和外部程序都不在名单里。
- **危险命令每次都问**（不进记忆）：`rm` / `rmdir` 带 `-r` / `-f`；写到工作区外（重定向含 `>|` `>>` `1>` `&>` `>&`、`tee`、`cp` / `mv` 的目标
  与 `mv` 的源、`sed -i`、`sort -o`、`uniq` 的输出、`tar -C` / `unzip -d`、`mkdir` / `touch` 等；临时目录与 `/dev/null` 除外；含 `$变量`、`~`、
  花括号展开、可能匹配 `..` 的 glob 的写目标按外部算；**按真实路径判断**，经符号链接 / 联接点写到外面也算；先 `cd` 出工作区再写相对路径也算；
  `/c/…`、`C:\…`、别的盘、UNC `\\host\share`、`CON` / `COM1` 等设备名按 Windows 规则判断）；工作目录在工作区外；`$(...)` / 反引号 / `<(...)` / here-document；
  命令名来自变量、带 glob / 花括号展开；给 `PATH` / `LD_PRELOAD` / `BASH_ENV` / `IFS` / `GIT_*` / `NODE_OPTIONS` 等赋值（前置、单独、`export` / `declare` / `read` / `printf -v`）；
  套另一个 shell（`bash -c`、`pwsh`、`cmd /c`，含 `C:\…\cmd.exe`、`RM.exe` 这类带路径 / 大小写 / 扩展名的写法——比对前先归一化）、`eval` / `source` / `.`（点号执行脚本，含 `\.`、`'.'`）/ `alias` / `hash` / `trap`、
  `command` / `builtin` / `exec` / `env` / `xargs` / `sudo` / `coproc` / `npx` 之类的包装命令；解释器的内联代码（`python -c`、`node -e` / `-pe`、`perl -e` / `-pe` / `-M…`、`ruby -e`、`php -r`）、
  把代码从管道喂给解释器（`… | python3`）、`awk` 里的 `system()` / 管道 / 写文件、`sed` 的 `e` / `w`；`git push` / `clean` / `reset --hard` / `checkout .` / `restore` / `config`（写）/ `-c …` /
  `-C <工作区外>` 等；`find -delete` / `-exec` / `-fprint`；`chmod` / `chown` / `ln`；函数定义；`curl` / `wget` / `ssh` / `dd` / `kill` / `reg` / `setx` / `patch` / 包管理器等；参数里有 UNC 路径。
  这是一套保守的启发式规则，原则是**看不懂的写法一律每次都问**；规则键用原样的命令名，`/usr/bin/rm`、`RM.exe` 与 `rm` 互不借用批准。
  对抗用例见 `test/adversarial.mjs`（610 条对抗 + 51 条良性写法 + 96 条只读/记忆绕过 + 165 条跨命令借用/敏感写/解包/git 子命令/点号执行 + 50 条「记忆仍生效」+ 8 条病态通配，另见 `test/sandbox.mjs` 的双路线沙箱/分类器回归（Windows 和 Linux，新增的拒绝样例与真实沙箱共用 `test/approval-cases.mjs`）与 `test/sandbox-standby.mjs` 的 50 项待命池回归）。仍然要知道：同一类里的命令参数不同也算同一类（批准过 `rm a.o` 后，工作区内的 `rm b.c` 不再问；
  批准过 `python3 x.py` 后，`python3 y.py` 不再问——脚本内容本身不受审查）。
- **子进程环境脱敏**：名字里含 `KEY` / `PASSWORD` / `PASSWD` / `SECRET` / `TOKEN` / `CREDENTIAL` / `COOKIE` / `JWT`（不分大小写，`db_password` 也算）、
  以 `_PASS` / `_PWD` / `_PAT` / `_AUTH` / `_OAUTH` 为词（`DB_PASS`、`GITHUB_PAT`、`NPM_CONFIG__AUTH`、`SSH_AUTH_SOCK`；不误伤 `NODE_PATH` 这类 `*_PATH` 与 `GIT_AUTHOR_*`）、
  父进程中前缀为 `DSH_` / `AWS_` / `GITHUB_` / `GH_` / `NPM_CONFIG_` / `YARN_NPM_` / `AZURE_DEVOPS_` 的变量，以及**值**是带账号密码的 URL（`postgres://u:p@h`、
  `http://user:pw@proxy`）的变量，都不传给 flash-sh；`PATH`、`HOME`、`USERPROFILE`、`TEMP`、不带账号密码的代理等照常保留。
  每次执行时，插件从宿主 `shellEnv.collect` 取得本次调用的 `DSH_*`，过滤凭据后传给命令。通常有 `DSH_HOME` 和 `DSH_SHELL`，有会话时提供 `DSH_SESSION_ID`，有 profile 时提供 `DSH_PROFILE`、`DSH_PROFILE_DIR` 和 `DSH_INSTALL_DIR`。非单文件版还会提供 `DSH_NODE_EXECUTABLE`。宿主没有挂载 `shellEnv` 时，命令看不到这些变量。
  fl_bash 里的 `npm` 读不到 `NPM_CONFIG_*`（改读 `.npmrc`），`git` 走 ssh-agent 会失败（`SSH_AUTH_SOCK` 被去掉）。需要凭据的命令请让它自己读配置文件。
  flash-sh 自己的控制变量里，**会改变命令查找 / 解析方式的 `FLASH_SH_*` 也不传**：`FLASH_SH_NO_APPLETS`（全部内置命令改走 PATH，只读免审批的前提就没了）、
  `FLASH_SH_SELF_SH`（`sh` / `bash` 改走 PATH）、`FLASH_SH_APPLET`、`FLASH_SH_FAKE_DEV`、`FLASH_SH_NO_HOME`、值不是 `builtin` 的 `FLASH_SH_JQ`，以及以后新增、这里没列出的 `FLASH_SH_*`（名字不分大小写）。
  照常传的只有：`FLASH_SH_JQ=builtin`（强制内置 jq）、`FLASH_SH_READ_BYTES`（逐字节读，排查用）、`FLASH_SH_NO_INPROC` / `FLASH_SH_NO_OUTBUF`（只影响性能 / 缓冲）。
  插件自己不设任何 `FLASH_SH_*`。在 DSH 进程环境里设别的 `FLASH_SH_*` 对 fl_bash 不再生效；直接在命令行运行 `flash-sh.exe` 时照旧生效。
- **大输出**：内存里只留头尾；完整输出流式写到临时目录下 `fl-bash-spill-*`（`mkdtemp` 新建、0700；文件名是 128 位随机数，`O_EXCL` 0600 新建），
  同一进程内的独立版和组合包共享 64 MiB 配额。空间不足时先淘汰最早写完的文件，仍不足时停止写入并在结果中注明。启动时清理 24 小时以前的残留目录：只删名字对、是真目录（不跟符号链接 / 联接点）、
  POSIX 上属主是自己、且里面只有 spill 日志文件的目录，逐个删文件再删空目录，不做递归删除。
  stdout 和 stderr 分别做流式 UTF-8 校验，覆盖跨块字符和被截去的中段。合法的 U+FFFD 正常显示。无效流带有 `stdoutInvalidUtf8` 或 `stderrInvalidUtf8` 标记，并给出错误位置和字节总数。原文不超过 2048 字节且 Base64 能放进输出预算时直接返回 Base64。其余原文按上述配额落盘，即使 `truncated` 为 false 也会返回路径。只写入一部分或无法保存时会有明确提示。
- **原始字节**。如果外部程序的输出恰好也是合法 UTF-8，校验无法识别它原本使用的码页。调用时可传 `encoding: "raw"`。此时结果带有 `encoding: "raw"`、`stdoutBytes` 和 `stderrBytes`，字节数按编码前实际收到的数据计算。短输出的 `stdout` 和 `stderr` 分别是可直接解码的 Base64 字符串，超过上述内联上限时对应字符串为空，原始文件路径分别见 `spillPath` 和 `stderrSpillPath`。使用前检查 `error` 和 `pipeDrainTruncated`，部分文件的长度可能小于收到的字节数。该选项不改变子进程的码页或命令替换行为。
- **超时**：exe 的 `--timeout` 到点会杀掉整棵进程树、以 124 退出并在 stderr 写 `flash-sh: timed out after Ns, process tree killed`；
  插件在此之上再留 5 秒，exe 没退就硬杀（Windows 上 `%SystemRoot%\System32\taskkill.exe /PID <pid> /T /F`，绝对路径、不走 PATH；
  taskkill 失败时退回直接杀进程；开发验证用的 POSIX 模式下杀整个进程组）。杀掉后最多再等 3 秒，孙进程仍攥着输出管道不放就由插件断开管道收尾，
  调用一定会返回。`timedOut` 只在看到这个标记（或插件硬杀）时为 true，脚本自己 `exit 124` 不算超时。
  根进程触发 `exit` 后，如果后代仍占用输出管道，工具默认等待 400 毫秒无新数据，累计最多等待 2000 毫秒。管道正常关闭时立即返回。达到等待上限时工具保留退出状态、关闭本端管道，设置 `pipeDrainTruncated: true` 并在 `error` 中写入 `pipe_drain_truncated`。此时可能缺少后续输出，后代也可能仍在运行。引擎本身尚未退出的情形仍受命令超时限制。
- **workdir**：相对路径按会话工作区解析；Windows 上 `/d/x` 按 `D:\x` 理解；`\\host\share`、`//host/share`、`\\.\设备` 这类路径在工作区之外时
  **连 stat 都不做就拒绝**（在 Windows 上访问网络共享本身就会向对方发 SMB 认证）。

**`approval: off` 的风险**（退回模式下；沙箱模式里沙箱仍然生效）：模型生成的每条命令都会直接在你的电脑上、以你的用户权限执行，不经过 DSH 沙箱，也没有任何确认 ——
包括删除文件、改写工作区外的文件、联网上传、读取你能读到的任何文件。只建议在一次性的虚拟机 / 容器里，或你完全信任当前任务时使用；
启动日志会为此打一条 warn。想少弹审批，优先用默认的会话内记忆，或把会话切到「完全访问」（那是 DSH 自己的、看得见的开关）。

精简·PTC 预设下 fl_bash 在 `run_code` 程序里被调用，**等你批准的时间也算在 `run_code` 的截止时间里**（默认约 120 秒），超时会被当作取消。

## DSH 后台任务

默认在前台执行。宿主加载 DSH jobs 服务后，工具会声明可选布尔参数 `run_in_background`。需有本会话可用的任务控制器。示例为 PTC 调用。

```js
const task = await tools.fl_bash({ command: "npm test", run_in_background: true, timeoutMs: 300000 })
// 可继续做其他工作；注意若在同一次 run_code 内用 wait: true 等待，会共享该次 run_code 的超时上限（默认 120 秒）。
// 长任务建议先用 wait: false 轮询、在后续回合再等待，或提高外层 run_code 的 timeoutMs。
const result = await tools.job_output({ job_id: task.jobId, wait: true })
```

在 Windows 上，以 `/tmp` 为工作目录时，沙箱调用使用运行器的私有临时目录，普通调用使用宿主临时目录。后台任务返回的 `cwd` 与命令实际所在目录一致。

`job_output` 读取后会推进游标。两路原始输出和状态行无法一同显示时，先保存原始字节，再返回文件位置。进程未能启动、脚本未发送或输出流读取失败时任务标为失败。脚本已执行时仍以退出码判断命令是否成功。

显式指定 `run_in_background: true` 时返回 `{ kind: "background", jobId, cwd }`。用 `job_list` 查看状态，`job_output` 读取增量日志和最终退出码，`job_kill({ job_id })` 请求停止。在 `run_code` 内调用 `await tools.job_output({ job_id: task.jobId, wait: true })` 会受当前 `run_code` 超时（默认 120 秒）约束；耗时超过 2 分钟的任务应先以 `wait: false` 轮询、在后续回合等待，或为 `run_code` 显式传入更大的 `timeoutMs`。审批、隔离和超时与前台一致。任务额度用尽或控制器拒绝时会报错，命令不会重跑。注销会话或卸载插件会取消仍在执行的进程。

UTF-8 日志随进程写入逐段可读。程序自身缓冲区里的内容需等它刷新。选择 `encoding: "raw"` 时在结束后获取 Base64 或文件路径。无效 UTF-8 也会在结束后给出字节恢复信息。

### 耗时难以预估时自动转后台

在插件页打开 `fl-bash` 的 `promoteOnTimeout`，或在 profile 的 `cordis.patch.yml` 中给现有 `fl-bash` 行合并下面的配置。保留这一行中原有的其他设置。

```yaml
- id: fl-bash
  config:
    enabled: true
    promoteOnTimeout: true
    foregroundWaitMs: 90000
```

调用时省略 `run_in_background`。DSH 从启动时就跟踪该命令。90 秒内结束的命令照常返回 `stdout`、`stderr` 和 `exitCode`，任务列表里不会留下记录。仍在运行时，工具返回 `{ kind: "promoted", jobId, cwd, output }`。`output` 含交接时可读的输出，读取后游标随之前移。用同一个 `jobId` 通过 `job_output` 续读日志和最终退出码，或用 `job_kill` 停止任务。交接结果没有 `exitCode`，请勿据此重跑命令。

```js
const result = await tools.fl_bash({ command: "npm test" })
if (result.kind === "promoted") {
  inspect(result.output)
  inspect(await tools.job_output({ job_id: result.jobId, wait: false }))
} else {
  inspect(result)
}
```

等待窗口和总执行时限分别计时。自动模式下默认总时限为 `maxTimeoutMs`（10 分钟）。单次调用指定的 `timeoutMs` 从命令启动时算起，转后台时不会重置，且受 `maxTimeoutMs` 限制。总时限不大于等待窗口时，命令全程在前台执行。等待期间取消调用会停止命令，交接完成后由 DSH 管理任务。

显式传 `run_in_background: true` 会立即返回任务，传 `false` 会一直在前台等待。两者都沿用原来的默认超时。宿主缺少托管前台任务的接口时，省略该参数仍按普通前台执行。自动模式也占用 DSH 的任务额度。若命令尚未启动，且任务名额已满或任务控制器不可用，则改用普通前台时限执行一次。命令启动后不会自动重试。显式要求后台执行时，登记失败会直接报错。

### 查看运行中的命令

同时启用计划模式组件时，命令运行满 10 秒后，输入框旁的计划按钮会显示当前会话的长任务数。打开浮层的「监控」页，可查看前台与后台命令的运行时长、超时上限、静默时长及两条输出流各自末尾 4 KiB。上翻时暂停滚动。点击「中止任务」并确认即可停止所选命令。

仅展开「查看进程树」时，Windows 才会调用系统 PowerShell 采集所选任务的进程名、PID、工作集和累计 CPU 时间。采样不可用时日志与中止仍可用。静默不会自动终止任务或延长时限。真超时的结果包含 `timeoutInfo`，提供耗时、末次输出距今时间和两条流的字节数。

## 在 Windows 上调用原生程序

- 在 Bash 中调用 PowerShell 时，用外层单引号保护 PowerShell 变量，例如 `powershell -NoProfile -Command '$p=Get-Location; $p.Path'`。双引号会让 Bash 先展开 `$p`、`$_` 等变量。
- 把 `/tmp/x` 或 `/c/x` 作为带引号的独立参数传给原生程序，例如 `python -c 'import sys; print(open(sys.argv[1], encoding="utf-8").readline())' "/tmp/a b.txt"`。路径含字面量 `$` 时可用外层单引号避免变量展开。写进 Python 或 Node 源码的路径不会自动转换，源码中也可直接使用 `C:/...`。
- `fl_bash` 按 UTF-8 解码输出。Windows 下，若宿主未设置 `PYTHONIOENCODING`，工具会为本次调用设置 `PYTHONIOENCODING=utf-8`，影响 Python 标准流。可显式指定其他编码。工具不设置 `PYTHONUTF8`，普通文件仍遵循 Python 自身的编码设置。
  需要保留外部命令的原始输出时可指定 `encoding: "raw"`。命令替换 `$(...)` 保留非 UTF-8 字节，内建 `grep` 支持在命令行、`-f 文件` 和 `-f -` 中传入字节模式。
- 在 CP936 环境下，`f=$(cmd.exe /d /c dir /b)` 捕获的单个中文文件名可直接用于 `test -f "$f"` 和 `cat "$f"`。引擎在访问文件时按 Windows 当前码页解码原始路径，变量中的字节保持原样。若外部工具的编码与本机码页不同，请显式转码或使用内建 `ls -1`。

## 内置命令的已知差异

随包版本为 [`flash-sh` 1.2.9](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.9)（Windows x64，3,671,040 字节 / 3.50 MiB）。支持按行解析、动态文件描述符（`exec {fd}>file`，1.0.5 起）、`shopt -s expand_aliases`、`-s` 流式标准输入、`grep -P` 后顾断言、`sed` 的 `l [WIDTH]`、内置 `expand`（1.1.8 起）、GNU `readlink`（1.1.9 起，1.2.0 补 `-n`）、`printf '%()T'`（1.2.0 起）、`exec` 跨控制流/函数重定向持久化与 `ln`/`cp`/`mv` 同文件/锁保护（1.2.1 起）、静态 `--check=read-only` / `--inspect` 只读 AST 判定接口（1.2.1 起）以及 Windows NTFS 符号链接目标 `/`→`\` 规范化（1.2.2 起）。1.2.3 修复空路径误指向当前目录、备份目录可能被删除和输入输出指向同一文件时持续追加的问题（[上游 #30](https://github.com/LarryE135/fl-bash/issues/30)）。1.2.4–1.2.7 进一步修复批量备份、Windows 路径解析、数组展开与内置 `jq` 的下标处理。1.2.9 修复 Windows 命令查找、临时目录选择和内置 `jq` 的流式处理。
Windows 程序（`git`、`node`、`python`…）按 PATH 调用，不在此列。

**awk**（POSIX 语言 + 常用 gawk 扩展：`length(arr)`、`tolower`、`-v`、正则 FS / RS 与 `RT`（1.0.5 起）、空 `FS=""` 逐字符切分、`printf %c`、`ENVIRON`、`getline` 各种形式、
`print > 文件` / `>>` / `| 命令`、`cmd | getline`、`system`、`close`、`match(s, re, arr)`、`split` 第 4 参数（分隔符数组，1.0.6 起）、`**`；0.1.9 起完整保留非 UTF-8/GBK 原始字节；1.0.6 起支持 `FIELDWIDTHS`；1.0.9 起支持 `IGNORECASE`；1.0.10 起支持 `gensub`、`strtonum`、`patsplit`、`asort` / `asorti`（10 种 `@...` 排序模式）、`BEGINFILE` / `ENDFILE` / `ERRNO` 与 `nextfile`；1.1.1 起支持 `systime` / `strftime` / `mktime`、位运算 `and` / `or` / `xor` / `compl` / `lshift` / `rshift`、动态 `ARGV` / `ARGC` 与 `FPAT`；1.1.4 起支持 `PROCINFO["sorted_in"]` 的 10 种排序模式；1.1.5 起支持 `typeof`、`switch`、`@fn()` 间接调用与 `%n$` 位置参数；1.1.9 起支持 `isarray(x)`）。**不支持**：

- 语法 / 选项：`|&` 协进程、`@include` / `@load`，以及命令行选项 `--csv` 等 gawk 长选项。

**sed**（0.1.7 起自写就地执行，0.1.8 升级为原生字节安全 `regex::bytes` + 内置反向引用回溯匹配，1.1.1 起新增 GNU `e` / `s///e` / `R` / `W` / `r /dev/stdin`：`-E` / `-r` / `-n` / `-e` / `-f` / `-i[后缀]` / `-s` / `-z`，完整保留非 UTF-8/GBK 字节，`s///` 任意分隔符与 `g`/`N`/`Ng`/`p`/`i`/`I`/`m`/`M`/`w`/`e` 标志及匹配侧/替换侧 `\1..\9`、`&`、`\n`/`\r`/`\t`、`\u`/`\U`/`\l`/`\L`/`\E`，`d` `D` `p` `P` `a` `i` `c` `q` `Q` `=` `F` `y` `n` `N` `h` `H` `g` `G` `x` `b` `t` `T` `:label` `w` `W` `r` `R` `e` `l` `z` `{...}`，`N` `$` `first~step` `/re/[IM]` `addr1,addr2` `addr1,+N` `0,/re/` `!`）。**不支持或行为不同**：

- `-i` 备份后缀需连写（`-i.bak`）；BSD 的 `-i ''` / `-i .bak` 不支持。
- 安全边界：`e`、`s///e`、`w`/`W`、`r`/`R` 在沙箱与兜底审批路线均默认要求确认。

**diff**（自写，Myers 算法：普通格式/`--normal`（1.1.8 起）、`-u` / `-U N` / `--unified=N`、`-c` / `-C N` / `--context[=N]`、`-q` / `--brief`、`-s` / `--report-identical-files`、`-r`、`-N` / `--new-file`、`-i`、`-w` / `-b` / `-B`、`-I RE` / `--ignore-matching-lines=RE`、`--label`、`-` 读 stdin、
「\ No newline at end of file」，退出码同 GNU）。1.1.4 起支持 `-x`、`-E`、`-Z`、`-p`、`-e` 和 `-y` / `--side-by-side` 配合 `-W`；1.1.5 起支持 `--suppress-common-lines`、`--left-column` 和 `-F RE` / `--show-function-line=RE`。
**不支持** `-n`、`-t`、`--color`。
二进制文件按文本逐行比较。

### jq（内置最小子集）

PATH 上没有 jq 时用内置版本；设 `FLASH_SH_JQ=builtin` 可以强制使用内置版。输出格式与退出码对齐 jq 1.7（对照用例逐条和真 jq 1.7 比过）。

- **支持**：`.`、`.a.b`、`."a"`、`.["k"]`、`.[n]`（含负下标）、`.[]`、后缀 `?`、`|`、`,`、`( )`、`[...]`、`{k: v}` / `{k}`、`$var`、
  比较 `== != < <= > >=`、`and` / `or` / `//`、`not`、算术 `+ - * / %`；函数 `keys`、`keys_unsorted`、`length`、`select(f)`、`map(f)`、
  `empty`、`type`、`add`、`has(k)`、`to_entries`、`from_entries`、`with_entries(f)`（`from_entries` 按 jq 1.7
  的规则取键 `key` / `name` / `Name` / `Key`、取值 `value`，键不是字符串时报错）；1.1.1 起另支持 `sort`、`sort_by(f)`、`group_by(f)`、`unique`、`unique_by(f)`、`reverse`、`min`/`max`/`min_by`/`max_by`、`flatten`/`flatten(n)`、`any`/`all`、`first`/`last`/`nth(n)`、`values`、`ascii_downcase`/`ascii_upcase`、`tonumber`、`startswith`/`endswith`、`ltrimstr`/`rtrimstr`、`split`/`join`、`contains`/`inside`。
- **更新赋值**（0.1.2 新增）：`|=`、`=`、`+=`、`-=`、`*=`、`/=`、`%=`、`//=`，左边是路径表达式（`.a`、`.a.b[0]`、`.[e]`、`.[]`、`?`、
  `|`、`,`、`select(f)`、`empty` 的组合），语义按 jq 1.7：`|=` 取右边第一个结果、右边没有结果时删除该路径（`.[] |= empty` → `[]`）；
  `=` / `+=` 等的右边在原输入 `.` 上求值、每个结果各产出一份；不存在的路径按需补 `null` / 对象 / 数组。所以
  `with_entries(.value += 1)`、`.a.b |= . + 1`、`.items[] |= select(.ok)`、`.x //= "默认"` 都能用。左边不是路径（如 `(.a | length) = 1`）
  时报 `Invalid path expression with result …`，与 jq 相同。
- **选项**：`-r` / `--raw-output`、`-j` / `--join-output`（同 `-r`，且每个结果后不加换行）、`-c`、`-e`、`-n`、`-s`、
  `--arg`、`--argjson`，自 1.1.5 起支持 `-R` / `--raw-input`、`-S` / `--sort-keys`、`--slurpfile`、`--rawfile`，自 1.1.9 起另支持 `--indent N`、`--tab`、`--args` / `--jsonargs`（`$ARGS`），以及 `foreach`、`try/catch`、`error`、`label`/`break`、解构 `as` 模式、`halt`/`halt_error`、正则族（`test`/`match`/`capture`/`sub`/`gsub`/`scan`/`splits`）、路径族（`paths`/`getpath`/`setpath`/`delpaths`/`walk`/`pick`）、UTC 日期与数学函数族，自 1.2.0 起另支持 `-f` / `--from-file`（含紧贴 `-fFILE` 与 `-`/`/dev/stdin`）、`-M`、`--unbuffered`、`--raw-output0`、`-a` / `--ascii-output` 及 `path(expr)`、`@urid`、`trimstr`、`toboolean`；短选项可合写（`-rc`、`-jc`）。
- **不支持**（报 `jq: error: unsupported` 并返回 3；不认识的选项返回 2）：`--stream`、`--seq`、模块系统（`import` / `include` / `-L`）等高阶选项。需要完整 jq 时装一个真 jq 放进 PATH（内置版只在找不到 jq 时才用）。

### read 与逐行读取

**规则**：`read` 绝不从输入里多拿走一个字节——本行之后的内容属于下一个读的人（下一次 `read`、`read` 之后的 `cat` / `head`、
子进程、管道里的另一段）。bash 在管道上为此一次只读一个字节。flash-sh 的做法按输入来源分三种：

- **管道 / FIFO / here-string / heredoc**（0.1.2 起）：先 *peek*（Windows `PeekNamedPipe`、Linux `tee(2)` 到私有管道）——只把管道里
  现成的数据拷一份出来、不取走；在拷贝里找分隔符。拷贝里剩下的部分仍在管道里，谁接着读都拿得到，所以不需要「把多读的还回去」。
  - **本 shell 自己建的、没交给别人的管道**（0.1.3 起：流水线里 `cmd | while read` 的那根管道、here-string、heredoc）：用掉的行
    也先留在管道里，拷贝用完时才一次取走（**延迟交还**），每行不再有系统调用。在任何别的读者碰到这根管道之前先把用掉的字节
    取走（结清）：运行别的命令或 applet、起子进程、流水线开始、`read` 换到另一个 fd、`read -t` 等输入、`mapfile` 等。一旦这根
    管道交给过子进程、后台任务或同时运行的两段流水线，就不再延迟（那时可能有别人同时在读）。
  - **其他管道**（从父进程继承来的 stdin 等）：每行恰好读到分隔符为止（1 次真读），真读出来的字节和拷贝逐字节比对，不一致
    （有别的读者同时在读）就按真读到的字节重新解析。
- **磁盘文件**：一次读一块，块里剩下的部分留给同一个打开文件的下一次 `read`。`< 文件` 这种本 shell 打开、没交给别人的文件
  （0.1.3 起）文件位置先停在块尾，在别的读者之前才挪回本行末尾；其他文件（继承来的、交给过子进程的）每次 `read` 返回前就挪回去
  （与 bash 相同，每行一次 seek）。期间只要运行过可能读写文件的东西（子进程、内建 applet、`echo`/`printf`/`test` 等少数纯内建
  以外的命令、以写方式打开任何文件），这份缓存就作废、重新从文件读。
- **控制台、设备等其他来源**：逐字节读。设环境变量 `FLASH_SH_READ_BYTES=1` 可以对所有来源强制逐字节读（排查用）。

0.1.1 修过 0.1.0 的回归（Windows 上管道 / here-string / heredoc 只读到第一行），代价是管道上改成逐字节读；0.1.2 用 peek 找回一部分；
0.1.3 的延迟交还去掉了每行的系统调用。Linux 构建实测（同一构建配置，5 次中位数，计数确认行数正确）：管道 10 万行 242 → 104 ms、
100 万行 2.34 → 1.04 s、here-string 2 万行 38.5 → 22.4 ms、heredoc 1 万行 13.8 → 11.7 ms、文件 20 万行 236 → 215 ms（0.1.2 → 0.1.3）。
0.1.2 实机测试（Windows 11 x64，5 次中位数）：管道 10 万行 287 ms、100 万行 2265 ms、文件重定向 20 万行 504 ms（Git Bash 5.2.37 分别为 1804 ms、18402 ms、7095 ms）；0.1.3 / 0.1.4 尚无实机数据。
注意：下游报告里 0.1.0 的管道数字（10 万行 0.057 s）是用不数行的循环测的。按 0.1.0 源码，它在 Windows 管道上每次 `read` 读走一块
（最多 256 B）、只用第一行、其余丢掉，循环实际只跑了一小部分行，那个数字不能当目标（CI 的 read 计时步骤对 0.1.0 计数）。需要整段读进数组时 `readarray -t a < <(cmd)` 仍然最快。

Windows x64 的 `test/read-regress.mjs` 用脚本文件和 `-c` 两种方式各执行 78 条用例。

- `alias` 按行展开、`grep -P` 前后断言和 `awk` 的 `PROCINFO["sorted_in"]` 排序。
- `xargs -P` 并发池、`grep` 反向引用、GNU `sed` `r /dev/stdin`/`R`/`W`、`awk` 时间/位运算/`FPAT`/`-0.0` 与空匹配 `gsub`、`diff -c`/`-s`/`-I`、内置 `jq` 数组/字符串过滤器、流式 `< <(cmd)` 超时与 `read` 只读变量退出码。
- `xargs` Windows 命令行预算分批、`awk` `gensub`/`strtonum`/`asort`/`BEGINFILE`/`ENDFILE`、`sed F`、`mv -b -S`、`jq` 重复 `--arg`。
- `[[ -R ]]` 识别名称引用、`sort -n` 区分大整数、`awk` 修改 `FS` 后保留当前记录的字段、`sed` 插入文本、`grep` 关闭分组分隔符、`split` 轮转分组。
- `tee --output-error=exit` 透传、`cmp -n` 十六进制长度、`base64 -w` 带符号宽度、`printf -v` 遇到 NUL 截断。
- 关联数组追加后保留后续键、`lastpipe` 在函数内传递 `return`、`head -c` 截取前几个字节后能继续读取管道；
- `cmd | while read -r l`、`find … | while read -r f`、`while read …; done <<< "$x"`、`while read …; done <<EOF`、
  `{ read a; read b; read c; }` 连续读、子 shell / 函数里从管道读、嵌套管道、`read` 之后接 `cat` / `head -n 1` / `awk` / `mapfile`
  读剩下的内容（管道 / heredoc / here-string / 文件 / `exec 3<file` 都对）、同一管道经两个 fd 交替读、1 MB 单行（文件和管道）；
- 延迟交还的交还时机（0.1.3）：`while read` 中途 `break` 后 `wc` / `head` / `awk` / `mapfile` 读剩余、命令替换 / 流水线段 / 子 shell /
  函数 / `eval` 读同一 stdin、管道与 heredoc 两个 fd 交替、文件重定向 `break` 后 applet 接着读、20 万行计数、`lastpipe`、`read -t` / `-t 0`
  不把已用的行当成新输入；
- `read -n N`、`read -d 分隔符`（含 `-d ''`）、`read -t 秒数`（含 `-t 0` 只探测；无数据时按时返回 142）都正常；
  最后一行没有换行时 `read` 返回 1 且变量里是这行内容，与 bash 相同；
- `readarray` / `mapfile` 从管道读（`cmd | { readarray -t a; …; }`、`readarray -t a < <(cmd)`）正常，需要整段读进数组时它最快。

### 与 bash / Git Bash 的其他已知差异

以下是从 0.1.2 的实机对照（Windows 11 + DSH 0.2.2-rc.5，对照 Git Bash 5.2.37，108 个用例）延续跟踪的常见差异。1.0.4 另修正了 UTF-8 的 `read -n/-N`、`mapfile` 回调和 `sed` 的零地址范围。其他边界测试和已知限制见[上游发布说明](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.9)。

| 项 | flash-sh 1.2.9 | bash / Git Bash | 说明 |
| --- | --- | --- | --- |
| `sh`、`bash` | **0.1.4 起可用**：`sh -c …`、`sh 脚本`、`bash -c …`、`bash 脚本` 都用 flash-sh 自己执行（Windows 上一律如此，不会调到 PATH 里的 Git Bash 或 System32 的 WSL `bash.exe`） | `/usr/bin/sh` | 行为等同 `bash`（不是 dash / POSIX 模式）。审批上 `sh -c` 与 `bash -c` 同等对待：每次都问 |
| `cmp`、`nproc` | **0.1.4 起内置**（`cmp -s / -l / -b`；`nproc --all / --ignore`，认 `OMP_NUM_THREADS`） | 有 | |
| `id`、`stat`、`chmod`、`ps` | 没有 | 有 | Windows 上没有对应的权限 / 进程模型。替代：`whoami`；文件大小 `wc -c < f`；修改时间 `date -r f`；进程用 PowerShell 的 `Get-Process` |
| `/dev/zero`、`/dev/urandom`、`/dev/random` | **0.1.4 起可读**：`< /dev/urandom` 重定向，以及内置命令的文件参数（`head -c 16 /dev/urandom`、`od -N4 /dev/zero`、`cat /dev/zero \| head -c 5`）；随机字节取自系统 CSPRNG（`BCryptGenRandom`） | 有 | 只特判读取：`ls /dev`、`[ -e /dev/zero ]`、写入它们、把它们当参数传给外部程序（`git`、`python`…）都不行。`/dev/null` 一直可用 |
| `time` | **0.1.4 起可用**：`time 命令` / `time -p`，`TIMEFORMAT`（`%R %U %S %P`，精度与 `l` 格式）；输出到 stderr | 有 | Windows 上 user / sys 只计 flash-sh 进程自己，不含它起的子进程 |
| `type -a` | 0.1.4 起列出全部：关键字、函数、内建、内置 applet，再加上 **PATH 上真实存在的每一个可执行文件** | 列全部 | Windows 的 PATH 里通常没有 `echo.exe`、`cat.exe` 这类文件，所以 `type -a echo` 一般只有 `echo is a shell builtin` 一行；Git Bash 多出的 `/usr/bin/echo` 是 MSYS2 自带的 exe，把 `C:\Program Files\Git\usr\bin` 加进 PATH 后 flash-sh 也会列出。Linux 构建上与 bash 逐行相同。内置 applet 会多列一行 `… is a flash-sh applet` |
| `read -p 提示` | **0.1.4 起与 bash 相同**：只在输入是终端时把提示写到 stderr | 同左 | 0.1.2 把提示写进了 stdout |
| `timeout 5 echo ok` | **0.1.4 起可用**：内建命令（`echo`、`printf`、`test`…）PATH 上找不到时用一个新的 flash-sh 执行 | 可用（调 `/usr/bin/echo`） | 与 bash 一样，shell 函数不能交给 `timeout` |
| `${#s}`（多字节） | 按字符数（`中文` = 2） | UTF-8 locale 下同样是 2；C locale 下按字节（6） | 不改：flash-sh 始终按 UTF-8 字符计。需要字节数用 `printf %s "$s" \| wc -c` |
| `$( )` 里的 NUL | 保留（`x=$(printf 'a\0b')` 长度 3） | 丢掉 NUL 并警告（长度 2） | 不要靠命令替换搬二进制数据，改用临时文件 |
| `ls -l` 权限位 | 恒为 `-rwxrwxrwx` | 真实权限 | Windows 文件没有 Unix 权限位；不要解析 `ls -l` 的权限列 |
| `du -sh` 小目录 | 按 1 KB 块上取整 | 同左（不同文件系统簇大小可能略有差异） | 要精确文件字节数用 `wc -c < 文件` 或 `du -b` |
| `ulimit`（`-n`、`-a` 等） | 恒报 `unlimited` | 3200 等真实上限 | **只是占位**：`ulimit` 不读也不设任何限制。不要用 `ulimit -n` / `ulimit -a` 的输出判断能开多少文件或进程 |
| `kill -INT $$`（子 shell 里打自己的父 shell） | 进程以 130 结束 | Linux bash 5.x：把信号推迟到前台任务结束后再处理，随后顶层 trap 触发；Git Bash：同样不触发 trap | **不要依赖子 shell 里的 `kill -INT $$`**。顶层 `trap … INT; kill -INT $$` 三者行为相同（trap 触发、继续执行、rc=0） |
| CRLF 结尾的脚本 | 行尾的 `\r` 保留在单词里（与 Linux bash 相同） | Git Bash 会忽略 `\r` | Windows 上写脚本文件请用 LF 换行 |
| `mapfile -u`、`mapfile -n` | **0.1.4 起与 bash 相同**（`-n N` 只从输入里取 N 行，`-u fd`、`-s`、`-O`） | 同左 | 0.1.3 及以前 `-n` 会把剩下的输入也读走、`-u` 不支持 |

### Windows：低完整性目录与杀毒软件

- **低完整性标签目录**：如果 `flash-sh.exe`（或拷贝它的目录）带 `Mandatory Label\Low Mandatory Level`（`icacls 目录` 能看到，
  某些下载目录、沙盒工具建的目录会带），从那里启动的程序继承 Low 完整性，写 `%TEMP%` 和 `C:` 一律被拒（`os error 5`，
  `mktemp: 拒绝访问`）。这是 Windows 的强制完整性控制，与 flash-sh 无关——把 exe 放回 profile 的 `node_modules` 下或任意普通目录即可。
  `test/read-regress.mjs` 0.1.4 起会先探测可写性，不可写时明确提示并跳过相关用例，不再报成失败。
- **杀毒软件拦截**：自检第 3 项报「无法执行」或执行很慢，多半是杀软在隔离 / 扫描 `flash-sh.exe`。核对 `check-flash-sh.ps1` 第 2 项的
  sha256 与发布值一致后，把 `…\node_modules\fl-bash\vendor\win32-x64\` 加入排除项。
- **溢出文件**：输出超过上限时完整输出写到 `%TEMP%\fl-bash-spill-*`。0.1.4 起 DSH 正常退出时删除本次的目录；进程被强杀没来得及删的，
  下次启动时清理 24 小时以前的（只删本插件前缀、只装着溢出日志的目录）。

### 其他

- `mkfifo` 没有内建（Windows 上也没有命名 FIFO 的等价物）。需要「边生产边读」时用进程替换 `< <(cmd)`，或先写临时文件再读。

## 验证

1. 运行随包的 `check-flash-sh.ps1`（只读自检）。
2. 插件启动时通过 DSH 的日志通道（cordis logger）写一行：`[fl-bash] fl_bash registered (…\vendor\win32-x64\flash-sh.exe)`；
   未注册时写 `[fl-bash] fl_bash not registered: <原因>`。桌面端把这些日志写到哪里，DSH 的 npm 包里查不到（桌面壳不在其中），
   所以最可靠的确认方式是第 3 步。
3. 在对话里让模型调用，例如："用 fl_bash 执行 `echo $((6*7)); uname -s`，把原始输出贴给我"。
4. 精简·混合预设（`lean-v3.5` / `v3.5 balance`，未启用桌面控制时纯 PTC 仅直接暴露 `run_code`，启用桌面控制时自适应混合暴露 `run_code` / `cua_run_code` / `skill`）下，模型会在 `run_code` 程序里调用 `fl_bash`，这是正常的；
   跑长命令时要让模型给 `run_code` 传足够大的 `timeoutMs`（`run_code` 的截止时间包含其中的嵌套调用）。
5. 在插件目录单独执行 `node test/engine-regress.mjs <flash-sh.exe>` 检查 #165 和 #166。省略路径时优先读取 `FLASH_SH_TEST_BIN`，再使用随包引擎。加 `--json` 可查看引擎摘要和逐项结果。
   脚本检查命令替换保真、grep 普通模式及 `-F`、`-f`、`-f -`，并分别验证 CP936 文件名字节能否保留、能否直接用于 `test -f` 和显式转码后的结果。Windows 还会对照本机 `cmd.exe /d /c dir /b` 的实际输出。
   Windows x64 的 `npm test` 和 CI 会执行此项，另覆盖合法 Unicode 私用区字符与原始字节混合输入。固定 CP936 路径用例要求本机 `cmd.exe` 实际输出 CP936，其他环境仍校验字节保真、显式转码和本机可表示的文件名。

## 与 dsh-flash-presets 同时安装

dsh-flash-presets（需要 presets ≥ 0.3.4）自带本包的实现与 exe，在插件页上放了**单独的一个组件 fl-bash**（行 id `fl-bash`，组合包里默认开；单独安装本包时仍默认关），不挂在「Flash 精简预设」那一行下面。装了 presets 就不必再单独装本包；两种装法也可以并存：

- 插件页上是两行：presets 带来的 `fl-bash`，以及单独装的本包那一行 `fl-bash-standalone`（标题都是 fl-bash）；
- 工具名都叫 `fl_bash`，由进程内的协调器保证**任何时候只注册一个**，启动阶段也不例外：本包这一行启动时先不注册，等 presets 那边表态
  （presets 的 `fl-bash` 行一开始 apply 就会表态；DSH 的加载器配置里看不到它、或它被整行关掉时不等；
  看得到它但它一直不表态时最多等 15 秒，什么都判断不了时等 3 秒），所以不会出现「本行先注册、presets 随后接管」的双注册窗口。
  两边都启用时 **presets 那一行优先**，本包这一行跳过并写日志
  `fl_bash is provided by dsh-flash-presets（fl-bash 组件行）; fl-bash（单独安装，fl-bash-standalone 行） skips registering it`；
  presets 那边被关掉或卸载后，本行自动接管。若是别的插件（第三方）先注册了 `fl_bash`，两边都不抢，等它注销后再补上。
- 注意环境变量 `DSH_FL_BASH=1`（或旧名 `DSH_FLASH_SH=1`）会同时打开两边；建议只保留一处启用。
- 两边的配置各管各的：生效的是 presets 那边 `id: fl-bash` 的设置；两边的 `approval` / `approvalMemory` / 超时 / 输出上限 / `binPath` 不一致时，
  本包这一行让位时会打一条 warn，列出哪些设置**没有生效**。
- presets 不会把 profile 补丁里 `- id: fl-bash-standalone` 的覆盖换算过去（那是本包自己的一行，只要本包还装着就仍然有效）；
  卸载本包、改用 presets 时，请把它改写到 `- id: fl-bash` 的 `config` 下。

## 从 dsh-flash-sh（0.1.x）升级

- 插件页里先删掉旧的 `dsh-flash-sh`，再升级 dsh-flash-presets（它自带 fl-bash），或单独添加 `fl-bash`。两者同时装着时也只会注册一个工具，
  但哪一个生效取决于加载顺序：可能留下的是旧名 `flash_sh` 而不是 `fl_bash`。
- profile 补丁里的 `- id: flash-sh-standalone` 改成 `- id: fl-bash-standalone`；环境变量可以继续用 `DSH_FLASH_SH`，建议改成 `DSH_FL_BASH`。
- 旧会话的历史里模型调用的是 `flash_sh`；继续这些会话时模型看到的工具已经是 `fl_bash`，一般会自己改用新名字。

## 卸载

- 插件页里删除 `fl-bash`（或 `dsh plugin --profile <p> remove fl-bash`），重启。
- 手动安装的：删 `profiles\desktop\node_modules\fl-bash` 目录和补丁里的 insert 行。
- 别忘了删掉 profile 补丁里的 `- id: fl-bash-standalone` 覆盖行（行不存在时 DSH 只打一条 "entry not found" 警告），
  以及 `setx DSH_FL_BASH ""` 设过的环境变量（`reg delete HKCU\Environment /v DSH_FL_BASH /f`）。
- pnpm 可能在 profile 的 `pnpm-workspace.yaml` 留一行记录，不影响配置合成。

## 开发

```bash
npm test                                   # unit（必跑，不需要 DSH 与二进制；包内与仓库内都能跑）
FLASH_SH_TEST_BIN=/path/to/flash-sh npm test   # + host：真实 cordis + dsh-tools 宿主（需要能解析到 @deepseek-ai/*，否则自动跳过）
                                           #   + read 回归：直接跑该可执行文件（管道 / here-string / heredoc 逐行读取，test/read-regress.mjs）
                                           #   + 进程树收尾：--timeout 与父进程被杀时整棵树都结束（test/job-tree.mjs；find -exec / xargs 孙进程两条只在 Windows 判定）
                                           #     0.1.6 起先把 exe 拷到独有临时目录再跑，残留只按这份拷贝的路径数（需要 PowerShell），
                                           #     并全程开一个原路径的诱饵进程验证隔离；可以和别的 flash-sh 负载（DSH、基准）同时跑。
                                           #     没有 PowerShell 时退回全局映像名计数，并在输出里提示不能并发
node test/read-bench.mjs [/path/to/flash-sh] [次数]   # 逐行 read 计时（只打印）：正常读法 vs FLASH_SH_READ_BYTES=1 逐字节 vs bash
DSH_HOST_NM=/path/to/node_modules FLASH_SH_TEST_BIN=... node test/host.mjs   # host 换一套宿主包跑；实测 DSH 0.2.1-rc.5、0.2.2-rc.1、0.2.2-rc.5 都通过
                                           #   （0.2.2 起没有 tools.sdkSchemas、执行要挂 tool executor：测试会自动检测并挂上 native executor）
DSH_REAL_NM=/path/to/dsh-install/node_modules FLASH_SH_TEST_BIN=... npm test   # 再加真实 DSH 安装的 plugin add / dump-config / 启动（需要 bash）
```

许可：MIT（见 LICENSE）。flash-sh.exe 静态链接的第三方 Rust crate 许可清单与全文见 NOTICE、THIRD_PARTY_LICENSES.md 与 THIRD_PARTY_LICENSE_TEXTS.txt。
