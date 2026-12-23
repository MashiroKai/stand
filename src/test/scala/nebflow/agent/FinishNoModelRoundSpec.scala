package nebflow.agent

import munit.FunSuite

/**
 * A4 的静态面（`tasks.md` A4：`ToolsComplete` 钩子 → `finishViaTool`，之后**没有**
 * `pipeLlmCall`）：调用即终态。
 *
 * 运行期的「之后没有模型调用」由隔离实例上的真端到端会话取证（转录 + LLM 请求计数）；
 * 这里钉的是**代码面**不变式——收口腿里一条模型调用都不得存在。任一处回填
 * `pipeLlmCall` 都会让 `Finish` 变成「提交后再让模型空转一轮」，正是作者裁定 ②
 * 要消除的形态。
 */
class FinishNoModelRoundSpec extends FunSuite:

  private val source = os.read(os.pwd / "src" / "main" / "scala" / "nebflow" / "agent" / "AgentFinishTurn.scala")

  /** Slice one method/val body: from its signature to the next member at 2-space indent. */
  private def bodyOf(signature: String): String =
    val start = source.indexOf(signature)
    assert(start >= 0, s"$signature not found in AgentFinishTurn.scala")
    val tail = source.slice(start + signature.length, source.length)
    val cut = tail.linesIterator.toList match
      case _ :: rest =>
        val idx = rest.indexWhere(l =>
          l.startsWith("  /**") || l.startsWith("  private") || l.startsWith("  def ") || l.startsWith("  end ")
        )
        if idx < 0 then rest.mkString("\n") else rest.take(idx).mkString("\n")
      case Nil => ""
    cut

  test("A4 finishViaTool 体内零模型调用（Finish 之后不再开轮）") {
    val body = bodyOf("private[agent] def finishViaTool(")
    assert(!body.contains("pipeLlmCall"), s"finishViaTool must not call the model:\n$body")
    assert(body.contains("finishTurnBody"), "it lands the terminal envelope")
  }

  test("A4 收口腿把带 Finish 的 assistant 消息当终稿（不追加第二条终稿消息）") {
    val body = bodyOf("private[agent] def finishViaTool(")
    assert(body.contains("turnFinalOverride"), "the assistant Finish message is the turn final")
  }

  test("A4 acceptTextAsDone 零模型调用（按 done 接受时不再空转一轮）") {
    val body = bodyOf("private def acceptTextAsDone(")
    assert(!body.contains("pipeLlmCall"), s"accepting text as done must not burn another round:\n$body")
    assert(body.contains("NoFinishAnnotation"), "the accepted payload carries the [no-finish] note")
  }

  test("A4 批边界接线在册：ToolsComplete 漏斗先判 Finish 载荷再 pipeLlmCall（常态 + 保护面两条）") {
    val processing = os.read(os.pwd / "src" / "main" / "scala" / "nebflow" / "agent" / "AgentProcessing.scala")
    val calls = processing.sliding("AgentFinishTurn.finishViaTool(".length).count(_ == "AgentFinishTurn.finishViaTool(")
    assertEquals(calls, 2, "the normal arm and the protected arm each route a finish payload")
    val funnel = processing.indexOf("AgentFinishTurn.finishViaTool(")
    val nextPipe = processing.indexOf("pipeLlmCall(", funnel)
    assert(funnel > 0 && nextPipe > funnel, "the finish call sits at the batch funnel, before the next model round")
    assert(
      processing.contains("tc.results.collectFirst { case (_, r) if r.finish.isDefined => r.finish.get }"),
      "the payload is read off the batch results (ToolExecResult.finish)"
    )
  }

  test("A4 唯一续轮入口：handleExecutorTextEnding 的提醒腿只有一处 pipeLlmCall") {
    val body = bodyOf("private def handleExecutorTextEnding(")
    val occurrences = body.sliding("pipeLlmCall".length).count(_ == "pipeLlmCall")
    assertEquals(occurrences, 1, s"exactly one call site (inside the shared remind()):\n$body")
  }

  test("A8 分支 2（Finish 即清场）：InFlightExhausted 自动清场后按 done 交付，不再走 completion hold") {
    val body = bodyOf("private def handleExecutorTextEnding(")
    val start = body.indexOf("TextEnding.InFlightExhausted")
    assert(start >= 0, s"InFlightExhausted branch missing:\n$body")
    val nextCase = body.indexOf("TextEnding.AcceptAsDone", start)
    val branch = if nextCase > start then body.slice(start, nextCase) else body.slice(start, body.length)
    assert(branch.contains("acceptTextAsDone"), s"the exhausted branch must deliver via acceptTextAsDone:\n$branch")
    assert(!branch.contains("pipeLlmCall"), s"no extra model round on the exhausted branch:\n$branch")
    assert(
      !branch.contains("finishTurn("),
      s"the exhausted branch no longer falls back to a non-terminal finishTurn:\n$branch"
    )
  }
end FinishNoModelRoundSpec
