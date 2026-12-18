package nebflow.core.project

import munit.FunSuite
import nebflow.core.project.ChangeQueueModels.*

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.Comparator

/**
 * #5455 端到端证明（真实代码路径，不 mock 落地函数）：
 *  1. 分支+工作树+合并意图 → 门检 → 落地 feat/base → 同流程删树删支 → 登记表更新；
 *  2. dirty / pinned / 未合入：不删，写 `.stand/registry/cleanup-manual.jsonl`；
 *  3. 只读批收口（ahead<=0）直接回收；dirty / in-flight 不碰并进人工清单；
 *  4. 过期作废的 LandIntent 释放队列槽位（不再占位）；
 *  5. 孤儿登记行（树已不在、无 binding）自动核销/保留并写审计，不动分支（#5453 第三轮）；
 *  6. Windows node_modules 联接壳残留清理（#5453 第三轮）；
 *  7. 观察模式：所有自动删除/核销只写 would-do 审计，不改树、分支、登记表、cleanup job；
 *  8. 分支漂移闸：登记/变更声明分支与工作树实际检出分支不一致 ⇒ 保留并写人工清单。
 */
class WorktreeAutoRecycleSpec extends FunSuite:

  private val ModeBPolicy =
    """{"version":1,"mode":"B","integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"acceptCheck":"echo gate-ok"}"""

  private def git(dir: Path, args: String*): String =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args.toList)*).redirectErrorStream(true).start()
    val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    assertEquals(proc.waitFor(), 0, s"git ${args.mkString(" ")} failed in $dir: $out")
    out

  private def gitCode(dir: Path, args: String*): Int =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args.toList)*).redirectErrorStream(true).start()
    val _ = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8)
    proc.waitFor()

  private def deleteRecursive(p: Path): Unit =
    if Files.exists(p) then
      val stream = Files.walk(p)
      try
        stream.sorted(Comparator.reverseOrder()).forEach { path =>
          scala.util.Try {
            path.toFile.setWritable(true)
            Files.deleteIfExists(path)
          }
          ()
        }
      finally stream.close()

  private def initRepo(withPolicy: Boolean = true): (Path, String) =
    val repo = Files.createTempDirectory("wt-recycle-spec-")
    git(repo, "init", "-b", "seed")
    git(repo, "config", "user.email", "spec@stand.local")
    git(repo, "config", "user.name", "Stand Spec")
    Files.writeString(repo.resolve("README.md"), "init\n", StandardCharsets.UTF_8)
    if withPolicy then
      Files.createDirectories(repo.resolve(".stand"))
      Files.writeString(repo.resolve(".stand/branch-policy.json"), ModeBPolicy, StandardCharsets.UTF_8)
    git(repo, "add", ".")
    git(repo, "commit", "-m", "init")
    git(repo, "branch", "feat/base")
    val baseSha = git(repo, "rev-parse", "refs/heads/feat/base")
    (repo, baseSha)

  private def addWorktree(repo: Path, wtName: String, branch: String, baseRef: String): Path =
    val wtDir = repo.resolve(".stand/worktrees").resolve(wtName)
    Files.createDirectories(wtDir.getParent)
    git(repo, "worktree", "add", "-b", branch, wtDir.toString, baseRef)
    wtDir

  private def commitFile(wtDir: Path, fileName: String, content: String, message: String): String =
    Files.writeString(wtDir.resolve(fileName), content, StandardCharsets.UTF_8)
    git(wtDir, "add", fileName)
    git(wtDir, "commit", "-m", message)
    git(wtDir, "rev-parse", "HEAD")

  private def writeRegistry(repo: Path, wtName: String, branch: String, extra: String = ""): Path =
    val dir = repo.resolve(".stand/registry")
    Files.createDirectories(dir)
    val extraFields = if extra.isEmpty then "" else s",$extra"
    val json = s"""{"wt":"$wtName","branch":"$branch","purpose":"spec fixture","task_id":"task-$wtName","owner":"spec","session_id":"s-1","state":"active","pin":false$extraFields}"""
    val path = dir.resolve(s"$wtName.json")
    Files.writeString(path, json, StandardCharsets.UTF_8)
    path

  private def manualCleanupText(repo: Path): String =
    val f = repo.resolve(".stand/registry/cleanup-manual.jsonl")
    if Files.isRegularFile(f) then new String(Files.readAllBytes(f), StandardCharsets.UTF_8) else ""

  private def observeAuditLines(repo: Path): List[String] =
    val f = repo.resolve(".stand/registry/wt-auto-recycle-observe.jsonl")
    if Files.isRegularFile(f) then new String(Files.readAllBytes(f), StandardCharsets.UTF_8).linesIterator.filter(_.trim.nonEmpty).toList
    else Nil

  private def writeRegistryRow(
    repo: Path,
    wtName: String,
    state: String,
    branch: String = "",
    taskId: String = "",
    pinJson: String = "false",
    extra: String = ""
  ): Path =
    val dir = repo.resolve(".stand/registry")
    Files.createDirectories(dir)
    val taskField = if taskId.isEmpty then "" else s""","task_id":"$taskId""""
    val extraFields = if extra.isEmpty then "" else s",$extra"
    val json =
      s"""{"wt":"$wtName","branch":"$branch","purpose":"orphan fixture","owner":"spec","session_id":"s-1","state":"$state","pin":$pinJson$taskField$extraFields}"""
    val path = dir.resolve(s"$wtName.json")
    Files.writeString(path, json, StandardCharsets.UTF_8)
    path

  private def registryText(repo: Path, wtName: String): String =
    val f = repo.resolve(s".stand/registry/$wtName.json")
    if Files.isRegularFile(f) then new String(Files.readAllBytes(f), StandardCharsets.UTF_8) else ""

  private def withTempDataRoot[A](f: os.Path => A): A =
    val prev = nebflow.shared.PathUtil.dataRoot
    val tmp = os.Path(Files.createTempDirectory("wt-recycle-dataroot-"))
    try
      nebflow.shared.PathUtil.setDataRoot(tmp)
      f(tmp)
    finally
      nebflow.shared.PathUtil.setDataRoot(prev)
      deleteRecursive(Path.of(tmp.toString))

  private def submitChange(
    repo: Path,
    taskId: String,
    worktreeId: String,
    sourceBranch: String,
    sourceSha: String,
    idem: String,
    repoId: String = "stand"
  ): ChangeRequest =
    ChangeAcceptanceEngine
      .submitChange(
        repo,
        ChangeAcceptanceEngine.SubmitInput(
          repoId = repoId,
          project = "stand",
          taskId = taskId,
          worktreeId = worktreeId,
          originDevice = "local",
          workspaceId = worktreeId,
          targetRef = "feat/base",
          sourceBranch = sourceBranch,
          sourceSha = sourceSha,
          specId = s"TASK-$taskId",
          constraints = Nil,
          idempotencyKey = idem
        )
      )
      .fold(err => fail(s"submit failed: $err"), _.change)

  private def worktreeListedPaths(repo: Path): List[String] =
    git(repo, "worktree", "list", "--porcelain").linesIterator
      .filter(_.startsWith("worktree "))
      .map(_.stripPrefix("worktree ").trim.replace('\\', '/'))
      .toList

  // ── 1. 落地 → 同流程删树删支（真实 runOnce，不 mock landCandidate） ──

  test("#5455 proof 1: merge intent -> gate -> land -> same flow removes worktree + branch, registry updated") {
    val (repo, baseSha) = initRepo()
    try
      val wtDir = addWorktree(repo, "wt-1", "feat/demo", "feat/base")
      val sourceSha = commitFile(wtDir, "feature.txt", "feature work\n", "feature commit")
      writeRegistry(repo, "wt-1", "feat/demo")
      val ch = submitChange(repo, "task-1", "wt-1", "feat/demo", sourceSha, "idem-proof-1")
      assertEquals(worktreeListedPaths(repo).size, 2, worktreeListedPaths(repo).toString)

      val notes = DeliveryQueueDriver.runOnce(repo)
      assert(notes.notes.exists(_.startsWith(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))

      // feat/base contains the commit (two-parent merge commit with source as second parent)
      val targetSha = git(repo, "rev-parse", "refs/heads/feat/base")
      assertNotEquals(targetSha, baseSha)
      val parents = git(repo, "rev-list", "--parents", "-n", "1", "refs/heads/feat/base").split("\\s+").toList
      assertEquals(parents(1), baseSha)
      assertEquals(parents(2), sourceSha)
      assertEquals(gitCode(repo, "merge-base", "--is-ancestor", sourceSha, "refs/heads/feat/base"), 0)
      assert(Files.readString(repo.resolve("README.md"), StandardCharsets.UTF_8).contains("init"))

      // worktree directory gone, not listed, branch gone
      assert(!Files.exists(wtDir), s"worktree should be removed: $wtDir")
      assert(
        !worktreeListedPaths(repo).exists(_.endsWith("/.stand/worktrees/wt-1")),
        worktreeListedPaths(repo).toString
      )
      assertEquals(worktreeListedPaths(repo).size, 1, worktreeListedPaths(repo).toString)
      assertNotEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/demo"), 0, "source branch must be deleted")

      // registry projection updated, no manual-cleanup entry needed
      val reg = new String(Files.readAllBytes(repo.resolve(".stand/registry/wt-1.json")), StandardCharsets.UTF_8)
      assert(reg.contains("\"state\" : \"merged\"") || reg.contains("\"state\":\"merged\""), reg)
      assert(reg.contains("removed_at"), reg)
      assertEquals(manualCleanupText(repo), "")

      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.Landed))
      val job = store.getCleanupJob(s"cleanup-${ch.changeId}")
      assertEquals(job.map(_.status), Some(CleanupStatus.BranchDeleted))
    finally deleteRecursive(repo)
  }

  // ── 2. dirty / pinned / 未合入：不删，进人工清单 ──

  test("#5455 proof 2a: dirty worktree is NOT deleted after landing; manual cleanup record written") {
    val (repo, baseSha) = initRepo()
    try
      val wtDir = addWorktree(repo, "wt-dirty", "feat/dirty", "feat/base")
      val sourceSha = commitFile(wtDir, "feature.txt", "feature work\n", "feature commit")
      Files.writeString(wtDir.resolve("wip.txt"), "uncommitted wip\n", StandardCharsets.UTF_8)
      writeRegistry(repo, "wt-dirty", "feat/dirty")
      val ch = submitChange(repo, "task-dirty", "wt-dirty", "feat/dirty", sourceSha, "idem-dirty")

      val notes = DeliveryQueueDriver.runOnce(repo)
      assert(notes.notes.exists(_.startsWith(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertNotEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha, "landing itself must succeed")


      assert(Files.isDirectory(wtDir), "dirty worktree must be kept")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/dirty"), 0, "branch must be kept")
      val store = new ChangeQueueStore(repo)
      assertEquals(store.getCleanupJob(s"cleanup-${ch.changeId}").map(_.status), Some(CleanupStatus.SkippedDirty))
      val manual = manualCleanupText(repo)
      assert(manual.contains("\"wt\":\"wt-dirty\""), manual)
      assert(manual.contains("\"reason\":\"DIRTY_WORKTREE\""), manual)
      assert(manual.contains("\"source\":\"executeCleanup\""), manual)
    finally deleteRecursive(repo)
  }

  test("#5455 proof 2b: pinned worktree is NOT deleted after landing; manual cleanup record written") {
    val (repo, baseSha) = initRepo()
    try
      val wtDir = addWorktree(repo, "wt-pinned", "feat/pinned", "feat/base")
      val sourceSha = commitFile(wtDir, "feature.txt", "feature work\n", "feature commit")
      writeRegistry(repo, "wt-pinned", "feat/pinned", """"pin":true,"pin_reason":"keep for review"""")
      val ch = submitChange(repo, "task-pinned", "wt-pinned", "feat/pinned", sourceSha, "idem-pinned")

      val notes = DeliveryQueueDriver.runOnce(repo)
      assert(notes.notes.exists(_.startsWith(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertNotEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)

      assert(Files.isDirectory(wtDir), "pinned worktree must be kept")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/pinned"), 0, "pinned branch must be kept")
      val store = new ChangeQueueStore(repo)
      assertEquals(store.getCleanupJob(s"cleanup-${ch.changeId}").map(_.status), Some(CleanupStatus.SkippedPinned))
      val manual = manualCleanupText(repo)
      assert(manual.contains("\"wt\":\"wt-pinned\""), manual)
      assert(manual.contains("\"reason\":\"PINNED_WORKTREE\""), manual)
    finally deleteRecursive(repo)
  }

  test("#5455 proof 2c: unmerged branch is NOT deleted; both worktree and branch kept") {
    val (repo, baseSha) = initRepo()
    try
      val wtDir = addWorktree(repo, "wt-unmerged", "feat/unmerged", "feat/base")
      val tip = commitFile(wtDir, "unmerged.txt", "not merged\n", "unmerged commit")
      writeRegistry(repo, "wt-unmerged", "feat/unmerged")
      val ch = submitChange(repo, "task-unmerged", "wt-unmerged", "feat/unmerged", tip, "idem-unmerged")
      val store = new ChangeQueueStore(repo)
      val job = CleanupJob(
        jobId = s"cleanup-${ch.changeId}",
        changeId = ch.changeId,
        worktreeId = "wt-unmerged",
        worktreePath = wtDir.toAbsolutePath.normalize.toString,
        branch = "feat/unmerged",
        expectedSourceSha = tip,
        status = CleanupStatus.Pending,
        reasonCode = "PENDING_RECLAIM",
        detail = "fixture",
        updatedAt = java.time.Instant.now().toString
      )
      assert(store.saveCleanupJob(job).isRight)

      val cleaned = ChangeAcceptanceEngine.executeCleanup(repo, job.jobId).toOption.get
      assertEquals(cleaned.status, CleanupStatus.SkippedOccupied)
      assertEquals(cleaned.reasonCode, "SOURCE_NOT_MERGED")
      assert(Files.isDirectory(wtDir), "unmerged worktree must be kept")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/unmerged"), 0, "unmerged branch must be kept")
      assert(manualCleanupText(repo).contains("\"reason\":\"SOURCE_NOT_MERGED\""), manualCleanupText(repo))
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)
    finally deleteRecursive(repo)
  }

  // ── 3. 只读/无改动批收口直接回收；dirty / in-flight 不碰 ──

  test("#5455 proof 3: read-only closeout reclaims worktree+branch; dirty and in-flight are kept with manual records") {
    val (repo, baseSha) = initRepo()
    try
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      val wtClean = addWorktree(repo, "wt-ro", "feat/ro", "feat/base")
      writeRegistry(repo, "wt-ro", "feat/ro")
      val chClean = submitChange(repo, "task-ro", "wt-ro", "feat/ro", baseSha, "idem-ro", canonical)

      val wtDirty = addWorktree(repo, "wt-ro-dirty", "feat/ro-dirty", "feat/base")
      Files.writeString(wtDirty.resolve("wip.txt"), "wip\n", StandardCharsets.UTF_8)
      writeRegistry(repo, "wt-ro-dirty", "feat/ro-dirty")
      val chDirty = submitChange(repo, "task-ro-dirty", "wt-ro-dirty", "feat/ro-dirty", baseSha, "idem-ro-dirty", canonical)

      val wtInflight = addWorktree(repo, "wt-ro-merge", "feat/ro-merge", "feat/base")
      writeRegistry(repo, "wt-ro-merge", "feat/ro-merge")
      val chInflight = submitChange(repo, "task-ro-merge", "wt-ro-merge", "feat/ro-merge", baseSha, "idem-ro-merge", canonical)
      val gitDirRaw = git(wtInflight, "rev-parse", "--git-dir")
      val gitDirPath = Path.of(gitDirRaw)
      val gitDir = if gitDirPath.isAbsolute then gitDirPath else wtInflight.resolve(gitDirPath)
      Files.writeString(gitDir.resolve("MERGE_HEAD"), baseSha + "\n", StandardCharsets.UTF_8)

      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assertEquals(report.supersededNoCommits.toSet, Set(chClean.changeId, chDirty.changeId, chInflight.changeId), report.toString)
      assertEquals(report.reclaimedWorktrees, List("wt-ro"), report.toString)
      assert(report.manualCleanup.contains("wt-ro-dirty:DIRTY_WORKTREE"), report.manualCleanup.toString)
      assert(report.manualCleanup.contains("wt-ro-merge:IN_FLIGHT_GIT_OP"), report.manualCleanup.toString)

      assert(!Files.exists(wtClean), "clean no-change worktree must be reclaimed")
      assertNotEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/ro"), 0, "clean no-change branch must be deleted")
      val manual = manualCleanupText(repo)
      assert(manual.contains("\"wt\":\"wt-ro-dirty\"") && manual.contains("\"reason\":\"DIRTY_WORKTREE\""), manual)
      assert(manual.contains("\"wt\":\"wt-ro-merge\"") && manual.contains("\"reason\":\"IN_FLIGHT_GIT_OP\""), manual)
      assert(manual.contains("\"source\":\"closeout\""), manual)

      assert(Files.isDirectory(wtDirty), "dirty no-change worktree must be kept")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/ro-dirty"), 0)
      assert(Files.isDirectory(wtInflight), "in-flight worktree must be kept")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/ro-merge"), 0)

      val reg = new String(Files.readAllBytes(repo.resolve(".stand/registry/wt-ro.json")), StandardCharsets.UTF_8)
      assert(reg.contains("\"closed_no_change\"") || reg.contains("\"state\":\"closed_no_change\""), reg)
    finally deleteRecursive(repo)
  }

  // ── 4. 过期作废意图不占位 ──

  test("#5455 proof 4: aborted land intent releases queue active slot/lease and requeues the change") {
    val (repo, baseSha) = initRepo()
    try
      val wtDir = addWorktree(repo, "wt-intent", "feat/intent", "feat/base")
      val sourceSha = commitFile(wtDir, "feature.txt", "feature work\n", "feature commit")
      val ch = submitChange(repo, "task-intent", "wt-intent", "feat/intent", sourceSha, "idem-intent")
      val store = new ChangeQueueStore(repo)

      val acquired = ChangeAcceptanceEngine.acquireRound(repo, "stand", "refs/heads/feat/base", 60000L, 1000L).toOption.get
      assertEquals(acquired.activeChangeId, Some(ch.changeId))
      assertEquals(acquired.leaseExpiresAtMs, Some(61000L))
      assert(store.saveChange(ch.copy(status = ChangeStatus.Landing, reasonCode = "LANDING", detail = "fixture landing", updatedAt = java.time.Instant.now().toString)).isRight)

      val intent = LandIntent(
        intentId = s"intent-${ch.changeId}-r1-rnd1",
        changeId = ch.changeId,
        revision = 1,
        roundNumber = 1L,
        repoId = ch.repoId,
        targetRef = ch.targetRef,
        expectedBaseSha = baseSha,
        candidateSha = "1111111111111111111111111111111111111111",
        sourceSha = sourceSha,
        sourceBranch = "feat/intent",
        policyVersion = 1,
        approvedCandidateSha = None,
        approvedPolicyVersion = None,
        status = LandIntentStatus.Pending,
        createdAt = java.time.Instant.now().toString,
        updatedAt = java.time.Instant.now().toString
      )
      assert(store.saveLandIntent(intent).isRight)

      val reconciled = ChangeAcceptanceEngine.reconcilePendingIntents(repo)
      assertEquals(reconciled.size, 1)
      assertEquals(reconciled.head.status, LandIntentStatus.Aborted)

      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      val q = store.getQueue(qKey).get
      assertEquals(q.activeChangeId, None, "aborted intent must not keep the active slot")
      assertEquals(q.leaseExpiresAtMs, None, "aborted intent must not keep the lease")
      assert(q.pendingChangeIds.contains(ch.changeId), s"change must be re-queued: ${q.pendingChangeIds}")
      val chAfter = store.getChange(ch.changeId).get
      assertEquals(chAfter.status, ChangeStatus.Ready)
      assertEquals(chAfter.reasonCode, "INTENT_ABORTED_REQUEUED")
    finally deleteRecursive(repo)
  }

  // ── 5. 孤儿登记行（树已不在、无 binding）自动核销 / 保留（#5453 第三轮） ──

  test("#5455 proof 5: orphan registry rows reconciled with safety gates, audited, branches untouched") {
    val (repo, _) = initRepo()
    try
      // merged branches (tip == feat/base)
      git(repo, "branch", "feat/act-merged", "feat/base")
      git(repo, "branch", "feat/bo-merged", "feat/base")
      // unmerged branches: commit on the branch, then remove its worktree (branch remains)
      for (name, branch, file) <- List(
          ("tmp-act-unmerged", "feat/act-unmerged", "u1.txt"),
          ("tmp-bo-unmerged", "feat/bo-unmerged", "u2.txt"),
          ("tmp-act-taskterm", "feat/act-taskterm", "u3.txt")
        )
      do
        val tmp = addWorktree(repo, name, branch, "feat/base")
        commitFile(tmp, file, "unmerged\n", s"commit $file")
        git(repo, "worktree", "remove", "--force", tmp.toString)
      // a row whose tree still exists must never be touched
      addWorktree(repo, "wt-with-tree", "feat/with-tree", "feat/base")

      writeRegistryRow(repo, "wt-m-orphan", "merged", "feat/gone-m")
      writeRegistryRow(repo, "wt-mpc-orphan", "merged_pending_clean", "")
      writeRegistryRow(repo, "wt-cnc-orphan", "closed_no_change", "feat/gone-cnc")
      writeRegistryRow(repo, "wt-act-merged", "active", "feat/act-merged")
      writeRegistryRow(repo, "wt-act-unmerged", "active", "feat/act-unmerged", taskId = "task-no-such-task")
      writeRegistryRow(repo, "wt-act-absent", "active", "feat/never-created")
      writeRegistryRow(repo, "wt-bo-merged", "branch_only", "feat/bo-merged")
      writeRegistryRow(repo, "wt-bo-unmerged", "branch_only", "feat/bo-unmerged")
      writeRegistryRow(repo, "wt-pinned", "merged", "feat/gone-pinned", pinJson = "true", extra = """"pin_reason":"keep"""")
      writeRegistryRow(repo, "wt-bound", "merged", "feat/gone-bound")
      writeRegistryRow(repo, "wt-released-binding", "merged", "feat/gone-released-binding")
      writeRegistryRow(repo, "wt-with-tree", "merged", "feat/with-tree")
      val boundStore = new ChangeQueueStore(repo)
      assert(
        boundStore
          .saveBinding(
            TaskBinding(
              taskId = "task-bound",
              repoId = "stand",
              originDevice = "local",
              workspaceId = "wt-bound",
              worktreePath = None,
              branch = None,
              baseSha = None,
              lifecycle = "active",
              owner = "spec",
              updatedAt = java.time.Instant.now().toString,
              worktreeId = "wt-bound"
            )
          )
          .isRight
      )
      assert(
        boundStore
          .saveBinding(
            TaskBinding(
              taskId = "task-released-binding",
              repoId = "stand",
              originDevice = "local",
              workspaceId = "wt-released-binding",
              worktreePath = None,
              branch = None,
              baseSha = None,
              lifecycle = "completed",
              owner = "spec",
              updatedAt = java.time.Instant.now().toString,
              worktreeId = "wt-released-binding",
              state = "released"
            )
          )
          .isRight
      )

      val report = withTempDataRoot { _ =>
        val ledger = TaskLedgerStore.open()
        val closedId = ledger.createSyncReturningId(title = "orphan reconcile fixture").fold(e => fail(e.message), identity)
        ledger.closeSync(closedId).fold(e => fail(e.message), identity)
        writeRegistryRow(repo, "wt-act-taskterm", "active", "feat/act-taskterm", taskId = s"task-$closedId")
        ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      }

      val expectedReleased = Set(
        "wt-m-orphan",
        "wt-mpc-orphan",
        "wt-cnc-orphan",
        "wt-act-merged",
        "wt-act-absent",
        "wt-act-taskterm",
        "wt-bo-merged",
        "wt-released-binding"
      )
      assertEquals(report.registryReleased.toSet, expectedReleased, report.toString)
      assertEquals(report.registryKept.toSet, Set("wt-act-unmerged", "wt-bo-unmerged"), report.toString)

      def assertReleased(wt: String, reason: String): Unit =
        val txt = registryText(repo, wt).replaceAll("""\s*:\s*""", ":")
        assert(txt.contains("\"state\":\"released\""), s"$wt: $txt")
        assert(txt.contains("\"released_by\":\"registry-reconcile\""), s"$wt: $txt")
        assert(txt.contains(reason), s"$wt missing reason $reason: $txt")
        assert(txt.contains("released_at"), s"$wt missing released_at: $txt")

      assertReleased("wt-m-orphan", "TREE_GONE_STATE_MERGED")
      assertReleased("wt-mpc-orphan", "TREE_GONE_STATE_MERGED_PENDING_CLEAN")
      assertReleased("wt-cnc-orphan", "TREE_GONE_STATE_CLOSED_NO_CHANGE")
      assertReleased("wt-act-merged", "TREE_GONE_BRANCH_MERGED")
      assertReleased("wt-act-absent", "TREE_GONE_BRANCH_ABSENT")
      assertReleased("wt-act-taskterm", "TREE_GONE_TASK_TERMINAL")
      assertReleased("wt-bo-merged", "TREE_GONE_BRANCH_MERGED")
      assertReleased("wt-released-binding", "TREE_GONE_STATE_MERGED")

      // kept rows keep their original state and are not marked released
      assertEquals(registryText(repo, "wt-act-unmerged").contains("released_at"), false, registryText(repo, "wt-act-unmerged"))
      assertEquals(registryText(repo, "wt-bo-unmerged").contains("released_at"), false, registryText(repo, "wt-bo-unmerged"))
      assertEquals(registryText(repo, "wt-pinned").contains("released_at"), false, registryText(repo, "wt-pinned"))
      assertEquals(registryText(repo, "wt-bound").contains("released_at"), false, registryText(repo, "wt-bound"))
      assertEquals(registryText(repo, "wt-with-tree").contains("released_at"), false, registryText(repo, "wt-with-tree"))
      assert(registryText(repo, "wt-with-tree").contains("\"merged\""), registryText(repo, "wt-with-tree"))
      assert(Files.isDirectory(repo.resolve(".stand/worktrees/wt-with-tree")))

      // audit jsonl appended once per release
      val auditFile = repo.resolve(".stand/registry/registry-reconcile-audit.jsonl")
      assert(Files.isRegularFile(auditFile), "audit jsonl must be written")
      val auditLines = new String(Files.readAllBytes(auditFile), StandardCharsets.UTF_8).linesIterator.toList
      assertEquals(auditLines.size, expectedReleased.size, auditLines.mkString("\n"))
      expectedReleased.foreach(wt => assert(auditLines.exists(_.contains(s""""wt":"$wt"""")), s"audit missing $wt"))
      assert(registryText(repo, "wt-released-binding").replaceAll("""\s*:\s*""", ":").contains("\"released_by\":\"registry-reconcile\""))

      // no git ref or branch was touched by reconcile
      for b <- List("feat/act-merged", "feat/bo-merged", "feat/act-unmerged", "feat/bo-unmerged", "feat/act-taskterm")
      do assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", s"refs/heads/$b"), 0, s"branch $b must be kept")
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), git(repo, "rev-parse", "refs/heads/seed"))

      // idempotent: second run releases nothing new
      val second = withTempDataRoot { _ => ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis()) }
      assertEquals(second.registryReleased, Nil, second.toString)
    finally deleteRecursive(repo)
  }

  // ── 6. Windows node_modules 联接壳残留清理（#5453 第三轮） ──

  test("#5455 proof 6: junction node_modules residue removed after worktree removal; external target intact") {
    assume(System.getProperty("os.name", "").toLowerCase.contains("win"), "Windows junction test")
    val (repo, baseSha) = initRepo()
    val extDir = Files.createTempDirectory("wt-junction-ext-")
    try
      Files.createDirectories(repo.resolve(".git/info"))
      val exclude = repo.resolve(".git/info/exclude")
      val cur = if Files.isRegularFile(exclude) then new String(Files.readAllBytes(exclude), StandardCharsets.UTF_8) else ""
      Files.writeString(exclude, cur + "\nnode_modules\n", StandardCharsets.UTF_8)
      Files.writeString(extDir.resolve("marker.txt"), "external dependency content\n", StandardCharsets.UTF_8)

      val wtDir = addWorktree(repo, "wt-junction", "feat/junction", "feat/base")
      val sourceSha = commitFile(wtDir, "feature.txt", "feature work\n", "feature commit")
      val nm = wtDir.resolve("node_modules")
      val mk = new ProcessBuilder("cmd", "/c", "mklink", "/J", nm.toString, extDir.toString).redirectErrorStream(true).start()
      val mkOut = new String(mk.getInputStream.readAllBytes(), StandardCharsets.UTF_8)
      assertEquals(mk.waitFor(), 0, s"mklink /J failed: $mkOut")
      writeRegistry(repo, "wt-junction", "feat/junction")
      val ch = submitChange(repo, "task-junction", "wt-junction", "feat/junction", sourceSha, "idem-junction")

      val notes = DeliveryQueueDriver.runOnce(repo)
      assert(notes.notes.exists(_.startsWith(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertNotEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)

      assert(!Files.exists(wtDir, java.nio.file.LinkOption.NOFOLLOW_LINKS), s"residue shell must be cleaned: $wtDir")
      assert(!worktreeListedPaths(repo).exists(_.endsWith("/.stand/worktrees/wt-junction")), worktreeListedPaths(repo).toString)
      assertNotEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/junction"), 0, "merged branch must be deleted")
      assertEquals(Files.readString(extDir.resolve("marker.txt"), StandardCharsets.UTF_8), "external dependency content\n", "junction target must be untouched")
      assertEquals(manualCleanupText(repo), "")
    finally
      deleteRecursive(repo)
      deleteRecursive(extDir)
  }

  // ── 7. 观察模式：只写审计，不动树/分支/登记表 ──

  test("#5455 proof 7: observe mode records would-do audit only; trees, branches, registry and jobs untouched") {
    val (repo, baseSha) = initRepo()
    try
      Files.writeString(repo.resolve(".stand/wt-auto-recycle.json"), """{"observe":true}""", StandardCharsets.UTF_8)
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)

      // orphan registry row candidate for reconcile
      writeRegistryRow(repo, "wt-orphan-obs", "merged", "feat/gone-obs")
      val orphanBefore = registryText(repo, "wt-orphan-obs")

      // read-only closeout candidate: worktree + branch at feat/base, ahead<=0
      val wtRo = addWorktree(repo, "wt-ro-obs", "feat/ro-obs", "feat/base")
      writeRegistry(repo, "wt-ro-obs", "feat/ro-obs")
      val roRegBefore = registryText(repo, "wt-ro-obs")
      val chRo = submitChange(repo, "task-ro-obs", "wt-ro-obs", "feat/ro-obs", baseSha, "idem-ro-obs", canonical)
      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assert(report.supersededNoCommits.contains(chRo.changeId), report.toString)
      assertEquals(report.reclaimedWorktrees, Nil, report.toString)
      assertEquals(report.registryReleased, Nil, report.toString)
      assert(report.registryKept.contains("wt-orphan-obs"), report.toString)
      assert(Files.isDirectory(wtRo), "observe must keep the worktree")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/ro-obs"), 0, "observe must keep the branch")
      assertEquals(registryText(repo, "wt-orphan-obs"), orphanBefore, "registry row untouched")
      assertEquals(registryText(repo, "wt-ro-obs"), roRegBefore, "registry row untouched")
      assert(!Files.isRegularFile(repo.resolve(".stand/registry/registry-reconcile-audit.jsonl")), "no reconcile audit in observe")
      assertEquals(manualCleanupText(repo), "", "observe must not write manual cleanup for clean candidates")

      val entries1 = observeAuditLines(repo)
      assert(
        entries1.exists(l =>
          l.contains("\"action\":\"would_release_registry_row\"") && l.contains("\"wt\":\"wt-orphan-obs\"") &&
            l.contains("\"reason\":\"TREE_GONE_STATE_MERGED\"")
        ),
        entries1.mkString("\n")
      )
      assert(
        entries1.exists(l =>
          l.contains("\"source\":\"ChangeAcceptanceEngine.reclaimNoChangeWorktree\"") &&
            l.contains("\"action\":\"would_reclaim_worktree_and_branch\"") && l.contains("\"wt\":\"wt-ro-obs\"")
        ),
        entries1.mkString("\n")
      )
      assert(entries1.forall(_.contains("\"mode\":\"observe\"")), entries1.mkString("\n"))

      // executeCleanup observe: job passes every gate, nothing removed, job status unchanged
      val wtExec = addWorktree(repo, "wt-exec-obs", "feat/exec-obs", "feat/base")
      writeRegistry(repo, "wt-exec-obs", "feat/exec-obs")
      val execRegBefore = registryText(repo, "wt-exec-obs")
      val chExec = submitChange(repo, "task-exec-obs", "wt-exec-obs", "feat/exec-obs", baseSha, "idem-exec-obs", canonical)
      val store = new ChangeQueueStore(repo)
      val job = CleanupJob(
        jobId = s"cleanup-${chExec.changeId}",
        changeId = chExec.changeId,
        worktreeId = "wt-exec-obs",
        worktreePath = wtExec.toAbsolutePath.normalize.toString,
        branch = "feat/exec-obs",
        expectedSourceSha = baseSha,
        status = CleanupStatus.Pending,
        reasonCode = "PENDING_RECLAIM",
        detail = "fixture",
        updatedAt = java.time.Instant.now().toString
      )
      assert(store.saveCleanupJob(job).isRight)
      val returned = ChangeAcceptanceEngine.executeCleanup(repo, job.jobId).toOption.get
      assertEquals(returned.status, CleanupStatus.Pending, "observe must not advance the cleanup job")
      assertEquals(store.getCleanupJob(job.jobId).map(_.status), Some(CleanupStatus.Pending))
      assert(Files.isDirectory(wtExec), "observe must keep worktree")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/exec-obs"), 0, "observe must keep branch")
      assertEquals(registryText(repo, "wt-exec-obs"), execRegBefore)
      val entries2 = observeAuditLines(repo)
      assert(
        entries2.exists(l =>
          l.contains("\"source\":\"executeCleanup\"") &&
            l.contains("\"action\":\"would_reclaim_worktree_and_branch\"") && l.contains("\"wt\":\"wt-exec-obs\"")
        ),
        entries2.mkString("\n")
      )

      // sysprop switch also enables observe even after the config file is gone
      Files.delete(repo.resolve(".stand/wt-auto-recycle.json"))
      System.setProperty("stand.wt.observe", "true")
      try
        val report2 = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
        assertEquals(report2.registryReleased, Nil, report2.toString)
        assert(Files.isDirectory(wtRo))
        assertEquals(registryText(repo, "wt-orphan-obs"), orphanBefore)
        assert(observeAuditLines(repo).size > entries2.size, "sysprop observe must append would-do records")
      finally System.clearProperty("stand.wt.observe")
    finally deleteRecursive(repo)
  }

  // ── 8. 分支漂移闸：声明分支与树实际检出分支不一致 ──

  test("#5455 proof 8: branch drift mismatch keeps worktree+branch and writes manual cleanup") {
    val (repo, baseSha) = initRepo()
    try
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      val wtDrift = addWorktree(repo, "wt-drift-obs", "feat/drift-actual", "feat/base")
      writeRegistry(repo, "wt-drift-obs", "feat/drift-actual")
      val regBefore = registryText(repo, "wt-drift-obs")
      val ch = submitChange(repo, "task-drift-obs", "wt-drift-obs", "feat/drift-declared", baseSha, "idem-drift-obs", canonical)

      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assert(report.supersededNoCommits.contains(ch.changeId), report.toString)
      assertEquals(report.reclaimedWorktrees, Nil, report.toString)
      assert(report.manualCleanup.contains("wt-drift-obs:BRANCH_DRIFT_MISMATCH"), report.manualCleanup.toString)
      assert(Files.isDirectory(wtDrift), "drifted worktree must be kept")
      assertEquals(gitCode(repo, "show-ref", "--verify", "--quiet", "refs/heads/feat/drift-actual"), 0, "actual branch must be kept")
      assertEquals(registryText(repo, "wt-drift-obs"), regBefore, "registry row untouched")
      val manual = manualCleanupText(repo)
      assert(manual.contains("\"wt\":\"wt-drift-obs\"") && manual.contains("\"reason\":\"BRANCH_DRIFT_MISMATCH\""), manual)
      assert(manual.contains("\"source\":\"closeout\""), manual)
    finally deleteRecursive(repo)
  }
