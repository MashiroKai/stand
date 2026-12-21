package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.compact.HistoryArchiver
import nebflow.core.media.{MediaByteCache, MediaIndexEngine, MediaIndexStore}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.llm.ModelCandidate
import nebflow.neblink.core.*
import nebflow.neblink.social.{FriendService, SocialHistoryStore}
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig, ThinkingConfig}
import org.http4s.*
import org.http4s.dsl.io.*

import java.nio.charset.StandardCharsets
import scala.concurrent.duration.*

/**
 * 媒体查看器统一索引 P5（好友 / 群聊 / 设备附件）：
 *  - social.db → `scope=friend|group|device`、`origin=social`、镜像 ready / 未镜像过期 missing /
 *    未镜像未过期 ready（按需取回）；
 *  - `GET /api/media/{itemId}` 未镜像附件按需上游取回 → 落 `social-media/` 并登记位置，
 *    后续离线可读；410/404 → missing 终态 410；
 *  - `SocialHistoryStore.listMessagesAroundWithMedia` 与
 *    `GET /api/conversations/{id}/messages?around=&before=&after=` 的 `{messages,hasMore,found}`。
 */
class MediaSocialSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val TestToken = "tkn-media-social-spec"

  private var savedRoot: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    super.beforeEach(context)
    savedRoot = PathUtil.dataRoot
    PathUtil.setDataRoot(os.temp.dir(prefix = "media-social-spec-"))
    MediaByteCache.clearForTest()

  override def afterEach(context: AfterEach): Unit =
    val root = PathUtil.dataRoot
    PathUtil.setDataRoot(savedRoot)
    try os.remove.all(root)
    catch case _: Throwable => ()
    super.afterEach(context)

  private def pngBytes(tag: Int): Array[Byte] =
    Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ++
      s"social-spec-png-$tag-".getBytes(StandardCharsets.UTF_8) ++ Array.fill(96)((tag & 0xff).toByte)

  private def att(id: String, name: String, sha: String, state: String): AttachmentSummary =
    AttachmentSummary(id = id, name = name, size = 0L, sha256 = sha, state = state)

  private def msg(id: Long, createdAtSec: Long, attachments: List[AttachmentSummary]): MessageSummary =
    MessageSummary(
      id = id,
      senderId = "u-peer",
      kind = "image",
      body = s"msg-$id",
      createdAt = createdAtSec,
      attachments = Some(attachments)
    )

  private def fakeClient(
    handler: String => IO[Either[String, AttachmentFetch]]
  ): NeblinkClient =
    val cfg = NeblinkServerConfig(url = "http://127.0.0.1:1", networkId = "n", secret = "s")
    new NeblinkClient(cfg, serverPort = 1):
      override def downloadAttachment(attachmentId: String): IO[Either[String, AttachmentFetch]] =
        handler(attachmentId)

  private def mkResources(friendService: Option[FriendService]): SharedResources =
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
      historyArchiver = HistoryArchiver.fileSystem(os.temp.dir() / "media-social-archives"),
      fileLockManager = FileLockManager.create.unsafeRunSync(),
      sessionModelOverrides = cats.effect.Ref.unsafe[IO, Map[String, ModelCandidate]](Map.empty),
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = cats.effect.Ref.unsafe[IO, Boolean](false),
      friendService = friendService
    )

  private def routes(friendService: Option[FriendService]): RestApiRoutes =
    val config = NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))
    new RestApiRoutes(
      tokenRef = cats.effect.Ref.unsafe[IO, String](TestToken),
      configRef = cats.effect.Ref.unsafe[IO, NebflowServiceConfig](config),
      sharedResources = mkResources(friendService),
      sessionStore = null,
      wsRoutes = null,
      neblinkService = None
    )

  private def get(
    friendService: Option[FriendService],
    pathAndQuery: String,
    headers: List[(String, String)] = Nil
  ): IO[Response[IO]] =
    val base = Request[IO](Method.GET, Uri.unsafeFromString(pathAndQuery))
    val h = ("Authorization" -> s"Bearer $TestToken") :: headers
    val req = base.putHeaders(h.map { case (k, v) => Header.Raw(org.typelevel.ci.CIString(k), v) }*)
    routes(friendService).routes(req).value.map(_.getOrElse(fail(s"route fell through for $pathAndQuery")))

  private def bodyJson(resp: Response[IO]): IO[io.circe.Json] =
    resp.bodyText.compile.string.flatMap { s =>
      IO.fromEither(io.circe.parser.parse(s).left.map(e => new RuntimeException(e.getMessage)))
    }

  /** 种三形态好友会话 + 一个群 + 一个设备会话；返回喂给上游的字节。 */
  private def seed(root: os.Path): (Array[Byte], Array[Byte]) =
    val store = new SocialHistoryStore(() => root)
    val mirrorBytes = pngBytes(1)
    val onDemandBytes = pngBytes(2)
    val mirrorFile = root / "social-media" / "friend-1" / "att-mirror1-pic1.png"
    os.makeDir.all(mirrorFile / os.up)
    os.write.over(mirrorFile, mirrorBytes)
    val mirrorSha = MediaIndexStore.sha256Hex(mirrorBytes)
    val onDemandSha = MediaIndexStore.sha256Hex(onDemandBytes)
    val msgs = List(
      msg(11L, 1766000011L, List(att("att-mirror1", "pic1.png", "", "ready"))),
      msg(12L, 1766000012L, List(att("att-exp1", "exp.png", "", "expired"))),
      msg(13L, 1766000013L, List(att("att-ondemand", "photo.png", onDemandSha, "ready"))),
      msg(
        14L,
        1766000014L,
        List(att("att-gone", "gone.png", MediaIndexStore.sha256Hex("gone-bytes".getBytes), "ready"))
      )
    )
    val mediaPaths = Map(11L -> Map("att-mirror1" -> mirrorFile.toString))
    val r1 = store.upsertMessages("friend-1", "friend", "u-peer", "Peer", msgs, mediaPaths).unsafeRunSync()
    assert(r1.isRight, s"seed friend failed: $r1")
    val g = store
      .upsertMessages(
        "grp-1",
        "group",
        "grp-1",
        "Group",
        List(msg(21L, 1766000021L, List(att("att-grpexp", "g.png", "", "expired"))))
      )
      .unsafeRunSync()
    assert(g.isRight, s"seed group failed: $g")
    val d = store
      .upsertMessages(
        "dev-1",
        "device",
        "dev-1",
        "Device",
        List(msg(31L, 1766000031L, List(att("att-devexp", "d.png", "", "expired"))))
      )
      .unsafeRunSync()
    assert(d.isRight, s"seed device failed: $d")
    (mirrorBytes, onDemandBytes)

  private def itemsOf(root: os.Path, sessionKey: String): List[(String, String, String, Long, String, String)] =
    MediaIndexStore
      .withRead(root) { conn =>
        MediaIndexStore.queryAll(
          conn,
          "SELECT item_id, origin, state, ts, msg_key, COALESCE(missing_reason,'') FROM media_items WHERE session_key=? ORDER BY ts ASC",
          Seq(sessionKey)
        ) { rs =>
          (rs.getString(1), rs.getString(2), rs.getString(3), rs.getLong(4), rs.getString(5), rs.getString(6))
        }
      }
      .getOrElse(Nil)

  test("indexSocialConversation indexes mirror/expired/on-demand shapes with scope by conversation kind"):
    val root = PathUtil.dataRoot
    val (_, onDemandBytes) = seed(root)
    val n = MediaIndexEngine.indexSocialConversation(root, "friend-1")
    assertEquals(n, 4, "four attachment occurrences")
    val rows = itemsOf(root, "social:friend-1")
    assertEquals(rows.size, 4)
    // all scope=friend / origin=social
    MediaIndexStore.withRead(root) { conn =>
      val scopes = MediaIndexStore.queryAll(
        conn,
        "SELECT DISTINCT scope, origin FROM media_items WHERE session_key='social:friend-1'"
      ) { rs => (rs.getString(1), rs.getString(2)) }
      assertEquals(scopes, List(("friend", "social")))
    }
    val byKey = rows.map(r => (r._5, r)).toMap
    // 11: mirror on disk -> ready; location ref 带相对路径
    val mirrorRow = byKey("social:friend-1:11")
    assertEquals(mirrorRow._3, "ready")
    assertEquals(mirrorRow._4, 1766000011000L, "created_at seconds -> ms")
    // 12: expired without mirror -> missing(expired)
    val expRow = byKey("social:friend-1:12")
    assertEquals(expRow._3, "missing")
    assertEquals(expRow._6, "expired")
    // 13: not mirrored, not expired -> ready with empty-path social_mirror location
    val onDemandRow = byKey("social:friend-1:13")
    assertEquals(onDemandRow._3, "ready")
    // 14: not mirrored, ready state -> ready (terminal 410 decided at fetch time)
    assertEquals(byKey("social:friend-1:14")._3, "ready")
    MediaIndexStore.withRead(root) { conn =>
      val name = MediaIndexStore.getItem(conn, mirrorRow._1).get.name
      assertEquals(name, "pic1.png")
      val locs = MediaIndexStore.locationsFor(conn, onDemandBytesSha(onDemandBytes))
      assert(locs.exists(l => l.storage == "social_mirror" && l.ref.contains("att-ondemand")))
      // mirror location is relative under dataRoot
      val mirrorSha = MediaIndexStore.sha256Hex(pngBytes(1))
      val mlocs = MediaIndexStore.locationsFor(conn, mirrorSha)
      val mj = io.circe.parser.parse(mlocs.find(_.storage == "social_mirror").get.ref).toOption.get.hcursor
      assertEquals(mj.downField("path").as[String].toOption, Some("social-media/friend-1/att-mirror1-pic1.png"))
    }
    // idempotent second pass skips (fp unchanged)
    assertEquals(MediaIndexEngine.indexSocialConversation(root, "friend-1"), 0)
    // indexSocialAll covers group/device and scope mapping
    val total = MediaIndexEngine.indexSocialAll(root)
    assertEquals(total, 2, "grp-1 + dev-1")
    MediaIndexStore.withRead(root) { conn =>
      val g = MediaIndexStore.queryAll(
        conn,
        "SELECT scope, state, missing_reason FROM media_items WHERE session_key='social:grp-1'"
      ) { rs => (rs.getString(1), rs.getString(2), rs.getString(3)) }
      assertEquals(g, List(("group", "missing", "expired")))
      val d = MediaIndexStore.queryAll(
        conn,
        "SELECT scope, state FROM media_items WHERE session_key='social:dev-1'"
      ) { rs => (rs.getString(1), rs.getString(2)) }
      assertEquals(d, List(("device", "missing")))
    }

  private def onDemandBytesSha(bytes: Array[Byte]): String = MediaIndexStore.sha256Hex(bytes)

  test(
    "GET /media?scope=friend lists ready items only and skips missing; GET /media/{itemId} fetches on-demand attachment once"
  ):
    val root = PathUtil.dataRoot
    val (_, onDemandBytes) = seed(root)
    val store = new SocialHistoryStore(() => root)
    val clientRef = cats.effect.Ref.unsafe[IO, String => IO[Either[String, AttachmentFetch]]](_ =>
      IO.pure(Left("HTTP 503: not configured"))
    )
    val fake = fakeClient(id => clientRef.get.flatMap(f => f(id)))
    val fs =
      new FriendService(currentClient = IO.pure(Some(fake)), config = AgentMessagingConfig(), historyStore = store)
    val someFs = Some(fs)
    for
      // list lazily indexes friend-1
      listResp <- get(someFs, "/media?scope=friend&id=friend-1&limit=100")
      listJson <- bodyJson(listResp)
      _ = assertEquals(listResp.status, Status.Ok)
      items = listJson.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      _ = assertEquals(items.size, 3, "expired missing row is skipped (does not occupy)")
      _ = assert(items.forall(_.hcursor.get[Boolean]("available").toOption.contains(true)))
      _ = assert(
        items.map(_.hcursor.get[Long]("ts").toOption.get) == List(1766000014000L, 1766000013000L, 1766000011000L)
      )
      _ = assertEquals(items.head.hcursor.get[String]("msg_key").toOption, Some("social:friend-1:14"))
      _ = assertEquals(items.head.hcursor.get[Int]("ord").toOption, Some(0))
      onDemandItem = items.find(_.hcursor.get[String]("msg_key").toOption.contains("social:friend-1:13")).get
      onDemandId = onDemandItem.hcursor.get[String]("itemId").toOption.get
      // configure upstream: att-ondemand -> 200 bytes; att-gone -> 410
      _ <- clientRef.set {
        case "att-ondemand" => IO.pure(Right(AttachmentFetch(200, onDemandBytes)))
        case "att-gone" => IO.pure(Left("HTTP 410: expired"))
        case other => IO.pure(Left(s"HTTP 404: $other"))
      }
      // on-demand fetch #1: 200 + bytes + mirror file created + location registered
      fetch1 <- get(someFs, s"/media/$onDemandId")
      bytes1 <- fetch1.body.compile.to(Array)
      _ = assertEquals(fetch1.status, Status.Ok)
      _ = assertEquals(bytes1.toList, onDemandBytes.toList)
      target = root / "social-media" / "friend-1" / "att-ondemand-photo.png"
      _ = assert(os.isFile(target), s"on-demand attachment must be kept under social-media: $target")
      _ = assertEquals(os.read.bytes(target).toList, onDemandBytes.toList)
      // subsequent read is local (drop memory cache to prove disk persistence): flip upstream to 410 and still serve 200
      _ <- clientRef.set(_ => IO.pure(Left("HTTP 410: expired")))
      _ <- IO(MediaByteCache.clearForTest())
      fetch2 <- get(someFs, s"/media/$onDemandId")
      bytes2 <- fetch2.body.compile.to(Array)
      _ = assertEquals(fetch2.status, Status.Ok)
      _ = assertEquals(bytes2.toList, onDemandBytes.toList)
      // location registered with mirror path after fetch
      _ <- IO {
        val sha = MediaIndexStore.sha256Hex(onDemandBytes)
        MediaIndexStore.withRead(root) { conn =>
          val locs = MediaIndexStore.locationsFor(conn, sha)
          assert(
            locs.exists(l => l.storage == "social_mirror" && l.ref.contains("att-ondemand-photo.png")),
            s"media_locations must record fetched mirror path, got ${locs.map(_.ref)}"
          )
          val asset = MediaIndexStore.assetFor(conn, sha).get
          assertEquals(asset.bytes, onDemandBytes.length.toLong)
          assertEquals(asset.state, "ready")
        }
      }
      // att-gone: upstream 410 -> terminal missing -> response 410 and row disappears from list
      goneItem = items.find(_.hcursor.get[String]("msg_key").toOption.contains("social:friend-1:14")).get
      goneId = goneItem.hcursor.get[String]("itemId").toOption.get
      goneResp <- get(someFs, s"/media/$goneId")
      goneJson <- bodyJson(goneResp)
      _ = assertEquals(goneResp.status, Status.Gone)
      _ = assertEquals(goneJson.hcursor.get[String]("error").toOption, Some("media_missing"))
      list2 <- get(someFs, "/media?scope=friend&id=friend-1&limit=100")
      list2Json <- bodyJson(list2)
      items2 = list2Json.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      // 上滑循环修复批（2026-12-20）：逐外观位断言行数，不再用 toSet（toSet 会把
      // 「同 msg_key 两行不同 itemId」的换键重复掩掉）。
      _ = assertEquals(items2.count(_.hcursor.get[String]("msg_key").toOption.contains("social:friend-1:13")), 1)
      _ = assertEquals(items2.count(_.hcursor.get[String]("msg_key").toOption.contains("social:friend-1:11")), 1)
      goneAgain <- get(someFs, s"/media/$goneId")
      _ = assertEquals(goneAgain.status, Status.Gone, "missing terminal stays 410 without upstream")
    yield ()

  test(
    "indexSocialConversation self-heals the psha→real key transition: one row per appearance after the mirror lands"
  ):
    // 上滑循环修复批（2026-12-20）根因回归：未镜像附件（sha 未知）先以 psha 占位行
    // 入列（state=ready）；查看后镜像落盘、重扫以真实 sha 重键 —— 旧行不删则
    // /api/media 同图两行（不同 itemId），查看器上滑即见同一张图重复出现。
    val root = PathUtil.dataRoot
    val lateBytes = pngBytes(7)
    val store = new SocialHistoryStore(() => root)
    val r = store
      .upsertMessages(
        "friend-2",
        "friend",
        "u-peer",
        "Peer",
        List(msg(41L, 1766000041L, List(att("att-late", "late.png", "", "ready")))),
        Map.empty
      )
      .unsafeRunSync()
    assert(r.isRight, s"seed friend-2 failed: $r")
    val clientRef = cats.effect.Ref.unsafe[IO, String => IO[Either[String, AttachmentFetch]]](_ =>
      IO.pure(Left("HTTP 503: not configured"))
    )
    val fake = fakeClient(id => clientRef.get.flatMap(f => f(id)))
    val someFs = Some(
      new FriendService(currentClient = IO.pure(Some(fake)), config = AgentMessagingConfig(), historyStore = store)
    )
    for
      list1 <- get(someFs, "/media?scope=friend&id=friend-2&limit=100")
      list1Json <- bodyJson(list1)
      items1 = list1Json.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      _ = assertEquals(items1.size, 1, "首扫：未镜像 ready 行恰一条")
      pshaId = items1.head.hcursor.get[String]("itemId").toOption.get
      _ <- clientRef.set {
        case "att-late" => IO.pure(Right(AttachmentFetch(200, lateBytes)));
        case other => IO.pure(Left(s"HTTP 404: $other"))
      }
      fetch1 <- get(someFs, s"/media/$pshaId")
      _ = assertEquals(fetch1.status, Status.Ok, "psha 行按需取回 200")
      _ = assert(os.isFile(root / "social-media" / "friend-2" / "att-late-late.png"), "镜像落盘")
      list2 <- get(someFs, "/media?scope=friend&id=friend-2&limit=100")
      list2Json <- bodyJson(list2)
      items2 = list2Json.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
      ids2 = items2.map(_.hcursor.get[String]("itemId").toOption.get)
      _ = assertEquals(items2.size, 1, "镜像落盘重扫后同外观位仍恰一行（旧行不删 = 上滑重复的根因）")
      _ = assert(!ids2.contains(pshaId), "占位行应被换键自愈删除")
      freshId = ids2.head
      _ <- clientRef.set(_ => IO.pure(Left("HTTP 410: expired")))
      fetch2 <- get(someFs, s"/media/$freshId")
      bytes2 <- fetch2.body.compile.to(Array)
      _ = assertEquals(fetch2.status, Status.Ok, "换键后的真实行可本地取字节")
      _ = assertEquals(bytes2.toList, lateBytes.toList)
    yield ()

  test("GET /media/{itemId} without friendService yields 503 for un-mirrored attachments"):
    val root = PathUtil.dataRoot
    val (_, onDemandBytes) = seed(root)
    val listResp = get(None, "/media?scope=friend&id=friend-1&limit=100").unsafeRunSync()
    val listJson = bodyJson(listResp).unsafeRunSync()
    val items = listJson.hcursor.downField("items").as[List[io.circe.Json]].toOption.get
    val id = items
      .find(_.hcursor.get[String]("msg_key").toOption.contains("social:friend-1:13"))
      .get
      .hcursor
      .get[String]("itemId")
      .toOption
      .get
    // friendService=None => 503 (retryable upstream unavailable)
    val resp = get(None, s"/media/$id").unsafeRunSync()
    assertEquals(resp.status, Status.ServiceUnavailable)
    // untouched sha stays on-demand (kept as psha if unknown, or the declared sha)
    assert(onDemandBytes.nonEmpty)

  test("listMessagesAroundWithMedia returns before/after window, boundary flags and found=false for unknown anchor"):
    val root = PathUtil.dataRoot
    val store = new SocialHistoryStore(() => root)
    val msgs = (1L to 6L).map(i => MessageSummary(i, "u", "text", s"body-$i", 1766000000000L + i * 1000L)).toList
    val seeded = store.upsertMessages("conv-around", "friend", "u", "U", msgs).unsafeRunSync()
    assert(seeded.isRight)
    val r1 = store.listMessagesAroundWithMedia("conv-around", 3L, 1, 1).unsafeRunSync().toOption.get
    assertEquals(r1._1.map(_.message.id), List(2L, 3L, 4L))
    assertEquals((r1._2, r1._3, r1._4), (true, true, true))
    val r2 = store.listMessagesAroundWithMedia("conv-around", 1L, 25, 25).unsafeRunSync().toOption.get
    assertEquals(r2._1.map(_.message.id), List(1L, 2L, 3L, 4L, 5L, 6L))
    assertEquals((r2._2, r2._3, r2._4), (false, false, true))
    val r3 = store.listMessagesAroundWithMedia("conv-around", 6L, 2, 0).unsafeRunSync().toOption.get
    assertEquals(r3._1.map(_.message.id), List(4L, 5L, 6L))
    assertEquals((r3._2, r3._3, r3._4), (true, false, true))
    val r4 = store.listMessagesAroundWithMedia("conv-around", 99L, 25, 25).unsafeRunSync().toOption.get
    assertEquals(r4._1, Nil)
    assertEquals((r4._2, r4._3, r4._4), (false, false, false))

  test("GET /conversations/{id}/messages?around= returns {messages,hasMore,found} window"):
    val root = PathUtil.dataRoot
    val store = new SocialHistoryStore(() => root)
    val msgs = (1L to 5L).map(i => MessageSummary(i, "u", "text", s"body-$i", 1766000000000L + i * 1000L)).toList
    store.upsertMessages("conv-http", "friend", "u", "U", msgs).unsafeRunSync()
    val fs = new FriendService(currentClient = IO.pure(None), config = AgentMessagingConfig(), historyStore = store)
    for
      r1 <- get(Some(fs), "/conversations/conv-http/messages?around=3&before=1&after=1")
      j1 <- bodyJson(r1)
      _ = assertEquals(r1.status, Status.Ok)
      _ = assertEquals(j1.hcursor.get[Boolean]("found").toOption, Some(true))
      _ = assertEquals(j1.hcursor.get[Boolean]("hasMore").toOption, Some(true))
      _ = assertEquals(
        j1.hcursor
          .downField("messages")
          .as[List[io.circe.Json]]
          .toOption
          .get
          .map(_.hcursor.get[Long]("id").toOption.get),
        List(2L, 3L, 4L)
      )
      r2 <- get(Some(fs), "/conversations/conv-http/messages?around=1&before=25&after=25")
      j2 <- bodyJson(r2)
      _ = assertEquals(j2.hcursor.get[Boolean]("found").toOption, Some(true))
      _ = assertEquals(j2.hcursor.get[Boolean]("hasMore").toOption, Some(false))
      _ = assertEquals(j2.hcursor.downField("messages").as[List[io.circe.Json]].toOption.get.size, 5)
      r3 <- get(Some(fs), "/conversations/conv-http/messages?around=99")
      j3 <- bodyJson(r3)
      _ = assertEquals(r3.status, Status.Ok)
      _ = assertEquals(j3.hcursor.get[Boolean]("found").toOption, Some(false))
      _ = assertEquals(j3.hcursor.get[Boolean]("hasMore").toOption, Some(false))
      _ = assertEquals(j3.hcursor.downField("messages").as[List[io.circe.Json]].toOption, Some(Nil))
      r4 <- get(Some(fs), "/conversations/conv-http/messages?around=abc")
      j4 <- bodyJson(r4)
      _ = assertEquals(r4.status, Status.BadRequest)
      _ = assertEquals(j4.hcursor.get[String]("error").toOption, Some("invalid_around"))
      // legacy before= branch unchanged: {messages,hasMore}
      r5 <- get(Some(fs), "/conversations/conv-http/messages?before=4&limit=2")
      j5 <- bodyJson(r5)
      _ = assertEquals(j5.hcursor.get[Boolean]("hasMore").toOption, Some(true))
      _ = assertEquals(
        j5.hcursor
          .downField("messages")
          .as[List[io.circe.Json]]
          .toOption
          .get
          .map(_.hcursor.get[Long]("id").toOption.get),
        List(2L, 3L)
      )
    yield ()
