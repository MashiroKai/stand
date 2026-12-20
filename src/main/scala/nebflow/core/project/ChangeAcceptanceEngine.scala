// scalafix:off DisableSyntax.return
package nebflow.core.project

import io.circe.Json
import io.circe.parser.decode
import io.circe.syntax.*
import nebflow.core.delegate.DelegateRegistry
import nebflow.core.project.ChangeQueueModels.*
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, StandardOpenOption}
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

import scala.util.Try

object ChangeAcceptanceEngine:
  private val logger = NebflowLogger.forName("stand.change.acceptance")

  final case class SubmitInput(
    repoId: String,
    project: String,
    taskId: String,
    worktreeId: String,
    originDevice: String,
    workspaceId: String,
    targetRef: String,
    sourceBranch: String,
    sourceSha: String,
    specId: String,
    constraints: List[ConstraintAssertion],
    idempotencyKey: String,
    note: Option[String] = None,
    specRefs: List[SpecRef] = Nil,
    submittedBy: String = ""
  )

  final case class EnsuredWorkspace(
    worktreeId: String,
    worktreePath: String,
    sourceBranch: String,
    baseSha: String,
    targetLine: String,
    policyRevision: Int,
    repoId: String,
    binding: TaskBinding
  )

  /**
   * 派发座位解析结果（mode 批 2026-12-14，作者裁定「每个项目，默认都是使用A模式，B模式
   * 需要单独设置才生效」）：
   *  - mode=A ⇒ ensured=None——不建树、不写绑定、不报错；delegate 在派发工作区运行
   *    （是否建树/合并由责任 Bot 问作者——提示词层规则，不在引擎）。
   *  - mode=B ⇒ ensured=Some——现有绑定路径（建树 / 绑定 / 入队 / 落地 / 回收）。
   * policyFile = 实际使用的策略文件（None = 主检出也没有策略文件 → 缺省 A）；
   * mainRoot = 策略与绑定锚点（仓库主检出根，非派发工作区——裁定 d）。
   */
  final case class DispatchSeat(
    mode: String,
    mainRoot: Path,
    policyFile: Option[Path],
    ensured: Option[EnsuredWorkspace]
  )

  final case class SubmitAck(
    change: ChangeRequest,
    idempotentReplay: Boolean,
    enqueued: Boolean
  )

  final case class ConstraintEvalOutcome(
    passed: Boolean,
    reasonCode: String,
    detail: String,
    newFailures: List[String] = Nil,
    existingFailures: List[String] = Nil,
    fixedFailures: List[String] = Nil,
    unknownFailures: List[String] = Nil,
    unexecutedConstraints: List[String] = Nil
  )

  final case class LandingOutcome(
    status: String,
    reasonCode: String,
    detail: String,
    candidateSha: Option[String] = None,
    conflictFiles: List[String] = Nil,
    receipt: Option[DeliveryReceipt] = None,
    cleanupJob: Option[CleanupJob] = None
  )

  /** 队列收口对账报告（task 5336-M1）：M2 在启动与每次看门狗周期调用 reconcileQueuedChanges 后可直接记录/展示。 */
  final case class CloseoutReport(
    normalizedQueues: Int = 0,
    normalizedChanges: Int = 0,
    landedManual: List[String] = Nil,
    supersededByNewer: List[String] = Nil,
    supersededNoCommits: List[String] = Nil,
    supersededExpired: List[String] = Nil,
    leasesReleased: Int = 0,
    skipped: List[String] = Nil,
    evaluatedAt: String = "",
    reclaimedWorktrees: List[String] = Nil,
    manualCleanup: List[String] = Nil,
    registryReleased: List[String] = Nil,
    registryKept: List[String] = Nil
  )

  def normalizeFullRef(ref: String): String =
    val trimmed = ref.trim
    if trimmed.startsWith("refs/") then trimmed else s"refs/heads/$trimmed"

  def shortBranchName(ref: String): String =
    val norm = normalizeFullRef(ref)
    if norm.startsWith("refs/heads/") then norm.stripPrefix("refs/heads/") else norm

  def queueKeyFor(repoId: String, targetRef: String): String =
    s"$repoId::${normalizeFullRef(targetRef)}"

  private def pathNorm(p: Path): String =
    p.toAbsolutePath.normalize.toString.replace('\\', '/').stripSuffix("/")

  private def samePathText(a: String, b: String): Boolean =
    val isWin = System.getProperty("os.name", "").toLowerCase.contains("win")
    if isWin then a.equalsIgnoreCase(b) else a == b

  /** 规范 repoId = 主检出规范路径（design.md:88/:385）；remote URL 只做展示元数据。 */
  def canonicalRepoId(workspace: Path): String =
    val root = workspace.toAbsolutePath.normalize
    try pathNorm(root.toRealPath().normalize)
    catch case _: Exception => pathNorm(root)

  private def isRepoAlias(raw: String, root: Path): Boolean =
    val trimmed = raw.trim
    if trimmed.isEmpty then false
    else if samePathText(trimmed.replace('\\', '/').stripSuffix("/"), canonicalRepoId(root)) then true
    else if trimmed.contains("://") then
      val origin = git(root, List("remote", "get-url", "origin")).toOption.map(_.trim).filter(_.nonEmpty)
      origin.exists(_.equalsIgnoreCase(trimmed))
    else
      val pathMatches = Try(Path.of(trimmed)).toOption.exists { p =>
        val abs = if p.isAbsolute then p.normalize else root.resolve(p).normalize
        Try(Files.isSameFile(abs, root)).getOrElse(samePathText(pathNorm(abs), canonicalRepoId(root)))
      }
      pathMatches ||
      git(root, List("remote", "get-url", "origin")).toOption.map(_.trim).exists(_.equalsIgnoreCase(trimmed))

  /** 入队/建账前把同仓别名（origin URL / 非规范路径）归一为规范路径；任意非别名 repoId 原样保留。 */
  def canonicalizeRepoId(workspace: Path, repoId: String): String =
    val root = workspace.toAbsolutePath.normalize
    if isRepoAlias(repoId, root) then canonicalRepoId(root) else repoId.trim

  private def revParseCommit(dir: Path, ref: String): Option[String] =
    git(dir, List("rev-parse", "--verify", s"$ref^{commit}")).toOption.map(_.trim).filter(_.nonEmpty)

  private def isAncestor(dir: Path, ancestor: String, descendant: String): Boolean =
    ancestor.nonEmpty && descendant.nonEmpty &&
      git(dir, List("merge-base", "--is-ancestor", ancestor, descendant)).isRight

  private def mergeTreeEqualsTarget(dir: Path, targetSha: String, sourceSha: String): Boolean =
    val targetTree = git(dir, List("rev-parse", "--verify", s"$targetSha^{tree}")).toOption.map(_.trim)
    git(dir, List("merge-tree", "--write-tree", targetSha, sourceSha)).toOption.exists { out =>
      val tree = out.linesIterator.map(_.trim).find(_.matches("[0-9a-f]{40,64}")).getOrElse("")
      tree.nonEmpty && targetTree.contains(tree)
    }

  private def findManualMergeSha(dir: Path, sourceSha: String, targetSha: String): Option[String] =
    git(dir, List("log", "--ancestry-path", "--merges", "--reverse", "--format=%H", s"$sourceSha..$targetSha"))
      .toOption
      .map(_.linesIterator.map(_.trim).filter(_.nonEmpty).toList)
      .flatMap(_.headOption)

  private def parseInstantMs(raw: String): Option[Long] =
    val trimmed = raw.trim
    if trimmed.isEmpty then None
    else
      Try(Instant.parse(trimmed).toEpochMilli).toOption
        .orElse(Try(java.time.OffsetDateTime.parse(trimmed).toInstant.toEpochMilli).toOption)

  private def isTerminalChangeStatus(status: ChangeStatus): Boolean =
    status == ChangeStatus.Landed || status == ChangeStatus.Cancelled || status == ChangeStatus.Superseded

  def isolatedCacheDir(workspace: Path, worktreeId: String): Path =
    workspace.toAbsolutePath.normalize.resolve(".stand/tmp").resolve(worktreeId).resolve("cache")

  private def git(dir: Path, args: List[String]): Either[String, String] =
    try
      val process = new ProcessBuilder(("git" :: "-C" :: dir.toString :: args)*).redirectErrorStream(true).start()
      val output = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
      if process.waitFor() == 0 then Right(output) else Left(output)
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))

  // ── #5455: 自动回收安全闸与人工清单（shared by executeCleanup / closeout reclaim） ──

  private val inFlightGitMarkers =
    List("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "rebase-merge", "rebase-apply")

  private def sameDirPath(probe: String, dir: Path): Boolean =
    Try(Files.isSameFile(Path.of(probe), dir)).getOrElse(false)

  private def inFlightGitOp(dir: Path): Option[String] =
    git(dir, List("rev-parse", "--git-dir")).toOption.map(_.trim).filter(_.nonEmpty).flatMap { raw =>
      val p = Path.of(raw)
      val gd = if p.isAbsolute then p.normalize else dir.resolve(p).normalize
      inFlightGitMarkers.find(m => Files.exists(gd.resolve(m)))
    }

  /** Pinned = explicit pin flag, approved pin_status, or an approved retain_request whose `until` is still in the future. */
  private def isRegistryPinned(root: Path, worktreeId: String): Option[String] =
    if worktreeId.isEmpty then None
    else
      readRegistryObject(root, worktreeId).flatMap { obj =>
        val retain = obj("retain_request").flatMap(_.asObject)
        val retainActive = retain.exists { rr =>
          rr("approval").flatMap(_.asString).contains("approved") &&
            rr("until").flatMap(_.asString).flatMap(parseInstantMs).exists(_ > System.currentTimeMillis())
        }
        val pinned =
          obj("pin").flatMap(_.asBoolean).getOrElse(false) ||
            obj("pin_status").flatMap(_.asString).contains("approved") ||
            retainActive
        if pinned then
          Some(
            obj("pin_reason").flatMap(_.asString).filter(_.nonEmpty)
              .orElse(retain.flatMap(_("reason")).flatMap(_.asString).filter(_.nonEmpty))
              .getOrElse("pinned")
          )
        else None
      }

  /** Append one manual-cleanup record (JSONL) under `.stand/registry/cleanup-manual.jsonl`. */
  private def appendManualCleanup(
    root: Path,
    wtId: String,
    wtPath: String,
    branch: String,
    reason: String,
    source: String,
    detail: String
  ): Unit =
    Try {
      val file = root.resolve(".stand/registry/cleanup-manual.jsonl")
      Files.createDirectories(file.getParent)
      val entry = Json.obj(
        "at" -> Instant.now().toString.asJson,
        "wt" -> wtId.asJson,
        "path" -> wtPath.asJson,
        "branch" -> branch.asJson,
        "reason" -> reason.asJson,
        "source" -> source.asJson,
        "detail" -> detail.asJson
      )
      Files.writeString(
        file,
        entry.noSpaces + "\n",
        StandardCharsets.UTF_8,
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
    }
    ()

  /**
   * #5455 observe switch: when enabled every automatic delete/reconcile only appends a
   * "would do" record to `.stand/registry/wt-auto-recycle-observe.jsonl` and mutates nothing.
   * Precedence: sysprop `stand.wt.observe` > env `STAND_WT_OBSERVE` > project config
   * `.stand/wt-auto-recycle.json` {"observe": bool} > default false (live).
   */
  private def parseObserveBool(raw: String): Option[Boolean] =
    raw.trim.toLowerCase match
      case "1" | "true" | "yes" | "on" => Some(true)
      case "0" | "false" | "no" | "off" => Some(false)
      case _ => None

  private def observeModeFromFile(root: Path): Option[Boolean] =
    val cfg = root.resolve(".stand/wt-auto-recycle.json")
    if Files.isRegularFile(cfg) && !Files.isSymbolicLink(cfg) then
      Try(decode[Json](Files.readString(cfg, StandardCharsets.UTF_8)).toOption).toOption.flatten
        .flatMap(_.asObject)
        .flatMap(_("observe"))
        .flatMap(v => v.asBoolean.orElse(v.asString.flatMap(parseObserveBool)))
    else None

  private def observeMode(root: Path): Boolean =
    Option(System.getProperty("stand.wt.observe"))
      .orElse(Option(System.getenv("STAND_WT_OBSERVE")))
      .map(_.trim)
      .filter(_.nonEmpty)
      .flatMap(parseObserveBool)
      .orElse(observeModeFromFile(root))
      .getOrElse(false)

  private def appendObserveAudit(
    root: Path,
    source: String,
    action: String,
    wt: String,
    wtPath: String,
    branch: String,
    reason: String,
    detail: String
  ): Unit =
    Try {
      val file = root.resolve(".stand/registry/wt-auto-recycle-observe.jsonl")
      Files.createDirectories(file.getParent)
      val entry = Json.obj(
        "at" -> Instant.now().toString.asJson,
        "mode" -> "observe".asJson,
        "source" -> source.asJson,
        "action" -> action.asJson,
        "wt" -> wt.asJson,
        "path" -> wtPath.asJson,
        "branch" -> branch.asJson,
        "reason" -> reason.asJson,
        "detail" -> detail.asJson
      )
      Files.writeString(
        file,
        entry.noSpaces + "\n",
        StandardCharsets.UTF_8,
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
    }
    ()

  /** Update an existing registry projection after a worktree/branch was reclaimed (no-op when file absent). */
  private def markRegistryRemoved(root: Path, worktreeId: String, state: String, at: String): Unit =
    if worktreeId.nonEmpty then
      val regFile = root.resolve(".stand/registry").resolve(s"$worktreeId.json")
      if Files.isRegularFile(regFile) then
        readRegistryObject(root, worktreeId).foreach { obj =>
          val withMerged = if obj.contains("merged_at") then obj else obj.add("merged_at", at.asJson)
          val updated = withMerged.add("state", state.asJson).add("removed_at", at.asJson)
          writeRegistryObject(root, worktreeId, updated)
        }

  /**
   * Delete a source branch ONLY when its tip is already contained in targetRef, and ONLY via
   * `git branch -d` (never `-D`, never `update-ref -d`). The branch's upstream is pointed at
   * targetRef for the check so `-d` enforces "merged into target" even when the primary
   * checkout is on a different branch.
   */
  private def deleteBranchMergedInto(root: Path, branch: String, targetRef: String): Either[String, Unit] =
    if branch.isEmpty then Left("EMPTY_BRANCH")
    else revParseCommit(root, s"refs/heads/$branch") match
      case None => Right(())
      case Some(tip) =>
        val targetSha = revParseCommit(root, targetRef)
        if !targetSha.exists(t => isAncestor(root, tip, t)) then
          Left(s"NOT_MERGED: $branch (${tip.take(12)}) is not contained in $targetRef")
        else
          val shortTarget = shortBranchName(targetRef)
          git(root, List("branch", s"--set-upstream-to=$shortTarget", branch))
            .flatMap(_ => git(root, List("branch", "-d", branch)))
            .map(_ => ())

  /**
   * #5455 补充 (#5453 round 3): `git worktree remove` returns rc=0 on Windows but can leave a
   * junction shell (e.g. `<wt>/node_modules` from the symlink/junction dependency backend) behind.
   * Remove ONLY that known junction shell via `cmd /c rmdir` (no /S: a junction is removed without
   * following it; a real non-empty directory is left untouched) and then the worktree directory
   * itself only when it is now empty. Never recurses into regular files.
   */
  private def cleanupWorktreeResidue(wtDir: Path): Unit =
    val noFollow = java.nio.file.LinkOption.NOFOLLOW_LINKS
    if System.getProperty("os.name", "").toLowerCase.contains("win") && Files.exists(wtDir, noFollow) then
      val nodeModules = wtDir.resolve("node_modules")
      if Files.exists(nodeModules, noFollow) then
        Try(new ProcessBuilder("cmd", "/c", "rmdir", nodeModules.toString).redirectErrorStream(true).start().waitFor())
        ()
      val empty =
        if Files.isDirectory(wtDir, noFollow) then
          val stream = Files.list(wtDir)
          try stream.findAny().isEmpty finally stream.close()
        else false
      if empty then
        Try(new ProcessBuilder("cmd", "/c", "rmdir", wtDir.toString).redirectErrorStream(true).start().waitFor())
        ()
    ()

  private def contentDigest(input: SubmitInput): String =
    val specRefsStr = input.specRefs
      .map(r => s"${r.specId}:${r.op.value}:${r.retiredByOpenSpec.getOrElse("")}")
      .mkString(",")
    val payload = List(
      input.repoId,
      normalizeFullRef(input.targetRef),
      input.taskId,
      input.worktreeId,
      input.sourceBranch,
      input.sourceSha,
      input.specId,
      input.constraints.map(c => s"${c.specId}:${c.assertionId}:${c.testSelector}:${c.required}:${c.retiredBySpec.getOrElse("")}").mkString(","),
      specRefsStr,
      input.submittedBy
    ).mkString("|")
    MessageDigest.getInstance("SHA-256").digest(payload.getBytes(StandardCharsets.UTF_8)).take(16).map("%02x".format(_)).mkString

  def bindTask(
    store: ChangeQueueStore,
    taskId: String,
    repoId: String,
    originDevice: String,
    workspaceId: String,
    worktreePath: Option[String],
    branch: Option[String],
    baseSha: Option[String],
    lifecycle: String,
    owner: String,
    bindingId: String = "",
    delegate: String = "",
    worktreeId: String = "",
    targetLine: String = "",
    policyRevision: Int = 1,
    state: String = "active"
  ): Either[String, TaskBinding] =
    val resolvedBindingId = if bindingId.nonEmpty then bindingId else s"bind-$taskId-${UUID.randomUUID().toString.take(8)}"
    val resolvedWtId = if worktreeId.nonEmpty then worktreeId else workspaceId
    val resolvedPath = worktreePath.getOrElse("")
    val resolvedBranch = branch.getOrElse("")
    // 裁定 1a 防线：绑定不得把目标线本身登记为工作分支
    if resolvedBranch.nonEmpty && targetLine.nonEmpty && resolvedBranch == targetLine then
      Left(s"TARGET_LINE_AS_WORKING_BRANCH: branch '$resolvedBranch' must not equal target line '$targetLine' (task=$taskId)")
    else store.getBinding(taskId) match
      case Some(existing) =>
        if existing.repoId != repoId || existing.originDevice != originDevice then
          Left(s"TASK_BINDING_CONFLICT: task=$taskId bound to repo=${existing.repoId} device=${existing.originDevice}")
        else
          val updated = existing.copy(
            workspaceId = workspaceId,
            worktreePath = worktreePath.orElse(existing.worktreePath),
            branch = branch.orElse(existing.branch),
            baseSha = baseSha.orElse(existing.baseSha),
            lifecycle = lifecycle,
            updatedAt = Instant.now().toString,
            bindingId = if existing.bindingId.nonEmpty then existing.bindingId else resolvedBindingId,
            delegate = if delegate.nonEmpty then delegate else existing.delegate,
            worktreeId = if resolvedWtId.nonEmpty then resolvedWtId else existing.worktreeId,
            path = if resolvedPath.nonEmpty then resolvedPath else existing.path,
            sourceBranch = if resolvedBranch.nonEmpty then resolvedBranch else existing.sourceBranch,
            targetLine = if targetLine.nonEmpty then targetLine else existing.targetLine,
            policyRevision = if policyRevision > 0 then policyRevision else existing.policyRevision,
            state = state
          )
          store.saveBinding(updated).map(_ => updated)
      case None =>
        val binding = TaskBinding(
          taskId = taskId,
          repoId = repoId,
          originDevice = originDevice,
          workspaceId = workspaceId,
          worktreePath = worktreePath,
          branch = branch,
          baseSha = baseSha,
          lifecycle = lifecycle,
          owner = owner,
          updatedAt = Instant.now().toString,
          bindingId = resolvedBindingId,
          delegate = delegate,
          worktreeId = resolvedWtId,
          path = resolvedPath,
          sourceBranch = resolvedBranch,
          targetLine = targetLine,
          policyRevision = policyRevision,
          state = state
        )
        store.saveBinding(binding).map(_ => binding)

  /**
   * (d) 策略定位批 2026-12-14：主检出根 = `git rev-parse --git-common-dir` 的上一级。
   * 派发座位可能是本仓的工作树（.nebflow/branch-policy.json 是 git-ignored，工作树里没有），
   * 策略一律从主检出处解析；非 git 目录 / 解析失败 ⇒ 派发工作区原地（旧行为等价）。
   */
  def resolveMainCheckoutRoot(workspace: Path): Path =
    val root = workspace.toAbsolutePath.normalize
    git(root, List("rev-parse", "--git-common-dir")).toOption.map(_.trim).filter(_.nonEmpty) match
      case Some(commonDir) =>
        val p = Path.of(commonDir)
        val abs = if p.isAbsolute then p.normalize else root.resolve(p).normalize
        Option(abs.getParent).map(_.toAbsolutePath.normalize).getOrElse(root)
      case None => root

  /**
   * 座位策略装载（mode 批 2026-12-14）。Some(policy) = 显式 mode=B（走绑定路径）；
   * None = 缺省/显式 A（裁定 b：不建树、不写绑定、不报错——A 不校验行字段）。
   *  - 文件缺失 ⇒ Right(None)（缺省 A；裁定 d：主检出也没有 → 按 A）。
   *  - JSON 损坏 ⇒ Left（响亮失败：坏文件不构成「显式设置」，但也不得静默降级 A）。
   *  - mode=B 而缺显式 developmentLine / integrationLine ⇒ Left 并点名缺的字段（裁定 c）。
   */
  private def loadSeatPolicy(policyFile: Path): Either[String, Option[DeliveryMergeCoordinator.BranchPolicy]] =
    if !Files.isRegularFile(policyFile) then Right(None) // 无策略文件 = 缺省 A（裁定 b/d——绝不报错）
    else
      Try(Files.readString(policyFile, StandardCharsets.UTF_8)).toEither.left
        .map(e => s"invalid policy: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}")
        .flatMap { raw =>
        io.circe.parser.parse(raw) match
          case Left(err) => Left(s"invalid policy: ${err.getMessage}")
          case Right(json) =>
            DeliveryMergeCoordinator.BranchPolicy.normalizeMode(
              json.hcursor.get[Option[String]]("mode").toOption.flatten
            ) match
              case "A" => Right(None)
              case _ =>
                val keys = json.asObject.map(_.keys.map(_.trim).toSet).getOrElse(Set.empty)
                val missing = List("developmentLine", "integrationLine").filterNot(keys.contains)
                if missing.nonEmpty then
                  Left(
                    s"BRANCH_POLICY_MODE_B_INCOMPLETE: mode=B requires explicit ${missing.mkString(" and ")} " +
                      s"in $policyFile — declare ${missing.mkString(" and ")} first, or drop mode (absent/unknown mode defaults to A, ruling 2026-12-14)"
                  )
                else
                  decode[DeliveryMergeCoordinator.BranchPolicy](raw).left
                    .map(err => s"invalid policy: ${err.getMessage}")
                    .map(Some(_))
      }

  /**
   * Binding Service (single writer): mode=B 时从 developmentLine tip 建托管工作树（从不 HEAD、
   * 从不派发工作区当前分支）并一次性落 TaskBinding + .stand/registry/<wt>.json。
   * 裁定 1a（2026-12-13）：base = 策略 developmentLine 的 tip；target = 策略 integrationLine；
   * 绑定不得把目标线本身当工作分支。
   * 作者裁定（2026-12-14 12:24，取代 1a 的「无策略拒绝派发」）：每个项目缺省 A——不建树、
   * 不写绑定、不报错，delegate 在派发工作区运行；只有显式 mode=B 才自动绑定 / 入队 / 落地 /
   * 回收。策略与绑定锚点恒为仓库主检出（裁定 d），绝不在派发树内嵌套。
   */
  def ensureWorkspace(
    repoWorkspace: Path,
    taskId: String,
    delegateId: String,
    originDevice: String = "local",
    owner: String = "stand"
  ): Either[String, DispatchSeat] =
    val mainRoot = resolveMainCheckoutRoot(repoWorkspace)
    val store = new ChangeQueueStore(mainRoot)
    val delegateAddr = if delegateId.startsWith("delegate:") then delegateId else s"delegate:$delegateId"
    val rawDelegateId = delegateId.stripPrefix("delegate:")

    val canonicalPolicy = mainRoot.resolve(".stand/branch-policy.json")
    val legacyPolicy = mainRoot.resolve(".nebflow/branch-policy.json")
    if !Files.isRegularFile(canonicalPolicy) && !Files.isRegularFile(legacyPolicy) then
      logger.warnSync(
        s"branch-policy.json missing: searched ${canonicalPolicy.toAbsolutePath.normalize} and ${legacyPolicy.toAbsolutePath.normalize} " +
          "— seat defaults to mode A (no worktree/binding)"
      )
    val policyFile =
      if Files.isRegularFile(canonicalPolicy) then canonicalPolicy
      else if Files.isRegularFile(legacyPolicy) then legacyPolicy
      else canonicalPolicy
    val policyRes = loadSeatPolicy(policyFile)
    val seat = DispatchSeat(
      mode = policyRes.fold(_ => "A", opt => if opt.isDefined then "B" else "A"),
      mainRoot = mainRoot,
      policyFile = if Files.isRegularFile(policyFile) then Some(policyFile) else None,
      ensured = None
    )

    policyRes.flatMap {
      case None => Right(seat) // A：座位 = 派发工作区——不建树、不写绑定、不报错（裁定 b）
      case Some(policy) =>
        val targetLine = policy.integrationLine
        val baseLine = policy.developmentLine
        val baseShaOpt =
          git(mainRoot, List("rev-parse", "--verify", s"refs/heads/$baseLine^{commit}")).toOption
            .orElse(git(mainRoot, List("rev-parse", "--verify", s"refs/remotes/origin/$baseLine^{commit}")).toOption)
            .orElse(git(mainRoot, List("rev-parse", "--verify", s"$baseLine^{commit}")).toOption)

        baseShaOpt match
          case None =>
            Left(s"BASE_LINE_NOT_FOUND: developmentLine '$baseLine' could not be resolved in $mainRoot")
          case Some(baseSha) =>
            // repoId 一律主检出规范路径（design.md:88/:385）；origin URL 不再分裂队列 key。
            val repoId = canonicalRepoId(mainRoot)

            store.getBinding(taskId).filter(b => b.state == "active" && b.path.nonEmpty && Files.isDirectory(Path.of(b.path))) match
              case Some(existing) =>
                if existing.sourceBranch.nonEmpty && existing.sourceBranch == targetLine then
                  Left(
                    s"TARGET_LINE_AS_WORKING_BRANCH: task=$taskId binding holds target line '$targetLine' as sourceBranch — detach the worktree and rebind before dispatch (ruling 2026-12-13 1a)"
                  )
                else
                  Right(
                    seat.copy(ensured =
                      Some(
                        EnsuredWorkspace(
                          worktreeId = existing.worktreeId,
                          worktreePath = existing.path,
                          sourceBranch = existing.sourceBranch,
                          baseSha = existing.baseSha.getOrElse(baseSha),
                          targetLine = if existing.targetLine.nonEmpty then existing.targetLine else targetLine,
                          policyRevision = existing.policyRevision,
                          repoId = existing.repoId,
                          binding = existing
                        )
                      )
                    )
                  )
              case None =>
                val safeTask = taskId.replaceAll("[^A-Za-z0-9._-]", "_")
                val suffix = rawDelegateId.takeRight(8).replaceAll("[^A-Za-z0-9._-]", "_")
                val worktreeId = s"task-$safeTask-$suffix"
                val worktreePath = mainRoot.resolve(".stand/worktrees").resolve(worktreeId).toAbsolutePath.normalize
                val sourceBranch = s"delegate/$rawDelegateId"
                // P0 批交回（#4803）：此守卫的结果原先被丢弃——命中碰撞时 Left 构造后即弃，
                // 建树照常继续。按消息既有设计意图（refusing to bind）改为真正中止。
                val collisionGuard: Either[String, Unit] =
                  if sourceBranch == targetLine || sourceBranch == baseLine then
                    Left(
                      s"TARGET_LINE_AS_WORKING_BRANCH: resolved working branch '$sourceBranch' collides with baseline/target line — refusing to bind"
                    )
                  else Right(Files.createDirectories(worktreePath.getParent))
                collisionGuard.flatMap { _ =>
                  val wtAddRes =
                    if Files.isDirectory(worktreePath) then Right("reused")
                    else git(mainRoot, List("worktree", "add", "-b", sourceBranch, worktreePath.toString, baseSha))

                  wtAddRes.flatMap { _ =>
                    val bindingId = s"bind-$safeTask-${UUID.randomUUID().toString.take(8)}"
                    bindTask(
                      store = store,
                      taskId = taskId,
                      repoId = repoId,
                      originDevice = originDevice,
                      workspaceId = worktreeId,
                      worktreePath = Some(worktreePath.toString),
                      branch = Some(sourceBranch),
                      baseSha = Some(baseSha),
                      lifecycle = "active",
                      owner = owner,
                      bindingId = bindingId,
                      delegate = delegateAddr,
                      worktreeId = worktreeId,
                      targetLine = targetLine,
                      policyRevision = policy.version,
                      state = "active"
                    ).map { binding =>
                      val regDir = mainRoot.resolve(".stand/registry")
                      Files.createDirectories(regDir)
                      val regFile = regDir.resolve(s"$worktreeId.json")
                      val regJson = Json.obj(
                        "wt" -> worktreeId.asJson,
                        "path" -> worktreePath.toString.asJson,
                        "branch" -> sourceBranch.asJson,
                        "base_ref" -> baseLine.asJson,
                        "base_sha" -> baseSha.asJson,
                        "task_id" -> taskId.asJson,
                        "binding_id" -> binding.bindingId.asJson,
                        "delegate" -> delegateAddr.asJson,
                        "target_line" -> targetLine.asJson,
                        "development_line" -> baseLine.asJson,
                        "policy_revision" -> policy.version.asJson,
                        "state" -> "active".asJson,
                        "created_at" -> Instant.now().toString.asJson
                      )
                      Try(Files.writeString(regFile, regJson.spaces2, StandardCharsets.UTF_8))
                      EnsuredWorkspace(
                        worktreeId = worktreeId,
                        worktreePath = worktreePath.toString,
                        sourceBranch = sourceBranch,
                        baseSha = baseSha,
                        targetLine = targetLine,
                        policyRevision = policy.version,
                        repoId = repoId,
                        binding = binding
                      )
                    }.map(ew => seat.copy(ensured = Some(ew)))
                }
                }
    }

  def releaseBinding(workspace: Path, taskId: String): Either[String, TaskBinding] =
    val root = workspace.toAbsolutePath.normalize
    val store = new ChangeQueueStore(root)
    store.getBinding(taskId) match
      case None => Left(s"TASK_BINDING_NOT_FOUND: $taskId")
      case Some(existing) =>
        val released = existing.copy(
          lifecycle = "completed",
          state = "released",
          updatedAt = Instant.now().toString
        )
        store.saveBinding(released).map { _ =>
          if existing.worktreeId.nonEmpty then
            val regFile = root.resolve(".stand/registry").resolve(s"${existing.worktreeId}.json")
            if Files.isRegularFile(regFile) then
              Try {
                val raw = Files.readString(regFile, StandardCharsets.UTF_8)
                decode[Json](raw).toOption.flatMap(_.asObject).foreach { obj =>
                  val updated = obj.add("state", "released".asJson).add("released_at", Instant.now().toString.asJson)
                  Files.writeString(regFile, Json.fromJsonObject(updated).spaces2, StandardCharsets.UTF_8)
                }
              }
          released
        }

  // ── 绑定账订正批（#4789，2026-12-14）：引擎侧唯一合法订正写入口。 ──
  // 作者裁定（2026-12-14 02:05）：订正工具必须同时覆盖权威账或只写权威账；
  // 不得再出现只改一边的订正。本入口对 bindings（权威）与 registry（投影）
  // 双写同形（与 releaseBinding 一致），并内建审计 JSONL 与零写入的 dry-run。
  // 终态闸：字段订正与 released 翻转要求任务账终态（open 任务可能仍被在飞
  // delegate 持有）；任务账终态翻转（complete/close）是唯一允许 open→终态的
  // 操作，且要求绑定树目录已不存在（僵尸收口）。

  final case class BindingCorrectInput(
    taskId: String,
    setTargetLine: Option[String] = None,
    setBaseSha: Option[String] = None,
    setSourceBranch: Option[String] = None,
    release: Boolean = false,
    completeTask: Boolean = false,
    closeTask: Boolean = false,
    reason: String,
    actor: String = "author",
    dryRun: Boolean = true
  )

  final case class BindingCorrectReport(
    taskId: String,
    dryRun: Boolean,
    bindingBefore: TaskBinding,
    bindingAfter: TaskBinding,
    registryPresent: Boolean,
    registryStateBefore: String,
    registryStateAfter: String,
    taskStatusBefore: String,
    taskStatusAfter: String
  )

  private def readRegistryObject(root: Path, worktreeId: String): Option[io.circe.JsonObject] =
    if worktreeId.isEmpty then None
    else
      val regFile = root.resolve(".stand/registry").resolve(s"$worktreeId.json")
      if !Files.isRegularFile(regFile) then None
      else
        Try(Files.readString(regFile, StandardCharsets.UTF_8)).toOption
          .flatMap(raw => decode[Json](raw).toOption)
          .flatMap(_.asObject)

  private def writeRegistryObject(root: Path, worktreeId: String, obj: io.circe.JsonObject): Unit =
    val regFile = root.resolve(".stand/registry").resolve(s"$worktreeId.json")
    Try(Files.writeString(regFile, Json.fromJsonObject(obj).spaces2, StandardCharsets.UTF_8))

  private def appendCorrectionAudit(root: Path, entry: Json): Unit =
    Try {
      val file = root.resolve(".stand/change-queue/bindings-corrections.jsonl")
      Files.createDirectories(file.getParent)
      Files.writeString(
        file,
        entry.noSpaces + "\n",
        StandardCharsets.UTF_8,
        StandardOpenOption.CREATE,
        StandardOpenOption.APPEND
      )
    }

  private def taskStatusOf(taskId: String): Option[String] =
    Try(TaskLedgerStore.open().findSync(taskId).map(_.status)).toOption.flatten

  def bindingCorrect(workspace: Path, input: BindingCorrectInput): Either[String, BindingCorrectReport] =
    val root = workspace.toAbsolutePath.normalize
    val store = new ChangeQueueStore(root)
    val taskId = input.taskId.trim
    if taskId.isEmpty then Left("TASK_PARAM: --task required")
    else if input.reason.trim.isEmpty then Left("TASK_PARAM: --reason required (audit trail)")
    else if input.completeTask && input.closeTask then Left("TASK_PARAM: complete-task and close-task are mutually exclusive")
    else store.getBinding(taskId) match
      case None => Left(s"TASK_BINDING_NOT_FOUND: $taskId — unknown ids are never corrected blind")
      case Some(before) =>
        val treePathOpt = Option(before.path).filter(_.nonEmpty).map(Path.of(_))
        val treeExists = treePathOpt.exists(p => Files.isDirectory(p))
        val fieldOrRelease = input.setTargetLine.isDefined || input.setBaseSha.isDefined || input.setSourceBranch.isDefined || input.release
        val ledgerFlip = input.completeTask || input.closeTask
        val taskStatus = taskStatusOf(taskId)
        val guardRes: Either[String, Unit] =
          if !fieldOrRelease && !ledgerFlip then
            Left("TASK_PARAM: nothing to do — pass at least one of set-*/release/complete-task/close-task")
          else if fieldOrRelease then
            taskStatus match
              case None =>
                Left(s"TASK_LEDGER_MISSING: $taskId — no task-ledger entry; refusing blind correction")
              case Some(st) if !TaskLedgerStore.Status.isTerminal(st) =>
                Left(s"TASK_NOT_TERMINAL: $taskId status=$st — field corrections and release require a terminal task")
              case _ => Right(())
          else if input.completeTask && taskStatus.contains(TaskLedgerStore.Status.Completed) then
            Left(s"TASK_ALREADY_COMPLETED: $taskId — already completed; nothing to flip")
          else if treeExists then
            Left(s"LEDGER_FLIP_TREE_STILL_EXISTS: $taskId ${before.path} — a task with a live tree is not a zombie; reclaim first")
          else Right(())
        guardRes.flatMap { _ =>
          if fieldOrRelease && input.release && treeExists then
            Left(s"RELEASE_TREE_STILL_EXISTS: $taskId ${before.path} — reclaim the tree first (A-class criterion: active registration with a missing tree)")
          else
            val regBefore = readRegistryObject(root, before.worktreeId)
            val regStateBefore = regBefore.flatMap(_("state")).flatMap(_.asString).getOrElse("")
            val withTarget = input.setTargetLine.map(v => before.copy(targetLine = v.trim)).getOrElse(before)
            val withBase = input.setBaseSha.map(v => withTarget.copy(baseSha = Some(v.trim))).getOrElse(withTarget)
            val withBranch = input.setSourceBranch.map(v => withBase.copy(branch = Some(v.trim), sourceBranch = v.trim)).getOrElse(withBase)
            val corrected =
              if input.release then withBranch.copy(lifecycle = "completed", state = "released", updatedAt = Instant.now().toString)
              else withBranch.copy(updatedAt = Instant.now().toString)
            val taskStatusBefore = taskStatus.getOrElse("")
            val taskStatusAfter =
              if input.completeTask then "completed"
              else if input.closeTask then "closed"
              else taskStatusBefore
            val regStateAfter = if input.release then "released" else regStateBefore
            if input.dryRun then
              Right(BindingCorrectReport(taskId, dryRun = true, before, corrected, regBefore.isDefined, regStateBefore, regStateAfter, taskStatusBefore, taskStatusAfter))
            else
              val now = Instant.now().toString
              val auditEntry = Json.obj(
                "kind" -> "binding-correct".asJson,
                "at" -> now.asJson,
                "actor" -> input.actor.asJson,
                "reason" -> input.reason.asJson,
                "taskId" -> taskId.asJson,
                "worktreeId" -> before.worktreeId.asJson,
                "bindingBefore" -> before.asJson,
                "bindingAfter" -> corrected.asJson,
                "registryStateBefore" -> regStateBefore.asJson,
                "registryStateAfter" -> regStateAfter.asJson,
                "taskStatusBefore" -> taskStatusBefore.asJson,
                "taskStatusAfter" -> taskStatusAfter.asJson
              )
              val writeRes = for
                _ <- store.saveBinding(corrected)
                _ <- Right {
                  regBefore.foreach { obj =>
                    var updated = obj
                    input.setTargetLine.foreach(v => updated = updated.add("target_line", v.trim.asJson))
                    input.setBaseSha.foreach(v => updated = updated.add("base_sha", v.trim.asJson))
                    input.setSourceBranch.foreach(v => updated = updated.add("branch", v.trim.asJson))
                    if input.release then updated = updated.add("state", "released".asJson).add("released_at", now.asJson)
                    writeRegistryObject(root, before.worktreeId, updated)
                  }
                }
                ledgerNote <- if input.completeTask then TaskLedgerStore.open().completeSync(taskId, actor = input.actor).left.map(_.message)
                              else if input.closeTask then TaskLedgerStore.open().closeSync(taskId, actor = input.actor).left.map(_.message)
                              else Right("")
                _ <- Right {
                  appendCorrectionAudit(root, Json.fromJsonObject(auditEntry.asObject.getOrElse(io.circe.JsonObject.empty).add("ledgerNote", ledgerNote.asJson)))
                }
              yield ()
              writeRes.map { _ =>
                BindingCorrectReport(taskId, dryRun = false, before, corrected, regBefore.isDefined, regStateBefore, regStateAfter, taskStatusBefore, taskStatusAfter)
              }
        }

  final case class RebranchReport(
    taskId: String,
    worktreeId: String,
    fromBranch: String,
    toBranch: String,
    dryRun: Boolean,
    treeRebranched: Boolean
  )

  /**
   * 受支持的树内改分支（#4789 分叉生成器收口，2026-12-14）：改名必须走这里——
   * 一次操作同时双写两账的 branch 字段并留审计；绕过本命令的改名会被
   * stand-wt.py audit 的 binding-drift 节报为违规。工作分支不得是目标线/
   * 固定分支（裁定 1a 与裁定 2），树必须干净，新分支名不得已存在。
   */
  def rebranchWorkspace(workspace: Path, taskId: String, newBranch: String, reason: String, actor: String = "author", dryRun: Boolean = true): Either[String, RebranchReport] =
    val root = workspace.toAbsolutePath.normalize
    val store = new ChangeQueueStore(root)
    val branch = newBranch.trim
    if branch.isEmpty then Left("TASK_PARAM: --branch required")
    else if reason.trim.isEmpty then Left("TASK_PARAM: --reason required (audit trail)")
    else store.getBinding(taskId.trim) match
      case None => Left(s"TASK_BINDING_NOT_FOUND: ${taskId.trim}")
      case Some(binding) =>
        Option(binding.path).filter(_.nonEmpty).map(Path.of(_)) match
          case None => Left(s"NO_BOUND_WORKTREE: ${taskId.trim} has no worktree path")
          case Some(tree) if !Files.isDirectory(tree) => Left(s"WORKTREE_MISSING: ${binding.path}")
          case Some(tree) =>
            DeliveryMergeCoordinator.resolvePolicy(root, None).flatMap { policy =>
              val reserved = Set("main", "feat/base", "develop", policy.integrationLine, policy.developmentLine)
              if !branch.startsWith("feat/") && !branch.startsWith("bug/") then
                Left(s"REBRANCH_ILLEGAL_NAME: $branch — working branches must be feat/* or bug/*")
              else if reserved.contains(branch) || branch.startsWith("release/") then
                Left(s"REBRANCH_TARGET_LINE: $branch is a fixed/integration line — a working branch must never be the target line (ruling 2026-12-13 1a / ruling 2)")
              else
                val currentOpt = git(tree, List("rev-parse", "--abbrev-ref", "HEAD")).toOption.map(_.trim)
                val dirty = git(tree, List("status", "--porcelain")).toOption.exists(_.nonEmpty)
                val exists = git(root, List("show-ref", "--verify", "--quiet", s"refs/heads/$branch")).isRight
                if currentOpt.isEmpty then Left(s"REBRANCH_TREE_UNREADABLE: ${tree}")
                else if dirty then Left(s"REBRANCH_DIRTY: tree ${tree} has uncommitted changes; commit or stash them first (stash by the session owner, not this tool)")
                else if exists then Left(s"REBRANCH_BRANCH_EXISTS: refs/heads/$branch already exists")
                else
                  val from = currentOpt.getOrElse("")
                  if from == branch then
                    Right(RebranchReport(taskId.trim, binding.worktreeId, from, branch, dryRun, treeRebranched = false))
                  else if dryRun then
                    Right(RebranchReport(taskId.trim, binding.worktreeId, from, branch, dryRun, treeRebranched = false))
                  else
                    git(tree, List("checkout", "-b", branch)).flatMap { _ =>
                      val corrected = binding.copy(branch = Some(branch), sourceBranch = branch, updatedAt = Instant.now().toString)
                      store.saveBinding(corrected).map { _ =>
                        val regBefore = readRegistryObject(root, binding.worktreeId)
                        regBefore.foreach { obj =>
                          writeRegistryObject(root, binding.worktreeId, obj.add("branch", branch.asJson).add("rebranched_at", Instant.now().toString.asJson))
                        }
                        appendCorrectionAudit(
                          root,
                          Json.obj(
                            "kind" -> "rebranch".asJson,
                            "at" -> Instant.now().toString.asJson,
                            "actor" -> actor.asJson,
                            "reason" -> reason.asJson,
                            "taskId" -> taskId.trim.asJson,
                            "worktreeId" -> binding.worktreeId.asJson,
                            "fromBranch" -> from.asJson,
                            "toBranch" -> branch.asJson,
                            "registryUpdated" -> regBefore.isDefined.asJson
                          )
                        )
                        RebranchReport(taskId.trim, binding.worktreeId, from, branch, dryRun = false, treeRebranched = true)
                      }
                    }
            }

  /**
   * SI-03 & GIT-HANDOFF-01: Persist ChangeRequest durably before returning ACK.
   * Never touches any authoritative Git ref.
   */
  def submitChange(workspace: Path, input: SubmitInput): Either[String, SubmitAck] =
    val store = new ChangeQueueStore(workspace)
    val normalizedRepoId = canonicalizeRepoId(workspace, input.repoId)
    val in = if normalizedRepoId == input.repoId then input else input.copy(repoId = normalizedRepoId)
    val fullTarget = normalizeFullRef(in.targetRef)
    val qKey = queueKeyFor(in.repoId, fullTarget)
    val now = Instant.now().toString
    val digest = contentDigest(in)

    val existingByKey = store.listChanges().find(_.revisions.exists(_.idempotencyKey == in.idempotencyKey))
    existingByKey match
      case Some(existing) =>
        val matchedRev = existing.revisions.find(_.idempotencyKey == in.idempotencyKey).get
        val existingInput = SubmitInput(
          canonicalizeRepoId(workspace, existing.repoId),
          existing.project,
          existing.taskId,
          existing.worktreeId,
          matchedRev.originDevice,
          "",
          existing.targetRef,
          matchedRev.sourceBranch,
          matchedRev.sourceSha,
          matchedRev.specId,
          matchedRev.constraints,
          matchedRev.idempotencyKey,
          matchedRev.note,
          matchedRev.specRefs,
          matchedRev.submittedBy
        )
        if contentDigest(existingInput) == digest then
          Right(SubmitAck(existing, idempotentReplay = true, enqueued = true))
        else
          Left(s"IDEMPOTENCY_CONFLICT: key=${in.idempotencyKey} already used with different payload")
      case None =>
        val changeId = s"chg-${UUID.randomUUID().toString.take(8)}"
        val resolvedSubmittedBy =
          if in.submittedBy.nonEmpty then in.submittedBy
          else store.getBinding(in.taskId).map(_.delegate).filter(_.nonEmpty).getOrElse("")
        val rev = ChangeRevision(
          revision = 1,
          idempotencyKey = in.idempotencyKey,
          specId = in.specId,
          constraints = in.constraints,
          sourceBranch = in.sourceBranch,
          sourceSha = in.sourceSha,
          originDevice = in.originDevice,
          submittedAt = now,
          note = in.note,
          specRefs = in.specRefs,
          submittedBy = resolvedSubmittedBy
        )
        val change = ChangeRequest(
          changeId = changeId,
          repoId = in.repoId,
          targetRef = fullTarget,
          taskId = in.taskId,
          worktreeId = in.worktreeId,
          project = in.project,
          currentRevision = 1,
          revisions = List(rev),
          status = ChangeStatus.Queued,
          reasonCode = "QUEUED",
          detail = s"Enqueued for $fullTarget (shadow/queue-first, ref untouched)",
          updatedAt = now
        )
        val queue = store.getQueue(qKey).getOrElse(
          TargetQueue(
            queueKey = qKey,
            repoId = in.repoId,
            targetRef = fullTarget,
            activeRound = None,
            activeChangeId = None,
            activeRevision = None,
            leaseExpiresAtMs = None,
            pendingChangeIds = Nil
          )
        )
        val updatedQueue = queue.copy(pendingChangeIds = queue.pendingChangeIds :+ changeId)
        for
          _ <- store.saveChange(change)
          _ <- store.saveQueue(updatedQueue)
        yield SubmitAck(change, idempotentReplay = false, enqueued = true)

  def reviseChange(
    workspace: Path,
    changeId: String,
    sourceBranch: String,
    sourceSha: String,
    specId: String,
    constraints: List[ConstraintAssertion],
    idempotencyKey: String,
    originDevice: String,
    note: Option[String] = None,
    specRefs: List[SpecRef] = Nil,
    submittedBy: String = ""
  ): Either[String, ChangeRequest] =
    val store = new ChangeQueueStore(workspace)
    store.getChange(changeId) match
      case None => Left(s"CHANGE_NOT_FOUND: $changeId")
      case Some(existing) =>
        if existing.status == ChangeStatus.Landed || existing.status == ChangeStatus.Cancelled || existing.status == ChangeStatus.Superseded then
          Left(s"INVALID_STATE: cannot revise ${existing.status.value} change $changeId")
        else
          val nextRev = existing.currentRevision + 1
          val resolvedSubmittedBy =
            if submittedBy.nonEmpty then submittedBy
            else store.getBinding(existing.taskId).map(_.delegate).filter(_.nonEmpty).getOrElse("")
          val rev = ChangeRevision(
            revision = nextRev,
            idempotencyKey = idempotencyKey,
            specId = specId,
            constraints = constraints,
            sourceBranch = sourceBranch,
            sourceSha = sourceSha,
            originDevice = originDevice,
            submittedAt = Instant.now().toString,
            note = note,
            specRefs = specRefs,
            submittedBy = resolvedSubmittedBy
          )
          val updated = existing.copy(
            currentRevision = nextRev,
            revisions = existing.revisions :+ rev,
            status = ChangeStatus.Queued,
            reasonCode = "REVISED_QUEUED",
            detail = s"Revised to r$nextRev ($sourceSha); prior approval cleared",
            approvedCandidateSha = None,
            approvedPolicyVersion = None,
            approvedBy = None,
            updatedAt = Instant.now().toString
          )
          store.saveChange(updated).map(_ => updated)

  def cancelChange(workspace: Path, changeId: String): Either[String, ChangeRequest] =
    val store = new ChangeQueueStore(workspace)
    store.getChange(changeId) match
      case None => Left(s"CHANGE_NOT_FOUND: $changeId")
      case Some(existing) =>
        if existing.status == ChangeStatus.Landing then
          Left("CONFIRMING_RESULT: landing in progress; cannot falsely cancel")
        else if existing.status == ChangeStatus.Landed then
          Left("ALREADY_LANDED: cannot cancel landed change")
        else if existing.status == ChangeStatus.Superseded then
          Left("ALREADY_SUPERSEDED: cannot cancel superseded change")
        else
          val updated = existing.copy(
            status = ChangeStatus.Cancelled,
            reasonCode = "CANCELLED_BY_REQUEST",
            detail = "Cancelled before landing",
            updatedAt = Instant.now().toString
          )
          val qKey = queueKeyFor(canonicalizeRepoId(workspace, existing.repoId), existing.targetRef)
          store.getQueue(qKey).foreach { q =>
            val nextQ = q.copy(
              pendingChangeIds = q.pendingChangeIds.filterNot(_ == changeId),
              activeChangeId = if q.activeChangeId.contains(changeId) then None else q.activeChangeId,
              activeRevision = if q.activeChangeId.contains(changeId) then None else q.activeRevision
            )
            store.saveQueue(nextQ)
          }
          store.saveChange(updated).map(_ => updated)

  def statusOf(workspace: Path, changeId: String): Option[ChangeStatusResponse] =
    val store = new ChangeQueueStore(workspace)
    store.getChange(changeId).map { ch =>
      val rev = ch.revisions.lastOption
      val actions = ch.status match
        case ChangeStatus.Queued | ChangeStatus.Validating | ChangeStatus.Ready => List("cancel", "revise")
        case ChangeStatus.NeedsRevision | ChangeStatus.Blocked => List("revise", "retry", "cancel")
        case ChangeStatus.AwaitingApproval => List("approve", "cancel", "revise")
        case ChangeStatus.Landed => List("cleanup_plan")
        case _ => Nil
      val latestAttempt = store.listAttempts(changeId).sortBy(_.recordedAt).lastOption
      val receipt = store.listReceipts().filter(_.changeId == changeId).lastOption
      val binding = store.getBinding(ch.taskId)
      val cleanupJob = store.listCleanupJobs().filter(_.changeId == changeId).lastOption
      val specId = rev.map(_.specId).getOrElse("")
      val title = rev.flatMap(_.note).map(_.trim).filter(_.nonEmpty).getOrElse(
        if specId.nonEmpty then s"$specId · ${ch.changeId}" else ch.changeId
      )
      val disabledReasons = Map(
        "bypass_gate" -> "策略禁止：不授予绕过测试的权限"
      )
      ChangeStatusResponse(
        changeId = ch.changeId,
        revision = ch.currentRevision,
        status = ch.status.value,
        reasonCode = ch.reasonCode,
        detail = ch.detail,
        targetRef = ch.targetRef,
        sourceBranch = rev.map(_.sourceBranch).getOrElse(""),
        sourceSha = rev.map(_.sourceSha).getOrElse(""),
        allowedActions = actions,
        retryable = ch.status == ChangeStatus.NeedsRevision || ch.status == ChangeStatus.Blocked,
        enqueued = ch.status != ChangeStatus.Cancelled && ch.status != ChangeStatus.Superseded,
        worktreeId = ch.worktreeId,
        taskId = ch.taskId,
        specId = specId,
        title = title,
        baseSha = latestAttempt.map(_.targetBaseSha).orElse(receipt.map(_.targetBaseSha)).orElse(binding.flatMap(_.baseSha)),
        candidateSha = latestAttempt.flatMap(_.candidateSha).orElse(receipt.map(_.candidateSha)).orElse(ch.approvedCandidateSha),
        newFailures = latestAttempt.map(_.newFailures).getOrElse(Nil),
        existingFailures = latestAttempt.map(_.existingFailures).getOrElse(Nil),
        conflictFiles = latestAttempt.map(_.conflictFiles).getOrElse(Nil),
        roundNumber = latestAttempt.map(_.roundNumber).orElse(receipt.map(_.roundNumber)),
        policyVersion = latestAttempt.map(_.policyVersion).orElse(receipt.map(_.policyVersion)).orElse(ch.approvedPolicyVersion),
        gateMode = latestAttempt.map(_.gateMode).orElse(receipt.map(_.gateMode)),
        receiptId = receipt.map(_.receiptId),
        auditId = receipt.map(_.receiptId).getOrElse(s"AUD-${ch.changeId}-r${ch.currentRevision}"),
        constraints = rev.map(_.constraints).getOrElse(Nil),
        worktreePath = binding.flatMap(_.worktreePath),
        cleanupStatus = cleanupJob.map(_.status.value),
        disabledActions = disabledReasons,
        closeout = ch.closeout
      )
    }

  /**
   * SI-04 & F03: Acquire serialized round lease for the queue head.
   */
  def acquireRound(
    workspace: Path,
    repoId: String,
    targetRef: String,
    leaseDurationMs: Long,
    nowMs: Long = System.currentTimeMillis()
  ): Either[String, TargetQueue] =
    val store = new ChangeQueueStore(workspace)
    val effectiveRepoId = canonicalizeRepoId(workspace, repoId)
    val qKey = queueKeyFor(effectiveRepoId, targetRef)
    val queue = store.getQueue(qKey).getOrElse(
      TargetQueue(qKey, effectiveRepoId, normalizeFullRef(targetRef), None, None, None, None, Nil)
    )
    if queue.pausedReason.isDefined then
      Left(s"QUEUE_PAUSED: ${queue.pausedReason.get}")
    else
      val leaseActive = queue.activeChangeId.isDefined && queue.leaseExpiresAtMs.exists(_ > nowMs)
      if leaseActive then
        Left(s"ROUND_ACTIVE: round=${queue.activeRound.getOrElse(0L)} change=${queue.activeChangeId.get}")
      else
        val leaseExpired = queue.activeChangeId.isDefined && queue.leaseExpiresAtMs.exists(_ <= nowMs)
        val timedOutChange = if leaseExpired then queue.activeChangeId else None
        val rotatedPending = timedOutChange match
          case Some(cid) if !queue.pendingChangeIds.contains(cid) => queue.pendingChangeIds :+ cid
          case Some(cid) => queue.pendingChangeIds.filterNot(_ == cid) :+ cid
          case None => queue.pendingChangeIds
        rotatedPending.headOption match
          case None =>
            if leaseExpired then
              // 租约 TTL 真正被消费：过期且无等待条目时释放过期槽位，不能留着陈旧 activeChangeId。
              store.saveQueue(queue.copy(activeChangeId = None, activeRevision = None, leaseExpiresAtMs = None))
              ()
            Left("QUEUE_EMPTY")
          case Some(headId) =>
            store.getChange(headId) match
              case None => Left(s"CHANGE_NOT_FOUND: $headId")
              case Some(headChange) =>
                val nextRound = queue.activeRound.getOrElse(0L) + 1L
                val updatedQueue = queue.copy(
                  activeRound = Some(nextRound),
                  activeChangeId = Some(headId),
                  activeRevision = Some(headChange.currentRevision),
                  leaseExpiresAtMs = Some(nowMs + leaseDurationMs),
                  pendingChangeIds = rotatedPending
                )
                store.saveQueue(updatedQueue).map(_ => updatedQueue)

  /**
   * F06: Spec-weakening guard + strict / no-new-red comparison in same environment.
   */
  def evaluateConstraints(
    gateMode: String,
    requiredConstraints: List[ConstraintAssertion],
    baselineEvidences: List[GateEvidence],
    candidateEvidences: List[GateEvidence],
    baselineCache: Option[BaselineCacheEntry] = None,
    expectedBaseSha: Option[String] = None,
    expectedGateVersion: Option[String] = None,
    expectedEnv: Option[String] = None,
    nowMs: Long = System.currentTimeMillis()
  ): ConstraintEvalOutcome =
    val activeRequired = requiredConstraints.filter(c => c.required && c.retiredBySpec.isEmpty)
    if activeRequired.isEmpty then
      return ConstraintEvalOutcome(
        passed = false,
        reasonCode = "EVIDENCE_INCOMPLETE",
        detail = "No active required constraints declared; cannot grant blind green"
      )

    val cacheValid = baselineCache.exists { c =>
      expectedBaseSha.forall(_ == c.targetBaseSha) &&
      expectedGateVersion.forall(_ == c.gateVersion) &&
      expectedEnv.forall(_ == c.toolchainEnv) &&
      c.expiresAtEpochMs > nowMs
    }
    val effectiveBaseline =
      if baselineEvidences.nonEmpty then baselineEvidences
      else if cacheValid then baselineCache.map(_.evidences).getOrElse(Nil)
      else Nil

    if gateMode == "no-new-red" && effectiveBaseline.isEmpty && baselineCache.isDefined && !cacheValid then
      return ConstraintEvalOutcome(
        passed = false,
        reasonCode = "EVIDENCE_INCOMPLETE",
        detail = "Baseline cache provenance invalid or expired for no-new-red evaluation"
      )

    if gateMode == "strict" then
      val specReqs = requiredConstraints.map { c =>
        SpecRegressionGate.ConstraintAssertion(
          id = c.assertionId,
          openSpecSource = c.specId,
          testSelector = c.testSelector,
          required = c.required,
          verificationMode = "automated",
          retiredBySpec = c.retiredBySpec
        )
      }
      val specBase = effectiveBaseline.map { e =>
        SpecRegressionGate.GateEvidence(e.assertionId, e.status, e.failureSignature)
      }
      val specCand = candidateEvidences.map { e =>
        SpecRegressionGate.GateEvidence(e.assertionId, e.status, e.failureSignature)
      }
      val strictOutcome = SpecRegressionGate.evaluateStrict(specReqs, specBase, specCand)
      return ConstraintEvalOutcome(
        passed = strictOutcome.passed,
        reasonCode = strictOutcome.reasonCode,
        detail = strictOutcome.detail,
        newFailures = strictOutcome.candidateFailures,
        existingFailures = strictOutcome.baselineRedFailures,
        unknownFailures = strictOutcome.unknownFailures,
        unexecutedConstraints = strictOutcome.unexecutedConstraints ++ strictOutcome.weakenedAssertions
      )

    val candById = candidateEvidences.map(e => e.assertionId -> e).toMap
    val baseById = effectiveBaseline.map(e => e.assertionId -> e).toMap

    val missingOrWeakened = activeRequired.filter { req =>
      candById.get(req.assertionId) match
        case None => true
        case Some(ev) => ev.status == "skipped" || ev.status == "missing"
    }
    if missingOrWeakened.nonEmpty then
      return ConstraintEvalOutcome(
        passed = false,
        reasonCode = "SPEC_WEAKENED",
        detail = s"Required constraint(s) missing or skipped: ${missingOrWeakened.map(_.assertionId).mkString(", ")}",
        unexecutedConstraints = missingOrWeakened.map(_.assertionId)
      )

    val unknownOrIncomplete = activeRequired.filter { req =>
      candById.get(req.assertionId).exists(ev => ev.status == "timeout" || ev.status == "parse_error")
    }
    if unknownOrIncomplete.nonEmpty then
      return ConstraintEvalOutcome(
        passed = false,
        reasonCode = "EVIDENCE_INCOMPLETE",
        detail = s"Constraint execution timed out or failed to parse: ${unknownOrIncomplete.map(_.assertionId).mkString(", ")}",
        unknownFailures = unknownOrIncomplete.map(_.assertionId)
      )

    val candFailed = activeRequired.flatMap { req =>
      candById.get(req.assertionId).filter(_.status == "failed").map(ev => req.assertionId -> ev)
    }

    if candFailed.isEmpty then
      val fixed = activeRequired.collect {
        case req if baseById.get(req.assertionId).exists(_.status == "failed") => req.assertionId
      }
      ConstraintEvalOutcome(
        passed = true,
        reasonCode = "CONSTRAINTS_PASSED",
        detail = "All required constraints passed",
        fixedFailures = fixed
      )
    else if gateMode == "strict" then
      ConstraintEvalOutcome(
        passed = false,
        reasonCode = "NEW_FAILURE",
        detail = s"Strict mode failed: ${candFailed.map(_._1).mkString(", ")}",
        newFailures = candFailed.map(_._1)
      )
    else
      // no-new-red: waive only exact same assertionId + exact same failureSignature in baseline
      val (existing, newlyRed) = candFailed.partition { case (id, candEv) =>
        baseById.get(id).exists { baseEv =>
          baseEv.status == "failed" &&
          candEv.failureSignature.isDefined &&
          baseEv.failureSignature == candEv.failureSignature
        }
      }
      if newlyRed.isEmpty then
        ConstraintEvalOutcome(
          passed = true,
          reasonCode = "NO_NEW_RED_PASSED",
          detail = s"Waived pre-existing baseline failures: ${existing.map(_._1).mkString(", ")}",
          existingFailures = existing.map(_._1)
        )
      else
        ConstraintEvalOutcome(
          passed = false,
          reasonCode = "NEW_FAILURE",
          detail = s"New or changed failures in no-new-red: ${newlyRed.map(_._1).mkString(", ")}",
          newFailures = newlyRed.map(_._1),
          existingFailures = existing.map(_._1)
        )

  /**
   * F09: Inspect git worktree list --porcelain and check whether targetRef is checked out
   * or any occupying worktree is dirty / mid-operation.
   */
  def checkTargetOccupancy(workspace: Path, targetRef: String): Either[(String, String), Unit] =
    val fullTarget = normalizeFullRef(targetRef)
    git(workspace, List("worktree", "list", "--porcelain")) match
      case Left(err) => Left(("GIT_ERROR", err))
      case Right(out) =>
        val blocks = out.split("\\r?\\n\\r?\\n").toList
        val occupied = blocks.flatMap { block =>
          val lines = block.linesIterator.toList
          val wtPath = lines.find(_.startsWith("worktree ")).map(_.stripPrefix("worktree ").trim)
          val branchRef = lines.find(_.startsWith("branch ")).map(_.stripPrefix("branch ").trim)
          for
            p <- wtPath
            b <- branchRef if b == fullTarget
          yield p
        }
        occupied.headOption match
          case Some(wtPath) =>
            Left(("TARGET_CHECKED_OUT", s"Target $fullTarget is checked out at $wtPath; live ref update blocked"))
          case None => Right(())

  def approveCandidate(
    workspace: Path,
    changeId: String,
    candidateSha: String,
    policyVersion: Int,
    approvedBy: String
  ): Either[String, ChangeRequest] =
    val store = new ChangeQueueStore(workspace)
    store.getChange(changeId) match
      case None => Left(s"CHANGE_NOT_FOUND: $changeId")
      case Some(ch) =>
        val updated = ch.copy(
          approvedCandidateSha = Some(candidateSha),
          approvedPolicyVersion = Some(policyVersion),
          approvedBy = Some(approvedBy),
          status = ChangeStatus.Ready,
          reasonCode = "APPROVED_CANDIDATE",
          detail = s"Approved candidate $candidateSha under policy v$policyVersion by $approvedBy",
          updatedAt = Instant.now().toString
        )
        store.saveChange(updated).map(_ => updated)

  /**
   * P2: Single-writer landing with round verification, target drift guard,
   * checked-out occupancy guard, durable LandIntent, and orthogonal CleanupJob.
   */
  def landCandidate(
    workspace: Path,
    changeId: String,
    expectedRound: Long,
    candidateSha: String,
    expectedBaseSha: String,
    policyVersion: Int,
    toolchainEnv: String,
    gateMode: String,
    acceptedBy: String,
    isProtectedTarget: Boolean,
    autoLandEnabled: Boolean = true,
    shadowOnly: Boolean = false,
    nowMs: Long = System.currentTimeMillis(),
    simulateCrashAfterUpdateRef: Boolean = false
  ): LandingOutcome =
    val store = new ChangeQueueStore(workspace)
    if !autoLandEnabled then
      return LandingOutcome("blocked", "AUTO_LAND_DISABLED", "Auto-landing kill-switch is active; pending intents preserved")

    store.getChange(changeId) match
      case None =>
        LandingOutcome("rejected", "CHANGE_NOT_FOUND", s"Change $changeId not found")
      case Some(ch) =>
        // 裁定 1a 防线：落地前检出目标线是否被某工作树当工作分支持有（task-4692 根因）
        val targetShort = normalizeFullRef(ch.targetRef).stripPrefix("refs/heads/")
        val boundWtPath = store.getBinding(ch.taskId).map(_.path).filter(_.nonEmpty)
        if boundWtPath.nonEmpty then
          DeliveryMergeCoordinator.targetLineOccupied(workspace.toAbsolutePath.normalize, targetShort) match
            case Nil => ()
            case holders =>
              return LandingOutcome(
                "rejected",
                "TARGET_LINE_OCCUPIED",
                s"target line '$targetShort' is checked out as working branch in worktree(s): ${holders.mkString(", ")} — detach before landing"
              )
        val qKey = queueKeyFor(ch.repoId, ch.targetRef)
        val queueOpt = store.getQueue(qKey)
        // F02/F03: Stale round / stale revision guard
        val roundValid = queueOpt.exists { q =>
          q.activeChangeId.contains(changeId) &&
          q.activeRound.contains(expectedRound) &&
          q.activeRevision.contains(ch.currentRevision) &&
          q.leaseExpiresAtMs.exists(_ > nowMs)
        }
        if !roundValid then
          return LandingOutcome("stale_rejected", "STALE_ROUND", s"Round $expectedRound or revision r${ch.currentRevision} is no longer active")

        val rev = ch.revisions.last
        // F04: Approval binding & post-approval drift check
        if isProtectedTarget then
          val approvalOk =
            ch.approvedCandidateSha.contains(candidateSha) &&
            ch.approvedPolicyVersion.contains(policyVersion)
          if !approvalOk then
            val invalidated = ch.copy(
              status = ChangeStatus.AwaitingApproval,
              reasonCode = "APPROVAL_STALE",
              detail = "Protected target requires approval bound to exact candidate SHA and policy version",
              updatedAt = Instant.now().toString
            )
            store.saveChange(invalidated)
            return LandingOutcome("awaiting_approval", "APPROVAL_STALE", invalidated.detail)

        // Verify source branch still points to S
        val currentSourceSha = git(workspace, List("rev-parse", "--verify", s"refs/heads/${rev.sourceBranch}^{commit}")).toOption
        if !currentSourceSha.contains(rev.sourceSha) then
          val drifted = ch.copy(
            status = ChangeStatus.NeedsRevision,
            reasonCode = "SOURCE_DRIFT",
            detail = s"Source branch ${rev.sourceBranch} moved from ${rev.sourceSha}",
            updatedAt = Instant.now().toString
          )
          store.saveChange(drifted)
          return LandingOutcome("needs_revision", "SOURCE_DRIFT", drifted.detail)

        // Verify target ref still at B
        val currentTargetSha = git(workspace, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}")).toOption
        if !currentTargetSha.contains(expectedBaseSha) then
          val drifted = ch.copy(
            status = ChangeStatus.NeedsRevision,
            reasonCode = "TARGET_DRIFT",
            detail = s"Target ${ch.targetRef} drifted from $expectedBaseSha to ${currentTargetSha.getOrElse("missing")}; candidate $candidateSha invalidated",
            approvedCandidateSha = None,
            approvedPolicyVersion = None,
            updatedAt = Instant.now().toString
          )
          store.saveChange(drifted)
          return LandingOutcome("needs_revision", "TARGET_DRIFT", drifted.detail)

        if shadowOnly then
          return LandingOutcome("shadow_ready", "SHADOW_VERIFIED", s"Shadow-only mode: candidate $candidateSha verified for $expectedBaseSha without mutating ref", Some(candidateSha))

        // Slice 1 Spec Weakening Guard (F06): block deleted/skipped/dropped constraints before landing
        SpecRegressionGate.detectGitSpecWeakeningRange(workspace, expectedBaseSha, candidateSha) match
          case Some(weak) =>
            val blocked = ch.copy(
              status = ChangeStatus.NeedsRevision,
              reasonCode = weak.reasonCode,
              detail = weak.detail,
              updatedAt = Instant.now().toString
            )
            store.saveChange(blocked)
            return LandingOutcome("needs_revision", weak.reasonCode, weak.detail)
          case None => ()

        // SpecRefs Gate: block undeclared spec-bound test touches and retirements without OpenSpec ref
        SpecRegressionGate.validateSpecRefs(workspace, expectedBaseSha, candidateSha, rev.specRefs) match
          case Some(specErr) =>
            val blocked = ch.copy(
              status = ChangeStatus.NeedsRevision,
              reasonCode = specErr.reasonCode,
              detail = specErr.detail,
              updatedAt = Instant.now().toString
            )
            store.saveChange(blocked)
            return LandingOutcome("needs_revision", specErr.reasonCode, specErr.detail)
          case None => ()

        // F09: Checked-out target occupancy guard
        checkTargetOccupancy(workspace, ch.targetRef) match
          case Left((code, msg)) =>
            val blocked = ch.copy(
              status = ChangeStatus.Blocked,
              reasonCode = code,
              detail = msg,
              updatedAt = Instant.now().toString
            )
            store.saveChange(blocked)
            return LandingOutcome("blocked", code, msg)
          case Right(_) => ()

        // F08: OS-level single-writer lock
        store.withTargetWriterLock(qKey) {
          // Re-check inside critical section (SI-05)
          val insideTargetSha = git(workspace, List("rev-parse", "--verify", s"${ch.targetRef}^{commit}")).toOption
          if !insideTargetSha.contains(expectedBaseSha) then
            Right(LandingOutcome("needs_revision", "TARGET_DRIFT", "Target drifted before critical section"))
          else
            val nowIso = Instant.now().toString
            val intentId = s"intent-${ch.changeId}-r${ch.currentRevision}-rnd$expectedRound"
            val intent = LandIntent(
              intentId = intentId,
              changeId = ch.changeId,
              revision = ch.currentRevision,
              roundNumber = expectedRound,
              repoId = ch.repoId,
              targetRef = ch.targetRef,
              expectedBaseSha = expectedBaseSha,
              candidateSha = candidateSha,
              sourceSha = rev.sourceSha,
              sourceBranch = rev.sourceBranch,
              policyVersion = policyVersion,
              approvedCandidateSha = ch.approvedCandidateSha,
              approvedPolicyVersion = ch.approvedPolicyVersion,
              status = LandIntentStatus.Pending,
              createdAt = nowIso,
              updatedAt = nowIso
            )
            store.saveLandIntent(intent) match
              case Left(err) =>
                Right(LandingOutcome("blocked", "PERSISTENCE_FAILED", s"Failed to persist LandIntent: $err"))
              case Right(_) =>
                git(workspace, List("update-ref", ch.targetRef, candidateSha, expectedBaseSha)) match
                  case Left(err) =>
                    store.saveLandIntent(intent.copy(status = LandIntentStatus.Aborted, updatedAt = Instant.now().toString))
                    Right(LandingOutcome("needs_revision", "TARGET_DRIFT", s"Conditional update-ref failed: $err"))
                  case Right(_) =>
                    val refUpdatedIntent = intent.copy(status = LandIntentStatus.RefUpdated, updatedAt = Instant.now().toString)
                    store.saveLandIntent(refUpdatedIntent)
                    if simulateCrashAfterUpdateRef then
                      Right(LandingOutcome("crash_simulated", "CRASH_AFTER_UPDATE_REF", "Simulated crash after update-ref before receipt", Some(candidateSha)))
                    else
                      val receipt = DeliveryReceipt(
                        receiptId = s"rcpt-${UUID.randomUUID().toString.take(8)}",
                        changeId = ch.changeId,
                        revision = ch.currentRevision,
                        roundNumber = expectedRound,
                        taskId = ch.taskId,
                        worktreeId = ch.worktreeId,
                        project = ch.project,
                        repoId = ch.repoId,
                        targetRef = ch.targetRef,
                        sourceBranch = rev.sourceBranch,
                        sourceSha = rev.sourceSha,
                        targetBaseSha = expectedBaseSha,
                        candidateSha = candidateSha,
                        policyVersion = policyVersion,
                        constraintIds = rev.constraints.map(_.assertionId),
                        toolchainEnv = toolchainEnv,
                        acceptedBy = acceptedBy,
                        gateMode = gateMode,
                        gateResult = "passed",
                        recordedAt = Instant.now().toString
                      )
                      store.appendReceipt(receipt)
                      store.saveLandIntent(refUpdatedIntent.copy(status = LandIntentStatus.Reconciled, updatedAt = Instant.now().toString))
                      val landedChange = ch.copy(
                        status = ChangeStatus.Landed,
                        reasonCode = "LANDED",
                        detail = s"Landed $candidateSha onto ${ch.targetRef}",
                        updatedAt = Instant.now().toString
                      )
                      store.saveChange(landedChange)
                      queueOpt.foreach { q =>
                        store.saveQueue(q.copy(
                          activeChangeId = None,
                          activeRevision = None,
                          leaseExpiresAtMs = None,
                          pendingChangeIds = q.pendingChangeIds.filterNot(_ == ch.changeId)
                        ))
                      }
                      val wtPath = workspace.toAbsolutePath.normalize.resolve(".stand/worktrees").resolve(ch.worktreeId).toString
                      val cleanupJob = CleanupJob(
                        jobId = s"cleanup-${ch.changeId}",
                        changeId = ch.changeId,
                        worktreeId = ch.worktreeId,
                        worktreePath = wtPath,
                        branch = rev.sourceBranch,
                        expectedSourceSha = rev.sourceSha,
                        status = CleanupStatus.Pending,
                        reasonCode = "PENDING_RECLAIM",
                        detail = "Queued for orthogonal recoverable reclamation",
                        updatedAt = Instant.now().toString
                      )
                      store.saveCleanupJob(cleanupJob)
                      Right(LandingOutcome("landed", "LANDED", landedChange.detail, Some(candidateSha), receipt = Some(receipt), cleanupJob = Some(cleanupJob)))
        } match
          case Left(lockErr) => LandingOutcome("blocked", lockErr, s"Target writer lock held: $lockErr")
          case Right(outcome) => outcome

  /**
   * Release the queue active slot / lease held by an expired or aborted LandIntent so it no
   * longer occupies the queue (#5455). Requeue=true puts the change back at the head of the
   * pending list; requeue=false only frees the slot (pending membership untouched).
   */
  private def releaseQueueSlotForIntent(store: ChangeQueueStore, intent: LandIntent, requeue: Boolean): Unit =
    val target = normalizeFullRef(intent.targetRef)
    store
      .listQueues()
      .filter(q => normalizeFullRef(q.targetRef) == target && q.activeChangeId.contains(intent.changeId))
      .foreach { q0 =>
        val _ = store.withTargetWriterLock(q0.queueKey) {
          store.getQueue(q0.queueKey).foreach { q =>
            if q.activeChangeId.contains(intent.changeId) then
              val pending =
                if requeue && !q.pendingChangeIds.contains(intent.changeId) then intent.changeId :: q.pendingChangeIds
                else q.pendingChangeIds
              store.saveQueue(
                q.copy(
                  activeChangeId = None,
                  activeRevision = None,
                  leaseExpiresAtMs = None,
                  pendingChangeIds = pending
                )
              )
              ()
          }
          Right(())
        }
      }

  /**
   * F07: Crash recovery — reconcile pending LandIntents before dequeuing new work.
   * #5455: Aborted (target still at expectedBaseSha) and PausedReconcile intents no longer
   * hold the queue active slot/lease; Aborted changes stuck in Landing return to Ready.
   */
  def reconcilePendingIntents(workspace: Path): List[LandIntent] =
    val store = new ChangeQueueStore(workspace)
    val existingReceipts = store.listReceipts()
    store.listPendingLandIntents().map { intent =>
      val currentSha = git(workspace, List("rev-parse", "--verify", s"${intent.targetRef}^{commit}")).toOption
      currentSha match
        case Some(sha) if sha == intent.candidateSha =>
          val hasReceipt = existingReceipts.exists(r => r.changeId == intent.changeId && r.revision == intent.revision && r.candidateSha == intent.candidateSha)
          if !hasReceipt then
            val receipt = DeliveryReceipt(
              receiptId = s"rcpt-rec-${UUID.randomUUID().toString.take(8)}",
              changeId = intent.changeId,
              revision = intent.revision,
              roundNumber = intent.roundNumber,
              taskId = store.getChange(intent.changeId).map(_.taskId).getOrElse(""),
              worktreeId = store.getChange(intent.changeId).map(_.worktreeId).getOrElse(""),
              project = store.getChange(intent.changeId).map(_.project).getOrElse(""),
              repoId = intent.repoId,
              targetRef = intent.targetRef,
              sourceBranch = intent.sourceBranch,
              sourceSha = intent.sourceSha,
              targetBaseSha = intent.expectedBaseSha,
              candidateSha = intent.candidateSha,
              policyVersion = intent.policyVersion,
              constraintIds = store.getChange(intent.changeId).flatMap(_.revisions.lastOption).map(_.constraints.map(_.assertionId)).getOrElse(Nil),
              toolchainEnv = "recovered",
              acceptedBy = "crash-recovery",
              gateMode = "recovered",
              gateResult = "reconciled",
              recordedAt = Instant.now().toString
            )
            store.appendReceipt(receipt)
          store.getChange(intent.changeId).foreach { ch =>
            store.saveChange(ch.copy(status = ChangeStatus.Landed, reasonCode = "RECONCILED_LANDED", detail = "Recovered receipt after crash", updatedAt = Instant.now().toString))
          }
          val reconciled = intent.copy(status = LandIntentStatus.Reconciled, updatedAt = Instant.now().toString)
          store.saveLandIntent(reconciled)
          releaseQueueSlotForIntent(store, reconciled, requeue = false)
          reconciled
        case Some(sha) if sha == intent.expectedBaseSha =>
          val now = Instant.now().toString
          val aborted = intent.copy(status = LandIntentStatus.Aborted, externalObservation = Some("Target still at expectedBaseSha; safe to re-queue"), updatedAt = now)
          store.saveLandIntent(aborted)
          releaseQueueSlotForIntent(store, aborted, requeue = true)
          store.getChange(intent.changeId).filter(_.status == ChangeStatus.Landing).foreach { ch =>
            store.saveChange(
              ch.copy(
                status = ChangeStatus.Ready,
                reasonCode = "INTENT_ABORTED_REQUEUED",
                detail = "Expired landing intent aborted (target at expectedBaseSha); re-queued",
                updatedAt = now
              )
            )
            ()
          }
          aborted
        case Some(sha) =>
          val isAncestor = git(workspace, List("merge-base", "--is-ancestor", intent.candidateSha, sha)).isRight
          if isAncestor then
            val obs = intent.copy(
              status = LandIntentStatus.Reconciled,
              externalObservation = Some(s"External fast-forward observed: $sha includes candidate ${intent.candidateSha}"),
              updatedAt = Instant.now().toString
            )
            store.saveLandIntent(obs)
            releaseQueueSlotForIntent(store, obs, requeue = false)
            obs
          else
            val paused = intent.copy(
              status = LandIntentStatus.PausedReconcile,
              externalObservation = Some(s"Non-ancestor ref $sha (possible force-push/ABA); manual reconciliation required"),
              updatedAt = Instant.now().toString
            )
            store.saveLandIntent(paused)
            releaseQueueSlotForIntent(store, paused, requeue = false)
            paused
        case None =>
          val paused = intent.copy(status = LandIntentStatus.PausedReconcile, externalObservation = Some("Target ref missing"), updatedAt = Instant.now().toString)
          store.saveLandIntent(paused)
          releaseQueueSlotForIntent(store, paused, requeue = false)
          paused
    }

  /**
   * 队列收口对账（task 5336-M1；供启动与看门狗周期调用，可重入、幂等、只读 git 不动 ref）。
   *  1. repoId/queueKey 归一：同仓 origin URL key 与本地路径 key 合并到规范路径 key（只动账本索引文件）。
   *  2. 过期租约释放：queue.leaseExpiresAtMs <= nowMs ⇒ 清 active 槽位（条目保留在 pending）。
   *  3. 已合入自动收口：源提交为目标线祖先 / merge-tree 结果树等于目标线树 ⇒ 终态；
   *     同分支已有更新提交 ⇒ superseded；否则 landed（证据记手工 merge SHA，不跑门检不补 receipt）。
   *  4. 只读/无改动批：源分支相对目标线 ahead<=0 ⇒ superseded（可见终态，不挂排队）。
   *  5. 超期作废：排队条目超 queueExpiryHours（默认 168h = 7d，见 BranchPolicy 注释）⇒ superseded。
   */
  def reconcileQueuedChanges(workspace: Path, nowMs: Long = System.currentTimeMillis()): CloseoutReport =
    val root = workspace.toAbsolutePath.normalize
    val store = new ChangeQueueStore(root)
    val policy = DeliveryMergeCoordinator.resolvePolicy(root, None).toOption.getOrElse(
      DeliveryMergeCoordinator.BranchPolicy(version = 1, integrationLine = "main", developmentLine = "main")
    )
    val expiryHours = math.max(0, policy.queueExpiryHours).toLong
    val expiryMs = expiryHours * 3600_000L
    val nowIso = Instant.now().toString
    var report = CloseoutReport(evaluatedAt = nowIso)
    report = normalizeRepoLedger(root, store, report)
    // #5455 补充: reconcile orphan registry rows (tree gone, no binding) first, so a row reclaimed
    // later in this same pass (closed_no_change) is not immediately flipped to released.
    val (registryReleased, registryKept) = reconcileRegistryRows(root, nowIso)
    report = report.copy(registryReleased = registryReleased, registryKept = registryKept)
    val changeMap = scala.collection.mutable.Map.from(store.listChanges().map(c => c.changeId -> c))
    val canonical = canonicalRepoId(root)
    val queues = store
      .listQueues()
      .filter(q => q.repoId == canonical || isRepoAlias(q.repoId, root))
      .sortBy(_.queueKey)

    queues.foreach { q0 =>
      store.withTargetWriterLock(q0.queueKey) {
        store.getQueue(q0.queueKey) match
          case None => Right(())
          case Some(q) =>
            var current = q
            var dirty = false
            var leaseReleased = false
            val activeTerminal = q.activeChangeId.flatMap(changeMap.get).exists(ch => isTerminalChangeStatus(ch.status))
            if activeTerminal then
              current = current.copy(activeChangeId = None, activeRevision = None, leaseExpiresAtMs = None)
              dirty = true
              leaseReleased = true
            val leaseExpired = current.activeChangeId.isDefined && current.leaseExpiresAtMs.exists(_ <= nowMs)
            if leaseExpired then
              val activeId = current.activeChangeId
              val pendingWithActive = activeId match
                case Some(id) if !current.pendingChangeIds.contains(id) => id :: current.pendingChangeIds
                case _ => current.pendingChangeIds
              current = current
                .copy(activeChangeId = None, activeRevision = None, leaseExpiresAtMs = None, pendingChangeIds = pendingWithActive)
              dirty = true
              leaseReleased = true
            var keptPending = List.empty[String]
            current.pendingChangeIds.foreach { cid =>
              changeMap.get(cid) match
                case None =>
                  dirty = true
                  report = report.copy(skipped = report.skipped :+ s"missing change $cid on queue ${q.queueKey}")
                case Some(ch) if isTerminalChangeStatus(ch.status) =>
                  dirty = true
                case Some(ch) if ch.status == ChangeStatus.Landing || ch.status == ChangeStatus.AwaitingApproval ||
                    ch.status == ChangeStatus.Blocked || ch.status == ChangeStatus.NeedsRevision =>
                  keptPending = keptPending :+ cid
                case Some(ch) =>
                  evaluateCloseout(root, store, changeMap.values.toList, ch, expiryMs, nowMs, nowIso) match
                    case Some((updated, category)) =>
                      store.saveChange(updated) match
                        case Left(err) =>
                          keptPending = keptPending :+ cid
                          report = report.copy(skipped = report.skipped :+ s"save $cid failed: $err")
                        case Right(_) =>
                          changeMap.update(cid, updated)
                          dirty = true
                          report = category match
                            case "landed" => report.copy(landedManual = report.landedManual :+ cid)
                            case "superseded_newer" => report.copy(supersededByNewer = report.supersededByNewer :+ cid)
                            case "superseded_no_commits" =>
                              // #5455(iii): read-only / no-change batches reclaim their worktree at closeout.
                              val (reclaimed, manual) =
                                reclaimNoChangeWorktree(root, store, changeMap.values.toList, updated, current.activeChangeId, nowIso)
                              report.copy(
                                supersededNoCommits = report.supersededNoCommits :+ cid,
                                reclaimedWorktrees = report.reclaimedWorktrees ++ reclaimed,
                                manualCleanup = report.manualCleanup ++ manual
                              )
                            case _ => report.copy(supersededExpired = report.supersededExpired :+ cid)
                    case None =>
                      keptPending = keptPending :+ cid
            }
            if dirty then store.saveQueue(current.copy(pendingChangeIds = keptPending))
            if leaseReleased then report = report.copy(leasesReleased = report.leasesReleased + 1)
            Right(())
      } match
        case Left(err) => report = report.copy(skipped = report.skipped :+ s"queue lock busy ${q0.queueKey}: $err")
        case Right(_) => ()
    }
    report

  /**
   * #5455(iii): reclaim the worktree of a closed read-only/no-change batch (ahead<=0).
   * Safety gates (any hit => keep both worktree and branch, append manual-cleanup record):
   * pinned, referenced by another non-terminal change, held by the queue active lease,
   * branch checked out elsewhere, in-flight git op, dirty, unmerged branch. Deletion uses
   * `git worktree remove` without --force and `git branch -d` only (no -D).
   */
  private def reclaimNoChangeWorktree(
    root: Path,
    store: ChangeQueueStore,
    allChanges: List[ChangeRequest],
    ch: ChangeRequest,
    activeChangeId: Option[String],
    nowIso: String
  ): (List[String], List[String]) =
    val wtId = ch.worktreeId.trim
    if wtId.isEmpty then (Nil, Nil)
    else
      val managedPrefix = root.resolve(".stand/worktrees").toAbsolutePath.normalize
      val wtDir = managedPrefix.resolve(wtId).toAbsolutePath.normalize
      if !wtDir.startsWith(managedPrefix) || !Files.isDirectory(wtDir) then (Nil, Nil)
      else
        val branch = ch.revisions.lastOption.map(_.sourceBranch.trim).getOrElse("")
        val targetRef = normalizeFullRef(ch.targetRef)
        val branchRef = if branch.nonEmpty then s"refs/heads/$branch" else ""
        def manual(reason: String, detail: String): (List[String], List[String]) =
          appendManualCleanup(root, wtId, wtDir.toString, branch, reason, "closeout", detail)
          logger.warn(s"[closeout] MANUAL-CLEANUP $wtId branch=$branch reason=$reason: $detail")
          (Nil, List(s"$wtId:$reason"))
        val pinned = isRegistryPinned(root, wtId)
        val inUseByOtherChange = branch.nonEmpty && allChanges.exists { other =>
          other.changeId != ch.changeId &&
          !isTerminalChangeStatus(other.status) &&
          (other.worktreeId.trim == wtId || other.revisions.exists(_.sourceBranch.trim == branch))
        }
        val inUseByLease = activeChangeId.exists { id =>
          id != ch.changeId && store.getChange(id).exists(_.worktreeId.trim == wtId)
        }
        val checkedOutElsewhere =
          if branchRef.isEmpty then false
          else
            git(root, List("worktree", "list", "--porcelain")).toOption.exists { out =>
              out.split("\\r?\\n\\r?\\n").toList.exists { block =>
                val lines = block.linesIterator.toList
                val wtPath = lines.find(_.startsWith("worktree ")).map(_.stripPrefix("worktree ").trim)
                val br = lines.find(_.startsWith("branch ")).map(_.stripPrefix("branch ").trim)
                br.contains(branchRef) && !wtPath.exists(p => sameDirPath(p, wtDir))
              }
            }
        if pinned.isDefined then manual("PINNED_WORKTREE", s"Worktree pinned: ${pinned.get}")
        else if inUseByOtherChange then manual("IN_USE_BY_OTHER_CHANGE", s"Worktree/branch $branch still referenced by another non-terminal change")
        else if inUseByLease then manual("IN_USE_BY_ACTIVE_LEASE", "Worktree referenced by the queue's active lease holder")
        else if checkedOutElsewhere then manual("BRANCH_CHECKED_OUT_ELSEWHERE", s"Branch $branch is checked out in another worktree")
        else
          inFlightGitOp(wtDir) match
            case Some(marker) => manual("IN_FLIGHT_GIT_OP", s"Active git operation: $marker")
            case None =>
              git(wtDir, List("status", "--porcelain")) match
                case Left(err) => manual("WORKTREE_STATUS_FAILED", err)
                case Right(out) if out.nonEmpty => manual("DIRTY_WORKTREE", "Worktree has uncommitted changes")
                case Right(_) =>
                  val actualBranch = git(wtDir, List("rev-parse", "--abbrev-ref", "HEAD")).toOption.map(_.trim).getOrElse("")
                  if branch.nonEmpty && actualBranch != branch then
                    manual(
                      "BRANCH_DRIFT_MISMATCH",
                      s"Worktree checkout branch '$actualBranch' != change sourceBranch '$branch'; review before reclaim"
                    )
                  else
                    val branchTipOpt = if branch.nonEmpty then revParseCommit(root, branchRef) else None
                    val unmerged = branchTipOpt.exists(tip => !revParseCommit(root, targetRef).exists(t => isAncestor(root, tip, t)))
                    if unmerged then
                      manual("SOURCE_NOT_MERGED", s"Branch $branch is not contained in $targetRef")
                    else if observeMode(root) then
                      appendObserveAudit(
                        root,
                        "ChangeAcceptanceEngine.reclaimNoChangeWorktree",
                        "would_reclaim_worktree_and_branch",
                        wtId,
                        wtDir.toString,
                        branch,
                        "CLOSED_NO_CHANGE",
                        s"branch contained in $targetRef; would remove worktree and delete branch; nothing changed"
                      )
                      logger.info(s"[closeout] OBSERVE would reclaim no-change worktree $wtId (branch $branch); nothing changed")
                      (Nil, Nil)
                    else
                      git(root, List("worktree", "remove", wtDir.toString)) match
                        case Left(err) => manual("WORKTREE_REMOVE_FAILED", err)
                        case Right(_) =>
                          cleanupWorktreeResidue(wtDir)
                          val branchDelete =
                            if branchTipOpt.isEmpty then Right(())
                            else deleteBranchMergedInto(root, branch, targetRef)
                          store.getBinding(ch.taskId) match
                            case Some(_) =>
                              releaseBinding(root, ch.taskId)
                              ()
                            case None => ()
                          branchDelete match
                            case Left(err) =>
                              appendManualCleanup(root, wtId, wtDir.toString, branch, "BRANCH_DELETE_FAILED", "closeout", err)
                              markRegistryRemoved(root, wtId, "closed_no_change", nowIso)
                              logger.warn(s"[closeout] worktree $wtId removed but branch $branch kept: $err")
                              (List(wtId), List(s"$wtId:BRANCH_DELETE_FAILED"))
                            case Right(_) =>
                              markRegistryRemoved(root, wtId, "closed_no_change", nowIso)
                              logger.info(s"[closeout] reclaimed no-change worktree $wtId (branch $branch removed or absent)")
                              (List(wtId), Nil)

  /**
   * #5455 补充（#5453 第三轮孤儿登记行）：自动核销「登记表有行、工作树目录已不存在、无 binding」的孤儿行。
   * 规则（作者口径，2026-12-19）：
   *  - 有绑定（binding.worktreeId 或 binding.taskId 命中）⇒ 不碰（由 binding-correct 管理）；
   *  - pinned ⇒ 不碰；
   *  - state ∈ {merged, merged_pending_clean, closed_no_change} 且树不存在 ⇒ released；
   *  - branch_only：分支不存在或已并入目标线 ⇒ released；未并入 ⇒ 保留为分支记录；
   *  - active（其他非 released）：分支不存在 ⇒ released；分支已并入目标线 ⇒ released；
   *    任务账终态（completed/closed）⇒ released；否则保留。
   * 只写 `.stand/registry/<wt>.json`（state=released + released_at/by/reason）与审计
   * `.stand/registry/registry-reconcile-audit.jsonl`，不动任何分支或 git ref。
   */
  private def reconcileRegistryRows(root: Path, nowIso: String): (List[String], List[String]) =
    val regDir = root.resolve(".stand/registry")
    if !Files.isDirectory(regDir) then (Nil, Nil)
    else
      val store = new ChangeQueueStore(root)
      // A released binding no longer guards the row: releaseBinding marks the binding released
      // and flips the registry row itself; only active bindings stay under binding-correct.
      val bindings = store.listBindings().filter(_.state.trim != "released")
      val boundWtIds = bindings.map(_.worktreeId.trim).filter(_.nonEmpty).toSet
      val boundTaskIds = bindings.map(_.taskId.trim).filter(_.nonEmpty).toSet
      val targetRef = DeliveryMergeCoordinator
        .resolvePolicy(root, None)
        .toOption
        .map(p => normalizeFullRef(p.integrationLine))
        .getOrElse("refs/heads/feat/base")
      val targetShaOpt = revParseCommit(root, targetRef)
      val released = List.newBuilder[String]
      val kept = List.newBuilder[String]
      def taskTerminal(taskId: String): Boolean =
        val raw = taskId.trim
        if raw.isEmpty then false
        else
          val candidates = List(raw, raw.stripPrefix("task-"), raw.stripPrefix("#")).distinct.filter(_.nonEmpty)
          candidates.exists { id =>
            Try(TaskLedgerStore.open().findSync(id).map(_.status)).toOption.flatten.exists { st =>
              st == TaskLedgerStore.Status.Completed || st == TaskLedgerStore.Status.Closed
            }
          }
      def audit(wt: String, obj: io.circe.JsonObject, reason: String): Unit =
        Try {
          val file = regDir.resolve("registry-reconcile-audit.jsonl")
          val entry = Json.obj(
            "at" -> nowIso.asJson,
            "kind" -> "registry-reconcile".asJson,
            "wt" -> wt.asJson,
            "state_before" -> obj("state").flatMap(_.asString).getOrElse("").asJson,
            "state_after" -> "released".asJson,
            "branch" -> obj("branch").flatMap(_.asString).getOrElse("").asJson,
            "task_id" -> obj("task_id").flatMap(_.asString).getOrElse("").asJson,
            "reason" -> reason.asJson,
            "actor" -> "reconcile-registry".asJson,
            "source" -> "ChangeAcceptanceEngine.reconcileQueuedChanges".asJson
          )
          Files.writeString(file, entry.noSpaces + "\n", StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND)
        }
        ()
      val entries =
        val stream = Files.list(regDir)
        try
          stream.toArray
            .map(_.asInstanceOf[Path])
            .filter(p => p.getFileName.toString.endsWith(".json") && !p.getFileName.toString.startsWith("."))
            .toList
        finally stream.close()
      entries.foreach { path =>
        val stem = path.getFileName.toString.stripSuffix(".json")
        if Files.isRegularFile(path) && !Files.isSymbolicLink(path) then
          readRegistryObject(root, stem) match
            case None => ()
            case Some(obj) =>
              val wt = obj("wt").flatMap(_.asString).getOrElse(stem)
              val state = obj("state").flatMap(_.asString).getOrElse("")
              val branch = obj("branch").flatMap(_.asString).getOrElse("").trim
              val taskId = obj("task_id").flatMap(_.asString).getOrElse("").trim
              val treeExists = Files.isDirectory(root.resolve(".stand/worktrees").resolve(wt))
              val hasBinding = boundWtIds.contains(wt) || (taskId.nonEmpty && boundTaskIds.contains(taskId))
              val pinned = isRegistryPinned(root, wt).isDefined || obj("pin").flatMap(_.asBoolean).getOrElse(false)
              if state == "released" || treeExists || hasBinding || pinned then ()
              else
                val branchTip = if branch.nonEmpty then revParseCommit(root, s"refs/heads/$branch") else None
                val branchAbsent = branch.isEmpty || branchTip.isEmpty
                val branchMerged = branchTip.exists(tip => targetShaOpt.exists(t => isAncestor(root, tip, t)))
                val reasonOpt: Option[String] =
                  if state == "merged" then Some("TREE_GONE_STATE_MERGED")
                  else if state == "merged_pending_clean" then Some("TREE_GONE_STATE_MERGED_PENDING_CLEAN")
                  else if state == "closed_no_change" then Some("TREE_GONE_STATE_CLOSED_NO_CHANGE")
                  else if state == "branch_only" then
                    if branchAbsent then Some("TREE_GONE_BRANCH_ABSENT")
                    else if branchMerged then Some("TREE_GONE_BRANCH_MERGED")
                    else None
                  else if state == "active" then
                    if branchAbsent then Some("TREE_GONE_BRANCH_ABSENT")
                    else if branchMerged then Some("TREE_GONE_BRANCH_MERGED")
                    else if taskTerminal(taskId) then Some("TREE_GONE_TASK_TERMINAL")
                    else None
                  else None
                reasonOpt match
                  case Some(reason) =>
                    if observeMode(root) then
                      appendObserveAudit(
                        root,
                        "ChangeAcceptanceEngine.reconcileRegistryRows",
                        "would_release_registry_row",
                        wt,
                        "",
                        branch,
                        reason,
                        s"registry state=$state -> released (reason=$reason); nothing changed"
                      )
                      kept += wt
                      logger.info(s"[registry-reconcile] OBSERVE would release orphan row $wt (state=$state reason=$reason)")
                    else
                      val updated = obj
                        .add("state", "released".asJson)
                        .add("released_at", nowIso.asJson)
                        .add("released_by", "registry-reconcile".asJson)
                        .add("release_reason", reason.asJson)
                      writeRegistryObject(root, stem, updated)
                      audit(wt, obj, reason)
                      released += wt
                      logger.info(s"[registry-reconcile] released orphan row $wt (state=$state reason=$reason)")
                  case None =>
                    kept += wt
      }
      (released.result(), kept.result())

  /** 账本索引归一（只动 .stand/change-queue/{queues,changes} 下的 JSON，不动 git）；幂等。 */
  private def normalizeRepoLedger(root: Path, store: ChangeQueueStore, report0: CloseoutReport): CloseoutReport =
    var report = report0
    val canonical = canonicalRepoId(root)
    val byTarget = store.listQueues().groupBy(q => normalizeFullRef(q.targetRef))
    byTarget.foreach { (targetRef, qs) =>
      val canonicalKey = queueKeyFor(canonical, targetRef)
      val canonicalExisting = qs.find(q => q.queueKey == canonicalKey)
      val migrated = qs.filter(q => q.queueKey != canonicalKey && isRepoAlias(q.repoId, root))
      val canonicalNeedsRewrite = canonicalExisting.exists(q => q.repoId != canonical || normalizeFullRef(q.targetRef) != q.targetRef)
      if migrated.nonEmpty || canonicalNeedsRewrite then
        val base = canonicalExisting.getOrElse(
          TargetQueue(canonicalKey, canonical, targetRef, None, None, None, None, Nil)
        )
        val mergedIds = scala.collection.mutable.LinkedHashSet.empty[String]
        base.pendingChangeIds.foreach(mergedIds += _)
        migrated.sortBy(_.queueKey).foreach(m => m.pendingChangeIds.foreach(mergedIds += _))
        val activeSource =
          if base.activeChangeId.isDefined || base.leaseExpiresAtMs.isDefined then Some(base)
          else migrated.find(m => m.activeChangeId.isDefined || m.leaseExpiresAtMs.isDefined)
        val merged = base.copy(
          queueKey = canonicalKey,
          repoId = canonical,
          targetRef = targetRef,
          activeRound = base.activeRound.orElse(activeSource.flatMap(_.activeRound)),
          activeChangeId = base.activeChangeId.orElse(activeSource.flatMap(_.activeChangeId)),
          activeRevision = base.activeRevision.orElse(activeSource.flatMap(_.activeRevision)),
          leaseExpiresAtMs = base.leaseExpiresAtMs.orElse(activeSource.flatMap(_.leaseExpiresAtMs)),
          pendingChangeIds = mergedIds.toList,
          consecutiveEnvFailures = base.consecutiveEnvFailures + migrated.map(_.consecutiveEnvFailures).sum,
          pausedReason = base.pausedReason.orElse(activeSource.flatMap(_.pausedReason))
        )
        store.saveQueue(merged)
        migrated.foreach(m => store.deleteQueueFile(m.queueKey))
        report = report.copy(
          normalizedQueues = report.normalizedQueues + migrated.size + (if canonicalNeedsRewrite then 1 else 0)
        )
    }
    var changed = 0
    store.listChanges().foreach { ch =>
      if isRepoAlias(ch.repoId, root) && ch.repoId != canonical then
        if store.saveChange(ch.copy(repoId = canonical)).isRight then changed += 1
    }
    report.copy(normalizedChanges = report.normalizedChanges + changed)

  private def evaluateCloseout(
    root: Path,
    store: ChangeQueueStore,
    allChanges: List[ChangeRequest],
    ch: ChangeRequest,
    expiryMs: Long,
    nowMs: Long,
    nowIso: String
  ): Option[(ChangeRequest, String)] =
    ch.revisions.lastOption.flatMap { rev =>
      val targetRef = normalizeFullRef(ch.targetRef)
      val sourceSha = rev.sourceSha.trim
      val branch = rev.sourceBranch.trim
      revParseCommit(root, targetRef).flatMap { targetSha =>
        val headExists = sourceSha.nonEmpty && git(root, List("cat-file", "-e", s"$sourceSha^{commit}")).isRight
        val branchTipOpt = if branch.nonEmpty then revParseCommit(root, s"refs/heads/$branch") else None
        val newerSha: Option[String] =
          branchTipOpt
            .filter(tip => tip != sourceSha && isAncestor(root, sourceSha, tip))
            .orElse(findSuccessorInLedger(root, allChanges, ch, branch, sourceSha))
        val mergedAncestor = headExists && isAncestor(root, sourceSha, targetSha)
        val treeEqual = headExists && !mergedAncestor && mergeTreeEqualsTarget(root, targetSha, sourceSha)
        val bindingBase = store.getBinding(ch.taskId).flatMap(_.baseSha).map(_.trim).filter(_.nonEmpty)
        val noChangeMerged = mergedAncestor && (
          sourceSha == targetSha ||
            (bindingBase.contains(sourceSha) && branchTipOpt.forall(_ == sourceSha))
        )
        def close(
          status: ChangeStatus,
          reason: String,
          detail: String,
          kind: String,
          manualMergeSha: Option[String],
          successorSha: Option[String],
          category: String
        ): (ChangeRequest, String) =
          val evidence = ChangeCloseout(
            kind = kind,
            reasonCode = reason,
            detail = detail,
            sourceSha = sourceSha,
            sourceBranch = branch,
            targetRef = targetRef,
            observedAt = nowIso,
            targetSha = Some(targetSha),
            manualMergeSha = manualMergeSha,
            successorSha = successorSha
          )
          (
            ch.copy(status = status, reasonCode = reason, detail = detail, closeout = Some(evidence), updatedAt = nowIso),
            category
          )

        if newerSha.isDefined then
          val succ = newerSha.get
          val detail =
            s"Source commit ${sourceSha.take(12)} on branch $branch was superseded by newer commit ${succ.take(12)}; closed without landing"
          Some(
            close(
              ChangeStatus.Superseded,
              "SUPERSEDED_BY_NEWER_COMMIT",
              detail,
              "superseded_by_newer_commit",
              None,
              Some(succ),
              "superseded_newer"
            )
          )
        else if noChangeMerged then
          val detail =
            s"Source branch $branch has no commits ahead of $targetRef (ahead<=0; no-op/read-only batch); closed as superseded"
          Some(
            close(
              ChangeStatus.Superseded,
              "NO_COMMITS_AHEAD",
              detail,
              "no_commits_ahead",
              None,
              None,
              "superseded_no_commits"
            )
          )
        else if mergedAncestor || treeEqual then
          val mergeSha = if mergedAncestor then findManualMergeSha(root, sourceSha, targetSha) else None
          val kind = if mergedAncestor then "manual_merge" else "merge_tree_equal"
          val observed =
            mergeSha.map(s => s"manual merge commit $s").getOrElse(s"merge-tree result tree equals target ${targetSha.take(12)} tree")
          val detail =
            s"Observed $sourceSha already contained in $targetRef ($observed); closed as landed without gate pass or receipt"
          Some(close(ChangeStatus.Landed, "LANDED_MANUAL_MERGE", detail, kind, mergeSha, None, "landed"))
        else
          val aheadCountOpt = branchTipOpt.flatMap(tip =>
            git(root, List("rev-list", "--count", s"$targetSha..$tip")).toOption.flatMap(_.trim.toIntOption)
          )
          if aheadCountOpt.exists(_ <= 0) then
            val detail =
              s"Source branch $branch is not ahead of $targetRef (ahead=${aheadCountOpt.getOrElse(0)}); read-only/no-change batch closed as superseded"
            Some(
              close(
                ChangeStatus.Superseded,
                "NO_COMMITS_AHEAD",
                detail,
                "no_commits_ahead",
                None,
                None,
                "superseded_no_commits"
              )
            )
          else
            val ageBase = parseInstantMs(rev.submittedAt).orElse(parseInstantMs(ch.updatedAt))
            if ageBase.exists(t => nowMs - t > expiryMs) then
              val hours = expiryMs / 3600_000L
              val detail = s"Queued entry exceeded expiry threshold ${hours}h (queueExpiryHours); closed as superseded"
              Some(
                close(
                  ChangeStatus.Superseded,
                  "QUEUE_EXPIRED",
                  detail,
                  "queue_expired",
                  None,
                  None,
                  "superseded_expired"
                )
              )
            else None
      }
    }

  private def findSuccessorInLedger(
    root: Path,
    allChanges: List[ChangeRequest],
    ch: ChangeRequest,
    branch: String,
    sourceSha: String
  ): Option[String] =
    if branch.isEmpty || sourceSha.isEmpty then None
    else
      allChanges
        .filterNot(_.changeId == ch.changeId)
        .flatMap(_.revisions.filter(_.sourceBranch.trim == branch).map(_.sourceSha.trim))
        .filter(s => s.nonEmpty && s != sourceSha && isAncestor(root, sourceSha, s))
        .headOption

  /**
   * SI-08 & F10: Dry-run cleanup plan (read-only; never deletes anything).
   */
  def planCleanup(workspace: Path, repoId: String): CleanupPlan =
    val root = workspace.toAbsolutePath.normalize
    val regDir = root.resolve(".stand/registry")
    val wtBase = root.resolve(".stand/worktrees")
    val wtEntries = if Files.isDirectory(regDir) then
      val stream = Files.list(regDir)
      try
        stream.toArray
          .map(_.asInstanceOf[Path])
          .filter(p => p.getFileName.toString.endsWith(".json"))
          .flatMap { path =>
            Try(Files.readString(path, StandardCharsets.UTF_8)).toOption.flatMap(s => decode[Json](s).toOption).flatMap(_.asObject).map { obj =>
              val wtId = obj("wt").flatMap(_.asString).getOrElse(path.getFileName.toString.stripSuffix(".json"))
              val branch = obj("branch").flatMap(_.asString)
              val pinned = obj("pin").flatMap(_.asBoolean).getOrElse(false) || obj("pin_status").flatMap(_.asString).contains("approved")
              val mergeCommit = obj("merge_commit").flatMap(_.asString).exists(_.nonEmpty)
              val wtPath = wtBase.resolve(wtId)
              val exists = Files.isDirectory(wtPath)
              val dirty = exists && git(wtPath, List("status", "--porcelain")).toOption.exists(_.nonEmpty)
              val inOp =
                if !exists then None
                else
                  val gitDir = git(wtPath, List("rev-parse", "--git-dir")).toOption.map(d => wtPath.resolve(d))
                  gitDir.flatMap { gd =>
                    if Files.exists(gd.resolve("MERGE_HEAD")) then Some("MERGE_HEAD")
                    else if Files.isDirectory(gd.resolve("rebase-merge")) || Files.isDirectory(gd.resolve("rebase-apply")) then Some("REBASE")
                    else if Files.exists(gd.resolve("CHERRY_PICK_HEAD")) then Some("CHERRY_PICK")
                    else None
                  }
              val headSha = if exists then git(wtPath, List("rev-parse", "HEAD")).toOption else None
              val (eligible, code, detail) =
                if !exists then (false, "WORKTREE_MISSING", "Worktree directory not present on disk")
                else if pinned then (false, "PINNED", "Worktree has approved pin retention")
                else if inOp.isDefined then (false, "IN_PROGRESS_OP", s"Active git operation: ${inOp.get}")
                else if dirty then (false, "DIRTY_WORKTREE", "Worktree has uncommitted changes")
                else if !mergeCommit then (false, "UNLANDED", "Not recorded as landed in registry")
                else (true, "ELIGIBLE", "Clean, unpinned, and landed; eligible for dry-run authorized reclaim")
              CleanupPlanItem(wtId, wtPath.toString, branch, headSha, eligible, code, detail, dirty, inOp, pinned, mergeCommit)
            }
          }
          .toList
      finally stream.close()
    else Nil

    CleanupPlan(
      generatedAt = Instant.now().toString,
      repoId = repoId,
      dryRun = true,
      totalCount = wtEntries.size,
      eligibleCount = wtEntries.count(_.eligible),
      blockedCount = wtEntries.count(!_.eligible),
      items = wtEntries
    )

  /**
   * SI-08 & F10: Idempotent step-by-step reclamation with path-reuse verification.
   * #5455 safety gates before any deletion:
   *  - pinned registry (pin / approved pin_status / approved retain_request until>now) => SkippedPinned
   *  - in-flight git op (MERGE_HEAD / rebase / cherry-pick / ...) => SkippedOccupied
   *  - dirty worktree => SkippedDirty
   *  - branch tip not contained in the target ref => neither worktree nor branch is touched
   * Never uses `worktree remove --force` or `branch -D`; every skip writes
   * `.stand/registry/cleanup-manual.jsonl` so a human can pick it up.
   */
  def executeCleanup(workspace: Path, jobId: String): Either[String, CleanupJob] =
    val store = new ChangeQueueStore(workspace)
    val root = workspace.toAbsolutePath.normalize
    val managedPrefix = root.resolve(".stand/worktrees").toAbsolutePath.normalize
    store.getCleanupJob(jobId) match
      case None => Left(s"CLEANUP_JOB_NOT_FOUND: $jobId")
      case Some(job) =>
        val wtPath = Path.of(job.worktreePath).toAbsolutePath.normalize
        if !wtPath.startsWith(managedPrefix) then
          val rejected = job.copy(status = CleanupStatus.RejectedPathReuse, reasonCode = "OUTSIDE_MANAGED_ROOT", detail = s"Refused path outside .stand/worktrees: $wtPath", updatedAt = Instant.now().toString)
          store.saveCleanupJob(rejected)
          return Right(rejected)

        val targetRefOpt = store.getChange(job.changeId).map(ch => normalizeFullRef(ch.targetRef))
          .orElse(store.getBinding(job.changeId).map(_.targetLine).filter(_.nonEmpty).map(normalizeFullRef))
          .orElse(DeliveryMergeCoordinator.resolvePolicy(root, None).toOption.map(p => normalizeFullRef(p.integrationLine)))
        def manualSkip(status: CleanupStatus, reason: String, detail: String): Either[String, CleanupJob] =
          val now = Instant.now().toString
          val skipped = job.copy(status = status, reasonCode = reason, detail = detail, updatedAt = now)
          store.saveCleanupJob(skipped)
          appendManualCleanup(root, job.worktreeId, wtPath.toString, job.branch, reason, "executeCleanup", detail)
          logger.warn(s"[cleanup] MANUAL-CLEANUP ${job.worktreeId} branch=${job.branch} reason=$reason: $detail")
          Right(skipped)

        var current = job
        if !current.worktreeRemoved then
          if Files.isDirectory(wtPath) then
            isRegistryPinned(root, current.worktreeId) match
              case Some(pinReason) =>
                return manualSkip(CleanupStatus.SkippedPinned, "PINNED_WORKTREE", s"Worktree pinned: $pinReason")
              case None => ()
            inFlightGitOp(wtPath) match
              case Some(marker) =>
                return manualSkip(CleanupStatus.SkippedOccupied, "IN_FLIGHT_GIT_OP", s"Active git operation: $marker")
              case None => ()
            val actualBranch = git(wtPath, List("rev-parse", "--abbrev-ref", "HEAD")).toOption
            val actualSha = git(wtPath, List("rev-parse", "HEAD")).toOption
            if !actualBranch.contains(current.branch) || !actualSha.contains(current.expectedSourceSha) then
              val rejected = current.copy(
                status = CleanupStatus.RejectedPathReuse,
                reasonCode = "REJECTED_PATH_REUSE",
                detail = s"Path $wtPath reused by branch=${actualBranch.getOrElse("?")} sha=${actualSha.getOrElse("?")}",
                updatedAt = Instant.now().toString
              )
              store.saveCleanupJob(rejected)
              return Right(rejected)
            if git(wtPath, List("status", "--porcelain")).toOption.exists(_.nonEmpty) then
              return manualSkip(CleanupStatus.SkippedDirty, "DIRTY_WORKTREE", "Worktree has uncommitted changes; skipped")
            // Branch tip must already be contained in the target ref before anything is touched.
            revParseCommit(root, s"refs/heads/${current.branch}") match
              case Some(tip) =>
                val mergedInto = targetRefOpt.flatMap(t => revParseCommit(root, t)).exists(t => isAncestor(root, tip, t))
                if !mergedInto then
                  return manualSkip(
                    CleanupStatus.SkippedOccupied,
                    "SOURCE_NOT_MERGED",
                    s"Branch ${current.branch} (${tip.take(12)}) is not contained in ${targetRefOpt.getOrElse("?")}; worktree and branch kept"
                  )
              case None => ()
            if observeMode(root) then
              val action = if current.branch.nonEmpty then "would_reclaim_worktree_and_branch" else "would_remove_worktree"
              appendObserveAudit(
                root,
                "executeCleanup",
                action,
                current.worktreeId,
                wtPath.toString,
                current.branch,
                "CLEANUP_JOB",
                "worktree passed all safety gates; nothing removed, job/registry untouched"
              )
              logger.info(s"[cleanup] OBSERVE would remove worktree ${current.worktreeId} branch=${current.branch}; nothing changed")
              return Right(current)
            git(root, List("worktree", "remove", wtPath.toString)) match
              case Left(err) =>
                val failed = current.copy(status = CleanupStatus.FailedRetryable, reasonCode = "WORKTREE_REMOVE_FAILED", detail = err, updatedAt = Instant.now().toString)
                store.saveCleanupJob(failed)
                appendManualCleanup(root, current.worktreeId, wtPath.toString, current.branch, "WORKTREE_REMOVE_FAILED", "executeCleanup", err)
                return Right(failed)
              case Right(_) => cleanupWorktreeResidue(wtPath)
          current = current.copy(worktreeRemoved = true, status = CleanupStatus.WorktreeRemoved, reasonCode = "WORKTREE_REMOVED", detail = "Worktree removed; pending branch delete", updatedAt = Instant.now().toString)
          store.saveCleanupJob(current)

        if !current.branchDeleted then
          if observeMode(root) then
            appendObserveAudit(
              root,
              "executeCleanup",
              "would_delete_branch",
              current.worktreeId,
              wtPath.toString,
              current.branch,
              "CLEANUP_JOB",
              "branch passed merge gate; nothing deleted, job/registry untouched"
            )
            logger.info(s"[cleanup] OBSERVE would delete branch ${current.branch} for ${current.worktreeId}; nothing changed")
            return Right(current)
          val targetRef = targetRefOpt.getOrElse("refs/heads/feat/base")
          if current.branch.isEmpty then
            val done = current.copy(branchDeleted = true, status = CleanupStatus.BranchDeleted, reasonCode = "RECLAIMED", detail = "Worktree removed; no branch recorded", updatedAt = Instant.now().toString)
            store.saveCleanupJob(done)
            store.getChange(current.changeId).foreach(ch => releaseBinding(root, ch.taskId))
            markRegistryRemoved(root, current.worktreeId, "merged", Instant.now().toString)
            Right(done)
          else
            deleteBranchMergedInto(root, current.branch, targetRef) match
              case Left(err) =>
                val reason = if err.startsWith("NOT_MERGED") then "SOURCE_NOT_MERGED" else "BRANCH_DELETE_FAILED"
                val status = if reason == "SOURCE_NOT_MERGED" then CleanupStatus.SkippedOccupied else CleanupStatus.FailedRetryable
                val failed = current.copy(status = status, reasonCode = reason, detail = err, updatedAt = Instant.now().toString)
                store.saveCleanupJob(failed)
                appendManualCleanup(root, current.worktreeId, wtPath.toString, current.branch, reason, "executeCleanup", err)
                logger.warn(s"[cleanup] MANUAL-CLEANUP ${current.worktreeId} branch=${current.branch} reason=$reason: $err")
                Right(failed)
              case Right(_) =>
                val now = Instant.now().toString
                val done = current.copy(branchDeleted = true, status = CleanupStatus.BranchDeleted, reasonCode = "RECLAIMED", detail = "Worktree removed and branch safely deleted (git branch -d)", updatedAt = now)
                store.saveCleanupJob(done)
                store.getChange(current.changeId).foreach(ch => releaseBinding(root, ch.taskId))
                markRegistryRemoved(root, current.worktreeId, "merged", now)
                Right(done)
        else Right(current)

  /**
   * DelegateTerminal completion hook: enqueue into ChangeAcceptanceEngine without
   * mutating any authoritative Git ref.
   */
  def submitOnDelegateCompleted(rec: DelegateRegistry.Record): Option[Either[String, SubmitAck]] =
    for
      taskId <- rec.taskId.map(_.trim).filter(_.nonEmpty)
      project <- rec.project.map(_.trim).filter(_.nonEmpty)
    yield
      val root = Path.of(rec.projectWorkspace.getOrElse(rec.cwd)).toAbsolutePath.normalize
      val store = new ChangeQueueStore(root)
      val bindingOpt = store.getBinding(taskId)
      // 入队前三校验自愈（#4789，2026-12-14）：派发意图与账本/政策现实分叉时纠偏并留 WARN，
      // 而不是把陈旧值静默投进错误的目标队列。bug/* 热修的 main 目标是合法例外（保留）。
      val policyLineOpt = DeliveryMergeCoordinator.resolvePolicy(root, None).toOption.map(_.integrationLine)
      // 校验③：binding_id 两账不一致 ⇒ 拒绝入队（投影错位 = 登记被绕过引擎改写过）。
      val bindingIdMismatch: Option[String] = bindingOpt.flatMap { b =>
        if b.worktreeId.isEmpty || b.bindingId.isEmpty then None
        else
          val regBid = readRegistryObject(root, b.worktreeId).flatMap(_("binding_id")).flatMap(_.asString).getOrElse("")
          if regBid.nonEmpty && regBid != b.bindingId then Some(regBid) else None
      }
      bindingIdMismatch match
        case Some(regBid) =>
          Left(s"BINDING_ID_MISMATCH: task=$taskId binding=${bindingOpt.map(_.bindingId).getOrElse("")} registry=$regBid — refuse to enqueue on a crossed projection")
        case None =>
          // 校验①：binding.targetLine ≠ 政策目标线 ⇒ 改按政策线入队并 WARN（bug/* 保留原值）。
          val policyOpt = DeliveryMergeCoordinator.resolvePolicy(root, None).toOption
          val policyLineOpt = policyOpt.map(_.integrationLine)
          val fixedLines: Set[String] =
            Set("main", "feat/base", "develop") ++ policyOpt.map(p => Set(p.integrationLine, p.developmentLine)).getOrElse(Set.empty)
          val bindingTargetLine = bindingOpt.map(_.targetLine).filter(_.nonEmpty)
          val sourceBranchRaw = bindingOpt.map(_.sourceBranch).filter(_.nonEmpty).orElse(rec.branch.filter(_.nonEmpty))
          val isHotfix = sourceBranchRaw.exists(_.startsWith("bug/"))
          val targetLine = bindingTargetLine match
            case Some(tl) if isHotfix => tl
            case Some(tl) if policyLineOpt.exists(_ != tl) =>
              logger.warn(s"[binding-correct] targetLine drift: task=$taskId binding=$tl policy=${policyLineOpt.getOrElse("?")} — enqueueing against the policy line")
              policyLineOpt.getOrElse(tl)
            case Some(tl) => tl
            case None => rec.baseBranch.filter(_.nonEmpty).orElse(policyLineOpt).getOrElse("main")
          val targetRef = normalizeFullRef(targetLine)
          def aheadOf(branch: String): Int =
            git(root, List("rev-list", "--count", s"$targetRef..refs/heads/$branch")).toOption.flatMap(_.toIntOption).getOrElse(0)
          // 校验②：binding 分支没有真实工作（ref 不存在或 0 领先）而树内实际分支带
          // 提交 ⇒ 改用树内实际分支并 WARN；树分支是目标线/固定分支时不接管
          // （目标线检出的落地拒绝由 WorktreeBaselineGuardSpec 守卫面负责）。
          val sourceBranchOpt: Option[String] = sourceBranchRaw match
            case None => None
            case Some(sb) if aheadOf(sb) > 0 => Some(sb)
            case Some(sb) =>
              val treeBranch = bindingOpt
                .flatMap(b => Option(b.path).filter(_.nonEmpty))
                .flatMap(p => git(Path.of(p), List("rev-parse", "--abbrev-ref", "HEAD")).toOption)
                .map(_.trim).filter(_.nonEmpty)
                .filter(tb => tb != sb && !fixedLines.contains(tb) && aheadOf(tb) > 0)
              treeBranch match
                case Some(tb) =>
                  logger.warn(s"[binding-correct] sourceBranch drift: task=$taskId binding branch=$sb is missing or has 0 commits ahead of $targetRef; using the tree's actual branch=$tb")
                  Some(tb)
                case None => Some(sb)
          sourceBranchOpt match
            case None =>
              Left(s"NO_BOUND_BRANCH: task=$taskId delegate=${rec.id} has no bound source branch")
            case Some(sourceBranch) =>
              val ahead = aheadOf(sourceBranch)
              if ahead <= 0 then
                Left(s"NO_COMMITS_AHEAD: branch=$sourceBranch has 0 commits ahead of $targetRef")
              else
                git(root, List("rev-parse", "--verify", s"refs/heads/$sourceBranch^{commit}")).flatMap { sourceSha =>
                  val worktreeId = bindingOpt.map(_.worktreeId).filter(_.nonEmpty).getOrElse {
                    rec.worktree.map(p => Path.of(p).getFileName.toString).getOrElse(s"task-$taskId")
                  }
                  val repoId = bindingOpt.map(_.repoId).filter(_.nonEmpty).getOrElse(root.toString.replace('\\', '/'))
                  val originDevice = bindingOpt.map(_.originDevice).filter(_.nonEmpty).getOrElse("local")
                  val delegateAddr = bindingOpt.map(_.delegate).filter(_.nonEmpty).getOrElse(s"delegate:${rec.id}")
                  val specId = s"TASK-$taskId"
                  val idempotencyKey = s"delegate-complete:$taskId:${rec.id}:$sourceSha"
                  submitChange(
                    root,
                    SubmitInput(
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
                }

  /**
   * Hard Acceptance Query 1: given taskId, answer worktree / branch / baseSha / targetLine / delegate in one query.
   */
  def queryByTaskId(workspace: Path, taskId: String): Option[TaskBindingQueryResult] =
    val store = new ChangeQueueStore(workspace)
    store.getBinding(taskId).map { b =>
      val latestChange = store.listChanges().filter(_.taskId == taskId).sortBy(_.updatedAt).lastOption
      TaskBindingQueryResult(
        bindingId = b.bindingId,
        taskId = b.taskId,
        worktreeId = b.worktreeId,
        worktreePath = b.worktreePath.getOrElse(b.path),
        sourceBranch = b.branch.getOrElse(b.sourceBranch),
        baseSha = b.baseSha.getOrElse(""),
        targetLine = b.targetLine,
        delegate = b.delegate,
        state = b.state,
        policyRevision = b.policyRevision,
        changeId = latestChange.map(_.changeId),
        changeStatus = latestChange.map(_.status.value)
      )
    }

  /**
   * Hard Acceptance Query 2 (derived reverse index, no 4th store):
   * given specId, answer who touched it (delegate), which change/revision/round, and whether it landed.
   */
  def queryBySpecId(workspace: Path, specId: String): List[SpecTraceEntry] =
    val store = new ChangeQueueStore(workspace)
    val receiptsByChange = store.listReceipts().groupBy(_.changeId)
    val bindingByTask = store.listBindings().map(b => b.taskId -> b).toMap
    store.listChanges().flatMap { ch =>
      val attempts = store.listAttempts(ch.changeId)
      val receipts = receiptsByChange.getOrElse(ch.changeId, Nil)
      ch.revisions.flatMap { rev =>
        val matchedRefs = rev.specRefs.filter(_.specId == specId)
        val matched =
          if matchedRefs.nonEmpty then matchedRefs
          else if rev.specId == specId then List(SpecRef(specId, SpecRefOp.Reference))
          else Nil
        matched.map { sref =>
          val attemptForRev = attempts.filter(_.revision == rev.revision).sortBy(_.recordedAt).lastOption
          val receiptForRev = receipts.find(_.revision == rev.revision).orElse(receipts.lastOption)
          val who =
            if rev.submittedBy.nonEmpty then rev.submittedBy
            else bindingByTask.get(ch.taskId).map(_.delegate).filter(_.nonEmpty).getOrElse("")
          SpecTraceEntry(
            specId = specId,
            op = sref.op.value,
            retiredByOpenSpec = sref.retiredByOpenSpec,
            changeId = ch.changeId,
            revision = rev.revision,
            roundNumber = attemptForRev.map(_.roundNumber).orElse(receiptForRev.map(_.roundNumber)),
            submittedBy = who,
            status = ch.status.value,
            landed = ch.status == ChangeStatus.Landed,
            receiptId = receiptForRev.map(_.receiptId),
            targetRef = ch.targetRef
          )
        }
      }
    }
