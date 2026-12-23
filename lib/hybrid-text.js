// v3.5 / v3.5 balance 自适应混合工具架构（V37-Adaptive）与 R2b 显式并列工具纠错文案。
// 注意：纠错提示中禁止使用 JS 函数调用括号（如 skill({...})），防止 Flash 留在 run_code 内探测。

export const ptcOnlyInstruction = "`run_code` is the only tool you can call directly — a tool call naming any other tool fails. Reach every tool the SDK declares below from inside the program.";

export const instruction = "Use run_code for its SDK bindings. For a desktop task, first emit a direct tool call named `skill` (separate from `run_code`, with JSON arguments {\"name\":\"computer-use\"}) and read the entire result. If unavailable or incomplete, stop before desktop access. Then emit a direct tool call named `cua_run_code` (separate from `run_code`, with `description` and `code`). Only `cua_run_code` has `cua`. In every desktop turn, first call `cua_run_code` alone with `inspect(await cua.getCapabilities())` before any other desktop method. Stop if locked, unauthorized or denied. Use app.getWindows() to select the authorized window. Use the latest tree IDs. Observe after an action and before any retry. Answer from the first post-action observation for current state unless the user explicitly requests another check or a wait.";

export const directNote = "Windows 桌面任务须遵守已读的 computer-use 技能和权限。下一步直接发起名为 cua_run_code 的独立工具调用（与 run_code 并列，不是 run_code 里的函数），填写 description 和 code。普通 run_code 中没有 cua，也没有 tools.cua_run_code。每轮桌面任务都须先单独调用一次 cua_run_code 检查权限和锁屏（不要和 listApps 或 getApp 合并），参数示例\n{\"description\":\"检查权限和锁屏\",\"code\":\"var cap=await cua.getCapabilities(); inspect(cap.sessionLocked,cap.permissions,cap.platform)\"}\n确认未锁定且权限允许再继续。锁定、权限不足或拒绝时停止。cap.methods 只表示底层能力，listWindows 对应的 JS 方法是 app.getWindows()。桌面变量只保留在 cua_run_code 中。已确认打开的目标应用，可在 cua_run_code 的 code 中写\nvar app=await cua.getApp(\"应用名\"); var wins=await app.getWindows(); inspect(wins)\n选对窗口后写 var w=await app.getWindow(wins[i].windowId); inspect(await w.getAccessibilityTree())。文字足够就直接作答。需看图时写 inspect(await w.getScreenshot())。图片作为附件直接查看，纯文字日志为空也正常，无需用文件工具或脚本重读截图。仅在必要且允许时用 w.show() 后台还原，还原并截图后即可直接作答，无需尝试重新最小化。\n仅对已授权的变更用最新控件 ID 执行 await w.invoke(id)，随后重读界面。过期重取树和 ID。回执不明先查实际状态，已生效绝不重复。动作后读一次界面即可判断当前状态；仅在用户明确要求等待或多次复查时才继续观察，未要求等待时不要反复轮询，直接按当前状态作答。证据充分即按用户的格式交付，不额外附注。\n独立本地文件在普通 run_code 用 inspect(await tools.read({file_path:\"路径\"})) 或 inspect(await tools.read_image({file_path:\"路径\"}))。";

export const shortNote = "遵守已读的 computer-use 技能。桌面操作只用顶层工具 cua_run_code（description 和 code），与 run_code 分开，勿在 Promise.all 中混调。每轮首次桌面调用只执行 inspect(await cua.getCapabilities())，锁屏、权限不足或拒绝时停止。枚举窗口用 await app.getWindows()，选定窗口用 await app.getWindow(windowId)。";

export const cuePostSkill = "桌面操作请直接调用与 run_code 并列的 cua_run_code（参数为 description 和 code）。普通 run_code 中没有 cua 或 tools.cua_run_code，勿用 Promise.all 混调。若仍需桌面且已获授权，先单独检查权限和锁屏。已拒绝或锁屏就停。先确认已执行动作的结果，不要重复操作。";

export const cuePreSkill = "不要再调用 run_code，也不要在 run_code 里查找 cua、skill 或 tools.cua_run_code。skill 和 cua_run_code 都不是 run_code 内的 JS 函数，而是与 run_code 并列的独立工具，当前会话已提供它们，不要据此判断桌面或技能不可用。请先直接发起名为 skill 的工具调用（参数 JSON 为 {\"name\":\"computer-use\"}）完整阅读技能；读完后再直接发起名为 cua_run_code 的工具调用，先单独检查权限和锁屏。";

export const cueSkill = "不要再调用 run_code。skill 不是 run_code 内的 tools.skill，而是与 run_code 并列的独立工具，当前会话已提供该工具。请直接发起名为 skill 的工具调用（参数 JSON 为 {\"name\":\"...\"}），不要写 JS 代码。";

export const cueReverse = "cua_run_code 中只有桌面对象 cua，没有其他会话工具（tools）。请不要在 cua_run_code 或 run_code 中写 tools.skill。读取技能请直接发起名为 skill 的独立工具调用（参数 JSON 为 {\"name\":\"computer-use\"}）；文件读写、本地图片读取和命令执行请直接发起名为 run_code 的工具调用。";

export const cueListWindows = "在 cua_run_code 中，对已授权且正在运行的目标应用，先写 var app=await cua.getApp(\"应用名\")，再用 await app.getWindows() 列举窗口。cua.getWindows() 和 cua.listWindows() 均不可用。";

export const cueAwaitWindow = "app.getWindow(windowId) 返回 Promise。请先用 await app.getWindow(windowId) 取得窗口对象，再调用窗口方法。先核实已执行动作，避免重复操作。";

export const cueShell = "当前 run_code 的命令工具是 tools.fl_bash，参数为 command 和可选的 workdir。使用 Bash 语法，先确认上一步已完成哪些操作。";

export const shellHints = Object.freeze({
  'powershell-quoting': "fl_bash 中的 PowerShell 报错可能源于 Bash 提前展开了 $变量 或 $_。用外层单引号保护 -Command '...' 中的 PowerShell 变量。先核实已执行的操作，避免重复。",
  'native-path': "fl_bash 不会转换嵌入 Python 或 Node 源码的 /tmp/、/c/ 等路径。将路径作为独立命令行参数传入脚本，或在源码中使用 C:/... 格式的实际路径。",
});

export const cue = cuePostSkill;
