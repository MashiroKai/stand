package nebflow.shared.killgate

import java.util.concurrent.ConcurrentHashMap

/**
 * 判官台账（kill-gate P2，2026-12-12；验收意见 C3 第 2 条）。
 *
 * 「judge 票的 `verdictId` 必须存在于判官台账，且 `suspectId`、`action`、`decision` 对得上；
 * 对不上即拒绝执行。」本对象就是那张台账：[[KillGate.request]] 在签发判官票之前把判词落账
 * （`verdictId` → 判词正文），执行处的 `KillGate.checkAndConsume` 在消费判官票时逐项比对。
 *
 * 为什么票上还要带 `verdictId` 而不是直接信票：票是判官台账的一张**凭据**，凭据可以传手、
 * 可以被错用（换对象、换动作、复用），判词台账是唯一真值。两张表对不上 = 有人用错了凭据。
 *
 * 内存态、进程内：判词与它授权的动作同属一次 episode；重启后旧判词不再生效（票也一样，
 * 60s 时效 + 进程内）。测试可 `clear()`。
 */
object JudgeVerdictLedger:

  /** 一条判词（写死三类决策名，与 design §3.2 的判词词表逐字一致）。 */
  final case class Verdict(
      verdictId: String,
      suspectId: String,
      action: Option[KillPermit.Action],
      decision: String,
      model: String,
      atMs: Long
  )

  private val ledger = new ConcurrentHashMap[String, Verdict]()

  /** 落一条判词（`decision` 用判词原文的枚举名：pass / act / escalate_human）。 */
  def record(
      verdictId: String,
      suspectId: String,
      action: Option[KillPermit.Action],
      decision: String,
      model: String,
      atMs: Long = System.currentTimeMillis()
  ): Verdict =
    val v = Verdict(verdictId, suspectId, action, decision, model, atMs)
    ledger.put(verdictId, v)
    v

  def find(verdictId: String): Option[Verdict] =
    Option(ledger.get(verdictId))

  /**
   * 判官票的执行前校验：判词必须在案，且**判的正是这件事**（`act` 判词的动作必须等于票要
   * 执行的动作、对象必须是这个 `suspectId`）。
   */
  def authorizes(verdictId: String, suspectId: String, action: KillPermit.Action): Boolean =
    find(verdictId) match
      case Some(v) =>
        v.suspectId == suspectId && v.decision == "act" && v.action.contains(action)
      case None => false

  def clear(): Unit = ledger.clear()
