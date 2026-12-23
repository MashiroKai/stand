package nebflow.neblink

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import munit.CatsEffectSuite
import nebflow.neblink.core.*
import nebflow.neblink.portal.*
import nebflow.neblink.portal.PortalWireCodec.*
import nebflow.shared.{LagScorecard, PathUtil}
import org.http4s.HttpApp

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files
import java.util.concurrent.ConcurrentLinkedQueue

import scala.concurrent.duration.*

/**
 * 台账 #949（portal 上行背压）三件套的钉子：
 *
 *  - 面一·同因限频：同一 requestId 的「inbox full」WARN 首条 + 每 32 事件一条，
 *    恢复（状态变化）即报——根治「一行×每秒」刷屏；
 *  - 面二·排队等容量：inbox 满不再丢件——拍退避等容量（翻倍封顶，零墙钟），
 *    周期死亡件进持久死信区（dataRoot 下，带来源与 requestId）；
 *  - 面二·死信两态迁移：落盘 →（relay 恢复）按序补投 → 成功出队 / 失败留盘；
 *    teardown 收尾残件同样全量落盘。
 */
class PortalUplinkBackpressureSpec extends CatsEffectSuite:

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("nb-uplink-bp-spec")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  // ── harness（PortalTunnelBridgeSpec 同款最小桩） ─────────────────────────

  private final class FakeWebSocket extends java.net.http.WebSocket:
    val sent = new ConcurrentLinkedQueue[String]()
    @volatile var aborted = false

    private def done: java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      java.util.concurrent.CompletableFuture.completedFuture(this)

    override def sendText(
      data: CharSequence,
      last: Boolean
    ): java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      sent.add(data.toString); done

    override def sendBinary(
      data: java.nio.ByteBuffer,
      last: Boolean
    ): java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      done

    override def sendClose(code: Int, reason: String): java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      done
    override def request(n: Long): Unit = ()

    override def sendPing(data: java.nio.ByteBuffer): java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      done

    override def sendPong(data: java.nio.ByteBuffer): java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      done
    override def getSubprotocol: String = ""
    override def isOutputClosed: Boolean = false
    override def isInputClosed: Boolean = false
    override def abort(): Unit = aborted = true

  end FakeWebSocket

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

  // 传过 PortalWireCodec 的 requestId 必须是 wire 合法 UUID（jsonUuid 白名单：
  // v1-5 / [89ab] variant）——需要 decode 回读断言的用例一律用这些。
  private val UuidDead = "00000000-0000-4000-8000-000000000007"
  private val UuidT1 = "00000000-0000-4000-8000-0000000000d1"
  private val UuidT2 = "00000000-0000-4000-8000-0000000000d2"
  private val UuidRe = "00000000-0000-4000-8000-000000000009"
  private val UuidTimeout = "00000000-0000-4000-8000-00000000000a"

  // Inbox depth follows the production constant (ledger #949 §2 face-③: tuned
  // 128→64) — specs never hardcode it, so a future retune can't rot assertions.
  private val Slots = PortalTunnelBridge.WsQueueSlots

  private def frame(b: Int, rid: String = "rid"): PortalTunnelBridge.WsCycle.UplinkItem.Frame =
    PortalTunnelBridge.WsCycle.UplinkItem.Frame(WsFrame(rid, "text", Array(b.toByte), fin = true))

  private def waitUntil(timeout: FiniteDuration)(cond: IO[Boolean]): IO[Boolean] =
    IO.monotonic.flatMap { start =>
      def loop: IO[Boolean] =
        cond.flatMap { ok =>
          if ok then IO.pure(true)
          else
            IO.monotonic.flatMap { now =>
              if now - start > timeout then IO.pure(false) else IO.sleep(50.millis) *> loop
            }
        }
      loop
    }

  // ── 面一：同因限频（作者 2026-12-14 20:15 令：限速合并，保留首条 + 计数 + 恢复行） ──

  test("面一: 计数跨回合累计——首条即报、中间静默计数、第32条再报；短回合不再各报一条"):
    val alarm = new UplinkFullAlarm("req-1")
    // 第 1 条：即报
    val first = alarm.strike(depth = Slots, capacity = Slots, itemBytes = 4096)
    assert(first.isDefined, "first strike must log")
    assert(clue(first.get).contains("strike=1"))
    assert(clue(first.get).contains("QUEUED, NOT dropped"), "the line must say the item is queued, not dropped")
    // 第 2..31 条：限频吞掉
    (2 to 31).foreach { n =>
      val l = alarm.strike(Slots, Slots, 4096)
      assert(l.isEmpty, s"strike #$n must be suppressed")
    }
    assertEquals(alarm.strikeCount, 31L)
    assertEquals(alarm.totalStrikeCount, 31L)
    // 第 32 条：再报一条，欠账读数 = 自上次报出以来吞掉的 30 条
    val at32 = alarm.strike(Slots, Slots, 4096)
    assert(clue(at32).isDefined, "strike #32 must log")
    assert(clue(at32.get).contains("strike=32"))
    assert(clue(at32.get).contains("suppressed=30"), "the compression reading must be carried")
    // 恢复：报过 WARN ⇒ 恢复行配平出现
    val rec = alarm.recovered()
    assert(clue(rec).isDefined, "recovery after a reported episode must log")
    assert(clue(rec.get).contains("32 full strikes"))
    assert(clue(rec.get).contains("suppressed=0"))
    assert(clue(rec.get).contains("totalStrikes=32"))
    // 修前病根（2026-12-14 实测 4746 行）：每个短回合都算「首条」⇒ 每回合一条。
    // 修后计数跨回合累计 ⇒ 第 33 条起继续静默，不再按回合报。
    (33 to 63).foreach { n =>
      val l = alarm.strike(Slots / 2, Slots, 1)
      assert(l.isEmpty, s"strike #$n must be suppressed (cumulative counting, not per episode)")
    }
    assertEquals(alarm.episodeCount, 2L, "the short episode is still COUNTED (readouts stay truthful)")
    val at64 = alarm.strike(Slots / 2, Slots, 1)
    assert(clue(at64).isDefined, "strike #64 must log")
    assert(clue(at64.get).contains("suppressed=31"))
    // 33..63 这 31 发都落在**同一个**满态回合里（中间没有恢复）⇒ episode 仍是 2，
    // 但事件数照涨：报出行必须带上这 31 条欠账。
    assert(clue(at64.get).contains("episode=2"))
    assert(clue(at64.get).contains("recoveries=1"))

  test("面一: 短回合（1 strike 即恢复）只累计恢复计数，不再每回合刷一条"):
    val alarm = new UplinkFullAlarm("req-short")
    // 第 1 回合：首条即报 + 恢复行
    assert(alarm.strike(Slots, Slots, 1).isDefined)
    assert(alarm.recovered().isDefined)
    // 之后 30 个「打满即腾位」的来回：一条都不许再报（修前 = 31 条 WARN + 31 条恢复）
    val emitted = (2 to 31).flatMap { _ =>
      alarm.strike(Slots, Slots, 1) ++ alarm.recovered()
    }
    assertEquals(emitted.toList, List.empty[String], s"coalesced episodes must stay silent, got=$emitted")
    assertEquals(alarm.episodeCount, 31L)
    // 下一发被报出的行必须把被吞掉的回合数交代清楚
    val next = alarm.strike(Slots, Slots, 1)
    assert(clue(next).isDefined)
    assert(clue(next.get).contains("strike=32"))
    assert(clue(next.get).contains("suppressed=30"))

  test("面一: 无满态时 recovered 静默（不刷无事件恢复行）"):
    val alarm = new UplinkFullAlarm("req-2")
    assert(alarm.recovered().isEmpty, "recovery without any full strike must not log")

  // ── 面二：拍退避（翻倍封顶，零墙钟） ─────────────────────────────────────

  test("面二: 拍退避按轮翻倍、封顶 16 拍（400ms），无任何放弃语义"):
    assertEquals(UplinkBackoff.beatsFor(1), 1)
    assertEquals(UplinkBackoff.beatsFor(2), 2)
    assertEquals(UplinkBackoff.beatsFor(3), 4)
    assertEquals(UplinkBackoff.beatsFor(4), 8)
    assertEquals(UplinkBackoff.beatsFor(5), 16)
    assertEquals(UplinkBackoff.beatsFor(6), 16, "cap holds from round 6 on")
    assertEquals(UplinkBackoff.beatsFor(1000), 16)
    assertEquals(UplinkBackoff.parkMillisFor(6), 16L * UplinkBackoff.BaseBeatMillis)

  // ── 面二：inbox full 排队等容量（不丢件） ────────────────────────────────

  test("面二: 排队容量有界（64 槽）——满态深度读数与容量常量一致"):
    assertEquals(Slots, 64, "生产 inbox 深度 = 64（ledger #949 §2 face-③ 定的值）")
    assertEquals(PortalTunnelBridge.UplinkControlSlots, 16, "控制件独立队列深度")

  test("面二: 等待上限——队列持续满时到点明确失败（死信 source=uplink-wait-timeout），不死等"):
    val fake = new FakeWebSocket
    val bridge = mkBridge(fake)
    val cycle = new PortalTunnelBridge.WsCycle(UuidTimeout)
    bridge.wsCycles.put(UuidTimeout, cycle) // 活周期：死亡分支不会抢到
    (0 until Slots).foreach(i => cycle.uplink.offer(frame(i, UuidTimeout)))
    // 假时钟：每次读数前进 1ms ⇒ 2ms 预算在一次停等后即到点（零额外 sleep）
    var t = 0L
    val clock = () =>
      t += 1000000L
      t
    val before = PortalRelayMetrics.uplinkWaitTimeoutCount
    for
      _ <- IO.blocking(
        bridge.offerUplinkAwaitCapacity(cycle, frame(0x11, UuidTimeout), waitBudgetMs = 2L, nowNanos = clock)
      )
      _ = assertEquals(cycle.uplink.size(), Slots, "超时后队列不得被改动（原件一件不丢，新件不入队）")
      entries <- PortalUplinkDeadLetter.pending
      _ = assertEquals(entries.size, 1, s"超时件必须落死信区（at-least-once），实际=${entries.map(_.source)}")
      e = entries.head
      _ = assertEquals(e.source, PortalUplinkDeadLetter.SourceWaitTimeout)
      _ = assertEquals(e.requestId, UuidTimeout)
      _ = assertEquals(e.kind, "ws_frame")
      _ = assert(clue(e.reason).contains("explicit failure"), "死信原因必须写明「明确失败」而非静默丢弃")
      _ = assertEquals(
        PortalRelayMetrics.uplinkWaitTimeoutCount - before,
        1L,
        "超时计数必须可观测（snapshotSummary 的 waitTimeouts=）"
      )
      // 帧原文可回放（没有因为超时而变形）
      decoded = PortalWireCodec.decode(e.frameText)
      _ = assert(decoded.isRight, s"超时件必须仍可回放，实际=$decoded")
    yield ()
    end for

  test("面二: 预算充足时照旧等到容量（上限只管「无限等」，不提前放弃）"):
    Dispatcher.parallel[IO].use { _ =>
      val fake = new FakeWebSocket
      val bridge = mkBridge(fake)
      for
        cycle <- IO(new PortalTunnelBridge.WsCycle(UuidTimeout))
        _ = bridge.wsCycles.put(UuidTimeout, cycle)
        _ = (0 until Slots).foreach(i => cycle.uplink.offer(frame(i, UuidTimeout)))
        worker <- IO
          .blocking(
            bridge.offerUplinkAwaitCapacity(
              cycle,
              frame(0x22, UuidTimeout),
              waitBudgetMs = 30000L,
              nowNanos = () => System.nanoTime()
            )
          )
          .start
        _ <- IO.sleep(100.millis)
        midway <- IO(cycle.uplink.size())
        _ = assertEquals(midway, Slots, "预算内仍在等，不丢也不提前死信")
        _ = cycle.uplink.poll()
        done <- waitUntil(10.seconds)(worker.join.attempt.map(_.isRight))
        _ = assert(done, "腾位后必须落地")
        dead <- PortalUplinkDeadLetter.pending
        _ = assertEquals(dead, Nil, "正常等待不得留下死信")
      yield ()
      end for
    }

  test("面二: inboxFull 读数 = 受影响帧数（多拍等待只记一次；coalesced 帧不计）"):
    Dispatcher.parallel[IO].use { _ =>
      val fake = new FakeWebSocket
      val bridge = mkBridge(fake)
      val rid = "00000000-0000-4000-8000-00000000000b"
      val rid3 = "00000000-0000-4000-8000-00000000000c"
      val before = LagScorecard.current.inboxFullTotal
      for
        cycle <- IO(new PortalTunnelBridge.WsCycle(rid))
        _ = bridge.wsCycles.put(rid, cycle)
        _ = (0 until Slots).foreach(i => cycle.uplink.offer(frame(i, rid)))
        // 假时钟恒 0 ⇒ 永不到预算；满态下按拍退避多轮后才腾位
        worker <- IO
          .blocking(
            bridge.offerUplinkAwaitCapacity(cycle, frame(0x33, rid), waitBudgetMs = 30000L, nowNanos = () => 0L)
          )
          .start
        _ <- IO.sleep(220.millis)
        beatsMidway <- IO(cycle.alarm.strikeCount)
        _ = assert(beatsMidway >= 2L, s"expected several backoff beats while full, got $beatsMidway")
        _ = cycle.uplink.poll()
        done <- waitUntil(10.seconds)(worker.join.attempt.map(_.isRight))
        _ = assert(done, "waiter must land once a slot frees")
        afterOne <- IO(LagScorecard.current.inboxFullTotal)
        _ = assertEquals(
          afterOne - before,
          1L,
          "multi-beat wait for ONE frame must record inboxFull exactly once (beats are tracked separately)"
        )
        // 第二帧同样等容量再成功：再 +1 ⇒ 读数即受影响帧数
        _ = (0 until Slots).foreach(i => cycle.uplink.offer(frame(i + 1, rid)))
        worker2 <- IO
          .blocking(
            bridge.offerUplinkAwaitCapacity(cycle, frame(0x44, rid), waitBudgetMs = 30000L, nowNanos = () => 0L)
          )
          .start
        _ <- IO.sleep(120.millis)
        _ = cycle.uplink.poll()
        done2 <- waitUntil(10.seconds)(worker2.join.attempt.map(_.isRight))
        _ = assert(done2, "second waiter must land once a slot frees")
        afterTwo <- IO(LagScorecard.current.inboxFullTotal)
        _ = assertEquals(afterTwo - before, 2L, "two affected frames ⇒ two inboxFull records")
        // 队尾同内容帧被 coalesce：不进等待回合，不计 inboxFull
        cycle3 <- IO(new PortalTunnelBridge.WsCycle(rid3))
        _ = bridge.wsCycles.put(rid3, cycle3)
        _ = (0 until Slots - 1).foreach(i => cycle3.uplink.offer(frame(i, rid3)))
        _ = cycle3.uplink.offer(frame(0x33, rid3))
        _ = bridge.offerUplinkAwaitCapacity(cycle3, frame(0x33, rid3), waitBudgetMs = 2L, nowNanos = () => 0L)
        afterCoalesce <- IO(LagScorecard.current.inboxFullTotal)
        _ = assertEquals(afterCoalesce - before, 2L, "coalesced duplicate is not an affected frame")
      yield ()
    }

  test("面二: 满队列时件排队等容量——pump 腾位后入队，零丢件零死信"):
    Dispatcher.parallel[IO].use { _ =>
      val fake = new FakeWebSocket
      val bridge = mkBridge(fake)
      for
        cycle <- IO(new PortalTunnelBridge.WsCycle("wait-capacity"))
        _ = bridge.wsCycles.put("wait-capacity", cycle) // 注册 = 活周期
        _ = (0 until Slots).foreach(i => cycle.uplink.offer(frame(i))) // 填满
        // 后台驱动：满了 → 拍退避等待（不丢）
        worker <- IO
          .blocking(
            bridge.offerUplinkAwaitCapacity(cycle, frame(0xaa))
          )
          .start
        _ <- IO.sleep(100.millis)
        early <- IO(cycle.uplink.size())
        _ = assertEquals(early, Slots, "while full, the item must NOT be enqueued NOR dropped")
        deadEarly <- PortalUplinkDeadLetter.pending
        _ = assertEquals(deadEarly, Nil, "a live cycle must never dead-letter")
        // 模拟 pump 腾一位
        _ = cycle.uplink.poll()
        done <- waitUntil(10.seconds)(worker.join.attempt.map(_.isRight))
        _ = assert(done, "the waiter must land the item once capacity appears")
        landed <- IO(cycle.uplink.size())
        _ = assertEquals(landed, Slots, "the item must be QUEUED once capacity appeared (never dropped)")
        // FIFO 保持：抽干队列，最后一件必须是等容量进来的 0xAA（poll 序 == 入队序）
        drained <- IO(List.fill(Slots + 1)(Option(cycle.uplink.poll())))
        _ = assert(drained.take(Slots).forall(_.isDefined), s"queue must hold exactly $Slots items")
        _ = assert(drained(Slots).isEmpty, s"queue must be empty after $Slots polls")
        lastByte = drained(Slots - 1).collect { case PortalTunnelBridge.WsCycle.UplinkItem.Frame(f) => f.data(0) }
        _ = assertEquals(lastByte, Some(0xaa.toByte), "the waited item must keep FIFO order (offered last)")
        deadAfter <- PortalUplinkDeadLetter.pending
        _ = assertEquals(deadAfter, Nil)
      yield ()
      end for
    }

  test("面二: 等容量期间周期死亡——件进持久死信区（带来源与 requestId），不入队"):
    val fake = new FakeWebSocket
    val bridge = mkBridge(fake)
    val cycle = new PortalTunnelBridge.WsCycle(UuidDead) // 从不注册 = 已死
    (0 until Slots).foreach(i => cycle.uplink.offer(frame(i, UuidDead)))
    for
      _ <- IO.blocking(bridge.offerUplinkAwaitCapacity(cycle, frame(0x07, UuidDead))) // 死亡分支：同步返回，不等待
      _ = assertEquals(cycle.uplink.size(), Slots, "the dead cycle's queue must be untouched")
      entries <- PortalUplinkDeadLetter.pending
      _ = assert(entries.size == 1, s"exactly one dead letter, got ${entries.map(e => (e.requestId, e.kind))}")
      e = entries.head
      _ = assertEquals(e.requestId, UuidDead)
      _ = assertEquals(e.source, PortalUplinkDeadLetter.SourceWaitCycleDeath)
      _ = assertEquals(e.kind, "ws_frame")
      _ = assertEquals(e.bytes, 1L)
      // 帧原文可回放：解码回来即原帧（wire 合法 UUID，round-trip 完整）
      decoded = PortalWireCodec.decode(e.frameText)
      _ = decoded match
        case Right(WsFrame(rid2, kind2, data2, fin2)) =>
          assertEquals(rid2, UuidDead)
          assertEquals(kind2, "text")
          assertEquals(data2.toList, List(0x07.toByte))
          assert(fin2)
        case other => fail(s"dead-letter frameText must decode to the original ws_frame, got $other")
    yield ()
    end for

  // ── 面二：teardown 收尾残件全量死信 ──────────────────────────────────────

  test("面二: teardown 收尾——两个周期残件全量落盘、按队序保序、来源=teardown"):
    val fake = new FakeWebSocket
    val bridge = mkBridge(fake)
    for
      c1 <- IO(new PortalTunnelBridge.WsCycle(UuidT1))
      c2 <- IO(new PortalTunnelBridge.WsCycle(UuidT2))
      _ = bridge.wsCycles.put(UuidT1, c1)
      _ = bridge.wsCycles.put(UuidT2, c2)
      _ = c1.local = fake
      _ = c2.local = fake
      _ =
        c1.uplink.offer(frame(1, UuidT1)); c1.uplink.offer(frame(2, UuidT1))
      _ = c2.uplink.offer(frame(3, UuidT2))
      _ <- bridge.teardown()
      entries <- PortalUplinkDeadLetter.pending
      // 2026-12-23 丢帧口批：3 件残件 + 每个被拆周期恰补一条 relay_close 显式终态
      // （两周期均无 close 族件 ⇒ 各 +1）＝ 5。
      _ = assertEquals(
        entries.size,
        5,
        s"3 residual items + 1 relay_close terminal per torn-down cycle expected, got ${entries
            .map(e => (e.requestId, e.kind))}"
      )
      _ = assert(entries.forall(_.source == PortalUplinkDeadLetter.SourceTeardown))
      _ = assert(entries.forall(e => e.requestId == UuidT1 || e.requestId == UuidT2))
      terminals = entries.filter(_.kind == "relay_close")
      _ = assertEquals(
        terminals.map(_.requestId).sorted,
        List(UuidT1, UuidT2).sorted,
        "each torn-down cycle gets exactly one relay_close terminal"
      )
      _ = assert(
        terminals.forall(e => e.bytes == 0L && e.frameText.contains("1001")),
        "terminal = code 1001 going away"
      )
      // 每周期内部保序（poll 序 == 死信文件序）；relay_close 终态解码为 WsClose，
      // 不混入下方 WsFrame 序断言
      c1Bytes = entries.filter(_.requestId == UuidT1).flatMap { e =>
        PortalWireCodec.decode(e.frameText).toOption.collect { case WsFrame(_, _, data, _) => data(0) }
      }
      _ = assertEquals(c1Bytes.toList, List(1.toByte, 2.toByte), "per-cycle FIFO must survive the dead letter")
      _ = assert(bridge.wsCycles.isEmpty, "cycles leave the registry at teardown")
    yield ()
    end for

  // ── 面二：死信两态迁移（落盘 → 补投出队 / 失败留盘） ─────────────────────

  test("面二: 死信迁移——补投成功出队（文件消失）；失败留盘（attempts 读数升）"):
    for
      _ <- IO(
        PortalUplinkDeadLetter.enqueueSync(
          "req-A",
          PortalUplinkDeadLetter.SourceTeardown,
          "ws_frame",
          """{"type":"ws_frame"}""",
          9L,
          "unit"
        )
      )
      _ <- IO(
        PortalUplinkDeadLetter.enqueueSync(
          "req-B",
          PortalUplinkDeadLetter.SourceTeardown,
          "relay_close",
          """{"type":"ws_close"}""",
          0L,
          "unit"
        )
      )
      first <- PortalUplinkDeadLetter.pending
      _ = assertEquals(first.map(_.requestId).sorted, List("req-A", "req-B"))
      // 成功腿：全出队
      ok <- PortalUplinkDeadLetter.drain(_ => IO.unit)
      _ = assertEquals(ok.replayed.size, 2)
      _ = assertEquals(ok.kept, Nil)
      after <- PortalUplinkDeadLetter.pending
      _ = assertEquals(after, Nil, "delivered entries must leave the disk")
      // 失败腿：留盘 + attempts 读数
      _ <- IO(
        PortalUplinkDeadLetter.enqueueSync(
          "req-C",
          PortalUplinkDeadLetter.SourceTeardown,
          "ws_frame",
          """{"type":"ws_frame"}""",
          1L,
          "unit"
        )
      )
      fail <- PortalUplinkDeadLetter.drain(_ => IO.raiseError(new java.io.IOException("relay down")))
      _ = assertEquals(fail.replayed, Nil)
      _ = assertEquals(fail.kept.size, 1, "the failed entry must be reported kept")
      kept <- PortalUplinkDeadLetter.pending
      _ = assertEquals(kept.map(_.requestId), List("req-C"), "failed entries stay on disk")
      _ = assertEquals(kept.headOption.map(_.attempts), Some(1), "attempts is a pure reading, bumped per try")
    yield ()

  test("面二: 补投严格按入队序（文件名序 == poll 序）"):
    for
      entries <- IO {
        (1 to 5).map { i =>
          PortalUplinkDeadLetter.enqueueSync(
            "req-order",
            PortalUplinkDeadLetter.SourceTeardown,
            "ws_frame",
            s"""{"i":$i}""",
            i.toLong,
            "unit"
          )
          i
        }.toList
      }
      _ = assertEquals(entries, List(1, 2, 3, 4, 5))
      seen <- IO(new ConcurrentLinkedQueue[Long]())
      rep <- PortalUplinkDeadLetter.drain(e => IO(seen.add(e.bytes)).void)
      _ = assertEquals(rep.replayed.size, 5)
      order <- IO { var acc = List.empty[Long]; seen.forEach(b => acc = acc :+ b); acc }
      _ = assertEquals(order, List(1L, 2L, 3L, 4L, 5L), "replay must follow enqueue order")
      after <- PortalUplinkDeadLetter.pending
      _ = assertEquals(after, Nil)
    yield ()

  test("面二: bridge.replayDeadLetters 经当前连接 sender 补投并出队"):
    val fake = new FakeWebSocket
    val bridge = mkBridge(fake)
    for
      _ <- IO(
        PortalUplinkDeadLetter.enqueueSync(
          UuidRe,
          PortalUplinkDeadLetter.SourceWaitCycleDeath,
          "ws_frame",
          // wire 面数据是 base64——断言走 decode round-trip，不做原文 contains
          PortalWireCodec.encode(WsFrame(UuidRe, "text", "replay-me".getBytes(UTF_8), fin = true)),
          9L,
          "unit"
        )
      )
      _ <- bridge.replayDeadLetters
      sent = fake.sent.toArray().toList.map(_.toString)
      replayedOk = sent.exists { t =>
        PortalWireCodec.decode(t) match
          case Right(WsFrame(rid2, kind2, data2, fin2)) =>
            rid2 == UuidRe && kind2 == "text" && data2.toList == "replay-me".getBytes(UTF_8).toList && fin2
          case _ => false
      }
      _ = assert(replayedOk, s"the frame text must go out through the sender (decode round-trip), sent=$sent")
      after <- PortalUplinkDeadLetter.pending
      _ = assertEquals(after, Nil, "replayed entries leave the disk")
    yield ()

    end for

  test("面二: 空死信区补投是 no-op"):
    val fake = new FakeWebSocket
    val bridge = mkBridge(fake)
    for
      _ <- bridge.replayDeadLetters
      sent = fake.sent.toArray().toList
      _ = assertEquals(sent.size, 0, "empty dead letter must not touch the wire")
    yield ()

  test("面二: 同帧双写去重（enqueue 与 drain 均不重复补投）"):
    val dupFrame = """{"type":"ws_frame","requestId":"r-dup","data":"same"}"""
    for
      _ <- IO {
        PortalUplinkDeadLetter.enqueueSync(
          "r-dup",
          PortalUplinkDeadLetter.SourceWaitCycleDeath,
          "ws_frame",
          dupFrame,
          42L,
          "wait-death"
        )
        PortalUplinkDeadLetter.enqueueSync(
          "r-dup",
          PortalUplinkDeadLetter.SourceTeardown,
          "ws_frame",
          dupFrame,
          42L,
          "teardown"
        )
      }
      pendingBefore <- PortalUplinkDeadLetter.pending
      _ = assertEquals(pendingBefore.size, 1, "duplicate frameText must be deduplicated on enqueue")
      seen <- IO(new ConcurrentLinkedQueue[String]())
      rep <- PortalUplinkDeadLetter.drain(e => IO(seen.add(e.frameText)).void)
      _ = assertEquals(rep.replayed.size, 1)
      _ = assertEquals(seen.size(), 1)
      after <- PortalUplinkDeadLetter.pending
      _ = assertEquals(after, Nil)
    yield ()

  test("面二: 单连接死信重放配额（条数上限 + 字节上限），超额留盘待下次连接"):
    assertEquals(PortalTunnelBridge.DeadLetterReplayMaxEntriesPerConn, 20)
    assertEquals(PortalTunnelBridge.DeadLetterReplayMaxBytesPerConn, 64L * 1024L)
    for
      _ <- IO {
        (1 to 25).foreach { i =>
          PortalUplinkDeadLetter.enqueueSync(
            s"req-q-$i",
            PortalUplinkDeadLetter.SourceTeardown,
            "ws_frame",
            s"""{"seq":$i}""",
            100L,
            "quota-count"
          )
        }
      }
      rep1 <- PortalUplinkDeadLetter.drainBatched(
        batchSize = 5,
        batchPause = scala.concurrent.duration.Duration.Zero,
        maxEntries = 20,
        maxBytes = 64L * 1024L
      )(_ => IO.unit)
      _ = assertEquals(rep1.replayed.size, 20, "must cap replay at maxEntries=20")
      _ = assertEquals(rep1.kept, Nil)
      rem1 <- PortalUplinkDeadLetter.pending
      _ = assertEquals(rem1.size, 5, "remaining 5 entries stay on disk")
      _ = assert(rem1.forall(_.attempts == 0), "deferred entries must not bump attempts")
      _ <- PortalUplinkDeadLetter.clear()
      _ <- IO {
        (1 to 5).foreach { i =>
          PortalUplinkDeadLetter.enqueueSync(
            s"req-b-$i",
            PortalUplinkDeadLetter.SourceTeardown,
            "ws_frame",
            s"""{"big":$i}""",
            20L * 1024L,
            "quota-bytes"
          )
        }
      }
      rep2 <- PortalUplinkDeadLetter.drainBatched(
        batchSize = 5,
        batchPause = scala.concurrent.duration.Duration.Zero,
        maxEntries = 20,
        maxBytes = 64L * 1024L
      )(_ => IO.unit)
      _ = assertEquals(rep2.replayed.size, 3, "must cap replay at 3 * 20 KiB = 60 KiB <= 64 KiB")
      rem2 <- PortalUplinkDeadLetter.pending
      _ = assertEquals(rem2.size, 2)
    yield ()

end PortalUplinkBackpressureSpec
