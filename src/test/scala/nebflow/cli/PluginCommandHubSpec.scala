package nebflow.cli

import cats.effect.unsafe.implicits.global
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import munit.FunSuite

import java.net.InetSocketAddress
import java.util.concurrent.Executors
import scala.collection.mutable

/**
 * CLI 市场面（M2 T3 #5282）：`stand plugin search` / `stand plugin info`
 * 走 gateway `/api/plugins/hub*`（本地 HTTP fixture 伺服 JSON，零真网关）。
 */
class PluginCommandHubSpec extends FunSuite:

  private var server: HttpServer = null
  private var port: Int = 0
  private val queries = mutable.ListBuffer.empty[(String, String)]

  private val ListBody =
    """{"sequence":47,"updatedAt":"2026-12-19T00:00:00Z","total":2,"page":1,"pageSize":24,"totalPages":1,
      |"plugins":[
      |{"id":"canvas-pack","latest":"1.2.0","title":"画布包","summary":"画布包 摘要","kind":["canvas"],"tags":["viewer"],
      | "compatible":true,"installed":{"name":"canvas-pack","version":"1.0.0","updateAvailable":true}},
      |{"id":"agent-pack","latest":"2.0.0","title":"","summary":"Agent summary","kind":["agent"],"tags":["search"],
      | "compatible":true,"installed":null}]}""".stripMargin.replaceAll("\n", "")

  private val DetailBody =
    """{"id":"canvas-pack","listing":{"schema":1,"id":"canvas-pack","title":{"zh":"画布包","en":"Canvas Pack"},
      |"summary":{"zh":"画布包 摘要","en":"Canvas summary"},"description":{"zh":"长描述"},
      |"kind":["canvas"],"tags":["viewer"],"license":"Apache-2.0","minEngine":"2026.12.0","sizeBytes":12345,
      |"permissionsSummary":["file.read"],
      |"publisher":{"id":"stand","displayName":"Stand Team","class":"official","verified":true}},
      |"versions":[{"version":"1.2.0","publishedAt":"2026-12-19T00:00:00Z",
      |"requires":{"minEngine":"2026.12.0","manifestSchema":"1.0.0"},"artifacts":[]}],
      |"latest":"1.2.0","installed":{"name":"canvas-pack","version":"1.0.0","blocked":false},
      |"updateAvailable":true,"compatible":true}""".stripMargin.replaceAll("\n", "")

  override def beforeAll(): Unit =
    server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    port = server.getAddress.getPort
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext(
      "/",
      (ex: HttpExchange) =>
        val path = ex.getRequestURI.getPath
        // getRawQuery（线上原样），非 getQuery（JDK 解码视图）——102 行断言验证的正是线上 URL 编码，解码视图永远看不到编码
        val query = Option(ex.getRequestURI.getRawQuery).getOrElse("")
        queries.synchronized { queries += (path -> query) }
        val (status, body) = path match
          case "/api/plugins/hub" => (200, ListBody)
          case "/api/plugins/hub/canvas-pack" => (200, DetailBody)
          case _ => (404, """{"error":"not found"}""")
        val bytes = body.getBytes("UTF-8")
        ex.getResponseHeaders.add("Content-Type", "application/json")
        ex.sendResponseHeaders(status, bytes.length)
        ex.getResponseBody.write(bytes)
        ex.close()
    )
    server.start()

  override def afterAll(): Unit =
    if server != null then server.stop(0)

  private def base: String = s"http://127.0.0.1:$port"

  private def sub(name: String): CliSubcommand =
    PluginCommand.subcommands.find(_.name == name).getOrElse(fail(s"subcommand '$name' missing"))

  private def ctx(
    args: Map[String, String] = Map.empty,
    positional: List[String] = Nil,
    json: Boolean = false,
    client: Option[GatewayClient] = Some(new GatewayClient(base, "tok"))
  ): CliContext =
    CliContext(args, positional, json = json, quiet = false, client = client, configDir = os.pwd)

  private def lastQueryFor(path: String): String =
    queries.synchronized(queries.filter(_._1 == path).lastOption.map(_._2).getOrElse(""))

  test("subcommands 注册 search / info；examples 有入口"):
    assert(PluginCommand.subcommands.exists(_.name == "search"), "search subcommand must exist")
    assert(PluginCommand.subcommands.exists(_.name == "info"), "info subcommand must exist")
    assert(PluginCommand.examples.exists(_.contains("plugin search")), s"examples: ${PluginCommand.examples}")
    assert(PluginCommand.examples.exists(_.contains("plugin info")), s"examples: ${PluginCommand.examples}")

  test("stand plugin search <query> --face --tag --page：GET /api/plugins/hub 带查询参数 + 人读输出"):
    val res = sub("search")
      .run(ctx(args = Map("face" -> "canvas", "tag" -> "viewer", "page" -> "1"), positional = List("画布")))
      .unsafeRunSync()
    res match
      case CliResult.Text(lines) =>
        val text = lines.mkString("\n")
        assert(text.contains("canvas-pack"), s"missing id: $text")
        assert(text.contains("v1.2.0"), s"missing latest: $text")
        assert(text.contains("画布包"), s"missing title: $text")
        assert(text.contains("update available"), s"missing update marker: $text")
        assert(text.contains("agent-pack"), s"missing second entry: $text")
        assert(lines.head.contains("total 2"), s"header: ${lines.head}")
      case other => fail(s"expected Text, got $other")
    val q = lastQueryFor("/api/plugins/hub")
    assert(q.contains("q=%E7%94%BB%E5%B8%83"), s"query must be URL-encoded: $q")
    assert(q.contains("face=canvas") && q.contains("tag=viewer") && q.contains("page=1"), s"filters missing: $q")

  test("stand plugin search --json：原样 JSON 返回"):
    val res = sub("search").run(ctx(json = true)).unsafeRunSync()
    res match
      case CliResult.Json(j) =>
        assertEquals(j.hcursor.downField("total").as[Int].toOption, Some(2))
        assertEquals(
          j.hcursor.downField("plugins").as[List[io.circe.Json]].toOption.map(_.size),
          Some(2)
        )
      case other => fail(s"expected Json, got $other")

  test("stand plugin info <id>：详情人读（摘要/发布者/许可/版本/更新）"):
    val res = sub("info").run(ctx(positional = List("canvas-pack"))).unsafeRunSync()
    res match
      case CliResult.Text(lines) =>
        val text = lines.mkString("\n")
        assert(text.contains("canvas-pack"), s"missing id: $text")
        assert(text.contains("v1.2.0"), s"missing latest: $text")
        assert(text.contains("画布包 摘要"), s"missing summary: $text")
        assert(text.contains("Stand Team"), s"missing publisher: $text")
        assert(text.contains("official"), s"missing publisher class: $text")
        assert(text.contains("Apache-2.0"), s"missing license: $text")
        assert(text.contains("v1.0.0"), s"missing installed version: $text")
        assert(text.contains("update available"), s"missing update hint: $text")
        assert(text.contains("minEngine=2026.12.0"), s"missing version requires: $text")
      case other => fail(s"expected Text, got $other")

  test("stand plugin info <id> --json：原样 JSON 返回"):
    val res = sub("info").run(ctx(positional = List("canvas-pack"), json = true)).unsafeRunSync()
    res match
      case CliResult.Json(j) => assertEquals(j.hcursor.downField("id").as[String].toOption, Some("canvas-pack"))
      case other => fail(s"expected Json, got $other")

  test("离线 / 缺参数：明确错误"):
    sub("search").run(ctx(client = None)).unsafeRunSync() match
      case CliResult.Error(msg, _) => assert(msg.contains("Gateway not running"), msg) // exitCode 默认 1，解构忽略（列车合入适配）
      case other => fail(s"expected Error, got $other")
    sub("info").run(ctx(positional = Nil)).unsafeRunSync() match
      case CliResult.Error(msg, _) => assert(msg.contains("Plugin id required"), msg)
      case other => fail(s"expected Error, got $other")

end PluginCommandHubSpec
