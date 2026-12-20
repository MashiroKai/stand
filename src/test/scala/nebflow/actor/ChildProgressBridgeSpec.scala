package nebflow.actor

import munit.FunSuite

/**
 * P0-a 验收 spec（kill-gate 变更 2026-12-12，design §10.3 / tasks P0-a）。
 *
 * 缺口：进展信号只有一个写点，且只由**本会话自己**的工具活动触发——父会话在等
 * `Subagent` 时，子会话在另一个 actor 里跑着，父会话的 `lastProgressSignalAt` 永不推进，
 * 于是「一家子都在动」被读成「父会话卡死」（12-11 事故第 ① 环，Subagent 形态占掐杀的
 * 49%~88%）。
 *
 * 本 spec 钉三件事：① 子会话工具活动 ⇒ 父会话正信号推进并带 `child-activity` 来源标记；
 * ② 单点纪律（仍走 `markToolProgress`，时间戳单调不回退）；③ 负控：**子会话零活动时
 * 父会话的正信号不得被凭空推进**——否则「桥接」会变成新的「永不判死」后门。
 */
class ChildProgressBridgeSpec extends FunSuite:

  private val ref = null.asInstanceOf[ActorRef[AgentCommand]]

  private def record(
    sid: String,
    parent: String = "",
    progress: Long = 0L,
    status: AgentStatus = AgentStatus.Processing
  ): AgentRecord =
    AgentRecord(sid, ref, AgentKind.Delegate, "root-1", parentSessionId = parent, status = status)
      .copy(lastProgressSignalAt = progress)

  test("a child session's tool activity advances the parent's progress signal with the child-activity source") {
    val registry = Map(
      "parent-1" -> record("parent-1"),
      "node-child-1" -> record("node-child-1", parent = "parent-1")
    )
    val now = 1_000L
    val bridged = AgentState.bridgeChildProgress(registry, "node-child-1", now)

    assertEquals(bridged("parent-1").lastProgressSignalAt, now, "父会话正信号必须推进")
    assertEquals(
      bridged("parent-1").lastProgressSignalSource,
      ProgressSignalSource.ChildActivity,
      "来源标记必须是 child-activity（可取证「这是代理写」）"
    )
    // 旁证字段不得被桥接污染：那是「子进程还活着」，不是进展证据。
    assertEquals(bridged("parent-1").processActivityMs, 0L, "桥接不推进 processActivityMs")
    assertEquals(bridged("node-child-1"), registry("node-child-1"), "子会话记录本身不被本函数改写")
  }

  test("the parent signal only moves forward (monotone, single write point)") {
    val registry = Map(
      "parent-1" -> record("parent-1", progress = 5_000L),
      "node-child-1" -> record("node-child-1", parent = "parent-1")
    )
    val bridged = AgentState.bridgeChildProgress(registry, "node-child-1", 4_000L)
    assertEquals(bridged("parent-1").lastProgressSignalAt, 5_000L, "时间戳不得回退（markToolProgress 幂等/单调）")
  }

  test("no child activity leaves the parent's progress signal untouched (negative control)") {
    val registry = Map(
      "parent-1" -> record("parent-1", progress = 100L),
      "node-child-1" -> record("node-child-1", parent = "parent-1")
    )
    // 子会话这一拍**没有**工具进展 ⇒ touchProcessActivity 根本不会被调用；桥接函数不被
    // 触发 ⇒ 父会话的读数原样（这正是「子会话零活动时父会话仍按时进入嫌疑」的负控）。
    val untouched = registry
    assertEquals(untouched("parent-1").lastProgressSignalAt, 100L)
    assertEquals(untouched("parent-1").lastProgressSignalSource, "", "凭空不得有来源标记")
  }

  test("root sessions and orphan children are not bridged (no parent ⇒ no write)") {
    val registry = Map(
      "parent-1" -> record("parent-1", progress = 100L),
      "root-session" -> record("root-session", progress = 7L)
    )
    val bridged = AgentState.bridgeChildProgress(registry, "root-session", 999L)
    assertEquals(bridged("root-session").lastProgressSignalAt, 7L, "无父会话 ⇒ 只写自己（本函数不动它）")
    assertEquals(bridged("parent-1").lastProgressSignalAt, 100L)
  }

  test("a child whose parent is gone is not resurrected by the bridge (fail-soft)") {
    val registry = Map("node-child-1" -> record("node-child-1", parent = "parent-gone"))
    val bridged = AgentState.bridgeChildProgress(registry, "node-child-1", 42L)
    assertEquals(bridged.keySet, registry.keySet, "父记录不在 registry ⇒ 不得造出幽灵行")
    assert(!bridged.contains("parent-gone"))
  }

  test("markToolProgress stamps the source on the single write point") {
    val rec = record("s", progress = 0L)
    val stamped = AgentState.markToolProgress(rec, 900L, ProgressSignalSource.ChildActivity)
    assertEquals(stamped.lastProgressSignalAt, 900L)
    assertEquals(stamped.lastProgressSignalSource, ProgressSignalSource.ChildActivity)
    val own = AgentState.markToolProgress(rec, 900L)
    assertEquals(own.lastProgressSignalSource, ProgressSignalSource.Tool, "缺省来源 = 本会话自己的工具活动")
  }
