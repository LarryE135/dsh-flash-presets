/**
 * 进程级协调：独立包 fl-bash 与 dsh-flash-presets 组件行同时启用时，确保同一工具注册表只注册一个 fl_bash。
 */

export const TOOL_NAME = "fl_bash";

export const OWNERS = Object.freeze({
  "dsh-flash-presets": { priority: 2, label: "dsh-flash-presets（fl-bash 组件行）" },
  "fl-bash": { priority: 1, label: "fl-bash（单独安装，fl-bash-standalone 行）" },
});

const COORD_KEY = Symbol.for("dsh-flash-sh/coordinator@1");
/**
 * presets 一侧的意向（第二轮审计 T2：消除启动时的短暂双注册）。dsh-flash-presets 的 lib/fl-bash-row.js 按同一个 Symbol
 * 直接写这个全局对象（与本文件的 setPresetsIntent 等价）：
 *   pending  presets 的 fl-bash 组件行开始 apply，还没决定要不要提供 fl_bash
 *   loading  presets 的 fl-bash 组件行决定挂上，claim 稍后到
 *   none     不提供（fl-bash 行关 / 平台不对 / 加载失败 / 子功能不注册 / 行被卸载）
 *   claimed  presets 的 claim 已登记（由 createPlugin 写）
 */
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
export const SHARED_REGISTRY_KEY = Object.freeze({ toString: () => "[flash-sh shared tool registry]" });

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
  const mine = c.claims.filter((x) => x.key === key && claimTool(x) === TOOL_NAME);
  if (mine.length === 0) return;
  const winner = mine.slice().sort((a, b) => b.priority - a.priority || a.seq - b.seq)[0];
  for (const x of mine) if (x !== winner && x.active) x.deactivate(winner);
  for (const x of mine) if (x !== winner) x.yieldTo(winner);
  winner.activate();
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

const COMPARED_FIELDS = ["approval", "approvalMemory", "sandbox", "timeoutMs", "maxTimeoutMs", "maxOutputBytes", "binPath", "allowNonWindows"];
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
