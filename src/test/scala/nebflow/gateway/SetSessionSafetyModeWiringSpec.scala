package nebflow.gateway

import cats.effect.{IO, Ref}
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.SafetyMode
import nebflow.service.ConfigService
import nebflow.shared.NebflowLogger

/**
 * #5151 回归：`setSessionSafetyMode` 写入/清除都走统一写路径（`applyPermissionUpgradeImpl`
 * → 落盘 + 内存 ref + wsHub 广播），并回推会话列表。改前只回请求连接 wsSend
 * （多窗口/多端显示不同步），且清除分支是第二份实现。
 */
class SetSessionSafetyModeWiringSpec extends CatsEffectSuite:

  private val logger = NebflowLogger.forName("set-session-safety-mode.spec")

  private def runHandler(
    text: String
  ): IO[(List[(String, Option[SafetyMode])], List[Json], Int)] =
    for
      calls <- Ref.of[IO, List[(String, Option[SafetyMode])]](Nil)
      frames <- Ref.of[IO, List[Json]](Nil)
      lists <- Ref.of[IO, Int](0)
      ctx = WsDispatchCtx(
        logger = logger,
        sessionService = null,
        agentService = null,
        configService = ConfigService,
        configRef = null,
        sessionStore = null,
        sharedResources = null,
        mcpManager = null,
        sttServiceRef = null,
        textSearch = null,
        sessionTextBuffers = null,
        sessionThinkingBuffers = null,
        sessionTurnStarts = null,
        replayPendingAsksImpl = (_, _) => IO.unit,
        listAllPendingAsksImpl = null,
        applyPermissionUpgradeImpl = (sid, modeOpt) => calls.update(_ :+ (sid -> modeOpt)),
        persistGlobalSafetyModeImpl = null,
        removeRootAgentImpl = null,
        stopChildDelegateActorsImpl = null,
        forwardInteractionAnswerImpl = null,
        isRootScopeSessionImpl = null,
        compactThresholdInfoImpl = null,
        ensureAgentImpl = null,
        maybeSessionKickImpl = null,
        broadcastServerConfigImpl = null,
        persistThinkingConfigImpl = null,
        persistWorkScheduleImpl = null,
        persistMcpServerEnabledImpl = null,
        broadcastMcpServersUpdateImpl = null,
        sendAgentSessionListImpl = (_, _) => lists.update(_ + 1),
        sendAgentSessionListByNameImpl = null,
        sendMemoryStatusImpl = null,
        sendToolsListImpl = null,
        expandTildeImpl = null,
        wsBrowseEventImpl = null,
        browseResultFrameImpl = null,
        browseErrorFrameImpl = null,
        browseEntryCapImpl = 0,
        resolveExplorerBaseRootImpl = null,
        admitWorkOrRefuseImpl = null,
        handleUserTextImpl = null,
        deviceProvenanceImpl = null,
        skipCurrentFreezeWindowImpl = null,
        executeAskImpl = null,
        executeSkillImpl = null,
        resolveRootSessionIdImpl = null,
        projectCreateBroadcastImpl = null
      )
      watch = new ExplorerWatchSession(_ => IO.unit, logger, live = false)
      handler = WsDispatch.handlers("setSessionSafetyMode")
      _ <- handler(ctx, text, f => frames.update(_ :+ f), watch)
      c <- calls.get
      f <- frames.get
      l <- lists.get
    yield (c, f, l)

  test("set safetyMode: 走统一写路径 Some(mode) 并回推会话列表，不回 error"):
    val msg =
      Json.obj("type" -> "setSessionSafetyMode".asJson, "sessionId" -> "s1".asJson, "safetyMode" -> "auto-all".asJson)
    for (calls, frames, lists) <- runHandler(msg.noSpaces)
    yield
      assertEquals(calls, List("s1" -> Some(SafetyMode.AutoAll)))
      assertEquals(frames, Nil)
      assertEquals(lists, 1)

  test("clear safetyMode: 走统一写路径 None（清覆盖 + 广播）并回推会话列表"):
    val msg = Json.obj("type" -> "setSessionSafetyMode".asJson, "sessionId" -> "s1".asJson)
    for (calls, frames, lists) <- runHandler(msg.noSpaces)
    yield
      assertEquals(calls, List("s1" -> None))
      assertEquals(frames, Nil)
      assertEquals(lists, 1)

  test("unknown safetyMode: 拒绝（error 帧），不写覆盖、不推列表"):
    val msg =
      Json.obj("type" -> "setSessionSafetyMode".asJson, "sessionId" -> "s1".asJson, "safetyMode" -> "yolo".asJson)
    for (calls, frames, lists) <- runHandler(msg.noSpaces)
    yield
      assertEquals(calls, Nil)
      assertEquals(lists, 0)
      assertEquals(frames.headOption.flatMap(_.hcursor.downField("type").as[String].toOption), Some("error"))

  test("empty sessionId: 忽略（不写覆盖、不发帧）"):
    val msg =
      Json.obj("type" -> "setSessionSafetyMode".asJson, "sessionId" -> "".asJson, "safetyMode" -> "auto-all".asJson)
    for (calls, frames, lists) <- runHandler(msg.noSpaces)
    yield
      assertEquals(calls, Nil)
      assertEquals(frames, Nil)
      assertEquals(lists, 0)

end SetSessionSafetyModeWiringSpec
