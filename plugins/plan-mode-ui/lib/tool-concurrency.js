// 为 glob/grep 等只读工具在运行期补充 isConcurrencySafe: () => true（含全局、各 agent 与 executable 决策点）。
// 开关：DSH_FLASH_PRESETS_CONCURRENCY=0 或 toolConcurrency.enabled=false；卸载时撤回自添标记。
const TAG = "[tool-concurrency]";
const MARK = Symbol.for("dsh-flash-presets.tool-concurrency");
const HOOK = Symbol.for("dsh-flash-presets.tool-concurrency.hook");
const CORDIS_ORIGINAL = Symbol.for("cordis.original");
const DEFAULT_TARGETS = ["glob", "grep"];
const READ_ONLY_TOOLS = new Set([
  ...DEFAULT_TARGETS, "read", "list_mcp_resources", "read_mcp_resource",
  "terminal_read", "terminal_list", "schedule_list", "schedule_view",
  "session_search", "team_task_get", "get_goal", "timeline_read",
]);
const UNSAFE_TOOLS = Object.freeze(new Set([
  "write", "write_file", "edit", "edit_file", "str_replace_editor", "multi_edit",
  "apply_patch", "patch", "bash", "fl_bash", "flash_sh", "pwsh", "pwsh7", "powershell", "powershell7",
  "shell", "sh", "cmd", "terminal", "pty", "run_code", "cua_run_code", "cua", "computer_use",
  "delete", "delete_file", "remove", "rm", "mv", "move", "rename",
  "notebook_edit", "working_directory", "set_working_directory", "exit_plan_mode",
  "todo_write", "todowrite", "write_todos", "ask_user_question",
  "schedule", "create_schedule", "delete_schedule",
  "schedule_create", "schedule_edit", "schedule_delete", "schedule_remove", "schedule_update",
  "terminal_open", "terminal_send", "terminal_signal", "terminal_close", "terminal_write", "terminal_kill",
  "document_convert", "document_recalculate", "document_render",
  "team_task_create", "team_task_update", "team_task_delete", "team_send_message", "team_create", "team_delete",
  "compact", "session_send_message", "send_message", "interrupt_agent",
  "update_goal", "create_goal", "delete_goal",
  "job_kill", "job_stop", "job_cancel", "job_output", // job_output 会推进读取游标
  "enter_worktree", "exit_worktree", "change_host", "load_workspace_dependencies",
  "plugin_manager", "plugin_market", "timeline", "timeline_pull", "timeline_reply", "timeline_tasks", "timeline_tree",
  "subagent", "present", "skill",
]));
// 未知工具默认拒绝。显式声明的第三方只读工具仍不能覆盖已知执行入口和写操作。
const UNSAFE_TOOL_PREFIX_RE = /^(?:browser_|cua_|computer_use(?:_|$))/;
const MUTATION_RE = /(?:^|[_.:/-])(?:write|edit|patch|append|delete|remove|create|update|send|post|merge|kill|exec|execute|run|push|upload|install|rename|move|shell|bash)(?:$|[_.:/-])/;
const DEFAULT_SWEEP_MS = 500;
const MAX_SWEEP_MS = 600000;
const MARKED_MAX = 500;
const WARMUP_MS = 1200;
const FAST_WINDOW_MS = 60000; // 启动前 60s 快扫，随后降频为慢扫兜底
const SLOW_SWEEP_MS = 5000;
const PROBE = { pattern: "*" };

function unwrapCordis(obj) {
  let cur = obj;
  for (let i = 0; i < 8 && cur !== null && cur !== undefined && typeof cur === "object"; i++) {
    let orig;
    try { orig = cur[CORDIS_ORIGINAL]; } catch (error) { orig = undefined; }
    if (!orig || orig === cur) break;
    cur = orig;
  }
  return cur;
}

function makeMarkerFn() {
  const fn = () => true;
  try { Object.defineProperty(fn, MARK, { value: true, enumerable: false, configurable: true }); }
  catch (error) { try { fn[MARK] = true; } catch (e2) {} }
  return fn;
}

function isOwnMarker(fn) {
  try { return typeof fn === "function" && fn[MARK] === true; } catch (error) { return false; }
}

export function isUnsafeConcurrencyTool(name, optIn) {
  if (typeof name !== "string" || !name.trim()) return true;
  if (READ_ONLY_TOOLS.has(name)) return false;
  const key = name.toLowerCase();
  return !optIn?.has(name) || UNSAFE_TOOLS.has(key) || UNSAFE_TOOL_PREFIX_RE.test(key) || MUTATION_RE.test(key);
}

function say(level, text) {
  try {
    const fn = level === "error" ? console.error : (level === "warn" ? console.warn : console.info);
    fn(text);
  } catch (error) {}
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
function parseTargets(value, optIn = new Set()) {
  let raw;
  if (Array.isArray(value)) raw = value.filter((x) => typeof x === "string" && x.trim().length > 0).map((x) => x.trim());
  else if (typeof value === "string") raw = value.split(",").map((x) => x.trim()).filter(Boolean);
  else raw = DEFAULT_TARGETS.slice();
  const allowed = [];
  const rejected = [];
  const seenRejected = new Set();
  for (const name of new Set([...raw, ...optIn])) {
    if (isUnsafeConcurrencyTool(name, optIn)) {
      const key = name.toLowerCase();
      if (!seenRejected.has(key)) { seenRejected.add(key); rejected.push(name); }
      continue;
    }
    allowed.push(name);
  }
  if (rejected.length > 0) {
    say("warn", TAG + " 拒绝将未确认只读的工具标为并发安全（已忽略）：" + rejected.join(", "));
  }
  return allowed;
}
function getDef(tools, name, scope) {
  try { return scope === undefined ? tools.get(name) : tools.get(name, scope); } catch (error) { return undefined; }
}

export function markConcurrencySafe(tools, targets, scope, onMark, optIn) {
  const result = { marked: [], kept: [], missing: [], failed: [], rejected: [] };
  if (tools === undefined || tools === null || typeof tools.get !== "function") {
    result.failed.push("tools 服务不可用");
    return result;
  }
  const rejectedWarn = [];
  for (const name of targets) {
    if (isUnsafeConcurrencyTool(name, optIn)) {
      result.rejected.push(name);
      result.failed.push(name + "（拒绝标记未确认只读的工具）");
      rejectedWarn.push(name);
      continue;
    }
    const def = getDef(tools, name, scope);
    if (def === undefined || def === null) { result.missing.push(name); continue; }
    if (typeof def.isConcurrencySafe === "function") { result.kept.push(name); continue; }
    try {
      const marker = makeMarkerFn();
      def.isConcurrencySafe = marker;
      if (def.isConcurrencySafe(PROBE) !== true) { delete def.isConcurrencySafe; result.failed.push(name + "（探测未返回 true）"); continue; }
      result.marked.push(name);
      onMark?.(def, name, marker);
    } catch (error) {
      result.failed.push(name + "（" + msgOf(error) + "）");
    }
  }
  if (rejectedWarn.length > 0) {
    say("warn", TAG + " 拒绝将未确认只读的工具标为并发安全（已跳过）：" + rejectedWarn.join(", "));
  }
  return result;
}

export function unmarkConcurrencySafe(tools, names, scope) {
  for (const name of Array.isArray(names) ? names : []) {
    try {
      const def = getDef(tools, name, scope);
      if (def !== undefined && def !== null && isOwnMarker(def.isConcurrencySafe)) delete def.isConcurrencySafe;
    } catch (error) {}
  }
}

// 包装底层 ToolsService.executable（先解包 cordis.original，避免 Proxy 每次返回新 shadow 方法导致卸载失灵与热重载套娃）
function installExecutableHook(tools, targetSet, onMark, optIn) {
  const raw = unwrapCordis(tools);
  if (raw === null || raw === undefined || typeof raw.executable !== "function") return null;
  let previous = null;
  try { previous = raw[HOOK]; } catch (error) { previous = null; }
  if (previous !== null && previous !== undefined) return null;
  const ownDesc = Object.getOwnPropertyDescriptor(raw, "executable");
  const original = raw.executable;
  const warnedUnsafe = new Set();
  const wrapped = function (name, scope, toolSet) {
    const def = original.call(this, name, scope, toolSet);
    try {
      if (def !== null && def !== undefined && targetSet.has(name) && typeof def.isConcurrencySafe !== "function") {
        if (isUnsafeConcurrencyTool(name, optIn)) {
          const key = String(name).trim().toLowerCase();
          if (!warnedUnsafe.has(key)) {
            warnedUnsafe.add(key);
            say("warn", TAG + " 拒绝在 executable 钩子中将未确认只读的工具标为并发安全：" + name);
          }
          return def;
        }
        def.isConcurrencySafe = makeMarkerFn();
        if (typeof onMark === "function") onMark(def, name);
      }
    } catch (error) {}
    return def;
  };
  try {
    Object.defineProperty(raw, HOOK, { value: { original, wrapped }, configurable: true });
    raw.executable = wrapped;
  } catch (error) {
    return null;
  }
  return () => {
    try {
      if (raw.executable === wrapped) {
        if (ownDesc !== undefined) Object.defineProperty(raw, "executable", ownDesc);
        else delete raw.executable;
      }
      if (raw[HOOK]?.wrapped === wrapped) delete raw[HOOK];
    } catch (error) {}
  };
}

// 0.3.0-alpha.1 的 PTC 根只公开 run_code。bindings(scope) 是只读查询；不传
// toolStep（避免固定某一步的 SDK），也不把绑定交给 mark/unmark。根选择器不是
// 稳定 API：优先取执行宿主包装前的根，接口缺失、卸载或冲突时只保留 get 的结果。
function ptcBindings(tools, scope) {
  if (scope == null || !getDef(tools, "run_code", scope)) return [];
  try {
    const root = typeof tools.selectBaseRoot === "function" ? tools.selectBaseRoot(scope) : tools.selectRoot?.(scope);
    const bindings = root?.bindings?.(scope);
    return Array.isArray(bindings) ? bindings : [];
  } catch { return []; }
}

// 面板只看选定 agent；不能把其他窗口探测到的并发能力算给它。
export function sessionTools(tools, agent) {
  const ptc = ptcBindings(tools, agent);
  const lookup = (name) => getDef(tools, name, agent) ?? ptc.find((tool) => tool?.name === name);
  const concurrency = (name) => {
    try {
      const def = lookup(name);
      if (!def) return "unknown";
      if (def.isConcurrencySafe?.(PROBE) !== true) return "inactive";
      return isOwnMarker(def.isConcurrencySafe) ? "patched" : "native";
    } catch { return "unknown"; }
  };
  return {
    glob: concurrency("glob"), grep: concurrency("grep"),
    runCode: !!lookup("run_code"), flBash: !!lookup("fl_bash"),
  };
}

function witnessAcross(tools, targets, agentList, visible = new Set()) {
  const verdicts = new Map();
  let activeAgents = 0;
  let anyTrue = false;
  for (const scope of [undefined, ...(Array.isArray(agentList) ? agentList : [])]) {
    let bindings;
    let active = false;
    for (const name of targets) {
      let def = getDef(tools, name, scope);
      if (def == null) {
        bindings ??= ptcBindings(tools, scope);
        def = bindings.find((tool) => tool?.name === name);
      }
      if (def == null) continue;
      try {
        const check = def.isConcurrencySafe;
        if (check?.call(def, PROBE) === true) {
          if (isOwnMarker(check)) visible.add(check);
          verdicts.set(name, "true");
          anyTrue = true;
          active = true;
        } else if (!verdicts.has(name)) verdicts.set(name, "false");
      } catch {
        if (!verdicts.has(name)) verdicts.set(name, "?");
      }
    }
    if (active && scope !== undefined) activeAgents++;
  }
  const witness = targets.map((name) => name + "=" + (verdicts.get(name) ?? "n/a")).join(" ");
  return { witness, anyTrue, anyFound: verdicts.size > 0, activeAgents };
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
  const optIn = new Set(Array.isArray(opts.readOnlyTools)
    ? opts.readOnlyTools.filter(n => typeof n === "string" && n.trim()).map(n => n.trim()) : []);
  const targets = parseTargets(opts.tools, optIn);
  const trusted = targets.filter(n => !READ_ONLY_TOOLS.has(n));
  if (trusted.length) say("warn", TAG + " 将按配置并发调用第三方工具，请确保这些工具只读：" + trusted.join(", "));
  const rawSweep = Number(opts.sweepMs);
  const sweepMs = Number.isFinite(rawSweep) && rawSweep >= 1000 ? Math.min(MAX_SWEEP_MS, Math.floor(rawSweep)) : DEFAULT_SWEEP_MS;
  const targetSet = new Set(targets);
  // lazy：决策点勾子上“顺手”标上的定义（不在扫描列表里），卸载时也要撤；设上限防长跑进程无界增长
  const LAZY_MAX = 512;
  const state = { tools: null, rawTools: null, marked: new Map(), loggedScopes: 0, loggedWitness: false, timers: new Set(), hook: null, lazy: new Set(), disposed: false };

  // 记录实际改过的定义和函数。卸载时重新查 tools.get 可能已换成另一个定义或另一代标记。
  const revoke = (entry) => {
    try { if (entry.def.isConcurrencySafe === entry.marker) delete entry.def.isConcurrencySafe; } catch {}
  };
  const forget = (scope) => {
    state.marked.get(scope)?.forEach(revoke);
    state.marked.delete(scope);
  };
  const markScope = (tools, scope) => markConcurrencySafe(tools, targets, scope, (def, name, marker) => {
    const entries = state.marked.get(scope) ?? new Map();
    state.marked.delete(scope);
    if (state.marked.size >= MARKED_MAX) forget(state.marked.keys().next().value);
    if (entries.has(name)) revoke(entries.get(name));
    entries.set(name, { def, marker });
    state.marked.set(scope, entries);
  }, optIn);

  const sweep = (child, quiet) => {
    const freshTools = serviceOf(child, "tools");
    const tools = freshTools !== undefined && freshTools !== null ? freshTools : state.tools;
    if (tools === undefined || tools === null || typeof tools.get !== "function") return 0;
    const raw = unwrapCordis(tools);
    if (state.rawTools !== null && state.rawTools !== raw) {
      if (typeof state.hook === "function") { try { state.hook(); } catch (error) {} }
      state.hook = null;
    }
    state.tools = tools;
    state.rawTools = raw;
    if (state.hook === null) {
      state.hook = installExecutableHook(tools, targetSet, (def) => {
        if (state.lazy.size >= LAZY_MAX) {
          const first = state.lazy.values().next().value;
          revoke(first);
          state.lazy.delete(first);
        }
        state.lazy.add({ def, marker: def.isConcurrencySafe });
      }, optIn) ?? null;
    }
    let added = 0;
    added += markScope(tools, undefined).marked.length;
    const agents = serviceOf(child, "agents");
    let list = [];
    if (agents !== undefined && agents !== null && typeof agents.list === "function") {
      try { list = agents.list(); } catch (error) { list = []; }
    }
    for (const agent of Array.isArray(list) ? list : []) {
      added += markScope(tools, agent).marked.length;
    }
    if (!quiet) {
      // 用本轮实际可见的判定函数去重。一个定义可能同时被多个代理或会话引用。
      const visible = new Set();
      const agg = witnessAcross(tools, targets, list, visible);
      for (const [scope, entries] of state.marked) {
        for (const [name, entry] of entries) {
          if (visible.has(entry.marker)) continue;
          revoke(entry);
          entries.delete(name);
        }
        if (!entries.size) state.marked.delete(scope);
      }
      for (const entry of state.lazy) {
        if (visible.has(entry.marker)) continue;
        revoke(entry);
        state.lazy.delete(entry);
      }
      const witness = agg.witness;
      const active = agg.anyTrue;
      const totalScopes = agg.activeAgents; // 已记住的旧标记不是当前可见的作用域
      const patchedAny = visible.size > 0;
      const mode = active ? (patchedAny ? "patched" : "native") : (agg.anyFound ? "inactive" : "standby");
      const reason = active ? null : (agg.anyFound ? "not-marked" : "awaiting-session");
      report({ active, mode, reason, witness, scopes: totalScopes });
      if (active && !state.loggedWitness) {
        state.loggedWitness = true;
        state.loggedScopes = totalScopes;
        say("info", TAG + " v" + VERSION + " 生效｜targets=" + targets.join(",") + "｜sweep=" + sweepMs + "ms｜witness=" + witness + "｜scopes=" + totalScopes);
      } else if (totalScopes > state.loggedScopes) {
        state.loggedScopes = totalScopes;
        let total = 0;
        for (const entries of state.marked.values()) total += entries.size;
        say("info", TAG + " 作用域 +" + totalScopes + "（共标 " + total + " 处）｜witness=" + witness);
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
          // sweep 已按所有作用域上报状态，不要再用根视图覆盖会话判据。
          if (!state.loggedWitness) {
            const tools = state.tools;
            const first = targets[0];
            const def = tools === null || tools === undefined ? undefined : getDef(tools, first);
            say("info", TAG + " v" + VERSION + " 根作用域暂未生效（启动阶段的正常状态）｜原因="
              + (def === undefined ? "工具尚未注册（" + first + " 不在本宿主的工具表里）" : "判据还不是 true")
              + "｜会话挂载后会自动补标；宿主已自带并发声明时（DSH 0.2.2-rc.5 起的 glob/grep）保留上游声明，无需补标");
          }
        } catch (error) {}
      }, WARMUP_MS);
      // 自续期定时器：快扫 60s → 慢扫兜底。用 Set 记录存活句柄，卸载时统一清掉。
      const fastUntil = Date.now() + FAST_WINDOW_MS;
      let delayMs = sweepMs;
      let chainDisposed = false;
      let currentHandle = null;
      const chain = () => {
        if (state.disposed || chainDisposed) return;
        const handle = setTimeout(() => {
          if (currentHandle === handle) currentHandle = null;
          state.timers.delete(handle);
          if (state.disposed || chainDisposed) return;
          if (Date.now() > fastUntil) delayMs = Math.max(sweepMs, SLOW_SWEEP_MS);
          try { sweep(child, false); } catch (error) {}
          chain();
        }, delayMs);
        currentHandle = handle;
        try { if (typeof handle.unref === "function") handle.unref(); } catch (error) {}
        state.timers.add(handle);
      };
      chain();
      if (typeof child.effect === "function") {
        try {
          child.effect(() => () => {
            chainDisposed = true;
            clearTimeout(warmup);
            state.timers.delete(warmup);
            if (currentHandle !== null) {
              clearTimeout(currentHandle);
              state.timers.delete(currentHandle);
              currentHandle = null;
            }
          }, "tool-concurrency: child chain");
        } catch (error) {}
      }
      // 新会话挂载时立刻补标记（扫描只是兜底），会话销毁时回收强引用避免泄漏
      try {
        child.on("agent/created", (payload) => {
          if (state.disposed) return;
          try {
            const agent = payload !== null && typeof payload === "object" && payload.agent !== undefined ? payload.agent : payload;
            const tools = state.tools === null ? serviceOf(child, "tools") : state.tools;
            if (tools === null || tools === undefined) return;
            markScope(tools, agent);
            try { sweep(child, false); } catch (error) {}
          } catch (error) {}
        });
        child.on("agent/disposed", (payload) => {
          try {
            const agent = payload !== null && typeof payload === "object" && payload.agent !== undefined ? payload.agent : payload;
            if (agent === null || agent === undefined) return;
            forget(agent);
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
        state.lazy.forEach(revoke);
        state.lazy.clear();
        for (const scope of state.marked.keys()) forget(scope);
      }, "tool-concurrency: markers");
    }
  } catch (error) {}

  return { installed: true, targets, sweepMs };
}

export const __internals = { markConcurrencySafe, unmarkConcurrencySafe, installExecutableHook, parseTargets, isUnsafeConcurrencyTool, witnessAcross, TAG, PROBE, DEFAULT_TARGETS, DEFAULT_SWEEP_MS, UNSAFE_TOOLS };
