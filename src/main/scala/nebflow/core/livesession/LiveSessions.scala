package nebflow.core.livesession

import cats.effect.IO

/** Process-local singleton for unified BU / CU live-session state. */
object LiveSessions:
  val registry: LiveSessionRegistry = new LiveSessionRegistry()

  /**
   * **Live-target owner key 单公式**（bot / temp 现场可视批 2026-12-15 · D3）：
   * WS 侧 `liveSessions` / `cuSelectTarget` / `cuWatchTicket` 三处门与引擎侧 CU target
   * 自动登记（[[nebflow.core.desktop.CuWatchHub]] 同进程的 `CuSessionTarget`）必须同源，
   * 否则登记了却查不到、也索不到票。取数 = 本机 owner 锚 sub（`OwnerIdentity.localAnchor`）
   * → 连接会话的 accountSub → `"local"`（与三处 WS 门原有表达式逐字等价，集中于此一处）。
   */
  def ownerKey(anchorSub: Option[String], sessionAccountSub: Option[String]): String =
    anchorSub.orElse(sessionAccountSub).getOrElse("local")

  /**
   * 引擎侧 owner 锚 sub 读缝：gateway 装配时的 [[nebflow.gateway.OwnerIdentity.localAnchor]]
   * 挂进来（core 不得反向依赖 gateway）。缺省 None ⇒ ownerKey = "local"（未挂载的测试/直调面）。
   */
  @volatile var localAnchorSub: () => IO[Option[String]] = () => IO.pure(None)

  /**
   * BU 关闭路径的 live target 即时清理（#5102 · 设计稿 §2.2 / A11）：页签关闭失效单条
   * （targetKey = `<bSession>:<tabId>`），浏览器会话关闭失效该会话全部页签（前缀 `<bSession>:`）。
   * 不依赖 owner/taskSessionId，调用面（BrowserSessions）只需知道浏览器会话名与页签 id。
   */
  def invalidateBrowserTab(bSession: String, tabId: String, reasonCode: String = "TAB_CLOSED"): Unit =
    val b = bSession.trim
    val t = tabId.trim
    if b.nonEmpty && t.nonEmpty then registry.invalidateByTargetKey(LiveKind.Bu, s"$b:$t", reasonCode)

  def invalidateBrowserSession(bSession: String, reasonCode: String = "BROWSER_CLOSED"): Unit =
    val b = bSession.trim
    if b.nonEmpty then registry.invalidateByTargetPrefix(LiveKind.Bu, s"$b:", reasonCode)

  /** 引擎侧（无 WS 请求上下文）的 live target owner key：与 WS 门同一条 [[ownerKey]]。 */
  def engineOwnerKey: IO[String] = localAnchorSub().map(sub => ownerKey(sub, None))

  /**
   * live target 行的展示名（避免 bot / temp 会话显示裸 UUID）：
   *   - delegate 会话 → [[nebflow.core.delegate.DelegateRegistry]] 名；
   *   - bot 会话 → bots 表（执行上下文已带 `botId` 时按 id 查，否则按 sessionId 反查）的 bot 名；
   *   - 其余（含 temp 会话）→ None（temp 的「临时会话」文案由前端 locale 按会话种类给）。
   */
  def agentNameOf(sessionId: String, botId: Option[String] = None): IO[Option[String]] =
    val sid = sessionId.trim
    val delegateName =
      if sid.isEmpty then None
      else
        nebflow.core.delegate.DelegateRegistry
          .find(sid)
          .flatMap(_.name)
          .map(_.trim)
          .filter(_.nonEmpty)
    delegateName match
      case Some(n) => IO.pure(Some(n))
      case None =>
        val botName: IO[Option[String]] =
          botId.map(_.trim).filter(_.nonEmpty) match
            case Some(id) => nebflow.core.BotStore.default.get(id).map(_.map(_.name))
            case None =>
              if sid.isEmpty then IO.pure(None)
              else nebflow.core.BotStore.default.findBySessionId(sid).map(_.map(_.name))
        botName
          .flatMap {
            case Some(n) if n.trim.nonEmpty => IO.pure(Some(n.trim))
            case _ if sid.nonEmpty =>
              nebflow.core.BotStore.default.findBySessionId(sid).map(_.map(_.name.trim).filter(_.nonEmpty))
            case _ => IO.pure(None)
          }
          .handleError(_ => None)
