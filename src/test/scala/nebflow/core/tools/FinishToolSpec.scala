package nebflow.core.tools

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.shared.{ContentBlock, FinishArtifact, FinishPayload, Message, MessageRole, PathUtil}

import scala.compiletime.uninitialized

/**
 * A2 + A8 spec：`Finish` 工具本体（五字段契约、逐项校验、waiting 的在飞拒收、批内单调用规则）。
 *
 * 这里是**唯一**的 `Finish` 读点——载荷解析、`waiting` 闸门、`accepted` 结果串都由它
 * 决定，所以错在这里就是错在整条收口通道上。authoritative 文本：
 * `tasks.md` A2 / A8、`design.md` §2 §4。
 */
class FinishToolSpec extends FunSuite:

  private var prevRoot: os.Path = uninitialized
  private var tmp: os.Path = uninitialized

  override def beforeEach(context: BeforeEach): Unit =
    tmp = os.temp.dir(prefix = "nb-finish-tool-")
    prevRoot = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp / "data")

  override def afterEach(context: AfterEach): Unit =
    PathUtil.setDataRoot(prevRoot)
    os.remove.all(tmp)

  private def ctx(sid: Option[String]): ToolContext =
    ToolContext(projectRoot = tmp.toString, sessionId = sid)

  private def call(input: Json, sid: Option[String] = Some("delegate-a1")) =
    FinishTool.call(input.asObject.get, ctx(sid)).unsafeRunSync()

  private val minimal = Json.obj("status" -> "done".asJson, "summary" -> "Shipped the fix.".asJson)

  // ── A2 五字段契约 ──────────────────────────────────────────────────────

  test("A2 最小合法载荷：status + summary ⇒ accepted（终态结果串是 'accepted'，五字段的其余缺省）") {
    val res = call(minimal)
    assertEquals(res, Right(FinishTool.Accepted))
    assertEquals(FinishTool.Accepted, "accepted")
    assertEquals(FinishTool.parse(minimal.asObject.get), Right(FinishPayload("done", "Shipped the fix.")))
  }

  test("A2 全字段载荷：artifacts / verification / issues 逐项解析进载荷（顺序与内容不丢）") {
    val input = Json.obj(
      "status" -> "done".asJson,
      "summary" -> "Result first.".asJson,
      "artifacts" -> Json.arr(
        Json.obj("path" -> "/abs/a.png".asJson, "kind" -> "image".asJson, "note" -> "figure".asJson),
        Json.obj("path" -> "/abs/b.md".asJson)
      ),
      "verification" -> "sbt compile EXIT=0".asJson,
      "issues" -> Json.arr("PR-B not done yet".asJson)
    )
    val payload = FinishTool.parse(input.asObject.get).getOrElse(fail("must parse"))
    assertEquals(payload.status, FinishPayload.Done)
    assertEquals(payload.summary, "Result first.")
    assertEquals(
      payload.artifacts,
      List(FinishArtifact("/abs/a.png", Some("image"), Some("figure")), FinishArtifact("/abs/b.md", None, None))
    )
    assertEquals(payload.verification, Some("sbt compile EXIT=0"))
    assertEquals(payload.issues, List("PR-B not done yet"))
    assertEquals(call(input), Right(FinishTool.Accepted))
  }

  test("A2 校验：未知 status / 缺 summary / 缺 status / 空 verification 逐项拒收且错误点名该字段") {
    val badStatus = FinishTool.parse(Json.obj("status" -> "finished".asJson, "summary" -> "x".asJson).asObject.get)
    assert(badStatus.isLeft, "unknown status must be refused")
    assert(badStatus.left.getOrElse("").contains("unknown status 'finished'"), badStatus.toString)
    assert(badStatus.left.getOrElse("").contains("done | waiting"), "the allowed set is named")

    val noSummary = FinishTool.parse(Json.obj("status" -> "done".asJson).asObject.get)
    assertEquals(noSummary, Left("Finish requires 'summary' (the deliverable, markdown)"))

    val noStatus = FinishTool.parse(Json.obj("summary" -> "x".asJson).asObject.get)
    assert(noStatus.left.getOrElse("").contains("requires 'status'"), noStatus.toString)

    val blankVerification = FinishTool.parse(
      Json.obj("status" -> "done".asJson, "summary" -> "x".asJson, "verification" -> "  ".asJson).asObject.get
    )
    assertEquals(blankVerification.map(_.verification), Right(None), "blank verification collapses to None")
  }

  test("A2 校验失败走 ToolError（不进 transcript 的 'accepted'）：call 返回 Left 且原因点名字段") {
    val res = call(Json.obj("status" -> "done".asJson))
    assert(res.isLeft, res.toString)
    assert(res.left.getOrElse(ToolError("")).message.contains("summary"), res.toString)
  }

  test("A2 单调用规则：SoleCallRuleMessage 文本固定（工具描述、批内守卫、spec 三方逐字同源）") {
    val msg = FinishTool.SoleCallRuleMessage
    assert(msg.contains("Finish must be the ONLY tool call"), msg)
    assert(msg.contains("nothing from a batch that carries another call is executed"), msg)
    assert(FinishTool.description.contains("Call it ALONE"), "description states the same rule")
  }

  test("A2 inputSchema：status/summary 必填，status 枚举恒为 done|waiting，artifacts 的 path 必填") {
    val schema = FinishTool.inputSchema
    assertEquals(
      schema("required").flatMap(_.asArray).map(_.toList.flatMap(_.asString)),
      Some(List("status", "summary"))
    )
    val status = schema("properties")
      .flatMap(_.asObject)
      .flatMap(_("status"))
      .flatMap(_.asObject)
      .flatMap(_("enum"))
      .map(_.asArray.get.toList.flatMap(_.asString))
    assertEquals(status, Some(FinishPayload.Statuses))
    val artRequired = schema("properties")
      .flatMap(_.asObject)
      .flatMap(_("artifacts"))
      .flatMap(_.asObject)
      .flatMap(_("items"))
      .flatMap(_.asObject)
      .flatMap(_("required"))
      .map(_.asArray.get.toList.flatMap(_.asString))
    assertEquals(artRequired, Some(List("path")))
  }

  test("A2 structured standby waits: parse, JSON roundtrip and schema field types") {
    val input = Json.obj(
      "status" -> "waiting".asJson,
      "summary" -> "等 root 审批".asJson,
      "waitFor" -> "  root approval  ".asJson,
      "waitUntil" -> Json.fromLong(1_700_000_000_000L)
    )
    val payload = FinishTool.parse(input.asObject.get).getOrElse(fail("must parse"))
    assertEquals(payload.waitFor, Some("root approval"))
    assertEquals(payload.waitUntil, Some(1_700_000_000_000L))
    assertEquals(FinishPayload.fromJson(payload.toJson), Right(payload))
    def fieldType(name: String): Option[String] = FinishTool
      .inputSchema("properties")
      .flatMap(_.asObject)
      .flatMap(_(name))
      .flatMap(_.asObject)
      .flatMap(_("type"))
      .flatMap(_.asString)
    assertEquals(fieldType("waitFor"), Some("string"))
    assertEquals(fieldType("waitUntil"), Some("integer"))
  }

  test("A8 waiting docs promise a standby receipt and no engine-restart revival") {
    assert(FinishTool.description.contains("one-time standby receipt"))
    assert(FinishTool.description.contains("does NOT resume a pure standby"))
    assert(FinishTool.description.contains("ONLY wake leg is a Mail"))
    assert(!FinishTool.description.contains("an engine restart can wake"))
  }

  // ── A8 waiting 闸门 ────────────────────────────────────────────────────

  test("A8 Finish(waiting) 在有在飞后台任务时被拒（ToolError 点名数量 + bgwait），状态未被消费") {
    val sid = "delegate-b7"
    BgTaskRegistry.register("job-77", sid, "Full test suite", kind = "local").unsafeRunSync()
    try
      val res = call(Json.obj("status" -> "waiting".asJson, "summary" -> "waiting on approval".asJson), Some(sid))
      assert(res.isLeft, res.toString)
      val err = res.left.getOrElse(ToolError("")).message
      assert(err.contains("1 background job(s) are still in flight"), err)
      assert(err.contains("background_job_id") && err.contains("timeout"), s"bgwait must be named: $err")
      assert(err.contains("external waits"), "the waiting semantics are restated")
    finally BgTaskRegistry.unregister("job-77").unsafeRunSync()
  }

  test("A8 Finish(waiting) 无在飞任务 ⇒ accepted（外部等待是合法终态）") {
    val sid = "delegate-b8"
    assertEquals(
      call(Json.obj("status" -> "waiting".asJson, "summary" -> "awaiting Mail".asJson), Some(sid)),
      Right(FinishTool.Accepted)
    )
    assertEquals(FinishTool.inFlightCount(Some(sid)).unsafeRunSync(), 0)
  }

  test("A8 Finish(done) 不受在飞任务影响（done 由回合边界纪律约束，不是工具级闸门）") {
    val sid = "delegate-b9"
    BgTaskRegistry.register("job-78", sid, "watcher", kind = "local").unsafeRunSync()
    try assertEquals(call(minimal, Some(sid)), Right(FinishTool.Accepted))
    finally BgTaskRegistry.unregister("job-78").unsafeRunSync()
  }

  test("A8 inFlightCount 只数本会话的任务（别家会话的在飞任务不阻塞我的 waiting）") {
    BgTaskRegistry.register("job-80", "delegate-other", "x", kind = "local").unsafeRunSync()
    try
      assertEquals(FinishTool.inFlightCount(Some("delegate-mine")).unsafeRunSync(), 0)
      assertEquals(
        call(Json.obj("status" -> "waiting".asJson, "summary" -> "ok".asJson), Some("delegate-mine")),
        Right(FinishTool.Accepted)
      )
    finally BgTaskRegistry.unregister("job-80").unsafeRunSync()
  }

  // ── 恢复腿 ────────────────────────────────────────────────────────────

  test("A9 trailingFrom：转录尾部是一条 Finish tool_use ⇒ 取回同一载荷（cap 强制终判不降级）") {
    val input = Json.obj("status" -> "done".asJson, "summary" -> "All green: 4 gates EXIT=0".asJson)
    val use = Message(
      MessageRole.Assistant,
      Right(List(ContentBlock.ToolUse("tu-1", FinishTool.name, input.asObject.get, None)))
    )
    val result =
      Message(MessageRole.User, Right(List(ContentBlock.ToolResult("tu-1", FinishTool.Accepted, Some(false)))))
    val found = FinishTool.trailingFrom(List(Message(MessageRole.User, Left("task")), use, result))
    assertEquals(found.map(_._1).map(_.summary), Some("All green: 4 gates EXIT=0"))
    assertEquals(found.map(_._2), Some(use), "the assistant message is the turnFinal")
  }

  test("A9 trailingFrom：尾部是纯文本或别的工具 ⇒ None（绝不把文本冒充成 Finish）") {
    val text = Message(MessageRole.Assistant, Left("I think I am done."))
    assertEquals(FinishTool.trailingFrom(List(text)), None)
    val other = Message(
      MessageRole.Assistant,
      Right(List(ContentBlock.ToolUse("tu-2", "Bash", Json.obj("command" -> "ls".asJson).asObject.get, None)))
    )
    assertEquals(FinishTool.trailingFrom(List(other)), None)
    assertEquals(FinishTool.trailingFrom(Nil), None)
  }
end FinishToolSpec
