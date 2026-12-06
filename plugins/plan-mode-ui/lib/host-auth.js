/**
 * 共享 HTTP 宿主鉴权与请求防护模块（由 plan-mode-ui 与 lib/core.js 共用，单一来源）。
 *
 * 鉴权策略（fail-closed）：
 * - DSH 0.2.3+：webServer 依据路由上的 `auth: "required"` 先过 Host/Origin 围栏与认证提供者，
 *   再将已认证的 `peer` 作为第 3 参数传入 handler；这里校验 `peer.principal.kind === "owner"`
 *   （对齐 @deepseek-ai/dsh-host-open-in-app，防止非 owner 共享/访客 peer 读写执行策略）。
 * - DSH 0.2.1-rc.5 ~ 0.2.2-rc.5：webServer 不传 `peer`，向 `ctx.connection` 问准入：
 *   优先调 `admit(req)`（同一次调用完成 Host/Origin 403、宿主会话凭据 401 与 owner 校验），
 *   仅有 `requestRejection(req)` 时退用它。
 * - 缺少 `connection`、方法不可用、返回值异常或抛错时一律 fail-closed 拒绝，绝不退回仅靠
 *   Host / Origin / 固定请求头放行。
 */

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

/**
 * 读取 HTTP 请求体：返回 `{ ok: true, text }` 或 `{ ok: false, tooLarge: true }`。
 * 按字节计数（不是 UTF-16 字符数），超限时不销毁连接：让调用方先回 413，再 req.resume() 把剩余数据读掉。
 */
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

/**
 * 安全读取宿主服务：优先 `ctx.get(name)`（Cordis 无 inject 要求的安全读取）；
 * 仅当未提供 `ctx.get` 或其返回 `undefined` 时，在独立 try/catch 内退回直挂属性 `ctx[name]`，
 * 避免真实 Cordis Proxy 在未声明 `inject` 时读 `ctx.webServer` / `ctx.connection` 抛错中断后续逻辑。
 * 若 `ctx.get(name)` 自身抛错则向上抛出（便于鉴权路径 fail-closed）。
 */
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

/**
 * 浏览器来源与写操作 CSRF 补充检查（在 admitHostRequest 验证宿主身份之后执行；
 * Host 信任列表由 DSH 宿主 connection 的 loopback / bindAddress / trustedHosts 统一把关）。
 */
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
  // 写操作保留自定义头作补充（身份认证已由 admitHostRequest 先行把关）：
  // 跨站页面发不出该头（会先触发预检，而本端点不返回任何 CORS 头）。
  if (method === "POST" && req.headers["x-plan-mode-client"] !== "1") return false;
  return true;
}
