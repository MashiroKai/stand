package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite

/**
 * **判定腿的转人工出口**（P3：四处判定腿失败语义统一到转人工 + `escalate_human` 真正出卡）。
 *
 * 钉死的行为：
 *  - 装配了卡面 ⇒ 出卡并返回卡号；
 *  - **同段只出一张**（`gate|session|segment`），第二拍起只记审计行（`deduped=true`），
 *    换段（不同命令 / 不同 turn）才允许再出第二张；
 *  - 未装卡面 ⇒ 返回空卡号，**零异常**（判定腿本身的结果不受影响）；
 *  - 卡面实现抛错 ⇒ 折叠为空卡号并记 WARN（转人工永远不能把判定腿拖死）。
 */
class HumanDecisionSpec extends FunSuite:

  private val defaultReq = HumanDecision.Request(
    gate = "LoopJudgeLeg",
    sessionId = "s-1",
    rootSessionId = "root-1",
    segment = "turn:7",
    title = "循环判定：判官要求你裁决",
    question = "同一个 fp 连续失败 3 次",
    detail = "判官说这是真循环"
  )

  private def reset(): Unit =
    HumanDecision.clear()
    HumanDecision.clearLedger()

  test("assembled card face: one card per segment, deduped afterwards") {
    reset()
    val calls = new java.util.concurrent.atomic.AtomicInteger(0)
    HumanDecision.install(
      new HumanDecision.Face:
        def raise(req: HumanDecision.Request): IO[String] =
          IO(calls.incrementAndGet()).as(s"card-${req.segment}")
    )
    val first = HumanDecision.raise(defaultReq).unsafeRunSync()
    assertEquals(first, "card-turn:7")
    assertEquals(calls.get(), 1)
    assert(HumanDecision.issuedFor("LoopJudgeLeg", "s-1", "turn:7"))
    // 同段第二拍：不再出卡（去重），返回同一卡号。
    val second = HumanDecision.raise(defaultReq).unsafeRunSync()
    assertEquals(second, "card-turn:7")
    assertEquals(calls.get(), 1, "same segment must not mint a second card")
    // 换段 ⇒ 允许再出一张。
    val third = HumanDecision.raise(defaultReq.copy(segment = "turn:8")).unsafeRunSync()
    assertEquals(third, "card-turn:8")
    assertEquals(calls.get(), 2)
    reset()
  }

  test("negative control: no card face assembled => empty card id, zero error, still deduped-free") {
    reset()
    assertEquals(HumanDecision.raise(defaultReq).unsafeRunSync(), "")
    assert(!HumanDecision.issuedFor("LoopJudgeLeg", "s-1", "turn:7"), "no card minted ⇒ no dedup entry")
    assert(!HumanDecision.installed)
  }

  test("negative control: a failing card face never propagates (the leg's own result stands)") {
    reset()
    HumanDecision.install(
      new HumanDecision.Face:
        def raise(req: HumanDecision.Request): IO[String] =
          IO.raiseError(new RuntimeException("hub exploded"))
    )
    assertEquals(HumanDecision.raise(defaultReq).unsafeRunSync(), "")
    reset()
  }

  test("forget re-opens a segment (the 'ask again' path)") {
    reset()
    val calls = new java.util.concurrent.atomic.AtomicInteger(0)
    HumanDecision.install(
      new HumanDecision.Face:
        def raise(req: HumanDecision.Request): IO[String] = IO(calls.incrementAndGet()).as("card-x")
    )
    HumanDecision.raise(defaultReq).unsafeRunSync()
    HumanDecision.forget("LoopJudgeLeg", "s-1", "turn:7")
    HumanDecision.raise(defaultReq).unsafeRunSync()
    assertEquals(calls.get(), 2, "forget must re-open the segment")
    reset()
  }

end HumanDecisionSpec
