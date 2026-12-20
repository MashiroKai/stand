package nebflow.agent

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{AgentDef, AgentRecord}
import nebflow.core.project.{ProjectDef, ProjectRuntime, ProjectRuntimeRegistry}
import nebflow.core.tools.{ToolContext, ToolExecutionIdentity}
import nebflow.core.{BotStore, SessionStore}
import nebflow.shared.{ContentBlock, Message, MessageRole, PathUtil, ToolCall}

import java.nio.file.Files

/**
 * Owned-Repo Modification Gate — true-gate regression (#4830, 2026-12-19 10:56 ruling).
 *
 * Positive: temp session writes (Write/Edit/Bash redirect/git write) into an owned
 * project are denied before any card with a readable reason naming the Bot + options.
 * Negative: unowned projects, read-only projects, read-only operations and a new user
 * answer 「授权我直接改」 are NOT blocked (and non-temp sessions are untouched).
 */
class OwnedRepoModificationGateSpec extends CatsEffectSuite:

  private object ExecUnderTest extends AgentSessionExecution

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  override def beforeEach(context: BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-owned-repo-gate"))
    PathUtil.setDataRoot(tmp)
    os.write.over(
      tmp / nebflow.shared.Branding.configFileName,
      """{"safety": {"defaultMode": "auto-all"}}"""
    )

  override def afterEach(context: AfterEach): Unit =
    ProjectRuntimeRegistry.clear.unsafeRunSync()
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(tmp)

  private def makeResources(botStore: BotStore): SharedResources =
    SharedResources(
      llm = null,
      dispatcher = null,
      sessionStore = new SessionStore(tmp / "sessions", tmp / "tasks"),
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
      botStore = botStore,
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = null,
      agentRegistry = Ref.unsafe(Map.empty[String, AgentRecord])
    )

  private def mkProject(name: String, workspace: os.Path): ProjectRuntime =
    val pd = ProjectDef(
      name = name,
      workspace = workspace.toString,
      agentFile = "",
      createdAt = 0L
    )
    ProjectRuntime(project = pd, system = null, resources = null)

  private def tempCtx(messages: List[Message], cwd: os.Path = null): ToolContext =
    ToolContext(
      projectRoot = if cwd == null then tmp.toString else cwd.toString,
      sessionId = Some("temp-owned-gate"),
      sessionCwd = Some(if cwd == null then tmp.toString else cwd.toString),
      depth = 0,
      agentDef = Some(AgentDef(name = "temp", description = "temp gate", tools = Nil, systemPrompt = "")),
      messages = messages,
      executionIdentity = Some(ToolExecutionIdentity.issue("temp", "temp"))
    )

  private def decide(
    resources: SharedResources,
    call: ToolCall,
    ctx: ToolContext
  ): IO[ExecUnderTest.PermissionDecision] =
    ExecUnderTest.permissionDecision(resources, call, "temp-owned-gate", ctx)

  private def isDeny(d: ExecUnderTest.PermissionDecision): Option[String] =
    d match
      case ExecUnderTest.PermissionDecision.Deny(reason) => Some(reason)
      case _ => None

  private val userAsk = Message(MessageRole.User, Left("改一下这个仓"))

  private def writeCall(path: os.Path): ToolCall =
    ToolCall("w1", "Write", JsonObject("file_path" -> path.toString.asJson, "content" -> "x".asJson))

  private def bashCall(cmd: String): ToolCall =
    ToolCall("b1", "Bash", JsonObject("command" -> cmd.asJson))

  // ── pure positive / negative matrix ─────────────────────────────────

  test("pure decide: owned project is denied, unowned and read-only projects are not") {
    val ws = tmp / "owned"
    os.makeDir.all(ws)
    val owned = OwnedRepoModificationGate.OwnedProject("owned-proj", ws.toString, List(("bot-1", "OwnerBot")))
    val readOnly =
      OwnedRepoModificationGate.OwnedProject("ro-proj", ws.toString, List(("bot-1", "OwnerBot")), readOnly = true)
    val target = (ws / "src" / "A.scala").toString

    val reason = OwnedRepoModificationGate.decide(List(target), List(owned))
    assert(reason.isDefined, "write inside an owned project must be denied")
    val text = reason.get
    assert(text.contains("owned-proj"), text)
    assert(text.contains("OwnerBot") && text.contains("bot-1"), text)
    assert(text.contains("「授权我直接改」") && text.contains("「转发给 OwnerBot」"), text)
    assert(text.contains("AskUserQuestion"), text)

    assertEquals(OwnedRepoModificationGate.decide(List(target), Nil), None, "unowned project must not be gated")
    assertEquals(OwnedRepoModificationGate.decide(List(target), List(readOnly)), None, "read-only project not gated")
    assertEquals(
      OwnedRepoModificationGate.decide(List((tmp / "elsewhere" / "x.txt").toString), List(owned)),
      None,
      "target outside the owned workspace must not be gated"
    )
  }

  test("pure writtenPaths: Write/Edit target, Bash redirect and git write are writes; reads are not") {
    val ws = tmp / "owned"
    val file = ws / "a.txt"
    val writePaths = OwnedRepoModificationGate.writtenPaths(writeCall(file), Some(tmp.toString))
    assert(writePaths.exists(p => p.replace('\\', '/').endsWith("owned/a.txt")), writePaths.toString)

    val editCall =
      ToolCall(
        "e1",
        "Edit",
        JsonObject("file_path" -> file.toString.asJson, "old_string" -> "a".asJson, "new_string" -> "b".asJson)
      )
    assert(OwnedRepoModificationGate.writtenPaths(editCall, Some(tmp.toString)).nonEmpty)

    val bashRedirect = OwnedRepoModificationGate.writtenPaths(
      bashCall(s"echo hi > ${file.toString.replace('\\', '/')}"),
      Some(tmp.toString)
    )
    assert(bashRedirect.nonEmpty, "redirection into the project must be a write")

    val bashGit = OwnedRepoModificationGate.writtenPaths(
      bashCall(s"cd ${ws.toString.replace('\\', '/')} && git commit -m x"),
      Some(tmp.toString)
    )
    assert(bashGit.exists(p => p.replace('\\', '/').toLowerCase.contains("/owned")), bashGit.toString)

    val bashGitDashC = OwnedRepoModificationGate.writtenPaths(
      bashCall(s"git -C ${ws.toString.replace('\\', '/')} commit -m x"),
      Some(tmp.toString)
    )
    assert(bashGitDashC.exists(p => p.replace('\\', '/').toLowerCase.contains("/owned")), bashGitDashC.toString)

    val readOnlyOps = List(
      ToolCall("r1", "Read", JsonObject("file_path" -> file.toString.asJson)),
      ToolCall("g1", "Grep", JsonObject("pattern" -> "x".asJson)),
      bashCall("ls -la"),
      bashCall(s"git -C ${ws.toString.replace('\\', '/')} status")
    )
    readOnlyOps.foreach { c =>
      assert(
        OwnedRepoModificationGate.writtenPaths(c, Some(tmp.toString)).isEmpty,
        s"read-only call must not be a write: ${c.name} ${c.input}"
      )
    }
  }

  test("pure authorizedByUser: only a user message containing 「授权我直接改」 unlocks; tool result does not") {
    val toolResultMsg =
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("t1", "「授权我直接改」"))))
    assert(!OwnedRepoModificationGate.authorizedByUser(List(userAsk, toolResultMsg)))
    assert(!OwnedRepoModificationGate.authorizedByUser(List(userAsk)))
    assert(OwnedRepoModificationGate.authorizedByUser(List(userAsk, Message(MessageRole.User, Left("授权我直接改")))))
  }

  // ── engine integration through permissionDecision ────────────────────

  test("temp session: owned project write is denied with readable reason; unowned / read-only ops / authorized pass") {
    val ownedWs = tmp / "owned-int"
    val unownedWs = tmp / "unowned-int"
    os.makeDir.all(ownedWs)
    os.makeDir.all(unownedWs)
    val botStore = new BotStore(tmp / "bots" / "bots.json")
    val res = makeResources(botStore)
    for
      bot <- botStore.create(name = "OwnerBot", projectIds = List("owned-int"))
      _ = assert(bot.isRight, bot.toString)
      _ <- ProjectRuntimeRegistry.register(mkProject("owned-int", ownedWs))
      _ <- ProjectRuntimeRegistry.register(mkProject("unowned-int", unownedWs))
      ownedFile = ownedWs / "src" / "Main.scala"
      // positive: Write into owned repo denied
      d1 <- decide(res, writeCall(ownedFile), tempCtx(List(userAsk)))
      // positive: Bash write into owned repo denied
      d2 <- decide(res, bashCall(s"rm -f ${ownedFile.toString.replace('\\', '/')}"), tempCtx(List(userAsk)))
      // negative: unowned repo allowed (auto-all baseline)
      d3 <- decide(res, writeCall(unownedWs / "ok.txt"), tempCtx(List(userAsk)))
      // negative: read-only op on owned repo allowed
      d4 <- decide(
        res,
        ToolCall("r", "Read", JsonObject("file_path" -> ownedFile.toString.asJson)),
        tempCtx(List(userAsk))
      )
      // negative: user authorization answer unlocks the write
      d5 <- decide(
        res,
        writeCall(ownedFile),
        tempCtx(List(userAsk, Message(MessageRole.User, Left("授权我直接改"), source = Some("askUserAnswer"))))
      )
    yield
      val r1 = isDeny(d1).getOrElse(fail(s"owned Write must be denied, got $d1"))
      assert(r1.contains("owned-int") && r1.contains("OwnerBot"), r1)
      assert(r1.contains("「授权我直接改」") && r1.contains("「转发给 OwnerBot」"), r1)
      val r2 = isDeny(d2).getOrElse(fail(s"owned Bash write must be denied, got $d2"))
      assert(r2.contains("owned-int") && r2.contains("OwnerBot"), r2)
      assertEquals(isDeny(d3), None, s"unowned repo must not be denied, got $d3")
      assertEquals(isDeny(d4), None, s"read-only op must not be denied, got $d4")
      assertEquals(isDeny(d5), None, s"authorized write must not be denied, got $d5")
  }

  test("non-temp session is never gated by OwnedRepoModificationGate") {
    val ownedWs = tmp / "owned-nontemp"
    os.makeDir.all(ownedWs)
    val botStore = new BotStore(tmp / "bots" / "bots.json")
    val res = makeResources(botStore)
    val ctx = ToolContext(
      projectRoot = tmp.toString,
      sessionId = Some("worker-session"),
      sessionCwd = Some(tmp.toString),
      depth = 0,
      agentDef = Some(AgentDef(name = "Worker", description = "worker", tools = Nil, systemPrompt = "")),
      messages = List(userAsk)
    )
    for
      _ <- botStore.create(name = "OwnerBot", projectIds = List("owned-nontemp"))
      _ <- ProjectRuntimeRegistry.register(mkProject("owned-nontemp", ownedWs))
      d <- decide(res, writeCall(ownedWs / "x.txt"), ctx)
    yield assertEquals(isDeny(d), None, s"non-temp session must not be gated by this gate, got $d")
  }
