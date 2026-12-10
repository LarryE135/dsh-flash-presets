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
import { COMPACTION_JS_EXPRESSIONS, resolveCompactionConfig } from '../lib/compaction-config.js';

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

const COMPACTION_TAGS = [
  {
    re: new RegExp('^([ \\t]*)thresholdRatio: !!js ' + escapeRe(COMPACTION_JS_EXPRESSIONS.thresholdRatio) + '[ \\t]*(?=\\r?$)', 'gm'),
    key: 'thresholdRatio',
    want: (_platform, compaction) => compaction.thresholdRatio,
    note: "compaction-basic.thresholdRatio：按自动压缩档位/环境变量定型",
  },
  {
    re: new RegExp('^([ \\t]*)retainTokens: !!js ' + escapeRe(COMPACTION_JS_EXPRESSIONS.retainTokens) + '[ \\t]*(?=\\r?$)', 'gm'),
    key: 'retainTokens',
    want: (_platform, compaction) => compaction.retainTokens,
    note: "compaction-basic.retainTokens：按环境变量/默认 20000 定型",
  },
  {
    re: new RegExp('^([ \\t]*)auto: !!js ' + escapeRe(COMPACTION_JS_EXPRESSIONS.auto) + '[ \\t]*(?=\\r?$)', 'gm'),
    key: 'auto',
    want: (_platform, compaction) => compaction.auto,
    note: "compaction-basic.auto：按自动压缩开关/档位定型",
  },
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

export function resolvePlatformTags(text, platform = process.platform, env = process.env, userBasicCfg = null) {
  let out = text;
  const compaction = resolveCompactionConfig(null, env, userBasicCfg);
  for (const tag of TAGS) {
    out = out.replace(tag.re, (_m, indent) => indent + tag.key + ': ' + tag.want(platform, compaction));
  }
  const nonComment = out.split(/\r?\n/).map(stripQuotedAndComment).join('\n');
  const leftover = nonComment.match(/(?:^|[\s:])(!!js(?:\/[^\s]*|\s+[^\n]*)?)/m);
  if (leftover) {
    throw new Error('遇到不认识的 !!js 表达式，未做平台解析：' + leftover[1].trim() +
      ' —— 请在 scripts/platform-tags.mjs 里登记它，否则写进 profile 的补丁会被普通解析器判为坏文件');
  }
  return out;
}

export function hasPlatformTags(text) {
  return String(text).split(/\r?\n/).some((l) => /(?:^|[\s:])!!js(?:\/|\s|$)/.test(stripQuotedAndComment(l)));
}

export function describeTags() {
  return TAGS.map(t => t.note);
}
