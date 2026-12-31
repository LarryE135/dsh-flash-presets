<div align="center">

<h1>dsh-flash-presets</h1>

<p><strong>面向 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness（DSH）</a> 与 DeepSeek V4.1 Flash 的效率套件</strong></p>

<p>自适应混合双预设 · 内置 Windows 原生 Bash（<code>fl_bash</code>）·「Flash 预设」设置工作台 · 研判计划模式与零 Token 效率/验收面板</p>

<p>
  <strong>中文</strong> · <a href="README.en.md">English</a> · <a href="README.ru.md">Русский</a>
</p>

<p>
  <a href="https://github.com/LarryE135/dsh-flash-presets/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/LarryE135/dsh-flash-presets?style=flat-square&color=eab308"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-flash-presets?style=flat-square&color=0a976a"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FLarryE135%2Fdsh-flash-presets%2Fbadges%2Fbadges%2Fdownloads.json&style=flat-square"></a>
  <a href="https://github.com/LarryE135/dsh-flash-presets/actions/workflows/verify.yml"><img alt="CI Verify" src="https://img.shields.io/github/actions/workflow/status/LarryE135/dsh-flash-presets/verify.yml?branch=main&style=flat-square&label=CI"></a>
  <a href="docs/版本与兼容性.md"><img alt="DSH compatibility" src="https://img.shields.io/badge/DSH-%3E%3D0.2.1--rc.5-181f1b?style=flat-square"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/LarryE135/dsh-flash-presets?style=flat-square&color=5d6762"></a>
</p>

<p><sub>当前版本：v0.4.6-alpha1 · 计划模式 1.0.0 · 内置 fl-bash 1.2.7 · 要求 DSH &gt;=0.4.0-rc.2</sub></p>

<p>
  <a href="#包含内容">包含内容</a> ·
  <a href="#实测数据">实测数据</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#配置开关">配置开关</a> ·
  <a href="#排查与文档">排查与文档</a>
</p>

</div>

---

| DSH-Bench 总 Token | DSH-Bench 估算费用 | DSH-Bench 总耗时 | Windows 沙箱 Shell 延迟 |
| :---: | :---: | :---: | :---: |
| **−42.5%** | **−31.1%** | **−39.8%（0.60×）** | **141 ms → 11–13 ms（10.8×）** |
| `lean-v3.5` vs 标准（294 次） | ¥30.66 → ¥21.11（单答 ¥0.0718） | 8.4 h → 5.1 h · 正确率未检出显著差异 | `fl-bash 1.0.10` 历史实测（`1.2.3` 本机 169 → 13 ms） |

```console
# 在下载的 Release 附件所在目录运行，安装后请保留该文件
dsh plugin --profile web add ./dsh-flash-presets-0.4.6-alpha1.tgz
```

> 不改变模型能力上限，专注用更低的 Token、费用与等待时间完成模型能力范围内的工程任务。

---

## 包含内容

单张插件卡在 DSH 插件页提供 4 个即装即用的模块，预设列表保持干净（仅显示两张现役预设，旧会话由内存别名自动承接）：

| 模块 | 默认状态 | 提供能力 |
|---|---|---|
| **`lean-v3.5`**（默认预设） | 开启 | 默认效率预设（13 条强纪律、默认 `25%` 压缩）：日常开发与批量任务最省最快；启用桌面控制时自动切换混合工具，纯编程自动退回纯 PTC |
| **`lean-v3.5 balance`** | 开启 | 弱约束均衡预设（4 条底线规则、默认 `35%` / ≈ 350K 压缩）：去除早停与轮次限制，适合复杂排障、重构与长上下文任务 |
| **Flash 精简预设**（`flash-presets`） | 开启 | 「设置 → Flash 预设」工作台与按预设上下文滑块、研判计划模式、零 Token 效率/验收面板、前缀缓存保护、`glob`/`grep` 只读并发、Windows `pwsh` 隔离与可选交付门 |
| **`fl-bash`**（Windows Bash） | Win x64 开启 | 内置 3.26 MiB 单文件原生 Bash（`1.2.7`，免装 Git Bash / WSL），接入 DSH 系统沙箱与待命池；非 Win x64 自动跳过 |

> **Profile 级增强**：`glob`/`grep` 只读并发（`DSH_FLASH_PRESETS_CONCURRENCY=0` 可关）与旧预设 ID 内存兼容层（`DSH_FLASH_PRESETS_ALIAS=0` 可关）对目标 profile 全局生效，并附带 `tool-skill.catalogDescriptionMaxLength: 60` 等轻量上下文瘦身。

---

## 实测数据

### 1. DSH-Bench 端到端效率（四组对照，各 294 次作答）

统一题集与模型（`deepseek-v4.1-flash`，high effort，v0.4.3 时期外部汇总截面）：**四组正确率在 88.1%–89.5% 之间（n=294，未检出统计显著差异；约 ±5pp 95% CI），`lean-v3.5` 在总 Token、费用与总耗时上全面领先**。

![Token 与费用对比（DSH-Bench，各 294 次作答）](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-v043-token-cost.webp)

![总耗时与单题速度对比（DSH-Bench，各 294 次作答）](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-v043-wall-time.webp)

| 配置 | 正确率 | 总 Token | 相对标准 | 相对 PTC | 294 次费用 | 单答费用 | 总耗时 | 均值 / 中位 | 每答对 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 标准 | 88.4% | 4,675 万 | 基准 | — | ¥30.66 | ¥0.1043 | 8.4 h | 103 s / 56 s | 116 s |
| 原生 PTC | 89.5% | 4,119 万 | −11.9% | 基准 | ¥27.20 | ¥0.0925 | 6.2 h | 76 s / 56 s | 84 s |
| **lean-v3.5 balance** | **88.4%** | **2,916 万** | **−37.6%** | **−29.2%** | **¥24.73** | **¥0.0841** | **6.8 h** | **83 s / 50 s** | **94 s** |
| **lean-v3.5** | **88.1%** | **2,690 万** | **−42.5%** | **−34.7%** | **¥21.11** | **¥0.0718** | **5.1 h** | **62 s / 48 s** | **70 s** |

> 费用按统一配置牌价估算（缓存命中 0.04 / 未命中输入 2 / 输出 8 元/百万 Token）。注：该 294 次汇总与下节 `fl-bash 1.0.10` 横评为历史外部汇总记录，仓库内不含其逐题原始日志；仓内可查实验见 [研究与实验归档](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md)（110×6 截面）、[lean-v3.5 配对试验](docs/lean-v3.5.md) 及 `benchmarks/`。日常编程与批量任务首选默认 **`lean-v3.5`**，超长文与少压缩场景选用 **`lean-v3.5 balance`**。

### 2. Windows Shell 实测：`fl-bash 1.0.10` 历史横评 vs Git Bash vs `pwsh`

以下数据为 [`fl-bash 1.0.10`](https://github.com/LarryE135/fl-bash) 时期本机历史横评（非 1.2.3 实测）。启用待命池后，DSH 沙箱内单次调用延迟在 `1.0.10` 历史测试中从 **141 ms 降至 11–13 ms（10.8×，15/15 命中）**。本机使用 `fl-bash 1.2.3` 和 DSH `0.4.0-rc.1` 的 Windows ACL 沙箱复测，每组 15 次，单次调用的中位延迟从 **169 ms 降至 13 ms**，待命进程命中 15/15。

![fl-bash 1.0.10 沙箱加速与 Windows Shell 横向实测](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-v043-fl-bash.webp)

| 常见负载（Windows x64 中位数 ms） | `fl-bash` 待命 | `fl-bash` 冷启 | `Git Bash -c` | `Git Bash -lc` | `pwsh 7.6` | vs `gitbash -lc` | vs `pwsh` |
|---|---:|---:|---:|---:|---:|---:|---:|
| 空命令（`echo ok`） | **4.3** | 35.3 | 72.1 | 405.0 | 388.5 | **94.2×** | **90.3×** |
| `grep -c` 20 MB 日志（30 万行） | **18.2** | 36.2 | 99.8 | 450.4 | 1,151.0 | **24.7×** | **63.2×** |
| `wc -l` 20 MB 日志（30 万行） | **7.2** | 33.2 | 113.8 | 424.0 | 1,513.0 | **58.9×** | **210.1×** |
| `sed` 批量替换 20 万行 | **6.6** | 33.8 | 167.7 | 475.8 | 2,011.7 | **72.1×** | **304.8×** |
| `awk` CSV 求和 20 万行 | **30.9** | 77.4 | 199.5 | 830.3 | 1,108.1 | **26.9×** | **35.9×** |
| `sort -n` 排序 10 万整数 | **31.1** | 69.7 | 251.2 | 713.8 | 882.9 | **23.0×** | **28.4×** |
| `find` 2,000 文件找 `.ts` | **12.2** | 59.8 | 263.4 | 845.0 | 663.2 | **69.3×** | **54.4×** |
| 真实仓库 `git log -50` | **71.4** | 98.2 | 138.5 | 489.5 | 451.1 | **6.9×** | **6.3×** |

<details>
<summary>展开查看：各 Shell 启动内存与 23 MB grep 峰值内存细分表</summary>

| Shell | 启动内存 | `grep` 23 MB 峰值内存 |
|---|---:|---:|
| **`fl_bash`** | **5.3 MB** | **5.6 MB** |
| `Git Bash -c` | 11.1 MB | — |
| `Git Bash -lc` | 13.2 MB | 13.3 MB |
| `pwsh -NoProfile` | 80.7 MB | 265.2 MB |

</details>

---

## 快速开始

### 安装（推荐插件管理器）

```console
# 1) 指定 GitHub 版本标签
dsh plugin --profile web add github:LarryE135/dsh-flash-presets#v0.4.6-alpha1

# 2) 通过 npm 安装指定版本
dsh plugin --profile web add dsh-flash-presets@0.4.6-alpha1

# 3) 离线安装：下载 Release 的 .tgz，在同目录运行并保留该文件
dsh plugin --profile web add ./dsh-flash-presets-0.4.6-alpha1.tgz
```

> [!TIP]
> - **Web** 使用上面的命令，安装后刷新页面。
> - **Desktop** 在「插件 → 添加插件」中粘贴 `github:LarryE135/dsh-flash-presets#v0.4.6-alpha1` 或下载的 `.tgz` 文件的绝对路径，安装后**完全退出并重启**。DSH `0.3.0-rc.4` 的 npm 版 CLI 会拒绝 `--profile desktop`。
> - 本版在 npm 使用 `next`。要安装 `0.4.6-alpha1`，请保留上面命令中的版本号。
> - 建议锁定精确版本，升级时用新版本号重新执行 `add`。当前源码要求 DSH `>=0.4.0-rc.2`。CI 只验证 `0.4.0-rc.2`，覆盖 Linux 和 Windows。该宿主要求 Node.js `^24.22.3` 或 `>=26.13.1`。

> [!WARNING]
> DSH `0.4.0-alpha.1` 会拒绝 Flash 正式包 `0.4.4` 的旧压缩字段。若两张卡变灰或旧会话打不开，请保留会话文件，安装 `0.4.5` 或更高版本后完全退出并重启 Desktop。详见[兼容性说明](docs/版本与兼容性.md)。
>
> **来回切换 DSH 版本时请分开存放数据。** DSH `0.3.0-rc.4` 和 `0.3.0-rc.5` 无法读取 `0.4.0-alpha.1` 写入的工作区。试用 alpha 前请备份数据，或在 Web 端为它指定独立的 `DSH_HOME`。

### 切换界面语言

在 DSH 客户端设置中选择中文、English 或 Русский，「Flash 预设」和计划模式面板会随即更新。新弹出的 `fl_bash` 审批卡也会使用所选语言。插件无需单独设置语言。

其他语言按 DSH 的回退规则显示，最终回退到英语。旧宿主若未提供语言服务，插件面板默认显示中文。

### 体检与卸载

```bash
# 一站式体检（版本 / 重复行 / YAML / 包完整性）
node ~/.dsh/profiles/web/node_modules/dsh-flash-presets/scripts/doctor.mjs --profile web

# 卸载
dsh plugin --profile web remove dsh-flash-presets
```

<details>
<summary>离线脚本安装（仅写入 0.1.7+ 静态预设，不含运行时）</summary>

若只需静态预设（不含设置工作台、计划模式、并发优化与 `fl-bash`），可使用基于 DSH `0.1.7`+ 插件行机制的安装脚本（切勿与插件卡叠加）：

```bash
git clone --depth 1 -b v0.4.6-alpha1 https://github.com/LarryE135/dsh-flash-presets.git
cd dsh-flash-presets
bash scripts/install.sh --profile web            # Windows：scripts\install.ps1 -Profile web
bash scripts/install.sh --uninstall --profile web
```

</details>

---

## 核心能力

### 1.「Flash 预设」设置工作台与按预设上下文滑块

自 `v0.4.4` 起，原「设置 → 计划模式」升级为可扩展的 **「设置 → Flash 预设」** 三标签工作台（独立安装 `dsh-plan-mode-ui` 时自动降级为单页「计划模式」）：

| 分区 | 能力 |
|---|---|
| **计划模式** | 配置全局默认档位（`关闭` / `轻量` / `研判`）、生效范围（`每次` / `自动` / `仅首轮`）、Max 模式与条件自动批准 |
| **上下文管理** | **每个 Flash 预设独立压缩阈值滑块（`10%–95%`，步长 `1%`）**，带默认刻度、快捷档位、可折叠 `retainTokens`（`0–500,000`）与自动压缩开关、一键恢复默认；可写宿主支持热同步，DSH 0.4 只读宿主会同时展示「已保存设置」与「当前实际生效值」并提示需重启 DSH 或重载预设后生效；被环境变量锁定时自动提示并置灰 |
| **组件与扩展** | 聚合运行状态、Windows Shell 隔离、前缀缓存/别名与交付门概览，并预留声明式分区与 `features` 存储扩展位 |

- **独立升级安全存储**：通过跨进程文件锁 + 原子替换写入 `$DSH_HOME/flash-presets/settings.json`（`schemaVersion: 1`），**不修改用户 `cordis.patch.yml`**，插件升级不丢设置。
- **压缩生效优先级**：`环境变量` > `设置面板 (settings.json)` > `profile 补丁` > `顶层 compaction-basic` > `预设默认（v3.5: 25% / balance: 35%）`。

### 2. 自适应混合双预设与省 Token 机制

| 预设 | ID | 默认压缩 | 适用场景 |
|---|---|---|---|
| **精简·混合 v3.5（`lean-v3.5`）** | `flash-lean-ptc-v3-5` | `25%` | **默认**。日常编程、脚本与批量任务（13 条强纪律，Token 与耗时最低） |
| **精简·混合 v3.5 balance** | `flash-lean-ptc-v3-5-balance` | `35%` | 弱约束均衡预设，面向复杂排障、重构与长上下文（4 条底线规则，去除早停限制，[详见说明](docs/lean-v3.7-hybrid.md)） |

DSH `0.4.0-rc.2` 默认保留最近 20,000 token 的原文。从 `0.4.1`（含 `0.4.1-alpha.1`）起，支持摘录的宿主默认使用 `compact_quote`，摘录上限为 5,000 token。手动设置 `retainTokens` 会启用原文保留。显式指定的 `retainTail` 和 `quoteTokens` 优先。

**原文保留模式**下，通过插件管理器安装的预设会检查 DSH 内置引擎的实际压缩阈值。如果阈值不超过 20,000 token，插件会将本次请求的默认保留量降至阈值的一半（向下取整）。手动配置保持原值，超限时提示可用范围。纯 YAML 安装没有这项运行时调整，遇到同类报错时请将 `retainTokens` 设为小于实际阈值的非负整数。

- **四套省 Token 机制**：自动轮次压缩（支持面板滑块与 `eager`/`late`/`off` 三档）+ 工具输出裁剪（`8192` 阈值，留头 `4096` / 尾 `1024`）+ 停用 6 个低频插件 + 精简行为纪律（`v3.5` 13 条 / `balance` 4 条，源码解析见 [省 Token 四机制](docs/技术文档-省token四机制.md)）。
- **自适应混合 + 零开销纠错**：启用 Computer Use 时顶层直调 `skill` 与 `cua_run_code`，仅在误用工具作用域时于原错误后附一句提示；无桌面或老宿主自动退回纯 PTC，常规路径 **0 额外 Token**。
- **旧会话零感承接**：9 个历史预设 ID 在内存中双轨映射至 `v3.5` / `v3.5 balance`，**绝不改写 `sessions/`**（详见 [预设 ID 契约](docs/预设-id-契约与升级.md)）。

### 3. 研判计划模式与零 Token「效率 & 验收」面板

点击输入框左侧计划图标打开四向自适应浮层（适配 `dsh-claude-style` 等第三方皮肤，分屏多会话独立隔离），顶部提供 **`计划`** · **`效率`** · **`验收`** 三页（当前会话存在运行满 10 秒的 `fl_bash` 任务时按需显示第 4 个 **`监控`** 页与任务数角标）：

- **三档计划模式**（默认 `off + auto`，不干扰日常短问答）：
  - **`off`（关闭）**：不介入，只退出插件开启的原生计划模式（保留手动 `/plan`）。面板切档立即保存，下一次模型请求前只应用最后的档位；发消息前先开再关不会注入切换提示。
  - **`light`（轻量）**：桥接原生计划评审卡，批准后直接执行。
  - **`assess`（研判）**：先只读调研并直接回答可行性、难度与权衡，再通过 `ask_user_question` 提问澄清，确认方向后再提交计划。
- **零 Token 效率 & 验收面板**（计划模式关闭时亦可用；仅本地读取当前分支最近 20,000 条事件，**不发消息、不重跑命令、零 Token 消耗**）：
  - **效率**：汇总 Token 构成、缓存命中率、工具耗时、PTC 子调用、连续失败、压缩次数、裁切后疑似重读及真实配置来源。
  - **验收**：追踪本轮计划验收清单，明确区分 **「模型标记完成」** 与 **「命令已验证（前台匹配且 exit 0）」**，一眼识别假完成。
- **前缀缓存稳定化**：将动态 `plan:policy` 与 DSH 0.4 的 `plan:status` 迁出 `system` 至追加式 `<system-reminder>`，统一恒定协议正文与滞后提醒通道，并将 0.4 分段式 `tools:sdk` 中的 `exit_plan_mode` 剥离至绝对末尾 `tools:sdk:tail`（OFF→ON 100% 保留整个 OFF `system` 前缀、ON→EXIT 0 字节变动；`DSH_FLASH_PRESETS_PROMPT_CACHE=0` 可关）。
- **条件自动批准与超时守卫**：`autoApprove` 只作用于计划评审卡，不影响提问卡；研判模式下仅在本轮回答提问或跟进确认后生效，首轮跳过提问直接提交仍弹评审卡。同步内置 PTC 10 分钟评审超时守卫（`DSH_FLASH_PRESETS_REVIEW_GUARD=0` 可关）。
- **宿主身份鉴权**：所有 `/api/plan-mode/*` 与 `/api/flash-presets/*` 路由均先经 DSH 宿主 `owner` 鉴权（fail-closed：`401` / `403` / `503`）叠加同源与请求头校验；无头环境可用 `DSH_PLAN_MODE_UI_HEADLESS=off` 静默禁用。

### 4. `fl-bash 1.2.7`（Windows x64 原生 Bash，默认开启）

- **随包引擎**。内置 [fl-bash 1.2.7](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.7)（3.26 MiB）。这次更新保护批量复制时已写入的文件，修正带引号的数组追加和内置 `jq` 的负数下标。内置 `readlink`/`expand`、`jq 1.7`（含 `-f`/`--raw-output0`/`path()` 等）、`awk isarray`、`exec` 跨控制流/函数重定向持久化、`ln`/`cp`/`mv` 同文件与 NTFS 符号链接保护及静态 `--check=read-only` AST 检查。命令替换 `$(...)` 保留非 UTF-8 字节，内建 `grep` 可从参数或模式文件读取这些字节。在 CP936 环境中，`cmd.exe /d /c dir /b` 返回的中文文件名可直接用于 `test -f` 和 `cat`。运行时从 `LOCALAPPDATA` 下的只读副本启动，避免升级时占用包内文件。
- **后台任务与监控**。宿主提供任务服务时，传入 `run_in_background: true` 会返回 DSH 的 `jobId`。用 `job_list` 查看状态、`job_output` 读取日志及退出码、`job_kill` 停止任务。默认仍在前台执行。前后台均受审批、沙箱和超时设置约束，默认超时 120 秒。当前会话中运行满 10 秒的 `fl_bash` 前后台任务可在浮层第 4 个「监控」页查看日志、进程树与中止（需同时启用 `planMode` 与 Web UI）。[调用示例](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md#dsh-后台任务)
- **自动转后台（默认关闭）**。在 `fl-bash` 的配置里开启 `promoteOnTimeout`，调用时省略 `run_in_background`。支持此功能的 DSH 会先等 `foregroundWaitMs`（默认 30 秒），超时仍在运行就返回原任务的 `jobId`。用 `job_output` 读取交接前后的日志。总时限从启动时算起，未传 `timeoutMs` 时使用 `maxTimeoutMs`（默认 10 分钟）。
- **Python 和 Node 路径**。工具说明演示如何将 `"/tmp/a b.txt"` 作为独立参数传入 Python，再用 `sys.argv[1]` 打开。`flash-sh` 会转换命令行路径参数，写进程序源码的 `/tmp/`、`/c/` 路径则保持原样。
- **默认隔离 `pwsh`**：Windows x64 的 Flash 预设在 `fl_bash` 注册后自动隐藏 `pwsh` 并拦截同名调用；需要双 Shell 时设 `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 并重启。
- **安全与审批边界**（610 条对抗用例，Windows 与 Linux 双路线沙箱检查，另有 50 项待命池检查。覆盖编译器、数据库、密钥与转换工具的写入目标，以及长命令首尾预览，详见 [`plugins/flash-sh/README.md`](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md) 与 [SECURITY.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/SECURITY.md)）：

| 运行路线 | 默认行为 | 始终单独确认 |
|---|---|---|
| **DSH 系统沙箱（默认 `sandbox: auto`）** | 经 `ctx.sandbox.confine` 跑在原生文件沙箱内，普通读写零弹窗；`SandboxedStandbyPool` 在 1.0.10 实测延迟为 **11–13 ms（10.8×）** | 沙箱越权重试（`sandbox_permissions`，单次不记忆）、写入会被当代码执行的敏感路径（`.git/`、`package.json`、`.npmrc`、`.env*`、`*.ps1`/`*.sh` 等，含 `sh -c`/内联解释器/`env`/`xargs` 隐式写）、构建入口（如 `make`、`cmake`）、编译器响应文件、敏感工具链变量，以及强推 / 删远端分支 / 发布命令（`npm publish`、`cargo publish`、`gh release create` 等） |
| **无沙箱回退（`approval: sandboxed`）** | 工作区内纯只读命令免审批。会话内按命令、操作和已识别的文件目标记忆，换目标或改为追加写入会重新询问 | 同上敏感写、归档解包（`tar -x`/`unzip`/`7z x`）、`rm -rf`、跨工作区/符号链接逃逸、`eval`/`source`/`. 脚本`、修改 `PATH`/`NODE_OPTIONS` 及无法解析语法 |

- **环境变量**　每次执行都从 DSH 的 `shellEnv` 读取当前会话的 `DSH_HOME`、`DSH_SHELL`、`DSH_SESSION_ID` 等受管变量。子进程不会继承父进程的 `DSH_*`、`AWS_*`、`GITHUB_*`、`NPM_CONFIG_*`、密钥、口令或含凭据的 URL。
- **关闭**　在插件页关闭 `fl-bash` 或设 `DSH_FL_BASH=0`。设 `DSH_FL_BASH_SANDBOX=0` 可退回按命令审批。

### 5. `run_code` 并发优化与交付门

- **`glob` / `grep` 只读并发**：保留宿主原生声明，旧宿主缺失时自动补标（`DSH_FLASH_PRESETS_CONCURRENCY=0` 可关）；PTC 执行模式遵循宿主与用户配置。
- **交付门（默认关闭）**：开启后（`deliveryGate.enabled: true` 或 `DSH_DELIVERY_GATE=1`）在回合收尾自动执行工作区内的 `verify.ps1` / `verify.sh`，未通过则将退出码与日志尾部回灌模型修复（默认最多 2 轮）。

---

## 配置开关

计划模式与各预设压缩滑块推荐直接在 **「设置 → Flash 预设」** 面板调整；如需通过 profile 补丁控制全部组件，在 `~/.dsh/profiles/<名称>/cordis.patch.yml` 按需覆写（仅写要改的段，环境变量优先级最高）：

```yaml
- id: flash-presets
  config:
    toolConcurrency: { enabled: true }   # glob/grep 只读并发（DSH_FLASH_PRESETS_CONCURRENCY=0）
    alias:           { enabled: true }   # 历史预设 ID 内存兼容（DSH_FLASH_PRESETS_ALIAS=0）
    planMode:        { enabled: true }   # 计划模式与设置工作台
    promptCache:     { enabled: true }   # 稳定提示前缀（DSH_FLASH_PRESETS_PROMPT_CACHE=0）
    preferFlBash:    { enabled: true }   # Win x64 隔离 pwsh（DSH_FLASH_PRESETS_PREFER_FL_BASH=0/1）
    hybridGuidance:  { enabled: true }   # 桌面按需提示与桌面、Shell 纠错（DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0）
    compaction: {}                       # 留空尊重面板与顶层配置；可选 mode: eager|late|off、thresholdRatio、retainTokens、auto
    deliveryGate:    { enabled: false }  # 交付门（DSH_DELIVERY_GATE=0/1）

- id: fl-bash
  config:
    enabled: true                        # Win x64 原生 Bash（DSH_FL_BASH=0）
    approval: sandboxed                  # sandboxed | read-only | off
    approvalMemory: session              # session | off
    sandbox: auto                        # auto | off（DSH_FL_BASH_SANDBOX=0/1）
```

`toolConcurrency` 默认只为 `glob` 和 `grep` 补充只读并发标记。`tools` 仅接受内置只读名单中的工具。确认第三方工具没有副作用后，可用 `toolConcurrency: { readOnlyTools: [mcp_github_get_file_contents] }` 按完整名称追加。插件无法核查远端实现，已知写入和执行工具仍会被拒绝。

> [!IMPORTANT]
> **请勿手改 `node_modules/dsh-flash-presets/`**：升级会整目录覆盖，请统一用设置面板、`cordis.patch.yml` 或环境变量调参（`doctor.mjs --backup-local-edits` 可备份本地手改）。仅关闭计划模式请设 `planMode: { enabled: false }`，切勿关闭整行 `flash-presets`。

---

## 排查与文档

**适用**：目标明确的编程 / 脚本 / 数据处理 / 文档交付、长会话与 Windows 命令行高频任务。
**不适用**：超出模型上限的竞赛难题（标准模式更稳，见 [实测证据](docs/实测证据.md)）、依赖 `time-context`/定时任务的工作流，或 `headless` profile。

```bash
node scripts/doctor.mjs --profile web --all
node scripts/diag-preset-load.mjs --profile desktop
```

| 症状 | 原因 | 处理 |
|---|---|---|
| 桌面端启动报 `failed to parse overlay`（#124） | `cordis.patch.yml` 首行含 UTF-8 BOM | 完全退出 DSH 后跑 `doctor.mjs --profile desktop --fix-bom` |
| 斜杠菜单消失 / `tool executor is unavailable` | 插件热重载后已开会话未重挂 | 重启 DSH，或设 `DSH_FLASH_PRESETS_SELFCHECK_HEAL=1` |
| 更新时报 `does not provide an export named 'readFileRetrySync'` | 新入口可能加载了旧模块 | 完全退出 DSH（含托盘）后重启。若仍报错，在原 profile 重装插件 |
| 规划中反复出现「收到执行请求」 | 多种消息共用这个标题 | 展开消息核对来源和正文。模型可用 `ask_user_question` 澄清或用 `exit_plan_mode` 提交计划。要取消规划，输入 `/plan off` |
| 预设列表出现重复同名项 | 脚本托管块与插件卡叠加 | 脚本 `--uninstall` 后仅保留插件卡 |
| `js-yaml` 报 `unknown tag` | 手工复制了带 `!!js` 标签的源文件 | 运行 `doctor.mjs --profile web --fix` |
| 升级 DSH 后预设或 `glob`/`grep` 缺失 | 旧版插件有上限，或 profile 内残留旧版 `@deepseek-ai/*` | 升级至 `0.4.3`+ 并按 `doctor.mjs` 第 `[9]` 节重装对齐 |

### 在 DSH Go（手机端）中使用

- **本机模式**：手机端使用 DSH 原生 `bash`，预设、计划模式与交付门照常生效。
- **远程模式**：连接电脑 DSH 时，审批卡首行直接展示命令（中文界面显示中文）；**请慎用「本对话都允许」**（会自动放行后续所有审批含强推、发包与敏感路径写入）；远程主机 `fl-bash` 设置请在电脑网页版或 `cordis.patch.yml` 修改。

<details>
<summary>展开查看：桌面端离线崩溃摘要（#125）与旧版迁移细节</summary>

- **离线崩溃摘要（#125）**：`node scripts/diag-preset-load.mjs --crash-log "<crash-*-host.log>"` 提取不含路径与会话 ID 的安全诊断 JSON。
- **旧版迁移**：Windows 从 `0.4.2` 或更早版本升级前请先完全退出 DSH；`0.3.2` 及以前按旧行 ID 写的覆盖自动换算生效；若曾单独安装 `dsh-plan-mode-ui` 或旧版 `dsh-flash-sh` 请先 `dsh plugin remove`；旧版 `--with-runtime` 块可用 `node scripts/tune-runtime.mjs --revert --profile web` 撤销。

</details>

### 开发校验与文档索引

```console
npm run verify                             # 17 项仓库权威闸门
node plugins/flash-sh/test/unit.mjs        # fl-bash 单元测试
node plugins/flash-sh/test/adversarial.mjs # fl-bash 安全对抗回归
bash scripts/selftest.sh                   # 安装 / 卸载 / 发布守卫自测
```

> `cordis.patch.yml` 由 `npm run build` 合成，`lib/` 与 `vendor/` 由 `sync-lib.mjs` / `sync-fl-bash.mjs` 同步，请勿手改派生文件。贡献规范见 [CONTRIBUTING.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/CONTRIBUTING.md)。

| 文档 | 说明 |
|---|---|
| [CHANGELOG](docs/CHANGELOG.md) | 完整版本变更日志 |
| [版本与兼容性](docs/版本与兼容性.md) | DSH 宿主兼容矩阵与发版记录 |
| [自适应混合工具说明](docs/lean-v3.7-hybrid.md) | `lean-v3.5` & `balance` 混合工具与纠错机制 |
| [省 Token 四套机制](docs/技术文档-省token四机制.md) | 压缩、裁剪、停用插件与行为规则源码解析 |
| [精简预设实现细节](docs/技术文档-精简预设实现.md) | 组合包结构、源码同步链、安装合并器与校验闸门 |
| [研究与实验归档](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md) | 历史基准数据与复现说明 |
| [预设 ID 契约与升级](docs/预设-id-契约与升级.md) | 双轨内存别名与零改写会话保障 |
| [fl-bash 文档](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md) · [SECURITY.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/SECURITY.md) | 沙箱策略、命令分类器与安全响应 |

---

## 版本历史

### v0.4.6-alpha1（2026-12-31）

- 适配 DSH `0.4.1-alpha.1`。两张 Flash 预设恢复 `cua_run_code`，保留已有的桌面工具设置和旧会话的预设 ID。
- 预设名称、设置面板、计划模式和新弹出的审批卡支持中文、英语和俄语。切换语言无需重新连接。感谢 [@exxperto](https://github.com/exxperto)！
- Windows x64 内置 `fl-bash 1.2.7`，修复批量备份覆盖问题。待命进程不可用时，长脚本也能通过标准输入执行。
- 减少 `git branch -avv` 等只读查询的审批。沙箱回退时，更换写入目标或改为追加会重新请求确认。

### v0.4.5（2026-12-27）

该版本手工发布到 npm，未附来源证明。`0.0.0-stage` 为历史占位版本，`0.3.3` 已弃用。

- 适配 DSH `0.4.0-rc.1`，稳定工具说明的提示缓存。修复 PTC 依赖重复安装时 `run_code` 调用工具报 `binding resolution must be lossless JSON` 的问题。
- 计划模式按下一次模型请求前的最终选择切档。修复同一步重复评审、延迟批准被误判取消，以及多个会话共用目录时误用他人计划的问题。
- Windows x64 升级至 `fl-bash 1.2.3`，修复空路径、备份目录和文件自追加问题。包含两个 alpha 版的后台任务、长任务监控和旧会话兼容修复。
- 修复设置保存被卡住和效率页保留比例显示错误。已有预设 ID、默认压缩阈值和历史会话映射保持不变。

### v0.4.5-alpha2（2026-12-25）

- Windows 下的 `fl_bash` 支持 DSH 托管的后台任务。可在测试或构建期间继续工作，运行满 10 秒后可在监控面板查看日志、进程树和资源占用，或手动中止。
- 升级至 `fl-bash 1.1.7`，修复中文文件名、非 UTF-8 模式匹配和退出码误报。新增 `encoding: "raw"`，可按字节取回输出。
- 保留 DSH `0.4.0-alpha.1` 的预设和会话兼容修复。最低支持版本仍为 `0.2.1-rc.5`。

### v0.4.5-alpha1（2026-12-24，预览版）

- 修复 DSH `0.4.0-alpha.1` 中两张卡不可选、旧会话无法打开的问题。最低宿主要求保持 `0.2.1-rc.5`。
- 改进 Windows 桌面首次调用和 PowerShell 引号纠错。`fl_bash` 加入 Python 路径传参示例，内置 `fl-bash 1.1.4`。

### v0.4.4（2026-12-22）

- **上下文设置**。可以在「Flash 预设」面板分别调整两张预设的压缩阈值和保留量。已有手动配置继续生效。
- **均衡预设**。`v3.5 balance` 从 13 条规则精简为 4 条，默认压缩阈值从 40% 降至 35%。`lean v3.5` 仍为 25%。旧会话沿用原 ID。
- **兼容性**。内置 [fl-bash 1.1.2](https://github.com/LarryE135/fl-bash/releases/tag/v1.1.2)，修复计划模式退出、工具可见性、热更新与 Windows 沙箱并发问题。

### v0.4.3（2026-12-20）

- **自适应混合双预设**：正式上线 `lean-v3.5`（默认 `25%` 效率优先）与 `lean-v3.5 balance`（默认 `40%` 长文均衡），开桌面直调 `skill`/`cua_run_code` + 零开销纠错，无桌面自动退回纯 PTC；9 个历史预设 ID 双轨无感承接。
- **Windows `fl-bash 1.0.10` 与 `pwsh` 隔离**：升级内置 [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10)，Windows Flash 预设默认隔离 `pwsh`，独立副本启动消除升级锁文件。
- **全仓安全审计加固**：覆盖 DSH `0.2.1-rc.5` 至 `0.3.0-rc.4` 共 10 个版本回归验证。

<details>
<summary>更早版本速览（完整日志见 CHANGELOG.md）</summary>

| 版本 | 日期 | 核心变化 |
|---|---|---|
| **v0.4.2** | 2026-12-15 | 零 Token 效率/验收面板、`fl-bash 1.0.6`、Desktop BOM 修复（#124）与崩溃摘要（#125） |
| **v0.4.1** | 2026-12-12 | `fl-bash 1.0.4`、取消 DSH 版本上限（`>=0.2.1-rc.5`）、PTC 跟随宿主设置 |
| **v0.4.0** | 2026-12-10 | 研判模式（`assess`）、前缀缓存稳定化、压缩三档、`fl-bash` 沙箱待命池 10.8×、包完整性清单与发布工作流配置 |
| **v0.3.5** | 2026-12-05 | `fl-bash 1.0.2` 安全修复、默认接入 DSH 系统沙箱（40 命令审批 18 → 0） |
| **v0.3.4** | 2026-11-27 | 插件页 6 → 4 简并、首次随包内置 Windows `fl-bash` |
| **v0.3.2** | 2026-11-17 | 自动批准动效、默认上下文瘦身、交付门默认关闭、`#29` 评审超时守卫 |

完整记录见 [docs/CHANGELOG.md](docs/CHANGELOG.md)。

</details>

---

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。
