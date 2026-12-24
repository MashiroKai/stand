package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.shared.{ContentBlock, FinishArtifact, FinishPayload, Message, MessageRole, PathUtil}

import scala.compiletime.uninitialized

/**
 * A2 + A8 spec：`Finish` 工具本体（五字段契约、逐项校验、waiting 的在飞拒收、
 * done 即清场——自动结束本会话自有等待型后台任务并带清单+尾段、persistent 保留、
 * 不误杀父/兄弟会话、批内单调用规则）。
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

  test("A8 Finish(done) 即清场：自动结束本会话等待型任务，结果带清单+输出尾段，出册/进程死/留存 cancelled") {
    val sid = "delegate-fin1"
    val jobId = "fin-own-1"
    val shell = ShellSession.forSession(sid).unsafeRunSync()
    try
      (
        for
          _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some(jobId))
          _ <- BgTaskRegistry.register(jobId, sid, "long watcher", kind = "local", rootSessionId = sid)
          buf <- BgTaskOutputStore.open(jobId)
          _ <- IO {
            buf.append("compiling layer 1")
            buf.append("compiling layer 2")
          }
          res <- FinishTool.call(minimal.asObject.get, ctx(Some(sid)))
        yield res
      ).unsafeRunSync() match
        case Left(err) => fail(s"Finish(done) must be accepted: $err")
        case Right(content) =>
          assert(content.startsWith(s"${FinishTool.Accepted}\n\n[auto-cancelled background tasks]"), content)
          assert(content.contains(s"1 waiting-type background task(s)"), content)
          assert(content.contains(s"- $jobId — long watcher"), content)
          assert(content.contains("output tail:"), content)
          assert(content.contains("compiling layer 1") && content.contains("compiling layer 2"), content)
          assertEquals(BgTaskRegistry.tasksOf(sid).unsafeRunSync().map(_.jobId), Nil, "清单内任务必须出册")
          val health = shell.getBackgroundJobHealth(jobId).unsafeRunSync()
          assert(health.isEmpty || !health.exists(_.isAlive), s"进程必须已死/出任务图: $health")
          val stored = BgTaskOutputStore.read(jobId, 0L).unsafeRunSync()
          assertEquals(stored.map(_.status), Some("cancelled"), "留存区必须翻 cancelled")
    finally
      shell.cancelBackgroundJob(jobId).attempt.unsafeRunSync()
      BgTaskRegistry.unregister(jobId).attempt.unsafeRunSync()
      ShellSession.destroySession(sid).attempt.unsafeRunSync()
  }

  test("A8 Finish(done) 保留 persistent 服务型任务（不清场，结果仍是纯 accepted，行在册且进程存活）") {
    val sid = "delegate-fin2"
    val jobId = "fin-pers-1"
    val shell = ShellSession.forSession(sid).unsafeRunSync()
    try
      (
        for
          _ <- shell.executeBackground(
            "sleep 3600",
            jobIdOverride = Some(jobId),
            hardTimeoutMs = 3000,
            stuckWindowSec = 2,
            healthCheckIntervalSec = 1,
            persistent = true
          )
          _ <- BgTaskRegistry.register(jobId, sid, "dev server", kind = "local", rootSessionId = sid, persistent = true)
          // 等真实进程句柄落地（executeBackground 返回与 procRef 赋值之间是异步的）
          _ <- IO {
            val deadline = System.currentTimeMillis() + 5000L
            var alive = false
            while !alive && System.currentTimeMillis() < deadline do
              alive = shell.getBackgroundJobHealth(jobId).unsafeRunSync().exists(_.isAlive)
              if !alive then Thread.sleep(20L)
            assert(alive, "persistent 进程必须在 Finish 之前已存活")
          }
          res <- FinishTool.call(minimal.asObject.get, ctx(Some(sid)))
        yield res
      ).unsafeRunSync() match
        case Left(err) => fail(s"Finish(done) must be accepted: $err")
        case Right(content) =>
          assertEquals(content, FinishTool.Accepted, "无等待型可清场 ⇒ 结果串保持原样")
          assertEquals(BgTaskRegistry.tasksOf(sid).unsafeRunSync().map(_.jobId), List(jobId), "persistent 行保留")
          val health = shell.getBackgroundJobHealth(jobId).unsafeRunSync()
          assert(health.exists(_.isAlive), s"persistent 进程必须存活: $health")
    finally
      shell.cancelBackgroundJob(jobId).attempt.unsafeRunSync()
      BgTaskRegistry.unregister(jobId).attempt.unsafeRunSync()
      ShellSession.destroySession(sid).attempt.unsafeRunSync()
  }

  test("A8 Finish(done) 不误杀父/兄弟会话任务：只清本会话自有等待型（rootSessionId==sid 的子会话任务也保留）") {
    val sid = "delegate-fin3"
    val ownJob = "fin-mine-3"
    val childJob = "fin-child-3"
    val siblingJob = "fin-sib-3"
    val shell = ShellSession.forSession(sid).unsafeRunSync()
    try
      (
        for
          _ <- shell.executeBackground("sleep 3600", jobIdOverride = Some(ownJob))
          _ <- BgTaskRegistry.register(ownJob, sid, "my own task", kind = "local", rootSessionId = sid)
          // 子会话任务：sessionId 不同，但 rootSessionId == sid（waitingFor 会命中，tasksOf 不命中）
          _ <- BgTaskRegistry.register(
            childJob,
            "delegate-fin3-child",
            "child task",
            kind = "remote",
            rootSessionId = sid,
            deviceName = "KAI"
          )
          // 兄弟会话任务：root 不同
          _ <- BgTaskRegistry.register(
            siblingJob,
            "delegate-fin3-sib",
            "sibling task",
            kind = "remote",
            rootSessionId = "nebula-root",
            deviceName = "KAI"
          )
          res <- FinishTool.call(minimal.asObject.get, ctx(Some(sid)))
        yield res
      ).unsafeRunSync() match
        case Left(err) => fail(s"Finish(done) must be accepted: $err")
        case Right(content) =>
          assert(content.contains(s"- $ownJob — my own task"), content)
          assert(!content.contains(childJob), s"子会话任务不得入清场清单: $content")
          assert(!content.contains(siblingJob), s"兄弟会话任务不得入清场清单: $content")
          assertEquals(BgTaskRegistry.tasksOf(sid).unsafeRunSync().map(_.jobId), Nil, "仅自有等待型出册")
          val remaining = BgTaskRegistry.allActiveTasks.unsafeRunSync().map(_.jobId).toSet
          assert(remaining.contains(childJob), s"子会话任务必须保留: $remaining")
          assert(remaining.contains(siblingJob), s"兄弟会话任务必须保留: $remaining")
    finally
      shell.cancelBackgroundJob(ownJob).attempt.unsafeRunSync()
      List(ownJob, childJob, siblingJob).foreach(j => BgTaskRegistry.unregister(j).attempt.unsafeRunSync())
      ShellSession.destroySession(sid).attempt.unsafeRunSync()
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
