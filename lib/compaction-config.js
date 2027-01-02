import { DEFAULT_RETAIN_TOKENS, PRESET_RATIOS, defaultRatioFor } from './preset-catalog.js?api=2';

// 自动压缩解析与 presets/*.patch.yml 规范 !!js 表达式。
// 优先级：DSH_FLASH_PRESETS_COMPACTION* 环境变量 > 面板持久化设置（$DSH_HOME/flash-presets/settings.json，按 presetId 分桶）
//   > flash-presets.config.compaction > 顶层 compaction-basic 手动配置 > 各预设默认值。

export const DEFAULT_COMPACTION = Object.freeze({
  mode: "eager",
  thresholdRatio: 0.25,
  retainTokens: DEFAULT_RETAIN_TOKENS,
  auto: true,
});

export const COMPACTION_MODE_RATIOS = Object.freeze({
  eager: 0.25,
  late: 0.9,
});

function canonicalPresetId(presetId) {
  return Object.hasOwn(PRESET_RATIOS, presetId) ? presetId : "flash-lean-ptc-v3-5";
}

// 规范 !!js 表达式（无 ": "/单引号/"#"，与 resolveCompactionConfig() 逐分支一致，由 verify-yaml.mjs 校验）
// DSH Web 用 include 加载 profile。先取当前上下文的 loader（新版禁止直接访问 ctx.root），
// 只查 profile 顶层，避开各个预设自己的 compaction-basic。旧版仍可用 store / entries。
// flash-presets 未禁用时，再尝试通过 Node 内置模块读取 $DSH_HOME/flash-presets/settings.json 的按预设面板配置。
function loaderExpression(presetId) {
  const pid = canonicalPresetId(presetId);
  return '((c0,p)=>{const e=p?.env||{};let c,u,g,d=false;try{const l=c0?.get?.("loader")??c0?.root?.get?.("loader"),s=l?.store?.include?.subtree?.store??l?.store;if(s){const f=s["flash-presets"];if(f){if(f.disabled)d=true;else c=f.options?.config?.compaction}u=s["compaction-basic"]?.options?.config}if((c===undefined&&!d)||u===undefined){for(const x of l?.entries?.()||[]){const id=x?.options?.id;if(id==="flash-presets"&&c===undefined&&!d){if(x.disabled)d=true;else c=x.options.config?.compaction}if(id==="compaction-basic"&&(!x.parent||x.parent===l.root)&&u===undefined)u=x.options.config}}}catch{}if(!d){try{const fs=p?.getBuiltinModule?.("node:fs"),os=p?.getBuiltinModule?.("node:os"),pt=p?.getBuiltinModule?.("node:path");if(fs&&pt){const h=String(e.DSH_HOME||"").trim()||(os?pt.join(os.homedir(),".dsh"):"");if(h){let r;const sf=pt.join(h,"flash-presets","settings.json");for(let i=0;i<3;i++){try{r=fs.readFileSync(sf,"utf8");break}catch(err){if(i===2||(err?.code!=="EBUSY"&&err?.code!=="EPERM"&&err?.code!=="EACCES"))throw err;try{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*(i+1))}catch{}}}const j=JSON.parse(r.replace(/^\\uFEFF/,"")),m=j?.context?.presets;if(m&&typeof m==="object"&&!Array.isArray(m)&&Object.prototype.hasOwnProperty.call(m,"' + pid + '"))g=m["' + pid + '"]}}}catch{}}';
}

// 只改变没有任何覆盖项时的回退值，显式 eager / early / default 仍是 0.25。
function ratioBody(presetId) {
  return 'const n=v=>{if(typeof v!=="number"&&(typeof v!=="string"||v.trim()===""))return NaN;const x=Number(v);return Number.isFinite(x)&&x>0&&x<=1?x:NaN};const er=n(e.DSH_FLASH_PRESETS_COMPACTION_RATIO);if(er===er)return er;const em=String(e.DSH_FLASH_PRESETS_COMPACTION??"").trim().toLowerCase();if(em==="late"||em==="safe")return 0.9;if(em==="eager"||em==="early"||em==="default")return 0.25;const gr=n(g?.thresholdRatio);if(gr===gr)return gr;const cr=n(c?.thresholdRatio);if(cr===cr)return cr;const cm=String(c?.mode??"").trim().toLowerCase();if(cm==="late"||cm==="safe")return 0.9;if(cm==="eager"||cm==="early"||cm==="default")return 0.25;const ur=n(u?.thresholdRatio);return ur===ur?ur:' + defaultRatioFor(presetId);
}
const retainPrefix = 'const k=v=>{if(typeof v!=="number"&&(typeof v!=="string"||v.trim()===""))return NaN;const x=Number(v);return Number.isSafeInteger(x)&&x>=0?(x===0?0:x):NaN};const er=k(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN);if(er===er)return er;const gr=k(g?.retainTokens);if(gr===gr)return gr;const cr=k(c?.retainTokens);if(cr===cr)return cr;const ur=k(u?.retainTokens);return ur===ur?ur:';
const retainBody = retainPrefix + DEFAULT_RETAIN_TOKENS;
const retainSource = retainPrefix + 'undefined';
const autoBody = 'const em=String(e.DSH_FLASH_PRESETS_COMPACTION??"").trim().toLowerCase();if(em==="0"||em==="false"||em==="off")return false;if(em==="1"||em==="true"||em==="late"||em==="eager"||em==="early"||em==="default"||em==="safe")return true;if(typeof g?.auto==="boolean")return g.auto;if(typeof c?.auto==="boolean")return c.auto;const cm=String(c?.mode??"").trim().toLowerCase();if(cm==="0"||cm==="false"||cm==="off")return false;if(cm==="late"||cm==="eager"||cm==="early"||cm==="default"||cm==="safe")return true;if(typeof u?.auto==="boolean")return u.auto;return true';

// 同一函数也嵌入 YAML 的 !!js 中。保持自包含，避免依赖包内模块或宿主的预发布版本排序。
export function compactionRetention(quotes, explicitRetain, basic, profile) {
  const enabled = profile?.retainTail ?? basic?.retainTail;
  let retainTail = !quotes || explicitRetain;
  if (typeof enabled === "boolean") retainTail = enabled;
  const policy = { retainTail };
  const cap = profile?.quoteTokens ?? basic?.quoteTokens;
  if (quotes && Number.isSafeInteger(cap) && cap >= 0) policy.quoteTokens = cap;
  else if (quotes && !retainTail) policy.quoteTokens = 5000;
  return policy;
}

// 老宿主连值为 undefined 的新键也拒绝。读取一次设置文件并区分显式预算和默认预算。
export function compactionExpression(presetId) {
  return loaderExpression(presetId)
    + 'const r=(()=>{' + retainSource + '})();const o={thresholdRatio:(()=>{' + ratioBody(presetId)
    + '})(),retainTokens:r??' + DEFAULT_RETAIN_TOKENS + ',auto:(()=>{' + autoBody + '})()};'
    + 'const schema=c0?.fiber?.runtime?.Config?.dict;if(schema?.retainTail){'
    + 'const policy=(' + compactionRetention.toString().replace(/\s+/g, ' ') + ')(!!schema.quoteTokens,r!==undefined,u,c);'
    + 'o.retainTail=policy.retainTail;if(policy.quoteTokens!==undefined)o.quoteTokens=policy.quoteTokens}return o})(ctx,process)';
}

// doctor 仍能安全识别旧补丁中分开写的三个 !!js 标签。
export function thresholdRatioExpression(presetId) {
  return loaderExpression(presetId) + ratioBody(presetId) + '})(ctx,process)';
}

export function retainTokensExpression(presetId) {
  return loaderExpression(presetId) + retainBody + '})(ctx,process)';
}

export function autoExpression(presetId) {
  return loaderExpression(presetId) + autoBody + '})(ctx,process)';
}

export const COMPACTION_JS_EXPRESSIONS = Object.freeze({
  thresholdRatio: thresholdRatioExpression(),
  retainTokens: retainTokensExpression(),
  auto: autoExpression(),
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

function pickPanelPreset(panelCfg, presetId) {
  if (panelCfg === null || typeof panelCfg !== "object" || Array.isArray(panelCfg)) return {};
  const pid = canonicalPresetId(presetId);
  const byContext = panelCfg.context?.presets;
  if (byContext && typeof byContext === "object" && !Array.isArray(byContext)) {
    const row = Object.prototype.hasOwnProperty.call(byContext, pid) ? byContext[pid] : null;
    return row !== null && typeof row === "object" && !Array.isArray(row) ? row : {};
  }
  const byPresets = panelCfg.presets;
  if (byPresets && typeof byPresets === "object" && !Array.isArray(byPresets)) {
    const row = Object.prototype.hasOwnProperty.call(byPresets, pid) ? byPresets[pid] : null;
    return row !== null && typeof row === "object" && !Array.isArray(row) ? row : {};
  }
  // 也支持调用方直接传入单预设行 { auto?, thresholdRatio?, retainTokens? }
  if ("auto" in panelCfg || "thresholdRatio" in panelCfg || "retainTokens" in panelCfg) return panelCfg;
  return {};
}

export function compactionEnvLocks(env = process.env) {
  const e = env !== null && typeof env === "object" ? env : {};
  const em = normalizeToken(e.DSH_FLASH_PRESETS_COMPACTION);
  const er = parseRatio(e.DSH_FLASH_PRESETS_COMPACTION_RATIO);
  const eret = parseRetain(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN);
  const vars = [];

  const autoLocked = em === "0" || em === "false" || em === "off"
    || em === "1" || em === "true" || em === "late" || em === "eager" || em === "early" || em === "default" || em === "safe";
  const ratioFromEnv = Number.isFinite(er);
  const ratioFromMode = em === "late" || em === "safe" || em === "eager" || em === "early" || em === "default";
  const ratioLocked = ratioFromEnv || ratioFromMode;
  const retainLocked = Number.isFinite(eret);

  if (autoLocked || ratioFromMode) {
    vars.push({ name: "DSH_FLASH_PRESETS_COMPACTION", value: String(e.DSH_FLASH_PRESETS_COMPACTION).trim() });
  }
  if (ratioFromEnv) {
    vars.push({ name: "DSH_FLASH_PRESETS_COMPACTION_RATIO", value: String(er) });
  }
  if (retainLocked) {
    vars.push({ name: "DSH_FLASH_PRESETS_COMPACTION_RETAIN", value: String(eret) });
  }
  return {
    any: autoLocked || ratioLocked || retainLocked,
    auto: autoLocked,
    thresholdRatio: ratioLocked,
    retainTokens: retainLocked,
    vars,
  };
}

// Static installers have no Cordis schema. RC2 is the first supported build
// verified to accept quoteTokens. Older offline profiles keep their key set.
export function supportsQuoteTokens(version) {
  const v = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(version ?? "");
  if (!v) return false;
  if (+v[1] !== 0) return true;
  if (+v[2] !== 4) return +v[2] > 4;
  if (+v[3] !== 0) return true;
  return !v[4] || Number(/^rc\.(\d+)$/.exec(v[4])?.[1]) >= 2;
}

export function resolveCompactionConfig(profileCfg, env = process.env, userBasicCfg = null, presetId, panelCfg = null, hostVersion) {
  const c = profileCfg !== null && typeof profileCfg === "object" && !Array.isArray(profileCfg) ? profileCfg : {};
  const e = env !== null && typeof env === "object" ? env : {};
  const u = userBasicCfg !== null && typeof userBasicCfg === "object" && !Array.isArray(userBasicCfg) ? userBasicCfg : {};
  const g = pickPanelPreset(panelCfg, presetId);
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

  if (g.auto !== undefined && typeof g.auto !== "boolean") {
    warnings.push("flash-presets 面板设置 auto 必须是布尔值，已忽略");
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
  else if (typeof g.auto === "boolean") { auto = g.auto; autoSrc = "panel"; }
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
  const gr = parseRatio(g.thresholdRatio);
  if (g.thresholdRatio !== undefined && !Number.isFinite(gr)) {
    warnings.push("flash-presets 面板设置 thresholdRatio=" + JSON.stringify(g.thresholdRatio) + " 必须是 (0, 1] 内的数字，已忽略");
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
  else if (Number.isFinite(gr)) { thresholdRatio = gr; ratioSrc = "panel"; }
  else if (Number.isFinite(cr)) { thresholdRatio = cr; ratioSrc = "profile"; }
  else if (cm === "late" || cm === "safe") { thresholdRatio = 0.9; ratioSrc = "profile"; }
  else if (cm === "eager" || cm === "early" || cm === "default") { thresholdRatio = 0.25; ratioSrc = "profile"; }
  else if (Number.isFinite(ur)) { thresholdRatio = ur; ratioSrc = "compaction-basic"; }
  else { thresholdRatio = defaultRatioFor(presetId); }

  let retainTokens;
  let retainSrc = "default";
  const eret = parseRetain(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN);
  if (e.DSH_FLASH_PRESETS_COMPACTION_RETAIN !== undefined && String(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN).trim() !== "" && !Number.isFinite(eret)) {
    warnings.push("DSH_FLASH_PRESETS_COMPACTION_RETAIN=" + JSON.stringify(e.DSH_FLASH_PRESETS_COMPACTION_RETAIN) + " 必须是非负整数，已忽略");
  }
  const gret = parseRetain(g.retainTokens);
  if (g.retainTokens !== undefined && !Number.isFinite(gret)) {
    warnings.push("flash-presets 面板设置 retainTokens=" + JSON.stringify(g.retainTokens) + " 必须是非负整数，已忽略");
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
  else if (Number.isFinite(gret)) { retainTokens = gret; retainSrc = "panel"; }
  else if (Number.isFinite(cret)) { retainTokens = cret; retainSrc = "profile"; }
  else if (Number.isFinite(uret)) { retainTokens = uret; retainSrc = "compaction-basic"; }
  else retainTokens = DEFAULT_RETAIN_TOKENS;

  const mode = !auto ? "off" : thresholdRatio === 0.25 ? "eager" : thresholdRatio === 0.9 ? "late" : "custom";
  const sources = { auto: autoSrc, thresholdRatio: ratioSrc, retainTokens: retainSrc };
  const policy = hostVersion ? compactionRetention(supportsQuoteTokens(hostVersion), retainSrc !== "default", u, c) : {};
  if (policy.quoteTokens !== undefined) {
    sources.quoteTokens = policy.quoteTokens === c.quoteTokens ? "profile"
      : policy.quoteTokens === u.quoteTokens ? "compaction-basic" : "default";
  }
  const source = ["env", "panel", "profile", "compaction-basic"].filter((s) => Object.values(sources).includes(s)).join("+") || "default";
  return { mode, auto, thresholdRatio, retainTokens, ...policy, source, sources, warnings };
}
