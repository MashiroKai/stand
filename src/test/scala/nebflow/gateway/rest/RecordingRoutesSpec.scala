package nebflow.gateway.rest

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import com.sun.net.httpserver.{HttpExchange, HttpHandler, HttpServer}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.wiki.TermFixtureDb
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.concurrent.Executors

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * 录音面板批 1 端到端路由测试（不依赖外网与真实 Kai）：stub OpenAI 兼容引擎
 * ——导入 → 异步转写完成 → 查文稿 → 改名+登记声纹（含 30 秒下限提示）→ 导出
 * Markdown → 删除；引擎 CRUD/角色/设置；火山无公网直链的清晰错误码；鉴权与
 * 跨账号隔离。recordingUpdated WS 帧的广播面用 WsHub 读数断言（帧经 broadcast）。
 */
class RecordingRoutesSpec extends CatsEffectSuite:

  // 项目术语用例要建 SQLite 词条库 + 跑一轮真转写异步链路，Windows 上首启偶尔超过默认 30s。
  override def munitIOTimeout: Duration = 90.seconds

  private final class SeqHandler extends HttpHandler:
    private val posts = scala.collection.mutable.ListBuffer.empty[Array[Byte]]

    @volatile var healthBody: String =
      """{"status":"ok","max_duration_s":14400,"voiceprint_model":"campplus-54158b13"}"""
    @volatile var transcribeBody: String = RecordingRoutesSpec.profilesBody
    @volatile var transcribeStatus: Int = 200
    def postBodies: List[String] = posts.synchronized(posts.toList.map(b => new String(b, StandardCharsets.UTF_8)))

    def handle(exchange: HttpExchange): Unit =
      val body = exchange.getRequestBody.readAllBytes()
      if exchange.getRequestMethod == "POST" then posts.synchronized(posts += body)
      val isHealth = exchange.getRequestMethod == "GET"
      val payload =
        (if isHealth then healthBody else transcribeBody).getBytes(StandardCharsets.UTF_8)
      exchange.sendResponseHeaders(if isHealth then 200 else transcribeStatus, payload.length)
      exchange.getResponseBody.write(payload)
      exchange.close()

  private def withStubServer[A](handler: HttpHandler)(f: HttpServer => A): A =
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    server.setExecutor(Executors.newCachedThreadPool())
    server.createContext("/", handler)
    server.start()
    try f(server)
    finally server.stop(0)

  private def makeApi(tmp: os.Path): IO[(HttpRoutes[IO], GatewaySessionStore, WsHub)] =
    RecordingPanel.reset() *>
      IO {
        val sessions = GatewaySessionStore.unsafeCreate()
        val resources = SharedResources(
          llm = null,
          dispatcher = null,
          sessionStore = null,
          projectRoot = tmp,
          thinkingConfigRef = null,
          rateLimiter = null,
          fileChangeTracker = null,
          contextWindow = 100000,
          agentLibrary = null,
          taskStore = null,
          historyArchiver = null,
          fileLockManager = null,
          sessionModelOverrides = Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
          providerRegistry = null,
          healthMonitor = null,
          actorSystem = null,
          voiceMutedRef = Ref.unsafe[IO, Boolean](false)
        )
        val hub = new WsHub
        val api = new RestApiRoutes(
          tokenRef = Ref.unsafe[IO, String]("fixture-token"),
          sessions = sessions,
          configRef =
            Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
          sharedResources = resources,
          sessionStore = null,
          wsRoutes = null,
          wsHub = hub
        ).routes
        (api, sessions, hub)
      }

  private def jsonReq(
    api: HttpRoutes[IO],
    method: Method,
    uri: String,
    body: Json,
    acc: SessionRecord
  ): IO[Json] =
    api(
      Request[IO](method, Uri.unsafeFromString(uri))
        .withEntity(body)
        .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
    ).value
      .flatMap {
        case Some(r) if r.status.code / 100 == 2 => r.as[Json]
        case Some(r) =>
          // 非 2xx：把 status 与响应体一并带进失败信息（500 时直接看到根因）。
          // 注意不能用 .as[String]——CirceEntityCodec 给 String 配的是 JSON 解码器。
          r.body.through(fs2.text.utf8.decode).compile.string.flatMap { b =>
            IO.raiseError(new AssertionError(s"jsonReq $method $uri => HTTP ${r.status.code}: $b"))
          }
        case None => IO.raiseError(new AssertionError(s"jsonReq $method $uri => no route matched"))
      }

  private def awaitCompleted(
    api: HttpRoutes[IO],
    acc: SessionRecord,
    id: String
  ): IO[Json] =
    api(
      Request[IO](Method.GET, Uri.unsafeFromString(s"/recordings/$id")).addCookie(
        GatewaySessionStore.CookieName,
        acc.sessionId
      )
    ).value
      .flatMap(_.get.as[Json])
      .flatMap { j =>
        val st = j.hcursor.downField("recording").downField("status").as[String].toOption.getOrElse("")
        if st == "completed" then IO.pure(j)
        else if st == "failed" then
          IO.raiseError(new AssertionError(s"task failed: ${j.hcursor.downField("recording").downField("error")}"))
        else IO.sleep(50.millis) *> awaitCompleted(api, acc, id)
      }
      .timeout(20.seconds)

  test("end-to-end：导入→异步转写→查文稿→改名+登记声纹→导出 Markdown→删除") {
    val tmp = os.temp.dir(prefix = "rec-e2e-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      withStubServer(new SeqHandler) { server =>
        val port = server.getAddress.getPort
        (for
          (api, sessions, _) <- makeApi(tmp)
          acc <- sessions.create("acc-rec", GatewaySessionStore.OriginRelayMint, "test")

          // 1. 建引擎（apiKey 明文入 → 指针落盘）。
          eng <- jsonReq(
            api,
            Method.POST,
            "/recording-engines",
            Json.obj(
              "name" -> "自建转写服务".asJson,
              "protocol" -> "openai".asJson,
              "endpoint" -> s"http://127.0.0.1:$port/v1/audio/transcriptions".asJson,
              "model" -> "moss-transcribe-diarize".asJson,
              "apiKey" -> "sk-e2e-plain".asJson
            ),
            acc
          )
          engId = eng.hcursor.downField("engine").downField("id").as[String].toOption.get
          _ = assertEquals(eng.hcursor.downField("engine").downField("hasKey").as[Boolean], Right(true))
          _ = assert(!os.read(tmp / "recordings-config.json").contains("sk-e2e-plain"))

          // 1b. 设默认引擎（导入不传 engineId ⇒ 走默认；未设默认时导入是 503）。
          _ <- jsonReq(
            api,
            Method.PUT,
            "/recording-engines/roles",
            Json.obj("defaultEngineId" -> engId.asJson),
            acc
          )

          // 2. 上传音频到固定 scope。
          wav = AudioTranscode.silenceWav(1.0)
          upReq = Request[IO](
            Method.POST,
            Uri.unsafeFromString(s"/uploads/single?sessionId=recordings&name=meeting.wav&mimeType=audio/wav")
          )
            .withBodyStream(fs2.Stream.emits(wav).covary[IO])
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          upResp <- api(upReq).value
          upJson <- upResp.get.as[Json]
          fileKey = upJson.hcursor.downField("resourceKey").as[String].toOption.get

          // 3. 导入 → 202。
          imp <- jsonReq(
            api,
            Method.POST,
            "/recordings/import",
            Json.obj("path" -> fileKey.asJson, "title" -> "组会 · 项目进展".asJson, "hotwords" -> List("碲锌镉").asJson),
            acc
          )
          recId = imp.hcursor.downField("recording").downField("id").as[String].toOption.get
          _ = assertEquals(imp.hcursor.downField("recording").downField("status").as[String], Right("queued"))

          // 4. 轮询到完成。
          done <- awaitCompleted(api, acc, recId)
          rec = done.hcursor.downField("recording")
          _ = assertEquals(rec.downField("capabilities").downField("voiceprint").as[Boolean], Right(true))
          _ = assertEquals(rec.downField("capabilities").downField("diarization").as[Boolean], Right(true))
          _ = assertEquals(rec.downField("engineName").as[String], Right("自建转写服务"))
          _ = assert(rec.downField("segments").as[List[Json]].toOption.exists(_.length == 2))

          // 5. 改名 + 顺手登记声纹（744 秒 ≥ 30 ⇒ 无 warning）。
          renamed <- jsonReq(
            api,
            Method.PATCH,
            s"/recordings/$recId/speakers",
            Json.obj("renames" -> Json.obj("S01" -> "老张".asJson)),
            acc
          )
          _ = assertEquals(
            renamed.hcursor.downField("recording").downField("speakerNames").downField("S01").as[String],
            Right("老张")
          )
          reg <- jsonReq(
            api,
            Method.POST,
            s"/recordings/$recId/speakers/S01/register-voiceprint",
            Json.obj("name" -> "张老师".asJson),
            acc
          )
          _ = assertEquals(reg.hcursor.downField("ok").as[Boolean], Right(true))
          _ = assertEquals(reg.hcursor.downField("warning").focus.map(_.isNull), Some(true))
          // 登记即改名（示意 v2 画面 4）：register 的 name 覆盖此前的 PATCH 改名「老张」。
          _ = assertEquals(
            reg.hcursor.downField("recording").downField("speakerNames").downField("S01").as[String],
            Right("张老师")
          )
          vpId = reg.hcursor.downField("voiceprint").downField("id").as[String].toOption.get

          // 6. 说话时长不足 ⇒ 仍登记成功但带非阻断提示。
          reg2 <- jsonReq(
            api,
            Method.POST,
            s"/recordings/$recId/speakers/S02/register-voiceprint",
            Json.obj("name" -> "我".asJson),
            acc
          )
          _ = assert(reg2.hcursor.downField("warning").as[String].toOption.exists(_.contains("秒")))

          // 7. 声纹库列表（向量不出网）。
          vps <- jsonReq(api, Method.GET, "/voiceprints", Json.Null, acc)
          _ = assertEquals(vps.hcursor.downField("voiceprints").as[List[Json]].toOption.map(_.size), Some(2))
          _ = assertEquals(vps.hcursor.downField("threshold").as[Double], Right(0.6))
          _ = assertEquals(
            vps.hcursor
              .downField("voiceprints")
              .as[List[Json]]
              .toOption
              .get
              .head
              .hcursor
              .downField("embedding")
              .as[Json]
              .isRight,
            false
          )

          // 8. 文稿（显示名 = 登记名张老师，非此前的 PATCH 改名老张）。
          tr <- jsonReq(api, Method.GET, s"/recordings/$recId/transcript?format=json", Json.Null, acc)
          md1 = tr.hcursor.downField("markdown").as[String].toOption.get
          _ = assert(md1.contains("**张老师**"), md1)
          _ = assert(md1.contains("组会 · 项目进展"), md1)

          // 9. 导出（forward 载荷 + uploads 文件）。
          exp <- jsonReq(api, Method.POST, s"/recordings/$recId/export", Json.Null, acc)
          _ = assertEquals(
            exp.hcursor.downField("markdownPath").as[String],
            Right(s"recordings/$recId.md")
          )
          _ = assert(exp.hcursor.downField("suggestedPrompt").as[String].toOption.exists(_.contains("纪要")))
          _ = assert(exp.hcursor.downField("fileCard").downField("name").as[String].toOption.exists(_.endsWith(".md")))
          mdFile = tmp.toNIO.resolve("uploads").resolve("recordings").resolve(s"$recId.md")
          _ = assert(Files.exists(mdFile))
          _ = assert(new String(Files.readAllBytes(mdFile), StandardCharsets.UTF_8).contains("**张老师**"))

          // 10. 二次导出（改名后重新导出仍覆盖自己的旧件，AttachmentCommitService 不覆盖他人目标）。
          exp2 <- jsonReq(api, Method.POST, s"/recordings/$recId/export", Json.Null, acc)
          _ = assertEquals(exp2.hcursor.downField("ok").as[Boolean], Right(true))

          // 11. 删除：记录、音频、导出件全清。
          del <- jsonReq(api, Method.DELETE, s"/recordings/$recId", Json.Null, acc)
          _ = assertEquals(del.hcursor.downField("ok").as[Boolean], Right(true))
          afterDel <- api(
            Request[IO](Method.GET, Uri.unsafeFromString(s"/recordings/$recId"))
              .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          ).value
          _ = assertEquals(afterDel.map(_.status), Some(Status.NotFound))
          _ = assertEquals(Files.exists(mdFile), false)
          _ = assertEquals(
            Files.exists(tmp.toNIO.resolve("uploads").resolve("recordings").resolve(fileKey)),
            false
          )
          _ = assertEquals(
            api(
              Request[IO](Method.GET, Uri.unsafeFromString("/voiceprints"))
                .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
            ).value
              .flatMap(_.get.as[Json])
              .map(j => j.hcursor.downField("voiceprints").as[List[Json]].toOption.get.size)
              .unsafeRunSync(),
            2
          )
        yield ()).unsafeRunSync()
      }
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("导入负路径：火山无公网直链 ⇒ PUBLIC_URL_REQUIRED；格式白名单外 ⇒ UNSUPPORTED_FORMAT；无引擎 ⇒ ENGINE_NOT_CONFIGURED") {
    val tmp = os.temp.dir(prefix = "rec-neg-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-neg", GatewaySessionStore.OriginRelayMint, "test")

        // 无引擎：导入直接 503。
        noEng <- api(
          Request[IO](Method.POST, Uri.unsafeFromString("/recordings/import"))
            .withEntity(Json.obj("sourceUrl" -> "https://oss.example.com/a.mp3".asJson))
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        ).value
        _ = assertEquals(noEng.map(_.status), Some(Status.ServiceUnavailable))

        // 火山引擎缺凭据 ⇒ 400 INVALID_ENGINE。
        bad <- api(
          Request[IO](Method.POST, Uri.unsafeFromString("/recording-engines"))
            .withEntity(Json.obj("name" -> "火山".asJson, "protocol" -> "volcano".asJson))
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        ).value
        _ = assertEquals(bad.map(_.status), Some(Status.BadRequest))
        badJson <- bad.get.as[Json]
        _ = assertEquals(badJson.hcursor.downField("code").as[String], Right("INVALID_ENGINE"))

        // 建一个火山引擎（带凭据），导入缺 sourceUrl ⇒ PUBLIC_URL_REQUIRED。
        eng <- jsonReq(
          api,
          Method.POST,
          "/recording-engines",
          Json.obj(
            "name" -> "火山引擎".asJson,
            "protocol" -> "volcano".asJson,
            "appId" -> "app-9".asJson,
            "accessToken" -> "tok-9".asJson
          ),
          acc
        )
        engId = eng.hcursor.downField("engine").downField("id").as[String].toOption.get
        noUrl <- api(
          Request[IO](Method.POST, Uri.unsafeFromString("/recordings/import"))
            .withEntity(Json.obj("engineId" -> engId.asJson))
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        ).value
        _ = assertEquals(noUrl.map(_.status), Some(Status.BadRequest))
        noUrlJson <- noUrl.get.as[Json]
        _ = assertEquals(noUrlJson.hcursor.downField("code").as[String], Right("PUBLIC_URL_REQUIRED"))

        // openai 引擎需要本地上传：火山引擎在位时默认引擎未设 ⇒ 走 engineId 指定。
        // 格式白名单外 ⇒ 400 UNSUPPORTED_FORMAT（上传 txt 伪装）。
        upReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/single?sessionId=recordings&name=notes.txt"))
          .withBodyStream(fs2.Stream.emits("hello".getBytes("UTF-8")).covary[IO])
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        upResp <- api(upReq).value
        upJson <- upResp.get.as[Json]
        fileKey = upJson.hcursor.downField("resourceKey").as[String].toOption.get
        oaiEng <- jsonReq(
          api,
          Method.POST,
          "/recording-engines",
          Json.obj(
            "name" -> "自建".asJson,
            "protocol" -> "openai".asJson,
            "endpoint" -> "http://127.0.0.1:9/v1/audio/transcriptions".asJson
          ),
          acc
        )
        oaiId = oaiEng.hcursor.downField("engine").downField("id").as[String].toOption.get
        badFmt <- api(
          Request[IO](Method.POST, Uri.unsafeFromString("/recordings/import"))
            .withEntity(Json.obj("path" -> fileKey.asJson, "engineId" -> oaiId.asJson))
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        ).value
        _ = assertEquals(badFmt.map(_.status), Some(Status.BadRequest))
        badFmtJson <- badFmt.get.as[Json]
        _ = assertEquals(badFmtJson.hcursor.downField("code").as[String], Right("UNSUPPORTED_FORMAT"))
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("连通测试：/health 读出 voiceprint_model（真值）+ 短音频实测覆盖能力") {
    val tmp = os.temp.dir(prefix = "rec-probe-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      withStubServer(new SeqHandler) { server =>
        val port = server.getAddress.getPort
        (for
          (api, sessions, _) <- makeApi(tmp)
          acc <- sessions.create("acc-probe", GatewaySessionStore.OriginRelayMint, "test")
          eng <- jsonReq(
            api,
            Method.POST,
            "/recording-engines",
            Json.obj(
              "name" -> "自建转写服务".asJson,
              "protocol" -> "openai".asJson,
              "endpoint" -> s"http://127.0.0.1:$port/v1/audio/transcriptions".asJson
            ),
            acc
          )
          engId = eng.hcursor.downField("engine").downField("id").as[String].toOption.get
          // 未设默认/备用 ⇒ role none。
          _ = assertEquals(eng.hcursor.downField("engine").downField("role").as[String], Right("none"))
          test <- jsonReq(api, Method.POST, s"/recording-engines/$engId/test", Json.Null, acc)
          _ = assertEquals(test.hcursor.downField("ok").as[Boolean], Right(true))
          _ = assertEquals(test.hcursor.downField("capabilities").downField("voiceprint").as[Boolean], Right(true))
          _ = assertEquals(test.hcursor.downField("maxDurationS").as[Long], Right(14400L))

          // roles + settings。
          roles <- jsonReq(
            api,
            Method.PUT,
            "/recording-engines/roles",
            Json.obj("defaultEngineId" -> engId.asJson),
            acc
          )
          _ = assertEquals(roles.hcursor.downField("defaultEngineId").as[String], Right(engId))
          settings <- jsonReq(
            api,
            Method.PUT,
            "/recording-settings",
            Json.obj("voiceprintThreshold" -> 0.55.asJson, "voiceprintMinSpeechS" -> 20.asJson),
            acc
          )
          _ = assertEquals(settings.hcursor.downField("voiceprintThreshold").as[Double], Right(0.55))
          // 非法阈值 ⇒ 400。
          badSet <- api(
            Request[IO](Method.PUT, Uri.unsafeFromString("/recording-settings"))
              .withEntity(Json.obj("voiceprintThreshold" -> 1.5.asJson))
              .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          ).value
          _ = assertEquals(badSet.map(_.status), Some(Status.BadRequest))

          // 引擎列表带 role=default。
          list <- jsonReq(api, Method.GET, "/recording-engines", Json.Null, acc)
          _ = assertEquals(
            list.hcursor.downField("engines").as[List[Json]].toOption.get.head.hcursor.downField("role").as[String],
            Right("default")
          )
        yield ()).unsafeRunSync()
      }
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("导入带 projectId：项目术语进热词；摘要带 segmentCount；导出带项目术语表；不关联则术语为空") {
    val tmp = os.temp.dir(prefix = "rec-proj-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    // 造一个 stand 项目的词条索引库（3 条词条：词条索引库 / 图谱投影 / 查询面）。
    TermFixtureDb.create(tmp / "wiki-index" / "terms.db")
    try
      withStubServer(new SeqHandler) { server =>
        val port = server.getAddress.getPort
        (for
          (api, sessions, _) <- makeApi(tmp)
          acc <- sessions.create("acc-proj", GatewaySessionStore.OriginRelayMint, "test")
          eng <- jsonReq(
            api,
            Method.POST,
            "/recording-engines",
            Json.obj(
              "name" -> "自建转写服务".asJson,
              "protocol" -> "openai".asJson,
              "endpoint" -> s"http://127.0.0.1:$port/v1/audio/transcriptions".asJson
            ),
            acc
          )
          engId = eng.hcursor.downField("engine").downField("id").as[String].toOption.get
          _ <- jsonReq(api, Method.PUT, "/recording-engines/roles", Json.obj("defaultEngineId" -> engId.asJson), acc)

          wav = AudioTranscode.silenceWav(1.0)
          uploadOnce = (name: String) =>
            Request[IO](
              Method.POST,
              Uri.unsafeFromString(s"/uploads/single?sessionId=recordings&name=$name&mimeType=audio/wav")
            )
              .withBodyStream(fs2.Stream.emits(wav).covary[IO])
              .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          up1 <- api(uploadOnce("withproj.wav")).value.flatMap(_.get.as[Json])
          key1 = up1.hcursor.downField("resourceKey").as[String].toOption.get

          // 1. 带 projectId ⇒ 显式热词 + 项目术语合成转录热词。
          imp1 <- jsonReq(
            api,
            Method.POST,
            "/recordings/import",
            Json.obj(
              "path" -> key1.asJson,
              "title" -> "带项目的会议".asJson,
              "projectId" -> "stand".asJson,
              "hotwords" -> List("碲锌镉").asJson
            ),
            acc
          )
          rec1 = imp1.hcursor.downField("recording").downField("id").as[String].toOption.get
          done1 <- awaitCompleted(api, acc, rec1)
          hw1 = done1.hcursor.downField("recording").downField("hotwords").as[List[String]].toOption.get
          _ = assertEquals(done1.hcursor.downField("recording").downField("projectId").as[String], Right("stand"))
          _ = assert(hw1.contains("碲锌镉"), s"hotwords=$hw1")
          _ = assert(hw1.contains("词条索引库（term index db）"), s"project terms missing: $hw1")
          _ = assert(hw1.contains("图谱投影（graph projection）"), s"project terms missing: $hw1")

          // 2. 列表摘要发 segmentCount（删掉前端读 summary.segments 的死读数）。
          list <- jsonReq(api, Method.GET, "/recordings", Json.Null, acc)
          row1 = list.hcursor
            .downField("recordings")
            .as[List[Json]]
            .toOption
            .get
            .find(_.hcursor.downField("id").as[String].toOption.contains(rec1))
            .get
          _ = assertEquals(row1.hcursor.downField("segmentCount").as[Int], Right(2))
          _ = assertEquals(row1.hcursor.downField("segments").focus, None)

          // 3. 导出带项目术语表（name + summary 摘录）。
          exp1 <- jsonReq(api, Method.POST, s"/recordings/$rec1/export", Json.Null, acc)
          terms1 = exp1.hcursor.downField("terms").as[List[Json]].toOption.get
          _ = assert(terms1.nonEmpty, "export terms should include project terms")
          names1 = terms1.flatMap(_.hcursor.downField("name").as[String].toOption)
          _ = assert(names1.contains("词条索引库（term index db）"), s"terms=$names1")

          // 4. 不传 projectId ⇒ 热词只有显式项，导出 terms 为空（口径：可选项目，不默认关联）。
          up2 <- api(uploadOnce("noproj.wav")).value.flatMap(_.get.as[Json])
          key2 = up2.hcursor.downField("resourceKey").as[String].toOption.get
          imp2 <- jsonReq(
            api,
            Method.POST,
            "/recordings/import",
            Json.obj("path" -> key2.asJson, "title" -> "无项目会议".asJson, "hotwords" -> List("逃逸峰").asJson),
            acc
          )
          rec2 = imp2.hcursor.downField("recording").downField("id").as[String].toOption.get
          // 热词在导入时同步合成；导出术语只看 rec.projectId，无需等转写完成（省约 5s，避开测试级超时抖动）。
          _ = assertEquals(
            imp2.hcursor.downField("recording").downField("hotwords").as[List[String]],
            Right(List("逃逸峰"))
          )
          exp2 <- jsonReq(api, Method.POST, s"/recordings/$rec2/export", Json.Null, acc)
          _ = assert(exp2.hcursor.downField("terms").as[List[Json]].toOption.exists(_.isEmpty))
        yield ()).unsafeRunSync()
      }
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("本机破玻璃（local）归属的录音：已登录账号可读详情（此前 404 回归面）；Bearer/匿名仍拒绝") {
    val tmp = os.temp.dir(prefix = "rec-local-owner-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-reader", GatewaySessionStore.OriginRelayMint, "test")
        localSess <- sessions.create("local", GatewaySessionStore.OriginRelayMint, "test")
        rec = RecordingRecord.fresh(
          title = "本机导入的录音",
          audioPath = None,
          sourceUrl = None,
          mimeType = None,
          sizeBytes = None,
          hotwords = Nil,
          projectId = None,
          nowMs = System.currentTimeMillis()
        )
        saved <- RecordingStore.save(rec)
        owned <- OwnerStore
          .forDataRoot(tmp.toNIO)
          .createResource("recording", saved.id, Credential.ViaSession(localSess))
        _ = assert(owned, "fixture owner row must be written as local")
        owner <- OwnerStore.forDataRoot(tmp.toNIO).resolveResource("recording", saved.id)
        _ = assertEquals(owner, Some("local"))
        // 已登录账号（accountSub != local）可读出详情（此前 404 的回归面）。
        detail <- api(
          Request[IO](Method.GET, Uri.unsafeFromString(s"/recordings/${saved.id}"))
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        ).value
        detailJson <- detail.get.as[Json]
        _ = assertEquals(detail.map(_.status), Some(Status.Ok))
        _ = assertEquals(
          detailJson.hcursor.downField("recording").downField("title").as[String],
          Right("本机导入的录音")
        )
        // 匿名 401；Bearer（无 owner 映射，principal=Unknown）仍 403。
        anon <- api(
          Request[IO](Method.GET, Uri.unsafeFromString(s"/recordings/${saved.id}"))
        ).value
        _ = assertEquals(anon.map(_.status), Some(Status.Unauthorized))
        bearer <- api(
          Request[IO](Method.GET, Uri.unsafeFromString(s"/recordings/${saved.id}"))
            .putHeaders(org.http4s.Header.Raw(org.typelevel.ci.CIString("Authorization"), "Bearer fixture-token"))
        ).value
        _ = assertEquals(bearer.map(_.status), Some(Status.Forbidden))
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("鉴权与跨账号：匿名 401；他人账号读不到别人的录音；改名登记需要 speaker_profiles") {
    val tmp = os.temp.dir(prefix = "rec-auth-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        accA <- sessions.create("acc-a", GatewaySessionStore.OriginRelayMint, "test")
        accB <- sessions.create("acc-b", GatewaySessionStore.OriginRelayMint, "test")
        anon <- api(Request[IO](Method.GET, Uri.unsafeFromString("/recordings"))).value
        _ = assertEquals(anon.map(_.status), Some(Status.Unauthorized))
        _ <- jsonReq(
          api,
          Method.POST,
          "/recording-engines",
          Json.obj(
            "name" -> "自建".asJson,
            "protocol" -> "openai".asJson,
            "endpoint" -> "http://127.0.0.1:9/v1/audio/transcriptions".asJson
          ),
          accA
        )
        // A 建一条记录（无引擎默认不行——先设默认再建，绕开 503）。
        engs <- jsonReq(api, Method.GET, "/recording-engines", Json.Null, accA)
        engId = engs.hcursor
          .downField("engines")
          .as[List[Json]]
          .toOption
          .get
          .head
          .hcursor
          .downField("id")
          .as[String]
          .toOption
          .get
        _ <- jsonReq(api, Method.PUT, "/recording-engines/roles", Json.obj("defaultEngineId" -> engId.asJson), accA)
        upReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/single?sessionId=recordings&name=a.wav"))
          .withBodyStream(fs2.Stream.emits(AudioTranscode.silenceWav(0.5)).covary[IO])
          .addCookie(GatewaySessionStore.CookieName, accA.sessionId)
        upResp <- api(upReq).value
        upJson <- upResp.get.as[Json]
        fileKey = upJson.hcursor.downField("resourceKey").as[String].toOption.get
        imp <- jsonReq(api, Method.POST, "/recordings/import", Json.obj("path" -> fileKey.asJson), accA)
        recId = imp.hcursor.downField("recording").downField("id").as[String].toOption.get
        // B 读 A 的录音 ⇒ 404（资源不暴露存在性）。
        cross <- api(
          Request[IO](Method.GET, Uri.unsafeFromString(s"/recordings/$recId"))
            .addCookie(GatewaySessionStore.CookieName, accB.sessionId)
        ).value
        _ = assertEquals(cross.map(_.status), Some(Status.NotFound))
        // A 注册声纹：该引擎没返回 profiles（真实引擎连不上，记录无 profiles）⇒ 409 VOICEPRINT_UNAVAILABLE。
        // （引擎端口不可达 ⇒ 任务很快 failed；cancel 200 或已终态 409 都接受——不与 fiber 竞速。）
        cancelResp <- api(
          Request[IO](Method.POST, Uri.unsafeFromString(s"/recordings/$recId/cancel"))
            .withEntity(Json.Null)
            .addCookie(GatewaySessionStore.CookieName, accA.sessionId)
        ).value
        _ = assert(
          cancelResp.exists(r => r.status == Status.Ok || r.status == Status.Conflict),
          s"cancel status=${cancelResp.map(_.status)}"
        )
        reg <- api(
          Request[IO](Method.POST, Uri.unsafeFromString(s"/recordings/$recId/speakers/S01/register-voiceprint"))
            .withEntity(Json.obj("name" -> "x".asJson))
            .addCookie(GatewaySessionStore.CookieName, accA.sessionId)
        ).value
        _ = assertEquals(reg.map(_.status), Some(Status.Conflict))
        regJson <- reg.get.as[Json]
        _ = assertEquals(regJson.hcursor.downField("code").as[String], Right("VOICEPRINT_UNAVAILABLE"))
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("删除运行中/排队中的录音：409 ALREADY_RUNNING，不取消也不删记录；终态仍可删") {
    val tmp = os.temp.dir(prefix = "rec-del-running-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-del", GatewaySessionStore.OriginRelayMint, "test")
        base = RecordingRecord.fresh(
          title = "进行中的录音",
          audioPath = None,
          sourceUrl = None,
          mimeType = None,
          sizeBytes = None,
          hotwords = Nil,
          projectId = None,
          nowMs = System.currentTimeMillis()
        )
        statuses = List(RecordingStatus.Queued, RecordingStatus.Submitting, RecordingStatus.Running)
        _ <- statuses.traverse_ { st =>
          val rec = base.copy(id = RecordingRecord.newId(), status = st)
          for
            saved <- RecordingStore.save(rec)
            owned <- OwnerStore
              .forDataRoot(tmp.toNIO)
              .createResource("recording", saved.id, Credential.ViaSession(acc))
            _ = assert(owned, s"owner row must be written for ${saved.id}")
            resp <- api(
              Request[IO](Method.DELETE, Uri.unsafeFromString(s"/recordings/${saved.id}"))
                .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
            ).value
            _ = assertEquals(resp.map(_.status), Some(Status.Conflict), s"status=$st")
            body <- resp.get.as[Json]
            _ = assertEquals(body.hcursor.downField("code").as[String], Right("ALREADY_RUNNING"))
            still <- RecordingStore.read(saved.id)
            _ = assert(still.isDefined, s"record must still exist for $st")
            _ = assertEquals(still.map(_.status), Some(st))
          yield ()
        }
        done = base.copy(id = RecordingRecord.newId(), status = RecordingStatus.Completed)
        savedDone <- RecordingStore.save(done)
        _ <- OwnerStore
          .forDataRoot(tmp.toNIO)
          .createResource("recording", savedDone.id, Credential.ViaSession(acc))
        del <- jsonReq(api, Method.DELETE, s"/recordings/${savedDone.id}", Json.Null, acc)
        _ = assertEquals(del.hcursor.downField("ok").as[Boolean], Right(true))
        gone <- RecordingStore.read(savedDone.id)
        _ = assert(gone.isEmpty, "completed record must be deleted")
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("PATCH 改名：trim 生效并刷新 updatedAtMs；空/超长/缺失/非字符串/越权按口径拒绝") {
    val tmp = os.temp.dir(prefix = "rec-rename-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-rename", GatewaySessionStore.OriginRelayMint, "test")
        // 真实音频文件落盘：改名不得移动、改名或复制音频文件，audioPath 也必须保持原值。
        audioDir = tmp.toNIO.resolve("uploads").resolve("recordings")
        _ = Files.createDirectories(audioDir)
        audioBytes = "RIFF-recording-audio-fixture".getBytes(StandardCharsets.UTF_8)
        _ = Files.write(audioDir.resolve("keep-name.wav"), audioBytes)
        base = RecordingRecord.fresh(
          title = "旧标题",
          audioPath = Some("recordings/keep-name.wav"),
          sourceUrl = None,
          mimeType = None,
          sizeBytes = Some(audioBytes.length.toLong),
          hotwords = Nil,
          projectId = None,
          nowMs = System.currentTimeMillis() - 5000L
        )
        saved <- RecordingStore.save(base.copy(status = RecordingStatus.Completed))
        _ <- OwnerStore
          .forDataRoot(tmp.toNIO)
          .createResource("recording", saved.id, Credential.ViaSession(acc))
        patched <- jsonReq(api, Method.PATCH, s"/recordings/${saved.id}", Json.obj("title" -> "  新标题  ".asJson), acc)
        _ = assertEquals(patched.hcursor.downField("recording").downField("title").as[String], Right("新标题"))
        _ = assertEquals(
          patched.hcursor.downField("recording").downField("audioPath").as[String],
          Right("recordings/keep-name.wav")
        )
        _ = assert(
          Files.exists(audioDir.resolve("keep-name.wav")),
          "audio file must stay at its original path after rename"
        )
        _ = assert(
          java.util.Arrays.equals(Files.readAllBytes(audioDir.resolve("keep-name.wav")), audioBytes),
          "audio file bytes must be untouched after rename"
        )
        audioFilesAfterRename = Files.list(audioDir).iterator().asScala.map(_.getFileName.toString).toSet
        _ = assertEquals(audioFilesAfterRename, Set("keep-name.wav"))
        _ = assert(
          patched
            .hcursor
            .downField("recording")
            .downField("updatedAtMs")
            .as[Long]
            .toOption
            .exists(_ >= saved.updatedAtMs),
          "updatedAtMs must be refreshed"
        )
        // `fresh` 与 PATCH 共用同一长度上限。
        _ = assertEquals(
          RecordingRecord
            .fresh("x" * 500, None, None, None, None, Nil, None, 0L)
            .title
            .length,
          RecordingRecord.TitleMaxLength
        )
        badCases = List(
          Json.obj(),
          Json.obj("title" -> "   ".asJson),
          Json.obj("title" -> ("x" * (RecordingRecord.TitleMaxLength + 1)).asJson),
          Json.obj("title" -> 42.asJson)
        )
        _ <- badCases.traverse_ { payload =>
          api(
            Request[IO](Method.PATCH, Uri.unsafeFromString(s"/recordings/${saved.id}"))
              .withEntity(payload)
              .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          ).value.flatMap { resp =>
            IO(assertEquals(resp.map(_.status), Some(Status.BadRequest), s"payload=$payload"))
          }
        }
        unchanged <- RecordingStore.read(saved.id)
        _ = assertEquals(unchanged.map(_.title), Some("新标题"))
        other <- sessions.create("acc-rename-other", GatewaySessionStore.OriginRelayMint, "test")
        cross <- api(
          Request[IO](Method.PATCH, Uri.unsafeFromString(s"/recordings/${saved.id}"))
            .withEntity(Json.obj("title" -> "越权改名".asJson))
            .addCookie(GatewaySessionStore.CookieName, other.sessionId)
        ).value
        _ = assertEquals(cross.map(_.status), Some(Status.NotFound))
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }
end RecordingRoutesSpec

object RecordingRoutesSpec:

  /** profilesBody：S01 744 秒（≥30 无提示）、S02 8 秒（<30 有提示）。 */
  val profilesBody: String =
    """{"text":"碲锌镉那一块，逃逸峰看清了吗？看清了。","duration":8.0,
      |"segments":[
      | {"start":2.1,"end":4.6,"speaker":"S01","text":"碲锌镉那一块，逃逸峰看清了吗？"},
      | {"start":4.8,"end":8.0,"speaker":"S02","text":"看清了。"}],
      |"speaker_profiles":[
      | {"speaker":"S01","speech_s":744.0,"embedding":[0.1,0.2,0.3],"embedding_model":"campplus-54158b13"},
      | {"speaker":"S02","speech_s":8.0,"embedding":[0.4,0.5],"embedding_model":"campplus-54158b13"}]}""".stripMargin
