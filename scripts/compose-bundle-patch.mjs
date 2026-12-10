#!/usr/bin/env node
// 将 presets/*.patch.yml 合成为单文件 cordis.patch.yml（加 --check 仅校验一致）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
// 发行包仅含两个冻结预设（id 不随版本变动；历史 id 走运行时别名）
const SOURCES = [
  'presets/flash-lean-ptc-v3.patch.yml',
  'presets/flash-lean-ptc-v3-balance.patch.yml',
];
const TARGET = 'cordis.patch.yml';
const HEADER = [
  '# dsh-flash-presets —— 组合包补丁层（bundle patch）',
  '# 本文件叠加两个预设行（发行包的全部内容）：',
  '#   精简·PTC v3（lean-v3，flash-lean-ptc-v3，13 条，默认）、精简·PTC v3 balance（flash-lean-ptc-v3-balance，3 条）。',
  '#   id 固定为 flash-lean-ptc-v3 / flash-lean-ptc-v3-balance，不再随版本改名；',
  '#   历史 id（v3-lite / v1 / v2 / flash-lean-ptc / flash-lean，共 5 个）由 lib/preset-alias.js 运行时映射到 flash-lean-ptc-v3；',
  '#   v1 / v2 / v3b / v3e 不随包发行，需要的人在自己的 profile 补丁里加行。',
  '#   node scripts/compose-bundle-patch.mjs          # 两个预设都进 bundle',
  '# CI 会断言本文件与合成结果一致，请勿手工编辑。',
  '',
].join('\n');

// 运行时调优（PTC 常驻进程，必须在配置层覆盖，构造后不可热改）
const RUNTIME = [
  '',
  '# 运行时调优（随组合包生效；实测数据见仓库内 docs/压测-run_code开销.md，不随包发行）：PTC 运行时改为会话内常驻进程，',
  '# 每个 run_code program 只付一次启动成本，嵌套工具调用 44ms → 15ms。',
  '# 优化 A（glob/grep 只读并发）由下方 flash-presets 行的 toolConcurrency 子功能在运行期提供。',
  '- id: ptc-runtime',
  '  config:',
  '    executionMode: persistent-in-memory',
].join('\n');

// 单一运行时行（默认值须与 lib/row-overrides.js BUNDLE_DEFAULTS 一致）
const BUNDLE_ROW = [
  '',
  '# 运行时功能（一行）：run_code 优化 A、计划模式宿主、前缀缓存稳定、历史 preset id 兼容、自动压缩调参、交付门，',
  '# 都挂在这一行下面，各自按需要的宿主服务启动，缺哪个服务只影响对应功能。0.3.2 及以前它们是 4 行',
  '# （flash-presets-core / plan-mode-ui / flash-presets-alias / delivery-gate），按旧 id 写的覆盖仍会被读回生效。',
  '# 环境变量优先于这里：DSH_FLASH_PRESETS_CONCURRENCY=0、DSH_FLASH_PRESETS_ALIAS=0、DSH_FLASH_PRESETS_PROMPT_CACHE=0、',
  '# DSH_FLASH_PRESETS_COMPACTION=off|late|eager（及 _RATIO/_RETAIN）、DSH_DELIVERY_GATE=0/1。',
  '# 自动压缩默认保留 0.25（eager，250k / 保留 20k）；compaction: {} 留空以优先尊重用户顶层 compaction-basic 手动配置。',
  '# 交付门默认关闭（deliveryGate.enabled: false）—— 它会执行工作区里的验收脚本，要用户显式打开。',
  '- insert:',
  '    - id: flash-presets',
  "      name: 'dsh-flash-presets'",
  '      config:',
  '        toolConcurrency:',
  '          enabled: true',
  '        alias:',
  '          enabled: true',
  '        planMode:',
  '          enabled: true',
  '        promptCache:',
  '          enabled: true',
  '        compaction: {}',
  '        deliveryGate:',
  '          enabled: false',
  '          maxRounds: 2',
].join('\n');

// fl-bash 独立组件行（默认值须与 lib/fl-bash-row.js ROW_DEFAULTS 一致）
const FL_BASH_ROW = [
  '',
  '',
  '# Bash 工具（单独一个组件）：fl-bash —— Windows x64 上的 Bash 兼容 shell 工具 fl_bash，内置单文件解释器，',
  '# 不需要 Git Bash / WSL / MSYS2。默认开启（enabled: true）；非「完全访问」会话里执行命令前按类别请求审批。',
  '#   不想要：在插件页关掉这一行，或在 profile 的 cordis.patch.yml 里写 `- id: fl-bash` + `config: { enabled: false }`，',
  '#   或设置用户环境变量 DSH_FL_BASH=0（旧名 DSH_FLASH_SH 仍认）。配置项见 fl-bash 的 README。',
  '# 实现与 flash-sh.exe（约 1.7 MB）随本包发行，从 npm 装好就能打开；只在 Windows x64 上注册工具。',
  '- insert:',
  '    - id: fl-bash',
  "      name: 'dsh-flash-presets/fl-bash'",
  '      config:',
  '        enabled: true',
  '',
].join('\n');
// 输入与请求体瘦身（依据见 docs/研究与实验归档.md；patch 条目在无目标行的 profile 中仅告警不报错）
const LEAN_ROWS = [
  '',
  '# 技能目录里每条描述的截断长度（默认整段；60 足够表达用途）。',
  '- id: tool-skill',
  '  config:',
  '    catalogDescriptionMaxLength: 60',
  '',
  '# 关掉两项 DeepSeek 专用请求体上报（不进上下文，只省上传）。',
  '- id: session-log-deepseek',
  '  disabled: true',
  '- id: plugin-package-inventory-deepseek',
  '  disabled: true',
].join('\n');

function compose() {
  const parts = SOURCES.map(rel => {
    const abs = path.join(repo, rel);
    if (!fs.existsSync(abs)) throw new Error('缺少源预设文件: ' + rel);
    return fs.readFileSync(abs, 'utf8').replace(/\s+$/, '');
  });
  const out = HEADER + parts.join('\n\n') + '\n' + RUNTIME + BUNDLE_ROW + FL_BASH_ROW + LEAN_ROWS + '\n';
  const inserts = (out.match(/^-\s*insert:/gm) ?? []).length;
  if (inserts < SOURCES.length) throw new Error('合成结果里的 insert 条目数异常: ' + inserts);
  for (const rel of SOURCES) {
    // 按文件里的 config id 断言，而不是文件名（别名的文件名与 config id 不同）
    const text = fs.readFileSync(path.join(repo, rel), 'utf8');
    const id = (text.match(/\n\s+id: (\S+)\n/) || [])[1];
    if (!id) throw new Error('源文件里找不到 config id: ' + rel);
    if (!out.includes('id: ' + id)) throw new Error('合成结果里缺少预设 id: ' + id);
  }
  return out;
}

const expected = compose();
const abs = path.join(repo, TARGET);
const actual = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;

if (process.argv.includes('--check')) {
  if (actual === expected) {
    console.log('✓ ' + TARGET + ' 与 presets/* 合成结果一致（' + expected.length + ' 字符 / ' + Buffer.byteLength(expected) + ' 字节）');
    process.exit(0);
  }
  console.error('✗ ' + TARGET + ' 与 presets/* 合成结果不一致 —— 请运行: node scripts/compose-bundle-patch.mjs');
  process.exit(1);
}

if (actual === expected) {
  console.log('= ' + TARGET + ' 已是最新（' + expected.length + ' 字符 / ' + Buffer.byteLength(expected) + ' 字节）');
} else {
  fs.writeFileSync(abs, expected);
  console.log('✓ 已写入 ' + TARGET + '（' + expected.length + ' 字符 / ' + Buffer.byteLength(expected) + ' 字节）');
}
