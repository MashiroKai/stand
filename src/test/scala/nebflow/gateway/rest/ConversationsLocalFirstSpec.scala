package nebflow.gateway.rest

import cats.effect.IO
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.neblink.core.{
  AgentMessagingConfig,
  ConversationSummary,
  MessageSummary,
  NeblinkClient,
  NeblinkServerConfig
}
import nebflow.neblink.social.FriendService
import nebflow.shared.{FriendSummary, NebflowServiceConfig, PathUtil, ServiceLlmConfig, ThinkingConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import scala.concurrent.duration.*

/**
 * 会话列表**本地优先 + 云端增量对账**（本地优先批 2026-12-14）。
 *
 * 事故背景：2026-12-14 20:36:44 / 20:40:22 两次 NebLink REST 熔断
 * （`error=NebLink REST proxy backup circuit open`）期间，会话列表直接显示为空 ——
 * 本机明明有会话，前端却拿不到任何一行，也无从知道「这是本机记录还是刚取回的」。
 *
 * 钉死的判据（逐条对应验收）：
 *  1. 本机有行 ⇒ 即使上游不可达也 **200 + 本机行**（`sync.source=local`），
 *     **不**返回空列表、**不**折 502；
 *  2. 本机无行 + 上游失败 ⇒ **502** + `code=neblink_upstream_failed`（前端进错误态，
 *     不画「暂无会话」—— empty-state-must-not-lie 的既有一半，本批不得回退）；
 *  3. 状态字段如实：`lastSyncedAt` 只在**成功**取到上游后才有值；后台对账失败后
 *     `upstreamOk=false` + `upstreamError` 带原因；
 *  4. 本机快照在成功取上游后被刷新（并落盘同步时刻）⇒ 第二次请求即 `source=local`；
 *  5. 向后兼容：**不带** `envelope` 时仍逐字返回行数组（既有调用方零改动）。
 */
class ConversationsLocalFirstSpec extends CatsEffectSuite:

  private val TestToken = "tkn-local-first-spec"

  /** 必然连接失败的地址（未监听端口）：模拟熔断 / 上游不可达。 */
  private val DeadUrl = "http://127.0.0.1:1"

  private var tmpDir: java.nio.file.Path = null
  private var savedRoot: os.Path = scala.compiletime.uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    tmpDir = Files.createTempDirectory("conv-local-first-spec")
    PathUtil.setDataRoot(os.Path(tmpDir, os.pwd))

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(os.Path(tmpDir, os.pwd))
    super.afterEach(context)

  override def munitIOTimeout: FiniteDuration = 120.seconds

  // ── 夹具 ────────────────────────────────────────────────

  private def conv(id: String, uid: String, name: String, lastId: Long): ConversationSummary =
    ConversationSummary(
      conversationId = id,
      friend = FriendSummary(userId = uid, username = uid, displayName = name),
      lastMessage = Some(
        MessageSummary(
          id = lastId,
          senderId = uid,
          kind = "text",
          body = s"msg-$lastId",
          createdAt = 1_700_000_000_000L + lastId
        )
      ),
      unreadCount = 1
    )

  /** 本机快照里塞两行（等同历史 ingest 留下的 `conversations` 表内容）。 */
  private def seedLocal(fs: FriendService): IO[Unit] =
    fs.historyStore
      .upsertConversationSummaries(List(conv("c-u1", "u1", "林小满", 11), conv("c-u2", "u2", "三号", 12)))
      .flatMap {
        case Right(_) => IO.unit
        case Left(err) => IO.raiseError(new RuntimeException(s"seed local failed: ${err.code} ${err.message}"))
      }

  private def mkResources(fs: Option[FriendService]): SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = null,
      projectRoot = os.pwd,
      thinkingConfigRef = cats.effect.Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(os.temp.dir() / "conv-local-first-archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
      friendService = fs
    )

  private def runGet(
    fs: FriendService,
    query: String = "",
    ms: Option[nebflow.neblink.core.NeblinkService] = None
  ): IO[Response[IO]] =
    val config = NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
    val routes = new RestApiRoutes(
      tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
      configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](config),
      sharedResources = mkResources(Some(fs)),
      sessionStore = null,
      wsRoutes = null,
      neblinkService = ms
    )
    val req = Request[IO](Method.GET, Uri.unsafeFromString(s"/conversations$query"))
      .withHeaders(Headers("Authorization" -> s"Bearer $TestToken"))
    routes.routes(req).value.map(_.getOrElse(fail("route fell through")))

  private def bodyOf(resp: Response[IO]): IO[Json] =
    resp.bodyText.compile.string.flatMap { s =>
      if s.trim.isEmpty then IO.pure(Json.obj())
      else IO.fromEither(io.circe.parser.parse(s).left.map(e => new RuntimeException(e.getMessage)))
    }

  /** 已配置的 NeblinkService（`friendErr` 的 502 / 404 分叉判据 = 「配过 NebLink 没有」）。 */
  private def withConfiguredService[A](body: nebflow.neblink.core.NeblinkService => IO[A]): IO[A] =
    cats.effect.std.Dispatcher.parallel[IO].use { dispatcher =>
      for
        ms <- nebflow.neblink.core.NeblinkService.create(0, dispatcher)
        _ <- ms.updateConfig(
          _.copy(
            enabled = true,
            neblinkServer = Some(NeblinkServerConfig(url = "http://127.0.0.1:9", networkId = "n1", secret = "s"))
          )
        )
        out <- body(ms)
      yield out
    }

  private def mkPair(url: String): (NeblinkClient, FriendService) =
    val client = new NeblinkClient(NeblinkServerConfig(url = url, networkId = "n1", secret = "spec-secret"), 8080)
    (client, new FriendService(IO.pure(Some(client)), AgentMessagingConfig()))

  private def mkService(url: String): FriendService = mkPair(url)._2

  /** 设备登录（`FriendService.listConversations` 走 `withSession`，无会话即 "Not logged in"）。 */
  private def login(client: NeblinkClient): IO[Unit] =
    client.login("d1", "spec", "windows", Nil).void

  /** 轮询等待条件成立（后台对账腿的落位判据；最多 5s，命中即返回）。 */
  private def awaitTrue(label: String, remaining: Int = 50)(probe: IO[Boolean]): IO[Boolean] =
    probe.flatMap {
      case true => IO.pure(true)
      case false =>
        if remaining <= 0 then IO.raiseError(new RuntimeException(s"timed out waiting for $label"))
        else IO.sleep(100.millis) *> awaitTrue(label, remaining - 1)(probe)
    }

  /** 极小 mock 上游：设备登录恒成功，`GET /api/conversations` 按给的 (status, body) 应答。 */
  private def withUpstream[A](rows: String, status: Int = 200)(use: String => IO[A]): IO[A] =
    withUpstreamRaw(rows, status)(use)

  private def withUpstreamRaw[A](rows: String, status: Int)(use: String => IO[A]): IO[A] =
    IO.blocking {
      val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
      // `NeblinkClient.withSessionJson` 先走一次设备登录握手 ⇒ mock 必须应答它，
      // 否则上游腿恒「未登录」，本 spec 就测不到 200 的那一半。
      server.createContext(
        "/api/device/login",
        (ex: HttpExchange) =>
          val out =
            "{\"token\":\"t0k\",\"networkId\":\"n1\",\"deviceId\":\"d1\",\"peers\":[]}".getBytes(StandardCharsets.UTF_8)
          ex.getResponseHeaders.add("Content-Type", "application/json")
          ex.sendResponseHeaders(200, out.length.toLong)
          val os0 = ex.getResponseBody
          try os0.write(out)
          finally os0.close()
      )
      server.createContext(
        "/api/conversations",
        (ex: HttpExchange) =>
          val out = rows.getBytes(StandardCharsets.UTF_8)
          ex.getResponseHeaders.add("Content-Type", "application/json")
          ex.sendResponseHeaders(status, out.length.toLong)
          val os0 = ex.getResponseBody
          try os0.write(out)
          finally os0.close()
      )
      server.start()
      server
    }.flatMap { server =>
      val url = s"http://127.0.0.1:${server.getAddress.getPort}"
      use(url).guarantee(IO.blocking(server.stop(0)))
    }

  // ── 判据 1：本机有行 + 上游不可达 ⇒ 200 + 本机行（不返回空列表）────────
  test("local rows + upstream unreachable -> 200 with local rows (source=local, never an empty list)") {
    val fs = mkService(DeadUrl)
    for
      _ <- seedLocal(fs)
      resp1 <- runGet(fs, "?envelope=1")
      json1 <- bodyOf(resp1)
      convs1 = json1.hcursor.downField("conversations").as[List[Json]].getOrElse(Nil)
      sync1 = json1.hcursor.downField("sync")
      // 后台对账会立刻失败（连接被拒）⇒ upstreamOk 在一个拍内翻 false
      _ <- awaitTrue("upstreamOk=false after background reconcile")(
        runGet(fs, "?envelope=1").flatMap(bodyOf).map { j =>
          j.hcursor.downField("sync").downField("upstreamOk").as[Boolean].toOption.contains(false)
        }
      )
      resp2 <- runGet(fs, "?envelope=1")
      json2 <- bodyOf(resp2)
      convs2 = json2.hcursor.downField("conversations").as[List[Json]].getOrElse(Nil)
      sync2 = json2.hcursor.downField("sync")
    yield
      assertEquals(resp1.status, Status.Ok)
      assertEquals(convs1.size, 2)
      assertEquals(sync1.downField("source").as[String].toOption, Some("local"))
      // 本机从未成功同步过 ⇒ 0（不假装「刚刚同步」）
      assertEquals(sync1.downField("lastSyncedAt").as[Long].toOption, Some(0L))
      assertEquals(resp2.status, Status.Ok)
      assertEquals(convs2.size, 2) // 上游失败**不**把行抹成空列表
      assertEquals(sync2.downField("source").as[String].toOption, Some("local"))
      assertEquals(sync2.downField("localSnapshot").as[Boolean].toOption, Some(true))
      assertEquals(sync2.downField("upstreamOk").as[Boolean].toOption, Some(false))
      assert(
        sync2.downField("upstreamError").as[String].toOption.exists(_.nonEmpty),
        s"upstreamError must carry the reason: ${json2.noSpaces}"
      )
  }

  // ── 判据 2：本机为空 + 上游失败 ⇒ 502 + code（不谎报空）────────────────
  test("no local rows + upstream failure -> 502 with code=neblink_upstream_failed") {
    // 熔断期的真实形态 = 上游**在线但答复失败**（REST 代理回失败），不是「连不上」：
    // 「连不上」在客户端侧是 "Not logged in" ⇒ 401 登录面，那是另一条既有分态。
    withUpstream("""{"error":"NebLink REST proxy backup circuit open"}""", status = 503) { url =>
      val (client, fs) = mkPair(url) // 不 seed：本机确实没有会话
      withConfiguredService { ms =>
        for
          _ <- login(client)
          resp <- runGet(fs, "?envelope=1", Some(ms))
          json <- bodyOf(resp)
        yield
          assertEquals(resp.status, Status.BadGateway, s"body=${json.noSpaces}")
          assertEquals(json.hcursor.downField("code").as[String].toOption, Some("neblink_upstream_failed"))
      }
    }
  }

  // ── 判据 3+4：本机为空 + 上游成功 ⇒ source=upstream，随后本地快照生效 ────
  test("empty local + upstream ok -> source=upstream, snapshot persisted, next read is source=local") {
    val rows =
      """[{"conversationId":"c-u7","friend":{"userId":"u7","username":"up7","display_name":"上游七号","avatar":null},"lastMessage":null,"unreadCount":0},
        |{"conversationId":"c-u8","friend":{"userId":"u8","username":"up8","display_name":"上游八号","avatar":null},"lastMessage":null,"unreadCount":0}]""".stripMargin
        .replaceAll("\\n\\s*", "")
    withUpstream(rows) { url =>
      val (client, fs) = mkPair(url)
      withConfiguredService { ms =>
        for
          _ <- login(client)
          resp1 <- runGet(fs, "?envelope=1", Some(ms))
          json1 <- bodyOf(resp1)
          sync1 = json1.hcursor.downField("sync")
          localRows <- fs.historyStore.listOfflineConversations()
          syncedAt <- fs.historyStore.conversationSyncedAt
          resp2 <- runGet(fs, "?envelope=1")
          json2 <- bodyOf(resp2)
          sync2 = json2.hcursor.downField("sync")
          convs2 = json2.hcursor.downField("conversations").as[List[Json]].getOrElse(Nil)
        yield
          assertEquals(resp1.status, Status.Ok, s"body=${json1.noSpaces}")
          assertEquals(sync1.downField("source").as[String].toOption, Some("upstream"))
          assertEquals(sync1.downField("upstreamOk").as[Boolean].toOption, Some(true))
          assert(sync1.downField("lastSyncedAt").as[Long].toOption.exists(_ > 0L), "lastSyncedAt must be stamped")
          // 判据 4：成功取上游后本机快照被刷新（不是只回给前端就丢）
          assertEquals(localRows.toOption.map(_.size), Some(2))
          assert(syncedAt.toOption.flatten.exists(_ > 0L), "sync stamp must be persisted to the meta table")
          // 第二次请求走本地优先：source=local 且行数一致
          assertEquals(resp2.status, Status.Ok)
          assertEquals(sync2.downField("source").as[String].toOption, Some("local"))
          assertEquals(convs2.size, 2)
      }
    }
  }

  // ── 判据 5：向后兼容（不带 envelope ⇒ 裸行数组）────────────────────────
  test("without envelope the response stays a bare array (backward compatible)") {
    val fs = mkService(DeadUrl)
    for
      _ <- seedLocal(fs)
      resp <- runGet(fs)
      json <- bodyOf(resp)
    yield
      assertEquals(resp.status, Status.Ok)
      assert(json.isArray, s"legacy shape must stay an array: ${json.noSpaces}")
      assertEquals(json.asArray.map(_.size), Some(2))
  }
