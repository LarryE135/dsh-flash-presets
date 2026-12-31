// SHELL-17：仅使用临时 profile，检查随包摘要和 Cordis 的整段 config 替换。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_BIN } from "../lib/index.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "flb-check-"));
const script = fileURLToPath(new URL("../scripts/check-flash-sh.ps1", import.meta.url));
const profile = path.join(home, "profiles", "desktop");
const pkg = path.join(profile, "node_modules", "dsh-flash-presets");
const bin = path.join(pkg, "vendor", "win32-x64", "flash-sh.exe");
const env = { ...process.env, DSH_HOME: home };
for (const k of Object.keys(env)) if (/^DSH_(?:FLASH_SH|FL_BASH)(?:_|$)/.test(k)) delete env[k];
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
try {
  write(path.join(profile, "package.json"), JSON.stringify({ dsh: { profile: { bundles: ["dsh-flash-presets"] } } }));
  write(path.join(pkg, "lib", "fl-bash.js"), "");
  write(path.join(pkg, "cordis.patch.yml"), "- insert:\n    - id: fl-bash\n      config: { enabled: true }\n");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.copyFileSync(DEFAULT_BIN, bin);
  for (const shell of ["powershell.exe", "pwsh.exe"]) {
    const run = (first, second, expected, { status = 0, execute = true } = {}) => {
      write(path.join(profile, "cordis.patch.yml"), first);
      write(path.join(home, "cordis.patch.yml"), second);
      const r = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-DshHome", home],
        { env, windowsHide: true, encoding: "utf8", timeout: 30000 });
      if (r.error?.code === "ENOENT" && shell === "pwsh.exe") return;
      assert.equal(r.status, status, String(r.error ?? "") + r.stdout + r.stderr);
      assert.equal(r.stderr, "");
      assert.match(r.stdout, new RegExp("fl-bash 组件 enabled=" + expected));
      if (execute) assert.match(r.stdout, /flash-sh 可执行，输出 ok/);
      else {
        assert.match(r.stdout, /未通过 SHA-256 校验，已跳过执行/);
        assert.doesNotMatch(r.stdout, /flash-sh 可执行，输出 ok|满足插件注册所需/);
      }
      return r.stdout;
    };
    fs.rmSync(bin + ".sha256", { force: true });
    const missing = run("", "", true, { status: 1 });
    if (!missing) continue;
    assert.match(missing, /flash-sh.exe.sha256，插件会拒绝注册/);
    assert.doesNotMatch(missing, /满足插件注册所需|无失败项|组件会注册/);
    write(bin + ".sha256", "0".repeat(64) + "\n");
    assert.match(run("", "", true, { status: 1, execute: false }), /sha256 不一致/);
    fs.copyFileSync(DEFAULT_BIN + ".sha256", bin + ".sha256");
    const legacy = "- id: flash-sh\n  config: { enabled: false }\n";
    const modern = "- id: fl-bash\n  config: { enabled: true }\n";
    const section = "- id: flash-presets\n  config:\n    flashSh:\n      enabled: false\n";
    const healthy = run(legacy + modern, "- id: fl-bash\n  config: {}\n", false);
    assert.match(healthy, /满足插件注册所需的摘要校验/);
    run(legacy + modern, "- id: fl-bash\n  config: null\n", false);
    run(legacy + modern, "- id: fl-bash\n  disabled: false\n", true);
    run(legacy, "- id: flash-sh\n  config: ~\n", true);
    run(section, "- id: flash-presets\n  config: { alias: { enabled: false } }\n", true);
    run(section, "- id: flash-presets\n  disabled: false\n", false);
    run("- id: flash-sh\n  disabled: true\n", "- id: flash-sh\n  disabled: false\n", true);
    run("- id: flash-presets\n  config: { flashSh: { enabled: false } }\n", "", false);
    console.log(shell + ": PASS missing and mismatched digests, config replacement and legacy overrides");
  }
} finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
