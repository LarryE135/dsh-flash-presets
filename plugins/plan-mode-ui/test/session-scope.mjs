// 面板绑定对话、设置页管全局：取消「仅本会话」后的语义
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";

const HERE = dirname(fileURLToPath(import.meta.url));
let seq = 0;
const tempHomes = [];
process.on("exit", () => { for (const d of tempHomes) { try { rmSync(d, { recursive: true, force: true }); } catch {} } });

async function boot(globalTier, opts = {}) {
  const home = mkdtempSync(join(tmpdir(), "pmui-scope-"));
  tempHomes.push(home);
  if (opts.noStateFile !== true) {
    mkdirSync(join(home, "plan-mode-ui"), { recursive: true });
    const content = opts.rawState !== undefined
      ? opts.rawState
      : { version: 1, default: { tier: globalTier, scope: "always", max: false }, sessions: {} };
    writeFileSync(join(home, "plan-mode-ui", "state.json"), JSON.stringify(content));
  }
  process.env.DSH_HOME = home;
  const handlers = new Map();
  let route = null;
  const { default: plugin } = await import("../lib/index.js?scope" + (++seq) + "-" + Date.now());
  const connection = { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined };
  const ctx = {
    get: (n) => (n === "connection" ? connection : undefined),
    on: (n, fn) => handlers.set(n, fn),
    inject: () => {}, effect: (fn) => { try { fn(); } catch (e) {} },
    webServer: { register: (spec) => { if (String(spec.path).endsWith("/state")) route = spec.handler; return () => {}; } },
    systemPrompt: { section: () => {}, getSectionOrder: () => 500 },
    logger: { warn() {}, info() {} }
  };
  plugin.apply(ctx);
  const call = (sid, method, body) => new Promise((resolve) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = "/api/plan-mode/state" + (sid === null ? "" : "?session=" + encodeURIComponent(sid));
    req.headers = { host: "127.0.0.1:3081", "content-type": "application/json", "x-plan-mode-client": "1" };
    const res = { writeHead() {}, end(text) { resolve(JSON.parse(text)); } };
    route(req, res);
    if (method === "POST") { req.emit("data", Buffer.from(JSON.stringify(body || {}))); req.emit("end"); }
  });
  return { get: (sid) => call(sid, "GET"), post: (sid, body) => call(sid, "POST", body) };
}

// P1：面板写会话 = 只影响这个对话
{
  const c = await boot("light");
  const before = await c.get("A");
  if (before.tier !== "light" || before.settings.source !== "default") throw new Error("P1 前置失败：" + JSON.stringify(before.settings));
  await c.post("A", { tier: "assess" });
  const a = await c.get("A");
  const b = await c.get("B");
  if (a.tier !== "assess" || a.settings.source !== "session") throw new Error("P1 会话 A 未生效：" + a.tier + "/" + a.settings.source);
  if (b.tier !== "light" || b.settings.source !== "default") throw new Error("P1 会话 B 被牵连：" + b.tier + "/" + b.settings.source);
  console.log("PASS P1 面板写会话：A=assess/session，B 仍 light/default");
}

// P2：设置页写全局 → 已个性化的会话不受影响，其余跟随
{
  const c = await boot("light");
  await c.post("A", { tier: "assess" });
  await c.post(null, { tier: "off" });
  const a = await c.get("A");
  const b = await c.get("B");
  if (a.tier !== "assess") throw new Error("P2 个性化会话被全局覆盖：" + a.tier);
  if (b.tier !== "off") throw new Error("P2 未个性化的会话没跟随全局：" + b.tier);
  console.log("PASS P2 设置页写全局：A 保持 assess，B 跟随变 off");
}

// P3：恢复全局默认 → 删掉会话行、回到跟随
{
  const c = await boot("light");
  await c.post("A", { tier: "assess" });
  const r = await c.post("A", { reset: true });
  if (r.ok !== true) throw new Error("P3 reset 响应异常：" + JSON.stringify(r));
  const a = await c.get("A");
  if (a.tier !== "light" || a.settings.source !== "default") throw new Error("P3 reset 后仍为：" + a.tier + "/" + a.settings.source);
  const again = await c.post("A", { reset: true });   // 幂等
  if (again.ok !== true) throw new Error("P3 reset 不幂等");
  console.log("PASS P3 reset 回到跟随全局（且幂等）");
}

// P4：pin 字段已退役但被忽略（旧缓存客户端不报错）
{
  const c = await boot("light");
  await c.post("A", { tier: "full", pin: true });          // 旧客户端写法（同时验证 full→assess 静默迁移）
  if ((await c.get("A")).tier !== "assess") throw new Error("P4 带 pin 的旧客户端写入迁移失败");
  const r = await c.post("A", { pin: false });             // 旧的"取消勾选"
  if (r.ok !== true) throw new Error("P4 pin:false 应当被忽略并返回 ok，实际 " + JSON.stringify(r));
  if ((await c.get("A")).settings.source !== "session") throw new Error("P4 pin:false 不该再删除会话行");
  console.log("PASS P4 pin 字段被忽略（前向兼容，无副作用）");
}

// P5：会话行按 LRU 淘汰（超出 SETTINGS_MAX 丢最久未写的）
{
  const c = await boot("light");
  for (let i = 0; i < 55; i++) await c.post("s" + i, { tier: "assess" });
  const first = await c.get("s0");
  const recent = await c.get("s54");
  const meta = await c.get("s54");
  if (recent.tier !== "assess") throw new Error("P5 最近写入的行丢了");
  if (first.settings.source === "session") throw new Error("P5 最久没写的行没被淘汰");
  if (meta.settings.overrides > 50) throw new Error("P5 会话行超过上限：" + meta.settings.overrides);
  console.log("PASS P5 LRU 淘汰（" + meta.settings.overrides + " 行，最旧的被丢）");
}

// 整数形式的会话 ID 会被 JS 对象自动按数值排序，LRU 必须独立记录。
{
  const c = await boot("off");
  for (let i = 51; i >= 1; i--) await c.post(String(i), { tier: "light" });
  if ((await c.get("1")).tier !== "light" || (await c.get("51")).tier !== "off") throw new Error("数字 ID 淘汰顺序错误");
  await c.post("50", { tier: "assess" });
  await c.post("extra", { tier: "light" });
  if ((await c.get("50")).tier !== "assess" || (await c.get("49")).tier !== "off") throw new Error("LRU 重写未刷新");
  if ((await c.post("", { tier: "assess" })).ok !== false || (await c.get(null)).tier !== "off") throw new Error("空会话 ID 误写全局");
}

// P6：客户端不再有「仅本会话 / 作用域」，且区分两个写入目标
{
  const raw = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");
  // 注释里保留"为什么取消"的说明是有价值的，这里只检查真正会被渲染/执行的代码
  const src = raw.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  for (const bad of ["仅本会话", "作用域", "onlyThis", "pin: e.target.checked"]) {
    if (src.includes(bad)) throw new Error("P6 客户端仍含已移除的概念：" + bad);
  }
  if (!src.includes('commit(patch, target)')) throw new Error("P6 commit 没有 target 参数");
  if (!src.includes('commit({ tier: t.id }, "session")')) throw new Error("P6 面板没有写会话");
  if (!src.includes('commit({ tier: id }, "global")')) throw new Error("P6 设置页没有写全局");
  // 恢复入口已按需求移除（服务端 reset 能力保留，供脚本使用）
  if (src.includes("resetSession") || src.includes("恢复全局默认")) throw new Error("P6 面板仍残留恢复全局默认入口");
  console.log("PASS P6 客户端：无「仅本会话」，面板写会话 / 设置页写全局 / 无恢复入口");
}

// P7：新装默认设置必须为「关闭 + 自动」（tier="off", scope="auto"），且不覆盖已有 state.json
{
  const fresh = await boot(undefined, { noStateFile: true });
  const g0 = await fresh.get("fresh-1");
  if (g0.tier !== "off" || g0.scope !== "auto" || g0.max !== false || g0.autoApprove !== false) {
    throw new Error("P7 新装无 state.json 时默认应为 off+auto，实际：" + JSON.stringify(g0));
  }
  if (g0.settings.default.tier !== "off" || g0.settings.default.scope !== "auto") {
    throw new Error("P7 settings.default 应为 off+auto，实际：" + JSON.stringify(g0.settings.default));
  }

  const partial = await boot(undefined, { rawState: { version: 1, default: { tier: "invalid", scope: "invalid" }, sessions: {} } });
  const g1 = await partial.get("fresh-2");
  if (g1.tier !== "off" || g1.scope !== "auto") {
    throw new Error("P7 缺省/非法 default 字段应兜底回 off+auto，实际：" + JSON.stringify(g1));
  }

  let loadedMod = null;
  globalThis.window = { __ModuleLoader__: { load: (m) => { loadedMod = m; } } };
  await import("../lib/client.js?defaultoff=" + Date.now());
  const exp = loadedMod.factory(() => ({}));
  const S = exp.__debug;
  if (S.tier !== "off" || S.scope !== "auto" || S.gTier !== "off" || S.gScope !== "auto") {
    throw new Error("P7 client.js 初始默认状态应为 off+auto，实际：" + JSON.stringify({ tier: S.tier, scope: S.scope, gTier: S.gTier, gScope: S.gScope }));
  }
  console.log("PASS P7 新装默认与兜底均为 关闭+自动（off + auto），client 初始态一致");
}
