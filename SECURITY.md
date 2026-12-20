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
session branch locally (in-memory summary only, never uploaded or persisted). Three runtime capabilities are worth stating
plainly:

- `lib/fl-bash-row.js` / `lib/fl-bash.js` (**on by default on Windows x64 since 0.3.4**; skipped on
  macOS, Linux, and Windows ARM64) registers the `fl_bash` shell tool backed by the bundled
  `vendor/win32-x64/flash-sh.exe` binary. When DSH provides a sandbox (`ctx.sandbox`), every run is
  wrapped with `ctx.sandbox.confine` into the same file sandbox as DSH's own pwsh / bash tools
  (including confined one-shot `flash-sh --standby` workers in `SandboxedStandbyPool`, strictly keyed
  by the fresh `confinement.argv` + `enforcement`, never reused across modes/sessions or on one-shot
  escalations, and fail-closed retrying through `ctx.sandbox.confine` if a pre-warmed pipe breaks), and only
  sandbox escalations (allowed once, never remembered), writes to code/config paths inside the
  workspace, and force-push / publish commands prompt. Without a sandbox it falls back to the
  per-command classifier: commands then execute **outside DSH's file sandbox** with your
  user privileges, and protection relies on `approval: "sandboxed"` (default: prompts for approval in
  every non-full-access session and fails closed if approval cannot be obtained), per-session
  category memory that refuses to cache dangerous, out-of-workspace (realpath-checked), UNC/device,
  inline-eval, env-mutating, or unparseable commands, and environment sanitization that strips
  credential-like variables and credentialed URLs before spawning the child process. To disable
  `fl-bash`, switch off the `fl-bash` component in the DSH Plugins page, set
  `- id: fl-bash` with `config: { enabled: false }` in `cordis.patch.yml`, or set `DSH_FL_BASH=0`.
- `lib/delivery-gate.js` (**off by default**) spawns a workspace-contained acceptance script when a
  turn stops (`verify.sh` on Linux/macOS; `verify.ps1` via `pwsh` / `powershell.exe` on Windows;
  the interpreter follows the file extension, symlinks escaping the workspace are refused, and a
  missing interpreter skips the gate instead of failing it). The script runs with your user
  privileges, outside DSH's sandbox and approval flow.
- `lib/client.js` (the plan-mode panel) and the local HTTP routes (`/api/plan-mode/state`,
  `/api/plan-mode/progress`, `/api/plan-mode/insights`, `/api/flash-presets/core`) talk only to the DSH web server and
  make no third-party network requests. Every GET and POST route authenticates the caller against
  the DSH host identity first (fail-closed): on DSH `0.2.1-rc.5`–`0.2.2-rc.5` via
  `ctx.connection.admit(req)` (falling back to `requestRejection(req)`), verifying the DSH
  Host/Origin fence, signed browser/API session credential (`401` if unauthenticated, `403` if
  untrusted), and owner principal (`peer.principal.kind === "owner"`, `403` otherwise); on DSH
  `0.2.3+` via route-level `auth: "required"` and owner `peer` verification. Missing, malformed, or
  failing host authentication fails closed (`503` / `401`) and never falls back to header-only
  checks. Supplemental browser origin (`Sec-Fetch-Site`, `Origin === Host`) and write CSRF header
  (`x-plan-mode-client: 1`) checks remain enforced after host authentication.

Uninstalling restores the profile's previous dependency, bundle and patch layers.

Vulnerabilities in DeepSeek Harness itself or in @deepseek-ai/dsh-agent-preset should be
reported to their maintainers.
