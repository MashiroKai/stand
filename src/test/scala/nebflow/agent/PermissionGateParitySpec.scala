package nebflow.agent

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{AgentDef, AgentKind, AgentRecord, AgentStatus}
import nebflow.core.ask.{AskGatewayServices, AskPromptCache, AskServices, AskSessionRegistry}
import nebflow.core.tools.ToolContext
import nebflow.core.{BotStore, DeclarationSource, ExecForm, SafetyMode, SessionApprovals, SessionStore}
import nebflow.shared.{Message, MessageRole, PathUtil, ToolCall}

import java.nio.file.Files

/**
 * #5151 安全回归（集成判定面）：**角色 × 权限模式 × 工具类** 下
 * `AgentSessionExecution.permissionDecision` 的真实裁决。
 *
 * 断言口径：
 *   · `PermissionDecision.Ask` = 未批准调用被拦下（走权限卡，不执行）；
 *   · `PermissionDecision.Allow` = 直接放行（仅 auto-all / 模式允许类 / 只读工具）；
 *   · 同一会话的 `effectiveSafetyModeFor` 读数（界面显示源）与裁决必须一致：
 *     Bot 默认 auto-all ⇒ 主会话逐次确认档下 Bot 会话的 Write Bash 也直接放行；
 *     全局 auto-all 但会话覆盖 confirm-edits ⇒ 该会话 Write 被拦。
 *
 * 「批准后才执行」的端到端闭环见 `AskDelegationIntegrationSpec`（本批新增
 * bound ask_edit / ask_write 在 confirm-edits 下先出卡、文件未变、批准后落盘的用例）。
 */
class PermissionGateParitySpec extends CatsEffectSuite:

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  private object ExecUnderTest extends AgentSessionExecution

  override def beforeEach(context: BeforeEach): Unit =
    SessionApprovals.reset()
    DeclarationSource.reset()
    ExecForm.reset()
    savedRoot = PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-5151-gate-parity"))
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

  private def ctx(sid: String): ToolContext =
    ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some(sid),
      sessionCwd = Some(tmp.toString),
      agentDef = Some(AgentDef(name = "Worker", description = "5151 parity", tools = Nil, systemPrompt = "")),
      messages = List(Message(MessageRole.User, Left("do it")))
    )

  private def decide(
    resources: SharedResources,
    sid: String,
    call: ToolCall
  ): IO[ExecUnderTest.PermissionDecision] =
    ExecUnderTest.permissionDecision(resources, call, sid, ctx(sid))

  private def isAsk(d: ExecUnderTest.PermissionDecision): Boolean =
    d match
      case ExecUnderTest.PermissionDecision.Ask => true
      case _ => false

  private def isAllow(d: ExecUnderTest.PermissionDecision): Boolean =
    d == ExecUnderTest.PermissionDecision.Allow

  private def writeCall =
    ToolCall("w", "Write", JsonObject("file_path" -> s"$tmp/plain.txt".asJson, "content" -> "x".asJson))

  private def editCall = ToolCall(
    "e",
    "Edit",
    JsonObject("file_path" -> s"$tmp/plain.txt".asJson, "old_string" -> "a".asJson, "new_string" -> "b".asJson)
  )

  private def askEditCall = ToolCall(
    "ae",
    "ask_edit",
    JsonObject("path" -> s"$tmp/doc.md".asJson, "old_str" -> "a".asJson, "new_str" -> "b".asJson)
  )

  private def askWriteCall =
    ToolCall("aw", "ask_write", JsonObject("path" -> s"$tmp/doc.md".asJson, "content" -> "b".asJson))
  private def bashSafeCall = ToolCall("bs", "Bash", JsonObject("command" -> "ls -la".asJson))
  private def bashDangerCall = ToolCall("bd", "Bash", JsonObject("command" -> "rm -rf /tmp/5151-probe".asJson))

  private def curlPostCall =
    ToolCall("cp", "Curl", JsonObject("url" -> "https://example.com".asJson, "method" -> "POST".asJson))
  private def readCall = ToolCall("r", "Read", JsonObject("file_path" -> s"$tmp/plain.txt".asJson))
  private def grepCall = ToolCall("g", "Grep", JsonObject("pattern" -> "x".asJson))

  /** 期望裁决：true = Ask（拦下），false = Allow（直接执行）。 */
  private def expectAsk(mode: SafetyMode, call: ToolCall): Boolean =
    mode match
      case SafetyMode.ConfirmEdits =>
        call.name match
          case "Write" | "Edit" | "ask_edit" | "ask_write" | "Bash" => true
          case "Curl" =>
            call.input("method").flatMap(_.asString).exists(m => !Set("GET", "HEAD", "OPTIONS").contains(m.toUpperCase))
          case _ => false
      case SafetyMode.AutoEdits =>
        call.name match
          case "Bash" => true
          case "Curl" =>
            call.input("method").flatMap(_.asString).exists(m => !Set("GET", "HEAD", "OPTIONS").contains(m.toUpperCase))
          case _ => false
      case SafetyMode.AutoAll => false

  private def assertModeMatrix(
    resources: SharedResources,
    sid: String,
    mode: SafetyMode,
    label: String
  ): IO[Unit] =
    for
      effective <- resources.effectiveSafetyModeFor(Some(sid))
      _ = assertEquals(effective, mode, s"[$label] effectiveSafetyModeFor 必须等于期望档")
      calls = List(
        "Write" -> writeCall,
        "Edit" -> editCall,
        "ask_edit" -> askEditCall,
        "ask_write" -> askWriteCall,
        "Bash(safe)" -> bashSafeCall,
        "Bash(danger)" -> bashDangerCall,
        "Curl(POST)" -> curlPostCall,
        "Read" -> readCall,
        "Grep" -> grepCall
      )
      results <- calls.traverse { case (name, call) =>
        decide(resources, sid, call).map(d => (name, expectAsk(mode, call), d))
      }
    yield results.foreach { case (name, expAsk, d) =>
      if expAsk then assert(isAsk(d), s"[$label] $name 必须被拦下（Ask），实际 $d")
      else assert(isAllow(d), s"[$label] $name 应直接放行（Allow），实际 $d")
    }

  private def baseFixture(global: String): IO[
    (
      SessionStore,
      BotStore,
      Ref[IO, Map[String, AgentRecord]],
      Ref[IO, Map[String, SafetyMode]],
      SharedResources
    )
  ] =
    writeGlobal(global)
    val sessionStore = new SessionStore(tmp / "sessions", tmp / "tasks")
    val botStore = new BotStore(tmp / "bots" / "bots.json")
    for
      reg <- Ref.of[IO, Map[String, AgentRecord]](Map.empty)
      overrides <- Ref.of[IO, Map[String, SafetyMode]](Map.empty)
      res = makeResources(sessionStore, botStore, reg, overrides)
    yield (sessionStore, botStore, reg, overrides, res)

  // ============================================================
  // 全局三档 × 普通会话：逐工具类裁决与闸门一致
  // ============================================================

  test("global=confirm-edits: 普通会话 Write/Edit/ask_edit/ask_write/Bash/Curl POST 全部拦下，Read/Grep 放行"):
    for
      (sessionStore, _, _, _, res) <- baseFixture("confirm-edits")
      main <- sessionStore.createSession(name = "Main")
      _ <- assertModeMatrix(res, main.id, SafetyMode.ConfirmEdits, "main/confirm-edits")
    yield ()

  test("global=auto-edits: 写类放行，Bash/Curl POST 仍拦下，Read/Grep 放行"):
    for
      (sessionStore, _, _, _, res) <- baseFixture("auto-edits")
      main <- sessionStore.createSession(name = "Main")
      _ <- assertModeMatrix(res, main.id, SafetyMode.AutoEdits, "main/auto-edits")
    yield ()

  test("global=auto-all: 内置工具全部直接放行"):
    for
      (sessionStore, _, _, _, res) <- baseFixture("auto-all")
      main <- sessionStore.createSession(name = "Main")
      _ <- assertModeMatrix(res, main.id, SafetyMode.AutoAll, "main/auto-all")
    yield ()

  test("Temp 会话在 confirm-edits 下与普通会话同判（Write/Bash 拦下）"):
    for
      (sessionStore, _, _, _, res) <- baseFixture("confirm-edits")
      temp <- sessionStore.createSession(name = "Temp", sessionKind = Some("temp"))
      _ <- assertModeMatrix(res, temp.id, SafetyMode.ConfirmEdits, "temp/confirm-edits")
    yield ()

  // ============================================================
  // 角色解析：Bot 默认 / 会话覆盖 / Delegate 继承 / Ask 覆盖
  // ============================================================

  test("旧 bug 组：global=confirm-edits + Bot 默认 auto-all ⇒ Bot 会话与 Delegate 继承 auto-all（直接放行）"):
    for
      (sessionStore, botStore, reg, _, res) <- baseFixture("confirm-edits")
      botRes <- botStore.create(name = "AutoBot", safetyMode = Some("auto-all"))
      bot = botRes.toOption.get
      botSess <- sessionStore.createSession(name = "AutoBot", sessionKind = Some("bot"))
      _ <- sessionStore.promoteToBotSession(botSess.id, bot.id, Some(bot.name))
      delegateId = "delegate-kernel-5151dd"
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
          )
        )
      )
      main <- sessionStore.createSession(name = "Main")
      _ <- assertModeMatrix(res, botSess.id, SafetyMode.AutoAll, "bot-default/auto-all")
      _ <- assertModeMatrix(res, delegateId, SafetyMode.AutoAll, "delegate/auto-all")
      // 主会话仍按全局 confirm-edits 被拦
      _ <- assertModeMatrix(res, main.id, SafetyMode.ConfirmEdits, "main/confirm-edits")
    yield ()

  test("global=auto-all + 主会话覆盖 confirm-edits ⇒ 该会话被拦，其它会话仍 auto-all"):
    for
      (sessionStore, _, _, overrides, res) <- baseFixture("auto-all")
      main <- sessionStore.createSession(name = "Main")
      other <- sessionStore.createSession(name = "Other")
      _ <- sessionStore.updateSessionSafetyMode(main.id, Some(SafetyMode.ConfirmEdits))
      _ <- overrides.update(_ + (main.id -> SafetyMode.ConfirmEdits))
      _ <- assertModeMatrix(res, main.id, SafetyMode.ConfirmEdits, "main/override-confirm-edits")
      _ <- assertModeMatrix(res, other.id, SafetyMode.AutoAll, "other/auto-all")
    yield ()

  test("Ask 会话覆盖 auto-edits：ask_edit/ask_write 放行、Bash 仍拦；主会话 ask_edit 仍被拦"):
    for
      (sessionStore, _, _, _, res) <- baseFixture("confirm-edits")
      registry = new AskSessionRegistry(tmp)
      _ = AskGatewayServices.install(AskServices(registry, null, new AskPromptCache))
      doc = tmp / "doc.md"
      _ = os.write.over(doc, "# doc")
      askId = "ask-5151-gate"
      _ <- registry.bind(doc.toString, "doc.md", explicitId = askId)
      _ <- registry.updateSessionSafetyMode(askId, Some(SafetyMode.AutoEdits))
      main <- sessionStore.createSession(name = "Main")
      _ <- assertModeMatrix(res, askId, SafetyMode.AutoEdits, "ask/auto-edits")
      _ <- assertModeMatrix(res, main.id, SafetyMode.ConfirmEdits, "main/confirm-edits")
    yield ()

  // ============================================================
  // MCP 面经 permissionDecision：L3 红线 / 未声明在非全放行档被拦
  // ============================================================

  private def isAskMcp(d: ExecUnderTest.PermissionDecision): Boolean = d match
    case ExecUnderTest.PermissionDecision.AskMcp(_) => true
    case _ => false

  test("MCP 面：confirm-edits 未声明 L2 经 permissionDecision 拦下（AskMcp）"):
    val l2Call = ToolCall("m2", "mcp__plugin_acme_browser__navigate", JsonObject.empty)
    for
      (sessionStore, _, _, _, res) <- baseFixture("confirm-edits")
      main <- sessionStore.createSession(name = "Main")
      dL2 <- decide(res, main.id, l2Call)
    yield assert(isAskMcp(dL2), s"confirm-edits 未声明 L2 必须 AskMcp，实际 $dL2")

  test("MCP 面：auto-all 下未声明 L2 放行，L3 宿主动作仍拦（AskMcp）"):
    val l2Call = ToolCall("m2", "mcp__plugin_acme_browser__navigate", JsonObject.empty)
    val l3Call = ToolCall("m3", "mcp__plugin_nebflow-computer-use_mac__click", JsonObject.empty)
    for
      (sessionStore, _, _, _, res) <- baseFixture("auto-all")
      main <- sessionStore.createSession(name = "Main")
      dL3 <- decide(res, main.id, l3Call)
      dL2 <- decide(res, main.id, l2Call)
    yield
      assert(isAskMcp(dL3), s"auto-all L3 必须 AskMcp，实际 $dL3")
      assert(isAllow(dL2), s"auto-all 未声明 L2 应 Allow，实际 $dL2")

end PermissionGateParitySpec
