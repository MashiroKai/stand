package nebflow.shared

import munit.FunSuite
import nebflow.core.processor.ToolStuckJudgment
import nebflow.core.tools.{SubagentPrimitives, SubagentTool}

/**
 * P0-b 验收 spec（kill-gate 变更 2026-12-12，design §10.3 / tasks P0-b）。
 *
 * 缺口：`Subagent` 工具在飞时，看门狗只看得到「调用方声明的 `timeout`」——`Subagent`
 * 通常不声明（它有自己的 15min 内部兜底），于是有效相位阈值仍是 600s，看门狗**抢在工具
 * 自身授权之前**开火（12-11/12-12 两段事故里 71/80 次 `level=stop` 全是这个形态）。
 *
 * 本 spec 钉四件事：① 上报口径（`Subagent` 无显式 timeout ⇒ 工具自身授权 900s）；
 * ② 阈值推导（有效阈值 = max(600s, 900s+60s) = 960s）；③ 负控（别的工具不因此变成
 * 「已声明」；开关关 ⇒ 回到只读声明值）；④ 镜像常量与工具侧真值相等（禁第二份漂移源）。
 */
class SubagentAuthorizationReportSpec extends FunSuite:

  private val empty = io.circe.JsonObject.empty
  private val declared900s = io.circe.JsonObject("timeout" -> io.circe.Json.fromLong(900_000L))

  test("toolAuthorizationMs reports the Subagent tool's own 15-minute authorisation when no timeout is declared") {
    val reported = Defaults.toolAuthorizationMs(Defaults.SubagentToolName, empty)
    assertEquals(reported, 900_000L, "Subagent 未声明 timeout ⇒ 上报工具自身授权（15min）")
  }

  test("an explicit timeout still wins over the tool's own authorisation") {
    val reported = Defaults.toolAuthorizationMs(Defaults.SubagentToolName, declared900s)
    assertEquals(reported, 900_000L)
    val bigger = io.circe.JsonObject("timeout" -> io.circe.Json.fromLong(1_800_000L))
    assertEquals(Defaults.toolAuthorizationMs(Defaults.SubagentToolName, bigger), 1_800_000L)
  }

  test("the reported Subagent authorisation yields an effective watchdog threshold of 960s, not 600s") {
    val auth = Defaults.toolAuthorizationMs(Defaults.SubagentToolName, empty)
    val effective = ToolStuckJudgment.effectiveToolPhaseMs(
      Defaults.ToolPhaseStuckMs,
      auth,
      Defaults.ToolDeadlineSlackMs
    )
    assertEquals(Defaults.ToolPhaseStuckMs, 600_000L, "默认档逐字不变（负控基线）")
    assertEquals(Defaults.ToolDeadlineSlackMs, 60_000L, "宽限逐字不变")
    assertEquals(effective, 960_000L, "有效阈值 = max(600s, 900s + 60s) = 960s")
    // 具体的「抢跑」形态：Subagent 在飞 700s —— 旧口径判死，新口径在授权窗内。
    assert(700_000L > 600_000L, "旧口径：700s 已超 600s 默认档")
    assert(700_000L <= effective, "新口径：700s 仍在 960s 有效阈值内 ⇒ 不判死")
  }

  test("a tool without a declared timeout keeps the 600s default (negative control)") {
    val auth = Defaults.toolAuthorizationMs("Bash", empty)
    assertEquals(auth, 0L, "非 Subagent 且未声明 timeout ⇒ 授权 0（不得把默认值当声明）")
    assertEquals(
      ToolStuckJudgment.effectiveToolPhaseMs(Defaults.ToolPhaseStuckMs, auth, Defaults.ToolDeadlineSlackMs),
      600_000L,
      "有效阈值仍是默认档（负控：本批没有把所有工具变成已声明）"
    )
  }

  test("switching the report off restores the declared-only source (negative control)") {
    val key = "nebflow.stuck.subagentDeadlineReport"
    val previous = sys.props.get(key)
    try
      sys.props(key) = "false"
      assertEquals(Defaults.toolAuthorizationMs(Defaults.SubagentToolName, empty), 0L, "关 ⇒ 回到只读声明值")
      assertEquals(
        ToolStuckJudgment.effectiveToolPhaseMs(Defaults.ToolPhaseStuckMs, 0L, Defaults.ToolDeadlineSlackMs),
        600_000L,
        "关 ⇒ 600s 旧口径回归"
      )
    finally previous.fold(sys.props.remove(key))(v => sys.props(key) = v)
  }

  test("the mirrored constant and tool name equal the tool-side single source (drift pin)") {
    assertEquals(
      Defaults.SubagentToolAuthorizationMs,
      SubagentPrimitives.Timeout.toMillis,
      "shared 层镜像必须等于 SubagentPrimitives.Timeout（shared 不能反向 import core，故用本断言封口）"
    )
    assertEquals(Defaults.SubagentToolName, SubagentTool.name, "工具名同样必须是镜像而非第二份拼写")
  }
