package nebflow.core.browser

import nebflow.core.ModelRoles

/**
 * **小 LLM 角色门**（作者 2026-12-11 裁定 ④ 设立；作者 2026-12-16 改判：
 * 「应该按角色 而不是按模型，小 llm 也可能是聪明的模型」——按模型名与
 * `small-llm` 槽首选比对的方案 A 退役，改为按**驱动身份**判）。
 *
 * 口径：
 *   - 拒绝当且仅当本会话的**驱动身份名**（`executionIdentity.agentName`；身份缺席
 *     或与定义名不一致时仍 fallback 到 `agentDef.name`，任一命中即拒）== `small-llm`
 *     槽名——即该会话由 small-llm 角色驱动；
 *   - 正式角色会话（root / temp / bot / subagent）**不因模型名被拒**——作者给正式
 *     会话切 flash 模型是作者的显式路由，责任在人不在名（2026-12-16 误伤案例：
 *     temp 会话生效模型与 small-llm 槽首选同名被旧判据拦下）；
 *   - 模型能力档位的判断退出本门：模型可强可弱，与「谁在驱动会话」正交。
 *
 * 现实命中面：`ToolExecutionIdentity.issue` 只铸 root / temp / bot / subagent 四种
 * 角色，auxiliary 的 small-llm 调用点（记忆抽取 / 规则裁决）没有浏览器工具面、到不了
 * 九动词——本门当前是**结构性零命中的防御闸**，为「未来 small-llm 定义驱动带工具
 * 会话」预留同一判据，不再拦截任何正式角色会话。
 *
 * 判据域：只有 [[nebflow.core.tools.BrowserVerbTool]] 消费本门——computer-use 动词与
 * 其它工具零改动。判据为纯函数（无盘上读取），便于穷举单测。
 */
object BrowserSmallLlmGate:

  /** 拒绝码（工具回执里唯一可判据的串）。 */
  val Code: String = "BROWSER_SMALL_LLM"

  /** 纯判据：驱动身份名 == small-llm 槽名 ⇒ Some(命中名)；否则 None。 */
  def refusal(driverName: Option[String]): Option[String] =
    driverName.map(_.trim).filter(_.nonEmpty).filter(_ == ModelRoles.SmallLlmWire)

  /**
   * 生产口径单点：执行身份名（引擎铸发、模型参数不可伪造）或 agentDef 名任一命中
   * `small-llm` 即拒。纯函数，无盘上读取。
   */
  def refusalForSession(execAgentName: Option[String], agentDefName: Option[String]): Option[String] =
    refusal(execAgentName).orElse(refusal(agentDefName))

  /** 工具回执文案：只说明角色不开放与命中身份，不涉及页面内容。 */
  def refusalMessage(toolName: String, driver: String): String =
    s"$toolName: 浏览器九动词不对 small-llm 角色会话开放（$Code）——本会话驱动身份 `$driver` 即 small-llm 角色；请由正式角色（root / temp / bot / subagent）会话使用。"

end BrowserSmallLlmGate
