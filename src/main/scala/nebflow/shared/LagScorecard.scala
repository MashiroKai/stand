package nebflow.shared

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*

import java.util.concurrent.atomic.{AtomicBoolean, AtomicInteger, AtomicLong}
import java.util.concurrent.{ConcurrentHashMap, ConcurrentLinkedDeque, Executors, ScheduledExecutorService, TimeUnit}

/**
 * 卡顿防回归（2026-12-16 批）——「看得见」的唯一记分卡。
 *
 * 背景证据（生产 :6138，`C:\Users\admin\.stand\logs`）：
 *   - 2026-12-15 21:26–23:41：`portal uplink inbox full` 1356 行（4 个 requestId
 *     占绝大多数；21:29 样本 depth=64/64 持续、episode 1..N 连发）；
 *   - 2026-12-16 00:00–00:13：inbox full 76 行、`NebLink outbound request failed
 *     bucket=HttpConnectTimeoutException` 34 次；
 *   - 同期 `device .* offline` 116 次、relay closed/reconnect 85 次；
 *   - 大会话 d7c3cb54…：`.ui.json` 12.8 MB、1600 条上限；手机走 relay 翻页。
 *
 * 本对象只做**观测面**（零行为改变）：
 *   - 既有事件点（#4839 的 portal 上行背压、NeblinkClient 失败桶、relay 重连、
 *     presence 掉线、getHistory 处理器）向这里记一个无锁计数/样本；
 *   - 每 [[LagThresholds]] 项在近 5 分钟窗口越过阈值 ⇒ `reasons` 非空 ⇒
 *     健康面 `degraded=true`，并周期性输出一行固定前缀 WARN `lag-alert:`；
 *   - 另有一行固定前缀 INFO `lag-scorecard:` 摘要（每 [[LagScorecard.SweepIntervalSec]]
 *     秒，daemon 线程；与 AccessLog 同款 UserDefine 限频器 [[LogRateLimiter]]，
 *     告警每窗最多一行、被吞条数落在 `suppressed=N`）。
 *
 * 阈值依据（实测数字与出处见 [[LagThresholds]] 字段注释）全部**宽松**：
 * 正常静默态所有事件计数为 0，告警只在持续异常时出现，不做单次抖动噪声告警。
 */
final case class LagThresholds(
  /**
   * 近 5 分钟 `inboxFull` 受影响**帧数**上限（#5379 方案 1：每帧首次遇满记一次，
   * 不再是 25ms 退避拍计数——拍数由 `PortalRelayMetrics.uplinkBackpressure` 另记）。
   * 证据：21:26–23:41 共 1356 行 WARN / 135 分钟 ≈ 10 行/分钟；旧报警器每 2–4
   * 次 strike 才落一行（21:29 样本 episode ended after 3/4 strikes），即事件
   * 量级 ≈ 25+/分钟 ≈ 125/5min。取 20/5min（4 帧/分钟）为早警线（口径对齐为帧后
   * 沿用 20；2026-12-18 现场 1112 拍 ≈ 451 帧且 0 丢帧，见诊断报告
   * `device-inbox-full-20261218/SUMMARY.md`）。
   */
  inboxFullPer5Min: Int = 20,
  /**
   * 近 5 分钟 NebLink 出站建连超时（`HttpConnectTimeoutException` 桶）上限。
   * 证据：00:00–00:13 共 34 次 / 13 分钟 ≈ 13 次/5min。取 5/5min 为早警线。
   */
  outboundConnectTimeoutsPer5Min: Int = 5,
  /**
   * 近 5 分钟 relay 重连次数上限。
   * 证据：21:26–23:41 窗口 relay closed/reconnect 85 次 / 135 分钟 ≈ 3.1 次/5min。取 3/5min。
   */
  relayReconnectsPer5Min: Int = 3,
  /**
   * 近 5 分钟设备掉线（presence 在线→离线翻转）次数上限。
   * 证据：同期 `device .* offline` 116 次 / 135 分钟 ≈ 4.3 次/5min。取 5/5min。
   */
  deviceOfflinePer5Min: Int = 5,
  /**
   * 单个周期上行队列深度占容量比例上限（64 槽）。证据：21:29 日志持续
   * `depth=64/64`。取 0.9（≥58/64）为告警线（满队列即事故形态）。
   */
  uplinkQueueDepthRatio: Double = 0.9,
  /**
   * `getHistory` 一页服务端处理耗时（生成 + WS 送出）p95 上限（毫秒）。
   * 本机隔离实例正常 p95 为个位数~几十 ms；手机跨网可接受上限取 2000ms。
   */
  historyP95Ms: Long = 2000L,
  /**
   * `getHistory` 单页响应字节上限。服务端硬钳（`WsSessionChatHandlers`）：
   * 2026-12-16 P1-1 下调 DefaultHistoryMaxBytes = 512 KiB；#5848 上行拥塞根治批
   * （2026-12-22）再下调 **128 KiB**（NebLink 单发送位占位时长根治，诊断读数：
   * 修前单页 p95 247 KiB / max 404 KiB）。取 160 KiB（钳制 + 帧封装/指纹元数据
   * 余量）为回归线：超过说明响应钳制被绕过或失效。
   */
  historyMaxBytes: Long = 160L * 1024L
)

/**
 * 进程级记分卡（`LagScorecard.current`）与 spec 可新建的独立实例（假时钟，零 sleep）。
 * 所有写入路径均应为热路径友好的 O(1)：deque 追加/裁剪、原子计数、同步短临界区。
 */
final class LagScorecard(
  val thresholds: LagThresholds = LagThresholds(),
  val windowMs: Long = LagScorecard.DefaultWindowMs,
  nowMs: () => Long = () => System.currentTimeMillis(),
  maxHistorySamples: Int = 256
):

  /** 近窗口（默认 5 分钟）事件计数 + 累计计数。 */
  private final class TimedCounter:
    private val recent = new ConcurrentLinkedDeque[java.lang.Long]()
    private val total = new AtomicLong(0L)

    private def prune(now: Long): Unit =
      var head = recent.peekFirst()
      while head != null && now - head.longValue() > windowMs do
        recent.pollFirst()
        head = recent.peekFirst()

    def record(): Unit =
      val now = nowMs()
      total.incrementAndGet()
      recent.addLast(java.lang.Long.valueOf(now))
      prune(now)
      ()

    def recentCount: Long =
      prune(nowMs())
      recent.size().toLong

    def totalCount: Long = total.get()

    def reset(): Unit =
      recent.clear()
      total.set(0L)

  private val inboxFullCounter = new TimedCounter
  private val outboundConnectTimeoutCounter = new TimedCounter
  private val relayReconnectCounter = new TimedCounter
  private val deviceOfflineCounter = new TimedCounter
  private val uplinkCoalescedCounter = new AtomicLong(0L)

  /** 每周期最近一次上报的队列深度 + 上报时刻（#5848 批 5：陈旧高水位根治的载体）。 */
  private final class DepthStamp(val depth: Int, val atMs: Long)

  private val uplinkDepths = new ConcurrentHashMap[String, DepthStamp]()
  private val uplinkCapacityRef = new AtomicInteger(LagScorecard.DefaultUplinkCapacity)
  private val downlinkDepths = new ConcurrentHashMap[String, DepthStamp]()
  private val downlinkCapacityRef = new AtomicInteger(LagScorecard.DefaultDownlinkCapacity)

  // ── P1-5 健康面（2026-12-16 大数据断链批）：写停顿 / 协议 / pong / 降级原因 ──
  private val writeStallEvents = new AtomicLong(0L)
  private val writeStallAtMs = new AtomicLong(0L)
  private val writeStallRecentCounter = new TimedCounter
  @volatile private var portalProtocolValue: String = "unknown"
  @volatile private var lastPongAgeMsValue: Long = -1L
  private val degradedFlags = new ConcurrentHashMap[String, java.lang.Boolean]()
  private val degradedEvents = new ConcurrentHashMap[String, TimedCounter]()

  /** 历史分页样本环：(耗时 ms, 响应字节数)。 */
  private val historySamples = scala.collection.mutable.ArrayBuffer.empty[(Long, Long)]

  private val warnLimiter = new LogRateLimiter(1, LagScorecard.AlertWindowMs, now = nowMs)

  // ── 事件入口（既有事件点的轻量调用） ──────────────────────────────────

  /** 一帧在满收件箱上首次遇满（等待循环入口记一次；读数 = 受影响帧数，非退避拍数）。 */
  def recordInboxFull(): Unit = inboxFullCounter.record()

  def recordOutboundConnectTimeout(): Unit = outboundConnectTimeoutCounter.record()

  def recordRelayReconnect(): Unit = relayReconnectCounter.record()

  def recordDeviceOffline(): Unit = deviceOfflineCounter.record()

  def recordUplinkCoalesced(): Unit =
    uplinkCoalescedCounter.incrementAndGet()
    ()

  /** 历史分页一页完成（耗时与响应字节）。 */
  def recordHistoryPage(durationMs: Long, bytes: Long): Unit =
    val sample = (math.max(0L, durationMs), math.max(0L, bytes))
    historySamples.synchronized {
      if historySamples.size >= maxHistorySamples then historySamples.remove(0)
      historySamples += sample
    }

  /** 上行队列深度读数（每周期一条，cycleId 通常 = requestId）。 */
  def updateUplinkDepth(cycleId: String, depth: Int, capacity: Int): Unit =
    if capacity > 0 then uplinkCapacityRef.set(capacity)
    uplinkDepths.put(cycleId, new DepthStamp(math.max(0, depth), nowMs()))
    ()

  def removeUplinkCycle(cycleId: String): Unit =
    uplinkDepths.remove(cycleId)
    downlinkDepths.remove(cycleId)
    ()

  /** 下行队列深度读数（每周期一条，cycleId 通常 = requestId）。 */
  def updateDownlinkDepth(cycleId: String, depth: Int, capacity: Int): Unit =
    if capacity > 0 then downlinkCapacityRef.set(capacity)
    downlinkDepths.put(cycleId, new DepthStamp(math.max(0, depth), nowMs()))
    ()

  def removeDownlinkCycle(cycleId: String): Unit =
    downlinkDepths.remove(cycleId)
    ()

  /** 写停顿事件（P1-5）：累计次数 + 最近时刻 + 5 分钟窗降级原因 `write-stall`。 */
  def recordWriteStall(nowMs: Long = System.currentTimeMillis()): Unit =
    writeStallEvents.incrementAndGet()
    writeStallAtMs.set(nowMs)
    writeStallRecentCounter.record()
    recordDegradedEvent("write-stall")

  /** 活跃降级旗标（如 `v2-off` / `compression-poisoned`）：active=false 即清除。 */
  def setDegradedFlag(reason: String, active: Boolean): Unit =
    if active then degradedFlags.put(reason, java.lang.Boolean.TRUE)
    else degradedFlags.remove(reason)
    ()

  /**
   * 事件型降级原因（窗口内出现过即列入 `degradedReasons`）：如 `queue-saturated` /
   * `reasm-timeout` / `overflow` / `write-stall`。
   */
  def recordDegradedEvent(reason: String): Unit =
    val c = degradedEvents.computeIfAbsent(reason, _ => new TimedCounter)
    c.record()

  def setPortalProtocol(proto: String): Unit =
    portalProtocolValue = if proto == null || proto.isEmpty then "unknown" else proto

  def setLastPongAgeMs(ageMs: Long): Unit = lastPongAgeMsValue = ageMs

  // ── 读数 ────────────────────────────────────────────────────────────

  def uplinkQueueCapacity: Int = uplinkCapacityRef.get()

  /**
   * 上行队列深度读数（活跃周期的最大值）。
   *
   * #5848 批 5（2026-12-22）陈旧高水位根治：修前取全表 max——一个周期曾经打满
   * 64/64 后即使早已排空/停摆，其最后上报值永留表内，`/api/neblink/status` 与
   * lag 告警长期显示陈旧满队列。现在按 **lastActivity 衰减**：超过
   * [[LagScorecard.DepthFreshMs]] 未刷新的周期深度不再计入（活跃周期每拍
   * take/offer 都会刷新——容量等待循环里 ≤400ms 一刷——真实满队列绝不误消）。
   */
  def uplinkQueueDepth: Int =
    val now = nowMs()
    var max = 0
    val it = uplinkDepths.values().iterator()
    while it.hasNext do
      val s = it.next()
      if now - s.atMs <= LagScorecard.DepthFreshMs && s.depth > max then max = s.depth
    max

  def downlinkQueueCapacity: Int = downlinkCapacityRef.get()

  /** 下行队列深度读数（活跃周期的最大值；陈旧衰减口径同 [[uplinkQueueDepth]]）。 */
  def downlinkQueueDepth: Int =
    val now = nowMs()
    var max = 0
    val it = downlinkDepths.values().iterator()
    while it.hasNext do
      val s = it.next()
      if now - s.atMs <= LagScorecard.DepthFreshMs && s.depth > max then max = s.depth
    max

  def writeStallCount: Long = writeStallEvents.get()
  def lastWriteStallAt: Long = writeStallAtMs.get()
  def portalProtocol: String = portalProtocolValue
  def lastPongAgeMs: Long = lastPongAgeMsValue

  /** 降级原因（固定基础顺序 + 未知键排序；活跃旗标 ∪ 窗口内事件）。 */
  def degradedReasons: List[String] =
    val base = List("queue-saturated", "write-stall", "v2-off", "compression-poisoned", "reasm-timeout", "overflow")
    val known = base.filter { r =>
      degradedFlags.get(r) == java.lang.Boolean.TRUE ||
      Option(degradedEvents.get(r)).exists(_.recentCount > 0L)
    }
    val extras = scala.collection.mutable.ArrayBuffer.empty[String]
    val flagIt = degradedFlags.entrySet().iterator()
    while flagIt.hasNext do
      val e = flagIt.next()
      if e.getValue == java.lang.Boolean.TRUE && !base.contains(e.getKey) then extras += e.getKey
    val evIt = degradedEvents.entrySet().iterator()
    while evIt.hasNext do
      val e = evIt.next()
      if !base.contains(e.getKey) && e.getValue.recentCount > 0L then extras += e.getKey
    known ++ extras.sorted.toList

  def inboxFullRecent: Long = inboxFullCounter.recentCount
  def inboxFullTotal: Long = inboxFullCounter.totalCount
  def outboundConnectTimeoutsRecent: Long = outboundConnectTimeoutCounter.recentCount
  def outboundConnectTimeoutsTotal: Long = outboundConnectTimeoutCounter.totalCount
  def relayReconnectsRecent: Long = relayReconnectCounter.recentCount
  def relayReconnectsTotal: Long = relayReconnectCounter.totalCount
  def deviceOfflineRecent: Long = deviceOfflineCounter.recentCount
  def deviceOfflineTotal: Long = deviceOfflineCounter.totalCount
  def uplinkCoalescedTotal: Long = uplinkCoalescedCounter.get()

  final case class HistoryStats(
    count: Int,
    p50Ms: Long,
    p95Ms: Long,
    lastBytes: Long,
    p95Bytes: Long,
    maxBytes: Long
  )

  private def percentile(sorted: Array[Long], p: Double): Long =
    if sorted.isEmpty then 0L
    else
      val idx = math.max(0, math.min(sorted.length - 1, math.ceil(p * sorted.length).toInt - 1))
      sorted(idx)

  def historyStats: HistoryStats =
    val samples = historySamples.synchronized(historySamples.toList)
    if samples.isEmpty then HistoryStats(0, 0L, 0L, 0L, 0L, 0L)
    else
      val msSorted = samples.map(_._1).toArray.sorted
      val bytesSorted = samples.map(_._2).toArray.sorted
      HistoryStats(
        count = samples.size,
        p50Ms = percentile(msSorted, 0.50),
        p95Ms = percentile(msSorted, 0.95),
        lastBytes = samples.last._2,
        p95Bytes = percentile(bytesSorted, 0.95),
        maxBytes = bytesSorted.last
      )

  /** 当前越阈原因清单（空 = 未降级）。固定顺序，便于日志/测试断言。 */
  def reasons: List[String] =
    val out = List.newBuilder[String]
    val capacity = uplinkQueueCapacity
    val depth = uplinkQueueDepth
    if capacity > 0 && depth.toDouble / capacity.toDouble >= thresholds.uplinkQueueDepthRatio then
      out += s"uplinkQueueDepth=${depth}/${capacity}"
    val inboxRecent = inboxFullRecent
    if inboxRecent > thresholds.inboxFullPer5Min then
      out += s"inboxFull5m=${inboxRecent}>${thresholds.inboxFullPer5Min}"
    val connectRecent = outboundConnectTimeoutsRecent
    if connectRecent > thresholds.outboundConnectTimeoutsPer5Min then
      out += s"outboundConnectTimeouts5m=${connectRecent}>${thresholds.outboundConnectTimeoutsPer5Min}"
    val reconnectRecent = relayReconnectsRecent
    if reconnectRecent > thresholds.relayReconnectsPer5Min then
      out += s"relayReconnects5m=${reconnectRecent}>${thresholds.relayReconnectsPer5Min}"
    val offlineRecent = deviceOfflineRecent
    if offlineRecent > thresholds.deviceOfflinePer5Min then
      out += s"deviceOffline5m=${offlineRecent}>${thresholds.deviceOfflinePer5Min}"
    val hist = historyStats
    if hist.count > 0 && hist.p95Ms > thresholds.historyP95Ms then
      out += s"historyP95Ms=${hist.p95Ms}>${thresholds.historyP95Ms}"
    if hist.count > 0 && hist.maxBytes > thresholds.historyMaxBytes then
      out += s"historyMaxBytes=${hist.maxBytes}>${thresholds.historyMaxBytes}"
    out.result()

  def degraded: Boolean = reasons.nonEmpty

  /** 健康面 JSON（`/api/health` 的 `lag` 键）。 */
  def healthJson: Json =
    val hist = historyStats
    val reasonsList = reasons
    Json.obj(
      "degraded" -> reasonsList.nonEmpty.asJson,
      "reasons" -> reasonsList.asJson,
      "degradedReasons" -> degradedReasons.asJson,
      "uplinkQueueDepth" -> uplinkQueueDepth.asJson,
      "uplinkQueueCapacity" -> uplinkQueueCapacity.asJson,
      "downlinkQueueDepth" -> downlinkQueueDepth.asJson,
      "downlinkQueueCapacity" -> downlinkQueueCapacity.asJson,
      "inboxFull" -> Json.obj(
        "recent5m" -> inboxFullRecent.asJson,
        "total" -> inboxFullTotal.asJson
      ),
      "outboundConnectTimeouts" -> Json.obj(
        "recent5m" -> outboundConnectTimeoutsRecent.asJson,
        "total" -> outboundConnectTimeoutsTotal.asJson
      ),
      "relayReconnects" -> Json.obj(
        "recent5m" -> relayReconnectsRecent.asJson,
        "total" -> relayReconnectsTotal.asJson
      ),
      "deviceOffline" -> Json.obj(
        "recent5m" -> deviceOfflineRecent.asJson,
        "total" -> deviceOfflineTotal.asJson
      ),
      "history" -> Json.obj(
        "count" -> hist.count.asJson,
        "p50Ms" -> hist.p50Ms.asJson,
        "p95Ms" -> hist.p95Ms.asJson,
        "lastBytes" -> hist.lastBytes.asJson,
        "p95Bytes" -> hist.p95Bytes.asJson,
        "maxBytes" -> hist.maxBytes.asJson
      ),
      "uplinkCoalescedTotal" -> uplinkCoalescedTotal.asJson,
      "writeStalls" -> writeStallCount.asJson,
      "lastWriteStallAt" -> lastWriteStallAt.asJson,
      "portalProtocol" -> portalProtocol.asJson,
      "lastPongAgeMs" -> lastPongAgeMs.asJson,
      "thresholds" -> Json.obj(
        "inboxFullPer5Min" -> thresholds.inboxFullPer5Min.asJson,
        "outboundConnectTimeoutsPer5Min" -> thresholds.outboundConnectTimeoutsPer5Min.asJson,
        "relayReconnectsPer5Min" -> thresholds.relayReconnectsPer5Min.asJson,
        "deviceOfflinePer5Min" -> thresholds.deviceOfflinePer5Min.asJson,
        "uplinkQueueDepthRatio" -> thresholds.uplinkQueueDepthRatio.asJson,
        "historyP95Ms" -> thresholds.historyP95Ms.asJson,
        "historyMaxBytes" -> thresholds.historyMaxBytes.asJson
      )
    )

  /** 一行摘要（固定前缀 `lag-scorecard:`；无告警也可 grep 读全量读数）。 */
  def summaryLine: String =
    val hist = historyStats
    val reasonsList = reasons
    s"${LagScorecard.SummaryPrefix}: degraded=${reasonsList.nonEmpty} " +
      s"uplinkQueueDepth=${uplinkQueueDepth}/${uplinkQueueCapacity} " +
      s"inboxFull5m=${inboxFullRecent}(total=${inboxFullTotal}) " +
      s"connectTimeouts5m=${outboundConnectTimeoutsRecent}(total=${outboundConnectTimeoutsTotal}) " +
      s"relayReconnects5m=${relayReconnectsRecent}(total=${relayReconnectsTotal}) " +
      s"deviceOffline5m=${deviceOfflineRecent}(total=${deviceOfflineTotal}) " +
      s"historyCount=${hist.count} historyP50Ms=${hist.p50Ms} historyP95Ms=${hist.p95Ms} " +
      s"historyP95Bytes=${hist.p95Bytes} historyMaxBytes=${hist.maxBytes} " +
      s"coalesced=${uplinkCoalescedTotal} " +
      s"downlinkQueueDepth=${downlinkQueueDepth}/${downlinkQueueCapacity} " +
      s"writeStalls=${writeStallCount} portalProtocol=$portalProtocol lastPongAgeMs=$lastPongAgeMs " +
      s"degradedReasons=[${degradedReasons.mkString(";")}] " +
      s"reasons=[${reasonsList.mkString(";")}]"

  /**
   * 一次周期输出：INFO 摘要恒出；越阈时按 [[LogRateLimiter]] 限频输出固定前缀
   * `lag-alert:` 的 WARN 摘要（每窗一条，被吞计数 = `suppressed=N`）。
   * `info`/`warn` 注入使 spec 零 logger 依赖（与 AccessLog 同构）。
   */
  def emitSweep(info: String => Unit, warn: String => Unit): Unit =
    val summary = summaryLine
    info(summary)
    val reasonsList = reasons
    if reasonsList.nonEmpty then
      warnLimiter.admit(LagScorecard.AlertKey).foreach { coalesced =>
        warn(
          s"${LagScorecard.AlertPrefix}: reasons=${reasonsList.mkString(";")} suppressed=$coalesced | $summary"
        )
      }

  /** spec 复位（仅测试面）。 */
  private[nebflow] def reset(): Unit =
    inboxFullCounter.reset()
    outboundConnectTimeoutCounter.reset()
    relayReconnectCounter.reset()
    deviceOfflineCounter.reset()
    uplinkCoalescedCounter.set(0L)
    uplinkDepths.clear()
    downlinkDepths.clear()
    writeStallEvents.set(0L)
    writeStallAtMs.set(0L)
    writeStallRecentCounter.reset()
    portalProtocolValue = "unknown"
    lastPongAgeMsValue = -1L
    degradedFlags.clear()
    degradedEvents.clear()
    historySamples.synchronized(historySamples.clear())
    warnLimiter.clear()

end LagScorecard

object LagScorecard:

  val LoggerName: String = "stand.lag.scorecard"
  val SummaryPrefix: String = "lag-scorecard"
  val AlertPrefix: String = "lag-alert"
  private val AlertKey: String = "lag-alert"
  val AlertWindowMs: Long = 60_000L
  val DefaultWindowMs: Long = 300_000L
  val DefaultUplinkCapacity: Int = 64
  val DefaultDownlinkCapacity: Int = 64

  /**
   * 队列深度读数新鲜窗（ms；#5848 批 5，2026-12-22）：超过该窗未刷新的周期深度
   * 视为陈旧，不再计入 max。取 15s = 与 RelayFrameSender 的写停顿判死窗
   * （SendTimeoutSec=15）同族——活跃周期每拍 take/offer 都会刷新（容量等待循环里
   * ≤400ms 一刷），真实满队列绝不误消；只有已停摆/已摘除而未清理的周期条目才会
   * 过窗。
   */
  val DepthFreshMs: Long = 15_000L

  val SweepIntervalSec: Int =
    sys.props.getOrElse("nebflow.lag.sweepIntervalSec", "60").toInt.max(10)

  private val singleton = new LagScorecard()
  def current: LagScorecard = singleton

  private val sweepInstalled = new AtomicBoolean(false)

  /** 幂等安装周期摘要守护线程（daemon，无业务状态；spec 绝不调用）。 */
  def installSweep(dispatcher: cats.effect.std.Dispatcher[IO], intervalSec: Int = SweepIntervalSec): Unit =
    if sweepInstalled.compareAndSet(false, true) then
      val logger = NebflowLogger.forName(LoggerName)
      val exec: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r =>
        val t = new Thread(r, "lag-scorecard-sweep")
        t.setDaemon(true)
        t
      }
      exec.scheduleAtFixedRate(
        { () =>
          try dispatcher.unsafeRunAndForget(IO(singleton.emitSweep(logger.infoSync, logger.warnSync)))
          catch case _: Exception => ()
        },
        intervalSec.toLong,
        intervalSec.toLong,
        TimeUnit.SECONDS
      )

  /** spec 复位进程单例（仅测试面）。 */
  private[nebflow] def resetCurrentForTest(): Unit = singleton.reset()

end LagScorecard
