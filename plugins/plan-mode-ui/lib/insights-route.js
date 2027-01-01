import { admitHostRequest, readService, sameOrigin, sendJson } from "./host-auth.js?api=3";
import { sessionTools } from "./tool-concurrency.js?api=6";
import { inspectSession } from "./insights.js?api=4";
import { promptCacheAttached } from "./prompt-cache.js?api=4";
import { aliasCandidates, loadAliasMap, presetAliasesAttached } from "./preset-alias.js?api=6";
import { createSessionInspector } from "./plan-paths.js?api=4";

const { isSubagent } = createSessionInspector();

function optional(ctx, name) {
  try { return readService(ctx, name); } catch { return undefined; }
}

function compactionView(live, preset) {
  const settings = live ?? preset;
  if (!settings) return null;
  const view = { live: !!live, sources: {}, modelPolicies: !!live?.modelPolicies?.length };
  // 宿主的比例与预设的固定预算是两种保留策略，不能拼成同时生效的两个配置。
  const retention = Number.isFinite(live?.retainTokens) || Number.isFinite(live?.retainRatio) ? live : preset;
  const budgets = settings.retainTail === false ? ["quoteTokens"] : ["retainTokens", "retainRatio"];
  for (const field of ["auto", "thresholdRatio", ...budgets]) {
    const value = field === "retainTokens" || field === "retainRatio" ? retention?.[field] : settings[field];
    if (field === "auto" ? typeof value !== "boolean" : !Number.isFinite(value)) continue;
    view[field] = value;
    const source = preset?.sources?.[field];
    view.sources[field] = field === "retainRatio" && retention === live ? "host"
      : value === preset?.[field] && ["default", "env", "panel", "profile", "compaction-basic"].includes(source)
      ? source : "host";
  }
  return view;
}

function configuration(ctx, agent, config, settings, aliases) {
  const scope = agent.ctx ?? ctx;
  const registry = optional(ctx, "agentPresets");
  function service(name) {
    // RC 的预设私有服务（尤其 compaction）只能由挂载该预设的 registry 找到。
    try {
      const scoped = registry?.serviceFor?.(agent, name);
      if (scoped != null) return scoped;
    } catch {}
    return optional(scope, name);
  }
  const ptc = service("ptcRuntime");
  const format = ptc?.programFormat;
  let preset = agent.session.header?.agentPreset;
  if (typeof registry?.presetForSession === "function") {
    try { preset = registry.presetForSession(agent.session); } catch {}
  }
  let composed = null;
  if (typeof registry?.composedPreset === "function" && agent.ctx) {
    try { composed = registry.composedPreset(agent.ctx) ?? null; } catch {}
  }
  // 别名挂载或运行期切换（如旧 v3 → v3.5、v3.7 / v3 balance → v3.5 balance、或切到 standard）时，
  // 无条件优先使用实际挂载的 composedPreset；旧组合包只传了 v3 与 balance 共用的 presetCompaction。
  const effectivePreset = typeof composed === "string" && composed ? composed : preset;
  const byId = config.presetCompactionById ?? {};
  let presetConfig = typeof effectivePreset === "string" && Object.hasOwn(byId, effectivePreset)
    ? byId[effectivePreset]
    : null;
  if (!presetConfig && typeof effectivePreset === "string") {
    let defined = false;
    try { defined = registry?.definitions?.has?.(effectivePreset) === true; } catch { defined = true; }
    if (!defined) {
      const legacy = effectivePreset === "flash-lean-ptc-v3-5" || effectivePreset === "flash-lean-ptc-v3" || effectivePreset === "flash-lean-ptc-v3-balance";
      const alias = aliasCandidates(aliases, effectivePreset).find(id => Object.hasOwn(byId, id));
      presetConfig = (legacy && config.presetCompaction) || (alias ? byId[alias] : null);
    }
  }
  return {
    preset: typeof preset === "string" ? preset.slice(0, 100) : null,
    plan: { tier: settings.tier, source: settings.source, autoApprove: settings.autoApprove },
    components: {
      promptCache: promptCacheAttached(optional(ctx, "systemPrompt")),
      aliases: presetAliasesAttached(registry),
      deliveryGateEnabled: typeof config.deliveryGateEnabled === "boolean" ? config.deliveryGateEnabled : null,
    },
    tools: sessionTools(service("tools") ?? optional(ctx, "tools"), agent),
    ptcMode: format === "function-body" ? "per-call"
      : format === "repl" || format === "scoped-repl" ? "persistent-in-memory"
      : format === "script" ? "vm-script" : null,
    compaction: compactionView(service("compaction")?.config, presetConfig),
  };
}

export function createInsightsHandler(ctx, { config, evidence, agents, isSafeSessionId, settingsFor, alive = () => true }) {
  // 不打开归档会话，不读由请求指定的路径，也不回退到“最后一个活跃会话”。
  const aliases = loadAliasMap();
  const inFlight = new WeakMap();
  function find(id) {
    const registry = optional(ctx, "agents");
    const agent = typeof registry?.get === "function" ? registry.get(id) : agents.get("id:" + id);
    const s = agent?.session;
    if (!s || s.id !== id || isSubagent(s)) return null;
    return agent;
  }

  return async (req, res, peer) => {
    const reject = (status, message) => sendJson(res, status, { ok: false, message });
    if (!alive()) return reject(409, "plugin detached");
    const auth = admitHostRequest(ctx, req, peer);
    if (!auth.ok) return reject(auth.status, auth.message);
    if (req.method !== "GET") return reject(405, "method not allowed");
    if (!sameOrigin(req, "GET") || req.headers["x-plan-mode-client"] !== "1") return reject(403, "forbidden");
    let ids;
    try { ids = new URL(req.url, "http://localhost").searchParams.getAll("session"); }
    catch { return reject(400, "invalid url"); }
    const id = ids[0];
    if (ids.length !== 1 || !isSafeSessionId(id)) return reject(400, "session required");
    try {
      const agent = find(id);
      if (!agent) return reject(404, "session unavailable");
      const session = agent.session;
      let task = inFlight.get(session);
      if (!task) {
        task = inspectSession(session, evidence.forSession(session)).finally(() => inFlight.delete(session));
        inFlight.set(session, task);
      }
      const snapshot = await task;
      if (!alive()) return reject(409, "plugin detached");
      if (find(id)?.session !== session) return reject(404, "session unavailable");
      if (!snapshot) return reject(503, "session events unavailable");
      const runtime = configuration(ctx, agent, config, settingsFor("id:" + id), aliases);
      return sendJson(res, 200, { ok: true, session: id, runtime, ...snapshot });
    } catch {
      return reject(503, "session insights unavailable");
    }
  };
}
