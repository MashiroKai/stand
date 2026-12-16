package nebflow.core.browser

import io.circe.JsonObject
import munit.CatsEffectSuite
import nebflow.actor.AgentDef
import nebflow.core.tools.*

/**
 * 小 LLM 角色门（作者 2026-12-11 裁定 ④ 方案 A 设立；2026-12-16 作者改判
 * 「应该按角色 而不是按模型，小 llm 也可能是聪明的模型」）契约。
 *
 * 钉死：
 *  1. 驱动身份名（`executionIdentity.agentName`）/ `agentDef.name` 任一
 *     == `small-llm` 槽名 ⇒ 九动词全拒（调用面左值 + Code + 角色文案）；
 *  2. 正式角色会话（root / temp / bot / subagent）**不因模型名命中本门**——
 *     今日误伤回归：temp 会话生效模型与 small-llm 槽首选同名，必须放行；
 *  3. 执行身份名与 agentDef 名任一命中即拒（身份缺席时回落定义名）；
 *  4. 纯判据矩阵：空 / 空白 / 非 small-llm 名 ⇒ 放行；trim 后精确相等、大小写敏感；
 *  5. 判据域只覆盖九动词——computer-use 动词与其它工具零改动。
 */
class BrowserSmallLlmGateSpec extends CatsEffectSuite:

  private val previousRoot = nebflow.shared.PathUtil.dataRoot
  private var root: os.Path = previousRoot

  override def beforeEach(context: BeforeEach): Unit =
    root = os.temp.dir(prefix = "bv-small-llm-")
    nebflow.shared.PathUtil.setDataRoot(root)

  override def afterEach(context: AfterEach): Unit =
    nebflow.shared.PathUtil.setDataRoot(previousRoot)

  private def ctxFor(
    agentName: String,
    sessionId: String,
    role: String,
    depth: Int = 0
  ): ToolContext =
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some(sessionId),
      depth = depth,
      agentDef = Some(AgentDef(name = agentName, description = "", tools = Nil)),
      executionIdentity = Some(ToolExecutionIdentity.issue(agentName, role))
    )

  private def refusalOf(ctx: ToolContext): Option[String] =
    BrowserSmallLlmGate.refusalForSession(
      ctx.executionIdentity.map(_.agentName),
      ctx.agentDef.map(_.name)
    )

  test("small-llm 角色驱动 ⇒ 九动词全拒（身份门仍开、角色门拒——两轴正交）") {
    // small-llm 定义经 subagent 通道进会话层（非正式定义进会话层的唯一通道）
    val small = ctxFor("small-llm", "delegate-x", "subagent", depth = 1)

    BrowserVerbNames.All.foreach { n =>
      assert(
        ToolRegistry.TOOL_MAP(n).admitsExecutionIdentity(small),
        s"$n identity gate must stay open (role gate is orthogonal)"
      )
    }
    assertEquals(refusalOf(small), Some("small-llm"))

    BrowserStateTool.call(JsonObject.empty, small).map { res =>
      assert(res.isLeft)
      val msg = res.left.toOption.get.message
      assert(msg.contains(BrowserSmallLlmGate.Code), msg)
      assert(msg.contains("small-llm 角色"), msg)
    }
  }

  test("正式角色会话不因模型名命中本门：root / temp / bot / subagent 一律放行（今日误伤回归）") {
    val formal = List(
      ctxFor(nebflow.actor.RootAgentIdentity.Name, "nebula-1", "root"),
      ctxFor("temp", "temp-abc", "temp"),
      ctxFor("custom-bot", "bot-1", "bot"),
      ctxFor("worker", "delegate-y", "subagent", depth = 1)
    )
    formal.foreach { ctx =>
      assertEquals(refusalOf(ctx), None, s"${ctx.agentDef.map(_.name)} must not hit the role gate")
      BrowserVerbNames.All.foreach { n =>
        assert(
          ToolRegistry.TOOL_MAP(n).admitsExecutionIdentity(ctx),
          s"$n identity gate must stay open for ${ctx.agentDef.map(_.name)}"
        )
      }
    }

    // 调用面：temp 跑 flash（≡ small-llm 槽首选同名）照常走到离线态
    val temp = formal(1)
    BrowserStateTool.call(JsonObject.empty, temp).map { res =>
      assert(res.isRight, s"expected the verb to run (offline state), got $res")
    }
  }

  test("执行身份名与 agentDef 名任一命中即拒：身份缺席时回落定义名") {
    val byIdentity = ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("delegate-x"),
      depth = 1,
      agentDef = Some(AgentDef(name = "worker", description = "", tools = Nil)),
      executionIdentity = Some(ToolExecutionIdentity.issue("small-llm", "subagent"))
    )
    assertEquals(refusalOf(byIdentity), Some("small-llm"))

    // 身份缺席 ⇒ 回落 agentDef.name
    val byDef = ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("delegate-z"),
      depth = 1,
      agentDef = Some(AgentDef(name = "small-llm", description = "", tools = Nil))
    )
    assertEquals(refusalOf(byDef), Some("small-llm"))

    // 身份在但定义为 small-llm ⇒ 仍 fail-closed 拒
    val mismatch = ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("delegate-w"),
      depth = 1,
      agentDef = Some(AgentDef(name = "small-llm", description = "", tools = Nil)),
      executionIdentity = Some(ToolExecutionIdentity.issue("worker", "subagent"))
    )
    assertEquals(refusalOf(mismatch), Some("small-llm"))

    // bot 身份名恰为 small-llm ⇒ 同样按身份名拒
    assertEquals(refusalOf(ctxFor("small-llm", "bot-2", "bot")), Some("small-llm"))
  }

  test("纯判据矩阵：空 / 空白 / 非 small-llm 名 ⇒ 放行；trim 后精确相等、大小写敏感（禁第二份判据）") {
    assertEquals(BrowserSmallLlmGate.refusal(None), None)
    assertEquals(BrowserSmallLlmGate.refusal(Some("   ")), None)
    assertEquals(BrowserSmallLlmGate.refusal(Some("prov/small")), None)
    assertEquals(BrowserSmallLlmGate.refusal(Some("temp")), None)
    assertEquals(BrowserSmallLlmGate.refusal(Some(" small-llm ")), Some("small-llm"))
    assertEquals(BrowserSmallLlmGate.refusal(Some("SMALL-LLM")), None)
  }

  test("判据域只覆盖九动词：computer-use 动词与其它工具不经过本门") {
    assert(BrowserPluginTools.All.values.forall(_.isInstanceOf[BrowserVerbTool]))
    (DesktopVerbNames.All ++ DesktopRecordVerbNames.All ++ DesktopWriteVerbNames.All).foreach { n =>
      val tool = ToolRegistry.TOOL_MAP(n)
      assert(!tool.isInstanceOf[BrowserVerbTool], s"$n must not be routed through the browser role gate")
    }
    assert(!ToolRegistry.TOOL_MAP(AskUserQuestionTool.Name).isInstanceOf[BrowserVerbTool])
  }
end BrowserSmallLlmGateSpec
