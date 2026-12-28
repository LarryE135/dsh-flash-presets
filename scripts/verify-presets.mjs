#!/usr/bin/env node
// 预设结构、取值、行尾与文档链接检查（支持 --repo-only / --all）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePlatformTags } from './platform-tags.mjs';

// 必须用 fileURLToPath，避免 Windows 下 URL.pathname 生成 /D:/...
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');

const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const profile = process.env.DSH_PROFILE || 'web';
const patchFile = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml');
const legacyRoot = path.join(dshHome, '.agent-presets');

const ARGV = process.argv.slice(2);
const repoOnly = ARGV.includes('--repo-only');
const requireAll = ARGV.includes('--all');

const EXPECT = {
  'flash-lean-ptc-v3-5': { rules: 13, ptc: true, hybrid: true, order: 27, thr: '0.25', retain: '20000' },
  'flash-lean-ptc-v3-5-balance': { rules: 4, ptc: true, hybrid: true, bundleOnly: true, order: 30, thr: '0.35', retain: '20000' },
};
const thrPattern = (thr) => {
  const forms = [...new Set([String(thr), String(Number(thr))])].map((s) => s.replace('.', '\\.'));
  return '(?:' + forms.join('|') + ')';
};
const BEGIN = '# >>> dsh-flash-presets: managed block (0.1.7+ plugin-row presets) >>>';
const END = '# <<< dsh-flash-presets: managed block <<<';

let failed = 0;
const check = (cond, msg, detail) => {
  console.log((cond ? '  ✓ ' : '  ✖ ') + msg + (!cond && detail ? '（' + detail + '）' : ''));
  if (!cond) failed++;
};
const read = p => (fs.existsSync(p) && fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null);
const listScripts = () => (fs.existsSync(here) ? fs.readdirSync(here) : []);

console.log('平台: ' + process.platform + ' / node ' + process.versions.node);
console.log('DSH_HOME: ' + dshHome + '    profile: ' + profile);

// ── A. 仓库层 ────────────────────────────────────────────────────────────────
if (fs.existsSync(path.join(repo, 'presets'))) {
  console.log('\n[仓库]');
  for (const [name, exp] of Object.entries(EXPECT)) {
    const fileName = exp.file ?? name + '.patch.yml';
    const modern = path.join(repo, 'presets', fileName);
    check(read(modern) !== null && fs.statSync(modern).size > 5000,
          'presets/' + fileName + '（0.1.7+ 插件行式，>5 KB）');
    const text = read(modern) || '';
    check(!/\/(home|Users)\/[^ ]*\/|[A-Za-z]:\\/.test(text), fileName + ' 不含本机绝对路径');
    check(new RegExp('^- insert:$', 'm').test(text), fileName + ' 含行首 - insert: 条目');
  }

  // DSH system-prompt 严格插值，只允许已注册变量 provider / model
  const PROMPT_VARS = new Set(['provider', 'model']);
  for (const f of ['presets/flash-lean-ptc-v3-5.patch.yml',
                   'presets/flash-lean-ptc-v3-5-balance.patch.yml',
                   'cordis.patch.yml',]) {
    const text = read(path.join(repo, f));
    if (text === null) continue;
    const used = [...text.matchAll(/\{\{([a-z_][a-z0-9_]*)\}\}/g)].map(m => m[1]);
    const bad = [...new Set(used)].filter(v => !PROMPT_VARS.has(v));
    check(bad.length === 0, f + ' 未使用未注册的提示词变量'
          + (bad.length ? '（发现 ' + bad.map(v => '{{' + v + '}}').join(' ') + '）' : ''));
  }

  for (const s of ['install.sh', 'install.ps1', 'merge-presets.mjs',
                   'verify-presets.mjs', 'verify-yaml.mjs']) {
    check(fs.existsSync(path.join(here, s)), 'scripts/' + s + ' 存在');
  }
  // 发布脚本只在仓库里（npm 包里没有它们，它们会改 tag / 建 release）：从装出来的包跑这一套时不该报错。
  if (fs.existsSync(path.join(repo, '.git'))) {
    for (const s of ['publish.sh', 'publish.ps1']) {
      check(fs.existsSync(path.join(here, s)), 'scripts/' + s + ' 存在');
    }
  }
  const merge = read(path.join(here, 'merge-presets.mjs')) || '';
  check(/- insert:/.test(merge), 'merge-presets.mjs 会读取预设的 insert 条目');
  const sh = read(path.join(here, 'install.sh')) || '';
  const ps = read(path.join(here, 'install.ps1')) || '';
  check(/merge-presets\.mjs/.test(sh), 'install.sh 调用共享合并实现');
  check(/merge-presets\.mjs/.test(ps), 'install.ps1 调用共享合并实现');
  check(/legacy-0\.1\.5/.test(sh) && /legacy-0\.1\.5/.test(ps), '两个安装器的旧版入口都指向 presets/legacy-0.1.5');
  check(/exit 3/.test(sh) && /exit 3/.test(ps), '旧版入口在 0.2.6 起明确报错（exit 3），不静默跳过');
  check(/--uninstall/.test(sh) && /Uninstall/.test(ps), '两个安装器都支持卸载');

  const readme = read(path.join(repo, 'README.md')) || '';
  // 版本号以 package.json 为唯一事实来源，避免每次发版都要改两处（2026-10-24 审计）
  const pkgVersion = JSON.parse(read(path.join(repo, 'package.json')) || '{}').version || '';
  check(pkgVersion !== '' && new RegExp('当前版本：v' + pkgVersion.replace(/\./g, '\\.')).test(readme),
        'README 当前版本标注与 package.json 一致（v' + pkgVersion + '）');
  check(/0\.1\.7/.test(readme), 'README 说明 0.1.7 的预设机制变化');

  // 换设备才会炸的回归：ESM 路径、bash-only 安装器、CRLF 检出
  const mjs = listScripts().filter(f => f.endsWith('.mjs'));
  const stripComments = src => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const badPattern = new RegExp('import\\.meta\\.url\\)\\.' + 'path' + 'name');
  const badUrl = mjs.filter(f => badPattern.test(stripComments(read(path.join(here, f)) || '')));
  check(badUrl.length === 0, '脚本未用 URL.pathname 拼路径（Windows 上会得到 /D:/…）'
        + (badUrl.length ? '：' + badUrl.join(', ') : ''));
  check(mjs.some(f => /fileURLToPath/.test(read(path.join(here, f)) || '')), '脚本使用 node:url 的 fileURLToPath');
  // macOS 自带 bash 3.2 会把 `$p（` 里的全角括号吞进变量名（Linux 的 bash 5 不会）→
  // 变量后面直接跟非 ASCII 字符时必须写成 ${p}，否则旧版 bash 报 "unbound variable"。
  for (const f of ['install.sh', 'install.ps1']) {
    const text = read(path.join(here, f)) || '';
    const hits = text.match(/\$[A-Za-z_][A-Za-z0-9_]*(?=[^\x00-\x7f])/g) || [];
    check(hits.length === 0, f + ' 的变量在非 ASCII 字符前都加了花括号'
          + (hits.length ? '（发现 ' + hits.slice(0, 3).join(', ') + '）' : ''));
  }
  const ga = read(path.join(repo, '.gitattributes')) || '';
  check(/\*\.sh[^\n]*eol=lf/.test(ga), '.gitattributes 把 *.sh 钉为 LF');
  check(/\.mjs/.test(ga) && /\.yml/.test(ga), '.gitattributes 覆盖 .mjs / .yml');
}

// ── A2. 仓库层取值断言 ───────────────────────────────────────────────────────
console.log('\n[仓库层取值]');
for (const [name, exp] of Object.entries(EXPECT)) {
  const file = path.join(repo, 'presets', exp.file ?? name + '.patch.yml');
  const text = read(file);
  check(text !== null, name + ' 预设文件存在');
  if (text === null) continue;
  check(new RegExp('^\\s*- id: preset-' + name + '$', 'm').test(text), '插入行 preset-' + name);
  check(new RegExp('^\\s*id: ' + name + '$', 'm').test(text), 'config.id = ' + name);
  check(new RegExp('^\\s*order: ' + exp.order + '$', 'm').test(text), 'order = ' + exp.order);
  const nums = [...text.matchAll(/^\s+(\d+)\. /gm)].map(m => Number(m[1]));
  check(nums.length === exp.rules, '规则条数 ' + nums.length + '（期望 ' + exp.rules + '）');
  const literal = resolvePlatformTags(text, process.platform, {});
  check(new RegExp('^\\s*thresholdRatio: ' + thrPattern(exp.thr) + '$', 'm').test(literal), '压缩阈值（默认 ' + exp.thr + '，支持三档/环境变量覆写）');
  check(new RegExp('^\\s*retainTokens: ' + exp.retain + '$', 'm').test(literal), '保留预算（默认 ' + exp.retain + '，支持环境变量覆写）');
  check(/thresholdChars: 8192/.test(text) && /headChars: 4096/.test(text) && /tailChars: 1024/.test(text), '裁剪阈值 8192/4096/1024');
  check(/id: tool-workflow\r?\n\s+name: '@deepseek-ai\/dsh-tool-workflow'\r?\n\s+disabled: true/.test(text), 'tool-workflow 已停用');
  check(exp.hybrid ? /name: 'dsh-flash-presets\/hybrid'/.test(text) : /mode: ptc/.test(text),
        exp.hybrid ? '自适应混合展示层 dsh-flash-presets/hybrid' : 'PTC 展示层 mode: ptc');
}

// ── A3. 行尾与文档链接 ───────────────────────────────────────────────────────
const attrText = read(path.join(repo, '.gitattributes')) || '';
const attrRules = [];
for (const line of attrText.split(/\r?\n/)) {
  const m = /^\s*(\S+)\s+(.+)$/.exec(line);
  if (!m || m[1].startsWith('#')) continue;
  const eolM = /\beol=(lf|crlf)\b/.exec(m[2]);
  attrRules.push({ pattern: m[1], eol: eolM ? eolM[1] : null, unsetText: /(^|\s)-text(\s|$)/.test(m[2]), index: attrRules.length });
}
const globToRe = (p) => new RegExp('^' + p.split('**').map((seg) => seg.split('*').map((s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
// 优先级：通配全仓库 '*' (0) < 扩展名通配 '*.sh' (1) < 字面文件名 'Makefile' 或带目录通配 (2) < 含 '**' 路径规则 (3) < 精确相对路径 'a/b' (4)
const specificity = (p) => (p === '*' ? 0 : p.includes('**') ? 3 : p.includes('/') ? (p.includes('*') ? 2 : 4) : (p.includes('*') ? 1 : 2));
const effectiveEol = (rel, name) => {
  const posix = rel.split(path.sep).join('/');
  let best = null;
  for (const r of attrRules) {
    const pat = r.pattern.replace(/^\//, '');
    const hit = r.pattern === '*' ? true : r.pattern.includes('/') ? globToRe(pat).test(posix) : matches(r.pattern, name);
    if (!hit) continue;
    const score = specificity(r.pattern);
    if (!best || score > best.score || (score === best.score && r.index > best.index)) best = { ...r, score };
  }
  if (!best || best.unsetText) return null; // -text：按字节保留，不参与行尾断言
  return best.eol;
};
const matches = (pattern, name) => (pattern === '*' ? true : pattern.includes('*') ? globToRe(pattern).test(name) : name === pattern);
const lfViolations = [];
const crlfViolations = [];
// 只扫"该进仓库的文本文件"：构建产物（dist/）、缓存与二进制归档不参与行尾判断，
// 否则一个本地打包出来的 .zip 就会让 eol=lf 断言误报（2026-10-30 审计发现）。
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.cache']);
const SKIP_EXT = /\.(exe|dll|so|dylib|zip|gz|tgz|png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|mp4)$/i;
const walkRepo = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walkRepo(full); continue; }
    if (SKIP_EXT.test(entry.name)) continue;
    const rel = path.relative(repo, full);
    const buf = fs.readFileSync(full);
    const eol = effectiveEol(rel, entry.name);
    if (eol === "lf" && buf.includes(13)) lfViolations.push(rel);
    if (eol === "crlf" && /(?<!\r)\n/.test(buf.toString('utf8'))) crlfViolations.push(rel);
  }
};
walkRepo(repo);
check(lfViolations.length === 0, 'eol=lf 的文件无 CRLF' + (lfViolations.length ? '（' + lfViolations.slice(0, 3).join(', ') + '）' : ''));
check(crlfViolations.length === 0, 'eol=crlf 的文件确实是 CRLF' + (crlfViolations.length ? '（' + crlfViolations.slice(0, 3).join(', ') + '）' : ''));

const mdFiles = (() => {
  const out = [];
  const collectMd = (dir, depth = 0) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && (e.name === 'docs' || e.name === 'marketplace' || e.name === 'plugins')) collectMd(full, depth + 1);
        else if (depth > 0 && depth < 3 && e.name !== 'test' && e.name !== 'vendor') collectMd(full, depth + 1);
      } else if (e.isFile() && e.name.endsWith('.md')) {
        out.push(path.relative(repo, full).split(path.sep).join('/'));
      }
    }
  };
  collectMd(repo, 0);
  return out;
})();
// 保留各语言的字母、组合标记和数字，支持中文及西里尔字母标题。
const slug = (s) => s.trim().toLowerCase()
  .replace(/[`*_~]/g, '')
  .replace(/[^\p{L}\p{M}\p{N} -]/gu, '')
  .replace(/ /g, '-');
const anchorsOf = (rel) => {
  const full = path.join(repo, rel);
  if (!fs.existsSync(full)) return new Set();
  const out = new Set();
  let inFence = false;
  for (const rawLine of fs.readFileSync(full, 'utf8').split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(rawLine)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.*)$/.exec(rawLine);
    if (m) out.add(slug(m[2]));
  }
  return out;
};
const isGitCheckout = fs.existsSync(path.join(repo, '.git'));
const SELF_GH_RE = /^https:\/\/github\.com\/LarryE135\/dsh-flash-presets\/(?:blob|tree|raw)\/main\/(.+)$/;
const brokenLinks = [];
const brokenAnchors = [];
for (const rel of mdFiles) {
  const full = path.join(repo, rel);
  if (!fs.existsSync(full)) continue;
  const body = fs.readFileSync(full, 'utf8');
  const own = anchorsOf(rel);
  // README 顶部的语言切换与章节导航使用 HTML 链接。
  for (const m of body.matchAll(/\]\(([^)\s]+)\)|<a\b[^>]*?\bhref=["']([^"']+)["']/gi)) {
    const target = m[1] || m[2];
    if (/^(https?:|mailto:)/.test(target)) {
      // 校验指向本仓库 main 分支的自链接，避免删改文档后留下 404 死链（Audit 8）
      const selfM = isGitCheckout ? SELF_GH_RE.exec(target) : null;
      if (selfM) {
        const [rawSub, hash] = selfM[1].split('#');
        let decoded = rawSub;
        try { decoded = decodeURIComponent(rawSub); } catch {}
        const targetAbs = path.resolve(repo, decoded);
        const relNorm = path.relative(repo, targetAbs).split(path.sep).join('/');
        if (relNorm.startsWith('..') || !fs.existsSync(targetAbs)) {
          brokenLinks.push(rel + ' -> ' + target);
        } else if (hash && decoded.endsWith('.md')) {
          let decHash = hash;
          try { decHash = decodeURIComponent(hash); } catch {}
          if (!anchorsOf(relNorm).has(decHash)) brokenAnchors.push(rel + ' -> ' + target);
        }
      }
      continue;
    }
    if (target.startsWith('#')) {
      let want = target.slice(1);
      try { want = decodeURIComponent(want); } catch {}
      if (want && !own.has(want)) brokenAnchors.push(rel + ' -> ' + target);
      continue;
    }
    const [clean, hash] = target.split('#');
    if (!clean) continue;
    let decodedClean = clean;
    try { decodedClean = decodeURIComponent(clean); } catch {}
    const resolvedTarget = path.resolve(path.dirname(full), decodedClean);
    if (!fs.existsSync(resolvedTarget)) { brokenLinks.push(rel + ' -> ' + target); continue; }
    if (hash && decodedClean.endsWith('.md')) {
      let decHash = hash;
      try { decHash = decodeURIComponent(hash); } catch {}
      const targetRel = path.relative(repo, resolvedTarget).split(path.sep).join('/');
      if (!targetRel.startsWith('..') && !anchorsOf(targetRel).has(decHash)) brokenAnchors.push(rel + ' -> ' + target);
    }
  }
}
check(brokenLinks.length === 0, '文档内相对链接都指向存在的文件' + (brokenLinks.length ? '（' + brokenLinks.slice(0, 3).join('; ') + '）' : ''));
check(brokenAnchors.length === 0, '文档内 Markdown 和 HTML 锚点均指向存在的标题' + (brokenAnchors.length ? '（' + brokenAnchors.slice(0, 3).join('; ') + '）' : ''));

// ── B. 安装层（--repo-only 时整段跳过）────────────────────────────────────────
if (!repoOnly) {
const modernInstalled = fs.existsSync(patchFile);
const legacyInstalled = fs.existsSync(legacyRoot);
// 插件卡安装（dsh plugin add dsh-flash-presets）：预设行由组合包提供，profile 补丁里没有托管块、也没有预设切片。
// 与 doctor [2] 同一判据：profile 的 package.json 里 dsh.profile.bundles 含本包。
const bundleInstalled = (() => {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(dshHome, 'profiles', profile, 'package.json'), 'utf8'));
    return ((pj.dsh && pj.dsh.profile && pj.dsh.profile.bundles) || []).includes('dsh-flash-presets');
  } catch { return false; }
})();
const patchText = modernInstalled ? (read(patchFile) || '') : '';
const scriptBlock = patchText.includes(BEGIN) && patchText.includes(END);
console.log('\n[安装] 检测到: '
  + (modernInstalled && (scriptBlock || !bundleInstalled) ? '插件行式（' + patchFile + '）'
    : bundleInstalled ? '插件卡（组合包 dsh-flash-presets）'
    : legacyInstalled ? '旧版目录式（' + legacyRoot + '）' : '未安装'));

if (bundleInstalled && !scriptBlock) {
  // 托管块与 PTC 展示层两项只对脚本安装有意义；插件卡的安装层交给 doctor / dump-config 校验，这里不判失败。
  console.log('  插件卡安装：安装层（预设行、PTC 展示层）由 doctor 与 dsh dump-config 校验，本脚本跳过托管块相关检查');
} else if (modernInstalled) {
  const text = patchText.replace(/\r\n/g, '\n');
  check(text.includes(BEGIN) && text.includes(END), 'profile 补丁里有托管块标记');
  const block = text.includes(BEGIN) && text.includes(END)
    ? text.slice(text.indexOf(BEGIN), text.indexOf(END) + END.length)
    : text;
  // 在整份补丁里定位预设切片：托管块只证明安装器跑过，预设行可能由 dsh plugin
  // 合并在块外（实测 profile 里两者可以并存），所以搜索范围是全文而不是块内。
  const sliceOf = n => {
    // 必须按整行精确匹配：preset-flash-lean-ptc-v3 是 preset-flash-lean-ptc-v3-balance 的前缀，
    // 用 indexOf 会落到 -balance 那一行上（0.2.7 加兼容别名时踩过）。
    const m = new RegExp('^([ \\t]*)- id: preset-' + n + '[ \\t]*$', 'm').exec(text);
    if (!m) return '';
    const indent = m[1].length;
    const after = m.index + m[0].length;
    const rest = text.slice(after);
    const lines = rest.split(/\r?\n/);
    let off = 0;
    for (let i = 1; i < lines.length; i++) {
      off += lines[i - 1].length + 1;
      const line = lines[i];
      const t = line.trim();
      if (t === END) return text.slice(m.index, after + off);
      if (t === '' || t.startsWith('#')) continue;
      const ind = line.length - line.trimStart().length;
      if (ind <= indent) return text.slice(m.index, after + off);
    }
    return text.slice(m.index);
  };
  for (const [name, exp] of Object.entries(EXPECT)) {
    const slice = sliceOf(name);
    if (!slice) {
      if (exp.bundleOnly) {
        console.log('\n[' + name + '] 仅组合包提供（脚本安装跳过）');
        continue;
      }
      console.log('\n[' + name + '] 未安装（跳过）');
      if (requireAll) check(false, '预设 ' + name + ' 未安装（--all 要求全部独立预设都在）');
      continue;
    }
    console.log('\n[' + name + '（已安装）]');
    check(new RegExp('^[ \\t]*- id: preset-' + name + '$', 'm').test(slice), '插入行 preset-' + name);
    check(new RegExp('^[ \\t]*id: ' + name + '$', 'm').test(slice), 'config.id = ' + name);
    check(new RegExp('^[ \\t]*order: ' + exp.order + '$', 'm').test(slice), 'order = ' + exp.order);
    const nums = [...slice.matchAll(/^\s+(\d+)\. /gm)].map(m => Number(m[1]));
    check(nums.length >= exp.rules, '规则条数合计 ' + nums.length + '（期望 ≥ ' + exp.rules + '）');
    check(new RegExp('thresholdRatio: (?:' + thrPattern(exp.thr) + '|!!js [^\n]*DSH_FLASH_PRESETS_COMPACTION_RATIO)').test(slice), '压缩阈值 ' + exp.thr);
    check(new RegExp('retainTokens: (?:' + exp.retain + '|!!js [^\n]*DSH_FLASH_PRESETS_COMPACTION_RETAIN)').test(slice), '保留预算 ' + exp.retain);
    check(/thresholdChars: 8192/.test(slice) && /headChars: 4096/.test(slice) && /tailChars: 1024/.test(slice),
          '裁剪阈值保持 8192/4096/1024');
    check(/id: tool-workflow\r?\n\s+name: '@deepseek-ai\/dsh-tool-workflow'\r?\n\s+disabled: true/.test(slice),
          'tool-workflow 已停用');
  }
  const installedSlice = Object.keys(EXPECT).map(sliceOf).join('\n');
  const ptcPreset = /id: tool-presentation/.test(installedSlice) &&
    (/mode: ptc/.test(installedSlice) || installedSlice.includes('@deepseek-ai/dsh-tool-registry-ptc'));
  check(ptcPreset, '宿主原生 PTC 展示层');
  check(!/\/(home|Users)\/[^ ]*\/\.dsh\//.test(installedSlice), '已装预设里未写入本机 DSH_HOME 绝对路径');
} else if (legacyInstalled) {
  check(false, '检测到已停用的旧版目录式安装（' + legacyRoot + '），请升级至插件卡或 0.1.7+ 脚本安装');
} else {
  check(false, '未检测到安装（先运行 scripts/install.sh 或 scripts/install.ps1）');
}
}

// 断言 package.json#files 覆盖全部 presets/*.patch.yml
{
  const repoRoot = path.resolve(here, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const files = pkg.files || [];
  const missing = fs.readdirSync(path.join(repoRoot, 'presets'))
    .filter((n) => n.endsWith('.patch.yml'))
    .filter((n) => !files.includes('presets/' + n));
  check(missing.length === 0, 'package.json files 覆盖全部预设补丁', missing.join(', '));
}

console.log('\n' + (failed ? '校验失败：' + failed + ' 项未通过。' : '校验通过：预设结构与跨平台检查全部通过。'));
process.exit(failed ? 1 : 0);
