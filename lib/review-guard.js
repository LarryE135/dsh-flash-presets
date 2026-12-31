// 计划评审与人工提问守卫：扫描 run_code（抹除注释/纯文本字符串/正则）要求等待用户回复时带够 timeoutMs。

export const REVIEW_MIN_TIMEOUT_MS = 600000;
export const REVIEW_WAIT_TOOLS = /(?<![\w$])(exit_plan_mode|ask_user_question)(?![\w$])/g;

const REGEX_PRECEDING_KW = new Set(["return", "case", "throw", "typeof", "void", "delete", "in", "yield", "await", "new", "else", "do"]);
const CONTROL_HEADER_KW = new Set(["if", "while", "for", "with"]);
const OBJECT_OPEN_KW = new Set(["return", "throw", "yield", "await", "const", "let", "var", "case", "default", "in", "of", "typeof", "void", "delete", "new"]);
const EXPR_PREFIX_KW = new Set([...REGEX_PRECEDING_KW, "const", "let", "var", "export", "default", "import", "extends", "implements"]);
const isLineTerminator = (ch) => ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";

function decodeUnicodeEscapes(str) {
  if (!str.includes("\\")) return str;
  return str
    .replace(/\\u\{([0-9a-fA-F]+)\}/g, (m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function decodeKeptStringKey(raw) {
  if (!raw.includes("\\")) return raw;
  // 单遍正则解码：避免先解 \\uXXXX 再吃反斜杠导致 \\u0065 误解为 e，同时支持 \r 与 U+2028/U+2029 续行
  return raw.replace(/\\(?:\r\n|[\r\n\u2028\u2029]|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g, (m, uBrace, u4, x2, ch) => {
    if (uBrace !== undefined) {
      const cp = parseInt(uBrace, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (u4 !== undefined) return String.fromCharCode(parseInt(u4, 16));
    if (x2 !== undefined) return String.fromCharCode(parseInt(x2, 16));
    if (ch !== undefined) return ch;
    return "";
  });
}

// 抹除注释/纯文本字符串/正则字面量，仅保留属性访问的方括号键名与模板插值 ${...}（递归全语法扫描）
export function maskCodeForReview(code) {
  let out = "";
  let i = 0;

  const closesOnThisLine = (from, quote) => {
    for (let k = from; k < code.length; k++) {
      const ch = code[k];
      if (ch === "\n" || ch === "\r") return false;
      if (ch === "\\") {
        if (code[k + 1] === "\r" && code[k + 2] === "\n") { k += 2; continue; }
        if (k + 1 < code.length) { k += 1; continue; }
        return false;
      }
      if (ch === quote) return true;
    }
    return false;
  };

  const scanCode = (stopOnCloseBrace, inheritedPropBracket = false) => {
    let prevTok = "";
    let lastWord = "";
    let sawFor = false;
    let braceDepth = 0;
    let unclosedClassAt = -1;
    let unclosedClassLineEnd = -1;
    const bracketStack = [];
    let propBracketDepth = 0;
    const groupStack = [];
    const parenStack = [];
    const expressionBodies = [];
    let asyncExpression = false;

    const inPropertyBracket = () => inheritedPropBracket || propBracketDepth > 0;

    const canStartRegex = () => (
      prevTok === ""
      || prevTok === "ctrl_paren"
      || prevTok === "op"
      || prevTok === "arrow"
      || prevTok === "comma"
      || prevTok === "("
      || prevTok === "["
      || prevTok === "block_open"
      || prevTok === "obj_open"
      || prevTok === "block_close"
      || prevTok === "semi"
      || (prevTok === "id" && REGEX_PRECEDING_KW.has(lastWord))
    );

    const isPropertyBracketTarget = () => (
      prevTok === ")"
      || prevTok === "]"
      || prevTok === "optchain"
      || prevTok === "member"
      || prevTok === "str"
      || prevTok === "obj_open"
      || (prevTok === "comma" && groupStack.length > 0 && groupStack[groupStack.length - 1] === "obj")
      || (prevTok === "id" && !EXPR_PREFIX_KW.has(lastWord))
    );

    const isObjectOpen = () => (
      prevTok === "op"
      || prevTok === "comma"
      || prevTok === "("
      || prevTok === "["
      || (prevTok === "id" && OBJECT_OPEN_KW.has(lastWord))
    );

    // 扫描字符串闭合引号之后（跳过空白与注释）是否紧跟 ":"，用于识别对象解构/字面量字符串键（如 const { "exit_plan_mode": fn } = tools）
    const followedByColon = (afterQuoteIdx) => {
      let k = afterQuoteIdx;
      while (k < code.length) {
        const ch = code[k];
        if (/\s/.test(ch)) { k += 1; continue; }
        if (ch === "/" && code[k + 1] === "/") {
          while (k < code.length && !isLineTerminator(code[k])) k += 1;
          continue;
        }
        if (ch === "/" && code[k + 1] === "*") {
          k += 2;
          while (k < code.length && !(code[k] === "*" && code[k + 1] === "/")) k += 1;
          k += 2;
          continue;
        }
        return ch === ":";
      }
      return false;
    };

    const scanTemplate = (keep) => {
      out += "`"; i++;
      let keyBuf = "";
      while (i < code.length && code[i] !== "`") {
        if (code[i] === "$" && code[i + 1] === "{") {
          if (keep && keyBuf.length > 0) { out += decodeKeptStringKey(keyBuf); keyBuf = ""; }
          out += "${"; i += 2;
          scanCode(true, keep);
          continue;
        }
        if (code[i] === "\\" && i + 1 < code.length) {
          if (code[i + 1] === "\r" && code[i + 2] === "\n") {
            if (keep) keyBuf += "\\\r\n"; else out += "  \n";
            i += 3;
            continue;
          }
          if (keep) keyBuf += code[i] + code[i + 1];
          else out += code[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (keep) keyBuf += code[i];
        else out += code[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (keep && keyBuf.length > 0) out += decodeKeptStringKey(keyBuf);
      if (i < code.length) { out += "`"; i++; }
    };

    while (i < code.length) {
      const c = code[i];
      const n = code[i + 1];

      if (c === "/" && n === "/") {
        while (i < code.length && !isLineTerminator(code[i])) { out += " "; i++; }
        continue;
      }
      if (c === "/" && n === "*") {
        out += "  "; i += 2;
        while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) { out += code[i] === "\n" ? "\n" : " "; i++; }
        if (i < code.length) { out += "  "; i += 2; }
        continue;
      }

      if (stopOnCloseBrace && c === "}" && braceDepth === 0) {
        out += "}"; i++;
        return;
      }

      // 正则字面量：防止 /`/ 或 /x\/y/ 误开模板串/注释吃掉后续真实调用；缓存同行未闭合字符类边界以保证严格 O(N)
      if (c === "/" && n !== undefined && !isLineTerminator(n) && canStartRegex()) {
        let j = i + 1;
        let inClass = false;
        let firstClass = -1;
        let closed = false;
        while (j < code.length && !isLineTerminator(code[j])) {
          const ch = code[j];
          if (ch === "\\" && j + 1 < code.length) { j += 2; continue; }
          if (ch === "[" && !inClass) {
            if (unclosedClassAt !== -1 && j >= unclosedClassAt && j < unclosedClassLineEnd) {
              inClass = true;
              break;
            }
            inClass = true;
            if (firstClass === -1) firstClass = j;
          } else if (ch === "]" && inClass) {
            inClass = false;
            firstClass = -1;
          } else if (ch === "/" && !inClass) {
            closed = true;
            j++;
            break;
          }
          j++;
        }
        if (!closed && inClass && firstClass !== -1 && (j >= code.length || isLineTerminator(code[j]))) {
          unclosedClassAt = firstClass;
          unclosedClassLineEnd = j;
        }
        if (closed) {
          while (j < code.length && /[a-z]/i.test(code[j])) j++;
          out += " ".repeat(j - i);
          i = j;
          prevTok = "regex";
          lastWord = "";
          sawFor = false;
          continue;
        }
      }

      if (c === "`") {
        const keep = inPropertyBracket();
        scanTemplate(keep);
        prevTok = "str";
        lastWord = "";
        sawFor = false;
        continue;
      }

      if (c === '"' || c === "'") {
        const quote = c;
        if (!closesOnThisLine(i + 1, quote)) {
          out += c; i++;
          prevTok = "op";
          lastWord = "";
          sawFor = false;
          continue;
        }
        // 查找闭合引号位置，确认是否为对象解构/字面量字符串键（如 const { "exit_plan_mode": fn } = tools）
        let closeIdx = i + 1;
        while (closeIdx < code.length && code[closeIdx] !== quote) {
          if (code[closeIdx] === "\\" && closeIdx + 1 < code.length) {
            closeIdx += (code[closeIdx + 1] === "\r" && code[closeIdx + 2] === "\n") ? 3 : 2;
            continue;
          }
          closeIdx += 1;
        }
        const isObjStrKey = groupStack.length > 0 && groupStack[groupStack.length - 1] === "obj"
          && (prevTok === "obj_open" || prevTok === "comma")
          && closeIdx < code.length
          && followedByColon(closeIdx + 1);
        const keep = inPropertyBracket() || isObjStrKey;
        out += c; i++;
        let keyBuf = "";
        while (i < code.length && code[i] !== quote) {
          if (code[i] === "\\" && i + 1 < code.length) {
            if (code[i + 1] === "\r" && code[i + 2] === "\n") {
              if (keep) keyBuf += "\\\r\n"; else out += "  \n";
              i += 3;
              continue;
            }
            if (keep) keyBuf += code[i] + code[i + 1];
            else out += code[i + 1] === "\n" ? " \n" : "  ";
            i += 2;
            continue;
          }
          if (keep) keyBuf += code[i];
          else out += code[i] === "\n" ? "\n" : " ";
          i++;
        }
        if (keep && keyBuf.length > 0) out += decodeKeptStringKey(keyBuf);
        if (i < code.length) { out += quote; i++; }
        prevTok = "str";
        lastWord = "";
        sawFor = false;
        continue;
      }

      // 标识符（支持 \uXXXX / \u{...} 逃逸还原，防止 tools.\u0065xit_plan_mode() 绕过）
      if (/[A-Za-z_$]/.test(c) || (c === "\\" && n === "u")) {
        let j = i;
        while (j < code.length) {
          if (/[\w$]/.test(code[j])) { j++; continue; }
          if (code[j] === "\\" && code[j + 1] === "u") {
            if (code[j + 2] === "{") {
              let k = j + 3;
              const limit = Math.min(code.length, k + 12);
              while (k < limit && /[0-9a-fA-F]/.test(code[k])) k++;
              if (k > j + 3 && k < code.length && code[k] === "}") { j = k + 1; continue; }
            } else if (/^[0-9a-fA-F]{4}$/.test(code.slice(j + 2, j + 6))) {
              j += 6; continue;
            }
          }
          break;
        }
        if (j > i) {
          const word = decodeUnicodeEscapes(code.slice(i, j));
          out += word;
          if (prevTok === "dot" || prevTok === "optchain") {
            // 成员属性名（stats.in / mod.default / obj.#in）不是关键字，避免误触发正则或丢失括号属性目标
            prevTok = "member";
            lastWord = "";
            sawFor = false;
          } else {
            // 形参默认值或 extends 表达式内也可能出现花括号。只在回到关键字所在层时消费。
            const expression = isObjectOpen() || prevTok === "arrow" || (stopOnCloseBrace && !prevTok)
              || (prevTok === "id" && (lastWord === "extends" || (lastWord === "async" && asyncExpression)));
            if ((word === "function" || word === "class") && expression) expressionBodies.push(groupStack.length);
            asyncExpression = word === "async" && expression;
            if (word === "for") sawFor = true;
            else if (!(sawFor && word === "await")) sawFor = false;
            lastWord = word;
            prevTok = "id";
          }
          i = j;
          continue;
        }
      }

      if (/[0-9]/.test(c)) {
        let j = i + 1;
        while (j < code.length && /[\w.]/.test(code[j])) j++;
        out += code.slice(i, j);
        i = j;
        prevTok = "num";
        lastWord = "";
        sawFor = false;
        continue;
      }

      if (/\s/.test(c)) {
        out += c; i++;
        continue;
      }

      // 可选链 ?.（后面非数字，区分三元运算符 a ? .5 : 1）
      if (c === "?" && n === "." && !/[0-9]/.test(code[i + 2] || "")) {
        out += "?."; i += 2;
        prevTok = "optchain";
        lastWord = "";
        sawFor = false;
        continue;
      }

      // 自增/自减 ++ / --：不能引导正则字面量（如 x++ / 2）
      if ((c === "+" && n === "+") || (c === "-" && n === "-")) {
        out += c + n; i += 2;
        prevTok = "incdec";
        lastWord = "";
        sawFor = false;
        continue;
      }

      // 展开运算符 ...
      if (c === "." && n === "." && code[i + 2] === ".") {
        out += "..."; i += 3;
        prevTok = "op";
        lastWord = "";
        sawFor = false;
        continue;
      }

      // 成员访问点号 . 与私有字段前缀 #（区分小数 .5）
      if ((c === "." && !/[0-9]/.test(n || "")) || c === "#") {
        out += c; i++;
        prevTok = "dot";
        lastWord = "";
        sawFor = false;
        continue;
      }

      // 逗号 ,（区分对象字面量计算属性 { a: 1, ["exit_plan_mode"]: fn } 与数组/调用参数）
      if (c === ",") {
        out += c; i++;
        prevTok = "comma";
        lastWord = "";
        sawFor = false;
        continue;
      }

      // 箭头函数 =>：后接 { 为函数体块而非对象字面量
      if (c === "=" && n === ">") {
        out += "=>"; i += 2;
        prevTok = "arrow";
        lastWord = "";
        sawFor = false;
        continue;
      }

      if (c === "(") {
        const isCtrl = (prevTok === "id" && CONTROL_HEADER_KW.has(lastWord)) || (sawFor && lastWord === "await");
        parenStack.push(isCtrl);
        groupStack.push("(");
        prevTok = "(";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }
      if (c === ")") {
        const wasCtrl = parenStack.length > 0 ? parenStack.pop() : false;
        if (groupStack.length > 0 && groupStack[groupStack.length - 1] === "(") groupStack.pop();
        prevTok = wasCtrl ? "ctrl_paren" : ")";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }
      if (c === "[") {
        const isProp = inPropertyBracket() || isPropertyBracketTarget();
        bracketStack.push(isProp);
        if (isProp) propBracketDepth += 1;
        groupStack.push("[");
        prevTok = "[";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }
      if (c === "]") {
        if (bracketStack.length > 0 && bracketStack.pop()) propBracketDepth -= 1;
        if (groupStack.length > 0 && groupStack[groupStack.length - 1] === "[") groupStack.pop();
        prevTok = "]";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }
      if (c === "{") {
        const isBody = expressionBodies.at(-1) === groupStack.length;
        if (isBody) expressionBodies.pop();
        const kind = isBody ? "expr_body" : isObjectOpen() ? "obj" : "block";
        braceDepth += 1;
        groupStack.push(kind);
        prevTok = kind === "obj" ? "obj_open" : "block_open";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }
      if (c === "}") {
        if (braceDepth > 0) braceDepth -= 1;
        let kind = "block";
        if (["obj", "block", "expr_body"].includes(groupStack.at(-1))) {
          kind = groupStack.pop();
        }
        prevTok = kind === "block" ? "block_close" : "obj_close";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }
      if (c === ";") {
        prevTok = "semi";
        lastWord = "";
        sawFor = false;
        out += c; i++;
        continue;
      }

      prevTok = "op";
      lastWord = "";
      sawFor = false;
      out += c; i++;
    }
  };

  scanCode(false);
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
    + "Re-send the same program unchanged with timeoutMs: " + REVIEW_MIN_TIMEOUT_MS + " (keep both code and description). "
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

// 自由文本仅接受整句明确确认，不能靠包含「同意」「执行」等片段决定。
export function confirmsDirection(text) {
  if (typeof text !== "string") return false;
  const reply = text.trim().replace(/[。！.!]+$/, "").trim();
  if (!reply || reply.length > 120) return false;
  return /^(?:好[的啊]?|可以|同意|确认|批准|没问题|就这么办|继续|执行|开始|推进|按计划执行|按计划推进|按这个方案执行|yes|ok(?:ay)?|approved?|confirm(?:ed)?|go ahead|proceed|please proceed|sounds good|да|согласен|продолжай)$/iu.test(reply)
    || /^(?:(?:好的?|可以|同意|确认)[，, ]*)?(?:请)?(?:按(?:照)?(?:这个|该|原)?(?:方案|计划|方向|选项)\s*(?:[a-z0-9一二三四五六七八九十])?\s*)?(?:继续|开始|直接)?(?:推进|执行|实施|实现|动手|出计划)(?:吧)?(?:[，,]\s*(?:请)?(?:出计划|继续执行|开始实施)(?:吧)?)?$/iu.test(reply)
    || /^(?:yes[ ,]+)?(?:please )?(?:proceed|go ahead|continue)(?: with (?:the plan|(?:option|plan) [a-z0-9]))?$/i.test(reply);
}

export function hasSubstantiveAnswer(batch, ids) {
  if (batch === null || batch === undefined || typeof batch !== "object") return false;
  if (batch.pending === true) return false;
  if (!Array.isArray(batch.answers) || batch.answers.length === 0) return false;
  if (ids && batch.answers.some(item => !ids.has(item?.id))) return false;
  // 提问卡的自由输入同样可能要求暂停。多选时也不能靠另一项掩盖拒绝。
  for (const item of batch.answers) {
    if (typeof item?.custom === "string" && item.custom.trim() && !confirmsDirection(item.custom)) return false;
    if (Array.isArray(item?.selected) && item.selected.some(s => typeof s === "string" &&
      /[?？]|不要执行|不执行|不同意|不批准|先别|先不|暂缓|暂不|暂停|稍后再|等我确认|拒绝|取消|^(?:否|no|cancel|reject|wait|stop|нет)(?:$|[\s，,。.!！])|(?:do not|don't) (?:execute|proceed|approve)/iu.test(s.trim()))) return false;
  }
  return batch.answers.some((item) => {
    if (item === null || item === undefined || typeof item !== "object") return false;
    if (Array.isArray(item.selected) && item.selected.some((s) => typeof s === "string" && s.trim().length > 0)) return true;
    if (typeof item.custom === "string" && item.custom.trim().length > 0) return true;
    return false;
  });
}

export function isSubstantiveQuestionReply(text, outcome, ids, callId) {
  if (outcome !== undefined && outcome !== "answered") return false;
  if (typeof text !== "string" || text.trim().length === 0) return false;
  try {
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.answers)) {
      if (parsed.callId !== undefined && parsed.callId !== callId) return false;
      return hasSubstantiveAnswer(parsed, ids);
    }
  } catch (error) { /* 非 JSON 文本还需检查是否明确同意。 */ }
  return outcome === "answered" && confirmsDirection(text);
}

// 同时待答的提问一起结算，不能让一个肯定答案覆盖另一个拒绝。退出后迟到的 Promise 不再有效。
export function createQuestionTracker({ answered, max }) {
  const cycles = new Map();
  function clear(key) {
    const cycle = cycles.get(key);
    cycles.delete(key);
    if (cycle) for (const item of cycle.items) item.detach();
  }
  function remove(key, cycle, item, confirmed = false) {
    item.detach();
    cycle.items.delete(item);
    if (!confirmed) cycle.withheld = true;
    if (!cycle.items.size && cycles.get(key) === cycle) {
      cycles.delete(key);
      if (!cycle.withheld) answered(key);
    }
  }
  function find(key, callId) {
    if (typeof callId !== "string" || !callId) return;
    const cycle = cycles.get(key);
    if (!cycle) return;
    const matches = [...cycle.items].filter(item => item.callId === callId);
    return matches.length === 1 ? matches[0] : undefined;
  }
  function watch(key, agent, request, next, current) {
    if (!cycles.has(key) && cycles.size >= max) clear(cycles.keys().next().value);
    const cycle = cycles.get(key) ?? { items: new Set(), withheld: false };
    cycles.set(key, cycle);
    const signal = request.signal;
    const item = {
      agent, current, ids: new Set(request.questions.map(q => q.id)),
      callId: request.wait?.callId ?? request.callId,
      detach: () => signal?.removeEventListener?.("abort", abort),
    };
    cycle.items.add(item);
    function settle(value, error) {
      if (cycles.get(key) !== cycle || !cycle.items.has(item)) return;
      if (!current()) return remove(key, cycle, item);
      // DSH 的 askTimed 在前台超时后仍会通过 tools/result 返回 pending，晚答由 user/message 提交。
      const continued = request.wait?.timed && (signal?.reason?.code === "ASK_TIMED_OUT"
        || error?.code === "ASK_TIMED_OUT" || error?.code === "NO_PROVIDER");
      if (continued || (value?.pending === true && !signal?.aborted)) {
        item.callId ??= value?.callId;
        item.pending = true;
        return;
      }
      remove(key, cycle, item, !error && !signal?.aborted && hasSubstantiveAnswer(value, item.ids));
    }
    function abort() { settle(undefined, signal.reason ?? true); }
    signal?.addEventListener?.("abort", abort, { once: true });
    let out;
    try { out = next(); }
    catch (error) { settle(undefined, error); throw error; }
    if (typeof out?.then === "function") out.then(value => settle(value), error => settle(undefined, error));
    else settle(out);
    return out;
  }
  return {
    watch, clear,
    clearAll() { for (const key of cycles.keys()) clear(key); },
    pending: key => cycles.has(key),
    withhold(key) {
      const cycle = cycles.get(key);
      if (cycle) cycle.withheld = true;
    },
    result(key, exec, result) {
      const item = find(key, exec.callId);
      if (!item || item.agent !== exec.agent) return;
      if (result?.isError === false && result.value?.pending === true) item.pending = true;
      else remove(key, cycles.get(key), item);
    },
    reply(key, session, source, text) {
      const item = find(key, source?.callId);
      if (!item?.pending || item.agent.session !== session || !item.current()) return;
      remove(key, cycles.get(key), item, isSubstantiveQuestionReply(text, source.outcome, item.ids, item.callId));
    },
  };
}
