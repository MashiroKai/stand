package nebflow.core

import cats.effect.IO
import io.circe.derivation.{Configuration, ConfiguredCodec}
import io.circe.generic.semiauto.{deriveDecoder, deriveEncoder}
import io.circe.parser.parse as parseJson
import io.circe.syntax.*
import io.circe.{Codec, Decoder, Encoder}
import nebflow.core.project.BootDispatcherWake
import nebflow.shared.NebflowLogger

import java.time.format.DateTimeFormatter
import java.time.{Instant, ZoneId}
import java.util.concurrent.TimeUnit

/**
 * 重启通报与原因判定单点（restart-notice 批）：
 *   1. 采集上一实例最后活动时间（`instance-activity.json` + 磁盘证据兜底）；
 *   2. 消费优雅停机标记（`shutdown-marker.json` → 归档 `shutdown-marker.last.json`）与
 *      看门狗拉起通知（`watchdog-restart-notice.json` → 归档）；
 *   3. 读取系统本次启动时间（Windows/macOS/Linux），按优先级判定重启原因：
 *      优雅停机（升级/热重启/手动重启/手动停止） → 看门狗拉起 → 开机自启（OS 启动晚于上一实例最后活动） → 未知；
 *   4. 消费上一实例遗留的被杀后台任务快照（`bg-tasks-inflight.json`）。
 */
object RestartNotice:

  private val logger = NebflowLogger.forName("nebflow.core.RestartNotice")

  val ActivityFileName: String = "instance-activity.json"
  val ShutdownArchiveFileName: String = "shutdown-marker.last.json"
  val BgTasksInFlightFileName: String = "bg-tasks-inflight.json"
  val WatchdogStage1HistoryFileName: String = "wd-stage1-history"

  /** 系统至少已开机这么久才接受其开机时间戳（防「boot≈now」退化值误判 PostBoot）。 */
  private val MinOsUptimeMs: Long = 60_000L

  /** 崩溃/拉起证据与上一实例最后活动时刻之间的落盘/时钟宽裕窗。 */
  private val EvidenceSlackMs: Long = 5 * 60_000L

  /** 缺少上一实例活动基线时，崩溃证据的回看窗口（24h）。 */
  private val DefaultEvidenceWindowMs: Long = 24 * 3600_000L

  /** 单文件崩溃标记扫描的行数上限（有界只读，防启动期读巨型日志）。 */
  private val MaxLogScanLines: Int = 400_000

  /** 日志尾部回看字节数（崩溃标记通常落在上一实例日志末尾）。 */
  private val TailScanBytes: Int = 256 * 1024

  private val TimeFormatter: DateTimeFormatter =
    DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss z").withZone(ZoneId.systemDefault())

  def formatTs(epochMs: Long): String =
    if epochMs <= 0L then "未知"
    else TimeFormatter.format(Instant.ofEpochMilli(epochMs))

  final case class InstanceActivity(
    pid: Long,
    bootId: String,
    startedAtMs: Long,
    lastActiveAtMs: Long
  )

  object InstanceActivity:
    given Codec[InstanceActivity] = Codec.from(deriveDecoder, deriveEncoder)

  /**
   * 后台任务在途快照条目（`bg-tasks-inflight.json`）。B4 起补全重挂 / 面板恢复所需
   * 字段（deviceName/outputPath/origin/ownerMode/ownerName）——全部带缺省值 +
   * withDefaults 解码 ⇒ 旧快照（8 字段）照读，新快照旧代码亦忽略未知键。
   */
  final case class BgTaskSnapshotEntry(
    jobId: String,
    sessionId: String,
    rootSessionId: String,
    description: String,
    kind: String,
    startedAtMs: Long,
    persistent: Boolean,
    originLabel: String = "",
    deviceName: String = "",
    outputPath: String = "",
    origin: String = "nebula",
    ownerMode: String = "",
    ownerName: String = ""
  )

  object BgTaskSnapshotEntry:
    given Configuration = Configuration.default.withDefaults
    given Codec[BgTaskSnapshotEntry] = ConfiguredCodec.derived

  sealed trait RestartCause:
    def label: String
    def evidence: String

  object RestartCause:

    final case class Upgrade(detail: String) extends RestartCause:
      val label: String = "升级／热重启"
      val evidence: String = detail

    final case class ManualRestart(detail: String) extends RestartCause:
      val label: String = "手动重启"
      val evidence: String = detail

    final case class ManualStop(detail: String) extends RestartCause:
      val label: String = "手动停止后重启"
      val evidence: String = detail

    final case class Graceful(detail: String) extends RestartCause:
      val label: String = "优雅停机后重启"
      val evidence: String = detail

    final case class Watchdog(record: WatchdogRestartNotice.Record, actualNewPid: Long) extends RestartCause:
      val label: String = s"看门狗自动拉起（${record.stage}）"
      val evidence: String = WatchdogRestartNotice.formatSummaryLine(record, actualNewPid)

    final case class PostBoot(osBootTimeMs: Long, prevLastActiveAtMs: Long) extends RestartCause:
      val label: String = "非优雅停机后开机自启（疑似蓝屏／断电／整机重启）"

      val evidence: String =
        s"无优雅停机标记、无看门狗通知；系统开机时刻（${formatTs(osBootTimeMs)}）晚于上一实例最后活动时刻（${formatTs(prevLastActiveAtMs)}）"

    /** 看门狗通知文件缺失，但看门狗拉起记录（wd-stage1-history / 归档通知）落在上一实例活动之后。 */
    final case class WatchdogRelaunch(relaunchAtMs: Long, evidence: String) extends RestartCause:
      val label: String = "看门狗自动拉起（通知文件缺失，据看门狗拉起记录）"

    /** 无停机标记/看门狗通知，但日志里存在 JVM OOM/致命错误或崩溃产物（hs_err/堆转储）。 */
    final case class JvmCrashRelaunch(evidence: String) extends RestartCause:
      val label: String = "JVM 崩溃后拉起（非整机重启）"

    final case class Unknown(detail: String) extends RestartCause:
      val label: String = "未知（非优雅中断）"
      val evidence: String = detail
  end RestartCause

  /**
   * 通知文件缺失时的重启前进程侧旁证（只读扫描日志得到）：
   *   - `watchdogRelaunchAtMs`：`logs/guard/wd-stage1-history`（或归档通知）中的看门狗拉起时刻；
   *   - `jvmCrashDetail`：`daemon.out(.old)` 的 JVM 终止/OOM 行、`hs_err_pid*.log` 或 `java_pid*.hprof`。
   */
  final case class RelaunchEvidence(
    watchdogRelaunchAtMs: Option[Long] = None,
    jvmCrashDetail: Option[String] = None
  ):
    def isEmpty: Boolean = watchdogRelaunchAtMs.isEmpty && jvmCrashDetail.isEmpty

  object RelaunchEvidence:
    val empty: RelaunchEvidence = RelaunchEvidence()

  def activityPath(dataRoot: os.Path): os.Path = dataRoot / ActivityFileName
  def shutdownArchivePath(dataRoot: os.Path): os.Path = dataRoot / ShutdownArchiveFileName
  def bgTasksInFlightPath(dataRoot: os.Path): os.Path = dataRoot / BgTasksInFlightFileName

  /**
   * 写入优雅停机标记（供 CLI stop/restart、HotRestart、GracefulInterruptHook 共用）。
   * 若 10 秒内已有更具体的标记且 `overwriteIfRecent = false`，则保留既有标记。
   */
  def writeShutdownMarker(
    dataRoot: os.Path,
    bootId: String,
    cause: String,
    at: Long = System.currentTimeMillis(),
    overwriteIfRecent: Boolean = true,
    parked: List[String] = Nil,
    unparked: List[String] = Nil
  ): Unit =
    try
      val p = dataRoot / BootDispatcherWake.ShutdownMarkerFileName
      val skip =
        if overwriteIfRecent || !os.exists(p) then false
        else
          parseJson(os.read(p))
            .flatMap(_.as[BootDispatcherWake.ShutdownMarker])
            .toOption
            .exists(existing => (at - existing.at) < 10_000L && existing.cause.nonEmpty)
      if !skip then
        val m = BootDispatcherWake.ShutdownMarker(
          v = 1,
          kind = "graceful",
          at = at,
          bootId = bootId,
          cause = cause,
          parked = parked,
          unparked = unparked
        )
        os.makeDir.all(dataRoot)
        AtomicJson.writeSync(p, m.asJson.noSpaces)
    catch
      case e: Throwable =>
        logger.warn(s"writeShutdownMarker failed at $dataRoot: ${e.getMessage}")

  /**
   * 只读窥视停机标记（不归档/不移走）——B4 缺口③：后继 boot 的续跑腿需要先读上一实例
   * 写下的 parked/unparked 名单，早于重启通报腿 `consumeShutdownMarker` 的归档。
   */
  def peekShutdownMarker(dataRoot: os.Path): IO[Option[BootDispatcherWake.ShutdownMarker]] =
    IO.blocking {
      val p = dataRoot / BootDispatcherWake.ShutdownMarkerFileName
      if !os.exists(p) then None
      else
        try parseJson(os.read(p)).flatMap(_.as[BootDispatcherWake.ShutdownMarker]).toOption
        catch case _: Throwable => None
    }

  /** 读取并原子归档 `shutdown-marker.json`（排除本实例自己写的）。 */
  def consumeShutdownMarker(dataRoot: os.Path, currentBootId: String): IO[Option[BootDispatcherWake.ShutdownMarker]] =
    IO.blocking {
      val p = dataRoot / BootDispatcherWake.ShutdownMarkerFileName
      if !os.exists(p) then None
      else
        val parsed =
          try parseJson(os.read(p)).flatMap(_.as[BootDispatcherWake.ShutdownMarker]).toOption
          catch case _: Throwable => None
        val arch = shutdownArchivePath(dataRoot)
        try
          os.makeDir.all(arch / os.up)
          os.move.over(p, arch)
        catch
          case _: Throwable =>
            try os.remove(p)
            catch case _: Throwable => ()
        parsed.filter(_.bootId != currentBootId)
    }

  /** 读取并消费 `watchdog-restart-notice.json`（仅归档，不再单独向根会话发信）。 */
  def consumeWatchdogNotice(dataRoot: os.Path): IO[Option[WatchdogRestartNotice.Record]] =
    IO.blocking {
      val pending = WatchdogRestartNotice.noticeFile(dataRoot)
      if !os.exists(pending) then None
      else
        val raw =
          try os.read(pending)
          catch case _: Throwable => ""
        val parsed = WatchdogRestartNotice.parse(raw)
        val arch = WatchdogRestartNotice.archiveFile(dataRoot)
        try
          os.makeDir.all(arch / os.up)
          os.move.over(pending, arch)
        catch
          case _: Throwable =>
            try os.remove(pending)
            catch case _: Throwable => ()
        parsed match
          case Right(rec) => Some(rec)
          case Left(err) =>
            logger.warn(s"Ignoring malformed watchdog restart notice: $err")
            None
    }

  def readPreviousActivity(dataRoot: os.Path): IO[Option[InstanceActivity]] =
    IO.blocking {
      val p = activityPath(dataRoot)
      if !os.exists(p) then None
      else parseJson(os.read(p)).flatMap(_.as[InstanceActivity]).toOption
    }.handleErrorWith(e => logger.warn(s"readPreviousActivity failed: ${e.getMessage}").as(None))

  def writeInstanceActivity(dataRoot: os.Path, activity: InstanceActivity): IO[Unit] =
    IO.blocking {
      os.makeDir.all(dataRoot)
      AtomicJson.writeSync(activityPath(dataRoot), activity.asJson.noSpaces)
    }.handleErrorWith(e => logger.warn(s"writeInstanceActivity failed: ${e.getMessage}"))

  def writeBgTasksInFlight(dataRoot: os.Path, entries: List[BgTaskSnapshotEntry]): Unit =
    try
      val p = bgTasksInFlightPath(dataRoot)
      if entries.isEmpty then
        if os.exists(p) then os.remove(p)
      else
        os.makeDir.all(dataRoot)
        AtomicJson.writeSync(p, entries.asJson.noSpaces)
    catch
      case e: Throwable =>
        logger.warn(s"writeBgTasksInFlight failed: ${e.getMessage}")

  /**
   * 只读窥视上一实例遗留的后台任务快照（不删除文件；仅取 startedAtMs < currentStartedAtMs
   * 的条目）——B4：boot 处置腿（面板 interrupted-by-restart / 远端重挂 / 续跑终态告知）
   * 读它，而重启通报腿稍后仍经 [[consumeKilledBgTasks]] 消费同一份。
   */
  def peekBgTasksInFlight(dataRoot: os.Path, currentStartedAtMs: Long): IO[List[BgTaskSnapshotEntry]] =
    IO.blocking {
      val p = bgTasksInFlightPath(dataRoot)
      if !os.exists(p) then Nil
      else
        val parsed =
          try parseJson(os.read(p)).flatMap(_.as[List[BgTaskSnapshotEntry]]).getOrElse(Nil)
          catch case _: Throwable => Nil
        parsed.filter(_.startedAtMs < currentStartedAtMs)
    }

  /** 读取并清空上一实例遗留的未完成后台任务快照（仅取 startedAtMs < currentStartedAtMs 的条目）。 */
  def consumeKilledBgTasks(dataRoot: os.Path, currentStartedAtMs: Long): IO[List[BgTaskSnapshotEntry]] =
    IO.blocking {
      val p = bgTasksInFlightPath(dataRoot)
      if !os.exists(p) then Nil
      else
        val parsed =
          try parseJson(os.read(p)).flatMap(_.as[List[BgTaskSnapshotEntry]]).getOrElse(Nil)
          catch case _: Throwable => Nil
        try os.remove(p)
        catch case _: Throwable => ()
        parsed.filter(_.startedAtMs < currentStartedAtMs)
    }

  /** 系统开机时间戳健全性校验：必须早于 now 至少 60 秒（「boot≈now」退化值一律视为不可信）。 */
  def isPlausibleOsBootTimeMs(bootMs: Long, nowMs: Long): Boolean =
    bootMs > 0L && bootMs <= nowMs - MinOsUptimeMs

  /** 读取操作系统本次开机时间戳（epoch ms），支持 Windows / Linux / macOS，fail-soft 返回 None。 */
  def currentOsBootTimeMs: IO[Option[Long]] =
    IO.blocking {
      val nowMs = System.currentTimeMillis()
      val osName = System.getProperty("os.name", "").toLowerCase
      val raw =
        if osName.contains("win") then queryWindowsBootTimeMs()
        else if osName.contains("mac") || osName.contains("darwin") then queryMacBootTimeMs()
        else queryLinuxBootTimeMs()
      raw.filter(b => isPlausibleOsBootTimeMs(b, nowMs))
    }.handleError(_ => None)

  /**
   * Windows 开机时间：经 CIM/WMI `Win32_OperatingSystem.LastBootUpTime` 取可信值。
   * 旧实现用 `[Environment]::TickCount64`，Windows PowerShell 5.1（.NET Framework）无此属性
   * → `$null` → 表达式退化成当前时刻 → 必判 PostBoot（2026-12-16 误报根因）。
   */
  private def queryWindowsBootTimeMs(): Option[Long] =
    val pb = new ProcessBuilder(
      "powershell",
      "-NoProfile",
      "-Command",
      "$b = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime; [DateTimeOffset]::new($b).ToUnixTimeMilliseconds()"
    )
    pb.redirectErrorStream(true)
    val proc = pb.start()
    val finished = proc.waitFor(8, TimeUnit.SECONDS)
    if !finished then
      proc.destroyForcibly()
      None
    else if proc.exitValue() != 0 then None
    else
      val out = new String(proc.getInputStream.readAllBytes(), "UTF-8").trim
      out.linesIterator.toList.lastOption.flatMap(_.trim.toLongOption).filter(_ > 0L)

  private def queryLinuxBootTimeMs(): Option[Long] =
    val p = os.Path("/proc/stat")
    if !os.exists(p) then None
    else
      os.read
        .lines(p)
        .collectFirst {
          case line if line.startsWith("btime ") =>
            line.stripPrefix("btime ").trim.toLongOption.map(_ * 1000L)
        }
        .flatten

  private def queryMacBootTimeMs(): Option[Long] =
    val pb = new ProcessBuilder("sysctl", "-n", "kern.boottime")
    pb.redirectErrorStream(true)
    val proc = pb.start()
    val finished = proc.waitFor(2, TimeUnit.SECONDS)
    if !finished then
      proc.destroyForcibly()
      None
    else if proc.exitValue() != 0 then None
    else
      val out = new String(proc.getInputStream.readAllBytes(), "UTF-8")
      val rx = """sec\s*=\s*(\d+)""".r
      rx.findFirstMatchIn(out).flatMap(_.group(1).toLongOption).map(_ * 1000L)

  // ── 通知文件缺失时的旁证扫描（看门狗拉起记录 / JVM 崩溃日志）──────────────

  def watchdogStage1HistoryPath(dataRoot: os.Path): os.Path =
    dataRoot / "logs" / "guard" / WatchdogStage1HistoryFileName

  /**
   * 只读、有界地收集「无优雅停机标记、无看门狗通知」时的重启前进程侧旁证：
   *   1. `logs/guard/wd-stage1-history`（或归档看门狗通知）中存在落在
   *      [上一实例最后活动 - 宽裕窗, 本实例启动 + 宽裕窗] 内的看门狗拉起记录
   *      → 判「看门狗自动拉起」；
   *   2. 否则扫描 `daemon.out(.old)` 的 JVM 终止/OOM/致命错误行，以及
   *      `logs/jvm`、`logs` 窗口内的 `hs_err_pid*.log` / `java_pid*.hprof`
   *      → 判「JVM 崩溃后拉起」。
   * 两项都无 → [[RelaunchEvidence.empty]]（由 boot 基线兜底判定）。
   */
  def collectRelaunchEvidence(
    dataRoot: os.Path,
    prevLastActiveAtMs: Option[Long],
    currentStartedAtMs: Long
  ): IO[RelaunchEvidence] =
    IO.blocking {
      val lowerBoundMs = prevLastActiveAtMs
        .map(_ - EvidenceSlackMs)
        .getOrElse(currentStartedAtMs - DefaultEvidenceWindowMs)
      val upperBoundMs = currentStartedAtMs + EvidenceSlackMs
      val watchdogAt =
        latestWatchdogRelaunchMs(dataRoot).filter(ms => ms >= lowerBoundMs && ms <= upperBoundMs)
      val crashDetail =
        if watchdogAt.isDefined then None
        else detectJvmCrashDetail(dataRoot, lowerBoundMs, upperBoundMs)
      RelaunchEvidence(watchdogAt, crashDetail)
    }.handleError(_ => RelaunchEvidence.empty)

  private def latestWatchdogRelaunchMs(dataRoot: os.Path): Option[Long] =
    val fromHistory =
      val p = watchdogStage1HistoryPath(dataRoot)
      if !os.exists(p) then None
      else
        try
          os.read
            .lines(p)
            .flatMap(line => parseEpochMaybeMs(line.trim))
            .filter(_ > 0L)
            .maxOption
        catch case _: Throwable => None
    val fromArchive =
      val p = WatchdogRestartNotice.archiveFile(dataRoot)
      if !os.exists(p) then None
      else
        try
          WatchdogRestartNotice
            .parse(os.read(p))
            .toOption
            .flatMap(rec => parseOffsetDateTimeMs(rec.triggeredAt))
        catch case _: Throwable => None
    (fromHistory.toList ++ fromArchive.toList).maxOption

  private def parseEpochMaybeMs(raw: String): Option[Long] =
    raw.toLongOption
      .orElse(raw.toDoubleOption.map(_.toLong))
      .map(v => if v > 100_000_000_000L then v else v * 1000L)

  private def parseOffsetDateTimeMs(raw: String): Option[Long] =
    val t = raw.trim
    try Some(java.time.OffsetDateTime.parse(t).toInstant.toEpochMilli)
    catch
      case _: Throwable =>
        try Some(Instant.parse(t).toEpochMilli)
        catch case _: Throwable => None

  private val JvmCrashLinePrefixes: List[String] = List(
    "Terminating due to java.lang.OutOfMemoryError",
    "Dumping heap to ",
    "A fatal error has been detected by the Java Runtime"
  )

  private def jvmCrashMarker(line: String): Option[String] =
    val t = line.trim
    if JvmCrashLinePrefixes.exists(t.startsWith) then Some(t.take(200)) else None

  private def detectJvmCrashDetail(dataRoot: os.Path, lowerBoundMs: Long, upperBoundMs: Long): Option[String] =
    val logsDir = dataRoot / "logs"
    val logEvidence = List("daemon.out.old", "daemon.out").iterator
      .flatMap(name => scanLogForJvmCrash(logsDir / name).map(marker => s"$name: $marker"))
      .nextOption()
    if logEvidence.isDefined then logEvidence
    else
      // -XX:ErrorFile / HeapDumpPath 默认都落在 <dataRoot>/logs/jvm（JvmHeapPlan），
      // 不扫临时目录（可能数万条目，启动期代价不可控）。
      val dirs = List(logsDir / "jvm", logsDir)
      dirs.iterator
        .flatMap { dir =>
          if !os.isDir(dir) then Iterator.empty
          else
            val items =
              try os.list(dir)
              catch case _: Throwable => IndexedSeq.empty[os.Path]
            items.iterator.flatMap { p =>
              val name = p.last
              val isHsErr = name.startsWith("hs_err_pid") && name.endsWith(".log")
              val isDump = name.startsWith("java_pid") && name.endsWith(".hprof")
              if !(isHsErr || isDump) || !os.isFile(p) then None
              else
                val mtime =
                  try os.mtime(p)
                  catch case _: Throwable => 0L
                if mtime >= lowerBoundMs && mtime <= upperBoundMs then
                  Some(
                    if isDump then s"堆转储 $name（${formatTs(mtime)}）"
                    else s"崩溃日志 $name（${formatTs(mtime)}）"
                  )
                else None
            }
        }
        .nextOption()

  private def scanLogForJvmCrash(p: os.Path): Option[String] =
    if !os.exists(p) || !os.isFile(p) then None
    else
      val headHit =
        var reader: java.io.BufferedReader = null
        try
          reader = new java.io.BufferedReader(
            new java.io.InputStreamReader(new java.io.FileInputStream(p.toIO), java.nio.charset.StandardCharsets.UTF_8),
            64 * 1024
          )
          var line = reader.readLine()
          var n = 0
          var found: Option[String] = None
          while line != null && found.isEmpty && n < MaxLogScanLines do
            found = jvmCrashMarker(line)
            if found.isEmpty then
              line = reader.readLine()
              n += 1
          found
        catch case _: Throwable => None
        finally
          if reader != null then
            try reader.close()
            catch case _: Throwable => ()
      headHit.orElse(
        readTailLastBytes(p).flatMap(chunk => chunk.linesIterator.flatMap(jvmCrashMarker).nextOption())
      )

  private def readTailLastBytes(p: os.Path): Option[String] =
    val raf =
      try new java.io.RandomAccessFile(p.toIO, "r")
      catch case _: Throwable => null
    if raf == null then None
    else
      try
        val len = raf.length()
        val start = math.max(0L, len - TailScanBytes.toLong)
        raf.seek(start)
        val buf = new Array[Byte]((len - start).toInt)
        raf.readFully(buf)
        Some(new String(buf, java.nio.charset.StandardCharsets.UTF_8))
      catch case _: Throwable => None
      finally
        try raf.close()
        catch case _: Throwable => ()

  /**
   * 重启原因判定单点（纯函数，严格按优先级）：
   *   1. 优雅停机标记（或当前正处于热重启交接 `hotRestartActive`）→ 升级/热重启、手动重启、手动停止、优雅停机；
   *   2. 看门狗拉起通知文件 → 看门狗自动拉起；
   *   3. 无通知但看门狗拉起记录在窗 → 看门狗自动拉起（通知文件缺失）；
   *   4. 无通知但有 JVM 崩溃线索（OOM/致命错误/hs_err/堆转储）→ JVM 崩溃后拉起；
   *   5. 可信的系统开机时间晚于上一实例最后活动时间 → 开机自启（整机重启）；
   *   6. 否则 → 未知（非优雅中断）。
   * `osBootTimeMs` 经 [[isPlausibleOsBootTimeMs]] 健全性过滤：boot≈now 的退化值视为 None，不判 PostBoot。
   */
  def determineCause(
    shutdownMarker: Option[BootDispatcherWake.ShutdownMarker],
    watchdogRecord: Option[WatchdogRestartNotice.Record],
    osBootTimeMs: Option[Long],
    prevLastActiveAtMs: Option[Long],
    actualNewPid: Long,
    hotRestartActive: Boolean = false,
    relaunchEvidence: RelaunchEvidence = RelaunchEvidence.empty,
    nowMs: Long = System.currentTimeMillis()
  ): RestartCause =
    if hotRestartActive then
      val markerNote = shutdownMarker.map(m => s"；停机标记 cause=${m.cause} at=${formatTs(m.at)}").getOrElse("")
      RestartCause.Upgrade(s"依据：热重启交接上下文（SuccessorContext）到位$markerNote")
    else
      shutdownMarker match
        case Some(m) =>
          val lower = m.cause.toLowerCase
          val baseDetail = s"依据：优雅停机标记（cause=${m.cause}, at=${formatTs(m.at)}, boot=${m.bootId}）"
          if lower.contains("upgrade") || lower.contains("hot-restart") then RestartCause.Upgrade(baseDetail)
          else if lower.contains("restart") then RestartCause.ManualRestart(baseDetail)
          else if lower.contains("stop") || lower.contains("sigint") || lower.contains("sigterm") then
            RestartCause.ManualStop(baseDetail)
          else RestartCause.Graceful(baseDetail)
        case None =>
          watchdogRecord match
            case Some(rec) => RestartCause.Watchdog(rec, actualNewPid)
            case None =>
              relaunchEvidence.watchdogRelaunchAtMs match
                case Some(atMs) =>
                  RestartCause.WatchdogRelaunch(
                    atMs,
                    s"无优雅停机标记、无看门狗通知文件；看门狗拉起记录显示 ${formatTs(atMs)} 由看门狗拉起本实例（不判整机重启）"
                  )
                case None =>
                  relaunchEvidence.jvmCrashDetail match
                    case Some(detail) =>
                      RestartCause.JvmCrashRelaunch(
                        s"无优雅停机标记、无看门狗通知文件；检测到 JVM 崩溃线索：$detail（不判整机重启）"
                      )
                    case None =>
                      val bootSanity = osBootTimeMs.filter(b => isPlausibleOsBootTimeMs(b, nowMs))
                      (bootSanity, prevLastActiveAtMs) match
                        case (Some(bootMs), Some(lastMs)) if bootMs > lastMs =>
                          RestartCause.PostBoot(bootMs, lastMs)
                        case (Some(bootMs), Some(lastMs)) =>
                          RestartCause.Unknown(
                            s"无优雅停机标记、无看门狗通知；系统开机时刻（${formatTs(bootMs)}）不晚于上一实例最后活动（${formatTs(lastMs)}），可能为进程被强杀或 JVM 崩溃后拉起"
                          )
                        case _ =>
                          val badBootNote =
                            if osBootTimeMs.exists(b => !isPlausibleOsBootTimeMs(b, nowMs)) then
                              s"系统开机时间戳不可信（${osBootTimeMs.map(formatTs).getOrElse("未知")}，疑似退化值），"
                            else ""
                          RestartCause.Unknown(
                            s"无优雅停机标记、无看门狗通知，${badBootNote}且缺少系统开机时间或上一实例活动时间基线"
                          )

end RestartNotice
