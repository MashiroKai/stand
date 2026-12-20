package nebflow.llm.providers

import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.llm.{ResolvedThinking, SendMessageParams}
import nebflow.shared.{Defaults, Message, MessageRole, ThinkingKind}

/**
 * #5431 提交 D（2026-12-19，作者追问「max_tokens 现在是不是太少了」）：
 * **输出上限结构性保留量**的表驱动钉版。
 *
 * 不变量：发出去的 wire `max_tokens` 恒有
 *   `max_tokens − budget_tokens ≥ Defaults.OutputReserveTokens (8192)`。
 * 上限（家族帽 / 窗口腿）不够时降的是**思考预算**
 * （`effectiveBudget = min(requested, available − reserve)`），不再靠
 * `budget + 1` 地板凑数（旧 glm + high/max ⇒ max_tokens=32769，思考吃 32768，
 * 正文只剩 1 token = 生产日志 outputTokens=32769 空烧）。
 *
 * 表维：7 个 effort 预算档（off/minimal/low/medium/high/max 引擎钳后 32768/
 * 遗留 65536）× 3 个家族面（无帽 Budget 面 claude-sonnet-5-5 / glm-4.6 家族帽 /
 * glm-5.4 家族帽）× 4 个窗口（无窗口 / 200k 大窗 / 32k 小窗 / 8k 极小窗）。
 * 每条都在真实 `bodyOf` 的 JSON 上读回 `max_tokens` 与 `thinking.budget_tokens`
 * （Budget 面），Toggle 面（glm）读引擎生效预算 `outputBudgetFor`。
 */
class OutputReserveSpec extends FunSuite:

  private val adapter = AnthropicAdapter("http://localhost:0", "k", null)
  private val hi = List(Message(MessageRole.User, Left("hi")))

  private val reserve = Defaults.OutputReserveTokens

  private val tiers: List[(String, Int)] = List(
    "off" -> 0,
    "minimal" -> 1024,
    "low" -> 2048,
    "medium" -> 8192,
    "high" -> 32768,
    "max(engine-clamped)" -> 32768,
    "legacy-65536" -> 65536
  )

  private val families: List[(String, String)] = List(
    "no-family-cap (Budget)" -> "claude-sonnet-5-5",
    "glm-4.6 (family cap)" -> "glm-4.6",
    "glm-5.4 (family cap)" -> "glm-5.4"
  )

  private val windows: List[(String, Option[Int])] = List(
    "no-window" -> None,
    "200k" -> Some(200000),
    "32k" -> Some(32768),
    "8k" -> Some(8192)
  )

  private def thinkingJson(budget: Int): Option[Json] =
    if budget <= 0 then None
    else Some(Json.obj("type" -> "enabled".asJson, "budget_tokens" -> budget.asJson))

  test("#5431-D 保留量常量是 8192 且理由在位（形态钉）"):
    assertEquals(reserve, 8192)

  test("#5431-D 表驱动：各 effort × 有/无家族帽 × 窗口 ⇒ wire 上 max_tokens − budget_tokens ≥ 保留量"):
    val cases = for
      (tier, budget) <- tiers
      (familyLabel, model) <- families
      (windowLabel, cw) <- windows
    yield (tier, familyLabel, windowLabel, model, cw, budget)

    cases.foreach { case (tier, familyLabel, windowLabel, model, cw, budget) =>
      val params = SendMessageParams(
        messages = hi,
        model = model,
        thinking = thinkingJson(budget),
        contextWindow = cw
      )
      val body = adapter.bodyOf(params, streaming = false)
      val ctx = s"tier=$tier family=$familyLabel window=$windowLabel model=$model budget=$budget"
      val maxTokens = body.hcursor
        .downField("max_tokens")
        .as[Int]
        .toOption
        .getOrElse(fail(s"body must carry max_tokens ($ctx): ${body.noSpaces}"))
      val (effectiveBudget, expectedMax) = adapter.outputBudgetFor(params)
      assertEquals(maxTokens, expectedMax, s"wire max_tokens must equal outputBudgetFor ($ctx)")
      assert(maxTokens >= reserve, s"max_tokens too small ($ctx): $maxTokens")

      val wireBudget = body.hcursor.downField("thinking").downField("budget_tokens").as[Int].toOption
      if model.toLowerCase.contains("glm") then
        // glm 族 = Toggle 面：budget_tokens 不上线（端点忽略且不需回传），
        // 但引擎生效预算（决定 max_tokens 的同一 budget 载体）必须满足结构保证。
        assertEquals(wireBudget, None, s"glm Toggle face must not send budget_tokens ($ctx)")
        assert(
          maxTokens - effectiveBudget >= reserve,
          s"wire max_tokens − effective budget must be ≥ $reserve ($ctx): max=$maxTokens budget=$effectiveBudget"
        )
      else if budget <= 0 then
        assertEquals(wireBudget, None, s"thinking off must not send budget_tokens ($ctx)")
        assertEquals(effectiveBudget, 0, s"thinking off => effective budget 0 ($ctx)")
      else
        // Budget 面：降下来的思考预算必须真上 wire（不能只改 max_tokens）。
        assertEquals(
          wireBudget,
          Some(effectiveBudget),
          s"Budget face must emit the effective (possibly lowered) budget_tokens ($ctx)"
        )
        assert(
          maxTokens - wireBudget.get >= reserve,
          s"wire max_tokens − wire budget_tokens must be ≥ $reserve ($ctx): " +
            s"max=$maxTokens budget=${wireBudget.get}"
        )
        assert(effectiveBudget <= budget, s"effective budget never raises the request ($ctx)")
    }

  test("#5431-D Budget 面在家族帽下把 budget_tokens 从 32768 降到 24576（wire 级钉版）"):
    // glm-4.6 显式声明 Budget 类（真实 Anthropic 兼容端点形态）：家族帽 32768。
    val params = SendMessageParams(
      messages = hi,
      model = "glm-4.6",
      thinking = thinkingJson(32768),
      thinkingResolved = Some(ResolvedThinking(ThinkingKind.Budget, enabled = true)),
      contextWindow = None
    )
    val (effectiveBudget, maxTokens) = adapter.outputBudgetFor(params)
    assertEquals(maxTokens, 32768, "glm-4.6 家族帽保持 32768")
    assertEquals(effectiveBudget, 24576, "结构保证把思考预算降到 32768 − 8192")
    val body = adapter.bodyOf(params, streaming = false)
    assertEquals(body.hcursor.downField("max_tokens").as[Int].toOption, Some(32768))
    assertEquals(
      body.hcursor.downField("thinking").downField("budget_tokens").as[Int].toOption,
      Some(24576),
      "wire thinking.budget_tokens must carry the lowered budget (not the 32768 request)"
    )

  test("#5431-D 钳制休眠时保留抬高腿原形：high 思考 + 无帽无窗 ⇒ 160768 / 32768"):
    val params = SendMessageParams(messages = hi, model = "claude-sonnet-5-5", thinking = thinkingJson(32768))
    val (effectiveBudget, maxTokens) = adapter.outputBudgetFor(params)
    assertEquals(effectiveBudget, 32768)
    assertEquals(maxTokens, 160768)
    val body = adapter.bodyOf(params, streaming = false)
    assertEquals(body.hcursor.downField("max_tokens").as[Int].toOption, Some(160768))
    assertEquals(body.hcursor.downField("thinking").downField("budget_tokens").as[Int].toOption, Some(32768))

end OutputReserveSpec
