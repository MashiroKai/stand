package nebflow.core.delegate

import cats.effect.{IO, Ref}
import cats.syntax.all.*
import munit.CatsEffectSuite
import nebflow.actor.{ActorSystem, AgentCommand, AgentKind, AgentRecord, AgentStatus, Behavior, Behaviors}
import nebflow.agent.SpecResources
import nebflow.shared.{LlmHandle, LlmRequest, LlmResponse, PathUtil, StreamChunk}

import scala.concurrent.duration.*

class DelegateStandbyWatchSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 30.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-delegate-standby-watch"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  nebflow.ForceRemove.removeAll(tempRoot)
  os.makeDir.all(tempRoot)

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    nebflow.ForceRemove.removeAll(tempRoot / "delegates")
    nebflow.ForceRemove.removeAll(tempRoot / "bg-inbox")

  private val cfg = DelegateStandbyWatch.Cfg(
    overdueMs = 1_000L,
    ttlWarnLeadMs = 200L,
    ttlMs = 10_000L,
    waitUntilGraceMs = 50L
  )

  private def record(id: String, since: Long): DelegateRegistry.Record =
    DelegateRegistry.Record(
      id = id,
      executor = "nebflow",
      cwd = tempRoot.toString,
      project = None,
      taskId = Some("94"),
      parentSessionId = "root-standby-watch",
      title = "standby watch",
      createdAt = 1L,
      reportStatus = Some("standby"),
      reportDetail = Some("waiting for root approval"),
      waitFor = Some("root approval"),
      standbySince = Some(since)
    )

  private def verdict(
    rec: DelegateRegistry.Record,
    liveIdle: Boolean,
    nowMs: Long
  ): DelegateStandbyWatch.Verdict =
    DelegateStandbyWatch.verdict(rec, liveIdle, nowMs, cfg)

  test("overdue boundary is inclusive") {
    val rec = record("delegate-overdue", 1_000L)
    assertEquals(verdict(rec, liveIdle = true, nowMs = 1_999L), DelegateStandbyWatch.Verdict.None)
    assertEquals(verdict(rec, liveIdle = true, nowMs = 2_000L), DelegateStandbyWatch.Verdict.Overdue(1_000L))
  }

  test("ttl warning takes precedence at its inclusive lead boundary") {
    val rec = record("delegate-ttl", 1_000L)
    assertEquals(verdict(rec, liveIdle = true, nowMs = 10_799L), DelegateStandbyWatch.Verdict.Overdue(9_799L))
    assertEquals(
      verdict(rec, liveIdle = true, nowMs = 10_800L),
      DelegateStandbyWatch.Verdict.TtlWarning(9_800L, 200L)
    )
  }

  test("non-idle, frozen and pinned delegates never escalate") {
    val rec = record("delegate-excluded", 1_000L)
    assertEquals(verdict(rec, liveIdle = false, nowMs = 20_000L), DelegateStandbyWatch.Verdict.None)
    assertEquals(
      verdict(rec.copy(frozenSince = Some(1L)), liveIdle = true, nowMs = 20_000L),
      DelegateStandbyWatch.Verdict.None
    )
    assertEquals(
      verdict(rec.copy(pinnedAt = Some(1L)), liveIdle = true, nowMs = 20_000L),
      DelegateStandbyWatch.Verdict.None
    )
  }

  test("future waitUntil postpones overdue and elapsed waitUntil gets only the grace period") {
    val rec = record("delegate-wait-until", 1_000L).copy(waitUntil = Some(6_000L))
    assertEquals(verdict(rec, liveIdle = true, nowMs = 5_999L), DelegateStandbyWatch.Verdict.None)
    assertEquals(verdict(rec, liveIdle = true, nowMs = 6_049L), DelegateStandbyWatch.Verdict.None)
    assertEquals(verdict(rec, liveIdle = true, nowMs = 6_050L), DelegateStandbyWatch.Verdict.Overdue(5_050L))
  }

  private class SilentLlm extends LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[nebflow.shared.FallbackAttempt => IO[Unit]] = None
    ): fs2.Stream[IO, StreamChunk] =
      fs2.Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))

  private def collecting(events: Ref[IO, List[AgentCommand]]): Behavior[AgentCommand] =
    def loop: Behavior[AgentCommand] = Behaviors.receiveMessage[AgentCommand](msg => events.update(_ :+ msg).as(loop))
    loop

  private def eventually(events: Ref[IO, List[AgentCommand]], expected: Int, remaining: Int = 200): IO[Unit] =
    events.get.flatMap { xs =>
      if xs.size >= expected then IO.unit
      else if remaining <= 0 then IO.raiseError(new AssertionError(s"expected $expected events, got ${xs.size}"))
      else IO.sleep(10.millis) *> eventually(events, expected, remaining - 1)
    }

  test("scan escalates root once per standbySince and never injects the delegate") {
    val rootId = "root-standby-watch"
    val delegateId = "delegate-standby-watch-scan"
    // age 4s：≥ overdueMs(1s) 且 remaining 6s > ttlWarnLeadMs(200ms) ⇒ 判读为 Overdue（TTL 临近会优先判成 TtlWarning）。
    val now = 5_000L
    val since = 1_000L
    val previousWatch = sys.props.get("nebflow.delegate.standby.watchEnabled")
    sys.props.update("nebflow.delegate.standby.watchEnabled", "true")
    val system = ActorSystem(s"standby-watch-${scala.util.Random.nextInt(100000)}")
    val run = for
      rootEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      delegateEvents <- Ref.of[IO, List[AgentCommand]](Nil)
      rootRef <- system.spawn(collecting(rootEvents), rootId)
      delegateRef <- system.spawn(collecting(delegateEvents), delegateId)
      resources <- SpecResources.mkResources(system, tempRoot, new SilentLlm).map(_.copy(actorSystem = system))
      _ <- resources.agentRegistry.update(
        _.updated(rootId, AgentRecord(rootId, rootRef, AgentKind.Root, rootId))
          .updated(
            delegateId,
            AgentRecord(delegateId, delegateRef, AgentKind.Delegate, rootId, status = AgentStatus.Idle)
          )
      )
      _ = DelegateRegistry.put(record(delegateId, since))
      sent <- Ref.of[IO, Map[String, (Long, Set[String])]](Map.empty)
      _ <- DelegateStandbyWatch.scan(resources, now, sent, cfg)
      _ <- eventually(rootEvents, 1)
      first <- rootEvents.get
      _ <- DelegateStandbyWatch.scan(resources, now, sent, cfg)
      second <- rootEvents.get
      current = DelegateRegistry.find(delegateId).get
      _ = DelegateRegistry.put(current.copy(standbySince = Some(since + 1L)))
      _ <- DelegateStandbyWatch.scan(resources, now, sent, cfg)
      _ <- eventually(rootEvents, 2)
      third <- rootEvents.get
      delegated <- delegateEvents.get
    yield
      val external = third.collect { case e: AgentCommand.ExternalEvent => e }
      assertEquals(first.size, 1)
      assertEquals(second, first)
      assertEquals(external.map(_.eventType), List("standby-overdue", "standby-overdue"))
      assertEquals(
        external.flatMap(_.correlationId),
        List(s"standby-overdue:$delegateId:$since", s"standby-overdue:$delegateId:${since + 1L}")
      )
      assert(external.forall(_.payload.contains("<system-reminder>")))
      assert(external.forall(_.payload.contains("waitFor: root approval")))
      assertEquals(delegated, Nil)
    run
      .guarantee(system.stopAll.handleErrorWith(_ => IO.unit))
      .guarantee(IO {
        previousWatch match
          case Some(value) => sys.props.update("nebflow.delegate.standby.watchEnabled", value)
          case None => sys.props.remove("nebflow.delegate.standby.watchEnabled")
        ()
      })
  }

end DelegateStandbyWatchSpec
