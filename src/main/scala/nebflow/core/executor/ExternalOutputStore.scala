package nebflow.core.executor

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Encoder
import nebflow.core.tools.BgTaskOutputBuffer

import java.lang.Process

import scala.collection.immutable.Queue

/**
 * ExternalOutputStore —— 外部执行器进度缓冲 ＋ 活体注册表 ＋ mailbox
 * （external-executors 批 #1225，2026-10-06）。
 *
 * 分层（[[nebflow.core.tools.BgTaskOutputStore]] 同款三段式，REST 输出面仿制）：
 *   - 缓冲 = 直接复用 [[BgTaskOutputBuffer]]（尾窗 cap ~256KB，行粒度字节游标）；
 *   - 注册表 = cats-effect Ref 进程级表——id → 缓冲 ＋ 进程句柄 ＋ 状态 ＋
 *     CLI 会话 id ＋ mailbox 队列；**独立于进程生命周期**（终态留存，LRU cap
 *     最近条目，同 BgTaskOutputStore 口径）。
 *   - mailbox（增补任务书 3.5：live 外部实例的 `delegate:<id>` 来信**排队**）：
 *     外部 CLI 无法 mid-run 注入——运行中的来信入队，本 run 终态后由 runner
 *     以一条 resume 续聊消化（终态 resume 续聊，S15 同通道）。
 *
 * 读取接口：REST `GET /api/delegates/:id/output?offset=N`（PresenceRoutes，
 * 响应形态与 bg-tasks 输出面同构）。取消：`kill` = ProcessTree.killProcessTree。
 */
object ExternalOutputStore:

  /** 终态留存条数上限（同 BgTaskOutputStore.MaxRetained 口径）。 */
  val MaxRetained: Int = 20

  /** 分类摘要（输出可读批 2026-12-20 作者裁定③；REST 响应 `summary` 载荷）。 */
  final case class ExternalSummary(
    assistant: Long,
    tool: Long,
    denied: Long,
    result: Long,
    other: Long
  )

  object ExternalSummary:
    given Encoder[ExternalSummary] = Encoder.derived

  /** 单个可读事件的 wire 形（`events` 数组元素；kind ∈ text|tool|denied|result|other|noise）。 */
  final case class ExternalEventView(kind: String, label: String, detail: String)

  object ExternalEventView:
    given Encoder[ExternalEventView] = Encoder.derived

  /** 单任务输出的只读快照（REST 响应载荷；与 bg-tasks 输出面同构）。 */
  final case class ExternalOutput(
    taskId: String,
    status: String,
    totalBytes: Long,
    totalLines: Long,
    truncated: Boolean,
    output: String,
    nextOffset: Long,
    startedAtMs: Long,
    finishedAtMs: Option[Long],
    exitCode: Option[Int],
    errorHint: Option[String],
    cliSessionId: Option[String],
    mailboxDepth: Int,
    /** 可读行（助手文本/工具调用/权限拒绝/结果四类累计）。 */
    readableLines: Long = 0L,
    /** 事件行（协议 JSON 行累计）。 */
    eventLines: Long = 0L,
    /** 非 JSON 噪声行（不误分类，单独计数）。 */
    noiseLines: Long = 0L,
    summary: ExternalSummary = ExternalSummary(0, 0, 0, 0, 0),
    /** 本切片的可读事件明细（有界，尾部优先；前端累积渲染）。 */
    events: List[ExternalEventView] = Nil
  )

  private final case class Entry(
    buffer: BgTaskOutputBuffer,
    process: Option[Process],
    /** #5497：spawn 追踪器——取消时按指纹/子孙集合收尾（外置执行器可能起壳/子进程）。 */
    tracker: Option[nebflow.core.util.ProcessTree.TreeTracker] = None,
    status: String, // running | completed | partial | failed | blocked | cancelled
    startedAtMs: Long,
    finishedAtMs: Option[Long],
    exitCode: Option[Int],
    errorHint: Option[String],
    cliSessionId: Option[String],
    mailbox: Queue[String],
    seq: Long,
    runId: Option[String] = None,
    /** 行级投影累计器（append 顺带累加；新 run 重置——readableLines 计数源）。 */
    projection: ExternalOutputProjection.Accumulator = ExternalOutputProjection.Accumulator.empty
  )

  private val entries: Ref[IO, Map[String, Entry]] = Ref.unsafe(Map.empty)

  /** 任务开启时建条目（幂等；重复 open 保原缓冲防双读面）。 */
  def open(id: String): IO[Unit] =
    entries.update { m =>
      m.get(id) match
        case Some(_) => m
        case None =>
          m + (id -> Entry(
            buffer = new BgTaskOutputBuffer(nebflow.core.tools.BgTaskOutputStore.CapBytes),
            process = None,
            status = "running",
            startedAtMs = System.currentTimeMillis(),
            finishedAtMs = None,
            exitCode = None,
            errorHint = None,
            cliSessionId = None,
            mailbox = Queue.empty,
            seq = 0L
          ))
    }

  /**
   * 同 delegate 地址的新一轮（resume 续起前调）：仅当旧条目已终态才重置为
   * 新 running 条目（fresh 缓冲、清退出码）；**cliSessionId 与 mailbox 保留**
   * ——续聊锚点与 live 期间来信跨轮有效。running 条目拒绝重置（防撕双缓冲）。
   */
  def resetForNewRun(id: String): IO[Boolean] =
    entries.modify { m =>
      m.get(id) match
        case Some(e) if e.status != "running" =>
          val reset = e.copy(
            buffer = new BgTaskOutputBuffer(nebflow.core.tools.BgTaskOutputStore.CapBytes),
            process = None,
            tracker = None,
            status = "running",
            startedAtMs = System.currentTimeMillis(),
            finishedAtMs = None,
            exitCode = None,
            errorHint = None,
            // 新 run 新投影（readableLines 从零累计——上一轮计数不跨轮带入）。
            projection = ExternalOutputProjection.Accumulator.empty,
            seq = 0L
          )
          (m + (id -> reset), true)
        case _ => (m, false)
    }

  /** Associate a buffer with one execution before attaching its process. */
  def claimRun(id: String, runId: String): IO[Unit] =
    entries.update(m => m.updatedWith(id)(_.map(_.copy(runId = Some(runId)))))

  def appendForRun(id: String, runId: String, line: String): IO[Unit] =
    entries.get.flatMap { current =>
      current.get(id) match
        case Some(entry) if entry.runId.contains(runId) =>
          IO {
            entry.buffer.append(line)
            entry.projection.count(line) // 投影累计（输出可读批 ③）——单行 O(1)
          }
        case _ => IO.unit
    }

  /** Cleanup is restricted to the Process returned by this runner's launch. */
  private[executor] def stopOwnedProcess(process: Process): IO[Unit] = IO.blocking {
    require(process.pid() != ProcessHandle.current().pid(), "Cannot terminate the host process")
    if process.isAlive then
      process.destroy()
      if !process.waitFor(1, java.util.concurrent.TimeUnit.SECONDS) then
        process.destroyForcibly()
        if !process.waitFor(2, java.util.concurrent.TimeUnit.SECONDS) then
          throw new IllegalStateException("Owned external process did not exit")
  }

  def killRun(id: String, runId: String): IO[Boolean] =
    entries.get.flatMap(_.get(id) match
      case Some(entry) if entry.runId.contains(runId) && entry.status == "running" =>
        entry.process.fold(IO.pure(false))(p => stopOwnedProcess(p).as(true))
      case _ => IO.pure(false))

  def attachProcessForRun(id: String, runId: String, process: Process): IO[Unit] =
    val tracker = nebflow.core.util.ProcessTree.newTracker(process)
    entries
      .modify { current =>
        current.get(id) match
          case Some(entry) if entry.runId.contains(runId) && entry.status == "running" =>
            (current.updated(id, entry.copy(process = Some(process), tracker = Some(tracker))), true)
          case _ => (current, false)
      }
      .flatMap(attached => IO.raiseUnless(attached)(new IllegalStateException("Stale process attachment")))

  def finalizeRun(id: String, runId: String, status: String, exitCode: Option[Int], reason: Option[String]): IO[Unit] =
    entries.update { current =>
      current.get(id) match
        case Some(entry) if entry.runId.contains(runId) && entry.status == "running" =>
          val updated = current.updated(
            id,
            entry.copy(
              status = status,
              exitCode = exitCode,
              errorHint = reason.map(_.take(200)),
              finishedAtMs = Some(System.currentTimeMillis()),
              seq = 1L + current.values.map(_.seq).foldLeft(0L)(math.max)
            )
          )
          val terminal = updated.filter(_._2.status != "running")
          if terminal.size > MaxRetained then updated - terminal.minBy(_._2.seq)._1 else updated
        case _ => current
    }

  /** attach 进程句柄（cancel 杀进程树的靶点）。#5497：同点装配 tracker。 */
  def attachProcess(id: String, p: Process): IO[Unit] =
    val tracker = nebflow.core.util.ProcessTree.newTracker(p)
    entries.update(m => m.updatedWith(id)(_.map(e => e.copy(process = Some(p), tracker = Some(tracker)))))

  /** 流面取到 CLI 会话 id 时回写（续聊锚点；首个胜出，不覆盖）。 */
  def setCliSession(id: String, cliSessionId: String): IO[Unit] =
    if cliSessionId.nonEmpty then
      entries.update(m =>
        m.updatedWith(id)(_.map(e => e.copy(cliSessionId = e.cliSessionId.orElse(Some(cliSessionId)))))
      )
    else IO.unit

  def cliSessionIdOf(id: String): IO[Option[String]] =
    entries.get.map(_.get(id).flatMap(_.cliSessionId))

  /** 缓冲 append（读取线程逐行；运行/终态均可补写——终态错误面留痕）。 */
  def append(id: String, line: String): IO[Unit] =
    entries.update(m =>
      m.updatedWith(id)(_.map(e =>
        e.buffer.append(line); e
      ))
    )

  /** 读取切片（同 bg-tasks 输出面形态）。任务未知 → None（REST 404）。 */
  def read(id: String, offset: Long): IO[Option[ExternalOutput]] =
    entries.get.map { m =>
      m.get(id).map { e =>
        val snap = e.buffer.snapshot(offset)
        val events = ExternalOutputProjection.eventsOf(snap.output.linesIterator.toList)
        val acc = e.projection
        ExternalOutput(
          taskId = id,
          status = e.status,
          totalBytes = snap.totalBytes,
          totalLines = snap.totalLines,
          truncated = snap.truncated,
          output = snap.output,
          nextOffset = snap.totalBytes,
          startedAtMs = e.startedAtMs,
          finishedAtMs = e.finishedAtMs,
          exitCode = e.exitCode,
          errorHint = e.errorHint,
          cliSessionId = e.cliSessionId,
          mailboxDepth = e.mailbox.size,
          readableLines = acc.readable,
          eventLines = acc.event,
          noiseLines = acc.noise,
          summary = ExternalSummary(
            assistant = acc.assistant,
            tool = acc.tool,
            denied = acc.denied,
            result = acc.result,
            other = math.max(0L, acc.event - acc.assistant - acc.tool - acc.denied - acc.result - acc.noise)
          ),
          events =
            events.map(ev => ExternalEventView(kind = ev.kind.productPrefix, label = ev.label, detail = ev.detail))
        )
      }
    }

  /** 终态化（completed/failed/blocked/cancelled）。幂等——首个终态胜出。 */
  def finalizeTask(
    id: String,
    status: String,
    exitCode: Option[Int] = None,
    errorHint: Option[String] = None
  ): IO[Unit] =
    entries.update { m =>
      m.get(id) match
        case Some(e) if e.status == "running" =>
          val seq = 1L + m.values.map(_.seq).foldLeft(0L)(math.max)
          val updated = e.copy(
            status = status,
            finishedAtMs = Some(System.currentTimeMillis()),
            exitCode = exitCode,
            errorHint = errorHint.map(_.take(200)),
            seq = seq
          )
          val next0 = m + (id -> updated)
          val terminal = next0.collect { case (k, ent) if ent.status != "running" => k -> ent.seq }
          if terminal.size > MaxRetained then next0 - terminal.minBy(_._2)._1
          else next0
        case _ => m
    }

  /** live 判定（有条目且 running）。 */
  def isLive(id: String): IO[Boolean] =
    entries.get.map(_.get(id).exists(_.status == "running"))

  /** 全部 running 条目 id（读面批量活性判词用：一次快照，零逐行 resolve）。 */
  def liveIds: IO[Set[String]] =
    entries.get.map(_.collect { case (id, e) if e.status == "running" => id }.toSet)

  /** mailbox 入队（live 外部实例的来信排队；返回当前队深）。 */
  def enqueue(id: String, message: String): IO[Int] =
    entries.modify {
      case m if m.contains(id) =>
        val e = m(id)
        (m + (id -> e.copy(mailbox = e.mailbox :+ message)), e.mailbox.size + 1)
      case m => (m, 0)
    }

  def mailboxDepth(id: String): IO[Int] =
    entries.get.map(_.get(id).map(_.mailbox.size).getOrElse(0))

  /** 全量出队（run 终态后的 resume 续聊消费）。 */
  def drainMailbox(id: String): IO[Queue[String]] =
    entries.modify { m =>
      m.get(id) match
        case Some(e) if e.mailbox.nonEmpty => (m + (id -> e.copy(mailbox = Queue.empty)), e.mailbox)
        case _ => (m, Queue.empty[String])
    }

  /**
   * 取消：杀进程树（[[nebflow.core.util.ProcessTree]]）。返回是否存在**真实
   * 被杀的进程**（无条目 / 无进程句柄 / 已终态 → false——不假报成功，调用方
   * 回显式错误）。
   */
  def kill(id: String): IO[Boolean] =
    entries.get.flatMap { m =>
      m.get(id) match
        case Some(e) if e.status == "running" =>
          e.tracker match
            case Some(t) => nebflow.core.util.ProcessTree.killTracked(t).as(true)
            case None =>
              e.process match
                case Some(p) => nebflow.core.util.ProcessTree.killProcessTree(p).as(true)
                case None => IO.pure(false)
        case _ => IO.pure(false)
    }

  /** 进程句柄快照（终态 settle 后 reaper 兜底用）。 */
  def processOf(id: String): IO[Option[Process]] =
    entries.get.map(_.get(id).flatMap(_.process))

end ExternalOutputStore
