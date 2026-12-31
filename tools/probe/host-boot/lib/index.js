// CI 专用探针：和 dsh-flash-presets 装进同一个 profile，在真实 DSH 宿主启动后读取
//   插件行（loader）/ 预设列表与历史 id 解析 / #29 评审超时守卫 / 原生计划模式服务与 /plan 命令 / fl_bash 注册与执行，
// 结果写到 $DSH_HOST_PROBE_OUT 后退出进程。只读宿主状态；建的那个会话落在 CI 的临时 DSH_HOME 里。
// 断言不写在这里（探针只采集），见 tools/probe/host-boot-check.mjs。
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { waitForHost } from "./ready.js";

function reqHttp(base, method, reqPath, headers, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : (typeof body === "string" ? body : JSON.stringify(body));
    const h = { ...headers };
    if (payload !== null && h["content-length"] === undefined) h["content-length"] = Buffer.byteLength(payload);
    const req = http.request({
      hostname: base.hostname,
      port: Number(base.port),
      method,
      path: reqPath,
      headers: h,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    req.setTimeout(5000, () => { req.destroy(new Error("http probe timeout")); });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

export const name = "dsh-host-boot-probe";
export const inject = ["tools"];

const text = (e) => String((e && (e.stack || e.message)) || e).split("\n").slice(0, 3).join(" | ");

export function apply(ctx) {
  const out = process.env.DSH_HOST_PROBE_OUT;
  if (!out) return;
  const mode = process.env.DSH_HOST_PROBE_MODE;
  const singlePreset = mode === "standalone" ? "flash-lean-ptc-v3-5" : mode === "fallback" ? "flash-lean-ptc-v3-7" : null;
  const r = { pid: process.pid, platform: process.platform, arch: process.arch, node: process.version };
  setTimeout(async () => {
    const start = performance.now();
    try {
      r.inventory = await waitForHost(ctx, 15_000, mode === "standalone");
      r.readyMs = Math.round(performance.now() - start);
    } catch (error) {
      console.error(text(error));
      process.exit(1);
    }
    const step = async (key, fn) => { try { r[key] = await fn(); } catch (error) { r[key + "Error"] = text(error); } };
    await step("tools", () => {
      // DSH 0.3 通过 getAll 枚举工具，0.2 用 schemas。保留重复名称供检查器判定重复注册。
      const tools = typeof ctx.tools.getAll === "function" ? ctx.tools.getAll() : ctx.tools.schemas();
      return tools.map((tool) => tool.name).sort();
    });
    await step("flBashRegistered", () => ctx.tools.get("fl_bash") !== undefined);
    await step("loaderRows", () => [...ctx.loader.entries()]
      .filter((e) => !e.options.group && /flash|fl-bash|ptc-runtime|delivery-gate|plan-mode-ui/.test(String(e.options.id)))
      .map((e) => ({ id: e.options.id, name: e.options.name, disabled: !!e.disabled, config: /^preset-/.test(String(e.options.id)) ? undefined : e.options.config })));
    await step("presets", async () => await ctx.get("agentPresets").list());
    // 较早的 DSH 没有 runtimeVersion。探针通过本地链接安装，必须从实际 CLI 所在的依赖树解析版本。
    await step("runtimeVersion", () => ctx.get("profileContext")?.runtimeVersion ??
      createRequire(fs.realpathSync(process.argv[1]))("@deepseek-ai/dsh-agent-preset-registry/package.json").version);
    await step("resolveLegacy", async () => {
      const ap = ctx.get("agentPresets");
      const o = {};
      for (const id of ["flash-lean-ptc-v3-5", "flash-lean-ptc-v3-5-balance", "flash-lean-ptc-v3", "flash-lean-ptc-v3-7", "flash-lean-ptc-v3-balance", "flash-lean-ptc-v3-6", "flash-lean-ptc-v3-lite", "flash-lean-ptc-v1", "flash-lean-ptc-v2", "flash-lean-ptc", "flash-lean"]) {
        try { o[id] = (await ap.resolve(id)).id; } catch (error) { o[id] = "ERR " + String((error && error.code) || "") + " " + text(error).slice(0, 120); }
      }
      return singlePreset ? { [singlePreset]: o[singlePreset] } : o;
    });
    // 新建真实测试会话，逐个比对预设解析、文档、挂载与会话投影。只在探针用的临时 DSH_HOME 中运行。
    await step("presetMounts", async () => {
      const ap = ctx.get("agentPresets");
      const results = {};
      for (const id of Object.keys(r.resolveLegacy)) {
        const doc = await ap.readDocument(id);
        const result = results[id] = { document: doc.agentPreset };
        const created = await ctx.get("agents").create({
          sessionId: "session-host-boot-" + Date.now() + "-" + id,
          meta: { cwd: os.tmpdir(), agentPreset: id },
          agentOptions: { provider: "deepseek", model: "deepseek-chat" },
          setup: async agentCtx => { result.mount = (await ap.mount(agentCtx, id)).id; },
        });
        const agent = created.agent ?? created;
        if (typeof ap.presetForSession === "function") result.projected = ap.presetForSession(agent.session);
        result.header = agent.session.header.agentPreset;
        // 0.4 可以成功挂载却忽略 retainTokens。读取实际挂载的隔离引擎，不能只看 dump。
        const cfg = ap.serviceFor?.(agent, "compaction")?.config;
        if (cfg) result.compaction = {
          thresholdRatio: cfg.thresholdRatio, retainTokens: cfg.retainTokens, retainTail: cfg.retainTail, quoteTokens: cfg.quoteTokens,
        };
        if (typeof agent.ctx.tools.getAll === "function") {
          result.top = agent.ctx.tools.getAll(agent).map(t => t.name);
          result.reachable = ["read", "glob", "grep"].filter(name => agent.ctx.tools.get(name, agent) !== undefined);
        }
        // 通过宿主的打开会话入口恢复刚才的测试记录，避免只验证了仍在内存中的 Agent。
        const sessionId = agent.session.id;
        await created.dispose();
        const resumed = await ctx.get("sessionController").resolveAgent(sessionId);
        if (resumed.error) throw resumed.error;
        result.reopened = ap.composedPreset(resumed.agent.ctx);
        result.reopenedHeader = resumed.agent.session.header.agentPreset;
      }
      return results;
    });
    if (singlePreset) {
      fs.writeFileSync(out, JSON.stringify(r, null, 2));
      process.exit(0);
    }
    if (!mode || mode === "default") {
      await step("selection", async () => {
        const ap = ctx.get("agentPresets");
        const id = "flash-lean-ptc-v3-5";
        const created = await ctx.get("agents").create({
          sessionId: "session-host-boot-selection-" + Date.now(),
          meta: { cwd: os.tmpdir(), agentPreset: id },
          agentOptions: { provider: "deepseek", model: "deepseek-chat" },
          setup: async agentCtx => { await ap.mount(agentCtx, id); },
        });
        const session = (created.agent ?? created).session;
        const sid = session.id;
        // 模拟旧会话切换后留下的历史 ID，验证重开优先使用最后一次选择。
        session.append("agent-preset/selected", { agentPreset: "flash-lean-ptc-v3" });
        session.append("agent-preset/selected", { agentPreset: "flash-lean-ptc-v3-7" });
        await created.dispose();
        const resumed = await ctx.get("sessionController").resolveAgent(sid);
        if (resumed.error) throw resumed.error;
        return { header: resumed.agent.session.header.agentPreset, reopened: ap.composedPreset(resumed.agent.ctx) };
      });
    }
    await step("cuaTools", () => typeof ctx.get("cuaTools")?.mount === "function");
    // #29：run_code 里调 exit_plan_mode 却没给 timeoutMs ≥ 600000 → 宿主管线在派发前拒绝
    // 使用真实挂载的计划模式会话而非假桩对象，以兼容 0.4.1-alpha.1 新增的 dsh-permission-presets Auto 守卫（会读取 session.snapshotEvents）。
    await step("guard29", async () => {
      const ap = ctx.get("agentPresets");
      const created = await ctx.get("agents").create({
        sessionId: "session-host-boot-guard29-" + Date.now(),
        meta: { cwd: os.tmpdir(), agentPreset: "flash-lean-ptc-v3-5" },
        agentOptions: { provider: "deepseek", model: "deepseek-chat" },
        setup: async (agentCtx) => { await ap.mount(agentCtx, "flash-lean-ptc-v3-5"); },
      });
      const agent = created.agent ?? created;
      try {
        const planMode = ap.serviceFor(agent, "planMode");
        planMode.set(agent, true);
        if (!planMode.loggedActive(agent.session)) throw new Error("guard29 requires an active plan-mode session");
        const code = "await exit_plan_mode({ plan: '# t' })";
        const checkGuard = (ctx.tools.checkGuards ?? ctx.tools.guardReason).bind(ctx.tools);
        const deny = checkGuard({ name: "run_code", callId: "g1", arguments: { code }, agent });
        const allow = checkGuard({ name: "run_code", callId: "g2", arguments: { code, timeoutMs: 600000 }, agent });
        const reason = deny === undefined ? null : typeof deny === "string" ? deny : String(deny.reason);
        return { denied: reason !== null && reason.includes("timeoutMs"), allowedWith600000: allow === undefined };
      } finally {
        await created.dispose();
      }
    });
    // 原生计划模式：在 lean-v3.5 预设上建一个会话（不发任何 LLM 请求），走插件依赖的两条通道
    //   planMode.set() 的返回值（committed / noop）与 commands.execute(agent, "/plan" | "/plan off", [], signal)
    await step("plan", async () => {
      const o = {};
      r.planPartial = o;
      const ap = ctx.get("agentPresets");
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "host-boot-probe-"));
      const created = await ctx.get("agents").create({
        sessionId: "session-host-boot-probe-" + Date.now(),
        meta: { cwd, agentPreset: "flash-lean-ptc-v3-5" },
        agentOptions: { provider: "deepseek", model: "deepseek-chat" },
        setup: async (agentCtx) => { await ap.mount(agentCtx, "flash-lean-ptc-v3-5"); },
      });
      const agent = created.agent ?? created;
      const seen = [];
      const off = ctx.on("session/event", (session, ev) => {
        if (session === agent.session && /^(plan|command)\//.test(String(ev.type))) seen.push(ev.type + (ev.data && ev.data.active !== undefined ? ":" + ev.data.active : ""));
      });
      const svc = ap.serviceFor(agent, "planMode");
      o.service = svc !== undefined && svc !== null && typeof svc.set === "function";
      if (o.service) {
        o.setOn = svc.set(agent, true);
        // 规划工具可能只在 run_code 中可用，必须在进入计划模式后查询当前会话。
        const tools = agent.ctx.tools;
        const names = ["exit_plan_mode", "ask_user_question"];
        o.planTools = names.filter(name => tools.get(name, agent) !== undefined);
        const root = tools.selectBaseRoot?.(agent);
        if (typeof root?.bindings === "function") {
          o.planSdk = root.bindings(agent).map(t => t.name).filter(name => names.includes(name));
        }
        o.setOnAgain = svc.set(agent, true);
        o.setOff = svc.set(agent, false);
      }
      const signal = new AbortController().signal;
      const cmds = ctx.get("commands");
      const on = await cmds.execute(agent, "/plan", [], signal);
      o.cmdPlan = on && on.result ? on.result.kind : String(on);
      o.activeAfterPlan = o.service ? svc.loggedActive(agent.session) : undefined;
      const offed = await cmds.execute(agent, "/plan off", [], signal);
      o.cmdPlanOff = offed && offed.result ? offed.result.kind : String(offed);
      o.activeAfterOff = o.service ? svc.loggedActive(agent.session) : undefined;
      await new Promise((res) => setTimeout(res, 200));
      o.events = seen;
      try { if (typeof off === "function") off(); } catch (error) {}
      return o;
    });
    // HTTP 路由宿主身份鉴权实测（Issue #945）：对真实监听端口发起无 Cookie / 伪造 Host / 真实签名 Cookie 请求
    await step("httpAuth", async () => {
      const ws = ctx.get("webServer");
      const conn = ctx.get("connection");
      if (!ws || typeof ws.getOrigin !== "function") return { skipped: "no-webServer" };
      const origin = ws.getOrigin();
      const base = new URL(origin);
      const baseHdrs = { host: base.host, origin, "sec-fetch-site": "same-origin", "x-plan-mode-client": "1", "content-type": "application/json" };
      const sid = "host-boot-auth";
      const out = {
        unauthGetState: (await reqHttp(base, "GET", "/api/plan-mode/state?session=" + sid, baseHdrs)).status,
        unauthPostState: (await reqHttp(base, "POST", "/api/plan-mode/state?session=" + sid, baseHdrs, { tier: "off" })).status,
        unauthPostProgress: (await reqHttp(base, "POST", "/api/plan-mode/progress", baseHdrs, { session: sid, action: "reset" })).status,
        unauthGetCore: (await reqHttp(base, "GET", "/api/flash-presets/core", baseHdrs)).status,
        unauthGetSettings: (await reqHttp(base, "GET", "/api/flash-presets/settings", baseHdrs)).status,
        unauthPostSettings: (await reqHttp(base, "POST", "/api/flash-presets/settings", baseHdrs, { context: { resetAll: true } })).status,
        badHostPostState: (await reqHttp(base, "POST", "/api/plan-mode/state?session=" + sid, {
          ...baseHdrs, host: "evil.example", origin: "http://evil.example",
        }, { tier: "off" })).status,
        authCookieAvailable: false,
      };
      // DSH 0.3 的 Web 入口由宿主事件提供，旧版直接使用 connection 服务。
      const entries = [];
      const legacy = typeof conn?.authenticatedUrl === "function";
      if (!legacy) ctx.emit(ws, "webserver/entry-url", base.href, entries);
      const entry = legacy ? conn.authenticatedUrl(origin) : entries.find((e) => e.open)?.url;
      if (entry) {
        out.hasAuthenticatedUrl = true;
        const authUrl = new URL(entry);
        if (authUrl.origin !== base.origin) throw new Error("Web entry origin mismatch");
        const login = await reqHttp(base, "GET", authUrl.pathname + authUrl.search, { host: base.host });
        const rawSetCookie = login.headers["set-cookie"];
        const cookieList = Array.isArray(rawSetCookie) ? rawSetCookie : (typeof rawSetCookie === "string" ? [rawSetCookie] : []);
        const authCookie = cookieList.find((c) => /^dsh-auth-/i.test(String(c))) || cookieList[0] || "";
        const cookiePair = typeof authCookie === "string" ? authCookie.split(";")[0] : "";
        if (cookiePair.length > 0) {
          out.authCookieAvailable = true;
          const authHdrs = { ...baseHdrs, cookie: cookiePair };
          const gState = await reqHttp(base, "GET", "/api/plan-mode/state?session=" + sid, authHdrs);
          const pState = await reqHttp(base, "POST", "/api/plan-mode/state?session=" + sid, authHdrs, { tier: "light" });
          await reqHttp(base, "POST", "/api/plan-mode/state?session=" + sid, authHdrs, { reset: true });
          const badOrigin = await reqHttp(base, "POST", "/api/plan-mode/state?session=" + sid, { ...authHdrs, origin: "http://evil.example" }, { tier: "off" });
          const noClientHdrs = { host: base.host, origin, "sec-fetch-site": "same-origin", "content-type": "application/json", cookie: cookiePair };
          const noClient = await reqHttp(base, "POST", "/api/plan-mode/state?session=" + sid, noClientHdrs, { tier: "off" });
          const pProg = await reqHttp(base, "POST", "/api/plan-mode/progress", authHdrs, { session: sid, action: "reset" });
          const gCore = await reqHttp(base, "GET", "/api/flash-presets/core", authHdrs);
          const gSet = await reqHttp(base, "GET", "/api/flash-presets/settings", authHdrs);
          const pSet = await reqHttp(base, "POST", "/api/flash-presets/settings", authHdrs, { context: { presets: { "flash-lean-ptc-v3-5": { thresholdRatio: 0.55 } } } });
          const pSetBadOrigin = await reqHttp(base, "POST", "/api/flash-presets/settings", { ...authHdrs, origin: "http://evil.example" }, { context: { resetAll: true } });
          const pSetNoClient = await reqHttp(base, "POST", "/api/flash-presets/settings", noClientHdrs, { context: { resetAll: true } });
          const pSetReset = await reqHttp(base, "POST", "/api/flash-presets/settings", authHdrs, { context: { resetAll: true } });
          out.authGetState = gState.status;
          out.authGetStateOk = gState.json?.ok === true;
          out.authPostState = pState.status;
          out.authPostStateTier = pState.json?.tier;
          out.authCrossOriginPost = badOrigin.status;
          out.authNoClientHdrPost = noClient.status;
          out.authPostProgress = pProg.status;
          out.authGetCore = gCore.status;
          out.authGetCoreOk = gCore.json?.ok === true;
          out.authGetSettings = gSet.status;
          out.authGetSettingsContext = gSet.json?.capabilities?.context === true;
          const runtime = gSet.json?.runtime;
          out.runtime = {
            preferFlBash: runtime?.preferFlBash,
            shellPreferenceConfigured: runtime?.shellPreferenceConfigured,
            shellIsolation: runtime?.shellIsolation,
            deliveryGateEnabled: runtime?.deliveryGateEnabled,
            promptCacheEnabled: runtime?.promptCacheEnabled,
          };
          out.authGetSettingsPresets = Array.isArray(gSet.json?.context?.presets) ? gSet.json.context.presets.length : 0;
          out.authPostSettings = pSet.status;
          out.authPostSettingsV35 = pSet.json?.context?.presets?.find((x) => x.id === "flash-lean-ptc-v3-5")?.effective?.thresholdRatio;
          out.authPostSettingsBal = pSet.json?.context?.presets?.find((x) => x.id === "flash-lean-ptc-v3-5-balance")?.effective?.thresholdRatio;
          out.authSettingsCrossOrigin = pSetBadOrigin.status;
          out.authSettingsNoClient = pSetNoClient.status;
          out.authPostSettingsReset = pSetReset.status;
          out.authPostSettingsResetV35 = pSetReset.json?.context?.presets?.find((x) => x.id === "flash-lean-ptc-v3-5")?.effective?.thresholdRatio;
        }
      }
      return out;
    });
    if (r.flBashRegistered === true) {
      await step("flBashDescription", () => ctx.tools.get("fl_bash").description);
      await step("flBashExec", async () => {
        const args = { command: 'echo probe-$((40+2)) "shell-$DSH_SHELL-$DSH_PROFILE"', workdir: process.cwd() };
        const signal = new AbortController().signal;
        const res = typeof ctx.tools.setExecutor !== 'function' && typeof ctx.tools.setRoot !== 'function'
          ? await ctx.tools.execute({ callId: 'probe-1', name: 'fl_bash', arguments: args, signal })
          : await ctx.tools.execute({ calls: [{ type: "tool-call", id: "probe-1", name: "fl_bash", arguments: JSON.stringify(args) }], signal });
        const s = JSON.stringify(res);
        return { ok: s.includes("probe-42") && /"exitCode":0/.test(s), shellEnv: s.includes("shell-1-web"), raw: s.slice(0, 600) };
      });
    }
    fs.writeFileSync(out, JSON.stringify(r, null, 2));
    process.exit(0);
  }, Number(process.env.DSH_HOST_PROBE_DELAY_MS || 0));
}
