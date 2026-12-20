package nebflow.core

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.shared.{ContentBlock, Message, MessageRole, PathUtil}

/**
 * P0-c 验收 spec（kill-gate 变更 2026-12-12，design §10.2 / tasks P0-c）。
 *
 * 缺口：被掐那一轮不落盘，恢复提示语是一句固定假话「interrupted by a crash」——模型
 * 不知道自己上一轮做过什么、派过什么，于是原样重派（12-11 事故第 ④⑤ 环）。
 *
 * 本 spec 钉四件事：① 台账字段与写读round-trip；② 已完成调用 / 已派出子代理的机械求值；
 * ③ 提示语**如实**（watchdog-stop 不得说成 crash，必须逐字列出已完成调用与在飞调用）；
 * ④ 负控：没有台账时如实说「没有落盘记录」，也不冒充 crash。
 */
class InterruptedTurnSpec extends FunSuite:

  private def toolUse(id: String, name: String): Message =
    Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(id, name, io.circe.JsonObject.empty))))

  private def toolResult(id: String, isError: Boolean = false): Message =
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult(id, "ok", Some(isError)))))

  private def text(s: String): Message = Message(MessageRole.Assistant, Left(s))

  test("completedCallsOf counts only tool_use blocks that have a matching tool_result") {
    val transcript = List(
      toolUse("c1", "Bash"),
      toolResult("c1"),
      toolUse("c2", "Grep"),
      toolResult("c2", isError = true),
      toolUse("c3", "Subagent") // 无结果 = 在飞/未返回
    )
    val completed = InterruptedTurn.completedCallsOf(transcript)
    assertEquals(completed.map(_.toolName), List("Bash", "Grep"), "只有「调用 + 结果」成对才算已完成")
    assertEquals(completed.map(_.isError), List(false, true), "失败也要如实标出")
  }

  test("dispatchedChildrenOf lists Subagent calls that never returned") {
    val transcript = List(toolUse("s1", "Subagent"), toolUse("s2", "Subagent"), toolResult("s2"))
    val dispatched = InterruptedTurn.dispatchedChildrenOf(transcript)
    assertEquals(dispatched, List("s1"), "已派出未返回的子代理必须被逐字列出（12-11 第 ④ 环）")
  }

  test("the recovery nudge names the real cause instead of a crash") {
    val nudge = InterruptedTurn.nudge(
      Some(
        InterruptedTurn.Record(
          cause = InterruptedTurn.Cause.WatchdogStop,
          permitId = "",
          at = 1_000L,
          attempt = 2,
          turnStartMessageIdx = 7,
          inflightTool = Some("Subagent"),
          inflightElapsedMs = 667_000L,
          completed = List(InterruptedTurn.CompletedCall("Bash", false), InterruptedTurn.CompletedCall("Grep", true)),
          dispatchedChildren = List("s1")
        )
      )
    )
    assert(nudge.contains("stuck-task watchdog"), s"必须点明真实来源：$nudge")
    assert(nudge.contains("not a crash"), s"必须显式否认崩溃：$nudge")
    assert(!nudge.contains("interrupted by a crash"), "旧的固定假话必须消失")
    assert(nudge.contains("Bash"), "必须逐字列出已完成的工具调用")
    assert(nudge.contains("Grep (failed)"), "失败的调用也要如实标出")
    assert(nudge.contains("Subagent"), "必须点名在飞的那一次调用")
    assert(nudge.contains("667s"), "必须给出在飞调用已耗时")
    assert(nudge.contains("s1"), "必须列出已派出未返回的子代理")
    assert(nudge.contains("do not re-dispatch"), "必须给出「已完成的不重做」指令")
  }

  test("a genuine crash still says crash") {
    val nudge = InterruptedTurn.nudge(
      Some(
        InterruptedTurn.Record(
          cause = InterruptedTurn.Cause.Crash,
          permitId = "",
          at = 0L,
          attempt = 1,
          turnStartMessageIdx = 0,
          inflightTool = None,
          inflightElapsedMs = 0L,
          completed = Nil,
          dispatchedChildren = Nil
        )
      )
    )
    assert(nudge.contains("genuine crash"), "真崩溃也得说真话（不是一律否认 crash）")
    assert(nudge.contains("Completed tool calls this turn: none"), "空集也要如实说清")
  }

  test("no ledger is reported honestly and never disguised as a crash (negative control)") {
    val nudge = InterruptedTurn.nudge(None)
    assert(nudge.contains("no structured record"), s"无台账 ⇒ 如实说明：$nudge")
    assert(!nudge.contains("interrupted by a crash"), "无台账也不得冒充崩溃")
  }

  test("a human click is recorded as a human click, not as a lifecycle or crash form") {
    val nudge = InterruptedTurn.nudge(
      Some(
        InterruptedTurn.Record(
          cause = InterruptedTurn.Cause.HumanClick,
          permitId = "permit-1",
          at = 0L,
          attempt = 1,
          turnStartMessageIdx = 0,
          inflightTool = None,
          inflightElapsedMs = 0L,
          completed = Nil,
          dispatchedChildren = Nil
        )
      )
    )
    assert(nudge.contains("because a human ended it"), s"人点的形态必须说人点的：$nudge")
  }

  test("the ledger round-trips through the data root and the cause enum is closed") {
    val tmp = os.temp.dir()
    val previous = PathUtil.dataRoot
    try
      PathUtil.setDataRoot(tmp)
      val sessionId = "delegate-interrupted-turn-spec"
      val record = InterruptedTurn.Record(
        cause = InterruptedTurn.Cause.WatchdogStop,
        permitId = "",
        at = 12_345L,
        attempt = 3,
        turnStartMessageIdx = 9,
        inflightTool = Some("Bash"),
        inflightElapsedMs = 600_000L,
        completed = List(InterruptedTurn.CompletedCall("Read", false)),
        dispatchedChildren = Nil
      )
      val written = InterruptedTurn
        .recordStop(
          sessionId,
          InterruptedTurn.Cause.WatchdogStop,
          record.at,
          record.attempt,
          record.inflightTool,
          record.inflightElapsedMs,
          transcript = Some(List(toolUse("c1", "Read"), toolResult("c1")))
        )
        .unsafeRunSync()
      assert(written.isDefined, "台账必须落盘")
      assert(os.exists(InterruptedTurn.pathFor(sessionId)), "台账路径 = <dataRoot>/sessions/<sid>/interrupted-turn.json")
      val loaded = InterruptedTurn.load(sessionId).unsafeRunSync()
      assertEquals(loaded.map(_.cause), Some(InterruptedTurn.Cause.WatchdogStop))
      assertEquals(loaded.map(_.attempt), Some(3))
      assertEquals(loaded.map(_.completed.map(_.toolName)), Some(List("Read")))
      // 未知 cause 归一为 crash（封闭词表之外不得原样写盘）
      assertEquals(InterruptedTurn.Cause.All.size, 5, "cause 词表封闭：五个成员，不得自由文本")
    finally PathUtil.setDataRoot(previous)
  }
