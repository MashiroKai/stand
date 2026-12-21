package nebflow.core.tools

import cats.effect.IO
import io.circe.syntax.*
import nebflow.shared.ToolCall

import java.util.concurrent.ConcurrentHashMap

/**
 * WriteCardMerge —— 同一任务 / 同一文件 / 同一轮的受保护文件写入**合并成一张卡**
 * （作者 2026-12-19 裁定 D / 诊断 R3）。
 *
 * 语义（写死）：
 *   - 键 = `任务身份 | 规范化目标路径`；任务身份优先 `ToolContext.taskId`，无则
 *     `session:<sessionId>`（同一任务内）。
 *   - 批准后登记一张**任务内长期许可**（进程内内存态）：后续同一任务对同一文件的
 *     写入不再逐次出卡，直接 Allow + 一行 `[write-card-merge]` 审计行。
 *   - 不同文件 / 不同任务互不覆盖；Bash 命令形态（无可解析结构化路径）不进合并面，
 *     仍逐条出卡（命令不是「同一文件的多次写入」）。
 *   - 许可边界 = 本任务（会话）结束/进程重启；不落盘、不跨任务。
 */
object WriteCardMerge:

  private val grants = new ConcurrentHashMap[String, Long]()

  /** 目标路径规范化：相对路径按调用 cwd / 会话 cwd / 项目根解析后走统一 real-path 归一。 */
  def normalizeTarget(rawPath: String, call: ToolCall, ctx: ToolContext): String =
    val raw = Option(rawPath).map(_.trim).getOrElse("")
    if raw.isEmpty then ""
    else
      val slash = raw.replace('\\', '/')
      val isAbs = slash.startsWith("/") || slash.startsWith("~") ||
        (slash.length >= 2 && slash.charAt(1) == ':')
      val cwd = call
        .input("cwd")
        .flatMap(_.asString)
        .map(_.trim)
        .filter(_.nonEmpty)
        .orElse(ctx.sessionCwd.map(_.trim).filter(_.nonEmpty))
        .orElse(Option(ctx.projectRoot).map(_.trim).filter(_.nonEmpty))
      val abs =
        if isAbs then raw
        else
          cwd match
            case Some(dir) =>
              try java.nio.file.Paths.get(dir).resolve(raw).toString
              catch case _: Throwable => raw
            case None => raw
      AuthoritativeFiles.normalizeRealPath(abs)

  /** 合并键（结构化路径缺省 ⇒ None，不进合并面）。 */
  def keyOf(call: ToolCall, ctx: ToolContext): Option[String] =
    val raw = nebflow.core.PermissionCardDetail.targetPathOf(call)
    if raw.isEmpty then None
    else
      val target = normalizeTarget(raw, call, ctx)
      if target.isEmpty then None
      else
        val identity = ctx.taskId
          .map(_.trim)
          .filter(_.nonEmpty)
          .map(t => s"task:$t")
          .orElse(ctx.sessionId.map(_.trim).filter(_.nonEmpty).map(s => s"session:$s"))
        identity.map(id => s"$id|$target")

  /** 目标路径（审计用；无 ⇒ 空串）。 */
  def targetOf(key: String): String =
    val i = key.indexOf('|')
    if i >= 0 then key.substring(i + 1) else key

  /** 已在本任务批准过该文件？ */
  def approved(key: String): Boolean = key.nonEmpty && grants.containsKey(key)

  /** 登记批准（一次批准覆盖本任务内对该文件的后续写入）。 */
  def grant(key: String): Unit =
    if key.nonEmpty then grants.put(key, System.currentTimeMillis())

  def clear(): Unit = grants.clear()

end WriteCardMerge

/**
 * WriteGateShadow —— AGENTS.md 写入判定腿影子模式的**对照统计日志**（裁定 E）。
 *
 * 影子模式照常调判定腿并记录「若生效会放行 / 拦截」，但仍然出卡。为了让日后能
 * 对照「判定结果 vs 作者实际批准」，每次判定与每次卡片答复各落一行 JSONL 到
 * `<dataRoot>/events/write-gate-shadow.jsonl`，并配一行 `stand.audit` 可读审计行：
 *   - `phase=verdict`：key / session / task / target / tool / verdict / would；
 *   - `phase=outcome`：key / session / target / outcome（approved / denied / timeout）。
 * 两行用同一个 `key`（任务身份|目标|callId 指纹）连接；`summarize` 是纯聚合函数
 * （单测钉住口径），离线也可用脚本按同一 JSONL 复算。
 */
object WriteGateShadow:

  private val logger = nebflow.shared.NebflowLogger.forName("stand.audit")

  def keyFor(call: ToolCall, ctx: ToolContext): String =
    val target = WriteCardMerge.normalizeTarget(nebflow.core.PermissionCardDetail.targetPathOf(call), call, ctx)
    val identity = ctx.taskId
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(t => s"task:$t")
      .orElse(ctx.sessionId.map(_.trim).filter(_.nonEmpty).map(s => s"session:$s"))
      .getOrElse("session:?")
    val raw = s"$identity|$target|${call.id}"
    val digest = java.security.MessageDigest
      .getInstance("SHA-256")
      .digest(raw.getBytes("UTF-8"))
      .map(b => f"${b & 0xff}%02x")
      .mkString
      .take(16)
    s"wg-${digest}"

  private def appendRow(row: io.circe.Json): IO[Unit] =
    IO.blocking {
      val path = nebflow.shared.PathUtil.dataRoot / "events" / "write-gate-shadow.jsonl"
      os.makeDir.all(path / os.up)
      val line = row.noSpaces + "\n"
      val fis = java.nio.file.Files.newOutputStream(
        path.toNIO,
        java.nio.file.StandardOpenOption.CREATE,
        java.nio.file.StandardOpenOption.APPEND
      )
      try fis.write(line.getBytes(java.nio.charset.StandardCharsets.UTF_8))
      finally fis.close()
    }.handleErrorWith(_ => IO.unit)

  /** 记录一次影子判定（would = allow / block）。 */
  def recordVerdict(
    key: String,
    sessionId: String,
    taskKey: String,
    target: String,
    tool: String,
    verdict: String,
    wouldRelease: Boolean
  ): IO[Unit] =
    val would = if wouldRelease then "allow" else "block"
    val row = io.circe.Json.obj(
      "ts" -> io.circe.Json.fromLong(System.currentTimeMillis()),
      "phase" -> "verdict".asJson,
      "key" -> key.asJson,
      "sessionId" -> sessionId.asJson,
      "taskKey" -> taskKey.asJson,
      "target" -> target.asJson,
      "tool" -> tool.asJson,
      "verdict" -> verdict.asJson,
      "would" -> would.asJson,
      "mode" -> "shadow".asJson
    )
    appendRow(row) *>
      logger
        .info(
          s"[write-gate-judge:shadow] key=$key session=$sessionId target=$target tool=$tool " +
            s"verdict=$verdict would=$would (shadow only — card still raised)"
        )
        .handleErrorWith(_ => IO.unit)

  /** 记录卡片答复结果（与 verdict 行按 key 连接）。 */
  def recordOutcome(
    key: String,
    sessionId: String,
    target: String,
    outcome: String
  ): IO[Unit] =
    val row = io.circe.Json.obj(
      "ts" -> io.circe.Json.fromLong(System.currentTimeMillis()),
      "phase" -> "outcome".asJson,
      "key" -> key.asJson,
      "sessionId" -> sessionId.asJson,
      "target" -> target.asJson,
      "outcome" -> outcome.asJson
    )
    appendRow(row) *>
      logger
        .info(s"[write-gate-judge:shadow-outcome] key=$key session=$sessionId target=$target outcome=$outcome")
        .handleErrorWith(_ => IO.unit)

  /**
   * 纯聚合：verdict 行与 outcome 行按 key 连接，产出逐类计数与「若生效会放行 vs
   * 实际批准」对照。返回 JSON 便于落报告/测试断言。
   */
  def summarize(rows: List[io.circe.Json]): io.circe.Json =
    def str(j: io.circe.Json, k: String): String =
      j.hcursor.downField(k).as[String].toOption.getOrElse("")
    val verdicts = rows.filter(r => str(r, "phase") == "verdict")
    val outcomes = rows.filter(r => str(r, "phase") == "outcome")
    val outcomeByKey = outcomes.map(r => str(r, "key") -> str(r, "outcome")).toMap
    def countBy(pred: io.circe.Json => Boolean): Int = verdicts.count(pred)
    val allow = countBy(r => str(r, "would") == "allow")
    val block = countBy(r => str(r, "would") == "block")
    val paired = verdicts.flatMap { v =>
      outcomeByKey.get(str(v, "key")).map(o => (str(v, "would"), o))
    }
    val agree = paired.count {
      case ("allow", "approved") => true
      case ("block", "denied") => true
      case ("block", "timeout") => true
      case _ => false
    }
    val wouldReleaseButDenied = paired.count { case ("allow", "denied") => true; case _ => false }
    val wouldBlockButApproved = paired.count { case ("block", "approved") => true; case _ => false }
    io.circe.Json.obj(
      "verdicts" -> verdicts.size.asJson,
      "wouldAllow" -> allow.asJson,
      "wouldBlock" -> block.asJson,
      "outcomes" -> outcomes.size.asJson,
      "paired" -> paired.size.asJson,
      "agree" -> agree.asJson,
      "wouldReleaseButDenied" -> wouldReleaseButDenied.asJson,
      "wouldBlockButApproved" -> wouldBlockButApproved.asJson
    )

end WriteGateShadow
