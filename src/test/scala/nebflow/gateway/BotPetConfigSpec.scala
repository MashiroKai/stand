package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.{Decoder, Json}
import io.circe.parser.parse
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.SharedResources
import nebflow.core.{BotPetConfig, BotRecord, BotStore, SessionStore}
import nebflow.llm.ModelCandidate
import nebflow.shared.{NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization
import org.typelevel.ci.CIString

import java.util.Base64

/**
 * 动态头像系统 B1「引擎 / 配置契约」批的验收测试（报告 §I B1 的四条 + 两条加固）。
 *
 * - ① 老 `bots.json`（无 `pet`）读入写出**字节等价**，绝不长出 `pet` 键。
 * - ② `PUT /api/bots/:id` 带 `pet` 后 `GET /api/bots/:id` 原样回读，且 `pet.sheet` 为 `null`（派生式，不落盘）。
 * - ③ `GET /api/bots/<id>/pet/sheet.png` → 200 + `Cache-Control: private, no-cache`；越界路径 → 400。
 * - ④ `POST /api/sessions {"sessionKind":"temp","botId":"…"}` 后索引该条 `botId` 命中且 `sessionKind` 仍是 `temp`。
 * - ⑤ 非法 `pet`（row 越界 / stateMap 指向不存在的动作）→ 400 可读原因。
 * - ⑥ `PUT .../pet/sheet.png` 只收 PNG 且 ≤ 4MB。
 */
class BotPetConfigSpec extends CatsEffectSuite:
  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var dataDir: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var currentResources: SharedResources = null
  private val token = "bot-pet-config-test-token"

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-pet-config-")
    dataDir = root / "data"
    PathUtil.setDataRoot(dataDir)
    sessionStore = new SessionStore(dataDir / "sessions", dataDir / "tasks")
    sessionStore.load.unsafeRunSync()
    currentResources = SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = sessionStore,
      projectRoot = root,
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

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(previous)
    os.remove.all(root)

  private def routes = org.http4s.server
    .Router(
      "/api" -> new RestApiRoutes(
        tokenRef = Ref.unsafe[IO, String](token),
        configRef =
          Ref.unsafe[IO, NebflowServiceConfig](NebflowServiceConfig(llm = ServiceLlmConfig(providers = Map.empty))),
        sharedResources = currentResources,
        sessionStore = sessionStore,
        wsRoutes = null,
        wsHub = new WsHub
      ).routes
    )
    .orNotFound

  private def authed(req: Request[IO]): Request[IO] =
    req.putHeaders(Authorization(Credentials.Token(AuthScheme.Bearer, token)))

  private def uri(path: String): Uri = Uri.unsafeFromString(path)

  private def botsFile: os.Path = dataDir / "bots" / "bots.json"

  private def newBot(name: String): BotRecord =
    BotStore.default.create(name = name).unsafeRunSync().toOption.get

  /** 蓝本形状的合法声明：6 列 × 2 行，两个动作，九态里映两条。 */
  private def validPet: Json = Json.obj(
    "kind" -> "pet".asJson,
    "frameSize" -> 128.asJson,
    "baseline" -> 112.asJson,
    "cols" -> 6.asJson,
    "rows" -> 2.asJson,
    "actions" -> Json.arr(
      Json.obj(
        "name" -> "idle".asJson,
        "row" -> 0.asJson,
        "count" -> 4.asJson,
        "frameMs" -> 120.asJson,
        "once" -> false.asJson
      ),
      Json.obj(
        "name" -> "listen".asJson,
        "row" -> 1.asJson,
        "count" -> 6.asJson,
        "frameMs" -> 100.asJson,
        "once" -> true.asJson
      )
    ),
    "stateMap" -> Json.obj("idle" -> "idle".asJson, "listening" -> "listen".asJson)
  )

  /** PNG 魔数开头的最小字节串（本批只校验魔数，不校验真实图片完整性）。 */
  private def tinyPng: Array[Byte] =
    Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) ++ "b1-sheet".getBytes("UTF-8")

  private def pngDataUrl(bytes: Array[Byte]): String =
    "data:image/png;base64," + Base64.getEncoder.encodeToString(bytes)

  private def botBlock(fileText: String, botId: String): String =
    parse(fileText).toOption
      .flatMap(_.hcursor.downField("bots").as[List[Json]].toOption)
      .getOrElse(Nil)
      .find(_.hcursor.downField("id").as[String].toOption.contains(botId))
      .map(_.spaces2)
      .getOrElse(fail(s"bot $botId missing from bots.json"))

  // ── ① 老 bots.json 读入写出字节等价 ────────────────────────────────────────

  test("B1-① legacy bots.json rewrites byte-identically and never grows a pet key") {
    val store = BotStore.default
    val changed = newBot("Legacy A")
    val untouched = newBot("Legacy B")
    val before = os.read(botsFile)
    assert(!before.contains("\"pet\""), s"legacy write must not emit a pet key:\n$before")

    // 只改 A：写腿会把整档重写（含未变的 B 的记录）
    assertEquals(store.update(changed.id, intro = Some("changed intro")).unsafeRunSync().isRight, true)
    val after = os.read(botsFile)
    assertEquals(botBlock(after, untouched.id), botBlock(before, untouched.id))
    assert(!after.contains("\"pet\""), s"pet key leaked into a pet-less bots.json:\n$after")
    assertEquals(store.get(changed.id).unsafeRunSync().flatMap(_.pet), None)
  }

  test("B1-①b BotRecord decode→encode is byte-stable for a hand-written pet-less record") {
    val legacy =
      """{"id":"bot-legacy","name":"Legacy","createdAt":1700000000000,"updatedAt":1700000000001}"""
    val record = Decoder[BotRecord].decodeJson(parse(legacy).toOption.get).toOption.get
    assertEquals(record.pet, None)
    val encoded = record.asJson
    assertEquals(encoded.hcursor.downField("pet").focus, None)
    val again = Decoder[BotRecord].decodeJson(parse(encoded.spaces2).toOption.get).toOption.get
    assertEquals(again.asJson.spaces2, encoded.spaces2)
  }

  // ── ② PUT pet → GET 原样回读 + pet.sheet 为 null ─────────────────────────

  test("B1-② PUT pet then GET reads it back verbatim with pet.sheet == null") {
    val bot = newBot("PetBot")
    val put = routes
      .run(authed(Request[IO](Method.PUT, uri(s"/api/bots/${bot.id}")).withEntity(Json.obj("pet" -> validPet))))
      .unsafeRunSync()
    assertEquals(put.status, Status.Ok)

    val got = routes.run(authed(Request[IO](Method.GET, uri(s"/api/bots/${bot.id}")))).unsafeRunSync()
    assertEquals(got.status, Status.Ok)
    val pet = got.as[Json].unsafeRunSync().hcursor.downField("bot").downField("pet")
    assertEquals(pet.downField("sheet").focus, Some(Json.Null))
    assertEquals(pet.focus.map(_.mapObject(_.remove("sheet"))), Some(validPet))

    // 落盘同样只存声明（sheet 恒为 null，路径由 botId 派生）
    val persisted = parse(os.read(botsFile)).toOption.get.hcursor.downField("bots").downN(0)
    assertEquals(persisted.downField("pet").downField("sheet").focus, Some(Json.Null))
    assertEquals(persisted.downField("pet").downField("cols").as[Int].toOption, Some(6))
  }

  // ── ③ 精灵表资源路由 ─────────────────────────────────────────────────────

  test("B1-③ GET pet/sheet.png → 200 + private, no-cache; traversal & off-whitelist → 400") {
    val bot = newBot("SpriteBot")
    val putSheet = routes
      .run(
        authed(
          Request[IO](Method.PUT, uri(s"/api/bots/${bot.id}/pet/sheet.png"))
            .withEntity(Json.obj("dataUrl" -> pngDataUrl(tinyPng).asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putSheet.status, Status.Ok)
    assertEquals(
      os.read.bytes(BotStore.default.botPetDir(bot.id) / "sheet.png").toList,
      tinyPng.toList
    )

    val ok = routes.run(Request[IO](Method.GET, uri(s"/api/bots/${bot.id}/pet/sheet.png"))).unsafeRunSync()
    assertEquals(ok.status, Status.Ok)
    assertEquals(ok.headers.get(CIString("Cache-Control")).map(_.head.value), Some("private, no-cache"))
    assertEquals(ok.headers.get(CIString("Content-Type")).map(_.head.value), Some("image/png"))

    // 白名单内的其它声明：不存在 ⇒ 404（与 400 区分：路径合法、文件没有）
    val missing = routes.run(Request[IO](Method.GET, uri(s"/api/bots/${bot.id}/pet/frames.json"))).unsafeRunSync()
    assertEquals(missing.status, Status.NotFound)

    List(
      s"/api/bots/${bot.id}/pet/../sheet.png",
      s"/api/bots/${bot.id}/pet/..%2Fsheet.png",
      s"/api/bots/${bot.id}/pet/sub%5Csheet.png",
      s"/api/bots/${bot.id}/pet/other.png",
      s"/api/bots/${bot.id}/pet/sheet.png%00.txt"
    ).foreach { path =>
      val resp = routes.run(Request[IO](Method.GET, uri(path))).unsafeRunSync()
      assertEquals(resp.status, Status.BadRequest, s"$path must be rejected with 400")
    }
  }

  // ── ④ temp 会话携带目标 Bot ──────────────────────────────────────────────

  test("B1-④ POST /api/sessions {sessionKind:temp, botId} lands botId + keeps sessionKind=temp") {
    val bot = newBot("TempOwner")
    val resp = routes
      .run(
        authed(
          Request[IO](Method.POST, uri("/api/sessions"))
            .withEntity(Json.obj("name" -> "新对话".asJson, "sessionKind" -> "temp".asJson, "botId" -> bot.id.asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(resp.status, Status.Ok)
    val created = resp.as[Json].unsafeRunSync()
    val sessionId = created.hcursor.downField("id").as[String].toOption.get
    assertEquals(created.hcursor.downField("sessionKind").as[String].toOption, Some("temp"))
    assertEquals(created.hcursor.downField("botId").as[String].toOption, Some(bot.id))

    val index = parse(os.read(dataDir / "sessions" / "_index.json")).toOption.get
    val row = index.hcursor
      .downField("sessions")
      .as[List[Json]]
      .toOption
      .get
      .find(_.hcursor.downField("id").as[String].toOption.contains(sessionId))
      .getOrElse(fail(s"session $sessionId missing from _index.json"))
    assertEquals(row.hcursor.downField("botId").as[String].toOption, Some(bot.id))
    assertEquals(row.hcursor.downField("sessionKind").as[String].toOption, Some("temp"))
  }

  test("B1-④b POST /api/sessions with an unknown botId → readable 400, no orphan session") {
    val resp = routes
      .run(
        authed(
          Request[IO](Method.POST, uri("/api/sessions"))
            .withEntity(Json.obj("sessionKind" -> "temp".asJson, "botId" -> "bot-does-not-exist".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(resp.status, Status.BadRequest)
    val body = resp.as[Json].unsafeRunSync()
    assertEquals(body.hcursor.downField("error").as[String].toOption, Some("Bot not found: bot-does-not-exist"))
    // 拒收不落半成品：索引里不存在指向该 id 的会话
    val indexFile = dataDir / "sessions" / "_index.json"
    assert(
      !os.isFile(indexFile) || !os.read(indexFile).contains("bot-does-not-exist"),
      "a rejected create must not leave an orphan session in the index"
    )
  }

  // ── ⑤ 非法 pet 校验 ─────────────────────────────────────────────────────

  test("B1-⑤ invalid pet (row out of range / unknown stateMap action) → readable 400") {
    val bot = newBot("StrictBot")
    def putPet(pet: Json): Response[IO] =
      routes
        .run(authed(Request[IO](Method.PUT, uri(s"/api/bots/${bot.id}")).withEntity(Json.obj("pet" -> pet))))
        .unsafeRunSync()

    val badRow = validPet.mapObject(
      _.add(
        "actions",
        Json.arr(
          Json.obj(
            "name" -> "idle".asJson,
            "row" -> 5.asJson,
            "count" -> 2.asJson,
            "frameMs" -> 100.asJson,
            "once" -> false.asJson
          )
        )
      )
    )
    val rowResp = putPet(badRow)
    assertEquals(rowResp.status, Status.BadRequest)
    assert(
      rowResp
        .as[Json]
        .unsafeRunSync()
        .hcursor
        .downField("error")
        .as[String]
        .toOption
        .exists(_.contains("out of range")),
      "row violation must be explained"
    )

    val badState = validPet.mapObject(_.add("stateMap", Json.obj("idle" -> "no-such-action".asJson)))
    val stateResp = putPet(badState)
    assertEquals(stateResp.status, Status.BadRequest)
    assert(
      stateResp
        .as[Json]
        .unsafeRunSync()
        .hcursor
        .downField("error")
        .as[String]
        .toOption
        .exists(_.contains("not a declared action name")),
      "stateMap violation must be explained"
    )

    // 拒收即不改存量：仍没有 pet
    assertEquals(BotStore.default.get(bot.id).unsafeRunSync().flatMap(_.pet), None)
  }

  // ── ⑥ 精灵表写回闸 ──────────────────────────────────────────────────────

  test("B1-⑥ PUT pet/sheet.png accepts PNG only and enforces the 4MB ceiling") {
    val bot = newBot("SheetBot")
    def putSheet(dataUrl: String): Response[IO] =
      routes
        .run(
          authed(
            Request[IO](Method.PUT, uri(s"/api/bots/${bot.id}/pet/sheet.png"))
              .withEntity(Json.obj("dataUrl" -> dataUrl.asJson))
          )
        )
        .unsafeRunSync()

    val oversize = new Array[Byte](4 * 1024 * 1024 + 1)
    System.arraycopy(tinyPng, 0, oversize, 0, tinyPng.length)
    val big = putSheet(pngDataUrl(oversize))
    assertEquals(big.status, Status.BadRequest)
    assert(
      big.as[Json].unsafeRunSync().hcursor.downField("error").as[String].toOption.exists(_.contains("4MB")),
      "oversize rejection must state the 4MB ceiling"
    )

    val notPng = putSheet("data:image/png;base64," + Base64.getEncoder.encodeToString("not a png".getBytes("UTF-8")))
    assertEquals(notPng.status, Status.BadRequest)

    val jpeg = putSheet("data:image/jpeg;base64," + Base64.getEncoder.encodeToString(tinyPng))
    assertEquals(jpeg.status, Status.BadRequest)

    // 什么都没落盘（拒收不留半成品）
    assert(!os.exists(BotStore.default.botPetDir(bot.id) / "sheet.png"))
  }

  // ── ⑦ 静态形象（动态头像统一，2026-12-19）──────────────────────────────

  test("B1-⑦ PUT/GET pet/static.png: static avatar served, PNG-only, bumps updatedAt version") {
    val bot = newBot("StaticAvatarBot")
    val before = BotStore.default.get(bot.id).unsafeRunSync().get.updatedAt
    def putStatic(dataUrl: String): Response[IO] =
      routes
        .run(
          authed(
            Request[IO](Method.PUT, uri(s"/api/bots/${bot.id}/pet/static.png"))
              .withEntity(Json.obj("dataUrl" -> dataUrl.asJson))
          )
        )
        .unsafeRunSync()

    val notPng = putStatic("data:image/png;base64," + Base64.getEncoder.encodeToString("not a png".getBytes("UTF-8")))
    assertEquals(notPng.status, Status.BadRequest)
    assert(!os.exists(BotStore.default.botPetDir(bot.id) / "static.png"))

    val put = putStatic(pngDataUrl(tinyPng))
    assertEquals(put.status, Status.Ok)
    assertEquals(
      os.read.bytes(BotStore.default.botPetDir(bot.id) / "static.png").toList,
      tinyPng.toList
    )
    val after = BotStore.default.get(bot.id).unsafeRunSync().get.updatedAt
    assert(after >= before, s"updatedAt must not go backwards ($before -> $after)")

    val ok = routes
      .run(Request[IO](Method.GET, uri(s"/api/bots/${bot.id}/pet/static.png?v=${after}")))
      .unsafeRunSync()
    assertEquals(ok.status, Status.Ok)
    assertEquals(ok.headers.get(CIString("Cache-Control")).map(_.head.value), Some("private, no-cache"))
    assertEquals(ok.headers.get(CIString("Content-Type")).map(_.head.value), Some("image/png"))
    // 注意：`as[Array[Byte]]` 会经 CirceEntityCodec 的开放隐式落到 circe 的
    // base64-JSON Decoder[Array[Byte]]（把 PNG 字节当 JSON 解 = Invalid JSON）。
    // 原始字节读法走 body 流，不经 EntityDecoder（20261220c 列车修，成员批自带红）。
    assertEquals(ok.body.compile.toVector.unsafeRunSync().toList, tinyPng.toList)
  }

  // ── kind 枚举口子 ───────────────────────────────────────────────────────

  test("BotPetConfig keeps the 9 canonical state keys and pins kind to 'pet' now") {
    assertEquals(
      BotPetConfig.StateKeys,
      List(
        "idle",
        "listening",
        "processing",
        "nebula-busy",
        "bg-agents",
        "frozen",
        "frozen-error",
        "mic-error",
        "offline"
      )
    )
    assertEquals(BotPetConfig(kind = "pet", cols = 6, rows = 2).validate, Left("pet.actions must not be empty"))
    val human = BotPetConfig(kind = "human", cols = 6, rows = 2)
    human.validate match
      case Left(err) => assert(err.contains("pet.kind"), s"unexpected message: $err")
      case Right(_) => fail("kind='human' must be rejected until the enum gains that value")
  }
