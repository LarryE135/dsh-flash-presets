#!/usr/bin/env node
// 两个发布入口共用。标准输入来自 npm view <name> versions dist-tags --json。
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

function parse(value) {
  if (typeof value !== 'string') throw new Error('版本必须是字符串');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  const parts = match?.slice(1, 4).concat(match[4]?.split('.') ?? []);
  if (!parts || parts.some(p => !/^[a-zA-Z0-9-]+$/.test(p) || /^0\d+$/.test(p))) {
    throw new Error('版本无效 ' + value);
  }
  return parts;
}

export function compareVersions(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const l = x[i], r = y[i];
    if (l === r) continue;
    const ln = /^\d+$/.test(l), rn = /^\d+$/.test(r);
    if (ln !== rn) return ln ? -1 : 1;
    if (ln && l.length !== r.length) return l.length - r.length;
    return l < r ? -1 : 1;
  }
  if (x.length === y.length) return 0;
  if (x.length === 3 || y.length === 3) return x.length === 3 ? 1 : -1;
  return x.length - y.length;
}

export function checkVersion(version, tag, metadata) {
  const versions = typeof metadata.versions === 'string' ? [metadata.versions] : metadata.versions;
  const tags = metadata['dist-tags'];
  if (!Array.isArray(versions) || !versions.length || !tags || typeof tags !== 'object' || Array.isArray(tags))
    throw new Error('无法核对 npm versions 和 dist-tags');
  const parts = parse(version);
  if (typeof tag !== 'string' || !/^[A-Za-z][A-Za-z0-9._-]*$/.test(tag)) return '非法 npm dist-tag ' + tag;
  if (tag === 'latest' && parts.length > 3) return '预发布版本不能写入 latest，请使用 next 或其它候选标签';
  if (versions.some(v => compareVersions(version, v) === 0)) return version + ' 已发布';
  const current = Object.hasOwn(tags, tag) ? tags[tag] : null;
  if (Object.hasOwn(tags, tag) && compareVersions(version, current) <= 0) return tag + ' 已指向 ' + current;
  for (const v of versions) {
    const other = parse(v);
    // 保持正式版全局单调，并阻止同一候选系列（含无点号预发布如 0.4.5-alpha1/alpha2）在 next 标签缺失时倒退。
    if (other.length === 3 || (tag === 'next' && parts.length > 3 && other.length > 3 && parts.slice(0, 3).join('.') === other.slice(0, 3).join('.'))) {
      if (compareVersions(version, v) <= 0) return '版本必须高于 ' + v;
    }
  }
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , version, tag, ...args] = process.argv;
  if (args.length > 1 || (args.length === 1 && args[0] !== '--dry-run')) {
    console.error('用法：check-publish-version.mjs <version> <tag> [--dry-run]');
    process.exit(2);
  }
  const problem = checkVersion(version, tag, JSON.parse(fs.readFileSync(0, 'utf8')));
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
  } else console.log('✓ 版本序通过 ' + version + ' → ' + tag);
}
