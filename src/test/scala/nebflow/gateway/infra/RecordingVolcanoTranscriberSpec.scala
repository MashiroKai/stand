package nebflow.gateway.infra

import cats.effect.unsafe.implicits.global
import com.sun.net.httpserver.{HttpExchange, HttpHandler, HttpServer}
import munit.FunSuite
import nebflow.gateway.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

import scala.jdk.CollectionConverters.*

/**
 * 火山录音文件识别适配器（recording-panel 批 1，协议以 stand-bench run_volc.py
 * std 模式实测形状为权威）：submit 请求体（ssd_version=200/300、公网直链、
 * corpus.context 热词）、鉴权头形态（AppID+Token / API Key）、X-Api-Status-Code
 * 状态机（20000001 处理中→query 轮询、20000000 完成）、utterances 毫秒⇒秒 +
 * 说话人标签 S01 归一、45000030/55001010 错误映射、凭据指针读取不泄露明文。
 */
class RecordingVolcanoTranscriberSpec extends FunSuite:

  private def leftOf[L, R](e: Either[L, R]): L = e match
    case Left(l) => l
    case Right(_) => fail("expected Left, got Right")

  private final case class Captured(
    path: String,
    headers: Map[String, String],
    body: String
  )

  private final class VolcHandler(statusCode: Int, apiStatus: String, apiMessage: String, body: String)
      extends HttpHandler:
    private val buf = scala.collection.mutable.ListBuffer.empty[Captured]
    def captured: List[Captured] = buf.synchronized(buf.toList)

    def handle(exchange: HttpExchange): Unit =
      val bodyBytes = exchange.getRequestBody.readAllBytes()
      buf.synchronized {
        buf += Captured(
          exchange.getRequestURI.getPath,
          exchange.getRequestHeaders.keySet.asScala
            .map(k => k.toLowerCase -> Option(exchange.getRequestHeaders.getFirst(k)).getOrElse(""))
            .toMap,
          new String(bodyBytes, StandardCharsets.UTF_8)
        )
      }
      if apiStatus.nonEmpty then exchange.getResponseHeaders.add("X-Api-Status-Code", apiStatus)
      if apiMessage.nonEmpty then exchange.getResponseHeaders.add("X-Api-Message", apiMessage)
      val bytes = body.getBytes(StandardCharsets.UTF_8)
      exchange.sendResponseHeaders(statusCode, if bytes.isEmpty then -1 else bytes.length)
      if bytes.nonEmpty then exchange.getResponseBody.write(bytes)
      exchange.close()

  private def withServer[A](handler: HttpHandler)(f: HttpServer => A): A =
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext("/", handler)
    server.start()
    try f(server)
    finally server.stop(0)

  private def engine(ssd: Int = 200, appId: Option[String] = Some("app-1")): RecordingEngine =
    RecordingEngine(
      id = "reng-volc",
      name = "火山引擎",
      protocol = RecordingEngineProtocol.Volcano,
      endpoint = None, // 用默认 openspeech 基址的测试里由 endpoint 覆写
      model = None,
      apiKeyPointer = None,
      appId = appId,
      accessTokenPointer = None,
      ssdVersion = ssd,
      createdAtMs = 0L
    )

  private def req(
    endpointBase: String,
    sourceUrl: Option[String] = Some("https://oss.example.com/a.mp3"),
    hotwords: List[String] = Nil,
    e: RecordingEngine
  ): TranscribeRequest =
    TranscribeRequest(
      engine = e.copy(endpoint = Some(endpointBase)),
      resolvedKey = Some("token-secret"),
      audioFile = None,
      uploadName = "meeting.mp3",
      mimeType = "audio/mpeg",
      hotwords = hotwords,
      language = None,
      sourceUrl = sourceUrl
    )

  // ── 请求体构造（纯函数钉形）─────────────────────────────────────────────────

  test("buildSubmitBody：对话版 ssd_version=200 默认 + 公网直链 + speaker_info 开") {
    val e = engine(ssd = 200)
    val body = VolcanoRecordingTranscriber.buildSubmitBody(
      req("http://x", Some("https://oss.example.com/a.mp3"), e = e)
    )
    assertEquals(body.hcursor.downField("request").downField("ssd_version").as[Int], Right(200))
    assertEquals(
      body.hcursor.downField("audio").downField("url").as[String],
      Right("https://oss.example.com/a.mp3")
    )
    assertEquals(body.hcursor.downField("request").downField("enable_speaker_info").as[Boolean], Right(true))
    assertEquals(body.hcursor.downField("request").downField("model_name").as[String], Right("bigmodel"))
    assertEquals(body.hcursor.downField("audio").downField("format").as[String], Right("mp3"))
  }

  test("buildSubmitBody：会议版 ssd_version=300 与 corpus.context 热词（换行拼接）") {
    val e = engine(ssd = 300)
    val body = VolcanoRecordingTranscriber.buildSubmitBody(
      req("http://x", hotwords = List("碲锌镉", "逃逸峰"), e = e)
    )
    assertEquals(body.hcursor.downField("request").downField("ssd_version").as[Int], Right(300))
    assertEquals(
      body.hcursor.downField("request").downField("corpus").downField("context").as[String],
      Right("碲锌镉\n逃逸峰")
    )
  }

  // ── 鉴权头 ────────────────────────────────────────────────────────────────

  test("authHeaders：AppID+Token（老控制台）与纯 API Key（新控制台）两种形态") {
    val h1 = VolcanoRecordingTranscriber.authHeaders(engine(appId = Some("app-1")), Some("tok-9"), "rid-1")
    assertEquals(h1.get("X-Api-App-Key"), Some("app-1"))
    assertEquals(h1.get("X-Api-Access-Key"), Some("tok-9"))
    assertEquals(h1.get("X-Api-Resource-Id"), Some("volc.seedasr.auc"))
    assertEquals(h1.get("X-Api-Request-Id"), Some("rid-1"))
    val h2 = VolcanoRecordingTranscriber.authHeaders(engine(appId = None), Some("apikey-7"), "rid-2")
    assertEquals(h2.get("X-Api-Key"), Some("apikey-7"))
    assertEquals(h2.contains("X-Api-Access-Key"), false)
  }

  // ── submit / query HTTP 腿 ────────────────────────────────────────────────

  test("submit：202000001/20000001 处理中 ⇒ Right(rid)；头逐字命中") {
    val handler = new VolcHandler(200, "20000001", "processing", "")
    withServer(handler) { server =>
      val svc = new VolcanoRecordingTranscriber
      val r = svc
        .submit(req(s"http://127.0.0.1:${server.getAddress.getPort}", e = engine()), "rid-abc")
        .unsafeRunSync()
      assertEquals(r, Right("rid-abc"))
      val cap = handler.captured.head
      assertEquals(cap.path, "/submit")
      assertEquals(cap.headers.get("x-api-app-key"), Some("app-1"))
      assertEquals(cap.headers.get("x-api-access-key"), Some("token-secret"))
      assertEquals(cap.headers.get("x-api-request-id"), Some("rid-abc"))
      val body = io.circe.parser.parse(cap.body).toOption.get
      assertEquals(body.hcursor.downField("request").downField("ssd_version").as[Int], Right(200))
    }
  }

  test("submit：无公网直链 ⇒ PUBLIC_URL_REQUIRED，不发 HTTP") {
    val handler = new VolcHandler(200, "20000001", "", "")
    withServer(handler) { server =>
      val svc = new VolcanoRecordingTranscriber
      val err = leftOf(
        svc
          .submit(req(s"http://127.0.0.1:${server.getAddress.getPort}", sourceUrl = None, e = engine()), "rid-x")
          .unsafeRunSync()
      )
      assertEquals(err.code, TranscribeError.PublicUrlRequired)
      assertEquals(handler.captured, Nil) // 未发任何请求
    }
  }

  test("submit：45000030 ⇒ SERVICE_NOT_GRANTED（Key 有效但服务未开通，不能当 Key 错）") {
    val handler = new VolcHandler(200, "45000030", "requested resource not granted", "")
    withServer(handler) { server =>
      val svc = new VolcanoRecordingTranscriber
      val err = leftOf(
        svc
          .submit(req(s"http://127.0.0.1:${server.getAddress.getPort}", e = engine()), "rid-y")
          .unsafeRunSync()
      )
      assertEquals(err.code, TranscribeError.ServiceNotGranted)
      assertEquals(err.fallbackEligible, false)
      assert(err.message.contains("console"), err.message)
    }
  }

  test("submit：55001010 ⇒ REMOTE_FETCH_TIMEOUT") {
    val handler = new VolcHandler(200, "55001010", "fetch audio timeout", "")
    withServer(handler) { server =>
      val svc = new VolcanoRecordingTranscriber
      val err = leftOf(
        svc
          .submit(req(s"http://127.0.0.1:${server.getAddress.getPort}", e = engine()), "rid-z")
          .unsafeRunSync()
      )
      assertEquals(err.code, TranscribeError.RemoteFetchTimeout)
    }
  }

  test("query：20000000 + utterances ⇒ Done（毫秒⇒秒、说话人 S01/S02 归一、时长读数）") {
    val resultBody =
      """{"audio_info":{"duration":9200},
        |"result":{"text":"碲锌镉那一块，逃逸峰看清了吗？看清了。",
        |"utterances":[
        | {"start_time":2100,"end_time":4600,"text":"碲锌镉那一块，逃逸峰看清了吗？","additions":{"speaker":"0"}},
        | {"start_time":4800,"end_time":9200,"text":"看清了。","additions":{"speaker":"1"}}]}}""".stripMargin
    val handler = new VolcHandler(200, "20000000", "success", resultBody)
    withServer(handler) { server =>
      val svc = new VolcanoRecordingTranscriber
      // endpoint 必须指向本地 stub——None 会打到真实 openspeech 基址（禁外网）。
      val local = engine().copy(endpoint = Some(s"http://127.0.0.1:${server.getAddress.getPort}"))
      svc.query(local, Some("tok"), "rid-q").unsafeRunSync() match
        case VolcanoRecordingTranscriber.Done(outcome) =>
          assertEquals(outcome.segments.length, 2)
          assertEquals(outcome.segments(0).start.map(_.round), Some(2L))
          assertEquals(outcome.segments(0).end.map(_.round), Some(5L))
          assertEquals(outcome.segments(0).speaker, Some("S01"))
          assertEquals(outcome.segments(1).speaker, Some("S02"))
          assertEquals(outcome.durationS.map(_.round), Some(9L))
          assertEquals(outcome.remoteTaskId, Some("rid-q"))
          assertEquals(outcome.capabilities.diarization, true)
          assertEquals(outcome.capabilities.voiceprint, false) // 火山不回向量 ⇒ 降级
        case other => fail(s"expected Done, got $other")
    }
  }

  test("query：20000001 ⇒ Pending（任务层继续轮）") {
    val handler = new VolcHandler(200, "20000001", "processing", "")
    withServer(handler) { server =>
      val svc = new VolcanoRecordingTranscriber
      val local = engine().copy(endpoint = Some(s"http://127.0.0.1:${server.getAddress.getPort}"))
      val step = svc.query(local, Some("tok"), "rid-p").unsafeRunSync()
      assertEquals(step, VolcanoRecordingTranscriber.Pending)
    }
  }

  // ── 凭据指针（secrets store）───────────────────────────────────────────────

  test("凭据指针：mint ⇒ 配置文件只见指针 ⇒ resolveCredential 解出明文（值不落日志/配置）") {
    val tmp = os.temp.dir(prefix = "volc-cred-")
    val original = nebflow.shared.PathUtil.dataRoot
    nebflow.shared.PathUtil.setDataRoot(tmp)
    try
      // 明文只在 mint 瞬间存在；persist 返回指针。
      val pointer =
        nebflow.core.secrets.ConfigCredentialStore.persist(nebflow.shared.PathUtil.dataRoot, "volcano-token-plain")
      assert(pointer.startsWith("secret:config-"), pointer.take(14))
      val eng = engine().copy(accessTokenPointer = Some(pointer))
      val cfgJson = io.circe.parser.parse(RecordingEngineStore.engineToJson(eng).noSpaces).toOption.get
      assertEquals(cfgJson.hcursor.downField("accessToken").as[String], Right(pointer))
      // 指针≠明文：配置文件里绝无明文。
      val fileText = os.read(nebflow.shared.PathUtil.dataRoot / "secrets" / pointer.stripPrefix("secret:"))
      assertEquals(fileText, "volcano-token-plain")
      val resolved = RecordingEngineStore.resolveCredential(eng).unsafeRunSync()
      assertEquals(resolved, Some("volcano-token-plain"))
    finally
      nebflow.shared.PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }
end RecordingVolcanoTranscriberSpec
