package nebflow.cli

import cats.effect.{ExitCode, IO}
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.gateway.GatewayConfig
import nebflow.shared.PathUtil

/**
 * `stand restart` (phase 2 daemon plan §3.4; 台账 #916 2026-10-26 detached
 * apply 重地基). THREE faces:
 *
 *  - '''hot (--hot)''': the in-place hot-restart face (热重启恢复批 2026-11-30) —
 *    asks the RUNNING gateway to restart itself (POST /api/command → the WS
 *    restart handler's same orchestrator, RestartNow mode): no stop, the
 *    successor is spawned and takes over the port; in-flight sessions resume
 *    on the new instance (F5 background tasks that cannot survive a restart
 *    are named and refuse). Needs a live gateway — without one there is
 *    nothing to hand over, use the cold face.
 *  - '''detached (default)''': the apply phase (stop→start→health) is executed
 *    by an OS-managed one-shot job (macOS launchd agent / Windows scheduled
 *    task — [[DetachedApply]]), not by this process. The CLI only REGISTERS
 *    the job and returns. Rationale is today's Mac incident (12:06): a
 *    restart issued from inside the dying engine's own process tree died with
 *    it — the start leg never ran and left zero artifacts. An OS-managed job
 *    survives every invocation form (ssh / console / daemon / engine tree).
 *    The apply script logs to `<dataRoot>/logs/apply-restart.log` and records
 *    state phases in `<dataRoot>/apply/state.json` — never unobserved again.
 *  - '''inline (--inline)''': the legacy face — stop, then daemon start from
 *    THIS process (spec-driven; kept for callers that script around the old
 *    synchronous confirmation line).
 *
 * The engine-side successor handoff (`--succeed` / SuccessorGate) is driven
 * by the hot face; this command never passes that flag itself.
 */
object RestartCommand extends CliCommand:
  def name = "restart"

  def description =
    "Restart the Gateway: --hot asks the running instance to hot-restart in place (sessions resume); " +
      "otherwise stop-and-start via the OS-detached apply job"
  def subcommands = List(RestartRun)
  def examples = List("stand restart", "stand restart --hot", "stand restart --inline", "stand restart --force")

  private object RestartRun extends CliSubcommand:
    def name = "run"

    def description =
      "Hot-restart a running gateway (--hot) or stop then start it (default apply is OS-detached)"

    def params = List(
      CliParam(
        "hot",
        None,
        "Hot-restart face: the RUNNING gateway spawns its successor and hands the port over; " +
          "in-flight sessions resume automatically (needs a live gateway)",
        isFlag = true
      ),
      CliParam(
        "wait-idle",
        None,
        "Explicit opt-in: queue the hot restart until the engine is idle (default = restart now, " +
          "in-flight sessions resume after boot; the wait cap is the engine's, never this flag's)",
        isFlag = true
      ),
      CliParam("force", None, "Skip the stop ownership gate (identity and dev-host gates always apply)", isFlag = true),
      CliParam("tree", None, "Stop the whole sbt-managed process chain before starting", isFlag = true),
      CliParam(
        "inline",
        None,
        "Legacy inline face: stop and start inside this process instead of the OS-detached apply job",
        isFlag = true
      )
    )

    def run(ctx: CliContext): IO[CliResult] =
      if ctx.args.get("hot").contains("true") then
        runHot(ctx.client, waitIdle = ctx.args.get("wait-idle").contains("true"))
      else
        val opts = ProcessManager.StopOptions(
          force = ctx.args.get("force").contains("true"),
          tree = ctx.args.get("tree").contains("true")
        )
        if ctx.args.get("inline").contains("true") then
          runRestart(opts, launch = (h, p, nb) => DaemonSpawn.launch(h, p, nb))
        else if opts.force || opts.tree then
          IO.pure(
            CliResult.Error(
              "--force/--tree belong to the inline face (--inline); the detached apply stop leg always runs the launcher's hardened stop",
              1
            )
          )
        else runDetached(opts)

  end RestartRun

  /**
   * `--hot` face（热重启恢复批 2026-11-30；graceful-restart-resume B1 起改道统一门）：对
   * **运行中**网关发就地热重启命令（POST /api/command → WS restart handler →
   * `GracefulRestart.request(Intent.Manual(waitIdle))`）。缺省 = 直接重启，在飞会话由恢复
   * 面在 boot 后接回；`--wait-idle` 是**显式 opt-in**（命令面不自带等待时长，上限由门的
   * `Intent` 派生）。无活网关 ⇒ 报错指冷面：热重启需要一个活实例来完成 spawn/让渡。
   */
  private[cli] def runHot(client: Option[GatewayClient], waitIdle: Boolean = false): IO[CliResult] =
    client match
      case None =>
        IO.pure(
          CliResult.Error(
            "hot restart needs a running gateway — none reachable (no live pid/port). " +
              "Use the cold face instead: stand restart",
            1
          )
        )
      case Some(client) =>
        val payload =
          if waitIdle then Json.obj("type" -> "restart".asJson, "confirm" -> true.asJson, "waitIdle" -> true.asJson)
          else Json.obj("type" -> "restart".asJson, "confirm" -> true.asJson)
        client
          .command(payload)
          .map { resp =>
            val ok = resp.hcursor.downField("ok").as[Boolean].getOrElse(false)
            if ok then
              val base = resp.hcursor
                .downField("message")
                .as[String]
                .toOption
                .getOrElse(
                  "hot restart underway — the gateway restarts in place; in-flight sessions resume automatically"
                )
              // 回执读数（B2）：park 窗口结束时到了安全点的会话数与仍在跑的会话数——CLI
              // 是这条回执的**真实消费点**（不是「正在等待」式的占位句）。
              val parked = resp.hcursor.downField("parked").as[List[String]].getOrElse(Nil).size
              val unparked = resp.hcursor.downField("unparked").as[List[String]].getOrElse(Nil).size
              CliResult.text(s"$base (parked $parked session(s); $unparked still running when the window closed)")
            else CliResult.Error(resp.hcursor.downField("error").as[String].getOrElse("hot restart refused"), 1)
          }
          // 非 2xx（网关拒绝/旧版本无此命令面）→ 真错误非零退出（A1 教训同款）
          .handleErrorWith(e => IO.pure(CliResult.Error(s"hot restart failed: ${e.getMessage}", 1)))

  /**
   * Orchestration core of the INLINE face (spec-driven): `launch` injectable
   * so the spec can assert "refused stop ⇒ zero spawns" without any real
   * process.
   */
  private[cli] def runRestart(
    opts: ProcessManager.StopOptions,
    deps: ProcessManager.StopDeps = ProcessManager.StopDeps(),
    launch: (os.Path, Int, Boolean) => IO[ExitCode] = (h, p, nb) => DaemonSpawn.launch(h, p, nb),
    // 前置校验（事故修复 P0-3，2026-12-16）：任何停机信号发出之前先验候选包能独立
    // 起来；校验不过 ⇒ 零 stopHardened、零 spawn，旧实例继续服务。
    precheck: () => IO[Either[String, String]] = () =>
      InstanceOwnership.resolveIO().flatMap {
        case Left(err) => IO.pure(Left(err))
        case Right(inst) =>
          InstanceOwnership.logWarnings(PathUtil.dataRoot, inst.warnings) *>
            UpgradePrecheck.precheckInstalledForRestart(PathUtil.dataRoot, Some(inst.port))
      },
    resolveInstance: IO[Either[String, nebflow.shared.InstanceRegistration.Resolved]] = InstanceOwnership.resolveIO()
  ): IO[CliResult] =
    precheck().flatMap {
      case Left(err) =>
        IO.pure(
          CliResult.Error(
            s"restart refused — candidate precheck failed: $err\n  the running instance was NOT stopped and keeps serving; zero signal sent",
            1
          )
        )
      case Right(_) =>
        ProcessManager.stopHardened(opts, deps).flatMap {
          case ProcessManager.StopOutcome.NotRunning =>
            startFresh(launch, resolveInstance)
          case ProcessManager.StopOutcome.Stopped(_) =>
            startFresh(launch, resolveInstance)
          case ProcessManager.StopOutcome.Refused(reason) =>
            IO.pure(CliResult.Error(s"restart refused — not starting: $reason", 1))
          case ProcessManager.StopOutcome.Failed(reason) =>
            IO.pure(CliResult.Error(s"restart failed during stop — not starting: $reason", 1))
        }
    }

  private def startFresh(
    launch: (os.Path, Int, Boolean) => IO[ExitCode],
    resolveInstance: IO[Either[String, nebflow.shared.InstanceRegistration.Resolved]] = InstanceOwnership.resolveIO()
  ): IO[CliResult] =
    resolveInstance
      .flatMap {
        case Left(err) => IO.pure(CliResult.Error(err, 1))
        case Right(inst) =>
          InstanceOwnership.logWarnings(PathUtil.dataRoot, inst.warnings) *>
            launch(PathUtil.dataRoot, inst.port, GatewayConfig.noBrowser)
              .map(ec => CliResult.Exit(ec.code, ""))
      }
      // 隔离实例误伤批 2026-11-04 §2：这个 home 没有自己的端口声明 ⇒ 绝不起实例
      // （更不会去抢品牌缺省口）。翻成一行人话 + 非零退出，而不是抛栈。
      .handleErrorWith {
        case e: nebflow.shared.PortRefusal => IO.pure(CliResult.Error(e.getMessage, 1))
        case e => IO.raiseError(e)
      }

  // ── detached face（#916）：注册 OS 托管 apply，CLI 立即返回 ─────────────

  /**
   * Registering decision (all pre-checks BEFORE any registration — a refused
   * restart registers nothing):
   *   1. gateway NOT running (no live pid, port free) → plain daemon start
   *      inline (nothing to hand over; the start cannot race a dying engine).
   *   2. port held by a FOREIGN process → refuse now (the apply stop leg would
   *      only time out against it — fail at the registration gate instead).
   *   3. gateway running (pid alive and/or our listener on the port) →
   *      register the detached apply job (stop→start→health with logging).
   */
  private[cli] def runDetached(
    opts: ProcessManager.StopOptions,
    register: DetachedApply.Plan => IO[Either[String, String]] = p => DetachedApply.register(p),
    launch: (os.Path, Int, Boolean) => IO[ExitCode] = (h, p, nb) => DaemonSpawn.launch(h, p, nb),
    // 前置校验（事故修复 P0-3，2026-12-16）：注册停旧/起新的 OS 作业之前先验候选包
    // 能独立起来；校验不过 ⇒ 零注册（不停旧、不落守护暂停旗标）。
    precheck: DetachedApply.Plan => IO[Either[String, String]] = p => UpgradePrecheck.precheckRestartCandidate(p),
    resolveInstance: IO[Either[String, nebflow.shared.InstanceRegistration.Resolved]] = InstanceOwnership.resolveIO()
  ): IO[CliResult] =
    resolveInstance.flatMap {
      case Left(err) => IO.pure(CliResult.Error(s"restart refused — $err", 1))
      case Right(inst) =>
        InstanceOwnership.logWarnings(PathUtil.dataRoot, inst.warnings) *>
          registerWithResolved(opts, inst, register, launch, precheck, resolveInstance)
    }

  private def registerWithResolved(
    opts: ProcessManager.StopOptions,
    inst: nebflow.shared.InstanceRegistration.Resolved,
    register: DetachedApply.Plan => IO[Either[String, String]],
    launch: (os.Path, Int, Boolean) => IO[ExitCode],
    precheck: DetachedApply.Plan => IO[Either[String, String]],
    resolveInstance: IO[Either[String, nebflow.shared.InstanceRegistration.Resolved]]
  ): IO[CliResult] =
    val pidOpt = inst.pid
    val port = inst.port
    val pidAlive = pidOpt.isDefined
    // 隔离实例误伤批 2026-11-04 §2：这个口若被**另一个 home 的活实例**占着，
    // 注册 detached apply 就等于把「别人的实例」写进 stop 腿 —— 注册前就拒绝，
    // 零信号、零注册（显式 --takeover 也不会经 détached 面生效，见 Main 的端口门）。
    val otherHome = IO.blocking(SingleInstanceGuard.occupantHomeOf(port, PathUtil.dataRoot.toString))
    otherHome.flatMap {
      case Some((pid, home)) =>
        IO.pure(
          CliResult.Error(
            s"restart refused — port $port is held by an instance of ANOTHER home ($home, pid $pid); " +
              s"this instance roots at ${PathUtil.dataRoot}. Different data roots are different instances: " +
              "not registering any apply job, zero signal sent. Stop it from its own home, or pick another port.",
            1
          )
        )
      case None =>
        registerOrStart(port, pidAlive, pidOpt, register, launch, precheck, resolveInstance = IO.pure(Right(inst)))
    }

  private[cli] def registerOrStart(
    port: Int,
    pidAlive: Boolean,
    pidOpt: Option[Long],
    register: DetachedApply.Plan => IO[Either[String, String]],
    launch: (os.Path, Int, Boolean) => IO[ExitCode],
    precheck: DetachedApply.Plan => IO[Either[String, String]],
    planOf: (Int, Option[Long]) => Either[String, DetachedApply.Plan] = (p, pid) =>
      DetachedApply.defaultPlan(DetachedApply.Kind.Restart, p, None, pid),
    resolveInstance: IO[Either[String, nebflow.shared.InstanceRegistration.Resolved]] = InstanceOwnership.resolveIO()
  ): IO[CliResult] =
    val portProbe = IO.blocking(SingleInstanceGuard.checkPortBlocking("127.0.0.1", port))
    val anyListener = IO.blocking(SingleInstanceGuard.connectProbeAccepted(port))
    (portProbe, anyListener)
      .mapN((ours, anyListener) => (pidAlive, ours, anyListener))
      .flatMap {
        case (false, None, false) =>
          // 1. nothing running → start inline (no apply machinery needed)
          startFresh(launch, resolveInstance)
        case (_, None, true) =>
          IO.pure(
            CliResult.Error(
              s"restart refused — port $port is held by a non-stand process (the detached apply would only time out against it)",
              1
            )
          )
        case (_, _, _) =>
          // 2/3. our gateway (pid alive and/or identity probe) → detached apply
          IO.blocking(planOf(port, pidOpt)).flatMap {
            case Left(err) => IO.pure(CliResult.Error(s"restart not registered: $err", 1))
            case Right(plan) =>
              precheck(plan).flatMap {
                case Left(err) =>
                  IO.pure(
                    CliResult.Error(
                      s"restart refused — candidate precheck failed: $err\n  the running instance (pid ${pidOpt.getOrElse(-1L)}) was NOT stopped and keeps serving; no apply job was registered",
                      1
                    )
                  )
                case Right(_) =>
                  register(plan).map {
                    case Left(err) => CliResult.Error(s"restart not registered: $err", 1)
                    case Right(msg) =>
                      CliResult.text(
                        msg +
                          s"\n  the running instance (pid ${pidOpt.getOrElse(-1L)}) will be stopped by the OS-managed job;" +
                          "\n  progress: tail the log above — this command returns before the restart completes"
                      )
                  }
              }
          }
      }
  end registerOrStart

end RestartCommand
