package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import io.circe.JsonObject
import munit.FunSuite
import nebflow.shared.{PathUtil, ToolCall}
import org.slf4j.LoggerFactory

import scala.jdk.CollectionConverters.*

/**
 * D（R3）同任务同文件写入合并 + E AGENTS.md 写入判定影子模式对照统计
 * （作者 2026-12-19 裁定）。
 */
class WriteGateShadowSpec extends FunSuite:

  override def beforeEach(context: munit.BeforeEach): Unit = WriteCardMerge.clear()
  override def afterEach(context: munit.AfterEach): Unit = WriteCardMerge.clear()

  private def editCall(path: String, id: String = "tc-1"): ToolCall =
    ToolCall(id, "Edit", JsonObject("file_path" -> path.asJson, "old_string" -> "a".asJson, "new_string" -> "b".asJson))

  private def ctx(
    sessionId: String = "s-1",
    taskId: Option[String] = None,
    cwd: Option[String] = None
  ): ToolContext =
    ToolContext(
      projectRoot = cwd.getOrElse("C:/ws"),
      sessionId = Some(sessionId),
      taskId = taskId,
      sessionCwd = cwd
    )

  // ── D：同任务同文件合并 ────────────────────────────────────────────────

  test("merge key: same task + same file => same key; different file/session/task => different keys") {
    val a = WriteCardMerge.keyOf(editCall("AGENTS.md"), ctx(cwd = Some("C:/ws")))
    val b = WriteCardMerge.keyOf(editCall("C:/ws/AGENTS.md"), ctx(cwd = Some("C:/ws")))
    val c = WriteCardMerge.keyOf(editCall("AGENTS.md"), ctx(sessionId = "s-2", cwd = Some("C:/ws")))
    val d = WriteCardMerge.keyOf(editCall("Soul.md"), ctx(cwd = Some("C:/ws")))
    assert(a.isDefined, "structured edit must enter the merge face")
    assertEquals(a, b, "relative vs absolute path to the same file must normalize to one key")
    assert(a != c, "different session => separate grant")
    assert(a != d, "different file => separate grant")
    assert(WriteCardMerge.targetOf(a.get).endsWith("/ws/AGENTS.md"), WriteCardMerge.targetOf(a.get))

    val t1 = WriteCardMerge.keyOf(editCall("AGENTS.md"), ctx(taskId = Some("task-1"), cwd = Some("C:/ws")))
    val t2 = WriteCardMerge.keyOf(editCall("AGENTS.md"), ctx(taskId = Some("task-2"), cwd = Some("C:/ws")))
    assert(t1.exists(_.startsWith("task:task-1|")))
    assert(t1 != t2, "different task => separate grant")
  }

  test("merge key negative control: Bash calls (no structured path) never enter the merge face") {
    val bash = ToolCall("tc-b", "Bash", JsonObject("command" -> "echo x >> AGENTS.md".asJson))
    assertEquals(WriteCardMerge.keyOf(bash, ctx(cwd = Some("C:/ws"))), None)
  }

  test("grant / approved / clear: approval covers later writes to the same file in the same task only") {
    val k = WriteCardMerge.keyOf(editCall("AGENTS.md"), ctx(cwd = Some("C:/ws"))).get
    val other = WriteCardMerge.keyOf(editCall("Soul.md"), ctx(cwd = Some("C:/ws"))).get
    assert(!WriteCardMerge.approved(k), "not approved before the human clicks")
    WriteCardMerge.grant(k)
    assert(WriteCardMerge.approved(k))
    assert(!WriteCardMerge.approved(other), "grant is scoped to one file")
    WriteCardMerge.clear()
    assert(!WriteCardMerge.approved(k), "clear resets the in-memory grants")
  }

  // ── E：影子模式对照统计 ────────────────────────────────────────────────

  private def capturedAudit[A](body: => A): (A, List[String]) =
    val lg = LoggerFactory.getLogger("stand.audit").asInstanceOf[LogbackLogger]
    val app = new ListAppender[ILoggingEvent]()
    app.start()
    lg.addAppender(app)
    try
      val out = body
      (out, app.list.asScala.toList.map(_.getFormattedMessage))
    finally lg.detachAppender(app)

  private def withDataRoot[A](body: os.Path => A): A =
    val tmp = os.temp.dir(prefix = "write-gate-shadow")
    val prev = PathUtil.dataRoot
    PathUtil.setDataRoot(tmp)
    try body(tmp)
    finally
      PathUtil.setDataRoot(prev)
      os.remove.all(tmp)

  test("shadow key is stable for one call and differs across call ids") {
    val k1 = WriteGateShadow.keyFor(editCall("AGENTS.md", "tc-1"), ctx(cwd = Some("C:/ws")))
    val k2 = WriteGateShadow.keyFor(editCall("AGENTS.md", "tc-1"), ctx(cwd = Some("C:/ws")))
    val k3 = WriteGateShadow.keyFor(editCall("AGENTS.md", "tc-2"), ctx(cwd = Some("C:/ws")))
    assert(k1.startsWith("wg-"), k1)
    assertEquals(k1, k2)
    assert(k1 != k3)
  }

  test("shadow verdict + outcome rows append to <dataRoot>/events/write-gate-shadow.jsonl with audit lines") {
    withDataRoot { root =>
      val key = WriteGateShadow.keyFor(editCall("AGENTS.md"), ctx(cwd = Some("C:/ws")))
      val (_, logs) = capturedAudit {
        (WriteGateShadow.recordVerdict(key, "s-1", "session:s-1", "C:/ws/AGENTS.md", "Edit", "allow", true) *>
          WriteGateShadow.recordOutcome(key, "s-1", "C:/ws/AGENTS.md", "approved")).unsafeRunSync()
      }
      val file = root / "events" / "write-gate-shadow.jsonl"
      assert(os.exists(file), "shadow JSONL must be written")
      val lines = os.read.lines(file).map(io.circe.parser.parse(_).toOption.getOrElse(Json.Null))
      assertEquals(lines.size, 2)
      assertEquals(lines.head.hcursor.downField("phase").as[String].toOption, Some("verdict"))
      assertEquals(lines.head.hcursor.downField("would").as[String].toOption, Some("allow"))
      assertEquals(lines.head.hcursor.downField("verdict").as[String].toOption, Some("allow"))
      assertEquals(lines.head.hcursor.downField("key").as[String].toOption, Some(key))
      assertEquals(lines(1).hcursor.downField("phase").as[String].toOption, Some("outcome"))
      assertEquals(lines(1).hcursor.downField("outcome").as[String].toOption, Some("approved"))
      assert(logs.exists(_.contains("[write-gate-judge:shadow] key=")), logs.toString)
      assert(logs.exists(_.contains("would=allow (shadow only — card still raised)")), logs.toString)
      assert(logs.exists(_.contains("[write-gate-judge:shadow-outcome] key=")), logs.toString)
    }
  }

  test("summarize joins verdicts and outcomes per key: agreement and disagreement counts") {
    def row(phase: String, key: String, extra: (String, Json)*): Json =
      Json.obj((Seq("phase" -> phase.asJson, "key" -> key.asJson) ++ extra)*)
    val rows = List(
      // allow → approved (agree)
      row("verdict", "k1", "would" -> "allow".asJson),
      row("outcome", "k1", "outcome" -> "approved".asJson),
      // allow → denied (would release but denied)
      row("verdict", "k2", "would" -> "allow".asJson),
      row("outcome", "k2", "outcome" -> "denied".asJson),
      // block → approved (would block but approved)
      row("verdict", "k3", "would" -> "block".asJson),
      row("outcome", "k3", "outcome" -> "approved".asJson),
      // block → timeout (agree: blocked and not approved)
      row("verdict", "k4", "would" -> "block".asJson),
      row("outcome", "k4", "outcome" -> "timeout".asJson),
      // unpaired verdict
      row("verdict", "k5", "would" -> "block".asJson)
    )
    val s = WriteGateShadow.summarize(rows)
    def i(k: String) = s.hcursor.downField(k).as[Int].toOption.getOrElse(-1)
    assertEquals(i("verdicts"), 5)
    assertEquals(i("wouldAllow"), 2)
    assertEquals(i("wouldBlock"), 3)
    assertEquals(i("outcomes"), 4)
    assertEquals(i("paired"), 4)
    assertEquals(i("agree"), 2)
    assertEquals(i("wouldReleaseButDenied"), 1)
    assertEquals(i("wouldBlockButApproved"), 1)
  }

  test(
    "RuleGuardJudge write-gate mode wire parsing: off/shadow/enforce; unknown defaults to shadow (fail-conservative)"
  ) {
    import RuleGuardJudge.WriteGateJudgeMode as M
    assertEquals(M.fromWire("off"), M.Off)
    assertEquals(M.fromWire("shadow"), M.Shadow)
    assertEquals(M.fromWire("ENFORCE"), M.Enforce)
    assertEquals(M.fromWire("bogus"), M.Shadow)
    assertEquals(M.fromWire(""), M.Shadow)
    assertEquals(M.wire(M.Enforce), "enforce")
  }

end WriteGateShadowSpec
