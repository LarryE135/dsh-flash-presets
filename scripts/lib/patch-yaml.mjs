// 读取 Cordis 补丁和合成结果。只将 !!js 保存为数据，永远不执行用户表达式。
import path from 'node:path';
import { createRequire } from 'node:module';
import { resolveDsh } from './run-dsh.mjs';

const require = createRequire(import.meta.url);
const yaml = (() => {
  const { file } = resolveDsh();
  const bin = path.isAbsolute(file) && path.dirname(file);
  for (const spec of [process.env.DSH_JS_YAML, 'js-yaml', bin && path.resolve(bin, '../js-yaml'),
    bin && path.resolve(bin, 'node_modules/@deepseek-ai/dsh/node_modules/js-yaml')]) {
    if (!spec) continue;
    try {
      const parser = require(spec);
      if (typeof parser.DEFAULT_SCHEMA?.extend === 'function' && typeof parser.Type === 'function' &&
          typeof parser.load === 'function') return parser;
    } catch {}
  }
})();

const jsExpr = value => ({ __jsExpr: value });
const schema = yaml?.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar', construct: jsExpr,
})]);
export const parseYamlBool = raw => (
  /^(true|True|TRUE)$/.test(raw) ? true : /^(false|False|FALSE)$/.test(raw) ? false : undefined
);
const dash = /^-(?:\s|$)/;
const unsupported = (line = 0) => {
  throw new Error('请安装 js-yaml@4 以读取非标准补丁格式' + (line ? '（第 ' + line + ' 行附近）' : ''));
};

function scalar(raw) {
  if (/^['"]/.test(raw)) {
    if (/^'(?:[^']|'')*'$/.test(raw)) return raw.slice(1, -1).replace(/''/g, "'");
    if (raw.startsWith('"')) { try { return JSON.parse(raw); } catch {} }
    unsupported();
  }
  if (!raw || /^[,\]}&*!|>%@'"\x60]|^[-?:](?:\s|$)|:\s|:$/.test(raw)) unsupported();
  if (/^(?:null|Null|NULL|~)$/.test(raw)) return null;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return Number(raw);
  return parseYamlBool(raw) ?? raw;
}

function inline(raw) {
  if (/^\{\s*\}$/.test(raw)) return {};
  if (/^\[\s*\]$/.test(raw)) return [];
  // 发行文件中的纯量列表及用户的单行参数。其他流式、锚点及合并键交给完整解析器。
  if (/^[{[]/.test(raw)) {
    if (/^\[[^[\]{}]+\]$/.test(raw)) return raw.slice(1, -1).split(',').map(v => scalar(v.trim()));
    if (!/^\{[^[\]{}]+\}$/.test(raw)) unsupported();
    const result = {};
    for (const part of raw.slice(1, -1).split(',')) {
      const pair = /^\s*([\w.-]+):\s+(.+?)\s*$/.exec(part);
      if (!pair || pair[1] === '__proto__' || Object.hasOwn(result, pair[1])) unsupported();
      result[pair[1]] = scalar(pair[2]);
    }
    return result;
  }
  return scalar(raw);
}

function uncomment(s) {
  if (!s || s.startsWith('#')) return '';
  // 只在标量开始处识别引号，普通标量里的英文撇号不是开引号。
  const quoted = /^(?:!!js\s+)?(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')(?=\s|$)/.exec(s);
  const n = quoted?.[0].length ?? 0;
  return s.slice(0, n) + s.slice(n).replace(/\s+#.*$/, '').trimEnd();
}

// 无 js-yaml 的保守子集。按缩进递归读完整节点（包括 group.config 数组），
// 在消费标量正文之后才识别下一项。遇到可能改变行结构的语法一律停止。
function blockItems(text, ranges) {
  // 只支持 LF/CRLF。孤立 CR 可能在另一种解析器中另起一条插件行。
  if (/\r(?!\n)|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) unsupported();
  const lines = text.split(/\r?\n/);
  let i = 0;
  const indent = () => lines[i]?.match(/^ */)[0].length ?? -1;
  const content = () => lines[i]?.trim() ?? '';
  const skip = () => {
    while (i < lines.length && (!content() || content().startsWith('#'))) i++;
    if (/^ *\t/.test(lines[i])) unsupported(i + 1);
  };
  const pair = /^([\w.-]+|"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'):(?:\s+(.*)|$)/;
  function value(source, column, depth) {
    let raw = uncomment(source);
    if (!raw) {
      skip();
      if (indent() > column || (indent() === column && dash.test(content()))) return node(indent(), depth + 1);
      return null;
    }
    let commented = raw !== source;
    const js = /^!!js\s+/.test(raw);
    if (js) raw = raw.replace(/^!!js\s+/, '');
    let result;
    if (/^[|>][+-]?$/.test(raw)) {
      const start = i;
      while (i < lines.length && (!content() || indent() > column)) i++;
      const body = lines.slice(start, i);
      const pad = body.find(l => l.trim())?.match(/^ */)[0].length ?? 0;
      if (body.some(l => l.trim() && l.match(/^ */)[0].length < pad)) unsupported(start + 1);
      result = body.map(l => l.slice(pad)).join('\n') + (i < lines.length ? '\n' : '');
      if (!raw.endsWith('+')) result = result.replace(/\n+$/, raw.endsWith('-') ? '' : '\n');
      if (raw[0] === '>') result = result.replace(/(^\S[^\n]*)(\n+)(?=\S)/gm,
        (_, line, gap) => line + (gap === '\n' ? ' ' : gap.slice(1)));
    } else {
      // CLI 的长表达式和普通字符串可能按列宽折行。不能将冒号开头的子行当作续行吞掉。
      while (i < lines.length && indent() > column && content() && !content().startsWith('#')) {
        // 行内注释会结束普通标量，不能把后续的非法缩进拼成有效内容。
        const line = content();
        if (commented || dash.test(line) || pair.test(line) || /^[|>]/.test(raw)) unsupported(i + 1);
        const part = uncomment(line);
        commented = part !== line;
        raw += ' ' + part;
        i++;
      }
      if (js && !/^['"]/.test(raw)) {
        // 标签值始终是表达式文本，不能把 !!js false 和普通布尔值混同。
        if (/^[\[{]|:\s|:$/.test(raw)) unsupported(i);
        result = raw;
      } else result = inline(raw);
    }
    return js ? jsExpr(result) : result;
  }

  function mapping(column, first, depth) {
    const obj = {};
    const nonstandard = new Set();
    let s = first;
    while (s !== undefined || (indent() === column && !dash.test(content()))) {
      const prop = pair.exec(s ?? content());
      if (!prop) unsupported(i + 1);
      if (s === undefined) i++;
      s = undefined;
      const key = scalar(prop[1]);
      if (typeof key !== 'string' || key === '__proto__' || Object.hasOwn(obj, key)) unsupported(i);
      const raw = uncomment(prop[2] ?? '');
      if (!raw) skip();
      if (prop[1] !== key || (/^\{/.test(raw) && !/^\{\s*\}$/.test(raw)) ||
          (!raw && indent() > column && indent() !== column + 2)) nonstandard.add(key);
      obj[key] = value(prop[2] ?? '', column, depth);
      skip();
    }
    if (nonstandard.size) metadata.set(obj, nonstandard);
    return obj;
  }

  const metadata = new WeakMap();
  function node(column, depth) {
    if (depth > 100) unsupported(i + 1);
    if (!dash.test(content())) return mapping(column, undefined, depth);
    const items = [];
    while (indent() === column && dash.test(content())) {
      const start = i;
      const head = content();
      const body = head.slice(1).trimStart();
      const col = column + head.length - body.length;
      i++;
      const row = pair.test(body) ? mapping(col, body, depth) : value(body, column, depth);
      if (row && typeof row === 'object') ranges?.set(row, [start, i]);
      items.push(row);
      skip();
    }
    return items;
  }
  skip();
  if (i === lines.length) return [];
  if (/^\[\s*\]$/.test(uncomment(content()))) {
    i++;
    skip();
    if (i !== lines.length) unsupported(i + 1);
    return [];
  }
  if (indent() !== 0 || !dash.test(content())) unsupported(i + 1);
  const items = node(0, 0);
  if (i < lines.length) unsupported(i + 1);

  // 关键开关若使用子集以外的表示，拒绝推断开关值。
  function check(rows) {
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.delete === 'object') unsupported();
      if (Array.isArray(row.insert)) check(row.insert);
      if (row.group === true && Array.isArray(row.config)) check(row.config);
      if (!['flash-presets', 'flash-presets-alias', 'ptc-runtime'].includes(row.id) &&
          !String(row.id).startsWith('preset-') && row.name !== '@deepseek-ai/dsh-agent-preset') continue;
      if (metadata.get(row)?.has('config') || metadata.has(row.config) || metadata.has(row.config?.alias)) unsupported();
    }
  }
  check(items);
  return items;
}

// ranges 以序列项对象为键，值为包含 "-" 的起始行及下一节点的行号（右开）。
// 仅对能定位到独占一行的块序列项提供删除范围，别名、流式写法等绝不猜位置。
export function readItems(text, { ranges, blockOnly = false, allowEmpty = true } = {}) {
  text = text.replace(/^\uFEFF+/, '');
  // 安装器可以初始化空文件。已存在的配置层则必须明确写成数组，包括空数组 []。
  if (!text.split(/\r?\n/).some(line => line.trim() && !line.trimStart().startsWith('#'))) {
    if (allowEmpty) return [];
    throw new Error('补丁为空，应为 YAML 数组');
  }
  const stack = [];
  const listener = !ranges ? undefined : (event, state) => {
    if (event === 'open') { stack.push([state.line, state.position]); return; }
    const [line, pos] = stack.pop();
    if (state.kind !== 'mapping') return;
    const prefix = text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos);
    if (/^ *- +$/.test(prefix)) ranges.set(state.result, [line, state.line]);
  };
  const items = !yaml || blockOnly ? blockItems(text, ranges) : yaml.load(text, { schema, listener });
  if (!Array.isArray(items)) throw new Error('补丁应是 YAML 数组');
  const isRow = item => item && Object.getPrototypeOf(item) === Object.prototype && !Object.hasOwn(item, '__jsExpr');
  for (const item of items) {
    if (!isRow(item) || (Object.hasOwn(item, 'insert') &&
        (!Array.isArray(item.insert) || !item.insert.every(isRow))))
      throw new Error('补丁条目必须为映射，insert 必须是数组');
  }
  return items;
}
