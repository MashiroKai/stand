package nebflow.core.usertodo

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.{NebflowLogger, PathUtil}

import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock

/**
 * 用户待办仓：`<dataRoot>/user-todos.json`（账号级单档，canvas-favorites 同款
 * 形态——ReentrantLock 串行 + tmp 唯一名 + 原子 move；KB 级小档，锁无竞争之忧）。
 *
 * 变更推送不走版本闸：帧（`userTodosChanged`）携带**全量列表**（KB 级，成本可
 * 忽略），前端整表替换；同一 WS 连接内帧序有保证，全量替换天然幂等，比
 * canvas-favorites 的版本号+重拉少一次往返。
 *
 * 广播钩子（`UserTodoHooks`）：core 不反向依赖 gateway，写腿（工具 / REST）统一
 * 经钩子把变更帧交给网关 `wsHub.broadcast`（`AccountCloudSyncHooks` 同范式）。
 * 未注册（测试 / 旧装配）= no-op。
 */
class UserTodoStore(file: os.Path = PathUtil.dataRoot / "user-todos.json"):

  private val logger = NebflowLogger.forName("stand.user-todo.store")

  /** 档上限（防无界堆积；达到上限丢弃最旧的已完结条目，open 条目永不丢弃）。 */
  val MaxEntries: Int = 500

  private val lock = new ReentrantLock()

  private def readUnlocked(): Vector[UserTodo] =
    if !os.isFile(file) then Vector.empty
    else
      io.circe.parser.decode[UserTodoFile](os.read(file)) match
        case Right(f) => f.todos.toVector
        case Left(err) =>
          logger.warnSync(s"Failed to decode user-todos.json: ${err.getMessage}")
          Vector.empty

  private def writeUnlocked(todos: Vector[UserTodo]): Unit =
    os.makeDir.all(file / os.up)
    val tmp = file / os.up / s"${file.last}.${java.util.UUID.randomUUID()}.tmp"
    os.write.over(tmp, UserTodoFile(todos = todos.toList).asJson.spaces2)
    os.move(tmp, file, replaceExisting = true, atomicMove = true)

  /** 当前档全量（open 优先、组内新者在前——展示序单点）。 */
  def listAll(): IO[Vector[UserTodo]] =
    IO.blocking {
      lock.lock()
      try UserTodoStore.displayOrder(readUnlocked())
      finally lock.unlock()
    }

  /**
   * 统一写腿（锁内读-改-写）：`fn` 吃当前列表吐 (新列表, 结果)。
   * 新列表经 `normalize`（上限裁剪）后落盘；列表不变则不写盘。
   * 广播帧**不在这里发**——写腿各自决定帧时机（REST 层 / 工具层），
   * 避免测试仓误触发网关广播。
   */
  def mutate[A](fn: Vector[UserTodo] => (Vector[UserTodo], A)): IO[(Vector[UserTodo], A)] =
    IO.blocking {
      lock.lock()
      try
        val cur = readUnlocked()
        val (next0, res) = fn(cur)
        val next = UserTodoStore.normalize(next0)
        if next == cur then (UserTodoStore.displayOrder(cur), res)
        else
          writeUnlocked(next)
          (UserTodoStore.displayOrder(next), res)
      finally lock.unlock()
    }
end UserTodoStore

object UserTodoStore:

  /** 落盘形态：创建序（老→新），保持档内稳定可 diff。 */
  def normalize(todos: Vector[UserTodo]): Vector[UserTodo] =
    val open = todos.filter(_.isOpen)
    val closed = todos.filterNot(_.isOpen)
    // 超限：先挤已完结里最旧的；open 永不挤。
    val closedQuota = math.max(0, 500 - open.size)
    open ++ closed.takeRight(closedQuota)

  /** 展示形态：open 在前（新→旧），已完结在后（新→旧）。 */
  def displayOrder(todos: Vector[UserTodo]): Vector[UserTodo] =
    val (open, closed) = todos.partition(_.isOpen)
    open.sortBy(t => (-t.createdAt, t.id)) ++
      closed.sortBy(t => (-(t.closedAt.getOrElse(t.updatedAt)), t.id))

  /** 变更帧（全量列表单源构造点——工具与 REST 两条写腿共用，禁第二份拼装）。 */
  def changedFrame(todos: Vector[UserTodo]): Json =
    Json.obj("type" -> "userTodosChanged".asJson, "todos" -> UserTodoStore.displayOrder(todos).asJson)
end UserTodoStore

/**
 * 变更广播钩子（core→gateway 单点，AccountCloudSyncHooks 同范式）：
 * 写腿（`UserTodoTool` / `UserTodoRoutes`）写档成功后调 `notifyChanged(frame)`；
 * 网关装配时 `register(frame => wsHub.broadcast(frame))`。未注册 = no-op。
 */
object UserTodoHooks:

  private val broadcastRef = new AtomicReference[Json => IO[Unit]](_ => IO.unit)

  def register(broadcast: Json => IO[Unit]): Unit = broadcastRef.set(broadcast)

  /** 写腿调用点：把变更帧交给网关广播（注册前 = no-op）。 */
  def notifyChanged(frame: Json): IO[Unit] = broadcastRef.get()(frame)
end UserTodoHooks
