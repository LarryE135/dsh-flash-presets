// flash-presets-core：挂载 glob/grep 只读并发安全标记，仅 inject tools/agents（不依赖 webServer）。
// 开关优先级：DSH_FLASH_PRESETS_CONCURRENCY=0 > config.toolConcurrency.enabled=false > 默认开启。
import { readFileSync } from "node:fs";
import { installToolConcurrency } from "./tool-concurrency.js?api=2";
import { admitHostRequest, readService, sameOrigin, sendJson } from "./host-auth.js?api=2";

let pkg = null;
try {
  pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
} catch (error) {
  pkg = null;
}

export const VERSION = typeof pkg?.version === "string" ? pkg.version : "0.0.0";
const TAG = "[flash-presets-core]";

const INITIAL_STATUS = Object.freeze({ version: VERSION, installed: false, active: false, mode: "not-mounted", reason: "not-mounted", targets: [], sweepMs: 0, witness: "n/a", scopes: 0 });
let status = INITIAL_STATUS;
let currentOwner = null;

export function coreStatus() {
  return status;
}

function patch(next) {
  status = Object.freeze({ ...status, ...next });
  return status;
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
        if (!sameOrigin(req, "GET")) {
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
    const myToken = Symbol("flash-presets-core");
    let ownerToken = myToken;
    status = INITIAL_STATUS;
    currentOwner = myToken;
    if (typeof ctx.effect === "function") {
      try { ctx.effect(() => () => { if (currentOwner === ownerToken) status = INITIAL_STATUS; }, "flash-presets-core: status reset"); } catch (error) {}
    }
    const cfg = config !== null && typeof config === "object" ? config : {};
    const tc = cfg.toolConcurrency !== null && typeof cfg.toolConcurrency === "object" ? cfg.toolConcurrency : {};
    try {
      const result = installToolConcurrency(ctx, {
        ...tc,
        version: VERSION,
        onStatus: (next) => { if (currentOwner !== ownerToken) return; try { patch(next); } catch (error) {} },
      });
      const installed = result !== null && typeof result === "object" && result.installed === true;
      patch({
        installed,
        active: installed ? status.active === true : false,
        mode: installed ? (status.mode && status.mode !== "not-mounted" ? status.mode : "standby") : "disabled",
        reason: result !== null && typeof result === "object" && result.reason !== undefined ? result.reason : (installed ? (status.reason === "not-mounted" ? "awaiting-session" : status.reason) : null),
        targets: result !== null && typeof result === "object" && Array.isArray(result.targets) ? result.targets : [],
        sweepMs: result !== null && typeof result === "object" ? Number(result.sweepMs ?? 0) : 0,
        witness: installed ? status.witness : "n/a",
        scopes: installed ? status.scopes : 0,
      });
    } catch (error) {
      const reason = String((error && error.message) || error);
      patch({ installed: false, active: false, mode: "error", reason, witness: "n/a", scopes: 0 });
      try { console.warn(TAG + " 未生效｜原因=" + reason + "｜其余功能不受影响（这一项只是让 glob/grep 并行）"); } catch (error2) {}
    }

    // 优先经 ctx.inject 挂载状态路由（webServer 重启时自动重挂）；若 inject 未同步挂载（如仅直挂属性的简化宿主），再回退直挂
    try {
      let mountedWs = null;
      let mountedConn = null;
      const tryMount = (targetCtx) => {
        let ws, conn;
        try { ws = readService(targetCtx, "webServer"); conn = readService(targetCtx, "connection"); } catch (error) { return false; }
        if (!ws || !conn || (ws === mountedWs && conn === mountedConn)) return false;
        if (mountCoreRoute(targetCtx, ws, conn, () => {
          if (mountedWs === ws && mountedConn === conn) { mountedWs = null; mountedConn = null; }
        })) {
          mountedWs = ws;
          mountedConn = conn;
          return true;
        }
        return false;
      };
      if (typeof ctx.inject === "function") {
        // Cordis ctx.inject 异步执行回调；只挂在 child 上，避免同步回退直挂 ctx 造成 webServer 重启泄漏旧路由
        ctx.inject(["webServer", "connection"], (child) => { tryMount(child); });
      } else {
        tryMount(ctx);
      }
    } catch (error) {}
  },
};
