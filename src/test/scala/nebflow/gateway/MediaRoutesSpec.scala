package nebflow.gateway

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.compact.HistoryArchiver
import nebflow.core.media.{MediaIndexEngine, MediaIndexStore, MediaIngest}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowLogger, NebflowServiceConfig, PathUtil, ServiceLlmConfig, ThinkingConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.Base64
import scala.concurrent.duration.*

/**
 * 媒体查看器统一索引 REST 面（#5276 / 方案 v3 P2/P5/P6）：
 *  `GET /api/media`（分页游标、hasMore、msg_key/ord 契约、scope/id 校验、空库）
 *  `GET /api/media/{itemId}`（uploads 字节、归档字节区间 seek、ETag/Range、404/410）。
 */
class MediaRoutesSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val TestToken = "tkn-media-routes-spec"

  private var savedRoot: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    PathUtil.setDataRoot(os.temp.dir(prefix = "media-routes-spec-"))

  override def afterEach(context: AfterEach): Unit =
    val root = PathUtil.dataRoot
    PathUtil.setDataRoot(savedRoot)
    try os.remove.all(root)
    catch case _: Throwable => () // Windows SQLite WAL 句柄短暂滞留时容忍残留临时目录
    super.afterEach(context)

  private def pngBytes(tag: Int): Array[Byte] =
    Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ++
      s"route-spec-png-$tag-".getBytes(StandardCharsets.UTF_8) ++ Array.fill(128)((tag & 0xff).toByte)

  private def mkResources = SharedResources(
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
    historyArchiver = HistoryArchiver.fileSystem(os.temp.dir() / "media-routes-archives"),
    fileLockManager = FileLockManager.create.unsafeRunSync(),
    sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
    providerRegistry = null,
    healthMonitor = null,
    actorSystem = null,
    voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
    friendService = None
  )

  private def routes: RestApiRoutes =
    val config = NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
    new RestApiRoutes(
      tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
      configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](config),
      sharedResources = mkResources,
      sessionStore = null,
      wsRoutes = null,
      neblinkService = None
    )

  private def get(pathAndQuery: String, auth: Boolean = true, headers: List[(String, String)] = Nil): IO[Response[IO]] =
    val base = Request[IO](Method.GET, Uri.unsafeFromString(pathAndQuery))
    val h = (if auth then List("Authorization" -> s"Bearer $TestToken") else Nil) ++ headers
    val req = base.putHeaders(h.map { case (k, v) => Header.Raw(org.typelevel.ci.CIString(k), v) }*)
    routes.routes(req).value.map(_.getOrElse(fail(s"route fell through for $pathAndQuery")))

  private def bodyJson(resp: Response[IO]): IO[io.circe.Json] =
    resp.bodyText.compile.string.flatMap { s =>
      IO.fromEither(io.circe.parser.parse(s).left.map(e => new RuntimeException(e.getMessage)))
    }

  private def ingestOne(root: os.Path, sid: String, tag: Int, ts: Long, ord: Int): MediaIngest.Ingested =
    val src = os.temp(prefix = s"media-src-$tag-", suffix = ".png")
    os.write.over(src, pngBytes(tag))
    try
      MediaIngest
        .ingestImage(root, sid, src.toNIO, "agent-pop", s"tool:$ts:Pop:$ord", ts, ord, "assistant", s"pic-$tag.png")
        .getOrElse(fail("ingest failed"))
    finally os.remove(src)

  test("GET /media lists ready items with msg_key/ord, keyset cursor and hasMore; empty DB returns empty"):
    for
      root <- IO(PathUtil.dataRoot)
      // 空库形状：尚无 memory.db/memory 表 → 空结果而非 500
      emptyResp <- get("/media?scope=bot&id=ghost-session")
      emptyJson <- bodyJson(emptyResp)
      _ = assertEquals(emptyResp.status, Status.Ok)
      _ = assertEquals(emptyJson.hcursor.get[Boolean]("hasMore").toOption, Some(false))
      _ = assertEquals(emptyJson.hcursor.downField("items").as[List[io.circe.Json]].toOption, Some(Nil))
      sid = "bot-routes-1"
      i1 = ingestOne(root, sid, 1, 1000L, 0)
      i2 = ingestOne(root, sid, 2, 2000L, 0)
      i3 = ingestOne(root, sid, 3, 3000L, 0)
      r1 <- get(s"/media?scope=bot&id=$sid&limit=2")
      j1 <- bodyJson(r1)
      _ = assertEquals(r1.status, Status.Ok)
      items1 = j1.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      _ = assertEquals(items1.size, 2)
      _ = assertEquals(items1.map(_.hcursor.get[Long]("ts").toOption.get), List(3000L, 2000L))
      _ = assertEquals(items1.head.hcursor.get[String]("msg_key").toOption, Some(s"tool:3000:Pop:0"))
      _ = assertEquals(items1.head.hcursor.get[String]("msgKey").toOption, Some(s"tool:3000:Pop:0"))
      _ = assertEquals(items1.head.hcursor.get[Int]("ord").toOption, Some(0))
      _ = assertEquals(items1.head.hcursor.get[Boolean]("available").toOption, Some(true))
      _ = assertEquals(j1.hcursor.get[Boolean]("hasMore").toOption, Some(true))
      _ = assertEquals(j1.hcursor.get[String]("status").toOption, Some("ready"))
      cursor = j1.hcursor.get[String]("nextCursor").toOption.get
      _ = assert(cursor.nonEmpty)
      r2 <- get(s"/media?scope=bot&id=$sid&limit=2&before=$cursor")
      j2 <- bodyJson(r2)
      items2 = j2.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      _ = assertEquals(items2.map(_.hcursor.get[String]("itemId").toOption.get), List(i1.itemId))
      _ = assertEquals(j2.hcursor.get[Boolean]("hasMore").toOption, Some(false))
      rBadScope <- get(s"/media?scope=nope&id=$sid")
      _ = assertEquals(rBadScope.status, Status.BadRequest)
      rNoId <- get("/media?scope=bot")
      _ = assertEquals(rNoId.status, Status.BadRequest)
      rBadCursor <- get(s"/media?scope=bot&id=$sid&before=zzz")
      _ = assertEquals(rBadCursor.status, Status.BadRequest)
      rNoAuth <- get(s"/media?scope=bot&id=$sid", auth = false)
      _ = assert(rNoAuth.status != Status.Ok, s"auth gate must reject, got ${rNoAuth.status}")
      _ = assert(Set(i1.itemId, i2.itemId, i3.itemId).size == 3)
    yield ()

  test("GET /media/{itemId} serves upload bytes with ETag/Cache-Control, supports Range, 404 unknown and 410 missing"):
    for
      root <- IO(PathUtil.dataRoot)
      ing = ingestOne(root, "bot-bytes-1", 7, 5000L, 0)
      resp <- get(s"/media/${ing.itemId}")
      bytes <- resp.body.compile.to(Array)
      _ = assertEquals(resp.status, Status.Ok)
      _ = assertEquals(bytes.toList, pngBytes(7).toList, "bytes must equal uploaded image")
      _ = assertEquals(
        resp.headers
          .get(org.typelevel.ci.CIString("ETag"))
          .map(_.head.value)
          .map(_.stripPrefix("\"").stripSuffix("\"")),
        Some(ing.sha256)
      )
      _ = assert(resp.headers.get(org.typelevel.ci.CIString("Cache-Control")).exists(_.head.value.contains("private")))
      rangeResp <- get(s"/media/${ing.itemId}", headers = List("Range" -> "bytes=0-3"))
      rangeBytes <- rangeResp.body.compile.to(Array)
      _ = assertEquals(rangeResp.status, Status.PartialContent)
      _ = assertEquals(rangeBytes.toList, pngBytes(7).take(4).toList)
      _ = assert(
        rangeResp.headers.get(org.typelevel.ci.CIString("Content-Range")).exists(_.head.value.startsWith("bytes 0-3/"))
      )
      unknown <- get("/media/mi_does_not_exist")
      _ = assertEquals(unknown.status, Status.NotFound)
      // missing 行（文件不存在 / 不可服务）→ 410
      missingItem = MediaIndexStore.ItemRow(
        itemId = "mi_missing_probe",
        sessionKey = "bot-bytes-1",
        scope = "bot",
        origin = "agent-pop",
        msgKey = "tool:1:Pop:9",
        ts = 6000L,
        ord = 9,
        role = "assistant",
        name = "gone.png",
        mediaKind = "image",
        sha256 = MediaIndexStore.sha256Hex(pngBytes(99)),
        state = "missing",
        missingReason = "not_found"
      )
      _ <- IO(MediaIndexStore.withWriteTx(root) { c => MediaIndexStore.writeOccurrence(c, missingItem) })
      gone <- get("/media/mi_missing_probe")
      goneJson <- bodyJson(gone)
      _ = assertEquals(gone.status, Status.Gone)
      _ = assertEquals(goneJson.hcursor.get[String]("error").toOption, Some("media_missing"))
      _ = assertEquals(goneJson.hcursor.get[String]("reason").toOption, Some("not_found"))
    yield ()

  test("GET /media/{itemId} reads archived images via byte-range seek (no second copy on disk)"):
    val root = PathUtil.dataRoot
    val sid = "bot-archive-1"
    val comp = root / "sessions" / sid / "compaction"
    os.makeDir.all(comp)
    val img = pngBytes(42) ++ Array.fill(512)(0x33.toByte)
    val b64 = Base64.getEncoder.encodeToString(img)
    val arcJson =
      s"""[{"role":"user","timestamp":1700000000000,"content":[
         |  {"type":"text","text":"归档图片"},
         |  {"type":"image","data":"$b64","mediaType":"image/png"}
         |]}]""".stripMargin
    os.write.over(comp / "20261218-120000-before.json", arcJson)
    for
      _ <- IO(MediaIndexEngine.indexSession(root, sid, force = true))
      listResp <- get(s"/media?scope=bot&id=$sid")
      listJson <- bodyJson(listResp)
      items = listJson.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      _ = assertEquals(items.size, 1)
      _ = assertEquals(items.head.hcursor.get[String]("origin").toOption, Some("archive"))
      itemId = items.head.hcursor.get[String]("itemId").toOption.get
      resp <- get(s"/media/$itemId")
      bytes <- resp.body.compile.to(Array)
      _ = assertEquals(resp.status, Status.Ok)
      _ = assertEquals(bytes.toList, img.toList, "归档字节解码必须与原图一致")
      // 不物化第二份
      _ = assertEquals(os.exists(root / "uploads" / sid), false)
    yield ()

  test("list route rejects missing db path traversal style ids without touching arbitrary files"):
    for
      r <- get("/media?scope=bot&id=../../etc/passwd")
      j <- bodyJson(r)
      _ = assertEquals(r.status, Status.Ok)
      _ = assertEquals(j.hcursor.downField("items").as[List[io.circe.Json]].toOption, Some(Nil))
    yield ()
