package nebflow.core.desktop

/* ═══════════════════════════════════════════════════════════════════════════
 * cu-align-1（2026-12-14）· CU 单实例会话独占租约（纯内存单例，重启即失）
 *
 * 真源：设计稿 cu-zcode-align-singleton-watch__20261214_013300 §4（作者裁定 R0-2
 * 「会话独占制」+ R4「CU-BUSY 拒绝文案不带持锁方标识——跨会话信息零暴露」）。
 *
 * 病灶：DesktopWrite 每动词各起各的执行进程，多智能体并发写类动作互相打架
 * （抢焦点/键入落错窗）。本单点让全部会话的写类动词过同一把独占锁：
 *  - 会话首个写类动作在卡前判定 ③（DesktopWriteGate.preCardDecision）取锁；
 *    持锁期内他会话写类一律 CU-BUSY（不出卡、零执行、落账）。
 *  - 动作完成不即释：挂 60s 空闲窗（IdleReleaseMillis 常量，不进设置——zcode
 *    对齐：无用户侧配置）；窗内同会话连续动作免重取；超窗自动让位。
 *  - 会话终态（AgentActor.fireLifecycleStopHooks，与原熔断 clear 同挂点）强释；
 *    作者侧急停 = 取消会话（zcode 口径：无作者侧 CU 专属急停面）。
 *  - 只读/观测动词（截图/枚举/cu-watch）不受租约限制。
 * ═══════════════════════════════════════════════════════════════════════════ */
object DesktopWriteLease:

  /** 判定码（审计与回执单点；文案见 [[blockedCode]]）。 */
  val CodeBusy: String = "CU-BUSY"

  /** 空闲释放窗：动作完成后锁再保留此时长，窗内同会话免重取。 */
  val IdleReleaseMillis: Long = 60L * 1000L

  /** 时钟注入点（测试钉死时刻；产线 = 墙钟）。 */
  @volatile var clockMillis: () => Long = () => System.currentTimeMillis()

  private final case class State(holder: String, lastActivityMs: Long)

  private var current: Option[State] = None // 本对象锁内读写

  /**
   * 卡前判定 ③ + 取锁/续租（单点双职）：空闲 ⇒ 取锁放行（None）；本会话已持有
   * ⇒ 续用并刷新空闲钟（None）；他会话空闲超窗 ⇒ 让位并转持（None）；他会话
   * 活跃持有 ⇒ Some(code, message)——CU-BUSY，不出卡（文案不带持锁方标识，R4）。
   */
  def blockedCode(sessionId: String): Option[(String, String)] = synchronized {
    val now = clockMillis()
    current match
      case Some(s) if s.holder == sessionId =>
        current = Some(s.copy(lastActivityMs = now))
        None
      case Some(s) if now - s.lastActivityMs >= IdleReleaseMillis =>
        current = Some(State(sessionId, now))
        None
      case Some(_) =>
        Some(
          (
            CodeBusy,
            s"$CodeBusy: 桌面操作正被另一会话占用，请稍后重试。本动作未出卡、未执行；已落账。"
          )
        )
      case None =>
        current = Some(State(sessionId, now))
        None
  }

  /** 活动记账：动作执行收尾刷新空闲钟（仅持锁会话生效，幂等）。 */
  def touch(sessionId: String): Unit = synchronized {
    current = current.collect { case s if s.holder == sessionId => s.copy(lastActivityMs = clockMillis()) }
  }

  /** 会话终态强释（幂等；仅持锁会话本身可释，他会话调用无效果）。 */
  def release(sessionId: String): Boolean = synchronized {
    if current.exists(_.holder == sessionId) then
      current = None
      true
    else false
  }

  /** 测试观测面：当前持锁会话（无则 None）。 */
  def holderSessionId: Option[String] = synchronized(current.map(_.holder))

  /** 测试装配点（全清）。 */
  def reset(): Unit = synchronized { current = None; () }

end DesktopWriteLease
