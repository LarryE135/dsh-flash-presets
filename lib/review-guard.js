// 计划评审与人工提问守卫：扫描 run_code（抹除注释/纯文本字符串/正则）要求等待用户回复时带够 timeoutMs。

export const REVIEW_MIN_TIMEOUT_MS = 600000;
export const REVIEW_WAIT_TOOLS = /(?<![\w$])(exit_plan_mode|ask_user_question)(?![\w$])/g;

const REGEX_PRECEDING_KW = new Set(["return", "case", "throw", "typeof", "void", "delete", "in", "of", "yield", "await", "new", "else", "do"]);

// 抹除注释/纯文本字符串/正则字面量，仅保留方括号键名与模板插值 ${...}
export function maskCodeForReview(code) {
  let out = "";
  let i = 0;
  let lastSignificant = "";
  let lastWord = "";
  const closesOnThisLine = (from, quote) => {
    for (let k = from; k < code.length && code[k] !== "\n"; k++) {
      if (code[k] === "\\") { k++; continue; }
      if (code[k] === quote) return true;
    }
    return false;
  };
  const canStartRegex = () => (
    lastSignificant === ""
    || "([=,;:!?&|+*-~^%{}<>\n".includes(lastSignificant)
    || REGEX_PRECEDING_KW.has(lastWord)
  );
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    if (c === "/" && n === "/") {
      while (i < code.length && code[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (c === "/" && n === "*") {
      out += "  "; i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { out += code[i] === "\n" ? "\n" : " "; i++; }
      if (i < code.length) { out += "  "; i += 2; }
      continue;
    }
    // 正则字面量：防止 /`/ 或 /x\/y/ 误开模板串/注释吃掉后续真实调用
    if (c === "/" && n !== undefined && n !== "\n" && canStartRegex()) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < code.length && code[j] !== "\n") {
        const ch = code[j];
        if (ch === "\\" && j + 1 < code.length) { j += 2; continue; }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) { closed = true; j++; break; }
        j++;
      }
      if (closed) {
        while (j < code.length && /[a-z]/i.test(code[j])) j++;
        out += " ".repeat(j - i);
        i = j;
        lastSignificant = "/";
        lastWord = "";
        continue;
      }
    }
    if (c === "`") {
      const keep = lastSignificant === "[";
      out += c; i++;
      while (i < code.length && code[i] !== "`") {
        if (code[i] === "$" && code[i + 1] === "{") {
          // 插值里是代码：原样复制到配对的 }（按花括号深度配平）
          out += "${"; i += 2;
          let depth = 1;
          while (i < code.length && depth > 0) {
            const ch = code[i];
            if (ch === "{") depth++;
            else if (ch === "}") { depth--; if (depth === 0) { out += "}"; i++; break; } }
            out += ch; i++;
          }
          continue;
        }
        if (code[i] === "\\" && i + 1 < code.length) { out += keep ? code[i] + code[i + 1] : "  "; i += 2; continue; }
        out += keep ? code[i] : (code[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < code.length) { out += "`"; i++; }
      lastSignificant = "`";
      lastWord = "";
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      const keep = lastSignificant === "[";
      if (!closesOnThisLine(i + 1, quote)) { out += c; i++; lastSignificant = c; lastWord = ""; continue; }
      out += c; i++;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === "\\" && i + 1 < code.length) { out += keep ? code[i] + code[i + 1] : "  "; i += 2; continue; }
        out += keep ? code[i] : (code[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < code.length) { out += quote; i++; }
      lastSignificant = quote;
      lastWord = "";
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < code.length && /[\w$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      out += word;
      lastWord = word;
      lastSignificant = word[word.length - 1];
      i = j;
      continue;
    }
    if (!/\s/.test(c)) { lastSignificant = c; lastWord = ""; }
    else if (c === "\n") { lastSignificant = "\n"; lastWord = ""; }
    out += c; i++;
  }
  return out;
}

export function reviewTimeoutReason(exec, skip) {
  if (exec === null || exec === undefined || exec.name !== "run_code") return undefined;
  const args = exec.arguments;
  if (args === null || typeof args !== "object") return undefined;
  const code = typeof args.code === "string" ? args.code : "";
  const masked = maskCodeForReview(code);
  const found = [];
  for (const m of masked.matchAll(REVIEW_WAIT_TOOLS)) {
    const tName = m[1];
    if (tName && !found.includes(tName)) found.push(tName);
  }
  if (found.length === 0) return undefined;
  const t = args.timeoutMs;
  if (typeof t === "number" && Number.isFinite(t) && t >= REVIEW_MIN_TIMEOUT_MS) return undefined;
  const tool = found.find((name) => !(typeof skip === "function" && skip(exec.agent, name) === true));
  if (tool === undefined) return undefined;
  return "run_code was not started: this program calls " + tool + ", which waits for the user, but run_code's default "
    + "deadline is 120000 ms and includes that wait, so the review would be aborted (ASK_ABORTED) while the user is still reading. "
    + "Re-send the same program unchanged with timeoutMs: " + REVIEW_MIN_TIMEOUT_MS + ". "
    + "Keep " + tool + " as the program's only and final call. If a review is ever aborted or times out, that is not a rejection: "
    + "do not resubmit the same plan on your own; tell the user the review timed out and wait for them.";
}

export function planReviewOf(request) {
  const qs = request === null || request === undefined ? undefined : request.questions;
  if (!Array.isArray(qs) || qs.length !== 1) return undefined;
  const q = qs[0];
  if (q === null || typeof q !== "object") return undefined;
  if (q.id !== "plan-review") return undefined;
  const intent = q.intent;
  if (intent === null || typeof intent !== "object" || intent.kind !== "plan-review") return undefined;
  if (typeof intent.approve !== "string" || intent.approve.length === 0) return undefined;
  return q;
}

// 普通提问卡判定（排除 plan-review 与 approval）
export function isInquiryRequest(request) {
  if (request === null || request === undefined || typeof request !== "object") return false;
  if (request.signal !== undefined && request.signal !== null && request.signal.aborted === true) return false;
  const qs = request.questions;
  if (!Array.isArray(qs) || qs.length === 0) return false;
  for (const item of qs) {
    if (item === null || typeof item !== "object") return false;
    const kind = item.intent?.kind;
    if (kind === "plan-review" || kind === "approval") return false;
  }
  return true;
}

export function hasSubstantiveAnswer(batch) {
  if (batch === null || batch === undefined || typeof batch !== "object") return false;
  if (batch.pending === true) return false;
  if (!Array.isArray(batch.answers) || batch.answers.length === 0) return false;
  return batch.answers.some((item) => {
    if (item === null || item === undefined || typeof item !== "object") return false;
    if (Array.isArray(item.selected) && item.selected.some((s) => typeof s === "string" && s.trim().length > 0)) return true;
    if (typeof item.custom === "string" && item.custom.trim().length > 0) return true;
    return false;
  });
}

export function isSubstantiveQuestionReply(text, outcome) {
  if (outcome !== undefined && outcome !== "answered") return false;
  if (typeof text !== "string" || text.trim().length === 0) return false;
  try {
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.answers)) {
      return hasSubstantiveAnswer(parsed);
    }
  } catch (error) { /* 非 JSON 文本格式：仅在显式 outcome === "answered" 时按有内容兜底 */ }
  return outcome === "answered";
}
