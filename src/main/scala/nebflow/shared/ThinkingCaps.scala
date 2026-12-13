package nebflow.shared

import io.circe.syntax.*
import io.circe.{Decoder, DecodingFailure, Encoder, HCursor, Json}

/**
 * 端点思考能力表（thinking-mode-gap 阶段 2 批，2026-12-14）。
 *
 * 数据基线 = 136 次端点实测（2026-12-13，probe.js 复刻引擎 URL/头，密钥不出进程；
 * 证据 `brain/evidence/thinking-mode-gap__20261213_210507.md`）。表按**实际请求地址**
 * （规范化后，双斜杠折叠）+ 模型 id 记录：off 的线上形态、各档的线上值（含端点
 * 400 档的自动映射）、是否可关——界面「如实标注」与 adapter「真发什么」共用这一份。
 *
 * 语义裁定（作者拍板 2026-12-14）：
 *   - 口径 A：**不可关模型不发关态**（off ⇒ 不发任何关态键，UI 禁用「关」并说明
 *     原因）；可关模型 off 发真关态（实测归零）。
 *   - 端点 400 的档位自动映射（如 Irical 的 minimal→low、medium→high）并发非静默提示。
 *   - 未验证端点（claude-sonnet-5-5 @ IricalClaude 通道 502）⇒ 不发关态与档位键，
 *     通道恢复后复测回填。
 *
 * 铁律（延续 2026-10-29 作者令）：本表是引擎内部的**如实标注/映射数据**，不是
 * 「按模型配思考」的用户配置面——用户配置面只有角色（全局槽 / Bot / 临时会话）。
 * `stand.json` 可经 `llm.providers.<id>.thinkingCaps`（键 = 模型 id）覆盖单条，
 * 显式配置永远赢。
 */

/** 单档实发：wire 档位（映射后）+ 映射标记 + 实测备注（UI 如实标注用）。 */
final case class TierSend(
  wire: ThinkingEffort,
  mapped: Boolean = false,
  note: Option[String] = None
)

/** 单个 (端点,模型) 的思考能力记录。 */
final case class EndpointThinkingCap(
  /** 端点/模型是否可关（选「关」时发真关态；false = 不发关态键，UI 禁用「关」）。 */
  canOff: Boolean = false,
  /** 关态实发键值（如 `{"reasoning_effort":"none"}`）；不可关 = None。 */
  offWire: Option[Json] = None,
  /** 关态如实标注（不可关原因 / 可关实测效果）。 */
  offNote: Option[String] = None,
  /** 档位旋钮（wire 键名）：`reasoning_effort` / `output_config.effort`。 */
  knob: Option[String] = None,
  /** 产品档位 → 实发（含端点 400 档自动映射）。 */
  tiers: Option[Map[ThinkingEffort, TierSend]] = None,
  /** 通道未验证（如 502）⇒ 不发关态与档位键，复测后回填。 */
  unverified: Boolean = false,
  /** 端点能力备注（UI 展示）。 */
  note: Option[String] = None
):

  /** 本档实发（映射后）；无 tiers 表 = 原样直发（None = 本请求不产档位键）。 */
  def tierSend(effort: ThinkingEffort): Option[TierSend] =
    tiers.flatMap(_.get(effort)).orElse {
      if tiers.isEmpty then Some(TierSend(effort)) else None
    }

end EndpointThinkingCap

object EndpointThinkingCap:

  /** 档位键集合（覆盖面校验用）。 */
  private val tierKeys = Set("minimal", "low", "medium", "high", "max")

  given Encoder[EndpointThinkingCap] = Encoder.instance { c =>
    val tiersJson = c.tiers.map { ts =>
      Json.obj(ts.toList.map { case (e, t) =>
        e.wireName -> Json
          .obj(
            "wire" -> t.wire.wireName.asJson,
            "mapped" -> t.mapped.asJson
          )
          .deepMerge(t.note.map(n => Json.obj("note" -> n.asJson)).getOrElse(Json.obj()))
      }*)
    }
    Json
      .obj(
        "canOff" -> c.canOff.asJson,
        "unverified" -> c.unverified.asJson
      )
      .deepMerge(c.offWire.map(w => Json.obj("offWire" -> w)).getOrElse(Json.obj()))
      .deepMerge(c.offNote.map(n => Json.obj("offNote" -> n.asJson)).getOrElse(Json.obj()))
      .deepMerge(c.knob.map(k => Json.obj("knob" -> k.asJson)).getOrElse(Json.obj()))
      .deepMerge(tiersJson.map(t => Json.obj("tiers" -> t)).getOrElse(Json.obj()))
      .deepMerge(c.note.map(n => Json.obj("note" -> n.asJson)).getOrElse(Json.obj()))
  }

  /** 宽容 decoder：缺省字段回落安全缺省；tiers 值收 `"low"` 或 `{"wire":"low"}` 两形态。 */
  given Decoder[EndpointThinkingCap] = Decoder.instance { c =>
    for
      canOff <- c.downField("canOff").as[Option[Boolean]].map(_.getOrElse(false))
      offWire <- c.downField("offWire").as[Option[Json]]
      offNote <- c.downField("offNote").as[Option[String]]
      knob <- c.downField("knob").as[Option[String]]
      tiers <- c.downField("tiers").as[Option[Map[String, Json]]]
      unverified <- c.downField("unverified").as[Option[Boolean]].map(_.getOrElse(false))
      note <- c.downField("note").as[Option[String]]
      tierMap <- (tiers match
        case None => Right(None): Either[String, Option[Map[ThinkingEffort, TierSend]]]
        case Some(raw) =>
          raw.toList
            .foldLeft[Either[String, List[(ThinkingEffort, TierSend)]]](Right(Nil)) { case (acc, (k, v)) =>
              if !tierKeys.contains(k) then Left(s"unknown tier key: $k")
              else
                for
                  list <- acc
                  // 两形态：`"low"`（直发档）或 `{"wire":"low","mapped":true,...}`。
                  tier <- v
                    .as[ThinkingEffort]
                    .toOption
                    .orElse(v.hcursor.downField("wire").as[ThinkingEffort].toOption)
                    .toRight(s"invalid tier value for $k")
                  send <- v.hcursor.downField("wire").as[Option[ThinkingEffort]] match
                    case Right(Some(w)) =>
                      Right(
                        TierSend(
                          w,
                          v.hcursor.downField("mapped").as[Option[Boolean]].toOption.flatten.getOrElse(false),
                          v.hcursor.downField("note").as[Option[String]].toOption.flatten
                        )
                      )
                    case _ => Right(TierSend(tier))
                yield list :+ (tier -> send)
            }
            .map(l => Some(l.toMap))
      ).left.map(msg => DecodingFailure(msg, c.history))
    yield EndpointThinkingCap(canOff, offWire, offNote, knob, tierMap, unverified, note)
  }

end EndpointThinkingCap

object ThinkingCaps:

  /**
   * 端点键规范化：折叠路径段里的重复斜杠（引擎 adapter 拼 endpoint 前已剥尾斜杠，
   * 手配的 effortAllowlist 键「`/v1//chat/completions` 双斜杠陷阱」由本规范化消除）。
   * 协议头 `://` 不受影响。
   */
  def normalizeEndpoint(endpoint: String): String =
    val stripped = Option(endpoint).getOrElse("").trim
    val schemeIdx = stripped.indexOf("://")
    if schemeIdx < 0 then stripped.replaceAll("/{2,}", "/")
    else
      val head = stripped.substring(0, schemeIdx + 3)
      head + stripped.substring(schemeIdx + 3).replaceAll("/{2,}", "/")

  // ── 内置表（136 次端点实测，2026-12-13；只录实测过的 (端点,模型) 对）──────────

  private def native(
    efforts: List[ThinkingEffort],
    note: Option[String] = None
  ): Option[Map[ThinkingEffort, TierSend]] =
    Some(efforts.map(e => e -> TierSend(e, mapped = false, note)).toMap)

  private val allTiers = List(
    ThinkingEffort.Minimal,
    ThinkingEffort.Low,
    ThinkingEffort.Medium,
    ThinkingEffort.High,
    ThinkingEffort.Max
  )

  /** 端点 400 档自动映射表（Irical 面实测：minimal/medium 400，官方值域 low/high/xhigh/max）。 */
  private val iricalMapped: Option[Map[ThinkingEffort, TierSend]] = Some(
    Map(
      ThinkingEffort.Minimal -> TierSend(ThinkingEffort.Low, mapped = true),
      ThinkingEffort.Low -> TierSend(ThinkingEffort.Low),
      ThinkingEffort.Medium -> TierSend(ThinkingEffort.High, mapped = true),
      ThinkingEffort.High -> TierSend(ThinkingEffort.High),
      ThinkingEffort.Max -> TierSend(ThinkingEffort.Max)
    )
  )

  /** 不可关模型 minimal/low 档实测「显著变短」备注（glm 系 soft-knob）。 */
  private val coolNote = Some("实测显著低于端点默认档（思考块大幅变短）")

  private val builtIn: Map[String, Map[String, EndpointThinkingCap]] = Map(
    // deepseek-flash @ Irical（openai 面）：关真归零；minimal/medium 400 ⇒ 自动映射。
    "https://sub.lrical.com/v1/chat/completions" -> Map(
      "deepseek-flash" -> EndpointThinkingCap(
        canOff = true,
        offWire = Some(Json.obj("reasoning_effort" -> "none".asJson)),
        offNote = Some("实测思考归零"),
        knob = Some("reasoning_effort"),
        tiers = iricalMapped,
        note = Some("端点 400 值域 low/high/xhigh/max/整数[1,100]；思考回读字段是 reasoning")
      ),
      // gpt-6-luna @ IricalGpt（同一网关地址）：关真归零；minimal 400 ⇒ low；不认 thinking 开关。
      "gpt-6-luna" -> EndpointThinkingCap(
        canOff = true,
        offWire = Some(Json.obj("reasoning_effort" -> "none".asJson)),
        offNote = Some("实测思考归零"),
        knob = Some("reasoning_effort"),
        tiers = Some(
          Map(
            ThinkingEffort.Minimal -> TierSend(ThinkingEffort.Low, mapped = true),
            ThinkingEffort.Low -> TierSend(ThinkingEffort.Low),
            ThinkingEffort.Medium -> TierSend(ThinkingEffort.Medium),
            ThinkingEffort.High -> TierSend(ThinkingEffort.High),
            ThinkingEffort.Max -> TierSend(ThinkingEffort.Max)
          )
        ),
        note = Some("端点值域 none/low/medium/high/xhigh/max；thinking 开关键无效")
      )
    ),
    // deepseek-flash @ UTSC（LiteLLM）：六档全收原生，关归零——同一模型换网关值域不同。
    "https://api.llm.ustc.edu.cn/v1/chat/completions" -> Map(
      "deepseek-flash" -> EndpointThinkingCap(
        canOff = true,
        offWire = Some(Json.obj("reasoning_effort" -> "none".asJson)),
        offNote = Some("实测思考归零"),
        knob = Some("reasoning_effort"),
        tiers = native(allTiers),
        note = Some("同一模型换网关值域不同：六档全收原生；关同样归零")
      ),
      // glm-5.3-flash @ UTSC（openai 面）：不可关（disabled/none 均 400）；档位与
      // thinking:{type:enabled} 并发被接受；不带档位的 enabled = 端点默认档（高于 high）。
      "glm-5.3-flash" -> EndpointThinkingCap(
        canOff = false,
        offNote = Some("不可关 — disabled / none 均 400"),
        knob = Some("reasoning_effort"),
        tiers = native(allTiers, coolNote),
        note = Some("实发 reasoning_effort + thinking:{type:enabled} 并发；不带档位的 enabled 等于端点默认档，显著高于 high")
      )
    ),
    // gemini-4-neon @ IricalGemini：软旋钮不可关（none 仅压至约 6 成）；其余键全被忽略。
    "https://sub.lrical.com/chat/completions" -> Map(
      "gemini-4-neon" -> EndpointThinkingCap(
        canOff = false,
        offNote = Some("不可关 — none 仅压至约 6 成，端点默认恒思考"),
        knob = Some("reasoning_effort"),
        tiers = Some(allTiers.map {
          case ThinkingEffort.Max => ThinkingEffort.Max -> TierSend(ThinkingEffort.Max, note = Some("≈端点默认 2.3×"))
          case e => e -> TierSend(e)
        }.toMap),
        note = Some("reasoning_effort 为软旋钮；thinking / google.* / reasoning:* 各键全部落噪声带被忽略")
      )
    ),
    // glm @ zhipu（anthropic 面）：output_config.effort + thinking:{type:enabled} 并发；
    // 顶层 reasoning_effort 与 budget_tokens 被忽略；disabled 仍思考（仅变短）⇒ 不发关态。
    "https://open.bigmodel.cn/api/anthropic/v1/messages" -> Map(
      "glm-5.4" -> EndpointThinkingCap(
        canOff = false,
        offNote = Some("不可关 — thinking:disabled 仍思考（仅变短），不发关态"),
        knob = Some("output_config.effort"),
        tiers = native(allTiers, coolNote),
        note = Some("实发 output_config.effort + thinking:{type:enabled} 并发；顶层 reasoning_effort 与 budget_tokens 被忽略")
      ),
      "glm-5.3-flash" -> EndpointThinkingCap(
        canOff = false,
        offNote = Some("不可关 — thinking:disabled 仍思考（仅变短，同 glm-5.4）"),
        knob = Some("output_config.effort"),
        tiers = native(allTiers, coolNote),
        note = Some("实发 output_config.effort + thinking:{type:enabled} 并发（实测 base 2013 / oc_low 116 / th_disabled 252）")
      )
    ),
    // claude-sonnet-5-5 @ IricalClaude：通道 502 未验证 ⇒ 不发关态与档位键，复测后回填。
    "https://sub.lrical.com/v1/messages" -> Map(
      "claude-sonnet-5-5" -> EndpointThinkingCap(
        canOff = false,
        offNote = Some("通道 502 未验证 — 暂不发关态与档位键，复测后回填"),
        knob = Some("output_config.effort"),
        tiers = native(allTiers),
        unverified = true,
        note = Some("11 个请求全部 502（含基线），预算阶梯未验证")
      )
    )
  )

  /**
   * 查找 (端点,模型) 的能力：provider 级显式覆盖（`thinkingCaps`，键 = 模型 id）
   * > 内置实测表。查无 = None（adapter 回落旧行为：不发新键）。模型键大小写不敏感。
   */
  def find(
    endpoint: String,
    model: String,
    providerCaps: Option[Map[String, EndpointThinkingCap]] = None
  ): Option[EndpointThinkingCap] =
    val key = normalizeEndpoint(endpoint)
    val m = model.toLowerCase
    providerCaps
      .flatMap(caps => caps.get(model).orElse(caps.get(m)))
      .orElse(builtIn.get(key).flatMap(_.get(m)))

  /**
   * 给前端的如实标注节点：`llm.providers` 里每个 provider × model 一条
   * `{provider, model, endpoint, known, ...cap}`（known=false = 无实测条目，引擎
   * 对它不发档位/关态新键）。serverConfig 广播与设置页/浮层共用。
   */
  def capsNode(cfg: NebflowServiceConfig): Json =
    val entries = cfg.llm.providers.toList.flatMap { case (pid, p) =>
      val faceSuffix = p.protocol match
        case nebflow.shared.LlmProtocol.OpenAI => "/chat/completions"
        case nebflow.shared.LlmProtocol.Anthropic => "/v1/messages"
      val endpoint = normalizeEndpoint(p.baseUrl.replaceAll("/+$", "") + faceSuffix)
      p.models.flatMap { m =>
        find(endpoint, m.id, p.thinkingCaps).map(cap =>
          Json
            .obj(
              "provider" -> pid.asJson,
              "model" -> m.id.asJson,
              "endpoint" -> endpoint.asJson,
              "known" -> true.asJson
            )
            .deepMerge(cap.asJson)
        )
      }
    }
    Json.fromValues(entries)

end ThinkingCaps
