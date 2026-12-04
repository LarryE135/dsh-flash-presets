/**
 * flash-presets-core：把 run_code 优化 A（glob/grep 只读并发安全）拆成独立插件行。
 *
 * 为什么要有这一行：0.3.0 里 A 是搭 plan-mode-ui 那行的车（lib/index.js 的 apply 里调
 * installToolConcurrency）。后果有两个，都在实测里撞见过：
 *   1. 关掉计划模式组件、或用只挂部分行的精简组合 → A 静默消失，日志里一个字都没有；
 *   2. plan-mode-ui 的 inject 含 webServer / systemPrompt，宿主缺任一个就停在 pending，
 *      连带 A 也不跑（headless、部分桌面端场景）。
 * 拆出来之后这一行只 inject tools / agents，任何宿主都能挂，语义也对得上：
 * “装上这个包”= “run_code 优化生效”，与计划模式开不开无关。
 *
 * 0.3.4 起它不再单独占一行：由 lib/bundle.js（flash-presets 行）作为子插件挂上，inject 仍只有
 * tools / agents，上面两条结论不变；旧行 id flash-presets-core 上的用户覆盖由 lib/row-overrides.js 换算。
 *
 * 这一行只做三件事：装 A、把结果记成状态、把它打成人能读懂的一行日志。
 * 关闭方式（优先级从高到低）：DSH_FLASH_PRESETS_CONCURRENCY=0 > 本行 config.toolConcurrency.enabled=false > 默认开启。
 */
import { createRequire } from "node:module";
import { installToolConcurrency } from "./tool-concurrency.js";

const require = createRequire(import.meta.url);
const pkg = require("../package.json");

export const VERSION = typeof pkg.version === "string" ? pkg.version : "0.0.0";
const TAG = "[flash-presets-core]";

let status = Object.freeze({ version: VERSION, installed: false, active: false, reason: "not-mounted", targets: [], sweepMs: 0, witness: "n/a", scopes: 0 });

/** 当前状态（给 /api/flash-presets/core 与测试用）。 */
export function coreStatus() {
  return status;
}

function patch(next) {
  status = Object.freeze({ ...status, ...next });
  return status;
}

function sendJson(res, code, body) {
  try {
    res.statusCode = code;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(body));
  } catch (error) {
    try { res.end(); } catch (error2) {}
  }
}

function normalizeHost(rawHost, protocol) {
  const lower = String(rawHost ?? "").trim().toLowerCase();
  if (protocol === "http:" && lower.endsWith(":80")) return lower.slice(0, -3);
  if (protocol === "https:" && lower.endsWith(":443")) return lower.slice(0, -4);
  return lower;
}

/** 宿主身份鉴权（fail-closed），口径与 lib/index.js 保持一致。 */
function admitHostRequest(ctx, req, peer) {
  if (peer !== undefined) {
    if (peer !== null && typeof peer === "object" && peer.principal && peer.principal.kind === "owner") {
      return { ok: true, peer };
    }
    return { ok: false, status: 403, message: "owner access required" };
  }
  let conn;
  try {
    conn = (ctx !== null && ctx !== undefined && typeof ctx.get === "function" ? ctx.get("connection") : undefined)
      ?? (ctx !== null && ctx !== undefined ? ctx.connection : undefined);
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

function allowCoreReq(req) {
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
  return true;
}

function mountCoreRoute(targetCtx, webServer, connection, onDispose) {
  if (webServer === undefined || webServer === null || typeof webServer.register !== "function"
    || connection === undefined || connection === null || typeof connection !== "object"
    || typeof targetCtx.effect !== "function") return false;
  targetCtx.effect(() => {
    const dispose = webServer.register({
      kind: "exact",
      auth: "required",
      path: "/api/flash-presets/core",
      handler: (req, res, peer) => {
        const auth = admitHostRequest(targetCtx, req, peer);
        if (!auth.ok) {
          return sendJson(res, auth.status, { ok: false, message: auth.message });
        }
        if (req && req.method !== undefined && req.method !== "GET") {
          return sendJson(res, 405, { ok: false, message: "method not allowed" });
        }
        if (!allowCoreReq(req)) {
          return sendJson(res, 403, { ok: false, message: "cross-origin rejected" });
        }
        return sendJson(res, 200, { ok: true, core: coreStatus() });
      },
    });
    return () => {
      if (typeof onDispose === "function") { try { onDispose(); } catch (error) {} }
      if (typeof dispose === "function") dispose();
    };
  }, "flash-presets-core: status route");
  return true;
}

export default {
  name: "flash-presets-core",
  inject: ["tools", "agents"],
  apply(ctx, config) {
    const cfg = config !== null && typeof config === "object" ? config : {};
    const tc = cfg.toolConcurrency !== null && typeof cfg.toolConcurrency === "object" ? cfg.toolConcurrency : {};
    try {
      const result = installToolConcurrency(ctx, {
        ...tc,
        version: VERSION,
        onStatus: (next) => { try { patch(next); } catch (error) {} },
      });
      const installed = result !== null && typeof result === "object" && result.installed === true;
      patch({
        installed,
        // 关掉 / 装不上时必须把 active 压回 false，不能留着上一次的 true
        active: installed ? status.active === true : false,
        reason: result !== null && typeof result === "object" && result.reason !== undefined ? result.reason : null,
        targets: result !== null && typeof result === "object" && Array.isArray(result.targets) ? result.targets : [],
        sweepMs: result !== null && typeof result === "object" ? Number(result.sweepMs ?? 0) : 0,
        witness: installed ? status.witness : "n/a",
        scopes: installed ? status.scopes : 0,
      });
    } catch (error) {
      const reason = String((error && error.message) || error);
      patch({ installed: false, active: false, reason });
      try { console.warn(TAG + " 未生效｜原因=" + reason + "｜其余功能不受影响（这一项只是让 glob/grep 并行）"); } catch (error2) {}
    }

    // 宿主同时提供 webServer 与 connection 时把状态挂出去（缺任一就不挂，不阻塞 headless / 桌面端；若稍后就绪或热重载则补挂）
    try {
      const webServer = typeof ctx.get === "function" ? ctx.get("webServer") : undefined;
      const connection = typeof ctx.get === "function" ? ctx.get("connection") : undefined;
      if (!mountCoreRoute(ctx, webServer, connection) && typeof ctx.inject === "function") {
        let mountedWs = null;
        let mountedConn = null;
        ctx.inject(["webServer", "connection"], (child) => {
          const ws = typeof child.get === "function" ? child.get("webServer") : child.webServer;
          const conn = typeof child.get === "function" ? child.get("connection") : child.connection;
          if (!ws || !conn || (ws === mountedWs && conn === mountedConn)) return;
          if (mountCoreRoute(child, ws, conn, () => {
            if (mountedWs === ws && mountedConn === conn) { mountedWs = null; mountedConn = null; }
          })) {
            mountedWs = ws;
            mountedConn = conn;
          }
        });
      }
    } catch (error) {}
  },
};
