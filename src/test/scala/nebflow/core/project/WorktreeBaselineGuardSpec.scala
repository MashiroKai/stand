package nebflow.core.project

import munit.FunSuite
import nebflow.core.project.ChangeQueueModels.*

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

/**
 * 裁定 1a 守卫（2026-12-13）：基线解析器接正。
 * - 写任务 base_ref 一律取策略 developmentLine（feat/base）的 tip，不取派发工作区当前分支，不走 fallback=main；
 * - target_line 取策略 integrationLine，普通任务不得指向 main；
 * - 绑定不得把目标线本身当工作分支发给 delegate；
 * - delegate 在树内检出目标线的，落地前必须检出并拒绝（task-4692 根因）。
 */
class WorktreeBaselineGuardSpec extends FunSuite:

  private def unwrap[A, B](e: Either[A, B]): B =
    e.fold(err => fail(s"Unexpected Left($err)"), identity)

  /** mode-B 路径解包：座位必须显式 B 且已绑定（None/A = 测试期望写错了）。 */
  private def ensureBound(repo: Path, taskId: String, delegateId: String): ChangeAcceptanceEngine.EnsuredWorkspace =
    ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = taskId, delegateId = delegateId, originDevice = "local", owner = "stand") match
      case Right(seat) => seat.ensured.getOrElse(fail(s"expected mode=B binding, got mode=${seat.mode} with ensured=None"))
      case Left(err)   => fail(s"Unexpected Left($err)")

  private def git(dir: Path, args: String*): String =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args)*).redirectErrorStream(true).start()
    val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    assertEquals(proc.waitFor(), 0, s"git ${args.mkString(" ")} failed: $out")
    out

  /** 派发工作区当前位于 dev/main（额外提交），main 也在前——基线必须仍然取 developmentLine tip。 */
  private def initDispatchRepo(name: String, policyJson: String | Null): Path =
    val repo = Files.createTempDirectory(name)
    git(repo, "init")
    git(repo, "config", "user.email", "test@stand.local")
    git(repo, "config", "user.name", "Stand Test")
    Files.writeString(repo.resolve("README.md"), "base\n", StandardCharsets.UTF_8)
    Files.createDirectories(repo.resolve(".nebflow"))
    if policyJson != null then
      Files.writeString(repo.resolve(".nebflow/branch-policy.json"), policyJson, StandardCharsets.UTF_8)
    git(repo, "add", ".")
    git(repo, "commit", "-m", "initial")
    git(repo, "branch", "-M", "main")
    git(repo, "branch", "dev/main") // dev/main 与 main 同点
    git(repo, "checkout", "-b", "feat/base")
    Files.writeString(repo.resolve("feat-base-only.txt"), "feat/base\n", StandardCharsets.UTF_8)
    git(repo, "add", "feat-base-only.txt")
    git(repo, "commit", "-m", "feat/base work")
    git(repo, "checkout", "dev/main")
    Files.writeString(repo.resolve("dev-main-only.txt"), "dev/main ahead\n", StandardCharsets.UTF_8)
    git(repo, "add", "dev-main-only.txt")
    git(repo, "commit", "-m", "dev/main ahead of feat/base")
    Files.writeString(repo.resolve("main-only.txt"), "main ahead\n", StandardCharsets.UTF_8)
    git(repo, "add", "main-only.txt")
    git(repo, "commit", "-m", "main ahead of feat/base")
    repo

  private val standPolicy =
    """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"acceptCheck":"echo gate-ok","mode":"B"}"""

  test("G1. dispatch from dev/main workspace binds base_ref=developmentLine tip, never current branch, never main") {
    val repo = initDispatchRepo("baseline-guard-g1", standPolicy)
    val featBaseSha = git(repo, "rev-parse", "refs/heads/feat/base")
    val headSha = git(repo, "rev-parse", "HEAD")
    val mainSha = git(repo, "rev-parse", "refs/heads/main")
    assertEquals(git(repo, "branch", "--show-current"), "dev/main", "fixture: dispatch workspace sits on dev/main")
    assert(featBaseSha != headSha)
    assert(featBaseSha != mainSha)

    val ensured = ensureBound(repo, "701", "delegate-kernel-fa111111")
    assertEquals(ensured.targetLine, "feat/base")
    assertEquals(ensured.baseSha, featBaseSha, "base must be developmentLine tip, not dispatch workspace HEAD")
    assert(ensured.baseSha != mainSha, "base must not fall back to main")
    assert(ensured.sourceBranch.startsWith("delegate/"), "working branch must be a delegate branch, never the target line")
    assertEquals(git(Path.of(ensured.worktreePath), "rev-parse", "HEAD"), featBaseSha)

    val reg = Files.readString(repo.resolve(s".stand/registry/${ensured.worktreeId}.json"), StandardCharsets.UTF_8)
    val regObj = io.circe.parser.parse(reg).toOption.flatMap(_.asObject).getOrElse(fail(s"registry not JSON: $reg"))
    def regStr(k: String): String = regObj(k).flatMap(_.asString).getOrElse(fail(s"missing $k in registry"))
    assertEquals(regStr("base_ref"), "feat/base", "registry base_ref must record developmentLine")
    assertEquals(regStr("target_line"), "feat/base")
    assertEquals(regStr("development_line"), "feat/base")
    val b = ensured.binding
    assertEquals(b.targetLine, "feat/base")
    assertEquals(b.baseSha, Some(featBaseSha))
  }

  test("G2. base=developmentLine and target=integrationLine resolve independently") {
    val splitPolicy =
      """{"version":1,"integrationLine":"feat/int","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main"],"acceptCheck":"echo gate-ok","mode":"B"}"""
    val repo = initDispatchRepo("baseline-guard-g2", splitPolicy)
    git(repo, "checkout", "-b", "feat/int")
    Files.writeString(repo.resolve("int-only.txt"), "feat/int\n", StandardCharsets.UTF_8)
    git(repo, "add", "int-only.txt")
    git(repo, "commit", "-m", "feat/int work")
    git(repo, "checkout", "dev/main")
    val featBaseSha = git(repo, "rev-parse", "refs/heads/feat/base")
    val featIntSha = git(repo, "rev-parse", "refs/heads/feat/int")

    val ensured = ensureBound(repo, "702", "delegate-kernel-fa222222")
    assertEquals(ensured.targetLine, "feat/int")
    assertEquals(ensured.baseSha, featBaseSha, "base must come from developmentLine, not integrationLine")
    assert(ensured.baseSha != featIntSha)
    assertEquals(git(Path.of(ensured.worktreePath), "rev-parse", "HEAD"), featBaseSha)
    val reg2 = Files.readString(repo.resolve(s".stand/registry/${ensured.worktreeId}.json"), StandardCharsets.UTF_8)
    val regObj2 = io.circe.parser.parse(reg2).toOption.flatMap(_.asObject).getOrElse(fail(s"registry not JSON: $reg2"))
    assertEquals(regObj2("base_ref").flatMap(_.asString), Some("feat/base"))
    assertEquals(regObj2("target_line").flatMap(_.asString), Some("feat/int"))
  }

  test("G3. missing branch-policy.json dispatches with NO binding and NO managed worktree (default A, author ruling 2026-12-14 12:24)") {
    val repo = initDispatchRepo("baseline-guard-g3", null)
    val seat = unwrap(
      ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = "703", delegateId = "delegate-kernel-fa333333", originDevice = "local", owner = "stand")
    )
    assertEquals(seat.mode, "A", "absent policy = default A — dispatch succeeds, never refuses")
    assertEquals(seat.ensured, None, "A must not bind")
    assertEquals(seat.policyFile, None, "absent policy file must be surfaced as None in the seat")
    assert(!Files.exists(repo.resolve(".stand/worktrees")), "default A must never create managed worktrees")
    assert(!Files.exists(repo.resolve(".stand/registry")), "no registry entry may be written in mode A")
    assert(new ChangeQueueStore(repo).getBinding("703").isEmpty, "no binding may be written in mode A")
  }

  test("G4. bindTask refuses a binding whose working branch equals the target line") {
    val repo = initDispatchRepo("baseline-guard-g4", standPolicy)
    val res = ChangeAcceptanceEngine.bindTask(
      store = new ChangeQueueStore(repo),
      taskId = "704",
      repoId = "r",
      originDevice = "local",
      workspaceId = "wt",
      worktreePath = None,
      branch = Some("feat/base"),
      baseSha = None,
      lifecycle = "active",
      owner = "stand",
      targetLine = "feat/base"
    )
    val err = res.fold(identity, b => fail(s"Expected refusal, got $b"))
    assert(err.contains("TARGET_LINE_AS_WORKING_BRANCH"), s"unexpected error: $err")
  }

  test("G5. dispatch refuses to reuse a binding that holds the target line as its working branch") {
    val repo = initDispatchRepo("baseline-guard-g5", standPolicy)
    val ensured = ensureBound(repo, "705", "delegate-kernel-fa555555")
    // 复现 task-4692 根因：delegate 在树内检出目标线（绑定 sourceBranch 被改成目标线）
    val store = new ChangeQueueStore(repo)
    val poisoned = store.getBinding("705").get.copy(sourceBranch = "feat/base", branch = Some("feat/base"))
    store.saveBinding(poisoned)
    val err = ChangeAcceptanceEngine
      .ensureWorkspace(repo, taskId = "705", delegateId = "delegate-kernel-fa555555", originDevice = "local", owner = "stand")
      .fold(identity, e => fail(s"Expected refusal, got $e"))
    assert(err.contains("TARGET_LINE_AS_WORKING_BRANCH"), s"unexpected error: $err")
  }

  test("G6. accept() refuses delivery while a worktree holds the integration line checked out (task-4692)") {
    val repo = initDispatchRepo("baseline-guard-g6", standPolicy)
    val ensured = ensureBound(repo, "706", "delegate-kernel-fa666666")
    val wtPath = Path.of(ensured.worktreePath)
    // primary 在 dev/main，feat/base 空闲 → delegate 树内可以检出目标线（复现 4692 场景）
    git(wtPath, "checkout", "feat/base")
    assertEquals(git(wtPath, "branch", "--show-current"), "feat/base")
    assertEquals(
      DeliveryMergeCoordinator.targetLineOccupied(repo, "feat/base").size,
      1,
      "guard helper must detect the occupying worktree"
    )

    val event = DeliveryMergeCoordinator.DeliveryAccepted(
      taskId = "706",
      worktreeId = ensured.worktreeId,
      project = "stand",
      sourceSha = git(repo, "rev-parse", s"refs/heads/${ensured.sourceBranch}"),
      sourceBranch = ensured.sourceBranch,
      integrationLine = "feat/base",
      acceptedBy = "engine-auto",
      policyVersion = 1
    )
    val res = DeliveryMergeCoordinator.accept(repo, event)
    assertEquals(res.status, "rejected")
    assert(res.detail.contains("TARGET_LINE_OCCUPIED"), s"unexpected detail: ${res.detail}")
  }

  test("G7. landCandidate refuses landing while a worktree holds the target line checked out") {
    val repo = initDispatchRepo("baseline-guard-g7", standPolicy)
    val ensured = ensureBound(repo, "707", "delegate-kernel-fa777777")
    val wtPath = Path.of(ensured.worktreePath)
    Files.writeString(wtPath.resolve("g7.txt"), "g7\n", StandardCharsets.UTF_8)
    git(wtPath, "add", "g7.txt")
    git(wtPath, "commit", "-m", "feat 707")
    val sourceSha = git(wtPath, "rev-parse", "HEAD")

    val ack = unwrap(
      ChangeAcceptanceEngine.submitChange(
        repo,
        ChangeAcceptanceEngine.SubmitInput(
          repoId = ensured.repoId,
          project = "stand",
          taskId = "707",
          worktreeId = ensured.worktreeId,
          originDevice = "local",
          workspaceId = ensured.worktreeId,
          targetRef = "refs/heads/feat/base",
          sourceBranch = ensured.sourceBranch,
          sourceSha = sourceSha,
          specId = "WT-BASELINE-G7",
          constraints = Nil,
          idempotencyKey = "g7-1",
          specRefs = Nil,
          submittedBy = "delegate:delegate-kernel-fa777777"
        )
      )
    )
    val q = unwrap(ChangeAcceptanceEngine.acquireRound(repo, ensured.repoId, "refs/heads/feat/base", 60000L))

    git(wtPath, "checkout", "feat/base") // 树内检出目标线（4692 场景）
    val outcome = ChangeAcceptanceEngine.landCandidate(
      workspace = repo,
      changeId = ack.change.changeId,
      expectedRound = q.activeRound.get,
      candidateSha = sourceSha,
      expectedBaseSha = git(repo, "rev-parse", "refs/heads/feat/base"),
      policyVersion = 1,
      toolchainEnv = "test",
      gateMode = "strict",
      acceptedBy = "engine-auto",
      isProtectedTarget = false
    )
    assertEquals(outcome.status, "rejected")
    assertEquals(outcome.reasonCode, "TARGET_LINE_OCCUPIED")
  }

  test("G8. primary checkout holding the integration line is not counted as occupied") {
    val repo = initDispatchRepo("baseline-guard-g8", standPolicy)
    // fixture 主检出位于 dev/main；把集成分支检出在主检出（DOSTEL 型仓库）不算占用
    git(repo, "checkout", "feat/base")
    assertEquals(git(repo, "branch", "--show-current"), "feat/base")
    assertEquals(DeliveryMergeCoordinator.targetLineOccupied(repo, "feat/base").size, 0)
  }

  test("G9. policy without a mode field defaults to A (no binding, no worktree)") {
    val noModePolicy = """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base"}"""
    val repo = initDispatchRepo("baseline-guard-g9", noModePolicy)
    val seat = unwrap(
      ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = "709", delegateId = "delegate-kernel-fa999999", originDevice = "local", owner = "stand")
    )
    assertEquals(seat.mode, "A", "mode absent = A (author ruling 2026-12-14: default is A)")
    assertEquals(seat.ensured, None)
    assert(seat.policyFile.isDefined, "the policy file exists and must be surfaced even when its mode resolves to A")
    assert(!Files.exists(repo.resolve(".stand/worktrees")), "A must not create managed worktrees")
    assert(new ChangeQueueStore(repo).getBinding("709").isEmpty)
  }

  test("G10. unknown / non-string mode values are treated as A") {
    val unknownModePolicy = """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base","mode":"C"}"""
    val repo = initDispatchRepo("baseline-guard-g10", unknownModePolicy)
    val seat = unwrap(
      ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = "710", delegateId = "delegate-kernel-fa101010", originDevice = "local", owner = "stand")
    )
    assertEquals(seat.mode, "A", "unknown mode value = A (only explicit B binds)")
    assertEquals(seat.ensured, None)
    assert(!Files.exists(repo.resolve(".stand/worktrees")))

    val numericModePolicy = """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base","mode":123}"""
    val repo2 = initDispatchRepo("baseline-guard-g10b", numericModePolicy)
    val seat2 = unwrap(
      ChangeAcceptanceEngine.ensureWorkspace(repo2, taskId = "710b", delegateId = "delegate-kernel-fa101011", originDevice = "local", owner = "stand")
    )
    assertEquals(seat2.mode, "A", "non-string mode = unknown = A, never a decode refusal")
    assertEquals(seat2.ensured, None)
  }

  test("G11. dispatching from inside a worktree binds per the MAIN checkout policy (mode B) — never nested") {
    val repo = initDispatchRepo("baseline-guard-g11", standPolicy)
    val featBaseSha = git(repo, "rev-parse", "refs/heads/feat/base")
    val wtDir = repo.resolve(".stand/observer-seat")
    Files.createDirectories(wtDir.getParent)
    git(repo, "worktree", "add", "-b", "observer/seat", wtDir.toString, "dev/main")
    // 生产实态：策略文件 git-ignored，工作树里没有（本 fixture 里它被提交了，删掉以复现实态）
    Files.deleteIfExists(wtDir.resolve(".nebflow/branch-policy.json"))
    assert(!Files.exists(wtDir.resolve(".nebflow/branch-policy.json")), "fixture: policy must be absent inside the dispatch worktree")
    assert(Files.isRegularFile(repo.resolve(".nebflow/branch-policy.json")), "fixture: main checkout still holds the policy")

    val seat = unwrap(
      ChangeAcceptanceEngine.ensureWorkspace(wtDir, taskId = "711", delegateId = "delegate-kernel-fa111213", originDevice = "local", owner = "stand")
    )
    assertEquals(seat.mode, "B", "policy must resolve from the main checkout, not the dispatch worktree")
    // Windows 下 Files.createTempDirectory 可能给 8.3 短名（STAND-~3）；git 侧返回真实长名——
    // 比较一律走 toRealPath 归一（顺带大小写归一）。
    def realPathStr(p: Path): String = p.toRealPath().toString.replace('\\', '/').toLowerCase
    assertEquals(
      realPathStr(seat.mainRoot),
      realPathStr(repo),
      "seat anchor must be the main checkout root"
    )
    assertEquals(
      seat.policyFile.map(p => realPathStr(p)),
      Some(realPathStr(repo.resolve(".nebflow/branch-policy.json"))),
      "receipt surface: the actual policy file path used"
    )
    val ensured = seat.ensured.getOrElse(fail("expected B-mode binding resolved via the main checkout policy"))
    assert(
      realPathStr(Path.of(ensured.worktreePath)).startsWith(realPathStr(repo.resolve(".stand/worktrees"))),
      "managed worktree must live under the MAIN checkout, never nested inside the dispatch worktree"
    )
    assertEquals(git(Path.of(ensured.worktreePath), "rev-parse", "HEAD"), featBaseSha)
    assert(Files.isRegularFile(repo.resolve(s".stand/registry/${ensured.worktreeId}.json")), "registry lands in the main checkout")
    assert(new ChangeQueueStore(repo).getBinding("711").isDefined, "binding lands in the main checkout")
    assert(!Files.exists(wtDir.resolve(".stand/worktrees")), "no nested managed worktree inside the dispatch worktree")
  }

  test("G12. mode=B with missing explicit lines refuses and names the missing field (ruling c)") {
    val missingDev = """{"version":1,"integrationLine":"feat/base","mode":"B"}"""
    val repo = initDispatchRepo("baseline-guard-g12", missingDev)
    val err = ChangeAcceptanceEngine
      .ensureWorkspace(repo, taskId = "712", delegateId = "delegate-kernel-fa121314", originDevice = "local", owner = "stand")
      .fold(identity, seat => fail(s"Expected refusal, got $seat"))
    assert(err.contains("BRANCH_POLICY_MODE_B_INCOMPLETE"), s"unexpected error: $err")
    assert(err.contains("developmentLine"), s"error must name the missing field: $err")
    assert(!err.contains("integrationLine must be non-empty"), "must not surface as a generic decode failure")
    assert(!Files.exists(repo.resolve(".stand/worktrees")))
    assert(new ChangeQueueStore(repo).getBinding("712").isEmpty)

    val missingInt = """{"version":1,"developmentLine":"feat/base","mode":"B"}"""
    val repo2 = initDispatchRepo("baseline-guard-g12b", missingInt)
    val err2 = ChangeAcceptanceEngine
      .ensureWorkspace(repo2, taskId = "712b", delegateId = "delegate-kernel-fa121315", originDevice = "local", owner = "stand")
      .fold(identity, seat => fail(s"Expected refusal, got $seat"))
    assert(err2.contains("BRANCH_POLICY_MODE_B_INCOMPLETE"), s"unexpected error: $err2")
    assert(err2.contains("integrationLine"), s"error must name the missing field: $err2")
    assert(!Files.exists(repo2.resolve(".stand/worktrees")))
    assert(new ChangeQueueStore(repo2).getBinding("712b").isEmpty)
  }

  test("G13. pin: policy-less / non-B projects are never auto-worktree'd (author ruling 2026-12-14)") {
    val variants: List[(String, String | Null)] = List(
      "no-policy" -> null,
      "explicit-A" -> """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base","mode":"A"}""",
      "unknown-mode" -> """{"version":1,"integrationLine":"feat/base","developmentLine":"feat/base","mode":"whatever"}"""
    )
    variants.foreach { case (label, policyJson) =>
      val repo = initDispatchRepo(s"baseline-guard-g13-$label", policyJson)
      val seat = unwrap(
        ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = "713", delegateId = "delegate-kernel-fa141516", originDevice = "local", owner = "stand")
      )
      assertEquals(seat.mode, "A", s"$label: seat must default to A")
      assertEquals(seat.ensured, None, s"$label: must not bind")
      assert(!Files.exists(repo.resolve(".stand/worktrees")), s"$label: must not create managed worktrees")
      assert(new ChangeQueueStore(repo).getBinding("713").isEmpty, s"$label: must not write bindings")
    }
  }

end WorktreeBaselineGuardSpec
