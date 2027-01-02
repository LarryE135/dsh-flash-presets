<div align="center">

<h1>dsh-flash-presets</h1>

<p><strong>An efficiency bundle for <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness (DSH)</a> &amp; DeepSeek V4.1 Flash</strong></p>

<p>Adaptive hybrid presets · Bundled Windows native Bash (<code>fl_bash</code>) · "Flash Presets" Settings Workbench · Assess plan mode &amp; zero-token efficiency/acceptance panels</p>

<p>
  <a href="README.md">中文</a> · <strong>English</strong> · <a href="README.ru.md">Русский</a>
</p>

<p>
  <a href="https://github.com/LarryE135/dsh-flash-presets/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/LarryE135/dsh-flash-presets?style=flat-square&color=eab308"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm version" src="https://img.shields.io/npm/v/dsh-flash-presets?style=flat-square&color=0a976a"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FLarryE135%2Fdsh-flash-presets%2Fbadges%2Fbadges%2Fdownloads.json&style=flat-square"></a>
  <a href="https://github.com/LarryE135/dsh-flash-presets/actions/workflows/verify.yml"><img alt="CI Verify" src="https://img.shields.io/github/actions/workflow/status/LarryE135/dsh-flash-presets/verify.yml?branch=main&style=flat-square&label=CI"></a>
  <a href="docs/版本与兼容性.md"><img alt="DSH compatibility" src="https://img.shields.io/badge/DSH-%3E%3D0.4.0--rc.2-181f1b?style=flat-square"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/github/license/LarryE135/dsh-flash-presets?style=flat-square&color=5d6762"></a>
</p>

<p><sub>Current version: 0.4.6-alpha2 · Plan Mode 1.0.0 · fl-bash 1.2.9 · Requires DSH &gt;=0.4.0-rc.2</sub></p>

<p>
  <a href="#whats-included">What's Included</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#core-features">Core Features</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#troubleshooting-and-docs">Troubleshooting &amp; Docs</a>
</p>

</div>

---

| DSH-Bench Total Tokens | DSH-Bench Est. Cost | DSH-Bench Wall Time | Windows Sandboxed Shell |
| :---: | :---: | :---: | :---: |
| **−42.5%** | **−31.1%** | **−39.8% (0.60×)** | **141 ms → 11–13 ms (10.8×)** |
| `lean-v3.5` vs Standard (294 runs) | ¥30.66 → ¥21.11 (¥0.0718 / run) | 8.4 h → 5.1 h · no sig. accuracy diff | `fl-bash 1.0.10` archive (`1.2.3` local test, 169 → 13 ms) |

```console
# Run in the directory containing the downloaded release archive and keep the file after installation
dsh plugin --profile web add ./dsh-flash-presets-0.4.6-alpha2.tgz
```

> Does not raise the model's reasoning ceiling — focuses on finishing tasks inside the model's capability with far lower token, cost, and latency overhead.

---

## What's Included

One plugin card adds 4 ready-to-use modules to DSH, keeping the preset picker clean (only two active presets shown; older sessions resolve automatically via in-memory aliases):

| Module | Default | What You Get |
|---|---|---|
| **`lean-v3.5`** (Default preset) | Enabled | Default efficiency preset (13 rules, `25%` compaction): lowest tokens and fastest turnaround for everyday coding and batch work; switches automatically to hybrid tools with Computer Use on, pure PTC otherwise |
| **`lean-v3.5 balance`** | Enabled | Looser-constraint preset (4 baseline rules, `35%` / ~350K compaction): drops early-stop and turn-cap limits for complex debugging, refactors, and long-context work |
| **Flash Lean Presets** (`flash-presets`) | Enabled | "Settings → Flash Presets" workbench with per-preset context sliders, assess plan mode, zero-token efficiency/acceptance panels, prefix-cache protection, optional `glob`/`grep` concurrency flags, Windows `pwsh` isolation & opt-in delivery gate |
| **`fl-bash`** (Windows Bash) | Win x64 on | Bundled 3.50 MiB single-binary native Bash (`1.2.9`, no Git Bash/WSL required), running inside the DSH sandbox with a standby pool; skipped gracefully on other platforms |

> **Profile scope.** Legacy preset ID aliases (`DSH_FLASH_PRESETS_ALIAS=0` disables them), skill description trimming (`tool-skill.catalogDescriptionMaxLength: 60`) and optional concurrency flags apply to the entire profile.

---

## Benchmarks

### 1. End-to-End Agent Efficiency — DSH-Bench (294 Runs per Arm)

Same task suite and model (`deepseek-v4.1-flash`, high effort; historical external v0.4.3 summary): **accuracy ranges between 88.1% and 89.5% across all four arms (n=294, no statistically significant difference; ~±5pp 95% CI), while `lean-v3.5` leads across total tokens, cost, and wall time**.

![Token usage and cost comparison on DSH-Bench (294 runs per arm)](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-v043-token-cost-en.webp)

![Wall time and speed comparison on DSH-Bench (294 runs per arm)](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-v043-wall-time-en.webp)

| Setup | Accuracy | Total Tokens | vs Standard | vs PTC | 294-Run Cost | Per Run | Wall Time | Mean / Median | Per Correct |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Standard | 88.4% | 46.75 M | Base | — | ¥30.66 | ¥0.1043 | 8.4 h | 103 s / 56 s | 116 s |
| Native PTC | 89.5% | 41.19 M | −11.9% | Base | ¥27.20 | ¥0.0925 | 6.2 h | 76 s / 56 s | 84 s |
| **lean-v3.5 balance** | **88.4%** | **29.16 M** | **−37.6%** | **−29.2%** | **¥24.73** | **¥0.0841** | **6.8 h** | **83 s / 50 s** | **94 s** |
| **lean-v3.5** | **88.1%** | **26.90 M** | **−42.5%** | **−34.7%** | **¥21.11** | **¥0.0718** | **5.1 h** | **62 s / 48 s** | **70 s** |

> Cost estimated with unified pricing (cache hit ¥0.04 / uncached input ¥2.00 / output ¥8.00 per MTok). Note: this 294-run summary and the `fl-bash 1.0.10` shell table below are historical external benchmark snapshots whose raw per-item logs are not bundled in this repo; in-repo artifacts live in [research archive](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md) (110×6), [lean-v3.5 paired runs](docs/lean-v3.5.md), and `benchmarks/`. Pick **`lean-v3.5`** by default for coding and batch tasks, or **`lean-v3.5 balance`** for longer threads with fewer compactions.

### 2. Windows Shell Performance — `fl-bash 1.0.10` Historical Benchmark vs Git Bash vs `pwsh`

In the historical [`fl-bash 1.0.10`](https://github.com/LarryE135/fl-bash) benchmark, the standby pool reduced single-call latency inside the DSH OS sandbox from **141 ms down to 11–13 ms (10.8×, 15/15 standby hits)** without loosening sandbox boundaries. In a separate local test of `fl-bash 1.2.3` in the DSH `0.4.0-rc.1` Windows ACL sandbox, median call latency fell from **169 ms to 13 ms** over 15 calls per configuration. All 15 standby calls hit the pool.

![fl-bash 1.0.10 sandbox speedup and Windows shell benchmark](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-v043-fl-bash-en.webp)

| Workload (Windows x64 median ms) | `fl-bash` Warm | `fl-bash` Cold | `Git Bash -c` | `Git Bash -lc` | `pwsh 7.6` | vs `gitbash -lc` | vs `pwsh` |
|---|---:|---:|---:|---:|---:|---:|---:|
| No-op (`echo ok`) | **4.3** | 35.3 | 72.1 | 405.0 | 388.5 | **94.2×** | **90.3×** |
| `grep -c` 20 MB log (300k lines) | **18.2** | 36.2 | 99.8 | 450.4 | 1,151.0 | **24.7×** | **63.2×** |
| `wc -l` 20 MB log (300k lines) | **7.2** | 33.2 | 113.8 | 424.0 | 1,513.0 | **58.9×** | **210.1×** |
| `sed` replace (200k lines) | **6.6** | 33.8 | 167.7 | 475.8 | 2,011.7 | **72.1×** | **304.8×** |
| `awk` CSV sum (200k rows) | **30.9** | 77.4 | 199.5 | 830.3 | 1,108.1 | **26.9×** | **35.9×** |
| `sort -n` (100k integers) | **31.1** | 69.7 | 251.2 | 713.8 | 882.9 | **23.0×** | **28.4×** |
| `find` `.ts` in 2,000 files | **12.2** | 59.8 | 263.4 | 845.0 | 663.2 | **69.3×** | **54.4×** |
| Real repo `git log -50` | **71.4** | 98.2 | 138.5 | 489.5 | 451.1 | **6.9×** | **6.3×** |

<details>
<summary>Expand: Startup &amp; 23 MB grep peak memory breakdown</summary>

| Shell | Startup RAM | `grep` 23 MB Peak RAM |
|---|---:|---:|
| **`fl_bash`** | **5.3 MB** | **5.6 MB** |
| `Git Bash -c` | 11.1 MB | — |
| `Git Bash -lc` | 13.2 MB | 13.3 MB |
| `pwsh -NoProfile` | 80.7 MB | 265.2 MB |

</details>

---

## Quick Start

### Install (Plugin Manager Recommended)

```console
# 1) Install from the GitHub tag
dsh plugin --profile web add github:LarryE135/dsh-flash-presets#v0.4.6-alpha2

# 2) Install the exact version from npm
dsh plugin --profile web add dsh-flash-presets@0.4.6-alpha2

# 3) Offline: download the release .tgz, run in its folder and keep the file
dsh plugin --profile web add ./dsh-flash-presets-0.4.6-alpha2.tgz
```

> [!TIP]
> - **Web** users can run the commands above and reload the page.
> - **Desktop** users can paste `github:LarryE135/dsh-flash-presets#v0.4.6-alpha2` or the absolute path to the downloaded `.tgz` file into **Plugins → Add plugin**. **Quit and restart** the app after installation. The npm CLI for DSH `0.3.0-rc.4` rejects `--profile desktop`.
> - This version uses the `next` tag on npm. Keep the version number in the command above to install `0.4.6-alpha2`.
> - Pin an exact version and run `add` again to upgrade. The source tree requires DSH `>=0.4.0-rc.2`. CI tests only `0.4.0-rc.2` on Linux and Windows. This host requires Node.js `^24.22.3` or `>=26.13.1`.

> [!WARNING]
> DSH `0.4.0-alpha.1` rejects a compaction setting in Flash `0.4.4`. If both presets are disabled or existing sessions fail to open, keep the session files, install `0.4.5` or later, then fully quit and restart Desktop. See [compatibility notes](docs/版本与兼容性.md).
>
> **Keep separate data directories when switching DSH versions.** DSH `0.3.0-rc.4` and `0.3.0-rc.5` cannot read workspace data written by `0.4.0-alpha.1`. Back up your data before trying the alpha or use a separate `DSH_HOME` for the alpha on Web.

### Changing the interface language

Choose 中文, English or Русский in the DSH client settings. Flash Presets and the plan mode panel update immediately. New `fl_bash` approval cards also use the selected language. The plugin needs no separate language setting.

For other languages, the panels follow the DSH fallback order, ending with English. On older hosts without a locale service, the panels default to Chinese.

### Diagnostics & Uninstall

```bash
# One-stop health check (versions, duplicates, YAML, package integrity)
node ~/.dsh/profiles/web/node_modules/dsh-flash-presets/scripts/doctor.mjs --profile web

# Uninstall
dsh plugin --profile web remove dsh-flash-presets
```

<details>
<summary>Offline script install (0.1.7+ static presets only, no runtime components)</summary>

If you only need static YAML presets (without Settings Workbench, plan mode, concurrency speed-ups, or `fl-bash`), use the DSH `0.1.7`+ plugin-row install script (do not stack with the plugin card):

```bash
git clone --depth 1 -b v0.4.6-alpha2 https://github.com/LarryE135/dsh-flash-presets.git
cd dsh-flash-presets
bash scripts/install.sh --profile web            # Windows: scripts\install.ps1 -Profile web
bash scripts/install.sh --uninstall --profile web
```

</details>

---

## Core Features

### 1. "Flash Presets" Settings Workbench & Per-Preset Context Sliders

Since `v0.4.4`, **Settings → Plan Mode** is upgraded into an extensible three-tab **"Settings → Flash Presets"** workbench (standalone `dsh-plan-mode-ui` gracefully falls back to single-page "Plan Mode"):

| Tab | Capabilities |
|---|---|
| **Plan Mode (`计划模式`)** | Global default tier (`off` / `light` / `assess`), scope (`always` / `auto` / `first`), Max mode, and conditional auto-approve |
| **Context Management (`上下文管理`)** | **Independent auto-compaction threshold slider (`10%–95%`, step `1%`) for every Flash preset**, with default tick, quick chips, collapsible `retainTokens` (`0–500,000`) & auto-compaction toggle, one-click reset, live sync on writable hosts (on DSH 0.4 read-only hosts, shows both saved and currently active runtime values and notes that a DSH restart or preset reload is required), and an automatic env-lock indicator |
| **Components & Extensions (`组件与扩展`)** | Consolidated runtime health, Windows shell isolation, prefix-cache/alias & delivery-gate status, plus declarative tab & `features` extension slots |

- **Upgrade-safe isolated storage**: writes atomically via cross-process lock to `$DSH_HOME/flash-presets/settings.json` (`schemaVersion: 1`) — **never modifies user `cordis.patch.yml`**, survives upgrades intact.
- **Compaction precedence**: `env vars` > `Settings panel (settings.json)` > `profile patch` > `top-level compaction-basic` > `preset default (v3.5: 25% / balance: 35%)`.

### 2. Adaptive Hybrid Presets & Token-Saving Architecture

| Preset | ID | Default Compaction | Best For |
|---|---|---|---|
| **Lean Hybrid v3.5 (`lean-v3.5`)** | `flash-lean-ptc-v3-5` | `25%` | **Default.** Everyday coding, scripting, and batch workflows (13 rules — lowest tokens & fastest wall time) |
| **Lean Hybrid v3.5 balance** | `flash-lean-ptc-v3-5-balance` | `35%` | Looser-constraint preset for complex debugging, refactors, and long-context work (4 baseline rules, no early-stop cap, [details](docs/lean-v3.7-hybrid.md)) |

DSH `0.4.0-rc.2` already supports `compact_quote`. Both presets cap quotes at 5,000 tokens by default on hosts with this feature. Setting `retainTokens` enables recent message retention. Explicit `retainTail` and `quoteTokens` settings take precedence.

**When retaining recent messages**, presets installed through Plugin Manager check the effective threshold of DSH's built-in compaction engine. At 20,000 tokens or less, the default retention budget for that request drops to half the threshold, rounded down. Explicit settings stay unchanged and the error reports the valid range. For YAML-only installations, set `retainTokens` manually to a nonnegative integer below the effective threshold.

- **Four token-saving mechanisms**: auto turn compaction (via Settings sliders or `eager`/`late`/`off` modes) + tool output trimming (`8192` threshold, `4096` head / `1024` tail) + a smaller tool list + concise operating rules (`v3.5`: 13 rules / `balance`: 4 baseline rules; [technical write-up](docs/技术文档-省token四机制.md), Chinese).
- **Adaptive hybrid tools.** Call `skill` and `cua_run_code` directly with Computer Use enabled. Otherwise the presets use pure PTC. Enable `hybridGuidance` for desktop examples and shell error hints.
- **Seamless legacy support**: 9 historical preset IDs route transparently in memory to `v3.5` / `v3.5 balance` — **never modifies `sessions/`** ([contract](docs/预设-id-契约与升级.md)).

### 3. Assess Plan Mode & Zero-Token Efficiency / Acceptance Panel

Click the plan icon next to the composer to open a 4-way adaptive popover (compatible with third-party skins like `dsh-claude-style`, with split-pane per-session isolation) across three tabs: **Plan (`计划`)** · **Efficiency (`效率`)** · **Acceptance (`验收`)** (plus a conditional 4th **Monitor (`监控`)** tab and task-count badge whenever the active session has `fl_bash` tasks running over 10 seconds):

- **Three tiers** (defaults to `off + auto` so short Q&A stays untouched):
  - **`off`**: leaves only plugin-opened native plan mode, preserving manual `/plan`. Tier changes are saved immediately, but only the last choice applies at the next model step. Turning it on and back off before sending a message adds no switch notices.
  - **`light`**: bridges DSH's native plan review card; executes directly after approval.
  - **`assess`**: researches in read-only plan mode, answers feasibility/trade-offs directly first, and clarifies decisions via `ask_user_question` before submitting a plan.
- **Zero-token Efficiency & Acceptance panel** (available even when plan mode is `off`; reads up to 20,000 events from the current branch locally, **sending zero messages and running zero commands**):
  - **Efficiency**: token mix, cache hit rate, tool latency, PTC subcalls, consecutive failures, compactions, suspected post-trim rereads, and effective config sources.
  - **Acceptance**: tracks the approved plan checklist and separates **"model marked complete"** from **"command verified (foreground match, exit 0)"** to catch false completion claims.
- **Prompt prefix caching.** The plugin moves `exit_plan_mode` to `tools:sdk:tail` to avoid repeating the full tool descriptions when you switch plan mode. DSH manages `plan:policy` and `plan:status`. Set `DSH_FLASH_PRESETS_PROMPT_CACHE=0` to disable the split.
- **Conditional auto-approve & timeout guard**: `autoApprove` affects only plan review cards, never inquiry prompts; in `assess` mode, activates only after the user answers an inquiry or confirms direction in a follow-up. Also includes a PTC 10-minute review timeout guard (`DSH_FLASH_PRESETS_REVIEW_GUARD=0` disables).
- **Host-identity auth**: all `/api/plan-mode/*` and `/api/flash-presets/*` routes enforce fail-closed DSH `owner` authentication (`401` / `403` / `503`) plus same-origin and header checks; set `DSH_PLAN_MODE_UI_HEADLESS=off` to disable silently in headless environments.

### 4. `fl-bash 1.2.9` (Built-In Windows x64 Native Bash, On by Default)

- **Bundled shell**. The package includes [fl-bash 1.2.9](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.9) (3.50 MiB). It fixes Windows command lookup, temporary directory selection and streaming in the built-in `jq`. It includes built-in `readlink`/`expand`, expanded `jq 1.7` (`-f`/`--raw-output0`/`path()`), `awk isarray`, persistent `exec` redirections across control flow/functions, `ln`/`cp`/`mv` file-loss & Windows NTFS symlink fixes, and static `--check=read-only` AST inspection. Command substitution preserves non-UTF-8 bytes. The built-in `grep` accepts byte patterns on the command line and in pattern files. On CP936 systems, `test -f` and `cat` can use Chinese filenames from `cmd.exe /d /c dir /b` directly. The shell runs from a read-only copy under `LOCALAPPDATA` to avoid locking the installed file during upgrades.
- **Background jobs and monitoring**. With DSH jobs available, pass `run_in_background: true` to get a `jobId`. Use `job_list` for status, `job_output` for logs and exit codes, or `job_kill` to stop a job. Foreground execution remains the default. Both modes share the same approval, sandbox and timeout settings (120 seconds by default). Active foreground or background `fl_bash` tasks running over 10 seconds appear in the conditional 4th **Monitor** tab for that session (requires both `planMode` and Web UI enabled). [Usage example](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md#dsh-后台任务)
- **Automatic background jobs (off by default).** Enable `promoteOnTimeout` and omit `run_in_background`. On supported hosts, DSH waits for `foregroundWaitMs` (90 seconds by default). A running job returns `kind: "promoted"`, its `jobId` and the initial `output`. Use `job_output` for subsequent logs and the exit code. The default total timeout is 10 minutes. If all job slots are taken, the command runs once in the foreground with the usual foreground timeout.
- **Python and Node paths**. The tool description shows how to pass `"/tmp/a b.txt"` as a separate argument and read it with Python’s `sys.argv[1]`. `flash-sh` converts path arguments and leaves `/tmp/` and `/c/` paths embedded in source code unchanged.
- **Default `pwsh` isolation**: once `fl_bash` registers on Windows x64, Flash presets hide inherited `pwsh` bindings and reject direct calls; set `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` and restart to restore both shells.
- **Security & approval boundaries** (610 adversarial cases, sandbox checks on Windows and Linux, and 50 standby checks). Coverage includes output paths for compilers, databases, key generators and converters, plus previews of both ends of long commands. See [`plugins/flash-sh/README.md`](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md) & [SECURITY.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/SECURITY.md).

| Execution Mode | Default Behavior | Always Prompts |
|---|---|---|
| **DSH System Sandbox (default `sandbox: auto`)** | Wrapped with `ctx.sandbox.confine` matching native sandbox semantics with zero prompts for normal workspace edits; `SandboxedStandbyPool` measured on 1.0.10 at **11–13 ms (10.8×)** | `sandbox_permissions` escalation retries (once, never remembered); writes to code-executed paths (`.git/`, `package.json`, `.npmrc`, `.env*`, `*.ps1`/`*.sh`, …, including obfuscated `sh -c`/inline-interpreter/`env`/`xargs` writes), build runners such as `make` and `cmake`, compiler response files, sensitive toolchain variables, and force-push / remote-branch deletion / publish commands (`npm publish`, `cargo publish`, `gh release create`, …) |
| **Fallback without Sandbox (`approval: sandboxed`)** | Read-only commands inside the workspace run without a prompt. Session approvals match the command, operation and identified file targets. Changing a target or switching to append mode prompts again. | All sensitive writes above, archive extraction (`tar -x`/`unzip`/`7z x`), `rm -rf`, out-of-workspace/symlink escapes, `eval`/`source`/`. script`, `PATH`/`NODE_OPTIONS` edits, and unparseable syntax |

- **Environment** Each call reads managed variables such as `DSH_HOME`, `DSH_SHELL` and `DSH_SESSION_ID` from the host's `shellEnv` for the current session. The shell filters inherited `DSH_*`, `AWS_*`, `GITHUB_*`, `NPM_CONFIG_*`, keys, passwords, tokens and URLs containing credentials.
- **Disabling** Switch off `fl-bash` in Plugins or set `DSH_FL_BASH=0`. Set `DSH_FL_BASH_SANDBOX=0` to use per-command approval.

### 5. `run_code` Concurrency & Delivery Gate

- **Read-only concurrency.** DSH controls concurrency by default. Set `DSH_FLASH_PRESETS_CONCURRENCY=1` to add missing read-only concurrency flags to `glob` and `grep`.
- **Delivery gate (off by default)**: when enabled (`deliveryGate.enabled: true` or `DSH_DELIVERY_GATE=1`), runs workspace-contained `verify.ps1` / `verify.sh` at turn stop and feeds failure output back to the model (default `maxRounds: 2`).

---

## Configuration

Adjust plan mode and per-preset compaction sliders directly in **"Settings → Flash Presets"**. For profile-level switches, override only what you need in `~/.dsh/profiles/<name>/cordis.patch.yml` (env vars take highest precedence):

```yaml
- id: flash-presets
  config:
    toolConcurrency: { enabled: false }  # glob/grep concurrency (DSH_FLASH_PRESETS_CONCURRENCY=1)
    alias:           { enabled: true }   # legacy preset-ID routing (DSH_FLASH_PRESETS_ALIAS=0)
    planMode:        { enabled: true }   # plan mode & Settings Workbench
    promptCache:     { enabled: true }   # prompt prefix stabilization (DSH_FLASH_PRESETS_PROMPT_CACHE=0)
    preferFlBash:    { enabled: true }   # Win x64 pwsh isolation (DSH_FLASH_PRESETS_PREFER_FL_BASH=0/1)
    hybridGuidance:  { enabled: false }  # CUA tips and desktop/shell error hints (DSH_FLASH_PRESETS_HYBRID_GUIDANCE=1)
    compaction: {}                       # empty respects panel & top-level config; mode: eager|late|off, thresholdRatio, retainTokens, auto
    deliveryGate:    { enabled: false }  # delivery gate (DSH_DELIVERY_GATE=0/1)

- id: fl-bash
  config:
    enabled: true                        # Win x64 native Bash (DSH_FL_BASH=0)
    approval: sandboxed                  # sandboxed | read-only | off
    approvalMemory: session              # session | off
    sandbox: auto                        # auto | off (DSH_FL_BASH_SANDBOX=0/1)
```

When enabled, `toolConcurrency` defaults to marking only `glob` and `grep` as safe for concurrent use. The `tools` option accepts known read-only tools. After checking a third-party tool for side effects, you can add its exact name with `toolConcurrency: { enabled: true, readOnlyTools: [mcp_github_get_file_contents] }`. The plugin cannot verify the remote implementation. Known write and execution tools remain blocked.

> [!IMPORTANT]
> **Never hand-edit `node_modules/dsh-flash-presets/`**: upgrades overwrite the package directory. Use the Settings panel, `cordis.patch.yml`, or env vars (`doctor.mjs --backup-local-edits` backs up local edits). To disable only plan mode, set `planMode: { enabled: false }` instead of disabling the entire `flash-presets` row.

---

## Troubleshooting and Docs

**Good fit**: coding, scripting, data processing, deliverable-driven tasks, long sessions, and Windows shell-heavy workflows.
**Poor fit**: competition-grade problems beyond the model's ceiling (standard mode holds up better; see [measured evidence](docs/实测证据.md)), workflows relying on `time-context`/schedules, or the `headless` profile.

```bash
node scripts/doctor.mjs --profile web --all
node scripts/diag-preset-load.mjs --profile desktop
```

| Symptom | Cause | Fix |
|---|---|---|
| Desktop fails with `failed to parse overlay` (#124) | Leading UTF-8 BOM in `cordis.patch.yml` | Quit DSH completely and run `doctor.mjs --profile desktop --fix-bom` |
| Slash menu vanishes / `tool executor is unavailable` | Hot reload disposed an open session | Restart DSH, or set `DSH_FLASH_PRESETS_SELFCHECK_HEAL=1` |
| Update reports `does not provide an export named 'readFileRetrySync'` | The new entry point may have loaded an older module | Quit DSH completely, including the tray app, and restart. If the error persists, reinstall the plugin in the same profile |
| Repeated execution requests while planning | Several message types share this heading | Expand the message to check its source and text. The model can ask via `ask_user_question` or submit via `exit_plan_mode`. To cancel planning, enter `/plan off` |
| Duplicate presets in picker | Script managed block stacked with plugin card | Run script `--uninstall` and keep only the plugin card |
| `js-yaml` reports `unknown tag` | Raw source containing `!!js` copied manually | Run `doctor.mjs --profile web --fix` |
| Presets or `glob`/`grep` missing after DSH upgrade | Older bundle ceiling or stale local `@deepseek-ai/*` copy | Upgrade to `0.4.3`+ and follow section `[9]` of `doctor.mjs` |

### Using It from DSH Go (Mobile App)

- **Local mode**: mobile uses DSH's native `bash`; presets, plan mode, and delivery gate work normally.
- **Remote mode**: when connected to a computer running DSH, the approval card puts the command on line 1 (localized for Chinese UIs); **use "Allow all in this chat" with care** (it auto-approves all later prompts including force-pushes, publishes, and sensitive writes). Change remote-host `fl-bash` settings via DSH Web on the host or `cordis.patch.yml`.

<details>
<summary>Expand: Desktop offline crash summary (#125) &amp; legacy upgrade notes</summary>

- **Offline crash summary (#125)**: `node scripts/diag-preset-load.mjs --crash-log "<crash-*-host.log>"` outputs path- and session-free diagnostic JSON.
- **Upgrading from older versions**: on Windows, fully quit DSH before upgrading from `0.4.2` or earlier; pre-0.3.4 row-ID overrides translate automatically; remove any standalone `dsh-plan-mode-ui` or legacy `dsh-flash-sh` before installing; revert legacy `--with-runtime` blocks with `node scripts/tune-runtime.mjs --revert --profile web`.

</details>

### Development & Documentation Index

```console
npm run verify                             # 17 authoritative repo gates
node plugins/flash-sh/test/unit.mjs        # fl-bash unit tests
node plugins/flash-sh/test/adversarial.mjs # fl-bash adversarial security suite
bash scripts/selftest.sh                   # Installer / uninstall / publish-guard E2E tests
```

> `cordis.patch.yml` is generated via `npm run build`, and `lib/` / `vendor/` mirrors are synced by `sync-lib.mjs` / `sync-fl-bash.mjs` — never hand-edit derived files. See [CONTRIBUTING.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/CONTRIBUTING.md).

| Document | Topic |
|---|---|
| [CHANGELOG](docs/CHANGELOG.md) | Full release changelog (Chinese) |
| [Versions & Compatibility](docs/版本与兼容性.md) | DSH host matrix & release records (Chinese) |
| [Adaptive Hybrid Guide](docs/lean-v3.7-hybrid.md) | `lean-v3.5` & `balance` hybrid tools & recovery (Chinese) |
| [Four Token-Saving Mechanisms](docs/技术文档-省token四机制.md) | Source-level breakdown of compaction, trimming & rules (Chinese) |
| [Implementation & Architecture Details](docs/技术文档-精简预设实现.md) | Bundle layout, source sync chain, installer merger & verification gates (Chinese) |
| [Research & Experiment Archive](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md) | Historical benchmarks & reproduction commands (Chinese) |
| [Preset ID Contract & Upgrades](docs/预设-id-契约与升级.md) | Two-track alias architecture & zero-rewrite guarantee (Chinese) |
| [fl-bash README](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md) · [SECURITY.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/SECURITY.md) | Sandbox policy, classifier rules & security contact |

---

## Version History

### v0.4.6-alpha2 (2027-01-01)

- Requires DSH `0.4.0-rc.2` or later. Both presets cap quotes at 5,000 tokens by default and respect manual overrides.
- Switching plan mode now repeats fewer tool descriptions. Hiding `pwsh` also removes its prompt. Extra concurrency flags and hybrid guidance are opt-in.
- Windows x64 bundles `fl-bash 1.2.9`. Automatic background jobs remain off by default. When enabled, they return initial output after a default wait of 90 seconds.

### v0.4.6-alpha1 (2026-12-31)

- Both Flash presets restore `cua_run_code` on DSH `0.4.1-alpha.1`. Existing desktop tool settings and preset IDs in saved sessions are preserved.
- Preset names, settings, Plan Mode and new approval cards support Chinese, English and Russian. Switching languages keeps the DSH connection open. Thanks to [@exxperto](https://github.com/exxperto)!
- Windows x64 bundles `fl-bash 1.2.7`, which fixes overwritten backups during batch copies. Long scripts can use standard input even when no standby process is available.
- Read-only queries such as `git branch -avv` trigger fewer prompts. When falling back from the sandbox, changing the output path or switching to append mode requires fresh approval.

### v0.4.5 (2026-12-27)

This version was published manually to npm without provenance. `0.0.0-stage` is a historical placeholder and `0.3.3` is deprecated.

- Adds support for DSH `0.4.0-rc.1` and keeps tool descriptions stable for prompt caching. Fixes `binding resolution must be lossless JSON` errors in `run_code` when multiple copies of PTC are installed.
- Plan Mode applies the last selection before the next model request. Fixes duplicate reviews within a step, delayed approvals being mistaken for cancellations, and sessions picking up each other's plans in a shared workspace.
- Bundles `fl-bash 1.2.3` on Windows x64 with fixes for empty paths, backup directories and appending a file to itself. Includes background jobs, long-running command monitoring and the session compatibility fixes from both alpha releases.
- Fixes stalled settings saves and the context retention ratio shown in the efficiency panel. Preset IDs, default compaction thresholds and legacy session mappings are unchanged.

### v0.4.5-alpha2 (2026-12-25)

- Run Windows builds and tests as DSH background jobs with `fl_bash`. After 10 seconds, the monitor shows live output and lets you inspect the process tree, check resource use or stop a command.
- Upgrade to `fl-bash 1.1.7` for CP936 filenames and byte patterns in `grep`. The plugin preserves exit codes and supports `encoding: "raw"` for byte-exact output.
- Keep the preset and session fixes for DSH `0.4.0-alpha.1`. The minimum host version remains `0.2.1-rc.5`.

### v0.4.5-alpha1 (2026-12-24, preview)

- Restores both presets and existing sessions on DSH `0.4.0-alpha.1`. The minimum supported host remains `0.2.1-rc.5`.
- Improves the first Windows desktop call and PowerShell quoting guidance. `fl_bash` includes a Python path argument example and bundles `fl-bash 1.1.4`.

### v0.4.4 (2026-12-22)

- **Context settings**. Adjust the compaction threshold and retained tokens for each preset in Flash Presets. Existing manual overrides still apply.
- **Balance preset**. `v3.5 balance` now uses 4 rules instead of 13 and defaults to 35% compaction, down from 40%. `lean v3.5` stays at 25%. Existing sessions keep their preset IDs.
- **Compatibility**. Bundles [fl-bash 1.1.2](https://github.com/LarryE135/fl-bash/releases/tag/v1.1.2) and fixes plan mode exit, tool visibility, hot upgrades and Windows sandbox concurrency.

### v0.4.3 (2026-12-20)

- **Adaptive hybrid presets**: shipped `lean-v3.5` (`25%` efficiency-first) and `lean-v3.5 balance` (`40%` long-context balance) with direct `skill`/`cua_run_code` + zero-overhead recovery under Computer Use, automatic pure PTC fallback otherwise, and two-track routing for 9 legacy preset IDs.
- **Windows `fl-bash 1.0.10` & `pwsh` isolation**: updated bundled [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10), isolated `pwsh` by default in Windows Flash presets, and added staged execution to eliminate upgrade file locks.
- **Full-repo audit hardening**: verified across 10 DSH releases (`0.2.1-rc.5` through `0.3.0-rc.4`).

<details>
<summary>Earlier releases overview (full notes in CHANGELOG.md)</summary>

| Release | Date | Highlights |
|---|---|---|
| **v0.4.2** | 2026-12-15 | Zero-token efficiency/acceptance panels, `fl-bash 1.0.6`, Desktop BOM fix (#124) & crash summary (#125) |
| **v0.4.1** | 2026-12-12 | `fl-bash 1.0.4`, dropped DSH upper version ceiling (`>=0.2.1-rc.5`), host-respecting PTC mode |
| **v0.4.0** | 2026-12-10 | Assess plan mode, prefix-cache stabilization, 3-mode compaction, `fl-bash` sandbox standby pool (10.8×), package checksums & release workflow setup |
| **v0.3.5** | 2026-12-05 | `fl-bash 1.0.2` security fix, DSH system sandbox by default (prompts 18 → 0 in a 40-command session) |
| **v0.3.4** | 2026-11-27 | Plugin page 6 → 4 consolidation & initial bundled Windows `fl-bash` |
| **v0.3.2** | 2026-11-17 | Auto-approve glyph animation, default context trimming, delivery gate off by default & `#29` review timeout guard |

Full changelog: [docs/CHANGELOG.md](docs/CHANGELOG.md).

</details>

---

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
