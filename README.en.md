<p align="center"><strong>dsh-flash-presets</strong></p>

<p align="center"><a href="README.md">中文</a> | <strong>English</strong></p>

<p align="center">
  <a href="https://github.com/LarryE135/dsh-flash-presets/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/LarryE135/dsh-flash-presets?style=flat-square&color=eab308"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm" src="https://img.shields.io/npm/v/dsh-flash-presets?style=flat-square&color=cb3837"></a>
  <a href="https://www.npmjs.com/package/dsh-flash-presets"><img alt="npm downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FLarryE135%2Fdsh-flash-presets%2Fbadges%2Fbadges%2Fdownloads.json&style=flat-square"></a>
</p>

# dsh-flash-presets

An efficiency bundle for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) tuned for DeepSeek V4.1 Flash. Ships as a single DSH bundle (`dsh.bundle`) containing **lean PTC agent presets**, **two-phase plan mode**, **read-only `glob` / `grep` concurrency**, and a **bundled Windows Bash tool (`fl_bash`)** — without modifying host source files.

The premise is straightforward: auto-compaction at 25% for efficiency-first adaptive hybrid `lean v3.5` and 40% for long-context `v3.5 balance` (formerly `v3.7`, both retaining 20k with configurable `eager` / `late` / `off` modes and user-override preservation), trim oversized tool output, disable rarely used tools, batch calls through `run_code` (both active presets lift `skill` and `cua_run_code` alongside R2b recovery when Computer Use is active, collapsing to pure PTC otherwise, while transparently routing all legacy `v3`, `v3.7`, `v3 balance` and earlier sessions in memory), and replace slow PowerShell / Git Bash cold starts on Windows with a single-binary native Bash interpreter. None of this raises the model's reasoning ceiling; it cuts the tokens and wall time spent on tasks the model can already solve.

> Current version: 0.4.3 · presets `lean v3.5` / `v3.5 balance` (retired `v3` / `v3.7` / `v3 balance` hidden from GUI and routed transparently via two-track aliases) · `plan-mode v1` (1.0.0) · requires DSH `>=0.2.1-rc.5` (falls back to native PTC if the hybrid registry is unavailable). CI covers `0.2.1-rc.5`, `0.2.2-rc.1`, `0.2.2-rc.3`, `0.2.2-rc.5`, `0.2.3-alpha.4`, `0.3.0-alpha.1`, `0.3.0-rc.1`, `0.3.0-rc.2`, `0.3.0-rc.3` and `0.3.0-rc.4`. Compatibility with later releases depends on testing.
> Windows x64 includes [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10). Both active Flash presets expose only `fl_bash` as their default shell. Set `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` to restore `pwsh` alongside it. Switch sessions using `v3.5` / `v3.5 balance` before downgrading to 0.4.2.
>
> **Version pinning**: Always pin the exact version (`github:LarryE135/dsh-flash-presets#v0.4.3` or, once available on npm, `dsh-flash-presets@0.4.3`). Do not use a `^0.3` range (it may resolve to the deprecated `0.3.3`), and do not install `0.2.5` (cannot create sessions on DSH `0.2.2-rc.1`, #19). On release day, pnpm 11's default 24-hour `minimumReleaseAge` cooldown can silently pull the previous release for bare package names — use the GitHub tag or the release tarball if this happens.

---

## Contents

- [What Ships in One Bundle Card](#what-ships-in-one-bundle-card)
- [Quick Install & Verification](#quick-install--verification)
- [Benchmarks](#benchmarks)
- [Components in Detail](#components-in-detail)
- [Runtime Component Switches](#runtime-component-switches)
- [Upgrading from Older Releases](#upgrading-from-older-releases)
- [Fit, Troubleshooting & Known Limitations](#fit-troubleshooting--known-limitations)
- [Development & Verification](#development--verification)
- [Version History](#version-history)

---

## What Ships in One Bundle Card

The bundle adds **4 components** to the DSH Plugins page (GUI preset picker shows only `lean v3.5` and `v3.5 balance`; retired `v3`, `v3.7`, `v3 balance`, `v3.6` and earlier IDs are hidden and resolved transparently via two-track in-memory aliases).

| Component | Row ID | Default | Role |
|---|---|---|---|
| **Lean Hybrid v3.5 (`lean-v3.5`)** | `preset-flash-lean-ptc-v3-5` | Enabled (default preset) | Efficiency-first (`0.25` / 20k): 13 rules preserving `3+` batch folding + adaptive hybrid tools (pure PTC when CUA is off) + R2b recovery |
| **Lean Hybrid v3.5 balance (Adaptive + R2b)** | `preset-flash-lean-ptc-v3-5-balance` | Enabled (formerly `v3.7`) | Long-context balance (`0.40` / 20k): adaptive hybrid tools (direct `skill` & `cua_run_code` with CUA on; pure PTC otherwise) + R2b recovery |
| **Flash Lean Presets (runtime)** | `flash-presets` | Enabled (`deliveryGate` off) | Read-only `glob`/`grep` concurrency, plan mode, prompt prefix caching, Windows shell isolation, adaptive hybrid guidance & R2b recovery, two-track legacy preset aliases (`v3` etc. → `v3.5`; `v3.7`/`v3 balance`/`v3.6` → `v3.5 balance`) and an opt-in delivery gate |
| **fl-bash (Windows Bash)** | `fl-bash` | **On by default (Windows x64)** | Bundled `flash-sh.exe` (~1.9 MB) providing `fl_bash` with zero Git Bash / WSL dependency; gracefully skipped on other platforms |

> **Profile-wide runtime effects**: Two features apply across the target profile, not only to this package's presets — `glob`/`grep` read-only concurrency (`DSH_FLASH_PRESETS_CONCURRENCY=0` disables it), and the in-memory legacy preset-id alias layer (`DSH_FLASH_PRESETS_ALIAS=0` disables it). Two input-side lean patches are also applied (`tool-skill.catalogDescriptionMaxLength: 60` and disabling two DeepSeek-specific upload rows).

---

## Quick Install & Verification

### Option 1: Plugin Manager (Recommended)

Choose one of these installation methods (the bundle includes adaptive hybrid `lean v3.5` and `v3.5 balance`, two-track legacy routing, plan mode, and `fl-bash`). On Windows, fully quit DSH and wait for its old shells to exit before upgrading from 0.4.2 or earlier.

```console
# Install from the GitHub tag
dsh plugin --profile web add github:LarryE135/dsh-flash-presets#v0.4.3

# Or download the release tarball, run this in its directory and keep the file
dsh plugin --profile web add ./dsh-flash-presets-0.4.3.tgz

# Or pin the exact version once 0.4.3 is available on npm
dsh plugin --profile web add dsh-flash-presets@0.4.3
```

- `--profile` is typically `web` or `desktop` (entering the same spec in GUI **Plugins → Add plugin** is equivalent; presets do not activate under `headless`, and `acp` is untested).
- **DSH `0.2.3-alpha.4`**: for 0.4.0 use the npm package (`<0.2.4-0`); the GitHub tag `v0.4.0` still requires `<0.2.3-0`.
- **DSH `0.3.0-alpha.1` and newer**: use [0.4.3](https://github.com/LarryE135/dsh-flash-presets/releases/tag/v0.4.3) or newer. No `allow-version` override is needed. These host versions require Node `^24.22.3` or `>=26.13.1`.
- **Applying changes**: reload the page for `web`; **fully quit and restart** the app for `desktop` (profile patches are read at startup only).

### Option 2: Offline / Install Script (Presets Only)

Download an archive from [Releases](https://github.com/LarryE135/dsh-flash-presets/releases) or clone the tag (uses the DSH 0.1.7+ plugin-row patch mechanism; the pre-0.1.7 directory layout was removed in 0.2.6):

```bash
git clone --depth 1 -b v0.4.3 https://github.com/LarryE135/dsh-flash-presets.git
cd dsh-flash-presets
bash scripts/install.sh --profile web            # Windows: scripts\install.ps1 -Profile web
```

- Writes a single managed block (`v3.5` by default, converted to native PTC for standalone YAML, preserving existing `v3`, `Balance` and `v3-lite` compatibility rows on upgrade) into `cordis.patch.yml` with automatic backup & pruning; pass `--with-runtime` (`-WithRuntime` in PowerShell) to also add `ptc-runtime: persistent-in-memory`.
- Plan mode, legacy preset-id resolution, `glob`/`grep` concurrency, `fl-bash`, and adaptive hybrid tools + `v3.5 balance` ship only via the plugin card.
- **Either/or**: uninstall the script block (`--uninstall`) before switching to the plugin card to avoid duplicate preset rows (the installer refuses stacking with `exit 4` by default).

### Verify Installation

```bash
dsh --profile web --dump-config | grep -c 'id: preset-'           # Host defaults + 2 bundle presets (v3.5 and v3.5 balance)
dsh --profile web --dump-config | grep -c '^- id: flash-presets$' # Expect 1
dsh --profile web --dump-config | grep -c '^- id: fl-bash$'       # Expect 1
node scripts/doctor.mjs --profile web                             # Version, duplicates, !!js, YAML & exe integrity check
```

> For plugin-manager installs, the doctor script lives inside the profile: `node ~/.dsh/profiles/web/node_modules/dsh-flash-presets/scripts/doctor.mjs --profile web`.

### Update & Uninstall

- **Update**: pinned versions do not drift on `dsh plugin update`; re-run `dsh plugin --profile web add dsh-flash-presets@<new-version>`.
- **Uninstall**:

```console
dsh plugin --profile web remove dsh-flash-presets   # Plugin-manager install
bash scripts/install.sh --uninstall --profile web   # Script install (Windows: scripts\install.ps1 -Uninstall)
```

---

## Benchmarks

Every number below is tied to its own benchmark setup and sample size; do not compare absolute scores across different task sets.

### 1. End-to-End Agent Efficiency — DSH-Bench (110 Tasks × 6 Runs, Four Arms)

Same tasks, same model, same order (660 answered runs per arm; net wall time excludes startup and queueing): **`lean-v3` incurs no measurable accuracy drop while cutting both tokens and wall time**.

![Accuracy across the four arms (overall / coding / knowledge / long-horizon / office, axis starts at 60)](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-dsh110-accuracy.webp)

| Setup | Accuracy | Tokens | vs Standard | Cost / Answer | Net Time |
|---|---:|---:|---:|---:|---:|
| Standard | 84.1% | 128.63 M | — | ¥0.0805 | 12.2 h |
| Native PTC | 85.0% | 98.00 M | −23.8% | ¥0.0724 | 11.1 h |
| **lean-v3 · Windows** | **84.1%** | **83.77 M** | **−34.9%** | **¥0.0634** | **9.8 h** |
| **lean-v3 · WSL** | **84.8%** | **63.08 M** | **−51.0%** | **¥0.0551** | **7.0 h** |

![Net answering time across the four arms (mean / median / per correct answer)](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-dsh110-time.webp)

![Token mix and cost across the four arms (cache reads / uncached input / output)](https://raw.githubusercontent.com/LarryE135/dsh-flash-presets/main/docs/images/bench-dsh110-token.webp)

How to read it:

- All five dimensions (overall / coding / knowledge / long-horizon / office) stay **within ±4 points**; 0.1-point differences sit inside noise — the honest conclusion is "no measurable drop", not "smarter".
- Comparing against **Native PTC** isolates the preset's net impact from the PTC tool surface: **−14.5% tokens on Windows** / **−35.6% on WSL**. Quote the conservative Windows column by default.
- This 110-task × 6-run set is distinct from the 160-task [`dsh-bench`](https://github.com/LarryE135/dsh-bench) v1 set and earlier `n = 3` runs. Full breakdowns and reproduction steps: [DSH-Bench four-arm archive](https://github.com/LarryE135/dsh-flash-presets/blob/main/docs/%E7%A0%94%E7%A9%B6%E4%B8%8E%E5%AE%9E%E9%AA%8C%E5%BD%92%E6%A1%A3.md) (Chinese).

### 2. Windows Shell Performance — `fl_bash` vs Git Bash vs `pwsh`

On Windows, DSH ships only `pwsh`, forcing models into an unfamiliar shell while paying heavy PowerShell or Git Bash login-shell startup overhead on every command. Measured on Windows with the bundled Rust single-binary `flash-sh.exe` and its warm `--standby` pool:

#### Startup Latency & Memory

| Shell | Cold Start | Min | Startup RAM | `grep` 23MB Peak |
|---|---:|---:|---:|---:|
| **`fl_bash`** | **14.4 ms** | **12.5 ms** | **5.3 MB** | **5.6 MB** |
| `cmd.exe` | 14.3 ms | 13.0 ms | — | — |
| `gitbash -c` | 49.5 ms | 44.6 ms | 11.1 MB | — |
| `pwsh -NoProfile` | 350.6 ms | 335.3 ms | 80.7 MB | 265.2 MB |
| `gitbash -lc` | 385.4 ms | 354.5 ms | 13.2 MB | 13.3 MB |

#### Real DSH Tool-Layer Wait Time (End-to-End, ms)

Through the real DSH tool pipeline (`fl_bash` warm standby hits as low as **3 ms**):

| Task | `fl_bash` Tool | `gitbash` (via `pwsh` Tool) | `pwsh` Tool |
|---|---:|---:|---:|
| `echo` | **39** (min **3**) | 871 | 559 |
| `grep` 23MB | **24** | 886 | 1679 |
| `find` 3000 files | **114** | 937 | 607 |
| `git log` 50 commits | **61** | 964 | 666 |

#### 12 Workloads (Single-Call Median, ms)

| Workload | `fl_bash` | `gitbash -c` | `gitbash -lc` | `pwsh` | `fl` vs `gitbash -lc` | `fl` vs `pwsh` |
|---|---:|---:|---:|---:|---:|---:|
| No-op command | **14.4** | 49.5 | 385.4 | 350.6 | **26.8×** | **24.3×** |
| `grep -c` 23MB | **33.8** | 84.0 | 410.3 | 1499.6 | **12.1×** | **44.4×** |
| `wc -l` 23MB | **33.2** | 99.2 | 424.8 | 2543.4 | **12.8×** | **76.6×** |
| CSV sum (300k rows) | **102.1** | 110.7 | 476.8 | 1631.1 | **4.7×** | **16.0×** |
| Sort 100k integers | **30.4** | 138.6 | 469.6 | 844.4 | **15.4×** | **27.8×** |
| Recursive find (3000 files) | 121.0 | **113.9** | 466.6 | 379.9 | **3.9×** | **3.1×** |
| `git log` 50 commits | **72.3** | 126.9 | 496.5 | 419.5 | **6.9×** | **5.8×** |
| Shell loop (10k iters) | **18.4** | 98.5 | 418.6 | 301.9 | **22.8×** | **16.4×** |
| `base64` 23MB | **80.4** | 122.9 | 454.3 | 305.5 | **5.7×** | **3.8×** |
| `cat` 23MB byte count | **23.3** | 101.7 | 475.6 | 364.5 | **20.4×** | **15.6×** |
| `sed` replace (300k rows) | **45.8** | 259.2 | 570.1 | 3145.0 | **12.4×** | **68.7×** |
| Spawn Python child | **60.0** | 94.5 | 431.7 | 364.5 | **7.2×** | **6.1×** |

<details>
<summary>Expand: Net work time excluding startup (ms)</summary>

| Workload | `fl_bash` | `gitbash -c` | `gitbash -lc` | `pwsh` |
|---|---:|---:|---:|---:|
| `grep` 23MB | **19.4** | 34.5 | 24.9 | 1149 |
| `wc` 23MB | **18.8** | 49.7 | 39.4 | 2193 |
| CSV sum | 87.7 | **61.2** | 91.4 | 1280 |
| Sort 100k | **16.0** | 89.1 | 84.2 | 494 |
| `find` 3000 | 107 | **64.4** | 81.2 | 29.3 |
| `git log` | **57.9** | 77.4 | 111 | 69 |
| Loop 10k | **4.0** | 49.0 | 33.2 | ≈0 |
| `base64` 23MB | **66.0** | 73.4 | 68.9 | ≈0 (.NET) |
| `cat` 23MB | **8.9** | 52.2 | 90.2 | 13.9 (.NET) |
| `sed` 300k rows | **31.4** | 209.7 | 184.7 | 2794 |

</details>

---

## Components in Detail

### 1. Active Lean Presets & Four Token-Saving Mechanisms

| Mechanism | When It Acts | Setting | Effect |
|---|---|---|---|
| **Turn compaction** | Stored context grows large | Default thresholds of 0.25 for `v3.5` and 0.40 for `v3.5 balance`, with 20k retained, configurable via `eager` / `late` (`0.9`) / `off` or explicit ratio (preserves manual user overrides) | Keeps context peaks low by default; switch to `late` (`0.9`) for ultra-long sessions to avoid premature summaries while keeping `maxOverflowRetries` overflow rescue |
| **Output trimming** | Tool result enters context | Threshold 8192, keeps first 4096 / last 1024 chars | Prevents one huge tool output from blowing context |
| **Disabled plugins** | System prompt assembly | 6 rarely used plugins set to `disabled: true` | Drops fixed tool schema overhead |
| **Behavioral rules** | Every model step | `lean v3.5` and `v3.5 balance` (13 rules each; `v3.5` retains 3+ batch folding in Rule 7 alongside hybrid desktop separation) | Encourages cheap probes, batched calls, incremental edits, single-pass delivery |

| Preset | ID | Rules | Compaction | When to Use |
|---|---|---:|---|---|
| **Lean Hybrid v3.5 (`lean-v3.5`)** | `flash-lean-ptc-v3-5` | 13 | `0.25` / 20k (`late` 0.9 / `off` optional) | **Default.** Efficiency-first (upgraded `lean-v3`): preserves 3+ batch folding and 0.25 compaction, with adaptive hybrid tools + R2b recovery when CUA is on |
| **Lean Hybrid v3.5 balance (Adaptive + R2b)** | `flash-lean-ptc-v3-5-balance` | 13 | `0.40` / 20k | **Long-context balance** (formerly `v3.7`, bundle-only): direct `skill`/`cua_run_code` when CUA is active, automatic pure PTC fallback when CUA is off; see [adaptive hybrid guide](docs/lean-v3.7-hybrid.md) |

**Retired & consolidated presets**: legacy efficiency IDs (`flash-lean-ptc-v3` and five earlier IDs) resolve transparently to `flash-lean-ptc-v3-5`, while retired `flash-lean-ptc-v3-7`, `flash-lean-ptc-v3-balance`, and `v3.6` resolve to `flash-lean-ptc-v3-5-balance` (falling back to `v3.5` only if unavailable), all hidden from the GUI picker without modifying session logs. Historical test notes remain archived in [early v3.5 experiment](docs/lean-v3.5.md) and [v3.6 test setup](docs/lean-v3.6-crossover.md).

Leave shared compaction settings unset for per-preset defaults. Explicit `eager` or `default` selects 0.25 for both presets. Upgrade every client sharing a session before selecting `v3.5` / `v3.5 balance`. The adaptive hybrid runtime (`dsh-flash-presets/hybrid`) and `v3.5 balance` ship only in the bundle; standalone YAML script installs write `v3.5` converted to native PTC.

> Implementation notes with source line references: [four mechanisms write-up](docs/技术文档-省token四机制.md) (Chinese). Compared to the official PTC preset, this bundle omits `time-context` (no current date/time) and `tool-schedule`, and sets 6 rarely used plugins (`tool-plugin-manager`, `tool-workflow`, `tool-ralph`, `workflow-ptc`, `tool-subagent-codex`, `tool-subagent-claude-code`) to `disabled: true`.

### 2. `fl-bash`: Built-In Windows x64 Bash Tool (On by Default)

**Shell isolation** is enabled by default in both active Flash presets (`v3.5` and `v3.5 balance`, including resumed legacy sessions) on Windows x64. Once the bundled or standalone component registers `fl_bash`, DSH removes inherited `pwsh`, `pwsh7`, `powershell` and `powershell7` bindings from each Flash session’s `run_code` tools. The execution guard also rejects direct calls to those names. Other presets, file tools, approvals and sandbox rules stay unchanged.

**To restore both shells**, start DSH with `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` or set `config.preferFlBash.enabled` to `false` on the `flash-presets` row and restart. The environment variable takes precedence. Use `1` to enable isolation and `0` to disable it. The switch keeps its rc.2 name and preserves explicit opt-outs. Resumed sessions retire the old hint. A fresh session avoids PowerShell examples in previous messages.

If the component never registers or is unloaded, sessions retain their original shell access. Restricting `fl_bash`, failing a command or denying approval never enables PowerShell or causes an automatic retry. Isolation applies to DSH tools. Scripts and other programs can still start PowerShell subprocesses. Importing preset YAML alone omits the bundle runtime that applies this policy.

- **Self-contained**: `lib/fl-bash.js` and `vendor/win32-x64/flash-sh.exe` (~1.94 MiB, single-binary Rust shell with built-in coreutils / `grep` / `sed` / `awk` / `jq` / `diff` / `find` / `xargs`; open-source at [`LarryE135/fl-bash`](https://github.com/LarryE135/fl-bash)) ship inside this package and never shadow `bash`, `pwsh`, or `run_code`.
- **Platform behavior**: Registers `fl_bash` on Windows x64 only; macOS, Linux, and Windows ARM64 log one info line and skip gracefully. If the standalone `fl-bash` package is also installed, a process coordinator registers `fl_bash` only once (this bundle takes precedence).
- **Security boundary (important)**: when DSH has a sandbox provider (`ctx.sandbox`), every `fl_bash` run is wrapped with `ctx.sandbox.confine` into the same file sandbox as the built-in pwsh / bash tools (read-only / workspace-write / full-access behave the same), and approvals match the built-in tools: you are asked only when the model retries a sandbox-denied command with `sandbox_permissions` (allowed once, never remembered). Two extra cases always prompt: writes to workspace paths other tools run as code (`.git/`, `package.json`, `.npmrc`, `.env*`, `*.ps1`/`*.sh`, …, including writes whose target cannot be seen on the command line, such as `sh -c`, inline interpreters, or writes wrapped in `env`/`xargs`) and force-push / remote-branch deletion / publishing (`npm publish`, `cargo publish`, `gh release create`, …). To turn the sandbox off: `sandbox: off` or `DSH_FL_BASH_SANDBOX=0`. **When no sandbox is available** it falls back to the per-command approval below (never unconfined without approval), and `fl_bash` then runs **outside DSH's file sandbox** with your user privileges:
  - Default `approval: "sandboxed"`: prompts for confirmation in every non-full-access session and fails closed if approval cannot be obtained;
  - Pure read-only commands (`ls`/`cat`/`grep`/`find` without `-exec`/`-delete`, etc., with every file on the command line inside the workspace) run without a prompt (`jq` is not on that list, since it is looked up on `PATH` first);
  - Other safe commands are remembered per session **by individual command name and feature**: `|`, plus `>` and `&` bound to the command that uses them (approving `echo … > f` does not let `cat` write files); git is allow-listed: only read-only subcommands (`status`/`log`/`diff`/`show`/`blame`/…) share the `git` name; every other subcommand (`commit`/`add`/`checkout`/…) is remembered per subcommand, and ones that rewrite hooks/config/refs, unknown subcommands, aliases (`git co`) and `git flow` are confirmed every time; `git lfs` is remembered per lfs subcommand (`sub:git lfs pull`), except `install`/`uninstall`/`update`/`migrate`, which always prompt. Dangerous commands **always prompt**: writes to paths other tools run as code or config (`.git/`, `.husky/`, `package.json`, `.npmrc`, `.env*`, `conftest.py`, `setup.py`, `build.rs`, `*.ps1`/`*.sh`, …), archive extraction (`tar -x`, `unzip`, `7z x`), `rm -rf`, out-of-workspace writes resolved via `realpath`, UNC/device paths, `bash -c`/`eval`/`source`/`. script`/inline interpreter execution, `${!name}` indirect expansion, dangerous `tar`/`git` flags, mutations to `PATH`/`NODE_OPTIONS`/etc., and any unparseable syntax (guarded by 403 adversarial cases + 74 read-only/memory bypass cases + 165 cross-command borrowing / sensitive-write / extraction / git-subcommand / dot-source cases). Sensitive paths are checked against the write targets visible on the command line; see the plugin README for exactly what is covered;
  - Strips credential-like environment variables (`*KEY*`, `*PASSWORD*`, `*PASSWD*`, `*SECRET*`, `*TOKEN*`, `*CREDENTIAL*`, `*COOKIE*`, `*JWT*`, `*OAUTH*`, `*_PASS`, `*_PWD`, `*_PAT`, `*_AUTH` excluding `GIT_AUTHOR_*`, plus prefixes `DSH_*`, `AWS_*`, `GITHUB_*`, `GH_*`, `NPM_CONFIG_*`, `YARN_NPM_*`, `AZURE_DEVOPS_*`) and URLs containing credentials before spawning;
  - Full documentation and compatibility notes: [`plugins/flash-sh/README.md`](https://github.com/LarryE135/dsh-flash-presets/blob/main/plugins/flash-sh/README.md) (Chinese) and [SECURITY.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/SECURITY.md).
- **Turning it off**: toggle `fl-bash` off in the DSH Plugins page, set `- id: fl-bash` with `config: { enabled: false }` in `cordis.patch.yml`, or set `DSH_FL_BASH=0` (legacy `DSH_FLASH_SH=0` also works).

### 3. `run_code` Runtime Speed-Ups

- **PTC execution follows the host and user settings**: neither the bundle nor the standalone plan-mode plugin sets `ptc-runtime.executionMode`. DSH `0.2.2-rc.5` defaults to `per-call`; `0.2.3-alpha.4` and `0.3.0-alpha.1` default to persistent execution with cross-call redeclaration. Older persistent REPLs can reject reused top-level `const` names. Idle processes were observed after archival even on a clean `0.3.0-alpha.1` host. Set `per-call` explicitly if you do not need persistence.
- **Read-only `glob` / `grep` concurrency**: keep native declarations and supply missing markers on older hosts. PTC-only bindings are inspected without modification. Example startup log:

```text
[tool-concurrency] v0.4.3 生效｜targets=glob,grep｜sweep=500ms｜witness=glob=true grep=true｜scopes=1
```

> **Upgrading**: restart DSH to drop the old bundle override. Handwritten settings and managed blocks from `--with-runtime` are left intact. To remove only the latter, run `node scripts/tune-runtime.mjs --revert --profile web` from the package root (substitute your profile), then restart. `DSH_FLASH_PRESETS_CONCURRENCY=0` only affects read-only search concurrency, not PTC process lifetime.

### 4. Plan Mode (`plan-mode v1`, 1.0.0)

Composer icon and upward panel to the left of the input box, independent of your selected preset:

- **`off` (default)**: inactive; switching to `off` immediately exits native plan mode opened by this plugin (user-initiated `/plan` sessions stay untouched; run `/plan off` to exit manually).
- **`light`**: bridges DSH's native plan review card; after approval, execution follows the model's normal flow.
- **`assess` (Assessment & Inquiry mode)**: bridges DSH's read-only native plan mode with a concise assessment-first protocol — evaluates feasibility, difficulty, blockers, and options directly first, and clarifies user-owned choices via `ask_user_question` before drafting a plan; evaluation-only turns stay in plan mode without rushing into `exit_plan_mode`, and once a direction is confirmed and approved, execution hands off directly via native `exit_plan_mode` with no redundant synthetic `PHASE 2` steer (legacy `tier: "full"` configs and POSTs auto-migrate to `assess`).
- **Key capabilities**:
  - **Scope (`scope`)**: `auto` (default: plans on turn 1 and re-plans when task scope shifts), `always`, or `first`; turns that require planning use native review when available.
  - **Fallback without a native bridge (#109)**: `light` and `assess` require a current plan artifact before automatically continuing to execution. A closing question, an explicit request for confirmation, or a detected final delivery stops the nudge. Plan notices identify their source as `plan-mode-ui`, not user approval.
  - **Auto-approve (`autoApprove`)**: optionally approves `exit_plan_mode` automatically (v1.1 animated glyph) without touching normal `ask_user_question` prompts; in **`assess`** mode, auto-approval is conditional and activates only after the user has substantively answered an `ask_user_question` inquiry or sent a follow-up reply after an assessment message in the active cycle — plans submitted on turn 1 without prior inquiry fall back to the native review card (with the `#29` timeout guard kept active).
  - **PTC 10-minute review timeout guard (#29)**: blocks `run_code` calls invoking `exit_plan_mode` / `ask_user_question` without `timeoutMs >= 600000` (`DSH_FLASH_PRESETS_REVIEW_GUARD=0` disables).
  - **Prompt prefix-cache stabilization (#100 / #104)**: relocates DSH's native `plan:policy` out of `system` into append-only `runtime-context` (`<system-reminder>`, works even under `includeRuntimeContext: false`), keeps `TODO SYNC` and `assess` instructions invariant across states, delivers todo-lag nudges via `agent/pre-step` append-only messages, and places `plan-mode:protocol` (10211) and `exit_plan_mode` at the tail of `tools:sdk` so plan-mode transitions and todo nudges cause zero `system` mutations and preserve both tool-catalog and long-session `messages` prefix caching (`DSH_FLASH_PRESETS_PROMPT_CACHE=0` or `promptCache: { enabled: false }` disables).
  - **Headless / CI**: `DSH_PLAN_MODE_UI_HEADLESS=off` disables plan mode completely; `prompt` injects text without bridging review cards.
  - **Host-identity authentication**: every GET/POST route under `/api/plan-mode/*` and `/api/flash-presets/core` authenticates the DSH host `owner` identity first (fail-closed: `ctx.connection.admit` / `requestRejection` on DSH `0.2.1-rc.5`–`0.2.2-rc.5`, with route `auth: "required"` + `owner` peer handling for DSH `0.2.3+`; `401` unauthenticated, `403` untrusted/non-owner, `503` if host auth is unavailable), followed by supplemental `Sec-Fetch-Site`, `Origin`, and `x-plan-mode-client: 1` write checks. For LAN or reverse-proxy access, configure `trustedHosts` on DSH's `client-connection`.

#### Review a session in the Web UI

Open the plan icon beside the composer in a loaded conversation. **效率** (efficiency) and **验收** (acceptance) share one snapshot, even with plan mode off. Use **刷新** to update it. Viewing the report sends no messages to the model and runs no commands.

- **Efficiency** shows reported token usage, cache hits, tool time, PTC subcalls, consecutive failures, compactions and possible rereads after pruning. Expand the configuration section to check the PTC mode, concurrency declarations and the source of each compaction setting. The panel labels any fallback to preset values when live settings are unavailable.
- **Acceptance** uses the current turn’s approved plan or, if it has no list, the current task list. For a command check, use a list item such as ``- Run `npm test` ``. A verified command needs an exact match and a successful foreground exit code from the host. Model checkmarks appear separately.

The panel reads up to 20,000 events from the current branch on demand. It skips inherited history and archives and uploads nothing. Exit codes stay in memory. After a restart, the panel cannot infer success from command output.

### 5. Legacy Preset-ID Alias Layer & Delivery Gate

- **Legacy preset-id compatibility (`alias`)**: `v3.7`, `Balance` and `v3.6` prefer `v3.5 balance` (falling back to `v3.5` if unavailable). Retired `v3` and five earlier preset IDs (`flash-lean-ptc-v3`, `flash-lean-ptc-v3-lite`, `flash-lean-ptc-v1`, `flash-lean-ptc-v2`, `flash-lean-ptc`, `flash-lean`) resolve in memory to `flash-lean-ptc-v3-5` (entries with rule differences are marked `rulesDiffer: true`, logging a notice on first hit). **The runtime alias layer never scans or rewrites `sessions/`**. See [preset ID contract](docs/预设-id-契约与升级.md) (Chinese) and [`presets/legacy-preset-map.json`](presets/legacy-preset-map.json).
- **Delivery gate (`deliveryGate`, off by default)**: when enabled, runs workspace-contained `verify.ps1` (Windows) or `verify.sh` (Linux/macOS) at turn stop (`realpath`-confined to workspace), steering failure exit codes and output tails back to the model (up to `maxRounds: 2`). Enable via `deliveryGate.enabled: true` or `DSH_DELIVERY_GATE=1`.

---

## Runtime Component Switches

Override only the sections you need in `~/.dsh/profiles/<name>/cordis.patch.yml` (environment variables take precedence):

```yaml
- id: flash-presets
  config:
    toolConcurrency: { enabled: true }   # glob/grep concurrency (env: DSH_FLASH_PRESETS_CONCURRENCY=0)
    alias:           { enabled: true }   # legacy preset IDs (env: DSH_FLASH_PRESETS_ALIAS=0)
    planMode:        { enabled: true }   # plan-mode host; todoSync / lagTurns go here too
    promptCache:     { enabled: true }   # plan-mode prefix-cache stabilizer (env: DSH_FLASH_PRESETS_PROMPT_CACHE=0)
    preferFlBash:    { enabled: true }   # isolate PowerShell tools on Windows x64 (DSH_FLASH_PRESETS_PREFER_FL_BASH=0/1)
    hybridGuidance:  { enabled: true }   # v3.5 / v3.5 balance on-demand CUA examples & R2b tool recovery (env: DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0)
    compaction: {}                       # auto-compaction (v3.5 0.25, v3.5 balance 0.40, retain 20k; empty preserves top-level compaction-basic overrides; env: DSH_FLASH_PRESETS_COMPACTION=eager|late|off, _RATIO, _RETAIN)
      # mode: eager                      # optional: eager (explicit 0.25) | late (0.9 safety net, keeps overflow rescue) | off (manual /compact only)
      # thresholdRatio: 0.8              # optional explicit threshold ratio in (0, 1]
      # retainTokens: 20000              # optional explicit retained-tail token budget
      # auto: false                      # optional explicit boolean (also disables maxOverflowRetries rescue)
    deliveryGate:    { enabled: false }  # delivery gate (env: DSH_DELIVERY_GATE=0/1); maxRounds / scripts / timeoutMs

- id: fl-bash
  config:
    enabled: true                        # Windows x64 Bash tool (env: DSH_FL_BASH=0)
    approval: sandboxed                  # sandboxed | read-only | off
    approvalMemory: session              # session | off (reuse per-class approval in-session; dangerous commands always prompt)
    sandbox: auto                        # auto | off (0.3.5+: run inside the DSH sandbox; off = per-command approval; env: DSH_FL_BASH_SANDBOX=0/1)
```

> **Upgrade-safe customization (#101)**: **Do not hand-edit files inside `node_modules/dsh-flash-presets/`** — `dsh plugin update` overwrites the package directory. Put your overrides in `~/.dsh/profiles/<name>/cordis.patch.yml` under `- id: flash-presets` or use environment variables. If local edits inside the package are detected, startup logs and `node scripts/doctor.mjs --profile <name>` warn you and `--backup-local-edits` creates a timestamped backup before upgrading.
>
> Overrides written against pre-0.3.4 row IDs (`flash-presets-core`, `plan-mode-ui`, `flash-presets-alias`, `delivery-gate`, `flash-sh`) are automatically read back and translated at startup. To turn off only plan mode, set `planMode: { enabled: false }` — **do not disable the whole `flash-presets` row**, or legacy-session support and concurrency optimization will also stop.

---

## Upgrading from Older Releases

- **Stable preset IDs** include `flash-lean-ptc-v3-5` (default) and the bundle-only `flash-lean-ptc-v3-5-balance`. The runtime alias layer handles nine older IDs across both tracks (`v3` etc. → `v3.5`, `v3.7`/`balance`/`v3.6` → `v3.5 balance`). To keep the original `v1`, `v2`, or legacy `v3` rules, add a custom profile row.
- **Script installs lack the alias layer**: if your old patch contained `flash-lean-ptc-v3`, `flash-lean-ptc-v3-lite`, or `flash-lean-ptc-v3-balance`, `merge-presets` keeps `order: 99` compatibility rows; for earlier sessions, switch to the plugin card.
- **0.3.2 → 0.3.4**: plugin page rows consolidated from 6 to 4; if you previously wrote `config.enabled: false` on `plan-mode-ui` or `flash-presets-alias` (ignored in 0.3.2), it now takes effect — remove it if unintended.
- **Sessions stuck in plan mode prior to 0.3.4 (#45)**: pre-0.3.4 sessions lack persisted ownership metadata; run `/plan off` once in that session to clear it.
- Remove any standalone `dsh-plan-mode-ui` or legacy `dsh-flash-sh` packages before installing this bundle to avoid duplicate registration.

---

## Fit, Troubleshooting & Known Limitations

**Good fit**: coding, scripting, data processing, and deliverable-driven tasks with clear verification criteria, long sessions, and Windows workflows where shell startup latency hurts.
**Poor fit**: competition-grade problems beyond the model's ceiling (standard mode holds up better; see [measured evidence](docs/实测证据.md)), workflows relying on `time-context`/schedules/in-chat plugin installs, DSH `< 0.2.1-rc.5`, or untested non-Flash models.

### Troubleshooting

Run diagnostics first:

```bash
node scripts/doctor.mjs --profile web --all
node scripts/diag-preset-load.mjs --profile desktop
```

**Desktop startup fails with `failed to parse overlay` ([#124](https://github.com/LarryE135/dsh-flash-presets/issues/124))**

If the error points to line 1, column 4 of `cordis.patch.yml`, run `node scripts/doctor.mjs --profile desktop`. DSH 0.3.0-rc.1 fails to parse a UTF-8 BOM immediately followed by `- id:`. If the check finds a BOM, close DSH completely and run `node scripts/doctor.mjs --profile desktop --fix-bom`. It saves a byte-for-byte backup alongside the file and removes only leading BOMs. Plugin manager installs do not need `install.ps1`. The installer validates the proposed patch before writing it. A failed check leaves the original file and any BOM intact. If `js-yaml` is unavailable, the installer reports that it skipped YAML validation.

**Desktop exits with `[preset-alias]` in the crash log ([#125](https://github.com/LarryE135/dsh-flash-presets/issues/125))**

[DSH Desktop 0.2.2-rc.2](https://github.com/deepseek-ai/deepseek-harness/blob/ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c/apps/desktop/src/host-process.ts#L226-L264) appends recent stderr output to the nonzero exit code. Older versions sent a one-time notice about changed preset rules to stderr. That line confirms an alias was used. It cannot establish the reason for the exit. Normal notices now use `info` and actual load failures still emit warnings.

Find the matching `crash-*-host.log` in the app logs directory and substitute its path below. Run this from the repository or an updated plugin directory. DSH can be offline.

```bash
node scripts/diag-preset-load.mjs --crash-log "C:/logs/crash-2026-01-01T00-00-00-000Z-host.log"
```

The command reads one file (up to 2 MiB). You can share just the JSON output. It omits paths, session IDs and log text. `exitCode` gives three representations of one 32-bit code, or `null` if no code was recognized. `markers` records text matches in the [host error and diagnostic sections](https://github.com/deepseek-ai/deepseek-harness/blob/ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c/apps/desktop/src/crash-report.ts#L106-L133) only. A `false` value cannot rule out a failure.

If `hasHostDiagnostic` is `true`, inspect `--- host diagnostic` locally. Check the first exception in `--- error ---`. If no host stack was captured, check Windows Event Viewer under Windows Logs → Application for the faulting module, exception code and timestamp. The `--profile desktop` scan cannot enumerate Electron's `app.asar`. Avoid reinstalling packages solely because they remain unverified.

| Symptom | Likely Cause | Fix |
|---|---|---|
| Preset card shows "failed to load" | Custom preset still references removed `.../dsh-tool-subagent-control/list-agents` subpath (0.2.2-rc.1+) | Locate with `diag-preset-load.mjs` and delete that row |
| Slash commands vanish / `tool executor is unavailable` | Hot reload disposed an open session's composition | Restart DSH, or set `DSH_FLASH_PRESETS_SELFCHECK_HEAL=1` |
| Duplicate presets in picker | Script managed block stacked with bare rows or plugin card | Re-run installer to adopt bare rows, or `--uninstall` before using plugin card |
| `js-yaml` reports `unknown tag` | Raw preset source containing `!!js` copied manually | Run `node scripts/doctor.mjs --profile web --fix` |
| Presets disappear after DSH upgrade | An older bundle has a DSH version ceiling, or the profile did not load the plugin | Check `dsh --version` and the active profile. From 0.4.1 only DSH `>=0.2.1-rc.5` is required. Include versions and diagnostics when reporting regressions. |
| Tools (`glob`/`grep`) silently missing | Stale local `@deepseek-ai/*` copy mismatched with host DSH version | Follow section `[9]` of `doctor.mjs` output |

### Known Limitations

- Under the `headless` profile, presets and plan mode stay `pending` (`acp` is untested); use `web` or `desktop`.
- macOS has not been tested on physical hardware; scripts follow bash 3.2 rules and pass CI across Ubuntu, Windows, and macOS.
- Plan-mode state is visible to other plugins watching `planMode`; if a third-party plugin prompts during plan mode on pure Q&A turns, switch plan mode to `off`.
- Raise the model output token limit (≥ 120K, ideally 384K) and use one problem per session for long-thinking models.
- **DSH `0.3.0-alpha.1`**: the tested v3 and balance presets carry their own compaction and plan mode. They default to a `0.25` threshold and `20000` retained tokens and respect manual overrides. Built-in `Standard` / `PTC` sessions use host defaults.

### Using It from DSH Go (Mobile App)

- **Local mode** (DSH runs on the phone): `fl_bash` registers only on Windows x64, so it is not registered on the phone and the shell is DSH's native `bash`; presets, the `run_code` speed-ups, plan mode, and the delivery gate work as usual.
- **Remote mode** (the phone connects to DSH on a computer, e.g. DSH Remote or SSH "connect only"): `fl_bash` approvals appear on the app's native approval card. The card shows only the first 3 lines of the reason, so since 0.3.5 the reason reads "command / why it asks / inside or outside the sandbox", with the command on the first line (long commands are cut, with the number of hidden characters shown) and a Chinese version for Chinese UIs; the full explanation is visible in DSH Web on the computer.
- **Use "Allow all in this chat" with care**: once tapped, the app answers "allow once" to **every** later approval in that chat, including the commands `fl_bash` deliberately asks about every time (force pushes, publish commands such as `npm publish`, writes to `.git/hooks` / `package.json`, and so on). The plugin receives the same answer as a manual "Allow" and cannot tell the difference.
- **Change remote-host settings on the computer**: remote hosts have no DSH Go bridge, so `fl-bash` settings (`sandbox`, `approval`, …) cannot be changed in the app; use the plugin page in DSH Web on the computer, or edit `cordis.patch.yml`.

---

## Development & Verification

```console
npm run verify                             # 17 authoritative checks (sync-lib, sync-fl-bash, compose-bundle-patch, verify-fl-bash-release, core, session compat, upgrades and rollback, YAML, structure, lint, bench leak guard, versions, compat gate, bench table, bash 3.2, ps1, package checksums)
node plugins/flash-sh/test/unit.mjs        # fl-bash unit tests
node plugins/flash-sh/test/adversarial.mjs # fl-bash adversarial security suite (403 adversarial + 33 benign + 74 read-only/memory bypass + 165 borrowing/sensitive-write/extraction/git-subcommand/dot-source + 50 memory-still-works + 8 pathological glob)
bash scripts/selftest.sh                   # Installer / uninstall / merger / publish-guard E2E tests
node scripts/verify-session-compat.mjs     # 17 synthetic legacy-session checks covering 9 legacy IDs + negative controls
```

> These commands require a **full git clone** (`scripts/` contains 49 top-level scripts, 58 files including `scripts/lib/`; the npm tarball ships only runtime/diagnostic files per `package.json` `files`). `cordis.patch.yml` is generated via `npm run build` (`scripts/compose-bundle-patch.mjs`), and `lib/` / `vendor/` mirrors are synced by `sync-lib.mjs` and `sync-fl-bash.mjs` — never edit derived files by hand. See [CONTRIBUTING.md](https://github.com/LarryE135/dsh-flash-presets/blob/main/CONTRIBUTING.md).

---

## Version History

Full changelog: [CHANGELOG](docs/CHANGELOG.md) (Chinese). Compatibility matrix: [versions & compatibility](docs/版本与兼容性.md) (Chinese).

### v0.4.3 (2026-12-20)

- **Two adaptive hybrid presets with R2b recovery ([details](docs/lean-v3.7-hybrid.md))**: upgraded and unified both active presets as **Lean Hybrid v3.5 (`flash-lean-ptc-v3-5`, default `0.25 / 20,000`, efficiency-first with `3+` batch folding)** and **Lean Hybrid v3.5 balance (`flash-lean-ptc-v3-5-balance`, default `0.40 / 20,000`, long-context balance)**. When Computer Use is active, both expose top-level `skill` and `cua_run_code` with R2b error recovery and on-demand desktop guidance; when CUA is off or the host lacks the hybrid registry, they collapse automatically to native pure PTC while keeping the host's default `maxParallelSubCalls` (10).
- **Two-track legacy preset-id routing**: all nine legacy/retired IDs resolve transparently in memory without modifying session logs — efficiency track (`v3`, `v3-lite`, `v1`, `v2`, `flash-lean-ptc`, `flash-lean`) → `v3.5`; balance track (`v3.7`, `v3-balance`, `v3.6`) → `v3.5 balance` (falling back to `v3.5` if unavailable). Custom user presets with the same ID still take precedence.
- **Windows `fl-bash` 1.0.10 & shell isolation**: updated bundled `flash-sh.exe` to [fl-bash 1.0.10](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.10) with classifier and sandbox hardening; Flash sessions on Windows x64 isolate `pwsh` by default once `fl_bash` registers (`DSH_FLASH_PRESETS_PREFER_FL_BASH=0` restores both shells); launches the bundled shell from a staged copy to avoid upgrade file locks (fully quit DSH before upgrading from 0.4.2 or earlier).
- **Two-round full-repo audit hardening**: fixed session-migration filtering, big-integer preservation, and rollback conflict safety; pre-write validation and concurrent-save protection in installers; split-pane state isolation and serialized setting saves; legacy-host fallback and alias diagnostics. Verified across 10 DSH versions (`0.2.1-rc.5` through `0.3.0-rc.4`).

### v0.4.2 (2026-12-15)

- **Efficiency and acceptance**. Open the plan menu in Web to check token usage, cache hits, tool latency, failures and rereads. The checklist distinguishes verified commands from items the model marked complete. Both views work with plan mode off.
- **Plan mode**. Fixed stale guidance after exit and status mismatches after a review timeout. `/plan off` preserves the selected tier. A manual exit no longer counts as approval. Host time limits are unchanged.
- **Compaction and Desktop**. Web respects manual compaction settings in included profiles. Added patch BOM repair with backup and an offline crash summary. Routine alias notices now go to stdout.
- **Windows**. Bundled [fl-bash 1.0.6](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.6) fixes associative array appends, partial reads from pipes and redirection handling. If `taskkill` hangs during cancellation, the plugin tries to terminate the process directly after 1.5 seconds.
- **Compatibility**. Tested a clean install and an upgrade from 0.4.1 in DSH `0.3.0-rc.2` Web. Both preset IDs, the default compaction settings (`0.25` / `20000`) and user overrides are preserved.

### v0.4.1 (2026-12-12)

- **Windows `fl-bash` 1.0.4**: bundles the [official executable](https://github.com/LarryE135/fl-bash/releases/tag/v1.0.4) (1,805,824 bytes), fixing UTF-8 character reads, `mapfile` callbacks and `sed` ranges starting at zero. No separate Bash or MCP installation is needed.
- **DSH compatibility**: removed the upper bound; only DSH `>=0.2.1-rc.5` is required. This does not guarantee compatibility with future releases.
- **Windows Web tests**: both lean presets passed `run_code`, concurrent search and manual `/compact` on `0.3.0-alpha.1` and `0.3.0-rc.1`. We also verified plan approval on the alpha, and one-time `fl_bash` approval and the plan mode toggle on the RC. A local fixture supplied model responses; see the [compatibility notes](docs/版本与兼容性.md).
- **PTC (#118)**: respect the host or user setting instead of forcing a persistent runtime. Fixed a false standby report for native `glob` / `grep` concurrency in PTC-only sessions without changing scheduling.
- **Plan mode (#109 / #119)**: do not prompt for execution after a question or delivery, while awaiting confirmation, or without a plan for the current turn. Automatic reminders are plugin notices, not user approvals.

### v0.4.0 (2026-12-10)

- **Three-mode auto-compaction preserving manual user overrides (#99 / PR #105)**: keeps the default compaction threshold at **`0.25` (`eager`, `retainTokens: 20000`, `auto: true`)** while adding `eager` (0.25) / `late` (0.9 safety net with `maxOverflowRetries` overflow rescue) / `off` (manual `/compact` only) and explicit ratio/retain overrides. Resolution strictly follows `DSH_FLASH_PRESETS_COMPACTION*` env > `flash-presets.config.compaction` > top-level user `compaction-basic` config > default `0.25`, so manual settings survive upgrades.
- **Plan Mode `assess` inquiry mode & zero-mutation prompt prefix caching (#88 / #94 / #97 / #100 / #104)**: replaced `full` tier with `assess` (legacy `full` auto-migrates; drops redundant synthetic `PHASE 2` steer), gated `autoApprove` in `assess` on prior substantive user inquiry/confirmation, changed fresh-install default to `off + auto`, added `lib/prompt-cache.js` for zero-byte `system` mutations across plan-mode transitions and todo nudges, and shipped split-pane session isolation, 4-way zoom-aware adaptive popover placement (#89 / #98), and scope-aware health status in settings (#93).
- **`fl-bash` 1.0.3 & `SandboxedStandbyPool` (PR #84 / #86 / #105)**: updated bundled `flash-sh.exe` to `fl-bash 1.0.3` (1,814,016 B, SHA-256 `95984c30…ba4916`); added `SandboxedStandbyPool` pre-warming one-shot standby processes strictly inside `ctx.sandbox.confine`, cutting Windows sandboxed median latency from **141 ms → 11–13 ms** (~**10.8×** speedup); fixed Electron ASAR workdir handling (#102).
- **Upgrade-safe edit detection, modularization & OIDC provenance (PR #90 / #105 / #107)**: added `package-checksums.json` + `doctor --backup-local-edits` (#101), modularized `plan-mode-ui` and `fl-bash` around shared `host-auth.js`, added `.github/workflows/release.yml` (`npm publish --provenance`) and `verify-fl-bash-release.mjs`, and pruned obsolete assets/docs.
- **Round-8 full-repo audit remediation (PR #110)**: closed 7 P0 + 7 P1 `fl-bash` classifier/sandbox/env/UI bypasses (including always-confirm `git -c` in sandbox Route A and read-only memory isolation); hardened `delivery-gate`, `package-integrity`, `row-overrides`, and `plan-mode-ui` locking/state machine; added RFC 8878 multi-frame zstd parser; expanded `npm run verify` to 16 checks and enabled Windows `sandbox.mjs` (547/547) & `plan-mode-ui` (41/41) gates. See [CHANGELOG](docs/CHANGELOG.md) for details.

### v0.3.5 (2026-12-05)

- **Security fix (P0): bundled `flash-sh.exe` updated to fl-bash 1.0.2.** The 0.3.4 package on npm shipped **flash-sh 0.1.9** (`flash-sh --version` prints 0.1.9; exe sha256 `04c44cee…a60cd1`), where `${!x}` (indirect expansion) parsed the variable's value as code — e.g. `x='a}$(touch /tmp/PWNED)${b'; echo "${!x}"` actually ran `touch`. fl-bash 1.0.0 (swapped into `main` after 0.3.4, never published to npm) and 1.0.1 are affected too; versions before 0.1.9 were not tested but are most likely affected — **seeing 0.1.9 does not mean you are safe**. 1.0.2 reports `invalid variable name` and runs nothing. fl-bash users should upgrade to 0.3.5.
- **Behavior change: `fl_bash` now runs inside the DSH sandbox by default (#69).** When DSH provides a sandbox (`ctx.sandbox`) and the session is not full-access, every run is wrapped with `ctx.sandbox.confine` into the same file sandbox as the built-in pwsh / bash tools, and per-command approval is turned off: ordinary reads and writes in the workspace, `git commit` / `git push`, `npm test` / `npm run build` and so on no longer prompt. Measured on a full development session (search + edit files + npm + git, 40 commands): **18 → 0** prompts. Writes outside the workspace (e.g. `npm install` of a **new** dependency writes the global cache, `git config --global`) are denied by the sandbox; when the model retries with `sandbox_permissions` you are asked once (that call only, never remembered), so a session that installs new dependencies usually still sees one escalation prompt. Still confirmed every time: writes to paths that run as code outside the sandbox (`.git/`, `package.json`, `.npmrc`, `.env*`, `*.sh`/`*.ps1`, …, **including writes whose target is not visible on the command line**: `sh -c '…'`, `python3 -c` / `node -e` inline code, writes wrapped in `env`/`timeout`/`xargs`, `curl -O`/`wget` downloads named after the URL, `git apply` / `git am` patches, hand-built git objects (`git update-index --cacheinfo`, `read-tree`, …), `git fetch` / `git pull` from a URL on the command line, `git remote add` / `set-url`, `git clone`, `git submodule add`, `git --work-tree` / `GIT_WORK_TREE` / `git -C` / `git worktree add` pointing at `.git/`, `.husky/` and other sensitive directories, package-manager config writes (`yarn config set`, `yarn set version`, `npm config set --location project`), …; `dd of=`, `git mv`, `curl -o`, `ln` and `chmod` are judged by the files on the command line; `../package.json` after a `cd` into a subdirectory, or after the working_directory tool moved into one, is judged against the session's sandbox root as well; on the fallback route, writes after the working_directory tool moved outside the session root are still treated as writes outside the workspace), force-push / remote-branch deletion, and publishing (`npm publish` (including the `npm pub` abbreviation) / `unpublish` / `owner` / `access` / `dist-tag` / `deprecate`, `pnpm -r publish`, `cargo publish`, `twine upload`, `gh release create/upload/delete`, … — on both routes, never released by session memory).
  - New setting `sandbox: auto | off` (default `auto`) and environment variable `DSH_FL_BASH_SANDBOX` (`0` off, `1` on; overrides the setting). **To turn the sandbox off**, set `config: { sandbox: off }` under `- id: fl-bash` in `cordis.patch.yml`, or `DSH_FL_BASH_SANDBOX=0`; then, and whenever DSH has no sandbox or it fails to start, `fl_bash` falls back to per-command approval (the 0.3.4-style classifier; approved command classes are remembered for the session).
- **fl-bash approvals (round-4 audit)**: git global options that switch repository (`--git-dir` / `--work-tree` / `-C` / `--bare` …), git after `cd`, `git clone` and `fetch` / `ls-remote` / `pull` with a URL or path are confirmed every time; `unzip` counts as listing only when every option is a listing option; `mv` / `cp` / `install` `-t` / `--target-directory` check `DIR/<source name>` against sensitive paths and `cp -rT` always asks; glob bracket expressions follow bash rules; files written by `gunzip` / `unzstd` / `xz -d` … are write targets, and `jar` / `cpio` / `pax` / `expand` … always ask.
- Includes the sixth-round audit fixes and the fl-bash read-only auto-approval work (#66) merged to `main` after 0.3.4; see [CHANGELOG](docs/CHANGELOG.md).

### v0.3.4 (2026-11-27)

- **Plugin page 6 → 4 consolidation**: merged `flash-presets-core`, `plan-mode-ui`, `flash-presets-alias`, and `delivery-gate` into one `flash-presets` row with automatic legacy-override translation.
- **Bundled `fl-bash` (on by default on Windows x64)**: ships the 1.7 MB `flash-sh.exe` (0.1.9 with warm `--standby` pool) and fail-closed approval classifier inside the package.
- **Stability & CI**: three-state plan detection, `subCallId`-paired PTC in-flight tracking, `#45` clean goal-mode exit after switching plan mode off, and a real DSH `0.2.2-rc.5` dual-OS host-probe matrix in CI.
- **Round-six full-repo audit remediation & `fl-bash` v1.0.0 alignment on `main` (queued for the next release)**: fixed Issue `#56` multi-turn plan-review bypass, closed all 9 P0 `fl-bash` classifier bypasses + `StandbyPool`/spill hardening, fixed `delivery-gate` / `plan-mode-ui` locking, state machine, and native Windows test pass (34/34), closed script/publish-guard/CI/docs gaps, and aligned the bundled `flash-sh.exe` with the open-sourced [`LarryE135/fl-bash`](https://github.com/LarryE135/fl-bash) `v1.0.0` release (see [CHANGELOG](docs/CHANGELOG.md)).

### v0.3.2 (2026-11-17)

- Auto-approve button v1.1 glyph & trigger animation, default context trimming, delivery gate reverted to off by default, `scope` default `auto`, `#29` PTC 10-minute review timeout guard, plus round-three and round-four audit fixes. Earlier releases: [CHANGELOG](docs/CHANGELOG.md).
