package nebflow.core.tools

import io.circe.*
import io.circe.syntax.*
import nebflow.core.ask.AskSessions
import nebflow.shared.PathUtil

import java.nio.charset.StandardCharsets

/**
 * Audit logger for `SocialRead` tool invocations (`<dataRoot>/social-read-audit.jsonl`).
 *
 * Mirrors `ExecutorRoleGate`'s `role-gate-audit.jsonl` family:
 *   - Append-only JSONL under `<dataRoot>/social-read-audit.jsonl` (synchronized, `createFolders = true`).
 *   - Failures in audit I/O never break tool execution.
 *   - Records caller role, sessionId, botId, timestamp, action, target (conversationId / scope),
 *     locator/query summary, hitCount, and status.
 */
object SocialReadAudit:
  val FileName = "social-read-audit.jsonl"
  private val MaxSummaryChars = 160
  private val lock = new AnyRef

  @volatile private var auditRootOverride: Option[os.Path] = None

  /** Test seam: redirect audit output to a temp directory for isolated unit specs. */
  private[nebflow] def setAuditRootForSpec(dir: os.Path): Unit =
    auditRootOverride = Some(dir)

  /** Test seam: clear test override. */
  private[nebflow] def resetAuditRootForSpec(): Unit =
    auditRootOverride = None

  def auditFile(dataRootOverride: Option[os.Path] = None): os.Path =
    val root = dataRootOverride.orElse(auditRootOverride).getOrElse(PathUtil.dataRoot)
    root / FileName

  private def truncateSummary(raw: Option[String]): Option[String] =
    raw.map(_.trim).filter(_.nonEmpty).map { s =>
      if s.length <= MaxSummaryChars then s else s.take(MaxSummaryChars - 3) + "..."
    }

  private def callerLabel(ctx: ToolContext): String =
    if ctx.isNebulaRoot then "nebula-root"
    else if AskSessions.isAskSession(ctx.sessionId) then "ask"
    else
      ctx.agentDef
        .map(_.category)
        .filter(_.nonEmpty)
        .getOrElse("session")

  private def resolveBotId(ctx: ToolContext): Option[String] =
    ctx.agentDef
      .map(_.name)
      .filter(_.nonEmpty)
      .orElse(ctx.sessionName.filter(_.nonEmpty))

  private def rowJson(
    source: String,
    caller: String,
    sessionId: Option[String],
    botId: Option[String],
    action: String,
    target: Option[String],
    locator: Option[String],
    query: Option[String],
    hitCount: Int,
    status: String,
    error: Option[String]
  ): Json =
    Json.obj(
      "ts" -> System.currentTimeMillis().asJson,
      "event" -> "social_read".asJson,
      "source" -> source.asJson,
      "caller" -> caller.asJson,
      "sessionId" -> sessionId.asJson,
      "botId" -> botId.asJson,
      "action" -> action.asJson,
      "target" -> target.filter(_.nonEmpty).asJson,
      "locator" -> truncateSummary(locator).asJson,
      "querySummary" -> truncateSummary(query).asJson,
      "hitCount" -> hitCount.asJson,
      "status" -> status.asJson,
      "error" -> truncateSummary(error).asJson
    )

  private def write(row: Json, dataRootOverride: Option[os.Path]): Unit =
    try
      val file = auditFile(dataRootOverride)
      lock.synchronized {
        os.write.append(file, (row.noSpaces + "\n").getBytes(StandardCharsets.UTF_8), createFolders = true)
      }
    catch case _: Exception => ()

  def record(
    ctx: ToolContext,
    action: String,
    target: Option[String],
    locator: Option[String],
    query: Option[String],
    hitCount: Int,
    status: String,
    error: Option[String] = None,
    dataRootOverride: Option[os.Path] = None,
    source: String = "tool"
  ): Unit =
    write(
      rowJson(
        source = source,
        caller = callerLabel(ctx),
        sessionId = ctx.sessionId,
        botId = resolveBotId(ctx),
        action = action,
        target = target,
        locator = locator,
        query = query,
        hitCount = hitCount,
        status = status,
        error = error
      ),
      dataRootOverride
    )

  /**
   * CLI 直写面（group-bot 批0，2026-12-14，design §10 / GBP-SCN-024）：`stand messages`
   * 新只读子命令的审计落盘。独立离线进程无 `ToolContext` ⇒ caller=`cli`、
   * sessionId/botId 为空，`source=cli`（工具路径缺省 `source=tool`）。
   */
  def recordCli(
    action: String,
    target: Option[String],
    locator: Option[String],
    query: Option[String],
    hitCount: Int,
    status: String,
    error: Option[String] = None,
    dataRootOverride: Option[os.Path] = None
  ): Unit =
    write(
      rowJson(
        source = "cli",
        caller = "cli",
        sessionId = None,
        botId = None,
        action = action,
        target = target,
        locator = locator,
        query = query,
        hitCount = hitCount,
        status = status,
        error = error
      ),
      dataRootOverride
    )
end SocialReadAudit
