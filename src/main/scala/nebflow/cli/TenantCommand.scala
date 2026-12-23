package nebflow.cli

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.GuardPlan
import nebflow.core.root.{AccountProfile, AccountRoot, DeviceLedger, RootLadder}
import nebflow.core.tenant.{TenantEntry, TenantRegistry}
import nebflow.shared.{Branding, InstanceScope, PathUtil}

import java.time.Instant

/**
 * `stand tenant <subcommand>` — 多租户登记表与并行启停（多租户阶段 1 B2 批，
 * 2026-12-23；项 2/3/4，裁定 1/2/11；全离线本机编排，零网关依赖）：
 *
 *  - `add <name> [--root <abs>] [--port <N>] [--autostart]`：登记一条租户。
 *    缺 `--root` = 账号档租户（`accounts/<dirNameOf(name)>`，建 0700 目录并播
 *    `profile.json` 种子——登录后被真实档案原位覆盖）；给 `--root` = 阶段 0 形态，
 *    **任意绝对路径**原样登记（裁定 11，不迁入 accounts/）。端口 = [6141,6199]
 *    最小空闲（占用集合含两个品牌缺省口与各租户根 `stand.json` 的 `port` 键），
 *    并把 `port` + `host: 127.0.0.1`（B7 迁移写法）写进租户根 `stand.json`。
 *  - `list [--json]` / `remove <name>`：登记表读面 / 删行（端口即时回收；
 *    租户根数据与 `stand.json` 键原样保留 —— 回滚口径）。
 *  - `start <name>`：按登记的 root/port 拉起子进程（复用 [[DaemonSpawn.launch]]，
 *    即 `stand start` 同一条 spawn + readiness 链；`--no-browser` 恒定，并行的
 *    租户不该抢焦点）。给子进程注入 `<PREFIX>_TENANT_HOST_ROOT`（宿主机器根），
 *    供 EnrollGuard 白名单（[[nebflow.neblink.identity.EnrollGuard]]）在 stage-0
 *    形态（机器根 = 自身，读不到宿主登记表）下找到宿主登记表；账号档租户的子进程
 *    靠 P0 归一化天然能读到，提示无害。预写 `.pid.meta` 落**子进程自己的根**
 *    （[[PidMeta.writeFreshForAt]]）。
 *  - `stop <name>`：台账式停机 —— 读租户根 `.pid`，复用 [[InstanceScope.proveHome]]
 *    / [[InstanceScope.homeRefusal]]（fail-closed）+ 宿主进程树防自杀闸
 *    （[[ProcessManager.hostedSelfRefusal]]），归属证明不过 ⇒ 零信号。
 *  - `set-host <name> <host>`：登记表与租户根 `stand.json` 同步改 `host` 键
 *    （默认回环 ⇒ 需要对外暴露的租户手工放开，B7 冲突 2b）。
 */
object TenantCommand extends CliCommand:
  def name = "tenant"
  def description = "Register and run parallel tenant instances (add/list/remove/start/stop/set-host)"
  def subcommands = List(TenantAdd, TenantList, TenantRemove, TenantStart, TenantStop, TenantSetHost)

  def examples = List(
    "stand tenant add second-account",
    "stand tenant add work --root D:\\roots\\work",
    "stand tenant list",
    "stand tenant start work",
    "stand tenant stop work",
    "stand tenant set-host work 0.0.0.0",
    "stand tenant remove work"
  )

  // ── add ──────────────────────────────────────────────────────────────────

  private[cli] object TenantAdd extends CliSubcommand:
    def name = "add"

    def description =
      "Register a tenant: allocates a port (6141-6199 min-free) and writes port/host into the tenant root's stand.json"

    def params = List(
      CliParam(
        "root",
        None,
        "Register an arbitrary absolute path as the tenant root (stage-0 form); default = accounts/<dir>"
      ),
      CliParam("port", None, "Explicit port (conflict-checked; brand defaults 6138/6140 are reserved)"),
      CliParam(
        "autostart",
        None,
        "Declare autostart for this tenant (slot wiring lands with the autostart batch)",
        isFlag = true
      ),
      CliParam("json", None, "Output result as JSON", isFlag = true)
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val name = ctx.positionalArgs.headOption.map(_.trim).getOrElse("")
      if name.isEmpty then CliResult.error("usage: stand tenant add <name> [--root <abs>] [--port <N>]")
      else
        val machineRoot = PathUtil.machineRoot
        val explicitRoot = ctx.args.get("root").map(_.trim).filter(_.nonEmpty)
        val prep: Either[String, (os.Path, String)] = explicitRoot match
          case Some(raw) =>
            val p = os.Path(raw, os.pwd)
            if InstanceScope.samePath(p.toString, machineRoot.toString) then
              Left("refusing to register the machine root itself as a tenant (it is the host, not a tenant)")
            else if InstanceScope.samePath(p.toString, PathUtil.dataRoot.toString) then
              Left(
                "refusing to register the current effective root as a tenant (the active tenant keeps 6138 and is not registered)"
              )
            else
              os.makeDir.all(p)
              Right((p, ""))
          case None =>
            val dir = AccountRoot.dirNameOf(name)
            val root = AccountRoot.ensureAccountDir(machineRoot, name)
            // profile 种子只播缺席（登录后被真实档案原位覆盖，绝不覆盖已有档案）。
            if !AccountRoot.isAccountRoot(root) then
              AccountRoot.writeProfile(root, AccountProfile(name, "", Instant.now().toString, None))
            Right((root, dir))
        prep match
          case Left(err) => CliResult.error(err)
          case Right((root, dir)) =>
            val explicitPort = ctx.args.get("port").flatMap(_.trim.toIntOption)
            TenantRegistry.add(
              machineRoot,
              name,
              dir,
              root,
              ctx.args.get("autostart").contains("true"),
              explicitPort
            ) match
              case Left(err) => CliResult.error(err)
              case Right(entry) =>
                if ctx.json || ctx.args.get("json").contains("true") then
                  CliResult.Json(
                    Json.obj(
                      "name" -> entry.name.asJson,
                      "dir" -> entry.dir.asJson,
                      "root" -> entry.root.asJson,
                      "port" -> entry.port.asJson,
                      "host" -> entry.host.asJson,
                      "autostart" -> entry.autostart.asJson
                    )
                  )
                else
                  CliResult.text(
                    s"tenant '${entry.name}' registered — root ${entry.root}, port ${entry.port}, host ${entry.host}",
                    s"start it with: stand tenant start ${entry.name} (gateway binds ${entry.host}:${entry.port})"
                  )
    }
  end TenantAdd

  // ── list ─────────────────────────────────────────────────────────────────

  private[cli] object TenantList extends CliSubcommand:
    def name = "list"
    def description = "List registered tenants (name, root, port, host)"
    def params = List(CliParam("json", None, "Output result as JSON", isFlag = true))

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val tenants = TenantRegistry.list(PathUtil.machineRoot)
      if ctx.json || ctx.args.get("json").contains("true") then
        CliResult.Json(
          Json.obj(
            "tenants" -> tenants
              .map(t =>
                Json.obj(
                  "name" -> t.name.asJson,
                  "dir" -> t.dir.asJson,
                  "root" -> t.root.asJson,
                  "port" -> t.port.asJson,
                  "host" -> t.host.asJson,
                  "autostart" -> t.autostart.asJson
                )
              )
              .asJson
          )
        )
      else if tenants.isEmpty then
        CliResult.text("no tenants registered (the active/default root keeps 6138; `stand tenant add` registers one)")
      else
        CliResult.Text(
          List(s"${tenants.size} tenant(s) registered:") ++
            tenants.map(t =>
              s"  ${t.name.padTo(20, ' ')} port ${t.port.toString.padTo(5, ' ')} host ${t.host.padTo(12, ' ')} root ${t.root}"
            )
        )
    }
  end TenantList

  // ── remove ───────────────────────────────────────────────────────────────

  private[cli] object TenantRemove extends CliSubcommand:
    def name = "remove"
    def description = "Remove a tenant's registration (port is reclaimed at once; the tenant root's data is untouched)"
    def params = Nil

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val name = ctx.positionalArgs.headOption.map(_.trim).getOrElse("")
      if name.isEmpty then CliResult.error("usage: stand tenant remove <name>")
      else
        TenantRegistry.remove(PathUtil.machineRoot, name) match
          case Left(err) => CliResult.error(err)
          case Right(()) =>
            CliResult.text(
              s"tenant '$name' removed from the registry — its port is free again.",
              "The tenant root's data and stand.json keys are untouched (delete them by hand if you want a full teardown)."
            )
    }
  end TenantRemove

  // ── start ────────────────────────────────────────────────────────────────

  private[cli] object TenantStart extends CliSubcommand:
    def name = "start"
    def description = "Start a registered tenant instance (same spawn/readiness chain as `stand start`, --no-browser)"
    def params = Nil

    /** 子进程 env 提示（纯函数，spec 直测）：宿主机器根 → `<PREFIX>_TENANT_HOST_ROOT`。 */
    private[cli] def childEnv(hostMachineRoot: os.Path): Map[String, String] =
      Map(s"${Branding.envPrefix}_${TenantRegistry.HostRootEnvSuffix}" -> hostMachineRoot.toString)

    def run(ctx: CliContext): IO[CliResult] =
      val name = ctx.positionalArgs.headOption.map(_.trim).getOrElse("")
      if name.isEmpty then IO.pure(CliResult.error("usage: stand tenant start <name>"))
      else
        IO.blocking(TenantRegistry.find(PathUtil.machineRoot, name)).flatMap {
          case None =>
            IO.pure(CliResult.error(s"tenant '$name' is not registered — run 'stand tenant add' first"))
          case Some(entry) =>
            val root = os.Path(entry.root, os.pwd)
            if !os.isDir(root) then
              IO.pure(CliResult.error(s"tenant root ${entry.root} does not exist — re-add the tenant with a live path"))
            else
              DaemonSpawn
                .launch(root, entry.port, noBrowser = true, extraEnv = childEnv(PathUtil.machineRoot))
                .map {
                  case cats.effect.ExitCode.Success => CliResult.ok
                  case code =>
                    CliResult.Error(
                      s"tenant '${entry.name}' did not become ready (exit ${code.code}) — see ${root / "logs" / "daemon.out"}",
                      code.code.toInt
                    )
                }
        }
  end TenantStart

  // ── stop ─────────────────────────────────────────────────────────────────

  private[cli] object TenantStop extends CliSubcommand:
    def name = "stop"
    def description = "Stop a registered tenant instance (ledger pid + home proof, fail-closed; zero signal on refusal)"
    def params = Nil

    def run(ctx: CliContext): IO[CliResult] =
      val name = ctx.positionalArgs.headOption.map(_.trim).getOrElse("")
      if name.isEmpty then IO.pure(CliResult.error("usage: stand tenant stop <name>"))
      else
        IO.blocking(TenantRegistry.find(PathUtil.machineRoot, name)).flatMap {
          case None => IO.pure(CliResult.error(s"tenant '$name' is not registered"))
          case Some(entry) => stopEntry(entry)
        }
  end TenantStop

  /**
   * 台账式停机核（spec 直测 NotRunning 臂）：pid 来源 = 租户根自己的 `.pid` 台账
   * （P0 起按有效根落盘，`tenant start` 的子进程 boot 写在租户根）。归属证明复用
   * [[InstanceScope.proveHome]] / [[InstanceScope.homeRefusal]]（fail-closed），
   * 顺序与 `stopHardened` 一致：外人命令行先拒 → home 证明 → 宿主进程树防自杀闸。
   */
  private[cli] def stopEntry(entry: TenantEntry): IO[CliResult] = IO.blocking {
    val root = os.Path(entry.root, os.pwd)
    val ledgerPid = DeviceLedger.readPid(root)
    ledgerPid match
      case None =>
        CliResult.error(
          s"no .pid ledger at ${DeviceLedger.pidPath(root)} — tenant '${entry.name}' is not running " +
            "(or was started outside `stand tenant`); nothing signaled"
        )
      case Some(pid) =>
        if !ProcessManager.isRunning(pid) then
          // 死账：幂等清账（与 stopHardened 的 CleanableStale 同语义），仍是成功面。
          cleanupLedger(root)
          CliResult.text(s"tenant '${entry.name}': recorded pid $pid is not running — ledger cleaned")
        else
          val cmd = ProcessManager.readCommandLine(pid)
          def refuse(reason: String): CliResult =
            CliResult.error(s"tenant '${entry.name}' stop refused, zero signal sent: $reason")
          cmd match
            case Some(c) if !nebflow.gateway.StaleProcessGuard.isNebflowCommandLine(c) =>
              refuse(s"pid $pid is not a verified ${Branding.productName} process")
            case _ =>
              val proof = InstanceScope.proveHome(cmd, pid, root.toString, ledgerPid)
              val refusal = InstanceScope
                .homeRefusal(proof, root.toString, failClosedWhenUnknown = true)
                .orElse(ProcessManager.hostedSelfRefusal(List(pid), ProcessManager.currentHostedAncestors()))
              refusal match
                case Some(reason) => refuse(reason)
                case None =>
                  nebflow.core.RestartNotice.writeShutdownMarker(root, "cli-stop", "tenant-stop")
                  GuardPlan.touchPauseFlag(root)
                  destroyGracefully(pid)
                  cleanupLedger(root)
                  CliResult.text(s"tenant '${entry.name}' stopped (pid $pid, root $root)")
  }
  end stopEntry

  /** 温和销毁：destroy → 等至多 5s → destroyForcibly（与 StopDeps 默认链同形）。 */
  private def destroyGracefully(pid: Long): Unit =
    java.lang.ProcessHandle.of(pid).ifPresent { ph =>
      ph.destroy()
      val deadline = System.currentTimeMillis() + 5_000L
      while ph.isAlive && System.currentTimeMillis() < deadline do Thread.sleep(100)
      if ph.isAlive then ph.destroyForcibly()
    }

  private def cleanupLedger(root: os.Path): Unit =
    try
      val pidPath = DeviceLedger.pidPath(root)
      val metaPath = DeviceLedger.metaPath(root)
      if os.exists(pidPath) then os.remove(pidPath)
      if os.exists(metaPath) then os.remove(metaPath)
    catch case _: Exception => ()

  // ── set-host ─────────────────────────────────────────────────────────────

  private[cli] object TenantSetHost extends CliSubcommand:
    def name = "set-host"

    def description =
      "Switch a tenant's gateway bind host (registry + the tenant root's stand.json; default is loopback, expose deliberately)"
    def params = Nil

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val rest = ctx.positionalArgs.map(_.trim).filter(_.nonEmpty)
      rest match
        case List(name, host) if host.nonEmpty =>
          TenantRegistry.setHost(PathUtil.machineRoot, name, host) match
            case Left(err) => CliResult.error(err)
            case Right(entry) =>
              CliResult.text(
                s"tenant '${entry.name}' binds ${entry.host}:${entry.port} (registry + stand.json updated).",
                "Restart the tenant instance for the new bind to take effect."
              )
        case _ => CliResult.error("usage: stand tenant set-host <name> <host>")
    }
  end TenantSetHost

end TenantCommand
