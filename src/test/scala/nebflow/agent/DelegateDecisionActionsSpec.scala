package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.processor.HumanDecision

import scala.collection.mutable

/**
 * 裁决卡可答批（2026-12-14）——**答复消费器语义**（[[DelegateDecisionActions]]）。
 *
 * 缺陷二修后钉死：`BackoffSupervisor.emptyBurn` 这类「已冻结 delegate 的裁决卡」
 * （`kind = delegate-life`）的答复真正管用——
 *   - 「继续」（approved = true）= 唤醒腿（面板同款 `DelegateWakeLeg.wake`，同 id 复活）；
 *   - 「放弃」（approved = false）= 取消腿（面板同款取消链）；
 *   - `notify` 档（其余全部判定腿卡）答复**零动作**（仅留痕——既有语义）；
 *   - 腿拒绝（非冻结/不可取消等）不外抛，落 WARN——卡片答复消费失败绝不拖垮判定腿。
 *
 * 腿经构造缝注入桩（生产装配在 GatewayMain：真实 resources 版）。
 */
class DelegateDecisionActionsSpec extends FunSuite:

  private val lifeReq = HumanDecision.Request(
    gate = "BackoffSupervisor.emptyBurn",
    sessionId = "delegate-x2",
    rootSessionId = "root-2",
    segment = "empty-burn:delegate-x2@0",
    title = "「任务」连续空转，需要你裁决",
    question = "2 次同形重试都没有新进展（末轮既无文本也无工具调用 = 空烧）",
    detail = "O-4 冻结说明",
    kind = HumanDecision.Kind.DelegateLife,
    options = List("继续（唤醒，同 id 复活）", "放弃（终止该 delegate）")
  )

  private val notifyReq = lifeReq.copy(
    gate = "LoopJudgeLeg",
    kind = HumanDecision.Kind.Notify,
    options = List("继续（本拍不打断）")
  )

  private def mkActions(
    wake: String => IO[Either[String, String]],
    cancel: String => IO[Either[String, String]]
  ): DelegateDecisionActions =
    new DelegateDecisionActions(
      resources = null,
      wakeLegOpt = Some(wake),
      cancelLegOpt = Some(cancel)
    )

  test("继续 = 唤醒：delegate-life + approved ⇒ wake leg called with the delegate session id") {
    val woken = mutable.ListBuffer.empty[String]
    val cancelled = mutable.ListBuffer.empty[String]
    val actions = mkActions(
      id => IO { woken += id; Right("waking") },
      id => IO { cancelled += id; Right("cancelled") }
    )
    actions(lifeReq, "rid-a", approved = true).unsafeRunSync()
    assertEquals(woken.toList, List("delegate-x2"), "continue must wake the frozen delegate (same id)")
    assertEquals(cancelled.toList, Nil, "continue must never cancel")
  }

  test("放弃 = 取消：delegate-life + declined ⇒ cancel leg called with the delegate session id") {
    val woken = mutable.ListBuffer.empty[String]
    val cancelled = mutable.ListBuffer.empty[String]
    val actions = mkActions(
      id => IO { woken += id; Right("waking") },
      id => IO { cancelled += id; Right("cancelled") }
    )
    actions(lifeReq, "rid-b", approved = false).unsafeRunSync()
    assertEquals(cancelled.toList, List("delegate-x2"), "abandon must cancel the delegate")
    assertEquals(woken.toList, Nil, "abandon must never wake")
  }

  test("notify 档答复零动作（其余判定腿卡仅留痕——既有语义零变化）") {
    val woken = mutable.ListBuffer.empty[String]
    val cancelled = mutable.ListBuffer.empty[String]
    val actions = mkActions(
      id => IO { woken += id; Right("waking") },
      id => IO { cancelled += id; Right("cancelled") }
    )
    actions(notifyReq, "rid-c", approved = true).unsafeRunSync()
    actions(notifyReq, "rid-d", approved = false).unsafeRunSync()
    assertEquals(woken.toList, Nil, "notify cards must never trigger the wake leg")
    assertEquals(cancelled.toList, Nil, "notify cards must never trigger the cancel leg")
  }

  test("腿拒绝（非冻结 / 只读 kind / 查无记录）如实吞掉，不外抛") {
    val actions = mkActions(
      _ => IO.pure(Left("'delegate-x2' is not in the delegate-error frozen state (frozenReason=none)")),
      _ => IO.pure(Left("no live agent or orphan task with sessionId='delegate-x2'."))
    )
    // 不抛 = 通过（拒绝语义与面板一致：卡上的动作失效时面板路径仍可用）。
    actions(lifeReq, "rid-e", approved = true).unsafeRunSync()
    actions(lifeReq, "rid-f", approved = false).unsafeRunSync()
  }

  test("腿抛错也不外抛（Face 侧 consumeAnswer 折叠兜底的二道保险）") {
    val actions = mkActions(
      _ => IO.raiseError(new RuntimeException("registry exploded")),
      _ => IO.raiseError(new RuntimeException("taskstore exploded"))
    )
    try actions(lifeReq, "rid-g", approved = true).unsafeRunSync()
    catch case e: Throwable => fail("the wake leg failure must be folded, got: " + e.getMessage)
    try actions(lifeReq, "rid-h", approved = false).unsafeRunSync()
    catch case e: Throwable => fail("the cancel leg failure must be folded, got: " + e.getMessage)
  }

end DelegateDecisionActionsSpec
