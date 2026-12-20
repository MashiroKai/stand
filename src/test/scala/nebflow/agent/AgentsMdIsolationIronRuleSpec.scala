package nebflow.agent

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.agent.PromptSections.*
import nebflow.shared.MemoryBudget

/**
 * M1b follow-up（作者 2026-12-19 15:13 令，账号同步删密钥事故根因）：
 *   - 仓内 AGENTS.md 的「环境 / 隔离实例约束」节必须携带隔离实例铁律，且全文在
 *     agents_doc 硬顶（4KB / 40 行）内（否则执行器写入会被拒绝）；
 *   - 最小提示词检查：用真实读取入口 `ContextRefresher.resolveAgentsMd` 读盘，
 *     装进最小 PromptContext，渲染出的派发上下文必须原样包含这条约束
 *     （order-895 `# Project Instructions (AGENTS.md)`）。
 */
class AgentsMdIsolationIronRuleSpec extends FunSuite:

  private val repoRoot: os.Path = os.pwd
  private val repoAgentsMd: os.Path = repoRoot / "AGENTS.md"

  private val ironRuleElements = List(
    "隔离实例铁律",
    "起隔离实例只能用全新空白的独立 home",
    "禁止复制生产数据根（或任何真实数据根）的顶层文件",
    "device.json",
    "neblink/",
    "account-cloud-sync.json",
    "auth.json",
    "gateway-sessions.json",
    "secrets/",
    "lt-secrets/",
    "coldstart-secrets",
    "只拷脱敏的业务数据",
    "身份与账号文件一律不拷",
    "隔离实例不登录任何账号，用完即停",
    "违反即事故"
  )

  test("repo AGENTS.md carries the isolation-instance iron rule under the agents_doc hard cap"):
    assert(os.exists(repoAgentsMd), s"repo AGENTS.md missing at $repoAgentsMd")
    val content = os.read(repoAgentsMd)
    assert(
      content.contains("## 环境 / 隔离实例约束"),
      "iron rule must live in the environment / instance constraints section"
    )
    ironRuleElements.foreach(el => assert(content.contains(el), s"AGENTS.md missing iron-rule element: $el"))
    assert(
      !MemoryBudget.agentsDocContentVerdict(content).isInstanceOf[MemoryBudget.Exceeded],
      s"repo AGENTS.md exceeds the agents_doc hard cap: ${MemoryBudget.agentsDocSizeLine(content)}"
    )
    assert(MemoryBudget.utf8Bytes(content) <= MemoryBudget.AgentsDocHardBytes)
    assert(MemoryBudget.agentsDocLineCount(content) <= MemoryBudget.AgentsDocHardLines)

  test("minimal prompt check: the iron rule enters the dispatch prompt context via order-895"):
    val loaded = ContextRefresher.resolveAgentsMd(Some(repoRoot.toString)).unsafeRunSync()
    assert(loaded.isDefined, "ContextRefresher.resolveAgentsMd must load the repo AGENTS.md")
    assert(loaded.exists(_.contains("隔离实例铁律")), "loaded AGENTS.md must carry the iron rule")
    val injected = loaded.map(ContextRefresher.withAgentsMdHygieneNotice)
    val ctx = PromptContext(agentsMd = injected)
    val sec = PromptSections.all.find(_.order == 895)
    assert(sec.isDefined, "order-895 AGENTS.md section missing from PromptSections.all")
    assert(sec.exists(_.shouldInclude(ctx)), "order-895 must include a context that carries AGENTS.md")
    val prompt = PromptSections.buildConditionalBlocks(ctx)
    assert(prompt.contains("# Project Instructions (AGENTS.md)"), "AGENTS.md block missing from the dispatch prompt")
    ironRuleElements.foreach(el => assert(prompt.contains(el), s"dispatch prompt missing iron-rule element: $el"))

end AgentsMdIsolationIronRuleSpec
