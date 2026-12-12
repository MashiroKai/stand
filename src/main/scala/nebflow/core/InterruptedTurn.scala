package nebflow.core

import cats.effect.IO
import nebflow.shared.{ContentBlock, Message, NebflowLogger, PathUtil}

/**
 * InterruptedTurn —— 「被掐那一轮」的落盘台账 + 如实恢复提示语（kill-gate 变更 P0-c 止血，
 * 2026-12-12；design §10.2，问题 9）。
 *
 * **所在层（为什么在 core 而不是 agent）**：两个写入方分处两层——看门狗
 * （`core.processor.TaskStuckWatcher`，动手前落盘）与监督者（`agent.BackoffSupervisor`，
 * 重启前补台账）。`core` 在 `agent` 之下（`scripts/check-scala-layers.mjs` 的 LAYER_ORDER），
 * 因此单点必须落在 `core`，上层反向引用它才成立；本件只依赖 `shared`（原语类型）与
 * `core.AtomicJson`（原子写），不依赖 `agent` 任何符号。
 *
 * == 关闭的缺口 ==
 * 现状被看门狗 / 崩溃掐断的那一轮**不留任何结构化痕迹**，恢复时子会话看到的只有一句
 * 固定文案「Your previous turn was interrupted by a crash.」（`BackoffSupervisor` 的
 * `nudgeText`）。后果是 12-11 事故的第 ④⑤ 环：模型不知道自己上一轮做过什么、派过什么，
 * 于是**原样重派**同一个子代理，再次被掐——循环由此闭合。
 *
 * 本台账把「动手之前」的事实落盘，并据此生成**如实**的恢复提示语：
 *   - 谁掐的（cause）+ 什么时候 + 第几拍（attempt）+ 许可证 id（P1 起有值）；
 *   - 本轮已完成的工具调用（名字 + 成败）；
 *   - 在飞的那一次调用（名字 + 已耗时）与已派出但未返回的子代理会话 id。
 *
 * == 纪律 ==
 *  - **纯加性 / fail-soft**：写失败 = WARN + None，绝不打断停止或恢复本身（这两条都是
 *    救命腿）。
 *  - **单写点**：本对象的 `recordStop` / `recordCrash` 是唯一写入口（与
 *    `RevivalCheckpoint` 同款：一次重写整件，不做增量补丁）。
 *  - **落盘时机**：`recordStop` 由**动手方**在调原语之前调用（watchdog / 人点 / 判官
 *    判词三处同一条纪律）；`recordCrash` 由监督者在自己要重启之前调用——两者都保证
 *    「哪怕进程立刻死也有账」。
 *  - 与 `ResumeHandoff` / `RevivalCheckpoint` 同一套「最小进度损失」口径：本件只记录
 *    事实，**不改**续跑边界（那是 `ResumeHandoff` 的职责）。
 */
object InterruptedTurn:

  private val logger = NebflowLogger.forName("nebflow.core.interrupted-turn")

  /** 台账文件名（`<dataRoot>/sessions/<sid>/interrupted-turn.json`，与复兴台账平级不冲突）。 */
  val FileName: String = "interrupted-turn.json"

  /** 提示语里逐字列出的调用条数上限（更多只报计数，避免提示语无限膨胀）。 */
  val ListedCallsLimit: Int = 12

  /** 掐断来源的**封闭词表**（与 design §10.2 的「被掐原因」栏逐字一致）。 */
  object Cause:
    val WatchdogStop: String = "watchdog-stop"
    val JudgeVerdict: String = "judge-verdict"
    val HumanClick: String = "human-click"
    val Cancel: String = "cancel"
    val Crash: String = "crash"
    val All: List[String] = List(WatchdogStop, JudgeVerdict, HumanClick, Cancel, Crash)

  /** 一次已完成的工具调用（名字 + 是否失败）。 */
  final case class CompletedCall(toolName: String, isError: Boolean)

  /**
   * 台账内容。
   *
   * @param cause              掐断来源（[[Cause]] 封闭词表之一）
   * @param permitId           许可证 id（P0 期为空串；P1 起为 `KillGate.Permit.id`）
   * @param at                 落盘时刻（epoch ms）
   * @param attempt            该会话本 episode 的第几拍（watchdog 的 `stopCounts` 值；崩溃腿为重启次数）
   * @param turnStartMessageIdx 本轮起点的转录游标（未知 = -1）
   * @param inflightTool       在飞工具名（无 = None）
   * @param inflightElapsedMs  在飞工具已耗时（无 = 0）
   * @param completed          本轮已完成的工具调用（至多 [[ListedCallsLimit]] 条，其余只计数）
   * @param dispatchedChildren 本轮已派出、尚未返回的子代理会话 id
   */
  final case class Record(
    cause: String,
    permitId: String,
    at: Long,
    attempt: Int,
    turnStartMessageIdx: Int,
    inflightTool: Option[String],
    inflightElapsedMs: Long,
    completed: List[CompletedCall],
    dispatchedChildren: List[String]
  ):

    /** 台账 JSON（落盘面；字段名稳定，供离线取证与回放消费）。 */
    def json(sessionId: String): io.circe.Json =
      io.circe.Json.obj(
        "type" -> io.circe.Json.fromString("interrupted-turn"),
        "sessionId" -> io.circe.Json.fromString(sessionId),
        "cause" -> io.circe.Json.fromString(cause),
        "permitId" -> io.circe.Json.fromString(permitId),
        "at" -> io.circe.Json.fromLong(at),
        "attempt" -> io.circe.Json.fromInt(attempt),
        "turnStartMessageIdx" -> io.circe.Json.fromInt(turnStartMessageIdx),
        "inflightTool" -> inflightTool.fold(io.circe.Json.Null)(io.circe.Json.fromString),
        "inflightElapsedMs" -> io.circe.Json.fromLong(inflightElapsedMs),
        "completed" -> io.circe.Json.fromValues(
          completed.map(c =>
            io.circe.Json.obj(
              "tool" -> io.circe.Json.fromString(c.toolName),
              "isError" -> io.circe.Json.fromBoolean(c.isError)
            )
          )
        ),
        "dispatchedChildren" -> io.circe.Json.fromValues(dispatchedChildren.map(io.circe.Json.fromString))
      )

  end Record

  def pathFor(sessionId: String): os.Path =
    PathUtil.dataRoot / "sessions" / sessionId / FileName

  /** 转录 → 本轮已完成的工具调用（纯函数：`tool_use` 之后有同 id 的 `tool_result` 才算完成）。 */
  def completedCallsOf(transcript: List[Message]): List[CompletedCall] =
    val blocks = transcript.flatMap(_.content.toOption.getOrElse(Nil))
    val results = blocks.collect { case r: ContentBlock.ToolResult => r.toolUseId -> r.isError.getOrElse(false) }.toMap
    blocks.collect { case u: ContentBlock.ToolUse if results.contains(u.id) => CompletedCall(u.name, results(u.id)) }

  /** 转录 → 已派出但尚无 `tool_result` 的子代理会话（`Subagent` 的 `tool_use` 无结果）。 */
  def dispatchedChildrenOf(transcript: List[Message]): List[String] =
    val blocks = transcript.flatMap(_.content.toOption.getOrElse(Nil))
    val resultIds = blocks.collect { case r: ContentBlock.ToolResult => r.toolUseId }.toSet
    blocks.collect {
      case u: ContentBlock.ToolUse if u.name == "Subagent" && !resultIds.contains(u.id) => u.id
    }

  /**
   * **动手之前**落盘（watchdog / 人点 / 判官判词三处共用）：调用方把自己已知的事实交进来，
   * 本对象负责写盘。`transcript` 为 None 时 completed/children 两栏留空（调用方没有转录——
   * 例如 watchdog 只有 registry 记录）——这不是缺陷：监督者在真要重启时会用
   * [[recordCrash]] 从转录补齐同一份台账。
   *
   * fail-soft：任何故障只 WARN。
   */
  def recordStop(
    sessionId: String,
    cause: String,
    at: Long,
    attempt: Int,
    inflightTool: Option[String],
    inflightElapsedMs: Long,
    permitId: String = "",
    transcript: Option[List[Message]] = None,
    turnStartMessageIdx: Int = -1
  ): IO[Option[Record]] =
    if sessionId.trim.isEmpty then IO.pure(None)
    else
      val record = Record(
        cause = if Cause.All.contains(cause) then cause else Cause.Crash,
        permitId = permitId,
        at = at,
        attempt = attempt,
        turnStartMessageIdx = turnStartMessageIdx,
        inflightTool = inflightTool,
        inflightElapsedMs = inflightElapsedMs,
        completed = transcript.map(completedCallsOf).getOrElse(Nil),
        dispatchedChildren = transcript.map(dispatchedChildrenOf).getOrElse(Nil)
      )
      persist(sessionId, record)

  /** 崩溃腿：监督者在自己重启之前调用，并用转录补齐「已完成 / 已派出」两栏。 */
  def recordCrash(
    sessionId: String,
    transcript: List[Message],
    at: Long,
    attempt: Int,
    inflightTool: Option[String] = None,
    inflightElapsedMs: Long = 0L
  ): IO[Option[Record]] =
    if sessionId.trim.isEmpty then IO.pure(None)
    else
      IO.blocking(loadSync(sessionId)).flatMap {
        case Some(prev) if prev.cause != Cause.Crash =>
          // 停止方已经落过一条（watchdog-stop / human-click / …）：**保留它的 cause 与
          // permitId**，只把转录补出来的两栏补上——「谁掐的」这条事实绝不被崩溃腿覆盖
          // （否则恢复提示语又会退回「crashed」）。
          persist(
            sessionId,
            prev.copy(
              completed = completedCallsOf(transcript),
              dispatchedChildren = dispatchedChildrenOf(transcript),
              inflightTool = prev.inflightTool.orElse(inflightTool),
              inflightElapsedMs =
                if prev.inflightElapsedMs > 0L then prev.inflightElapsedMs else inflightElapsedMs
            )
          )
        case _ =>
          persist(
            sessionId,
            Record(
              cause = Cause.Crash,
              permitId = "",
              at = at,
              attempt = attempt,
              turnStartMessageIdx = -1,
              inflightTool = inflightTool,
              inflightElapsedMs = inflightElapsedMs,
              completed = completedCallsOf(transcript),
              dispatchedChildren = dispatchedChildrenOf(transcript)
            )
          )
      }

  private def persist(sessionId: String, record: Record): IO[Option[Record]] =
    IO.blocking {
      val path = pathFor(sessionId)
      os.makeDir.all(path / os.up)
      AtomicJson.writeSync(path, record.json(sessionId).noSpaces)
      record
    }.map(Some(_))
      .handleErrorWith(e =>
        logger
          .warn(s"[interrupted-turn] write failed for $sessionId (the stop/restart proceeds): ${e.getMessage}")
          .as(None)
      )

  private def loadSync(sessionId: String): Option[Record] =
    val path = pathFor(sessionId)
    if !os.exists(path) then None
    else
      io.circe.parser.parse(os.read(path)) match
        case Left(_) => None
        case Right(json) =>
          val cursor = json.hcursor
          for
            cause <- cursor.get[String]("cause").toOption
            at <- cursor.get[Long]("at").toOption
          yield Record(
            cause = cause,
            permitId = cursor.get[String]("permitId").toOption.getOrElse(""),
            at = at,
            attempt = cursor.get[Int]("attempt").toOption.getOrElse(0),
            turnStartMessageIdx = cursor.get[Int]("turnStartMessageIdx").toOption.getOrElse(-1),
            inflightTool = cursor.get[String]("inflightTool").toOption,
            inflightElapsedMs = cursor.get[Long]("inflightElapsedMs").toOption.getOrElse(0L),
            completed = cursor
              .get[List[io.circe.Json]]("completed")
              .toOption
              .getOrElse(Nil)
              .flatMap(j =>
                for tool <- j.hcursor.get[String]("tool").toOption
                yield CompletedCall(tool, j.hcursor.get[Boolean]("isError").toOption.getOrElse(false))
              ),
            dispatchedChildren = cursor.get[List[String]]("dispatchedChildren").toOption.getOrElse(Nil)
          )

  /** 读台账（fail-soft：读不到 / 坏 JSON ⇒ None）。 */
  def load(sessionId: String): IO[Option[Record]] =
    IO.blocking(loadSync(sessionId)).handleErrorWith(e =>
      logger.warn(s"[interrupted-turn] read failed for $sessionId: ${e.getMessage}").as(None)
    )

  /** 清台账（该会话正常收尾时调用；不存在 = 无操作）。 */
  def clear(sessionId: String): IO[Unit] =
    IO.blocking {
      val path = pathFor(sessionId)
      if os.exists(path) then os.remove(path)
    }.handleErrorWith(e => logger.warn(s"[interrupted-turn] clear failed for ${sessionId}: ${e.getMessage}"))

  /**
   * **如实的恢复提示语**（取代 `nudgeText` 里那句固定的
   * 「Your previous turn was interrupted by a crash.」）。
   *
   * 逐字给出：真实来源与拍次 + 已完成的工具调用（名字与成败）+ 在飞的那一次（名字与
   * 已耗时）+ 已派出未返回的子代理 + 一句「已完成的不重做」。没有台账（旧数据 / 首次
   * 崩溃前未落盘）⇒ 如实说「没有落盘记录」，**不**冒充 crash。
   */
  def nudge(record: Option[Record]): String =
    record match
      case None =>
        "[system] Your previous turn was stopped, and no structured record of that turn was persisted " +
          "(the stop happened before the ledger was written). Continue your task from where it left off " +
          "— do not re-dispatch work whose result you can already see in this transcript."
      case Some(r) =>
        val causeLine = r.cause match
          case Cause.WatchdogStop => "by the stuck-task watchdog (a rule-based stop, not a crash)"
          case Cause.JudgeVerdict => "after a judge verdict authorised ending the turn (not a crash)"
          case Cause.HumanClick => "because a human ended it (not a crash)"
          case Cause.Cancel => "because the session was cancelled"
          case _ => "by a genuine crash of the agent process"
        val completedLine =
          if r.completed.isEmpty then "Completed tool calls this turn: none."
          else
            val listed =
              r.completed.take(ListedCallsLimit).map(c => s"${c.toolName}${if c.isError then " (failed)" else ""}")
            val more =
              if r.completed.size > ListedCallsLimit then s" (+${r.completed.size - ListedCallsLimit} more)" else ""
            s"Completed tool calls this turn: ${listed.mkString(", ")}$more."
        val inflightLine = r.inflightTool match
          case Some(tool) => s"The in-flight call was ${tool} (${r.inflightElapsedMs / 1000}s elapsed)."
          case None => "Nothing was in flight when the turn ended."
        val childrenLine =
          if r.dispatchedChildren.isEmpty then ""
          else
            s" Sub-agent(s) dispatched in that turn and never returned: ${r.dispatchedChildren.mkString(", ")} " +
              "(check their result before dispatching them again)."
        "[system] Your previous turn was stopped " + causeLine +
          s" after ${math.max(0L, r.inflightElapsedMs) / 1000}s (attempt #${r.attempt}). " +
          completedLine + " " + inflightLine + childrenLine +
          " Continue from here — do not re-dispatch what already finished."

end InterruptedTurn
