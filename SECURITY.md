# Security Policy

## Supported versions

The latest published dsh-flash-presets line on npm and main on GitHub receive fixes.
Older minors get fixes only when the issue is trivially backportable.

## Reporting a vulnerability

Please do not open a public issue for security reports. Use GitHub private vulnerability
reporting at <https://github.com/LarryE135/dsh-flash-presets/security/advisories/new>.
Expect an acknowledgement within 7 days, and a fix or a documented mitigation within 30 days.

## What this package can and cannot do

Installing dsh-flash-presets adds @deepseek-ai/dsh-agent-preset rows and runtime components to the target DSH profile
through a Cordis bundle patch (cordis.patch.yml) plus preset YAML. It does not patch host source
at runtime and does not read credentials; normally it reads a session header only to resolve the
workspace directory, and when the user explicitly opens the Web UI **Efficiency / Acceptance**
panel (`GET /api/plan-mode/insights`), `lib/insights.js` reads up to 20,000 events on the active
session branch locally (in-memory summary only, never uploaded or persisted). Four runtime capabilities are worth stating
plainly:

- `lib/fl-bash-row.js` / `lib/fl-bash.js` (**on by default on Windows x64 since 0.3.4**; skipped on
  macOS, Linux, and Windows ARM64) registers the `fl_bash` shell tool backed by the bundled
  `vendor/win32-x64/flash-sh.exe` binary. To avoid Windows file-lock collisions during plugin
  upgrades, `lib/fl-bash/runtime-bin.js` stages `flash-sh.exe` into a per-process subdirectory
  under `%LOCALAPPDATA%\dsh-flash-presets\runtime` (verifying every path component is a real,
  non-symlink directory, copying exclusively with `COPYFILE_EXCL`, marking it read-only `0o500`,
  re-verifying the SHA-256 digest against the bundled binary before execution, and cleaning up on
  process exit or stale-PID startup). When DSH provides a sandbox (`ctx.sandbox`), every run is
  wrapped with `ctx.sandbox.confine` into the same file sandbox as DSH's own pwsh / bash tools
  (including confined one-shot `flash-sh --standby` workers in `SandboxedStandbyPool`, strictly keyed
  by the fresh `confinement.argv` + `enforcement`, never reused across modes/sessions or on one-shot
  escalations, and fail-closed retrying through `ctx.sandbox.confine` if a pre-warmed pipe breaks), and only
  sandbox escalations (allowed once, never remembered), selected build runners and indirect compiler arguments, writes to code/config paths inside the
  workspace (including output options and argv path targets of unmodeled external tools such as
  compilers, key generators, and converters, with head+tail command previews on >2,000-char
  commands), and force-push / publish commands prompt. The classifier cannot predict every
  side effect of existing scripts, project configuration or custom programs. Review untrusted
  projects before running build tasks. Without a sandbox it falls back to the
  per-command classifier: commands then execute **outside DSH's file sandbox** with your
  user privileges, and protection relies on `approval: "sandboxed"` (default: prompts for approval in
  every non-full-access session and fails closed if approval cannot be obtained), per-session
  category memory that refuses to cache dangerous, out-of-workspace (realpath-checked), UNC/device,
  inline-eval, env-mutating, or unparseable commands, and environment sanitization that strips
  credential-like variables and credentialed URLs before spawning the child process. When DSH's
  `jobs` service is present, `fl_bash` also supports DSH-owned background jobs
  (`run_in_background: true` via `lib/fl-bash/jobs.js`): DSH owns admission, job IDs, output
  retention, and per-agent access control (`job_list` / `job_output` / `job_kill`), while every
  background run remains bound by the same approval, sandbox, and timeout controls and is cancelled
  on agent disposal or plugin unload. To disable `fl-bash`, switch off the `fl-bash` component in
  the DSH Plugins page, set `- id: fl-bash` with `config: { enabled: false }` in
  `cordis.patch.yml`, or set `DSH_FL_BASH=0`.
- `lib/delivery-gate.js` (**off by default**) spawns a workspace-contained acceptance script when a
  turn stops (`verify.sh` on Linux/macOS; `verify.ps1` / `verify.sh` on Windows; the interpreter
  follows the file extension, symlinks escaping the workspace are refused, and a missing interpreter
  skips the gate instead of failing it). It refuses execution in `read-only` sessions and plan mode
  (as well as subagent or conversational/read-only turns), sanitizes the child environment via
  `childEnv()`, and on Windows resolves trusted absolute local `pwsh.exe` / `bash.exe` binaries
  (rejecting workspace/CWD, UNC, drive-relative, and `WindowsApps` stub paths, falling back to
  `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` for `.ps1`). Under
  `workspace-write`, it mandatorily wraps execution inside `ctx.sandbox.confine()` and fails closed
  (skips the gate) if `sandbox.confine` is unavailable, throws, or returns an invalid confinement
  result (note: DSH's `workspace-write` sandbox constrains filesystem writes, not outbound network
  or subprocess creation, so enable `delivery-gate` only in trusted workspaces); it runs unconfined
  (outside DSH's sandbox, with your user privileges and without an
  approval prompt) only when `sandboxPolicy` is absent or set to `danger-full-access`.
- `lib/client.js` (the plan-mode / settings / monitor UI) and the 7 local HTTP routes
  (`/api/plan-mode/state`, `/api/plan-mode/progress`, `/api/plan-mode/insights`,
  `/api/flash-presets/core`, `/api/flash-presets/settings`, `/api/flash-presets/monitor`, and
  `/api/flash-presets/monitor/abort`) talk only to the DSH web server and make no third-party
  network requests. Every GET and POST route authenticates the caller against the DSH host identity
  first (fail-closed): on DSH `0.2.1-rc.5`–`0.2.2-rc.5` via `ctx.connection.admit(req)`, verifying
  the DSH Host/Origin fence, signed browser/API session credential (`401` if unauthenticated, `403`
  if untrusted), and owner principal (`peer.principal.kind === "owner"`, `403` otherwise); on DSH
  `0.2.3+` via route-level `auth: "required"` and owner `peer` verification. No fallback to
  `requestRejection(req)` is used; missing, malformed, or failing host authentication fails closed
  (`503` / `401`) and never falls back to header-only checks.
  Supplemental browser same-origin checks (`sameOrigin`: `Sec-Fetch-Site`, `Origin === Host`) are
  enforced on every route after host authentication, and the custom header `x-plan-mode-client: 1`
  is enforced on all write (`POST`) routes as well as `GET /api/plan-mode/insights`,
  `GET /api/flash-presets/settings`, and `GET /api/flash-presets/monitor`.
- Opt-in Windows process-tree sampling (`lib/monitor-route.js`, `GET /api/flash-presets/monitor`
  with `&processes=<taskId>`): invoked **only on explicit user click** ("View process tree" in the
  Monitor tab) for an active `fl_bash` task running longer than 10 seconds in the live session. It
  spawns `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`
  (`-NoProfile -NonInteractive -EncodedCommand`) running `Get-CimInstance Win32_Process` **outside
  DSH's file sandbox** with your user privileges. It never accepts caller-supplied PIDs (resolving
  the root PID strictly from the in-memory live-session task UUID), strips command lines,
  arguments, and file paths (returning only PID, depth, process name capped at 96 characters,
  working-set MiB, and CPU seconds), validates `CreationDate` timestamps (`child.Born >= parent.Born`)
  against PID reuse, and bounds execution with a global 3 s coalesced `Win32_Process` snapshot
  cache (sharing in-flight and recent snapshots across concurrent requests, with waiter-refcount
  cancellation that aborts the subprocess once all coalesced waiters disconnect), a 10 s timeout,
  and a 64-node cap.

Uninstalling restores the profile's previous dependency, bundle and patch layers.

Note on `package-checksums.json` (`lib/package-integrity.js`): the startup checksum check is an
advisory detector for accidental manual edits inside `node_modules/dsh-flash-presets/` (emitting a
warning when files differ or when the manifest itself is missing/corrupted); it is not a
cryptographic tamper-resistance boundary against a local process that already has write access to
the installed package directory.

Vulnerabilities in DeepSeek Harness itself or in @deepseek-ai/dsh-agent-preset should be
reported to their maintainers.
