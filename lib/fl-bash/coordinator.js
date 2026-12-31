// 进程级协调器：独立包 fl-bash 与 presets 组件行并存时只注册一个 fl_bash（presets 优先）。

export const TOOL_NAME = "fl_bash";

export const OWNERS = Object.freeze({
  "dsh-flash-presets": { priority: 2, label: "dsh-flash-presets（fl-bash 组件行）" },
  "fl-bash": { priority: 1, label: "fl-bash（单独安装，fl-bash-standalone 行）" },
});

const COORD_KEY = Symbol.for("dsh-flash-sh/coordinator@1");
// presets 侧意向状态（pending | loading | none | claimed），供独立行启动时等待防双注册
export const PRESETS_INTENT_KEY = Symbol.for("dsh-flash-sh/presets-intent@1");

export function presetsIntent() {
  let o = globalThis[PRESETS_INTENT_KEY];
  if (!o || typeof o !== "object" || !(o.listeners instanceof Set)) {
    o = { state: undefined, at: undefined, listeners: new Set() };
    globalThis[PRESETS_INTENT_KEY] = o;
  }
  return o;
}

export function setPresetsIntent(state) {
  const o = presetsIntent();
  o.state = state;
  o.at = Date.now();
  for (const fn of [...o.listeners]) { try { fn(state); } catch (error) {} }
}

/** 独立行等 presets 表态的时限。 */
export const DEFER = { long: 15000, short: 3000 };
/** 仅测试用：改等待时限。 */
export function _setDeferTimings(t = {}) {
  if (t.long !== undefined) DEFER.long = t.long;
  if (t.short !== undefined) DEFER.short = t.short;
}

export function coordinator() {
  let c = globalThis[COORD_KEY];
  if (!c || !Array.isArray(c.claims)) {
    c = { claims: [], seq: 0, ours: new WeakSet() };
    globalThis[COORD_KEY] = c;
  }
  if (!(c.watchers instanceof Set)) c.watchers = new Set();
  return c;
}

/** 没有 layers 字段时的共同身份：DSH 每个进程只有一个工具注册表（cordis 根上的 ToolsService）。 */
export const SHARED_REGISTRY_KEY = Symbol.for("dsh-flash-sh/shared-registry-key@1");

export function registryKey(registry) {
  try {
    const layers = registry && registry.layers;
    if (layers !== null && layers !== undefined && (typeof layers === "object" || typeof layers === "function")) return layers;
  } catch (error) {}
  return SHARED_REGISTRY_KEY;
}

export const claimTool = (x) => (x && typeof x.toolName === "string" ? x.toolName : "flash_sh");

export function lookup(registry, toolName) {
  try {
    return typeof registry.get === "function" ? registry.get(toolName) : undefined;
  } catch (error) {
    return undefined;
  }
}

/** 在同一个工具注册表上的候选里选出应持有 fl_bash 的那个，并让其余的让位。 */
export function elect(key) {
  const c = coordinator();
  // 注销和注册都可能同步触发 tools/change。整个交接只由外层选举完成。
  c.electing ??= new Set();
  if (c.electing.has(key)) return;
  c.electing.add(key);
  try {
    const mine = c.claims.filter((x) => x.key === key && claimTool(x) === TOOL_NAME)
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq);
    const preferred = mine[0];
    if (!preferred) return;
    for (const x of mine) if (x !== preferred && x.active) x.deactivate(preferred);
    // 临时注册失败时给首选提供者一次重试，再让其它候选接回。
    // 每次都重查注册表，第三方在交接窗口注册时立即停止。
    for (const candidate of [preferred, ...mine]) {
      if (!c.claims.includes(candidate)) continue;
      candidate.activate();
      if (candidate.active) {
        for (const x of mine) if (x !== candidate) x.yieldTo(candidate);
        return;
      }
      if (lookup(candidate.registry, TOOL_NAME) !== undefined) return;
    }
  } finally {
    c.electing.delete(key);
  }
}

/** 供测试 / doctor：当前各候选的状态。 */
export function claimsSnapshot(registry) {
  const key = registry === undefined ? undefined : registryKey(registry);
  return coordinator().claims.filter((x) => (key === undefined || x.key === key) && claimTool(x) === TOOL_NAME).map((x) => ({ owner: x.owner, priority: x.priority, active: x.active, waiting: x.waiting }));
}

export function presetsRowHint(ctx) {
  try {
    let group = ctx && ctx.fiber && ctx.fiber.entry ? ctx.fiber.entry.parent : undefined;
    let seen = false;
    for (let depth = 0; group && depth < 8; depth++) {
      if (Array.isArray(group.data)) {
        seen = true;
        const row = group.data.find((o) => o && (o.id === "fl-bash" || o.name === "dsh-flash-presets/fl-bash"));
        if (row) return row.disabled === true ? "disabled" : "present";
        const legacy = group.data.find((o) => o && (o.id === "flash-sh" || (o.id === "flash-presets" && o.config && typeof o.config === "object" && o.config.flashSh !== undefined)));
        if (legacy) return legacy.disabled === true ? "disabled" : "present";
      }
      const up = group.ctx && group.ctx.fiber && group.ctx.fiber.entry;
      group = up ? up.parent : undefined;
    }
    return seen ? "absent" : "unknown";
  } catch (error) {
    return "unknown";
  }
}

const COMPARED_FIELDS = ["approval", "approvalMemory", "sandbox", "timeoutMs", "maxTimeoutMs", "promoteOnTimeout", "foregroundWaitMs", "maxOutputBytes", "encoding", "exitDrainGraceMs", "exitDrainMaxMs", "binPath", "allowNonWindows"];
/** 两边配置不同的字段（让位时写进 warn，告诉用户哪边生效）。 */
export function configDiff(a, b) {
  const out = [];
  for (const k of COMPARED_FIELDS) {
    const x = a ? a[k] : undefined;
    const y = b ? b[k] : undefined;
    if (JSON.stringify(x) !== JSON.stringify(y)) out.push(k + " (" + JSON.stringify(x) + " here vs " + JSON.stringify(y) + ")");
  }
  return out;
}
