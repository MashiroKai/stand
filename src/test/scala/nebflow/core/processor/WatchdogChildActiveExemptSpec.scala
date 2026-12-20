package nebflow.core.processor

import munit.FunSuite
import nebflow.actor.{AgentCommand, ActorRef, AgentKind, AgentRecord, AgentStatus}

/**
 * P0-e 验收 spec（kill-gate 变更 2026-12-12，design §11.1 / tasks P0-e）。
 *
 * 「有活跃子会话的父会话单拍豁免」是与 P0-a 互为兜底的双保险：P0-a 覆盖「子会话正在
 * 产出工具活动」的形态，P0-e 覆盖「子会话在跑但本拍还没采到活动」（活动桥采样窗之间的
 * 空档、子会话在 LLM 流里等 provider、子会话在等人答问题）的形态。
 *
 * **AVOID 双保险测试**（任务书原话）在本 spec 末两组：一组证明「有活跃子会话 ⇒ 不判死」，
 * 另一组证明「子会话已 Idle / 已收殓 ⇒ 照常判死」——两组合起来才叫双保险：只顾着豁免
 * 会把真卡死也豁免掉。
 */
class WatchdogChildActiveExemptSpec extends FunSuite:

  private val ref = null.asInstanceOf[ActorRef[AgentCommand]]

  private def record(
    sid: String,
    parent: String = "",
    status: AgentStatus = AgentStatus.Processing
  ): AgentRecord =
    AgentRecord(sid, ref, AgentKind.Delegate, "root-1", parentSessionId = parent, status = status)

  test("a Processing child makes its parent exempt this tick") {
    val registry = Map(
      "parent-1" -> record("parent-1"),
      "node-child-1" -> record("node-child-1", parent = "parent-1", status = AgentStatus.Processing)
    )
    assert(TaskStuckWatcher.hasActiveChild(registry, registry("parent-1")), "子在 Processing ⇒ 父豁免")
  }

  test("a child waiting on a human still counts as active") {
    val registry = Map(
      "parent-1" -> record("parent-1"),
      "node-child-1" -> record("node-child-1", parent = "parent-1", status = AgentStatus.WaitingForUser)
    )
    assert(
      TaskStuckWatcher.hasActiveChild(registry, registry("parent-1")),
      "子在等人工（合法零事件态）⇒ 父仍然豁免"
    )
  }

  test("AVOID double insurance: an idle child does NOT exempt its parent") {
    val registry = Map(
      "parent-1" -> record("parent-1"),
      "node-child-1" -> record("node-child-1", parent = "parent-1", status = AgentStatus.Idle)
    )
    assert(
      !TaskStuckWatcher.hasActiveChild(registry, registry("parent-1")),
      "子已停手（Idle）⇒ 父若仍无进展就是真该判，豁免必须让位"
    )
  }

  test("AVOID double insurance: a reaped child (gone from the registry) does NOT exempt its parent") {
    val registry = Map("parent-1" -> record("parent-1"))
    assert(!TaskStuckWatcher.hasActiveChild(registry, registry("parent-1")), "子记录已收殓 ⇒ 不豁免")
  }

  test("a session with no children is never exempt") {
    val registry = Map("solo-1" -> record("solo-1"))
    assert(!TaskStuckWatcher.hasActiveChild(registry, registry("solo-1")), "无子会话 ⇒ 照常进嫌疑")
  }

  test("a grandchild does not exempt the grandparent (only direct children count)") {
    // 中间那一层已经是 Idle（它自己没在干活）⇒ 祖父没有任何**直接**活跃子会话；
    // 孙子在 Processing 只让**父**活跃，不越两级。
    val registry = Map(
      "grand-1" -> record("grand-1"),
      "parent-1" -> record("parent-1", parent = "grand-1", status = AgentStatus.Idle),
      "node-child-1" -> record("node-child-1", parent = "parent-1")
    )
    assert(
      !TaskStuckWatcher.hasActiveChild(registry, registry("grand-1")),
      "只有直接子会话算活跃事实（祖父的推进由父自己负责）"
    )
    assert(TaskStuckWatcher.hasActiveChild(registry, registry("parent-1")))
  }
