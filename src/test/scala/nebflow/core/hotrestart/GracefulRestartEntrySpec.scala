package nebflow.core.hotrestart

import cats.effect.{Deferred, IO, Ref}
import cats.syntax.all.*
import munit.CatsEffectSuite
import nebflow.agent.{AgentLibrary, SharedResources}
import nebflow.core.project.ProjectRuntimeRegistry
import nebflow.core.{RateLimiter, SessionStore}
import nebflow.llm.{LlmInterface, ModelCandidate}
import nebflow.shared.{LlmHandle, PathUtil, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * 优雅重启统一门与回执的定向验收（graceful-restart-resume 实现批 B1；设计
 * `openspec/changes/graceful-restart-resume/design.md` §7 / §8 / §9）。
 *
 * 三条用例名逐字取自 `tasks.md` 的 B1 勾项（`trace.json` 以同一字面量挂账）：
 *  - GRR-1 六个调用方改道同一门：mode 由 Intent 派生，任何调用方不得自带 WaitIdle 时长
 *  - GRR-2 在途重启合并返回同一 restartId 并接上同一 outcome 信号
 *  - GRR-13 三端文案零命中 wait for running work / up to 5 minutes / up to 300 seconds
 *
 * 形态纪律：全部走注入 fake spawn（不 spawn 真实进程、不碰端口、不碰 :6138）；源码面
 * 断言直接读工作树的 `src/main/...`（sbt 的进程 cwd = 项目根）。
 */
class GracefulRestartEntrySpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 60.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-graceful-restart-entry"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot / "sessions")

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  override def beforeEach(context: munit.BeforeEach): Unit =
    HotRestart.resetForTest.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    GracefulRestart.resetForTest.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    ProjectRuntimeRegistry.clear.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    os.remove.all(tempRoot / "restart")

  override def afterEach(context: munit.AfterEach): Unit =
    HotRestart.resetForTest.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    GracefulRestart.resetForTest.unsafeRunSync()(using cats.effect.unsafe.implicits.global)
    LlmInterface.cancelAllInflight().unsafeRunSync()(using cats.effect.unsafe.implicits.global)

  // ── 基建（与 HotRestartSpec 同款最小装配：fake spawn + 秒级时序）───────────

  private def mkResources(gatewayShutdown: Deferred[IO, Unit]): IO[SharedResources] =
    for
      dispatcher <- cats.effect.std.Dispatcher.parallel[IO].allocated.map(_._1)
      rateLimiter <- RateLimiter.create()
      tracker <- nebflow.core.FileChangeTracker.create(os.pwd.toString)
      fileLocks <- nebflow.core.tools.FileLockManager.create
      thinkingRef <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
      modelOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      voiceMuted <- Ref.of[IO, Boolean](false)
    yield SharedResources(
      llm = null.asInstanceOf[LlmHandle[IO]],
      dispatcher = dispatcher,
      sessionStore = SessionStore(tempRoot / "sessions", tempRoot / "tasks"),
      projectRoot = os.pwd,
      thinkingConfigRef = thinkingRef,
      rateLimiter = rateLimiter,
      fileChangeTracker = tracker,
      contextWindow = 100_000,
      agentLibrary = new AgentLibrary(tempRoot / "agents"),
      taskStore = nebflow.core.task.FileTaskStore,
      historyArchiver = null,
      fileLockManager = fileLocks,
      sessionModelOverrides = modelOverrides,
      providerRegistry = null,
      healthMonitor = null,
      actorSystem = null,
      voiceMutedRef = voiceMuted,
      gatewayShutdown = gatewayShutdown
    )

  private def tinyTiming: HotRestart.Timing = HotRestart.Timing(
    c1GraceMs = 50,
    c2DeadlineMs = 2500,
    observeWindowMs = 100,
    drainDeadlineMs = 5000,
    waitIdlePollMs = 50,
    drainPollMs = 20,
    cooldownMs = 5000,
    healthT1SuccessorAliveHoldMs = 50,
    healthT2DoorReceiptMs = 300,
    healthT3PortServingMs = 200,
    healthT4VersionMatchMs = 100,
    healthPollMs = 10
  )

  /** Fake spawn 注入：进程存亡/destroy 记账全在测试手中（不 spawn 真实进程）。 */
  private class FakeProcess(destroyed: Ref[IO, Int]) extends HotRestart.SpawnedProcess:
    def pid: Long = 424242L
    def isAlive: IO[Boolean] = IO.pure(true)
    def destroy: IO[Unit] = destroyed.update(_ + 1)

  private def fakeSpawn: IO[HotRestartIntent => IO[Either[String, HotRestart.SpawnedProcess]]] =
    Ref.of[IO, Int](0).map(destroyed => _ => IO.pure(Right(new FakeProcess(destroyed))))

  private def intentFile: os.Path = SuccessorGate.intentPath(tempRoot)

  private def waitUntil(desc: String, timeoutMs: Long = 8000)(cond: IO[Boolean]): IO[Unit] =
    def loop: IO[Unit] = cond.flatMap(if _ then IO.unit else IO.sleep(40.millis) *> loop)
    loop
      .timeout(timeoutMs.millis)
      .handleErrorWith(_ => IO.raiseError(new AssertionError(s"timeout waiting for: $desc")))

  // ── 源码面（B1 的调用方与文案判据都落在源码上）────────────────────────

  private def mainSources: List[(String, String)] =
    os.walk(os.pwd / "src/main/scala")
      .filter(p => p.ext == "scala")
      .toList
      .map(p => (p.relativeTo(os.pwd).toString, os.read(p)))

  private def site(rel: String): String =
    os.read(rel.split('/').foldLeft(os.pwd)((acc, seg) => acc / seg))

  private val Callers: List[String] = List(
    "src/main/scala/nebflow/gateway/WsSystemHandlers.scala",
    "src/main/scala/nebflow/gateway/NeblinkRoutes.scala",
    "src/main/scala/nebflow/neblink/relay/NeblinkRelayTunnel.scala",
    "src/main/scala/nebflow/core/hotupdate/UpdateTypes.scala",
    "src/main/scala/nebflow/core/hotupdate/UpdateOrchestrator.scala",
    "src/main/scala/nebflow/cli/RestartCommand.scala"
  )

  // ── GRR-1 ────────────────────────────────────────────────────────────

  test("GRR-1 六个调用方改道同一门：mode 由 Intent 派生，任何调用方不得自带 WaitIdle 时长") {
    val updateIntent = Intent.Update(
      runId = "run-grr-1",
      targetVersion = Some("2026.12.14"),
      installPhase = InstallPhase.AfterHandover
    )
    // ① 模式纯由意图派生：只有 Manual 的显式 opt-in 才可能是 WaitIdle，且上限来自门内常量
    assertEquals(
      GracefulRestart.modeFor(Intent.Manual(waitIdle = false)),
      RestartMode.RestartNow,
      "manual restart without the opt-in flag never waits"
    )
    assertEquals(
      GracefulRestart.modeFor(Intent.Manual(waitIdle = true)),
      RestartMode.WaitIdle(GracefulRestart.ManualWaitCapMs),
      "the opt-in wait cap comes from the door, never from the caller"
    )
    assertEquals(GracefulRestart.modeFor(updateIntent), RestartMode.RestartNow, "update intent never waits")
    assertEquals(
      GracefulRestart.modeFor(Intent.Template(name = "tpl-a")),
      RestartMode.RestartNow,
      "template intent never waits"
    )
    // ② 更新请求的缺省模式 = 同一派生结果（更新链路本身不自带时长）
    val updateDefaultMode =
      nebflow.core.hotupdate
        .UpdateRequest(
          source = nebflow.core.hotupdate.UpdateSource.Settings,
          confirm = true
        )
        .mode
    assertEquals(
      updateDefaultMode,
      GracefulRestart.modeFor(
        Intent.Update(
          runId = "",
          targetVersion = None,
          installPhase = InstallPhase.AfterHandover
        )
      ),
      "the update request default mode is derived from the update intent"
    )
    // ③ 源码面：全仓唯一的 WaitIdle 构造点 = 门的 opt-in 派生（其余全是 case 模式匹配）
    val sources = mainSources
    def constructionsOf(path: String, text: String): List[(String, String)] =
      text.linesIterator
        .map(_.trim)
        .filter(l => l.contains("RestartMode.WaitIdle(") && !l.contains("case RestartMode.WaitIdle("))
        .map(l => (path, l))
        .toList
    val constructions = sources.flatMap { case (path, text) => constructionsOf(path, text) }
    assertEquals(
      constructions.map(_._1),
      List("src/main/scala/nebflow/core/hotrestart/GracefulRestart.scala"),
      s"WaitIdle must have exactly one construction site (the door's opt-in derivation), got: $constructions"
    )
    // ④ 六个调用方各自不得再自带等待时长 / 不得自选模式
    val byPath = sources.toMap
    Callers.foreach(p => assert(byPath.contains(p), s"caller source must exist: $p"))
    Callers.foreach { p =>
      assertEquals(constructionsOf(p, byPath(p)), Nil, s"caller must not construct a WaitIdle: $p")
    }
    val ws = byPath(Callers(0))
    assert(ws.contains("GracefulRestart.request("), "WS restart command must request through the door")
    assert(ws.contains("Intent.Manual("), "WS restart command must express an Intent")
    assert(!ws.contains("waitTimeoutMs"), "WS restart command must not carry a wait duration of its own")
    val types = byPath(Callers(3))
    assert(types.contains("GracefulRestart.modeFor("), "the update request default mode must derive from the intent")
    val orch = byPath(Callers(4))
    assert(orch.contains("GracefulRestart.request("), "the update orchestrator's restart leg must go through the door")
    val cli = byPath(Callers(5))
    assert(cli.contains("\"wait-idle\""), "the CLI exposes the explicit opt-in flag")
    assert(!cli.contains("\"waitIdle\" -> false"), "the CLI must not ship a hard-coded wait choice")
    assert(!cli.contains("waitTimeoutMs"), "the CLI must not carry a wait duration")
    // ⑤ 门是唯一入口：两个公开窄入口之外，只有门与既有 spec 触碰编排机器
    assert(
      site("src/main/scala/nebflow/core/hotrestart/HotRestart.scala")
        .contains("private[hotrestart] def requestRestartInternal("),
      "the orchestrator's single machine is reachable only from the door's package"
    )
  }

  // ── GRR-2 ────────────────────────────────────────────────────────────

  test("GRR-2 在途重启合并返回同一 restartId 并接上同一 outcome 信号") {
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      broadcast = (_: io.circe.Json) => IO.unit
      spawnFn <- fakeSpawn
      hr = new HotRestart(
        res,
        res,
        res.sessionStore,
        res.gatewayShutdown,
        8080,
        "0.0.0.0",
        broadcast,
        tinyTiming,
        spawnFn
      )
      first <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      second <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      accepted1 <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(first))
      receipt1 <- IO.fromEither(accepted1.leftMap(e => new AssertionError(s"first request refused: ${e.reason}")))
      // B2：本 harness 的注册表里没有活跃会话 ⇒ park 窗口立即收尾（候选集空），相位已到
      // Switching；有会话时受理那一刻是 Yielding（GRR-6 / RestartParkWindowSpec 验）。
      _ = assertEquals(receipt1.phase, RestartPhase.Switching, "no live session ⇒ the park window closes at once")
      // 在途期的第二个请求（不同意图）：同一 restartId、不新起编排、且绝不回「已完成」
      accepted2 <- GracefulRestart.request(
        hr,
        Intent.Update(
          runId = "run-merged",
          targetVersion = Some("2026.12.14"),
          installPhase = InstallPhase.AfterHandover
        ),
        Some(second)
      )
      receipt2 <- IO.fromEither(accepted2.leftMap(e => new AssertionError(s"merged request refused: ${e.reason}")))
      _ = assertEquals(receipt2.restartId, receipt1.restartId, "a merge must observe the same restartId")
      _ = assertNotEquals(receipt2.phase, RestartPhase.HandedOver, "a merge is never reported as a completed restart")
      // 同一条 outcome 信号：C2 超时中止后两个观察者拿到同一结果
      result1 <- first.get.timeout(20.seconds)
      result2 <- second.get.timeout(20.seconds)
      _ = assertEquals(result2, result1, "both observers must see the same outcome")
      _ = assert(result1.isLeft, s"the C2 timeout must abort, got: $result1")
      kind = result1.left.toOption.map(_.kind)
      _ = assertEquals(kind, Some(HotRestart.FailureKind.Aborted), "an aborted chain is typed as aborted")
      // 中止后门的占位已释放：下一次请求拿到新 id（不并进已经死掉的那一次）
      third <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      accepted3 <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(third))
      receipt3 <- IO.fromEither(accepted3.leftMap(e => new AssertionError(s"third request refused: ${e.reason}")))
      _ = assertNotEquals(receipt3.restartId, receipt1.restartId, "an abort releases the door's slot")
      // 负控（NotObserved）：直接路径已在途且无可观测信号 ⇒ 合并如实记名，不冒充完成
      _ <- third.get.timeout(20.seconds)
      direct <- hr.requestRestart("direct-path", RestartMode.RestartNow)
      _ = assertEquals(direct, Right(()), "the direct-path request claims the orchestrator")
      fourth <- Deferred[IO, Either[HotRestart.HandoverFailure, Unit]]
      notObserved <- GracefulRestart.request(hr, Intent.Manual(waitIdle = false), Some(fourth))
      err <- IO.fromOption(notObserved.left.toOption)(
        new AssertionError(s"merging into an unobservable in-flight restart must not yield a receipt: $notObserved")
      )
      _ = assertEquals(err.kind, HotRestart.FailureKind.NotObserved, "the unobservable merge is typed as not-observed")
      _ <- IO(os.exists(intentFile)).map(exists => assert(exists, "the accepted chain wrote its intent file"))
      // 直接路径起的那条链没有观察者，也必须由**本用例**等到终态再放手：它的中止尾巴
      // （`inProgressRef.set(false)` 等进程内全局写）否则会落进后续用例/后续套件的断言
      // 之间（#4880：B2 的 GRR-6 被上一条链的 `inProgressRef.set(false)` 撞车）。
      _ <- waitUntil("direct-path chain settles (abort releases the claim)", timeoutMs = 15000) {
        for
          claim <- HotRestart.inProgressRef.get
          draining <- HotRestart.isDraining
          phase <- SuccessorGate.readIntent(intentFile).map(_.map(_.phase))
        yield !claim && !draining && phase == Some("failed")
      }
    yield ()
  }

  // ── GRR-13 ───────────────────────────────────────────────────────────

  test("GRR-13 三端文案零命中 wait for running work / up to 5 minutes / up to 300 seconds") {
    val surfaces = List(
      "src/main/scala/nebflow/core/hotrestart/HotRestart.scala",
      "src/main/scala/nebflow/core/hotrestart/GracefulRestart.scala",
      "src/main/scala/nebflow/gateway/WsSystemHandlers.scala",
      "src/main/scala/nebflow/cli/RestartCommand.scala",
      "src/main/resources/web/js/locales/zh-CN.js",
      "src/main/resources/web/js/locales/en.js"
    ).map(rel => (rel, site(rel)))
    val banned = List(
      "wait for running work",
      "up to 5 minutes",
      "up to 300 seconds",
      "waiting for in-flight work",
      "等任务结束",
      "等待当前工作完成",
      "最多 5 分钟",
      "最长 300 秒"
    )
    surfaces.foreach { case (path, text) =>
      val lower = text.toLowerCase
      banned.foreach(phrase => assert(!lower.contains(phrase.toLowerCase), s"deleted phrasing found in $path: $phrase"))
    }
    // 三面新句（此刻为真）：确认面的事实句 + 两段进度（帧名不变，只换文案）。
    // 契约反转（B2）：确认面与进度句里出现 **park 承诺**是 B2 的交付物——B1 里那句
    // 「the gateway restarts in place and work still running continues after the restart」
    // 已被设计 §9 的表里那句替换（同一事实 + 让出方式），故此处断言新句。
    val ws = surfaces.collectFirst { case (p, t) if p.endsWith("WsSystemHandlers.scala") => t }.getOrElse(fail("ws"))
    assert(
      ws.contains("running tasks are not interrupted: they yield at their next tool boundary"),
      "the confirmation face must promise the tool-boundary yield and the continuation"
    )
    assert(
      ws.contains("and continue after the restart"),
      "the confirmation face must still state that running tasks continue after the restart"
    )
    val hot = surfaces.collectFirst { case (p, t) if p.endsWith("HotRestart.scala") => t }.getOrElse(fail("hot"))
    assert(
      hot.contains("parking sessions at their next tool boundary (up to"),
      "the park frame copy (server side) names the yield and the bounded window"
    )
    assert(hot.contains("\"spawning\", \"switching to the new instance\""), "spawning frame copy")
    assert(hot.contains("the new instance is ready — re-attaching tasks"), "handing-over frame copy")
    assert(hot.contains("statusFrame(\"spawning\""), "the spawning frame NAME stays (frontend contract)")
    assert(hot.contains("\"handing-over\","), "the handing-over frame NAME stays (frontend contract)")
    // 前端 locale 面：本批**不新增键**（重启 UI 已按 2026-11-06 作者令退役，零消费的键
    // 即死文案——它由 feat/base 的 check-dead-copy-keys 门判定），故这里只做零命中守卫。
    assert(
      !surfaces.exists { case (p, t) => p.contains("/locales/") && t.contains("'restart.") },
      "no new dead locale keys"
    )
  }

  // ── GRR-16（台账 #5856 第一批，2026-12-22）：UpdateCoordinator 重启接缝改走统一门 ──
  // 缺口实锚：`UpdateCoordinator.RestartSeam.existing` 原走 `HotRestart` 窄入口
  // （`parkWindowMs=None` = 无 park 相位）——换包重启把在跑 delegate 回合硬杀在半途。
  // 本批改道统一门（与 UpdateOrchestrator 的重启腿同型）。本用例钉「接缝确实从门进」：
  // 门禁用态返回 Left(Disabled)（窄入口同样会禁用拒，故再钉回执读数与三态映射形状）。

  test("GRR-16a 协调器重启接缝走统一门：门禁用态映射为 Refused(disabled)，回执形状零破坏") {
    for
      shutdownD <- Deferred[IO, Unit]
      res <- mkResources(shutdownD)
      broadcast = (_: io.circe.Json) => IO.unit
      spawnFn <- fakeSpawn
      hr = new HotRestart(
        res,
        res,
        res.sessionStore,
        res.gatewayShutdown,
        8080,
        "0.0.0.0",
        broadcast,
        tinyTiming,
        spawnFn
      )
      _ <- IO(System.setProperty("nebflow.hotRestart.enabled", "false"))
      seam = nebflow.core.hotupdate.UpdateCoordinator.RestartSeam.existing(Some(hr))
      outcome <- seam("run-5856", Some("9.9.9"))
      _ <- IO(System.clearProperty("nebflow.hotRestart.enabled"))
    yield outcome match
      case nebflow.core.hotupdate.UpdateCoordinator.RestartOutcome.Refused(kind, detail) =>
        assertEquals(kind, "disabled", s"refusal kind (detail=$detail)")
        assert(detail.contains("hot restart is disabled"), "gate's disabled refusal text")
      case other => fail(s"expected Refused, got $other")
  }

  test("GRR-16b 接缝未装配 / 显式 Unavailable：三态不变，新签名下语义零漂移") {
    for
      unavailable <- nebflow.core.hotupdate.UpdateCoordinator.RestartSeam
        .Unavailable("run-x", None)
      noneWired <- nebflow.core.hotupdate.UpdateCoordinator.RestartSeam
        .existing(None)("run-x", Some("1.2.3"))
    yield
      assertEquals(
        unavailable,
        nebflow.core.hotupdate.UpdateCoordinator.RestartOutcome
          .Unavailable("no restart seam wired in this instance")
      )
      assertEquals(
        noneWired,
        nebflow.core.hotupdate.UpdateCoordinator.RestartOutcome
          .Unavailable("hot-restart orchestrator is unavailable in this instance")
      )
  }

end GracefulRestartEntrySpec
