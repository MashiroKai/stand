package nebflow.core.processor

import nebflow.shared.{ContentBlock, Defaults, Message}

/**
 * **O-14「终止本轮 + 最小损失续跑」的规划面**（作者原话：「从上次正常运行的节点，重新发一次工具结果
 * 来触发LLM」）。
 *
 * 判官 `act(terminateTurn)`（或人点「终止本轮」）之后，唯一可接受的续跑形态是**从最后一个正常完成
 * 点**接着走——把那次已完成工具调用的 `tool_result` 重新发一遍作为触发，而不是从任务开头重来
 * （重来 = 整段白干，且会重复已完成的工作）。
 *
 * 本对象只做**纯规划**（无 IO、无状态）：
 *  - 扫会话历史，找最后一条「有对应 `tool_result` 的 `tool_use`」= 上一个正常完成点；
 *  - 产出 [[Plan]]（工具调用 id/名字/结果 + 逐字含「已完成的不重做」的续跑提示语）；
 *  - 找不到 ⇒ `None`（**负控口径：无已完成调用 ⇒ 出卡不续跑**，绝不重造成本）；
 *  - 末尾悬空的 `tool_use`（有调用没结果）**不算**完成点，自动回退到前一个完成的调用。
 *
 * 次数上限与退避复用既有 Delegate 复活口径（[[Defaults.DelegateRevivalMaxPerTask]] /
 * `DelegateFreezeAutoResumeBackoffMs`），不新增 prop。
 */
object MinimalLossResume:

  /** 上一个正常完成点 + 给模型的续跑触发语。 */
  final case class Plan(
    toolCallId: String,
    toolName: String,
    toolResult: String,
    prompt: String
  )

  /** 续跑提示语（逐字含「已完成的不重做」；作者口径）。 */
  def promptFor(toolName: String, toolCallId: String, toolResult: String): String =
    s"""从上次正常完成点继续（$toolName · $toolCallId）。
       |**已完成的不重做**：上一次工具调用的结果已经在盘上/在历史里，下面重发该结果只为让你接着往下走，
       |不要重复执行它。
       |
       |```tool_result
       |${toolResult.take(4000)}
       |```""".stripMargin

  /** 找出上一个正常完成点；没有 ⇒ `None`（不重造成本）。 */
  def plan(messages: List[Message]): Option[Plan] =
    // 收集所有已完成的工具调用：tool_use id → (name, result)，按出现顺序。
    val completed = scala.collection.mutable.LinkedHashMap.empty[String, (String, String)]
    val seen = scala.collection.mutable.LinkedHashMap.empty[String, String] // id -> name
    messages.foreach { m =>
      m.content match
        case Right(blocks) =>
          blocks.foreach {
            case ContentBlock.ToolUse(id, name, _, _) => seen.put(id, name)
            case ContentBlock.ToolResult(toolUseId, content, _) =>
              seen.get(toolUseId).foreach(name => completed.put(toolUseId, (name, content)))
            case _ => ()
          }
        case Left(_) => ()
    }
    // 最后一条**有结果**的调用就是「上一个正常完成点」；末尾悬空调用天然被排除。
    completed.toList.lastOption.map { case (id, (name, result)) =>
      Plan(id, name, result, promptFor(name, id, result))
    }

  /** 复活次数是否已用尽（复用 Delegate 复活上限，不新增 prop）。 */
  def exhausted(attempts: Int): Boolean = attempts >= Defaults.DelegateRevivalMaxPerTask

  /** 供事件/日志面使用的单行描述。 */
  def describe(p: Plan): String =
    s"minimal-loss-resume from tool_call=${p.toolCallId} (${p.toolName}) result_chars=${p.toolResult.length}"
