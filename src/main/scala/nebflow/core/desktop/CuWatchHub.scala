package nebflow.core.desktop

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.livesession.{LiveKind, LiveSessions}

import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}
import java.util.concurrent.{ConcurrentHashMap, CopyOnWriteArrayList}

import scala.jdk.CollectionConverters.*

/**
 * cu-align-1（2026-12-14）：写类动作 → 观测泵 ACTIVE 提升的单点信号缝。 *
 *  WebSocketRoutes 装配时把 hub 的 pokeAllActive 挂进 [[handler]]；DesktopWriteTools
 *  执行前后调 [[poke]]——围观端立即采一帧并保持 ACTIVE 窗（看到操作前后画面）。
 *  缺省 no-op = 引擎侧未挂观测面时零开销。
 */
object CuWatchSignal:
  @volatile var handler: () => Unit = () => ()
  def poke(): Unit = handler()

private[nebflow] trait CuWindowSource:
  def isWindowsPlatform: Boolean
  def platformName: String
  def listWindows: IO[Either[String, List[DesktopPolicy.WindowIdentityRow]]]
  def probeWindowAlive(hwnd: Long, pid: Long, processStartTimeMs: Long): IO[Either[String, Boolean]]
  def openCaptureSession(): DesktopObserveWindows.WindowCaptureSession

private[nebflow] object LiveCuWindowSource extends CuWindowSource:
  override def isWindowsPlatform: Boolean = DesktopObserve.isWindows

  override def platformName: String =
    val os = Option(System.getProperty("os.name")).getOrElse("unknown").toLowerCase
    if os.contains("win") then "windows"
    else if os.contains("mac") then "macos"
    else os

  override def listWindows: IO[Either[String, List[DesktopPolicy.WindowIdentityRow]]] =
    DesktopObserveWindows.listWindowsWithId

  override def probeWindowAlive(hwnd: Long, pid: Long, processStartTimeMs: Long): IO[Either[String, Boolean]] =
    DesktopObserveWindows.probeWindowAlive(hwnd, pid, processStartTimeMs)

  override def openCaptureSession(): DesktopObserveWindows.WindowCaptureSession =
    DesktopObserveWindows.openWindowCaptureSession()

/**
 * CU M2 单泵多订只读窗口广播中心（与 BrowserWatchHub 同构）。
 *
 * 同一 `(taskSessionId, deviceId, targetKey, generation)` 共享一个隔离窗口采集会话，
 * 扇出到所有只读订阅端；窗口销毁或代次失配时立即调用 `LiveSessions.registry.invalidateTarget`
 * 并向所有订阅端推送 `target_closed` 终端状态（绝不自动跟随新窗口）。
 *
 * cu-align-1（2026-12-14）· 节流（设计稿 §5，作者裁定 R0-4 自适应降频+跳帧）：
 *  - 帧哈希（FNV-1a 64 over base64）：与上次相同 ⇒ 不扇出（订阅端 latest-frame 不置位）。
 *  - 双档泵频：ACTIVE 200ms / IDLE 1000ms。内容变化或 [[CuWatchSignal.poke]] ⇒
 *    ACTIVE 并持 10s 窗；连续 10 帧不变且超出 ACTIVE 窗 ⇒ 降 IDLE。
 *  - 睡眠 50ms 切片：poke 无需线程中断即可在 ≤50ms 内触发立即采集。
 */
private[nebflow] final class CuWatchHub(
  openCaptureSession: () => DesktopObserveWindows.WindowCaptureSession = () =>
    DesktopObserveWindows.openWindowCaptureSession(),
  pollIntervalMs: Long = 200L,
  onInvalidate: (String, String, String, String) => Unit = (sid, dev, key, reason) =>
    LiveSessions.registry.invalidateTarget(LiveKind.Cu, sid, dev, key, reason),
  onFrame: String => Unit = _ => (),
  onPoll: () => Unit = () => ()
):

  final case class PumpKey(taskSessionId: String, deviceId: String, targetKey: String, generation: Long)

  // ── 节流参数（常量，不进设置——zcode 对齐口径）─────────────────────────
  private val SliceMs: Long = math.min(50L, math.max(1L, pollIntervalMs))
  private val IdleIntervalMs: Long = math.max(pollIntervalMs * 5L, pollIntervalMs + 500L)
  private val ActiveHoldMs: Long = 10_000L
  private val IdleAfterUnchanged: Int = 10

  private[desktop] def fnv1a64(s: String): Long =
    var h = 0xcbf29ce484222325L
    var i = 0
    while i < s.length do
      h = (h ^ s.charAt(i).toLong) * 0x100000001b3L
      i += 1
    h

  private final class Pump(
    val key: PumpKey,
    hwnd: Long,
    pid: Long,
    processStartTimeMs: Long
  ):
    private val subs = new CopyOnWriteArrayList[Sub]()
    private val closed = new AtomicBoolean(false)
    private val terminalReason = new AtomicReference[Option[String]](None)
    private val lastUnavailableCode = new AtomicReference[Option[String]](None)
    private val sessionRef = new AtomicReference[Option[DesktopObserveWindows.WindowCaptureSession]](None)
    private val pokePending = new AtomicBoolean(false)
    @volatile private var worker: Option[Thread] = None
    @volatile private var lastHash: Option[Long] = None
    @volatile private var unchangedStreak: Int = 0
    @volatile private var activeUntilMs: Long = 0L

    def isClosed: Boolean = closed.get()

    /** 写类动作提升：立即采一帧 + ACTIVE 窗续 10s（本泵；hub 级见 pokeAllActive）。 */
    def poke(): Unit = pokePending.set(true)

    private def currentInterval(nowMs: Long): Long =
      if nowMs < activeUntilMs then pollIntervalMs
      else if unchangedStreak >= IdleAfterUnchanged then IdleIntervalMs
      else pollIntervalMs

    private def payloadOf(frame: DesktopObserveWindows.CapturedWindowFrame): String =
      Json
        .obj(
          "data" -> frame.base64Jpeg.asJson,
          "metadata" -> Json.obj(
            "width" -> frame.width.asJson,
            "height" -> frame.height.asJson,
            "timestampMs" -> frame.timestampMs.asJson,
            "generation" -> key.generation.asJson,
            "format" -> "jpeg".asJson
          )
        )
        .noSpaces

    def start(): Unit =
      val s = openCaptureSession()
      sessionRef.set(Some(s))
      val t = new Thread(
        () => runLoop(s),
        s"cu-watch-${key.taskSessionId}-${key.generation}"
      )
      t.setDaemon(true)
      worker = Some(t)
      t.start()

    private def runLoop(session: DesktopObserveWindows.WindowCaptureSession): Unit =
      try
        while !closed.get() && !subs.isEmpty do
          val poked = pokePending.getAndSet(false)
          if poked then activeUntilMs = math.max(activeUntilMs, System.currentTimeMillis() + ActiveHoldMs)
          session.capture(hwnd, pid, processStartTimeMs) match
            case Right(frame) =>
              lastUnavailableCode.set(None)
              val h = fnv1a64(frame.base64Jpeg)
              val changed = lastHash.forall(_ != h)
              val now2 = System.currentTimeMillis()
              if changed then
                unchangedStreak = 0
                activeUntilMs = now2 + ActiveHoldMs
                lastHash = Some(h)
                val payload = payloadOf(frame)
                val it = subs.iterator()
                while it.hasNext do it.next().pushFrame(payload)
                try onFrame(payload)
                catch case _: Throwable => ()
              else
                unchangedStreak += 1
                // 同帧不扇出（跳帧）；静止期订阅端保留末帧即可。
            case Left(code @ ("TARGET_GONE" | "GENERATION_MISMATCH")) =>
              onInvalidate(key.taskSessionId, key.deviceId, key.targetKey, code)
              failTerminal(code)
            case Left(code) =>
              if lastUnavailableCode.getAndSet(Some(code)) != Some(code) then
                val it = subs.iterator()
                while it.hasNext do it.next().pushStatusError(code)
          try onPoll()
          catch case _: Throwable => ()
          if !closed.get() && !subs.isEmpty then sleepSliced(currentInterval(System.currentTimeMillis()))
      catch
        case _: InterruptedException => ()
        case _: Throwable =>
          if !closed.get() then failTerminal("ISOLATED_CAPTURE_UNAVAILABLE")
      finally shutdown()

    /** 切片睡眠：poke 置位即刻返回；closed 同样即刻中断等待。 */
    private def sleepSliced(totalMs: Long): Unit =
      var left = totalMs
      while left > 0 && !closed.get() && !pokePending.get() do
        val step = math.min(SliceMs, left)
        Thread.sleep(step)
        left -= step

    def attach(): Sub =
      val sub = new Sub(this)
      subs.add(sub)
      terminalReason.get().foreach(sub.markTerminal)
      sub

    def detach(sub: Sub): Unit =
      subs.remove(sub)
      if subs.isEmpty then shutdown()

    private def failTerminal(reasonCode: String): Unit =
      if terminalReason.compareAndSet(None, Some(reasonCode)) then
        closed.set(true)
        val it = subs.iterator()
        while it.hasNext do it.next().markTerminal(reasonCode)
        pumps.remove(key, this)

    def shutdown(): Unit =
      closed.set(true)
      pumps.remove(key, this)
      worker.foreach(_.interrupt())
      sessionRef.getAndSet(None).foreach(s => scala.util.Try(s.close()))

  final class Sub private[CuWatchHub] (pump: Pump) extends AutoCloseable:
    private val latestFrame = new AtomicReference[Option[String]](None)
    private val terminalReason = new AtomicReference[Option[String]](None)
    private val pendingError = new AtomicReference[Option[String]](None)
    private val closedOnce = new AtomicBoolean(false)

    private[CuWatchHub] def pushFrame(json: String): Unit =
      latestFrame.set(Some(json))

    private[CuWatchHub] def pushStatusError(code: String): Unit =
      pendingError.set(Some(code))

    private[CuWatchHub] def markTerminal(reasonCode: String): Unit =
      terminalReason.compareAndSet(None, Some(reasonCode))

    def takeFrame(): Option[String] = latestFrame.getAndSet(None)
    def takeError(): Option[String] = pendingError.getAndSet(None)
    def terminalState: Option[String] = terminalReason.get()

    override def close(): Unit =
      if closedOnce.compareAndSet(false, true) then pump.detach(this)

  private val pumps = new ConcurrentHashMap[PumpKey, Pump]()

  /** 写类动作提升（hub 级）：所有在场泵立即采一帧 + ACTIVE 窗续期。 */
  def pokeAllActive(): Unit = pumps.values().asScala.foreach(_.poke())

  def subscribe(
    taskSessionId: String,
    deviceId: String,
    targetKey: String,
    generation: Long,
    hwnd: Long,
    pid: Long,
    processStartTimeMs: Long
  ): Sub = synchronized {
    val key = PumpKey(taskSessionId, deviceId, targetKey, generation)
    val existing = pumps.get(key)
    val (pump, isNew) =
      if existing != null && !existing.isClosed then (existing, false)
      else
        val created = new Pump(key, hwnd, pid, processStartTimeMs)
        pumps.put(key, created)
        (created, true)
    val sub = pump.attach()
    if isNew then pump.start()
    sub
  }

  def activePumpCount: Int = pumps.size()

  def closeAll(): Unit = synchronized {
    pumps.values().asScala.toList.foreach(_.shutdown())
    pumps.clear()
  }

end CuWatchHub
