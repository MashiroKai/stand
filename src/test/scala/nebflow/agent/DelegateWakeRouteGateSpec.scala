package nebflow.agent

import cats.effect.IO
import cats.effect.std.Dispatcher
import cats.effect.{Ref}
import cats.syntax.all.*
import fs2.Stream
import munit.CatsEffectSuite
import nebflow.actor.AgentKind
import nebflow.core.RouteProbe
import nebflow.core.compact.HistoryArchiver
import nebflow.core.delegate.{ChainStore, DelegateFreeze, DelegateRegistry}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * frozen-wake follow-up 批（2026-12-14 · 作者裁定①「冻结的任务被唤醒时一律用**当前
 * 生效路由**重试，不用冻结时刻的旧绑定/运行快照」）——唤醒腿的**路由预检闸** spec。
 *
 * 钉死：
 *  G1 生产实装（[[SharedResources.probeWakeRoute]]）在 registry 未装配（测试 fx 传
 *     null）时读数 `NotEquipped` ⇒ 闸旁路，行为与改前逐字一致；
 *  G2 读数 `Unresolvable`（当前配置解析不出任何候选）⇒ **保持冻结、不唤醒、不回退
 *     旧绑定**：`Left` 带原因（ROUTE_UNRESOLVED）、任务行 lastError + diagnostic 落
 *     `[wake-refused:route-unresolved]` 留痕、冻结记录原封不动、零 actor 产出；
 *  G3 旁路对照组：同一条 wake 腿在 `NotEquipped` 下照常 admitted（同 id 复活，
 *     冻结槽清空、台账行回 running）——拒绝腿只对真解析失败生效，不误伤。
 */
class DelegateWakeRouteGateSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 90.seconds

  private val originalRoot = PathUtil.dataRoot
  private var base: os.Path = os.pwd / "target" / "test-wake-route-gate"

  override def beforeAll(): Unit =
    base = os.temp.dir(prefix = "nb-wake-route-gate-")
    PathUtil.setDataRoot(base / "data")
    nebflow.core.LlmLogWriter.setEnabled(false)

  override def afterAll(): Unit =
    nebflow.core.LlmLogWriter.setEnabled(true)
    PathUtil.setDataRoot(originalRoot)
    try os.remove.all(base)
    catch case _: Throwable => ()

  private val echoLlm = new LlmHandle[IO]:
    def send(req: LlmRequest): IO[LlmResponse] = IO.raiseError(new RuntimeException("send not expected"))
    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ) = Stream(StreamChunk.TextDelta("WOKE_AND_CONTINUED"), StreamChunk.Done(None, None))

  private final case class Fx(
    store: SubAgentTaskStore,
    sessionStore: SessionStore,
    resources: SharedResources,
    system: nebflow.actor.ActorSystem,
    seat: os.Path,
    tmp: os.Path
  )

  private def withFx(name: String)(body: Fx => IO[Unit]): Unit =
    val tmp = base / name
    val seat = os.temp.dir(prefix = s"route-gate-$name")
    val system = nebflow.actor.ActorSystem(s"route-gate-$name-${java.util.UUID.randomUUID().toString.take(6)}")
    val io =
      for
        dispatcher <- Dispatcher.parallel[IO].allocated.map(_._1)
        rateLimiter <- RateLimiter.create()
        tracker <- FileChangeTracker.create(os.pwd.toString)
        fileLocks <- FileLockManager.create
        thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
        modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
        voiceMuted <- Ref.of[IO, Boolean](false)
        sessionStore = SessionStore(tmp / "sessions", tmp / "tasks")
        store = new SubAgentTaskStore(tmp / "subagent-tasks")
        resources = SharedResources(
          llm = echoLlm,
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
          subAgentTaskStore = store,
          voiceMutedRef = voiceMuted
        )
        _ <- body(Fx(store, sessionStore, resources, system, seat, tmp))
      yield ()
    try io.unsafeRunSync()
    finally
      system.stopAll.attempt.void.unsafeRunSync()
      os.remove.all(seat)

  end withFx

  /**
   * 裁定①拒绝腿替身：生产 [[SharedResources]] 的路由预检读数被替换为 `Unresolvable`
   * （等价于「当前配置下没有任何已配置候选」的现读结果）。其余成员逐字转发。
   */
  private final class UnresolvableProbe(under: SharedResources) extends nebflow.core.AgentRuntimePort:
    export under.*
    override def probeWakeRoute(sessionId: String): IO[RouteProbe] = IO.pure(RouteProbe.Unresolvable)

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 100.millis)(cond: IO[Boolean]): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      cond.flatMap {
        case true => IO.unit
        case false =>
          if System.currentTimeMillis() >= deadline then
            IO.raiseError(new AssertionError("waitUntil: condition not met in time"))
          else IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis)

  private def mkTask(id: String, parent: String): SubAgentTask =
    SubAgentTask(
      taskId = id,
      parentSessionId = parent,
      agentName = "nebflow",
      prompt = "wire up the image pipeline",
      description = s"route-gate $id",
      status = "running",
      retryCount = 0,
      spawnedAt = System.currentTimeMillis() - 60_000L,
      completedAt = None,
      lastError = None,
      source = "delegate"
    )

  private def mkRecord(id: String, parent: String, seat: String) =
    DelegateRegistry.Record(
      id = id,
      executor = "nebflow",
      cwd = seat,
      project = None,
      taskId = None,
      parentSessionId = parent,
      title = s"route gate record $id",
      createdAt = System.currentTimeMillis() - 120_000L
    )

  /** 冻结现场的公共铺垫：转录在盘 + 受管 run 槽 + 生产冻结腿 park（registry 冻结槽 + run-fenced 行写）。 */
  private def seedFrozen(fx: Fx, parentId: String, childId: String, runId: String): IO[Unit] =
    for
      _ <- fx.sessionStore.getOrCreateSession(parentId, "route gate spec parent", agentName = Some("Nebula"))
      _ <- fx.store.recordTask(mkTask(childId, parentId))
      _ <- fx.store.beginRun(mkTask(childId, parentId), runId, parentId, "nebflow")
      // 冻结前的现场：转录在盘（无未验工具断点 ⇒ 不触发 checkpoint 回滚）。
      _ <- fx.sessionStore.saveMessagesForSession(
        childId,
        List(
          Message(MessageRole.User, Left("original brief: wire up the image pipeline")),
          Message(MessageRole.Assistant, Left("halfway: the provider adapter is done, the retry path still open"))
        )
      )
      _ <- IO(DelegateRegistry.put(mkRecord(childId, parentId, fx.seat.toString)))
      // 生产冻结腿（park = 盘面唯一冻结写点）：run-fenced 行写 status=frozen +
      // diagnostic/lastError=[frozen:…]——拒绝腿的覆盖写注记正要顶掉它。
      ts <- DelegateFreeze.park(
        fx.resources,
        childId,
        parentId,
        DelegateFreeze.Reason.LlmFailure,
        "provider anthropic/claude-x: 529 overloaded",
        trigger = "failed-event",
        expectedRunId = Some(runId)
      )
      _ = assert(ts.isDefined, "park must take (the record exists)")
    yield ()

  // ── G1 生产实装缺省读数 ────────────────────────────────────────────────

  test("probeWakeRoute on a fx without a provider registry reports NotEquipped (gate bypass)") {
    withFx("not-equipped") { fx =>
      fx.resources.probeWakeRoute("delegate-any-session").map {
        case RouteProbe.NotEquipped => ()
        case other => fail(s"expected NotEquipped (registry not wired), got: $other")
      }
    }
  }

  // ── G2 解析失败 ⇒ 拒绝：保持冻结、留痕、不回退 ────────────────────────

  test(
    "wake refuses when the current route resolves to nothing: stays frozen, no actor, ROUTE_UNRESOLVED lands on lastError + diagnostic (no fallback to the old binding)"
  ) {
    withFx("refuse-unresolved") { fx =>
      val parentId = "route-gate-refuse-parent"
      val childId = "delegate-route-refused"
      val runId = "run-route-refused-1"
      val probe = new UnresolvableProbe(fx.resources)
      for
        _ <- seedFrozen(fx, parentId, childId, runId)
        result <- DelegateWakeLeg.wake(probe, None, childId, "please continue", "route-gate-spec")
        _ = assert(result.isLeft, s"an unresolvable route must refuse the wake: $result")
        _ = assert(result.left.exists(_.contains("ROUTE_UNRESOLVED")), s"got: $result")
        // 留痕：任务行 lastError（面板列）与 diagnostic（运行诊断面）都带标记。
        row <- fx.store.findByTaskId(childId)
        _ = assert(row.isDefined, "the task row must exist")
        _ = assert(
          row.exists(_.lastError.exists(_.contains("[wake-refused:route-unresolved]"))),
          s"lastError: ${row.flatMap(_.lastError)}"
        )
        _ = assert(
          row.exists(_.diagnostic.exists(_.contains("[wake-refused:route-unresolved]"))),
          s"diagnostic: ${row.flatMap(_.diagnostic)}"
        )
        // 保持冻结：记录原封不动（不唤醒也不回退旧绑定），行状态未翻。
        rec <- IO(DelegateRegistry.find(childId).get)
        _ = assert(rec.frozenSince.isDefined, "the record stays frozen (refusal never clears the frozen slot)")
        _ = assert(rec.frozenReason.isDefined, "frozenReason untouched by the refusal")
        _ = assertEquals(row.map(_.status), Some(DelegateFreeze.TaskStatus), "the row stays frozen")
        live <- fx.resources.agentRegistry.get.map(_.contains(childId))
        _ = assert(!live, "no actor may be spawned by a refused wake")
        transcript <- fx.sessionStore.loadMessagesForSession(childId)
        _ = assertEquals(transcript.size, 2, "the refusal must not mutate the saved transcript")
      yield ()
    }
  }

  // ── G3 旁路对照组：NotEquipped 下 wake 照常 admitted ──────────────────

  test(
    "with the gate bypassed (NotEquipped) the same wake leg is admitted: same-id revival, frozen slot cleared, row back to running"
  ) {
    withFx("bypass-admitted") { fx =>
      val parentId = "route-gate-bypass-parent"
      val childId = "delegate-route-bypassed"
      val runId = "run-route-bypass-1"
      for
        _ <- seedFrozen(fx, parentId, childId, runId)
        result <- DelegateWakeLeg.wake(fx.resources, None, childId, "继续把重试路径补完", "route-gate-spec")
        _ = assert(result.isRight, s"the NotEquipped bypass must admit the wake: $result")
        // 同 id 复活（不新建会话）。
        _ <- waitUntil(20.seconds)(fx.resources.agentRegistry.get.map(_.contains(childId)))
        live <- fx.resources.agentRegistry.get.map(_.get(childId))
        _ = assertEquals(live.map(_.kind), Some(AgentKind.Delegate))
        // 冻结槽清空（唤醒 = 冻结生命周期的唯一出口）。
        rec <- IO(DelegateRegistry.find(childId).get)
        _ = assertEquals(rec.frozenSince, None, "frozenSince cleared after the admitted wake")
        _ = assertEquals(rec.frozenReason, None, "frozenReason cleared after the admitted wake")
        // 台账行回 running。
        row <- fx.store.findByTaskId(childId)
        _ = assertEquals(row.map(_.status), Some("running"))
        // 审计行（链视图可见冻结 → 唤醒）。
        _ = assert(
          ChainStore
            .listSync()
            .flatMap(_.entries)
            .exists(e => e.kind == "delegate-frozen-revived" || e.kind == "delegate-frozen-wake"),
          s"a chain audit row records the wake, got: ${ChainStore.listSync().flatMap(_.entries).map(_.kind).distinct}"
        )
      yield ()
      end for
    }
  }
end DelegateWakeRouteGateSpec
