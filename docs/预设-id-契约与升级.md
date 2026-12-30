# 预设 id 是持久化契约：升级策略与排障手册

> 这份文档回答一个问题：**为什么改一个 preset 的名字/id 会把用户的旧会话“弄丢”，以及正确的升级姿势是什么。**
> 结论来自 DSH 0.2.2-rc.1 的实际实现（`/usr/lib/node_modules/@deepseek-ai/dsh/`），不是推测。

**自 0.4.3 正式版起**，GUI 现役卡定名为 **lean v3.5**（`flash-lean-ptc-v3-5`，原 `v3` 效率轨升级自适应混合 + R2b）与 **v3.5 balance**（`flash-lean-ptc-v3-5-balance`，原 `v3.7` 更名），并将 9 个旧/退役 ID 按双轨迁入运行时别名：效率轨（`v3`、`v3-lite`、`v1`、`v2`、`flash-lean-ptc`、`flash-lean`）映射至 `v3.5`，均衡轨（`v3.7`、`v3-balance`、`v3.6`）映射至 `v3.5 balance`（缺少混合注册表时使用宿主原生 PTC，目标不可用时回落 `v3.5`），原有会话均可无感继续使用。0.4.2 及以前的包没有 `v3.5` / `v3.5 balance`；若要降级到 0.4.2，请先在新版切换仍使用新 ID 的会话与默认选择。参见[自适应混合工具说明](lean-v3.7-hybrid.md)。

## 1. DSH 到底怎么判定“这条会话用哪个预设”

preset id 在两处被持久化：

1. 会话日志首帧：`header.agentPreset`（创建时写入）；
2. 事件流：每条 `agent-preset/selected`（用户在 UI 里切过预设时追加）。

运行时读的是**投影**，规则极其简单（`dsh-agent-preset-registry/lib/index.js:47-58`）：

```js
const agentPresetProjectionDefinition = {
  key: 'agentPreset',
  init: (header) => header.agentPreset ?? null,      // 初值来自 header
  apply: (state, event) => event.type === 'agent-preset/selected' ? event.data.agentPreset : state,
};
```

也就是 **有效 preset = 日志里最后一条 `agent-preset/selected` 的值，一条都没有才是 header**。

打开/继续会话时（`dsh-api-session-controller`）：`resumeObserved()` → `composeAgent(presetForObservation(...))` → `agentPresets.resolve(id)` → 找不到就 `throw new RemoteError('agent-preset/not-found')`。**没有任何兜底**。

唯一的宽容点只有一处：`restoreBlank()`（`dsh-client-ui-workspace/lib/client.js:1454-1471`）在**重开空白会话**时遇到 `agent-preset/not-found` 会退回 Host 默认预设。已经聊过的会话不走这条路径。

## 2. 上游为什么“没法”平滑改名

| 你可能期待的机制 | 上游现状 |
|---|---|
| definition 上写 `aliases` / `aliasOf` | 不存在。definition 只有 `id / name / description / order / plugins` |
| 从 picker 里隐藏旧卡 | 做不到。picker 只过滤 `broken`（`dsh-client-ui-agent-preset/lib/client.js:1753`），而 `broken` 的定义是“这份定义挂载失败”，用它隐藏会连解析一起废掉 |
| 缺 id 时退回默认预设 | 仅 `restoreBlank` 一处；`resolve`/`retain` 一律抛错 |
| 官方提供会话 id 迁移工具 | 没有。只有格式代际迁移（v0→v4，`sessionFormatCatalog`），不含 preset id |

所以上游的隐含契约是：**preset id 一旦写进用户数据，就必须永久可解析**。这也解释了内置预设的行为——`standard` / `ptc` / `minimal` / `cordis` 这几个 id 多年不变，变的只是内容。

## 3. 我们踩过的三个坑（都在这条契约上）

| 版本 | 动作 | 后果 |
|---|---|---|
| 0.2.6 | 删掉 `flash-lean-ptc-v3` 等旧 id；`migrate-legacy-preset-ids.mjs` 用 `zstdDecompressSync` 整文件重写 | 多帧 zstd 只解出首帧 → 事件帧全丢；WSL 194 / Windows 273 个会话被截断 |
| 0.2.8 | 启动时“自愈”改写 header | 只改 header 不改 `agent-preset/selected`，而且没清投影缓存 → 一部分会话仍旧 not-found（看起来“修了但没生效”） |
| 0.2.9 | ①把 lite 的 id 从 `flash-lean-ptc-v3-lite` **改回** `flash-lean-ptc-v3` 并冻结；②把全部历史 id（含 `flash-lean-ptc-v1` / `-v2`）放进别名表，规则不同的标 `rulesDiffer` + 首次命中警告；③别名层拆成独立插件行 `flash-presets-alias`（只 inject `agentPresets`） | 修好前两行：281 个桌面端会话重新落进 roster；v1/v2 的会话可解析（按 v3 规则运行，首次命中会警告，原规则可在 profile 补丁里加回）。本机 1007 个桌面端会话：`defined` 505、`aliased` 0、`orphan` 0 |

另外两个隐藏前提，出事时会让局面更难判断：

- **首帧必须只有一行 header**，且**文件名里的代际必须等于 header 的 `version`**。否则 `readGenerationHeader()` 抛 `session generation filename identifies v4, but its header identifies v3`，整个 workspace 行激活失败 → GUI 里看起来“所有会话都没了”。
- **投影缓存按 `seq` 续算**（`storages/session_projcache/`）。改写比缓存更早的事件而保留缓存，旧值会被继续沿用。

## 4. 正确的升级姿势（本包 0.2.9 起真正执行）

1. **现役 id 稳定与退役必有归宿**：当前源码保留两张现役卡：`flash-lean-ptc-v3-5`（`lean v3.5`，13 条，`0.25 / 20k`，效率优先默认卡）与 `flash-lean-ptc-v3-5-balance`（`v3.5 balance`，原 `v3.7`，4 条，`0.35 / 20k`，长文均衡卡），两者均接入自适应混合工具与 R2b 纠错。退役的 `flash-lean-ptc-v3` 与更早 5 条历史 id 进入 `presets/legacy-preset-map.json` 映射至 `flash-lean-ptc-v3-5`；原 `flash-lean-ptc-v3-7`、`flash-lean-ptc-v3-balance` 与 `flash-lean-ptc-v3-6` 定向映射至 `flash-lean-ptc-v3-5-balance`（缺少混合注册表时使用宿主原生 PTC，目标不可用时回落 `v3.5`）。
1b. **规则不同的历史与退役 id 均映射，但不许无声地换规则、也不随包注册为 GUI 卡片**：规则不同的条目（含 `v3`、`v3-balance`、`v3-6` 与早期的 `v1` / `v2` / `-lite`）均标 `rulesDiffer: true`，首次命中打印一条 `info` 提示。自 0.4.4 起，`flash-lean-ptc-v3-7` 与新版 balance 规则也有差异，因此同样标 `rulesDiffer: true`。如需原规则可在自己的 profile 补丁里自建同名行，别名层绝不劫持自定义定义。
2. **分目标 alias 层兜底**（`lib/alias-plugin.js` + `lib/preset-alias.js` + `presets/legacy-preset-map.json`）：按条目解析 `target`（未填时取顶层 `canonical: flash-lean-ptc-v3-5`）与可选 `fallback`（当 `target` 缺失或因旧宿主不兼容报 `agent-preset/invalid` / `broken` 时自动回落）。只拦 not-found，纯内存，不写用户数据，不加 picker 卡片，卸载即还原。0.3.4 起并入 `id: flash-presets` 作为子插件启动，**只 inject `agentPresets`** —— 与计划模式是否可用无关。
3. **审计按 DSH 语义**（`npm run audit:sessions`）：有效 preset = header + 最后一条 selection；roster 取 `dsh --profile web --dump-config`。发现孤儿 id 就 `exit 1`。
4. **CI 闸门**（`npm run verify:compat`，已进 `npm run verify`，也是 `.github/workflows/verify.yml` 的一条 step）：历史 tag 里的每个 id 必须“仍定义 / 在 alias 表 / 登记例外”三选一；alias 表的 `canonical` 及每条别名的 `target` / `fallback` 都必须是真实定义过的现役 id 且无环路；现役 id（`flash-lean-ptc-v3-5` / `flash-lean-ptc-v3-5-balance`）不许进别名表或例外表；例外必须写全 `{ reason, fallback, since }` 且该 id 真的在历史 tag 里出现过。**没有 tag 时 exit 2**（无法判定，绝不假装通过）—— 所以 CI 的 checkout 是 `fetch-depth: 0` + `fetch-tags: true`。
5. **可选的一次性迁移**。正常升级无需改写会话。仓库中的 `npm run retarget:sessions` 默认只预览。用 `--dsh-home` 和 `--profile`（默认 `web`）指定离线配置，或用 `--dump` 提供该配置的导出文件。无法确认目标或原 ID 有同名自定义预设时跳过。指定统一目标 `--to` 写入还需 `--confirm-override`。
   - 写入和回滚前都要停掉所有共享此目录的 DSH。`--force` 仅确认停机。备份在 `backups/preset-retarget-*/`。
   - `--revert <备份目录> --force` 按会话复核 ID、世代和文件摘要。已续写、缺失、备份受损的会话保持原状并返回冲突。没有校验信息的旧清单无法自动回滚，请保留当前文件与备份供人工核对。

## 4.1 已知限制（复查时确认、暂不修）

1. **0.2.8 的坑（0.2.9 已修）：alias 层跟着 `plan-mode-ui` 这一行加载**，而那一行的 `inject` 里有 `webServer`。桌面端（Electron）不走 web profile，那一行很可能停在 pending、alias 根本没装上 —— 这就是「即便做了兼容层仍旧打不开」的直接原因。0.2.9 把 alias 拆成独立的一行 `flash-presets-alias`（`inject: ['agentPresets']`），web / 桌面端 / 无 web 的宿主都能加载；`node scripts/doctor.mjs` 的第 6 节会检查组合包里有没有这一行。
2. **alias 是运行时的、不是永久的**：会话日志里仍然写着旧 id。若以后彻底清理（`retarget:sessions`），日志才真正改成新 id；在那之前删掉 alias 表等于让这些会话再次打不开。
3. **注册表实例重建时包装会失效**（profile 热重载插件的场景）。进程重启会重新挂上；同一进程内重建不会。审计脚本随时可查（`orphan=0` 才健康）。
## 5. 升级后的自查流程

```bash
npm run audit:sessions                 # 本机 ~/.dsh
node scripts/audit-compat.mjs --dsh-home /mnt/c/Users/<you>/.dsh   # Windows 侧
```

报告会列出预设分布、会话头与实际预设不一致的条数，以及使用孤儿 ID 的会话样本。默认隐藏路径和标题。`orphan` 表示没有可用定义或别名，`unresolved` 表示尚不能确认解析结果。两项都为零且配置与会话文件可读时，审计才返回成功。

DSH `0.2` 没有内建 `chat`。从 `0.4.1-alpha.1` 开始，宿主会将没有显式定义的 `cordis` 解析为 `standard`，关闭 Flash 别名不会影响这项映射。`--dump` 只提供预设行，审计仍需读取对应宿主的 Web 清单。检查另一套安装的导出文件时，可将 `DSH_INSTALL_DIR` 设为该安装中 `@deepseek-ai/dsh` 所在目录的绝对路径。无法定位清单时，依赖宿主版本的判断会列为待确认。离线推断的预设不能作为迁移写入的依据。

## 6. 排查清单：会话“打不开/变空”时按顺序查

1. `node scripts/audit-compat.mjs` → 有孤儿 id？→ 加进 alias 表（不动数据）。
2. 日志里 `session generation filename identifies vN, but its header identifies vM`？→ 文件被外部改写坏了，需要按代际重写或从备份恢复。
3. 首帧不是一行 header（`first-frame-has-N-lines`）？→ 被不正确的迁移脚本写过，见 docs/CHANGELOG 0.2.6 事故记录。
4. 侧栏看不到但文件在？→ `~/.dsh/storages/workspace.json` 的 `global.archivedSessionIds`（归档 ≠ 丢失）。
5. 以上都正常 → 看 `~/.dsh/logs/`、`journalctl -u dsh-web`，以及 `agentPresets/list` 里该预设是否 `broken`（插件行引用了上游已移除的子路径就会这样）。
## 7. “看起来没对齐”怎么查：四层与 `audit-align`

`audit-compat` 回答的是“能不能打开”。它会因为 `none` 桶而误导——`none`（没有记录 preset）的会话绝大多数是**自动化/实验跑批**留下的（本机私有的试验目录与 `/tmp` 一类临时目录，不随包发布），它们的组合由调用方的 profile 决定，**不受 web profile 的 `selectedDefault` 支配**；改默认值只影响新建会话，不能用来“修”这些老会话。

“看起来没对齐”要按四层分开看（`npm run audit:align`，即 `scripts/audit-align.mjs`）：

| 层 | 判据 | 坏了会怎样 | 修法 |
|---|---|---|---|
| ① 存储 | 同一会话目录只认世代号最大的日志；`header.version` ⇄ 世代文件名 ⇄ `encodeSegment(id)`/`projectKey(cwd)` 路径 | 上游 `listArtifacts` 对**任一**目录抛错会中断整张列表 → 侧栏空/会话打不开 | 按代际重写或从备份恢复；`audit-align` 会点名 |
| ② 解析 | 有效 preset ∈ roster ∪ alias 表 | resume 抛 `agent-preset/not-found` | 加 alias（不改数据） |
| ③ 记录 | 记录的是否还是历史 id | 解析没问题，但头部标签按 roster 查名字，查不到就显示原始 id（`flash-lean-ptc` 这类） | 一般无需处理（alias 只管解析、标题显示原始 id 是预期）；要彻底改写用仓库内的 `retarget-session-presets --apply`（不随包发布，需停服务） |
| ④ 组合 | 挂载后 `tools.selectExecutor` 不抛，且会话里出现过的 `compact` / `goal` 没有消失（0.3.5 起默认自适应：profile 本来就没有的命令不期望，见 #67；`compositionCheck.expect` 或 `DSH_FLASH_PRESETS_SELFCHECK_EXPECT` 显式声明时按声明严格检查） | 斜杠菜单缺「压缩/计划/目标」，下一句报 `tool executor is unavailable` | 重启 dsh；`composition-check` 每 2 分钟自检，同一会话同一情况只报一次 |

本机 2026-11-06 的基线（1622 个会话）：① 1622/1622 通过；② orphan 0（162 条走 alias）；③ 162 条仍写历史 id（48 条在侧栏）；④ 0 条失效。另：274 份历史世代日志（182.6 MB）按选取规则被忽略，属正常残留。

日常升级只需保留别名层。下面两条命令分别检查对齐情况、预览历史 ID 的目标，均不会改写会话或安装插件。

```bash
node scripts/audit-align.mjs                                      # 只读体检：列出还写着历史 id 的会话
node scripts/retarget-session-presets.mjs --profile web           # 只预览，常规升级无须写入
```

如需限定预览范围，可追加 `--ids=flash-lean-ptc-v3,flash-lean-ptc-v3-7`。确认目标并关闭全部相关 DSH 进程后才能手动迁移。只读审计支持跨压缩帧的完整事件。迁移会跳过跨帧、损坏、尚未写完或路径与身份不符的记录，并以非零状态退出。回滚会复核迁移后的文件和备份，遇到后续写入或世代变化时保留现状。

