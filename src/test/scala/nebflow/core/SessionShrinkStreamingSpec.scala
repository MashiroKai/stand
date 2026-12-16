package nebflow.core

import cats.effect.IO
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.UiMessage

import java.nio.file.Files

import scala.concurrent.duration.*

/**
 * 2026-12-16 OOM 批：`shrinkOversizedUiFiles` / 冷读 `.ui.json` 的流式有界化回归。
 *
 *  1. 超大 `.ui.json`（>1600 条 + 超长 tool content）shrink 后：只保留最新
 *     `MaxStoredUiMessages` 条、超限 tool content 被截断、非法旧消息被丢弃；
 *  2. 二次启动幂等：已裁剪且已 sanitize 的文件不再重写（字节与 mtime 不变）；
 *  3. 坏档：隔离留档且不写空覆盖；
 *  4. 冷读 `loadUiMessagesFromDisk` 流式逐元素解析（跨 64KB 块 + 转义）与会话
 *     相等。
 */
class SessionShrinkStreamingSpec extends CatsEffectSuite:

  private var tmp: os.Path = null
  private var sessionsDir: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    tmp = os.Path(Files.createTempDirectory("nb-shrink-stream"))
    sessionsDir = tmp / "sessions"
    os.makeDir.all(sessionsDir)
    os.write.over(sessionsDir / "_index.json", """{"activeId":"","sessions":[],"folders":[]}""")

  override def afterEach(context: AfterEach): Unit =
    os.remove.all(tmp)

  private def store(): SessionStore = SessionStore(sessionsDir, tmp / "tasks")
  private def uiFile(id: String): os.Path = sessionsDir / s"$id.ui.json"

  private def waitFor(cond: IO[Boolean], what: String, attempts: Int = 200): IO[Unit] =
    if attempts <= 0 then IO.raiseError(new RuntimeException(s"timed out waiting for $what"))
    else cond.ifM(IO.unit, IO.sleep(100.millis) *> waitFor(cond, what, attempts - 1))

  test("streaming shrink keeps newest MaxStoredUiMessages, sanitizes oversized tool content, and is idempotent"):
    val msgs =
      UiMessage.User("oldest", timestamp = 1L) ::
        (1 to 1698).toList.map(i => UiMessage.Ai(s"ai-$i-" + "x" * 340, timestamp = i.toLong)) :::
        List(UiMessage.Tool("lbl", "sum", "y" * 100000))
    val f = uiFile("big")
    os.write.over(f, msgs.asJson.noSpaces)
    val originalSize = os.size(f)
    assert(originalSize > 512L * 1024L, s"fixture must exceed shrink threshold, size=$originalSize")

    val io = for
      st <- IO.pure(store())
      _ <- st.load
      _ <- waitFor(IO(os.size(f) < originalSize), "streaming shrink to rewrite the file")
      (afterFirst, total) <- SessionStore(sessionsDir, tmp / "tasks").getUiMessages("big", 0, 2000)
      firstBytes <- IO(os.read(f))
      firstMtime <- IO(os.mtime(f))
      _ <- IO {
        assertEquals(total, 1600, "shrink must trim to MaxStoredUiMessages=1600")
        assertEquals(afterFirst.size, 1600)
        assert(
          afterFirst.headOption.exists {
            case ai: UiMessage.Ai => ai.text.startsWith("ai-100-")
            case _ => false
          },
          s"newest 1600 kept — head should be ai-100, got=${afterFirst.headOption.map(_.typeName)}"
        )
        afterFirst.lastOption match
          case Some(t: UiMessage.Tool) =>
            assert(t.content.length < 100000, s"tool content must be truncated, len=${t.content.length}")
            assert(t.content.contains("truncated"), "tool content keeps the truncation marker")
          case other => fail(s"expected trailing Tool, got ${other.map(_.typeName)}")
        assert(!firstBytes.contains("oldest"), "trimmed oldest message must be gone")
      }
      // Second boot: already trimmed + sanitized, still >512KB so the scan hits it
      // again — the migration must not rewrite empty changes (idempotent no-op).
      _ <- IO(SessionStore(sessionsDir, tmp / "tasks")).flatMap(_.load)
      _ <- IO.sleep(1500.millis)
      secondBytes <- IO(os.read(f))
      secondMtime <- IO(os.mtime(f))
      _ <- IO {
        assertEquals(secondBytes, firstBytes, "second shrink pass must be a byte-identical no-op")
        assertEquals(secondMtime, firstMtime, "second shrink pass must not rewrite the file")
      }
    yield ()
    io.unsafeRunSync()

  test("shrink of a warm-cached oversized session completes without deadlock and evicts the entry"):
    val msgs: List[UiMessage] = List(UiMessage.Tool("read", "sum", "B" * 600000))
    val f = uiFile("warm")
    os.write.over(f, msgs.asJson.noSpaces)
    val st = store()
    val io = for
      _ <- st.getUiMessages("warm", 0, 1) // populates the in-memory cache
      _ <- st.load // background shrink takes the append semaphore + warm-cache path
      _ <- waitFor(IO(os.size(f) < 512L * 1024L), "warm-cache shrink to rewrite the file")
      (got, total) <- st.getUiMessages("warm", 0, 1)
      _ <- IO {
        assertEquals(total, 1)
        got.headOption match
          case Some(t: UiMessage.Tool) =>
            assert(t.content.length < 600000 && t.content.contains("truncated"), "warm path sanitizes tool content")
          case other => fail(s"expected Tool, got ${other.map(_.typeName)}")
      }
    yield ()
    io.unsafeRunSync()

  test("oversized corrupt ui.json is quarantined with bytes preserved and not overwritten with empty array"):
    val corrupt = "[" + ("not-a-json " * 60000)
    val f = uiFile("badbig")
    os.write.over(f, corrupt)
    val io = for
      st <- IO.pure(store())
      _ <- st.load
      _ <- waitFor(
        IO(os.list(sessionsDir).exists(p => p.last.startsWith("badbig.ui.json.corrupt-"))),
        "corrupt oversized ui.json to be quarantined"
      )
      names <- IO(os.list(sessionsDir).map(_.last).toList)
      quarantined = os.list(sessionsDir).find(_.last.startsWith("badbig.ui.json.corrupt-")).get
      _ <- IO {
        assertEquals(os.read(quarantined), corrupt, "quarantined bytes must be preserved verbatim")
        assert(!os.exists(f), s"shrink must not create an empty replacement array; dir=$names")
      }
    yield ()
    io.unsafeRunSync()

  test("cold load stream-decodes a chunk-spanning escaped ui.json identically to a whole-file decode"):
    val msgs = List(
      UiMessage.User("hi \"quoted\" \\ slash\nnewline", timestamp = 1L),
      UiMessage.Ai("z" * 70000 + " tail", timestamp = 2L),
      UiMessage.Tool("lbl", "sum", "line1\nline2 \"x\"")
    )
    os.write.over(uiFile("cold"), msgs.asJson.noSpaces)
    val io = store()
      .getUiMessages("cold", 0, 10)
      .map { case (got, total) =>
        assertEquals(total, msgs.size)
        assertEquals(got, msgs, "streaming per-element decode must equal the original messages")
      }
    io.unsafeRunSync()

end SessionShrinkStreamingSpec
