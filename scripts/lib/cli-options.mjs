// 写入命令不能在拼错筛选条件时退回「全部」或默认 profile。
import { parseArgs } from 'node:util';
import path from 'node:path';

// DSH 的项目目录名可还原工作路径。一次报告内保留项目分组，不输出原目录名。
export function auditDisplay(includePrivate) {
  const projects = new Map();
  function project(key) {
    if (includePrivate) return key;
    if (!projects.has(key)) projects.set(key, '<project-' + (projects.size + 1) + '>');
    return projects.get(key);
  }
  function relative(file) {
    if (includePrivate || !file) return file;
    const [key, ...rest] = file.split(path.sep);
    return [project(key), ...rest].join(path.sep);
  }
  function configError(message) {
    // 文件错误含绝对路径，YAML 错误还可能附带配置原文。
    if (!message || includePrivate) return message;
    return '配置读取或校验失败，可在本机加 --include-private 查看详情';
  }
  function source(src) {
    return !includePrivate && src?.startsWith('dump:') ? 'dump:<redacted-path>' : src;
  }
  return { project, relative, configError, source };
}

export function auditOptions() {
  const opts = readOptions(['dsh-home', 'profile', 'dump', 'limit'], ['json', 'offline', 'no-alias', 'alias-layer', 'include-private']);
  const limit = Number(opts.limit ?? 8);
  if (!Number.isSafeInteger(limit) || limit < 0 || (opts['no-alias'] && opts['alias-layer'])) {
    console.error('请指定非负整数 --limit，--no-alias 与 --alias-layer 不能同时使用');
    process.exit(2);
  }
  return { ...opts, limit, includePrivate: !!opts['include-private'], forceAlias: opts['no-alias'] ? false : opts['alias-layer'] };
}

export function readOptions(strings, flags, args = process.argv.slice(2)) {
  const options = Object.create(null);
  for (const key of strings) options[key] = { type: 'string' };
  for (const key of flags) options[key] = { type: 'boolean' };
  try {
    const { values, tokens } = parseArgs({ args, options, strict: true, tokens: true });
    const seen = new Set();
    for (const { name, value } of tokens) {
      if (!name || seen.has(name) || (typeof value === 'string' && (!value.trim() || value.startsWith('--'))))
        throw new Error('重复参数或缺少值 ' + (name ? '--' + name : '--'));
      seen.add(name);
    }
    if (values.profile && (/[/\\:]/.test(values.profile) || values.profile.startsWith('.')))
      throw new Error('profile 只能是目录名');
    return values;
  } catch (error) {
    console.error('✖ 参数错误：' + error.message);
    process.exit(2);
  }
}
