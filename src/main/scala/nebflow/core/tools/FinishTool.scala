package nebflow.core.tools

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.tools.FinishTool.SoleCallRuleMessage
import nebflow.shared.{FinishArtifact, FinishPayload}

/**
 * `Finish` — the executor's structured terminal call (design §2; author ruling
 * 2026-12-14 21:14/21:24).
 *
 * Fields: `status` (`done` | `waiting`) and `summary` required; `artifacts`,
 * `verification`, `issues`, `waitFor`, `waitUntil` optional. The call is THE deliverable and it ends the turn:
 * the engine records the assistant `tool_use` plus a `tool_result` of
 * `"accepted"`, hands the structured arguments to the supervisor and never runs
 * another model round (see `AgentFinishTurn.finishViaTool`).
 *
 * Rules enforced here (per-call) and in the tool pipeline (per-batch):
 *   - schema validation — every violation is a `ToolError` naming the field, never a
 *     silent coercion;
 *   - `status = "waiting"` while this session has background jobs in flight ⇒
 *     `ToolError` naming bgwait (design §4; waiting is for EXTERNAL waits only);
 *   - `status = "done"` ⇒ Finish 即清场（author ruling 2026-12-19 10:53）：this
 *     session's own waiting-type (`persistent = false`) background jobs are ended
 *     via [[BgTaskCancel.cancelOwnWaitingTasks]], their ids/descriptions/output tails
 *     are listed in the tool result, and the finish delivers immediately; `persistent`
 *     service jobs keep running until the session itself ends (reclaimSession);
 *   - `Finish` alongside any other call in the same assistant message ⇒ the whole
 *     batch is refused with [[SoleCallRuleMessage]] (enforced by the batch guard in
 *     `AgentSessionExecution.pipeToolExecutions`, which sees the whole message).
 *
 * The tool is offered only when [[nebflow.agent.FinishPolicy.isExecutorSession]] is
 * true; no other session sees the name.
 */
object FinishTool extends Tool:

  val name: String = "Finish"

  /**
   * The sole-call rule text. One constant: the tool description, the batch guard and
   * the spec all quote it verbatim.
   */
  val SoleCallRuleMessage: String =
    "Finish must be the ONLY tool call in its assistant message — nothing from a batch that " +
      "carries another call is executed. Call Finish alone, with status and summary."

  /** The batch-level rule as a pure predicate (the pipeline guard and its spec share it). */
  def violatesSoleCall(callNames: List[String]): Boolean =
    callNames.contains(FinishTool.name) && callNames.size > 1

  override val description: String =
    """End this task with a structured result. This call IS your deliverable: it ends the turn immediately — the engine does not run another model round, and nothing you write after this call is read.

**Fields:**
- `status` (required): `done` — the task is finished and the result below is final. `waiting` — you are standing by for an EXTERNAL event (a Mail from another session or the author's decision). Declaring waiting sends the dispatcher a one-time standby receipt (NOT a completion: the task stays running and the completion slot is not released), and the standby watchdog escalates an overdue standby to the root. The ONLY wake leg is a Mail to `delegate:<id>`; an engine restart does NOT resume a pure standby (it is settled as failed with a notice to the dispatcher). `waiting` is refused while your own background jobs are still running: wait for those inside the turn first (`Bash` with `background_job_id` + `timeout`). If this session still has waiting-type background jobs (`persistent` not set), `done` ends them automatically (their job ids, descriptions and output tails are listed in the result) before delivering; `persistent: true` service jobs keep running.
- `summary` (required): the result itself, markdown. The caller reads this text; put the whole deliverable here (work result first, then the basis, then open items). Visualizations are allowed wherever they help (uicard fenced block, mermaid, GFM tables, image links).
- `artifacts` (optional): the files you produced — ABSOLUTE paths, each with an optional `kind` and `note`. They render as file chips for the caller.
- `verification` (optional): what you ran and what the reading was (commands, test results, gate exits). State it plainly; do not restate what you did not run.
- `issues` (optional): blockers, unresolved items, risks.
- `waitFor` (optional): with `waiting`, one line saying what you are waiting for.
- `waitUntil` (optional): with `waiting`, the expected latest deadline in epoch milliseconds (used only by the standby watchdog; never auto-wakes).

**Rules:**
- Call it ALONE (never alongside another tool call in the same message).
- Never end the turn with plain text instead of this call.
- Never call it twice.
- `done` auto-ends this session's own waiting-type background jobs (listed in the result with their output tails); `persistent: true` service jobs are kept."""

  override def inputSchema: JsonObject = JsonObject.fromIterable(
    List(
      "type" -> "object".asJson,
      "properties" -> Json.obj(
        "status" -> Json.obj(
          "type" -> "string".asJson,
          "enum" -> FinishPayload.Statuses.asJson,
          "description" -> ("done = the task is finished; waiting = standing by for an external event " +
            "(a Mail / an approval). The ONLY wake leg is a Mail to delegate:<id>; an engine restart does not " +
            "resume a pure standby (it settles as failed with a notice to the dispatcher). waiting is refused " +
            "while background jobs are in flight.").asJson
        ),
        "summary" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "The deliverable itself, markdown: work result first, then the basis, then open items. This is what the caller reads.".asJson
        ),
        "artifacts" -> Json.obj(
          "type" -> "array".asJson,
          "description" -> "Files produced (ABSOLUTE paths). Rendered as file chips.".asJson,
          "items" -> Json.obj(
            "type" -> "object".asJson,
            "properties" -> Json.obj(
              "path" -> Json.obj("type" -> "string".asJson, "description" -> "Absolute path of the file.".asJson),
              "kind" -> Json
                .obj("type" -> "string".asJson, "description" -> "Optional kind (e.g. code, report, image).".asJson),
              "note" -> Json.obj("type" -> "string".asJson, "description" -> "Optional one-line note.".asJson)
            ),
            "required" -> Json.arr("path".asJson)
          )
        ),
        "verification" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "What was run and the reading (commands, tests, gate exits).".asJson
        ),
        "issues" -> Json.obj(
          "type" -> "array".asJson,
          "description" -> "Blockers / unresolved items / risks.".asJson,
          "items" -> Json.obj("type" -> "string".asJson)
        ),
        "waitFor" -> Json.obj(
          "type" -> "string".asJson,
          "description" -> "Optional (with status=waiting): one line saying what you are waiting for.".asJson
        ),
        "waitUntil" -> Json.obj(
          "type" -> "integer".asJson,
          "description" -> "Optional (with status=waiting): expected latest deadline in epoch milliseconds. Used only by the standby watchdog; never auto-wakes.".asJson
        )
      ),
      "required" -> Json.arr("status".asJson, "summary".asJson)
    )
  )

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    parse(input) match
      case Left(err) => IO.pure(Left(ToolError(err)))
      case Right(payload) if payload.isWaiting =>
        inFlightCount(ctx.sessionId).map { count =>
          if count > 0 then
            Left(
              ToolError(
                s"Finish(status = waiting) is refused: $count background job(s) are still in flight in this session. " +
                  "Wait for them INSIDE the turn with the bounded wait — Bash with `background_job_id` + `timeout` " +
                  "(bgwait) — then call Finish again. `waiting` is only for external waits (a Mail, an approval) — " +
                  "the only wake leg is Mail to `delegate:<id>`; an engine restart does not resume a pure standby."
              )
            )
          else Right(Accepted)
        }
      case Right(_) =>
        // Finish(done) 即清场（作者令 2026-12-19 10:53）：结束本会话自有的等待型
        // 后台任务（persistent 保留），结果里单列清单 + 输出尾段，然后立即交付。
        cleanupOnDone(ctx).map { block =>
          Right(if block.isEmpty then Accepted else s"$Accepted\n\n$block")
        }

  /** The transcript `tool_result` for an accepted call (the pair providers require). */
  val Accepted: String = "accepted"

  /**
   * Finish(done) 的自动清场（fail-soft）：清理范围 = 本会话自有的等待型后台任务
   * （见 [[BgTaskCancel.cancelOwnWaitingTasks]]）。返回「已自动结束的后台任务」
   * 清单（空 = 无任务，结果串保持 `accepted` 原样）。
   */
  def cleanupOnDone(ctx: ToolContext): IO[String] =
    ctx.sessionId.filter(_.trim.nonEmpty) match
      case None => IO.pure("")
      case Some(sid) =>
        BgTaskCancel
          .cancelOwnWaitingTasks(sid, by = "finish", wsSend = ctx.wsSend, agentRef = ctx.agentActorRef)
          .map(BgTaskCancel.formatAutoCancelled)
          .handleErrorWith(e =>
            nebflow.shared.NebflowLogger
              .forName("stand.finish")
              .warn(s"Finish(done) background cleanup failed for '$sid' (finish still accepted): ${e.getMessage}")
              .as("")
          )

  /**
   * Parse + validate the arguments. The single read point of a `Finish` call: the
   * pipeline, the recovery leg and the card all consume this shape.
   */
  def parse(input: JsonObject): Either[String, FinishPayload] =
    val status = input("status").flatMap(_.asString).map(_.trim)
    val summary = input("summary").flatMap(_.asString)
    (status, summary) match
      case (None, _) =>
        Left(s"Finish requires 'status' — one of ${FinishPayload.Statuses.mkString(" | ")}")
      case (Some(st), _) if !FinishPayload.Statuses.contains(st) =>
        Left(s"Finish: unknown status '$st' — use ${FinishPayload.Statuses.mkString(" | ")}")
      case (_, None) => Left("Finish requires 'summary' (the deliverable, markdown)")
      case (Some(st), Some(su)) =>
        Right(
          FinishPayload(
            status = st,
            summary = su,
            artifacts = FinishArtifact.listFromJson(input),
            verification = input("verification").flatMap(_.asString).filter(_.trim.nonEmpty),
            issues = input("issues").flatMap(_.asArray).map(_.toList).getOrElse(Nil).flatMap(_.asString),
            waitFor = input("waitFor").flatMap(_.asString).map(_.trim).filter(_.nonEmpty),
            waitUntil = input("waitUntil").flatMap(FinishPayload.jsonLong)
          )
        )

  /** The session's own in-flight wait-type background jobs (0 when unknown / no session). */
  def inFlightCount(sessionId: Option[String]): IO[Int] =
    sessionId.filter(_.nonEmpty) match
      case None => IO.pure(0)
      case Some(sid) =>
        BgTaskRegistry
          .waitingFor(sid)
          .map(_.count(t => t.sessionId == sid))
          .handleErrorWith(_ => IO.pure(0))

  /**
   * 恢复腿（design §2「Recovery」，A9）：转录尾部若是一条 `Finish` `tool_use`，
   * 它携带的载荷就是**已经发生的终态事实**——监督者在 cap 强制终判时按同一形态
   * 映射成 `Completed(finish = …)`，绝不因为 actor 在批边界与收口之间死掉就把
   * 一次已完成的 `Finish` 降级成「文本终态」。
   *
   * 读法：最后一条 Assistant 消息里的第一个 `Finish` `tool_use`（批边界把
   * assistant(tool_use) 与 user(tool_result) 成对追加，所以它恒为最后一条 assistant）。
   * 返回 `(payload, 该条消息作为 turnFinal)`。
   */
  def trailingFrom(messages: List[nebflow.shared.Message]): Option[(FinishPayload, nebflow.shared.Message)] =
    messages.reverseIterator
      .find(_.role == nebflow.shared.MessageRole.Assistant)
      .flatMap { msg =>
        msg.content.toOption.toList.flatten.collectFirst {
          case nebflow.shared.ContentBlock.ToolUse(_, n, input, _) if n == FinishTool.name =>
            parse(input).toOption.map(p => (p, msg))
        }.flatten
      }

  override def summarize(input: JsonObject): String =
    val status = input("status").flatMap(_.asString).getOrElse("?")
    s"Finish($status)"

  override def summarizeResult(input: JsonObject, result: String): String = s"[finish] $result"

end FinishTool
