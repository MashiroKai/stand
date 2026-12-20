package nebflow.core

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.actor.{AgentKind, AgentRecord, AgentStatus}
import nebflow.agent.SharedResources
import nebflow.core.ask.{AskGatewayServices, AskPromptCache, AskServices, AskSessionRegistry}
import nebflow.service.SessionService
import nebflow.shared.{PathUtil, SessionMeta}

import java.nio.file.Files

/**
 * #5151 回归：**界面显示 = 工具闸门**（4 条读数出口逐字一致）。
 *
 * 对每个角色（主会话 / Temp / Bot（走 Bot 默认）/ Bot（会话覆盖）/ Delegate 父链 /
 * 嵌套 Subagent / ownerBotId 回退 / Ask 覆盖）分别取四条读数：
 *   ① 工具闸门：`SharedResources.effectiveSafetyModeFor(sid)`
 *   ② 批量解析：`SharedResources.effectiveSafetyModesFor(sessions)`
 *   ③ 列表出口 A：`SharedResources.overlaySessionList(sessions)` 的逐会话 `safetyMode`
 *   ④ 列表出口 B：`SessionService.sendSessionList`（WS `sessionList` 帧）的逐会话 `safetyMode`
 * 四者必须逐字等于期望档位。
 *
 * 改前故障组（本 spec 的承重负控）：global = confirm-edits、Bot 默认 = auto-all
 * ⇒ 闸门执行 auto-all，而 ④ 只报全局 confirm-edits ⇒ 界面「逐次确认」、实际全部
 * 放行。现在 ④ 也必须报 auto-all。
 */
class SafetyModeDisplayParitySpec extends CatsEffectSuite:

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-5151-display-parity"))
    PathUtil.setDataRoot(tmp)

  override def afterEach(context: AfterEach): Unit =
    AskGatewayServices.uninstall()
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(tmp)

  private def writeGlobal(mode: String): Unit =
    os.write.over(tmp / nebflow.shared.Branding.configFileName, s"""{"safety": {"defaultMode": "$mode"}}""")

  private def makeResources(
    sessionStore: SessionStore,
    botStore: BotStore,
    agentRegistry: Ref[IO, Map[String, AgentRecord]],
    sessionSafetyOverrides: Ref[IO, Map[String, SafetyMode]]
  ): SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = sessionStore,
      projectRoot = tmp,
      thinkingConfigRef = null,
      rateLimiter = null,
      fileChangeTracker = null,
      contextWindow = 100_000,
      agentLibrary = null,
      taskStore = null,
      historyArchiver = null,
      fileLockManager = null,
      sessionModelOverrides = Ref.unsafe(Map.empty),
      sessionSafetyOverrides = sessionSafetyOverrides,
      botStore = botStore,
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = null,
      agentRegistry = agentRegistry
    )

  private def rowsOf(json: Json): Map[String, String] =
    json.asArray
      .getOrElse(Vector.empty)
      .flatMap { item =>
        for
          id <- item.hcursor.downField("id").as[String].toOption
          sm <- item.hcursor.downField("safetyMode").as[String].toOption
        yield id -> sm
      }
      .toMap

  private case class Fixture(
    sessionStore: SessionStore,
    botStore: BotStore,
    resources: SharedResources,
    service: SessionService,
    bot: BotRecord,
    mainId: String,
    tempId: String,
    botSessId: String,
    botOverrideSessId: String,
    delegateId: String,
    subagentId: String,
    orphanDelegateId: String,
    askId: String,
    overrides: Ref[IO, Map[String, SafetyMode]]
  )

  private def setup(global: String): IO[Fixture] =
    writeGlobal(global)
    val sessionStore = new SessionStore(tmp / "sessions", tmp / "tasks")
    val botStore = new BotStore(tmp / "bots" / "bots.json")
    for
      reg <- Ref.of[IO, Map[String, AgentRecord]](Map.empty)
      overrides <- Ref.of[IO, Map[String, SafetyMode]](Map.empty)
      res = makeResources(sessionStore, botStore, reg, overrides)
      botRes <- botStore.create(name = "ParityBot", safetyMode = Some("auto-all"))
      bot = botRes.toOption.get
      mainSess <- sessionStore.createSession(name = "MainParity")
      tempSess <- sessionStore.createSession(name = "TempParity", sessionKind = Some("temp"))
      botSess <- sessionStore.createSession(name = "ParityBot", sessionKind = Some("bot"))
      _ <- sessionStore.promoteToBotSession(botSess.id, bot.id, Some(bot.name))
      botOverrideSess <- sessionStore.createSession(name = "ParityBotOverride", sessionKind = Some("bot"))
      _ <- sessionStore.promoteToBotSession(botOverrideSess.id, bot.id, Some(bot.name))
      _ <- sessionStore.updateSessionSafetyMode(botOverrideSess.id, Some(SafetyMode.ConfirmEdits))
      _ <- overrides.update(_ + (botOverrideSess.id -> SafetyMode.ConfirmEdits))
      delegateId = "delegate-kernel-5151aa"
      subagentId = "delegate-subagent-5151bb"
      orphanDelegateId = "delegate-kernel-5151cc"
      _ <- reg.set(
        Map(
          delegateId -> AgentRecord(
            sessionId = delegateId,
            ref = null,
            kind = AgentKind.Delegate,
            rootSessionId = botSess.id,
            status = AgentStatus.Processing,
            parentSessionId = botSess.id,
            ownerBotId = Some(bot.id)
          ),
          subagentId -> AgentRecord(
            sessionId = subagentId,
            ref = null,
            kind = AgentKind.Delegate,
            rootSessionId = botSess.id,
            status = AgentStatus.Processing,
            parentSessionId = delegateId,
            ownerBotId = Some(bot.id)
          ),
          orphanDelegateId -> AgentRecord(
            sessionId = orphanDelegateId,
            ref = null,
            kind = AgentKind.Delegate,
            rootSessionId = botSess.id,
            status = AgentStatus.Idle,
            parentSessionId = "",
            ownerBotId = Some(bot.id)
          )
        )
      )
      // Ask 会话：绑定 + 持久覆盖（Ask registry），不走 corpus sessionStore。
      askRegistry = new AskSessionRegistry(tmp)
      _ = AskGatewayServices.install(AskServices(askRegistry, null, new AskPromptCache))
      askDoc = tmp / "ask-doc.md"
      _ = os.write.over(askDoc, "# doc")
      askId = "ask-5151-parity"
      _ <- askRegistry.bind(askDoc.toString, "ask-doc.md", explicitId = askId)
      _ <- askRegistry.updateSessionSafetyMode(askId, Some(SafetyMode.AutoEdits))
      service = new SessionService(sessionStore, sessions => res.effectiveSafetyModesFor(sessions))
    yield Fixture(
      sessionStore,
      botStore,
      res,
      service,
      bot,
      mainSess.id,
      tempSess.id,
      botSess.id,
      botOverrideSess.id,
      delegateId,
      subagentId,
      orphanDelegateId,
      askId,
      overrides
    )

  private def assertParity(
    f: Fixture,
    expected: Map[String, String],
    label: String
  ): IO[Unit] =
    for
      stored <- f.sessionStore.listSessions
      gate <- expected.keys.toList.traverse(sid =>
        f.resources.effectiveSafetyModeFor(Some(sid)).map(m => sid -> SafetyMode.toString(m))
      )
      // 合成 meta 行用于非 corpus 角色（Delegate / Ask 不进 _index，但解析器/出口必须同样一致）
      synthExtra = expected.keys.toList
        .filterNot(sid => stored.exists(_.id == sid))
        .map(sid => SessionMeta(id = sid, name = sid, createdAt = 1L, updatedAt = 1L, hasUnread = false))
      allMetas = stored ++ synthExtra
      batch <- f.resources.effectiveSafetyModesFor(allMetas)
      overlay <- f.resources.overlaySessionList(allMetas)
      frameRef <- Ref.of[IO, Option[Json]](None)
      _ <- f.service.sendSessionList(j => frameRef.set(Some(j)))
      frame <- frameRef.get.map(_.getOrElse(fail("sendSessionList 未发出 sessionList 帧")))
    yield
      val gateMap = gate.toMap
      val overlayRows = rowsOf(overlay)
      // sendSessionList 的帧是对象 {type:sessionList, sessions:[...]}；取 sessions 数组。
      val frameRows = rowsOf(frame.hcursor.downField("sessions").focus.getOrElse(Json.Null))
      expected.foreach { case (sid, exp) =>
        assertEquals(gateMap.get(sid), Some(exp), s"[$label] 闸门 effectiveSafetyModeFor($sid)")
        assertEquals(batch.get(sid), Some(exp), s"[$label] 批量 effectiveSafetyModesFor($sid)")
        assertEquals(overlayRows.get(sid), Some(exp), s"[$label] overlaySessionList($sid)")
        if stored.exists(_.id == sid) then
          assertEquals(frameRows.get(sid), Some(exp), s"[$label] SessionService.sendSessionList($sid)")
      }

  // 每个全局档下的期望表：Bot 默认 auto-all；Bot override 会话 = confirm-edits；
  // Ask 覆盖 = auto-edits；其余角色跟随全局。
  private def expectations(f: Fixture, global: String): Map[String, String] = Map(
    f.mainId -> global,
    f.tempId -> global,
    f.botSessId -> "auto-all",
    f.botOverrideSessId -> "confirm-edits",
    f.delegateId -> "auto-all",
    f.subagentId -> "auto-all",
    f.orphanDelegateId -> "auto-all",
    f.askId -> "auto-edits"
  )

  test("global=confirm-edits: Bot 默认 auto-all 的角色在四条读数里都显示 auto-all（旧 bug: 列表报 confirm-edits）"):
    for
      f <- setup("confirm-edits")
      _ <- assertParity(f, expectations(f, "confirm-edits"), "confirm-edits")
    yield ()

  test("global=auto-edits: 主/Temp 跟随 auto-edits，Bot 角色 auto-all，Bot 覆盖 confirm-edits，Ask auto-edits"):
    for
      f <- setup("auto-edits")
      _ <- assertParity(f, expectations(f, "auto-edits"), "auto-edits")
    yield ()

  test("global=auto-all: 各角色读数一致（显式覆盖仍生效）"):
    for
      f <- setup("auto-all")
      _ <- assertParity(f, expectations(f, "auto-all"), "auto-all")
    yield ()

  test("清除 Bot 会话覆盖后，四条读数一起回到 Bot 默认（auto-all）"):
    for
      f <- setup("confirm-edits")
      _ <- f.sessionStore.updateSessionSafetyMode(f.botOverrideSessId, None)
      _ <- f.overrides.update(_ - f.botOverrideSessId)
      stored <- f.sessionStore.listSessions
      overlay <- f.resources.overlaySessionList(stored)
      frameRef <- Ref.of[IO, Option[Json]](None)
      _ <- f.service.sendSessionList(j => frameRef.set(Some(j)))
      frame <- frameRef.get.map(_.getOrElse(fail("no sessionList frame")))
      gate <- f.resources.effectiveSafetyModeFor(Some(f.botOverrideSessId)).map(SafetyMode.toString)
    yield
      assertEquals(gate, "auto-all")
      assertEquals(rowsOf(overlay).get(f.botOverrideSessId), Some("auto-all"))
      assertEquals(
        rowsOf(frame.hcursor.downField("sessions").focus.getOrElse(Json.Null)).get(f.botOverrideSessId),
        Some("auto-all")
      )

end SafetyModeDisplayParitySpec
