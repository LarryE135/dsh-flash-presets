
// v0.4.0 特色测试：两阶段同回合推进 / 计划落地与纠偏 / 阶段化提示词 / scope 语义 / 无人工审批
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const tmpRoot = mkdtempSync(join(tmpdir(), "pmo-feat-"));
const tmpHome = join(tmpRoot, "home");
const tmpCwd = join(tmpRoot, "cwd");
process.on("exit", () => { try { rmSync(tmpRoot, { recursive: true, force: true }); } catch {} });
mkdirSync(join(tmpHome, "plan-mode-ui"), { recursive: true });
mkdirSync(tmpCwd, { recursive: true });
writeFileSync(join(tmpHome, "plan-mode-ui", "state.json"), JSON.stringify({
  default: { tier: "full", scope: "always", max: false }, sessions: {}, updatedAt: null
}));
process.env.DSH_HOME = tmpHome;

const mod = await import(new URL("../lib/index.js", import.meta.url).href);
const handlers = new Map();
let stateHandler = null, sectionSpec = null;
const connection = { admit: () => ({ peer: { principal: { kind: "owner" } } }), requestRejection: () => undefined };
mod.default.apply({
  effect(fn) { return fn(); },
  on(ev, cb) { handlers.set(ev, cb); },
  webServer: { register(spec) { if (String(spec.path).endsWith("/state")) stateHandler = spec.handler; return () => {}; } },
  systemPrompt: { section(s) { sectionSpec = s; return {}; }, getSectionOrder() { return 500; } },
  get(n) { return n === "connection" ? connection : null; }
});
const emit = (ev, session) => handlers.get("session/event")(session, ev);

const rows = [];
const check = (n, c, e) => rows.push({ n, pass: !!c, e: e === undefined ? "" : String(e).replace(/\s+/g, " ").slice(0, 70) });
function api(method, path, body, headers) {
  let out = "";
  const res = { headersSent: false, setHeader() {}, writeHead() {}, write(s) { out += s; }, end(s) { if (s) out += s; } };
  const ls = {};
  const h = Object.assign({ host: "127.0.0.1:3081", "content-type": "application/json", "sec-fetch-site": "same-origin", "x-plan-mode-client": "1" }, headers || {});
  const req = { method, url: path, headers: h, on(ev, cb) { (ls[ev] || (ls[ev] = [])).push(cb); return req; }, resume() {} };
  if (body !== undefined) setTimeout(() => { for (const cb of ls.data || []) cb(Buffer.from(body)); for (const cb of ls.end || []) cb(); }, 0);
  return Promise.resolve(stateHandler(req, res)).then(() => (out === "" ? null : JSON.parse(out)));
}
const state = (sid) => api("GET", "/api/plan-mode/state?session=" + sid);
const mkSession = (id, extra) => Object.assign({ id: id, cwd: tmpCwd }, extra || {});
const steers = [];
const notices = [];
// 中途 PLAN FIRST 是宏任务投递（宿主 session/event 里不能同步 append），断言前先让出一拍。
const flush = () => new Promise((r) => setTimeout(r, 0));
function mkAgent(session) {
  return { session, steer(msg) {
    notices.push(msg);
    steers.push(msg?.content?.[0]?.text ?? String(msg));
  } };
}
const STOP = handlers.get("agent/turn-stopping");
function planFile(sid) {
  const p = join(tmpCwd, ".plan-mode");
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, "plan.md"), "goal\nsteps\nchecks\n");
  return p;
}
function clearPlan() { rmSync(join(tmpCwd, ".plan-mode"), { recursive: true, force: true }); }

/* ---------- A. 状态 API ---------- */
{
  const s1 = "api-1";
  const st = await state(s1);
  check("A1 GET 返回 tier/scope/max 且无 gate 字段（历史 full 自动迁至 assess）", st && st.tier === "assess" && !("gate" in st), JSON.stringify(st && { tier: st.tier, scope: st.scope }));
  const p1 = await api("POST", "/api/plan-mode/state?session=" + s1, JSON.stringify({ tier: "light", max: true }));
  check("A2 POST 生效（tier=light + max）", p1 && p1.tier === "light" && p1.max === true);
  const bad = await api("POST", "/api/plan-mode/state?session=" + s1, JSON.stringify({ tier: "nope" }));
  check("A3 非法 tier 被拒 400", bad && bad.ok === false, bad && bad.message);
  const noHdr = await api("POST", "/api/plan-mode/state?session=" + s1, JSON.stringify({ tier: "full" }), { "x-plan-mode-client": "" });
  check("A4 缺 x-plan-mode-client 的 POST 被拒 403", noHdr && noHdr.ok === false && /cross-origin/.test(String(noHdr.message)), noHdr && noHdr.message);
  const wrongMethod = await api("PUT", "/api/plan-mode/state", "{}");
  check("A5 错误方法 405", wrongMethod && wrongMethod.ok === false, wrongMethod && wrongMethod.message);
  await api("POST", "/api/plan-mode/state?session=" + s1, JSON.stringify({ tier: "assess", max: false }));
}

/* ---------- B. 两阶段：规划 → 同一回合内推进到执行 ---------- */
{
  const sid = "two-1";
  const session = mkSession(sid);
  const agent = mkAgent(session);
  handlers.get("agent/created")({ agent });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "给面板加导出按钮" }], turn: 1 }, session);
  emit({ type: "turn/start", turn: 1 }, session);
  const st = await state(sid);
  check("B1 回合开始即进入 planning", st && st.phase === "planning", st && st.phase);

  // 规划期先动手、且没有计划文件 → 立刻纠偏（PHASE_PLAN_FIRST）
  clearPlan();
  steers.length = 0;
  emit({ type: "tool/call", name: "write", turn: 1 }, session);
  await flush();
  check("B2 规划期先动手被纠偏（PLAN FIRST）", steers.length === 1 && steers[0].indexOf("PLAN FIRST") === 0, steers[0] && steers[0].slice(0, 24));

  // 计划落地后不再纠偏
  planFile(sid);
  emit({ type: "turn/start", turn: 1 }, session);   // 同回合重复 start 不重置
  emit({ type: "tool/call", name: "edit", turn: 1 }, session);
  await flush();
  check("B3 计划已落地则不再纠偏", steers.length === 1, steers.length);

  // 回合收尾 → 同一回合内投递 PHASE 2，阶段切到 executing
  await STOP({ agent, turn: 1, signal: { aborted: false } });
  check("B4 收尾时注入 PHASE 2", steers.length === 2 && steers[1].indexOf("PHASE 2") === 0, steers[1] && steers[1].slice(0, 20));
  const st2 = await state(sid);
  check("B5 阶段切到 executing", st2 && st2.phase === "executing", st2 && st2.phase);
  await STOP({ agent, turn: 1, signal: { aborted: false } });
  check("B6 同回合只续跑一次（不重复注入）", steers.length === 2, steers.length);
  emit({ type: "turn/end", turn: 1 }, session);
  const st3 = await state(sid);
  check("B7 回合结束后回到 idle", st3 && st3.phase === "idle", st3 && st3.phase);
}

/* ---------- C. 不该硬续的情况 ---------- */
{
  const mk = (sid) => { const s = mkSession(sid); handlers.get("agent/created")({ agent: mkAgent(s) }); return s; };
  // 纯问答：没有工具调用、没有计划文件
  const qa = mk("qa-1");
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "这个插件是干什么的？" }], turn: 1 }, qa);
  emit({ type: "turn/start", turn: 1 }, qa);
  clearPlan();
  steers.length = 0;
  await STOP({ agent: mkAgent(qa), turn: 1, signal: { aborted: false } });
  check("C1 纯问答不硬续执行", steers.length === 0, steers.length);
  emit({ type: "turn/end", turn: 1 }, qa);

  // 模型在提问（末句是问号）
  const ask = mk("ask-1");
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "照这个改" }], turn: 1 }, ask);
  emit({ type: "turn/start", turn: 1 }, ask);
  planFile("ask-1");
  emit({ type: "assistant/message", message: { content: [{ type: "text", text: "按这个计划开始吗？" }] }, turn: 1 }, ask);
  steers.length = 0;
  await STOP({ agent: mkAgent(ask), turn: 1, signal: { aborted: false } });
  check("C2 末句是问号时不续跑", steers.length === 0, steers.length);
  emit({ type: "turn/end", turn: 1 }, ask);

  // 用户取消
  const ab = mk("abort-1");
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "照这个改" }], turn: 1 }, ab);
  emit({ type: "turn/start", turn: 1 }, ab);
  planFile("abort-1");
  emit({ type: "tool/call", name: "read", turn: 1 }, ab);
  await flush();
  steers.length = 0;
  await STOP({ agent: mkAgent(ab), turn: 1, signal: { aborted: true } });
  check("C3 signal.aborted 时不续跑", steers.length === 0, steers.length);
  emit({ type: "turn/end", turn: 1 }, ab);

  // 规划期动了手、但没有计划文件，且没有中途纠偏的机会 → 收尾时先要计划
  const missing = mkSession("miss-1");
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "改一下渲染" }], turn: 1 }, missing);
  emit({ type: "turn/start", turn: 1 }, missing);
  clearPlan();
  emit({ type: "tool/call", name: "write", turn: 1 }, missing);
  await flush();
  steers.length = 0;
  await STOP({ agent: mkAgent(missing), turn: 1, signal: { aborted: false } });
  check("C4 缺计划时先索要计划（PLAN NOT FOUND）", steers.length === 1 && steers[0].indexOf("PLAN NOT FOUND") === 0, steers[0] && steers[0].slice(0, 20));
  emit({ type: "turn/end", turn: 1 }, missing);
}

/* ---------- C2. 计划交付后没有停步 → 收尾不再催（v0.4.1） ---------- */
{
  // 连做了 2 次工具调用：已经在执行，turn-stopping 不该再注入 PHASE 2
  const busy = mkSession("busy-1");
  handlers.get("agent/created")({ agent: mkAgent(busy) });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "重建整个建筑群，规模扩大十倍" }], turn: 1 }, busy);
  emit({ type: "turn/start", turn: 1 }, busy);
  planFile("busy-1");
  emit({ type: "tool/call", name: "run_code", turn: 1 }, busy);
  await flush();
  emit({ type: "tool/call", name: "run_code", turn: 1 }, busy);
  await flush();
  steers.length = 0;
  await STOP({ agent: mkAgent(busy), turn: 1, signal: { aborted: false } });
  const st = await state("busy-1");
  check("C5 计划后仍在干活 → 不再注入 PHASE 2", steers.length === 0, steers.length);
  check("C6 但阶段照常切到 executing", st && st.phase === "executing", st && st.phase);
  emit({ type: "turn/end", turn: 1 }, busy);

  // 计划交付后只调了 1 次工具就停 → 仍然要续跑（别把正常流程也掐掉）
  const light = mkSession("busy-2");
  handlers.get("agent/created")({ agent: mkAgent(light) });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "给面板加个按钮" }], turn: 1 }, light);
  emit({ type: "turn/start", turn: 1 }, light);
  planFile("busy-2");
  emit({ type: "tool/call", name: "read", turn: 1 }, light);
  await flush();
  steers.length = 0;
  await STOP({ agent: mkAgent(light), turn: 1, signal: { aborted: false } });
  check("C7 计划后只做一步 → 仍然注入 PHASE 2", steers.length === 1 && steers[0].indexOf("PHASE 2") === 0, steers.length);
  emit({ type: "turn/end", turn: 1 }, light);
}

/* ---------- #109：非桥接收尾不能把提问、交付或单纯查资料当成执行许可 ---------- */
{
  // DSH 0.2.x 顺序：turn/start → user/message（无 turn）→ 若干步 → 停步钩子。
  const sid = "stop-109";
  const session = mkSession(sid);
  const agent = mkAgent(session);
  handlers.get("agent/created")({ agent });
  const event = (type, data) => emit({ type, data }, session);
  const reply = (turn, ...parts) => event("assistant/message", {
    turn, step: 2, message: { role: "assistant", content: parts.map((text) => ({ type: "text", text })) }
  });
  const stop = (turn) => STOP({ agent, turn, signal: { aborted: false } });
  let turn = 0;
  for (const tier of ["light", "assess"]) {
    await api("POST", "/api/plan-mode/state?session=" + sid, JSON.stringify({ tier, scope: "always", autoApprove: false }));
    const start = (tool = "read") => {
      clearPlan();
      steers.length = 0;
      event("turn/start", { turn: ++turn });
      event("user/message", { source: { kind: "user" }, content: [{ type: "text", text: "检查并修改导出" }] });
      event("tool/call", { turn, step: 1, name: tool });
      event("tool/result", { turn, step: 1 });
    };
    for (const [label, text, plan] of [
      ["裸问句", "要不要删除临时文件？", true],
      ["Markdown 问句", "**「要不要删除临时文件？」**\u200b", true],
      ["等待确认", "请确认后再继续。", true],
      ["等待答复", "先到这里，等待你的回复。", true],
      ["完成汇报", "已完成。", true],
      ["等待授权", "I’ll wait for your approval before proceeding.", true],
      ["交付结论", "**结论：** 导出已修复，测试通过。", true],
      ["交付清单", "- [x] 修复导出\n- [x] 验收通过", true],
      ["无计划的只读答复", "临时目录中有两个文件。", false],
      ["无计划、无可见文本", "", false],
    ]) {
      start();
      if (plan) planFile(sid);
      reply(turn, text.slice(0, 3), text.slice(3));
      reply(turn, "  \u200b"); // 不能冲掉最后一条可见回复
      event("assistant/message", { turn, message: { content: [{ type: "tool-call", name: "read" }] } });
      await stop(turn);
      check(`#109 ${tier} ${label}：不催`, steers.length === 0, steers[0]);
      event("turn/end", { turn });
    }
    start();
    planFile(sid);
    event("todo/write", { todos: [{ status: "completed", content: "导出" }] });
    reply(turn, "可以在输出目录查看。");
    await stop(turn);
    check(`#109 ${tier} 本轮待办已全部完成：不催`, steers.length === 0, steers[0]);
    event("turn/end", { turn });

    start();
    planFile(sid);
    reply(turn, "是否可行？");
    reply(turn, "计划已完成：\n- [x] 分析需求\n- [ ] 修改导出\n- [ ] 运行测试，确认输出格式。");
    await stop(turn - 1);
    check(`#109 ${tier} 迟到的上轮停步不推进本轮`, steers.length === 0, steers[0]);
    reply(turn - 1, "上轮的问题？");
    await stop(turn);
    await stop(turn);
    check(`#109 ${tier} 上轮问句和已完成待办不影响本轮计划，只续跑一次`,
      steers.length === 1 && steers[0].startsWith("PHASE 2"), steers.join(" | "));
    event("turn/end", { turn });

    start("run_code");
    reply(turn, "执行结果见上文。");
    await stop(turn);
    check(`#109 ${tier} 仅调用 run_code 不是执行许可`, steers.length === 0, steers[0]);
    event("turn/end", { turn });

    start();
    const oldPlan = join(planFile(sid), "plan.md");
    const past = new Date(Date.now() - 60_000);
    utimesSync(oldPlan, past, past);
    await stop(turn);
    check(`#109 ${tier} 旧计划不能触发续跑`, steers.length === 0, steers[0]);
    event("turn/end", { turn });

    delete session.cwd;
    start();
    await stop(turn);
    check(`#109 ${tier} 未知工作目录不续跑`, steers.length === 0, steers[0]);
    event("turn/end", { turn });
    session.cwd = tmpCwd;

    start("write");
    await stop(turn);
    await flush();
    await stop(turn);
    check(`#109 ${tier} 缺计划时只纠偏一次，不升级成执行要求`,
      steers.length === 1 && steers[0].startsWith("PLAN NOT FOUND"), steers.join(" | "));
    event("turn/end", { turn });

    start("write");
    reply(turn, "**是否删除临时文件？**");
    await stop(turn);
    await flush();
    check(`#109 ${tier} 问句后不补发延迟的 PLAN FIRST，也不进入执行`, steers.length === 0, steers.join(" | "));
    event("turn/end", { turn });
  }
  check("#109 计划提醒都标记为插件通知而非真实用户输入", notices.every((msg) =>
    msg.source?.kind === "plan-mode-ui" && msg.source.form === "notice" && msg.source.summary?.length <= 120));
  clearPlan();
}

/* ---------- D. 阶段化提示词 ---------- */
{
  const sid = "prompt-1";
  const session = mkSession(sid);
  const text = () => String(sectionSpec.text({ agent: { session } }) || "");
  await api("POST", "/api/plan-mode/state?session=" + sid, JSON.stringify({ tier: "full" }));
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "写个导出" }], turn: 1 }, session);
  emit({ type: "turn/start", turn: 1 }, session);
  const planning = text();
  check("D1 planning 段含 PHASE 1", planning.indexOf("PHASE 1") >= 0);
  check("D2 planning 段要求先写 .plan-mode/plan.md", planning.indexOf(".plan-mode/plan.md") >= 0);
  check("D3 planning 段收尾句是“只出计划”", /produce only the plan/i.test(planning));
  check("D4 提示词不含人工审批字样", planning.indexOf("GATE") === -1 && planning.indexOf("plan-approve") === -1);

  handlers.get("session/event")(session, { type: "tool/call", name: "read", turn: 1 });
  planFile(sid);
  await STOP({ agent: mkAgent(session), turn: 1, signal: { aborted: false } });
  const executing = text();
  check("D5 executing 段含 PHASE 2", executing.indexOf("PHASE 2") >= 0);
  check("D6 executing 段要求回报实测值", /report the measured numbers/i.test(executing));
  emit({ type: "turn/end", turn: 1 }, session);

  // tier=off → 不注入
  const offSid = "prompt-off";
  const offSession = mkSession(offSid);
  await api("POST", "/api/plan-mode/state?session=" + offSid, JSON.stringify({ tier: "off" }));
  check("D7 tier=off 不注入任何协议", String(sectionSpec.text({ agent: { session: offSession } }) || "") === "");
  await api("POST", "/api/plan-mode/state?session=" + offSid, JSON.stringify({ tier: "off", max: true }));
  const maxText = String(sectionSpec.text({ agent: { session: offSession } }) || "");
  check("D8 关档 + Max 仍注入 MAX 行", maxText.indexOf("MAX MODE") >= 0, maxText.slice(0, 24));

  // 子代理不注入
  const subSession = mkSession("sub-1", { delegationDepth: 1 });
  check("D9 子代理会话不注入", String(sectionSpec.text({ agent: { session: subSession } }) || "") === "");
  await api("POST", "/api/plan-mode/state?session=prompt-off", JSON.stringify({ max: false }));
}

/* ---------- E. scope 语义 ---------- */
{
  const run = async (sid, scope, turn, msg) => {
    await api("POST", "/api/plan-mode/state?session=" + sid, JSON.stringify({ tier: "full", scope: scope }));
    const s = mkSession(sid);
    emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: msg }], turn: turn }, s);
    emit({ type: "turn/start", turn: turn }, s);
    const st = await state(sid);
    emit({ type: "turn/end", turn }, s);
    return st && st.phase;
  };
  check("E1 scope=always 第 2 回合仍规划", (await run("sc-1", "always", 2, "继续")) === "planning");
  check("E2 scope=first 第 2 回合不规划", (await run("sc-2", "first", 2, "继续")) !== "planning");
  check("E3 scope=auto 第 2 回合短指令不规划", (await run("sc-3", "auto", 2, "继续")) !== "planning");
  check("E4 scope=auto 第 2 回合改方案措辞会重规划", (await run("sc-4", "auto", 2, "这个不行，重构一下")) === "planning");
  check("E5 scope=auto 第 2 回合长指令会重规划", (await run("sc-5", "auto", 2, "请把导出功能改成支持 CSV 和 Excel 两种格式，并补上对应的验收用例")) === "planning");
  check("E6 scope=auto 第 2 回合“扩大到十倍”这类量级词也重规划", (await run("sc-6", "auto", 2, "提高精度和规模，至少扩大到当前的10倍以上")) === "planning");
  check("E7 scope=auto 第 2 回合闲聊短句仍不重规划", (await run("sc-7", "auto", 2, "谢谢")) !== "planning");
}

/* ---------- F. 计划文件判定 ---------- */
{
  clearPlan();
  const sid = "plan-1";
  const s = mkSession(sid);
  handlers.get("agent/created")({ agent: mkAgent(s) });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "实现导出" }], turn: 1 }, s);
  emit({ type: "turn/start", turn: 1 }, s);
  steers.length = 0;
  emit({ type: "tool/call", name: "write", turn: 1 }, s);
  await flush();
  check("F1 没有计划文件时动手 → 纠偏", steers.length === 1);
  emit({ type: "tool/call", name: "edit", turn: 1 }, s);
  await flush();
  check("F1b 纠偏只发一次（不刷屏）", steers.length === 1, steers.length);
  // 根目录 P0-EXEC.yml 不算计划（防项目自带同名文件放空）
  writeFileSync(join(tmpCwd, "P0-EXEC.yml"), "version: 1\n");
  steers.length = 0;
  const s2 = mkSession("plan-2");
  handlers.get("agent/created")({ agent: mkAgent(s2) });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "实现导出" }], turn: 1 }, s2);
  emit({ type: "turn/start", turn: 1 }, s2);
  emit({ type: "tool/call", name: "write", turn: 1 }, s2);
  await flush();
  check("F2 根目录 P0-EXEC.yml 不算计划 → 仍纠偏", steers.length === 1);
  emit({ type: "turn/end", turn: 1 }, s);
  emit({ type: "turn/end", turn: 1 }, s2);
  // .plan-mode/ 下任意 md/yml 算计划
  clearPlan();
  mkdirSync(join(tmpCwd, ".plan-mode"), { recursive: true });
  steers.length = 0;
  const s3 = mkSession("plan-3");
  handlers.get("agent/created")({ agent: mkAgent(s3) });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "实现导出" }], turn: 1 }, s3);
  emit({ type: "turn/start", turn: 1 }, s3);
  writeFileSync(join(tmpCwd, ".plan-mode", "EVIDENCE.md"), "facts\n");
  emit({ type: "tool/call", name: "write", turn: 1 }, s3);
  await flush();
  check("F3 .plan-mode/EVIDENCE.md 也算计划 → 不纠偏", steers.length === 0, steers.length);
  rmSync(join(tmpCwd, "P0-EXEC.yml"), { force: true });
  clearPlan();
}

/* ---------- F4. PTC 模式下嵌套调用同样算「动手」 ---------- */
{
  clearPlan();
  const sid = "ptc-1";
  const s = mkSession(sid);
  const agent = mkAgent(s);
  handlers.get("agent/created")({ agent });
  emit({ type: "user/message", source: { kind: "user" }, content: [{ type: "text", text: "实现导出" }], turn: 1 }, s);
  emit({ type: "turn/start", turn: 1 }, s);
  steers.length = 0;
  // 宿主在 ptc 模式下发的是这两个事件，嵌套调用根本没有 tool/call
  emit({ type: "tool/ptc-dispatch-start", name: "write", turn: 1 }, s);
  emit({ type: "tool/ptc-dispatch", name: "write", turn: 1 }, s);
  await flush();
  check("F4 PTC 嵌套调用也算动手 → 纠偏", steers.length === 1 && steers[0].indexOf("PLAN FIRST") === 0, steers[0] && steers[0].slice(0, 20));
  emit({ type: "tool/ptc-dispatch-start", name: "edit", turn: 1 }, s);
  emit({ type: "tool/ptc-dispatch", name: "edit", turn: 1 }, s);
  await flush();
  check("F4b PTC 下纠偏只发一次", steers.length === 1, steers.length);
  // 结束事件回减在飞计数：再来一次普通 tool/call + result 不应把会话判成「还在跑」
  emit({ type: "tool/ptc-dispatch-start", name: "read", turn: 1 }, s);
  emit({ type: "tool/ptc-dispatch", name: "read", turn: 1 }, s);
  await flush();
  check("F4c 只读取值不算动手", steers.length === 1, steers.length);
}

/* ---------- G. 无人工审批残留 ---------- */
{
  check("G1 不注册 tools/pre-execute", handlers.has("tools/pre-execute") === false);
  check("G2 不注册 tools/post-execute", handlers.has("tools/post-execute") === false);
  const st = await state("api-1");
  check("G3 状态里没有 gate/gateActive", st && !("gate" in st) && !("gateActive" in st));
}

const pass = rows.filter((r) => r.pass).length;
console.log("特征测试：" + pass + "/" + rows.length);
for (const r of rows) console.log((r.pass ? "PASS " : "FAIL ") + r.n + (r.e ? "  [" + r.e + "]" : ""));
process.exit(pass === rows.length ? 0 : 1);
