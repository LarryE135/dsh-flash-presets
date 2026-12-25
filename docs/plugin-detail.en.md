DeepSeek Harness presets tuned for DeepSeek V4.1 Flash: auto-compaction at 25% for adaptive hybrid lean v3.5 and 35% (~350K on a 1M window) for v3.5 balance (configurable `eager`/`late`/`off` modes while preserving manual user overrides), trimmed tool output, rarely used tools turned off, and calls folded into run_code. It does not raise the model's ceiling; it spends less budget on tasks the model can already do.

### Two active presets

| Preset | id | Rules | When |
| --- | --- | --- | --- |
| Lean Hybrid v3.5 (`lean-v3.5`) | `flash-lean-ptc-v3-5` | 13 | Default efficiency preset (0.25 / 20k): lowest tokens and fastest turnaround for everyday coding and batch work, keeps 3+ batch folding, direct `skill`/`cua_run_code` + R2b recovery when CUA is on, collapses to pure PTC otherwise |
| Lean Hybrid v3.5 balance (Adaptive + R2b) | `flash-lean-ptc-v3-5-balance` | 4 | Looser-constraint preset (0.35 / 20k): drops early-stop and turn-cap limits for complex debugging, refactors and long-context work, direct `skill`/`cua_run_code` + R2b recovery when CUA is on, collapses to pure PTC otherwise |

Select a preset for a new session. Both retain 20k by default. Compaction precedence: environment variables > **Settings → Flash Presets → Context Management** panel (`$DSH_HOME/flash-presets/settings.json`) > `flash-presets.config.compaction` > top-level `compaction-basic` > preset defaults. Explicit `eager` selects 0.25 for both. Legacy efficiency IDs (`v3` and five earlier historical IDs) resolve transparently to `v3.5` in memory, while retired `v3.7`, `v3 balance` and `v3.6` resolve to `v3.5 balance` (using native PTC if the hybrid registry is missing, falling back to `v3.5` only if unavailable).

### Runtime component (the "Flash lean presets" row)

Each feature starts independently when its host services are available.

- **run_code speed-up**: read-only concurrency for `glob` / `grep` (disable with `DSH_FLASH_PRESETS_CONCURRENCY=0`); PTC execution mode follows the host and user settings, without a bundle override.
- **Plan mode & Settings Workbench**: the plan / efficiency / acceptance button and popover next to the input (plus a conditional 4th Monitor tab and badge for active `fl_bash` tasks running over 10 seconds when both `planMode` and Web UI are enabled), configured under **Settings → Flash Presets** (Plan Mode, per-preset Context Management sliders, and Components & Extensions). Does not start on hosts without the web server.
- **Prefix-cache stabilizer**: relocates native `plan:policy` and todo-lag nudges out of `system` into append-only messages, keeps `TODO SYNC` and `assess` prompts invariant, and places `exit_plan_mode` at the tail of `tools:sdk` so long sessions preserve prefix caching across plan-mode transitions (disable with `DSH_FLASH_PRESETS_PROMPT_CACHE=0`).
- **Windows shell isolation** is enabled by default in both active Flash presets on Windows x64. Once `fl_bash` registers, it is the only built-in shell exposed to the model. Set `DSH_FLASH_PRESETS_PREFER_FL_BASH=0` and restart to restore both shells. Unloading the component restores the original tools. Other programs can still start PowerShell subprocesses.
- **Desktop and shell guidance** applies to both presets and resumed sessions mapped to them. On Windows, DeepSeek V4 and V4.1 Flash get desktop examples after reading the trusted `computer-use` skill. Shell hints cover incorrect tool names, PowerShell quoting and paths embedded in scripts, even when Computer Use is off. The plugin never retries actions automatically. Set `DSH_FLASH_PRESETS_HYBRID_GUIDANCE=0` to disable these hints.
- **Legacy sessions**: retired `v3` and five earlier historical preset IDs map to `v3.5`; retired `v3.7` / `v3 balance` / `v3.6` map to `v3.5 balance` (with `v3.5` fallback if unavailable), so old sessions still open. In memory only; session files are not rewritten.
- **Delivery gate** (off by default): when the workspace has `verify.sh` / `verify.ps1`, it runs at the end of a turn and hands failures back to the model.

To preserve settings across upgrades, set `planMode`, `toolConcurrency`, `promptCache`, `preferFlBash`, `hybridGuidance`, `compaction`, `alias` or `deliveryGate` in the `config` of the `flash-presets` row in your profile patch. Upgrades overwrite files in `node_modules/`. Overrides written against the old row ids (`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate`, up to 0.3.2) still apply. Turning the whole row off also turns off legacy-session support.

The Windows Bash tool **fl-bash** is a separate component on the plugin page (**on by default**, shipped in this package and ready once installed; the exe is about 2.43 MiB and the tool registers only on Windows x64, while other platforms just log one line). To turn it off, switch the row off on the plugin page, or set `config.enabled: false` on `id: fl-bash` (or the environment variable `DSH_FL_BASH=0`). When DSH has a sandbox it runs inside it like the built-in pwsh tool and only asks for sandbox escalations, writes to files other tools run as code (`.git/`, `package.json`, …), force-pushes and publishes; without a sandbox it falls back to per-command approval: pure read-only commands (`ls`, `cat`, `grep`, etc., with every file on the command line inside the workspace) run without a prompt, other safe commands are remembered once per command name per session, and dangerous commands always prompt.

Switch examples, measurements and the compatibility table: [GitHub](https://github.com/LarryE135/dsh-flash-presets).
