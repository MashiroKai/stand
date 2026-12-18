package nebflow.shared

import io.circe.Json

import scala.util.Try

/**
 * 群聊 Bot 通道配置（group-bot 批4，定案 5 可选增强，GBP-REQ-011 / GBP-SCN-026/027）：
 * 把前文附带的条数 N 从写死的 [[GroupBotBridge.ContextN]] 改为可配置。
 *
 * 配置节（`<dataRoot>/config.json` 顶层，缺省/非法不阻断启动）：
 *   - `groupBot.contextN`：注入时附带的最近 N 条前文，缺省 **10**，合法范围 **1..50**。
 *     越界/非整数/非数字 ⇒ 回落缺省 10（fail-safe；下界 1 保证「至少 1 条」，
 *     上界 50 与 `SocialHistoryStore.groupContextBefore` 的 SQL clamp 上限一致）。
 *
 * 优先级：系统属性 `nebflow.groupBot.contextN`（仅合法值生效）> config 节 > 缺省 10。
 * 与 [[CrossDeviceCacheConfig]] 同款 fail-safe load（纯函数解析，非法一律回退默认）。
 */
final case class GroupBotConfig(contextN: Int = GroupBotConfig.DefaultContextN)

object GroupBotConfig:

  /** 缺省前文条数（design §6.1 定案 5 原值 N=10）。 */
  val DefaultContextN: Int = 10

  /** 合法范围下界。 */
  val MinContextN: Int = 1

  /** 合法范围上界（与 `SocialHistoryStore.groupContextBefore` 的 clamp 上限一致）。 */
  val MaxContextN: Int = 50

  private def valid(n: Option[Int]): Option[Int] =
    n.filter(v => v >= MinContextN && v <= MaxContextN)

  private def propContextN: Option[Int] =
    sys.props.get("nebflow.groupBot.contextN").flatMap(v => Try(v.trim.toInt).toOption)

  /** 原始 JSON 节的 contextN 解析（非数字/小数/字符串一律视作缺席 ⇒ 默认）。 */
  private def fileContextN(raw: Option[Json]): Option[Int] =
    raw
      .flatMap(_.asObject)
      .flatMap(_("contextN"))
      .flatMap(_.asNumber)
      .flatMap(_.toInt)

  /** 从 config 顶层 `groupBot` 节安全加载（缺省/非法/越界均回退默认 10）。 */
  def load(raw: Option[Json]): GroupBotConfig =
    val chosen = valid(propContextN).orElse(valid(fileContextN(raw))).getOrElse(DefaultContextN)
    GroupBotConfig(contextN = chosen)

end GroupBotConfig
