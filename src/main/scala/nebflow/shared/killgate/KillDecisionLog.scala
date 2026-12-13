package nebflow.shared.killgate

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths, StandardOpenOption}
import scala.util.control.NonFatal

/**
 * **人的点击校准集**（kill-gate P6，design §13「校准集」）。
 *
 * 记什么：生死决定的那一刻人到底点了什么——
 *  - `approve`（人点「动手」）= 判官这次没白多疑，可作为**真阳性**样本；
 *  - `release`（人点「放行/继续等」）= 「判官说该杀，人说不该杀」= **误报样本**，是以后调提示词与
 *    阈值最值钱的一类。
 *
 * 落哪：JSONL，一行一条。缺省 `~/.stand/logs/killgate/decisions.jsonl`（产线上 `~/.stand` 是
 * 指向 `D:\stand-data` 的 junction，故等价于 design 写的 `D:\stand-data\logs\killgate\decisions.jsonl`）；
 * 可用 `nebflow.killgate.decisionsFile` 覆盖（测试/回放用）。父目录自动建。
 *
 * 为什么**失败即吞**：校准集是「以后调参用」的旁路资产，绝不能因为磁盘写失败把一个生死决定搞挂
 * （门禁的失败面已经够多，这里只许静默降级）。
 */
object KillDecisionLog:

  private val PropKey = "nebflow.killgate.decisionsFile"
  private val EnvKey = "NEBFLOW_KILLGATE_DECISIONS_FILE"

  /** 校准集文件路径（每次读：热更改开关即刻生效；测试可指向临时文件）。 */
  def file: Path =
    sys.props
      .get(PropKey)
      .orElse(sys.env.get(EnvKey))
      .map(_.trim)
      .filter(_.nonEmpty)
      .map(Paths.get(_))
      .getOrElse {
        val home = sys.props.getOrElse("user.home", ".")
        Paths.get(home, ".stand", "logs", "killgate", "decisions.jsonl")
      }

  private def escape(v: String): String =
    val b = new StringBuilder
    v.foreach {
      case '"'          => b.append("\\\"")
      case '\\'         => b.append("\\\\")
      case '\n'         => b.append("\\n")
      case '\r'         => b.append("\\r")
      case '\t'         => b.append("\\t")
      case c if c < ' ' => b.append(f"\\u${c.toInt}%04x")
      case c            => b.append(c)
    }
    b.toString

  /** 一行 JSON（键序固定，便于人读与 diff）。 */
  private[killgate] def line(decision: String, fields: (String, String)*): String =
    val entries =
      List("ts" -> java.time.Instant.now().toString, "decision" -> decision) ++
        fields.filter((_, v) => v != null)
    entries.map((k, v) => s""""${escape(k)}":"${escape(v)}"""").mkString("{", ",", "}")

  /**
   * 追加一条校准样本（**fail-soft**：任何 IO 异常都吞掉，绝不把门禁链路搞挂）。
   *
   * @param decision `approve` / `release`（人点了什么）
   * @param fields   判官原话、卡号、谁点的、动作、会话形态等取证字段
   */
  def record(decision: String, fields: (String, String)*): Unit =
    try
      val path = file
      Option(path.getParent).foreach(p => Files.createDirectories(p))
      Files.write(
        path,
        (line(decision, fields*) + "\n").getBytes(StandardCharsets.UTF_8),
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
      ()
    catch case NonFatal(_) => ()

  /** 读回全部样本（回放/标定用；文件不存在 ⇒ 空）。 */
  def readAll(): List[String] =
    try
      val path = file
      if !Files.exists(path) then Nil
      else new String(Files.readAllBytes(path), StandardCharsets.UTF_8).linesIterator.toList.filter(_.nonEmpty)
    catch case NonFatal(_) => Nil
