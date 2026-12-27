#!/usr/bin/env node
// 两个发布入口共用。只包含本次构建的源码包和 npm 包，不收录 dist 里的历史附件。
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const { name, version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dir = process.argv[2] || 'dist';
const files = [name + '-v' + version + '.zip', name + '-' + version + '.tgz'];
const lines = files.map(name => {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('非法附件名 ' + name);
  const file = path.join(dir, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || !stat.size) throw new Error('缺少有效的发布附件 ' + file);
  return createHash('sha256').update(readFileSync(file)).digest('hex') + '  ' + name + '\n';
});
writeFileSync(path.join(dir, 'SHA256SUMS.txt'), lines.join(''));
