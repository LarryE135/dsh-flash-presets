// Desktop 0.2.2-rc.2 的 renderCrashReport 格式。只输出白名单字段，不回显原文或文件名。
import fs from 'node:fs';

const MAX_BYTES = 2 * 1024 * 1024;

function parseExitCode(error) {
  // 只识别 Desktop 外层错误的首行，避免把 stderr 中另一条日志当作本次退出码。
  const match = /^Error: dsh desktop host exited with (-?\d{1,10})(?=:|\n|$)/.exec(error);
  if (!match) return null;
  const code = Number(match[1]);
  if (code < -0x80000000 || code > 0xffffffff) return null;
  const unsigned = code >>> 0;
  return {
    unsigned,
    signed: unsigned | 0,
    hex: '0x' + unsigned.toString(16).toUpperCase().padStart(8, '0'),
  };
}

// 仅按 Desktop renderCrashReport 的已知顶层段落标题切分，避免异常正文内嵌的 `--- ... ---` 行提前截断宿主诊断段。
const KNOWN_SECTION_RE = /^--- (error|host diagnostic \(as reported by the Host process\)|renderer console(?: \([^)\n]+\))?|auxiliary diagnostics|recent actions(?: \([^)\n]+\))?|breadcrumbs(?: \([^)\n]+\))?|user actions(?: \([^)\n]+\))?|renderer logs(?: \([^)\n]+\))?|main console(?: \([^)\n]+\))?|main logs(?: \([^)\n]+\))?|host logs(?: \([^)\n]+\))?|environment|system info|process info) ---$/m;

export function summarizeDesktopCrash(report) {
  // error 之后可能直接是 renderer console。即使其内容看起来像宿主异常也不采集。
  const [header, first, error, next, detail] = report.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    .split(KNOWN_SECTION_RE);
  if (!/^source: host$/m.test(header) || first !== 'error' || !error?.trim()) return null;
  const diagnostic = next === 'host diagnostic (as reported by the Host process)' ? detail?.trim() : '';
  const host = error + '\n' + (diagnostic || '');
  return {
    phase: /^phase: (startup|running)$/m.exec(header)?.[1] ?? null,
    exitCode: parseExitCode(error.trim()),
    hasHostDiagnostic: Boolean(diagnostic),
    markers: {
      aliasNotice: /\[preset-alias\] (?:注意：)?[\w.-]+ 的规则与 [\w.-]+ 不同/.test(host),
      aliasWarning: /\[preset-alias\] (?:缺少必需入口|自检失败|安装失败|inject 失败|外部映射文件解析失败|DSH_FLASH_PRESETS_ALIAS_EXTRA)/.test(host),
      fatalError: /FATAL ERROR:/.test(host),
      heapOutOfMemory: /heap out of memory/i.test(host),
      overlayParseError: /failed to parse overlay/i.test(host),
    },
  };
}

export function reportDesktopCrash(args) {
  let filePath = null;
  if (args.length === 2 && args[0] === '--crash-log' && args[1] && !args[1].startsWith('--')) {
    filePath = args[1];
  } else if (args.length === 1 && typeof args[0] === 'string' && args[0].startsWith('--crash-log=')) {
    const v = args[0].slice('--crash-log='.length);
    if (v && !v.startsWith('--')) filePath = v;
  }
  if (!filePath) {
    console.error('Usage: node scripts/diag-preset-load.mjs --crash-log <crash-*-host.log>');
    return 1;
  }
  let summary;
  try {
    const file = fs.statSync(filePath);
    if (!file.isFile() || file.size > MAX_BYTES) {
      console.error('Expected one regular Desktop host log file up to 2 MiB.');
      return 1;
    }
    summary = summarizeDesktopCrash(fs.readFileSync(filePath, 'utf8'));
  } catch {
    // Node 的文件系统异常包含用户路径。
    console.error('Could not read the specified Desktop host log.');
    return 1;
  }
  if (!summary) {
    console.error('Unrecognized Desktop host report. Expected source: host and an error section.');
    return 1;
  }
  console.log(JSON.stringify(summary, null, 2));
  return 0;
}
