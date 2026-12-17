// scalafix:off DisableSyntax.return
package nebflow.core

import io.circe.syntax.*
import io.circe.{Json, parser}

import java.time.{Instant, OffsetDateTime}

import scala.collection.mutable.ListBuffer
import scala.util.matching.Regex

/**
 * `stand messages` 引擎（原生迁移自 `tools/stand-messages`）：
 * 只读检索 `<dataRoot>/sessions/_index.json` 与 `*.ui.json` 中的保留消息窗口。
 */
object MessagesEngine:

  final class MessagesError(message: String) extends RuntimeException(message)

  final case class QueryOpts(
    window: Option[String] = None,
    channel: Option[String] = None,
    sender: Option[String] = None,
    since: Option[Long] = None,
    until: Option[Long] = None,
    keyword: Option[String] = None,
    limit: Int = 100
  )

  final case class MessageRow(
    window: String,
    name: String,
    channels: List[String],
    sender: String,
    timestamp: Option[Long],
    text: String
  ):

    def asJson: Json = Json.obj(
      "window" -> window.asJson,
      "name" -> name.asJson,
      "channels" -> channels.asJson,
      "sender" -> sender.asJson,
      "timestamp" -> timestamp.asJson,
      "text" -> text.asJson
    )

  final case class QueryResult(
    rows: List[MessageRow],
    skippedWindows: Int
  )

  private val EpochMsRe: Regex = """^\d{1,15}$""".r
  private val IsoWithZoneRe: Regex = """.*(?:Z|[+-]\d{2}:\d{2})$""".r

  private val SensitiveRe: Regex =
    """(?i)(password|passwd|secret|api[_-]?key|access[_-]?token|bearer\s+[A-Za-z0-9._-]+|sk-[A-Za-z0-9]{16,})""".r

  def parseTime(raw: String, flagName: String): Long =
    val s = Option(raw).map(_.trim).getOrElse("")
    if s.isEmpty then throw MessagesError(s"invalid $flagName: empty")
    if EpochMsRe.matches(s) then s.toLongOption.getOrElse(throw MessagesError(s"invalid $flagName: $raw"))
    else if IsoWithZoneRe.matches(s) then
      try OffsetDateTime.parse(s).toInstant.toEpochMilli
      catch case _: Exception => throw MessagesError(s"invalid $flagName: $raw")
    else throw MessagesError(s"invalid $flagName (expected epoch ms or ISO-8601 with zone): $raw")

  private final case class IndexMeta(name: String, channels: List[String])

  def query(dataRoot: os.Path, opts: QueryOpts): QueryResult =
    if opts.limit <= 0 then throw MessagesError(s"--limit must be a positive integer, got ${opts.limit}")
    (opts.since, opts.until) match
      case (Some(s), Some(u)) if s > u =>
        throw MessagesError(s"--since ($s) must be <= --until ($u)")
      case _ => ()

    val sessionsDir = dataRoot / "sessions"
    if !os.isDir(sessionsDir) then return QueryResult(Nil, 0)

    val indexFile = sessionsDir / "_index.json"
    val indexMap: Map[String, IndexMeta] =
      if !os.exists(indexFile) then Map.empty
      else
        val parsed = parser
          .parse(os.read(indexFile))
          .left
          .map(e => throw MessagesError(s"invalid _index.json: ${e.message}"))
          .merge
        val arr = parsed.hcursor
          .downField("sessions")
          .as[List[Json]]
          .getOrElse(
            throw MessagesError("invalid _index.json: missing 'sessions' array")
          )
        arr.flatMap { item =>
          val c = item.hcursor
          c.downField("id").as[String].toOption.map { id =>
            val name = c.downField("name").as[String].getOrElse("")
            val bridgesObj = c.downField("meta").downField("bridges").focus.flatMap(_.asObject)
            val channels = bridgesObj.map(_.keys.toList.sorted).getOrElse(Nil)
            id -> IndexMeta(name, channels)
          }
        }.toMap

    val uiFiles = os.list(sessionsDir).filter(p => os.isFile(p) && p.last.endsWith(".ui.json")).toList
    var skipped = 0
    val collected = ListBuffer.empty[MessageRow]

    val winNeedle = opts.window.map(_.trim.toLowerCase).filter(_.nonEmpty)
    val chanNeedle = opts.channel.map(_.trim.toLowerCase).filter(_.nonEmpty)
    val senderNeedle = opts.sender.map(_.trim.toLowerCase).filter(_.nonEmpty)
    val kwNeedle = opts.keyword.map(_.trim.toLowerCase).filter(_.nonEmpty)
    val noTimeFilter = opts.since.isEmpty && opts.until.isEmpty

    final case class Eligible(file: os.Path, windowId: String, meta: IndexMeta, metaSensitive: Boolean)
    val eligible = uiFiles.flatMap { file =>
      val windowId = file.last.stripSuffix(".ui.json")
      val meta = indexMap.getOrElse(windowId, IndexMeta("", Nil))
      val windowMatches = winNeedle.forall { w =>
        windowId.toLowerCase.contains(w) || meta.name.toLowerCase.contains(w)
      }
      val channelMatches = chanNeedle.forall { ch =>
        meta.channels.exists(_.toLowerCase == ch)
      }
      if windowMatches && channelMatches then
        Some(Eligible(file, windowId, meta, SensitiveRe.findFirstIn(meta.name).isDefined))
      else None
    }

    /** 单文件扫描（隔离缓冲：坏档整文件计 skipped，不保留前缀行）。 */
    def scanFile(e: Eligible): (List[MessageRow], Boolean) =
      // 2026-12-16 OOM 批：大 .ui.json 逐元素流式解析，不再整份读 + 整棵 AST。
      // 2026-12-17 提速批：便宜过滤（角色/时间/发送者/关键词）先于敏感词正则，
      // 敏感词只对候选行跑；meta.name 敏感判定每文件一次。
      val fileRows = ListBuffer.empty[MessageRow]
      val ok =
        try
          nebflow.shared.JsonArrayStream.foreach(e.file) { rowJson =>
            val c = rowJson.hcursor
            val role = c.downField("role").as[String].getOrElse("")
            if role == "user" || role == "ai" || role == "agent" then
              val text = c.downField("text").as[String].getOrElse("")
              if text.nonEmpty && kwNeedle.forall(k => text.toLowerCase.contains(k)) then
                val ts = c
                  .downField("timestamp")
                  .as[Long]
                  .toOption
                  .orElse(c.downField("timestamp").as[Double].toOption.filter(_.isFinite).map(_.toLong))
                val timeOk = noTimeFilter || ts.exists(t => opts.since.forall(t >= _) && opts.until.forall(t <= _))
                if timeOk then
                  val sender = role match
                    case "user" => c.downField("sender").as[String].toOption.filter(_.nonEmpty).getOrElse("user")
                    case "ai" => c.downField("sender").as[String].toOption.filter(_.nonEmpty).getOrElse("assistant")
                    case "agent" =>
                      c.downField("agentId")
                        .as[String]
                        .toOption
                        .filter(_.nonEmpty)
                        .orElse(c.downField("sender").as[String].toOption.filter(_.nonEmpty))
                        .getOrElse("agent")
                    case _ => role
                  val senderOk = senderNeedle.forall(s => sender.toLowerCase.contains(s))
                  if senderOk then
                    val isSensitive =
                      e.metaSensitive ||
                        SensitiveRe.findFirstIn(sender).isDefined ||
                        SensitiveRe.findFirstIn(text).isDefined
                    if !isSensitive then
                      fileRows += MessageRow(e.windowId, e.meta.name, e.meta.channels, sender, ts, text)
            end if
          }
        catch case _: Exception => false
      if ok then (fileRows.toList, false) else (Nil, true)

    val results =
      if eligible.size <= 1 then eligible.map(e => scanFile(e))
      else
        // 多文件并行扫描（≤4 线程；结果按文件顺序归并以保持并列时间戳的稳定次序）。
        val nThreads = math.max(1, math.min(4, Runtime.getRuntime.availableProcessors()))
        val pool = java.util.concurrent.Executors.newFixedThreadPool(nThreads)
        try
          val futures = eligible.map { e =>
            val task = new java.util.concurrent.Callable[(List[MessageRow], Boolean)]:
              override def call(): (List[MessageRow], Boolean) = scanFile(e)
            pool.submit(task)
          }
          futures.map(_.get())
        finally
          pool.shutdown()
          pool.awaitTermination(60, java.util.concurrent.TimeUnit.SECONDS)
          ()
    results.foreach { case (rows, wasSkipped) =>
      if wasSkipped then skipped += 1 else collected ++= rows
    }

    val sorted = collected.toList
      .sortBy(r => r.timestamp.getOrElse(Long.MinValue))(Ordering[Long].reverse)
      .take(opts.limit)

    QueryResult(sorted, skipped)
  end query

  def renderJson(rows: List[MessageRow]): Json =
    Json.arr(rows.map(_.asJson)*)

  def renderText(rows: List[MessageRow]): List[String] =
    if rows.isEmpty then List("(no matching messages)")
    else
      val header = "TIME (UTC) | WINDOW | CHANNELS (binding) | SENDER | TEXT"
      val lines = rows.map { r =>
        val tStr = r.timestamp.map(ts => Instant.ofEpochMilli(ts).toString).getOrElse("-")
        val wStr = if r.name.nonEmpty then s"${r.window} (${collapse(r.name)})" else r.window
        val cStr = if r.channels.isEmpty then "-" else r.channels.mkString(",")
        s"$tStr | $wStr | $cStr | ${collapse(r.sender)} | ${collapse(r.text)}"
      }
      header :: lines

  private def collapse(s: String): String =
    s.replaceAll("""[\r\n\t\x00-\x1f]+""", " ").replaceAll("""\s+""", " ").trim

end MessagesEngine
