package nebflow.gateway

import cats.effect.{IO, Ref}
import cats.effect.std.Dispatcher
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.SessionStore
import nebflow.core.compact.HistoryArchiver
import nebflow.core.project.{ProjectDef, ProjectStore}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.llm.ModelCandidate
import nebflow.shared.*
import nebflow.testsupport.TestPort
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization
import org.typelevel.ci.CIString

import java.nio.file.Files

/**
 * 本机控制台判定/能力标记与本地应用启动接口门（作者 2026-12-16）：
 *  - `LocalConsole.isLocal` 判据矩阵（环回 / LAN / 无 remote 的隧道 HTTP / 隧道标记的环回 WS）；
 *  - `GET /api/console-origin` 能力标记；
 *  - `POST /api/projects/<name>/open-in-app` 与 `GET /api/project-open-apps`：本机放行、
 *    非本机 403 且不探测/不启动任何本机进程。
 */
class LocalConsoleRoutesSpec extends CatsEffectSuite:

  private val Token = "local-console-spec-token"
  private var tmpDir: os.Path = null
  private var savedRoot: os.Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmpDir = os.Path(Files.createTempDirectory("nb-local-console"))
    PathUtil.setDataRoot(tmpDir)

  override def afterEach(context: munit.AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    try
      if java.nio.file.Files.exists(tmpDir.toNIO) then
        import scala.jdk.CollectionConverters.*
        val stream = java.nio.file.Files.walk(tmpDir.toNIO)
        try
          stream.iterator().asScala.toList.sortBy(_.toString.length).reverse.foreach { f =>
            try f.toFile.setWritable(true)
            catch case _: Throwable => ()
            try java.nio.file.Files.deleteIfExists(f)
            catch case _: Throwable => ()
          }
        finally stream.close()
    catch case _: Throwable => ()

  private def registerProject(name: String, ws: os.Path): Unit =
    os.makeDir.all(ws)
    val pd = ProjectDef(name = name, workspace = ws.toString, agentFile = (ws / "AGENTS.md").toString, createdAt = 1L)
    os.write.over(ProjectStore.projectJsonPath(name), pd.asJson.noSpaces, createFolders = true)

  private def mkResources: SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = null,
      projectRoot = os.pwd,
      thinkingConfigRef = Ref.unsafe[IO, ThinkingConfig](ThinkingConfig()),
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(tmpDir / "archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = Ref.unsafe[IO, Boolean](false),
      friendService = None
    )

  private def mkRoutes(dispatcher: Dispatcher[IO]): IO[HttpRoutes[IO]] =
    for sessions <- GatewaySessionStore.create()
    yield
      val api = new RestApiRoutes(
        tokenRef = Ref.unsafe[IO, String](Token),
        sessions = sessions,
        configRef = Ref.unsafe[IO, NebflowServiceConfig](
          NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
        ),
        sharedResources = mkResources,
        sessionStore = new SessionStore(tmpDir / "sessions", tmpDir / "tasks"),
        wsRoutes = null,
        neblinkService = None
      )
      api.routes

  private def call(
    routes: HttpRoutes[IO],
    method: Method,
    uri: String,
    remote: Option[com.comcast.ip4s.SocketAddress[com.comcast.ip4s.IpAddress]],
    body: Option[Json] = None,
    extraHeaders: List[Header.Raw] = Nil
  ): IO[Response[IO]] =
    val base = Request[IO](method = method, uri = Uri.unsafeFromString(uri))
      .putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, Token)))
    val withBody = body.fold(base)(b => base.withEntity(b))
    val withHeaders = extraHeaders.foldLeft(withBody)((r, h) => r.putHeaders(h))
    routes.orNotFound.run(SpecRequests.withRemote(withHeaders, remote))

  private def tunnelMarkHeader: Header.Raw =
    TunnelOriginMark.arm()
    val armed = TunnelOriginMark.armedValue.getOrElse(sys.error("tunnel mark failed to arm"))
    Header.Raw(CIString(TunnelOriginMark.headerName), armed)

  test("LocalConsole.isLocal: loopback socket is local; LAN, tunnel HTTP and marked loopback are not") {
    val base = Request[IO](Method.GET, Uri.unsafeFromString("/console-origin"))
    assert(LocalConsole.isLocal(SpecRequests.withRemote(base, Some(SpecRequests.LoopbackV4))))
    assert(LocalConsole.isLocal(SpecRequests.withRemote(base, Some(SpecRequests.LoopbackV6))))
    assert(LocalConsole.isLocal(SpecRequests.withRemote(base, Some(SpecRequests.LoopbackMapped))))
    assert(!LocalConsole.isLocal(SpecRequests.withRemote(base, Some(SpecRequests.Lan))))
    assert(!LocalConsole.isLocal(SpecRequests.withRemote(base, Some(SpecRequests.Public))))
    assert(!LocalConsole.isLocal(SpecRequests.withRemote(base, None)))
    val marked = SpecRequests
      .withRemote(base, Some(SpecRequests.LoopbackV4))
      .putHeaders(tunnelMarkHeader)
    assert(!LocalConsole.isLocal(marked), "tunnel-marked loopback (relay WS leg) must not count as local")
  }

  test("GET /api/console-origin reports the engine-side local marker") {
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        local <- call(routes, Method.GET, "/console-origin", Some(SpecRequests.LoopbackV4))
        localBody <- local.as[Json]
        lan <- call(routes, Method.GET, "/console-origin", Some(SpecRequests.Lan))
        lanBody <- lan.as[Json]
        tunnel <- call(routes, Method.GET, "/console-origin", None)
        tunnelBody <- tunnel.as[Json]
        marked <- call(
          routes,
          Method.GET,
          "/console-origin",
          Some(SpecRequests.LoopbackV4),
          extraHeaders = List(tunnelMarkHeader)
        )
        markedBody <- marked.as[Json]
      yield
        assertEquals(local.status, Status.Ok)
        assertEquals(localBody.hcursor.get[Boolean]("local").toOption, Some(true))
        assertEquals(lan.status, Status.Ok)
        assertEquals(lanBody.hcursor.get[Boolean]("local").toOption, Some(false))
        assertEquals(tunnel.status, Status.Ok)
        assertEquals(tunnelBody.hcursor.get[Boolean]("local").toOption, Some(false))
        assertEquals(marked.status, Status.Ok)
        assertEquals(markedBody.hcursor.get[Boolean]("local").toOption, Some(false))
    }
  }

  test("open-in-app actions: loopback passes the gate; non-local origins are refused with 403 and no launch") {
    val ws = tmpDir / "proj"
    registerProject("gateproj", ws)
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        // 本机探测面放行（只有探测，无进程启动）。
        localApps <- call(routes, Method.GET, "/project-open-apps", Some(SpecRequests.LoopbackV4))
        localAppsBody <- localApps.as[Json]
        lanApps <- call(routes, Method.GET, "/project-open-apps", Some(SpecRequests.Lan))
        lanAppsBody <- lanApps.as[Json]
        markedApps <- call(
          routes,
          Method.GET,
          "/project-open-apps",
          Some(SpecRequests.LoopbackV4),
          extraHeaders = List(tunnelMarkHeader)
        )
        // 本机来源的 open-in-app 过门后落到路径校验（越界路径 400，不是 403；不启动任何进程）。
        localPost <- call(
          routes,
          Method.POST,
          "/projects/gateproj/open-in-app",
          Some(SpecRequests.LoopbackV4),
          body = Some(Json.obj("path" := "/outside/workspace", "app" := "vscode"))
        )
        localPostBody <- localPost.as[Json]
        // 非本机来源（LAN / 隧道 HTTP / 隧道 WS 标记）：一律 403 local-console-only；即使给出真实工作区
        // 路径也必须在路径校验与进程启动之前被拒。
        lanPost <- call(
          routes,
          Method.POST,
          "/projects/gateproj/open-in-app",
          Some(SpecRequests.Lan),
          body = Some(Json.obj("path" := ws.toString, "app" := "file-manager"))
        )
        lanPostBody <- lanPost.as[Json]
        tunnelPost <- call(
          routes,
          Method.POST,
          "/projects/gateproj/open-in-app",
          None,
          body = Some(Json.obj("path" := ws.toString, "app" := "file-manager"))
        )
        tunnelPostBody <- tunnelPost.as[Json]
        markedPost <- call(
          routes,
          Method.POST,
          "/projects/gateproj/open-in-app",
          Some(SpecRequests.LoopbackV4),
          body = Some(Json.obj("path" := ws.toString, "app" := "file-manager")),
          extraHeaders = List(tunnelMarkHeader)
        )
        markedPostBody <- markedPost.as[Json]
        // 图标端点同样设门。
        lanIcon <- call(routes, Method.GET, "/project-open-apps/file-manager/icon", Some(SpecRequests.Lan))
      yield
        assertEquals(localApps.status, Status.Ok)
        assert(localAppsBody.hcursor.downField("apps").focus.exists(_.isArray))
        assertEquals(lanApps.status, Status.Forbidden)
        assertEquals(lanAppsBody.hcursor.get[String]("code").toOption, Some("local-console-only"))
        assertEquals(markedApps.status, Status.Forbidden)
        assertEquals(localPost.status, Status.BadRequest, localPostBody.toString)
        assert(localPostBody.hcursor.get[String]("error").toOption.exists(_.nonEmpty))
        assertEquals(lanPost.status, Status.Forbidden)
        assertEquals(lanPostBody.hcursor.get[String]("code").toOption, Some("local-console-only"))
        assertEquals(lanPostBody.hcursor.get[String]("error").toOption, Some(LocalConsole.RefusedError))
        assertEquals(tunnelPost.status, Status.Forbidden)
        assertEquals(tunnelPostBody.hcursor.get[String]("code").toOption, Some("local-console-only"))
        assertEquals(markedPost.status, Status.Forbidden)
        assertEquals(markedPostBody.hcursor.get[String]("code").toOption, Some("local-console-only"))
        assertEquals(lanIcon.status, Status.Forbidden)
    }
  }

  test("LocalConsole same-origin gate: loopback socket + cross-site Origin is refused (CSRF), same-origin passes") {
    val base = Request[IO](Method.GET, Uri.unsafeFromString("/console-origin"))
    val loopbackPort = TestPort.free()
    val host = Header.Raw(CIString("Host"), s"127.0.0.1:$loopbackPort")
    val evilOrigin = Header.Raw(CIString("Origin"), "http://evil.example")
    val sameOrigin = Header.Raw(CIString("Origin"), s"http://127.0.0.1:$loopbackPort")
    val nullOrigin = Header.Raw(CIString("Origin"), "null")
    // 无 Origin ⇒ 仍算本机（非浏览器调用 / 同源 GET 不带 Origin）。
    val local = SpecRequests.withRemote(base, Some(SpecRequests.LoopbackV4))
    assert(LocalConsole.isLocal(local))
    assert(LocalConsole.isLocal(local.putHeaders(host).putHeaders(sameOrigin)))
    assert(!LocalConsole.isLocal(local.putHeaders(host).putHeaders(evilOrigin)))
    assert(!LocalConsole.isLocal(local.putHeaders(host).putHeaders(nullOrigin)))
    // 缺 Host 但有 Origin ⇒ 无同源可比对 ⇒ 拒绝。
    assert(!LocalConsole.isLocal(local.putHeaders(sameOrigin)))

    val ws = tmpDir / "csrfproj"
    registerProject("csrfproj", ws)
    Dispatcher.parallel[IO].use { d =>
      for
        routes <- mkRoutes(d)
        crossApps <- call(
          routes,
          Method.GET,
          "/project-open-apps",
          Some(SpecRequests.LoopbackV4),
          extraHeaders = List(host, evilOrigin)
        )
        crossAppsBody <- crossApps.as[Json]
        crossPost <- call(
          routes,
          Method.POST,
          "/projects/csrfproj/open-in-app",
          Some(SpecRequests.LoopbackV4),
          body = Some(Json.obj("path" := ws.toString, "app" := "file-manager")),
          extraHeaders = List(host, evilOrigin)
        )
        crossPostBody <- crossPost.as[Json]
        crossOriginMarker <- call(
          routes,
          Method.GET,
          "/console-origin",
          Some(SpecRequests.LoopbackV4),
          extraHeaders = List(host, evilOrigin)
        )
        crossOriginMarkerBody <- crossOriginMarker.as[Json]
        sameOriginApps <- call(
          routes,
          Method.GET,
          "/project-open-apps",
          Some(SpecRequests.LoopbackV4),
          extraHeaders = List(host, sameOrigin)
        )
      yield
        assertEquals(crossApps.status, Status.Forbidden)
        assertEquals(crossAppsBody.hcursor.get[String]("code").toOption, Some("local-console-only"))
        assertEquals(crossPost.status, Status.Forbidden)
        assertEquals(crossPostBody.hcursor.get[String]("code").toOption, Some("local-console-only"))
        assertEquals(crossOriginMarkerBody.hcursor.get[Boolean]("local").toOption, Some(false))
        // 同源 Origin 仍放行。
        assertEquals(sameOriginApps.status, Status.Ok)
    }
  }
end LocalConsoleRoutesSpec
