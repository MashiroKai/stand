package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.usertodo.{UserTodo, UserTodoHooks, UserTodoStatus, UserTodoStore}
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*
import org.http4s.{HttpRoutes, Request}

/**
 * `/api/user-todos` — 用户待办（UserTodo，2026-12-23 作者令批）的引擎侧单源存储。
 *
 * - `GET`：`{ "todos": [ ... 全量（open 在前）] }`；文件缺席 = 空列表（不是错误）。
 * - `POST /mutate` body `{ "op": "create"|"update"|"complete"|"cancel"|"reopen", ... }`：
 *   面板写腿（勾完成 / 取消 / 编辑 / 手写新建 / 重新打开）。写盘成功后经
 *   `UserTodoHooks` 广播 `userTodosChanged` 全量帧（工具写腿同帧，帧构造单点
 *   `UserTodoStore.changedFrame`）。
 *
 * 工具写腿 = `nebflow.core.tools.UserTodoTool`（BotAuth.UserFacingTools 装载，
 * 所有 bot 可写）；本路由只服务前端面板。鉴权 = 既有 withAuth 门（与
 * canvas-favorites 同族）。
 */
private[gateway] object UserTodoRoutes:

  private def store: UserTodoStore = new UserTodoStore()

  private def ok(todos: Vector[UserTodo]) =
    Ok(Json.obj("ok" -> true.asJson, "todos" -> UserTodoStore.displayOrder(todos).asJson))

  /** 面板 mutate 的单条解析/校验/落库（纯 store.mutate 面，REST 与测试共用）。 */
  def mutateEntry(op: String, body: Json): IO[Either[String, Vector[UserTodo]]] =
    val c = body.hcursor
    def fieldStr(key: String): Option[String] = c.downField(key).as[String].toOption.map(_.trim).filter(_.nonEmpty)
    op match
      case "create" =>
        fieldStr("title") match
          case None => IO.pure(Left("title required"))
          case Some(title) =>
            val todo = UserTodo.create(
              title = title,
              detail = c.downField("detail").as[String].toOption,
              sourceBot = fieldStr("sourceBot"),
              sourceSession = fieldStr("sourceSession"),
              sourceTaskId = fieldStr("taskId"),
              dueAt = c.downField("dueAt").as[Long].toOption.filter(_ > 0)
            )
            store.mutate(cur => (cur :+ todo, ())).map { case (all, _) => Right(all) }
      case "complete" | "cancel" | "reopen" =>
        val target = op match
          case "complete" => Some(UserTodoStatus.Done)
          case "cancel" => Some(UserTodoStatus.Cancelled)
          case _ => Some(UserTodoStatus.Open)
        fieldStr("id") match
          case None => IO.pure(Left("id required"))
          case Some(id) =>
            store
              .mutate { cur =>
                val now = System.currentTimeMillis()
                var hit = false
                val next = cur.map { t =>
                  if t.id == id then
                    hit = true
                    if op == "reopen" then
                      t.copy(status = UserTodoStatus.Open, closedAt = None, updatedAt = now, revision = t.revision + 1)
                    else t.copy(status = target.get, closedAt = Some(now), updatedAt = now, revision = t.revision + 1)
                  else t
                }
                (next, hit)
              }
              .map {
                case (all, true) => Right(all)
                case (_, false) => Left(s"todo not found: $id")
              }
      case "update" =>
        fieldStr("id") match
          case None => IO.pure(Left("id required"))
          case Some(id) =>
            val newTitle = fieldStr("title")
            val detailRaw = c.downField("detail").as[String].toOption.map(_.trim)
            val duePassed = c.downField("dueAt").focus.exists(!_.isNull)
            val newDue = c.downField("dueAt").as[Long].toOption.filter(_ > 0)
            store
              .mutate { cur =>
                val now = System.currentTimeMillis()
                var hit = false
                val next = cur.map { t =>
                  if t.id == id then
                    hit = true
                    t.copy(
                      title = newTitle.getOrElse(t.title).take(UserTodo.MaxTitleChars),
                      detail = detailRaw.map(_.take(UserTodo.MaxDetailChars)).filter(_.nonEmpty),
                      dueAt = if duePassed then newDue else t.dueAt,
                      status = if t.status == UserTodoStatus.Done then UserTodoStatus.Open else t.status,
                      closedAt = None,
                      updatedAt = now,
                      revision = t.revision + 1
                    )
                  else t
                }
                (next, hit)
              }
              .map {
                case (all, true) => Right(all)
                case (_, false) => Left(s"todo not found: $id")
              }
      case _ => IO.pure(Left(s"unsupported op: $op"))

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {
      case req @ GET -> Root / "user-todos" =>
        withAuth(req) {
          store
            .listAll()
            .flatMap(todos => Ok(Json.obj("ok" -> true.asJson, "todos" -> UserTodoStore.displayOrder(todos).asJson)))
        }
      case req @ POST -> Root / "user-todos" / "mutate" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val op = body.hcursor.downField("op").as[String].getOrElse("")
            mutateEntry(op, body).flatMap {
              case Left(err) => BadRequest(Json.obj("ok" -> false.asJson, "error" -> err.asJson))
              case Right(todos) =>
                UserTodoHooks.notifyChanged(UserTodoStore.changedFrame(todos)) *> ok(todos)
            }
          }
        }
    }
end UserTodoRoutes
