package nebflow.core

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.{Message, MessageRole, PathUtil, SessionMeta, UiMessage, given}

import java.nio.file.Files

/**
 * #5161 回归：
 *  - 会话预览不得只看 history 最后 10 帧——压缩状态帧（system）/工具帧（tool）
 *    会在尾部堆成长串，历史读得到消息的会话预览却返回 None（会话列表隐身根因之一）；
 *  - UI 历史整份只有非聊天帧（如 1600 条 system 压缩记录）时回落主转录取预览；
 *  - 预览缓存容量必须覆盖整张会话清单（旧 512 < bot/temp 约 900 ⇒ 每次列表刷新挤兑重算）。
 */
class SessionPreviewCompletionSpec extends CatsEffectSuite:

  private def newHome(prefix: String): (os.Path, os.Path) =
    val home = os.Path(Files.createTempDirectory(prefix))
    val sessions = home / "sessions"
    os.makeDir.all(sessions)
    (home, sessions)

  private def writeUi(sessions: os.Path, id: String, msgs: List[UiMessage]): Unit =
    os.write.over(sessions / s"$id.ui.json", msgs.asJson.noSpaces)

  test("preview survives a long system-frame tail (history readable ⇒ preview present)"):
    val (home, sessions) = newHome("preview-deep-tail")
    val id = "s-deep"
    writeUi(
      sessions,
      id,
      List(
        UiMessage.User("帮我找一下德文小猫的照片", timestamp = 100L),
        UiMessage.Ai("早期回复正文", timestamp = 200L)
      ) ++ List.fill(30)(UiMessage.System("Context compacted: 3 → 2 messages"))
    )
    val store = SessionStore(sessions, home / "tasks")
    for
      page <- store.getHistoryPage(id, 10, None)
      preview <- store.lastUiPreview(id, 999L)
      computes <- IO(store.uiPreviewComputeCountForTest)
      _ = assertEquals(page._1.length, 10, "history endpoint still serves the tail page")
      _ = assert(page._2 == 32, s"history total must be readable, got=${page._2}")
      _ = assertEquals(preview, Some(("早期回复正文", 200L)))
      _ = assertEquals(computes, 1L)
      _ <- IO(os.remove.all(home))
    yield ()

  test("preview walks back across multiple pages when the chat text is farther than one page"):
    val (home, sessions) = newHome("preview-multi-page")
    val id = "s-pages"
    writeUi(
      sessions,
      id,
      List(UiMessage.User("跨多页的问题", timestamp = 42L)) ++
        List.fill(130)(UiMessage.System("Compacting context (full)..."))
    )
    val store = SessionStore(sessions, home / "tasks")
    for
      preview <- store.lastUiPreview(id, 0L)
      _ = assertEquals(preview, Some(("跨多页的问题", 42L)))
      _ <- IO(os.remove.all(home))
    yield ()

  test("preview skips frames whose sanitized snippet is empty instead of returning blank"):
    val (home, sessions) = newHome("preview-empty-snippet")
    val id = "s-blank"
    writeUi(
      sessions,
      id,
      List(
        UiMessage.User("真正的问题", timestamp = 100L),
        UiMessage.Ai("# ", timestamp = 200L),
        UiMessage.System("tail frame")
      )
    )
    val store = SessionStore(sessions, home / "tasks")
    for
      preview <- store.lastUiPreview(id, 0L)
      _ = assertEquals(preview, Some(("真正的问题", 100L)))
      _ <- IO(os.remove.all(home))
    yield ()

  test("system-only UI history falls back to the transcript (strips injected system-reminder)"):
    val (home, sessions) = newHome("preview-transcript-fallback")
    val id = "s-sys-only"
    writeUi(sessions, id, List.fill(15)(UiMessage.System("Context compacted: 5 → 4 messages")))
    val transcript = List(
      Message(MessageRole.User, Left("帮我做一个宠物入口"), timestamp = 111L),
      Message(
        MessageRole.User,
        Left("<system-reminder>Now: 2026-12-16 23:18:24 +08:00</system-reminder>\n图发我"),
        timestamp = 222L
      )
    )
    os.write.over(sessions / s"$id.json", transcript.asJson.noSpaces)
    val store = SessionStore(sessions, home / "tasks")
    for
      preview <- store.lastUiPreview(id, 999L)
      _ = assertEquals(preview, Some(("图发我", 222L)))
      _ <- IO(os.remove.all(home))
    yield ()

  test("missing .ui.json still yields None without computing or scanning"):
    val (home, sessions) = newHome("preview-missing-ui")
    val store = SessionStore(sessions, home / "tasks")
    for
      preview <- store.lastUiPreview("ghost", 123L)
      computes <- IO(store.uiPreviewComputeCountForTest)
      scans <- IO(store.sessionsDirScanCountForTest)
      _ = assertEquals(preview, None)
      _ = assertEquals(computes, 0L)
      _ = assertEquals(scans, 0L)
      _ <- IO(os.remove.all(home))
    yield ()

  test("preview cache holds a full session list larger than the old 512-entry cap (no eviction thrash)"):
    val (home, sessions) = newHome("preview-cache-capacity")
    val count = 600
    val ids = (0 until count).map(i => f"cap-$i%04d").toList
    ids.foreach(id => writeUi(sessions, id, List(UiMessage.Ai(s"preview $id", timestamp = 5L))))
    val store = SessionStore(sessions, home / "tasks")
    val expected = Some(("preview " + "cap-0000", 5L))
    for
      first <- ids.traverse(id => store.lastUiPreview(id, 0L))
      computesAfterFirst <- IO(store.uiPreviewComputeCountForTest)
      second <- ids.traverse(id => store.lastUiPreview(id, 0L))
      computesAfterSecond <- IO(store.uiPreviewComputeCountForTest)
      _ = assertEquals(first.head, expected)
      _ = assertEquals(second, first)
      _ = assertEquals(computesAfterFirst, count.toLong)
      _ = assertEquals(computesAfterSecond, count.toLong, "second pass over 600 sessions must be all cache hits")
      _ <- IO(os.remove.all(home))
    yield ()

  test("overlaySessionList exposes lastPreview for a session whose chat text sits far above the tail"):
    val savedRoot = PathUtil.dataRoot
    val (home, sessions) = newHome("preview-overlay-deep")
    val id = "bot-deep"
    writeUi(
      sessions,
      id,
      List(
        UiMessage.User("早期用户提问", timestamp = 100L),
        UiMessage.Ai("早期 AI 回复", timestamp = 200L)
      ) ++ List.fill(25)(UiMessage.System("Context compacted"))
    )
    val store = SessionStore(sessions, home / "tasks")
    val res = nebflow.agent.SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = store,
      projectRoot = os.pwd,
      thinkingConfigRef = null,
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = null,
      historyArchiver = null,
      fileLockManager = null,
      sessionModelOverrides = null,
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = null,
      botStore = new BotStore(home / "bots.json")
    )
    val metas = List(
      SessionMeta(id, "deep bot", 1L, 10L, hasUnread = false, sessionKind = Some("bot")),
      SessionMeta("no-ui", "no ui session", 1L, 20L, hasUnread = false, sessionKind = Some("temp"))
    )
    def previewOf(json: io.circe.Json, sid: String): Option[String] =
      json.asArray
        .getOrElse(Vector.empty)
        .iterator
        .find(_.hcursor.get[String]("id").toOption.contains(sid))
        .flatMap(_.hcursor.get[String]("lastPreview").toOption)
    (for
      _ <- IO(PathUtil.setDataRoot(home))
      json <- res.overlaySessionList(metas)
    yield
      assertEquals(previewOf(json, id), Some("早期 AI 回复"))
      assertEquals(previewOf(json, "no-ui"), None)
    ).guarantee(IO(PathUtil.setDataRoot(savedRoot)) *> IO(os.remove.all(home)))

end SessionPreviewCompletionSpec
