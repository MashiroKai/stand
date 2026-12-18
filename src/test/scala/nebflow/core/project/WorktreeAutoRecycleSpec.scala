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
 *  4. 过期作废的 LandIntent 释放队列槽位（不再占位）。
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
