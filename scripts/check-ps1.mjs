#!/usr/bin/env node
// 在没装 pwsh 的机器上对 Windows 安装/发布脚本做静态审查（CI 里三平台都会跑）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
let failed = 0;
const check = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };

const ps1 = read(path.join(here, 'install.ps1'));
const pub = read(path.join(here, 'publish.ps1'));
check(ps1 !== null, 'scripts/install.ps1 存在');
check(pub !== null, 'scripts/publish.ps1 存在');

// 预设名单必须与 presets/ 实际出货一致
const allPresetFiles = fs.readdirSync(path.join(repo, 'presets'))
  .filter(f => f.endsWith('.patch.yml')).map(f => f.replace('.patch.yml', '')).sort();
// 变体预设（如 flash-lean-ptc-v3-1-high / -max）是稳定版的实验分支，不参与"最新"判定：
// 否则每加一个变体，都被迫改安装器默认 —— 那是行为变更，不是加变体该付的代价。
const VARIANT = /-v\d+-\d+(-[a-z0-9]+)*$/;   // -v3-1 / -v3-1-high / -v3-1-max 都算变体
const presetFiles = allPresetFiles.filter(f => !VARIANT.test(f));
const listMatch = (ps1 || '').match(/\$Presets\s*=\s*@\(([^)]*)\)/);
const presetList = listMatch ? listMatch[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')) : [];
const listed = presetList.slice().sort();
// 0.2.7 起 id 与历史对齐（13 条 = flash-lean-ptc-v3，3 条 = -balance），默认装第一个，
// 因此这里断言「名单是 presets/ 子集」+「默认项是真实预设」+「自检提示指向默认项」。
const knownFiles = allPresetFiles.slice().sort();   // 子集校验用全集，变体也可以被显式安装
const defaultPreset = presetList[0] ?? '';
check(listed.length > 0 && listed.every(id => knownFiles.includes(id)),
      'install.ps1 预设名单是 presets/ 的子集（' + (listed.join(', ') || '未解析到') + '）');
check(knownFiles.includes(defaultPreset), 'install.ps1 默认安装 ' + (defaultPreset || '(未解析)') + ' 是真实预设');
check((ps1 || '').includes('id: preset-' + defaultPreset), 'install.ps1 自检 id 指向默认预设 ' + defaultPreset);

// 旧版目录式：0.2.6 移除 presets/legacy-0.1.5 后，缺目录必须明确报错（exit 3），不能静默跳过
// 注意：不能写成 [^}]*，因为提示文案里的变量占位符自带一个右花括号
check(/-not \(Test-Path -LiteralPath \$src\)\)[\s\S]{0,300}?exit 3/.test(ps1 || ''),
      'install.ps1 的 legacy 分支：缺目录时 exit 3（明确拒绝）');
// P3-8：路径含 [ ] 通配符（如用户名含方括号）时必须用 -LiteralPath（同时覆盖 install.ps1 与 publish.ps1）
check(!/\bTest-Path\s+(?!-LiteralPath\b)/.test(ps1 || '')
      && !/\bSelect-String\s+-Path\b/.test(ps1 || '')
      && !/\bGet-ChildItem\s+-Path\b/.test(ps1 || ''),
      'install.ps1 文件操作全部使用 -LiteralPath（防路径含 [ ] 被当成通配符）');
check(!/\bTest-Path\s+(?!-LiteralPath\b)/.test(pub || '')
      && !/\bSelect-String\s+-Path\b/.test(pub || '')
      && !/\bGet-ChildItem\s+-Path\b/.test(pub || ''),
      'publish.ps1 文件操作全部使用 -LiteralPath（防路径含 [ ] 被当成通配符）');

// 卸载 / 重复安装路径仍在
check(/Uninstall-Legacy/.test(ps1 || ''), 'install.ps1 保留 legacy 卸载分支');

// 卸载必须撤运行时覆盖（第三轮审计 R2-1：bash 版修了、ps1 只改了文案，静态检查当时没抓到）
check(/function Revert-Runtime[\s\S]{0,800}?tune-runtime[\s\S]{0,200}?--revert/.test(ps1 || ''),
      'install.ps1 的 Revert-Runtime 会调 tune-runtime --revert');
// -DshHome 必须同步到 $env:DSH_HOME：tune-runtime 读的是环境变量，不同步就会把
// ptc-runtime 覆盖写进真实用户目录（第四轮审计发现，CI 的 -WithRuntime 用例抓到）。
check(/\$env:DSH_HOME\s*=\s*\$DshHome/.test(ps1 || ''),
      'install.ps1 把 -DshHome 同步到 $env:DSH_HOME（子进程才写对目录）');
check(/function Uninstall-Modern[\s\S]{0,400}?Revert-Runtime/.test(ps1 || ''),
      'install.ps1 卸载时先撤运行时覆盖再删托管块');
// R2-2：tune-runtime 只认 --profile，传 PowerShell 的 -Profile 会被静默忽略
check(!/tune-runtime\.mjs\s+--\w+\s+-Profile/.test(ps1 || ''),
      'install.ps1 没有把 PowerShell 的 -Profile 传给 tune-runtime');

// Windows PowerShell 5.1 对无 BOM 的 .ps1 会按系统 ANSI(GBK) 解码 → 中文全乱码
// 同时检查 PowerShell 变量大小写冲突（变量名不区分大小写，如 $Repo 与 $repo 会互相覆盖）
for (const [label, p] of [
  ['install.ps1', path.join(here, 'install.ps1')],
  ['publish.ps1', path.join(here, 'publish.ps1')],
  ['plugins/flash-sh/scripts/check-flash-sh.ps1', path.join(repo, 'plugins', 'flash-sh', 'scripts', 'check-flash-sh.ps1')],
]) {
  const buf = fs.readFileSync(p);
  check(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, label + ' 带 UTF-8 BOM（5.1 中文不乱码）');
  const stripped = buf.toString('utf8')
    .replace(/<#[\s\S]*?#>/g, '')
    .replace(/^\s*#.*$/gm, '')
    .replace(/'(?:[^']|'')*'/g, '');
  const vars = new Map();
  for (const m of stripped.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)\b(?!:)/g)) {
    const lo = m[1].toLowerCase();
    if (!vars.has(lo)) vars.set(lo, new Set());
    vars.get(lo).add(m[1]);
  }
  const clashes = [...vars.entries()].filter(([, s]) => s.size > 1).map(([, s]) => [...s].join(' vs '));
  check(clashes.length === 0, label + ' 无大小写冲突的 PowerShell 变量' + (clashes.length ? '（发现 ' + clashes.join(', ') + '）' : ''));
}

// 文案：不得再出现已删除的非 PTC 预设名
const stale = ['「Flash 精简（', 'flash-lean.patch.yml', 'flash-lean-ptc.patch.yml'];
const staleHits = stale.filter(x => (ps1 || "").includes(x));
check(staleHits.length === 0, 'install.ps1 未宣传已删除的预设' + (staleHits.length ? '（发现 ' + staleHits.join(', ') + '）' : ''));

// publish.ps1：tag 不得硬编码，且必须有不存在的守卫
const hardcoded = /\$Tag\s*=\s*'v1\./.test(pub || '');
check(!hardcoded, 'publish.ps1 未硬编码 1.x 标签');
check(/当前版本：/.test(pub || ''), 'publish.ps1 从 README 解析版本');
check(/git rev-parse -q --verify/.test(pub || '') && /throw/.test(pub || ''),
      'publish.ps1 对不存在的标签会报错退出');

// 行尾规范：shell/node 走 LF；.ps1 同样走 LF（PowerShell 5.1/7 都能读，且声明与实际必须一致）
const ga = read(path.join(repo, '.gitattributes')) || '';
check(/\*\.sh[^\n]*eol=lf/.test(ga), '.gitattributes 仍把 *.sh 钉为 LF');
check(/\*\.ps1[^\n]*eol=lf/.test(ga), '.gitattributes 把 *.ps1 钉为 LF（声明须与实际一致）');

// 两个安装器的完成文案必须逐字提到同一批预设（防单侧漂移）
const sh = read(path.join(here, 'install.sh')) || '';
// 显示名口径：0.2.9 起为「精简·PTC v3（lean-v3）」/「精简·PTC v3 balance」；正则按「精简·PTC」前缀取，
// 兼容旧文案里的「轻量PTC-v3」，避免包名改名后这条一致性断言静默失效。
const listOf = s => (s.match(/(?:精简·PTC|轻量PTC)[^「」，、/\n]*/g) || [])
  .map(x => x.trim().replace(/[。，、'"”’\s]+$/, ''));
const shNames = listOf(sh);
const psNames = listOf(ps1 || '');
const uniq = a => [...new Set(a)].sort();
check(uniq(shNames).length > 0 && JSON.stringify(uniq(shNames)) === JSON.stringify(uniq(psNames)),
      '两个安装器的完成文案一致（' + (uniq(shNames).join(', ') || '未解析到') + '）');

// 帮助入口：两个安装器都要有，且 install.ps1 的帮助段要早于任何副作用
const shHelp = /--help\)/.test(sh);
const psHelp = /\[switch\]\s+\$Help/.test(ps1 || '') && /if \(\$Help\)/.test(ps1 || '');
check(shHelp && psHelp, '两个安装器都提供帮助入口（sh: --help / ps1: -Help）');

console.log('\n' + (failed ? 'check-ps1：' + failed + ' 项未通过。' : 'check-ps1：全部通过（pwsh 侧仅静态审查）'));
process.exit(failed ? 1 : 0);
