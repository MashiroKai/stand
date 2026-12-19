package nebflow.gateway.rest

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.gateway.*
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*

import java.nio.file.{Files, Paths}
import java.security.MessageDigest

class UploadRoutesSpec extends CatsEffectSuite:

  private def sha256Hex(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  private def makeApi(tmp: os.Path): IO[(HttpRoutes[IO], GatewaySessionStore)] =
    for
      sessions <- GatewaySessionStore.create()
      resources = SharedResources(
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
      api = new RestApiRoutes(
        tokenRef = Ref.unsafe[IO, String]("fixture-token"),
        sessions = sessions,
        configRef =
          Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        sharedResources = resources,
        sessionStore = null,
        wsRoutes = null
      ).routes
    yield (api, sessions)

  test("rejects unauthenticated and cross-account upload operations") {
    val tmp = os.temp.dir(prefix = "upload-auth-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        accA <- sessions.create("acc-A", GatewaySessionStore.OriginRelayMint, "test")
        accB <- sessions.create("acc-B", GatewaySessionStore.OriginRelayMint, "test")
        anonReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/single?sessionId=s1&name=a.txt"))
          .withBodyStream(fs2.Stream.emits("hello".getBytes("UTF-8")).covary[IO])
        anonResp <- api(anonReq).value
        _ = assertEquals(anonResp.map(_.status), Some(Status.Unauthorized))
        initReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/init"))
          .withEntity(
            Json.obj(
              "sessionId" -> "s1".asJson,
              "name" -> "big.bin".asJson,
              "size" -> 1000000L.asJson,
              "chunkSize" -> 524288.asJson
            )
          )
          .addCookie(GatewaySessionStore.CookieName, accA.sessionId)
        initResp <- api(initReq).value
        initJson <- initResp.get.as[Json]
        uploadId = initJson.hcursor.downField("uploadId").as[String].toOption.get
        crossChunk = Request[IO](Method.PUT, Uri.unsafeFromString(s"/uploads/$uploadId/chunks/0"))
          .withBodyStream(fs2.Stream.emits(new Array[Byte](524288)).covary[IO])
          .addCookie(GatewaySessionStore.CookieName, accB.sessionId)
        crossResp <- api(crossChunk).value
        _ = assertEquals(crossResp.map(_.status), Some(Status.Forbidden))
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("single upload commits unicode/special filenames and verifies SHA-256") {
    val tmp = os.temp.dir(prefix = "upload-single-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-1", GatewaySessionStore.OriginRelayMint, "test")
        payload = ("BOM-data-" * 1024).getBytes("UTF-8")
        expectedSha = sha256Hex(payload)
        sid = "1b3416b2-09df-44a8-b8b3-d15aa75dfa98"
        req = Request[IO](
          Method.POST,
          Uri.unsafeFromString(s"/uploads/single?sessionId=$sid&name=${Uri.encode("补充(1).xlsx")}&sha256=$expectedSha")
        )
          .withBodyStream(fs2.Stream.emits(payload).covary[IO])
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        resp <- api(req).value
        _ = assertEquals(resp.map(_.status), Some(Status.Ok))
        json <- resp.get.as[Json]
        _ = assertEquals(json.hcursor.downField("ok").as[Boolean], Right(true))
        _ = assertEquals(json.hcursor.downField("sha256").as[String], Right(expectedSha))
        _ = assertEquals(json.hcursor.downField("name").as[String], Right("补充(1).xlsx"))
        savedPath = Paths.get(json.hcursor.downField("path").as[String].toOption.get)
        _ = assert(Files.isRegularFile(savedPath))
        _ = assertEquals(sha256Hex(Files.readAllBytes(savedPath)), expectedSha)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("chunked upload assembles 10.5MB out-of-order concurrent chunks + retry with exact SHA-256") {
    val tmp = os.temp.dir(prefix = "upload-chunked-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-2", GatewaySessionStore.OriginRelayMint, "test")
        totalSize = 10 * 1024 * 1024 + 512 * 1024 // 10.5 MiB
        payload = Array.tabulate[Byte](totalSize)(i => ((i * 31 + 7) & 0xff).toByte)
        expectedSha = sha256Hex(payload)
        chunkSize = 2 * 1024 * 1024 // 2 MiB -> 6 chunks
        sid = "pscube-session-01"
        initReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/init"))
          .withEntity(
            Json.obj(
              "sessionId" -> sid.asJson,
              "name" -> "PCT_DAQ_1V0-202604.BRD".asJson,
              "mimeType" -> "application/octet-stream".asJson,
              "size" -> totalSize.toLong.asJson,
              "chunkSize" -> chunkSize.asJson,
              "totalChunks" -> 6.asJson
            )
          )
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        initResp <- api(initReq).value
        _ = assertEquals(initResp.map(_.status), Some(Status.Ok))
        initJson <- initResp.get.as[Json]
        uploadId = initJson.hcursor.downField("uploadId").as[String].toOption.get

        // Incomplete check before chunks finish
        earlyComplete = Request[IO](Method.POST, Uri.unsafeFromString(s"/uploads/$uploadId/complete"))
          .withEntity(Json.obj())
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        earlyResp <- api(earlyComplete).value
        _ = assertEquals(earlyResp.map(_.status), Some(Status.BadRequest))

        // Send chunks out-of-order concurrently (5, 2, 0, 4, 1, 3) + retry chunk 2
        order = List(5, 2, 0, 4, 1, 3, 2)
        _ <- order.parTraverse { idx =>
          val start = idx * chunkSize
          val end = math.min(totalSize, start + chunkSize)
          val slice = java.util.Arrays.copyOfRange(payload, start, end)
          val putReq = Request[IO](Method.PUT, Uri.unsafeFromString(s"/uploads/$uploadId/chunks/$idx"))
            .withBodyStream(fs2.Stream.emits(slice).covary[IO])
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          api(putReq).value.map { r =>
            assertEquals(r.map(_.status), Some(Status.Ok))
          }
        }

        completeReq = Request[IO](Method.POST, Uri.unsafeFromString(s"/uploads/$uploadId/complete"))
          .withEntity(Json.obj("sha256" -> expectedSha.asJson))
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        completeResp <- api(completeReq).value
        _ = assertEquals(completeResp.map(_.status), Some(Status.Ok))
        completeJson <- completeResp.get.as[Json]
        _ = assertEquals(completeJson.hcursor.downField("sha256").as[String], Right(expectedSha))
        _ = assertEquals(completeJson.hcursor.downField("size").as[Long], Right(totalSize.toLong))
        savedPath = Paths.get(completeJson.hcursor.downField("path").as[String].toOption.get)
        _ = assertEquals(Files.size(savedPath), totalSize.toLong)
        _ = assertEquals(sha256Hex(Files.readAllBytes(savedPath)), expectedSha)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("concurrent 10-file mixed batch commits all 10 files with exact SHA-256") {
    val tmp = os.temp.dir(prefix = "upload-batch-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-batch", GatewaySessionStore.OriginRelayMint, "test")
        sid = "batch-session-10"
        results <- (1 to 10).toList.parTraverse { i =>
          val size = if i <= 8 then i * 16 * 1024 else 3 * 1024 * 1024 + i * 1024
          val data = Array.tabulate[Byte](size)(k => ((k + i * 17) & 0xff).toByte)
          val expectedSha = sha256Hex(data)
          val req = Request[IO](Method.POST, Uri.unsafeFromString(s"/uploads/single?sessionId=$sid&name=file_$i.bin"))
            .withBodyStream(fs2.Stream.emits(data).covary[IO])
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          api(req).value.flatMap { r =>
            assertEquals(r.map(_.status), Some(Status.Ok))
            r.get.as[Json].map { j =>
              val p = Paths.get(j.hcursor.downField("path").as[String].toOption.get)
              assertEquals(sha256Hex(Files.readAllBytes(p)), expectedSha)
              p
            }
          }
        }
        _ = assertEquals(results.distinct.size, 10)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("single upload commits Chinese+space screenshot filename and preserves display name") {
    val tmp = os.temp.dir(prefix = "upload-cjk-space-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-cjk", GatewaySessionStore.OriginRelayMint, "test")
        payload = Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)
        expectedSha = sha256Hex(payload)
        sid = "cjk-session-1"
        rawName = "截屏2026-12-08 14.53.28.png"
        req = Request[IO](
          Method.POST,
          Uri.unsafeFromString(
            s"/uploads/single?sessionId=$sid&name=${Uri.encode(rawName)}&mimeType=${Uri.encode("image/png")}&sha256=$expectedSha"
          )
        )
          .withBodyStream(fs2.Stream.emits(payload).covary[IO])
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        resp <- api(req).value
        _ = assertEquals(resp.map(_.status), Some(Status.Ok))
        json <- resp.get.as[Json]
        _ = assertEquals(json.hcursor.downField("ok").as[Boolean], Right(true))
        _ = assertEquals(json.hcursor.downField("name").as[String], Right(rawName))
        _ = assertEquals(json.hcursor.downField("sha256").as[String], Right(expectedSha))
        savedPath = Paths.get(json.hcursor.downField("path").as[String].toOption.get)
        _ = assert(Files.isRegularFile(savedPath))
        _ = assertEquals(savedPath.getParent, tmp.toNIO.resolve("uploads").resolve(sid).toRealPath())
        _ = assertEquals(Files.readAllBytes(savedPath).toSeq, payload.toSeq)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  private def imageBytes(format: String): Array[Byte] =
    val img = new java.awt.image.BufferedImage(16, 16, java.awt.image.BufferedImage.TYPE_INT_RGB)
    val baos = new java.io.ByteArrayOutputStream()
    javax.imageio.ImageIO.write(img, format, baos)
    baos.toByteArray

  private def magicBytes(kind: String): Array[Byte] = kind match
    case "png" => Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)
    case "jpeg" => Array[Byte](0xff.toByte, 0xd8.toByte, 0xff.toByte, 0xe0.toByte, 0, 16, 'J', 'F', 'I', 'F', 0, 1)
    case "gif" => "GIF89a".getBytes("US-ASCII") ++ Array[Byte](1, 0, 1, 0, 0, 0, 1)
    case "webp" =>
      val b = new Array[Byte](24)
      "RIFF".getBytes("US-ASCII").copyToArray(b, 0)
      b(4) = 16
      "WEBP".getBytes("US-ASCII").copyToArray(b, 8)
      b
    case _ => "hello world".getBytes("UTF-8")

  private def singleUpload(
    api: HttpRoutes[IO],
    sid: String,
    session: String,
    name: String,
    mimeType: Option[String],
    payload: Array[Byte],
    expectedSha: Option[String] = None
  ): Json =
    val mimeParam = mimeType.map(m => s"&mimeType=${Uri.encode(m)}").getOrElse("")
    val shaParam = expectedSha.map(s => s"&sha256=$s").getOrElse("")
    val req = Request[IO](
      Method.POST,
      Uri.unsafeFromString(s"/uploads/single?sessionId=$sid&name=${Uri.encode(name)}$mimeParam$shaParam")
    )
      .withBodyStream(fs2.Stream.emits(payload).covary[IO])
      .addCookie(GatewaySessionStore.CookieName, session)
    api(req).value.unsafeRunSync() match
      case Some(resp) =>
        assertEquals(resp.status, Status.Ok)
        resp.as[Json].unsafeRunSync()
      case None => fail("upload route did not answer")

  test("single upload sniffs magic: JPEG bytes named .png are stored as .jpg with image/jpeg (#5432)") {
    val tmp = os.temp.dir(prefix = "upload-magic-jpeg-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-magic", GatewaySessionStore.OriginRelayMint, "test")
        payload = imageBytes("jpeg")
        sha = sha256Hex(payload)
        sid = "magic-session-1"
      yield
        val json = singleUpload(api, sid, acc.sessionId, "photo.png", Some("image/png"), payload, Some(sha))
        assertEquals(json.hcursor.downField("ok").as[Boolean], Right(true))
        assertEquals(json.hcursor.downField("mimeType").as[String], Right("image/jpeg"))
        assertEquals(json.hcursor.downField("name").as[String], Right("photo.jpg"))
        assertEquals(json.hcursor.downField("sha256").as[String], Right(sha))
        val saved = Paths.get(json.hcursor.downField("path").as[String].toOption.get)
        assertEquals(saved.getFileName.toString.endsWith(".jpg"), true)
        assert(Files.isRegularFile(saved))
        assertEquals(sha256Hex(Files.readAllBytes(saved)), sha)
      ).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("single upload corrects PNG/GIF/WebP extensions and leaves unknown signatures untouched (#5432)") {
    val tmp = os.temp.dir(prefix = "upload-magic-types-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-magic-types", GatewaySessionStore.OriginRelayMint, "test")
        sid = "magic-session-2"
      yield
        val cases = List(
          ("png", "picture.gif", "image/gif", "picture.png", "image/png"),
          ("gif", "anim.png", "image/png", "anim.gif", "image/gif"),
          ("webp", "shot.png", "image/png", "shot.webp", "image/webp")
        )
        cases.foreach { case (kind, inputName, wrongMime, expectedName, expectedMime) =>
          val json = singleUpload(api, sid, acc.sessionId, inputName, Some(wrongMime), magicBytes(kind))
          assertEquals(json.hcursor.downField("mimeType").as[String], Right(expectedMime), s"kind=$kind")
          assertEquals(json.hcursor.downField("name").as[String], Right(expectedName), s"kind=$kind")
        }
        val text = singleUpload(api, sid, acc.sessionId, "notes.txt", Some("text/plain"), magicBytes("text"))
        assertEquals(text.hcursor.downField("name").as[String], Right("notes.txt"))
        assertEquals(text.hcursor.downField("mimeType").as[String], Right("text/plain"))
      ).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("chunked upload also corrects a JPEG named .png at complete time (#5432)") {
    val tmp = os.temp.dir(prefix = "upload-magic-chunked-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-magic-chunked", GatewaySessionStore.OriginRelayMint, "test")
        payload = imageBytes("jpeg")
        sid = "magic-session-chunked"
        initReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/init"))
          .withEntity(
            Json.obj(
              "sessionId" -> sid.asJson,
              "name" -> "chunked.png".asJson,
              "mimeType" -> "image/png".asJson,
              "size" -> payload.length.toLong.asJson,
              "chunkSize" -> 262144.asJson,
              "totalChunks" -> 1.asJson
            )
          )
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        initResp <- api(initReq).value
        initJson <- initResp.get.as[Json]
        uploadId = initJson.hcursor.downField("uploadId").as[String].toOption.get
        putReq = Request[IO](Method.PUT, Uri.unsafeFromString(s"/uploads/$uploadId/chunks/0"))
          .withBodyStream(fs2.Stream.emits(payload).covary[IO])
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        putResp <- api(putReq).value
        _ = assertEquals(putResp.map(_.status), Some(Status.Ok))
        completeReq = Request[IO](Method.POST, Uri.unsafeFromString(s"/uploads/$uploadId/complete"))
          .withEntity(Json.obj())
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        completeResp <- api(completeReq).value
        _ = assertEquals(completeResp.map(_.status), Some(Status.Ok))
        json <- completeResp.get.as[Json]
        _ = assertEquals(json.hcursor.downField("name").as[String], Right("chunked.jpg"))
        _ = assertEquals(json.hcursor.downField("mimeType").as[String], Right("image/jpeg"))
        saved = Paths.get(json.hcursor.downField("path").as[String].toOption.get)
        _ = assertEquals(saved.getFileName.toString.endsWith(".jpg"), true)
        _ = assertEquals(Files.readAllBytes(saved).toSeq, payload.toSeq)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }

  test("replayed complete after commit returns the same Ok response (idempotent finalize)") {
    val tmp = os.temp.dir(prefix = "upload-complete-replay-")
    val original = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try
      (for
        (api, sessions) <- makeApi(tmp)
        acc <- sessions.create("acc-replay", GatewaySessionStore.OriginRelayMint, "test")
        totalSize = 3 * 1024 * 1024 + 123 // 2 chunks (2 MiB + 1 MiB + 123 B)
        payload = Array.tabulate[Byte](totalSize)(i => ((i * 13 + 5) & 0xff).toByte)
        expectedSha = sha256Hex(payload)
        chunkSize = 2 * 1024 * 1024
        sid = "replay-session-01"
        initReq = Request[IO](Method.POST, Uri.unsafeFromString("/uploads/init"))
          .withEntity(
            Json.obj(
              "sessionId" -> sid.asJson,
              "name" -> "thesis.pdf".asJson,
              "mimeType" -> "application/pdf".asJson,
              "size" -> totalSize.toLong.asJson,
              "chunkSize" -> chunkSize.asJson,
              "totalChunks" -> 2.asJson
            )
          )
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        initResp <- api(initReq).value
        initJson <- initResp.get.as[Json]
        uploadId = initJson.hcursor.downField("uploadId").as[String].toOption.get
        _ <- List(0, 1).traverse_ { idx =>
          val start = idx * chunkSize
          val end = math.min(totalSize, start + chunkSize)
          val slice = java.util.Arrays.copyOfRange(payload, start, end)
          val putReq = Request[IO](Method.PUT, Uri.unsafeFromString(s"/uploads/$uploadId/chunks/$idx"))
            .withBodyStream(fs2.Stream.emits(slice).covary[IO])
            .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
          api(putReq).value.map(r => assertEquals(r.map(_.status), Some(Status.Ok)))
        }
        completeReq = Request[IO](Method.POST, Uri.unsafeFromString(s"/uploads/$uploadId/complete"))
          .withEntity(Json.obj("sha256" -> expectedSha.asJson))
          .addCookie(GatewaySessionStore.CookieName, acc.sessionId)
        firstResp <- api(completeReq).value
        _ = assertEquals(firstResp.map(_.status), Some(Status.Ok))
        firstJson <- firstResp.get.as[Json]
        // 客户端超时后重放同一 complete（首次已提交并销毁会话）⇒ 仍是同一成功响应
        replayResp <- api(completeReq).value
        _ = assertEquals(replayResp.map(_.status), Some(Status.Ok))
        replayJson <- replayResp.get.as[Json]
        _ = assertEquals(replayJson, firstJson)
        savedPath = Paths.get(firstJson.hcursor.downField("path").as[String].toOption.get)
        _ = assert(Files.isRegularFile(savedPath))
        _ = assertEquals(sha256Hex(Files.readAllBytes(savedPath)), expectedSha)
      yield ()).unsafeRunSync()
    finally
      PathUtil.setDataRoot(original)
      os.remove.all(tmp)
  }
end UploadRoutesSpec
