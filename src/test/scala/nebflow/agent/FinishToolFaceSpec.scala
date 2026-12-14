package nebflow.agent

import munit.FunSuite
import nebflow.actor.{AgentCommand, AgentDef, ActorRef}
import nebflow.core.tools.{FinishTool, ToolRegistry}

/**
 * A3 spec：`Finish` 的工具面闸（tools.md A3 / design §2「root / bot / temp / ask
 * never see it」）。
 *
 * 授权单点 = `AgentCore.buildAllowedToolSet` 的执行身份尾段（
 * [[FinishPolicy.isExecutorSession]] 为真才追加名字），并且名字**不能**从声明面
 * 进来：`tools: ["*"]` 的展开、agent.json 显式声明都在尾段之前被剥掉（与
 * `SendMessage` 同款「名字本身就是权限边界」机制）。
 *
 * 探针 = `CoreProbe extends AgentCore`（forked 测试进程里 buildAllowedToolSet 以
 * protected 暴露；同 `AllowedToolSetSpec` 先例）。
 */
class FinishToolFaceSpec extends FunSuite:

  private object CoreProbe extends AgentCore:

    def allowed(
      defn: AgentDef,
      depth: Int = 0,
      isFlowNode: Boolean = false,
      flowNodeSession: Boolean = false,
      delegateSession: Boolean = false,
      askSession: Boolean = false,
      tempSession: Boolean = false,
      sessionId: Option[String] = None
    ): Set[String] =
      buildAllowedToolSet(
        defn,
        depth,
        isFlowNode = isFlowNode,
        flowNodeSession = flowNodeSession,
        delegateSession = delegateSession,
        askSession = askSession,
        tempSession = tempSession,
        sessionId = sessionId
      )
  end CoreProbe

  private val parentRef = null.asInstanceOf[ActorRef[AgentCommand]]

  private def defn(name: String, tools: List[String] = Nil): AgentDef =
    AgentDef(name = name, description = "probe", tools = tools, systemPrompt = "")

  // ── 注册面 ────────────────────────────────────────────────────────────

  test("A3 Finish 已注册进工具注册表（否则名字进得了 allowedSet 却换不出 schema）") {
    assert(ToolRegistry.ALL_TOOLS.exists(_.name == FinishTool.name), "Finish must be a registered tool")
    assertEquals(ToolRegistry.ALL_TOOLS.count(_.name == FinishTool.name), 1, "registered exactly once")
  }

  test("A3 声明面授不了 Finish：tools = [\"*\"] 的 depth-0 会话（bot 面）拿不到名字") {
    val bot = defn("standalone-bot", List("*"))
    val set = CoreProbe.allowed(bot)
    assert(!set.contains(FinishTool.name), "the star expansion must not grant Finish to a bot face")
    assert(set.contains("Bash"), "star still expands to the ordinary tool set")
  }

  test("A3 根面（Nebula）没有 Finish：root 结束回合等唤醒，不靠结构化收口") {
    val root = defn(nebflow.actor.RootAgentIdentity.Name, List("*"))
    assert(!CoreProbe.allowed(root).contains(FinishTool.name), "the root face never sees Finish")
  }

  test("A3 temp 会话即便 depth 与声明都宽松也没有 Finish；ask 会话同理") {
    val bot = defn("standalone-bot", List("*"))
    assert(!CoreProbe.allowed(bot, tempSession = true).contains(FinishTool.name), "temp face excluded")
    assert(!CoreProbe.allowed(bot, askSession = true).contains(FinishTool.name), "ask face excluded")
  }

  test("A3 显式声明 Finish 也授不了（名字不是权限边界）") {
    val sneaky = defn("standalone-bot", List(FinishTool.name, "Read"))
    val set = CoreProbe.allowed(sneaky)
    assert(!set.contains(FinishTool.name), "declaration alone grants nothing")
    assert(set.contains("Read"), "other declarations still work")
  }

  // ── 执行面 ────────────────────────────────────────────────────────────

  test("A3 delegate 会话（sessionId 前缀）拿到 Finish；depth > 0 的子会话同样拿到") {
    val delegate = defn("stand", List("Read"))
    assert(
      CoreProbe.allowed(delegate, delegateSession = true, sessionId = Some("delegate-abc")).contains(FinishTool.name),
      "delegate session must see Finish"
    )
    assert(
      CoreProbe
        .allowed(delegate, delegateSession = true, sessionId = Some("delegate-abc"), depth = 1)
        .contains(FinishTool.name),
      "supervised child keeps it"
    )
    assert(
      CoreProbe.allowed(delegate, depth = 2, sessionId = Some("sid-plain")).contains(FinishTool.name),
      "depth > 0 alone is enough (no parentRef on the tool face)"
    )
  }

  test("A3 flow node 会话拿到 Finish（isFlowNode / flowNodeSession 两处形参都覆盖）") {
    val node = defn("standalone-agent", List("Read"))
    assert(CoreProbe.allowed(node, isFlowNode = true).contains(FinishTool.name), "isFlowNode leg")
    assert(!CoreProbe.allowed(node).contains(FinishTool.name), "control: an ordinary depth-0 agent does not")
  }

  test("A3 Finish 追加在 parentAllowedTools 收窄**之后**：收窄掉的能力不会因为收口通道被塞回来") {
    val narrowed = defn("stand", List("Read", "Bash")).copy(parentAllowedTools = Some(List("Read").toSet))
    val set = CoreProbe.allowed(narrowed, delegateSession = true, sessionId = Some("delegate-narrow"))
    assert(!set.contains("Bash"), s"parent narrowing still wins: $set")
    assert(set.contains("Read"), "granted tool survives")
    assert(set.contains(FinishTool.name), "the terminal channel rides on top of the narrowed set")
  }

  test("parentRef 扬起执行面判据在工具面不可达（无 parentRef ⇒ 靠 depth / 会话前缀 / 节点标记）") {
    // 工具面只传 parentRef = None；判据仍能覆盖全部受监督子会话形态。
    assertEquals(parentRef, null, "probe documents that the tool face never has a parentRef")
    assert(
      FinishPolicy.isExecutorSession(Some(defn("stand")), 1, None, Some("sid"), false),
      "depth > 0 without parentRef is still an executor"
    )
  }
end FinishToolFaceSpec
