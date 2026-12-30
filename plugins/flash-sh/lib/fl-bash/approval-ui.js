/**
 * fl-bash 审批卡展示文案与不可见字符防伪（命令在前，带 displayReason {en, ru, zh}，适配桌面端与 DSH Go 3 行审批卡）。
 */

/** 审批框里命令预览的上限（字符）。 */
export const PREVIEW_MAX_CHARS = 2000;
export const APPROVAL_HEAD_COLS = 72;
export const APPROVAL_LINE_COLS = 50;

/** 2000 字以内原样（转义不可见/Bidi/ESC 字符）；超出时保留首尾两段（默认前 70% + 后 30%），防尾部隐藏追加命令（按 Unicode 码点计，不切断代理对；lang 控制说明语言，默认英文）。 */
export function commandPreview(command, max = PREVIEW_MAX_CHARS, lang = "en") {
  const safe = visibleText(String(command).replace(/\r\n?/g, "\n"));
  const chars = Array.from(safe);
  if (chars.length <= max) return chars.join("");
  if (max < 4) {
    const shown = Math.max(0, max);
    const rest = chars.length - shown;
    const suffix = lang === "zh"
      ? "\n…[另有 " + rest + " 字未显示，共 " + chars.length + " 字]"
      : lang === "ru"
        ? "\n…[не показано ещё " + rest + " симв.; всего " + chars.length + "]"
        : "\n…[" + rest + " more characters not shown; " + chars.length + " in total]";
    return chars.slice(0, shown).join("") + suffix;
  }
  const headLen = Math.ceil(max * 0.7);
  const tailLen = max - headLen;
  const omitted = chars.length - max;
  const notice = lang === "zh"
    ? "\n…[中段 " + omitted + " 字未显示；共 " + chars.length + " 字 — 显示开头和结尾]…\n"
    : lang === "ru"
      ? "\n…[не показано " + omitted + " симв. в середине; всего " + chars.length + " — показаны начало и конец]…\n"
      : "\n…[" + omitted + " middle characters not shown; " + chars.length + " in total — head & tail shown]…\n";
  return chars.slice(0, headLen).join("") + notice + chars.slice(chars.length - tailLen).join("");
}

const WIDE_CHAR = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}\p{Emoji_Presentation}]/u;
// 首行里看不见、会改写显示顺序、或看着像普通空格的字符换成可见的 \uXXXX，免得第一行显示的和实际命令不一样
const INVISIBLE_CHAR = /[\p{Cf}\u0000-\u0009\u000B-\u001F\u007F-\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;
// RTL 字母段后补一个 LRM，防止夹在中间的数字、符号倒序显示
const RTL_RUN = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]+/gu;

const RTL_CHAR = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/** 展示用：不可见字符转义成 \uXXXX，RTL 字母段后补 LRM（commandHead 与第 2 行共用）。 */
export function visibleText(text) {
  return String(text).replace(INVISIBLE_CHAR, (x) => { const cp = x.codePointAt(0), hex = cp.toString(16).toUpperCase(); return cp > 0xFFFF ? "\\u{" + hex + "}" : "\\u" + hex.padStart(4, "0"); }).replace(RTL_RUN, (x) => x + "\u200E");
}

function colsOf(ch) {
  if (/[\p{Mn}\p{Me}\p{Cf}]/u.test(ch)) return 0;
  return WIDE_CHAR.test(ch) ? 2 : 1;
}

/** 按显示宽度截断（宽字符算 2 列），截断时以 … 结尾。 */
export function fitCols(text, max) {
  if (max < 1) return "";
  const chars = Array.from(String(text));
  let w = 0;
  for (let i = 0; i < chars.length; i++) {
    w += colsOf(chars[i]);
    if (w > max) {
      let out = chars.slice(0, i);
      while (out.length > 0 && Array.from(out).reduce((s, c) => s + colsOf(c), 0) > max - 1) out = out.slice(0, -1);
      return out.join("").trimEnd() + "…";
    }
  }
  return chars.join("");
}

/**
 * 审批卡第一行：命令的第一行（不可见字符转义、制表符换空格），超过 maxCols 列截断。
 * 返回 { text, full }：full = 第一行已经原样放下了整条命令（没有多行、没有截断、没有转义）。
 */
export function commandHead(command, lang = "en", maxCols = APPROVAL_HEAD_COLS) {
  const raw = String(command);
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  while (start < lines.length - 1 && lines[start].trim() === "") start++;
  const rawFirst = lines[start];
  // 先将制表符归一成普通空格再折叠连续 4+ 空格，防止用大段空格或 \t 把破坏性命令尾顶出第 1 行截断范围
  const collapsedFirst = rawFirst.replace(/\t/g, " ").replace(/ {4,}/g, " ");
  const first = Array.from(collapsedFirst);
  const extraLines = lines.slice(start + 1).filter((l) => l.trim() !== "").length;
  const zh = lang === "zh";
  const ru = lang === "ru";
  const shown = first.map((c, idx) => {
    if (RTL_CHAR.test(c)) {
      const nextIsRtl = idx + 1 < first.length && RTL_CHAR.test(first[idx + 1]);
      return nextIsRtl ? c : c + "\u200E";
    }
    return visibleText(c);
  });
  const width = (parts) => parts.reduce((s, p) => s + Array.from(p).reduce((t, c) => t + colsOf(c), 0), 0);
  const maxCodePoints = Math.max(maxCols * 2, 64);
  const escaped = collapsedFirst !== rawFirst || shown.some((p, i) => p !== first[i]);
  if (width(shown) <= maxCols && first.length <= maxCodePoints) {
    const text = "$ " + shown.join("").trimEnd();
    if (extraLines === 0) return { text, full: !escaped && start === 0 && shown.join("") === raw };
    const suffix = zh ? " …（另有 " + extraLines + " 行）"
      : ru ? " … (+ещё строк: " + extraLines + ")"
      : " … (+" + extraLines + " more line" + (extraLines > 1 ? "s" : "") + ")";
    return { text: text + suffix, full: false };
  }
  const mk = (n) => extraLines > 0
    ? (zh ? "…（本行另有 " + n + " 字，另有 " + extraLines + " 行）"
      : ru ? "… (+ещё " + n + " симв., +строк: " + extraLines + ")"
      : "… (+" + n + " chars, +" + extraLines + " line" + (extraLines > 1 ? "s" : "") + ")")
    : (zh ? "…（另有 " + n + " 字）"
      : ru ? "… (+ещё " + n + " симв.)"
      : "… (+" + n + " chars)");
  const room = maxCols - width([mk(first.length)]);
  let keep = 0, w = 0;
  while (keep < shown.length && keep < maxCodePoints && w + width([shown[keep]]) <= room) { w += width([shown[keep]]); keep++; }
  return { text: "$ " + shown.slice(0, keep).join("").trimEnd() + mk(first.length - keep), full: false };
}

const PUBLISH_REASON = /^(publishes (\(or unpublishes\) )?a package to a registry|twine upload publishes a package|\S+ \S+ changes a published package|yarn npm tag changes a published package's tags|(npm|pnpm|yarn|bun) pkg (?:(set|delete) changes package\.json scripts|(?:option or )?subcommand uses shell expansion \(could change package\.json scripts \/ bin\))|package-manager (?:option|subcommand) (?:uses|comes from) shell expansion \(could be publish\)|cargo \S+ changes a crate on the registry|(cargo|twine|gem|dotnet) subcommand comes from shell expansion \(could (?:be (?:publish|upload|push)|publish a NuGet package)\)|gem \S+ changes a gem on the registry)/;
const PUBLISH_GH_REASON = /^gh release (\S+ publishes or changes a GitHub release|subcommand cannot be determined)|^gh subcommand comes from shell expansion \(could create a release\)/;
const FEATURE_SHORT = {
  "|": { en: "pipes", ru: "каналы", zh: "管道" },
  ">": { en: "writing files", ru: "запись файлов", zh: "写文件" },
  "&": { en: "background jobs", ru: "фоновые задачи", zh: "后台任务" }
};

/** 每次都问的原因 → 一句短话（{en, ru, zh}）。认不出的原样截断。 */
export function askSummary(reason) {
  const r = String(reason);
  let m;
  if ((m = /^writes to a path other tools run as code or config(?: outside the sandbox)? \((.*)\)$/s.exec(r))) return { en: "writes code/config: " + m[1], ru: "запись кода/конфига: " + m[1], zh: "写代码/配置文件：" + m[1] };
  if (/^writes git config|changes git config/.test(r)) return { en: "changes git config", ru: "меняет конфиг git", zh: "改 git 配置" };
  if (/^git push with a (force|\+refspec)/.test(r)) return { en: "force-push / deletes a remote branch", ru: "force-push / удаление ветки", zh: "强推或删除远端分支" };
  if (/^git (push arguments|options) use shell expansion|^git subcommand comes from shell expansion/.test(r)) return { en: "git args come from variables (may force-push)", ru: "аргументы git из переменных", zh: "git 参数来自变量（可能是强推）" };
  if (PUBLISH_GH_REASON.test(r)) return { en: "publishes / changes a GitHub release", ru: "публикация GitHub Release", zh: "发布或改动 GitHub Release" };
  if (/^writes package-manager config/.test(r)) return { en: "writes package-manager config", ru: "запись конфига пакетного менеджера", zh: "写包管理器配置" };
  if (/^(npm|pnpm|yarn|bun) pkg (?:(set|delete) changes package\.json scripts|(?:option or )?subcommand uses shell expansion \(could change package\.json scripts)/.test(r)) return { en: "changes package.json scripts / bin", ru: "меняет scripts / bin в package.json", zh: "改 package.json 的 scripts / bin" };
  if (PUBLISH_REASON.test(r)) return { en: "publishes or changes a package", ru: "публикация или изменение пакета", zh: "发布或改动已发布的包" };
  if ((m = /^git (\S+) \(destructive, remote or runs other programs\)/.exec(r))) return { en: "git " + m[1] + ": remote, destructive or runs programs", ru: "git " + m[1] + ": опасная или удалённая операция", zh: "git " + m[1] + "：改远端、有破坏性或会运行程序" };
  if (/^recursive\/forced delete/.test(r)) return { en: "recursive or forced delete", ru: "рекурсивное/принудительное удаление", zh: "递归或强制删除" };
  if (/^git (clone|remote \S+|submodule \S+|submodule add \/ set-url|archive --remote) (contacts|brings in content from|points a remote at) a repository given on the command line|^git lfs (fetch|pull) contacts a URL or path given on the command line/.test(r)) return { en: "fetches from an address on the command line", ru: "загрузка по адресу из командной строки", zh: "从命令行给的地址取外部内容" };
  if (/^writes outside the workspace/.test(r)) return { en: "writes outside the workspace", ru: "запись вне рабочей области", zh: "写工作区以外的文件" };
  if (/^working directory is outside the workspace|operates on a directory outside the workspace|^(cd|pushd|popd|chdir) to a directory outside the workspace/.test(r)) return { en: "runs in a directory outside the workspace", ru: "запуск вне рабочей области", zh: "在工作区以外的目录运行" };
  if (/^(cd|pushd|popd|chdir) to a directory that cannot be determined/.test(r)) return { en: "can't tell which directory it runs in", ru: "каталог запуска не определён", zh: "判断不出在哪个目录运行" };
  if (/cannot be determined|written (names|paths) are not visible|names are not visible|extracts an archive|decodes files|member paths/.test(r)) return { en: "can't tell which files it writes", ru: "файлы записи не определены", zh: "判断不出会写哪些文件" };
  if (/^could not analyse|^unbalanced quotes|^no command recognised/.test(r)) return { en: "the command could not be analysed", ru: "команда не разобрана", zh: "命令无法解析" };
  if (/^sed program can run commands or write files/.test(r)) return { en: "sed may run commands or write files", ru: "sed может запускать код или писать", zh: "sed 可能运行命令或写文件" };
  if (/runs another shell|wrapper command|^command substitution|eval executes|trap executes|executes dynamic code|inline code|reads its program from stdin|downloads and runs|runs an arbitrary command|run arbitrary commands|^sed program from a file/.test(r)) return { en: "runs code that can't be checked in advance", ru: "запуск непроверяемого кода", zh: "会运行无法事先检查的代码" };
  if (/assigns PATH|creates a nameref|changes how commands are found/.test(r)) return { en: "changes PATH or how commands are found", ru: "меняет PATH или поиск команд", zh: "改 PATH 或命令查找方式" };
  if (/shell expansion|comes from a variable|indirect expansion|stored in a variable|stored command substitution/.test(r)) return { en: "uses variables that can't be checked in advance", ru: "переменные нельзя проверить заранее", zh: "含无法事先判断的变量展开" };
  if (/^here-document/.test(r)) return { en: "contains a here-document", ru: "есть here-document", zh: "含 here-document（内容无法事先检查）" };
  if (/^find -delete\/-exec\/-fprint/.test(r)) return { en: "find deletes files or runs commands", ru: "find удаляет/запускает", zh: "find 会删除文件或运行命令" };
  if (/^(defines a function|case statement|complex or ambiguous|arithmetic|let |sets |redirection without a target|unusual command name)/.test(r)) return { en: "complex shell syntax", ru: "сложный синтаксис shell", zh: "含函数、case、算术等复杂写法" };
  if ((m = /^(\S+) is always confirmed/.exec(r))) return { en: m[1] + " is always confirmed", ru: m[1] + " подтверждается всегда", zh: m[1] + " 每次都要确认" };
  if (/network share|device path|drive-relative/.test(r)) return { en: "touches a network share or device path", ru: "сетевая папка или устройство", zh: "涉及网络共享或设备路径" };
  return { en: r, ru: "требует подтверждения (см. ниже)", zh: "需要确认（原因见下方英文说明）" };
}

function summarize(reasons, lang) {
  let list = (reasons ?? []).filter(Boolean);
  if (list.some((x) => /^git (push with|push arguments|options use|subcommand comes)/.test(x))) list = list.filter((x) => !/^git push \(destructive/.test(x));
  if (list.length === 0) return lang === "zh" ? "需要确认" : lang === "ru" ? "требуется подтверждение" : "needs confirmation";
  const rank = (r) => /^git (push with|push arguments|options use|subcommand comes)/.test(r) || PUBLISH_REASON.test(r) || PUBLISH_GH_REASON.test(r) ? 0 : /run as code or config/.test(r) ? 1 : /git config/.test(r) ? 2 : 3;
  list = list.map((r, i) => [rank(r), i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  const first = askSummary(list[0])[lang];
  const more = new Set(list).size - 1;
  return more > 0 ? first + (lang === "zh" ? " 等 " + (more + 1) + " 项" : " (+" + more + ")") : first;
}

/**
 * 组出一次审批的 reason 与 displayReason。
 *   kind: "sandbox"（沙箱路线每次都问）| "fallback"（沙箱外分类器审批）| "escalation"（单次沙箱升级）
 *   detail: 原来的完整英文说明（不含命令），接在前三行之后
 */
export function approvalText(input) {
  try { return approvalTextUnsafe(input); } catch (error) {
    const safeCmdLen = Array.from(visibleText(String(input.command).replace(/\r\n?/g, "\n"))).length;
    const omitted = Math.max(0, safeCmdLen - PREVIEW_MAX_CHARS);
    const label = omitted > 0
      ? "Note: command is " + safeCmdLen + " chars total; middle " + omitted + " chars omitted — inspect full command before approving.\nCommand preview (truncated, head & tail):\n"
      : "Command:\n";
    return { reason: visibleText(String(input.detail)) + "\n" + label + commandPreview(input.command) };
  }
}

function scopeItems(scope, lang) {
  const features = (scope?.features ?? []).map((feature) => {
    const at = feature.indexOf("@");
    const base = at > 0 ? feature.slice(0, at) : feature;
    const label = at > 0 && lang === "en" ? base : FEATURE_SHORT[base]?.[lang] ?? base;
    return at > 0 ? feature.slice(at + 1) + " " + label : label;
  });
  return [...(scope?.names ?? []), ...features];
}

function approvalTextUnsafe({ kind, command, detail, reasons, remember, scope, mode, standingMode, requestedMode, justification }) {
  const russianDetail = () => {
    const reasonsRu = (reasons ?? []).map((r) => askSummary(r).ru).filter(Boolean);
    const risks = reasonsRu.join("; ");
    if (kind === "escalation") {
      const base = "Повышение прав песочницы до " + requestedMode + ": " + String(justification ?? "").replace(/\s+/g, " ").trim();
      if (Array.isArray(reasons) && reasons.length > 0) {
        return base + ". fl_bash запускается " + (requestedMode === "danger-full-access" ? "вне" : "внутри") + " песочницы DSH (режим сеанса: " + standingMode + ", в этот раз повышено до " + requestedMode + "), и эта команда подтверждается каждый раз: " + risks + ".";
      }
      return base;
    }
    if (kind === "fallback") {
      const items = remember ? scopeItems(scope, "ru") : [];
      return "fl_bash запускается вне песочницы DSH (режим сеанса: " + (mode ?? "неизвестен") + "). "
        + (remember
          ? "До конца сеанса без повторного запроса будут разрешены " + (items.length ? "следующие команды и операции: " + items.join(", ") : "похожие команды")
            + (scope?.fileTargets ? ". Только для тех же файлов и операций" : "")
            + ". Для опасных команд подтверждение требуется каждый раз."
          : "Для этой команды подтверждение требуется каждый раз.")
        + (risks ? " Причина: " + risks + "." : "");
    }
    if (kind === "sandbox") {
      return "fl_bash запускается " + (mode === "danger-full-access" ? "вне" : "внутри") + " песочницы DSH (режим сеанса: " + standingMode
        + (mode !== standingMode ? ", в этот раз повышено до " + mode : "")
        + "), но эта команда подтверждается каждый раз" + (risks ? ": " + risks : "") + ".";
    }
    return "";
  };
  const make = (lang) => {
    const zh = lang === "zh";
    const ru = lang === "ru";
    const head = commandHead(command, lang);
    let line2, line3;
    if (kind === "escalation") {
      line2 = (zh ? "以 " + requestedMode + " 权限运行：" : ru ? "права " + requestedMode + ": " : "run with " + requestedMode + ": ") + String(justification ?? "").replace(/\s+/g, " ").trim();
      const hasReasons = Array.isArray(reasons) && reasons.length > 0;
      if (hasReasons) {
        const where = requestedMode === "danger-full-access"
          ? (zh ? "在 DSH 沙箱外运行" : ru ? "Запуск вне песочницы DSH" : "Runs outside the DSH sandbox")
          : (zh ? "在 DSH 沙箱内运行" : ru ? "Запуск внутри песочницы DSH" : "Runs inside the DSH sandbox");
        const risk = summarize(reasons, lang);
        line3 = zh
          ? where + "（" + standingMode + "，单次升级到 " + requestedMode + "；另含：" + risk + "）"
          : ru
            ? where + " (" + standingMode + ", разовое повышение до " + requestedMode + "; также: " + risk + ")"
            : where + " (" + standingMode + ", one-time escalation to " + requestedMode + "; also: " + risk + ")";
      } else {
        line3 = zh ? "单次沙箱升级，不记忆（当前 " + standingMode + "）"
          : ru ? "Разовое повышение прав песочницы (сейчас " + standingMode + ")"
          : "One-time sandbox escalation (now " + standingMode + ")";
      }
    } else if (kind === "fallback" && remember) {
      const items = scopeItems(scope, lang);
      line2 = scope?.fileTargets
        ? (zh ? "本会话仅复用相同文件和操作的批准：" : ru ? "только те же файлы и операции в сеансе: " : "same files and operations this session: ") + items.join(zh ? "、" : ", ")
        : items.length > 0
        ? (zh ? "批准后本会话不再问：" + items.join("、") : ru ? "также разрешить: " + items.join(", ") : "also allows this session: " + items.join(", "))
        : (zh ? "批准后本会话不再问同类命令" : ru ? "похожие команды — без вопросов в этом сеансе" : "approving also allows similar commands");
      line3 = zh ? "在 DSH 沙箱外运行（会话：" + (mode ?? "权限未知") + "）"
        : ru ? "Запуск вне песочницы DSH (сеанс: " + (mode ?? "режим неизвестен") + ")"
        : "Runs outside the DSH sandbox (" + (mode ?? "mode unknown") + ")";
    } else {
      line2 = (zh ? "每次都问：" : ru ? "каждый раз: " : "always asked: ") + summarize(reasons, lang);
      const sandboxUnconfined = kind === "sandbox" && mode === "danger-full-access";
      line3 = kind === "sandbox"
        ? (sandboxUnconfined
          ? (zh ? "在 DSH 沙箱外运行（" + standingMode + "，本次升级到 " + mode + "）"
            : ru ? "Запуск вне песочницы DSH (" + standingMode + ", в этот раз повышено до " + mode + ")"
            : "Runs outside the DSH sandbox (" + standingMode + ", escalated to " + mode + ")")
          : (zh ? "在 DSH 沙箱内运行（" + standingMode + (mode !== standingMode ? "，本次升级到 " + mode : "") + "）"
            : ru ? "Запуск внутри песочницы DSH (" + standingMode + (mode !== standingMode ? ", в этот раз повышено до " + mode : "") + ")"
            : "Runs inside the DSH sandbox (" + standingMode + (mode !== standingMode ? ", escalated to " + mode : "") + ")"))
        : (zh ? "在 DSH 沙箱外运行（会话：" + (mode ?? "权限未知") + "）"
          : ru ? "Запуск вне песочницы DSH (сеанс: " + (mode ?? "режим неизвестен") + ")"
          : "Runs outside the DSH sandbox (" + (mode ?? "mode unknown") + ")");
    }
    const oneLine = (s) => String(s).replace(/[\r\n]+/g, " ");
    const safeCmdLen = Array.from(visibleText(String(command).replace(/\r\n?/g, "\n"))).length;
    const omitted = Math.max(0, safeCmdLen - PREVIEW_MAX_CHARS);
    if (omitted > 0) {
      line3 += zh
        ? "（命令已截断，中段 " + omitted + " 字未显示）"
        : ru
          ? " (команда обрезана: не показано " + omitted + " симв. в середине)"
          : " (command truncated: " + omitted + " middle chars omitted)";
    }
    line2 = fitCols(visibleText(oneLine(line2.charAt(0).toUpperCase() + line2.slice(1))), APPROVAL_LINE_COLS);
    line3 = visibleText(oneLine(line3));
    // DSH 只展示选中的 displayReason。原始详情包含沙箱回退原因、完整授权范围和未翻译的分类器信息。
    const original = String(detail ?? "");
    const safeDetail = visibleText(ru ? russianDetail() + (original ? "\n\nПодробности (оригинал):\n" + original : "") : original);
    const truncatedNote = omitted > 0
      ? (zh ? "\n注意：命令总长 " + safeCmdLen + " 字符，下方仅展示首尾两段（中段 " + omitted + " 字符未显示，批准前请在工具调用详情中展开查看完整命令）。"
        : ru ? "\nВнимание: длина команды — " + safeCmdLen + " симв.; ниже показаны только начало и конец (не показано " + omitted + " симв. в середине; перед подтверждением разверните детали вызова инструмента, чтобы увидеть команду целиком)."
        : "\nNote: command is " + safeCmdLen + " chars total; head and tail are shown below (" + omitted + " middle chars omitted — expand the tool call details to inspect the full command before approving).")
      : "";
    const cmdLabel = omitted > 0
      ? (zh ? "命令预览（已截断，首尾展示）：" : ru ? "Предпросмотр команды (обрезано, показаны начало и конец):" : "Command preview (truncated, head & tail):")
      : (zh ? "完整命令：" : ru ? "Полная команда:" : "Command:");
    const tail = head.full ? "" : "\n" + cmdLabel + "\n" + commandPreview(command, PREVIEW_MAX_CHARS, lang);
    return head.text + "\n" + line2 + "\n" + line3 + "\n\n" + safeDetail + truncatedNote + tail;
  };
  const en = make("en");
  return { reason: en, displayReason: { en, ru: make("ru"), zh: make("zh") } };
}
