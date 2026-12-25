// 在独立 Node 进程中，用 DSH 的工具注册和 SDK 渲染函数生成合成题。
// 不启动 DSH，不挂载 profile，不加载用户技能或历史。只写 stdout，不调用模型。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULTS, DESCRIPTION as currentDescription, toolDefinition } from '../../lib/fl-bash.js';
import { plan } from './cases.mjs';
import { descriptions } from './paths.mjs';
import { releaseDescription } from './layout.mjs';

function baselineDescription() {
  try {
    const source = execFileSync('git', ['show', '96af0ea:lib/fl-bash.js'], {
      cwd: import.meta.dirname, encoding: 'utf8', maxBuffer: 2 ** 20,
    });
    const block = source.match(/export const DESCRIPTION = (\[[\s\S]*?\n\])\.join\(" "\);/);
    if (block) return JSON.parse(block[1].replace(/,\s*\]$/, ']')).join(' ');
  } catch {}
  return currentDescription.replace(descriptions.example, () => descriptions.current);
}

if (process.argv.length !== 3) throw Error('用法: node benchmarks/first-call/generate.mjs <DSH 的 node_modules>');
const root = resolve(process.argv[2], '@deepseek-ai');
const file = (name, path) => join(root, 'dsh-' + name, path);
const entry = name => pathToFileURL(file(name, 'lib/index.js')).href;
const load = name => import(entry(name));
const read = (name, path) => readFileSync(file(name, path), 'utf8');
const original = releaseDescription();
const baseline = baselineDescription();

// 这些内置说明没有单独的公开导出。限定宿主版本和模块 URL，只在本进程中公开文案生成器。
const extra = new Map(Object.entries({
  'cua-windows': 'windowsGuidance',
  'ptc-runtime-node': 'resolveMode',
  'tool-skill': 'renderCatalogMessage',
  cua: 'programDescription, DESCRIPTION',
  'harness-dev-context': 'HARNESS_SOURCE_PROMPT, WEB_SURFACE_PROMPT',
  'deliverable-file-references': 'FILE_REFERENCE_PROMPT',
}).map(([name, exports]) => {
  if (JSON.parse(read(name, 'package.json')).version !== '0.3.0-rc.4')
    throw Error('需使用 DSH 0.3.0-rc.4 的公开说明');
  return [entry(name), exports];
}));
const hooks = registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    if (!extra.has(url)) return result;
    return { ...result, source: result.source + '\nexport { ' + extra.get(url) + ' };\n' };
  },
});

// 只收集定义，不调用 execute 或任何桌面方法。空工作区没有真实 Agent 和文件系统。
const defs = [], sections = [];
const noop = () => () => {};
const ctx = {
  fs: { sandboxMode: 'workspace-write' }, shell: { sandboxMode: 'workspace-write' },
  agents: { list: () => [] }, jobs: { attachController: noop, events: { subscribe: noop } },
  sessionProjections: { register: () => ({}) },
  subagents: {
    maxActiveSubagents: 10, resolveMaxDepth: () => 1,
    getProvider: name => ({ name, inheritsParentContext: name === 'fork', capabilities: { depthLimit: true, agentOptions: true } }),
  },
  on: noop, before: noop, once: noop,
  get: name => name === 'sandboxPolicy' ? {} : undefined,
  tools: {
    register(tool) { defs.push(tool); return noop(); },
    include(registry) {
      defs.push(...registry.getAll());
      registry.get = name => defs.find(t => t.name === name);
    },
  },
  systemPrompt: {
    getContextOrder: () => 0, getSectionOrder: () => 1000, context: noop,
    section(spec) { sections.push(spec); return noop(); },
  },
  effect(fn) { fn()?.next?.(); return noop(); },
  inject(keys, fn) { if (keys.includes('attachments') || keys.includes('systemPrompt')) fn(ctx); return noop(); },
};
const options = {
  'fs-search': { sampleOverCapGlobResults: false },
  todo: { allowParallelInProgress: true }, web: { fetch: true, searchTimeoutMs: 60000 },
  subagent: { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true },
  'workspace-dependencies': { source: resolve('example-runtime') },
};
for (const name of ['fs', 'fs-search', 'jobs', 'ask-user', 'web', 'subagent', 'goal', 'todo',
  'present', 'skill', 'subagent-control', 'pwsh', 'workspace-dependencies']) {
  const mod = await load('tool-' + name);
  const opts = options[name] ?? {};
  await mod.apply(ctx, mod.Config ? mod.Config(opts) : opts);
  if (name === 'subagent') await mod.apply(ctx, mod.Config({ provider: 'fork', toolName: 'subagent_fork' }));
}
await (await load('experimental-tool-worktree')).apply(ctx);

const { resolveMode } = await load('ptc-runtime-node');
const { renderToolsSdk, PtcToolRegistry } = await load('tool-registry-ptc');
const { projectToolSchema } = await load('tools');
const { CuaConfig, programDescription, DESCRIPTION } = await load('cua');
const { windowsGuidance } = await load('cua-windows');
const { withHeldInputGuidance } = await import(pathToFileURL(file('cua', 'lib/guidance.js')));
const { renderCatalogMessage } = await load('tool-skill');
const { renderSkillContent } = await load('skill');
const { HARNESS_SOURCE_PROMPT, WEB_SURFACE_PROMPT } = await load('harness-dev-context');
const { FILE_REFERENCE_PROMPT } = await load('deliverable-file-references');
hooks.deregister();

const mode = resolveMode({ executionMode: 'persistent-in-memory', replScoped: true });
const runtime = {
  language: 'typescript', executionInstructions: mode.executionInstructions, retainsState: true,
  programFormat: mode.format, sandboxMode: 'workspace-write', timeout: { defaultMs: 120000, maxMs: 600000 },
};
const ptc = (name, description) => new PtcToolRegistry(ctx, { name, description, runtime }).getAll()[0];
const tools = [ptc('cua_run_code', programDescription), ptc('run_code'), defs.find(t => t.name === 'skill')]
  .map(t => projectToolSchema(t, true));
const bindings = defs.filter(t => !['skill', 'pwsh'].includes(t.name));
bindings.push({ ...toolDefinition({}, DEFAULTS, null), description: original });
const sdk = renderToolsSdk(bindings.map(t => ({ ...projectToolSchema(t, false), output: t.output.schema })), mode.format);
const skill = renderSkillContent({
  provider: 'dsh-cua', name: 'computer-use', content: read('cua', 'assets/computer-use.md').trimEnd(),
});
const catalog = renderCatalogMessage([{ name: 'computer-use', description: DESCRIPTION }], false).content[0].text;
const limits = CuaConfig({});
const cuText = withHeldInputGuidance(windowsGuidance(false)) + '\n\nAccessibility tree defaults: maxElements=' +
  limits.maxElements + ', maxDepth=' + limits.maxDepth + '.\n\nMaximum click holdMs: ' + limits.maxClickHoldMs + ' ms.';

const pre = [{ name: 'context:file-reference', text: (await load('file-reference')).FILE_REFERENCE_PROMPT }];
for (const { name, guidance } of defs) {
  if (!guidance || name === 'subagent_fork') continue;
  const text = typeof guidance.text === 'function' ? guidance.text(['subagent', 'subagent_fork']) : guidance.text;
  pre.push({ name: guidance.section ?? 'tool:' + name, text });
}
for (const s of sections) pre.push({ name: s.name, text: typeof s.text === 'function' ? s.text({}) : s.text });
const order = ['context:file-reference', 'tool:pwsh', 'tool:read', 'tool:write', 'tool:edit', 'tool:apply_patch',
  'tool:glob', 'tool:grep', 'tool:jobs', 'tool:web_search', 'tool:web_fetch', 'tool:goal', 'tool:subagent'];
pre.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
if (pre.map(x => x.name).join() !== order.join() || bindings.length !== 29) throw Error('宿主工具集合不匹配');
const post = [
  { name: 'ui:deliverable-file-references', text: FILE_REFERENCE_PROMPT },
  { name: 'harness:source', text: HARNESS_SOURCE_PROMPT },
  { name: 'app:web-surface', text: WEB_SURFACE_PROMPT },
];
for (const row of plan({ pre, cuText, sdk, post, skill, catalog, tools }, original)) {
  // 后四轮按首轮请求的指纹复查。这里还原 96af0ea 的 fl_bash 完整描述文案；
  // 如需逐字节复现历史 36 行哈希（含当时 toolDefinition 的参数与输出 schema），请检出实验归档提交 41d17e4。
  if (row.arm !== 'release') {
    const system = row.body.messages[0];
    if (system.content.split(currentDescription).length !== 2) throw Error('无法还原 96af0ea 的 fl_bash 描述');
    system.content = system.content.replace(currentDescription, () => baseline);
  }
  console.log(JSON.stringify(row));
}
