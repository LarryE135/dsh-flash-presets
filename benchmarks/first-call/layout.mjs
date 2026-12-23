import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PRESET_IDS } from '../../lib/preset-catalog.js';
import { DESCRIPTION } from '../../lib/fl-bash.js';
import { instruction, ptcOnlyInstruction } from '../../lib/hybrid-text.js';

export const model = 'deepseek-v4.1-flash';
export const providers = ['wb-proxy', 'moonlink', 'opencodego'];
export const arms = ['release', 'guidance', 'after-sdk'];

// DSH 0.3.0-rc.4 RuntimeContextProjection 在贡献变化时追加完整快照。
export function replacementContext(parts) {
  const intro = 'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.';
  const text = parts.join('\n\n').replace(/<\/system-reminder\s*>/gi, tag => '<\\' + tag.slice(1));
  return '<system-reminder>\n' + intro + '\n\n' + text + '\n</system-reminder>';
}

// 只读 Git 对象，不检出、不执行历史代码。浅克隆缺少标签时明确失败。
export function releaseDescription() {
  const source = execFileSync('git', ['show', 'v0.4.4:lib/fl-bash.js'], {
    cwd: import.meta.dirname, encoding: 'utf8', maxBuffer: 2 ** 20,
  });
  const block = source.match(/export const DESCRIPTION = (\[[\s\S]*?\n\])\.join\(" "\);/);
  if (!block) throw Error('无法读取 v0.4.4 的 fl_bash 描述');
  return JSON.parse(block[1].replace(/,\s*\]$/, ']')).join(' ');
}

const rules = new Map(PRESET_IDS.map(id => {
  const text = readFileSync(new URL('../../presets/' + id + '.patch.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const block = text.match(/^(\s*)suffix: \|-\n([\s\S]*?)\n\1prefix:/m);
  if (!block) throw Error('缺少预设规则 ' + id);
  return [id, block[2].split('\n').map(line => line.slice(block[1].length + 2)).join('\n')];
}));

export function persona(id, provider) {
  return rules.get(id).replaceAll('{{provider}}', provider).replaceAll('{{model}}', model);
}

// 只在实验副本中移动混合说明。没有桌面工具时，纯 PTC 的布局必须逐字节保持不变。
export function layout(sections, original, arm) {
  if (!arms.includes(arm)) throw Error('未知对照组');
  const blocks = sections.map(({ name, text }) => ({ name, text: text.trim() }));
  function one(name) {
    const matches = blocks.filter(b => b.name === name);
    if (matches.length !== 1) throw Error('缺失或重复的提示段 ' + name);
    return matches[0];
  }
  const hybrid = one('tools:hybrid'), sdk = one('tools:sdk');
  if (![instruction, ptcOnlyInstruction].includes(hybrid.text) || blocks.indexOf(hybrid) >= blocks.indexOf(sdk))
    throw Error('基线工具提示或顺序不匹配');
  if (!original || sdk.text.split(original).length !== 2) throw Error('fl_bash 基线描述不匹配');
  if (arm !== 'release') sdk.text = sdk.text.replace(original, () => DESCRIPTION);
  if (arm === 'after-sdk' && hybrid.text === instruction) {
    blocks.splice(blocks.indexOf(hybrid), 1);
    blocks.splice(blocks.indexOf(sdk) + 1, 0, hybrid);
  }
  const text = blocks.map(b => b.text).filter(Boolean).join('\n\n');
  const offset = text.indexOf(hybrid.text);
  return { text, offset, trailing: text.length - offset - hybrid.text.length };
}
