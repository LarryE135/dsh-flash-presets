# 自适应混合工具（lean v3.5 / v3.5 balance，原 v3.7 架构 + R2b）

自 0.4.3 起两张预设均接入本架构。**0.4.4 的默认配置**为 **精简·混合 v3.5（`flash-lean-ptc-v3-5`，`order: 27`，13 条规则，默认 `0.25 / 20,000 tokens`，效率优先并保留 `3+` 批量折叠）** 与 **精简·混合 v3.5 balance（`flash-lean-ptc-v3-5-balance`，`order: 30`，4 条底线规则，默认 `0.35 / 20,000 tokens`，面向复杂排障、重构与长上下文的弱约束均衡预设）**，另外 9 个旧/退役 ID 通过运行时别名双轨兼容。

## 架构特点

| 场景 | 顶层工具布局 | 说明 |
|---|---|---|
| 启用 Computer Use（`cua_run_code` 与 `skill` 均可见） | `cua_run_code`、`run_code`、`skill` | 桌面与技能直调（消除双层 PTC 嵌套），编程工具保留 `run_code` 批量执行（并发子调用沿用宿主默认 10）。 |
| 未启用 Computer Use（CLI / Web / 禁用 CUA / `restrict` 拒绝） | `run_code` | 自动退回纯 PTC，`skill` 留在 SDK 内可与 `glob`/`read` 折叠调用，注入标准 `PTC_ONLY` 说明，与纯编程 PTC 体验完全一致。 |

### 按需示例与 R2b 动态纠错

- **按需 SDK 示例（`directNote`）**：在 Windows 上匹配 `opencodego` + `deepseek-v4.1-flash`、使用 `flash-lean-ptc-v3-5` 或 `flash-lean-ptc-v3-5-balance` 且完整读取可信 `dsh-cua` 的 `computer-use` 技能后，以追加式 `systemPrompt.context` 注入一次操作要点（不影响前缀缓存），明确每轮单独检查权限、无等待要求不反复轮询，以及 `w.show()` 还原截图后直接作答不尝试重新最小化。
- **R2b 显式并列工具纠错**：仅在工具执行实际抛出匹配错误且当前会话可见 CUA 工具时于原错误后追加一句说明（无桌面会话与成功路径零开销、不自动重试、尊重审批与下游拒绝决策），覆盖读技能前后的 `cua` / `tools.cua_run_code`、`tools.skill`、反向 `cua_run_code` 内的 `tools` 误用及 `listWindows`。
- **关闭开关**：环境变量 `DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0` 或 profile 补丁 `flash-presets.config.hybridGuidance.enabled: false`。

## 安装与回退

自适应混合展示层依赖本包导出的 `dsh-flash-presets/hybrid` 运行时插件（按能力选择混合注册表或宿主原生 PTC），**推荐通过插件管理器安装完整 `.tgz` 包**（脚本式纯 YAML 安装默认写入 `v3.5` 并自动切回原生 PTC，不含 `v3.5 balance` 与 R2b 运行时）：

```console
# 从 GitHub 标签安装
dsh plugin --profile web add github:LarryE135/dsh-flash-presets#v0.4.4

# 或下载 Release 的 .tgz，在文件所在目录运行，安装后请保留该文件
dsh plugin --profile web add ./dsh-flash-presets-0.4.4.tgz
```

Windows 首次从 0.4.2 或更早版本升级时，请先退出所有使用该配置的宿主，等待旧 Shell 结束。Desktop 端在插件管理中安装/更新后完全退出并重启，新建会话可按需选择 **精简·混合 v3.5（lean-v3.5）** 或 **精简·混合 v3.5 balance（自适应 + R2b）**。降级到不含新 ID 的旧包前，请先切换相关会话。
