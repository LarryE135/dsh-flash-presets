// Audit 8 回归测试：lib/delivery-gate.js 完整运行时、安全与边界覆盖
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (e) {
      if (!specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:") && !specifier.startsWith("file:")) {
        return nextResolve(specifier, { ...context, parentURL: import.meta.url });
      }
      throw e;
    }
  },
});

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const dg = await import(pathToFileURL(join(repoRoot, "lib", "delivery-gate.js")).href);

let passed = 0;
let failed = 0;
function ok(name, cond, extra) {
  if (cond) { console.log("  ✓ " + name); passed += 1; }
  else { console.error("  ✗ " + name + (extra === undefined ? "" : " -> " + String(extra).slice(0, 240))); failed += 1; }
}

// 1. Zod Config bounds
{
  ok("Config 接受合法配置", dg.Config.safeParse({ enabled: true, maxRounds: 2, timeoutMs: 5000, tailChars: 0 }).success === true);
  ok("Config 拒绝负 maxRounds", dg.Config.safeParse({ maxRounds: -1 }).success === false);
  ok("Config 拒绝超界 maxRounds (>10)", dg.Config.safeParse({ maxRounds: 99 }).success === false);
  ok("Config 拒绝过小 timeoutMs (<1000)", dg.Config.safeParse({ timeoutMs: 50 }).success === false);
  ok("Config 拒绝负 tailChars", dg.Config.safeParse({ tailChars: -5 }).success === false);
}

// 2. fencedBlock 大量反引号不触发栈溢出
{
  const many = Array.from({ length: 120000 }, () => "```").join("\n") + "\n`````";
  let fb = "";
  let err = null;
  try { fb = dg.__fencedBlockForTest(many); } catch (e) { err = e; }
  ok("fencedBlock 处理 120000 组反引号无栈溢出且围栏更长",
    err === null && fb.startsWith("``````\n") && fb.endsWith("\n``````"),
    err || fb.slice(0, 40));
}

// 3. findScript 扩展名白名单与软链接逃逸拦截
{
  const nativeRealpath = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
  const root = nativeRealpath(mkdtempSync(join(tmpdir(), "dg-a8-find-")));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(root, "outside.sh"), "echo outside\n");
  writeFileSync(join(ws, "ok.sh"), "echo ok\n");
  writeFileSync(join(ws, "ok.ps1"), "Write-Output ok\n");
  writeFileSync(join(ws, "evil.exe"), "MZ");
  writeFileSync(join(ws, "plain.js"), "console.log(1)\n");
  try {
    ok("findScript 允许工作区内 .sh", dg.__findScriptForTest(ws, ["ok.sh"]) === join(ws, "ok.sh"));
    ok("findScript 允许工作区内 .ps1", dg.__findScriptForTest(ws, ["ok.ps1"]) === join(ws, "ok.ps1"));
    ok("findScript 拒绝 .exe / .js 非脚本扩展名", dg.__findScriptForTest(ws, ["evil.exe", "plain.js"]) === null);
    ok("P3-4 findScript 拒绝含冒号的 NTFS ADS 与盘符相对路径",
      dg.__findScriptForTest(ws, ["notes.txt:hidden.ps1", "ok.ps1:ads.sh", "C:ok.ps1"]) === null);
    let linkCreated = false;
    try {
      symlinkSync(join(root, "outside.sh"), join(ws, "escape-link.sh"));
      linkCreated = true;
    } catch { /* Windows 无开发者模式/管理员时可能无法建文件符号链接 */ }
    if (linkCreated) {
      ok("findScript 拒绝指向工作区外的符号链接", dg.__findScriptForTest(ws, ["escape-link.sh"]) === null);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 4. Plan Mode 与 read-only 会话跳过交付门
{
  const root = mkdtempSync(join(tmpdir(), "dg-a8-skip-"));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  const scriptName = process.platform === "win32" ? "fail.ps1" : "fail.sh";
  writeFileSync(join(ws, scriptName), process.platform === "win32" ? "Write-Output FAIL; exit 1\n" : "echo FAIL; exit 1\n");
  try {
    const runSkip = async (services) => {
      let stopHandler = null;
      const ctx = {
        systemPrompt: { section: () => () => {} },
        effect: (fn) => fn(),
        on: (ev, fn) => { if (ev === "agent/turn-stopping") stopHandler = fn; return () => {}; },
        get: (n) => services[n],
      };
      dg.apply(ctx, { enabled: true, scripts: [scriptName], timeoutMs: 5000 });
      let steered = 0;
      await stopHandler({ agent: { session: { id: "s-skip", cwd: ws }, steer() { steered += 1; } }, turn: 1 });
      return steered;
    };
    ok("Plan Mode 0.3 (get(agent).active=true) 跳过交付门",
      (await runSkip({ planMode: { get: agent => ({ active: !!agent }) } })) === 0);
    ok("Plan Mode (loggedActive=true) 跳过交付门",
      (await runSkip({ planMode: { loggedActive: () => true } })) === 0);
    ok("Plan Mode (sessionProjections.getProjections active=true) 跳过交付门",
      (await runSkip({
        sessionProjections: {
          getProjections: () => ({ values: { plan: { active: true } } }),
          snapshot: () => { throw new Error("should prefer getProjections over deprecated snapshot"); },
        },
      })) === 0);
    ok("Plan Mode (sessionProjections.snapshot active=true) 跳过交付门",
      (await runSkip({ sessionProjections: { snapshot: () => ({ values: { plan: { active: true } } }) } })) === 0);
    ok("Plan Mode (sessionProjections.stateOf active=true) 跳过交付门",
      (await runSkip({ sessionProjections: { stateOf: (_s, k) => (k === "plan" ? { active: true } : undefined) } })) === 0);
    ok("read-only 沙箱策略跳过交付门",
      (await runSkip({ sandboxPolicy: { resolve: () => ({ mode: "read-only" }) } })) === 0);
    ok("排队进入计划模式时不启动交付门",
      (await runSkip({ planMode: { get: () => ({ active: false, pending: true }) } })) === 0);
    let mode = "workspace-write";
    ok("等待工作区期间切换只读后不启动交付门", (await runSkip({
      sandboxPolicy: { resolve: () => ({ mode }) },
      workingDirectory: { async ensure() { mode = "read-only"; return ws; } },
    })) === 0);
    ok("宿主策略返回空值时跳过交付门", (await runSkip({ sandboxPolicy: { resolve: () => null } })) === 0);
    ok("工作区校验失败不退回过期的 session.cwd", (await runSkip({ workingDirectory: { async ensure() { throw new Error("unavailable"); } } })) === 0);
    ok("宿主作用域已释放时跳过交付门", (await runSkip({ agentPresets: { serviceFor() { throw new Error("disposed"); } } })) === 0);
    // P1-3: workspace-write 必须经 sandbox.confine 约束；无沙箱或 confine 失败/非法时 fail-closed 跳过
    const marker = join(ws, "unsandboxed-marker.txt");
    const markerScript = process.platform === "win32" ? "mark.ps1" : "mark.sh";
    writeFileSync(
      join(ws, markerScript),
      process.platform === "win32"
        ? `Set-Content -Path "${marker.replace(/\\/g, "\\\\")}" -Value "ran"; Write-Output FAIL; exit 1\n`
        : `echo ran > "${marker}"; echo FAIL; exit 1\n`,
    );
    const runWithScript = async (services, script = scriptName) => {
      let stopHandler = null;
      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...a) => warnings.push(a.join(" "));
      try {
        const ctx = {
          systemPrompt: { section: () => () => {} },
          effect: (fn) => fn(),
          on: (ev, fn) => { if (ev === "agent/turn-stopping") stopHandler = fn; return () => {}; },
          get: (n) => services[n],
        };
        dg.apply(ctx, { enabled: true, scripts: [script], timeoutMs: 5000 });
        let steered = 0;
        await stopHandler({ agent: { session: { id: "s-sb-" + Math.random(), cwd: ws }, steer() { steered += 1; } }, turn: 1 });
        return { steered, warnings };
      } finally {
        console.warn = origWarn;
      }
    };
    {
      const noSb = await runWithScript({ sandboxPolicy: { resolve: () => ({ mode: "workspace-write", workspaceRoot: ws }) } }, markerScript);
      ok("P1-3 workspace-write 缺 sandbox.confine 时 fail-closed 跳过（不执行脚本且打告警）",
        noSb.steered === 0 && noSb.warnings.length > 0 && !existsSync(marker),
        JSON.stringify(noSb));

      let confineArgs = null;
      const withSb = await runWithScript({
        sandboxPolicy: { resolve: () => ({ mode: "workspace-write", workspaceRoot: ws }) },
        sandbox: {
          async confine(argv, policy) {
            confineArgs = { argv, policy };
            return { argv, enforcement: "full" };
          },
        },
      }, scriptName);
      ok("P1-3 workspace-write 具备有效 sandbox.confine 时按受限参数执行验收",
        withSb.steered === 1 && Array.isArray(confineArgs?.argv) && confineArgs.argv.length >= 2 && confineArgs.policy?.mode === "workspace-write",
        JSON.stringify({ withSb, confineArgs }));

      const throwSb = await runWithScript({
        sandboxPolicy: { resolve: () => ({ mode: "workspace-write", workspaceRoot: ws }) },
        sandbox: { async confine() { throw new Error("sandbox backend offline"); } },
      }, markerScript);
      ok("P1-3 workspace-write 下 sandbox.confine 抛错时 fail-closed 跳过且不落盘执行",
        throwSb.steered === 0 && throwSb.warnings.length > 0 && !existsSync(marker),
        JSON.stringify(throwSb));

      const invalidSb = await runWithScript({
        sandboxPolicy: { resolve: () => ({ mode: "workspace-write", workspaceRoot: ws }) },
        sandbox: { async confine(argv) { return { argv, enforcement: "none" }; } },
      }, markerScript);
      ok("P1-3 workspace-write 下无效 confinement 结果 fail-closed 跳过且不落盘执行",
        invalidSb.steered === 0 && invalidSb.warnings.length > 0 && !existsSync(marker),
        JSON.stringify(invalidSb));

      ok("P1-3 danger-full-access 策略保留直接宿主机执行",
        (await runSkip({ sandboxPolicy: { resolve: () => ({ mode: "danger-full-access" }) } })) === 1);
    }
    const handlers = {};
    let observed;
    let resume;
    const pendingDir = new Promise(resolve => { resume = resolve; });
    dg.apply({
      effect: fn => fn(), systemPrompt: { section() {} },
      on: (event, fn) => { handlers[event] = fn; },
      get: name => name === "workingDirectory" ? { ensure(_agent, signal) { observed = signal; return pendingDir; } } : undefined,
    }, { enabled: true, scripts: [scriptName] });
    const agent = { session: { id: "disposed", cwd: ws } };
    const waiting = handlers["agent/turn-stopping"]({ agent, turn: 1 });
    handlers["agent/disposed"]({ agent });
    ok("销毁会话时取消等待中的交付门", observed?.aborted === true);
    resume(ws);
    await waiting;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 5. 真实脚本执行：剥离敏感环境变量 + tailChars=0 不泄漏整段输出 + maxRounds 限制 + 插件 dispose 清理
{
  const root = mkdtempSync(join(tmpdir(), "dg-a8-exec-"));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  const isWin = process.platform === "win32";
  const envScript = isWin ? "check-env.ps1" : "check-env.sh";
  writeFileSync(
    join(ws, envScript),
    isWin
      ? 'Write-Output "SECRET=$($env:DEEPSEEK_API_KEY)|GH=$($env:GITHUB_TOKEN)|SAFE=$($env:DG_SAFE_PROBE)"; exit 1\n'
      : 'echo "SECRET=${DEEPSEEK_API_KEY}|GH=${GITHUB_TOKEN}|SAFE=${DG_SAFE_PROBE}"; exit 1\n',
  );
  const savedKey = process.env.DEEPSEEK_API_KEY;
  const savedGh = process.env.GITHUB_TOKEN;
  const savedSafe = process.env.DG_SAFE_PROBE;
  process.env.DEEPSEEK_API_KEY = "sk-should-be-stripped-12345";
  process.env.GITHUB_TOKEN = "ghp_should_be_stripped_99999";
  process.env.DG_SAFE_PROBE = "visible-value";
  try {
    const res = await dg.__runScriptForTest(join(ws, envScript), ws, 10000);
    ok("真实脚本退出码非 0 返回 ok=false", res.ok === false && res.code === 1, JSON.stringify(res));
    ok("childEnv 剥离 DEEPSEEK_API_KEY 与 GITHUB_TOKEN，保留普通环境变量",
      !res.out.includes("sk-should-be-stripped") && !res.out.includes("ghp_should_be_stripped") && res.out.includes("SAFE=visible-value"),
      res.out);

    // tailChars: 0 时不附带任何脚本输出（旧代码 slice(-0) 返回整段）
    const cleanups = [];
    let stopHandler = null;
    const ctx = {
      systemPrompt: { section: () => () => {} },
      effect: (fn) => { const d = fn(); if (typeof d === "function") cleanups.push(d); return d; },
      on: (ev, fn) => { if (ev === "agent/turn-stopping") stopHandler = fn; return () => {}; },
      get: () => undefined,
    };
    dg.apply(ctx, { enabled: true, scripts: [envScript], maxRounds: 1, timeoutMs: 10000, tailChars: 0 });
    const steers = [];
    const agent = { session: { id: "s-exec", cwd: ws }, steer(msg) { steers.push(msg?.content?.[0]?.text ?? String(msg)); } };
    await stopHandler({ agent, turn: 1 });
    ok("失败时触发 1 次 steer 且 tailChars=0 不包含脚本输出内容",
      steers.length === 1 && !steers[0].includes("visible-value") && !steers[0].includes("```"),
      steers[0]);
    // 同一回合（turn 1）第二次停止超过 maxRounds=1，不再 steer
    await stopHandler({ agent, turn: 1 });
    ok("同回合超过 maxRounds=1 后不再继续 steer", steers.length === 1, steers.length);
    // 新回合（turn 2）重置 rounds 计数并重新校验
    await stopHandler({ agent, turn: 2 });
    ok("新回合（turn 2）重置 rounds 后重新触发 steer", steers.length === 2, steers.length);

    // dispose 后不再触发 steer
    for (const fn of cleanups) fn();
    const agent2 = { session: { id: "s-after-dispose", cwd: ws }, steer(msg) { steers.push(String(msg)); } };
    await stopHandler({ agent: agent2, turn: 1 });
    ok("插件 dispose 后 turn-stopping 不再执行或 steer", steers.length === 2, steers.length);

    // 第十一轮审计 P1-11：agentPresets.serviceFor 抛错时仍必须命中 sandboxPolicy(read-only) fail-closed
    let stopHandlerRO = null;
    const ctxRO = {
      systemPrompt: { section: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, fn) => { if (ev === "agent/turn-stopping") stopHandlerRO = fn; return () => {}; },
      get: (n) => {
        if (n === "agentPresets") return { serviceFor: () => { throw new Error("scope disposed"); } };
        if (n === "sandboxPolicy") return { resolve: () => ({ mode: "read-only" }) };
        return undefined;
      },
    };
    dg.apply(ctxRO, { enabled: true, scripts: [envScript], maxRounds: 1, timeoutMs: 10000 });
    const roSteers = [];
    await stopHandlerRO({ agent: { session: { id: "s-ro-throw", cwd: ws }, steer(m) { roSteers.push(m); } }, turn: 1 });
    ok("P1-11 agentPresets.serviceFor 抛错时不跳过 sandboxPolicy(read-only) 保护", roSteers.length === 0, roSteers.length);

    // 第十一轮审计 P2-6：isWslNoDistroOutput 无多项式 ReDoS（128KB 恶意输入毫秒级完成）
    {
      const t0 = performance.now();
      const hit = dg.__isWslNoDistroOutputForTest("WSL ".repeat(32000));
      const dt = performance.now() - t0;
      ok("P2-6 isWslNoDistroOutput 128KB 恶意输入无 ReDoS (< 50 ms)", hit === false && dt < 50, { hit, dt });
      ok("P2-6 isWslNoDistroOutput 仍正确识别真实无发行版提示",
        dg.__isWslNoDistroOutputForTest("Windows Subsystem for Linux has no installed distributions.") === true
        && dg.__isWslNoDistroOutputForTest("WSL: no installed distributions") === true);
    }
  } finally {
    if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = savedKey;
    if (savedGh === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = savedGh;
    if (savedSafe === undefined) delete process.env.DG_SAFE_PROBE; else process.env.DG_SAFE_PROBE = savedSafe;
    rmSync(root, { recursive: true, force: true });
  }
}

// 6. P1-3 & P1-6: findWindowsPwsh / findWindowsBash 绝对盘符路径查找与劫持防护
if (process.platform === "win32") {
  const nativeRealpath = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
  const root = nativeRealpath(mkdtempSync(join(tmpdir(), "dg-p13-pwsh-")));
  try {
    const ws = join(root, "ws");
    const wsSub = join(ws, "tools");
    const pf = join(root, "ProgramFiles");
    const pf7 = join(pf, "PowerShell", "7");
    const pfGitBin = join(pf, "Git", "bin");
    const winApps = join(root, "Microsoft", "WindowsApps");
    const winAppsDistro = join(winApps, "Distro");
    const fakeWin = join(root, "FakeWin");
    const fakeSys32 = join(fakeWin, "System32");
    const safeBin = join(root, "safe-bin");
    for (const d of [ws, wsSub, pf7, pfGitBin, winApps, winAppsDistro, fakeSys32, safeBin]) mkdirSync(d, { recursive: true });
    for (const d of [ws, wsSub, winApps, winAppsDistro, safeBin]) {
      writeFileSync(join(d, "pwsh.exe"), "fake");
      writeFileSync(join(d, "bash.exe"), "fake");
    }
    writeFileSync(join(fakeSys32, "bash.exe"), "fake-wsl-stub");
    writeFileSync(join(pf7, "pwsh.exe"), "fake-pf7");
    writeFileSync(join(pfGitBin, "bash.exe"), "fake-git-bash");

    ok("P1-3 findWindowsPwsh 优先命中 ProgramFiles\\PowerShell\\7\\pwsh.exe",
      dg.__findWindowsPwshForTest(ws, { ProgramFiles: pf, "ProgramFiles(x86)": "", PATH: safeBin }) === join(pf7, "pwsh.exe"));

    ok("P1-3 & P1-6 findWindowsPwsh 跳过相对路径、工作区、WindowsApps 子目录、混合斜杠 UNC 与盘符相对目录",
      dg.__findWindowsPwshForTest(ws, {
        ProgramFiles: "\\/127.0.0.1/C$/Program Files",
        "ProgramFiles(x86)": "\\Program Files (x86)",
        PATH: [".", ".\\tools", "\\dir", "/dir", "C:rel", ws, wsSub, winApps, winAppsDistro, "\\\\server\\share", "\\/127.0.0.1/C$/evil", "/\\127.0.0.1\\C$\\evil", safeBin.replace(/\\/g, "/")].join(";"),
      }) === join(safeBin, "pwsh.exe"));

    ok("P1-3 findWindowsPwsh 仅存在受阻目录时返回 null（干净回退 powershell.exe）",
      dg.__findWindowsPwshForTest(ws, {
        ProgramFiles: "",
        "ProgramFiles(x86)": "",
        PATH: [".", "\\dir", "\\/127.0.0.1/C$/evil", ws, wsSub, winApps, winAppsDistro].join(";"),
      }) === null);

    ok("P1-6 findWindowsBash 优先命中 ProgramFiles\\Git\\bin\\bash.exe（先于 PATH）",
      dg.__findWindowsBashForTest(ws, { ProgramFiles: pf, "ProgramFiles(x86)": "", PATH: safeBin }) === join(pfGitBin, "bash.exe"));

    ok("P1-6 findWindowsBash 跳过 ws\\bash.exe、正斜杠 System32、WindowsApps\\Distro、混合斜杠 UNC 与盘符相对 \\dir",
      dg.__findWindowsBashForTest(ws, {
        ProgramFiles: "\\/127.0.0.1/C$/Program Files",
        "ProgramFiles(x86)": "",
        SystemRoot: fakeWin.replace(/\\/g, "/"),
        PATH: [
          ws,
          wsSub,
          "C:/Windows/System32",
          fakeSys32.replace(/\\/g, "/"),
          winApps,
          winAppsDistro,
          "\\/127.0.0.1/C$/evil",
          "/\\127.0.0.1\\C$\\evil",
          "\\dir",
          "C:rel",
          safeBin.replace(/\\/g, "/"),
        ].join(";"),
      }) === join(safeBin, "bash.exe"));

    ok("P1-6 findWindowsBash 仅存在受阻目录时返回 null",
      dg.__findWindowsBashForTest(ws, {
        ProgramFiles: "",
        "ProgramFiles(x86)": "",
        SystemRoot: fakeWin,
        PATH: [ws, wsSub, "C:/Windows/System32", fakeSys32.replace(/\\/g, "/"), winApps, winAppsDistro, "\\/127.0.0.1/C$/evil", "\\dir"].join(";"),
      }) === null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 7. P1-4: 运行中途切入计划模式（plan/mode active=true）立即中止 + 运行后只读复核不消耗 maxRounds / 不卡死 inflight
{
  const root = mkdtempSync(join(tmpdir(), "dg-p14-abort-"));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  const isWin = process.platform === "win32";
  const slowScript = isWin ? "slow.ps1" : "slow.sh";
  const fastFailScript = isWin ? "fast-fail.ps1" : "fast-fail.sh";
  writeFileSync(
    join(ws, slowScript),
    isWin ? "Start-Sleep -Seconds 10; Write-Output LATE; exit 1\n" : "sleep 10; echo LATE; exit 1\n",
  );
  writeFileSync(
    join(ws, fastFailScript),
    isWin ? "Start-Sleep -Milliseconds 300; Write-Output FAST_FAIL; exit 1\n" : "sleep 0.3; echo FAST_FAIL; exit 1\n",
  );
  try {
    // 7a: plan/mode active=true 中途立即中止在途脚本，不 steer，且退出计划模式后后续回合仍可正常运行（未卡死 inflight）
    let planActive = false;
    const handlers = {};
    const ctx = {
      systemPrompt: { section: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, fn) => { handlers[ev] = fn; return () => {}; },
      get: (n) => (n === "planMode" ? { get: () => ({ active: planActive }) } : undefined),
    };
    dg.apply(ctx, { enabled: true, scripts: [slowScript], maxRounds: 1, timeoutMs: 15000 });
    const steers = [];
    const agent = { session: { id: "s-p14-plan", cwd: ws }, steer(m) { steers.push(m); } };
    const t0 = Date.now();
    const running = handlers["agent/turn-stopping"]({ agent, turn: 1 });
    await new Promise((r) => setTimeout(r, 250));
    planActive = true;
    handlers["session/event"](agent.session, { type: "plan/mode", data: { active: true } });
    await running;
    const elapsed = Date.now() - t0;
    ok("P1-4 运行中收到 plan/mode active=true 立即中止且不 steer",
      steers.length === 0 && elapsed < 6000,
      JSON.stringify({ steers: steers.length, elapsed }));

    // 切回非计划模式并换成快速失败脚本，验证 maxRounds 未被消耗且 inflight 未卡死
    planActive = false;
    writeFileSync(
      join(ws, slowScript),
      isWin ? "Write-Output FAIL_NOW; exit 1\n" : "echo FAIL_NOW; exit 1\n",
    );
    await handlers["agent/turn-stopping"]({ agent, turn: 1 });
    ok("P1-4 退出计划模式后同一回合仍可触发验收（未消耗 maxRounds 且未卡死 inflight）",
      steers.length === 1, steers.length);

    // 7b: 未发 plan/mode 事件，但脚本运行期间 sandboxPolicy 切换为 read-only → 跑完后复核拦截 steer 且不消耗 maxRounds
    let mode = "danger-full-access";
    const handlers2 = {};
    const ctx2 = {
      systemPrompt: { section: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, fn) => { handlers2[ev] = fn; return () => {}; },
      get: (n) => (n === "sandboxPolicy" ? { resolve: () => ({ mode }) } : undefined),
    };
    dg.apply(ctx2, { enabled: true, scripts: [fastFailScript], maxRounds: 1, timeoutMs: 10000 });
    const steers2 = [];
    const agent2 = { session: { id: "s-p14-ro", cwd: ws }, steer(m) { steers2.push(m); } };
    const p2 = handlers2["agent/turn-stopping"]({ agent: agent2, turn: 1 });
    await new Promise((r) => setTimeout(r, 100));
    mode = "read-only";
    await p2;
    ok("P1-4 脚本运行期间切换 read-only 后，复核阻止 steer", steers2.length === 0, steers2.length);
    mode = "danger-full-access";
    await handlers2["agent/turn-stopping"]({ agent: agent2, turn: 1 });
    ok("P1-4 恢复可写策略后仍保有完整 maxRounds 配额并触发 steer", steers2.length === 1, steers2.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 8. P2-4 & P3-8: 纯问答/澄清提问跳过交付门、真实改动交付不跳过、顶层 origin='subagent' 跳过、registerSection 抑制
{
  const root = mkdtempSync(join(tmpdir(), "dg-p24-turn-"));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  const isWin = process.platform === "win32";
  const failScript = isWin ? "fail.ps1" : "fail.sh";
  writeFileSync(join(ws, failScript), isWin ? "Write-Output FAIL; exit 1\n" : "echo FAIL; exit 1\n");
  try {
    let sectionSpec = null;
    const handlers = {};
    let readOnlyMode = "danger-full-access";
    const ctx = {
      systemPrompt: { section: (spec) => { sectionSpec = spec; return () => {}; } },
      effect: (fn) => fn(),
      on: (ev, fn) => { handlers[ev] = fn; return () => {}; },
      get: (n) => (n === "sandboxPolicy" ? { resolve: () => ({ mode: readOnlyMode }) } : undefined),
    };
    dg.apply(ctx, { enabled: true, scripts: [failScript], maxRounds: 5, timeoutMs: 10000 });

    // registerSection 抑制与尾部 order（P3-5）检查
    ok("P3-5 registerSection 默认注册在稳定区尾部（order >= 10200，不破坏前缀 KV 缓存）",
      typeof sectionSpec?.order === "number" && sectionSpec.order >= 10200, sectionSpec?.order);
    {
      let customSpec = null;
      dg.apply({
        systemPrompt: {
          section: (spec) => { customSpec = spec; return () => {}; },
          getSectionOrder: (n) => (n === "DEPLOYMENT_PERSONA_SUFFIX" ? 10500 : 500),
        },
        effect: (fn) => fn(),
        on: () => () => {},
        get: () => undefined,
      }, { enabled: true });
      ok("P3-5 registerSection 在 DSH 0.3+ 跟随 DEPLOYMENT_PERSONA_SUFFIX 置尾",
        customSpec?.order === 10512, customSpec?.order);
    }
    ok("P2-4 registerSection 无参数调用保持向后兼容", String(sectionSpec.text()).includes("acceptance script"));
    ok("P2-4 registerSection 正常主会话注入 DELIVERY GATE",
      String(sectionSpec.text({ agent: { session: { id: "main" } } })).includes("acceptance script"));
    ok("P2-4 registerSection 抑制 delegationDepth>0 子代理",
      sectionSpec.text({ agent: { session: { id: "sub1", delegationDepth: 1 } } }) === "");
    ok("P2-4 registerSection 抑制 header.delegationDepth>0 子代理",
      sectionSpec.text({ agent: { session: { id: "sub2", header: { delegationDepth: 2 } } } }) === "");
    ok("P2-4 registerSection 抑制 header.origin='subagent' 子代理",
      sectionSpec.text({ agent: { session: { id: "sub3", header: { origin: "subagent" } } } }) === "");
    ok("P2-4 registerSection 抑制顶层 origin='subagent' 子代理",
      sectionSpec.text({ agent: { session: { id: "sub4", origin: "subagent" } } }) === "");
    readOnlyMode = "read-only";
    ok("P2-4 registerSection 抑制只读会话",
      sectionSpec.text({ agent: { session: { id: "ro" } } }) === "");
    readOnlyMode = "danger-full-access";

    const runScenario = async (sid, events, turn = 1, extraSession = {}) => {
      const steers = [];
      const agent = { session: { id: sid, cwd: ws, ...extraSession }, steer(m) { steers.push(m); } };
      for (const ev of events) handlers["session/event"](agent.session, ev);
      await handlers["agent/turn-stopping"]({ agent, turn });
      return steers.length;
    };

    ok("P2-4 纯对话问答回合（无工具调用）跳过交付门", (await runScenario("s-qa", [
      { type: "turn/start", turn: 1 },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "这个函数的作用是解析配置。" }] } } },
    ])) === 0);

    ok("P2-4 仅调用只读工具（read/grep/glob）的排查问答回合跳过交付门", (await runScenario("s-ro-tools", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "read" } },
      { type: "tool/call", turn: 1, data: { name: "grep" } },
      { type: "tool/call", turn: 1, data: { name: "glob" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "结论：定义在 lib/core.js。" }] } } },
    ])) === 0);

    ok("P2-4 即使调用过修改工具，助手末尾提问澄清仍跳过交付门", (await runScenario("s-clarify", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "edit" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "我发现两处调用点，需要一起重构吗？" }] } } },
    ])) === 0);

    ok("P2-4 助手明确等待用户确认时跳过交付门", (await runScenario("s-wait", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "edit" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "Please confirm before I proceed with the migration." }] } } },
    ])) === 0);

    ok("P1-7 PTC 只读问答（run_code + 内层 read/grep）不误触发交付门", (await runScenario("s-ptc-ro", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "run_code" } },
      { type: "tool/ptc-dispatch-start", turn: 1, data: { name: "read" } },
      { type: "tool/ptc-dispatch-start", turn: 1, data: { name: "grep" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "该函数位于 lib/core.js 第 30 行。" }] } } },
    ])) === 0);

    ok("P1-7 PTC cua_run_code 未派发写工具时不误触发交付门", (await runScenario("s-cua-ro", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "cua_run_code" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "当前窗口标题是设置。" }] } } },
    ])) === 0);

    ok("P1-7 PTC run_code 内层调用修改工具（edit）正常触发交付门", (await runScenario("s-ptc-edit", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "run_code" } },
      { type: "tool/ptc-dispatch-start", turn: 1, data: { name: "edit" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "已修改完成。" }] } } },
    ])) === 1);

    ok("P1-7 改动后附完成措辞 + 礼貌收尾问句（中文）不得绕过交付门", (await runScenario("s-polite-zh-1", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "edit" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "已修复问题，需要我顺便跑一下其他测试吗？" }] } } },
    ])) === 1);

    ok("P1-7 改动后附「改好了 + 要不要…？ / 修复了 + 请确认…」不得绕过交付门",
      (await runScenario("s-polite-zh-2", [
        { type: "turn/start", turn: 1 },
        { type: "tool/call", turn: 1, data: { name: "edit" } },
        { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "改好了，要不要再补充单测？" }] } } },
      ])) === 1
      && (await runScenario("s-polite-zh-3", [
        { type: "turn/start", turn: 1 },
        { type: "tool/call", turn: 1, data: { name: "edit" } },
        { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "修复了这个边界问题，请确认是否符合预期。" }] } } },
      ])) === 1);

    ok("P1-7 改动后附完成措辞 + Let me know if（英文）不得绕过交付门", (await runScenario("s-polite-en", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "edit" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "Fixed and updated the module. Let me know if you need any further changes." }] } } },
    ])) === 1);

    {
      // P1-7 场景 3：第 1 轮验收失败后，同回合复验即使助手以纯礼貌问句（无完成措辞）收尾也不得跳过
      const steers = [];
      const agent = { session: { id: "s-retry-polite", cwd: ws }, steer(m) { steers.push(m); } };
      handlers["session/event"](agent.session, { type: "turn/start", turn: 1 });
      handlers["session/event"](agent.session, { type: "tool/call", turn: 1, data: { name: "edit" } });
      handlers["session/event"](agent.session, { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "已修复。" }] } } });
      await handlers["agent/turn-stopping"]({ agent, turn: 1 });
      handlers["session/event"](agent.session, { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "要不要我换个方案再试试？" }] } } });
      await handlers["agent/turn-stopping"]({ agent, turn: 1 });
      ok("P1-7 第 1 轮验收失败后，同回合复验不因礼貌收尾问句（yields=true）跳过", steers.length === 2, steers.length);
    }

    ok("P2-4 调用修改工具并报告「已修复/任务已完成」交付时必须触发交付门（不能被 yieldsToUser 误跳过）", (await runScenario("s-deliver", [
      { type: "turn/start", turn: 1 },
      { type: "tool/call", turn: 1, data: { name: "edit" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "已修复问题，任务已完成。\n- [x] 更新代码" }] } } },
    ])) === 1);

    ok("P2-4 通过 tool/ptc-dispatch-start 执行写入工具并交付时触发交付门", (await runScenario("s-ptc", [
      { type: "turn/start", turn: 1 },
      { type: "tool/ptc-dispatch-start", turn: 1, data: { name: "write_file" } },
      { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text: "Updated verify script." }] } } },
    ])) === 1);

    ok("P3-8 顶层 session.origin='subagent' 在 turn-stopping 被跳过",
      (await runScenario("s-sub-origin", [], 1, { origin: "subagent" })) === 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 9. P2-7: finish() 排空后主动销毁 stdio 管道，不被孤儿孙进程长期挂起
{
  const root = mkdtempSync(join(tmpdir(), "dg-p27-pipe-"));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  const isWin = process.platform === "win32";
  const orphanScript = isWin ? "orphan.ps1" : "orphan.sh";
  const nodeExe = process.execPath.replace(/\\/g, "\\\\");
  writeFileSync(
    join(ws, orphanScript),
    isWin
      ? `Write-Output "BEFORE_ORPHAN"\nStart-Process -NoNewWindow -FilePath "${nodeExe}" -ArgumentList "-e","setTimeout(()=>{}, 8000)"\nexit 1\n`
      : `echo BEFORE_ORPHAN\n(sleep 8) &\nexit 1\n`,
  );
  try {
    const t0 = Date.now();
    const res = await dg.__runScriptForTest(join(ws, orphanScript), ws, 10000);
    const dt = Date.now() - t0;
    ok("P2-7 孙进程占用 stdio 时 runScript 按 exit 排空并销毁管道快速结束",
      res.ok === false && res.code === 1 && res.out.includes("BEFORE_ORPHAN") && dt < 5000,
      JSON.stringify({ res, dt }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 10. P2-4（延迟 agent/disposed 归属保护 + 无 ctx.effect 回退）与 P3-3（非 AbortSignal 鸭子类型信号桥接）
{
  const root = mkdtempSync(join(tmpdir(), "dg-r13-p24-p33-"));
  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  const isWin = process.platform === "win32";
  const failScript = isWin ? "fail.ps1" : "fail.sh";
  const slowScript = isWin ? "slow.ps1" : "slow.sh";
  writeFileSync(join(ws, failScript), isWin ? "Write-Output FAIL; exit 1\n" : "echo FAIL; exit 1\n");
  writeFileSync(join(ws, slowScript), isWin ? "Start-Sleep -Seconds 8; Write-Output SLOW; exit 1\n" : "sleep 8; echo SLOW; exit 1\n");
  try {
    // 10a: 无 ctx.effect 时仍注册 agent/disposed，且延迟的旧 agent/disposed 不得误删新 agent 的 state 与 turnActivity
    const handlers = {};
    const ctxNoEffect = {
      systemPrompt: { section: () => () => {} },
      on: (ev, fn) => { handlers[ev] = fn; return () => {}; },
      get: () => undefined,
    };
    dg.apply(ctxNoEffect, { enabled: true, scripts: [failScript], maxRounds: 1, timeoutMs: 10000 });
    ok("P2-4 缺少 ctx.effect 时仍通过 ctx.on 回退注册 agent/disposed", typeof handlers["agent/disposed"] === "function");

    const steers1 = [];
    const steers2 = [];
    const agent1 = { session: { id: "s-owned", cwd: ws }, steer(m) { steers1.push(m); } };
    const agent2 = { session: { id: "s-owned", cwd: ws }, steer(m) { steers2.push(m); } };
    handlers["agent/created"]?.({ agent: agent1 });
    await handlers["agent/turn-stopping"]({ agent: agent1, turn: 1 });
    handlers["agent/created"]?.({ agent: agent2 });
    handlers["session/event"](agent2.session, { type: "turn/start", turn: 2 });
    handlers["session/event"](agent2.session, { type: "tool/call", turn: 2, data: { name: "edit" } });
    await handlers["agent/turn-stopping"]({ agent: agent2, turn: 2 });
    // 此时 agent2 在 turn 2 已耗尽 maxRounds=1；旧 agent1 的延迟 disposed 到达后不得清掉 agent2 的 state
    handlers["agent/disposed"]({ agent: agent1 });
    await handlers["agent/turn-stopping"]({ agent: agent2, turn: 2 });
    ok("P2-4 延迟的旧 agent/disposed 不误删新 agent 的 state（保持 maxRounds=1 限流）",
      steers1.length === 1 && steers2.length === 1,
      JSON.stringify({ steers1: steers1.length, steers2: steers2.length }));

    // 再验证延迟的旧 agent/disposed 不误删新 agent 的只读 turnActivity
    handlers["session/event"](agent2.session, { type: "turn/start", turn: 3 });
    handlers["session/event"](agent2.session, { type: "tool/call", turn: 3, data: { name: "read" } });
    for (let i = 0; i < 205; i++) {
      const session = { id: "child-" + i, cwd: ws, ...(i % 2 ? { delegationDepth: 1 } : { header: { origin: "subagent" } }) };
      const child = { session, steer: m => steers2.push(m) };
      handlers["agent/created"]({ agent: child });
      handlers["session/event"](session, { type: "turn/start", turn: 1 });
      handlers["session/event"](session, { type: "tool/call", turn: 1, data: { name: "edit" } });
      if (i < 2) await handlers["agent/turn-stopping"]({ agent: child, turn: 1 });
    }
    handlers["agent/disposed"]({ agent: agent1 });
    await handlers["agent/turn-stopping"]({ agent: agent2, turn: 3 });
    ok("P2-4 延迟的旧 agent/disposed 不误删新 agent 的 turnActivity（只读回合仍跳过）",
      steers2.length === 1, steers2.length);

    // 新 agent 自身 dispose 后状态被正确清理
    handlers["agent/disposed"]({ agent: agent2 });
    const steers3 = [];
    const agent3 = { session: { id: "s-owned", cwd: ws }, steer(m) { steers3.push(m); } };
    await handlers["agent/turn-stopping"]({ agent: agent3, turn: 2 });
    ok("P2-4 当前持有者 agent/disposed 正常释放状态", steers3.length === 1, steers3.length);

    // 10b: P3-3 鸭子类型 payload.signal 不触发 AbortSignal.any TypeError，且可桥接中止并清理监听
    const handlersDuck = {};
    dg.apply({
      systemPrompt: { section: () => () => {} },
      effect: (fn) => fn(),
      on: (ev, fn) => { handlersDuck[ev] = fn; return () => {}; },
      get: () => undefined,
    }, { enabled: true, scripts: [slowScript], maxRounds: 1, timeoutMs: 15000 });

    const listeners = new Set();
    let removedCount = 0;
    const duckSignal = {
      aborted: false,
      reason: undefined,
      addEventListener(type, fn) { if (type === "abort") listeners.add(fn); },
      removeEventListener(type, fn) { if (type === "abort" && listeners.delete(fn)) removedCount += 1; },
      fireAbort() {
        this.aborted = true;
        this.reason = new Error("duck aborted");
        for (const fn of [...listeners]) fn();
      },
    };
    const duckSteers = [];
    let duckErr = null;
    const t0 = Date.now();
    const runDuck = handlersDuck["agent/turn-stopping"]({
      agent: { session: { id: "s-duck", cwd: ws }, steer(m) { duckSteers.push(m); } },
      turn: 1,
      signal: duckSignal,
    }).catch((e) => { duckErr = e; });
    await new Promise((r) => setTimeout(r, 250));
    duckSignal.fireAbort();
    await runDuck;
    const dtDuck = Date.now() - t0;
    ok("P3-3 鸭子类型 payload.signal 经 AbortController 桥接不抛错、及时中止并移除监听",
      duckErr === null && duckSteers.length === 0 && dtDuck < 6000 && removedCount >= 1 && listeners.size === 0,
      JSON.stringify({ duckErr: duckErr?.message, duckSteers: duckSteers.length, dtDuck, removedCount, remaining: listeners.size }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// 11. 第十四轮审计回归：P1-03 (Windows 8.3 短路径与 \\?\ 前缀)、P2-03 (SystemRoot 校验)、P3-3 (否定完成措辞 / maxRounds=0 / duck signal 竞态)
{
  // P1-03: stripWinExtendedPrefix 仅剥离 \\?\<Drive>:\，绝不剥离 \\?\UNC\ 与 \\?\Volume{...}\
  ok("R14 P1-03 stripWinExtendedPrefix 剥离 \\\\?\\C:\\ 驱动器长路径前缀",
    dg.__stripWinExtendedPrefixForTest("\\\\?\\C:\\Users\\Alice\\ws") === "C:\\Users\\Alice\\ws");
  ok("R14 P1-03 stripWinExtendedPrefix 绝不剥离 \\\\?\\UNC\\ 前缀",
    dg.__stripWinExtendedPrefixForTest("\\\\?\\UNC\\server\\share\\pwsh.exe") === "\\\\?\\UNC\\server\\share\\pwsh.exe");
  ok("R14 P1-03 stripWinExtendedPrefix 不剥离 \\\\?\\Volume{...}\\ 前缀",
    dg.__stripWinExtendedPrefixForTest("\\\\?\\Volume{0000}\\bin") === "\\\\?\\Volume{0000}\\bin");

  // P2-03: taskkillExe / windowsPowershellExe 经 cleanWinDriveDir 校验 SystemRoot/windir
  ok("R14 P2-03 taskkillExe / windowsPowershellExe 拒绝 UNC 与相对 SystemRoot 并回退 C:\\Windows",
    dg.__taskkillExeForTest({ SystemRoot: "\\\\evil\\share", windir: "relative\\win" }) === "C:\\Windows\\System32\\taskkill.exe"
    && dg.__windowsPowershellExeForTest({ SystemRoot: "\\/127.0.0.1/C$/Win", SYSTEMROOT: "\\Windows", windir: "C:rel", WINDIR: "" }) === "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  ok("R14 P2-03 taskkillExe / windowsPowershellExe 接受合法带引号盘符路径并回落至有效备选变量",
    dg.__taskkillExeForTest({ SystemRoot: "\\\\evil\\share", windir: ' "D:\\CustomWin" ' }) === "D:\\CustomWin\\System32\\taskkill.exe"
    && dg.__windowsPowershellExeForTest({ SystemRoot: "E:\\Win11" }) === "E:\\Win11\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");

  // P1-03: 真实 Windows 8.3 短路径拦截（工作区、WindowsApps、FakeWindows\System32、ProgramFiles 与 findScript）
  if (process.platform === "win32") {
    const nativeRealpath = typeof realpathSync.native === "function" ? realpathSync.native : realpathSync;
    const toShortPath = (target) => execFileSync("cmd.exe", ["/d", "/c", "for", "%I", "in", "(" + target + ")", "do", "@echo", "%~sI"], { encoding: "utf8", windowsHide: true }).trim();
    const root = nativeRealpath(mkdtempSync(join(tmpdir(), "dg-audit-short-")));
    try {
      const longWs = join(root, "workspace-long-name");
      const winApps = join(root, "Microsoft", "WindowsApps");
      const fakeWin = join(root, "FakeWindowsLong");
      const fakeSys32 = join(fakeWin, "System32");
      const pfLong = join(root, "ProgramFilesLong");
      const pf7 = join(pfLong, "PowerShell", "7");
      const safeBin = join(root, "safe-bin");
      for (const d of [longWs, winApps, fakeSys32, pf7, safeBin]) mkdirSync(d, { recursive: true });
      for (const d of [longWs, winApps, safeBin]) {
        writeFileSync(join(d, "pwsh.exe"), "fake");
        writeFileSync(join(d, "bash.exe"), "fake");
      }
      writeFileSync(join(fakeSys32, "bash.exe"), "fake-wsl");
      writeFileSync(join(pf7, "pwsh.exe"), "fake-pf7");
      writeFileSync(join(longWs, "ok.sh"), "echo ok\n");
      writeFileSync(join(root, "outside.sh"), "echo outside\n");

      const shortWs = toShortPath(longWs);
      const shortWinApps = toShortPath(winApps);
      const shortFakeSys32 = toShortPath(fakeSys32);
      const shortPfLong = toShortPath(pfLong);

      if (shortWs && shortWs.toLowerCase() !== longWs.toLowerCase()) {
        ok("R14 P1-03 canonicalRealpath 将真实 Windows 8.3 短路径还原为长路径",
          dg.__canonicalRealpathForTest(shortWs) === longWs,
          JSON.stringify({ shortWs, got: dg.__canonicalRealpathForTest(shortWs), longWs }));
        ok("R14 P1-03 findWindowsPwsh 拦截 8.3 短路径工作区与 8.3 WindowsApps（PATH 为短路径、cwd 为长路径）",
          dg.__findWindowsPwshForTest(longWs, {
            ProgramFiles: "",
            "ProgramFiles(x86)": "",
            PATH: [shortWs, shortWinApps, safeBin].join(";"),
          }) === join(safeBin, "pwsh.exe"));
        ok("R14 P1-03 findWindowsPwsh 拦截长路径工作区（cwd 为 8.3 短路径、PATH 为长路径）",
          dg.__findWindowsPwshForTest(shortWs, {
            ProgramFiles: "",
            "ProgramFiles(x86)": "",
            PATH: [longWs, shortWinApps, safeBin].join(";"),
          }) === join(safeBin, "pwsh.exe"));
        ok("R14 P1-03 findWindowsPwsh 通过 8.3 ProgramFiles 定位并规范化为长路径",
          dg.__findWindowsPwshForTest(longWs, {
            ProgramFiles: shortPfLong,
            "ProgramFiles(x86)": "",
            PATH: safeBin,
          }) === join(pf7, "pwsh.exe"));
        ok("R14 P1-03 findWindowsBash 拦截 8.3 短路径工作区、8.3 WindowsApps 与 8.3 System32",
          dg.__findWindowsBashForTest(longWs, {
            ProgramFiles: "",
            "ProgramFiles(x86)": "",
            SystemRoot: fakeWin,
            PATH: [shortWs, shortWinApps, shortFakeSys32, safeBin].join(";"),
          }) === join(safeBin, "bash.exe"));
        ok("R14 P1-03 findScript 在 8.3 短路径 cwd 下返回规范化长路径脚本",
          dg.__findScriptForTest(shortWs, ["ok.sh"]) === join(longWs, "ok.sh"),
          dg.__findScriptForTest(shortWs, ["ok.sh"]));
        // junction 指向工作区外，经 8.3 短路径访问也必须拦截
        const junc = join(longWs, "escape-dir-long");
        let juncCreated = false;
        try { symlinkSync(root, junc, "junction"); juncCreated = true; } catch {}
        if (juncCreated) {
          const shortJunc = toShortPath(junc);
          const shortJuncRel = shortJunc.slice(shortWs.length + 1);
          ok("R14 P1-03 findScript 拦截 8.3 短路径指向工作区外的 junction",
            dg.__findScriptForTest(longWs, [join(shortJuncRel, "outside.sh")]) === null);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  // P3-3: maxRounds === 0 跳过注册 prompt section
  {
    let sectionCalls = 0;
    dg.apply({
      systemPrompt: { section: () => { sectionCalls += 1; return () => {}; } },
      effect: (fn) => fn(),
      on: () => () => {},
      get: () => undefined,
    }, { enabled: true, maxRounds: 0 });
    ok("R14 P3-3 maxRounds === 0 跳过注册 delivery-gate systemPrompt section", sectionCalls === 0, sectionCalls);
  }

  // P3-3: 否定完成措辞（haven't fixed / not fixed / not yet fixed / still failing）+ 提问澄清跳过交付门；无提问的仍不跳过
  {
    const root = mkdtempSync(join(tmpdir(), "dg-r14-p33-"));
    const ws = join(root, "ws");
    mkdirSync(ws, { recursive: true });
    const isWin = process.platform === "win32";
    const failScript = isWin ? "fail.ps1" : "fail.sh";
    writeFileSync(join(ws, failScript), isWin ? "Write-Output FAIL; exit 1\n" : "echo FAIL; exit 1\n");
    try {
      const handlers = {};
      dg.apply({
        systemPrompt: { section: () => () => {} },
        effect: (fn) => fn(),
        on: (ev, fn) => { handlers[ev] = fn; return () => {}; },
        get: () => undefined,
      }, { enabled: true, scripts: [failScript], maxRounds: 5, timeoutMs: 10000 });
      const runMsg = async (sid, text) => {
        const steers = [];
        const agent = { session: { id: sid, cwd: ws }, steer(m) { steers.push(m); } };
        handlers["session/event"](agent.session, { type: "turn/start", turn: 1 });
        handlers["session/event"](agent.session, { type: "tool/call", turn: 1, data: { name: "edit" } });
        handlers["session/event"](agent.session, { type: "assistant/message", turn: 1, data: { message: { content: [{ type: "text", text }] } } });
        await handlers["agent/turn-stopping"]({ agent, turn: 1 });
        return steers.length;
      };
      ok("R14 P3-3 'haven't fixed' + 澄清问句跳过交付门",
        (await runMsg("s-neg-1", "I haven't fixed the race yet — should I change the lock strategy?")) === 0);
      ok("R14 P3-3 'not fixed' + 等待确认跳过交付门",
        (await runMsg("s-neg-2", "This issue is not fixed. Please confirm which fallback you want.")) === 0);
      ok("R14 P3-3 'not yet fixed' + 问句跳过交付门",
        (await runMsg("s-neg-3", "The parser is not yet fixed; want me to try option B?")) === 0);
      ok("R14 P3-3 'updated ... still failing' + 问句跳过交付门",
        (await runMsg("s-neg-4", "I updated the fixture, but the suite is still failing. Should I roll back?")) === 0);
      ok("R14 P3-3 含 'still failing' 但无提问/等待确认的回复仍触发交付门",
        (await runMsg("s-neg-5", "I updated the fixture, tests are still failing.")) === 1);

      // P3-3: duck-typed AbortSignal 在 addEventListener 期间同步变为 aborted=true 时立即中止并解绑监听
      let resolveCwdCalled = false;
      const raceHandlers = {};
      dg.apply({
        systemPrompt: { section: () => () => {} },
        effect: (fn) => fn(),
        on: (ev, fn) => { raceHandlers[ev] = fn; return () => {}; },
        get: (n) => (n === "workingDirectory" ? { async ensure() { resolveCwdCalled = true; return ws; } } : undefined),
      }, { enabled: true, scripts: [failScript], maxRounds: 2, timeoutMs: 10000 });
      const raceListeners = new Set();
      let raceRemoved = 0;
      const racingDuckSignal = {
        aborted: false,
        reason: new Error("raced abort"),
        addEventListener(type, fn) {
          if (type === "abort") {
            raceListeners.add(fn);
            this.aborted = true; // 模拟监听挂载窗口内已中止但未触发回调
          }
        },
        removeEventListener(type, fn) {
          if (type === "abort" && raceListeners.delete(fn)) raceRemoved += 1;
        },
      };
      const raceSteers = [];
      await raceHandlers["agent/turn-stopping"]({
        agent: { session: { id: "s-duck-race", cwd: ws }, steer(m) { raceSteers.push(m); } },
        turn: 1,
        signal: racingDuckSignal,
      });
      ok("R14 P3-3 鸭子类型 signal 在 addEventListener 后立刻 aborted 时中止且不泄漏监听",
        !resolveCwdCalled && raceSteers.length === 0 && raceRemoved === 1 && raceListeners.size === 0,
        JSON.stringify({ resolveCwdCalled, steers: raceSteers.length, raceRemoved, remaining: raceListeners.size }));

      // runScript 自身对 duck-typed signal 在 addEventListener 窗口内变为 aborted 的即时检查
      const runListeners = new Set();
      let runRemoved = 0;
      const slowScript = isWin ? "slow-race.ps1" : "slow-race.sh";
      writeFileSync(join(ws, slowScript), isWin ? "Start-Sleep -Seconds 6; exit 1\n" : "sleep 6; exit 1\n");
      const runRaceSignal = {
        aborted: false,
        addEventListener(type, fn) {
          if (type === "abort") {
            runListeners.add(fn);
            this.aborted = true;
          }
        },
        removeEventListener(type, fn) {
          if (type === "abort" && runListeners.delete(fn)) runRemoved += 1;
        },
      };
      const t0 = Date.now();
      const runRaceRes = await dg.__runScriptForTest(join(ws, slowScript), ws, 10000, runRaceSignal);
      const dtRace = Date.now() - t0;
      ok("R14 P3-3 runScript 挂载 duck signal 后立刻复检 aborted 并清理监听",
        runRaceRes.aborted === true && dtRace < 5000 && runRemoved >= 1 && runListeners.size === 0,
        JSON.stringify({ runRaceRes, dtRace, runRemoved, remaining: runListeners.size }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

// GATE：同一回合里其它停止监听器可能让模型继续编辑。
{
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "dg-same-turn-")));
  try {
    const handlers = {}, steers = [];
    const agent = { session: { id: "gate-same-turn", cwd }, steer: msg => steers.push(msg) };
    const script = process.platform === "win32" ? "verify.ps1" : "verify.sh";
    dg.apply({
      effect: fn => fn(), on: (event, fn) => { handlers[event] = fn; }, systemPrompt: { section() {} },
    }, { enabled: true, maxRounds: 2, scripts: [script] });
    const emit = (type, name) => handlers["session/event"](agent.session, { type, data: { turn: 1, name } });
    const stop = () => handlers["agent/turn-stopping"]({ agent, turn: 1 });
    emit("turn/start");
    emit("tool/call", "edit");
    writeFileSync(join(cwd, script), "exit 0\n");
    await stop();
    writeFileSync(join(cwd, script), "exit 7\n");
    await stop();
    ok("GATE 重复停止未新增变更时沿用上一次通过结果", steers.length === 0);
    emit("tool/ptc-dispatch-start", "edit");
    await stop();
    ok("GATE 同回合后续 PTC 编辑立即重验并反馈失败", steers.length === 1);
    emit("tool/call", "edit");
    await stop();
    await stop();
    ok("GATE 失败后允许立即重试且受每回合轮数限制", steers.length === 2);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

console.log(`delivery-gate: passed ${passed}, failed ${failed}`);
if (failed > 0) process.exit(1);
