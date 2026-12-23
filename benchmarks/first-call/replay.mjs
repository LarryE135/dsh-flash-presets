// 本地只读。仅统计首轮的实际事件和反事实布局长度，不把会话用作模型请求。
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { listSessionFiles, parseHeader } from '../../scripts/lib/session-scan.mjs';
import { decompressZstdBuffer } from '../../scripts/lib/zstd-frames.mjs';
import { PRESET_IDS } from '../../lib/preset-catalog.js';
import { instruction, shortNote } from '../../lib/hybrid-text.js';
import { diagnoseCommand } from '../../lib/fl-bash.js';
import { arms, layout, model, persona, providers, releaseDescription, replacementContext } from './layout.mjs';

function args(call) {
  try { return typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments; }
  catch { return null; }
}

// 日志中的 PTC 结果只有渲染文本。排除截断、拒绝、超时及无法还原的结果。
function shellSignal(dispatch) {
  if (!dispatch || dispatch.isError !== false || dispatch.content?.length !== 1) return null;
  const text = dispatch.content[0].text;
  if (!text || /^\[(?:error:|output truncated|timed out|sandbox:)/m.test(text)) return null;
  const exit = text.match(/\n\[exit code: (-?\d+)\]\s*$/);
  const parts = (exit ? text.slice(0, exit.index) : text).split(/(?:^|\n)\[stderr\]\n/);
  if (parts.length > 2) return null;
  return diagnoseCommand(args(dispatch)?.command, {
    exitCode: exit ? Number(exit[1]) : 0, stdout: parts[0], stderr: parts[1] ?? '',
  }) ?? null;
}

export function summarize(events, original) {
  const [header] = events;
  if (header.type !== 'session' || header.delegationDepth > 0 || header.origin === 'subagent') return;
  const first = events.findIndex(e => e.type === 'request/header');
  if (first < 0) return;
  const { config, tools } = events[first].data.header;
  if (config.model !== model || !providers.includes(config.provider)) return;
  const system = events.slice(0, first).find(e => e.type === 'system/message')?.data;
  if (system?.turn !== 1 || system.step !== 1) return;
  const { source, content } = system.message;
  if (!source.sections || source.sections.length !== content.length) return;
  const sections = source.sections.map(({ name, contentIndex }, i) =>
    ({ name, text: content[contentIndex ?? i]?.text }));
  if (sections.some(b => typeof b.text !== 'string')) return;
  const section = name => sections.find(b => b.name === name)?.text;
  if (!section('app:web-surface') || !section('tools:sdk')?.includes(original)) return;
  const preset = PRESET_IDS.find(id => persona(id, config.provider) === section('deployment:persona-suffix'));
  if (!preset || section('tools:hybrid') !== instruction ||
      !['run_code', 'skill', 'cua_run_code'].every(name => tools.some(t => t.name === name))) return;

  const layouts = Object.fromEntries(arms.map(arm => {
    const { text, offset, trailing } = layout(sections, original, arm);
    return [arm, { chars: text.length, offset, trailing }];
  }));
  const end = events.findIndex(e => e.type === 'turn/end' || (e.type === 'turn/start' && e.data.turn > 1));
  const turn = events.slice(first, end < 0 ? undefined : end);
  const calls = turn.filter(e => e.type === 'tool/call' && e.data.turn === 1).map(e => e.data);
  const roots = new Set(calls.filter(c => c.name === 'run_code').map(c => c.callId));
  const shell = turn.find(e => e.type === 'tool/ptc-dispatch' &&
    e.data.name === 'fl_bash' && roots.has(e.data.rootCallId))?.data;
  const skill = calls.find(c => c.name === 'skill' && args(c)?.name === 'computer-use');
  const read = skill && turn.find(e => e.type === 'tool/result' && e.data.message.toolCallId === skill.callId)?.data.message;
  const loaded = read?.isError === false && read.content.some(b =>
    b.text?.includes('<skill_content name="computer-use">') && b.text.includes('</skill_content>'));
  const nextStep = loaded && calls.find(c => c.step > skill.step)?.step;
  const next = nextStep ? calls.filter(c => c.step === nextStep) : [];
  // 历史文本无法证明技能来源。这里只估算“若可信且其他上下文未变”的快照长度。
  const snapshot = events.slice(0, first).findLast(e =>
    e.type === 'user/message' && e.data.source?.kind === 'runtime-context')?.data.source.sections;
  const snapshotChars = next.length && config.provider !== 'opencodego' && snapshot
    ? replacementContext([...snapshot.map(b => b.text), shortNote]).length : null;
  return {
    preset, provider: config.provider, layouts, snapshotChars,
    observed: {
      afterSkill: next.length > 1 ? 'multiple' : next.length ?
        (['run_code', 'cua_run_code'].includes(next[0].name) ? next[0].name : 'other') : null,
      usedShell: !!shell, firstShellHint: shellSignal(shell),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 3) throw Error('用法: node benchmarks/first-call/replay.mjs <DSH 会话根目录>');
  const original = releaseDescription(), rows = [];
  let unreadable = 0;
  const files = listSessionFiles(process.argv[2]);
  for (const file of files) {
    try {
      const bytes = readFileSync(file);
      const text = file.endsWith('.zstd') ? decompressZstdBuffer(bytes) : bytes.toString('utf8');
      const lines = text.trimEnd().split('\n');
      const header = parseHeader(lines[0]);
      if (header.delegationDepth > 0 || header.origin === 'subagent') continue;
      const events = [header];
      for (let i = 1; i < lines.length; i++) {
        const event = JSON.parse(lines[i]);
        events.push(event);
        if (event.type === 'turn/end') break;
      }
      const row = summarize(events, original);
      if (row) rows.push(row);
    } catch { unreadable++; }
  }
  console.log(JSON.stringify({ scanned: files.length, unreadable, matched: rows.length, rows }, null, 2));
  if (!rows.length) process.exitCode = 1;
}
