package nebflow.core

import cats.effect.IO
import cats.effect.syntax.all.*
import cats.syntax.all.*
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.{PathUtil, SessionMeta, UiMessage, given}

import java.nio.file.Files
import java.nio.file.attribute.FileTime

import scala.concurrent.duration.*

/**
 * OOM 根因修复（2026-12-16）回归：
 *  - `hasQuarantinedUiFile` 不再每次 `os.list(sessionsDir)` 物化整目录（45k 项 / ~20MB）；
 *    隔离索引按需一次流式构建 + O(1) 查询 + 隔离时 O(1) 更新；
 *  - 缺 `.ui.json` 的会话历史页/预览不再触发整目录扫描风暴；
 *  - `lastUiPreview`：缺 ui.json 直接 None；按 id+revision 缓存；同会话并发单飞合并；
 *  - 隔离 home（临时目录）造多会话文件验证：重复调用扫描计数恒为 1。
 */
class SessionListScanStormSpec extends CatsEffectSuite:

  private def newHome(prefix: String): (os.Path, os.Path) =
    val home = os.Path(Files.createTempDirectory(prefix))
    val sessions = home / "sessions"
    os.makeDir.all(sessions)
    (home, sessions)

  private def writeSessionFiles(sessions: os.Path, count: Int): Unit =
    var i = 0
    while i < count do
      os.write(sessions / f"dummy-$i%05d.json", "[]")
      os.write(sessions / f"dummy-$i%05d.ui.json", "[]")
      i += 1

  test("isolated home with 2000 session files: repeated missing-ui history loads scan the directory once"):
    val (home, sessions) = newHome("oom-scan-storm")
    val store = SessionStore(sessions, home / "tasks")
    for
      _ <- IO.blocking(writeSessionFiles(sessions, 1000))
      first <- store.getHistoryPage("missing-a", 10, None)
      scansAfterFirst <- IO(store.sessionsDirScanCountForTest)
      _ <- (1 to 50).toList.parTraverseN(16)(i => store.getHistoryPage(s"missing-$i", 10, None))
      scansAfterMany <- IO(store.sessionsDirScanCountForTest)
      _ = assertEquals(first, (Nil, 0, 0, false))
      _ = assertEquals(scansAfterFirst, 1L, "first call builds the quarantine index once (streaming)")
      _ = assertEquals(scansAfterMany, 1L, "50 concurrent calls must not rescan the sessions directory")
      _ <- IO(os.remove.all(home))
    yield ()

  test("quarantine evidence: detected after restart / updated in-memory without rescanning"):
    val (home, sessions) = newHome("oom-quarantine-index")
    os.write(sessions / "pre.ui.json.corrupt-1700000000000", "[]")
    val store = SessionStore(sessions, home / "tasks")
    for
      _ <- store.getHistoryPage("not-here", 10, None)
      scans0 <- IO(store.sessionsDirScanCountForTest)
      _ = assertEquals(scans0, 1L)
      _ = assert(store.hasQuarantinedUiFileForTest("pre"), "pre-existing .corrupt- evidence is indexed")
      pre <- store.getHistoryPage("pre", 10, None).attempt
      _ = assert(
        pre.left.exists(_.getMessage.contains("quarantined corrupt evidence")),
        s"expected unconfirmed-corrupt error, got=$pre"
      )
      // A corrupt ui.json quarantined at runtime must become visible O(1).
      _ <- IO(os.write(sessions / "live.ui.json", "[{\"role\":\"ai\", BROKEN"))
      _ = assert(!store.hasQuarantinedUiFileForTest("live"), "precondition: no evidence yet")
      failed <- store.getHistoryPage("live", 10, None).attempt
      _ = assert(failed.isLeft, s"corrupt ui.json must fail strict read, got=$failed")
      liveQuarantined <- IO {
        (store.hasQuarantinedUiFileForTest("live"), store.sessionsDirScanCountForTest)
      }
      _ = assert(liveQuarantined._1, "runtime quarantine must update the in-memory id set")
      _ = assertEquals(liveQuarantined._2, scans0, "runtime quarantine must not trigger a directory rescan")
      _ <- IO(os.remove.all(home))
    yield ()

  test("lastUiPreview: missing .ui.json returns None with zero history loads and zero dir scans"):
    val (home, sessions) = newHome("oom-preview-missing")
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

  test("lastUiPreview caches by id+revision and invalidates when .ui.json changes on disk"):
    val (home, sessions) = newHome("oom-preview-cache")
    os.write(sessions / "s.ui.json", List[UiMessage](UiMessage.Ai("first line", timestamp = 100L)).asJson.noSpaces)
    val store = SessionStore(sessions, home / "tasks")
    for
      p1 <- store.lastUiPreview("s", 1000L)
      n1 <- IO(store.uiPreviewComputeCountForTest)
      p2 <- store.lastUiPreview("s", 1000L)
      n2 <- IO(store.uiPreviewComputeCountForTest)
      _ = assertEquals(p1, Some(("first line", 100L)))
      _ = assertEquals(p2, p1)
      _ = assertEquals(n1, 1L)
      _ = assertEquals(n2, 1L, "second call must hit the preview cache")
      _ <- IO {
        val f = sessions / "s.ui.json"
        os.write.over(f, List[UiMessage](UiMessage.Ai("second line", timestamp = 200L)).asJson.noSpaces)
        Files.setLastModifiedTime(f.toNIO, FileTime.fromMillis(System.currentTimeMillis() + 5000L))
      }
      p3 <- store.lastUiPreview("s", 1000L)
      n3 <- IO(store.uiPreviewComputeCountForTest)
      _ = assertEquals(p3, Some(("second line", 200L)))
      _ = assertEquals(n3, 2L, "disk-revision change must invalidate the cached preview")
      _ <- IO(os.remove.all(home))
    yield ()

  test("lastUiPreview single-flights concurrent cold loads for the same session"):
    val (home, sessions) = newHome("oom-preview-singleflight")
    os.write(
      sessions / "s.ui.json",
      List[UiMessage](UiMessage.Ai("hello single flight", timestamp = 42L)).asJson.noSpaces
    )
    val store = SessionStore(sessions, home / "tasks")
    for
      _ <- IO { store.beforePreviewCompute = _ => IO.sleep(250.millis) }
      results <- (1 to 8).toList.parTraverseN(8)(_ => store.lastUiPreview("s", 0L))
      computes <- IO(store.uiPreviewComputeCountForTest)
      _ = assertEquals(results.distinct, List(Some(("hello single flight", 42L))))
      _ = assertEquals(computes, 1L, "8 concurrent cold loads must share one compute")
      _ <- IO(os.remove.all(home))
    yield ()

  test("overlaySessionList: missing .ui.json yields empty preview without history load; cached on repeat"):
    val savedRoot = PathUtil.dataRoot
    val (home, sessions) = newHome("oom-overlay-list")
    os.write(
      sessions / "bot-1.ui.json",
      List[UiMessage](UiMessage.Ai("bot preview text", timestamp = 500L)).asJson.noSpaces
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
      SessionMeta("bot-1", "bot one", 1L, 10L, hasUnread = false, sessionKind = Some("bot")),
      SessionMeta("temp-2", "temp two", 1L, 20L, hasUnread = false, sessionKind = Some("temp"))
    )
    def previewOf(json: io.circe.Json, id: String): Option[String] =
      json.asArray
        .getOrElse(Vector.empty)
        .iterator
        .find(_.hcursor.get[String]("id").toOption.contains(id))
        .flatMap(_.hcursor.get[String]("lastPreview").toOption)
    (for
      _ <- IO(PathUtil.setDataRoot(home))
      json1 <- res.overlaySessionList(metas)
      computes1 <- IO(store.uiPreviewComputeCountForTest)
      scans1 <- IO(store.sessionsDirScanCountForTest)
      json2 <- res.overlaySessionList(metas)
      computes2 <- IO(store.uiPreviewComputeCountForTest)
    yield
      assertEquals(previewOf(json1, "bot-1"), Some("bot preview text"))
      assertEquals(previewOf(json1, "temp-2"), None)
      assertEquals(computes1, 1L, "only the session with .ui.json triggers a history preview load")
      assertEquals(scans1, 0L, "overlay preview path must not scan sessions dir")
      assertEquals(previewOf(json2, "bot-1"), Some("bot preview text"))
      assertEquals(computes2, 1L, "repeat overlay call serves the cached lastPreview")
    ).guarantee(IO(PathUtil.setDataRoot(savedRoot)) *> IO(os.remove.all(home)))

end SessionListScanStormSpec
