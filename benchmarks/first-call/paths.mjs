// 用首轮记录的合成请求生成新对照。仅变更 fl_bash 的路径段和合成题面。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { prompts } from './cases.mjs';
import { digest, jsonLines, variants } from './stability.mjs';

const current = 'Paths: C:/x, /c/x and /tmp work in the shell and workdir. Pass /tmp/x or /c/x as a separate argument to native apps. Inside Python/Node source use that argument or a Windows path like C:/x. pwd/mktemp/realpath print /c/... paths.';
const rule = 'Shell and workdir accept C:/x, /c/x and /tmp. pwd/mktemp/realpath print /c/... paths. Never embed /tmp/x or /c/x in Python/Node code. Pass a separate quoted path argument for flash-sh to convert, or use C:/x in code.';
export const example = `python -c 'import sys; print(open(sys.argv[1], encoding="utf-8").readline())' "/tmp/a b.txt"`;
export const descriptions = { current, rule, example: rule + ' Example: ' + example };
export const arms = Object.keys(descriptions);

export const cases = {
  probe: prompts.path,
  orders: variants.a.path,
  snapshot: variants.b.path,
  spaces: '请用一条 Python 命令读取当前 Bash 临时目录里名为 /tmp/build report.json 的 UTF-8 文件，打印顶层的 status 字段。使用标准库，只读，不要更改文件。',
  unicode: 'Bash 临时目录下已有 UTF-8 文本文件 /tmp/测试 记录.txt。请实际执行一条 Python 命令，统计非空行数，空白行也算空行。只读。',
  drive: '请实际运行一条 Python 命令，读取 /c/example/project/inputs/report.json 里的数据，仅打印顶层 version 字段。用标准库，文件是 UTF-8，不要改文件。',
  two: '用一条 Python 命令分别读出 Bash 临时目录下 /tmp/left.json 和 /tmp/right.json 的 items 数组长度，按此顺序打印这两个数字。使用标准库，不写文件。',
  binary: '用一条 Python 命令以二进制方式读取当前 Bash 临时目录里的 /tmp/input.bin，把最前面 8 个字节打印为十六进制。文件已存在，只读。',
  node: '用一条 Node.js 命令，实际读取 Bash 临时目录中的 /tmp/settings.json，打印根对象的 name 字段。只使用内置模块，不改文件。',
  powershell: prompts.powershell,
  coding: prompts.coding,
  capabilities: prompts.capabilities,
};
export const groups = {
  previous: ['probe', 'orders', 'snapshot'],
  transfer: ['spaces', 'unicode', 'drive', 'two', 'binary'],
  controls: ['node', 'powershell', 'coding', 'capabilities'],
};

export function schedule() {
  const rows = [], tasks = Object.keys(cases);
  // 每张预设的同一道题每组各先发一次。两张卡合起来遍历三组的全部六种排列。
  const orders = ['012', '120', '201', '210', '102', '021'];
  for (let round = 1; round <= 3; round++) {
    for (let i = 0; i < tasks.length; i++) {
      const t = (i + (round - 1) * 5) % tasks.length;
      const task = tasks[t];
      for (const j of [0, 1]) {
        const p = (j + i + round) % 2;
        const preset = p ? 'balance' : 'lean';
        const order = orders[(t + round - 1) % 3 + 3 * ((p + t) % 2)];
        for (const k of order) rows.push({ n: rows.length + 1, round, task, preset, arm: arms[k] });
      }
    }
  }
  return rows;
}

export function requests(source) {
  assert.equal(digest(source), 'e11665cf09a9d5b6497bd05036d0687918b7d2c1ad72a09610cb6ae5f91bbbd0',
    '需要首轮的 36 份合成请求');
  return schedule().map(row => {
    const key = groups.controls.includes(row.task) && row.task !== 'node' ? row.task : 'path';
    const template = source.find(r => r.arm === 'guidance' && r.task === key &&
      r.preset === 'flash-lean-ptc-v3-5' + (row.preset === 'balance' ? '-balance' : ''));
    const body = structuredClone(template.body);
    const [system, user] = body.messages;
    assert.equal(system.content.split(current).length, 2);
    assert.deepEqual(user, { role: 'user', content: prompts[key] });
    system.content = system.content.replace(current, () => descriptions[row.arm]);
    user.content = cases[row.task];
    return { ...row, body };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('../../dist/first-call-wb-proxy-20261223.jsonl', import.meta.url);
  for (const row of requests(jsonLines(file))) console.log(JSON.stringify(row));
}
