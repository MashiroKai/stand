package nebflow.neblink.core

/**
 * 双地址主备选路状态（feat/kai-accel-hybrid-20261221）。
 *
 * 背景：neblink 服务器地址历史上是单地址（`NeblinkServerConfig.url`）。混合部署
 * （KAI 个人加速节点 + 阿里云生产兜底）需要一个**共享的、有粘性的**「现役地址」
 * 状态：
 *   - 写侧唯一 = relay 隧道重连循环（`NeblinkRelayTunnel.currentServerUrl` 每拍
 *     `pick`，拨号失败 `reportFailure`，稳定建连 `reportSuccess`）；
 *   - 读侧 = REST 客户端（`NeblinkClient.serverOrigin`，无副作用现读）。
 * 单地址配置（无 fallbackUrl）下所有方法退化为恒等（pick 恒返回主址），行为与
 * 改前逐字节一致。
 *
 * 策略（v1，刻意保持最小）：
 *   1. 偏好主地址；主地址一拍拨号失败 ⇒ 下拍切备地址（快速回退）；
 *   2. 备地址上每 [[ReprobeSecondaryEvery]] 拍回探一次主地址（KAI 恢复后 ≤ 数分钟
 *      自动回切）；主地址回探成功（稳定 ≥ 稳定门）⇒ 偏好回主；
 *   3. 备地址也失败 ⇒ 主备交替试探（退避梯子照常限频）；
 *   4. `lastGood` = 最近一次「稳定建连」过的地址，REST 面优先用它（隧道与 REST
 *      看到同一个实例，portal/附件/mail 的 origin 才不会与隧道脱节）。
 *
 * 线程模型：写侧只有隧道重连 fiber（pick/report 串行）；读侧多 fiber 并发
 * （@volatile 足够，无复合不变量）。
 */
final class NeblinkServerFailover:

  /** 备地址驻留期每隔多少「拍」回探一次主地址（拍 = 重连尝试）。 */
  private[core] val ReprobeSecondaryEvery = 10

  @volatile private var preferPrimary: Boolean = true
  @volatile private var lastGood: Option[String] = None
  @volatile private var secondaryPicks: Int = 0
  @volatile private var lastPrimary: String = ""

  private def fallbackOf(primary: String, fallback: String): Option[String] =
    Option(fallback).map(_.trim).filter(_.nonEmpty).filter(_ != primary)

  /** 本拍拨哪个地址（有副作用：记住主地址 + 备址驻留计数）。 */
  def pick(primary: String, fallback: String): String =
    lastPrimary = primary
    fallbackOf(primary, fallback) match
      case None =>
        secondaryPicks = 0
        primary
      case Some(fb) =>
        if preferPrimary then
          secondaryPicks = 0
          primary
        else
          secondaryPicks += 1
          if secondaryPicks >= ReprobeSecondaryEvery then
            // 定期回探主地址：成功 ⇒ reportSuccess 把偏好切回主；失败 ⇒ 下拍回备。
            secondaryPicks = 0
            primary
          else fb

  /** 拨号失败上报：主地址失败 ⇒ 下拍切备；备地址失败 ⇒ 下拔回主（交替试探）。 */
  def reportFailure(failedUrl: String): Unit =
    if lastGood.contains(failedUrl) then lastGood = None
    preferPrimary = failedUrl != lastPrimary

  /** 稳定建连上报（heldMs ≥ StableConnectionMs 才算）：记 lastGood；主地址成功 ⇒ 偏好回主。 */
  def reportSuccess(url: String): Unit =
    lastGood = Some(url)
    if url == lastPrimary then
      preferPrimary = true
      secondaryPicks = 0

  /** REST 面现役 origin（无副作用）：最近稳定验证过的地址，否则当前偏好地址。 */
  def currentOrigin(primary: String, fallback: Option[String]): String =
    lastGood.getOrElse {
      fallback.flatMap(fallbackOf(primary, _)) match
        case Some(fb) if !preferPrimary => fb
        case _                          => primary
    }
