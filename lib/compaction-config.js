// 自动压缩三档解析（eager=0.25 默认 | late=0.9 | off）及 presets/*.patch.yml 规范 !!js 表达式。
// 优先级：DSH_FLASH_PRESETS_COMPACTION* 环境变量 > flash-presets.config.compaction > 顶层 compaction-basic 手动配置 > 默认 eager(0.25)。

export const DEFAULT_COMPACTION = Object.freeze({
  mode: "eager",
  thresholdRatio: 0.25,
  retainTokens: 20000,
  auto: true,
});

export const COMPACTION_MODE_RATIOS = Object.freeze({
  eager: 0.25,
  late: 0.9,
});

// 规范 !!js 表达式（无 ": "/单引号/"#"，与 resolveCompactionConfig() 逐分支一致，由 verify-yaml.mjs 校验）
export const COMPACTION_JS_EXPRESSIONS = Object.freeze({
  thresholdRatio:
    '((c0,e)=>{let c,u;try{const l=c0?.root?.get?.("loader")??c0?.get?.("loader");if(l?.store){const f=l.store["flash-presets"];if(f&&!f.disabled)c=f.options?.config?.compaction;u=l.store["compaction-basic"]?.options?.config}else{for(const x of l?.entries?.()||[]){const id=x?.options?.id;if(id==="flash-presets"&&!x.disabled&&c===undefined)c=x.options.config?.compaction;if(id==="compaction-basic"&&(!x.parent||x.parent===l.root)&&u===undefined)u=x.options.config}}}catch{}const n=v=>{if(typeof v!=="number"&&(typeof v!=="string"||v.trim()===""))return NaN;const x=Number(v);return Number.isFinite(x)&&x>0&&x<=1?x:NaN};const er=n(e.DSH_FLASH_PRESETS_COMPACTION_RATIO);if(er===er)return er;const em=String(e.DSH_FLASH_PRESETS_COMPACTION??"").trim().toLowerCase();if(em==="late"||em==="safe")return 0.9;if(em==="eager"||em==="early"||em==="default")return 0.25;const cr=n(c?.thresholdRatio);if(cr===cr)return cr;const cm=String(c?.mode??"").trim().toLowerCase();if(cm==="late"||cm==="safe")return 0.9;if(cm==="eager"||cm==="early"||cm==="default")return 0.25;const ur=n(u?.thresholdRatio);return ur===ur?ur:0.25})(ctx,process.env)',
  retainTokens:
    '((c0,e)=>{let c,u;try{const l=c0?.root?.get?.("loader")??c0?.get?.("loader");if(l?.store){const f=l.store["flash-presets"];if(f&&!f.disabled)c=f.options?.config?.compaction;u=l.store["compaction-basic"]?.options?.config}else{for(const x of l?.entries?.()||[]){const id=x?.options?.id;if(id==="flash-presets"&&!x.disabled&&c===undefined)c=x.options.config?.compaction;if(id==="compaction-basic"&&(!x.parent||x.parent===l.root)&&u===undefined)u=x.options.config}}}catch{}const k=v=>{if(typeof v!=="number"&&(typeof v!=="string"||v.trim()===""))return NaN;const x=Number(v);return Number.isSafeInteger(x)&&x>=0?(x===0?0:x):NaN};const er=k(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN);if(er===er)return er;const cr=k(c?.retainTokens);if(cr===cr)return cr;const ur=k(u?.retainTokens);return ur===ur?ur:20000})(ctx,process.env)',
  auto:
    '((c0,e)=>{let c,u;try{const l=c0?.root?.get?.("loader")??c0?.get?.("loader");if(l?.store){const f=l.store["flash-presets"];if(f&&!f.disabled)c=f.options?.config?.compaction;u=l.store["compaction-basic"]?.options?.config}else{for(const x of l?.entries?.()||[]){const id=x?.options?.id;if(id==="flash-presets"&&!x.disabled&&c===undefined)c=x.options.config?.compaction;if(id==="compaction-basic"&&(!x.parent||x.parent===l.root)&&u===undefined)u=x.options.config}}}catch{}const em=String(e.DSH_FLASH_PRESETS_COMPACTION??"").trim().toLowerCase();if(em==="0"||em==="false"||em==="off")return false;if(em==="1"||em==="true"||em==="late"||em==="eager"||em==="early"||em==="default"||em==="safe")return true;if(typeof c?.auto==="boolean")return c.auto;const cm=String(c?.mode??"").trim().toLowerCase();if(cm==="0"||cm==="false"||cm==="off")return false;if(cm==="late"||cm==="eager"||cm==="early"||cm==="default"||cm==="safe")return true;if(typeof u?.auto==="boolean")return u.auto;return true})(ctx,process.env)',
});

function parseRatio(v) {
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return NaN;
  const x = Number(v);
  return Number.isFinite(x) && x > 0 && x <= 1 ? x : NaN;
}

function parseRetain(v) {
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return NaN;
  const x = Number(v);
  return Number.isSafeInteger(x) && x >= 0 ? (x === 0 ? 0 : x) : NaN;
}

function normalizeToken(v) {
  return String(v ?? "").trim().toLowerCase();
}

const KNOWN_ENV_MODES = new Set(["", "0", "false", "off", "1", "true", "late", "default", "safe", "eager", "early"]);
const KNOWN_CFG_MODES = new Set(["", "0", "false", "off", "late", "default", "safe", "eager", "early"]);

export function resolveCompactionConfig(profileCfg, env = process.env, userBasicCfg = null) {
  const c = profileCfg !== null && typeof profileCfg === "object" && !Array.isArray(profileCfg) ? profileCfg : {};
  const e = env !== null && typeof env === "object" ? env : {};
  const u = userBasicCfg !== null && typeof userBasicCfg === "object" && !Array.isArray(userBasicCfg) ? userBasicCfg : {};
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

  if (c.auto !== undefined && typeof c.auto !== "boolean") {
    warnings.push("flash-presets.config.compaction.auto 必须是布尔值，已忽略");
  } else if (c.auto === true && (cm === "0" || cm === "false" || cm === "off")) {
    warnings.push("flash-presets.config.compaction 同时写了 mode=off 与 auto=true，已按 auto=true 生效");
  }
  if (u.auto !== undefined && typeof u.auto !== "boolean") {
    warnings.push("compaction-basic.config.auto 必须是布尔值，已忽略");
  }
  let auto;
  let autoSrc = "default";
  if (em === "0" || em === "false" || em === "off") { auto = false; autoSrc = "env"; }
  else if (em === "1" || em === "true" || em === "late" || em === "eager" || em === "early" || em === "default" || em === "safe") { auto = true; autoSrc = "env"; }
  else if (typeof c.auto === "boolean") { auto = c.auto; autoSrc = "profile"; }
  else if (cm === "0" || cm === "false" || cm === "off") { auto = false; autoSrc = "profile"; }
  else if (cm === "late" || cm === "default" || cm === "safe" || cm === "eager" || cm === "early") { auto = true; autoSrc = "profile"; }
  else if (typeof u.auto === "boolean") { auto = u.auto; autoSrc = "compaction-basic"; }
  else { auto = true; }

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
  const ur = parseRatio(u.thresholdRatio);
  if (u.thresholdRatio !== undefined && !Number.isFinite(ur)) {
    warnings.push("compaction-basic.config.thresholdRatio=" + JSON.stringify(u.thresholdRatio) + " 必须是 (0, 1] 内的数字，已忽略");
  }
  if (Number.isFinite(er)) { thresholdRatio = er; ratioSrc = "env"; }
  else if (em === "late" || em === "safe") { thresholdRatio = 0.9; ratioSrc = "env"; }
  else if (em === "eager" || em === "early" || em === "default") { thresholdRatio = 0.25; ratioSrc = "env"; }
  else if (Number.isFinite(cr)) { thresholdRatio = cr; ratioSrc = "profile"; }
  else if (cm === "late" || cm === "safe") { thresholdRatio = 0.9; ratioSrc = "profile"; }
  else if (cm === "eager" || cm === "early" || cm === "default") { thresholdRatio = 0.25; ratioSrc = "profile"; }
  else if (Number.isFinite(ur)) { thresholdRatio = ur; ratioSrc = "compaction-basic"; }
  else { thresholdRatio = 0.25; }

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
  const uret = parseRetain(u.retainTokens);
  if (u.retainTokens !== undefined && !Number.isFinite(uret)) {
    warnings.push("compaction-basic.config.retainTokens=" + JSON.stringify(u.retainTokens) + " 必须是非负整数，已忽略");
  }
  if (Number.isFinite(eret)) { retainTokens = eret; retainSrc = "env"; }
  else if (Number.isFinite(cret)) { retainTokens = cret; retainSrc = "profile"; }
  else if (Number.isFinite(uret)) { retainTokens = uret; retainSrc = "compaction-basic"; }
  else retainTokens = 20000;

  const mode = !auto ? "off" : thresholdRatio === 0.25 ? "eager" : thresholdRatio === 0.9 ? "late" : "custom";
  const sources = new Set([autoSrc, ratioSrc, retainSrc].filter((s) => s !== "default"));
  const source = ["env", "profile", "compaction-basic"].filter((s) => sources.has(s)).join("+") || "default";
  return { mode, auto, thresholdRatio, retainTokens, source, warnings };
}
