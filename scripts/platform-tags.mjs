/**
 * 把预设源文件里的 `!!js <expr>` 标签解析成具体 YAML 字面量。
 *
 * 为什么要有这一步：`!!js` 是 DSH 加载器自己的 YAML 标签，不是标准 YAML。
 * 任何普通解析器（js-yaml / yamllint / GitHub 预览 / 第三方插件工具）都会在它上面报错，
 * 而报错信息长这样：
 *   could not determine a constructor for the tag 'tag:yaml.org,2002:js'
 * 这会让"配置文件坏了"看起来像"插件坏了"，是排查时最容易走偏的一步。
 *
 * 因此：源文件保留 `!!js`（一份源适配跨平台与运行时压缩调参），
 * 组合包安装时由 DSH 加载器在运行期动态求值（支持环境变量与 profile 层 `id: flash-presets` 覆写），
 * 脚本安装与医生工具在写盘前调用本模块，把 !!js 定型为普通 YAML 字面量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { readItems, parseYamlBool } from './lib/patch-yaml.mjs';
import { composedRows } from './lib/preset-profile.mjs';
import { resolveDsh, tryDshVersion } from './lib/run-dsh.mjs';
import { PRESET_IDS, defaultRatioFor } from '../lib/preset-catalog.js';
import { autoExpression, compactionExpression, resolveCompactionConfig, retainTokensExpression, thresholdRatioExpression } from '../lib/compaction-config.js';

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PLATFORM_TAGS = [
  {
    re: /^([ \t]*)disabled: !!js process\.platform === 'win32'[ \t]*(?=\r?$)/gm,
    key: 'disabled',
    want: (platform) => platform === 'win32',
    note: "tool-bash：Windows 上禁用",
  },
  {
    re: /^([ \t]*)disabled: !!js process\.platform !== 'win32'[ \t]*(?=\r?$)/gm,
    key: 'disabled',
    want: (platform) => platform !== 'win32',
    note: "tool-pwsh：非 Windows 上禁用",
  },
];

// 只转换包内已知的完整表达式，绝不运行用户补丁里的 JS。旧的分字段标签仍可由 doctor 处理。
const compactionTags = new Map(PRESET_IDS.map(id => [compactionExpression(id), id]));
const ratioDefaults = new Map(PRESET_IDS.map(id => [thresholdRatioExpression(id), defaultRatioFor(id)]));
const retainExpressions = [...new Set(PRESET_IDS.map(id => retainTokensExpression(id)))];
const autoExpressions = [...new Set(PRESET_IDS.map(id => autoExpression(id)))];
const COMPACTION_TAGS = [
  ...Array.from(ratioDefaults, ([expression, fallback]) => ({
    re: new RegExp('^([ \\t]*)thresholdRatio: !!js ' + escapeRe(expression) + '[ \\t]*(?=\\r?$)', 'gm'),
    key: 'thresholdRatio',
    want: (_platform, compaction) => compaction.sources.thresholdRatio === 'default' ? fallback : compaction.thresholdRatio,
    note: "compaction-basic.thresholdRatio：按自动压缩档位/环境变量定型",
  })),
  ...retainExpressions.map((expression) => ({
    re: new RegExp('^([ \\t]*)retainTokens: !!js ' + escapeRe(expression) + '[ \\t]*(?=\\r?$)', 'gm'),
    key: 'retainTokens',
    want: (_platform, compaction) => compaction.retainTokens,
    note: "compaction-basic.retainTokens：按环境变量/默认 20000 定型",
  })),
  ...autoExpressions.map((expression) => ({
    re: new RegExp('^([ \\t]*)auto: !!js ' + escapeRe(expression) + '[ \\t]*(?=\\r?$)', 'gm'),
    key: 'auto',
    want: (_platform, compaction) => compaction.auto,
    note: "compaction-basic.auto：按自动压缩开关/档位定型",
  })),
];

const TAGS = [...PLATFORM_TAGS, ...COMPACTION_TAGS];

// 剥离单行里的双引号/单引号字面量与行内注释（`# ...`），只留下未加引号的 YAML 结构文本
function stripQuotedAndComment(line) {
  let out = '';
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote !== null) {
      if (quote === '"' && c === '\\' && i + 1 < line.length) { i++; continue; }
      if (quote === "'" && c === "'" && line[i + 1] === "'") { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) break;
    out += c;
  }
  return out;
}

const BLOCK_SCALAR_HEAD_RE = /(?:^[\t ]*-\s*|:\s*)[|>][0-9+-]*\s*$/;

// 返回去掉块标量正文、引号字面量与注释后的非标量结构行，防多行字符串正文（suffix: |- / 列表项 - |-）里的 !!js 被误判或改写
export function nonScalarStructureLines(text) {
  const lines = String(text).replace(/^\uFEFF+/, '').split(/\r?\n/);
  const out = [];
  let scalarIndent = -1;
  for (const line of lines) {
    const trimmed = line.trim();
    const ind = line.length - line.trimStart().length;
    if (scalarIndent >= 0) {
      if (trimmed === '' || ind > scalarIndent) { out.push(''); continue; }
      scalarIndent = -1;
    }
    const stripped = stripQuotedAndComment(line);
    out.push(stripped);
    if (BLOCK_SCALAR_HEAD_RE.test(stripped)) scalarIndent = ind;
  }
  return out;
}

// 旧工具允许从一组片段逐字段提取参数。实际安装与校验必须按 Cordis 的
// config 整段替换语义读取，只有 disabled 而没有 config 的行不会清空参数。
export function extractUserCompactionBasic(rawText, { replaceConfig = false } = {}) {
  if (typeof rawText !== 'string' || !rawText.includes('compaction-basic')) return null;
  let result = null;
  for (const row of readItems(rawText)) {
    if (row.id !== 'compaction-basic' || row.insert ||
        (row.name && row.name !== '@deepseek-ai/dsh-compaction-basic') || !Object.hasOwn(row, 'config')) continue;
    if (replaceConfig) result = null;
    const cfg = row.config;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    for (const key of ['thresholdRatio', 'retainTokens', 'auto', 'retainTail', 'quoteTokens']) {
      const value = cfg[key];
      if (value == null || typeof value === 'object') continue;
      const parsed = key === 'auto' || key === 'retainTail' ? parseYamlBool(String(value)) : Number(value);
      if (typeof parsed === 'boolean' || Number.isFinite(parsed)) (result ??= {})[key] = parsed;
    }
  }
  return result;
}

export const standaloneCompaction = text => extractUserCompactionBasic(text, { replaceConfig: true });

// false 表示旧展示层，0.4 起传入完整版本给压缩策略。外部导出不能借用调用机的 CLI。
// 离线仅推断已有预设支持的字段，不把预算、开关等实际值当作校验期望。
export function standaloneHost(presets, { probeCli = false } = {}) {
  const version = /^v?(\d+)\.(\d+)\.\d+(?:-[\w-]+(?:\.[\w-]+)*)?(?:\+[\w.-]+)?$/;
  const cli = probeCli && !resolveDsh().how.endsWith('-fallback') && tryDshVersion({ timeout: 10000, windowsHide: true });
  const install = process.env.DSH_INSTALL_DIR;
  let host = cli;
  if (!version.test(host) && install && path.isAbsolute(install)) {
    for (const root of [install, path.join(install, 'node_modules/@deepseek-ai/dsh')]) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8').replace(/^\uFEFF+/, ''));
        if (pkg?.name === '@deepseek-ai/dsh' && typeof pkg.version === 'string' && version.test(pkg.version)) {
          host = pkg.version;
          break;
        }
      } catch { /* Desktop 可没有 npm 清单，继续检查补丁。 */ }
    }
  }
  const match = version.exec(host);
  if (match) return +match[1] > 0 || +match[2] >= 4 ? host : false;

  const generations = new Set();
  for (const row of presets) {
    if (!Array.isArray(row?.config?.plugins)) continue;
    const plugins = composedRows(row.config.plugins, { patch: false });
    const ptc = plugins.find(p => p.id === 'tool-presentation')?.name;
    if (ptc === '@deepseek-ai/dsh-agent-tool-presentation') generations.add(false);
    if (ptc === '@deepseek-ai/dsh-tool-registry-ptc') {
      const cfg = plugins.find(p => p.id === 'compaction-basic')?.config;
      generations.add(Object.hasOwn(cfg ?? {}, 'quoteTokens') ? '0.4.0-rc.2' : '0.4.0-alpha.1');
    }
  }
  if (generations.size > 1) throw new Error('已有预设的宿主能力不一致，请指定 DSH_INSTALL_DIR 或恢复 CLI 后重试。');
  return generations.values().next().value ?? false;
}

export function resolvePlatformTags(text, platform = process.platform, env = process.env, userBasicCfg = null, hostVersion = false) {
  const compaction = resolveCompactionConfig(null, env, userBasicCfg);
  // 逐行替换时跳过块标量正文（suffix: |- 等），避免误改多行字符串里的字面文本
  const rawLines = String(text).split(/(?<=\n)/);
  let scalarIndent = -1;
  const out = rawLines.map((rawLine) => {
    const eol = rawLine.endsWith('\r\n') ? '\r\n' : (rawLine.endsWith('\n') ? '\n' : '');
    const line = eol ? rawLine.slice(0, -eol.length) : rawLine;
    const trimmed = line.trim();
    const ind = line.length - line.trimStart().length;
    if (scalarIndent >= 0) {
      if (trimmed === '' || ind > scalarIndent) return rawLine;
      scalarIndent = -1;
    }
    const tag = /^([ \t]*)config: !!js (.+)$/.exec(line);
    const preset = tag && compactionTags.get(tag[2].trimEnd());
    if (preset) {
      const cfg = resolveCompactionConfig(null, env, userBasicCfg, preset, null, hostVersion);
      const indent = tag[1];
      const fields = ['thresholdRatio: ' + cfg.thresholdRatio, 'retainTokens: ' + cfg.retainTokens, 'auto: ' + cfg.auto];
      if (cfg.retainTail !== undefined) fields.push('retainTail: ' + cfg.retainTail);
      if (cfg.quoteTokens !== undefined) fields.push('quoteTokens: ' + cfg.quoteTokens);
      return [indent + 'config:', ...fields.map(s => indent + '  ' + s)].join(eol || '\n') + eol;
    }
    let next = line;
    for (const tag of TAGS) {
      next = next.replace(tag.re, (_m, indent) => indent + tag.key + ': ' + tag.want(platform, compaction));
    }
    const stripped = stripQuotedAndComment(next);
    if (BLOCK_SCALAR_HEAD_RE.test(stripped)) scalarIndent = ind;
    return next + eol;
  }).join('');
  const nonComment = nonScalarStructureLines(out).join('\n');
  const leftover = nonComment.match(/(?:^|[\s:,\[\{])(!!js(?:\/[^\s,\}\]]*|\s+[^\n]*)?)/m);
  if (leftover) {
    throw new Error('遇到不认识的 !!js 表达式，未做平台解析：' + leftover[1].trim() +
      ' —— 请在 scripts/platform-tags.mjs 里登记它，否则写进 profile 的补丁会被普通解析器判为坏文件');
  }
  return out;
}

export function platformTagLines(text) {
  return nonScalarStructureLines(text).flatMap((l, i) => /(?:^|[\s:,\[\{])!!js(?:\/|[\s,\}\]]|$)/.test(l) ? [i + 1] : []);
}

export function hasPlatformTags(text) {
  return platformTagLines(text).length > 0;
}

export function describeTags() {
  return TAGS.map(t => t.note);
}
