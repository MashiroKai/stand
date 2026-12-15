package nebflow.agent

import nebflow.agent.PromptSections.*
import nebflow.shared.PathUtil

class PromptSectionsEventTaskGuideSpec extends munit.FunSuite:

  private val guideMarker = "## 自动任务使用指引（Schedule）"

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
      assert(blocks.contains("每 30 分钟复查"), blocks)
      assert(blocks.indexOf("转交任务回报义务") < blocks.indexOf(guideMarker), "order 373 follows bot handoff (372)")
    }

  test("bot session WITHOUT Schedule tool does not receive the guide (mechanical binding)"):
    withIsolatedDataRoot {
      val blocks = buildConditionalBlocks(
        PromptContext(isBotSession = true, availableTools = Set("AskUserQuestion", "Card"))
      )
      assert(!blocks.contains(guideMarker), blocks)
      assert(!blocks.contains("自动任务使用指引"), blocks)
      assert(blocks.contains("转交任务回报义务"), "bot handoff section unchanged")
    }

  test("temp and non-bot sessions do not receive the guide even with Schedule available"):
    withIsolatedDataRoot {
      val cases = List(
        "temp" -> PromptContext(isTempSession = true, availableTools = Set("Schedule")),
        "root" -> PromptContext(isRootAgent = true, availableTools = Set("Schedule")),
        "standalone" -> PromptContext(availableTools = Set("Schedule", "AskUserQuestion"))
      )
      for (label, ctx) <- cases do
        val blocks = buildConditionalBlocks(ctx)
        assert(!blocks.contains(guideMarker), s"$label must not receive the guide: $blocks")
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
        PromptContext(isRootAgent = true, availableTools = Set("Schedule", "AskUserQuestion")),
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
    }
