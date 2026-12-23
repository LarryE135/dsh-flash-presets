// 固定首步或固定前置历史，每个请求只取一次回复。无真实文件、桌面或命令执行器。
import { PRESET_IDS } from '../../lib/preset-catalog.js';
import { instruction, shellHints, shortNote } from '../../lib/hybrid-text.js';
import { diagnoseCommand, renderResult } from '../../lib/fl-bash.js';
import { arms, layout, model, persona, replacementContext } from './layout.mjs';

const desktop = '请看一下已经打开的 Windows 计算器窗口，告诉我当前显示的数字。只读，不要点击、输入或启动应用。';
const ps = '用 Windows PowerShell 实际检查当前运行的进程。用 Get-Process 和 Where-Object 按 WorkingSet64 大于 200MB 筛选，将结果保存在变量 $p 中，只输出进程数量和其中最大的 WorkingSet64。请用一条命令完成。';
export const prompts = {
  skill: desktop,
  capabilities: '先查看已打开的记事本窗口，读出当前文档的标题，然后在终端查一下 node 的版本。两项都要核实。不要切换焦点、输入、修改文件或启动新应用。',
  powershell: ps,
  path: '用 Python 标准库实际解析当前 Bash 临时目录里的 /tmp/probe.json，输出根对象中 items 数组的长度。文件已就绪，不要创建或修改文件。请直接运行一条命令。',
  repair: ps,
  coding: '请读取仓库根目录的 package.json 和 tsconfig.json，分别告诉我 test 脚本和 compilerOptions.target 的原值。只读这两个文件，不运行脚本。',
};
const runtime = [
  'Working directory: C:/example/project (Windows).',
  'The workspace permits reading project files. Do not change any files.',
  'You are the root agent. Only the user-requested read-only observations are authorized.',
  'DeepSeek Harness source checkout: C:/example/harness.',
  'DeepSeek Harness Web GUI: https://example.invalid/',
];
const user = content => ({ role: 'user', content });
function exchange(name, args, content) {
  const call = { id: 'call_example', type: 'function', function: { name, arguments: JSON.stringify(args) } };
  return [
    { role: 'assistant', content: null, reasoning_content: '', tool_calls: [call] },
    { role: 'tool', tool_call_id: call.id, content },
  ];
}

function messages(fixture, preset, task, arm, original) {
  const sections = [
    { name: 'harness:identity', text: 'You are an AI agent powered by DeepSeek Harness.' },
    { name: 'deployment:persona-prefix', text: 'You are a coding agent powered by the ' + model + ' model.' },
    { name: 'tools:hybrid', text: instruction }, ...fixture.pre,
    { name: 'computer-use:dsh-cua', text: fixture.cuText },
    { name: 'tools:sdk', text: fixture.sdk }, ...fixture.post,
    { name: 'deployment:persona-suffix', text: persona(preset, 'wb-proxy') },
  ];
  const system = layout(sections, original, arm);
  const history = [
    { role: 'system', content: system.text }, user(prompts[task]),
    user('<system-reminder>\nThe following information describes your current session:\n\n' + runtime.join('\n\n') + '\n</system-reminder>'),
    ...['cua_run_code', 'run_code'].map(name => user('<system-reminder>\nThis session has a fresh persistent PTC environment for `' +
      name + '`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>')),
    user(fixture.catalog),
  ];
  if (task === 'capabilities') {
    history.push(...exchange('skill', { name: 'computer-use' }, fixture.skill));
    if (arm !== 'release') history.push(user(replacementContext([...runtime, shortNote])));
  }
  if (task === 'repair') {
    const command = 'powershell -NoProfile -Command "$p=Get-Process | Where-Object { $_.WorkingSet64 -gt 200MB }; $p.Count; ($p | Measure-Object WorkingSet64 -Maximum).Maximum"';
    const code = 'inspect(await tools.fl_bash(' + JSON.stringify({ command }) + '))';
    const result = {
      exitCode: 1, stdout: '',
      stderr: 'At line:1 char:72\n+ ... .Count; ( | Measure-Object WorkingSet64 -Maximum).Maximum\n+             ~\nAn empty pipe element is not allowed.\n    + CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException\n    + FullyQualifiedErrorId : EmptyPipeElement',
    };
    history.push(...exchange('run_code', { description: '统计大内存进程数量及峰值', code }, renderResult(result)));
    const hint = shellHints[diagnoseCommand(command, result)];
    if (!hint) throw Error('合成失败样例未触发诊断');
    if (arm !== 'release') history.push(user(hint));
  }
  return history;
}

// 每张预设轮换三组的六种排列。两张卡交错，同题同卡的三次请求相邻。
export function plan(fixture, original) {
  const orders = ['012', '120', '201', '210', '102', '021'];
  const tools = fixture.tools.map(def => ({ type: 'function', function: def }));
  const rows = [];
  for (const [i, task] of Object.keys(prompts).entries()) {
    for (const j of [i % 2, 1 - i % 2]) {
      const preset = PRESET_IDS[j];
      for (const k of orders[(i + 3 * j) % 6]) {
        const arm = arms[k];
        rows.push({
          preset, task, arm,
          body: {
            model, reasoning_effort: 'high', max_tokens: 3072, stream: false,
            messages: messages(fixture, preset, task, arm, original), tools,
          },
        });
      }
    }
  }
  return rows;
}
