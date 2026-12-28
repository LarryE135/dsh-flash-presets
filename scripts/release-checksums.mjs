#!/usr/bin/env node
// 两个发布入口共用。只包含本次构建的 Git 归档和 npm 包，不收录 dist 里的历史附件。
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const { name, version: localVersion } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dir = process.argv[2] || 'dist';
const checking = process.argv[3] === '--check';
if (process.argv.length > 3 && !checking) throw new Error('unknown option');
const version = checking ? (process.argv[4] || localVersion) : localVersion;
const files = [name + '-v' + version + '.zip', name + '-' + version + '.tgz'];
const lines = files.map(name => {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('非法附件名 ' + name);
  const file = path.join(dir, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || !stat.size) throw new Error('缺少有效的发布附件 ' + file);
  return createHash('sha256').update(readFileSync(file)).digest('hex') + '  ' + name + '\n';
});
const manifest = path.join(dir, 'SHA256SUMS.txt');
if (checking) {
  if (readFileSync(manifest, 'utf8') !== lines.join('')) throw new Error('Release 附件与 SHA256SUMS.txt 不一致');
} else {
  writeFileSync(manifest, lines.join(''));
}
