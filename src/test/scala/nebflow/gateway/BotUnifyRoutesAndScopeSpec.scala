package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.agent.{BotIdentityResolver, ContextRefresher, MountedProjectList, SharedResources}
import nebflow.core.{BotRecord, BotStore, SessionStore}
import nebflow.core.project.{ProjectDef, ProjectStore}
import nebflow.llm.ModelCandidate
import nebflow.shared.{MemoryStore, MemoryWriteGate, NebflowServiceConfig, PathUtil, ServiceLlmConfig}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.headers.Authorization

import java.util.Base64

class BotUnifyRoutesAndScopeSpec extends CatsEffectSuite:
  private val previous = PathUtil.dataRoot
  private var root: os.Path = os.pwd
  private var sessionStore: SessionStore = null
  private var currentResources: SharedResources = null
  private val token = "bot-unify-test-token"

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bot-unify-routes-")
    val dataDir = root / "data"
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

  test("Multi-bot independent Soul.md and shared User.md via MemoryStore, ContextRefresher, and BotRoutes") {
    val botStore = BotStore.default
    val botA = botStore.create(name = "AlphaBot").unsafeRunSync().toOption.get
    val botB = botStore.create(name = "BetaBot").unsafeRunSync().toOption.get

    // Shared User.md
    MemoryStore.saveUserMemory("User prefers concise Chinese replies.").unsafeRunSync()

    // Independent Soul.md per bot via BotRoutes PUT /api/bots/:id/profile
    val putA = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))
            .withEntity(Json.obj("name" -> "AlphaRenamed".asJson, "soul" -> "I am Alpha Soul.".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putA.status, Status.Ok)

    val putB = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botB.id}/profile"))
            .withEntity(Json.obj("soul" -> "I am Beta Soul.".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putB.status, Status.Ok)

    // Verify independent Souls & no User/Memory mixed into /profile
    val profA = routes
      .run(authed(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))))
      .unsafeRunSync()
      .as[Json]
      .unsafeRunSync()
    assertEquals(profA.hcursor.downField("bot").downField("name").as[String], Right("AlphaRenamed"))
    assertEquals(profA.hcursor.downField("soul").as[String], Right("I am Alpha Soul."))
    assert(!profA.spaces2.contains("User prefers concise Chinese replies."))

    val profB = routes
      .run(authed(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/${botB.id}/profile"))))
      .unsafeRunSync()
      .as[Json]
      .unsafeRunSync()
    assertEquals(profB.hcursor.downField("soul").as[String], Right("I am Beta Soul."))

    // Verify ContextRefresher.buildMemoryBlockForBot injects each Bot's own Soul + shared User
    val memA = ContextRefresher.buildMemoryBlockForBot(botA.id)
    val memB = ContextRefresher.buildMemoryBlockForBot(botB.id)
    assert(memA.contains("I am Alpha Soul."))
    assert(!memA.contains("I am Beta Soul."))
    assert(memA.contains("User prefers concise Chinese replies."))

    assert(memB.contains("I am Beta Soul."))
    assert(!memB.contains("I am Alpha Soul."))
    assert(memB.contains("User prefers concise Chinese replies."))

    // Avatar upload & retrieval
    val pngHeader = Base64.getEncoder.encodeToString(Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 1, 2))
    val putAvatar = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botA.id}/avatar"))
            .withEntity(Json.obj("dataUrl" -> s"data:image/png;base64,$pngHeader".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putAvatar.status, Status.Ok)
    val getAvatar = routes
      .run(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/${botA.id}/avatar")))
      .unsafeRunSync()
    assertEquals(getAvatar.status, Status.Ok)
    assertEquals(getAvatar.contentType.map(_.mediaType), Some(MediaType.image.png))
    val bodyBytes = getAvatar.body.compile.to(Array).unsafeRunSync()
    assertEquals(bodyBytes.toSeq, Seq[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 1, 2))
  }

  test("M:N project <-> bot binding filters # Mounted Projects and enriches GET /api/projects with botNames") {
    // Create 3 projects in isolated dataRoot
    val p1 = ProjectDef(
      name = "proj-one",
      workspace = (root / "ws1").toString,
      agentFile = "agent.md",
      description = Some("First"),
      createdAt = 1L
    )
    val p2 = ProjectDef(
      name = "proj-two",
      workspace = (root / "ws2").toString,
      agentFile = "agent.md",
      description = Some("Second"),
      createdAt = 2L
    )
    val p3 = ProjectDef(
      name = "proj-unbound",
      workspace = (root / "ws3").toString,
      agentFile = "agent.md",
      description = Some("Unbound"),
      createdAt = 3L
    )
    List(p1, p2, p3).foreach { p =>
      val f = PathUtil.dataRoot / "projects" / p.name / "project.json"
      os.write.over(f, p.asJson.spaces2, createFolders = true)
    }

    // Create Bot A (proj-one, proj-two) and Bot B (proj-two) via POST /api/bots (no plugins required)
    val resA = routes
      .run(
        authed(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/bots"))
            .withEntity(Json.obj("name" -> "PlannerBot".asJson, "projectIds" -> List("proj-one", "proj-two").asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(resA.status, Status.Ok)
    val botA = resA.as[Json].unsafeRunSync().hcursor.downField("bot").as[BotRecord].toOption.get

    val resB = routes
      .run(
        authed(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/bots"))
            .withEntity(Json.obj("name" -> "CoderBot".asJson, "projectIds" -> List("proj-two").asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(resB.status, Status.Ok)
    val botB = resB.as[Json].unsafeRunSync().hcursor.downField("bot").as[BotRecord].toOption.get

    val botC = BotStore.default.create(name = "IdleBot", projectIds = Nil).unsafeRunSync().toOption.get

    // Verify # Mounted Projects filtering per Bot
    val allProjects = List(p1, p2, p3)
    val linesA = MountedProjectList.renderLines(
      BotIdentityResolver.filterProjectsForBot(allProjects, botA)(_.name).map(p => (p.name, p.description))
    )
    assert(linesA.contains("proj-one"))
    assert(linesA.contains("proj-two"))
    assert(!linesA.contains("proj-unbound"))

    val linesB = MountedProjectList.renderLines(
      BotIdentityResolver.filterProjectsForBot(allProjects, botB)(_.name).map(p => (p.name, p.description))
    )
    assert(!linesB.contains("proj-one"))
    assert(linesB.contains("proj-two"))
    assert(!linesB.contains("proj-unbound"))

    val linesC = MountedProjectList.renderLines(
      BotIdentityResolver.filterProjectsForBot(allProjects, botC)(_.name).map(p => (p.name, p.description))
    )
    assertEquals(linesC, MountedProjectList.EmptyText)

    // Verify GET /api/projects includes botNames & botIds for M:N
    val projResp = routes
      .run(authed(Request[IO](Method.GET, Uri.unsafeFromString("/api/projects"))))
      .unsafeRunSync()
    assertEquals(projResp.status, Status.Ok)
    val projRows = projResp.as[Json].unsafeRunSync().hcursor.downField("projects").as[List[Json]].toOption.get

    def botNamesOf(name: String): Set[String] =
      projRows
        .find(_.hcursor.downField("name").as[String] == Right(name))
        .flatMap(_.hcursor.downField("botNames").as[List[String]].toOption)
        .getOrElse(Nil)
        .toSet

    assertEquals(botNamesOf("proj-one"), Set("PlannerBot"))
    assertEquals(botNamesOf("proj-two"), Set("PlannerBot", "CoderBot"))
    assertEquals(botNamesOf("proj-unbound"), Set.empty[String])
  }

  test(
    "PUT/PATCH /api/bots/:id and PUT /api/bots/:id/profile persist projectIds/intro/modelRef and sync runtime plugins"
  ) {
    val botStore = BotStore.default
    val bot = botStore.create(name = "ConfigBot", projectIds = List("proj-a")).unsafeRunSync().toOption.get

    // 1. PUT /api/bots/:id/profile updates name, intro, projectIds, modelRef, soul
    val putProfile = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${bot.id}/profile"))
            .withEntity(
              Json.obj(
                "name" -> "ConfigBotUpdated".asJson,
                "intro" -> "Updated intro".asJson,
                "projectIds" -> List("proj-a", "proj-b").asJson,
                "modelRef" -> "mock/model-x".asJson,
                "soul" -> "Updated soul content".asJson
              )
            )
        )
      )
      .unsafeRunSync()
    assertEquals(putProfile.status, Status.Ok)
    val profJson = putProfile.as[Json].unsafeRunSync()
    val updated1 = profJson.hcursor.downField("bot").as[BotRecord].toOption.get
    assertEquals(updated1.name, "ConfigBotUpdated")
    assertEquals(updated1.intro, "Updated intro")
    assertEquals(updated1.projectIds, List("proj-a", "proj-b"))
    assertEquals(updated1.modelRef, Some("mock/model-x"))
    assertEquals(profJson.hcursor.downField("soul").as[String], Right("Updated soul content"))

    // 2. PATCH /api/bots/:id updates projectIds & clears modelRef
    val patchBot = routes
      .run(
        authed(
          Request[IO](Method.PATCH, Uri.unsafeFromString(s"/api/bots/${bot.id}"))
            .withEntity(
              Json.obj(
                "projectIds" -> List("proj-c").asJson,
                "modelRef" -> Json.Null
              )
            )
        )
      )
      .unsafeRunSync()
    assertEquals(patchBot.status, Status.Ok)
    val updated2 = patchBot.as[Json].unsafeRunSync().hcursor.downField("bot").as[BotRecord].toOption.get
    assertEquals(updated2.projectIds, List("proj-c"))
    assertEquals(updated2.modelRef, None)

    // 3. Runtime plugin mount pruning when authorized plugins change
    val sid = bot.sessionId
    nebflow.core.plugin.SessionPluginMounts.closeSession(sid)
    nebflow.core.plugin.SessionPluginMounts.record(
      nebflow.core.plugin.SessionPluginMounts.MountRecord(
        sessionId = sid,
        pluginName = "plug-keep",
        serverIds = List("plugin_plug-keep_engine"),
        engineTools = List("KeepTool"),
        builtinTools = Nil,
        skills = List(nebflow.core.plugin.SessionPluginMounts.SkillEntry("sk1", "Keep", "desc", "/tmp/k/SKILL.md")),
        mountedAt = 1L
      )
    )
    nebflow.core.plugin.SessionPluginMounts.record(
      nebflow.core.plugin.SessionPluginMounts.MountRecord(
        sessionId = sid,
        pluginName = "plug-drop",
        serverIds = List("plugin_plug-drop_engine"),
        engineTools = List("DropTool"),
        builtinTools = Nil,
        skills = List(nebflow.core.plugin.SessionPluginMounts.SkillEntry("sk2", "Drop", "desc", "/tmp/d/SKILL.md")),
        mountedAt = 2L
      )
    )
    BotIdentityResolver
      .syncBotPluginsRuntime(sid, List("plug-keep"), currentResources.pluginMcp)
      .unsafeRunSync()
    assertEquals(nebflow.core.plugin.SessionPluginMounts.mountedPluginNames(sid), Set("plug-keep"))
    val tail = BotIdentityResolver.buildBotTailContext(Some(sid), Set("plug-keep"))
    assertEquals(tail.size, 1)
    assert(tail.head.content.left.exists(_.contains("plug-keep")))
    assert(tail.head.content.left.exists(!_.contains("plug-drop")))
    nebflow.core.plugin.SessionPluginMounts.closeSession(sid)
  }

  test("DELETE /api/bots/:id deletes custom bot, cleans botDir, and rejects default bot with 403") {
    val botStore = BotStore.default
    val defaultBot = botStore.create(name = "TestBot", isDefault = true).unsafeRunSync().toOption.get
    val customBot = botStore.create(name = "TempHelper").unsafeRunSync().toOption.get
    botStore.writeBotAvatar(customBot.id, Array[Byte](1, 2, 3)).unsafeRunSync()
    assert(os.exists(botStore.botDir(customBot.id)))

    val delDefault = routes
      .run(authed(Request[IO](Method.DELETE, Uri.unsafeFromString(s"/api/bots/${defaultBot.id}"))))
      .unsafeRunSync()
    assertEquals(delDefault.status, Status.Forbidden)
    assert(botStore.get(defaultBot.id).unsafeRunSync().isDefined)

    val delMissing = routes
      .run(authed(Request[IO](Method.DELETE, Uri.unsafeFromString("/api/bots/nonexistent-bot"))))
      .unsafeRunSync()
    assertEquals(delMissing.status, Status.NotFound)

    val delCustom = routes
      .run(authed(Request[IO](Method.DELETE, Uri.unsafeFromString(s"/api/bots/${customBot.id}"))))
      .unsafeRunSync()
    assertEquals(delCustom.status, Status.Ok)
    assertEquals(botStore.get(customBot.id).unsafeRunSync(), None)
    assert(!os.exists(botStore.botDir(customBot.id)))
  }

  test("POST /api/bots and PUT /api/bots/:id persist avatarDataUrl and reject invalid dataUrl") {
    val botStore = BotStore.default
    val pngBytes = Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)
    val pngDataUrl = "data:image/png;base64," + java.util.Base64.getEncoder.encodeToString(pngBytes)

    // 1. Invalid avatarDataUrl is rejected with 400 and does not create bot
    val beforeCount = botStore.list.unsafeRunSync().size
    val badResp = routes
      .run(
        authed(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/bots"))
            .withEntity(Json.obj("name" -> "BadAvatarBot".asJson, "avatarDataUrl" -> "not-a-data-url".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(badResp.status, Status.BadRequest)
    assertEquals(botStore.list.unsafeRunSync().size, beforeCount)

    // 2. Valid avatarDataUrl on POST /api/bots persists avatar file and sets avatarUrl
    val createResp = routes
      .run(
        authed(
          Request[IO](Method.POST, Uri.unsafeFromString("/api/bots"))
            .withEntity(Json.obj("name" -> "PixelBot".asJson, "avatarDataUrl" -> pngDataUrl.asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(createResp.status, Status.Ok)
    val createdJson = createResp.as[Json].unsafeRunSync()
    val botId = createdJson.hcursor.downField("bot").downField("id").as[String].toOption.get
    val avatarUrl = createdJson.hcursor.downField("bot").downField("avatarUrl").as[Option[String]].toOption.flatten
    assertEquals(avatarUrl, Some(s"/api/bots/$botId/avatar"))

    val getAvatarResp = routes
      .run(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/$botId/avatar")))
      .unsafeRunSync()
    assertEquals(getAvatarResp.status, Status.Ok)
    assertEquals(getAvatarResp.body.compile.toList.unsafeRunSync(), pngBytes.toList)

    // 3. PUT /api/bots/:id with new avatarDataUrl updates stored avatar bytes
    val pngBytes2 = Array[Byte](0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6)
    val pngDataUrl2 = "data:image/png;base64," + java.util.Base64.getEncoder.encodeToString(pngBytes2)
    val putResp = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/$botId"))
            .withEntity(Json.obj("avatarDataUrl" -> pngDataUrl2.asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putResp.status, Status.Ok)
    val getAvatarResp2 = routes
      .run(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/$botId/avatar")))
      .unsafeRunSync()
    assertEquals(getAvatarResp2.status, Status.Ok)
    assertEquals(getAvatarResp2.body.compile.toList.unsafeRunSync(), pngBytes2.toList)
  }

  test("M1a per-bot Memory.md: profile read/write, validation gate, injection isolation") {
    val botStore = BotStore.default
    val botA = botStore.create(name = "MemBotA").unsafeRunSync().toOption.get
    val botB = botStore.create(name = "MemBotB").unsafeRunSync().toOption.get
    MemoryStore.saveUserMemory("User shared prefs.").unsafeRunSync()

    val putA = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))
            .withEntity(
              Json.obj(
                "soul" -> "I am MemA Soul.".asJson,
                "memory" -> "- A 场景 → stand profile user.K1\n".asJson
              )
            )
        )
      )
      .unsafeRunSync()
    assertEquals(putA.status, Status.Ok)
    val putB = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botB.id}/profile"))
            .withEntity(
              Json.obj(
                "soul" -> "I am MemB Soul.".asJson,
                "memory" -> "- B 场景 → profile-db user.K2\n".asJson
              )
            )
        )
      )
      .unsafeRunSync()
    assertEquals(putB.status, Status.Ok)

    val profA = routes
      .run(authed(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))))
      .unsafeRunSync()
      .as[Json]
      .unsafeRunSync()
    assertEquals(profA.hcursor.downField("soul").as[String], Right("I am MemA Soul."))
    assertEquals(profA.hcursor.downField("memory").as[String], Right("- A 场景 → stand profile user.K1"))
    val metaA = profA.hcursor.downField("memoryMeta")
    assertEquals(metaA.downField("limitBytes").as[Long], Right(4096L))
    assertEquals(metaA.downField("softLimitBytes").as[Long], Right(3276L))
    assertEquals(metaA.downField("caseCount").as[Int], Right(1))
    assertEquals(metaA.downField("caseLimit").as[Int], Right(25))
    assertEquals(metaA.downField("advisoryOnly").as[Boolean], Right(false))
    assert(metaA.downField("bytes").as[Long].toOption.exists(_ > 0L))

    val profB = routes
      .run(authed(Request[IO](Method.GET, Uri.unsafeFromString(s"/api/bots/${botB.id}/profile"))))
      .unsafeRunSync()
      .as[Json]
      .unsafeRunSync()
    assertEquals(profB.hcursor.downField("memory").as[String], Right("- B 场景 → profile-db user.K2"))

    // non-case content rejected by the index gate (400), file untouched
    val badPut = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))
            .withEntity(Json.obj("memory" -> "- 作者喜欢蓝色\n".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(badPut.status, Status.BadRequest)
    val badPutJson = badPut.as[Json].unsafeRunSync()
    assert(badPutJson.hcursor.downField("bytes").as[Long].toOption.exists(_ > 0L))
    assertEquals(badPutJson.hcursor.downField("limitBytes").as[Long], Right(4096L))
    assertEquals(badPutJson.hcursor.downField("caseCount").as[Int], Right(1))
    assertEquals(badPutJson.hcursor.downField("advisoryOnly").as[Boolean], Right(false))
    assertEquals(MemoryStore.loadBotMemoryIndex(botA.id), Some("- A 场景 → stand profile user.K1"))

    // Each Bot injects its own Soul + Memory index + shared User
    val memA = ContextRefresher.buildMemoryBlockForBot(botA.id)
    val memB = ContextRefresher.buildMemoryBlockForBot(botB.id)
    assert(memA.contains("## Soul\n\nI am MemA Soul."), memA)
    assert(memA.contains("## Memory index\n\n- A 场景 → stand profile user.K1"), memA)
    assert(memA.contains("## User\n\nUser shared prefs."), memA)
    assert(!memA.contains("B 场景"), "Bot A must not see Bot B index")
    assert(!memA.contains("MemB Soul"), "Bot A must not see Bot B Soul")
    assert(memB.contains("## Memory index\n\n- B 场景 → profile-db user.K2"), memB)
    assert(!memB.contains("A 场景"))
    assert(memB.contains("## User\n\nUser shared prefs."), memB)

    // >25 cases under 4KB: allowed, advisory only
    val line = "- 场景 → stand profile user.K1\n"
    val over25 = line * 26
    val putAdvisory = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))
            .withEntity(Json.obj("memory" -> over25.asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putAdvisory.status, Status.Ok)
    val advJson = putAdvisory.as[Json].unsafeRunSync()
    val advMeta = advJson.hcursor.downField("memoryMeta")
    assertEquals(advMeta.downField("caseCount").as[Int], Right(26))
    assertEquals(advMeta.downField("caseLimit").as[Int], Right(25))
    assertEquals(advMeta.downField("advisoryOnly").as[Boolean], Right(true))
    assert(
      advMeta.downField("advisoryReasons").as[List[String]].toOption.exists(_.contains("caseCount")),
      advJson.noSpaces
    )

    // >4KB: hard rejected with UI fields; file untouched
    val overHard = line * 150
    val putHard = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${botA.id}/profile"))
            .withEntity(Json.obj("memory" -> overHard.asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putHard.status, Status.BadRequest)
    val hardJson = putHard.as[Json].unsafeRunSync()
    assert(hardJson.hcursor.downField("bytes").as[Long].toOption.exists(_ > 4096L), hardJson.noSpaces)
    assertEquals(hardJson.hcursor.downField("limitBytes").as[Long], Right(4096L))
    assertEquals(hardJson.hcursor.downField("caseCount").as[Int], Right(150))
    assertEquals(hardJson.hcursor.downField("advisoryOnly").as[Boolean], Right(false))
    assertEquals(MemoryStore.loadBotMemoryIndex(botA.id), Some(over25.trim), "hard reject leaves previous index")
  }

  // ── 2026-12-22 批：资料页保存 × 存量不合规索引（生产事故回归） ──────
  //
  // 生产事故形态（2026-12-22 00:41，bot-a604e137）：作者在手机端 Bot 资料页只改
  // 置顶聊天等字段点保存，前端把 memory 编辑框内容**整文件回传**，存量不合规索引
  // （M1a 前经 Edit 直写落盘）随未改动的上送撞 MEMORYSTORE_INDEX_INVALID 闸，
  // 整个保存 400；且旧序 soul 先写，Soul 被半套落盘。修复 = ① 同内容写跳闸跳写
  // ② memory 腿先行（拒 ⇒ 零落盘）③ 错误改人话（error）+ 原始文案进 detail。

  test(
    "M1a profile save with legacy-invalid index: unchanged ⇒ 200 zero-write; changed invalid ⇒ 400 friendly zero-write; changed valid ⇒ 200"
  ) {
    val botStore = BotStore.default
    val bot = botStore.create(name = "MemLegacyBot").unsafeRunSync().toOption.get
    // 复刻生产存量：直接 os.write 绕闸造「M1a 前落盘」的不合规行（来源段超长 / 双箭头）
    val legacy =
      "- 场景一 → profile dimension agent-requirements.A3, field `media_delivery_routing`（`stand profile get agent-requirements.A3 --field media_delivery_routing`）\n" +
        "- 场景二 → 仓 `D:/projects/PsCube/docs/` 与知识库同名文档；裁定原话 → ConversationSearch 检索「实验仓结构裁定」\n"
    val legacyPath = PathUtil.dataRoot / "bots" / bot.id / "Memory.md"
    os.write.over(legacyPath, legacy, createFolders = true)

    // ① 未改动索引 + 只改名字 ⇒ 200，索引文件零变化（作者手机端场景）
    val okPut = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${bot.id}/profile"))
            .withEntity(Json.obj("name" -> "改名后".asJson, "memory" -> legacy.asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(okPut.status, Status.Ok, "未改动的存量不合规索引不得拦资料保存")
    assertEquals(os.read(legacyPath), legacy, "未改动 ⇒ 索引零变化")
    assertEquals(botStore.get(bot.id).unsafeRunSync().get.name, "改名后")

    // ② 改动索引但不合规 ⇒ 400：error=人话（无裸路径），detail=原始机制文案，code=稳定码；
    //    memory 腿先行 ⇒ Soul 与索引零落盘
    val soulPath = PathUtil.dataRoot / "bots" / bot.id / "Soul.md"
    val badPut = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${bot.id}/profile"))
            .withEntity(
              Json.obj(
                "soul" -> "新 Soul 内容".asJson,
                "memory" -> (legacy + "- 新增但不合规\n").asJson
              )
            )
        )
      )
      .unsafeRunSync()
    assertEquals(badPut.status, Status.BadRequest)
    val badJson = badPut.as[Json].unsafeRunSync()
    val errMsg = badJson.hcursor.downField("error").as[String].toOption.getOrElse("")
    assert(errMsg.contains("记忆索引格式不合规"), s"UI 主文案应为人话: $errMsg")
    assert(errMsg.contains("问题片段"), s"应附问题片段: $errMsg")
    assert(!errMsg.contains(legacyPath.toString), s"UI 主文案不得携带裸绝对路径: $errMsg")
    val rawDetail = badJson.hcursor.downField("detail").as[String].toOption.getOrElse("")
    assert(rawDetail.contains("拒绝写入"), s"原始机制文案保留在 detail: $rawDetail")
    assertEquals(badJson.hcursor.downField("code").as[String], Right(MemoryWriteGate.Code.IndexValidation))
    assertEquals(os.read(legacyPath), legacy, "被拒 ⇒ 索引零写")
    assert(!os.exists(soulPath), "memory 腿先行 ⇒ 被拒时 Soul 不半套落盘")

    // ③ 改动索引且合规 ⇒ 200 正常落盘
    val goodPut = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${bot.id}/profile"))
            .withEntity(Json.obj("memory" -> "- 新场景 → stand profile user.K1\n".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(goodPut.status, Status.Ok)
    assertEquals(os.read(legacyPath), "- 新场景 → stand profile user.K1\n")
  }

  test("M1a profile rename linkage: default agent.json displayName, Bot Soul name line, displayNameForRoot") {
    val botStore = BotStore.default
    // Production-shaped default bot id = bot-default
    botStore
      .upsertDefaultBot(
        BotRecord(
          id = "bot-default",
          name = "OldRoot",
          sessionId = "bot-sess-bot-default",
          createdAt = 1L,
          updatedAt = 1L,
          isDefault = true
        )
      )
      .unsafeRunSync()
    // Soul with existing 自我认知 name line
    MemoryStore
      .saveBotSoulMemory(
        "bot-default",
        "# Soul\n\n## 自我认知\n- 名字：OldRoot\n- 头像：未设置\n\n## 成长约定\n- keep\n"
      )
      .unsafeRunSync()
    // Non-default bot with existing name line
    val beta = botStore.create(name = "OldBeta").unsafeRunSync().toOption.get
    MemoryStore
      .saveBotSoulMemory(beta.id, "# Soul\n\n## 自我认知\n- 名字：OldBeta\n- 头像：未设置\n")
      .unsafeRunSync()
    // Non-default bot with no Soul file
    val gamma = botStore.create(name = "OldGamma").unsafeRunSync().toOption.get

    val putDefault = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString("/api/bots/bot-default/profile"))
            .withEntity(Json.obj("name" -> "NewRoot".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putDefault.status, Status.Ok)
    val agentJsonPath = PathUtil.dataRoot / "agents" / "Nebula" / "agent.json"
    assert(os.exists(agentJsonPath))
    val agentJson = io.circe.parser.parse(os.read(agentJsonPath)).toOption.get
    assertEquals(agentJson.hcursor.downField("displayName").as[String], Right("NewRoot"))
    val defaultSoul = MemoryStore.loadBotSoulMemory("bot-default").getOrElse("")
    assert(defaultSoul.contains("- 名字：NewRoot"), defaultSoul)
    assert(defaultSoul.contains("- 头像：未设置"))
    assert(defaultSoul.contains("- keep"), "段外内容不动")
    assertEquals(nebflow.core.entity.BuiltinAgents.displayNameForRoot, "NewRoot")

    val putBeta = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${beta.id}/profile"))
            .withEntity(Json.obj("name" -> "NewBeta".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putBeta.status, Status.Ok)
    val betaSoul = MemoryStore.loadBotSoulMemory(beta.id).getOrElse("")
    assert(betaSoul.contains("- 名字：NewBeta"), betaSoul)

    val putGamma = routes
      .run(
        authed(
          Request[IO](Method.PUT, Uri.unsafeFromString(s"/api/bots/${gamma.id}/profile"))
            .withEntity(Json.obj("name" -> "NewGamma".asJson))
        )
      )
      .unsafeRunSync()
    assertEquals(putGamma.status, Status.Ok)
    assert(
      !os.exists(MemoryStore.botSoulPath(gamma.id)),
      "rename must not create a missing Bot Soul.md"
    )
  }
