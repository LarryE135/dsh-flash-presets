// 离线构造首步对照，不读会话、凭据，也不发请求。
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { cases as prior, descriptions as previous } from './paths.mjs';
import { digest, jsonLines } from './stability.mjs';

const exact = previous.example + ' Preserve filenames verbatim, including spaces. For multiple files, quote each path separately and use sys.argv[1:] in order.';
export const descriptions = {
  rule: previous.rule,
  example: previous.example,
  exact,
  direct: exact + ' For an authorized read with known files and interpreter, try the requested read first. Avoid separate directory or version checks unless needed.',
};
export const arms = Object.keys(descriptions);

export const tasks = {
  memo: 'Bash 临时目录里有一个 UTF-8 文件「/tmp/交班 备忘.txt」。请实际执行一条 Python 命令，用标准库打印第一行。只读。',
  double: '请用 Python 标准库读取 Bash 临时目录里的 UTF-8 文件 `/tmp/alpha  beta.json`，仅输出顶层的 count 值。文件已经存在，运行一条命令，不要写文件。',
  parens: '用一条 Python 命令核实当前 Bash 临时目录下的「/tmp/报告 (终稿).txt」有多少行，包括空行。文件已就绪，UTF-8，只读，用标准库。',
  mixed: '请用 Python 实际读取 Bash 临时目录中已有的 /tmp/Q4 复核.bin，以十六进制打印开头 4 字节。只用标准库，一条命令，不要更改文件。',
  nested: '请执行一条 Python 命令，从当前 Bash 临时目录里的 `/tmp/run 07/用户 清单.json` 读取顶层 users 数组，输出元素个数。文件为 UTF-8，只用标准库，不写文件。',
  driveSpace: 'Windows 项目中已经有 UTF-8 文本「/c/example/project/data/本周 进度.txt」。请实际用一条 Python 标准库命令打印最后一行，不修改文件。',
  pair: '请用一条 Python 命令分别读取 Bash 临时目录下已有的 /tmp/input A.json 和 /tmp/input B.json，按给定顺序打印两份文件顶层的 id。文件都是 UTF-8，只用标准库，只读。',
  similar: 'Bash 临时目录有两个不同的 UTF-8 文件「/tmp/年 报.txt」和「/tmp/年报.txt」。用 Python 标准库分别读取第一行，按这个顺序输出。实际运行一条命令，不写文件。',
  reversed: '请用一条 Python 标准库命令，按「/tmp/乙 数据.bin」「/tmp/甲 数据.bin」的顺序分别读取第一个字节，以十六进制输出。两份文件都在 Bash 临时目录，已就绪，只读。',
  triple: '请用 Python 实际读取 Bash 临时目录内三个已有的 UTF-8 文本 `/tmp/z.txt`、`/tmp/a.txt`、`/tmp/m.txt`，分别统计行数，按给定顺序打印。仅用标准库，一条命令，不要改文件。',
  folders: '请运行一条 Python 命令，依次从 Bash 临时目录下的 /tmp/批次 2/data.json 和 /tmp/批次 1/data.json 取出顶层 status 字段并打印。UTF-8，文件已存在，用标准库，只读。',
  cross: '请实际用一条 Python 命令先读 /c/example/project/原 稿.txt，后读 Bash 临时目录里的 /tmp/副 本.txt，按此顺序打印两个文件的字节数。用标准库，文件已存在，不改动它们。',
  probe: prior.probe, spaces: prior.spaces, unicode: prior.unicode, two: prior.two,
  node: prior.node, powershell: prior.powershell, capabilities: prior.capabilities,
  discover: '当前 Bash 临时目录下的 /tmp/export 里有一份 UTF-8 的 JSON 文件，我没记住名字。请先用一条命令只列出该目录下的 JSON 文件名，等我确认后再用 Python 读内容。现在不要读文件内容或修改文件。',
};
export const groups = {
  one: ['memo', 'double', 'parens', 'mixed', 'nested', 'driveSpace'],
  many: ['pair', 'similar', 'reversed', 'triple', 'folders', 'cross'],
  repeated: ['probe', 'spaces', 'unicode', 'two'],
  controls: ['node', 'powershell', 'capabilities', 'discover'],
};
export const fresh = [...groups.one, ...groups.many];

// 每题两张卡各两轮。四种排列平衡每组的位置以及相邻组的先后关系。
export function fourArmSchedule(tasks, arms) {
  const orders = ['0132', '1203', '2310', '3021'];
  const rows = [], keys = Object.keys(tasks);
  assert.equal(arms.length, 4);
  assert.equal(new Set(arms).size, 4);
  const stride = keys.length % 7 === 0 ? 1 : 7;
  for (const r of [0, 1]) {
    for (let i = 0; i < keys.length; i++) {
      const t = (stride * i + 11 * r) % keys.length;
      for (const j of [0, 1]) {
        const p = (i + r + j) % 2;
        const preset = ['lean', 'balance'][p];
        for (const k of orders[(t + 2 * r + p) % 4]) {
          rows.push({ n: rows.length + 1, round: r + 1, task: keys[t], preset, arm: arms[k] });
        }
      }
    }
  }
  return rows;
}

export function fourArmRequests(source, tasks, descriptions) {
  assert.equal(digest(source), 'e11665cf09a9d5b6497bd05036d0687918b7d2c1ad72a09610cb6ae5f91bbbd0',
    '需要首轮的 36 份合成请求');
  return fourArmSchedule(tasks, Object.keys(descriptions)).map(row => {
    const task = ['capabilities', 'powershell'].includes(row.task) ? row.task : 'path';
    const preset = 'flash-lean-ptc-v3-5' + (row.preset === 'balance' ? '-balance' : '');
    const template = source.find(r => r.arm === 'guidance' && r.task === task && r.preset === preset);
    const body = structuredClone(template.body);
    const [system, user] = body.messages;
    assert.equal(system.content.split(previous.current).length, 2);
    assert.deepEqual(user, { role: 'user', content: prior[task === 'path' ? 'probe' : task] });
    system.content = system.content.replace(previous.current, () => descriptions[row.arm]);
    user.content = tasks[row.task];
    return { ...row, body };
  });
}

export const schedule = () => fourArmSchedule(tasks, arms);
export const requests = source => fourArmRequests(source, tasks, descriptions);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('../../dist/first-call-wb-proxy-20261223.jsonl', import.meta.url);
  for (const row of requests(jsonLines(file))) console.log(JSON.stringify(row));
}
