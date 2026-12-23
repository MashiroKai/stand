package nebflow.core.usertodo

import io.circe.*
import io.circe.derivation.{Configuration, ConfiguredCodec}
import io.circe.syntax.*

import java.util.UUID

/**
 * 用户待办（UserTodo，2026-12-23 作者令「侧边栏收藏下方加个待办」批）。
 *
 * 语义 = **bot 提请作者去做的事**：任意 Bot（含 Temp 会话）经 `UserTodo` 工具
 * 写入一条「需要作者执行」的条目，作者在侧边栏「待办」面板勾完成 / 取消 / 编辑。
 *
 * 与既有载体的边界（防第二套并行「待办」）：
 * - Schedule kind="todo"：agent 写腿已关（`ScheduleTool.scala` 错误文案「待办已转为
 *   纯面向人管理」），实际载体已迁 EventTask（自动任务）——本载体**不复活**它、
 *   **不共用**存储；
 * - EventTask：自动化任务（scheduled/conditional/heartbeat），消费面 = 自动任务
 *   面板 + 顶带胶囊——本载体不进它的 kind 枚举、不混面板；
 * - TaskLedger（tasks-v2.json）：bot 工作台账（delegation），非用户面。
 */
enum UserTodoStatus(val wire: String):
  case Open extends UserTodoStatus("open")
  case Done extends UserTodoStatus("done")
  case Cancelled extends UserTodoStatus("cancelled")

object UserTodoStatus:

  def fromWire(s: String): Either[String, UserTodoStatus] =
    s.trim.toLowerCase match
      case "open" | "pending" | "todo" => Right(Open)
      case "done" | "completed" => Right(Done)
      case "cancelled" | "canceled" => Right(Cancelled)
      case other => Left(s"Unknown user-todo status: $other")

  given Codec[UserTodoStatus] = Codec.from(
    Decoder.decodeString.emap(fromWire),
    Encoder.encodeString.contramap(_.wire)
  )
end UserTodoStatus

final case class UserTodo(
  id: String,
  title: String,
  detail: Option[String] = None,
  /** 来源 Bot 名（工具写入时取会话身份；面板手写 = None）。 */
  sourceBot: Option[String] = None,
  /** 来源会话 id（工具写入时的会话；面板手写 = None）。 */
  sourceSession: Option[String] = None,
  /** 关联任务号（可选；bot 把待办挂到自己的 Task 台账条目时携带）。 */
  sourceTaskId: Option[String] = None,
  status: UserTodoStatus = UserTodoStatus.Open,
  createdAt: Long,
  updatedAt: Long,
  /** 终态时间（done / cancelled 落；reopen 清空）。 */
  closedAt: Option[Long] = None,
  /** 可选截止时间（epoch ms）。 */
  dueAt: Option[Long] = None,
  revision: Long = 0L,
  version: Int = UserTodo.CurrentVersion
):
  def isOpen: Boolean = status == UserTodoStatus.Open
end UserTodo

object UserTodo:
  val CurrentVersion: Int = 1

  given Configuration = Configuration.default.withDefaults
  given Codec[UserTodo] = ConfiguredCodec.derived

  val MaxTitleChars: Int = 200
  val MaxDetailChars: Int = 4000

  def create(
    title: String,
    detail: Option[String] = None,
    sourceBot: Option[String] = None,
    sourceSession: Option[String] = None,
    sourceTaskId: Option[String] = None,
    dueAt: Option[Long] = None,
    now: Long = System.currentTimeMillis(),
    id: String = UUID.randomUUID().toString.take(8)
  ): UserTodo =
    UserTodo(
      id = id,
      title = title.trim.take(MaxTitleChars),
      detail = detail.map(_.trim.take(MaxDetailChars)).filter(_.nonEmpty),
      sourceBot = sourceBot.map(_.trim).filter(_.nonEmpty),
      sourceSession = sourceSession.map(_.trim).filter(_.nonEmpty),
      sourceTaskId = sourceTaskId.map(_.trim).filter(_.nonEmpty),
      status = UserTodoStatus.Open,
      createdAt = now,
      updatedAt = now,
      dueAt = dueAt
    )
end UserTodo

/** 档壳：版本 + 列表（legacy 旧形态 = 裸数组，照 EventTaskFile 同款宽容解码）。 */
final case class UserTodoFile(
  version: Int = UserTodo.CurrentVersion,
  todos: List[UserTodo] = Nil
)

object UserTodoFile:

  given Encoder[UserTodoFile] = Encoder.instance { f =>
    Json.obj("version" -> f.version.asJson, "todos" -> f.todos.asJson)
  }

  given Decoder[UserTodoFile] = Decoder.instance { c =>
    c.as[List[UserTodo]] match
      case Right(legacyList) => Right(UserTodoFile(UserTodo.CurrentVersion, legacyList))
      case Left(_) =>
        for
          ver <- c.getOrElse[Int]("version")(UserTodo.CurrentVersion)
          todos <- c.getOrElse[List[UserTodo]]("todos")(Nil)
        yield UserTodoFile(ver, todos)
  }
end UserTodoFile
