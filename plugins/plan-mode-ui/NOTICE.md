# plan-mode-ui（单一源码目录，随主包 `lib/` 同步出货）

这个目录是计划模式插件 `dsh-plan-mode-ui` 及共享运行时模块的单一源码目录。自 `0.2.6` 起，`lib/` 下的模块经 `scripts/sync-lib.mjs` 逐字节同步到仓库根 `lib/` 并随主包 `dsh-flash-presets` 一并发布；`plugins/plan-mode-ui/` 目录本身不直接打进主包发布物：

| 路径 | 排除方式 |
|---|---|
| npm 包（`npm pack`） | `package.json` 的 `files` 是白名单，未列 `plugins/`（实际发行的是同步后的根 `lib/`） |
| GitHub Release（`git archive HEAD` → `dist/dsh-flash-presets-<tag>.zip`） | `.gitattributes` 里 `plugins/ export-ignore`（整个 `plugins/` 都不进 Release 包） |

## 目录内容

- `lib/`：宿主半（`index.js`）+ 客户端半（`client.js`）及共享运行时模块（`fs-lock.js`、`host-auth.js`、`plan-paths.js`、`prompt-cache.js`、`review-guard.js`、`preset-alias.js`、`tool-concurrency.js`、`composition-check.js` 等）
- `test/run.sh`：54 个测试文件（`bash test/run.sh`；每个文件一组断言）
- `cordis.patch.yml`：独立插件打包时使用的 profile 补丁层
- `兼容性-rc5.md`：DSH 0.2.1-rc.5 的兼容性实测记录

## 后续

- 独立打包供旧用户单独安装时使用 `node scripts/pack-plugin.mjs`（见 `docs/PUBLISHING.md`）。
- 实验目录（`exp/`、`promo/`）与打包产物（`*.tgz`）刻意没有拷进来，避免把数据带进仓库。

---

## NOTICE（上游许可）

`dsh-plan-mode-ui` 以 DeepSeek Harness 的 plan-mode 行为为蓝本改写：提示词结构、工具清单与「先写计划、等审批、再执行」的交互流程都来自上游。

- 上游项目：deepseek-ai/deepseek-harness（MIT License）
- 上游版权：Copyright (c) 2026 DeepSeek
- 本组件版权：Copyright (c) 2026 LarryE135
- 许可证全文：见仓库根目录的 `NOTICE` 与 `LICENSE`（MIT）

相对上游的改动：宿主半与浏览器半重写为可随主包或独立分发的插件；计划配置与会话归属持久化到 `$DSH_HOME/plan-mode-ui/state.json`（最多 50 条会话，LRU 淘汰）与 `sessions.json`（最多 1000 条会话，30 天 TTL 清理），与组合包级设置文件 `$DSH_HOME/flash-presets/settings.json` 分离；与预设的联动只读取 `agent-presets` 列表，不修改任何会话文件。