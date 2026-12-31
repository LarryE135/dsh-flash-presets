import { setTimeout as sleep } from "node:timers/promises";

const services = ["loader", "agentPresets", "agents", "sessionController", "commands", "webServer"];
const modules = ["dsh-flash-presets", "dsh-flash-presets/fl-bash"];

async function inventory(ctx) {
  const svc = ctx.get("pluginInventory");
  const inv = typeof svc?.list === "function"
    ? await svc.list()
    : await (await import("@deepseek-ai/dsh-host-plugin-inventory")).readPluginInventory(ctx.root ?? ctx);
  return inv.entries.filter(e => modules.includes(e.moduleName))
    .map(({ moduleName, enabled, fiberPhase, meta, diagnostic }) => ({
      moduleName, enabled, fiberPhase, title: meta?.title, diagnostic,
    }));
}

function missingServices(ctx) {
  const missing = services.filter(name => !ctx.get(name));
  if (missing.length) return missing;
  // Web 服务注册早于端口绑定，监听前 getOrigin() 会抛错。
  try {
    if (ctx.get("webServer").getOrigin()) return [];
  } catch {}
  return ["webServer.listen"];
}

// 只轮询启动状态。清单查询也受同一个超时限制，实际业务探针只执行一次。
export async function waitForHost(ctx, timeoutMs = 15_000, standalone = false) {
  let timer, pending;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `宿主启动超时（${timeoutMs} ms），仍在等待 ${pending.join(", ")}`,
    )), timeoutMs);
  });
  try {
    for (;;) {
      pending = missingServices(ctx);
      if (!pending.length) {
        if (standalone) return [];
        pending = ["pluginInventory.list"];
        const rows = await Promise.race([inventory(ctx), timeout]);
        const failed = rows.find(e => e.fiberPhase === "failed");
        if (failed) throw new Error(`插件启动失败 ${failed.moduleName}（${failed.diagnostic ?? "无诊断"}）`);
        pending = modules.filter(name => !rows.some(e => e.moduleName === name && e.fiberPhase === "active"));
        if (!pending.length) return rows;
      }
      await Promise.race([sleep(100), timeout]);
    }
  } finally {
    clearTimeout(timer);
  }
}
