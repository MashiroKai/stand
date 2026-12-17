package nebflow.gateway.rest

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.typelevel.ci.CIString

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.{ByteBuffer, ByteOrder}

import scala.concurrent.duration.*

/**
 * 电脑端应用内直录批 2A：草稿接口 `/api/recordings/captures` 的路由规格。
 *
 * 覆盖：创建草稿 / 分块顺序写入与幂等重发 / 乱序与冲突拒绝 / 跨 owner 隔离 /
 * 路径穿越与非法 id·seq 拒绝 / 分块上限 / finalize 产物为合法 RIFF WAV 且时长对 /
 * 丢弃删目录且不产生录音 / TTL 7 天清理（含面板列表前的机会式清扫）。
 */
class RecordingCaptureRoutesSpec extends CatsEffectSuite:

  override def munitIOTimeout: Duration = 90.seconds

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

  private def cookieReq(
    method: Method,
    uri: String,
    acc: SessionRecord
  ): Request[IO] =
    Request[IO](method, Uri.unsafeFromString(uri))
      .addCookie(GatewaySessionStore.CookieName, acc.sessionId)

  /** 发请求并返回 (status, body 文本)。 */
  private def raw(
    api: HttpRoutes[IO],
    req: Request[IO]
  ): IO[(Status, String)] =
    api(req).value.flatMap {
      case Some(r) =>
        r.body.through(fs2.text.utf8.decode).compile.string.map(b => (r.status, b))
      case None => IO.raiseError(new AssertionError(s"no route matched ${req.method} ${req.uri}"))
    }

  private def jsonReq(
    api: HttpRoutes[IO],
    method: Method,
    uri: String,
    body: Json,
    acc: SessionRecord
  ): IO[Json] =
    raw(api, cookieReq(method, uri, acc).withEntity(body)).flatMap {
      case (status, text) if status.code / 100 == 2 => IO.fromEither(parse(text).leftMap(e => new AssertionError(e.message)))
      case (status, text) => IO.raiseError(new AssertionError(s"$method $uri => HTTP ${status.code}: $text"))
    }

  private def putChunkReq(
    uri: String,
    bytes: Array[Byte],
    acc: SessionRecord
  ): Request[IO] =
    cookieReq(Method.PUT, uri, acc)
      .withBodyStream(fs2.Stream.emits(bytes).covary[IO])
      .putHeaders(Header.Raw(CIString("Content-Type"), "application/octet-stream"))

  private def createCapture(api: HttpRoutes[IO], acc: SessionRecord, body: Json = Json.obj()): IO[String] =
    jsonReq(api, Method.POST, "/recordings/captures", body, acc).map { j =>
      j.hcursor.downField("captureId").as[String].toOption.getOrElse(
        throw new AssertionError(s"captureId missing: $j")
      )
    }

  private def configureEngine(api: HttpRoutes[IO], acc: SessionRecord): IO[Unit] =
    jsonReq(
      api,
      Method.POST,
      "/recording-engines",
      Json.obj(
        "name" -> "stub".asJson,
        "protocol" -> "openai".asJson,
        "endpoint" -> "http://127.0.0.1:9/v1/audio/transcriptions".asJson
      ),
      acc
    ).flatMap { eng =>
      val engId = eng.hcursor.downField("engine").downField("id").as[String].toOption.get
      jsonReq(api, Method.PUT, "/recording-engines/roles", Json.obj("defaultEngineId" -> engId.asJson), acc).void
    }

  /** GET /recordings（列表）里该录音的投影（不存在 ⇒ None）。 */
  private def listRow(api: HttpRoutes[IO], acc: SessionRecord, id: String): IO[Option[Json]] =
    jsonReq(api, Method.GET, "/recordings", Json.Null, acc).map { j =>
      j.hcursor
        .downField("recordings")
        .as[List[Json]]
        .toOption
        .getOrElse(Nil)
        .find(_.hcursor.downField("id").as[String].toOption.contains(id))
    }

  test("create → 分块写入幂等/乱序/冲突 → 列表 → finalize 产出合法 RIFF WAV 且时长对 → 草稿删除") {
    val tmp = os.temp.dir(prefix = "cap-e2e-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-cap", GatewaySessionStore.OriginRelayMint, "test")
        _ <- configureEngine(api, acc)

        // 1. 创建草稿：目录与 meta.json 落盘。
        body <- jsonReq(
          api,
          Method.POST,
          "/recordings/captures",
          Json.obj("title" -> "组会直录".asJson, "sampleRate" -> 16000.asJson, "channels" -> 1.asJson),
          acc
        )
        captureId = body.hcursor.downField("captureId").as[String].toOption.get
        _ = assert(captureId.matches("^cap-[0-9a-f]{8}$"), s"captureId=$captureId")
        dir = tmp.toNIO.resolve("recordings").resolve("captures").resolve(captureId)
        _ = assert(Files.isDirectory(dir))
        _ = assert(Files.isRegularFile(dir.resolve("meta.json")))

        // 2. 写第 0 块（16000 样本 = 32000 字节 = 1s）。
        chunk0 = Array.fill[Byte](32000)(1.toByte)
        r0 <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", chunk0, acc))
        j0 <- IO.fromEither(parse(r0._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(r0._1, Status.Ok)
        _ = assertEquals(j0.hcursor.downField("seq").as[Int], Right(0))
        _ = assertEquals(j0.hcursor.downField("bytes").as[Int], Right(32000))
        _ = assertEquals(j0.hcursor.downField("durationMs").as[Long], Right(1000L))
        _ = assertEquals(j0.hcursor.downField("totalBytes").as[Long], Right(32000L))
        _ = assertEquals(j0.hcursor.downField("duplicate").as[Boolean], Right(false))

        // 3. 同 seq 同内容重发 ⇒ 幂等成功（不算新块）。
        r0b <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", chunk0, acc))
        j0b <- IO.fromEither(parse(r0b._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(r0b._1, Status.Ok)
        _ = assertEquals(j0b.hcursor.downField("duplicate").as[Boolean], Right(true))
        _ = assertEquals(j0b.hcursor.downField("totalBytes").as[Long], Right(32000L))

        // 4. 同 seq 不同内容 ⇒ 409 CHUNK_CONFLICT。
        conflicting = Array.fill[Byte](32000)(9.toByte)
        rConf <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", conflicting, acc))
        jConf <- IO.fromEither(parse(rConf._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(rConf._1, Status.Conflict)
        _ = assertEquals(jConf.hcursor.downField("code").as[String], Right("CHUNK_CONFLICT"))

        // 5. 跳号（seq 2 而 1 未到）⇒ 409 OUT_OF_ORDER。
        rGap <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/2", Array.fill[Byte](100)(1.toByte), acc))
        jGap <- IO.fromEither(parse(rGap._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(rGap._1, Status.Conflict)
        _ = assertEquals(jGap.hcursor.downField("code").as[String], Right("OUT_OF_ORDER"))

        // 6. seq -1 ⇒ 400 INVALID_SEQ。
        rNeg <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/-1", chunk0, acc))
        jNeg <- IO.fromEither(parse(rNeg._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(rNeg._1, Status.BadRequest)
        _ = assertEquals(jNeg.hcursor.downField("code").as[String], Right("INVALID_SEQ"))

        // 7. 写第 1 块（再 1s）⇒ 总量 2s。
        chunk1 = Array.fill[Byte](32000)(2.toByte)
        r1 <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/1", chunk1, acc))
        j1 <- IO.fromEither(parse(r1._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(r1._1, Status.Ok)
        _ = assertEquals(j1.hcursor.downField("totalBytes").as[Long], Right(64000L))
        _ = assertEquals(j1.hcursor.downField("totalDurationMs").as[Long], Right(2000L))

        // 8. 未完成列表：1 条，读数来自磁盘块。
        list1 <- jsonReq(api, Method.GET, "/recordings/captures?status=unfinished", Json.Null, acc)
        caps1 = list1.hcursor.downField("captures").as[List[Json]].toOption.get
        _ = assertEquals(caps1.length, 1)
        _ = assertEquals(caps1.head.hcursor.downField("captureId").as[String], Right(captureId))
        _ = assertEquals(caps1.head.hcursor.downField("durationMs").as[Long], Right(2000L))
        _ = assertEquals(caps1.head.hcursor.downField("bytes").as[Long], Right(64000L))
        _ = assertEquals(caps1.head.hcursor.downField("chunkCount").as[Int], Right(2))

        // 9. finalize ⇒ 202；产物落 uploads/recordings/<captureId>.wav。
        fin <- raw(
          api,
          cookieReq(Method.POST, s"/recordings/captures/$captureId/finalize", acc)
            .withEntity(Json.obj("title" -> "组会直录".asJson))
        )
        _ = assertEquals(fin._1, Status.Accepted, fin._2)
        finJson = parse(fin._2).toOption.get
        recId = finJson.hcursor.downField("recordingId").as[String].toOption.get
        _ = assertEquals(
          finJson.hcursor.downField("recording").downField("title").as[String],
          Right("组会直录")
        )

        // 10. 草稿目录已删除；列表已空。
        _ = assertEquals(Files.exists(dir), false)
        list2 <- jsonReq(api, Method.GET, "/recordings/captures", Json.Null, acc)
        _ = assertEquals(list2.hcursor.downField("captures").as[List[Json]].toOption.map(_.length), Some(0))

        // 11. WAV 是合法 RIFF/WAVE：PCM16、16k、单声道、data 区 = 两块顺序拼接、时长 = 2s。
        wavPath = tmp.toNIO.resolve("uploads").resolve("recordings").resolve(s"$captureId.wav")
        _ = assert(Files.isRegularFile(wavPath), s"missing $wavPath")
        wav = Files.readAllBytes(wavPath)
        bb = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
        ascii = (off: Int, len: Int) => new String(wav.slice(off, off + len), StandardCharsets.US_ASCII)
        _ = assertEquals(wav.length, 44 + 64000)
        _ = assertEquals(ascii(0, 4), "RIFF")
        _ = assertEquals(bb.getInt(4), 36 + 64000)
        _ = assertEquals(ascii(8, 4), "WAVE")
        _ = assertEquals(ascii(12, 4), "fmt ")
        _ = assertEquals(bb.getInt(16), 16)
        _ = assertEquals(bb.getShort(20).toInt, 1) // PCM
        _ = assertEquals(bb.getShort(22).toInt, 1) // mono
        _ = assertEquals(bb.getInt(24), 16000) // sampleRate
        _ = assertEquals(bb.getInt(28), 32000) // byteRate
        _ = assertEquals(bb.getShort(32).toInt, 2) // blockAlign
        _ = assertEquals(bb.getShort(34).toInt, 16) // bits
        _ = assertEquals(ascii(36, 4), "data")
        dataSize = bb.getInt(40)
        _ = assertEquals(dataSize, 64000)
        durationS = dataSize.toDouble / bb.getInt(28).toDouble
        _ = assertEquals(durationS, 2.0)
        _ = assert(wav.slice(44, 44 + 32000).sameElements(chunk0))
        _ = assert(wav.slice(44 + 32000, 44 + 64000).sameElements(chunk1))

        // 12. 录音出现在列表且时长 = 2s（服务端由 WAV/样本派生），audioPath 指向 uploads。
        row <- listRow(api, acc, recId)
        _ = assert(row.isDefined, s"recording $recId missing from list")
        _ = assertEquals(row.get.hcursor.downField("durationS").as[Long], Right(2L))
        _ = assertEquals(
          row.get.hcursor.downField("audioPath").as[String],
          Right(s"recordings/$captureId.wav")
        )

        // 收尾：取消测试里起的后台转写（端口不可达会很快失败；200/409 都接受）。
        can1 <- raw(api, cookieReq(Method.POST, s"/recordings/$recId/cancel", acc).withEntity(Json.Null))
        _ = assert(can1._1 == Status.Ok || can1._1 == Status.Conflict || can1._1 == Status.NotFound, s"${can1._1}")
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("丢弃草稿：DELETE 删目录且不产生录音；无草稿列表为空") {
    val tmp = os.temp.dir(prefix = "cap-discard-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-discard", GatewaySessionStore.OriginRelayMint, "test")
        empty <- jsonReq(api, Method.GET, "/recordings/captures?status=unfinished", Json.Null, acc)
        _ = assertEquals(empty.hcursor.downField("captures").as[List[Json]].toOption.map(_.length), Some(0))
        captureId <- createCapture(api, acc)
        dir = tmp.toNIO.resolve("recordings").resolve("captures").resolve(captureId)
        r0 <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", Array.fill[Byte](320)(0), acc))
        _ = assertEquals(r0._1, Status.Ok)
        del <- raw(api, cookieReq(Method.DELETE, s"/recordings/captures/$captureId", acc))
        _ = assertEquals(del._1, Status.Ok)
        _ = assertEquals(Files.exists(dir), false)
        list <- jsonReq(api, Method.GET, "/recordings/captures", Json.Null, acc)
        _ = assertEquals(list.hcursor.downField("captures").as[List[Json]].toOption.map(_.length), Some(0))
        recs <- jsonReq(api, Method.GET, "/recordings", Json.Null, acc)
        _ = assertEquals(recs.hcursor.downField("recordings").as[List[Json]].toOption.map(_.length), Some(0))
        // 再丢一次（目录已经不在）⇒ 404 CAPTURE_NOT_FOUND。
        del2 <- raw(api, cookieReq(Method.DELETE, s"/recordings/captures/$captureId", acc))
        del2Json <- IO.fromEither(parse(del2._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(del2._1, Status.NotFound)
        _ = assertEquals(del2Json.hcursor.downField("code").as[String], Right("CAPTURE_NOT_FOUND"))
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("跨 owner 隔离：他人草稿不可见；写块/finalize/丢弃 404；匿名 401") {
    val tmp = os.temp.dir(prefix = "cap-cross-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        accA <- sessions.create("acc-cap-a", GatewaySessionStore.OriginRelayMint, "test")
        accB <- sessions.create("acc-cap-b", GatewaySessionStore.OriginRelayMint, "test")
        captureId <- createCapture(api, accA)
        r0 <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", Array.fill[Byte](320)(1), accA))
        _ = assertEquals(r0._1, Status.Ok)
        dir = tmp.toNIO.resolve("recordings").resolve("captures").resolve(captureId)

        // B 的列表看不到 A 的草稿。
        listB <- jsonReq(api, Method.GET, "/recordings/captures", Json.Null, accB)
        _ = assertEquals(listB.hcursor.downField("captures").as[List[Json]].toOption.map(_.length), Some(0))
        // A 自己能看到。
        listA <- jsonReq(api, Method.GET, "/recordings/captures", Json.Null, accA)
        _ = assertEquals(listA.hcursor.downField("captures").as[List[Json]].toOption.map(_.length), Some(1))

        // B 写块 / finalize / 丢弃 ⇒ 404（不暴露存在性）。
        putB <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/1", Array.fill[Byte](320)(2), accB))
        _ = assertEquals(putB._1, Status.NotFound)
        finB <- raw(api, cookieReq(Method.POST, s"/recordings/captures/$captureId/finalize", accB).withEntity(Json.Null))
        _ = assertEquals(finB._1, Status.NotFound)
        delB <- raw(api, cookieReq(Method.DELETE, s"/recordings/captures/$captureId", accB))
        _ = assertEquals(delB._1, Status.NotFound)
        // A 的草稿与块目录原样保留。
        _ = assert(Files.isDirectory(dir))
        _ = assertEquals(Files.exists(dir.resolve("chunk-0.pcm")), true)
        _ = assertEquals(Files.exists(dir.resolve("chunk-1.pcm")), false)

        // 匿名 401。
        anonList <- raw(api, Request[IO](Method.GET, Uri.unsafeFromString("/recordings/captures")))
        _ = assertEquals(anonList._1, Status.Unauthorized)
        anonCreate <- raw(api, Request[IO](Method.POST, Uri.unsafeFromString("/recordings/captures")).withEntity(Json.obj()))
        _ = assertEquals(anonCreate._1, Status.Unauthorized)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("路径穿越 / 非法 id·seq·格式拒绝；分块超过 1MB ⇒ 413") {
    val tmp = os.temp.dir(prefix = "cap-sec-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-sec", GatewaySessionStore.OriginRelayMint, "test")
        captureId <- createCapture(api, acc)

        // 非法 id（含点 / ..）在写块、finalize、丢弃三处都被 400 拒绝。
        bad1 <- raw(api, putChunkReq("/recordings/captures/bad.id/chunks/0", Array.fill[Byte](32)(0), acc))
        bad1Json <- IO.fromEither(parse(bad1._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(bad1._1, Status.BadRequest)
        _ = assertEquals(bad1Json.hcursor.downField("code").as[String], Right("INVALID_CAPTURE_ID"))
        bad2 <- raw(api, putChunkReq("/recordings/captures/a..b/chunks/0", Array.fill[Byte](32)(0), acc))
        _ = assertEquals(bad2._1, Status.BadRequest)
        bad3 <- raw(api, cookieReq(Method.POST, "/recordings/captures/a..b/finalize", acc).withEntity(Json.Null))
        _ = assertEquals(bad3._1, Status.BadRequest)
        bad4 <- raw(api, cookieReq(Method.DELETE, "/recordings/captures/a..b", acc))
        _ = assertEquals(bad4._1, Status.BadRequest)
        // URL 编码穿越（..%2Fescape）同样拒绝，且不在根外产生任何目录。
        bad5 <- raw(api, putChunkReq("/recordings/captures/..%2Fescape/chunks/0", Array.fill[Byte](32)(0), acc))
        _ = assert(bad5._1 == Status.BadRequest || bad5._1 == Status.NotFound, s"status=${bad5._1}")
        _ = assertEquals(Files.exists(tmp.toNIO.resolve("recordings").resolve("escape")), false)

        // 非法 seq（非数字）。
        badSeq <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/abc", Array.fill[Byte](32)(0), acc))
        badSeqJson <- IO.fromEither(parse(badSeq._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(badSeq._1, Status.BadRequest)
        _ = assertEquals(badSeqJson.hcursor.downField("code").as[String], Right("INVALID_SEQ"))

        // 空块 ⇒ 400 EMPTY_CHUNK。
        emptyChunk <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", Array.emptyByteArray, acc))
        emptyJson <- IO.fromEither(parse(emptyChunk._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(emptyChunk._1, Status.BadRequest)
        _ = assertEquals(emptyJson.hcursor.downField("code").as[String], Right("EMPTY_CHUNK"))

        // 超 1MB ⇒ 413 CHUNK_TOO_LARGE。
        bigChunk = Array.fill[Byte](RecordingCaptureStore.MaxChunkBytes + 1)(0)
        big <- raw(api, putChunkReq(s"/recordings/captures/$captureId/chunks/0", bigChunk, acc))
        bigJson <- IO.fromEither(parse(big._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(big._1, Status.PayloadTooLarge)
        _ = assertEquals(bigJson.hcursor.downField("code").as[String], Right("CHUNK_TOO_LARGE"))

        // 不支持的草稿格式（双声道 / 采样率越界）⇒ 400 INVALID_CAPTURE_FORMAT。
        badFmt <- raw(
          api,
          cookieReq(Method.POST, "/recordings/captures", acc).withEntity(Json.obj("channels" -> 2.asJson))
        )
        badFmtJson <- IO.fromEither(parse(badFmt._2).leftMap(e => new AssertionError(e.message)))
        _ = assertEquals(badFmt._1, Status.BadRequest)
        _ = assertEquals(badFmtJson.hcursor.downField("code").as[String], Right("INVALID_CAPTURE_FORMAT"))
        badRate <- raw(
          api,
          cookieReq(Method.POST, "/recordings/captures", acc).withEntity(Json.obj("sampleRate" -> 100.asJson))
        )
        _ = assertEquals(badRate._1, Status.BadRequest)

        // 未知 status 过滤值 ⇒ 400 INVALID_STATUS。
        badStatus <- raw(api, cookieReq(Method.GET, "/recordings/captures?status=whatever", acc))
        _ = assertEquals(badStatus._1, Status.BadRequest)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }

  test("TTL 清理：lastChunkAtMs 超过 7 天的草稿被清掉，未过期保留；列表面机会式清扫") {
    val tmp = os.temp.dir(prefix = "cap-ttl-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions, _) <- makeApi(tmp)
        acc <- sessions.create("acc-ttl", GatewaySessionStore.OriginRelayMint, "test")
        oldId <- createCapture(api, acc)
        freshId <- createCapture(api, acc)
        _ <- raw(api, putChunkReq(s"/recordings/captures/$oldId/chunks/0", Array.fill[Byte](320)(1), acc))
        _ <- raw(api, putChunkReq(s"/recordings/captures/$freshId/chunks/0", Array.fill[Byte](320)(2), acc))

        // 把 old 的 meta.lastChunkAtMs 改成 8 天前（7 天 TTL）。
        oldMeta = tmp.toNIO.resolve("recordings").resolve("captures").resolve(oldId).resolve("meta.json")
        oldJson = parse(Files.readString(oldMeta)).toOption.get
        newLast = System.currentTimeMillis() - 8L * 24L * 3600L * 1000L
        _ = Files.writeString(
          oldMeta,
          oldJson.deepMerge(Json.obj("lastChunkAtMs" -> newLast.asJson)).noSpaces
        )
        oldDir = tmp.toNIO.resolve("recordings").resolve("captures").resolve(oldId)
        freshDir = tmp.toNIO.resolve("recordings").resolve("captures").resolve(freshId)

        // 显式 sweep（启动清理腿）：只删过期的。
        removed1 <- RecordingCaptureStore.sweepExpired()
        _ = assertEquals(removed1, 1)
        _ = assertEquals(Files.exists(oldDir), false)
        _ = assertEquals(Files.isDirectory(freshDir), true)

        // 再把 fresh 也改过期；列表接口前的机会式清扫应清掉它并返回空。
        freshMeta = freshDir.resolve("meta.json")
        freshJson = parse(Files.readString(freshMeta)).toOption.get
        _ = Files.writeString(
          freshMeta,
          freshJson.deepMerge(Json.obj("lastChunkAtMs" -> newLast.asJson)).noSpaces
        )
        list <- jsonReq(api, Method.GET, "/recordings/captures", Json.Null, acc)
        _ = assertEquals(list.hcursor.downField("captures").as[List[Json]].toOption.map(_.length), Some(0))
        _ = assertEquals(Files.exists(freshDir), false)

        // 未过期草稿不在 sweep 里被误删（再建一个、sweep 后仍在）。
        keepId <- createCapture(api, acc)
        _ <- raw(api, putChunkReq(s"/recordings/captures/$keepId/chunks/0", Array.fill[Byte](320)(3), acc))
        removed2 <- RecordingCaptureStore.sweepExpired()
        _ = assertEquals(removed2, 0)
        _ = assert(
          Files.isDirectory(tmp.toNIO.resolve("recordings").resolve("captures").resolve(keepId))
        )
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
      RecordingPanel.reset().unsafeRunSync()
  }
