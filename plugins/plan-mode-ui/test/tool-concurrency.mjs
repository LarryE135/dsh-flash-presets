// tool-concurrency：在已注册的定义对象上补 isConcurrencySafe（调度器只认 === true）
import assert from "node:assert/strict";

const { markConcurrencySafe, unmarkConcurrencySafe, installToolConcurrency, __internals } = await import("../lib/tool-concurrency.js");

let passed = 0;
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log("  ok   " + name); }
  catch (error) { failed++; console.log("  FAIL " + name + " :: " + (error && error.message)); }
};
const makeTools = (globalDefs, scoped = {}) => ({
  get(name, scope) {
    if (scope === undefined) return globalDefs[name];
    return scoped[scope.id]?.[name];
  }
});
const quiet = async (fn) => {
  const origInfo = console.info;
  const origError = console.error;
  const logs = [];
  console.info = (line) => logs.push(String(line));
  console.error = (line) => logs.push(String(line));
  try { await fn(logs); } finally { console.info = origInfo; console.error = origError; }
};

await check("标记 glob/grep：分类函数返回 true", () => {
  const defs = { glob: { name: "glob" }, grep: { name: "grep" } };
  const r = markConcurrencySafe(makeTools(defs), ["glob", "grep"]);
  assert.deepEqual(r.marked, ["glob", "grep"]);
  assert.equal(defs.glob.isConcurrencySafe({ pattern: "*" }), true);
});

await check("幂等：第二次是 kept", () => {
  const defs = { glob: { name: "glob", isConcurrencySafe: () => true } };
  const r = markConcurrencySafe(makeTools(defs), ["glob"]);
  assert.deepEqual(r.marked, []);
  assert.deepEqual(r.kept, ["glob"]);
});

await check("上游已声明的不覆盖（函数身份不变）", () => {
  const upstream = () => false;
  const defs = { grep: { name: "grep", isConcurrencySafe: upstream } };
  markConcurrencySafe(makeTools(defs), ["grep"]);
  assert.equal(defs.grep.isConcurrencySafe, upstream);
});

await check("按 agent 作用域标记（预设组合是每 agent 一份）", () => {
  const agentA = { id: "a" };
  const scoped = { a: { glob: { name: "glob" } } };
  const r = markConcurrencySafe(makeTools({}, scoped), ["glob"], agentA);
  assert.deepEqual(r.marked, ["glob"]);
  assert.equal(scoped.a.glob.isConcurrencySafe({ pattern: "*" }), true);
});

await check("未注册进 missing；服务缺失/冻结对象进 failed", () => {
  assert.deepEqual(markConcurrencySafe(makeTools({}), ["glob"]).missing, ["glob"]);
  assert.equal(markConcurrencySafe(undefined, ["glob"]).failed.length, 1);
  const frozen = { glob: Object.freeze({ name: "glob" }) };
  assert.equal(markConcurrencySafe(makeTools(frozen), ["glob"]).failed.length, 1);
});

await check("unmark 撤掉标记", () => {
  const defs = { glob: { name: "glob" } };
  markConcurrencySafe(makeTools(defs), ["glob"]);
  unmarkConcurrencySafe(makeTools(defs), ["glob"]);
  assert.equal(defs.glob.isConcurrencySafe, undefined);
});

await check("parseTargets：数组 / 逗号串 / 默认", () => {
  assert.deepEqual(__internals.parseTargets(["a", "b"]), ["a", "b"]);
  assert.deepEqual(__internals.parseTargets("glob, grep"), ["glob", "grep"]);
  assert.deepEqual(__internals.parseTargets(undefined), ["glob", "grep"]);
});

await check("install：全局 + 会话作用域都标记，并打出调度器判据", async () => {
  const globalDefs = { glob: { name: "glob" }, grep: { name: "grep" } };
  const agent = { id: "s1" };
  const scoped = { s1: { glob: { name: "glob" }, grep: { name: "grep" } } };
  await quiet(async (logs) => {
    let disposer = null;
    const ctx = {
      inject(names, fn) { assert.deepEqual(names, ["tools", "agents"]); fn({ tools: makeTools(globalDefs, scoped), agents: { list: () => [agent] } }); },
      effect(factory) { disposer = factory(); }
    };
    const r = installToolConcurrency(ctx, {});
    assert.equal(r.installed, true);
    assert.equal(globalDefs.glob.isConcurrencySafe({ pattern: "*" }), true);
    assert.equal(scoped.s1.glob.isConcurrencySafe({ pattern: "*" }), true, "会话作用域应被标记");
    // 0.2.7 起自检合并成一行：`v<版本> 生效｜targets=…｜sweep=…｜witness=…｜scopes=N`（见 d867535）
    assert.ok(logs.some((l) => l.includes("生效") && l.includes("targets=glob,grep")), "应打印生效行：" + logs.join(" | "));
    assert.ok(logs.some((l) => l.includes("witness=") && l.includes("glob=true")), "应打印判据：" + logs.join(" | "));
    disposer();
    assert.equal(globalDefs.glob.isConcurrencySafe, undefined, "卸载应撤销全局标记");
    assert.equal(scoped.s1.glob.isConcurrencySafe, undefined, "卸载应撤销会话标记");
  });
});

await check("install：DSH_FLASH_PRESETS_CONCURRENCY=0 不动作", async () => {
  process.env.DSH_FLASH_PRESETS_CONCURRENCY = "0";
  try {
    await quiet(async (logs) => {
      const r = installToolConcurrency({ inject() {}, effect() {} }, {});
      assert.equal(r.installed, false);
      assert.ok(logs.some((l) => l.includes("未启用")));
    });
  } finally { delete process.env.DSH_FLASH_PRESETS_CONCURRENCY; }
});

await check("install：工具/会话晚到 → 定时扫描补上", async () => {
  const globalDefs = {};
  const agent = { id: "late" };
  const scoped = {};
  await quiet(async () => {
    let disposer = null;
    const ctx = {
      inject(names, fn) { fn({ tools: makeTools(globalDefs, scoped), agents: { list: () => [agent] } }); },
      effect(factory) { disposer = factory(); }
    };
    installToolConcurrency(ctx, { sweepMs: 600 });
    globalDefs.glob = { name: "glob" };
    scoped.late = { grep: { name: "grep" } };
    await new Promise((resolve) => setTimeout(resolve, 1400));
    assert.equal(typeof globalDefs.glob.isConcurrencySafe, "function", "晚到的全局工具应被补上");
    assert.equal(typeof scoped.late.grep.isConcurrencySafe, "function", "晚到的会话工具应被补上");
    if (disposer) disposer();
  });
});

await check("executable 钩子：决策点即时标记（不依赖扫描）", async () => {
  const defs = { grep: { name: "grep" }, read: { name: "read" } };
  const tools = {
    get(name, scope) { return scope === undefined ? defs[name] : undefined; },
    executable(name) { return defs[name]; }
  };
  await quiet(async () => {
    let disposer = null;
    const ctx = { inject(names, fn) { fn({ tools, agents: { list: () => [] } }); }, effect(factory) { disposer = factory(); } };
    installToolConcurrency(ctx, { sweepMs: 600000 });
    const def = tools.executable("grep");
    assert.equal(typeof def.isConcurrencySafe, "function", "决策点取定义时就该带上标记");
    assert.equal(def.isConcurrencySafe({ pattern: "*" }), true);
    assert.equal(tools.executable("read").isConcurrencySafe, undefined, "非目标工具不受影响");
    disposer();
    assert.equal(defs.grep.isConcurrencySafe, undefined, "卸载应撤掉勾子上打的标记");
  });
});

await check("日志随作用域增长：每个新会话各一条，不刷屏", async () => {
  const globalDefs = { glob: { name: "glob" } };
  const agentA = { id: "a" };
  const agentB = { id: "b" };
  const scoped = { a: { glob: { name: "glob" } }, b: { glob: { name: "glob" } } };
  const list = [agentA];
  await quiet(async (logs) => {
    let disposer = null;
    const ctx = {
      inject(names, fn) { fn({ tools: makeTools(globalDefs, scoped), agents: { list: () => list } }); },
      effect(factory) { disposer = factory(); }
    };
    installToolConcurrency(ctx, { sweepMs: 300 });
    // 首次扫描要等 WARMUP_MS=1200；sweepMs<1000 会回落到默认 500，所以这里等足 1.6 s。
    await new Promise((resolve) => setTimeout(resolve, 1600));
    const first = logs.filter((l) => l.includes("生效") && l.includes("scopes="));
    assert.equal(first.length, 1, "首次只应打一行自检：" + logs.join(" | "));
    assert.ok(first[0].includes("scopes=1"), "首次的作用域数应为 1：" + first[0]);
    list.push(agentB);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(scoped.b.glob.isConcurrencySafe({ pattern: "*" }), true, "新会话的作用域应被标记");
    const lines = logs.filter((l) => l.includes("作用域 +"));
    assert.equal(lines.length, 1, "新增一个会话只应打一条增长日志：" + logs.join(" | "));
    assert.ok(lines[0].includes("作用域 +2"), "应显示 2 个作用域：" + lines[0]);
    assert.ok(logs.length <= 3, "不该刷屏：" + logs.join(" | "));
    if (disposer) disposer();
  });
});

await check("DSH 0.2.2-rc.5 场景：根作用域无工具、会话自带原生并发声明 → active=true, mode=native", async () => {
  const agent = { id: "rc5-s1" };
  const scoped = {
    "rc5-s1": {
      glob: { name: "glob", isConcurrencySafe: () => true },
      grep: { name: "grep", isConcurrencySafe: () => true },
    },
  };
  const statuses = [];
  await quiet(async () => {
    let disposer = null;
    const ctx = {
      inject(names, fn) { fn({ tools: makeTools({}, scoped), agents: { list: () => [agent] } }); },
      effect(factory) { disposer = factory(); }
    };
    installToolConcurrency(ctx, { onStatus: (st) => statuses.push(st) });
    if (disposer) disposer();
  });
  const last = statuses[statuses.length - 1];
  assert.ok(last && last.active === true && last.mode === "native" && last.scopes === 1 && last.witness === "glob=true grep=true",
    "应识别为宿主原生并发：" + JSON.stringify(last));
});

await check("启动无会话（根作用域无 glob/grep）→ active=false, mode=standby, reason=awaiting-session", async () => {
  const statuses = [];
  await quiet(async () => {
    let disposer = null;
    const ctx = {
      inject(names, fn) { fn({ tools: makeTools({}), agents: { list: () => [] } }); },
      effect(factory) { disposer = factory(); }
    };
    installToolConcurrency(ctx, { onStatus: (st) => statuses.push(st) });
    if (disposer) disposer();
  });
  const last = statuses[statuses.length - 1];
  assert.ok(last && last.active === false && last.mode === "standby" && last.reason === "awaiting-session",
    "启动阶段应报告 standby / awaiting-session：" + JSON.stringify(last));
});

await check("Audit 8：Cordis Proxy 解包打补丁与 dispose 完整还原 + unmark 不误删宿主原生声明", async () => {
  const nativeFn = () => true;
  const globDef = { name: "glob" };
  const grepDef = { name: "grep", isConcurrencySafe: nativeFn };
  const proto = {
    get(name) { return name === "glob" ? globDef : name === "grep" ? grepDef : undefined; },
    executable(name) { return this.get(name); },
  };
  const realTools = Object.create(proto);
  const origExec = realTools.executable;
  const cordisOriginal = Symbol.for("cordis.original");
  const proxiedTools = new Proxy(realTools, {
    get(t, k, r) {
      if (k === cordisOriginal) return t;
      return Reflect.get(t, k, r);
    },
  });
  let disposer = null;
  await quiet(async () => {
    const ctx = {
      inject(_names, fn) { fn({ tools: proxiedTools, agents: { list: () => [] } }); },
      effect(factory) { disposer = factory(); },
    };
    installToolConcurrency(ctx, { targets: ["glob", "grep"], sweepMs: 60000 });
  });
  assert.ok(Object.prototype.hasOwnProperty.call(realTools, "executable"), "补丁必须落在解包后的真实 tools 上");
  assert.strictEqual(globDef.isConcurrencySafe(), true);
  assert.strictEqual(grepDef.isConcurrencySafe, nativeFn, "宿主原生 isConcurrencySafe 不得被覆盖");
  // 若下游在热重载后替掉了 glob 的 isConcurrencySafe，unmark 不得误删非本模块注入的函数
  const foreignFn = () => false;
  globDef.isConcurrencySafe = foreignFn;
  if (disposer) disposer();
  assert.strictEqual(globDef.isConcurrencySafe, foreignFn, "非本模块 MARK 的 isConcurrencySafe 不得被 dispose 删除");
  assert.strictEqual(grepDef.isConcurrencySafe, nativeFn, "原生 isConcurrencySafe 仍保留");
  assert.strictEqual(Object.prototype.hasOwnProperty.call(realTools, "executable"), false, "原型上的 executable 在 dispose 后删掉自有属性恢复原型继承");
  assert.strictEqual(realTools.executable, origExec, "executable 恢复原引用");
});

console.log("\ntool-concurrency: passed " + passed + ", failed " + failed);
process.exit(failed === 0 ? 0 : 1);
