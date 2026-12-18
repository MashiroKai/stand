package nebflow.core.eventtask

import cats.effect.IO
import cats.syntax.all.*
import io.circe.parser.parse
import nebflow.core.tools.ShellSession
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

import scala.io.Source
import scala.util.control.NonFatal

/** 评估判定。Met = 条件为真（注入）；Unmet = 未满足；Failed = 探针自身运行失败（跳过触发且可见）。 */
sealed trait ConditionVerdict

object ConditionVerdict:
  case object Met extends ConditionVerdict
  case object Unmet extends ConditionVerdict
  final case class Failed(reason: String) extends ConditionVerdict

/** 插件事件检测命中：本次新信数量与最大编号（固定注入文本只使用这两个数）。 */
final case class PluginEventHit(newCount: Int, maxUid: Long)

/** 评估结果：判定 + 可选的新评估器状态（Some ⇒ 调用方持久化到 conditionState）+ 可选探针输出 / 退出码。 */
case class ConditionOutcome(
  verdict: ConditionVerdict,
  nextState: Option[String],
  output: Option[String] = None,
  exitCode: Option[Int] = None,
  pluginEventHit: Option[PluginEventHit] = None
)

trait TaskConditionEvaluator:

  /** 是否受理该条件串（前缀分发判据）。 */
  def handles(condition: String): Boolean

  /**
   * 评估条件。探针启动失败以 Failed 返回（失败不等于满足，也不伪装成未满足）；
   * 超时仍按 Unmet（静默顺延）；nextState 返回 None 时不得推进有状态哨兵的基线。
   */
  def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome]

end TaskConditionEvaluator

object TaskConditionEvaluator:

  /** 前缀评估器链（顺序即优先级；无命中 ⇒ ShellProbeEvaluator 兜底）。 */
  val prefixed: List[TaskConditionEvaluator] =
    List(GitTipChangeEvaluator, TaskTerminalEvaluator, PluginEventEvaluator)

  /** 兜底评估器：无前缀条件串 = 与 Bash 工具同源 shell 的探针。 */
  val fallback: TaskConditionEvaluator = ShellProbeEvaluator

  /** 条件串 → 评估器（纯函数，spec 可钉分发面）。 */
  def dispatch(condition: String): TaskConditionEvaluator =
    prefixed.find(_.handles(condition)).getOrElse(fallback)

end TaskConditionEvaluator

// ------------------------------------------------------------
// 插件事件探针（E5b）：分发面占位；真实检测经 PluginEventRuntime（需 Bot/任务上下文）
// ------------------------------------------------------------

object PluginEventEvaluator extends TaskConditionEvaluator:

  override def handles(condition: String): Boolean =
    condition.trim.startsWith(ConditionalProbeKind.PluginEventPrefix)

  override def evaluate(
    taskId: String,
    conditionState: Option[String],
    condition: String
  ): IO[ConditionOutcome] =
    IO.pure(
      ConditionOutcome(
        ConditionVerdict.Failed("plugin-event probe requires bot/task context — evaluated by EventTaskService"),
        None
      )
    )

end PluginEventEvaluator

// ------------------------------------------------------------
// 兜底：与 Bash 工具同源 shell 探针（退出码 0 = 条件为真；启动失败 = Failed）
// ------------------------------------------------------------

object ShellProbeEvaluator extends TaskConditionEvaluator:

  private val logger = NebflowLogger.forName("stand.eventtask.condition.shell")

  /** 硬超时（=未满足）：探针必须快；挂死的条件不能挂死调度循环。 */
  val ProbeTimeoutSecs: Long = 60

  /** 探针输出最大保留字符数（防超大 stdout 撑爆上下文）。 */
  val MaxOutputChars: Int = 1500

  override def handles(condition: String): Boolean = true // 兜底：恒受理

  override def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
    evaluateWithLaunch(ShellSession.shellLaunch, taskId, condition)

  private[eventtask] def evaluateWithLaunch(
    resolve: String => Either[String, ShellSession.ShellLaunch],
    taskId: String,
    condition: String
  ): IO[ConditionOutcome] =
    IO.blocking {
      resolve(condition) match
        case Left(reason) =>
          logger.errorSync(s"Condition probe failed — cannot resolve shell for $taskId: $reason")
          ConditionOutcome(ConditionVerdict.Failed(reason), None)
        case Right(launch) =>
          var p: Process = null
          try
            val pb = new ProcessBuilder((launch.executable :: launch.args)*)
            pb.redirectErrorStream(true)
            launch.env.foreach { case (k, v) => pb.environment().put(k, v) }
            if launch.feedStdin then pb.redirectInput(ProcessBuilder.Redirect.PIPE)
            p = pb.start()
            if launch.feedStdin then
              val os = p.getOutputStream
              try os.write(condition.getBytes(StandardCharsets.UTF_8))
              finally os.close()
            val outRef = new AtomicReference[String]("")
            val reader = new Thread(
              new Runnable:
                def run(): Unit =
                  try outRef.set(new String(p.getInputStream.readAllBytes(), StandardCharsets.UTF_8))
                  catch case _: java.io.IOException => ()
            )
            reader.setDaemon(true)
            reader.setName("eventtask-probe-reader")
            reader.start()
            val finished = p.waitFor(ProbeTimeoutSecs, TimeUnit.SECONDS)
            if !finished then
              p.destroyForcibly()
              logger.warnSync(
                s"Condition probe timed out (${ProbeTimeoutSecs}s) — treated as unmet for $taskId: ${condition.take(80)}"
              )
              ConditionOutcome(ConditionVerdict.Unmet, None)
            else
              try reader.join(2000L)
              catch
                case _: InterruptedException =>
                  Thread.currentThread().interrupt()
              val trimmed = outRef.get().trim
              val capped =
                if trimmed.isEmpty then None
                else if trimmed.length > MaxOutputChars then Some(trimmed.take(MaxOutputChars) + "\n...(truncated)")
                else Some(trimmed)
              val code = p.exitValue()
              if code == 0 then ConditionOutcome(ConditionVerdict.Met, None, capped, Some(code))
              else ConditionOutcome(ConditionVerdict.Unmet, None, capped, Some(code))
          catch
            case NonFatal(e) =>
              if p != null then p.destroyForcibly()
              val reason = Option(e.getMessage).filter(_.trim.nonEmpty).getOrElse(e.getClass.getSimpleName)
              logger.errorSync(s"Condition probe failed — skipped trigger for $taskId: $reason")
              ConditionOutcome(ConditionVerdict.Failed(reason), None)
    }

end ShellProbeEvaluator

// ------------------------------------------------------------
// git tip 变化哨兵（有状态）：「分支上有新东西才叫」
// ------------------------------------------------------------

object GitTipChangeEvaluator extends TaskConditionEvaluator:

  private val logger = NebflowLogger.forName("stand.eventtask.condition.git-tip")

  val Prefix = "git-tip:"

  /** rev-parse 超时：git 探针必须快（远端引用悬空/网络 fs 卡死不能拖垮调度）。 */
  val GitTimeoutSecs: Long = 30

  override def handles(condition: String): Boolean = condition.trim.startsWith(Prefix)

  override def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
    val spec = condition.trim.stripPrefix(Prefix)
    val (repo, branch) = spec.split("#", 2) match
      case Array(p) => (p.trim, "HEAD")
      case Array(p, b) => (p.trim, b.trim)
    currentTip(repo, branch).flatMap {
      case Right(tip) =>
        conditionState match
          case None =>
            // 建基线：首次见到只记录、不触发（哨兵只对武装后的变化负责）
            IO.pure(ConditionOutcome(ConditionVerdict.Unmet, Some(tip)))
          case Some(prev) if prev == tip =>
            IO.pure(ConditionOutcome(ConditionVerdict.Unmet, Some(prev)))
          case Some(prev) =>
            logger.info(s"git-tip sentinel fired for task $taskId: ${prev.take(12)} -> ${tip.take(12)}")
            IO.pure(
              ConditionOutcome(ConditionVerdict.Met, Some(tip), Some(s"$branch: ${prev.take(12)} -> ${tip.take(12)}"))
            )
      case Left(err) =>
        logger
          .warn(s"git-tip probe failed — treated as unmet: $err")
          .as(ConditionOutcome(ConditionVerdict.Unmet, None))
    }

  end evaluate

  private def currentTip(repo: String, branch: String): IO[Either[String, String]] = IO
    .blocking {
      val pb = new ProcessBuilder("git", "-C", repo, "rev-parse", branch)
      pb.redirectErrorStream(true)
      val p = pb.start()
      val out = Source.fromInputStream(p.getInputStream).mkString.trim
      val finished = p.waitFor(GitTimeoutSecs, java.util.concurrent.TimeUnit.SECONDS)
      if !finished then
        p.destroyForcibly()
        Left(s"git rev-parse timed out (${GitTimeoutSecs}s): $repo#$branch")
      else if p.exitValue() != 0 then Left(s"git rev-parse failed (${p.exitValue()}): ${out.take(160)}")
      else if out.isEmpty then Left(s"git rev-parse returned empty output: $repo#$branch")
      else Right(out)
    }
    .handleErrorWith(e => IO.pure(Left(s"git probe error: ${e.getMessage}")))

end GitTipChangeEvaluator

// ------------------------------------------------------------
// 流程图任务终态哨兵：「指定的 delegate/任务节点收尾了才叫」
// ------------------------------------------------------------

object TaskTerminalEvaluator extends TaskConditionEvaluator:

  private val logger = NebflowLogger.forName("stand.eventtask.condition.task-terminal")

  val Prefix = "task-terminal:"

  val TerminalStatuses: Set[String] = Set("completed", "failed", "cancelled", "blocked")

  override def handles(condition: String): Boolean = condition.trim.startsWith(Prefix)

  override def evaluate(taskId: String, conditionState: Option[String], condition: String): IO[ConditionOutcome] =
    condition.trim.stripPrefix(Prefix).split(":", 2).toList match
      case project :: nodeId :: Nil if project.trim.nonEmpty && nodeId.trim.nonEmpty =>
        nodeStatus(project.trim, nodeId.trim).flatMap {
          case Right(status) if TerminalStatuses.contains(status) =>
            logger.info(s"task-terminal sentinel fired for task $taskId: $project/$nodeId = $status")
            IO.pure(ConditionOutcome(ConditionVerdict.Met, None, Some(s"$project/$nodeId = $status")))
          case Right(_) =>
            IO.pure(ConditionOutcome(ConditionVerdict.Unmet, None))
          case Left(err) =>
            logger
              .warn(s"task-terminal probe failed — treated as unmet: $err")
              .as(ConditionOutcome(ConditionVerdict.Unmet, None))
        }
      case _ =>
        logger
          .warn(s"Malformed task-terminal condition \"${condition.take(80)}\" — treated as unmet")
          .as(ConditionOutcome(ConditionVerdict.Unmet, None))

  private def nodeStatus(project: String, nodeId: String): IO[Either[String, String]] = IO
    .blocking {
      val f = PathUtil.dataRoot / "projects" / project / ".stand" / "flow-map.json"
      if !os.exists(f) then Left(s"flow map not found: $f")
      else
        parse(os.read(f)) match
          case Left(err) => Left(s"flow map parse failed: ${err.getMessage}")
          case Right(json) =>
            val status = for
              nodesObj <- json.hcursor.downField("nodes").focus.flatMap(_.asObject)
              node <- nodesObj(nodeId)
              status <- node.hcursor.get[String]("status").toOption
            yield status
            status.toRight(s"node \"$nodeId\" not found in flow map of \"$project\"")
    }
    .handleErrorWith(e => IO.pure(Left(s"task-terminal probe error: ${e.getMessage}")))

end TaskTerminalEvaluator
