#!/usr/bin/env node
// fl-bash（Windows Bash 工具）随 dsh-flash-presets 一起发行：从 npm 装好 presets 就能在插件页打开 fl-bash 组件。
// 源码只有一份，在 plugins/flash-sh/（也能单独打成 fl-bash 包）；发布前把它同步进包根：
//   plugins/flash-sh/lib/index.js                     → lib/fl-bash.js（DEFAULT_BIN 按 ../vendor 找 exe，放在 lib/ 下正好指到包根 vendor/）
//   plugins/flash-sh/vendor/win32-x64/flash-sh.exe(.sha256) → vendor/win32-x64/
//   （locale/fl-bash/*.json 不再同步：组合包里 fl-bash 默认开，单独安装的 fl-bash 默认关，两边的简介各写各的。）
//   plugins/flash-sh/NOTICE、THIRD_PARTY_LICENSE*      → vendor/win32-x64/（exe 的第三方许可，随 exe 再分发必须带）
// 都是逐字节复制（git 里相同内容只存一份 blob，不额外占仓库体积）。
//   node scripts/sync-fl-bash.mjs           同步
//   node scripts/sync-fl-bash.mjs --check   只校验是否一致（CI / verify 用）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'plugins', 'flash-sh');
export const PAIRS = [
  ['lib/index.js', 'lib/fl-bash.js'],
  ['lib/fl-bash/env.js', 'lib/fl-bash/env.js'],
  ['lib/fl-bash/jobs.js', 'lib/fl-bash/jobs.js'],
  ['lib/fl-bash/monitor.js', 'lib/fl-bash/monitor.js'],
  ['lib/fl-bash/approval-ui.js', 'lib/fl-bash/approval-ui.js'],
  ['lib/fl-bash/spill.js', 'lib/fl-bash/spill.js'],
  ['lib/fl-bash/runtime-bin.js', 'lib/fl-bash/runtime-bin.js'],
  ['lib/fl-bash/standby.js', 'lib/fl-bash/standby.js'],
  ['lib/fl-bash/coordinator.js', 'lib/fl-bash/coordinator.js'],
  ['vendor/win32-x64/flash-sh.exe', 'vendor/win32-x64/flash-sh.exe'],
  ['vendor/win32-x64/flash-sh.exe.sha256', 'vendor/win32-x64/flash-sh.exe.sha256'],
  // exe 静态链接了第三方 crate（MIT / Apache-2.0 / Unicode-3.0 等）：随 exe 再分发时必须带上许可清单与全文
  ['NOTICE', 'vendor/win32-x64/NOTICE'],
  ['THIRD_PARTY_LICENSES.md', 'vendor/win32-x64/THIRD_PARTY_LICENSES.md'],
  ['THIRD_PARTY_LICENSE_TEXTS.txt', 'vendor/win32-x64/THIRD_PARTY_LICENSE_TEXTS.txt'],
];
export function syncFlBash({ checkOnly = false } = {}) {
  let bad = 0;
  // 校验 plugins/flash-sh/lib/（顶层）与 lib/fl-bash/ 下没有漏登记到 PAIRS 的 .js 源文件
  const listed = new Set(PAIRS.map(([from]) => from));
  for (const [subRel, dirPath] of [
    ['lib/', path.join(src, 'lib')],
    ['lib/fl-bash/', path.join(src, 'lib', 'fl-bash')],
  ]) {
    if (!fs.existsSync(dirPath)) continue;
    for (const ent of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.js')) continue;
      const rel = subRel + ent.name;
      if (!listed.has(rel)) {
        console.error('✖ plugins/flash-sh/' + rel + ' 未登记到 scripts/sync-fl-bash.mjs 的 PAIRS');
        bad++;
      }
    }
  }
  for (const [from, to] of PAIRS) {
    const a = path.join(src, from);
    const b = path.join(root, to);
    if (!fs.existsSync(a)) { console.error('✖ 缺源文件 plugins/flash-sh/' + from); bad++; continue; }
    const buf = fs.readFileSync(a);
    const same = fs.existsSync(b) && Buffer.compare(buf, fs.readFileSync(b)) === 0;
    if (same) { if (checkOnly) console.log('✓ ' + to + ' 与 plugins/flash-sh/' + from + ' 一致'); continue; }
    if (checkOnly) { console.error('✖ ' + to + ' 与 plugins/flash-sh/' + from + ' 不一致 —— 请运行: node scripts/sync-fl-bash.mjs'); bad++; continue; }
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.writeFileSync(b, buf);
    console.log('✓ 已同步 ' + to + '（' + buf.length + ' 字节）');
  }
  if (bad) process.exit(1);
  if (checkOnly) console.log('✓ fl-bash 随包副本与 plugins/flash-sh 一致');
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  syncFlBash({ checkOnly: process.argv.includes('--check') });
}
