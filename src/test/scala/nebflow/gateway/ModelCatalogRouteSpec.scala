package nebflow.gateway

import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import cats.syntax.semigroupk.*
import com.comcast.ip4s.*
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.llm.{ModelCatalog, ModelCatalogRefresh, ModelCatalogRefreshConfig}
import nebflow.net.{FetchError, FetchOk}
import nebflow.shared.*
import org.http4s.ember.server.EmberServerBuilder
import org.http4s.implicits.*

import java.net.{HttpURLConnection, ServerSocket, SocketTimeoutException, URI}
import java.util.concurrent.atomic.AtomicInteger

/**
 * `POST /api/provider/model-info` 路由契约 spec（provider-model-autofill 批 B）：
 *   - 未认证请求被网关鉴权门拒绝（`withAuth` 既有形状：403 `{"error":"Unauthorized"}`）；
 *   - 合法请求按原始 id 返回命中项（matchedId / contextLength / maxOutputTokens / vision?）；
 *   - 未知 id 不报错（不出现在 map 中，HTTP 200，非 5xx）；超 200 个截断；
 *   - 本路由零出站：请求携带 baseUrl / 存储 provider 指向本地陷阱端口时，陷阱端口收不到任何连接。
 */
class ModelCatalogRouteSpec extends FunSuite:

  private val AuthToken = "fixture-model-info-auth"

  private def noRefreshFetcher: ModelCatalogRefresh.Fetcher =
    (_, _) => Left(FetchError.Transport(new java.net.ConnectException("refresh disabled in spec"), "direct"))

  /** 起一个隔离的 RestApiRoutes + EmberServer，把 request 助手交给测试体。 */
  private def runWithRoutes[A](
    config: NebflowServiceConfig,
    refresh: Option[(ModelCatalogRefreshConfig, ModelCatalogRefresh.Fetcher)] = None
  )(
    f: ((String, String, Option[String]) => IO[(Int, String, Map[String, List[String]])]) => IO[A]
  ): A =
    val root = os.temp.dir(prefix = "model-info-http-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(root)
    ModelCatalog.resetToSeed()
    refresh match
      case Some((cfg, fetcher)) => ModelCatalogRefresh.installForTest(cfg, fetcher)
      case None => ModelCatalogRefresh.installForTest(ModelCatalogRefreshConfig(enabled = false), noRefreshFetcher)
    try
      val configRef = Ref.unsafe[IO, NebflowServiceConfig](config)
      val routes = new RestApiRoutes(
        tokenRef = Ref.unsafe[IO, String](AuthToken),
        configRef = configRef,
        sharedResources = null,
        sessionStore = null,
        wsRoutes = null
      )
      val server = EmberServerBuilder
        .default[IO]
        .withHost(ipv4"127.0.0.1")
        .withPort(port"0")
        .withHttpWebSocketApp(wsb => (routes.routes <+> routes.presenceWsRoutes(wsb)).orNotFound)
      server.build
        .use { s =>
          def request(path: String, body: String, token: Option[String]): IO[(Int, String, Map[String, List[String]])] =
            IO.blocking {
              val conn = URI
                .create(s"http://127.0.0.1:${s.address.getPort}$path")
                .toURL
                .openConnection()
                .asInstanceOf[HttpURLConnection]
              conn.setRequestMethod("POST")
              token.foreach(t => conn.setRequestProperty("Authorization", s"Bearer $t"))
              conn.setRequestProperty("Content-Type", "application/json")
              conn.setRequestProperty("Connection", "close")
              conn.setDoOutput(true)
              val out = conn.getOutputStream
              try out.write(body.getBytes(java.nio.charset.StandardCharsets.UTF_8))
              finally out.close()
              try
                val status = conn.getResponseCode
                val input = if status >= 400 then conn.getErrorStream else conn.getInputStream
                val responseBody =
                  try new String(input.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8)
                  finally input.close()
                val headers = Map("X-Nf-Reason" -> Option(conn.getHeaderField("X-Nf-Reason")).toList)
                (status, responseBody, headers)
              finally conn.disconnect()
            }
          f(request)
        }
        .unsafeRunSync()
    finally
      ModelCatalogRefresh.resetForTest()
      ModelCatalog.resetToSeed()
      PathUtil.setDataRoot(original)
      os.remove.all(root)

  private def parseModels(body: String): io.circe.JsonObject =
    val json = io.circe.parser.parse(body).toOption.getOrElse(fail(s"invalid JSON: $body"))
    json.hcursor.downField("models").as[Json].toOption.flatMap(_.asObject).getOrElse(fail(s"no models object: $body"))

  test("unauthenticated request is rejected by withAuth (403 Unauthorized + reason header)") {
    runWithRoutes(NebflowServiceConfig()) { request =>
      for
        resp <- request("/provider/model-info", """{"models":["gpt-5.5"]}""", None)
        (status, body, headers) = resp
        _ <- IO {
          assertEquals(status, 403, s"gateway auth refusal is 403 (withAuth convention), got $status: $body")
          assertEquals(body, """{"error":"Unauthorized"}""")
          assertEquals(headers.getOrElse("X-Nf-Reason", Nil), List("credential-required"))
        }
      yield ()
    }
  }

  test("authenticated request returns matched entries, omits unknown ids, and never returns 5xx") {
    runWithRoutes(NebflowServiceConfig()) { request =>
      val payload =
        """{"models":["gpt-5.5","anthropic/claude-sonnet-4.5","Llama-3.3-70b-instruct:latest","my-gateway/unknown-model-xyz"]}"""
      for
        resp <- request("/provider/model-info", payload, Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          val models = parseModels(body)
          assertEquals(
            models.keys.toSet,
            Set("gpt-5.5", "anthropic/claude-sonnet-4.5", "Llama-3.3-70b-instruct:latest")
          )

          val gpt = models("gpt-5.5").getOrElse(fail("missing gpt-5.5 entry"))
          assertEquals(gpt.hcursor.downField("matchedId").as[String].toOption, Some("gpt-5-5"))
          assertEquals(gpt.hcursor.downField("contextLength").as[Long].toOption, Some(1050000L))
          assertEquals(gpt.hcursor.downField("maxOutputTokens").as[Long].toOption, Some(128000L))
          assertEquals(gpt.hcursor.downField("vision").as[Boolean].toOption, Some(true))

          val claude = models("anthropic/claude-sonnet-4.5").getOrElse(fail("missing claude entry"))
          assertEquals(claude.hcursor.downField("matchedId").as[String].toOption, Some("claude-sonnet-4-5"))
          assertEquals(claude.hcursor.downField("contextLength").as[Long].toOption, Some(200000L))
          assertEquals(claude.hcursor.downField("maxOutputTokens").as[Long].toOption, Some(64000L))
          assertEquals(claude.hcursor.downField("vision").as[Boolean].toOption, Some(true))

          val llama = models("Llama-3.3-70b-instruct:latest").getOrElse(fail("missing llama entry"))
          assertEquals(llama.hcursor.downField("matchedId").as[String].toOption, Some("llama-3-3-70b-instruct"))
          assertEquals(llama.hcursor.downField("contextLength").as[Long].toOption, Some(128000L))
          assertEquals(llama.hcursor.downField("maxOutputTokens").as[Long].toOption, Some(8192L))
          assert(llama.hcursor.downField("vision").focus.isEmpty, "vision key must be omitted when not true")
        }
      yield ()
    }
  }

  test("unknown-only request returns 200 with an empty models map (not an error, not 5xx)") {
    runWithRoutes(NebflowServiceConfig()) { request =>
      for
        resp <- request("/provider/model-info", """{"models":["my-gateway/unknown-model-xyz"]}""", Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          assertEquals(parseModels(body), io.circe.JsonObject.empty)
        }
      yield ()
    }
  }

  test("more than 200 ids are truncated (id 201 is ignored)") {
    runWithRoutes(NebflowServiceConfig()) { request =>
      val ids = ("gpt-5.5" :: List.fill(199)("unknown-in-list")).toList ++ List("claude-sonnet-4-5")
      assertEquals(ids.length, 201)
      val payload = Json.obj("models" -> ids.asJson).noSpaces
      for
        resp <- request("/provider/model-info", payload, Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          val models = parseModels(body)
          assertEquals(models.keys.toSet, Set("gpt-5.5"), "the 201st id must be truncated")
        }
      yield ()
    }
  }

  test("route performs zero outbound connections (trap loopback listener accepts nothing)") {
    val trap = new ServerSocket(0)
    try
      trap.setSoTimeout(300)
      val baseUrl = s"http://127.0.0.1:${trap.getLocalPort}"
      val config = NebflowServiceConfig(llm =
        ServiceLlmConfig(
          providers = Map(
            "trap" -> ProviderConfig(baseUrl, "trap-key", LlmProtocol.OpenAI, List(ModelConfig("gpt-5.5")))
          )
        )
      )
      runWithRoutes(config) { request =>
        val payload = s"""{"models":["gpt-5.5"],"baseUrl":"$baseUrl","protocol":"openai","name":"trap"}"""
        for
          resp <- request("/provider/model-info", payload, Some(AuthToken))
          (status, body, _) = resp
          _ <- IO {
            assertEquals(status, 200, s"body=$body")
            assert(body.contains("\"matchedId\":\"gpt-5-5\""), s"body=$body")
          }
          // 请求完成后，陷阱端口在 300ms 内不应收到任何连接（accept 超时 = 零出站）。
          timedOut <- IO.blocking {
            try
              val socket = trap.accept()
              socket.close()
              false
            catch case _: SocketTimeoutException => true
          }
          _ <- IO(assert(timedOut, "model-info route must not open any outbound connection"))
        yield ()
      }
    finally trap.close()
  }

  test("gateway alias UTSC/deepseek-flash hits the canonical catalog entry via the route") {
    runWithRoutes(NebflowServiceConfig()) { request =>
      val payload = """{"models":["UTSC/deepseek-flash","UTSC/qwen3.8-flash-next"]}"""
      for
        resp <- request("/provider/model-info", payload, Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          val models = parseModels(body)
          assertEquals(models.keys.toSet, Set("UTSC/deepseek-flash", "UTSC/qwen3.8-flash-next"))
          val ds = models("UTSC/deepseek-flash").getOrElse(fail("missing alias entry"))
          assertEquals(ds.hcursor.downField("matchedId").as[String].toOption, Some("deepseek-flash"))
          assertEquals(ds.hcursor.downField("contextLength").as[Long].toOption, Some(1000000L))
          assertEquals(ds.hcursor.downField("maxOutputTokens").as[Long].toOption, Some(384000L))
          assertEquals(ds.hcursor.downField("vision").as[Boolean].toOption, Some(true))
          val qwen = models("UTSC/qwen3.8-flash-next").getOrElse(fail("missing alias entry"))
          assertEquals(qwen.hcursor.downField("matchedId").as[String].toOption, Some("qwen3-8-flash-next"))
          assertEquals(qwen.hcursor.downField("contextLength").as[Long].toOption, Some(262144L))
        }
      yield ()
    }
  }

  test("local hit performs zero outbound refreshes even when refresh is enabled") {
    val calls = new AtomicInteger(0)
    val fetcher: ModelCatalogRefresh.Fetcher = (_, _) =>
      calls.incrementAndGet()
      Left(FetchError.Transport(new java.net.ConnectException("must not be called"), "direct"))
    val refreshCfg = ModelCatalogRefreshConfig(enabled = true, ttlSec = 600L, timeoutMs = 4000L, minEntries = 1)
    runWithRoutes(NebflowServiceConfig(), Some((refreshCfg, fetcher))) { request =>
      for
        resp <- request("/provider/model-info", """{"models":["gpt-5.5"]}""", Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          assert(body.contains("\"matchedId\":\"gpt-5-5\""), s"body=$body")
          assertEquals(calls.get(), 0, "a local hit must never trigger the refresh fetcher")
        }
      yield ()
    }
  }

  test("miss + TTL expired triggers exactly one refresh and the second lookup returns the new entry") {
    val calls = new AtomicInteger(0)
    val fixtureBody =
      """{"acme":{"models":{"fixture-model-route":{"limit":{"context":222000,"output":9000},"modalities":{"input":["text","image"]}}}}}"""
    val fetcher: ModelCatalogRefresh.Fetcher = (_, _) =>
      calls.incrementAndGet()
      Right(FetchOk(fixtureBody, "direct", fixtureBody.length, 2L))
    val refreshCfg = ModelCatalogRefreshConfig(enabled = true, ttlSec = 600L, timeoutMs = 4000L, minEntries = 1)
    runWithRoutes(NebflowServiceConfig(), Some((refreshCfg, fetcher))) { request =>
      val payload = """{"models":["fixture-model-route"]}"""
      for
        first <- request("/provider/model-info", payload, Some(AuthToken))
        (status1, body1, _) = first
        _ <- IO {
          assertEquals(status1, 200, s"body=$body1")
          val models = parseModels(body1)
          val entry = models("fixture-model-route").getOrElse(fail(s"missing refreshed entry: $body1"))
          assertEquals(entry.hcursor.downField("matchedId").as[String].toOption, Some("fixture-model-route"))
          assertEquals(entry.hcursor.downField("contextLength").as[Long].toOption, Some(222000L))
          assertEquals(entry.hcursor.downField("maxOutputTokens").as[Long].toOption, Some(9000L))
          assertEquals(entry.hcursor.downField("vision").as[Boolean].toOption, Some(true))
          assertEquals(calls.get(), 1)
        }
        second <- request("/provider/model-info", payload, Some(AuthToken))
        (status2, body2, _) = second
        _ <- IO {
          assertEquals(status2, 200, s"body=$body2")
          assert(parseModels(body2).keys.toSet.contains("fixture-model-route"))
          assertEquals(calls.get(), 1, "within TTL a second miss must not hit upstream again")
        }
      yield ()
    }
  }

  test("refresh failure still returns 200 with local hits only and never 5xx") {
    val calls = new AtomicInteger(0)
    val fetcher: ModelCatalogRefresh.Fetcher = (_, _) =>
      calls.incrementAndGet()
      Left(FetchError.Transport(new java.net.ConnectException("offline"), "direct"))
    val refreshCfg = ModelCatalogRefreshConfig(enabled = true, ttlSec = 600L, timeoutMs = 4000L, minEntries = 1)
    val payload = """{"models":["gpt-5.5","unknown-refresh-model-xyz"]}"""
    runWithRoutes(NebflowServiceConfig(), Some((refreshCfg, fetcher))) { request =>
      for
        resp <- request("/provider/model-info", payload, Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          val models = parseModels(body)
          assertEquals(models.keys.toSet, Set("gpt-5.5"), "unknown id stays absent after a failed refresh")
          assertEquals(calls.get(), 1)
        }
      yield ()
    }
  }

  test("malformed body does not 5xx (treated as no ids)") {
    runWithRoutes(NebflowServiceConfig()) { request =>
      for
        resp <- request("/provider/model-info", """{"models":"not-an-array"}""", Some(AuthToken))
        (status, body, _) = resp
        _ <- IO {
          assertEquals(status, 200, s"body=$body")
          assertEquals(parseModels(body), io.circe.JsonObject.empty)
        }
      yield ()
    }
  }

end ModelCatalogRouteSpec
