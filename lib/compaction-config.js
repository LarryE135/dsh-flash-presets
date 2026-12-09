// 自动压缩三档配置与环境变量解析（Issue #99 / #101）：
//
// 档位（mode / DSH_FLASH_PRESETS_COMPACTION）：
//   · off（别名 0 / false）         → auto: false（关闭自动压缩与溢出救援，只保留手动 /compact）
//   · late（默认；别名 default/safe）→ auto: true, thresholdRatio: 0.9（天花板附近兜底，保留 maxOverflowRetries 溢出救援）
//   · eager（别名 early）            → auto: true, thresholdRatio: 0.25（旧版激进早压，1M 窗口约 250k 触发）
//
// 显式覆写：
//   · DSH_FLASH_PRESETS_COMPACTION_RATIO=<(0, 1]>    直接指定 thresholdRatio
//   · DSH_FLASH_PRESETS_COMPACTION_RETAIN=<整数>=0>   直接指定 retainTokens（默认 20000）
//   · profile 补丁中 `- id: flash-presets` 的 `config.compaction`:
//       { mode?: 'off'|'late'|'eager', thresholdRatio?: number, retainTokens?: number, auto?: boolean }
//
// 优先级：环境变量 ＞ profile 层 flash-presets.config.compaction ＞ 默认 late（auto=true, 0.9, 20000）。
//
// 本文件同时导出供 presets/*.patch.yml 使用的规范 !!js 表达式（由 scripts/verify-yaml.mjs 与
// scripts/platform-tags.mjs 双向校验，确保 YAML 表达式与本模块求值结果逐分支一致）。

export const DEFAULT_COMPACTION = Object.freeze({
  mode: "late",
  thresholdRatio: 0.9,
  retainTokens: 20000,
  auto: true,
});

export const COMPACTION_MODE_RATIOS = Object.freeze({
  late: 0.9,
  eager: 0.25,
});

// 规范 !!js 表达式（无 ": "、无单引号、无 "#"，可直接被 DSH entryListSchema 解析与往返 dump）。
// 必须与 resolveCompactionConfig() 保持逐分支一致（verify-yaml.mjs 会用全量用例双向断言）。
export const COMPACTION_JS_EXPRESSIONS = Object.freeze({
  thresholdRatio:
    '((c0,e)=>{let c;try{const l=c0?.get?.("loader")??c0?.root?.get?.("loader");for(const x of l?.entries?.()||[])if(x?.options?.id==="flash-presets"&&!x.disabled){c=x.options.config?.compaction;break}}catch{}const n=v=>{if(typeof v!=="number"&&(typeof v!=="string"||v.trim()===""))return NaN;const x=Number(v);return Number.isFinite(x)&&x>0&&x<=1?x:NaN};const er=n(e.DSH_FLASH_PRESETS_COMPACTION_RATIO);if(er===er)return er;const em=String(e.DSH_FLASH_PRESETS_COMPACTION??"").trim().toLowerCase();if(em==="eager"||em==="early")return 0.25;if(em==="late"||em==="default"||em==="safe")return 0.9;const cr=n(c?.thresholdRatio);if(cr===cr)return cr;const cm=String(c?.mode??"").trim().toLowerCase();return cm==="eager"||cm==="early"?0.25:0.9})(ctx,process.env)',
  retainTokens:
    '((c0,e)=>{let c;try{const l=c0?.get?.("loader")??c0?.root?.get?.("loader");for(const x of l?.entries?.()||[])if(x?.options?.id==="flash-presets"&&!x.disabled){c=x.options.config?.compaction;break}}catch{}const k=v=>{if(typeof v!=="number"&&(typeof v!=="string"||v.trim()===""))return NaN;const x=Number(v);return Number.isInteger(x)&&x>=0?x:NaN};const er=k(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN);if(er===er)return er;const cr=k(c?.retainTokens);return cr===cr?cr:20000})(ctx,process.env)',
  auto:
    '((c0,e)=>{let c;try{const l=c0?.get?.("loader")??c0?.root?.get?.("loader");for(const x of l?.entries?.()||[])if(x?.options?.id==="flash-presets"&&!x.disabled){c=x.options.config?.compaction;break}}catch{}const em=String(e.DSH_FLASH_PRESETS_COMPACTION??"").trim().toLowerCase();if(em==="0"||em==="false"||em==="off")return false;if(em==="1"||em==="true"||em==="late"||em==="eager"||em==="early"||em==="default"||em==="safe")return true;if(typeof c?.auto==="boolean")return c.auto;const cm=String(c?.mode??"").trim().toLowerCase();return !(cm==="0"||cm==="false"||cm==="off")})(ctx,process.env)',
});

function parseRatio(v) {
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return NaN;
  const x = Number(v);
  return Number.isFinite(x) && x > 0 && x <= 1 ? x : NaN;
}

function parseRetain(v) {
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return NaN;
  const x = Number(v);
  return Number.isInteger(x) && x >= 0 ? x : NaN;
}

function normalizeToken(v) {
  return String(v ?? "").trim().toLowerCase();
}

const KNOWN_ENV_MODES = new Set(["", "0", "false", "off", "1", "true", "late", "default", "safe", "eager", "early"]);
const KNOWN_CFG_MODES = new Set(["", "0", "false", "off", "late", "default", "safe", "eager", "early"]);

/**
 * 解析自动压缩生效配置，并收集非法输入告警（绝不抛错阻断启动）。
 * @param {object|undefined} profileCfg - 来自 `flash-presets.config.compaction` 的对象
 * @param {Record<string, string|undefined>} env - 环境变量表（默认 process.env）
 * @returns {{ mode: string, auto: boolean, thresholdRatio: number, retainTokens: number, source: string, warnings: string[] }}
 */
export function resolveCompactionConfig(profileCfg, env = process.env) {
  const c = profileCfg !== null && typeof profileCfg === "object" && !Array.isArray(profileCfg) ? profileCfg : {};
  const e = env !== null && typeof env === "object" ? env : {};
  const warnings = [];

  const rawEm = e.DSH_FLASH_PRESETS_COMPACTION;
  const em = normalizeToken(rawEm);
  if (rawEm !== undefined && rawEm !== "" && !KNOWN_ENV_MODES.has(em)) {
    warnings.push("DSH_FLASH_PRESETS_COMPACTION=" + JSON.stringify(rawEm) + " 无效（可填 off/late/eager/0/1），已忽略");
  }
  const rawCm = c.mode;
  const cm = normalizeToken(rawCm);
  if (rawCm !== undefined && rawCm !== "" && !KNOWN_CFG_MODES.has(cm)) {
    warnings.push("flash-presets.config.compaction.mode=" + JSON.stringify(rawCm) + " 无效（可填 off/late/eager），已忽略");
  }

  // auto
  let auto;
  let autoSrc = "default";
  if (em === "0" || em === "false" || em === "off") { auto = false; autoSrc = "env"; }
  else if (em === "1" || em === "true" || em === "late" || em === "eager" || em === "early" || em === "default" || em === "safe") { auto = true; autoSrc = "env"; }
  else if (typeof c.auto === "boolean") { auto = c.auto; autoSrc = "profile"; }
  else if (cm === "0" || cm === "false" || cm === "off") { auto = false; autoSrc = "profile"; }
  else {
    if (c.auto !== undefined) warnings.push("flash-presets.config.compaction.auto 必须是布尔值，已忽略");
    auto = true;
    if (cm === "late" || cm === "default" || cm === "safe" || cm === "eager" || cm === "early") autoSrc = "profile";
  }

  // thresholdRatio
  let thresholdRatio;
  let ratioSrc = "default";
  const er = parseRatio(e.DSH_FLASH_PRESETS_COMPACTION_RATIO);
  if (e.DSH_FLASH_PRESETS_COMPACTION_RATIO !== undefined && String(e.DSH_FLASH_PRESETS_COMPACTION_RATIO).trim() !== "" && !Number.isFinite(er)) {
    warnings.push("DSH_FLASH_PRESETS_COMPACTION_RATIO=" + JSON.stringify(e.DSH_FLASH_PRESETS_COMPACTION_RATIO) + " 必须是 (0, 1] 内的数字，已忽略");
  }
  const cr = parseRatio(c.thresholdRatio);
  if (c.thresholdRatio !== undefined && !Number.isFinite(cr)) {
    warnings.push("flash-presets.config.compaction.thresholdRatio=" + JSON.stringify(c.thresholdRatio) + " 必须是 (0, 1] 内的数字，已忽略");
  }
  if (Number.isFinite(er)) { thresholdRatio = er; ratioSrc = "env"; }
  else if (em === "eager" || em === "early") { thresholdRatio = 0.25; ratioSrc = "env"; }
  else if (em === "late" || em === "default" || em === "safe") { thresholdRatio = 0.9; ratioSrc = "env"; }
  else if (Number.isFinite(cr)) { thresholdRatio = cr; ratioSrc = "profile"; }
  else if (cm === "eager" || cm === "early") { thresholdRatio = 0.25; ratioSrc = "profile"; }
  else { thresholdRatio = 0.9; if (cm === "late" || cm === "default" || cm === "safe") ratioSrc = "profile"; }

  // retainTokens
  let retainTokens;
  let retainSrc = "default";
  const eret = parseRetain(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN);
  if (e.DSH_FLASH_PRESETS_COMPACTION_RETAIN !== undefined && String(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN).trim() !== "" && !Number.isFinite(eret)) {
    warnings.push("DSH_FLASH_PRESETS_COMPACTION_RETAIN=" + JSON.stringify(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN) + " 必须是非负整数，已忽略");
  }
  const cret = parseRetain(c.retainTokens);
  if (c.retainTokens !== undefined && !Number.isFinite(cret)) {
    warnings.push("flash-presets.config.compaction.retainTokens=" + JSON.stringify(c.retainTokens) + " 必须是非负整数，已忽略");
  }
  if (Number.isFinite(eret)) { retainTokens = eret; retainSrc = "env"; }
  else if (Number.isFinite(cret)) { retainTokens = cret; retainSrc = "profile"; }
  else retainTokens = 20000;

  const mode = !auto ? "off" : thresholdRatio === 0.25 ? "eager" : thresholdRatio === 0.9 ? "late" : "custom";
  const sources = new Set([autoSrc, ratioSrc, retainSrc].filter((s) => s !== "default"));
  const source = sources.has("env") ? (sources.has("profile") ? "env+profile" : "env") : sources.has("profile") ? "profile" : "default";
  return { mode, auto, thresholdRatio, retainTokens, source, warnings };
}
