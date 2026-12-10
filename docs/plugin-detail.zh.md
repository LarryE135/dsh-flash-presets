为 DeepSeek V4.1 Flash 调校的 DeepSeek Harness 预设：默认 25% 自动压缩（支持 `eager`/`late`/`off` 三档切换且保留用户手动配置）、裁切过长的工具输出、关掉低频工具、用 run_code 合并调用。它不改变模型能力上限，只让能力范围内的任务花更少的预算。

### 两个预设

| 预设 | id | 规则 | 何时用 |
| --- | --- | --- | --- |
| 精简·PTC v3（lean-v3） | `flash-lean-ptc-v3` | 13 条 | 默认，适合绝大多数日常工作 |
| 精简·PTC v3 balance | `flash-lean-ptc-v3-balance` | 3 条 | 约束更弱，适合需要模型发挥的场景 |

在新会话的预设选择里挑一个即可。两者共用同一套压缩 / 裁切参数（默认 `0.25` / 保留 20k，可通过 `DSH_FLASH_PRESETS_COMPACTION=eager|late|off`、`id: flash-presets` 的 `config.compaction` 或顶层 `compaction-basic` 手动覆写，升级不丢失）。

### 运行时组件（组件列表里的「Flash 精简预设」一行）

这一行下面挂着五个功能，各自按需要的宿主服务启动，缺哪个服务只影响对应功能：

- **run_code 优化**：`glob` / `grep` 只读并发（关闭：`DSH_FLASH_PRESETS_CONCURRENCY=0`）；另外补丁层自带 `ptc-runtime` 常驻运行时覆盖（对整个 profile 生效，仅在移除插件卡时撤销）。
- **计划模式**：输入框左侧的计划按钮与面板，设置在「设置 → 计划模式」。桌面端没有 web 服务时不启动。
- **前缀缓存稳定**：自动将原生 `plan:policy` 与 todo 滞后提醒移出 `system` 改为追加式消息、统一恒定 `TODO SYNC`/研判文本，并把 `exit_plan_mode` 排到 SDK 末尾，避免长会话进出计划模式打断前缀缓存（关闭：`DSH_FLASH_PRESETS_PROMPT_CACHE=0`）。
- **旧会话兼容**：早期版本用过的 5 个历史预设 id 映射到 `flash-lean-ptc-v3`，旧会话照常打开。纯内存，不改会话文件。
- **交付门**（默认关）：工作区里有 `verify.sh` / `verify.ps1` 时，回合收尾自动验收，不通过就把失败清单交回模型。

单独开关某个功能：在 profile 补丁里给 `id: flash-presets` 写 `config.planMode` / `toolConcurrency` / `promptCache` / `compaction` / `alias` / `deliveryGate`（不要直接改 `node_modules/` 下的包内文件，否则升级会覆盖）。0.3.2 及以前按旧组件 id（`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate`）写的覆盖升级后仍然生效。关掉整行会连旧会话兼容一起关掉。

Windows 上的 Bash 工具 **fl-bash** 是插件页上单独的组件（**默认开启**，随本包发行，装好即用；exe 约 1.7 MB，只在 Windows x64 上注册工具，其他平台这一行只写一行说明）。不想要就在插件页关掉这一行，或给 `id: fl-bash` 写 `config.enabled: false`（环境变量 `DSH_FL_BASH=0` 也行）。有 DSH 沙箱时它和原生 pwsh 一样在沙箱里运行，只在升级沙箱权限、写 `.git/`、`package.json` 这类会被当代码执行的文件、强推或发布时问你；沙箱不可用时退回按命令审批：纯只读命令（ls、cat、grep 等，命令行上的文件都在工作区内）免问，其余命令按命令名记忆、一个会话只问一次，危险命令每次都问。

开关示例、实测数据与版本兼容表见 [GitHub](https://github.com/LarryE135/dsh-flash-presets)。
