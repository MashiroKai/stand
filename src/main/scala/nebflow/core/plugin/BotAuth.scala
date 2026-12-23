package nebflow.core.plugin

/**
 * BotAuth —— 两层注入协议的「结构闸」判定单点（协议批 B1，台账 #5320/#5767；
 * 设计稿《插件两层注入协议_现状对比__20261218_120114》B1 行，作者 2026-12-18 12:14
 * 六项裁定「全按推荐」）。
 *
 * == 结构分型（取自《Bot授权模型设计__20261218_100817》） ==
 * 顶层两类（Bot 与 temp 同级，都在用户之下）+ 三级层级（Bot 0 级 → delegate 1 级 →
 * subagent 2 级）。判定按**层级与有无聊天面**收口到本入口：
 *   - **0 级**（Bot 会话 / temp 会话）= 有聊天面：可装载用户面工具与交互性 MCP
 *     （交互卡、确认卡、等用户点选——交互有去处）；
 *   - **1 / 2 级**（delegate / subagent 等执行侧）= 无聊天面：**永不装载**用户面
 *     工具与交互性 MCP——交互卡弹出去无处可去；两级的结构闸判定相同（裁定①：
 *     2 级同享 for delegate 非交互段，交互面照样永禁）。
 *
 * == B1 的三个闸点 ==
 *   1. 会话级挂载守门「插件类型 × 会话层级」（`SessionPluginMounts.guard`——三修批
 *      2026-12-21 已落：bot 型经 agent 自选挂载恒拒；非 bot 型 × Bot 会话拒）；
 *   2. **用户面工具剥离收口**：名单单点 = [[UserFacingTools]]（AskSessions.
 *      UserFacingOnlyTools 经它取集——同一份名单两处引用零漂移）；
 *   3. **插件自带工具碰用户面能力 = 每次调用过本闸**：交互卡 MCP 工具在 awaitCard
 *      前（McpClient 包装点）与广播卡片帧前（McpCardStore.awaitCard）各检一次，
 *      判定共用 [[interactiveMcpRefusal]]——1 / 2 级一律拒：不建卡、不持久化、
 *      不挂起、不广播。
 *
 * == fail-closed 口径 ==
 * 会话层级判不出（ToolContext.sessionLayer = None / [[Layer.Unresolved]]）按
 * **无聊天面**处理——与 `toolExecutionIdentityRole` 的 None = trusted-identity
 * fail-closed 同纪律；有聊天面会话的构造点（AgentSessionExecution toolCtx 组装）
 * 必须显式接线 sessionLayer。
 */
object BotAuth:

  /** 会话层级（三层分型 + 判不出）。 */
  enum Layer:
    /** 0 级 · Bot 会话（有聊天面）。 */
    case BotChat

    /** 0 级 · temp 会话（有聊天面；与 Bot 同级，不读 `BotRecord.plugins`）。 */
    case TempChat

    /**
     * 1 / 2 级 · 执行侧（delegate / subagent / 后台节点，无聊天面）——两级的
     * 结构闸判定相同（裁定①：交互面照样永禁）。
     */
    case Executor

    /** 判不出（fail-closed 按无聊天面处理）。 */
    case Unresolved
  end Layer

  /** 有聊天面判定：0 级（Bot / temp）= true；1 / 2 级与判不出 = false。 */
  def hasChatFace(layer: Layer): Boolean =
    layer match
      case Layer.BotChat | Layer.TempChat => true
      case _ => false

  /**
   * 用户面工具名单（单点）：只有 0 级有聊天面的会话装载；delegate / subagent /
   * background / node / general 一律剥离。消费点 = AgentSessionExecution 装配
   * stripSet（经 AskSessions.UserFacingOnlyTools 收口到本常量）。
   */
  // UserTodo（用户待办批 2026-12-23 作者令「开放给所有的bot」）：所有 bot/temp
  // 会话都能写「提请作者去做的事」（侧边栏「待办」面板消费）；执行侧照族规剥离。
  val UserFacingTools: Set[String] = Set("ConversationSearch", "SendMessage", "Card", "UserTodo")

  /**
   * 层级判定（纯函数，spec 直读）。参数形状与 AgentSessionExecution.
   * toolExecutionIdentityRole 相同——前者是**执行身份角色**单点（既有 spec 钉住，
   * 不动），本函数是 B1 **结构闸**单点；两份映射语义锚点一致：depth > 0 = 执行侧，
   * depth 0 命中任一用户可见层面 = 有聊天面，都未命中 = 判不出（fail-closed）。
   */
  def layerOf(
    agentName: String,
    depth: Int,
    tempSession: Boolean,
    botRecordPresent: Boolean,
    dispatcher: Boolean,
    userFacingBot: Boolean,
    askSession: Boolean,
    askGitViz: Boolean,
    delegateSession: Boolean
  ): Layer =
    if depth == 0 && (tempSession || agentName == nebflow.agent.BotIdentityResolver.TempSessionAgentName) then
      Layer.TempChat
    else if depth == 0 && (agentName == nebflow.actor.MainBotIdentity.Name || botRecordPresent || dispatcher ||
        userFacingBot || askSession || askGitViz || delegateSession)
    then Layer.BotChat
    else if depth > 0 then Layer.Executor
    else Layer.Unresolved

  /**
   * 闸共用核心（fail-closed）：1 / 2 级（与判不出）→ Some(拒因，模型可读)；
   * 0 级有聊天面 → None（放行）。sessionLayer = None（构造点未接线）fail-closed 拒。
   */
  private def gateRefusal(sessionLayer: Option[Layer], kind: String, ident: String): Option[String] =
    val noChatFace = sessionLayer.fold(true)(l => !hasChatFace(l))
    if noChatFace then
      Some(
        s"$kind refused by BotAuth structure gate: session has no chat face " +
          s"(delegate/executor layers never receive interactive MCP or user-facing tools; $ident)"
      )
    else None

  /**
   * 交互卡 MCP 调用闸（每次调用过闸——B1 第三闸点，两个检点共用同一判定）：
   * 1 / 2 级（与判不出）调用带卡协议（`stand.mcp.card/v1`）的 MCP 工具 →
   * Some(拒因)；0 级有聊天面 → None。检点一 = McpClient 包装点（awaitCard 前），
   * 检点二 = McpCardStore.awaitCard（记录/持久化/广播卡片帧前）。
   */
  def interactiveMcpRefusal(
    sessionLayer: Option[Layer],
    serverId: String,
    toolName: String
  ): Option[String] =
    gateRefusal(sessionLayer, "interactive MCP card", s"serverId=$serverId tool=$toolName")

  /**
   * 交互性引擎动词调用闸（B2：1 / 2 级调用点前检——裁定③「引擎按行为复核」腿）：
   * 写类动词（computer-use 写类五动词，执行前有写类门确认卡）对无聊天面会话
   * 一律拒；装配面零授予之外的第二道闸。判定与 [[interactiveMcpRefusal]] 同核心。
   */
  def interactiveEngineRefusal(sessionLayer: Option[Layer], toolName: String): Option[String] =
    gateRefusal(sessionLayer, "interactive engine tool", s"tool=$toolName")

end BotAuth
