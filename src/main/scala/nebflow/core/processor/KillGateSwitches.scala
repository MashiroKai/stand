package nebflow.core.processor

/**
 * **灰度/回退开关的运行时读取单点**（design §14「灰度与回退」）。
 *
 * 2026-12-13 P6 收口：§14 表里此前列了 13 个建议键，实际只有 4 个被读——其余是**从没落地的
 * 影子开关**（本批按「删除优先」处置：真需要回退的做成这一处的真开关，旧路径已不存在的直接
 * 从表里删掉并标注「已固化」，不留只能读不能信的键）。
 *
 * 键名以**代码里的实际拼写**为准（`nebflow.killgate.*`），design §14 表按此改写：
 *  - `nebflow.killgate.enabled`（缺省 `true`）：总闸。关 ⇒ `KillGate.request` 只落嫌疑行、
 *    零动作（逐字回到「检测器自己动手」的旧世界）。
 *  - `nebflow.killgate.shadow`（缺省 `false`）：影子模式。开 ⇒ 照样问判官、照样落判词与
 *    台账，但**不执行**动作（把 `Acted` 降级成 `Authorized`）：先看判得准不准再放它动手。
 *  - `nebflow.killgate.noAutoRestartForBotTempAsk`（缺省 `true`）：受保护会话（bot / temp，
 *    含 canvas 文档会话 `ask-*`）的结构动作集。关 ⇒ 不裁剪阶梯（逐字回到「看门狗可对任何
 *    会话冻结/硬恢复/取消」）。键名保持历史拼写不改（配置兼容）。
 *
 * 读法沿用仓内既有约定（`sys.props` 优先、`sys.env` 兜底），不做运行期缓存：开关是排障手段，
 * 热更即刻生效比性能重要（每拍读一次 props 的成本可忽略）。
 */
object KillGateSwitches:

  private def readBool(props: String, env: String): Option[Boolean] =
    sys.props
      .get(props)
      .orElse(sys.env.get(env))
      .map(_.trim.toLowerCase)
      .flatMap {
        case "1" | "true" | "on" | "yes" => Some(true)
        case "0" | "false" | "off" | "no" => Some(false)
        case _ => None
      }

  /** 总闸：关 ⇒ 门禁只落嫌疑行、零动作（回退到「检测器自己动手」的旧路径）。 */
  def enabled: Boolean =
    readBool("nebflow.killgate.enabled", "NEBFLOW_KILLGATE_ENABLED").getOrElse(true)

  /** 影子模式：问判官、落判词与台账，但不执行动作（`Acted` → `Authorized`）。 */
  def shadow: Boolean =
    readBool("nebflow.killgate.shadow", "NEBFLOW_KILLGATE_SHADOW").getOrElse(false)

  /** 受保护会话（bot / temp，含 canvas 文档会话）的结构动作集：关 ⇒ 不裁剪阶梯（旧路径）。 */
  def noAutoRestartForBotTempAsk: Boolean =
    readBool(
      "nebflow.killgate.noAutoRestartForBotTempAsk",
      "NEBFLOW_KILLGATE_NO_AUTO_RESTART_FOR_BOT_TEMP_ASK"
    ).getOrElse(true)
