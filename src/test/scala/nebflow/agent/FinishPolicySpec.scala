package nebflow.agent

import munit.FunSuite
import nebflow.actor.{AgentCommand, ActorRef, AgentDef, MainBotIdentity}

/**
 * A1 spec（design §1/§2）：执行面身份判据 —— 只有 delegate 会话、阻塞型 Subagent 子会话、
 * flow node 是**执行面**（`Finish` 可见，回合边界规则适用）；root / temp / ask 永不是。
 *
 * 这张表是 `Finish` 的唯一可见性裁决：它同时决定工具清单是否追加 `Finish`
 * （`AgentSessionExecution.buildAllowedToolSet`）与回合边界是否执行执行面纪律
 * （`AgentFinishTurn`）。任一项翻面 ⇒ `Finish` 要么落到人面会话（越权收口），要么
 * 从 delegate 消失（无语义收口通道）。
 */
class FinishPolicySpec extends FunSuite:

  private val parentRef = null.asInstanceOf[ActorRef[AgentCommand]]
  private val delegateDef = AgentDef(name = "stand", description = "delegate", tools = Nil, systemPrompt = "")
  private val otherDef = AgentDef(name = "reviewer", description = "an agent", tools = Nil, systemPrompt = "")
  private val rootDef = AgentDef(name = MainBotIdentity.Name, description = "root", tools = Nil, systemPrompt = "")

  /** (label, agentDef, depth, parentRef, sessionId, isFlowNode, temp, ask, expected) */
  private def table: List[
    (String, Option[AgentDef], Int, Option[ActorRef[AgentCommand]], Option[String], Boolean, Boolean, Boolean, Boolean)
  ] =
    List(
      ("delegate session (id prefix)", Some(delegateDef), 0, None, Some("delegate-d2a1"), false, false, false, true),
      (
        "blocking subagent child (parentRef set, depth 0)",
        Some(otherDef),
        0,
        Some(parentRef),
        Some("sid-9f"),
        false,
        false,
        false,
        true
      ),
      (
        "supervised depth > 0 without parentRef (tool-list face)",
        Some(otherDef),
        2,
        None,
        Some("sid-2c"),
        false,
        false,
        false,
        true
      ),
      ("flow node", Some(otherDef), 0, None, Some("node-77"), true, false, false, true),
      ("nebula root (depth 0)", Some(rootDef), 0, None, Some("root-1"), false, false, false, false),
      (
        "an ordinary agent at depth 0 with no parent (bot face)",
        Some(otherDef),
        0,
        None,
        Some("bot-3"),
        false,
        false,
        false,
        false
      ),
      (
        "temp session even with a parentRef",
        Some(otherDef),
        0,
        Some(parentRef),
        Some("temp-4"),
        false,
        true,
        false,
        false
      ),
      (
        "ask session even with a parentRef",
        Some(otherDef),
        0,
        Some(parentRef),
        Some("ask-5"),
        false,
        false,
        true,
        false
      ),
      ("no agentDef at all (REST direct / harness)", None, 0, None, None, false, false, false, false)
    )

  test("A1 执行面判据表：delegate / subagent 子 / node 为真，root / bot / temp / ask 为假") {
    table.foreach { case (label, def_, depth, parent, sid, node, temp, ask, expected) =>
      assertEquals(
        FinishPolicy.isExecutorSession(def_, depth, parent, sid, node, tempSession = temp, askSession = ask),
        expected,
        s"$label ($sid, depth=$depth, flowNode=$node, temp=$temp, ask=$ask)"
      )
    }
  }

  test("A1 判据是纯函数：同一输入两次求值同结果（无注册表读取、无时序依赖）") {
    table.foreach { case (label, def_, depth, parent, sid, node, temp, ask, _) =>
      val first = FinishPolicy.isExecutorSession(def_, depth, parent, sid, node, tempSession = temp, askSession = ask)
      val second = FinishPolicy.isExecutorSession(def_, depth, parent, sid, node, tempSession = temp, askSession = ask)
      assertEquals(first, second, label)
    }
  }

  test("A1 提醒上限常量：在飞提醒 3 次、收口提醒 1 次（design §4 分层兜底）") {
    assertEquals(FinishPolicy.MaxInFlightReminders, 3)
    assertEquals(FinishPolicy.MaxFinishReminders, 1)
  }

  test("#5138 身份面兜底：temp / ask 不带调用方布尔标志时也绝不判为执行面（Mail 冷激活深度>0）") {
    val tempDef = AgentDef(name = BotIdentityResolver.TempSessionAgentName, description = "temp", tools = Nil)
    // Temp revived as the root def at depth=1 with a parentRef: the store-resolved
    // temp flag (passed by AgentFinishTurn) still excludes it from the executor face.
    assert(
      !FinishPolicy.isExecutorSession(
        Some(rootDef),
        depth = 1,
        parentRef = Some(parentRef),
        sessionId = Some("0394ddc4-temp"),
        isFlowNode = false,
        tempSession = true
      ),
      "temp session at depth>0 with parentRef must never be an executor"
    )
    // Defense in depth: the temp agent name excludes it even when the session-store flag is omitted.
    assert(
      !FinishPolicy.isExecutorSession(Some(tempDef), 1, Some(parentRef), Some("0394ddc4-temp"), false),
      "temp agent name must never be an executor"
    )
    // Ask sessions are excluded by their id prefix without needing the askSession flag.
    assert(
      !FinishPolicy.isExecutorSession(Some(rootDef), 1, Some(parentRef), Some("ask-1234abcd"), false),
      "ask- session id must never be an executor"
    )
    assert(
      !FinishPolicy.isExecutorSession(Some(rootDef), 1, Some(parentRef), Some("ask-gv-1234abcd"), false),
      "ask-gv- session id must never be an executor"
    )
    // Control: delegate child with the same depth/parentRef shape IS an executor.
    assert(
      FinishPolicy.isExecutorSession(Some(delegateDef), 1, Some(parentRef), Some("delegate-abc"), false),
      "delegate child stays an executor"
    )
  }
end FinishPolicySpec
