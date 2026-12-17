package nebflow.actor

/**
 * 主 Bot 身份名的全仓单点（去 root 化批，2026-12-17）：
 * 主会话 = Bot（原 root/Nebula 面）；存储身份键 `[[Name]]` 恒为 `"Nebula"`（存量数据 /
 * 迁移 / `agents/Nebula/agent.json` 的键，不得改值），本对象只承载概念命名与判据。
 */
object MainBotIdentity:
  val Name: String = "Nebula"

  /**
   * 主 Bot 会话身份判据 —— **全仓唯一单点实现**（工具面按角色分化批 B1/B2）：
   *
   * {{{
   *   name == "Nebula" && depth == 0
   * }}}
   *
   * 两个分量各自的必要性：
   *  - `name == "Nebula"`：身份按名判（`AgentLibrary` 以名为唯一键），排除
   *    standalone 非 Nebula 的 WS 主会话 / team Manager / flow 入口等 depth=0 的
   *    其余会话；
   *  - `depth == 0`：排除 `NodeDef.agent="Nebula"` 的**节点**会话（depth=1）——
   *    成员资格面按**名**判（`fixedToolsFor` / `exclusiveToolsFor`）⇒ 该形态照样
   *    持有 `AskUserQuestion`，只按名判会把它误放行到主 bot 变体（规格 §3.1 末）。
   *
   * **消费点，一处实现**：
   *  ① 定义期 schema 分组（[[buildToolList]]，第一性机制）；
   *  ② 运行期求值面（`ToolContext.isMainBot`）。
   * ⇒ **禁第二份同表达式**（含在 buildToolList 内联手写一份）；spec
   * `AskUserDualModeSchemaSpec` 有 grep 级静态断言。
   *
   * `agentDef = None`（REST 直调 / spec harness / 非 agent 上下文）⇒ **fail-closed**：
   * 非主 Bot 身份一律 false。形参取 `Option` 是为了让两个求值面（定义期有 `AgentDef`、
   * 运行期有 `Option[AgentDef]`）用**同一个**函数，而不是各写一份 `exists` 包装。
   *
   * **不采用**的同类判据（逐个理由见规格书 §3.1）：`SandboxPolicy.isNebulaRootSession`
   * （含 `sandboxEnabled` feature flag 分量，非身份分量）、`AgentRecord.kind ==
   * AgentKind.Root` 与 `rootSessionId == sessionId`（需 registry 查询 = IO + 依赖注册
   * 时序，且 kind 口径更宽：standalone 根会话也置 kind=Root）。
   */
  def isMainBot(agentDef: Option[AgentDef], depth: Int): Boolean =
    agentDef.exists(_.name == MainBotIdentity.Name) && depth == 0
end MainBotIdentity
