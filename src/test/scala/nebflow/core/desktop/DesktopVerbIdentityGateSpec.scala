package nebflow.core.desktop

import munit.FunSuite
import nebflow.actor.AgentDef
import nebflow.core.tools.*

/**
 * computer-use 十三动词（观测六 / 写类五 / 录制二）的会话层面身份闸（作者 2026-12-15 18:39 令）：
 * 只放行 temp 会话身份（depth 0，身份名与会话 def 名均为 temp），与浏览器九动词的做法一致
 * （`requiresTrustedExecutionIdentity = true` + `allowsTempSessionIdentity = true`）。
 *
 * 判据面 = `Tool.admitsExecutionIdentity`（引擎执行门与单测共用的唯一实现）+
 * `DesktopPolicy.callerAllowed`（桌面动词内侧的身份基本校验，只拒绝无会话身份的直调）。
 */
class DesktopVerbIdentityGateSpec extends FunSuite:

  private val TempName = nebflow.agent.BotIdentityResolver.TempSessionAgentName

  private val AllVerbs: List[String] =
    DesktopVerbNames.All ++ DesktopWriteVerbNames.All ++ DesktopRecordVerbNames.All

  private def defn(name: String): AgentDef = AgentDef(name = name, description = "", tools = Nil)

  private def ctx(
    agentName: String,
    sessionId: Option[String],
    depth: Int,
    identity: Option[ToolExecutionIdentity]
  ): ToolContext =
    ToolContext(
      projectRoot = "/tmp",
      sessionId = sessionId,
      depth = depth,
      agentDef = Some(defn(agentName)),
      executionIdentity = identity
    )

  private def layer(agentName: String, sessionId: String, role: String): ToolContext =
    ctx(agentName, Some(sessionId), depth = 0, Some(ToolExecutionIdentity.issue(agentName, role)))

  private def subagent(agentName: String, sessionId: String, depth: Int): ToolContext =
    ctx(agentName, Some(sessionId), depth = depth, Some(ToolExecutionIdentity.issue(agentName, "subagent")))

  private def verb(name: String): Tool =
    ToolRegistry.TOOL_MAP.getOrElse(name, fail(s"desktop verb $name is not registered"))

  test("三组共 13 个动词：全部登记并声明 trusted-identity + temp 放行") {
    assertEquals(AllVerbs.size, 13)
    assertEquals((DesktopVerbNames.All ++ DesktopWriteVerbNames.All ++ DesktopRecordVerbNames.All).toSet.size, 13)
    AllVerbs.foreach { n =>
      val tool = verb(n)
      assert(tool.requiresTrustedExecutionIdentity, s"$n keeps the trusted-identity requirement")
      assert(tool.allowsTempSessionIdentity, s"$n must opt into the temp layer")
      assert(!tool.allowsBotSessionIdentity, s"$n must not opt into the bot layer")
      assert(!tool.allowsSubagentIdentity, s"$n must not opt into the subagent layer")
    }
  }

  test("temp 会话（depth 0）：十三动词身份闸全放行，内侧 callerAllowed 亦放行") {
    val temp = layer(TempName, "temp-live-1a2b", "temp")
    assert(temp.isTrustedTempExecution)
    assert(!temp.isTrustedRootExecution)
    AllVerbs.foreach { n =>
      val tool = verb(n)
      assert(tool.admitsExecutionIdentity(temp), s"$n must admit a temp session")
      assert(
        DesktopPolicy.callerAllowed(temp.isNebulaRoot, temp.sessionId),
        s"$n inner guard must admit a temp session"
      )
    }
  }

  test("root 会话：十三动词仍放行") {
    val rootDef = defn(nebflow.actor.RootAgentIdentity.Name)
    val root = ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("root-session-1"),
      agentDef = Some(rootDef),
      executionIdentity = Some(ToolExecutionIdentity.issue(rootDef.name, "root"))
    )
    AllVerbs.foreach { n =>
      assert(verb(n).admitsExecutionIdentity(root), s"$n must still admit the root session")
    }
  }

  test("原有限制的身份仍然拒绝：bot / depth-0 delegate / subagent / 匿名 / 名字或 depth 不匹配") {
    val rootDef = defn(nebflow.actor.RootAgentIdentity.Name)
    val closed = List(
      layer("custom-bot", "bot-session-1", "bot"),
      layer("delegate-agent", "delegate-abc12345", "bot"),
      layer("Executor", "ask-1a2b3c4d", "bot"),
      subagent("subagent-worker", "delegate-abc12345", depth = 1),
      subagent("subagent-worker", "subagent-9f2", depth = 3),
      ctx("custom-bot", None, depth = 0, None), // REST 直调形态：无执行身份
      ctx(TempName, Some("temp-live-1a2b"), depth = 1, Some(ToolExecutionIdentity.issue(TempName, "temp"))),
      ctx("custom-bot", Some("temp-1a2b"), depth = 0, Some(ToolExecutionIdentity.issue(TempName, "temp")))
    )
    AllVerbs.foreach { n =>
      closed.foreach { c =>
        assert(
          !verb(n).admitsExecutionIdentity(c),
          s"$n must keep refusing ${c.agentDef.map(_.name).getOrElse("?")} (depth=${c.depth})"
        )
      }
      assert(
        !DesktopPolicy.callerAllowed(false, None),
        s"$n inner guard must fail closed without a session id"
      )
      // root identity 名字但 depth != 0 也不认。
      val rootAtDepth = ToolContext(
        projectRoot = "/tmp",
        sessionId = Some("root-session-1"),
        depth = 1,
        agentDef = Some(rootDef),
        executionIdentity = Some(ToolExecutionIdentity.issue(rootDef.name, "root"))
      )
      assert(!verb(n).admitsExecutionIdentity(rootAtDepth), s"$n must refuse a root identity at depth 1")
    }
  }
end DesktopVerbIdentityGateSpec
