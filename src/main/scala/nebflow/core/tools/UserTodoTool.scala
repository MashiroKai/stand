package nebflow.core.tools

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.usertodo.{UserTodo, UserTodoHooks, UserTodoStatus, UserTodoStore}

import java.time.{Instant, ZoneId}

/**
 * UserTodo —— 用户待办（2026-12-23 作者令「侧边栏收藏下方加个待办。设计的逻辑就是
 * 像比如需要我去执行的事情，就写进待办里。加新工具。开放给所有的bot。」批）。
 *
 * 语义 = **bot 提请作者去做的事**：你（bot）在执行中遇到「需要作者本人操作」的
 * 事项（确认授权 / 提供凭据 / 线下动作 / 拍板取舍…）时，写一条待办；作者在侧边栏
 * 「待办」面板看到、勾完成或取消。与 `AskUserQuestion`（阻塞式当场提问）互补：
 * 不需要立即答案、作者可以晚点批量处理的事，走本工具。
 *
 * 授权面 = `BotAuth.UserFacingTools`（Bot/Temp 会话单点装载，执行侧剥离）+
 * `AgentCore.BotOrchestrationTools`（Nebula 固定集）。与旧 Schedule kind="todo"
 * 无关——那条写腿已被作者裁定关闭，本工具是新独立载体（见 UserTodoModel 注）。
 */
object UserTodoTool extends Tool:
  val name = "UserTodo"

  val description =
    """Write a todo (待办) for the AUTHOR — a thing the author himself needs to do (confirm an authorization, provide a credential, perform an offline action, make a call you must not make alone). The todo appears in the author's sidebar "待办" panel with a badge; the author checks it off or cancels it there. Use AskUserQuestion instead when you are blocked right now and need the answer in this turn; use UserTodo when the item can wait for the author's next pass.

## Actions (`action`, default "create")
- **create**: add a todo (requires `title`; `detail` explains WHY the author must do it and what exactly to do).
- **list**: show todos. `status` = "open" (default) | "done" | "cancelled" | "all".
- **get**: read one todo by `id`.
- **update**: patch `title` / `detail` / `dueAt` by `id` (empty string clears `detail`/`dueAt`).
- **complete**: mark a todo done by `id` (use when you can see the author already did it, e.g. they told you in chat).
- **cancel**: cancel a todo by `id` (obsolete / superseded / duplicate).

## Fields
- **title** (create/update): one short readable line ("轮换 GitHub token", "确认发布 beta.3").
- **detail** (create/update): the body — why it is needed, exact steps, links. Shown folded behind the title in the panel.
- **dueAt** (create/update, optional): deadline as epoch ms integer (get it via Bash `date '+%s000'` if unsure). The panel flags overdue items.
- **taskId** (create, optional): your Task ledger id if this todo belongs to one of your tracked tasks.

## Notes
- Source is stamped automatically (your bot name + session) — the author sees who asked.
- Do not spam: one todo per distinct ask; re-check `list` before creating; prefer `update` over stacking duplicates."""

  private val validActions = Set("create", "list", "get", "update", "complete", "cancel")

  val inputSchema = JsonObject.fromIterable(
    List(
      "type" -> "object".asJson,
      "properties" -> Json.obj(
        "action" -> Json.obj(
          "type" -> "string".asJson,
          "enum" -> Json.arr(
            "create".asJson,
            "list".asJson,
            "get".asJson,
            "update".asJson,
            "complete".asJson,
            "cancel".asJson
          ),
          "description" -> "create (default) = add a todo for the author; list = show todos (status filter); get = read one by id; update = patch title/detail/dueAt by id; complete = mark done by id; cancel = cancel by id".asJson
        ),
        "title" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "(create/update) One short readable line the author scans in the sidebar, e.g. \"轮换 GitHub token\".".asJson
        ),
        "detail" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "(create/update) The body — why the author must do this and the exact steps. Pass \"\" on update to clear it.".asJson
        ),
        "dueAt" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "(create/update, optional) Deadline as epoch ms — schema type is string, but a bare JSON integer is accepted too. Get it via Bash `date '+%s000'` when unsure. Pass \"\" on update to clear.".asJson
        ),
        "taskId" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "(create, optional) Your Task ledger id if this todo belongs to a tracked task.".asJson
        ),
        "id" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "(get/update/complete/cancel) Todo id — from action=list.".asJson
        ),
        "status" -> Json.obj(
          "type" -> "string".asJson,
          "enum" -> Json.arr("open".asJson, "done".asJson, "cancelled".asJson, "all".asJson),
          "description" -> "(list) Filter: \"open\" (default) | \"done\" | \"cancelled\" | \"all\".".asJson
        )
      )
      // required 刻意留空：分 action 的必填校验在 call 内做并给可自愈错误（ScheduleTool 同款）。
    )
  )

  def summarize(input: JsonObject): String =
    val action = input("action").flatMap(_.asString).getOrElse("create")
    val idTag = input("id").flatMap(_.asString).getOrElse("?")
    action match
      case "list" => s"UserTodo(list${input("status").flatMap(_.asString).map(s => s" $s").getOrElse("")})"
      case "get" => s"UserTodo(get $idTag)"
      case "update" => s"UserTodo(update $idTag)"
      case "complete" => s"UserTodo(complete $idTag)"
      case "cancel" => s"UserTodo(cancel $idTag)"
      case _ =>
        val title = input("title").flatMap(_.asString).getOrElse("")
        val due = if input("dueAt").isDefined then " due" else ""
        s"UserTodo(create$due: $title)"

  def summarizeResult(input: JsonObject, result: String): String =
    val action = input("action").flatMap(_.asString).getOrElse("create")
    action match
      case "list" => if result.startsWith("Todos") || result.startsWith("No ") then "listed" else "failed"
      case "get" => if result.startsWith("UserTodo ") then "read" else "failed"
      case "update" => if result.startsWith("Updated") then "updated" else "failed"
      case "complete" => if result.startsWith("Done") then "completed" else "failed"
      case "cancel" => if result.startsWith("Cancelled") then "cancelled" else "failed"
      case _ => if result.startsWith("Todo created") then "created" else "failed"

  // ── helpers ──────────────────────────────────────────────────────────────

  private def str(input: JsonObject, key: String): Option[String] =
    input(key).flatMap(_.asString).map(_.trim).filter(_.nonEmpty)

  /** dueAt：裸整数（epoch ms）或数字串可收；秒级自动 ×1000；其他字符串拒并给自愈指引。 */
  private def parseDue(value: Option[Json]): Either[ToolError, Option[Long]] =
    value match
      case None => Right(None)
      case Some(v) =>
        val msOpt = v.asNumber.flatMap(_.toLong).orElse(v.asString.flatMap(_.trim.toLongOption))
        msOpt match
          case Some(ms) if ms <= 0 => Right(None)
          case Some(ms) if ms < 1_000_000_000_000L => Right(Some(ms * 1000L)) // 秒级 → ms
          case Some(ms) => Right(Some(ms))
          case None =>
            val raw = v.asString.getOrElse("")
            if raw.trim.isEmpty then Right(None)
            else
              Left(
                ToolError(
                  s"dueAt must be epoch ms (a number) — got \"$raw\". Get the value via Bash `date '+%s000'` first."
                )
              )

  private def callerLabel(ctx: ToolContext): String =
    ctx.agentDef.map(_.name).orElse(ctx.sessionName).getOrElse("bot")

  private def sourceSession(ctx: ToolContext): Option[String] =
    ctx.rootSessionId.orElse(ctx.sessionId)

  private def fmtTs(ms: Long): String =
    Instant
      .ofEpochMilli(ms)
      .atZone(ZoneId.systemDefault)
      .format(java.time.format.DateTimeFormatter.ofPattern("MM-dd HH:mm"))

  private def fmtTodo(t: UserTodo): String =
    val due = t.dueAt.map(d => s" · due ${fmtTs(d)}").getOrElse("")
    val src = t.sourceBot.map(b => s" · from $b").getOrElse("")
    s"UserTodo ${t.id} · ${t.title} (${t.status.wire}$due$src)\n${t.detail.getOrElse("(no detail)")}"

  private def notFound(id: String): ToolError =
    ToolError(s"Todo not found: $id (use action=list with status=\"all\" to see ids)")

  /** 广播单点：写腿成功后把全量变更帧交给网关（未注册 = no-op）。 */
  private def broadcast(all: Vector[UserTodo]): IO[Unit] =
    UserTodoHooks.notifyChanged(UserTodoStore.changedFrame(all))

  // ── call ─────────────────────────────────────────────────────────────────

  def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    val action = input("action").flatMap(_.asString).getOrElse("create")
    if !validActions.contains(action) then
      IO.pure(
        Left(
          ToolError(
            s"Unknown action \"$action\" — expected one of ${validActions.toList.sorted.mkString(", ")} (omit action for create)."
          )
        )
      )
    else
      parseDue(input("dueAt")) match
        case Left(err) => IO.pure(Left(err))
        case Right(dueOpt) =>
          action match
            case "create" =>
              str(input, "title") match
                case None =>
                  IO.pure(
                    Left(
                      ToolError("create requires a non-empty `title` — one short line the author scans in the sidebar.")
                    )
                  )
                case Some(title) =>
                  val todo = UserTodo.create(
                    title = title,
                    detail = input("detail").flatMap(_.asString),
                    sourceBot = Some(callerLabel(ctx)),
                    sourceSession = sourceSession(ctx),
                    sourceTaskId = str(input, "taskId"),
                    dueAt = dueOpt
                  )
                  store.mutate(cur => (cur :+ todo, ())).flatMap { case (all, _) =>
                    broadcast(all) *> IO.pure(Right(s"Todo created: ${todo.id} · ${todo.title}"))
                  }
            case "list" =>
              val statusFilter = input("status").flatMap(_.asString).map(_.trim.toLowerCase).getOrElse("open")
              statusFilter match
                case "all" =>
                  store.listAll().map(all => Right(renderList(all)))
                case other =>
                  UserTodoStatus.fromWire(other) match
                    case Left(_) =>
                      IO.pure(Left(ToolError(s"Unknown status \"$other\" — expected open | done | cancelled | all.")))
                    case Right(s) =>
                      store.listAll().map(all => Right(renderList(all.filter(_.status == s))))
            case "get" =>
              str(input, "id") match
                case None => IO.pure(Left(ToolError("get requires id")))
                case Some(id) =>
                  store
                    .listAll()
                    .map(_.find(_.id == id) match
                      case None => Left(notFound(id))
                      case Some(t) => Right(fmtTodo(t)))
            case "update" =>
              str(input, "id") match
                case None => IO.pure(Left(ToolError("update requires id")))
                case Some(id) =>
                  val newTitle = str(input, "title")
                  val detailRaw = input("detail").flatMap(_.asString).map(_.trim)
                  val dueWasPassed = input("dueAt").isDefined
                  val newDue = dueOpt // "" / 无效已在 parseDue 归一（空串 → None）
                  store
                    .mutate { cur =>
                      val now = System.currentTimeMillis()
                      var hit: Option[UserTodo] = None
                      val next = cur.map { t =>
                        if t.id == id then
                          hit = Some(t)
                          t.copy(
                            title = newTitle.getOrElse(t.title).take(UserTodo.MaxTitleChars),
                            detail = detailRaw.map(_.take(UserTodo.MaxDetailChars)).filter(_.nonEmpty),
                            dueAt = if dueWasPassed then newDue else t.dueAt,
                            status = if t.status == UserTodoStatus.Done then UserTodoStatus.Open else t.status,
                            closedAt = None,
                            updatedAt = now,
                            revision = t.revision + 1
                          )
                        else t
                      }
                      (next, hit)
                    }
                    .flatMap {
                      case (_, None) => IO.pure(Left(notFound(id)))
                      case (all, Some(t)) =>
                        broadcast(all) *> IO.pure(Right(s"Updated ${t.id} · ${t.title} (${t.status.wire})"))
                    }
            case "complete" => closeAction(input, UserTodoStatus.Done)
            case "cancel" => closeAction(input, UserTodoStatus.Cancelled)
            case other => IO.pure(Left(ToolError(s"Unhandled action $other"))) // unreachable（上方已闸）

  private def renderList(picked: Vector[UserTodo]): String =
    if picked.isEmpty then "No matching todos."
    else picked.take(50).map(fmtTodo).mkString("\n")

  private def closeAction(input: JsonObject, target: UserTodoStatus): IO[Either[ToolError, String]] =
    str(input, "id") match
      case None => IO.pure(Left(ToolError(s"${target.wire} requires id")))
      case Some(id) =>
        store
          .mutate { cur =>
            val now = System.currentTimeMillis()
            var hit: Option[UserTodo] = None
            val next = cur.map { t =>
              if t.id == id then
                hit = Some(t)
                t.copy(status = target, closedAt = Some(now), updatedAt = now, revision = t.revision + 1)
              else t
            }
            (next, hit)
          }
          .flatMap {
            case (_, None) => IO.pure(Left(notFound(id)))
            case (all, Some(t)) =>
              val verb = if target == UserTodoStatus.Done then "Done" else "Cancelled"
              broadcast(all) *> IO.pure(Right(s"$verb: ${t.id} · ${t.title}"))
          }

  /** 测试缝：spec 注入隔离仓（os.temp.dir 夹具），不触真实数据根；生产恒 None。 */
  private[tools] var storeOverride: Option[UserTodoStore] = None

  /** 无状态仓（路径单源在 PathUtil.dataRoot；文件锁在 mutate 内）。 */
  private def store: UserTodoStore = storeOverride.getOrElse(new UserTodoStore())
end UserTodoTool
