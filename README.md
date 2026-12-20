<p align="center"><strong>dsh-flash-presets</strong></p>

<p align="center"><strong>中文</strong> | <a href="README.en.md">English</a></p>

<p align="center">
  <a href="https://github.com/LarryE135/dsh-flash-presets/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/LarryE135/dsh-flash-presets?style=flat-square&color=eab308"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm" src="https://img.shields.io/npm/v/dsh-flash-presets?style=flat-square&color=cb3837"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FLarryE135%2Fdsh-flash-presets%2Fbadges%2Fbadges%2Fdownloads.json&style=flat-square"></a>
</p>

# dsh-flash-presets

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）与 DeepSeek V4.1 Flash 的效率套件：以单个 DSH 组合包（`dsh.bundle`）交付**精简 PTC 预设**、**两阶段计划模式**、**`glob` / `grep` 只读并发**与**内置 Windows Bash 工具 `fl_bash`**，不改动宿主源码。

核心思路很直接：自适应混合预设 `lean v3.5`（效率优先）默认 25%、`v3.5 balance`（长文均衡，原 `v3.7`）默认 40% 自动压缩（均保留 20k，支持三档切换与自定义覆写，不覆盖用户手动配置）、裁切冗长工具输出、停用低频工具、用 `run_code` 合并批量调用（两张现役卡均在启用 Computer Use 时直调 `skill` 与 `cua_run_code` 并附 R2b 纠错，无桌面时自动退回纯 PTC；同时在运行时按效率轨与均衡轨无感承接旧 `v3`、`v3.7`、`v3 balance` 等全部历史会话），并在 Windows 上用单文件原生解释器消除 `pwsh` / Git Bash 的冷启动瓶颈。本套件不提升模型能力上限，而是以明显更低的 token 与时间开销完成模型能力范围内的工程任务。

> 当前版本：v0.4.3 · 预设 `lean v3.5` / `v3.5 balance`（旧 `v3` / `v3.7` / `v3 balance` 隐藏并由运行时别名双轨无感承接） · 计划模式 `plan-mode v1`（1.0.0）· 要求 DSH `>=0.2.1-rc.5`（缺少混合工具注册表时自动使用宿主原生 PTC）。CI 覆盖 `0.2.1-rc.5`、`0.2.2-rc.1`、`0.2.2-rc.3`、`0.2.2-rc.5`、`0.2.3-alpha.4`、`0.3.0-alpha.1`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`。不设上限不代表所有版本都经过实测。
> Windows x64 内置 [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10)。两个现役 Flash 预设默认只向模型提供 `fl_bash` 作为 Shell。需要原生 `pwsh` 时可用 `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 恢复双 Shell。降级到 0.4.2 前，先将使用 [`lean v3.5` / `v3.5 balance`](docs/lean-v3.7-hybrid.md) 的会话切回旧包支持的预设。
>
> **安装版本提示**：请**写死精确版本号**（`github:LarryE135/dsh-flash-presets#v0.4.3` 或 npm 上架后的 `dsh-flash-presets@0.4.3`）。不要用 `^0.3` 范围（可能解析到误发且已 `deprecate` 的 `0.3.3`）；也不要装 `0.2.5`（在 DSH `0.2.2-rc.1` 上无法新建会话，#19）。若新版本刚发布不足 24 小时，pnpm 11 默认的 `minimumReleaseAge` 冷却可能让裸包名回落到上一版，如遇到这种情况请用 GitHub 标签或 Release 附件。

---

## 目录

- [一张插件卡里有什么](#一张插件卡里有什么)
- [快速安装与验证](#快速安装与验证)
- [实测数据](#实测数据)
- [核心组件详解](#核心组件详解)
- [运行时组件开关](#运行时组件开关)
- [从旧版本升级](#从旧版本升级)
- [适用场景、排查与已知限制](#适用场景排查与已知限制)
- [开发与校验](#开发与校验)
- [版本历史](#版本历史)

---

## 一张插件卡里有什么

组合包在 DSH 插件页提供 **4 个组件**（GUI 预设列表仅展示 `lean v3.5` 与 `v3.5 balance` 两张现役卡；旧 `v3`、`v3.7`、`v3 balance`、`v3.6` 及更早历史 ID 已隐藏并由运行时别名按效率轨 / 均衡轨无感承接）。

| 组件 | 行 ID | 默认状态 | 作用 |
|---|---|---|---|
| **精简·混合 v3.5（lean-v3.5）** | `preset-flash-lean-ptc-v3-5` | 开启（默认预设） | 效率优先（默认 `0.25` / 20k）：13 条规则保留 `3+` 批量折叠 + 自适应混合工具（无桌面自动退回纯 PTC）+ R2b 纠错 |
| **精简·混合 v3.5 balance（自适应 + R2b）** | `preset-flash-lean-ptc-v3-5-balance` | 开启（原 `v3.7`） | 长文均衡（默认 `0.40` / 20k）：自适应混合工具（有桌面时直调 `skill`/`cua_run_code`，无桌面自动退回纯 PTC）+ R2b 纠错 |
| **Flash 精简预设（运行时）** | `flash-presets` | 开启（交付门默认关） | `glob`/`grep` 只读并发、计划模式、前缀缓存稳定、Windows Shell 隔离、自适应混合提示与 R2b 纠错、旧预设 ID 双轨兼容（`v3` 等 → `v3.5`，`v3.7`/`v3 balance`/`v3.6` → `v3.5 balance`）、交付门 |
| **fl-bash（Windows Bash）** | `fl-bash` | **Windows x64 默认开启** | 内置 `flash-sh.exe`（约 1.9 MB），为 Windows x64 提供无需 Git Bash/WSL 的 `fl_bash` 工具；其他平台优雅跳过 |

> **Profile 级运行时生效范围**：以下两项对目标 profile 生效，不仅限于本包预设——`glob`/`grep` 只读并发（`DSH_FLASH_PRESETS_CONCURRENCY=0` 可关）、旧预设 ID 内存兼容层（`DSH_FLASH_PRESETS_ALIAS=0` 可关）。另含两项低开销上下文瘦身（`tool-skill.catalogDescriptionMaxLength: 60` 与关闭两项 DeepSeek 专用上报）。

---

## 快速安装与验证

### 方式一：通过 DSH 插件管理器安装（推荐）

以下三种方式任选一种（组合包已包含 `lean v3.5`、`v3.5 balance` 自适应混合预设、旧预设双轨兼容、计划模式与 `fl-bash`）。Windows 从 0.4.2 或更早版本升级时，请先完全退出使用该配置的 DSH 并等待旧 Shell 进程退出。

```console
# 从 GitHub 标签安装
dsh plugin --profile web add github:LarryE135/dsh-flash-presets#v0.4.3

# 或下载 Release 的 .tgz，在文件所在目录运行，安装后请保留该文件
dsh plugin --profile web add ./dsh-flash-presets-0.4.3.tgz

# 或在 npm 上架 0.4.3 后，锁定精确版本安装
dsh plugin --profile web add dsh-flash-presets@0.4.3
```

- `--profile` 通常为 `web` 或 `desktop`（在桌面端 GUI 的「插件 → 添加插件」输入相同包名或 GitHub 地址即可；`headless` 下预设不激活，`acp` 未验证）。
- **DSH `0.2.3-alpha.4`**：安装 0.4.0 请用 npm 包（`<0.2.4-0`），GitHub 标签 `v0.4.0` 仍要求 `<0.2.3-0`。
- **DSH `0.3.0-alpha.1` 及以上**：推荐安装 [0.4.3](https://github.com/LarryE135/dsh-flash-presets/releases/tag/v0.4.3) 或更高版本，无需 `allow-version`。这些宿主版本要求 Node `^24.22.3` 或 `>=26.13.1`。
- **生效方式**：`web` profile 刷新页面即生效；`desktop` profile 需**完全退出并重启桌面端**（补丁层仅在启动时读取）。

### 方式二：离线或脚本安装（仅预设行）

从 [Releases](https://github.com/LarryE135/dsh-flash-presets/releases) 下载压缩包或克隆 tag（DSH 0.1.7 起采用插件行补丁层；更早的 `< 0.1.7` 目录式布局已于 0.2.6 移除）：

```bash
git clone --depth 1 -b v0.4.3 https://github.com/LarryE135/dsh-flash-presets.git
cd dsh-flash-presets
bash scripts/install.sh --profile web            # Windows：scripts\install.ps1 -Profile web
```

- 脚本只向 `cordis.patch.yml` 写入一个托管块（默认只写 `v3.5` 并自动切回原生 PTC，升级时保留已有的 `v3`、`Balance` 和 `v3-lite` 兼容行），写入前自动备份并清理历史备份；附加 `--with-runtime`（PowerShell 为 `-WithRuntime`）可一并写入 profile 级 `ptc-runtime: persistent-in-memory`。
- 计划模式、旧 ID 兼容层、`glob`/`grep` 并发与 `fl-bash` 仅随插件卡提供。
- **两条路径二选一**：已用脚本安装过又想换插件卡，请先 `--uninstall`（否则同预设会出现两张卡；脚本检测到已装插件卡会默认以 `exit 4` 拒绝叠加）。

### 验证安装

```bash
dsh --profile web --dump-config | grep -c 'id: preset-'           # 宿主内置 + 本包 2 张（v3.5 与 v3.5 balance）
dsh --profile web --dump-config | grep -c '^- id: flash-presets$' # 期望 1
dsh --profile web --dump-config | grep -c '^- id: fl-bash$'       # 期望 1
node scripts/doctor.mjs --profile web                             # 版本 / 重复行 / !!js / YAML / 完整性一站式体检
```

> 使用插件管理器安装时，体检脚本位于 profile 内：`node ~/.dsh/profiles/web/node_modules/dsh-flash-presets/scripts/doctor.mjs --profile web`。

### 更新与卸载

- **更新**：使用精确版本号安装后，`dsh plugin update` 不会自动跨版本漂移；升级时直接再次执行 `dsh plugin --profile web add dsh-flash-presets@<新版本>` 即可。
- **卸载**：

```console
dsh plugin --profile web remove dsh-flash-presets   # 插件管理器安装
bash scripts/install.sh --uninstall --profile web   # 脚本安装（Windows：scripts\install.ps1 -Uninstall）
```

---

## 实测数据

所有数字均附带测试条件与样本规模；不同基准题集不可跨表直接对比绝对值。

### 一、DSH-Bench 端到端效率（110 题 × 6 遍，四臂对照）

同一套题、同一模型、同一题序（每臂 660 次作答，净耗时已扣除启动与排队）：**切换到 `lean-v3` 无可测出的正确率损失，同时显著降低 token 与净耗时**。

![四臂正确率（总正确率 / 编程 / 知识 / 长任务 / 办公，轴从 60 起）](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-dsh110-accuracy.webp)

| 配置 | 总正确率 | Token | 相对标准 | 单答费用 | 净耗时 |
|---|---:|---:|---:|---:|---:|
| 标准 | 84.1% | 12,863 万 | — | ¥0.0805 | 12.2 h |
| 原生 PTC | 85.0% | 9,800 万 | −23.8% | ¥0.0724 | 11.1 h |
| **lean-v3 · Windows** | **84.1%** | **8,377 万** | **−34.9%** | **¥0.0634** | **9.8 h** |
| **lean-v3 · WSL** | **84.8%** | **6,308 万** | **−51.0%** | **¥0.0551** | **7.0 h** |

![四臂净作答耗时（均值 / 中位 / 每答对）](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-dsh110-time.webp)

![四臂 token 构成与费用（缓存读取 / 未缓存输入 / 输出）](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-dsh110-token.webp)

读数口径：

- 五个分项（总正确率 / 编程 / 知识 / 长任务 / 办公）差距均在 **±4 分以内**，0.1 分级波动处于噪声区间，结论为「无明显掉点」而非「变强」。
- 与 **原生 PTC** 相比才能剥离工具面红利、衡量预设净效果：token 再降 **−14.5%（Windows）** / **−35.6%（WSL）**；对外引用优先取更保守的 Windows 列。
- 本题集（110 题 × 6 遍）不同于 [`dsh-bench`](https://github.com/LarryE135/dsh-bench) v1 的 160 题或早期 `n = 3` 小样本；完整折算与复现命令见 [DSH-Bench 四臂对比归档](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md)。

### 二、Windows Shell 实测性能：`fl_bash` vs Git Bash vs `pwsh`

Windows 版 DSH 默认只有 `pwsh`，模型不仅对 Bash 语法更熟悉，每次工具调用还要承受 PowerShell 或 Git Bash 登录壳的高冷启动开销。随包内置的 `fl_bash`（Rust 单文件 `flash-sh.exe` + 预热待命池 `--standby`）在 Windows 实机上的基准对比如下：

#### 1. 启动耗时与内存占用

| Shell | 冷启动 | 最小 | 启动内存 | `grep` 23MB 峰值 |
|---|---:|---:|---:|---:|
| **`fl_bash`** | **14.4 ms** | **12.5 ms** | **5.3 MB** | **5.6 MB** |
| `cmd.exe` | 14.3 ms | 13.0 ms | — | — |
| `gitbash -c` | 49.5 ms | 44.6 ms | 11.1 MB | — |
| `pwsh -NoProfile` | 350.6 ms | 335.3 ms | 80.7 MB | 265.2 MB |
| `gitbash -lc` | 385.4 ms | 354.5 ms | 13.2 MB | 13.3 MB |

#### 2. DSH 工具层实际等待耗时（端到端，ms）

经过真实 DSH 工具管线调度（`fl_bash` 命中预热待命池最低仅 **3 ms**）：

| 任务 | `fl_bash` 工具 | `gitbash`（经 `pwsh` 工具） | `pwsh` 工具 |
|---|---:|---:|---:|
| `echo` | **39**（min **3**） | 871 | 559 |
| `grep` 23MB | **24** | 886 | 1679 |
| `find` 3000 文件 | **114** | 937 | 607 |
| `git log` 50 条 | **61** | 964 | 666 |

#### 3. 12 项负载单次调用中位耗时（ms）

| 负载 | `fl_bash` | `gitbash -c` | `gitbash -lc` | `pwsh` | `fl` vs `gitbash -lc` | `fl` vs `pwsh` |
|---|---:|---:|---:|---:|---:|---:|
| 空命令 | **14.4** | 49.5 | 385.4 | 350.6 | **26.8×** | **24.3×** |
| `grep -c` 23MB | **33.8** | 84.0 | 410.3 | 1499.6 | **12.1×** | **44.4×** |
| `wc -l` 23MB | **33.2** | 99.2 | 424.8 | 2543.4 | **12.8×** | **76.6×** |
| CSV 求和 30 万行 | **102.1** | 110.7 | 476.8 | 1631.1 | **4.7×** | **16.0×** |
| 排序 10 万整数 | **30.4** | 138.6 | 469.6 | 844.4 | **15.4×** | **27.8×** |
| 递归找 3000 文件 | 121.0 | **113.9** | 466.6 | 379.9 | **3.9×** | **3.1×** |
| `git log` 50 条 | **72.3** | 126.9 | 496.5 | 419.5 | **6.9×** | **5.8×** |
| shell 循环 1 万次 | **18.4** | 98.5 | 418.6 | 301.9 | **22.8×** | **16.4×** |
| `base64` 23MB | **80.4** | 122.9 | 454.3 | 305.5 | **5.7×** | **3.8×** |
| `cat` 23MB 计字节 | **23.3** | 101.7 | 475.6 | 364.5 | **20.4×** | **15.6×** |
| `sed` 替换 30 万行 | **45.8** | 259.2 | 570.1 | 3145.0 | **12.4×** | **68.7×** |
| 启动 python 子进程 | **60.0** | 94.5 | 431.7 | 364.5 | **7.2×** | **6.1×** |

<details>
<summary>展开查看：扣掉启动后的净工作耗时（ms）</summary>

| 负载 | `fl_bash` | `gitbash -c` | `gitbash -lc` | `pwsh` |
|---|---:|---:|---:|---:|
| `grep` 23MB | **19.4** | 34.5 | 24.9 | 1149 |
| `wc` 23MB | **18.8** | 49.7 | 39.4 | 2193 |
| CSV 求和 | 87.7 | **61.2** | 91.4 | 1280 |
| 排序 10 万 | **16.0** | 89.1 | 84.2 | 494 |
| `find` 3000 | 107 | **64.4** | 81.2 | 29.3 |
| `git log` | **57.9** | 77.4 | 111 | 69 |
| 循环 1 万 | **4.0** | 49.0 | 33.2 | ≈0 |
| `base64` 23MB | **66.0** | 73.4 | 68.9 | ≈0 (.NET) |
| `cat` 23MB | **8.9** | 52.2 | 90.2 | 13.9 (.NET) |
| `sed` 30 万行 | **31.4** | 209.7 | 184.7 | 2794 |

</details>

---

## 核心组件详解

### 1. 两个现役精简预设与四套省 Token 机制

| 机制 | 作用时刻 | 设置 | 效果 |
|---|---|---|---|
| **轮次压缩** | 上下文存量过大时 | `v3.5` 默认 0.25，`v3.5 balance` 默认 0.40，均保留 20000，支持 `eager` / `late`（`0.9`） / `off` 三档及自定义覆写（优先保留用户手动配置） | 常规任务低峰值运行，超长会话可按需切 `late`（0.9）保前缀缓存与 `maxOverflowRetries` 溢出救援 |
| **工具输出裁剪** | 工具结果进入上下文时 | 阈值 8192，保留头 4096 / 尾 1024 字符 | 防止单条大输出撑爆上下文 |
| **停用低频插件** | 组装系统提示时 | 6 个低频插件 `disabled: true` | 减少固定 tool schema 提示开销 |
| **行为纪律** | 模型每一步决策时 | `lean v3.5` 与 `v3.5 balance` 各 13 条（`v3.5` 保留规则 7 的 3+ 批量折叠并补充混合工具分隔） | 引导廉价探测、批量调用、增量改写、一次验收即交付 |

| 预设 | ID | 规则 | 压缩 | 定位 |
|---|---|---:|---|---|
| **精简·混合 v3.5（lean-v3.5）** | `flash-lean-ptc-v3-5` | 13 | `0.25` / 20k（可配 `late` 0.9 / `off`） | **默认**。效率优先（原 `lean-v3` 升级版）：保留 3+ 批量折叠与 0.25 压缩，接入自适应混合工具与 R2b 纠错（无桌面退回纯 PTC） |
| **精简·混合 v3.5 balance（自适应 + R2b）** | `flash-lean-ptc-v3-5-balance` | 13 | `0.40` / 20k | **长文均衡**（原 `v3.7`，仅组合包提供）：启用 CUA 时直调 `skill`/`cua_run_code`，无 CUA 时自动退回纯 PTC；详见 [自适应混合工具说明](docs/lean-v3.7-hybrid.md) |

**旧预设兼容与收束**：旧效率预设 `flash-lean-ptc-v3`（及更早 5 个历史 ID）由 `lib/preset-alias.js` 在内存中无感映射至 `flash-lean-ptc-v3-5`；原 `flash-lean-ptc-v3-7`、`flash-lean-ptc-v3-balance` 及过渡候选 `v3.6` 映射至 `flash-lean-ptc-v3-5-balance`（目标不可用时回落 `v3.5`），均从 GUI 预设列表与插件页隐藏、不改写任何会话文件。早期历史实测归档仍保留于 [早期 v3.5 实验记录](docs/lean-v3.5.md) 与 [v3.6 交叉测试](docs/lean-v3.6-crossover.md)。

要使用各卡默认阈值，请留空共享阈值和档位。显式 `eager` 或 `default` 会让两张卡都采用 0.25。跨设备使用时先升级所有客户端，再选 `v3.5` / `v3.5 balance`。自适应混合运行时（`dsh-flash-presets/hybrid`）与 `v3.5 balance` 随组合包提供；脚本式纯 YAML 安装默认写入 `v3.5` 并自动切为原生 PTC。

> 逐项源码原理见 [技术文档 · 省 token 的四套机制](docs/技术文档-省token四机制.md)。相对官方 PTC 预设，本包默认移除了 `time-context`（无当前日期时间）与 `tool-schedule`（无定时任务），并将 6 个低频插件（`tool-plugin-manager` / `tool-workflow` / `tool-ralph` / `workflow-ptc` / `tool-subagent-codex` / `tool-subagent-claude-code`）设为 `disabled: true`。

### 2. `fl-bash`：Windows x64 内置 Bash 工具（默认开启）

**Shell 隔离**默认在 Windows x64 的两个现役 Flash 预设（`v3.5` 与 `v3.5 balance`，含经别名挂载的旧会话）生效。组合包或独立组件成功注册 `fl_bash` 后，DSH 从这些会话的 `run_code` 工具列表中移除继承的 `pwsh`、`pwsh7`、`powershell` 和 `powershell7`。执行守卫也会拒绝这些名字的直接调用。其他预设、文件工具、审批和沙箱规则保持原样。

**恢复双 Shell** 时，用 `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 启动 DSH，或将 `flash-presets` 行的 `config.preferFlBash.enabled` 设为 `false` 并重启。环境变量优先，`1` 开启隔离，`0` 关闭隔离。沿用 rc.2 的开关名和显式关闭设置，旧会话的偏好提示会撤回。升级后建议新建会话，避免旧消息中的 PowerShell 示例影响判断。

若组件未注册或已卸载，会话保留宿主原有的 Shell。单独限制 `fl_bash`、命令失败或审批被拒均不会开放 PowerShell，也不会自动重放命令。隔离只作用于 DSH 工具。它不会阻止脚本或其他程序启动 PowerShell 子进程。仅用脚本导入预设 YAML 时没有组合包的运行时限制。

- **零外部依赖**：`lib/fl-bash.js` 与 `vendor/win32-x64/flash-sh.exe`（约 1.94 MiB，单文件 Rust 实现，内置 coreutils / `grep` / `sed` / `awk` / `jq` / `diff` / `find` / `xargs`，源码开源于 [`LarryE135/fl-bash`](https://github.com/LarryE135/fl-bash)）随本包发行，不占用 `bash` / `pwsh` / `run_code`。
- **平台行为**：仅在 Windows x64 上注册 `fl_bash`；macOS / Linux / Windows ARM64 上优雅跳过并仅打印一行 info 日志。与独立安装的 `fl-bash` 包共存时由协调器保证只注册一次（本包优先）。
- **安全边界（重要）**：有 DSH 沙箱（`ctx.sandbox`）时，`fl_bash` 每次执行都经 `ctx.sandbox.confine` 包进与原生 pwsh / bash 相同的文件沙箱（只读 / 工作区可写 / 完全访问三档语义一致），审批也对齐原生：被沙箱拒绝后模型带 `sandbox_permissions` 重试才问（只允许一次、不记忆）；比原生多两类每次问：写工作区内会被当代码执行的路径（`.git/`、`package.json`、`.npmrc`、`.env*`、`*.ps1`/`*.sh` 等；`sh -c`、内联解释器、`env`/`xargs` 包着的写这类写目标看不出来的也算），以及强推 / 删远端分支 / 发布类命令（`npm publish`、`cargo publish`、`gh release create` 等）。关闭沙箱：`sandbox: off` 或 `DSH_FL_BASH_SANDBOX=0`。**沙箱不可用时**自动退回下面的按命令审批（绝不无审批地在沙箱外跑），此时 `fl_bash` 运行于 DSH 文件沙箱之外，以当前用户权限执行命令：
  - 默认 `approval: "sandboxed"`：非「完全访问」会话每次按命令类别请求审批，审批失败即拒绝执行（fail-closed）；
  - 纯只读命令（`ls`/`cat`/`grep`/`find`（无 `-exec`/`-delete`）等，命令行上的文件都在工作区内）免审批（`jq` 默认走 PATH，不在其列）；其余安全命令按命令名记忆，会话内批准过的命令名与特征（`|`；`>`/`&` 绑定到命令名，批准 `echo … > f` 不让 `cat` 借用）不再问（git 只有只读子命令如 `status`/`log`/`diff` 共用一个名字，`commit`/`add`/`checkout` 等按子命令分别记，`git lfs` 按 lfs 子命令分别记（`install`/`uninstall`/`update`/`migrate` 除外），改 hook/config/refs 的与不认识的子命令、别名、`git flow` 每次都问），但危险命令（写 `.git/`、`package.json`、`.npmrc`、`.env*`、`conftest.py`、`*.ps1`/`*.sh` 等会被当代码执行的路径，`tar`/`unzip` 解包，`rm -rf`、跨工作区写/符号链接逃逸、UNC/Windows 设备名、`bash -c`/`eval`/`source`/`. 脚本`/解释器内联执行、`tar`/`git` 危险选项、修改 `PATH`/`NODE_OPTIONS` 等敏感变量、以及分类器无法解析的复杂语法）**每次都必须单独确认**（403 条对抗回归用例 + 74 条只读/记忆绕过用例 + 165 条跨命令借用/敏感写/解包/git 子命令/点号执行用例持续守卫；敏感路径按命令行上看得到的写目标检查，细节见插件 README）；
  - 子进程自动剥离 `*KEY*` / `*PASSWORD*` / `*PASSWD*` / `*SECRET*` / `*TOKEN*` / `*CREDENTIAL*` / `*COOKIE*` / `*JWT*` / `*OAUTH*` / `*_PASS` / `*_PWD` / `*_PAT` / `*_AUTH`（保留 `GIT_AUTHOR_*`）与前缀 `DSH_*` / `AWS_*` / `GITHUB_*` / `GH_*` / `NPM_CONFIG_*` / `YARN_NPM_*` / `AZURE_DEVOPS_*` 以及含凭据的 URL 环境变量；
  - 完整说明与已知差异见 [`plugins/flash-sh/README.md`](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md) 与 [SECURITY.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/SECURITY.md)。
- **关闭方式**：在插件页关闭 `fl-bash` 开关，或在 `cordis.patch.yml` 写入 `- id: fl-bash` + `config: { enabled: false }`，或设置环境变量 `DSH_FL_BASH=0`（旧名 `DSH_FLASH_SH=0` 仍兼容）。

### 3. `run_code` 运行时优化

- **PTC 执行模式跟随宿主和用户配置**：组合包和独立计划模式插件均不再设置 `ptc-runtime.executionMode`。DSH `0.2.2-rc.5` 默认 `per-call`；`0.2.3-alpha.4` 和 `0.3.0-alpha.1` 默认常驻，允许跨调用重声明。旧版常驻 REPL 可能因顶层 `const` 重名而重试。纯净 `0.3.0-alpha.1` 也观察到归档后进程仍在；不需要常驻时可手动设为 `per-call`。
- **`glob` / `grep` 只读并发**：宿主已有并发声明时保留原值；旧版缺失时补标。仅通过 PTC 暴露的工具只读探测，不改写。启动日志示例：

```text
[tool-concurrency] v0.4.3 生效｜targets=glob,grep｜sweep=500ms｜witness=glob=true grep=true｜scopes=1
```

> **从旧版升级**：重启 DSH 后，随包的强制常驻设置不再生效；用户手写配置和 `--with-runtime` 写入的托管块不会被删除。要撤销后者，在脚本目录的上一级运行 `node scripts/tune-runtime.mjs --revert --profile web`（按需替换 `web`），再重启。`DSH_FLASH_PRESETS_CONCURRENCY=0` 只关闭只读并发，与 PTC 进程是否常驻无关。

### 4. 计划模式（`plan-mode v1`，1.0.0）

位于输入框左侧的阶段图标与面板，支持三档独立切换：

- **`off`（关闭，默认）**：不介入；切到关闭时会立即收回本插件开启的原生计划模式（用户手动 `/plan` 开启的保留不动，可输入 `/plan off` 退出）。
- **`light`（轻量）**：桥接 DSH 原生计划评审卡，批准后按模型默认方式执行。
- **`assess`（研判）**：桥接原生只读计划模式并叠加精简研判协议——先只读调研并直接回答可行性、实现难度、阻塞点与方案权衡，再通过原生 `ask_user_question` 提问卡澄清关键选择；纯探讨/可行性评估请求不会越过对话直接调 `exit_plan_mode` 开工，待用户确认推进方向并批准计划后由原生流程直接交接执行（不再额外插入合成 `PHASE 2` 催办消息；旧配置里的 `tier: "full"` 读取与提交时均自动迁移为 `assess`）。
- **关键机制**：
  - **生效范围（`scope`）**：`auto`（默认，首轮必规划，后续任务明显变化时重规划）/ `always`（每回合必规划）/ `first`（仅首轮）；需要规划时优先使用原生计划评审卡。
  - **未桥接时的兜底（#109）**：`light` / `assess` 只有检测到本轮计划产物才可能自动转执行。检测到末尾提问、等待确认或已交付时不再催办。计划提醒标记为 `plan-mode-ui`，不代表用户批准。
  - **自动批准（`autoApprove`）**：可选跳过人工点击批准，命中时图标播放触发动效（v1.1 字形），且不会误放行普通 `ask_user_question` 提问；在 **研判（`assess`）** 模式下采用条件自动批准——仅在本轮研判周期内发生过实质提问作答或助手研判后的用户跟进确认时才自动批准 `exit_plan_mode`，模型首轮跳过提问直接提交的计划仍退回人工评审卡（且 `#29` 超时守卫同步保持生效）。
  - **PTC 10 分钟评审守卫（#29）**：自动拦截 PTC 下调用 `exit_plan_mode` / `ask_user_question` 却未给 `timeoutMs >= 600000` 的 `run_code`（`DSH_FLASH_PRESETS_REVIEW_GUARD=0` 可关）。
  - **前缀缓存稳定化（#100 / #104）**：将原生 `plan:policy` 从 `system` 迁出到追加式 `runtime-context`（`<system-reminder>`，支持 `includeRuntimeContext=false`），将 `TODO SYNC` 与研判协议统一为恒定单版本、把滞后提醒改由 `agent/pre-step` 追加投递，并把 `plan-mode:protocol`（10211）与 PTC `tools:sdk` 中的 `exit_plan_mode` 后置到末尾，使长会话进出计划模式及 todo 提醒时 `system` 提示词零变动，保住工具目录与历史 `messages` 前缀缓存（`DSH_FLASH_PRESETS_PROMPT_CACHE=0` 或 `promptCache: { enabled: false }` 可关）。
  - **无头 / 自动化**：设 `DSH_PLAN_MODE_UI_HEADLESS=off` 完全静默禁用计划模式；设 `prompt` 仅注入文本不桥接评审卡。
  - **宿主身份鉴权**：`/api/plan-mode/*` 与 `/api/flash-presets/core` 的读写均先经 DSH 宿主 `connection` 验证已授权 `owner` 身份（DSH `0.2.1-rc.5`–`0.2.2-rc.5` 走 `connection.admit` / `requestRejection`，对 DSH `0.2.3+` 提供路由 `auth: "required"` + `owner` peer 校验；未认证 401、非 owner 或跨源 403、缺少认证服务 503 fail-closed），再辅以 `Sec-Fetch-Site` / `Origin` 与写操作 `x-plan-mode-client: 1` 检查；局域网或自定义主机名访问请按 DSH 原生方式在 `client-connection` 的 `trustedHosts` 中配置。

#### 在 Web 里查看效率与验收

在已加载的对话里点输入框旁的计划图标，选择「效率」或「验收」。即使计划档位是「关闭」也可以查看。两个页面共用一次快照，点「刷新」更新，不会给模型追加消息或重跑命令。

- **效率**按当前会话汇总用量、缓存命中、工具耗时、PTC 子调用、连续失败、压缩和裁切后疑似重读。展开「运行配置与来源」可核对 PTC 模式、并发声明和各项压缩设置。优先显示宿主实际值，只能取得预设解析值时会注明。
- **验收**优先展示本轮已批准计划的验收列表，缺少列表时显示本轮任务清单。把独立命令写成 ``- 运行 `npm test` ``。只有匹配到这条命令的本次前台执行且宿主报告正常退出码 0，才会标为「命令已验证」。模型勾选只表示「模型标记完成」。

仅按需读取当前分支最近 20,000 条自有事件，不扫描归档或上传数据。退出码证据只保存在内存中，重启后不会根据输出猜测成功。

### 5. 旧预设 ID 兼容层与交付门

- **旧会话兼容层（`alias`）**：原 `v3.7`、`Balance` 和 `v3.6` 优先映射到 `v3.5 balance`（不可用时回落 `v3.5`）。原 `v3` 及更早 5 个历史 ID（`flash-lean-ptc-v3`、`flash-lean-ptc-v3-lite`、`flash-lean-ptc-v1`、`flash-lean-ptc-v2`、`flash-lean-ptc`、`flash-lean`）均在内存中映射到 `flash-lean-ptc-v3-5`（规则不同项标 `rulesDiffer: true`，首次命中写提示日志），**绝不扫描或改写 `sessions/`**。原理见 [预设 ID 契约与升级](docs/预设-id-契约与升级.md) 与 [`presets/legacy-preset-map.json`](presets/legacy-preset-map.json)。
- **交付门（`deliveryGate`，默认关闭）**：开启后在回合收尾自动执行工作区内的 `verify.ps1`（Windows 优先）或 `verify.sh`（Linux/macOS 优先），仅限工作区 `realpath` 内脚本；未通过则回灌退出码与日志尾部促使模型继续修复（默认最多 2 轮）。开启方式：配置 `deliveryGate.enabled: true` 或设环境变量 `DSH_DELIVERY_GATE=1`。

---

## 运行时组件开关

在 `~/.dsh/profiles/<名称>/cordis.patch.yml` 中按需覆写（只写要改的段即可，环境变量优先级高于配置）：

```yaml
- id: flash-presets
  config:
    toolConcurrency: { enabled: true }   # glob/grep 只读并发（env: DSH_FLASH_PRESETS_CONCURRENCY=0）
    alias:           { enabled: true }   # 历史 preset id 兼容（env: DSH_FLASH_PRESETS_ALIAS=0）
    planMode:        { enabled: true }   # 计划模式宿主；todoSync / lagTurns 亦写在此处
    promptCache:     { enabled: true }   # 计划模式前缀缓存稳定器（env: DSH_FLASH_PRESETS_PROMPT_CACHE=0）
    preferFlBash:    { enabled: true }   # Windows x64 隔离 PowerShell 工具（DSH_FLASH_PRESETS_PREFER_FL_BASH=0/1）
    hybridGuidance:  { enabled: true }   # v3.5 / v3.5 balance 按需桌面示例与 R2b 工具纠错（env: DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0）
    compaction: {}                       # 自动压缩（v3.5 默认 0.25，v3.5 balance 默认 0.40，均保留 20k；留空优先尊重顶层 compaction-basic 手动配置；env: DSH_FLASH_PRESETS_COMPACTION=eager|late|off、_RATIO、_RETAIN）
      # mode: eager                      # 可选：eager（显式指定 0.25）| late（0.9 兜底，保溢出救援）| off（仅 /compact）
      # thresholdRatio: 0.8              # 可选：显式覆盖压缩触发比例 (0, 1]
      # retainTokens: 20000              # 可选：显式覆盖保留尾预算
      # auto: false                      # 可选：显式开关自动压缩（会连带关闭 maxOverflowRetries 溢出救援）
    deliveryGate:    { enabled: false }  # 交付门（env: DSH_DELIVERY_GATE=0/1）；maxRounds / scripts / timeoutMs

- id: fl-bash
  config:
    enabled: true                        # Windows x64 Bash 工具（env: DSH_FL_BASH=0）
    approval: sandboxed                  # sandboxed | read-only | off
    approvalMemory: session              # session | off（同类安全命令会话内免重复确认；危险命令每次必确认）
    sandbox: auto                        # auto | off（0.3.5 起默认进 DSH 沙箱；off = 退回按命令审批；env: DSH_FL_BASH_SANDBOX=0/1）
```

> **升级不丢配置（#101）**：**请勿手工修改 `node_modules/dsh-flash-presets/` 下的文件**——`dsh plugin update` 会整目录覆盖它们。请统一把自定义调参写入 `~/.dsh/profiles/<名称>/cordis.patch.yml` 的 `- id: flash-presets` 段或使用环境变量；若检测到包内文件被手工改过，启动日志与 `node scripts/doctor.mjs --profile <名称>` 会给出告警，升级前可用 `--backup-local-edits` 一键备份改动。
>
> 0.3.2 及以前按旧行 ID（`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate` / `flash-sh`）写的覆盖升级后仍会被自动读回换算并打印日志提示；若只需关闭计划模式，请设 `planMode: { enabled: false }`，**不要关闭整行 `flash-presets`**（否则会连带关闭旧会话兼容与并发优化）。

---

## 从旧版本升级

- **预设 ID**　现役卡为 `flash-lean-ptc-v3-5`（默认）和 `flash-lean-ptc-v3-5-balance`（仅组合包）。别名层双轨兼容 9 个旧 ID（`v3` 等 → `v3.5`，`v3.7`/`balance`/`v3.6` → `v3.5 balance`）。若要保留 `v1` / `v2` / 旧 `v3` 原规则，可在 profile 补丁中添加对应行。
- **脚本安装无别名层**：若旧补丁中含 `flash-lean-ptc-v3`、`flash-lean-ptc-v3-lite` 或 `flash-lean-ptc-v3-balance`，`merge-presets` 会自动保留 `order: 99` 的兼容行；引用更早历史 ID 的旧会话建议改用插件卡安装。
- **0.3.2 → 0.3.4 变更**：插件页由 6 个组件简并为 4 个；旧行 `plan-mode-ui` / `flash-presets-alias` 上曾写过 `config.enabled: false` 的，0.3.4 起会真实生效（不想关闭请删去该项）。
- **已卡在计划模式里的旧会话（#45）**：0.3.4 之前开启的计划模式没有落盘归属记录，升级后在该会话中执行一次 `/plan off` 即可恢复，后续不再复发。
- 若曾单独安装 `dsh-plan-mode-ui`，请先 `dsh plugin remove dsh-plan-mode-ui` 以免重复注入；若同时装过旧版 `dsh-flash-sh`，也建议移除改用本包内置 `fl-bash`。

---

## 适用场景、排查与已知限制

**适合**：目标与验收标准明确的编程/脚本/数据处理/文档交付任务、长会话、在意 token 费用与 Windows 命令行延迟的用户。
**不适合**：超出模型能力上限的竞赛难题（标准模式更稳，见 [实测证据](docs/实测证据.md)）、依赖 `time-context`/定时任务/对话内装插件的工作流、DSH `< 0.2.1-rc.5` 或未经验证的非 Flash 模型。

### 常见排查

先跑诊断再判断：

```bash
node scripts/doctor.mjs --profile web --all
node scripts/diag-preset-load.mjs --profile desktop
```

**桌面版启动报 `failed to parse overlay`（[#124](https://github.com/LarryE135/dsh-flash-presets/issues/124)）**

若错误指向 `cordis.patch.yml` 第一行第 4 列，先运行 `node scripts/doctor.mjs --profile desktop`。DSH 0.3.0-rc.1 解析以 UTF-8 BOM 紧接 `- id:` 开头的文件时会报此错。确认检测到 BOM 后，完全退出 DSH，再运行 `node scripts/doctor.mjs --profile desktop --fix-bom`。该命令会在同目录备份原文件，只去除开头的 BOM，保留注释、换行和自定义配置。已用插件卡安装时不需要再跑 `install.ps1`。脚本安装在写入前校验候选配置。校验失败会保留原文件及其 BOM。若缺少 `js-yaml`，安装器会明确提示跳过 YAML 校验。

**桌面版异常退出，日志最后出现 `[preset-alias]`（[#125](https://github.com/LarryE135/dsh-flash-presets/issues/125)）**

[DSH Desktop 0.2.2-rc.2](https://github.com/deepseek-ai/deepseek-harness/blob/ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c/apps/desktop/src/host-process.ts#L226-L264) 会在非零退出码后附上最近的标准错误输出。旧版首次转换历史预设时会向该通道写入规则差异提示。该提示只能说明用到了兼容映射，不能定位进程退出原因。新版将正常提示改用 `info`，保留挂载失败警告。

在应用日志目录找到同一时刻的 `crash-*-host.log`，将下面的示例路径换成实际文件。可在仓库或已安装的新版插件目录运行，DSH 无需启动。

```bash
node scripts/diag-preset-load.mjs --crash-log "C:/logs/crash-2026-01-01T00-00-00-000Z-host.log"
```

命令只读指定的一个文件（最多 2 MiB）。反馈时可只贴输出的 JSON，里面没有路径、会话 ID 或日志原文。`exitCode` 列出同一个 32 位退出码的三种写法，`null` 表示未识别到退出码。`markers` 只记录[宿主错误和诊断段](https://github.com/deepseek-ai/deepseek-harness/blob/ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c/apps/desktop/src/crash-report.ts#L106-L133)里出现的字样，`false` 不能排除相应故障。

若 `hasHostDiagnostic` 为 `true`，先在本机查看 `--- host diagnostic` 段，再看 `--- error ---` 中的第一条实际异常。没有宿主异常栈时，可对照 Windows 事件查看器的“Windows 日志 → 应用程序”，记录故障模块、异常码和发生时间。`--profile desktop` 扫描无法直接枚举 Electron 的 `app.asar`，不要仅因宿主包标为“待核实”就重装。

| 症状 | 常见原因 | 处理方式 |
|---|---|---|
| 预设卡片显示「加载失败」 | 自定义预设仍引用上游 0.2.2-rc.1 已移除的 `.../dsh-tool-subagent-control/list-agents` | 跑 `diag-preset-load.mjs` 定位并删掉该行 |
| 斜杠菜单消失 / `tool executor is unavailable` | 插件热重载后已开会话组合未重挂 | 重启 DSH，或设 `DSH_FLASH_PRESETS_SELFCHECK_HEAL=1` 自动重挂 |
| 预设列表出现重复同名项 | 脚本托管块与旧裸行或插件卡叠加 | 重跑安装脚本认领旧行，或 `--uninstall` 后只保留插件卡 |
| `js-yaml` 报 `unknown tag` | 手工复制了带 `!!js` 标签的源文件 | 运行 `node scripts/doctor.mjs --profile web --fix` |
| 升级 DSH 后预设整体消失 | 旧版插件有 DSH 版本上限，或当前 profile 未加载插件 | 检查 `dsh --version` 和插件安装状态；0.4.1 起仅要求 DSH `>=0.2.1-rc.5`，新宿主如有异常请附版本与诊断信息 |
| 工具（如 `glob`/`grep`）无报错静默缺失 | profile 内残留与本机 DSH 版本不匹配的 `@deepseek-ai/*` 副本 | 看 `doctor.mjs` 第 `[9]` 节提示按本机版本重装 |

### 已知限制

- `headless` profile 下预设与计划模式停在 `pending` 不激活（`acp` 未验证），请在 `web` 或 `desktop` profile 使用。
- macOS 尚未在真机实测，脚本按 bash 3.2 兼容编写并在三平台 CI 持续验证。
- 计划模式状态对其他监听 `planMode` 的插件可见；若同时启用在计划模式下自动催促的第三方插件，纯问答回合可先将档位切至 `off`。
- 长思考模型建议提高输出上限（≥ 120K，条件允许 384K）并坚持一题一会话。
- **DSH `0.3.0-alpha.1`**：当时实测的 v3 与 balance 自带压缩与计划模式。默认自动压缩阈值 `0.25`、保留 `20000` tokens，尊重手动配置；内置 `标准模式` / `PTC 模式` 使用宿主默认值。

### 在 DSH Go（手机 App）中使用

- **本机模式**（DSH 跑在手机上）：`fl_bash` 只在 Windows x64 上注册，手机上不注册，shell 用的是 DSH 原生 `bash`；预设、`run_code` 优化、计划模式、交付门照常工作。
- **远程模式**（手机连接电脑上的 DSH，例如 DSH Remote，或 SSH 的「只连接」方式）：`fl_bash` 的审批显示在 App 的原生审批卡上。卡片只显示原因的前 3 行，所以从 0.3.5 起原因按「命令 / 为什么要问 / 在沙箱内还是沙箱外」排列，第一行就是命令（长命令截断并标出还剩多少字），中文界面显示中文；完整说明可在电脑上的 DSH 网页版查看。
- **「本对话都允许」请慎用**：点了以后，App 会替这个对话里之后的**所有**审批自动回答「允许一次」，包括 `fl_bash` 有意每次都问的命令（强推、`npm publish` 等发布类、写 `.git/hooks` / `package.json` 等）。插件收到的结果与亲手点「允许」相同，无法区分。
- **远程主机上的设置要在电脑上改**：远程主机没有 DSH Go 的桥接，App 里改不了 `fl-bash` 的设置（`sandbox`、`approval` 等）；请在电脑上的 DSH 网页版插件页修改，或编辑 `cordis.patch.yml`。

---

## 开发与校验

```console
npm run verify                             # 17 项权威闸门（sync-lib / sync-fl-bash / compose-bundle-patch / verify-fl-bash-release / core / 会话兼容 / 升级与回滚 / YAML / 结构 / 文本审计 / 基准防泄漏 / 版本 / 兼容闸门 / 基准表 / bash 3.2 / ps1 / 包完整性清单）
node plugins/flash-sh/test/unit.mjs        # fl-bash 单元测试
node plugins/flash-sh/test/adversarial.mjs # fl-bash 安全对抗回归（403 对抗 + 33 良性 + 74 只读/记忆绕过 + 165 跨命令借用/敏感写/解包/git 子命令/点号执行 + 50 记忆仍生效 + 8 病态通配）
bash scripts/selftest.sh                   # 安装器 / 卸载 / merger / 发布守卫端到端自测
node scripts/verify-session-compat.mjs     # 17 类合成旧会话兼容守卫（覆盖 9 个历史 ID + 反向控制）
```

> 以上校验面向**完整克隆仓库**（仓库 `scripts/` 含 49 个顶层脚本、连同 `scripts/lib/` 共 58 个文件；npm 发行包仅打包运行与体检所需白名单文件，详见 [版本与兼容性](docs/版本与兼容性.md)）。`cordis.patch.yml` 由 `npm run build`（`scripts/compose-bundle-patch.mjs`）从 `presets/*.patch.yml` 合成，`lib/` 与 `vendor/` 副本由 `sync-lib.mjs` / `sync-fl-bash.mjs` 同步，请勿手工修改派生文件。贡献规范见 [CONTRIBUTING.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/CONTRIBUTING.md)。

---

## 版本历史

完整变更记录见 [CHANGELOG](docs/CHANGELOG.md)，版本矩阵与升级细节见 [版本与兼容性](docs/版本与兼容性.md)。

### v0.4.3（2026-12-20）

- **两张自适应混合预设与 R2b 纠错（[详细说明](docs/lean-v3.7-hybrid.md)）**：现役卡升级并定名为 **精简·混合 v3.5（`flash-lean-ptc-v3-5`，默认 `0.25 / 20,000`，效率优先并保留 `3+` 批量折叠）** 与 **精简·混合 v3.5 balance（`flash-lean-ptc-v3-5-balance`，默认 `0.40 / 20,000`，长文均衡）**。启用 Computer Use 时顶层直调 `skill` 与 `cua_run_code` 并附 R2b 纠错与按需桌面提示；未启用桌面或缺少混合注册表时自动退回宿主原生纯 PTC，并发子调用沿用宿主默认上限（10）。
- **旧预设 ID 双轨无感承接**：9 个历史/退役 ID 全部由运行时别名按效率轨（`v3` / `v3-lite` / `v1` / `v2` / `flash-lean-ptc` / `flash-lean` → `v3.5`）与均衡轨（`v3.7` / `v3-balance` / `v3.6` → `v3.5 balance`，不可用时回落 `v3.5`）自动解析，不改写会话文件，不劫持用户自定义同名预设。
- **Windows `fl-bash` 1.0.10 与 Shell 隔离**：随包升级至 [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10) 并完成分类器与沙箱安全复审加固；Windows x64 的 Flash 会话在 `fl_bash` 注册后默认隔离 `pwsh`（`DSH_FLASH_PRESETS_PREFER_FL_BASH=0` 恢复双 Shell）；随包 Shell 改为从独立运行副本启动以缓解升级文件占用（首次从 0.4.2 或更早版本升级前请先完全退出 DSH）。
- **两轮全仓审计加固**：修复会话迁移筛选/大整数/回滚冲突保护、安装器写前校验与并发修改防覆盖、分屏多会话状态混用与连续保存乱序、旧宿主混合注册表回退及诊断误判。已在 10 个 DSH 版本（`0.2.1-rc.5` 至 `0.3.0-rc.4`）完成兼容性回归测试。

### v0.4.2（2026-12-15）

- **效率与验收**。点 Web 输入框旁的计划图标，可查看 Token、缓存命中、工具耗时、失败和重读情况。验收页区分命令执行结果与模型勾选，计划模式关闭时也能用。
- **计划模式**。修复退出后仍提示规划、评审超时后状态不同步的问题。用 `/plan off` 可保留当前档位并退出，手动退出不会记成批准。宿主等待时限不变。
- **压缩和 Desktop**。修复 Web 预设未读取部分手动压缩设置的问题。增加补丁 BOM 备份修复、旧预设提示分流和离线崩溃日志摘要，详见上方故障排查。
- **Windows**。随包升级至 [fl-bash 1.0.6](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.6)，修复关联数组追加、管道分段读取、重定向等问题。取消命令时，若系统的 `taskkill` 卡住，插件会在 1.5 秒后尝试直接终止进程。
- **兼容性**。DSH `0.3.0-rc.2` 的 Web profile 已实测全新安装和从 0.4.1 升级。两款预设保留原 ID、默认压缩参数 `0.25` / `20000` 和用户手动配置。

### v0.4.1（2026-12-12）

- **Windows `fl-bash` 1.0.4**：内置[官方单文件](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.4)（1,805,824 字节），修复中文按字符读取、`mapfile` 回调和 `sed` 零地址范围等问题。无需额外安装 Bash 或 MCP。
- **DSH 兼容性**：取消版本上限，只要求 DSH `>=0.2.1-rc.5`。允许安装不代表今后的版本均已验证。
- **Windows Web 实测**：`0.3.0-alpha.1` 与 `0.3.0-rc.1` 上，两款精简预设均通过 `run_code`、并发搜索和手动 `/compact` 测试。另在 alpha 上验证了计划审批，在 RC 上验证了 `fl_bash` 单次审批与计划模式开关。测试用本地固定应答代替模型推理，详见[兼容性记录](docs/版本与兼容性.md)。
- **PTC（#118）**：默认沿用宿主或用户设置，不再强制常驻。修正仅有 PTC 会话时把原生 `glob` / `grep` 并发误报为待命的问题，未改动调度策略。
- **计划模式（#109 / #119）**：提问、等待确认、已交付或本轮无计划时，不再自动催促进入执行阶段。自动提醒标记为插件通知，不代表用户批准。

### v0.4.0（2026-12-10）

- **自动压缩三档可配且不覆盖用户手动配置（#99 / PR #105）**：默认继续保留 **`0.25`（`eager`，`retainTokens: 20000`、`auto: true`）**，新增 `eager`（0.25）/ `late`（0.9，保留 `maxOverflowRetries` 溢出救援）/ `off`（仅手动 `/compact`）三档及细粒度覆写；严格按「环境变量 `DSH_FLASH_PRESETS_COMPACTION*` > profile `flash-presets.config.compaction` > profile 顶层手写 `compaction-basic` > 默认 `0.25`」生效，升级永不覆盖用户配置。
- **计划模式「研判模式（`assess`）」与前缀缓存零变动（#88 / #94 / #97 / #100 / #104）**：以 `assess` 替换原 `full` 档（旧配置自动迁移，移除冗余原生 `PHASE 2` 催办），`assess` 下 `autoApprove` 需先经实质提问或用户确认方自动放行；全新安装默认 `off + auto`；新增 `lib/prompt-cache.js`，进出计划模式及 todo 提醒保持 `system` 零字节变动；前端支持分屏多对话独立状态、四向自适应防遮挡浮层（#89 / #98）与设置页只读运行摘要（#93）。
- **`fl-bash` 升级至 1.0.3 并新增沙箱内受限待命池（PR #84 / #86 / #105）**：随包 `flash-sh.exe` 升至 `fl-bash 1.0.3`（1,814,016 B，SHA-256 `95984c30…ba4916`）；新增 `SandboxedStandbyPool`，在完整 OS 沙箱边界内将 Windows 实机沙箱调用中位数由 **141 ms → 11–13 ms**（约 **10.8×** 提速）；修复 Electron ASAR 工作目录处理（#102）。
- **包完整性检测、模块化与供应链 Provenance（#101 / PR #90 / #107）**：随包 `package-checksums.json` + `doctor --backup-local-edits` 防止升级覆写本地手改；模块化拆分 `plan-mode-ui` / `fl-bash` 并共享 `host-auth.js`；新增 OIDC `--provenance` 发版工作流与上游 exe 校验脚本；清理历史废弃资产与文档。
- **第八轮全仓审计整改（PR #110）**：封堵 `fl-bash` 7 项 P0 + 7 项 P1 分类器/沙箱/环境/UI 绕过（含沙箱路线 `git -c` 必问与降级 `read-only` 记忆隔离）；加固 `delivery-gate`、`package-integrity`、`row-overrides`、`plan-mode-ui` 锁与状态机；新增 RFC 8878 多帧 zstd 解析器；CI 权威闸门扩至 16 项、Windows 接入 `sandbox.mjs`（547/547）与 `plan-mode-ui` 41/41 回归全绿。完整变更见 [CHANGELOG](docs/CHANGELOG.md)。

### v0.3.5（2026-12-05）

- **安全修复（P0）：随包的 `flash-sh.exe` 升到 fl-bash 1.0.2。** npm 上的 0.3.4 随包带的是 **flash-sh 0.1.9**（`flash-sh --version` 显示 0.1.9，exe sha256 `04c44cee…a60cd1`），其中 `${!x}`（间接展开）会把变量的值当代码执行，例如 `x='a}$(touch /tmp/PWNED)${b'; echo "${!x}"` 会真的执行 `touch`。受影响的还有 fl-bash 1.0.0（0.3.4 发布后曾换进 `main`，未随 npm 发布）和 1.0.1；0.1.9 之前的版本没有实测，但很可能同样受影响 —— **看到 0.1.9 不代表安全**。1.0.2 只报 `invalid variable name`，不执行任何东西。用 fl-bash 的请升级到 0.3.5。
- **行为变化：`fl_bash` 默认在 DSH 沙箱里运行（#69）。** 有 DSH 沙箱（`ctx.sandbox`）且会话不是「完全访问」时，每次执行都经 `ctx.sandbox.confine` 包进与原生 pwsh / bash 相同的文件沙箱，逐条命令审批随之关闭：工作区内的普通读写、`git commit` / `git push`、`npm test` / `npm run build` 等不再弹框。实测一次完整开发会话（搜索 + 改文件 + npm + git，40 条命令）审批 **18 → 0** 次；写工作区外（如 `npm install` 装**新**依赖要写全局缓存、`git config --global`）会被沙箱拒绝，模型带 `sandbox_permissions` 重试时问一次（只允许那一次、不记忆），所以装新依赖的会话通常还会有 1 次升级审批。仍每次都问：写会在沙箱外被执行的路径（`.git/`、`package.json`、`.npmrc`、`.env*`、`*.sh`/`*.ps1` 等，**包括写目标看不出来的写法**：`sh -c '…'`、`python3 -c` / `node -e` 内联代码、`env`/`timeout`/`xargs` 包着的写、`curl -O`/`wget` 按 URL 起名的下载、`git apply` / `git am` 打补丁、`git update-index --cacheinfo` / `read-tree` 等手搓 git 对象、`git fetch` / `git pull` 命令行给地址、`git remote add` / `set-url`、`git clone`、`git submodule add`、`git --work-tree` / `GIT_WORK_TREE` / `git -C` / `git worktree add` 指向 `.git/`、`.husky/` 等敏感目录、`yarn config set` / `yarn set version` / `npm config set --location project` 写包管理器配置等；`dd of=`、`git mv`、`curl -o`、`ln`、`chmod` 按命令行上的文件判；`cd` 进子目录后写 `../package.json`、用 working_directory 工具换到子目录后写 `../.git/hooks/…` 同样按会话的沙箱根判；退回路线里 working_directory 换到会话根之外后，写那里仍按「写工作区外」每次问）、强推 / 删远端分支，以及发布类命令（`npm publish`（含 `npm pub` 缩写）/ `unpublish` / `owner` / `access` / `dist-tag` / `deprecate`、`pnpm -r publish`、`cargo publish`、`twine upload`、`gh release create/upload/delete` 等 —— 两条路线都每次问，不受会话记忆放行）。
  - 新配置项 `sandbox: auto | off`（默认 `auto`）与环境变量 `DSH_FL_BASH_SANDBOX`（`0` 关、`1` 开，优先于配置）。**关闭沙箱**：在 `cordis.patch.yml` 的 `- id: fl-bash` 下写 `config: { sandbox: off }`，或设 `DSH_FL_BASH_SANDBOX=0`；关闭后、以及 DSH 没有沙箱 / 沙箱启动失败时，自动退回按命令审批（与 0.3.4 同类的分类器，批准过的同类命令会话内不再问）。
- **fl-bash 审批（第四轮审计）**：git 的 `--git-dir` / `--work-tree` / `-C` / `--bare` 等换仓库的全局选项、`cd` 之后的 git、`git clone` 与带地址的 `fetch` / `ls-remote` / `pull` 每次都问；`unzip` 只有纯列目录才不算解包；`mv` / `cp` / `install` 的 `-t` / `--target-directory` 按「目录/源名」查敏感路径，`cp -rT` 每次问；通配字符类按 bash 规则判断；`gunzip` / `unzstd` / `xz -d` 等解压出的文件名计入写目标，`jar` / `cpio` / `pax` / `expand` 等解包工具每次问。
- 合入 0.3.4 之后 `main` 上的第六轮审计整改、fl-bash 只读免审批（#66）等改动，详见 [CHANGELOG](docs/CHANGELOG.md)。

### v0.3.4（2026-11-27）

- **插件页 6 → 4 简并**：`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate` 合并为单行 `flash-presets`，旧行覆盖自动兼容读回。
- **随包发行 `fl-bash`（Windows x64 默认开启）**：内置 1.7 MB `flash-sh.exe`（0.1.9，带 `--standby` 预热待命池）与分类审批机制，开箱即用。
- **稳定性与审计整改**：计划探测三态化、PTC 飞行计数按 `subCallId` 配对、`#45` 关档后目标模式不再空转、CI 新增真实 DSH `0.2.2-rc.5` 双平台宿主探针矩阵。
- **后续合入 `main` 的第六轮全量审计整改与 `fl-bash` v1.0.0 对齐（待下版汇总发版）**：修复 Issue `#56` 多轮计划评审绕过、`fl-bash` 9 类 P0 审批绕过与 `StandbyPool`/Spill 加固、`delivery-gate` 与 `plan-mode-ui` 运行时锁/状态机/Windows 测试全绿、发版守卫/脚本/CI 闭环，并开源对齐 [`LarryE135/fl-bash`](https://github.com/LarryE135/fl-bash) `v1.0.0` 的 `flash-sh.exe`（详见 [CHANGELOG](docs/CHANGELOG.md)）。

### v0.3.2（2026-11-17）

- 自动批准按钮 v1.1 字形与触发动效、默认上下文瘦身、交付门回归默认关闭、`scope` 默认改为 `auto`、`#29` PTC 10 分钟评审超时守卫，以及第三、四轮审计整改。更早版本历史见 [CHANGELOG](docs/CHANGELOG.md)。
