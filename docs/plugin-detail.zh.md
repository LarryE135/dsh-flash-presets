为 DeepSeek V4.1 Flash 调校的 DeepSeek Harness 预设：自适应混合预设 lean v3.5 默认 25%、v3.5 balance 默认 35%（1M 窗口 ≈ 350K）自动压缩（支持 `eager`/`late`/`off` 三档切换且保留用户手动配置）、裁切过长的工具输出、关掉低频工具、用 run_code 合并调用。它不改变模型能力上限，只让能力范围内的任务花更少的预算。

### 两个现役预设

| 预设 | id | 规则 | 何时用 |
| --- | --- | --- | --- |
| 精简·混合 v3.5（lean-v3.5） | `flash-lean-ptc-v3-5` | 13 条 | 默认效率预设（0.25）：日常开发与批量任务最省最快，保留 3+ 批量折叠，有桌面直调 `skill`/`cua_run_code` + R2b 纠错，无桌面自动退回纯 PTC |
| 精简·混合 v3.5 balance（自适应 + R2b） | `flash-lean-ptc-v3-5-balance` | 4 条 | 弱约束均衡预设（0.35）：去除早停与轮次限制，适合复杂排障、重构与长上下文，有桌面直调 `skill`/`cua_run_code` + R2b 纠错，无桌面自动退回纯 PTC |

在新会话中选择预设。DSH `0.4.0-rc.2` 默认保留最近 20,000 token 的原文。从 `0.4.1`（含 `0.4.1-alpha.1`）起，支持摘录的宿主默认使用 `compact_quote`，摘录上限为 5,000 token。手动设置 `retainTokens` 会启用原文保留。显式指定的 `retainTail` 和 `quoteTokens` 优先。压缩优先级：环境变量 > 「设置 → Flash 预设 → 上下文管理」面板（写入 `$DSH_HOME/flash-presets/settings.json`）> `flash-presets.config.compaction` > 顶层 `compaction-basic` > 预设默认。显式 `eager` 会让两张卡都采用 0.25。旧效率轨 `v3`（及更早 5 条历史 id）由运行时别名无感映射至 `v3.5`；原 `v3.7` / `v3 balance` / `v3.6` 映射至 `v3.5 balance`（缺少混合注册表时使用宿主原生 PTC，仅当目标不可用时回落 `v3.5`），不在 GUI 与插件页重复建卡。

### 运行时组件（组件列表里的「Flash 精简预设」一行）

每项功能在所需的宿主服务可用时独立启动。

- **run_code 优化**：`glob` / `grep` 只读并发（关闭：`DSH_FLASH_PRESETS_CONCURRENCY=0`）；PTC 执行模式沿用宿主与用户配置，组合包不强制常驻。
- **计划模式与设置工作台**：输入框左侧的计划/效率/验收按钮与浮层（当前会话存在运行满 10 秒的 `fl_bash` 任务时按需显示第 4 个「监控」页与角标，需同时启用 `planMode` 与 Web UI），统一设置在「设置 → Flash 预设」（含「计划模式」「上下文管理」按预设滑块与「组件与扩展」三分区）。桌面端没有 web 服务时不启动。
- **前缀缓存稳定**：自动将原生 `plan:policy`、DSH 0.4 动态 `plan:status` 与 todo 滞后提醒移出 `system` 改为追加式消息、统一恒定 `TODO SYNC`/研判文本，并将 0.4 分段式 `tools:sdk` 中的 `exit_plan_mode` 剥离至绝对末尾 `tools:sdk:tail`（OFF→ON 100% 保留整个 OFF `system` 前缀、ON→EXIT 0 字节变动；关闭：`DSH_FLASH_PRESETS_PROMPT_CACHE=0`）。
- **Windows Shell 隔离**默认在 Windows x64 的两个现役 Flash 预设生效。`fl_bash` 注册后，模型只能使用它作为内置 Shell。设置 `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 并重启可恢复双 Shell。组件卸载后沿用宿主的原生工具。此选项不限制其他程序启动 PowerShell 子进程。
- **桌面与 Shell 纠错**适用于两张现役预设及其承接的旧会话。Windows 上，DeepSeek V4 / V4.1 Flash 读完可信的 `computer-use` 技能后会收到桌面调用示例。即使未启用桌面，插件也能提示 Shell 工具名误用、PowerShell 引号冲突和内嵌脚本路径错误。插件不会自动重试。设 `DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0` 可关闭这些提示。
- **旧会话兼容**：退役的 `v3` 与更早 5 条历史预设 id 映射至 `v3.5`，原 `v3.7` / `v3 balance` / `v3.6` 映射至 `v3.5 balance`（目标不可用时回落 `v3.5`），旧会话照常打开。纯内存，不改会话文件。
- **交付门**（默认关）：工作区里有 `verify.sh` / `verify.ps1` 时，回合收尾自动验收，不通过就把失败清单交回模型。

在 profile 补丁的 `id: flash-presets` 行下，可通过 `config` 中的 `planMode`、`toolConcurrency`、`promptCache`、`preferFlBash`、`hybridGuidance`、`compaction`、`alias` 或 `deliveryGate` 单独调整各项功能。升级会覆盖 `node_modules/` 下的包内文件。0.3.2 及以前按旧组件 id（`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate`）写的覆盖升级后仍然生效。关掉整行会连旧会话兼容一起关掉。

Windows 上的 Bash 工具 **fl-bash** 是插件页上单独的组件（**默认开启**，随本包发行，装好即用；exe 约 3.26 MiB，只在 Windows x64 上注册工具，其他平台这一行只写一行说明）。不想要就在插件页关掉这一行，或给 `id: fl-bash` 写 `config.enabled: false`（环境变量 `DSH_FL_BASH=0` 也行）。有 DSH 沙箱时它和原生 pwsh 一样在沙箱里运行，只在升级沙箱权限、写 `.git/`、`package.json` 这类会被当代码执行的文件、强推或发布时问你；沙箱不可用时退回按命令审批：纯只读命令（ls、cat、grep 等，命令行上的文件都在工作区内）免问，会话内的审批记忆同时匹配命令、操作和已识别的文件目标，危险命令每次都问。

开关示例、实测数据与版本兼容表见 [GitHub](https://github.com/LarryE135/dsh-flash-presets)。
