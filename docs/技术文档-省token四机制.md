# 省 Token 的四套机制（含上下文管理）· 详细说明

> 本文介绍 `v3.5`（`presets/flash-lean-ptc-v3-5.patch.yml`）、`v3.5 balance`（`presets/flash-lean-ptc-v3-5-balance.patch.yml`）与配套运行时（`lib/bundle.js`）。
> 四个机制分别作用在**四个不同的时刻**，配合前缀缓存稳定器构成完整的上下文与成本管理。

---

## 总览：四个机制各管一段

| # | 机制 | 作用时刻 | 实现位置 | 可逆 | 每次会话都省 |
|---|---|---|---|---|---|
| 1 | 轮次压缩 | 上下文**存量**逼近上限时 | `compaction-basic` + `lib/compaction-config.js` | 否（摘要不可还原） | 超长会话兜底 |
| 2 | 工具输出裁剪 | 工具结果**进上下文**时 | `tool-result-pruner`（`8192 / 4096 / 1024`） | 否（中段丢弃） | 是，逐条生效 |
| 3 | 关插件与输入瘦身 | **系统提示与工具面组装**时 | 6 条 `disabled: true` + 技能描述截断 | 是（改配置即恢复） | 是，固定收益 |
| 4 | 行为纪律（含 PTC） | 模型**每一步决策**时 | `persona` 规则 6 / 7 / 8 / 9 | 不适用 | 取决于模型配合 |
| + | 前缀缓存稳定化 | **system / tools 装配**时 | `lib/prompt-cache.js` | 是（开关可控） | 是，保护高命中缓存 |

一句话概括四者的分工：**3 减固定开销，2 减单次输入，1 管存量安全网，4 减未来发生量，前缀稳定器保住 KV Cache 命中率。**

---

## 机制 1 · 轮次压缩：三档可控的安全网

### 两张预设的压缩配置

两个预设的 `compaction-basic` 均使用 `!!js` 动态表达式按「环境变量 > 面板设置（`$DSH_HOME/flash-presets/settings.json`）> `flash-presets.config.compaction` > 顶层手写 `compaction-basic` > 各卡默认值」解析（由 `lib/compaction-config.js` 定义规范口径并通过 `verify-yaml.mjs` 双向校验），`v3.5` 默认 0.25，`v3.5 balance` 默认 0.35（1M 窗口 ≈ 350k）。手动配置优先。

| 档位（`mode` / `DSH_FLASH_PRESETS_COMPACTION`） | `auto` | `thresholdRatio` | 原文模式下的 `retainTokens` | 适用场景 |
|---|---:|---:|---:|---|
| **`eager`（v3.5 默认）** | `true` | **`0.25`**（1M 窗口约 250k） | `20000` | 默认口径：常规任务零触发、重任务尽早压低上下文峰值 |
| `late` | `true` | `0.9`（受窗口与 `headroomTokens` 封顶） | `20000` | 超长开发会话：避免过早摘要打断缓存，同时保留 `maxOverflowRetries` 溢出救援 |
| v3.5 balance 未指定档位 | `true` | `0.35`（1M 窗口约 350k） | `20000` | 弱约束均衡档的默认阈值，显式选择 `eager` 后改用 0.25 |
| `off` | `false` | 各卡阈值 | `20000` | 仅保留手动 `/compact`，关闭自动压缩与溢出救援 |

支持通过 `DSH_FLASH_PRESETS_COMPACTION_RATIO`（`(0, 1]`）、`DSH_FLASH_PRESETS_COMPACTION_RETAIN`（`>= 0`）、profile 中 `flash-presets.config.compaction` 或顶层 `- id: compaction-basic` 手动覆盖（升级不丢失）。

### 触发公式

`dsh-compaction-basic` 的判定逻辑：

```text
thresholdTokens = floor(min(contextWindow × thresholdRatio, pressureBudgetTokens))
retainTokens    = config.retainTokens ?? floor(messageBudgetTokens × retainRatio)
if (retainTokens >= thresholdTokens) throw 配置错误
```

- DSH `0.4.0-rc.2` 默认保留最近 20,000 token 的原文。从 `0.4.1`（含 `0.4.1-alpha.1`）起，支持摘录的宿主默认使用 `compact_quote`，摘录上限为 5,000 token。手动设置 `retainTokens` 会启用原文保留。显式指定的 `retainTail` 和 `quoteTokens` 优先。宿主版本未知或缺少摘录字段时，沿用原文策略。纯 YAML 安装切换宿主版本后请重新运行安装脚本。
- 重试由宿主管理。DSH `0.3.0-rc.4` 默认重试一次，`0.4.0-alpha.1` 会拒绝旧字段 `compactionRetries`。
- **为什么 v3.5 默认保持 `0.25` 并提供 `late (0.9)` 档及手动覆写保留**：
  - 在 109 次常规基准运行中，上下文峰值中位 20k、最大 126.5k（见 [实测证据](实测证据.md)），默认 `0.25`（250k）在普通任务中几乎不触发，同时能在普通重任务中守住上下文预算上限；
  - 对于超长开发会话（2,000+ 步），若希望避免在 250k 摘要清零前缀缓存，可在 profile 中切为 `late (0.9)`、自定义 `thresholdRatio`，或直接保留顶层 `compaction-basic` 手动配置，升级不再覆盖。

### 代价与误伤

- 摘要本身消耗一次未命中模型调用，且压缩后前缀缓存重建；
- 被摘要掉的精确信息（端口、哈希、路径、判据数字）不可恢复，需要时得重新查询。

---

## 机制 2 · 工具输出裁剪：只留头尾

### 配置

```yaml
- id: tool-result-pruner
  name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
  config:
    thresholdChars: 8192      # 单条结果超过 8 KB 才裁
    headChars: 4096           # 保留前 4096 字符
    tailChars: 1024           # 保留后 1024 字符
```

### 机制与边界

单条工具结果超过阈值时，中段被替换为固定标记 `[... tool result middle pruned ...]`，最终长度约 5.1 KB（受硬约束 `headChars + 标记长度 + tailChars <= thresholdChars`）。

- **头 4096** 通常覆盖结构（表头、文件列表、前置上下文）；**尾 1024** 通常覆盖结论（报错堆栈末尾、测试汇总、退出码）；**中段**多为重复日志。
- **与机制 1 的区别**：裁剪在每条结果进入上下文时逐条截断（无额外模型调用）；压缩在总存量超阈值时对整段历史做摘要。
- **误伤对策**：若 `grep` 命中过长或关键报错恰在输出中段，裁剪会静默截断；配合规则 6 用管道限制输出（如 `| head -40`）或重定向到临时文件后再定点读取。

---

## 机制 3 · 关插件与输入瘦身：固定零成本折扣

### 预设内停用的 6 个插件

| 插件 id | 提供的能力 | 关掉的影响 |
|---|---|---|
| `tool-subagent-codex` | `subagent_codex` | 不再暴露 Codex 子代理工具 |
| `tool-subagent-claude-code` | `subagent_claude_code` | 不再暴露 Claude Code 子代理工具 |
| `workflow-ptc` | 工作流引擎（PTC 版） | 不再暴露 workflow 工具组 |
| `tool-workflow` | `tool_workflow*` | 不再暴露工作流编排工具 |
| `tool-ralph` | `ralph` 循环执行工具 | 不再暴露批量循环执行工具 |
| `tool-plugin-manager` | 会话内插件管理工具 | 需通过命令行/设置页管理插件 |

此外，组合包在 profile 级将 `tool-skill.catalogDescriptionMaxLength` 压至 `60`，并停用 `session-log-deepseek` 与 `plugin-package-inventory-deepseek` 两个附加体上报行（不消耗模型 token，但显著减小每请求 HTTP 体积）。`disabled: true` 使对应工具 schema 与附带 system 纪律完全不进入系统提示，属于恒定、可逆的固定收益。

---

## 机制 4 · 行为纪律：控制「往上下文里写什么」

前三个机制管「已有开销」，规则 6–9 管「减少未来产生量」：

- **规则 6 · Output budget**：合并独立调用，长输出走管道或文件，不打印本可 `grep` 的内容。
- **规则 7 · 程序化工具调用（PTC）**：同一步中的 3 个以上独立文件或编程调用合并到一次 `run_code`。中间结果留在程序内存中，只有打印输出才进入上下文。单独暴露的工具直接调用。
- **规则 8 · Context discipline**：只读新增内容，派生数据用脚本重建，工作笔记保持短而事实化（`NOTES <= 60` 行）。
- **规则 9 · 增量写作**：文件先建骨架再用 `edit` 增量修改，不重复输出未改动内容。
- **静态侧配合**：`agent-instructions.maxBytes: 65536` 防止 `AGENTS.md` 无限膨胀；`v3.5` 配备 13 条强纪律 `persona.suffix` 规则，`v3.5 balance` 精简为 4 条底线规则（保留验证底线、受阻换路、工具与上下文卫生、范围与密钥安全）。

---

## 补充 · 前缀缓存稳定化（`lib/prompt-cache.js`）

Prompt caching 采用严格前缀匹配（顺序：`tools -> system -> messages`）。进入或退出计划模式时，如果 `system` 或工具目录前段发生哪怕 1 字节变化，整段长会话 `messages` 缓存都会失效。

`lib/prompt-cache.js` 在运行期自动完成三件事（可通过 `flash-presets.config.promptCache.enabled: false` 或 `DSH_FLASH_PRESETS_PROMPT_CACHE=0` 关闭）：
1. 将 DSH 原生 `plan:policy`（order 500）与 0.4 动态 `plan:status`（order 501）从 `assembly.sections` 迁出到追加式 `assembly.contexts`（分别为 order 900/901，`required: true`，状态切换时以 `<system-reminder>` 追加至消息尾；无 `contexts` 宿主自动置尾）；
2. 将 `plan-mode:protocol` 置于所有稳定段之后，并采用恒定版 `TODO_SYNC` / `ASSESS_PROTOCOL`（todo 滞后提醒改走 `agent/pre-step` 追加投递）；
3. 对 DSH 0.4 分段式 `tools:sdk` 将按需注册的 `exit_plan_mode` 剥离为独立尾部节 `tools:sdk:tail`（排在 9000–10211 与 `plan-mode:protocol` 之后，实现 OFF→ON 100% 保留整个 OFF `system` 前缀、ON→EXIT 0 字节变动）；0.2/0.3 接口式 `tools:sdk` 仍将其排至 `ToolArgsMap` / `ToolOutputMap` 末尾。

---

## 串起整条流水线

```text
静态侧    关 6 个冗余插件 + skill 描述截断 + AGENTS.md <= 64 KB + 前缀缓存稳定化
   ↓
输入侧    工具结果进上下文前过 pruner（>8 KB 留头 4096 / 尾 1024）
   ↓      （规则 6/7 减少调用步数并把中间结果留在 run_code 内存里）
存量侧    上下文超阈值时按三档策略触发 compaction（默认 eager 0.25 / 保留 2 万 token，优先保留用户手动配置）
   ↓
隔离侧    subagent / subagent_fork 使用独立上下文，主会话仅接收结论
```

---

## 实测与自检命令

DSH-Bench 110×6 四臂对照中，历史预设 `lean-v3` 在正确率无明显下降的前提下实现总 token −34.9%、费用 −21.2%、净耗时 −19.7%（Windows 组，历史数据见 [研究与实验归档](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md)，`v3.5` 长上下文与自主开发配对试验见 [lean-v3.5.md](lean-v3.5.md)，早期小样本记录见 [实测证据](实测证据.md)）。本地核对生效配置：

```bash
# 1. 查看预设里的裁剪、压缩与禁用项
grep -nE 'thresholdRatio|retainTokens|thresholdChars|headChars|tailChars|disabled: true' presets/flash-lean-ptc-v3-5.patch.yml presets/flash-lean-ptc-v3-5-balance.patch.yml

# 2. 查看 profile 合成后的实际生效配置
dsh --profile web --dump-config | grep -A6 'compaction-basic'

# 3. 体检安装状态、包内完整性与压缩生效档位
node scripts/doctor.mjs --profile web --dump

# 4. 跑全量校验（17 项闸门 + 自测）
npm run verify && bash scripts/selftest.sh
```
