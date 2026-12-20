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
import scala.util.Try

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
    withSource: Boolean = true,
    copyCheckDelivery: Boolean = false
  ): (Path, String, String, Path) =
    val repo = Files.createTempDirectory("dq-driver-spec-")
    git(repo, "init", "-b", "seed")
    git(repo, "config", "user.email", "spec@stand.local")
    git(repo, "config", "user.name", "Stand Spec")
    Files.writeString(repo.resolve("README.md"), "init\n", StandardCharsets.UTF_8)
    Files.createDirectories(repo.resolve(".stand"))
    Files.writeString(repo.resolve(".stand/branch-policy.json"), policyJson, StandardCharsets.UTF_8)
    if copyCheckDelivery then
      val script = Path.of("scripts/check-delivery.py").toAbsolutePath.normalize
      assert(Files.isRegularFile(script), s"real repo script missing: $script (cwd=${Path.of(".").toAbsolutePath})")
      Files.createDirectories(repo.resolve("scripts"))
      Files.copy(script, repo.resolve("scripts/check-delivery.py"))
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
        def run(dir: Path, command: String, timeoutMs: Long): GateResult =
          if calls.getAndIncrement() == 0 then
            git(repo, "update-ref", "refs/heads/feat/base", advancedSha)
            GateResult(0, "gate-ok")
          else GateResult(0, "gate-ok")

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
        def run(dir: Path, command: String, timeoutMs: Long): GateResult =
          gated.incrementAndGet()
          GateResult(0, "gate-ok")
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
        def run(dir: Path, command: String, timeoutMs: Long): GateResult = GateResult(1, "gate boom")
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
        def run(dir: Path, command: String, timeoutMs: Long): GateResult =
          calls.incrementAndGet()
          GateResult(0, "gate-ok")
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
        def run(dir: Path, command: String, timeoutMs: Long): GateResult =
          calls.incrementAndGet()
          GateResult(0, "gate-ok")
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

  // ── 台账 #5608（2026-12-20）：分档执行链 —— derived-verified 登记档真正生效 ──

  test("gate resolution: derived-verified 登记档按约定名推导取命令；manual acceptCheck 永远压过 derived") {
    val (repo, _, _, _) = initRepo("""{"version":1,"mode":"B","integrationLine":"feat/base"}""")
    try
      Files.writeString(repo.resolve("package.json"), """{"scripts":{"lint:tools":"echo lint-ok","test:scripts":"echo test-ok"}}""", StandardCharsets.UTF_8)
      val derived = BranchPolicy(
        version = 1, integrationLine = "feat/base",
        gateTier = "fast", gateSource = "derived-verified", acceptCheck = None
      )
      val resolved = resolveGateCommand(repo, derived)
      assertEquals(resolved.command, Some("npm run lint:tools"), s"derived tier must drive the gate command: $resolved")
      assert(resolved.source.startsWith("derived:fast"), resolved.source)

      // manual 压过 derived：acceptCheck 在场 = 原行为（命令不变）
      val manual = derived.copy(acceptCheck = Some("echo manual-gate"))
      val manualRes = resolveGateCommand(repo, manual)
      assertEquals(manualRes.command, Some("echo manual-gate"))
      assertEquals(manualRes.source, "policy.acceptCheck")

      // derived-unverified 不参与执行链：回落默认脚本 / GATE_NOT_CONFIGURED
      val unverified = derived.copy(gateSource = "derived-unverified")
      val unvRes = resolveGateCommand(repo, unverified)
      assertEquals(unvRes.command, None)
      assert(unvRes.warning.exists(_.contains("GATE_NOT_CONFIGURED")), unvRes.warning)

      // tierOverride（自动分档决策的选中档）优先于登记档
      val overrideRes = resolveGateCommand(repo, derived, Some(GateTiering.Tier.Standard))
      assertEquals(overrideRes.command, Some("npm run test:scripts"))
      assert(overrideRes.source.startsWith("derived:standard"), overrideRes.source)

      // 门禁域外来源（缺省 manual）不带档位消费：历史 two-tier 值不触发推导
      val legacy = BranchPolicy(version = 1, integrationLine = "feat/base", gateTier = "two-tier-format-affected-tests", gateSource = "manual")
      assertEquals(resolveGateCommand(repo, legacy).command, None)
    finally deleteRecursive(repo)
  }

  test("gate timing: runShell 记录真实耗时；GateResult.durationMs 端到端可读") {
    val (repo, _, _, _) = initRepo("""{"version":1,"mode":"B","integrationLine":"feat/base"}""")
    try
      val res = DeliveryQueueDriver.runShell(repo, "echo gate-timing-ok", 30000L)
      assertEquals(res.exit, 0)
      assert(res.durationMs >= 0L, "duration must be recorded (>=0)")
      assert(res.output.contains("gate-timing-ok"))
    finally deleteRecursive(repo)
  }

  test("driver merge-result linked worktree passes real check-delivery.py --manifest-only (explicit driver-tree SKIP)") {
    val (repo, baseSha, sourceSha, _) = initRepo(ModeBPolicy, copyCheckDelivery = true)
    try
      val ch = submit(repo, sourceSha)
      val rev = ch.revisions.last
      val outcome = DeliveryQueueDriver.precheck(
        repo,
        ch,
        rev,
        baseSha,
        "python scripts/check-delivery.py --manifest-only",
        GateRunner.Shell
      )
      assertEquals(outcome.status, "ready", s"real python manifest precheck on driver tree failed: $outcome")
      assertEquals(outcome.reasonCode, "GATE_GREEN")
      assert(outcome.candidateSha.nonEmpty, s"candidate missing: $outcome")
    finally deleteRecursive(repo)
  }

  test("manifest precheck stays strict for batch worktrees (incl. one named tree) and for driver-shaped dirs without marker") {
    val (repo, baseSha, _, _) = initRepo(ModeBPolicy, withSource = false, copyCheckDelivery = true)
    try
      val batchTree = repo.resolve(".stand/worktrees/tree")
      Files.createDirectories(batchTree.getParent)
      git(repo, "worktree", "add", "-b", "feat/batch-tree", batchTree.toString, "feat/base")
      try
        val res = runShell(batchTree, "python scripts/check-delivery.py --manifest-only", 60000L)
        assertNotEquals(res.exit, 0, s"batch worktree must still require MANIFEST.md: ${res.output}")
        assert(res.output.contains("Missing or malformed temporary manifest"), res.output)
        assert(!res.output.contains("SKIP temporary manifest"), res.output)
      finally gitResult(repo, "worktree", "remove", "--force", batchTree.toString)

      val fakeTemp = Files.createTempDirectory("stand-queue-driver-")
      val fakeTree = fakeTemp.resolve("tree")
      try
        git(repo, "worktree", "add", "--detach", fakeTree.toString, baseSha)
        val fakeRes = runShell(fakeTree, "python scripts/check-delivery.py --manifest-only", 60000L)
        assertNotEquals(fakeRes.exit, 0, s"driver-shaped path without marker must still fail: ${fakeRes.output}")
        assert(fakeRes.output.contains("Missing or malformed temporary manifest"), fakeRes.output)
        assert(!fakeRes.output.contains("SKIP temporary manifest"), fakeRes.output)
      finally
        gitResult(repo, "worktree", "remove", "--force", fakeTree.toString)
        deleteRecursive(fakeTemp)
    finally deleteRecursive(repo)
  }

  test("gate timeout: shell run is bounded, kills the process tree, and reports timedOut") {
    val dir = Files.createTempDirectory("dq-timeout-")
    try
      Files.writeString(
        dir.resolve("hang.py"),
        "import subprocess, sys, time\n" +
          "c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n" +
          "open('child.pid', 'w').write(str(c.pid))\n" +
          "time.sleep(60)\n",
        StandardCharsets.UTF_8
      )
      val started = System.currentTimeMillis()
      val res = runShell(dir, "python hang.py", 3000L)
      val elapsed = System.currentTimeMillis() - started
      assert(res.timedOut, s"expected timeout, got $res")
      assertEquals(res.exit, GateTimeoutExitCode)
      assert(res.output.contains("GATE_TIMEOUT"), res.output)
      assert(elapsed < 15000L, s"runShell must return promptly after timeout, took ${elapsed}ms")
      val pidFile = dir.resolve("child.pid")
      assert(Files.isRegularFile(pidFile), "child process must have started before the timeout")
      val childPid = Files.readString(pidFile, StandardCharsets.UTF_8).trim.toLong
      // 等真实信号：OS 进程句柄的退出事件（ProcessHandle.onExit）带 10s 有界期限，
      // 不再用墙钟轮询。
      val child = ProcessHandle.of(childPid)
      val gone =
        !child.isPresent || !child.get().isAlive ||
          Try(child.get().onExit().get(10L, java.util.concurrent.TimeUnit.SECONDS)).isSuccess
      assert(gone, s"descendant process $childPid must be killed with the tree")
    finally deleteRecursive(dir)
  }

  test("gate timeout in driver: GATE_TIMEOUT is recorded on attempt and change (not swallowed as GATE_FAILED)") {
    val (repo, baseSha, sourceSha, _) = initRepo(ModeBPolicy)
    try
      val ch = submit(repo, sourceSha)
      val timedOutGate = new GateRunner:
        def run(dir: Path, command: String, timeoutMs: Long): GateResult =
          GateResult(GateTimeoutExitCode, "simulated hung gate\n[delivery-driver] GATE_TIMEOUT", timedOut = true)
      val notes = DeliveryQueueDriver.runOnce(repo, gateRunner = timedOutGate)
      assert(notes.notes.exists(_.startsWith(s"GATE_TIMEOUT: ${ch.changeId}")), notes.notes.mkString(" | "))
      val store = new ChangeQueueStore(repo)
      assertEquals(store.getChange(ch.changeId).map(_.status), Some(ChangeStatus.NeedsRevision))
      assertEquals(store.getChange(ch.changeId).map(_.reasonCode), Some("GATE_TIMEOUT"))
      assert(store.getChange(ch.changeId).map(_.detail).exists(_.contains("GATE_TIMEOUT")))
      assert(store.listAttempts(ch.changeId).exists(a => a.reasonCode == "GATE_TIMEOUT" && a.outcome == "failed"))
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), baseSha)
      val qKey = ChangeAcceptanceEngine.queueKeyFor("stand", "refs/heads/feat/base")
      assertEquals(store.getQueue(qKey).flatMap(_.activeChangeId), None, "lease must be released after timeout")
    finally deleteRecursive(repo)
  }

  test("residual merge-result tree: clean removal returns None; locked tree is recorded visibly (jsonl + WARN)") {
    val root = Files.createTempDirectory("dq-residual-")
    val isWindows = System.getProperty("os.name", "").toLowerCase.contains("win")
    try
      val tempOk = root.resolve("stand-queue-driver-ok")
      val treeOk = tempOk.resolve("tree")
      Files.createDirectories(treeOk)
      Files.writeString(treeOk.resolve("f.txt"), "x\n", StandardCharsets.UTF_8)
      assertEquals(removeMergeWorktree(root, treeOk, tempOk), None)
      assert(!Files.exists(tempOk), s"temp dir must be removed: $tempOk")

      val tempLocked = root.resolve("stand-queue-driver-lock")
      val treeLocked = tempLocked.resolve("tree")
      Files.createDirectories(treeLocked)
      Files.writeString(treeLocked.resolve("locked.txt"), "held\n", StandardCharsets.UTF_8)
      // hold the tree directory as a child process working directory (Windows cannot delete a live cwd)
      val holder = new ProcessBuilder("python", "-c", "import time; print('ready', flush=True); time.sleep(30)")
        .directory(treeLocked.toFile)
        .redirectErrorStream(true)
        .start()
      try
        // 等真实信号：子进程自报 ready（此时它的 cwd 已钉在 treeLocked 上），有界 10s。
        val holderOut =
          new java.io.BufferedReader(new java.io.InputStreamReader(holder.getInputStream, StandardCharsets.UTF_8))
        val ready = java.util.concurrent.CompletableFuture.supplyAsync(() => holderOut.readLine())
        assertEquals(
          Try(ready.get(10L, java.util.concurrent.TimeUnit.SECONDS)).toOption,
          Some("ready"),
          "holder child must be up (cwd pinned) before probing the locked tree"
        )
        val residual = removeMergeWorktree(root, treeLocked, tempLocked)
        if isWindows then
          assert(residual.isDefined, "locked tree must remain and be reported by removeMergeWorktree")
          val record = root.resolve(".stand/change-queue/driver/residual-merge-trees.jsonl")
          assert(Files.isRegularFile(record), s"residual record must exist: $record")
          val text = Files.readString(record, StandardCharsets.UTF_8)
          assert(text.contains("stand-queue-driver-lock"), text)
          assert(text.contains("residual") || text.contains("treePath"), text)
      finally
        Try(holder.destroyForcibly())
        Try(holder.waitFor())
    finally deleteRecursive(root)
  }

  test("sbt slot: acquire writes owner.txt, busy slot times out, stale slot reclaimed, release removes slot") {
    val root = Files.createTempDirectory("dq-slot-")
    val slot = root.resolve("sbt-slot")
    try
      val taken = acquireSbtSlot(slot, System.currentTimeMillis() + 5000L, "spec-branch", pollMs = 50L)
      assert(taken.isRight, s"acquire failed: $taken")
      assert(Files.isRegularFile(slot.resolve("owner.txt")), "owner.txt must be written on acquire")
      val owner = Files.readString(slot.resolve("owner.txt"), StandardCharsets.UTF_8)
      assert(owner.contains("branch=spec-branch"), owner)
      assertEquals(sbtSlotDir(k => if k == "STAND_SBT_SLOT_DIR" then Some(root.toString) else None), root)

      val busy = acquireSbtSlot(slot, System.currentTimeMillis() + 200L, "other", pollMs = 50L)
      assert(busy.isLeft, s"busy slot must not be acquired: $busy")
      assert(busy.left.exists(_.contains("timed out waiting for sbt slot")), s"unexpected: $busy")
      assert(Files.readString(slot.resolve("owner.txt"), StandardCharsets.UTF_8).contains("branch=spec-branch"))

      releaseSbtSlot(taken.toOption.get)
      assert(!Files.exists(slot), s"slot must be released: $slot")

      Files.createDirectory(slot)
      Files.writeString(slot.resolve("owner.txt"), "branch=old time=2000-01-01T00:00:00Z\n", StandardCharsets.UTF_8)
      Files.setLastModifiedTime(
        slot.resolve("owner.txt"),
        java.nio.file.attribute.FileTime.fromMillis(System.currentTimeMillis() - 121L * 60L * 1000L)
      )
      val reclaimed = acquireSbtSlot(slot, System.currentTimeMillis() + 1000L, "spec-new", pollMs = 50L)
      assert(reclaimed.isRight, s"stale slot should be reclaimed: $reclaimed")
      assert(Files.readString(slot.resolve("owner.txt"), StandardCharsets.UTF_8).contains("branch=spec-new"))
      assert(root.toFile.list().exists(_.contains("sbt-slot.stale-")), s"stale dir must be parked visibly under $root")
      releaseSbtSlot(reclaimed.toOption.get)
      assert(!Files.exists(slot))
    finally deleteRecursive(root)
  }

  test("sbt slot: needs-slot detection, external-hold override and foreign sbt matcher") {
    assert(!needsSbtSlot("echo gate-ok"))
    assert(!needsSbtSlot("python scripts/check-delivery.py --manifest-only"))
    assert(needsSbtSlot("python scripts/run-accept-gate.py"))
    assert(needsSbtSlot("sbt testOnly nebflow.core.project.FooSpec"))
    assert(!sbtSlotHeldExternally(_ => None))
    assert(sbtSlotHeldExternally(k => if k == "STAND_SBT_SLOT_HELD" then Some("1") else None))
    assert(isForeignSbtCommand(42L, Some("java -jar sbt-launch.jar"), Set(1L)))
    assert(isForeignSbtCommand(42L, Some("java -cp xsbt.boot.Boot"), Set(1L)))
    assert(!isForeignSbtCommand(42L, Some("java -jar sbt-launch.jar"), Set(1L, 42L)))
    assert(!isForeignSbtCommand(42L, Some("python scripts/check-delivery.py"), Set(1L)))
  }

  test("recommended branch-policy decodes as mode B and protects main/release*; default mode without mode field is A") {
    val recommended =
      """{"version":1,"mode":"B","integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"protectedPush":["*"],"acceptCheck":"python scripts/run-accept-gate.py","queueExpiryHours":168,"leaseTtlMinutes":30}"""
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
