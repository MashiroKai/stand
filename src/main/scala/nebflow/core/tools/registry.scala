package nebflow.core.tools

import nebflow.shared.ToolDefinition

import java.util.concurrent.ConcurrentHashMap

import scala.jdk.CollectionConverters.*

object ToolRegistry:
  private val tools = new ConcurrentHashMap[String, Tool]()

  /** 装配时刻的 imagegen 注册决策（一次态快照；见 `locally` 块内注）。 */
  private[nebflow] var imagegenRegisteredAtAssembly: Boolean = false

  locally {
    val builtins: Map[String, Tool] = Map(
      // File operations
      "Read" -> ReadTool,
      "Write" -> WriteTool,
      "Edit" -> EditTool,
      // Search
      "Glob" -> GlobTool,
      "Grep" -> GrepTool,
      // Shell
      "Bash" -> BashTool,
      // Web
      "WebSearch" -> WebSearchTool,
      "WebFetch" -> WebFetchTool,
      "Curl" -> CurlTool,
      // Canvas file display
      "Pop" -> PopTool,
      // Card **revived 2026-11-18** (card-tool-revive batch, author ruling
      // 「找到我们 git 历史中的 card 工具 让 canvas ask 可以使用 card 工具」).
      // The body is restored byte-for-byte from the last pre-retirement
      // revision (`02d781530^` — the file the pop-upgrade batch deleted) and
      // registered again under its original name; the sentinel
      // (`___CARD_HTML___`), the `FileRefs` shared policy and the frontend
      // consumer (`cardRegistry.js` → sandboxed iframe) all survived the
      // retirement untouched, so the revived tool renders with zero frontend
      // change. 呼号语义 [[nebflow.core.tools.CardTool]] 一字未改。
      //
      // 授权面（去 root 化场景矩阵收敛批）：Card 属用户可见主会话工具
      // （`AskSessions.UserFacingOnlyTools` → Bot / Temp / Ask 均携带），非用户
      // 可见角色（delegate / node / subagent）由 `buildAllowedToolSet` 的剥离集
      // 扣掉；工具内侧另有 `SessionScope.isMainSession` 双保险。
      "Card" -> CardTool,
      // 分支管理问答批（gitviz，2026-11-19 第二轮）：gitviz_graph = 项目分支图只读取数件。
      // 授权面 = `AskSessions.GitVizTools`（`ask-gv-` 会话专属，`GitVizAllowedTools`
      // 实际挂载；同时进剥离集从其余身份剥净）；工具内侧另有 `isGitVizSession` 身份闸。
      // 🔴 零写面：实现只调用 `GitGraph.build`（子命令白名单 rev-parse/for-each-ref/
      // log/rev-list/merge-base），不 merge/不 branch/不 push/不改 ref。
      "gitviz_graph" -> GitVizGraphTool,
      // 交办腿（同批）：gitviz_handoff = 把「合并/建支/push」表达为**结构化请求**投给
      // 目标 Bot 会话（转交通道统一批 2026-12-12：HandoffToBotPort.deliver，与
      // SendMessage(to="bot:...") 同一个出口）。它不执行任何 git 命令。
      "gitviz_handoff" -> GitVizHandoffTool,
      // User interaction
      "AskUserQuestion" -> AskUserQuestionTool,
      // Finish（retire-report-block PR A，作者裁定 2026-12-14 21:14/21:24）：执行面
      // （delegate / 阻塞型 Subagent / flow node）的**结构化终态调用**。注册面只让
      // 名字可解析；授权面 = `FinishPolicy.isExecutorSession`（buildAllowedToolSet
      // 的机制层追加，晚于一切角色过滤与 parentAllowedTools 收窄）——bot / temp /
      // ask 会话的 allowedSet 里没有这个名字 ⇒ 它们看不到也调不到。
      "Finish" -> FinishTool,
      "AskHost" -> AskHostTool,
      "AskHostReply" -> AskHostReplyTool,
      "AskHostClarify" -> AskHostClarifyTool,
      // Perception mail: EmailSend was an unregistered-by-any-face orphan (no
      // allowed set granted it) — retired in the tool-dedup batch; the model
      // surface is SendMessage + the user-facing perception routes.
      // Scheduled tasks (the model-visible entry; EventTask operations live
      // inside ScheduleTool as an internal implementation, not a tool).
      "Schedule" -> ScheduleTool,
      // Unified agent communication —— **唯一消息原语**（R2「一个 Mail 统一」，
      // 2026-09-12 作者裁定）。授权面按角色分层；节点不挂 Mail。
      "Mail" -> MailTool,
      // Sub-agent delegation → 内置极简内核：Bot 专属执行件。
      "Delegate" -> DelegateTool,
      // Subagent = 侦察子入口（阻塞，结果即返回值）。授权面 = AgentCore.NebflowFixedTools;
      // BotExclusiveTools 防声明逃逸。
      "Subagent" -> SubagentTool,
      // Background agent inspection & control (list/status/cancel/restart) — Bot 专用
      "AgentControl" -> AgentControlTool,
      // SendMessage = NebLink messaging tool: friends, groups, devices — nothing else;
      // user-facing channel legs go through a normal reply / Pop (author ruling 2026-10-31).
      "SendMessage" -> FriendMessageTool,
      // DeviceFileTransfer（agent 跨设备文件传输批 #3425，2026-11-29）：跨设备工作区
      // 传输工具（push/pull/status/cancel）——第四条、**工作区语义**的传输通道。
      // 授权面 = BotOrchestrationTools 单点授能 + BotExclusiveTools 防声明逃逸 +
      // 工具内 isMainBot 身份闸双保险。
      "DeviceFileTransfer" -> DeviceFileTransferTool,
      // ListFriends：编排面**只读**好友名册——SendMessage 的寻址前置。
      // 授权面 = BotOrchestrationTools 单点；BotExclusiveTools 防声明逃逸。
      "ListFriends" -> ListFriendsTool,
      // UserTodo（用户待办批，2026-12-23 作者令「加新工具。开放给所有的bot」）：
      // bot 提请作者去做的事，写入侧边栏「待办」面板（前端 js/usertodo/ +
      // /api/user-todos）。授权面 = BotAuth.UserFacingTools（Bot/Temp 会话单点
      // 装载，执行侧剥离）+ AgentCore.BotOrchestrationTools（Nebula 固定集）。
      // 🔴 刻意**不进** BotExclusiveTools——那是 Nebula 专属防逃逸剥离面，
      // 本工具的产品语义就是「所有 bot 都能写」。
      "UserTodo" -> UserTodoTool,
      // FlowReport 注册已随 2026-09-06 工具面裁撤批移除（见上注）。
      // Project = Bot 用（N2 project-tool 批 2026-10-06 ⑨A 更名）。
      "Project" -> ProjectTool,
      // MemoryNote registration retired 2026-09-25 (govmemory batch).
      // Task (taskunify batch 2026-09-24): the persistent task ledger — the
      // authorization face = BotOrchestrationTools + BotExclusiveTools.
      "Task" -> TaskToolDef,
      // TaskInfo retired in the tool-dedup batch (it had no dispatch/injection
      // site and no allowed set granted it; task views are read via `Task`).
      // 🔴 `TaskList` / `TaskBoard` are **not registered** (retired and removed).
      // TaskSearch（task-rag 批 #1227）：任务语义检索（Bot 面只读）。
      "TaskSearch" -> TaskSearchTool,
      // Unified on-demand conversation / message retrieval (self main-session
      // history + public bot/friend/group chat + social list/read with audit).
      // Absorbs the retired message_record_search / ChatHistorySearch / SocialRead.
      "ConversationSearch" -> ConversationSearchTool,
      "StructuredMemorySearch" -> StructuredMemorySearchTool,
      // Ask-only tools are stripped from other roles, including wildcard definitions.
      // canvas-ask-restricted-edit（CAE-REQ-001）：受限编辑两件套——提案制（零直写，
      // 前端 diff 卡 Accept/Reject）+ 仅绑定文件路径。授权面同上 AskExclusiveTools。
      "ask_edit" -> AskEditTool,
      "ask_write" -> AskWriteTool,
      // Generic diff edit tool (canvas-ask-temp-session 2a): document-bound temp
      // sessions only; tool call enters pending review and never writes disk itself.
      "DiffEdit" -> nebflow.core.docedit.DiffEditTool,
      // PDF note/ask 批（2026-11-18）：ask 会话绑定 PDF 的按需取页件。授权面同 ask_edit/ask_write。
      "PdfPage" -> PdfPageTool
    )
    // browser-verbs-p0 插件分发裁定（作者 2026-11-22）：浏览器九动词经插件挂载授予。
    // desktop-observe-p0 同裁定：桌面观测六动词经 computer-use 插件挂载。
    // cu-write-gate / cu-stage2：桌面写类五动词 + 录制两动词同经 computer-use 挂载。
    val pluginEngine: Map[String, Tool] =
      BrowserPluginTools.All ++ DesktopPluginTools.All ++ DesktopWritePluginTools.All ++
        DesktopRecordPluginTools.All
    // imagegen 双层批 + 功能开放批：编译期 seal 门控保留为应急开关。
    val experimental: Map[String, Tool] = imageGenTools(
      nebflow.core.ImageGenSeal.CompiledIn,
      nebflow.service.ConfigService.imagegenEnabledForToolFace
    )
    imagegenRegisteredAtAssembly = experimental.contains("GenerateImage")
    val initial = builtins ++ experimental ++ pluginEngine
    tools.putAll(initial.asJava)
  }

  private[nebflow] def imageGenTools(compiledIn: Boolean, panelEnabled: Boolean): Map[String, Tool] =
    if compiledIn && panelEnabled then Map("GenerateImage" -> GenerateImageTool) else Map.empty

  def lookupTool(name: String): Option[Tool] = Option(tools.get(name))

  /** Syncs GenerateImage registration after runtime settings changes without requiring restart. */
  def syncImageGenTool(): Unit =
    if nebflow.core.ImageGenSeal.CompiledIn && nebflow.service.ConfigService.imagegenEnabledForToolFace then
      tools.putIfAbsent("GenerateImage", GenerateImageTool)
      ()
    else
      tools.remove("GenerateImage")
      ()

  def TOOL_MAP: Map[String, Tool] = tools.asScala.toMap

  /**
   * 动态注册名快照（阶段 2b：plugin MCP allowedSet 追加源；轻量——不经
   * augmentSchema，纯键名）。
   */
  def registeredToolNames: List[String] = tools.keys.asScala.toList

  def ALL_TOOLS: List[ToolDefinition] = tools.asScala.values.map { t =>
    val schema = RemoteExecutor.augmentSchema(t.name, t.inputSchema)
    ToolDefinition(t.name, t.description, schema)
  }.toList

  /** Builtin tool names (non-MCP), used by frontend to build configurable tool list. */
  def builtinToolNames: List[String] =
    tools.asScala.keys.filterNot(n => n.startsWith("mcp__") || pluginEngineNames.contains(n)).toList.sorted

  /** 插件分发的引擎工具名（不进内建清单）。 */
  private val pluginEngineNames: Set[String] =
    (BrowserVerbNames.All ++ DesktopVerbNames.All ++ DesktopWriteVerbNames.All ++ DesktopRecordVerbNames.All).toSet

  /**
   * 面判定（P0-1 / P-M1，2026-09-20）：该注册名对应的实例是否为**外部工具**
   * （ScriptTool，`~/.nebflow/tools/<name>/tool.json` 装载）。
   * 只读、不改变任何注册行为（`registerTool` / `unregisterTool` 逐字不动）。
   */
  def isExternalTool(name: String): Boolean =
    tools.get(name) match
      case t: ScriptTool => true
      case _ => false

  def registerTool(tool: Tool): Unit =
    tools.put(tool.name, tool)

  def registerTools(newTools: List[Tool]): Unit =
    newTools.foreach(t => tools.put(t.name, t))

  /** Unregister a single tool by name. */
  def unregisterTool(name: String): Unit =
    tools.remove(name)

  /** Unregister all tools whose name starts with the given prefix (e.g. "mcp__zai__"). */
  def unregisterToolsByPrefix(prefix: String): Unit =
    tools.keySet.removeIf(_.startsWith(prefix))
end ToolRegistry
