package nebflow.core.executor

import io.circe.Json
import io.circe.parser.parse

/**
 * ExternalOutputProjection —— 外部执行器 raw 输出流的**单行投影**（输出可读批
 * 2026-12-20 作者裁定③）。
 *
 * 背景（取证批 2026-12-20）：面板「实时输出」条此前把 raw log tail 原样渲染——
 * headless stream-json 是逐行 JSON 事件流，作者看到的是满屏原始 JSON；权限拒绝
 * （`system/permission_denied`）混在其中完全不可读。
 *
 * == 形态 ==
 *   - [[classify]]：单行 → 零或一个可读事件（纯函数、绝不抛；方言覆盖四适配器
 *     的行形态，认不出的 JSON 行 = Other，非 JSON 行 = Noise——噪声绝不误分类）。
 *   - [[Accumulator]]：行级累计器（append 时 O(1) 顺带累加）——`read` 面的
 *     「可读 N 行 / 事件 M 行」计数零全量重算成本。
 *   - `eventsOf`：切片明细（响应只带本切片的有界事件列表，前端累积渲染）。
 *
 * 分类口径（作者批文③）：助手文本 / 工具调用 / 权限拒绝 / 结果 四类可读；
 * init 等协议事件计事件行不渲染；非 JSON 噪声行单独计数不误分类。
 */
object ExternalOutputProjection:

  /** 事件分类（readable = AssistantText | ToolCall | PermissionDenied | Result）。 */
  sealed trait Kind extends Product with Serializable

  object Kind:
    case object AssistantText extends Kind
    case object ToolCall extends Kind
    case object PermissionDenied extends Kind
    case object Result extends Kind
    case object Other extends Kind
    case object Noise extends Kind

    /** 可读类（渲染面）；Other/Noise 只计数。 */
    def isReadable(kind: Kind): Boolean = kind match
      case AssistantText | ToolCall | PermissionDenied | Result => true
      case _ => false

  /** 单个可读事件（label = 短标签如工具名；detail = 有界原文摘录）。 */
  final case class Event(kind: Kind, label: String, detail: String)

  /** 行级累计器（Entry 持有；stdout/stderr 两线程可并发 append——count 内 synchronized）。 */
  final class Accumulator:
    private var readableN = 0L
    private var eventN = 0L
    private var noiseN = 0L
    private var assistantN = 0L
    private var toolN = 0L
    private var deniedN = 0L
    private var resultN = 0L

    def readable: Long = readableN
    def event: Long = eventN
    def noise: Long = noiseN
    def assistant: Long = assistantN
    def tool: Long = toolN
    def denied: Long = deniedN
    def result: Long = resultN

    /** 单行投影并入累计（并发安全）。语义：event=协议事件（排除噪声），readable=event 中人可读的四类。 */
    def count(line: String): Unit = synchronized {
      classify(line) match
        case None => ()
        case Some(ev) =>
          ev.kind match
            case Kind.Noise => noiseN += 1L
            case kind =>
              eventN += 1L
              kind match
                case Kind.AssistantText => assistantN += 1L; readableN += 1L
                case Kind.ToolCall => toolN += 1L; readableN += 1L
                case Kind.PermissionDenied => deniedN += 1L; readableN += 1L
                case Kind.Result => resultN += 1L; readableN += 1L
                case _ => ()
    }

  object Accumulator:
    def empty: Accumulator = new Accumulator

  private val DetailCap = 400
  private val LabelCap = 120

  private def clipped(value: String, cap: Int): String =
    val text = Option(value).getOrElse("").trim
    if text.length <= cap then text else text.take(cap) + "…"

  /** 单行投影：None = 空行（零计数）；认不出 = Noise/Other（不误分类）。 */
  def classify(line: String): Option[Event] =
    val trimmed = if line == null then "" else line.trim
    if trimmed.isEmpty then None
    else if !trimmed.startsWith("{") then Some(Event(Kind.Noise, "noise", clipped(trimmed, DetailCap)))
    else
      parse(trimmed).toOption.flatMap(_.asObject) match
        case None => Some(Event(Kind.Noise, "noise", clipped(trimmed, DetailCap)))
        case Some(obj) =>
          val j = Json.fromJsonObject(obj)
          val kind = j.hcursor.downField("type").as[String].toOption.getOrElse("")
          val subtype = j.hcursor.downField("subtype").as[String].toOption.getOrElse("")
          (kind, subtype) match
            case ("system", "permission_denied") =>
              val message = str(j, "message").orElse(str(j, "decision_reason")).getOrElse("")
              Some(
                Event(
                  Kind.PermissionDenied,
                  clipped(str(j, "tool_name").getOrElse("tool"), LabelCap),
                  clipped(message, DetailCap)
                )
              )
            case ("system", "") => Some(Event(Kind.Other, "system", ""))
            case ("system", other) => Some(Event(Kind.Other, clipped(other, LabelCap), ""))
            case ("assistant", _) =>
              val message = j.hcursor.downField("message").focus.getOrElse(Json.Null)
              val content = message.hcursor.downField("content").as[List[Json]].getOrElse(Nil)
              val texts = content.flatMap(b => str(b, "text")).filter(_.trim.nonEmpty)
              val tools = content.flatMap(b => if str(b, "type").contains("tool_use") then str(b, "name") else None)
              if texts.nonEmpty then
                // 一行同时带文本与工具调用时投影取文本优先（渲染一行）——
                // 工具调用另由 tool_use 专属行形态覆盖；计数按本行主类。
                Some(Event(Kind.AssistantText, "assistant", clipped(texts.mkString("\n"), DetailCap)))
              else if tools.nonEmpty then Some(Event(Kind.ToolCall, clipped(tools.head, LabelCap), ""))
              else Some(Event(Kind.Other, "assistant", ""))
            case ("user", _) =>
              // user 行的 tool_result 是工具输出原文（raw JSON 大块）——计事件行不渲染。
              Some(Event(Kind.Other, "tool-result", ""))
            case ("result", _) =>
              val text = str(j, "result").orElse(str(j, "response")).getOrElse("")
              Some(Event(Kind.Result, "result", clipped(text, DetailCap)))
            case ("item.completed", _) =>
              val item = j.hcursor.downField("item").focus.getOrElse(Json.Null)
              str(item, "type") match
                case Some("agent_message") =>
                  Some(Event(Kind.AssistantText, "assistant", clipped(str(item, "text").getOrElse(""), DetailCap)))
                case _ => Some(Event(Kind.Other, "item", ""))
            case ("item.started", _) =>
              val item = j.hcursor.downField("item").focus.getOrElse(Json.Null)
              str(item, "type") match
                case Some("command_execution") =>
                  val command = str(item, "command").getOrElse("")
                  Some(
                    Event(
                      Kind.ToolCall,
                      clipped(command.split("\\s+").headOption.getOrElse("command"), LabelCap),
                      clipped(command, DetailCap)
                    )
                  )
                case _ => Some(Event(Kind.Other, "item", ""))
            case ("turn.completed", _) => Some(Event(Kind.Result, "turn", ""))
            case ("turn.failed", _) =>
              Some(Event(Kind.Result, "turn-failed", clipped(str(j, "error").getOrElse(""), DetailCap)))
            case ("model.streaming", _) =>
              val payload = j.hcursor.downField("payload").focus.getOrElse(Json.Null)
              str(payload, "kind") match
                case Some("text_delta") =>
                  Some(Event(Kind.AssistantText, "assistant", clipped(str(payload, "delta").getOrElse(""), DetailCap)))
                case _ => Some(Event(Kind.Other, "streaming", ""))
            case ("session.created", _) => Some(Event(Kind.Other, "session", ""))
            case _ => Some(Event(Kind.Other, clipped(if kind.isEmpty then "unknown" else kind, LabelCap), ""))

  /** 切片明细（有界；保留**尾部**最新 `max` 条——输出条是尾窗形态）。 */
  def eventsOf(lines: List[String], max: Int = 100): List[Event] =
    val all = lines.flatMap(classify)
    if all.length <= max then all else all.takeRight(max)

  private def str(j: Json, field: String): Option[String] =
    j.hcursor.downField(field).as[String].toOption
end ExternalOutputProjection
