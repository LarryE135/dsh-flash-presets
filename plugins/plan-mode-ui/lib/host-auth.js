// 共享 HTTP 宿主鉴权（fail-closed）：DSH 0.2.3+ 校 peer.principal.kind==="owner"，
// 旧版走 ctx.connection.admit(req) / requestRejection(req)；缺失服务或异常一律拒绝。

export const MAX_BODY_BYTES = 8192;

export function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  try {
    if (typeof res.writeHead === "function") {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    } else {
      res.statusCode = status;
      if (typeof res.setHeader === "function") {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.setHeader("cache-control", "no-store");
      }
    }
    res.end(text);
  } catch (error) {
    try { res.end(); } catch (error2) {}
  }
}

// 按字节计数；超限先返回 tooLarge 供调用方回 413，不直接销毁连接
export function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    const collected = () => ({ ok: true, text: Buffer.concat(chunks).toString("utf8") });
    req.on("data", (chunk) => {
      if (settled) return;
      size += Buffer.byteLength(chunk);
      if (size > maxBytes) { finish({ ok: false, tooLarge: true }); return; }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    req.on("end", () => finish(collected()));
    req.on("aborted", () => finish(collected()));
    req.on("error", () => finish({ ok: true, text: "" }));
  });
}

export function normalizeHost(rawHost, protocol) {
  const lower = String(rawHost ?? "").trim().toLowerCase();
  if (protocol === "http:" && lower.endsWith(":80")) return lower.slice(0, -3);
  if (protocol === "https:" && lower.endsWith(":443")) return lower.slice(0, -4);
  return lower;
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
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
      if (normalizeHost(parsed.host, parsed.protocol) !== normalizeHost(host, parsed.protocol)) return false;
    } catch (error) { return false; }
  }
  if (method === "POST" && req.headers["x-plan-mode-client"] !== "1") return false;
  return true;
}
