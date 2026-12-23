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

function parseCompactionKv(key, rawVal, target) {
  const val = rawVal.trim().replace(/^['"]|['"]$/g, '');
  if (val.startsWith('!!js')) return;
  if (key === 'auto' || key === 'retainTail') {
    if (val === 'true') target[key] = true;
    else if (val === 'false') target[key] = false;
  } else {
    const num = Number(val);
    if (Number.isFinite(num)) target[key] = num;
  }
}

// 从用户 profile 补丁顶层抽取 `- id: compaction-basic` 的字面量配置（合并多块、后写覆盖前写；支持 BOM 与单行流式 config: {...}；跳过缩进嵌套行与 !!js）。
export function extractUserCompactionBasic(rawText) {
  if (typeof rawText !== 'string' || !rawText.includes('compaction-basic')) return null;
  const lines = rawText.replace(/^\uFEFF+/, '').replace(/\r\n/g, '\n').split('\n');
  let merged = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^-\s+id:\s*['"]?compaction-basic['"]?\s*(?:#.*)?$/.exec(lines[i]);
    if (!m) continue;
    let inConfig = false;
    let cfgIndent = -1;
    const found = {};
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === '' || l.trimStart().startsWith('#')) continue;
      const ind = l.length - l.trimStart().length;
      if (ind === 0) break;
      if (!inConfig) {
        const flow = /^\s+config:\s*\{([^}]*)\}\s*(?:#.*)?$/.exec(l);
        if (flow) {
          for (const part of flow[1].split(',')) {
            const fkv = /^\s*['"]?(thresholdRatio|retainTokens|retainTail|auto)['"]?\s*:\s*(.+?)\s*$/.exec(part);
            if (fkv) parseCompactionKv(fkv[1], fkv[2], found);
          }
          continue;
        }
        if (/^\s+config:\s*(?:#.*)?$/.test(l)) { inConfig = true; cfgIndent = ind; }
        continue;
      }
      if (ind <= cfgIndent) { inConfig = false; continue; }
      const kv = /^\s+(thresholdRatio|retainTokens|retainTail|auto):\s*([^\n#]+?)\s*(?:#.*)?$/.exec(l);
      if (!kv) continue;
      parseCompactionKv(kv[1], kv[2], found);
    }
    if (Object.keys(found).length > 0) merged = { ...(merged || {}), ...found };
  }
  return merged;
}

export function resolvePlatformTags(text, platform = process.platform, env = process.env, userBasicCfg = null, supportsRetainTail = false) {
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
      const cfg = resolveCompactionConfig(null, env, userBasicCfg, preset);
      const indent = tag[1];
      const fields = ['thresholdRatio: ' + cfg.thresholdRatio, 'retainTokens: ' + cfg.retainTokens, 'auto: ' + cfg.auto];
      if (supportsRetainTail) fields.push('retainTail: ' + (userBasicCfg?.retainTail !== false));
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
