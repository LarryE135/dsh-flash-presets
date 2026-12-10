DeepSeek Harness presets tuned for DeepSeek V4.1 Flash: default 25% auto-compaction (configurable `eager`/`late`/`off` modes while preserving manual user overrides), trimmed tool output, rarely used tools turned off, and calls folded into run_code. It does not raise the model's ceiling; it spends less budget on tasks the model can already do.

### Two presets

| Preset | id | Rules | When |
| --- | --- | --- | --- |
| Lean PTC v3 (lean-v3) | `flash-lean-ptc-v3` | 13 | Default, for most everyday work |
| Lean PTC v3 balance | `flash-lean-ptc-v3-balance` | 3 | Fewer constraints, when the model needs room |

Pick one in the preset selector of a new session. Both share the same compaction / pruning settings (default `0.25` / retain 20k; configurable via `DSH_FLASH_PRESETS_COMPACTION=eager|late|off`, `config.compaction` on `id: flash-presets`, or top-level `compaction-basic`, preserved across upgrades).

### Runtime component (the "Flash lean presets" row)

Five features hang off this single row. Each starts as soon as the host services it needs are present; a missing service only holds back its own feature:

- **run_code speed-up**: read-only concurrency for `glob` / `grep` (disable with `DSH_FLASH_PRESETS_CONCURRENCY=0`); the bundle patch also sets a profile-wide persistent PTC runtime override (removed only by removing this plugin card).
- **Plan mode**: the plan button and panel next to the input; settings under Settings → Plan mode. Does not start on hosts without the web server.
- **Prefix-cache stabilizer**: relocates native `plan:policy` and todo-lag nudges out of `system` into append-only messages, keeps `TODO SYNC` and `assess` prompts invariant, and places `exit_plan_mode` at the tail of `tools:sdk` so long sessions preserve prefix caching across plan-mode transitions (disable with `DSH_FLASH_PRESETS_PROMPT_CACHE=0`).
- **Legacy sessions**: five historical preset ids map to `flash-lean-ptc-v3`, so old sessions still open. In memory only; session files are not rewritten.
- **Delivery gate** (off by default): when the workspace has `verify.sh` / `verify.ps1`, it runs at the end of a turn and hands failures back to the model.

To customize features safely across upgrades, configure `config.planMode` / `toolConcurrency` / `promptCache` / `compaction` / `alias` / `deliveryGate` under `id: flash-presets` in your profile patch (do not edit files inside `node_modules/`). Overrides written against the old row ids (`flash-presets-core` / `plan-mode-ui` / `flash-presets-alias` / `delivery-gate`, up to 0.3.2) still apply. Turning the whole row off also turns off legacy-session support.

The Windows Bash tool **fl-bash** is a separate component on the plugin page (**on by default**, shipped in this package and ready once installed; the exe is about 1.7 MB and the tool registers only on Windows x64, while other platforms just log one line). To turn it off, switch the row off on the plugin page, or set `config.enabled: false` on `id: fl-bash` (or the environment variable `DSH_FL_BASH=0`). When DSH has a sandbox it runs inside it like the built-in pwsh tool and only asks for sandbox escalations, writes to files other tools run as code (`.git/`, `package.json`, …), force-pushes and publishes; without a sandbox it falls back to per-command approval: pure read-only commands (`ls`, `cat`, `grep`, etc., with every file on the command line inside the workspace) run without a prompt, other safe commands are remembered once per command name per session, and dangerous commands always prompt.

Switch examples, measurements and the compatibility table: [GitHub](https://github.com/LarryE135/dsh-flash-presets).
