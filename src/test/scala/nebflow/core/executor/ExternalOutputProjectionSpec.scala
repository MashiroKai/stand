package nebflow.core.executor

import munit.FunSuite

/**
 * 输出可读批（2026-12-20 作者裁定③）：[[ExternalOutputProjection]] 单行投影的
 * 分类口径——采样行取自真实事故 raw log
 * `D:/stand-data/sessions/external-qoder-cn-b561408d/external-8203f2ff-….log`
 * （行 165-168/176/186/249 的 permission_denied 与 assistant/tool 形态）。
 *
 * 钉住的契约：
 *   - 四类可读（助手文本/工具调用/权限拒绝/结果）各归其位，denied 带 tool_name 与 message；
 *   - init 等协议事件 = Other（计事件行不渲染）；
 *   - **非 JSON 噪声行不误分类**（Noise——计数与渲染都留痕，不冒充事件）；
 *   - Accumulator 计数与 ExternalOutputStore.read 的响应字段同源同值。
 */
class ExternalOutputProjectionSpec extends FunSuite:

  private val deniedLine =
    """{"type":"system","tool_name":"Bash","tool_use_id":"85835159-b089-443c-b07e-85843b4282a5","message":"Tool use was denied: this call requires approval, but this session has no approval surface (nobody can answer a permission prompt), so it was denied automatically.","decision_reason_type":"other","decision_reason":"Tool use was denied: this call requires approval.","subtype":"permission_denied","uuid":"29b25805","session_id":"d6c1fe1c"}"""

  private val assistantLine =
    """{"type":"assistant","message":{"id":"msg_01","role":"assistant","content":[{"type":"text","text":"我先看目录结构。"}]}}"""

  private val assistantToolLine =
    """{"type":"assistant","message":{"id":"msg_02","role":"assistant","content":[{"type":"tool_use","id":"tu_1","name":"Bash","input":{"command":"cd /tmp && ls"}}]}}"""

  private val resultLine =
    """{"type":"result","subtype":"success","is_error":false,"result":"任务完成：COMPOUND-OK-42","session_id":"d6c1fe1c"}"""

  private val initLine =
    """{"type":"system","subtype":"init","session_id":"d6c1fe1c","model":"qoder-max"}"""

  private val toolResultLine =
    """{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu_1","content":[{"type":"text","text":"COMPOUND-OK-42"}]}]}}"""

  test("permission_denied line classifies with tool name and message"):
    val ev = ExternalOutputProjection.classify(deniedLine).getOrElse(fail("denied line did not classify"))
    assertEquals(ev.kind, ExternalOutputProjection.Kind.PermissionDenied)
    assertEquals(ev.label, "Bash")
    assert(ev.detail.contains("denied"), ev.detail)

  test("assistant text and tool_use lines classify into text / tool"):
    val text = ExternalOutputProjection.classify(assistantLine).getOrElse(fail("assistant line did not classify"))
    assertEquals(text.kind, ExternalOutputProjection.Kind.AssistantText)
    assertEquals(text.detail, "我先看目录结构。")
    val tool = ExternalOutputProjection.classify(assistantToolLine).getOrElse(fail("tool line did not classify"))
    assertEquals(tool.kind, ExternalOutputProjection.Kind.ToolCall)
    assertEquals(tool.label, "Bash")

  test("result line carries the terminal text; init/tool_result are event-only (Other)"):
    val res = ExternalOutputProjection.classify(resultLine).getOrElse(fail("result line did not classify"))
    assertEquals(res.kind, ExternalOutputProjection.Kind.Result)
    assert(res.detail.contains("COMPOUND-OK-42"))
    assertEquals(ExternalOutputProjection.classify(initLine).map(_.kind), Some(ExternalOutputProjection.Kind.Other))
    assertEquals(
      ExternalOutputProjection.classify(toolResultLine).map(_.kind),
      Some(ExternalOutputProjection.Kind.Other)
    )

  test("non-JSON noise never misclassifies as an event; empty lines vanish"):
    val noise = List("not json at all", "{broken json", "[1,2,3]")
    noise.foreach { line =>
      assertEquals(ExternalOutputProjection.classify(line).map(_.kind), Some(ExternalOutputProjection.Kind.Noise), line)
    }
    assertEquals(ExternalOutputProjection.classify(""), None)
    assertEquals(ExternalOutputProjection.classify("   "), None)

  test(
    "codex dialect: item.started command_execution → tool; item.completed agent_message → text; turn.completed → result"
  ):
    val tool = ExternalOutputProjection
      .classify("""{"type":"item.started","item":{"type":"command_execution","command":"sbt compile"}}""")
      .getOrElse(fail("codex command line did not classify"))
    assertEquals(tool.kind, ExternalOutputProjection.Kind.ToolCall)
    assertEquals(tool.label, "sbt")
    val text = ExternalOutputProjection
      .classify("""{"type":"item.completed","item":{"type":"agent_message","id":"m1","text":"done"}}""")
      .getOrElse(fail("codex message line did not classify"))
    assertEquals(text.kind, ExternalOutputProjection.Kind.AssistantText)
    assertEquals(
      ExternalOutputProjection.classify("""{"type":"turn.completed","usage":{}}""").map(_.kind),
      Some(ExternalOutputProjection.Kind.Result)
    )

  test("accumulator exact counts (readable=event-Other-Noise; four readable kinds)"):
    val acc = new ExternalOutputProjection.Accumulator
    List(
      initLine,
      assistantLine,
      assistantToolLine,
      deniedLine,
      deniedLine,
      resultLine,
      toolResultLine,
      "plain noise",
      "{broken"
    )
      .foreach(acc.count)
    assertEquals(acc.event, 7L) // init + assistant + tool + denied×2 + result + tool_result
    assertEquals(acc.noise, 2L)
    assertEquals(acc.readable, 5L) // assistant + tool + denied×2 + result
    assertEquals(acc.assistant, 1L)
    assertEquals(acc.tool, 1L)
    assertEquals(acc.denied, 2L)
    assertEquals(acc.result, 1L)

  test("eventsOf keeps the tail window (bounded)"):
    val lines = List.fill(150)(initLine)
    assertEquals(ExternalOutputProjection.eventsOf(lines, max = 100).length, 100)
    assertEquals(ExternalOutputProjection.eventsOf(List(assistantLine, initLine), max = 100).length, 2)
end ExternalOutputProjectionSpec
