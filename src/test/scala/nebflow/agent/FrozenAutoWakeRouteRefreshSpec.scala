package nebflow.agent

import cats.effect.IO
import fs2.Stream
import munit.CatsEffectSuite
import nebflow.core.delegate.{ChainStore, DelegateFreeze, DelegateRegistry}
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.llm.{ModelCandidate, ProviderHealthMonitor}
import nebflow.shared.*

import java.nio.charset.StandardCharsets
import scala.concurrent.duration.*

/**
 * route-refresh wake 批（2026-12-14）判红锚：**路由刷新类操作对 `llm-failure` 冻结
 * 立即各尝试一次唤醒**（作者 2026-12-14 01:37 报障的修复面）；frozen-wake follow-up
 * 批（同日 · 作者裁定③）把 `cancelled-by-quota` 纳入同一触发口径。
 *
 * 现场（stand.log 2026-12-14 01:03–01:41）：UTSC/glm-5.3-flash 422 budget_exceeded
 * ⇒ 4 个 delegate 冻结 `delegate-frozen:llm-failure`；01:05:57 健康探针已判 UP，但
 * autoResumeTick 的故障族闸对中性包装详情判 None ⇒ 零自动恢复；FrozenAutoWake 的
 * 候选集又只收 model-unavailable ⇒ 作者切 provider 后 30+ 分钟无任何动静，全靠手动
 * Mail 放闸。本 spec 钉死修复后的四条行为：
 *
 *  1. **切 provider ⇒ 唤醒一次**：路由刷新 kick 后冻结槽清空、台账行回 running、
 *     唤醒横幅注入转录（同 id 续跑，不新建会话）；
 *  2. **再失败 ⇒ 重新冻结且不风暴**：同一指纹下再冻结，后续 kick 绝不再唤醒；下一次
 *     真正的配置变更才允许再试一次；
 *  3. **额度取消的任务换 provider 后自动续跑一次**（作者裁定③ 2026-12-14 逐字
 *     「因额度耗尽被「取消」的任务，换 provider 后要不要也自动续跑？→ 换 provider 后
 *     自动续跑」）：同指纹再取消绝不循环，续跑留痕可读；engine-fault 依旧全程不动；
 *  4. **lastError 如实落账**：冻结（DelegateFreeze.park）把原因写进 run-fenced 行的
 *     lastError（旧盘面恒「-」的缺口收口）。
 */
class FrozenAutoWakeRouteRefreshSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 90.seconds

  private val originalRoot = PathUtil.dataRoot
  private var base: os.Path = os.pwd / "target" / "test-route-refresh-wake"

  override def beforeAll(): Unit =
    base = os.temp.dir(prefix = "nb-route-refresh-")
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
    val seat = os.temp.dir(prefix = s"refresh-seat-$name")
    // FrozenAutoWake 的锚/尝试时刻/防抖是进程内全局态——每例复位，测试互不污染。
    FrozenAutoWake.resetForTest()
    val system = nebflow.actor.ActorSystem(s"refresh-$name-${java.util.UUID.randomUUID().toString.take(6)}")
    val io =
      for
        dispatcher <- cats.effect.std.Dispatcher.parallel[IO].allocated.map(_._1)
        rateLimiter <- RateLimiter.create()
        tracker <- FileChangeTracker.create(os.pwd.toString)
        fileLocks <- FileLockManager.create
        thinkingRef <- cats.effect.Ref.of[IO, ThinkingConfig](ThinkingConfig())
        modelOverrides <- cats.effect.Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
        voiceMuted <- cats.effect.Ref.of[IO, Boolean](false)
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
          historyArchiver = nebflow.core.compact.HistoryArchiver.fileSystem(tmp / "archives"),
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
      prompt = "merge the branches",
      description = s"route-refresh $id",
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
      title = s"route-refresh record $id",
      createdAt = System.currentTimeMillis() - 120_000L
    )

  /** 冻结现场（转录 + 台账行 + registry 冻结槽），reason 可指定（负控用非 LLM 族）。 */
  private def seedFrozen(fx: Fx, id: String, parent: String, reason: DelegateFreeze.Reason): IO[Unit] =
    for
      _ <- fx.sessionStore.getOrCreateSession(parent, "refresh parent", agentName = Some("Nebula"))
      _ <- fx.sessionStore.saveMessagesForSession(
        id,
        List(Message(MessageRole.User, Left("original brief")), Message(MessageRole.Assistant, Left("halfway done")))
      )
      _ <- fx.store.recordTask(mkTask(id, parent))
      _ <- IO(
        DelegateRegistry.put(
          mkRecord(id, parent, fx.seat.toString).copy(
            frozenSince = Some(System.currentTimeMillis() - 60_000L),
            frozenReason = Some(DelegateFreeze.wireValue(reason)),
            frozenDetail = Some("ExceededBudget: Key over 3h budget (raw error lives in the failure card)")
          )
        )
      )
      _ <- fx.store.updateStatus(parent, id, DelegateFreeze.TaskStatus)
    yield ()

  /** 模拟作者切 provider：subagent 槽 agent.json 落盘（配置指纹必变）。 */
  private def switchProvider(slotModel: String): IO[Unit] = IO.blocking {
    val dir = PathUtil.dataRoot / "agents" / "subagent"
    os.makeDir.all(dir)
    os.write.over(
      dir / "agent.json",
      s"""{"name":"subagent","model":{"preferred":"$slotModel"}}""",
      createFolders = true
    )
  }

  private def stillFrozen(id: String): IO[Boolean] =
    IO(DelegateRegistry.find(id)).map(_.exists(_.frozenSince.isDefined))

  // ── 1. 切 provider ⇒ 唤醒一次 ─────────────────────────────────────────────

  test("route-refresh kick: 切 provider 后 llm-failure 冻结会话被唤醒一次（同 id 续跑，横幅在场）") {
    withFx("wake-once") { fx =>
      val parent = "refresh-parent-1"
      val child = "delegate-refresh-wake-1"
      for
        _ <- seedFrozen(fx, child, parent, DelegateFreeze.Reason.LlmFailure)
        // 首次观测（冻结发生在部署/本进程首拍之前）⇒ 只记锚，不唤醒（不追溯引爆存量）。
        first <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
        _ = assertEquals(first, 0, "first observation anchors the fingerprint, never wakes")
        // 作者切 provider（配置指纹变化）⇒ 立即各尝试一次。
        _ <- switchProvider("moonshot/kimi-v5")
        queued <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
        _ = assertEquals(queued, 1, "the route refresh must queue exactly one wake for the frozen session")
        _ <- waitUntil(30.seconds)(stillFrozen(child).map(!_))
        rec <- IO(DelegateRegistry.find(child).get)
        _ = assertEquals(rec.frozenSince, None, "frozenSince cleared after the refresh wake")
        _ = assertEquals(rec.frozenReason, None, "frozenReason cleared after the refresh wake")
        row <- fx.store.findByTaskId(child)
        // 内联唤醒后 echo 回合立即跑完：行可能已 honest 收口为 completed——
        // 判据是「不再停留在冻结投影」，而非恰好停在 running。
        _ = assert(
          row.map(_.status).exists(s => s == "running" || s == "completed"),
          s"the task row must leave the frozen projection, got: ${row.map(_.status)}"
        )
        _ <- waitUntil(30.seconds) {
          fx.sessionStore.loadMessagesForSession(child).map { t =>
            val texts = t.map(_.textContent)
            texts.exists(_.contains("original brief")) &&
            texts
              .exists(t => t.contains("must NOT be redone") || (t.contains("frozen-wake") && t.contains("do NOT redo")))
          }
        }
        _ = assert(
          ChainStore.listSync().flatMap(_.entries).exists(e => e.kind == "delegate-auto-wake"),
          "an auto-wake audit row records the refresh wake"
        )
      yield ()
      end for
    }
  }

  // ── 2. 再失败 ⇒ 重新冻结且不风暴；下一次真变更才再试 ─────────────────────

  test("route-refresh kick: 唤醒后再冻结（同指纹）⇒ 不再唤醒；新配置变更 ⇒ 恰好再试一次") {
    // 本例把同会话间隔闸调短（生产缺省 30s，纯函数闸另由 FrozenAutoWakeSpec 覆盖）：
    // 否则「再冻结→新变更重试」的两拍在秒级测试里会被间隔闸诚实地压住——那正是
    // 生产想要的防风暴，不是缺陷。
    val key = "nebflow.delegate.freeze.autoWake.sameSessionGapMs"
    System.setProperty(key, "200")
    try
      withFx("no-storm") { fx =>
        val parent = "refresh-parent-2"
        val child = "delegate-refresh-wake-2"
        for
          _ <- seedFrozen(fx, child, parent, DelegateFreeze.Reason.LlmFailure)
          _ <- FrozenAutoWake.routeRefreshKick(fx.resources, None) // 首观测记锚
          _ <- switchProvider("Zai/glm-5.3-flash")
          _ <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
          _ <- waitUntil(30.seconds)(stillFrozen(child).map(!_)) // 唤醒落地
          // 唤醒后再失败：同一指纹下重新冻结（park = 盘面唯一冻结写点）。
          _ <- DelegateFreeze.park(
            fx.resources,
            child,
            parent,
            DelegateFreeze.Reason.LlmFailure,
            "ExceededBudget again (raw error in card)",
            trigger = "failed-event"
          )
          _ <- waitUntil(5.seconds)(stillFrozen(child))
          // 同指纹的刷新 kick ⇒ 绝不重复唤醒（防风暴）。
          again <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
          _ = assertEquals(again, 0, "re-freeze under the same fingerprint must not re-wake")
          _ <- waitUntil(5.seconds)(stillFrozen(child))
          // 下一次真正的配置变更 ⇒ 恰好再试一次（计划恰好一条；唤醒本身可能被
          // RECOVERY_UNVERIFIED 诚实拒绝——echo 回合已完整收口、检查点无法回滚验证，
          // 这同样是正确行为：计划语义与执行结果分开断言）。
          _ <- switchProvider("deepseek/deepseek-v4.1")
          retry <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
          _ = assertEquals(retry, 1, "a NEW route refresh plans exactly one retry")
        yield ()
        end for
      }
    finally System.clearProperty(key)
  }

  // ── 3. 额度取消的任务换 provider 后自动续跑一次（frozen-wake follow-up 批 · 作者裁定③）
  //        ＋ engine-fault 依旧全程不动 ────────────────────────────────────────────

  test("route-refresh kick: cancelled-by-quota 换 provider 后自动续跑一次（同指纹再取消不循环）；engine-fault 全程不动") {
    // 同例二的理由：同会话间隔闸（缺省 30s）会把秒级测试里的「新变更再续跑」诚实压住。
    val key = "nebflow.delegate.freeze.autoWake.sameSessionGapMs"
    System.setProperty(key, "200")
    try
      withFx("quota-resume") { fx =>
        val parent = "refresh-parent-3"
        val eng = "delegate-refresh-eng"
        val quota = "delegate-refresh-quota"
        for
          _ <- seedFrozen(fx, eng, parent, DelegateFreeze.Reason.EngineFault)
          _ <- seedFrozen(fx, quota, parent, DelegateFreeze.Reason.CancelledByQuota)
          _ <- FrozenAutoWake.routeRefreshKick(fx.resources, None) // 首观测记锚
          _ <- switchProvider("moonshot/kimi-v5")
          // 换 provider（路由变更）⇒ 恰好额度取消的这一条入队续跑；engine-fault 不动。
          queued <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
          _ = assertEquals(queued, 1, "exactly the quota-cancelled task is queued for auto-resume")
          _ <- waitUntil(30.seconds)(stillFrozen(quota).map(!_))
          engFrozen <- stillFrozen(eng)
          _ = assert(engFrozen, "engine-fault stays frozen across the refresh (never a candidate)")
          // 续跑留痕：台账行 note 读得出「因切换 provider 自动续跑」。
          row <- fx.store.findByTaskId(quota)
          _ = assert(
            row.flatMap(_.diagnostic).exists(_.contains("auto-resume the quota-cancelled task after the route change")),
            s"the resume note must name the quota-cancelled auto-resume, got: ${row.flatMap(_.diagnostic)}"
          )
          // 防环：续跑后再次因额度被取消（同一路由指纹）⇒ 绝不重复续跑。
          _ <- DelegateFreeze.park(
            fx.resources,
            quota,
            parent,
            DelegateFreeze.Reason.CancelledByQuota,
            "cancelled by the engine: quota/budget exhausted",
            trigger = "cancelled-by-quota"
          )
          _ <- waitUntil(5.seconds)(stillFrozen(quota))
          again <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
          _ = assertEquals(again, 0, "re-cancel under the same fingerprint must not re-resume (no loop)")
          // 下一次真正的配置变更 ⇒ 恰好再续跑一次。
          _ <- switchProvider("deepseek/deepseek-v4.1")
          retry <- FrozenAutoWake.routeRefreshKick(fx.resources, None)
          _ = assertEquals(retry, 1, "a NEW route change plans exactly one more resume")
        yield ()
        end for
      }
    finally System.clearProperty(key)
  }

  // ── 4. lastError 如实落账（run-fenced 行）────────────────────────────────

  test("park: run-fenced 冻结行写入 lastError（旧盘面恒「-」的缺口收口）") {
    withFx("last-error") { fx =>
      val parent = "refresh-parent-4"
      val child = "delegate-refresh-lasterr"
      val runId = "r-refresh-lasterr"
      for
        _ <- fx.sessionStore.getOrCreateSession(parent, "refresh parent", agentName = Some("Nebula"))
        _ <- fx.store.beginRun(mkTask(child, parent), runId, rootSessionId = parent, executor = "nebflow")
        _ <- IO(
          DelegateRegistry.put(
            mkRecord(child, parent, fx.seat.toString).copy(createdAt = System.currentTimeMillis() - 60_000L)
          )
        )
        _ <- DelegateFreeze.park(
          fx.resources,
          child,
          parent,
          DelegateFreeze.Reason.LlmFailure,
          "trigger=failed-event; errorType=LlmFailed; budget_exceeded (card)",
          trigger = "failed-event",
          expectedRunId = Some(runId)
        )
        row <- fx.store.findByTaskId(child)
        _ = assertEquals(row.map(_.status), Some("frozen"))
        _ = assert(
          row.flatMap(_.lastError).exists(_.contains("[frozen:llm-failure]")),
          s"the frozen reason must land in lastError, got: ${row.flatMap(_.lastError)}"
        )
        _ = assert(
          row.flatMap(_.lastError).exists(_.contains("budget_exceeded")),
          "the raw error context is preserved in lastError"
        )
      yield ()
      end for
    }
  }

end FrozenAutoWakeRouteRefreshSpec
