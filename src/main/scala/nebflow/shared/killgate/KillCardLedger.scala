package nebflow.shared.killgate

import java.util.concurrent.ConcurrentHashMap

/**
 * 已答卡台账（kill-gate P2，2026-12-12；验收意见 C2 第 3 条）。
 *
 * 「带 `cardId` 的 human 票，必须在 InteractionHub 台账里确为已答卡，否则拒绝执行」——本对象
 * 是那张台账的**最小可查面**：InteractionHub 每次把 `InteractionHubCommand.Answered` 落账时
 * 记一行，`KillGate.checkAndConsume` 在执行前查一次。
 *
 * 纪律：
 *  - **只记已答**（不是「已发」）：卡片发出去而没人点，不算授权；
 *  - 内存态、进程内：卡是会话期对象，重启后旧卡的答复不会重投，故重启即清空（`clear()`
 *    由测试与热重启路径使用）；
 *  - 只读口径唯一：`isAnswered(cardId)`。别处不得自行缓存答案。
 *
 * 为什么不做成持久面：卡的生命周期就是那一次等待；把「已答卡」落盘会引入「上一代进程里
 * 答过、这一代已经不认」的假阳性——恰恰是本台账要挡的那类假授权。
 */
object KillCardLedger:
  /** cardId(= InteractionRequest.id) → 答复时刻（epoch ms）。 */
  private val answered = new ConcurrentHashMap[String, Long]()

  /** InteractionHub 落账：这张卡确实被答过（任何按钮）。 */
  def markAnswered(cardId: String, atMs: Long = System.currentTimeMillis()): Unit =
    if cardId != null && cardId.nonEmpty then answered.put(cardId, Long.box(atMs))

  /** 该卡是否确为已答卡（human 票执行前的唯一判据）。 */
  def isAnswered(cardId: String): Boolean =
    cardId != null && answered.containsKey(cardId)

  /** 已答时刻（审计/测试读面）。 */
  def answeredAt(cardId: String): Option[Long] =
    Option(answered.get(cardId)).map(_.longValue)

  /** 清空（测试与热重启用；重启后旧卡的答复不再重投）。 */
  def clear(): Unit = answered.clear()
