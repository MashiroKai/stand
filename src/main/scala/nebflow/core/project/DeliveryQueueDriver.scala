// scalafix:off DisableSyntax.return
package nebflow.core.project

import io.circe.generic.semiauto.deriveCodec
import io.circe.parser.decode
import io.circe.syntax.*
import nebflow.core.delegate.DelegateRegistry
import nebflow.core.project.ChangeQueueModels.*
import nebflow.core.project.DeliveryMergeCoordinator.BranchPolicy
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, StandardOpenOption}
import java.time.Instant
import java.util.UUID

import scala.collection.mutable.ListBuffer
import scala.concurrent.duration.*
import scala.util.{Failure, Success, Try}

/**
 * 队列驱动（#5336-M2，openspec unified-delivery-pipeline P1/P3/P4）：
 * 把「入队 → acquireRound → 合并结果上的门检 → landCandidate → reconcilePendingIntents」
 * 真正接上线。事件触发（委托完成入队后 kick）与看门狗周期触发（[[DeliveryWatchdog]]）
 * 双触发；同一队列同一时刻只有一个 round（lease 串行）；目标线中途推进 ⇒ 作废重测。
 *
 * 模式口径（作者裁定 2026-12-14 + 2026-12-16 自动合并铁律）：
 *  - A（缺省）：引擎不建工作树。委托回报的分支/提交锚点仍可入队；预检（合并结果 +
 *    门检，不占租约）全绿后弹作者确认卡（[[MergeCardSink]]），作者确认才落线
 *    （[[confirmAuthor]]）。预检失败不出卡，直接交回 NeedsRevision。
 *  - B（项目显式打开）：建托管工作树并自动 acquire/预检/落线/回收。
 *  - 受保护目标两模式必问作者，永不自动合。
 *  - 源分支头已是目标线祖先 ⇒ 不落（交给 M1 收口对账）。
 *  - acceptCheck 缺失 / 仅 manifest-only ⇒ 不落、显式 GATE_NOT_CONFIGURED 报警（面板可见）。
 */
object DeliveryQueueDriver:

  private val logger = NebflowLogger.forName("stand.delivery.driver")

  /**
   * 门检硬上限：20 分钟。依据：M1 默认租约 leaseTtlMinutes=30（runOnce leaseMs 30min），门检 +
   * 落线/清理必须落在租约内，留 10 分钟余量；上限不超过租约 30 分钟。
   */
  private[project] val GateTimeoutMs: Long = 20L * 60L * 1000L
  private[project] val GateTimeoutExitCode: Int = 124
  /** 驱动合并结果树的口令文件（放在临时目录、树外；check-delivery.py 据此显式放行清单预检）。 */
  private[project] val DriverMergeMarkerName: String = ".stand-queue-driver-merge-result"
  private[project] val DriverMergeMarkerText: String = "delivery-queue-driver merge-result tree"
  /** 本仓 sbt 互斥槽约定：/d/stand-tmp/sbt-slot + owner.txt；owner.txt 闲置 >120 分钟视为遗弃锁。 */
  private[project] val SbtSlotStaleMs: Long = 120L * 60L * 1000L
  private[project] val SbtSlotPollMs: Long = 30L * 1000L

  final case class GateResolution(command: Option[String], source: String, warning: Option[String])

  final case class MergeCardRequest(
    workspace: String,
    changeId: String,
    revision: Int,
    taskId: String,
    worktreeId: String,
    project: String,
    sourceBranch: String,
    sourceSha: String,
    targetRef: String,
    targetBaseSha: String,
    candidateSha: String,
    gateCommand: String,
    isProtectedTarget: Boolean,
    policyVersion: Int,
    summary: String
  )

  trait MergeCardSink:
    /** 发作者确认卡；成功返回 requestId（确认后由 sink 侧回调 [[confirmAuthor]]）。 */
    def requestAuthorConfirmation(req: MergeCardRequest): Either[String, String]

  object MergeCardSink:
    val none: MergeCardSink = _ => Left("CARD_SINK_UNAVAILABLE")

  /** 门检结果；timedOut=true 表示超出上限被杀（退出码 [[GateTimeoutExitCode]]），与普通非零退出区分。
    * durationMs = 门检真实耗时（台账 #5608 耗时记录点；0 = 未计量，如 sbt 槽等待失败）。 */
  final case class GateResult(exit: Int, output: String, timedOut: Boolean = false, durationMs: Long = 0L)

  trait GateRunner:
    def run(dir: Path, command: String, timeoutMs: Long): GateResult

  object GateRunner:
    object Shell extends GateRunner:
      def run(dir: Path, command: String, timeoutMs: Long): GateResult = runGateWithSbtSlot(dir, command, timeoutMs)

  final case class PrecheckResult(
    changeId: String,
    revision: Int,
    sourceSha: String,
    targetBaseSha: String,
    candidateSha: String,
    gateCommand: String,
    policyVersion: Int,
    createdAt: String
  )

  object PrecheckResult:
    given io.circe.Codec[PrecheckResult] = deriveCodec

  final case class DriverNotes(processed: List[String], notes: List[String])

  private[project] final case class PrecheckOutcome(
    status: String, // ready | conflict | gate_failed | drift | git_error
    reasonCode: String,
    detail: String,
    candidateSha: Option[String] = None,
    targetBaseSha: Option[String] = None,
    conflictFiles: List[String] = Nil,
    /** 门检真实耗时（台账 #5608）：只在门检真实跑过（ready/gate_failed/gate_timeout）时带值。 */
    gateDurationMs: Option[Long] = None
  )

  // ── M1 接线点（单点调用） ──────────────────────────────────────────────
  /**
   * M1 收口对账（[[ChangeAcceptanceEngine.reconcileQueuedChanges]]）的单点接线：启动对账与
   * 看门狗每个周期在取 round 之前先调用它（已合入/只读批收口、superseded、过期租约释放、
   * repoId/queueKey 归一）。返回的 CloseoutReport 记一行可观测日志。
   */
  def reconcileBeforeQueue(
    workspace: Path,
    nowMs: Long = System.currentTimeMillis()
  ): ChangeAcceptanceEngine.CloseoutReport =
    val report = ChangeAcceptanceEngine.reconcileQueuedChanges(workspace, nowMs)
    if report.normalizedQueues > 0 || report.normalizedChanges > 0 || report.landedManual.nonEmpty ||
      report.supersededByNewer.nonEmpty || report.supersededNoCommits.nonEmpty ||
      report.supersededExpired.nonEmpty || report.leasesReleased > 0 || report.skipped.nonEmpty
    then
      logger.info(
        s"[delivery-driver] reconcile ${report.normalizedQueues}q/${report.normalizedChanges}c " +
          s"landedManual=${report.landedManual.size} superseded=${report.supersededByNewer.size + report.supersededNoCommits.size + report.supersededExpired.size} " +
          s"leasesReleased=${report.leasesReleased} skipped=${report.skipped.size}"
      )
    report

  // ── 门检解析 ──────────────────────────────────────────────────────────

  private def isManifestOnlyCheck(cmd: String): Boolean =
    val lower = cmd.toLowerCase
    lower.contains("--manifest-only") &&
      !lower.contains("&&") &&
      !lower.contains(";") &&
      !lower.contains("sbt") &&
      !lower.contains("testonly") &&
      !lower.contains("run-accept-gate")

  private def hasPython(workspace: Path): String = "python"

  /**
   * 门检命令解析（只读）：policy.acceptCheck 优先（排斥 manifest-only）——manual 永远压过
   * derived；缺失时按 [[DeliveryQueueDriver.GateTiering]] 登记档取约定名推导命令
   * （仅 derived-verified 参与执行链；tierOverride = 分档决策的选中档，优先于登记档）；
   * 仍无 ⇒ 原默认门禁脚本三级回落不变；全部落空 ⇒ 显式 GATE_NOT_CONFIGURED（不静默）。
   */
  def resolveGateCommand(workspace: Path, policy: BranchPolicy, tierOverride: Option[GateTiering.Tier] = None): GateResolution =
    val root = workspace.toAbsolutePath.normalize
    val configured = policy.acceptCheck.map(_.trim).filter(_.nonEmpty)
    configured match
      case Some(cmd) if isManifestOnlyCheck(cmd) =>
        GateResolution(
          None,
          "policy.acceptCheck(manifest-only)",
          Some("GATE_NOT_CONFIGURED: acceptCheck is manifest-only and cannot merge; declare a gate command with behavior tests")
        )
      case Some(cmd) => GateResolution(Some(cmd), "policy.acceptCheck", None)
      case None =>
        // 台账 #5608（2026-12-20）：derived-verified 登记档 = 真正生效的门禁登记；
        // 档位命令实时从仓内证据按约定名规则推导（确定性），推导不出 → 回落原默认脚本。
        val tierCmd = tierOverride
          .orElse(GateTiering.Tier.fromId(policy.gateTier))
          .filter(_ => policy.gateSource == "derived-verified")
          .flatMap(t => DeriveGateCandidates.deriveTierCommand(root, t))
        tierCmd match
          case Some(cmd) =>
            val tierId = tierOverride.map(_.id).getOrElse(policy.gateTier)
            GateResolution(Some(cmd), s"derived:$tierId", None)
          case None =>
            val py = root.resolve("scripts/run-accept-gate.py")
            val sh = root.resolve("scripts/accept-check.sh")
            val js = root.resolve("scripts/run-checks.mjs")
            if Files.isRegularFile(py) then
              GateResolution(Some(s"${hasPython(root)} scripts/run-accept-gate.py"), "default:scripts/run-accept-gate.py", None)
            else if Files.isRegularFile(sh) then
              GateResolution(Some("bash scripts/accept-check.sh"), "default:scripts/accept-check.sh", None)
            else if Files.isRegularFile(js) then
              GateResolution(Some("node scripts/run-checks.mjs"), "default:scripts/run-checks.mjs", None)
            else
              GateResolution(
                None,
                "none",
                Some(
                  "GATE_NOT_CONFIGURED: acceptCheck missing in branch-policy and no verified derived tier or default gate script " +
                    "(scripts/run-accept-gate.py / scripts/accept-check.sh / scripts/run-checks.mjs) found"
                )
              )

  // ── 门禁登记实测（台账 #5608：约定名推导候选必须实测跑绿才登记 derived-verified）──

  /**
   * 在隔离 HEAD 工作树实测推导档命令（不跑 merge，只验「当前基线跑绿 + 实测耗时」）；
   * 绿 = Right((命令, GateResult))（durationMs = 实测耗时）；红 / 超时 / 推导缺档 = Left（人话）。
   * 不落任何 ref，跑完即清理工作树；sbt 类命令走既有互斥槽。
   */
  def verifyGateCommand(root: Path, tierId: String): Either[String, (String, GateResult)] =
    val abs = root.toAbsolutePath.normalize
    GateTiering.Tier.fromId(tierId).toRight(s"未知档位：$tierId").flatMap { tier =>
      DeriveGateCandidates.deriveTierCommand(abs, tier)
        .toRight(s"仓里推导不出${tier.label}候选命令（缺 package.json / Makefile / CI 配置 / README 约定名声明）")
        .flatMap { cmd =>
          Try(Files.createTempDirectory("stand-gate-verify-")).toEither
            .left.map(e => s"cannot create temp directory: ${Option(e.getMessage).getOrElse(e.toString)}")
            .flatMap { temp =>
              val tree = temp.resolve("tree")
              val marker = temp.resolve(DriverMergeMarkerName)
              val prepared = for
                _ <- Try(Files.writeString(marker, s"$DriverMergeMarkerText\ntargetBaseSha=HEAD\nchangeId=gate-verify\n"))
                  .toEither.left.map(e => s"cannot write verify marker: ${Option(e.getMessage).getOrElse(e.toString)}")
                _ <- git(abs, List("worktree", "add", "--detach", tree.toString, "HEAD"))
              yield ()
              prepared match
                case Left(err) =>
                  deleteRecursive(temp)
                  Left(s"WORKTREE_PREP_FAILED: $err")
                case Right(_) =>
                  try
                    Right {
                      val res = Try(GateRunner.Shell.run(tree, cmd, GateTimeoutMs)).getOrElse(
                        GateResult(1, s"gate runner failed before/while starting: ${cmd.take(200)}")
                      )
                      (cmd, res.copy(output = res.output.take(4000)))
                    }
                  finally removeMergeWorktree(abs, tree, temp)
            }
        }
    }

  // ── git / shell helpers ───────────────────────────────────────────────

  private[project] def git(dir: Path, args: List[String]): Either[String, String] =
    try
      val process = new ProcessBuilder(("git" :: "-C" :: dir.toString :: args)*).redirectErrorStream(true).start()
      val output = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
      if process.waitFor() == 0 then Right(output) else Left(output)
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))

  /** 杀掉门检进程树（Windows 上 sbt 会再拉一个 JVM；先杀后代再杀根）。 */
  private def killProcessTree(process: Process): Unit =
    val handle = process.toHandle
    Try(handle.descendants().toList).toOption.foreach { kids =>
      kids.forEach(h => { Try(h.destroyForcibly()); () })
    }
    Try(handle.destroyForcibly())
    ()

  private[project] def runShell(dir: Path, command: String, timeoutMs: Long): GateResult =
    val isWindows = System.getProperty("os.name", "").toLowerCase.contains("win")
    val cmd = if isWindows then Seq("cmd", "/c", command) else Seq("sh", "-c", command)
    val startedAt = System.currentTimeMillis()
    val process = new ProcessBuilder(cmd*).directory(dir.toFile).redirectErrorStream(true).start()
    val buffer = new java.lang.StringBuffer()
    val reader = new Thread(
      () =>
        Try {
          val bytes = process.getInputStream.readAllBytes()
          buffer.append(new String(bytes, StandardCharsets.UTF_8))
          ()
        }
        ()
      ,
      "delivery-gate-output"
    )
    reader.setDaemon(true)
    reader.start()
    val finished = process.waitFor(timeoutMs, java.util.concurrent.TimeUnit.MILLISECONDS)
    val durationMs = math.max(0L, System.currentTimeMillis() - startedAt)
    if finished then
      reader.join(5000L)
      GateResult(process.exitValue(), Try(buffer.toString).getOrElse("").trim, timedOut = false, durationMs = durationMs)
    else
      killProcessTree(process)
      Try(process.waitFor(10L, java.util.concurrent.TimeUnit.SECONDS))
      reader.join(2000L)
      val out = Try(buffer.toString).getOrElse("").trim
      val note =
        s"[delivery-driver] GATE_TIMEOUT after ${timeoutMs}ms: killed gate process tree (descendants first, root)"
      GateResult(GateTimeoutExitCode, (out + "\n" + note).trim, timedOut = true, durationMs = durationMs)

  // ── sbt 互斥槽（本仓约定：/d/stand-tmp/sbt-slot + owner.txt；复用同一把锁，不改公共脚本） ──

  final case class SbtSlotHandle(slotDir: Path, ownerFile: Path)

  private[project] def needsSbtSlot(command: String): Boolean =
    val lower = command.toLowerCase
    lower.contains("sbt") || lower.contains("run-accept-gate") || lower.contains("testonly")

  private[project] def sbtSlotDir(getenv: String => Option[String] = sys.env.get): Path =
    getenv("STAND_SBT_SLOT_DIR").map(Path.of(_)).getOrElse {
      val isWindows = System.getProperty("os.name", "").toLowerCase.contains("win")
      if isWindows then Path.of("D:/stand-tmp/sbt-slot") else Path.of("/d/stand-tmp/sbt-slot")
    }

  /** 外层壳（复现/测试）已持槽时不再二次取锁，避免内层 sbt 自己等自己。 */
  private[project] def sbtSlotHeldExternally(getenv: String => Option[String] = sys.env.get): Boolean =
    getenv("STAND_SBT_SLOT_HELD").exists(v => v == "1" || v.equalsIgnoreCase("true"))

  private[project] def isForeignSbtCommand(pid: Long, commandLine: Option[String], excluded: Set[Long]): Boolean =
    !excluded.contains(pid) && commandLine.exists { cl =>
      val lower = cl.toLowerCase
      lower.contains("sbt-launch") || lower.contains("xsbt.boot") || lower.contains("org.scala-sbt")
    }

  private def selfProcessFamily(): Set[Long] =
    val cur = ProcessHandle.current()
    val ancestors = scala.collection.mutable.Set[Long]()
    var parent = cur.parent()
    while parent.isPresent do
      ancestors += parent.get().pid()
      parent = parent.get().parent()
    ancestors.toSet + cur.pid()

  private def foreignSbtProcesses(excluded: Set[Long]): List[(Long, String)] =
    val found = scala.collection.mutable.ListBuffer[(Long, String)]()
    Try {
      ProcessHandle.allProcesses().forEach { h =>
        val cl: Option[String] = Option(h.info().commandLine().orElse(null))
        if isForeignSbtCommand(h.pid(), cl, excluded) then found += ((h.pid(), cl.getOrElse("")))
        ()
      }
    }
    found.toList

  private[project] def acquireSbtSlot(
    slotDir: Path,
    deadlineMs: Long,
    label: String,
    pollMs: Long = SbtSlotPollMs
  ): Either[String, SbtSlotHandle] =
    val ownerFile = slotDir.resolve("owner.txt")
    Try(Files.createDirectories(slotDir.getParent))
    var acquired: Option[SbtSlotHandle] = None
    var failure: Option[String] = None
    while acquired.isEmpty && failure.isEmpty do
      val created =
        try
          Files.createDirectory(slotDir)
          true
        catch case _: java.nio.file.FileAlreadyExistsException => false
      if created then
        val stamp = Instant.now().toString
        Try(
          Files.writeString(ownerFile, s"branch=$label time=$stamp purpose=delivery-queue-gate\n", StandardCharsets.UTF_8)
        ) match
          case Success(_) => acquired = Some(SbtSlotHandle(slotDir, ownerFile))
          case Failure(e) =>
            Try(Files.deleteIfExists(ownerFile))
            Try(Files.deleteIfExists(slotDir))
            failure = Some(s"cannot write owner.txt in ${slotDir}: ${Option(e.getMessage).getOrElse(e.toString)}")
      else
        val now = System.currentTimeMillis()
        val ownerMtime = Try(Files.getLastModifiedTime(ownerFile).toMillis).toOption
        if ownerMtime.exists(m => now - m > SbtSlotStaleMs) then
          val stamp = java.time.LocalTime.now().format(java.time.format.DateTimeFormatter.ofPattern("HHmmss"))
          val stale = slotDir.resolveSibling(s"${slotDir.getFileName}.stale-$stamp")
          Try(Files.move(slotDir, stale)) match
            case Success(_) =>
              logger.warn(s"[delivery-driver] reclaimed stale sbt slot $slotDir (owner.txt idle >120min) -> $stale")
            case Failure(e) =>
              failure = Some(s"stale sbt slot $slotDir could not be reclaimed: ${Option(e.getMessage).getOrElse(e.toString)}")
        else if now >= deadlineMs then
          val owner = Try(Files.readString(ownerFile, StandardCharsets.UTF_8).trim).getOrElse("owner unknown")
          failure = Some(s"timed out waiting for sbt slot $slotDir (held by: ${owner.take(200)})")
        else
          val waitMs = math.max(50L, math.min(pollMs, deadlineMs - now))
          Try(Thread.sleep(waitMs))
    acquired.toRight(failure.getOrElse("SBT_SLOT_ACQUIRE_FAILED"))

  private[project] def releaseSbtSlot(handle: SbtSlotHandle): Unit =
    Try(Files.deleteIfExists(handle.ownerFile))
    Try(Files.deleteIfExists(handle.slotDir))
    if Files.exists(handle.slotDir) then
      logger.warn(s"[delivery-driver] sbt slot ${handle.slotDir} not removed after release (will be stale after 120min)")

  private def awaitNoForeignSbt(deadlineMs: Long, pollMs: Long = 5000L): Either[String, Unit] =
    val excluded = selfProcessFamily()
    var done: Option[Either[String, Unit]] = None
    while done.isEmpty do
      val foreign = foreignSbtProcesses(excluded)
      if foreign.isEmpty then done = Some(Right(()))
      else
        val now = System.currentTimeMillis()
        if now >= deadlineMs then
          done = Some(Left(s"other sbt process active without slot: ${foreign.map(f => s"pid=${f._1}").mkString(",")}"))
        else Try(Thread.sleep(math.max(50L, math.min(pollMs, deadlineMs - now))))
    done.get

  private def runGateWithSbtSlot(dir: Path, command: String, timeoutMs: Long): GateResult =
    // 端到端计时（台账 #5608 耗时记录点）：含等槽/等外进程的排队时间——分档判断的预算
    // 消耗是候选真实等待的全程，只记命令本体会低估。
    val startedAt = System.currentTimeMillis()
    def elapsed: Long = math.max(0L, System.currentTimeMillis() - startedAt)
    def withDuration(r: GateResult): GateResult = r.copy(durationMs = math.max(r.durationMs, elapsed))
    if !needsSbtSlot(command) then
      withDuration(runShell(dir, command, timeoutMs))
    else if sbtSlotHeldExternally() then
      withDuration(runShell(dir, command, timeoutMs))
    else
      val slotDir = sbtSlotDir()
      val label = s"delivery-queue-gate:${dir.getFileName}"
      acquireSbtSlot(slotDir, startedAt + timeoutMs, label) match
        case Left(err) =>
          withDuration(
            GateResult(
              GateTimeoutExitCode,
              s"[delivery-driver] GATE_TIMEOUT waiting for sbt slot $slotDir: $err",
              timedOut = true
            )
          )
        case Right(handle) =>
          try
            awaitNoForeignSbt(startedAt + timeoutMs) match
              case Left(err) =>
                withDuration(GateResult(GateTimeoutExitCode, s"[delivery-driver] GATE_TIMEOUT $err", timedOut = true))
              case Right(_) =>
                val remaining = math.max(1L, (startedAt + timeoutMs) - System.currentTimeMillis())
                withDuration(runShell(dir, command, remaining))
          finally releaseSbtSlot(handle)

  private def deleteRecursive(p: Path): Unit =
    if Files.exists(p) then
      val stream = Files.walk(p)
      try
        stream
          .sorted(java.util.Comparator.reverseOrder())
          .forEach { path =>
            Try {
              path.toFile.setWritable(true)
              Files.deleteIfExists(path)
            }
            ()
          }
      finally stream.close()

  private def residualMergeTreesFile(root: Path): Path =
    precheckDir(root).resolve("residual-merge-trees.jsonl")

  private[project] def recordResidualMergeTree(root: Path, temp: Path, mergeRoot: Path, reason: String): Unit =
    Try {
      Files.createDirectories(precheckDir(root))
      val line = io.circe.Json
        .obj(
          "at" -> nowIso().asJson,
          "path" -> temp.toString.asJson,
          "treePath" -> mergeRoot.toString.asJson,
          "reason" -> reason.take(500).asJson
        )
        .noSpaces
      Files.writeString(
        residualMergeTreesFile(root),
        line + "\n",
        StandardCharsets.UTF_8,
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
    }
    logger.warn(s"[delivery-driver] residual merge-result tree not removed: $temp (tree=$mergeRoot) reason=$reason")

  private[project] def removeMergeWorktree(root: Path, mergeRoot: Path, temp: Path): Option[Path] =
    val removeOut = git(root, List("worktree", "remove", "--force", mergeRoot.toString))
    val pruneOut = git(root, List("worktree", "prune"))
    deleteRecursive(temp)
    if Files.exists(mergeRoot) || Files.exists(temp) then
      val gitErr = List(removeOut.left.toOption, pruneOut.left.toOption).flatten.mkString(" | ").take(300)
      val reason = if gitErr.nonEmpty then gitErr else "directory still exists after cleanup (possible file lock)"
      recordResidualMergeTree(root, temp, mergeRoot, reason)
      Some(if Files.exists(temp) then temp else mergeRoot)
    else None

  // ── precheck cache (driver-owned file, under .stand/change-queue/driver) ──

  private def precheckDir(root: Path): Path =
    root.toAbsolutePath.normalize.resolve(".stand/change-queue/driver")

  private def precheckFile(root: Path, changeId: String): Path =
    precheckDir(root).resolve(s"precheck-${changeId.replaceAll("[^A-Za-z0-9._-]", "_")}.json")

  private def savePrecheck(root: Path, pre: PrecheckResult): Unit =
    Try {
      Files.createDirectories(precheckDir(root))
      Files.writeString(precheckFile(root, pre.changeId), pre.asJson.spaces2, StandardCharsets.UTF_8)
    }
    ()

  private def loadPrecheck(root: Path, changeId: String): Option[PrecheckResult] =
    val file = precheckFile(root, changeId)
    if !Files.isRegularFile(file) then None
    else Try(Files.readString(file, StandardCharsets.UTF_8)).toOption.flatMap(s => decode[PrecheckResult](s).toOption)

  private def clearPrecheck(root: Path, changeId: String): Unit =
    Try(Files.deleteIfExists(precheckFile(root, changeId)))
    ()

  // ── ancestry guard ────────────────────────────────────────────────────

  private def isAncestorSha(root: Path, ancestorSha: String, targetRef: String): Boolean =
    val targetTail = git(root, List("rev-parse", "--verify", s"${ChangeAcceptanceEngine.normalizeFullRef(targetRef)}^{commit}"))
      .toOption
      .map(_.trim)
    targetTail.exists(t => t.nonEmpty && git(root, List("merge-base", "--is-ancestor", ancestorSha, t)).isRight)

  private def isSourceAncestorOfTarget(root: Path, rev: ChangeRevision, targetRef: String): Boolean =
    val sourceTip = git(root, List("rev-parse", "--verify", s"refs/heads/${rev.sourceBranch}^{commit}"))
      .toOption
      .map(_.trim)
      .filter(_.nonEmpty)
      .getOrElse(rev.sourceSha)
    isAncestorSha(root, sourceTip, targetRef)

  // ── precheck (steps a+b: isolated merge result + gate on the merge result) ──

  private[project] def precheck(
    root: Path,
    ch: ChangeRequest,
    rev: ChangeRevision,
    targetBaseSha: String,
    gateCmd: String,
    gateRunner: GateRunner
  ): PrecheckOutcome =
    Try(Files.createTempDirectory("stand-queue-driver-")).toOption match
      case None => PrecheckOutcome("git_error", "TEMP_DIR_FAILED", "cannot create temporary directory")
      case Some(temp) =>
        val mergeRoot = temp.resolve("tree")
        val marker = temp.resolve(DriverMergeMarkerName)
        val markerWritten = Try(
          Files.writeString(
            marker,
            s"$DriverMergeMarkerText\nmergeRoot=tree\ntargetBaseSha=$targetBaseSha\nchangeId=${ch.changeId}\n",
            StandardCharsets.UTF_8
          )
        ).isSuccess
        if !markerWritten then
          deleteRecursive(temp)
          PrecheckOutcome("git_error", "TEMP_DIR_FAILED", s"cannot write merge-result marker at $marker")
        else
          git(root, List("worktree", "add", "--detach", mergeRoot.toString, targetBaseSha)) match
            case Left(err) =>
              deleteRecursive(temp)
              PrecheckOutcome("git_error", "WORKTREE_ADD_FAILED", err)
            case Right(_) =>
              git(mergeRoot, List("merge", "--no-ff", "--no-edit", rev.sourceBranch)) match
                case Left(err) =>
                  val files = git(mergeRoot, List("diff", "--name-only", "--diff-filter=U"))
                    .toOption
                    .getOrElse("")
                    .linesIterator
                    .filter(_.trim.nonEmpty)
                    .toList
                  git(mergeRoot, List("merge", "--abort"))
                  removeMergeWorktree(root, mergeRoot, temp)
                  PrecheckOutcome("conflict", "MERGE_CONFLICT", err, conflictFiles = files)
                case Right(_) =>
                  val candidate = git(mergeRoot, List("rev-parse", "HEAD")).toOption.map(_.trim).filter(_.nonEmpty)
                  val targetNow = git(root, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}")).toOption.map(_.trim)
                  if targetNow.exists(_ != targetBaseSha) then
                    removeMergeWorktree(root, mergeRoot, temp)
                    PrecheckOutcome(
                      "drift",
                      "TARGET_DRIFT",
                      s"Target ${ch.targetRef} moved from $targetBaseSha to ${targetNow.getOrElse("missing")} during precheck; candidate invalidated"
                    )
                  else
                    val gateRes = Try(gateRunner.run(mergeRoot, gateCmd, GateTimeoutMs)).getOrElse(
                      GateResult(1, s"gate runner failed before/while starting: ${gateCmd.take(200)}")
                    )
                    val targetAfter = git(root, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}")).toOption.map(_.trim)
                    removeMergeWorktree(root, mergeRoot, temp)
                    val gateMs = Option(gateRes.durationMs).filter(_ > 0L)
                    if targetAfter.exists(_ != targetBaseSha) then
                      PrecheckOutcome(
                        "drift",
                        "TARGET_DRIFT",
                        s"Target ${ch.targetRef} moved from $targetBaseSha to ${targetAfter.getOrElse("missing")} during gate; candidate invalidated"
                      )
                    else if gateRes.timedOut then
                      PrecheckOutcome(
                        "gate_timeout",
                        "GATE_TIMEOUT",
                        s"gate timed out after ${GateTimeoutMs / 1000}s on isolated merge result: ${gateRes.output.take(600)}",
                        candidateSha = candidate,
                        targetBaseSha = Some(targetBaseSha),
                        gateDurationMs = gateMs
                      )
                    else if gateRes.exit == 0 && candidate.isDefined then
                      PrecheckOutcome(
                        "ready",
                        "GATE_GREEN",
                        s"candidate ${candidate.get} verified on isolated merge result",
                        candidateSha = candidate,
                        targetBaseSha = Some(targetBaseSha),
                        gateDurationMs = gateMs
                      )
                    else
                      PrecheckOutcome(
                        "gate_failed",
                        "GATE_FAILED",
                        s"gate exit=${gateRes.exit} on isolated merge result: ${gateRes.output.take(600)}",
                        candidateSha = candidate,
                        targetBaseSha = Some(targetBaseSha),
                        gateDurationMs = gateMs
                      )

  // ── attempt / lease helpers ───────────────────────────────────────────

  private def recordAttempt(
    store: ChangeQueueStore,
    ch: ChangeRequest,
    rev: ChangeRevision,
    round: Long,
    targetBaseSha: String,
    candidateSha: Option[String],
    policyVersion: Int,
    outcome: String,
    reasonCode: String,
    detail: String,
    conflictFiles: List[String] = Nil,
    gateDurationMs: Option[Long] = None
  ): Unit =
    val nowIso = Instant.now().toString
    Try {
      store.saveAttempt(
        Attempt(
          attemptId = s"att-${ch.changeId}-r${ch.currentRevision}-rnd$round-${UUID.randomUUID().toString.take(8)}",
          changeId = ch.changeId,
          revision = ch.currentRevision,
          roundNumber = round,
          sourceSha = rev.sourceSha,
          targetBaseSha = targetBaseSha,
          candidateSha = candidateSha,
          policyVersion = policyVersion,
          toolchainEnv = "local",
          gateMode = "strict",
          outcome = outcome,
          reasonCode = reasonCode,
          conflictFiles = conflictFiles,
          gateDurationMs = gateDurationMs,
          recordedAt = nowIso
        )
      )
    }
    logger.warn(s"[delivery-driver] attempt ${ch.changeId} outcome=$outcome reason=$reasonCode: ${detail.take(200)}")

  private def releaseLease(store: ChangeQueueStore, queue: TargetQueue, changeId: String): Unit =
    store.getQueue(queue.queueKey).foreach { q =>
      if q.activeChangeId.contains(changeId) then
        store.saveQueue(q.copy(activeChangeId = None, activeRevision = None, leaseExpiresAtMs = None))
        ()
    }

  private val retryableReasonCodes: Set[String] =
    Set("TARGET_DRIFT", "SOURCE_DRIFT")

  private def isDriverEligible(ch: ChangeRequest): Boolean =
    ch.status match
      case ChangeStatus.Queued | ChangeStatus.Validating | ChangeStatus.Ready => true
      case ChangeStatus.NeedsRevision => retryableReasonCodes.contains(ch.reasonCode)
      case _ => false

  private def nowIso(): String = Instant.now().toString

  // ── runOnce: one driver cycle over every queue that has eligible work ──

  def runOnce(
    workspace: Path,
    cardSink: MergeCardSink = MergeCardSink.none,
    nowMs: Long = System.currentTimeMillis(),
    leaseMs: Long = 30L * 60L * 1000L,
    gateRunner: GateRunner = GateRunner.Shell
  ): DriverNotes =
    val root = workspace.toAbsolutePath.normalize
    val notes = ListBuffer[String]()
    // P4 启动/周期对账：先 M1 收口对账（reconcileQueuedChanges），再 reconcilePendingIntents，之后才取 round。
    reconcileBeforeQueue(root, nowMs)
    ChangeAcceptanceEngine.reconcilePendingIntents(root)
    DeliveryMergeCoordinator.resolvePolicy(root, None) match
      case Left(err) =>
        logger.warn(s"[delivery-driver] policy invalid at $root: $err")
        notes += s"POLICY_ERROR: $err"
      case Right(policy) =>
        val store = new ChangeQueueStore(root)
        val candidates = store.listChanges().filter(isDriverEligible).sortBy(ch => (ch.updatedAt, ch.changeId))
        val queueKeys = candidates
          .map(ch =>
            (
              ChangeAcceptanceEngine.canonicalizeRepoId(root, ch.repoId),
              ChangeAcceptanceEngine.normalizeFullRef(ch.targetRef)
            )
          )
          .distinct
        queueKeys.foreach { case (repoId, targetRef) =>
          val qKey = ChangeAcceptanceEngine.queueKeyFor(repoId, targetRef)
          val queueOpt = store.getQueue(qKey)
          val leaseActive = queueOpt.exists(q => q.activeChangeId.isDefined && q.leaseExpiresAtMs.exists(_ > nowMs))
          if leaseActive then notes += s"SERIAL_SKIP: $qKey round active"
          else
            val pending = queueOpt.map(_.pendingChangeIds).getOrElse(Nil)
            val headId = pending
              .find(id => candidates.exists(_.changeId == id))
              .orElse(
                candidates
                  .find(ch =>
                    ChangeAcceptanceEngine.canonicalizeRepoId(root, ch.repoId) == repoId &&
                      ChangeAcceptanceEngine.normalizeFullRef(ch.targetRef) == targetRef
                  )
                  .map(_.changeId)
              )
            headId match
              case None => notes += s"QUEUE_EMPTY: $qKey"
              case Some(changeId) =>
                store.getChange(changeId).foreach { ch =>
                  processChange(
                    root,
                    store,
                    policy,
                    ch,
                    queueOpt,
                    cardSink,
                    gateRunner,
                    nowMs,
                    leaseMs,
                    notes
                  )
                }
        }
    DriverNotes(notes.toList, notes.toList)

  private def processChange(
    root: Path,
    store: ChangeQueueStore,
    policy: BranchPolicy,
    ch: ChangeRequest,
    queueOpt: Option[TargetQueue],
    cardSink: MergeCardSink,
    gateRunner: GateRunner,
    nowMs: Long,
    leaseMs: Long,
    notes: ListBuffer[String]
  ): Unit =
    if ch.revisions.isEmpty then
      notes += s"NO_REVISION: ${ch.changeId}"
      return
    val rev = ch.revisions.last
    val shortTarget = ChangeAcceptanceEngine.shortBranchName(ch.targetRef)
    val policyMode = BranchPolicy.normalizeMode(Some(policy.mode))
    // 祖先保护（任务 #5336-M2 第 6 条）：源分支头已是目标线祖先 ⇒ 不落，交给 M1 收口。
    if isSourceAncestorOfTarget(root, rev, ch.targetRef) then
      notes += s"ANCESTOR_SKIP: ${ch.changeId} ${rev.sourceBranch} already ancestor of ${ch.targetRef} — delegated to reconcile"
      return

    git(root, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}")).toOption.map(_.trim).filter(_.nonEmpty) match
      case None =>
        store.saveChange(
          ch.copy(
            status = ChangeStatus.NeedsRevision,
            reasonCode = "TARGET_MISSING",
            detail = s"target ref ${ch.targetRef} missing",
            updatedAt = nowIso()
          )
        )
        notes += s"TARGET_MISSING: ${ch.changeId}"
        return
      case Some(baseSha) =>
        val currentSource = git(root, List("rev-parse", "--verify", s"refs/heads/${rev.sourceBranch}^{commit}"))
          .toOption
          .map(_.trim)
        if !currentSource.contains(rev.sourceSha) then
          store.saveChange(
            ch.copy(
              status = ChangeStatus.NeedsRevision,
              reasonCode = "SOURCE_DRIFT",
              detail = s"Source branch ${rev.sourceBranch} moved from ${rev.sourceSha} (now ${currentSource.getOrElse("missing")})",
              updatedAt = nowIso()
            )
          )
          notes += s"SOURCE_DRIFT: ${ch.changeId}"
          return

        val isProtected = DeliveryMergeCoordinator.matchesProtected(shortTarget, policy.protectedTargets)
        val autoLand = policyMode == "B" && !isProtected && policy.mergeOnComplete
        // 台账 #5608 分档决策（2026-12-20 作者裁定「全部按推荐做」）：仅 B 模式自动合入 +
        // 无手填门禁 + derived-verified 登记才分档——manual 永远压过 derived（手填 acceptCheck
        // 的仓行为不变）；derived-unverified 不参与自动合入；发布线（保护目标）走作者确认卡，
        // 引擎不自行猜测发布意图。平时档 = 预算 ∧ GateTimeoutMs 硬上限内已实测档取最严。
        val noManualGate = policy.acceptCheck.map(_.trim).filter(_.nonEmpty).isEmpty
        val tierDecision: Option[GateTiering.Decision] =
          if autoLand && noManualGate && policy.gateSource == "derived-verified" then
            Some(GateTiering.decideRoutine(policy.gateBudgetMs, GateTimeoutMs, policy.gateDurationMs, policy.gateTier))
          else None
        val gateResolution = resolveGateCommand(root, policy, tierDecision.map(_.chosenTier))
        gateResolution.command match
          case None =>
            val msg = gateResolution.warning.getOrElse("GATE_NOT_CONFIGURED")
            store.saveChange(
              ch.copy(
                status = ChangeStatus.Blocked,
                reasonCode = "GATE_NOT_CONFIGURED",
                detail = msg,
                updatedAt = nowIso()
              )
            )
            recordAttempt(
              store,
              ch,
              rev,
              queueOpt.flatMap(_.activeRound).getOrElse(0L),
              baseSha,
              None,
              policy.version,
              "blocked",
              "GATE_NOT_CONFIGURED",
              msg
            )
            logger.warn(s"[delivery-driver] $msg (change=${ch.changeId})")
            notes += s"GATE_NOT_CONFIGURED: ${ch.changeId}"
          case Some(gateCmd) =>
            if autoLand then
              ChangeAcceptanceEngine.acquireRound(root, ch.repoId, ch.targetRef, leaseMs, nowMs) match
                case Left(err) =>
                  notes += s"ROUND_SKIP: ${ch.changeId}: $err"
                case Right(queue) if !queue.activeChangeId.contains(ch.changeId) =>
                  notes += s"ROUND_SKIP: ${ch.changeId}: queue head is ${queue.activeChangeId.getOrElse("?")}"
                case Right(queue) =>
                  val round = queue.activeRound.getOrElse(0L)
                  // 台账 #5608 审计行：分档决策留痕（project 级，尽力而为不阻断合入）。
                  tierDecision.foreach(d =>
                    TaskLedgerStore.open().recordGateTierDecidedSync(ch.project, d, gateResolution.source)
                  )
                  var attempt = 0
                  var done = false
                  var lastNote = ""
                  while attempt < 3 && !done do
                    attempt += 1
                    val retestB = git(root, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}"))
                      .toOption
                      .map(_.trim)
                      .getOrElse(baseSha)
                    val outcome = precheck(root, ch, rev, retestB, gateCmd, gateRunner)
                    // 台账 #5608 耗时写回：门检真实跑了（含超时）就把该档实测耗时写进
                    // branch-policy.json gateDurationMs（不 bump version）。
                    outcome.gateDurationMs.foreach { ms =>
                      tierDecision.foreach(d => DeliveryConfigStore.recordGateDuration(root, d.chosenTier.id, ms))
                    }
                    outcome match
                      case p if p.status == "drift" =>
                        recordAttempt(
                          store, ch, rev, round, retestB, p.candidateSha, policy.version,
                          "retest", p.reasonCode, p.detail, gateDurationMs = p.gateDurationMs
                        )
                        lastNote = s"DRIFT_RETEST: ${ch.changeId} attempt=$attempt"
                        if attempt >= 3 then
                          store.saveChange(
                            ch.copy(
                              status = ChangeStatus.NeedsRevision,
                              reasonCode = "TARGET_DRIFT",
                              detail = p.detail,
                              updatedAt = nowIso()
                            )
                          )
                          releaseLease(store, queue, ch.changeId)
                          done = true
                      case p if p.status == "conflict" =>
                        recordAttempt(
                          store, ch, rev, round, retestB, p.candidateSha, policy.version,
                          "failed", "MERGE_CONFLICT", p.detail, p.conflictFiles
                        )
                        store.saveChange(
                          ch.copy(
                            status = ChangeStatus.NeedsRevision,
                            reasonCode = "MERGE_CONFLICT",
                            detail = p.detail,
                            updatedAt = nowIso()
                          )
                        )
                        releaseLease(store, queue, ch.changeId)
                        lastNote = s"MERGE_CONFLICT: ${ch.changeId}"
                        done = true
                      case p if p.status == "gate_timeout" =>
                        recordAttempt(
                          store, ch, rev, round, retestB, p.candidateSha, policy.version,
                          "failed", "GATE_TIMEOUT", p.detail, gateDurationMs = p.gateDurationMs
                        )
                        store.saveChange(
                          ch.copy(
                            status = ChangeStatus.NeedsRevision,
                            reasonCode = "GATE_TIMEOUT",
                            detail = p.detail,
                            updatedAt = nowIso()
                          )
                        )
                        releaseLease(store, queue, ch.changeId)
                        lastNote = s"GATE_TIMEOUT: ${ch.changeId}"
                        done = true
                      case p if p.status == "gate_failed" =>
                        recordAttempt(
                          store, ch, rev, round, retestB, p.candidateSha, policy.version,
                          "failed", "GATE_FAILED", p.detail, gateDurationMs = p.gateDurationMs
                        )
                        store.saveChange(
                          ch.copy(
                            status = ChangeStatus.NeedsRevision,
                            reasonCode = "GATE_FAILED",
                            detail = p.detail,
                            updatedAt = nowIso()
                          )
                        )
                        releaseLease(store, queue, ch.changeId)
                        lastNote = s"GATE_FAILED: ${ch.changeId}"
                        done = true
                      case p if p.status == "git_error" =>
                        recordAttempt(
                          store, ch, rev, round, retestB, p.candidateSha, policy.version,
                          "blocked", p.reasonCode, p.detail
                        )
                        store.saveChange(
                          ch.copy(
                            status = ChangeStatus.Blocked,
                            reasonCode = p.reasonCode,
                            detail = p.detail,
                            updatedAt = nowIso()
                          )
                        )
                        releaseLease(store, queue, ch.changeId)
                        lastNote = s"GIT_ERROR: ${ch.changeId}"
                        done = true
                      case p if p.status == "ready" =>
                        val candidate = p.candidateSha.getOrElse("")
                        val landRes = ChangeAcceptanceEngine.landCandidate(
                          workspace = root,
                          changeId = ch.changeId,
                          expectedRound = round,
                          candidateSha = candidate,
                          expectedBaseSha = retestB,
                          policyVersion = policy.version,
                          toolchainEnv = "local",
                          gateMode = "strict",
                          acceptedBy = "engine-auto",
                          isProtectedTarget = false,
                          autoLandEnabled = true,
                          shadowOnly = false,
                          nowMs = nowMs
                        )
                        landRes.reasonCode match
                          case "TARGET_DRIFT" =>
                            recordAttempt(
                              store, ch, rev, round, retestB, Some(candidate), policy.version,
                              "retest", "TARGET_DRIFT", landRes.detail
                            )
                            lastNote = s"LAND_TARGET_DRIFT_RETEST: ${ch.changeId} attempt=$attempt"
                            if attempt >= 3 then
                              releaseLease(store, queue, ch.changeId)
                              done = true
                          case "STALE_ROUND" =>
                            releaseLease(store, queue, ch.changeId)
                            lastNote = s"STALE_ROUND: ${ch.changeId}"
                            done = true
                          case "LANDED" =>
                            landRes.cleanupJob.foreach(job => ChangeAcceptanceEngine.executeCleanup(root, job.jobId))
                            clearPrecheck(root, ch.changeId)
                            lastNote = s"LANDED: ${ch.changeId} candidate=$candidate base=$retestB"
                            done = true
                          case _ =>
                            recordAttempt(
                              store, ch, rev, round, retestB, Some(candidate), policy.version,
                              landRes.status, landRes.reasonCode, landRes.detail, landRes.conflictFiles
                            )
                            releaseLease(store, queue, ch.changeId)
                            lastNote = s"LAND_BLOCKED: ${ch.changeId} ${landRes.reasonCode}"
                            done = true
                      case p =>
                        recordAttempt(
                          store, ch, rev, round, retestB, p.candidateSha, policy.version,
                          "blocked", p.reasonCode, p.detail
                        )
                        store.saveChange(
                          ch.copy(
                            status = ChangeStatus.Blocked,
                            reasonCode = p.reasonCode,
                            detail = p.detail,
                            updatedAt = nowIso()
                          )
                        )
                        releaseLease(store, queue, ch.changeId)
                        lastNote = s"PRECHECK_${p.reasonCode}: ${ch.changeId}"
                        done = true
                  notes += lastNote
            else
              // A 模式或受保护目标：预检不占租约；全绿后弹作者确认卡，作者确认才落线。
              precheck(root, ch, rev, baseSha, gateCmd, gateRunner) match
                case p if p.status == "ready" =>
                  val candidate = p.candidateSha.getOrElse("")
                  val now = nowIso()
                  val alreadyAsked = ch.status == ChangeStatus.AwaitingApproval && ch.detail.contains(candidate)
                  savePrecheck(
                    root,
                    PrecheckResult(
                      changeId = ch.changeId,
                      revision = ch.currentRevision,
                      sourceSha = rev.sourceSha,
                      targetBaseSha = baseSha,
                      candidateSha = candidate,
                      gateCommand = gateCmd,
                      policyVersion = policy.version,
                      createdAt = now
                    )
                  )
                  val reason = if isProtected then "PROTECTED_AWAITING_AUTHOR" else "AWAITING_AUTHOR_CONFIRMATION"
                  store.saveChange(
                    ch.copy(
                      status = ChangeStatus.AwaitingApproval,
                      reasonCode = reason,
                      detail = s"Precheck green: candidate $candidate for $baseSha; awaiting author confirmation (mode=$policyMode protected=$isProtected)",
                      updatedAt = now
                    )
                  )
                  if alreadyAsked then notes += s"AWAITING_EXISTING: ${ch.changeId}"
                  else
                    val req = MergeCardRequest(
                      workspace = root.toString,
                      changeId = ch.changeId,
                      revision = ch.currentRevision,
                      taskId = ch.taskId,
                      worktreeId = ch.worktreeId,
                      project = ch.project,
                      sourceBranch = rev.sourceBranch,
                      sourceSha = rev.sourceSha,
                      targetRef = ch.targetRef,
                      targetBaseSha = baseSha,
                      candidateSha = candidate,
                      gateCommand = gateCmd,
                      isProtectedTarget = isProtected,
                      policyVersion = policy.version,
                      summary =
                        s"作者确认自动落线 ${rev.sourceBranch} → $shortTarget（change ${ch.changeId} / task #${ch.taskId}；门检已绿，候选 $candidate" +
                          (if isProtected then "；受保护目标" else "") + "）"
                    )
                    cardSink.requestAuthorConfirmation(req) match
                      case Right(rid) => notes += s"CARD_REQUESTED: ${ch.changeId} request=$rid"
                      case Left(err) =>
                        logger.warn(s"[delivery-driver] author card unavailable for ${ch.changeId}: $err")
                        notes += s"CARD_UNAVAILABLE: ${ch.changeId}: $err"
                case p if p.status == "conflict" =>
                  recordAttempt(
                    store, ch, rev, queueOpt.flatMap(_.activeRound).getOrElse(0L), baseSha,
                    p.candidateSha, policy.version, "failed", "MERGE_CONFLICT", p.detail, p.conflictFiles
                  )
                  store.saveChange(
                    ch.copy(
                      status = ChangeStatus.NeedsRevision,
                      reasonCode = "MERGE_CONFLICT",
                      detail = p.detail,
                      updatedAt = nowIso()
                    )
                  )
                  notes += s"MERGE_CONFLICT: ${ch.changeId}"
                case p if p.status == "gate_timeout" =>
                  recordAttempt(
                    store, ch, rev, queueOpt.flatMap(_.activeRound).getOrElse(0L), baseSha,
                    p.candidateSha, policy.version, "failed", "GATE_TIMEOUT", p.detail,
                    gateDurationMs = p.gateDurationMs
                  )
                  store.saveChange(
                    ch.copy(
                      status = ChangeStatus.NeedsRevision,
                      reasonCode = "GATE_TIMEOUT",
                      detail = p.detail,
                      updatedAt = nowIso()
                    )
                  )
                  notes += s"GATE_TIMEOUT: ${ch.changeId}"
                case p if p.status == "gate_failed" =>
                  recordAttempt(
                    store, ch, rev, queueOpt.flatMap(_.activeRound).getOrElse(0L), baseSha,
                    p.candidateSha, policy.version, "failed", "GATE_FAILED", p.detail,
                    gateDurationMs = p.gateDurationMs
                  )
                  store.saveChange(
                    ch.copy(
                      status = ChangeStatus.NeedsRevision,
                      reasonCode = "GATE_FAILED",
                      detail = p.detail,
                      updatedAt = nowIso()
                    )
                  )
                  notes += s"GATE_FAILED: ${ch.changeId}"
                case p if p.status == "drift" =>
                  store.saveChange(
                    ch.copy(
                      status = ChangeStatus.NeedsRevision,
                      reasonCode = "TARGET_DRIFT",
                      detail = p.detail,
                      updatedAt = nowIso()
                    )
                  )
                  notes += s"DRIFT_RETEST: ${ch.changeId}"
                case p =>
                  recordAttempt(
                    store, ch, rev, queueOpt.flatMap(_.activeRound).getOrElse(0L), baseSha,
                    p.candidateSha, policy.version, "blocked", p.reasonCode, p.detail
                  )
                  store.saveChange(
                    ch.copy(
                      status = ChangeStatus.Blocked,
                      reasonCode = p.reasonCode,
                      detail = p.detail,
                      updatedAt = nowIso()
                    )
                  )
                  notes += s"PRECHECK_${p.reasonCode}: ${ch.changeId}"

  // ── A-mode author confirmation (card approved) ────────────────────────

  /**
   * 作者确认后落线（A 模式 / 受保护目标共用）：复用预检缓存（要求目标 tip 与源 tip 未变，
   * 变了即作废重测），approveCandidate 绑定候选 SHA + 策略版本，acquireRound，landCandidate。
   */
  def confirmAuthor(
    workspace: Path,
    changeId: String,
    approvedBy: String = "author",
    nowMs: Long = System.currentTimeMillis(),
    leaseMs: Long = 30L * 60L * 1000L
  ): Either[String, ChangeAcceptanceEngine.LandingOutcome] =
    val root = workspace.toAbsolutePath.normalize
    val store = new ChangeQueueStore(root)
    val result = for
      policy <- DeliveryMergeCoordinator.resolvePolicy(root, None)
      ch <- store.getChange(changeId).toRight(s"CHANGE_NOT_FOUND: $changeId")
      rev <- ch.revisions.lastOption.toRight(s"NO_REVISION: $changeId")
      pre <- loadPrecheck(root, changeId).toRight(s"PRECHECK_MISSING: $changeId")
      _ <- if pre.revision != ch.currentRevision then Left(s"PRECHECK_STALE_REVISION: $changeId") else Right(())
      currentTarget = git(root, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}")).toOption.map(_.trim)
      targetOk = currentTarget.contains(pre.targetBaseSha)
      _ <-
        if targetOk then Right(())
        else
          store.saveChange(
            ch.copy(
              status = ChangeStatus.NeedsRevision,
              reasonCode = "TARGET_DRIFT",
              detail = s"Target moved from ${pre.targetBaseSha} to ${currentTarget.getOrElse("missing")}; precheck invalidated",
              approvedCandidateSha = None,
              approvedPolicyVersion = None,
              updatedAt = nowIso()
            )
          )
          clearPrecheck(root, changeId)
          Left(s"TARGET_DRIFT: precheck for ${pre.targetBaseSha} invalidated")
      currentSource = git(root, List("rev-parse", "--verify", s"refs/heads/${rev.sourceBranch}^{commit}")).toOption.map(_.trim)
      _ <- if currentSource.contains(pre.sourceSha) then Right(()) else Left(s"SOURCE_DRIFT: source ${rev.sourceBranch} moved since precheck")
      queue <- ChangeAcceptanceEngine.acquireRound(root, ch.repoId, ch.targetRef, leaseMs, nowMs)
      _ <- if queue.activeChangeId.contains(changeId) then Right(())
      else
        releaseLease(store, queue, changeId)
        Left(s"ROUND_BUSY: queue head is ${queue.activeChangeId.getOrElse("?")}")
      round = queue.activeRound.getOrElse(0L)
      _ <- ChangeAcceptanceEngine.approveCandidate(root, changeId, pre.candidateSha, pre.policyVersion, approvedBy)
    yield
      val shortTarget = ChangeAcceptanceEngine.shortBranchName(ch.targetRef)
      val isProtected = DeliveryMergeCoordinator.matchesProtected(shortTarget, policy.protectedTargets)
      val accepted = if approvedBy == "nebula" then "nebula" else "author"
      val outcome = ChangeAcceptanceEngine.landCandidate(
        workspace = root,
        changeId = changeId,
        expectedRound = round,
        candidateSha = pre.candidateSha,
        expectedBaseSha = pre.targetBaseSha,
        policyVersion = pre.policyVersion,
        toolchainEnv = "local",
        gateMode = "strict",
        acceptedBy = accepted,
        isProtectedTarget = isProtected,
        autoLandEnabled = true,
        shadowOnly = false,
        nowMs = nowMs
      )
      if outcome.reasonCode == "LANDED" then
        outcome.cleanupJob.foreach(job => ChangeAcceptanceEngine.executeCleanup(root, job.jobId))
        clearPrecheck(root, changeId)
      else releaseLease(store, queue, changeId)
      outcome
    result

  // ── A-mode delegate completion anchor resolution ──────────────────────

  private def parseBranchCandidates(rec: DelegateRegistry.Record): List[String] =
    val texts = List(rec.workReport, rec.reportDetail, rec.reportSuggestion, Option(rec.title)).flatten.mkString("\n")
    val prefixed =
      """(?i)\b((?:feat|bug|fix|delegate|hotfix|chore)/[A-Za-z0-9._/-]+)""".r
        .findAllMatchIn(texts)
        .map(_.group(1))
        .toList
    val labelled =
      """(?i)(?:branch|分支)\s*[:：=]?\s*`?([A-Za-z0-9][A-Za-z0-9._/-]*)`?""".r
        .findAllMatchIn(texts)
        .map(_.group(1))
        .toList
    (prefixed ++ labelled).distinct

  private def parseShaFromText(rec: DelegateRegistry.Record): Option[String] =
    val texts = List(rec.workReport, rec.reportDetail, rec.reportSuggestion, Option(rec.title)).flatten.mkString("\n")
    """(?i)\b([0-9a-f]{7,40})\b""".r
      .findAllMatchIn(texts)
      .map(_.group(1))
      .toList
      .find(sha => git(Path.of(rec.projectWorkspace.getOrElse(rec.cwd)), List("cat-file", "-e", s"$sha^{commit}")).isRight)

  private def branchExists(root: Path, branch: String): Boolean =
    branch.nonEmpty && git(root, List("rev-parse", "--verify", s"refs/heads/$branch^{commit}")).isRight

  /** 只从 delegate 自己的 worktree 探测分支（主检出 cwd 的分支不是本次委托的工作分支）。 */
  private def detectBranch(rec: DelegateRegistry.Record): Option[String] =
    rec.worktree
      .map(_.trim)
      .filter(_.nonEmpty)
      .flatMap { dir =>
        git(Path.of(dir), List("rev-parse", "--abbrev-ref", "HEAD"))
          .toOption
          .map(_.trim)
          .filter(b => b.nonEmpty && b != "HEAD")
      }

  private def resolveSourceSha(root: Path, branch: String, reportedSha: Option[String]): Option[String] =
    git(root, List("rev-parse", "--verify", s"refs/heads/$branch^{commit}")).toOption.map(_.trim).filter(_.nonEmpty).orElse {
      reportedSha.filter(sha => git(root, List("cat-file", "-e", s"$sha^{commit}")).isRight)
    }

  /**
   * A 模式委托完成入队（引擎不建工作树）：从 delegate 记录回报的分支/提交锚点解析并
   * 走公开 API [[ChangeAcceptanceEngine.submitChange]] 入队；不触碰任何 ref。
   * 源已是目标线祖先时返回 ALREADY_MERGED（交给收口，不入队）。
   */
  def enqueueFromDelegateRecord(rec: DelegateRegistry.Record): Either[String, ChangeAcceptanceEngine.SubmitAck] =
    val rootOpt = rec.projectWorkspace.orElse(Option(rec.cwd)).map(_.trim).filter(_.nonEmpty).map(p => Path.of(p).toAbsolutePath.normalize)
    for
      taskId <- rec.taskId.map(_.trim).filter(_.nonEmpty).toRight("SUBMIT_SKIPPED: taskId missing")
      project <- rec.project.map(_.trim).filter(_.nonEmpty).toRight("SUBMIT_SKIPPED: project missing")
      root <- rootOpt.toRight("SUBMIT_SKIPPED: workspace missing")
      _ <- if Files.isDirectory(root) then Right(()) else Left(s"WORKSPACE_MISSING: $root")
      policy <- DeliveryMergeCoordinator.resolvePolicy(root, None).left.map(e => s"POLICY_INVALID: $e")
      store = new ChangeQueueStore(root)
      bindingOpt = store.getBinding(taskId)
      targetLine = Option(policy.integrationLine).map(_.trim).filter(_.nonEmpty)
        .orElse(rec.baseBranch.map(_.trim).filter(_.nonEmpty))
        .getOrElse("main")
      targetRef = ChangeAcceptanceEngine.normalizeFullRef(targetLine)
      reportedBranch = rec.branch.map(_.trim).filter(_.nonEmpty).filter(branchExists(root, _))
        .orElse(parseBranchCandidates(rec).find(branchExists(root, _)))
        .orElse(detectBranch(rec).filter(branchExists(root, _)))
      sourceBranch <- reportedBranch.toRight(s"NO_BOUND_BRANCH: task=$taskId delegate=${rec.id} has no reported branch or commit anchor")
      reportedSha = parseShaFromText(rec)
      sourceSha <- resolveSourceSha(root, sourceBranch, reportedSha)
        .toRight(s"SOURCE_ANCHOR_UNRESOLVED: branch=$sourceBranch not found and no resolvable commit anchor")
      _ <-
        if isAncestorSha(root, sourceSha, targetRef) then
          Left(s"ALREADY_MERGED: $sourceBranch@${sourceSha.take(12)} is already an ancestor of $targetRef (delegated to reconcile)")
        else Right(())
      ahead <- git(root, List("rev-list", "--count", s"$targetRef..$sourceSha"))
        .left
        .map(_ => s"REV_LIST_FAILED: $sourceBranch")
        .flatMap(out => out.trim.toIntOption.toRight(s"REV_LIST_FAILED: $sourceBranch"))
      _ <- if ahead <= 0 then Left(s"NO_COMMITS_AHEAD: branch=$sourceBranch has 0 commits ahead of $targetRef") else Right(())
      worktreeId = bindingOpt.map(_.worktreeId).filter(_.nonEmpty)
        .orElse(rec.worktree.map(p => Path.of(p).getFileName.toString).filter(_.nonEmpty))
        .getOrElse(s"task-$taskId")
      repoId = ChangeAcceptanceEngine.canonicalizeRepoId(
        root,
        bindingOpt.map(_.repoId).filter(_.nonEmpty).getOrElse(root.toString.replace('\\', '/'))
      )
      originDevice = bindingOpt.map(_.originDevice).filter(_.nonEmpty).getOrElse("local")
      delegateAddr = bindingOpt.map(_.delegate).filter(_.nonEmpty).getOrElse(s"delegate:${rec.id}")
      specId = s"TASK-$taskId"
      idempotencyKey = s"delegate-complete:$taskId:${rec.id}:$sourceSha"
      ack <- ChangeAcceptanceEngine.submitChange(
        root,
        ChangeAcceptanceEngine.SubmitInput(
          repoId = repoId,
          project = project,
          taskId = taskId,
          worktreeId = worktreeId,
          originDevice = originDevice,
          workspaceId = worktreeId,
          targetRef = targetRef,
          sourceBranch = sourceBranch,
          sourceSha = sourceSha,
          specId = specId,
          constraints = Nil,
          idempotencyKey = idempotencyKey,
          note = Some(rec.title),
          specRefs = List(SpecRef(specId, SpecRefOp.Reference)),
          submittedBy = delegateAddr
        )
      )
    yield ack

  /** 入队失败可见面：WARN + `.stand/change-queue/submit-failures.jsonl`（不吞 Left）。 */
  def recordSubmitFailure(workspace: Path, delegateId: String, reason: String): Unit =
    val reasonCode = reason.takeWhile(_ != ':').trim match
      case "" => "SUBMIT_FAILED"
      case code => code
    Try {
      val dir = workspace.toAbsolutePath.normalize.resolve(".stand/change-queue")
      Files.createDirectories(dir)
      val file = dir.resolve("submit-failures.jsonl")
      val line = io.circe.Json
        .obj(
          "at" -> nowIso().asJson,
          "delegateId" -> delegateId.asJson,
          "reasonCode" -> reasonCode.asJson,
          "detail" -> reason.take(500).asJson
        )
        .noSpaces
      Files.writeString(
        file,
        line + "\n",
        StandardCharsets.UTF_8,
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
    }
    logger.warn(s"[delivery-driver] change submit failed for $delegateId ($reasonCode): ${reason.take(300)}")

  def logKickFailure(delegateId: String, e: Throwable): Unit =
    logger.warn(s"[delivery-driver] post-enqueue kick failed for $delegateId: ${Option(e.getMessage).getOrElse(e.toString)}")

end DeliveryQueueDriver
