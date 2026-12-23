package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.neblink.core.DeviceIdentity
import nebflow.neblink.portal.*
import nebflow.neblink.portal.PortalWireCodec.*
import nebflow.shared.PathUtil

import java.net.http.WebSocket
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeoutException
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * 2026-12-23 引擎侧隧道代际丢帧口批——teardown/写失败静默丢帧面的钉子。
 *
 * 事故链（root-cause-notes 2026-12-23）：隧道重连 ⇒ `armLifecycle` 的 closed.get
 * 完成 ⇒ `teardown()` 静默 cancel 在飞 body 流——已交 JDK `sendText` 而未出线的帧
 * 随取消静默蒸发（0 日志 0 死信），前驱写失败在 `drainPrevious` 里被吞
 * （:1849-1850 修前行），relay 侧活周期只见 seq 跳变（expected=N got=N+1）。
 *
 * 钉子面：
 *   1. [[RelayFrameSender.captureUnconfirmedFrame]] teardown 竞态口：未确认帧整帧
 *      取走（宁重勿丢），已确认出线的帧不捕；
 *   2. `drainPrevious` 前驱写失败不再吞：留痕 + lossObserver（死信路由），
 *      本 send 照常走（真断 socket 诚实失败）；
 *   3. `enqueueAndAwait` 真写失败：lossObserver 照发（cancel 吞不掉——它在阻塞
 *      线程上，错误 discard 面之前）；
 *   4. WS 周期 teardown 终态：无 close 族件的活周期补发 relay_close 死信，
 *      有 close 族件的周期不补；
 *   5. 桥构造接线：sender 的写失败观察进死信区（body_frame, source=uplink-write-loss）；
 *   6. body_frame 死信补投：按序经当前连接 sender 出线。
 */
class PortalTeardownBodyTerminalSpec extends FunSuite:

  /** 可控 socket：sendText 交出 future 由测试决定结局（autoComplete=直通成功）。 */
  private final class ControllableSocket(autoComplete: Boolean) extends WebSocket:
    val handed = new java.util.concurrent.ConcurrentLinkedQueue[String]()
    val futures = new java.util.concurrent.ConcurrentLinkedQueue[CompletableFuture[WebSocket]]()

    override def sendText(data: CharSequence, last: Boolean): CompletableFuture[WebSocket] =
      val fut = new CompletableFuture[WebSocket]()
      handed.add(data.toString)
      futures.add(fut)
      if autoComplete then fut.complete(this)
      fut

    def completeNext(): Unit =
      val f = futures.poll()
      if f != null then f.complete(this)

    def failNext(t: Throwable): Unit =
      val f = futures.poll()
      if f != null then f.completeExceptionally(t)

    def failHanded(t: Throwable): Unit =
      val f = futures.poll() // 摘队头（inFlight 正记账的那枚）——peek 会错位后续 completeNext
      if f != null then f.completeExceptionally(t)

    override def sendBinary(d: ByteBuffer, last: Boolean): CompletableFuture[WebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendPing(m: ByteBuffer): CompletableFuture[WebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendPong(m: ByteBuffer): CompletableFuture[WebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendClose(s: Int, r: String): CompletableFuture[WebSocket] =
      CompletableFuture.completedFuture(this)
    override def request(n: Long): Unit = ()
    override def getSubprotocol: String = ""
    override def isOutputClosed: Boolean = false
    override def isInputClosed: Boolean = false
    override def abort(): Unit = ()

  // ── 死信区进程级静态 + dataRoot 重定向（照 PortalUplinkDeadLetterDedupeSpec 的钩子）──

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("nb-teardown-terminal")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  // ── helpers ──

  /** 线面 requestId 是 UUID（reqUuid 校验）——tag 只进测试信息，不进帧。 */
  private def rid(tag: String): String =
    val _ = tag
    java.util.UUID.randomUUID().toString

  private def bodyFrame(id: String, seq: Int, payload: String): String =
    PortalWireCodec.encode(BodyFrame(id, seq, more = false, None, payload.getBytes(UTF_8)))

  private def waitHanded(sock: ControllableSocket, min: Int = 1, timeoutMs: Long = 5000): Unit =
    val deadline = System.currentTimeMillis() + timeoutMs
    while sock.handed.size() < min && System.currentTimeMillis() < deadline do Thread.sleep(10)
    assert(sock.handed.size() >= min, s"expected >= $min frames handed to the socket, got ${sock.handed.size()}")

  /** 起跑一个 send 并限时等它结束（超时=失败——测试不允许悬挂 15s 级写预算）。 */
  private def awaitSendTermination(run: IO[Unit], timeoutMs: Long = 8000): Option[Throwable] =
    val f = run.unsafeToFuture()
    val deadline = System.currentTimeMillis() + timeoutMs
    while !f.isCompleted && System.currentTimeMillis() < deadline do Thread.sleep(10)
    assert(f.isCompleted, "send did not terminate in time")
    f.value.get match
      case scala.util.Success(_) => None
      case scala.util.Failure(t) => Some(t)

  private def makeDeps: PortalTunnelDeps =
    val faces = new PortalHostFaces(gatewayPort = 1)
    new PortalTunnelDeps(
      faces,
      ConsoleTicketStore.unsafeCreate(),
      PortalBindingState.unsafeCreate(),
      IO.pure(DeviceIdentity("qa-device", "qa-host", "windows")),
      IO.pure(0)
    )

  private def zoneEntries: List[PortalUplinkDeadLetter.Entry] =
    PortalUplinkDeadLetter.pending.unsafeRunSync()

  // ── ① teardown 竞态口捕获 ──

  test("teardown capture: unconfirmed in-flight frame is captured whole and tracking cleared"):
    val sock = new ControllableSocket(autoComplete = false)
    val sender = new RelayFrameSender(sock, sendTimeoutSec = 1)
    val frame = bodyFrame(rid("cap"), 0, "capture-me")
    val fib = sender.send(frame).start.unsafeRunSync()
    try
      waitHanded(sock)
      // handed 由 stub 在 sender 的 inFlight 记账**之前**添加——轮询等记账落位
      // （10ms 一拍，2s 上限），再断言整帧捕获 + 捕获即清位。
      var captured: Option[String] = None
      val capDeadline = System.currentTimeMillis() + 2000
      while captured.isEmpty && System.currentTimeMillis() < capDeadline do
        captured = sender.captureUnconfirmedFrame()
        if captured.isEmpty then Thread.sleep(10)
      assertEquals(captured, Some(frame))
      // 捕获即清位：第二次捕不到
      assertEquals(sender.captureUnconfirmedFrame(), None)
    finally
      sock.completeNext() // 解堵仍在 fut.get 上的发送纤维（1s 写预算内自愈）
      fib.cancel.unsafeRunSync()

  test("teardown capture: confirmed-delivered frame is not captured"):
    val sock = new ControllableSocket(autoComplete = true)
    val sender = new RelayFrameSender(sock)
    sender.send(bodyFrame(rid("capok"), 0, "delivered")).unsafeRunSync()
    assertEquals(sender.captureUnconfirmedFrame(), None)

  // ── ② drainPrevious 前驱写失败：不再吞 ──

  test("drainPrevious: predecessor write failure fires the loss observer and our send proceeds"):
    val sock = new ControllableSocket(autoComplete = false)
    val sender = new RelayFrameSender(sock, sendTimeoutSec = 1)
    val lost = new scala.collection.mutable.ListBuffer[String]()
    sender.lossObserver = t => lost.synchronized { lost += t; () }
    val frame1 = bodyFrame(rid("prev"), 0, "first")
    // send1 交出后永不完成 ⇒ 1s 写预算耗尽 ⇒ writeStallTimeout（inFlight+text 保留）
    val err1 = awaitSendTermination(sender.send(frame1))
    assert(err1.exists(_.isInstanceOf[TimeoutException]), s"send1 should stall-fail, got $err1")
    // 停摆帧随后死掉（socket reset）⇒ 下一发排空前驱时观察到 ExecutionException
    sock.failHanded(new java.io.IOException("reset after stall"))
    val frame2 = bodyFrame(rid("prev"), 1, "second")
    val f2 = sender.send(frame2).unsafeToFuture()
    waitHanded(sock, min = 2)
    sock.completeNext() // fut2 → 成功出线
    val deadline = System.currentTimeMillis() + 5000
    while !f2.isCompleted && System.currentTimeMillis() < deadline do Thread.sleep(10)
    assert(f2.value.get.isSuccess, "send2 should proceed past the dead predecessor")
    assertEquals(
      lost.synchronized { lost.toList },
      List(frame1),
      "the lost predecessor frame must reach the loss observer verbatim"
    )

  // ── ③ enqueueAndAwait 真写失败：lossObserver 照发 ──

  test("enqueueAndAwait: real write failure fires the loss observer and fails the send"):
    val sock = new ControllableSocket(autoComplete = false)
    val sender = new RelayFrameSender(sock, sendTimeoutSec = 2)
    val lost = new scala.collection.mutable.ListBuffer[String]()
    sender.lossObserver = t => lost.synchronized { lost += t; () }
    val frame = bodyFrame(rid("death"), 0, "dies-on-wire")
    val f1 = sender.send(frame).unsafeToFuture()
    waitHanded(sock)
    sock.failNext(new java.io.IOException("connection reset"))
    val deadline = System.currentTimeMillis() + 5000
    while !f1.isCompleted && System.currentTimeMillis() < deadline do Thread.sleep(10)
    assert(f1.value.get.isFailure, "a real write failure must fail the send")
    assertEquals(lost.synchronized { lost.toList }, List(frame))

  // ── ④ WS 周期 teardown 终态（relay_close 补发面）──

  test("teardown terminal: live ws cycle without a close-family item gets a relay_close dead letter"):
    val sender = new RelayFrameSender(new ControllableSocket(autoComplete = true))
    val bridge = new PortalTunnelBridge(makeDeps, sender)
    val id = rid("term")
    val c = new PortalTunnelBridge.WsCycle(id)
    c.offerControl(PortalTunnelBridge.WsCycle.UplinkItem.OpenResult(accepted = true, status = 101))
    val sawClose = bridge.preservePendingUplink(c).unsafeRunSync()
    assertEquals(sawClose, false, "open_result is not a close-family item")
    bridge.preserveRelayCloseTerminal(c, sawClose).unsafeRunSync()
    val entry = zoneEntries.find(e => e.requestId == id && e.kind == "relay_close")
    assert(
      entry.isDefined,
      s"expected a relay_close terminal entry, got ${zoneEntries.map(e => (e.kind, e.requestId))}"
    )
    assert(entry.get.frameText.contains("1001"), s"terminal code should be 1001, got ${entry.get.frameText}")
    assertEquals(entry.get.source, PortalUplinkDeadLetter.SourceTeardown)

  test("teardown terminal: cycle with a queued close-family item gets no extra terminal"):
    val sender = new RelayFrameSender(new ControllableSocket(autoComplete = true))
    val bridge = new PortalTunnelBridge(makeDeps, sender)
    val id = rid("term-skip")
    val c = new PortalTunnelBridge.WsCycle(id)
    c.offerControl(PortalTunnelBridge.WsCycle.UplinkItem.Stop) // close 族件已在队列 ⇒ 周期本就有终态
    val sawClose = bridge.preservePendingUplink(c).unsafeRunSync()
    assertEquals(sawClose, true, "Stop must be recognised as a close-family item")
    bridge.preserveRelayCloseTerminal(c, sawClose).unsafeRunSync()
    assert(
      !zoneEntries.exists(e => e.requestId == id && e.kind == "relay_close"),
      "no extra relay_close terminal for a cycle that already has a close-family item"
    )

  // ── ⑤ 桥构造接线：写失败观察 → 死信区（body_frame）──

  test("bridge wires the write-loss observer into the dead-letter zone (body_frame)"):
    val sock = new ControllableSocket(autoComplete = false)
    val sender = new RelayFrameSender(sock, sendTimeoutSec = 2)
    val bridge = new PortalTunnelBridge(makeDeps, sender)
    // 装饰桥接好的观察者：记录「确被调用」+ 保留原（死信）行为——两段可分别判定。
    val observed = new scala.collection.mutable.ListBuffer[String]()
    val failures = new scala.collection.mutable.ListBuffer[Throwable]()
    val wired = sender.lossObserver
    assert(wired ne null)
    sender.lossObserver = t =>
      observed.synchronized { observed += t; () }
      try wired(t)
      catch case e: Throwable => failures.synchronized { failures += e; () }
    val id = rid("wire")
    val frame = bodyFrame(id, 0, "lost-in-flight")
    val f1 = sender.send(frame).unsafeToFuture()
    waitHanded(sock)
    sock.failNext(new java.io.IOException("connection reset"))
    val deadline = System.currentTimeMillis() + 5000
    while !f1.isCompleted && System.currentTimeMillis() < deadline do Thread.sleep(10)
    assert(f1.value.get.isFailure)
    assertEquals(
      observed.synchronized { observed.toList },
      List(frame),
      "the bridge-wired observer must fire on the write-loss face"
    )
    assertEquals(
      failures.synchronized { failures.toList },
      Nil,
      s"the wired observer must not throw: ${failures.headOption.map(_.toString)}"
    )
    // 直接调桥接观察者（绕过发送路径的终判）：wired 必须能独立入死信。
    val probeId = rid("probe")
    val probeFrame = bodyFrame(probeId, 1, "probe-direct")
    wired(probeFrame)
    assert(
      zoneEntries.exists(e => e.requestId == probeId && e.kind == "body_frame"),
      s"direct wired call must enqueue; zone=${zoneEntries.map(e => (e.kind, e.requestId, e.source))}"
    )
    val entry = zoneEntries.find(e => e.requestId == id && e.kind == "body_frame")
    assert(entry.isDefined, s"expected a body_frame dead letter, got ${zoneEntries.map(e => (e.kind, e.requestId))}")
    assertEquals(entry.get.source, PortalUplinkDeadLetter.SourceWriteLoss)
    assertEquals(entry.get.frameText, frame)

  // ── ⑥ body_frame 死信补投 ──

  test("dead-letter replay sends a captured body_frame entry back up"):
    val sock = new ControllableSocket(autoComplete = true)
    val sender = new RelayFrameSender(sock)
    val bridge = new PortalTunnelBridge(makeDeps, sender)
    val id = rid("replay")
    val frame = bodyFrame(id, 0, "replay-me") // 小帧：v1 整帧面可直接补投
    PortalUplinkDeadLetter.enqueueSync(
      id,
      PortalUplinkDeadLetter.SourceTeardown,
      "body_frame",
      frame,
      10L,
      "spec fixture",
      "cycle-" + java.util.UUID.randomUUID().toString
    )
    bridge
      .replayDeadLetters(batchSize = 10, batchPause = 1.milli, maxEntries = 100, maxBytes = 1 << 20)
      .unsafeRunSync()
    assert(
      sock.handed.asScala.toList.contains(frame),
      s"replayed body_frame must leave via the sender; handed=${sock.handed.asScala.toList}"
    )
end PortalTeardownBodyTerminalSpec
