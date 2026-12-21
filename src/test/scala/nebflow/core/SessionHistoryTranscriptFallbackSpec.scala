package nebflow.core

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.{ContentBlock, Message, MessageRole, UiMessage, given}

import java.nio.file.Files

/**
 * 恢复会话空历史批 2026-12-21（作者报障「这种恢复了的对话点进去还是看不到对话历史」，
 * 手机截图会话 ba3dbc96「帮我找一下德…」）：
 *
 * 病灶链（数据取证实测）：compaction 循环往 `<id>.ui.json` 刷了 1600 条生命周期
 * system 行（恰好顶满 MaxStoredUiMessages）→ trim-on-append 把真实 user/ai 行整批
 * 挤出回放面 → 换包恢复把这批 `.ui.json` 原样带回 → `getHistoryPageWithMeta` 只剩
 * 零渲染帧（compaction 生命周期行前端零渲染，2026-10-28 批）→ 前端整页挂不出行
 * ⇒ 消息区空白。转录 `<id>.json` 完好——数据没丢，是读路径没有兜底（列表预览在
 * #5161 已有转录回落，正文分页没有）。
 *
 * 修法 = 整史（归档段 ∪ 活动窗）零渲染帧时，正文分页回落主转录。
 */
class SessionHistoryTranscriptFallbackSpec extends CatsEffectSuite:

  private def newHome(prefix: String): (os.Path, os.Path) =
    val home = os.Path(Files.createTempDirectory(prefix))
    val sessions = home / "sessions"
    os.makeDir.all(sessions)
    (home, sessions)

  private def writeUi(sessions: os.Path, id: String, msgs: List[UiMessage]): Unit =
    os.write.over(sessions / s"$id.ui.json", msgs.asJson.noSpaces)

  /** 本机 ba3dbc96 的病灶形状：整份回放面只剩 compaction 生命周期行。 */
  private val compactionSpam: List[UiMessage] =
    List.fill(1600)(UiMessage.System("Context compacted: 3 → 2 messages"))

  test("all-system replay surface + intact transcript ⇒ history page serves transcript rows (核心复现)"):
    val (home, sessions) = newHome("hist-fallback-core")
    val id = "ba3dbc96"
    writeUi(sessions, id, compactionSpam)
    val transcript = List(
      Message(MessageRole.User, Left("帮我找一下德文 这个品种的小猫的照片"), timestamp = 1797473151269L),
      Message(
        MessageRole.User,
        Left("<system-reminder>Now: 2026-12-17 10:05:51 +08:00 周四</system-reminder>\n要幼猫的"),
        timestamp = 1797473160000L
      ),
      Message(MessageRole.Assistant, Left("这是德文卷毛猫（Devon Rex）的幼猫照片"), timestamp = 1797473254936L)
    )
    os.write.over(sessions / s"$id.json", transcript.asJson.noSpaces)
    val store = SessionStore(sessions, home / "tasks")
    for
      r <- store.getHistoryPageWithMeta(id, 50, None)
      _ = assertEquals(r.total, 3, "total must come from the synthesized transcript rows, not the poisoned window")
      _ = assertEquals(r.messages.length, 3)
      _ = assert(r.messages.head.isInstanceOf[UiMessage.User], "first row must be the user question")
      _ = assertEquals(
        r.messages.head.asInstanceOf[UiMessage.User].text,
        "帮我找一下德文 这个品种的小猫的照片"
      )
      _ = assertEquals(
        r.messages(1).asInstanceOf[UiMessage.User].text,
        "要幼猫的",
        "system-reminder must be stripped from rendered user text"
      )
      _ = assert(r.messages(2).isInstanceOf[UiMessage.Ai], "last row must be the assistant answer")
      _ = assertEquals(r.messages(2).asInstanceOf[UiMessage.Ai].timestamp, 1797473254936L)
      _ = assert(
        r.messages.forall(!_.isInstanceOf[UiMessage.System]),
        "no compaction spam row may leak into the fallback page"
      )
      _ <- IO(os.remove.all(home))
    yield ()

  test("fallback page paginates in transcript space (tail page + beforeIndex page)"):
    val (home, sessions) = newHome("hist-fallback-pages")
    val id = "paginated"
    writeUi(sessions, id, compactionSpam)
    val transcript = List(
      Message(MessageRole.User, Left("第一问"), timestamp = 1L),
      Message(MessageRole.Assistant, Left("第一答"), timestamp = 2L),
      Message(MessageRole.User, Left("第二问"), timestamp = 3L),
      Message(MessageRole.Assistant, Left("第二答"), timestamp = 4L)
    )
    os.write.over(sessions / s"$id.json", transcript.asJson.noSpaces)
    val store = SessionStore(sessions, home / "tasks")
    for
      tail <- store.getHistoryPageWithMeta(id, 2, None)
      _ = assertEquals(tail.total, 4)
      _ = assertEquals(tail.offset, 2, "initial load serves the newest rows")
      _ = assertEquals(tail.hasMore, true)
      _ = assert(tail.messages(0).isInstanceOf[UiMessage.User])
      _ = assertEquals(tail.messages(0).asInstanceOf[UiMessage.User].text, "第二问")
      _ = assert(tail.messages(1).isInstanceOf[UiMessage.Ai])
      _ = assertEquals(tail.messages(1).asInstanceOf[UiMessage.Ai].text, "第二答")
      older <- store.getHistoryPageWithMeta(id, 2, Some(tail.offset))
      _ = assertEquals(older.offset, 0)
      _ = assertEquals(older.hasMore, false)
      _ = assert(older.messages(0).isInstanceOf[UiMessage.User])
      _ = assertEquals(older.messages(0).asInstanceOf[UiMessage.User].text, "第一问")
      _ = assert(older.messages(1).isInstanceOf[UiMessage.Ai])
      _ = assertEquals(older.messages(1).asInstanceOf[UiMessage.Ai].text, "第一答")
      _ <- IO(os.remove.all(home))
    yield ()

  test("healthy replay surface keeps its native page (fallback must not fire)"):
    val (home, sessions) = newHome("hist-fallback-healthy")
    val id = "healthy"
    writeUi(
      sessions,
      id,
      List(
        UiMessage.User("回放面里的用户行", timestamp = 100L),
        UiMessage.Ai("回放面里的回复行", timestamp = 200L)
      ) ++ List.fill(30)(UiMessage.System("Context compacted: 3 → 2 messages"))
    )
    // 转录故意写成不同内容：回落一旦误触发，断言会立刻暴露
    val transcript = List(Message(MessageRole.User, Left("转录里的行"), timestamp = 999L))
    os.write.over(sessions / s"$id.json", transcript.asJson.noSpaces)
    val store = SessionStore(sessions, home / "tasks")
    for
      r <- store.getHistoryPageWithMeta(id, 50, None)
      _ = assertEquals(r.total, 32, "total must stay the .ui.json window size")
      _ = assertEquals(r.messages.head.asInstanceOf[UiMessage.User].text, "回放面里的用户行")
      _ = assert(!r.messages.exists(_.toString.contains("转录里的行")), "fallback must not fire on a healthy window")
      _ <- IO(os.remove.all(home))
    yield ()

  test("starving tail page on a window that still holds real rows keeps the native page"):
    val (home, sessions) = newHome("hist-fallback-tail-only")
    val id = "tail-starving"
    writeUi(
      sessions,
      id,
      List(UiMessage.User("窗口深处的真实行", timestamp = 100L)) ++
        List.fill(60)(UiMessage.System("Compacting context (full)..."))
    )
    val store = SessionStore(sessions, home / "tasks")
    for
      r <- store.getHistoryPageWithMeta(id, 2, None)
      _ = assertEquals(r.total, 61, "whole window readable ⇒ native page, no transcript fallback")
      _ = assert(r.messages.forall(_.isInstanceOf[UiMessage.System]), "tail page stays the compaction-status tail")
      _ <- IO(os.remove.all(home))
    yield ()

  test("all-system replay surface without a transcript keeps the old empty behavior"):
    val (home, sessions) = newHome("hist-fallback-no-transcript")
    val id = "no-transcript"
    writeUi(sessions, id, compactionSpam)
    val store = SessionStore(sessions, home / "tasks")
    for
      r <- store.getHistoryPageWithMeta(id, 50, None)
      _ = assertEquals(r.total, 1600, "no transcript ⇒ page unchanged (all system rows)")
      _ = assert(r.messages.nonEmpty && r.messages.forall(_.isInstanceOf[UiMessage.System]))
      _ <- IO(os.remove.all(home))
    yield ()

  test("transcript tool-result rows and reminder-only rows do not render as empty bubbles"):
    val (home, sessions) = newHome("hist-fallback-tool-rows")
    val id = "tool-rows"
    writeUi(sessions, id, compactionSpam)
    val transcript = List(
      Message(MessageRole.User, Left("真正的问题"), timestamp = 1L),
      Message(
        MessageRole.Assistant,
        Right(
          List(
            ContentBlock.Thinking("思考内容"),
            ContentBlock.ToolUse("call_1", "WebSearch", io.circe.JsonObject.empty)
          )
        ),
        timestamp = 2L
      ),
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("call_1", "搜索结果"))), timestamp = 3L),
      Message(MessageRole.Assistant, Left("最终回答"), timestamp = 4L)
    )
    os.write.over(sessions / s"$id.json", transcript.asJson.noSpaces)
    val store = SessionStore(sessions, home / "tasks")
    for
      r <- store.getHistoryPageWithMeta(id, 50, None)
      _ = assertEquals(r.total, 2, "only text-bearing rows survive: user question + final answer")
      _ = assertEquals(r.messages.head.asInstanceOf[UiMessage.User].text, "真正的问题")
      _ = assertEquals(r.messages(1).asInstanceOf[UiMessage.Ai].text, "最终回答")
      _ <- IO(os.remove.all(home))
    yield ()
end SessionHistoryTranscriptFallbackSpec
