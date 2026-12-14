package nebflow.gateway.infra

import cats.effect.unsafe.implicits.global
import com.sun.net.httpserver.{HttpExchange, HttpHandler, HttpServer}
import io.circe.parser.parse
import munit.FunSuite
import nebflow.gateway.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

import scala.jdk.CollectionConverters.*

/**
 * OpenAI 兼容转写适配器（recording-panel 批 1）：stub HttpServer 录制真实请求
 * 形状——multipart 字段（file/model/response_format/hotwords/language）、
 * verbose_json 解析（带/不带 speaker_profiles 的能力降级）、413/401 错误映射、
 * 连不上（ENGINE_UNREACHABLE，可自动换备用）、health 基址推导与 voiceprint_model
 * 读数（null ⇒ 不支持声纹）。
 */
class RecordingOpenAiTranscriberSpec extends FunSuite:

  private def leftOf[L, R](e: Either[L, R]): L = e match
    case Left(l) => l
    case Right(_) => fail("expected Left, got Right")

  private final case class Captured(contentType: String, body: Array[Byte], path: String)

  private final class RecordingHandler(status: Int, responseBody: String) extends HttpHandler:
    private val buf = scala.collection.mutable.ListBuffer.empty[Captured]
    def captured: List[Captured] = buf.synchronized(buf.toList)

    def handle(exchange: HttpExchange): Unit =
      val body = exchange.getRequestBody.readAllBytes()
      buf.synchronized {
        buf += Captured(
          Option(exchange.getRequestHeaders.getFirst("Content-type")).getOrElse(""),
          body,
          exchange.getRequestURI.getPath
        )
      }
      val bytes = responseBody.getBytes(StandardCharsets.UTF_8)
      exchange.sendResponseHeaders(status, bytes.length)
      exchange.getResponseBody.write(bytes)
      exchange.close()

  private def withServer[A](handler: HttpHandler)(f: HttpServer => A): A =
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext("/", handler)
    server.start()
    try f(server)
    finally server.stop(0)

  private val wavBytes: Array[Byte] = Array[Byte](0x52, 0x49, 0x46, 0x46).map(_.toByte) ++
    Array.tabulate(64)(i => (i * 7 + 0x80).toByte)

  /** HTTP 腿要真实可读的音频文件（transcriber 读字节组 multipart，不存在 ⇒ Left）。 */
  private val tmpAudio: java.nio.file.Path =
    val p = java.nio.file.Files.createTempFile("rec-openai-spec", ".wav")
    java.nio.file.Files.write(p, wavBytes)
    p

  override def afterAll(): Unit = java.nio.file.Files.deleteIfExists(tmpAudio)

  /** Either ⇒ 值（Left ⇒ 测试失败）。 */
  private def parseOk[A](e: Either[TranscribeError, A]): A = e match
    case Right(a) => a
    case Left(err) => fail(s"expected success, got: ${err.code} ${err.message}")

  private def engine(endpoint: String, model: Option[String] = Some("moss-transcribe-diarize")): RecordingEngine =
    RecordingEngine(
      id = "reng-test",
      name = "自建转写服务",
      protocol = RecordingEngineProtocol.OpenAICompat,
      endpoint = Some(endpoint),
      model = model,
      apiKeyPointer = None,
      appId = None,
      accessTokenPointer = None,
      timeoutS = 60,
      createdAtMs = 0L
    )

  private def req(endpoint: String, hotwords: List[String] = Nil): TranscribeRequest =
    TranscribeRequest(
      engine = engine(endpoint),
      resolvedKey = None,
      audioFile = Some(tmpAudio),
      uploadName = "meeting.wav",
      mimeType = "audio/wav",
      hotwords = hotwords,
      language = Some("zh-CN"),
      sourceUrl = None
    )

  /** multipart body 提取部件（name → 文本值；文本值按 UTF-8 回读，二进制安全）。 */
  private def partsOf(body: Array[Byte]): Map[String, String] =
    val text = new String(body, StandardCharsets.ISO_8859_1)
    val nameR = "name=\"([^\"]+)\"".r
    val out = scala.collection.mutable.Map.empty[String, String]
    val chunks = text.split("(?m)^--").toList
    chunks.foreach { chunk =>
      nameR.findFirstMatchIn(chunk).foreach { m =>
        val name = m.group(1)
        val idx = chunk.indexOf("\r\n\r\n")
        if idx >= 0 then
          // ISO_8859_1 是二进制透明的中转：字节回转后按 UTF-8 解出真值（热词是中文）。
          out(name) = new String(
            chunk.substring(idx + 4).stripSuffix("\r\n").getBytes(StandardCharsets.ISO_8859_1),
            StandardCharsets.UTF_8
          )
      }
    }
    out.toMap

  private val stdBody =
    """{"text":"今天先把暗噪声测试过一下","duration":15.4,
      |"segments":[{"start":12.0,"end":15.4,"text":"今天先把暗噪声测试过一下"}]}""".stripMargin

  private val profilesBody =
    """{"text":"碲锌镉那一块","duration":8.0,
      |"segments":[{"start":2.1,"end":4.6,"speaker":"S01","text":"碲锌镉那一块","__unused":1},
      |            {"start":4.8,"end":8.0,"speaker":"S02","text":"看清了"}],
      |"speaker_profiles":[{"speaker":"S01","speech_s":744.0,"embedding":[0.1,0.2,0.3],"embedding_model":"campplus-54158b13"},
      |                    {"speaker":"S02","speech_s":31.0,"embedding":[0.4,0.5],"embedding_model":"campplus-54158b13"}]}""".stripMargin

  // ── 解析 ──────────────────────────────────────────────────────────────────

  test("标准 verbose_json：解析 text/duration/segments，无 speaker ⇒ 能力降级（无分人/无声纹）") {
    val out = parseOk(OpenAiRecordingTranscriber.parseVerboseJson(stdBody))
    assertEquals(out.text, "今天先把暗噪声测试过一下")
    assertEquals(out.durationS.map(_.round), Some(15L))
    assertEquals(out.segments.length, 1)
    assertEquals(out.segments.head.speaker, None)
    assertEquals(out.capabilities.diarization, false)
    assertEquals(out.capabilities.timestamps, true)
    assertEquals(out.capabilities.voiceprint, false)
  }

  test("带 speaker_profiles：分说话人 + 声纹能力开，向量与模型逐字保留") {
    val out = parseOk(OpenAiRecordingTranscriber.parseVerboseJson(profilesBody))
    assertEquals(out.capabilities.diarization, true)
    assertEquals(out.capabilities.voiceprint, true)
    assertEquals(out.speakerProfiles.length, 2)
    assertEquals(out.speakerProfiles.head.speaker, "S01")
    assertEquals(out.speakerProfiles.head.embeddingModel, "campplus-54158b13")
    assertEquals(out.speakerProfiles.head.embedding.length, 3)
    assertEquals(out.speakerProfiles(1).speechS.map(_.round), Some(31L))
  }

  test("speaker_profiles 空数组 ⇒ 声纹能力判 false（Kai 补充事实：模型缺失时是空数组）") {
    val body = """{"text":"x","segments":[{"start":0.0,"end":1.0,"speaker":"S01","text":"x"}],"speaker_profiles":[]}"""
    val out = parseOk(OpenAiRecordingTranscriber.parseVerboseJson(body))
    assertEquals(out.capabilities.diarization, true)
    assertEquals(out.capabilities.voiceprint, false)
    assertEquals(out.speakerProfiles, Nil)
  }

  test("纯文本返回（非 JSON）⇒ 单段未知说话人，不编造") {
    val out = parseOk(OpenAiRecordingTranscriber.parseVerboseJson("只是纯文本结果"))
    assertEquals(out.text, "只是纯文本结果")
    assertEquals(out.segments.flatMap(_.speaker), Nil)
    assertEquals(out.capabilities.diarization, false)
  }

  // ── HTTP 腿 ───────────────────────────────────────────────────────────────

  test("transcribe：multipart 透传 file/model/response_format=verbose_json/hotwords/language") {
    val handler = new RecordingHandler(200, profilesBody)
    withServer(handler) { server =>
      val svc = new OpenAiRecordingTranscriber(60)
      val r = svc
        .transcribe(
          req(s"http://127.0.0.1:${server.getAddress.getPort}/v1/audio/transcriptions", hotwords = List("碲锌镉", "逃逸峰"))
        )
        .unsafeRunSync()
      assertEquals(r.isRight, true)
      val cap = handler.captured.head
      assertEquals(cap.path, "/v1/audio/transcriptions")
      assert(cap.contentType.startsWith("multipart/form-data; boundary="), cap.contentType)
      val parts = partsOf(cap.body)
      assertEquals(parts.get("response_format"), Some("verbose_json"))
      assertEquals(parts.get("model"), Some("moss-transcribe-diarize"))
      assertEquals(parts.get("hotwords"), Some("碲锌镉,逃逸峰"))
      assertEquals(parts.get("language"), Some("zh-CN"))
      assertEquals(parts.contains("file"), true)
    }
  }

  test("transcribe：413 ⇒ AUDIO_TOO_LONG 且不自动换备用（fallbackEligible=false）") {
    val handler = new RecordingHandler(413, "too long")
    withServer(handler) { server =>
      val svc = new OpenAiRecordingTranscriber(60)
      val err = leftOf(
        svc
          .transcribe(req(s"http://127.0.0.1:${server.getAddress.getPort}/v1/audio/transcriptions"))
          .unsafeRunSync()
      )
      assertEquals(err.code, TranscribeError.AudioTooLong)
      assertEquals(err.fallbackEligible, false)
    }
  }

  test("transcribe：401 ⇒ AUTH_FAILED 且可自动换备用") {
    val handler = new RecordingHandler(401, "bad key")
    withServer(handler) { server =>
      val svc = new OpenAiRecordingTranscriber(60)
      val err = leftOf(
        svc
          .transcribe(req(s"http://127.0.0.1:${server.getAddress.getPort}/v1/audio/transcriptions"))
          .unsafeRunSync()
      )
      assertEquals(err.code, TranscribeError.AuthFailed)
      assertEquals(err.fallbackEligible, true)
    }
  }

  test("transcribe：连不上（连接拒绝）⇒ ENGINE_UNREACHABLE 且可自动换备用") {
    // 127.0.0.1:9（discard）约定无人监听 ⇒ 立即 connection refused。不要用
    // 「起 HttpServer 再 stop」的端口：Windows 上刚释放的监听端口 connect 会
    // SYN 挂满请求超时（实测 30s+），RoutesSpec 跨账号腿同款 9 号端口先例。
    val svc = new OpenAiRecordingTranscriber(60)
    val err = leftOf(svc.transcribe(req("http://127.0.0.1:9/v1/audio/transcriptions")).unsafeRunSync())
    assertEquals(err.code, TranscribeError.EngineUnreachable)
    assertEquals(err.fallbackEligible, true)
  }

  // ── 探测 ──────────────────────────────────────────────────────────────────

  test("probeHealth：/health 读 voiceprint_model + 短音频实测补齐分说话人/时间戳") {
    val seqHandler = new HttpHandler:
      def handle(exchange: HttpExchange): Unit =
        val isHealth = exchange.getRequestMethod == "GET"
        val body =
          if isHealth then """{"status":"ok","max_duration_s":14400,"voiceprint_model":null}"""
          else profilesBody
        exchange.getRequestBody.readAllBytes()
        val bytes = body.getBytes(StandardCharsets.UTF_8)
        exchange.sendResponseHeaders(200, bytes.length)
        exchange.getResponseBody.write(bytes)
        exchange.close()
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext("/", seqHandler)
    server.start()
    try
      val svc = new OpenAiRecordingTranscriber(60)
      val probe = parseOk(
        svc
          .probeHealth(req(s"http://127.0.0.1:${server.getAddress.getPort}/v1/audio/transcriptions"))
          .unsafeRunSync()
      )
      assertEquals(probe.capabilities.voiceprint, false) // voiceprint_model=null ⇒ 降级
      assertEquals(probe.capabilities.diarization, true) // 短音频实测
      assertEquals(probe.maxDurationS, Some(14400L))
    finally server.stop(0)
  }

  test("healthBaseOf：/v1/audio/transcriptions → /v1；其它形态保守推导") {
    assertEquals(
      OpenAiRecordingTranscriber.healthBaseOf("http://h:8000/v1/audio/transcriptions"),
      Some("http://h:8000/v1")
    )
    assertEquals(OpenAiRecordingTranscriber.healthBaseOf("http://h:8000/v1"), Some("http://h:8000/v1"))
    assertEquals(OpenAiRecordingTranscriber.healthBaseOf(""), None)
  }

  test("originOf / healthUrlsOf：`<base>/health` 在前，站点根 `/health` 兜底且不重复") {
    assertEquals(OpenAiRecordingTranscriber.originOf("http://h:8000/v1/audio/transcriptions"), Some("http://h:8000"))
    assertEquals(OpenAiRecordingTranscriber.originOf("not a url"), None)
    assertEquals(
      OpenAiRecordingTranscriber.healthUrlsOf("http://h:8000/v1/audio/transcriptions"),
      List("http://h:8000/v1/health", "http://h:8000/health")
    )
    // 端点没有 /v1 时两处同址：只留一条，不发两次同样请求。
    assertEquals(
      OpenAiRecordingTranscriber.healthUrlsOf("http://h:8000/audio/transcriptions"),
      List("http://h:8000/health")
    )
    assertEquals(OpenAiRecordingTranscriber.healthUrlsOf(""), Nil)
  }

  test("probeHealth：<base>/health 404 ⇒ 回退站点根 /health，读数标 health 且不再发短探") {
    // Kai 的 MOSS 服务形状：/health 200、/v1/health 404、/v1/audio/transcriptions 200。
    val posts = scala.collection.mutable.ListBuffer.empty[String]
    val handler = new HttpHandler:
      def handle(exchange: HttpExchange): Unit =
        val path = exchange.getRequestURI.getPath
        val isGet = exchange.getRequestMethod == "GET"
        if !isGet then posts.synchronized(posts += path)
        exchange.getRequestBody.readAllBytes()
        val (status, body) =
          if isGet && path == "/health" then
            (200, """{"status":"ok","max_duration_s":14400,"voiceprint_model":"campplus-x"}""")
          else if isGet then (404, """{"detail":"Not Found"}""")
          else (200, profilesBody)
        val bytes = body.getBytes(StandardCharsets.UTF_8)
        exchange.sendResponseHeaders(status, bytes.length)
        exchange.getResponseBody.write(bytes)
        exchange.close()
    withServer(handler) { server =>
      val svc = new OpenAiRecordingTranscriber(60)
      val probe = parseOk(
        svc
          .probeHealth(req(s"http://127.0.0.1:${server.getAddress.getPort}/v1/audio/transcriptions"))
          .unsafeRunSync()
      )
      assertEquals(probe.capabilitySource, RecordingTranscriber.ProbeResult.SourceHealth)
      assertEquals(probe.capabilities.voiceprint, true) // health 的 voiceprint_model 有值
      // 分说话人/时间戳 = 该协议默认能力表（health 不报这两项）
      assertEquals(probe.capabilities.diarization, true)
      assertEquals(probe.capabilities.timestamps, true)
      assertEquals(probe.maxDurationS, Some(14400L))
      // 作者裁定 2026-12-15：拿到健康读数就不再发短音频探测
      assertEquals(posts.synchronized(posts.toList), Nil)
    }
  }

  test("probeHealth：两处 health 都拿不到 ⇒ 短音频实测且来源标 probe；测不出的项保留协议默认") {
    // 短探回的是无说话人/无声纹的标准 verbose_json（0.3 秒静音的真实形态）：
    // 短探读不出的分说话人 / 时间戳 / 声纹不得覆盖协议默认能力（审计 G1）。
    val handler = new HttpHandler:
      def handle(exchange: HttpExchange): Unit =
        val isGet = exchange.getRequestMethod == "GET"
        exchange.getRequestBody.readAllBytes()
        val (status, body) =
          if isGet then (404, """{"detail":"Not Found"}""") else (200, stdBody)
        val bytes = body.getBytes(StandardCharsets.UTF_8)
        exchange.sendResponseHeaders(status, bytes.length)
        exchange.getResponseBody.write(bytes)
        exchange.close()
    withServer(handler) { server =>
      val svc = new OpenAiRecordingTranscriber(60)
      val probe = parseOk(
        svc
          .probeHealth(req(s"http://127.0.0.1:${server.getAddress.getPort}/v1/audio/transcriptions"))
          .unsafeRunSync()
      )
      assertEquals(probe.capabilitySource, RecordingTranscriber.ProbeResult.SourceProbe)
      assertEquals(
        probe.detail,
        "probed with short audio (diarization/timestamps/voiceprint not measurable by short probe; protocol defaults kept)"
      )
      assertEquals(probe.capabilities.diarization, true)  // 协议默认，不被短探拉成 false
      assertEquals(probe.capabilities.timestamps, true)
      assertEquals(probe.capabilities.terms, true)
    }
  }

  test("parseHealth：voiceprint_model 缺席/null ⇒ None；max_duration_s 读数") {
    val read = OpenAiRecordingTranscriber.parseHealth(
      """{"status":"ok","max_duration_s":14400,"voiceprint_model":"campplus-54158b13"}"""
    )
    assertEquals(read.map(_.ok), Some(true))
    assertEquals(read.flatMap(_.voiceprintModel), Some("campplus-54158b13"))
    assertEquals(read.flatMap(_.maxDurationS), Some(14400L))
    val nullVp = OpenAiRecordingTranscriber.parseHealth("""{"status":"ok","voiceprint_model":null}""")
    assertEquals(nullVp.flatMap(_.voiceprintModel), None)
  }

  test("parseVerboseJson 对 malformed 输入返回 Left（空体）") {
    assert(OpenAiRecordingTranscriber.parseVerboseJson("").isLeft)
  }
end RecordingOpenAiTranscriberSpec
