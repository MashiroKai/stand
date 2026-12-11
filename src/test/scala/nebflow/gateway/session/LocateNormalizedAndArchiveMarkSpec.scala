package nebflow.gateway.session

import cats.effect.unsafe.implicits.global
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.{RecallEngine, SessionStore}
import nebflow.shared.UiMessage


import java.nio.file.{Files, Path}
import scala.jdk.CollectionConverters.*

/**
 * 聊天检索「搜到却定位不了」批0（`feat/unified-chat-search-b0-20261211`）的后端验收腿。
 *
 * 两条腿各自钉住一个真实缺陷（都用**真** SessionStore / RecallEngine，不模拟）：
 *
 *   ① `SessionStore.locateUiMessageIndex` 拿索引 snippet 当 `textPrefix` 比对的原始
 *      `String.contains` 口径 ⇒ 正文前 80 字含换行/连续空白即失配（索引 snippet 由
 *      `RecallEngine.trim` 压平空白后产出，见 RecallEngine 同文件的 `trim`）。本腿
 *      直接用「压平后截断」的串去定位多行正文，正是 `chatSearch.js#scrollToMessage`
 *      发给 `locateHistoryAnchor` 的那个串。
 *   ② `RecallEngine.queryChatSearch` 的命中恒报 `origin=memory-db`：`.ui.json` 回放
 *      窗口外的消息（只在 `<sid>.json`/压缩前快照里）搜得到却没有原位，前端只能
 *      走定位腿并弹「未能在会话中定位该消息」。本腿要求这类命中带
 *      `origin=archive` / `replayable=false`，回放窗口内的命中带 `replayable=true`。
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

  test("RecallEngine queryChatSearch marks hits outside the .ui.json replay window as archive/unreplayable"):
    withTempDir { root =>
      val dataRoot = os.Path(root.toAbsolutePath.toString)
      val sessionsDir = dataRoot / "sessions"
      os.makeDir.all(sessionsDir)

      val sid = "33333333-4444-5555-6666-777777777701"
      val created = 1700007000000L
      val archivedTs = created + 1000L // 只在 LLM 历史 / 压缩前快照里
      val replayTs = created + 9_000_000L // 回放窗口内（.ui.json 里）

      os.write(
        sessionsDir / "_index.json",
        s"""{"activeId":"$sid","sessions":[{"agentName":"Nebula","id":"$sid","name":"Archive Mark","createdAt":$created,"updatedAt":$replayTs,"hasUnread":false}],"folders":[]}"""
      )
      // LLM 侧历史（未裁剪）：老消息 + 新消息都在。
      os.write(
        sessionsDir / s"$sid.json",
        s"""[{"role":"user","content":"replayneedle 老消息 只在历史里","timestamp":$archivedTs},""" +
          s"""{"role":"assistant","content":"replayneedle 新消息 在回放窗口里","timestamp":$replayTs}]"""
      )
      // 回放面（.ui.json）：只有新消息 —— 老消息已被 MaxStoredUiMessages 裁掉。
      val replayMsgs: List[UiMessage] = List(
        UiMessage.Ai("replayneedle 新消息 在回放窗口里", timestamp = replayTs)
      )
      os.write(sessionsDir / s"$sid.ui.json", replayMsgs.asJson.noSpaces)

      RecallEngine.update(dataRoot, rebuild = true)

      val res = RecallEngine
        .queryChatSearch(dataRoot = dataRoot, q = "replayneedle", kinds = List("message"), sid = Some(sid), limit = 50)
        .toOption
        .getOrElse(fail("Expected Right(QueryResult)"))
      assertEquals(res.hits.size, 2, s"两条命中都必须在索引里：${res.hits.map(h => (h.ts, h.extra))}")

      def extraOf(ts: Long): io.circe.Json =
        res.hits.find(_.ts == ts).flatMap(h => io.circe.parser.parse(h.extra).toOption).getOrElse(io.circe.Json.obj())

      val archivedExtra = extraOf(archivedTs)
      assertEquals(
        archivedExtra.hcursor.downField("replayable").as[Boolean].toOption,
        Some(false),
        "回放窗口外的命中必须标 replayable=false"
      )
      assertEquals(
        archivedExtra.hcursor.downField("origin").as[String].toOption,
        Some("archive"),
        "回放窗口外的命中必须标 origin=archive（前端据此改显示面而不是弹失败 toast）"
      )
      val replayExtra = extraOf(replayTs)
      assertEquals(
        replayExtra.hcursor.downField("replayable").as[Boolean].toOption,
        Some(true),
        "回放窗口内的命中必须标 replayable=true（跳转腿照常走）"
      )
      assertEquals(replayExtra.hcursor.downField("origin").as[String].toOption, Some("memory-db"))
    }
