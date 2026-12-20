// 写入命令不能在拼错筛选条件时退回「全部」或默认 profile。
import { parseArgs } from 'node:util';

export function auditOptions() {
  const opts = readOptions(['dsh-home', 'profile', 'dump', 'limit'], ['json', 'no-alias', 'alias-layer', 'include-private']);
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
    if (values.profile && (/[/\\]/.test(values.profile) || /^\.{1,2}$/.test(values.profile)))
      throw new Error('profile 只能是目录名');
    return values;
  } catch (error) {
    console.error('✖ 参数错误：' + error.message);
    process.exit(2);
  }
}
