package nebflow.cli

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.{AtomicJson, GuardPlan}
import nebflow.shared.{Branding, PathUtil, WindowsElevation}

import java.nio.charset.StandardCharsets
import java.nio.file.Files

import scala.util.control.NonFatal

/**
 * 跨平台 **detached apply**（台账 #916：自重启/自更新地基，2026-10-26 作者令）。
 *
 * 今天事故为镜（Mac 12:06）：dispatcher 手搓 double-fork+setsid 分离式重启，
 * TERM 旧引擎→等退场→`~/.stand/bin/stand start`——start 腿失效且**零痕迹**
 * （bg 日志 0 行、daemon.out 未动、stand.log 无 boot 线），16 分钟后作者手动
 * sbt 拉起。根因三线合一：① 重启编排活在引擎外的一把临时脚本里（端口知识
 * 陈旧：NEBFLOW_RESTART_PORT=8080，引擎实听 6138）；② 等退场闸探错端口 →
 * start 腿与垂死旧实例赛跑（guard 撞活口 → 假成功/假失败皆不可见）；③ 产物
 * 全落在无人观测的 stdout。且 launchd/schtasks 这类 **OS 级托管**才真正脱离
 * 进程树/会话维度（树杀/会话回收/ssh 掉线全部免役），手搓 fork 永远差一层。
 *
 * 本件把 apply 阶段**内建化**：`stand restart` / `stand update` 的 apply 统一
 * 生成一段带完整事实（端口/版本/launcher 路径/日志位）的脚本，注册给
 * **OS 托管的一次性任务**执行——macOS = launchd 一次性 agent（bootstrap+
 * kickstart，脚本自清理），Windows = 计划任务（schtasks /Create+/Run，
 * 脚本自删除），Linux = 未内置（Open error 拒绝，不假装分离）。任何调用形态
 * （ssh/console/daemon 内/引擎树内）注册后调用方立即可死，apply 活着跑完。
 *
 * 脚本语义（两平台同构，`renderBash` / `renderPowerShell` 唯二实现）：
 *   stop 腿（launcher stop 硬化停机，TERM→KILL 既有语义）→ 端口空闲有界闸
 *   → start 腿（launcher start，jar 形态 daemonize）→ 健康闸（/api/health
 *   200+status=ok，update 再验 version==target）→ done；
 *   失败 → update 回滚（pointer 切回 / winsort 隔离新包）+ 起回旧版 + 报因；
 *   restart 直接报因退出。全程写 `<dataRoot>/logs/apply-restart.log` +
 *   `<dataRoot>/apply/state.json`（原子 tmp+rename，phase 逐相推进）——
 *   **永不无人观测**（今天事故的直接反面）。
 *
 * 中断安全：选取面只有两个崩不坏的锚——pointer 布局 = 指针文件（原子切），
 * winsort 扁平布局 = 目录内「版本号最大者胜」（新包落位即选定）。任何时刻
 * 断电/被杀，重启后非旧版可用即新版可用，绝无中间态；state.json 只是证据，
 * 不承载选取。
 */
object DetachedApply:

  /** apply 面种类：冷重启（restart）/ 更新换装（update，多一层版本断言+回滚腿）。 */
  enum Kind(val wire: String):
    case Restart extends Kind("restart")
    case Update extends Kind("update")

  /** 新包选取面（回滚腿据此分叉）：指针布局 / 目录扁平 winsort 布局。 */
  enum Layout(val wire: String):
    case Pointer extends Layout("pointer")
    case WinsortFlat extends Layout("winsort")

  /** 注册时注入脚本的全部事实（缺一个脚本就是瞎的——今天事故的教训）。 */
  final case class Plan(
    kind: Kind,
    dataRoot: os.Path,
    installDir: os.Path,
    launcher: String,
    port: Int,
    layout: Layout,
    /** update：apply 后健康闸必须应答的版本；restart = None。 */
    targetVersion: Option[String] = None,
    /**
     * update **回滚腿**健康门应答的版本 = 晋升前实际在役版（回滚健康门批
     * 2026-12-01 · #3606 阶段二）。None = 回滚腿仅断言健康。回滚的真实目标是
     * 「旧版继续服务」——旧实现回滚腿复用 targetVersion 判等，语义不可满足
     * （#3605 事故缺陷三：beta.1 健康在役却判 FATAL）。
     */
    rollbackVersion: Option[String] = None,
    /** 旧实例 pid（有则进日志作证据；脚本以端口为准，不赌 pid 文件新鲜度）。 */
    oldPid: Option[Long] = None,
    /** Windows 计划任务名（固定名 + /F 覆盖；同名并发由 /Run 报错拦下）。 */
    winTask: String = "StandApplyRestart",
    /** macOS launchd label 基名（实际 label 追加 generation 后缀）。 */
    macLabelBase: String = "space.mystand.stand-apply",
    stopDeadlineSec: Int = 90,
    healthDeadlineSec: Int = 180,
    generation: Long = System.currentTimeMillis(),
    /**
     * 停旧前钩子（可选；脚本路径）。旧实例继续服务时先执行（如全树令牌擦除），
     * 非零 ⇒ 不发停机信号、不停旧直接失败退出（换包收回产品能力批 2026-12-16）。
     */
    preStopHook: Option[String] = None,
    /** 起新后钩子（可选；脚本路径）；非零按起新失败处理（update 自动回滚旧版）。 */
    postStartHook: Option[String] = None,
    /** 起新后健康载荷必需键（如 `lag`）；缺键按未就绪轮询到期限。 */
    postStartHealthKeys: List[String] = Nil,
    /** 起新后日志标记（如 `lag-scorecard:`，查 dataRoot/logs 的 stand.log/daemon.out）。 */
    postStartLogMarker: Option[String] = None,
    // 实测大数据根到 lag-scorecard: 81.5s（2026-12-16）⇒ 150s 余量偏紧，默认 240s。
    postStartLogDeadlineSec: Int = 240,
    /** 回滚兜底直启的旧包路径（launcher 重试后仍无监听时直接 java -jar 拉起）。 */
    rollbackJar: Option[String] = None
  )

  val ApplyDirName = "apply"
  val StateFileName = "state.json"
  val LogFileName = "apply-restart.log"
  val ScriptNameBash = "apply-restart.sh"
  val ScriptNamePs1 = "apply-restart.ps1"

  /** 终态前的全部相——boot 时发现这些 = 上一个 apply 死在中途（reconcile 报 interrupted）。 */
  val InFlightPhases: Set[String] = Set("registered", "running", "stopped", "starting", "health", "rolling-back")

  def applyDir(dataRoot: os.Path): os.Path = dataRoot / ApplyDirName
  def statePath(dataRoot: os.Path): os.Path = applyDir(dataRoot) / StateFileName
  def logPath(dataRoot: os.Path): os.Path = dataRoot / "logs" / LogFileName

  /** mac launchd label（与 generation 绑定，重装不撞旧尸）。 */
  def macLabel(plan: Plan): String = s"${plan.macLabelBase}-${plan.generation}"

  /** mac plist 落位（与 [[macLabel]] 同一公式——脚本内自清理引用同一路径）。 */
  def macPlist(plan: Plan): os.Path =
    os.Path(sys.props.getOrElse("user.home", "")) / "Library" / "LaunchAgents" / s"${macLabel(plan)}.plist"

  /** 版本/端口等注入脚本的字面必须过字符闸（防 quote 注入进生成脚本）。 */
  def safeToken(s: String): Boolean = s.nonEmpty && s.matches("[A-Za-z0-9._\\-]+")

  /** 脚本路径/日志标记等自由字面：禁止换行与 NUL（引号由 ps()/sh() 转义）。 */
  def safeScriptLiteral(s: String): Boolean = s.nonEmpty && !s.exists(c => c == '\r' || c == '\n' || c == '\u0000')

  // ── 状态落盘（Scala 侧注册时写 registered；脚本侧逐相推进）─────────────

  def renderStateJson(
    kind: String,
    phase: String,
    port: Int,
    targetVersion: Option[String],
    cause: Option[String],
    ts: String
  ): String =
    val tv = targetVersion.map(v => ",\"targetVersion\":\"" + v + "\"").getOrElse("")
    val cs = cause
      .map(c => c.replace("\\", "\\\\").replace("\"", "\\\""))
      .map(c => "\"" + c + "\"")
      .getOrElse("null")
    s"""{"kind":"$kind","phase":"$phase","port":$port$tv,"cause":$cs,"ts":"$ts"}"""

  /** 准备注册锚点：先确保日志目录存在，再写 registered（原子）；不覆盖已在途 apply。 */
  def writeRegisteredState(plan: Plan): IO[Unit] =
    IO.blocking {
      os.makeDir.all(applyDir(plan.dataRoot))
      os.makeDir.all(logPath(plan.dataRoot) / os.up)
    } *> AtomicJson.write(
      statePath(plan.dataRoot),
      renderStateJson(plan.kind.wire, "registered", plan.port, plan.targetVersion, None, isoNow())
    )

  private def isoNow(): String =
    java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))

  final case class ApplyState(
    kind: String,
    phase: String,
    port: Int,
    targetVersion: Option[String],
    cause: Option[String],
    ts: Option[String]
  )

  val FailurePhases: Set[String] = Set("failed", "rolled-back", "interrupted")

  /**
   * state.json 解析单点：脚本侧（PowerShell 5.1 `Set-Content -Encoding UTF8`）
   * 写出的文件带 UTF-8 BOM，circe 见到 BOM 直接判不可解析 ⇒ Windows 上 state
   * 永远读不到（2026-12-16 演练实测）。读前剥 BOM，其它字节不动。
   */
  private def parseStateJson(raw: String): Option[io.circe.Json] =
    io.circe.parser.parse(raw.stripPrefix("\uFEFF")).toOption

  def readState(dataRoot: os.Path): IO[Option[ApplyState]] =
    AtomicJson.read(statePath(dataRoot)).map {
      case None => None
      case Some(raw) =>
        parseStateJson(raw).flatMap { json =>
          val c = json.hcursor
          for
            kind <- c.downField("kind").as[String].toOption
            phase <- c.downField("phase").as[String].toOption
          yield ApplyState(
            kind = kind,
            phase = phase,
            port = c.downField("port").as[Int].getOrElse(0),
            targetVersion = c.downField("targetVersion").as[String].toOption.filter(_.nonEmpty),
            cause = c.downField("cause").as[String].toOption.filter(_.nonEmpty),
            ts = c.downField("ts").as[String].toOption.filter(_.nonEmpty)
          )
        }
    }

  def formatFailureNotice(state: ApplyState, dataRoot: os.Path): Option[String] =
    if !FailurePhases.contains(state.phase) then None
    else
      val causeStr = state.cause.getOrElse("unknown error")
      val tsStr = state.ts.map(t => s" at $t").getOrElse("")
      val log = logPath(dataRoot)
      Some(
        s"WARN: last ${state.kind} apply ${state.phase}$tsStr: $causeStr\n" +
          s"      recovery: inspect $log and re-run 'stand restart' (or 'stand stop --force && stand start')"
      )

  /**
   * boot 对账（只读证据 + 一行 WARN）：发现上一 apply 死在中途 → 改写
   * interrupted 相（AtomicJson，崩不坏）并返回告警行；没有在途相 → None。
   * 引擎**绝不**据 state 自启/自停任何进程——选取面只认 pointer/winsort。
   */
  def reconcileOnBoot(dataRoot: os.Path): IO[Option[String]] =
    AtomicJson.read(statePath(dataRoot)).flatMap {
      case None => IO.pure(None)
      case Some(raw) =>
        parseStateJson(raw) match
          case Some(json) =>
            val phase = json.hcursor.downField("phase").as[String].getOrElse("")
            if InFlightPhases.contains(phase) then
              val kind = json.hcursor.downField("kind").as[String].getOrElse("?")
              val cause = json.hcursor.downField("cause").as[String].toOption
              val line =
                s"[detached-apply] previous $kind apply died mid-flight (phase=$phase${cause.map(c => s", cause=$c").getOrElse("")}) — selection face (pointer/winsort) is authoritative, this record is evidence only"
              AtomicJson
                .write(
                  statePath(dataRoot),
                  renderStateJson(
                    kind,
                    "interrupted",
                    json.hcursor.downField("port").as[Int].getOrElse(0),
                    json.hcursor.downField("targetVersion").as[String].toOption,
                    Some(s"interrupted at phase=$phase"),
                    isoNow()
                  )
                )
                .as(Some(line))
            else IO.pure(None)
            end if
          case None => IO.pure(None) // 坏行不挡 boot；脚本侧下次覆写
    }

  // ── launcher / 安装根解析（两平台生产形态的既定布局）───────────────────

  /** 安装根 = launcher 所在目录（Mac: ~/.stand/bin 指针布局；Windows: AppData 扁平布局）。 */
  def installDirOf(launcher: String): os.Path = os.Path(launcher) / os.up

  /** 布局判别：目录含 current-version 指针 → Pointer；否则扁平 winsort（Windows 现状）。 */
  def detectLayout(installDir: os.Path): Layout =
    if os.exists(installDir / "current-version") then Layout.Pointer else Layout.WinsortFlat

  // ── 注册（OS 托管一次性任务）───────────────────────────────────────────

  /** 命令执行注入口（spec 注入 fake；生产 = ProcessBuilder 直执行，零 shell 解析）。 */
  type Run = List[String] => IO[Either[String, String]]

  /**
   * 生产 runner：argv 直执行（无 shell），stdout+stderr 合并；**退出码是唯一
   * 成败权威**——输出解码失败绝不把 rc=0 翻成失败，报错文案带退出码与原始
   * 输出片段。读腿异常时 destroy 子进程，不留孤儿。
   */
  val liveRun: Run = cmd =>
    IO.interruptible {
      val p = new ProcessBuilder(cmd*).redirectErrorStream(true)
      val proc = p.start()
      val raw =
        try proc.getInputStream.readAllBytes()
        catch
          case e: Throwable =>
            proc.destroy()
            throw e
      val code = proc.waitFor()
      val out = nebflow.shared.ChildProcOutput.decodeChildOutput(raw)
      if code == 0 then Right(out.take(2000))
      else Left(s"rc=$code: ${out.take(2000)}")
    }.attempt
      .map {
        case Right(r) => r
        case Left(NonFatal(e)) => Left(s"${e.getClass.getSimpleName}: ${Option(e.getMessage).getOrElse(e.toString)}")
        case Left(e) => Left(e.toString)
      }

  /**
   * 解析闸（apply 通道编码事故批 2026-12-02）：注册前用
   * `[System.Management.Automation.Language.Parser]::ParseFile` 对**已写出**的 ps1
   * 做语法检查；errors>0 ⇒ 注册面整体拒绝（schtasks 零调用、零触发）。这把
   * 「PS 5.1 下必然语法错的 ps1」从运行时事故（12-02 01:10 任务 exit 1、零动作、
   * 停更期 4h20m）变成注册时刻的显式失败。None = 干净；Some = 前 3 条错误行。
   */
  val livePsParse: os.Path => IO[Option[String]] = script =>
    liveRun(
      List(
        "powershell",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$e=$null; " +
          "[System.Management.Automation.Language.Parser]::ParseFile('" +
          script.toString.replace("'", "''") +
          "', [ref]$null, [ref]$e) | Out-Null; " +
          "if ($e -and $e.Count -gt 0) { $e | Select-Object -First 3 | ForEach-Object { ('line ' + $_.Extent.StartLineNumber + ': ' + $_.Message) }; exit 2 } else { 'PARSE-OK' }"
      )
    ).map {
      case Right(out) if out.contains("PARSE-OK") => None
      case Right(out) => Some(s"parse check did not report OK: ${out.take(200)}")
      case Left(err) => Some(err.take(300))
    }

  /**
   * 注册 apply 作业。写脚本（tmp+rename）→（Windows：解析闸）→ 写 registered 相 →
   * OS 注册 → OS 立即触发。返回 Right(一句话确认，含日志位) / Left(原因，引擎零动作)。
   * 注册成功后调用方进程**立即可死**——这正是本件存在的意义。
   * `forcePosix` = spec 注入口（Windows 上验证 launchd 面的注册命令序列）；
   * `psParse` = 解析闸注入口（spec 注 None-恒过 / 恒错；生产 = [[livePsParse]]）。
   */
  def register(
    plan: Plan,
    run: Run = liveRun,
    forcePosix: Option[Boolean] = None,
    psParse: os.Path => IO[Option[String]] = livePsParse,
    elevated: Boolean = WindowsElevation.isElevated(),
    spawnDetached: SpawnDetached = liveSpawnDetached
  ): IO[Either[String, String]] =
    if !safePort(plan.port) then IO.pure(Left(s"invalid port ${plan.port}"))
    else if plan.targetVersion.exists(v => !safeToken(v)) then
      IO.pure(Left(s"invalid target version literal: ${plan.targetVersion.getOrElse("")}"))
    else if plan.rollbackVersion.exists(v => !safeToken(v)) then
      IO.pure(Left(s"invalid rollback version literal: ${plan.rollbackVersion.getOrElse("")}"))
    else if plan.preStopHook.exists(h => !safeScriptLiteral(h)) then IO.pure(Left("invalid preStopHook script literal"))
    else if plan.postStartHook.exists(h => !safeScriptLiteral(h)) then
      IO.pure(Left("invalid postStartHook script literal"))
    else if plan.postStartLogMarker.exists(m => !safeScriptLiteral(m)) then
      IO.pure(Left("invalid postStartLogMarker literal"))
    else if plan.rollbackJar.exists(j => !safeScriptLiteral(j)) then IO.pure(Left("invalid rollbackJar literal"))
    else if plan.postStartHealthKeys.exists(k => !safeToken(k)) then
      IO.pure(
        Left(s"invalid postStartHealthKeys literal: ${plan.postStartHealthKeys.filterNot(safeToken).mkString(",")}")
      )
    else if plan.postStartLogDeadlineSec <= 0 || plan.postStartLogDeadlineSec > 3600 then
      IO.pure(Left(s"invalid postStartLogDeadlineSec: ${plan.postStartLogDeadlineSec}"))
    else
      existingApplyInFlight(plan.dataRoot).flatMap {
        case Some(phase) => IO.pure(Left(s"apply already in flight (phase=$phase); preserving existing state and job"))
        case None =>
          // 手动停不拉起（宿主保护第一期② · 方案稿 §3.2）：apply 窗开闸即落守护
          // 暂停旗标（stop→start 几十秒窗 ≪ 6 分钟发现窗；旗标再叠一层 = 双保险，
          // 与 restart.sh 动作模式 touch 同惯例）。新实例 start 成功路径会清除；
          // apply 中途死掉时旗标 2h TTL 自愈，不会把守护永久摁住。
          GuardPlan.touchPauseFlag(plan.dataRoot)
          val isWindows = !forcePosix.getOrElse(!sys.props.getOrElse("os.name", "").toLowerCase.contains("win"))
          val registered = writeScriptAndState(plan, isWindows).flatMap {
            case Left(err) => IO.pure(Left(err))
            case Right(scriptPath) =>
              if isWindows then registerWindows(plan, scriptPath, run, psParse, elevated, spawnDetached)
              else registerPosix(plan, scriptPath, run)
          }
          // P1-1（2026-12-16 审查）：注册失败（写脚本 / 解析闸 / XML / schtasks /Run /
          // 回退腿任一 Left）必须清掉刚落的暂停旗标，否则残留 logs/watchdog-paused
          // 把守护摁住 2h TTL。成功路径不清（apply 脚本 finally 负责清除）。
          registered
            .flatMap {
              case Right(msg) => IO.pure(Right(msg))
              case Left(err) => IO(GuardPlan.clearPauseFlag(plan.dataRoot)).as(Left(err))
            }
            .handleErrorWith { e =>
              IO(GuardPlan.clearPauseFlag(plan.dataRoot))
                .as(Left(s"apply registration failed: ${Option(e.getMessage).getOrElse(e.toString)}"))
            }
      }

  /**
   * in-flight 状态的陈旧阈值（秒）：脚本相推进失败/进程被杀后 state 可能永久停在
   * registered/running，旧实现只看 phase 不看 ts ⇒ 后续 update/restart 永远被拒。
   * 超过该阈值无推进 ⇒ 自愈改写为 interrupted 并按无在途处理（P2-6，2026-12-16 审查）。
   * （并发保护仍依赖 OS 任务单实例 + 调用方串行；文件锁评估未做，见回报。）
   */
  val InFlightStaleSec: Long = 1800L

  private def stateTsMs(json: io.circe.Json, file: os.Path): Long =
    json.hcursor
      .downField("ts")
      .as[String]
      .toOption
      .flatMap { raw =>
        try
          Some(
            java.time.LocalDateTime
              .parse(raw.trim, java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))
              .atZone(java.time.ZoneId.systemDefault())
              .toInstant
              .toEpochMilli
          )
        catch case _: Throwable => None
      }
      .getOrElse {
        // ts 缺失/坏行 ⇒ 退到 state 文件 mtime，仍可自愈不永久锁死。
        try os.mtime(file)
        catch case _: Throwable => System.currentTimeMillis()
      }

  private def existingApplyInFlight(dataRoot: os.Path): IO[Option[String]] =
    val path = statePath(dataRoot)
    AtomicJson.read(path).flatMap {
      case None => IO.pure(None)
      case Some(text) =>
        parseStateJson(text) match
          case None => IO.pure(None)
          case Some(json) =>
            val phase = json.hcursor.downField("phase").as[String].toOption.getOrElse("")
            if !InFlightPhases.contains(phase) then IO.pure(None)
            else
              val ageMs = System.currentTimeMillis() - stateTsMs(json, path)
              if ageMs <= InFlightStaleSec * 1000L then IO.pure(Some(phase))
              else
                val kind = json.hcursor.downField("kind").as[String].getOrElse("?")
                AtomicJson
                  .write(
                    path,
                    renderStateJson(
                      kind,
                      "interrupted",
                      json.hcursor.downField("port").as[Int].getOrElse(0),
                      json.hcursor.downField("targetVersion").as[String].toOption,
                      Some(s"stale in-flight phase=$phase self-healed after ${ageMs / 1000}s"),
                      isoNow()
                    )
                  )
                  .attempt
                  .as(None)
    }

  private def safePort(p: Int): Boolean = p > 0 && p < 65536

  /** 编码契约探针：true = 全文 ASCII（PS 5.1 对这类文件按任何 ANSI 代码页读都不会错）。 */
  private[cli] def isPureAscii(s: String): Boolean = s.chars().allMatch(c => c <= 0x7f)

  /** UTF-8 BOM（PS 5.1 的 BOM 探测标记）。 */
  private[cli] val Utf8Bom: Array[Byte] = Array(0xef.toByte, 0xbb.toByte, 0xbf.toByte)

  /**
   * ps1 产物字节（编码契约单点，spec 直测）：纯 ASCII 原样 UTF-8（=ASCII）；带
   * 非 ASCII 时 Windows 腿强制前置 UTF-8 BOM —— PS 5.1 见 BOM 才按 UTF-8 读，
   * 否则按 ANSI。非 Windows（bash 面）不加 BOM。
   */
  private[cli] def ps1Bytes(content: String, isWindows: Boolean): Array[Byte] =
    if isWindows && !isPureAscii(content) then Utf8Bom ++ content.getBytes(StandardCharsets.UTF_8)
    else content.getBytes(StandardCharsets.UTF_8)

  /** FATAL 一行落 apply 日志（best-effort：日志失败不掩盖主因）。 */
  private def logFatalLine(plan: Plan, line: String): IO[Unit] =
    IO.blocking {
      os.makeDir.all(logPath(plan.dataRoot) / os.up)
      os.write.append(logPath(plan.dataRoot), s"${isoNow()} apply: FATAL: $line\n")
    }.attempt
      .void

  private def writeScriptAndState(plan: Plan, isWindows: Boolean): IO[Either[String, os.Path]] =
    val dir = applyDir(plan.dataRoot)
    val name = if isWindows then ScriptNamePs1 else ScriptNameBash
    val script = dir / name
    val content = if isWindows then renderPowerShell(plan) else renderBash(plan)
    IO.blocking {
      os.makeDir.all(dir)
      val tmp = dir / s"$name.tmp.${plan.generation}"
      // 编码契约（apply 通道编码事故批 2026-12-02，12-02 01:10 零动作 exit 1 根因）：
      // ps1 产物必须纯 ASCII 或带 UTF-8 BOM —— PowerShell 5.1 对无 BOM 文件按 ANSI
      // （本机 GBK/936）读，模板一旦带中文注释即语法错。渲染面已改纯 ASCII；此处的
      // BOM 兜底闸是**契约 enforcement**：将来模板再引入非 ASCII 时宁可带 BOM，绝不
      // 重演「无 BOM + 非注释中文 → 运行时语法错」。
      Files.write(tmp.toNIO, ps1Bytes(content, isWindows))
      Files.move(
        tmp.toNIO,
        script.toNIO,
        java.nio.file.StandardCopyOption.REPLACE_EXISTING,
        java.nio.file.StandardCopyOption.ATOMIC_MOVE
      )
      if !isWindows then
        try os.perms.set(script, "rwxr-xr-x")
        catch case _: Throwable => () // 非 POSIX 文件系统（spec 注入面）尽力即可
      Right(script)
    }.attempt
      .map {
        case Right(r) => r
        case Left(NonFatal(e)) => Left(s"apply script write failed: ${Option(e.getMessage).getOrElse(e.toString)}")
        case Left(e) => Left(e.toString)
      }

  end writeScriptAndState

  /**
   * Windows：schtasks /Create /XML（/F 覆盖固定名）→ /Run 立即触发；脚本自删除任务。
   *
   * 为什么走 XML 而不是 /TR：<c>/TR</c> 会剥掉内层引号（带空格路径即碎）且默认
   * DisallowStartIfOnBatteries=true（电池机上 /Run 假成功不执行）。XML 逐字面存储
   * 参数、显式关断电池闸；trigger = now+1min 作 /Run 失败时的兜底自动触发。
   */
  def renderWindowsTaskXml(
    scriptPath: String,
    triggerFmt: String,
    osBuild: Option[Int] = nebflow.shared.WindowlessTaskAction.detectWindowsBuild(),
    elevated: Boolean = true
  ): String =
    val psFull = nebflow.shared.WindowlessTaskAction.powershellExe()
    val rawArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + scriptPath + "\""
    val wrapped = nebflow.shared.WindowlessTaskAction.wrapTaskAction(psFull, rawArgs, osBuild = osBuild)
    val cmdXml = nebflow.shared.WindowlessTaskAction.xmlEscape(wrapped.command)
    val argsXml = nebflow.shared.WindowlessTaskAction.xmlEscape(wrapped.arguments)
    // 非管理员窗口（事故修复 P1 批 2026-12-16）：注册 HighestAvailable 任务被
    // 系统拒绝（「拒绝访问」），而该窗口里的引擎本身也是普通令牌 —— 降为
    // LeastPrivilege 即可正常注册，无需管理员窗口。已提权窗口仍写 HighestAvailable
    // （管理员档跑 stand 时引擎提权，apply 任务需要同等令牌才能 Stop-Process）。
    val runLevel = if elevated then "HighestAvailable" else "LeastPrivilege"
    s"""<?xml version="1.0" encoding="UTF-16"?>
       |<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
       |  <Principals>
       |    <Principal id="Author">
       |      <LogonType>InteractiveToken</LogonType>
       |      <RunLevel>$runLevel</RunLevel>
       |    </Principal>
       |  </Principals>
       |  <Settings>
       |    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
       |    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
       |    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
       |    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>
       |  </Settings>
       |  <Triggers>
       |    <TimeTrigger>
       |      <StartBoundary>$triggerFmt</StartBoundary>
       |    </TimeTrigger>
       |  </Triggers>
       |  <Actions Context="Author">
       |    <Exec>
       |      <Command>$cmdXml</Command>
       |      <Arguments>$argsXml</Arguments>
       |    </Exec>
       |  </Actions>
       |</Task>
       |""".stripMargin

  /** 直启分离探针（非管理员回退腿）：spawn = 立即返回（不等待 apply 跑完）。 */
  type SpawnDetached = (os.Path, List[String]) => IO[Either[String, Unit]]

  /** 生产回退：ProcessBuilder 直启 PowerShell 脚本，stdin=NUL、输出追加 fallback.out。 */
  val liveSpawnDetached: SpawnDetached = (dataRoot, argv) =>
    IO.blocking {
      val outPath = applyDir(dataRoot) / "fallback.out"
      os.makeDir.all(outPath / os.up)
      val pb = new ProcessBuilder(argv*)
      pb.redirectInput(
        new java.io.File(if sys.props.getOrElse("os.name", "").toLowerCase.contains("win") then "NUL" else "/dev/null")
      )
      pb.redirectErrorStream(true)
      pb.redirectOutput(ProcessBuilder.Redirect.appendTo(outPath.toIO))
      pb.start()
      ()
    }.attempt
      .map {
        case Right(_) => Right(())
        case Left(e: Throwable) => Left(s"${e.getClass.getSimpleName}: ${Option(e.getMessage).getOrElse(e.toString)}")
      }

  private def registerWindows(
    plan: Plan,
    script: os.Path,
    run: Run,
    psParse: os.Path => IO[Option[String]],
    elevated: Boolean,
    spawnDetached: SpawnDetached
  ): IO[Either[String, String]] =
    val xmlPath = plan.dataRoot / "apply" / s"${plan.winTask}.xml"
    val triggerAt = java.time.LocalDateTime.now().plusMinutes(1).truncatedTo(java.time.temporal.ChronoUnit.MINUTES)
    val triggerFmt = triggerAt.format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss"))
    val xml = renderWindowsTaskXml(script.toString, triggerFmt, elevated = elevated)
    IO.blocking {
      // schtasks 的解析器只认 UTF-16LE+BOM（它自己写出来的就是 LE）；Java UTF_16 默认 BE BOM ⇒ malformed
      nebflow.shared.WindowlessTaskAction.writeTaskXmlUtf16Le(xmlPath, xml)
    }.attempt
      .flatMap {
        case Left(e) => IO.pure(Left(s"apply task xml write failed: ${Option(e.getMessage).getOrElse(e.toString)}"))
        case Right(_) =>
          // 解析闸（编码事故批 2026-12-02）：写好 XML 也不许带着坏脚本进注册——
          // errors>0 ⇒ FATAL 落日志+state（cause 写明），schtasks 零调用零触发。
          psParse(script).flatMap {
            case Some(diag) =>
              val cause = s"apply script failed PowerShell parse gate: $diag"
              logFatalLine(plan, cause) *> AtomicJson
                .write(
                  statePath(plan.dataRoot),
                  renderStateJson(
                    plan.kind.wire,
                    "failed",
                    plan.port,
                    plan.targetVersion,
                    Some(cause.take(280)),
                    isoNow()
                  )
                )
                .as(Left(cause))
            case None =>
              val create = List("schtasks", "/Create", "/F", "/TN", plan.winTask, "/XML", xmlPath.toString)
              val fire = List("schtasks", "/Run", "/TN", plan.winTask)
              writeRegisteredState(plan).flatMap { _ =>
                run(create).flatMap {
                  case Left(err) =>
                    // 非管理员回退路径（事故修复 P1 批 2026-12-16）：计划任务注册
                    // 失败（如策略仍拒绝 / 任务服务不可用）⇒ 不把「无法重启」丢给
                    // 用户，直接以分离 PowerShell 进程执行同一份 apply 脚本（同一
                    // 日志 + 同一 state.json 相位）；返回文案如实说明走了回退腿。
                    fallbackDetachedRun(plan, script, err, spawnDetached)
                  case Right(_) =>
                    run(fire).flatMap {
                      case Left(err) =>
                        IO.pure(
                          Left(
                            s"schtasks run failed (task created but not fired; will auto-fire at $triggerFmt — remove manually: schtasks /Delete /TN ${plan.winTask} /F): $err"
                          )
                        )
                      case Right(_) =>
                        IO.pure(
                          Right(
                            s"detached apply registered via scheduled task '${plan.winTask}' (survives any session/tree death) — log: ${logPath(plan.dataRoot)}"
                          )
                        )
                    }
                }
              }
          }
      }

  end registerWindows

  /** 非管理员回退：检测到日程任务注册失败 → 直启分离 apply 脚本（不等待）。 */
  private def fallbackDetachedRun(
    plan: Plan,
    script: os.Path,
    createErr: String,
    spawnDetached: SpawnDetached
  ): IO[Either[String, String]] =
    val ps = nebflow.shared.WindowlessTaskAction.powershellExe()
    val argv = List(ps, "-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script.toString)
    val note =
      s"scheduled-task registration failed (${createErr.take(240)}); fell back to a directly detached apply script " +
        "(non-admin fallback — no admin window or scheduled task needed; survives this CLI exit)"
    IO.blocking {
      os.makeDir.all(logPath(plan.dataRoot) / os.up)
      os.write.append(logPath(plan.dataRoot), s"${isoNow()} apply: WARN $note\n")
    }.attempt
      .void *> spawnDetached(plan.dataRoot, argv).map {
      case Right(_) =>
        Right(s"$note — log: ${logPath(plan.dataRoot)}")
      case Left(fbErr) =>
        Left(s"schtasks create failed: $createErr; direct detached fallback also failed: $fbErr")
    }

  /** macOS：launchd 一次性 agent（bootstrap+kickstart；旧版回落 load+start）；脚本自清理。 */
  private def registerPosix(plan: Plan, script: os.Path, run: Run): IO[Either[String, String]] =
    // ProcessBuilder 无 shell —— uid 必须先真实解析，不能把 $(id -u) 塞进 argv
    run(List("id", "-u")).flatMap {
      case Left(err) => IO.pure(Left(s"cannot resolve uid for launchctl: $err"))
      case Right(out) =>
        out.trim.filter(_.isDigit) match
          case uid if uid.nonEmpty =>
            val label = macLabel(plan)
            IO.blocking {
              val plist = macPlist(plan)
              os.makeDir.all(plist / os.up)
              os.write.over(plist, renderPlist(label, script), createFolders = true)
              plist
            }.flatMap { plist =>
              val guiTarget = s"gui/$uid"
              writeRegisteredState(plan) *> fireLaunchd(guiTarget, label, plist, run).map {
                case Right(_) =>
                  Right(
                    s"detached apply registered via launchd agent '$label' (survives any session/tree death) — log: ${logPath(plan.dataRoot)}"
                  )
                case Left(err) => Left(err)
              }
            }
          case other => IO.pure(Left(s"cannot resolve uid for launchctl (got '$other')"))
    }

  /** bootstrap → kickstart；bootstrap 撞已装载/旧 macOS 时 bootout 重试一次，再败回落 load+start。 */
  private def fireLaunchd(guiTarget: String, label: String, plist: os.Path, run: Run): IO[Either[String, Unit]] =
    def kick: IO[Either[String, Unit]] =
      run(List("/bin/launchctl", "kickstart", s"$guiTarget/$label")).map {
        case Right(_) => Right(())
        case Left(e) => Left(s"launchctl kickstart failed: $e")
      }
    run(List("/bin/launchctl", "bootstrap", guiTarget, plist.toString)).flatMap {
      case Right(_) => kick
      case Left(_) =>
        run(List("/bin/launchctl", "bootout", s"$guiTarget/$label")).flatMap { _ =>
          run(List("/bin/launchctl", "bootstrap", guiTarget, plist.toString)).flatMap {
            case Right(_) => kick
            case Left(_) =>
              // 旧 macOS 面：load -w + start
              run(List("/bin/launchctl", "load", "-w", plist.toString)).flatMap {
                case Left(e2) => IO.pure(Left(s"launchctl bootstrap and load both failed (plist: $plist)"))
                case Right(_) =>
                  run(List("/bin/launchctl", "start", label)).map {
                    case Right(_) => Right(())
                    case Left(e3) => Left(s"launchctl start failed: $e3")
                  }
              }
          }
        }
    }

  end fireLaunchd

  /** launchd plist 模板（一次性：RunAtLoad=false，kickstart 触发；AbandonProcessGroup=true 防收尾连杀新 daemon）。 */
  def renderPlist(label: String, script: os.Path): String =
    s"""<?xml version="1.0" encoding="UTF-8"?>
       |<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
       |<plist version="1.0">
       |<dict>
       |  <key>Label</key><string>$label</string>
       |  <key>ProgramArguments</key>
       |  <array>
       |    <string>/bin/bash</string>
       |    <string>${script.toString}</string>
       |  </array>
       |  <key>RunAtLoad</key><false/>
       |  <key>KeepAlive</key><false/>
       |  <key>AbandonProcessGroup</key><true/>
       |  <key>ProcessType</key><string>Background</string>
       |</dict>
       |</plist>
       |""".stripMargin

  // ── 脚本渲染（POSIX bash 3.2 兼容面；语义与 ps1 面逐条同构）────────────
  // 注意：三引号字符串不做反斜杠转义处理——此处所有 \n \" \\t 均为字面单反斜杠。

  /** shell 单引号安全化（路径注入唯一通道）。 */
  private def sh(s: String): String = "'" + s.replace("'", "'\\''") + "'"

  def renderBash(plan: Plan): String =
    val oldPidNote = plan.oldPid.map(p => s" oldPid=$p").getOrElse("")
    val oldPidAssign = plan.oldPid.map(p => s"OLD_PID='$p'").getOrElse("OLD_PID=''")
    val tv = plan.targetVersion.map(v => s"TARGET_VERSION=${sh(v)}").getOrElse("TARGET_VERSION=''")
    val rv = plan.rollbackVersion.map(v => s"ROLLBACK_VERSION=${sh(v)}").getOrElse("ROLLBACK_VERSION=''")
    val preStop = plan.preStopHook.map(h => s"PRE_STOP_HOOK=${sh(h)}").getOrElse("PRE_STOP_HOOK=''")
    val postStart = plan.postStartHook.map(h => s"POST_START_HOOK=${sh(h)}").getOrElse("POST_START_HOOK=''")
    val postKeys =
      if plan.postStartHealthKeys.isEmpty then "POST_START_HEALTH_KEYS=''"
      else s"POST_START_HEALTH_KEYS=${sh(plan.postStartHealthKeys.mkString(" "))}"
    val postMarker =
      plan.postStartLogMarker.map(m => s"POST_START_LOG_MARKER=${sh(m)}").getOrElse("POST_START_LOG_MARKER=''")
    val postLogDl = s"POST_START_LOG_DEADLINE=${plan.postStartLogDeadlineSec}"
    val rbJar = plan.rollbackJar.map(j => s"ROLLBACK_JAR=${sh(j)}").getOrElse("ROLLBACK_JAR=''")
    val plistPath = if plan.layout != null then sh(macPlist(plan).toString) else ""
    s"""#!/bin/bash
|# stand detached apply — GENERATED by nebflow.cli.DetachedApply (台账 #916); do not edit
|# kind=${plan.kind.wire} port=${plan.port} target=${plan.targetVersion.getOrElse(
        "-"
      )} layout=${plan.layout.wire} gen=${plan.generation}$oldPidNote
|# 语义: stop(硬化)→端口空闲闸→start→健康闸→done; 失败→update回滚起旧版, restart报因.
|# 全程落日志+state.json(原子写)——永不无人观测. 选择面只有 pointer/winsort, 崩不坏.
|set -u
|KIND=${sh(plan.kind.wire)}
|PORT='${plan.port}'
|$oldPidAssign
|$tv
|$rv
|$preStop
|$postStart
|$postKeys
|$postMarker
|$postLogDl
|$rbJar
|LAYOUT=${sh(plan.layout.wire)}
|LOWER_NAME=${sh(Branding.lowerName)}
|INSTALL_DIR=${sh(plan.installDir.toString)}
|LAUNCHER=${sh(plan.launcher)}
|DATA_ROOT=${sh(plan.dataRoot.toString)}
|APPLY_DIR=${sh(applyDir(plan.dataRoot).toString)}
|LOG=${sh(logPath(plan.dataRoot).toString)}
|STATE="$${APPLY_DIR}/state.json"
|APPLY_LABEL=${sh(macLabel(plan))}
|APPLY_PLIST=$plistPath
|STOP_DEADLINE=${plan.stopDeadlineSec}
|HEALTH_DEADLINE=${plan.healthDeadlineSec}
|HEALTH_URL="http://127.0.0.1:$${PORT}/api/health"
|PAUSE_FLAG="$${DATA_ROOT}/logs/watchdog-paused"
|LOCK_FILE="$${DATA_ROOT}/db/INSTANCE.lock"
|LOG_BASE_STAND=0
|LOG_BASE_DAEMON=0
|STOP_ERROR=''
|# OS 托管作业的 env 是全新的——引擎事实必须在这里显式重建，否则 launcher/引擎
|# 会静默落回默认根/默认口（生产 = 恰好同值而侥幸，沙箱/自定义根 = 直接打错家）。
|export STAND_HOME=${sh(plan.dataRoot.toString)}
|export STAND_GATEWAY_PORT='${plan.port}'
|export NEBFLOW_GATEWAY_PORT='${plan.port}'
|
|log() { mkdir -p "$$(dirname "$$LOG")"; printf '%s apply: %s\\n' "$$(date '+%Y-%m-%d %H:%M:%S')" "$$*" >> "$$LOG"; }
|set_phase() {
|  __p="$${1:-}"
|  __c=$$(printf '%s' "$${2:-}" | tr '\\r\\n\\t' '   ' | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g' | head -c 280)
|  __tmp="$$STATE.tmp.$$$$"
|  { printf '{"kind":"%s","phase":"%s","port":%s' "$$KIND" "$$__p" "$$PORT"
|    [ -n "$$TARGET_VERSION" ] && printf ',"targetVersion":"%s"' "$$TARGET_VERSION"
|    printf ',"cause":'
|    if [ -n "$$__c" ]; then printf '"%s"' "$$__c"; else printf null; fi
|    printf ',"ts":"%s"}\\n' "$$(date '+%Y-%m-%d %H:%M:%S')"
|  } > "$$__tmp" && mv -f "$$__tmp" "$$STATE"
|}
|port_pids() { lsof -ti tcp:"$$PORT" -sTCP:LISTEN 2>/dev/null || true; }
|port_free() { [ -z "$$(port_pids)" ]; }
|health_payload() { curl -fsS -m 3 "$$HEALTH_URL" 2>/dev/null; }
|health_ok() { # <expect-version> — 空 = 仅断言健康（回滚腿传 ROLLBACK_VERSION：旧版在役即成功）
|  __h="$$(health_payload)" || return 1
|  printf '%s' "$$__h" | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"' || return 1
|  if [ -n "$$1" ]; then
|    printf '%s' "$$__h" | grep -q "\\\"version\\\"[[:space:]]*:[[:space:]]*\\\"$$1\\\"" || return 1
|  fi
|  return 0
|}
|wait_health() { # <deadline-sec> <label> <expect-version>
|  __dl=$$(($$(date +%s) + $$1 ))
|  while [ "$$(date +%s)" -lt "$$__dl" ]; do
|    if health_ok "$$3"; then log "$$2: health OK"; return 0; fi
|    sleep 1
|  done
|  log "$$2: health deadline ($$1s) exceeded (version gate: $${3:-status-only}) — last payload: $$(health_payload | head -c 300)"
|  return 1
|}
|clear_pause_flag() {
|  if [ -f "$$PAUSE_FLAG" ]; then
|    rm -f "$$PAUSE_FLAG" 2>/dev/null && log "watchdog pause flag removed (finally)"
|  fi
|}
|run_hook() { # <phase> <script-path>
|  __phase="$$1"; __hook="$$2"
|  [ -n "$$__hook" ] || return 0
|  if [ ! -f "$$__hook" ]; then log "hook[$$__phase] MISSING: $$__hook"; return 1; fi
|  export STAND_UPDATE_PHASE="$$__phase"
|  if [ -n "$$TARGET_VERSION" ]; then export STAND_UPDATE_TARGET_VERSION="$$TARGET_VERSION"; fi
|  log "hook[$$__phase]: $$__hook"
|  case "$$__hook" in
|    *.sh) /bin/bash "$$__hook" >> "$$LOG" 2>&1 ;;
|    *) "$$__hook" >> "$$LOG" 2>&1 ;;
|  esac
|  __rc=$$?
|  log "hook[$$__phase] exit=$$__rc"
|  [ "$$__rc" -eq 0 ]
|}
|lock_held() {
|  [ -f "$$LOCK_FILE" ] || return 1
|  if command -v lsof >/dev/null 2>&1; then
|    __lh="$$(lsof -t "$$LOCK_FILE" 2>/dev/null || true)"
|    [ -n "$$__lh" ]
|  else
|    __lpid="$$(lock_pid)"
|    [ -n "$$__lpid" ] && kill -0 "$$__lpid" 2>/dev/null
|  fi
|}
|lock_pid() {
|  sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p' "$$LOCK_FILE" 2>/dev/null | head -n 1
|}
|health_has_keys() {
|  __hp="$$(health_payload)" || return 1
|  for __k in $$POST_START_HEALTH_KEYS; do
|    printf '%s' "$$__hp" | grep -q "\\\"$$__k\\\"" || return 1
|  done
|  return 0
|}
|wait_post_start_health_keys() {
|  [ -n "$$POST_START_HEALTH_KEYS" ] || return 0
|  __dl=$$(($$(date +%s) + HEALTH_DEADLINE))
|  while [ "$$(date +%s)" -lt "$$__dl" ]; do
|    if health_has_keys; then log "post-start health keys OK: $$POST_START_HEALTH_KEYS"; return 0; fi
|    sleep 1
|  done
|  log "post-start health keys deadline (required: $$POST_START_HEALTH_KEYS)"
|  return 1
|}
|capture_log_baseline() {
|  # P2-1: record pre-start byte sizes so only NEW log content can satisfy the marker
|  # (old lag-scorecard: lines from the previous run must not pass the gate).
|  if [ -f "$$DATA_ROOT/logs/stand.log" ]; then
|    LOG_BASE_STAND="$$(wc -c < "$$DATA_ROOT/logs/stand.log" 2>/dev/null | tr -d ' ')"
|  else LOG_BASE_STAND=0; fi
|  if [ -f "$$DATA_ROOT/logs/daemon.out" ]; then
|    LOG_BASE_DAEMON="$$(wc -c < "$$DATA_ROOT/logs/daemon.out" 2>/dev/null | tr -d ' ')"
|  else LOG_BASE_DAEMON=0; fi
|  case "$$LOG_BASE_STAND" in ''|*[!0-9]*) LOG_BASE_STAND=0 ;; esac
|  case "$$LOG_BASE_DAEMON" in ''|*[!0-9]*) LOG_BASE_DAEMON=0 ;; esac
|}
|log_file_has_new_marker() { # <path> <base-bytes>
|  __lf="$$1"; __base="$${2:-0}"
|  [ -f "$$__lf" ] || return 1
|  __cur="$$(wc -c < "$$__lf" 2>/dev/null | tr -d ' ')"
|  case "$$__cur" in ''|*[!0-9]*) __cur=0 ;; esac
|  case "$$__base" in ''|*[!0-9]*) __base=0 ;; esac
|  if [ "$$__cur" -lt "$$__base" ]; then __base=0; fi
|  [ "$$__cur" -gt "$$__base" ] || return 1
|  tail -c +$$(( __base + 1 )) "$$__lf" 2>/dev/null | grep -qF -- "$$POST_START_LOG_MARKER"
|}
|wait_post_start_log_marker() {
|  [ -n "$$POST_START_LOG_MARKER" ] || return 0
|  __dl=$$(($$(date +%s) + POST_START_LOG_DEADLINE))
|  while [ "$$(date +%s)" -lt "$$__dl" ]; do
|    if log_file_has_new_marker "$$DATA_ROOT/logs/stand.log" "$$LOG_BASE_STAND"; then
|      log "post-start log marker FOUND in $$DATA_ROOT/logs/stand.log (new content after byte $$LOG_BASE_STAND)"
|      return 0
|    fi
|    if log_file_has_new_marker "$$DATA_ROOT/logs/daemon.out" "$$LOG_BASE_DAEMON"; then
|      log "post-start log marker FOUND in $$DATA_ROOT/logs/daemon.out (new content after byte $$LOG_BASE_DAEMON)"
|      return 0
|    fi
|    sleep 2
|  done
|  log "post-start log marker '$$POST_START_LOG_MARKER' NOT found in NEW log content within $${POST_START_LOG_DEADLINE}s"
|  return 1
|}
|post_start_gate() {
|  wait_post_start_health_keys || return 1
|  run_hook post-start "$$POST_START_HOOK" || return 1
|  wait_post_start_log_marker || return 1
|  return 0
|}
|is_verified_same_home_listener() {
|  __pids="$$(port_pids)"
|  [ -n "$$__pids" ] || return 1
|  for __lp in $$__pids; do
|    if [ -n "$$OLD_PID" ] && [ "$$__lp" = "$$OLD_PID" ]; then
|      return 0
|    fi
|    __pcmd="$$(ps -p "$$__lp" -o command= 2>/dev/null || true)"
|    case "$$__pcmd" in
|      *nebflow.Main*|*stand-assembly*|*nebflow-assembly*)
|        case "$$__pcmd" in
|          *"$$DATA_ROOT"*) return 0 ;;
|        esac
|        case "$$__pcmd" in
|          *--daemon-child*)
|            __hp="$$(health_payload || true)"
|            if printf '%s' "$$__hp" | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"'; then
|              if printf '%s' "$$__hp" | grep -q '"product"[[:space:]]*:[[:space:]]*"stand"' || printf '%s' "$$__hp" | grep -qF "$$DATA_ROOT"; then
|                return 0
|              fi
|            fi
|            ;;
|        esac
|        ;;
|    esac
|  done
|  return 1
|}
|stop_old() {
|  log "stop leg: $$LAUNCHER stop --home $$DATA_ROOT --port $$PORT (hardened TERM→KILL inside launcher)$oldPidNote"
|  __stop_out="$$APPLY_DIR/stop-leg.out.$$$$"
|  "$$LAUNCHER" stop --home "$$DATA_ROOT" --port "$$PORT" > "$$__stop_out" 2>&1
|  __stop_rc=$$?
|  cat "$$__stop_out" >> "$$LOG" 2>/dev/null || true
|  if [ "$$__stop_rc" -ne 0 ]; then
|    __last_err="$$(grep -v '^[[:space:]]*$$' "$$__stop_out" 2>/dev/null | tail -n 1 || true)"
|    STOP_ERROR="stop leg rc=$$__stop_rc$${__last_err:+: $$__last_err}"
|    log "stop leg failed (rc=$$__stop_rc)$${__last_err:+: $$__last_err}"
|    if ! port_free && is_verified_same_home_listener; then
|      log "stop leg fallback: verified same-home stand listener on port $$PORT — retrying with --force"
|      "$$LAUNCHER" stop --home "$$DATA_ROOT" --port "$$PORT" --force > "$$__stop_out" 2>&1
|      __stop_rc=$$?
|      cat "$$__stop_out" >> "$$LOG" 2>/dev/null || true
|      if [ "$$__stop_rc" -eq 0 ]; then
|        STOP_ERROR=''
|      else
|        __last_err="$$(grep -v '^[[:space:]]*$$' "$$__stop_out" 2>/dev/null | tail -n 1 || true)"
|        STOP_ERROR="stop leg --force rc=$$__stop_rc$${__last_err:+: $$__last_err}"
|        log "stop leg --force failed (rc=$$__stop_rc)$${__last_err:+: $$__last_err}"
|      fi
|    fi
|  fi
|  rm -f "$$__stop_out"
|  # bounded stop: port free AND instance lock released (port-free alone is NOT enough:
|  # incident 11:12 left the old JVM alive holding db/INSTANCE.lock after the port closed)
|  __dl=$$(($$(date +%s) + STOP_DEADLINE ))
|  while [ "$$(date +%s)" -lt "$$__dl" ]; do
|    if port_free && ! lock_held; then log "stop leg: port $$PORT free and instance lock released"; return 0; fi
|    sleep 1
|  done
|  __pf=$$(port_free && echo yes || echo no)
|  __lh=$$(lock_held && echo yes || echo no)
|  log "stop leg: after $${STOP_DEADLINE}s portFree=$$__pf lockHeld=$$__lh"
|  # identity-gated force kill: only the plan OLD_PID (listener or lock holder) whose
|  # command line verifies as this stand data root; identity mismatch => zero signal.
|  __lp="$$(port_pids | head -n 1)"
|  __lpid="$$(lock_pid)"
|  __target=''
|  if [ -n "$$OLD_PID" ]; then
|    if [ "$$__lp" = "$$OLD_PID" ] || [ "$$__lpid" = "$$OLD_PID" ]; then __target="$$OLD_PID"; fi
|  fi
|  if [ -n "$$__target" ]; then
|    __cmd="$$(ps -p "$$__target" -o command= 2>/dev/null || true)"
|    if [ -z "$$__cmd" ]; then
|      # P2-2: unreadable cmdline is fail-closed (only the script's own pid is exempt).
|      if [ "$$__target" = "$$$$" ]; then
|        log "stop leg fallback: pid $$__target is this apply script itself - not a stand engine"; __target=''
|      else
|        log "stop leg fallback: identity gate failed - cmdline unreadable (fail-closed)"; __target=''
|      fi
|    else
|      case "$$__cmd" in
|        *nebflow.Main*|*stand-assembly*|*nebflow-assembly*) ;;
|        *) log "stop leg fallback: identity gate failed - cmdline is not a stand engine"; __target='' ;;
|      esac
|      case "$$__cmd" in
|        *"$$DATA_ROOT"*) ;;
|        *) log "stop leg fallback: identity gate failed - cmdline lacks data root"; __target='' ;;
|      esac
|    fi
|    if [ -n "$$__target" ]; then
|      log "stop leg fallback: pid $$__target == plan OLD_PID (listener/lock identity verified) - kill -KILL"
|      kill -KILL "$$__target" 2>/dev/null || true
|      __dl2=$$(($$(date +%s) + 30 ))
|      while [ "$$(date +%s)" -lt "$$__dl2" ]; do
|        if port_free && ! lock_held; then log "stop leg fallback: port $$PORT free and instance lock released after kill"; return 0; fi
|        sleep 1
|      done
|      log "stop leg fallback: port $$PORT or instance lock still held after kill"
|    fi
|  else
|    log "stop leg fallback: identity gate NOT met (listener=$$__lp lockPid=$$__lpid OLD_PID=$$OLD_PID) - zero signal"
|  fi
|  if [ -z "$$STOP_ERROR" ]; then
|    if [ "$$__pf" = "yes" ]; then
|      STOP_ERROR="stop leg timed out: port $$PORT free but instance lock still held"
|    else
|      STOP_ERROR="stop leg timed out after $${STOP_DEADLINE}s (port $$PORT still held)"
|    fi
|  fi
|  log "stop leg: port $$PORT still held after $${STOP_DEADLINE}s (pids: $$(port_pids | tr '\\n' ' ')); cause: $$STOP_ERROR"
|  return 1
|}
|start_new() {
|  capture_log_baseline
|  log "start leg: $$LAUNCHER start --home $$DATA_ROOT --port $$PORT"
|  "$$LAUNCHER" start --home "$$DATA_ROOT" --port "$$PORT" >> "$$LOG" 2>&1 || log "start leg rc=$$? (readiness judged by health gate)"
|  wait_health "$$HEALTH_DEADLINE" "start leg" "$$TARGET_VERSION"
|}
|rb_port_pids() { lsof -ti tcp:"$$PORT" -sTCP:LISTEN 2>/dev/null || true; }
|rb_health_check() { # independent process + home + port + health verification (never shares start-leg fns)
|  __rlp="$$(rb_port_pids | head -n 1)"
|  [ -n "$$__rlp" ] || return 1
|  kill -0 "$$__rlp" 2>/dev/null || return 1
|  __rcmd="$$(ps -p "$$__rlp" -o command= 2>/dev/null || true)"
|  [ -n "$$__rcmd" ] || return 1
|  case "$$__rcmd" in
|    *nebflow.Main*|*stand-assembly*|*nebflow-assembly*) ;;
|    *) return 1 ;;
|  esac
|  case "$$__rcmd" in
|    *"$$DATA_ROOT"*) ;;
|    *) return 1 ;;
|  esac
|  __rhp="$$(curl -fsS -m 3 "$$HEALTH_URL" 2>/dev/null)" || return 1
|  printf '%s' "$$__rhp" | grep -q '"status"[[:space:]]*:[[:space:]]*"ok"' || return 1
|  if [ -n "$$1" ]; then
|    printf '%s' "$$__rhp" | grep -q "\\\"version\\\"[[:space:]]*:[[:space:]]*\\\"$$1\\\"" || return 1
|  fi
|  return 0
|}
|rb_wait_verified() { # <expect-version> <deadline-sec>
|  __dl=$$(($$(date +%s) + $$2 ))
|  while [ "$$(date +%s)" -lt "$$__dl" ]; do
|    if rb_health_check "$$1"; then log "rollback verify: listener pid $$(rb_port_pids | head -n 1) port $$PORT health OK"; return 0; fi
|    sleep 1
|  done
|  log "rollback verify deadline ($$2s) not met (version gate: $${1:-status-only})"
|  return 1
|}
|rollback() { # <cause> — update only; independent from start/health functions on purpose
|  log "ROLLBACK: $$1"
|  set_phase rolling-back "$$1"
|  if [ "$$LAYOUT" = "pointer" ]; then
|    __cur="$$INSTALL_DIR/current-version"; __prev="$$INSTALL_DIR/previous-version"
|    if [ -f "$$__prev" ]; then
|      __p="$$(tr -d '\\t\\r\\n' < "$$__prev")"
|      printf '%s\\n' "$$__p" > "$$__cur.tmp.$$$$" && mv -f "$$__cur.tmp.$$$$" "$$__cur"
|      log "pointer rolled back to $$__p"
|    else log "no previous-version pointer — rollback limited to stopping the new instance"; fi
|  else
|    __q="$$INSTALL_DIR/$${LOWER_NAME}-assembly-$$TARGET_VERSION.jar"
|    if [ -f "$$__q" ]; then
|      mv -f "$$__q" "$$__q.bak-$$(date '+%Y%m%d-%H%M%S')" && log "quarantined staged jar: $$__q"
|    else log "staged jar not found for quarantine ($$__q)"; fi
|  fi
|  # independent stop of whatever holds the port (own bounded wait, no shared leg fn)
|  "$$LAUNCHER" stop --home "$$DATA_ROOT" --port "$$PORT" >> "$$LOG" 2>&1 || true
|  __dl=$$(($$(date +%s) + 30 ))
|  while [ "$$(date +%s)" -lt "$$__dl" ] && [ -n "$$(rb_port_pids)" ]; do sleep 1; done
|  __rp="$$(rb_port_pids | head -n 1)"
|  if [ -n "$$__rp" ]; then
|    __rcmd="$$(ps -p "$$__rp" -o command= 2>/dev/null || true)"
|    if [ -z "$$__rcmd" ]; then
|      log "rollback stop: listener pid $$__rp cmdline unreadable (fail-closed) - zero signal"
|    else
|      case "$$__rcmd" in
|        *nebflow.Main*|*stand-assembly*|*nebflow-assembly*)
|          case "$$__rcmd" in
|            *"$$DATA_ROOT"*)
|              kill -KILL "$$__rp" 2>/dev/null || true; log "rollback stop: force-killed listener pid $$__rp"; sleep 1 ;;
|            *) log "rollback stop: listener pid $$__rp cmdline lacks data root - zero signal" ;;
|          esac ;;
|        *) log "rollback stop: listener pid $$__rp cmdline is not a stand engine - zero signal" ;;
|      esac
|    fi
|  fi
|  __i=1
|  while [ "$$__i" -le 2 ]; do
|    log "rollback start attempt $$__i/2 via launcher"
|    "$$LAUNCHER" start --home "$$DATA_ROOT" --port "$$PORT" --no-browser >> "$$LOG" 2>&1 || true
|    if rb_wait_verified "$$ROLLBACK_VERSION" "$$HEALTH_DEADLINE"; then
|      set_phase rolled-back "$$1"
|      log "rollback version gate: $${ROLLBACK_VERSION:-status-only}"
|      log "rollback complete - previous version serving (independent verification: process + port + health)"
|      return 0
|    fi
|    __i=$$((__i + 1))
|  done
|  if [ -n "$$ROLLBACK_JAR" ] && [ -f "$$ROLLBACK_JAR" ]; then
|    __java=''
|    if [ -n "$${JAVA_HOME:-}" ] && [ -x "$$JAVA_HOME/bin/java" ]; then __java="$$JAVA_HOME/bin/java"; fi
|    if [ -z "$$__java" ] && command -v java >/dev/null 2>&1; then __java="$$(command -v java)"; fi
|    if [ -n "$$__java" ]; then
|      log "rollback fallback: direct java -jar $$ROLLBACK_JAR"
|      "$$__java" -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 --add-opens java.base/java.lang=ALL-UNNAMED -jar "$$ROLLBACK_JAR" start --home "$$DATA_ROOT" --port "$$PORT" --no-browser >> "$$LOG" 2>&1 || true
|      if rb_wait_verified "$$ROLLBACK_VERSION" 120; then
|        set_phase rolled-back "$$1"
|        log "rollback version gate: $${ROLLBACK_VERSION:-status-only}"
|        log "rollback complete (direct java fallback) - previous version serving"
|        return 0
|      fi
|    else log "rollback fallback: no java executable found"; fi
|  else log "rollback fallback: no rollback jar available for direct java start"; fi
|  __tail="$$(tail -n 20 "$$LOG" 2>/dev/null || true)"
|  __alert="$$APPLY_DIR/ROLLBACK-FAILED-alert.txt"
|  printf 'ROLLBACK-FAILED ROLLBACK FAILED %s\\nhome %s\\nport %s could not be brought back (target rollback version: %s)\\ncause: %s\\nlast log lines (tail -n 20):\\n%s\\nsee log: %s\\n' "$$(date '+%Y-%m-%d %H:%M:%S')" "$$DATA_ROOT" "$$PORT" "$$ROLLBACK_VERSION" "$$1" "$$__tail" "$$LOG" > "$$__alert" 2>/dev/null || true
|  log "rollback alert written: $$__alert"
|  set_phase failed "rollback failed: $$1"
|  log "FATAL: rollback failed - home $$DATA_ROOT port $$PORT (no verified same-home listener/health/version); alert: $$__alert"
|  printf '%s\\n' "$$__tail" | while IFS= read -r __tl; do [ -n "$$__tl" ] && log "FATAL tail: $$__tl"; done
|  return 1
|}
|cleanup_registration() {
|  case "$$(uname -s)" in
|    Darwin)
|      /bin/launchctl bootout "gui/$$(id -u)/$$APPLY_LABEL" >/dev/null 2>&1 || true
|      [ -n "$$APPLY_PLIST" ] && rm -f "$$APPLY_PLIST"
|      ;;
|  esac
|}
|mkdir -p "$$APPLY_DIR" "$$(dirname "$$LOG")"
|trap clear_pause_flag EXIT
|log "=== apply begin (kind=$$KIND port=$$PORT target=$${TARGET_VERSION:-none} layout=$$LAYOUT pid=$$$$ ppid=$$PPID) ==="
|set_phase running
|if ! run_hook pre-stop "$$PRE_STOP_HOOK"; then
|  set_phase failed "pre-stop hook failed; old instance NOT stopped"
|  log "pre-stop hook failed - old instance NOT stopped, no stop signal sent"
|  cleanup_registration
|  exit 6
|fi
|if ! stop_old; then
|  __stop_cause="$${STOP_ERROR:-stop leg failed (port $$PORT still held)}"
|  if [ "$$KIND" = "update" ]; then
|    rollback "$$__stop_cause" || true
|    cleanup_registration
|    exit 3
|  fi
|  set_phase failed "$$__stop_cause"
|  cleanup_registration
|  exit 3
|fi
|set_phase stopped
|if ! start_new; then
|  if [ "$$KIND" = "update" ]; then
|    rollback "new version failed the health gate" || true
|    cleanup_registration
|    exit 4
|  fi
|  set_phase failed "start leg failed the health gate"
|  cleanup_registration
|  exit 4
|fi
|if ! post_start_gate; then
|  if [ "$$KIND" = "update" ]; then
|    rollback "new version failed the post-start gate" || true
|    cleanup_registration
|    exit 4
|  fi
|  set_phase failed "post-start gate failed"
|  cleanup_registration
|  exit 4
|fi
|set_phase done
|log "=== apply done ==="
|cleanup_registration
|exit 0
|""".stripMargin
  end renderBash

  // ── Windows PowerShell 面（与 bash 面同构）─────────────────────────────

  /** PS 单引号安全化。 */
  private def ps(s: String): String = s.replace("'", "''")

  def renderPowerShell(plan: Plan): String =
    val oldPidNote = plan.oldPid.map(p => s" oldPid=$p").getOrElse("")
    val tv = plan.targetVersion.map(v => s"""$$TargetVersion = '${ps(v)}'""").getOrElse("$TargetVersion = $null")
    val rv =
      plan.rollbackVersion.map(v => s"""$$RollbackVersion = '${ps(v)}'""").getOrElse(s"$$RollbackVersion = $$null")
    // 编码契约（编码事故批 2026-12-02）：本模板**只准 ASCII** —— PS 5.1 对无 BOM 文件按
    // ANSI 读，中文注释即语法错（12-02 01:10 第 71 行事故）。写点另有 BOM 兜底闸，但
    // 渲染面以纯 ASCII 为第一契约，注释一律英文。
    val oldPidVar = plan.oldPid.map(p => s"$$OldPid = $p").getOrElse(s"$$OldPid = $$null")
    val preStop =
      plan.preStopHook.map(h => s"$$PreStopHook = '${ps(h)}'").getOrElse(s"$$PreStopHook = $$null")
    val postStart =
      plan.postStartHook.map(h => s"$$PostStartHook = '${ps(h)}'").getOrElse(s"$$PostStartHook = $$null")
    val postKeys =
      if plan.postStartHealthKeys.isEmpty then "$PostStartHealthKeys = @()"
      else s"$$PostStartHealthKeys = @(${plan.postStartHealthKeys.map(k => s"'${ps(k)}'").mkString(", ")})"
    val postMarker =
      plan.postStartLogMarker.map(m => s"$$PostStartLogMarker = '${ps(m)}'").getOrElse(s"$$PostStartLogMarker = $$null")
    val postLogDl = s"$$PostStartLogDeadlineSec = ${plan.postStartLogDeadlineSec}"
    val rbJar =
      plan.rollbackJar.map(j => s"$$RollbackJar = '${ps(j)}'").getOrElse(s"$$RollbackJar = $$null")
    s"""# stand detached apply (Windows) - GENERATED by nebflow.cli.DetachedApply (ledger #916); do not edit
|# kind=${plan.kind.wire} port=${plan.port} target=${plan.targetVersion.getOrElse(
        "-"
      )} layout=${plan.layout.wire} gen=${plan.generation}$oldPidNote
|$$ErrorActionPreference = 'Continue'
|$$Kind = '${ps(plan.kind.wire)}'
|$$Port = ${plan.port}
|$tv
|$rv
|$preStop
|$postStart
|$postKeys
|$postMarker
|$postLogDl
|$rbJar
|$$Layout = '${ps(plan.layout.wire)}'
|$$LowerName = '${ps(Branding.lowerName)}'
|$$InstallDir = '${ps(plan.installDir.toString)}'
|$$Launcher = '${ps(plan.launcher)}'
|$$DataRoot = '${ps(plan.dataRoot.toString)}'
|$$ApplyDir = Join-Path $$DataRoot 'apply'
|$$Log = Join-Path $$DataRoot 'logs\\apply-restart.log'
|$$State = Join-Path $$ApplyDir 'state.json'
|$$TaskName = '${ps(plan.winTask)}'
|$$StopDeadlineSec = ${plan.stopDeadlineSec}
|$$HealthDeadlineSec = ${plan.healthDeadlineSec}
|$oldPidVar
|$$HealthUrl = "http://127.0.0.1:$$Port/api/health"
|$$PauseFlag = Join-Path $$DataRoot 'logs\\watchdog-paused'
|$$LockFile = Join-Path $$DataRoot 'db\\INSTANCE.lock'
|$$LogBaseStand = 0
|$$LogBaseDaemon = 0
|# OS-managed jobs start with a fresh env - the engine facts must be rebuilt HERE,
|# or the launcher/engine silently falls back to the default root/port (production
|# only survives by coincidence; sandbox/custom roots would target the wrong home).
|$$env:STAND_HOME = '${ps(plan.dataRoot.toString)}'
|$$env:STAND_GATEWAY_PORT = '${plan.port}'
|$$env:NEBFLOW_GATEWAY_PORT = '${plan.port}'
|
|function Log([string]$$m) {
|  Add-Content -Path $$Log -Value ("{0} apply: {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $$m)
|}
|function SetPhase([string]$$p, [string]$$cause) {
|  $$o = [ordered]@{ kind = $$Kind; phase = $$p; port = $$Port }
|  if ($$TargetVersion) { $$o['targetVersion'] = $$TargetVersion }
|  $$o['cause'] = $$cause
|  $$o['ts'] = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
|  $$tmp = "$$State.tmp.$$PID"
|  $$o | ConvertTo-Json -Compress | Set-Content -Path $$tmp -Encoding UTF8
|  Move-Item -Force $$tmp $$State
|}
|function ClearPauseFlag([string]$$why) {
|  try {
|    if (Test-Path -LiteralPath $$PauseFlag) {
|      Remove-Item -LiteralPath $$PauseFlag -Force -ErrorAction Stop
|      Log "watchdog pause flag REMOVED ($$why)"
|    }
|  } catch { Log "WARN: watchdog pause flag removal failed ($$why): $$_" }
|}
|function Invoke-Hook([string]$$phase, [string]$$hookPath) {
|  if (-not $$hookPath) { return $$true }
|  if (-not (Test-Path -LiteralPath $$hookPath)) { Log "hook[$$phase] MISSING: $$hookPath"; return $$false }
|  $$env:STAND_UPDATE_PHASE = $$phase
|  if ($$TargetVersion) { $$env:STAND_UPDATE_TARGET_VERSION = $$TargetVersion }
|  Log "hook[$$phase]: $$hookPath"
|  $$rc = 1
|  try {
|    $$ext = [System.IO.Path]::GetExtension($$hookPath).ToLowerInvariant()
|    if ($$ext -eq '.ps1') {
|      $$psExe = Join-Path $$PSHOME 'powershell.exe'
|      & $$psExe -NoProfile -ExecutionPolicy Bypass -File $$hookPath 2>&1 | ForEach-Object { Log "hook[$$phase]: $$_" }
|      $$rc = $$LASTEXITCODE
|    } else {
|      & $$hookPath 2>&1 | ForEach-Object { Log "hook[$$phase]: $$_" }
|      $$rc = $$LASTEXITCODE
|      if ($$null -eq $$rc) { $$rc = 0 }
|    }
|  } catch {
|    Log "hook[$$phase] EXCEPTION: $$_"
|    return $$false
|  }
|  Log "hook[$$phase] exit=$$rc"
|  return ($$rc -eq 0)
|}
|function PortFree {
|  try {
|    $$c = New-Object Net.Sockets.TcpClient
|    $$r = $$c.ConnectAsync('127.0.0.1', $$Port).Wait(500)
|    $$c.Close()
|    return -not $$r
|  } catch { return $$true }
|}
|function LockOwnerAlive {
|  $$lp = GetLockPid
|  if ($$null -eq $$lp) { return $$null }
|  try { if (Get-Process -Id $$lp -ErrorAction Stop) { return $$true } } catch {}
|  return $$false
|}
|function LockFileHeld {
|  if (-not (Test-Path -LiteralPath $$LockFile)) { return $$false }
|  # The lock record names its owner pid: a dead owner means the instance lock is released
|  # even if a stale handle/share state still lingers on the file (observed on Windows
|  # right after a forced kill). Unknown owner => keep probing the exclusive open.
|  if ((LockOwnerAlive) -eq $$false) { return $$false }
|  try {
|    $$fs = [System.IO.File]::Open($$LockFile, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
|    $$fs.Close()
|    return $$false
|  } catch { return $$true }
|}
|function GetLockPid {
|  try {
|    $$raw = Get-Content -LiteralPath $$LockFile -Raw -ErrorAction Stop
|    $$j = $$raw | ConvertFrom-Json
|    if ($$null -ne $$j.pid) { return [long]$$j.pid }
|  } catch {}
|  return $$null
|}
|function GetProcCmdline([long]$$procId) {
|  try {
|    $$p = Get-CimInstance Win32_Process -Filter "ProcessId=$$procId" -ErrorAction Stop
|    if ($$p -and $$p.CommandLine) { return [string]$$p.CommandLine }
|  } catch {}
|  return $$null
|}
|function IsVerifiedStandProc([long]$$procId) {
|  # P2-2: unreadable cmdline is fail-closed (only our own apply-script pid is named).
|  $$cmd = GetProcCmdline $$procId
|  if (-not $$cmd) {
|    if ($$procId -eq $$PID) { Log "identity gate: pid $$procId is this apply script itself - not a stand engine"; return $$false }
|    Log "identity gate: pid $$procId cmdline unreadable - fail-closed"
|    return $$false
|  }
|  if ($$cmd -notmatch 'nebflow\\.Main|stand-assembly|nebflow-assembly') { return $$false }
|  if ($$cmd -notmatch [regex]::Escape($$DataRoot)) { return $$false }
|  return $$true
|}
|function HealthOk([string]$$ExpectVersion) {
|  try { $$h = Invoke-RestMethod -Uri $$HealthUrl -TimeoutSec 3 } catch { return $$false }
|  if ("$$($$h.status)" -ne 'ok') { return $$false }
|  if ($$ExpectVersion -and "$$($$h.version)" -ne $$ExpectVersion) { return $$false }
|  return $$true
|}
|function WaitHealth([int]$$sec, [string]$$label, [string]$$ExpectVersion) {
|  $$dl = (Get-Date).AddSeconds($$sec)
|  while ((Get-Date) -lt $$dl) {
|    if (HealthOk $$ExpectVersion) { Log "$${label}: health OK"; return $$true }
|    Start-Sleep -Seconds 1
|  }
|  Log "$${label}: health deadline ($$sec s) exceeded (version gate: $$(if ($$ExpectVersion) { $$ExpectVersion } else { 'status-only' }))"
|  return $$false
|}
|function WaitPostStartHealthKeys([int]$$sec) {
|  if ($$PostStartHealthKeys.Count -eq 0) { return $$true }
|  $$dl = (Get-Date).AddSeconds($$sec)
|  $$last = 'not polled'
|  while ((Get-Date) -lt $$dl) {
|    try { $$h = Invoke-RestMethod -Uri $$HealthUrl -TimeoutSec 4 } catch { $$h = $$null }
|    if ($$null -ne $$h) {
|      $$names = @($$h.PSObject.Properties.Name)
|      $$missing = @($$PostStartHealthKeys | Where-Object { $$names -notcontains $$_ })
|      if ($$missing.Count -eq 0) { Log "post-start health keys OK: $$($$PostStartHealthKeys -join ',')"; return $$true }
|      $$last = "missing keys: $$($$missing -join ',')"
|    } else { $$last = 'no HTTP health payload' }
|    Start-Sleep -Seconds 1
|  }
|  Log "post-start health keys deadline ($$sec s): $$last"
|  return $$false
|}
|function ReadLogTail([string]$$path, [long]$$fromByte) {
|  try {
|    $$fs = [System.IO.File]::Open($$path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
|    try {
|      if ($$fromByte -lt 0) { $$fromByte = 0 }
|      if ($$fromByte -gt $$fs.Length) { $$fromByte = 0 }
|      if ($$fromByte -ge $$fs.Length) { return '' }
|      [void]$$fs.Seek($$fromByte, [System.IO.SeekOrigin]::Begin)
|      $$sr = New-Object System.IO.StreamReader($$fs, [System.Text.Encoding]::UTF8)
|      return $$sr.ReadToEnd()
|    } finally { $$fs.Close() }
|  } catch { return '' }
|}
|function GetLogFileLen([string]$$path) {
|  try { if (Test-Path -LiteralPath $$path) { return [long](Get-Item -LiteralPath $$path).Length } } catch {}
|  return [long]0
|}
|function CaptureLogMarkerBaseline {
|  # P2-1: snapshot log sizes right before starting the new instance; only new content counts.
|  Set-Variable -Scope Script -Name LogBaseStand -Value (GetLogFileLen (Join-Path $$DataRoot 'logs\\stand.log'))
|  Set-Variable -Scope Script -Name LogBaseDaemon -Value (GetLogFileLen (Join-Path $$DataRoot 'logs\\daemon.out'))
|}
|function CheckLogForNewMarker([string]$$path, [long]$$base) {
|  if (-not (Test-Path -LiteralPath $$path)) { return $$false }
|  try {
|    $$cur = [long](Get-Item -LiteralPath $$path).Length
|    if ($$cur -lt $$base) { $$base = 0 }
|    if ($$cur -le $$base) { return $$false }
|    $$newText = ReadLogTail $$path $$base
|    $$idx = $$newText.IndexOf($$PostStartLogMarker, [System.StringComparison]::Ordinal)
|    if ($$idx -ge 0) {
|      $$snippetLen = [Math]::Min(300, $$newText.Length - $$idx)
|      $$snippet = $$newText.Substring($$idx, $$snippetLen).Trim()
|      Log "post-start log marker FOUND in $$path (new content after byte $$base): $$snippet"
|      return $$true
|    }
|  } catch {}
|  return $$false
|}
|function WaitPostStartLogMarker {
|  if (-not $$PostStartLogMarker) { return $$true }
|  $$dl = (Get-Date).AddSeconds($$PostStartLogDeadlineSec)
|  while ((Get-Date) -lt $$dl) {
|    if (CheckLogForNewMarker (Join-Path $$DataRoot 'logs\\stand.log') $$LogBaseStand) { return $$true }
|    if (CheckLogForNewMarker (Join-Path $$DataRoot 'logs\\daemon.out') $$LogBaseDaemon) { return $$true }
|    Start-Sleep -Seconds 2
|  }
|  Log "post-start log marker '$$PostStartLogMarker' NOT found in NEW log content within $$PostStartLogDeadlineSec s"
|  return $$false
|}
|function PostStartGate {
|  if (-not (WaitPostStartHealthKeys $$HealthDeadlineSec)) { return $$false }
|  if (-not (Invoke-Hook 'post-start' $$PostStartHook)) { return $$false }
|  if (-not (WaitPostStartLogMarker)) { return $$false }
|  return $$true
|}
|function Remove-TaskIfOurs {
|  # Delete the task ONLY if it is owned by THIS registration (its Exec points at
|  # this apply script's path); query failure / mismatch => leave it in place and
|  # log - never delete another apply's task (residual-task batch 2026-12-01).
|  try {
|    $$ownPath = Join-Path $$ApplyDir 'apply-restart.ps1'
|    $$xml = (schtasks /Query /TN $$TaskName /XML 2>$$null | Out-String)
|    if ($$xml -and $$xml.Contains($$ownPath)) {
|      schtasks /Delete /F /TN $$TaskName 2>&1 | Out-Null
|      Log "apply task deleted (owned guard: script path matched)"
|    } else { Log "apply task left in place (missing or not owned by this apply script)" }
|  } catch { Log "apply task cleanup skipped: $$_" }
|}
|function GetListenerPid {
|  # netstat -ano reverse lookup: the pid LISTENING on $$Port, or $$null.
|  $$rows = (netstat -ano -p tcp 2>$$null | Out-String)
|  foreach ($$line in ($$rows -split "`r?`n")) {
|    $$cols = $$line.Trim() -split '\\s+'
|    if ($$cols.Count -ge 5 -and $$cols[0] -eq 'TCP' -and $$cols[3] -eq 'LISTENING') {
|      $$addr = $$cols[1]
|      $$idx = $$addr.LastIndexOf(':')
|      if ($$idx -gt 0 -and $$addr.Substring($$idx + 1) -eq "$$Port") { return [long]$$cols[$$cols.Count - 1] }
|    }
|  }
|  return $$null
|}
|function RbListenerPid {
|  $$rows = (netstat -ano -p tcp 2>$$null | Out-String)
|  foreach ($$line in ($$rows -split "`r?`n")) {
|    $$cols = $$line.Trim() -split '\\s+'
|    if ($$cols.Count -ge 5 -and $$cols[0] -eq 'TCP' -and $$cols[3] -eq 'LISTENING') {
|      $$addr = $$cols[1]
|      $$idx = $$addr.LastIndexOf(':')
|      if ($$idx -gt 0 -and $$addr.Substring($$idx + 1) -eq "$$Port") { return [long]$$cols[$$cols.Count - 1] }
|    }
|  }
|  return $$null
|}
|function RbHealth([string]$$ExpectVersion) {
|  $$lp = RbListenerPid
|  if ($$null -eq $$lp) { return @{ Ok = $$false; Why = 'no listener on port'; Pid = $$null } }
|  $$alive = $$false
|  try { $$alive = ($$null -ne (Get-Process -Id $$lp -ErrorAction Stop)) } catch { $$alive = $$false }
|  if (-not $$alive) { return @{ Ok = $$false; Why = "listener pid $$lp process not alive"; Pid = $$lp } }
|  if (-not (IsVerifiedStandProc $$lp)) { return @{ Ok = $$false; Why = "listener pid $$lp failed same-home identity check for $$DataRoot"; Pid = $$lp } }
|  try {
|    $$r = Invoke-WebRequest -Uri $$HealthUrl -UseBasicParsing -TimeoutSec 3
|    if ([int]$$r.StatusCode -ne 200) { return @{ Ok = $$false; Why = "HTTP $$($$r.StatusCode)"; Pid = $$lp } }
|    $$j = $$r.Content | ConvertFrom-Json
|    if ("$$($$j.status)" -ne 'ok') { return @{ Ok = $$false; Why = "status=$$($$j.status)"; Pid = $$lp } }
|    if ($$ExpectVersion -and "$$($$j.version)" -ne $$ExpectVersion) { return @{ Ok = $$false; Why = "version=$$($$j.version) != $$ExpectVersion"; Pid = $$lp } }
|    return @{ Ok = $$true; Why = "listener pid $$lp port $$Port health 200 ok version=$$($$j.version)"; Pid = $$lp }
|  } catch { return @{ Ok = $$false; Why = "health error: $$_"; Pid = $$lp } }
|}
|function RbWaitVerified([string]$$ExpectVersion, [int]$$sec) {
|  $$dl = (Get-Date).AddSeconds($$sec)
|  $$last = 'not polled'
|  while ((Get-Date) -lt $$dl) {
|    $$v = RbHealth $$ExpectVersion
|    if ($$v.Ok) { Log "rollback verify: $$($$v.Why)"; return $$true }
|    $$last = $$v.Why
|    Start-Sleep -Seconds 1
|  }
|  Log "rollback verify deadline ($$sec s): $$last"
|  return $$false
|}
|$$StopError = $$null
|function StopOld {
|  Set-Variable -Scope Script -Name StopError -Value $$null
|  Log "stop leg: $$Launcher stop --home $$DataRoot --port $$Port$oldPidNote"
|  $$stopOut = @(& $$Launcher stop --home $$DataRoot --port $$Port 2>&1 | ForEach-Object { $$line = "$$_"; Log "stop: $$line"; $$line })
|  $$stopRc = $$LASTEXITCODE
|  if ($$stopRc -ne 0) {
|    $$lastErr = ($$stopOut | Where-Object { $$_ -and $$_.Trim() } | Select-Object -Last 1)
|    $$errMsg = if ($$lastErr) { "stop leg rc=$${stopRc} - $${lastErr}" } else { "stop leg rc=$${stopRc}" }
|    Set-Variable -Scope Script -Name StopError -Value $$errMsg
|    Log "stop leg failed ($$errMsg)"
|  }
|  $$dl = (Get-Date).AddSeconds($$StopDeadlineSec)
|  while ((Get-Date) -lt $$dl) {
|    if ((PortFree) -and (-not (LockFileHeld))) {
|      Log "stop leg: port $$Port free and instance lock released"
|      return $$true
|    }
|    Start-Sleep -Seconds 1
|  }
|  $$portFreeNow = PortFree
|  $$lockHeldNow = LockFileHeld
|  Log "stop leg: after $$StopDeadlineSec s portFree=$$portFreeNow lockHeld=$$lockHeldNow"
|  # Identity-gated force-stop fallback. Only the plan oldPid (listener pid or the pid
|  # recorded in db/INSTANCE.lock) whose command line verifies as this data root may be
|  # force-stopped; identity mismatch or missing oldPid => zero signal.
|  $$candidates = @()
|  $$lp = GetListenerPid
|  if ($$null -ne $$lp) { $$candidates += [long]$$lp }
|  $$lockPid = GetLockPid
|  if ($$null -ne $$lockPid) { $$candidates += [long]$$lockPid }
|  $$candidates = @($$candidates | Select-Object -Unique)
|  $$forceTarget = $$null
|  if ($$null -ne $$OldPid) {
|    foreach ($$cand in $$candidates) { if ($$cand -eq $$OldPid) { $$forceTarget = $$cand } }
|  }
|  if ($$null -ne $$forceTarget) {
|    if (-not (IsVerifiedStandProc $$forceTarget)) {
|      $$why = "stop leg fallback: identity gate failed - pid $$forceTarget cmdline does not verify as this data root, zero signal"
|      Set-Variable -Scope Script -Name StopError -Value $$why
|      Log $$why
|    } else {
|      Log "stop leg fallback: pid $$forceTarget == plan oldPid (listener/lock identity verified) - force Stop-Process"
|      try {
|        Stop-Process -Id $$forceTarget -Force -ErrorAction Stop
|        Log "stop leg fallback: Stop-Process sent to pid $$forceTarget"
|      } catch {
|        $$forceErr = "cannot force-stop pid $$forceTarget (access denied?): $$_"
|        Set-Variable -Scope Script -Name StopError -Value $$forceErr
|        Log "stop leg fallback: $$forceErr"
|      }
|      $$dl2 = (Get-Date).AddSeconds(30)
|      while ((Get-Date) -lt $$dl2) {
|        if ((PortFree) -and (-not (LockFileHeld))) {
|          Log "stop leg fallback: port $$Port free and instance lock released after force-stop"
|          return $$true
|        }
|        Start-Sleep -Seconds 1
|      }
|      Log "stop leg fallback: port $$Port free=$$(PortFree) lockHeld=$$(LockFileHeld) after force-stop"
|    }
|  } else {
|    Log "stop leg fallback: identity gate NOT met (candidates=$$($$candidates -join ',') plan oldPid=$$OldPid) - zero signal, no force-stop"
|  }
|  if (-not $$StopError) {
|    if ($$portFreeNow -and $$lockHeldNow) {
|      Set-Variable -Scope Script -Name StopError -Value "stop leg timed out: port $$Port free but instance lock still held"
|    } else {
|      Set-Variable -Scope Script -Name StopError -Value "stop leg timed out after $$StopDeadlineSec s (port $$Port still held)"
|    }
|  }
|  return $$false
|}
|function StartNew {
|  CaptureLogMarkerBaseline
|  Log "start leg: $$Launcher start --home $$DataRoot --port $$Port"
|  & $$Launcher start --home $$DataRoot --port $$Port 2>&1 | ForEach-Object { Log "start: $$_" }
|  return (WaitHealth $$HealthDeadlineSec 'start leg' $$TargetVersion)
|}
|function Rollback([string]$$cause) {
|  Log "ROLLBACK: $$cause"
|  SetPhase 'rolling-back' $$cause
|  if ($$Layout -eq 'pointer') {
|    $$cur = Join-Path $$InstallDir 'current-version'
|    $$prev = Join-Path $$InstallDir 'previous-version'
|    if (Test-Path $$prev) {
|      $$p = (Get-Content $$prev -Raw).Trim()
|      $$tmp = "$$cur.tmp.$$PID"
|      Set-Content -Path $$tmp -Value $$p -Encoding ASCII
|      Move-Item -Force $$tmp $$cur
|      Log "pointer rolled back to $$p"
|    } else { Log 'no previous-version pointer - rollback limited to stopping the new instance' }
|  } else {
|    $$q = Join-Path $$InstallDir ($$LowerName + '-assembly-' + $$TargetVersion + '.jar')
|    if (Test-Path $$q) {
|      Move-Item -Force $$q ($$q + '.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
|      Log "quarantined staged jar: $$q"
|    } else { Log "staged jar not found for quarantine ($$q)" }
|  }
|  # Independent rollback: own stop / own start attempts / own verification
|  # (process + port + health). Never shares the normal start/stop leg functions.
|  try { & $$Launcher stop --home $$DataRoot --port $$Port 2>&1 | ForEach-Object { Log "rollback stop: $$_" } } catch { Log "rollback stop: $$_" }
|  $$dl = (Get-Date).AddSeconds(30)
|  while ((Get-Date) -lt $$dl) {
|    if ($$null -eq (RbListenerPid)) { break }
|    Start-Sleep -Seconds 1
|  }
|  $$lp0 = RbListenerPid
|  if ($$null -ne $$lp0) {
|    if (-not (IsVerifiedStandProc $$lp0)) {
|      Log "rollback stop: listener pid $$lp0 failed identity gate (unreadable cmdline or not this data root) - zero signal"
|    } else {
|      try { Stop-Process -Id $$lp0 -Force -ErrorAction Stop; Log "rollback stop: force-stopped listener pid $$lp0" } catch { Log "rollback stop: force-stop failed: $$_" }
|      Start-Sleep -Seconds 2
|    }
|  }
|  for ($$i = 1; $$i -le 2; $$i++) {
|    Log "rollback start attempt $$i/2 via launcher"
|    try { & $$Launcher start --home $$DataRoot --port $$Port --no-browser 2>&1 | ForEach-Object { Log "rollback start[$$i]: $$_" } } catch { Log "rollback start[$$i]: $$_" }
|    if (RbWaitVerified $$RollbackVersion $$HealthDeadlineSec) {
|      SetPhase 'rolled-back' $$cause
|      Log "rollback version gate: $$(if ($$RollbackVersion) { $$RollbackVersion } else { 'status-only' })"
|      Log 'rollback complete - previous version serving (independent verification: process + port + health)'
|      return $$true
|    }
|    Start-Sleep -Seconds 2
|  }
|  if ($$RollbackJar -and (Test-Path -LiteralPath $$RollbackJar)) {
|    $$java = $$null
|    if ($$env:JAVA_HOME) {
|      $$jcand = Join-Path $$env:JAVA_HOME 'bin\\java.exe'
|      if (Test-Path -LiteralPath $$jcand) { $$java = $$jcand }
|    }
|    if (-not $$java) {
|      try {
|        $$w = & where.exe java 2>$$null | Select-Object -First 1
|        if ($$w) { $$java = [string]$$w }
|      } catch {}
|    }
|    if (-not $$java) { $$java = 'java' }
|    Log "rollback fallback: direct java -jar $$RollbackJar"
|    try { & $$java -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 --add-opens java.base/java.lang=ALL-UNNAMED -jar $$RollbackJar start --home $$DataRoot --port $$Port --no-browser 2>&1 | ForEach-Object { Log "rollback direct: $$_" } } catch { Log "rollback direct: $$_" }
|    if (RbWaitVerified $$RollbackVersion 120) {
|      SetPhase 'rolled-back' $$cause
|      Log "rollback version gate: $$(if ($$RollbackVersion) { $$RollbackVersion } else { 'status-only' })"
|      Log 'rollback complete (direct java fallback) - previous version serving'
|      return $$true
|    }
|  } else { Log 'rollback fallback: no rollback jar available for direct java start' }
|  $$alert = Join-Path $$ApplyDir 'ROLLBACK-FAILED-alert.txt'
|  $$tailLines = @(Get-Content -LiteralPath $$Log -Tail 20 -ErrorAction SilentlyContinue)
|  $$tail = ($$tailLines -join "`n")
|  try {
|    $$txt = "ROLLBACK-FAILED ROLLBACK FAILED $$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')`nhome $$DataRoot`nport $$Port could not be brought back (target rollback version: $$RollbackVersion)`ncause: $$cause`nlast log lines (tail 20):`n$$tail`nsee log: $$Log`n"
|    Set-Content -LiteralPath $$alert -Value $$txt -Encoding UTF8
|    Log "rollback alert written: $$alert"
|  } catch { Log "rollback alert write failed: $$_" }
|  SetPhase 'failed' "rollback failed: $$cause"
|  Log "FATAL: rollback failed - home $$DataRoot port $$Port (no verified same-home listener/health/version); alert: $$alert"
|  foreach ($$tl in $$tailLines) { if ($$tl) { Log "FATAL tail: $$tl" } }
|  return $$false
|}
|New-Item -ItemType Directory -Force -Path $$ApplyDir, (Split-Path $$Log) | Out-Null
|Log "=== apply begin (kind=$$Kind port=$$Port target=$$TargetVersion layout=$$Layout pid=$$PID) ==="
|try {
|  SetPhase 'running' ''
|  if (-not (Invoke-Hook 'pre-stop' $$PreStopHook)) {
|    SetPhase 'failed' 'pre-stop hook failed; old instance NOT stopped'
|    Log 'pre-stop hook failed - old instance NOT stopped, no stop signal sent'
|    Remove-TaskIfOurs
|    exit 6
|  }
|  if (-not (StopOld)) {
|    $$stopCause = if ($$StopError) { $$StopError } else { 'stop leg failed (port still held)' }
|    if ($$Kind -eq 'update') { [void](Rollback $$stopCause); Remove-TaskIfOurs; exit 3 }
|    SetPhase 'failed' $$stopCause
|    Remove-TaskIfOurs
|    exit 3
|  }
|  SetPhase 'stopped' ''
|  if (-not (StartNew)) {
|    if ($$Kind -eq 'update') { [void](Rollback 'new version failed the health gate'); Remove-TaskIfOurs; exit 4 }
|    SetPhase 'failed' 'start leg failed the health gate'
|    Remove-TaskIfOurs
|    exit 4
|  }
|  if (-not (PostStartGate)) {
|    if ($$Kind -eq 'update') { [void](Rollback 'new version failed the post-start gate'); Remove-TaskIfOurs; exit 4 }
|    SetPhase 'failed' 'post-start gate failed'
|    Remove-TaskIfOurs
|    exit 4
|  }
|  SetPhase 'done' ''
|  Log '=== apply done ==='
|  Remove-TaskIfOurs
|  exit 0
|} finally {
|  ClearPauseFlag 'finally (always clear watchdog pause flag)'
|}
|""".stripMargin

  end renderPowerShell

  /** 便利装配：从当前进程环境推断 Plan（launcher/安装根/布局/端口/数据根全解析）。 */
  def defaultPlan(kind: Kind, port: Int, targetVersion: Option[String], oldPid: Option[Long]): Either[String, Plan] =
    val env = sys.env
    val isWindows = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")
    nebflow.core.RestartHelper.resolveLauncher(env, sys.props.getOrElse("user.home", ""), isWindows) match
      case None =>
        Left(
          "stand launcher not found (posix: ~/.stand/bin/stand; windows: %LOCALAPPDATA%\\stand\\stand.cmd; override: STAND_LAUNCHER)"
        )
      case Some(l) =>
        val installDir = installDirOf(l)
        Right(
          Plan(
            kind = kind,
            dataRoot = PathUtil.dataRoot,
            installDir = installDir,
            launcher = l,
            port = port,
            layout = detectLayout(installDir),
            targetVersion = targetVersion,
            oldPid = oldPid
          )
        )
    end match
  end defaultPlan
end DetachedApply
