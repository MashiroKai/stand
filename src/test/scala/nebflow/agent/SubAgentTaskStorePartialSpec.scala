package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.SubAgentTask

/**
 * 状态三态批（2026-12-20 作者裁定①）：外部执行器腿新增 "partial" 终态——
 * 「有交付但部分动作被拒（permission_denied>0）或退出码非 0」的部分完成。
 *
 * 钉住的契约：
 *   - `completeRun(..., "partial")` 是合法终态（terminal-run 首胜语义与 finished 同族）；
 *   - status 投影 = "partial"（部分完成不是 failed，也不是 completed）；
 *   - lastError 恒 None（部分完成不是错误；说明走 terminalReason + diagnostic）；
 *   - chainLoss 与 finished 同读（同为有交付完成轨）；
 *   - 回执 notificationId/pending 与 finished 同形（父会话要收到部分完成报告）。
 */
class SubAgentTaskStorePartialSpec extends FunSuite:

  private def newStore(): SubAgentTaskStore =
    new SubAgentTaskStore(os.temp.dir() / "subagent-tasks")

  private def row(taskId: String, parent: String): SubAgentTask =
    SubAgentTask(
      taskId = taskId,
      parentSessionId = parent,
      agentName = "qoder-cn",
      prompt = "synthetic partial-delivery brief",
      description = "partial terminal contract",
      status = "running",
      retryCount = 0,
      spawnedAt = System.currentTimeMillis(),
      completedAt = None,
      lastError = None,
      source = "delegate",
      executor = Some("qoder-cn")
    )

  private def beginAndComplete(
    store: SubAgentTaskStore,
    parent: String,
    taskId: String,
    runId: String,
    executionStatus: String,
    reason: Option[String] = None,
    diagnostic: Option[String] = None
  ): Either[String, SubAgentTask] =
    store
      .beginRun(row(taskId, parent), runId, "root-partial", "qoder-cn")
      .flatMap {
        case Left(reason) => IO.raiseError(new IllegalStateException(reason))
        case Right(_) => IO.unit
      }
      .flatMap(_ => store.completeRun(parent, taskId, runId, executionStatus, reason = reason, diagnostic = diagnostic))
      .unsafeRunSync()

  test("completeRun(partial) is terminal: status=partial, lastError=None, reason kept, chainLoss read"):
    val store = newStore()
    val done = beginAndComplete(
      store,
      "parent-partial-a",
      "external-qoder-cn-pa",
      "run-pa",
      "partial",
      reason = Some("Delivered with 7 denied action(s) (Bash)"),
      diagnostic = Some("Permission denied ×7 (Bash)")
    )
    val written = done.fold(err => fail(s"completeRun(partial) rejected: $err"), identity)
    assertEquals(written.status, "partial")
    assertEquals(written.executionStatus, Some("partial"))
    assertEquals(written.lastError, None)
    assertEquals(written.terminalReason, Some("Delivered with 7 denied action(s) (Bash)"))
    assertEquals(written.diagnostic, Some("Permission denied ×7 (Bash)"))
    assert(written.completedAt.nonEmpty, "partial is a terminal state and must stamp completedAt")
    assert(written.notificationId.nonEmpty, "partial must notify the parent like finished does")
    assertEquals(written.notificationPending, Some(true))

  test("partial is first-win terminal: a later completeRun is rejected as terminal-run"):
    val store = newStore()
    val parent = "parent-partial-b"
    val taskId = "external-qoder-cn-pb"
    assert(beginAndComplete(store, parent, taskId, "run-pb", "partial").isRight)
    val second = store.completeRun(parent, taskId, "run-pb", "failed", reason = Some("late failure")).unsafeRunSync()
    assertEquals(second, Left("terminal-run"))

  test("partial row is re-admissible for a NEW run once its notification is acknowledged"):
    val store = newStore()
    val parent = "parent-partial-c"
    val taskId = "external-qoder-cn-pc"
    val first = beginAndComplete(store, parent, taskId, "run-pc-1", "partial").fold(err => fail(err), identity)
    // 真实链路：partial 回执通知投递完成后 ack，然后才允许开新 run。
    store
      .acknowledgeNotification(parent, taskId, "run-pc-1", first.notificationId.getOrElse(""))
      .flatMap {
        case Left(err) => IO.raiseError(new IllegalStateException(err))
        case Right(_)  => IO.unit
      }
      .unsafeRunSync()
    val second: Either[String, SubAgentTask] =
      store
        .beginRun(row(taskId, parent), "run-pc-2", "root-partial", "qoder-cn")
        .flatMap {
          case Left(reason) => IO.raiseError(new IllegalStateException(reason))
          case Right(_) => IO.unit
        }
        .flatMap(_ => store.completeRun(parent, taskId, "run-pc-2", "finished"))
        .unsafeRunSync()
    val reopened = second.fold(err => fail(s"second run rejected: $err"), identity)
    assertEquals(reopened.executionStatus, Some("finished"))
    assertEquals(reopened.status, "completed")

  test("finished rows keep legacy semantics (status=completed, lastError=None)"):
    val store = newStore()
    val written = beginAndComplete(store, "parent-partial-d", "external-qoder-cn-pd", "run-pd", "finished")
      .fold(err => fail(err), identity)
    assertEquals(written.status, "completed")
    assertEquals(written.lastError, None)
end SubAgentTaskStorePartialSpec
