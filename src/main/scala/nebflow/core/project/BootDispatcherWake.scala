package nebflow.core.project

import cats.effect.IO
import io.circe.Codec
import io.circe.derivation.{Configuration, ConfiguredCodec}
import io.circe.parser.parse as jsonParse
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.shared.{NebflowLogger, PathUtil}

/**
 * BootDispatcherWake —— 宿主启动「自动重入」腿（方案件选项 A 档 A1「控制面唤醒腿」）。
 *
 * 设计正本（只读引用）：
 * session-resume-defect-plan 设计件（内部留档）
 *   - §1.4(d)：缺陷正体 = 宿主重启后**没有任何东西主动叫醒控制面**（分发器会话不是
 *     节点、不在任何恢复扫描面；boot 期唯一唤醒源被 `if actions == 0` 闸住）⇒ 停摆窗
 *     无上界（本次实测 89.34 s / 150.93 s，且由一封无关 Mail 偶然结束）。
 *   - §2 A1：新增**独立于 crash-recovery** 的 boot 扫描腿——判据非空则经**既有通道**
 *     `DispatchNotify.defaultTrigger` 发一条 `TriggerDispatcher`（文本 = B 档清单）。
 *     零新调度器、零节点写、挂载顺序不变。
 *   - §4 表 A1 判红：≤60 s 无 dispatcher spawn 且 flow-map 有非终态节点 = 红；唤醒后
 *     首条输入不含清单 = 红；零动作 boot 后 5 min 无 spawn = 红（本腿即其修复面）。
 *   - ★② ③ ④ 红线：**不自动重激活 blocked / 不自动清 `pendingSuccession` / 不重投任何边**
 *     ⇒ 本腿**零节点写**、零投递面改动（唤醒本身不产生副作用；决定权仍在分发器，
 *     动作仍是既有 `NodeEdit`）。
 *
 * == 触发面（硬判据：仅在「宿主实例启动」这一事件上触发）==
 * 唯一生产调用点 = `GatewayMain` boot 链（`... *> projectCrashSweep *> projectBootWake
 * *> projectTtlScanner *> ...`），**在 server listen 之前**、每进程恰一次；本对象无
 * 任何被会话层（AgentActor/spawn 路径）/工具层（tools/）/定时扫描（`TtlTick` 挂载腿）
 * 引用的入口（`grep -rn "BootDispatcherWake.wakeAll" src/main` 恰一行）。
 * 「重启」与「普通会话启动」的区分信号 = **boot 实例 id**（[[instanceId]]，JVM
 * startTime+pid，每进程现铸）+ **调用点唯一在 boot 链**：普通会话启动没有一个参数/
 * 通道能落到本腿（对比：`settleRunnableSweep` / `sweepDestroyWindows` 等扫描腿挂在
 * `ProjectActor.TtlTick` 上——本腿刻意**不**挂任何 tick）。
 *
 * == 幂等与防重（硬判据：同一目标会话不得被重入两次）==
 * - **幂等键** = `"<bootId>|<project>"`（一次 boot 对一个项目至多一次唤醒）。
 * - **落盘标记** = `<workspace>/.nebflow/boot-wake.json`（append-only 滚动，保留最近
 *   [[MarkerKeepEntries]] 条）——记录每次唤醒的 `bootId / at / result / reason /
 *   blocking / 清单条目`；`blocking=true` 的条目使**同一 bootId 的第二次调用静默跳过**
 *   （跨调用路径/跨再入的权威去重面；进程内 Ref 只是快路径）。
 * - **重启风暴/连续重启（含看门狗拉起）**：每次 boot 都是新 bootId ⇒ **每 boot 恰一条**
 *   （线性，非累积、非循环）；重入循环在结构上不可能——本腿不是任何事件的监听者，
 *   也没有任何定时器，且唤醒产生的分发器动作不回调本腿。
 * - 判红：同一 boot 内同一项目 ≥2 次唤醒；或反复调用使唤醒数增长；或非 boot 链路径
 *   产生唤醒（spec 逐一钉死）。
 *
 * == 重入内容来源（硬判据：落盘事实，禁靠内存态）==
 * 清单由 [[BootWakeInventory.fromDisk]] 直读 `<workspace>/.nebflow/flow-map.json` +
 * `tasks/<id>.md` + `results/<id>.md` + transcript 存在性重建（**不经** store 内存 Ref、
 * 不经任何进程内表）⇒「内存态不可用（或陈旧）仍可重建」（spec 反向对照：磁盘与内存
 * 不一致时以磁盘为准）。
 *
 * == 失败降级（硬判据：显式记录 + 跳过，禁静默成功、禁重试成风暴）==
 * 逐条落 `ResultSkipped`/`ResultFailed` + 原因码 + 事件 + 日志，**不抛不吞**：
 *   1. `project-not-mounted`：项目在册但未挂载（mount fail-soft / 挂载失败）⇒ 跳过；
 *   2. 目标会话已终态（`sessionState=transcript-missing`，如 `n-639de2ee` 的
 *      `node-2da810ec` 形态）⇒ 清单内显式标 `resumable=false` + `terminalTargets` 计数，
 *      **不续跑**（★① 红线）；
 *   3. 上游失败/缺轨（`upstreamGap=true`）⇒ 显式标 `改接|承接|放弃` + 计数，
 *      **禁自动启动**（★④ 红线）。
 * 触发链失败（无 actorRef / 通道异常）= `ResultFailed(notify-failed)`：**一次尝试、
 * 零重试**（无定时器、无循环）⇒ 重试风暴在结构上不可达；上限判据 = 单 boot 每项目
 * 至多 1 次、单 boot 项目数上限 [[MaxProjectsPerBoot]]（超出记 `cap-exceeded`）。
 *
 * == 可观测 + 可关 ==
 * - 日志（`stand.log`）：`[boot-wake] project '<p>' auto-reentry: result=… reason=…
 *   nodes=… b1=… b2=… b3=… b4=… items=… at=…`（谁 / 何时 / 结果）＋ boot 汇总行
 *   （含零命中可读）。
 * - 事件流（`<workspace>/.nebflow/flow-map-events.jsonl`，type=`dispatcher-wake`）：
 *   与日志同源的 `k=v` 结构化摘要（`boot=` / `at=` / `result=` / `reason=` / 各档计数）。
 * - 面板：唤醒产生的**真实分发器会话**照既有链路出现在 subagent 面板（spawn 日志带
 *   session id），其首条输入即清单正文（蓝气泡 source 标注沿用既有 `dispatch` 定名）。
 * - 开关：`Defaults.BootDispatcherWakeEnabled`（system prop `nebflow.boot.dispatcherWake`，
 *   默认 **true**——方案 §2 A ⑤ 建议名 + 默认值，且与作者 09-13 裁定「重启后唤醒源 =
 *   直接上 A（自动重入）」同向）。**关掉 = 现状**：`GatewayMain` 不挂本腿，`wakeAll`
 *   自身也不写事件/标记、不触发（零残留、零半恢复态；回滚 = 置 false + 重启宿主）。
 */
object BootDispatcherWake:
  private val logger = NebflowLogger.forName("stand.project.boot-wake")

  /** 落盘标记 + 清单快照文件名（`<workspace>/.nebflow/boot-wake.json`）。 */
  val MarkerFileName: String = "boot-wake.json"

  /**
   * 单 boot 项目数上限（结构上限，非配置项）：超出记 `cap-exceeded` 跳过——防「项目数
   * 异常膨胀导致一次 boot 唤醒风暴」。
   */
  val MaxProjectsPerBoot: Int = 64

  /** 标记文件保留的历史条目数（滚动；只留审计窗，不做归档）。 */
  val MarkerKeepEntries: Int = 8

  /**
   * 本 JVM 启动实例 id（**幂等键前缀**）：进程内稳定、跨 boot 必然不同。
   * 与 `GatewayMain` 的 PID 写入同源（`ProcessHandle`），补 JVM startTime 使
   * 「同 pid 复用」窗口下仍区分（pid 回绕/容器化场景）。
   */
  lazy val instanceId: String =
    val rt = java.lang.management.ManagementFactory.getRuntimeMXBean
    s"${rt.getStartTime}-${ProcessHandle.current.pid}"

  // ── 结果与原因码（日志 / 事件 / 标记三面同码）──────────────────────────
  val ResultWoken: String = "woken"
  val ResultSkipped: String = "skipped"
  val ResultFailed: String = "failed"

  val ReasonDuplicate: String = "duplicate-boot"
  val ReasonNoReentry: String = "no-reentry-required"
  val ReasonNotMounted: String = "project-not-mounted"
  val ReasonCapExceeded: String = "cap-exceeded"
  val ReasonNotifyFailed: String = "notify-failed"
  val ReasonInternalError: String = "internal-error"

  /**
   * 排除表命中（exclusivity 批 2026-10-15，双活根治一）：项目名 ∈
   * `Defaults.SweepExcludeProjects` ⇒ 本 boot 对该项目零唤醒零清单构建。**零磁盘
   * 接触**——标记/事件都不写（`boot-wake.json` 与 `flow-map-events.jsonl` 都在项目
   * workspace 的 `.nebflow` 下，写之即跨引擎触碰独占项目的运行态，正是本批要关的口）；
   * 可观测 = 本原因码一行 info 日志 + boot 汇总行的 `<p>=skipped(excluded-by-config)`
   * 条目（`record` 之外的最小留痕面）。
   */
  val ReasonExcludedByConfig: String = "excluded-by-config"

  // ── 落盘标记（幂等锚 + 清单审计面）─────────────────────────────────────

  final case class MarkerItem(
    node: String,
    name: String,
    status: String,
    buckets: List[String],
    reason: String,
    session: String,
    sessionState: String,
    resumable: Boolean,
    task: String,
    result: String,
    recommend: String
  )

  object MarkerItem:
    given Configuration = Configuration.default.withDefaults
    given Codec[MarkerItem] = ConfiguredCodec.derived

  end MarkerItem

  final case class MarkerEntry(
    bootId: String,
    project: String,
    at: Long,
    result: String,
    reason: String,
    /**
     * true = 本条目对同一 bootId 的后续调用构成幂等跳过（终态结果）；
     * false = 仅审计留痕（如 `no-reentry-required`——同 boot 内状态可能再变）。
     */
    blocking: Boolean,
    nodes: Int,
    items: List[MarkerItem],
    /**
     * 条目类别（hostresume 批 2026-09-22，设计卡 §4 #6，C1 台账扩展）：`boot`（默认，
     * 既有形态逐字兼容）= boot 唤醒腿；`sleep`/`wake` = 宿主睡眠窗（WakeSensor 写点）；
     * `graceful`/`unclean` = 上次停机成因标注（crash-sweep 腿写点，D-5 仅台账/措辞）。
     * 默认值 + withDefaults ⇒ 旧 JSON 可读、新 JSON 老代码可读（双向兼容）。
     */
    kind: String = KindBoot,
    /** 宿主睡眠窗载荷（仅 kind=sleep/wake 有义；恒 blocking=false 条目）。 */
    sleepAt: Option[Long] = None,
    wakeAt: Option[Long] = None
  )

  object MarkerEntry:
    given Configuration = Configuration.default.withDefaults
    given Codec[MarkerEntry] = ConfiguredCodec.derived

  final case class MarkerFile(
    v: Int = 2,
    project: String = "",
    lastBootId: String = "",
    entries: List[MarkerEntry] = Nil
  )

  object MarkerFile:
    given Configuration = Configuration.default.withDefaults
    given Codec[MarkerFile] = ConfiguredCodec.derived

  // ── 条目类别常量（hostresume 批 2026-09-22，卡 §4 #6；kind 字段值域）────────
  val KindBoot: String = "boot"
  val KindSleep: String = "sleep"
  val KindWake: String = "wake"
  val KindGraceful: String = "graceful"
  val KindUnclean: String = "unclean"

  /**
   * 项目 `.nebflow` 目录（与 `FlowMapStore.open` / `ProjectMemory.path` 同规解析）。
   * 跨设备批（2026-10-25）：引擎本机存储座位——本机项目 = workspace；设备项目 =
   * 本机 brain 根（设备路径不是本机盘路径，与挂载面存储锚同源）。
   */
  def nebflowDir(pd: ProjectDef): os.Path =
    os.Path(ProjectStore.brainWorkspace(pd), PathUtil.dataRoot) / ".stand"

  def markerPath(pd: ProjectDef): os.Path = nebflowDir(pd) / MarkerFileName

  private def readMarker(p: os.Path): IO[MarkerFile] =
    IO.blocking {
      if !os.exists(p) then MarkerFile()
      else
        jsonParse(os.read(p)).flatMap(_.as[MarkerFile]) match
          case Right(m) => m
          case Left(_) => MarkerFile()
    }.handleErrorWith(e => logger.warn(s"boot-wake marker read failed at $p: ${e.getMessage}").as(MarkerFile()))

  /**
   * 幂等判据：该 bootId 是否已有**终结型**条目（woken/failed/跳过型）。
   * 落盘面权威——即使进程内 Ref 因再入/重建而空，也不会二次唤醒。
   */
  private[project] def hasBlockingEntry(marker: os.Path, bootId: String, project: String): IO[Boolean] =
    readMarker(marker).map(_.entries.exists(e => e.bootId == bootId && e.project == project && e.blocking))

  private def appendMarker(p: os.Path, project: String, e: MarkerEntry): IO[Unit] =
    readMarker(p).flatMap { f =>
      // 键 = (bootId, project)：即使两个项目共享同一标记文件（路径解析退化）也不会
      // 互相顶掉对方的幂等条目。
      val kept =
        (f.entries.filterNot(x => x.bootId == e.bootId && x.project == e.project) :+ e)
          .takeRight(MarkerKeepEntries)
      AtomicJson
        .write(p, MarkerFile(project = project, lastBootId = e.bootId, entries = kept).asJson.noSpaces)
        .handleErrorWith(err =>
          // fail-soft：标记写失败不阻断唤醒（幂等的第二道防线退化为进程内 Ref），但必须留痕。
          logger.warn(s"[boot-wake] marker write failed at $p: ${err.getMessage}")
        )
    }

  /**
   * 电源/停机成因台账 append（hostresume 批 2026-09-22，卡 §4 #6/#8 写点，复用
   * `appendMarker` 的读-改-写 + AtomicJson + fail-soft 纪律，但**不做 (bootId, project)
   * 替换**：电源条目 append-only——替换语义若跨 kind，会让 kind=sleep/wake/unclean
   * 条目顶掉同 boot 的 blocking boot 条目、破坏 duplicate-boot 幂等（卡 §6 口径 3）。
   * 写点 = `WakeSensor`（kind=sleep/wake）与 `ProjectCrashRecovery.annotateShutdownCause`
   * （kind=graceful/unclean）；恒 `blocking=false`（调用面约定，本函数不强制）。
   */
  def appendPowerMarker(p: os.Path, project: String, e: MarkerEntry): IO[Unit] =
    readMarker(p).flatMap { f =>
      val kept = (f.entries :+ e).takeRight(MarkerKeepEntries)
      AtomicJson
        .write(p, MarkerFile(project = project, lastBootId = f.lastBootId, entries = kept).asJson.noSpaces)
        .handleErrorWith(err => logger.warn(s"[boot-wake] power marker write failed at $p: ${err.getMessage}"))
    }

  // ── 停机留痕（hostresume 批 2026-09-22，卡 §4 #7/#8，C2 双向 fail-soft）──────

  /**
   * 优雅停机标记（`GracefulInterruptHook` 起步时 fail-soft 写；下次 boot 读之区分
   * 「优雅停机」与「断电/kill-9/崩溃」——取证开放项①「信号来源无留痕」的闭环面）。
   */
  final case class ShutdownMarker(
    v: Int,
    kind: String,
    at: Long,
    bootId: String,
    cause: String,
    /**
     * graceful-restart-resume B4 缺口③：上一实例 park 窗口结束时的名单（跨进程载体 =
     * 既有停机标记文件，不新增盘上文件）。旧标记缺键 ⇒ withDefaults 解码为 Nil。
     */
    parked: List[String] = Nil,
    unparked: List[String] = Nil
  )

  object ShutdownMarker:
    given Configuration = Configuration.default.withDefaults
    given Codec[ShutdownMarker] = ConfiguredCodec.derived

  /**
   * 停机标记文件名（宿主级：`<dataRoot>/shutdown-marker.json`——关机钩子无项目上下文，
   * 成因是宿主级事实；boot 侧经 [[readShutdownMarker]] 读同一文件）。
   */
  val ShutdownMarkerFileName: String = "shutdown-marker.json"

  def shutdownMarkerPath: os.Path = PathUtil.dataRoot / ShutdownMarkerFileName

  /** 读停机标记（fail-soft：文件缺失 = None；损坏/读失败 = None + WARN——回到现状无标注）。 */
  def readShutdownMarker: IO[Option[ShutdownMarker]] =
    IO.blocking {
      val p = shutdownMarkerPath
      if !os.exists(p) then None
      else jsonParse(os.read(p)).flatMap(_.as[ShutdownMarker]).toOption
    }.handleErrorWith(e =>
      logger.warn(s"[boot-wake] shutdown marker read failed at $shutdownMarkerPath: ${e.getMessage}").as(None)
    )

  /**
   * boot 期停机成因（卡 §4 #8，D-5 仅措辞/台账）：marker 在 ⇒ `Some(kind)`（graceful）；
   * 不在但台账已有本 boot 的 unclean 条目（crash-sweep 腿在有 Running/Interrupted 残留
   * 时写）⇒ `Some("unclean")`；都无（fresh home / 干净 boot）⇒ None = 不追加任何字节
   * （dispatcher-wake summary 逐字不变）。
   */
  def bootShutdownCause(pd: ProjectDef, bootId: String = instanceId): IO[Option[String]] =
    readShutdownMarker.flatMap {
      case Some(m) => IO.pure(Some(m.kind))
      case None =>
        readMarker(markerPath(pd)).map { f =>
          if f.entries.exists(e => e.bootId == bootId && e.project == pd.name && e.kind == KindUnclean)
          then Some(KindUnclean)
          else None
        }
    }

end BootDispatcherWake
