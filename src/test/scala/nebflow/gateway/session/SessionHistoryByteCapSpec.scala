package nebflow.gateway.session

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.compact.HistoryArchiver
import nebflow.core.tools.FileLockManager
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.shared.{UiMessage, *}
import org.http4s.*
import org.http4s.server.Router
import org.typelevel.ci.CIString

/** P1-2（2026-12-16 大数据断链批）：REST 历史腿字节上限 + 隧道 `limit=all/0` 拒绝。 */
class SessionHistoryByteCapSpec extends CatsEffectSuite:

  private val TestToken = "byte-cap-test-token"
  private val tempRoot: os.Path = os.pwd / "target" / "test-session-history-byte-cap"
  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot / "sessions")
  private val store = SessionStore(tempRoot / "sessions", tempRoot / "tasks")

  private val NullBackend =
    null.asInstanceOf[sttp.client4.StreamBackend[IO, sttp.capabilities.fs2.Fs2Streams[IO]]]

  private def mkResources: SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = store,
      projectRoot = os.pwd,
      thinkingConfigRef = cats.effect.Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = nebflow.core.task.FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(os.temp.dir() / "history-byte-cap-archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = new nebflow.llm.ProviderRegistry(
        cats.effect.Ref
          .unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        NullBackend
      ),
      healthMonitor = nebflow.llm.ProviderHealthMonitor(null),
      actorSystem = null,
      voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
      friendService = None
    )

  private val routes = new RestApiRoutes(
    tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
    configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](
      NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
    ),
    sharedResources = mkResources,
    sessionStore = store,
    wsRoutes = null
  )

  private val app = Router("/api" -> routes.routes).orNotFound

  private def req(path: String, extra: List[Header.Raw] = Nil): Request[IO] =
    val base = Request[IO](Method.GET, Uri.unsafeFromString(path))
      .putHeaders(Header.Raw(CIString("Authorization"), s"Bearer $TestToken"))
    extra.foldLeft(base)((r, h) => r.putHeaders(h))

  private def jsonOf(resp: Response[IO]): Json =
    val body = resp.bodyText.compile.string.unsafeRunSync()
    io.circe.parser.parse(body).getOrElse(Json.Null)

  test("P1-2: REST history latest applies byte cap and advances offset + truncated flag"):
    val sid = store.createSession("byte cap").unsafeRunSync().id
    // #5848 批3（0356f744a，2026-12-22）把 WsSessionChatHandlers.DefaultHistoryMaxBytes
    // 512→128 KiB，SessionRoutes.HistoryResponseByteCap 引用常量自动跟随
    // （SessionRoutes.scala:27）。夹具按新契约定尺寸：单条 60 KiB < 128 KiB 页预算
    // （可被保留），三条合计 ≈184 KiB > 预算（触发裁旧），裁后保留最新两条
    // ≈123 KiB ≤ 预算。原夹具 3×300 KiB 是按 512 KiB 预算定的——新预算下单条就超
    // 整页，而 trim 永不丢最后一条（SessionRoutes.scala:41
    // `dropCount < messages.size - 1` 不变量），bytes<=cap 断言必然红；超预算单条
    // 的行为由下一个用例显式钉住。
    val big = "x" * (60 * 1024)
    store
      .appendUiMessages(sid, (1 to 3).toList.map(i => UiMessage.User(s"$i:$big", timestamp = i.toLong)))
      .unsafeRunSync()
    store.flushPendingUiWrites.unsafeRunSync()
    val resp = app.run(req(s"/api/sessions/$sid/history?latest=true&limit=50")).unsafeRunSync()
    assertEquals(resp.status, Status.Ok)
    val j = jsonOf(resp)
    val msgs = j.hcursor.downField("messages").as[List[Json]].toOption.get
    assertEquals(j.hcursor.get[Int]("total").toOption, Some(3))
    assertEquals(j.hcursor.get[Boolean]("truncated").toOption, Some(true))
    assertEquals(j.hcursor.get[Int]("byteCap").toOption, Some(SessionRoutes.HistoryResponseByteCap))
    assert(msgs.size < 3, s"byte cap must drop oldest messages, got ${msgs.size}")
    val bytes = msgs.asJson.noSpaces.getBytes("UTF-8").length
    assert(bytes <= SessionRoutes.HistoryResponseByteCap, s"messages bytes $bytes > cap")
    assertEquals(j.hcursor.get[Int]("offset").toOption, Some(3 - msgs.size))
    // newest message kept
    assert(msgs.last.noSpaces.contains("3:"))

  test("P1-2: single message over the whole page budget keeps newest tail (trim never empties)"):
    // #5848 批3 新预算（128 KiB）下的显式契约：trim 只整条丢最旧、永不丢到空页
    // （trimHistoryMessagesToBytes 的 `dropCount < messages.size - 1` 不变量，
    // SessionRoutes.scala:41）；REST 腿不做单条内截断——单条超整页预算时原样保留，
    // truncated=false（无整条可裁）。本用例把原夹具对新预算的无意依赖显式化。
    val sid = store.createSession("byte cap oversized single").unsafeRunSync().id
    store
      .appendUiMessages(sid, List(UiMessage.User("x" * (300 * 1024), timestamp = 1L)))
      .unsafeRunSync()
    store.flushPendingUiWrites.unsafeRunSync()
    val resp = app.run(req(s"/api/sessions/$sid/history?latest=true&limit=50")).unsafeRunSync()
    assertEquals(resp.status, Status.Ok)
    val j = jsonOf(resp)
    val msgs = j.hcursor.downField("messages").as[List[Json]].toOption.get
    assertEquals(j.hcursor.get[Int]("total").toOption, Some(1))
    assertEquals(j.hcursor.get[Boolean]("truncated").toOption, Some(false))
    assertEquals(j.hcursor.get[Int]("offset").toOption, Some(0))
    assertEquals(msgs.size, 1)
    assertEquals(msgs.head.hcursor.get[String]("text").toOption.get.length, 300 * 1024)
    assertEquals(j.hcursor.get[Int]("byteCap").toOption, Some(SessionRoutes.HistoryResponseByteCap))

  test("P1-2: REST history over tunnel rejects limit=all / limit=0 with 400 JSON"):
    val sid = store.createSession("tunnel reject").unsafeRunSync().id
    store.appendUiMessages(sid, List(UiMessage.User("hi", timestamp = 1L))).unsafeRunSync()
    TunnelOriginMark.arm()
    val (name, value) = TunnelOriginMark.injectHeader.getOrElse(fail("mark not armed"))
    val mark = Header.Raw(CIString(name), value)
    for path <- List(s"/api/sessions/$sid/history?limit=all", s"/api/sessions/$sid/history?limit=0") do
      val resp = app.run(req(path, List(mark))).unsafeRunSync()
      assertEquals(resp.status, Status.BadRequest, s"$path over tunnel must be rejected")
      val j = jsonOf(resp)
      assertEquals(j.hcursor.get[String]("error").toOption, Some("limit_unbounded_rejected"))
    // local direct (no tunnel mark) keeps the unlimited spelling
    val local = app.run(req(s"/api/sessions/$sid/history?limit=all")).unsafeRunSync()
    assertEquals(local.status, Status.Ok)
    assertEquals(jsonOf(local).hcursor.get[Int]("total").toOption, Some(1))

  test("trimHistoryMessagesToBytes helper: keeps newest tail within cap"):
    val msgs: List[UiMessage] = (1 to 5).toList.map(i => UiMessage.User("y" * (100 * 1024), timestamp = i.toLong))
    val perMsg = msgs.head.asJson.noSpaces.getBytes("UTF-8").length
    val cap = perMsg * 2 + 16
    val (kept, dropped) = SessionRoutes.trimHistoryMessagesToBytes(msgs, cap)
    assertEquals(kept.size, 2)
    assertEquals(dropped, 3)
    assertEquals(kept.map(_.asInstanceOf[UiMessage.User].timestamp), List(4L, 5L))
    val (all, noneDropped) = SessionRoutes.trimHistoryMessagesToBytes(msgs.take(1), cap)
    assertEquals(all.size, 1)
    assertEquals(noneDropped, 0)

end SessionHistoryByteCapSpec
