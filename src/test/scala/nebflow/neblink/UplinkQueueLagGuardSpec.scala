package nebflow.neblink

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.neblink.core.*
import nebflow.neblink.portal.*
import nebflow.neblink.portal.PortalTunnelBridge.WsCycle
import nebflow.neblink.portal.PortalWireCodec.*
import nebflow.shared.PathUtil
import org.http4s.HttpApp

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files
import java.util.concurrent.ConcurrentLinkedQueue

/**
 * 卡顿防回归 C 面（性能/协议预算，2026-12-16 批）——中继上行队列满时的行为钉子：
 *
 *  1. **同一 requestId 重试不重复入队（死信去重）**：同一周期同一帧多次等待超时，
 *     死信区按 (cycleId, SHA-256(frameText)) 去重只留一件（#949 语义），不是 N 件
 *     重试风暴落盘；
 *  2. **队列满快速失败（明确错误）**：预算到点立即返回（不是无限等），死信来源 =
 *     `uplink-wait-timeout`，原因写明 `explicit failure`，超时计数可观测；
 *  3. **单消息大小上限 + 分片策略**：`PortalWsMessageAssembler` 超过 maxBytes 拒绝
 *     （`message-too-large`），`encodeWsUplink`（v2）按 shardBytes 切片，每片不超
 *     分片上限且拼接字节级还原。
 *
 * 既有 PortalUplinkBackpressureSpec / PortalWsMessageAssemblerSpec / PortalWsShardSpec
 * 的断言保持不动，本 spec 只加「满队列行为 + 预算」这一组回归钉子。
 */
class UplinkQueueLagGuardSpec extends CatsEffectSuite:

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("nb-uplink-lag-guard")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  private final class FakeWebSocket extends java.net.http.WebSocket:
    val sent = new ConcurrentLinkedQueue[String]()

    private def done: java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      java.util.concurrent.CompletableFuture.completedFuture(this)
    override def sendText(
      data: CharSequence,
      last: Boolean
    ): java.util.concurrent.CompletableFuture[java.net.http.WebSocket] =
      sent.add(data.toString()); done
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
    override def abort(): Unit = ()

  private def mkBridge(): PortalTunnelBridge =
    val fake = new FakeWebSocket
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

  private val Slots = PortalTunnelBridge.WsQueueSlots
  private val Rid = "00000000-0000-4000-8000-0000000000f1"

  private def frame(b: Int, rid: String = Rid): WsCycle.UplinkItem.Frame =
    WsCycle.UplinkItem.Frame(WsFrame(rid, "text", Array(b.toByte), fin = true))

  test("队列满快速失败：预算到点立即返回，死信 source=uplink-wait-timeout，同帧重试只落一件"):
    val bridge = mkBridge()
    val cycle = new WsCycle(Rid)
    bridge.wsCycles.put(Rid, cycle)
    (0 until Slots).foreach(i => cycle.uplink.offer(frame(i)))
    val beforeTimeout = PortalRelayMetrics.uplinkWaitTimeoutCount
    // 同一帧（同周期同内容）模拟客户端重试两次：两次都应快速返回（明确失败），
    // 死信按 (cycleId, frame hash) 去重只留一件——不是重试风暴写 N 件。
    val retried = frame(0x5a)
    val wall0 = System.currentTimeMillis()
    for
      _ <- IO.blocking {
        var t = 0L
        val clock = () =>
          t += 1_000_000L
          t
        bridge.offerUplinkAwaitCapacity(cycle, retried, waitBudgetMs = 2L, nowNanos = clock)
        bridge.offerUplinkAwaitCapacity(cycle, retried, waitBudgetMs = 2L, nowNanos = clock)
      }
      wallMs = System.currentTimeMillis() - wall0
      _ = assert(wallMs < 2000L, s"fast fail must not hang callers, took ${wallMs}ms")
      _ = assertEquals(cycle.uplink.size(), Slots, "超时失败不得改动原队列（不丢旧件、不重复入队）")
      entries <- PortalUplinkDeadLetter.pending
      _ = assertEquals(entries.size, 1, s"same-cycle same-frame retry must coalesce in dead letter, got ${entries.size}")
      e = entries.head
      _ = assertEquals(e.source, PortalUplinkDeadLetter.SourceWaitTimeout)
      _ = assertEquals(e.requestId, Rid)
      _ = assertEquals(e.kind, "ws_frame")
      _ = assert(clue(e.reason).contains("explicit failure"), "死信原因必须写明 explicit failure（明确错误面）")
      _ = assert(
        PortalRelayMetrics.uplinkWaitTimeoutCount - beforeTimeout >= 2L,
        "每次超预算都必须计入 waitTimeouts 读数"
      )
    yield ()
    end for

  test("单消息大小上限：超过 assembler maxBytes 拒绝 message-too-large（含 UTF-8 多字节）"):
    val cap = 64
    val a = new PortalWsMessageAssembler(cap)
    val okMsg = "a" * cap
    assertEquals(a.text(okMsg, true).toOption.flatten.map(b => new String(b, UTF_8)), Some(okMsg))
    assertEquals(a.text("a" * (cap + 1), true), Left("message-too-large"))
    // 生产常量：消息级硬帽 4 MiB，分片默认 44 KiB 且不超过硬帽
    assertEquals(PortalTunnelBridge.MaxWsMessageBytes, 4 * 1024 * 1024)
    assertEquals(PortalTunnelBridge.WsShardBytes, 44 * 1024)
    assert(PortalTunnelBridge.WsShardBytes <= PortalTunnelBridge.MaxWsMessageBytes)

  test("分片策略：v2 大消息按 shardBytes 切片，每片不超上限且拼接字节级还原"):
    val shard = 1024
    val rnd = new java.util.Random(42L)
    val payload = new Array[Byte](shard * 3 + 123)
    rnd.nextBytes(payload) // 高熵；总长 < WsCompressMinBytes(4 KiB) ⇒ enc=none
    val texts = PortalTunnelBridge.encodeWsUplink(portalV2 = true, Rid, "binary", payload, shardBytes = shard)
    val frames = texts.map(t => PortalWireCodec.decode(t).toOption.get.asInstanceOf[WsDataFrame])
    assertEquals(frames.map(_.seq).toList, List(0, 1, 2, 3))
    assertEquals(frames.map(_.more).toList, List(true, true, true, false))
    assert(frames.forall(_.enc == "none"))
    assert(frames.forall(_.data.length <= shard), s"每片必须 ≤ shardBytes=$shard")
    assertEquals(frames(3).data.length, 123)
    val concat = frames.foldLeft(Array.emptyByteArray)(_ ++ _.data)
    assert(java.util.Arrays.equals(concat, payload), "分片拼接必须字节级还原原消息")

end UplinkQueueLagGuardSpec
