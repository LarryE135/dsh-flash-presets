// Windows locks a running image. Keep both standby pools and cold starts off the
// package manager's files, including installations made with copies or hardlinks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256File } from "./env.js?api=3";

const version = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const ownDirectory = /^v[\w.-]+-[a-f0-9]{16}-(\d+)-[a-zA-Z0-9]{6}$/;

function cleanup(dir) {
  // Never traverse links or remove files we didn't create. An active child can
  // still hold the image briefly on Windows; the next startup retries cleanup.
  try {
    if (fs.existsSync(dir) && fs.lstatSync(dir).isDirectory()) {
      const bin = path.join(dir, "flash-sh.exe");
      if (fs.existsSync(bin) && fs.lstatSync(bin).isFile()) {
        try { fs.chmodSync(bin, 0o600); } catch {}
        fs.unlinkSync(bin);
      }
      fs.rmdirSync(dir);
    }
  } catch {}
  return !fs.existsSync(dir);
}

export function stageRuntimeBinary(source, digest, root = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "dsh-flash-presets", "runtime")) {
  if (!/^[a-f0-9]{64}$/.test(digest) || !/^[\w.-]+$/.test(version)) throw new Error("Invalid runtime identity");
  if (!path.isAbsolute(root) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(root))) throw new Error("Invalid runtime directory");
  // Check each component before creating children. A final lstat alone follows
  // a junction in a parent and could clean up an unrelated directory.
  const base = path.parse(root).root;
  let current = base;
  for (const part of path.relative(base, root).split(path.sep)) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) {
      try { fs.mkdirSync(current, { mode: 0o700 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    const st = fs.lstatSync(current);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error("Invalid runtime directory");
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const match = entry.isDirectory() && ownDirectory.exec(entry.name);
    if (!match) continue;
    try { process.kill(Number(match[1]), 0); }
    catch (error) { if (error.code === "ESRCH") cleanup(path.join(root, entry.name)); }
  }
  const dir = fs.mkdtempSync(path.join(root, "v" + version + "-" + digest.slice(0, 16) + "-" + process.pid + "-"));
  const bin = path.join(dir, "flash-sh.exe");
  try {
    fs.copyFileSync(source, bin, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(bin, 0o500);
    if (sha256File(bin) !== digest) throw new Error("Runtime copy sha256 mismatch");
  } catch (error) {
    cleanup(dir);
    throw error;
  }
  const onExit = () => {
    cleanup(dir);
  };
  const release = () => {
    if (cleanup(dir)) process.off("exit", onExit);
  };
  process.once("exit", onExit);
  return { bin, release };
}
