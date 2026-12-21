package nebflow.core.browser

import io.circe.Json
import io.circe.syntax.*

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}

import scala.jdk.CollectionConverters.*

/**
 * BU 按需围观入口批 · 支1（2026-12-02）：同一浏览器会话的**单泵多订**画面扇出核
 * （设计稿 §十一 支1：「同会话一条 Page.screencast 订阅、扇出给围观与接管连接，
 * Ack 由泵单点回——避免双泵双 Ack」）。
 *
 * 病灶：围观连接若与接管连接各自 new `BrowserScreencast`、各自
 * `page.subscribe("Page.screencastFrame")`，同一 CDP 页面就有两条订阅回调、两个
 * Ack 发送方——同帧被两泵各自 Ack，窗口时序不可预测。
 *
 * 机制：每会话一个 [[BrowserScreencast]]（泵）+ 一条页面订阅；泵的 `onFrame`
 * 缝把帧扇出给全部订户（[[Sub]]，各持独立缓冲，取走即清）；Ack 仍由泵单点回
 * （`BrowserFramePump` 的既有 drain 逻辑一字未动）。泵生命周期操作（订阅/退订/
 * 建泵/换泵）全部经 hub 锁串行（低频路径）；帧扇出与失败标记只做内存写，不进锁。
 *
 * 泵生命周期：首订创建并 `Page.startScreencast` → 尾订退订时 `Page.stopScreencast`
 * + 出册。泵失败（CDP 断 / 画面流故障）是终态：在场订户全部标记失败；坏泵在下次
 * subscribe 时被替换重建。
 */
private[nebflow] final class BrowserWatchHub:
  private val pumps = new ConcurrentHashMap[(String, String), Pump]()

  private final class Pump(val session: String, val tabId: String, wire: PumpWire, initialEveryNth: Int = 2):

    val stream: BrowserScreencast = new BrowserScreencast(
      (method, params) => wire.send(method, params),
      () => failAll(),
      (data, metadata) => fanOut(data, metadata),
      // cu-align-1（2026-12-14）：围观泵隔帧抽取（everyNthFrame=2，降 CDP→引擎流量）。
      // bu-canvas-only-smooth（2026-12-21 作者令）：该档只属「纯远端围观」——接管订户
      // 进场即换 everyNth=1（低延迟），末个接管/本机订户散场回 2（[[renegotiateFullRate]]）；
      // 首订即接管或本机时泵直接以 1 建（[[BrowserWatchHub.subscribe]]）。
      // bu-local-native-fidelity（2026-12-21 作者令）：捕获预算原生档（无 maxWidth/
      // maxHeight 上限、q90）——降采样只属于远端腿，由路由层逐连接缩档
      // （[[nebflow.core.browser.BrowserStreamTier]]），泵侧单一预算不分腿。
      everyNthFrame = initialEveryNth
    )
    @volatile var pageUnsub: () => Unit = () => ()
    @volatile var dead: Boolean = false
    private val failed = new AtomicBoolean(false)
    private val subs = scala.collection.mutable.LinkedHashMap.empty[Int, Sub]
    private var seq = 0
    private var fullRateSubs = 0

    /**
     * 新订户入册（调用方持 hub 锁）。泵已失败时新订户立即继承失败标记。
     *  `takeover` = 接管腿订户；`local` = 本机/直连腿订户——任一在场凑齐
     *  采样档换判据，见 [[renegotiateFullRate]]。
     */
    def attach(takeover: Boolean, local: Boolean): Sub = synchronized {
      val sub = new Sub(nextId(), this, takeover, local)
      subs += (sub.id -> sub)
      if takeover || local then renegotiateFullRate(+1)
      if failed.get then sub.markFailed()
      sub
    }

    /** 摘订户；尾订时停泵并出册（调用方持 hub 锁）。幂等。 */
    def detach(sub: Sub): Unit = synchronized {
      subs -= sub.id
      if sub.takeover || sub.local then renegotiateFullRate(-1)
      if subs.isEmpty then shutdown()
    }

    /**
     * bu-canvas-only-smooth（2026-12-21 作者令）+ bu-local-native-fidelity（同日作者令）：
     * 接管腿或本机/直连腿订户在场 ⇔ 采样档 everyNth=1（人工操作低延迟优先；本机
     * 画面原生帧率）；**纯远端围观** ⇔ 2（cu-align-1 既有裁定不变，只为远端保流量）。
     * 计数翻转时经 `BrowserScreencast.setEveryNth` 重发 `Page.startScreencast` 换档。
     * 调用方持 pump 锁（attach/detach 均经 hub 锁串行到达）——与 close/shutdown 同一
     * 锁序，无竞争。泵已失败（终态，CDP 线可能已死）不换档：订户本就继承失败标记，
     * send 不再外发。
     */
    private def renegotiateFullRate(delta: Int): Unit =
      if failed.get then ()
      else
        val before = fullRateSubs
        fullRateSubs = math.max(0, fullRateSubs + delta)
        if before != fullRateSubs then
          val target = if fullRateSubs > 0 then 1 else 2
          if stream.currentEveryNth != target then stream.setEveryNth(target)

    /** 停泵（调用方持 pump 锁，经 detach 到达）：Page.stopScreencast + 页面退订 + 出册。 */
    private def shutdown(): Unit =
      dead = true
      pumps.remove((session, tabId), this)
      pageUnsub()
      stream.close()

    private def nextId(): Int = synchronized { seq += 1; seq }

    /**
     * 泵帧扇出入口（CDP listener 线程内联；只做内存写）。帧字符串与
     * `BrowserScreencast.take()` 的产出同型：`{"data":…,"metadata":…}`。
     * cu-align-1（2026-12-14）：帧哈希（FNV-1a 64 over data）同帧跳过扇出——
     * Ack 语义不受影响（`BrowserScreencast.drain` 独立照回，跳帧绝不能落成
     * 不 Ack，否则 CDP 整条流卡死；设计稿 §6 R5）。
     */
    private var lastFrameHash: Option[Long] = None

    private def fnv1a64(s: String): Long =
      var h = 0xcbf29ce484222325L
      var i = 0
      while i < s.length do
        h = (h ^ s.charAt(i).toLong) * 0x100000001b3L
        i += 1
      h

    private def fanOut(data: String, metadata: Json): Unit =
      val h = fnv1a64(data)
      if lastFrameHash.forall(_ != h) then
        lastFrameHash = Some(h)
        val frame = Json.obj("data" -> data.asJson, "metadata" -> metadata).noSpaces
        val snapshot = synchronized(subs.values.toList)
        snapshot.foreach(_.push(frame))

    /**
     * 泵失败（终态）：在场订户全部标记失败。由 `BrowserScreencast.onFailure`
     * 在 CDP listener / drain 线程触发，只做内存写。
     */
    def failAll(): Unit =
      if failed.compareAndSet(false, true) then
        val snapshot = synchronized(subs.values.toList)
        snapshot.foreach(_.markFailed())

  /**
   * 订户句柄：围观连接与接管连接各持一个；也即 `TakeoverSettler.Active._3`。
   *  `takeover` = 接管腿订户；`local` = 本机/直连腿订户（bu-local-native-fidelity，
   *  2026-12-21 作者令：本机围观也吃原生帧率）——采样档随其进出换档，
   *  见 `Pump.renegotiateFullRate`。
   */
  final class Sub private[BrowserWatchHub] (
    val id: Int,
    private[BrowserWatchHub] val pump: Pump,
    val takeover: Boolean = false,
    val local: Boolean = false
  ) extends BrowserFrameSource:
    private val latest = new AtomicReference[Option[String]](None)
    @volatile private var failedFlag: Boolean = false
    @volatile private var onFail: () => Unit = () => ()

    private[BrowserWatchHub] def markFailed(): Unit =
      failedFlag = true
      onFail()

    private[BrowserWatchHub] def push(frame: String): Unit = latest.set(Some(frame))

    /**
     * 注册失败回调。若失败已先发生则立即补调（接管侧 `markFailed` 幂等、围观侧
     * 回调同为幂等置位——补调安全；收窄「订阅成功→回调注册」窗口内的失败丢失）。
     */
    def setFailHandler(f: () => Unit): Unit = synchronized {
      onFail = f
      if failedFlag then f()
    }

    def isFailed: Boolean = failedFlag

    def input(event: Json): Unit = pump.stream.input(event)

    def take(): Option[String] = latest.getAndSet(None)

    def close(): Unit = BrowserWatchHub.this.unsubscribe(this)

  /**
   * 订阅一个会话的画面泵：首订创建泵（页面订阅 + `Page.startScreencast`，
   * 失败即原样抛出——路由层回「画面流启动失败」）；已有健康泵则直接加订户
   * （幂等多订）；已死/失败泵替换重建。页面由调用方按各自授权闸校验后给线
   * （接管路径先过租约闸 `takeoverPage`；围观路径只取在线会话页）。
   */
  def subscribe(session: String, wire: PumpWire): Sub =
    subscribe(session, None, wire)

  def subscribe(session: String, tabId: Option[String], wire: PumpWire): Sub =
    subscribe(session, tabId, wire, takeover = false)

  /**
   * `takeover = true`：接管腿订户；`local = true`：本机/直连腿订户
   * （bu-local-native-fidelity，2026-12-21 作者令：本机围观原生帧率）。
   * 二者任一在场 ⇒ 泵采样档 everyNth=1（低延迟/原生帧率优先）；首订即接管或
   * 本机时泵直接以 1 建（无二次 startScreencast）；纯远端围观泵仍以 2 建。
   */
  def subscribe(
    session: String,
    tabId: Option[String],
    wire: PumpWire,
    takeover: Boolean = false,
    local: Boolean = false
  ): Sub = synchronized {
    val tid = tabId.map(_.trim).filter(_.nonEmpty).getOrElse("")
    val key = (session, tid)
    val existing = pumps.get(key)
    val pump =
      if existing == null || existing.dead then
        val fresh = newPump(session, tid, wire, if takeover || local then 1 else 2)
        pumps.put(key, fresh)
        fresh
      else existing
    pump.attach(takeover, local)
  }

  /** 退订本订户；尾订停泵。幂等（重复 close / 死泵上的 close 均无害）。 */
  def unsubscribe(sub: Sub): Unit = synchronized {
    if !sub.pump.dead then sub.pump.detach(sub)
  }

  private def newPump(session: String, tabId: String, wire: PumpWire, initialEveryNth: Int): Pump =
    val pump = new Pump(session, tabId, wire, initialEveryNth)
    val unsub = wire.subscribeFrame(pump.stream.frame)
    pump.pageUnsub = unsub
    try pump.stream.start()
    catch
      case e: Throwable =>
        unsub()
        pump.stream.close()
        throw e
    pump
end BrowserWatchHub
