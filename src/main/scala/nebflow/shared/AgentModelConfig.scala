package nebflow.shared

import io.circe.syntax.*
import io.circe.{Decoder, Encoder, Json}

/**
 * Per-agent model configuration — a single explicit model ref.
 *
 * 模型 fallback 已于 2026-11-06 20:36 作者令「不再支持模型fallback」退役：链深恒 1。
 * 2026-12-17 数据根清理批删除残留的死字段 `fallbacks`：decoder 仍容忍存量文件里的
 * `fallbacks` 键（circe 默认忽略未知键），encoder 只写 `preferred`。
 *
 * If empty, the agent follows the Bot default chain (its `agent.json` `model` key,
 * resolved by SchemePolicy; an unconfigured Bot default degrades to the seed chain).
 */
case class AgentModelConfig(
  preferred: Option[String] = None
)

object AgentModelConfig:

  given Decoder[AgentModelConfig] = Decoder.instance { c =>
    c.downField("preferred").as[Option[String]].map(p => AgentModelConfig(p))
  }

  given Encoder[AgentModelConfig] = Encoder.instance { m =>
    Json.obj("preferred" -> m.preferred.asJson)
  }

  val empty: AgentModelConfig = AgentModelConfig()
end AgentModelConfig
