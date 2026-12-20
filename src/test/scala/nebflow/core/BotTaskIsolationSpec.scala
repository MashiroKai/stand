package nebflow.core

import munit.FunSuite
import nebflow.core.eventtask.{EventTask, EventTaskKind, EventTriggerSpec}

class BotTaskIsolationSpec extends FunSuite:

  private val defaultBot = BotRecord(
    id = "bot-default",
    name = "Stand",
    sessionId = "main-legacy-sess",
    createdAt = 1L,
    updatedAt = 1L,
    isDefault = true
  )

  private val botA = BotRecord(
    id = "bot-a",
    name = "Bot A",
    sessionId = "bot-sess-bot-a",
    createdAt = 2L,
    updatedAt = 2L
  )

  private val botB = BotRecord(
    id = "bot-b",
    name = "Bot B",
    sessionId = "",
    createdAt = 3L,
    updatedAt = 3L
  )

  private val bots = List(defaultBot, botA, botB)

  test("resolveBotId prefers explicit botId and falls back to matching bot sessionId") {
    assertEquals(BotTaskIsolation.resolveBotId(Some(" bot-a "), "main-legacy-sess", bots), Some("bot-a"))
    assertEquals(BotTaskIsolation.resolveBotId(None, "bot-sess-bot-a", bots), Some("bot-a"))
    assertEquals(BotTaskIsolation.resolveBotId(None, "bot-sess-bot-b", bots), Some("bot-b"))
    assertEquals(BotTaskIsolation.resolveBotId(None, "main-legacy-sess", bots), Some("bot-default"))
    assertEquals(BotTaskIsolation.resolveBotId(None, "unknown-sess", bots), None)
  }

  test("matchesScope isolates bot tasks and assigns legacy unattributed tasks to bot-default") {
    assert(BotTaskIsolation.matchesScope(Some("bot-a"), "bot-sess-bot-a", Some("bot-a"), Some("bot-sess-bot-a"), bots))
    assert(!BotTaskIsolation.matchesScope(Some("bot-a"), "bot-sess-bot-a", Some("bot-b"), Some("bot-sess-bot-b"), bots))
    assert(
      !BotTaskIsolation.matchesScope(
        Some("bot-a"),
        "bot-sess-bot-a",
        Some("bot-default"),
        Some("main-legacy-sess"),
        bots
      )
    )

    // Legacy task with no botId and legacy session defaults to bot-default, never leaks to bot-a/bot-b
    assert(BotTaskIsolation.matchesScope(None, "legacy-root", Some("bot-default"), Some("main-legacy-sess"), bots))
    assert(!BotTaskIsolation.matchesScope(None, "legacy-root", Some("bot-a"), Some("bot-sess-bot-a"), bots))
    assert(!BotTaskIsolation.matchesScope(None, "legacy-root", Some("bot-b"), Some("bot-sess-bot-b"), bots))

    // Task created on bot-b's session without explicit botId is still scoped to bot-b only
    assert(BotTaskIsolation.matchesScope(None, "bot-sess-bot-b", None, Some("bot-sess-bot-b"), bots))
    assert(!BotTaskIsolation.matchesScope(None, "bot-sess-bot-b", Some("bot-default"), Some("main-legacy-sess"), bots))
  }

  test("sessionOwnerBotId attributes every session to exactly one bot (meta > roster > prefix > default)") {
    // Explicit SessionMeta.botId wins (temp sessions bound to a bot included)
    assertEquals(BotTaskIsolation.sessionOwnerBotId("temp-x", Some(" bot-b "), bots), "bot-b")
    // Roster session id match
    assertEquals(BotTaskIsolation.sessionOwnerBotId("bot-sess-bot-a", None, bots), "bot-a")
    assertEquals(BotTaskIsolation.sessionOwnerBotId("main-legacy-sess", None, bots), "bot-default")
    // Prefix fallback for a bot missing from the roster
    assertEquals(BotTaskIsolation.sessionOwnerBotId("bot-sess-ghost", None, bots), "ghost")
    assertEquals(BotTaskIsolation.sessionOwnerBotId("bot:bot-z", None, bots), "bot-z")
    // Root / legacy / unknown sessions belong to the platform default bot
    assertEquals(BotTaskIsolation.sessionOwnerBotId("some-root", None, bots), "bot-default")
    assertEquals(BotTaskIsolation.sessionOwnerBotId("", None, bots), "bot-default")
  }

  test("taskOwnerBotId + isOwnedBy isolate tasks strictly by ownership") {
    val taskA = EventTask.create(
      title = "A",
      content = "A",
      targetSessionId = "unused",
      kind = EventTaskKind.Scheduled,
      triggerSpec = EventTriggerSpec.Scheduled(1700000000000L, None),
      botId = Some("bot-a")
    )
    val legacyOnBotB = taskA.copy(id = "legacy-b", botId = None, targetSessionId = "bot-sess-bot-b")
    val legacyRoot = taskA.copy(id = "legacy-root", botId = None, targetSessionId = "legacy-root")
    assertEquals(BotTaskIsolation.taskOwnerBotId(taskA, bots), "bot-a")
    assertEquals(BotTaskIsolation.taskOwnerBotId(legacyOnBotB, bots), "bot-b")
    assertEquals(BotTaskIsolation.taskOwnerBotId(legacyRoot, bots), "bot-default")
    assert(BotTaskIsolation.isOwnedBy(taskA, "bot-a", bots))
    assert(!BotTaskIsolation.isOwnedBy(taskA, "bot-b", bots))
    assert(!BotTaskIsolation.isOwnedBy(taskA, "bot-default", bots))
    assert(BotTaskIsolation.isOwnedBy(legacyRoot, "bot-default", bots))
    assert(!BotTaskIsolation.isOwnedBy(legacyRoot, "bot-a", bots))
  }

  test("taskLedgerOwnerBotId: explicit owner > unique project match > bot-default") {
    val pscube = botA.copy(projectIds = List("PsCube"))
    val tokenworks = botB.copy(id = "bot-token", sessionId = "bot-sess-bot-token", projectIds = List("Tokenworks"))
    val roster = List(defaultBot, pscube, tokenworks)
    assertEquals(
      BotTaskIsolation.taskLedgerOwnerBotId(Some("bot-a"), Some("Tokenworks"), roster),
      "bot-a"
    )
    assertEquals(
      BotTaskIsolation.taskLedgerOwnerBotId(None, Some("PsCube"), roster),
      "bot-a"
    )
    assertEquals(
      BotTaskIsolation.taskLedgerOwnerBotId(None, Some("UnknownProject"), roster),
      "bot-default"
    )
    assertEquals(
      BotTaskIsolation.taskLedgerOwnerBotId(
        None,
        Some("Shared"),
        List(pscube.copy(projectIds = List("Shared")), tokenworks.copy(projectIds = List("Shared")))
      ),
      "bot-default"
    )
    assertEquals(BotTaskIsolation.taskLedgerOwnerBotId(None, None, roster), "bot-default")
    assertEquals(BotTaskIsolation.botSessionId("bot-a", roster), Some("bot-sess-bot-a"))
    assertEquals(BotTaskIsolation.botSessionId("bot-b", roster), None)
    assertEquals(BotTaskIsolation.botSessionId("ghost", roster), None)
  }

  test("EventTask codecs remain backward-compatible without botId") {
    val et = EventTask.create(
      title = "Check CI",
      content = "Check CI",
      targetSessionId = "bot-sess-bot-a",
      kind = EventTaskKind.Scheduled,
      triggerSpec = EventTriggerSpec.Scheduled(1700000000000L, None),
      botId = Some("bot-a")
    )
    val etJson = io.circe.syntax.EncoderOps(et).asJson
    val etNoBot = etJson.mapObject(_.remove("botId"))
    val decodedEt = etNoBot.as[EventTask].toTry.get
    assertEquals(decodedEt.botId, None)
    assertEquals(etJson.as[EventTask].toTry.get.botId, Some("bot-a"))
  }
