package nebflow.gateway.session

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.SessionStore
import nebflow.shared.UiMessage

import java.nio.file.{Files, Path}
import scala.jdk.CollectionConverters.*

/**
 * 聊天检索「搜到却定位不了」批0（`feat/unified-chat-search-b0-20261211`）的后端验收腿。
 *
 * 钉住一个真实缺陷（用**真** SessionStore，不模拟）：
 *
 *   `SessionStore.locateUiMessageIndex` 拿索引 snippet 当 `textPrefix` 比对的原始
 *   `String.contains` 口径 ⇒ 正文前 80 字含换行/连续空白即失配（索引 snippet 由
 *   `RecallEngine.trim` 压平空白后产出，见 RecallEngine 同文件的 `trim`）。本腿
 *   直接用「压平后截断」的串去定位多行正文，正是 `chatSearch.js#scrollToMessage`
 *   发给 `locateHistoryAnchor` 的那个串。
 *
 * == 已移除的腿（2026-12-11 作者裁定）==
 * 批0 曾另有一条 `RecallEngine` 侧「`.ui.json` 回放窗口外 ⇒ `origin=archive` /
 * `replayable=false`」的标记腿，由私有 `RecallEngine.ReplayProbe` 承担。该判定
 * 属误判（把「回放文件被裁剪」当成消息不可回放的唯一真源），已整条移除：
 * `queryChatMessages` 的命中恢复为恒报 `origin=memory-db`、不再读 `.ui.json`。
 * 归档/不可回放判定改由批1 以 `locateHistoryAnchor` 为唯一真源重做；
 * `ChatSearchAdapter` 的压缩前归档段兜底仍照旧产出 `replayable=false`。
 */
class LocateNormalizedAndArchiveMarkSpec extends FunSuite:

  private def newStore(root: Path): SessionStore =
    val r = os.Path(root.toAbsolutePath.toString)
    SessionStore(r / "sessions", r / "tasks")

  private def withTempDir(fn: Path => Unit): Unit =
    val dir = Files.createTempDirectory("locate-archive-b0-spec-")
    try fn(dir)
    finally
      if Files.exists(dir) then
        Files.walk(dir).sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)

  /** 与 `RecallEngine.trim` 逐字同口径（压平空白 + 截断）——索引 snippet 就是它产的。 */
  private def flattenSnippet(t: String, width: Int = 100): String =
    val flat = t.replaceAll("\\s+", " ").trim
    if flat.length <= width then flat else flat.take(width) + "…"

  private val Needle = "anchor-multiline-needle"

  private val MultiLineBody =
    s"多行正文第一行 $Needle\n第二行：换行会把索引 snippet 压平\n第三行：结束"

  test("locateUiMessageIndex matches a whitespace-flattened index snippet against a multi-line message"):
    withTempDir { root =>
      val sid = "locate-multiline-sess"
      val store = newStore(root)
      val base = 1700002000000L
      val msgs = (0 until 200).toList.map { i =>
        if i == 120 then UiMessage.Ai(MultiLineBody, timestamp = base + i * 100L)
        else if i % 2 == 0 then UiMessage.User(s"prompt-$i-body-${i * 13}", timestamp = base + i * 100L)
        else UiMessage.Ai(s"reply-$i-body-${i * 17}", timestamp = base + i * 100L)
      }
      store.createSession("Locate Multiline").unsafeRunSync()
      store.appendUiMessages(sid, msgs).unsafeRunSync()
      store.flushPendingUiWrites.unsafeRunSync()

      val snippet = flattenSnippet(MultiLineBody)
      // 前置事实：这正是「搜到却定位不了」的失配——原样 contains 必假。
      assert(!MultiLineBody.contains(snippet.trim.take(80)), "夹具失真：压平片段必须与原样正文不等")

      // chatSearch.js 口径：rawPrefix.trim().slice(0,80) 后直发 textPrefix。
      val textPrefix = snippet.trim.take(80)
      assertEquals(
        store.locateUiMessageIndex(sid, Some(base + 120 * 100L), Some("assistant"), Some(textPrefix)).unsafeRunSync(),
        Some((120, 200)),
        "多行正文必须能按压平片段定位（空白/换行归一化比对）"
      )
      // 无 ts 的退化腿（只带 textPrefix）同样必须命中。
      assertEquals(
        store.locateUiMessageIndex(sid, None, None, Some(textPrefix)).unsafeRunSync(),
        Some((120, 200)),
        "只带压平 textPrefix 的定位腿同样必须命中"
      )
      // 负控制：不存在的片段仍然 None（归一化不得把什么都匹配上）。
      assertEquals(
        store.locateUiMessageIndex(sid, None, None, Some("nonexistent-archived-hit")).unsafeRunSync(),
        None
      )
      // 既有原样前缀能力不回归。
      assertEquals(
        store.locateUiMessageIndex(sid, None, None, Some(s"prompt-40-body-${40 * 13}")).unsafeRunSync(),
        Some((40, 200))
      )
    }
