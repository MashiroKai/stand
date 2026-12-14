package nebflow.cli

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.project.{NebflowToolsProvision, ProjectDef, ProjectStore}
import nebflow.shared.PathUtil

/**
 * Projects CLI (`projects list`, `projects tools-refresh`).
 *
 * Aligns with `SecretsCommand` and `Mounted Projects` context injection:
 *   - `list` is purely read-only: never mutates `project.json` or `bots.json`.
 *   - `tools-refresh` (nebflow-tools-autoprovision 批，2026-12-14) 是唯一的写面：
 *     只写各本机项目工作区的 `.nebflow/tools/`（幂等装配三卫生脚本，见
 *     [[NebflowToolsProvision]]；用户改过的文件保留不覆盖，--force 显式接管）。
 *   - Zero secrets: never reads or emits tokens or secret values.
 *   - `list` runtime-first with offline fallback via `BotProjectQuery.loadSnapshot`.
 */
object ProjectsCommand extends CliCommand:
  def name = "projects"

  def description =
    "Inspect mounted/unmounted projects and responsible bots (read-only); re-provision workspace hygiene tools"
  def subcommands = List(ProjectsUsage, ProjectsList, ProjectsToolsRefresh)

  def examples = List(
    "stand projects list",
    "stand projects list --json",
    "stand projects tools-refresh [--project <name>] [--force]"
  )

  override def defaultSubcommand = Some("usage")
end ProjectsCommand

private[cli] object ProjectsUsage extends CliSubcommand:
  def name = "usage"
  def description = "Show usage for `stand projects` (bare `stand projects` lands here)"
  def params = Nil

  def run(ctx: CliContext): IO[CliResult] =
    if ctx.json then
      IO.pure(
        CliResult.Json(
          Json.obj(
            "usage" -> Json.arr(
              "stand projects list [--json]  — list mounted and unmounted projects with responsible bots".asJson,
              "stand projects tools-refresh [--project <name>] [--force]  — re-provision .nebflow/tools/ hygiene scripts (idempotent)".asJson
            )
          )
        )
      )
    else
      IO.pure(
        CliResult.Text(
          List(
            "projects — inspect mounted projects and responsible bots (read-only); re-provision workspace hygiene tools",
            "",
            "Usage:",
            "  stand projects list [--json]  List mounted (and unmounted) projects with responsible bots",
            "  stand projects tools-refresh [--project <name>] [--force]",
            "      Re-provision .nebflow/tools/ hygiene scripts into local project workspaces.",
            "      Idempotent; user-modified files are KEPT unless --force."
          )
        )
      )
end ProjectsUsage

private[cli] object ProjectsList extends CliSubcommand:
  def name = "list"
  def description = "List mounted projects (and unmounted if present) with responsible bots"
  def params = Nil

  def run(ctx: CliContext): IO[CliResult] =
    runWith(ctx)

  private[cli] def runWith(
    ctx: CliContext,
    probe: IO[Option[GatewayClient]] = GatewayClient.create,
    fetchRuntime: GatewayClient => IO[(Json, Json)] = BotProjectQuery.defaultFetchRuntime
  ): IO[CliResult] =
    BotProjectQuery.loadSnapshot(ctx, probe, fetchRuntime).map { snap =>
      def projectJson(p: BotProjectQuery.ProjectEntry, includeUnmountedAt: Boolean): Json =
        val base = List(
          "name" -> p.name.asJson,
          "workspace" -> p.workspace.asJson,
          "description" -> p.description.asJson,
          "device" -> p.device.asJson,
          "local" -> p.local.asJson,
          "botIds" -> p.botIds.asJson,
          "botNames" -> p.botNames.asJson,
          "bots" -> p.bots
            .map(b => Json.obj("id" -> b.id.asJson, "name" -> b.name.asJson, "isDefault" -> b.isDefault.asJson))
            .asJson
        )
        val withId = p.id.map(id => "id" -> id.asJson).toList ++ base
        val withUnmountedAt =
          if includeUnmountedAt then withId :+ ("unmountedAt" -> p.unmountedAt.getOrElse(0L).asJson)
          else withId
        Json.fromFields(withUnmountedAt)

      if ctx.json then
        CliResult.Json(
          Json.obj(
            "source" -> snap.source.asJson,
            "sourceDetail" -> snap.sourceDetail.asJson,
            "mountedCount" -> snap.projects.size.asJson,
            "unmountedCount" -> snap.unmounted.size.asJson,
            "projects" -> snap.projects.map(projectJson(_, includeUnmountedAt = false)).asJson,
            "unmounted" -> snap.unmounted.map(projectJson(_, includeUnmountedAt = true)).asJson
          )
        )
      else
        val lines = List.newBuilder[String]
        lines += s"Source: ${snap.source} (${snap.sourceDetail})"
        lines += s"Mounted Projects (${snap.projects.size}):"
        if snap.projects.isEmpty then lines += "  (none)"
        else
          snap.projects.foreach { p =>
            val botsSummary =
              if p.bots.isEmpty then "(unassigned)"
              else p.bots.map(b => s"${b.name} (${b.id})${if b.isDefault then "*" else ""}").mkString(", ")
            lines += s"  ${p.name}  [${p.device}]  ${p.workspace}"
            lines += s"    bots: $botsSummary"
          }
        if snap.unmounted.nonEmpty then
          lines += s"Unmounted Projects (${snap.unmounted.size}):"
          snap.unmounted.foreach { p =>
            val botsSummary =
              if p.bots.isEmpty then "(none)"
              else p.bots.map(b => s"${b.name} (${b.id})").mkString(", ")
            lines += s"  ${p.name}  [unmounted]  ${p.workspace}"
            lines += s"    bots: $botsSummary"
          }
        CliResult.Text(lines.result())
      end if
    }
end ProjectsList

/**
 * `stand projects tools-refresh`（nebflow-tools-autoprovision 批，2026-12-14）——
 * `.nebflow/tools/` 卫生脚本的**显式刷新入口**（时机入口 ③，其余两腿 = 脚手架单点 +
 * 引擎启动补齐）。纯本机：ProjectStore 文件注册表读 + 工作区 `.nebflow/tools/`
 * 幂等装配，零网关面（离线归类见 CliRouter.OfflineSubcommands）。缺省 = 全部本机
 * 项目；`--project` 单点；`--force` 接管用户改动件（缺省一律保留）。
 */
private[cli] object ProjectsToolsRefresh extends CliSubcommand:
  def name = "tools-refresh"

  def description =
    "Re-provision .nebflow/tools/ hygiene scripts into local project workspaces (idempotent; user-modified files kept unless --force)"

  def params = List(
    CliParam("project", None, "Restrict to one project by name (default: all local projects)"),
    CliParam("force", None, "Overwrite user-modified script files too", isFlag = true)
  )

  def run(ctx: CliContext): IO[CliResult] =
    val only = ctx.args.get("project").filter(_.nonEmpty)
    val force = ctx.args.get("force").contains("true")
    for
      projects <- ProjectStore.list()
      local = projects
        .filter(pd => ProjectStore.deviceOrigin(pd).isEmpty)
        .filter(pd => only.forall(_ == pd.name))
      results <- local.foldLeft(IO(List.empty[(ProjectDef, NebflowToolsProvision.ToolsProvisionReport)])) { (acc, pd) =>
        acc.flatMap { done =>
          // 装配器本体 fail-soft（provisionSync 内折一切异常为读数），此处无需再兜。
          NebflowToolsProvision
            .provision(os.Path(pd.workspace, PathUtil.dataRoot), force = force)
            .map(rep => done :+ ((pd, rep)))
        }
      }
    yield
      def renderItem(pd: ProjectStore.ScaffoldItem): Json = Json.obj(
        "item" -> pd.item.asJson,
        "written" -> pd.created.asJson,
        "detail" -> pd.detail.asJson
      )

      def projectJson(pd: ProjectDef, rep: NebflowToolsProvision.ToolsProvisionReport): Json = Json.obj(
        "project" -> pd.name.asJson,
        "workspace" -> pd.workspace.asJson,
        "engineVersion" -> rep.version.asJson,
        "userModified" -> rep.userModified.asJson,
        "items" -> rep.items.map(renderItem).asJson
      )

      def projectLines(pd: ProjectDef, rep: NebflowToolsProvision.ToolsProvisionReport): List[String] =
        val head = s"[nebflow-tools] ${pd.name} (${pd.workspace}) — engine ${rep.version}"
        val body = rep.items.map { i =>
          s"  ${if i.created then "written" else "kept   "} ${i.item} — ${i.detail}"
        }
        val warn =
          if rep.userModified.nonEmpty then
            List(
              s"  WARN: kept user-modified ${rep.userModified.mkString(", ")} — take over with: stand projects tools-refresh --project ${pd.name} --force"
            )
          else Nil
        List(head) ++ body ++ warn

      if ctx.json then
        CliResult.Json(
          Json.obj(
            "force" -> force.asJson,
            "projectCount" -> results.size.asJson,
            "projects" -> results.map { case (pd, rep) => projectJson(pd, rep) }.asJson
          )
        )
      else
        val lines = results.flatMap { case (pd, rep) => projectLines(pd, rep) }
        CliResult.Text(if lines.isEmpty then List("No local projects registered; nothing to refresh.") else lines)
      end if
end ProjectsToolsRefresh
