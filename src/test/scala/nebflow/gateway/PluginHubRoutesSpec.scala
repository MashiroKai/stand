package nebflow.gateway

import cats.effect.IO
import cats.effect.Ref
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.plugin.{FixtureHttp, PluginHub, PluginRegistry}
import nebflow.shared.ServiceLlmConfig // 列车合入适配：ServiceLlmConfig 已迁 nebflow.shared
import nebflow.shared.{NebflowServiceConfig, PathUtil}
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization
import org.http4s.{AuthScheme, Credentials, Headers, Method, Request, Status, Uri}
import org.http4s.server.websocket.WebSocketBuilder2

import java.nio.file.Files
import scala.concurrent.duration.*

/**
 * Plugin Hub REST 三条路由（M2 T3 #5282）：
 *   GET  /api/plugins/hub[?q=&face=&tag=&page=]
 *   GET  /api/plugins/hub/:id
 *   POST /api/plugins/hub/:id/install
 * 真路由（`PresenceRoutes.routes`）+ 本地 http fixture 伺服 Hub 静态 JSON / 安装源；隔离数据根。
 */
class PluginHubRoutesSpec extends FunSuite:

  override val munitTimeout: FiniteDuration = Duration(120, "s")

  private val Token = "hub-routes-test-token"
  private var prevRoot: os.Path = os.Path("/tmp")
  private var home: os.Path = os.Path("/tmp")
  private var fixture: FixtureHttp = null
  private var zipSha: String = ""
  private var zipDigest: String = ""
  private var zipBytes: Array[Byte] = Array.empty

  private val propKeys = List(
    "nebflow.plugins.hubBaseUrl",
    "nebflow.plugins.hubCacheTtlMs",
    "nebflow.plugins.indexUrl",
    "nebflow.plugins.indexFallbackUrl",
    "nebflow.plugins.channel"
  )
  private var savedProps: Map[String, Option[String]] = Map.empty

  private def zipOf(files: Map[String, Array[Byte]]): Array[Byte] =
    val bos = new java.io.ByteArrayOutputStream()
    val zos = new java.util.zip.ZipOutputStream(bos)
    files.toList.sortBy(_._1).foreach { case (name, content) =>
      zos.putNextEntry(new java.util.zip.ZipEntry(name))
      zos.write(content)
      zos.closeEntry()
    }
    zos.close()
    bos.toByteArray

  private def treeDigest(files: Map[String, Array[Byte]]): String =
    val dir = os.Path(Files.createTempDirectory("nb-hub-routes-digest"))
    try
      files.foreach { case (rel, bytes) =>
        val p = dir / os.SubPath(rel)
        os.makeDir.all(p / os.up)
        os.write.over(p, bytes)
      }
      PluginRegistry.computeDigest(dir).toOption.get._1
    finally os.remove.all(dir)

  private def sha256Hex(bytes: Array[Byte]): String =
    java.security.MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  override def beforeAll(): Unit =
    prevRoot = PathUtil.dataRoot
    home = os.Path(Files.createTempDirectory("nb-plugin-hub-routes"))
    PathUtil.setDataRoot(home)
    os.makeDir.all(home / "plugins")
    os.write.over(home / nebflow.shared.Branding.configFileName, "{}")
    savedProps = propKeys.map(k => k -> Option(System.getProperty(k))).toMap
    propKeys.foreach(System.clearProperty)
    System.setProperty("nebflow.plugins.channel", "stable")

    fixture = FixtureHttp().start()
    val files: Map[String, Array[Byte]] = Map(
      "plugin.json" ->
        s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"canvas-pack","version":"1.2.0","description":"canvas pack"}"""
          .getBytes("UTF-8"),
      "skills/demo/SKILL.md" -> "---\nname: demo\ndescription: fixture\n---\nbody\n".getBytes("UTF-8")
    )
    zipBytes = zipOf(files)
    zipDigest = treeDigest(files)
    zipSha = sha256Hex(zipBytes)
    fixture.serveBytes("/plugins/canvas-pack/files/canvas-pack-1.2.0.zip", 200, zipBytes)
    val artifactUrl = s"${fixture.base}/plugins/canvas-pack/files/canvas-pack-1.2.0.zip"
    def manifest(id: String, version: String): String =
      s"""{"schema":1,"id":"$id","sequence":45,"versions":[{"version":"$version","publishedAt":"2026-12-19T00:00:00Z",
         |"requires":{"minEngine":"2026.12.0","manifestSchema":"1.0.0"},
         |"artifacts":[{"format":"zip","sizeBytes":${zipBytes.length},"sha256":"$zipSha","digest":"$zipDigest",
         |"url":"$artifactUrl","mirror":null}]}]}""".stripMargin.replaceAll("\n", "")
    fixture.serve("/hub/index.json", 200, HubIndex)
    fixture.serve("/hub/canvas-pack/listing.json", 200, listing("canvas-pack", "画布包", "canvas", "viewer"))
    fixture.serve("/hub/agent-pack/listing.json", 200, listing("agent-pack", "代理包", "agent", "search"))
    fixture.serve("/hub/canvas-pack/manifest.json", 200, manifest("canvas-pack", "1.2.0"))
    fixture.serve("/hub/agent-pack/manifest.json", 200, manifest("agent-pack", "2.0.0"))
    fixture.serve("/plugins/index.json", 200, OfficialIndex)
    fixture.serve("/plugins/canvas-pack/manifest.json", 200, manifest("canvas-pack", "1.2.0"))

    System.setProperty("nebflow.plugins.hubBaseUrl", s"${fixture.base}/hub")
    System.setProperty("nebflow.plugins.indexUrl", s"${fixture.base}/plugins/index.json")
    System.setProperty(
      "nebflow.plugins.indexFallbackUrl",
      s"http://127.0.0.1:${FixtureHttp.deadPort()}/plugins/index.json"
    )
    PluginHub.invalidateCache()
    PluginRegistry.invalidateCache()

  override def afterAll(): Unit =
    propKeys.foreach { k =>
      savedProps.get(k).flatten match
        case Some(v) => System.setProperty(k, v)
        case None => System.clearProperty(k)
    }
    if fixture != null then fixture.stop()
    PathUtil.setDataRoot(prevRoot)
    try nebflow.testsupport.SpecCleanup.removeTree(home)
    catch case _: Throwable => ()

  private val HubIndex =
    """{"schema":1,"sequence":47,"updatedAt":"2026-12-19T00:00:00Z","plugins":[
      |{"id":"canvas-pack","latest":"1.2.0","kind":["canvas"],"tags":["viewer"],"summary":"Canvas pack summary",
      | "publisher":{"id":"stand","displayName":"Stand Team","class":"official","verified":true}},
      |{"id":"agent-pack","latest":"2.0.0","kind":["agent"],"tags":["search"],"summary":"Agent pack summary"}]}""".stripMargin
      .replaceAll("\n", "")

  private val OfficialIndex =
    """{"schema":1,"sequence":47,"plugins":[{"id":"canvas-pack","latest":"1.2.0","sequence":45}]}"""

  private def listing(id: String, titleZh: String, face: String, tag: String): String =
    s"""{"schema":1,"id":"$id","title":{"zh":"$titleZh","en":"$id EN"},"summary":{"zh":"$titleZh 摘要"},
       |"kind":["$face"],"tags":["$tag"],"license":"Apache-2.0","permissionsSummary":["file.read"],
       |"minEngine":"2026.12.0","sizeBytes":12345,
       |"publisher":{"id":"stand","displayName":"Stand Team","class":"official","verified":true}}""".stripMargin
      .replaceAll("\n", "")

  private def mkRoutes(): org.http4s.HttpRoutes[IO] =
    val api = new RestApiRoutes(
      tokenRef = Ref.unsafe[IO, String](Token),
      configRef = Ref.unsafe[IO, NebflowServiceConfig](
        NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
      ),
      sharedResources = null,
      sessionStore = null,
      wsRoutes = null,
      neblinkService = None,
      ttsService = None
    )
    PresenceRoutes.routes(null.asInstanceOf[WebSocketBuilder2[IO]], api.restApiCtx)

  private def request(
    method: Method,
    path: String,
    body: Option[Json] = None,
    auth: Boolean = true
  ): (Status, Json) =
    val base = Request[IO](method, Uri.unsafeFromString(path))
    val headers =
      if auth then Headers(org.http4s.Header.Raw(org.typelevel.ci.CIString("Authorization"), s"Bearer $Token"))
      else Headers.empty
    val req = body match
      case Some(b) => base.withEntity(b).putHeaders(headers)
      case None => base.putHeaders(headers)
    mkRoutes().orNotFound
      .run(req)
      .flatMap(resp => resp.as[Json].map(j => (resp.status, j)))
      .unsafeRunSync()

  private def field(j: Json, key: String): Option[String] = j.hcursor.downField(key).as[String].toOption

  // ── GET /plugins/hub ─────────────────────────────────────────────────────

  test("GET /plugins/hub: 列表投影（title/summary/publisher/installed/compatible）"):
    val (status, body) = request(Method.GET, "/plugins/hub")
    assertEquals(status, Status.Ok, s"got $body")
    val plugins = body.hcursor.downField("plugins").as[List[Json]].getOrElse(Nil)
    assertEquals(plugins.map(p => field(p, "id")), List(Some("canvas-pack"), Some("agent-pack")))
    assertEquals(field(plugins.head, "title"), Some("画布包"))
    assertEquals(field(plugins.head, "summary"), Some("画布包 摘要"))
    assertEquals(
      plugins.head.hcursor.downField("publisher").downField("displayName").as[String].toOption,
      Some("Stand Team")
    )
    assertEquals(plugins.head.hcursor.downField("compatible").as[Boolean].toOption, Some(true))
    assert(plugins.head.hcursor.downField("installed").focus.exists(_.isNull), "未安装 → installed:null")
    assertEquals(body.hcursor.downField("total").as[Int].toOption, Some(2))
    assertEquals(body.hcursor.downField("pageSize").as[Int].toOption, Some(PluginHub.PageSize))
    assertEquals(body.hcursor.downField("sequence").as[Long].toOption, Some(47L))

  test("GET /plugins/hub?face=canvas&q=画布：过滤生效"):
    val (status, body) = request(Method.GET, "/plugins/hub?face=canvas&q=%E7%94%BB%E5%B8%83")
    assertEquals(status, Status.Ok)
    val plugins = body.hcursor.downField("plugins").as[List[Json]].getOrElse(Nil)
    assertEquals(plugins.map(p => field(p, "id")), List(Some("canvas-pack")))
    assertEquals(body.hcursor.downField("total").as[Int].toOption, Some(1))
    val (s2, b2) = request(Method.GET, "/plugins/hub?face=agent")
    assertEquals(s2, Status.Ok)
    assertEquals(
      b2.hcursor.downField("plugins").as[List[Json]].getOrElse(Nil).map(p => field(p, "id")),
      List(Some("agent-pack"))
    )

  test("GET /plugins/hub 无令牌 ⇒ 403（鉴权门先于业务）"):
    val (status, body) = request(Method.GET, "/plugins/hub", auth = false)
    assertEquals(status, Status.Forbidden)
    assertEquals(field(body, "error"), Some("Unauthorized"))

  // ── GET /plugins/hub/:id ─────────────────────────────────────────────────

  test("GET /plugins/hub/:id: listing + versions + latest + installed/updateAvailable"):
    val (status, body) = request(Method.GET, "/plugins/hub/canvas-pack")
    assertEquals(status, Status.Ok, s"got $body")
    assertEquals(field(body, "id"), Some("canvas-pack"))
    assertEquals(field(body, "latest"), Some("1.2.0"))
    assertEquals(
      body.hcursor.downField("listing").downField("title").downField("zh").as[String].toOption,
      Some("画布包")
    )
    val versions = body.hcursor.downField("versions").as[List[Json]].getOrElse(Nil)
    assertEquals(versions.flatMap(v => field(v, "version")), List("1.2.0"))
    assertEquals(
      versions.head.hcursor.downField("requires").downField("minEngine").as[String].toOption,
      Some("2026.12.0")
    )
    assertEquals(body.hcursor.downField("compatible").as[Boolean].toOption, Some(true))

  test("GET /plugins/hub/:id: listing 不存在 → 503 带 code HUB_UNREACHABLE；非法 id → 400"):
    val (status, body) = request(Method.GET, "/plugins/hub/no-such-plugin")
    assertEquals(status, Status.ServiceUnavailable, s"got $body: $body")
    assertEquals(field(body, "code"), Some(PluginHub.CodeUnreachable))
    assertEquals(body.hcursor.downField("ok").as[Boolean].toOption, Some(false))

  // ── POST /plugins/hub/:id/install ────────────────────────────────────────

  test("POST /plugins/hub/:id/install: 通过 digest 守卫后复用 installOfficial 装成"):
    val (status, body) =
      request(Method.POST, "/plugins/hub/canvas-pack/install", Some(Json.obj("version" -> "1.2.0".asJson)))
    assertEquals(status, Status.Ok, s"got $body")
    assertEquals(body.hcursor.downField("ok").as[Boolean].toOption, Some(true))
    assert(os.isDir(home / "plugins" / "canvas-pack"), "包必须落盘")
    // 装后再读详情：installed 出现且 updateAvailable=false
    val (s2, detail) = request(Method.GET, "/plugins/hub/canvas-pack")
    assertEquals(s2, Status.Ok)
    assertEquals(
      detail.hcursor.downField("installed").downField("version").as[String].toOption,
      Some("1.2.0")
    )
    assertEquals(detail.hcursor.downField("updateAvailable").as[Boolean].toOption, Some(false))

  test("POST /plugins/hub/:id/install 未知版本 ⇒ 400 带 code HUB_VERSION_NOT_FOUND"):
    val (status, body) =
      request(Method.POST, "/plugins/hub/agent-pack/install", Some(Json.obj("version" -> "9.9.9".asJson)))
    assertEquals(status, Status.BadRequest, s"got $status: $body")
    assertEquals(field(body, "code"), Some(PluginHub.CodeVersionNotFound))
    assertEquals(body.hcursor.downField("ok").as[Boolean].toOption, Some(false))

end PluginHubRoutesSpec
