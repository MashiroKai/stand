package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import munit.FunSuite
import nebflow.shared.killgate.KillPermit.Action

/**
 * kill-gate P6 / design §14「灰度与回退」的**开关回归**（正控 + 负控）。
 *
 * 钉的是三条真开关的语义（键名列在 `KillGateSwitches` 的类注释里，§14 表按实际键名改写）：
 *  - `enabled=false` ⇒ 只落嫌疑行、零动作（逐字回到「检测器自己动手」的旧路径）；
 *  - `shadow=true` ⇒ 判词/台账照落、**动作不发生**（`Acted` 降级成 `Authorized`）；
 *  - `noAutoRestartForBotTempAsk=false` ⇒ 结构动作集不裁剪（旧路径：看门狗可冻结/硬恢复/取消）。
 *
 * 每个用例自己设 props、`finally` 还原（不污染同 JVM 的其它 spec——`SegmentLedger` 也是全局的，
 * 用例用互不相同的嫌疑 id，避免跨用例去重命中）。
 */
class KillGateSwitchesSpec extends FunSuite:

  private def withProps[A](kv: (String, String)*)(body: => A): A =
    val prev = kv.map((k, _) => k -> sys.props.get(k))
    kv.foreach((k, v) => sys.props.update(k, v))
    try body
    finally prev.foreach((k, v) => v.fold(sys.props.remove(k))(x => sys.props.update(k, x)))

  /** 会 `act`（动作 = 阶梯首项）的判官替身：只回判词原文，不碰 LLM。 */
  private def actingJudge: KillGateJudge.Face = new KillGateJudge.Face:
    def verdict(
      suspect: KillGate.Suspect,
      ladder: List[Action],
      timeoutMs: Long
    ): IO[String] =
      IO.pure(s"""{"decision":"act","action":"${ladder.head}","reason":"spec-acting-judge"}""")

  private val countingPort = new java.util.concurrent.atomic.AtomicInteger(0)

  private def port: KillGate.Port = new KillGate.Port:
    def perform(action: Action, suspectId: String, permit: nebflow.shared.killgate.KillPermit.Permit): IO[Unit] =
      IO(countingPort.incrementAndGet()).void

  private def suspectFor(id: String, kind: String = "Delegate", ladder: List[Action]) =
    KillGate.Suspect(
      suspectId = id,
      sessionId = id,
      kind = kind,
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = ladder,
      evidence = JsonObject.empty
    )

  /** 默认值必须与「已全开」的交付态一致：门禁生效、非影子、结构动作集生效。 */
  test("switch defaults are the shipped posture: enabled, not shadow, structure clamp on") {
    assertEquals(nebflow.core.processor.KillGateSwitches.enabled, true)
    assertEquals(nebflow.core.processor.KillGateSwitches.shadow, false)
    assertEquals(nebflow.core.processor.KillGateSwitches.noAutoRestartForBotTempAsk, true)
  }

  /** 解析口径：`0/off/false/no` 与 `1/on/true/yes` 都认，垃圾值回落缺省（不许把开关读成「随缘」）。 */
  test("switch parsing accepts 0/1/on/off and falls back to the default on garbage") {
    withProps("nebflow.killgate.shadow" -> "1") {
      assertEquals(nebflow.core.processor.KillGateSwitches.shadow, true)
    }
    withProps("nebflow.killgate.shadow" -> "OFF") {
      assertEquals(nebflow.core.processor.KillGateSwitches.shadow, false)
    }
    withProps("nebflow.killgate.enabled" -> "nonsense") {
      assertEquals(nebflow.core.processor.KillGateSwitches.enabled, true)
    }
    withProps("nebflow.killgate.noAutoRestartForBotTempAsk" -> "0") {
      assertEquals(nebflow.core.processor.KillGateSwitches.noAutoRestartForBotTempAsk, false)
    }
  }

  /** 负控：总闸关 ⇒ 判官就算说 act，也**一个动作都不发生**（旧路径逐字回来）。 */
  test("enabled=false: the gate records the suspicion but performs zero action") {
    withProps("nebflow.killgate.enabled" -> "false") {
      KillGate.setJudge(actingJudge)
      countingPort.set(0)
      try
        val outcome =
          KillGate
            .request(
              suspectFor("sw-disabled", ladder = List(Action.CancelInflight)),
              List(Action.CancelInflight),
              Some(port)
            )
            .unsafeRunSync()
        assertEquals(outcome, KillGate.Outcome.Triggered, "kill gate off must be zero-action")
        assertEquals(countingPort.get(), 0, "a disabled gate must not touch the port")
      finally KillGate.clearJudge()
    }
  }

  /** 影子：照样问判官、照样落判词，但把 `Acted` 降级成 `Authorized`，端口零调用。 */
  test("shadow=true: the verdict is logged but the action is downgraded to Authorized (zero port calls)") {
    withProps("nebflow.killgate.shadow" -> "true") {
      KillGate.setJudge(actingJudge)
      countingPort.set(0)
      try
        val outcome =
          KillGate
            .request(
              suspectFor("sw-shadow", ladder = List(Action.CancelInflight)),
              List(Action.CancelInflight),
              Some(port)
            )
            .unsafeRunSync()
        outcome match
          case KillGate.Outcome.Authorized(action, permit) =>
            assertEquals(action, Action.CancelInflight)
            assertEquals(permit.source, nebflow.shared.killgate.KillPermit.Source.Judge)
          case other => fail(s"shadow must downgrade Acted to Authorized, got $other")
        assertEquals(countingPort.get(), 0, "shadow mode must not perform the action")
      finally KillGate.clearJudge()
    }
  }

  /** 结构动作集开关：关掉 ⇒ 阶梯原样保留（bot 也能被冻结）——旧路径的可回退面。 */
  test("noAutoRestartForBotTempAsk=false restores the unclamped ladder for a bot session") {
    val botEvidence = JsonObject(SessionStructure.EvidenceField -> io.circe.Json.fromString("bot"))
    val suspect = KillGate.Suspect(
      suspectId = "sw-bot",
      sessionId = "sw-bot",
      kind = "Bot",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = List(Action.FreezeSession, Action.CancelInflight),
      evidence = botEvidence
    )
    withProps("nebflow.killgate.noAutoRestartForBotTempAsk" -> "false") {
      KillGate.setJudge(actingJudge)
      countingPort.set(0)
      try
        KillGate.request(suspect, suspect.requestedLadder, Some(port)).unsafeRunSync() match
          case KillGate.Outcome.Acted(a, _) => assertEquals(a, Action.FreezeSession, "clamp off must keep freeze")
          case other => fail(s"expected the gate to perform the unclamped action, got $other")
        assertEquals(countingPort.get(), 1)
      finally KillGate.clearJudge()
    }
    // 正控：开关开着时同一嫌疑被裁剪 ⇒ 不会请求 FreezeSession
    withProps("nebflow.killgate.noAutoRestartForBotTempAsk" -> "true") {
      KillGate.setJudge(actingJudge)
      countingPort.set(0)
      try
        val clamped = suspect.copy(suspectId = "sw-bot-clamped")
        KillGate.request(clamped, clamped.requestedLadder, Some(port)).unsafeRunSync() match
          case KillGate.Outcome.Authorized(a, _) =>
            assertEquals(a, Action.CancelInflight, "a bot session must not be frozen")
          case KillGate.Outcome.Acted(a, _) =>
            assertEquals(a, Action.CancelInflight, "a bot session must not be frozen")
          case other => fail(s"expected an action on the kept ladder, got $other")
      finally KillGate.clearJudge()
    }
  }
end KillGateSwitchesSpec
