package nebflow.agent

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.{BotRecord, BotStore, SessionStore}
import nebflow.core.project.ProjectDef
import nebflow.shared.AgentModelConfig

class BotIdentityResolverSpec extends FunSuite:

  private val sampleBot = BotRecord(
    id = "bot-sched",
    name = "日程小助手",
    intro = "你是日程小助手，负责管理日程与相关项目",
    plugins = Nil,
    modelRef = Some("Irical/bot-model"),
    sessionId = "bot-sess-bot-sched",
    createdAt = 1000L,
    updatedAt = 1000L,
    isDefault = false,
    avatarUrl = Some("/api/bots/bot-sched/avatar"),
    projectIds = List("proj-alpha", "proj-beta")
  )

  test("Bot identity section renders display name, avatarUrl, and intro for unified PromptSections") {
    val section = BotIdentityResolver.buildBotIdentitySection(sampleBot)
    assert(section.contains("## Self"))
    assert(section.contains("bot-sched"))
    assert(section.contains("日程小助手"))
    assert(section.contains("/api/bots/bot-sched/avatar"))
    assert(section.contains("你是日程小助手，负责管理日程与相关项目"))
  }

  test("Bot model selection uses modelRef when configured and falls back to global default when absent") {
    val globalDefault = Some(AgentModelConfig(preferred = Some("Global/default-model")))

    val configured = BotIdentityResolver.resolveBotModel(sampleBot, globalDefault)
    assertEquals(configured, Some(AgentModelConfig(preferred = Some("Irical/bot-model"))))

    val unconfigured = BotIdentityResolver.resolveBotModel(sampleBot.copy(modelRef = None), globalDefault)
    assertEquals(unconfigured, globalDefault)
  }

  test("filterProjectsForBot enforces M:N binding and excludes unbound projects") {
    val p1 = ProjectDef(name = "proj-alpha", workspace = "/tmp/a", agentFile = "agent.md", createdAt = 1L)
    val p2 = ProjectDef(name = "proj-beta", workspace = "/tmp/b", agentFile = "agent.md", createdAt = 2L)
    val p3 = ProjectDef(name = "proj-gamma", workspace = "/tmp/c", agentFile = "agent.md", createdAt = 3L)
    val all = List(p1, p2, p3)

    val botA = sampleBot.copy(id = "bot-a", projectIds = List("proj-alpha", "proj-beta"))
    val botB = sampleBot.copy(id = "bot-b", projectIds = List("proj-beta"))
    val botEmpty = sampleBot.copy(id = "bot-empty", projectIds = Nil)

    assertEquals(
      BotIdentityResolver.filterProjectsForBot(all, botA)(_.name).map(_.name),
      List("proj-alpha", "proj-beta")
    )
    assertEquals(BotIdentityResolver.filterProjectsForBot(all, botB)(_.name).map(_.name), List("proj-beta"))
    assertEquals(BotIdentityResolver.filterProjectsForBot(all, botEmpty)(_.name), Nil)
  }

  test(
    "resolveForSession resolves BotRecord for sessionKind=bot (via botId or sessionId) and returns None for non-bot session"
  ) {
    val dir = os.temp.dir()
    try
      val sessionStore = new SessionStore(dir / "sessions", dir / "tasks")
      val botStore = new BotStore(dir / "bots.json")
      val bot =
        botStore.create(name = "Helper", intro = "Helps", sessionId = Some("bot-sess-1")).unsafeRunSync().toOption.get

      sessionStore.getOrCreateSession(bot.sessionId, bot.name, sessionKind = Some("bot")).unsafeRunSync()
      sessionStore.getOrCreateSession("main-sess", "Main", sessionKind = None).unsafeRunSync()
      sessionStore.getOrCreateSession("bot-orphan", "Orphan", sessionKind = Some("bot")).unsafeRunSync()

      // Bot session with record -> Some(bot)
      val found = BotIdentityResolver.resolveForSession(Some(bot.sessionId), sessionStore, botStore).unsafeRunSync()
      assertEquals(found.map(_.id), Some(bot.id))

      // Promoted session with explicit botId -> Some(bot)
      sessionStore.promoteToBotSession("main-sess", bot.id).unsafeRunSync()
      val promoted = BotIdentityResolver.resolveForSession(Some("main-sess"), sessionStore, botStore).unsafeRunSync()
      assertEquals(promoted.map(_.id), Some(bot.id))

      // Bot session without BotRecord -> None
      val orphan = BotIdentityResolver.resolveForSession(Some("bot-orphan"), sessionStore, botStore).unsafeRunSync()
      assertEquals(orphan, None)
    finally os.remove.all(dir)
  }

  test(
    "buildBotAllowedToolSet always includes AskUserQuestion, WebSearch, WebFetch, Card even with empty plugins or no sessionId"
  ) {
    val expectedMandatory = Set("AskUserQuestion", "WebSearch", "WebFetch", "Card")
    assertEquals(BotIdentityResolver.BotMandatoryTools, expectedMandatory)

    val noSessionTools = BotIdentityResolver.buildBotAllowedToolSet(None, Set.empty)
    val emptyPluginTools = BotIdentityResolver.buildBotAllowedToolSet(Some("bot-sess-empty"), Set.empty)
    val unmountedPluginTools =
      BotIdentityResolver.buildBotAllowedToolSet(Some("bot-sess-unmounted"), Set("nonexistent-plugin"))

    List(noSessionTools, emptyPluginTools, unmountedPluginTools).foreach { tools =>
      expectedMandatory.foreach { req =>
        assert(tools.contains(req), s"expected mandatory tool '$req' in $tools")
      }
      Set("Pop", "Task", "Delegate", "Mail", "Project", "AgentControl").foreach { orch =>
        assert(
          !tools.contains(orch),
          s"orchestration tool '$orch' must not leak into BotMandatoryTools/buildBotAllowedToolSet"
        )
      }
    }

    val registeredNames = nebflow.core.tools.ToolRegistry.ALL_TOOLS.map(_.name).toSet
    assert(registeredNames.contains("WebSearch"), "ToolRegistry.ALL_TOOLS must contain WebSearch")
    assert(registeredNames.contains("WebFetch"), "ToolRegistry.ALL_TOOLS must contain WebFetch")

    assert(nebflow.prompts.PromptCatalog.Roles.NebulaPromptTemplate.contains("AskUserQuestion"))
    val tempPrompt = BotIdentityResolver.buildTempSessionSystemPrompt
    assert(tempPrompt.contains("AskUserQuestion"))
    assert(tempPrompt.contains("SendMessage"))
    assert(!tempPrompt.contains("HandoffToBot"))
    assert(tempPrompt.contains("non-modification tasks"))
    // 交接口径收紧（作者 2026-12-12 19:46 令）：仅用户明确要求才交接，禁止主动交接。
    assert(
      tempPrompt.contains("Hand off ONLY when the user explicitly asks for it"),
      "temp prompt must gate handoff on an explicit user request"
    )
    assert(
      tempPrompt.contains("NEVER initiate a handoff on your own initiative"),
      "temp prompt must forbid self-initiated handoff"
    )
    assert(
      tempPrompt.contains("Modification alone is NOT a handoff trigger"),
      "temp prompt must not treat a modification task as an auto handoff reason"
    )
    assert(
      !tempPrompt.contains("or when the task requires code/file modifications"),
      "the modification-based auto-handoff clause must be gone from the temp prompt"
    )
    assert(
      !nebflow.prompts.PromptCatalog.Roles.NebulaPromptTemplate.contains("Explicit-Request-Only"),
      "the temp-only handoff hard rule must not leak into resident Bot prompts"
    )
    assert(tempPrompt.contains("#<project>"))
    assert(!tempPrompt.contains("prioritize handing it off"))
    assert(tempPrompt.contains("uicard"))
    assert(tempPrompt.contains("mermaid"))
    assert(tempPrompt.contains("Markdown tables"))
    assert(tempPrompt.contains("plain, simple"))
    assert(tempPrompt.contains("说人话"))
    // 归属 Bot 仓库改动闸（作者令 2026-12-14 18:43:38 + 18:48:34 补令；2026-12-19 10:56 改真闸）：
    // 认仓判据取项目登记（引擎侧代码闸），不依赖根会话的 # Mounted Projects 提示词段。
    assert(
      tempPrompt.contains("Owned-Repo Modification Gate"),
      "temp prompt must carry the owned-repo modification gate"
    )
    assert(
      tempPrompt.contains("ownership is resolved by the engine from the project registry"),
      "temp prompt must state the registry-based ownership criterion"
    )
    assert(
      tempPrompt.contains("「授权我直接改」") && tempPrompt.contains("「转发给 <Bot名>」"),
      "the gate must present exactly the two author-mandated options"
    )
    assert(
      tempPrompt.contains("Never pick an option for the user by default"),
      "the gate must forbid defaulting the option for the user"
    )
    assert(
      tempPrompt.contains("END THIS TURN with NO modification of that repo") &&
        tempPrompt.contains("ONLY that answer may unlock the repo"),
      "the engine's non-blocking 'do not wait' receipt must be explicitly overridden by the gate"
    )
    assert(
      tempPrompt.contains("your FIRST action after that answer is to read that project's own development norms"),
      "the authorized branch must order the dev-norms read as the first action"
    )
    assert(
      tempPrompt.contains("Read-only inspection") && tempPrompt.contains("needs no gate"),
      "read-only inspection must be excluded from the gate"
    )
    assert(
      tempPrompt.contains("AGENTS.md") && tempPrompt.contains("if those norms cannot be found, ASK the user"),
      "the authorized branch must read project dev norms first and ask when absent"
    )
    assert(
      tempPrompt.contains("a different repo or a larger scope requires asking again"),
      "the authorized scope must be re-asked outside its boundary"
    )
    assert(
      tempPrompt.contains("SendMessage(to=\"bot:<Bot名或botId>\"") && tempPrompt.contains(
        "do NOT change that repo yourself"
      ),
      "the forward branch must route via SendMessage without touching the repo"
    )
    assert(
      tempPrompt.contains("This gate is a USER decision, not a self-initiated handoff"),
      "the gate must not reintroduce self-initiated handoff"
    )
  }

  test("buildBotAllowedToolSet includes GenerateImage when imagegenEnabled=true and omits it when false") {
    val enabled = BotIdentityResolver.buildBotAllowedToolSet(Some("bot-sess-1"), Set.empty, imagegenEnabled = true)
    val disabled = BotIdentityResolver.buildBotAllowedToolSet(Some("bot-sess-1"), Set.empty, imagegenEnabled = false)
    assert(enabled.contains("GenerateImage"), s"expected GenerateImage when enabled, got: $enabled")
    assert(!disabled.contains("GenerateImage"), s"expected no GenerateImage when disabled, got: $disabled")
  }

  test("partitionProjectsForBot splits assigned projects, unassigned read-only projects, and dangling refs") {
    val bot = BotRecord(
      id = "bot-partial",
      name = "PartialBot",
      sessionId = "bot-sess-partial",
      createdAt = 1L,
      updatedAt = 1L,
      projectIds = List("proj-a", "proj-b-id", "proj-missing")
    )
    val all = List(
      ("proj-a", Some("id-a")),
      ("proj-b", Some("proj-b-id")),
      ("proj-c", Some("id-c")),
      ("proj-d", Some("id-d"))
    )
    val (assigned, readOnly, dangling) = BotIdentityResolver.partitionProjectsForBot(all, bot)(_._1, _._2)
    assertEquals(assigned.map(_._1), List("proj-a", "proj-b"))
    assertEquals(readOnly.map(_._1), List("proj-c", "proj-d"))
    assertEquals(dangling, List("proj-missing"))

    val unbound = BotRecord(
      id = "bot-unbound",
      name = "UnboundBot",
      sessionId = "bot-sess-unbound",
      createdAt = 1L,
      updatedAt = 1L,
      projectIds = Nil
    )
    val (uAssigned, uReadOnly, uDangling) = BotIdentityResolver.partitionProjectsForBot(all, unbound)(_._1, _._2)
    assertEquals(uAssigned, Nil)
    assertEquals(uReadOnly.map(_._1), List("proj-a", "proj-b", "proj-c", "proj-d"))
    assertEquals(uDangling, Nil)
  }
