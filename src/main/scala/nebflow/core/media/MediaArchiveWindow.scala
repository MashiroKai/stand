package nebflow.core.media

import io.circe.Json
import nebflow.shared.{ChatMessageIdentity, JsonArrayStream}

/**
 * 只读归档窗口（方案 v3 §7.4 / P6）：从 compaction `*-before.json` 快照读取历史消息
 * 窗口（用于「定位到消息」第 3 路）。不改磁盘、不写库；行身份 `mid` 与前端
 * `messageIdentity.js` / `ChatMessageIdentity` 同源。
 */
object MediaArchiveWindow:

  final case class ArchiveRow(
    mid: String,
    ts: Long,
    role: String, // "user" | "ai"
    kind: String, // "" | "tool"
    toolName: String,
    text: String
  )

  private def normRole(rawRole: String): String =
    if rawRole == "user" then "user" else if rawRole == "assistant" then "ai" else ""

  def readArchiveRows(file: os.Path): List[ArchiveRow] =
    val out = List.newBuilder[ArchiveRow]
    JsonArrayStream.foreach(file) { m =>
      val c = m.hcursor
      val rawRole = c.downField("role").as[String].getOrElse("")
      val role = normRole(rawRole)
      if role.nonEmpty then
        val ts = c.downField("timestamp").as[Long].getOrElse(0L)
        val messageId = c.downField("messageId").as[String].getOrElse("")
        val content = c.downField("content").focus.getOrElse(Json.Null)
        val textParts = scala.collection.mutable.ListBuffer.empty[String]
        val toolNames = scala.collection.mutable.ListBuffer.empty[String]
        var onlyToolResult = false
        if content.isString then textParts += content.asString.getOrElse("")
        else if content.isArray then
          val blocks = content.asArray.map(_.toList).getOrElse(Nil)
          blocks.foreach { b =>
            val bt = b.hcursor.downField("type").as[String].getOrElse("")
            if bt == "text" then
              b.hcursor.downField("text").as[String].toOption.foreach(t => if t.nonEmpty then textParts += t)
            else if bt == "tool_use" then
              val n = b.hcursor.downField("name").as[String].getOrElse("")
              if n.nonEmpty then toolNames += n
            else if bt == "tool_result" then onlyToolResult = true
          }
        val text = textParts.result().mkString("\n")
        val isTool = text.isEmpty && (toolNames.nonEmpty || onlyToolResult)
        val toolName =
          if toolNames.nonEmpty then toolNames.result().mkString(",")
          else if onlyToolResult then "tool"
          else ""
        val midRole = if role == "user" then "user" else "assistant"
        val mid =
          if text.nonEmpty then ChatMessageIdentity.mid(math.max(0L, ts), midRole, text)
          else if messageId.nonEmpty then messageId
          else if isTool then s"tool:$ts:$toolName:0"
          else s"ts:$ts:$midRole:0"
        out += ArchiveRow(
          mid = mid,
          ts = ts,
          role = role,
          kind = if isTool then "tool" else "",
          toolName = toolName,
          text = text
        )
    }
    out.result()

  private val FileTimeFmt = java.time.format.DateTimeFormatter
    .ofPattern("yyyyMMdd-HHmmss")
    .withZone(java.time.ZoneId.systemDefault())

  /** 归档文件名时间戳（yyyyMMdd-HHmmss 前缀，-before.json 结尾）→ epoch ms。 */
  def snapshotTimeMs(fileName: String): Option[Long] =
    if fileName != null && fileName.length >= 15 then
      scala.util.Try {
        val p = fileName.substring(0, 15)
        val ldt = java.time.LocalDateTime.parse(p, FileTimeFmt)
        ldt.atZone(java.time.ZoneId.systemDefault()).toInstant.toEpochMilli
      }.toOption
    else None

  /** 目标身份解析：mid 形状 → (ts, role, tolerance)。 */
  def parseTarget(mid: String): Option[(Long, String, Long)] =
    if mid == null || mid.isEmpty then None
    else if mid.startsWith("tool:") then
      mid.split(":").drop(1).headOption.flatMap(_.toLongOption).map(ts => (ts, "", 0L))
    else if mid.startsWith("ts:") then
      val parts = mid.split(":")
      for
        ts <- parts.drop(1).headOption.flatMap(_.toLongOption)
        role = parts.drop(2).headOption.getOrElse("")
      yield (ts, role, 0L)
    else
      ChatMessageIdentity.split(mid).map { case (ts, role, _) =>
        (ts, if role == "user" then "user" else "ai", 2000L)
      }
