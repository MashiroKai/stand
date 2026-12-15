package nebflow.core.desktop

import munit.FunSuite
import nebflow.actor.AgentDef
import nebflow.core.tools.*

/**
 * computer-use 十三动词（观测六 / 写类五 / 录制二）的会话层面身份闸（作者 2026-12-15 令；
 * bot / temp 现场可视批 D1 同批收编 bot 放行）：temp 与 bot 两个层面都放行，与浏览器九动词
 * 的做法一致（`requiresTrustedExecutionIdentity = true` + `allowsTempSessionIdentity` +
 * `allowsBotSessionIdentity`）。
 *
 * `toolExecutionIdentityRole` 判据下 depth 0 的非 root / 非 temp 主会话（bot 账号 / 分发器 /
 * 用户可见 bot / Canvas Ask / GitViz / depth-0 delegate）role 都是 `bot`，所以 bot 层放行面
 * 即该口径（与 BU `BrowserTools` 同一口径）；subagent（depth>0）不放行，匿名 REST 照旧拒绝。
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

  test("三组共 13 个动词：全部登记并声明 trusted-identity + temp / bot 放行") {
    assertEquals(AllVerbs.size, 13)
    assertEquals((DesktopVerbNames.All ++ DesktopWriteVerbNames.All ++ DesktopRecordVerbNames.All).toSet.size, 13)
    AllVerbs.foreach { n =>
      val tool = verb(n)
      assert(tool.requiresTrustedExecutionIdentity, s"$n keeps the trusted-identity requirement")
      assert(tool.allowsTempSessionIdentity, s"$n must opt into the temp layer")
      assert(tool.allowsBotSessionIdentity, s"$n must opt into the bot layer (same scope as BU)")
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

  test("bot 层会话（depth 0，role=bot：bot 账号 / delegate / ask 等）：十三动词身份闸全放行") {
    val bots = List(
      layer("custom-bot", "bot-session-1", "bot"),
      layer("delegate-agent", "delegate-abc12345", "bot"),
      layer("Executor", "ask-1a2b3c4d", "bot")
    )
    bots.foreach { b =>
      assert(b.isTrustedBotExecution, s"${b.agentDef.map(_.name).getOrElse("?")} must be a trusted bot layer")
      assert(!b.isTrustedRootExecution)
      assert(!b.isTrustedTempExecution)
      AllVerbs.foreach { n =>
        val tool = verb(n)
        assert(tool.admitsExecutionIdentity(b), s"$n must admit bot-layer session")
        assert(
          DesktopPolicy.callerAllowed(b.isNebulaRoot, b.sessionId),
          s"$n inner guard must admit a bot-layer session"
        )
      }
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

  test("原有限制的身份仍然拒绝：subagent / 匿名 / 名字或 depth 不匹配") {
    val rootDef = defn(nebflow.actor.RootAgentIdentity.Name)
    val closed = List(
      subagent("subagent-worker", "delegate-abc12345", depth = 1),
      subagent("subagent-worker", "subagent-9f2", depth = 3),
      ctx("custom-bot", None, depth = 0, None), // REST 直调形态：无执行身份
      ctx(TempName, Some("temp-live-1a2b"), depth = 1, Some(ToolExecutionIdentity.issue(TempName, "temp"))),
      ctx("custom-bot", Some("temp-1a2b"), depth = 0, Some(ToolExecutionIdentity.issue(TempName, "temp"))),
      // role=bot 但 depth>0 不算 bot 层（isTrustedBotExecution 的 depth 轴 fail-closed）。
      ctx(
        "custom-bot",
        Some("bot-session-1"),
        depth = 1,
        Some(ToolExecutionIdentity.issue("custom-bot", "bot"))
      )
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
