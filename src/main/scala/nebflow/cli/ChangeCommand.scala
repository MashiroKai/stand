package nebflow.cli

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.project.{ChangeAcceptanceEngine, ChangeQueueModels, ChangeQueueStore, DeliveryMergeCoordinator}

import java.nio.charset.StandardCharsets
import java.nio.file.{Path, Paths}

/**
 * `stand change` CLI — agent-facing entry point for submitting change requests
 * and querying task bindings / spec reverse index without touching authoritative refs.
 */
object ChangeCommand extends CliCommand:

  def name = "change"
  def description = "Submit change requests and query task/spec bindings"

  def examples: List[String] = List(
    "stand change submit --task 101 --spec CAE-SCN-101 --json",
    "stand change status --id chg-12345678 --json",
    "stand change task-query --task 101 --json",
    "stand change spec-query --spec CAE-SCN-101 --json"
  )

  private def resolveRepoWorkspace(explicit: Option[String]): Path =
    val raw = explicit.map(_.trim).filter(_.nonEmpty).map(Paths.get(_)).getOrElse(Paths.get("").toAbsolutePath)
    val norm = raw.toAbsolutePath.normalize
    val str = norm.toString.replace('\\', '/')
    val idx = str.indexOf("/.stand/worktrees/")
    if idx > 0 then Paths.get(str.substring(0, idx)).toAbsolutePath.normalize
    else norm

  private def git(dir: Path, args: List[String]): Either[String, String] =
    try
      val process = new ProcessBuilder(("git" :: "-C" :: dir.toString :: args)*).redirectErrorStream(true).start()
      val output = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
      if process.waitFor() == 0 then Right(output) else Left(output)
    catch case e: Exception => Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))

  private object SubmitSub extends CliSubcommand:
    def name = "submit"
    def description = "Submit a change request into ChangeAcceptanceEngine (never mutates target ref)"

    def params = List(
      CliParam("task", description = "Task ID"),
      CliParam("spec", description = "Primary Spec ID", required = true),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path"),
      CliParam("target", description = "Target branch or ref (defaults to TaskBinding / BranchPolicy)"),
      CliParam("branch", description = "Source branch (defaults to TaskBinding / current HEAD branch)"),
      CliParam("sha", description = "Source commit SHA (defaults to branch tip)"),
      CliParam("project", short = Some('p'), description = "Project name"),
      CliParam(
        "spec-op",
        description = "Spec operation: reference | add | replace | retire",
        default = Some("reference")
      ),
      CliParam("retired-by", description = "OpenSpec change reference when --spec-op=retire"),
      CliParam("by", description = "Submitted-by delegate address (defaults to TaskBinding.delegate)"),
      CliParam("note", description = "Optional change note"),
      CliParam("idempotency-key", description = "Idempotency key")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      val taskId = ctx.args.getOrElse("task", "").trim
      val specId = ctx.args.getOrElse("spec", "").trim
      val specOpStr = ctx.args.getOrElse("spec-op", "reference").trim.toLowerCase
      val retiredBy = ctx.args.get("retired-by").map(_.trim).filter(_.nonEmpty)

      ChangeQueueModels.SpecRefOp.values.find(_.value == specOpStr) match
        case None =>
          CliResult.Error(s"Unknown --spec-op '$specOpStr'")
        case Some(specOp) =>
          val store = new ChangeQueueStore(repoRoot)
          val bindingOpt = if taskId.nonEmpty then store.getBinding(taskId) else None
          val sourceBranch = ctx.args
            .get("branch")
            .map(_.trim)
            .filter(_.nonEmpty)
            .orElse(bindingOpt.map(_.sourceBranch).filter(_.nonEmpty))
            .orElse(git(repoRoot, List("rev-parse", "--abbrev-ref", "HEAD")).toOption)
            .getOrElse("")
          val targetLine = ctx.args
            .get("target")
            .map(_.trim)
            .filter(_.nonEmpty)
            .orElse(bindingOpt.map(_.targetLine).filter(_.nonEmpty))
            .getOrElse(
              DeliveryMergeCoordinator.resolvePolicy(repoRoot, None).map(_.integrationLine).getOrElse("feat/base")
            )
          val sourceShaRes = ctx.args.get("sha").map(_.trim).filter(_.nonEmpty) match
            case Some(s) => Right(s)
            case None if sourceBranch.nonEmpty =>
              git(repoRoot, List("rev-parse", "--verify", s"refs/heads/$sourceBranch^{commit}"))
                .orElse(git(repoRoot, List("rev-parse", "--verify", "HEAD^{commit}")))
            case None =>
              git(repoRoot, List("rev-parse", "--verify", "HEAD^{commit}"))

          sourceShaRes match
            case Left(err) =>
              CliResult.Error(s"Cannot resolve source SHA: $err")
            case Right(sourceSha) =>
              val repoId = bindingOpt.map(_.repoId).filter(_.nonEmpty).getOrElse(repoRoot.toString.replace('\\', '/'))
              val worktreeId = bindingOpt.map(_.worktreeId).filter(_.nonEmpty).getOrElse(s"task-$taskId")
              val project = ctx.args
                .get("project")
                .map(_.trim)
                .filter(_.nonEmpty)
                .orElse(bindingOpt.map(_.owner).filter(_.nonEmpty))
                .getOrElse("stand")
              val submittedBy = ctx.args
                .get("by")
                .map(_.trim)
                .filter(_.nonEmpty)
                .orElse(bindingOpt.map(_.delegate).filter(_.nonEmpty))
                .getOrElse("")
              val idemKey = ctx.args
                .get("idempotency-key")
                .map(_.trim)
                .filter(_.nonEmpty)
                .getOrElse(s"cli:$taskId:$specId:$sourceSha")
              val specRefs =
                List(ChangeQueueModels.SpecRef(specId = specId, op = specOp, retiredByOpenSpec = retiredBy))
              val input = ChangeAcceptanceEngine.SubmitInput(
                repoId = repoId,
                project = project,
                taskId = taskId,
                worktreeId = worktreeId,
                originDevice = bindingOpt.map(_.originDevice).filter(_.nonEmpty).getOrElse("local"),
                workspaceId = worktreeId,
                targetRef = ChangeAcceptanceEngine.normalizeFullRef(targetLine),
                sourceBranch = sourceBranch,
                sourceSha = sourceSha,
                specId = specId,
                constraints = Nil,
                idempotencyKey = idemKey,
                note = ctx.args.get("note"),
                specRefs = specRefs,
                submittedBy = submittedBy
              )
              ChangeAcceptanceEngine.submitChange(repoRoot, input) match
                case Left(err) =>
                  CliResult.Error(err)
                case Right(ack) =>
                  if ctx.json then
                    CliResult.Json(
                      Json.obj(
                        "protocolVersion" -> 1.asJson,
                        "changeId" -> ack.change.changeId.asJson,
                        "revision" -> ack.change.currentRevision.asJson,
                        "status" -> ack.change.status.value.asJson,
                        "reasonCode" -> ack.change.reasonCode.asJson,
                        "enqueued" -> ack.enqueued.asJson,
                        "idempotentReplay" -> ack.idempotentReplay.asJson,
                        "targetRef" -> ack.change.targetRef.asJson,
                        "sourceBranch" -> sourceBranch.asJson,
                        "sourceSha" -> sourceSha.asJson,
                        "submittedBy" -> submittedBy.asJson,
                        "specRefs" -> specRefs.asJson
                      )
                    )
                  else
                    CliResult.Text(
                      List(
                        s"Submitted change ${ack.change.changeId} r${ack.change.currentRevision} (${ack.change.status.value}) -> ${ack.change.targetRef}"
                      )
                    )
    }

  private object StatusSub extends CliSubcommand:
    def name = "status"
    def description = "Query change request status"

    def params = List(
      CliParam("id", description = "Change ID", required = true),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      val changeId = ctx.args.getOrElse("id", "").trim
      ChangeAcceptanceEngine.statusOf(repoRoot, changeId) match
        case None => CliResult.Error(s"Change not found: $changeId")
        case Some(resp) =>
          if ctx.json then CliResult.Json(resp.asJson)
          else CliResult.Text(List(s"${resp.changeId} r${resp.revision}: ${resp.status} (${resp.reasonCode})"))
    }

  private object ListSub extends CliSubcommand:
    def name = "list"
    def description = "List change requests"

    def params = List(
      CliParam("target", description = "Filter by target ref"),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      val targetFilter =
        ctx.args.get("target").map(_.trim).filter(_.nonEmpty).map(ChangeAcceptanceEngine.normalizeFullRef)
      val store = new ChangeQueueStore(repoRoot)
      val changes = store.listChanges().filter(c => targetFilter.forall(_ == c.targetRef))
      if ctx.json then CliResult.Json(Json.obj("changes" -> changes.asJson))
      else if changes.isEmpty then CliResult.Text(List("No changes."))
      else
        CliResult.Text(
          changes.map(c =>
            s"${c.changeId} r${c.currentRevision} ${c.status.value} -> ${c.targetRef} (task=${c.taskId})"
          )
        )
    }

  private object TaskQuerySub extends CliSubcommand:
    def name = "task-query"
    def description = "Query worktree/branch/baseSha/targetLine/delegate for a taskId"

    def params = List(
      CliParam("task", description = "Task ID", required = true),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      val taskId = ctx.args.getOrElse("task", "").trim
      ChangeAcceptanceEngine.queryByTaskId(repoRoot, taskId) match
        case None => CliResult.Error(s"TaskBinding not found: $taskId")
        case Some(res) =>
          if ctx.json then CliResult.Json(res.asJson)
          else
            CliResult.Text(
              List(
                s"task=${res.taskId} worktree=${res.worktreePath} branch=${res.sourceBranch} baseSha=${res.baseSha} target=${res.targetLine} delegate=${res.delegate} state=${res.state}"
              )
            )
    }

  private object SpecQuerySub extends CliSubcommand:
    def name = "spec-query"
    def description = "Query reverse index for a spec ID"

    def params = List(
      CliParam("spec", description = "Spec ID", required = true),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      val specId = ctx.args.getOrElse("spec", "").trim
      val hits = ChangeAcceptanceEngine.queryBySpecId(repoRoot, specId)
      if ctx.json then CliResult.Json(Json.obj("specId" -> specId.asJson, "entries" -> hits.asJson))
      else if hits.isEmpty then CliResult.Text(List(s"No changes referencing spec $specId"))
      else
        CliResult.Text(
          hits.map(h =>
            s"${h.specId} op=${h.op} by=${h.submittedBy} change=${h.changeId} r${h.revision} round=${h.roundNumber.getOrElse(0L)} landed=${h.landed}"
          )
        )
    }

  private object BindingCorrectSub extends CliSubcommand:
    def name = "binding-correct"

    def description =
      "Correct a terminal task's binding ledgers via the engine dual-write (bindings authoritative + registry projection), with audit JSONL; default is dry-run (zero writes), pass --apply to write"

    def params = List(
      CliParam("task", description = "Task ID", required = true),
      CliParam("set-target-line", description = "Correct targetLine (registry target_line follows)"),
      CliParam("set-base-sha", description = "Correct baseSha (registry base_sha follows)"),
      CliParam("set-source-branch", description = "Correct sourceBranch (registry branch follows)"),
      CliParam(
        "release",
        isFlag = true,
        description = "Flip to released (requires the bound tree to be gone and a terminal task)"
      ),
      CliParam(
        "complete-task",
        isFlag = true,
        description = "Mark the task-ledger entry completed (zombie close-out; requires the tree gone)"
      ),
      CliParam(
        "close-task",
        isFlag = true,
        description = "Mark the task-ledger entry closed/voided (zombie close-out; requires the tree gone)"
      ),
      CliParam("reason", description = "Why this correction (written to the audit trail)", required = true),
      CliParam("actor", description = "Who runs this (audit trail)", default = Some("author")),
      CliParam(
        "apply",
        isFlag = true,
        description = "Actually write; without this flag the command is a zero-write dry-run"
      ),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      def flag(name: String): Boolean = ctx.args.get(name).contains("true")
      def opt(name: String): Option[String] = ctx.args.get(name).map(_.trim).filter(_.nonEmpty)
      val input = ChangeAcceptanceEngine.BindingCorrectInput(
        taskId = ctx.args.getOrElse("task", "").trim,
        setTargetLine = opt("set-target-line"),
        setBaseSha = opt("set-base-sha"),
        setSourceBranch = opt("set-source-branch"),
        release = flag("release"),
        completeTask = flag("complete-task"),
        closeTask = flag("close-task"),
        reason = ctx.args.getOrElse("reason", "").trim,
        actor = ctx.args.getOrElse("actor", "author").trim,
        dryRun = !flag("apply")
      )
      ChangeAcceptanceEngine.bindingCorrect(repoRoot, input) match
        case Left(err) => CliResult.Error(err)
        case Right(report) =>
          val lines = List(
            s"task=${report.taskId} dryRun=${report.dryRun}",
            s"binding before: lifecycle=${report.bindingBefore.lifecycle} state=${report.bindingBefore.state} target=${report.bindingBefore.targetLine} branch=${report.bindingBefore.sourceBranch} baseSha=${report.bindingBefore.baseSha.getOrElse("")}",
            s"binding after : lifecycle=${report.bindingAfter.lifecycle} state=${report.bindingAfter.state} target=${report.bindingAfter.targetLine} branch=${report.bindingAfter.sourceBranch} baseSha=${report.bindingAfter.baseSha.getOrElse("")}",
            s"registry: present=${report.registryPresent} state ${report.registryStateBefore} -> ${report.registryStateAfter}",
            s"task ledger: ${report.taskStatusBefore} -> ${report.taskStatusAfter}"
          )
          if ctx.json then
            CliResult.Json(
              Json.obj(
                "taskId" -> report.taskId.asJson,
                "dryRun" -> report.dryRun.asJson,
                "bindingBefore" -> report.bindingBefore.asJson,
                "bindingAfter" -> report.bindingAfter.asJson,
                "registryPresent" -> report.registryPresent.asJson,
                "registryStateBefore" -> report.registryStateBefore.asJson,
                "registryStateAfter" -> report.registryStateAfter.asJson,
                "taskStatusBefore" -> report.taskStatusBefore.asJson,
                "taskStatusAfter" -> report.taskStatusAfter.asJson
              )
            )
          else CliResult.Text(lines)
    }

  private object RebranchSub extends CliSubcommand:
    def name = "rebranch"

    def description =
      "Rename a bound worktree's working branch the supported way: git rename + dual-write both ledgers + audit JSONL; default is dry-run, pass --apply to write"

    def params = List(
      CliParam("task", description = "Task ID", required = true),
      CliParam(
        "branch",
        description = "New working branch (feat/* or bug/*; never the integration/development line)",
        required = true
      ),
      CliParam("reason", description = "Why the rename (audit trail)", required = true),
      CliParam("actor", description = "Who runs this (audit trail)", default = Some("author")),
      CliParam(
        "apply",
        isFlag = true,
        description = "Actually rename and write; without this flag the command is a zero-write dry-run"
      ),
      CliParam("workspace", short = Some('w'), description = "Repo or worktree workspace path")
    )

    def run(ctx: CliContext): IO[CliResult] = IO.blocking {
      val repoRoot = resolveRepoWorkspace(ctx.args.get("workspace"))
      val apply = ctx.args.get("apply").contains("true")
      ChangeAcceptanceEngine.rebranchWorkspace(
        repoRoot,
        taskId = ctx.args.getOrElse("task", "").trim,
        newBranch = ctx.args.getOrElse("branch", "").trim,
        reason = ctx.args.getOrElse("reason", "").trim,
        actor = ctx.args.getOrElse("actor", "author").trim,
        dryRun = !apply
      ) match
        case Left(err) => CliResult.Error(err)
        case Right(report) =>
          if ctx.json then
            CliResult.Json(
              Json.obj(
                "taskId" -> report.taskId.asJson,
                "worktreeId" -> report.worktreeId.asJson,
                "fromBranch" -> report.fromBranch.asJson,
                "toBranch" -> report.toBranch.asJson,
                "dryRun" -> report.dryRun.asJson,
                "treeRebranched" -> report.treeRebranched.asJson
              )
            )
          else
            CliResult.Text(
              List(
                s"task=${report.taskId} worktree=${report.worktreeId} dryRun=${report.dryRun} branch ${report.fromBranch} -> ${report.toBranch} rebranched=${report.treeRebranched}"
              )
            )
    }

  def subcommands: List[CliSubcommand] =
    List(SubmitSub, StatusSub, ListSub, TaskQuerySub, SpecQuerySub, BindingCorrectSub, RebranchSub)

end ChangeCommand
