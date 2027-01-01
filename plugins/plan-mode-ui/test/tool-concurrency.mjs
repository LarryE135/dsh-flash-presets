// tool-concurrency：在已注册的定义对象上补 isConcurrencySafe（调度器只认 === true）
import assert from "node:assert/strict";

const { markConcurrencySafe, unmarkConcurrencySafe, installToolConcurrency: install, __internals } = await import("../lib/tool-concurrency.js");

const installToolConcurrency = (ctx, options) => install(ctx, { enabled: true, ...options });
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
  const origWarn = console.warn;
  const origError = console.error;
  const logs = [];
  console.info = (line) => logs.push(String(line));
  console.warn = (line) => logs.push(String(line));
  console.error = (line) => logs.push(String(line));
  try { await fn(logs); } finally { console.info = origInfo; console.warn = origWarn; console.error = origError; }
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
  assert.deepEqual(__internals.parseTargets(["glob", "read"]), ["glob", "read"]);
  assert.deepEqual(__internals.parseTargets("glob, grep"), ["glob", "grep"]);
  assert.deepEqual(__internals.parseTargets(undefined), ["glob", "grep"]);
});

await check("自定义与 MCP 工具需要明确的只读声明，扫描与动态定义遵守同一范围", () => quiet(logs => {
  const unknown = ["my_write_tool", "fs_append", "db_exec", "github_merge_pr", "email_send", "custom", "mcp_github_get_file_contents"];
  assert.deepEqual(__internals.parseTargets(unknown), []);
  const defs = Object.fromEntries(unknown.map(name => [name, { name }]));
  const tools = { ...makeTools(defs), executable: name => ({ name }) };
  const child = { tools, agents: { list: () => [] } };
  let dispose;
  const result = installToolConcurrency({ inject(_n, fn) { fn(child); }, effect(fn) { dispose = fn(); } },
    { tools: unknown, readOnlyTools: unknown.slice(0, 5).concat(unknown.at(-1)) });
  try {
    assert.deepEqual(result.targets, [unknown.at(-1)]);
    assert.ok(logs.some(line => line.includes("第三方工具")));
    for (const name of unknown) {
      assert.equal(defs[name].isConcurrencySafe?.(), name === unknown.at(-1) ? true : undefined);
      assert.equal(tools.executable(name).isConcurrencySafe?.(), name === unknown.at(-1) ? true : undefined);
    }
  } finally { dispose?.(); }
  assert.equal(defs[unknown.at(-1)].isConcurrencySafe, undefined);
}));

await check("SHELL-13：显式只读声明不能使推进游标的 job_output 并发，job_list 仍可单独选择", () => quiet(() => {
  const names = ["job_output", "JOB_OUTPUT", "job_list"];
  const optIn = new Set(names);
  assert.deepEqual(__internals.parseTargets(names, optIn), ["job_list"]);
  assert.deepEqual(__internals.parseTargets(["job_list"]), []);
  const defs = Object.fromEntries(names.map(name => [name, { name }]));
  const tools = { ...makeTools(defs), executable: name => ({ name }) };
  const scanned = markConcurrencySafe(tools, names, undefined, undefined, optIn);
  assert.deepEqual(scanned.rejected, names.slice(0, 2));
  assert.deepEqual(scanned.marked, ["job_list"]);
  const unhook = __internals.installExecutableHook(tools, new Set(names), undefined, optIn);
  try {
    for (const name of names) {
      const allowed = name === "job_list" ? true : undefined;
      assert.equal(defs[name].isConcurrencySafe?.(), allowed);
      assert.equal(tools.executable(name).isConcurrencySafe?.(), allowed);
    }
  } finally { unhook(); }
}));

await check("SHELL-14：原生工具接管、惰性定义和混合代理只统计当前可见标记", () => quiet(() => {
  const original = { name: "glob" };
  const native = () => true;
  const root = { glob: original };
  const a = { id: "a" }, b = { id: "b" };
  const scoped = { a: {}, b: {} };
  const tools = { ...makeTools(root, scoped), executable: name => ({ name }) };
  const handlers = {};
  let dispose, status;
  const child = { tools, agents: { list: () => [a, b] }, on(name, fn) { handlers[name] = fn; } };
  installToolConcurrency({ inject(_n, fn) { fn(child); }, effect(fn) { dispose = fn(); } },
    { tools: ["glob"], onStatus(s) { status = s; } });
  const scan = () => handlers["agent/created"]({ agent: a });
  try {
    assert.equal(status.mode, "patched");
    const transient = tools.executable("glob");
    root.glob = { name: "glob", isConcurrencySafe: native };
    scan();
    assert.equal(status.mode, "native");
    assert.equal(original.isConcurrencySafe, undefined);
    assert.equal(transient.isConcurrencySafe, undefined);
    const lazy = tools.executable("glob");
    scoped.a.glob = new Proxy(lazy, {});
    scoped.b.glob = root.glob;
    scan();
    assert.equal(status.scopes, 2);
    assert.equal(status.mode, "patched");
    lazy.isConcurrencySafe = () => false;
    scan();
    assert.equal(status.scopes, 1);
    assert.equal(status.mode, "native");
    delete root.glob;
    delete scoped.b.glob;
    scan();
    assert.equal(status.mode, "inactive");
    assert.equal(lazy.isConcurrencySafe(), false);
  } finally { dispose(); }
  assert.equal(scoped.a.glob.isConcurrencySafe(), false);
}));

await check("L-06：拒绝将已知写/执行类工具标为并发安全（大小写无关，覆盖 parseTargets / markConcurrencySafe / installExecutableHook）", async () => {
  const dangerous = [
    "write", "EDIT", "Multi_Edit", "apply_patch", "patch", "bash", "FL_BASH",
    "pwsh", "PowerShell", "shell", "run_code", "cua_run_code",
    "delete", "remove", "notebook_edit", "working_directory", "exit_plan_mode",
  ];
  // 1. parseTargets 过滤已知危险工具并打印警告日志
  await quiet((logs) => {
    const filtered = __internals.parseTargets(["glob", ...dangerous, "grep"]);
    assert.deepEqual(filtered, ["glob", "grep"]);
    assert.ok(logs.some((l) => l.includes("拒绝") && l.includes("write") && l.includes("FL_BASH") && l.includes("exit_plan_mode")),
      "parseTargets 应输出明确警告：" + logs.join(" | "));
  });

  // 2. markConcurrencySafe 直接调用也拒绝标记并记录警告与 rejected/failed
  await quiet((logs) => {
    const defs = {
      glob: { name: "glob" },
      write: { name: "write" },
      FL_BASH: { name: "FL_BASH" },
      exit_plan_mode: { name: "exit_plan_mode" },
    };
    const r = markConcurrencySafe(makeTools(defs), ["glob", "write", "FL_BASH", "exit_plan_mode"]);
    assert.deepEqual(r.marked, ["glob"]);
    assert.deepEqual(r.rejected, ["write", "FL_BASH", "exit_plan_mode"]);
    assert.equal(defs.glob.isConcurrencySafe({ pattern: "*" }), true);
    assert.equal(defs.write.isConcurrencySafe, undefined);
    assert.equal(defs.FL_BASH.isConcurrencySafe, undefined);
    assert.equal(defs.exit_plan_mode.isConcurrencySafe, undefined);
    assert.ok(logs.some((l) => l.includes("拒绝") && l.includes("write")), "markConcurrencySafe 应输出警告：" + logs.join(" | "));
  });

  // 3. installExecutableHook 直接调用也拒绝标记已知危险工具，且同一工具仅警告一次
  await quiet((logs) => {
    const defs = { bash: { name: "bash" }, glob: { name: "glob" } };
    const tools = {
      get: (n) => defs[n],
      executable: (n) => defs[n],
    };
    const unhook = __internals.installExecutableHook(tools, new Set(["bash", "glob"]));
    try {
      assert.equal(tools.executable("bash").isConcurrencySafe, undefined, "executable 钩子绝不为 bash 打标");
      assert.equal(tools.executable("bash").isConcurrencySafe, undefined);
      assert.equal(tools.executable("glob").isConcurrencySafe({ pattern: "*" }), true);
      const warns = logs.filter((l) => l.includes("executable") && l.includes("bash"));
      assert.equal(warns.length, 1, "同一危险工具在 executable 钩子中只警告一次：" + logs.join(" | "));
    } finally {
      unhook();
    }
  });

  // 4. installToolConcurrency 通过 tools 配置误传写工具时只保留只读工具且绝不标记写工具
  await quiet((logs) => {
    const defs = { glob: { name: "glob" }, edit: { name: "edit" }, run_code: { name: "run_code" } };
    let disposer = null;
    const ctx = {
      inject(_names, fn) { fn({ tools: makeTools(defs), agents: { list: () => [] } }); },
      effect(factory) { disposer = factory(); },
    };
    const res = installToolConcurrency(ctx, { tools: ["glob", "edit", "run_code"], sweepMs: 600000 });
    assert.deepEqual(res.targets, ["glob"]);
    assert.equal(defs.glob.isConcurrencySafe({ pattern: "*" }), true);
    assert.equal(defs.edit.isConcurrencySafe, undefined);
    assert.equal(defs.run_code.isConcurrencySafe, undefined);
    assert.ok(logs.some((l) => l.includes("拒绝") && l.includes("edit") && l.includes("run_code")),
      "installToolConcurrency 应输出警告：" + logs.join(" | "));
    if (disposer) disposer();
  });

  // 5. P2-1 [L-06]: 覆盖真实 DSH 0.4.0-rc.1 全量写/副作用工具与 MCP 前缀（^mcp__?），同时不误伤只读工具
  await quiet((logs) => {
    const dsh04Unsafe = [
      "schedule_create", "schedule_edit", "schedule_delete", "schedule_remove",
      "terminal_open", "terminal_send", "terminal_signal", "terminal_close",
      "document_convert", "document_recalculate", "document_render",
      "team_task_create", "team_task_update", "team_send_message", "team_create", "team_delete",
      "compact", "session_send_message", "send_message", "interrupt_agent",
      "update_goal", "create_goal", "delete_goal",
      "job_kill", "job_stop", "job_cancel",
      "enter_worktree", "exit_worktree", "change_host", "computer_use",
      "timeline_pull", "timeline_reply", "timeline_tasks", "timeline_tree",
      "browser_click", "cua_screenshot",
      "mcp_github_create_or_update_file", "mcp__fs__write_file", "MCP__Slack__Post",
    ];
    const dsh04ReadOnly = [
      "glob", "grep", "read", "list_mcp_resources", "read_mcp_resource",
      "terminal_read", "terminal_list", "schedule_list", "schedule_view",
      "session_search", "team_task_get", "get_goal", "timeline_read",
    ];
    for (const u of dsh04Unsafe) {
      assert.equal(__internals.isUnsafeConcurrencyTool(u), true, "应拒绝 DSH 0.4 写/副作用或 MCP 工具: " + u);
    }
    for (const r of dsh04ReadOnly) {
      assert.equal(__internals.isUnsafeConcurrencyTool(r), false, "不应误伤 DSH 0.4 只读工具: " + r);
    }
    const defs = Object.fromEntries([...dsh04Unsafe, ...dsh04ReadOnly].map((n) => [n, { name: n }]));
    const filtered = __internals.parseTargets([...dsh04ReadOnly, ...dsh04Unsafe]);
    assert.deepEqual(filtered, dsh04ReadOnly);
    const r = markConcurrencySafe(makeTools(defs), dsh04Unsafe);
    assert.deepEqual(r.marked, []);
    assert.deepEqual(r.rejected, dsh04Unsafe);
    for (const u of dsh04Unsafe) {
      assert.equal(defs[u].isConcurrencySafe, undefined, "不应标记危险工具: " + u);
    }
    assert.ok(logs.some((l) => l.includes("schedule_create") && l.includes("mcp__fs__write_file")),
      "应记录 DSH 0.4 工具拒绝日志：" + logs.join(" | "));
  });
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

await check("大量作用域和惰性定义淘汰时撤回自己的标记，保留宿主替换的声明", async () => {
  await quiet(async () => {
    const agents = Array.from({ length: 501 }, (_, id) => ({ id, def: { name: "glob" } }));
    const global = { name: "glob" };
    const tools = {
      get(name, scope) { if (name === "glob") return scope?.def ?? global; },
      executable(name) { return { name }; },
    };
    let dispose;
    const handlers = {};
    const child = { tools, agents: { list: () => agents }, on(name, fn) { handlers[name] = fn; } };
    installToolConcurrency({ inject(_n, fn) { fn(child); }, effect(fn) { dispose = fn(); } }, { tools: ["glob"] });
    const lazy = Array.from({ length: 513 }, () => tools.executable("glob"));
    const native = () => false;
    lazy[1].isConcurrencySafe = native;
    assert.equal(lazy.at(-1).isConcurrencySafe({}), true);
    assert.equal(agents.at(-1).def.isConcurrencySafe({}), true);
    handlers["agent/disposed"]({ agent: agents.at(-1) });
    dispose();
    assert.equal(lazy[1].isConcurrencySafe, native);
    for (const def of [global, ...agents.map(a => a.def), ...lazy.filter(d => d !== lazy[1])]) {
      assert.equal(def.isConcurrencySafe, undefined);
    }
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

// 0.3.0-alpha.1: PTC 根只向 get 暴露 run_code；绑定不是可供插件补标的顶层工具。
const probeStatus = async (tools, agents) => {
  let status, dispose;
  await quiet(async () => {
    const ctx = {
      inject(_, fn) { fn({ tools, agents: { list: () => agents } }); },
      effect(factory) { dispose = factory(); },
    };
    installToolConcurrency(ctx, { onStatus: (next) => { status = next; } });
    dispose();
  });
  return status;
};

await check("PTC-only：只读探测实际 Agent 的绑定，不补标、不过滤原生 false", async () => {
  const agent = { id: "ptc" };
  const glob = { name: "glob", isConcurrencySafe: () => false };
  const grep = { name: "grep" };
  const seen = [];
  const tools = {
    ...makeTools({}, { ptc: { run_code: {} } }),
    selectBaseRoot(scope) {
      return { bindings(...args) { seen.push([scope, ...args]); return [glob, grep]; } };
    },
  };
  const status = await probeStatus(tools, [agent]);
  assert.deepEqual(seen, [[agent, agent]], "每次扫描只查一次绑定，不绑定模型步骤");
  assert.equal(status.mode, "inactive");
  assert.equal(status.scopes, 0);
  assert.equal(status.witness, "glob=false grep=false");
  assert.equal(grep.isConcurrencySafe, undefined);
  assert.equal(glob.isConcurrencySafe(), false);
});

await check("PTC 与普通会话分别计数；工具不可见、根卸载或绑定冲突时不得借用其它会话", async () => {
  const [ptc, standard, empty, unloaded, conflict] = ["ptc", "standard", "empty", "unloaded", "conflict"].map(id => ({ id }));
  const safe = { name: "grep", isConcurrencySafe: () => true };
  const tools = {
    ...makeTools({}, { ptc: { run_code: {} }, standard: { glob: { isConcurrencySafe: () => true } },
      unloaded: { run_code: {} }, conflict: { run_code: {} } }),
    selectRoot(scope) {
      if (scope === unloaded) throw new Error("unloaded");
      return { bindings(viewer) {
        if (viewer === conflict) throw new Error("conflict");
        return [safe];
      } };
    },
  };
  const mixed = await probeStatus(tools, [ptc, standard, empty, unloaded, conflict]);
  assert.equal(mixed.witness, "glob=true grep=true");
  assert.equal(mixed.scopes, 2);
  assert.equal(mixed.mode, "native");
  const missing = await probeStatus(tools, [empty, unloaded, conflict]);
  assert.equal(missing.mode, "standby");
  assert.equal(missing.scopes, 0);
});

// 只在具备新版注册表的宿主矩阵启用；入口或依赖消失必须让该 job 失败。
if (process.env.DSH_TEST_PTC_REGISTRY === "1") {
  await check("混合工具按会话权限切换 SDK 和顶层说明，保留 dsh-zotero 的 PTC 绑定（#138）", async () => {
    const { Context } = await import("@deepseek-ai/cordis");
    const { default: Tools } = await import("@deepseek-ai/dsh-tools");
    const { createScope } = await import("@deepseek-ai/dsh-scope");
    const { mkdtempSync, copyFileSync, rmSync } = await import("node:fs");
    const { fileURLToPath, pathToFileURL } = await import("node:url");
    const { join } = await import("node:path");
    // 组合包在仓库根目录，测试宿主的 peer 安装在本插件下。
    const dir = mkdtempSync(fileURLToPath(new URL("./.hybrid-", import.meta.url)));
    try {
      for (const file of ["hybrid.js", "hybrid-text.js"]) {
        copyFileSync(new URL("../../../lib/" + file, import.meta.url), join(dir, file));
      }
      const { apply } = await import(pathToFileURL(join(dir, "hybrid.js")));
      const { instruction, ptcOnlyInstruction } = await import(pathToFileURL(join(dir, "hybrid-text.js")));
      const ctx = new Context(), sections = {};
      ctx.provide("systemPrompt", { tools() {}, getSectionOrder: () => 0, section(s) { sections[s.name] = s; } });
      ctx.provide("ptcRuntime", { language: "typescript", programFormat: "function-body" });
      await ctx.plugin(Tools);
      const tools = ctx.get("tools");
      apply(ctx);
      const registered = ["cua_run_code", "skill", "read", "zotero_search", "zotero_get"];
      const executed = [];
      for (const name of registered) {
        tools.register({ name, description: "test", parameters: { type: "object", properties: {} },
          output: { schema: { type: "object", properties: {} }, render: () => "" }, execute: async () => { executed.push(name); return {}; } });
      }
      const agent = { id: "scoped" };
      const scope = createScope(ctx, agent);
      agent.ctx = scope.ctx;
      function verify(direct) {
        const declarations = tools.getAll(agent);
        const toolStep = { agent, declarations };
        const ordinary = { agent, declarations: [{ name: "read" }] };
        const names = declarations.map(t => t.name);
        assert.deepEqual(names, direct ? ["run_code", "skill", "cua_run_code"] : ["run_code"]);
        // dsh-zotero@1.6.1 先检查 isStepBindingsRoot，再按当前步骤解析程序绑定。
        const baseRoot = tools.selectBaseRoot(agent);
        assert.equal(typeof baseRoot.declaredBy, "function", "#138: selectBaseRoot 缺少 declaredBy");
        assert.equal(typeof baseRoot.bindings, "function", "#138: selectBaseRoot 缺少 bindings");
        assert.equal(baseRoot.declaredBy(toolStep), true);
        assert.equal(baseRoot.declaredBy(ordinary), false);
        assert.equal(baseRoot.bindings(agent).some(t => t.name === "skill"), !direct);
        // #146 团队插件用 get 预检可达性，只有 getAll 决定模型的顶层声明。
        const reachable = [...declarations, ...baseRoot.bindings(agent)];
        for (const name of ["run_code", ...registered, "unknown"]) {
          assert.equal(tools.get(name, agent), reachable.find(t => t.name === name), name);
        }
        const bindings = baseRoot.bindings(agent, toolStep).map(t => t.name);
        assert.deepEqual(bindings.sort(), direct ? ["read", "zotero_get", "zotero_search"]
          : ["read", "skill", "zotero_get", "zotero_search"]);

        const hybrid = sections["tools:hybrid"].text;
        const sdk = sections["tools:sdk"].text;
        assert.equal(hybrid({ toolStep }), direct ? instruction : ptcOnlyInstruction);
        if (!direct) assert.equal(hybrid({ toolStep: { agent, declarations: [...declarations, { name: "extra" }] } }), "");
        assert.equal(hybrid({ toolStep: ordinary }), "");
        assert.equal(sdk({ toolStep: ordinary }), "");
        const rendered = sdk({ toolStep });
        assert.match(rendered, /\bzotero_search\b/);
        assert.match(rendered, /\bzotero_get\b/);
        assert.doesNotMatch(rendered, /\bcua_run_code\b/);
        assert.equal(/\bskill\b/.test(rendered), !direct);
        if (typeof baseRoot.renderSdk === "function") assert.equal(baseRoot.renderSdk(toolStep), rendered);
      }
      try {
        verify(true);
        const lift = agent.ctx.get("tools").restrict({ deny: ["cua_run_code"] });
        verify(false);
        lift();
        verify(true);
        const scoped = agent.ctx.get("tools");
        const restoreRead = scoped.restrict({ deny: ["read"] });
        assert.equal(scoped.get("read", agent), undefined);
        assert.ok(!tools.selectBaseRoot(agent).bindings(agent).some(t => t.name === "read"));
        restoreRead();
        assert.equal(scoped.get("read", agent).name, "read");
        const declarations = scoped.getAll(agent);
        const direct = await scoped.execute({ agent, signal: new AbortController().signal,
          toolStep: { agent, declarations, declares: t => declarations.includes(t) },
          calls: [{ id: "direct", name: "read", arguments: "{}" }] });
        assert.equal(direct.results[0].result.isError, true, "SDK 工具不得绕过当前步骤的顶层声明");
        assert.deepEqual(executed, []);
        const { NativeToolRegistry } = await import("@deepseek-ai/dsh-tools/pipeline");
        // 模拟 dsh-agent-team-presets 切换到该 Agent 的原生工具根并收紧白名单。
        const other = { id: "unmodified" };
        scoped.setRoot(new NativeToolRegistry("agent-team-presets"));
        scoped.restrict({ allow: ["read"] });
        assert.deepEqual(scoped.getAll(agent).map(t => t.name), ["read"]);
        assert.equal(scoped.get("zotero_search", agent), undefined);
        assert.equal(scoped.get("run_code", agent), undefined);
        const batch = await scoped.execute({ agent, signal: new AbortController().signal,
          calls: ["read", "zotero_search"].map(name => ({ id: name, name, arguments: "{}" })) });
        assert.equal(batch.results.find(r => r.callId === "zotero_search").result.isError, true);
        assert.deepEqual(executed, ["read"]);
        assert.deepEqual(tools.getAll(other).map(t => t.name), ["run_code", "skill", "cua_run_code"]);
        assert.equal(tools.get("zotero_search", other).name, "zotero_search");
      } finally { await scope.dispose(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  await check("真实 ToolsService + PtcToolRegistry：仅 run_code 可见时识别原生 glob/grep", async () => {
    const { Context } = await import("@deepseek-ai/cordis");
    const { default: Tools } = await import("@deepseek-ai/dsh-tools");
    const { PtcToolRegistry } = await import("@deepseek-ai/dsh-tool-registry-ptc");
    const search = await import("@deepseek-ai/dsh-tool-fs-search");
    const ctx = new Context();
    ctx.provide("systemPrompt", { tools() {}, section() {}, getSectionOrder: () => 0 });
    await ctx.plugin(Tools);
    const tools = ctx.get("tools");
    const agent = { id: "only" };
    const remove = tools.setRoot(new PtcToolRegistry(ctx, { name: "run_code" }));
    try {
      await search.apply(ctx, search.Config({ sampleOverCapGlobResults: false }));
      assert.deepEqual(tools.getAll(agent).map(t => t.name), ["run_code"]);
      assert.equal(tools.get("glob", agent), undefined);
      assert.deepEqual(await probeStatus(tools, [agent]), {
        active: true, mode: "native", reason: null, witness: "glob=true grep=true", scopes: 1,
      });
    } finally { remove(); }
    assert.equal((await probeStatus(tools, [agent])).mode, "standby");
  });

  await check("真实 ToolsService + 仅预设根：单会话禁用 fl_bash 不撤销 PowerShell 隔离", async () => {
    const { Context } = await import("@deepseek-ai/cordis");
    const { default: Tools } = await import("@deepseek-ai/dsh-tools");
    const { createScope } = await import("@deepseek-ai/dsh-scope");
    const { mkdtempSync, copyFileSync, mkdirSync, rmSync } = await import("node:fs");
    const { fileURLToPath, pathToFileURL } = await import("node:url");
    const { join } = await import("node:path");
    const dir = mkdtempSync(fileURLToPath(new URL("./.shellpref-", import.meta.url)));
    try {
      mkdirSync(join(dir, "fl-bash"), { recursive: true });
      for (const file of ["hybrid.js", "hybrid-text.js", "shell-preference.js", "preset-catalog.js", "fl-bash/coordinator.js"]) {
        copyFileSync(new URL("../../../lib/" + file, import.meta.url), join(dir, file));
      }
      const hybridMod = await import(pathToFileURL(join(dir, "hybrid.js")));
      const shellPref = await import(pathToFileURL(join(dir, "shell-preference.js")));
      const { coordinator } = await import(pathToFileURL(join(dir, "fl-bash/coordinator.js")));
      const { PRESET_IDS } = await import(pathToFileURL(join(dir, "preset-catalog.js")));
      const ctx = new Context();
      const agents = [];
      ctx.provide("systemPrompt", { tools() {}, getSectionOrder: () => 0, section() {} });
      ctx.provide("ptcRuntime", { language: "typescript", programFormat: "function-body" });
      ctx.provide("agents", { list: () => agents.slice() });
      ctx.provide("agentPresets", { composedPreset: () => PRESET_IDS[0] });
      await ctx.plugin(Tools);
      const tools = ctx.get("tools");
      const def = (name) => ({
        name, description: "test", parameters: { type: "object", properties: {} },
        output: { schema: { type: "object", properties: {} }, render: () => "" }, execute: async () => ({}),
      });
      const flBash = def("fl_bash");
      const disposeBash = tools.register(flBash);
      coordinator().ours.add(flBash);
      tools.register(def("pwsh"));
      const agent = { id: "preset-only" };
      const scope = createScope(ctx, agent);
      agent.ctx = scope.ctx;
      agents.push(agent);
      let shellFork;
      try {
        await agent.ctx.plugin(hybridMod);
        shellFork = ctx.plugin(shellPref, { enabled: true });
        await shellFork;
        await new Promise(r => setTimeout(r, 0));
        const root = tools.selectBaseRoot(agent);
        const names = () => root.bindings(agent).map(t => t.name);
        assert.deepEqual(names(), ["fl_bash"]);
        const liftDeny = agent.ctx.get("tools").restrict({ deny: ["fl_bash"] });
        await new Promise(r => setTimeout(r, 0));
        assert.deepEqual(names(), [], "仅预设根下禁用 fl_bash 后仍应保持 pwsh 隔离");
        disposeBash();
        await new Promise(r => setTimeout(r, 0));
        assert.deepEqual(names(), ["pwsh"], "卸载 fl_bash 后应恢复 pwsh");
        liftDeny();
      } finally {
        await shellFork?.dispose?.();
        await scope.dispose();
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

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
