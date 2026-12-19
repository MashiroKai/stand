package nebflow.agent

import nebflow.agent.PromptSections.*
import nebflow.prompts.PromptCatalog
import nebflow.shared.PathUtil

/**
 * M1b 硬规则 spec（作者 2026-12-19 令）：
 *   - 事件驱动任务记账（D-029）与长期任务自动追踪（D-030）落在自动任务使用指引；
 *   - 出包不阻塞开发（D-024）与「自称取当前显示名」落 order 384；
 *   - 三种记忆文件写法（A7 三段草案，路径写成「当前 Bot 的 Soul.md / 当前 Bot 的
 *     Memory.md / 所有 Bot 共享的 User.md」）落 order 385；
 *   - AGENTS.md 是很短的规则目录不是记忆（只登记规则条目/链接、只有用户明确要求
 *     才可改）落 order 386；
 *   - 提示词模板不写死人名（PromptCatalog 用 {{agent_display_name}}）。
 */
class BotPromptHardRulesSpec extends munit.FunSuite:

  private def withIsolatedDataRoot[A](body: => A): A =
    val prev = PathUtil.dataRoot
    val tmp = os.pwd / "target" / "test-bot-prompt-hard-rules"
    try
      os.remove.all(tmp)
      os.makeDir.all(tmp)
      PathUtil.setDataRoot(tmp)
      body
    finally
      PathUtil.setDataRoot(prev)
      os.remove.all(tmp)

  private val botCtx = PromptContext(
    isBotSession = true,
    availableTools = Set("Schedule", "Write", "Edit", "Bash", "AskUserQuestion")
  )

  private val mainRootCtx = PromptContext(
    isMainBot = true,
    availableTools = Set("Delegate", "Write", "Bash", "AskUserQuestion")
  )
  private val delegateCtx = PromptContext(depth = 1, availableTools = Set("Read", "Write", "Edit", "Bash", "Finish"))

  private val tempCtx = PromptContext(
    isTempSession = true,
    availableTools = Set("Write", "Edit", "Bash", "AskUserQuestion")
  )
  private val readOnlyCtx = PromptContext(availableTools = Set("Read"))

  private val d029 =
    "- **延后事项必须建任务记账**：自己排的「之后再做」「下次再看」「等 X 之后」事项，一律建事件驱动任务（`Schedule` + `condition`）记账，不许只写台账文字或靠记忆（D-029）。"

  private val d030 =
    "- **长期任务必须自动追踪**：手机端与桌面端应用的长期任务必须用自动任务长期追踪（定期或按条件复查直到收口），不要只写台账文字或靠记忆（D-030）。"

  test("event-task guide carries D-029 deferred-item bookkeeping and D-030 long-term tracking"):
    withIsolatedDataRoot {
      val blocks = buildConditionalBlocks(botCtx)
      assert(blocks.contains(d029), s"D-029 bullet missing:\n$blocks")
      assert(blocks.contains(d030), s"D-030 bullet missing:\n$blocks")
      assert(eventTaskGuideSection.contains(d029))
      assert(eventTaskGuideSection.contains(d030))
      // Schedule tool stays mechanically bound: no Schedule → no guide, no D-029/D-030.
      val noSchedule = PromptContext(isBotSession = true, availableTools = Set("Write", "Bash"))
      val b2 = buildConditionalBlocks(noSchedule)
      assert(!b2.contains(d029) && !b2.contains(d030), b2)
    }

  test("order 384 bot operating rules: release does not block development + display-name self reference"):
    withIsolatedDataRoot {
      for (label, ctx) <- List("bot" -> botCtx, "main-root" -> mainRootCtx) do
        val b = buildConditionalBlocks(ctx)
        assert(b.contains(botOperatingRulesSection), s"$label must receive order 384:\n$b")
        assert(b.contains("出包不阻塞开发"), s"$label D-024 missing")
        assert(b.contains("发布分支切出后 `feat/base` 即恢复自由合并"), s"$label D-024 wording")
        assert(b.contains("「出包后做」不是默认排期"), s"$label D-024 default schedule")
        assert(b.contains("重活只错峰、不冻结"), s"$label D-024 stagger")
        assert(b.contains("（D-024）"), s"$label D-024 tag")
        assert(b.contains("自称取当前显示名"), s"$label display-name rule missing")
        assert(b.contains("不得写死任何人名"), s"$label hardcoded-name ban missing")
      assert(!buildConditionalBlocks(tempCtx).contains(botOperatingRulesSection), "temp must not receive bot rules")
      assert(
        !buildConditionalBlocks(delegateCtx).contains(botOperatingRulesSection),
        "delegate must not receive bot rules"
      )
    }

  test("order 385 memory writing guide: the three A7 drafts with the required path labels"):
    withIsolatedDataRoot {
      for (label, ctx) <- List("bot" -> botCtx, "main-root" -> mainRootCtx) do
        val b = buildConditionalBlocks(ctx)
        assert(b.contains(memoryWritingGuideSection), s"$label must receive order 385:\n$b")
        assert(b.contains("当前 Bot 的 Memory.md"), s"$label Memory.md path label")
        assert(b.contains("当前 Bot 的 Soul.md"), s"$label Soul.md path label")
        assert(b.contains("所有 Bot 共享的 User.md"), s"$label User.md path label")
        // A7 draft points (one per memory file)
        assert(b.contains("- 触发场景 → 记忆来源"), s"$label Memory.md case index rule")
        assert(b.contains("绝不写事实、数值、经历、偏好、裁定结论"), s"$label Memory.md ban")
        assert(b.contains("只写这个 Bot 的身份定位"), s"$label Soul.md content scope")
        assert(b.contains("名字不在正文写死"), s"$label Soul.md no hardcoded name")
        assert(b.contains("改前快照到 `~/.stand/memory-backups/<ts>/`"), s"$label Soul.md snapshot")
        assert(b.contains("只写用户的称呼、稳定的背景与沟通/审美偏好"), s"$label User.md scope")
        assert(b.contains("不写工作事件、任务进度、项目状态、事故记录、密钥或一次性请求"), s"$label User.md ban")
      assert(!buildConditionalBlocks(tempCtx).contains(memoryWritingGuideSection), "temp gets no bot memory guide")
      assert(
        !buildConditionalBlocks(delegateCtx).contains(memoryWritingGuideSection),
        "delegate gets no bot memory guide"
      )
    }

  test("order 386 AGENTS.md is a short rule catalog, not memory; only explicit user request allows edits"):
    withIsolatedDataRoot {
      for (label, ctx) <- List(
          "bot" -> botCtx,
          "main-root" -> mainRootCtx,
          "delegate" -> delegateCtx,
          "temp" -> tempCtx
        )
      do
        val b = buildConditionalBlocks(ctx)
        assert(b.contains(agentsDocRuleSection), s"$label must receive order 386:\n$b")
        assert(b.contains("AGENTS.md is a rule catalog, not memory"), s"$label rule header")
        assert(
          b.contains("keep it as a catalog only (short entries pointing to detailed docs)"),
          s"$label long= catalog"
        )
        assert(b.contains("when the content is short, write it directly"), s"$label short= direct")
        assert(b.contains("Only edit AGENTS.md when the user explicitly asks"), s"$label explicit-request only")
        assert(b.contains("Only register rule entries or links"), s"$label register entries/links only")
        assert(b.contains("never write work notes, lessons or task status"), s"$label no work notes")
      // A session that can neither write nor sees AGENTS.md does not receive the section.
      assert(!buildConditionalBlocks(readOnlyCtx).contains(agentsDocRuleSection), "read-only session skips 386")
      // Seeing AGENTS.md alone (injected) also pulls the rule in.
      val reader = PromptContext(availableTools = Set("Read"), agentsMd = Some("# rules"))
      assert(buildConditionalBlocks(reader).contains(agentsDocRuleSection), "AGENTS.md reader receives 386")
    }

  test("registry: orders 384/385/386 exist exactly once; no duplicate orders"):
    withIsolatedDataRoot {
      val orders = PromptSections.all.map(_.order)
      assertEquals(orders.distinct.size, orders.size, s"duplicate orders: $orders")
      List(384, 385, 386).foreach(o => assertEquals(PromptSections.all.count(_.order == o), 1, s"order $o"))
    }

  test("no hardcoded person name in the rendered bot system prefix or root prompt template"):
    withIsolatedDataRoot {
      val banned = "Spi" + "der" // the retired hardcoded display name must not reappear
      val blocks = buildConditionalBlocks(botCtx) + "\n" + buildConditionalBlocks(mainRootCtx)
      assert(!blocks.contains(banned), s"rendered prefix must not hardcode $banned:\n$blocks")
      val tpl = PromptCatalog.Roles.NebulaPromptTemplate
      assert(!tpl.contains(banned), s"NebulaPromptTemplate must not hardcode $banned")
      assert(tpl.contains("{{agent_display_name}}"), "self-reference stays parameterised")
    }

end BotPromptHardRulesSpec
