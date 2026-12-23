// 仅使用归档评分。各版本的调用内容一律作为数据，不执行。
import { pathToFileURL } from 'node:url';
import { arms, fresh, groups, schedule, tasks } from './compact.mjs';
import { blocks, completeBlocks, hasFault, outcomes, printTables } from './fidelity-report.mjs';
import { paired } from './paths-report.mjs';
import { jsonLines } from './stability.mjs';

export const cellsFrom = rows => blocks(rows, schedule());
export const counts = cells => outcomes(cells, arms);
const pass = (cell, arm) => cell[arm].decision === 'pass';
const setup = (cell, arm) => cell[arm].decision === 'setup-only';

// 同一题的两张卡、两轮一起交换版本。按题面汇总差值，再枚举符号翻转的精确分布。
// 与逐次配对并列展示，检查结果对同题重复采样的敏感程度。
export function byTask(cells, a, b, metric = pass) {
  const deltas = new Map();
  for (const cell of cells) {
    const change = Number(metric(cell, b)) - Number(metric(cell, a));
    deltas.set(cell.task, (deltas.get(cell.task) ?? 0) + change);
  }
  let first = 0, second = 0, total = 0;
  let probabilities = new Map([[0, 1]]);
  for (const delta of deltas.values()) {
    if (!delta) continue;
    if (delta > 0) second++;
    else first++;
    total += delta;
    const next = new Map();
    for (const [sum, probability] of probabilities) {
      for (const value of [sum + delta, sum - delta]) {
        next.set(value, (next.get(value) ?? 0) + probability / 2);
      }
    }
    probabilities = next;
  }
  let pTask = 0;
  for (const [sum, probability] of probabilities) {
    if (Math.abs(sum) >= Math.abs(total)) pTask += probability;
  }
  return { first, tied: deltas.size - first - second, second, pTask };
}

export function contrasts(cells) {
  const pairs = [['current', 'compact'], ['example', 'compact'], ['direct', 'compact'],
    ['current', 'example'], ['example', 'direct']];
  return pairs.flatMap(([a, b]) =>
    Object.entries({ pass, setup, hasFault }).map(([name, metric]) => ({
      name, ...paired(cells, a, b, metric), ...byTask(cells, a, b, metric),
    })));
}

// 区分少做准备的配对和原本能读对、加提示后出错的配对。
export function readCueTable(cells) {
  const labels = ['pass', 'setup-only', 'fault', 'no-call'];
  const label = (cell, arm) => hasFault(cell, arm) ? 'fault' : cell[arm].decision;
  const table = Object.fromEntries(labels.map(key => [key, Object.fromEntries(labels.map(k => [k, 0]))]));
  for (const cell of cells) table[label(cell, 'example')][label(cell, 'compact')]++;
  return table;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? new URL('./wb-proxy-compact-20261223.jsonl', import.meta.url);
  const rows = jsonLines(file);
  console.log('first、tied、second 按题面比较指定事件的发生次数。');
  const all = cellsFrom(rows);
  printTables(all, { arms, fresh, groups, tasks, compare: contrasts });
  const primary = all.filter(c => fresh.includes(c.task));
  console.log('新题配对，行是 example 的结果，列是 compact 的结果。');
  console.table(readCueTable(primary));
  const complete = completeBlocks(primary, arms);
  console.log('新题敏感性检查，整组排除缺少完整调用的样本。');
  console.table(counts(complete));
  console.table(contrasts(complete));
}
