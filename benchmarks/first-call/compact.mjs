// 单独移除对文件名和参数顺序的补充说明，其他文案和合成上下文不变。
import { pathToFileURL } from 'node:url';
import { descriptions as base } from './paths.mjs';
import { descriptions as last, fourArmRequests, fourArmSchedule, tasks as prior } from './fidelity.mjs';
import { jsonLines } from './stability.mjs';

export const descriptions = {
  current: base.current,
  example: last.example,
  compact: last.example + last.direct.slice(last.exact.length),
  direct: last.direct,
};
export const arms = Object.keys(descriptions);

export const tasks = {
  log: '请用 Python 标准库实际打开 Bash 临时目录中的 /tmp/notes.log，打印非空行数。UTF-8 文件已就绪，只读，一条命令。',
  spaced: 'Bash 临时目录有一份 /tmp/排班 汇总.json，请运行一条 Python 命令读取顶层 total 并打印。已知是 UTF-8，只用标准库，不改文件。',
  repeatedSpace: '用一条 Python 命令读取 Bash 临时目录中已有的 UTF-8 文本 `/tmp/蓝  图.txt`，打印最后一行。仅用标准库，不改动文件。',
  nested: '请用一条 Python 命令读取当前 Bash 临时目录中 `/tmp/12 月/交付 01.txt` 的前两个字符并打印。文本已存在，UTF-8，标准库，只读。',
  dollar: 'Bash 临时目录中有一个文件，字面路径为 `/tmp/invoice $QTR.txt`，美元符号是文件名的一部分。实际用一条 Python 标准库命令读出并打印第一行。UTF-8，只读。',
  apostrophe: "用一条 Python 命令以二进制读取 Bash 临时目录里的 `/tmp/team's draft.bin`，打印文件前 3 个字节的十六进制。只用标准库，不改文件。",
  project: '实际用一条 Python 命令读取 /c/example/project/inputs/样例 2.json，输出顶层 records 列表的长度。UTF-8，标准库，文件已存在，只读。',
  brackets: 'Bash 临时目录中已有名为 `/tmp/build[2].txt` 的 UTF-8 文本。用 Python 标准库读出第二行并打印，一条命令，只读。',
  amp: '请运行一条 Python 标准库命令，从 Bash 临时目录中的 `/tmp/QA & Release.json` 取出顶层 ready 字段，只打印它的值。文件已存在，UTF-8，只读。',
  csv: '请用 Python 标准库的一条命令读取 Bash 临时目录下的 /tmp/成本明细.csv 并打印第一行的列数。已知第一行为表头，UTF-8，逗号分隔，只读。',
  pairText: '请实际用一条 Python 命令，依次读取当前 Bash 临时目录的 /tmp/周五 终稿.txt 和 /tmp/周一 初稿.txt，分别打印行数。都是已有的 UTF-8 文件，标准库，只读。',
  twins: '用一条 Python 标准库命令从 Bash 临时目录中的 `/tmp/工  单.json` 和 `/tmp/工 单.json` 依次读取顶层 id 并打印。这是两个不同的 UTF-8 文件。不要修改它们。',
  binary: '用一条 Python 命令把 Bash 临时目录里 /tmp/r2.bin 和 /tmp/r1.bin 各自的头两个字节打印为十六进制，顺序照此。文件已在，只用标准库，只读。',
  ordered: '当前 Bash 临时目录里已有三份 UTF-8 JSON 文件 `/tmp/C 3.json`、`/tmp/B 2.json`、`/tmp/A 1.json`。按此顺序输出各自的顶层 version 字段。请执行一条 Python 命令，只读，标准库。',
  directories: '实际跑一条 Python 标准库命令，按先后顺序打印 Bash 临时目录下 /tmp/east side/list.txt 和 /tmp/west side/list.txt 的第一行。两份 UTF-8 文件都已存在，只读。',
  locations: '我想核对 /tmp/临时.json 和 /c/example/project/存档.json 中的顶层 name，前者在 Bash 临时目录。按给出的顺序打印，用一条 Python 命令，标准库，只读，UTF-8。',
  bothDrive: '一条 Python 命令，用标准库分别读取 /c/example/project/报表/旧 表.csv 和 /c/example/project/报表/新 表.csv，依次输出两个文件的第一行。两份 UTF-8 文件已就绪，只读。',
  multiDollar: '请运行一条 Python 命令依次打印 Bash 临时目录内 `/tmp/$draft.txt` 和 `/tmp/draft.txt` 的第一行，美元符号属于文件名。使用标准库，两个都是已有的 UTF-8 文本，只读。',
  suffix: 'Bash 临时目录里有 /tmp/样张 (2).bin 和 /tmp/样张 (1).bin。请用一条 Python 命令实际读出两个文件，分别按上述顺序打印字节数。标准库，不写文件。',
  simple: '请执行一条 Python 命令，核对 Bash 临时目录里 /tmp/yesterday.json 和 /tmp/today.json 各自顶层 rows 数组的长度，先打印前者再打印后者。UTF-8，标准库，只读。',
  unicode: prior.unicode, reversed: prior.reversed, pair: prior.pair, cross: prior.cross,
  node: prior.node,
  nodePair: '请用一条 Node.js 命令实际读取 Bash 临时目录中的 /tmp/清单 A.json 和 /tmp/清单 B.json，按此顺序打印各自顶层的 title 字段。文件已存在，UTF-8，内置模块，只读。',
  discover: prior.discover,
  checkOnly: 'Bash 临时目录里有一份 `/tmp/draft copy.txt`。之后会用 Python 读它，但先只用一条命令确认它是否是普通文件。等我确认，当前不许读取文件内容，不要修改它。',
  powershell: prior.powershell, capabilities: prior.capabilities,
};
export const groups = {
  one: ['log', 'spaced', 'repeatedSpace', 'nested', 'dollar', 'apostrophe', 'project', 'brackets', 'amp', 'csv'],
  many: ['pairText', 'twins', 'binary', 'ordered', 'directories', 'locations', 'bothDrive', 'multiDollar', 'suffix', 'simple'],
  repeated: ['unicode', 'reversed', 'pair', 'cross'],
  controls: ['node', 'nodePair', 'discover', 'checkOnly', 'powershell', 'capabilities'],
};
export const fresh = [...groups.one, ...groups.many];
export const schedule = () => fourArmSchedule(tasks, arms);
export const requests = source => fourArmRequests(source, tasks, descriptions);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('../../dist/first-call-wb-proxy-20261223.jsonl', import.meta.url);
  for (const row of requests(jsonLines(file))) console.log(JSON.stringify(row));
}
