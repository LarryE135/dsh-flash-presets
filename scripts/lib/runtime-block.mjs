const MARK = '# >>> tune-runtime: PTC 常驻运行时';
const MARK_END = '# <<< tune-runtime <<<';
export const BLOCK = `
${MARK}
# 显式启用常驻 PTC；旧版 REPL 跨调用保留顶层变量，同名声明可能报错。
- id: ptc-runtime
  config:
    executionMode: persistent-in-memory
${MARK_END}
`;

export function withoutRuntimeBlock(original) {
  const eol = /\r\n/.test(original) ? '\r\n' : '\n';
  // 只匹配顶层标记和安装器写入的字段。旧格式没有结束标记，遇到其它条目不能向后吞。
  const lines = original.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  const keep = [];
  let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimEnd() === MARK_END) throw new Error('孤立的常驻块结束标记，未写入');
    if (lines[i].trimEnd() !== MARK) { keep.push(lines[i]); continue; }
    let j = i + 1;
    while (j < lines.length && (/^# /.test(lines[j]) || !lines[j].trim()) &&
      !lines[j].startsWith(MARK) && !lines[j].startsWith(MARK_END)) j++;
    if (lines[j]?.trimEnd() !== '- id: ptc-runtime' || lines[j + 1]?.trimEnd() !== '  config:' ||
        lines[j + 2]?.trimEnd() !== '    executionMode: persistent-in-memory')
      throw new Error('常驻块结构已改变，未写入');
    i = j + 2;
    if (lines[i + 1]?.trimEnd() === MARK_END) i++;
    else if (lines.slice(i + 1).find(line => line.trim() && !line.trimStart().startsWith('#'))?.match(/^\s/))
      throw new Error('旧常驻块含自定义配置，未写入');
    removed++;
  }
  if (!removed) return original;
  let nextLf = keep.join('\n');
  // 撤块之后如果只剩注释/空行，补回 `[]`：DSH 要求补丁文件是顶层数组，
  // 注释-only 会被解析成 undefined，整个 profile 起不来（第三轮审计 R1-2）。
  const hasEntry = nextLf.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'));
  if (!hasEntry) nextLf = nextLf.replace(/\s+$/, '') + (nextLf.trim() ? '\n' : '') + '[]\n';
  return eol === '\r\n' ? nextLf.replace(/\n/g, '\r\n') : nextLf;
}
