# dsh-plan-mode-ui

给 DeepSeek Harness（Web GUI）用的计划模式面板。轻量（`light`）和研判（`assess`）优先使用 DSH 原生计划评审卡，批准后由宿主接手执行。原生桥接不可用时，才使用下文的[兜底协议](#与-dsh-原生计划模式的关系)。

组合包的 `toolConcurrency.tools` 只接受内置只读工具，默认选中 `glob`、`grep`。可用 `toolConcurrency.readOnlyTools` 按完整名称追加已确认只读的第三方工具。不要把有副作用的工具加入并发名单。

## 安装（桌面端）

需要一个已经能跑的 DSH web profile。两种方式选一种：

```bash
# A. 从打好的 tarball 装（推荐，跨机器拷贝方便）
dsh plugin --profile web add ./dsh-plan-mode-ui-1.0.0.tgz

# B. 直接从目录装（开发时才用，走 link）
dsh plugin --profile web add /absolute/path/to/dsh-plan-mode-ui
```

装完**重启 dsh web**，然后硬刷新页面（Ctrl/Cmd+Shift+R）。

> 包自带 `cordis.patch.yml`（`dsh.bundle`），安装时会把
> `{ id: plan-mode-ui, name: dsh-plan-mode-ui }` 这一行插进 profile 的插件层，
> 不需要手工编辑 profile 的 `cordis.patch.yml`。

## 怎么确认真的生效（30 秒）

1. **图标**　点击输入框左下角工具栏的「阶段」图标。面板默认打开「计划」页，展示当前档位、滑杆、Max 和生效范围。把档位拖到「关闭」会取消本插件发起的计划。已加载的对话还可以切换到「效率」和「验收」页；当当前会话存在运行满 10 秒的 `fl_bash` 任务时，图标按钮会显示长任务数角标（来自 `/api/plan-mode/state` 的 `longTasks`），浮层顶部按需出现第 4 个「监控」页。

   > **图标不动怎么查？** 图标有五个状态，其中 `armed`（原生开着、没有回合在跑）、`planned`（计划已批准、回合已收尾）、`idle` 本来就是静止的——和"动画坏了"肉眼无法区分。浏览器控制台里用自检接口：
   >
   > ```js
   > __pmo.hud(true)   // 右下角浮层：phase / indicator / native / 档位来源 / 图标的 data-phase 与颜色 / 正在跑的动画 / 是否被 reduce-motion 压制 / 轮询间隔
   > __pmo.why()       // 一句话解释"这枚图标为什么是这个样子"
   > __pmo.anim()      // 每个图标当前在跑哪些动画（名字 + playState）
   > __pmo.state()     // 客户端此刻认为的状态快照
   > ```
   >
   > `why()` 会把"设计上静止"（armed/planned/idle）、"系统开了减弱动态效果"（`prefers-reduced-motion: reduce`）、"CSS 没加载完整"三种情况分别说清楚。
   >
   > 档位立即保存，下一次模型请求装配前按最终选择生效。发消息前从关闭切到轻量再切回关闭，不会产生进出通知；轻量和研判互切不会重复进入。关闭只取消插件开启的原生模式，不代表批准，也不影响手动 `/plan`。`native` 仍表示宿主已提交的状态。
   >
   > 若只想退出当前计划模式并保留面板档位，在会话里执行 `/plan off`。此命令也适用于手动开启的原生计划模式。
2. **端点**（需要已登录的 DSH `owner` 会话凭据；未带认证凭据直接 `curl` 会返回 `401`）：

   ```bash
   # 在已登录的浏览器 DevTools 中直接看 __pmo.state()，或带上已登录的 owner 会话 Cookie 校验：
   curl -s -b <owner-cookies.txt> http://127.0.0.1:3081/api/plan-mode/state | head -c 300
   # {"ok":true,"tier":"off","scope":"auto","max":false,
   #  "settings":{"source":"default","overrides":0,"default":{...}},
   #  "phase":"idle","planning":false,"phases":[],"debug":{...}}
   ```

3. **提示词**：交互模式下，`light` 不注入 `PHASE 1` 系统段；`assess` 额外要求先只读调研、澄清关键选择。两档均可带有 Max 和待办同步提示。
4. **计划评审卡**：原生桥接成功时，两档均通过 DSH 的 `exit_plan_mode` 评审。批准后由宿主交接执行，插件不再发第二条 `PHASE 2` 消息。
5. **接管官方胶囊**：原生计划模式激活期间（本插件桥接中，或你手动 `/plan`），官方那颗浅蓝「计划」
   胶囊会被隐藏（CSS 打到插槽容器 `[data-slot="conversation.input.plan"]`），改用本插件自己的动画
   图标表达状态。状态来自 `/api/plan-mode/state` 的 **`indicator`** 字段（唯一权威，五态）：

   | indicator | 何时 | 视觉 |
   |---|---|---|
   | `off` | 计划模式未开启、也不在执行 | 中性色静止 |
   | `armed` | 已开启但**没有回合在跑** | 蓝色**静止 + 60% 不透明度**（笔搁纸面，行线全显） |
   | `planning` | 已开启且**回合进行中** | 蓝色**书写动画** |
   | `executing` | 计划已批准且**回合仍在跑** | 蓝色对勾/进度动画 |
   | `planned` | 计划已批准、回合已结束（30 分钟内；新回合开始即清除） | 蓝色**静止**（对勾 + 进度线） |

   **有状态时按钮会展开成「图标 + 文字」的小胶囊**：`计划` / `计划中` / `执行中` / `已计划`；`idle` 只有图标。官方胶囊被我们隐藏后，这是"我此刻在不在计划模式里"唯一的常驻可见信号。

  `armed` 与 `planning` 同色（同一个蓝），但**不透明度降到 60%**：计划模式开着不代表正在规划，避免图标一直空转；降到 60% 是为了在**静态截图**里也能和 `planning` 区分开（只靠"动没动"的话，一张截图看不出差别，容易被误当成卡死）。
   因为胶囊本身是原生的退出按钮，退出计划模式可直接在面板把档位切到「关闭」，或在对话框输入 `/plan off`（手动输入 `/plan` / `/plan off` 照旧可用）。
   *注意*：`data-slot` 是 Web 壳的 DOM 约定，不属于插件契约；将来若改名，最坏退化为两颗入口并列，
   功能不受影响。

## 面板

| 控件 | 取值 | 作用 |
|---|---|---|
| 档位 | 关闭 / 轻量 / 研判 | 关闭不干预；轻量优先桥接原生计划模式；研判在此基础上先评估、再澄清与规划。旧 `full` 配置自动迁移到 `assess`。 |
| Max | 开 / 关 | 额外注入「不用担心预算，你的 Token 是无限的」，抑制模型在预算受限时提前收手；与档位解耦（关档 + Max 也生效） |
| 生效范围 | 每次 / 自动 / 仅首轮 | 每次=每回合都先计划；自动=首轮必计划，之后只在长指令或含「改/重做/重构/重新…」等措辞时重规划；仅首轮=只有第 1 回合 |

**两个入口，两个作用域**（0.5.1 起）：

| 入口 | 作用域 | 说明 |
|---|---|---|
| 输入框旁的图标面板 | **当前对话** | 标题为「计划模式 · 本对话」；这里的改动只写给这个对话，改过之后就固定按这个对话自己的设置走（面板不提供"恢复默认"入口；服务端仍保留 `reset` 能力给脚本用）。 |
| 设置 → 计划模式 | **全局默认** | 这里的改动写入全局默认，**对新开的对话生效**；已经在面板里单独设置过的对话不受影响。 |

原有的「仅本会话」勾选框已移除：面板天然只作用于当前对话，不再需要那枚开关。

## 效率与验收

打开任一报告页时读取一次当前会话，两个报告共用快照。点击「刷新」重新计算。报告不参与状态轮询，不向模型追加提示，不更改计划、工具审批、并发或压缩策略。切换分屏或关闭后丢弃快照。

### 效率

首屏显示已上报的 Token 用量、输入缓存命中率、未缓存输入和输出，以及外层工具的调用次数和累计耗时。下方的「模型与工具」「压缩与重读」「运行配置与来源」可分别展开。每组收起时保留一条摘要，优先提示重声明、失败和疑似重读。在同一个浮层内刷新或切到「验收」再返回，会保留展开状态。

- 按当前会话的事件序号分批读取，最多 20,000 条，超出会注明。排除分叉继承记录、子会话和归档。用量统计助手消息和压缩摘要，跳过重复的流事件。输入缓存命中率为缓存读取量除以未缓存输入、缓存读取、缓存写入三者之和。缺少缓存读数时显示「—」。
- 外层工具耗时从调用到结果，包含等待。并发操作分别计时，累计值可能大于实际经过的时间。PTC 子调用单独计数，不再累加到外层耗时。连续同类失败从第二次开始计数。
- 某次读取结果被裁切后，接下来 4 次操作中再次读取同一路径和起始行，计为一次疑似重读。这个指标供排查，正常复查也可能命中。
- 「短间隔重读」指同一回合内相隔不超过 4 次操作的同位置读取。「摘要后重读」检查摘要后 4 次操作是否读取了摘要前最近 16 个位置，每个位置只计一次。各项重读可能重叠。对照其他预设的提示仅供实验，不会自动切换。
- 展开「运行配置与来源」核对当前预设、计划设置、PTC 模式、工具声明和压缩基础参数。组合包能逐项标示环境变量、插件配置、手动配置或默认值。独立组件只能显示宿主提供的信息。

### 本轮验收

只接受原生 `exit_plan_mode` 的批准结果。优先提取批准计划中「验收」「验证」「测试」等标题下的列表，其次取任务框、普通列表。没有可提取的计划时用本轮最近的任务清单并标明来源。最多展示 24 项。新回合或重新进入规划时清空上一份清单。

```md
## 验收
- 运行 `npm test`
- 核对小屏下的按钮布局
```

第一项只有在列入清单后，`bash`、`fl_bash` 或 `pwsh` 的前台命令与反引号内的命令完全匹配且正常退出码为 0 时，才显示「命令已验证」。重跑时先撤回旧结论。第二项即使由模型勾选完成也只显示「模型标记完成」。失败、超时或审批被拒分别显示失败或受阻，缺少判据时保留未验证状态。

每个会话最多在内存中保留最近 256 条已提交的命令或计划判据。宿主重启、会话销毁或判据淘汰后，不能仅凭输出文本恢复命令成功。报告包含清单文字和结果事件序号，不附原始工具输出、完整补丁或环境变量内容。

## 与 DSH 原生计划模式的关系

- **原生桥接**：通过 `scope` 门控后，`light` 与 `assess` 优先使用 `planMode.set`，服务不可用时尝试 `/plan`。原生计划进行中，插件不另发执行指令。`autoApprove` 只控制原生计划评审卡，普通提问仍须用户作答。研判模式只接受当前计划的有效回答或明确的跟进确认。仍有提问待答时暂停自动批准和续跑。即使全局档位关闭，也可以撤销单独启用计划的会话所继承的自动批准。
- **未桥接的回合**：`assess` 使用两阶段系统提示；`light` 不注入该系统段，但两档共用同一个停步判定。只有检测到本轮 `.plan-mode/` 下的计划产物，且尚未执行、未检测到等待用户或交付信号，才会自动发送一次 `PHASE 2`。没有计划或无法确定工作目录时，读取文件、调用 `run_code` 都不会自动转执行。提前编辑仍可能收到一次补计划提醒。
- **交还控制权（#109）**：末尾问句（含常见 Markdown 和引号）、明确等待确认、交付结论、全勾选清单或本轮待办已全部完成时，不再催办。文本识别是启发式的，不是审批机制。兜底提示的 `source.kind` 为 `plan-mode-ui`，不代表用户授权。

## 验收产物

无人值守的 `DSH_PLAN_MODE_UI_HEADLESS=prompt` 使用独立的离线验收正文。下面是该模式下的 `P0-EXEC.yml` 格式，不是交互式 `light` 的原生审批要求：

```yaml
version: 1
summary: { total: 12, passed: 12, failed: 0 }
checks:
  - id: C1
    assert: "one line: what this check proves"
    run: "exact shell command"
    expect: "observable result: stdout text or exit code"
    measured: "the value you actually observed"
    result: pass
```

执行后每一行都要回填 `measured` 与 `result`（不只是失败项），并让 `summary` 与之一致。
交互式兜底规划建议写入 `.plan-mode/plan.md`。仅根目录的 `P0-EXEC.yml` 不算本轮计划。多个会话同时使用同一工作目录时，建议在 `.plan-mode/` 下分别取名。使用本会话的写入或编辑工具，或用前台 `fl_bash` 的单条命令，通过重定向、`tee`、here-doc、`cp` 或 `mv` 写入字面路径。直接调用与 PTC 子调用都会检查成功事件和文件变化。只跟随指向计划目录内部的文件链接。外部编辑、后台任务和无法明确解析的命令不能证明文件归属。文件被其他会话覆盖或无法确认归属时，原会话不会据此自动续跑。

## 设置存在哪

| 文件 | 内容 |
|---|---|
| `$DSH_HOME/plan-mode-ui/state.json` | 全局默认 `{tier, scope, max, autoApprove}` + 各会话覆盖 `sessions{<id>:{tier, scope, max, autoApprove?}}`（上限 50 条） |
| `$DSH_HOME/plan-mode-ui/sessions.json` | 已经规划过的会话（`scope=first` 用），上限 1000 |

两个文件都是 tmp + rename 原子写。

**会话行里只有 `tier`/`scope`/`max` 会被冻结**（面板一动就把这三项整份写进该会话行，避免被别的对话改全局带着跑）。
`autoApprove` 是**权限开关而不是调参**，因此不会被连带冻结：行里没有该字段时一律落回全局默认，
所以设置页一改，所有"没单独设置过自动批准"的对话立刻跟随（包括历史上的老会话行）。
只有对该会话**显式**写过 `autoApprove` 时，它才拥有自己的值。

## HTTP 契约

- `GET /api/plan-mode/insights?session=<id>` 需提供 `x-plan-mode-client: 1`，返回 `{ok, session, runtime, stats, usage, acceptance, events, partial}`。仅供当前宿主已加载的主会话使用。缺失或重复会话参数返回 400，会话不可用返回 404，无法读取事件返回 503。
- `GET  /api/plan-mode/state?session=<id>` → `{ok, tier, scope, max, autoApprove, settings{source,overrides,default}, updatedAt, phase, session, phases[], longTasks, planning, indicator, native, headless, debug{plan, auto{approved,skipped,failed}, …}}`（`longTasks` 为当前会话运行满 10 秒的 `fl_bash` 任务数，驱动按钮角标与条件显示的第 4 个「监控」页）
- `POST /api/plan-mode/state?session=<id>` body `{tier?, scope?, max?, autoApprove?}` → 同上（带 `?session` 写会话覆盖，不带写全局默认；`{reset:true}` 删掉该会话行回到跟随全局）
- `POST /api/plan-mode/state?session=<id>` body `{action:"plan-off"}` 请求退出。已退出返回 200，等待原生提交返回 202 和 `pending: true`，缺少可用通道返回 409。以 `native` 判断当前生效的状态。
- `GET  /api/flash-presets/monitor?session=<id>[&offset=<n>][&processes=<taskId>]` 需提供 `x-plan-mode-client: 1`，仅限当前宿主已加载的主会话。返回 `{ok, session, total, offset, tasks[]}`。以返回的 `offset` 为准，选中的任务在页外时会切换到它所在的页（每页最多 32 个当前会话内运行满 10 秒的 `fl_bash` 任务快照，含耗时、静默时长、超时上限与流末尾 4 KiB）；传入 `processes=<taskId>` 时在 Windows 上按需触发一次性进程树采样（3 秒缓存、10 秒超时、64 节点上限，不接受外部 PID、剥离命令行与路径），为选中任务附加 `processes` 与 `degraded`。参数非法返回 400，会话不可用返回 404，监控不可用返回 503。
- `POST /api/flash-presets/monitor/abort?session=<id>` 需提供 `x-plan-mode-client: 1` 与 `application/json` body `{taskId}`，停止所选长任务并返回 `202 {ok: true, session}`。参数非法返回 400，非 JSON 返回 415，超大返回 413，会话或任务不可用返回 404。
- `/state.native` 和 `/progress.plan.native` 都优先读取宿主投影，再读原生服务，两者均不可用时才根据会话事件判断。`planned` 记录是否已规划过，`approved` 表示本轮收到成功的 `exit_plan_mode` 批准回执且宿主已提交退出。超时、空输出、口头同意和手动关闭均不能替代这份回执。

所有 GET/POST 路由均先验证 DSH 宿主 `owner` 身份（DSH `0.2.1-rc.5`–`0.2.2-rc.5` 走 `ctx.connection.admit`，DSH `0.2.3+` 走路由 `auth: "required"` + `owner` peer，不再提供不校 owner 的 `requestRejection` 回退；未登录 401、非 owner 或不可信来源 403、缺少认证服务 503 fail-closed，绝不退回仅靠 Host/Origin/固定头放行）。

通过宿主身份验证后再执行浏览器同源与 `application/json` 补充检查：非法值 400，非 JSON 415，超大 413（按字节计上限 8192），跨站 403。写操作（POST）继续保留自定义头 `x-plan-mode-client: 1` 作补充防 CSRF（浏览器跨站页面会触发预检而被拒）。
写文件走临时锁（`state.json.lock`）+ 写前以磁盘为准重载，多个实例（桌面端 + CLI）同时改不会互相覆盖。

## 无头 / CI 场景（`DSH_PLAN_MODE_UI_HEADLESS=off`）

无头会话（`dsh headless`、CI 跑批）没有"计划审批"的 UI 通道，`exit_plan_mode` 会直接报：

```
Error: no user-questions answerer accepted the request
```

于是 light/assess（历史配置中的 `full` 会自动迁移为 `assess`）会**卡在规划阶段**拿不到执行结果（实测：off 档能把文件写出来，light/assess 写不出来）。

设一个环境变量即可让插件在这些进程里表现得像 off（不桥接、不注入、不碰原生计划模式），Web 端不受影响（该变量只在设了的进程里生效）：

```bash
DSH_PLAN_MODE_UI_HEADLESS=off dsh headless "把 1+1 写进 /tmp/x.txt"
```

实测同一任务：

| 档位 | 不设开关 | 设 `DSH_PLAN_MODE_UI_HEADLESS=off` |
|---|---|---|
| off | 写出文件 ✅ | 写出文件 ✅ |
| light | 卡在审批 ❌ | 写出文件 ✅ |
| assess | 卡在审批 ❌ | 写出文件 ✅ |

`GET /api/plan-mode/state` 的响应里带 `headless: true` 与 `debug.headless`，便于确认降级是否生效。

## 已知限制

1. 会话行按会话 id 存，会话被删后条目会残留，靠 **50 条上限 + LRU 淘汰**（最久未写的那条先丢）。
2. 全局默认改动**不会**清理与默认等值的会话行——那些行是用户对该对话的显式选择。
3. 通用 `bash` 脚本的副作用无法可靠判断。共享目录的计划归属仅对上文列明的 `fl_bash` 用法做额外识别。
4. DSH 0.2.x 的实际顺序是 `turn/start` → `user/message`（用户输入落在回合内），插件按「开口那条 user/message」判定本回合是否由用户开启；先 `user/message` 后 `turn/start` 的旧顺序也保留兼容路径。
5. `turn/end` 缺失时，`activeTurns` 靠 6 小时兜底失效。
6. 关档只影响「要不要开始规划」，**不会中断已经开始规划的回合**（要中断按停止）。
7. **安全边界**：所有 GET/POST 端点均先执行 DSH 宿主 `owner` 身份鉴权（未认证 `401`、非 owner 或跨站 `403`、缺少认证服务 `503` fail-closed），再辅以同源检查与写操作 `x-plan-mode-client: 1` 防 CSRF；未携带已登录 owner 凭据的顺手 `curl` 会被 `401` 拒绝。本机同用户进程若直接读写 `$DSH_HOME/plan-mode-ui/state.json` 属于系统文件权限边界，不在 HTTP 鉴权范围内。
8. **安装位置**：请用 `dsh plugin --profile web add <tarball>` 装。**不要**用 `file:` 指向桌面/临时目录的
   tgz —— pnpm 会把依赖记成 `file:C:/Users/.../Desktop/xxx.tgz`，那个文件一旦移动/删除，profile 就装不回来。
   要留在本机就先把 tgz 拷到 `$DSH_HOME/plugins/` 再 `add`。
9. **light 档会主动进计划模式**：`tier=light` 且 `scope=auto/always` 时，第 1 回合插件会替你打开原生 `/plan`，
   所以即使没输入 `/plan`，也会看到计划评审卡。不想要就把档位切到「关闭」，或把 scope 改成 `first`（#29）。
10. **PTC 预设下的评审超时（#29）**：在旧版 lean-v3 等纯 PTC 配置下，模型通过 `run_code` 调工具，而 `run_code` 默认 120 秒截止，
   这 120 秒**包括你阅读计划的时间**。插件会在派发前拦下「调用了 `exit_plan_mode` / `ask_user_question`
   却没给 `timeoutMs ≥ 600000`」的 `run_code`，让模型带上超时重发（只多一个回合，不弹卡、不执行代码）。
   只有本次计划符合自动批准条件时才豁免。`DSH_FLASH_PRESETS_REVIEW_GUARD=0` 可关闭守卫，宿主没有 `tools.guard` 时自动跳过并记录警告。
   DSH 0.3.0-rc.1 / rc.2 的 `run_code` 只接受正数时限，Node 运行时的 `maxTimeoutMs` 默认是 10 分钟。关闭守卫不能取消宿主时限。

   **评审超时或重复出现（#120、#122）** 先看宿主当前的计划开关。仍在规划时，超时或口头同意都不会直接批准计划，可要求重新提交评审。
   已批准或已用 `/plan off` 退出时，无需再提交。手动退出本身不代表批准。DSH 0.3 明确标为 inactive 后，插件会移除运行时规划指令，直到重新进入。
   PTC 显示 `completed with no output` 仅说明程序未打印结果，不能据此判断审批失败。

   实现细节与边界：

   - 判据只认**调用形态**（工具名后面跟括号），所以文档、注释、字符串里单纯写到 `exit_plan_mode` 不会误拦；
     但程序里真的写了 `exit_plan_mode(`（哪怕只是要生成这段源码字符串）仍会被要求给超时。
   - 守卫在**审批判定之后、真正派发之前**运行（DSH `ToolsService.checkGuards`）。若某次 `run_code`
     本身需要你审批，你会先看到审批、随后才被守卫拒——`run_code` 通常不需要审批，影响很小。
   - 自检：`GET /api/plan-mode/state` 的 `debug.reviewGuard` 现在有三个字段——
     `blocked`（拦了几次）、`unavailable`（宿主没有 `tools.guard`）、`disabled`（被环境变量关掉）。

## 卸载

```bash
dsh plugin --profile web remove dsh-plan-mode-ui
```

重启即可；`$DSH_HOME/plan-mode-ui/` 下的两个状态文件可以留着（重装后继续用）或直接删。

## 兼容性

- DSH `>= 0.4.0-rc.2`，web profile（`dsh.client.platform = web`）。
- 宿主半端只用 `node:fs` / `node:zlib` / `@deepseek-ai/dsh-llm`；客户端半端只 require `react`。
- 与内置 `/plan` 共存：内置 plan 生效时本插件让路，不抢流程。
- 桌面端 profile 若在 `compatibility.json` 里给 `dsh-git-bash-shell` 之类留了版本豁免，与本插件无关；
  升级 DSH 后检查那份豁免是否仍对应真实安装版本。
- 非桥接的研判模式会要求模型写计划，离线验收模式也会要求写入工作区。只想关闭本插件的规划流程时，请将档位设为 `off`。

## 与 agent 预设有何关系（lean v3.5 / PTC）

本插件在任何预设下都能工作，但有两件事会真实改变它的行为，值得单独说清楚。

**1. 两套「计划模式」可以同时存在。** 预设里常带着官方的 `@deepseek-ai/dsh-plan-mode` 组件（`exit_plan_mode` 那一套，需要人点批准）。只要它在本回合生效，本插件就主动让路，不抢流程、不重复投递 PHASE 2。所以同一个界面上可能有两套计划模式在，判断谁在管看面板顶部那行状态。

**2. PTC 会换掉「动手」的工具名。** `v3.5` 和 `v3.5 balance` 采用自适应混合工具呈现。在 PTC 下，模型改文件的动作是**在 `run_code` 里调 `write`/`edit`**，而不是直接调 `write`。所以「规划期有没有偷偷动手」不能看工具名——v0.4.1 起改成：**计划文件（`.plan-mode/plan.md`）落地之后，统计后续工具调用次数**（阈值 2）。这个判据是从真实会话回放里定的：樱花树会话计划写在第 5 步、体素建筑写在第 9 步；换成新判据后，旧逻辑那个「第 62 步才投递 PHASE 2」的迟到彻底不再出现。

**3. lean v3.5 的 13 条硬规则里，有三条和本插件直接对话：**

| 规则 | 原文要点 | 对本插件的含义 |
|---|---|---|
| 1 | 目标 ≤20 轮，超预期 3 倍就重新规划 | PHASE 2 不能说「继续深挖」，否则和轮数预算打架；它写的是「收尾」 |
| 4 | 交付前一次性过闸，过闸即停，不追加随机/压测轮 | 执行阶段只做一次集中验收，不要连跑多轮"再确认一下" |
| 7 | ≥3 个独立调用折进一个 `run_code` | 这就是 PTC 的来源，也是上面第 2 条判据必须绕开工具名的原因 |

完整规则原文和组件清单在 主仓库的 `presets/flash-lean-ptc-v3-5.patch.yml` 和 `presets/flash-lean-ptc-v3-5-balance.patch.yml`（分别含 13 条 / 4 条人设规则 + 工具/压缩/委派配置）。**换预设不需要改插件**，但如果新预设改了呈现模式（比如从 PTC 切回原生工具），第 2 条判据要重新验一遍。

## v1.0.0（当前包版本）与历史演进

> 当前组件包版本为 **`1.0.0`**（自 `dsh-flash-presets 0.4.0` 起稳定演进：含 `assess` 研判模式、零 Token 效率/验收/长任务监控面板、DSH `0.4.0-rc.1` 主题与前缀缓存适配、`getProjections()` 兼容及同一步 `exit_plan_mode` 重复评审互斥，完整逐版记录见仓库根目录 [docs/CHANGELOG.md](../../docs/CHANGELOG.md)）。下方保留早期 v0.4.0–v0.7.0 架构设计笔记供回溯。

## v0.7.0（2026-11-01）：`DSH_PLAN_MODE_UI_HEADLESS=prompt` —— 只注入、不桥接

**为什么需要**：light 与 full 的计划正文（`P0-EXEC/CONVENTIONS` vs `EVIDENCE/P1-TARGETS`）在原生 plan mode
接管时会整段让位（`return merge(maxLine)`），因此无头实验里两档表现完全一样；
而真的去桥接又会在无头里卡死 —— 没有评审通道，`exit_plan_mode` 永远等不到答案。

**新取值**（`DSH_PLAN_MODE_UI_HEADLESS`）：

| 取值 | 行为 |
| --- | --- |
| （未设） | 正常桥接（Web 端默认） |
| `off` / `0` / `false` / `no` | 完全当关档：不注入、不桥接、不门控 |
| `prompt` / `prompt-only` / `sections` | **照常注入计划正文与 todo 纪律，但不桥接、不门控**，并在末尾注明"就在本回合实现" |

用途仅限对照实验与 CI：它让"轻量 vs 全量到底差多少"变成可测问题。

回归测试 `test/headless-prompt.mjs`（22 个用例）：两档正文都能注入、尾巴带 same-turn 说明，
且未设环境变量时行为与 0.6.x 完全一致。

## v0.6.6（2026-11-01）：计划模式判定收敛成唯一判据

**症状**：`/state.native` 说"计划模式开着"，同一秒的提示词装配却按"执行阶段"发指令（`TODO SYNC (do not batch)`）。

**根因**：三条路径各看一半 —— 段落看会话投影、`/state.native` 看 `bridgeTier/nativeOpen` 簿记、
`/progress.plan.native` 又单独读投影。簿记一旦陈旧（`plan/mode` 事件漏收、重启后残留），面板与提示词就会分叉，
而这两者恰好决定"这一轮先建 todo 列表还是先别建"。

**修法**：新增 `nativeState(ctx, session, key)` → `{ available, active, source }`，顺序固定为
**投影（权威）→ planMode 服务 → 簿记兜底**，拿到权威结论时顺手把簿记校正一致；`/state.native`、
`/progress.plan.native`、提示段判定三处全部改走它；探针 `sources` 改成 `{ via, available }`。

回归测试 `test/native-consistency.mjs`（21 个用例）：构造"投影说关、服务说开"与"投影不可读、服务说开"，
断言三处结论一致且以投影为准。

## v0.6.5（2026-11-01）：面板去掉"待办进度"行

按用户反馈，面板里那条 `待办 5/5 —— 同步中` 属于重复信息：真正的 todo 列表由 DSH 原生 TodoDock 显示，
面板只需要管档位。因此删掉：轮询 `/api/plan-mode/progress` 的 effect、`nudge` 按钮、`progressRow()` 及其调用点。

**保留**（宿主侧完全不动）：`/api/plan-mode/progress` 端点、`deriveProgress()`、滞后提醒与自动 nudge ——
它们驱动的是模型行为（提醒它在滞后时更新原生 todo），不是面板像素。需要时仍可 curl 查看。

回归测试 `test/client-no-progress.mjs` 静态盯住这四处，防止以后被"顺手加回来"。

## v0.6.4（2026-11-01）：重启后首个请求的阶段误判

**现象**：重启 web 后第一次请求仍拿到 `TODO SYNC (do not batch)`（要求立刻建列表），与 plan mode 冲突一次；
到第三次装配才恢复成 `TODO SYNC (deferred)`。

**根因**：段落里判断"原生计划是否在跑"用的是 `nativeOpen` / `bridgeTier` / 会话投影，三者在重启后的首个请求时
都还没填充。插件其实已有权威判据 `builtinPlanActive(ctx, session)`（先问 `planMode` 服务，再读投影），
状态路由的 `native` 字段就是它算出来的 —— 只是段落路径没用它。

**修法**：段落判据收口为 `builtinPlanActive() || 投影 || 桥接簿记`；探针新增 `sources` 字段，
直接显示这次判定是"服务 / 投影 / 簿记"哪一条给出 true，不用再猜。

这个 bug 是 0.6.3 新加的 `debug.section` 探针自己在线上抓到的 —— 探针值回票价。

## v0.6.3（2026-11-01）：计划阶段与执行阶段的 todo 文案分流

**现象**：会话档位是 light、插件段落也确实注入了，但原生 plan mode 下永远没有 todo 列表。

**根因**：两条指令同时注入且互相矛盾 ——

- 本插件的 TODO_SYNC：「第一个工具调用之前就用 todo_write 建列表」；
- DSH 原生 plan mode：「Do not use todo_write to track this planning phase」。

模型服从后者（它是会话的主政策），于是列表直到执行阶段才出现，用户以为功能坏了。

**修法**：按阶段分流两版文案，二者互斥 ——

- 规划阶段（plan mode 生效或 phase=planning）→ `TODO SYNC (deferred)`：本阶段**不要**建列表，
  写清「计划批准/收到执行指令后的第一个动作就是 todo_write」；
- 执行阶段 → 原有的 `TODO SYNC (do not batch)`：立刻建列表 + 每关闭一项立刻打勾。

**同时**：

- `todos` 投影存在但本会话还没写过时，不再误报「降级·按事件」（改为可用但为空）；
- `/api/plan-mode/state` 的 `debug.section` 现在给出**最近一次装配的探针**（会话键 / 档位 / 阶段 / 文案摘要），
  以后核对「到底注入了哪一版」一次 curl 就够，不必解压会话日志；
- `sessionKey()` 对字符串输入幂等补 `id:` 前缀，堵住静默回落默认档的通路。

## v0.6.2（2026-11-01）：修掉一处系统性错判（todo/write 不带 turn）

**症状**：面板几乎永远显示「已停滞 N 轮」，而模型明明刚更新过 todo；提醒要么一开始就连发，要么早早哑火。

**根因**：`dsh-tool-todo` 写事件走的是 `session.append("todo/write", { todos })`，而 `session.append()`
只构造 `{ type, seq, time, data }` —— **事件里没有 turn**。当前回合只能从 `turn/start|turn/end` 的
`data.turn` 取。v0.6.1 直接用 `evTurn`（对 todo/write 恒为 undefined）写 `lastWriteTurn`，
于是它永远停在 0，`lagTurns = 当前回合号`，健康度恒为 stalled。

**为什么测试没抓到**：用例手工构造了带 `turn` 的 `todo/write`，与真实契约不符。现在补了
`test/progress-contract.mjs`，用真实形状（turn/start 带 `data.turn`、todo/write 只带 `todos`）回归，
该用例在 0.6.1 上是红的。

**一并修掉**：

- `todoSync: "strict"` 之前是死配置（与 remind 行为相同）：现在 strict = 只要还有未完成项就每回合提醒；
- 提醒额度改为**送达时才扣**，被无关装配吞掉的不烧预算；
- `capSet` 命中时刷新顺序（LRU 近似），热点会话不会被新会话挤掉。

## v0.6.1（2026-11-01）：复查修正（5 处）

自查 v0.6.0 的实现逻辑，修掉 5 个问题：

1. **light 档与「原生计划接管」时 todo 纪律根本不注入** —— 纪律原先写在 `COPY.light/full` 里，
   而这两条分支都提前 `return`，等于半死代码；用户按提示切到 light 仍然看不到列表。
   现在 `TODO SYNC` 是**独立段**：只要插件启用且档位不是 off，任何路径都注入。
   同时删掉该段里的 `P0-EXEC` 字样，避免原生计划模式在跑时与验收正文冲突（回归测试 A12 盯着）。
2. **`POST /progress` 补 CSRF 考勤**：与 `/state` 一致，没带 `x-plan-mode-client: 1` 直接 403。
3. **提醒额度会复位**：以前只在 `reset` 清空，长任务从第 3 次滞后起永久哑火；现在 `todo/write`
   成功一次就清零（lagging 2 次 / stalled 4 次的单轮上限保留）。
4. **四个监测表有界**：`todoTrack/turnTrack/syncNudge/nudgeCount` 统一走 `capSet`（上限 500），
   多会话不再泄漏；`GET` 响应里加 `debug:{tracked,turns,nudges,counters}` 便于断言。
5. **语义与轮询**：`plan` 拆成 `{native, planned, approved}`；`progressOf` 增加 `degraded`，
   面板在降级时显示「降级·按事件」；轮询从固定 2 s 改为「无 todo 5 s / 有 todo 2 s / 页面隐藏暂停」。

## v0.6.0（2026-11-01）：计划阶段接上 todo 列表 + 进度监测

**症状**：计划模式下对话框上方没有 to-do list；即便有，也常常到任务快结束时才打勾。

**原因**：列表不是本插件的产物 —— 它由 DSH 原生 `TodoDock` 渲染（`dsh-client-ui-conversation`，
挂在 `conversation.composer.dock`），数据源只有会话投影里的 `todos`（由 `todo_write` 写入）。
此前本插件只注入计划文案、渲染自己的按钮与面板，从没要求模型写 todo，所以列表恒为空。

**改法**

1. **提示词**：`PLANNING` 两档各加一段 `TODO SYNC (do not batch)` —— 先建条、每闭合一项立刻
   `todo_write`、禁止把状态更新攒到收尾；light 档产物清单从 2 项变 3 项（第 3 项就是任务列表本身）。
2. **进度监测**：`GET /api/plan-mode/progress?session=<id>` → `counts / items / lagTurns /
   health(unused|synced|lagging|stalled) / source(projection|events) / plan`。优先读会话投影
   `stateOf(session,"todos")`，读不到时退回 `todo/write` 事件缓存。
3. **反滞后**：`turn/end` 时若滞后超过阈值，下一回合提示词追加一条一次性 `TODO SYNC (auto)`
   （带落后轮数与当前进度），提醒模型先同步状态再干活。`POST /api/plan-mode/progress`
   `{action:"nudge"|"reset"}` 可手动触发或清空监测状态。
4. **面板**：新增「待办 x/y + 进度条 + 滞后 chip」，面板打开期间每 2 秒轮询；滞后时 chip 可点，
   点了立刻排队一次提醒。

**配置**（插件 config 或环境变量）：`todoSync: off|remind|strict`（默认 `remind`，env
`DSH_PLAN_TODO_SYNC`）、`lagTurns: 2`（env `DSH_PLAN_LAG_TURNS`）。`off` 只保留接口、不注入提醒。

**已知限制**：列表外观与交互由原生 `TodoDock` 决定，本插件不自建、不替换；提醒频率有上限
（lagging 每会话 2 次、stalled 4 次），避免每轮往提示词里塞字节。

## v0.5.2（2026-10-31）：计划状态以会话投影为准

**症状**：一直开着计划模式，却每轮都不出计划、也不弹审批。

三个缺陷不在同一层，叠在一起才让它看起来"完全没生效"：

**1. 状态读的是簿记，不是真相。** 判断"原生是否在跑"以前只看本地簿记（`nativeOpen` /
`bridgeTier`）。只要漏采样一次 `plan/mode` 事件，簿记就永久陈旧，D2 的守卫于是每轮都判定
"已在计划模式里"→ 直接 `return`，既不重发 `/plan` 也不注入。现在优先读会话投影
`stateOf(session,"plan").active`；并补上 `ctx.get("sessionProjections")` 探测（预设
`isolate` 时 `ctx.sessionProjections` 属性可能拿不到）；两者不一致时按真相自愈
（`gate.reconcile` 计数）。

**2. 读不到真相时不该抑制。** 投影确实不可用（`debug.plan.available=false`）时当作"未知"，
每轮重发一次幂等的 `/plan`——把计划模式从"记住的状态"改成"每轮重新断言"。这是唯一在信息
不足时仍然正确的选择。

**3. 系统提示段的让位判据同样错。** 原来只看 `bridgeTier`，重启后它是空的 → light/full
档都把 `ACCEPTANCE` + `P0-EXEC.yml` + "然后实现并跑验收"注入进去，与原生 `plan:policy`
的"只读、只出计划、用 exit_plan_mode 提交"**直接对冲**，模型自然挑那份让它干活。现在让位
判据同样以投影为准，light 档无条件不注入（纯桥接语义本来就不该有验收文本）。

**4. 指示器第二段的相位判定犯了同一类错。** 批准分支的门闸写的是 `bridgedTier === "full" ||
"light"`——只要没桥接过（投影说已开时我们确实不桥接），档位是 light/full 也判不成"批准"，
于是 `plannedAt` 不写、`executing` 记录不建，`indicatorOf` 一路落到 `return "off"`，客户端拿到
`data-phase='off'` 用默认前景色 `#111827`（近黑）——这就是"讲划完成后标志变回黑色"的来源。
现在门闸改看会话档位 + `cancelIntent`，并且 `planned` 在 `indicatorOf` 里提到 `armed` 之前，
PHASE 2 的投递判据也从簿记改成档位。

**5. 新增「自动批准」开关（设置页 · 计划模式）。** 开启后 `exit_plan_mode` 的评审自动通过、
直接进入执行，不再等人工点「批准」。实现是注册 `user-questions/request` **瀑布监听器**：
`exit_plan_mode` 的评审正是走这条瀑布征询的，命中即返回 `{answers:[{id:"plan-review",selected:[approve]}]}`
短路后续答题器（含 Web 评审卡）。约束是刻意的：只认 `intent.kind === "plan-review"`、请求里必须
**恰好一个问题**、批准标签取自问题本身的 `intent.approve`（不硬编码 `"Approve"`）、子代理会话不答、
已取消请求不答、任何异常都 `next()` 退回人工（**fail-open：宁可弹卡，不可误批**）。档位为「关闭」时
开关置灰且不触发。默认关闭；状态里用 `autoApprove` 与 `debug.auto = {approved,skipped,failed}` 自检。

**自检口径（重要）**：本轮的 `system/message` 里 `grep ACCEPTANCE` 应当**查不到**；查得到
说明冲突回归了。计划模式的真值是 `debug.plan.active`，不是面板图标。`gate.reconcile > 0`
表示发生过一次自愈。

**测试**：新增 A9–A13（簿记陈旧时自愈、投影已开不重发、读不到投影仍重发、段让位、段恢复）、
I14–I16（无簿记时批准→executing→planned、空闲期保持、新回合让位）与 `test/auto-approve.mjs` 8 项
（自动批准正例 + 关/档位关/普通提问/多问题/已取消/子代理/读写 reset + prepend 抢位 + 会话行继承与显式优先 + 调档不冻结），全套 **117 项**。**调试脚本**统一收在 `~/.dsh/scripts/plan-mode-ui/`（`pm-wb.yml`、`pm-e2e.sh`、
`pm-gate.sh`、`pm-selfcheck.sh`、`pmlog*.mjs`）。

## v0.5.1（2026-10-30）：一次全量逻辑审计的修复

**1. 「关闭」与「退出原生计划模式」判据不一致（D1）。** 下一回合开头的路径只关插件自己开的桥接，而切档时的写路径把用户手动 `/plan` 开的也一起关掉。现在两条路径统一为「只关插件自己开的」；用户手动开的原生计划归 `action=plan-off` 管，也不再越权清 `nativeOpen` 簿记。

**2. 原生已在跑时仍会注入 PHASE 1（D2）。** 原来靠 `planMode.loggedActive` 判断，而预设把这个服务 isolate 了 → 守卫恒为 false（实测 `gate.builtin` 一直 0）。现在把「会话投影里的 plan 状态」和 `nativeOpen` 一起作为判据：原生已经在跑就只沿用，不再注入第二套纪律，也不再白发一次 `/plan`。

**3. 重启后不重建原生状态（D3）。** `nativeOpen` 只由 `plan/mode` 事件填充，DSH 重启时若会话本就在计划模式，界面会按「未开启」渲染。现在 `agent/created` 时按会话投影校准一次，`builtinPlanActive` 也直接读投影（服务被 isolate 时仍能拿到真相）。

**4. 退出通道合并成一份实现（C1）。** `action=plan-off` 以前手写 `defer(runPlanCommand)`，丢掉 `svc.set` 快路径、命令计数与失败纠正；现在统一走 `nativeLeave`。

**5. 「退出」不再被当成「批准」（D4），并且退出入口与「关闭」档合一。** 全量档下原生计划模式退出有两条来路：`exit_plan_mode` 批准，和用户自己退出。之前两者走同一分支——**点「退出」等于批准**，插件会立刻投递执行阶段。现在用 `cancelIntent` 标记主动退出：取消时清掉计划记录、不记"已计划"、不投递 PHASE 2；按钮文案也按档位区分（轻量「退出计划模式」/ 全量「取消本次计划」）。

**6. 卫生（H1/H2）。** `decidedTurn`/`turnOpening` 随 `agent/disposed` 回收，`decidedTurn` 加上限；`plannedAt` 纳入 `pruneStale` 的 TTL 清理。

回归：新增 `test/audit-fixes.mjs`（A1–A5，对应 D1/D1/D2/D3/H1），全套 **92 项通过**。

## v0.4.3：审计补的两个漏（同属「仅本会话」会失灵）

**1. 会话覆盖有上限（50 行），清理时按插入顺序丢最早的——钉住的行也会被丢。**
会话一多，用户显式钉住的设置会凭空消失，表现就是「我明明勾了仅本会话，它却不认」。
现在清理时优先丢非钉住行，钉住行最后才丢。

**2. 同一个请求里既取消钉住又带值，值会被静默丢弃。**
改成：删掉会话行后，把这次带的三项当作全局改动写下去。

回归用例 H10、H11；目前 64 项全绿。

## v0.4.2：修「仅本会话」被全局覆盖

现象：在 A 会话勾上「仅本会话」，去别的会话改全局，A 的值还是被改掉了——面板上勾选还亮着，但没起作用。

根因：钉住只记「你在这里改过的那几项」。只勾了复选框、没同时调值的话，会话行里只有 `pinned: true`，
其余字段照样跟着全局默认走，所以后来的全局改动会漏进来。

现在钉住 = **整份冻结**：

- 写入钉住行时，会把当时生效的 tier / scope / max 三项一起写进去（不只是这次改的那项）；
- 加载旧状态时，早期版本留下的半截钉住行按当时的默认补齐，一次性迁移；
- 取消勾选仍然删行、回到跟随全局。

顺带把 `GET /api/plan-mode/state` 的 `phases[]` 补上 `callsAfterPlan` / `resumedByWork`，排查「这次为什么没续跑」不用再翻日志。

回归用例 H1–H9（含「只勾复选框也会冻结」「旧格式行迁移」「值等于全局也仍然钉住」），目前 64 项全绿（v0.4.2 时是 62）。

## v0.4.1：两个实测出来的时序问题

拿两个真实会话（一棵程序化樱花树、一座体素古建群）回放日志后改的两处：

**1. 计划交付后模型没停步时，不再「事后催办」**

原来的 PHASE 2 只挂在回合收尾的钩子上。樱花树那轮模型写完计划就停了，注入即时（第 5 步）；
但体素那轮模型写完计划一路连做到第 62 步才停，于是「开始执行」的指令在 38 分钟后才送到，
结果是同一份交付被汇报了两遍。

现在会在规划阶段探测计划文件（不依赖工具名，`run_code` 里写文件也算），
只要计划已落地、之后又调用了 ≥2 次工具，就认定它已经在执行：收尾时静默把阶段切到 `executing`，不再注入。
只调用 1 次工具就停的情况仍然照旧续跑。

**2. 「扩大到十倍」这类量级指令会触发重规划**

`scope=auto` 原本只认「≥30 字」或「改/重做/重构…」这类措辞。用户那句
「提高精度和规模，至少扩大到当前的10倍以上」只有 21 字、也不含那些词，于是一个十倍规模的活直接开干，没写计划。

现在阈值降到 `20` 字，词表补了量级与强度类词：扩大 / 扩到 / 放大 / 翻倍 / 倍 / 规模 / 精度 / 全量 / 整体 / 彻底 / 性能 / 升级 / 细化 / 增强。

两条都有回归用例（`test/features.mjs` 的 C5–C7、E6–E7），目前 53 项全绿。

回放那两个真实会话的日志（按原 stop 点驱动收尾钩子），新旧逻辑的差别是：

| 会话 | 旧逻辑 | 0.4.1 |
|---|---|---|
| 樱花树（计划在第 5 步） | 第 5 步注入 PHASE 2 | 第 5 步注入（行为不变） |
| 体素建筑（计划在第 9 步，第 62 步才停） | 第 62 步注入，迟到约 38 分钟 | **不注入**，阶段直接转 `executing` |

## v0.4.0：移除「执行前确认」（人工审批）

`gate`（执行前确认 / 人工审批）整套删掉了，发布版不再有这一项：规划阶段结束就直接进执行阶段，
不再拦写操作、不再弹「执行 / 改计划 / 停止」的确认卡。规划协议、阶段推进、验收产物要求保持不变。

删掉的东西：host 侧 `tools/pre-execute` 与 `tools/post-execute` 两个钩子、`gateActive`、
`approvals` / `gateStrikes`、写动作启发式（`BASH_WRITEISH_RE` / `CODE_WRITEISH_RE`）、
`GATE_DENY` / `PHASE_NEED_APPROVAL`、`clientSeenAt` 活性时间戳；状态 API 里的 `gate` / `gateActive` 字段；
设置页的「执行前确认」开关。

兼容性：旧 `state.json` 里残留的 `gate` 字段会被**静默忽略**（不报错、不迁移，下次保存即消失），无需手工清理；
客户端若仍拿到带 `gate` 的响应也只是无视它。

副作用（如实说明）：会话里不再有「先批准再动手」的停顿，模型写完计划会立刻开始改文件。
要人工把关，请用 DSH 自带的权限模式/审批，而不是本插件的门。

**设置页分区**：设置左侧导航新增「计划模式」一栏，可调强度、生效范围、Max 模式与「仅本会话」，与浮层面板共用同一份状态。

**修复**：勾选「仅本会话」后来回切换档位，面板标题会掉回「全局」。根因是旧实现用
"生效值是否等于全局默认"来判断来源，值一旦回落到默认就删掉本会话行。现在改为显式
`pinned` 语义——勾上就记住这一行（即使值与默认相同），取消勾选才删。

## English summary

The composer panel controls plan mode for each DSH session. Both Light and Assess use the native DSH plan review card when available. The host waits for approval before starting execution. If the native bridge is unavailable, the plugin uses its prompt-based fallback.

The plugin supports the adaptive tool sets in `v3.5` and `v3.5 balance`. File edits can run inside `run_code`, so the fallback tracks the plan file and subsequent tool calls. Settings are stored in `$DSH_HOME/plan-mode-ui/`.
