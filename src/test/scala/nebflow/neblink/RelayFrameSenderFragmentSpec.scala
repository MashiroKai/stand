package nebflow.neblink

import cats.effect.unsafe.implicits.global
import io.circe.parser.parse
import munit.FunSuite
import nebflow.neblink.portal.{PortalTunnelBridge, PortalWireCodec, RelayFrameSender}
import nebflow.neblink.relay.RelayFragment

import java.net.http.WebSocket
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets.UTF_8
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentLinkedQueue
import scala.jdk.CollectionConverters.*

/**
 * P0-1/P1-3（2026-12-16）：RelayFrameSender 应用层分片的线面钉子：
 *  - fragmentEnabled=true 时 >48KiB 帧被切成多个**完整 JSON** `relay_fragment` 帧
 *    （每片 last=true，seq 0..n-1，同 id），顺序保持，对端重组 == 原文；
 *  - ≤阈值帧 / fragmentEnabled=false（缺省，旧对端）保持单帧原样（零回归）。
 */
class RelayFrameSenderFragmentSpec extends FunSuite:

  private final class RecordingWs extends WebSocket:
    val sent = new ConcurrentLinkedQueue[(String, Boolean)]()

    override def sendText(data: CharSequence, last: Boolean): CompletableFuture[WebSocket] =
      sent.add((data.toString, last)); CompletableFuture.completedFuture(this)

    override def sendBinary(data: ByteBuffer, last: Boolean): CompletableFuture[WebSocket] =
      CompletableFuture.completedFuture(this)

    override def sendClose(code: Int, reason: String): CompletableFuture[WebSocket] =
      CompletableFuture.completedFuture(this)
    override def request(n: Long): Unit = ()
    override def abort(): Unit = ()
    override def sendPing(data: ByteBuffer): CompletableFuture[WebSocket] = CompletableFuture.completedFuture(this)
    override def sendPong(data: ByteBuffer): CompletableFuture[WebSocket] = CompletableFuture.completedFuture(this)
    override def getSubprotocol: String = ""
    override def isOutputClosed: Boolean = false
    override def isInputClosed: Boolean = false

  test(
    "fragmentEnabled=true: >48KiB relay_response is sharded into complete JSON relay_fragment frames and reassembles"
  ):
    val ws = new RecordingWs
    val sender = new RelayFrameSender(ws, sendTimeoutSec = 5, pendingRetryMillis = 5, fragmentEnabled = true)
    val big = """{"type":"relay_response","requestId":"r1","output":"""" + ("o" * (150 * 1024)) +
      """","error":""}"""
    sender.send(big).unsafeRunSync()
    val sent = ws.sent.asScala.toList
    assert(sent.size > 1, s"expected multiple shards, got ${sent.size}")
    assert(sent.forall(_._2), "every shard is an independent complete text frame (last=true)")
    val frames = sent.map { case (text, _) =>
      val j = parse(text).toOption.getOrElse(fail(s"shard not valid JSON: ${text.take(80)}"))
      assertEquals(j.hcursor.get[String]("type").toOption, Some(RelayFragment.FrameType))
      RelayFragment.decodeJson(j).toOption.get
    }
    assertEquals(frames.map(_.id).distinct.size, 1)
    assertEquals(frames.map(_.seq), (0 until frames.size).toList)
    assert(frames.forall(_.data.length <= RelayFragment.RawSliceBytes))
    assertEquals(frames.zipWithIndex.map { case (f, i) => f.last == (i == frames.size - 1) }.forall(b => b), true)
    val out = frames.flatMap(_.data).toArray
    assertEquals(new String(out, UTF_8), big, "reassembled shards must equal the original frame verbatim")
    assert(PortalRelayMetricsAccess.fragmentsSent >= 1L)

  test("fragmentEnabled=true: small frame (≤48KiB) is NOT fragmented"):
    val ws = new RecordingWs
    val sender = new RelayFrameSender(ws, sendTimeoutSec = 5, pendingRetryMillis = 5, fragmentEnabled = true)
    val small = PortalWireCodec.encode(PortalWireCodec.WsOpenResult("r1", accepted = true, status = 101))
    sender.send(small).unsafeRunSync()
    val sent = ws.sent.asScala.toList
    assertEquals(sent.size, 1)
    assertEquals(sent.head._1, small)
    assert(sent.head._2)

  test("fragmentEnabled=false (default / legacy peer): >48KiB frame stays one whole frame (zero regression)"):
    val ws = new RecordingWs
    val sender = new RelayFrameSender(ws, sendTimeoutSec = 5, pendingRetryMillis = 5)
    val big = "B" * (120 * 1024)
    sender.send(big).unsafeRunSync()
    val sent = ws.sent.asScala.toList
    assertEquals(sent.size, 1)
    assertEquals(sent.head._1, big)
    assert(sent.head._2)

end RelayFrameSenderFragmentSpec

/** 读私有指标面（同包 test 可访问 private[neblink]）。 */
private object PortalRelayMetricsAccess:
  def fragmentsSent: Long = nebflow.neblink.portal.PortalRelayMetrics.fragmentsSentCount
