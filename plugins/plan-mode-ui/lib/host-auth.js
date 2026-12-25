// 共享 HTTP 宿主鉴权（fail-closed）：DSH 0.2.3+ 校 peer.principal.kind==="owner"，
// 旧版走 ctx.connection.admit(req) / requestRejection(req)；缺失服务或异常一律拒绝。

export const MAX_BODY_BYTES = 8192;

export function sendJson(res, status, body, extraHeaders) {
  const text = JSON.stringify(body);
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extraHeaders };
  try {
    if (typeof res.writeHead === "function") {
      res.writeHead(status, headers);
    } else {
      res.statusCode = status;
      if (typeof res.setHeader === "function") {
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      }
    }
    res.end(text);
  } catch (error) {
    try { res.end(); } catch (error2) {}
  }
}

// 按字节计数；超限先返回 tooLarge 供调用方回 413，中断/异常/超时返回 aborted，不直接销毁连接
export function readBody(req, maxBytes = MAX_BODY_BYTES, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!req || req.aborted || req.destroyed) {
      resolve({ ok: false, aborted: true });
      return;
    }
    if (req.readableEnded) {
      resolve({ ok: true, text: "" });
      return;
    }
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer;
    const noop = () => {};
    const onData = (chunk) => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) {
        try { if (typeof req.pause === "function") req.pause(); } catch (e) {}
        finish({ ok: false, tooLarge: true }, true);
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    };
    const onEnd = () => finish({ ok: true, text: Buffer.concat(chunks).toString("utf8") }, false);
    const onAbort = () => finish({ ok: false, aborted: true }, false);
    const onError = () => finish({ ok: false, aborted: true }, false);
    const onClose = () => {
      if (!settled && req.complete !== true) finish({ ok: false, aborted: true }, false);
    };
    const detach = (keepErrorGuard) => {
      const off = typeof req.off === "function" ? req.off.bind(req)
        : (typeof req.removeListener === "function" ? req.removeListener.bind(req) : null);
      if (!off) return;
      try {
        off("data", onData);
        off("end", onEnd);
        off("aborted", onAbort);
        off("error", onError);
        off("close", onClose);
        if (keepErrorGuard && typeof req.on === "function") req.on("error", noop);
      } catch (e) {}
    };
    const finish = (value, keepErrorGuard) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      detach(keepErrorGuard);
      resolve(value);
    };
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        try { if (typeof req.pause === "function") req.pause(); } catch (e) {}
        finish({ ok: false, aborted: true }, true);
      }, timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    }
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("aborted", onAbort);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

export function normalizeHost(rawHost, protocol) {
  const trimmed = String(rawHost ?? "").trim();
  if (trimmed.length === 0) return "";
  // 拒绝含 userinfo(@)、路径(/)、反斜杠(\)、查询(?)、片段(#)或空白字符的 Host 头，防止 URL authority 注入
  if (/[\\/@?#\s]/.test(trimmed)) return "";
  try {
    const proto = protocol === "https:" ? "https:" : "http:";
    const parsed = new URL(proto + "//" + trimmed);
    if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
      return "";
    }
    return parsed.host.toLowerCase();
  } catch (error) {
    // 解析失败时 fail-closed，绝不回落原始畸形字符串参与比较
    return "";
  }
}

// 优先 ctx.get(name)，仅缺省时 try/catch 读直挂属性（防 Cordis Proxy 未 inject 抛错）；ctx.get 抛错向上透传
export function readService(ctx, name) {
  if (ctx === null || ctx === undefined) return undefined;
  if (typeof ctx.get === "function") {
    const value = ctx.get(name);
    if (value !== undefined) return value;
  }
  try {
    return ctx[name];
  } catch (error) {
    return undefined;
  }
}

export function admitHostRequest(ctx, req, peer) {
  if (peer !== undefined) {
    if (peer !== null && typeof peer === "object" && peer.principal && peer.principal.kind === "owner") {
      return { ok: true, peer };
    }
    return { ok: false, status: 403, message: "owner access required" };
  }
  let conn;
  try {
    conn = readService(ctx, "connection");
  } catch (error) {
    return { ok: false, status: 503, message: "host authentication unavailable" };
  }
  if (conn === null || conn === undefined || typeof conn !== "object") {
    return { ok: false, status: 503, message: "host authentication unavailable" };
  }
  if (typeof conn.admit === "function") {
    let admission;
    try {
      admission = conn.admit(req);
    } catch (error) {
      return { ok: false, status: 401, message: "host authentication failed" };
    }
    if (admission === null || admission === undefined || typeof admission !== "object") {
      return { ok: false, status: 401, message: "authentication required" };
    }
    if ("rejection" in admission && admission.rejection !== undefined) {
      const st = Number.isInteger(admission.rejection) && admission.rejection >= 400 && admission.rejection <= 599
        ? admission.rejection : 403;
      return { ok: false, status: st, message: st === 401 ? "authentication required" : "forbidden" };
    }
    if (admission.peer !== null && typeof admission.peer === "object" && admission.peer.principal && admission.peer.principal.kind === "owner") {
      return { ok: true, peer: admission.peer };
    }
    return { ok: false, status: 403, message: "owner access required" };
  }
  if (typeof conn.requestRejection === "function") {
    let rejection;
    try {
      rejection = conn.requestRejection(req);
    } catch (error) {
      return { ok: false, status: 401, message: "host authentication failed" };
    }
    if (rejection !== undefined) {
      const st = Number.isInteger(rejection) && rejection >= 400 && rejection <= 599 ? rejection : 403;
      return { ok: false, status: st, message: st === 401 ? "authentication required" : "forbidden" };
    }
    return { ok: true, peer: undefined };
  }
  return { ok: false, status: 503, message: "host authentication unavailable" };
}

// 浏览器同源与写操作自定义头防 CSRF 补充检查（在 admitHostRequest 之后）
export function sameOrigin(req, method) {
  const host = req && req.headers ? req.headers.host : undefined;
  if (typeof host !== "string" || host.trim().length === 0) return false;
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== "string") return false;
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      if (parsed.origin !== origin) return false;
      if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
        return false;
      }
      if (req.socket && req.socket.encrypted === true && parsed.protocol !== "https:") return false;
      const expected = normalizeHost(host, parsed.protocol);
      const got = normalizeHost(parsed.host, parsed.protocol);
      if (!expected || !got || got !== expected) return false;
    } catch (error) { return false; }
  } else {
    const proto = req.socket && req.socket.encrypted === true ? "https:" : "http:";
    if (!normalizeHost(host, proto)) return false;
  }
  if (method === "POST" && req.headers["x-plan-mode-client"] !== "1") return false;
  return true;
}
