package nebflow.llm.providers

import io.circe.{Json, JsonObject}
import munit.FunSuite
import nebflow.llm.SendMessageParams
import nebflow.shared.*

class RequestContextCacheSpec extends FunSuite:
  private val anthropic = new AnthropicAdapter("http://localhost:0", "k", null)
  private val openai = new OpenAiAdapter("http://localhost:0", "k", null)
  // 时钟简化批（2026-11-06）退役动态段时钟；时间感知方案 A 批（作者令 2026-12-20）
  // 以**信息尾锚**回归（TimeAnchor.requestLine → AgentSessionExecution 主构造点
  // systemDynamic，仅非 compact 主推理请求）。本 spec 钉装配语义：每轮变化的临时
  // 尾段只落在持久历史断点之后；夹具字面串即生产形态（`[request clock]` 标记 + Now 行）。
  private val clock1 = "[request clock] Now: 2026-11-05 22:13:20 +08:00 周四 | epoch_ms 1793920000000"
  private val clock2 = "[request clock] Now: 2026-11-05 22:14:20 +08:00 周四 | epoch_ms 1793920060000"

  private val history = List(
    Message(MessageRole.User, Left("inspect file")),
    Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("c1", "Read", JsonObject.empty)))),
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult("c1", "file contents", Some(false)))))
  )

  private def params(msgs: List[Message], clock: Option[String]) = SendMessageParams(
    messages = msgs,
    model = "deepseek-flash",
    systemStable = Some("Stable instructions"),
    systemDynamic = clock,
    tools = Some(List(ToolDefinition("Read", "read file", JsonObject.empty)))
  )
  private def messages(body: Json): List[Json] = body.hcursor.get[List[Json]]("messages").toOption.get
  private def blocks(msg: Json): Vector[Json] = msg.hcursor.get[Vector[Json]]("content").toOption.get

  test("Anthropic: changing clocks follow the cached tool result, preserving pairing and all history blocks") {
    for streaming <- List(false, true) do
      val p = params(history, Some(clock1))
      val a = anthropic.bodyOf(p, streaming)
      val b = anthropic.bodyOf(p.copy(systemDynamic = Some(clock2)), streaming)
      assertEquals(a.hcursor.downField("system").focus, b.hcursor.downField("system").focus)
      assertEquals(a.hcursor.downField("tools").focus, b.hcursor.downField("tools").focus)
      val am = messages(a)
      val bm = messages(b)
      assertEquals(am.size, 3)
      assertEquals(am.init, bm.init)
      assertEquals(blocks(am.last).init, blocks(bm.last).init)
      assertEquals(blocks(am.last).head.hcursor.get[String]("type").toOption, Some("tool_result"))
      assert(blocks(am.last).head.hcursor.downField("cache_control").focus.isDefined)
      assertEquals(blocks(am.last).last.hcursor.get[String]("text").toOption, Some(clock1))
      assertEquals(blocks(bm.last).last.hcursor.get[String]("text").toOption, Some(clock2))
      assert(blocks(am.last).last.hcursor.downField("cache_control").focus.isEmpty)
      assertEquals(p.messages, history, "ephemeral clock must not be persisted")
  }

  test("Anthropic: assistant tail keeps its breakpoint before a separate clock message") {
    val h = history :+ Message(MessageRole.Assistant, Left("finished"))
    val m = messages(anthropic.bodyOf(params(h, Some(clock1)), streaming = false))
    assertEquals(m.size, h.size + 1)
    assertEquals(m.last.hcursor.get[String]("role").toOption, Some("user"))
    assertEquals(blocks(m.last).head.hcursor.get[String]("text").toOption, Some(clock1))
    assert(blocks(m(m.size - 2)).last.hcursor.downField("cache_control").focus.isDefined)
  }

  test("OpenAI: both reasoning passback modes preserve the entire prefix before the current clock") {
    for passback <- List(false, true) do
      val p = params(history, Some(clock1))
      val a = openai.requestMessages(p, passback)
      val b = openai.requestMessages(p.copy(systemDynamic = Some(clock2)), passback)
      assertEquals(a.init, b.init)
      assertEquals(a.init, openai.requestMessages(p.copy(systemDynamic = None), passback))
      assertEquals(a(a.size - 2).hcursor.get[String]("role").toOption, Some("tool"))
      assertEquals(a.last.hcursor.get[String]("role").toOption, Some("user"))
      assertEquals(a.last.hcursor.get[String]("content").toOption, Some(clock1))
      assertEquals(b.last.hcursor.get[String]("content").toOption, Some(clock2))
      assertEquals(p.messages, history)
  }

  test("empty history and absent/empty clocks do not lose context or add blank messages") {
    for empty <- List(None, Some("")) do
      intercept[IllegalStateException] { anthropic.bodyOf(params(Nil, empty), false) }
      assertEquals(openai.requestMessages(params(Nil, empty), false).size, 1) // system only
    val am = messages(anthropic.bodyOf(params(Nil, Some(clock1)), false))
    assertEquals(am.size, 1)
    assertEquals(blocks(am.head).head.hcursor.get[String]("text").toOption, Some(clock1))
    assertEquals(
      openai.requestMessages(params(Nil, Some(clock1)), false).last.hcursor.get[String]("content").toOption,
      Some(clock1)
    )
  }

  // 方案 A 批（2026-12-20）：生产形态 = requestOnlyContext（REQUEST-ONLY 提醒）在前、
  // 请求尾锚（systemDynamic）殿后，两者都在持久历史断点之后；尾锚变化只动最尾一块，
  // system / tools / 持久历史逐字节不变，且 params.messages 永不被改写（持久化不变量：
  // 时钟不落 state.messages / SessionStore / systemStable——agent 面由
  // RequestContextAssemblySpec / ReminderWiringSpec 钉）。
  private val reminderCtx = List(
    Message(MessageRole.User, Left("<system-reminder>Pending schedules: …</system-reminder>"))
  )

  test("requestOnlyContext rides before the request clock on both adapters; prefix and system stay byte-identical") {
    for streaming <- List(false, true) do
      val p = params(history, Some(clock1)).copy(requestOnlyContext = reminderCtx)
      val a = anthropic.bodyOf(p, streaming)
      val b = anthropic.bodyOf(p.copy(systemDynamic = Some(clock2)), streaming)
      assertEquals(a.hcursor.downField("system").focus, b.hcursor.downField("system").focus)
      assertEquals(a.hcursor.downField("tools").focus, b.hcursor.downField("tools").focus)
      val am = messages(a)
      val bm = messages(b)
      assertEquals(am.size, 3, "ephemeral tail must stay inside the trailing user message")
      assertEquals(am.init, bm.init)
      val tail = blocks(am.last)
      assertEquals(
        tail.last.hcursor.get[String]("text").toOption,
        Some(clock1),
        "the request clock must be the LAST ephemeral block"
      )
      assertEquals(
        tail(tail.size - 2).hcursor.get[String]("text").toOption,
        Some(reminderCtx.head.textContent),
        "requestOnlyContext rides immediately before the request clock"
      )
      // 头块 = 持久历史尾块（tool_result，断点 marker 的合法载体）；临时追加块
      // （requestOnlyContext + 请求尾锚）一律不带 marker。
      assert(
        tail.drop(1).forall(blk => blk.hcursor.downField("cache_control").focus.isEmpty),
        "no ephemeral block may carry the cache marker"
      )
      assertEquals(tail.head.hcursor.get[String]("type").toOption, Some("tool_result"))
      assert(tail.head.hcursor.downField("cache_control").focus.isDefined)
      assertEquals(p.messages, history, "ephemeral tail must never mutate params.messages")
      val systemText = a.hcursor.downField("system").focus.get.noSpaces
      assert(!systemText.contains("epoch_ms"), "the request clock must never enter the system prefix")
    for passback <- List(false, true) do
      val p = params(history, Some(clock1)).copy(requestOnlyContext = reminderCtx)
      val a = openai.requestMessages(p, passback)
      val b = openai.requestMessages(p.copy(systemDynamic = Some(clock2)), passback)
      assertEquals(a.init, b.init, "system + full history prefix must be byte-identical across clocks")
      assertEquals(a(a.size - 2).hcursor.get[String]("content").toOption, Some(reminderCtx.head.textContent))
      assertEquals(a.last.hcursor.get[String]("content").toOption, Some(clock1))
      assertEquals(p.messages, history)
  }

  test("blank requestOnlyContext entries are dropped; absent clock with present context adds no blank tail") {
    // 空串条目在两面都被丢弃（Anthropic !isBlank / OpenAI nonEmpty）；纯空白串
    // （"   "）两适配器判据不同（OpenAI 会保留）——既有行为，本批不改不钉。
    val mixed = reminderCtx :+ Message(MessageRole.User, Left(""))
    val p = params(history, None).copy(requestOnlyContext = mixed)
    val am = messages(anthropic.bodyOf(p, streaming = false))
    assertEquals(am.size, 3)
    val tail = blocks(am.last)
    assertEquals(tail.last.hcursor.get[String]("text").toOption, Some(reminderCtx.head.textContent))
    assert(tail.forall(blk => !blk.hcursor.get[String]("text").toOption.exists(_.isBlank)))
    val oa = openai.requestMessages(p, passback = false)
    assertEquals(oa.last.hcursor.get[String]("content").toOption, Some(reminderCtx.head.textContent))
  }
end RequestContextCacheSpec
