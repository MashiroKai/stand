package nebflow.neblink

import io.circe.parser.parse
import munit.FunSuite
import nebflow.neblink.relay.RelayFragment

import java.nio.charset.StandardCharsets.UTF_8

/**
 * P0-1/P1-3（2026-12-16 大数据断链批）：`relay_fragment` 应用层分片纯函数 + 重组钉子。
 * 跨仓约定（作者裁定方案 A）：帧形
 * `{"type":"relay_fragment","id":"<uuid>","seq":<0..>,"last":<bool>,"data":"<base64>"}`；
 * 每片原文 UTF-8 ≤ 48 KiB，不劈多字节字符；片间 last=true。
 */
class RelayFragmentSpec extends FunSuite:

  test("envelope shape: complete JSON frames, seq 0..n-1, same id, last only on final, each ≤48KiB raw"):
    // 200 KiB ASCII ⇒ 5 shards of 48 KiB
    val text = "{\"type\":\"ws_frame\",\"data\":\"" + ("a" * (200 * 1024)) + "\"}"
    val envs = RelayFragment.envelopes(text)
    assert(envs.size >= 5, s"expected >=5 shards, got ${envs.size}")
    val ids = envs.map { e =>
      val j = parse(e).toOption.getOrElse(fail(s"shard is not valid JSON: ${e.take(80)}"))
      assertEquals(j.hcursor.get[String]("type").toOption, Some("relay_fragment"))
      j.hcursor.get[String]("id").toOption.get
    }
    assertEquals(ids.distinct.size, 1, "all shards share one id")
    envs.zipWithIndex.foreach { case (e, i) =>
      val j = parse(e).toOption.get
      assertEquals(j.hcursor.get[String]("type").toOption, Some(RelayFragment.FrameType))
      assertEquals(j.hcursor.get[String]("id").toOption, Some(ids.head))
      assertEquals(j.hcursor.get[Int]("seq").toOption, Some(i))
      assertEquals(j.hcursor.get[Boolean]("last").toOption, Some(i == envs.size - 1))
      val raw = java.util.Base64.getDecoder.decode(j.hcursor.get[String]("data").toOption.get)
      assert(raw.length <= RelayFragment.RawSliceBytes, s"shard $i raw ${raw.length} > ${RelayFragment.RawSliceBytes}")
      assert(e.length <= 70 * 1024, s"shard JSON chars ${e.length} should stay ~64KiB (bulk lane)")
    }
    // 对端重组 == 原文
    val reassembler = new RelayFragment.Reassembler()
    var out: Array[Byte] = null
    envs.foreach { e =>
      val fr = RelayFragment.decodeText(e).toOption.get
      reassembler.accept(fr) match
        case Right(Some(bytes)) => out = bytes
        case Right(None) => ()
        case Left(err) => fail(s"reassembly failed: $err")
    }
    assertEquals(new String(out, UTF_8), text)

  test("multibyte UTF-8 boundary: never splits a codepoint; concatenation byte-exact"):
    val text = "中😀é" * 20_000 // ~60-80 KiB UTF-8
    val bytes = text.getBytes(UTF_8)
    assert(RelayFragment.shouldFragment(text))
    val envs = RelayFragment.envelopes(text)
    assert(envs.size > 1)
    val reassembler = new RelayFragment.Reassembler()
    var out: Array[Byte] = null
    envs.foreach { e =>
      val fr = RelayFragment.decodeText(e).toOption.get
      assert(fr.data.length <= RelayFragment.RawSliceBytes)
      // each shard decodes as valid UTF-8 on its own (no split codepoint)
      new String(fr.data, UTF_8)
      reassembler.accept(fr) match
        case Right(Some(b)) => out = b
        case Right(None) => ()
        case Left(err) => fail(err)
    }
    assert(java.util.Arrays.equals(out, bytes))
    assertEquals(new String(out, UTF_8), text)

  test("threshold: small frames stay unsharded; >48KiB triggers sharding"):
    assert(!RelayFragment.shouldFragment("""{"type":"ping"}"""))
    assert(!RelayFragment.shouldFragment("a" * RelayFragment.RawSliceBytes))
    assert(RelayFragment.shouldFragment("a" * (RelayFragment.RawSliceBytes + 1)))
    assert(RelayFragment.shouldFragment("中" * (RelayFragment.RawSliceBytes / 2 + 2)), "3B/char × 24Ki > 48KiB")

  test("Reassembler: out-of-order shards + duplicate seq tolerated; idle timeout drops slot"):
    val envs = RelayFragment.envelopes("z" * (120 * 1024))
    val frs = envs.map(e => RelayFragment.decodeText(e).toOption.get)
    val r = new RelayFragment.Reassembler()
    var out: Option[Array[Byte]] = None
    val shuffled = frs.reverse
    shuffled.foreach { fr =>
      r.accept(fr) match
        case Right(Some(b)) => out = Some(b)
        case Right(None) => ()
        case Left(e) => fail(e)
      r.accept(fr) match // duplicate seq ignored
        case Left(e) => fail(s"duplicate must be ignored, got $e")
        case _ => ()
    }
    assertEquals(out.map(new String(_, UTF_8)), Some("z" * (120 * 1024)))
    // idle timeout: partial fragment expires
    var clock = 0L
    val r2 = new RelayFragment.Reassembler(idleTimeoutMs = 100L, nowMs = () => clock)
    r2.accept(frs.head)
    assertEquals(r2.inFlight, 1)
    clock = 1000L
    assertEquals(r2.accept(frs.head), Right(None)) // expired old slot then new partial
    assertEquals(r2.inFlight, 1)

  test("decodeText rejects non-fragment / malformed base64"):
    assert(RelayFragment.decodeText("""{"type":"ws_frame"}""").isLeft)
    assert(
      RelayFragment
        .decodeText("""{"type":"relay_fragment","id":"x","seq":0,"last":true,"data":"!!!"}""")
        .isLeft
    )

end RelayFragmentSpec
