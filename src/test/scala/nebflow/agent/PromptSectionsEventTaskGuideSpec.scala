package nebflow.agent

import nebflow.agent.PromptSections.*
import nebflow.shared.PathUtil

class PromptSectionsEventTaskGuideSpec extends munit.FunSuite:

  private val guideMarker = "## 自动任务使用指引（Schedule）"

  // 2026-12-19 新增 bullet（agent 自己在等外部状态：Task 台账 + 条件触发，不 sleep 轮询 / 不只口头说等着）。
  private val selfWaitBullet =
    "- **自己要等外部状态时也一样**：设备上线、链路恢复、分支有新提交、节点跑完这类事，不用等作者开口——要追的事记 Task（`nextAction` 写触发后做什么），要等的状态建条件触发（`condition` 填探针、`content` 写任务号），触发后自动回来续做；不要 sleep 轮询，也不要只回一句「等着」；状态已被别人解决就及时取消那条探测。"

  // M1b 硬规则（D-029 延后事项必须建任务记账 / D-030 手机端与桌面端长期任务必须自动追踪）。
  private val deferredBookkeepingBullet =
    "- **延后事项必须建任务记账**：自己排的「之后再做」「下次再看」「等 X 之后」事项，一律建事件驱动任务（`Schedule` + `condition`）记账，不许只写台账文字或靠记忆（D-029）。"

  private val longTermTrackingBullet =
    "- **长期任务必须自动追踪**：手机端与桌面端应用的长期任务必须用自动任务长期追踪（定期或按条件复查直到收口），不要只写台账文字或靠记忆（D-030）。"

  private def withIsolatedDataRoot[A](body: => A): A =
    val prevRoot = PathUtil.dataRoot
    val tempRoot = os.pwd / "target" / "test-event-task-guide-isolation"
    try
      os.remove.all(tempRoot)
      os.makeDir.all(tempRoot)
      PathUtil.setDataRoot(tempRoot)
      body
    finally
      PathUtil.setDataRoot(prevRoot)
      os.remove.all(tempRoot)

  test("bot session with Schedule tool receives the guide (order 373)"):
    withIsolatedDataRoot {
      val blocks = buildConditionalBlocks(
        PromptContext(isBotSession = true, availableTools = Set("Schedule", "AskUserQuestion", "Card"))
      )
      assert(blocks.contains(guideMarker), blocks)
      assert(blocks.contains("action=\"list\""), blocks)
      assert(blocks.contains("git-tip:<repo>[#<branch>]"), blocks)
      assert(blocks.contains("task-terminal:<project>:<nodeId>"), blocks)
      assert(blocks.contains("task-ledger:<taskId>:status=<open|completed|closed>"), blocks)
      assert(blocks.contains("device-online:<deviceId|name>"), blocks)
      assert(blocks.contains("probe:<template> [args...] [--timeout 秒]"), blocks)
      assert(blocks.contains("stand probe list"), blocks)
      assert(blocks.contains("边沿触发"), blocks)
      assert(blocks.contains("每 60 秒复查"), blocks)
      assert(blocks.contains("停机期间发生"), blocks)
      assert(blocks.contains(selfWaitBullet), s"self-wait bullet verbatim: $blocks")
      assert(blocks.contains(deferredBookkeepingBullet), s"D-029 bullet verbatim: $blocks")
      assert(blocks.contains(longTermTrackingBullet), s"D-030 bullet verbatim: $blocks")
      assert(blocks.indexOf("转交任务回报义务") < blocks.indexOf(guideMarker), "order 373 follows bot handoff (372)")
    }

  test("bot session WITHOUT Schedule tool does not receive the guide (mechanical binding)"):
    withIsolatedDataRoot {
      val blocks = buildConditionalBlocks(
        PromptContext(isBotSession = true, availableTools = Set("AskUserQuestion", "Card"))
      )
      assert(!blocks.contains(guideMarker), blocks)
      assert(!blocks.contains("自动任务使用指引"), blocks)
      assert(!blocks.contains("自己要等外部状态时也一样"), blocks)
      assert(blocks.contains("转交任务回报义务"), "bot handoff section unchanged")
    }

  test("temp and non-bot sessions do not receive the guide even with Schedule available"):
    withIsolatedDataRoot {
      val cases = List(
        "temp" -> PromptContext(isTempSession = true, availableTools = Set("Schedule")),
        "root" -> PromptContext(isMainBot = true, availableTools = Set("Schedule")),
        "standalone" -> PromptContext(availableTools = Set("Schedule", "AskUserQuestion"))
      )
      for (label, ctx) <- cases do
        val blocks = buildConditionalBlocks(ctx)
        assert(!blocks.contains(guideMarker), s"$label must not receive the guide: $blocks")
        assert(!blocks.contains("自己要等外部状态时也一样"), s"$label must not receive the self-wait bullet: $blocks")
        val includedOrders = PromptSections.all.filter(_.shouldInclude(ctx)).map(_.order)
        assert(!includedOrders.contains(373), s"$label must not include order 373: $includedOrders")
    }

  test("registry has exactly one order-373 section and no duplicate orders"):
    withIsolatedDataRoot {
      val sections = PromptSections.all
      assertEquals(sections.count(_.order == 373), 1, "exactly one order-373 section")
      val orders = sections.map(_.order)
      assertEquals(orders.distinct.size, orders.size, s"order values must be unique: $orders")
      val guide = sections.find(_.order == 373).get
      assert(guide.shouldInclude(PromptContext(isBotSession = true, availableTools = Set("Schedule"))))
      assert(!guide.shouldInclude(PromptContext(isBotSession = true, availableTools = Set("Read"))))
      assert(!guide.shouldInclude(PromptContext(isBotSession = false, availableTools = Set("Schedule"))))
      assert(
        !guide.shouldInclude(PromptContext(isBotSession = true, isTempSession = true, availableTools = Set("Schedule")))
      )
    }

  test("no-Schedule sessions stay byte-identical to the pre-change registry (prefix-cache zero disturbance)"):
    withIsolatedDataRoot {
      val cases = List(
        PromptContext(),
        PromptContext(isMainBot = true, availableTools = Set("Schedule", "AskUserQuestion")),
        PromptContext(isTempSession = true, availableTools = Set("Schedule")),
        PromptContext(isBotSession = true, availableTools = Set("AskUserQuestion", "Card")),
        PromptContext(availableTools = Set("Schedule", "Read", "Bash"))
      )
      for ctx <- cases do
        val current = buildConditionalBlocks(ctx)
        val preChange = PromptSections.all
          .filterNot(_.order == 373)
          .filter(_.shouldInclude(ctx))
          .sortBy(_.order)
          .map(_.render(ctx))
          .filter(_.nonEmpty)
          .mkString("\n\n")
        assertEquals(current, preChange, "order-373 must not alter any prompt without Schedule+bot")
        assert(!current.contains(guideMarker), current)
        assert(!current.contains("自己要等外部状态时也一样"), current)
    }
