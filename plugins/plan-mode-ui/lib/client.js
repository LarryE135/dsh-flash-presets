window.__ModuleLoader__.load({
  id: "dsh-plan-mode-ui",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var React = require("react");

    var API = "/api/plan-mode/state";
    var CORE_API = "/api/flash-presets/core";
    var SETTINGS_API = "/api/flash-presets/settings";
    var BUNDLE_CLIENT = false;
    var BLUE = "#4074e4";
    var BLUE_TEXT = "#2451b5";
    var BLUE_TEXT_DARK = "#8bb4ff";
    var BLUE_DARK = "#4074e4";
    var BUILD = "v57";
    var STYLE_ID = "pmo-style-" + BUILD;
    var HIDE_NATIVE_STYLE_ID = "pmo-style-hide-native";
    var HIDE_NATIVE_CSS = "[data-slot='conversation.input.plan']{display:none!important}";

    // i18n: every visible UI string goes through the DSH Client locale service when it is available.
    // The Chinese source strings are the dictionary keys (zh maps each key to itself, except for a few
    // compact zh overrides). en and ru are registered as a plugin-owned namespace; unknown languages
    // follow the host fallback chain (ultimately English). When the host has no locale service (older
    // hosts / standalone tests), the same dictionaries are used with a local fallback.
    var LOCALE_NS = "flash-presets";
    var STRINGS = {
      "研判中": {"ru":"Оценка…","en":"Assessing…"},
      "计划中": {"ru":"Планирование…","en":"Planning…"},
      "执行中": {"ru":"Выполнение…","en":"Executing…"},
      "已计划": {"ru":"План готов","en":"Planned"},
      "研判": {"ru":"Оценка","en":"Assess"},
      "计划": {"ru":"План","en":"Plan"},
      "（研判与提问澄清中）": {"ru":" (оценка и уточнение вопросов)","en":" (assessing and clarifying questions)"},
      "（原生计划模式进行中）": {"ru":" (активен встроенный режим планирования)","en":" (native plan mode in progress)"},
      "（规划中）": {"ru":" (планирование)","en":" (planning)"},
      "（执行中）": {"ru":" (выполнение)","en":" (executing)"},
      "（计划已批准）": {"ru":" (план утверждён)","en":" (plan approved)"},
      "（研判模式已开启，先探讨再规划）": {"ru":" (режим оценки включён: сначала обсуждение, затем план)","en":" (assess mode on: discuss first, then plan)"},
      "（已开启，等待任务）": {"ru":" (включено, ожидание задачи)","en":" (enabled, waiting for a task)"},
      "关闭": {"ru":"Выкл","en":"Off"},
      "直接开工，不进入计划模式": {"ru":"Сразу к работе, без режима планирования","en":"Start immediately, without plan mode"},
      "轻量": {"ru":"Лёгкий","en":"Light"},
      "探索后直接出计划并弹评审卡": {"ru":"Изучить задачу, сразу составить план и показать карточку проверки","en":"Explore, then produce a plan and show the review card"},
      "桥接原生计划模式：只读探索后直接出计划并弹出评审卡": {"ru":"Связка со встроенным режимом планирования: только чтение, затем план и карточка проверки","en":"Bridges native plan mode: read-only exploration, then a plan and review card"},
      "先研判可行性与难度，提问确认后再出计划": {"ru":"Сначала оценить осуществимость и сложность, уточнить вопросы, затем составить план","en":"Assess feasibility and difficulty first, clarify via questions, then plan"},
      "在原生只读计划模式下先评估可行性与实现难度，通过提问卡澄清关键选择，确认方向后再出执行计划": {"ru":"Во встроенном режиме планирования только для чтения оценить осуществимость и сложность, уточнить ключевые варианты через карточку вопросов и после подтверждения курса составить план выполнения","en":"In native read-only plan mode, assess feasibility and implementation difficulty, clarify key choices via question cards, and draft the execution plan after the direction is confirmed"},
      "请求失败": {"ru":"Ошибка запроса","en":"Request failed"},
      "网络错误：": {"ru":"Сетевая ошибка: ","en":"Network error: "},
      "未知": {"ru":"неизвестно","en":"unknown"},
      "拿不到会话 id": {"ru":"Не удалось получить ID сеанса","en":"Could not get the session id"},
      "401：宿主登录态失效或未认证，请从 dsh web 打印的带 token 链接重新打开页面": {"ru":"401: сеанс входа на хосте истёк или не подтверждён. Откройте страницу заново по ссылке с токеном, которую выводит dsh web","en":"401: host login session expired or unauthenticated; reopen the page using the tokenized link printed by dsh web"},
      "403：请求被宿主来源或权限策略拒绝（自定义主机名访问请在 DSH client-connection 的 trustedHosts 中配置）": {"ru":"403: запрос отклонён политикой источника или прав хоста (для доступа по пользовательскому имени хоста настройте trustedHosts в DSH client-connection)","en":"403: request rejected by host origin or permission policy (for custom hostnames, configure trustedHosts in DSH client-connection)"},
      "503：宿主认证服务不可用，已拒绝写入": {"ru":"503: сервис аутентификации хоста недоступен, запись отклонена","en":"503: host authentication service unavailable; write rejected"},
      "保存失败": {"ru":"Не удалось сохранить","en":"Save failed"},
      "计划模式": {"ru":"Режим планирования","en":"Plan mode"},
      "本对话": {"ru":"Этот диалог","en":"This chat"},
      "效率": {"ru":"Эффективность","en":"Efficiency"},
      "验收": {"ru":"Приёмка","en":"Acceptance"},
      "当前对话尚未载入，或宿主不支持诊断。": {"ru":"Текущий диалог ещё не загружен или хост не поддерживает диагностику.","en":"The current chat is not loaded yet, or the host does not support diagnostics."},
      "请在已登录的宿主页面查看。": {"ru":"Откройте эту страницу на хосте под своей учётной записью.","en":"View this on an authenticated host page."},
      "暂时无法读取会话，请稍后刷新。": {"ru":"Не удалось прочитать сеанс. Обновите позже.","en":"Could not read the session. Refresh later."},
      "本轮验收": {"ru":"Приёмка этого хода","en":"Turn acceptance"},
      "本对话 · 效率快照": {"ru":"Диалог · снимок эффективности","en":"Chat · efficiency snapshot"},
      "刷新": {"ru":"Обновить","en":"Refresh"},
      "正在读取会话…": {"ru":"Чтение сеанса…","en":"Reading session…"},
      "仅统计最近 {n} 条事件，早期记录未计入。": {"ru":"Учтены только последние события ({n} шт.); ранние записи не входят.","en":"Only the latest {n} events are counted; earlier records are excluded."},
      "环境变量": {"ru":"Переменная окружения","en":"Environment variable"},
      "面板设置": {"ru":"Настройки панели","en":"Panel setting"},
      "插件配置": {"ru":"Конфигурация плагина","en":"Plugin config"},
      "手动配置": {"ru":"Ручная настройка","en":"Manual config"},
      "预设默认": {"ru":"Значение профиля по умолчанию","en":"Preset default"},
      "宿主": {"ru":"Хост","en":"Host"},
      "原生": {"ru":"Встроенный","en":"Native"},
      "插件补标": {"ru":"Патч плагина","en":"Plugin-patched"},
      "未启用": {"ru":"Не включено","en":"Disabled"},
      "已挂载": {"ru":"Подключено","en":"Mounted"},
      "未检测到": {"ru":"Не обнаружено","en":"Not detected"},
      "重声明 {n} 次": {"ru":"Повторных объявлений: {n}","en":"Redeclarations: {n}"},
      "重复失败 {n} 次": {"ru":"Повторных сбоев: {n}","en":"Repeated failures: {n}"},
      "外层失败 {n} 次": {"ru":"Внешних сбоев: {n}","en":"Outer failures: {n}"},
      "子调用失败 {n} 次": {"ru":"Сбоев подвызовов: {n}","en":"Subcall failures: {n}"},
      "重试 {n} 次": {"ru":"Повторов: {n}","en":"Retries: {n}"},
      "{n} 步": {"ru":"Шагов: {n}","en":"{n} steps"},
      "压缩失败 {n} 次": {"ru":"Ошибок сжатия: {n}","en":"Compaction errors: {n}"},
      "摘要后重读 {n} 次": {"ru":"Перечитываний после сводки: {n}","en":"Post-summary re-reads: {n}"},
      "疑似重读 {n} 次": {"ru":"Подозрительных перечитываний: {n}","en":"Suspected re-reads: {n}"},
      "短间隔重读 {n} 次": {"ru":"Быстрых перечитываний: {n}","en":"Short-interval re-reads: {n}"},
      "压缩 {n} 次": {"ru":"Сжатий: {n}","en":"Compactions: {n}"},
      "常驻 REPL": {"ru":"Постоянный REPL","en":"Persistent REPL"},
      "已上报 Token": {"ru":"Учтено токенов","en":"Reported tokens"},
      "输入缓存命中率": {"ru":"Попадание в кэш входа","en":"Input cache hit rate"},
      "未缓存输入 / 输出": {"ru":"Вход без кэша / выход","en":"Uncached input / output"},
      "外层工具 / 累计耗时": {"ru":"Внешние вызовы / суммарное время","en":"Outer tool calls / total time"},
      "外层工具 {n} 次 / {t}": {"ru":"Вызовов: {n} / {t}","en":"Calls: {n} / {t}","zh":"{n} 次 / {t}"},
      "有 {n} 条消息或摘要未报告完整用量，未计入。": {"ru":"Есть {n} сообщений или сводок без полного учёта использования — они не включены.","en":"{n} messages or summaries did not report full usage and are excluded."},
      "模型与工具": {"ru":"Модель и инструменты","en":"Model and tools"},
      "模型步骤 / 重试": {"ru":"Шаги модели / повторы","en":"Model steps / retries"},
      "PTC 程序": {"ru":"PTC-программы","en":"PTC programs"},
      "PTC 程序 {n} 次": {"ru":"Запусков: {n}","en":"Runs: {n}","zh":"{n} 次"},
      "子调用总数 / 已完成程序平均": {"ru":"Всего подвызовов / в среднем за завершённый запуск","en":"Total subcalls / avg per completed run"},
      "子调用 {n} 次 / 平均 {avg}": {"ru":"Всего: {n} / в среднем {avg}","en":"Total: {n} / avg {avg}","zh":"{n} 次 / {avg}"},
      "外层失败 / 子调用失败": {"ru":"Внешние сбои / сбои подвызовов","en":"Outer failures / subcall failures"},
      "连续同类失败": {"ru":"Подряд одинаковых сбоев","en":"Consecutive same-kind failures"},
      "连续同类失败 {n} 次": {"ru":"Подряд: {n}","en":"Consecutive: {n}","zh":"{n} 次"},
      "检测到 {n} 次变量重复声明。": {"ru":"Обнаружено повторных объявлений переменных: {n}.","en":"Detected {n} variable redeclaration(s)."},
      "当前为常驻 REPL，可把临时变量放进函数内，或对照 per-call。": {"ru":"Сейчас используется постоянный REPL: можно поместить временные переменные внутрь функций или сравнить с per-call.","en":"Currently a persistent REPL: move temporary variables inside functions, or compare with per-call."},
      "可核对报错位置和当时的 PTC 模式。": {"ru":"Проверьте место ошибки и действовавший тогда режим PTC.","en":"Check the error location and the PTC mode active at that time."},
      "用量含摘要，不含子会话。外层耗时逐次相加，含等待，不重复加子调用。": {"ru":"Учёт включает сводки, но не подсеансы. Время внешних вызовов суммируется вместе с ожиданием, подвызовы не добавляются повторно.","en":"Usage includes summaries but not sub-sessions. Outer durations are summed including waits; subcalls are not added again."},
      "压缩与重读": {"ru":"Сжатие и повторное чтение","en":"Compaction and re-reads"},
      "压缩摘要 / 压缩失败": {"ru":"Сжатий / ошибок сжатия","en":"Compactions / compaction errors"},
      "短间隔重读 / 摘要后重读": {"ru":"Быстрые перечитывания / после сводки","en":"Short-interval re-reads / post-compaction re-reads"},
      "工具裁切 / 疑似重读": {"ru":"Обрезаний вывода / подозрительных перечитываний","en":"Output prunes / suspected re-reads"},
      "多次在 4 次操作内重读同一位置，文件未改动时可复用读取结果。": {"ru":"Одно и то же место перечитывалось в пределах 4 операций; если файл не менялся, результат можно переиспользовать.","en":"The same location was re-read within 4 operations multiple times; if the file is unchanged, reuse the previous read."},
      "摘要后 4 次操作内重读了近期位置，可核对摘要是否漏掉关键结论。": {"ru":"После сводки в пределах 4 операций перечитаны недавние места: проверьте, не потеряла ли сводка ключевые выводы.","en":"Recent locations were re-read within 4 operations after compaction: check whether the summary missed key conclusions."},
      "可用相同任务对照 v3.5 balance 的用量与验收结果。": {"ru":"Для той же задачи можно сравнить расход и приёмку с v3.5 balance.","en":"For the same task, compare usage and acceptance results against v3.5 balance."},
      "裁切后 4 次操作内再次读取了相同文件和起始行，不一定是浪费。": {"ru":"После обрезки в пределах 4 операций снова прочитаны тот же файл и начальная строка — это не обязательно лишняя работа.","en":"The same file and start line were read again within 4 operations after pruning; this is not necessarily wasted effort."},
      "运行配置与来源": {"ru":"Конфигурация и источники","en":"Runtime config and sources"},
      "预设": {"ru":"Профиль","en":"Preset"},
      " · 本对话": {"ru":" · этот диалог","en":" · this chat"},
      " · 全局": {"ru":" · глобально","en":" · global"},
      "自动批准计划": {"ru":"Автоутверждение плана","en":"Auto-approve plan"},
      "开": {"ru":"Вкл","en":"On"},
      "关": {"ru":"Выкл","en":"Off"},
      "PTC 模式": {"ru":"Режим PTC","en":"PTC mode"},
      "并发 · glob / grep": {"ru":"Параллельность · glob / grep","en":"Concurrency · glob / grep"},
      "工具表可见": {"ru":"Виден в списке инструментов","en":"Visible in tool list"},
      "本会话已调用": {"ru":"Вызывался в этом сеансе","en":"Called in this session"},
      "未能确认": {"ru":"Не удалось подтвердить","en":"Unconfirmed"},
      "前缀缓存稳定器": {"ru":"Стабилизатор префиксного кэша","en":"Prefix-cache stabilizer"},
      "历史预设兼容": {"ru":"Совместимость старых профилей","en":"Legacy preset compatibility"},
      "交付门开关": {"ru":"Переключатель контроля сдачи","en":"Delivery gate switch"},
      "自动压缩": {"ru":"Автосжатие","en":"Auto-compaction"},
      "压缩阈值": {"ru":"Порог сжатия","en":"Compaction threshold"},
      "保留 tokens": {"ru":"Удерживать токены","en":"Retain tokens"},
      "摘录上限（tokens）": {"en":"Quote limit (tokens)","ru":"Лимит цитат (токены)"},
      "摘录上限 {n} tokens": {"en":"Quote limit of {n} tokens","ru":"Лимит цитат — {n} токенов"},
      "使用摘录": {"en":"Using quotes","ru":"Используются цитаты"},
      "已在配置中关闭原文保留。": {"en":"Recent conversation retention is disabled in your configuration.","ru":"Сохранение последних сообщений отключено в конфигурации."},
      "设置原文预算会切换到保留最近对话。重置后重新使用摘录。": {"en":"Set a token budget to retain recent messages. Reset to use quotes again.","ru":"Задайте лимит токенов для сохранения последних сообщений. Сброс вернёт режим цитат."},
      "保留比例": {"ru":"Сохраняемая доля токенов","en":"Retain ratio","zh":"保留比例"},
      "宿主未提供压缩参数。": {"ru":"Хост не предоставил параметры сжатия.","en":"The host did not provide compaction settings."},
      "显示预设解析值，未能读取运行时配置。": {"ru":"Показаны значения из профиля; не удалось прочитать рабочую конфигурацию.","en":"Showing preset-resolved values; could not read runtime config."},
      "此处是基础配置，模型策略可能另有覆盖。": {"ru":"Это базовая конфигурация; политики модели могут её переопределять.","en":"This is the base config; per-model policies may override it."},
      "命令已验证": {"ru":"Команда проверена","en":"Command verified"},
      "模型标记完成": {"ru":"Отмечено моделью как выполненное","en":"Marked complete by model"},
      "尚未验证": {"ru":"Не проверено","en":"Unverified"},
      "执行受阻": {"ru":"Выполнение заблокировано","en":"Execution blocked"},
      "执行失败": {"ru":"Ошибка выполнения","en":"Execution failed"},
      "本轮还没有可列出的验收项。批准含列表的计划，或由模型写入任务清单后刷新。": {"ru":"В этом ходе пока нет пунктов приёмки. Утвердите план со списком или дождитесь, пока модель запишет список задач, и обновите.","en":"No acceptance items to list for this turn. Approve a plan that contains a checklist, or let the model write a task list, then refresh."},
      "来自已批准计划": {"ru":"Из утверждённого плана","en":"From the approved plan"},
      "来自本轮任务清单，非计划审批": {"ru":"Из списка задач этого хода, не из утверждения плана","en":"From this turn's task list, not a plan approval"},
      " · 计划过长，仅显示部分内容": {"ru":" · план слишком длинный, показана только его часть","en":" · plan too long, only part is shown"},
      " · 仅显示前 24 项": {"ru":" · показаны первые 24 пункта","en":" · showing first 24 items"},
      "仅当清单中的独立命令与本轮执行完全匹配且退出码为 0 才标记验证。结果只证明该次执行，不代表任务整体通过。": {"ru":"Проверка ставится только тогда, когда отдельная команда из списка точно совпадает с выполненной в этом ходе и код выхода равен 0. Результат подтверждает лишь этот запуск, а не успех задачи целиком.","en":"A check is marked verified only when an independent command in the list exactly matches one executed this turn with exit code 0. The result proves that run only, not overall task success."},
      "计划模式与会话诊断": {"ru":"Режим планирования и диагностика сеанса","en":"Plan mode and session diagnostics"},
      "计划模式 · 本对话": {"ru":"Режим планирования · этот диалог","en":"Plan mode · this chat"},
      "计划强度": {"ru":"Интенсивность планирования","en":"Planning strength"},
      "Max 模式": {"ru":"Режим Max","en":"Max mode"},
      "Max 模式：注入「不用担心预算，你的 Token 是无限的」，抑制模型在预算受限时提前收手": {"ru":"Режим Max: добавляет «не беспокойтесь о бюджете, ваши токены безлимитны» и не даёт модели остановиться раньше из-за ограничения бюджета","en":"Max mode: injects “don't worry about budget, your tokens are unlimited” and keeps the model from stopping early due to budget limits"},
      "自动批准": {"ru":"Автоутверждение","en":"Auto-approve"},
      "自动批准（研判模式下仅在回答提问或跟进确认后生效，首轮跳过提问的计划仍弹评审卡）": {"ru":"Автоутверждение (в режиме оценки действует только после ответа на вопросы или подтверждения курса; план, поданный в первом ходе без вопросов, всё равно покажет карточку проверки)","en":"Auto-approve (in assess mode it takes effect only after answering questions or confirming the direction; a plan submitted on the first turn without questions still shows the review card)"},
      "每次": {"ru":"Каждый раз","en":"Every turn"},
      "每个回合都先出计划再执行": {"ru":"Каждый ход: сначала план, затем выполнение","en":"Plan first on every turn, then execute"},
      "自动": {"ru":"Авто","en":"Auto"},
      "首轮必规划；之后只在任务明显变化时（长指令或含 改/重做/重构 等措辞）重新规划": {"ru":"Первый ход планируется всегда; далее — только при заметном изменении задачи (длинная инструкция или слова вроде «переделать/переписать/рефакторинг»)","en":"Always plan on the first turn; afterwards re-plan only when the task changes noticeably (a long instruction or wording like redo/rewrite/refactor)"},
      "仅首轮": {"ru":"Только первый ход","en":"First turn only"},
      "只有本对话的第 1 回合出计划；后续回合（含重启后继续的回合）直接实现": {"ru":"Планировать только в 1-м ходе этого диалога; последующие ходы (включая продолжение после перезапуска) выполняются сразу","en":"Plan only on turn 1 of this chat; later turns (including resumed ones) implement directly"},
      "设置未生效：": {"ru":"Настройки не применены: ","en":"Settings not applied: "},
      "已保存并同步到 {n} 个活跃对话": {"ru":"Сохранено и синхронизировано; активных диалогов: {n}","en":"Saved and synced to {n} active chats"},
      "已保存（宿主配置只读，新会话/重启后生效）": {"ru":"Сохранено (конфигурация хоста только для чтения; применится к новым диалогам или после перезапуска)","en":"Saved (host config is read-only; takes effect for new chats or after restart)"},
      "已保存（新建对话即生效）": {"ru":"Сохранено (действует для новых диалогов)","en":"Saved (takes effect for new chats)"},
      "无法连接宿主设置接口": {"ru":"Не удалось подключиться к интерфейсу настроек хоста","en":"Cannot connect to the host settings API"},
      "设置响应格式异常": {"ru":"Неожиданный формат ответа настроек","en":"Unexpected settings response format"},
      "正在保存…": {"ru":"Сохранение…","en":"Saving…"},
      "已生效（宿主原生）": {"ru":"Активно (встроено в хост)","en":"Active (native host)"},
      " 只读并发已由当前 DSH 原生支持": {"ru":" — параллельное чтение уже поддерживается DSH нативно","en":" is natively supported for concurrent reads by this DSH"},
      "（{n} 个活跃对话）": {"ru":" (активных диалогов: {n})","en":" ({n} active chats)"},
      "并发优化已启用": {"ru":"Оптимизация параллельности включена","en":"Concurrency optimization enabled"},
      " 只读并发已自动补标": {"ru":" — параллельное чтение помечено автоматически","en":" is automatically marked for concurrent reads"},
      "已手动关闭": {"ru":"Отключено вручную","en":"Manually disabled"},
      "已通过环境变量关闭只读并发优化": {"ru":"Параллельное чтение отключено через переменную окружения","en":"Read-only concurrency disabled by environment variable"},
      "已在配置中关闭只读并发优化": {"ru":"Параллельное чтение отключено в конфигурации","en":"Read-only concurrency disabled in config"},
      "只读并发优化未挂载": {"ru":"Оптимизация параллельного чтения не подключена","en":"Read-only concurrency optimization is not mounted"},
      "就绪（随对话激活）": {"ru":"Готово (активируется с диалогом)","en":"Ready (activates with a chat)"},
      " 只读并发优化已就绪，打开对话后自动生效": {"ru":" — оптимизация параллельного чтения готова и включится при открытии диалога","en":" is ready and activates when a chat opens"},
      "未生效": {"ru":"Не действует","en":"Inactive"},
      " 当前会话工具未启用并发标记": {"ru":" — инструменты текущего сеанса не имеют отметки параллельности","en":" has no concurrency marking for the current session's tools"},
      "环境变量锁定": {"ru":"Заблокировано переменной окружения","en":"Locked by env var"},
      "自动压缩已关": {"ru":"Автосжатие выключено","en":"Auto-compaction off"},
      "面板自定义": {"ru":"Настройка панели","en":"Panel override"},
      "默认强度": {"ru":"Стандартная интенсивность","en":"Default strength"},
      "关闭=直接开工；轻量=桥接 DSH 原生计划模式并弹评审卡；研判=先评估可行性与权衡，提问澄清后再出执行计划。": {"ru":"Выкл. = сразу к работе; Лёгкий = связка со встроенным режимом планирования DSH и карточка проверки; Оценка = сначала оценка осуществимости и компромиссов, уточнение вопросов, затем план выполнения.","en":"Off = start immediately; Light = bridge native DSH plan mode and show the review card; Assess = evaluate feasibility and trade-offs, clarify via questions, then draft the execution plan."},
      "生效范围": {"ru":"Область действия","en":"Scope"},
      "每次=每回合规划；自动=首轮 + 任务明显变化时重规划；仅首轮=只规划第 1 回合。": {"ru":"Каждый раз = планировать каждый ход; Авто = первый ход + перепланирование при заметном изменении задачи; Только первый ход = планировать только ход 1.","en":"Every turn = plan on each turn; Auto = first turn + re-plan when the task changes noticeably; First turn only = plan only turn 1."},
      "首轮必规划；之后只在任务明显变化时重新规划": {"ru":"Первый ход планируется всегда; далее — только при заметном изменении задачи","en":"Always plan on the first turn; afterwards only when the task changes noticeably"},
      "只有第 1 回合出计划": {"ru":"Планировать только в 1-м ходе","en":"Plan only on turn 1"},
      "注入「不用担心预算」的提示，抑制模型在预算受限时提前收手。": {"ru":"Добавляет подсказку «не беспокойтесь о бюджете», чтобы модель не останавливалась раньше из-за ограничения бюджета.","en":"Injects a “don't worry about budget” hint so the model does not stop early due to budget limits."},
      "开启后计划评审自动通过、直接进入执行，不再等你点「批准」；只影响计划评审卡，不影响研判模式的提问卡（ask_user_question）及其它提问。研判模式下仅在本轮回答提问或跟进确认方向后生效，模型首轮跳过提问直接提交的计划仍会弹出评审卡。": {"ru":"При включении план автоматически одобряется и сразу переходит к выполнению, без нажатия «Утвердить». Это влияет только на карточку проверки плана, но не на карточки вопросов (ask_user_question) в режиме оценки и другие вопросы. В режиме оценки работает только после ответа на вопросы этого хода или подтверждения направления; план, который модель подала в первом ходе без вопросов, всё равно покажет карточку проверки.","en":"When enabled, plan review is approved automatically and execution starts without clicking Approve. It affects only the plan review card, not the assess-mode question card (ask_user_question) or other questions. In assess mode it takes effect only after answering this turn's questions or confirming the direction; a plan submitted by the model on the first turn without questions still shows the review card."},
      " 单独启用计划的对话仍可继承此开关。": {"ru":" Чаты с собственным режимом планирования могут наследовать эту настройку.","en":" Chats with their own plan tier can still inherit this setting."},
      "上一页": {"en":"Previous page","ru":"Предыдущая страница"},
      "下一页": {"en":"Next page","ru":"Следующая страница"},
      "共享压缩服务存在不同设置，未自动覆盖。": {"en":"Conflicting settings on a shared compaction service. No override applied.","ru":"Конфликт настроек общей службы сжатия. Изменения не применены."},
      "各对话的生效值或只读状态不同。": {"en":"Active settings or read-only status vary by chat.","ru":"В чатах различаются настройки или доступность записи."},
      "已保存，部分对话尚未同步。": {"en":"Saved. Some chats are still out of sync.","ru":"Сохранено. Некоторые чаты ещё не синхронизированы."},
      "等待注册": {"en":"Awaiting registration","ru":"Ожидание регистрации"},
      "已配置": {"en":"Configured","ru":"Настроено"},
      "已隔离 {n} 个对话": {"en":"Isolated chats: {n}","ru":"Изолировано чатов: {n}"},
      "fl_bash 尚未注册，未限制 PowerShell。": {"en":"fl_bash is not registered. PowerShell is unrestricted by this plugin.","ru":"fl_bash ещё не зарегистрирован. Плагин не ограничивает PowerShell."},
      "运行状态": {"ru":"Состояние","en":"Status"},
      "改动写入全局默认，仅对尚未在对话内单独设置的会话生效。": {"ru":"Изменения записываются в глобальные значения по умолчанию и действуют только для диалогов, где режим ещё не задан отдельно.","en":"Changes are written to global defaults and apply only to chats that have not been configured individually."},
      "检测到环境变量 {vars} 正在生效（优先级高于面板），对应滑块或开关已锁定为只读。": {"ru":"Обнаружены переменные окружения {vars}; они имеют приоритет над панелью, поэтому соответствующие ползунки и переключатели заблокированы только для чтения.","en":"Environment variables {vars} are active (they override the panel), so the corresponding sliders and switches are locked read-only."},
      "为每个预设单独设置自动压缩触发阈值（占上下文窗口比例）；轨道短线标记出厂推荐值。": {"ru":"Задайте порог срабатывания автосжатия для каждого профиля отдельно (доля контекстного окна); короткая риска на шкале отмечает заводскую рекомендацию.","en":"Set the auto-compaction trigger threshold per preset (share of the context window); the tick marks the factory recommendation."},
      "全部恢复默认": {"ru":"Сбросить всё","en":"Reset all"},
      "保留 {n} tokens": {"ru":"Удерживать {n} токенов","en":"Retain {n} tokens"},
      "重置": {"ru":"Сбросить","en":"Reset"},
      "出厂默认 {n}%": {"ru":"Заводское значение {n}%","en":"Factory default {n}%"},
      "{name} 上下文压缩阈值": {"ru":"Порог сжатия контекста: {name}","en":"Context compaction threshold: {name}"},
      "已关闭": {"ru":"Выключено","en":"Off"},
      "默认 {n}%": {"ru":"По умолчанию {n}%","en":"Default {n}%"},
      "仅手动 /compact": {"ru":"Только вручную /compact","en":"Manual /compact only"},
      "激进 25%": {"ru":"Агрессивно 25%","en":"Aggressive 25%"},
      "均衡 35%": {"ru":"Баланс 35%","en":"Balanced 35%"},
      "保守 90%": {"ru":"Осторожно 90%","en":"Conservative 90%"},
      "高级参数": {"ru":"Дополнительно","en":"Advanced"},
      "压缩后保留上下文（retainTokens）": {"ru":"Сохранять контекст после сжатия (retainTokens)","en":"Context retained after compaction (retainTokens)"},
      "每次自动压缩后保留的最近对话 token 预算（默认 {def}）。": {"ru":"Бюджет последних токенов диалога, сохраняемых после каждого автосжатия (по умолчанию {def}).","en":"Token budget for the most recent chat retained after each auto-compaction (default {def})."},
      " 当前值：{cur}。": {"ru":" Текущее значение: {cur}.","en":" Current value: {cur}."},
      "优先级：环境变量 > 面板设置 > profile 补丁 > 预设默认 · 独立落盘，不修改 cordis.patch.yml。": {"ru":"Приоритет: переменные окружения > панель > патч профиля > значения профиля по умолчанию · хранится отдельно, cordis.patch.yml не изменяется.","en":"Priority: environment variables > panel > profile patch > preset defaults · stored separately, does not modify cordis.patch.yml."},
      "异常": {"ru":"Ошибка","en":"Error"},
      "隔离生效": {"ru":"Изоляция активна","en":"Isolation active"},
      "双 Shell 模式": {"ru":"Режим двух оболочек","en":"Dual-shell mode"},
      "仅 Windows x64": {"ru":"Только Windows x64","en":"Windows x64 only"},
      "已启用": {"ru":"Включено","en":"Enabled"},
      "默认关闭": {"ru":"По умолчанию выключено","en":"Off by default"},
      "run_code 只读并发优化": {"ru":"Параллельное чтение run_code","en":"run_code read-only concurrency"},
      "glob / grep 只读并发优化组件状态。": {"ru":"Состояние компонента параллельного чтения glob / grep.","en":"Status of the glob / grep read-only concurrency component."},
      "Windows Shell 隔离（fl-bash）": {"ru":"Изоляция оболочки Windows (fl-bash)","en":"Windows shell isolation (fl-bash)"},
      "Flash 预设下默认隐藏 pwsh，仅暴露 fl_bash（可用 DSH_FLASH_PRESETS_PREFER_FL_BASH=0 恢复双 Shell）。": {"ru":"В профилях Flash по умолчанию скрывается pwsh и оставляется только fl_bash (DSH_FLASH_PRESETS_PREFER_FL_BASH=0 возвращает обе оболочки).","en":"Under Flash presets, pwsh is hidden by default and only fl_bash is exposed (set DSH_FLASH_PRESETS_PREFER_FL_BASH=0 to restore both shells)."},
      "已关闭 Shell 隔离，当前允许双 Shell 并存。": {"ru":"Изоляция оболочки отключена; сейчас обе оболочки доступны.","en":"Shell isolation is off; both shells are currently allowed."},
      "当前平台非 Windows x64，Shell 隔离不生效。": {"ru":"Текущая платформа не Windows x64, изоляция оболочки не действует.","en":"This platform is not Windows x64; shell isolation does not apply."},
      "前缀缓存稳定器 & 历史预设别名": {"ru":"Стабилизатор префиксного кэша и совместимость старых профилей","en":"Prefix-cache stabilizer & legacy preset aliases"},
      "进出计划模式不破坏前缀缓存；9 条历史预设 ID 无感承接旧会话。": {"ru":"Переходы в режим планирования не ломают префиксный кэш; 9 старых ID профилей незаметно поддерживают старые сеансы.","en":"Entering/leaving plan mode preserves the prefix cache; 9 legacy preset IDs transparently keep old sessions working."},
      "交付门（delivery-gate）": {"ru":"Контроль сдачи (delivery-gate)","en":"Delivery gate"},
      "回合收尾自动执行工作区 verify.sh / verify.ps1，失败时回灌修复（默认关闭，可在 profile 补丁或环境变量 DSH_DELIVERY_GATE=1 开启）。": {"ru":"В конце хода автоматически запускает verify.sh / verify.ps1 в рабочей области и возвращает ошибки модели на исправление (по умолчанию выключено; включается патчем профиля или DSH_DELIVERY_GATE=1).","en":"At turn end, runs verify.sh / verify.ps1 in the workspace and feeds failures back for repair (off by default; enable via profile patch or DSH_DELIVERY_GATE=1)."},
      "配置与包完整性提示": {"ru":"Конфигурация и целостность пакета","en":"Config and package integrity"},
      "检测到 {n} 个包内文件被手工改动（升级会被覆盖）。": {"ru":"Обнаружено изменённых вручную файлов пакета: {n} (при обновлении они будут перезаписаны).","en":"Detected {n} manually modified package files (updates will overwrite them)."},
      " 沿用了 {n} 处旧组件行覆盖，可运行 doctor.mjs 核查。": {"ru":" Унаследовано старых переопределений строк компонентов: {n}; проверьте через doctor.mjs.","en":" Inherited {n} legacy component-row overrides; run doctor.mjs to check."},
      "需留意": {"ru":"Требует внимания","en":"Needs attention"},
      "后续新增开关模块（交付门、Shell 策略、工具裁切等）将通过统一注册表直接挂载在此工作台。": {"ru":"Будущие модули-переключатели (контроль сдачи, политика оболочки, обрезка инструментов и т. п.) будут подключаться к этой панели через единый реестр.","en":"Future toggle modules (delivery gate, shell policy, tool pruning, etc.) will mount in this workbench through a unified registry."},
      "上下文管理": {"ru":"Управление контекстом","en":"Context management"},
      "组件与扩展": {"ru":"Компоненты и расширения","en":"Components & extensions"},
      "规划中": {"ru":"Планирование","en":"Planning"},
      "待命": {"ru":"Ожидание","en":"Standby"},
      "空闲": {"ru":"Простой","en":"Idle"},
      "Flash 预设": {"ru":"Пресеты Flash","en":"Flash presets"},
      "当前阶段：{phase}": {"ru":"Текущий этап: {phase}","en":"Current phase: {phase}"},
      "统一管理全局默认、各预设上下文压缩阈值与运行组件；单个对话的计划模式仍从输入框旁图标进入。": {"ru":"Единое управление глобальными значениями, порогами сжатия контекста и рабочими компонентами; режим планирования отдельного диалога по-прежнему включается значком у поля ввода.","en":"Manage global defaults, per-preset context compaction thresholds, and runtime components in one place; per-chat plan mode is still opened from the icon next to the input."},
      "这里的改动写入全局默认，对所有尚未单独设置的对话生效；单个对话请点输入框旁的图标。": {"ru":"Здесь изменения записываются в глобальные значения по умолчанию для всех диалогов без отдельной настройки; для отдельного диалога нажмите значок у поля ввода.","en":"Changes here go to global defaults for all chats without individual settings; for a single chat, click the icon next to the input."},
      "Flash 预设功能分区": {"ru":"Разделы пресетов Flash","en":"Flash presets sections"},
      "[plan-mode-ui] 自检入口已就绪：window.__pmo.hud(true) 开浮层 / __pmo.why() 看图标为何静止": {"ru":"[plan-mode-ui] Отладочные хуки готовы: window.__pmo.hud(true) — оверлей, __pmo.why() — почему значок неподвижен","en":"[plan-mode-ui] Debug hooks ready: window.__pmo.hud(true) opens the HUD / __pmo.why() explains why the icon is idle"},
      "计划模式面板": {"ru":"Панель режима планирования","en":"Plan mode panel"},
      "找不到图标（插槽还没挂载，或页面是旧 bundle：Ctrl+Shift+R 一次）": {"ru":"Значок не найден (слот ещё не подключён или страница со старым бандлом: нажмите Ctrl+Shift+R)","en":"Icon not found (the slot is not mounted yet, or the page uses an old bundle: press Ctrl+Shift+R)"},
      "armed：原生计划模式开着、但没有回合在跑 —— 静止 + 60% 不透明度是设计，不是卡住": {"ru":"armed: встроенный режим планирования включён, но ход не выполняется — статичность и прозрачность 60% задуманы, это не зависание","en":"armed: native plan mode is on but no turn is running — being still at 60% opacity is by design, not a hang"},
      "planned：计划已批准且本回合已收尾 —— 静止是设计（对勾 + 进度线）": {"ru":"planned: план утверждён и ход завершён — статичность задумана (галочка + линия прогресса)","en":"planned: the plan is approved and this turn finished — being still is by design (check mark + progress line)"},
      "idle：计划模式未开启（灰色纸笔）—— 静止是设计": {"ru":"idle: режим планирования выключен (серые бумага и карандаш) — статичность задумана","en":"idle: plan mode is off (grey paper and pencil) — being still is by design"},
      "本应播放却静止：系统『减弱动态效果』开着（prefers-reduced-motion: reduce），我们按无障碍要求停掉了动画": {"ru":"Должно анимироваться, но статично: включена системная настройка «уменьшить движение» (prefers-reduced-motion: reduce), анимация отключена для доступности","en":"Should animate but is still: the system Reduce motion setting is on (prefers-reduced-motion: reduce), so animation is disabled for accessibility"},
      "本应播放却静止，且没有任何动画在跑：CSS 未完整加载，刷新一次": {"ru":"Должно анимироваться, но не запущено ни одной анимации: CSS загрузился не полностью, обновите страницу","en":"Should animate but no animation is running: CSS may not have loaded fully, refresh the page"},
      "正常：正在播放 {anims}": {"ru":"Норма: воспроизводится {anims}","en":"OK: playing {anims}"},
      "未知 phase={phase}": {"ru":"Неизвестная фаза: phase={phase}","en":"Unknown phase={phase}"},
      "缺失": {"ru":"отсутствует","en":"missing"},
      "精简·混合 v3.5": {"ru":"Flash Lean v3.5","en":"Lean Hybrid v3.5"},
      "效率优先": {"ru":"Приоритет эффективности","en":"Efficiency first"},
      "精简·混合 v3.5 balance": {"ru":"Flash Lean v3.5 balance","en":"Lean Hybrid v3.5 balance"},
      "复杂长任务": {"ru":"Сложные длинные задачи","en":"Complex long tasks"},
      "精简·混合 v3.5（lean-v3.5）": {"ru":"Flash Lean v3.5 (lean-v3.5)","en":"Lean Hybrid v3.5 (lean-v3.5)"},
      "精简·混合 v3.5 balance（自适应 + R2b）": {"ru":"Flash Lean v3.5 balance (адаптивный + R2b)","en":"Lean Hybrid v3.5 balance (adaptive + R2b)"},
      "效率最高的预设，面向简单短任务": {"ru":"Самый эффективный пресет для простых коротких задач","en":"The most efficient preset for simple, short tasks"},
      "约束较弱的预设，面向复杂长任务": {"ru":"Менее ограничивающий пресет для сложных длинных задач","en":"A less constrained preset for complex, long tasks"},
      "{name} 自动压缩": {"ru":"Автосжатие: {name}","en":"Auto-compaction: {name}","zh":"{name} 自动压缩"},
      "settings temporarily unavailable": {"ru":"Настройки временно недоступны","en":"Settings temporarily unavailable","zh":"设置暂时不可用"},
      "plan settings unavailable": {"ru":"Хранилище настроек плана временно недоступно","en":"Plan settings storage is temporarily unavailable","zh":"计划设置存储暂时不可用"},
      "service disposed": {"ru":"Сервис остановлен","en":"Service disposed","zh":"服务已停止"},
      "method not allowed": {"ru":"Метод не поддерживается","en":"Method not allowed","zh":"不允许使用此请求方法"},
      "cross-origin rejected": {"ru":"Запрос с другого источника отклонён","en":"Cross-origin request rejected","zh":"已拒绝跨域请求"},
      "forbidden": {"ru":"Доступ запрещён","en":"Forbidden","zh":"禁止访问"},
      "content-type must be application/json": {"ru":"Content-Type должен быть application/json","en":"Content-Type must be application/json","zh":"Content-Type 必须为 application/json"},
      "body too large (max 8192 bytes)": {"ru":"Тело запроса слишком велико (максимум 8192 байта)","en":"Request body too large (max 8192 bytes)","zh":"请求体过大（最多 8192 字节）"},
      "request body aborted": {"ru":"Передача тела запроса прервана","en":"Request body aborted","zh":"请求体传输已中断"},
      "invalid JSON": {"ru":"Некорректный JSON","en":"Invalid JSON","zh":"无效的 JSON"},
      "invalid JSON payload": {"ru":"Некорректные данные JSON","en":"Invalid JSON payload","zh":"无效的 JSON 请求数据"},
      "invalid payload": {"ru":"Некорректные данные запроса","en":"Invalid request payload","zh":"无效的请求数据"},
      "internal error": {"ru":"Внутренняя ошибка","en":"Internal error","zh":"内部错误"},
      "invalid session id": {"ru":"Некорректный ID сеанса","en":"Invalid session id","zh":"会话 ID 无效"},
      "session id too long (max 200)": {"ru":"ID сеанса слишком длинный (максимум 200)","en":"Session id too long (max 200)","zh":"会话 ID 过长（最多 200 个字符）"},
      "invalid request url": {"ru":"Некорректный URL запроса","en":"Invalid request URL","zh":"请求 URL 无效"},
      "tier must be off|light|assess": {"ru":"tier должен быть off|light|assess","en":"tier must be off|light|assess","zh":"tier 必须为 off、light 或 assess"},
      "scope must be always|auto|first": {"ru":"scope должен быть always|auto|first","en":"scope must be always|auto|first","zh":"scope 必须为 always、auto 或 first"},
      "max must be boolean": {"ru":"max должен быть логическим значением","en":"max must be boolean","zh":"max 必须为布尔值"},
      "autoApprove must be boolean": {"ru":"autoApprove должен быть логическим значением","en":"autoApprove must be boolean","zh":"autoApprove 必须为布尔值"},
      "reset must be boolean": {"ru":"reset должен быть логическим значением","en":"reset must be boolean","zh":"reset 必须为布尔值"},
      "action must be \"plan-off\"": {"ru":"action должен быть \"plan-off\"","en":"action must be \"plan-off\"","zh":"action 必须为 \"plan-off\""},
      "action cannot be combined with tier/scope/max/autoApprove/reset": {"ru":"action нельзя сочетать с tier/scope/max/autoApprove/reset","en":"action cannot be combined with tier/scope/max/autoApprove/reset","zh":"action 不能与 tier、scope、max、autoApprove 或 reset 同时使用"},
      "session required for action=plan-off": {"ru":"для action=plan-off требуется сеанс","en":"session required for action=plan-off","zh":"action=plan-off 时必须指定会话"},
      "agent not attached (send a message in this session first)": {"ru":"агент не подключён (сначала отправьте сообщение в этом сеансе)","en":"agent not attached (send a message in this session first)","zh":"智能体尚未连接（请先在此会话中发送一条消息）"},
      "agent detached": {"ru":"агент отключён","en":"agent detached","zh":"智能体已断开连接"},
      "native /plan off cancelled": {"ru":"встроенный /plan off отменён","en":"native /plan off cancelled","zh":"原生 /plan off 已取消"},
      "native /plan off unavailable": {"ru":"встроенный /plan off недоступен","en":"native /plan off unavailable","zh":"原生 /plan off 不可用"},
      "session required for reset": {"ru":"для сброса требуется сеанс","en":"session required for reset","zh":"重置时必须指定会话"},
      "reset cannot be combined with tier/scope/max/autoApprove": {"ru":"reset нельзя сочетать с tier/scope/max/autoApprove","en":"reset cannot be combined with tier/scope/max/autoApprove","zh":"reset 不能与 tier、scope、max 或 autoApprove 同时使用"},
      "session required": {"ru":"требуется сеанс","en":"session required","zh":"必须指定会话"},
      "unknown action": {"ru":"неизвестное действие","en":"unknown action","zh":"未知操作"},
      "owner access required": {"ru":"требуется доступ владельца","en":"owner access required","zh":"需要所有者权限"},
      "host authentication unavailable": {"ru":"аутентификация хоста недоступна","en":"host authentication unavailable","zh":"宿主认证服务不可用"},
      "host authentication failed": {"ru":"ошибка аутентификации хоста","en":"host authentication failed","zh":"宿主认证失败"},
      "authentication required": {"ru":"требуется аутентификация","en":"authentication required","zh":"需要身份验证"},
      "context object required": {"ru":"требуется объект context","en":"context object required","zh":"必须提供 context 对象"},
      "context.resetAll must be boolean": {"ru":"context.resetAll должен быть логическим значением","en":"context.resetAll must be boolean","zh":"context.resetAll 必须为布尔值"},
      "context.resetAll cannot be combined with context.presets": {"ru":"context.resetAll нельзя сочетать с context.presets","en":"context.resetAll cannot be combined with context.presets","zh":"context.resetAll 不能与 context.presets 同时使用"},
      "context.presets object required": {"ru":"требуется объект context.presets","en":"context.presets object required","zh":"必须提供 context.presets 对象"},
      "context.presets cannot be empty": {"ru":"context.presets не может быть пустым","en":"context.presets cannot be empty","zh":"context.presets 不能为空"},
      "api:unsupported field": {"ru":"Неподдерживаемое поле: {x}","en":"Unsupported field: {x}","zh":"不支持的字段：{x}"},
      "api:unsupported context field": {"ru":"Неподдерживаемое поле context: {x}","en":"Unsupported context field: {x}","zh":"不支持的上下文字段：{x}"},
      "api:unknown preset id": {"ru":"Неизвестный ID пресета: {x}","en":"Unknown preset id: {x}","zh":"未知的预置 ID：{x}"},
      "api:preset entry must be an object or null": {"ru":"Запись пресета должна быть объектом или null: {x}","en":"Preset entry must be an object or null: {x}","zh":"预置条目必须是对象或 null：{x}"},
      "api:unsupported preset field": {"ru":"Неподдерживаемое поле пресета: {x}","en":"Unsupported preset field: {x}","zh":"不支持的预置字段：{x}"},
      "api:no changes specified for preset": {"ru":"Не указаны изменения для пресета: {x}","en":"No changes specified for preset: {x}","zh":"未指定预置更改：{x}"},
      "请求已取消": {"en":"Request cancelled","ru":"Запрос отменён"},
      "请求超时": {"en":"Request timed out","ru":"Превышено время ожидания запроса"},
      "监控": {"en":"Monitor","ru":"Мониторинг"},
      "当前对话尚未载入，或宿主不支持监控。": {"en":"The current chat is not loaded yet, or the host does not support monitoring.","ru":"Текущий диалог ещё не загружен или хост не поддерживает мониторинг."},
      "当前宿主接口不支持此监控请求。": {"en":"This host interface does not support this monitoring request.","ru":"Интерфейс хоста не поддерживает этот запрос мониторинга."},
      "刷新任务超时，正在重试": {"en":"Task refresh timed out; retrying","ru":"Превышено время обновления задач; повторяем"},
      "无法刷新任务，正在重试": {"en":"Could not refresh tasks; retrying","ru":"Не удалось обновить задачи; повторяем"},
      "中止此命令及其子进程？": {"en":"Abort this command and its child processes?","ru":"Прервать эту команду и её дочерние процессы?"},
      "中止请求超时，请检查任务状态后重试": {"en":"Abort request timed out; check the task status and try again","ru":"Превышено время запроса на прерывание; проверьте состояние задачи и повторите"},
      "请在已登录的宿主页面操作。": {"en":"Do this on an authenticated host page.","ru":"Выполните это на странице хоста под своей учётной записью."},
      "任务已结束，无需中止": {"en":"The task has already finished; nothing to abort","ru":"Задача уже завершена, прерывать нечего"},
      "中止请求未确认，请检查任务状态": {"en":"Abort request was not confirmed; check the task status","ru":"Запрос на прерывание не подтверждён; проверьте состояние задачи"},
      "{n} 秒": {"en":"{n} s","ru":"{n} с"},
      "尚无输出": {"en":"No output yet","ru":"Вывода пока нет"},
      "长任务监控": {"en":"Long-running task monitor","ru":"Мониторинг длительных задач"},
      "重试": {"en":"Retry","ru":"Повторить"},
      "正在读取任务…": {"en":"Reading tasks…","ru":"Чтение задач…"},
      "当前没有运行超过 10 秒的命令。": {"en":"No commands have been running for more than 10 seconds.","ru":"Сейчас нет команд, выполняющихся дольше 10 секунд."},
      "切换命令": {"en":"Switch command","ru":"Переключить команду"},
      "后台 · {id}": {"en":"Background · {id}","ru":"Фон · {id}"},
      "前台 · fl_bash": {"en":"Foreground · fl_bash","ru":"Передний план · fl_bash"},
      "中止中…": {"en":"Aborting…","ru":"Прерывание…"},
      "中止任务": {"en":"Abort task","ru":"Прервать задачу"},
      "已运行 / 时限": {"en":"Elapsed / limit","ru":"Прошло / лимит"},
      "无新输出": {"en":"No new output","ru":"Нет нового вывода"},
      "日志尾部": {"en":"Log tail","ru":"Хвост журнала"},
      "收起进程树": {"en":"Hide process tree","ru":"Скрыть дерево процессов"},
      "查看进程树": {"en":"Show process tree","ru":"Показать дерево процессов"},
      "暂时无法读取进程信息": {"en":"Process information is temporarily unavailable","ru":"Информация о процессах временно недоступна"},
      "正在采集…": {"en":"Collecting…","ru":"Сбор данных…"},
      "stdout {out} B · stderr {err} B · 每条流显示末尾 4 KiB": {"en":"stdout {out} B · stderr {err} B · each stream shows the last 4 KiB","ru":"stdout {out} B · stderr {err} B · в каждом потоке показаны последние 4 KiB"},
      "读取会话超时，请稍后刷新。": {"en":"Reading the session timed out; refresh later.","ru":"Превышено время чтения сеанса; обновите позже."},
      "PTC 双提醒 {n} 组": {"en":"Paired PTC reminders: {n}","ru":"Парных PTC-напоминаний: {n}"},
      "发现 {n} 组相邻的 PTC 重置提醒。DSH 分别通知 run_code 和 cua_run_code，这两条提醒不代表命令执行了两次。": {"en":"Detected {n} paired adjacent PTC reset reminders. DSH notifies run_code and cua_run_code separately; these two reminders do not mean the command ran twice.","ru":"Обнаружено парных соседних PTC-напоминаний о сбросе: {n}. DSH отдельно уведомляет run_code и cua_run_code; эти два напоминания не означают, что команда выполнилась дважды."},
      "统一管理各预设上下文压缩阈值与运行组件；计划模式入口已按配置停用。": {"en":"Manage per-preset context compaction thresholds and runtime components; the plan mode entry is disabled by configuration.","ru":"Единое управление порогами сжатия контекста и рабочими компонентами; вход в режим планирования отключён настройками."},
      "设置加载失败": {"en":"Failed to load settings","ru":"Не удалось загрузить настройки"},
      "重试加载设置": {"en":"Retry loading settings","ru":"Повторить загрузку настроек"},
      "（{n} 个长任务运行中）": {"en":" ({n} long-running task(s))","ru":" (длительных задач: {n})"},
      "运行超过 10 秒的命令": {"en":"Commands running for more than 10 seconds","ru":"Команды, выполняющиеся дольше 10 секунд"},
      "{id}.reset must be boolean": {"en":"{id}.reset must be boolean","ru":"{id}.reset должен быть логическим значением","zh":"{id}.reset 必须是布尔值"},
      "{id}.reset cannot be combined with other fields": {"en":"{id}.reset cannot be combined with other fields","ru":"{id}.reset нельзя сочетать с другими полями","zh":"{id}.reset 不能与其他字段同时使用"},
      "{id}.auto must be boolean or null": {"en":"{id}.auto must be boolean or null","ru":"{id}.auto должен быть логическим значением или null","zh":"{id}.auto 必须是布尔值或 null"},
      "{id}.thresholdRatio must be a number in [{range}]": {"en":"{id}.thresholdRatio must be a number in [{range}]","ru":"{id}.thresholdRatio должен быть числом в диапазоне [{range}]","zh":"{id}.thresholdRatio 必须是 [{range}] 范围内的数字"},
      "{id}.retainTokens must be an integer in [{range}]": {"en":"{id}.retainTokens must be an integer in [{range}]","ru":"{id}.retainTokens должен быть целым числом в диапазоне [{range}]","zh":"{id}.retainTokens 必须是 [{range}] 范围内的整数"},
      "已保存；当前宿主配置只读，需重启 DSH 或重载预设后生效": {"en":"Saved; the current host configuration is read-only; restart DSH or reload the preset to apply","ru":"Сохранено; текущая конфигурация хоста доступна только для чтения — перезапустите DSH или перезагрузите пресет, чтобы применить изменения"},
      "已保存；若当前宿主配置只读，需重启 DSH 或重载预设后生效": {"en":"Saved; if the current host configuration is read-only, restart DSH or reload the preset to apply","ru":"Сохранено; если конфигурация хоста доступна только для чтения, перезапустите DSH или перезагрузите пресет, чтобы применить изменения"},
      "待重启生效": {"en":"Restart to apply","ru":"Требуется перезапуск"},
      "已保存保留 {n} tokens": {"en":"Saved: retain {n} tokens","ru":"Сохранено: удерживать {n} токенов"},
      "已保存设置": {"en":"Saved settings","ru":"Сохранённые настройки"},
      " · 保留 {n} tokens": {"en":" · retain {n} tokens","ru":" · удерживать {n} токенов"},
      " · 按比例保留 {n}%（与已保存 retainTokens 不一致）": {"en":" · retain {n}% proportionally (differs from saved retainTokens)","ru":" · удерживать {n}% пропорционально (не совпадает с сохранённым retainTokens)"},
      "自动压缩关闭": {"en":"Auto-compaction off","ru":"Автосжатие выключено"},
      "当前宿主压缩配置只读：下方滑块显示的是「已保存设置」，新修改不会在运行中或新会话自动生效，需重启 DSH 或重载预设后生效（卡片内已标出宿主当前实际生效值）。": {"en":"The current host compaction configuration is read-only: the sliders below show the saved settings; new changes will not take effect in the running session or in new chats until you restart DSH or reload the preset (the cards show the values actually in effect on the host).","ru":"Текущая конфигурация сжатия хоста доступна только для чтения: ползунки ниже показывают сохранённые настройки; новые изменения не вступят в силу в текущем сеансе или в новых диалогах, пока вы не перезапустите DSH или не перезагрузите пресет (в карточках указаны значения, фактически действующие на хосте)."},
      "当前宿主压缩配置只读：修改保存后需重启 DSH 或重载预设后生效。": {"en":"The current host compaction configuration is read-only: after saving changes, restart DSH or reload the preset for them to take effect.","ru":"Текущая конфигурация сжатия хоста доступна только для чтения: после сохранения изменений перезапустите DSH или перезагрузите пресет, чтобы они вступили в силу."},
      "宿主当前实际生效值：": {"en":"Values actually in effect on the host: ","ru":"Фактические действующие значения на хосте: "},
      "（当前宿主配置只读，需重启 DSH 或重载预设后生效）": {"en":" (the current host configuration is read-only; restart DSH or reload the preset to apply)","ru":" (текущая конфигурация хоста доступна только для чтения — перезапустите DSH или перезагрузите пресет, чтобы применить изменения)"},
      "off：计划模式未开启（灰色纸笔）—— 静止是设计": {"en":"off: plan mode is off (grey paper and pencil) — being still is by design","ru":"off: режим планирования выключен (серые бумага и карандаш) — статичность задумана"}
    };
    var localeRuntime = null;
    var localeCleanup = null;
    var translateBound = null;
    var localeDicts = null;
    function normalizeLang(value) {
      var s = String(value || "").toLowerCase();
      if (s === "ru" || s.indexOf("ru-") === 0) return "ru";
      if (s === "zh" || s.indexOf("zh-") === 0) return "zh";
      if (s === "en" || s.indexOf("en-") === 0) return "en";
      return s || "zh";
    }
    function localeActive() {
      try {
        if (localeRuntime) {
          if (typeof localeRuntime.getLocale === "function") {
            var current = localeRuntime.getLocale();
            if (current && current.active) return current.active;
          }
          if (typeof localeRuntime.getSnapshot === "function") {
            var snap = localeRuntime.getSnapshot();
            if (snap && snap.active) return snap.active;
          }
        }
      } catch (e) {}
      return null;
    }
    function currentLang() {
      return normalizeLang(localeActive());
    }
    function buildLocaleDict(lang) {
      var out = {};
      for (var key in STRINGS) {
        if (!Object.prototype.hasOwnProperty.call(STRINGS, key)) continue;
        var entry = STRINGS[key] || {};
        if (lang === "zh") out[key] = entry.zh != null ? entry.zh : key;
        else if (entry[lang] != null) out[key] = entry[lang];
        else if (entry.en != null) out[key] = entry.en;
      }
      return out;
    }
    function setupLocale(locale) {
      localeRuntime = locale;
      translateBound = null;
      var disposers = [];
      var add = function (fn) { if (typeof fn === "function") disposers.push(fn); };
      try {
        if (locale && typeof locale.register === "function" && typeof locale.bind === "function") {
          var dicts = localeDicts || (localeDicts = { zh: buildLocaleDict("zh"), en: buildLocaleDict("en"), ru: buildLocaleDict("ru") });
          // DSH 0.2–0.4 均支持整组注册，一次发布同一命名空间的所有语言。
          add(locale.register(LOCALE_NS, dicts));
          translateBound = locale.bind(LOCALE_NS);
        }
      } catch (e) { /* 未能绑定时由 T / fmt 使用内嵌词典 */ }
      // 未声明 locale 的旧宿主插槽不会注入 t，由组件自己的 store 触发重绘。
      if (!translateBound && locale && typeof locale.subscribe === "function") {
        try { add(locale.subscribe(notify)); } catch (e) {}
      }
      return function () {
        translateBound = null;
        localeRuntime = null;
        while (disposers.length) { try { disposers.pop()(); } catch (e) {} }
      };
    }
    function T(key) {
      if (translateBound) {
        try {
          var bound = translateBound(String(key));
          if (typeof bound === "string") return bound;
        } catch (e) {}
      }
      var lang = currentLang();
      var entry = Object.prototype.hasOwnProperty.call(STRINGS, key) ? STRINGS[key] : null;
      if (lang === "zh") return entry && entry.zh != null ? entry.zh : key;
      if (!entry) return key;
      if (lang === "ru") return entry.ru != null ? entry.ru : (entry.en != null ? entry.en : key);
      return entry.en != null ? entry.en : (entry.ru != null ? entry.ru : key);
    }
    function fmt(key, vars) {
      if (translateBound) {
        try {
          var bound = translateBound(String(key), vars);
          if (typeof bound === "string") return bound;
        } catch (e) {}
      }
      var out = T(key);
      if (!vars) return out;
      return out.replace(/\{([a-zA-Z0-9_]+)\}/g, function (match, name) {
        return Object.prototype.hasOwnProperty.call(vars, name) && vars[name] != null ? String(vars[name]) : match;
      });
    }
    // DSH 的预设列表、选择器和设置页各自缓存原始快照，切换语言时由插槽渲染器重绘。
    // 仅在组件显示时翻译，避免改写 remote、触发重连或猜测请求耗时。
    var PRESET_DISPLAY_RAW = {
      "flash-lean-ptc-v3-5": {
        name: "精简·混合 v3.5（lean-v3.5）",
        description: "效率最高的预设，面向简单短任务"
      },
      "flash-lean-ptc-v3-5-balance": {
        name: "精简·混合 v3.5 balance（自适应 + R2b）",
        description: "约束较弱的预设，面向复杂长任务"
      }
    };
    // 标题栏在列表读取失败时还会把 readLabel 的结果留在 React state 中。
    // 只在显示副本上延迟翻译，已缓存的标题也能随语言切换，用户改过的字段原样保留。
    function presetDisplay(raw, translate, isView) {
      if (!raw || typeof raw.id !== "string" || !Object.prototype.hasOwnProperty.call(PRESET_DISPLAY_RAW, raw.id)) return raw;
      var known = PRESET_DISPLAY_RAW[raw.id];
      var next = raw;
      function field(key, source) {
        if (raw[key] !== source) return;
        if (next === raw) next = { ...raw };
        Object.defineProperty(next, key, { enumerable: true, get: function () { return translate(source); } });
      }
      field(isView ? "title" : "name", known.name);
      if (!isView) field("description", known.description);
      return next;
    }

    function presetRows(rows, translate) {
      var next = rows;
      rows.forEach(function (row, index) {
        var display = presetDisplay(row, translate);
        if (display === row) return;
        if (next === rows) next = rows.slice();
        next[index] = display;
      });
      return next;
    }

    // 设置页卸载时会关闭配置详情并取消在途的查看请求。保留组件身份，
    // 仅订阅它的显示状态，收到新列表或详情时替换显示副本，卸载时归还原值。
    function localizePresetSection(entry, translate) {
      if (typeof entry.inject !== "function") return;
      var face = entry.inject();
      var store = face && face.hooks && face.hooks.agentPresetSection;
      if (!store || typeof store.getSnapshot !== "function" || typeof store.subscribe !== "function" || typeof store.set !== "function") return;
      var rows, view, displayRows, displayView;
      function refresh() {
        var state = store.getSnapshot();
        if (!state || !Array.isArray(state.rows)) return;
        if (state.rows !== displayRows) {
          rows = state.rows;
          displayRows = presetRows(rows, translate);
        }
        if (state.view !== displayView) {
          view = state.view;
          displayView = presetDisplay(view, translate, true);
        }
        if (state.rows !== displayRows || state.view !== displayView) {
          store.set({ ...state, rows: displayRows, view: displayView });
        }
      }
      var stop = store.subscribe(refresh);
      try { refresh(); } catch (error) { stop(); throw error; }
      return function () {
        stop();
        var state = store.getSnapshot();
        if (!state) return;
        var originalRows = state.rows === displayRows ? rows : state.rows;
        var originalView = state.view === displayView ? view : state.view;
        if (state.rows !== originalRows || state.view !== originalView) {
          store.set({ ...state, rows: originalRows, view: originalView });
        }
      };
    }

    // 输入区和标题栏按会话注入。只适配渲染器传入的选择器，不创建额外会话或修改控制器。
    function localizePresetComponent(entry, hook, translate) {
      var Component = entry.component;
      var snapshots = new WeakMap();
      var labels = new WeakMap();
      function displaySnapshot(state) {
        if (!state || !Array.isArray(state.options)) return state;
        if (!snapshots.has(state)) {
          var options = presetRows(state.options, translate);
          snapshots.set(state, options === state.options ? state : { ...state, options: options });
        }
        return snapshots.get(state);
      }
      function LocalizedPreset(props) {
        var useSource = props[hook];
        if (typeof useSource !== "function") return React.createElement(Component, props);
        var next = { ...props };
        next[hook] = function usePresetDisplay(select, equal) {
          return useSource(function (state) { return select(displaySnapshot(state)); }, equal);
        };
        // readLabel 在宿主的 effect 依赖中，保持函数引用稳定以免重复请求。
        var read = props.readLabel;
        if (typeof read === "function") {
          if (!labels.has(read)) labels.set(read, async function (sid) { return presetDisplay(await read(sid), translate); });
          next.readLabel = labels.get(read);
        }
        return React.createElement(Component, next);
      }
      if (!Reflect.set(entry, "component", LocalizedPreset)) return;
      return function () {
        if (entry.component === LocalizedPreset) Reflect.set(entry, "component", Component);
      };
    }

    // 不同模块实例热重载时可短暂共用插槽。每个条目只绑定一次，最后一个实例离开时恢复。
    var PRESET_BINDING = Symbol.for("dsh-flash-presets.preset-display");
    function bindPresetEntry(entry, hook) {
      var binding = entry[PRESET_BINDING];
      if (!binding) {
        if (!Object.isExtensible(entry)) return;
        var owners = [T];
        var translate = function (key) {
          var current = owners[owners.length - 1];
          return current ? current(key) : key;
        };
        var release = hook ? localizePresetComponent(entry, hook, translate) : localizePresetSection(entry, translate);
        if (!release) return;
        binding = { owners: owners, release: release };
        Object.defineProperty(entry, PRESET_BINDING, { value: binding, configurable: true });
      } else {
        binding.owners.push(T);
      }
      return function () {
        var index = binding.owners.indexOf(T);
        if (index >= 0) binding.owners.splice(index, 1);
        if (!binding.owners.length) {
          Reflect.deleteProperty(entry, PRESET_BINDING);
          binding.release();
        }
      };
    }
    function connectPresetLabels(slots) {
      if (!slots || typeof slots.entries !== "function" || typeof slots.subscribe !== "function") return;
      var releases = [];
      function watch(name, id, hook) {
        var current, release, stopped = false;
        function refresh() {
          if (stopped) return;
          var entry = slots.entries(name).find(function (item) {
            return item.locale === "settings.agentPreset" && item.options && item.options.id === id
              && (!item.module || item.module === "@deepseek-ai/dsh-client-ui-agent-preset")
              && typeof item.component === "function";
          });
          if (entry === current) return;
          if (release) release();
          current = entry;
          release = null;
          if (entry) {
            // 宿主未提供自定义预设翻译接口。条目只读或组件接口改变时保留宿主显示。
            try { release = bindPresetEntry(entry, hook); } catch (e) {}
          }
        }
        var stop = slots.subscribe(name, refresh);
        releases.push(function () { stopped = true; stop(); if (release) release(); });
        refresh();
      }
      watch("conversation.hero.agentPreset", undefined, "useAgentPresetSeat");
      watch("conversation.input.left", "agent-preset", "useAgentPresetSeat");
      watch("conversation.session.header.actions", "agent-preset", "useAgentPresets");
      watch("settings.section", "agent-presets");
      return function () {
        while (releases.length) { try { releases.pop()(); } catch (e) {} }
      };
    }
    // 异步状态只缓存消息键或原始错误。合并多字段错误时保留边界，避免误拆字段名中的分隔符。
    function storedErrors(messages) {
      var unique = Array.from(new Set(messages.filter(Boolean)));
      return unique.length > 1 ? unique : (unique[0] || "");
    }
    function requestError(err) {
      return err && err.isTimeout ? "请求超时" : "网络错误：" + (err && err.message || "");
    }
    function localizeApiMessage(raw) {
      if (Array.isArray(raw)) return raw.map(localizeApiMessage).join(" · ");
      var s = String(raw == null ? "" : raw);
      if (!s) return s;
      if (s.startsWith("网络错误：")) return T("网络错误：") + (s.slice("网络错误：".length) || T("未知"));
      if (Object.prototype.hasOwnProperty.call(STRINGS, s)) {
        var entry = STRINGS[s] || {};
        var ph = /\{[a-zA-Z0-9_]+\}/;
        if (ph.test(s) || ph.test(String(entry.en || "")) || ph.test(String(entry.ru || "")) || ph.test(String(entry.zh || ""))) return s;
        return T(s);
      }
      var prefixes = [
        ["unsupported field: ", "api:unsupported field"],
        ["unsupported context field: ", "api:unsupported context field"],
        ["unknown preset id: ", "api:unknown preset id"],
        ["preset entry must be an object or null: ", "api:preset entry must be an object or null"],
        ["unsupported preset field: ", "api:unsupported preset field"],
        ["no changes specified for preset: ", "api:no changes specified for preset"]
      ];
      for (var i = 0; i < prefixes.length; i++) {
        var p = prefixes[i][0];
        if (s.indexOf(p) === 0) return fmt(prefixes[i][1], { x: s.slice(p.length) });
      }
      var rules = [
        [/^(.+)\.reset must be boolean$/, "{id}.reset must be boolean", null],
        [/^(.+)\.reset cannot be combined with other fields$/, "{id}.reset cannot be combined with other fields", null],
        [/^(.+)\.auto must be boolean or null$/, "{id}.auto must be boolean or null", null],
        [/^(.+)\.thresholdRatio must be a number in \[([^\]]+)\]$/, "{id}.thresholdRatio must be a number in [{range}]", "range"],
        [/^(.+)\.retainTokens must be an integer in \[([^\]]+)\]$/, "{id}.retainTokens must be an integer in [{range}]", "range"]
      ];
      for (var j = 0; j < rules.length; j++) {
        var matched = rules[j][0].exec(s);
        if (!matched) continue;
        var vars = { id: matched[1] };
        if (rules[j][2] !== null) vars[rules[j][2]] = matched[2];
        return fmt(rules[j][1], vars);
      }
      return s;
    }
    function numberLocale() {
      var lang = currentLang();
      return lang === "ru" ? "ru-RU" : (lang === "zh" ? "zh-CN" : "en-US");
    }

    // 动画状态：原生计划模式进行中 → 书写态；否则用本插件自己的阶段。
    // 单独抽出来是为了能被测试直接断言（不依赖 React 渲染栈）。
    // 四态：off（未启用） / armed（已启用、空闲） / planning（回合在跑） / executing（批准后执行）
    // 权威值来自服务端 state.indicator；旧服务端没有该字段时按 native/phase 兜底。
    function glyphPhase(s) {
      var o = s || {};
      if (typeof o.indicator === "string" && o.indicator.length > 0) return o.indicator;
      if (o.native === true) return "planning";
      return o.phase === "planning" || o.phase === "executing" ? o.phase : "idle";
    }

    // 四态对应的无障碍文案（图标本身只有形状与运动差异）
    // 有状态时的短标签：官方「计划」胶囊被我们隐藏后，这层信息得由我们补回来，
    // 否则"计划模式开着"在界面上完全不可见（只剩一枚 15px 图标）。
    function normTier(t) {
      return t === "full" ? "assess" : t;
    }
    function phaseText(p, tier) {
      var assess = tier === "assess" || tier === "full";
      if (p === "planning") return assess ? T("研判中") : T("计划中");
      if (p === "executing") return T("执行中");
      if (p === "planned") return T("已计划");
      if (p === "armed") return assess ? T("研判") : T("计划");
      return "";
    }
    function phaseLabel(p, s) {
      var assess = s && (s.tier === "assess" || s.tier === "full");
      if (p === "planning") return assess ? T("（研判与提问澄清中）") : (s && s.native === true ? T("（原生计划模式进行中）") : T("（规划中）"));
      if (p === "executing") return T("（执行中）");
      if (p === "planned") return T("（计划已批准）");
      if (p === "armed") return assess ? T("（研判模式已开启，先探讨再规划）") : T("（已开启，等待任务）");
      return "";
    }

    var TIERS = [
      { id: "off", get label() { return T("关闭"); }, get short() { return T("直接开工，不进入计划模式"); }, get line() { return T("直接开工，不进入计划模式"); } },
      { id: "light", get label() { return T("轻量"); }, get short() { return T("探索后直接出计划并弹评审卡"); }, get line() { return T("桥接原生计划模式：只读探索后直接出计划并弹出评审卡"); } },
      { id: "assess", get label() { return T("研判"); }, get short() { return T("先研判可行性与难度，提问确认后再出计划"); }, get line() { return T("在原生只读计划模式下先评估可行性与实现难度，通过提问卡澄清关键选择，确认方向后再出执行计划"); } }
    ];

    var S = { open: false, closing: false, openSeq: 0, commitError: "", fire: "", fires: 0, firesReady: false, tier: "off", scope: "auto", max: false, autoApprove: false, phase: "idle", native: false, indicator: null, sid: null, panelSid: "", panelOwnerId: 0, source: "default", rect: null, listeners: new Set(), loaded: false, closeToken: 0, focusPanel: false,
      // 全局默认值（设置页专用）：来自响应里的 settings.default，不受会话行覆盖。
      // 与 tier/scope/max 分开存，否则设置页会被"当前会话的有效值"盖住，点完看着像没生效。
      gTier: "off", gScope: "auto", gMax: false, gAutoApprove: false,
      // 每个会话一份完整视图（档位 + 实时 phase/native/indicator/fire），分屏多对话互不串态；
      // 有界 LRU（最多 32 个会话），避免长跑标签页里无界累积。
      by: Object.create(null), byOrder: [], pendingBy: Object.create(null), core: null, error: "",
      // 组合包统一设置工作台状态（独立 plan-mode-ui 遇 404 自动降级为单页计划模式）
      bundleSettings: null, bundleSettingsStatus: "idle", bundleSettingsError: "", bundleSaveState: "", settingsTab: "plan",
      get bundleSaveNote() {
        if (this.bundleSaveState === "saving") return T("正在保存…");
        return this.bundleSaveState === "saved" ? formatLiveSyncNote(this.bundleSettings?.liveSync) : "";
      }
    };
    var BY_LIMIT = 32;
    var mountedEntries = new Set();
    var nextEntryOwnerId = 0;
    var pullingSids = new Map();
    var nextPull = 0;
    var pullSeqByKey = Object.create(null);
    // 空字符串表示全局默认。每个字段分别跟踪最后一次写入和保存错误。
    var errorsBy = Object.create(null);
    var globalGen = 0;
    var globalFields = { tier: "gTier", scope: "gScope", max: "gMax", autoApprove: "gAutoApprove" };
    function errorFor(sid) {
      return storedErrors(Object.values(errorsBy[sid] || {}));
    }
    function touchByOrder(sid) {
      if (!sid) return;
      var idx = S.byOrder.indexOf(sid);
      if (idx >= 0) S.byOrder.splice(idx, 1);
      S.byOrder.push(sid);
      while (S.byOrder.length > BY_LIMIT) {
        var evictIdx = -1;
        for (var i = 0; i < S.byOrder.length; i++) {
          var cand = S.byOrder[i];
          if (cand !== S.sid && cand !== S.panelSid && !S.pendingBy[cand] && !pullingSids.has(cand)) { evictIdx = i; break; }
        }
        if (evictIdx < 0) break;
        var old = S.byOrder.splice(evictIdx, 1)[0];
        if (old) {
          delete S.by[old];
          delete errorsBy[old];
          delete pullSeqByKey[old];
        }
      }
    }
    function putSessionView(sid, patch) {
      if (!sid) return null;
      var cur = S.by[sid] || {
        tier: S.gTier, scope: S.gScope, max: S.gMax, autoApprove: S.gAutoApprove, source: "default",
        phase: "idle", native: false, indicator: null, fire: "", fires: 0, firesReady: false
      };
      var next = {
        tier: patch.tier !== undefined ? patch.tier : cur.tier,
        scope: patch.scope !== undefined ? patch.scope : cur.scope,
        max: patch.max !== undefined ? patch.max === true : cur.max,
        autoApprove: patch.autoApprove !== undefined ? patch.autoApprove === true : cur.autoApprove,
        source: patch.source !== undefined ? patch.source : cur.source,
        phase: patch.phase !== undefined ? patch.phase : cur.phase,
        native: patch.native !== undefined ? patch.native === true : cur.native,
        indicator: patch.indicator !== undefined ? patch.indicator : cur.indicator,
        longTasks: patch.longTasks !== undefined ? patch.longTasks : cur.longTasks,
        fire: patch.fire !== undefined ? patch.fire : cur.fire,
        fires: patch.fires !== undefined ? patch.fires : cur.fires,
        firesReady: patch.firesReady !== undefined ? patch.firesReady === true : cur.firesReady
      };
      S.by[sid] = next;
      touchByOrder(sid);
      return next;
    }
    function viewForSession(sid) {
      if (sid && S.by[sid]) return S.by[sid];
      if (sid && sid === S.sid) return S;
      return {
        tier: S.gTier, scope: S.gScope, max: S.gMax, autoApprove: S.gAutoApprove, source: "default",
        phase: "idle", native: false, indicator: null, longTasks: 0, fire: "", fires: 0, firesReady: false
      };
    }
    function hydrateActiveFrom(sid) {
      var cached = sid ? S.by[sid] : null;
      S.sid = sid || null;
      S.commitError = sid ? errorFor(sid) : "";
      if (cached) {
        S.tier = cached.tier;
        S.scope = cached.scope;
        S.max = cached.max === true;
        S.autoApprove = cached.autoApprove === true;
        S.source = cached.source;
        S.phase = cached.phase || "idle";
        S.native = cached.native === true;
        S.indicator = cached.indicator || null;
        S.longTasks = cached.longTasks || 0;
        S.fire = cached.fire || "";
        S.fires = cached.fires || 0;
        S.firesReady = cached.firesReady === true;
      } else {
        S.tier = S.gTier;
        S.scope = S.gScope;
        S.max = S.gMax === true;
        S.autoApprove = S.gAutoApprove === true;
        S.source = "default";
        S.firesReady = false;
        S.fires = 0;
        S.fire = "";
        S.phase = "idle";
        S.native = false;
        S.indicator = null;
        S.longTasks = 0;
      }
    }
    function stow() {
      if (!S.sid) return;
      putSessionView(S.sid, {
        tier: S.tier, scope: S.scope, max: S.max, autoApprove: S.autoApprove, source: S.source,
        phase: S.phase, native: S.native, indicator: S.indicator, longTasks: S.longTasks,
        fire: S.fire, fires: S.fires, firesReady: S.firesReady
      });
    }
    function notify() { S.listeners.forEach(function (fn) { try { fn(); } catch {} }); }
    function subscribe(fn) { S.listeners.add(fn); return function () { S.listeners.delete(fn); }; }

    var CSS = [
      ".pmo-root{display:inline-flex;align-items:center;margin-left:-3px}",
      ".pmo-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:none;border-radius:7px;background:transparent;cursor:pointer;transition:background 140ms ease,color 140ms ease,transform 120ms ease;padding:0}",
      ".pmo-btn:hover{background:color-mix(in srgb,currentColor 10%,transparent);color:var(--dsw-alias-label-primary,#111827)}",
      ".pmo-btn:focus-visible,.pmo-label:focus-visible,.pmo-segbtn:focus-visible,.pmo-refresh:focus-visible{outline:2px solid " + BLUE + ";outline-offset:1px}",
      ".pmo-btn:active{transform:scale(.93)}",
      // 档位为 off 但有长任务角标时自适应展开，避免 26px 定宽盒被角标挤出溢出
      ".pmo-btn[data-has-tasks='true']{width:auto;min-width:26px;padding:0 6px;gap:4px}",
      // 有状态时展开成「图标 + 文字」的小胶囊：只有一枚 15px 图标的话，用户看不出
      // "我现在就在计划模式里"（官方胶囊被隐藏了，这层信息必须由我们补回来）。
      ".pmo-btn[data-labelled='true']{width:auto;padding:0 9px 0 7px;gap:5px;border-radius:8px;background:color-mix(in srgb,currentColor 12%,transparent)}",
      ".pmo-btn[data-labelled='true']:hover{background:color-mix(in srgb,currentColor 19%,transparent)}",
      ".pmo-lbl{font-size:11.5px;line-height:1;font-weight:500;white-space:nowrap}",
      ".pmo-btn[data-open='true']{background:color-mix(in srgb,currentColor 13%,transparent);color:var(--dsw-alias-label-primary,#111827)}",
      ".pmo-btn{color:var(--dsw-alias-label-primary,#111827)}",
      // 颜色只是辅助（三态靠形状与运动区分）；:hover 变体避免被上面的 hover 规则顶掉
      ".pmo-btn[data-phase='planning'],.pmo-btn[data-phase='executing'],.pmo-btn[data-phase='armed'],.pmo-btn[data-phase='planned'],.pmo-btn[data-phase='planning']:hover,.pmo-btn[data-phase='executing']:hover,.pmo-btn[data-phase='armed']:hover,.pmo-btn[data-phase='planned']:hover{color:" + BLUE_TEXT + "}",
      // planned：计划已批准（含自动执行）—— 冻结在执行态收尾的样子：对勾 + 进度线，但没有动画。
      // 与 executing 的区别只在"动不动"：执行中会跑进度，已计划的计划本身已经完成。
      ".pmo-glyph[data-phase='planned'] .pmo-pen{opacity:0}",
      ".pmo-glyph[data-phase='planned'] .pmo-l1,.pmo-glyph[data-phase='planned'] .pmo-l2{opacity:0}",
      ".pmo-glyph[data-phase='planned'] .pmo-ck{opacity:1}",
      ".pmo-glyph[data-phase='planned'] .pmo-l3{opacity:1}",
      // armed：计划模式已开启但没有回合在跑 —— 与 planning 同色，区别只在"不动"。
      // 笔搁在纸面、行线全显，没有任何 animation（.pmo-glyph 的动画只挂在 [data-phase='planning']）。
      ".pmo-glyph[data-phase='armed'] .pmo-pen{transform:translate(60.83%,80%)}",
      ".pmo-glyph[data-phase='armed'] .pmo-l1,.pmo-glyph[data-phase='armed'] .pmo-l2,.pmo-glyph[data-phase='armed'] .pmo-l3{opacity:1;transform:none}",
      ".pmo-glyph[data-phase='armed'] .pmo-ck{opacity:0}",
      // armed 与 planning 的区别不能只有"动没动"：一帧静态图看不出区别就会被当成卡死。
      // 待命态整体降到 60% 不透明度（仍是同一个蓝），一眼就是"开着但没在干活"。
      ".pmo-glyph[data-phase='armed']{opacity:.6;transition:opacity 160ms ease}",
      // ── 字形 v45「笔在纸上写计划」：5 层叠放的内联 svg，动的永远是整层的 transform/opacity
      //    （合成器完成，不像 v44 那样每帧改 SVG 子元素的 dashoffset 触发 Layout）
      ".pmo-glyph{position:relative;display:inline-block;width:var(--pmo-size,15px);height:var(--pmo-size,15px);flex:none}",
      ".pmo-glyph>svg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}",
      ".pmo-paper{stroke-width:1.9}",
      ".pmo-l1,.pmo-l2,.pmo-l3,.pmo-ck{stroke-width:2.2}",
      ".pmo-l1,.pmo-l2,.pmo-l3{transform-origin:29.17% 0}",        // 行从 x=7 往右长
      ".pmo-pen{transform-origin:0 0;transform:translate(60.83%,80%)}", // 笔尖在 (0,0)，搁笔位 (14.6,19.2)
      ".pmo-ck,.pmo-l3{opacity:0}",
      ".pmo-glyph[data-phase='planning'] .pmo-pen{animation:pmo-write 2.4s cubic-bezier(.45,0,.25,1) infinite}",
      ".pmo-glyph[data-phase='planning'] .pmo-l1{animation:pmo-l1 2.4s linear infinite}",
      ".pmo-glyph[data-phase='planning'] .pmo-l2{animation:pmo-l2 2.4s linear infinite}",
      // planning 2.4 s：抬笔→写第一行→换行→写第二行→收笔→两行淡出→空纸点一下（没有完全静止的段落）
      "@keyframes pmo-write{0%{transform:translate(60.83%,80%) rotate(0deg)}10%{transform:translate(29.17%,37.5%) rotate(-10deg)}12%{transform:translate(29.17%,37.5%) rotate(0deg)}19%{transform:translate(36.25%,36.46%) rotate(2deg)}25%{transform:translate(42.5%,38.54%) rotate(-1deg)}31%{transform:translate(48.33%,36.67%) rotate(2deg)}38%{transform:translate(54.17%,37.5%) rotate(0deg)}44%{transform:translate(29.17%,56.25%) rotate(-10deg)}46%{transform:translate(29.17%,56.25%) rotate(0deg)}54%{transform:translate(37.5%,55.21%) rotate(2deg)}62%{transform:translate(45.83%,56.25%) rotate(0deg)}74%{transform:translate(60.83%,80%) rotate(-6deg)}80%,94%{transform:translate(60.83%,80%) rotate(0deg)}97%{transform:translate(60.83%,80%) rotate(-7deg)}100%{transform:translate(60.83%,80%) rotate(0deg)}}",
      "@keyframes pmo-l1{0%,12%{transform:scaleX(0);opacity:1}38%,82%{transform:scaleX(1);opacity:1}92%{transform:scaleX(1);opacity:0}93%,100%{transform:scaleX(0);opacity:0}}",
      "@keyframes pmo-l2{0%,46%{transform:scaleX(0);opacity:1}62%,82%{transform:scaleX(1);opacity:1}92%{transform:scaleX(1);opacity:0}93%,100%{transform:scaleX(0);opacity:0}}",
      // executing：一次性收笔 + 对勾（≤400 ms），然后一行进度循环 1.8 s
      ".pmo-glyph[data-phase='executing'] .pmo-pen{animation:pmo-pen-out 360ms cubic-bezier(.4,0,.2,1) both}",
      ".pmo-glyph[data-phase='executing'] .pmo-l1,.pmo-glyph[data-phase='executing'] .pmo-l2{animation:pmo-fade-out 200ms ease-out both}",
      ".pmo-glyph[data-phase='executing'] .pmo-ck{opacity:1}",
      ".pmo-glyph[data-phase='executing'] .pmo-ck path{stroke-dasharray:9 12;animation:pmo-check 320ms 80ms cubic-bezier(.3,0,.2,1) both}",
      ".pmo-glyph[data-phase='executing'] .pmo-l3{animation:pmo-progress 1.8s 400ms cubic-bezier(.4,0,.2,1) infinite both}",
      "@keyframes pmo-pen-out{from{transform:translate(60.83%,80%);opacity:1}to{transform:translate(79.17%,98.33%);opacity:0}}",
      "@keyframes pmo-fade-out{from{opacity:1}to{opacity:0}}",
      "@keyframes pmo-check{from{stroke-dashoffset:10.5}to{stroke-dashoffset:0}}",
      "@keyframes pmo-progress{0%{transform:scaleX(0);opacity:1}70%,85%{transform:scaleX(1);opacity:1}100%{transform:scaleX(1);opacity:0}}",
      // idle/off 的可点提示：hover 时笔尖点一下（一次性 420 ms）
      ".pmo-btn:hover .pmo-glyph[data-phase='idle'] .pmo-pen,.pmo-btn:hover .pmo-glyph[data-phase='off'] .pmo-pen{animation:pmo-tap 420ms cubic-bezier(.3,0,.2,1)}",
      "@keyframes pmo-tap{0%,100%{transform:translate(60.83%,80%) rotate(0deg)}40%{transform:translate(60.83%,80%) rotate(-12deg)}}",
      ".pmo-panel{position:fixed;width:276px;padding:15px 15px 12px;margin:0;border-radius:20px;color-scheme:light dark;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#ffffff)));border:1px solid var(--dsw-alias-border-l2,rgba(17,24,39,.10));box-shadow:0 22px 56px -14px rgba(15,23,42,.34),0 6px 16px -6px rgba(15,23,42,.14);font-family:inherit;color:var(--dsw-alias-label-primary,#111827);transform-origin:bottom center;animation:pmo-in 200ms cubic-bezier(.22,1,.36,1) both;z-index:2147483000;pointer-events:auto;overflow-y:auto;overscroll-behavior:contain}",
      ".pmo-panel:popover-open{margin:0;right:auto;bottom:auto}",
      ".pmo-panel[data-ready='false']{animation:none !important;transform:none !important}",
      ".pmo-panel[data-side='top']{--pmo-dx:0px;--pmo-dy:8px}",
      ".pmo-panel[data-side='bottom']{--pmo-dx:0px;--pmo-dy:-8px}",
      ".pmo-panel[data-side='right']{--pmo-dx:-8px;--pmo-dy:0px}",
      ".pmo-panel[data-side='left']{--pmo-dx:8px;--pmo-dy:0px}",
      ".pmo-panel[data-closing='true']{animation:pmo-out 120ms cubic-bezier(.4,0,1,1) both}",
      "@media (prefers-color-scheme:dark){.pmo-panel{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#202329)));border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.12));color:var(--dsw-alias-label-primary,#e9ecf1)}}",
      "@media (prefers-color-scheme:dark){.pmo-track.pmo-track{--track-off:var(--dsw-alias-bg-module-platform,#2b2f37)}}",
      "@keyframes pmo-in{from{opacity:0;transform:translate(var(--pmo-dx,0px),var(--pmo-dy,8px)) scale(.962)}to{opacity:1;transform:translate(0,0) scale(1)}}",
      "@keyframes pmo-out{from{opacity:1;transform:translate(0,0) scale(1)}to{opacity:0;transform:translate(calc(var(--pmo-dx,0px) * .6),calc(var(--pmo-dy,8px) * .6)) scale(.984)}}",
      ".pmo-err{margin-top:8px;font-size:11.5px;line-height:1.35;color:#c0362c}",
      ".pmo-pages{display:flex;gap:3px;padding:3px;margin-bottom:13px;border-radius:11px;background:color-mix(in srgb,currentColor 6%,transparent)}",
      ".pmo-pages .pmo-segbtn{flex:1;padding:8px 4px;font-size:12px;font-weight:550;color:inherit}",
      ".pmo-pages button:focus-visible,.pmo-insights :focus-visible{outline:2px solid #4074e4;outline-offset:1px}",
      ".pmo-insights{font-size:12px;line-height:1.5;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;--hint:color-mix(in srgb,currentColor 74%,transparent);--accent:#285ac7;--good:#08724e;--bad:#b34124}",
      ".pmo-report-head,.pmo-metric{display:flex;align-items:baseline;justify-content:space-between;gap:8px}",
      ".pmo-refresh{border:0;background:none;font:inherit;color:var(--accent);cursor:pointer;padding:2px 0 2px 6px}",
      ".pmo-refresh:disabled{opacity:.55;cursor:wait}",
      ".pmo-count{display:inline-block;border-radius:10px;background:#285ac7;color:#fff;padding:1px 5px;font:600 10px/14px system-ui}",
      ".pmo-tasks select{width:100%;padding:6px;border-radius:7px;color-scheme:light dark;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#ffffff)));color:var(--dsw-alias-label-primary,#111827);border:1px solid color-mix(in srgb,currentColor 22%,transparent);font:inherit}",
      ".pmo-tasks select option{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#ffffff)));color:var(--dsw-alias-label-primary,#111827)}",
      "@media (prefers-color-scheme:dark){.pmo-tasks select{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#202329)));color:var(--dsw-alias-label-primary,#e9ecf1)}.pmo-tasks select option{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#202329)));color:var(--dsw-alias-label-primary,#e9ecf1)}}",
      ".pmo-tasks .pmo-stop{color:var(--bad);font-weight:600;white-space:nowrap}",
      ".pmo-tail{padding:9px 10px;min-height:72px;max-height:185px;overflow:auto;overscroll-behavior:contain;white-space:pre-wrap;overflow-wrap:anywhere;background:color-mix(in srgb,currentColor 6%,transparent);border-radius:9px;font:11px/1.55 Consolas,monospace;margin:6px 0 0}",
      ".pmo-processes{max-height:150px;overflow:auto;margin:8px 0}.pmo-processes b{white-space:nowrap}",
      ".pmo-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin:10px 0 8px}",
      ".pmo-tile{background:color-mix(in srgb,var(--accent) 7%,transparent);border-radius:11px;padding:9px 10px 10px;font-size:11px}",
      ".pmo-tile>span{color:var(--hint)}.pmo-tile strong{display:block;margin-top:3px;font-size:19px;line-height:1.25;letter-spacing:-.02em}",
      ".pmo-tile strong[data-long]{font-size:15px;letter-spacing:-.03em}",
      ".pmo-metric{padding:3px 0;font-size:11.5px}.pmo-metric>span,.pmo-foot{color:var(--hint)}.pmo-metric>b{text-align:right;font-weight:550}",
      ".pmo-foot{font-size:11px;margin:6px 0 0}",
      ".pmo-groups{margin:9px 0 -4px}.pmo-groups details{border-top:1px solid color-mix(in srgb,currentColor 11%,transparent)}",
      ".pmo-groups summary{display:flex;gap:8px;align-items:center;min-height:38px;cursor:pointer;list-style:none;font-weight:600}",
      ".pmo-groups summary::-webkit-details-marker{display:none}",
      ".pmo-groups summary::after{content:'';width:6px;height:6px;flex:none;border:solid var(--hint);border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);margin-right:3px}",
      ".pmo-groups details[open]>summary::after{transform:rotate(45deg) translate(-1px,-1px)}",
      ".pmo-groups summary:hover,.pmo-groups details[open]>summary{color:var(--accent)}",
      ".pmo-groups summary small{margin-left:auto;color:var(--hint);font-size:11px;text-align:right;font-weight:400}",
      ".pmo-groups summary small[data-alert]{color:var(--bad);font-weight:550}",
      ".pmo-group-body{padding-bottom:10px}.pmo-group-body>.pmo-metric:first-child{padding-top:0}",
      ".pmo-check{border-top:1px solid color-mix(in srgb,currentColor 12%,transparent);margin-top:8px;padding-top:7px}",
      ".pmo-check small{display:block;font-size:11px;font-weight:600;color:var(--hint)}",
      ".pmo-check[data-result=verified] small{color:var(--good)}.pmo-check[data-result=failed] small,.pmo-check[data-result=blocked] small{color:var(--bad)}",
      "@media (prefers-color-scheme:dark){.pmo-insights{--accent:#9dbbff;--good:#69deb0;--bad:#ffa58d}}",
      "@media (prefers-color-scheme:dark){.pmo-err{color:#f08a80}}",
      ".pmo-kicker{font-size:11px;line-height:1;letter-spacing:.04em;color:var(--dsw-alias-label-secondary,#525a66);text-align:center;margin-bottom:9px}",
      ".pmo-titlewrap{overflow:hidden}",
      ".pmo-title{font-size:19px;line-height:1.25;font-weight:600;text-align:center;letter-spacing:-.01em;animation:pmo-title 220ms cubic-bezier(.22,1,.36,1) both;color:var(--dsw-alias-label-primary,#111827)}",
      ".pmo-sub{font-size:11px;line-height:1.35;color:var(--dsw-alias-label-secondary,#525a66);text-align:center;margin:4px 2px 0;min-height:15px}",
      "@media (prefers-color-scheme:dark){.pmo-kicker,.pmo-sub{color:var(--dsw-alias-label-secondary,#a1aab7)}.pmo-title{color:var(--dsw-alias-label-primary,#f2f4f8)}}",
      "@keyframes pmo-title{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}",
      ".pmo-track{--pct:0;--h:32px;--track-off:var(--dsw-alias-bg-module-platform,#eef0f4);position:relative;height:var(--h);margin:16px 2px 8px;border-radius:16px;overflow:hidden;cursor:pointer;background-color:var(--track-off);outline:none}",
      ".pmo-track:focus-visible{outline:2px solid " + BLUE + ";outline-offset:2px}",
      ".pmo-labels{display:flex;justify-content:space-between;padding:0;margin-bottom:12px}",
      ".pmo-label{font-size:11px;line-height:1;color:var(--dsw-alias-label-secondary,#57606f);background:none;border:none;padding:2px 0;border-radius:4px;cursor:pointer;transition:color 140ms ease}",
      ".pmo-label:hover{color:var(--dsw-alias-label-primary,#1f2937)}",
      ".pmo-label[data-active='true']{color:var(--dsw-alias-label-primary,#111827);font-weight:600}",
      "@media (prefers-color-scheme:dark){.pmo-label{color:var(--dsw-alias-label-secondary,#a1aab7)}.pmo-label:hover{color:var(--dsw-alias-label-primary,#cbd2de)}.pmo-label[data-active='true']{color:var(--dsw-alias-label-primary,#f2f4f8)}}",
      ".pmo-div{height:1px;background:var(--dsw-alias-border-l2,rgba(17,24,39,.08));margin:0 0 10px}",
      "@media (prefers-color-scheme:dark){.pmo-div{background:var(--dsw-alias-border-l2,rgba(255,255,255,.10))}}",
      ".pmo-row{display:flex;align-items:center;justify-content:space-between;min-height:28px;gap:8px}",
      ".pmo-row+.pmo-row{margin-top:6px}",
      ".pmo-row:last-child{margin-bottom:0}",
      // 面板底部的操作按钮与右侧分段控件右边缘对齐
      ".pmo-rowlbl{font-size:11.5px;color:var(--dsw-alias-label-secondary,#525a66)}",
      "@media (prefers-color-scheme:dark){.pmo-rowlbl{color:var(--dsw-alias-label-secondary,#a1aab7)}}",
      ".pmo-maxcell{display:inline-flex;align-items:center;gap:7px;flex:none}",
      // 4：自动批准按钮（纯 SVG 双向箭头环）。关闭时静止，开启时匀速旋转。
      ".paa-btn{ display:inline-flex;align-items:center;justify-content:center; width:26px;height:26px;border:none;border-radius:7px;background:transparent;padding:0; color:var(--dsw-alias-label-primary,#111827);cursor:pointer; transition:background 140ms ease,color 140ms ease,transform 120ms ease; } .paa-btn:hover{background:color-mix(in srgb,currentColor 10%,transparent)} .paa-btn:active{transform:scale(.93)} .paa-btn[data-state='on'],.paa-btn[data-state='on']:hover{color:#4074e4} .paa-glyph{position:relative;display:inline-block;width:var(--paa-size,15px);height:var(--paa-size,15px);flex:none} .paa-burst,.paa-glyph>svg{position:absolute;left:0;top:0;width:100%;height:100%} .paa-glyph svg{overflow:visible;fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round} .paa-burst>svg{width:100%;height:100%;display:block} .paa-ring{stroke-width:2} .paa-head{fill:currentColor;stroke:none} .paa-ck{stroke-width:2.2} .paa-burst,.paa-ring,.paa-ck{transform-origin:50% 50%} .paa-ring{animation:paa-spin 3s linear infinite;animation-play-state:paused} .paa-glyph[data-state='on'] .paa-ring{animation-play-state:running} @keyframes paa-spin{to{transform:rotate(360deg)}} .paa-ck{opacity:0;transform:scale(.6);transition:opacity 160ms ease-out,transform 160ms ease-out} .paa-glyph[data-state='on'] .paa-ck{opacity:1;transform:scale(1);transition-duration:200ms} .paa-glyph[data-state='on'] .paa-ck path{stroke-dasharray:10 12;animation:paa-check 320ms 140ms cubic-bezier(.3,0,.2,1) both} @keyframes paa-check{from{stroke-dashoffset:10}to{stroke-dashoffset:0}} .paa-glyph[data-state='on'] .paa-burst{animation:paa-engage 560ms cubic-bezier(.2,.7,.2,1) both} .paa-glyph[data-state='on'][data-fire='a'] .paa-burst{animation:paa-fire-a 480ms cubic-bezier(.2,.8,.25,1) both} .paa-glyph[data-state='on'][data-fire='b'] .paa-burst{animation:paa-fire-b 480ms cubic-bezier(.2,.8,.25,1) both} .paa-glyph[data-state='on'][data-fire='a'] .paa-ck{animation:paa-pop-a 480ms cubic-bezier(.3,0,.2,1)} .paa-glyph[data-state='on'][data-fire='b'] .paa-ck{animation:paa-pop-b 480ms cubic-bezier(.3,0,.2,1)} .paa-btn:hover .paa-glyph[data-state='off'] .paa-burst{animation:paa-nudge 420ms cubic-bezier(.3,0,.2,1)} @keyframes paa-engage{0%{transform:rotate(0) scale(.92)}22%{transform:rotate(-20deg) scale(.92)}100%{transform:rotate(180deg) scale(1)}} @keyframes paa-fire-a{0%{transform:rotate(0)}100%{transform:rotate(180deg)}} @keyframes paa-fire-b{0%{transform:rotate(0)}100%{transform:rotate(180deg)}} @keyframes paa-pop-a{0%,100%{transform:scale(1)}35%{transform:scale(1.22)}} @keyframes paa-pop-b{0%,100%{transform:scale(1)}35%{transform:scale(1.22)}} @keyframes paa-nudge{0%,100%{transform:rotate(0)}45%{transform:rotate(24deg)}} @media (prefers-reduced-motion:reduce){ .paa-glyph *{animation:none !important;transition:none !important} } .paa-static .paa-glyph *{animation:none !important;transition:none !important}.pmo-aa{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary,#525a66);border-radius:6px;flex:none}",
      ".pmo-aa:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(17,24,39,.06));color:var(--dsw-alias-label-primary,#1f2937)}",
      ".pmo-aa:focus-visible{outline:2px solid #2563eb;outline-offset:1px}",
      "",
      ".pmo-aa[data-on='true'],.pmo-aa[data-on='true']:hover{color:#2563eb}",
      "",
      "",
      ".pmo-seg{display:inline-flex;gap:2px;padding:2px;border-radius:9px;background:var(--dsw-alias-bg-module-platform,rgba(17,24,39,.06))}",
      ".pmo-segbtn{border:none;background:transparent;font-size:11px;line-height:1;padding:5px 9px;border-radius:7px;color:var(--dsw-alias-label-secondary,#525a66);cursor:pointer;transition:background 150ms ease,color 150ms ease,box-shadow 150ms ease}",
      ".pmo-segbtn:hover{color:var(--dsw-alias-label-primary,#111827)}",
      ".pmo-segbtn[data-active='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#ffffff));color:var(--dsw-alias-label-primary,#111827);box-shadow:0 1px 3px rgba(15,23,42,.14)}",
      ".pmo-switch{position:relative;width:40px;height:22px;border-radius:11px;border:none;padding:0;cursor:pointer;background:var(--dsw-alias-bg-overlay,#e2e5ea);transition:background 160ms ease}",
      ".pmo-switch[data-on='true']{background:#4074e4}",
      ".pmo-switch .pmo-knob{position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.25);transition:transform 160ms cubic-bezier(.34,1.2,.5,1)}",
      ".pmo-switch[data-on='true'] .pmo-knob{transform:translateX(18px)}",
      ".pmo-switch:focus-visible{outline:2px solid " + BLUE + ";outline-offset:2px}",
      // 置灰：档位为「关闭」时自动批准不会触发，开关明确不可点（不是"点了没反应"）
      ".pmo-switch[data-disabled='true']{opacity:.4;cursor:not-allowed}",
      "@media (prefers-color-scheme:dark){.pmo-switch{background:var(--dsw-alias-bg-overlay,#3a3f48)}.pmo-switch[data-on='true']{background:#4f80ea}}",
      "@media (prefers-reduced-motion:reduce){.pmo-panel,.pmo-glyph *,.pmo-fillbar{animation:none !important;transition:none !important}}",
      // 静止帧也能分三态：idle=两行+搁笔 | planning=第一行写完、第二行半写、笔停在第二行 | executing=对勾+一行、没笔
      "@media (prefers-reduced-motion:reduce){.pmo-glyph[data-phase='planning'] .pmo-pen{transform:translate(37.5%,56.25%)}.pmo-glyph[data-phase='planning'] .pmo-l2{transform:scaleX(.5)}}",
      "@media (prefers-reduced-motion:reduce){.pmo-glyph[data-phase='executing'] .pmo-pen,.pmo-glyph[data-phase='executing'] .pmo-l1,.pmo-glyph[data-phase='executing'] .pmo-l2{opacity:0}.pmo-glyph[data-phase='executing'] .pmo-l3{opacity:1}}",
      "@media (prefers-color-scheme:dark){.pmo-aa{color:var(--dsw-alias-label-secondary,#a1aab7)}.pmo-aa:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.09));color:var(--dsw-alias-label-primary,#e9ecf1)}.pmo-aa[data-on='true'],.pmo-aa[data-on='true']:hover{color:#7ea4f8}.pmo-seg{background:var(--dsw-alias-bg-module-platform,rgba(255,255,255,.07))}.pmo-segbtn{color:var(--dsw-alias-label-secondary,#a8b0be)}.pmo-segbtn:hover{color:var(--dsw-alias-label-primary,#e9ecf1)}.pmo-segbtn[data-active='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#33373f));color:var(--dsw-alias-label-primary,#f2f4f8)}}",
      // ── 设置页分区（settings.section：可扩展工作台 + 上下文独立滑块）──
      ".pmo-set{display:flex;flex-direction:column;gap:14px;padding:4px 2px 10px;font-size:13px;line-height:1.5}",
      ".pmo-set-head{display:flex;flex-direction:column;gap:5px}",
      ".pmo-set-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".pmo-set-title{font-size:16px;font-weight:650;letter-spacing:-.01em}",
      ".pmo-set-ver{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;padding:1px 7px;border-radius:999px;background:color-mix(in srgb,currentColor 8%,transparent);color:color-mix(in srgb,currentColor 62%,transparent)}",
      ".pmo-set-phase{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:color-mix(in srgb,currentColor 60%,transparent)}",
      ".pmo-set-phase-dot{width:6px;height:6px;border-radius:50%;background:#16a34a;flex:none}",
      ".pmo-set-desc{font-size:12px;line-height:1.5;color:color-mix(in srgb,currentColor 60%,transparent)}",
      ".pmo-set-tabs{display:flex;align-items:center;gap:4px;padding:4px;border-radius:11px;background:color-mix(in srgb,currentColor 6%,transparent);overflow-x:auto}",
      ".pmo-set-panel{display:flex;flex-direction:column;gap:14px}",
      ".pmo-set-tab{flex:1 1 0;min-width:88px;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid transparent;background:transparent;color:color-mix(in srgb,currentColor 65%,transparent);font:inherit;font-size:12.5px;font-weight:550;padding:6px 10px;border-radius:8px;cursor:pointer;white-space:nowrap;transition:background 140ms ease,color 140ms ease,border-color 140ms ease,box-shadow 140ms ease}",
      ".pmo-set-tab:hover{color:inherit}",
      ".pmo-set-tab[aria-selected='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#ffffff));color:var(--dsw-alias-label-primary,#111827);border-color:var(--dsw-alias-border-l2,rgba(17,24,39,.08));box-shadow:0 1px 3px rgba(15,23,42,.10)}",
      ".pmo-set-tab:focus-visible,.pmo-set-link:focus-visible,.pmo-ctx-quick:focus-visible,.pmo-ctx-advbtn:focus-visible{outline:2px solid " + BLUE + ";outline-offset:1px}",
      ".pmo-set-tab-count{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;font-weight:600;padding:0 5px;border-radius:999px;background:rgba(64,116,228,.14);color:" + BLUE_TEXT + "}",
      ".pmo-set-card{border:1px solid color-mix(in srgb,currentColor 11%,transparent);border-radius:12px;padding:2px 15px;background:color-mix(in srgb,currentColor 2.2%,transparent)}",
      ".pmo-set-row{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:11px 0;border-top:1px solid color-mix(in srgb,currentColor 9%,transparent)}",
      ".pmo-set-row:first-of-type{border-top:none}",
      ".pmo-set-labels{display:flex;flex-direction:column;gap:3px;min-width:0}",
      ".pmo-set-lbl{font-size:13px;font-weight:550}",
      ".pmo-set-hint{font-size:11.5px;line-height:1.45;color:color-mix(in srgb,currentColor 58%,transparent)}",
      ".pmo-set-ctl{flex:none;display:flex;align-items:center;gap:10px}",
      ".pmo-set-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}",
      ".pmo-set-link{border:none;background:none;padding:2px 5px;font:inherit;font-size:12px;font-weight:550;color:" + BLUE_TEXT + ";cursor:pointer;border-radius:6px}",
      ".pmo-set-link:hover:not(:disabled){background:rgba(64,116,228,.10)}",
      ".pmo-set-link:disabled{opacity:.38;cursor:not-allowed}",
      ".pmo-set-banner{display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border-radius:10px;border:1px solid rgba(217,119,6,.36);background:rgba(217,119,6,.10);font-size:12px;line-height:1.45}",
      ".pmo-set-banner-dot{width:7px;height:7px;border-radius:50%;background:#d97706;margin-top:5px;flex:none}",
      ".pmo-set-banner code,.pmo-set-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px}",
      ".pmo-set-banner code{padding:1px 5px;border-radius:5px;background:color-mix(in srgb,currentColor 10%,transparent)}",
      ".pmo-ctx-list{display:flex;flex-direction:column;gap:10px}",
      ".pmo-ctx-card{border:1px solid color-mix(in srgb,currentColor 12%,transparent);border-radius:12px;padding:14px 15px;background:color-mix(in srgb,currentColor 2.2%,transparent);display:flex;flex-direction:column;gap:11px;transition:border-color 140ms ease}",
      ".pmo-ctx-card[data-modified='true']{border-color:color-mix(in srgb," + BLUE + " 46%,color-mix(in srgb,currentColor 12%,transparent))}",
      ".pmo-ctx-card[data-disabled='true'] .pmo-ctx-slider,.pmo-ctx-card[data-locked='true'] .pmo-ctx-slider{opacity:.52}",
      ".pmo-ctx-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}",
      ".pmo-ctx-id{display:flex;flex-direction:column;gap:3px;min-width:0}",
      ".pmo-ctx-name-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}",
      ".pmo-ctx-name{font-size:13.5px;font-weight:600}",
      ".pmo-ctx-sub{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:color-mix(in srgb,currentColor 58%,transparent)}",
      ".pmo-ctx-actions{display:flex;align-items:center;gap:10px;flex:none}",
      ".pmo-ctx-auto{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:color-mix(in srgb,currentColor 62%,transparent)}",
      ".pmo-ctx-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:550;line-height:1.4;background:color-mix(in srgb,currentColor 8%,transparent);color:color-mix(in srgb,currentColor 65%,transparent);white-space:nowrap}",
      ".pmo-ctx-badge[data-tone='custom']{background:rgba(64,116,228,.14);color:" + BLUE_TEXT + "}",
      ".pmo-ctx-badge[data-tone='locked']{background:rgba(217,119,6,.15);color:#92400e}",
      ".pmo-ctx-badge[data-tone='active']{background:rgba(22,163,74,.14);color:#166534}",
      ".pmo-ctx-slider{display:grid;grid-template-columns:minmax(0,1fr) 98px;align-items:center;gap:14px}",
      ".pmo-ctx-col{display:flex;flex-direction:column;gap:5px;min-width:0}",
      ".pmo-ctx-rangewrap{position:relative;height:26px;display:flex;align-items:center}",
      ".pmo-ctx-rail{position:absolute;left:0;right:0;height:8px;border-radius:999px;background:color-mix(in srgb,currentColor 14%,transparent);overflow:hidden;pointer-events:none}",
      ".pmo-ctx-fill{height:100%;border-radius:999px;background:" + BLUE + "}",
      ".pmo-ctx-tick{position:absolute;top:50%;width:2px;height:14px;transform:translate(-50%,-50%);border-radius:2px;background:color-mix(in srgb,currentColor 58%,transparent);pointer-events:none;z-index:1}",
      ".pmo-ctx-input{position:relative;z-index:2;width:100%;height:26px;margin:0;appearance:none;-webkit-appearance:none;background:transparent;cursor:pointer}",
      ".pmo-ctx-input:disabled{cursor:not-allowed}",
      ".pmo-ctx-input:focus-visible{outline:2px solid " + BLUE + ";outline-offset:2px;border-radius:8px}",
      ".pmo-ctx-input::-webkit-slider-thumb{-webkit-appearance:none;width:18px;height:18px;border-radius:50%;background:#ffffff;border:2px solid " + BLUE + ";box-shadow:0 1px 4px rgba(15,23,42,.26)}",
      ".pmo-ctx-input::-moz-range-thumb{width:18px;height:18px;border-radius:50%;background:#ffffff;border:2px solid " + BLUE + ";box-shadow:0 1px 4px rgba(15,23,42,.26)}",
      ".pmo-ctx-scale{position:relative;height:15px;font-size:10.5px;font-variant-numeric:tabular-nums;color:color-mix(in srgb,currentColor 65%,transparent)}",
      ".pmo-ctx-scale-l{position:absolute;left:0}",
      ".pmo-ctx-scale-d{position:absolute;transform:translateX(-50%);color:color-mix(in srgb,currentColor 78%,transparent);white-space:nowrap}",
      ".pmo-ctx-scale-r{position:absolute;right:0}",
      ".pmo-ctx-readout{text-align:right;font-variant-numeric:tabular-nums;display:flex;flex-direction:column;align-items:flex-end;gap:1px}",
      ".pmo-ctx-val{font-size:19px;font-weight:700;line-height:1.15;letter-spacing:-.02em}",
      ".pmo-ctx-subval{font-size:11px;color:color-mix(in srgb,currentColor 58%,transparent)}",
      ".pmo-ctx-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:1px}",
      ".pmo-ctx-quicks{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap}",
      ".pmo-ctx-quick{border:1px solid color-mix(in srgb,currentColor 16%,transparent);background:transparent;color:color-mix(in srgb,currentColor 68%,transparent);font:inherit;font-size:11px;font-variant-numeric:tabular-nums;padding:2px 8px;border-radius:7px;cursor:pointer;transition:background 120ms ease,color 120ms ease,border-color 120ms ease}",
      ".pmo-ctx-quick:hover:not(:disabled){color:inherit;background:color-mix(in srgb,currentColor 7%,transparent)}",
      ".pmo-ctx-quick[data-active='true']{border-color:rgba(64,116,228,.45);background:rgba(64,116,228,.12);color:" + BLUE_TEXT + ";font-weight:600}",
      ".pmo-ctx-quick:disabled{opacity:.42;cursor:not-allowed}",
      ".pmo-ctx-advbtn{border:none;background:none;color:color-mix(in srgb,currentColor 60%,transparent);font:inherit;font-size:11.5px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;padding:2px 4px;border-radius:6px}",
      ".pmo-ctx-advbtn:hover{color:inherit}",
      ".pmo-ctx-caret{display:inline-block;width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);margin-top:-2px;transition:transform 140ms ease}",
      ".pmo-ctx-advbtn[aria-expanded='true'] .pmo-ctx-caret{transform:rotate(-135deg);margin-top:2px}",
      ".pmo-ctx-adv{border-top:1px dashed color-mix(in srgb,currentColor 15%,transparent);padding-top:10px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}",
      ".pmo-ctx-live{font-size:11.5px;line-height:1.45;padding:6px 9px;border-radius:8px;border:1px solid rgba(217,119,6,.32);background:rgba(217,119,6,.08);color:inherit}",
      ".pmo-set-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11.5px;color:color-mix(in srgb,currentColor 58%,transparent)}",
      ".pmo-set-saved{color:#166534;font-weight:550}",
      ".pmo-set-future{border:1px dashed color-mix(in srgb,currentColor 18%,transparent);border-radius:11px;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:11.5px;color:color-mix(in srgb,currentColor 60%,transparent)}",
      ".pmo-health-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:500;line-height:1.2;background:color-mix(in srgb,currentColor 8%,transparent);color:color-mix(in srgb,currentColor 66%,transparent);white-space:nowrap}",
      ".pmo-health-pill[data-tone='ready']{background:rgba(64,116,228,.08);color:" + BLUE_TEXT + "}",
      ".pmo-health-pill[data-ok='true'],.pmo-health-pill[data-tone='active']{background:rgba(64,116,228,.12);color:" + BLUE_TEXT + "}",
      ".pmo-health-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}",
      "@media (max-width:520px){.pmo-ctx-slider{grid-template-columns:minmax(0,1fr);gap:8px}.pmo-ctx-readout{flex-direction:row;align-items:baseline;justify-content:space-between}.pmo-set-row{flex-direction:column;gap:8px}}",
      "@media (prefers-color-scheme:dark){.pmo-btn[data-phase='planning'],.pmo-btn[data-phase='executing'],.pmo-btn[data-phase='armed'],.pmo-btn[data-phase='planned'],.pmo-btn[data-phase='planning']:hover,.pmo-btn[data-phase='executing']:hover,.pmo-btn[data-phase='armed']:hover,.pmo-btn[data-phase='planned']:hover{color:" + BLUE_TEXT_DARK + "}.pmo-set-tab[aria-selected='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#2d3139));color:var(--dsw-alias-label-primary,#f2f4f8);border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.10))}.pmo-set-tab-count{background:rgba(79,128,234,.22);color:#9dbbff}.pmo-ctx-badge[data-tone='custom']{background:rgba(79,128,234,.22);color:#9dbbff}.pmo-ctx-badge[data-tone='locked']{background:rgba(245,158,11,.20);color:#fbbf24}.pmo-ctx-badge[data-tone='active']{background:rgba(34,197,94,.18);color:#69deb0}.pmo-set-saved{color:#69deb0}.pmo-set-link,.pmo-ctx-quick[data-active='true']{color:" + BLUE_TEXT_DARK + "}.pmo-health-pill[data-tone='ready']{background:rgba(79,128,234,.14);color:" + BLUE_TEXT_DARK + "}.pmo-health-pill[data-ok='true'],.pmo-health-pill[data-tone='active']{background:rgba(79,128,234,.2);color:" + BLUE_TEXT_DARK + "}.pmo-btn:focus-visible,.pmo-label:focus-visible,.pmo-segbtn:focus-visible,.pmo-refresh:focus-visible,.pmo-track:focus-visible,.pmo-switch:focus-visible,.pmo-aa:focus-visible,.pmo-set-tab:focus-visible,.pmo-set-link:focus-visible,.pmo-ctx-quick:focus-visible,.pmo-ctx-advbtn:focus-visible,.pmo-ctx-input:focus-visible{outline-color:" + BLUE_TEXT_DARK + "}}",
      // 显式主题覆盖（支持 DSH 0.4 body[data-ds-dark-theme] 与 html[data-ds-theme-source='light']，兼保留 [data-theme]/.dark 兼容）
      "[data-theme='dark'] .pmo-panel,.dark .pmo-panel,body[data-ds-dark-theme] .pmo-panel{color-scheme:dark;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#202329)));border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.12));color:var(--dsw-alias-label-primary,#e9ecf1)}",
      "[data-theme='dark'] .pmo-title,.dark .pmo-title,body[data-ds-dark-theme] .pmo-title{color:var(--dsw-alias-label-primary,#f2f4f8)}",
      "[data-theme='dark'] .pmo-kicker,.dark .pmo-kicker,body[data-ds-dark-theme] .pmo-kicker,[data-theme='dark'] .pmo-sub,.dark .pmo-sub,body[data-ds-dark-theme] .pmo-sub,[data-theme='dark'] .pmo-rowlbl,.dark .pmo-rowlbl,body[data-ds-dark-theme] .pmo-rowlbl{color:var(--dsw-alias-label-secondary,#a1aab7)}",
      "[data-theme='dark'] .pmo-label,.dark .pmo-label,body[data-ds-dark-theme] .pmo-label{color:var(--dsw-alias-label-secondary,#a1aab7)}",
      "[data-theme='dark'] .pmo-label:hover,.dark .pmo-label:hover,body[data-ds-dark-theme] .pmo-label:hover{color:var(--dsw-alias-label-primary,#cbd2de)}",
      "[data-theme='dark'] .pmo-label[data-active='true'],.dark .pmo-label[data-active='true'],body[data-ds-dark-theme] .pmo-label[data-active='true']{color:var(--dsw-alias-label-primary,#f2f4f8)}",
      "[data-theme='dark'] .pmo-aa,.dark .pmo-aa,body[data-ds-dark-theme] .pmo-aa{color:var(--dsw-alias-label-secondary,#a1aab7)}",
      "[data-theme='dark'] .pmo-aa:hover,.dark .pmo-aa:hover,body[data-ds-dark-theme] .pmo-aa:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.09));color:var(--dsw-alias-label-primary,#e9ecf1)}",
      "[data-theme='dark'] .pmo-aa[data-on='true'],[data-theme='dark'] .pmo-aa[data-on='true']:hover,.dark .pmo-aa[data-on='true'],.dark .pmo-aa[data-on='true']:hover,body[data-ds-dark-theme] .pmo-aa[data-on='true'],body[data-ds-dark-theme] .pmo-aa[data-on='true']:hover{color:#7ea4f8}",
      "[data-theme='dark'] .pmo-div,.dark .pmo-div,body[data-ds-dark-theme] .pmo-div{background:var(--dsw-alias-border-l2,rgba(255,255,255,.10))}",
      "[data-theme='dark'] .pmo-seg,.dark .pmo-seg,body[data-ds-dark-theme] .pmo-seg{background:var(--dsw-alias-bg-module-platform,rgba(255,255,255,.07))}",
      "[data-theme='dark'] .pmo-segbtn,.dark .pmo-segbtn,body[data-ds-dark-theme] .pmo-segbtn{color:var(--dsw-alias-label-secondary,#a8b0be)}",
      "[data-theme='dark'] .pmo-segbtn:hover,.dark .pmo-segbtn:hover,body[data-ds-dark-theme] .pmo-segbtn:hover{color:var(--dsw-alias-label-primary,#e9ecf1)}",
      "[data-theme='dark'] .pmo-segbtn[data-active='true'],.dark .pmo-segbtn[data-active='true'],body[data-ds-dark-theme] .pmo-segbtn[data-active='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#33373f));color:var(--dsw-alias-label-primary,#f2f4f8)}",
      "[data-theme='dark'] .pmo-switch,.dark .pmo-switch,body[data-ds-dark-theme] .pmo-switch{background:var(--dsw-alias-bg-overlay,#3a3f48)}",
      "[data-theme='dark'] .pmo-switch[data-on='true'],.dark .pmo-switch[data-on='true'],body[data-ds-dark-theme] .pmo-switch[data-on='true']{background:#4f80ea}",
      "[data-theme='dark'] .pmo-track.pmo-track,.dark .pmo-track.pmo-track,body[data-ds-dark-theme] .pmo-track.pmo-track{--track-off:var(--dsw-alias-bg-module-platform,#2b2f37)}",
      "[data-theme='dark'] .pmo-tasks select,.dark .pmo-tasks select,body[data-ds-dark-theme] .pmo-tasks select{color-scheme:dark;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#202329)));color:var(--dsw-alias-label-primary,#e9ecf1)}",
      "[data-theme='dark'] .pmo-tasks select option,.dark .pmo-tasks select option,body[data-ds-dark-theme] .pmo-tasks select option{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#202329)));color:var(--dsw-alias-label-primary,#e9ecf1)}",
      "[data-theme='dark'] .pmo-insights,.dark .pmo-insights,body[data-ds-dark-theme] .pmo-insights{--accent:#9dbbff;--good:#69deb0;--bad:#ffa58d}",
      "[data-theme='dark'] .pmo-err,.dark .pmo-err,body[data-ds-dark-theme] .pmo-err{color:#f08a80}",
      "[data-theme='dark'] .pmo-btn[data-phase='planning'],[data-theme='dark'] .pmo-btn[data-phase='executing'],[data-theme='dark'] .pmo-btn[data-phase='armed'],[data-theme='dark'] .pmo-btn[data-phase='planned'],[data-theme='dark'] .pmo-btn[data-phase='planning']:hover,[data-theme='dark'] .pmo-btn[data-phase='executing']:hover,[data-theme='dark'] .pmo-btn[data-phase='armed']:hover,[data-theme='dark'] .pmo-btn[data-phase='planned']:hover,.dark .pmo-btn[data-phase='planning'],.dark .pmo-btn[data-phase='executing'],.dark .pmo-btn[data-phase='armed'],.dark .pmo-btn[data-phase='planned'],.dark .pmo-btn[data-phase='planning']:hover,.dark .pmo-btn[data-phase='executing']:hover,.dark .pmo-btn[data-phase='armed']:hover,.dark .pmo-btn[data-phase='planned']:hover,body[data-ds-dark-theme] .pmo-btn[data-phase='planning'],body[data-ds-dark-theme] .pmo-btn[data-phase='executing'],body[data-ds-dark-theme] .pmo-btn[data-phase='armed'],body[data-ds-dark-theme] .pmo-btn[data-phase='planned'],body[data-ds-dark-theme] .pmo-btn[data-phase='planning']:hover,body[data-ds-dark-theme] .pmo-btn[data-phase='executing']:hover,body[data-ds-dark-theme] .pmo-btn[data-phase='armed']:hover,body[data-ds-dark-theme] .pmo-btn[data-phase='planned']:hover{color:" + BLUE_TEXT_DARK + "}",
      "[data-theme='dark'] .pmo-set-tab[aria-selected='true'],.dark .pmo-set-tab[aria-selected='true'],body[data-ds-dark-theme] .pmo-set-tab[aria-selected='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#2d3139));color:var(--dsw-alias-label-primary,#f2f4f8);border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.10))}",
      "[data-theme='dark'] .pmo-set-tab-count,.dark .pmo-set-tab-count,body[data-ds-dark-theme] .pmo-set-tab-count{background:rgba(79,128,234,.22);color:#9dbbff}",
      "[data-theme='dark'] .pmo-ctx-badge[data-tone='custom'],.dark .pmo-ctx-badge[data-tone='custom'],body[data-ds-dark-theme] .pmo-ctx-badge[data-tone='custom']{background:rgba(79,128,234,.22);color:#9dbbff}",
      "[data-theme='dark'] .pmo-ctx-badge[data-tone='locked'],.dark .pmo-ctx-badge[data-tone='locked'],body[data-ds-dark-theme] .pmo-ctx-badge[data-tone='locked']{background:rgba(245,158,11,.20);color:#fbbf24}",
      "[data-theme='dark'] .pmo-ctx-badge[data-tone='active'],.dark .pmo-ctx-badge[data-tone='active'],body[data-ds-dark-theme] .pmo-ctx-badge[data-tone='active']{background:rgba(34,197,94,.18);color:#69deb0}",
      "[data-theme='dark'] .pmo-set-saved,.dark .pmo-set-saved,body[data-ds-dark-theme] .pmo-set-saved{color:#69deb0}",
      "[data-theme='dark'] .pmo-set-link,[data-theme='dark'] .pmo-ctx-quick[data-active='true'],.dark .pmo-set-link,.dark .pmo-ctx-quick[data-active='true'],body[data-ds-dark-theme] .pmo-set-link,body[data-ds-dark-theme] .pmo-ctx-quick[data-active='true']{color:" + BLUE_TEXT_DARK + "}",
      "[data-theme='dark'] .pmo-health-pill[data-tone='ready'],.dark .pmo-health-pill[data-tone='ready'],body[data-ds-dark-theme] .pmo-health-pill[data-tone='ready']{background:rgba(79,128,234,.14);color:" + BLUE_TEXT_DARK + "}",
      "[data-theme='dark'] .pmo-health-pill[data-ok='true'],[data-theme='dark'] .pmo-health-pill[data-tone='active'],.dark .pmo-health-pill[data-ok='true'],.dark .pmo-health-pill[data-tone='active'],body[data-ds-dark-theme] .pmo-health-pill[data-ok='true'],body[data-ds-dark-theme] .pmo-health-pill[data-tone='active']{background:rgba(79,128,234,.2);color:" + BLUE_TEXT_DARK + "}",
      "[data-theme='light'] .pmo-panel,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-panel{color-scheme:light;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#ffffff)));border-color:var(--dsw-alias-border-l2,rgba(17,24,39,.10));color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-title,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-title{color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-kicker,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-kicker,[data-theme='light'] .pmo-sub,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-sub,[data-theme='light'] .pmo-rowlbl,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-rowlbl{color:var(--dsw-alias-label-secondary,#525a66)}",
      "[data-theme='light'] .pmo-label,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-label{color:var(--dsw-alias-label-secondary,#57606f)}",
      "[data-theme='light'] .pmo-label:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-label:hover{color:var(--dsw-alias-label-primary,#1f2937)}",
      "[data-theme='light'] .pmo-label[data-active='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-label[data-active='true']{color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-aa,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-aa{color:var(--dsw-alias-label-secondary,#525a66)}",
      "[data-theme='light'] .pmo-aa:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-aa:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(17,24,39,.06));color:var(--dsw-alias-label-primary,#1f2937)}",
      "[data-theme='light'] .pmo-aa[data-on='true'],[data-theme='light'] .pmo-aa[data-on='true']:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-aa[data-on='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-aa[data-on='true']:hover{color:#2563eb}",
      "[data-theme='light'] .pmo-div,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-div{background:var(--dsw-alias-border-l2,rgba(17,24,39,.08))}",
      "[data-theme='light'] .pmo-seg,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-seg{background:var(--dsw-alias-bg-module-platform,rgba(17,24,39,.06))}",
      "[data-theme='light'] .pmo-segbtn,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-segbtn{color:var(--dsw-alias-label-secondary,#525a66)}",
      "[data-theme='light'] .pmo-segbtn:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-segbtn:hover{color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-segbtn[data-active='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-segbtn[data-active='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#ffffff));color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-switch,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-switch{background:var(--dsw-alias-bg-overlay,#e2e5ea)}",
      "[data-theme='light'] .pmo-switch[data-on='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-switch[data-on='true']{background:#4074e4}",
      "[data-theme='light'] .pmo-track.pmo-track,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-track.pmo-track{--track-off:var(--dsw-alias-bg-module-platform,#eef0f4)}",
      "[data-theme='light'] .pmo-tasks select,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-tasks select{color-scheme:light;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#ffffff)));color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-tasks select option,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-tasks select option{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#ffffff)));color:var(--dsw-alias-label-primary,#111827)}",
      "[data-theme='light'] .pmo-insights,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-insights{--accent:#285ac7;--good:#08724e;--bad:#b34124}",
      "[data-theme='light'] .pmo-err,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-err{color:#c0362c}",
      "[data-theme='light'] .pmo-btn[data-phase='planning'],[data-theme='light'] .pmo-btn[data-phase='executing'],[data-theme='light'] .pmo-btn[data-phase='armed'],[data-theme='light'] .pmo-btn[data-phase='planned'],[data-theme='light'] .pmo-btn[data-phase='planning']:hover,[data-theme='light'] .pmo-btn[data-phase='executing']:hover,[data-theme='light'] .pmo-btn[data-phase='armed']:hover,[data-theme='light'] .pmo-btn[data-phase='planned']:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='planning'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='executing'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='armed'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='planned'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='planning']:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='executing']:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='armed']:hover,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-btn[data-phase='planned']:hover{color:" + BLUE_TEXT + "}",
      "[data-theme='light'] .pmo-set-tab[aria-selected='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-set-tab[aria-selected='true']{background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,#ffffff));color:var(--dsw-alias-label-primary,#111827);border-color:var(--dsw-alias-border-l2,rgba(17,24,39,.08))}",
      "[data-theme='light'] .pmo-set-tab-count,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-set-tab-count{background:rgba(64,116,228,.14);color:" + BLUE_TEXT + "}",
      "[data-theme='light'] .pmo-ctx-badge[data-tone='custom'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-ctx-badge[data-tone='custom']{background:rgba(64,116,228,.14);color:" + BLUE_TEXT + "}",
      "[data-theme='light'] .pmo-ctx-badge[data-tone='locked'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-ctx-badge[data-tone='locked']{background:rgba(217,119,6,.15);color:#92400e}",
      "[data-theme='light'] .pmo-ctx-badge[data-tone='active'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-ctx-badge[data-tone='active']{background:rgba(22,163,74,.14);color:#166534}",
      "[data-theme='light'] .pmo-set-saved,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-set-saved{color:#166534}",
      "[data-theme='light'] .pmo-set-link,[data-theme='light'] .pmo-ctx-quick[data-active='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-set-link,html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-ctx-quick[data-active='true']{color:" + BLUE_TEXT + "}",
      "[data-theme='light'] .pmo-health-pill[data-tone='ready'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-health-pill[data-tone='ready']{background:rgba(64,116,228,.08);color:" + BLUE_TEXT + "}",
      "[data-theme='light'] .pmo-health-pill[data-ok='true'],[data-theme='light'] .pmo-health-pill[data-tone='active'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-health-pill[data-ok='true'],html[data-ds-theme-source='light'] body:not([data-ds-dark-theme]) .pmo-health-pill[data-tone='active']{background:rgba(64,116,228,.12);color:" + BLUE_TEXT + "}"
    ].join("\n");

    var mountedSettingsCount = 0;

    function isPlanModeDisabled() {
      return !!(S.bundleSettings && S.bundleSettings.capabilities && S.bundleSettings.capabilities.planMode === false);
    }

    function isPlanCapabilityPending() {
      if (!BUNDLE_CLIENT) return false;
      return S.bundleSettingsStatus === "idle"
        || S.bundleSettingsStatus === "loading"
        || (S.bundleSettingsStatus === "error" && S.bundleSettings === null);
    }

    function setNativePlanHidden(hide) {
      try {
        if (typeof document === "undefined") return;
        var el = typeof document.getElementById === "function" ? document.getElementById(HIDE_NATIVE_STYLE_ID) : null;
        if (!hide) {
          if (el && el.parentNode) el.parentNode.removeChild(el);
          return;
        }
        if (!el && document.head && typeof document.createElement === "function") {
          el = document.createElement("style");
          el.id = HIDE_NATIVE_STYLE_ID;
          document.head.appendChild(el);
        }
        if (el && el.textContent !== HIDE_NATIVE_CSS) el.textContent = HIDE_NATIVE_CSS;
      } catch (e) {}
    }

    function syncPlanCapabilityEffects() {
      var disabled = isPlanModeDisabled();
      var pending = isPlanCapabilityPending();
      setNativePlanHidden(!disabled && !pending);
      if (disabled) {
        try { if (window.__pmoPoll) window.clearTimeout(window.__pmoPoll); } catch (e) {}
        window.__pmoPoll = null;
        S.loaded = false;
        S.error = "";
        S.commitError = "";
        S.globalCommitError = "";
        errorsBy = Object.create(null);
        if (S.open) {
          S.closeToken += 1;
          S.closing = false;
          S.open = false;
          S.panelSid = "";
          S.panelOwnerId = 0;
          S.rect = null;
        }
        return;
      }
      if (!pending && !disposed && (mountedEntries.size > 0 || mountedSettingsCount > 0)) {
        if (!S.loaded) {
          loadState();
        } else if (mountedEntries.size > 0) {
          var activeSid = S.open ? S.panelSid : currentSessionId();
          if (activeSid && !S.by[activeSid] && !pullingSids.has(activeSid)) {
            pull(activeSid);
          }
        }
      }
    }

    function ensureCss() {
      try {
        // 清掉所有历史版本：热重载后旧样式表不会残留
        var old = document.querySelectorAll("style[id^='pmo-style']");
        for (var i = 0; i < old.length; i++) {
          if (old[i].id !== STYLE_ID && old[i].id !== HIDE_NATIVE_STYLE_ID) old[i].parentNode.removeChild(old[i]);
        }
        var el = document.getElementById(STYLE_ID);
        if (!el) {
          el = document.createElement("style");
          el.id = STYLE_ID;
          document.head.appendChild(el);
        }
        if (el.textContent !== CSS) el.textContent = CSS;
        // 接管官方胶囊由独立样式表控制：planMode 能力待判定、关闭或插件卸载时立即恢复原生入口
        setNativePlanHidden(!isPlanModeDisabled() && !isPlanCapabilityPending());
      } catch (e) {}
    }

    var activeControllers = new Set();
    function fetchWithTimeout(url, opts, timeoutMs, statusOnly) {
      var o = opts ? Object.assign({}, opts) : {};
      var hasAC = typeof AbortController === "function";
      var ctrl = hasAC ? new AbortController() : null;
      var extSignal = o.signal || null;
      var timer = null;
      var onExtAbort = null;
      var settled = false;
      var entry = null;

      function clearTimer() {
        if (timer !== null) {
          try { window.clearTimeout(timer); } catch (e) {}
          timer = null;
        }
      }
      function cleanup() {
        clearTimer();
        if (entry) { activeControllers.delete(entry); entry = null; }
        if (extSignal && onExtAbort && typeof extSignal.removeEventListener === "function") {
          try { extSignal.removeEventListener("abort", onExtAbort); } catch (e) {}
        }
        onExtAbort = null;
      }

      return new Promise(function (resolve, reject) {
        function fail(err) {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        }
        function succeed(val) {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        }

        if (ctrl) {
          var combinedSignal = null;
          if (extSignal && typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
            try { combinedSignal = AbortSignal.any([ctrl.signal, extSignal]); } catch (e) { combinedSignal = null; }
          }
          o.signal = combinedSignal || ctrl.signal;
          entry = {
            controller: ctrl,
            abort: function () {
              clearTimer();
              try { ctrl.abort(); } catch (e) {}
              var ae = new Error(T("请求已取消"));
              ae.name = "AbortError";
              fail(ae);
            }
          };
          activeControllers.add(entry);
          if (extSignal) {
            if (extSignal.aborted) {
              entry.abort();
              return;
            }
            if (typeof extSignal.addEventListener === "function") {
              onExtAbort = function () { if (entry) entry.abort(); };
              extSignal.addEventListener("abort", onExtAbort, { once: true });
            }
          }
        } else if (extSignal && extSignal.aborted) {
          var ae0 = new Error(T("请求已取消"));
          ae0.name = "AbortError";
          fail(ae0);
          return;
        } else {
          entry = {
            controller: null,
            abort: function () {
              clearTimer();
              var ae1 = new Error(T("请求已取消"));
              ae1.name = "AbortError";
              fail(ae1);
            }
          };
          activeControllers.add(entry);
        }

        if (timeoutMs > 0 && typeof window !== "undefined" && typeof window.setTimeout === "function") {
          timer = window.setTimeout(function () {
            timer = null;
            if (ctrl) { try { ctrl.abort(); } catch (e) {} }
            var te = new Error(T("请求超时"));
            te.name = "TimeoutError";
            te.isTimeout = true;
            fail(te);
          }, timeoutMs);
        }

        var p;
        try {
          p = Promise.resolve(fetch(url, o));
        } catch (err) {
          fail(err);
          return;
        }
        // 连接建立后正文仍可能挂起。保持同一个超时、卸载和外部取消信号直到 JSON 读完。
        p.then(function (res) {
          if (settled) return;
          if (!res || statusOnly || typeof res.json !== "function") return succeed(res);
          var response = { ok: res.ok, status: res.status };
          function failedBody(err) {
            if (res.ok === false) succeed(response); // 非 JSON 的错误页仍保留 HTTP 状态
            else fail(err);
          }
          try {
            Promise.resolve(res.json()).then(function (data) {
              response.data = data;
              succeed(response);
            }, failedBody);
          } catch (err) { failedBody(err); }
        }, fail);
      });
    }

    // 当前正在看的会话：从最近渲染的对话根节点上取（宿主把 sessionId 放在 data-conversation-session）
    var slotEl = null;
    var disposed = false;
    var lifecycleGen = 0;
    function sessionOfElement(el) {
      try {
        if (!el || !el.isConnected || typeof el.closest !== "function") return "";
        var host = el.closest("[data-conversation-session]");
        var id = host === null ? "" : host.getAttribute("data-conversation-session");
        return typeof id === "string" ? id : "";
      } catch (e) { return ""; }
    }
    function mountedSessionIds() {
      var out = [];
      var seen = Object.create(null);
      mountedEntries.forEach(function (entry) {
        var sid = sessionOfElement(entry && entry.rootRef ? entry.rootRef.current : null);
        if (sid && !seen[sid] && out.length < 8) {
          seen[sid] = true;
          out.push(sid);
        }
      });
      return out;
    }
    function currentSessionId() {
      try {
        // 优先：焦点所在的对话（用户正在打字的那个）；其次：本图标所在的对话；
        // 最后才退回“页面里最后一个对话根”——多面板同时渲染时不会张冠李戴。
        var act = document.activeElement;
        if (act !== null && typeof act.closest === "function") {
          var focusHost = act.closest("[data-conversation-session]");
          if (focusHost !== null) {
            var focusId = focusHost.getAttribute("data-conversation-session");
            if (typeof focusId === "string" && focusId.length > 0) return focusId;
          }
        }
        var host = slotEl && slotEl.isConnected ? slotEl.closest("[data-conversation-session]") : null;
        if (host === null) {
          var all = document.querySelectorAll("[data-conversation-session]");
          if (all.length > 0) host = all[all.length - 1];
        }
        var id = host === null ? "" : host.getAttribute("data-conversation-session");
        return typeof id === "string" ? id : "";
      } catch (e) { return ""; }
    }

    function applyStatePayload(sid, d, isPrimary) {
      var pending = sid && S.pendingBy[sid] && S.pendingBy[sid].fields;
      var defaults = S.pendingBy[""] ? S.pendingBy[""].fields : {};
      var prev = viewForSession(sid);
      var src = pending ? "session" : (d.settings && d.settings.source || "default");
      function value(key, serverValue) {
        if (pending && pending[key]) return prev[key];
        if (src === "default" && defaults[key]) return S[globalFields[key]];
        return serverValue;
      }
      var tier = value("tier", normTier(d.tier));
      var scope = value("scope", d.scope);
      var max = value("max", d.max === true);
      var autoOn = value("autoApprove", d.autoApprove === true);
      var gDef = d.settings && d.settings.default || (src === "default" ? d : {});
      var gTier = defaults.tier || gDef.tier === undefined ? S.gTier : normTier(gDef.tier);
      var gScope = defaults.scope || gDef.scope === undefined ? S.gScope : gDef.scope;
      var gMax = defaults.max || gDef.max === undefined ? S.gMax : gDef.max === true;
      var gAuto = defaults.autoApprove || gDef.autoApprove === undefined ? S.gAutoApprove : gDef.autoApprove === true;
      // 设置页或空白草稿没有活动会话。全局 GET 只能刷新全局默认与清除陈旧阶段，
      // 绝不把服务端 lastSession 的 phase/native/indicator 复制到空白草稿或覆写上个会话。
      if (!sid) {
        var defaultsChanged = gTier !== S.gTier || gScope !== S.gScope || gMax !== S.gMax || gAuto !== S.gAutoApprove;
        setDefault("tier", gTier);
        setDefault("scope", gScope);
        setDefault("max", gMax);
        setDefault("autoApprove", gAuto);
        var phaseCleared = false;
        if (isPrimary && (!currentSessionId() || !S.sid)) {
          if (S.sid && !currentSessionId()) {
            stow();
            S.sid = null;
          }
          if (S.phase !== "idle" || S.native !== false || S.indicator !== null) {
            S.phase = "idle";
            S.native = false;
            S.indicator = null;
            phaseCleared = true;
          }
        }
        return defaultsChanged || phaseCleared;
      }
      var nextPhase = typeof d.phase === "string" ? d.phase : (d.planning ? "planning" : "idle");
      var nativeOpen = d.native === true;
      var nextIndicator = typeof d.indicator === "string" && d.indicator.length > 0 ? d.indicator : null;
      var longTasks = Number.isSafeInteger(d.longTasks) && d.longTasks > 0 ? d.longTasks : 0;
      var firesNow = typeof d.autoFires === "number" && d.autoFires > 0 ? d.autoFires : 0;
      var changed = false;
      if (isPrimary) {
        // 主响应对应的会话与当前 S.sid 不一致时先按该会话校准 firesReady/fires，防止跨会话误触发 fire 动画
        if (sid && sid !== S.sid) {
          stow();
          hydrateActiveFrom(sid);
        }
        var changedFire = false;
        // 自动批准命中次数：递增就给图标打一次 fire（a/b 交替 → 属性变化 → CSS 动画重放）；首帧只记录不播放。
        if (!S.firesReady) { S.fires = firesNow; S.firesReady = true; S.fire = ""; }
        else if (firesNow > S.fires) { S.fires = firesNow; S.fire = (firesNow % 2 === 1) ? "a" : "b"; changedFire = true; }
        else if (firesNow < S.fires) { S.fires = firesNow; S.fire = ""; }
        if (!autoOn) S.fire = "";
        changed = changedFire || tier !== S.tier || scope !== S.scope || max !== S.max || nextPhase !== S.phase
          || autoOn !== S.autoApprove || nativeOpen !== S.native || nextIndicator !== S.indicator || longTasks !== S.longTasks
          || gTier !== S.gTier || gScope !== S.gScope || gMax !== S.gMax || gAuto !== S.gAutoApprove
          || src !== S.source;
        S.tier = tier; S.scope = scope; S.max = max; S.autoApprove = autoOn; S.phase = nextPhase; S.native = nativeOpen;
        S.gTier = gTier; S.gScope = gScope; S.gMax = gMax; S.gAutoApprove = gAuto;
        S.indicator = nextIndicator;
        S.longTasks = longTasks;
        S.source = src;
        if (sid) S.sid = sid;
        stow();
      } else if (sid) {
        var existing = S.by[sid];
        var bFiresReady = existing ? existing.firesReady === true : false;
        var bFires = existing && typeof existing.fires === "number" ? existing.fires : 0;
        var bFire = existing ? (existing.fire || "") : "";
        var bChangedFire = false;
        if (!bFiresReady) { bFires = firesNow; bFiresReady = true; bFire = ""; }
        else if (firesNow > bFires) { bFires = firesNow; bFire = (firesNow % 2 === 1) ? "a" : "b"; bChangedFire = true; }
        else if (firesNow < bFires) { bFires = firesNow; bFire = ""; }
        if (!autoOn) bFire = "";
        changed = !existing || bChangedFire || tier !== existing.tier || scope !== existing.scope || max !== existing.max
          || autoOn !== existing.autoApprove || nextPhase !== existing.phase || nativeOpen !== existing.native
          || nextIndicator !== existing.indicator || src !== existing.source || longTasks !== existing.longTasks;
        putSessionView(sid, {
          tier: tier, scope: scope, max: max, autoApprove: autoOn, source: src,
          phase: nextPhase, native: nativeOpen, indicator: nextIndicator, longTasks: longTasks,
          fire: bFire, fires: bFires, firesReady: bFiresReady
        });
      }
      return changed;
    }

    function pullOne(sid, isPrimary, refresh) {
      if (disposed || isPlanModeDisabled() || isPlanCapabilityPending()) return Promise.resolve();
      var key = sid || "";
      if (!refresh && !isPrimary && pullingSids.has(key)) return Promise.resolve();
      var seq = ++nextPull;
      var runGen = lifecycleGen;
      pullingSids.set(key, seq);
      pullSeqByKey[key] = seq;
      var genAtStart = globalGen;
      var url = sid ? API + "?session=" + encodeURIComponent(sid) : API;
      return fetchWithTimeout(url, { credentials: "same-origin", headers: { "x-plan-mode-client": "1" } }, 10000)
        .then(function (r) {
          if (disposed || runGen !== lifecycleGen || isPlanModeDisabled() || isPlanCapabilityPending()) return null;
          if (!r || r.ok === false) {
            var st = r && r.status ? r.status : "?";
            var d = r && r.data;
            if (d && typeof d === "object") {
              return Object.assign({}, d, { ok: false, message: storageErrorKey(d) || (d.message ? String(d.message) : ("HTTP " + st)) });
            }
            return { ok: false, message: "HTTP " + st };
          }
          return r.data;
        })
        .then(function (d) {
          if (disposed || runGen !== lifecycleGen || isPlanModeDisabled() || isPlanCapabilityPending() || pullSeqByKey[key] !== seq) return;
          if (globalGen !== genAtStart) return;
          var activeNow = S.open ? S.panelSid : currentSessionId();
          var targetIsPrimary = isPrimary && (S.open ? (sid === S.panelSid) : (sid ? (!activeNow || sid === activeNow) : !activeNow));
          if (!d || !d.ok) {
            if (targetIsPrimary) {
              var msg = d && d.message ? String(d.message) : "请求失败";
              if (msg !== S.error) { S.error = msg; notify(); }
            }
            return;
          }
          // 校验回包会话归属，避免切会话竞态或代理错配导致状态串台
          if (sid && typeof d.session === "string" && d.session.length > 0 && d.session !== sid) return;
          if (targetIsPrimary && S.error) { S.error = ""; notify(); }
          // 主请求在途时若用户已切换到另一会话：仍把返回结果存入原会话缓存，不覆写当前主会话视图
          if (applyStatePayload(sid, d, targetIsPrimary)) notify();
        })
        .catch(function (err) {
          if (disposed || runGen !== lifecycleGen || isPlanModeDisabled() || isPlanCapabilityPending() || pullSeqByKey[key] !== seq) return;
          var activeNow = S.open ? S.panelSid : currentSessionId();
          var stillPrimary = S.open ? (sid === S.panelSid) : (!activeNow || activeNow === sid);
          if (!isPrimary || globalGen !== genAtStart || !stillPrimary) return;
          var msg = requestError(err);
          if (msg !== S.error) { S.error = msg; notify(); }
        })
        .finally(function () {
          if (runGen !== lifecycleGen) return;
          // POST 会使在途 GET 失效。仅释放自己登记的请求，不能解锁更新的 GET。
          if (pullingSids.get(key) !== seq) return;
          pullingSids.delete(key);
          if (S.byOrder.length > BY_LIMIT && S.by[key]) touchByOrder(key);
        });
    }

    function pull(explicitSid) {
      if (disposed || isPlanModeDisabled() || isPlanCapabilityPending()) return Promise.resolve();
      if (typeof explicitSid === "string" && explicitSid.length > 0) {
        var active = S.open ? S.panelSid : currentSessionId();
        var isPrim = S.open ? (explicitSid === S.panelSid) : (!active || explicitSid === active);
        return pullOne(explicitSid, isPrim);
      }
      var primarySid = S.open ? S.panelSid : currentSessionId();
      var reqs = [pullOne(primarySid, true)];
      // 分屏多对话：同时刷新其余可见面板的实时状态，各面板图标互不干扰
      var others = mountedSessionIds();
      for (var i = 0; i < others.length; i++) {
        if (others[i] !== primarySid) reqs.push(pullOne(others[i], false));
      }
      return reqs.length === 1 ? reqs[0] : Promise.all(reqs);
    }

    var visWakeListener = null;
    function loadState() {
      if (disposed || S.loaded || isPlanModeDisabled() || isPlanCapabilityPending()) return;
      S.loaded = true;
      var loadGen = lifecycleGen;
      if (typeof document !== "undefined" && typeof document.addEventListener === "function" && !visWakeListener) {
        visWakeListener = function () {
          if (disposed || loadGen !== lifecycleGen || document.hidden || isPlanModeDisabled() || isPlanCapabilityPending()) return;
          try { if (window.__pmoPoll) window.clearTimeout(window.__pmoPoll); } catch (e) {}
          var reschedule = function () {
            if (disposed || loadGen !== lifecycleGen || isPlanModeDisabled() || isPlanCapabilityPending()) return;
            schedulePoll();
          };
          pull().then(reschedule, reschedule);
        };
        document.addEventListener("visibilitychange", visWakeListener);
      }
      pull();
      schedulePoll();
    }

    // 轮询：规划/执行中 0.5s（图标要跟手）；面板开着 1.2s；面板关着且空闲 5s 退避；
    // 后台标签页 30s。分屏中任意可见面板在规划/执行中也保持 0.5s 刷新。
    function anyMountedBusy() {
      if (S.phase !== "idle") return true;
      var sids = mountedSessionIds();
      for (var i = 0; i < sids.length; i++) {
        var v = S.by[sids[i]];
        if (v && v.phase && v.phase !== "idle") return true;
      }
      return false;
    }
    function pollDelay() {
      if (anyMountedBusy()) return 500;
      if (S.open) return 1200;
      return 5000;
    }
    function schedulePoll() {
      try { if (window.__pmoPoll) window.clearTimeout(window.__pmoPoll); } catch (e) {}
      if (disposed || isPlanModeDisabled() || isPlanCapabilityPending()) {
        window.__pmoPoll = null;
        return;
      }
      var runGen = lifecycleGen;
      // 后台标签页也照常（拉长到 30s）报到：宿主用"最近有没有前端请求"判断
      // 此刻有没有人能回答计划确认，隐藏标签页长期不请求会把审批门悄悄关掉。
      var delay = document.hidden ? 30000 : pollDelay();
      window.__pmoPoll = window.setTimeout(function () {
        if (disposed || runGen !== lifecycleGen || isPlanModeDisabled() || isPlanCapabilityPending()) return;
        var reschedule = function () {
          if (disposed || runGen !== lifecycleGen || isPlanModeDisabled() || isPlanCapabilityPending()) return;
          schedulePoll();
        };
        // 切换会话：先把当前会话的设置收进缓存，再按新会话立即取一次
        var sid = S.open ? S.panelSid : currentSessionId();
        if ((sid || null) !== S.sid) {
          stow();
          hydrateActiveFrom(sid);
          notify();
          pull().then(reschedule, reschedule);
          return;
        }
        pull().then(reschedule, reschedule);
      }, delay);
    }

    // 退出原生计划模式没有单独按钮：把档位拖到「关闭」就是退出（下一次模型请求前退出插件开启的原生计划模式，
    // 且判定为"取消"而非"批准"）。HTTP 侧仍保留 action=plan-off，供脚本使用。

    // 0.5.1 起没有"仅本会话"开关：写哪一层由调用点决定。
    //   target="session" → 输入框旁的面板，写当前面板绑定的对话自己的设置
    //   target="global"  → 设置页，写全局默认（新对话的初始值）
    function setDefault(key, value) {
      S[globalFields[key]] = value;
      if (S.source === "default") S[key] = value;
      Object.keys(S.by).forEach(function (sid) {
        if (S.by[sid].source === "default") S.by[sid][key] = value;
      });
    }

    function commit(patch, target) {
      if (disposed || isPlanModeDisabled() || isPlanCapabilityPending()) return;
      var sid = target === "global" ? "" : (S.open ? S.panelSid : currentSessionId());
      if (target !== "global" && !sid) { S.commitError = "拿不到会话 id"; notify(); return; }
      if (sid && sid !== S.sid) { stow(); hydrateActiveFrom(sid); }
      if (sid) pullSeqByKey[sid] = ++nextPull;
      else globalGen += 1;
      var group = S.pendingBy[sid] || (S.pendingBy[sid] = {
        fields: Object.create(null), confirmed: Object.create(null), source: S.source
      });
      var pending = group.fields;
      var keys = Object.keys(patch);
      // 只串行提交有重叠的字段。若同时发送开和关，服务端可能按相反顺序保存。
      var request = {};
      var blockers = [];
      keys.forEach(function (key) {
        if (pending[key]) blockers.push(pending[key].done);
        else group.confirmed[key] = sid ? S[key] : S[globalFields[key]];
        pending[key] = request;
        if (sid) S[key] = patch[key];
        else setDefault(key, patch[key]);
      });
      if (sid) { S.source = "session"; stow(); }
      var commitGen = lifecycleGen;
      S.inFlight = (S.inFlight || 0) + 1;
      var url = sid ? API + "?session=" + encodeURIComponent(sid) : API;
      var errMsg = "";
      function send() {
        if (disposed || commitGen !== lifecycleGen) return Promise.resolve();
        return fetchWithTimeout(url, {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json", "x-plan-mode-client": "1" },
          body: JSON.stringify(patch)
        }, 15000);
      }
      var response = blockers.length ? Promise.all(blockers).then(send) : send();
      request.done = response.then(function (res) {
        if (disposed || commitGen !== lifecycleGen) return;
        // 校验状态码：400/401/403/503 时乐观值必须回滚，并把原因摆在界面上
        // （用独立的 commitError：pull 成功会清 S.error，这里不能被顺手清掉）
        if (!res || res.ok !== true) {
          var st = res && res.status ? res.status : "?";
          errMsg = storageErrorKey(res?.data) || httpErrorKey(st);
          return;
        }
        if (res.data && res.data.ok === false) errMsg = res.data.message ? String(res.data.message) : "保存失败";
      }).catch(function (err) {
        errMsg = requestError(err);
      }).then(function () {
        if (disposed || commitGen !== lifecycleGen) return;
        S.inFlight = Math.max(0, (S.inFlight || 0) - 1);
        var errors = errorsBy[sid] || (errorsBy[sid] = Object.create(null));
        var view = S.by[sid];
        keys.forEach(function (key) {
          if (!errMsg) {
            group.confirmed[key] = patch[key];
            group.source = "session";
          }
          if (pending[key] !== request) return;
          delete pending[key];
          if (!errMsg) { delete errors[key]; return; }
          errors[key] = errMsg;
          if (!sid) setDefault(key, group.confirmed[key]);
          else if (view) {
            view[key] = group.source === "default" ? S[globalFields[key]] : group.confirmed[key];
            if (S.sid === sid) S[key] = view[key];
          }
        });
        if (S.pendingBy[sid] === group && !Object.keys(pending).length) {
          delete S.pendingBy[sid];
          if (sid && view && group.source === "default") {
            view.source = "default";
            if (S.sid === sid) S.source = "default";
          }
        }
        S.commitError = S.sid ? errorFor(S.sid) : "";
        S.globalCommitError = errorFor("");
        notify();
        // 已排队的写入结束后再复核，避免中间响应覆盖用户最后一次选择。
        if (S.pendingBy[sid]) return;
        if (sid) { pullOne(sid, (S.open ? S.panelSid : currentSessionId()) === sid, true); }
        else { globalGen += 1; pull(); }
      });
      notify();
    }

    // v45 字形：5 层叠放的内联 svg（纸 / 第一行 / 第二行 / 对勾+进度行 / 铅笔）。
    // 每一层整块做 transform 动画 → 合成器完成，不触发 Layout。
    // props.phase = idle | planning | executing；props.mode 仅为旧调用兼容（"draw" ⇒ planning）。
    function PlanGlyph(props) {
      var size = props.size || 15;
      var phase = props.phase || (props.mode === "draw" ? "planning" : "idle");
      var svgProps = function (cls) {
        var o = { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" };
        if (cls !== undefined) o.className = cls;
        return o;
      };
      var layer = function (cls, children) {
        return React.createElement.apply(null, ["svg", svgProps(cls)].concat(children));
      };
      return React.createElement("span", {
        className: "pmo-glyph",
        "data-phase": phase,
        "data-anim": phase === "planning" ? "draw" : "off",
        style: { "--pmo-size": size + "px" },
        "aria-hidden": "true"
      },
        layer(undefined, [React.createElement("rect", { key: "p", className: "pmo-paper", x: 3.5, y: 3.5, width: 13, height: 17, rx: 2.6 })]),
        layer("pmo-l1", [React.createElement("path", { key: "l1", d: "M7 9h6" })]),
        layer("pmo-l2", [React.createElement("path", { key: "l2", d: "M7 13.5h4" })]),
        layer("pmo-ck", [React.createElement("path", { key: "ck", d: "M6.8 9.6l2 2 4.2-4.2" })]),
        layer("pmo-l3", [React.createElement("path", { key: "l3", d: "M7 15.6h6" })]),
        layer("pmo-pen", [React.createElement("g", { key: "pen", transform: "rotate(-45)", fill: "currentColor", stroke: "none" },
          React.createElement("path", { key: "tip", d: "M0 0 3.6-2V2Z" }),
          React.createElement("rect", { key: "body", x: 4.7, y: -2, width: 7, height: 4, rx: 0.8 })
        )])
      );
    }

    function useStore() {
      var tick = React.useState(0);
      var bump = tick[1];
      React.useEffect(function () {
        var off = subscribe(function () { bump(function (n) { return n + 1; }); });
        return off;
      }, []);
      return S;
    }

    function isUsableRect(r) {
      if (!r || typeof r !== "object") return false;
      var left = Number(r.left);
      var top = Number(r.top);
      var bottom = Number(r.bottom);
      var right = r.right !== undefined ? Number(r.right) : left + Number(r.width || 0);
      var w = r.width !== undefined ? Number(r.width) : (right - left);
      var h = r.height !== undefined ? Number(r.height) : (bottom - top);
      if (!isFinite(left) || !isFinite(top) || !isFinite(bottom) || !isFinite(right) || !isFinite(w) || !isFinite(h)) return false;
      // 脱树或隐藏（display:none / 窗口收起）元素的 getBoundingClientRect() 会返回全 0 DOMRect，
      // 绝不能采信为合法锚点，否则会把浮层钉死在软件左上角 (8px, 10px)（Issue #89）。
      if (w <= 0 && h <= 0) return false;
      return true;
    }
    function copyRect(r) {
      var w = r.width !== undefined ? Number(r.width) : (Number(r.right) - Number(r.left));
      var h = r.height !== undefined ? Number(r.height) : (Number(r.bottom) - Number(r.top));
      var right = r.right !== undefined ? Number(r.right) : (Number(r.left) + w);
      return { left: Number(r.left), top: Number(r.top), bottom: Number(r.bottom), right: right, width: w, height: h };
    }
    function readElementRect(el) {
      if (!el || !el.isConnected || typeof el.getBoundingClientRect !== "function") return null;
      try {
        var r = el.getBoundingClientRect();
        return isUsableRect(r) ? copyRect(r) : null;
      } catch (e) { return null; }
    }
    function findLiveAnchorButton(targetSid) {
      var fallback = null;
      if (S.panelOwnerId > 0 && mountedEntries.size > 0) {
        mountedEntries.forEach(function (entry) {
          if (!entry || entry.ownerId !== S.panelOwnerId) return;
          var btn = entry.btnRef ? entry.btnRef.current : null;
          var r = readElementRect(btn);
          if (!r) return;
          var sid = sessionOfElement(entry.rootRef ? entry.rootRef.current : null);
          if (!targetSid || sid === targetSid) {
            fallback = { el: btn, rect: r, exact: true, ownerMatch: true };
          }
        });
        return fallback;
      }
      mountedEntries.forEach(function (entry) {
        if (!entry) return;
        var btn = entry.btnRef ? entry.btnRef.current : null;
        var r = readElementRect(btn);
        if (!r) return;
        var sid = sessionOfElement(entry.rootRef ? entry.rootRef.current : null);
        if (targetSid && sid === targetSid) {
          fallback = { el: btn, rect: r, exact: true };
        } else if (!fallback || !fallback.exact) {
          if (!targetSid || !sid) fallback = { el: btn, rect: r, exact: false };
        }
      });
      if (fallback) return fallback;
      if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
        try {
          var btns = document.querySelectorAll(".pmo-btn");
          for (var i = 0; i < btns.length; i++) {
            var b = btns[i];
            var br = readElementRect(b);
            if (!br) continue;
            var bSid = sessionOfElement(b);
            if (targetSid && bSid === targetSid) return { el: b, rect: br, exact: true };
            if (!fallback && (!targetSid || !bSid)) fallback = { el: b, rect: br, exact: false };
          }
        } catch (e) {}
      }
      return fallback;
    }
    function resolveAnchorRect(targetSid) {
      var sid = targetSid !== undefined ? targetSid : (S.open ? S.panelSid : (S.panelSid || S.sid || ""));
      var live = readElementRect(S.el);
      if (live) {
        var elSid = sessionOfElement(S.el);
        if (!sid || !elSid || elSid === sid) {
          S.rect = live;
          return { rect: live, live: true, el: S.el };
        }
      }
      var found = findLiveAnchorButton(sid);
      if (found && (!sid || found.exact || mountedEntries.size <= 1)) {
        S.el = found.el;
        S.rect = found.rect;
        return { rect: found.rect, live: true, el: found.el };
      }
      if (isUsableRect(S.rect)) {
        return { rect: copyRect(S.rect), live: false, el: null };
      }
      return null;
    }

    // 读取面板实际所处的有效 CSS zoom 与 fixed 包含块原点（兼容 dsh-claude-style 的 body[data-dsh-claude-page-zoom]
    // 及任意皮肤在祖先节点施加的 zoom / transform / filter / contain）。
    function parseZoomValue(raw) {
      if (raw === undefined || raw === null || raw === "" || raw === "normal") return 1;
      var s = String(raw).trim();
      var n = s.endsWith("%") ? parseFloat(s) / 100 : parseFloat(s);
      return isFinite(n) && n > 0 ? n : 1;
    }
    function parseTransformScale(raw) {
      if (!raw || raw === "none") return 1;
      var s = String(raw).trim();
      var m3 = /^matrix3d\(([^)]+)\)/.exec(s);
      if (m3) {
        var p3 = m3[1].split(",").map(Number);
        if (p3.length >= 3 && isFinite(p3[0]) && isFinite(p3[1]) && isFinite(p3[2])) {
          var sc3 = Math.hypot(p3[0], p3[1], p3[2]);
          return isFinite(sc3) && sc3 > 0 ? sc3 : 1;
        }
      }
      var m2 = /^matrix\(([^)]+)\)/.exec(s);
      if (m2) {
        var p2 = m2[1].split(",").map(Number);
        if (p2.length >= 2 && isFinite(p2[0]) && isFinite(p2[1])) {
          var sc2 = Math.hypot(p2[0], p2[1]);
          return isFinite(sc2) && sc2 > 0 ? sc2 : 1;
        }
      }
      var ms = /\bscale(?:X)?\(\s*([0-9.+-eE]+)/.exec(s);
      if (ms) {
        var sc = Number(ms[1]);
        return isFinite(sc) && sc > 0 ? sc : 1;
      }
      return 1;
    }

    function readPanelFrame(panelEl) {
      var zoom = 1;
      var originX = 0;
      var originY = 0;
      var topLayer = false;
      var extraW = 0;
      var extraH = 0;
      var getCS = (typeof window !== "undefined" && typeof window.getComputedStyle === "function")
        ? window.getComputedStyle : null;
      try {
        if (panelEl && typeof panelEl.matches === "function" && panelEl.matches(":popover-open")) {
          topLayer = true;
        }
      } catch (e) {}
      var hasCurrentZoom = !!(panelEl && typeof panelEl.currentCSSZoom === "number" && isFinite(panelEl.currentCSSZoom) && panelEl.currentCSSZoom > 0);
      if (hasCurrentZoom) {
        zoom = panelEl.currentCSSZoom;
      }
      if (getCS && panelEl) {
        var useWalkZoom = !hasCurrentZoom;
        var sawNonUnitZoom = false;
        var foundCb = false;
        var cur = panelEl;
        var guard = 0;
        while (cur && guard++ < 64) {
          try {
            var cs = getCS(cur);
            if (cs) {
              if (cur === panelEl && cs.boxSizing === "content-box") {
                var px = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
                  + (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
                var py = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
                  + (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
                if (isFinite(px) && px > 0) extraW = px;
                if (isFinite(py) && py > 0) extraH = py;
              }
              if (useWalkZoom) {
                var z = parseZoomValue(cs.zoom);
                if (z !== 1) { zoom *= z; sawNonUnitZoom = true; }
              }
              // 未进入 top-layer 时，锁定最近一个为 position:fixed 建立非视口包含块的祖先
              if (!topLayer && !foundCb && cur !== panelEl && cur !== (typeof document !== "undefined" ? document.documentElement : null)) {
                var isCb = (cs.transform && cs.transform !== "none")
                  || (cs.perspective && cs.perspective !== "none")
                  || (cs.filter && cs.filter !== "none")
                  || (cs.backdropFilter && cs.backdropFilter !== "none")
                  || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== "none")
                  || (cs.contain && /\b(paint|layout|strict|content)\b/.test(cs.contain))
                  || (cs.willChange && /\b(transform|perspective|filter|backdrop-filter)\b/.test(cs.willChange));
                if (isCb && typeof cur.getBoundingClientRect === "function") {
                  foundCb = true;
                  var cbRect = cur.getBoundingClientRect();
                  if (cbRect && isFinite(cbRect.left) && isFinite(cbRect.top)) {
                    originX = cbRect.left;
                    originY = cbRect.top;
                  }
                  var tScale = parseTransformScale(cs.transform);
                  if (tScale !== 1) zoom *= tScale;
                }
              }
            }
          } catch (e) {}
          cur = cur.parentElement || null;
        }
        // 仅当浏览器既没有 currentCSSZoom 又未从 computedStyle 读到非 1 zoom 时，才回退读取皮肤属性
        if (useWalkZoom && !sawNonUnitZoom && typeof document !== "undefined" && document.body && typeof document.body.getAttribute === "function") {
          var dz = parseZoomValue(document.body.getAttribute("data-dsh-claude-page-zoom"));
          if (dz !== 1) zoom = dz;
        }
      } else if (!hasCurrentZoom && typeof document !== "undefined" && document.body && typeof document.body.getAttribute === "function") {
        var bz = parseZoomValue(document.body.getAttribute("data-dsh-claude-page-zoom"));
        if (bz !== 1) zoom = bz;
      }
      if (!isFinite(zoom) || zoom < 0.25 || zoom > 4) zoom = 1;
      return { zoom: zoom, originX: originX, originY: originY, topLayer: topLayer, extraW: extraW, extraH: extraH };
    }

    // 采集紧邻触发按钮的输入区/工作区栏矩形作为避让障碍：
    // 针对 dsh-claude-style 等将工具栏放在输入框下方的皮肤布局，居中/首页场景自动向下展开不挡输入区，
    // 对话底栏场景优先抬到输入区上方清空输入区（高度受限或过长草稿时平滑回退）。
    function readAvoidRects(anchorEl, anchorRect) {
      var out = [];
      if (!anchorEl || !anchorEl.isConnected || !isUsableRect(anchorRect)) return out;
      if (typeof anchorEl.closest !== "function") return out;
      try {
        var card = anchorEl.closest("[data-composer-card], [data-composer-seat]");
        var stack = anchorEl.closest("[data-dsh-claude-part~='composer-hero']")
          || anchorEl.closest("[data-dsh-claude-part~='composer-stack']")
          || (card ? card.parentElement : null);
        var seen = [];
        var addRect = function (r) {
          if (!isUsableRect(r)) return;
          var c = copyRect(r);
          // 跳过与按钮同行重叠的矩形，只收集严格在按钮上方或下方的输入/顶栏区
          var strictlyAbove = c.bottom <= anchorRect.top + 6;
          var strictlyBelow = c.top >= anchorRect.bottom - 6;
          if (!strictlyAbove && !strictlyBelow) return;
          for (var i = 0; i < seen.length; i++) {
            var s = seen[i];
            if (Math.abs(s.left - c.left) < 2 && Math.abs(s.top - c.top) < 2
                && Math.abs(s.right - c.right) < 2 && Math.abs(s.bottom - c.bottom) < 2) return;
          }
          seen.push(c);
          out.push(c);
        };
        if (card && typeof card.querySelectorAll === "function") {
          var inputs = card.querySelectorAll("[data-composer-input], textarea, [contenteditable='true']");
          for (var i = 0; i < inputs.length; i++) {
            addRect(readElementRect(inputs[i]));
          }
        }
        if (stack && typeof stack.querySelectorAll === "function") {
          var rows = stack.querySelectorAll("[data-dsh-claude-part~='hero-workspace-row']");
          for (var j = 0; j < rows.length; j++) {
            addRect(readElementRect(rows[j]));
          }
        }
        if (card) {
          var cr = readElementRect(card);
          if (cr) {
            if (cr.bottom <= anchorRect.top + 6 || cr.top >= anchorRect.bottom - 6) {
              addRect(cr);
            } else {
              // 包含卡片本身在按钮上方/下方的延展切片（含圆角外框与内边距），确保避让时完全清空输入框边框
              if (anchorRect.top - cr.top >= 24) {
                addRect({ left: cr.left, top: cr.top, right: cr.right, bottom: anchorRect.top, width: cr.width, height: anchorRect.top - cr.top });
              }
              if (cr.bottom - anchorRect.bottom >= 24) {
                addRect({ left: cr.left, top: anchorRect.bottom, right: cr.right, bottom: cr.bottom, width: cr.width, height: cr.bottom - anchorRect.bottom });
              }
            }
          }
        }
      } catch (e) {}
      return out;
    }

    function rectOverlapArea(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
      var ow = Math.min(ax2, bx2) - Math.max(ax1, bx1);
      var oh = Math.min(ay2, by2) - Math.max(ay1, by1);
      return ow > 0 && oh > 0 ? ow * oh : 0;
    }

    // 自适应四向 + 避让展开算法：
    // 1. 先按 zoom 与 fixed 包含块原点归一化到面板本地像素空间（免疫 dsh-claude-style 页面缩放与 transform 祖先）；
    // 2. 综合评估 top / top-clear / bottom / bottom-clear / right / left 多方向与左右对齐候选；
    // 3. 优先级：不溢出视口 > 不遮挡触发按钮 > 完整高度不滚动 > 避让邻近输入区/工作区栏 > 贴近锚点与默认方向；
    // 4. 极端矮视口自动输出 maxHeight，面板内部平滑滚动而非截断底部操作行。
    function computePanelPosition(rect, panelWidth, panelHeight, viewportWidth, viewportHeight, opts) {
      if (!isUsableRect(rect)) return null;
      var vw = Number(viewportWidth);
      var vh = Number(viewportHeight);
      // Windows 最小化 / 窗口收起瞬间视口会缩为 0×0，此时跳过重算，避免把面板钳死在 (8, 8)
      if (!isFinite(vw) || !isFinite(vh) || vw < 60 || vh < 60) return null;
      var w = Number(panelWidth);
      var h = Number(panelHeight);
      if (!isFinite(w) || !isFinite(h) || w <= 0 || h <= 0) return null;

      var cfg = opts && typeof opts === "object" ? opts : {};
      var zoom = isFinite(Number(cfg.zoom)) && Number(cfg.zoom) > 0 ? Number(cfg.zoom) : 1;
      var ox = isFinite(Number(cfg.originX)) ? Number(cfg.originX) : 0;
      var oy = isFinite(Number(cfg.originY)) ? Number(cfg.originY) : 0;
      var margin = isFinite(Number(cfg.margin)) && Number(cfg.margin) >= 0 ? Number(cfg.margin) : 8;
      var gap = isFinite(Number(cfg.gap)) && Number(cfg.gap) >= 0 ? Number(cfg.gap) : 10;

      var toLocal = function (r) {
        var l = Number(r.left);
        var t = Number(r.top);
        var ri = r.right !== undefined ? Number(r.right) : (l + Number(r.width || 0));
        var b = Number(r.bottom);
        return { left: (l - ox) / zoom, top: (t - oy) / zoom, right: (ri - ox) / zoom, bottom: (b - oy) / zoom };
      };
      var a = toLocal(rect);
      var vpLeft = (0 - ox) / zoom;
      var vpTop = (0 - oy) / zoom;
      var vpRight = (vw - ox) / zoom;
      var vpBottom = (vh - oy) / zoom;
      var vpW = vpRight - vpLeft;
      var vpH = vpBottom - vpTop;
      if (vpW < 60 || vpH < 60) return null;

      var maxW = Math.max(120, vpW - margin * 2);
      var maxH = Math.max(120, vpH - margin * 2);
      var effW = Math.min(w, maxW);
      var effH = Math.min(h, maxH);
      var vpArea = Math.max(1, vpW * vpH);
      var panelArea = Math.max(1, effW * effH);

      var obstacles = [];
      if (Array.isArray(cfg.avoidRects)) {
        for (var i = 0; i < cfg.avoidRects.length; i++) {
          var rawObs = cfg.avoidRects[i];
          if (!isUsableRect(rawObs)) continue;
          var locObs = toLocal(rawObs);
          var obsArea = Math.max(0, locObs.right - locObs.left) * Math.max(0, locObs.bottom - locObs.top);
          // 忽略占据大半视口的巨型容器，只避让真实输入区/工具栏障碍
          if (obsArea > 0 && obsArea < vpArea * 0.6) obstacles.push(locObs);
        }
      }

      var clampX = function (x) {
        return Math.min(Math.max(vpLeft + margin, x), Math.max(vpLeft + margin, vpRight - effW - margin));
      };
      var clampY = function (y, boxH) {
        return Math.min(Math.max(vpTop + margin, y), Math.max(vpTop + margin, vpBottom - boxH - margin));
      };

      var candidates = [];
      var preferred = String(cfg.preferredPlacement || "").replace(/-scroll$/, "");
      var preferredSide = preferred.split("-")[0];
      var addCandidate = function (placement, side, align, rawLeft, rawTop, boxH, maxHeightVal, orderBias, tetherExtra) {
        // 切页或异步报告撑高时保留原来的贴边与输入框避让距离。在该侧限高滚动。
        if (placement === preferred && (side === "top" || side === "bottom")) {
          var room = Math.floor(side === "top" ? rawTop + boxH - vpTop - margin : vpBottom - margin - rawTop);
          if (room >= 120 && room < boxH) {
            if (side === "top") rawTop += boxH - room;
            boxH = maxHeightVal = room;
          }
        }
        var finalLeft = (side === "top" || side === "bottom") ? clampX(rawLeft) : rawLeft;
        var finalTop = (side === "left" || side === "right") ? clampY(rawTop, boxH) : rawTop;
        var ovLeft = Math.max(0, (vpLeft + margin) - finalLeft);
        var ovRight = Math.max(0, (finalLeft + effW) - (vpRight - margin));
        var ovTop = Math.max(0, (vpTop + margin) - finalTop);
        var ovBottom = Math.max(0, (finalTop + boxH) - (vpBottom - margin));
        var overflowPx = ovLeft + ovRight + ovTop + ovBottom;

        // 真正用于渲染的坐标始终钳在可见视口内
        var clampedLeft = clampX(finalLeft);
        var clampedTop = clampY(finalTop, boxH);
        var triggerOv = rectOverlapArea(clampedLeft, clampedTop, clampedLeft + effW, clampedTop + boxH, a.left, a.top, a.right, a.bottom);
        var obsOv = 0;
        for (var k = 0; k < obstacles.length; k++) {
          var o = obstacles[k];
          obsOv += rectOverlapArea(clampedLeft, clampedTop, clampedLeft + effW, clampedTop + boxH, o.left, o.top, o.right, o.bottom);
        }
        var shrinkPx = Math.max(0, h - boxH);
        var shiftX = Math.abs(clampedLeft - rawLeft);
        var shiftY = Math.abs(clampedTop - rawTop);
        var extraDist = tetherExtra > 0 ? tetherExtra : 0;
        // 侧向（left/right）用于「上下放不下」或「能彻底避开障碍」的场景；若侧向同样撞上输入区，则不轻易抢占同栏工具条空间
        var sideObsBias = ((side === "left" || side === "right") && obsOv > 0) ? 6000 : 0;
        var score = overflowPx * 1000000
          + (triggerOv > 0 ? 100000 + triggerOv * 200 : 0)
          + shrinkPx * 500
          + (obsOv / panelArea) * 20000
          + sideObsBias
          + extraDist * 0.8
          + (shiftX + shiftY) * 5
          + orderBias * 10;

        var origin = side === "top"
          ? (align === "end" ? "bottom right" : "bottom left")
          : side === "bottom"
            ? (align === "end" ? "top right" : "top left")
            : side === "right" ? "left center" : "right center";

        candidates.push({
          placement: placement,
          side: side,
          preference: side !== preferredSide || overflowPx > 0 || triggerOv > 0 ? 0 : placement === preferred ? 2 : 1,
          left: clampedLeft,
          top: clampedTop,
          maxHeight: maxHeightVal,
          transformOrigin: origin,
          score: score
        });
      };

      var startLeft = a.left - 12;
      var endLeft = a.right + 12 - effW;
      var topAvail = Math.max(0, a.top - gap - (vpTop + margin));
      var botAvail = Math.max(0, (vpBottom - margin) - (a.bottom + gap));

      // 1. 常规上方 / 下方（全高）
      addCandidate("top-start", "top", "start", startLeft, a.top - effH - gap, effH, effH < h ? Math.floor(effH) : null, 0, 0);
      addCandidate("top-end", "top", "end", endLeft, a.top - effH - gap, effH, effH < h ? Math.floor(effH) : null, 1, 0);
      addCandidate("bottom-start", "bottom", "start", startLeft, a.bottom + gap, effH, effH < h ? Math.floor(effH) : null, 2, 0);
      addCandidate("bottom-end", "bottom", "end", endLeft, a.bottom + gap, effH, effH < h ? Math.floor(effH) : null, 3, 0);

      // 2. 避让紧邻上方/下方输入区（含堆叠的工作区栏）的贴合展开（限定牵引距离 <= 140px，避免长草稿时面板飘远）
      var MAX_CLEAR_DIST = 140;
      var clearAboveTop = a.top;
      var clearBelowBottom = a.bottom;
      var expanded = true;
      var passes = 0;
      while (expanded && passes++ < 4) {
        expanded = false;
        for (var m = 0; m < obstacles.length; m++) {
          var ob = obstacles[m];
          if (ob.bottom <= clearAboveTop + 6 && (clearAboveTop - ob.bottom) <= 28 && ob.top < clearAboveTop && (a.top - ob.top) <= MAX_CLEAR_DIST) {
            clearAboveTop = ob.top;
            expanded = true;
          }
          if (ob.top >= clearBelowBottom - 6 && (ob.top - clearBelowBottom) <= 28 && ob.bottom > clearBelowBottom && (ob.bottom - a.bottom) <= MAX_CLEAR_DIST) {
            clearBelowBottom = ob.bottom;
            expanded = true;
          }
        }
      }
      if (clearAboveTop < a.top) {
        var distAbove = a.top - clearAboveTop;
        addCandidate("top-clear-start", "top", "start", startLeft, clearAboveTop - effH - gap, effH, effH < h ? Math.floor(effH) : null, 0.5, distAbove);
        addCandidate("top-clear-end", "top", "end", endLeft, clearAboveTop - effH - gap, effH, effH < h ? Math.floor(effH) : null, 1.5, distAbove);
      }
      if (clearBelowBottom > a.bottom) {
        var distBelow = clearBelowBottom - a.bottom;
        addCandidate("bottom-clear-start", "bottom", "start", startLeft, clearBelowBottom + gap, effH, effH < h ? Math.floor(effH) : null, 2.5, distBelow);
        addCandidate("bottom-clear-end", "bottom", "end", endLeft, clearBelowBottom + gap, effH, effH < h ? Math.floor(effH) : null, 3.5, distBelow);
      }

      // 3. 左右侧向展开（上下空间都不足、如矮窗口/分屏/高缩放时免遮挡展开）
      var rightLeft = a.right + gap;
      var leftLeft = a.left - effW - gap;
      addCandidate("right-end", "right", "end", rightLeft, a.bottom - effH, effH, effH < h ? Math.floor(effH) : null, 4, 0);
      addCandidate("right-start", "right", "start", rightLeft, a.top, effH, effH < h ? Math.floor(effH) : null, 4.2, 0);
      addCandidate("left-end", "left", "end", leftLeft, a.bottom - effH, effH, effH < h ? Math.floor(effH) : null, 5, 0);
      addCandidate("left-start", "left", "start", leftLeft, a.top, effH, effH < h ? Math.floor(effH) : null, 5.2, 0);

      // 4. 限高可滚动兜底候选：当上下全高放不下且侧向也挤不下时，宁可在空白侧限高滚动，绝不压盖触发按钮或被裁出视口
      if (topAvail >= 120 && topAvail < effH) {
        var th = Math.floor(topAvail);
        addCandidate("top-start-scroll", "top", "start", startLeft, a.top - th - gap, th, th, 6, 0);
        addCandidate("top-end-scroll", "top", "end", endLeft, a.top - th - gap, th, th, 6.5, 0);
      }
      if (botAvail >= 120 && botAvail < effH) {
        var bh = Math.floor(botAvail);
        addCandidate("bottom-start-scroll", "bottom", "start", startLeft, a.bottom + gap, bh, bh, 7, 0);
        addCandidate("bottom-end-scroll", "bottom", "end", endLeft, a.bottom + gap, bh, bh, 7.5, 0);
      }

      var best = candidates[0];
      for (var c = 1; c < candidates.length; c++) {
        var candidate = candidates[c];
        if (candidate.preference > best.preference ||
            (candidate.preference === best.preference && candidate.score < best.score)) best = candidate;
      }
      return {
        left: Math.round(best.left),
        top: Math.round(best.top),
        below: best.side === "bottom",
        side: best.side,
        placement: best.placement,
        maxHeight: best.maxHeight,
        maxWidth: Math.floor(maxW),
        viewportMaxHeight: Math.floor(maxH),
        transformOrigin: best.transformOrigin
      };
    }

    function Entry() {
      var store = useStore();
      var ownerIdRef = React.useRef(0);
      if (!ownerIdRef.current) ownerIdRef.current = ++nextEntryOwnerId;
      var ownerId = ownerIdRef.current;
      var rootRef = React.useRef(null);
      var btnRef = React.useRef(null);
      var lastRootRef = React.useRef(null);
      var lastBtnRef = React.useRef(null);
      var detachedAnchorRef = React.useRef(false);
      var observedHostRef = React.useRef(null);
      var sidState = React.useState("");
      function entrySession(fallback) {
        return rootRef.current && rootRef.current.isConnected ? sessionOfElement(rootRef.current) : fallback;
      }
      var entrySid = entrySession(sidState[0]);
      var setEntrySid = sidState[1];
      var prevSidRef = React.useRef(entrySid);
      var lastPulledSidRef = React.useRef("");
      var wasRenderedRef = React.useRef(false);
      var canRender = !isPlanModeDisabled() && !isPlanCapabilityPending();

      function isOwnedAnchor(prevSid) {
        if (!S.open) return false;
        if (S.panelOwnerId > 0) return S.panelOwnerId === ownerId;
        if (btnRef.current !== null && S.el === btnRef.current) return true;
        if (lastBtnRef.current !== null && S.el === lastBtnRef.current) return true;
        return !S.el && !!(prevSid && S.panelSid === prevSid);
      }

      function handleInPlaceSessionSwitch(prevSid, nextSid) {
        if (nextSid === prevSid) return;
        prevSidRef.current = nextSid;
        setEntrySid(nextSid);
        var anchoredHere = isOwnedAnchor(prevSid);
        if (anchoredHere) {
          // 原位切换会话时立即收起旧会话浮层，防止旧会话操作误写到新会话
          S.closeToken += 1;
          S.closing = false;
          S.open = false;
          S.panelSid = "";
          S.panelOwnerId = 0;
          S.rect = null;
        }
        // 分屏场景下若另一分屏正打开面板（含空白草稿或同会话分屏），绝不覆盖主会话 S.sid
        var otherPaneOpen = S.open && !anchoredHere;
        if (!isPlanModeDisabled() && !isPlanCapabilityPending()) {
          if (nextSid) {
            lastPulledSidRef.current = nextSid;
            if (!otherPaneOpen && (S.sid === prevSid || !S.sid)) {
              stow();
              hydrateActiveFrom(nextSid);
            }
            notify();
            pull(nextSid);
          } else {
            lastPulledSidRef.current = "";
            if (!otherPaneOpen && S.sid === prevSid) {
              stow();
              hydrateActiveFrom("");
            }
            notify();
          }
        } else if (anchoredHere) {
          notify();
        }
      }

      React.useEffect(function () {
        ensureCss();
        var record = { ownerId: ownerId, rootRef: rootRef, btnRef: btnRef };
        mountedEntries.add(record);
        if (isPlanCapabilityPending()) {
          if (S.bundleSettingsStatus === "idle") fetchBundleSettings();
        } else if (!disposed && !isPlanModeDisabled()) {
          var found = sessionOfElement(rootRef.current);
          if (found) {
            prevSidRef.current = found;
            setEntrySid(found);
          }
          if (!S.loaded) {
            if (found) lastPulledSidRef.current = found;
            loadState();
            if (found && !S.by[found] && !pullingSids.has(found)) {
              pull(found);
            }
          } else if (found && !S.by[found] && !pullingSids.has(found)) {
            lastPulledSidRef.current = found;
            pull(found);
          }
        }
        return function () {
          mountedEntries.delete(record);
          if (lastRootRef.current !== null && slotEl === lastRootRef.current) slotEl = null;
          var wasAnchor = S.panelOwnerId > 0
            ? (S.panelOwnerId === ownerId)
            : (detachedAnchorRef.current || (lastBtnRef.current !== null && S.el === lastBtnRef.current));
          if (lastBtnRef.current !== null && S.el === lastBtnRef.current) S.el = null;
          detachedAnchorRef.current = false;
          var needNotify = false;
          if (S.open && wasAnchor) {
            S.closeToken += 1;
            S.closing = false;
            S.open = false;
            S.panelSid = "";
            S.panelOwnerId = 0;
            S.rect = null;
            needNotify = true;
          }
          if (mountedEntries.size === 0 && !currentSessionId()) {
            var hadActive = S.sid !== null || S.phase !== "idle" || S.native || S.indicator !== null;
            stow();
            hydrateActiveFrom("");
            if (hadActive) needNotify = true;
          }
          if (needNotify) notify();
        };
      }, []);

      React.useEffect(function () {
        if (!canRender) {
          wasRenderedRef.current = false;
          return;
        }
        if (disposed) return;
        var targetSid = entrySession(entrySid);
        if (!wasRenderedRef.current) {
          wasRenderedRef.current = true;
          if (targetSid) {
            prevSidRef.current = targetSid;
            setEntrySid(targetSid);
          }
          if (!S.loaded) {
            if (targetSid) lastPulledSidRef.current = targetSid;
            loadState();
          }
          if (targetSid && !S.by[targetSid] && !pullingSids.has(targetSid) && lastPulledSidRef.current !== targetSid) {
            lastPulledSidRef.current = targetSid;
            pull(targetSid);
          }
          return;
        }
        var prev = prevSidRef.current;
        if (targetSid !== prev) {
          handleInPlaceSessionSwitch(prev, targetSid);
          return;
        }
        if (!S.loaded) {
          if (targetSid) lastPulledSidRef.current = targetSid;
          loadState();
        }
        if (targetSid && !S.by[targetSid] && !pullingSids.has(targetSid) && lastPulledSidRef.current !== targetSid) {
          lastPulledSidRef.current = targetSid;
          pull(targetSid);
        }
      }, [canRender, entrySid]);

      React.useEffect(function () {
        if (!canRender) return;
        var checkSession = function () {
          if (disposed) return;
          var root = rootRef.current;
          if (!root || !root.isConnected) return;
          if (typeof root.closest === "function") {
            var curHost = root.closest("[data-conversation-session]");
            observedHostRef.current = curHost || null;
          }
          var nextSid = sessionOfElement(root);
          handleInPlaceSessionSwitch(prevSidRef.current, nextSid);
        };
        var mo = null;
        if (typeof MutationObserver === "function") {
          var root = rootRef.current;
          var host = (root && root.isConnected && typeof root.closest === "function")
            ? root.closest("[data-conversation-session]")
            : null;
          if (host) observedHostRef.current = host;
          var rootNode = (root && typeof root.getRootNode === "function") ? root.getRootNode() : null;
          var observeTarget = null;
          var observeOpts = { attributes: true, attributeFilter: ["data-conversation-session"] };
          if (rootNode && typeof document !== "undefined" && rootNode !== document && rootNode !== root) {
            observeTarget = rootNode;
            observeOpts.subtree = true;
            observeOpts.childList = true;
          } else if (typeof document !== "undefined" && (document.body || document.documentElement)) {
            observeTarget = document.body || document.documentElement;
            observeOpts.subtree = true;
            observeOpts.childList = true;
          } else {
            var fallbackTarget = host || observedHostRef.current || null;
            if (!fallbackTarget && root) {
              var cur = root;
              while (cur && cur.parentElement) cur = cur.parentElement;
              fallbackTarget = cur;
            }
            observeTarget = fallbackTarget;
            if (observeTarget && observeTarget !== host) {
              observeOpts.subtree = true;
              observeOpts.childList = true;
            }
          }
          if (observeTarget) {
            try {
              mo = new MutationObserver(checkSession);
              mo.observe(observeTarget, observeOpts);
            } catch (e) {
              mo = null;
            }
          }
        }
        var hasPop = typeof window !== "undefined" && typeof window.addEventListener === "function";
        if (hasPop) {
          try { window.addEventListener("popstate", checkSession); } catch (e) { hasPop = false; }
        }
        return function () {
          if (mo) { try { mo.disconnect(); } catch (e) {} }
          if (hasPop && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            try { window.removeEventListener("popstate", checkSession); } catch (e) {}
          }
        };
      }, [canRender]);

      var setRootElRef = React.useRef(null);
      if (!setRootElRef.current) {
        setRootElRef.current = function (el) {
          rootRef.current = el;
          if (el) {
            lastRootRef.current = el;
            slotEl = el;
          } else if (lastRootRef.current !== null && slotEl === lastRootRef.current) {
            slotEl = null;
          }
        };
      }
      var setBtnElRef = React.useRef(null);
      if (!setBtnElRef.current) {
        setBtnElRef.current = function (el) {
          btnRef.current = el;
          if (el) {
            lastBtnRef.current = el;
            detachedAnchorRef.current = false;
            if (S.open && S.panelOwnerId > 0) {
              if (S.panelOwnerId === ownerId) S.el = el;
            } else if (!S.el || !S.el.isConnected) {
              S.el = el;
            }
          } else if (lastBtnRef.current !== null && S.el === lastBtnRef.current) {
            S.el = null;
            detachedAnchorRef.current = true;
          }
        };
      }
      var setRootEl = setRootElRef.current;
      var setBtnEl = setBtnElRef.current;
      if (!canRender) return null;
      var s = viewForSession(entrySid);
      var gp = glyphPhase(s);
      var isOpenHere = store.open && (
        store.panelOwnerId > 0
          ? store.panelOwnerId === ownerId
          : ((btnRef.current !== null && store.el === btnRef.current) || (!store.el && store.panelSid === entrySid))
      );
      var hasTasks = !!(s.longTasks && s.longTasks > 0);
      var btnLabel = T("计划模式") + phaseLabel(gp, s) + (hasTasks ? fmt("（{n} 个长任务运行中）", { n: s.longTasks }) : "");
      return React.createElement("div", {
        className: "pmo-root",
        ref: setRootEl
      },
        React.createElement("button", {
          ref: setBtnEl, type: "button", className: "pmo-btn",
          "data-open": isOpenHere ? "true" : "false",
          "data-phase": glyphPhase(s),
          "data-has-tasks": hasTasks ? "true" : "false",
          "data-labelled": phaseText(gp, s.tier) === "" ? "false" : "true",
          title: btnLabel,
          "aria-label": btnLabel,
          "aria-expanded": isOpenHere ? "true" : "false",
          "aria-haspopup": "dialog", "aria-controls": "pmo-panel",
          onClick: function (e) {
            e.stopPropagation();
            var btn = btnRef.current || e.currentTarget;
            var clickSid = entrySession(rootRef.current ? entrySid : (entrySid || currentSessionId()));
            prevSidRef.current = clickSid;
            if (clickSid !== sidState[0]) setEntrySid(clickSid);
            S.el = btn;
            var liveRect = readElementRect(btn);
            if (liveRect) S.rect = liveRect;
            S.closeToken += 1;
            var wasClosing = S.closing === true;
            S.closing = false;
            // 分屏下（含草稿与会话互切、同会话双栏、容器替换后点击）若当前浮层挂在另一 Entry 或另一会话上，
            // 直接切换到本次点击的 Entry 并锚定到此按钮；关闭动画 120ms 内再次点击则立即重新打开。
            var isSameOpenTarget = store.open && !wasClosing
              && (store.panelOwnerId > 0 ? store.panelOwnerId === ownerId : (store.el === btn || (!store.el && store.panelSid === clickSid)))
              && store.panelSid === clickSid;
            var nextOpen = wasClosing ? true : !isSameOpenTarget;
            if (nextOpen && e.detail === 0) S.focusPanel = true;          // 仅键盘打开时将焦点移进面板
            else if (!nextOpen) S.focusPanel = false;
            if (nextOpen) S.openSeq += 1;
            if (nextOpen) {
              if (S.sid !== (clickSid || null)) {
                stow();
                hydrateActiveFrom(clickSid);
              }
              S.panelSid = clickSid;
              S.panelOwnerId = ownerId;
              if (clickSid) {
                lastPulledSidRef.current = clickSid;
                pull(clickSid);
              }
            } else {
              S.panelSid = "";
              S.panelOwnerId = 0;
            }
            S.open = nextOpen;
            notify();
          }
        },
          React.createElement(PlanGlyph, { size: 15, phase: gp }),
          hasTasks ? React.createElement("span", { className: "pmo-count", title: T("运行超过 10 秒的命令") }, s.longTasks) : null,
          phaseText(gp, s.tier) === "" ? null : React.createElement("span", { className: "pmo-lbl", key: "l" }, phaseText(gp, s.tier))
        )
      );
    }

    // 独立于计划状态轮询。切换分屏或重新打开会话浮层时由 key 销毁快照。
    function SessionPages(props) {
      var page = React.useState("plan");
      if (!props.sid) return props.children;
      var count = viewForSession(props.sid).longTasks || 0;
      var tabs = [["plan", T("计划")], ["efficiency", T("效率")], ["acceptance", T("验收")]];
      if (count || page[0] === "monitor") tabs.push(["monitor", T("监控") + (count ? " " + count : "")]);
      return React.createElement(React.Fragment, null,
        React.createElement("div", { className: "pmo-pages", role: "group", "aria-label": T("本对话") },
          tabs.map(function (tab) {
            var selected = page[0] === tab[0];
            return React.createElement("button", {
              type: "button", key: tab[0], className: "pmo-segbtn", "aria-pressed": selected,
              "data-active": selected ? "true" : "false", onClick: function () { page[1](tab[0]); }
            }, tab[1]);
          })
        ),
        page[0] === "plan" ? props.children : page[0] === "monitor" ? React.createElement(MonitorView, { sid: props.sid })
          : React.createElement(SessionReport, { sid: props.sid, page: page[0] })
      );
    }

    var MONITOR_API = "/api/flash-presets/monitor";
    function sanitizeMonitorText(str) {
      if (typeof str !== "string" || !str) return "";
      return str
        // ANSI OSC 序列（如标题、超链接控制，含未终止尾部 OSC）
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, "")
        // ANSI DCS / SOS / PM / APC 字符串控制序列（含未终止尾部）
        .replace(/\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07|$)/g, "")
        // ANSI CSI 序列（7-bit ESC[ 与 8-bit 0x9B：颜色、光标移动、清屏等）
        .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, "")
        // 其余 2 字节 ESC 转义序列
        .replace(/\x1b[@-Z\\-_]/g, "")
        // 非空白 C0 控制字符、\r、DEL 与 8-bit C1 控制字符（保留 \t / \n）
        .replace(/[\x00-\x08\x0b\x0c\x0d\x0e-\x1f\x7f-\x9f]/g, "")
        // Unicode 双向覆盖 / 隔离 / 方向标记、零宽字符、软连字符与 Unicode Tags（防视觉欺骗与隐写）
        .replace(/[\u202A-\u202E\u2066-\u2069\u200B-\u200F\u2060\uFEFF\u00AD\u061C]/g, "")
        .replace(/[\u{E0000}-\u{E007F}]/gu, "");
    }
    function monitorTerminalMessage(status) {
      if (status === 401 || status === 403) return "请在已登录的宿主页面查看。";
      if (status === 404) return "当前对话尚未载入，或宿主不支持监控。";
      if (status === 405) return "当前宿主接口不支持此监控请求。";
      return "";
    }
    function MonitorView(props) {
      var h = React.createElement, sid = props.sid;
      var rows = React.useState(null), selected = React.useState(""), resources = React.useState(false);
      var pollError = React.useState(null), abortError = React.useState("");
      var stopping = React.useState(""), retry = React.useState(0);
      var offset = React.useState(0), total = React.useState(0);
      var log = React.useRef(null), follow = React.useRef(true);
      var aliveRef = React.useRef(true);
      var stopReleaseTimerRef = React.useRef(null);
      aliveRef.current = true;
      var tasks = rows[0] || [];
      var task = tasks.find(function (t) { return t.id === selected[0]; }) || tasks[0];
      var taskId = task && task.id;
      var currentTaskIdRef = React.useRef(taskId);
      currentTaskIdRef.current = taskId;
      var currentSidRef = React.useRef(sid);
      currentSidRef.current = sid;
      var inspect = resources[0] === taskId && taskId;
      var url = "?session=" + encodeURIComponent(sid);
      function changePage(next) {
        resources[1](false);
        selected[1]("");
        rows[1](null);
        offset[1](next);
      }
      React.useEffect(function () {
        var active = true, stopped = false, inFlight = false;
        var runGen = lifecycleGen;
        var timer = null, failCount = 0;
        var effectCtrl = typeof AbortController === "function" ? new AbortController() : null;
        var baseDelay = inspect ? 3000 : 1200;
        function clearPollTimer() {
          if (timer !== null) {
            try { window.clearTimeout(timer); } catch (e) {}
            timer = null;
          }
        }
        function isHidden() {
          return typeof document !== "undefined" && document.hidden === true;
        }
        function isAlive() {
          return active && !disposed && runGen === lifecycleGen;
        }
        function scheduleNext() {
          clearPollTimer();
          if (!isAlive() || stopped || isHidden()) return;
          var delay = failCount <= 0
            ? baseDelay
            : Math.min(10000, baseDelay * Math.pow(2, Math.min(failCount, 4)));
          timer = window.setTimeout(poll, delay);
        }
        function poll() {
          if (!isAlive() || stopped || isHidden()) return;
          clearPollTimer();
          inFlight = true;
          var opts = { credentials: "same-origin", headers: { "x-plan-mode-client": "1" } };
          if (effectCtrl) opts.signal = effectCtrl.signal;
          fetchWithTimeout(MONITOR_API + url + (offset[0] ? "&offset=" + offset[0] : "") + (inspect ? "&processes=" + encodeURIComponent(inspect) : ""), opts, inspect ? 12000 : 8000).then(function (r) {
            if (!r) {
              var ne = new Error("network");
              ne.status = 0;
              throw ne;
            }
            if (!r.ok) {
              var he = new Error("HTTP " + r.status);
              he.status = r.status;
              throw he;
            }
            return r.data;
          }).then(function (body) {
            if (!isAlive()) return;
            if (!body || !body.ok || body.session !== sid || !Array.isArray(body.tasks)) {
              var ie = new Error("incomplete");
              ie.status = 0;
              throw ie;
            }
            failCount = 0;
            pollError[1](null);
            total[1](body.total == null ? body.tasks.length : body.total);
            if (body.offset != null && body.offset !== offset[0]) offset[1](body.offset);
            rows[1](body.tasks);
          }).catch(function (err) {
            if (!isAlive()) return;
            var status = err && typeof err.status === "number" ? err.status : 0;
            var termMsg = monitorTerminalMessage(status);
            if (termMsg) {
              stopped = true;
              pollError[1]({ message: termMsg, terminal: true });
              return;
            }
            failCount += 1;
            pollError[1]({ message: (err && err.isTimeout) ? "刷新任务超时，正在重试" : "无法刷新任务，正在重试", terminal: false });
          }).finally(function () {
            inFlight = false;
            if (isAlive() && !stopped) scheduleNext();
          });
        }
        var onVis = function () {
          if (!isAlive() || stopped) return;
          if (isHidden()) {
            clearPollTimer();
          } else if (!inFlight) {
            poll();
          }
        };
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", onVis);
        }
        if (!isHidden()) poll();
        return function () {
          active = false;
          clearPollTimer();
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            try { document.removeEventListener("visibilitychange", onVis); } catch (e) {}
          }
          if (effectCtrl) {
            var cur = effectCtrl;
            effectCtrl = null;
            try { cur.abort(); } catch (e) {}
          }
        };
      }, [sid, inspect, retry[0], offset[0]]);
      React.useEffect(function () {
        follow.current = true;
        stopping[1]("");
        abortError[1]("");
        resources[1](false);
        if (stopReleaseTimerRef.current) {
          try { window.clearTimeout(stopReleaseTimerRef.current); } catch (e) {}
          stopReleaseTimerRef.current = null;
        }
      }, [taskId]);
      React.useEffect(function () {
        if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
      }, [taskId, task && task.stdout, task && task.stderr]);
      React.useEffect(function () {
        aliveRef.current = true;
        return function () {
          aliveRef.current = false;
          if (stopReleaseTimerRef.current) {
            try { window.clearTimeout(stopReleaseTimerRef.current); } catch (e) {}
            stopReleaseTimerRef.current = null;
          }
        };
      }, []);

      function stop() {
        var targetTaskId = taskId;
        var targetSid = sid;
        var runGen = lifecycleGen;
        if (!targetTaskId || stopping[0] === targetTaskId) return;
        var cleanConfirm = sanitizeMonitorText(task && task.summary).replace(/[\r\n]+/g, " ").trim();
        if (cleanConfirm.length > 160) cleanConfirm = cleanConfirm.slice(0, 160) + "…";
        if (!window.confirm(T("中止此命令及其子进程？") + "\n" + cleanConfirm)) return;
        abortError[1]("");
        stopping[1](targetTaskId);
        if (stopReleaseTimerRef.current) {
          try { window.clearTimeout(stopReleaseTimerRef.current); } catch (e) {}
          stopReleaseTimerRef.current = null;
        }
        fetchWithTimeout(MONITOR_API + "/abort" + url, {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json", "x-plan-mode-client": "1" },
          body: JSON.stringify({ taskId: targetTaskId })
        }, 8000, true).then(function (r) {
          if (!r || !r.ok) {
            var st = r && r.status ? r.status : 0;
            var e = new Error(st ? String(st) : "abort-failed");
            e.status = st;
            throw e;
          }
          if (!aliveRef.current || disposed || runGen !== lifecycleGen) return;
          if (currentTaskIdRef.current !== targetTaskId || currentSidRef.current !== targetSid) return;
          if (stopReleaseTimerRef.current) {
            try { window.clearTimeout(stopReleaseTimerRef.current); } catch (e) {}
            stopReleaseTimerRef.current = null;
          }
          // 202 Accepted 场景：若 6 秒后任务仍存活，自动解锁中止按钮允许重试
          if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
            stopReleaseTimerRef.current = window.setTimeout(function () {
              stopReleaseTimerRef.current = null;
              if (!aliveRef.current || disposed || runGen !== lifecycleGen) return;
              stopping[1](function (cur) { return cur === targetTaskId ? "" : cur; });
            }, 6000);
          }
        }).catch(function (err) {
          if (!aliveRef.current || disposed || runGen !== lifecycleGen) return;
          stopping[1](function (cur) { return cur === targetTaskId ? "" : cur; });
          if (currentTaskIdRef.current !== targetTaskId || currentSidRef.current !== targetSid) return;
          var msg = err && err.isTimeout
            ? "中止请求超时，请检查任务状态后重试"
            : (err && (err.status === 401 || err.status === 403)
              ? "请在已登录的宿主页面操作。"
              : (err && err.status === 404
                ? "任务已结束，无需中止"
                : "中止请求未确认，请检查任务状态"));
          abortError[1](msg);
        });
      }
      function seconds(ms) { return fmt("{n} 秒", { n: Math.floor(ms / 1000) }); }
      var cleanSummary = task ? sanitizeMonitorText(task.summary) : "";
      var cleanJobId = task && task.jobId ? sanitizeMonitorText(String(task.jobId)).replace(/[\r\n]+/g, " ").trim() : "";
      var cleanStdout = task ? sanitizeMonitorText(task.stdout) : "";
      var cleanStderr = task ? sanitizeMonitorText(task.stderr) : "";
      var logText = (cleanStdout || "") + (cleanStderr ? "\n[stderr]\n" + cleanStderr : "") || T("尚无输出");
      var pollErr = pollError[0];
      return h("section", { className: "pmo-insights pmo-tasks", "aria-label": T("长任务监控") },
        pollErr ? h("p", { className: "pmo-err", role: "alert" },
          T(pollErr.message),
          pollErr.terminal ? h("button", {
            type: "button", className: "pmo-refresh",
            onClick: function () { pollError[1](null); retry[1](function (n) { return n + 1; }); }
          }, T("重试")) : null
        ) : null,
        abortError[0] ? h("p", { className: "pmo-err", role: "alert" }, T(abortError[0])) : null,
        !task ? (pollErr && pollErr.terminal ? null : h("p", { className: "pmo-foot" }, rows[0] === null ? T("正在读取任务…") : T("当前没有运行超过 10 秒的命令。"))) :
          h(React.Fragment, null,
            total[0] > tasks.length ? h("div", { className: "pmo-report-head" },
              h("button", { type: "button", className: "pmo-refresh", disabled: !offset[0],
                onClick: function () { changePage(Math.max(0, offset[0] - 32)); } }, T("上一页")),
              h("span", null, (offset[0] + 1) + "–" + (offset[0] + tasks.length) + " / " + total[0]),
              h("button", { type: "button", className: "pmo-refresh", disabled: offset[0] + tasks.length >= total[0],
                onClick: function () { changePage(offset[0] + tasks.length); } }, T("下一页"))
            ) : null,
            tasks.length > 1 ? h("select", { "aria-label": T("切换命令"), value: taskId,
              onChange: function (e) { resources[1](false); selected[1](e.target.value); }
            }, tasks.map(function (t, i) { return h("option", { key: t.id, value: t.id }, (offset[0] + i + 1) + ". " + sanitizeMonitorText(t.summary)); })) : null,
            h("div", { className: "pmo-report-head" },
              h("strong", null, cleanJobId ? fmt("后台 · {id}", { id: cleanJobId }) : T("前台 · fl_bash")),
              h("button", { type: "button", className: "pmo-refresh pmo-stop", onClick: stop,
                disabled: stopping[0] === taskId }, stopping[0] === taskId ? T("中止中…") : T("中止任务"))),
            h("div", { dir: "auto" }, cleanSummary),
            h("div", { className: "pmo-tiles" },
              h("div", { className: "pmo-tile" }, T("已运行 / 时限"), h("strong", { "data-long": "1" }, seconds(task.elapsedMs) + " / " + seconds(task.timeoutMs))),
              h("div", { className: "pmo-tile" }, T("无新输出"), h("strong", { "data-long": "1" }, seconds(task.idleMs)))),
            h("div", { className: "pmo-report-head" }, h("strong", null, T("日志尾部")),
              h("button", { className: "pmo-refresh", type: "button", "aria-pressed": !!inspect,
                onClick: function () { resources[1](inspect ? false : taskId); } }, inspect ? T("收起进程树") : T("查看进程树"))),
            inspect ? h("div", { className: "pmo-processes" }, task.degraded ? T("暂时无法读取进程信息") :
              !task.processes ? T("正在采集…") : task.processes.map(function (p) {
                return h("div", { className: "pmo-metric", key: p.pid }, h("span", {
                  style: { paddingLeft: Math.min(p.depth, 5) * 8 + "px" }
                }, (p.depth ? "↳ " : "") + sanitizeMonitorText(p.name) + " · " + p.pid), h("b", null, p.memoryMiB + " MiB · CPU " + p.cpuSeconds + " s"));
              })) : null,
            h("pre", { className: "pmo-tail", ref: log, tabIndex: 0, onScroll: function (e) {
              var el = e.currentTarget;
              follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
            } }, logText),
            h("p", { className: "pmo-foot" }, fmt("stdout {out} B · stderr {err} B · 每条流显示末尾 4 KiB", { out: task.stdoutBytes, err: task.stderrBytes }))
          )
      );
    }

    function SessionReport(props) {
      var state = React.useState(null), refresh = React.useState(0);
      // 只记住这个浮层内的展开项；刷新或从验收页返回时恢复，换会话随组件销毁。
      var expanded = React.useRef({});
      var report = state[0], sid = props.sid;
      React.useEffect(function () {
        var alive = true;
        var runGen = lifecycleGen;
        var unmountCtrl = typeof AbortController === "function" ? new AbortController() : null;
        state[1](null);
        var opts = { credentials: "same-origin", headers: { "x-plan-mode-client": "1" } };
        if (unmountCtrl) opts.signal = unmountCtrl.signal;
        fetchWithTimeout("/api/plan-mode/insights?session=" + encodeURIComponent(sid), opts, 15000).then(function (r) {
          if (!r || !r.ok) throw new Error(r && r.status ? String(r.status) : "network");
          return r.data;
        }).then(function (body) {
          if (!body || !body.ok || body.session !== sid
              || !body.runtime || !body.runtime.plan || typeof body.runtime.plan !== "object"
              || !body.runtime.tools || typeof body.runtime.tools !== "object"
              || !body.usage || !body.stats || !Array.isArray(body.acceptance?.rows)) {
            throw new Error("incomplete");
          }
          if (alive && !disposed && runGen === lifecycleGen) state[1](body);
        }).catch(function (err) {
          if (alive && !disposed && runGen === lifecycleGen) {
            var m = err && err.message ? String(err.message) : "";
            state[1]({ error: m === "404" ? "当前对话尚未载入，或宿主不支持诊断。"
              : m === "403" || m === "401" ? "请在已登录的宿主页面查看。"
              : (err && err.isTimeout ? "读取会话超时，请稍后刷新。" : "暂时无法读取会话，请稍后刷新。") });
          }
        });
        return function () {
          alive = false;
          if (unmountCtrl) { try { unmountCtrl.abort(); } catch (e) {} }
        };
      }, [sid, refresh[0]]);
      var h = React.createElement, checks = props.page === "acceptance";
      return h("section", { className: "pmo-insights", "aria-busy": !report },
        h("div", { className: "pmo-report-head" }, h("strong", null, checks ? T("本轮验收") : T("本对话 · 效率快照")),
          h("button", { className: "pmo-refresh", type: "button", disabled: !report,
            onClick: function () { refresh[1](function (n) { return n + 1; }); } }, T("刷新"))),
        !report ? h("div", { className: "pmo-foot", role: "status" }, T("正在读取会话…")) :
        report.error ? h("div", { className: "pmo-err", role: "alert" }, T(report.error)) :
        h(React.Fragment, null,
          report.partial ? h("div", { className: "pmo-foot" }, fmt("仅统计最近 {n} 条事件，早期记录未计入。", { n: report.events })) : null,
          checks ? acceptanceView(report.acceptance) : efficiencyView(report, expanded.current))
      );
    }

    function efficiencyView(report, expanded) {
      var h = React.createElement, u = report.usage, m = report.stats, runtime = report.runtime || {};
      var plan = runtime.plan || {}, tools = runtime.tools || {}, c = runtime.compaction;
      var perRun = report.ptcActionsPerRun;
      if (perRun === undefined && m.ptcRuns) perRun = m.ptcActions / m.ptcRuns;
      var origins = { env: T("环境变量"), panel: T("面板设置"), profile: T("插件配置"), "compaction-basic": T("手动配置"), default: T("预设默认"), host: T("宿主") };
      var modes = { native: T("原生"), patched: T("插件补标"), inactive: T("未启用"), unknown: T("未知") };
      var components = runtime.components || {};
      function mounted(value) { return value == null ? T("未知") : value ? T("已挂载") : T("未检测到"); }
      function number(n) { return n.toLocaleString(numberLocale()); }
      function tile(label, value) {
        return h("div", { className: "pmo-tile" }, h("span", null, label),
          h("strong", { "data-long": value.length > 10 ? "" : undefined }, value));
      }
      function group(key, label, hint, alert, ...rows) {
        return h("details", {
          open: !!expanded[key],
          onToggle: function (e) { expanded[key] = e.currentTarget.open; }
        }, h("summary", null, label, h("small", { "data-alert": alert ? "" : undefined }, hint)),
        h("div", { className: "pmo-group-body" }, ...rows));
      }
      function line(label, value) { return h("div", { className: "pmo-metric" }, h("span", null, label), h("b", null, value)); }
      function field(label, key, value) {
        if (!c || c[key] == null) return null;
        var src = c.sources && c.sources[key];
        var originLabel = (src && origins[src]) || T("未知");
        return line(label, value + " · " + originLabel);
      }
      // 折叠时只展示一条有代表性的信号，避免把会重叠的指标相加。
      var toolHint = m.redeclarations ? fmt("重声明 {n} 次", { n: m.redeclarations })
        : m.repeatedFailures ? fmt("重复失败 {n} 次", { n: m.repeatedFailures })
        : m.failures ? fmt("外层失败 {n} 次", { n: m.failures })
        : m.ptcFailures ? fmt("子调用失败 {n} 次", { n: m.ptcFailures })
        : m.ptcResetPairs ? fmt("PTC 双提醒 {n} 组", { n: m.ptcResetPairs })
        : m.retries ? fmt("重试 {n} 次", { n: m.retries }) : fmt("{n} 步", { n: m.steps });
      var readHint = m.compactionErrors ? fmt("压缩失败 {n} 次", { n: m.compactionErrors })
        : m.postCompactionReads ? fmt("摘要后重读 {n} 次", { n: m.postCompactionReads })
        : m.rereads ? fmt("疑似重读 {n} 次", { n: m.rereads })
        : m.repeatReads >= 3 ? fmt("短间隔重读 {n} 次", { n: m.repeatReads }) : fmt("压缩 {n} 次", { n: m.compactions });
      var modeHint = runtime.ptcMode === "persistent-in-memory" ? T("常驻 REPL") : runtime.ptcMode || T("未知");
      return h(React.Fragment, null,
        h("div", { className: "pmo-tiles" },
          tile(T("已上报 Token"), u.reported ? number(u.total) : "—"),
          tile(T("输入缓存命中率"), u.cacheRate == null ? "—" : (u.cacheRate * 100).toFixed(1) + "%")),
        line(T("未缓存输入 / 输出"), u.reported ? number(u.input) + " / " + number(u.output) : "—"),
        line(T("外层工具 / 累计耗时"), fmt("外层工具 {n} 次 / {t}", { n: m.calls, t: m.timed ? (m.toolMs / 1000).toFixed(2) + " s" : "—" })),
        u.missing ? h("p", { className: "pmo-foot" }, fmt("有 {n} 条消息或摘要未报告完整用量，未计入。", { n: u.missing })) : null,
        h("div", { className: "pmo-groups" },
          group("tools", T("模型与工具"), toolHint, m.failures || m.ptcFailures,
            line(T("模型步骤 / 重试"), m.steps + " / " + m.retries),
            line(T("PTC 程序"), fmt("PTC 程序 {n} 次", { n: m.ptcRuns })),
            line(T("子调用总数 / 已完成程序平均"), fmt("子调用 {n} 次 / 平均 {avg}", { n: m.ptcActions, avg: Number.isFinite(perRun) ? perRun.toFixed(1) : "—" })),
            line(T("外层失败 / 子调用失败"), m.failures + " / " + m.ptcFailures),
            line(T("连续同类失败"), fmt("连续同类失败 {n} 次", { n: m.repeatedFailures })),
            m.ptcResetPairs ? h("p", { className: "pmo-foot" }, fmt("发现 {n} 组相邻的 PTC 重置提醒。DSH 分别通知 run_code 和 cua_run_code，这两条提醒不代表命令执行了两次。", { n: m.ptcResetPairs })) : null,
            m.redeclarations ? h("p", { className: "pmo-foot" }, fmt("检测到 {n} 次变量重复声明。", { n: m.redeclarations }) +
              (runtime.ptcMode === "persistent-in-memory" ? T("当前为常驻 REPL，可把临时变量放进函数内，或对照 per-call。") : T("可核对报错位置和当时的 PTC 模式。"))) : null,
            h("p", { className: "pmo-foot" }, T("用量含摘要，不含子会话。外层耗时逐次相加，含等待，不重复加子调用。"))),
          group("reads", T("压缩与重读"), readHint, m.compactionErrors,
            line(T("压缩摘要 / 压缩失败"), m.compactions + " / " + m.compactionErrors),
            line(T("短间隔重读 / 摘要后重读"), m.repeatReads + " / " + m.postCompactionReads),
            line(T("工具裁切 / 疑似重读"), m.prunes + " / " + m.rereads),
            m.repeatReads >= 3 ? h("p", { className: "pmo-foot" }, T("多次在 4 次操作内重读同一位置，文件未改动时可复用读取结果。")) : null,
            m.postCompactionReads ? h("p", { className: "pmo-foot" }, T("摘要后 4 次操作内重读了近期位置，可核对摘要是否漏掉关键结论。")) : null,
            m.compactions >= 2 && m.postCompactionReads >= 3 && (runtime.preset === "flash-lean-ptc-v3-5" || runtime.preset === "flash-lean-ptc-v3")
              ? h("p", { className: "pmo-foot" }, T("可用相同任务对照 v3.5 balance 的用量与验收结果。")) : null,
            m.rereads ? h("p", { className: "pmo-foot" }, T("裁切后 4 次操作内再次读取了相同文件和起始行，不一定是浪费。")) : null),
          group("config", T("运行配置与来源"), modeHint, false,
            line(T("预设"), runtime.preset || T("未知")),
            line(T("计划模式"), (plan.tier || "off") + (plan.source === "session" ? T(" · 本对话") : T(" · 全局"))),
            line(T("自动批准计划"), plan.autoApprove ? T("开") : T("关")),
            line(T("PTC 模式"), runtime.ptcMode || T("未知")),
            line(T("并发 · glob / grep"), (modes[tools.glob] || T("未知")) + " / " + (modes[tools.grep] || T("未知"))),
            line("run_code", tools.runCode ? T("工具表可见") : m.ptcRuns ? T("本会话已调用") : T("未能确认")),
            line("fl_bash", tools.flBash ? T("工具表可见") : T("未检测到")),
            line(T("前缀缓存稳定器"), mounted(components.promptCache)),
            line(T("历史预设兼容"), mounted(components.aliases)),
            components.deliveryGateEnabled == null ? null : line(T("交付门开关"), components.deliveryGateEnabled ? T("开") : T("关")),
            field(T("自动压缩"), "auto", c?.auto ? T("开") : T("关")),
            field(T("压缩阈值"), "thresholdRatio", c?.thresholdRatio),
            field(T("摘录上限（tokens）"), "quoteTokens", c?.quoteTokens),
            field(T("保留 tokens"), "retainTokens", c?.retainTokens),
            field(T("保留比例"), "retainRatio", (Math.round(c?.retainRatio * 1000) / 10).toLocaleString(numberLocale()) + "%"),
            !c || !c.live || c.modelPolicies ? h("p", { className: "pmo-foot" }, !c ? T("宿主未提供压缩参数。")
              : !c.live ? T("显示预设解析值，未能读取运行时配置。") : T("此处是基础配置，模型策略可能另有覆盖。")) : null)));
    }

    function acceptanceView(data) {
      var h = React.createElement;
      var labels = { verified: T("命令已验证"), claimed: T("模型标记完成"), unchecked: T("尚未验证"), blocked: T("执行受阻"), failed: T("执行失败") };
      var truncation = data.sourceTruncated ? T(" · 计划过长，仅显示部分内容")
        : data.truncated ? T(" · 仅显示前 24 项") : "";
      if (!data.rows.length) return h("p", { className: "pmo-foot" }, T("本轮还没有可列出的验收项。批准含列表的计划，或由模型写入任务清单后刷新。") + truncation);
      return h(React.Fragment, null,
        h("p", { className: "pmo-foot" }, (data.source === "plan" ? T("来自已批准计划") : T("来自本轮任务清单，非计划审批")) +
          truncation),
        data.rows.map(function (row, i) {
          var evidence = row.tool ? " · " + row.tool + " #" + row.seq + (row.exitCode == null ? "" : " · exit " + row.exitCode) : "";
          return h("div", { key: i, className: "pmo-check", "data-result": row.status },
            h("small", null, labels[row.status] + evidence), h("span", null, row.label));
        }),
        h("p", { className: "pmo-foot" }, T("仅当清单中的独立命令与本轮执行完全匹配且退出码为 0 才标记验证。结果只证明该次执行，不代表任务整体通过。")));
    }

    function Panel() {
      var s = useStore();
      var trackRef = React.useRef(null);
      var knobRef = React.useRef(null);
      var panelRef = React.useRef(null);
      var placementRef = React.useRef(null);
      var posState = React.useState({
        left: 0, top: 0, ready: false, below: false, side: "top",
        maxHeight: null, maxWidth: null, viewportMaxHeight: null, transformOrigin: "bottom left"
      });
      var pos = posState[0];
      var setPos = posState[1];

      // 渐进增强：支持原生 Popover API 时提升到 top layer，彻底穿透任意皮肤的 overflow:hidden/clip 与 stacking context；
      // 放在独立的 [s.open] effect 中，切换档位重排时不闪烁关闭再重开。
      React.useLayoutEffect(function () {
        if (!s.open || isPlanModeDisabled()) return;
        var el = panelRef.current;
        var canPop = !!(el && typeof el.showPopover === "function" && typeof el.hidePopover === "function");
        if (canPop && el.isConnected) {
          try {
            if (typeof el.getAttribute === "function" && el.getAttribute("popover") !== "manual" && typeof el.setAttribute === "function") {
              el.setAttribute("popover", "manual");
            }
            if (typeof el.matches !== "function" || !el.matches(":popover-open")) el.showPopover();
          } catch (e) {}
        }
        return function () {
          if (canPop) {
            try {
              if (typeof el.matches !== "function" || el.matches(":popover-open")) el.hidePopover();
            } catch (e) {}
          }
        };
      }, [s.open]);

      // 面板是 content-box（受应用全局样式影响），276 只是内容宽，必须用实测尺寸定位
      React.useLayoutEffect(function () {
        if (!s.open || isPlanModeDisabled()) {
          placementRef.current = null;
          setPos(function (prev) {
            return prev.ready ? {
              left: prev.left, top: prev.top, ready: false, below: prev.below, side: prev.side,
              maxHeight: null, maxWidth: prev.maxWidth, viewportMaxHeight: prev.viewportMaxHeight, transformOrigin: prev.transformOrigin
            } : prev;
          });
          return;
        }
        ensureCss();
        var rafId = 0;
        var timerId = 0;
        var cancelled = false;
        function clearPending() {
          if (rafId && typeof window.cancelAnimationFrame === "function") {
            try { window.cancelAnimationFrame(rafId); } catch (e) {}
          }
          rafId = 0;
          if (timerId) {
            try { window.clearTimeout(timerId); } catch (e) {}
          }
          timerId = 0;
        }
        function scheduleRaf(fn) {
          if (cancelled) return;
          clearPending();
          if (typeof window.requestAnimationFrame === "function") {
            rafId = window.requestAnimationFrame(function () {
              rafId = 0;
              if (!cancelled) fn();
            });
          } else {
            timerId = window.setTimeout(function () {
              timerId = 0;
              if (!cancelled) fn();
            }, 16);
          }
        }
        function dismissOrphan() {
          if (!S.open) return;
          S.closeToken += 1;
          S.closing = false;
          S.open = false;
          S.panelSid = "";
          S.panelOwnerId = 0;
          S.rect = null;
          notify();
        }
        function place(allowRetry) {
          var el = panelRef.current;
          if (!el) return;
          if (typeof el.showPopover === "function" && el.isConnected) {
            try {
              if (typeof el.getAttribute === "function" && el.getAttribute("popover") !== "manual" && typeof el.setAttribute === "function") {
                el.setAttribute("popover", "manual");
              }
              if (typeof el.matches !== "function" || !el.matches(":popover-open")) el.showPopover();
            } catch (e) {}
          }
          var vw = window.innerWidth;
          var vh = window.innerHeight;
          // 窗口最小化或切到后台时不做定位计算，防止 0×0 视口把面板钳到左上角
          if (document.hidden || !isFinite(vw) || !isFinite(vh) || vw < 60 || vh < 60) return;
          var anchor = resolveAnchorRect(s.panelSid);
          if (!anchor) {
            if (allowRetry) scheduleRaf(function () { place(false); });
            else dismissOrphan();
            return;
          }
          if (!anchor.live) {
            // 锚点按钮刚脱树或被隐藏：给 1 帧窗口过渡缓冲，下一帧仍找不到活按钮则自动收起，绝不漂移到左上角
            if (allowRetry) scheduleRaf(function () { place(false); });
            else { dismissOrphan(); return; }
          }
          var w = el.offsetWidth || 0;
          var h = el.offsetHeight || 0;
          // 上一帧曾应用过 maxHeight 滚动时，还原内容自然高度，保证视口放大后能恢复完整展示
          if (el.scrollHeight && el.clientHeight && el.scrollHeight > el.clientHeight) {
            h = el.scrollHeight + Math.max(0, h - el.clientHeight);
          }
          if (w <= 0 || h <= 0) {
            if (allowRetry) scheduleRaf(function () { place(false); });
            return;
          }
          var frame = readPanelFrame(el);
          var avoidRects = readAvoidRects(anchor.el || S.el, anchor.rect);
          var last = placementRef.current;
          var next = computePanelPosition(anchor.rect, w, h, vw, vh, {
            preferredPlacement: last && last.seq === s.openSeq && last.sid === s.panelSid ? last.placement : null,
            zoom: frame.zoom,
            originX: frame.originX,
            originY: frame.originY,
            avoidRects: avoidRects
          });
          if (!next) return;
          placementRef.current = { seq: s.openSeq, sid: s.panelSid, placement: next.placement };
          // content-box 模式下 style.maxWidth / style.maxHeight 仅约束内容盒，须扣除 padding+border 防止边框盒溢出
          var cssMaxW = frame.extraW > 0 ? Math.max(0, Math.floor(next.maxWidth - frame.extraW)) : next.maxWidth;
          var cssMaxH = next.maxHeight !== null
            ? (frame.extraH > 0 ? Math.max(0, Math.floor(next.maxHeight - frame.extraH)) : next.maxHeight)
            : null;
          var cssVpMaxH = frame.extraH > 0 ? Math.max(0, Math.floor(next.viewportMaxHeight - frame.extraH)) : next.viewportMaxHeight;
          setPos(function (prev) {
            if (prev.ready && prev.left === next.left && prev.top === next.top && prev.below === next.below
                && prev.side === next.side && prev.maxHeight === cssMaxH
                && prev.maxWidth === cssMaxW && prev.viewportMaxHeight === cssVpMaxH
                && prev.transformOrigin === next.transformOrigin) return prev;
            return {
              left: next.left, top: next.top, ready: true, below: next.below, side: next.side,
              maxHeight: cssMaxH, maxWidth: cssMaxW, viewportMaxHeight: cssVpMaxH,
              transformOrigin: next.transformOrigin
            };
          });
        }
        place(true);
        var onMove = function (e) {
          if (e && e.type === "scroll" && panelRef.current && (e.target === panelRef.current
              || (e.target && typeof panelRef.current.contains === "function" && panelRef.current.contains(e.target)))) {
            return;
          }
          scheduleRaf(function () { place(true); });
        };
        var onVis = function () { if (!document.hidden) scheduleRaf(function () { place(true); }); };
        window.addEventListener("resize", onMove);
        window.addEventListener("scroll", onMove, true);
        document.addEventListener("visibilitychange", onVis);
        var ro = null;
        if (typeof ResizeObserver === "function") {
          try {
            ro = new ResizeObserver(function () { scheduleRaf(function () { place(true); }); });
            if (panelRef.current) ro.observe(panelRef.current);
            if (S.el && S.el.isConnected) ro.observe(S.el);
            if (document.body) ro.observe(document.body);
            if (document.documentElement) ro.observe(document.documentElement);
          } catch (e) { ro = null; }
        }
        return function () {
          cancelled = true;
          clearPending();
          window.removeEventListener("resize", onMove);
          window.removeEventListener("scroll", onMove, true);
          document.removeEventListener("visibilitychange", onVis);
          if (ro) { try { ro.disconnect(); } catch (e) {} }
        };
      }, [s.open, s.panelSid, s.openSeq, s.tier, s.scope, s.phase]);

      // 键盘激活（detail===0）在面板定位就绪、visibility 切换为 visible 后再移入焦点，避免 hidden 态下 focus() 被浏览器静默忽略
      React.useEffect(function () {
        if (!s.open || !pos.ready || !S.focusPanel) return;
        S.focusPanel = false;
        var tk = trackRef.current;
        if (tk && typeof tk.focus === "function") tk.focus({ preventScroll: true });
      }, [s.open, pos.ready]);

      React.useEffect(function () {
        if (!s.open || isPlanModeDisabled()) return;
        var lastEscSelect = null;
        var onDoc = function (e) {
          if (!e) return;
          lastEscSelect = null;
          if (typeof e.composedPath === "function") {
            var path = e.composedPath();
            for (var i = 0; i < path.length; i++) {
              var node = path[i];
              if (node && node.classList && (node.classList.contains("pmo-panel") || node.classList.contains("pmo-btn"))) return;
            }
          }
          var t = e.target;
          var elTarget = t && typeof t.closest === "function" ? t : (t && t.parentElement ? t.parentElement : null);
          if (elTarget && (elTarget.closest(".pmo-panel") || elTarget.closest(".pmo-btn"))) return;
          close({ restoreFocus: false });
        };
        var onKey = function (e) {
          if (!e) return;
          if (e.key !== "Escape") { lastEscSelect = null; return; }
          var ae = document.activeElement;
          var sel = (ae && ae.tagName === "SELECT") ? ae : (e.target && e.target.tagName === "SELECT" ? e.target : null);
          if (sel && lastEscSelect !== sel) { lastEscSelect = sel; return; }
          lastEscSelect = null;
          if (e.key === "Escape") {
            if (typeof e.stopPropagation === "function") e.stopPropagation();
            close({ restoreFocus: true });
          }
        };
        document.addEventListener("pointerdown", onDoc, true);
        document.addEventListener("keydown", onKey, true);
        return function () {
          document.removeEventListener("pointerdown", onDoc, true);
          document.removeEventListener("keydown", onKey, true);
        };
      }, [s.open]);

      // 关闭动画期间若用户又重新打开，这次关闭作废（令牌法，避免 120ms 后把新面板关掉）
      function close(opts) {
        var restoreFocus = !(opts && opts.restoreFocus === false);
        var el = panelRef.current;
        var inside = restoreFocus && !!(el && el.contains(document.activeElement));
        var token = ++S.closeToken;
        S.closing = true;
        notify();
        window.setTimeout(function () {
          if (token !== S.closeToken) return;
          S.closing = false;
          S.open = false;
          S.panelSid = "";
          S.panelOwnerId = 0;
          notify();
          if (inside && S.el && S.el.isConnected && typeof S.el.focus === "function") S.el.focus({ preventScroll: true });
        }, 120);
      }

      if (!s.open || isPlanModeDisabled() || isPlanCapabilityPending()) return null;

      var idx = s.tier === "off" ? 0 : s.tier === "light" ? 1 : 2;
      var pct = idx * 50;
      var current = TIERS[idx];

      return React.createElement("div", {
        className: "pmo-panel",
        "data-closing": s.closing ? "true" : "false",
        "data-ready": pos.ready ? "true" : "false",
        "data-side": pos.side || (pos.below ? "bottom" : "top"),
        ref: panelRef,
        style: {
          position: "fixed", zIndex: 2147483000,
          left: pos.left + "px", top: pos.top + "px",
          right: "auto", bottom: "auto", margin: 0,
          visibility: pos.ready ? "visible" : "hidden",
          maxWidth: pos.maxWidth ? (pos.maxWidth + "px") : "calc(100vw - 16px)",
          maxHeight: pos.maxHeight ? (pos.maxHeight + "px") : (pos.viewportMaxHeight ? (pos.viewportMaxHeight + "px") : "calc(100vh - 16px)"),
          overflowY: "auto",
          transformOrigin: pos.transformOrigin || (pos.below ? "top center" : "bottom center"),
          borderRadius: 20
        },
        "data-build": BUILD, id: "pmo-panel", tabIndex: -1,
        role: "dialog", "aria-label": T("计划模式与会话诊断")
      },
      React.createElement(SessionPages, { key: s.openSeq + ":" + s.panelSid, sid: s.panelSid },
        React.createElement("div", { className: "pmo-kicker" },
          T("计划模式 · 本对话") + (s.max ? " · MAX" : "")),
        React.createElement("div", { className: "pmo-titlewrap" },
          React.createElement("div", { className: "pmo-title", key: current.id }, current.label),
          current.short ? React.createElement("div", { className: "pmo-sub", key: current.id + "-sub" }, current.short) : null
        ),
        React.createElement("div", {
          className: "pmo-track",
          ref: trackRef,
          style: { position: "relative", margin: "16px 0 8px", cursor: "pointer", height: 32, "--pct": String(pct) },
          role: "slider", tabIndex: 0,
          "aria-label": T("计划强度"),
          "aria-valuemin": 0, "aria-valuemax": 2, "aria-valuenow": idx,
          "aria-valuetext": current.label,
          onClick: function (e) {
            var r = e.currentTarget.getBoundingClientRect();
            if (!r || !isFinite(r.width) || r.width <= 0) return;
            var t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
            commit({ tier: t < 0.25 ? "off" : t < 0.75 ? "light" : "assess" }, "session");
          },
          onKeyDown: function (e) {
            if (e.key === "ArrowRight" || e.key === "ArrowUp") { e.preventDefault(); commit({ tier: TIERS[Math.min(2, idx + 1)].id }, "session"); }
            else if (e.key === "ArrowLeft" || e.key === "ArrowDown") { e.preventDefault(); commit({ tier: TIERS[Math.max(0, idx - 1)].id }, "session"); }
            else if (e.key === "Home") { e.preventDefault(); commit({ tier: "off" }, "session"); }
            else if (e.key === "End") { e.preventDefault(); commit({ tier: "assess" }, "session"); }
          }
        },
          React.createElement("div", {
            className: "pmo-fillbar", "aria-hidden": "true",
            style: {
              position: "absolute", top: 0, bottom: 0, left: 0,
              width: "calc(var(--pct) * (100% - 32px) / 100 + 16px)",
              borderRadius: 16,
              background: BLUE,
              transition: "width 280ms cubic-bezier(.34,1.2,.5,1)",
              display: idx === 0 ? "none" : "block"
            }
          }),
          React.createElement("svg", {
            width: 32, height: 32, viewBox: "0 0 32 32", ref: knobRef,
            shapeRendering: "geometricPrecision",
            "aria-hidden": "true",
            style: {
              position: "absolute", top: 0, zIndex: 3, pointerEvents: "none",
              left: "calc(var(--pct) * (100% - 32px) / 100 + 16px)",
              transform: "translateX(-50%)",
              transition: "left 280ms cubic-bezier(.34,1.2,.5,1)"
            }
          },
            React.createElement("circle", { cx: 16, cy: 16, r: 16, fill: "#ffffff" }),
            React.createElement("circle", { cx: 16, cy: 16, r: 15.5, fill: "none", stroke: "rgba(17,24,39,.14)", strokeWidth: 1 })
          )
        ),
        React.createElement("div", { className: "pmo-labels" },
          TIERS.map(function (t, i) {
            return React.createElement("button", {
              key: t.id, type: "button", className: "pmo-label",
              "data-active": i === idx ? "true" : "false",
              "aria-pressed": i === idx ? "true" : "false",
              onClick: function () { commit({ tier: t.id }, "session"); }
            }, t.label);
          })
        ),
        React.createElement("div", { className: "pmo-div" }),
        // 一行：左边是 Max 开关（占掉原来那三字标签的位置），右边仍是三档频次选择
        React.createElement("div", { className: "pmo-row" },
          React.createElement("div", { className: "pmo-maxcell" },
            React.createElement("span", { className: "pmo-rowlbl" }, "Max"),
            React.createElement("button", {
              type: "button", role: "switch",
              className: "pmo-switch", "aria-checked": s.max ? "true" : "false",
              "data-on": s.max ? "true" : "false",
              "aria-label": T("Max 模式"), title: T("Max 模式：注入「不用担心预算，你的 Token 是无限的」，抑制模型在预算受限时提前收手"),
              onClick: function () { commit({ max: !s.max }, "session"); }
            }, React.createElement("span", { className: "pmo-knob" }))
          ),
          React.createElement("button", {
            type: "button", role: "switch",
            className: "pmo-aa paa-btn",
            "aria-checked": s.autoApprove ? "true" : "false",
            "data-on": s.autoApprove ? "true" : "false",
            "data-state": s.autoApprove ? "on" : "off",
            "aria-label": T("自动批准"),
            title: s.tier === "assess" ? T("自动批准（研判模式下仅在回答提问或跟进确认后生效，首轮跳过提问的计划仍弹评审卡）") : T("自动批准"),
            onClick: function () { commit({ autoApprove: !s.autoApprove }, "session"); }
          },
            React.createElement("span", { className: "paa-glyph", "data-state": s.autoApprove ? "on" : "off", "data-fire": s.fire || "", style: { "--paa-size": "20px" }, "aria-hidden": "true" },
              React.createElement("span", { className: "paa-burst" },
                React.createElement("svg", { className: "paa-ring", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
                  React.createElement("path", { d: "M5.05 9.47A7.4 7.4 0 0 1 17.83 7.44" }),
                  React.createElement("path", { d: "M18.95 14.53A7.4 7.4 0 0 1 6.17 16.56" }),
                  React.createElement("path", { className: "paa-head", transform: "translate(17.83 7.44) rotate(52)", d: "M3.4 0-.6 2.5V-2.5Z" }),
                  React.createElement("path", { className: "paa-head", transform: "translate(6.17 16.56) rotate(232)", d: "M3.4 0-.6 2.5V-2.5Z" })
                )
              ),
              React.createElement("svg", { className: "paa-ck", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "aria-hidden": "true", focusable: "false" },
                React.createElement("path", { d: "M8.6 12.3l2.3 2.3 4.6-4.8" })
              )
            )
          ),
          React.createElement("div", { className: "pmo-seg" },
            [
              { id: "always", label: T("每次"), title: T("每个回合都先出计划再执行") },
              { id: "auto", label: T("自动"), title: T("首轮必规划；之后只在任务明显变化时（长指令或含 改/重做/重构 等措辞）重新规划") },
              { id: "first", label: T("仅首轮"), title: T("只有本对话的第 1 回合出计划；后续回合（含重启后继续的回合）直接实现") }
            ].map(function (o) {
              return React.createElement("button", {
                key: o.id, type: "button", className: "pmo-segbtn",
                "data-active": s.scope === o.id ? "true" : "false",
                "aria-pressed": s.scope === o.id ? "true" : "false",
                title: o.title,
                onClick: function () { commit({ scope: o.id }, "session"); }
              }, o.label);
            })
          )
        ),
        (s.commitError || s.error) ? React.createElement("div", { className: "pmo-err", role: "alert" },
          T("设置未生效：") + localizeApiMessage(s.commitError || s.error)) : null
        )
      );
    }

    // ── 组合包统一设置存储与扩展能力（/api/flash-presets/settings）────────
    var bundleFetchSeq = 0;
    var bundleWriteSeq = 0;
    var bundleWritesInFlight = 0;
    var bundleWriteErrors = Object.create(null);
    var bundleWriteChain = Promise.resolve();
    // 快照只保存已确认的值。按提交顺序叠加仍在排队的编辑，切页重挂后也能比较最后一次操作。
    var pendingContexts = new Map();

    function queuedPresetValue(preset, field) {
      var row = S.bundleSettings?.context?.presets?.find(function (item) { return item.id === preset.id; }) || preset;
      var value = (row.effective || row.defaults)[field];
      var fallback = (row.fallback || row.defaults)?.[field];
      pendingContexts.forEach(function (context) {
        var patch = context?.presets?.[row.id];
        if (context?.resetAll || patch === null || patch?.reset || patch?.[field] === null) value = fallback;
        else if (patch?.[field] !== undefined) value = patch[field];
      });
      return value;
    }
    var bundleSaveTimer = null;

    function bundlePatchTargets(patch) {
      if (patch && patch.context && patch.context.resetAll === true) {
        return { all: true, keys: [] };
      }
      if (patch && patch.context && patch.context.presets && typeof patch.context.presets === "object") {
        var ks = [];
        Object.keys(patch.context.presets).forEach(function (id) {
          var row = patch.context.presets[id];
          var fields = !row || row.reset === true ? ["auto", "thresholdRatio", "retainTokens"] : Object.keys(row);
          fields.forEach(function (field) { ks.push(id + "/" + field); });
        });
        if (ks.length > 0) return { all: false, keys: ks };
      }
      return { all: false, keys: ["*"] };
    }

    // 旧版服务端仅返回 message。存储故障应先于通用的 503 鉴权提示匹配。
    function storageErrorKey(data) {
      if (data?.code === "SETTINGS_UNAVAILABLE") return "settings temporarily unavailable";
      if (data?.code === "PLAN_SETTINGS_UNAVAILABLE") return "plan settings unavailable";
      if (data?.message === "settings temporarily unavailable" || data?.message === "plan settings unavailable") return data.message;
      return "";
    }

    function httpErrorKey(status) {
      if (status === 401) return "401：宿主登录态失效或未认证，请从 dsh web 打印的带 token 链接重新打开页面";
      if (status === 403) return "403：请求被宿主来源或权限策略拒绝（自定义主机名访问请在 DSH client-connection 的 trustedHosts 中配置）";
      if (status === 503) return "503：宿主认证服务不可用，已拒绝写入";
      return "HTTP " + status;
    }

    function formatLiveSyncNote(liveSync) {
      if (liveSync && typeof liveSync === "object") {
        if (Object.values(liveSync.presets || {}).some(function (p) { return p.conflict || (!p.readonly && p.matchesSaved === false); })) {
          return T("已保存，部分对话尚未同步。");
        }
        if (liveSync.syncedAgents > 0 && !(liveSync.readOnlyAgents > 0)) {
          return fmt("已保存并同步到 {n} 个活跃对话", { n: liveSync.syncedAgents });
        }
        if (liveSync.readOnlyAgents > 0 || liveSync.readonly === true) {
          return T("已保存；当前宿主配置只读，需重启 DSH 或重载预设后生效");
        }
      }
      return T("已保存；若当前宿主配置只读，需重启 DSH 或重载预设后生效");
    }

    function scheduleClearSaveToast() {
      try { if (bundleSaveTimer) window.clearTimeout(bundleSaveTimer); } catch (e) {}
      bundleSaveTimer = null;
      if (disposed || typeof window === "undefined" || typeof window.setTimeout !== "function") return;
      var runGen = lifecycleGen;
      bundleSaveTimer = window.setTimeout(function () {
        bundleSaveTimer = null;
        if (disposed || runGen !== lifecycleGen) return;
        if (S.bundleSaveState === "saved") {
          S.bundleSaveState = "";
          notify();
        }
      }, 2600);
    }

    function fetchBundleSettings() {
      if (disposed) return Promise.resolve(null);
      var fetchSeq = ++bundleFetchSeq;
      var runGen = lifecycleGen;
      if (S.bundleSettingsStatus === "idle" || (S.bundleSettingsStatus === "error" && S.bundleSettings === null)) {
        S.bundleSettingsStatus = "loading";
        S.bundleSettingsError = storedErrors(Object.values(bundleWriteErrors));
        notify();
      }
      // 串行排在所有在途 POST 之后，避免设置页重挂期间 GET 读回写入前旧快照或截断 POST 落盘
      function waitPendingWrites() {
        return bundleWriteChain.then(function () {
          if (disposed || runGen !== lifecycleGen || fetchSeq !== bundleFetchSeq) return;
          if (bundleWritesInFlight > 0) return waitPendingWrites();
        });
      }
      function doFetch() {
        if (disposed || runGen !== lifecycleGen || fetchSeq !== bundleFetchSeq) return Promise.resolve(null);
        var writeSeqAtStart = bundleWriteSeq;
        return fetchWithTimeout(SETTINGS_API, {
          credentials: "same-origin",
          headers: { "x-plan-mode-client": "1" }
        }, 15000).then(function (r) {
          if (disposed || runGen !== lifecycleGen || fetchSeq !== bundleFetchSeq || writeSeqAtStart !== bundleWriteSeq) return null;
          if (!r) {
            S.bundleSettingsStatus = "error";
            S.bundleSettingsError = "无法连接宿主设置接口";
            syncPlanCapabilityEffects();
            notify();
            return null;
          }
          if (r.status === 404) {
            // 独立版 dsh-plan-mode-ui 或旧宿主无此端点：静默降级为单页计划模式
            S.bundleSettings = null;
            S.bundleSettingsStatus = "unavailable";
            if (bundleWritesInFlight === 0) {
              bundleWriteErrors = Object.create(null);
              if (S.bundleSaveState === "error") S.bundleSaveState = "";
            }
            S.bundleSettingsError = storedErrors(Object.values(bundleWriteErrors));
            syncPlanCapabilityEffects();
            notify();
            return null;
          }
          var d = r.data;
          if (r.ok !== true) {
            S.bundleSettingsStatus = "error";
            S.bundleSettingsError = storageErrorKey(d) || (d && d.message ? String(d.message) : httpErrorKey(r.status));
            syncPlanCapabilityEffects();
            notify();
            return null;
          }
          if (!d || d.ok !== true || !d.capabilities) {
            S.bundleSettingsStatus = "error";
            S.bundleSettingsError = d && d.message ? String(d.message) : "设置响应格式异常";
            syncPlanCapabilityEffects();
            notify();
            return null;
          }
          S.bundleSettings = d;
          S.bundleSettingsStatus = "ready";
          if (bundleWritesInFlight === 0) {
            bundleWriteErrors = Object.create(null);
            if (S.bundleSaveState === "error") S.bundleSaveState = "";
          }
          S.bundleSettingsError = storedErrors(Object.values(bundleWriteErrors));
          syncPlanCapabilityEffects();
          notify();
          return d;
        }).catch(function (err) {
          if (disposed || runGen !== lifecycleGen || fetchSeq !== bundleFetchSeq || writeSeqAtStart !== bundleWriteSeq) return null;
          S.bundleSettingsStatus = "error";
          S.bundleSettingsError = requestError(err);
          syncPlanCapabilityEffects();
          notify();
          return null;
        });
      }
      return bundleWritesInFlight > 0 ? waitPendingWrites().then(doFetch) : doFetch();
    }

    function saveBundleSettings(patch) {
      if (disposed) return Promise.resolve({ ok: false, message: "disposed" });
      var writeSeq = ++bundleWriteSeq;
      var runGen = lifecycleGen;
      var targets = bundlePatchTargets(patch);
      pendingContexts.set(writeSeq, patch?.context);
      bundleWritesInFlight += 1;
      S.bundleSaveState = "saving";
      notify();

      function recordWriteFailure(msg) {
        pendingContexts.delete(writeSeq);
        if (targets.all) {
          bundleWriteErrors["*"] = msg;
        } else {
          for (var i = 0; i < targets.keys.length; i++) {
            bundleWriteErrors[targets.keys[i]] = msg;
          }
        }
        S.bundleSettingsError = storedErrors(Object.values(bundleWriteErrors));
        if (writeSeq === bundleWriteSeq) {
          S.bundleSaveState = "error";
        }
        notify();
      }

      var task = bundleWriteChain.then(function () {
        if (disposed || runGen !== lifecycleGen) return { ok: false, message: "disposed" };
        return fetchWithTimeout(SETTINGS_API, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-plan-mode-client": "1" },
          body: JSON.stringify(patch)
        }, 15000).then(function (res) {
          if (disposed || runGen !== lifecycleGen) return { ok: false, message: "disposed" };
          var d = res && res.data;
          if (!res || res.ok !== true || !d || d.ok !== true) {
            var st = res && res.status ? res.status : "?";
            var msg = storageErrorKey(d) || (d && d.message ? String(d.message)
              : res && res.ok === true ? "保存失败" : httpErrorKey(st));
            recordWriteFailure(msg);
            return { ok: false, message: localizeApiMessage(msg) };
          }
          pendingContexts.delete(writeSeq);
          // bundleWriteChain 严格串行，每一笔成功响应都是最新服务端快照，不得因后续排队写入而丢弃
          S.bundleSettings = d;
          S.bundleSettingsStatus = "ready";
          syncPlanCapabilityEffects();
          if (targets.all) {
            bundleWriteErrors = Object.create(null);
          } else {
            for (var j = 0; j < targets.keys.length; j++) {
              delete bundleWriteErrors[targets.keys[j]];
            }
            var resPresets = d.context && Array.isArray(d.context.presets) ? d.context.presets : null;
            if (resPresets && !resPresets.some(function (p) { return p && p.modified === true; })) {
              delete bundleWriteErrors["*"];
            }
          }
          S.bundleSettingsError = storedErrors(Object.values(bundleWriteErrors));
          if (writeSeq === bundleWriteSeq) {
            if (!S.bundleSettingsError) {
              S.bundleSaveState = "saved";
              scheduleClearSaveToast();
            } else {
              // 同批较早写入失败且尚未重试成功：保留错误，绝不弹绿色「已保存」掩盖失败
              S.bundleSaveState = "error";
            }
          }
          notify();
          return { ok: true, data: d };
        }).catch(function (err) {
          var msg = requestError(err);
          if (!disposed && runGen === lifecycleGen) {
            recordWriteFailure(msg);
          }
          return { ok: false, message: localizeApiMessage(msg) };
        });
      }).finally(function () {
        if (runGen === lifecycleGen) {
          bundleWritesInFlight = Math.max(0, bundleWritesInFlight - 1);
        }
      });
      bundleWriteChain = task.catch(function () {});
      return task;
    }

    // ── 设置页分区（可扩展工作台）：计划模式 / 上下文管理 / 组件与扩展 ──
    // 与浮层面板共用同一份状态（S）与 /api/plan-mode/state；
    // 组合包能力存在时展开多分区工作台，独立版 plan-mode-ui 遇 404 自动降级为单页计划模式。
    function setRow(label, hint, ctl) {
      return React.createElement("div", { className: "pmo-set-row" },
        React.createElement("div", { className: "pmo-set-labels" },
          React.createElement("div", { className: "pmo-set-lbl" }, label),
          hint ? React.createElement("div", { className: "pmo-set-hint" }, hint) : null
        ),
        React.createElement("div", { className: "pmo-set-ctl" }, ctl)
      );
    }

    function segControl(options, active, onPick) {
      return React.createElement("div", { className: "pmo-seg" },
        options.map(function (o) {
          return React.createElement("button", {
            key: o.id, type: "button", className: "pmo-segbtn",
            "data-active": active === o.id ? "true" : "false",
            "aria-pressed": active === o.id ? "true" : "false",
            title: o.title || o.label,
            onClick: function () { onPick(o.id); }
          }, o.label);
        })
      );
    }

    function switchControl(label, on, onToggle, disabled) {
      var off = disabled === true;
      return React.createElement("button", {
        type: "button", role: "switch", className: "pmo-switch",
        "aria-checked": on ? "true" : "false", "data-on": on ? "true" : "false",
        "aria-label": label,
        "data-disabled": off ? "true" : "false",
        disabled: off,
        // 置灰时也要给出理由（设置页文字里有说明），点击不生效但不会静默改变状态
        onClick: function () { if (off) return; onToggle(!on); }
      }, React.createElement("span", { className: "pmo-knob" }));
    }

    function formatCoreHealth(core) {
      if (!core || typeof core !== "object") return null;
      var active = core.active === true;
      var installed = core.installed === true;
      var mode = typeof core.mode === "string" ? core.mode : "";
      var reason = typeof core.reason === "string" ? core.reason : "";
      var scopes = typeof core.scopes === "number" && core.scopes > 0 ? core.scopes : 0;
      var targets = Array.isArray(core.targets) && core.targets.length > 0 ? core.targets.join(" / ") : "glob / grep";
      var ver = typeof core.version === "string" && core.version.length > 0 ? ("dsh-flash-presets v" + core.version) : "dsh-flash-presets";

      var badge;
      var detail;
      var tone;
      if (active) {
        tone = "active";
        if (mode === "native") {
          badge = T("已生效（宿主原生）");
          detail = targets + T(" 只读并发已由当前 DSH 原生支持") + (scopes > 0 ? fmt("（{n} 个活跃对话）", { n: scopes }) : "");
        } else {
          badge = T("并发优化已启用");
          detail = targets + T(" 只读并发已自动补标") + (scopes > 0 ? fmt("（{n} 个活跃对话）", { n: scopes }) : "");
        }
      } else if (!installed) {
        tone = "off";
        badge = reason.indexOf("env:") === 0 || reason.indexOf("config:") === 0 ? T("已手动关闭") : T("未启用");
        detail = reason.indexOf("env:") === 0 ? T("已通过环境变量关闭只读并发优化")
          : reason.indexOf("config:") === 0 ? T("已在配置中关闭只读并发优化")
          : T("只读并发优化未挂载");
      } else if (mode === "standby" || reason === "awaiting-session" || reason === "tool-missing" || (reason === "not-marked" && (!core.witness || core.witness.indexOf("n/a") >= 0))) {
        tone = "ready";
        badge = T("就绪（随对话激活）");
        detail = targets + T(" 只读并发优化已就绪，打开对话后自动生效");
      } else {
        tone = "off";
        badge = T("未生效");
        detail = targets + T(" 当前会话工具未启用并发标记");
      }
      return { ok: tone === "active", tone: tone, badge: badge, hint: ver + " · " + detail };
    }

    function ratioThumbPos(ratio, minR, maxR) {
      var span = Math.max(0.01, maxR - minR);
      var frac = Math.min(1, Math.max(0, (ratio - minR) / span));
      return "calc(9px + (100% - 18px) * " + frac.toFixed(4) + ")";
    }

    function ratioScaleLabelPos(ratio, minR, maxR) {
      var span = Math.max(0.01, maxR - minR);
      var frac = Math.min(0.84, Math.max(0.16, (ratio - minR) / span));
      return "calc(9px + (100% - 18px) * " + frac.toFixed(4) + ")";
    }

    function formatRetainLabel(tokens) {
      if (!Number.isFinite(tokens)) return "20K";
      if (tokens >= 1000 && tokens % 1000 === 0) return (tokens / 1000) + "K";
      return tokens.toLocaleString(numberLocale());
    }

    function presetSourceBadge(preset, envLocks) {
      if (envLocks && (envLocks.thresholdRatio || envLocks.auto)) {
        return { text: T("环境变量锁定"), tone: "locked" };
      }
      if (preset.effective && preset.effective.auto === false) {
        return { text: T("自动压缩已关"), tone: "" };
      }
      var src = preset.sources ? preset.sources.thresholdRatio : "default";
      if (src === "panel" || preset.modified) return { text: T("面板自定义"), tone: "custom" };
      if (src === "profile") return { text: T("插件配置"), tone: "custom" };
      if (src === "compaction-basic") return { text: T("手动配置"), tone: "custom" };
      return { text: T("预设默认"), tone: "" };
    }

    function renderPlanTab(model) {
      var h = React.createElement;
      var s = model.store;
      var showLegacyHealth = !model.hasTabs && model.health;
      return h(React.Fragment, null,
        h("div", { className: "pmo-set-card" },
          setRow(T("默认强度"), T("关闭=直接开工；轻量=桥接 DSH 原生计划模式并弹评审卡；研判=先评估可行性与权衡，提问澄清后再出执行计划。"),
            segControl(TIERS.map(function (t) { return { id: t.id, label: t.label, title: t.line }; }), s.gTier,
              function (id) { commit({ tier: id }, "global"); })),
          setRow(T("生效范围"), T("每次=每回合规划；自动=首轮 + 任务明显变化时重规划；仅首轮=只规划第 1 回合。"),
            segControl([
              { id: "always", label: T("每次"), title: T("每个回合都先出计划再执行") },
              { id: "auto", label: T("自动"), title: T("首轮必规划；之后只在任务明显变化时重新规划") },
              { id: "first", label: T("仅首轮"), title: T("只有第 1 回合出计划") }
            ], s.gScope, function (id) { commit({ scope: id }, "global"); })),
          setRow(T("Max 模式"), T("注入「不用担心预算」的提示，抑制模型在预算受限时提前收手。"),
            switchControl(T("Max 模式"), s.gMax === true, function (next) { commit({ max: next }, "global"); })),
          setRow(T("自动批准计划"), T("开启后计划评审自动通过、直接进入执行，不再等你点「批准」；只影响计划评审卡，不影响研判模式的提问卡（ask_user_question）及其它提问。研判模式下仅在本轮回答提问或跟进确认方向后生效，模型首轮跳过提问直接提交的计划仍会弹出评审卡。")
            + (s.gTier === "off" ? T(" 单独启用计划的对话仍可继承此开关。") : ""),
            switchControl(T("自动批准"), s.gAutoApprove === true, function (next) { commit({ autoApprove: next }, "global"); }, s.gTier === "off" && !s.gAutoApprove)),
          showLegacyHealth ? setRow(T("运行状态"), model.health.hint,
            h("span", { className: "pmo-health-pill", "data-ok": model.health.ok ? "true" : "false", "data-tone": model.health.tone },
              h("span", { className: "pmo-health-dot", "aria-hidden": "true" }),
              model.health.badge
            )) : null
        ),
        h("div", { className: "pmo-set-foot" },
          h("span", null, T("改动写入全局默认，仅对尚未在对话内单独设置的会话生效。"))
        )
      );
    }

    function presetNameOf(p) {
      if (p && p.id === "flash-lean-ptc-v3-5") return T("精简·混合 v3.5");
      if (p && p.id === "flash-lean-ptc-v3-5-balance") return T("精简·混合 v3.5 balance");
      return p && p.name ? p.name : (p && p.id ? p.id : "");
    }
    function presetRoleOf(p) {
      if (p && p.id === "flash-lean-ptc-v3-5") return T("效率优先");
      if (p && p.id === "flash-lean-ptc-v3-5-balance") return T("复杂长任务");
      return p && p.role ? p.role : "";
    }

    function ContextTab(props) {
      var h = React.createElement;
      var bundle = props.bundle;
      var ctxData = bundle && bundle.context ? bundle.context : null;
      var presets = ctxData && Array.isArray(ctxData.presets) ? ctxData.presets : [];
      var limits = (ctxData && ctxData.limits) || { ratioMin: 0.10, ratioMax: 0.95, ratioStep: 0.01, retainMin: 0, retainMax: 500000 };
      var envLocks = (ctxData && ctxData.envLocks) || { any: false, auto: false, thresholdRatio: false, retainTokens: false, vars: [] };
      var minPct = Math.round((limits.ratioMin || 0.10) * 100);
      var maxPct = Math.round((limits.ratioMax || 0.95) * 100);

      var draftsState = React.useState({});
      var drafts = draftsState[0];
      var setDrafts = draftsState[1];
      var retainDrafts = React.useState({});
      function setRetainDraft(id, value) {
        retainDrafts[1](function (prev) {
          var next = Object.assign({}, prev);
          if (value == null) delete next[id];
          else next[id] = value;
          return next;
        });
      }
      var advState = React.useState({});
      var advOpen = advState[0];
      var setAdvOpen = advState[1];
      var timersRef = React.useRef({});
      // 同步脏值、已入队最新阈值与提交代次：防止 pointerup + mouseup 双 POST、防止回拉撤销被误判为无变化、防止卸载丢草稿
      var dirtyRef = React.useRef({});
      var commitSeqRef = React.useRef({});
      var lastQueuedRatioRef = React.useRef({});
      var inFlightCountRef = React.useRef({});
      var presetsRef = React.useRef(presets);
      presetsRef.current = presets;
      var limitsRef = React.useRef({ minPct: minPct, maxPct: maxPct });
      limitsRef.current = { minPct: minPct, maxPct: maxPct };
      var aliveRef = React.useRef(true);
      aliveRef.current = true;

      for (var pi = 0; pi < presets.length; pi++) {
        var pr0 = presets[pi];
        var eff0 = pr0 && (pr0.effective || pr0.defaults);
        if (!eff0 || typeof eff0.thresholdRatio !== "number") continue;
        var idlePreset = !Object.prototype.hasOwnProperty.call(dirtyRef.current, pr0.id)
          && !(inFlightCountRef.current[pr0.id] > 0);
        if (idlePreset) {
          lastQueuedRatioRef.current[pr0.id] = eff0.thresholdRatio;
        }
      }

      function currentKnownRatio(id) {
        if (typeof lastQueuedRatioRef.current[id] === "number") return lastQueuedRatioRef.current[id];
        if (inFlightCountRef.current[id] > 0) return NaN;
        var list = presetsRef.current;
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === id) {
            var ce = list[i].effective || list[i].defaults;
            if (ce && typeof ce.thresholdRatio === "number") return ce.thresholdRatio;
          }
        }
        return NaN;
      }

      React.useEffect(function () {
        aliveRef.current = true;
        return function () {
          aliveRef.current = false;
          var map = timersRef.current;
          Object.keys(map).forEach(function (k) {
            try { window.clearTimeout(map[k]); } catch (e) {}
          });
          timersRef.current = {};
          var pendingDirty = dirtyRef.current;
          dirtyRef.current = {};
          // 切页卸载时将仍在 240ms 防抖窗口内的脏滑块立即落盘，避免丢失用户最后一次拖动
          if (!disposed) {
            var lim = limitsRef.current;
            var patchPresets = {};
            var hasAny = false;
            Object.keys(pendingDirty).forEach(function (id) {
              var pct = Math.min(lim.maxPct, Math.max(lim.minPct, Math.round(pendingDirty[id])));
              var ratio = Math.round(pct) / 100;
              var prevRatio = currentKnownRatio(id);
              if (!isFinite(prevRatio) || Math.abs(ratio - prevRatio) >= 0.0001) {
                lastQueuedRatioRef.current[id] = ratio;
                patchPresets[id] = { thresholdRatio: ratio };
                hasAny = true;
              }
            });
            if (hasAny) saveBundleSettings({ context: { presets: patchPresets } });
          }
        };
      }, []);

      function clearDraft(id) {
        setDrafts(function (prev) {
          if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev;
          var next = Object.assign({}, prev);
          delete next[id];
          return next;
        });
      }

      function cancelPendingSlider(id) {
        if (timersRef.current[id]) {
          try { window.clearTimeout(timersRef.current[id]); } catch (e) {}
          delete timersRef.current[id];
        }
        delete dirtyRef.current[id];
        commitSeqRef.current[id] = (commitSeqRef.current[id] || 0) + 1;
        clearDraft(id);
      }

      function cancelAllPendingSliders() {
        Object.keys(timersRef.current).forEach(function (k) {
          try { window.clearTimeout(timersRef.current[k]); } catch (e) {}
        });
        timersRef.current = {};
        dirtyRef.current = {};
        Object.keys(commitSeqRef.current).forEach(function (k) {
          commitSeqRef.current[k] = (commitSeqRef.current[k] || 0) + 1;
        });
        setDrafts({});
      }

      function commitRatio(id, pct) {
        if (timersRef.current[id]) {
          try { window.clearTimeout(timersRef.current[id]); } catch (e) {}
          delete timersRef.current[id];
        }
        delete dirtyRef.current[id];
        var lim = limitsRef.current;
        var clamped = Math.min(lim.maxPct, Math.max(lim.minPct, Math.round(pct)));
        var ratio = Math.round(clamped) / 100;
        var seq = (commitSeqRef.current[id] || 0) + 1;
        commitSeqRef.current[id] = seq;
        var prevRatio = currentKnownRatio(id);
        if (isFinite(prevRatio) && Math.abs(ratio - prevRatio) < 0.0001) {
          clearDraft(id);
          return;
        }
        lastQueuedRatioRef.current[id] = ratio;
        inFlightCountRef.current[id] = (inFlightCountRef.current[id] || 0) + 1;
        // 在途期间保留乐观值，避免拖动松手后滑块短暂回弹至旧值；待请求落定且无更新拖动后再清草稿
        setDrafts(function (prev) {
          if (prev[id] === clamped) return prev;
          var next = Object.assign({}, prev);
          next[id] = clamped;
          return next;
        });
        var map = {};
        map[id] = { thresholdRatio: ratio };
        saveBundleSettings({ context: { presets: map } }).then(function (res) {
          if (commitSeqRef.current[id] === seq && (!res || !res.ok)) {
            delete lastQueuedRatioRef.current[id];
          }
        }).finally(function () {
          inFlightCountRef.current[id] = Math.max(0, (inFlightCountRef.current[id] || 1) - 1);
          if (aliveRef.current && commitSeqRef.current[id] === seq) clearDraft(id);
        });
      }

      function onSliderChange(id, rawPct) {
        var lim = limitsRef.current;
        var pct = Math.min(lim.maxPct, Math.max(lim.minPct, Math.round(Number(rawPct))));
        dirtyRef.current[id] = pct;
        commitSeqRef.current[id] = (commitSeqRef.current[id] || 0) + 1;
        setDrafts(function (prev) {
          var next = Object.assign({}, prev);
          next[id] = pct;
          return next;
        });
        if (timersRef.current[id]) {
          try { window.clearTimeout(timersRef.current[id]); } catch (e) {}
        }
        // 键盘方向键步进或未触发 pointerup 时 240ms 防抖落盘，回调经 ref 读最新值
        timersRef.current[id] = window.setTimeout(function () {
          delete timersRef.current[id];
          if (!aliveRef.current || disposed) return;
          if (!Object.prototype.hasOwnProperty.call(dirtyRef.current, id)) return;
          commitRatio(id, dirtyRef.current[id]);
        }, 240);
      }

      function flushSlider(id) {
        if (!Object.prototype.hasOwnProperty.call(dirtyRef.current, id)) return;
        commitRatio(id, dirtyRef.current[id]);
      }

      function optimisticResetRatio(preset) {
        if (!preset) return NaN;
        if (typeof preset.fallbackRatio === "number" && isFinite(preset.fallbackRatio)) {
          return preset.fallbackRatio;
        }
        if (preset.fallback && typeof preset.fallback.thresholdRatio === "number" && isFinite(preset.fallback.thresholdRatio)) {
          return preset.fallback.thresholdRatio;
        }
        var src = preset.sources && preset.sources.thresholdRatio;
        if (src !== "default") {
          return NaN;
        }
        var def0 = preset.defaults;
        return (def0 && typeof def0.thresholdRatio === "number" && isFinite(def0.thresholdRatio)) ? def0.thresholdRatio : NaN;
      }

      var anyModified = presets.some(function (p) { return p.modified === true; });
      var allEnvLocked = envLocks.auto === true && envLocks.thresholdRatio === true && envLocks.retainTokens === true;
      var syncInfo = (props.bundle && props.bundle.liveSync)
        || (props.bundle && props.bundle.runtime && props.bundle.runtime.compactionSync)
        || null;
      var hostReadonly = !!(syncInfo && (syncInfo.readonly === true || syncInfo.readOnlyAgents > 0));
      var anyLiveDiverged = presets.some(function (p) {
        return p && p.live && p.live.readonly === true && p.live.matchesSaved === false;
      });

      return h(React.Fragment, null,
        envLocks.any ? h("div", { className: "pmo-set-banner", role: "status" },
          h("span", { className: "pmo-set-banner-dot", "aria-hidden": "true" }),
          h("div", null,
            fmt("检测到环境变量 {vars} 正在生效（优先级高于面板），对应滑块或开关已锁定为只读。", {
              vars: envLocks.vars.map(function (v) { return v.name + "=" + v.value; }).join(", ")
            })
          )
        ) : null,
        (anyLiveDiverged || hostReadonly) ? h("div", { className: "pmo-set-banner", role: "status", "data-kind": "readonly-compaction" },
          h("span", { className: "pmo-set-banner-dot", "aria-hidden": "true" }),
          h("div", null,
            anyLiveDiverged
              ? T("当前宿主压缩配置只读：下方滑块显示的是「已保存设置」，新修改不会在运行中或新会话自动生效，需重启 DSH 或重载预设后生效（卡片内已标出宿主当前实际生效值）。")
              : T("当前宿主压缩配置只读：修改保存后需重启 DSH 或重载预设后生效。")
          )
        ) : null,
        h("div", { className: "pmo-set-bar" },
          h("span", { className: "pmo-set-hint" }, T("为每个预设单独设置自动压缩触发阈值（占上下文窗口比例）；轨道短线标记出厂推荐值。")),
          h("button", {
            type: "button", className: "pmo-set-link",
            disabled: !anyModified || allEnvLocked,
            onClick: function () {
              cancelAllPendingSliders();
              var list = presetsRef.current;
              var touchedIds = [];
              var seqById = Object.create(null);
              for (var i = 0; i < list.length; i++) {
                var item = list[i];
                if (!item || !item.id) continue;
                var id = item.id;
                touchedIds.push(id);
                var nextSeq = (commitSeqRef.current[id] || 0) + 1;
                commitSeqRef.current[id] = nextSeq;
                seqById[id] = nextSeq;
                var optR = optimisticResetRatio(item);
                if (isFinite(optR)) lastQueuedRatioRef.current[id] = optR;
                else delete lastQueuedRatioRef.current[id];
                inFlightCountRef.current[id] = (inFlightCountRef.current[id] || 0) + 1;
              }
              saveBundleSettings({ context: { resetAll: true } }).then(function (res) {
                if (!res || !res.ok) {
                  for (var j = 0; j < touchedIds.length; j++) {
                    var tid = touchedIds[j];
                    if (commitSeqRef.current[tid] === seqById[tid]) {
                      delete lastQueuedRatioRef.current[tid];
                    }
                  }
                  return;
                }
                var updatedList = res.data && res.data.context && Array.isArray(res.data.context.presets)
                  ? res.data.context.presets : null;
                if (updatedList) {
                  for (var u = 0; u < updatedList.length; u++) {
                    var up = updatedList[u];
                    if (!up || !up.id) continue;
                    if (Object.prototype.hasOwnProperty.call(seqById, up.id) && commitSeqRef.current[up.id] === seqById[up.id]) {
                      var uEff = up.effective || up.defaults;
                      if (uEff && typeof uEff.thresholdRatio === "number") {
                        lastQueuedRatioRef.current[up.id] = uEff.thresholdRatio;
                      }
                    }
                  }
                }
              }).finally(function () {
                for (var k = 0; k < touchedIds.length; k++) {
                  var fid = touchedIds[k];
                  inFlightCountRef.current[fid] = Math.max(0, (inFlightCountRef.current[fid] || 1) - 1);
                }
              });
            }
          }, T("全部恢复默认"))
        ),
        h("div", { className: "pmo-ctx-list" },
          presets.map(function (p) {
            var eff = p.effective || p.defaults;
            var def = p.defaults || { auto: true, thresholdRatio: 0.25, retainTokens: 20000 };
            var autoOn = queuedPresetValue(p, "auto") !== false;
            var retainValue = queuedPresetValue(p, "retainTokens");
            var ratioLocked = envLocks.thresholdRatio === true;
            var autoLocked = envLocks.auto === true;
            var retainLocked = envLocks.retainTokens === true || eff.tailDisabled === true;
            var quoting = eff.retainTail === false;
            function quoteLabel(config) {
              return typeof config.quoteTokens === "number"
                ? fmt("摘录上限 {n} tokens", { n: formatRetainLabel(config.quoteTokens) })
                : T("使用摘录");
            }
            var hasDraft = Object.prototype.hasOwnProperty.call(drafts, p.id);
            var displayPct = hasDraft ? drafts[p.id] : Math.round(eff.thresholdRatio * 100);
            var displayRatio = displayPct / 100;
            var defaultPct = Math.round(def.thresholdRatio * 100);
            var clampedRatio = Math.min(limits.ratioMax, Math.max(limits.ratioMin, displayRatio));
            var fillPos = ratioThumbPos(clampedRatio, limits.ratioMin, limits.ratioMax);
            var defPos = ratioThumbPos(def.thresholdRatio, limits.ratioMin, limits.ratioMax);
            var defLabelPos = ratioScaleLabelPos(def.thresholdRatio, limits.ratioMin, limits.ratioMax);
            var badge = presetSourceBadge(p, envLocks);
            var sliderDisabled = !autoOn || ratioLocked;
            var approxK = Math.round(displayPct * 10);
            var isAdv = advOpen[p.id] === true;
            var retainChoices = [10000, 20000, 40000, 60000];
            var customRetain = retainChoices.indexOf(eff.retainTokens) === -1;
            var liveInfo = p.live && typeof p.live === "object" ? p.live : null;
            var liveDiverged = !!(liveInfo && (liveInfo.mixed || liveInfo.conflict || liveInfo.matchesSaved === false));
            var liveRatioText = liveInfo
              ? (liveInfo.auto === false
                ? T("自动压缩关闭")
                : (typeof liveInfo.thresholdRatio === "number" ? ((Math.round(liveInfo.thresholdRatio * 100)).toLocaleString(numberLocale()) + "%") : "—"))
              : "";
            var liveRetainText = liveInfo && liveInfo.retainTail === false ? " · " + quoteLabel(liveInfo)
              : liveInfo && typeof liveInfo.retainTokens === "number"
              ? fmt(" · 保留 {n} tokens", { n: formatRetainLabel(liveInfo.retainTokens) })
              : (liveInfo && typeof liveInfo.retainRatio === "number" && isFinite(liveInfo.retainRatio) && liveInfo.retainRatio > 0
                ? fmt(" · 按比例保留 {n}%（与已保存 retainTokens 不一致）", { n: (Math.round(liveInfo.retainRatio * 1000) / 10).toLocaleString(numberLocale()) })
                : "");

            return h("div", {
              key: p.id, className: "pmo-ctx-card",
              "data-preset": p.id,
              "data-modified": p.modified ? "true" : "false",
              "data-disabled": autoOn ? "false" : "true",
              "data-locked": ratioLocked ? "true" : "false"
            },
              h("div", { className: "pmo-ctx-top" },
                h("div", { className: "pmo-ctx-id" },
                  h("div", { className: "pmo-ctx-name-row" },
                    h("span", { className: "pmo-ctx-name" }, presetNameOf(p)),
                    presetRoleOf(p) ? h("span", { className: "pmo-ctx-badge" }, presetRoleOf(p)) : null,
                    h("span", { className: "pmo-ctx-badge", "data-tone": badge.tone || undefined }, badge.text),
                    liveDiverged ? h("span", { className: "pmo-ctx-badge", "data-tone": "locked" }, T("待重启生效")) : null
                  ),
                  h("div", { className: "pmo-ctx-sub" },
                    h("span", { className: "pmo-set-mono" }, p.id),
                    h("span", null, "·"),
                    h("span", null, quoting ? quoteLabel(eff) : liveDiverged ? fmt("已保存保留 {n} tokens", { n: formatRetainLabel(eff.retainTokens) }) : fmt("保留 {n} tokens", { n: formatRetainLabel(eff.retainTokens) }))
                  )
                ),
                h("div", { className: "pmo-ctx-actions" },
                  p.modified ? h("button", {
                    type: "button", className: "pmo-set-link",
                    disabled: allEnvLocked,
                    onClick: function () {
                      cancelPendingSlider(p.id);
                      var rSeq = commitSeqRef.current[p.id];
                      var optR = optimisticResetRatio(p);
                      if (isFinite(optR)) lastQueuedRatioRef.current[p.id] = optR;
                      else delete lastQueuedRatioRef.current[p.id];
                      inFlightCountRef.current[p.id] = (inFlightCountRef.current[p.id] || 0) + 1;
                      var m = {}; m[p.id] = { reset: true };
                      saveBundleSettings({ context: { presets: m } }).then(function (res) {
                        if (commitSeqRef.current[p.id] === rSeq) {
                          if (!res || !res.ok) {
                            delete lastQueuedRatioRef.current[p.id];
                          } else if (res.data && res.data.context && Array.isArray(res.data.context.presets)) {
                            var updated = res.data.context.presets.find(function (x) { return x && x.id === p.id; });
                            var uEff = updated && (updated.effective || updated.defaults);
                            if (uEff && typeof uEff.thresholdRatio === "number") {
                              lastQueuedRatioRef.current[p.id] = uEff.thresholdRatio;
                            }
                          }
                        }
                      }).finally(function () {
                        inFlightCountRef.current[p.id] = Math.max(0, (inFlightCountRef.current[p.id] || 1) - 1);
                      });
                    }
                  }, T("重置")) : null,
                  h("span", { className: "pmo-ctx-auto" },
                    h("span", null, T("自动压缩")),
                    switchControl(fmt("{name} 自动压缩", { name: presetNameOf(p) }), autoOn, function () {
                      var m = {}; m[p.id] = { auto: queuedPresetValue(p, "auto") === false };
                      saveBundleSettings({ context: { presets: m } });
                    }, autoLocked)
                  )
                )
              ),
              h("div", { className: "pmo-ctx-slider" },
                h("div", { className: "pmo-ctx-col" },
                  h("div", { className: "pmo-ctx-rangewrap" },
                    h("div", { className: "pmo-ctx-rail" },
                      h("div", { className: "pmo-ctx-fill", style: { width: fillPos } })
                    ),
                    h("div", { className: "pmo-ctx-tick", style: { left: defPos }, title: fmt("出厂默认 {n}%", { n: defaultPct }) }),
                    h("input", {
                      type: "range", className: "pmo-ctx-input",
                      min: minPct, max: maxPct, step: 1,
                      value: Math.min(maxPct, Math.max(minPct, displayPct)),
                      disabled: sliderDisabled,
                      "aria-label": fmt("{name} 上下文压缩阈值", { name: presetNameOf(p) }),
                      "aria-valuetext": autoOn ? (displayPct + "%") : T("已关闭"),
                      onChange: function (e) { onSliderChange(p.id, e.target.value, eff.thresholdRatio); },
                      onPointerUp: function () { flushSlider(p.id, eff.thresholdRatio); },
                      onMouseUp: function () { flushSlider(p.id, eff.thresholdRatio); },
                      onTouchEnd: function () { flushSlider(p.id, eff.thresholdRatio); },
                      onBlur: function () { flushSlider(p.id, eff.thresholdRatio); }
                    })
                  ),
                  h("div", { className: "pmo-ctx-scale" },
                    h("span", { className: "pmo-ctx-scale-l" }, minPct + "%"),
                    h("span", { className: "pmo-ctx-scale-d", style: { left: defLabelPos } }, fmt("默认 {n}%", { n: defaultPct })),
                    h("span", { className: "pmo-ctx-scale-r" }, maxPct + "%")
                  )
                ),
                h("div", { className: "pmo-ctx-readout" },
                  h("span", { className: "pmo-ctx-val" }, autoOn ? (displayPct + "%") : T("已关闭")),
                  h("span", { className: "pmo-ctx-subval" }, liveDiverged
                    ? (T("已保存设置") + (autoOn ? (" · ≈ " + approxK + "K / 1M") : ""))
                    : (autoOn ? ("≈ " + approxK + "K / 1M") : T("仅手动 /compact")))
                )
              ),
              liveInfo && (liveInfo.mixed || liveInfo.conflict) ? h("div", { className: "pmo-ctx-live" },
                liveInfo.conflict ? T("共享压缩服务存在不同设置，未自动覆盖。") : T("各对话的生效值或只读状态不同。")
              ) : liveDiverged ? h("div", { className: "pmo-ctx-live" },
                T("宿主当前实际生效值："),
                h("strong", null, liveRatioText),
                liveRetainText,
                liveInfo.readonly ? T("（当前宿主配置只读，需重启 DSH 或重载预设后生效）") : T("已保存，部分对话尚未同步。")
              ) : null,
              h("div", { className: "pmo-ctx-foot" },
                h("div", { className: "pmo-ctx-quicks" },
                  [
                    { label: T("激进 25%"), pct: 25, r: 0.25 },
                    { label: T("均衡 35%"), pct: 35, r: 0.35 },
                    { label: T("保守 90%"), pct: 90, r: 0.90 }
                  ].map(function (q) {
                    var active = autoOn && displayPct === q.pct;
                    return h("button", {
                      key: q.pct, type: "button", className: "pmo-ctx-quick",
                      "data-active": active ? "true" : "false",
                      disabled: sliderDisabled,
                      onClick: function () {
                        cancelPendingSlider(p.id);
                        var qSeq = commitSeqRef.current[p.id];
                        lastQueuedRatioRef.current[p.id] = q.r;
                        inFlightCountRef.current[p.id] = (inFlightCountRef.current[p.id] || 0) + 1;
                        var m = {}; m[p.id] = { thresholdRatio: q.r };
                        saveBundleSettings({ context: { presets: m } }).then(function (res) {
                          if (commitSeqRef.current[p.id] === qSeq && (!res || !res.ok)) {
                            delete lastQueuedRatioRef.current[p.id];
                          }
                        }).finally(function () {
                          inFlightCountRef.current[p.id] = Math.max(0, (inFlightCountRef.current[p.id] || 1) - 1);
                        });
                      }
                    }, q.label);
                  })
                ),
                h("button", {
                  type: "button", className: "pmo-ctx-advbtn",
                  "aria-expanded": isAdv ? "true" : "false",
                  onClick: function () {
                    setAdvOpen(function (prev) {
                      var next = Object.assign({}, prev);
                      next[p.id] = !isAdv;
                      return next;
                    });
                  }
                },
                  h("span", null, T("高级参数")),
                  h("span", { className: "pmo-ctx-caret", "aria-hidden": "true" })
                )
              ),
              isAdv ? h("div", { className: "pmo-ctx-adv" },
                h("div", { className: "pmo-set-labels" },
                  h("div", { className: "pmo-set-lbl", style: { fontSize: "12px" } }, T("压缩后保留上下文（retainTokens）")),
                  h("div", { className: "pmo-set-hint" },
                    quoting ? (eff.tailDisabled ? T("已在配置中关闭原文保留。") : T("设置原文预算会切换到保留最近对话。重置后重新使用摘录。"))
                    : fmt("每次自动压缩后保留的最近对话 token 预算（默认 {def}）。", { def: formatRetainLabel(def.retainTokens) })
                    + (customRetain ? fmt(" 当前值：{cur}。", { cur: eff.retainTokens.toLocaleString(numberLocale()) }) : ""))
                ),
                h("div", { className: "pmo-ctx-quicks" },
                  h("input", {
                    type: "number", step: 1,
                    "aria-label": T("压缩后保留上下文（retainTokens）"),
                    min: limits.retainMin == null ? 0 : limits.retainMin,
                    max: limits.retainMax == null ? 500000 : limits.retainMax,
                    style: { width: "9ch", color: "inherit", background: "transparent" },
                    disabled: retainLocked, value: retainDrafts[0][p.id] ?? retainValue,
                    onChange: function (e) { setRetainDraft(p.id, e.currentTarget.value); },
                    onKeyDown: function (e) {
                      if (e.key === "Escape") e.currentTarget.value = String(queuedPresetValue(p, "retainTokens"));
                      if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); e.currentTarget.blur(); }
                    },
                    onBlur: function (e) {
                      var input = e.currentTarget, n = Number(input.value);
                      var current = queuedPresetValue(p, "retainTokens");
                      setRetainDraft(p.id, null);
                      if (retainLocked || !input.value.trim() || !Number.isInteger(n) || n < 0 || n > 500000) {
                        input.value = String(current);
                        return;
                      }
                      if (n === current) return;
                      var change = {}; change[p.id] = { retainTokens: n };
                      saveBundleSettings({ context: { presets: change } });
                    }
                  }),
                  retainChoices.map(function (k) {
                    return h("button", {
                      key: k, type: "button", className: "pmo-ctx-quick",
                      "data-active": !quoting && retainValue === k ? "true" : "false",
                      disabled: retainLocked,
                      onClick: function () {
                        var m = {}; m[p.id] = { retainTokens: k };
                        saveBundleSettings({ context: { presets: m } });
                      }
                    }, formatRetainLabel(k));
                  })
                )
              ) : null
            );
          })
        ),
        h("div", { className: "pmo-set-foot" },
          h("span", null, T("优先级：环境变量 > 面板设置 > profile 补丁 > 预设默认 · 独立落盘，不修改 cordis.patch.yml。")),
          props.saveNote ? h("span", { className: props.saveState === "saved" ? "pmo-set-saved" : "" }, props.saveNote) : null
        )
      );
    }

    function renderContextTab(model) {
      return React.createElement(ContextTab, {
        bundle: model.bundle,
        saveState: model.store.bundleSaveState,
        saveNote: model.store.bundleSaveNote
      });
    }

    function featureBadge(status, labels) {
      if (status === "mounted") return { text: (labels && labels.on) || T("已挂载"), tone: "active" };
      if (status === "off") return { text: (labels && labels.off) || T("已关闭"), tone: "" };
      if (typeof status === "string" && status.length > 0) return { text: T("异常"), tone: "locked" };
      return { text: T("未知"), tone: "" };
    }

    function renderRuntimeTab(model) {
      var h = React.createElement;
      var rt = (model.bundle && model.bundle.runtime) || {};
      var feats = rt.features || {};
      var health = model.health;
      var isolated = rt.shellIsolation && rt.shellIsolation.isolatedAgents;
      var waiting = rt.shellPreferenceConfigured && !rt.preferFlBash;
      var shellBadge = !rt.flBashPlatform ? { text: T("仅 Windows x64"), tone: "" }
        : waiting ? { text: T("等待注册"), tone: "" }
        : !rt.preferFlBash ? { text: T("双 Shell 模式"), tone: "" }
        : isolated ? { text: fmt("已隔离 {n} 个对话", { n: isolated }), tone: "active" }
        : { text: T("已配置"), tone: "" };
      var cacheStatus = feats.promptCache === "mounted" && rt.promptCacheEnabled === false ? "off" : feats.promptCache;
      var cacheAliasOn = cacheStatus === "mounted" && feats.alias === "mounted";
      var cacheAliasBadge = cacheAliasOn
        ? { text: T("已挂载"), tone: "active" }
        : featureBadge(cacheStatus === "mounted" ? feats.alias : cacheStatus);
      var gateBadge = rt.deliveryGateEnabled === true
        ? { text: T("已启用"), tone: "active" }
        : { text: T("默认关闭"), tone: "" };

      return h(React.Fragment, null,
        h("div", { className: "pmo-set-card" },
          health ? setRow(T("run_code 只读并发优化"), health.hint,
            h("span", { className: "pmo-health-pill", "data-ok": health.ok ? "true" : "false", "data-tone": health.tone },
              h("span", { className: "pmo-health-dot", "aria-hidden": "true" }),
              health.badge
            )) : setRow(T("run_code 只读并发优化"), T("glob / grep 只读并发优化组件状态。"),
            h("span", { className: "pmo-ctx-badge", "data-tone": featureBadge(feats.core).tone || undefined }, featureBadge(feats.core).text)),
          setRow(T("Windows Shell 隔离（fl-bash）"),
            waiting ? T("fl_bash 尚未注册，未限制 PowerShell。") : rt.flBashPlatform
              ? (rt.preferFlBash ? T("Flash 预设下默认隐藏 pwsh，仅暴露 fl_bash（可用 DSH_FLASH_PRESETS_PREFER_FL_BASH=0 恢复双 Shell）。")
                : T("已关闭 Shell 隔离，当前允许双 Shell 并存。"))
              : T("当前平台非 Windows x64，Shell 隔离不生效。"),
            h("span", { className: "pmo-ctx-badge", "data-tone": shellBadge.tone || undefined }, shellBadge.text)),
          setRow(T("前缀缓存稳定器 & 历史预设别名"),
            T("进出计划模式不破坏前缀缓存；9 条历史预设 ID 无感承接旧会话。"),
            h("span", { className: "pmo-ctx-badge", "data-tone": cacheAliasBadge.tone || undefined }, cacheAliasBadge.text)),
          setRow(T("交付门（delivery-gate）"),
            T("回合收尾自动执行工作区 verify.sh / verify.ps1，失败时回灌修复（默认关闭，可在 profile 补丁或环境变量 DSH_DELIVERY_GATE=1 开启）。"),
            h("span", { className: "pmo-ctx-badge", "data-tone": gateBadge.tone || undefined }, gateBadge.text)),
          (rt.modifiedFilesCount > 0 || rt.legacyOverridesCount > 0) ? setRow(T("配置与包完整性提示"),
            (rt.modifiedFilesCount > 0 ? fmt("检测到 {n} 个包内文件被手工改动（升级会被覆盖）。", { n: rt.modifiedFilesCount }) : "")
            + (rt.legacyOverridesCount > 0 ? fmt(" 沿用了 {n} 处旧组件行覆盖，可运行 doctor.mjs 核查。", { n: rt.legacyOverridesCount }) : ""),
            h("span", { className: "pmo-ctx-badge", "data-tone": "locked" }, T("需留意"))) : null
        ),
        h("div", { className: "pmo-set-future" },
          h("span", null, T("后续新增开关模块（交付门、Shell 策略、工具裁切等）将通过统一注册表直接挂载在此工作台。"))
        )
      );
    }

    // 声明式可扩展设置分区注册表：新增功能只需追加一项，不新增宿主左侧栏条目
    var SETTINGS_TABS = [
      {
        id: "plan",
        get label() { return T("计划模式"); },
        order: 10,
        when: function (caps) { return !caps || caps.planMode !== false; },
        render: renderPlanTab
      },
      {
        id: "context",
        get label() { return T("上下文管理"); },
        order: 20,
        badge: function (model) {
          var list = model && model.bundle && model.bundle.context && model.bundle.context.presets;
          return Array.isArray(list) && list.length > 0 ? String(list.length) : null;
        },
        when: function (caps) { return !!(caps && caps.context === true); },
        render: renderContextTab
      },
      {
        id: "runtime",
        get label() { return T("组件与扩展"); },
        order: 30,
        when: function (caps) { return !!(caps && caps.runtime === true); },
        render: renderRuntimeTab
      }
    ];

    function resolveSettingsTabs(caps) {
      return SETTINGS_TABS
        .filter(function (tab) { return typeof tab.when !== "function" || tab.when(caps); })
        .slice()
        .sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
    }

    function PlanSettings() {
      var s = useStore();
      var coreState = React.useState(S.core);
      var coreInfo = coreState[0];
      var setCoreInfo = coreState[1];
      var tabState = React.useState(S.settingsTab || "plan");
      var activeTab = tabState[0];
      var setActiveTab = function (id) {
        S.settingsTab = id;
        tabState[1](id);
      };
      var tabBtnRefs = React.useRef({});

      React.useEffect(function () {
        mountedSettingsCount += 1;
        ensureCss();
        if (!isPlanModeDisabled() && !isPlanCapabilityPending()) loadState();
        if (S.bundleSettingsStatus !== "loading") fetchBundleSettings();
        var alive = true;
        var runGen = lifecycleGen;
        var coreCtrl = typeof AbortController === "function" ? new AbortController() : null;
        var coreOpts = { credentials: "same-origin", headers: { "x-plan-mode-client": "1" } };
        if (coreCtrl) coreOpts.signal = coreCtrl.signal;
        // 仅在设置页打开时读取一次只读运行时状态；独立安装无此端点（404）时静默隐藏
        fetchWithTimeout(CORE_API, coreOpts, 10000)
          .then(function (r) { return r && r.ok === true ? r.data : null; })
          .then(function (d) {
            if (!alive || disposed || runGen !== lifecycleGen || !d || d.ok !== true || !d.core || typeof d.core !== "object") return;
            S.core = d.core;
            setCoreInfo(d.core);
          })
          .catch(function () {});
        return function () {
          mountedSettingsCount = Math.max(0, mountedSettingsCount - 1);
          alive = false;
          if (coreCtrl) { try { coreCtrl.abort(); } catch (e) {} }
        };
      }, []);

      var activeSidNow = currentSessionId();
      var phaseSource = activeSidNow ? viewForSession(activeSidNow) : s;
      var gpNow = glyphPhase(phaseSource);
      var phaseLabelText = gpNow === "planning" ? T("规划中")
        : gpNow === "executing" ? T("执行中")
          : gpNow === "armed" ? T("待命")
            : gpNow === "planned" ? T("已计划")
              : T("空闲");
      var health = formatCoreHealth(coreInfo);
      var bundle = s.bundleSettings;
      var caps = bundle && bundle.capabilities ? bundle.capabilities : null;
      var visibleTabs = resolveSettingsTabs(caps);
      var hasTabs = visibleTabs.length > 1;
      var currentTab = visibleTabs.find(function (t) { return t.id === activeTab; }) || visibleTabs[0];
      var model = { store: s, core: coreInfo, health: health, bundle: bundle, hasTabs: hasTabs };
      var versionText = (bundle && bundle.version) || (coreInfo && coreInfo.version) || "";
      var activeTabId = currentTab ? currentTab.id : "";
      var planErr = localizeApiMessage(s.globalCommitError || s.error);
      var bundleErr = localizeApiMessage(s.bundleSettingsError);
      var errText = activeTabId === "plan"
        ? ((!hasTabs && s.bundleSettingsStatus === "error" && bundleErr)
          ? (planErr && planErr !== bundleErr ? (planErr + " · " + bundleErr) : (planErr || bundleErr))
          : planErr)
        : (activeTabId === "context" || activeTabId === "runtime"
          ? bundleErr
          : (bundleErr || planErr));
      var h = React.createElement;
      var planDisabled = isPlanModeDisabled();
      var showBundleRetry = BUNDLE_CLIENT && s.bundleSettingsStatus === "error" && !s.bundleSettings;

      function handleTabKeyDown(e, idx) {
        if (!e || visibleTabs.length <= 1) return;
        var nextIdx = -1;
        if (e.key === "ArrowRight") nextIdx = (idx + 1) % visibleTabs.length;
        else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
        else if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = visibleTabs.length - 1;
        if (nextIdx < 0) return;
        if (typeof e.preventDefault === "function") e.preventDefault();
        var nextTab = visibleTabs[nextIdx];
        setActiveTab(nextTab.id);
        var btnEl = tabBtnRefs.current[nextTab.id];
        if (btnEl && typeof btnEl.focus === "function") btnEl.focus();
      }

      var bundleTitle = hasTabs || (BUNDLE_CLIENT && s.bundleSettingsStatus !== "unavailable");
      return h("div", { className: "pmo-set" },
        h("div", { className: "pmo-set-head" },
          h("div", { className: "pmo-set-title-row" },
            h("div", { className: "pmo-set-title" }, bundleTitle ? T("Flash 预设") : T("计划模式")),
            hasTabs && versionText ? h("span", { className: "pmo-set-ver" }, "v" + versionText) : null,
            !planDisabled ? h("span", { className: "pmo-set-phase" },
              h("span", { className: "pmo-set-phase-dot", "aria-hidden": "true" }),
              fmt("当前阶段：{phase}", { phase: phaseLabelText })
            ) : null
          ),
          h("div", { className: "pmo-set-desc" },
            hasTabs
              ? (planDisabled
                ? T("统一管理各预设上下文压缩阈值与运行组件；计划模式入口已按配置停用。")
                : T("统一管理全局默认、各预设上下文压缩阈值与运行组件；单个对话的计划模式仍从输入框旁图标进入。"))
              : T("这里的改动写入全局默认，对所有尚未单独设置的对话生效；单个对话请点输入框旁的图标。"))
        ),
        hasTabs ? h("div", { className: "pmo-set-tabs", role: "tablist", "aria-label": T("Flash 预设功能分区") },
          visibleTabs.map(function (tab, idx) {
            var selected = currentTab && currentTab.id === tab.id;
            var count = typeof tab.badge === "function" ? tab.badge(model) : null;
            return h("button", {
              key: tab.id, type: "button", role: "tab",
              id: "pmo-set-tab-" + tab.id,
              className: "pmo-set-tab",
              tabIndex: selected ? 0 : -1,
              "aria-selected": selected ? "true" : "false",
              "aria-controls": "pmo-set-panel-" + tab.id,
              ref: function (el) {
                if (el) tabBtnRefs.current[tab.id] = el;
                else delete tabBtnRefs.current[tab.id];
              },
              onKeyDown: function (e) { handleTabKeyDown(e, idx); },
              onClick: function () { setActiveTab(tab.id); }
            },
              tab.label,
              count ? h("span", { className: "pmo-set-tab-count" }, count) : null
            );
          })
        ) : null,
        currentTab ? (hasTabs
          ? h("div", {
            className: "pmo-set-panel",
            role: "tabpanel",
            id: "pmo-set-panel-" + currentTab.id,
            "aria-labelledby": "pmo-set-tab-" + currentTab.id
          }, currentTab.render(model))
          : currentTab.render(model)) : null,
        (errText || showBundleRetry) ? h("div", { className: "pmo-err", role: "alert" },
          h("span", null, errText ? (T("设置未生效：") + errText) : T("设置加载失败")),
          showBundleRetry ? h("button", {
            type: "button",
            className: "pmo-set-link",
            style: { marginLeft: "8px" },
            "aria-label": T("重试加载设置"),
            onClick: function () { fetchBundleSettings(); }
          }, T("重试")) : null
        ) : null
      );
    }

    function cleanupActiveResources() {
      if (localeCleanup) { localeCleanup(); localeCleanup = null; }
      S.loaded = false;
      S.inFlight = 0;
      S.pendingBy = Object.create(null);
      pullSeqByKey = Object.create(null);
      globalGen += 1;
      bundleFetchSeq += 1;
      bundleWriteSeq += 1;
      bundleWritesInFlight = 0;
      bundleWriteErrors = Object.create(null);
      bundleWriteChain = Promise.resolve();
      pendingContexts.clear();
      try { if (bundleSaveTimer) window.clearTimeout(bundleSaveTimer); } catch (e) {}
      bundleSaveTimer = null;
      var ctrlsToAbort = [];
      activeControllers.forEach(function (item) { ctrlsToAbort.push(item); });
      activeControllers.clear();
      for (var ci = 0; ci < ctrlsToAbort.length; ci++) {
        try {
          if (ctrlsToAbort[ci] && typeof ctrlsToAbort[ci].abort === "function") ctrlsToAbort[ci].abort();
        } catch (e) {}
      }
      pullingSids.clear();
      if (visWakeListener && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        try { document.removeEventListener("visibilitychange", visWakeListener); } catch (e) {}
      }
      visWakeListener = null;
      try { if (window.__pmoPoll) window.clearTimeout(window.__pmoPoll); } catch (e) {}
      window.__pmoPoll = null;
    }

    function connectLocale(ctx, generation) {
      var slots = ctx.slots || (ctx.get && ctx.get("slots"));
      var releaseLabels = connectPresetLabels(slots);
      var releaseLocale, stopWatching;
      var releases = [];
      function detach() {
        while (releases.length) { try { releases.pop()(); } catch (e) {} }
        if (releaseLocale) { releaseLocale(); releaseLocale = null; }
      }
      function refresh() {
        if (disposed || lifecycleGen !== generation) return;
        var svc = null;
        // Cordis 撤销服务时 ctx.locale 可能仍指向旧实例，优先以服务表为准。
        try { svc = (typeof ctx.get === "function" ? ctx.get("locale") : ctx.locale) || null; } catch (e) {}
        if (releaseLocale && localeRuntime === svc) return;
        detach();
        releaseLocale = setupLocale(svc);
        if (!slots) return;
        // DSH 在组件开始渲染前就会校验 locale。没有可用的翻译服务时必须省略该字段。
        function register(meta, component) {
          if (translateBound && typeof svc.getSnapshot === "function" && typeof svc.subscribe === "function") meta.locale = LOCALE_NS;
          var off = slots.inject(meta.name, function () { return slots.register(meta, component); });
          if (typeof off === "function") releases.push(off);
        }
        register({ name: "conversation.input.left", id: "plan-mode-ui", order: 5, label: function () { return T("计划模式"); } }, Entry);
        register({ name: "shell.overlay", id: "plan-mode-ui-panel", order: 900, label: function () { return T("计划模式面板"); } }, Panel);
        register({
          name: "settings.section", id: "plan-mode", order: 5,
          label: function () { return (BUNDLE_CLIENT || (S.bundleSettings && S.bundleSettings.capabilities)) ? T("Flash 预设") : T("计划模式"); }
        }, PlanSettings);
      }
      // 切换语言由 DSH 自身重绘。只有服务到达、替换或卸载时才需要重新绑定插槽。
      if (typeof ctx.on === "function" && typeof ctx.get === "function") {
        stopWatching = ctx.on("internal/service", function (name) { if (name === "locale") refresh(); });
      }
      localeCleanup = function () {
        if (typeof stopWatching === "function") stopWatching();
        if (releaseLabels) releaseLabels();
        detach();
      };
      refresh();
    }

    function apply(ctx) {
      if (!disposed && lifecycleGen > 0) {
        cleanupActiveResources();
        if (S.bundleSettingsStatus === "loading" || S.bundleSettingsStatus === "error") {
          S.bundleSettingsStatus = "idle";
          S.bundleSettingsError = "";
        }
      }
      disposed = false;
      lifecycleGen += 1;
      var myGen = lifecycleGen;
      var onDispose = function () {
        if (lifecycleGen === myGen) exports.dispose();
      };
      if (ctx && typeof ctx.effect === "function") {
        ctx.effect(function () { return onDispose; });
      } else if (ctx && typeof ctx.on === "function") {
        ctx.on("dispose", onDispose);
      }
      // 只让带代数检查的 onDispose 释放词典，避免旧上下文清理同一服务上的新绑定。
      connectLocale(ctx, myGen);
      // 自检入口（只读，不参与渲染）：window.__pmo.why() / .anim() / .hud(true)
      try {
        if (typeof window !== "undefined") {
          window.__pmo = {
            why: why, anim: glyphInfo, hud: hud,
            state: function () {
              return { tier: S.tier, scope: S.scope, max: S.max, autoApprove: S.autoApprove, source: S.source, native: S.native,
                // 设置页那一组（全局默认），与上面那组（当前会话有效值）分开看
                gTier: S.gTier, gScope: S.gScope, gMax: S.gMax, gAutoApprove: S.gAutoApprove,
                indicator: S.indicator, phase: S.phase, sid: S.sid, panelSid: S.panelSid, open: S.open,
                sessions: Object.keys(S.by), core: S.core,
                poll: pollDelay(), reduced: reduceMotion() };
            },
            debug: S
          };
          console.info(T("[plan-mode-ui] 自检入口已就绪：window.__pmo.hud(true) 开浮层 / __pmo.why() 看图标为何静止"));
        }
      } catch (e) {}
      ensureCss();
      if (BUNDLE_CLIENT && S.bundleSettingsStatus === "idle") {
        fetchBundleSettings();
      }
      try { console.info("[plan-mode-ui] build " + BUILD); } catch (e) {}
    }

    // ── 自检接口：window.__pmo ──────────────────────────────────────
    // 用途：不用开 DevTools 猜"图标为什么不动"。全部只读，不改任何状态。
    //   __pmo.why()      一句话解释当前这枚图标为什么是这个样子
    //   __pmo.anim()     每个图标当前在跑哪些动画（名字 + playState）
    //   __pmo.state()    客户端此刻认为的状态（tier/native/indicator/来源/轮询间隔）
    //   __pmo.hud(true)  右下角常驻小浮层，每 500ms 自刷新
    function glyphInfo() {
      var out = [];
      if (typeof document === "undefined") return out;
      var nodes = document.querySelectorAll(".pmo-glyph");
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i], anims = [];
        try { anims = el.getAnimations({ subtree: true }) || []; } catch (e) { anims = []; }
        out.push({
          phase: el.getAttribute("data-phase"),
          color: (function () { try { return getComputedStyle(el).color; } catch (e) { return "?"; } })(),
          px: (function () { try { return Math.round(el.getBoundingClientRect().width * 10) / 10; } catch (e) { return null; } })(),
          animations: anims.map(function (a) {
            return String(a.animationName || "keyframes") + ":" + String(a.playState);
          })
        });
      }
      return out;
    }
    function reduceMotion() {
      try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
    }
    function why() {
      var g = glyphInfo()[0];
      if (g === undefined) return T("找不到图标（插槽还没挂载，或页面是旧 bundle：Ctrl+Shift+R 一次）");
      if (g.phase === "armed") return T("armed：原生计划模式开着、但没有回合在跑 —— 静止 + 60% 不透明度是设计，不是卡住");
      if (g.phase === "planned") return T("planned：计划已批准且本回合已收尾 —— 静止是设计（对勾 + 进度线）");
      if (g.phase === "idle" || g.phase === "off") return T(g.phase + "：计划模式未开启（灰色纸笔）—— 静止是设计");
      if (g.phase === "planning" || g.phase === "executing") {
        if (reduceMotion()) return T("本应播放却静止：系统『减弱动态效果』开着（prefers-reduced-motion: reduce），我们按无障碍要求停掉了动画");
        if (g.animations.length === 0) return T("本应播放却静止，且没有任何动画在跑：CSS 未完整加载，刷新一次");
        return fmt("正常：正在播放 {anims}", { anims: g.animations.join(" / ") });
      }
      return fmt("未知 phase={phase}", { phase: String(g.phase) });
    }
    function hud(on) {
      if (typeof document === "undefined") return null;
      var id = "pmo-hud";
      var old = document.getElementById(id);
      if (on !== true) {
        if (old !== null) {
          if (old.__pmoTimer !== undefined) { try { window.clearInterval(old.__pmoTimer); } catch (e) {} }
          old.remove();
        }
        return null;
      }
      if (old !== null) return old;
      var box = document.createElement("div");
      box.id = id;
      box.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:2147483647;padding:8px 10px;border-radius:9px;"
        + "background:rgba(17,24,39,.92);color:#e9ecf1;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;"
        + "white-space:pre;pointer-events:none;box-shadow:0 6px 20px rgba(0,0,0,.28)";
      document.body.appendChild(box);
      var tick = function () {
        var g = glyphInfo()[0];
        box.textContent = [
          "phase      " + String(S.phase),
          "indicator  " + String(S.indicator),
          "native     " + String(S.native),
          "tier/src   " + String(S.tier) + " / " + String(S.source),
          "glyph      " + (g ? String(g.phase) + "  " + String(g.color) + "  " + String(g.px) + "px" : T("缺失")),
          "anims      " + (g && g.animations.length ? g.animations.join(" ") : "—"),
          "reduce     " + String(reduceMotion()),
          "poll       " + String(pollDelay()) + "ms",
          "why        " + why()
        ].join("\n");
      };
      tick();
      var timer = window.setInterval(tick, 500);
      box.__pmoTimer = timer;
      return box;
    }

    exports.inject = ["slots"];
    exports.apply = apply;
    // 卸载/热重载时停掉轮询与 HUD 定时器，并移除注入的样式表（恢复原生 plan 胶囊），避免在途 pull() 复活轮询链
    exports.dispose = function () {
      disposed = true;
      lifecycleGen += 1;
      S.closeToken += 1;
      S.open = false;
      S.closing = false;
      S.panelSid = "";
      S.panelOwnerId = 0;
      S.el = null;
      S.rect = null;
      slotEl = null;
      S.sid = null;
      S.by = Object.create(null);
      S.byOrder = [];
      S.phase = "idle";
      S.native = false;
      S.indicator = null;
      S.longTasks = 0;
      S.fire = "";
      S.fires = 0;
      S.firesReady = false;
      S.error = "";
      S.commitError = "";
      S.globalCommitError = "";
      S.core = null;
      S.bundleSettings = null;
      S.bundleSettingsStatus = "idle";
      S.bundleSettingsError = "";
      S.bundleSaveState = "";
      S.settingsTab = "plan";
      cleanupActiveResources();
      errorsBy = Object.create(null);
      pullSeqByKey = Object.create(null);
      mountedEntries.clear();
      mountedSettingsCount = 0;
      try { hud(false); } catch (e) {}
      setNativePlanHidden(false);
      try {
        if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
          var styles = document.querySelectorAll("style[id^='pmo-style']");
          for (var i = 0; i < styles.length; i++) {
            if (styles[i] && styles[i].parentNode) styles[i].parentNode.removeChild(styles[i]);
          }
        }
      } catch (e) {}
      try { if (typeof window !== "undefined" && window.__pmo && window.__pmo.debug === S) delete window.__pmo; } catch (e) {}
    };
    exports.__debug = S;
    exports.__pmoDebug = { why: why, anim: glyphInfo, hud: hud };   // 供测试断言（无 DOM 时也要安全）
    exports.__glyphPhase = glyphPhase;   // 供测试直接断言状态映射（不渲染 React）
    exports.__phaseText = phaseText;     // 供测试断言"计划/计划中/执行中/已计划"标签
    exports.__pull = pull;
    exports.__commit = commit;
    exports.__viewForSession = viewForSession;
    exports.__formatCoreHealth = formatCoreHealth;
    exports.__localizeApiMessage = localizeApiMessage;
    exports.__isUsableRect = isUsableRect;
    exports.__resolveAnchorRect = resolveAnchorRect;
    exports.__readPanelFrame = readPanelFrame;
    exports.__readAvoidRects = readAvoidRects;
    exports.__computePanelPosition = computePanelPosition;
    exports.__SETTINGS_TABS = SETTINGS_TABS;
    exports.__resolveSettingsTabs = resolveSettingsTabs;
    exports.__fetchBundleSettings = fetchBundleSettings;
    exports.__saveBundleSettings = saveBundleSettings;
    exports.__formatLiveSyncNote = formatLiveSyncNote;
    exports.__presetSourceBadge = presetSourceBadge;
    exports.__PlanSettings = PlanSettings;
    exports.__MonitorView = MonitorView;
    exports.__SessionPages = SessionPages;
    exports.__SessionReport = SessionReport;
    exports.__Entry = Entry;
    exports.__Panel = Panel;
    exports.__sanitizeMonitorText = sanitizeMonitorText;
    exports.__fetchWithTimeout = fetchWithTimeout;
    exports.__setNativePlanHidden = setNativePlanHidden;
    exports.__css = CSS;
    return module.exports;
  }
});
