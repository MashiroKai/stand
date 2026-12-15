package nebflow.core.project

import munit.FunSuite
import nebflow.core.delegate.DelegateRegistry
import nebflow.core.project.ChangeQueueModels.*
import nebflow.shared.PathUtil

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.security.MessageDigest
import scala.jdk.CollectionConverters.*

/**
 * #4789（2026-12-14）绑定账订正批守卫（WorktreeBaselineGuardSpec 同代守卫面）：
 * - 订正子命令只走引擎双写（bindings 权威 + registry 投影），审计 JSONL 留痕；
 * - dry-run 必须零写入（字节级快照断言）；
 * - 未知 id、非终态任务、树仍在的 released 翻转一律拒绝；
 * - 受支持 rebranch：一次操作双写两账 + 树内改名，绕过者由 audit 报违规；
 * - 完成钩子三校验自愈：targetLine 漂移改按政策线、binding 分支无真实工作改用树分支、
 *   binding_id 两账错位拒绝入队；bug 系热修（bug/ 前缀分支）的 main 目标保留。
 */
class BindingLedgerGuardSpec extends FunSuite:

  private def unwrap[A, B](e: Either[A, B]): B =
    e.fold(err => fail(s"Unexpected Left($err)"), identity)

  private def git(dir: Path, args: String*): String =
    val proc = new ProcessBuilder(("git" +: "-C" +: dir.toString +: args)*).redirectErrorStream(true).start()
    val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    assertEquals(proc.waitFor(), 0, s"git ${args.mkString(" ")} failed: $out")
    out

  // P0 派发座位机制（2026-12-14 12:24 裁定）：缺省 A（不建树不绑定），夹具显式 mode=B。
  private val standPolicy =
    """{"version":1,"mode":"B","integrationLine":"feat/base","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main","release*"],"acceptCheck":"echo gate-ok"}"""

  private def initRepo(name: String): Path =
    val repo = Files.createTempDirectory(name)
    git(repo, "init")
    git(repo, "config", "user.email", "test@stand.local")
    git(repo, "config", "user.name", "Stand Test")
    Files.writeString(repo.resolve("README.md"), "base\n", StandardCharsets.UTF_8)
    Files.createDirectories(repo.resolve(".nebflow"))
    Files.writeString(repo.resolve(".nebflow/branch-policy.json"), standPolicy, StandardCharsets.UTF_8)
    git(repo, "add", ".")
    git(repo, "commit", "-m", "initial")
    git(repo, "branch", "-M", "main")
    git(repo, "checkout", "-b", "feat/base")
    Files.writeString(repo.resolve("feat-base.txt"), "feat/base\n", StandardCharsets.UTF_8)
    git(repo, "add", "feat-base.txt")
    git(repo, "commit", "-m", "feat/base work")
    repo

  /** 任务账沙箱：dataRoot 重定向到临时目录，绝不碰真实 ~/.nebflow/tasks-v2.json。 */
  private def withDataRoot[A](body: => A): A =
    val prev = PathUtil.dataRoot
    val tmp = Files.createTempDirectory("binding-guard-data")
    PathUtil.setDataRoot(os.Path(tmp.toString))
    try body
    finally PathUtil.setDataRoot(prev)

  /** 开任务账条目（open）+ 派发托管树（binding + registry 双写）。 */
  private def openTaskWithTree(repo: Path, title: String): (String, ChangeAcceptanceEngine.EnsuredWorkspace) =
    val ledger = TaskLedgerStore.open()
    val tid = unwrap(ledger.createSyncReturningId(title = title, actor = "test")).trim
    val seat = unwrap(
      ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = tid, delegateId = s"delegate-kernel-$tid-x", originDevice = "local", owner = "stand")
    )
    val ensured = seat.ensured.getOrElse(fail(s"mode=${seat.mode}: fixture policy (feat/base integration) must yield a bound tree"))
    (tid, ensured)

  private def digestTree(root: Path): Map[String, String] =
    def walk(dir: Path, prefix: String, acc: Map[String, String]): Map[String, String] =
      val stream = Files.list(dir)
      try
        stream.toArray.map(_.asInstanceOf[Path]).foldLeft(acc) { (m, p) =>
          val rel = prefix + p.getFileName.toString
          if Files.isDirectory(p) then walk(p, rel + "/", m)
          else m.updated(rel, MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(p)).map("%02x".format(_)).mkString)
        }
      finally stream.close()
    walk(root, "", Map.empty)

  /** 释放托管树必须走 git 的 worktree 反注册（树是 `git worktree add` 造的真链树，
    * 裸文件遍历删不净 .git 管理内容——C6/C7 曾因此 DirectoryNotEmpty 红过）。 */
  private def reclaimTree(repo: Path, tree: Path): Unit = {
    git(repo, "worktree", "remove", "--force", tree.toString)
    git(repo, "worktree", "prune")
    assert(!Files.exists(tree), s"worktree must be gone: $tree")
  }

  private def registryJson(repo: Path, worktreeId: String): Map[String, String] =
    val raw = Files.readString(repo.resolve(s".stand/registry/$worktreeId.json"), StandardCharsets.UTF_8)
    io.circe.parser.parse(raw).toOption.flatMap(_.asObject).getOrElse(fail(s"registry not JSON: $raw"))
      .toMap.map { (k, v) => k -> (v.asString.getOrElse(v.noSpaces)) }

  test("C1. unknown task id is refused, never corrected blind") {
    withDataRoot {
      val repo = initRepo("binding-c1")
      val err = ChangeAcceptanceEngine.bindingCorrect(
        repo,
        ChangeAcceptanceEngine.BindingCorrectInput(taskId = "99999", setTargetLine = Some("feat/base"), reason = "t")
      ).fold(identity, _ => fail("expected Left"))
      assert(err.contains("TASK_BINDING_NOT_FOUND"), err)
    }
  }

  test("C2. field correction on a non-terminal (open) task is refused") {
    withDataRoot {
      val repo = initRepo("binding-c2")
      val (tid, _) = openTaskWithTree(repo, "c2 open task")
      val err = ChangeAcceptanceEngine.bindingCorrect(
        repo,
        ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, setTargetLine = Some("feat/base"), reason = "t")
      ).fold(identity, _ => fail("expected Left"))
      assert(err.contains("TASK_NOT_TERMINAL"), err)
    }
  }

  test("C3. dry-run prints the plan and writes nothing (byte-level snapshot)") {
    withDataRoot {
      val repo = initRepo("binding-c3")
      val ledger = TaskLedgerStore.open()
      val (tid, _) = openTaskWithTree(repo, "c3 task")
      unwrap(ledger.completeSync(tid, actor = "test"))
      val standDir = repo.resolve(".stand")
      val before = digestTree(standDir)
      val report = unwrap(
        ChangeAcceptanceEngine.bindingCorrect(
          repo,
          ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, setTargetLine = Some("feat/base"), reason = "dry", dryRun = true)
        )
      )
      assert(report.dryRun)
      assertEquals(digestTree(standDir), before, "dry-run must not touch any ledger byte")
    }
  }

  test("C4. field correction dual-writes both ledgers and appends the audit trail") {
    withDataRoot {
      val repo = initRepo("binding-c4")
      val ledger = TaskLedgerStore.open()
      val (tid, ensured) = openTaskWithTree(repo, "c4 task")
      unwrap(ledger.completeSync(tid, actor = "test"))
      val report = unwrap(
        ChangeAcceptanceEngine.bindingCorrect(
          repo,
          ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, setTargetLine = Some("refs/heads/feat/base"), reason = "align dispatch intent with policy", dryRun = false)
        )
      )
      assertEquals(report.dryRun, false)
      assertEquals(report.bindingAfter.targetLine, "refs/heads/feat/base")
      val reg = registryJson(repo, ensured.worktreeId)
      assertEquals(reg.getOrElse("target_line", ""), "refs/heads/feat/base", "registry projection must follow the authoritative correction")
      val auditFile = repo.resolve(".stand/change-queue/bindings-corrections.jsonl")
      val lines = Files.readAllLines(auditFile, StandardCharsets.UTF_8).asScala.toList
      assert(lines.exists(l => l.contains("\"kind\":\"binding-correct\"") && l.contains(s"\"taskId\":\"$tid\"")), lines.mkString("\n"))
    }
  }

  test("C5. release is refused while the bound tree still exists") {
    withDataRoot {
      val repo = initRepo("binding-c5")
      val ledger = TaskLedgerStore.open()
      val (tid, ensured) = openTaskWithTree(repo, "c5 task")
      unwrap(ledger.completeSync(tid, actor = "test"))
      val err = ChangeAcceptanceEngine.bindingCorrect(
        repo,
        ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, release = true, reason = "t", dryRun = false)
      ).fold(identity, _ => fail("expected Left"))
      assert(err.contains("RELEASE_TREE_STILL_EXISTS"), err)
      assert(Files.isDirectory(Path.of(ensured.worktreePath)))
    }
  }

  test("C6. release after the tree is gone flips both ledgers the releaseBinding way") {
    withDataRoot {
      val repo = initRepo("binding-c6")
      val ledger = TaskLedgerStore.open()
      val (tid, ensured) = openTaskWithTree(repo, "c6 task")
      unwrap(ledger.completeSync(tid, actor = "test"))
      reclaimTree(repo, Path.of(ensured.worktreePath))
      val report = unwrap(
        ChangeAcceptanceEngine.bindingCorrect(
          repo,
          ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, release = true, reason = "A-class: tree reclaimed", dryRun = false)
        )
      )
      assertEquals(report.bindingAfter.lifecycle, "completed")
      assertEquals(report.bindingAfter.state, "released")
      assertEquals(report.registryStateAfter, "released")
      val reg = registryJson(repo, ensured.worktreeId)
      assertEquals(reg.getOrElse("state", ""), "released")
      assert(reg.getOrElse("released_at", "").nonEmpty, "released_at must be recorded like releaseBinding does")
    }
  }

  test("C7. zombie close-out flips the task ledger only when the tree is gone") {
    withDataRoot {
      val repo = initRepo("binding-c7")
      val (tid, ensured) = openTaskWithTree(repo, "c7 zombie")
      val liveErr = ChangeAcceptanceEngine.bindingCorrect(
        repo,
        ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, closeTask = true, reason = "t", dryRun = false)
      ).fold(identity, _ => fail("expected Left"))
      assert(liveErr.contains("LEDGER_FLIP_TREE_STILL_EXISTS"), liveErr)
      reclaimTree(repo, Path.of(ensured.worktreePath))
      val report = unwrap(
        ChangeAcceptanceEngine.bindingCorrect(
          repo,
          ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, closeTask = true, reason = "zombie: tree reclaimed, session long dead", dryRun = false)
        )
      )
      assertEquals(report.taskStatusAfter, "closed")
      assertEquals(TaskLedgerStore.open().findSync(tid).map(_.status), Some(TaskLedgerStore.Status.Closed))
    }
  }

  test("C8. fresh-worktree creation aborts when the resolved working branch collides with a baseline line (P0 #4803 hand-off)") {
    withDataRoot {
      val repo = initRepo("binding-c8")
      // 政策线的 integrationLine 定成 delegate 前缀分支，制造可触发碰撞（现实里 targetLine 是
      // main/feat 系，delegate/<id> 永不相等——这条守卫只能这样钉住语义）。
      val delegateId = "delegate-collision-x"
      val collideLine = s"delegate/$delegateId"
      Files.writeString(
        repo.resolve(".nebflow/branch-policy.json"),
        s"""{"version":1,"mode":"B","integrationLine":"$collideLine","developmentLine":"feat/base","mergeOnComplete":true,"protectedTargets":["main"],"acceptCheck":"echo gate-ok"}""",
        StandardCharsets.UTF_8
      )
      val err = ChangeAcceptanceEngine.ensureWorkspace(repo, taskId = "task-c8", delegateId = delegateId, originDevice = "local", owner = "stand")
        .fold(identity, _ => fail("expected Left: colliding working branch must refuse to bind"))
      assert(err.contains("TARGET_LINE_AS_WORKING_BRANCH"), err)
      // 中止必须发生在任何落盘之前：无树、无 binding、无 registry 行。
      val wtDir = repo.resolve(".stand/worktrees")
      assert(!Files.isDirectory(wtDir) || !Files.list(wtDir).toArray.map(_.asInstanceOf[Path]).exists(_.getFileName.toString.startsWith("task-task-c8")), "no worktree dir may be created")
      assertEquals(new ChangeQueueStore(repo).getBinding("task-c8"), None, "no binding may be written")
      assert(!Files.exists(repo.resolve(".stand/registry/task-task-c8-x.json")), "no registry row may be written")
    }
  }

  test("R1. rebranch renames the tree and dual-writes both ledgers with audit; dry-run touches nothing") {
    withDataRoot {
      val repo = initRepo("rebranch-r1")
      val (_, ensured) = openTaskWithTree(repo, "r1 task")
      val tree = Path.of(ensured.worktreePath)
      val dry = unwrap(
        ChangeAcceptanceEngine.rebranchWorkspace(repo, taskId = ensured.binding.taskId, newBranch = "feat/renamed-work", reason = "t", dryRun = true)
      )
      assert(dry.dryRun)
      assertEquals(git(tree, "branch", "--show-current"), "delegate/delegate-kernel-" + ensured.binding.taskId + "-x", "dry-run must not rename")
      val report = unwrap(
        ChangeAcceptanceEngine.rebranchWorkspace(repo, taskId = ensured.binding.taskId, newBranch = "feat/renamed-work", reason = "descriptive branch name", dryRun = false)
      )
      assertEquals(report.treeRebranched, true)
      assertEquals(git(tree, "branch", "--show-current"), "feat/renamed-work")
      assertEquals(new ChangeQueueStore(repo).getBinding(ensured.binding.taskId).map(_.branch), Some(Some("feat/renamed-work")), "authoritative binding.branch must follow the rebranch")
      val reg = registryJson(repo, ensured.worktreeId)
      assertEquals(reg.getOrElse("branch", ""), "feat/renamed-work")
      val auditLines = Files.readAllLines(repo.resolve(".stand/change-queue/bindings-corrections.jsonl"), StandardCharsets.UTF_8).asScala.toList
      assert(auditLines.exists(l => l.contains("\"kind\":\"rebranch\"") && l.contains("\"toBranch\":\"feat/renamed-work\"")), auditLines.mkString("\n"))
    }
  }

  test("R2. rebranch refuses the integration line, an existing branch, and a dirty tree") {
    withDataRoot {
      val repo = initRepo("rebranch-r2")
      val (_, ensured) = openTaskWithTree(repo, "r2 task")
      val targetLineErr = ChangeAcceptanceEngine.rebranchWorkspace(repo, taskId = ensured.binding.taskId, newBranch = "feat/base", reason = "t")
        .fold(identity, _ => fail("expected Left"))
      assert(targetLineErr.contains("REBRANCH_TARGET_LINE"), targetLineErr)
      val existsErr = ChangeAcceptanceEngine.rebranchWorkspace(repo, taskId = ensured.binding.taskId, newBranch = "main", reason = "t")
        .fold(identity, _ => fail("expected Left"))
      // main 过不了名门（feat/* bug/* 才合法）——名门先于目标线判定，引擎门序如此。
      assert(existsErr.contains("REBRANCH_ILLEGAL_NAME"), existsErr)
      git(repo, "branch", "feat/dupe")
      val dupeErr = ChangeAcceptanceEngine.rebranchWorkspace(repo, taskId = ensured.binding.taskId, newBranch = "feat/dupe", reason = "t")
        .fold(identity, _ => fail("expected Left"))
      assert(dupeErr.contains("REBRANCH_BRANCH_EXISTS"), dupeErr)
      val tree = Path.of(ensured.worktreePath)
      Files.writeString(tree.resolve("wip.txt"), "uncommitted\n", StandardCharsets.UTF_8)
      val dirtyErr = ChangeAcceptanceEngine.rebranchWorkspace(repo, taskId = ensured.binding.taskId, newBranch = "feat/clean-rename", reason = "t")
        .fold(identity, _ => fail("expected Left"))
      assert(dirtyErr.contains("REBRANCH_DIRTY"), dirtyErr)
    }
  }

  private def completionRec(repo: Path, ensured: ChangeAcceptanceEngine.EnsuredWorkspace, branch: Option[String]): DelegateRegistry.Record =
    DelegateRegistry.Record(
      id = "delegate-kernel-zz999999",
      executor = "builtin",
      cwd = ensured.worktreePath,
      project = Some("stand"),
      taskId = Some(ensured.binding.taskId),
      parentSessionId = "root-1",
      title = "hook drift test",
      createdAt = 1L,
      branch = branch,
      worktree = Some(ensured.worktreePath),
      baseBranch = Some(ensured.targetLine),
      baseSha = Some(ensured.baseSha),
      projectWorkspace = Some(repo.toString)
    )

  test("H1. completion hook re-targets a drifted binding targetLine to the policy line") {
    withDataRoot {
      val repo = initRepo("hook-h1")
      val ledger = TaskLedgerStore.open()
      val (tid, ensured) = openTaskWithTree(repo, "h1 task")
      unwrap(ledger.completeSync(tid, actor = "test"))
      val tree = Path.of(ensured.worktreePath)
      Files.writeString(tree.resolve("work.txt"), "work\n", StandardCharsets.UTF_8)
      git(tree, "add", "work.txt")
      git(tree, "commit", "-m", "real work")
      // 用订正子命令本身构造漂移态（合法的 fixture 构造路径）：binding.targetLine 指向 main。
      unwrap(ChangeAcceptanceEngine.bindingCorrect(repo, ChangeAcceptanceEngine.BindingCorrectInput(taskId = tid, setTargetLine = Some("main"), reason = "fixture drift", dryRun = false)))
      val featBaseSha = git(repo, "rev-parse", "refs/heads/feat/base")
      val ack = unwrap(ChangeAcceptanceEngine.submitOnDelegateCompleted(completionRec(repo, ensured, branch = Some(ensured.sourceBranch))).get)
      assertEquals(ack.change.targetRef, "refs/heads/feat/base", "stale binding targetLine must not steer the enqueue target")
      assertEquals(git(repo, "rev-parse", "refs/heads/feat/base"), featBaseSha)
    }
  }

  test("H2. completion hook uses the tree's actual branch when the binding branch carries no work") {
    withDataRoot {
      val repo = initRepo("hook-h2")
      val (_, ensured) = openTaskWithTree(repo, "h2 task")
      val tree = Path.of(ensured.worktreePath)
      // 树内带外改名（旧习惯，绕过 rebranch）：真实工作落在 feat/manual。
      git(tree, "checkout", "-b", "feat/manual")
      Files.writeString(tree.resolve("manual.txt"), "manual\n", StandardCharsets.UTF_8)
      git(tree, "add", "manual.txt")
      git(tree, "commit", "-m", "manual work")
      val ack = unwrap(ChangeAcceptanceEngine.submitOnDelegateCompleted(completionRec(repo, ensured, branch = Some(ensured.sourceBranch))).get)
      assertEquals(ack.change.revisions.headOption.map(_.sourceBranch), Some("feat/manual"), "0-ahead binding branch must fall back to the tree's actual working branch")
      assertEquals(ack.change.targetRef, "refs/heads/feat/base")
    }
  }

  test("H3. completion hook refuses a crossed projection (binding_id mismatch)") {
    withDataRoot {
      val repo = initRepo("hook-h3")
      val (_, ensured) = openTaskWithTree(repo, "h3 task")
      val tree = Path.of(ensured.worktreePath)
      Files.writeString(tree.resolve("w.txt"), "w\n", StandardCharsets.UTF_8)
      git(tree, "add", "w.txt")
      git(tree, "commit", "-m", "work")
      // fixture 直接改写投影行（测试沙箱内合法）：制造两账 binding_id 错位。
      val regFile = repo.resolve(s".stand/registry/${ensured.worktreeId}.json")
      val raw = Files.readString(regFile, StandardCharsets.UTF_8)
      val crossed = raw.replace(s"\"binding_id\" : \"${ensured.binding.bindingId}\"", "\"binding_id\" : \"bind-crossed-0000\"")
      Files.writeString(regFile, crossed, StandardCharsets.UTF_8)
      val err = ChangeAcceptanceEngine.submitOnDelegateCompleted(completionRec(repo, ensured, branch = Some(ensured.sourceBranch))).get
        .fold(identity, _ => fail("expected Left"))
      assert(err.contains("BINDING_ID_MISMATCH"), err)
    }
  }

  test("H4. a bug/* hotfix keeps its main targetLine through the completion hook") {
    withDataRoot {
      val repo = initRepo("hook-h4")
      val mainSha = git(repo, "rev-parse", "refs/heads/main")
      git(repo, "checkout", "-b", "bug/hotfix-x", "refs/heads/main")
      Files.writeString(repo.resolve("hotfix.txt"), "hotfix\n", StandardCharsets.UTF_8)
      git(repo, "add", "hotfix.txt")
      git(repo, "commit", "-m", "hotfix work")
      // bug/* 热修绑定由 bindTask 直接构造（targetLine=main 合法）。
      val store = new ChangeQueueStore(repo)
      unwrap(
        ChangeAcceptanceEngine.bindTask(
          store = store,
          taskId = "601",
          repoId = repo.toString,
          originDevice = "local",
          workspaceId = "task-601-t",
          worktreePath = None,
          branch = Some("bug/hotfix-x"),
          baseSha = Some(mainSha),
          lifecycle = "active",
          owner = "stand",
          delegate = "delegate:hotfix-one",
          worktreeId = "task-601-t",
          targetLine = "main"
        )
      )
      val rec = DelegateRegistry.Record(
        id = "delegate-hotfix-one",
        executor = "builtin",
        cwd = repo.toString,
        project = Some("stand"),
        taskId = Some("601"),
        parentSessionId = "root-1",
        title = "hotfix",
        createdAt = 1L,
        branch = Some("bug/hotfix-x"),
        worktree = None,
        baseBranch = None,
        baseSha = None,
        projectWorkspace = Some(repo.toString)
      )
      val ack = unwrap(ChangeAcceptanceEngine.submitOnDelegateCompleted(rec).get)
      assertEquals(ack.change.targetRef, "refs/heads/main", "bug/* hotfix must keep its main target")
    }
  }
