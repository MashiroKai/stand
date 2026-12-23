package nebflow.core.processor

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import ch.qos.logback.classic.Logger as LogbackLogger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.actor.{ActorSystem, InteractionHubCommand}
import nebflow.agent.{InteractionHub, KillGateCardFace}
import nebflow.shared.killgate.{JudgeVerdictLedger, KillCardLedger, KillPermit}
import nebflow.shared.killgate.KillPermit.Action
import org.slf4j.LoggerFactory

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * R4（作者 2026-12-19 裁定 B）+ F（16:02 裁定）回归：
 *   - R4：KillGate escalate 之后**要么有卡，要么有显式失败日志**——cardFace 未装配 /
 *     卡面返回空 / hub 无可达 root 三条路径都必须落 `kill-gate-card-missing` ERROR 行；
 *     成功挂卡落 `kill-gate-card-raised` INFO 行。
 *   - F：判定腿模型失败（空回文 / 超时 / 异常）与「判定要求转人工」是两种原因，去向不同：
 *     model_failure 只出 delegate 同款 llmFailure 判定腿失败卡（换判官模型提示，2026-12-23
 *     18:43 作者令：**不出强杀卡**）；judge_escalation 只出 KillGate 转人工卡、不冒充模型失败卡。
 */
class KillGateR4Spec extends FunSuite:

  private val ladder = List(Action.CancelInflight, Action.TransportAbort, Action.StopChild)

  private def suspect(
    id: String = "s-1",
    evidence: (String, String)*
  ): KillGate.Suspect =
    KillGate.Suspect(
      suspectId = id,
      sessionId = id,
      kind = "Delegate",
      suspicion = KillGate.Suspicion.Stuck,
      requestedLadder = ladder,
      evidence = io.circe.JsonObject.fromIterable(evidence.toList.map((k, v) => k -> Json.fromString(v)))
    )

  private val detailSink = new java.util.concurrent.atomic.AtomicReference[List[Json]](Nil)

  private def resetGate(): Unit =
    KillGate.clearJudge()
    KillGate.clearCard()
    KillGate.SegmentLedger.clear()
    JudgeVerdictLedger.clear()
    KillCardLedger.clear()
    KillGatePauses.clear()
    KillGate.setDecisionLegFailureSink(None)
    nel.foreach { case (sid, leg) => nebflow.llm.LlmFailureCard.clearDecisionLegFailure(sid, leg) }

  private def nel: Set[(String, String)] = nebflow.llm.LlmFailureCard.activeDecisionLegs

  override def beforeEach(context: munit.BeforeEach): Unit =
    resetGate()
    detailSink.set(Nil)

  override def afterEach(context: munit.AfterEach): Unit = resetGate()

  private val loggers = List("stand.killgate", "stand.killgate.card")

  private def capturedLogs[A](body: => A): (A, List[String]) =
    val pairs = loggers.map(name =>
      val lg = LoggerFactory.getLogger(name).asInstanceOf[LogbackLogger]
      val app = new ListAppender[ILoggingEvent]()
      app.start()
      lg.addAppender(app)
      (lg, app)
    )
    try
      val out = body
      (out, pairs.flatMap { case (_, app) => app.list.asScala.toList.map(_.getFormattedMessage) })
    finally pairs.foreach { case (lg, app) => lg.detachAppender(app) }

  private def withLogs[A](body: IO[A]): IO[(A, List[String])] =
    val pairs = loggers.map(name =>
      val lg = LoggerFactory.getLogger(name).asInstanceOf[LogbackLogger]
      val app = new ListAppender[ILoggingEvent]()
      app.start()
      lg.addAppender(app)
      (lg, app)
    )
    body
      .map(out => (out, pairs.flatMap { case (_, app) => app.list.asScala.toList.map(_.getFormattedMessage) }))
      .guarantee(IO(pairs.foreach { case (lg, app) => lg.detachAppender(app) }))

  private def awaitTrue(timeout: FiniteDuration = 5.seconds)(cond: IO[Boolean]): IO[Unit] =
    def go(deadline: Long): IO[Unit] =
      cond.flatMap {
        case true => IO.unit
        case false =>
          if System.currentTimeMillis() >= deadline then IO.raiseError(new AssertionError("condition not met in time"))
          else IO.sleep(20.millis) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis)

  // ── F：parseVerdict 的 modelFailure 分类 ────────────────────────────────

  test("parseVerdict distinguishes model failures from a deliberate escalate_human verdict") {
    assert(KillGateJudge.parseVerdict("", ladder).modelFailure, "empty reply = model failure")
    assert(KillGateJudge.parseVerdict("not json at all", ladder).modelFailure, "unparseable = model failure")
    assert(
      KillGateJudge.parseVerdict("""{"decision":"act","reason":"no action given"}""", ladder).modelFailure,
      "act without usable action = unusable reply"
    )
    assert(KillGateJudge.parseVerdict("""{"decision":"weird"}""", ladder).modelFailure, "unknown decision")
    assert(
      !KillGateJudge.parseVerdict("""{"decision":"undecided"}""", ladder).modelFailure,
      "undecided is a judge verdict"
    )
    assert(
      !KillGateJudge.parseVerdict("""{"decision":"escalate_human","reason":"unsure"}""", ladder).modelFailure,
      "escalate_human is a judge verdict"
    )
    assert(!KillGateJudge.parseVerdict("""{"decision":"pass","reason":"ok"}""", ladder).modelFailure)
  }

  // ── R4：escalate 未挂卡 → 显式失败日志；成功挂卡 → raised 日志 ────────────

  test("2026-12-23 令: judge call failure emits ONLY the switch-judge prompt — no kill card, zero action") {
    KillGate.setDecisionLegFailureSink(Some(j => IO(detailSink.updateAndGet(_ :+ j))))
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.raiseError(new RuntimeException("small-llm HTTP 502"))
    )
    val (out, logs) = capturedLogs {
      KillGate.request(suspect("s-r4-nocard", "toolName" -> "Bash", "turnStartedAt" -> "1"), ladder).unsafeRunSync()
    }
    assertEquals(out, KillGate.Outcome.Escalated(""))
    assert(
      logs.exists(l => l.contains("kill-gate-judge-model-failure") && l.contains("NO kill card")),
      s"expected the judge-model-failure line, got:\n${logs.mkString("\n")}"
    )
    assert(
      !logs.exists(l => l.contains("kill-gate-card-raised") || l.contains("kill-gate-card-missing")),
      s"no human kill card may be raised or attempted on a judge model failure, got:\n${logs.mkString("\n")}"
    )
    // 换判官提示 = 判定腿失败卡（换判官模型下拉 + 重试），帧里写清原因与失败事实。
    val frames = detailSink.get()
    assertEquals(frames.size, 1, "exactly one decision-leg failure frame")
    val hc = frames.head.hcursor
    assertEquals(hc.downField("type").as[String].toOption, Some("llmFailure"))
    assertEquals(hc.downField("decisionLeg").as[String].toOption, Some("kill_gate"))
    assertEquals(hc.downField("reasonKind").as[String].toOption, Some("model_failure"))
    assert(hc.downField("summary").as[String].toOption.exists(_.contains("换判官模型")), frames.head.noSpaces)
    assert(hc.downField("summary").as[String].toOption.exists(_.contains("HTTP 502")), frames.head.noSpaces)
    assert(hc.downField("elapsedMs").as[Long].toOption.exists(_ >= 0L))
  }

  test(
    "R4 + F: judge escalate_human with a card face that returns empty logs missing-card cause=judge_escalation and no failure card"
  ) {
    KillGate.setDecisionLegFailureSink(Some(j => IO(detailSink.updateAndGet(_ :+ j))))
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.pure("""{"decision":"escalate_human","reason":"unsure"}""")
    )
    KillGate.setCard(
      new KillGate.CardFace:
        def escalate(
          s: KillGate.Suspect,
          l: List[Action],
          reason: String,
          onApprove: (String, String) => IO[Unit]
        ): IO[String] = IO.pure("")
    )
    val (out, logs) = capturedLogs {
      KillGate.request(suspect("s-r4-empty", "toolName" -> "Bash", "turnStartedAt" -> "1"), ladder).unsafeRunSync()
    }
    assertEquals(out, KillGate.Outcome.Escalated(""))
    assert(
      logs.exists(l =>
        l.contains("kill-gate-card-missing") && l.contains("cause=judge_escalation") &&
          l.contains("pausedFreed=-")
      ),
      s"expected missing-card line even with zero paused sessions, got:\n${logs.mkString("\n")}"
    )
    assertEquals(detailSink.get(), Nil, "judge_escalation is not a model failure — no llmFailure card")
  }

  test(
    "2026-12-23 令: empty judge reply (unusable verdict) with a working card face never raises the kill card — switch prompt only"
  ) {
    KillGate.setDecisionLegFailureSink(Some(j => IO(detailSink.updateAndGet(_ :+ j))))
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.pure("")
    )
    val killCardCalls = new java.util.concurrent.atomic.AtomicInteger(0)
    KillGate.setCard(
      new KillGate.CardFace:
        def escalate(
          s: KillGate.Suspect,
          l: List[Action],
          reason: String,
          onApprove: (String, String) => IO[Unit]
        ): IO[String] =
          IO(killCardCalls.incrementAndGet()).as("card-77")
    )
    val (out, logs) = capturedLogs {
      KillGate.request(suspect("s-r4-card", "toolName" -> "Bash", "turnStartedAt" -> "1"), ladder).unsafeRunSync()
    }
    assertEquals(out, KillGate.Outcome.Escalated(""))
    assertEquals(killCardCalls.get(), 0, "empty reply = judge model failure ⇒ the kill card must NOT be raised")
    assert(
      !logs.exists(l => l.contains("kill-gate-card-raised")),
      s"no raised-card log expected, got:\n${logs.mkString("\n")}"
    )
    val frames = detailSink.get()
    assertEquals(frames.size, 1)
    assertEquals(frames.head.hcursor.downField("reasonKind").as[String].toOption, Some("model_failure"))
    assertEquals(frames.head.hcursor.downField("decisionLeg").as[String].toOption, Some("kill_gate"))
    assert(
      frames.head.hcursor
        .downField("summary")
        .as[String]
        .toOption
        .exists(s => s.contains("空回文") && s.contains("换判官模型")),
      frames.head.noSpaces
    )
    // 去重账本如实记 escalate_human（判官这一拍没有产出可用判词）⇒ 调用方据此走无卡自动出口。
    val entry = KillGate.SegmentLedger.hit(
      KillGate.SegmentLedger.keyOf(suspect("s-r4-card", "toolName" -> "Bash", "turnStartedAt" -> "1"))
    )
    assert(entry.exists(_.decision == "escalate_human"), "segment ledger records escalate_human (no usable verdict)")
  }

  test("真卡死判据不变: judge escalate_human with a working card face still raises the kill card (no failure card)") {
    KillGate.setDecisionLegFailureSink(Some(j => IO(detailSink.updateAndGet(_ :+ j))))
    KillGate.setJudge(
      new KillGateJudge.Face:
        def verdict(s: KillGate.Suspect, l: List[Action], timeoutMs: Long): IO[String] =
          IO.pure("""{"decision":"escalate_human","reason":"waiting on a human answer"}""")
    )
    val causes = new java.util.concurrent.atomic.AtomicReference[List[KillGate.EscalationCause]](Nil)
    KillGate.setCard(
      new KillGate.CardFace:
        def escalate(
          s: KillGate.Suspect,
          l: List[Action],
          reason: String,
          onApprove: (String, String) => IO[Unit]
        ): IO[String] = IO.pure("")
        override def escalateWithCause(
          s: KillGate.Suspect,
          l: List[Action],
          reason: String,
          onApprove: (String, String) => IO[Unit],
          cause: KillGate.EscalationCause
        ): IO[String] =
          IO(causes.updateAndGet(_ :+ cause)).as("card-99")
    )
    val (out, logs) = capturedLogs {
      KillGate
        .request(suspect("s-r4-realstuck", "toolName" -> "Bash", "turnStartedAt" -> "1"), ladder)
        .unsafeRunSync()
    }
    assertEquals(out, KillGate.Outcome.Escalated("card-99"))
    assertEquals(causes.get().map(_.kind), List("judge_escalation"), "real stuck ⇒ judge escalation kill card")
    assertEquals(detailSink.get(), Nil, "judge_escalation is not a model failure — no llmFailure card")
    assert(
      logs.exists(l => l.contains("kill-gate-card-raised") && l.contains("cause=judge_escalation")),
      s"expected raised log for the real-stuck kill card, got:\n${logs.mkString("\n")}"
    )
  }

  // ── KillGateCardFace：真实 hub 回执（ack=false 必须显式失败；ack=true 必挂出卡）──

  test("R4: KillGateCardFace with unassembled hub returns \"\" and logs missing-card") {
    val face = new KillGateCardFace(() => None)
    val (out, logs) = capturedLogs {
      face
        .escalate(suspect("s-face-nohub"), ladder, "judge unavailable", (_, _) => IO.unit)
        .unsafeRunSync()
    }
    assertEquals(out, "")
    assert(
      logs.exists(l => l.contains("kill-gate-card-missing") && l.contains("hub not assembled")),
      logs.mkString("\n")
    )
  }

  test(
    "R4: KillGateCardFace with a hub that cannot render the card (no reachable root) returns \"\" and logs missing-card"
  ) {
    val system = ActorSystem("killgate-r4-nohub-root")
    (for
      hub <- system.spawn(InteractionHub(), "hub-r4-nohub")
      face = new KillGateCardFace(() => Some(hub))
      // 不注册任何 root wsSend ⇒ hub handleRequest 返回 false ⇒ ack=false（有界等待）
      (out, logs) = capturedLogs {
        face
          .escalateWithCause(
            suspect("s-face-noroot", "rootSessionId" -> "root-missing"),
            ladder,
            "model failed",
            (_, _) => IO.unit,
            KillGate.EscalationCause.ModelFailure("empty reply", 10L, "small-llm", "llm-timeout")
          )
          .unsafeRunSync()
      }
      _ = assertEquals(out, "", "no rendered card ⇒ empty cardId (escalate will log + resume pauses)")
      _ = assert(
        logs.exists(l => l.contains("kill-gate-card-missing requestId=") && l.contains("cause=model_failure")),
        s"expected explicit ack-failure line, got:\n${logs.mkString("\n")}"
      )
      _ <- system.stopAll
    yield ()).unsafeRunSync()
  }

  test("R4: KillGateCardFace with reachable root renders the card (ack=true), carries cause fields and logs raised") {
    val system = ActorSystem("killgate-r4-ok")
    val frames = new java.util.concurrent.atomic.AtomicReference[List[Json]](Nil)
    (for
      hub <- system.spawn(InteractionHub(), "hub-r4-ok")
      _ <- hub ! InteractionHubCommand.RegisterRoot("root-1", (j: Json) => IO(frames.updateAndGet(_ :+ j)).void)
      _ <- IO.sleep(100.millis)
      face = new KillGateCardFace(() => Some(hub))
      (fiber, logs) <- withLogs {
        face
          .escalateWithCause(
            suspect("s-face-ok", "rootSessionId" -> "root-1"),
            ladder,
            "small-llm timeout",
            (_, _) => IO.unit,
            KillGate.EscalationCause.ModelFailure("判定模型无回文（timeout 10000ms）", 10000L, "small-llm", "llm-timeout")
          )
          .start
          .flatTap(_ =>
            // 帧先于 ack 完成回调送达；等 accepted=true 后卡面才写 raised 日志 → 给一点余量
            awaitTrue()(
              IO(frames.get().exists(_.hcursor.downField("type").as[String].toOption.contains("askPermission")))
            ) *>
              IO.sleep(300.millis)
          )
      }
      card = frames.get().find(_.hcursor.downField("type").as[String].toOption.contains("askPermission")).get
      _ = assertEquals(card.hcursor.downField("causeKind").as[String].toOption, Some("model_failure"))
      _ = assert(
        card.noSpaces.contains("为什么出卡") && card.noSpaces.contains("模型调用失败"),
        s"card must explain why it was raised, got ${card.noSpaces}"
      )
      _ = assert(
        logs.exists(l => l.contains("kill-gate-card-raised requestId=") && l.contains("cause=model_failure")),
        s"expected raised log, got:\n${logs.mkString("\n")}"
      )
      _ <- fiber.cancel
      _ <- system.stopAll
    yield ()).unsafeRunSync()
  }

end KillGateR4Spec
