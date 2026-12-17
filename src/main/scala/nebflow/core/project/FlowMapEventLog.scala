package nebflow.core.project

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.{NebflowLogger, PathUtil}

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * 项目事件审计日志（#5195 裁定①：现为**通用项目事件审计**，名称待后续改名——
 * 文件名与数据路径 `<workspace>/.nebflow/flow-map-events.jsonl` 本轮不改，
 * 保证历史审计行连续）。
 *
 * append-only JSONL，每行一事件：`{ts, type, project, nodeId, summary}`（可选
 * `chainId`——保留字段形态，旧行零迁移）。节点引擎与链族事件已随 #5195 退役；
 * 现存写点：
 *   - project-unmounted（ProjectUnmount）
 *   - project-remounted（ProjectRemount）
 *   - deferred-mount-completed（DeferredDeviceMounts）
 *   - host-wake（WakeSensor）
 *   - answer-retry / answer-retry-failed（AskAnswerLanding 失败出口）
 * 新事件类型 = 本清单加一词 + 写入点调用（append API 无 schema 变更）。
 */
object FlowMapEventLog:
  val FileName = "flow-map-events.jsonl"

  /**
   * 宿主睡眠/唤醒审计事件类型（hostresume 批 2026-09-22，设计卡 §4 #10，D-7 裁定
   * 「唤醒仅审计事件、不揽分发器」）。
   *
   * 写点 = `WakeSensor` 双钟断流纤维判出睡眠窗后（每在册项目一条；窗检测与
   * 台账 append 同点、同 fail-soft 纪律）。
   *
   * `nodeId` 字段承载**宿主实例标识**（= `BootDispatcherWake.instanceId`）。
   * 不写 `chainId`（宿主级事件不属任何链）。
   */
  val HostWakeType: String = "host-wake"

  /**
   * `host-wake` 结构化 summary（`k=v` 单空格分隔、值不含空白——[[noWs]] 纪律）。
   * `wallMs`/`nanoMs` = 该窗的双钟原始读数差（取证对账面：`frozenMs = wallMs - nanoMs`）。
   */
  def hostWakeSummary(
    bootId: String,
    sleepAtMs: Long,
    wakeAtMs: Long,
    frozenMs: Long,
    wallMs: Long,
    nanoMs: Long,
    slopMs: Long
  ): String =
    s"boot=${noWs(bootId)} sleepAt=$sleepAtMs wakeAt=$wakeAtMs frozenMs=$frozenMs" +
      s" wallMs=$wallMs nanoMs=$nanoMs slopMs=$slopMs"

  /** k=v 值归一（空白 → `_`；防 `k=v` 解析被注释或路径中的空白破坏）。 */
  def noWs(s: String): String = s.replaceAll("\\s+", "_")

  /**
   * 追加一条审计事件。workspace 为项目工作区绝对路径；IO.blocking 隔离磁盘写。
   * `chainId` 保留为可选顶层字段（默认 None = 不写该键，旧行零迁移）。
   */
  def append(
    workspace: String,
    project: String,
    nodeId: String,
    typ: String,
    summary: String,
    chainId: Option[String] = None
  ): IO[Unit] =
    IO.blocking {
      val ts = System.currentTimeMillis()
      val base = List(
        "ts" -> ts.asJson,
        "type" -> typ.asJson,
        "project" -> project.asJson,
        "nodeId" -> nodeId.asJson,
        "summary" -> summary.asJson
      )
      val fields = chainId.filter(_.trim.nonEmpty).map(id => base :+ ("chainId" -> id.asJson)).getOrElse(base)
      val line = Json.obj(fields*).noSpaces
      os.write.append(os.Path(workspace, PathUtil.dataRoot) / ".stand" / FileName, line + "\n", createFolders = true)
      // ── db 接线第一阶 C5/P5：事件流 db 影子写（D-12 对拍形）─────────────────
      shadowAppendEvent(project, nodeId, typ, ts, summary, chainId)
    }.void
  end append

  /**
   * db 事件流影子写（C5）。best-effort 铁律：影子面任何失败 ⇒ WARN，**旧 JSONL
   * 主档已落**，审计语义零损失。
   */
  private val shadowLog = NebflowLogger.forName("stand.project.event-log")
  private val sessionSeqs = new ConcurrentHashMap[String, AtomicLong]()

  private def shadowAppendEvent(
    project: String,
    nodeId: String,
    typ: String,
    ts: Long,
    summary: String,
    chainId: Option[String]
  ): Unit =
    import cats.effect.unsafe.implicits.global
    nebflow.db.DbHost.peek(PathUtil.dataRoot.toNIO).foreach { db =>
      try
        val payload = Json.obj(
          "summary" -> summary.asJson,
          "chainId" -> chainId.asJson,
          "subject" -> nodeId.asJson
        )
        val seqInSession = sessionSeqs
          .computeIfAbsent(project, _ => new AtomicLong(0))
          .incrementAndGet()
        val event = nebflow.pilogic.KernelEvent(
          eventType = typ,
          occurredAt = ts,
          sessionId = project,
          seqInSession = seqInSession,
          payload = payload
        )
        val dedupKey = s"$project:$nodeId:$typ:$ts"
        db.appendEvent(event.asJson, Some(dedupKey)).unsafeRunSync()
      catch
        case e: Throwable =>
          shadowLog.warnSync(s"db event shadow append failed (project=$project type=$typ): ${e.getMessage}")
    }
  end shadowAppendEvent
end FlowMapEventLog
