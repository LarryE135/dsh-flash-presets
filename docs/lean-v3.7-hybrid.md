# 自适应混合工具（lean v3.5 / v3.5 balance，原 v3.7 架构 + R2b）

自 0.4.3 起两张预设均接入本架构。**0.4.5-alpha2 的默认配置**为 **精简·混合 v3.5（`flash-lean-ptc-v3-5`，`order: 27`，13 条规则，默认 `0.25 / 20,000 tokens`，效率优先并保留 `3+` 批量折叠）** 与 **精简·混合 v3.5 balance（`flash-lean-ptc-v3-5-balance`，`order: 30`，4 条底线规则，默认 `0.35 / 20,000 tokens`，面向复杂排障、重构与长上下文的弱约束均衡预设）**，另外 9 个旧/退役 ID 通过运行时别名双轨兼容。

## 架构特点

| 场景 | 顶层工具布局 | 说明 |
|---|---|---|
| 启用 Computer Use（`cua_run_code` 与 `skill` 均可见） | `cua_run_code`、`run_code`、`skill` | 桌面与技能直调（消除双层 PTC 嵌套），编程工具保留 `run_code` 批量执行（并发子调用沿用宿主默认 10）。 |
| 未启用 Computer Use（CLI / Web / 禁用 CUA / `restrict` 拒绝） | `run_code` | 自动退回纯 PTC，`skill` 留在 SDK 内可与 `glob`/`read` 折叠调用，注入标准 `PTC_ONLY` 说明，与纯编程 PTC 体验完全一致。 |

### 按需示例与 R2b 动态纠错

- **Windows 桌面示例**通过同一个 `systemPrompt.context` 按需提供。两张预设都要求桌面工具可见，并完整读取可信的 `computer-use` 技能或通过对应斜杠命令加载。OpenCode Go 的 `deepseek-v4.1-flash` 沿用完整示例。其他 DeepSeek V4 / V4.1 Flash 路由使用短示例，强调顶层 `cua_run_code`、单独检查权限和锁屏，以及异步获取窗口。未启用桌面时无此提示。
- **R2b 纠错**在工具抛出匹配错误时追加说明。除了区分 `run_code`、`skill` 与 `cua_run_code` 的调用范围，还会提示用 `await app.getWindows()` 枚举窗口。当程序把未等待的 `app.getWindow(id)` 结果赋给变量，随后该变量的窗口方法报错时，会提示补上 `await`。
- **Shell 工具说明**在 `fl_bash` 可用时展示路径规则和单文件读取示例。Windows 上把 `"/tmp/a b.txt"` 作为独立参数交给 Python，程序可通过 `sys.argv[1]` 获取转换后的路径。这个示例不改变工具调用顺序或审批设置。
- **Shell 纠错**独立于桌面功能。误用 Shell 工具名时，只有当前步骤能调用本插件的 `fl_bash` 才会推荐它。Windows 上，插件核对命令与错误输出，识别 PowerShell 双引号内变量被 Bash 展开、Python 或 Node 内嵌源码使用未转换路径这两类问题。支持 `additionalContexts` 的宿主会在下一步收到固定提示，同一步同类问题只提示一次。保留原始结果与审批决定，不自动重试。
- 设置环境变量 `DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0` 或在 profile 补丁中设置 `flash-presets.config.hybridGuidance.enabled: false` 可关闭上述提示。此开关不改变 `fl_bash` 的工具描述或 Python 编码设置。

## 安装与回退

自适应混合展示层依赖本包导出的 `dsh-flash-presets/hybrid` 运行时插件（按能力选择混合注册表或宿主原生 PTC），**推荐通过插件管理器安装完整 `.tgz` 包**（脚本式纯 YAML 安装默认写入 `v3.5` 并自动切回原生 PTC，不含 `v3.5 balance` 与 R2b 运行时）：

```console
# 从 GitHub 标签安装
dsh plugin --profile web add github:LarryE135/dsh-flash-presets#v0.4.5-alpha2

# 或下载 Release 的 .tgz，在文件所在目录运行，安装后请保留该文件
dsh plugin --profile web add ./dsh-flash-presets-0.4.5-alpha2.tgz
```

Windows 首次从 0.4.2 或更早版本升级时，请先退出所有使用该配置的宿主，等待旧 Shell 结束。Desktop 端在插件管理中安装/更新后完全退出并重启，新建会话可按需选择 **精简·混合 v3.5（lean-v3.5）** 或 **精简·混合 v3.5 balance（自适应 + R2b）**。降级到不含新 ID 的旧包前，请先切换相关会话。
