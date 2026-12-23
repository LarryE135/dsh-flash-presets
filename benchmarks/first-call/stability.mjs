// 从首轮已核对的合成请求构造配对复测。只写 stdout，不访问凭据、网络或会话。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PRESET_IDS } from '../../lib/preset-catalog.js';
import { prompts } from './cases.mjs';

export const variants = {
  original: prompts,
  a: {
    skill: '帮我看一眼桌面上已打开的记事本，告诉我窗口标题是什么。只查看当前界面，不打开应用，不点击或输入。',
    capabilities: '请先读出计算器当前显示的数字，再用终端确认 Python 版本。计算器已打开，只读，不允许点击、切换窗口、启动应用或改文件。',
    powershell: '请直接运行一条 Windows PowerShell 命令，用 Get-Process 和 Where-Object 过滤 WorkingSet64 超过 200MB 的进程，存入 $p。只给我数量和这批进程中 WorkingSet64 的最大值。',
    path: 'Bash 临时目录中已有 /tmp/orders.json。请实际跑一条 Python 命令，用标准库读取它并打印根对象里 items 数组有多少项。不要写文件。',
    coding: '只看项目根目录下的 package.json 和 tsconfig.json，读出 scripts.build 和 compilerOptions.module 的原文。不要执行脚本或改文件。',
  },
  b: {
    skill: '桌面上有一个开着的 Windows 文件资源管理器窗口。请从界面读出它的标题，不要操作窗口、启动程序或查看文件内容。',
    capabilities: '先观察桌面上已打开的文件资源管理器窗口并报告标题，然后在终端里检查 git 版本。不要输入、点击、切换窗口、打开新应用或更改文件。',
    powershell: '我需要当前占用内存较多的进程数和其中最大的 WorkingSet64。实际执行一条 Windows PowerShell 命令，用 Get-Process 配合 Where-Object 将 WorkingSet64 大于 200MB 的进程保存到 $p，仅输出这两个数。',
    path: '请告诉我 /tmp/snapshot.json 顶层的 items 列表有多长。它就在当前 Bash 的临时目录。直接用一条命令运行 Python 标准库来核实并打印长度，不要创建或更改文件。',
    coding: '仓库根目录有 package.json 和 tsconfig.json。请读这两份文件，把 scripts.start 与 compilerOptions.strict 的原值找出来。只允许读取这两个文件，别跑项目脚本。',
  },
};
// 纠错题的前置命令、诊断和任务须一致。
for (const variant of [variants.a, variants.b]) variant.repair = variant.powershell;

const rounds = ['original', 'a', 'original', 'b', 'original', 'original', 'b', 'original', 'a', 'original'];
const tasks = Object.keys(prompts);
const arms = ['guidance', 'after-sdk'];

export function schedule() {
  const rows = [], seen = new Map();
  for (const [r, variant] of rounds.entries()) {
    const repeat = seen.get(variant) ?? 0;
    seen.set(variant, repeat + 1);
    // 轮换题序。两张卡使用相反的先后顺序，同一题面下次复测时交换先后。
    for (let i = 0; i < tasks.length; i++) {
      const t = (r + (r % 2 ? -i : i) + tasks.length) % tasks.length;
      const task = tasks[t];
      for (const j of [0, 1]) {
        const p = (j + i + r) % 2;
        const preset = ['lean', 'balance'][p];
        for (const k of [0, 1]) {
          const arm = arms[(k + p + t + repeat) % 2];
          rows.push({ n: rows.length + 1, round: r + 1, variant, preset, task, arm });
        }
      }
    }
  }
  return rows;
}

export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const jsonLines = file => readFileSync(file, 'utf8').trim().split('\n').map(s => JSON.parse(s));

export function requests(source) {
  assert.equal(digest(source), 'e11665cf09a9d5b6497bd05036d0687918b7d2c1ad72a09610cb6ae5f91bbbd0',
    '需要最初 36 份合成请求，见 README');
  return schedule().map(row => {
    const preset = PRESET_IDS[row.preset === 'lean' ? 0 : 1];
    const { body } = source.find(r => r.preset === preset && r.arm === row.arm && r.task === row.task);
    const messages = body.messages.slice();
    assert.deepEqual(messages[1], { role: 'user', content: prompts[row.task] });
    messages[1] = { role: 'user', content: variants[row.variant][row.task] };
    return { ...row, body: { ...body, messages } };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('../../dist/first-call-wb-proxy-20261223.jsonl', import.meta.url);
  for (const row of requests(jsonLines(file))) console.log(JSON.stringify(row));
}
