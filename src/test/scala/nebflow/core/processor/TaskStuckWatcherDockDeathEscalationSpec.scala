package nebflow.core.processor

import cats.effect.std.Dispatcher
import cats.effect.{IO, Ref}
import fs2.Stream
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.{
  ActorRef,
  ActorSystem,
  AgentCommand,
  AgentKind,
  AgentRecord,
  AgentStatus,
  Behavior,
  Behaviors
}
import nebflow.agent.{AgentLibrary, SharedResources}
import nebflow.core.compact.HistoryArchiver
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.{BgInboxPort, FileLockManager}
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.ModelCandidate
import nebflow.shared.{FallbackAttempt, LlmHandle, LlmRequest, LlmResponse, StreamChunk, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * 待命回执停靠线（#5555）· 死会话结算的**升级落点**验收：`escalateDockDeath`
 * （[[TaskStuckWatcher.forceSettleDeadSession]] 在「原责任方不活」时的兜底）。
 * 清理批 c5d3bb0ba 删掉 WaitingDockCareSpec 后这一面零覆盖——补回。
 *
 * 本 spec 钉的是**现状契约**（按实现逐条写死，不是按注释里的理想语义）：
 *  ① 无 registry 行 + 父会话非空 ⇒ 责任方 = 父：父活着直投父，不投根；
 *  ② 无行 + 父非空但父不活 ⇒ 落**父**的持久收件箱——即便根活着（现状如此）；
 *  ③ 无行 + 父为空 ⇒ 回落根：根活直投根 / 根不活落根收件箱 / 全空丢弃不抛；
 *  ④ 出事会话有行 ⇒ 行上的 rootSessionId 优先于调用方给的回落值；
 *  ⑤ 责任方有 registry 行但 actor 已死 ⇒ 视同不活，落收件箱；
 *  ⑥ 收件箱写失败也不抛（升级面绝不拖垮任务终态结算链）。
 *
 * **待裁定（台账 #5576）**：生产时序里 `clearRegistry` 先于结算执行，出事会话的行
 * 恒已清掉 ⇒ ④ 的「行面根」在本调用链上永远走不到，实际恒按 ①②③ 的「父优先」
 * 回落；而触发条件恰恰是「父不活」⇒ 升级事件落进**死父**的收件箱，活着的根收不到
 * 「needs dispatcher handling」。方法注释写的是「投最终责任方（root 活投）」。作者
 * 裁定后若改为根优先，改这里的 ①② 与实现同批。
 */
class TaskStuckWatcherDockDeathEscalationSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 30.seconds

  private val subject = "dock-dead-1"
  private val detail =
    s"processing session orphaned: '$subject' is marked Processing but its actor handle is no longer live"

  private val fakeLlm = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("fake llm not expected here"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.raiseError[IO](new RuntimeException("fake llm not expected here"))

  private def recordingBehavior(record: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] =
      Behaviors.receiveMessage[AgentCommand](cmd => record.update(_ :+ cmd).as(loop))
    loop

  private def mkResources(system: ActorSystem, tmp: os.Path): IO[SharedResources] =
    for
      dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- FileChangeTracker.create(os.pwd.toString)
      fileLocks <- FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
    yield SharedResources(
      llm = fakeLlm,
      dispatcher = dispatcher,
      sessionStore = SessionStore(os.temp.dir(), os.temp.dir()),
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
      healthMonitor = null,
      actorSystem = system,
      voiceMutedRef = voiceMuted
    )

  private def row(sid: String, ref: ActorRef[AgentCommand], root: String, parent: String): AgentRecord =
    val now = System.currentTimeMillis()
    AgentRecord(
      sessionId = sid,
      ref = ref,
      kind = AgentKind.Delegate,
      rootSessionId = root,
      startedAt = now - 60 * 1000L,
      status = AgentStatus.Processing,
      lastActivityMs = now - 60 * 1000L,
      parentSessionId = parent
    )

  /** 一套隔离环境：资源 + actor 系统 + 录制型持久收件箱（替代真实注入队落盘）。 */
  private def scenario(
    body: (SharedResources, ActorSystem, Ref[IO, List[(String, AgentCommand.ExternalEvent)]]) => IO[Unit]
  ): IO[Unit] =
    for
      tmp <- IO(os.temp.dir(prefix = "dock-death"))
      system <- IO(ActorSystem(s"dock-death-${java.util.UUID.randomUUID().toString.take(8)}"))
      res <- mkResources(system, tmp)
      inbox <- Ref.of[IO, List[(String, AgentCommand.ExternalEvent)]](Nil)
      _ <- IO(BgInboxPort.install((sid, ev) => inbox.update(_ :+ (sid -> ev))))
      _ <- body(res, system, inbox).guarantee(IO {
        BgInboxPort.clear()
        system.stopAll.attempt.void.unsafeRunSync()
      })
    yield ()
  end scenario

  private def assertEscalation(ev: AgentCommand.ExternalEvent, sid: String): Unit =
    assertEquals(ev.source, "waiting-dock-care", "escalation carries its own injection source")
    assertEquals(ev.eventType, "failed", "a docked delegate's death is a failure event for the dispatcher")
    assertEquals(ev.correlationId, Some(s"waiting-dock-dead-$sid"), "correlation key = waiting-dock-dead-<delegateId>")
    assertEquals(ev.metadata("delegateId"), Some(sid.asJson))
    assertEquals(ev.metadata("action"), Some("waiting-dock-dead".asJson))
    assertEquals(ev.metadata("escalatedBy"), Some("task-stuck-watcher".asJson))
    assert(ev.payload.contains(detail), s"payload must carry the settlement detail: ${ev.payload}")
    assert(
      ev.payload.contains("needs dispatcher handling"),
      s"payload must say who has to act next: ${ev.payload}"
    )
    assert(
      ev.payload.contains("previous responsible party is not live"),
      s"payload must say why it was escalated here: ${ev.payload}"
    )
  end assertEscalation

  /** 起一个死会话的 actor（只为拿 ref；不检查其收到的命令）。 */
  private def spawnSilent(system: ActorSystem, name: String): IO[ActorRef[AgentCommand]] =
    Ref.of[IO, List[AgentCommand]](Nil).flatMap(cmds => system.spawn(recordingBehavior(cmds), name))

  test("① 无行 + 父非空 ⇒ 责任方 = 父：父活着直投父一条，不投根、不落收件箱"):
    scenario { (res, system, inbox) =>
      for
        parentCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        parentRef <- system.spawn(recordingBehavior(parentCmds), "parent-live")
        rootCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        rootRef <- system.spawn(recordingBehavior(rootCmds), "root-live")
        deadRef <- spawnSilent(system, subject)
        // 生产时序：结算已先把出事会话自己的 registry 行清掉 ⇒ 这里 registry 无 subject 行
        _ <- res.agentRegistry.set(
          Map(
            "parent-live" -> row("parent-live", parentRef, "root-live", ""),
            "root-live" -> row("root-live", rootRef, "root-live", "")
          )
        )
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "root-live", "parent-live"), detail)
        _ <- IO.sleep(200.millis)
        toParent <- parentCmds.get
        toRoot <- rootCmds.get
        persisted <- inbox.get
      yield
        val events = toParent.collect { case e: AgentCommand.ExternalEvent => e }
        assertEquals(events.size, 1, s"exactly one escalation reaches the live parent, got: $toParent")
        assertEscalation(events.head, subject)
        assertEquals(toRoot, Nil, "current contract: a live root is NOT used while the parent id is present")
        assertEquals(persisted, Nil, "a live responsible party means nothing is persisted to the inbox")
    }

  test("② 无行 + 父非空但父不活 ⇒ 落父的持久收件箱（即便根活着——现状，待裁定 #5576）"):
    scenario { (res, system, inbox) =>
      for
        rootCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        rootRef <- system.spawn(recordingBehavior(rootCmds), "root-live")
        deadRef <- spawnSilent(system, subject)
        _ <- res.agentRegistry.set(Map("root-live" -> row("root-live", rootRef, "root-live", "")))
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "root-live", "parent-gone"), detail)
        _ <- IO.sleep(200.millis)
        toRoot <- rootCmds.get
        persisted <- inbox.get
      yield
        assertEquals(persisted.map(_._1), List("parent-gone"), s"the dead parent's inbox is the target: $persisted")
        assertEscalation(persisted.head._2, subject)
        assertEquals(toRoot, Nil, "current contract: the live root is not told (see #5576)")
    }

  test("③ 无行 + 父为空 ⇒ 回落根：根活直投根 / 根不活落根收件箱 / 全空丢弃不抛"):
    scenario { (res, system, inbox) =>
      for
        rootCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        rootRef <- system.spawn(recordingBehavior(rootCmds), "root-live")
        deadRef <- spawnSilent(system, subject)
        _ <- res.agentRegistry.set(Map("root-live" -> row("root-live", rootRef, "root-live", "")))
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "root-live", ""), detail)
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "root-gone", "   "), detail)
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "", ""), detail)
        _ <- IO.sleep(200.millis)
        toRoot <- rootCmds.get
        persisted <- inbox.get
      yield
        val events = toRoot.collect { case e: AgentCommand.ExternalEvent => e }
        assertEquals(events.size, 1, s"the live root is reached directly once the parent is blank, got: $toRoot")
        assertEscalation(events.head, subject)
        assertEquals(persisted.map(_._1), List("root-gone"), s"dead root ⇒ its inbox; nobody ⇒ dropped: $persisted")
        assertEscalation(persisted.head._2, subject)
    }

  test("④ 出事会话有行 ⇒ 行上的 rootSessionId 优先于调用方给的回落值（行面根活着直投行面根）"):
    scenario { (res, system, inbox) =>
      for
        rowRootCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        rowRootRef <- system.spawn(recordingBehavior(rowRootCmds), "root-from-row")
        parentCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        parentRef <- system.spawn(recordingBehavior(parentCmds), "parent-other")
        deadRef <- spawnSilent(system, subject)
        // 行面：根 = root-from-row；调用方记录面：父 = parent-other（两者都活着）
        _ <- res.agentRegistry.set(
          Map(
            subject -> row(subject, deadRef, "root-from-row", "parent-other"),
            "root-from-row" -> row("root-from-row", rowRootRef, "root-from-row", ""),
            "parent-other" -> row("parent-other", parentRef, "root-from-row", "")
          )
        )
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "", "parent-other"), detail)
        _ <- IO.sleep(200.millis)
        toRowRoot <- rowRootCmds.get
        toParent <- parentCmds.get
        persisted <- inbox.get
      yield
        assertEquals(toRowRoot.size, 1, s"the registry row's rootSessionId wins, got: $toRowRoot")
        assertEquals(toParent, Nil, "the caller's fallback must not be used when the row names a root")
        assertEquals(persisted, Nil, "a live responsible root means no inbox persist")
    }

  test("⑤ 责任方有 registry 行但 actor 已死 ⇒ 视同不活，落收件箱"):
    scenario { (res, system, inbox) =>
      for
        deadRef <- spawnSilent(system, subject)
        staleCmds <- Ref.of[IO, List[AgentCommand]](Nil)
        staleSystem <- IO(ActorSystem("dock-death-stale-source"))
        staleRef <- staleSystem.spawn(recordingBehavior(staleCmds), "stale-root")
        _ <- IO(staleSystem.stopAll.attempt.void.unsafeRunSync())
        _ <- res.agentRegistry.set(Map("root-stale" -> row("root-stale", staleRef, "root-stale", "")))
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "root-stale", ""), detail)
        _ <- IO.sleep(200.millis)
        persisted <- inbox.get
      yield
        assertEquals(persisted.map(_._1), List("root-stale"), s"dead root row must fall back to the inbox: $persisted")
        assertEscalation(persisted.head._2, subject)
    }

  test("⑥ 收件箱写失败也不抛（升级面绝不拖垮任务终态结算链）"):
    scenario { (res, system, _) =>
      for
        deadRef <- spawnSilent(system, subject)
        _ <- res.agentRegistry.set(Map.empty)
        _ <- IO(BgInboxPort.install((_, _) => IO.raiseError(new RuntimeException("inbox down"))))
        _ <- TaskStuckWatcher.escalateDockDeath(res, row(subject, deadRef, "root-gone", ""), detail)
      yield ()
    }
end TaskStuckWatcherDockDeathEscalationSpec
