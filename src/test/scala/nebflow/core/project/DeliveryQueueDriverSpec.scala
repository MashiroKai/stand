// scalafix:off DisableSyntax.return
package nebflow.core.project

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.delegate.DelegateRegistry
import nebflow.core.project.ChangeQueueModels.*
import nebflow.core.project.DeliveryMergeCoordinator.BranchPolicy
import nebflow.core.project.DeliveryQueueDriver.*

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.Comparator
import java.util.concurrent.atomic.AtomicInteger

/**
 * #5336-M2 队列驱动接线回归 guard（临时 git 仓库夹具）：
 *  1. 驱动接线：入队 → acquireRound → 合并结果门检 → landCandidate → 落线 → 清队列；
 *  2. 漂移作废重测：门检期间目标线推进 ⇒ 候选作废，基于新 tip 重测落线；
 *  3. 串行：租约持有期间不取第二个 round；两入队一次只落一个 head；
 *  4. A 模式弹卡：预检绿出作者卡，作者确认后落线；预检红不出卡；
 *  5. 受保护目标永不自动合（B 模式也要作者卡）；
 *  6. Left 不被吞：完成入队失败落可见记录（原因码）；A 模式回报锚点可入队；
 *  7. 祖先保护：源分支头已是目标线祖先 ⇒ 不落、交给收口；
 *  8. 门检缺失显式 GATE_NOT_CONFIGURED；建议 branch-policy 解码/语义。
 */
class DeliveryQueueDriverSpec extends FunSuite:

  private val ModeBPolicy =
    """{"version":1,"mode":"B","integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"acceptCheck":"echo gate-ok"}"""
  private val ModeAPolicy =
    """{"version":1,"mode":"A","integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"acceptCheck":"echo gate-ok"}"""

  private def git(dir: Path, args: String*): String =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args)*).redirectErrorStream(true).start()
    val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    assertEquals(proc.waitFor(), 0, s"git ${args.mkString(" ")} failed in $dir: $out")
    out

  private def gitResult(dir: Path, args: String*): (Int, String) =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args)*).redirectErrorStream(true).start()
    val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    (proc.waitFor(), out)

  private def deleteRecursive(p: Path): Unit =
    if Files.exists(p) then
      val stream = Files.walk(p)
      try
        stream
          .sorted(Comparator.reverseOrder())
          .forEach { path =>
            scala.util.Try {
              path.toFile.setWritable(true)
              Files.deleteIfExists(path)
            }
            ()
          }
      finally stream.close()

  /**
   * 临时仓：主检出停在 `seed`（不占目标线）；目标线 `baseBranch` 指向 policy 提交后的 tip；
   * 源分支 `sourceBranch` 在 `.stand/worktrees/wt-1` 里领先一个 feature 提交。
   */
  private def initRepo(
    policyJson: String,
    baseBranch: String = "feat/base",
    sourceBranch: String = "feat/demo",
    wtName: String = "wt-1",
    withSource: Boolean = true
  ): (Path, String, String, Path) =
    val repo = Files.createTempDirectory("dq-driver-spec-")
    git(repo, "init", "-b", "seed")
    git(repo, "config", "user.email", "spec@stand.local")
    git(repo, "config", "user.name", "Stand Spec")
    Files.writeString(repo.resolve("README.md"), "init\n", StandardCharsets.UTF_8)
    Files.createDirectories(repo.resolve(".stand"))
    Files.writeString(repo.resolve(".stand/branch-policy.json"), policyJson, StandardCharsets.UTF_8)
    git(repo, "add", ".")
    git(repo, "commit", "-m", "init")
    if baseBranch != "seed" then git(repo, "branch", baseBranch)
    val baseSha = git(repo, "rev-parse", s"refs/heads/$baseBranch")
    val wtDir = repo.resolve(".stand/worktrees").resolve(wtName)
    var sourceSha = baseSha
    if withSource then
      Files.createDirectories(wtDir.getParent)
      git(repo, "worktree", "add", "-b", sourceBranch, wtDir.toString, baseBranch)
      Files.writeString(wtDir.resolve("feature.txt"), "feature work\n", StandardCharsets.UTF_8)
      git(wtDir, "add", "feature.txt")
      git(wtDir, "commit", "-m", "feature commit")
      sourceSha = git(repo, "rev-parse", s"refs/heads/$sourceBranch")
    (repo, baseSha, sourceSha, wtDir)

  private def submit(
    ws: Path,
    sourceSha: String,
    target: String = "feat/base",
    sourceBranch: String = "feat/demo",
    taskId: String = "task-1",
    worktreeId: String = "wt-1",
    repoId: String = "stand"
  ): ChangeRequest =
    ChangeAcceptanceEngine
      .submitChange(
        ws,
        ChangeAcceptanceEngine.SubmitInput(
          repoId = repoId,
          project = "stand",
          taskId = taskId,
          worktreeId = worktreeId,
          originDevice = "local",
          workspaceId = worktreeId,
          targetRef = target,
          sourceBranch = sourceBranch,
          sourceSha = sourceSha,
          specId = s"TASK-$taskId",
          constraints = Nil,
          idempotencyKey = s"idem-$taskId-$sourceBranch-$sourceSha"
        )
      )
      .fold(err => fail(s"submit failed: $err"), _.change)

  private final class CapturingSink extends MergeCardSink:
    val requests = scala.collection.mutable.ListBuffer[MergeCardRequest]()
    def requestAuthorConfirmation(req: MergeCardRequest): Either[String, String] =
      requests += req
      Right(s"req-${requests.size}")

  private def twoParents(repo: Path, ref: String): List[String] =
    git(repo, "rev-list", "--parents", "-n", "1", ref).split("\\s+").toList.tail

  // ── 1. 驱动接线 ────────────────────────────────────────────────────────

  test("wiring: enqueue -> acquireRound -> gate on merge result -> landCandidate -> landed + queue cleared") {
    val (repo, baseSha, sourceSha, wtDir) = initRepo(ModeBPolicy)
    try
      val ch = submit(repo, sourceSha)
      val notes = DeliveryQueueDriver.runOnce(repo)
      assert(notes.notes.exists(_.startsWith(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))

      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.Landed))
      assertEquals(store.getChange(ch.changeId).map(_.reasonCode), Some("LANDED"))
      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      val q = store.getQueue(qKey).get
      assert(!q.pendingChangeIds.contains(ch.changeId), s"queue should be cleared: ${q.pendingChangeIds}")
      assertEquals(q.activeChangeId, None)
      assertEquals(q.leaseExpiresAtMs, None)

      val targetSha = git(repo, "rev-parse", "refs/heads/feat/base")
      assertNotEquals(targetSha, baseSha)
      val parents = twoParents(repo, "refs/heads/feat/base")
      assertEquals(parents.head, baseSha)
      assertEquals(parents(1), sourceSha)

      val receipts = store.listReceipts().filter(_.changeId == ch.changeId)
      assertEquals(receipts.size, 1)
      assertEquals(receipts.head.acceptedBy, "engine-auto")
      assertEquals(receipts.head.targetBaseSha, baseSha)
      assertEquals(receipts.head.candidateSha, targetSha)
      assertEquals(store.listAttempts(ch.changeId), Nil, "successful round should not record a failed attempt")
      // merged worktree cleaned up after landing
      assert(!Files.exists(wtDir), s"merged worktree should be reclaimed: $wtDir")
    finally deleteRecursive(repo)
  }

  // ── 2. 漂移作废重测 ────────────────────────────────────────────────────

  test("drift retest: target moved during gate invalidates candidate and retests against new tip") {
    val (repo, baseSha, sourceSha, _) = initRepo(ModeBPolicy)
    try
      // prepare a future target tip (descendant of baseSha) that the gate will advance to
      val advWt = repo.resolve(".stand/worktrees/advance")
      git(repo, "worktree", "add", "-b", "advance", advWt.toString, "feat/base")
      Files.writeString(advWt.resolve("advance.txt"), "advanced\n", StandardCharsets.UTF_8)
      git(advWt, "add", "advance.txt")
      git(advWt, "commit", "-m", "advance target")
      val advancedSha = git(repo, "rev-parse", "refs/heads/advance")
      git(repo, "worktree", "remove", "--force", advWt.toString)

      val ch = submit(repo, sourceSha)
      val calls = new AtomicInteger(0)
      val driftingGate = new GateRunner:
        def run(dir: Path, command: String): (Int, String) =
          if calls.getAndIncrement() == 0 then
            git(repo, "update-ref", "refs/heads/feat/base", advancedSha)
            (0, "gate-ok")
          else (0, "gate-ok")

      val notes = DeliveryQueueDriver.runOnce(repo, gateRunner = driftingGate)
      assert(notes.notes.exists(_.startsWith(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assert(calls.get() >= 2, s"driver must retest after drift, gate calls=${calls.get()}")

      val store = new ChangeQueueStore(repo)
      val targetSha = git(repo, "rev-parse", "refs/heads/feat/base")
      val parents = twoParents(repo, "refs/heads/feat/base")
      assertEquals(parents.head, advancedSha, "retested candidate must be based on the advanced tip")
      assertEquals(parents(1), sourceSha)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.Landed))
      val receipt = store.listReceipts().find(_.changeId == ch.changeId).get
      assertEquals(receipt.targetBaseSha, advancedSha)
      assertEquals(receipt.candidateSha, targetSha)
      assert(
        store.listAttempts(ch.changeId).exists(a => a.reasonCode == "TARGET_DRIFT" && a.outcome == "retest"),
        s"drift attempt should be recorded: ${store.listAttempts(ch.changeId)}"
      )
      assertNotEquals(targetSha, baseSha)
    finally deleteRecursive(repo)
  }

  // ── 3. 串行 ────────────────────────────────────────────────────────────

  test("serial: active lease skips the queue; one round per tick lands only the head") {
    val (repo, baseSha, sourceSha, _) = initRepo(ModeBPolicy)
    try
      val wtB = repo.resolve(".stand/worktrees/wt-2")
      git(repo, "worktree", "add", "-b", "feat/second", wtB.toString, "feat/base")
      Files.writeString(wtB.resolve("second.txt"), "second\n", StandardCharsets.UTF_8)
      git(wtB, "add", "second.txt")
      git(wtB, "commit", "-m", "second commit")
      val secondSha = git(repo, "rev-parse", "refs/heads/feat/second")

      val chA = submit(repo, sourceSha, taskId = "task-A", worktreeId = "wt-1")
      val chB = submit(repo, secondSha, target = "feat/base", sourceBranch = "feat/second", taskId = "task-B", worktreeId = "wt-2")
      val store = new ChangeQueueStore(repo)
      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      assertEquals(store.getQueue(qKey).map(_.pendingChangeIds), Some(List(chA.changeId, chB.changeId)))

      // An active, unexpired round blocks the driver completely (serial guarantee).
      val acquired = ChangeAcceptanceEngine.acquireRound(repo, "stand", "refs/heads/feat/base", 60000L, System.currentTimeMillis())
      assert(acquired.isRight, s"acquireRound failed: $acquired")
      val gated = new AtomicInteger(0)
      val countingGate = new GateRunner:
        def run(dir: Path, command: String): (Int, String) =
          gated.incrementAndGet()
          (0, "gate-ok")
      val skipNotes = DeliveryQueueDriver.runOnce(repo, gateRunner = countingGate)
      assert(skipNotes.notes.exists(_.startsWith("SERIAL_SKIP:")), skipNotes.notes.mkString(" | "))
      assertEquals(gated.get(), 0, "gate must not run while a round lease is active")
      assertEquals(store.getChange(chA.changeId).map(_.status), Some(ChangeStatus.Queued))
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)

      // Release the manual lease: next tick lands only the head; the second waits its turn.
      val qNow = store.getQueue(qKey).get
      store.saveQueue(qNow.copy(activeChangeId = None, activeRevision = None, leaseExpiresAtMs = None))
      val firstTick = DeliveryQueueDriver.runOnce(repo, gateRunner = countingGate)
      assert(firstTick.notes.exists(_.startsWith(s"LANDED: ${chA.changeId}")), firstTick.notes.mkString(" | "))
      assertEquals(store.getChange(chA.changeId).map(_.status), Some(ChangeStatus.Landed))
      assertEquals(store.getChange(chB.changeId).map(_.status), Some(ChangeStatus.Queued))
      val afterFirst = git(repo, "rev-parse", "refs/heads/feat/base")
      assertEquals(twoParents(repo, "refs/heads/feat/base").head, baseSha)

      val secondTick = DeliveryQueueDriver.runOnce(repo, gateRunner = countingGate)
      assert(secondTick.notes.exists(_.startsWith(s"LANDED: ${chB.changeId}")), secondTick.notes.mkString(" | "))
      assertEquals(store.getChange(chB.changeId).map(_.status), Some(ChangeStatus.Landed))
      assertEquals(twoParents(repo, "refs/heads/feat/base").head, afterFirst)
    finally deleteRecursive(repo)
  }

  // ── 4. A 模式弹卡 ──────────────────────────────────────────────────────

  test("A mode: precheck green requests author card and lands only after author confirmation") {
    val (repo, baseSha, sourceSha, _) = initRepo(ModeAPolicy)
    try
      val ch = submit(repo, sourceSha)
      val sink = new CapturingSink
      val notes = DeliveryQueueDriver.runOnce(repo, cardSink = sink)
      assertEquals(sink.requests.size, 1, notes.notes.mkString(" | "))
      val card = sink.requests.head
      assertEquals(card.changeId, ch.changeId)
      assertEquals(card.sourceBranch, "feat/demo")
      assertEquals(card.targetRef, "refs/heads/feat/base")
      assertEquals(card.targetBaseSha, baseSha)
      assert(card.candidateSha.nonEmpty)
      assertEquals(card.isProtectedTarget, false)

      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.AwaitingApproval))
      assertEquals(store.getChange(ch.changeId).map(_.reasonCode), Some("AWAITING_AUTHOR_CONFIRMATION"))
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha, "A mode must not land before author confirms")
      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      assertEquals(store.getQueue(qKey).flatMap(_.activeChangeId), None, "precheck must not hold a round lease")

      // another tick must not duplicate the card
      DeliveryQueueDriver.runOnce(repo, cardSink = sink)
      assertEquals(sink.requests.size, 1)

      val confirmed = DeliveryQueueDriver.confirmAuthor(repo, ch.changeId)
      assert(confirmed.isRight, s"confirmAuthor failed: $confirmed")
      assertEquals(confirmed.toOption.get.reasonCode, "LANDED")
      val targetSha = git(repo, "rev-parse", "refs/heads/feat/base")
      assertNotEquals(targetSha, baseSha)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.Landed))
      val receipt = store.listReceipts().find(_.changeId == ch.changeId).get
      assertEquals(receipt.acceptedBy, "author")
      assertEquals(receipt.candidateSha, targetSha)
    finally deleteRecursive(repo)
  }

  test("A mode: precheck red returns NeedsRevision without any author card") {
    val (repo, baseSha, sourceSha, _) = initRepo(ModeAPolicy)
    try
      val ch = submit(repo, sourceSha)
      val sink = new CapturingSink
      val failingGate = new GateRunner:
        def run(dir: Path, command: String): (Int, String) = (1, "gate boom")
      val notes = DeliveryQueueDriver.runOnce(repo, cardSink = sink, gateRunner = failingGate)
      assert(notes.notes.exists(_.startsWith(s"GATE_FAILED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertEquals(sink.requests.size, 0, "failed precheck must not request an author card")
      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.NeedsRevision))
      assertEquals(store.getChange(ch.changeId).map(_.reasonCode), Some("GATE_FAILED"))
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)
      assert(store.listAttempts(ch.changeId).exists(_.reasonCode == "GATE_FAILED"))
    finally deleteRecursive(repo)
  }

  // ── 5. 受保护分支不自动合 ──────────────────────────────────────────────

  test("protected target: never auto-lands even in mode B; author card then confirm lands") {
    val policy =
      """{"version":1,"mode":"B","integrationLine":"main","developmentLine":"main","mergeOnComplete":true,"protectedTargets":["main","release*"],"acceptCheck":"echo gate-ok"}"""
    val (repo, baseSha, sourceSha, _) = initRepo(policy, baseBranch = "main")
    try
      val ch = submit(repo, sourceSha, target = "main")
      val sink = new CapturingSink
      val notes = DeliveryQueueDriver.runOnce(repo, cardSink = sink)
      assert(notes.notes.exists(_.startsWith(s"CARD_REQUESTED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertEquals(sink.requests.size, 1)
      assertEquals(sink.requests.head.isProtectedTarget, true)
      assertEquals(git(repo, "rev-parse", "refs/heads/main"), baseSha, "protected target must never auto-land")
      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.AwaitingApproval))
      assertEquals(store.getChange(ch.changeId).map(_.reasonCode), Some("PROTECTED_AWAITING_AUTHOR"))
      assert(store.listReceipts().isEmpty)

      // author approved -> protected target lands with an approval bound to the candidate
      val confirmed = DeliveryQueueDriver.confirmAuthor(repo, ch.changeId, approvedBy = "author")
      assert(confirmed.isRight)
      assertEquals(confirmed.toOption.get.reasonCode, "LANDED")
      assertNotEquals(git(repo, "rev-parse", "refs/heads/main"), baseSha)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.Landed))
      assertEquals(store.listReceipts().find(_.changeId == ch.changeId).map(_.acceptedBy), Some("author"))
    finally deleteRecursive(repo)
  }

  // ── 6. Left 不被吞 + A 模式锚点入队 ────────────────────────────────────

  test("submit failure is visible (reason code recorded) instead of swallowed when no branch is bound") {
    val (repo, _, _, _) = initRepo(ModeAPolicy, withSource = false)
    try
      val rec = DelegateRegistry.Record(
        id = "delegate-spec-nobranch",
        executor = "internal",
        cwd = repo.toString,
        project = Some("stand"),
        taskId = Some("4242"),
        parentSessionId = "parent-1",
        title = "no branch reported",
        createdAt = 0L
      )
      val outcome = DelegateTerminalBridge.submit(rec)
      assert(outcome.isLeft, s"expected Left, got $outcome")
      assert(outcome.left.exists(_.startsWith("NO_BOUND_BRANCH")), s"unexpected reason: $outcome")
      val failures = repo.resolve(".stand/change-queue/submit-failures.jsonl")
      assert(Files.isRegularFile(failures), "visible failure log must exist")
      val text = Files.readString(failures, StandardCharsets.UTF_8)
      assert(text.contains("NO_BOUND_BRANCH"), text)
      assert(text.contains("delegate-spec-nobranch"), text)
    finally deleteRecursive(repo)
  }

  test("mode A delegate record with reported branch and commit anchor enqueues without creating a worktree") {
    val (repo, _, sourceSha, _) = initRepo(ModeAPolicy)
    try
      // branch reported only in the work report text (rec.branch = None, matching today's A-mode records)
      val rec = DelegateRegistry.Record(
        id = "delegate-spec-anchor",
        executor = "internal",
        cwd = repo.toString,
        project = Some("stand"),
        taskId = Some("4243"),
        parentSessionId = "parent-1",
        title = "reported anchor",
        createdAt = 0L,
        workReport = Some(s"完成，分支 feat/demo，提交 ${sourceSha.take(10)}，请合入 feat/base")
      )
      val ack = enqueueFromDelegateRecord(rec)
      assert(ack.isRight, s"enqueue failed: $ack")
      val ch = ack.toOption.get.change
      assertEquals(ch.status, ChangeStatus.Queued)
      assertEquals(ch.targetRef, "refs/heads/feat/base")
      assertEquals(ch.revisions.head.sourceBranch, "feat/demo")
      assertEquals(ch.revisions.head.sourceSha, sourceSha)

      val sink = new CapturingSink
      val notes = DeliveryQueueDriver.runOnce(repo, cardSink = sink)
      assert(notes.notes.exists(_.startsWith(s"CARD_REQUESTED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertEquals(sink.requests.size, 1)
      assertEquals(sink.requests.head.candidateSha.nonEmpty, true)
    finally deleteRecursive(repo)
  }

  // ── 7. 祖先保护 ────────────────────────────────────────────────────────

  test("ancestor guard: source ancestor of target is never landed by the driver (handed to M1 closeout)") {
    val (repo, baseSha, _, _) = initRepo(ModeBPolicy, withSource = false)
    try
      git(repo, "branch", "feat/old", "feat/base")
      val ch = submit(
        repo,
        baseSha,
        sourceBranch = "feat/old",
        taskId = "task-old",
        worktreeId = "wt-old",
        repoId = ChangeAcceptanceEngine.canonicalRepoId(repo)
      )
      val calls = new AtomicInteger(0)
      val countingGate = new GateRunner:
        def run(dir: Path, command: String): (Int, String) =
          calls.incrementAndGet()
          (0, "gate-ok")
      val notes = DeliveryQueueDriver.runOnce(repo, gateRunner = countingGate)
      assert(!notes.notes.exists(_.contains(s"LANDED: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertEquals(calls.get(), 0, "ancestor change must not run the gate")
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha, "target must remain untouched")
      val store = new ChangeQueueStore(repo)
      assert(!store.listReceipts().exists(_.changeId == ch.changeId), "driver must not write a landing receipt")
      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      assertEquals(store.getQueue(qKey).flatMap(_.activeChangeId), None)
      // M1 closeout owns the terminal state: either superseded (no commits) or landed-manual, never Queued.
      assert(
        store.getChange(ch.changeId).exists(c => c.status != ChangeStatus.Queued),
        s"stale ancestor should be closed out by M1 reconcile: ${store.getChange(ch.changeId)}"
      )
    finally deleteRecursive(repo)
  }

  test("ancestor guard (direct): a pending ancestor change still in the queue is skipped with ANCESTOR_SKIP") {
    val (repo, baseSha, _, _) = initRepo(ModeBPolicy, withSource = false)
    try
      git(repo, "branch", "feat/old", "feat/base")
      val ch = submit(repo, baseSha, sourceBranch = "feat/old", taskId = "task-old2", worktreeId = "wt-old2")
      // Force a non-terminal status that M1 closeout keeps in pending (NeedsRevision/TARGET_DRIFT), so the
      // driver itself must exercise its own ancestor guard before acquireRound / gate / land.
      val store = new ChangeQueueStore(repo)
      store.saveChange(
        ch.copy(status = ChangeStatus.NeedsRevision, reasonCode = "TARGET_DRIFT", detail = "retest requested")
      )
      val calls = new AtomicInteger(0)
      val countingGate = new GateRunner:
        def run(dir: Path, command: String): (Int, String) =
          calls.incrementAndGet()
          (0, "gate-ok")
      val notes = DeliveryQueueDriver.runOnce(repo, gateRunner = countingGate)
      assert(notes.notes.exists(_.startsWith(s"ANCESTOR_SKIP: ${ch.changeId}")), notes.notes.mkString(" | "))
      assertEquals(calls.get(), 0, "ancestor skip must not run the gate")
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)
      assert(!store.listReceipts().exists(_.changeId == ch.changeId))
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.NeedsRevision))
      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      assertEquals(store.getQueue(qKey).flatMap(_.activeChangeId), None)
    finally deleteRecursive(repo)
  }

  // ── 8. 门检配置与建议策略 ──────────────────────────────────────────────

  test("missing acceptCheck is an explicit visible GATE_NOT_CONFIGURED alarm (no silent gate_not_configured green)") {
    val noGatePolicy = """{"version":1,"mode":"B","integrationLine":"feat/base"}"""
    val (repo, baseSha, sourceSha, _) = initRepo(noGatePolicy)
    try
      val ch = submit(repo, sourceSha)
      val notes = DeliveryQueueDriver.runOnce(repo)
      assert(notes.notes.exists(_.startsWith(s"GATE_NOT_CONFIGURED: ${ch.changeId}")), notes.notes.mkString(" | "))
      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.Blocked))
      assertEquals(store.getChange(ch.changeId).map(_.reasonCode), Some("GATE_NOT_CONFIGURED"))
      assert(store.getChange(ch.changeId).map(_.detail).exists(_.contains("GATE_NOT_CONFIGURED")))
      assert(store.listAttempts(ch.changeId).exists(_.reasonCode == "GATE_NOT_CONFIGURED"))
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)
      assert(store.listReceipts().isEmpty)
    finally deleteRecursive(repo)
  }

  test("gate resolution: manifest-only rejected, default scripts detected") {
    val (repo, _, _, _) = initRepo("""{"version":1,"mode":"B","integrationLine":"feat/base"}""")
    try
      val policyNoGate = BranchPolicy(version = 1, integrationLine = "feat/base", acceptCheck = None)
      val missing = resolveGateCommand(repo, policyNoGate)
      assertEquals(missing.command, None)
      assert(missing.warning.exists(_.contains("GATE_NOT_CONFIGURED")))

      val manifestOnly = policyNoGate.copy(acceptCheck = Some("python scripts/check-delivery.py --manifest-only"))
      val rejected = resolveGateCommand(repo, manifestOnly)
      assertEquals(rejected.command, None)
      assert(rejected.warning.exists(_.contains("manifest-only")))

      Files.createDirectories(repo.resolve("scripts"))
      Files.writeString(repo.resolve("scripts/run-accept-gate.py"), "# gate\n", StandardCharsets.UTF_8)
      val detected = resolveGateCommand(repo, policyNoGate)
      assertEquals(detected.command, Some("python scripts/run-accept-gate.py"))
      assert(detected.source.startsWith("default:"))
    finally deleteRecursive(repo)
  }

  test("recommended branch-policy decodes as mode B and protects main/release*; default mode without mode field is A") {
    val recommended =
      """{"version":1,"mode":"B","integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"protectedPush":["*"],"gateTier":"two-tier-format-affected-tests","acceptCheck":"python scripts/run-accept-gate.py"}"""
    val (repo, _, _, _) = initRepo(recommended)
    try
      val policy = DeliveryMergeCoordinator.resolvePolicy(repo, None).fold(e => fail(e), identity)
      assertEquals(policy.mode, "B")
      assertEquals(policy.integrationLine, "feat/base")
      assertEquals(policy.developmentLine, "feat/base")
      assertEquals(policy.protectedTargets, List("main", "release*"))
      assertEquals(policy.acceptCheck, Some("python scripts/run-accept-gate.py"))
      assert(DeliveryMergeCoordinator.matchesProtected("main", policy.protectedTargets))
      assert(DeliveryMergeCoordinator.matchesProtected("release-1", policy.protectedTargets))
      assert(!DeliveryMergeCoordinator.matchesProtected("feat/base", policy.protectedTargets))
      Files.createDirectories(repo.resolve("scripts"))
      Files.writeString(repo.resolve("scripts/run-accept-gate.py"), "# gate\n", StandardCharsets.UTF_8)
      assertEquals(resolveGateCommand(repo, policy).command, Some("python scripts/run-accept-gate.py"))
    finally deleteRecursive(repo)

    val (repoA, _, _, _) = initRepo("""{"version":1,"integrationLine":"feat/base"}""")
    try
      val defaultPolicy = DeliveryMergeCoordinator.resolvePolicy(repoA, None).fold(e => fail(e), identity)
      assertEquals(defaultPolicy.mode, "A", "missing mode must default to A")
      assertEquals(defaultPolicy.acceptCheck, None)
    finally deleteRecursive(repoA)
  }

/** 测试桥：直接调用生产 [[DelegateTerminal.submitCompletedDelegate]]（避免构造 AgentRuntimePort）。 */
private object DelegateTerminalBridge:
  def submit(rec: DelegateRegistry.Record): Either[String, ChangeAcceptanceEngine.SubmitAck] =
    nebflow.core.delegate.DelegateTerminal.submitCompletedDelegate(rec).unsafeRunSync()
