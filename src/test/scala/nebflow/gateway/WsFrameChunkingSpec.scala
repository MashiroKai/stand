package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.SessionStore
import nebflow.shared.{PathUtil, UiMessage}

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files

/**
 * ws-frame-chunking 批（2026-12-23 作者报障「长消息尾接 … [truncated for WebSocket
 * frame size]」）源码行为钉：
 *
 *  1. 分片/重组字节恒等：split → join == 原文（含 CJK / 代理对 / ASCII 混合）；
 *     切点永不劈开 UTF-16 代理对。
 *  2. 分片帧契约：`{"type":"frameChunk"` 前缀（键序钉死 type 在首）⇔ 快判命中；
 *     解析守卫（键缺/序号越界/组 id 非法 ⇒ None）。
 *  3. 重组器：乱序补齐、重复片幂等、坏片/超限丢弃、组数上限最旧淘汰。
 *  4. 能力闸：`?caps=frameChunk` 解析；申报连接的历史页**不再文内截断**
 *     （>256KiB 单条全文保留），未申报连接既有压缩腿逐字节不变（占位符只留给
 *     真正不可恢复的旧客户端）；缓存键带能力位，同会话混连不串页。
 */
class WsFrameChunkingSpec extends CatsEffectSuite:

  // ── 1. 分片/重组字节恒等 ────────────────────────────────────────────────────

  test("splitForSend→join is the identity for ASCII/CJK/surrogate-pair content"):
    val seg = (s: String, n: Int) => s * n
    val text =
      seg("a", 100_000) + seg("中", 80_000) + seg("\uD83D\uDE00", 40_000) + "{\"k\":\"v\"}\n" + seg("é", 50_000)
    val parts = WsFrameChunking.splitForSend(text)
    assert(parts.size >= 2, s"expected multiple parts, got ${parts.size}")
    assertEquals(parts.mkString, text)
    // 每片都守字符预算（尾片除外——自然余量）
    assert(parts.init.forall(_.length <= WsFrameChunking.ChunkPartChars), "part char budget")

  test("splitForSend never splits a UTF-16 surrogate pair at a part boundary"):
    val text = "\uD83D\uDE00" * 200_000 // 400K chars, ~1.2MB UTF-8, surrogate-pair dense
    val parts = WsFrameChunking.splitForSend(text)
    parts.foreach { p =>
      var k = 0
      while k < p.length do
        val c = p.charAt(k)
        if Character.isHighSurrogate(c) then
          assert(
            k + 1 < p.length && Character.isLowSurrogate(p.charAt(k + 1)),
            "high surrogate must be followed by its low surrogate in the same part"
          )
        if Character.isLowSurrogate(c) then
          assert(k > 0 && Character.isHighSurrogate(p.charAt(k - 1)), "low surrogate must follow its pair")
        k += 1
    }
    assertEquals(parts.mkString, text)

  test("needsChunking triggers on UTF-8 bytes, not chars"):
    val cjk = "中" * 400_000 // 400K chars = 1.2MB UTF-8 (3B/char) > 1MiB trigger
    assert(WsFrameChunking.needsChunking(cjk), "CJK-heavy 1.2MB frame must chunk despite <1M chars")
    val ascii = "a" * (WsFrameChunking.ChunkTriggerBytes + 1)
    assert(WsFrameChunking.needsChunking(ascii))
    assert(!WsFrameChunking.needsChunking("short"))

  // ── 2. 分片帧契约 ───────────────────────────────────────────────────────────

  test("chunkFrameJson serializes with the pinned prefix; parseChunkFrameText validates"):
    val frame = WsFrameChunking.chunkFrameJson("cid-1", 0, 2, "body")
    val text = frame.noSpaces
    assert(text.startsWith(WsFrameChunking.FrameTextPrefix), s"prefix contract broken: ${text.take(40)}")
    assert(WsFrameChunking.isChunkFrameText(text))

    val parsed = WsFrameChunking.parseChunkFrameText(text)
    assertEquals(parsed, Some(WsFrameChunking.ChunkPart("cid-1", 0, 2, "body")))

    // 守卫：键缺 / 型错 / 序号越界 / 组 id 非法
    assert(WsFrameChunking.parseChunkFrameText("{\"type\":\"other\"}").isEmpty)
    assert(WsFrameChunking.parseChunkFrameText("{\"type\":\"frameChunk\"}").isEmpty)
    assert(
      WsFrameChunking
        .parseChunkFrameText("{\"type\":\"frameChunk\",\"cid\":\"c\",\"i\":3,\"n\":2,\"body\":\"x\"}")
        .isEmpty
    )
    assert(
      WsFrameChunking
        .parseChunkFrameText("{\"type\":\"frameChunk\",\"cid\":\"\",\"i\":0,\"n\":2,\"body\":\"x\"}")
        .isEmpty
    )
    assert(WsFrameChunking.parseChunkFrameText("not json").isEmpty)

  // ── 3. 重组器 ───────────────────────────────────────────────────────────────

  test("Reassembler completes out-of-order groups, is idempotent on duplicates, drops oversize groups"):
    val r = new WsFrameChunking.Reassembler()
    assertEquals(r.ingest(WsFrameChunking.ChunkPart("g1", 2, 3, "C")), None)
    assertEquals(r.ingest(WsFrameChunking.ChunkPart("g1", 0, 3, "A")), None)
    assertEquals(r.ingest(WsFrameChunking.ChunkPart("g1", 0, 3, "A")), None, "duplicate part idempotent")
    assertEquals(r.ingest(WsFrameChunking.ChunkPart("g1", 1, 3, "B")), Some("ABC"))
    assertEquals(r.pendingGroups, 0, "group removed after completion")

    val capped = new WsFrameChunking.Reassembler(maxGroupChars = 10)
    assertEquals(capped.ingest(WsFrameChunking.ChunkPart("f", 0, 2, "0123456789")), None)
    assertEquals(capped.ingest(WsFrameChunking.ChunkPart("f", 1, 2, "x")), None, "over-budget group dropped whole")
    assertEquals(capped.pendingGroups, 0)

  test("Reassembler evicts oldest beyond maxGroups immediately after insert"):
    val r = new WsFrameChunking.Reassembler(maxGroups = 2)
    r.ingest(WsFrameChunking.ChunkPart("a", 0, 2, "A"))
    r.ingest(WsFrameChunking.ChunkPart("b", 0, 2, "B"))
    assertEquals(r.pendingGroups, 2)
    r.ingest(WsFrameChunking.ChunkPart("c", 0, 2, "C"))
    assertEquals(r.pendingGroups, 2, "cap holds right after insert (not only at next ingest)")
    assertEquals(r.ingest(WsFrameChunking.ChunkPart("b", 1, 2, "b")), Some("Bb"))
    assertEquals(r.ingest(WsFrameChunking.ChunkPart("a", 1, 2, "a")), None, "evicted group lost its parts")

  // ── 4. 能力闸 ───────────────────────────────────────────────────────────────

  test("capsAdvertised parses the caps query value"):
    assert(WsFrameChunking.capsAdvertised(Some("frameChunk")))
    assert(WsFrameChunking.capsAdvertised(Some("frameChunk,otherCap")))
    assert(WsFrameChunking.capsAdvertised(Some(" otherCap, frameChunk ")))
    assert(!WsFrameChunking.capsAdvertised(Some("otherCap")))
    assert(!WsFrameChunking.capsAdvertised(None))
    assert(!WsFrameChunking.capsAdvertised(Some("")))

  test("chunk-capable history page keeps oversized text whole (no truncation suffix); legacy keeps compacting"):
    val savedRoot = PathUtil.dataRoot
    val tmpDir = Files.createTempDirectory("nb-ws-frame-chunk")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))
    try
      val hugeText = "中" * (200 * 1024) // ~600KB UTF-8 > 256KiB single cap
      val root = os.Path(tmpDir, os.pwd)
      (for
        // 种子走 store 自身 API：外部直落的 .ui.json 会被 store 侧的迁移/清理消费
        // （probe4 证据：ctor 后文件与 sessions/ 目录双双消失 → 读 0 行），自写自读稳定。
        store <- IO(new SessionStore(root / "sessions", root / "tasks"))
        _ <- store.appendUiMessages(
          "chunk-cap-sess",
          List(UiMessage.Ai(text = hugeText, timestamp = 1000L))
        )
        legacy <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          "chunk-cap-sess",
          limit = 50,
          beforeIndex = None,
          effectiveMaxBytes = 512 * 1024,
          knownFingerprint = None
        )
        capable <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          "chunk-cap-sess",
          limit = 50,
          beforeIndex = None,
          effectiveMaxBytes = 512 * 1024,
          knownFingerprint = None,
          chunkCapable = true
        )
        legacyText = legacy.hcursor.downField("messages").downArray.get[String]("text").toOption.getOrElse("<no-text>")
        _ = assert(
          legacyText.endsWith("[truncated for WebSocket frame size]"),
          s"legacy leg shape: frameType=${legacy.hcursor.get[String]("type").toOption} " +
            s"msgCount=${legacy.hcursor.downField("messages").values.map(_.size)} " +
            s"textLen=${legacyText.length} tail=${legacyText.takeRight(100)}"
        )
        capableText = capable.hcursor.downField("messages").downArray.get[String]("text").toOption.getOrElse("")
        _ = assertEquals(capableText, hugeText, "chunk-capable leg returns the full stored text")
        _ = assert(
          !capableText.contains("truncated for WebSocket frame size"),
          "chunk-capable leg never produces the placeholder"
        )
        _ = assert(
          capable.noSpaces.getBytes(UTF_8).length > WsSessionChatHandlers.MaxHistorySingleMessageBytes,
          "capable page exceeds the old single-message cap — chunking now carries the size"
        )
      yield ())
    finally
      PathUtil.setDataRoot(savedRoot)
      os.remove.all(os.Path(tmpDir, os.pwd))

  test("page cache keys by capability — mixed console/relay clients on one session never cross pages"):
    val savedRoot = PathUtil.dataRoot
    val tmpDir = Files.createTempDirectory("nb-ws-chunk-cachekey")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))
    try
      val bigText = "y" * (400 * 1024)
      val root = os.Path(tmpDir, os.pwd)
      (for
        store <- IO(new SessionStore(root / "sessions", root / "tasks"))
        _ <- store.appendUiMessages(
          "cachekey-sess",
          List(UiMessage.Ai(text = bigText, timestamp = 1000L))
        )
        // 先取 legacy（建 legacy 缓存行），再取 capable —— 必须各自现场组装，不得串页
        legacy1 <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          "cachekey-sess",
          limit = 50,
          beforeIndex = None,
          effectiveMaxBytes = 512 * 1024,
          knownFingerprint = None
        )
        capable1 <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          "cachekey-sess",
          limit = 50,
          beforeIndex = None,
          effectiveMaxBytes = 512 * 1024,
          knownFingerprint = None,
          chunkCapable = true
        )
        legacy2 <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          "cachekey-sess",
          limit = 50,
          beforeIndex = None,
          effectiveMaxBytes = 512 * 1024,
          knownFingerprint = None
        )
        legacy1Text = legacy1.hcursor
          .downField("messages")
          .downArray
          .get[String]("text")
          .toOption
          .getOrElse("<no-text>")
        _ = assert(
          legacy1Text.endsWith("[truncated for WebSocket frame size]"),
          s"legacy1 shape: frameType=${legacy1.hcursor.get[String]("type").toOption} " +
            s"msgCount=${legacy1.hcursor.downField("messages").values.map(_.size)} " +
            s"textLen=${legacy1Text.length} tail=${legacy1Text.takeRight(100)}"
        )
        _ = assertEquals(
          capable1.hcursor.downField("messages").downArray.get[String]("text").toOption,
          Some(bigText)
        )
        _ = assert(
          legacy2.hcursor
            .downField("messages")
            .downArray
            .get[String]("text")
            .toOption
            .exists(
              _.endsWith("[truncated for WebSocket frame size]")
            ),
          "legacy warm-cache hit must still be the compacted page, not the capable one"
        )
      yield ())
    finally
      PathUtil.setDataRoot(savedRoot)
      os.remove.all(os.Path(tmpDir, os.pwd))

  test("chunked frame round trip through the reassembler is byte-identical to the source frame"):
    // 服务端整体出向路径的缩影：serialize → split → chunkFrameJson → 客户端侧
    // parse + 按序拼接 == 原序列化文本（验收「双向往返逐字节一致」的服务端腿）。
    val page = Json.obj(
      "type" -> "historyPage".asJson,
      "messages" -> Json
        .arr(("中" * 300_000).asJson, ("\uD83D\uDE00" * 50_000).asJson, ("tail" + "é" * 10_000).asJson)
        .asJson
    )
    val serialized = page.noSpaces
    assert(WsFrameChunking.needsChunking(serialized))
    val parts = WsFrameChunking.splitForSend(serialized)
    val n = parts.length
    val r = new WsFrameChunking.Reassembler()
    var out: Option[String] = None
    // 乱序入（模拟到达顺序无保证的防御面）
    parts.zipWithIndex.reverse.foreach { case (body, i) =>
      val frame = WsFrameChunking.chunkFrameJson("rt-cid", i, n, body).noSpaces
      assert(WsFrameChunking.isChunkFrameText(frame))
      WsFrameChunking.parseChunkFrameText(frame) match
        case Some(p) =>
          r.ingest(p) match
            case Some(full) => out = Some(full)
            case None => ()
        case None => fail(s"part $i failed to parse")
    }
    assertEquals(out, Some(serialized))
    assertEquals(io.circe.parser.parse(out.get).toOption, Some(page))
end WsFrameChunkingSpec
