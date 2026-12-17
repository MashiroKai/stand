package nebflow.core.tools

import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import cats.syntax.all.*
import fs2.Stream
import io.circe.{Json, JsonObject}
import munit.FunSuite
import nebflow.actor.{ActorSystem, AgentDef}
import nebflow.agent.*
import nebflow.core.compact.HistoryArchiver
import nebflow.core.entity.EntityLoader
import nebflow.core.task.FileTaskStore
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.{LlmHandle, LlmRequest, LlmResponse, PathUtil, StreamChunk, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * Mail → 暂不活跃根会话（裸 UUID）投递缺陷的回归（2026-12-14 生产事故 task-4802）。
 *
 * 生产实历：Nebula 向转交方根会话（temp 会话，`agentName=None`）发回报，
 * 目标不活跃 ⇒ 冷激活腿 `MailTool.activateAgent` 用 `agentName.getOrElse("")`
 * 调 `EntityLoader.loadAgent("")` ⇒ `agentsDir / ""` ⇒ os-lib
 * `PathError$InvalidSegment`（`[] is not a valid path segment`）——回报全部丢失。
 * 11:31 热更重启清空内存注册表后大面积显形；同一工具批一成一败（活跃对照走直投）。
 *
 * 钉住的面：
 *   1. agentName=None 的暂不活跃根会话：Mail 必达（冷激活 + 直投），不再抛 os-lib 异常。
 *   2. 激活失败（自定义 agentName 无定义）：回报留存进目标会话磁盘邮箱
 *      （SessionMailbox「回投」底座），下次激活时注入——义务回报不得丢。
 *   3. 留存也做不到：显式可行动错误码 `MAIL_TARGET_NOT_LIVE`，绝不抛裸 os-lib 异常。
 *   4. `EntityLoader.loadAgent` 空名/危险段守卫（同 `loadTeam` 先例）：空串不进 os-lib。
 */
class MailIdleRootSessionDeliverySpec extends FunSuite:

  private val originalRoot = PathUtil.dataRoot

  // #1 的完整投递证明要等激活后的 actor 起轮（pilogic 前奏在慢机上有 20s+ 的
  // 抖动）——munit 默认单测 30s 超时会先到并以 TimeoutException 掩掉真实失败面。
  override def munitTimeout: FiniteDuration = 90.seconds

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)
    nebflow.core.LlmLogWriter.setEnabled(true)

  // LlmLogWriter hardcodes user.home/.nebflow/logs/router and prunes the
  // REAL log tree from the test JVM — disable for the whole spec (known trap).
  nebflow.core.LlmLogWriter.setEnabled(false)

  private class RecordingLlm extends LlmHandle[IO]:
    val requests: Ref[IO, List[LlmRequest]] = Ref.unsafe(Nil)

    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected in this test"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.eval(requests.update(req :: _)) >>
        Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))

  private def mkResources(
    system: ActorSystem,
    tmp: os.Path,
    llm: LlmHandle[IO],
    sessionStore: SessionStore
  ): IO[SharedResources] =
    for
      dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- FileChangeTracker.create(os.pwd.toString)
      fileLocks <- FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
    yield SharedResources(
      llm = llm,
      dispatcher = dispatcher,
      sessionStore = sessionStore,
      projectRoot = os.pwd,
      thinkingConfigRef = thinkingRef,
      rateLimiter = rateLimiter,
      fileChangeTracker = tracker,
      contextWindow = 100_000,
      agentLibrary = new AgentLibrary(tmp / "agents"),
      taskStore = FileTaskStore,
      historyArchiver = HistoryArchiver.fileSystem(tmp / "archives"),
      fileLockManager = fileLocks,
      sessionModelOverrides = modelOverrides,
      providerRegistry = null,
      healthMonitor = ProviderHealthMonitor(null),
      actorSystem = system,
      subAgentTaskStore = new SubAgentTaskStore(tmp / "subagent-tasks"),
      voiceMutedRef = voiceMuted
    )

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 50.millis)(
    cond: IO[Boolean]
  ): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      cond.flatMap {
        case true => IO.unit
        case false =>
          if System.currentTimeMillis() >= deadline then
            IO.raiseError(new AssertionError("waitUntil: condition not met in time"))
          else IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis)

  /** 生产事故同形状：temp 会话、agentName=None（转交方根会话的盘上常态）。 */
  private def fixtureData(tmp: os.Path, name: String, agentName: Option[String]): IO[(os.Path, SessionStore, String)] =
    val data = tmp / "data"
    PathUtil.setDataRoot(data)
    for
      store <- IO.pure(SessionStore(tmp / "sessions", tmp / "tasks"))
      meta <- store.createSession(name, agentName = agentName, sessionKind = Some("temp"))
    yield (data, store, meta.id)

  private def nebulaCtx(
    system: ActorSystem,
    resources: SharedResources,
    senderSid: String
  ): ToolContext =
    ToolContext(
      projectRoot = os.pwd.toString,
      sessionId = Some(senderSid),
      agentDef = Some(AgentDef(name = "Nebula", description = "", tools = Nil)),
      sharedResources = Some(resources),
      actorSystem = Some(system)
    )

  private def pendingBox(sid: String): os.Path =
    PathUtil.dataRoot / "sessions" / sid / "mailbox" / "pending"

  test("#1 regression: mail to an idle agentName-less root session delivers (was: os-lib empty path segment)"):
    val system = ActorSystem(s"mail-idle-${java.util.UUID.randomUUID().toString.take(6)}")
    val tmp = os.temp.dir(prefix = "mail-idle-root")
    val llm = new RecordingLlm
    val report = s"HANDOFF_FINAL_REPORT_${java.util.UUID.randomUUID().toString.take(8)}"

    val io = for
      (data, store, targetSid) <- fixtureData(tmp, "转交方会话", agentName = None)
      resources <- mkResources(system, tmp, llm, store)
      // 生产事故原样：Nebula → 裸 UUID（目标不活跃 ⇒ 冷激活腿）
      result <- MailTool
        .call(
          JsonObject("address" -> Json.fromString(targetSid), "message" -> Json.fromString(report)),
          nebulaCtx(system, resources, "root-sender-sid")
        )
        .attempt
      // 直投是 fire-and-forget tell：只在确已直投时等激活后的 actor 起轮
      // （LLM 请求到位）；预修路径在此直接红、点名真异常，不烧等待。
      _ <- result match
        case Right(Right(_)) => waitUntil(60.seconds)(llm.requests.get.map(_.nonEmpty))
        case _ => IO.unit
    yield (targetSid, result)

    val (targetSid, attempted) = io.unsafeRunSync()
    try system.stopAll.unsafeRunSync()
    finally PathUtil.setDataRoot(originalRoot)

    // 修后：不抛异常、返回成功，且目标会话真的收到了回报（首轮 LLM 请求含正文）
    attempted match
      case Left(boom) =>
        fail(s"mail to idle root session must not throw (os-lib empty segment regression): $boom")
      case Right(Left(err)) =>
        fail(s"mail to idle agentName-less root session must deliver: ${err.message}")
      case Right(Right(ok)) =>
        assert(clue(ok).contains("Message sent"), s"expected delivery acknowledgement: $ok")
        ()
    // 完整投递证明：冷激活后的 actor 处理了这封 Mail（LLM 首轮请求含正文）
    val requestsAfter = llm.requests.get.unsafeRunSync()
    val texts = requestsAfter.flatMap(_.messages.map(_.content.fold(identity, _.mkString)))
    assert(clue(texts).exists(_.contains(report)), s"report never reached the activated session: $texts")
    assertEquals(requestsAfter.isEmpty, false)
    // #5138 regression: a Mail-revived temp session keeps its temp role — temp prompt,
    // NOT the root Nebula prompt, and never the executor-only Finish reminder.
    val stableText = requestsAfter.flatMap(_.systemStable).mkString("\n")
    assert(
      stableText.contains("lightweight temporary chat session"),
      s"revived temp session must carry the temp role prompt:\n${stableText.take(2000)}"
    )
    assert(
      !stableText.contains("read the user's intent, dispatch project work"),
      "revived temp session must never receive the Nebula root prompt"
    )
    assert(
      !texts.exists(_.contains("Call `Finish` now")),
      s"temp session must never receive the Finish reminder: $texts"
    )
    assert(
      !texts.exists(_.contains("You must use the Mail tool")),
      s"temp session must never receive the executor/legacy Mail-report reminder: $texts"
    )

  test("#2 activation failure retains the report in the target's disk mailbox (回投)"):
    val system = ActorSystem(s"mail-keep-${java.util.UUID.randomUUID().toString.take(6)}")
    val tmp = os.temp.dir(prefix = "mail-idle-retain")
    val llm = new RecordingLlm
    val report = s"RETAINED_REPORT_${java.util.UUID.randomUUID().toString.take(8)}"

    val io = for
      (data, store, targetSid) <- fixtureData(tmp, "转交方会话", agentName = Some("ghost-agent"))
      resources <- mkResources(system, tmp, llm, store)
      result <- MailTool.call(
        JsonObject("address" -> Json.fromString(targetSid), "message" -> Json.fromString(report)),
        nebulaCtx(system, resources, "root-sender-sid")
      )
      // 箱路径必须在 dataRoot 仍是夹具值时取（finally 会恢复真实 dataRoot）
      boxPath = pendingBox(targetSid)
    yield (targetSid, result, boxPath)

    val (targetSid, result, boxPath) = io.unsafeRunSync()
    try system.stopAll.unsafeRunSync()
    finally PathUtil.setDataRoot(originalRoot)

    result match
      case Left(err) =>
        fail(s"unactivatable target must retain, not error out: ${err.message}")
      case Right(ok) =>
        assert(
          clue(ok).contains("retained") || clue(ok).contains("留存"),
          s"acknowledgement must state the retention honestly: $ok"
        )
        assert(clue(ok).contains(targetSid.take(8)), s"acknowledgement must name the target session: $ok")
    // 留存物在盘上：目标会话的 pending 邮箱有件，下次激活（W1 扫箱）即注入
    val pending = boxPath
    assert(os.exists(pending) && os.list(pending).nonEmpty, s"no pending mailbox entry at $pending")
    val dropped = os.read(os.list(pending).head)
    assert(clue(dropped).contains(report), s"retained entry does not carry the report body: $dropped")
    // 留存 ≠ 直投：没有向任何 actor 误投
    assertEquals(llm.requests.get.unsafeRunSync().isEmpty, true)

  test("#3 retention failure yields explicit MAIL_TARGET_NOT_LIVE, never a raw os-lib exception"):
    val system = ActorSystem(s"mail-ntlv-${java.util.UUID.randomUUID().toString.take(6)}")
    val tmp = os.temp.dir(prefix = "mail-idle-notlive")
    val llm = new RecordingLlm

    val io = for
      (data, store, targetSid) <- fixtureData(tmp, "转交方会话", agentName = Some("ghost-agent"))
      // 阻断留存面：把邮箱目录位预置成文件 ⇒ mailOnce 的 makeDir 必败
      _ <- IO {
        os.makeDir.all(data / "sessions" / targetSid);
        os.write.over(data / "sessions" / targetSid / "mailbox", "blocker")
      }
      resources <- mkResources(system, tmp, llm, store)
      result <- MailTool
        .call(
          JsonObject("address" -> Json.fromString(targetSid), "message" -> Json.fromString("final report")),
          nebulaCtx(system, resources, "root-sender-sid")
        )
        .attempt
    yield (targetSid, result)

    val (targetSid, attempted) = io.unsafeRunSync()
    try system.stopAll.unsafeRunSync()
    finally PathUtil.setDataRoot(originalRoot)

    attempted match
      case Left(boom) =>
        fail(s"retention failure must surface as an explicit error, not a raw exception: $boom")
      case Right(Left(err)) =>
        assert(
          clue(err.message).contains("MAIL_TARGET_NOT_LIVE"),
          s"must carry the explicit error code: ${err.message}"
        )
        assert(clue(err.message).contains(targetSid.take(8)), s"must name the target session: ${err.message}")
        assert(
          clue(err.message).toLowerCase.contains("retry") || clue(err.message).contains("重试"),
          s"must be actionable (advice present): ${err.message}"
        )
      case Right(Right(ok)) =>
        fail(s"nothing was delivered nor retained — must not claim success: $ok")

  test("#4 EntityLoader.loadAgent rejects empty/unsafe names without touching os-lib"):
    val tmp = os.temp.dir(prefix = "mail-idle-loader")
    PathUtil.setDataRoot(tmp / "data")
    try
      // 空串正是 2026-12-14 生产崩点：修前此处抛 PathError$InvalidSegment
      assertEquals(EntityLoader.loadAgent("").unsafeRunSync(), None)
      assertEquals(EntityLoader.loadAgent("a/b").unsafeRunSync(), None)
      assertEquals(EntityLoader.loadAgent("a\\b").unsafeRunSync(), None)
      assertEquals(EntityLoader.loadAgent(".").unsafeRunSync(), None)
      assertEquals(EntityLoader.loadAgent("..").unsafeRunSync(), None)
      assert(EntityLoader.loadAgent("Nebula").unsafeRunSync().isDefined, "builtin root def must stay loadable")
      assert(EntityLoader.loadAgent("nebflow").unsafeRunSync().isDefined, "builtin executor def must stay loadable")
    finally
      PathUtil.setDataRoot(originalRoot)
      os.remove.all(tmp)
