#!/usr/bin/env node
// 与 ab-run.sh 共用派发顺序。模型非零退出是一次实验结果，漏写或写错记录是批次故障。
import fs from 'node:fs';
import path from 'node:path';

const [action, out, ...args] = process.argv.slice(2);
const ledger = path.join(out, 'runs.jsonl');

function prepare(reps, bench, ...tasks) {
  if (fs.readdirSync(out).length)
    throw new Error('--out 非空，已保留原有内容，请指定新的空目录：' + out);
  if (!tasks.length || !(reps > 0) || !Number.isSafeInteger(reps * tasks.length * 2))
    throw new Error('请指定有效的题目和正整数轮数');
  const seen = new Set();
  for (const task of tasks) {
    if (/[\\/:*?"<>|\x00-\x1f]|\.$/.test(task) || seen.has(task.toLowerCase()))
      throw new Error('无效或重复的题目名：' + task);
    seen.add(task.toLowerCase());
    const prompt = path.join(bench, task, '任务说明.md');
    if (!fs.statSync(prompt, { throwIfNoEntry: false })?.isFile() ||
        !fs.readFileSync(prompt, 'utf8').trim())
      throw new Error('缺少可读且非空的题面：' + prompt);
  }
  // 两个进程同时看见空目录时，只允许一个进程认领。不得复用已存在的 overlays。
  fs.mkdirSync(path.join(out, 'overlays'));
}

function record(arm, task, rep, rc, seconds, usage, score) {
  const parsed = /^(\d+) (\d+) (final|nofinal)$/.exec(usage);
  if (!parsed) throw new Error('用量统计输出无效');
  const [, tokens, turns, final] = parsed;
  const row = { arm, task, rep: +rep, exit: +rc, seconds: +seconds, tokens: +tokens, turns: +turns, final, score };
  // 只追加到预先创建的普通文件，账本中途丢失时不能静默重建。
  if (!fs.lstatSync(ledger).isFile()) throw new Error('账本不是普通文件');
  fs.appendFileSync(ledger, JSON.stringify(row) + '\n', { flag: fs.constants.O_WRONLY | fs.constants.O_APPEND });
  console.log('arm=' + arm + ' task=' + task + ' rep=' + rep + ' exit=' + rc +
    ' ' + seconds + 's tok=' + tokens + ' turns=' + turns + ' score=' + score);
}

function verify(reps, ...tasks) {
  const lines = fs.readFileSync(ledger, 'utf8').split('\n');
  const planned = reps * tasks.length * 2;
  if (lines.pop() !== '' || lines.length !== planned)
    throw new Error('账本不完整，计划 ' + planned + ' 条，实际完整记录 ' + lines.length + ' 条');
  let i = 0;
  for (let rep = 1; rep <= reps; rep++) {
    for (const task of tasks) {
      for (const arm of ['base', 'treat']) {
        const row = JSON.parse(lines[i++]);
        if (row.rep !== rep || row.task !== task || row.arm !== arm || !Number.isInteger(row.exit))
          throw new Error('账本第 ' + i + ' 条记录与派发计划不符');
      }
    }
  }
}

try {
  if (action === 'prepare') prepare(...args);
  else if (action === 'record') record(...args);
  else if (action === 'verify') verify(...args);
  else throw new Error('未知批次操作');
} catch (error) {
  console.error('✖ ' + action + ' 失败：' + error.message);
  process.exitCode = 1;
}
