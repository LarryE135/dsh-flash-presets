// P1-B 回归测试：client.js 分屏多对话隔离（每会话独立 phase/indicator/fire 与 panelSid 锚定）
// + 设置页只读运行状态摘要（/api/flash-presets/core）。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + JSON.stringify(extra))); failed += 1; }
  else console.log("✓ " + name);
}

// 构造最小 DOM / fetch 桩，驱动 client.js 的 __pull / __commit / __viewForSession / __formatCoreHealth
const fetched = [];
let activeSid = "sess-B";
const sessionPayloads = {
  "sess-A": {
    ok: true, tier: "assess", scope: "always", max: true, autoApprove: true,
    phase: "planning", native: true, indicator: "planning", autoFires: 1,
    settings: { source: "session", default: { tier: "light", scope: "auto", max: false, autoApprove: false } },
  },
  "sess-B": {
    ok: true, tier: "off", scope: "auto", max: false, autoApprove: false,
    phase: "idle", native: false, indicator: "idle", autoFires: 0,
    settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } },
  },
};

function makeElForSession(sid) {
  return {
    isConnected: true,
    closest: (sel) => (sel === "[data-conversation-session]" ? { getAttribute: (k) => (k === "data-conversation-session" ? sid : null) } : null),
  };
}

let loadedMod = null;
globalThis.window = {
  __ModuleLoader__: { load: (m) => { loadedMod = m; } },
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
};
globalThis.document = {
  hidden: false,
  get activeElement() { return makeElForSession(activeSid); },
  querySelectorAll: () => [],
  getElementById: () => null,
};
globalThis.fetch = async (url, init = {}) => {
  fetched.push({ url, method: init.method || "GET", credentials: init.credentials, body: init.body });
  const u = new URL(url, "http://127.0.0.1:4096");
  if (u.pathname === "/api/plan-mode/state") {
    const sid = u.searchParams.get("session") || activeSid;
    if ((init.method || "GET") === "POST") {
      const body = JSON.parse(init.body || "{}");
      if (u.searchParams.has("session")) {
        sessionPayloads[sid] = { ...(sessionPayloads[sid] || sessionPayloads["sess-B"]), ...body, settings: { source: "session", default: sessionPayloads["sess-B"].settings.default } };
      } else {
        const nextDef = { ...sessionPayloads["sess-B"].settings.default, ...body };
        for (const k of Object.keys(sessionPayloads)) {
          sessionPayloads[k].settings = { ...sessionPayloads[k].settings, default: nextDef };
          if (sessionPayloads[k].settings.source === "default") Object.assign(sessionPayloads[k], body);
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    const payload = sessionPayloads[sid] || sessionPayloads["sess-B"];
    return { ok: true, status: 200, json: async () => payload };
  }
  return { ok: false, status: 404, json: async () => ({ ok: false }) };
};

await import("../lib/client.js?split" + Date.now());
const exp = loadedMod.factory(() => ({}));
const S = exp.__debug;

// 1. 分屏独立会话视图：同时拉取 sess-A（planning/full）与 sess-B（idle/off），互不串态
await exp.__pull("sess-B");
await exp.__pull("sess-A");
const vA = exp.__viewForSession("sess-A");
const vB = exp.__viewForSession("sess-B");
ok("分屏视图 A 独立保留 planning / assess / native", vA.tier === "assess" && vA.phase === "planning" && vA.indicator === "planning" && vA.native === true, vA);
ok("分屏视图 B 独立保留 idle / off / non-native", vB.tier === "off" && vB.phase === "idle" && vB.indicator === "idle" && vB.native === false, vB);
ok("首帧拉取不播放 fire 动画", vA.firesReady === true && vA.fires === 1 && vA.fire === "", vA);

// 1b. sess-A 自动批准命中递增只触发 sess-A 的 fire，不波及 sess-B
sessionPayloads["sess-A"].autoFires = 2;
await exp.__pull("sess-A");
ok("sess-A autoFires 递增只触发 sess-A 的 fire", exp.__viewForSession("sess-A").fire === "b" && exp.__viewForSession("sess-B").fire === "", { a: exp.__viewForSession("sess-A"), b: exp.__viewForSession("sess-B") });

// 2. 面板锚定在 sess-A 时（即使键盘焦点停在 sess-B），commit(patch, "session") 仍精确写入 sess-A
activeSid = "sess-B";
S.open = true;
S.panelSid = "sess-A";
fetched.length = 0;
exp.__commit({ tier: "light" }, "session");
await new Promise((r) => setTimeout(r, 20));
const postA = fetched.find((f) => f.method === "POST");
ok("面板打开在 sess-A 时 POST 精确发往 ?session=sess-A 且带 same-origin", postA && postA.url === "/api/plan-mode/state?session=sess-A" && postA.credentials === "same-origin", postA);
ok("sess-A 写入不覆写 sess-B 缓存", exp.__viewForSession("sess-A").tier === "light" && exp.__viewForSession("sess-B").tier === "off", { a: exp.__viewForSession("sess-A"), b: exp.__viewForSession("sess-B") });

// 3. 写全局默认：同步跟随全局的 sess-B（source=default），绝不覆写已单独配置的 sess-A（source=session）
S.open = false;
S.panelSid = "";
fetched.length = 0;
exp.__commit({ tier: "assess" }, "global");
await new Promise((r) => setTimeout(r, 20));
ok("写全局默认只更新跟随全局的会话缓存，不动已覆盖会话", S.gTier === "assess" && exp.__viewForSession("sess-B").tier === "assess" && exp.__viewForSession("sess-A").tier === "light", { gTier: S.gTier, a: exp.__viewForSession("sess-A"), b: exp.__viewForSession("sess-B") });

// 4. S.by LRU 有界上限（≤ 32）
for (let i = 0; i < 40; i++) {
  const sid = "lru-" + i;
  sessionPayloads[sid] = {
    ok: true, tier: "light", scope: "auto", max: false, autoApprove: false,
    phase: "idle", native: false, indicator: "idle", autoFires: 0,
    settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } },
  };
  await exp.__pull(sid);
}
ok("S.by 缓存受 LRU 有界限制（≤ 32）", Object.keys(S.by).length <= 32, Object.keys(S.by).length);

// 5. 设置页只读运行状态摘要（__formatCoreHealth）
const hPatched = exp.__formatCoreHealth({ version: "0.3.5", installed: true, active: true, mode: "patched", targets: ["glob", "grep"], scopes: 2, witness: "glob=true grep=true" });
ok("运行状态摘要：补标生效格式化为并发优化已启用且不含内部调试串",
  hPatched && hPatched.ok === true && hPatched.tone === "active" && hPatched.badge === "并发优化已启用"
  && hPatched.hint.includes("0.3.5") && hPatched.hint.includes("2 个活跃对话") && !hPatched.hint.includes("n/a"), hPatched);

const hNative = exp.__formatCoreHealth({ version: "0.3.5", installed: true, active: true, mode: "native", targets: ["glob", "grep"], scopes: 1, witness: "glob=true grep=true" });
ok("运行状态摘要：DSH 原生支持显示「已生效（宿主原生）」",
  hNative && hNative.ok === true && hNative.tone === "active" && hNative.badge === "已生效（宿主原生）"
  && hNative.hint.includes("原生支持") && hNative.hint.includes("1 个活跃对话"), hNative);

const hStandby = exp.__formatCoreHealth({ version: "0.3.5", installed: true, active: false, mode: "standby", reason: "awaiting-session", targets: ["glob", "grep"], witness: "glob=n/a grep=n/a" });
ok("运行状态摘要：启动无会话时显示「就绪（随对话激活）」且不泄露 not-marked / n/a",
  hStandby && hStandby.ok === false && hStandby.tone === "ready" && hStandby.badge === "就绪（随对话激活）"
  && hStandby.hint.includes("打开对话后自动生效") && !hStandby.hint.includes("n/a") && !hStandby.hint.includes("not-marked"), hStandby);

const hDisabled = exp.__formatCoreHealth({ version: "0.3.5", installed: false, active: false, mode: "disabled", reason: "env:DSH_FLASH_PRESETS_CONCURRENCY=0", targets: [] });
ok("运行状态摘要：手动关闭显示「已手动关闭」",
  hDisabled && hDisabled.ok === false && hDisabled.tone === "off" && hDisabled.badge === "已手动关闭" && hDisabled.hint.includes("环境变量"), hDisabled);

ok("运行状态摘要：缺失 core（如独立安装 404）返回 null 静默隐藏", exp.__formatCoreHealth(null) === null && exp.__formatCoreHealth(undefined) === null);

// 6. 静态契约：读取 /api/flash-presets/core 且携带 credentials: 'same-origin'
const src = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");
ok("client.js 通过 CORE_API 只读读取 /api/flash-presets/core",
  src.includes('"/api/flash-presets/core"')
  && src.includes('credentials: "same-origin"')
  && (src.includes('fetch(CORE_API, { credentials: "same-origin"') || src.includes("fetchWithTimeout(CORE_API, coreOpts,")));

// A 保存中，首次加载其它会话。独立字段/全局写入的成功不得吞掉失败提示。
const normalFetch = globalThis.fetch;
const posts = [];
globalThis.fetch = (url, init) => init?.method === 'POST'
  ? new Promise(resolve => posts.push({ resolve, url, init }))
  : normalFetch(url, init);
const complete = async (index, success) => {
  const { resolve, url, init } = posts[index];
  resolve(success ? await normalFetch(url, init) : { ok: false, status: 503 });
  await new Promise(r => setTimeout(r, 10));
};
activeSid = "sess-A";
S.open = true;
S.panelSid = activeSid;
await exp.__pull(activeSid);
exp.__commit({ autoApprove: false }, "session");
sessionPayloads.fresh = { ...sessionPayloads["sess-B"], tier: "off", autoApprove: false };
await exp.__pull("fresh");
const fresh = exp.__viewForSession("fresh");
ok("A 提交时首次拉取另一会话保留该会话返回值", fresh.tier === "off" && fresh.autoApprove === false, fresh);
exp.__commit({ max: false }, "session");
await complete(1, true);
await complete(0, false);
ok("后发 Max 先成功，自动批准失败仍提示且只回滚对应字段", S.max === false && S.autoApprove && S.commitError.includes("503"));
exp.__commit({ autoApprove: false }, "session");
exp.__commit({ max: true }, "global");
await complete(2, false);
await complete(3, true);
ok("全局默认保存成功不清除会话错误", S.commitError.includes("503") && S.gMax && !S.max);
exp.__commit({ autoApprove: false }, "session");
await complete(4, true);
ok("同一字段重试成功才清除会话错误", S.commitError === "" && S.autoApprove === false);
exp.__commit({ autoApprove: true }, "session");
exp.__commit({ autoApprove: false }, "session");
ok("同一会话连续切换自动批准，只发出第一个请求", posts.length === 6 && !S.autoApprove);
await complete(5, true);
ok("第一笔成功后保留第二次选择，再提交关闭请求", posts.length === 7 && !S.autoApprove &&
  JSON.parse(posts[6].init.body).autoApprove === false);
await complete(6, true);
ok("自动批准最终关闭，界面和服务端一致", !sessionPayloads[activeSid].autoApprove && !S.autoApprove);
exp.__commit({ autoApprove: true }, "session");
exp.__commit({ autoApprove: false }, "session");
await complete(7, false);
await complete(8, false);
ok("两次写入都失败，回到已确认值且报错", !S.autoApprove && S.commitError.includes("503"));
globalThis.fetch = normalFetch;

// 辅栏请求在途时触发 LRU 淘汰。完成后同一会话仍可继续轮询。
{
  const realFetch = globalThis.fetch;
  const aux = "held-pane";
  await exp.__pull(aux);
  let release;
  globalThis.fetch = (url, init) => url.includes(aux)
    ? new Promise(resolve => { release = () => resolve(realFetch(url, init)); })
    : realFetch(url, init);
  const inFlight = exp.__pull(aux);
  for (let i = 0; i < 150; i++) await exp.__pull("other-" + i);
  release();
  await inFlight;
  globalThis.fetch = realFetch;
  const before = fetched.length;
  await exp.__pull(aux);
  ok("在途辅栏请求返回后能继续刷新", fetched.length === before + 1);
  S.open = true;
  S.panelSid = "";
  const postCount = fetched.filter(x => x.method === "POST").length;
  await exp.__commit({ tier: "light" });
  ok("空白草稿不能修改前一个会话", fetched.filter(x => x.method === "POST").length === postCount);
}

// 7. dispose 清理 panelSid
S.panelSid = "sess-A";
let finishAfterDispose;
let followUps = 0;
globalThis.fetch = (_url, options) => options.method === "POST"
  ? new Promise(resolve => { finishAfterDispose = resolve; })
  : (followUps++, Promise.resolve({ ok: false }));
exp.__commit({ max: true }, "session");
exp.dispose();
finishAfterDispose({ ok: true, json: async () => ({ ok: true }) });
await new Promise(r => setTimeout(r, 10));
ok("R7-P3 卸载后返回的 POST 不重启拉取", followUps === 0 && S.inFlight === 0);
globalThis.fetch = normalFetch;
ok("dispose 清空 panelSid", S.panelSid === "", S.panelSid);

if (failed > 0) {
  console.error("client-split-pane: " + failed + " failed");
  process.exit(1);
}
console.log("client-split-pane: all passed");
