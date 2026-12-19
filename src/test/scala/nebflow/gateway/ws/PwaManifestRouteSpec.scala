package nebflow.gateway.ws

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.agent.SharedResources
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.gateway.*
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor, ProviderRegistry}
import nebflow.service.ConfigService
import nebflow.shared.*
import org.http4s.{Method, Request, Response, Status, Uri}
import org.typelevel.ci.CIString

import java.nio.charset.StandardCharsets

/**
 * 段 0 S0-5（2026-12-19）—— PWA 安装清单根路由钉。
 *
 * 钉面（真实 WebSocketRoutes 路由表驱动）：
 *  - GET /manifest.webmanifest = 200，Content-Type 为 application/manifest+json
 *    （http4s 扩展名词表不认 .webmanifest，路由层显式钉媒体类型）；
 *  - 响应体是合法清单 JSON（display=standalone，icons 引用的 favicon 文件在同树内
 *    由既有根白名单服务）；
 *  - 引用不带 ?v 参数 ⇒ Cache-Control 走 no-cache（清单更新即时可见）；
 *  - 根白名单不扩权：未知根文件照旧 404。
 */
class PwaManifestRouteSpec extends FunSuite:

  private val TestToken = "pwa-manifest-spec-token"
  private val tempRoot: os.Path = os.pwd / "target" / "test-pwa-manifest"
  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)

  private val NullBackend =
    null.asInstanceOf[sttp.client4.StreamBackend[IO, sttp.capabilities.fs2.Fs2Streams[IO]]]

  private def mkResources: SharedResources =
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
      historyArchiver = HistoryArchiver.fileSystem(os.temp.dir() / "pwa-manifest-spec-archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = new ProviderRegistry(
        cats.effect.Ref
          .unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        NullBackend
      ),
      healthMonitor = ProviderHealthMonitor(null),
      actorSystem = null,
      voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
      friendService = None
    )

  private lazy val routes = new WebSocketRoutes(
    wsb = null,
    sessionService = null,
    agentService = null,
    configService = ConfigService,
    configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](
      NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
    ),
    rateLimiter = null,
    tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
    sessions = GatewaySessionStore.unsafeCreate(),
    fileChangeTracker = null,
    sessionStore = null,
    wsHub = null,
    mcpManager = null,
    sharedResources = mkResources
  )

  private def run(method: Method, path: String): Response[IO] =
    routes.routes(Request[IO](method, Uri.unsafeFromString(path))).value.unsafeRunSync().get

  private def bodyOf(resp: Response[IO]): String =
    new String(resp.body.compile.toList.unsafeRunSync().toArray, StandardCharsets.UTF_8)

  test("GET /manifest.webmanifest = 200 with application/manifest+json") {
    val resp = run(Method.GET, "/manifest.webmanifest")
    assertEquals(resp.status, Status.Ok)
    val ct = resp.headers.get(CIString("Content-Type")).map(_.head.value)
    assertEquals(ct, Some("application/manifest+json"))
    val cc = resp.headers.get(CIString("Cache-Control")).map(_.head.value)
    assertEquals(cc, Some("no-cache"), "unversioned root file must stay no-cache")
    val body = bodyOf(resp)
    assert(clue(body).contains("\"display\""), "manifest body missing display")
    assert(body.contains("\"standalone\""), "manifest display must be standalone")
    assert(
      body.contains("favicon-192.png") && body.contains("favicon-512.png"),
      "manifest icons must reference existing favicons"
    )
  }

  test("whitelisted root favicons remain 200 and unknown root files stay 404") {
    assertEquals(run(Method.GET, "/favicon-192.png").status, Status.Ok)
    assertEquals(run(Method.GET, "/favicon-512.png").status, Status.Ok)
    assertEquals(run(Method.GET, "/nope.webmanifest").status, Status.NotFound)
  }

end PwaManifestRouteSpec
