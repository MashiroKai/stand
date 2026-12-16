package nebflow.neblink

import munit.FunSuite
import nebflow.neblink.portal.{PortalTunnelBridge, PortalWireCodec}
import nebflow.neblink.portal.PortalWireCodec.WsDataFrame

import java.nio.charset.StandardCharsets.UTF_8

/**
 * P1-4（2026-12-16 跨仓裁定）：`ws_data_frame` seq 方言 = per-message reset（规范），
 * `WsReasmBuffer` 同时兼容旧 cycle-单调 方言（双向读兼容）。
 */
class PortalWsReasmDialectSpec extends FunSuite:

  private val Rid = "11111111-1111-4111-8111-111111111111"

  private def shard(seq: Int, more: Boolean, data: Array[Byte] = Array.emptyByteArray) =
    WsDataFrame(Rid, seq, more, "text", "none", data)

  private def assertCompleted(
    r: Either[String, Option[(String, Array[Byte])]],
    expected: String
  ): Unit =
    r match
      case Right(Some((_, bytes))) => assertEquals(new String(bytes, UTF_8), expected)
      case other => fail(s"expected completion, got $other")

  test("per-message reset: each message restarts at seq=0 (msg1 0..1, msg2 0, msg3 0..1)"):
    val buf = new PortalTunnelBridge.WsReasmBuffer(1024 * 1024)
    assertEquals(buf.feed(shard(0, more = true, "he".getBytes(UTF_8))), Right(None))
    assertCompleted(buf.feed(shard(1, more = false, "llo".getBytes(UTF_8))), "hello")
    val r2 = buf.feed(shard(0, more = false, "!".getBytes(UTF_8)))
    assertCompleted(r2, "!")
    assertEquals(buf.feed(shard(0, more = true, "a".getBytes(UTF_8))), Right(None))
    assertCompleted(buf.feed(shard(1, more = false, "b".getBytes(UTF_8))), "ab")
    assertEquals(buf.dialect, "per-message")

  test("legacy cycle-monotonic dialect still accepted (seq keeps rising across messages)"):
    val buf = new PortalTunnelBridge.WsReasmBuffer(1024 * 1024)
    assertEquals(buf.feed(shard(0, more = true, "hel".getBytes(UTF_8))), Right(None))
    assertCompleted(buf.feed(shard(1, more = false, "lo".getBytes(UTF_8))), "hello")
    assertCompleted(buf.feed(shard(2, more = false, "!".getBytes(UTF_8))), "!")
    assertCompleted(buf.feed(shard(3, more = false, "?".getBytes(UTF_8))), "?")
    assertEquals(buf.dialect, "cycle-monotonic")

  test("switch on seq==0 && expected>0 at a message boundary; per-message stays canonical"):
    val buf = new PortalTunnelBridge.WsReasmBuffer(1024 * 1024)
    assertEquals(buf.feed(shard(0, more = true, "x".getBytes(UTF_8))), Right(None))
    assertCompleted(buf.feed(shard(1, more = false, "y".getBytes(UTF_8))), "xy")
    // legacy expectedSeq=2; boundary seq=0 switches to per-message
    assertCompleted(buf.feed(shard(0, more = false, "z".getBytes(UTF_8))), "z")
    assertEquals(buf.dialect, "per-message")
    assertCompleted(buf.feed(shard(0, more = false, "w".getBytes(UTF_8))), "w")

  test("mid-message seq regression/duplicate/skip is a violation"):
    val buf = new PortalTunnelBridge.WsReasmBuffer(1024 * 1024)
    assertEquals(buf.feed(shard(0, more = true, "a".getBytes(UTF_8))), Right(None))
    assert(buf.feed(shard(0, more = false)).isLeft, "duplicate seq mid-message = violation")
    assert(buf.feed(shard(2, more = false)).isLeft, "skip seq mid-message = violation")
    val buf2 = new PortalTunnelBridge.WsReasmBuffer(1024)
    assert(buf2.feed(shard(1, more = false)).isLeft, "first frame must be seq=0")
    val buf3 = new PortalTunnelBridge.WsReasmBuffer(1024)
    assert(buf3.feed(shard(-1, more = false)).isLeft, "negative seq rejected")

  test("enc/kind pinning still enforced across per-message reset"):
    val buf = new PortalTunnelBridge.WsReasmBuffer(1024 * 1024)
    assertEquals(buf.feed(shard(0, more = true, "a".getBytes(UTF_8))), Right(None))
    val mismatched = WsDataFrame(Rid, 1, more = false, "binary", "none", "b".getBytes(UTF_8))
    assert(buf.feed(mismatched).isLeft)

end PortalWsReasmDialectSpec
