// 原生计划模式桥接与单一权威状态判据（投影 -> planMode 服务 -> 本地簿记）。
// 零模块级可变状态：调用 createNativeBridge(deps) 获取独立实例，保证按 query 隔离测试。

import { headlessForced, headlessPromptOnly } from "./fs-lock.js?api=2";
import { capSet } from "./plan-paths.js?api=4";
import { sessionKey } from "./plan-store.js?api=3";

// 跳出 session/event append 重入栈再执行 commands.execute（第 4 参数 AbortSignal 必需）
export function defer(fn) {
  setTimeout(fn, 0);
}

export function createNativeBridge(deps) {
  const {
    store,
    agents,
    agentFor,
    phaseRecords,
    deletePhase = key => phaseRecords.delete(key),
    clearAssessCycle = key => { assessEngaged.delete(key); planningProduced.delete(key); },
    assessEngaged,
    planningProduced,
    gateStats,
    getLastSession,
    capAdd,
    stateMapCap = 500,
    isAlive,
    captureAlive,
  } = deps;
  const resolveAgent = typeof agentFor === "function" ? agentFor : (_ctx, k) => agents.get(k);
  const checkAlive = typeof isAlive === "function" ? isAlive : () => true;
  const guardAlive = typeof captureAlive === "function" ? captureAlive : () => checkAlive;

  const bridgeStats = { service: 0, command: 0, unavailable: 0 };
  const bridgeTier = new Map(); // sessionKey → "light" | "assess"（本插件开的）
  // 原生计划模式当前是否开着（来自 plan/mode 事件；用户手动 /plan 也会记在这里）。
  // 与 bridgeTier 合并成 state.native，客户端据此把自己的 composer 入口让给原生胶囊。
  const nativeOpen = new Set();
  // 用户主动退出意图标记（与 exit_plan_mode 批准区分）
  const cancelIntent = new Set();
  // 记录本插件通过命令通道发出的 /plan / /plan off，供 session/event 区分用户手动命令
  const ownCommands = new Map(); // sessionKey → Set<{ line }>
  const commandFlights = new Map();

  function markOwnCommand(key, line) {
    if (key === undefined) return () => {};
    let set = ownCommands.get(key);
    if (!set) { set = new Set(); capSet(ownCommands, key, set, stateMapCap); }
    const tok = { line };
    set.add(tok);
    return () => { set.delete(tok); if (set.size === 0 && ownCommands.get(key) === set) ownCommands.delete(key); };
  }

  function takeOwnCommand(key, line) {
    const set = ownCommands.get(key);
    if (!set) return false;
    for (const tok of set) {
      if (tok.line === line) {
        set.delete(tok);
        if (set.size === 0) ownCommands.delete(key);
        return true;
      }
    }
    return false;
  }

  // 动态解析 planMode 服务（不再用模块级变量缓存，避免插件热重载后持有失效引用；
  // 有 agent 时优先经 agentPresets.serviceFor(agent, "planMode") 解析被预设 isolate 的服务）。
  function planModeHandle(ctx, agent) {
    if (agent !== undefined && agent !== null) {
      try {
        const ap = typeof ctx.get === "function" ? (ctx.get("agentPresets") ?? null) : (ctx.agentPresets ?? null);
        if (ap !== null && ap !== undefined && typeof ap.serviceFor === "function") {
          const scoped = ap.serviceFor(agent, "planMode");
          if (scoped !== null && scoped !== undefined && (typeof scoped.set === "function" || typeof scoped.loggedActive === "function" || typeof scoped.get === "function")) {
            return scoped;
          }
        }
      } catch (error) {}
    }
    try {
      const svc = typeof ctx.get === "function" ? (ctx.get("planMode") ?? null) : (ctx.planMode ?? null);
      if (svc !== null && svc !== undefined && (typeof svc.set === "function" || typeof svc.loggedActive === "function" || typeof svc.get === "function")) return svc;
    } catch (error) { /* 没有原生计划模式 → 回退旧的注入式行为 */ }
    return null;
  }

  // 第二条通道：预设把 planMode 放在 `isolate` 组里时，顶层插件看不到这个服务，
  // 但 commands.execute(agent, "/plan") 会按 agent 作用域解析到预设注册的那条命令。
  function commandHandle(ctx, agent) {
    try {
      const svc = typeof ctx.get === "function" ? (ctx.get("commands") ?? null) : null;
      if (typeof svc?.execute !== "function") return null;
      // 命令注册表存在不代表当前 agent 有 /plan。已知缺失时在捕获提示词前直接走兜底。
      if (agent && typeof svc.find === "function" && !svc.find(agent, "plan")) return null;
      return svc;
    } catch (error) { /* 没有 commands 服务 */ }
    return null;
  }

  // 原生计划模式的统一投影读取（优先 DSH 0.4+ getProjections()，次选 0.3 snapshot()，最后兼容旧宿主/测试夹具 stateOf()）
  function readPlanProjection(ctx, session) {
    try {
      // 服务可能挂在 ctx 属性上，也可能只能通过 ctx.get 拿到（取决于 isolate）
      let proj = null;
      try { if (typeof ctx.get === "function") proj = ctx.get("sessionProjections") ?? null; } catch (error) { proj = null; }
      if (proj === null || proj === undefined) proj = ctx.sessionProjections;
      if (proj !== null && proj !== undefined) {
        const read = typeof proj.getProjections === "function"
          ? () => proj.getProjections(session, ["plan"])
          : (typeof proj.snapshot === "function" ? () => proj.snapshot(session, ["plan"]) : null);
        if (read !== null) {
          const snap = read();
          const st = snap && snap.values && Object.prototype.hasOwnProperty.call(snap.values, "plan") ? snap.values.plan : undefined;
          if (st !== null && st !== undefined && typeof st.active === "boolean") return { available: true, active: st.active, source: "projection" };
        } else if (typeof proj.stateOf === "function") {
          const st = proj.stateOf(session, "plan");
          if (st !== null && st !== undefined && typeof st.active === "boolean") return { available: true, active: st.active, source: "projection" };
        }
      }
    } catch (error) { /* 没有该投影 */ }
    return { available: false, active: false, source: "none" };
  }

  // 原生计划状态权威判据：投影优先 -> planMode 服务（支持 agentPresets.serviceFor）
  function readNativePlan(ctx, session, agent) {
    if (session === undefined || session === null) return { available: false, active: false, source: "none" };
    const proj = readPlanProjection(ctx, session);
    if (proj.available) return proj;
    const ag = agent !== undefined && agent !== null ? agent : (() => {
      const k = sessionKey(session);
      return k === undefined ? undefined : resolveAgent(ctx, k);
    })();
    try {
      const svc = planModeHandle(ctx, ag);
      if (ag && typeof svc?.get === "function") {
        // 公共接口的 active 是工具校验的已提交值，pending 要到下一次 pre-step 才生效。
        try {
          const status = svc.get(ag);
          if (typeof status?.active === "boolean") return { available: true, active: status.active, source: "service" };
        } catch (error) { /* 旧宿主回退到 loggedActive */ }
      }
      if (svc !== null && typeof svc.loggedActive === "function") {
        return { available: true, active: svc.loggedActive(session) === true, source: "service" };
      }
    } catch (error) {}
    return { available: false, active: false, source: "none" };
  }

  // 供 /state debug.plan 与 /progress plan.native 使用（保持 { available, active } 形状）
  function planProjection(ctx, session, agent) {
    const st = readNativePlan(ctx, session, agent);
    return { available: st.available, active: st.active };
  }

  // 内置计划模式（/plan）是否正在生效：生效时不抢它的流程（与 nativeState / decidePlanning 共用唯一判据）
  function builtinPlanActive(ctx, session, agent) {
    return readNativePlan(ctx, session, agent).active === true;
  }

  function syncNativeBook(key, active) {
    if (key === undefined) return;
    if (active) capAdd(nativeOpen, key, stateMapCap);
    else nativeOpen.delete(key); // bridgeTier 是"曾用哪档桥接"的记忆，不在此清
  }

  // 唯一判据：投影 -> planMode 服务 -> 本地簿记（并同步校正簿记）
  function nativeState(ctx, session, key) {
    const k = key !== undefined ? key : sessionKey(session);
    if (session !== undefined && session !== null) {
      const st = readNativePlan(ctx, session, k === undefined ? undefined : resolveAgent(ctx, k));
      if (st.available) {
        syncNativeBook(k, st.active === true);
        return { available: true, active: st.active === true, source: st.source };
      }
    }
    const book = k !== undefined && (bridgeTier.has(k) || nativeOpen.has(k));
    return { available: false, active: book, source: "bookkeeping" };
  }

  function nativePending(ctx, key) {
    if (key === undefined || key === null) return undefined;
    const ag = resolveAgent(ctx, key);
    if (!ag) return undefined;
    try {
      const status = planModeHandle(ctx, ag)?.get?.(ag);
      return typeof status?.pending === "boolean" ? status.pending : undefined;
    } catch {
      return undefined;
    }
  }

  function nativeOf(ctx, id) {
    if (id === null) {
      const last = getLastSession();
      if (last === null) return false;
      return nativeState(ctx, resolveAgent(ctx, last)?.session, last).active;
    }
    const key = "id:" + id;
    return nativeState(ctx, resolveAgent(ctx, key)?.session, key).active;
  }

  // D2：按宿主权威投影/服务对齐本地簿记（不可用时按未知处理，让桥接按轮次幂等重发）
  function reconcileNative(ctx, session, key) {
    const proj = planProjection(ctx, session);
    const nativeActive = proj.available ? proj.active : false;
    if (proj.available && nativeActive !== nativeOpen.has(key)) {
      gateStats.reconcile = (gateStats.reconcile || 0) + 1;
      if (nativeActive) capAdd(nativeOpen, key, stateMapCap);
      else { nativeOpen.delete(key); bridgeTier.delete(key); store.unmarkOwned(key); }
    }
    return nativeActive;
  }

  function runPlanCommand(ctx, agent, line) {
    const svc = commandHandle(ctx);
    if (svc === null || agent === undefined) return null;
    const release = markOwnCommand(sessionKey(agent.session), line);
    try {
      const controller = new AbortController();
      return Promise.resolve(svc.execute(agent, line, [], controller.signal)).then((settled) => {
        release();
        if (settled === undefined || settled === null) return "unknown"; // 命令名没解析到
        const kind = settled?.result?.kind;
        return kind === "success" ? "ok" : (typeof kind === "string" ? kind : "error");
      }, (error) => {
        release();
        console.error("[plan-mode-ui] /plan bridge failed:", error);
        return "error";
      });
    } catch (error) {
      release();
      console.error("[plan-mode-ui] /plan bridge threw:", error);
      return Promise.resolve("error");
    }
  }

  // 同一会话的命令按顺序提交，避免 /plan off 先于在途 /plan 生效。
  // 只允许最新意图更新簿记。会话释放或换代后，排队的命令也不再派发。
  function scheduleCommand(ctx, agent, key, immediate, dispatch, rollbackEnter) {
    const alive = guardAlive();
    const previous = commandFlights.get(key);
    const prior = previous?.agent === agent ? previous : null;
    // 排队的退出沿用本次进入的回滚凭据。新的进入尝试或换代则使旧凭据失效。
    const token = { agent, rollback: rollbackEnter ?? prior?.rollback };
    capSet(commandFlights, key, token, stateMapCap);
    const current = () => alive() && commandFlights.get(key) === token && resolveAgent(ctx, key) === agent;
    const undo = () => {
      if (rollbackEnter && alive() && commandFlights.get(key)?.rollback === rollbackEnter) rollbackEnter();
    };
    const start = () => {
      if (current()) return dispatch(current, undo);
      undo();
      return "unavailable";
    };
    const wait = immediate ? prior?.done : Promise.all([prior?.done, new Promise(defer)]);
    token.done = Promise.resolve(wait ? wait.then(start) : start()).finally(() => {
      if (commandFlights.get(key) === token) commandFlights.delete(key);
    });
    return token.done;
  }

  function nativeEnter(ctx, agent, key, tier, immediate = false) {
    if (!checkAlive()) return false;
    if (headlessForced() || headlessPromptOnly()) return false; // 无头没有审批通道：进去就出不来
    if (agent === undefined || key === undefined) return false;
    const alreadyNative = nativeOpen.has(key) || bridgeTier.has(key);
    cancelIntent.delete(key); // 重新进入计划模式：清掉此前遗留的取消意图，避免吞掉下次批准（第六轮审计 P1-R3）
    const svc = planModeHandle(ctx, agent);
    if (svc !== null && typeof svc.set === "function") {
      try {
        const r = svc.set(agent, true);
        // noop 也可能是用户自己已打开/排队进入。不能把它记作插件开过的会话。
        if ((r === "noop" || r === "cancelled") && !bridgeTier.has(key) && !store.bridgeOwned.has(key)) {
          const current = readNativePlan(ctx, agent.session, agent);
          if (current.available) syncNativeBook(key, current.active);
          return r === "noop" || current.active;
        }
        if (!alreadyNative && r !== "noop") clearAssessCycle(key);
        capSet(bridgeTier, key, tier, stateMapCap);
        // 只有真的由本插件打开（committed / queued，或旧宿主不返回结果）才记归属：noop = 早已开着，
        // 多半是用户自己 /plan 开的，记下来会让「关闭」档把用户的计划模式也关掉（0.3.4 审计 P2-1）。
        if (r !== "noop") store.markOwned(key);
        bridgeStats.service += 1;
        return true;
      } catch (error) {
        console.error("[plan-mode-ui] native plan-mode enter failed:", error);
      }
    }
    if (commandHandle(ctx, agent) === null) { bridgeStats.unavailable += 1; return false; }
    // 先乐观置位，让本回合立刻按"已进入计划模式"处理；命令稍后执行、结果回来再纠正，
    // 否则 pre-step 可能早于结算，本回合就白过了。
    if (!alreadyNative) clearAssessCycle(key);
    capSet(bridgeTier, key, tier, stateMapCap);
    bridgeStats.command += 1;
    const rollbackEnter = () => {
      if (!bridgeTier.has(key) || nativeOpen.has(key)) return;
      bridgeTier.delete(key);
      store.unmarkOwned(key);
      const recNow = phaseRecords.get(key);
      if (recNow?.bridged === true) recNow.bridged = false;
      store.forgetPlanned(key);
    };
    scheduleCommand(ctx, agent, key, immediate, (current, undo) => {
      // 延迟执行前再次核对当前档位：
      // - 切回 off 或无头模式时中止并清理簿记；
      // - 从 light 切到 assess（或反向）时仍继续执行 /plan，保留已更新的 bridgeTier，避免 bridgeTier 滞留 active 却从未发 /plan
      const curTier = store.settingsFor(key).tier;
      if (curTier === "off" || headlessForced() || headlessPromptOnly()) {
        undo();
        return;
      }
      const pending = runPlanCommand(ctx, agent, "/plan");
      if (pending === null) { bridgeStats.unavailable += 1; undo(); return; }
      // 已经交给宿主的命令重载后仍可能生效。保留归属以便撤回，失败则由本代回滚。
      store.markOwned(key);
      return pending.then((outcome) => {
        if (outcome !== "ok") undo();
        if (!current()) return;
        bridgeStats.lastCommand = "/plan:" + outcome;
        if (outcome === "ok") {
          if (!bridgeTier.has(key) || cancelIntent.has(key)) return;
          if (bridgeTier.get(key) === "light") {
            gateStats.bridgeOk += 1;
            if (store.settingsFor(key).scope === "first") store.rememberPlanned(key);
            const rec = phaseRecords.get(key);
            if (rec?.bridged && rec.phase === "planning") deletePhase(key);
          }
          return;
        }
        bridgeStats.command = Math.max(0, bridgeStats.command - 1);
        bridgeStats.commandError = (bridgeStats.commandError || 0) + 1;
        console.error("[plan-mode-ui] /plan bridge not effective:", outcome);
      });
    }, rollbackEnter);
    return "pending";
  }

  function nativeLeave(ctx, agent, key, immediate = false) {
    if (!checkAlive()) { cancelIntent.delete(key); return "unavailable"; }
    const svc = planModeHandle(ctx, agent);
    if (agent === undefined) { cancelIntent.delete(key); return "unavailable"; }
    if (svc !== null && typeof svc.set === "function") {
      try {
        const res = svc.set(agent, false);
        if (res === "queued") return res;
        // DSH 0.3 重复选择排队中的退出会返回 noop，实际仍要等 plan/mode。
        // cancelled 是撤回尚未提交的进入，宿主不会再发 active:false 事件。
        if (res === "noop" || res === "cancelled") {
          const current = readNativePlan(ctx, agent.session, agent);
          if (res === "noop" && current.active) return "queued";
          cancelIntent.delete(key);
          if (res === "cancelled") {
            if (!current.available || current.active) return "cancelled";
            if (bridgeTier.has(key) || store.bridgeOwned.has(key)) store.forgetPlanned(key);
            if (phaseRecords.get(key)?.phase === "planning") deletePhase(key);
          }
        } else if (!readNativePlan(ctx, agent.session, agent).active) {
          cancelIntent.delete(key);
        }
        bridgeTier.delete(key);
        nativeOpen.delete(key);
        store.unmarkOwned(key);
        return res === "cancelled" ? "committed" : res ?? "committed";
      } catch (error) { console.error("[plan-mode-ui] native plan-mode leave failed:", error); }
    }
    return scheduleCommand(ctx, agent, key, immediate, (current) => {
      capAdd(cancelIntent, key, stateMapCap);
      const pending = runPlanCommand(ctx, agent, "/plan off");
      if (pending === null) { cancelIntent.delete(key); return "unavailable"; }
      return pending.then((outcome) => {
        if (!current()) return "unavailable";
        bridgeStats.lastCommand = "/plan off:" + outcome;
        if (outcome !== "ok") { cancelIntent.delete(key); return "unavailable"; }
        // 若原生计划仍处于开启态（/plan off 仅排队等待下一 pre-step 提交），保留 bridgeTier 等 plan/mode{active:false} 统一清理
        if (!nativeOpen.has(key)) {
          bridgeTier.delete(key);
          store.unmarkOwned(key);
          cancelIntent.delete(key);
          if (phaseRecords.get(key)?.phase === "planning") deletePhase(key);
        }
        return "ok";
      });
    });
  }

  // #45：档位为「关闭」时，退出本插件开过的原生计划模式（含重启前开的）。用户自己 /plan 开的不动。
  // 在每个回合开头调用 —— 包括目标模式自动发起的回合（它们不是用户输入，decidePlanning 不会被调用）。
  function releaseIfOff(ctx, key) {
    if (key === undefined || store.settingsFor(key).tier !== "off") return false;
    assessEngaged.delete(key);
    if (!bridgeTier.has(key) && !store.bridgeOwned.has(key)) return false;
    const agent = resolveAgent(ctx, key);
    if (agent === undefined) { bridgeTier.delete(key); return false; }
    const proj = planProjection(ctx, agent.session);
    if (proj.available && !proj.active && !commandFlights.has(key)) { bridgeTier.delete(key); store.unmarkOwned(key); return false; } // 早已退出：只清簿记
    gateStats.released = (gateStats.released || 0) + 1;
    capAdd(cancelIntent, key, stateMapCap);
    nativeLeave(ctx, agent, key);
    return true;
  }

  function clearSession(key) {
    commandFlights.delete(key);
    bridgeTier.delete(key);
    nativeOpen.delete(key);
    cancelIntent.delete(key);
    ownCommands.delete(key);
  }

  function resetStats() {
    for (const k of Object.keys(bridgeStats)) delete bridgeStats[k];
    Object.assign(bridgeStats, { service: 0, command: 0, unavailable: 0 });
    ownCommands.clear();
    commandFlights.clear();
  }

  return {
    bridgeStats,
    resetStats,
    bridgeTier,
    nativeOpen,
    cancelIntent,
    planModeHandle,
    commandHandle,
    readPlanProjection,
    readNativePlan,
    planProjection,
    builtinPlanActive,
    syncNativeBook,
    nativeState,
    nativePending,
    nativeOf,
    takeOwnCommand,
    reconcileNative,
    runPlanCommand,
    nativeEnter,
    nativeLeave,
    releaseIfOff,
    clearSession,
  };
}
