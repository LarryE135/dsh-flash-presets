// 为 glob/grep 等只读工具在运行期补充 isConcurrencySafe: () => true（含全局、各 agent 与 executable 决策点）。
// 开关：DSH_FLASH_PRESETS_CONCURRENCY=0 或 toolConcurrency.enabled=false；卸载时撤回自添标记。
const TAG = "[tool-concurrency]";
const MARK = Symbol.for("dsh-flash-presets.tool-concurrency");
const HOOK = Symbol.for("dsh-flash-presets.tool-concurrency.hook");
const DEFAULT_TARGETS = ["glob", "grep"];
const DEFAULT_SWEEP_MS = 500;
const WARMUP_MS = 1200;
const FAST_WINDOW_MS = 60000; // 启动前 60s 快扫，随后降频为慢扫兜底
const SLOW_SWEEP_MS = 5000;
const PROBE = { pattern: "*" };

function say(level, text) {
  try { (level === "error" ? console.error : console.info)(text); } catch (error) {}
}
function msgOf(error) {
  return String((error && error.message) || error);
}
function serviceOf(ctx, name) {
  try {
    if (ctx[name] !== undefined) return ctx[name];
    if (typeof ctx.get === "function") return ctx.get(name);
  } catch (error) {}
  return undefined;
}
function parseTargets(value) {
  if (Array.isArray(value)) return value.filter((x) => typeof x === "string" && x.length > 0);
  if (typeof value === "string") return value.split(",").map((x) => x.trim()).filter(Boolean);
  return DEFAULT_TARGETS.slice();
}
function getDef(tools, name, scope) {
  try { return scope === undefined ? tools.get(name) : tools.get(name, scope); } catch (error) { return undefined; }
}

export function markConcurrencySafe(tools, targets, scope) {
  const result = { marked: [], kept: [], missing: [], failed: [] };
  if (tools === undefined || tools === null || typeof tools.get !== "function") {
    result.failed.push("tools 服务不可用");
    return result;
  }
  for (const name of targets) {
    const def = getDef(tools, name, scope);
    if (def === undefined || def === null) { result.missing.push(name); continue; }
    if (typeof def.isConcurrencySafe === "function") { result.kept.push(name); continue; }
    try {
      def.isConcurrencySafe = () => true;
      if (def.isConcurrencySafe(PROBE) !== true) { delete def.isConcurrencySafe; result.failed.push(name + "（探测未返回 true）"); continue; }
      result.marked.push(name);
    } catch (error) {
      result.failed.push(name + "（" + msgOf(error) + "）");
    }
  }
  return result;
}

export function unmarkConcurrencySafe(tools, names, scope) {
  for (const name of Array.isArray(names) ? names : []) {
    try {
      const def = getDef(tools, name, scope);
      if (def !== undefined && def !== null && typeof def.isConcurrencySafe === "function") delete def.isConcurrencySafe;
    } catch (error) {}
  }
}

// 包装 tools.executable，在调度器判定并行的决策点即时补标
function installExecutableHook(tools, targetSet, onMark) {
  if (tools === null || tools === undefined || typeof tools.executable !== "function") return null;
  let previous = null;
  try { previous = tools[HOOK]; } catch (error) { previous = null; }
  if (previous !== null && previous !== undefined) return null;
  const original = tools.executable;
  const wrapped = function (name, scope, toolSet) {
    const def = original.call(this, name, scope, toolSet);
    try {
      if (def !== null && def !== undefined && targetSet.has(name) && typeof def.isConcurrencySafe !== "function") {
        def.isConcurrencySafe = () => true;
        if (typeof onMark === "function") onMark(def, name);
      }
    } catch (error) {}
    return def;
  };
  try {
    Object.defineProperty(tools, HOOK, { value: { original, wrapped }, configurable: true });
    tools.executable = wrapped;
  } catch (error) {
    return null;
  }
  return () => {
    try {
      if (tools.executable === wrapped) tools.executable = original;
      delete tools[HOOK];
    } catch (error) {}
  };
}

function witnessOf(tools, targets, scope) {
  return targets
    .map((name) => {
      let verdict = "n/a";
      try {
        const def = getDef(tools, name, scope);
        if (def !== undefined && def !== null && typeof def.isConcurrencySafe === "function") verdict = String(def.isConcurrencySafe(PROBE) === true);
      } catch (error) { verdict = "?"; }
      return name + "=" + verdict;
    })
    .join(" ");
}

function witnessAcross(tools, targets, agentList) {
  const scopes = [undefined, ...(Array.isArray(agentList) ? agentList : [])];
  let anyTrue = false;
  let anyFound = false;
  let activeAgents = 0;
  for (const agent of Array.isArray(agentList) ? agentList : []) {
    let agentTrue = false;
    for (const name of targets) {
      try {
        const def = getDef(tools, name, agent);
        if (def !== undefined && def !== null && typeof def.isConcurrencySafe === "function" && def.isConcurrencySafe(PROBE) === true) {
          agentTrue = true;
          break;
        }
      } catch (error) {}
    }
    if (agentTrue) activeAgents += 1;
  }
  const parts = targets.map((name) => {
    let verdict = "n/a";
    for (const sc of scopes) {
      let def;
      try { def = getDef(tools, name, sc); } catch (error) { def = undefined; }
      if (def === undefined || def === null) continue;
      anyFound = true;
      try {
        if (typeof def.isConcurrencySafe === "function" && def.isConcurrencySafe(PROBE) === true) {
          verdict = "true";
          anyTrue = true;
          break;
        }
        if (verdict === "n/a") verdict = "false";
      } catch (error) {
        if (verdict === "n/a") verdict = "?";
      }
    }
    return name + "=" + verdict;
  });
  return { witness: parts.join(" "), anyTrue, anyFound, activeAgents };
}

export function installToolConcurrency(ctx, options) {
  const opts = options !== null && typeof options === "object" ? options : {};
  const VERSION = typeof opts.version === "string" && opts.version.length > 0 ? opts.version : "0.0.0";
  const report = typeof opts.onStatus === "function" ? opts.onStatus : () => {};
  if (opts.enabled === false || process.env.DSH_FLASH_PRESETS_CONCURRENCY === "0") {
    const why = process.env.DSH_FLASH_PRESETS_CONCURRENCY === "0" ? "env:DSH_FLASH_PRESETS_CONCURRENCY=0" : "config:toolConcurrency.enabled=false";
    say("info", TAG + " v" + VERSION + " 未启用｜原因=" + why + "｜（默认开启；去掉这条配置或环境变量即可恢复）");
    report({ active: false, mode: "disabled", reason: why, witness: "n/a", scopes: 0 });
    return { installed: false, reason: why };
  }
  const targets = parseTargets(opts.tools);
  const sweepMs = Number.isFinite(Number(opts.sweepMs)) && Number(opts.sweepMs) >= 1000 ? Math.floor(Number(opts.sweepMs)) : DEFAULT_SWEEP_MS;
  const targetSet = new Set(targets);
  // lazy：决策点勾子上“顺手”标上的定义（不在扫描列表里），卸载时也要撤；设上限防长跑进程无界增长
  const LAZY_MAX = 512;
  const state = { tools: null, marked: new Map(), loggedScopes: 0, loggedWitness: false, timers: new Set(), hook: null, lazy: new Set(), disposed: false };

  const scopesOf = () => state.marked.size - (state.marked.has("__global__") ? 1 : 0);

  const remember = (key, names, scope) => {
    if (names.length === 0) return;
    const prev = state.marked.get(key);
    state.marked.set(key, { scope, names: [...new Set([...(prev ? prev.names : []), ...names])] });
  };

  const sweep = (child, quiet) => {
    const tools = state.tools === null ? serviceOf(child, "tools") : state.tools;
    if (tools === undefined || tools === null || typeof tools.get !== "function") return 0;
    state.tools = tools;
    if (state.hook === null) {
      state.hook = installExecutableHook(tools, targetSet, (def, name) => {
        if (state.lazy.size >= LAZY_MAX) state.lazy.delete(state.lazy.values().next().value);
        state.lazy.add({ def, name });
      }) ?? null;
    }
    let added = 0;
    const global = markConcurrencySafe(tools, targets);
    if (global.marked.length > 0) { remember("__global__", global.marked, undefined); added += global.marked.length; }
    const agents = serviceOf(child, "agents");
    let list = [];
    if (agents !== undefined && agents !== null && typeof agents.list === "function") {
      try { list = agents.list(); } catch (error) { list = []; }
    }
    for (const agent of Array.isArray(list) ? list : []) {
      const result = markConcurrencySafe(tools, targets, agent);
      if (result.marked.length === 0) continue;
      remember(String(agent.id ?? list.indexOf(agent)), result.marked, agent);
      added += result.marked.length;
    }
    if (!quiet) {
      const agg = witnessAcross(tools, targets, list);
      const witness = agg.witness;
      const active = agg.anyTrue;
      const markedScopes = scopesOf();
      const totalScopes = Math.max(markedScopes, agg.activeAgents);
      const patchedAny = state.marked.size > 0 || state.lazy.size > 0;
      const mode = active ? (patchedAny ? "patched" : "native") : (agg.anyFound ? "inactive" : "standby");
      const reason = active ? null : (agg.anyFound ? "not-marked" : "awaiting-session");
      report({ active, mode, reason, witness, scopes: totalScopes });
      if (active && !state.loggedWitness) {
        state.loggedWitness = true;
        state.loggedScopes = markedScopes;
        say("info", TAG + " v" + VERSION + " 生效｜targets=" + targets.join(",") + "｜sweep=" + sweepMs + "ms｜witness=" + witness + "｜scopes=" + markedScopes);
      } else if (markedScopes > state.loggedScopes) {
        state.loggedScopes = markedScopes;
        let total = 0;
        for (const entry of state.marked.values()) total += entry.names.length;
        say("info", TAG + " 作用域 +" + markedScopes + "（共标 " + total + " 处）｜witness=" + witness);
      }
    }
    return added;
  };

  const pass = () => {
    try { sweep(ctx, false); } catch (error) { say("error", TAG + " 扫描失败（已忽略）:" + msgOf(error)); }
  };

  try {
    ctx.inject(["tools", "agents"], (child) => {
      if (state.disposed) return;
      const warmup = setTimeout(() => {
        state.timers.delete(warmup);
        if (state.disposed) return;
        try {
          sweep(child, false);
          if (!state.loggedWitness) {
            const tools = state.tools;
            const first = targets[0];
            const def = tools === null || tools === undefined ? undefined : getDef(tools, first);
            say("info", TAG + " v" + VERSION + " 根作用域暂未生效（启动阶段的正常状态）｜原因="
              + (def === undefined ? "工具尚未注册（" + first + " 不在本宿主的工具表里）" : "判据还不是 true")
              + "｜会话挂载后会自动补标；宿主已自带并发声明时（DSH 0.2.2-rc.5 起的 glob/grep）保留上游声明，无需补标");
            report({
              active: false,
              mode: def === undefined ? "standby" : "inactive",
              reason: def === undefined ? "awaiting-session" : "not-marked",
              witness: witnessOf(tools, targets, undefined),
              scopes: scopesOf()
            });
          }
        } catch (error) {}
      }, WARMUP_MS);
      // 自续期定时器：快扫 60s → 慢扫兜底。用 Set 记录存活句柄，卸载时统一清掉。
      const fastUntil = Date.now() + FAST_WINDOW_MS;
      let delayMs = sweepMs;
      let chainDisposed = false;
      const chain = () => {
        if (state.disposed || chainDisposed) return;
        const handle = setTimeout(() => {
          state.timers.delete(handle);
          if (state.disposed || chainDisposed) return;
          if (Date.now() > fastUntil) delayMs = Math.max(sweepMs, SLOW_SWEEP_MS);
          try { sweep(child, false); } catch (error) {}
          chain();
        }, delayMs);
        try { if (typeof handle.unref === "function") handle.unref(); } catch (error) {}
        state.timers.add(handle);
      };
      chain();
      if (typeof child.effect === "function") {
        try { child.effect(() => () => { chainDisposed = true; }, "tool-concurrency: child chain"); } catch (error) {}
      }
      // 新会话挂载时立刻补标记（扫描只是兜底），会话销毁时回收强引用避免泄漏
      try {
        child.on("agent/created", (payload) => {
          if (state.disposed) return;
          try {
            const agent = payload !== null && typeof payload === "object" && payload.agent !== undefined ? payload.agent : payload;
            const tools = state.tools === null ? serviceOf(child, "tools") : state.tools;
            if (tools === null || tools === undefined) return;
            const result = markConcurrencySafe(tools, targets, agent);
            const key = agent !== null && agent !== undefined && agent.id !== undefined ? String(agent.id) : "agent-" + state.marked.size;
            if (result.marked.length > 0) remember(key, result.marked, agent);
            try { sweep(child, false); } catch (error) {}
          } catch (error) {}
        });
        child.on("agent/disposed", (payload) => {
          try {
            const agent = payload !== null && typeof payload === "object" && payload.agent !== undefined ? payload.agent : payload;
            if (agent === null || agent === undefined) return;
            if (agent.id !== undefined) state.marked.delete(String(agent.id));
            for (const [k, entry] of state.marked) {
              if (entry.scope === agent) state.marked.delete(k);
            }
          } catch (error) {}
        });
      } catch (error) {}
      try { if (typeof warmup.unref === "function") warmup.unref(); } catch (error) {}
      state.timers.add(warmup);
      try { sweep(child, false); } catch (error) { say("error", TAG + " 首扫失败（已忽略）:" + msgOf(error)); }
    });
  } catch (error) {
    try { pass(); } catch (error2) {}
  }

  try {
    if (typeof ctx.effect === "function") {
      ctx.effect(() => () => {
        state.disposed = true;
        for (const timer of state.timers) { try { clearTimeout(timer); clearInterval(timer); } catch (error) {} }
        state.timers.clear();
        if (typeof state.hook === "function") { try { state.hook(); } catch (error) {} }
        for (const entry of state.lazy) { try { if (typeof entry.def.isConcurrencySafe === "function") delete entry.def.isConcurrencySafe; } catch (error) {} }
        state.lazy.clear();
        if (state.tools !== null) {
          for (const entry of state.marked.values()) unmarkConcurrencySafe(state.tools, entry.names, entry.scope);
        }
        state.marked.clear();
      }, "tool-concurrency: markers");
    }
  } catch (error) {}

  return { installed: true, targets, sweepMs };
}

export const __internals = { markConcurrencySafe, unmarkConcurrencySafe, parseTargets, witnessOf, witnessAcross, TAG, PROBE, DEFAULT_TARGETS, DEFAULT_SWEEP_MS };
