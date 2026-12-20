// scalafix:off DisableSyntax.return
package nebflow.core.project

import io.circe.Json
import io.circe.generic.auto.*
import io.circe.parser.decode
import io.circe.syntax.*
import nebflow.core.delegate.DelegateRegistry
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths, StandardOpenOption}
import java.time.Instant

import scala.util.Try

/**
 * The only entry point for a separately accepted delivery; ordinary task completion is not acceptance.
 */
object DeliveryMergeCoordinator:

  final case class BranchPolicy(
    version: Int = 1,
    integrationLine: String,
    developmentLine: String = "",
    mergeOnComplete: Boolean = true,
    protectedTargets: List[String] = Nil,
    protectedPush: List[String] = List("*"),
    gateTier: String = "two-tier-format-affected-tests",
    acceptCheck: Option[String] = None,
    /** 派发座位模式（作者裁定 2026-12-14 12:24）：A = 不建树不绑定（缺省）；B = 自动绑定 /
      * 入队 / 落地 / 回收。仅派发座位解析消费；归一见 [[BranchPolicy.normalizeMode]]。 */
    mode: String = "A",
    /** 排队条目超期可作废阈值（小时）。默认 168h = 7 天：与 design.md §6 的未合入过期 TTL
      * （7 天）及 scripts/stand-wt.py 默认 TTL 同口径，避免陈旧队列条目无限挂起。 */
    queueExpiryHours: Int = 168,
    /** 目标线合并租约 TTL（分钟）。默认 30 分钟（design.md §4.3 / 已裁定 8）。 */
    leaseTtlMinutes: Int = 30,
    /** 门禁档位来源（台账 #5608 2026-12-20）：manual = 手填（最高，acceptCheck 直用）；
      * derived-verified = 推导且本仓实测跑绿（执行链按档消费）；derived-unverified = 仅推导、
      * 未实测（不参与自动合入）。缺省 manual，老配置缺字段不报错。 */
    gateSource: String = "manual",
    /** 平时档预算（毫秒）。0 = 不限（仍被引擎门检硬上限截断）。缺省 15 分钟（作者裁定
      * 2026-12-20 11:01：预算默认 15 分钟、可改）。 */
    gateBudgetMs: Long = 15L * 60L * 1000L,
    /** 各档实测耗时（毫秒，{"fast":…,"standard":…,"full":…}；缺档/缺字段 = 无实测，
      * 由耗时记录点写回，绝不写死参照值）。 */
    gateDurationMs: Option[Map[String, Long]] = None
  )

  object BranchPolicy:
    /** mode 归一（作者裁定 2026-12-14 12:24「每个项目，默认都是使用A模式，B模式需要单独设置才生效」）：
      * 缺省 / 未知值 / 非字符串一律 A；只有显式 "B"（大小写不敏感——显式设置就算数）进 B。 */
    def normalizeMode(raw: Option[String]): String =
      raw.fold("A")(m => if m.trim.equalsIgnoreCase("B") then "B" else "A")

    given io.circe.Decoder[BranchPolicy] = io.circe.Decoder.instance { c =>
      // mode 归一先行：缺失 / 非字符串 / 未知值一律 A（裁定 2026-12-14；绝不因 mode 坏值拒整份策略）。
      val mode = normalizeMode(c.downField("mode").as[Option[String]].toOption.flatten)
      for
        version <- c.downField("version").as[Option[Int]].map(_.getOrElse(1))
        integrationLine <- c.downField("integrationLine").as[String]
        // 裁定 1a（2026-12-13）：写任务基线一律取 developmentLine 的 tip；缺省 = integrationLine。
        developmentLine <- c.downField("developmentLine").as[Option[String]].map(_.getOrElse(integrationLine))
        mergeOnComplete <- c.downField("mergeOnComplete").as[Option[Boolean]].map(_.getOrElse(true))
        protectedTargets <- c.downField("protectedTargets").as[Option[List[String]]].map(_.getOrElse(Nil))
        protectedPush <- c.downField("protectedPush").as[Option[List[String]]].map(_.getOrElse(List("*")))
        gateTier <- c.downField("gateTier").as[Option[String]].map(_.getOrElse("two-tier-format-affected-tests"))
        acceptCheck <- c.downField("acceptCheck").as[Option[String]]
        queueExpiryHours <- c.downField("queueExpiryHours").as[Option[Int]].map(_.getOrElse(168))
        leaseTtlMinutes <- c.downField("leaseTtlMinutes").as[Option[Int]].map(_.getOrElse(30))
        // 台账 #5608（2026-12-20）：缺省 manual / 15 分钟；老配置缺字段零迁移。
        gateSource <- c.downField("gateSource").as[Option[String]].map(_.getOrElse("manual"))
        gateBudgetMs <- c.downField("gateBudgetMs").as[Option[Long]].map(_.getOrElse(15L * 60L * 1000L))
        gateDurationMs <- c.downField("gateDurationMs").as[Option[Map[String, Long]]]
      yield BranchPolicy(version, integrationLine, developmentLine, mergeOnComplete, protectedTargets, protectedPush, gateTier, acceptCheck, mode, queueExpiryHours, leaseTtlMinutes, gateSource, gateBudgetMs, gateDurationMs)
    }

  final case class DeliveryAccepted(
    taskId: String,
    worktreeId: String,
    project: String,
    sourceSha: String,
    sourceBranch: String,
    integrationLine: String,
    acceptedBy: String,
    policyVersion: Int
  )

  final case class Result(
    status: String,
    mergeSha: Option[String],
    detail: String,
    conflictFiles: List[String] = Nil,
    testNames: List[String] = Nil
  )

  private final case class Receipt(taskId: String, worktreeId: String, sourceSha: String)
  private val logger = NebflowLogger.forName("stand.delivery.merge")

  def matchesProtected(branch: String, patterns: List[String]): Boolean =
    patterns.exists(p => branch == p || (p.endsWith("*") && branch.startsWith(p.dropRight(1))))

  /**
   * 裁定 1a 防线（2026-12-13）：目标线被某个工作树当作工作分支检出时返回持有者路径列表。
   * task-4692 根因——delegate 在树内检出 feat/base；落地前必须检出并拒绝。
   * 主检出目录（root 本身）天然持有集成分支，不算占用（DOSTEL 等单检出仓库除外豁免）。
   */
  def targetLineOccupied(root: Path, target: String): List[String] =
    val norm = (p: String) => p.replace('\\', '/').stripSuffix("/").toLowerCase
    def realNorm(p: Path): String =
      try norm(p.toRealPath().toString)
      catch case _: Exception => norm(p.toAbsolutePath.normalize.toString)
    val rootNorm = realNorm(root)
    git(root, List("worktree", "list", "--porcelain")).toOption.getOrElse("").split("\n\n").flatMap {
      entry =>
        entry.split("\n").toList match
          case wtLine :: rest if wtLine.startsWith("worktree ") =>
            val path = wtLine.drop("worktree ".length)
            if norm(path) == rootNorm || Try(realNorm(Path.of(path))) .getOrElse("") == rootNorm then None
            else
              rest.collectFirst { case b if b.startsWith("branch ") => b.drop("branch ".length) } match
                case Some(s"refs/heads/$t") if t == target => Some(path)
                case _ => None
          case _ => None
    }.toList

  def resolvePolicy(root: Path, fallbackBase: Option[String]): Either[String, BranchPolicy] =
    val canonicalPolicy = root.resolve(".stand/branch-policy.json")
    val legacyPolicy = root.resolve(".nebflow/branch-policy.json")
    val policyFile =
      if Files.isRegularFile(canonicalPolicy) then canonicalPolicy
      else if Files.isRegularFile(legacyPolicy) then legacyPolicy
      else canonicalPolicy
    if !Files.isRegularFile(policyFile) then
      val integration = fallbackBase.map(_.trim).filter(_.nonEmpty).getOrElse("main")
      // 策略文件缺失必须可见（task 5336-M1）：允许退默认，但显式 WARN 并写明找过的两个路径。
      logger.warnSync(
        s"branch-policy.json missing: searched ${canonicalPolicy.toAbsolutePath.normalize} and ${legacyPolicy.toAbsolutePath.normalize} " +
          s"— falling back to defaults (mode=A, integrationLine=$integration, protectedTargets=[], acceptCheck=None)"
      )
      Right(
        BranchPolicy(
          version = 1,
          integrationLine = integration,
          developmentLine = integration,
          mergeOnComplete = true,
          protectedTargets = Nil,
          protectedPush = List("*"),
          gateTier = "two-tier-format-affected-tests",
          acceptCheck = None
        )
      )
    else
      decode[BranchPolicy](Files.readString(policyFile, StandardCharsets.UTF_8)) match
        case Left(err) => Left(s"invalid policy: ${err.getMessage}")
        case Right(p) if p.version != 1 => Left(s"unsupported branch policy version: ${p.version}")
        case Right(p) if p.integrationLine.trim.isEmpty => Left("integrationLine must be non-empty")
        case Right(p) => Right(p)

  private def extractFailedCases(output: String): List[String] =
    output.linesIterator
      .map(_.trim)
      .filter { line =>
        val lower = line.toLowerCase
        line.nonEmpty && (lower.contains("fail") || lower.contains("[error]") || line.startsWith("✗"))
      }
      .distinct
      .toList

  private def readReceipts(path: Path): Set[Receipt] =
    if !Files.isRegularFile(path) then Set.empty
    else
      Files.readAllLines(path, StandardCharsets.UTF_8).toArray.toList.flatMap { raw =>
        decode[Json](raw.toString).toOption.flatMap { row =>
          for
            task <- row.hcursor.get[String]("taskId").toOption
            worktree <- row.hcursor.get[String]("worktreeId").toOption
            sha <- row.hcursor.get[String]("sourceSha").toOption
          yield Receipt(task, worktree, sha)
        }
      }.toSet

  private def git(root: Path, args: List[String]): Either[String, String] =
    try
      val process = new ProcessBuilder(("git" :: "-C" :: root.toString :: args)*).redirectErrorStream(true).start()
      val output = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
      if process.waitFor() == 0 then Right(output) else Left(output)
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))

  private def runShell(dir: Path, command: String): (Int, String) =
    val isWindows = System.getProperty("os.name", "").toLowerCase.contains("win")
    val cmd = if isWindows then Seq("cmd", "/c", command) else Seq("sh", "-c", command)
    val process = new ProcessBuilder(cmd*).directory(dir.toFile).redirectErrorStream(true).start()
    val output = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    (process.waitFor(), output)

  private def isManifestOnlyCheck(cmd: String): Boolean =
    val lower = cmd.toLowerCase
    lower.contains("--manifest-only") &&
      !lower.contains("&&") &&
      !lower.contains(";") &&
      !lower.contains("sbt") &&
      !lower.contains("testonly") &&
      !lower.contains("run-accept-gate")

  private def updateRegistryState(
    registryFile: Path,
    registry: io.circe.JsonObject,
    state: String,
    mergeSha: Option[String] = None,
    target: Option[String] = None,
    sourceSha: Option[String] = None,
    error: Option[String] = None,
    conflictFiles: List[String] = Nil,
    conflictResolution: Option[Json] = None
  ): Unit =
    var obj = registry.add("state", state.asJson)
    mergeSha.foreach(sha => obj = obj.add("merge_commit", sha.asJson).add("merge_completed_at", Instant.now().toString.asJson))
    target.foreach(t => obj = obj.add("merge_target", t.asJson))
    sourceSha.foreach(s => obj = obj.add("merge_source_tip", s.asJson))
    obj = error match
      case Some(err) => obj.add("merge_error", err.asJson)
      case None => obj.remove("merge_error")
    obj =
      if conflictFiles.nonEmpty then obj.add("conflict_files", conflictFiles.asJson)
      else obj.remove("conflict_files")
    obj = conflictResolution match
      case Some(cr) => obj.add("conflict_resolution", cr)
      case None => obj.remove("conflict_resolution")
    Try(Files.writeString(registryFile, Json.fromJsonObject(obj).noSpaces, StandardCharsets.UTF_8))
    ()

  def accept(workspace: Path, event: DeliveryAccepted, gateCommand: Option[String] = None): Result =
    val root = workspace.toAbsolutePath.normalize
    val registryFile = root.resolve(s".stand/registry/${event.worktreeId}.json")
    val eventsFile = root.resolve(".stand/registry/delivery-events.jsonl")
    if !Files.isRegularFile(registryFile) then return Result("rejected", None, "registered worktree missing")
    val registry = decode[Json](Files.readString(registryFile, StandardCharsets.UTF_8)).toOption
      .flatMap(_.asObject) match
      case Some(obj) => obj
      case None => return Result("rejected", None, "invalid worktree registry")
    val policy = resolvePolicy(root, registry("base_ref").flatMap(_.asString)) match
      case Left(err) => return Result("rejected", None, err)
      case Right(value) => value
    if event.acceptedBy != "engine-auto" && event.acceptedBy != "nebula" && event.acceptedBy != "author" then
      return Result("rejected", None, "invalid acceptedBy")
    val target = policy.integrationLine
    if matchesProtected(target, policy.protectedTargets) && event.acceptedBy != "author" then
      updateRegistryState(registryFile, registry, "needs_approval", target = Some(target), error = Some(s"protected target $target requires author confirmation"))
      return Result("approval_required", None, s"protected target $target requires author confirmation")
    if !policy.mergeOnComplete && event.acceptedBy == "engine-auto" then
      return Result("merge_disabled", None, "mergeOnComplete=false")
    targetLineOccupied(root, target) match
      case Nil => ()
      case holders =>
        return Result(
          "rejected",
          None,
          s"TARGET_LINE_OCCUPIED: integration line '$target' is checked out as working branch in worktree(s): ${holders.mkString(", ")} — detach before delivery"
        )
    val branch = registry("branch").flatMap(_.asString) match
      case Some(b) => b
      case None => return Result("rejected", None, "worktree branch missing")
    if event.integrationLine.nonEmpty && event.integrationLine != target then
      return Result("rejected", None, "event integration line does not match project policy")
    if branch != event.sourceBranch then
      return Result("rejected", None, "source branch does not match registered worktree")
    val task = registry("task_id").flatMap(_.asString).getOrElse("")
    if task != event.taskId then return Result("rejected", None, "task id does not match registered worktree")
    if readReceipts(eventsFile).contains(Receipt(event.taskId, event.worktreeId, event.sourceSha)) then
      return Result("already_accepted", None, "idempotent delivery receipt already exists")
    val sourceSha = git(root, List("rev-parse", s"refs/heads/$branch^{commit}")) match
      case Left(reason) => return Result("rejected", None, reason)
      case Right(sha) => sha
    if sourceSha != event.sourceSha then
      return Result("rejected", None, "source SHA changed; re-accept current delivery")

    val baseSha = git(root, List("rev-parse", "--verify", s"refs/heads/$target^{commit}")) match
      case Left(reason) => return Result("target_missing", None, reason)
      case Right(sha) => sha

    val effectiveGateCmd = gateCommand.orElse(policy.acceptCheck).map(_.trim).filter(_.nonEmpty)
    if effectiveGateCmd.isEmpty || effectiveGateCmd.exists(isManifestOnlyCheck) then
      val msg = "acceptCheck / gateCommand with behavior tests is required; manifest-only or missing gate cannot merge"
      updateRegistryState(registryFile, registry, "gate_not_configured", target = Some(target), error = Some(msg))
      return Result("gate_not_configured", None, msg)

    val temp = Files.createTempDirectory("stand-delivery-merge-")
    val mergeRoot = temp.resolve("tree")
    git(root, List("worktree", "add", "--detach", mergeRoot.toString, baseSha)) match
      case Left(reason) => return Result("rejected", None, s"temporary worktree failed: $reason")
      case Right(_) => ()

    def cleanup(dir: Path): Unit =
      git(root, List("worktree", "remove", "--force", dir.toString))
      ()

    git(mergeRoot, List("merge", "--no-ff", "--no-edit", branch)) match
      case Left(reason) =>
        val files = git(mergeRoot, List("diff", "--name-only", "--diff-filter=U")).toOption.getOrElse("").linesIterator.filter(_.nonEmpty).toList
        git(mergeRoot, List("merge", "--abort"))
        cleanup(mergeRoot)
        val conflictPkg = SpecConflictMapper.mapConflicts(root, files, target, baseSha, branch)
        val detailWithSpec = s"$reason\nconflictResolution=${conflictPkg.toJson.noSpaces}"
        updateRegistryState(
          registryFile,
          registry,
          "conflict_pending",
          target = Some(target),
          error = Some(reason),
          conflictFiles = files,
          conflictResolution = Some(conflictPkg.toJson)
        )
        TaskLedgerStore.open().recordDeliveryAcceptedSync(
          event.taskId, event.worktreeId, event.project, sourceSha, branch, target, event.acceptedBy, policy.version,
          policy.gateTier, "conflict", baseSha, None, "conflict_pending", files
        )
        return Result("conflict_pending", None, detailWithSpec, conflictFiles = files)
      case Right(_) => ()

    SpecRegressionGate.detectGitSpecWeakening(mergeRoot, baseSha) match
      case Some(weak) =>
        cleanup(mergeRoot)
        updateRegistryState(registryFile, registry, "spec_weakened", target = Some(target), error = Some(weak.detail))
        TaskLedgerStore.open().recordDeliveryAcceptedSync(
          event.taskId, event.worktreeId, event.project, sourceSha, branch, target, event.acceptedBy, policy.version,
          policy.gateTier, s"spec-weakened:${weak.reasonCode}", baseSha, None, "spec_weakened", Nil
        )
        return Result("spec_weakened", None, weak.detail, testNames = weak.weakenedAssertions ++ weak.unexecutedConstraints)
      case None => ()

    val cmd = effectiveGateCmd.get
    val (exit, output) = runShell(mergeRoot, cmd)
    val gateResult =
      if exit == 0 then "strict-passed"
      else
        val mergeFailures = extractFailedCases(output)
        val baselineDir = temp.resolve("baseline")
        git(root, List("worktree", "add", "--detach", baselineDir.toString, baseSha)) match
          case Left(_) =>
            cleanup(mergeRoot)
            updateRegistryState(registryFile, registry, "new_red_blocked", target = Some(target), error = Some(output))
            TaskLedgerStore.open().recordDeliveryAcceptedSync(
              event.taskId, event.worktreeId, event.project, sourceSha, branch, target, event.acceptedBy, policy.version,
              policy.gateTier, "new-red", baseSha, None, "new_red_blocked", Nil
            )
            return Result("new_red_blocked", None, output, testNames = mergeFailures)
          case Right(_) =>
            val (baseExit, baseOut) = runShell(baselineDir, cmd)
            cleanup(baselineDir)
            if baseExit != 0 then
              val baselineFailures = extractFailedCases(baseOut)
              cleanup(mergeRoot)
              val incidentMsg = s"INCIDENT: baseline ${baseSha.take(12)} is red; strict gate halts without silent exemption: $baseOut"
              updateRegistryState(registryFile, registry, "baseline_red_incident", target = Some(target), error = Some(incidentMsg))
              TaskLedgerStore.open().recordDeliveryAcceptedSync(
                event.taskId, event.worktreeId, event.project, sourceSha, branch, target, event.acceptedBy, policy.version,
                policy.gateTier, s"baseline-red-incident:${baselineFailures.mkString(";")}", baseSha, None, "baseline_red_incident", Nil
              )
              return Result("baseline_red_incident", None, incidentMsg, testNames = baselineFailures)
            else
              cleanup(mergeRoot)
              updateRegistryState(registryFile, registry, "new_red_blocked", target = Some(target), error = Some(output))
              TaskLedgerStore.open().recordDeliveryAcceptedSync(
                event.taskId, event.worktreeId, event.project, sourceSha, branch, target, event.acceptedBy, policy.version,
                policy.gateTier, s"new-red:${mergeFailures.mkString(";")}", baseSha, None, "new_red_blocked", Nil
              )
              return Result("new_red_blocked", None, output, testNames = mergeFailures)

    val mergeSha = git(mergeRoot, List("rev-parse", "HEAD")) match
      case Left(reason) => cleanup(mergeRoot); return Result("rejected", None, reason)
      case Right(sha) => sha

    if git(root, List("rev-parse", "--verify", s"refs/heads/$target^{commit}")).toOption.forall(_ != baseSha) then
      cleanup(mergeRoot)
      return Result("target_changed", None, "integration target moved during validation")

    git(root, List("update-ref", s"refs/heads/$target", mergeSha, baseSha)) match
      case Left(reason) => cleanup(mergeRoot); return Result("target_changed", None, reason)
      case Right(_) => ()

    cleanup(mergeRoot)

    // Unified reclamation via CleanupJob (deletes both managed worktree and source branch).
    val sourceWtDir = root.resolve(".stand/worktrees").resolve(event.worktreeId)
    val queueStore = new ChangeQueueStore(root)
    val cleanupJob = ChangeQueueModels.CleanupJob(
      jobId = s"cleanup-dmc-${event.worktreeId}-${java.util.UUID.randomUUID().toString.take(8)}",
      changeId = event.taskId,
      worktreeId = event.worktreeId,
      worktreePath = sourceWtDir.toString,
      branch = branch,
      expectedSourceSha = sourceSha,
      status = ChangeQueueModels.CleanupStatus.Pending,
      reasonCode = "PENDING_RECLAIM",
      detail = "Queued for unified CleanupJob reclamation after delivery acceptance",
      updatedAt = Instant.now().toString
    )
    queueStore.saveCleanupJob(cleanupJob)
    ChangeAcceptanceEngine.executeCleanup(root, cleanupJob.jobId)

    val receipt = Json.obj(
      "kind" -> "delivery-accepted".asJson,
      "at" -> Instant.now().toString.asJson,
      "taskId" -> event.taskId.asJson,
      "worktreeId" -> event.worktreeId.asJson,
      "project" -> event.project.asJson,
      "sourceSha" -> sourceSha.asJson,
      "sourceBranch" -> branch.asJson,
      "integrationLine" -> target.asJson,
      "acceptedBy" -> event.acceptedBy.asJson,
      "policyVersion" -> policy.version.asJson,
      "gateTier" -> policy.gateTier.asJson,
      "gateResult" -> gateResult.asJson,
      "targetBaseSha" -> baseSha.asJson,
      "mergeSha" -> mergeSha.asJson,
      "status" -> "merged".asJson
    )
    Files.createDirectories(eventsFile.getParent)
    updateRegistryState(
      registryFile,
      registry,
      "merged",
      mergeSha = Some(mergeSha),
      target = Some(target),
      sourceSha = Some(sourceSha)
    )
    Files.writeString(
      eventsFile,
      receipt.noSpaces + "\n",
      StandardCharsets.UTF_8,
      StandardOpenOption.CREATE,
      StandardOpenOption.APPEND
    )
    val stored = TaskLedgerStore.open().recordDeliveryAcceptedSync(
      event.taskId, event.worktreeId, event.project, sourceSha, branch, target, event.acceptedBy, policy.version,
      policy.gateTier, gateResult, baseSha, Some(mergeSha), "merged", Nil
    )
    if stored.isLeft then
      Result("merged_ledger_pending", Some(mergeSha), stored.left.toOption.map(_.message).getOrElse("task history append failed"))
    else
      Result("merged", Some(mergeSha), receipt.noSpaces)

  /**
   * Retired as an independent landing path: delegates to ChangeAcceptanceEngine.submitOnDelegateCompleted
   * so completed delegates enqueue into ChangeQueue without mutating authoritative refs directly.
   */
  def tryAutoAcceptOnDelegateCompleted(rec: DelegateRegistry.Record): Option[Result] =
    ChangeAcceptanceEngine.submitOnDelegateCompleted(rec).map {
      case Right(ack) =>
        Result("queued", None, s"Enqueued change ${ack.change.changeId} onto ${ack.change.targetRef} (idempotentReplay=${ack.idempotentReplay})")
      case Left(err) =>
        Result("awaiting_acceptance", None, err)
    }
