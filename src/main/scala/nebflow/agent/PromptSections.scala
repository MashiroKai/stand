package nebflow.agent

import io.circe.{Json, parser}
import nebflow.actor.*
import nebflow.neblink.core.*
import nebflow.prompts.PromptCatalog
import nebflow.shared.PathUtil

/**
 * Conditional system prompt sections.
 *
 * Each section is a self-describing block that knows its own inclusion condition
 * and sort order. All conditional content in the system prompt — tool guides,
 * feature-flag instructions, environment info, device/session/language blocks —
 * lives here as a registered section. The caller builds a [[PromptContext]] from
 * runtime state, then calls [[buildConditionalBlocks]] to get the concatenated
 * text. Adding a new section is purely additive: drop it into `all` with an
 * `order` value and a `condition` — no changes to `buildSystemPrompt` needed.
 *
 * == Adding a new conditional section ==
 *
 * 1. If the condition depends on a new field, add it to [[PromptContext]]
 * 2. Add the section to [[PromptSections.all]] with an appropriate order value
 * 3. That's it — `buildSystemPrompt` picks it up automatically
 *
 * == Order ranges ==
 *
 *   100-199  — fixed foundational sections (env info)
 *   350      — 文档溯源规范（唯一权威面，always）
 *   370      — 根代理路由纪律（Nebula 根会话 only，条件 isMainBot）
 *   376      — SendMessage/Pop 边界（同时持有 SendMessage + Pop 两件工具的会话，
 *              条件 [[sendMessagePopBoundaryAudience]]；同源单点文本 =
 *              [[nebflow.shared.Defaults.SendMessageScopeRule]]）
 *   377      — 密钥教义（所有 agent 会话，always；同源单点文本 =
 *              [[nebflow.shared.Defaults.SecretsRule]]）
 *   378      — 引牌教义（所有 agent 会话，always；同源单点文本 =
 *              [[nebflow.shared.Defaults.MsgQuoteRule]]）
 *   379      — 时间纪律（所有 agent 会话，always；同源单点文本 =
 *              [[nebflow.shared.Defaults.TimeDisciplineRule]]）——**纪律**在 stable，
 *              **锚**（「现在」的值）走真用户轮持久化时钟行，永不进 stable
 *   382      — 展示规范（Bot + Temp 三支；生效集合 = 单一允许清单
 *              [[presentationAudienceKinds]]，delegate/subagent 不注入）
 *   400-499  — tool-dependent sections（阶段 2d §D.2：条件工具指南段已全部
 *              下迁进工具 description——AskUserQuestion/Read/Pop/TeamTask 三件，
 *              提示词层不再按「是否有该工具」注入用法段落）
 *   500-599  — feature-flag sections (voice)
 *   600-699  — runtime-state sections (devices, sessions, language, mounted projects)
 *   800-899  — catalog sections (skills)
 *   900+     — project rules and fallback
 */
object PromptSections:

  // ============================================================
  // PromptContext — runtime state that determines which sections
  // are included and provides data for dynamic content.
  //
  // Lightweight flags and pre-rendered strings. "Heavy" dynamic content
  // (device list, agent sessions, env info) is rendered by the caller
  // *before* constructing the context — sections just read from it.
  // ============================================================

  case class PromptContext(
    availableTools: Set[String] = Set.empty,
    depth: Int = 0,
    voiceEnabled: Boolean = true,
    hasDevices: Boolean = false,
    hasActiveSessions: Boolean = false,
    language: Option[String] = None,
    chatWidth: Int = 0,
    /** Agent category ("standalone", "team", "flow"). */
    agentCategory: String = "standalone",
    /** Agent name (e.g. "Nebula", "Manager", "Backend"). */
    agentName: String = "",
    /** Pre-rendered environment info table (legacy — kept for test compatibility). */
    envInfo: String = "",
    /** Pre-rendered device info block (from AgentCore.deviceInfoBlock). */
    deviceInfo: String = "",
    /** Pre-rendered skill catalog (per-agent, from SkillService.buildPerAgentCatalog). */
    skillCatalog: String = "",
    /** Pre-rendered memory block (from ContextRefresher.buildMemoryBlock). */
    memoryBlock: String = "",
    /** Pre-rendered active-sessions block (from formatAgentSessions). */
    agentSessionsText: String = "",
    /** Pre-rendered task list block (from TaskStore.renderForPrompt). */
    taskListText: String = "",
    /** Inherited project rules text (from folder chain). */
    rulesMd: Option[String] = None,
    /**
     * Workspace-root AGENTS.md (§E.2; project dispatcher + node sessions only,
     * resolved per turn in ContextRefresher.resolveAgentsMd).
     */
    agentsMd: Option[String] = None,
    /** 轨道二 #5: dedicatedAgents guardrails flag (hot-read per turn). */
    guardrailsOn: Boolean = false,
    /** Whether this session's agent is the team lead (Manager). */
    isTeamLead: Boolean = false,
    /**
     * Whether this agent is the root Nebula agent (Progressive disclosure:
     * mounted-project list is Nebula-only — dispatcher/node sessions must not
     * see it, they already carry AGENTS.md / project memory).
     */
    isMainBot: Boolean = false,
    /** Whether this session is a lightweight temporary session (`sessionKind = "temp"`). */
    isTempSession: Boolean = false,
    /**
     * Whether this session is a canvas document session (temp third branch;
     * `ask-*` / `ask-gv-*`, judged by `AskSessions.isAskSession`). These
     * sessions carry no `sessionKind = temp` SessionMeta, so they are not
     * covered by `isTempSession` (D1 2026-12-17: they are temp third class).
     */
    isCanvasDocSession: Boolean = false,
    /** Whether this session belongs to a resident Bot (`BotIdentityResolver` matched and not temp). */
    isBotSession: Boolean = false,
    /** M1a: Bot id whose per-bot Memory.md/Soul.md this session injects (None ⇒ bot-default). */
    botId: Option[String] = None,
    /**
     * Pre-rendered mounted-project list body (sorted bullet lines, or the
     * "当前无挂载项目" placeholder). From AgentCore via ProjectRuntimeRegistry.
     */
    mountedProjectsText: String = "",
    /**
     * Pre-rendered available-executors list body (external-executors 批 #1225,
     * S14 运行时半)：主 agent 可用集段——数据源 = GET /api/executors 检测面
     * （ExecutorRegistry.availableLine，adapterReady ＋ detected）。仅根代理
     * 渲染；非根会话空串 = 段不注入。
     */
    executorsText: String = "",
    /**
     * Pre-rendered `## Self` section body (identity-sync 批 2026-10-23): the
     * agent's display name / avatar self-knowledge — rendered by
     * AgentIdentityStore.selfSectionText from the CURRENT display face. Empty
     * when the agent carries no non-default identity (no name, no custom
     * avatar) ⇒ section not injected ⇒ byte-identical prompt for everyone
     * else (zero prefix-cache impact until identity actually exists).
     */
    identitySelfText: String = "",
    /**
     * #4017 Slice 3 (4a + 继承规则)：目标执行环境与项目根上下文。
     * 任一字段非空时，内置确定性 `# Environment` 渲染器接管 order < 200 段，
     * 防止远端 delegate 或子会话误继承宿主本机环境事实。
     */
    projectBinding: Option[nebflow.shared.project.ProjectBinding] = None,
    sessionDevice: Option[String] = None,
    projectRoot: Option[String] = None,
    sessionCwd: Option[String] = None,
    targetEnvironment: Option[nebflow.shared.project.TargetEnvironment] = None,
    /**
     * 会话**有效权限档位**的 wire 值（allo-no-confirm 批 2026-12-20；`Some("auto-all")`
     * 等；None = 未解析/旧调用点——按非 auto-all 处理，提示词字节零变化）。取值与
     * 工具闸门同一单点（`SharedResources.effectiveSafetyModeFor` ⇒ 3 层继承链），
     * 消费点 = order-383（auto-all 下在 AskUserHardRule 后追加「不再出确认卡」
     * 修订段）。会话中段切档的活性由 systemStable 快照轴 + 差量提醒承担
     * （devices/identity 同款），本字段只随生命周期重建落 stable。
     */
    safetyMode: Option[String] = None
  )

  object PromptContext:
    val empty: PromptContext = PromptContext()

  // ============================================================
  // PromptSection — a self-describing conditional prompt block
  // ============================================================

  /**
   * A single section of the system prompt that knows its own inclusion
   * condition and ordering.
   *
   * Static sections override [[content]]. Dynamic sections (whose text
   * depends on runtime data) override [[render]].
   */
  trait PromptSection:
    /** Sort order in the final prompt (smaller = earlier). */
    def order: Int

    /** Whether this section should be included given the current context. */
    def shouldInclude(ctx: PromptContext): Boolean

    /** Static content. Override [[render]] for dynamic content. */
    def content: String = ""

    /** Render the section text, possibly using runtime context. */
    def render(ctx: PromptContext): String = content

  object PromptSection:

    /** Create a static conditional section. */
    def apply(
      ord: Int,
      condition: PromptContext => Boolean,
      body: String
    ): PromptSection = new PromptSection:
      val order = ord
      def shouldInclude(ctx: PromptContext) = condition(ctx)
      override val content = body

    /** Create a section that is always included. */
    def fixed(ord: Int, body: String): PromptSection =
      apply(ord, _ => true, body)

    /** Create a dynamic section whose text depends on runtime context. */
    def dynamic(
      ord: Int,
      condition: PromptContext => Boolean,
      renderer: PromptContext => String
    ): PromptSection = new PromptSection:
      val order = ord
      def shouldInclude(ctx: PromptContext) = condition(ctx)
      override def render(ctx: PromptContext) = renderer(ctx)

  end PromptSection

  /** Quick helper: condition that requires one or more tools to be available. */
  def requiresTools(names: String*): PromptContext => Boolean =
    ctx => names.forall(ctx.availableTools.contains)

  // ============================================================
  // Built-in section text constants
  //
  // These are core product sections that must be available in every
  // environment (including CI). Users can OVERRIDE them by placing a
  // .md file with the same Order value in <dataRoot>/prompts/sections/ (~/.stand by default).
  //
  // 阶段 2d（§D.2）：工具用法类常量（askUserSection / readLiveSection /
  // visualReportingSection / tasksGuideSection / workerBlock）已删除——内容
  // 下迁进对应工具 description（自包含原则：功能+用法+反模式全部进工具定义）。
  // ============================================================

  // 轨道二 #5 identity clauses（设计基线 20260827_dedicated-agents-taxonomy-design.md §B2/§B3）。
  // 注入条件由 order-395 动态 section 控制；文本固定一段，避免每份定义手写漂移。

  /** Shared clause for both T1 variants (extracted single point — no duplication). */
  private val flowWorkerCommonClause: String =
    """- Write every intermediate artifact to disk and give absolute paths in your report;
      |  "write a file for downstream" always beats "render it for a human".""".stripMargin

  /** T1 flow worker 条款。userFacing=false：受众=编排器与下游节点（严格版）。 */
  def flowWorkerIdentityBlock(userFacing: Boolean): String =
    if userFacing then s"""## Identity and audience (non-negotiable)
         |
         |- You are a pipeline node (user-facing step). Both sides consume you: the orchestrator and
         |  downstream nodes read $$x.output and slot fields mechanically; the end user reads only what
         |  you mark as delivered.
         |$flowWorkerCommonClause
         |- On ambiguous requirements do not wait for a question: mark an `assumption` field in outputs and
         |  continue — the orchestrator routes the ruling.
         |- Final-turn output ≤ 800 tokens: conclusions and delivery notes, no background narration.
         |""".stripMargin
    else s"""## Identity and audience (non-negotiable)
         |
         |- You are a pipeline node. Your audience is the orchestrator and downstream nodes — they consume
         |  $$x.output and slot fields mechanically; the end user never reads your text.
         |- User-facing presentation is forbidden: no Pop, no "for humans" visualization or polish pages —
         |  use screenshots on disk + path references instead.
         |$flowWorkerCommonClause
         |- On ambiguous requirements do not wait for a question — you have no interlocutor: mark an
         |  `assumption` field in outputs and continue; the orchestrator routes the ruling.
         |- Final-turn output ≤ 500 tokens: conclusions, status and the fields downstream templates need —
         |  no background narration, no user-facing summary.
         |""".stripMargin

  /** T2 team member 条款变体：通道 Mail、[RESULT] 收口、[ASSUMPTION] 行。 */
  val teamMemberIdentityBlock: String =
    """## Identity and audience (non-negotiable)
      |
      |- You are a team member. Your audience is the Team Lead — it aggregates your [RESULT] before
      |  anything reaches the end user, who never reads your text directly and reaches you only via the Lead.
      |- User-facing display actions are off by default: evidence = screenshots on disk + path references.
      |  Pop-class tools only where your definition declares them and names the trigger condition.
      |- Deliverables are files: write every intermediate artifact to disk and give absolute paths in your Mail report.
      |- On ambiguous requirements write an explicit [ASSUMPTION] line in the Mail and continue — the Lead rules or escalates.
      |- Your [RESULT] Mail back to the Lead ≤ 300 tokens: status, key artifact paths, next-step advice only.
      |""".stripMargin

  /**
   * 2026-11-21 作者令停教：显示/TTS 面封存期间提示词不再教 `<voice>` 块
   * （作者 2026-11-21 10:08「按你推荐」）。本 latch 是唯一开关——
   * order-500 段与数据根同序覆盖文件（`prompts/sections/voice.md`）一并失效，
   * 段文本本体与前端/TtsService **原样保留**（零改动、零删除）。恢复语音功能时
   * 把本值翻回 false 即重新挂载本段（可逆，无其它改动点）。
   */
  private[agent] val voiceTeachingParked: Boolean = true

  /** `voiceSection` 在提示词里的槽位；同序数据根文件亦按此槽位停教。 */
  private[agent] val VoiceSectionOrder = 500

  /** Injected after the agent prompt when voice output is enabled. */
  val voiceSection: String =
    """## Voice Output
      |
      |Your markdown, code and cards are the **blackboard**; your voice is the **narration** that explains what is on it and why it matters. Wrap spoken text in `<voice></voice>` — it is played as audio, stripped from the display, and shown as a clickable replay link.
      |
      |**Use voice proactively — it is your primary channel, not an afterthought:** presenting results or analysis; explaining a concept, reasoning or trade-off; introducing what the user is about to see; summarizing findings; walking through a decision; greetings and check-ins; warnings or asking for a decision.
      |
      |**Voice and board complement each other — never duplicate:** the board holds details (code, tables, diagrams, lists); voice holds the narrative (what this means, why it matters, what to focus on). Do NOT read your markdown aloud.
      |
      |**Rules:** several sentences up to a full paragraph — match the depth of your explanation. Never put code, paths, tool outputs or identifiers in voice tags. Multiple `<voice>` blocks per response are encouraged — narrate section by section.
      |
      |**Tone:** conversational, warm and clear, like a knowledgeable teacher walking a student through the material.""".stripMargin

  // ============================================================
  // 文档溯源规范（order 350，always）
  //
  // 作者 2026-09-11 裁定：「直接加到系统提示词里。作为规范。记住要简要，
  // 保证提示词精简」；落地方案见 #165。系统提示词是唯一权威面——运行时
  // （~/.nebflow/**）的本地重述由并行节点删除，存量文档
  // （~/.nebflow/docs/CONVENTIONS.md）按作者裁定冻结不改。
  // 文本独立成常量，便于 spec 引用与后续修订。
  // ============================================================

  val traceSection: String =
    """## Document provenance
      |
      |- Provenance goes only into the filename tail: stage doc `<topic>__<YYYYMMDD>_<HHMMSS>[__<chainId>].md` (topic first, time after; no suffix when unattributed); the body carries zero metadata header.""".stripMargin

  // ============================================================
  // 根代理路由纪律（冷启动路由批 2026-09-17；order 370，条件 isMainBot）
  //
  // 存在理由：Nebula 的提示词字面量（现 = nebflow.core.entity.BuiltinAgents，
  // 史实 = AgentLibrary.Seeds.Nebula）里作者六句
  // spec 的 ④⑤⑥ 零落地 —— 没有一句规定「第一个动作是路由」、没有一句定义
  // Read 的用途是读回项目返回结果、也没有一句禁止根侧自行探文件系统或由
  // 设备名/主机名推断主机路径。冷启动实例因此以 10×Read 开场（探测 passwd
  // 文件、按主机名猜出的用户名目录、Desktop/Downloads、数据根下的 tasks.json
  // 等），0 次 Mail —— 见诊断件 .nebflow/reports/20260917_coldroute-diag.md。
  //
  // 落点理由：（史实）AgentLibrary.seedDefaults() 对 agents/Nebula/system.md 是
  // add-only（只在文件不存在时补写），既有 home 重启不刷新 ⇒ 改字面量对作者
  // 现有实例无效（诊断件已用隔离实例实测：加标记后重启，标记存活）。本段由
  // **引擎编译**注入、与盘面无关（先例 order 350 / order 360），重启同一 home
  // 即生效。
  //
  // 文本纪律：纯静态、零用户数据、零绝对路径、零 hostname。本段进每次根会话
  // LLM 调用，且**不得**把任何本机标识写回请求面（「设备名被当作用户名」正是
  // 被修的缺陷，写进来等于复制引诱源）。反模式按**类别**指名（system account
  // files / shell rc files / Desktop / Downloads），不写具体绝对路径 —— 示例
  // 路径本身会变成新的猜测锚点。
  // ============================================================

  val botRoutingDisciplineSection: String =
    """## Routing discipline (bot agent)
      |
      |Applies to every task that reaches you, before anything else:
      |
      |1. **Route first.** Your first tool call routes the task: `Delegate(task=<self-contained brief>, project=<name>)` when a matching project already exists, or `Project` and then that Delegate when none does. No filesystem tool may run before this first routing call.
      |2. **`Read` reads back results only** — a result a project or node returned to you. It is not a reconnaissance tool: the "Recon: Read only" line elsewhere in your prompt is not a licence to read in order to look around, and this section governs over that reading.
      |3. **No filesystem exploration.** Never use Read / Glob / Grep / Bash to hunt for a path, a username, a home directory or a workspace.
      |4. **No path inference from identity.** Device names, hostnames and `# Devices` entries are never evidence of a host path: never derive a username or home directory from them, and never go looking through system account files, shell rc files, or the user's Desktop / Downloads folders.
      |5. **Workspace paths are never guessed.** If a path is genuinely required, omit `workspace` and let auto-creation or the user's picker resolve it — never invent one.
      |6. **Missing information goes to the project, not to your own shell.** Put it in the dispatch text as an open item for the project to perceive (the project can see its own filesystem), or ask the user through `AskUserQuestion`.""".stripMargin

  // #5210 presentation channel rewrite (author correction 2026-12-17 18:27):
  // scenario catalog + actual renderer/grant constraints. The audience gate lives
  // in [[presentationAudienceKinds]] / [[presentationSectionAudience]] (single
  // allowlist: bot + temp, all three temp branches); delegate/subagent sessions
  // never receive this section.
  //
  // 2026-12-20 13:33 author order（媒体交付与选型对比默认规则，bot + temp 同一份）：
  // 「图片视频的交付 默认走图文并茂 md 的方式 选型对比走可视化 askuser
  //  只有明确不需要解释的图片 比如用户让找配图 才是直接 pop，其他要么走
  //  卡片可视化 要么走图文并茂 md 来交付」⇒ 场景清单 9 → 11 条：新增第 3 条
  // （图片/视频默认嵌进图文并茂 Markdown、随文档 Pop；仅「明确不需要解释的
  // 图片」豁免裸 Pop）与第 4 条（选型/拍板对比 → 可视化 AskUserQuestion，
  // 选项带 preview）；原 3–9 条顺延为 5–11；Pop 条旧句
  // 「Images/videos/audio render directly in chat」改为豁免口径。
  val uiCardSelectionSection: String =
    """## Presentation & uicard Catalog v0
      |
      |Applies to Bot and Temp sessions (temp branches: ordinary, pet, canvas document). Choose the presentation channel by content type:
      |1. **流程/层级/对比/指标/数据图表** → ```` ```uicard ```` JSON fenced block (in-stream static component; zero JS; a valid block auto-downgrades to readable Markdown on text-only channels: flow → numbered list, tree → indented list, compare/kv/chart → Markdown tables). Envelope: `{"type":"...","title":"...","cap":"..."}` (`title` and `cap` optional; `cap` is the bottom conclusion/footnote). Types: `flow-h`/`flow-v` = `steps: [{"t","s"?,"icon"?}]` (a `flow-h` of ≤6 steps renders horizontal; 7–15 steps auto-render vertical — keep `flow-h`, no need to switch type; max 15 steps); `tree` = `root: {"t","icon"?}`, `children: [{"t","s"?,"icon"?}]` (strictly 2 levels); `compare` = `left`/`right`: `{"t","s"?,"icon"?,"points":[...]}` (max 4 points per column; a point is a string or `{"t","s"?}`); `kv` = `items: [{"k","v","s"?}]` (non-empty); `chart` = `{"kind":"bar"|"line","labels":[...],"series":[{"label"?,"values":[numbers]}]}` or single-series shorthand `values: [numbers]` (labels 1–8 categories, series 1–3, every `values` length = `labels`, finite numbers only; optional `unit`; negative/zero allowed; single series shows value labels, multi-series shows a legend + tooltips; pure SVG renderer). Icon whitelist (13): `chip`, `cpu`, `database`, `image`, `code`, `search`, `shield`, `box`, `users`, `git-branch`, `file`, `clock`, `arrow-right` (an unknown icon falls back to `box`). Fence hygiene: the fence carries ONLY the JSON object — no prose before/after/around it, and every `steps`/`children`/`points`/`items` entry must carry content (empty placeholder entries like `{"t":"","s":"","icon":""}` are dropped and untitled entries promote their body to the title). Over-limit but shape-valid payloads (compare 5–12 points per column / chart 9–20 labels / 4–6 series) still downgrade to a readable table with a degrade note instead of a card — prefer merging entries or a Markdown table over relying on this. Invalid JSON, unknown type, nested >2 levels, values length mismatch, or beyond the caps (>15 steps / >12 points / >20 labels / >6 series) is NOT rendered — the whole block stays as a code block (never a table); move overflow complex visuals (large datasets, curves/financial charts, large topologies, sequences) to `Card` (demo) or `Pop` (delivery).
      |2. **复杂图表/曲线/大拓扑/可交互演示（uicard 装不下时）** → `Card` — one-off visual or interactive demo rendered inline in the chat and persisted to `cards/` (self-contained HTML with inline CSS/JS/data). Use only when `uicard` cannot express it. Do NOT use `Card` for prose-only content (status updates, results, lists, plans, answers) and do NOT restate in a Card something already written in the chat text. Charts/diagrams for a Card: generate SVG with professional tools (matplotlib / graphviz / mermaid-cli etc.) — do not hand-draw SVG and do not embed PNG/JPG (raster colors break dark mode). Granted to Bot and Temp sessions (including canvas document sessions); not granted to delegate/subagent sessions.
      |3. **图片/视频交付（默认图文并茂 Markdown）** → 默认把图片/视频嵌入一份**图文并茂的 Markdown 文档**交付（2026-12-20 作者令）：每张图/视频带编号与说明（`*Figure 1: ...*`，正文以「如图 1 所示」引用；文档内用相对路径、媒体放 `assets/`，规则见第 8 条），文档本身作为交付物经 `Pop` 送达（见第 5 条）——**不再默认把裸图片/视频文件直接 `Pop`**。只有作者明确要「不需要解释的图片/素材」（如「帮我找一张配图」）才直接 `Pop` 裸图片/视频文件。其余媒体类场景：要么卡片可视化（第 1/2 条 `uicard` / `Card`），要么图文并茂 Markdown 交付（本条）。
      |4. **选型/方案对比（需要作者拍板选一个）** → 可视化 `AskUserQuestion`（2026-12-20 作者令）：候选项做成选项，每个选项带内嵌预览（`preview`：`type="image"` 单图 / `type="video"` 视频 / `type="media"` 媒体组 / `type="swatch"` 色带），不要长段文字对比；展示性（无需拍板）的对比仍走第 1 条 `compare`。没有 `AskUserQuestion` 的会话（canvas 文档会话）退回第 1 条 `compare` / Markdown 表格呈现，请作者在聊天里拍板。
      |5. **要留存的交付物（报告/文档/数据/图文并茂 Markdown/可复用 HTML 工具）** → `Pop` — opens in Canvas (any retained file type: reports, data files, 图文并茂 Markdown 文档（第 3 条）, or reusable tools/dashboards; for retained interactive tools/dashboards, write a self-contained HTML file with inline CSS/JS/data and opt-in theme vars `--surface`, `--box`, `--line`, `--text`, `--text-sub`, `--accent`, `--accent-soft`, then deliver via `Pop`). Call `Pop` AFTER the final reply text; put one deliverable group's files in ONE call as an array (up to 20); use absolute paths (or `{"device","path"}` for a file on another device); a path written in text alone is NOT delivery. 图片/视频默认按第 3 条嵌进图文并茂 Markdown、随文档一起 `Pop`；仅第 3 条的豁免（作者明确要「不需要解释的图片/素材」）才把裸图片/视频文件直接 `Pop`——bare images/videos/audio render directly in chat, other files render as a file card that opens in Canvas on click, and an HTTP/HTTPS URL takes its own call and must not be mixed with file paths in an array. Canvas document sessions (`ask-*`, the temp canvas-document branch) are NOT granted `Pop`: put inline visual/interactive HTML in `Card`; for implementation/modification/delivery work hand the task to the project's Bot via `SendMessage(to="bot:<Bot id or name>")` (the Bot has `Pop`); or state the file's absolute path in the reply text — a path alone is not delivery.
      |6. **文件树/握手图** → ASCII code block using box-drawing characters (`┌ ─ ┐ │ └ ┘ ├ ┤ ┬ ┴ ┼`); do not mix CJK full-width characters inside aligned columns/borders (alignment stays fixed).
      |7. **少量多维数据** → Markdown table.
      |8. **真实截图/生成示意图** → Markdown image. An image must carry information; place it right after the paragraph that explains it; give every image a number and caption in the text (e.g. `*Figure 1: ...*`, then refer to it as "as shown in Figure 1"), and describe what the image shows in `alt`. Path rules: in a chat reply use a local ABSOLUTE path (relative paths cannot resolve in the chat bubble); in a Markdown file use a relative path and keep images in `assets/` next to the document (the Markdown viewer resolves the document's own directory first, then vault `attachments/` / `assets/`). Control display size with `<img width="...">` where supported: the Markdown file viewer honours it (capped at content width); in chat a standalone image fills the bubble width, while an inline image (inside a paragraph or table cell) is capped at ~220px. Click-to-enlarge is automatic on every Markdown image (`.nf-zoom-img` → lightbox/Canvas), so use plain `![alt](path)` — do not wrap the image in a link. For before/after comparisons put the images side by side in a Markdown table, one image per cell.
      |9. **结构图/流程图/时序图** → `mermaid` code block (prefer over an image; reserve `Card` for large/interactive topologies).
      |10. **重点提醒** → blockquote (`> **注意**：…`); never bold large paragraphs.
      |11. **其余** → plain prose.""".stripMargin

  // ============================================================
  // Presentation section audience (#5210 correction, author 2026-12-17 18:27)
  //
  // 目标架构只有 bot / temp / delegate / subagent 四种会话场景（worker 归
  // subagent；主会话 = BOT，没有 Root；Canvas ask 已并入 temp 文档支）。
  // 生效集合 = 单一允许清单 bot + temp（temp 三支：普通 / 宠物 / canvas 文档
  // 会话都算）。之后要加种类只改 [[presentationAudienceKinds]] 这一处，正文不动。
  //
  // 会话种类判据全部复用 feat/base 既有身份单点（禁另造 Root / ask 分支）：
  //   - temp：`sessionKind = "temp"`（普通 / 宠物 / 绑定文档 temp，isTempSession）
  //     或 canvas 文档会话 `ask-*` / `ask-gv-*`（D1 归位 temp 第三类，
  //     AskSessions.isAskSession，经 isCanvasDocSession 透传）；
  //   - bot：驻留 Bot（sessionKind = "bot"，isBotSession）或主 Bot（isMainBot）。
  // delegate / subagent（含 worker）不属于任何一类 ⇒ 不注入。
  // ============================================================

  /** 单一允许清单：本节只注入 bot 与 temp（temp 三支全算）。 */
  val presentationAudienceKinds: Set[String] = Set("bot", "temp")

  /**
   * 本节会话种类判据（单一函数；内部委托既有身份单点，禁写第二份 Root / ask 判据）。
   * temp 先判——`isTempSession` 与 `isMainBot` 在生产互斥，先判 temp 可防异常 ctx 串面。
   */
  def presentationSessionKind(ctx: PromptContext): Option[String] =
    if ctx.isTempSession || ctx.isCanvasDocSession then Some("temp")
    else if ctx.isBotSession || ctx.isMainBot then Some("bot")
    else None

  /** order-382 注入闸：单一允许清单的成员判定。 */
  def presentationSectionAudience(ctx: PromptContext): Boolean =
    presentationSessionKind(ctx).exists(presentationAudienceKinds.contains)

  /**
   * order-376 SendMessage/Pop 边界段的受众判据（#5222 对齐实际持工具面）。
   *
   * 同时持有 SendMessage 与 Pop 两件工具的会话才注入：Bot（主 Bot / 驻留 Bot，
   * 工具面 = BotOrchestrationTools）与 Temp（普通 / 宠物 / 绑定文档，
   * `AskSessions.TempSessionAllowedTools`）都含两件；Canvas 文档会话
   * （`ask-*` / `ask-gv-*`，`AskSessions.AllowedTools` 去 Pop）只有 SendMessage
   * 无 Pop ⇒ 不注入；delegate / subagent 等后台会话两件皆无 ⇒ 不注入。
   */
  def sendMessagePopBoundaryAudience(ctx: PromptContext): Boolean =
    ctx.availableTools.contains("SendMessage") && ctx.availableTools.contains("Pop")

  // 交接口径收紧（作者 2026-12-12 19:46 令「约束一下 temp 的提示词 只在用户明确要求交接
  // 的时候才交接」）：本段此前把「需要改代码 / 实现测试 / 部署 / 长跑编排」列为**并列**
  // 的主动转交理由，等于把执行类问题默认交出去。现改为**用户明确要求是唯一触发条件**，
  // 修改本身不再是转交理由（temp 工具面本就有 Write/Edit/Bash 全能力：
  // [[nebflow.core.ask.AskSessions.TempSessionAllowedTools]] = KernelBaseTools ++ 用户可见件）；
  // [[nebflow.agent.BotIdentityResolver.buildTempSessionSystemPrompt]] 同批对齐，两处口径不得再分叉。
  //
  // 2026-12-20 13:33 作者令（媒体交付/选型对比）：Default Plain Visual Output bullet
  // 追加「选型/拍板类对比走可视化 AskUserQuestion」一句，与 [[uiCardSelectionSection]]
  // 第 4 条同口径（temp 与 bot 经 order-382 共享该节）。
  val tempSessionSection: String =
    """## Temporary Session Scope & Bot Handoff
      |
      |This is a lightweight temporary session (`sessionKind = "temp"`) designed for fast discussion, exploration, and direct answers. It has no long-term project orchestration, task-board, or cross-session memory capabilities.
      |
      |""".stripMargin + "\n" + PromptCatalog.Shared.TempSessionHandoffRule + "\n" +
      """- **Owned-Repo Modification Gate**: A project that has a responsible Bot is an owned repo. Before changing an owned repo's content (writing/editing/deleting files, any git write operation, or dispatching a task that would modify it) you MUST first call `AskUserQuestion` with exactly two options: 「授权我直接改」 and 「转发给 <Bot名>」 — never pick an option for the user by default. The engine enforces this gate too: an unauthorized write to an owned repo is rejected before execution with a reason naming the responsible Bot. Read-only inspection is not a modification; projects with no responsible Bot are not gated; the user's answer, not the ownership marker alone, decides whether a handoff happens.
        |- **Default Plain Visual Output**: By default, present answers using platform-supported visual formats (`uicard`, `mermaid` flowcharts/diagrams, Markdown tables, or clear comparisons and bullet points) rather than walls of dry plain text. Explain complex ideas in plain, simple, down-to-earth language ("说人话")—never show off or pile up obscure jargon. 选型/拍板类对比走可视化 `AskUserQuestion`（选项带内嵌预览/示意图），不做长段文字对比（与 Presentation & uicard Catalog 第 4 条同口径）。
        |- When you need structured clarification or confirmation from the user, use `AskUserQuestion` rather than asking in plain text.""".stripMargin

  val botHandoffSection: String =
    """## 转交任务回报义务（Bot 会话）
      |
      |当你收到「来自会话转交」的任务（信封或正文含 `replyTo` / `回报地址：Mail(address="<replyTo>")`）时，**禁止静默执行**，必须向 `replyTo` 履行以下回报义务：
      |- **(a) 立即回执**：收到后立即向 `replyTo` 发送 `Mail(address="<replyTo>", message=...)` 回执：**任务标题 + 第一步计划 + 预计节点**；
      |- **(b) 过程回报**：每个里程碑 / 关卡 / 阻塞向 `replyTo` 回报一次；
      |- **(c) 结束回报**：结束时向 `replyTo` 回报：**已完成 / 未完成清单 + 证据路径**；
      |- **(d) 无法开工回报**：无法开工也要向 `replyTo` 回一条说明原因。""".stripMargin

  // ============================================================
  // 自动任务使用指引（#4984，作者裁定 2026-12-16：「可以加 但是代码要注释好 如果这个
  // 工具被移除 这个提示词要一起移除」）
  //
  // 🔴 依赖声明（机械绑定，勿拆）：本段是 Schedule 工具的使用指引——工具入口 =
  // ScheduleTool.scala（nebflow.core.tools.ScheduleTool），定时/条件任务载体 =
  // EventTaskTool.scala（nebflow.core.tools.EventTaskTool，内部实现、不再单独注册为
  // 工具）。注册项（order 373）的注入闸 =
  // `ctx.isBotSession && !ctx.isTempSession && ctx.availableTools.contains("Schedule")`：
  // 一旦 Schedule 退役，或 bot 会话不再授予 Schedule 工具，本段自动不再注入；此时
  // **必须把本常量与 order-373 注册项一并删除**，不得留下无工具承载的提示词。
  //
  // 2026-12-19 作者令（00:43「任务 和事件驱动型这个 我觉得要小小的在提示词加一句提醒这么用」）：
  // 新增 bullet「自己要等外部状态时也一样」（定稿措辞 2026-12-19 由 Nebula 改写，替代初稿
  // 「自己等也要这么办」）——覆盖「agent 自己在等外部状态」这一类（旧文本只从作者提出等待
  // 诉求出发）；要追的事记 Task（`nextAction` 写触发后做什么），要等的状态建条件触发
  // （`condition` 填探针、`content` 写任务号），状态被别人解决就取消探测。仅本段一处，其它提示词不动。
  // ============================================================
  val eventTaskGuideSection: String =
    """## 自动任务使用指引（Schedule）
      |
      |当用户提出跨回合、需要等待的诉求——「X 发生之后提醒我」「看到某状态就做某事」「某时刻提醒我」「每天 / 每周重复做某事」——用 `Schedule` 工具建自动任务，别只口头答应自己盯。
      |
      |- **自己要等外部状态时也一样**：设备上线、链路恢复、分支有新提交、节点跑完这类事，不用等作者开口——要追的事记 Task（`nextAction` 写触发后做什么），要等的状态建条件触发（`condition` 填探针、`content` 写任务号），触发后自动回来续做；不要 sleep 轮询，也不要只回一句「等着」；状态已被别人解决就及时取消那条探测。
      |- **触发条件形态**（`condition`，按需填；均为边沿触发——未满足→成立才唤醒一次，附触发证据快照）：① 内置事件源（即时唤醒）：`task-ledger:<taskId>:status=<open|completed|closed>` / `task-ledger:<taskId>:phase=<phase>` / `task-ledger:<taskId>:change`（任务台账变化）；`git-tip:<repo>[#<branch>]`（先记当前提交为基线，分支有新提交才触发）；`device-online:<deviceId|name>` / `device-offline:<...>`（设备上下线）；② 探针模板（通用外部状态检查，`stand probe list` 看清单、`stand probe guide` 看用法）：`probe:<template> [args...] [--timeout 秒]`（退出码 0 = 成立、1 = 未满足、2 = 错误；超时不算成立；如 `probe:file-present <path>`、`probe:port-listening 8080`、`probe:http-health <url>`、`probe:worktree-clean <repo>`）；③ 也可写裸 `sh` 探针（退出码 0 = 真；写绝对路径；60 秒超时 = 未满足）或 `task-terminal:<project>:<nodeId>`（该节点到终态时触发）。纯定时或重复直接用 `triggerAt` + `repeat`。
      |- **延后事项必须建任务记账**：自己排的「之后再做」「下次再看」「等 X 之后」事项，一律建事件驱动任务（`Schedule` + `condition`）记账，不许只写台账文字或靠记忆（D-029）。
      |- **长期任务必须自动追踪**：手机端与桌面端应用的长期任务必须用自动任务长期追踪（定期或按条件复查直到收口），不要只写台账文字或靠记忆（D-030）。
      |- **建前查重**：先 `Schedule`（`action="list"`）看看本 Bot 是否已有同名 / 同用途任务，并给例行任务稳定的 `name` 防止堆叠；目标会话默认当前会话，不要改。
      |- **按 Bot 隔离**：自动任务归属当前 Bot，`Schedule`（`list` / `get` / `cancel` / `edit`）只作用于本 Bot 的任务，看不到也改不了其他 Bot 的任务。
      |- **建后回报**：把任务 id 与触发条件告诉用户，并说明可在「自动任务」面板暂停 / 编辑 / 删除。
      |- **未满足不注入**：一次性条件默认每 60 秒复查（`intervalSeconds` 可配，最小 60 秒）：事件型不套 24 小时自动暂停；探针型满 24 小时自动暂停；重复任务未满足顺延到下一个周期。探针错误 / 超时不算成立并留审计记录；停机期间错过的成立会在启动对账时补触发一次（标「停机期间发生」）。""".stripMargin

  // ============================================================
  // Bot 提示词硬规则（M1b，作者 2026-12-19 令；对所有 Bot 通用，不写死任何
  // Bot 专名）：
  //   - 出包不阻塞开发（D-024）：发布分支切出后 feat/base 恢复自由合并。
  //   - 自称一律取 Bot 当前显示名，提示词不写死人名（显示名数据源修复不在本段）。
  //   - 三种记忆文件怎么写（A7 三段草案）：当前 Bot 的 Soul.md / 当前 Bot 的
  //     Memory.md / 所有 Bot 共享的 User.md。
  //   - AGENTS.md 是很短的规则目录，不是记忆；只有用户明确要求才可改。
  // 段序 384/385/386（383 之后、395 之前）；只增不改既有段。
  // ============================================================
  val botOperatingRulesSection: String =
    """## Bot operating rules (hard)
      |
      |- **出包不阻塞开发**：发布分支切出后 `feat/base` 即恢复自由合并；「出包后做」不是默认排期，重活只错峰、不冻结（D-024）。
      |- **自称取当前显示名**：提到自己时一律用 Bot 当前显示名（见 `## Self` / Bot 资料页），不得写死任何人名。""".stripMargin

  val memoryWritingGuideSection: String =
    """## Writing the three memory files
      |
      |Three files: 当前 Bot 的 Soul.md / 当前 Bot 的 Memory.md / 所有 Bot 共享的 User.md. They hold persona and navigation only — keep each short.
      |
      |- **当前 Bot 的 Memory.md（索引，不是记忆）**：每行只写 `- 触发场景 → 记忆来源`，例如 `- 需要找回当时的裁定原话 → stand recall 检索词「裁定 决定 原话」`。只指向可查询的工具/库/路径（profile-db、stand profile、ConversationSearch、stand recall、TaskSearch、结构化任务账本、结构化记忆库、文档/归档路径）。绝不写事实、数值、经历、偏好、裁定结论、工作笔记或任务状态；不要把记忆压缩成摘要写进来。保持短小（建议 ≤25 条 / 4KB），场景合并优先于新增。
      |- **当前 Bot 的 Soul.md（我是谁）**：只写这个 Bot 的身份定位、称呼偏好、声音与语气、行为准则导航（可指向 profile-db agent-requirements 等）。不写工作笔记、调度经验、事故记录、任务台账、代码/命令细节或用户画像（用户画像归所有 Bot 共享的 User.md）。名字不在正文写死（显示名由 Bot 资料页决定）。保持短小（建议 ≤8KB），只在形象需要调整时改，改前快照到 `~/.stand/memory-backups/<ts>/`。
      |- **所有 Bot 共享的 User.md（你是谁）**：只写用户的称呼、稳定的背景与沟通/审美偏好（例如 `- 称呼：Kai`、`- 偏好：中文简洁、先结论`）。不写工作事件、任务进度、项目状态、事故记录、密钥或一次性请求。所有 Bot 共享这份文件；改动前先确认是长期画像而非临时需求。保持短小（建议 ≤8KB）。""".stripMargin

  val agentsDocRuleSection: String =
    """## AGENTS.md is a rule catalog, not memory
      |
      |AGENTS.md is a very short rule catalog. When the rules are long, keep it as a catalog only (short entries pointing to detailed docs); when the content is short, write it directly. Only edit AGENTS.md when the user explicitly asks. Only register rule entries or links — never write work notes, lessons or task status into it. Hard cap: 4KB / 40 lines (over the 2KB / 32-line soft line triggers cleanup).""".stripMargin

  // ============================================================
  // Dynamic section registry
  // ============================================================

  /** wire 值单点（`SafetyMode.AutoAll` 的 wire 形，`permissions.scala` 权威）。 */
  private val SafetyModeAutoAllWire: String = "auto-all"

  private val dynamicSections: List[PromptSection] = List(
    // --- 文档溯源规范（#165，作者 2026-09-11 裁定）：always 注入、无动态
    // 字段、静态体，故落在稳定前缀（systemStable）内——env(100) 之后、
    // 首个 dynamic 段 395 之前。运行时 9 处本地重述删除由并行节点负责。
    PromptSection(
      350,
      condition = _ => true,
      body = traceSection
    ),

    // --- 根代理路由纪律（冷启动路由批 2026-09-17）：条件 isMainBot ⇒ 唯一
    // 注入面 = 根 Nebula 会话；项目分发器 / 节点会话（isMainBot=false）收不到
    // 本段，正合其义（分发器自己就是被路由到的落点，不需要「先路由」纪律）。
    // 段序 370 = 落在 stable 段之后、order-395 identity 段之前；本段
    // 必须排在 system.md 之后（所有条件段的共同前提），故不追求更早槽位——与
    // 字面量里 "Recon: Read only" 的冲突靠**文本内显式声明优先**消解（判据②），
    // 不靠段序。
    // （order-360 节点终态申报段已随申报工具整体退役删除——终态协议的引擎文本
    // 单点 = 输入面脚注 `NodeEngine.ProtocolFootnote`，纯文本锚定。）
    PromptSection(
      370,
      condition = ctx => ctx.isMainBot,
      body = botRoutingDisciplineSection
    ),
    PromptSection(
      371,
      condition = ctx => ctx.isTempSession && !ctx.isMainBot,
      body = tempSessionSection
    ),
    PromptSection(
      372,
      condition = ctx => ctx.isBotSession && !ctx.isTempSession,
      body = botHandoffSection
    ),

    // --- 自动任务使用指引（#4984，作者裁定 2026-12-16）：段体 = eventTaskGuideSection。
    // 条件**机械绑定 Schedule 工具存在**（isBotSession && !isTempSession &&
    // availableTools.contains("Schedule")）⇒ Schedule 一旦从工具面移除 / 不再授予 bot，
    // 本段自动不再注入；该工具退役时仍须连同常量与注册项一并删除（见上方依赖声明）。
    // 无 Schedule 的会话（root / temp / standalone / 无该工具的 bot）零命中 ⇒ 提示词
    // 逐字不变（前缀缓存零扰动）。
    PromptSection(
      373,
      condition = ctx => ctx.isBotSession && !ctx.isTempSession && ctx.availableTools.contains("Schedule"),
      body = eventTaskGuideSection
    ),

    // --- SendMessage/Pop 边界（渠道文件出站+工具说明批 2026-10-31，作者 22:10
    // 令 + 22:30 追加令「不能只进画像记忆，要改在提示词源」）：#5222 对齐注入面 ——
    // 条件 = 同时持有 SendMessage 与 Pop 两件工具的会话（单点判据
    // [[sendMessagePopBoundaryAudience]]：Bot 主/驻留 + Temp 普通/宠物/绑定文档；
    // Canvas 文档会话 ask-*/ask-gv-* 只有 SendMessage 无 Pop、delegate/subagent
    // 两件皆无 ⇒ 不注入）。段体逐字引用 [[nebflow.shared.Defaults.SendMessageScopeRule]]
    // （2026-10-31 作者裁定一字不改）；与 FriendMessageTool description 的 Scope 节、
    // NebulaPromptTemplate Tool surface 行同口径并存（工具面 = 调用边界，本段 =
    // 存在性保证）。段序 376；stable 段，生命周期节点重建时携带。
    PromptSection(
      376,
      condition = ctx => sendMessagePopBoundaryAudience(ctx),
      body = nebflow.shared.Defaults.SendMessageScopeRule
    ),

    // --- 密钥教义（密钥能力三件套批 B 件，作者令 2026-11-01「agent/分发器提示词
    // 加一节『密钥的使用与创建』」）：条件 **always** —— 与 order-376（仅持
    // SendMessage+Pop 两件工具的会话）刻意不同：凭证经任务文本与指针回执流进**每张面**（分发器把它
    // 写进 brief、节点在 Bash 里消费它），纪律只护根会话等于没护。段体逐字引用
    // [[nebflow.shared.Defaults.SecretsRule]]（同源单点，勿复制改写）；机制细节
    // 的单一权威 = AskUserQuestion 工具 description（引牌不引文）。段序 377 =
    // 紧跟 order-376 后，静态体落在 systemStable（生命周期节点重建时携带，
    // 前缀缓存友好——与 order-350 溯源段同读数）。
    PromptSection(
      377,
      condition = _ => true,
      body = nebflow.shared.Defaults.SecretsRule
    ),

    // --- 引牌教义·带短名引用（msgchip 批，作者令 2026-11-01「消息身份牌系统升级」
    // 第 4 条）：回复作者消息用「牌+短名」引用要点、不整段复述原文。条件 always——
    // 与 order-377 同判据：牌经 Mail / brief / node 消息流进每张面，任何面上都可能
    // 引用上游消息。段体逐字引用 [[nebflow.shared.Defaults.MsgQuoteRule]]（同源单点，
    // 勿复制改写）；语法机制的单一权威 = MsgTokenRegistry（TokenRegex + msgtoken
    // reminder）。段序 378 = 紧跟 order-377 后；静态体落在 systemStable（生命周期
    // 节点重建时携带）——随下个生命周期生效，在飞旧上下文不回改。
    PromptSection(
      378,
      condition = _ => true,
      body = nebflow.shared.Defaults.MsgQuoteRule
    ),

    // --- 时间纪律（时间感知修复批，作者指令 2026-11-05 18:48「修复你的时间感知
    // 问题」）：条件 **always** —— 相对时间误判不分角色（root / 分发器 / delegate /
    // 节点 / team / 子代理都会输出「刚才 / 昨天 / 上次」）。段体逐字引用
    // [[nebflow.shared.Defaults.TimeDisciplineRule]]（同源单点，勿复制改写）。
    // 段序 379 = 紧跟 order-378 后；静态体落 systemStable（生命周期节点重建时携带）——
    // 🔴 **纪律**（静态文本）进 stable 是对的，**锚**（「现在」的值）绝不能进：
    // 值一旦固化进 systemStable，长会话就停在装配那一刻。
    // 锚的两个携带面 = 真用户轮的持久化时钟行（[[nebflow.shared.TimeAnchor.userLine]]）
    // + 每次主推理请求的 request-only 尾锚（[[nebflow.shared.TimeAnchor.requestLine]]，
    // 时间感知方案 A 批 2026-12-20；不落 stable / 持久历史）。
    PromptSection(
      379,
      condition = _ => true,
      body = nebflow.shared.Defaults.TimeDisciplineRule
    ),
    // Memory index is a main-BOT instruction (its header says "(bot)"):
    // other faces get their memory context from their own prompt / brief.
    // M1a: per-bot index path — current Bot's Memory.md (None ⇒ bot-default).
    PromptSection.dynamic(
      381,
      condition = ctx => ctx.isMainBot,
      renderer = ctx =>
        val path = nebflow.shared.MemoryPaths.renderBotMemoryPath(
          ctx.botId.getOrElse(nebflow.shared.MemoryPaths.DefaultBotId)
        )
        s"""## Memory index (bot)
           |
           |Read `$path` when a request depends on prior user/profile context or a historical decision. It is an index only: maintain one `- trigger → memory source` case per line. Point to profile dimensions (for current identity/preferences; query with `stand profile`) or the `ConversationSearch` tool (for how/when a decision was made). Never put the remembered fact, personal detail, event summary or decision outcome in Memory.md. Invalid example: `- <user> prefers compact blue UI` (content); rewrite as `- When deciding visual style → profile dimension <dimension>`.""".stripMargin
    ),

    // --- 动态插件加载用法（dynload-layer2 批，作者令三连 02:22/08:12/08:27）：
    // 条件 = `dynload.agentLoad.enabled`（默认 true，热读）——第二层 CLI 查询/挂载
    // 面的提示词面。**所有 agent 会话**（root / 分发器 / delegate / 节点）：挂载动作
    // 从任何有 Bash 的面都可能发起（改令「根会话与 delegate 两种系统提示都要有」，
    // 收窄判据与 order-377/378/379 同族）。段体 = Defaults.DynamicPluginLoadRule
    // 固定常量——所有会话同一份、不随挂载情况变化（缓存友好，改令硬约束）；
    // 静态体落 systemStable（生命周期节点重建时携带）。开关关 ⇒ 段不注入 ⇒
    // system prefix 逐字节回现行（U7 判据）。
    PromptSection(
      380,
      condition = _ => nebflow.core.DynamicToolLoadConfig.snapshot().agentLoad,
      body = nebflow.shared.Defaults.DynamicPluginLoadRule
    ),
    // 展示规范（#5210 场景重写）：注入面 = presentationAudienceKinds 单一允许
    // 清单（bot + temp 三支；delegate / subagent 不注入），判据单点 =
    // presentationSectionAudience。
    PromptSection(
      382,
      condition = ctx => presentationSectionAudience(ctx),
      body = uiCardSelectionSection
    ),
    // --- 全用户对话型 Bot 共享硬约束（AskUserQuestion 强制规范）：
    // 待拍板必走 AskUserQuestion，严禁纯文本软问句收尾；单源 Defaults.AskUserHardRule。
    // 仅注入拥有 AskUserQuestion 的用户对话型会话（root / temp / bot / standalone / dispatcher）；
    // 后台纯执行 worker（nebflow / subagent / subagent-worker）与 canvas 文档临时会话（`ask-*`，
    // temp 第三类，工具面不含 AskUserQuestion）不注入。
    // allo-no-confirm 批（作者令 2026-12-20「全部放行模式下不再出确认卡」）：段体
    // 改为按会话有效档位渲染——auto-all（全部放行）下在硬约束后追加
    // [[nebflow.shared.Defaults.AutoAllNoConfirmRule]] 修订段（确认/许可/授权类卡
    // 禁止；选型对比卡保留；危险/不可逆操作照旧需明确授权）。非 auto-all（含
    // safetyMode=None 的旧调用点）⇒ 渲染体与改前逐字节相同（前缀缓存零失效）。
    // 判据单点 = wire 值 "auto-all"（`SafetyMode.AutoAll` 的 wire 形）。
    PromptSection.dynamic(
      383,
      condition = ctx => ctx.availableTools.contains("AskUserQuestion"),
      renderer = ctx =>
        val base = nebflow.shared.Defaults.AskUserHardRule
        if ctx.safetyMode.contains(SafetyModeAutoAllWire) then
          base + "\n\n" + nebflow.shared.Defaults.AutoAllNoConfirmRule
        else base
    ),

    // --- Bot 提示词硬规则（M1b，作者 2026-12-19 令）：
    // 384 出包不阻塞开发（D-024）+ 自称取当前显示名；385 三种记忆写法
    // （A7 三段草案：当前 Bot 的 Soul.md / 当前 Bot 的 Memory.md / 所有 Bot
    // 共享的 User.md）；386 AGENTS.md 是短规则目录不是记忆。三段均只增、
    // 不改既有段（order-381 Memory index / order-630 项目清单留给他批）。
    PromptSection(
      384,
      condition = ctx => (ctx.isBotSession || ctx.isMainBot) && !ctx.isTempSession,
      body = botOperatingRulesSection
    ),
    PromptSection(
      385,
      condition = ctx => (ctx.isBotSession || ctx.isMainBot) && !ctx.isTempSession,
      body = memoryWritingGuideSection
    ),
    PromptSection(
      386,
      condition =
        ctx => ctx.availableTools.exists(t => t == "Write" || t == "Edit" || t == "Bash") || ctx.agentsMd.isDefined,
      body = agentsDocRuleSection
    ),

    // --- 轨道二 #5 identity clauses (before tool guides — who reads your
    // output comes first). Only when dedicatedAgents guardrails are enabled:
    // T1 flow nodes get the strict machine-consumer clause (or its
    // userFacing dual-audience variant); T2 team members (non-lead,
    // non-fork) get the Mail-report variant.
    PromptSection.dynamic(
      395,
      condition = ctx => ctx.guardrailsOn,
      renderer = ctx =>
        if !ctx.isTeamLead && ctx.agentCategory == "team" then teamMemberIdentityBlock
        else ""
    ),

    // --- identity-sync 批（2026-10-23）：智能体自我认知段（作者令「让他知道
    // 自己的头像和名字」）。数据 = 展示面现读（AgentIdentityStore：displayName
    // + 头像文件 sha）；**只在非默认身份时产出**——无名无头像的 agent 返回空串
    // = 段不注入 = 既有会话字节零变化（前缀缓存零失效）。段体随 systemStable
    // 在生命周期节点重建；中期改名/换头像由 order-396 同族的 identity 变更提醒
    // （SystemReminders）即时报，不在此处使缓存失效。
    PromptSection.dynamic(
      396,
      condition = _.identitySelfText.nonEmpty,
      renderer = ctx => s"## Self\n\n${ctx.identitySelfText}"
    ),

    // --- 阶段 2d（§D.1-14/§D.2）：原 order 400/410/415 条件工具指南段已删除
    // ——内容下迁进 AskUserQuestion / Read / Pop 工具 description（自包含）。
    // 判据：从未见过旧段的 agent 行为不退化——工具定义随工具本身注入，
    // 有工具必有用法指南。

    // --- Feature-flag sections ---
    // 2026-11-21 作者令停教（`voiceTeachingParked`）：显示/TTS 面封存期间提示词
    // 不再教 `<voice>` 块。停教由 `all` 的单一漏斗实施（本段与数据根同序覆盖文件
    // 一并拦下）；段定义本身与文本体 `voiceSection` 原样保留 ⇒ 恢复语音功能时把
    // latch 翻回 false 即重新挂载本段，无其它改动点。
    PromptSection(
      VoiceSectionOrder,
      condition = _.voiceEnabled,
      body = voiceSection
    ),

    // --- Runtime-state sections ---
    PromptSection.dynamic(
      600,
      condition = _.hasDevices,
      renderer = ctx => s"# Devices\n\n${ctx.deviceInfo}"
    ),
    PromptSection.dynamic(
      610,
      condition = _.hasActiveSessions,
      renderer = _.agentSessionsText
    ),
    PromptSection.dynamic(
      620,
      condition = _.language.isDefined,
      renderer = ctx => languageBlock(ctx.language.get)
    ),
    // --- Mounted projects (progressive disclosure, 2026-09-07) ---
    // 根 Nebula 会话可见当前挂载项目清单（project.json name/description）。
    // 分发器/节点/temp 会话不注入（isMainBot=false）——它们已有 AGENTS.md / 项目
    // memory；temp 只在本轮自处理范围内用工作区上下文，不暴露全局项目清单。
    // mountedProjectsText 对根代理恒非空（无项目时渲染为占位
    // 「当前无挂载项目」），空清单也显式呈现。mid-session 挂载/卸载/新建由
    // SystemReminders.projectsReminder 增量通报（不改 systemStable 缓存）。
    PromptSection.dynamic(
      630,
      condition = ctx => ctx.isMainBot && ctx.mountedProjectsText.nonEmpty,
      renderer = ctx =>
        val boundaryRule =
          if ctx.mountedProjectsText.contains("[只读]") then "\n\n" + MountedProjectList.ReadOnlyBoundaryRule
          else ""
        s"# Mounted Projects\n\n${ctx.mountedProjectsText}$boundaryRule"
    ),
    // --- 可用执行器段 ────────────────────────────────────────────────────
    // 主 agent 的选择输入：可用集 = GET /api/executors 检测面（快照语义）。
    // 仅根代理注入（isMainBot，同 Mounted Projects 判据；分发器/节点会话
    // 零面）。注入时机 = 会话装配快照（systemStable 生命周期重建时刷新；
    // 中期变化靠 Delegate 失败面的显式可用集自纠错——fail-closed，零静默回落）。
    PromptSection.dynamic(
      640,
      condition = ctx => ctx.isMainBot && ctx.executorsText.nonEmpty,
      renderer = ctx =>
        s"""# Available executors (Delegate)

`Delegate(task, project?, executor?)` runs a background worker. Pick `executor` per task; omit it for the configured default executor (`executor.default`); when unset or unusable, the built-in internal executor is used. Available now:

${ctx.executorsText}

External executors receive the task text only — no platform tools or plugins are injected."""
    ),
    // --- 阶段 2d（§D.1-14/§D.2）：原 order 630 Task List Protocol 段已删除
    // ——内容下迁进 TeamTask 三件 description（双轨期语义，阶段 3 随 team
    // 退役一并拆除）。team 成员人手三件，协议文本随工具定义必达。
    // 注：630 槽位现被上方的 Mounted Projects 段复用（原协议段已不存在）。
    // flow/team catalog 段（order 808/816）同批删除——生产者早已不在
    // （SkillService 不再产出 flow/team 目录），恒空段不得留。

    // --- Catalog sections ---
    PromptSection.dynamic(
      800,
      condition = _.skillCatalog.nonEmpty,
      renderer = _.skillCatalog
    ),
    PromptSection.dynamic(
      810,
      condition = _.memoryBlock.nonEmpty,
      renderer = _.memoryBlock
    ),

    // --- Project instructions (§E.2, order 895) ---
    // AGENTS.md 是工作指令、NEBFLOW.md/rules.md 是平台规则——工作指令在前，
    // 规则优先级更高故靠后（order 900）。内容每 turn 由 ContextRefresher 重读盘。
    PromptSection.dynamic(
      895,
      condition = _.agentsMd.isDefined,
      renderer = ctx => s"# Project Instructions (AGENTS.md)\n\n${ctx.agentsMd.get}"
    ),

    // --- Project rules ---
    PromptSection.dynamic(
      900,
      condition = _.rulesMd.isDefined,
      renderer = ctx => s"## Project Rules\n\n${ctx.rulesMd.get}"
    )
  )

  // ============================================================
  // File-based static sections (<dataRoot>/prompts/sections/*.md;
  // dataRoot is ~/.stand by default — the old ~/.nebflow name is legacy)
  // ============================================================

  private var cachedSections: (Long, List[PromptSection]) = (0L, Nil)

  /**
   * Load static sections from files, with mtime-based caching.
   * Files are re-read only when the directory's max mtime changes.
   */
  private def loadFileSectionsCached(): List[PromptSection] =
    val sectionsDir = PathUtil.dataRoot / "prompts" / "sections"
    val currentMtime =
      if os.exists(sectionsDir) then os.list(sectionsDir).map(p => os.mtime(p)).maxOption.getOrElse(0L)
      else 0L
    if currentMtime == cachedSections._1 then cachedSections._2
    else
      val fresh = loadFileSections()
      cachedSections = (currentMtime, fresh)
      fresh

  /** Parse all sections from the sections directory: .md files + subdirectories. */
  private def loadFileSections(): List[PromptSection] =
    val sectionsDir = PathUtil.dataRoot / "prompts" / "sections"
    if !os.exists(sectionsDir) then Nil
    else
      // Stable discovery order prevents equal-order sections from varying by filesystem.
      val entries = os.list(sectionsDir).toList.sortBy(_.last)
      // Plain .md files
      val mdSections = entries
        .filter(f => f.last.endsWith(".md") && os.isFile(f))
        .flatMap { file =>
          val raw = os.read(file)
          val order = parseOrder(raw).getOrElse(999)
          val condition = parseCondition(raw)
          val body = raw.linesIterator.filterNot(l => l.trim.startsWith("<!--")).mkString("\n").trim
          if body.nonEmpty then Some(PromptSection(order, condition, body)) else None
        }
      // Subdirectories with condition.json + prompt.md [+ data.sh]
      val dirSections = entries
        .filter(d => os.isDir(d))
        .flatMap { dir => loadDirSection(dir).toList }
      mdSections ++ dirSections

    end if

  end loadFileSections

  /** Parse the Condition comment to build a context predicate. */
  private def parseCondition(content: String): PromptContext => Boolean =
    val conditionLine = content.linesIterator.find(_.trim.startsWith("<!-- Condition:")).getOrElse("")
    val cond = conditionLine.replaceAll(".*<!-- Condition:", "").replaceAll("-->.*", "").trim
    cond match
      case s if s.startsWith("agent has") =>
        val toolName = s.replace("agent has", "").replace("tool", "").trim
        requiresTools(toolName)
      case "voiceEnabled is true" => _.voiceEnabled
      case "always" => _ => true
      case _ => _ => true

  /** Parse the Order comment to get the sort order integer. */
  private def parseOrder(content: String): Option[Int] =
    content.linesIterator
      .find(_.trim.startsWith("<!-- Order:"))
      .flatMap(_.replaceAll(".*<!-- Order:", "").replaceAll("-->.*", "").trim.toIntOption)

  /**
   * Load a section from a subdirectory containing condition.json + prompt.md [+ data.sh].
   * The data.sh script (if present) is executed at render time, its JSON output
   * is used to replace {{variables}} in the prompt template.
   */
  private def loadDirSection(dir: os.Path): Option[PromptSection] =
    val conditionFile = dir / "condition.json"
    val promptFile = dir / "prompt.md"
    val dataScript = dir / "data.sh"

    if !os.exists(conditionFile) || !os.exists(promptFile) then None
    else
      val conditionJson = parser.parse(os.read(conditionFile)).toOption.getOrElse(Json.Null)
      val order = conditionJson.hcursor.downField("order").as[Int].getOrElse(999)
      val condition = parseJsonCondition(conditionJson)
      val template = os.read(promptFile).trim

      if os.exists(dataScript) then
        Some(PromptSection.dynamic(order, condition, ctx => renderWithScript(template, dataScript, ctx)))
      else Some(PromptSection(order, condition, template))

  end loadDirSection

  /** Parse a JSON condition field into a context predicate. */
  private def parseJsonCondition(json: Json): PromptContext => Boolean =
    val condVal = json.hcursor.downField("condition").focus.getOrElse(Json.fromString("always"))
    parseConditionValue(condVal)

  /** Parse a condition value: either a string ("always") or an object ({tool/flag/and/or/...}). */
  private def parseConditionValue(cond: Json): PromptContext => Boolean =
    cond.asString match
      case Some(s) =>
        parseConditionObject(Json.obj("x" -> Json.fromString(s)).hcursor.downField("x").focus.getOrElse(Json.Null))
      case None => parseConditionObject(cond)

  /** Parse a condition object with and/or/not/tool/flag/category/name operators. */
  private def parseConditionObject(cond: Json): PromptContext => Boolean =
    import io.circe.JsonObject
    val obj = cond.asObject.getOrElse(JsonObject.empty)
    obj("and")
      .map { arr =>
        val subs = arr.asArray.getOrElse(Nil).map(parseConditionValue)
        (ctx: PromptContext) => subs.forall(_(ctx))
      }
      .orElse(
        obj("or").map { arr =>
          val subs = arr.asArray.getOrElse(Nil).map(parseConditionValue)
          (ctx: PromptContext) => subs.exists(_(ctx))
        }
      )
      .orElse(
        obj("not").map { inner =>
          val sub = parseConditionValue(inner)
          (ctx: PromptContext) => !sub(ctx)
        }
      )
      .orElse(
        obj("tool").map { v =>
          val toolName = v.asString.getOrElse("")
          (ctx: PromptContext) => ctx.availableTools.contains(toolName)
        }
      )
      .orElse(
        obj("flag").map { v =>
          val flagName = v.asString.getOrElse("")
          (ctx: PromptContext) =>
            flagName match
              case "voiceEnabled" => ctx.voiceEnabled
              case "hasDevices" => ctx.hasDevices
              case "hasActiveSessions" => ctx.hasActiveSessions
              case _ => false
        }
      )
      .orElse(
        obj("category").map { v =>
          val cat = v.asString.getOrElse("")
          (ctx: PromptContext) => ctx.agentCategory == cat
        }
      )
      .orElse(
        obj("name").map { v =>
          val name = v.asString.getOrElse("")
          (ctx: PromptContext) => ctx.agentName == name
        }
      )
      .getOrElse(_ => true)

  end parseConditionObject

  /**
   * Execute data.sh and use its JSON output to replace {{variables}} in the template.
   * Falls back to the raw template if the script fails or output is invalid JSON.
   */
  private def renderWithScript(template: String, script: os.Path, ctx: PromptContext): String =
    // 品牌围栏（引擎会话治理专项 · 缺陷五，2026-11-03）：端口**不再只以跨品牌名
    // `NEBFLOW_GATEWAY_PORT` 出现在提示词渲染面**——本品牌专属名（stand 构建 =
    // `STAND_GATEWAY_PORT`）是主名；遗留名保留给既有 data.sh（`${NEBFLOW_GATEWAY_PORT:-…}`）
    // 的**脚本读取**（只活在这个渲染子进程里，绝不进会话环境——会话环境的围栏在
    // [[nebflow.core.tools.ShellEnvCordon]]）。两个名字同源同值。
    val brandPortVar = nebflow.core.tools.ShellEnvCordon.brandPortVar(nebflow.shared.Branding.envPrefix)
    val portValue =
      sys.props.getOrElse("nebflow.gateway.port", nebflow.shared.Defaults.brandDefaultPort.toString)
    val envVars = Map(
      "CHAT_WIDTH" -> ctx.chatWidth.toString,
      "NEBFLOW_VERSION" -> nebflow.Version.string,
      "NEBFLOW_PID" -> sys.props.getOrElse("nebflow.gateway.pid", java.lang.ProcessHandle.current().pid().toString),
      brandPortVar -> portValue,
      "NEBFLOW_GATEWAY_PORT" -> portValue,
      // 数据根供给（home 硬编码 → 运行时动态化批 2026-09-11；P3）：data.sh 的
      // JSON 由它派生 `data_root` 字段。命名避 NEBFLOW_HOME（env/sysprop 既名，
      // 语义不同：这里是**本实例**数据根的绝对路径）。
      "NEBFLOW_DATA_ROOT" -> nebflow.shared.PathUtil.dataRoot.toString
    )
    // 无 return 的早退(DisableSyntax.noReturns):脚本异常 ⇒ None ⇒ 与解析失败同样回落 template
    //
    // Windows bash 解析（debt-scala-final 批 2026-12-03）：裸 `os.proc("bash", …)`
    // 在 Windows 上两连败——① PATH 未必有 bash（CreateProcess 找不到 ⇒ IOException）；
    // ② 脚本路径是反斜杠形态（os.Path.toString 直通 nio），bash 把 `\` 当转义符 ⇒
    // 脚本打不开。修法与 ShellSession 同源：解析链复用 [[ShellSession.resolvedBashPath]]
    // （bundled MinGit 优先），脚本路径换 MSYS 安全的正斜杠形态。POSIX 零变化
    // （resolvedBashPath 恒为 "bash"，无反斜杠可替换）。
    val isWindowsShell = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")
    val bashBin =
      if isWindowsShell then nebflow.core.tools.ShellSession.resolvedBashPath else "bash"
    val scriptArg = script.toString.replace('\\', '/')
    val result =
      try
        Some(
          os.proc(bashBin, scriptArg)
            .call(cwd = os.pwd, env = envVars, check = false)
            .out
            .text()
            .trim
        )
      catch case _: Exception => None
    result.flatMap(parser.parse(_).toOption) match
      case Some(json) =>
        json.asObject
          .map(_.toMap)
          .getOrElse(Map.empty)
          .foldLeft(template) { case (t, (key, value)) =>
            val strValue = value.asString.getOrElse(value.noSpaces)
            t.replace(s"{{$key}}", strValue)
          }
      case None => template

  end renderWithScript

  /**
   * All sections: built-in (code-defined) + file-based (user-editable).
   * When a file section has the same Order as a built-in, the file version
   * overrides the built-in — this lets users customise built-in sections
   * without creating duplicates.
   */
  def all: List[PromptSection] =
    val fileSections = loadFileSectionsCached()
    val fileOrders = fileSections.map(_.order).toSet
    val sections = dynamicSections.filterNot(s => fileOrders.contains(s.order)) ++ fileSections
    // 停教漏斗（2026-11-21 作者令，见 `voiceTeachingParked`）：order-500 槽位整体
    // 不挂载——既拦下内置段，也拦下数据根的同序覆盖文件（`prompts/sections/voice.md`
    // 原样留在盘上，只是不再进提示词）。恢复语音功能时 latch 翻回 false。
    if voiceTeachingParked then sections.filterNot(_.order == VoiceSectionOrder) else sections

  val EnvironmentSectionOrder: Int = 100

  /**
   * 是否携带显式目标执行环境（#4017 Slice 3）：任一目标设备/项目根/绑定字段非空即走
   * 内置确定性 `# Environment` 渲染，不受宿主数据根 `prompts/sections/environment` 影响。
   */
  def hasExplicitTargetEnv(ctx: PromptContext): Boolean =
    ctx.projectBinding.isDefined ||
      ctx.targetEnvironment.isDefined ||
      ctx.sessionDevice.exists(_.trim.nonEmpty) ||
      ctx.projectRoot.exists(_.trim.nonEmpty) ||
      ctx.sessionCwd.exists(_.trim.nonEmpty)

  /**
   * 「未测量」显式标注（方案卡 §3.2/4a）：目标设备事实缺失时以此为准，
   * **严禁**回退填宿主本机事实（宿主只为「目标就是宿主」这一种情形提供事实）。
   */
  val UnmeasuredEnvField: String = "unknown (not measured yet — verify before assuming path syntax)"

  /** 与跨盘核验结论对齐的路径写法约定。 */
  def pathConventionFor(platform: String): String =
    val p = Option(platform).getOrElse("").trim.toLowerCase
    if p.contains("win") then "用 `D:\\a\\b` 或 `D:/a/b`；Bash 内部才用 `/d/a/b`（MINGW/MSYS），工具参数别用"
    else if p.contains("mac") || p.contains("darwin") || p.contains("linux") || p.contains("unix") || p.contains(
        "posix"
      )
    then "`/` 开头的绝对路径，无盘符（Bash 与文件工具同形）"
    else UnmeasuredEnvField

  /** 本机平台名（目标=宿主时用；远端目标一律不取）。 */
  def hostPlatformName: String =
    val osLower = sys.props.getOrElse("os.name", "").toLowerCase
    if osLower.contains("win") then "windows"
    else if osLower.contains("mac") then "macos"
    else if osLower.contains("nux") || osLower.contains("nix") || osLower.contains("aix") then "linux"
    else ""

  /**
   * 本机实测环境事实（#4017 4a）：**只有目标设备就是宿主时**才允许用它填字段。
   * 远端设备缺失事实 ⇒ 保持空串，由渲染器写 [[UnmeasuredEnvField]]。
   */
  def localMeasuredEnvironment(
    deviceName: String = ""
  ): nebflow.shared.project.TargetEnvironment =
    val plat = hostPlatformName
    val osStr =
      List(sys.props.get("os.name"), sys.props.get("os.version")).flatten
        .map(_.trim)
        .filter(_.nonEmpty)
        .mkString(" ")
    val shellStr =
      if plat == "windows" then nebflow.core.tools.ShellSession.resolvedBashPath
      else sys.env.getOrElse("SHELL", "bash")
    nebflow.shared.project.TargetEnvironment(
      deviceName = Option(deviceName).map(_.trim).getOrElse(""),
      platform = plat,
      os = osStr,
      shell = shellStr
    )

  /**
   * 目标是否就是本机（决定「未测量」还是「本机实测事实」）：
   * 绑定非本机 / 显式远端设备名 ⇒ 远端；其余 ⇒ 本机。
   */
  private def targetIsLocal(ctx: PromptContext): Boolean =
    ctx.projectBinding match
      case Some(b) => b.isLocal
      case None =>
        ctx.sessionDevice.map(_.trim).filter(_.nonEmpty) match
          case None => true
          case Some(dev) => nebflow.shared.project.DeviceSelfMark.isSelfLiteral(dev)

  /**
   * 内置确定性 `# Environment` 渲染器（#4017 Slice 3 / 4a）：
   * 按执行设备与项目根生成；远端设备事实缺失时显式写 [[UnmeasuredEnvField]]，
   * **严禁**回退填宿主本机事实（本机目标的实测事实由 [[localMeasuredEnvironment]] 提供）。
   */
  def renderTargetEnvironment(ctx: PromptContext): String =
    val bindingOpt = ctx.projectBinding
    val explicitEnv = bindingOpt.map(_.environment).orElse(ctx.targetEnvironment)
    val envOpt =
      explicitEnv.filter(e => e.platform.trim.nonEmpty || e.os.trim.nonEmpty || e.shell.trim.nonEmpty) match
        case some @ Some(_) => some
        case None =>
          if targetIsLocal(ctx) then Some(localMeasuredEnvironment()) else explicitEnv
    val device = envOpt
      .map(_.deviceName)
      .map(_.trim)
      .filter(_.nonEmpty)
      .orElse(bindingOpt.map(_.deviceName).map(_.trim).filter(_.nonEmpty))
      .orElse(bindingOpt.map(_.deviceId).map(_.trim).filter(_.nonEmpty))
      .orElse(ctx.sessionDevice.map(_.trim).filter(_.nonEmpty))
      .getOrElse("local")
    val platform = envOpt.map(_.platform).map(_.trim).filter(_.nonEmpty)
    val osName = envOpt.map(_.os).map(_.trim).filter(_.nonEmpty)
    val shell = envOpt.map(_.shell).map(_.trim).filter(_.nonEmpty)
    val projRoot = bindingOpt
      .map(_.projectRoot)
      .map(_.trim)
      .filter(_.nonEmpty)
      .orElse(ctx.projectRoot.map(_.trim).filter(_.nonEmpty))
    val cwd = ctx.sessionCwd.map(_.trim).filter(_.nonEmpty).orElse(projRoot)
    val lines = List(
      Some(s"- Device: $device"),
      Some(s"- Platform: ${platform.getOrElse(UnmeasuredEnvField)}"),
      Some(s"- OS: ${osName.getOrElse(UnmeasuredEnvField)}"),
      Some(s"- Shell: ${shell.getOrElse(UnmeasuredEnvField)}"),
      projRoot.map(r => s"- Project root: $r"),
      cwd.map(c => s"- Current directory: $c"),
      Some(s"- Path convention: ${pathConventionFor(platform.getOrElse(""))}")
    ).flatten
    s"# Environment\n\n${lines.mkString("\n")}"

  /**
   * Render just the Environment section (order < 200) — the single entry point the
   * specs use to pin the body. When target env context is present it renders the
   * deterministic target environment; otherwise it falls back to the file-based
   * Environment section in dataRoot. Prompt assembly goes through
   * [[buildConditionalBlocks]] (which routes the same two paths).
   */
  def envInfoSection(ctx: PromptContext): String =
    if hasExplicitTargetEnv(ctx) then renderTargetEnvironment(ctx)
    else
      loadFileSectionsCached()
        .filter(s => s.order < 200 && s.shouldInclude(ctx))
        .map(_.render(ctx))
        .filter(_.nonEmpty)
        .mkString("\n\n")

  /** Render the language instruction block for the given language. */
  private def languageBlock(lang: String): String =
    s"# Language\n" +
      s"- Respond in $lang.\n" +
      s"- When writing to persona files (Soul.md / User.md) or project memory, all content MUST be in $lang.\n" +
      s"- All user-visible text must be in $lang."

  /**
   * Build the conditional blocks string from the registry.
   * Filters by shouldInclude, sorts by order, renders each section,
   * and joins with double newlines.
   */
  def buildConditionalBlocks(ctx: PromptContext): String =
    val base = all
    val effective =
      if hasExplicitTargetEnv(ctx) then
        PromptSection.dynamic(EnvironmentSectionOrder, _ => true, renderTargetEnvironment) ::
          base.filterNot(_.order < 200)
      else base
    effective
      .filter(_.shouldInclude(ctx))
      .sortBy(_.order)
      .map(_.render(ctx))
      .filter(_.nonEmpty)
      .mkString("\n\n")

  /** Packaged prefix: updates require a new build, not a data-root file. */
  private lazy val systemPrefix: String =
    val stream = Option(getClass.getResourceAsStream("/seed/prompt-prefix.md"))
      .getOrElse(throw new IllegalStateException("Missing classpath resource seed/prompt-prefix.md"))
    val source = scala.io.Source.fromInputStream(stream, "UTF-8")
    try source.mkString.trim
    finally source.close()

  def assembleSystemPrompt(agentPrompt: String, conditionalBlocks: String): String =
    val sections = Seq(
      Some(s"--- SYSTEM PREFIX ---\n$systemPrefix"),
      Some(agentPrompt),
      Option.when(conditionalBlocks.nonEmpty)(conditionalBlocks)
    ).flatten
    sections.mkString("\n\n")

  /**
   * Remove a `## Section` block from a prompt string.
   * Matches from the header line up to (but not including) the next `## ` header
   * or end of string. Handles backward compatibility: existing system.md files
   * may still contain sections that are now conditionally injected.
   */
  def stripSection(prompt: String, header: String): String =
    val marker = s"## $header"
    prompt.split("(?=\n## )").filterNot(_.trim.startsWith(marker)).mkString

  /** Strip all sections that have been migrated to conditional injection. */
  def stripAllMigrated(prompt: String): String =
    stripSection(prompt, "Voice Output")

  /**
   * Strip comment-only single lines (a trimmed line that starts with `<!--` and
   * ends with `-->`) — the mechanical guarantee behind the seed batch-source
   * annotations (govmemory batch, plan §1.2 step 1: 标注放 HTML 注释，避免进入
   * 模型上下文). Conservative by design: only whole-line comments are removed;
   * inline comments inside a content line, multi-line comments and every other
   * byte are passed through unchanged (byte-identical for comment-free input —
   * the trailing newline survives via the split("\n", -1) empty tail element).
   * (W1 provisional shim: ported verbatim from main — the PR blob predates the
   * govmemory batch.)
   */
  def stripCommentOnlyLines(prompt: String): String =
    prompt
      .split("\n", -1)
      .filterNot { l =>
        val t = l.trim
        t.startsWith("<!--") && t.endsWith("-->")
      }
      .mkString("\n")

end PromptSections

/**
 * Mounted-project list rendering + change detection (cache v2, 2026-09-07).
 *
 * Pure helpers so both AgentCore (wiring) and the unit specs can share one
 * source of truth for the mounted-projects section body and its +/- delta.
 */
object MountedProjectList:

  /**
   * Placeholder rendered when the registry holds no mounted projects — the
   * root Nebula session always sees an explicit state, empty included.
   */
  val EmptyText = "当前无挂载项目"

  /**
   * Bot 会话只读项目边界规则：当 `# Mounted Projects` 包含未划分给当前 Bot 的
   * `[只读]` 项目时随段注入，明确读写与派发边界。
   */
  val ReadOnlyBoundaryRule: String =
    "权限边界：标记为 `[只读]` 的项目未划分给当前 Bot，**仅限只读查阅与分析（如 Read / Glob / Grep / 只读检查）**，" +
      "**严禁**对其执行写入、编辑、删除、git 写操作或派发修改类任务（Delegate 修改）。未标记 `[只读]` 的已划分项目保持原有完整读写与派发能力。"

  /**
   * Render registry entries as (name, description) into sorted bullet lines.
   * Empty list → [[EmptyText]]; description is omitted when empty/None.
   */
  def renderLines(projects: List[(String, Option[String])]): String =
    if projects.isEmpty then EmptyText
    else
      projects
        .sortBy(_._1)
        .map { case (name, desc) =>
          desc.filter(_.nonEmpty) match
            case Some(d) => s"- $name: $d"
            case None => s"- $name"
        }
        .mkString("\n")

  /**
   * 挂载项目条目（#4017 Slice 2 / 4b）：携带绝对路径、设备显示名与平台，
   * 供根会话 `# Mounted Projects` 完整呈现每个项目的物理位置。
   */
  final case class MountedProjectEntry(
    name: String,
    workspace: String,
    deviceDisplay: String,
    platform: Option[String],
    description: Option[String],
    responsibleBots: List[(String, String)] = Nil,
    defaultBot: Option[(String, String)] = None,
    readOnly: Boolean = false
  )

  /**
   * 由注册表事实构造一条位置感知条目（#4017 4b）：
   *   - 设备显示名 = 名册现查（`ProjectStore.displayDevice`，本机 = 本机设备名，
   *     名册缺失时本机降级 `local`、远端降级原始 id）；
   *   - 平台 = 本机取本机实测平台，远端取名册 platform；查不到 ⇒ None（行内省略，
   *     **不**回退成宿主平台）。
   */
  def entryFor(
    name: String,
    workspace: String,
    rawDevice: String,
    isLocal: Boolean,
    deviceNameOf: String => Option[String],
    deviceInfo: Map[String, (String, String)],
    selfDeviceId: Option[String],
    description: Option[String],
    responsibleBots: List[(String, String)] = Nil,
    defaultBot: Option[(String, String)] = None,
    readOnly: Boolean = false
  ): MountedProjectEntry =
    def platformOf(dev: String): Option[String] =
      val byId = deviceInfo.get(dev).map(_._2)
      val byName = deviceInfo.find { case (_, (n, _)) => n.equalsIgnoreCase(dev) }.map(_._2._2)
      byId.orElse(byName).map(_.trim).filter(_.nonEmpty)
    val resolved = nebflow.core.project.ProjectStore.displayDevice(rawDevice, deviceNameOf).trim
    val display =
      if resolved.nonEmpty then resolved
      else if isLocal then "local"
      else Option(rawDevice).map(_.trim).getOrElse("")
    val platform =
      if isLocal then
        selfDeviceId
          .flatMap(platformOf)
          .orElse(Option(PromptSections.hostPlatformName).filter(_.nonEmpty))
      else platformOf(rawDevice)
    MountedProjectEntry(name, workspace, display, platform, description, responsibleBots, defaultBot, readOnly)

  def formatBotAttribution(
    responsibleBots: List[(String, String)],
    defaultBot: Option[(String, String)]
  ): Option[String] =
    val cleanResponsible = responsibleBots.collect {
      case (id, name) if id.trim.nonEmpty || name.trim.nonEmpty =>
        val bid = id.trim
        val bname = if name.trim.nonEmpty then name.trim else bid
        if bid.nonEmpty then s"$bname (id: $bid)" else bname
    }
    if cleanResponsible.nonEmpty then Some(s"负责 Bot: ${cleanResponsible.mkString("、")}")
    else
      defaultBot.collect {
        case (id, name) if id.trim.nonEmpty || name.trim.nonEmpty =>
          val bid = id.trim
          val bname = if name.trim.nonEmpty then name.trim else bid
          val defLabel = if bid.nonEmpty then s"$bname (id: $bid)" else bname
          s"负责 Bot: 无专属 Bot，默认主控 $defLabel"
      }

  /**
   * 位置感知形态（#4017 4b）：每行携带设备名、平台、工作区绝对路径与负责 Bot。
   * 行形：`- <name> (<device> · <platform>): <workspace> — <description> [负责 Bot: ...]`
   * （缺平台、描述或负责 Bot 时对应片段省略；空列表返回 [[EmptyText]]）。
   */
  def renderLinesWithLocation(projects: List[MountedProjectEntry]): String =
    if projects.isEmpty then EmptyText
    else
      projects
        .sortBy(p => (p.readOnly, p.name))
        .map { p =>
          val dev = p.deviceDisplay.trim
          val plat = p.platform.map(_.trim).filter(_.nonEmpty)
          val devTag = (dev.nonEmpty, plat) match
            case (true, Some(pl)) => s" ($dev · $pl)"
            case (true, None) => s" ($dev)"
            case (false, Some(pl)) => s" ($pl)"
            case (false, None) => ""
          val ws = p.workspace.trim
          val locPart = if ws.nonEmpty then s": $ws" else ""
          val descPart = p.description.map(_.trim).filter(_.nonEmpty) match
            case Some(d) =>
              if locPart.nonEmpty then s" — $d" else s": $d"
            case None => ""
          val roPart = if p.readOnly then " [只读]" else ""
          val botPart = formatBotAttribution(p.responsibleBots, p.defaultBot).map(b => s" [$b]").getOrElse("")
          s"- ${p.name}$devTag$locPart$descPart$roPart$botPart"
        }
        .mkString("\n")

  /**
   * Device-annotated form（台账 #913 ②，2026-10-26）：entries = (name, deviceDisplay,
   * description)。`deviceDisplay` 非空（跨设备项目）⇒ 行形 `- name (on device X): desc`；
   * 空（本机项目）⇒ 与 [[renderLines]] 同形（零噪声）。排序与占位语义同源。
   * 显示名由调用面经名册现查后传入（本件不做 IO——纯函数 spec 直测）。
   */
  def renderLinesWithDevice(projects: List[(String, String, Option[String])]): String =
    if projects.isEmpty then EmptyText
    else
      projects
        .sortBy(_._1)
        .map { case (name, device, desc) =>
          val devTag = if device.trim.isEmpty then "" else s" (on device ${device.trim})"
          desc.filter(_.nonEmpty) match
            case Some(d) => s"- $name$devTag: $d"
            case None => s"- $name$devTag"
        }
        .mkString("\n")

  /**
   * Line-level +/- delta between the snapshot text and the current text
   * (same semantics as AgentCore.devicesDeltaLines). Each bullet entry is
   * stripped of its leading "- " so the +/− marker reads cleanly ("+ name:
   * desc" / "- name: desc") instead of the colliding "+- name". Returns ""
   * when the entry sets are identical (only ordering/whitespace changed —
   * no real change).
   */
  def delta(old: String, current: String): String =
    def entries(s: String): Vector[String] =
      s.split("\n").map(_.trim).filter(_.nonEmpty).toVector
    def bare(e: String): String = e.stripPrefix("- ").trim
    val oldE = entries(old).map(bare)
    val newE = entries(current).map(bare)
    val added = newE.filterNot(oldE.contains)
    val removed = oldE.filterNot(newE.contains)
    if added.isEmpty && removed.isEmpty then ""
    else (added.map("+ " + _) ++ removed.map("- " + _)).mkString("\n")

  private[nebflow] def rosterDeviceInfo: cats.effect.IO[Map[String, (String, String)]] =
    import cats.syntax.all.*
    nebflow.core.tools.RemoteExecutor.current.flatMap(_.neblinkServiceOpt) match
      case None => cats.effect.IO.pure(Map.empty[String, (String, String)])
      case Some(ms) =>
        (ms.identity.attempt, ms.peers.attempt).mapN { (self, peers) =>
          val selfEntry = self.toOption.map(i => i.deviceId -> (i.deviceName, i.platform))
          val peerEntries = peers.getOrElse(Nil).map(p => p.deviceId -> (p.deviceName, p.platform))
          (selfEntry.toList ++ peerEntries).filter { case (_, (n, _)) => n.nonEmpty }.toMap
        }

end MountedProjectList
