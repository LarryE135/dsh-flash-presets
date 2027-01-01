#!/usr/bin/env node
// fl-bash 自测入口（npm test）：
//   node test/run.mjs                                   unit + adversarial + sandbox + sandbox-standby + output-exit，Windows x64 另测随包引擎
//   FLASH_SH_TEST_BIN=/path/flash-sh node test/run.mjs  + host（真实 cordis + dsh-tools 宿主：注册/执行/超时/截断/取消/审批/撞名）
//                                                       + read 回归（直接跑该可执行文件：管道 / here-string / heredoc 逐行读取）
//                                                       + 版本一致性（--version = package.json，vendor sha256 三处一致）
//                                                       + 进程树收尾（--timeout / 父进程被杀时整棵树都结束，job-tree.mjs）
//   DSH_HOST_NM=/path/node_modules ...                  host 改用这套宿主包（覆盖 engines.dsh 的整个范围），并同时运行 host-jobs（需宿主含 dsh-jobs-local / dsh-tool-jobs）
//   DSH_REAL_NM=/path/node_modules FLASH_SH_TEST_BIN=... node test/run.mjs
//                                                       + real-dsh（真实 DSH 安装：plugin add tgz / dump-config / 启动注册；需要 bash）
//   独立实机沙箱验证（不随 run.mjs 自动执行，需真实 DSH 系统沙箱）：
//     FLASH_SH_TEST_BIN=/path/flash-sh DSH_HOST_NM=/path/node_modules node test/sandbox-real.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const run = (cmd, args) => spawnSync(cmd, args, { stdio: "inherit", cwd: path.resolve(dir, ".."), windowsHide: true }).status === 0;
let ok = run(process.execPath, [path.join(dir, "unit.mjs")]);
ok = run(process.execPath, [path.join(dir, "adversarial.mjs")]) && ok;
ok = run(process.execPath, [path.join(dir, "sandbox.mjs")]) && ok;
ok = run(process.execPath, [path.join(dir, "sandbox-standby.mjs")]) && ok;
ok = run(process.execPath, [path.join(dir, "output-exit.mjs")]) && ok;
ok = run(process.execPath, [path.join(dir, "audit-shell.mjs")]) && ok;
if (process.platform === "win32" && process.arch === "x64") {
  ok = run(process.execPath, [path.join(dir, "check-flash-sh.mjs")]) && ok;
}
if (process.env.FLASH_SH_TEST_BIN || (process.platform === "win32" && process.arch === "x64")) {
  ok = run(process.execPath, [path.join(dir, "engine-regress.mjs")]) && ok;
}
ok = run(process.execPath, [path.join(dir, "host.mjs")]) && ok;
if (process.env.DSH_HOST_NM) {
  ok = run(process.execPath, [path.join(dir, "host-jobs.mjs")]) && ok;
} else console.log("host-jobs：跳过（未设置 DSH_HOST_NM）");
if (process.env.FLASH_SH_TEST_BIN) {
  ok = run(process.execPath, [path.join(dir, "read-regress.mjs"), process.env.FLASH_SH_TEST_BIN]) && ok;
  ok = run(process.execPath, [path.join(dir, "version.mjs"), process.env.FLASH_SH_TEST_BIN]) && ok;
  ok = run(process.execPath, [path.join(dir, "job-tree.mjs"), process.env.FLASH_SH_TEST_BIN]) && ok;
  ok = run(process.execPath, [path.join(dir, "standby-output.mjs"), process.env.FLASH_SH_TEST_BIN]) && ok;
} else console.log("read 回归 / 进程树收尾：跳过（未设置 FLASH_SH_TEST_BIN）");
if (process.env.DSH_REAL_NM) ok = run("bash", [path.join(dir, "real-dsh.sh")]) && ok;
else console.log("real-dsh：跳过（未设置 DSH_REAL_NM）");
console.log(ok ? "fl-bash 自测：全部通过" : "fl-bash 自测：有失败");
process.exit(ok ? 0 : 1);
