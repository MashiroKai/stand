package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import munit.CatsEffectSuite
import nebflow.neblink.core.*
import nebflow.neblink.portal.*
import nebflow.neblink.portal.PortalWireCodec.*
import nebflow.shared.PathUtil
import org.http4s.HttpApp

import java.net.http.WebSocket
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.{CompletableFuture, ConcurrentLinkedQueue}

import scala.concurrent.duration.*

/**
 * 中继通路分离 C 阶段 1-2（2026-12-05）的钉子。设计卡：
 * `D:/stand-tmp/stand-relay-lanes-20261205/plan.md`（§2.3、§7 R5）。
 *
 * 归因（2026-12-05 00:0x 作者微信「数据把心跳挤掉」＋ 22:50 实测日志）：修前有
 * 两个结构性口子，都不是协议问题——
 *
 *  - **口子①（队列混排）**：一个 ws_open 周期的上行 inbox 是单条 64 槽 FIFO，
 *    控制件（`relay_close` / `ws_open_result`）与数据件（整条消息，实测单件
 *    306152 B）混排；数据件打满后控制件进 capacity-wait，周期一死就进死信
 *    （实测 `kind=relay_close bytes=0 source=uplink-wait-cycle-death`）。
 *  - **口子②（让位预算后丢帧）**：控制帧等前驱帧只给 1.5s
 *    （`ControlDrainTimeoutMs`），等不到就抛 `previousStallTimeout` **丢帧**；
 *    pong 的失败只落一条 debug ⇒ 静默丢拍 ⇒ 服务端 3 拍无应答驱逐。而一帧数据的
 *    在飞单元是 44 KiB raw / ≈60 K 字符 base64，低速上行上一帧写完就跨过一整拍。
 *
 * 本文件钉住阶段 1-2 之后必须成立的语义（阈值与口径见设计卡 §4）：
 *   L1 控制件免容量等待：数据队列满 64 槽时控制件仍立即入队——不阻塞、不触发
 *      `inbox full` 报警、不进死信；
 *   L2 欠帧不丢：前驱帧停摆占着单发位时，控制帧**不抛**，在前驱释放后的窗口内
 *      出线（修前 1.5s 预算一到即丢）；
 *   L3 控制节拍窗口：控制面过旧时，数据帧先让出位置一个窗口，控制帧先出线。
 *
 * 保序（`relay_close` 不得越过本周期数据件）与计数器读数依赖本批新增的控制
 * 队列，改前不存在该结构，故与实现同批补钉（见 L4/L5）。
 */
class NeblinkPortalLanesSpec extends CatsEffectSuite:

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("nb-portal-lanes-spec")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  // ── harness（PortalUplinkBackpressureSpec 同款最小桩） ─────────────────────

  private final class FakeWebSocket extends WebSocket:
    val sent = new ConcurrentLinkedQueue[String]()
    @volatile var aborted = false

    private def done: CompletableFuture[WebSocket] = CompletableFuture.completedFuture(this)

    override def sendText(data: CharSequence, last: Boolean): CompletableFuture[WebSocket] =
      sent.add(data.toString); done

    override def sendBinary(data: java.nio.ByteBuffer, last: Boolean): CompletableFuture[WebSocket] = done
    override def sendClose(code: Int, reason: String): CompletableFuture[WebSocket] = done
    override def request(n: Long): Unit = ()
    override def sendPing(data: java.nio.ByteBuffer): CompletableFuture[WebSocket] = done
    override def sendPong(data: java.nio.ByteBuffer): CompletableFuture[WebSocket] = done
    override def getSubprotocol: String = ""
    override def isOutputClosed: Boolean = false
    override def isInputClosed: Boolean = false
    override def abort(): Unit = aborted = true

  end FakeWebSocket

  /**
   * 可 hold 前驱帧的假链路：第一次 `sendText` 返回一个**永不自动完成**的 future
   * （＝写预算耗尽后「单发位仍被在飞帧占着」的生产形态），`release()` 之后补记该帧
   * 并放行后续发送。`sent` 只记「真的到了线上」的帧。
   */
  private final class StallableWebSocket extends WebSocket:
    val sent = new ConcurrentLinkedQueue[String]()
    private val gate = new CompletableFuture[WebSocket]()
    private val firstUsed = new AtomicBoolean(false)
    @volatile private var held: String = null
    @volatile var aborted = false

    def release(): Unit =
      val h = held
      if h != null then sent.add(h)
      gate.complete(this)

    private def done: CompletableFuture[WebSocket] = CompletableFuture.completedFuture(this)

    override def sendText(data: CharSequence, last: Boolean): CompletableFuture[WebSocket] =
      if firstUsed.compareAndSet(false, true) then
        held = data.toString
        gate
      else
        sent.add(data.toString); done

    override def sendBinary(data: java.nio.ByteBuffer, last: Boolean): CompletableFuture[WebSocket] = done
    override def sendClose(code: Int, reason: String): CompletableFuture[WebSocket] = done
    override def request(n: Long): Unit = ()
    override def sendPing(data: java.nio.ByteBuffer): CompletableFuture[WebSocket] = done
    override def sendPong(data: java.nio.ByteBuffer): CompletableFuture[WebSocket] = done
    override def getSubprotocol: String = ""
    override def isOutputClosed: Boolean = false
    override def isInputClosed: Boolean = false
    override def abort(): Unit = aborted = true

  end StallableWebSocket

  private def mkBridge(fake: FakeWebSocket): PortalTunnelBridge =
    val faces = new PortalHostFaces(gatewayPort = 1)
    faces.bindHttpApp(HttpApp[IO](_ => IO.raiseError(new IllegalStateException("not under test"))))
    new PortalTunnelBridge(
      new PortalTunnelDeps(
        faces,
        ConsoleTicketStore.unsafeCreate(),
        PortalBindingState.unsafeCreate(),
        IO.pure(DeviceIdentity("qa-device", "qa-host", "windows")),
        IO(0)
      ),
      new RelayFrameSender(fake)
    )

  private val UuidLanes = "00000000-0000-4000-8000-0000000000e1"
  private val Slots = PortalTunnelBridge.WsQueueSlots

  private def frame(b: Int, rid: String = UuidLanes): PortalTunnelBridge.WsCycle.UplinkItem.Frame =
    PortalTunnelBridge.WsCycle.UplinkItem.Frame(WsFrame(rid, "text", Array(b.toByte), fin = true))

  /** 生产同构的控制帧字面量（`RelayPongWriter` 提交的就是这一条）。 */
  private val PongFrame = """{"type":"pong"}"""

  /** 生产同构的业务帧（`body_frame` 片；48 B 量级只为可判别，不追尺寸）。 */
  private val BulkFrame = """{"type":"body_frame","requestId":"lanes","seq":0,"more":true,"data":"AAAA"}"""

  // ── L1：控制件免容量等待 ─────────────────────────────────────────────────

  test("L1 数据队列打满 64 槽：控制件（relay_close）立即入队——不阻塞、不报警、不进死信"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    bridge.wsCycles.put(UuidLanes, cycle) // 注册 = 活周期
    (0 until Slots).foreach(_ => cycle.uplink.offer(frame(0x11))) // 数据面打满
    val close = PortalTunnelBridge.WsCycle.UplinkItem.RelayClose(1000, "bye")
    val worker = new Thread(() => bridge.offerUplinkAwaitCapacity(cycle, close), "lanes-close-offer")
    worker.setDaemon(true)
    worker.start()
    worker.join(500)
    // 读数：控制件在 500ms 内返回了吗？（修前＝否：它排在 64 条数据后面等容量）
    val blocked = worker.isAlive
    if blocked then
      // 收尾：摘掉周期让等待循环走「周期死亡」分支退出，别留后台线程空转。
      bridge.wsCycles.remove(UuidLanes, cycle)
      worker.join(2000L)
    assert(!blocked, "控制件被数据队列满阻塞在 capacity-wait（L1 红：控制面被数据面挤掉）")
    assertEquals(cycle.alarm.strikeCount, 0L, "控制件不得触发 inbox-full 报警：它根本不进数据容量")
    assertEquals(cycle.uplink.size(), Slots, "数据队列不得被控制件占用槽位")
    PortalUplinkDeadLetter.pending.map(entries => assert(entries.isEmpty, s"活周期不得死信：$entries"))

  // ── L2：欠帧不丢 ────────────────────────────────────────────────────────

  test("L2 前驱帧停摆占着单发位：控制帧不抛异常，在前驱释放后的窗口内出线"):
    val fake = new StallableWebSocket
    // sendTimeoutSec=3 ⇒ 业务帧 3s 后判停摆（beta.4 语义：不 abort socket，帧仍在飞、
    // 单发位仍被占）—— 生产 15s 停摆形态的压缩复刻。**必须 > 修前的 1.5s 让位预算**：
    // 控制可等预算的生效值是 min(ControlWaitBudgetMs, sendTimeoutSec*1000)（2026-12-05
    // 加固），压到 1s 会让控制预算先于本判据耗尽，测不出「等过旧预算不丢」。
    val sender = new RelayFrameSender(fake, sendTimeoutSec = 3, pendingRetryMillis = 5)
    val controlFailure = new java.util.concurrent.atomic.AtomicReference[Option[Throwable]](None)
    val run =
      for
        // ① 业务帧撞停摆：3s 后失败，但在飞 future 仍占着单发位
        _ <- sender.send(BulkFrame).attempt
        _ <- IO.sleep(1200.millis)
        // ② 控制帧进来：修前 drainPrevious 预算 = sendTimeoutSec*500ms 封顶 1.5s，
        //    一过就抛 previousStallTimeout ⇒ pong 被丢；修后按控制预算继续等。
        fiber <- sender
          .sendControl(PongFrame)
          .attempt
          .flatMap { r =>
            IO { controlFailure.set(r.left.toOption) } *> IO.pure(r)
          }
          .start
        _ <- IO.sleep(2000.millis) // 越过修前 1.5s 让位预算，且仍在生效控制预算（3s）内
        _ = assert(
          controlFailure.get.isEmpty,
          s"控制帧在 2s 时不得已失败（修前 1.5s 让位预算一到即抛 previousStallTimeout 丢帧）：${controlFailure.get}"
        )
        // ③ 释放前驱：控制帧必须在紧随其后的窗口内出线
        _ = fake.release()
        outcome <- fiber.join.timeout(3.seconds).attempt
        _ = assert(outcome.isRight, s"控制帧必须在前驱释放后成功出线：$outcome")
        sent <- IO(fake.sent.toArray(Array.empty[String]).toList)
        _ = assert(sent.contains(PongFrame), s"pong 必须真的到线上（修前它在 1.5s 预算后被丢弃）：$sent")
        // 计数器：延期发生过、且从未真丢（L5 口径，见设计卡 §4.2 `controlDropped = 0`）
        _ = assert(sender.controlDeferredCount >= 1, "前驱占位应记一次欠帧（deferred）")
        _ = assertEquals(sender.controlDroppedCount, 0L, "控制帧最终出线 ⇒ 一次都没丢")
      yield ()
    run

  // ── L4：保序（控制队列独立 ≠ 可以抢在数据前面关流） ─────────────────────

  test("L4 relay_close 必须排在本周期数据件之后：控制优先只对头部控制件生效"):
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    cycle.uplink.offer(frame(0x01))
    cycle.uplink.offer(frame(0x02))
    cycle.offerControl(PortalTunnelBridge.WsCycle.UplinkItem.RelayClose(1000, "bye"))
    val seq = List.fill(3)(cycle.nextUplinkForPump()).map {
      case _: PortalTunnelBridge.WsCycle.UplinkItem.RelayClose => "close"
      case _: PortalTunnelBridge.WsCycle.UplinkItem.Frame => "data"
      case other => s"other(${other.getClass.getSimpleName})"
    }
    assertEquals(seq, List("data", "data", "close"), "关闭帧越过未发数据帧 = 远端先关后收、尾部丢帧")
    assertEquals(cycle.nextUplinkForPump(), null, "两条队列都空时返回 null，pump 回到唤醒点")

  test("L4b ws_open_result 在数据件之前出线（周期头件的原顺序语义）"):
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    cycle.queueOpenResult(accepted = true, status = 101)
    cycle.uplink.offer(frame(0x03))
    val head = cycle.nextUplinkForPump()
    assert(
      head.isInstanceOf[PortalTunnelBridge.WsCycle.UplinkItem.OpenResult],
      s"open_result 必须仍是本周期第一件，实际：$head"
    )
    val only = cycle.uplink.peek()
    assertEquals(cycle.nextUplinkForPump(), only)

  // ── #5848 批 1（2026-12-22）：bulk 队头不挡小件（分片间穿插） ────────────

  /** bulk 件（raw 载荷 > UplinkSmallFrameBytes，生产同构：一条大页 / 大文件载荷）。 */
  private def bulkItem(rid: String = UuidLanes): PortalTunnelBridge.WsCycle.UplinkItem.Frame =
    PortalTunnelBridge.WsCycle.UplinkItem.Frame(
      WsFrame(rid, "text", new Array[Byte](PortalTunnelBridge.UplinkSmallFrameBytes + 1), fin = true)
    )

  private def kindOf(item: PortalTunnelBridge.WsCycle.UplinkItem): String = item match
    case null => "empty"
    case f: PortalTunnelBridge.WsCycle.UplinkItem.Frame =>
      if f.frame.data.length > PortalTunnelBridge.UplinkSmallFrameBytes then "bulk" else s"small(${f.frame.data(0)})"
    case _: PortalTunnelBridge.WsCycle.UplinkItem.RelayClose => "close"
    case other => s"other(${other.getClass.getSimpleName})"

  test("#5848 L7 bulk 队头不挡小件：sub-4KiB 增量穿插先行，插队额度（8）用尽即放行 bulk"):
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    cycle.uplink.offer(bulkItem())
    (1 to 20).foreach(i => cycle.uplink.offer(frame(i))) // 20 件 1B 小件排在 bulk 之后
    val kinds = List.fill(30)(cycle.nextUplinkForPump()).map(kindOf)
    assertEquals(kinds.take(8).map(_.take(5)), List.fill(8)("small"), "前 8 件：小件全部越过 bulk 队头先行")
    assertEquals(kinds.take(8), (1 to 8).map(i => s"small($i)").toList, "越队小件彼此保序")
    assertEquals(kinds(8), "bulk", "第 9 件：插队额度（8）用尽 ⇒ bulk 放行（防饿死，ControlGrantCap 同族口径）")
    assertEquals(kinds.slice(9, 21), (9 to 20).map(i => s"small($i)").toList, "bulk 放行后剩余小件按序出线")
    assertEquals(kinds.drop(21), List.fill(9)("empty"), "21 件全部出线后取件返回 null")
    assertEquals(cycle.uplink.size(), 0, "数据队列必须排空")

  test("#5848 L7b 无小件时 bulk 直出：零重排，bulk 之间保序"):
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    val b1 = bulkItem()
    val b2 = bulkItem()
    cycle.uplink.offer(b1)
    cycle.uplink.offer(b2)
    assertEquals(cycle.nextUplinkForPump(), b1, "队列里没有小件 ⇒ 队头 bulk 原样直出")
    assertEquals(cycle.nextUplinkForPump(), b2, "bulk 之间保序")
    assertEquals(cycle.nextUplinkForPump(), null)

  test("#5848 L7c 插队不越 relay_close：数据排空前关闭帧仍不出线"):
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    cycle.uplink.offer(bulkItem())
    (1 to 10).foreach(i => cycle.uplink.offer(frame(i)))
    cycle.offerControl(PortalTunnelBridge.WsCycle.UplinkItem.RelayClose(1000, "bye"))
    val kinds = List.fill(12)(cycle.nextUplinkForPump()).map(kindOf)
    assertEquals(
      kinds,
      (1 to 8).map(i => s"small($i)").toList ++ List("bulk") ++
        (9 to 10).map(i => s"small($i)").toList ++ List("close"),
      "小件穿插之后数据仍必须先于 relay_close 排空（L4 纪律在插队下不变）"
    )

  // ── #5848 批 4（2026-12-22）：增量合并 / 丢旧留新 / token 增量不落死信 ────

  /** 生产同构的 agentThinking 增量件（AgentStreamPipelines 形状：type/agentId/delta）。 */
  private def deltaItem(
    agentId: String,
    delta: String,
    rid: String = UuidLanes
  ): PortalTunnelBridge.WsCycle.UplinkItem.Frame =
    PortalTunnelBridge.WsCycle.UplinkItem.Frame(
      WsFrame(
        rid,
        "text",
        s"""{"type":"agentThinking","agentId":"$agentId","delta":"$delta"}""".getBytes(UTF_8),
        fin = true
      )
    )

  private def payloadOf(item: PortalTunnelBridge.WsCycle.UplinkItem): String = item match
    case f: PortalTunnelBridge.WsCycle.UplinkItem.Frame => new String(f.frame.data, UTF_8)
    case other => s"<${other.getClass.getSimpleName}>"

  test("#5848 D0 增量流键与合并纯函数：agentThinking→agentId；不同流/不同形/非字符串 delta 不并"):
    import PortalTunnelBridge.WsCycle.{deltaStreamKeyOf, mergeDeltaFrames}
    val a = """{"type":"agentThinking","agentId":"w1","delta":"ab"}""".getBytes(UTF_8)
    val a2 = """{"type":"agentThinking","agentId":"w1","delta":"cd"}""".getBytes(UTF_8)
    val otherAgent = """{"type":"agentThinking","agentId":"w2","delta":"cd"}""".getBytes(UTF_8)
    val otherShape = """{"type":"agentThinking","agentId":"w1","block":2,"delta":"cd"}""".getBytes(UTF_8)
    val notString = """{"type":"agentThinking","agentId":"w1","delta":3}""".getBytes(UTF_8)
    val thinking = """{"type":"thinkingDelta","sessionId":"s1","delta":"xy"}""".getBytes(UTF_8)
    val plain = """{"type":"injected","text":"hi"}""".getBytes(UTF_8)

    assertEquals(deltaStreamKeyOf(a), Some("agentThinking:w1"))
    assertEquals(deltaStreamKeyOf(thinking), Some("thinkingDelta:s1"))
    assertEquals(deltaStreamKeyOf(plain), None, "非增量帧 = None")
    assertEquals(deltaStreamKeyOf("""{"type":"agentThinking"}""".getBytes(UTF_8)), None, "键缺失 = None")
    assertEquals(deltaStreamKeyOf(new Array[Byte](PortalTunnelBridge.UplinkSmallFrameBytes + 1)), None, "超小件阈值 = None")

    assertEquals(
      mergeDeltaFrames(a, a2).map(b => new String(b, UTF_8)),
      Some("""{"type":"agentThinking","agentId":"w1","delta":"abcd"}""")
    )
    assertEquals(mergeDeltaFrames(a, otherAgent), None, "不同 agent 不并")
    assertEquals(mergeDeltaFrames(a, otherShape), None, "字段集不同（不同 thinking 块）不并")
    assertEquals(mergeDeltaFrames(a, notString), None, "delta 非字符串不并")

  test("#5848 D1 队尾同流增量合并：连续同 agent 增量并成一帧（队列不增，零语义损失）"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "ab"))
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "cd"))
    assertEquals(cycle.uplink.size(), 1, "合并后队列不增")
    val head = cycle.nextUplinkForPump()
    assert(payloadOf(head).contains(""""delta":"abcd""""), s"两段 delta 必须拼接进一帧：${payloadOf(head)}")

  test("#5848 D2 不同 agent 的增量不合并（保守回退正常入队）"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "ab"))
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w2", "cd"))
    assertEquals(cycle.uplink.size(), 2, "不同流键 = 不合并，两件都保")

  test("#5848 D3 队列 >50% 丢旧留新：同流键陈旧增量被摘除，最新一件直进"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    (1 to 33).foreach(i => cycle.uplink.offer(deltaItem("w1", s"old$i"))) // 33/64 = >50%
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "NEW"))
    assertEquals(cycle.uplink.size(), 1, "33 件陈旧增量全部被摘除，只留最新")
    assert(payloadOf(cycle.uplink.peek()).contains(""""delta":"NEW""""), s"留下的必须是新件：${payloadOf(cycle.uplink.peek())}")

  test("#5848 D4 队列恰在 50% 不丢旧：走队尾合并（零损失），丢旧只在严格 >50% 触发"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    (1 to 32).foreach(i => cycle.uplink.offer(deltaItem("w1", s"old$i"))) // 32/64 = 恰 50%
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "NEW"))
    assertEquals(cycle.uplink.size(), 32, "未过压 ⇒ 不丢旧（一件不少）")
    val drained = List.fill(32)(cycle.nextUplinkForPump()).map(payloadOf)
    assert(
      drained.last.contains(""""delta":"old32NEW""""),
      s"新增量与队尾合并（coalesced 机制，零损失）：${drained.last}"
    )

  test("#5848 D5 满队列上等待超预算的增量：直接丢弃、不落死信（token 增量不该死信）"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes)
    bridge.wsCycles.put(UuidLanes, cycle) // 注册 = 活周期
    (0 until Slots).foreach(_ => cycle.uplink.offer(frame(0x11))) // 非增量填满 64 槽
    val before = PortalRelayMetrics.uplinkDeltaDroppedCount
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "X"), waitBudgetMs = 50, nowNanos = () => System.nanoTime())
    assertEquals(cycle.uplink.size(), Slots, "满队列保持原样")
    assert(
      PortalRelayMetrics.uplinkDeltaDroppedCount > before,
      "超预算增量必须计入 deltaDropped 读数"
    )
    PortalUplinkDeadLetter.pending.map(entries => assert(entries.isEmpty, s"token 增量绝不落死信：$entries"))

  test("#5848 D6 死周期上的增量：直接丢弃、不落死信"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes) // 不注册 = 周期已死
    (0 until Slots).foreach(_ => cycle.uplink.offer(frame(0x11)))
    bridge.offerUplinkAwaitCapacity(cycle, deltaItem("w1", "X"), waitBudgetMs = 50, nowNanos = () => System.nanoTime())
    assertEquals(cycle.uplink.size(), Slots)
    PortalUplinkDeadLetter.pending.map(entries => assert(entries.isEmpty, s"死周期的增量重放毫无价值：$entries"))

  // ── L6：周期已死也不把控制件挤进死信 ────────────────────────────────────

  test("L6 数据队列满 + 周期已死：控制件照样入队（不入死信）"):
    val bridge = mkBridge(new FakeWebSocket)
    val cycle = new PortalTunnelBridge.WsCycle(UuidLanes) // 不注册 = 周期已死
    (0 until Slots).foreach(_ => cycle.uplink.offer(frame(0x11)))
    val close = PortalTunnelBridge.WsCycle.UplinkItem.RelayClose(1000, "bye")
    bridge.offerUplinkAwaitCapacity(cycle, close) // 死亡周期 + 满队列：修前这里直接死信
    for
      entries <- PortalUplinkDeadLetter.pending
      _ = assertEquals(cycle.alarm.strikeCount, 0L, "控制件不进容量等待 ⇒ 不报警")
      _ = assert(entries.isEmpty, s"控制件不落死信（它已在独立队列里排队待发）：$entries")
    yield ()

  // ── L3：控制节拍窗口 ─────────────────────────────────────────────────────

  test("L3 控制面过旧：数据帧让出位置一个窗口，控制帧先出线"):
    val fake = new FakeWebSocket
    val sender = new RelayFrameSender(fake)
    val run =
      for
        // 数据帧先起跑；控制面自 sender 诞生起从未出线 ⇒ staleness 成立
        dataFiber <- sender.send(BulkFrame).start
        _ <- IO.sleep(20.millis)
        _ <- sender.sendControl(PongFrame)
        _ <- dataFiber.join
        order <- IO(fake.sent.toArray(Array.empty[String]).toList)
        idxPong = order.indexOf(PongFrame)
        idxBulk = order.indexWhere(_.startsWith("""{"type":"body_frame""""))
        _ = assert(idxPong >= 0 && idxBulk >= 0, s"两帧都必须到线上：$order")
        _ = assert(
          idxPong < idxBulk,
          s"控制帧必须越过数据帧出线（L3 红：修前数据帧抢先占位，pong 排在它后面）：$order"
        )
      yield ()
    run
