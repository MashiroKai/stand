package nebflow.core.project

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import munit.FunSuite
import nebflow.core.project.ChangeQueueModels.*
import org.slf4j.LoggerFactory

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.time.Instant
import java.util.Comparator
import scala.jdk.CollectionConverters.*

/** 合并队列「收口与报警」批回归（task 5336-M1）：临时 git 仓夹具，不依赖真实账本。 */
class ChangeQueueCloseoutSpec extends FunSuite:

  private def runGit(dir: Path, args: String*): String =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args.toList)*).redirectErrorStream(true).start()
    val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    val code = proc.waitFor()
    assertEquals(code, 0, s"git ${args.mkString(" ")} failed in $dir: $out")
    out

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

  /** 临时仓库：初始提交 → feat/base；夹具只用本地 ref，无远端写。 */
  private def initRepo(name: String): (Path, String) =
    val repo = Files.createTempDirectory(s"stand-cq-closeout-$name-")
    runGit(repo, "init")
    runGit(repo, "config", "user.name", "Stand Test")
    runGit(repo, "config", "user.email", "stand@test.local")
    Files.writeString(repo.resolve("README.md"), "base\n", StandardCharsets.UTF_8)
    runGit(repo, "add", "README.md")
    runGit(repo, "commit", "-m", "initial")
    runGit(repo, "branch", "-M", "feat/base")
    val baseSha = runGit(repo, "rev-parse", "HEAD")
    (repo, baseSha)

  private def commitFile(repo: Path, name: String, content: String, message: String): String =
    Files.writeString(repo.resolve(name), content, StandardCharsets.UTF_8)
    runGit(repo, "add", name)
    runGit(repo, "commit", "-m", message)
    runGit(repo, "rev-parse", "HEAD")

  private def enqueueChange(
    store: ChangeQueueStore,
    repoId: String,
    targetRef: String,
    changeId: String,
    taskId: String,
    branch: String,
    sha: String,
    submittedAt: String,
    status: ChangeStatus = ChangeStatus.Queued
  ): Unit =
    val fullTarget = ChangeAcceptanceEngine.normalizeFullRef(targetRef)
    val change = ChangeRequest(
      changeId = changeId,
      repoId = repoId,
      targetRef = fullTarget,
      taskId = taskId,
      worktreeId = s"wt-$changeId",
      project = "stand",
      currentRevision = 1,
      revisions = List(
        ChangeRevision(
          revision = 1,
          idempotencyKey = s"idem-$changeId",
          specId = s"SPEC-$changeId",
          constraints = Nil,
          sourceBranch = branch,
          sourceSha = sha,
          originDevice = "local",
          submittedAt = submittedAt,
          note = Some(s"fixture $changeId"),
          specRefs = Nil,
          submittedBy = "test"
        )
      ),
      status = status,
      reasonCode = "QUEUED",
      detail = "enqueued by fixture",
      updatedAt = submittedAt
    )
    store.saveChange(change) match
      case Left(err) => fail(s"saveChange failed: $err")
      case Right(_) => ()
    val qKey = ChangeAcceptanceEngine.queueKeyFor(repoId, fullTarget)
    val queue = store.getQueue(qKey).getOrElse(
      TargetQueue(qKey, repoId, fullTarget, None, None, None, None, Nil)
    )
    if !queue.pendingChangeIds.contains(changeId) then
      store.saveQueue(queue.copy(pendingChangeIds = queue.pendingChangeIds :+ changeId)) match
        case Left(err) => fail(s"saveQueue failed: $err")
        case Right(_) => ()

  test("已合入收口分类：7 条手工合入最新头 → landed（记 merge SHA，不伪造门检/receipt），16 条中间版本 → superseded") {
    val (repo, baseSha) = initRepo("merged")
    try
      val store = new ChangeQueueStore(repo)
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      val now = Instant.now().toString
      val earlierCounts = List(4, 3, 3, 2, 2, 1, 1)
      var intermediateIds = List.empty[String]
      var latestExpected = List.empty[(String, String)]

      for case (earlierCount, bi) <- earlierCounts.zipWithIndex do
        val branch = s"feat/merged-$bi"
        runGit(repo, "checkout", "-b", branch, baseSha)
        for j <- 0 until earlierCount do
          val sha = commitFile(repo, s"file-$bi-$j.txt", s"v$j\n", s"$branch step $j")
          val cid = s"chg-int-$bi-$j"
          enqueueChange(store, canonical, "feat/base", cid, s"task-int-$bi-$j", branch, sha, now)
          intermediateIds = intermediateIds :+ cid
        val latestSha = commitFile(repo, s"file-$bi-final.txt", "final\n", s"$branch final")
        val latestId = s"chg-latest-$bi"
        enqueueChange(store, canonical, "feat/base", latestId, s"task-latest-$bi", branch, latestSha, now)
        runGit(repo, "checkout", "feat/base")
        runGit(repo, "merge", "--no-ff", "--no-edit", branch)
        val mergeSha = runGit(repo, "rev-parse", "HEAD")
        latestExpected = latestExpected :+ (latestId, mergeSha)

      val targetBefore = runGit(repo, "rev-parse", "refs/heads/feat/base")
      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assertEquals(report.landedManual.size, 7, report.toString)
      assertEquals(report.supersededByNewer.size, 16, report.toString)
      assertEquals(report.supersededNoCommits, Nil)
      assertEquals(report.supersededExpired, Nil)
      assertEquals(report.skipped, Nil)

      for (id, mergeSha) <- latestExpected do
        val ch = store.getChange(id).getOrElse(fail(s"missing $id"))
        assertEquals(ch.status, ChangeStatus.Landed, id)
        assertEquals(ch.reasonCode, "LANDED_MANUAL_MERGE", id)
        val ev = ch.closeout.getOrElse(fail(s"missing closeout evidence for $id"))
        assertEquals(ev.kind, "manual_merge", id)
        assertEquals(ev.manualMergeSha, Some(mergeSha), id)
        assertEquals(ev.gateResult, None, id)
        assertEquals(ev.receiptId, None, id)
        assert(ch.detail.contains(mergeSha), s"detail must name manual merge commit $mergeSha: ${ch.detail}")
        assert(ChangeAcceptanceEngine.statusOf(repo, id).flatMap(_.closeout).isDefined)

      for id <- intermediateIds do
        val ch = store.getChange(id).getOrElse(fail(s"missing $id"))
        assertEquals(ch.status, ChangeStatus.Superseded, id)
        assertEquals(ch.reasonCode, "SUPERSEDED_BY_NEWER_COMMIT", id)
        val ev = ch.closeout.getOrElse(fail(s"missing closeout evidence for $id"))
        assertEquals(ev.kind, "superseded_by_newer_commit", id)
        assert(ev.successorSha.exists(_.nonEmpty), s"$id must name successor commit")

      assertEquals(store.listReceipts(), Nil, "closeout must not synthesize receipts")
      assertEquals(store.listPendingLandIntents(), Nil, "closeout must not create land intents")
      assertEquals(runGit(repo, "rev-parse", "refs/heads/feat/base"), targetBefore, "closeout must not move git refs")
      val q = store.getQueue(ChangeAcceptanceEngine.queueKeyFor(canonical, "feat/base")).get
      assertEquals(q.pendingChangeIds, Nil, "closed entries must leave the pending queue")

      val again = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assertEquals(again.landedManual, Nil)
      assertEquals(again.supersededByNewer, Nil)
      assertEquals(again.normalizedQueues, 0)
      assertEquals(again.normalizedChanges, 0)
    finally deleteRecursive(repo)
  }

  test("已合入收口：头提交非祖先但 merge-tree 结果树等于目标线树 → landed（merge_tree_equal）") {
    val (repo, baseSha) = initRepo("merge-tree")
    try
      val store = new ChangeQueueStore(repo)
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      runGit(repo, "checkout", "feat/base")
      commitFile(repo, "target.txt", "target\n", "target advance")
      val emptyCommit = runGit(repo, "commit-tree", s"$baseSha^{tree}", "-p", baseSha, "-m", "empty branch commit")
      runGit(repo, "branch", "feat/empty-branch", emptyCommit)
      enqueueChange(
        store,
        canonical,
        "feat/base",
        "chg-tree",
        "task-tree",
        "feat/empty-branch",
        emptyCommit,
        Instant.now().toString
      )

      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo)
      assertEquals(report.landedManual, List("chg-tree"))
      val ch = store.getChange("chg-tree").get
      assertEquals(ch.status, ChangeStatus.Landed)
      assertEquals(ch.reasonCode, "LANDED_MANUAL_MERGE")
      val ev = ch.closeout.get
      assertEquals(ev.kind, "merge_tree_equal")
      assertEquals(ev.manualMergeSha, None)
      assertEquals(ev.gateResult, None)
      assertEquals(ev.receiptId, None)
    finally deleteRecursive(repo)
  }

  test("只读/无改动批自动收口：源分支相对目标线 ahead<=0 → superseded（可见终态，不挂排队）") {
    val (repo, baseSha) = initRepo("noop")
    try
      val store = new ChangeQueueStore(repo)
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      runGit(repo, "checkout", "feat/base")
      commitFile(repo, "target.txt", "target\n", "target advance")

      // 分支停在派发基线、无新提交；绑定 baseSha 指明这是无改动批
      runGit(repo, "branch", "feat/noop-head", baseSha)
      ChangeAcceptanceEngine.bindTask(
        store,
        "task-noop-head",
        canonical,
        "local",
        "wt-noop-head",
        None,
        Some("feat/noop-head"),
        Some(baseSha),
        "active",
        "test"
      ) match
        case Left(err) => fail(s"bindTask failed: $err")
        case Right(_) => ()
      enqueueChange(store, canonical, "feat/base", "chg-noop-head", "task-noop-head", "feat/noop-head", baseSha, Instant.now().toString)

      // 记录头不是目标祖先，但源分支 ref 已停回目标祖先（ahead=0）
      runGit(repo, "checkout", "-b", "feat/noop-reset", baseSha)
      val dangling = commitFile(repo, "dangle.txt", "dangle\n", "dangle commit")
      runGit(repo, "checkout", "feat/base")
      runGit(repo, "branch", "-f", "feat/noop-reset", baseSha)
      enqueueChange(store, canonical, "feat/base", "chg-noop-reset", "task-noop-reset", "feat/noop-reset", dangling, Instant.now().toString)

      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assertEquals(report.supersededNoCommits.toSet, Set("chg-noop-head", "chg-noop-reset"), report.toString)
      assertEquals(report.landedManual, Nil)
      for id <- List("chg-noop-head", "chg-noop-reset") do
        val ch = store.getChange(id).get
        assertEquals(ch.status, ChangeStatus.Superseded, id)
        assertEquals(ch.reasonCode, "NO_COMMITS_AHEAD", id)
        assertEquals(ch.closeout.map(_.kind), Some("no_commits_ahead"), id)
      val q = store.getQueue(ChangeAcceptanceEngine.queueKeyFor(canonical, "feat/base")).get
      assertEquals(q.pendingChangeIds, Nil)
    finally deleteRecursive(repo)
  }

  test("过期作废与租约 TTL 消费：queueExpiryHours 配置生效，过期租约释放槽位但条目保留") {
    val (repo, baseSha) = initRepo("expiry")
    try
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      Files.createDirectories(repo.resolve(".stand"))
      Files.writeString(
        repo.resolve(".stand/branch-policy.json"),
        """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base","queueExpiryHours":1}""",
        StandardCharsets.UTF_8
      )
      val store = new ChangeQueueStore(repo)
      val staleAt = Instant.now().minusSeconds(7200).toString
      runGit(repo, "checkout", "-b", "feat/stale", baseSha)
      val staleSha = commitFile(repo, "stale.txt", "stale\n", "stale commit")
      runGit(repo, "checkout", "feat/base")
      enqueueChange(store, canonical, "feat/base", "chg-stale", "task-stale", "feat/stale", staleSha, staleAt)

      runGit(repo, "checkout", "-b", "feat/leased", baseSha)
      val leasedSha = commitFile(repo, "leased.txt", "leased\n", "leased commit")
      runGit(repo, "checkout", "feat/base")
      enqueueChange(store, canonical, "feat/base", "chg-leased", "task-leased", "feat/leased", leasedSha, Instant.now().toString)
      val qKey = ChangeAcceptanceEngine.queueKeyFor(canonical, "feat/base")
      val qBefore = store.getQueue(qKey).get
      store.saveQueue(
        qBefore.copy(
          activeRound = Some(1L),
          activeChangeId = Some("chg-leased"),
          activeRevision = Some(1),
          leaseExpiresAtMs = Some(1000L)
        )
      )

      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assertEquals(report.supersededExpired, List("chg-stale"), report.toString)
      assertEquals(report.leasesReleased, 1, report.toString)
      val staleCh = store.getChange("chg-stale").get
      assertEquals(staleCh.status, ChangeStatus.Superseded)
      assertEquals(staleCh.reasonCode, "QUEUE_EXPIRED")
      assertEquals(staleCh.closeout.map(_.kind), Some("queue_expired"))
      val leasedCh = store.getChange("chg-leased").get
      assertEquals(leasedCh.status, ChangeStatus.Queued, "un-expired pending entry stays queued")
      val qAfter = store.getQueue(qKey).get
      assertEquals(qAfter.activeChangeId, None)
      assertEquals(qAfter.leaseExpiresAtMs, None)
      assert(qAfter.pendingChangeIds.contains("chg-leased"))
      assert(!qAfter.pendingChangeIds.contains("chg-stale"))

      // 租约 TTL 再被消费：acquireRound 发租约，过期后对账释放槽位并保留条目
      val r1 = ChangeAcceptanceEngine.acquireRound(repo, canonical, "refs/heads/feat/base", 1000L, 1000L).toOption.get
      assertEquals(r1.activeChangeId, Some("chg-leased"))
      val report2 = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, 3000L)
      assertEquals(report2.leasesReleased, 1, report2.toString)
      val qAfter2 = store.getQueue(qKey).get
      assertEquals(qAfter2.activeChangeId, None)
      assertEquals(qAfter2.leaseExpiresAtMs, None)
      assert(qAfter2.pendingChangeIds.contains("chg-leased"))

      val defaults = DeliveryMergeCoordinator.BranchPolicy(integrationLine = "main")
      assertEquals(defaults.queueExpiryHours, 168, "default 7d aligns with design.md §6 / stand-wt.py TTL")
      assertEquals(defaults.leaseTtlMinutes, 30, "default 30m per design.md §4.3 ruling 8")
    finally deleteRecursive(repo)
  }

  test("repoId / queueKey 归一：origin URL key 与本地路径 key 合并到一个 key，可重入幂等且不动 git") {
    val (repo, baseSha) = initRepo("normalize")
    try
      val originUrl = "https://example.test/stand.git"
      runGit(repo, "remote", "add", "origin", originUrl)
      val store = new ChangeQueueStore(repo)
      val canonical = ChangeAcceptanceEngine.canonicalRepoId(repo)
      val now = Instant.now().toString
      val dummyUrlSha = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
      val dummyLocalSha = "feedfacefeedfacefeedfacefeedfacefeedface"
      val dummyAltSha = "cafebabecafebabecafebabecafebabecafebabe"

      enqueueChange(store, originUrl, "feat/base", "chg-url", "task-url", "feat/none-url", dummyUrlSha, now)
      enqueueChange(store, canonical, "refs/heads/feat/base", "chg-local", "task-local", "feat/none-local", dummyLocalSha, now)
      val altRepoId = repo.toAbsolutePath.normalize.toString
      val hasAltAlias = altRepoId != canonical
      if hasAltAlias then
        enqueueChange(store, altRepoId, "refs/heads/feat/base", "chg-alt", "task-alt", "feat/none-alt", dummyAltSha, now)

      val targetBefore = runGit(repo, "rev-parse", "refs/heads/feat/base")
      val report = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assert(report.normalizedQueues >= (if hasAltAlias then 2 else 1), report.toString)
      assert(report.normalizedChanges >= 1, report.toString)
      assertEquals(store.listQueues().size, 1)
      val qKey = ChangeAcceptanceEngine.queueKeyFor(canonical, "feat/base")
      val merged = store.getQueue(qKey).getOrElse(fail("canonical queue missing"))
      assertEquals(merged.queueKey, qKey)
      assertEquals(merged.repoId, canonical)
      assert(merged.pendingChangeIds.contains("chg-url"))
      assert(merged.pendingChangeIds.contains("chg-local"))
      if hasAltAlias then assert(merged.pendingChangeIds.contains("chg-alt"))
      assertEquals(store.getChange("chg-url").get.repoId, canonical)
      assertEquals(runGit(repo, "rev-parse", "refs/heads/feat/base"), targetBefore, "ledger normalization must not touch git")

      val pendingBefore = merged.pendingChangeIds
      val again = ChangeAcceptanceEngine.reconcileQueuedChanges(repo, System.currentTimeMillis())
      assertEquals(again.normalizedQueues, 0)
      assertEquals(again.normalizedChanges, 0)
      assertEquals(store.listQueues().size, 1)
      assertEquals(store.getQueue(qKey).get.pendingChangeIds, pendingBefore)
      assertEquals(runGit(repo, "rev-parse", "refs/heads/feat/base"), targetBefore)

      // 新入队也直接归一到规范路径 key
      val ack = ChangeAcceptanceEngine
        .submitChange(
          repo,
          ChangeAcceptanceEngine.SubmitInput(
            repoId = originUrl,
            project = "stand",
            taskId = "task-submit",
            worktreeId = "wt-submit",
            originDevice = "local",
            workspaceId = repo.toString,
            targetRef = "refs/heads/feat/base",
            sourceBranch = "feat/none-submit",
            sourceSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            specId = "SPEC-SUBMIT",
            constraints = Nil,
            idempotencyKey = "idem-submit"
          )
        )
        .toOption
        .getOrElse(fail("submitChange failed"))
      assertEquals(ack.change.repoId, canonical)
      assert(store.getQueue(qKey).get.pendingChangeIds.contains(ack.change.changeId))
    finally deleteRecursive(repo)
  }

  test("策略文件缺失：WARN 日志写清两个路径 + delivery-config 数据带 policyFileMissing 标记") {
    val (repo, _) = initRepo("policy-missing")
    val loggerNames = List("stand.delivery.merge", "stand.delivery.config", "stand.change.acceptance")
    val loggers = loggerNames.map(LoggerFactory.getLogger(_).asInstanceOf[LogbackLogger])
    val appender = new ListAppender[ILoggingEvent]
    loggers.headOption.foreach { lb =>
      appender.setContext(lb.getLoggerContext)
      appender.start()
      loggers.foreach(_.addAppender(appender))
    }
    try
      val policyRes = DeliveryMergeCoordinator.resolvePolicy(repo, None)
      assert(policyRes.isRight, s"missing policy falls back to defaults, got $policyRes")
      assertEquals(policyRes.toOption.get.integrationLine, "main")

      val cfg = DeliveryConfigStore.read(repo).toOption.getOrElse(fail("DeliveryConfigStore.read failed"))
      assertEquals(cfg.fileExists, false)
      assertEquals(cfg.policyFileMissing, true)
      assertEquals(cfg.policySearchedPaths.size, 2)
      assert(cfg.policySearchedPaths.exists(_.contains(".stand")), cfg.policySearchedPaths.toString)
      assert(cfg.policySearchedPaths.exists(_.contains(".nebflow")), cfg.policySearchedPaths.toString)

      val seat = ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = "task-missing", delegateId = "delegate-missing", originDevice = "local", owner = "stand")
      assert(seat.isRight, s"ensureWorkspace failed: $seat")
      assertEquals(seat.toOption.get.mode, "A")

      val warnings = appender.list.asScala.filter(_.getLevel == Level.WARN).map(_.getFormattedMessage).toList
      assertEquals(warnings.size, 3, warnings.mkString("\n"))
      val joined = warnings.mkString("\n")
      cfg.policySearchedPaths.foreach { p =>
        assert(joined.contains(p), s"WARN must name searched path $p:\n$joined")
      }
      assert(warnings.count(_.contains("branch-policy.json")) == 3, joined)
    finally
      loggers.foreach(_.detachAppender(appender))
      appender.stop()
      deleteRecursive(repo)
  }
