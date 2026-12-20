import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

// 用独占创建保证同秒安装也不会复用别人的备份。文件名与两端安装器的清理规则一致。
export function backupPatch(file, original, prefix = '') {
  if (original === null) return null;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const base = file + '.bak-' + prefix + stamp;
  for (let n = 0; ; n++) {
    const dest = n ? base + '-' + n : base;
    try {
      fs.writeFileSync(dest, original, { flag: 'wx', mode: 0o600, flush: true });
      return dest;
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
}

// 调用方用同一份快照生成新内容和备份。替换和失败回滚均不可覆盖后来保存的用户配置。
export function replacePatch(file, original, next) {
  if (original === null) {
    fs.writeFileSync(file, next, { flag: 'wx', mode: 0o600 });
    return;
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error('拒绝替换非普通文件：' + file);
  const tmp = file + '.tmp.' + randomUUID();
  const bytes = Buffer.from(original);
  try {
    if (next !== null) fs.writeFileSync(tmp, next, { flag: 'wx', mode: stat.mode, flush: true });
    if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(bytes))
      throw new Error('补丁文件已变化，保留用户最新内容：' + file);
    if (next === null) fs.unlinkSync(file);
    else fs.renameSync(tmp, file);
  } finally {
    if (next !== null) fs.rmSync(tmp, { force: true });
  }
}
