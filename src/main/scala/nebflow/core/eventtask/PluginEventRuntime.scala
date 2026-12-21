package nebflow.core.eventtask

import cats.effect.IO
import cats.syntax.all.*
import io.circe.*
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.agent.BotIdentityResolver
import nebflow.core.BotRecord
import nebflow.core.mcp.{McpCardProtocol, McpClient, McpClientRegistry}
import nebflow.core.plugin.{PluginMcpManager, PluginRegistry}
import nebflow.core.tools.ToolRegistry
import nebflow.shared.NebflowLogger

import scala.concurrent.duration.*
import scala.util.control.NonFatal

/**
 * E5b 插件事件探针运行时：到点 ensure 插件进程 → 经 MCP `tools/call` 调 `events`
 * 声明的非交互检测工具 → 判定新信并推进水位（`conditionState`）。
 *
 * 硬口径：
 * - 只调 `events` 声明的检测工具；`send_email` 等交互性工具永不参与（调用前硬拒）。
 * - 检测不经模型、不出卡；工具返回 `pending_user_action` 卡按探针失败丢弃。
 * - 首次运行水位为空只建基线不提醒；`uidvalidity` 变化重置基线并跳过本次。
 * - 检测走 MCP tools/call，不碰 shell（Windows #4908）。
 */
trait PluginEventRuntime:

  def evaluate(
    task: EventTask,
    bot: Option[BotRecord],
    spec: EventTriggerSpec.Conditional,
    now: Long
  ): IO[ConditionOutcome]

object PluginEventRuntime:

  private val logger = NebflowLogger.forName("stand.eventtask.plugin-event")

  val MaxFailureBackoffMs: Long = 30 * 60 * 1000L
  val DetectorCallTimeout: FiniteDuration = 30.seconds
  private val WatermarkPlaceholder = "${watermark}"

  final case class WatermarkState(watermark: Long, uidvalidity: String)
  final case class DetectionResult(uids: List[Long], maxUid: Long, uidvalidity: String)

  /** `uidval` 水位状态编码（存入任务 `conditionState`，随 event-tasks.json 落盘）。 */
  def encodeWatermarkState(state: WatermarkState): String =
    Json.obj("watermark" -> state.watermark.asJson, "uidvalidity" -> state.uidvalidity.asJson).noSpaces

  def decodeWatermarkState(raw: Option[String]): Either[String, Option[WatermarkState]] =
    raw.map(_.trim).filter(_.nonEmpty) match
      case None => Right(None)
      case Some(s) =>
        parse(s).left.map(err => s"watermark state is not valid JSON: ${err.message}").flatMap { json =>
          for
            watermark <- json.hcursor
              .downField("watermark")
              .as[Long]
              .left
              .map(_ => "watermark state field 'watermark' must be an integer")
            uidvalidity <- json.hcursor
              .downField("uidvalidity")
              .as[String]
              .left
              .map(_ => "watermark state field 'uidvalidity' must be a string")
          yield Some(WatermarkState(watermark, uidvalidity))
        }

  def parseDetectionResult(text: String, decl: PluginRegistry.BotEventDecl): Either[String, DetectionResult] =
    parse(text.trim).left.map(err => s"detector result is not valid JSON: ${err.message}").flatMap { json =>
      for
        maxUid <- json.hcursor
          .downField(decl.resultMaxField)
          .focus
          .flatMap(_.asNumber)
          .flatMap(_.toLong)
          .toRight(s"detector result field '${decl.resultMaxField}' must be an integer")
        uidValidityField <- json.hcursor
          .downField(decl.resultResetKeyField)
          .focus
          .toRight(s"detector result field '${decl.resultResetKeyField}' is missing")
        uidvalidity <- uidValidityField.asString
          .orElse(uidValidityField.asNumber.flatMap(_.toLong).map(_.toString))
          .toRight(s"detector result field '${decl.resultResetKeyField}' must be a string or integer")
        listJson <- json.hcursor
          .downField(decl.resultListField)
          .focus
          .toRight(s"detector result field '${decl.resultListField}' is missing")
        arr <- listJson.asArray.toRight(s"detector result field '${decl.resultListField}' must be an array")
        uids <- arr.toList.traverse { item =>
          item.asNumber
            .flatMap(_.toLong)
            .toRight(s"detector result field '${decl.resultListField}' must contain only integers")
        }
      yield DetectionResult(uids, maxUid, uidvalidity)
    }

  /** `${watermark}` 占位替换：整值占位替换为数字（首次无水位 ⇒ 0），字符串内嵌则文本替换。 */
  def renderArgs(args: JsonObject, watermark: Option[Long]): JsonObject =
    JsonObject.fromIterable(args.toList.map { case (k, v) => k -> renderValue(v, watermark) })

  private def renderValue(value: Json, watermark: Option[Long]): Json =
    value.fold(
      jsonNull = Json.Null,
      jsonBoolean = Json.fromBoolean,
      jsonNumber = Json.fromJsonNumber,
      jsonString = s =>
        if s.trim == WatermarkPlaceholder then watermark.map(Json.fromLong).getOrElse(Json.fromLong(0L))
        else Json.fromString(s.replace(WatermarkPlaceholder, watermark.map(_.toString).getOrElse("0"))),
      jsonArray = arr => Json.fromValues(arr.map(renderValue(_, watermark))),
      jsonObject = obj => Json.fromJsonObject(renderArgs(obj, watermark))
    )

  def isPluginEventTask(task: EventTask): Boolean =
    task.triggerSpec match
      case c: EventTriggerSpec.Conditional => c.probeKind == ConditionalProbeKind.PluginEvent
      case _ => false

  /** 固定注入文本（不带发件人、主题与正文）。 */
  def injectionText(newCount: Int, maxUid: Long): String =
    s"[邮件来信提醒] 新邮件 $newCount 封（最大编号 $maxUid），用 list_emails / read_email 查看并按需回复作者。"

  /** 失败退避：min(intervalMs × 2^(n-1), 30 分钟)。 */
  def failureBackoffMs(intervalMs: Long, failureStreak: Int): Long =
    val base = math.max(1000L, intervalMs)
    val n = math.max(1, failureStreak)
    var ms = base
    var step = 1
    while step < n && ms < MaxFailureBackoffMs do
      ms = if ms > MaxFailureBackoffMs / 2 then MaxFailureBackoffMs else ms * 2
      step += 1
    math.min(ms, MaxFailureBackoffMs)

  def callOutcomeWithTimeout(
    client: McpClient,
    tool: String,
    args: JsonObject
  ): IO[McpCardProtocol.McpCallOutcome] =
    client
      .callToolOutcome(tool, args)
      .timeoutTo(
        DetectorCallTimeout,
        IO.raiseError(
          new java.util.concurrent.TimeoutException(s"detector tool '$tool' timed out after $DetectorCallTimeout")
        )
      )

  private def lookupPluginClient(plugin: PluginRegistry.PluginDef, tool: String): Option[McpClient] =
    val serverIds = plugin.mcpServers.keys.toList.sorted.map(s => PluginMcpManager.serverIdFor(plugin.name, s))
    val registered = ToolRegistry.registeredToolNames.toSet
    val preferred = serverIds.filter(sid => registered.contains(s"mcp__${sid}__$tool"))
    (preferred ++ serverIds).distinct.flatMap(McpClientRegistry.get).headOption

  /** 生产装配：经 PluginRegistry 解析声明、BotIdentityResolver ensure acquire、McpClientRegistry 调检测工具。 */
  def production(pluginMcp: Option[PluginMcpManager]): PluginEventRuntime =
    new DefaultPluginEventRuntime(
      resolvePlugin = name => PluginRegistry.resolve(name),
      ensureMounted = (sessionId, plugin) =>
        pluginMcp match
          case Some(mgr) => BotIdentityResolver.ensureBotPluginMounted(sessionId, plugin, mgr)
          case None => IO.pure(Left("PluginMcpManager is not wired to EventTaskService")),
      lookupClient = lookupPluginClient,
      callTool = callOutcomeWithTimeout
    )

  /** 未接线占位（测试/旧构造面默认）——插件事件探针明确失败而不是静默跳过。 */
  val unwired: PluginEventRuntime = new PluginEventRuntime:
    override def evaluate(
      task: EventTask,
      bot: Option[BotRecord],
      spec: EventTriggerSpec.Conditional,
      now: Long
    ): IO[ConditionOutcome] =
      IO.pure(ConditionOutcome(ConditionVerdict.Failed("PluginEventRuntime is not wired"), None))

end PluginEventRuntime

final class DefaultPluginEventRuntime(
  resolvePlugin: String => IO[Either[String, PluginRegistry.PluginDef]],
  ensureMounted: (String, PluginRegistry.PluginDef) => IO[Either[String, Unit]],
  lookupClient: (PluginRegistry.PluginDef, String) => Option[McpClient],
  callTool: (McpClient, String, JsonObject) => IO[McpCardProtocol.McpCallOutcome]
) extends PluginEventRuntime:

  import PluginEventRuntime.*

  private val logger = NebflowLogger.forName("stand.eventtask.plugin-event")

  private def fail(reason: String): IO[ConditionOutcome] =
    IO.pure(ConditionOutcome(ConditionVerdict.Failed(reason), None))

  override def evaluate(
    task: EventTask,
    botOpt: Option[BotRecord],
    spec: EventTriggerSpec.Conditional,
    now: Long
  ): IO[ConditionOutcome] =
    ConditionalProbeKind.parsePluginEventParam(spec.probeParam) match
      case None =>
        fail(s"Malformed plugin-event probe param '${spec.probeParam.take(80)}'")
      case Some((pluginName, eventId)) =>
        botOpt match
          case None =>
            fail(s"Plugin event '$pluginName/$eventId' has no owner bot")
          case Some(bot) =>
            val assigned = bot.plugins.map(_.trim).filter(_.nonEmpty).distinct
            if !assigned.contains(pluginName) then fail(s"Plugin '$pluginName' is not assigned to bot '${bot.id}'")
            else
              resolvePlugin(pluginName).flatMap {
                case Left(err) => fail(err)
                case Right(plugin) if !plugin.trust.trusted =>
                  fail(s"Plugin '$pluginName' is blocked (deny-list)")
                case Right(plugin) =>
                  plugin.botEvents.find(_.id == eventId) match
                    case None =>
                      fail(s"Plugin '$pluginName' declares no event '$eventId'")
                    case Some(decl) =>
                      val tool = decl.detectorTool.trim
                      if tool.isEmpty then
                        fail(s"Plugin '$pluginName' event '$eventId' declares an empty detector tool")
                      else if PluginRegistry.PluginEventInteractiveTools.exists(_.equalsIgnoreCase(tool)) then
                        fail(
                          s"Plugin '$pluginName' event '$eventId' declares interactive tool '$tool' — " +
                            "interactive tools never run in event detection"
                        )
                      else
                        val sessionId = nebflow.core.BotTaskIsolation.effectiveSessionId(bot)
                        ensureMounted(sessionId, plugin).flatMap {
                          case Left(err) =>
                            fail(s"ensure plugin '$pluginName' mounted failed: $err")
                          case Right(_) =>
                            lookupClient(plugin, tool) match
                              case None =>
                                fail(s"Plugin '$pluginName' MCP server exposing '$tool' is not available")
                              case Some(client) =>
                                decodeWatermarkState(spec.conditionState) match
                                  case Left(err) => fail(err)
                                  case Right(prev) =>
                                    val args = renderArgs(decl.detectorArgs, prev.map(_.watermark))
                                    callTool(client, tool, args).attempt.flatMap {
                                      case Left(err) =>
                                        val reason =
                                          Option(err.getMessage)
                                            .filter(_.trim.nonEmpty)
                                            .getOrElse(err.getClass.getSimpleName)
                                        fail(s"detector tool '$tool' call failed: $reason")
                                      case Right(McpCardProtocol.McpCallOutcome.Normal(text, false)) =>
                                        parseDetectionResult(text, decl) match
                                          case Left(err) => fail(err)
                                          case Right(result) =>
                                            prev match
                                              case None =>
                                                // 首次运行：只建基线，不把历史旧信当新信
                                                IO.pure(
                                                  ConditionOutcome(
                                                    ConditionVerdict.Unmet,
                                                    Some(
                                                      encodeWatermarkState(
                                                        WatermarkState(result.maxUid, result.uidvalidity)
                                                      )
                                                    )
                                                  )
                                                )
                                              case Some(st) if st.uidvalidity != result.uidvalidity =>
                                                // uidvalidity 变化：重置基线并跳过本次
                                                IO.pure(
                                                  ConditionOutcome(
                                                    ConditionVerdict.Unmet,
                                                    Some(
                                                      encodeWatermarkState(
                                                        WatermarkState(result.maxUid, result.uidvalidity)
                                                      )
                                                    )
                                                  )
                                                )
                                              case Some(st) =>
                                                val fresh = result.uids.filter(_ > st.watermark)
                                                val nextWatermark = math.max(st.watermark, result.maxUid)
                                                val nextState = encodeWatermarkState(
                                                  WatermarkState(nextWatermark, result.uidvalidity)
                                                )
                                                if fresh.nonEmpty then
                                                  IO.pure(
                                                    ConditionOutcome(
                                                      ConditionVerdict.Met,
                                                      Some(nextState),
                                                      pluginEventHit = Some(PluginEventHit(fresh.size, result.maxUid))
                                                    )
                                                  )
                                                else IO.pure(ConditionOutcome(ConditionVerdict.Unmet, Some(nextState)))
                                      case Right(McpCardProtocol.McpCallOutcome.Normal(text, true)) =>
                                        fail(s"detector tool '$tool' returned error: ${text.take(200)}")
                                      case Right(McpCardProtocol.McpCallOutcome.PendingCard(_, _)) =>
                                        fail(
                                          s"detector tool '$tool' returned a pending user-action card — discarded, treated as probe failure"
                                        )
                                      case Right(McpCardProtocol.McpCallOutcome.MalformedCard(err)) =>
                                        fail(s"detector tool '$tool' returned a malformed card — discarded: $err")
                                      case Right(McpCardProtocol.McpCallOutcome.UnsupportedCard(cardType, _)) =>
                                        fail(
                                          s"detector tool '$tool' returned an unsupported card '$cardType' — discarded"
                                        )
                                    }
                        }
              }
    end match
  end evaluate

end DefaultPluginEventRuntime
