package nebflow.llm.providers

import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.llm.*
import nebflow.shared.*

/**
 * thinking-config 实施批（2026-10-28/29）——openai 面 effort 档位 spec（设计 §4.2
 * openai 行「reasoning_effort 直发档位（budgetToEffort 边界保留，旧 budget 值仍可
 * 换算）」）。
 *
 *   O1  effort 档位已配（三层解析产出 ResolvedThinking.effort）⇒ 直发该档位，
 *       三档面 medium→high 客户端映射（EffortWire.threeTier 单点）。
 *   O2  effort 未配 ⇒ 旧 budget 换算保留（budgetToEffort 边界不动：≤2048 low /
 *       ≤8192 medium / ≤32768 high / >32768 xhigh）——旧单旋钮值行为零变化。
 *   O3  glm 模型（openai 面）仍走 GLM 原生 thinking:{type:enabled}，effort 不上
 *       reasoning_effort（原生面专用参数形态不变）。
 *   O4  kimi 内置搜索互斥强制 disabled 不变（bodyWithSearchThinking 原语义）。
 *
 * 变异验红：thinkingBody 忽略 resolved.effort → O1 红；threeTier 丢映射 → O1b 红。
 */
class OpenAiThinkingEffortSpec extends FunSuite:

  private val thinkingEnabled: Option[Json] =
    Some(Json.obj("type" -> "enabled".asJson, "budget_tokens" -> 32000.asJson))

  private def adapter(): OpenAiAdapter = OpenAiAdapter("http://localhost:0", "k", null)

  private def body(
    model: String,
    thinking: Option[Json],
    resolved: Option[ResolvedThinking],
    search: Option[ProviderSearchKind] = None
  ): Json =
    adapter().bodyWithSearchThinking(Json.obj(), model, thinking, search, resolved)

  test("explicit provider model and tier allowlist enables only that effort") {
    val adapter = OpenAiAdapter(
      "http://localhost:0",
      "k",
      null,
      effortAllowlist = Some(Map("http://localhost:0/chat/completions" -> Map("m" -> List(ThinkingEffort.Max))))
    )
    val resolved = Some(ResolvedThinking(ThinkingKind.Budget, enabled = true, Some(ThinkingEffort.Max)))
    assertEquals(
      adapter
        .bodyWithSearchThinking(Json.obj(), "m", thinkingEnabled, None, resolved)
        .hcursor
        .get[String]("reasoning_effort")
        .toOption,
      Some("max")
    )
    assertEquals(
      adapter
        .bodyWithSearchThinking(Json.obj(), "other", thinkingEnabled, None, resolved)
        .hcursor
        .downField("reasoning_effort")
        .focus,
      None
    )
  }

  test("unknown endpoint never sends effort even with an explicit tier or legacy budget") {
    val explicit = body(
      "unknown-model",
      thinkingEnabled,
      Some(ResolvedThinking(ThinkingKind.Budget, enabled = true, Some(ThinkingEffort.Max)))
    )
    assertEquals(explicit.hcursor.downField("reasoning_effort").focus, None)
    assertEquals(body("unknown-model", thinkingEnabled, None).hcursor.downField("reasoning_effort").focus, None)
  }

  test("O1: unknown endpoint omits configured effort") {
    val b = body(
      "deepseek/deepseek-v4.1-flash",
      thinkingEnabled,
      Some(ResolvedThinking(ThinkingKind.EffortAnthropic, enabled = true, Some(ThinkingEffort.Low)))
    )
    assertEquals(b.hcursor.downField("reasoning_effort").as[String].toOption, None)
  }

  test("O1b: unknown endpoint omits medium despite legacy conversion helpers") {
    val b = body(
      "deepseek/deepseek-v4.1-flash",
      thinkingEnabled,
      Some(ResolvedThinking(ThinkingKind.EffortAnthropic, enabled = true, Some(ThinkingEffort.Medium)))
    )
    assertEquals(b.hcursor.downField("reasoning_effort").as[String].toOption, None)
    assertEquals(EffortWire.threeTier(ThinkingEffort.Medium), "high")
    assertEquals(EffortWire.threeTier(ThinkingEffort.Max), "max")
    assertEquals(EffortWire.threeTier(ThinkingEffort.Low), "low")
    assertEquals(EffortWire.threeTier(ThinkingEffort.High), "high")
    assertEquals(EffortWire.threeTier(ThinkingEffort.Minimal), "low")
    assertEquals(EffortWire.openAi(ThinkingEffort.Minimal), "minimal")
    assertEquals(EffortWire.openAi(ThinkingEffort.Medium), "medium")
    assertEquals(EffortWire.openAi(ThinkingEffort.High), "high")
    assertEquals(EffortWire.openAi(ThinkingEffort.Max), "max")
  }

  test("O2: unknown endpoint omits effort derived from legacy budget") {
    val high = body("deepseek/deepseek-v4.1-flash", thinkingEnabled, None)
    assertEquals(
      high.hcursor.downField("reasoning_effort").as[String].toOption,
      None,
      "unverified endpoint omits legacy derived effort"
    )
    val mediumBudget = body(
      "deepseek/deepseek-v4.1-flash",
      Some(Json.obj("type" -> "enabled".asJson, "budget_tokens" -> 8192.asJson)),
      None
    )
    assertEquals(
      mediumBudget.hcursor.downField("reasoning_effort").as[String].toOption,
      None,
      "unverified endpoint omits legacy derived effort"
    )
  }

  test("O3: glm on the openai face keeps the native thinking shape (no reasoning_effort)") {
    val b = body(
      "glm-5.3-flash",
      thinkingEnabled,
      Some(ResolvedThinking(ThinkingKind.Toggle, enabled = true, Some(ThinkingEffort.Max)))
    )
    assertEquals(b.hcursor.downField("thinking").focus, Some(Json.obj("type" -> "enabled".asJson)))
    assertEquals(b.hcursor.downField("reasoning_effort").focus, None)
  }

  test("O4: kimi builtin search still forces thinking disabled (interplay unchanged)") {
    val b = body("kimi-k2-search", thinkingEnabled, None, Some(ProviderSearchKind.KimiBuiltinWebSearch))
    assertEquals(b.hcursor.downField("thinking").focus, Some(Json.obj("type" -> "disabled".asJson)))
  }

  test("O5: off (Some(Json.Null)) → empty fragment (no reasoning_effort)") {
    val b = body("deepseek/deepseek-v4.1-flash", Some(Json.Null), Some(ResolvedThinking(ThinkingKind.EffortAnthropic)))
    assertEquals(b, Json.obj())
  }

  // ── 阶段 2 批（2026-12-14）：内置端点能力表驱动的线上形态（136 次端点实测）──
  // 键 = 完整请求 URL（adapter endpoint = base + /chat/completions）；off 真关态 =
  // reasoning_effort:"none"（可关模型实测归零）；不可关模型不发任何关态键（口径 A）。

  private val irical = OpenAiAdapter("https://sub.lrical.com/v1", "k", null)

  private val customGatewayCaps: Option[Map[String, EndpointThinkingCap]] = Some(
    Map(
      "deepseek-flash" -> EndpointThinkingCap(
        canOff = true,
        offWire = Some(Json.obj("reasoning_effort" -> "none".asJson)),
        offNote = Some("实测思考归零"),
        knob = Some("reasoning_effort"),
        tiers = Some(
          List(
            ThinkingEffort.Minimal,
            ThinkingEffort.Low,
            ThinkingEffort.Medium,
            ThinkingEffort.High,
            ThinkingEffort.Max
          )
            .map(e => e -> TierSend(e))
            .toMap
        ),
        note = Some("六档全收原生；关同样归零")
      ),
      "glm-5.3-flash" -> EndpointThinkingCap(
        canOff = false,
        offNote = Some("不可关 — disabled / none 均 400"),
        knob = Some("reasoning_effort"),
        tiers = Some(
          List(
            ThinkingEffort.Minimal,
            ThinkingEffort.Low,
            ThinkingEffort.Medium,
            ThinkingEffort.High,
            ThinkingEffort.Max
          )
            .map(e => e -> TierSend(e))
            .toMap
        ),
        note = Some("实发 reasoning_effort + thinking:{type:enabled} 并发")
      )
    )
  )
  // provider 级 thinkingCaps 显式覆盖（原内置表实测网关条目移至 provider 配置）
  private val utsc = OpenAiAdapter("http://localhost:0", "k", null, thinkingCaps = customGatewayCaps)
  private val iricalGemini = OpenAiAdapter("https://sub.lrical.com", "k", null)

  private def resolved(e: ThinkingEffort): Option[ResolvedThinking] =
    Some(ResolvedThinking(ThinkingKind.Toggle, enabled = true, Some(e)))

  test("T1: deepseek-flash @ Irical — minimal/medium 400 tiers auto-map, off truly zeros") {
    val minimal = irical.bodyWithSearchThinking(
      Json.obj(),
      "deepseek-flash",
      thinkingEnabled,
      None,
      resolved(ThinkingEffort.Minimal)
    )
    assertEquals(minimal.hcursor.get[String]("reasoning_effort").toOption, Some("low"), "endpoint 400s minimal → low")
    val medium = irical.bodyWithSearchThinking(
      Json.obj(),
      "deepseek-flash",
      thinkingEnabled,
      None,
      resolved(ThinkingEffort.Medium)
    )
    assertEquals(medium.hcursor.get[String]("reasoning_effort").toOption, Some("high"), "endpoint 400s medium → high")
    val low =
      irical.bodyWithSearchThinking(Json.obj(), "deepseek-flash", thinkingEnabled, None, resolved(ThinkingEffort.Low))
    assertEquals(low.hcursor.get[String]("reasoning_effort").toOption, Some("low"))
    val high =
      irical.bodyWithSearchThinking(Json.obj(), "deepseek-flash", thinkingEnabled, None, resolved(ThinkingEffort.High))
    assertEquals(high.hcursor.get[String]("reasoning_effort").toOption, Some("high"))
    val max =
      irical.bodyWithSearchThinking(Json.obj(), "deepseek-flash", thinkingEnabled, None, resolved(ThinkingEffort.Max))
    assertEquals(max.hcursor.get[String]("reasoning_effort").toOption, Some("max"))
    val off = irical.bodyWithSearchThinking(
      Json.obj(),
      "deepseek-flash",
      Some(Json.Null),
      None,
      Some(ResolvedThinking(ThinkingKind.Toggle))
    )
    assertEquals(
      off.hcursor.get[String]("reasoning_effort").toOption,
      Some("none"),
      "offable model sends the real off-wire (measured zero)"
    )
  }

  test("T2: deepseek-flash @ UTSC — same model, different gateway: native ladder + real off") {
    val minimal =
      utsc.bodyWithSearchThinking(Json.obj(), "deepseek-flash", thinkingEnabled, None, resolved(ThinkingEffort.Minimal))
    assertEquals(
      minimal.hcursor.get[String]("reasoning_effort").toOption,
      Some("minimal"),
      "UTSC accepts all six tiers natively"
    )
    val max =
      utsc.bodyWithSearchThinking(Json.obj(), "deepseek-flash", thinkingEnabled, None, resolved(ThinkingEffort.Max))
    assertEquals(max.hcursor.get[String]("reasoning_effort").toOption, Some("max"))
    val off = utsc.bodyWithSearchThinking(
      Json.obj(),
      "deepseek-flash",
      Some(Json.Null),
      None,
      Some(ResolvedThinking(ThinkingKind.Toggle))
    )
    assertEquals(off.hcursor.get[String]("reasoning_effort").toOption, Some("none"))
  }

  test("T3: glm-5.3-flash @ UTSC — knob + thinking:enabled 并发; off sends NOTHING (口径 A)") {
    val low =
      utsc.bodyWithSearchThinking(Json.obj(), "glm-5.3-flash", thinkingEnabled, None, resolved(ThinkingEffort.Low))
    assertEquals(low.hcursor.get[String]("reasoning_effort").toOption, Some("low"))
    assertEquals(
      low.hcursor.downField("thinking").downField("type").as[String].toOption,
      Some("enabled"),
      "glm keeps the native toggle alongside the knob"
    )
    val off = utsc.bodyWithSearchThinking(
      Json.obj(),
      "glm-5.3-flash",
      Some(Json.Null),
      None,
      Some(ResolvedThinking(ThinkingKind.Toggle))
    )
    assertEquals(off, Json.obj(), "non-offable model: no off-wire keys at all — disabled/none are 400 here")
    val disabledCarrier = utsc.bodyWithSearchThinking(
      Json.obj(),
      "glm-5.3-flash",
      Some(Json.obj("type" -> "disabled".asJson)),
      None,
      Some(ResolvedThinking(ThinkingKind.Toggle, enabled = false))
    )
    assertEquals(disabledCarrier, Json.obj(), "layer-off carrier also sends nothing")
  }

  test("T4: gemini-4-neon @ IricalGemini — soft knob only; off sends NOTHING") {
    val max = iricalGemini.bodyWithSearchThinking(
      Json.obj(),
      "gemini-4-neon",
      thinkingEnabled,
      None,
      resolved(ThinkingEffort.Max)
    )
    assertEquals(max.hcursor.get[String]("reasoning_effort").toOption, Some("max"))
    val off = iricalGemini.bodyWithSearchThinking(
      Json.obj(),
      "gemini-4-neon",
      Some(Json.Null),
      None,
      Some(ResolvedThinking(ThinkingKind.Toggle))
    )
    assertEquals(off, Json.obj(), "none only compresses to ~60% — no off-wire is sent")
  }

  test("T5: gpt-6-luna @ Irical — minimal 400s → low; off → reasoning_effort:none") {
    val minimal =
      irical.bodyWithSearchThinking(Json.obj(), "gpt-6-luna", thinkingEnabled, None, resolved(ThinkingEffort.Minimal))
    assertEquals(minimal.hcursor.get[String]("reasoning_effort").toOption, Some("low"))
    val off = irical.bodyWithSearchThinking(
      Json.obj(),
      "gpt-6-luna",
      Some(Json.Null),
      None,
      Some(ResolvedThinking(ThinkingKind.Toggle))
    )
    assertEquals(off.hcursor.get[String]("reasoning_effort").toOption, Some("none"))
  }

  test("T6: unverified entry (claude-sonnet-5-5 on a matching face) sends no new keys") {
    val b = irical.bodyWithSearchThinking(
      Json.obj(),
      "claude-sonnet-5-5",
      thinkingEnabled,
      None,
      resolved(ThinkingEffort.High)
    )
    assertEquals(b.hcursor.downField("reasoning_effort").focus, None, "no table entry for this model on this face")
  }

  test("T7: hasReasoningContent recognizes the deepseek non-stream `reasoning` field") {
    val reasoningOnly = Json.obj(
      "choices" -> Json.arr(
        Json.obj("message" -> Json.obj("content" -> "".asJson, "reasoning" -> "thought hard".asJson))
      )
    )
    assertEquals(adapter().hasReasoningContent(reasoningOnly), true, "pure-thinking rounds are NOT empty responses")
    val empty = Json.obj("choices" -> Json.arr(Json.obj("message" -> Json.obj("content" -> "".asJson))))
    assertEquals(adapter().hasReasoningContent(empty), false)
  }
end OpenAiThinkingEffortSpec
