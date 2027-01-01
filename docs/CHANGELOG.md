# 变更日志

> **版本口径（2027-01-01 整理；本日志逐版条目自 0.2.6 起，更早的 0.1.0–0.2.5 摘要见 [版本与兼容性.md](版本与兼容性.md)）**：对外发布过 **0.2.6**（GitHub tag）、**0.2.7**（GitHub tag，npm 跳过）、
> **0.2.8**（GitHub tag + npm）、**0.2.9**（GitHub tag + Release + npm，2026-11-07 02:23 CST 发布）、**0.3.0**（GitHub tag + Release + npm，2026-11-07 发布；原计划名为 0.2.10）、**0.3.1**（GitHub tag `04b889e` + Release + npm，2026-11-12 发布）、**0.3.2**（GitHub tag `ea8c3d8` + Release + npm，2026-11-17 发布）、**0.3.3**（2026-11-17 **误发**：`npm publish` 已发出，现已 `npm deprecate`，不是正式版；**内容与 0.3.2 不同** —— 0.3.3 缺第四轮 6 项修复，详见下方 0.3.3 段）、**0.3.4**（GitHub tag + Release + npm，2026-11-27 发布）、**0.3.5**（GitHub tag + Release + npm，2026-12-05 发布）、**0.4.0**（2026-12-10 发布）、**0.4.1**（2026-12-12，GitHub 和 npm）、**0.4.2**（2026-12-15，GitHub 和 npm）、**0.4.3**（2026-12-20，整合本地候选 0.5.0-rc.1–rc.8 后以 0.4.3 正式发布）、**0.4.4**（2026-12-22，GitHub Release + npm）、**0.4.5-alpha1**（2026-12-24，GitHub Release + npm 预览版）、**0.4.5-alpha2**（2026-12-25，GitHub Release + npm）、**0.4.5**（2026-12-27，正式版）、**0.4.6-alpha1**（2026-12-31，预览版）。0.2.6 定稿时并入的迭代号 0.2.7–0.2.14 从未单独发布，与 0.2.7
> 这个正式版本号无关 —— 那批内容现已改名为 `0.2.6-iterN`，仍作为「同日迭代」下的四级标题保留。
>
> 本次版本为 **0.4.6-alpha2**，npm 渠道为 `next`。

## 0.4.6-alpha2（2027-01-01）DSH 0.4.0-rc.2、计划模式与 fl-bash 1.2.9

### 更新内容

1. **减少压缩后重新带入的原文。** 在 DSH `0.4.0-rc.2` 上，两张 Flash 预设现在也默认使用 `compact_quote`，摘录上限为 5,000 token。手动配置的原文保留策略和摘录上限继续生效。
2. **切换计划模式时减少重复的工具说明。** 插件只把 `exit_plan_mode` 拆到提示末尾，计划规则和状态由 DSH 更新。Windows 隐藏 `pwsh` 时也会移除对应提示。
3. **默认沿用 DSH 的只读并发设置。** 需要额外并发标记或桌面与 Shell 纠错提示时，可分别开启 `toolConcurrency` 和 `hybridGuidance`。旧会话仍可通过原预设 ID 打开。
4. **长命令转后台时可以直接看到已有输出。** `promoteOnTimeout` 仍默认关闭。手动开启后，默认等待 90 秒，随后返回 `kind: "promoted"`、任务 ID 和初始输出。若任务名额已满且命令尚未启动，自动模式会回到前台执行一次。
5. **Windows x64 内置 [fl-bash 1.2.9](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.9)。** 修复 Windows 命令查找、临时目录选择和内置 `jq` 的流式处理问题。此版组合包最低要求 DSH `0.4.0-rc.2`。

### 升级说明

- 请先将 DSH 升级到 `0.4.0-rc.2` 或更高版本。两张预设已移除五行失效的插件配置，并关闭 `interrupt_agent`。历史 ID 映射不变。
- 已启用自动转后台的脚本请处理 `kind: "promoted"`，通过 `job_output` 续读日志。显式传入 `run_in_background: true` 仍立即返回 `kind: "background"`。需要原等待窗口时可显式设置 `foregroundWaitMs: 30000`。

## 0.4.6-alpha1（2026-12-31）DSH 0.4.1、三语界面与 fl-bash 1.2.7

### 更新内容

- Flash 预设名称、设置页、计划面板和新弹出的 `fl_bash` 审批卡会跟随 DSH 切换中文、英语或俄语，切换时保持连接。新增俄语 README。感谢 [@exxperto](https://github.com/exxperto) 的贡献（[#190](https://github.com/LarryE135/dsh-flash-presets/pull/190)、[#196](https://github.com/LarryE135/dsh-flash-presets/pull/196)）。
- Windows x64 随包引擎更新至 [fl-bash 1.2.7](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.7)，修复批量备份覆盖、带引号的数组追加和内置 `jq` 的负数下标处理。
- Windows 长脚本在待命池未命中时也能通过标准输入传入引擎，避免触发命令行长度限制。沙箱下的简单 Python 输出探针可带 `-B`、`-I` 和 `-X utf8` 等选项，其他内联代码仍按原策略审批（[#199](https://github.com/LarryE135/dsh-flash-presets/issues/199)）。
- 适配 DSH `0.4.1-alpha.1`，恢复两张 Flash 预设的 `cua_run_code`。显式选择或禁用桌面工具时以用户设置为准。离线检查按宿主清单区分 `chat` 与 `cordis`，并补充验收标题嵌套、并列小节和多语言预设标签测试。

### 升级说明

- 最低支持 DSH `0.2.1-rc.5`，两张预设的 ID、历史会话映射和默认压缩阈值不变。npm 使用 `next`，可指定 `dsh-flash-presets@0.4.6-alpha1` 安装。
- 如果曾用 `toolConcurrency.tools` 添加第三方只读工具，请确认它没有副作用，再把完整名称移到 `toolConcurrency.readOnlyTools`。已知写入工具和命令执行工具不能加入并发名单。

### 其他修复

- 修正 Windows 自检在精简环境中误报平台的情况。取消、真正的超时和脚本主动返回 124 可分别识别。长命令在握手前退出时保留沙箱启动器的非零退出码。
- 修正 `git branch -avv` 等列表查询的多余审批。沙箱回退时，换写入目标或改为追加需要重新确认。已识别的复制源、归档输入或脚本位于工作区和临时目录之外时，插件不会复用或保存审批。
- 收紧 fl-bash 的编译器和包管理器输出、工具链环境变量、构建入口、工程配置及会话审批记忆检查。
- 停用提示缓存时清理历史工具声明。共享目录可识别前台 `fl_bash` 的简单计划写入。只读并发改为名单制。
- 修复安装和卸载时主目录不一致、空 YAML 覆盖未复位及已解析宿主依赖加载失败时误用另一份模块的问题。
- 收紧发布权限核验，增加来源证明、标签和附件复查。详见 [发布流程](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/PUBLISHING.md)。

## 0.4.5（2026-12-27）DSH 0.4 RC1、计划模式与 fl-bash 1.2.3

### 更新内容

1. **适配 DSH `0.4.0-rc.1`。** 修复两张 Flash 预设在 DSH `0.4.0-alpha.1` 上变灰、旧会话打不开的问题。优化工具说明的排列，减少相邻请求之间的提示缓存失效。修复装有多份 PTC 依赖时，`run_code` 调用工具报 `binding resolution must be lossless JSON` 的问题。见 [#186](https://github.com/LarryE135/dsh-flash-presets/issues/186)。

2. **计划模式按最后选择的档位生效。** 发消息前连续切换「关闭」「轻量」「研判」，不再反复插入进出计划模式的通知。修复同一步重复弹出评审、批准后跨回合等待被误判为取消的问题。多个会话同时在一个目录里规划时，只有确认计划文件由本会话写入，才会自动续跑。感谢 [@Altairpaca](https://github.com/Altairpaca) 对档位切换的改进（[#175](https://github.com/LarryE135/dsh-flash-presets/pull/175)）。

3. **Windows x64 内置 [fl-bash 1.2.3](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.3)。** 修复空路径误删文件、备份时覆盖非空目录和文件向自身追加的问题。改善中文文件名和非 UTF-8 输出的处理。长命令的审批预览同时显示开头和结尾，减少沙箱提权时的重复确认。

4. **构建和测试可以放到后台跑。** 在支持后台任务的 DSH 中，`fl_bash` 可通过 `run_in_background: true` 返回 `jobId`。前后台命令运行满 10 秒后，都可以在当前会话查看日志、进程树和资源占用，或手动停止。

5. **修复设置保存和效率面板的显示问题。** 设置请求超时后，后续修改仍可保存。按比例保留上下文时，「效率」页会显示宿主实际使用的比例。两张预设也会遵守用户明确提出的跳过测试要求，并说明哪些测试没有运行。

### 升级说明

已安装 `0.4.4`、`0.4.5-alpha1` 或 `0.4.5-alpha2` 的用户可直接升级。两张预设的 ID、默认压缩阈值（25% 和 35%）及 9 个历史 ID 的映射保持不变，无需改写会话文件。Desktop 用户请在更新后完全退出并重启。

最低支持 DSH `0.2.1-rc.5`。离线安装请下载 `dsh-flash-presets-0.4.5.tgz`，附件 `SHA256SUMS.txt` 用于核对安装包和 `git archive` 归档。ZIP 按 `.gitattributes` 排除了 `plugins/` 下的源码和测试。

### 其他修复

- 热重载期间保持历史别名可用，旧配置按宿主的整段替换规则迁移。修复桌面操作提示缺失、子代理挤占主会话验收状态和工具并发标记残留。
- 安装器保留用户已删除或禁用的 PTC 配置。本次工作流演练的 OIDC 认证未通过，随后手工发布 npm，未附 provenance。事后单独复核了标签、安装包与 Release 附件。

## 0.4.5-alpha2（2026-12-25）后台任务、长任务监控与 Windows Shell 修复

- 保留对 DSH `0.4.0-alpha.1` 的预设、上下文压缩和旧会话兼容修复。最低版本仍为 `0.2.1-rc.5`。升级时保留现有预设 ID、历史别名及个人配置。若还要切回 DSH `0.3.0-rc.4` 或 `0.3.0-rc.5`，请先阅读[工作区备份与版本切换说明](版本与兼容性.md#兼容性)。
- DSH 任务服务可用时，`fl_bash` 支持 `run_in_background: true`。启动后返回 `jobId`，可用 `job_list`、`job_output` 和 `job_kill` 管理。默认前台执行，审批、沙箱与超时设置保持一致（#167）。
- 运行满 10 秒的前后台任务可在当前会话查看日志和耗时，按需查看进程树、CPU 时间及内存，或手动停止。默认超时仍为 120 秒，静默不会触发额外中止（#155）。
- 修复子进程持有输出管道时的退出码误报。输出含无效 UTF-8 时保留原始字节，指定 `encoding: "raw"` 可主动取回。调整只读命令的审批判断，保留对敏感写入和远端操作的保护（#156、#163、#164）。
- 效率面板识别成对出现的 PTC 环境重置提醒，保留宿主对两条消息各自的确认流程（#157）。
- Windows x64 随包引擎更新至 [fl-bash 1.1.7](https://github.com/LarryE135/fl-bash/releases/tag/v1.1.7)。命令替换保留原始字节，合法 Unicode 私用区字符可与非 UTF-8 数据混用。CP936 环境可直接读取 `cmd.exe` 返回的中文路径（#165）。内建 `grep` 从命令行、模式文件和标准输入读取非 UTF-8 模式时匹配结果一致（#166）。

## 0.4.5-alpha1（2026-12-24，预览版）DSH 0.4 兼容、Windows 路径传参与 fl-bash 1.1.4

- 修复 DSH `0.4.0-alpha.1` 下两张 Flash 卡变灰以及旧会话无法打开的问题。由宿主管理压缩重试，按引擎支持的配置保留近期原文，保留既有预设 ID 和历史别名。见[兼容性说明](版本与兼容性.md)。
- 独立安装脚本识别 DSH 0.4 的原生 PTC 注册表。宿主测试会释放测试会话后重新打开，并核对两张卡实际生效的压缩参数。
- 改进 Windows 桌面与 `fl_bash` 的首次调用提示，补充 PowerShell 引号和原生程序路径传参的错误提示。仅在未配置时为 Python 子进程设置 UTF-8 输入输出编码。
- 两张预设共用的 `fl_bash` 工具说明新增 Python `sys.argv[1]` 示例。将 `/tmp`、`/c/` 路径作为带引号的独立参数传入，Shell 才能在启动 Python 或 Node 前完成路径转换。保留原有工具布局和审批流程。
- Windows x64 内置 [fl-bash 1.1.4](https://github.com/LarryE135/fl-bash/releases/tag/v1.1.4)。支持按行解析脚本、展开别名、`grep -P` 后顾断言与 `awk` 的 `PROCINFO["sorted_in"]`。

要求 DSH `>=0.2.1-rc.5`。Web 在预览包所在目录运行 `dsh plugin --profile web add ./dsh-flash-presets-0.4.5-alpha1.tgz`。Desktop 在「插件 → 添加插件」中填入该文件的绝对路径，安装后完全退出并重启。请保留安装包和已有会话。原预览渠道 `next` 已于 `0.4.5-alpha2` 升为 `latest` 后移除；请按精确版本号或 Release 安装包获取。

## 0.4.4（2026-12-22，正式版）按预设管理上下文、精简 balance 规则与 fl-bash 1.1.2

### 预设与上下文管理

- `v3.5 balance` 保留 4 条规则，去掉了提前结束任务和限制轮次的要求。默认压缩阈值从 40% 调到 35%，在 100 万 token 的窗口中约为 35 万。默认效率预设 `lean v3.5` 仍为 13 条规则、25% 阈值。
- 「Flash 预设」设置面板支持分别调整两张预设的上下文参数，保存后同步到会话。两张预设默认保留 20,000 tokens，较小的模型窗口会根据实际压缩阈值下调默认保留量。已有手动配置继续生效。

### 会话与工具兼容

- 两张现役预设的 ID 保持不变。9 个旧 ID 继续通过运行时别名解析，历史会话文件保持原样。旧 `v3.7` 会话使用新版 balance 规则，首次匹配时会提示差异。
- 修复计划模式退出后状态不同步、切换页面方向异常及验收子标题下命令遗漏。混合工具按会话作用域判断可用性，修复旧会话显示的预设与实际使用的预设不一致的问题。
- Windows x64 内置 [fl-bash 1.1.2](https://github.com/LarryE135/fl-bash/releases/tag/v1.1.2)。修复工具调用时宿主环境变量传递、禁用 fl-bash 后的 `pwsh` 隔离及沙箱待命池并发问题。
- 修复热更新读取旧模块缓存时可能发生的加载失败，改进安装时保留已有配置的逻辑，加强发布包完整性检查。

### 安装与升级

要求 DSH `>=0.2.1-rc.5`。下载 [GitHub Release](https://github.com/LarryE135/dsh-flash-presets/releases/tag/v0.4.4) 的 `.tgz` 附件后，在下载目录执行以下命令。

```sh
dsh plugin --profile web add ./dsh-flash-presets-0.4.4.tgz
```

**Desktop** 请打开「插件 → 添加插件」，粘贴 `github:LarryE135/dsh-flash-presets#v0.4.4`，也可以填入下载的 `.tgz` 文件的绝对路径。安装后完全退出并重启客户端。DSH `0.3.0-rc.4` 的 npm 版 CLI 会拒绝 `--profile desktop`。npm 渠道请以 registry 实际上架版本为准。

## 0.4.3（2026-12-20，正式版）自适应混合预设 `lean v3.5` / `v3.5 balance`、双轨兼容、fl-bash 1.0.10 与安全加固

> 本正式版整合了本地测试候选 `0.5.0-rc.1`–`rc.8` 的全部改动与两轮全仓审计修复，最终以 `0.4.3` 正式发布。

### 预设与自适应混合工具

- **两张现役卡定名并统一接入自适应混合工具与 R2b 纠错**：
  - **精简·混合 v3.5（`flash-lean-ptc-v3-5`，`order: 27`，默认 `0.25 / 20,000`）**：承接原 `lean-v3` 效率轨，保留 `0.25` 压缩阈值与规则 7 的 `3+` 批量折叠，接入自适应混合工具（启用 Computer Use 时顶层直调 `skill` / `cua_run_code`，无桌面时自动退回纯 PTC）与 R2b 纠错。
  - **精简·混合 v3.5 balance（`flash-lean-ptc-v3-5-balance`，`order: 30`，默认 `0.40 / 20,000`）**：原实验候选 `v3.7` 更名，定位长文均衡压缩阈值与自适应混合 + R2b 配置。
- **并发上限与旧宿主回退**：`lib/hybrid.js` 不再将 `maxParallelSubCalls` 硬编码压低至 3（沿用宿主默认 10）；在缺少混合工具注册表的旧宿主（如 DSH `0.2.1-rc.5` / `0.2.2-rc.5`）上自动退回宿主原生 PTC，同时完整保留两张预设的自身规则与压缩参数。
- **R2b 纠错与按需桌面提示（`lib/guidance.js`）**：覆盖读技能前后 `cua` / `tools.cua_run_code`、`tools.skill`、反向 `cua_run_code` 内 `tools` 误用与 `listWindows`，同时覆盖 `v3.5` 与 `v3.5 balance`；无桌面会话与成功路径零开销，支持 `DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0` 关闭。
- **旧预设 ID 双轨无感承接（9 个历史/退役 ID）**：运行时别名层在不改写任何会话文件、绝不劫持自定义同名预设的前提下，将效率轨（`v3`、`v3-lite`、`v1`、`v2`、`flash-lean-ptc`、`flash-lean`）映射至 `v3.5`，将均衡轨（`v3.7`、`v3-balance`、`v3.6`）映射至 `v3.5 balance`（目标不可用时自动回落 `v3.5`）。

### Windows `fl-bash` 1.0.10 与 Shell 隔离

- **随包升级至 [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10)**（`44c0275`，2,038,272 B；同步整合 1.0.8 / 1.0.9 / 1.0.10 修复，含 `xargs` Windows 命令行预算分批、`awk` / `jq` / `xargs` 性能优化及 gawk 扩展等），并基于 1.0.10 全量变更完成 `fl_bash` 分类器与沙箱安全复审加固。
- **Windows Flash 会话默认隔离 `pwsh`**：`fl_bash` 注册成功后在 Flash 预设会话内隐藏继承的 PowerShell 工具并由执行守卫拦截同名调用；设 `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 或 `preferFlBash.enabled: false` 可恢复双 Shell。
- **升级文件锁缓解**：Windows 随包 `flash-sh.exe` 改为从独立运行副本启动，避免待机进程在后续升级时锁死 `node_modules` 原文件（首次从 0.4.2 或更早版本升级前请先完全退出相关 DSH 进程并等待旧 Shell 退出）。

### 两轮全仓审计安全与稳定性加固

- **会话迁移与日志检查**：修复 `--from=` 筛选参数忽略、元数据大整数截断与相邻会话缓存误删；回滚前核对会话、世代与备份并拒绝覆盖已续写的新消息；审计工具连续读取跨帧 zstd 会话事件并在遇损坏记录时 fail-closed 报错；日常升级无需执行迁移。
- **安装器与配置保护**：Bash 和 PowerShell 安装器在写入前先校验候选补丁并复核原文件，避免并发保存被回滚覆盖；卸载同步处理预设块与常驻块，遇损坏块整份保留原文件；脚本式纯 YAML 安装默认写入 `v3.5` 并自动切为原生 PTC，升级时为旧 `v3` / `v3-balance` / `v3-lite` 保留 `order: 99` 兼容行。
- **计划模式与诊断**：修复分屏多会话首次加载状态混用与连续修改同一开关的乱序保存；修复关闭别名层后的诊断误报、手写压缩参数校验及体检备份漏存新增包文件；发布版本门禁拦截预发布版误写 `latest` 与版本号倒退。
- **兼容性验证**：DSH 要求仍为 `>=0.2.1-rc.5`（不设上限），已在 10 个 DSH 版本（`0.2.1-rc.5` 至 `0.3.0-rc.4`）完成启动检查与计划模式回归，并在 DSH `0.3.0-rc.4` 与 `0.2.2-rc.5` 真实 Web 宿主上验证两张预设、CUA 开关自适应切换、R2b 纠错、5 路并行 `glob` 与 `0.4.2 → 0.4.3` 升级。

### 本地候选迭代记录（0.5.0-rc.1–rc.8，均已整合入 0.4.3）

以下保留本地候选验证阶段的分批变更记录（未单独公开发布）：

#### 0.5.0-rc.8（2026-12-20，本地候选包）

- 现役两张预设正式更名并统一启用自适应混合工具与 R2b 纠错：
  - **精简·混合 v3.5（`flash-lean-ptc-v3-5`，`order: 27`，默认 `0.25 / 20,000`）**：承接原 `lean-v3` 效率轨，保留 0.25 压缩与规则 7 的 `3+` 批量折叠，同时接入自适应混合工具（有桌面时直调 `skill` / `cua_run_code`，无桌面自动退回纯 PTC）与 R2b 纠错。
  - **精简·混合 v3.5 balance（`flash-lean-ptc-v3-5-balance`，`order: 30`，默认 `0.40 / 20,000`）**：原 `v3.7` 更名，保留长文均衡压缩阈值与自适应混合 + R2b 配置。
- `lib/hybrid.js` 取消硬编码的 `maxParallelSubCalls: 3` 限制（透传可选配置，默认沿用宿主 `10`），避免压低效率预设高并发只读批量的上限；`lib/guidance.js` 按现役预设列表同时覆盖 `v3.5` 与 `v3.5 balance`（无桌面会话零开销不触发）。
- 更新 `presets/legacy-preset-map.json` 双轨无感路由（9 个历史/退役 ID，不改写会话文件）：效率轨（`flash-lean-ptc-v3`、`v3-lite`、`v1`、`v2`、`flash-lean-ptc`、`flash-lean`）→ `flash-lean-ptc-v3-5`；均衡轨（`flash-lean-ptc-v3-7`、`v3-balance`、`v3-6`）→ `flash-lean-ptc-v3-5-balance`（目标不可用时自动回落 `flash-lean-ptc-v3-5`）。
- 独立脚本安装器（`merge-presets.mjs` / `install.sh` / `install.ps1`）默认写入 `flash-lean-ptc-v3-5` 并将 `dsh-flash-presets/hybrid` 自动转换为宿主原生 `mode: ptc`；升级旧托管块时为 `v3`、`v3-balance`、`v3-lite` 自动保留 `order: 99` 兼容行。

#### 0.5.0-rc.7（2026-12-20，本地候选包）

- 旧 Balance、v3.5 和 v3.6 会话继续使用 v3.7。缺少混合工具注册表时，v3.7 使用宿主原生 PTC，保留自身规则和压缩设置。
- 手动迁移逐项选择目标。回滚前校验会话、世代和备份，跳过已续写、已删除或校验失败的会话。日常升级无需迁移。
- Windows 随包 Shell 从独立副本启动。首次从 rc.6 或更早版本升级前，请完全退出相关 DSH 进程，等待旧 Shell 关闭。
- 修正分屏保存失败提示、别名诊断、手写压缩设置校验和发布版本检查。
- 审计会连续读取跨帧的会话事件。手动迁移遇到损坏或跨帧的记录会跳过并报告错误，保留原始数字和无关缓存。写入命令拒绝未知、重复或缺值的参数。
- Bash 和 PowerShell 安装器写入前校验候选补丁并复核原文件，避免回滚覆盖用户同时保存的内容。卸载会一起处理预设块和常驻块，发现块损坏就保留原文件。体检工具备份包含本地新增的包文件，连续备份使用独立目录。
- 同一会话中对同一设置的连续修改按顺序保存。发布脚本拒绝将预发布版本标记为 `latest`。

#### 0.5.0-rc.6（2026-12-19，本地候选包）

- 新增自适应混合工具预设 **精简·混合 v3.7（自适应 + R2b）**（`flash-lean-ptc-v3-7`，默认 `0.40 / 20,000`）：启用 Computer Use 时顶层暴露 `cua_run_code`、`run_code`、`skill`；未启用或受 `restrict` 限制时自动退回纯 PTC（`run_code` + `PTC_ONLY`），消除非桌面纯编程任务的 `skill` 拆分回归。
- 集成 **R2b 显式并列工具纠错**与收紧版按需示例（`lib/guidance.js`）：覆盖读技能前/后 `cua` 与 `tools.cua_run_code`、`tools.skill`、反向 `cua_run_code` 内 `tools` 误用与 `listWindows`；按需示例强化单查权限、无等待不轮询、还原截图后不重新最小化。可通过 `DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0` 或 `flash-presets.config.hybridGuidance.enabled: false` 关闭。
- 脚本式纯 YAML 安装器（`install.sh` / `install.ps1` / `merge-presets.mjs`）显式区分独立纯 YAML 预设与仅随插件包安装的 `v3.7`，避免未装包时写出缺失运行时依赖的破损行；修复 `selftest.sh` 在 4 独立预设下的旧行数断言。
- Windows x64 升级至 [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10)（`44c0275`，2,038,272 B；Linux 测试锁定同一标签源码），并基于 1.0.10 全量 Rust 变更完成 `fl_bash` 分类器与沙箱复审加固（修复 `shuf` 缩写 `--o`/`--out`、`sed` 无参命令 `F`/`p` 与 `/re/M`/`\r`/`a` 续行、`awk` 多 `-e` 续行/十六进制数字粘连/Unicode 标识、`du`/`wc --files0-from`、`du -X`/`-sH`、`mv` 目录目标 `-b`/`-S`、`cd` 物理路径回退、`read -a<VAR>`、`wait -p`、`printf %n`、`declare -i` 算术、`rmdir -p` 祖先目录、`mktemp` 组合 `-p`、`uniq` 缩写选项与 `xargs --replace=`）。新增 6 条 1.0.10 实机回归用例。
- 预设收束为两张现役卡（`lean-v3` 与 `lean-v3.7`）：删除冗余候选 `v3.5` 与 `v3.6`，正式以 `v3.7` 作为 `v3 balance` 上位替代并不再在 GUI/插件页注册 `v3 balance`（插件页组件行 7 → 4）。升级 `lib/preset-alias.js` 支持按别名独立 `target` 与旧宿主 `fallback`（`v3 balance` / `v3.5` / `v3.6` 无感定向映射至 `v3.7`，在 DSH `<0.3.0-rc.3` 遇 `not-found`/`invalid`/`broken` 自动回落 `v3`，不改写会话文件，绝不劫持自定义同名预设）；效率面板 `insights-route.js` 优先按 `composedPreset` 展示压缩配置；脚本安装器全新安装仅写 `v3`，升级遇旧 `v3 balance` 自动保留 `order: 99` 兼容行。

#### 0.5.0-rc.4（2026-12-18，本地交叉测试候选包）

- 新增可选预设 Lean v3.6，使用独立 ID `flash-lean-ptc-v3-6`，沿用 v3 的 13 条规则，默认压缩阈值为 `0.40`，保留 20,000 tokens。v3、balance、v3.5 和手动配置保持原值。

#### 0.5.0-rc.3（2026-12-17，本地候选包）

- Windows x64 的三个 Flash 预设在 `fl_bash` 注册后移除继承的 PowerShell 工具绑定，并通过执行守卫拒绝同名调用。`DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 或 `preferFlBash.enabled: false` 可恢复双 Shell。原有手动关闭设置继续生效。
- 撤回 rc.2 的偏好提示，v3 使用通用重定向示例。卸载 Bash 组件时只解除本插件的限制，命令失败或审批被拒不会切换 Shell。隔离范围限于 DSH 工具。

>
> **日期口径**：本文件的日期是本机时区（UTC+8）的日期；npm registry 的 `time` 是 UTC，因此 0.2.1 / 0.2.3 / 0.2.4 三个版本在两边会差一天，属正常，不是笔误。

#### 0.5.0-rc.2（2026-12-17，本地候选包）

- Windows x64 内置 [fl-bash 1.0.9](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.9)。组合包和独立组件使用相同的上游二进制文件，Linux 测试锁定同一标签的源码。新增 `[[ -R ]]`、`sort -n`、`awk`、`sed`、`grep` 和 `split` 回归用例。
- 保留双 Shell 试用包的固定提示。v3、balance 和 v3.5 在两个工具都可用时，建议通用命令优先使用 `fl_bash`，PowerShell 专用操作直接用 `pwsh`。设置 `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 可关闭提示。三个预设的默认压缩配置保持不变。

#### 0.5.0-rc.1（2026-12-16，本地候选包）

- 新增可选的 [Lean v3.5](lean-v3.5.md)。它使用独立 ID `flash-lean-ptc-v3-5`，默认阈值为 `0.36`，保留 20,000 tokens。v3 和 balance 的默认值不变，手动设置优先。降级前请将使用 v3.5 的会话切回 v3。
- Windows x64 随包更新至 [fl-bash 1.0.8](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.8)。更新组合包、独立组件、PowerShell 校验值和 Linux 测试源码版本。新增 `tee`、`cmp`、`base64` 和 `printf -v` 回归测试。

## 0.4.2（2026-12-15）会话效率与计划验收、Desktop 诊断、fl-bash 1.0.6

### Web 会话与计划模式

- **效率与验收（#126）**。点输入框旁的计划图标即可查看，关闭计划模式时也能用。两页共用当前会话的快照，点击「刷新」更新。最多读取 20,000 条事件，不合并归档、子会话或继承的历史，不给模型发消息，也不重跑命令。
- **效率**。汇总宿主上报的 Token 用量、输入缓存命中、工具耗时与连续失败，单列 PTC 子调用、压缩和裁切后疑似重读。展开「运行配置与来源」可核对 PTC、并发和压缩设置，刷新保留展开状态。修复 Web 通过 include 加载配置时漏读手写 `compaction-basic` 的问题。
- **验收**。优先使用本轮已批准计划中的验收项，缺少时回退到本轮待办。模型勾选显示为「模型标记完成」。只有在对应条目之后匹配到相同的前台命令，且宿主报告正常退出码 0，才显示「命令已验证」。失败、受阻及缺少证据的条目分别展示。
- **退出、超时与批准（#120、#122、#127、#130）**。结束评审后停止重复注入规划指令，提示 PTC 读取退出工具返回的结果。评审超时时若宿主仍处于计划模式，继续保持只读。手动 `/plan off` 保留已选档位。退出接口区分已退出、正在退出和状态冲突。只有原生结果明确返回 `approved: true` 且宿主已退出计划模式，才确认批准。空结果、手动退出和超时都不算批准。保留 DSH 对 `run_code` 的超时要求。

### Desktop 安装与诊断

- **补丁修复（#124、#128）**。发现 `cordis.patch.yml` 文件头的 UTF-8 BOM 时会给出提示。退出 DSH 后，在插件目录单独运行 `node scripts/doctor.mjs --profile desktop --fix-bom`，先按原字节备份，再移除开头的 BOM。旧预设别名的常规迁移提示改走标准输出，警告和异常仍保留。诊断时也考虑 Desktop 内置的宿主依赖。
- **离线崩溃摘要（#125、#131）**。运行 `node scripts/diag-preset-load.mjs --crash-log "<crash-…-host.log>"`，只读取指定的单个宿主日志（上限 2 MiB），输出启动阶段、退出码及固定诊断标记。摘要不包含原始日志、路径或会话正文。该工具帮助定位问题，尚未确认个别 Desktop 崩溃的根因。

### Windows 与宿主兼容性

- **内置 fl-bash 从 1.0.4 升至 [1.0.6](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.6)**。包含 [1.0.5](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.5) 的数组、算术、`source`、`lastpipe`、管道及重定向修正。1.0.6 继续修正 `trap`、`set -u`、`head -c` 和 `awk`、`jq`、`diff`、`find` 等命令的行为。补充关联数组追加、管道末端函数返回和限量读取三组回归，脚本文件与 `-c` 共 102 次。同步组合包、独立组件、第三方许可、PowerShell 自检和 Linux 构建来源。两个副本均与上游附件逐字节一致，默认开关与审批规则不变。
- **Windows 取消命令**。当系统 `taskkill` 自身卡住时，插件在 1.5 秒后转入已有的直接终止流程。回归同时检查取消后管道关闭、临时目录清理和父进程退出后整棵进程树的回收。
- **DSH `0.3.0-rc.2`**。新增 CI 安装与计划模式矩阵。Web 启动探针同时兼容旧版连接服务和新版 Web 入口，取不到登录后的检查结果时会报错。Windows x64、Node 24.24.0、pnpm 10.34.10 实测全新安装与从 0.4.1 升级，无版本豁免。两个预设均验证了计划开关、效率与验收接口、PTC 并发调用 `glob` / `grep` 和 `fl_bash`。使用真实宿主及工具，未调用模型或测试 Desktop 客户端。
- **升级兼容**。DSH 要求仍为 `>=0.2.1-rc.5`，不设上限。保留两个预设 ID 和五个历史别名。新装的自动压缩仍默认 `0.25` / `20000`。升级实测保留手动设置的 `0.37` / `23456` 和 PTC `per-call`，不改写原补丁。详见[版本与兼容性](版本与兼容性.md)。

## 0.4.1（2026-12-12，正式版）：取消 DSH 上限，升级 fl-bash 1.0.4，修正 PTC 与计划模式

### 升级变化
- **Windows `fl-bash` 1.0.4**：内置 [v1.0.4 官方 `flash-sh.exe`](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.4)（1,805,824 B，SHA-256 `59f5aa6fda326b6bdebe71c1163a726ca85ef1a3cc4532053ae35b4cc06b731a`）。比上一版小 8,192 B。修复 `-n` 语法检查、重定向目标歧义、`set -e`、数组引用、`grep -z/-Z` 和 `sort -V` 等问题。同步独立组件、组合包、PowerShell 自检和 Linux 测试源码；新增 UTF-8 `read -n/-N`、`mapfile` 限量回调、`sed` 零地址范围回归，覆盖脚本文件和 `-c` 两种方式。未改变默认开关和审批设置。
- **兼容范围**：在 #116 的基础上移除 DSH 版本上限，仅保留 `>=0.2.1-rc.5`。主包、DSH peer、锁文件、市场清单及两个独立组件同步更新；Node 最低要求不变。CI 同时覆盖 `0.3.0-alpha.1` 与 `0.3.0-rc.1`。不再限定最高版本，不代表未来宿主已通过兼容性测试。
- **PTC（#118）**：组合包和独立计划模式插件不再写入 `ptc-runtime.executionMode`。未指定时使用宿主默认值；不删除手写配置或脚本 `--with-runtime` 管理的既有覆盖。旧常驻 REPL 可能拒绝重复声明；如不需要常驻，可显式选择 `per-call`。
- **计划模式（#109 / #119）**：未桥接时，只有本轮存在计划、没有提问或等待用户且尚未交付，才可能自动交接。提醒使用插件通知，不冒充用户授权；原生审批流程不变。
- **并发自检**：仅有 PTC 会话时也按当前 Agent 检查 `glob` / `grep` 的原生并发判据。仅读取绑定，不为内部工具补标，也不改变调度。

### DSH 0.3.0-rc.1 验证与限制
- 在 Windows x64、Node 24.24.0 的全新 Web profile 中直接安装本地 `.tgz`，未使用版本豁免。两款精简预设均通过 `run_code` 调用 `glob` / `grep`（会话事件显示两次查询的执行区间重叠），经单次审批运行 `fl_bash` 验证了上述三组修复，并各完成一次手动 `/compact`。balance 的计划模式可从关闭切到轻量并切回。
- 使用真实 DSH 与工具，仅用本地固定应答代替模型推理。宿主提示 Windows 文件沙箱仅部分生效；本次未评估真实模型表现或沙箱隔离强度。

### DSH 0.3.0-alpha.1 验证与限制
- Windows Web、Node 24.24.0：无版本豁免安装；两款预设均能运行 `run_code`、执行并发搜索和手动 `/compact`。本地固定模型应答用于驱动真实宿主和工具，不代表真实模型的出错率或缓存命中率。CI 在该版本上增加安装、计划模式全量测试和真实 PTC 注册表回归。
- 该 Web 版本在预设层加载压缩与计划模式。两款精简预设保持 `eager`、阈值 `0.25`、保留 `20000` tokens，尊重手动配置；内置 `标准模式` / `PTC 模式` 仍使用上游默认值。
- 纯净宿主同样观察到归档后 PTC 进程在观察期内仍存活，不能据此断言永久泄漏。详见[上游讨论 #14401](https://github.com/deepseek-ai/deepseek-harness/discussions/14401)。

## 0.4.0（2026-12-10，正式版）：自动压缩三档可配（默认保持 0.25，不覆盖手动配置）· 研判模式 assess · 前缀缓存稳定化 · 沙箱待命池 · fl-bash 1.0.3 · 第八轮全仓审计整改

> **升级须知**：本版按 `docs/PUBLISHING.md` 语义规则升至 `0.4.0`（minor）——① 计划模式原 `full` 档重构为 **`assess`（研判模式）**（已有配置自动迁移），全新安装默认设置改为 **`off + auto`**；② 自动压缩**默认保持 `0.25`（`eager` / 20k）不变**，新增 `eager`（0.25）/ `late`（0.9）/ `off` 三档与自定义覆写，按「环境变量 > `flash-presets.config.compaction` > 顶层手写 `compaction-basic` > 默认 0.25」生效，升级不覆盖用户手动配置；③ 沙箱路线 A 下 `git -c` / `--config-env` 改为每次必问（与回退路线对齐）。

### 一、预设与压缩机制
- **自动压缩三档可配且保留用户手动配置（#99 / PR #105）**：新增 `lib/compaction-config.js`，**默认保持 `eager`（`auto: true`、`thresholdRatio: 0.25`、`retainTokens: 20000`）不变**，同时支持按需切换 `late`（`thresholdRatio: 0.9`，保留 `maxOverflowRetries` 溢出救援，适合超长会话保前缀缓存）与 `off`（仅手动 `/compact`），以及 `thresholdRatio` / `retainTokens` / `auto` 细粒度覆写；bundle 默认留空 `compaction: {}`，确保优先级严格遵循 `DSH_FLASH_PRESETS_COMPACTION*` 环境变量 > profile `flash-presets.config.compaction` > profile 顶层手动配置的 `compaction-basic` > 预设默认 `0.25`，不再覆盖用户配置。

### 二、计划模式（`plan-mode v1`）与前缀缓存稳定化
- **以「研判模式（`assess`）」彻底替换 `full` 档（#88 / PR #92）**：`assess` 桥接原生只读计划模式并叠加精简研判协议——先只读调研并直接回答可行性、实现难度、阻塞点与方案权衡，再通过原生 `ask_user_question` 澄清关键选择；纯探讨/评估回合不越过对话直接调 `exit_plan_mode` 开工，批准后由原生流程直接交接执行，移除冗余合成 `PHASE 2` 催办消息；旧配置与 POST 中的 `tier: "full"` 自动迁移为 `assess`。
- **`assess` 模式下条件化 `autoApprove`（PR #94）**：仅在本轮研判周期内发生过实质提问作答或助手研判后的用户跟进确认时才自动批准 `exit_plan_mode`；模型首轮跳过提问直接提交的计划退回原生人工评审卡（`#29` 超时守卫同步生效）。
- **全新安装默认改为 `off + auto`（PR #97）**：未落盘本地配置的新装 profile 默认关闭计划模式、按需切换 `light` / `assess`，避免干扰纯问答与常规短任务。
- **前缀缓存稳定化（#100 / #104 / PR #105、PR #106）**：新增 `lib/prompt-cache.js`（可经 `DSH_FLASH_PRESETS_PROMPT_CACHE=0` 或 `promptCache: { enabled: false }` 关闭）——将原生 `plan:policy` 从 `system` 迁出到追加式 `runtime-context`（`<system-reminder>`，兼容 `includeRuntimeContext: false`），将 `TODO SYNC` 与 `ASSESS_PROTOCOL` 统一为恒定单版本，把滞后提醒改由 `agent/pre-step` 追加投递，解包 Cordis `systemPrompt` 代理做幂等去重，并把 `plan-mode:protocol`（10211）与 PTC `tools:sdk` 中的 `exit_plan_mode` 后置，减少计划模式和提醒对前缀的影响。DSH 0.4 进入计划模式时会在原前缀后追加工具声明。
- **投影 API 迁移与动态句柄解析（PR #86）**：3 处已弃用的 `sessionProjections.stateOf()` 迁移为 `sessionProjections.snapshot(session, [key])`（兼容旧测试桩回退）；移除模块级 `planModeService` 缓存，改用动态 `planModeHandle(ctx, agent)`（优先经 `agentPresets.serviceFor(agent, "planMode")` 解析隔离预设服务），统一权威读取顺序。
- **前端分屏多对话隔离、自适应浮层与运行状态摘要（PR #86 / #91 / #93 / #98）**：
  - `client.js` 每会话独立实时视图（LRU ≤ 32）与分屏 DOM 锚点绑定，多栏切换/提交绝不串写；
  - 修复设置浮层偶发漂移到左上角（#89），并实现缩放归一化与四向避让自适应展开，适配 `dsh-claude-style` 等第三方皮肤（#98）；
  - 设置页只读请求 `GET /api/flash-presets/core` 展示作用域感知的 `tool-concurrency` 健康状态与可读文案（#93）；
  - **版本闸放宽到 `>=0.2.1-rc.5 <0.2.4-0`（原 `<0.2.3-0`）**，纳入 `0.2.3-alpha.4`。实机验证（Windows 11 / node 24.24）：零豁免安装通过、`core`/`promptCache`/`planMode`/`alias`/`deliveryGate`/`fl-bash` 全部 mount、真实浏览器对话完成 `fl_bash` 调用、`compaction/prune`+`start`+`end` 触发、研判档 `assess` 注入协议并动态挂载 `exit_plan_mode`、预设作用域挂 `tool-registry-ptc` 后 `run_code` 可用；与 `0.3.5` 在同一宿主上逐项交叉比对无差异。CI 矩阵新增 `bundle-install (0.2.3-alpha.4)`，以零豁免安装作为版本闸的回归闸门（闸门若被写窄会直接变红）。

### 三、`fl-bash`（Windows Bash 工具）升级与加速
- **随包 `flash-sh.exe` 升到 `fl-bash 1.0.3`（PR #84）**：`vendor/win32-x64/` 与 `plugins/flash-sh/vendor/win32-x64/` 同步升级至 `1.0.3`（1,814,016 B，SHA-256 `95984c3066da3270ffecd53b1cadfb6e661f2a9be411292477bec970cfba4916`，与上游 `LarryE135/fl-bash` v1.0.3 Release 一致），`plugins/flash-sh` 1.0.2 → 1.0.3、`check-flash-sh.ps1` 期望值同步。1.0.3 修复子 shell `umask`、`cp` 权限与未实现选项报错，`grep` 字面量提速约 30%。
- **沙箱内受限待命池 `SandboxedStandbyPool`（PR #86）**：在不放松任何 OS 沙箱边界的前提下，在 `ctx.sandbox.confine([flash-sh, --standby], 会话策略)` 内部异步预热一次性待命进程（按完整 `argv + enforcement` 精确分桶，绝不跨模式/跨工作区/跨会话串用，单次升级不取槽也不预热；Windows ACL 自动在 `FSH1` 帧透传私有 `TEMP`/`TMP`；失效 fail-closed 重新 `confine` 直启；支持 `DSH_FL_BASH_SANDBOX_STANDBY=0` 单独关闭及 `agent/disposed` 立即回收）。Windows CI 实测 15 次中位数由 **141 ms → 11–13 ms**（约 **10.8×** 加速，15/15 命中；Linux bwrap 5 → 1–2 ms）。
- **Electron ASAR 工作目录与无损 JSON 修复（#102 / PR #105）**：通过 `process.noAsar` 拒绝 `.asar` 虚拟工作目录，避免 `confine` 期间 `cwd` 消失误将沙箱标记为 `broken`，并保证 spawn 结果无损序列化。

### 四、升级防覆盖、模块化、供应链 Provenance 与仓库清理
- **包内完整性校验与升级前备份（#101 / PR #105）**：新增 `package-checksums.json`、`lib/package-integrity.js` 与 `scripts/sync-checksums.mjs`，启动日志与 `doctor` 自动检测对 `node_modules/dsh-flash-presets/` 的手工改动，并提供 `node scripts/doctor.mjs --profile <名称> --backup-local-edits` 升级前备份。
- **架构模块化与共享 `host-auth.js`（PR #90）**：`plan-mode-ui/lib/index.js` 拆出 `host-auth.js`、`review-guard.js`、`fs-lock.js`、`plan-paths.js`（与 `lib/core.js` 共享 `host-auth.js` 并加固 Cordis 代理读取）；`plugins/flash-sh/lib/index.js` 拆出 `lib/fl-bash/{env,approval-ui,spill,standby,coordinator}.js`。
- **供应链 Provenance 与上游 exe 校验（PR #90 / PR #95）**：新增 `scripts/verify-fl-bash-release.mjs`（本地五处 + 上游 Release SHA-256 重算核对）与 `.github/workflows/release.yml`（OIDC `id-token: write`、`npm publish --provenance`、默认 `dry_run=true`）；更新 `actions/setup-node` 至 `7.2.0`。
- **仓库瘦身与文档提炼（PR #107）**：清理废弃图片、实验插件与一次性脚本，将 29 篇历史审计/实验记录提炼为 `docs/审计索引.md` 与 `docs/研究与实验归档.md`，同步随包技术文档至最新默认配置。

### 五、第八轮全仓审计整改（PR #110）
- **`fl-bash` 安全加固**：封堵 7 项 P0 + 7 项 P1 分类器/沙箱/环境/UI 绕过——Route A 沙箱内 `git -c` / `--config-env` 改为每次必问，补齐 `curl -w %output`、函数/别名/点号间接执行、未知全局选项与跨工作区写检测；会话降级到 `read-only` 后立即隔离 `workspace-write` 写记忆且永不记忆写特征（`>@*`）；扩展 `env.js` 凭据与控制变量脱敏；加固 `standby` / `spill` / `approval-ui`。对抗回归扩至 **376 对抗 + 33 良性 + 64 只读/记忆绕过**，`sandbox.mjs` 扩至 **547 项**并接入 Windows CI 阻断。
- **核心运行时与 `plan-mode-ui` 加固**：`delivery-gate.js` 按 DSH `sessionProjections.snapshot/stateOf` 判定只读/计划模式并复用 `fl-bash/env.js` 脱敏（新增 `test/delivery-gate.mjs` 19 项）；`package-integrity.js` 拦截越界与非法哈希；`row-overrides.js` 阻止磁盘 `!!js` AST 占位覆写 Cordis 布尔配置；`bundle.js` 清理 `dispose` 状态与布尔开关判定；加固 `review-guard` / `fs-lock` / `host-auth` / `plan-paths` / `prompt-cache` / `index.js`（移除空 `turn` 误放行、消除 `nativeLeave` 双层 `defer` 竞态）与 `client.js`；`plan-mode-ui` 回归扩至 **41/41**（Windows `run.sh` 改用 junction 提速至 ~14s）。
- **工具脚本、CI 门禁与文档修正**：新增 RFC 8878 多帧 zstd 解析器 `scripts/lib/zstd-frames.mjs`（修复会话审计/迁移脚本按 4 字节魔数误切并拒绝静默丢弃 skippable 帧）；加固 `install.{sh,ps1}`（唯一备份、BOM、失败打印再回滚、卸载回滚、PS 5.1 安全调用 Node）、修复 `publish.ps1` 中 PowerShell 大小写不敏感导致局部 `$repo` 覆写参数 `$Repo` 的缺陷并在 `check-ps1.mjs` 增加静态防重名门禁、加固 `merge-presets.mjs`、`tune-runtime.mjs`、`doctor.mjs`、`platform-tags.mjs`（忽略注释/引号并识别 `!!js/function`）、`ab-run.sh`（消除 `eval` 注入）；`npm run verify` 扩至 **16 项权威闸门**，`.github/workflows/release.yml` 补齐 5 项发版守卫，`.github/workflows/verify.yml` 对齐 `fl-bash` v1.0.3（`0c31e19b`）并补全 Windows `FLASH_SH_REQUIRE_BIN=1`；修复 4 处失效文档链接并统一清单与文档口径。

## 0.3.5（2026-12-05，正式版）：安全修复 · 随包 flash-sh.exe 升到 fl-bash 1.0.2 · fl_bash 默认进 DSH 沙箱

> **请升级**：npm 上 0.3.4 随包的 `flash-sh.exe` 是 **flash-sh 0.1.9**（`--version` 显示 0.1.9，1,725,952 B，sha256 `04c44cee9ad5ebbf8726fc11269f70c9b7f6bcf5d5f55ecb6ba09cac13a60cd1`，从 npm 下载 `dsh-flash-presets-0.3.4.tgz` 解包实算），不是之前写的 fl-bash 1.0.0。`${!x}` 间接展开会把变量 `x` 的值当成代码解析执行（例：`x='a}$(touch /tmp/PWNED)${b'; echo "${!x}"` 会执行 `touch`）。受影响范围：flash-sh 0.1.9（已实测）、fl-bash 1.0.0（0.3.4 发布后由 #62/#63 换进 `main`，未随 npm 发布）、1.0.1；0.1.9 之前的版本源码不在 fl-bash 仓库里、没有实测，但很可能同样受影响 —— 看到 0.1.9 不代表安全。fl-bash 1.0.2 改为先校验目标是否为合法变量名，非法时报 `invalid variable name`（退出码 1），什么都不执行。

| # | 类别 | 内容 |
|---|---|---|
| 1 | 安全（fl-bash，P0） | `plugins/flash-sh/vendor/win32-x64/flash-sh.exe` 与包根 `vendor/win32-x64/flash-sh.exe` 换成 fl-bash **1.0.2**（含 fl-bash #3 的后续修复：nameref 的 `${!ref}`、`set -u`、间接下标只读、坏数组下标不再落到默认元素；以及 `${!x:-d}` `${!x#p}` `${!x/a/b}` `${!x^}` `${!x@Q}` 等带修饰的间接展开，行为对齐 bash 5.2，目标名仍严格校验）。随包 flash-sh 还含 fl-bash #6 的修复（合并于 fl-bash main `07d92ad`）：`>(cmd)` 不再卡住管道和命令替换，`/dev/stdout` 等跟随当前重定向，`rm` 拒绝 `.` / `..` / 根目录，`cp -r` / `mv` 不再拷进自身、`cp -r` 按链接复制符号链接，`seq` 步长低于精度不再死循环。构建方式与 fl-bash v1.0.1 正式附件相同：`BUILD_STD=1 ./build-dist.sh`（nightly `build-std` + `panic=immediate-abort`），`x86_64-pc-windows-gnu`，mingw-w64 gcc 14 / binutils 2.44 链接 **msvcrt.dll**，不带 LLVM libunwind / UCRT，第三方许可清单不变；`SOURCE_DATE_EPOCH` 固定为 fl-bash 提交时间，重编逐字节一致。1,766,912 B，sha256 `a5ed7a033d6edb327ebaaf63b6979a3c1314c46171d080712ffc576905b0a0b3`，`.sha256` 与 `check-flash-sh.ps1` 的期望值同步。**发版前须核对**：这份 exe 是候选附件，fl-bash v1.0.2 Release 上传的必须是同一文件（sha256 相同）；不同则用 Release 附件替换并同步 2 份 exe、2 份 `.sha256`、`check-flash-sh.ps1` 与本行。`plugins/flash-sh` 版本 1.0.0 → 1.0.2（与 exe `--version` 一致）。分类器侧对 `${!x}` 每次都问的缓解（#66）保留 |
| 2 | 版本 | `package.json` / `package-lock.json` / `marketplace/plugin.json` / README 安装引用 0.3.4 → 0.3.5 |
| 3 | 汇总 | 0.3.4 之后已合入 `main` 的第七轮（下文「第七轮双仓全量审计整改」，#64 / #65）、第六轮全量审计整改与 fl-bash 只读免审批 + 按命令名记忆（PR #66）随本版一起发布 |
| 4 | 安全（fl-bash 审批，P1） | **第四轮审计的 3 条零审批执行链**（0.3.4 同样存在）：① git 全局选项 `--git-dir` / `--work-tree` / `-C` / `--bare` / `--namespace` / `--super-prefix` / `--attr-source` / `--exec-path` 换了仓库或帮助程序目录，以及同一条命令里 `cd` 之后再跑 git，一律每次都问、不借用 `cmd:git` 记忆（`-c` 本来就每次问）；写进名字以 `.git` 结尾的目录、或写进已有 `HEAD` + `objects/` 的目录（手搓的裸仓库）算敏感写。② `unzip` 只有全部选项都是列目录 / 输出到屏幕类（`-l -v -t -z -Z -p -c -q`）才不算解包，`unzip -o p.zip -x -l` 每次问；`7z` 只有 `l / t / h / i / b` 不写盘，不认识的命令当解包；`tar` 只列目录要求任何选项簇里都没有 `x` / `--extract`（`tar -x -f p.tar test` 里的成员名不再被当成 `-t`）。③ `mv` / `cp` / `install` 的 `-t DIR`、`-tDIR`、`--target-directory[=]DIR` 把 DIR 和「DIR/每个源的最后一级」都当写入目标查敏感路径（`mv --target-directory=.git/hooks x`、`cp -t . payload/package.json` 每次问） |
| 5 | 安全（fl-bash 审批，P2） | `cp -rT` / `--no-target-directory` 递归复制时目录内容铺进目标、名字看不见 → 每次问；写目标的通配按 bash 规则解析字符类（`[]e]`、`[[:alpha:]]`、`[!x]`），并匹配目录里现有的名字，判不清（不闭合的 `[:`）就按命中敏感名处理；`gunzip` / `unzstd` / `xz -d` / `bunzip2` / `lz4` / `brotli` 等把输入文件和解压出的文件名（去掉后缀或 `-o` 的值）当写入目标，`-r` / 自定义后缀每次问；`gtar` 按 tar 处理，`jar` / `cpio` / `pax` / `star` / `unrar` / `unar` / `lha` / `cabextract` / `ditto` / `uudecode` / Windows `expand` / `extrac32` 等解包工具每次问，`ar x` 每次问；`git clone`、`git archive --remote`、`git fetch` / `ls-remote` / `pull` 带 URL 或路径时与 curl 一样每次问，按远程名的 `fetch` / `ls-remote` 单独按子命令记忆 |
| 6 | 测试 | `test/adversarial.mjs` 跨命令借用用例 76 → 142 条（第四轮 gate3 复现逐条变成弹审批）、记忆仍生效用例 11 → 20 条；第一轮 636 条、第二轮 426 条判定重放：0 条变松，1 条变严（`git fetch` 从 `cmd:git` 改为 `sub:git fetch`） |
| 7 | 安全（fl-bash 审批，第五轮 C10 / C12） | **git 记忆改为白名单制**：只有明确只读的子命令共用 `cmd:git`（`status` `log` `diff` `show` `blame` `ls-files` `ls-tree` `rev-parse` `rev-list` `cat-file` `describe` `shortlog` `grep` `show-ref` `for-each-ref` `merge-base` `name-rev` `var` `version` `fsck` 等，以及只读用法：`branch` / `tag` 只列、`remote` / `remote -v` / `remote get-url`、`stash list/show`、`submodule [status/summary]`、`worktree list`、`config --get/--list`、`reflog [show]`、`notes [list/show]`、不带 `-w` 的 `hash-object`、单参数的 `symbolic-ref`）；其余已知子命令（`commit` `add` `branch <名>` `tag <名>` `notes add` `update-index` `gc` `repack` `maintenance run` `init` `write-tree` `commit-tree` `remote show` …）按 `sub:git <子命令>` 分别记忆；能改 hook / config / refs 而导致执行或本身执行别的程序的（`hook` `update-ref` `symbolic-ref <名> <目标>` `replace` `fast-import` `config` 写 `maintenance start/register` `for-each-repo` `merge-index` `remote-*` `help -w` `credential*` 等）每次都问；**不认识的子命令每次都问**（`git co` / `git st` 这类别名、`git lfs` / `git flow` 等 PATH 里的 `git-<名>` 外部程序）。`git worktree list` 改为只读、不再每次问（C12） |
| 8 | 安全（fl-bash 审批，第五轮 C9） | `link`（硬链接）两个参数都按写目标查（敏感路径 / 工作区外），`link f .git/hooks/pre-commit`、`link .git/hooks/pre-commit x` 每次问；`cp -l/--link`、`cp -s/--symbolic-link` 同理把源也当写目标（`cp -l ../outside/f x` 之后写 `x` 就是写工作区外的文件）；`ln` 本来就每次问，不变 |
| 9 | 加固（fl-bash 运行时） | 插件启动的 flash-sh 子进程环境注入 `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n` = `safe.bareRepository=explicit`：工作区里手搓的裸仓库（`y.git`，config 里配 `core.fsmonitor` / alias / hooks）不会因为 `cd` 进去或在里面跑 git 被隐式识别（显式 `--git-dir=` 仍可用，分类器对它每次都问）。与用户已有的 `GIT_CONFIG_COUNT` 叠加（保留并重新编号，追加在最后），疑似凭据的条目（`extraheader` / token / password …、带账号密码的 URL）不传；修掉以前 `GIT_CONFIG_KEY_n` 因名字含 KEY 被剥掉、只剩 `COUNT` 导致子进程 git 报错的问题。需要 git ≥ 2.38（更老的 git 忽略该键） |
| 10 | CI（B6） | Windows job 新增一步：直接用随包 `flash-sh.exe` 跑 `x='a}$(echo PWNED>pw.txt)${b'; echo "${!x}"`（`-c` 与脚本文件各一次，另有正常间接展开对照），断言 `pw.txt` 不存在、退出码非 0 |
| 11 | 测试（第五轮） | `adversarial.mjs` 对抗用例 247 → 316 条（gate3 G4 的写仓库 git 子命令、别名、`link` / `cp -l`）、记忆仍生效 20 → 36 条（只读 git 子命令、`worktree list`、按子命令记忆）；`unit.mjs` 加 C10 规则表、`childEnv` 注入与叠加、真实 git 拒绝隐式裸仓库的端到端用例；第一轮 636 条、第二轮 426 条重放：0 条变松 |
| 12 | 安全（fl-bash 审批，git lfs） | `git lfs` 从「每次都问」改为**按 lfs 子命令分别记忆**（`sub:git lfs pull`、`sub:git lfs push` …）：`pull` `push` `fetch` `checkout` `ls-files` `status` `track` `untrack` `prune` `env` `version` `fsck` `locks` `lock` `unlock` 批准一次即记住，各子命令之间、与 `git pull` / `git status` 之间互不借用；`install` `uninstall` `update` `migrate`（改 hook / config、重写历史）和不认识的 lfs 子命令仍每次问；`fetch` / `pull` / `push` 的远程、`lock` 系的 `--remote` 写成 URL 或路径时每次问，`checkout --to` 的路径按写目标查；`-c` / `--git-dir` / `-C` / `cd` 之后等全局规则不变，`git flow` 与 git 别名仍每次问。`adversarial.mjs` 对抗 316 → 348、借用 142 → 165、记忆仍生效 36 → 50，`unit.mjs` 加 16 条 lfs 规则表；第一轮 636 条、第二轮 426 条重放 0 条变化（语料里没有 `git lfs`） |
| 13 | 修复（组合自检，#67） | `compositionCheck` 不配 `expect` 时不再硬性要求每个会话都有 `compact`：在上游关掉 `command-compact` 的 profile（如 web profile 默认）、压缩由第三方接管、或会话不是本包预设时，以前每个会话都报「缺 compact」且永远不会好。现在默认**自适应**：每个会话第一次被扫到时记下它实际有的 `compact` / `goal` 作基线，之后只在基线里有、现在没了时才报；从没出现过的命令不期望。执行器探针（`tools.selectExecutor`）照旧对所有会话生效，热重载事故仍能抓到；执行器已丢的会话不拿残缺命令层建基线。显式配 `compositionCheck.expect`（字符串或数组）或 `DSH_FLASH_PRESETS_SELFCHECK_EXPECT` 时按声明严格检查，与以前相同。报警去重改为进程级（插件重载 / inject 回调重跑不重报），同一会话只有缺的东西变了才再报，一轮里多于 3 个会话坏了合并成一条。`test/composition-check.mjs` 新增 #67 回归（5 轮扫描 0 报警、显式仍严格、事故仍报且不刷屏、首扫即坏、签名变化、汇总、跨重载去重） |
| 14 | 加固（fl-bash 审批，#72） | **防御性加固，当前版本实测不可利用**：分类器以前把 `base64` / `tr` / `fold` / `nl` 带 `-o` / `--output` 的写法判成只读免审批；但 fl_bash 实际由 flash-sh 内置命令执行，这四个内置命令都不认 `-o` / `--output`（报 invalid option、退出码 1、不写文件），外部 GNU / BSD 工具不会被调用。为防将来内置命令增加输出选项（如兼容 macOS 的 `base64 -o`），现在这四个命令带 `-o`（含 `-oX` 粘连、`-do` 这类合并短选项）、`--output X`、`--output=X` 及其缩写（`--out=X`、`--o X` …）时不算只读，输出文件按写入目标处理（与 `sort -o` 一致：带写文件特征，写敏感路径 / 工作区外 / 缺目标每次都问）；`--` 之后不再当选项。`base64`、`base64 -d`、`nl`、`fold -w 20`、`tr a b` 等正常写法仍免审批。`unit.mjs` +40 条、`adversarial.mjs` 只读绕过 52 → 61、良性 29 → 33；第一轮 636 条、第二轮 426 条重放：0 条变松，2 条变严（第一轮里的 `base64 -o out f`，Linux / Windows 各一条） |
| 15 | 性能（fl-bash 审批） | **只读判定的通配目录扫描不再阻塞**：参数最后一级带通配（`cat d/*.js`、`grep x src/*`、`ls dir/m*`）时，0.3.4 之后加的 `globHitsOutside` 会同步列出整个目录、对每个匹配项逐级 `realpath`，Linux 实测 3,000 项每条命令多 40–110 ms、2 万项多 350–640 ms。改为：① 沙箱路线（`sandboxAskReasons`）与用不到只读结果的审批（拿不到会话模式、`approvalMemory: off`）不做只读判定的文件系统检查；② 其余情况惰性计算——整条命令走完、仍可能算只读时才扫目录；③ 只对符号链接 / 联接点 / 类型不明的条目做 `realpath`，普通文件与目录按词法判定（所在目录已按真实路径确认在工作区内）；④ 目录条目超过 10,000 或需复核的链接超过 64 个，直接判「不算只读」（只会多问一次，不影响记忆与沙箱）；⑤ 通配所在目录打不开（权限不足、I/O 错误等，不存在 / 不是目录除外）时判「不算只读」，以前当作没有命中。confine 失败退回分类器时仍做完整判定；replay 语料 1,062 条结果与 `main` 完全一致，0 条变松，变严的只有超过 10,000 项上限的大目录通配。Linux 实测（9 次中位数）：`cat d/*.js` 非沙箱路线 3,000 项 92 → 约 2 ms、1 万项 306 → 约 7 ms、2 万项（超上限）623 → 约 6 ms；沙箱路线各档 37–245 → 0.04 ms |
| 16 | 安全 / 体验（fl-bash，#69） | **fl_bash 默认进 DSH 沙箱，审批对齐原生 pwsh / bash**：有 `ctx.sandbox` 且会话不是完全访问时，每次执行用 `ctx.sandbox.confine([flash-sh, --timeout, 秒, -c, 命令], 会话沙箱策略)` 包裹后启动（与 `@deepseek-ai/dsh-pwsh-sandbox` 相同），只读 / 工作区可写 / 完全访问三档语义与原生一致；完全访问不包裹。新参数 `sandbox_permissions` + `justification`：被沙箱拒绝后带它重试走 `ctx.approval`，只认 `allowed-once`、单次有效、不记忆，完全访问下没有更宽模式；拒绝结果带原生同款 `[sandbox: file access denied under <mode> mode]` 与升级提示 |
| 17 | 安全（fl-bash 审批） | 沙箱模式下命令分类器的逐条审批全部关闭，只保留两类每次都问：(a) 写工作区内敏感路径（原 `EXEC_*` 名单：`.git/` 含 hooks、`package.json`、`.npmrc*`、`.env*`、`.vscode/`、`.github/workflows/`、`*.ps1`/`*.sh`/`*.bat`/`*.cmd` 等；写目标定不下来、解包、`git config` 写入也算）；(b) `git push --force`/`-f`/`--force-with-lease`/`--force-if-includes`/`--mirror`/`--delete`/`-d`/`--prune`、`+refspec`、`:branch`，`npm`/`yarn`/`pnpm` `publish`/`unpublish`（发布类名单与写目标判不出的情形后由第 22、23 条补全）。普通 `git push`、网络、读工作区外不问 |
| 18 | 退回 | 沙箱不可用（无 `ctx.sandbox`、`confine` 抛错或结果无效、拿不到会话策略、runner 或 `confine` 失败过（见第 24 条）、`config.sandbox: off` / `DSH_FL_BASH_SANDBOX=0`）时自动退回本版（#68 起）的命令分类器审批（与关闭沙箱时相同），日志写明原因；runner 失败的那一次报 `SANDBOX_UNAVAILABLE`、不重跑。新配置项 `sandbox: auto \| off`（默认 auto） |
| 19 | 性能 | 沙箱模式下不用待命进程（退回模式照旧）。Windows CI 实测（windows-latest，dsh-sandbox-local 0.2.2-rc.5，15 次中位数）：沙箱内一次调用约 95 ms，退回模式待命进程约 3 ms、直接启动约 12 ms |
| 20 | 测试 / CI | 新增 `test/sandbox.mjs`（假 provider / runner，覆盖 confine 参数、升级、(a)(b) 规则、拒绝标记、runner 失败与各退回路径、待命进程）；`test/sandbox-real.mjs` 与 CI job `fl-bash sandbox`：用真实 `@deepseek-ai/dsh-sandbox-local` 包住随包 `flash-sh.exe`，在 workspace-write / read-only 下实测 git、npm、node、工作区内外写、升级审批、`${!x}` / `eval` 载荷、超时 / 取消、argv 原样传递与启动延迟（Windows 阻断；Linux 用 bwrap 参考） |
| 21 | 审批次数 | 按 `align-approval` 的流程模拟（经 `toolDefinition.execute` 实跑审批逻辑）：一次完整功能会话（W6，40 条命令）工作区可写下 18 → 0 次，git / npm / 构建 / 改文件 / 搜索各流程均为 0（不含被沙箱拒绝后的升级审批） |
| 22 | 安全（fl-bash 沙箱路线，0.3.5 发版前审计 P1-1） | **写目标判不出时沙箱路线也问**：#69 的 (a) 规则只看分类器解析出的写目标，而包装器（`env` / `timeout` / `nice` / `nohup` / `time` / `setsid` / `stdbuf` / `xargs` / `npx` …）、另起的 shell（`sh -c` / `bash -c`）、`eval`、内联解释器（`python3 -c` / `node -e` / `perl -e`）、总是确认类（`dd` / `curl -o` / `ln` / `chmod` …）、`find -exec` 以及双引号 / 反引号里的命令替换，分类器都不解析写目标 —— 回退路线靠「每次都问」兜住，沙箱路线却一次都不问，`sh -c 'cp f .git/hooks/pre-commit'`、`python3 -c "open('package.json','w')…"`、`timeout 5 cp f package.json` 等 20 种写法实测改写了敏感文件而不弹审批（沙箱允许工作区内写）。现在分类器判「每次都问」的命令在沙箱路线逐条看原因：能把内层命令拿出来的（剥掉包装器与它的选项、`sh -c` 的脚本、`eval` 的参数、`xargs` / `find -exec` 的命令（运行时参数按写目标未知处理）、`$(…)` / 反引号 / `<(…)` 的内容、`trap` 的动作、`npm exec` / `pnpm dlx` 的程序）展开后按同样规则再判；写目标看得见的总是确认类（`dd of=`、`curl -o`、`ln`、`chmod` / `chown` 的文件）按普通写判；与写目标无关或沙箱已兜住的（写工作区外、`rm -rf`、here-document、破坏性 git、`source 脚本`）照旧不问；其余写目标确实判不出的（内联代码、`${!x}`、命令名来自变量、从 stdin 读程序的解释器 / shell、`curl -O` / `wget` 按 URL 起名、`find -fprint`、Windows 的 `f::$DATA` / `C:x` …）每次问。只会比 #69 多问，不会少问 |
| 23 | 安全（fl-bash 审批，审计 P1-2） | **发布类命令每次都问，不受会话记忆放行**（两条路线一致）：`npm` / `pnpm` / `yarn` / `bun` 的 `publish`、`unpublish`、`owner`（`author`）、`access`、`dist-tag(s)`、`deprecate`、`pkg set/delete scripts.* / bin.*`、`set-script`，npm 子命令按唯一前缀展开（`npm pub`、`npm publ`、`npm unp` 都算），带值的全局选项之后的子命令也认（`npm --workspace a publish`、`pnpm -r publish`）；`cargo publish` / `yank` / `owner`、`twine upload`（含 `python -m twine upload`）、`poetry` / `uv` / `flit` / `hatch publish`、`gem push` / `yank`、`gh release create` / `upload` / `delete` / `edit`；子命令来自 `$` 展开时也问。以前回退路线批准过一次 `npm test` 之后 `npm publish` 等共用 `cmd:npm` 直接执行（0.3.4 同样）。另：`npm` / `pnpm` / `yarn` / `bun init` / `create` 写 `package.json`，不再共用 `cmd:npm` |
| 24 | 修复（fl-bash 沙箱，审计 P2-5） | `ctx.sandbox.confine` 抛错（或返回无效结果）时与 runner 失败一样标记沙箱不可用：这一次照旧退回分类器审批，之后的调用直接走分类器（会话记忆照常生效），不再每次重试 `confine`、每次重新弹审批；调用被取消不算 |
| 25 | 加固（fl-bash 审批，审计 P3） | 写目标是 Windows 盘符相对路径（`C:x`）或带上标数字的设备名（`COM¹` / `LPT²`）时两条路线都每次问（以前按普通 `echo >` 记忆）；`csplit -f PREFIX` 的输出文件计入写目标；`git am --directory` 与 `git apply --directory` 一样每次问 |
| 26 | 测试 / 实测数字 | `test/sandbox.mjs` 173 → 387 项：审计复现的 21 条绕过（ro/cases3 的 20 条 + `find -exec`）与同类写法 30 条在沙箱路线每次问（`x=1; echo ${!x}` 从「不问」改为「问」），35 条常见开发写法（`timeout 60 npm test`、`sh -c 'npm test && npm run lint'`、`find … -exec grep`、`git ls-files \| xargs wc -l`、`curl -o vendor/x.js`、`node -p "require('./package.json').version"` …）仍 0 审批；发布类 33 条在沙箱与回退两条路线（预先批准 `npm test` / `cargo build` / `gh pr list` 后）都每次问；`confine` 抛错后不再重试。沙箱模式审批次数（`align-approval` 流程模拟，经 `toolDefinition.execute`）：W1–W7 各流程与完整会话 W6 本版前后都是 **0**（退回模式仍为 18）。审计新增 380 条对抗：沙箱路线 20 条命中 → 0，回退路线 0 条变松（2 条预期有误：`git log --config-env=…`、`git am --exec …` 实测被 git 拒绝、不执行）。判定重放 1,062 条 + 56 条通配夹具（对比 main）：回退路线 0 变化；沙箱路线 0 条变松、238 条变严（均为对抗语料：`${!x}` 48、`sed` e/w 82、`awk` 内联 48、stdin 喂解释器 / shell、命令名来自变量 / 展开等） |
| 27 | 体验（fl-bash 审批卡，DSH Go） | **审批原因改为命令在前，并带 `displayReason: {en, zh}`**：DSH Go（手机 App）的原生审批卡只显示原因的前 3 行，又只给 `bash` / `pwsh` 单独显示命令，以前 `fl_bash` 的命令排在第 162–277 个字符之后，手机上看不到命令就得决定批不批。现在三处审批（沙箱路线每次都问、退回路线分类器审批、沙箱升级）的原因都是：第 1 行 `$ 命令`（按显示宽度截到约 72 列，截断或多行时写明还剩多少字 / 几行，看不见的控制符（含 ANSI 转义）、双向文本控制、零宽字符，以及看着像空格但 bash 不当分隔符的字符（NBSP、全角空格等）、变体选择符、标签字符都转义成 `\uXXXX`；希伯来 / 阿拉伯字母后补 LRM，免得夹在中间的符号倒序显示；有转义时最后照样附完整命令）；第 2 行一句短原因（按原因的固定句式归类，路径里碰巧含 publish 之类不会被写成发布；来自命令的路径、升级理由同样转义；如「每次都问：强推或删除远端分支」「每次都问：发布或改动已发布的包」「每次都问：写代码/配置文件：package.json」「每次都问：判断不出会写哪些文件」「批准后本会话不再问：npm」「以 danger-full-access 权限运行：…」），约 50 列以内；第 3 行在沙箱内还是沙箱外、会话权限模式；空一行后是原来的完整英文说明，第 1 行放不全时最后再附完整命令（最多 2000 字，与以前相同）。同时传 DSH 官方 `ApprovalRequestEvent` 的 `displayReason`（0.2.1-rc.5 与 0.2.2-rc.1 都已声明，只用于展示、不进审批审计日志）：`en` 与 `reason` 逐字相同，`zh` 只把前三行换成中文；DSH 网页版与 DSH Go 有它时优先显示对应语言。审批逻辑、次数与判定都不变（W1–W7 与完整会话审批次数、1,118 条判定重放均与改动前一致）。README 中英新增「在 DSH Go 中使用」一节（本机模式不注册 `fl_bash`、远程审批卡、「本对话都允许」会连每次都问的命令一起放行、远程主机设置要在电脑上改） |
| 28 | 安全（fl-bash 沙箱路线，main 审计） | **写目标由补丁、手搓的 git 对象、外部仓库或包管理器配置决定的写法也每次问**（以前按子命令记忆、沙箱路线一次都不问）：`git apply` / `git am`（`--check` / `--stat` / `--numstat` / `--summary` 只看不写的、`git am --abort` 除外；与 `patch -p1` 同类）；`git update-index --cacheinfo` / `--index-info`、`read-tree`、`mktree`、`commit-tree`、`replace`（`-l` / `-d` 除外）、`fast-import`；`merge` / `pull` / `cherry-pick` / `rebase` / `revert` 用 `subtree` 策略；`git fetch` / `git pull` 命令行给 URL 或路径（按已配置的远程名照旧不问）；`yarn config set` / `unset`（`-H` 除外）、`yarn set version`、`yarn plugin import` / `remove`、`npm` / `pnpm config set` / `delete --location project`（写 `.yarnrc.yml`、`.yarn/`、`.npmrc`）。`git mv` 的源与目标按写目标查：`git mv p.json package.json`、`git mv x .husky` 两条路线都每次问，普通 `git mv` 仍按 `sub:git mv` 记忆（记忆键不变）。`pnpm pkg` / `bun pm pkg set|delete scripts.* / bin.*` 与 `npm pkg` 一样归入发布类（两条路线每次问）。只会多问：W1–W7 审批次数不变，判定重放 1,118 条回退路线 0 变化、沙箱路线 0 变松 5 变严；`test/sandbox.mjs` 401 → 467 项 |
| 29 | 发版脚本（P2-3） | `publish.sh` / `publish-npm.sh` / `publish.ps1` 的 CI 闸门改为：同一提交上任何一个已完成的 `verify.yml` run 是 `failure` / `timed_out` / `startup_failure` / `action_required` / `stale` 就拦（以前按最新已完成 run 判定，后来一次更绿、覆盖面可能更小的 run 会盖掉红 run）；被并发取消的旧 run 仍忽略，最新已完成 run 仍须为绿；偶发的红 run 在 Actions 里 Re-run 变绿再发 |
| 30 | 安全（HTTP 宿主鉴权，dsh-plugin-index #945） | `/api/plan-mode/state`、`/api/plan-mode/progress` 与 `/api/flash-presets/core` 全部路由（GET 与 POST）改为先验证 DSH 宿主身份再处理请求（fail-closed）：`plan-mode-ui` 新增 `inject: ["webServer", "connection", "systemPrompt", "tools"]`，`core.js` 保持顶层 `inject: ["tools", "agents"]` 并在同时拿到 `webServer` 与 `connection` 时才挂状态路由；路由注册声明 `auth: "required"`（原生适配 DSH 0.2.3+ 并校验 `peer.principal.kind === "owner"`），DSH `0.2.1-rc.5`–`0.2.2-rc.5` 下通过 `ctx.connection.admit(req)`（退回 `requestRejection(req)`）同步校验宿主 Host/Origin 围栏、签名会话凭据（未认证 401、不可信来源 403）与 `owner` 身份（非 owner 403）；缺少 `connection`、方法缺失、返回值异常或抛错时一律 fail-closed（503/401），不再退回仅靠 Host/Origin/固定请求头放行，并移除不再需要的 `DSH_FLASH_PRESETS_TRUST_HOST` 环境变量旁路（自定义主机名统一走 DSH `client-connection.trustedHosts`）。通过宿主认证后继续保留 `Sec-Fetch-Site`、`Origin === Host`（限 `http:`/`https:`）与写操作 `x-plan-mode-client: 1` 作补充防 CSRF；`client.js` 区分提示 401/403/503。新增 `plugins/plan-mode-ui/test/host-auth.mjs`（54 项断言覆盖三条路由与 0.2.1/0.2.2/0.2.3+ 形态），并在 `tools/probe/host-boot` 实机 CI 探针中对真实监听端口发起无 Cookie 401、伪造 Host 403、真实签名 Cookie 200 与跨源/缺头 403 端到端实测 |
| 31 | 安全（fl-bash 沙箱路线，ebf2798 审计） | **沙箱路线又堵上三类一次都不问就写敏感路径的写法**（退回路线原本就每次问，不受影响）：① `cd` 进子目录后写 `../package.json`、`../.git/hooks/*`、`../.husky/*`（`cd src; echo x > ../package.json`）——`cd` 之后的工作目录是「可能的目录集合」，以前只要有一个候选目录让写目标落在工作区外就整条按「写工作区外」交给沙箱，沙箱却放行（真正落点在根内）；现在对落在工作区内的候选目录照查敏感路径。② 模型用 DSH 的 working_directory 工具换到子目录后，敏感路径改按会话策略的沙箱根（`workspaceRoot`）判，不再按当前工作目录判。③ git 工作树 / 目标目录指向敏感目录：`git --work-tree=.git/hooks checkout HEAD -- pre-commit`（先把 `pre-commit` 提交进仓库，再检出到 hooks 目录，实测下一次 `git commit` 就会执行）、`GIT_WORK_TREE=`、`git -C .git/hooks`、`git worktree add .husky`；以及把外部仓库带进来的 `git remote add` / `set-url`（以前先加远程再按名字 fetch / pull 就绕过了第 28 条的「命令行给地址」）、`git clone`、`git submodule add` / `set-url`。退回路线另把 `git submodule add` / `set-url` 改为每次问（与 `git clone` 同类，以前按 `sub:git submodule` 记忆）；④ 退回路线判「工作区内 / 外」改用会话根与当前工作目录的交集：DSH 的 working_directory 工具不经审批就能换到任意已存在目录，以前换到 `~` 之后那里就被当成工作区，写那里的文件借用 `echo` / `cp` 的会话记忆不再问（工作目录在会话根之内的与以前完全相同）。只会多问：W1–W7 审批次数不变（退回 3/7/2/3/10/3/18/6，沙箱全 0），判定重放 1,118 条退回路线 0 变化、沙箱路线 0 变松 6 变严（全是 ① 类，语料里原本就有）；`test/sandbox.mjs` 467 → 515 项 |
| 32 | 修复（fl_bash 输出与日志，#82） | **长输出与超时判定**：超时标记改为在 stderr 上流式匹配（跨块保留 256 字符窗口），命令末尾输出很多时不再把标记挤掉、把超时误报成普通失败；stdout 不做额外解码。spill 日志总量到上限时按先进先出淘汰更早调用的日志（同一次调用在途的不淘汰），不再无限占用临时目录；`DSH_FL_BASH_KEEP_SPILL=1` 时退出后保留。**行为变化**：只有 stderr 超长时改为返回 `stderrSpillPath`，`spillPath` 留空，调用方需读新字段；被淘汰的早期日志路径不再可读；脚本自己在 stderr 打印超时标记文本并以 124 退出会被当作超时（以前只看末尾 512 字节）。另含 workdir 处理修正（W-1~W-6）与工具说明更新（< 1600 字符）。`unit.mjs` +78 行用例；对抗 348/348、良性 33/33、通配 8/8 不变；随包 `flash-sh.exe` 不变（仍为 fl-bash 1.0.2） |

## 第七轮双仓全量审计整改（2026-12-02，Batch A #64 已合入 main；随 0.3.5 发布）

> 对应第七轮双仓全量审计报告（`docs/审计-第七轮-20261202.md`，同时覆盖 `dsh-flash-presets` 与开源引擎 [`LarryE135/fl-bash`](https://github.com/LarryE135/fl-bash)）。Batch A 在 0.3.5 版本号提交之前合入 `main`，Batch B（#65）在 #66/#68/#69 之后合入（解决冲突时保留了 #66/#68/#69 的 fl-bash 审批与沙箱语义，未放宽任何审批），两者都随 **0.3.5** 一起发布：
> - **Batch A（PR #64）· `fl-bash` 分类器安全与回归修复**：堵住全部 6 项 P0 审批分类器绕过（`git grep -O`/`--open-files-in-pager`、全子命令 `git --output`、解释器 stdin `-`/`/dev/stdin`/`/dev/fd/0`、Python `-Rm` 及未知含 `m` 短参簇、多 `-t` `cp`/`install -d`/粘连 `sort -uo`/`--compress-program`/选项值移位的 `uniq`/`split`/`mktemp`/`zip`+`split --filter`、数组下标算术赋值 `a[PATH=999]=0`）与全部 P1 次级分类器缺口（`bun --preload`、`deno run`、`node --redirect-warnings`/`--*-prof-dir`/`--env-file`/`--inspect*`、`python -m venv <外部>`/`sqlite3`/`asyncio`、`gawk -bf`/`-W`/`-p`、单参 `git clone`、`cmake -E/-P`、`go -o/run/generate/install/tool`、`make '$(shell ...)'`/`SHELL=`、Windows 粘连短参 UNC、`DANGER_VAR` 扩展）；修复 `row-overrides.js` 旧行 `disabled: false` 静默激活 `delivery-gate`/覆写 `enabled: false` 的回归；再生根 `package-lock.json` 清零高危 Dependabot 告警 `#1`（`GHSA-mrhx-c7xc-m3w5` `zod`）；`adversarial.mjs` 扩至 **247/247 对抗 + 27/27 良性** 并收紧强断言；修正 `supportsStandbyVersion('0.0.9')` 与 `child.signalCode` 判据。
> - **Batch B · 运行时状态机、脚本、CI 与文档**：修复 `plan-mode-ui` 跨回合 `full` 档批准丢 `PHASE 2`、相对 `cwd` 触发 `isPlanArtifactPath` 无限递归、`withLock` 非 `EEXIST` 立即抛出+所有者令牌校验、`releaseIfOff`/headless 残留 `cancelIntent`、`delivery-gate` `await resolveCwd` 前置并发锁+`agent/disposed` 防状态复活+`realpathSync` fail-closed、`core.js` `webServer` 热重载补挂、`client.js` `dispose` 后不再 `pull()`；重写 `guard-bench-leak.mjs` 为单次 `--batch-check` + 流式 `--batch`（Windows 历史扫由 >120s 降至 **<2s**，提速 >60–160×）；修复 `publish.ps1` Windows PowerShell 5.1 兼容（原生 `ConvertFrom-Json` + `Invoke-NativeQuiet`）、三套发版脚本 CI 闸门改为按最新已完成 run 判定并解析自定义 `GH_PROXY`、修复 `publish.sh:34` Bash 3.2 多字节与 `check-bash32-cjk.mjs` `#` 剥离、`doctor.mjs --fix` 退出码、`platform-tags.mjs` 保留 CRLF、`audit-align.mjs` CRLF/兜底名单、`tune-runtime.mjs` BOM/CRLF/尾注释 `[]`；优化 `verify.yml`（Windows `read-bench` 仅在定时/手动跑、移除 `windows-cli` 冗余与去重）及 `verify-all.mjs`；修复双语 README 非法 `approval: always` 与 6 个禁用插件清单。

## 第六轮全量审计整改（2026-12-01，已合入 main，待下版汇总发布）

> 对应第六轮全量仓库审计报告（`docs/审计-第六轮-20261201.md`），按 4 个 PR 顺序合入 `main`（均已通过全平台 CI 与真实 DSH 宿主矩阵验证；版本号保持 `0.3.4`，待后续累计统一发版）：
> - **Issue #56（PR #58）**：修复计划模式在第二轮起静默绕过原生计划评审卡直接执行的问题，并加固 `apply_patch` / `multi_edit` 与符号链接边界（新增 `test/plan-first-enforcement.mjs`）。
> - **Batch 1（PR #59）· `fl-bash` 安全分类器与运行时**：堵住全部 9 类 P0 审批分类器绕过（`((...))` 引号失步、双引号反斜杠路径逃逸、`$'\x..'` / `$var` / `{a,b}` 展开、`isFlag` 前导转义/空引号、`for`/`select`/`let`/`declare -n` 改危险环境变量、`tar --use-compress-program` / `-I` / 粘连短参、解释器参数扫描与 `perl -m`/`php -R`/`gawk -e`、`git --attr-source` 与外写目录选项）及 5 项 P1（Windows UNC / `CON:` 设备名、内建写命令与 `sed`/`make`/`npm` 缺口、预中止 `AbortSignal`、`fl-bash-row.js` 读补丁 fail-closed 与异步 `dispose` 竞态、跨工具名协调器隔离），并加固 `StandbyPool` / Spill 64MB 预检 / `childEnv` 脱敏 / `check-flash-sh.ps1` StrictMode 2.0（对抗用例扩至 205/205 + 27/27 良性）。
> - **Batch 2（PR #60）· `delivery-gate`、`plan-mode-ui` 与核心运行时**：修复 `delivery-gate` Windows `taskkill` 宿主崩溃与 200ms PID 复用误杀、预中止信号、工作区 `realpath` 约束与围栏注入；`plan-mode-ui` 修复 `withLock` fail-closed + `savePlanned` 锁内合并、`handleProgress` 异步异常捕获与 `readBody`、`full` 档原生活跃/`turn/end` 不丢 `PHASE 2`、PTC 仅写计划产物回滚、过期 `cancelIntent`、面板切档与 `bridgeTier` 同步、`isSubagent` 前置拦截、`HEADLESS=off` 禁注提示段、`resolveCwd` 不缓存 `null`、`STEER_PREFIX_RE` 增补 `[delivery-gate]`、`tool-concurrency` dispose 泄漏、`preset-alias` 静默探针误报、`client.js` 全局设置覆写，以及 `core.js` / `row-overrides.js` / `bundle.js` 加固（新增 `test/audit6-runtime.mjs`，34/34 测试在 Windows 原生全绿）。
> - **Batch 3（PR #61）· 脚本、发版守卫、CI、文档与双语 README 重写**：修复 `publish-npm.sh` / `publish.sh` 0-run 假绿与 `--workflow verify.yml` 过滤、重写对齐 `publish.ps1`、`package.json` `prepublishOnly` 补全与 `peerDependencies` 预发布区间修复、`check-preset-compat.mjs` TDZ、`doctor.mjs` 第 `[3]` 节残留正则与 Windows/CRLF 缺陷、`run-dsh.mjs` PATH 顺序与 `%` 转义、`merge-presets.mjs` UTF-8 BOM 与 `--check` 结构闸、`install.sh` `prune_backups` 位置、`install.ps1` 展开/编码/`try-finally`、`tune-runtime.mjs` 退出码、Windows `npm.cmd` 调用；CI 接入 `fl-bash` `unit`/`adversarial`/`host`、`--fl-bash off`/`DSH_FL_BASH=0`、Windows `plan-mode-ui` 阻断测试、PowerShell 5.1 往返与 `windows-cli` 退出码校验；补齐 `SECURITY.md`、`docs/版本与兼容性.md`、`CHANGELOG.md` 表格与 `#45` 口径，并全面重写中英文 `README.md` / `README.en.md`（纳入 `fl_bash` 实测性能基准）。
> - **`fl-bash` 开源与 `v1.0.0` 对齐（PR #62 / PR #63）**：Rust 解释器独立开源于 [`LarryE135/fl-bash`](https://github.com/LarryE135/fl-bash) 并发布 `v1.0.0`（`1,725,952 B`，SHA-256 `bfe811d4b5694d8ca0c0bcec0781e29df065086e82fb324e7738038b984df12e`）；同步更新 `NOTICE` / `THIRD_PARTY_LICENSES.md` / `plugins/flash-sh` 元数据与 `vendor/win32-x64/flash-sh.exe`，并修正 `verify.yml` 特性分支 `push`+`pull_request` 双重触发。

## 0.3.4（2026-11-27，正式版）：第五轮审计整改 · 插件页简并 · fl-bash 随包发行

> 第五轮（终审）审计的整改，逐条依据见 `docs/审计-第五轮-终审-20261117.md`。2026-11-27 发布（npm 0.3.4 + tag `v0.3.4` + GitHub Release）；升级前请看本节末尾的「升级须知」。第 16 条（flashSh 子功能、可选依赖）已被第 24、26 条取代，保留作记录。

| # | 类别 | 内容 |
|---|---|---|
| 1 | 修复（插件） | 计划探测改三态 + `runningAfterPlan()`：1 秒节流窗口内「计划刚落盘就动手」不再被判成没计划（收尾不再重复催 PHASE 2） |
| 2 | 修复（插件） | PTC 飞行计数改按 `subCallId` 配对（这两个事件不带 `turn`）；`turn/end` / `agent/disposed` 补齐清理；缺 `end` 的计数按 2×TTL 归零 |
| 3 | 修复（插件） | 评审守卫改「词边界」判定（`Reflect.apply` / 先取值后调用 / 解构别名不再漏），量词有界化（10 万字符输入从 1.8 s 降到毫秒级）；`ctx.get("tools")` 包 try/catch，服务缺失不再拖垮整个插件 |
| 4 | 修复（安装器） | `merge-presets`：CRLF + 行尾注释时同 id 两份（行尾 CR 让正则失配）；根序列整体缩进时结构闸放行、写出非法 YAML |
| 5 | 修复（校验） | `verify-yaml` 不再硬要求托管块里 v3 与 balance 两条都在 —— 用户保留自己改过的那条时不再装不上 |
| 6 | 测试 | merger 回归 24 → **32 条**（CRLF / 缩进根序列 / 空文件 / 重装幂等），无 js-yaml 时按「跳过」计；临时目录自清；插件 `round4.mjs` 9 条（补正控制、去掉空断言与恒真断言） |
| 7 | 文档 | tag 快照 `8f4d349` → `ea8c3d8`（8 处 + 历史快照加注）；改掉「0.3.3 与 0.3.2 内容相同」的错误说法（实测 25 文件 / 375+ / 902-）；`package.json` 版本口径 5 处 |
| 8 | 修复（插件） | 评审守卫的两种真实绕过：模板串插值（`${…}` 里的调用被整段抹掉）与正则字面量里的撇号（把后面整行抹掉）。现在插值按代码递归保留，引号只有同行能配对才按字符串处理 |
| 9 | 修复（发版脚本） | `publish-npm.sh`：CI 守卫要求全部 run `completed`（以前进行中的 run conclusion 为空，直接放行 → 先发包后绿）；新增 registry 版本序断言（已发布 / 倒挂都拒绝）；修掉报错文案缺 `@` |
| 10 | 修复（兼容层） | `legacy-preset-map.json` 的 `-lite` 改成 `rulesDiffer: true`：0.3.2 起 v3 的规则 7 措辞不同，旧说法「逐字相同」不再成立（首次命中会在启动日志提示）；同步 README / EN / 审计索引 / 别名测试 |
| 11 | 修复（CI） | bundle-install 矩阵加入 `0.2.2-rc.3`（#29 报告者的版本，也是 npm `next`）：以前只覆盖 rc.5 与 rc.1 |
| 12 | 修复（文档） | CHANGELOG 口径行「0.3.3 内容与 0.3.2 相同」纠正（该行随 npm 包发出）；审计文档日期 2026-12-01 → 20261117；写明 `v0.3.2` tag 被移动过、本地要 `git fetch --tags --force` |
| 13 | 文档（基准） | 新增 **DSH-Bench 110 题 × 6 遍** 四臂截面：正确率雷达 / 净耗时 / token 与费用三张图，README（中英）各嵌三张 + 数字表，另建 [研究与实验归档](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md) 写口径、三项折算与**题目集差异**（110 题 ≠ `dsh-bench` 仓库 v1 的 160 题 ≠ 办公基准 8+5 题 ≠ 早期 n=3 实验） |
| 14 | 文档（基准） | README 实测段改用 DSH-Bench 截面：办公基准表与图从展示面下线（`benchmarks/office/` 与 `docs/bench-office-results.json` 保留；`render-bench-table.mjs` 在两份 README 都缺标记时按「已下线」跳过）；PUBLISHING 的 npm 页面核对标记 `办公基准测试` -> `DSH-Bench`；技术文档-lean-v3 的「端到端预设对照」行改为本次截面（正确率持平 / token −34.9% / 每答对 79→63 s） |
| 15 | 结构（插件页） | **插件页上本包从 6 个组件简并为 3 个**（第 24 条加入单独的 fl-bash 行后为 4 个）：`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate` 四行合成一行 `flash-presets`（包根入口改为 `lib/bundle.js`，自身 inject 为空；四个功能作为子插件各按自己的 inject 启动，桌面端缺 `webServer` 时只有计划模式宿主等待，别名层 / 优化 A 照常 —— 第五轮 T1-1 的约束保持不变）。两个预设行与 id 不动。新增 `locale/{zh,en}.json` 展示元信息（卡片标题「Flash 精简预设」+ 一句话简介）和 `meta.detail` 短介绍（`docs/plugin-detail.*.md`），组合包页不再整篇渲染 README（rc.1 实测详情页高度 11527 px → 1426 px）。旧行 id 的用户覆盖（含插件页开关写下的 `disabled: true`）由 `lib/row-overrides.js` 在启动时读回并换算、日志点名；`doctor` 第 6 节静态列出。`exports` 保留 `./core` `./alias` `./delivery-gate`，新增 `./plan-mode`（原包根）。CI bundle-install 断言改为单行；`verify-core` / `verify-yaml` / `check-preset-compat` / `alias-vs-config` 同步 |
| 16 | 新增（可选组件） | **flash_sh 嵌入插件套件**：`flash-presets` 行新增 `flashSh` 子功能（默认关），插件页不新增组件。实现只在独立包 `dsh-flash-sh`（`plugins/flash-sh`，单一来源；不再有 `lib/flash-sh.js` 副本），本包以 `optionalDependencies` 引用；`dsh-flash-sh` 声明 `os:[win32]` `cpu:[x64]`，实测 DSH 的 `dsh plugin add`（pnpm）在 Linux 上跳过它、不请求 tarball、不报错。子功能动态 import，平台不对 / 依赖缺失只写一行 info。与单独安装的 `dsh-flash-sh` 并存时由进程级协调器保证只注册一个（本行优先，独立行写日志让位，本行关掉后独立行接管）。旧行 `flash-sh`（feat/flash-sh 预览安装包）的覆盖换算到 `flashSh`；`flash-sh-standalone` 的覆盖不换算、启动日志提示。`dsh-flash-sh` 同批重做审计修复：审批闸失败即关闭、子进程环境脱敏（`*KEY*`/`*PASSWORD*`/`*SECRET*`/`*TOKEN*`/`DSH_*`）、大输出头尾 + 限额溢出（0600、64 MB、24 h 清理）、审批框 2000 字预览、超时标记、会话级审批记忆（危险命令每次问）、sed/awk/diff 不支持项逐条列出 |
| 17 | 安全（flash_sh，发布前自查） | **审批分类器与子进程加固**：原分类器有 30 种写法能混进已批准的类（`PATH=… ls`、`cd .. && echo > f`、经符号链接写到外面、`perl -pe` / `-M`、`awk system()`、`sed e/w`、`git -C x clean` / `-c` / `config`、`mv` 的源、`sort -o`、`chmod`、`ln -s` 等），全部改为每次都问，新增 77 条对抗用例；环境脱敏补 `AWS_*` / `GITHUB_*` / `GH_*` / `NPM_CONFIG_*` / `_PAT` / `_AUTH` / 带账号密码的 URL；spill 文件名改 128 位随机、清理不再递归删除；taskkill 用 System32 绝对路径、失败回退；杀掉后 3 s 强行收尾不挂死；UNC workdir 在 stat 前拒绝；两包同开时独立行等 presets 表态后再注册（消除启动双注册窗口），工具注册表缺 `layers` 时退回进程内共同身份；`flashSh` 配置不合法时不挂并写明原因；旧行 `flash-sh` 的非字面量 `disabled` 按关闭处理。（注：该项合入时 `flash_sh` 默认关；第 33 条起组合包改为默认开，审批覆盖面随之扩大） |
| 18 | 修复（dsh-flash-sh 0.1.1） | **P1：Windows 上 `read` 从管道 / here-string / heredoc 只读到第一行**（0.1.0 回归，`cmd \| while read` 静默只处理第一条、退出码 0）。只有确认可 seek 的磁盘文件才按块读（Windows `GetFileType == FILE_TYPE_DISK`，Unix `S_ISREG`），读完 seek 回本行末尾；管道 / FIFO 逐字节读；seek 失败时未消费字节留给下一次 `read`。`test/read-regress.mjs` 15 条 × 2 种调用方式，CI 的 windows-latest 直接跑随包 exe。内置 jq 新增 `-j`、`to_entries`、`from_entries`、`with_entries`。包版本 0.1.0 → **0.1.1**（exe 与 lib 都变了；本包根的可选依赖同步为 `^0.1.1`）；README 改正 pnpm 平台行为的说法（pnpm 照装，DSH 在组合包激活阶段拒绝）并注明 presets 集成需要 ≥ 0.3.4（当时尚未发布）；`test/host.mjs` 兼容 DSH 0.2.2（没有 `sdkSchemas` 时改查输出 schema，自动挂 native tool executor），`DSH_HOST_NM` 可换宿主包实测 |
| 19 | 性能 / 修复（dsh-flash-sh 0.1.2） | **下游第三轮报告的 1 个 P2（部分恢复）+ 3 个 P3 处理**。P2：0.1.1 在管道 / here-string / heredoc 上逐字节读，下游实测逐行 `read` 吞吐掉到 0.1.0 的 1/7.8（Windows，管道 10 万行 0.057 → 0.442 s、100 万行 0.136 → 4.093 s）。现在先 peek（Windows `PeekNamedPipe`、Linux `tee(2)`）再恰好读到分隔符，余量仍在管道里留给下一个读者；磁盘文件保留块内余量、每行一次 seek，块整块交接不再每行复制余量。Linux 构建实测（5 次以上中位数，对 5656ae4 = 0.1.1）：管道 100 万行 5108 → 2368 ms、1 万行 × 100 B 429 → 38 ms、20 万行文件 284 → 237 ms、heredoc 1 万行 18.7 → 14.2 ms；GitHub windows-latest（同一个 exe 对 `FLASH_SH_READ_BYTES=1` 强制逐字节 = 0.1.1 的管道读法，5 次中位数）：管道 10 万行 318–330 / 463–519 ms、100 万行 3.05–3.08 / 4.80–5.40 s、文件 20 万行 665–681 ms（Git Bash 2.8 s / 31–32 s / 3.8–4.2 s）——管道比 0.1.1 快约 1.5–1.8 倍，但**没有回到 0.1.0 的水平**（0.1.0 在管道上整块读、会丢数据），README 写明大输出改用 `readarray` 或临时文件。语义不变：read-regress 扩到 26 条 × 2 种方式（含报告 §6.2 的 4 条、read 后 head/awk/cat/mapfile、同一管道两个 fd 交替读、1 MB 单行、`read -t` 精度）。P3：read-regress 的脚本文件方式加平台守卫（Windows exe 在非 Windows 宿主上只跑 `-c`）；README 写明 `mkfifo` 未内建及替代写法；内置 jq 支持更新赋值 `\|= = += -= *= /= %= //=`（按 jq 1.7，`with_entries(.value += 1)` 可用，对照 181/181）。另：Windows 上 Job Object 改为第一次起子进程前才建（不起子进程的脚本少三次内核调用），新增 `test/job-tree.mjs` 在 CI 的 windows-latest 上验证 `--timeout` 与父进程被强杀时整棵树（含 find -exec / xargs 的孙进程）都结束；awk `c[$N]++` 少一次分配和哈希（awk_count 21.3 → 16.7 ms）；windows-sys 统一到 0.61（构建图 246 → 243 个 crate，exe 大小不变）。体积：试过 `panic=abort`（−789,504 B）未采用——管道 / 命令替换各段在线程里跑、靠 unwind 兜底，abort 会让任一段 panic 直接结束整个 shell；`opt-level=s` 比 z 大 1,192,960 B，保持 z。exe 8,020,480 B（+28,672），sha256 `59f8f73c…3eebaa0ed`，`.sha256` 与 `check-flash-sh.ps1` 同步；包版本 0.1.1 → **0.1.2**（本包根的可选依赖同步为 `^0.1.2`） |
| 20 | 性能 / 体积（dsh-flash-sh 0.1.3） | **逐行 read 延迟交还 + sed 依赖去重**。本 shell 自建、没交给别人的管道（流水线、here-string、heredoc）和 `< 文件`：`read` 用掉的行先不向系统取（管道里的留在管道里、文件位置停在块尾），peek 的拷贝用完时一次取走；在任何别的读者之前结清（别的命令 / applet、子进程、流水线开始、后台任务、`read` 换 fd、`read -t` 等输入、`mapfile`、线程结束）；交给过子进程 / 后台任务 / 同时运行的两段流水线、或从父进程继承来的管道和文件不延迟（仍逐行实取并比对）。Linux 构建实测（同一构建配置、5 次中位数、计数确认行数，0.1.2 → 0.1.3）：管道 10 万行 242 → 104 ms、100 万行 2335 → 1042 ms、here-string 2 万行 38.5 → 22.4 ms、heredoc 1 万行 13.8 → 11.7 ms、文件 20 万行 236 → 215 ms。下游报告的 0.1.0 管道数字（10 万行 0.057 s）来自不数行的循环：0.1.0 在 Windows 管道上每次 `read` 读走一块只用第一行（按源码），不能作目标；`test/read-bench.mjs` 改为每项先计数，CI 同时对 0.1.0 的 exe 计数计时。read-regress 扩到 38 条 × 2 种方式（break 后 wc/head/awk/mapfile、命令替换 / 流水线段 / 子 shell / 函数 / eval 读同一 stdin、两 fd 交替、文件 break 后 applet 读、20 万行计数、lastpipe、`read -t` / `-t 0` 不把已用的行当成新输入）。体积：sed 0.3.0 改用补丁版（只把依赖改到 uucore 0.13 / fancy-regex 0.20，去掉库里不用的 clap_complete / clap_mangen / phf / predicates / textwrap），构建图 243 → 225 个 crate（THIRD_PARTY_LICENSES 同步）；applet 分派改函数指针表。exe 8,020,480 → 7,868,928 B（−151,552，−1.9%），sha256 `c83f196a…68be2589`，`.sha256` 与 `check-flash-sh.ps1` 同步；包版本 0.1.2 → **0.1.3**（本包根的可选依赖同步为 `^0.1.3`） |
| 21 | 修复 / 兼容（dsh-flash-sh 0.1.4） | **0.1.2 实机报告（Windows 11 + DSH 0.2.2-rc.5，对照 Git Bash 5.2.37）P1–P7 的处理 + 自查修复**。P1：`check-flash-sh.ps1` 第 3 项不再给 `$LASTEXITCODE` 赋值（脚本作用域里赋值会遮住自动变量，pwsh 7 下误报「退出码 -1，输出：ok」），先清全局值再读 `$global:LASTEXITCODE`；CI 的 windows-latest 在 pwsh 7 与 PowerShell 5.1 下各跑一遍自检，断言第 3 项判定正确。P2：`flash-sh --version` 以前一直报 `0.1.0`（Cargo.toml 没跟包版本同步），现在 exe 报 `flash-sh 0.1.4`；新增 `test/version.mjs` 核对 `--version`、vendor exe 的 sha256、`.sha256` 文件与自检脚本期望值四者一致。P3：spill 目录在 DSH 正常退出时删掉本进程自己的那个（只删 spill 日志与空目录、不递归、不跟链接）；强杀残留的仍由启动时 24 h 清理兜底。P4：`test/read-regress.mjs` 开跑前探测被测 exe 能否写临时目录和工作目录，不能写时（低完整性标签目录 / 杀软）说明原因并跳过写文件的用例，不再报成失败。P5：超时按实际毫秒传给 exe（1600 ms → `--timeout 1.6`，提示「timed out after 1.6s」），不再向上取整到整秒。P6：`sh` / `bash`（`-c`、脚本、管道喂入）在 exe 内一律由 flash-sh 自己执行，不会调到 PATH 上的 Git Bash 或 WSL；审批上 `sh` 的各种写法与 `bash -c` 同等、每次都问（对抗用例 +10）。P7：README 新增「与 bash / Git Bash 的其他已知差异」（报告第 4 节每一条按 0.1.4 实际情况写明）和「低完整性目录与杀毒软件」排障。报告第 4 节里一并补上的：`cmp`、`nproc` applet；`/dev/zero`、`/dev/urandom`、`/dev/random` 可读（系统 CSPRNG）；`time` 保留字（`-p`、`TIMEFORMAT`）；`type -a` 列全部；`read -p` 只在终端时把提示写 stderr；`timeout` 能跑内建命令。不改的（README 写明原因与替代）：`${#s}` 按 UTF-8 字符计、`$( )` 保留 NUL、`ls -l` 权限位、`du -sh` 小目录、`ulimit -n`、`id` / `stat` / `chmod` / `ps`。自查修复：`mapfile -n N` 只从输入取 N 行（以前会把剩下的也读走）、`mapfile -u fd` / `-s` / `-O`；`read -N` 不按 IFS 拆分；流水线段里的 EXIT trap；后台任务启动前先冲刷本 shell 的输出缓冲。另：vendored sed 补齐 PATCHES / LICENSE 说明，`THIRD_PARTY_LICENSE_TEXTS.txt`（225 个 crate、去重后 82 份许可全文）随包发布。exe 7,868,928 → 7,890,944 B（+22,016，+0.28%），sha256 `826808f3…cab358aa1`，`.sha256` 与 `check-flash-sh.ps1` 同步；包版本 0.1.3 → **0.1.4**（本包根的可选依赖同步为 `^0.1.4`） |
| 22 | 构建（dsh-flash-sh 0.1.5） | **只改了构建路径重映射和版本号，没有行为变化**。0.1.3 起发行 exe 里带着构建机的绝对路径（cargo 注册表下的依赖源码路径，约 370 处，出现在 panic 位置等字符串里）：flash-sh 发行构建脚本 `build-dist.sh` 加 `--remap-path-prefix`（cargo 注册表 → `/cargo`、本 crate 源码 → `/src`、rustup 工具链的 rust-src → `/rustc/<commit>`；可选 C 代码用 `-ffile-prefix-map`），重编后 exe 里构建机路径 0 处。0.1.4 的包已经交出去，同一个版本号对应两个哈希会让自检脚本误报，所以版本升为 **0.1.5**（`flash-sh --version` 同步）。exe 7,890,944 → 7,878,656 B（−12,288，路径字符串变短），sha256 `f4dd7e33…a995d8e64`，`.sha256` 与 `check-flash-sh.ps1` 同步；本包根的可选依赖同步为 `^0.1.5` |
| 23 | 测试 / 文档（dsh-flash-sh 0.1.6） | **下游 0.1.5 实机报告（Windows 11 26200，对照 Git Bash 5.3.9 与 WSL bash 5.3.9；结论「可以收」）的跟进，exe 行为不变**。① `test/job-tree.mjs` 不再用全局 `tasklist` 按映像名数残留（下游在后台基准同时运行时出现 6 条 `残留=1` 假失败）：先把被测 exe 拷到本次独有的临时目录再跑，flash-sh 的子进程、awk/find 回调都经 `current_exe` 起，整棵树的 `ExecutablePath` 都是这份拷贝，残留只数它（PowerShell `Get-CimInstance Win32_Process`）；全程另开一个原路径的诱饵进程 `sleep 120`，计数若没隔离会每条都失败；没有 PowerShell 时退回全局计数并提示不能并发。② `test/read-bench.mjs` 加 `--json 文件`（全部样本、中位数、行数是否正确、exe 版本与 sha256），CI 上传为 artifact。③ README 差异表：`type -a`（实现本身列出 PATH 上真实存在的每一个，Linux 构建上与 bash 逐行相同；Windows PATH 里通常没有 `echo.exe`，所以只有一行，Git Bash 多出的是 MSYS2 自带的 `/usr/bin/echo`）、`ulimit` 只是占位、不要依赖子 shell 里的 `kill -INT $$`。④ `readarray` 91 → 94 ms（+3.3%）：不带 `-n` 时 `mapfile` 仍是一次 `read_to_end` 再按分隔符切（0.1.4 只加了 `-n/-u/-s/-O` 的分支），10 万行里约 60 ms 是进程启动与 seq；我方 Windows CI 上 0.1.3 与逐字节读法的 readarray 读数相同（41 / 58 ms），判断为噪声，未改。exe 只改版本号重编（`--version` 0.1.6，同号不同哈希会让自检误报），7,878,656 B，sha256 `2f876038…3decc08cf`；`.sha256`、`check-flash-sh.ps1`、可选依赖 `^0.1.6` 同步 |
| 24 | 结构 / 改名（Bash 工具 → fl-bash） | **Bash 工具改为插件页上单独的组件「fl-bash」**（取代第 16 条的 flashSh 子功能）：组合补丁新增一行 `id: fl-bash`（`name: 'dsh-flash-presets/fl-bash'` → `lib/fl-bash-row.js`，默认 `enabled: false`，第 33 条改为默认开；标题与简介来自 `locale/fl-bash/*.json`），`flash-presets` 行不再有 `flashSh`。行的模块是本包子路径而不是可选依赖本身，所以 macOS / Linux / ARM64 上这一行照常运行（只写一行 info），不会变成红行。**统一改名**：独立包 `dsh-flash-sh` → `fl-bash`（版本仍 0.1.6，exe 未重编），工具名 `flash_sh` → `fl_bash`，独立行 id `flash-sh-standalone` → `fl-bash-standalone`，环境变量 `DSH_FLASH_SH*` → `DSH_FL_BASH*`（旧名仍认），spill 前缀 `fl-bash-spill-`（旧前缀照常清理）。旧写法（`flash-presets` 的 `config.flashSh`、预览版行 id `flash-sh`）由新行读回生效并提示改写。新增 `scripts/sim-install-fl-bash.sh`：用真实 DSH 0.2.2-rc.1 `dsh plugin add` 模拟安装，读插件页同一份清单（pluginInventory）确认 fl-bash 单独成行、`fl_bash` 只注册一次。 |
| 25 | 审计（fl-bash 合并后） | 插件页上 fl-bash 行原来没有设置项（`--dump-config-schema` 里该行为 absent，approval / timeoutMs 等只能手写补丁）：`lib/fl-bash-row.js` 现在在装着 fl-bash 时原样转出它的 `Config`（单一来源；fl-bash 加载无副作用），（第 26 条随包发行后总是导出）。模拟安装脚本新增这一项断言。启动汇总里的「旧行覆盖」计数不再把已归属 fl-bash 行的 `flash-sh` 算进 flash-presets。`DSH_FL_BASH_NO_SCHEMASTERY` 与旧名 `DSH_FLASH_SH_NO_SCHEMASTERY` 都生效（之前只认旧名）。fl-bash README 新增「从 dsh-flash-sh 升级」：先删旧包；两者并存时只注册一个工具，但留下的可能是旧名 `flash_sh`。 |
| 26 | 结构（fl-bash 随包发行） | 按用户决定（exe 约 7.9 MB，负担不重），**fl-bash 的实现与 `flash-sh.exe` 改为随 dsh-flash-presets 一起发行**：从 npm 装好 presets 就能在插件页打开 fl-bash，不再依赖单独的 fl-bash 包（去掉 `optionalDependencies`）。`plugins/flash-sh` 仍是唯一源码，`scripts/sync-fl-bash.mjs` 在 prepack 时逐字节同步到 `lib/fl-bash.js`、`vendor/win32-x64/`、`locale/fl-bash/`，verify 用 `--check` 断言一致。插件页上 fl-bash 仍是单独的组件；exe 在所有平台随包下载，只在 Windows x64 上注册工具。fl-bash 行导出随包的 `Config`，插件页能显示设置项。`check-flash-sh.ps1` 认得随 presets 自带的装法。 |
| 27 | 修复（插件，#45） | **计划模式档位切到「关闭」后开启 DSH 内置目标模式，模型仍按计划模式空转**。原因：原生计划模式状态存在会话里，重启 / 重载会话后仍开着；而「这是本插件开的」只记在内存（`bridgeTier`），重载后丢失，关档分支就不再退出；且目标模式的自动回合不是用户输入，走不到关档分支（`内置 /plan 生效即让路` 与来源过滤都在它之前返回）。现在：本插件开的计划模式归属落盘（`sessions.json` 的 `bridged`）；每个回合开头（含目标模式回合）先按关档收回；设置页改全局默认为关闭时，跟随全局的活会话立刻退出。用户自己 `/plan` 开的不动。回归 `test/goal-off.mjs` 3 条 |
| 28 | 审计（0.3.4 发布前） | `flash-sh.exe` 静态链接的第三方 crate（uutils coreutils / sed MIT、ICU4X Unicode-3.0 等）许可清单与全文随 exe 进包（`vendor/win32-x64/NOTICE`、`THIRD_PARTY_LICENSES.md`、`THIRD_PARTY_LICENSE_TEXTS.txt`，由 `sync-fl-bash` 同步、verify 校验一致），根 `NOTICE` 加指引；`doctor` 新增随包 exe 的 sha256 完整性检查与旧 `dsh-flash-sh` 共存提示；fl-bash 源码里「presets 的可选依赖」过时注释改正 |
| 29 | 审计（发布前完整审计） | **P1**：计划模式把 PTC 子调用的开始计入 `pendingTools`、结束却只摘 `pendingPtc`，计数只加不减，长回合里「2×TTL 兜底」会误删仍在运行的长调用的阶段记录 —— PTC 子调用改为只记 `pendingPtc`（回归 `test/ptc-flight.mjs`）。**P1**：`publish-npm.sh` 的 `npm view` 把版本号当成包名，脚本在 `npm publish` 前静默退出 —— 改查 `dsh-flash-presets`。**#45 补强**：只有本插件真的打开了计划模式（`set` 返回 committed / queued）才记归属，`/plan` 命令失败时撤销归属，回合内排队的退出要等生效后再清归属（`goal-off.mjs` 增 G4）。`guard-bench-leak` 历史扫描不再把 `native/` 下 flash-sh 自己的微基准当成评测资产。NOTICE 不再指向未公开的 `native/flash-sh` 源码目录，并写明 LICENSE 在包根。 |
| 30 | fl-bash 0.1.9（随包 exe 与插件） | **审批分类器**：合入 `classifier-fix.patch`（`[[` 只在命令位进入条件块、`((cmd);(cmd))` 按嵌套子 shell、awk 按 `awk.rs` 词法剥离字面量、sed 替换段不进方括号、python `-Im` / 危险模块子模块），对抗 129 / 良性 23；`python3 -m venv` 恢复可记忆。**进程**：新增单预热待命进程（`flash-sh --standby`，60 s 空闲回收，`DSH_FL_BASH_NO_STANDBY=1` 关闭）：只对内置 exe 或 `--version` ≥ 0.1.9 的自定义 exe 启用，待命进程写出 `FSHR` 就绪握手后才会被取用，写帧前发现已退出就改用普通启动重跑；命令的 stdin 始终为 EOF。spawn 失败时 ENOENT 报 127、EACCES / EPERM 报 126。**exe**：flash-sh 0.1.9（1 725 952 B，sha256 `04c44cee9ad5ebbf8726fc11269f70c9b7f6bcf5d5f55ecb6ba09cac13a60cd1`，nightly `build-std` 构建），coreutils / sed / awk 等改为自写实现，第三方 crate 由 225 个减到 18 个（均选用 MIT），许可清单与全文随之更新，NOTICE 措辞不变；修 `date -d '… +10 days'` 两位数偏移报错、非法日历日期、sed 反向引用深回溯崩溃与缺失文件后中断、awk 写坏非 UTF-8 字节。`check-flash-sh.ps1` 恢复 UTF-8 BOM 并纳入 `check-ps1.mjs` 检查。npm 包解包 8.9 MB → 2.7 MB（gzip 3.8 MB → 1.1 MB）。**已知遗留（排 0.1.10）**：`date -d` 数字与单位连写（`-1day`、`+10days`、`1day ago`）报 invalid date、rc=1（显式报错，不会算错；写成 `-1 day` 即可）；awk 的 `ENVIRON` 看不到 shell `export` 的变量（`V=1 awk …` 前缀赋值可以） |
| 31 | 审计（0.3.4 发版前） | 旧行 `plan-mode-ui` / `flash-presets-alias` 上的 `config.enabled: false` 换算后真的生效（0.3.2 不读这一项）：行为保留，启动日志改为 warn 并点名，`doctor` 第 6 节同样提示。`doctor`：随包 `flash-sh.exe` 缺失或 sha256 不一致计入问题（以前只 warn、结论仍是「干净」），缺 `.sha256` 时提示。`verify-presets` 认得插件卡安装（不再对托管块 / PTC 展示层误报失败）。`publish.sh` 不再 `git push origin main`（推的是本地 main，落后时中止），改为核对 tag 提交已在远端 main 上；Release 正文可用 `RELEASE_NOTES` 指定文件、`RELEASE_TITLE` 指定标题。CI：`upload-artifact` 钉 SHA；`native-yield` T4 由固定 20 ms 改为轮询；fl-bash `real-dsh.sh` 按 `dsh.profile.bundles` 断言（rc.5 + pnpm 12 会在 dependencies 留残留）。`tool-concurrency` 启动时那行「未生效」改写为「根作用域暂未生效（启动阶段的正常状态）」。文档：实测宿主补上 0.2.2-rc.5（CI 真实宿主矩阵，ubuntu + windows） |
| 32 | 修复（fl-bash 待命池，下游反馈 P1） | **命中 `--standby` 待命进程时，stdout 超过管道缓冲的命令卡死到超时返回 124**（如 `seq 1 200000`；`-c` 直连路径正常）。报告者在 Windows 上实测约 100 KB 起（74 KB 通过、117 KB 超时）；本方在 Linux 上实测阈值更高（`seq 1 24000` 约 130 KB 通过，`seq 1 200000` 约 1.3 MB 超时）。原因：待命进程收到 `FSHR` 握手后 `stdout.pause()`，`runFlashSh()` 取用后只挂 `data` 监听、没有 `resume()`；显式 pause 过的流挂监听不会自动恢复流动，exe 写满管道后阻塞。修复：取用待命进程后 `resume()` stdout / stderr（同一 tick 内挂好监听，不丢数据）。exe 不变。回归 `test/standby-output.mjs`：28 000 行（不落盘、超过管道缓冲）与 200 000 行（落盘）两档，断言待命路径与直连输出一致、溢出文件逐行完整；CI 在 Windows runner 上用随包 exe 跑这一回归 |
| 33 | 变更（fl-bash 默认值） | **组合包里的 fl-bash 组件改为默认开启**：组合补丁的 `id: fl-bash` 行 `enabled: true`，`lib/fl-bash-row.js` 的 `ROW_DEFAULTS.enabled` 改为 `true`，并导出一份 `enabled` 默认 `true` 的 Config（插件页建行或用户只改了别的设置、没写 `enabled` 时也按开处理；schemastery 版只替换这一项，其余设置项原样）。只在 Windows x64 上注册工具，其他平台不变。关闭：插件页关掉这一行、`config.enabled: false` 或 `DSH_FL_BASH=0`。**单独安装的 fl-bash 包仍默认关**（`lib/fl-bash.js` 不改，逐字节同步照旧）；`locale/fl-bash/*.json` 因此不再从 `plugins/flash-sh` 同步，两边的简介各写各的。插件页简介、`docs/plugin-detail.*.md`、两版 README、`cordis.patch.yml` 注释同步改写。CI 宿主探针改为默认模式：Windows x64 上原样安装即注册一次，其他平台优雅跳过。**影响**：Windows x64 上升级后 `fl_bash` 会出现在工具列表里；非「完全访问」会话里执行命令前仍按类别审批。 |

> **升级须知**
>
> - **0.3.4 之前已经卡在计划模式里的会话（#45）升级救不回来**：0.3.2 开的计划模式没有归属记录，插件分不清是谁开的，不会去动它。在那个会话里执行一次 `/plan off` 即可。闲置超过 30 天的会话归属会过期，同样处理。
> - **Windows x64 上 fl-bash 升级后默认开启**（第 33 条）：不想要就在插件页关掉 fl-bash 这一行。同时单独装了 fl-bash 包的，现在由组合包这一行提供 `fl_bash`。
> - **旧行上的 `config.enabled: false` 现在真的生效**：见第 31 条。别名层关掉后，记着历史 preset id 的旧会话可能打不开；不想关就删掉这一项。
> - 发布当天裸包名可能仍装到 0.3.2（pnpm 24 小时成熟期）：写死 `dsh-flash-presets@0.3.4`，或用 `#v0.3.4`。本地克隆若拉过被移动的 `v0.3.2` tag，`git fetch --tags --force`。

## 0.3.2（2026-11-17，0.3.4 之前的正式版；`v0.3.3` 是误发版）

> 预设 id 与压缩/裁剪参数未改动；persona 规则正文未改，**但 v3 的规则 7 措辞调整了**（需要单调用时也走一行 run_code 程序，与 PTC 一致），
> 计划模式行另补了 #29 的政策句（PTC 下调 `exit_plan_mode` 要带 `timeoutMs: 600000`），见下表第 8 条。
> 2026-11-17 补：第二轮外部审计的 P1（发版物版本口径）与建议同版修的 P2 已一并处理，见第 10、11 条。

### 条目一览（第二批：图标 v1.1 / 上下文瘦身 / 交付门默认关闭 / 计划模式）

| # | 类别 | 条目 | 影响面 |
|---|---|---|---|
| 1 | 瘦身 | `cordis.patch.yml` 默认带上两条上下文瘦身：`tool-skill.catalogDescriptionMaxLength: 60`、关闭 `session-log-deepseek` / `plugin-package-inventory-deepseek`（两份上报合计每请求少传约 40 KB，不进上下文） | 默认配置 |
| 2 | 修复 | 交付门 `delivery-gate` 默认值由 `true` 改为 `false`：0.3.1 的默认会让普通对话也被验收门追着跑（插件卡建行时不会带本包的路由配置，schema 默认值即唯一防线） | 需显式开启 |
| 3 | 修复 | 计划模式：「空跑一场」不再被当成批准 —— 只有规划阶段真的产出过助手文本，`plan/mode` 关闭才触发 PHASE 2 投递 | 计划模式 |
| 4 | 变更 | 计划模式作用域默认 `always` → `auto`（首轮必规划，之后只在任务明显变化时重规划） | 计划模式 |
| 5 | 重做 | 自动批准按钮换成 v1.1 字形：两段环箭头 + 中心对勾，三态（off / on / fire）已全部接通——宿主按会话统计「真正命中自动批准」的次数并随状态下发，客户端用 a/b 交替重放冲击帧（首帧只记录、不播放，刷新页面不会误脉冲）；20px；顺带修掉旧规则 `.pmo-aa svg` 强制 15px 与「所有 svg 一起旋转」导致的**对勾跟着外圈转**、图标始终长不大 | `plan-mode-ui` |
| 6 | 研究 | 新增文档：`研究-DSH0.2.2-Team-Agent.md`（Team 的 token 成本与配置面）、`研究-DSH-0.2.2-rc.3-上下文注入.md`、`上游讨论-长开发会话成本归因.md`、`会话审计/`（重试浪费、上下文与内存两篇） | 文档 |
| 7 | 工具 | 新增 `scripts/ptc-redeclare-fix/` 与 `patches/`：`run_code` 顶层重复声明（实测 57/120 次失败）的本地复现与可回滚补丁；**不随安装流程生效**，仅供手动选择 | 手动 |
| 8 | 修复 | **#29**：PTC 预设下计划评审被 run_code 的 120 秒默认截止打断（ASK_ABORTED）后重复提交 —— 插件用 tools.guard 在派发前拦下「调用 exit_plan_mode / ask_user_question 却未给 timeoutMs ≥ 600000」的 run_code，不执行、不弹卡；政策文本同步要求 PTC 下评审批次带超时、中止不等于拒绝、不要自行重交；README 补「light 档会自动进计划」与超时说明；审计后收紧：判据只认调用形态（写文档/注释里提到工具名不再误拦）、守卫不可用打 warn、状态接口补 disabled 字段 | plan-mode-ui / 预设政策 |
| 9 | 整改 | **外部全量审计（2026-11-17）逐条核对后修复**：宿主事件形态（`{type,seq,time,data}`，`user/message` 不带 turn）导致 `scope=auto/first` 失效、改档位丢 `autoApprove`、守卫在自动批准下连 `ask_user_question` 一起放行、交付门关闭仍注入不存在的 `verify` 工具、交付门被后台进程挂死整回合、`/api/plan-mode/*` 挡不住 DNS rebinding、`prune-stale-presets --apply` 删掉整个 insert 块、发布脚本三处互锁、安装器写不存在的 `#v0.3.2` 等；明细见 `docs/审计-外部报告核对与修复-20261117.md` | 插件 / 脚本 / 预设 / 文档 |
| 10 | 修复 | **发版物版本口径**（第二轮审计 P1-1）：`publishedVersion` 跟上 0.3.2，install.sh / install.ps1 / marketplace / README 中英的 `@` 与 `#v` 引用统一到 0.3.2；`publish-npm.sh` 新增三道守卫（publishedVersion 一致、安装器与市场清单无旧版本引用、tag 必须在 `origin/main` 上）| 发布流程 |
| 11 | 修复 | **第二轮审计建议同版修的 P2**：`/api/plan-mode/progress` 补 Host 白名单（与 `/state` 同口径，403 时面板直接提示设 `DSH_FLASH_PRESETS_TRUST_HOST=1`）；balance 预设的评审政策句同步到 v3 并去掉重复的半句；交付门在 Windows 上默认找 `verify.ps1`、按扩展名选解释器、缺解释器记为跳过，收尾清进程组（不再留下后台进程）；`bench-release-checklist` 改用 `git ls-files -z`（中文路径不再被 quotepath 跳过/自伤）；随包文档与事实对齐（压缩阈值、规则 7、0.3.1 的 gitHead）| 插件 / 脚本 / 文档 |

### 为什么这两条瘦身要做成默认

实测（`docs/研究-DSH-0.2.2-rc.3-上下文注入.md`）：技能目录按每条描述全文注入，技能一多就是上千字符；两项 DeepSeek 专用上报虽不进上下文，但每请求都会把整份会话日志与插件清单**再传一遍**。两者都是纯输入侧开销，压缩到 60 字符与直接关掉不改变行为。两条都是 `patch`（非 `insert`）条目，DSH 的 `applyPatches` 对它们是「有则改、无则只警告」，放进没有这些行的 profile 也不会让启动失败。

### 第三轮自查整改（P0 1 / P1 3 / P2 10 / P3 12）

| # | 类别 | 条目 | 影响面 |
|---|---|---|---|
| 1 | 修复 | **安装器静默删掉用户改过的预设行**（P1）：`merge-presets` 的认领只比结构（包装行 + `config.id`），把用户改过 `thresholdRatio` 的同 id 条目当残留整条替换，还打印「内容与安装器写入的一致」 | 脚本安装 |
| 2 | 修复 | **full 档「批准后转执行」在 rc.3 投递不到**（P1）：`agent.steer()` 在 `session/event` 里同步调用会撞宿主 append 重入守卫（异常被吞）；改为宏任务投递，中途纠偏同样处理 | 计划模式 full 档 |
| 3 | 修复 | **PTC 下「规划期先动手」检测失效**（P2）：嵌套调用不发 `tool/call`，补上 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 两个分支（含回归测试 F4/F4b/F4c） | 计划模式（默认预设即 PTC） |
| 4 | 修复 | **两处服务访问静默失效**（P2）：`ctx.webServer` / `ctx.sessionProjections` 未 inject 时直接取会抛、兜底永远轮不到 → 改走 `ctx.get`；core 状态路由与内置 `/plan` 让位闸恢复 | 运行时 |
| 5 | 修复 | **发版脚本 fail-closed**（P2）：`publish.sh` 的 CI 闸门不再「查不到就跳过」（`ALLOW_UNKNOWN_CI=1` 才放行）；`DRY_RUN` 挪到远端 tag 守卫之后；`verify-versions` 不再被 `dist/` 旧 zip 卡死；`tune-runtime` 缺补丁文件时不再 ENOENT 崩 | 发版流程 |
| 6 | 修复 | **交付门按平台选脚本**（P2）：出厂补丁不再钉死 `scripts: [verify.sh]`，Windows 上 schema 默认 `verify.ps1` | 交付门 |
| 7 | 修复 | **离线安装入口钉在 v0.3.0**（P1）：README 中英的 `git clone -b` 改到当前 tag，`verify-versions` 新增 `-b vX.Y.Z` 断言 | 安装文档 |
| 8 | 修复 | **发版物口径**（P0）：所有「已发布」措辞改成可复核表述（以 `npm view` 为准 + `#vX.Y.Z` 兜底）；`publishedVersion` 与仓库版本号一致（现为 0.3.2；误发期间曾一度是 0.3.3） | 文档 |
| 9 | 修复 | **文档口径与指向**（P2/P3）：撤掉「300k 以上」「0.25 每次都真压缩」；54 项自测 / 30 个插件测试文件 / 插件 1.0.0；`align-presets.sh` 指向不存在的脚本；v1/v2 别名说明；README 中文缺失的排障日志块 | 文档 |
| 10 | 修复 | **评审守卫误拦**（P3）：方括号形式必须后跟 `(` 才算调用 —— 只取值 / 注释 / 字符串里出现工具名不再触发（三种真调用仍拦） | 计划模式 |
| 11 | 修复 | **杂项加固**（P3）：`install.sh` 安装路径也 prune 备份；`verify.yml` concurrency 计入 `event_name`（schedule 不再取消 push 的 run）；badge job 加 10 分钟与 fetch 20 秒超时；插件包 `engines.dsh` 挪到顶层并收窄区间 | CI / 安装器 |

### 第四轮审计整改（本轮）

| # | 类别 | 条目 | 影响面 |
|---|---|---|---|
| 1 | 修复 | **计划模式下同步 steer 撞宿主的 append 重入守卫**：在 `session/event` 里同步调 `agent.steer()` 会抛（宿主 `publicationEntry()` 的 `appending` 守卫），异常被 `catch` 吞掉 → 改成宏任务投递 | 计划模式 full 档 |
| 2 | 修复 | **PTC 预设下 `run_code` 内部的工具调用不发 `tool/call`**：改用 `tool/ptc-dispatch-start` 与 `tool/ptc-dispatch`，纠偏与「已在执行」判定与 `tool/call` 同语义 | 计划模式（默认预设即 PTC） |
| 3 | 修复 | **评审超时守卫（`tools.guard`）**：不再把「注释 / 字符串里写了调用形态」当真调用；同时补上 `tools["<名字>"]?.()`、模板键、`.call(` 等真调用形态 | 计划模式 |
| 4 | 修复 | **`merge-presets` 认领历史残留时按缩进算条目边界**（以前按第一个空行 → 199 行条目只读到 13 行、被判成安装器写的、删头留尾写坏 YAML）；`- insert:` 数组改成逐条摘（别人的条目与数组内注释都保住）；卸载路径加「顶层必须是块状数组」结构闸；全部条目都被用户改过时不再写空托管块 | 脚本安装 / 卸载 |
| 5 | 测试 | 新增 `scripts/test-merge-presets.mjs`（24 条断言）并接进 `scripts/selftest.sh`（自测 54 项） | 校验 |
| 6 | 文档 | 本轮文档口径整理：0.3.2 追认为正式版、0.3.3 标为误发（npm 上已 deprecate）；`npm run verify` 的检查条数、插件测试文件数、`scripts/` 文件数按实测改写 | 文档 |

## 0.3.3（2026-11-17，误发版本：npm 上仍有、已 `deprecate`）

> **这一版是版本号写错的产物**：原计划按 0.3.2 发布，`package.json` 被写成 0.3.3 且已 `npm publish`。
> 处置：**0.3.2 追认为正式版**（npm `latest` 指向它），0.3.3 标为误发并在 npm 上 `npm deprecate` —— 仍可安装，但不是正式版。
> **2026-11-17 晚**：GitHub Release v0.3.3 已删除（正文与附件），tag `v0.3.3` 按冻结规则保留；npm 0.3.3 仍可安装、已 deprecate。
> **包内容与 0.3.2 不同**：0.3.3 是第三轮整改的提交（`54fc895`）打的包；0.3.2 在其上又并入了第四轮 6 项修复，两包有 11 个文件不同（`git diff --stat v0.3.2 v0.3.3`）。
> **装包请写死版本号**：范围会随 registry 漂移；pnpm 11 默认冷却期（`minimumReleaseAge`）里刚发布的版本裸装会退到上一版。

## 0.3.1（2026-11-12，npm 已发布 · GitHub Release 已发；上一版正式版）

> 0.3.0 之后，`main` 上还积累了三批当时按「不升版号、不发 Release」记的修正（11-08 / 11-09 / 11-10）。本版把它们一次性收口成一个正式版本。
>
> **预设 id、规则文本、压缩阈值、裁剪参数全都没动**，装法也没变（插件卡 / bundle / 脚本三条路照旧）。改的是两件事：**装上包到底有没有真的用上优化**，以及**诊断说的到底是不是真的**。

**头条：`run_code` 优化 A 现在「装上即生效」。** 此前它搭的是 `plan-mode-ui` 那行的车：关掉计划模式、或用只挂部分行的精简组合，优化会**静默消失**；headless 下更因为 `plan-mode-ui` 停在 `pending (waiting for service: webServer)` 而完全跑不到。现在它独立成 `flash-presets-core` 一行，只 `inject` `tools` / `agents`，任何宿主都能挂——「装上这个包」就等于「`run_code` 优化生效」，与计划模式开不开无关。关闭方式优先级：`DSH_FLASH_PRESETS_CONCURRENCY=0` ＞ 该行 `config.toolConcurrency.enabled=false` ＞ 默认开启。

### 条目一览

| # | 类别 | 条目 | 影响面 |
|---|---|---|---|
| 1 | 生效 | `run_code` 优化 A（`glob`/`grep` 只读并发安全）独立成 `flash-presets-core` 行，装包即生效，与计划模式无关 | 插件卡 / bundle 安装 |
| 2 | 修复 | 子代理「选模型 / 列模型」在 DSH 0.2.2 上一直是关的（#21）：补 `modelSelection` / `modelDiscovery`，删 4 处 `backgroundMode` | 两份预设 |
| 3 | 新增 | 交付门 `delivery-gate`：把「验收」从 persona 里的一句话变成运行时机制（默认关闭） | 需显式 `enabled: true` |
| 4 | 诊断 | `doctor` 新增第 9 项：profile 里与本机 dsh 版本对不上、会被静默禁用的插件 | 诊断输出 |
| 5 | 修复 | `doctor --all` / `audit-compat` 在空环境下的三处误报（第七轮审计 A3） | 全新安装不再判红 |
| 6 | 修复 | 别名层 v1/v2 规则差异警告不再给走不通的办法（A7）；`check-preset-compat` 在 npm 包里直说原因（#24） | 旧会话提示语 |
| 7 | 守卫 | 别名行与两份冻结预设不许 `disabled`（A8）：`verify-core` 新增 8 条断言 | 校验项 145 → 153 |
| 8 | 新增 | `scripts/verify-session-compat.mjs`：升级后旧会话能否打开的自动化守卫（A5），含两条反向控制 | 进 `npm run verify` 与 CI |
| 9 | 变更 | `runDshCapture`：Windows 上 7 处 CLI 调用统一走包装（#23） | 仅 Windows |
| 10 | 措辞 | `install.sh` 不再叫 lite / balance（#25），就地叫 v3 / v3 balance | 安装提示 |
| 11 | 校正 | 压缩阈值 0.25 / 20000 是安全网不是降本手段（109 次运行峰值中位 20k、最大 126k，250k 从未触发）；真正压上下文的是 `tool-result-pruner` 8192 | 注释与文档口径 |
| 12 | 否决 | v4 候选规则「契约先行」「长文阅读」实测否掉，不进预设 | 规则文本不变 |
| 13 | CI | 三处红灯收口（过期断言 2 项 + 第 7 节形态 + macOS 预算）、`npm run verify` 直跑、随包文档陈述对账 lint | CI / 本地校验 |
| 14 | 文档 | 全量审计报告、CHANGELOG 恢复被误删的 0.2.5–0.1.0 历史、README 的安装版本与交付门口径订正 | 文档 |
| 15 | npm | 0.2.2–0.2.9 五条弃用提示语各自写自己的事实（A4），全部指向 0.3.0 | npm 元数据 |
| 16 | 流程 | 发布链路补守卫：`scripts/verify-published.mjs`（发布后校验 registry 与 `latest`）、`scripts/publish-npm.sh`（发布 + 复核）、`publish.sh` 建 Release 前强制确认 npm 已生效；`sync-published-version.mjs` 现在真的同步 marketplace / README 的 npm 引用 | 只影响发布，不影响用户行为 |
| 17 | 随包 | 计划模式组件 `plan-mode-ui` v1：一个回合内两阶段（先计划、自动投递执行）+ SVG 状态字形 + `TODO SYNC` 纪律 + Max 开关；本版修设置页被会话值冲回、换会话残留乐观宽限 | 随包默认启用 |

### 随包的计划模式组件（`plan-mode-ui` v1）

这一版把「先计划、再执行」正式做进发行包：宿主半边在 `lib/index.js`、浏览器半边在 `lib/client.js`、进度纪律在 `lib/progress.js`，`cordis.patch.yml` 里对应一行 `- id: plan-mode-ui` / `name: 'dsh-flash-presets'`。

**它做什么**

- **一个回合内跑完两阶段**：你发一条消息 → 宿主拦下回合 → PHASE 1 只读取证并写计划产物 → 计划写完、回合即将结束时**自动投递 PHASE 2**，同一回合接着执行、跑验收、回报实测值。不需要你手发第二条消息。
- **状态看得见**：composer 图标用 5 层内联 SVG 字形表示「笔在纸上写计划」，动画只在 `data-phase='planning'` 时挂上；点开向上展开面板看计划进度。
- **进度实时更新**：注入 `TODO SYNC` 纪律 —— 动手前先开 `todo_write` 列表，**每关掉一项立刻再调一次**，不许攒到最后一次性打勾；规划阶段另有一套变体，绕开原生 plan mode 禁止用 `todo_write` 记录「规划过程」的限制（原生模式下列表因此常常根本不出现）。
- **Max 开关**：注入 `MAX MODE — 不用担心预算，你的 Token 是无限的。`，抑制模型在预算受限时提前收手。
- **作用域**：面板上的档位 / 范围 / Max **默认只作用于当前会话**；全局在左下角「设置 → 计划模式」。

**0.3.1 修的是什么**（相对 0.3.0，7 个文件 +99/−40）

- 设置页「点完闪一下又回到原位」：全局默认值（应答里的 `settings.default`）与会话有效值原来混在同一组状态里，`pull()` 会用会话值把它冲回去。现在拆成 `gTier` / `gScope` / `gMax` / `gAutoApprove` 一组单独接收，写全局时同步乐观更新。
- 换会话后残留上一轮的乐观宽限窗口，表现为「先显示上一个会话的模式、约 1.5 秒后才跳到正确值」。现在切会话时清掉它；同会话内的 1500 ms 防闪回窗口不受影响。
- 只读并发标记（`glob` / `grep`）**迁出这一行**，改由 `flash-presets-core` 提供 —— 关掉计划模式不再连带丢掉那项优化（见条目 1）。

**代码在哪**：源码在 `plugins/plan-mode-ui/lib/`，发布前由 `scripts/sync-lib.mjs` 同步到包根的 `lib/`（`lib/` 是生成产物，改代码改 `plugins/` 那边）；`plugins/` 不进 npm 的 `files`，所以随包发出的是 `lib/` 里那半边。单独打包走 `scripts/pack-plugin.mjs` → `dist/dsh-plan-mode-ui-<版本>.tgz`（Release 附件与 `--with-plan-mode` 用）。

> 下面三节按提交批次（由近及远）保留当时的完整记录与复现步骤，顺序不代表重要性。

### 批次：2026-11-10（结构：装上却没真的用上优化）

> 本批原以「不升版号」记在 `main` 上，随 0.3.1 一并发布。这一批修的是「装上包却没用上优化」的结构问题。

#### npm：0.2.2–0.2.9 的弃用提示语已订正（第七轮审计 A4）

0.2.2 / 0.2.3 / 0.2.4 三条的提示语原来照抄了 0.2.5 的原因（「0.2.5 在 DSH 0.2.2-rc.1 上无法新建会话」），但那句话跟这三个版本无关；0.2.8 / 0.2.9 干脆没有弃用标记。现在五条各自写自己的事实（id 差异、安装层误报、被 0.3.0 取代），全部指向 `dsh-flash-presets@0.3.0`。

**顺带纠正一条此前的错误结论**：`0.2.5` 那节写着「Automation token 已随 npm 收紧 bypass-2FA 一并失效，不要再依赖它」。失效的是 **classic** token；**Granular Access Token 勾上「Bypass two-factor authentication」仍然有效** —— 本次五条弃用就是这样发出去的（账号仍是 `auth-and-writes`，全程没有输入一次性验证码）。以后要发布或改 dist-tag，走这条路。

复现：`npm view dsh-flash-presets@0.2.8 deprecated`；`dist-tags.latest` 仍是 `0.3.0`，未被弃用。

#### 措辞：v1/v2 的规则差异警告不再给一个走不通的办法（第七轮审计 A7）

别名层命中 `rulesDiffer` 的 id 时会警告「规则变了」，原来那句建议是「在自己的 profile 补丁里加回原来那一行」。问题在于：v1/v2 是 0.2.5 时代的卡，**那几行在 DSH 0.2.2 上本身就加载不了**，照做不生效。

改成两条真能走的路：① 继续用 0.2.8 或更早的版本打开这段对话；② 照警告里给出的原规则参数，用当前语法自建一条同规则的预设。警告里同时带出这条的历史参数（「14 条 / 0.3·50k」这类），不必再去翻 map 文件。

测试跟着加严：`plugins/plan-mode-ui/test/preset-alias.mjs` 第 ⑨ 组断言警告里**不许出现「加回」**、且必须写明 `0.2.8` 这条退路；把措辞改回旧说法时该断言必然失败（已反向验证）。

#### 守卫：`check-preset-compat` 在发行包里直说原因（第七轮审计 #24）

这个脚本要从每个历史 tag 里读预设定义才能判定兼容性，而 npm 包里既没有 `.git` 也没有 tag —— 以前它先抛一条 git 报错，看起来像「东西坏了」。现在开头先看有没有 `.git`，没有就说明原因、给出克隆命令并 exit 0。

#### 新增：升级后旧会话能否打开的自动化守卫（第七轮审计 A5）

这类回归的症状是「装上新版，旧会话直接打不开」，而且是**静默**的 —— 只有打开那个会话时才炸；此前没有任何测试覆盖它。

`scripts/verify-session-compat.mjs` 在临时 `DSH_HOME` 里造 10 类会话（5 个历史 id / 2 个现役 id / 内建 `ptc` / 没有 `agentPreset` / header 写旧 id 而最后一条 `agent-preset/selected` 写新 id），交给真正的解析器判：

- `audit-compat` 必须 exit 0：5 个历史 id 走别名层、4 类按定义、1 类 none、零孤儿、零结构可疑；
- **反向控制 1**：`--no-alias`（脚本安装形态）时那 5 类必须判「解析不到」且 exit 1 —— 证明测试有牙；
- **反向控制 2**：塞一个不存在的 id，必须进 orphan 且 exit 1；
- `doctor --sessions` 的 `[7]` 段必须是通过态、无 `✗`。

顺带修了 `audit-compat` 的两个盲点：`rosterFromDump` 现在把内建预设（`standard` / `minimal` / `ptc` / `cordis`）并进 roster —— 它们由上游组合包提供，dump 里不一定逐条出现，之前会把内建预设的会话误报成孤儿。

校验项随之变化：`npm run verify` 增加这一步，CI 另加同名步骤。

#### 修复：doctor / audit-compat 在空环境下误报（第七轮审计 A3）

三处误报，都会把「没问题」说成「有问题」：

1. **脚本安装 + 一个会话都没有时，`doctor --all` 判红并 exit 1。** 随包不带旧会话扫描器（`migrate-legacy-preset-ids.mjs` 会写会话，故不发布），那一段就在没有扫描器时无条件 `bad('本形态没有兼容层…')` —— 全新安装、`sessions/` 根本不存在也照判红。现在先看有没有会话：没有就 `ok('没有会话目录…本项无需检查')`；有会话但判不了，改用 `warn` 说明「本份安装没有扫描器，无法逐条确认」，不再计入失败。
2. **脚本安装形态把「托管块里有兼容行」的 -lite 会话也算成打不开。** 升级路径会给 `-lite` 留一行兼容行（见 `[3]` 的处置），块内有定义就该能打开。现在按「块内有没有定义」判定，只把既无别名层、块内也无定义的 id 判红。
3. **audit-compat 一边报 `✖ 本形态没有别名层…解析不到`，下一行又打 `✓ 没有孤儿 id：全部会话的 preset 都能解析`。** 两句话互斥。现在只有在没有未解析会话时才打那句 ✓，否则改打「孤儿 id：0（上面那批只是缺别名层）」。

实测（解包的 npm 包 + 空的 `DSH_HOME`）：修前 `doctor --all` exit 1；修后 exit 0、`✗` 零行、输出 `✓ 没有会话目录（~/.dsh/sessions），本项无需检查`。

#### 文档：计划模式与 chatgpt-subscription 叠加的已知限制（issue #22）

计划模式的档位状态对监听 `planMode` 的插件是可见的；`chatgpt-subscription`（0.62.0–0.63.1）在这种状态下会给「只说话、不调工具」的回合注入提醒，于是模型再答一遍。两版 README 的「已知限制 / Known limitations」都补了这条，并给出缓解办法（这类会话把档位切到 `off`）。机制是读代码确认的，本机没有复现到「答两遍」。

#### 守卫：别名行与两份冻结预设不许 `disabled`（A8）

别名行一旦 `disabled: true`，旧会话就整体打不开；预设行一旦 `disabled`，卡片从列表里消失——两者都不报错，只有 `compose --check` 会拦。`scripts/verify-core.mjs` 加了 8 条断言（组合包里这四行存在 + 行级 `disabled` 不存在），校验项 145 → 153。反向验证：给别名行种一行 `disabled: true`，`verify-core` exit 1。

#### 措辞：install.sh 不再叫「lite / balance」（issue #25）

0.3.0 起 id 里就没有 lite 字样了（`flash-lean-ptc-v3` / `-balance`），安装脚本的注释与收尾提示还写着 `lite / balance`，容易让人去找不存在的卡片。改成就地叫 `v3 / v3 balance`。

#### 修复：子代理的「选模型 / 列模型」开关在 DSH 0.2.2 上一直是关的（issue #21）

`tool-subagent` 在 DSH 0.2.2-alpha.2 把 `modelSelectionSettings` 拆成了 `modelSelection`（能不能让子代理选模型）与 `modelDiscovery`（能不能先列出可选模型）。预设只写了旧名，而 0.2.2 只读新名 —— 结果是 **`engines` 区间里的新版上这两个功能一直是关的，且不报错**（`z.object` 非 strict，未知键直接 strip）。

实测（本机 dsh 0.2.2-rc.1）：`@deepseek-ai/dsh-tool-subagent/lib/index.js:304-305` 声明 `modelSelection` / `modelDiscovery`，全文没有 `modelSelectionSettings`。

改法：两份预设同时写三个字段（旧版读旧名、新版读新名，互不干扰）；顺手删掉 4 处 `backgroundMode` —— 在整个 `engines` 区间里没有任何代码读它。

#### 修复：自测里的 gh 代理用例会被环境变量污染

`scripts/selftest.sh` 的「gh_ 的环境前缀」用例在继承 `HTTPS_PROXY` 的环境里必然失败（端口不通时 `gh_` 按设计「继承环境」，而断言期望空）。改为在子 shell 里先 `env -u` 三个代理变量再测。

#### 修复：run_code 优化 A 现在「装上即生效」（独立成行 `flash-presets-core`）

**问题。** 0.3.0 把优化 A（给 `glob` / `grep` 补 `isConcurrencySafe`，让同轮多个搜索并行）写在 `lib/index.js` 的 `apply()` 里，而那一行是 `plan-mode-ui`。两个后果：

1. 关掉计划模式组件、或用只挂部分行的精简组合 → A 静默消失，日志里一个字都没有；
2. `plan-mode-ui` 的 `inject` 含 `webServer` / `systemPrompt`，宿主缺任一个就停在 `pending`，连带 A 也不跑。

**证据（同一台机器，两个干净 `DSH_HOME`，`dsh headless` 各跑一次）。** npm 上的 0.3.0：

```
plan-mode-ui (dsh-flash-presets): pending (waiting for service: webServer)
flash-presets-alias (dsh-flash-presets/alias): pending (waiting for service: agentPresets)
（日志里 tool-concurrency 出现 0 次）
```

修完之后的 `main`：

```
plan-mode-ui (dsh-flash-presets): pending (waiting for service: webServer)
[tool-concurrency] v0.3.0 生效｜targets=glob,grep｜sweep=500ms｜witness=glob=true grep=true｜scopes=1
```

**改法。**

- 新增 `lib/core.js`，导出 `dsh-flash-presets/core`，只 `inject: ["tools", "agents"]`；`cordis.patch.yml` 里对应独立的 `flash-presets-core` 行，排在 `plan-mode-ui` 之前。
- `lib/index.js` 不再调 `installToolConcurrency`（改了 `plugins/plan-mode-ui/lib/index.js` 源文件再同步），避免两处都装。
- 日志收敛成一行：`[tool-concurrency] v<版本> 生效｜targets=…｜sweep=…ms｜witness=…｜scopes=N`；关掉或装不上时打 `未生效｜原因=…`，不再静默。
- 状态可用性：宿主有 `webServer` 时额外挂 `GET /api/flash-presets/core`；没注入就不挂，headless 也能加载。
- 关闭方式的优先级写进 README：`DSH_FLASH_PRESETS_CONCURRENCY=0` ＞ 该行 `config.toolConcurrency.enabled=false` ＞ 默认开启。

**守卫。** 新增 `scripts/verify-core.mjs`（已进 `npm run verify`，校验项 134 → 145），用假 ctx 断言四件事：独立行只 inject tools/agents、装上即有带版本的 `生效` 行且 `witness=glob=true grep=true`、关掉时打 `未启用`、工具缺失时打 `未生效`。CI 另加一条「组合配置里必须出现 `flash-presets-core` 行」的断言。

**没变的。** 预设规则文本、压缩阈值、裁剪参数、交付门默认值都没动；A 只影响调度与墙钟，不影响请求数、token 与正确率。


### 批次：2026-11-09（机制：交付门、诊断与实测订正）

> 本批原以「不升版号」记在 `main` 上，随 0.3.1 一并发布。这一批换的是「机制」，不是规则文本。

#### 新增：交付门 delivery-gate（默认关闭）

`lib/delivery-gate.js`，以 `dsh-flash-presets/delivery-gate` 单独成行挂在 profile 上（见 `cordis.patch.yml` 末段）。

- 工作区里存在 `verify.sh` 时，**回合收尾自动跑一次**；通过就放行，不通过就把退出码与输出尾部 steer 回会话，
  同一会话最多回灌 `maxRounds` 次（默认 2）。超时按失败处理。
- 为什么做成机制：2026-11-08 的三臂实测（P15654，19 组官方数据本地判分）里，三份实现都在结束语里如实写了
  「17–19 超时」「未覆盖」，然后照常交付 —— 说明「要求写清楚」这一层已经到位，缺的是「不达标就不许结束」。
- 实测（P15654，19 组官方数据）：门触发了两次回灌，模型确实收到失败清单，但完成度没有提高（15/19，与不加门相同），
  成本高约 35%。原因是失败点在算法（每询问 O(L) 超时），不是纪律 —— 门禁必要但不充分，细节见 `docs/实测证据.md`。
- 默认 `enabled: false`：它会在用户会话里执行工作区脚本，属于要用户显式打开的开关；关掉也可用环境变量
  `DSH_DELIVERY_GATE=0`。
- 依赖声明：`peerDependencies` 增加 `@deepseek-ai/dsh-tools` 与 `zod`（与 `@deepseek-ai/dsh-llm` 同口径），
  否则以 link 方式挂载时模块解析不到 dsh 自带的副本。

#### 变更：doctor 新增第 9 项检查

`scripts/doctor.mjs` 现在会**静态比对** profile 里每个 `@deepseek-ai/*` 包声明的精确版本要求与本机 dsh 版本，
对不上的直接判红并给出修法。原因是 dsh 挂载时会把版本不符的插件行**静默跳过**，只在 stderr 说一句
`disabling profile plugin row …`：用户看到的是「工具少了」，而不是「装错了」。

实测背景：headless profile 里的 `@deepseek-ai/dsh-tool-fs-search@0.2.1-rc.5` 就是这样丢了 `glob` / `grep`，
几十次 bench 跑批都没发现（32 条历史结果全部带这个偏差）。

#### 脚本：runDshCapture

`scripts/lib/run-dsh.mjs` 增加 `runDshCapture()`（`spawnSync`，同时拿 stdout/stderr），供需要读 stderr 的检查使用；
`execFileSync` 只回 stdout，而上面的告警只写在 stderr 上。

#### 否决：v4 候选规则「契约先行」与「长文阅读」（测过，不加）

Windows 基准（660 次作答）里 polyglot 题族只有 30% 通过、105 次失败里 63 次是「被测代码异常/断言失败」，
据此起草了「先写 3–8 行公开契约（签名 / 返回类型 / 异常类型 / 错误消息原文 / 输出格式）再动手」这条候选规则，
并用三个本地仪器做了 A/B（题面取自 exercism/python main，判分用题目自带测试，两臂只差一段 persona 文本）：

| 仪器 | v3 | v3 + 契约规则 |
|---|---|---|
| 给题面（7 题） | 5/7 | 未测 |
| 只给题名（Exercism 题族） | 13/17 | 8/10 |
| 自建一致性微基准（6 个精确规格 + 隐藏测试） | 12/12 | 12/12（token 27.6k vs 27.6k） |

微基准两臂全过，说明规格写清楚时模型本来就照做 —— 规则的前提不成立；另一条仪器上两臂差 1 题，在噪声内。
副产物：加规则会让同题多花 token（109k → 151k）。**这条规则不进 v4**，详细数据见 `docs/实测证据.md`。

长文侧同日也测了两条（引用证据逐词比选项 / 整篇顺读不信关键词），仪器是 LongBench-v2 short 的 8 道题：

| 臂 | 通过 | token/次 |
|---|---|---|
| v3 基线 | 4/15（27%） | 95.8k |
| v4e 证据表 | 4/14（29%） | 92.4k |
| v4w 整篇顺读 | 4/14（29%） | 98.9k |

三臂在 7/8 题上给出完全相同的字母、每题重复内也稳定，抽查失败项的终答都能引原文句子支撑自己选的选项 —— 长文偏差不是「没读完」，读法与引用纪律都改不动。**两条长文规则同样不进 v4**。顺带一条读数提醒：基准里「长任务注意力 88.4%」是 needle 100% + chain 94.4% + lb2 73.6% 的混合，合成检索与 LongBench 不要混算。

#### 更正：压缩阈值是安全网，不是降本手段（注释与一处旧读数）

按 `thresholdTokens = min(window × thresholdRatio, pressureBudget)`（窗口 1,000,000），本预设 0.25 = 250k 才压缩。实测（2026-11-09）：**109 个运行的上下文峰值中位 20k、p90 34k、最大 126k，250k 从未触发**；把阈值压到 0.04（40k）在 O08 上跑，峰值 39.6k，照样一次没压缩 —— 因为 `tool-result-pruner` 已经把每次工具输出压到约 5.2k 字符。

同时更正一处口径：v4-bench 里「10/32 运行超 250k token」是**累计 token**（每次请求求和，含 cache 读），不是上下文峰值。

因此 `presets/*.patch.yml` 里那段注释改写为可核对的表述（原句「长会话里大量步数停在 300k 以上」在 109 次测量里没有出现过）。顺手测了真正起作用的旋钮（O01，n=4）：pruner 8192 → 2048 每次 token 中位 297k → 228k，但 office 床 Q 无分辨力，暂不下发布结论。
补测长文（LongBench lb2 8 题，n=1）走势相反：2048 反而从 66.9k 涨到 83.9k（截断后反复重读），准确率不变（两臂同 2/8）—— **pruner 也不是免费旋钮，保留 8192**。

另外更正一条判断：office 床「Q 没有分辨力」是错的 —— **同一题的交付物在四臂之间逐字节相同**（唯一差异是 CRLF），所以 Q 必然相同。这批题因此只能当成本基准。顺带得到一个读数：产出相同而 token 相差 **1.1–8.7 倍**（O08：568k / 939k / 1145k / 4918k），说明单题成本对比没有意义，成本结论必须跨题、够 n。


### 批次：2026-11-08（CI 与随包文档对账）

> 本批原以「不升版号」记在 `main` 上，随 0.3.1 一并发布。这批是 CI、脚本细节与随包文档的修正。

**只改 CI、脚本细节与随包文档：预设 id、规则文本、别名表、模型行为一律不动。**

这一批是 0.3.0 的「对账」—— 把第六轮审计里那些「本地过、CI 不过」和「文档写的不是事实」的条目一次清掉。

#### CI 收口（以前 CI 绿，不等于仓库闸门绿）

- `verify` job 现在直接跑 `npm run verify`（当时 10 个检查的唯一入口，这条链现在已经加到 12 个）。此前 CI 是逐项手抄，**漏了 `sync-lib --check`、`guard-bench-leak`、`verify-versions`、`render-bench-table --check` 四个** —— 也就是「`lib/` 忘了从 `plugins/plan-mode-ui/lib/` 同步」「版本号漂移」「基准表漂移」这几类问题在 CI 里完全看不见。
- 新增一步「发布面卫生与基准复核清单」：`verify-release-hygiene.mjs` + `bench-release-checklist.mjs`，这两个以前只挂在 `prepublishOnly` 上。
- 修掉一条**永远成立**的断言：卸载后检查的是 `preset-flash-lean-ptc-v2`，而安装器从 0.2.6 起就不写 v2 了；现在改查 `preset-flash-lean-ptc-v3`。
- 新增探针 `tools/probe/alias-vs-config.mjs`（也可 `npm run verify:alias`）：把别名表与**真实组合配置**对一遍 —— CI 里喂 `dsh --profile ci --dump-config` 的输出，断言别名指向的 id 真的在配置里、`flash-presets-alias` 行真的在。0.2.8 → 0.2.9 那次事故的形状（会话里的 id 解析到包内不存在的定义）从此有闸门。
- 仍然不能自动化的：真实「建会话 → 升级 → resume」需要能跑模型的 provider，CI 没有凭据，继续留在人工检查单（见《审计索引》第 7 节）。

#### 新 lint 规则：随包文档的陈述对账

`scripts/lint-presets.mjs` 增加「2.5 陈述对账」：把 lite 说成默认卡的说法直接判红；同一行里既有「待发 / 未发布」又出现**当前版本号**也判红（历史章节与变更日志本身不受影响）。

规则上线当场抓到一条：`docs/审计索引-0.2.9.md` 还写着「0.3.0 待发」，已改成三通道发齐。

#### 文档对账

- `README.en.md`：「today's lite」改成「today's `flash-lean-ptc-v3` (lean-v3)」；`-lite` 的区间由「0.2.7–0.2.8」改成「0.2.6–0.2.8」（`git ls-tree v0.2.6 presets/` 可复现）。
- `cordis.patch.yml` 与 `scripts/compose-bundle-patch.mjs` 的注释：「历史 id」由 3 个改成 **5 个**（`v3-lite / v1 / v2 / flash-lean-ptc / flash-lean`），与 `lib/preset-alias.js` 的别名表一致。
- `CHANGELOG` 里关于 `npm deprecate` 的旧叙述订正：标记早已补上（`npm view dsh-flash-presets@0.2.5 deprecated` 可复现），原文依赖的 Automation token 已随 npm 收紧 bypass-2FA 失效。
- `CONTRIBUTING.md`：删掉「本仓库是纯补丁层，没有运行时代码」这句错话 —— 仓库确实带运行时（`lib/`），且**真源在 `plugins/plan-mode-ui/lib/`**，改运行时只能改真源。
- `plugins/plan-mode-ui/NOTICE.md`：「64 项自测」改成「26 个测试文件」（`bash test/run.sh` 的实测输出）。
- `README` 的「更新与卸载」写清升级语义：用精确版本安装后 `dsh plugin update` **不会**自动升级，升级 = 再 `add` 一次新版本；并说明 pnpm 留下的 `minimumReleaseAgeExclude` 行是正常的。

#### 脚本小修

- `tune-runtime --check` 以前会被当成未知参数拒绝（而它自己的用法行就写着 `[--check]`），现在接受；与 `--apply` / `--revert` 同时给出时明确报错退出 2。
- `install.ps1` 退出时还原 `$env:DSH_HOME`（dot-source 或交互式调用不再污染调用者会话）。
- `publish.sh`：Release 附件**每次重打**（以前 `dist/` 里有同名 zip 就直接复用，容易传上旧内容）；删掉「临时放宽 tag 规则集 → `git tag -f`」的错误指引，与「已发布的 tag 永不移动」保持一致。
- `publish.ps1`：仓库描述文案由「v1/v2 预设」改成「v3 十三条 / v3 balance 三条」。

#### 兼容性

- 预设 id、规则文本、描述、别名表：**与 0.3.0 完全相同**。老会话、老配置不需要任何迁移。
- 装法完全不变：`add dsh-flash-presets@0.3.0`（或 tag `v0.3.0`）。这批修正只影响 CI 与随包文档，已经装好的东西不用动。

## 0.3.0（2026-11-07，发布）

**只改显示名与描述，不改任何 id、规则文本或模型行为。**

原计划号是 0.2.10；这一版带上了会改变安装器与诊断行为的内容（见本节后半），按语义化版本升到 0.3.0。

- `flash-lean-ptc-v3` 的描述改成「效率最高的版本，适合绝大多数日常工作。」—— 原来那句「id 一直是 `flash-lean-ptc-v3`，
  不再改名，旧会话可直接打开」是在向用户解释我们自己的内部约定，picker 里占一行还答非所问。
- `flash-lean-ptc-v3-balance` 的显示名从「精简·PTC balance」改成「精简·PTC v3 balance」（与 v3 同一族、一眼看出配对），
  描述去掉「id 固定为 `flash-lean-ptc-v3-balance`」那句。
- **改名为什么不影响兼容**：DSH 解析预设和会话记录用的是 `config.id`；`config.name` 只是 picker 里显示的文字。
  本包的别名层、`presets/legacy-preset-map.json`、会话文件全都只认 id，因此改名后 `--dump-config` 里两行的
  `config.id` 与 0.2.9 逐字节相同，`-lite` / v1 / v2 等旧 id 照旧解析到 `flash-lean-ptc-v3`。
- 兼容行（`-lite`，脚本安装升级时才会写）的描述不再照抄 v3 的新文案，改为说明它只用于打开旧 lite 会话。
- `package.json` 与 `marketplace/plugin.json` 的描述不再自称「轻量PTC-v3 lite」；两个安装器的完成文案同步改名
  （`scripts/check-ps1.mjs` 断言两侧逐字一致）。
- 文档：删掉 README 里那条「原 lean-v3 现改名为『轻量PTC-v3 lite』」的过期说明；`-lite` 的历史区间统一写成
  **0.2.6–0.2.8**（`v0.2.6` 这个 tag 的 `presets/` 里就已经是 lite，不是 0.2.7 才改的）。
- **修掉第六轮审计的 5 条**（U1-2 / U1-3 / U2-1 / U2-3 / U3-1）：
  - **U1-2**：`install.sh` / `install.ps1` 会把使用者照 README 自己加回的 `preset-flash-lean-ptc-v1` / `-v2` 行当「历史残留」删掉，
    还打印「已并入托管块」。现在认领只针对安装器真正写过的 id（v3 / balance / `-lite`），且要先比对结构
    （`name: '@deepseek-ai/dsh-agent-preset'` + `config.id` 与行 id 一致）；v1 / v2 这类自加行原样保留，并打印「已保留你自己加的预设行」。
    selftest 增用例（装一次后 v1 行仍在、v3 卡照常装上）。
  - **U1-3**：脚本安装形态下 doctor 与 audit-compat 都说「旧 id 由兼容层解析 ✓」，可脚本安装根本没有别名层。现在两者按安装形态分叉：
    `audit-compat` 加 `--no-alias` / `--alias-layer` 与自动探测（看 profile 的 `dsh.profile.bundles`，再退到 `lib/alias-plugin.js` 是否存在），
    没有别名层时把 aliased 记成 `unresolved` 并 exit 1；doctor 第 7、8 节在脚本形态下改成「本形态没有兼容层 → 打不开」并计入 problems。
    两处「跑 `retarget-session-presets.mjs`」的建议删掉（那个脚本不随包，而且与「本包不写会话」相反）。
  - **U2-1**：`publish.sh` 守卫 ③ 从「tag 是 HEAD 的祖先」改成「`HEAD == tag^{commit}`」，并加一条「tag 那次 CI 不能有 failure / cancelled」
    （只在装了 `gh` 时检查）。0.2.9 正是在 tag CI 红着、且 npm 包来自 tag 之后的提交的情况下发出去的。
  - **U2-3**：`check-preset-compat` 的「有定义」改成「随包发出去的定义」（读 `package.json` 的 `files` 白名单，不再认仓库里随手放的 yml），
    并断言组合包里有 `flash-presets-alias` 行、`exports["./alias"]` 存在、`lib/alias-plugin.js` 在；这道闸门同时进 `prepublishOnly`。
  - **U3-1**：别名自检不再借 `note()` 打「旧会话继续可用」（全新装、没有任何旧会话时也打，纯噪音），探测 id 固定挑 `rulesDiffer: false` 的那条。
- **发布**：GitHub tag `v0.3.0` + Release `v0.3.0`（附件 `dsh-flash-presets-v0.3.0.zip`，由 `git archive` 打出）——
  预设 id / 规则 / 模型行为与 0.2.9 一致，只有显示名、描述与安装器/诊断行为的修正。**npm 已于 2026-11-07 发布 0.3.0 并成为 `latest`**（`gitHead` = `5449ecb`，与 tag 一致；39 个文件 / 解包 613 629 B / shasum `c276c00d`）；tag 指向 `5449ecb`；发布后的文档订正（README 的 npm 时效说明、PUBLISHING 状态表、本节发布说明）留在 `main` 上，移动 tag 被仓库的 tag 规则集拒绝（`push --force` 报 repository rule violations），所以**发 npm 时从 tag 检出**，保证 npm / Release / tag 三者一致。
  发布前还需先 `npm login`：实测 `npm whoami` 返回 `E401`，`~/.npmrc` 里的 token 已失效（本机账号用 passkey / PIN，没有 TOTP）。
- 顺手修掉两处 0.2.9 遗留的事实错误（不发版也能修的那种已经在仓库里改）：`package.json` 的 `publishedVersion`
  仍是 0.2.8（现同步为 0.2.9）；0.2.9 的随包文档写着「npm 待发」，而它已于 2026-11-07 02:23 CST 发布到 npm。

## 0.2.9（2026-11-07，GitHub Release `v0.2.9` + npm）

**把预设 id 改回稳定值，并让「旧会话能不能打开」不再是运气。** 桌面端装上新版 0.2.8 后旧会话直接打不开 —— 根因是
0.2.7 把 13 条规则版的 id 从 `flash-lean-ptc-v3` 改名成 `flash-lean-ptc-v3-lite`。DSH 把 preset id 持久化在会话日志里，
改名之后那些会话在解析这一步就找不到预设。修法是**不动标识符**：id 保持 `flash-lean-ptc-v3`，只演进规则文本与描述，
0.2.9 起不再改名。本版**不改预设规则文本、不改模型行为**。

### 改动

- **lite 的 id 回到 `flash-lean-ptc-v3`**：`presets/flash-lean-ptc-v3.patch.yml` 里条目 id 与 `config.id` 都是
  `flash-lean-ptc-v3`，`name` 用「精简·PTC v3（lean-v3）」，`description` 注明 id 稳定、旧会话可直接打开。0.2.7–0.2.8
  那个 `-lite` 只是 v3 的一次改名，规则与 v3 完全相同，**不再做成卡片**，只作为历史 id 交给别名层解析。规则仍是 13 条，order 27。
- **发行包收窄成两张卡：lean-v3 + balance**。中间曾把 0.2.5 的 v1/v2 也做成随包发行的「兼容卡」，同一个 0.2.9 里又撤掉：
  发行包只负责「正式发布的 lean-v3」与「新增的 balance」，v1/v2/v3b/v3e 一律不随包发行。
- **所有发布过的历史 id 都能解析**（0.2.8 能打开的会话，0.2.9 必须还能打开）：`presets/legacy-preset-map.json` 的别名表是
  `flash-lean-ptc-v3-lite`（规则与 v3 逐字相同）、`flash-lean-ptc-v1`、`flash-lean-ptc-v2`、`flash-lean-ptc`、`flash-lean`
  共 5 条，全部指向 canonical `flash-lean-ptc-v3`。规则不同的那 4 条标 `rulesDiffer: true`，首次命中打印一条警告
  （打得开优先，规则变化必须可见；要原规则就在 profile 补丁里加自己的行）。`presets/compat-exceptions.json` 因此清空，
  只保留机制与 `$policy` 说明。
- **别名层独立成一行插件**：`lib/alias-plugin.js`（`inject: ['agentPresets']`）由 `cordis.patch.yml` 里的
  `id: flash-presets-alias` 载入。以前它挂在 `plan-mode-ui` 那一行上，而那一行 inject 了 `webServer`，桌面端（Electron）
  会停在 pending —— 「即便做了兼容层」仍然打不开。现在任何宿主都能加载，与计划模式是否可用无关。
- **启动自愈删除**：`lib/compat-heal.js` 已删除（`DSH_FLASH_PRESETS_HEAL` 不再有任何作用）。它改 header 却不失效 DSH 的
  会话投影缓存，实际基本无效；锁文件还不释放；名单里还挂着 `flash-lean-ptc-v1` / `-v2`，一旦被打开就是强制对齐。
  从此**本包没有任何代码写会话文件**。
- **脚本安装不再悄悄弄丢 `-lite` 会话**：`install.sh` / `install.ps1` 这条路没有别名层，所以 `merge-presets.mjs` 发现旧
  托管块/旧裸行里出现过 `flash-lean-ptc-v3-lite` 时，会额外保留一行兼容行（规则同 v3、`order: 99`、名字标「勿选」）。
  全新安装不会多这一行；`--no-legacy-lite` 可显式关掉。
- **脚本安装与插件卡不再能叠成重复预设**：profile 的 `package.json` 里 `dsh.profile.bundles` 已含本包时，两个安装器直接
  `exit 4` 并给出二选一的做法，`--force` / `-Force` 才继续（以前只提示「都装不会报错」，实际预设会重复出现）。
- **兼容性闸门真正生效**：`scripts/check-preset-compat.mjs` 在没有 git tag 时 `exit 2`（以前静默通过）、冻结 id
  （`flash-lean-ptc-v3` / `-balance`）不许进例外表、例外必须是 `{ reason, fallback, since }` 且该 id 真的在历史里、
  别名条目必须是 `{ rulesDiffer: boolean }`。CI 新增这一步，`actions/checkout` 改成 `fetch-depth: 0` + `fetch-tags: true`。
- **`doctor` 不再误报**：历史 id 列表改成从 `legacy-preset-map.json` 读（以前写死三个，v1/v2 写进补丁也不报）；新增
  「脚本安装 + 插件卡叠加」判定与「组合包里有没有 `flash-presets-alias` 行」自检；结论按问题类型给不同修法；
  `DSH_JS_YAML` 优先；提示里的安装命令一律钉版本（不再给裸包名）。
- **`publish.sh` 加四条前置守卫**（fail-closed）：工作区必须干净、`package.json` 版本必须等于标签、标签必须在当前分支历史上、
  远端 `main` 不能有本地没有的提交。0.2.9 的标签一度打在不在 `main` 上的提交，这四条就是为此加的；`DRY_RUN=1` 只检查不推送。
- **CI 断言安装器不碰会话**：装一次 + 卸一次，`sessions/` 下文件的校验和必须完全不变（用 POSIX `cksum`；
  macOS runner 上没有 `md5sum`，BSD 的 `xargs` 也不认 `-r`）。
- **`verify-yaml` 的「安装目标」断言修正**：以前只要路径里带 `profiles/` 就要求补丁里含 v3 行，于是
  ①插件卡安装的 profile（行在包的 `cordis.patch.yml` 里，profile 补丁里只有使用者自加的行）与 ②任何自加行的
  profile 一律判失败 → `install.sh` 走回滚；连带 ③升级路径要写的 `-lite` 兼容行永远写不进去（T0-1 的死路）。
  现在只对「带托管块的补丁」硬断言 v3 + balance 两行、并检查同一预设不重复；自加行只提示不判失败。
- **`check-preset-compat` 的冻结 id 必须是源定义**：以前只看「仓库里某处出现过」，于是删掉
  `presets/flash-lean-ptc-v3-balance.patch.yml` 之后，陈旧合成产物里的那一行仍能让闸门放行。现在要求冻结 id
  出现在 `presets/*.patch.yml` 源文件里。
- **`selftest.sh` 增 8 项升级路径断言**（47 项）：只有自加行的补丁要过 `verify-yaml`、旧 `-lite` 补丁升级后必须是
  3 行且 `order: 99`、全新安装只能 2 行、插件卡已装时脚本必须 `exit 4` 而 `--force` 可叠加。
- **审计索引随包发布**：`docs/审计索引-0.2.9.md` 进 `files`（`npm pack` 实测 39 个文件）。
- **npm 发布准备**：`npm publish --dry-run` 通过（39 个文件；体积与 shasum 以该命令输出为准，文档不抄死，`prepublishOnly` 的
  `verify` + `selftest` 全跑），发布后需补 `node scripts/sync-published-version.mjs`（`publishedVersion` 0.2.8 → 0.2.9，
  它是 `lint-presets.mjs` 的「可引用已发布版本」白名单）。
- 校验与文档口径同步：`verify-presets` / `verify-yaml` / `verify-runtime` / `doctor` 的现役 id 表、`compose-bundle-patch`
  的注释、安装器默认预设、CI 的 id 断言都跟着改；版本号统一到 0.2.9（`package.json`、`package-lock.json`、
  `marketplace/plugin.json`、两个安装器的自检提示、两份 README）。

### 为什么是「全部映射」而不是「只映射规则相同的」

0.2.8 时期的口径是「规则相同才映射，规则不同就让它 not-found」。第五轮审计指出这本身就是一个回归：0.2.8 能打开的
v1/v2 会话，0.2.9 打不开了 —— 对用户来说「会话丢了」比「规则变了」严重得多，而且规则变化是可逆的（自己在补丁里加行），
会话打不开是不可逆的体验损失。所以：

1. **打得开优先**：所有历史 id 都进别名表，映射到 canonical。
2. **变化必须可见**：规则不同的别名标 `rulesDiffer: true`，首次命中打 `[preset-alias] 注意：… 的规则与 … 不同`。
3. **发行包只留两张卡**：正式发布的 `flash-lean-ptc-v3` 与新增的 `flash-lean-ptc-v3-balance`，其余历史 id 不占卡片
   （不进 picker，也不随包发行）。
4. **正式发布的 id 永不变更**：改 id 等于让旧会话打不开（0.2.7 踩过）。

### 安装流程会不会动会话

不会，而且现在有断言。`install.sh` / `install.ps1` 里没有任何 `sessions` / `retarget` / `migrate` 相关调用；包没有
`install` / `postinstall` 钩子（只有 `prepack` / `prepublishOnly`）；插件启动只把 `resolve/retain/acquireScope/readDocument`
`/mount/select` 换成「先按原 id 解析、失败才用 canonical 重试一次」的包装函数（纯内存），`mount` / `select` 还会先用
`service.definitions` 确认那个 id 到底有没有定义 —— 用户自己维护的同名预设不会被劫持。CI 里有一条 step 把装前装后的
`sessions/` 校验和逐字节比对。

### 测试

- `npm run verify` 退出码 0（输出 129 行 ✓、0 行 ✗）、`selftest.sh`（47 项）、`selftest-integration.sh`（17 项）、
  插件测试（26 个测试文件全过）全绿。行数与项数会随手加检查而变化，以脚本输出为准。
- 临时 `DSH_HOME` 里 `dsh web --port 0` 起一次宿主：日志出现 `[preset-alias] 已启用 5 个历史 preset id 的解析兜底`
  与 `（resolve/retain/acquireScope/readDocument/mount/select）`，两张卡都注册通过（没有 `agent-preset/invalid`），
  并且自检把 `flash-lean-ptc-v3-lite` 解析成了 `flash-lean-ptc-v3`。
- 安装后 `dsh --profile web --dump-config` 出现 `id: preset-flash-lean-ptc-v3` 与 `-balance` 两条；别名表 5 个 id 逐一
  解析到 `flash-lean-ptc-v3`。
- **A/B 复现**：把同一个桌面端会话文件分别对着 0.2.8 与 0.2.9 的 roster 跑 `scripts/audit-compat.mjs`，0.2.8 判为
  `orphan`（打不开），0.2.9 判为 `defined` / `aliased`（可解析）。本机全部 1007 个桌面端会话里，孤儿 id 一开始是 284 个
  （`flash-lean-ptc-v3` 281 + 私有 id `flash-lean-ptc-v3b` 3）。
- **本机最终口径**（包内两张卡 + profile 层自加的 `v2` / `v3b` / `v3e` 三行）：桌面端 1007 个会话 `defined` 505、
  `aliased` 0、`orphan` 0；WSL 1899 个会话 `defined` 449、`aliased` 363（`-lite` 340 + `flash-lean-ptc` 15 + `flash-lean` 8）、
  `orphan` 8（`code` / `win-control`，是更早的别的预设，未处理）。三个自加 id 只在本机 profile 补丁里，不随包发行。

## 0.2.8（2026-11-06，发布）

第三轮第三方审计（对象 `ad5ea0c` / `9c5117e`）的修正版。**npm 跳过 0.2.7 直接发 0.2.8**：0.2.7 有一个卸载回归，
装上它再用 `--uninstall` 会让 profile 起不来（见第一条）。本版**不改预设规则文本、不改模型行为**。
发布后按作者要求做了一次标签移动（`801d49a` → 第四轮审计的修正提交），GitHub 上的 `v0.2.8` 与 npm 上的 0.2.8
是同一份代码，Release 附件已同步重打；移动的做法与原因写在该 Release 的说明里。

### 修掉的

- **卸载把补丁写成空文件，profile 起不来（0.2.7 引入的回归）**：`--with-runtime` 装过之后 `--uninstall`，
  `tune-runtime --revert` 撤块时把末行 `[]` 一起带走，标准 profile（注释头 + `[]`）卸载后只剩注释，
  DSH 报 `... must be a top-level YAML array of loader patch entries`。两处一起改：①卸载顺序改成**先撤运行时块、
  再删托管块**（`install.sh` / `install.ps1`），②`--revert` 在剩余内容只剩注释/空行时补回 `[]`。
  实测三种形态（标准注释头 + `[]`、纯 `[]`、纯注释）卸载后 `dsh --dump-config` 全部退出 0，标准形态逐字节还原。
- **Windows `-Uninstall` 不撤运行时覆盖**：`install.ps1` 补 `Revert-Runtime`，卸载时先撤块再删托管块；
  `check-ps1` 增加静态断言（原来只比对文案，所以这条两轮都没抓到）。
- **`tune-runtime.mjs` 静默忽略不认识的参数**：`--apply -Profile web`（PowerShell 风格）会让它把
  `persistent-in-memory` 写到该 `DSH_HOME` 下**每一个** profile。现在不认识的参数直接退出 2；`install.ps1` 的提示改成 `--profile`。
- **`doctor`**：第 3 节只判定现役两个预设（历史 id 不再被说成「由组合包 dsh-flash-presets 提供」）；
  第 6 节在脚本安装的 profile 上不再让人 `add <裸包名>`（那会与托管块里的两行叠加成重复注册，也可能装到旧版），
  改成「先 `--uninstall`、再按 tag 装」；发现问题时退出码 1（新增 `--warn-only` 保留旧的只看输出用法）。
- **`install.sh --help` 末句被截断**：改成打印到 `set -euo` 之前，以后改头部注释不会再越界。
- **`loadAliasMap()` 真的跳过 `$` 开头的键**（`$comment` 一类元数据），`DSH_FLASH_PRESETS_ALIAS_EXTRA` 指向的文件同样处理 ——
  0.2.7 的变更日志写了这句，但代码里当时没有。
- **发布与版本检查**：`publish.sh` 删掉 `ALLOW_TAG_MOVE` 逃生阀（它没有约束力：脚本的 push 不带 `-f`，开了阀也推不上去），
  改成查不到远端标签就 fail-closed；`publish.ps1` 补上同样的闸；两个发布脚本的附件改成 `git archive "$TAG"`（原来打 `HEAD`）。
  `verify-versions` 新增「安装器 / marketplace / 两份 README 里写死的版本必须等于 `package.json`」。

### 测试

- `selftest.sh` 新增 `--with-runtime` → `--uninstall` 往返用例（标准补丁、`[]`、纯注释三种），断言卸载后文件能被
  js-yaml 解析成数组；装了 `dsh` 时再跑一次 `--dump-config`，要求退出 0。
- `selftest-integration.sh` 改用新参数名 `--with-runtime`，并断言 `doctor` 有 problems 时退出码非 0。
- CI 的 `pack-doctor` 去掉 `|| true`，改为断言「不崩 + 第 7 节出现兼容层说明」；`check-ps1` 增加「卸载里必须调
  `tune-runtime --revert`」「不得把 `-Profile` 传给 tune-runtime」两条静态断言。

### 文档

- README / EN：补上「常驻 PTC 运行时也是 profile 级、只能卸卡关闭」（原来只写了两项）；安装命令改成
  `dsh-flash-presets@0.2.8` 并保留 tag 形式；删掉重复的 npm 警告；`已知限制` 里那句自相矛盾的括号挪正。
- `版本与兼容性.md`：补丁层那句改为「两个预设行 + 一行计划模式组件」；「真机」改为「沿用 0.2.6，预设未变」。
- `marketplace/plugin.json`：英文描述把 lite / balance 说反了，改正；`install` 改成 npm 形式并钉版本，删掉会过时的 `note`。
- `plugins/plan-mode-ui/NOTICE.md`：补上游 MIT 声明。
- 本文件：同日迭代的 `0.2.14 … 0.2.7` 改名为 `0.2.6-iter14 … 0.2.6-iter7`（历史上同一天存在第二个「0.2.7」）；
  并订正 0.2.7 一节里 3 处与实际不符的说法。

### 第四轮全量审计（2026-11-06，并入同一版）

作者自审（1 P1 / 7 P2 / 13 P3）后合并修复，仍以 0.2.8 发布：`v0.2.8` 标签从 `801d49a` 移到本节所在提交，
Release 说明里记了这次移动，zip 附件也按新标签重新打包覆盖（文件名不变，sha256 变了）。

- **P1 · `lib/compat-heal.js` 的帧切分改成按 zstd 帧头逐块走**（等价上游 `scanZstdFrames`）。原来靠扫 magic 字节：
  压缩数据里出现同样的 4 个字节就会切错帧，改写后 DSH 读会话会报 `corrupt Zstandard session log: invalid frame magic`。
  校验也从「比切片字节」（用的是同一套偏移，切错了自己也跟着错，属于自证）改成**逐帧解压比文本** + 首帧必须是改写后的 header；
  末尾帧不完整就整份不动。拿 6 个真实会话实测：首帧改写成功、其余帧文本完全一致、二次运行 healed=0。
- **`lib/index.js` 写 `sessions.json` 原来没有锁**：与 `state.json` 共用一套跨进程锁（`withLock`），临时文件名带 pid。
- **`lib/tool-concurrency.js` 的 500ms 兜底扫描改成前 60 秒快扫、之后 5 秒一次**（新会话有 `agent/created` 事件即时补标，
  不必永久全量扫）；定时器句柄换成 `Set`，卸载时清空。
- **`doctor` 补 `--help`**（列出参数与退出码口径）；`merge-presets.mjs` 的错误提示不再推荐 0.2.6 就删掉的 `--legacy`。
- **README / EN 的「重复注册」说法按实测改写**：两条路径都装不会报错（`--dump-config` 仍退出 0），只是每个预设出现两张卡；
  `agent-preset/invalid` 是**预设定义解析失败**的错误码，不是重复注册。
- **Windows `-DshHome X -WithRuntime` 把运行时覆盖写进真实用户目录**（新 CI 用例一跑就抓到）：`-DshHome` 只是脚本参数，
  子进程 `tune-runtime` 读的是 `$env:DSH_HOME`，两者不同步时它会去改 `%USERPROFILE%\.dsh`。现在 `install.ps1` 解析完 `-DshHome`
  就同步到 `$env:DSH_HOME`，`check-ps1` 增加静态断言。
- **CI**：`verify.yml` 补 `concurrency`（同分支取消旧运行）；Windows 增加 `install.ps1 -WithRuntime` → `-Uninstall` 往返用例
  （此前 `-WithRuntime` 分支从未在 CI 跑过）；`npm-downloads-badge.yml` 的 node 从 20 改 24。
- **小项**：`scheduleCompatHeal()` 的守卫改成 `!== '1'`（原来只在 `=== '0'` 时返回，直接调用会绕过「默认关闭」）；
  `tune-runtime` 新增 `--no-backup`，两个安装器调用它时都传（原来每装一次多两个 `.bak-tune-*`），
  并在装卸结束时把这两类备份裁到最近 10 个；`--all-presets` 写进 `install.sh --help`；`package.json` 补 `author`；
  README 补 `DSH_PLAN_TODO_SYNC` / `DSH_PLAN_LAG_TURNS` 两个环境变量。

### 仍未做

- 需要改模型行为的：`tool-presentation` → `tool-executor-ptc`、规则 4 跨平台写法、两个预设的 description 中性化、
  并发标记与 runtime 覆盖收窄到本包预设、日志噪音与轮询间隔（进 0.3.0）。
- 锚点检查对 `docs/` 内部链接、重名标题、代码块里的 `#` 仍有盲区（现状实测没有失效链接）。
- 主基准出处两套口径（README 写 n=5 / 8 题，技术文档写 n=3 / 12 题）待作者确认哪一份对。
- 非标准结尾的补丁文件（末尾多空行、或缺末行换行）卸载后仍不保证逐字节还原；标准注释头 + `[]`、纯 `[]`、纯注释、CRLF 都能还原。

### 发布收尾（2026-11-06）

- npm 已发布 `0.2.8` 并成为 `latest`（`gitHead` = `336d996`，与 tag 一致；38 个文件 / 解包 554 878 B）；
  `package.json` 的 `publishedVersion` 同步为 0.2.8（该字段记录「已上 npm 的版本」，与本仓库当前版本区分）。
- **0.2.5 没有打 `deprecated` 标记**，这是作者的明确选择：账号 `tfa.mode = auth-and-writes`，废弃标记属于写操作，需要一次性验证码；
  而收益有限 —— `latest` 已是 0.2.8，`npm i dsh-flash-presets` 默认装到的就是修好的版本，只有显式钉 `@0.2.5` 的人受影响，
  且 README 与安装说明都指向 0.2.8。**订正（2026-11-07）**：这条标记后来确实补了 —— `npm deprecate` 已对 `0.2.2`–`0.2.5` 生效，文案是「0.2.5 在 DSH 0.2.2-rc.1 上无法新建会话，请用 0.3.0」（`npm view dsh-flash-presets@0.2.5 deprecated` 可复现）；原文说的 Automation token 已随 npm 收紧 bypass-2FA 一并失效，不要再依赖它。
- 顺带收紧了 `lint-presets` 的版本号检查：只判**代码块里**的安装命令（照抄会踩空的那种），正文里的历史叙述（「0.2.5 那版有回归」）不再误报 ——
  原来把 `publishedVersion` 同步成 0.2.8 之后，0.2.6 一节里那句历史说明就把 CI 判红了。负例已验证：代码块里写 `npm i dsh-flash-presets@0.2.5` 仍会被拦。

## 0.2.7（2026-11-06，发布）

第二轮第三方审计（19 条新发现 + 36 条复核）之后的一天内修正。这一版**不改预设规则文本、不改模型行为**，只改文档口径、安装器行为、包内容与 CI；因此不需要重测预设效果。

- **版本号**：0.2.6 一晚被 `git tag -f` 移过 5 次（702472b → a8f041b → efff2d8 → 2a337ad → ed68fc9 → 8f069d9），同一个「0.2.6」对应过 6 个提交。`v0.2.6` 自此冻结在 `8f069d9`，本版是干净的 0.2.7；`scripts/publish.sh` 增加硬规则：远端已有同名 tag 就拒绝执行。
- **安装器**（N1-3 / N2-2 / P2-11）
  - 完成提示重写：明确「已写入两行预设」「计划模式组件、旧 id 兼容层、`glob`/`grep` 并发只在插件管理器安装时才有」「两条路径二选一，切换前先 `--uninstall`」，删掉自相矛盾的「运行时调优已就位」与会装到坏 0.2.5 的 `add dsh-flash-presets` 建议。
  - `--with-plan-mode` 更名 `--with-runtime`（旧名保留为别名）：它只写 profile 级 `ptc-runtime: persistent-in-memory`，不装计划模式组件；帮助文本、注释、示例 profile 一并修正。
  - `--uninstall` 现在会一并撤掉 `--with-runtime` 写入的 `# >>> tune-runtime` 块（`tune-runtime.mjs` 新增 `--revert`），不再出现「卸完整个 profile 仍被改着」。
    > **订正（0.2.8）**：这条在 0.2.7 上只对 bash 成立（Windows 的 `-Uninstall` 到 0.2.8 才撤），而且顺序错了 —— 先删托管块再撤运行时块会把末行 `[]` 一起带走，`--with-runtime` 装过再卸载的 profile 起不来。0.2.8 修。
  - `tune-runtime.mjs` 尊重 `DSH_HOME` 的两行缩进修正。
- **doctor**（N2-1）：旧会话扫描器不随包发布，`--sessions` / `--all` 在插件安装形态下不再 `ERR_MODULE_NOT_FOUND`；改为只读说明「旧 id 由兼容层解析，会话无需迁移」，并删掉会改写会话的 `--apply` 建议。
- **alias 表**（N3-1）：`$comment` 从 `aliases` 移回顶层，计数类输出不再多 1。
  > **订正（0.2.8）**：「`loadAliasMap()` 跳过 `$` 开头的键」这句当时写错了 —— 代码里没有这段逻辑（只把 `$comment` 挪出了 `aliases`），0.2.8 才补上。
- **peer 范围**（N3-2）：`@deepseek-ai/dsh-llm` 改为 `>=0.2.1-rc.5 <0.2.3-0 || >=0.2.2-0 <0.2.3-0`——原来那条在 npm/pnpm 的严格 semver 下不含 0.2.2-rc.1（DSH 自己的 `engines` 判断用 includePrerelease，不受影响）。
- **NOTICE**（N3-3）：版权行照抄上游（`Copyright (c) 2026 DeepSeek`），附上游 MIT 全文，并加本包版权行。
- **文档口径**（P1-7 / N2-3 / N2-4 / N2-5 / N2-8 / N2-9 / N3-4 / N3-5 / P2-5 / P2-6 / P2-8）
  - README 顶部不再声称「不动共享工具注册表」：如实写出对整个 profile 生效的两项与关闭开关（`DSH_FLASH_PRESETS_CONCURRENCY=0`、`DSH_FLASH_PRESETS_ALIAS=0`）。
  - 「12 个历史 id」→「5 个本包发布过的历史 id」并给出名字；`DSH_FLASH_PRESETS_ALIAS_EXTRA` 作为个人映射入口。
  - 失效锚点（`#已知偏差` / `#known-deviations`）与悬空的 P15654 引用修掉；`verify-presets` 现在检查 `#` 锚点并覆盖 `README.en.md`。
  - 计划模式「full 贵约 26%」改为按中位数算的 17%（40.2 k vs 34.3 k，196 s vs 147 s）；规则数实验写成「最多四臂」。
  - `docs/版本与兼容性.md` 重写：删掉「一张卡三个组件 / 兼容别名 / 三条 insert / `@0.2.6` / 回退装 0.2.5」整节，headless 与 acp 的结论分开写，体积与文件数改成现查命令。
  - `marketplace/plugin.json` 落后两版：描述、兼容区间、安装命令按 0.2.7 重写。
- **CI**（P1-11 / N3-7）：`bundle-install` 加 `0.2.1-rc.5` 与 `0.2.2-rc.1` 两档矩阵，断言改为精确 id 比对（原来 `grep flash-lean-ptc-v3` 是子串匹配，等于什么都没断言），步骤名同步；新增 `pack-doctor` job：`npm pack` → 解包 → 在解出来的 38 个文件里跑 `doctor --all` / `tune-runtime` / `verify-presets`，并断言写会话的维护脚本没有随包发布。

- **`install.sh --help` 把正文打了出来**：头部注释改短后 `sed -n '2,19p'` 会把 `set -euo pipefail` 一起打印，改为 `2,16p`。
  > **订正（0.2.8）**：这一处是 0.2.7 首发之后补的。`v0.2.7` 实际移动过两次，真实路径是 `f414cad`（20:56）→ `ad5ea0c`（21:03）→ `9c5117e`（21:13），两次都在 CI 全绿之后才移（间隔 7 分钟和 10 分钟，不是「约半小时」；原文里的 `deb3228` 从未挂过这个 tag）。`v0.2.7` 最终冻结在 `9c5117e`，npm 跳过了这一版。原文提到的 `ALLOW_TAG_MOVE=1` 逃生阀已在 0.2.8 删除：它其实没有约束力（脚本的 push 不带 `-f`），真正能拦住移动 tag 的是 GitHub 的 tag 规则集。
- **发布模拟发现的两处误报**（`npm pack` → 全新 profile 安装 → 跑用户侧脚本时才暴露）：`doctor` 用 `id: flash-lean-ptc-v3\b` 匹配，`\b` 会在 `-v3-lite` 前成立，于是把三个 id 算成一个、并把历史 id 误报成「出现在合成配置里」；`verify-presets` 在装出来的包里断言 `scripts/publish.sh` 存在，而发布脚本本来就不随包发布。前者改成精确整行匹配，后者只在仓库里检查。
- **仍未做**（需要改模型行为，另行排期）：`tool-presentation` → `tool-executor-ptc`（`dsh-tool-executor-ptc` 在 0.2.1 系列里不存在，换它等于放弃 0.2.1 下限）、规则 4 跨平台、两个预设的 description 中性化、并发标记只作用于本包预设（目前对整个 profile 生效，已在文档如实说明）、日志噪音与轮询间隔。
## 0.2.6（2026-11-06，发布）

- **发布前修正：DSH 0.2.2-rc.1 下两张「Agent 预设」卡片显示「加载失败」**（本机实机复现并修复）
  - 现象：GUI「设置 → Agent 预设」里 `轻量PTC-v3 lite` 与 `轻量PTC-v3 balance` 都带红标「加载失败」；`agentPresets/list` 的 `broken` 为 `tool-subagent-list-agents (@deepseek-ai/dsh-tool-subagent-control/list-agents): never started`，新建会话用不了这两个预设。
