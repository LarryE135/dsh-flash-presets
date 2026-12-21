// Issue #89 回归测试：浮层面板绝不因脱树/隐藏/全零 DOMRect、窗口最小化 0×0、
// Entry 卸载（React 18 先 ref(null) 后 cleanup）或 120ms 内快点开关而漂移到软件左上角。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error("✗ " + name + (extra === undefined ? "" : "  -> " + JSON.stringify(extra))); failed += 1; }
  else console.log("✓ " + name);
}

function makeButton(sid, rect, connected = true) {
  return {
    isConnected: connected,
    getBoundingClientRect: () => ({ ...rect }),
    focus() {},
    closest: (sel) => (sel === "[data-conversation-session]"
      ? { getAttribute: (k) => (k === "data-conversation-session" ? sid : null) }
      : null),
  };
}

let domButtons = [];
let loadedMod = null;
const timeouts = [];
const headChildren = [];

globalThis.window = {
  innerWidth: 1280,
  innerHeight: 800,
  __ModuleLoader__: { load: (m) => { loadedMod = m; } },
  setTimeout: (fn, ms) => { const id = timeouts.length + 1; timeouts.push({ id, fn, ms, cleared: false }); return id; },
  clearTimeout: (id) => { const t = timeouts.find((x) => x.id === id); if (t) t.cleared = true; },
  setInterval: () => 0,
  clearInterval: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.document = {
  hidden: false,
  activeElement: null,
  documentElement: {},
  head: { appendChild: (el) => headChildren.push(el) },
  createElement: (tag) => ({ tag, id: "", textContent: "", parentNode: { removeChild() {} } }),
  getElementById: (id) => headChildren.find((el) => el.id === id) || null,
  querySelectorAll: (sel) => (sel === ".pmo-btn" ? domButtons : []),
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({
    ok: true, tier: "light", scope: "auto", max: false, autoApprove: false,
    phase: "idle", native: false, indicator: "idle", autoFires: 0,
    settings: { source: "default", default: { tier: "light", scope: "auto", max: false, autoApprove: false } },
  }),
});

// 最小 React 桩：支持单组件 render + ref(el)/ref(null) + useEffect cleanup 顺序演练
function makeReactMock() {
  const states = [];
  const refs = [];
  const effects = [];
  const layoutEffects = [];
  let si = 0, ri = 0, ei = 0, li = 0;
  return {
    resetRender() { si = 0; ri = 0; ei = 0; li = 0; },
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(init) {
      const idx = si++;
      if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
      return [states[idx], (v) => { states[idx] = typeof v === "function" ? v(states[idx]) : v; }];
    },
    useRef(init) {
      const idx = ri++;
      if (!(idx in refs)) refs[idx] = { current: init };
      return refs[idx];
    },
    useEffect(fn) { effects[ei++] = fn; },
    useLayoutEffect(fn) { layoutEffects[li++] = fn; },
    runEffects() { return effects.map((fn) => (typeof fn === "function" ? fn() : null)); },
    runLayoutEffects() { return layoutEffects.map((fn) => (typeof fn === "function" ? fn() : null)); },
  };
}

await import("../lib/client.js?anchor=" + Date.now());
const react = makeReactMock();
const exp = loadedMod.factory(() => react);
const S = exp.__debug;

// 1. isUsableRect 过滤全 0、NaN、null 等非法矩形
ok("isUsableRect 拒绝脱树/隐藏元素的全 0 DOMRect", !exp.__isUsableRect({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }));
ok("isUsableRect 拒绝 null / 非有限数", !exp.__isUsableRect(null) && !exp.__isUsableRect({ left: NaN, top: 0, bottom: 26, right: 26, width: 26, height: 26 }));
ok("isUsableRect 接受真实可见按钮矩形", exp.__isUsableRect({ left: 420, top: 720, right: 446, bottom: 746, width: 26, height: 26 }));

// 2. computePanelPosition：正常上方锚定、顶部翻转下方、最小化 0x0 拒绝重算、零面板尺寸拒绝重算
const above = exp.__computePanelPosition({ left: 420, top: 720, right: 446, bottom: 746, width: 26, height: 26 }, 308, 220, 1280, 800);
ok("正常底部输入框按钮 → 面板锚定在按钮正上方而非左上角", above && above.below === false && above.left === 408 && above.top === 490, above);

const flipped = exp.__computePanelPosition({ left: 420, top: 40, right: 446, bottom: 66, width: 26, height: 26 }, 308, 220, 1280, 800);
ok("按钮贴近顶栏时向下翻转且 top >= 8", flipped && flipped.below === true && flipped.top === 76, flipped);

const minimized = exp.__computePanelPosition({ left: 420, top: 720, right: 446, bottom: 746, width: 26, height: 26 }, 308, 220, 0, 0);
ok("Windows 窗口最小化（0×0 视口）跳过重算，不钳死到 (8, 8)", minimized === null, minimized);

const unmeasured = exp.__computePanelPosition({ left: 420, top: 720, right: 446, bottom: 746, width: 26, height: 26 }, 308, 0, 1280, 800);
ok("面板尚未排版（offsetHeight=0）时不提前提交坐标", unmeasured === null, unmeasured);

const zeroAnchor = exp.__computePanelPosition({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }, 308, 220, 1280, 800);
ok("全零锚点矩形绝不算出左上角 (8, 10)", zeroAnchor === null, zeroAnchor);

// 3. resolveAnchorRect：脱树/隐藏 S.el、重找活按钮、分屏会话不匹配、彻底失锚返回 null
const deadBtn = makeButton("sess-1", { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }, false);
const liveBtn1 = makeButton("sess-1", { left: 500, top: 700, right: 526, bottom: 726, width: 26, height: 26 }, true);
const liveBtn2 = makeButton("sess-2", { left: 920, top: 700, right: 946, bottom: 726, width: 26, height: 26 }, true);
domButtons = [liveBtn1, liveBtn2];

S.el = deadBtn;
S.rect = null;
S.panelSid = "sess-1";
const recovered = exp.__resolveAnchorRect("sess-1");
ok("S.el 脱树且返回全 0 矩形时，自动重绑定 sess-1 的活按钮", recovered && recovered.live === true && recovered.rect.left === 500 && S.el === liveBtn1, recovered);

// 分屏：S.el 还指着 sess-1，但 panelSid 已切到 sess-2 → 自动切到 sess-2 的按钮
const switched = exp.__resolveAnchorRect("sess-2");
ok("分屏下 panelSid 与 S.el 会话不一致时，切到目标会话活按钮", switched && switched.live === true && switched.rect.left === 920 && S.el === liveBtn2, switched);

// S.el 还在文档树但 display:none（全 0），且 DOM 中无可见活按钮、也无有效 S.rect → 返回 null（不退回左上角 24,24）
const hiddenBtn = makeButton("sess-1", { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }, true);
domButtons = [hiddenBtn];
S.el = hiddenBtn;
S.rect = null;
const lost = exp.__resolveAnchorRect("sess-1");
ok("按钮 display:none 且无有效缓存坐标时返回 null（不再退回左上角 {24,24}）", lost === null, lost);

// S.el 隐藏但保留着上一次非零点击坐标 → 标记 live:false（由 Panel 缓冲 1 帧后仍失锚再收起）
S.rect = { left: 500, top: 700, right: 526, bottom: 726, width: 26, height: 26 };
const cachedOnly = exp.__resolveAnchorRect("sess-1");
ok("按钮瞬时隐藏但有有效 S.rect 时返回 live:false 而非全零", cachedOnly && cachedOnly.live === false && cachedOnly.rect.left === 500, cachedOnly);

// 第十一轮审计 P3-5：目标会话 sess-1 消失、DOM 只剩另一会话 sess-2 的按钮时，绝不把 sess-1 浮层锚定到 sess-2 按钮
domButtons = [liveBtn2];
S.el = deadBtn;
S.rect = null;
S.panelSid = "sess-1";
const noSteal = exp.__resolveAnchorRect("sess-1");
ok("P3-5 单栏切会话后不把旧会话浮层借锚到新会话按钮", noSteal === null, noSteal);

function captureComponents(mod) {
  let Entry = null;
  let Panel = null;
  const slots = {
    inject(name, fn) { fn(); },
    register(spec, Comp) {
      if (spec.id === "plan-mode-ui") Entry = Comp;
      if (spec.id === "plan-mode-ui-panel") Panel = Comp;
      return () => {};
    },
  };
  mod.apply({ slots });
  return { Entry, Panel };
}

// 4. 组件交互演练：通过 slots.register 拿到真实 Entry 与 Panel
const { Entry: EntryComp, Panel: PanelComp } = captureComponents(exp);
ok("成功捕获 Entry 与 Panel 组件", typeof EntryComp === "function" && typeof PanelComp === "function");

// 4a. React 18 卸载顺序（先 ref(null) 再 useEffect cleanup）：卸载锚定 Entry 必须清空 S.el 并自动关闭面板
const entryReact = makeReactMock();
const exp2 = loadedMod.factory(() => entryReact);
const S2 = exp2.__debug;
const { Entry: Entry2 } = captureComponents(exp2);

const rootDom = makeButton("sess-X", { left: 400, top: 700, right: 430, bottom: 726, width: 30, height: 26 }, true);
const btnDom = makeButton("sess-X", { left: 400, top: 700, right: 426, bottom: 726, width: 26, height: 26 }, true);
entryReact.resetRender();
const entryTree = Entry2();
const btnNode = entryTree.children[0];
entryTree.props.ref(rootDom);
btnNode.props.ref(btnDom);
const cleanups = entryReact.runEffects();

// 点击打开面板
btnNode.props.onClick({ stopPropagation() {}, detail: 1, currentTarget: btnDom });
ok("点击按钮后 S.open=true、S.closing=false、S.openSeq 递增且 S.rect 非零",
  S2.open === true && S2.closing === false && S2.openSeq === 1 && S2.rect && S2.rect.left === 400, { open: S2.open, closing: S2.closing, openSeq: S2.openSeq, rect: S2.rect });

// 模拟 120ms 关闭动画中途再次快点按钮：不得残留 closing=true，且应保持打开并递增 openSeq
S2.closing = true;
btnNode.props.onClick({ stopPropagation() {}, detail: 1, currentTarget: btnDom });
ok("120ms 关闭动画中途再次点击 → 立即复位 closing=false、保持 open=true 且 openSeq=2",
  S2.open === true && S2.closing === false && S2.openSeq === 2, { open: S2.open, closing: S2.closing, openSeq: S2.openSeq });

// 同一挂载点变为无会话草稿，不能沿用上次 useState 中的会话 ID。
S2.open = false;
rootDom.closest = () => null;
entryReact.resetRender();
const draftButton = Entry2().children[0];
draftButton.props.onClick({ stopPropagation() {}, detail: 1, currentTarget: btnDom });
ok("原位切换到草稿清除面板会话", S2.open && S2.panelSid === "" && S2.sid === null, S2.panelSid);

// 模拟 React 18 卸载：先调用 ref(null)，再跑 useEffect cleanup
btnNode.props.ref(null);
entryTree.props.ref(null);
for (const c of cleanups) { if (typeof c === "function") c(); }
ok("React 18 卸载锚定 Entry（先 ref(null) 后 cleanup）→ 清空 S.el 且自动收起浮层",
  S2.el === null && S2.open === false && S2.panelSid === "" && S2.rect === null,
  { el: S2.el, open: S2.open, panelSid: S2.panelSid, rect: S2.rect });

// 4b. Panel 渲染内联 position:fixed 与 zIndex，免疫样式丢失导致退回 static (0,0)
const panelReact = makeReactMock();
const exp3 = loadedMod.factory(() => panelReact);
const S3 = exp3.__debug;
const { Panel: Panel3 } = captureComponents(exp3);
S3.open = true;
S3.closing = false;
panelReact.resetRender();
const panelTree = Panel3();
ok("Panel 内联声明 position:'fixed' 与 zIndex，且 data-closing 同步自 S.closing",
  panelTree && panelTree.props.style.position === "fixed" && panelTree.props.style.zIndex === 2147483000 && panelTree.props["data-closing"] === "false",
  panelTree && panelTree.props);

// 4c. Panel layoutEffect 在锚点彻底失锚（全零 + 无活按钮）经 1 帧重试后自动收起，绝不留在左上角
panelTree.props.ref.current = { offsetWidth: 308, offsetHeight: 220, contains: () => false };
S3.el = makeButton("sess-gone", { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }, false);
S3.rect = null;
S3.panelSid = "sess-gone";
domButtons = [];
const beforeTimers = timeouts.length;
const layoutCleanups = panelReact.runLayoutEffects();
// 触发 1 帧重试回调（headless 下走 setTimeout(..., 16)）
for (let i = beforeTimers; i < timeouts.length; i++) {
  if (!timeouts[i].cleared) timeouts[i].fn();
}
ok("Panel 失锚后经 1 帧重试仍找不到活按钮 → 自动收起（S.open=false），绝不漂到左上角",
  S3.open === false && S3.panelSid === "", { open: S3.open, panelSid: S3.panelSid });
for (const c of layoutCleanups) { if (typeof c === "function") c(); }

// 5. 静态契约检查：已删除左上角硬编码兜底，且 useLayoutEffect 监听 panelSid / openSeq
const src = readFileSync(join(HERE, "..", "lib", "client.js"), "utf8");
ok("client.js 已移除硬编码左上角兜底 { left: 24, top: 24, bottom: 60 }", !src.includes("left: 24, top: 24, bottom: 60"));
ok("Panel useLayoutEffect 依赖包含 s.panelSid 与 s.openSeq", src.includes("[s.open, s.panelSid, s.openSeq, s.tier, s.scope, s.phase]"));

// 6. 自适应展开算法与皮肤坐标系归一化回归（适配 dsh-claude-style 等皮肤布局）
{
  // 6a. dsh-claude-style 页面缩放（body zoom = 1.25）下：视口像素换算到本地坐标，不右漂、不压输入框、不裁底
  const zoomed = exp.__computePanelPosition(
    { left: 300, top: 750, right: 326, bottom: 776, width: 26, height: 26 },
    306, 230, 1280, 800,
    { zoom: 1.25, avoidRects: [{ left: 290, top: 690, right: 980, bottom: 740, width: 690, height: 50 }] }
  );
  const visLeft = zoomed.left * 1.25;
  const visTop = zoomed.top * 1.25;
  const visBottom = (zoomed.top + 230) * 1.25;
  ok("dsh-claude-style 1.25x 页面缩放底栏：自动归一坐标并抬至输入区上方，绝不右漂或裁底",
    zoomed && zoomed.side === "top" && zoomed.placement === "top-clear-start"
    && Math.abs(visLeft - (300 - 12 * 1.25)) <= 2
    && visTop >= 8 && visBottom <= 690,
    { zoomed, visLeft, visTop, visBottom });

  // 6b. dsh-claude-style 首页 Hero / 居中输入框布局：上方是输入框+工作区栏，下方空间充足 → 自动向下展开不挡输入区
  const hero = exp.__computePanelPosition(
    { left: 320, top: 408, right: 346, bottom: 434, width: 26, height: 26 },
    306, 230, 1280, 800,
    {
      avoidRects: [
        { left: 300, top: 352, right: 960, bottom: 398, width: 660, height: 46 },
        { left: 300, top: 316, right: 480, bottom: 344, width: 180, height: 28 },
      ],
    }
  );
  ok("dsh-claude-style 首页居中布局（输入区在按钮上方、下方留白充足）→ 自动向下展开不遮挡输入框",
    hero && hero.below === true && hero.side === "bottom" && hero.placement === "bottom-start" && hero.top === 444,
    hero);

  // #142 切换页签、异步加载和展开报告不能改变浮层的展开方向。
  const trigger = { left: 510, top: 525, right: 536, bottom: 551, width: 26, height: 26 };
  const avoidRects = [{ left: 160, top: 432, right: 1390, bottom: 515, width: 1230, height: 83 }];
  const placeReport = (height, prev, vh = 873) => exp.__computePanelPosition(
    trigger, 306, height, 1558, vh, { avoidRects, preferredPlacement: prev?.placement });
  const firstPlan = placeReport(290);
  const loading = placeReport(90, firstPlan);
  const report = placeReport(350, loading);
  const expanded = placeReport(990, report);
  const checklist = placeReport(140, expanded);
  ok("同次打开，从计划到加载、效率和验收始终贴住下边缘，长内容限高，变短恢复",
    [firstPlan, loading, report, expanded, checklist].every(p => p.side === "bottom" && p.top === 561)
    && report.maxHeight === 304 && expanded.maxHeight === 304 && checklist.maxHeight === null, report);
  const reopened = placeReport(350);
  const shorter = placeReport(140, reopened);
  ok("重开可以重新择边，内容变短后保持上方避让输入框", reopened.side === "top" &&
    shorter.placement === reopened.placement && shorter.top + 140 === reopened.top + 350, shorter);
  ok("视口收窄导致原侧没有可用空间时允许重新择边", placeReport(350, report, 590).side !== "bottom");

  // 6c. dsh-claude-style 对话底栏 + 堆叠工作区栏（输入区 52px + 工作区行 32px，<= 140px）→ 抬到两者上方清空输入区
  const convStacked = exp.__computePanelPosition(
    { left: 320, top: 750, right: 346, bottom: 776, width: 26, height: 26 },
    306, 230, 1280, 800,
    {
      avoidRects: [
        { left: 300, top: 698, right: 960, bottom: 742, width: 660, height: 44 },
        { left: 300, top: 664, right: 480, bottom: 690, width: 180, height: 26 },
      ],
    }
  );
  ok("对话底栏存在紧凑输入框与工作区栏时，自动清空输入区并保持贴合不裁切",
    convStacked && convStacked.side === "top" && convStacked.placement === "top-clear-start"
    && (convStacked.top + 230) <= 664 - 10 + 1,
    convStacked);

  // 6d. 超长多行草稿（输入框高度 220px > 140px 上限）→ 不把面板顶得远离按钮（保持 top=510 贴合按钮）；
  //     左侧留白充足时自动切换 top-end 显著减少对草稿的遮挡；靠左边缘时平滑回退 top-start
  const tallDraftSideRoom = exp.__computePanelPosition(
    { left: 320, top: 750, right: 346, bottom: 776, width: 26, height: 26 },
    306, 230, 1280, 800,
    { avoidRects: [{ left: 300, top: 520, right: 960, bottom: 740, width: 660, height: 220 }] }
  );
  ok("超长多行草稿（>140px）左侧有留白时保持贴合按钮（top=510）并切 top-end 减少草稿遮挡",
    tallDraftSideRoom && tallDraftSideRoom.side === "top" && tallDraftSideRoom.top === 510
    && tallDraftSideRoom.placement === "top-end", tallDraftSideRoom);

  const tallDraftLeftEdge = exp.__computePanelPosition(
    { left: 40, top: 750, right: 66, bottom: 776, width: 26, height: 26 },
    306, 230, 1280, 800,
    { avoidRects: [{ left: 20, top: 520, right: 680, bottom: 740, width: 660, height: 220 }] }
  );
  ok("超长多行草稿（>140px）且按钮靠左边缘时保持贴合按钮并回退 top-start",
    tallDraftLeftEdge && tallDraftLeftEdge.placement === "top-start" && tallDraftLeftEdge.top === 510, tallDraftLeftEdge);

  // 6e. 分屏右缘按钮 → 自动右对齐（top-end + transformOrigin: bottom right）
  const rightEdge = exp.__computePanelPosition(
    { left: 1210, top: 720, right: 1236, bottom: 746, width: 26, height: 26 },
    306, 220, 1280, 800
  );
  ok("右缘按钮自动切换右对齐（top-end）且不出视口右侧",
    rightEdge && rightEdge.placement === "top-end" && rightEdge.transformOrigin === "bottom right"
    && rightEdge.left + 306 <= 1280 - 8,
    rightEdge);

  // 6f. 矮视口（上下都放不下完整高度 230px，但右侧宽敞）→ 自动切换右侧展开，完整显示且不盖按钮
  const shortWin = exp.__computePanelPosition(
    { left: 80, top: 180, right: 106, bottom: 206, width: 26, height: 26 },
    306, 230, 1280, 360
  );
  ok("上下空间均不足时自动切换右侧展开（完整高度、零遮挡、零裁切）",
    shortWin && shortWin.side === "right" && shortWin.maxHeight === null
    && shortWin.left >= 116 && shortWin.top >= 8 && shortWin.top + 230 <= 352,
    shortWin);

  // 6g. 矮视口且按钮在最右侧 → 自动切换左侧展开
  const shortWinRight = exp.__computePanelPosition(
    { left: 1200, top: 180, right: 1226, bottom: 206, width: 26, height: 26 },
    306, 230, 1280, 360
  );
  ok("矮视口且按钮靠右时自动切换左侧展开（完整高度、零遮挡）",
    shortWinRight && shortWinRight.side === "left" && shortWinRight.maxHeight === null
    && shortWinRight.left + 306 <= 1190,
    shortWinRight);

  // 6h. 极端窄矮窗口（四向都放不下完整 250px）→ 在空白侧输出可滚动 maxHeight，绝不压盖按钮或裁出视口
  const tinyWin = exp.__computePanelPosition(
    { left: 20, top: 230, right: 46, bottom: 256, width: 26, height: 26 },
    306, 250, 340, 280
  );
  ok("极端窄矮视口输出可滚动 maxHeight，保持在按钮上方不压盖触发器",
    tinyWin && tinyWin.side === "top" && typeof tinyWin.maxHeight === "number"
    && tinyWin.maxHeight >= 120 && tinyWin.maxHeight <= 212
    && tinyWin.top + tinyWin.maxHeight <= 230 - 10 + 1,
    tinyWin);

  // 6i. 非视口 fixed 包含块（祖先 transform 偏移 originX/originY）→ 自动抵消包含块原点偏移
  const cbShift = exp.__computePanelPosition(
    { left: 420, top: 720, right: 446, bottom: 746, width: 26, height: 26 },
    306, 220, 1280, 800,
    { zoom: 1, originX: 260, originY: 48 }
  );
  ok("祖先 transform 包含块偏移 (260, 48) 时自动换算本地坐标",
    cbShift && cbShift.left === 408 - 260 && cbShift.top === 490 - 48, cbShift);

  // 6j. readPanelFrame：优先读 currentCSSZoom（即便为 1 也不被 data-dsh-claude-page-zoom 覆盖），
  //     锁定最近包含块（原点 (0,0) 不被祖父覆写），content-box 计算 extraW/extraH，top-layer 免疫祖先 transform
  const origGetCS = globalThis.window.getComputedStyle;
  const origBody = globalThis.document.body;
  try {
    globalThis.document.body = { getAttribute: (k) => (k === "data-dsh-claude-page-zoom" ? "1.25" : null) };
    const grandTransform = {
      parentElement: null,
      getBoundingClientRect: () => ({ left: 240, top: 40, right: 1280, bottom: 800, width: 1040, height: 760 }),
    };
    const nearZeroTransform = {
      parentElement: grandTransform,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 }),
    };
    const fakePanelNormal = { parentElement: grandTransform, matches: () => false };
    const fakePanelNearZero = { parentElement: nearZeroTransform, matches: () => false };
    const fakePanelCounterZoomed = { parentElement: grandTransform, currentCSSZoom: 1, matches: (sel) => sel === ":popover-open" };
    const fakePanelTop = { parentElement: grandTransform, currentCSSZoom: 1.25, matches: (sel) => sel === ":popover-open" };
    globalThis.window.getComputedStyle = (el) => {
      if (el === grandTransform) return { zoom: "1.2", transform: "translateX(240px)" };
      if (el === nearZeroTransform) return { zoom: "1", transform: "translateZ(0)" };
      if (el === fakePanelNormal) return {
        zoom: "1", transform: "none", boxSizing: "content-box",
        paddingLeft: "15px", paddingRight: "15px", borderLeftWidth: "1px", borderRightWidth: "1px",
        paddingTop: "15px", paddingBottom: "12px", borderTopWidth: "1px", borderBottomWidth: "1px",
      };
      return { zoom: "1", transform: "none", boxSizing: "border-box" };
    };
    const f1 = exp.__readPanelFrame(fakePanelNormal);
    ok("readPanelFrame 识别祖先 zoom=1.2、transform 原点 (240, 40) 与 content-box 盒边距 (32, 29)",
      Math.abs(f1.zoom - 1.2) < 1e-6 && f1.originX === 240 && f1.originY === 40 && f1.topLayer === false
      && f1.extraW === 32 && f1.extraH === 29, f1);
    const fNear = exp.__readPanelFrame(fakePanelNearZero);
    ok("readPanelFrame 锁定最近 transform 包含块（即使原点为 0,0 也不被祖父 240,40 覆盖）",
      fNear.originX === 0 && fNear.originY === 0, fNear);
    const fCounter = exp.__readPanelFrame(fakePanelCounterZoomed);
    ok("readPanelFrame 尊重 currentCSSZoom===1（被反向缩放时不被 body data-dsh-claude-page-zoom=1.25 覆写）",
      fCounter.zoom === 1 && fCounter.topLayer === true, fCounter);
    const f2 = exp.__readPanelFrame(fakePanelTop);
    ok("readPanelFrame 优先采用 currentCSSZoom 且 top-layer (:popover-open) 免疫祖先 transform",
      Math.abs(f2.zoom - 1.25) < 1e-6 && f2.originX === 0 && f2.originY === 0 && f2.topLayer === true, f2);
  } finally {
    globalThis.window.getComputedStyle = origGetCS;
    globalThis.document.body = origBody;
  }

  // 6k. readAvoidRects：支持 composer-hero 内的 hero-workspace-row、输入区与卡片上方边框切片，并过滤同行元素
  const fakeInput = { isConnected: true, getBoundingClientRect: () => ({ left: 300, top: 690, right: 960, bottom: 738, width: 660, height: 48 }) };
  const fakeSameRow = { isConnected: true, getBoundingClientRect: () => ({ left: 360, top: 750, right: 440, bottom: 776, width: 80, height: 26 }) };
  const fakeWsRow = { isConnected: true, getBoundingClientRect: () => ({ left: 300, top: 656, right: 480, bottom: 682, width: 180, height: 26 }) };
  const fakeCard = {
    isConnected: true,
    getBoundingClientRect: () => ({ left: 296, top: 682, right: 964, bottom: 780, width: 668, height: 98 }),
    querySelectorAll: () => [fakeInput, fakeSameRow],
  };
  const fakeHero = { querySelectorAll: () => [fakeWsRow] };
  const fakeInnerStack = { querySelectorAll: () => [] };
  const fakeAnchor = {
    isConnected: true,
    // 模拟真实 DOM：composer-stack 嵌套在 composer-hero 内，合并选择器 closest('hero, stack') 会先命中内层 stack
    closest: (sel) => {
      if (sel.includes("composer-card")) return fakeCard;
      if (sel.includes("composer-stack")) return fakeInnerStack;
      if (sel.includes("composer-hero")) return fakeHero;
      return null;
    },
  };
  const avoids = exp.__readAvoidRects(fakeAnchor, { left: 320, top: 750, right: 346, bottom: 776, width: 26, height: 26 });
  ok("readAvoidRects 优先查外层 composer-hero（不被内层 composer-stack 截断），提取工作区行/输入区/卡片切片",
    avoids.length === 3 && avoids[0].top === 690 && avoids[1].top === 656 && avoids[2].top === 682, avoids);

  // 6l. Panel 支持原生 Popover API 时渐进提升到 top layer（popover="manual" + showPopover / hidePopover）
  const popReact = makeReactMock();
  const expPop = loadedMod.factory(() => popReact);
  const SPop = expPop.__debug;
  const { Panel: PanelPop } = captureComponents(expPop);
  SPop.open = true;
  SPop.closing = false;
  SPop.el = makeButton("sess-pop", { left: 420, top: 720, right: 446, bottom: 746, width: 26, height: 26 }, true);
  SPop.panelSid = "sess-pop";
  domButtons = [SPop.el];
  popReact.resetRender();
  const popTree = PanelPop();
  let popOpen = false;
  let popAttr = null;
  let showCalls = 0;
  let hideCalls = 0;
  popTree.props.ref.current = {
    isConnected: true,
    offsetWidth: 306,
    offsetHeight: 220,
    contains: () => false,
    getAttribute: (k) => (k === "popover" ? popAttr : null),
    setAttribute: (k, v) => { if (k === "popover") popAttr = v; },
    matches: (sel) => sel === ":popover-open" && popOpen,
    showPopover: () => { showCalls += 1; popOpen = true; },
    hidePopover: () => { hideCalls += 1; popOpen = false; },
  };
  const popCleanups = popReact.runLayoutEffects();
  ok("支持 Popover API 时自动设 popover='manual' 并调用 showPopover() 进入 top layer",
    popAttr === "manual" && showCalls === 1 && popOpen === true, { popAttr, showCalls, popOpen });
  for (const c of popCleanups) { if (typeof c === "function") c(); }
  ok("Panel 关闭/卸载时调用 hidePopover() 退出 top layer",
    hideCalls === 1 && popOpen === false, { hideCalls, popOpen });
  expPop.dispose();
}

exp.dispose();
exp2.dispose();
exp3.dispose();

// 每个组件各自维护 hooks，真实挂载入口仍由 slots.register 提供。
{
  const panel = makeReactMock(), pages = makeReactMock(), report = makeReactMock();
  const hooks = { ...panel };
  const mod = loadedMod.factory(() => hooks);
  const { Panel } = captureComponents(mod);
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => new Promise(resolve => requests.push({ url, opts, resolve }));
  function render(mock, component) {
    Object.assign(hooks, mock);
    mock.resetRender();
    return component.type({ ...component.props, children: component.children });
  }
  Object.assign(mod.__debug, { open: true, panelSid: "first", openSeq: 1 });
  const first = render(panel, { type: Panel }).children[0];
  const initial = render(pages, first);
  const buttons = initial.children[0].children[0];
  ok("默认停留在计划页，不加载报告", buttons[0].props["aria-pressed"] && requests.length === 0);
  buttons[1].props.onClick();
  const metrics = render(pages, first).children[1];
  const loading = render(report, metrics);
  const [cancel] = report.runEffects();
  ok("打开效率页才请求显式会话", loading.props["aria-busy"] && requests[0].url === "/api/plan-mode/insights?session=first");
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const snapshot = {
    ok: true, session: "first", usage: { reported: 1, total: 128640, input: 21000, output: 8640, cacheRate: 0.825 },
    stats: {
      calls: 2, timed: 2, toolMs: 1250, ptcRuns: 2, ptcActions: 3, repeatReads: 0, postCompactionReads: 0,
      steps: 4, retries: 1, failures: 0, ptcFailures: 1, repeatedFailures: 0,
      compactions: 1, compactionErrors: 0, prunes: 2, rereads: 1,
    },
    runtime: { plan: { tier: "off" }, tools: {}, ptcMode: "per-call" },
    acceptance: { source: "plan", rows: [{ status: "verified", label: "命令", tool: "bash", seq: 6, exitCode: 0 }] },
  };
  requests[0].resolve({ ok: true, json: async () => snapshot });
  await tick();
  const getMetrics = () => render(report, metrics).children[1].children[1];
  const getGroups = () => getMetrics().children.find(node => node?.props?.className === "pmo-groups").children;
  const view = JSON.stringify(getMetrics());
  const summary = JSON.stringify(getMetrics().children.filter(node => node?.props?.className !== "pmo-groups"));
  ok("首屏保留用量、命中率、输入输出、工具次数和耗时，隐藏明细",
    ["128,640", "82.5%", "21,000 / 8,640", "2 次 / 1.25 s"].every(s => summary.includes(s)) && !summary.includes("模型步骤"));
  const groups = getGroups();
  ok("三组默认折叠，原生摘要支持键盘展开", groups.length === 3 &&
    groups.every(node => node.type === "details" && !node.props.open && node.children[0].type === "summary"));
  const hints = JSON.stringify(groups.map(node => node.children[0]));
  ok("收起时显示失败、疑似重读与 PTC 模式", ["子调用失败 1 次", "疑似重读 1 次", "per-call"].every(s => hints.includes(s)));
  groups[0].props.onToggle({ currentTarget: { open: true } });
  ok("只展开选中组且不另发请求", getGroups().map(g => g.props.open).join() === "true,false,false" && requests.length === 1);
  ok("效率页显示每次程序平均调用次数与模式", view.includes("3 次 / 1.5") && view.includes("per-call"));
  ok("旧宿主的 run_code 由执行器提供，可根据已发生的调用显示", view.includes("本会话已调用"));
  buttons[2].props.onClick();
  const checks = render(pages, first).children[1];
  const approval = render(report, checks);
  ok("验收复用快照并展示退出码", checks.type === metrics.type && JSON.stringify(approval).includes("bash #6 · exit 0"));
  ok("验收页返回后保持展开状态", getGroups()[0].props.open);
  const refreshButton = render(report, metrics).children[0].children[1];
  refreshButton.props.onClick();
  cancel();
  render(report, metrics);
  const [afterRefresh] = report.runEffects();
  requests[1].resolve({ ok: true, json: async () => ({
    ...snapshot, partial: true, events: 20000, usage: { reported: 0, cacheRate: null, missing: 1 },
    stats: { ...snapshot.stats, redeclarations: 2, failures: 2, compactionErrors: 1 },
    runtime: { ...snapshot.runtime, ptcMode: "persistent-in-memory" },
  }) });
  await tick();
  const refreshed = JSON.stringify(getMetrics());
  const updatedHints = JSON.stringify(getGroups().map(node => node.children[0]));
  ok("刷新后保持展开项并优先提示重声明和压缩失败", getGroups()[0].props.open &&
    ["重声明 2 次", "压缩失败 1 次", "常驻 REPL"].every(s => updatedHints.includes(s)));
  ok("缺少用量和统计窗口截断时，提示仍在首屏", refreshed.includes("未报告完整用量") &&
    refreshed.includes("—") && !refreshed.includes("82.5%") && JSON.stringify(render(report, metrics)).includes("20000 条事件"));
  approval.children[0].children[1].props.onClick();
  afterRefresh();
  render(report, checks);
  const [stop] = report.runEffects();
  requests[2].resolve({ ok: true, json: async () => ({ ...snapshot, session: "other" }) });
  await tick();
  ok("刷新时拒绝错会话回包", JSON.stringify(render(report, checks)).includes("暂时无法读取会话"));
  stop();
  mod.__debug.panelSid = "second";
  const second = render(panel, { type: Panel }).children[0];
  ok("切换分屏销毁旧快照和请求", first.props.key !== second.props.key && requests[2].opts.signal.aborted);
  mod.dispose();
  globalThis.fetch = originalFetch;
}

if (failed > 0) {
  console.error("panel-anchor: " + failed + " failed");
  process.exit(1);
}
console.log("panel-anchor: all passed");
