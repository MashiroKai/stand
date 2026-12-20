package nebflow.core.processor

import cats.effect.IO
import munit.FunSuite
import nebflow.actor.{ActorPath, ActorRef, AgentCommand, AgentKind, AgentRecord, AgentStatus}
import nebflow.shared.killgate.KillPermit

import scala.concurrent.duration.FiniteDuration

/**
 * **结构动作集**（P3，批一裁定；D1 归位 2026-12-17：canvas 文档会话 `ask-*` 并入
 * temp 第三类，不再是独立 ask 形态）：「受保护会话结构动作集 —— `bot`/`temp` 禁
 * `freeze` / `restart`（看门狗触发）/ 机器 `cancel`，越级降级留痕；判定取
 * `sessionKind`/temp 会话身份，**不取 `AgentKind.Root`**」。
 *
 * 本 spec 钉死两件事：
 *  1. 受保护会话的**身份判据**只走既有单点（temp 前缀 / canvas 文档会话前缀 / bot
 *     归属），且真正的树根 Nebula（无 bot 归属、非 temp）**不在**受保护集合里；
 *  2. 被禁的三种结构动作（`FreezeSession` / `SuspendAndResume` / `CancelSession`）
 *     在 [[SessionStructure.clamp]] 里被摘掉，其余动作原样保留。
 */
class SessionStructureSpec extends FunSuite:

  private def ref(sid: String): ActorRef[AgentCommand] =
    new ActorRef[AgentCommand]:
      def path: ActorPath = ActorPath("test", List(sid))
      def !(msg: AgentCommand): IO[Unit] = IO.unit
      def ?[Reply](makeMsg: ActorRef[Reply] => AgentCommand, timeout: Option[FiniteDuration]): IO[Reply] =
        IO.raiseError(new UnsupportedOperationException("ask not expected"))

  private def rec(
    sid: String,
    kind: AgentKind = AgentKind.Root,
    ownerBotId: Option[String] = None,
    parent: String = ""
  ): AgentRecord =
    AgentRecord(
      sessionId = sid,
      ref = ref(sid),
      kind = kind,
      rootSessionId = "root-structure",
      startedAt = 0L,
      status = AgentStatus.Processing,
      lastActivityMs = 0L,
      parentSessionId = parent,
      ownerBotId = ownerBotId
    )

  test("bot / temp 两类会话被识别为受保护形态；canvas 文档会话归 temp；真正的树根不算") {
    // D1 归位：canvas 文档会话（ask-* / ask-gv-*）= temp 第三类，不再有独立 Ask 形态。
    assertEquals(SessionStructure.kindOf(rec("ask-123")), SessionStructure.Kind.Temp)
    assertEquals(SessionStructure.kindOf(rec("ask-gv-abcd1234")), SessionStructure.Kind.Temp)
    assertEquals(SessionStructure.kindOf(rec("temp-abc")), SessionStructure.Kind.Temp)
    assertEquals(
      SessionStructure.kindOf(rec("bot-session-1", ownerBotId = Some("bot-default"))),
      SessionStructure.Kind.Bot
    )
    assertEquals(SessionStructure.ProtectedKinds, Set(SessionStructure.Kind.Bot, SessionStructure.Kind.Temp))
    // 负控：树根 Nebula（Root kind、无 bot 归属、非 temp）**不**受保护——
    // 这正是「不取 AgentKind.Root」这条裁定的落地形态。
    assertEquals(SessionStructure.kindOf(rec("main-session")), SessionStructure.Kind.Root)
    assert(!SessionStructure.ProtectedKinds.contains(SessionStructure.Kind.Root))
    assertEquals(SessionStructure.kindOf(rec("delegate-9", kind = AgentKind.Delegate)), SessionStructure.Kind.Delegate)
  }

  test("两类受保护会话禁三种结构动作，六种轻动作照常允许") {
    val forbidden = List(
      KillPermit.Action.FreezeSession,
      KillPermit.Action.SuspendAndResume,
      KillPermit.Action.CancelSession
    )
    val light = List(
      KillPermit.Action.CancelInflight,
      KillPermit.Action.TransportAbort,
      KillPermit.Action.ReclaimProcesses,
      KillPermit.Action.TerminateTurn,
      KillPermit.Action.StopChild,
      KillPermit.Action.TerminalizeNode
    )
    SessionStructure.ProtectedKinds.foreach { k =>
      forbidden.foreach(a => assert(!SessionStructure.permitted(k, a), s"$k must forbid $a"))
      light.foreach(a => assert(SessionStructure.permitted(k, a), s"$k must allow $a"))
    }
    // 负控：非受保护形态上三种结构动作全部允许（树根该冻结照样能冻结）。
    forbidden.foreach(a => assert(SessionStructure.permitted(SessionStructure.Kind.Root, a)))
  }

  test("clamp 摘掉越级动作并保住顺序（越级降级留痕的取数面）") {
    val ladder = List(
      KillPermit.Action.CancelInflight,
      KillPermit.Action.FreezeSession,
      KillPermit.Action.TransportAbort,
      KillPermit.Action.SuspendAndResume
    )
    val (kept, dropped) = SessionStructure.clamp(SessionStructure.Kind.Bot, ladder)
    assertEquals(kept, List(KillPermit.Action.CancelInflight, KillPermit.Action.TransportAbort))
    assertEquals(dropped, List(KillPermit.Action.FreezeSession, KillPermit.Action.SuspendAndResume))
    // 负控：Root 上同一个阶梯一点不掉。
    val (keptRoot, droppedRoot) = SessionStructure.clamp(SessionStructure.Kind.Root, ladder)
    assertEquals(keptRoot, ladder)
    assertEquals(droppedRoot, Nil)
  }

  test("证据包线形往返一致；未知值退化为 Root（不额外保护）") {
    SessionStructure.Kind.values.foreach { k =>
      assertEquals(SessionStructure.fromWire(SessionStructure.wire(k)), k)
    }
    assertEquals(SessionStructure.fromWire(""), SessionStructure.Kind.Root)
    assertEquals(SessionStructure.fromWire("nonsense"), SessionStructure.Kind.Root)
  }

  test(
    "12-03 replay pin: bot / temp (incl. canvas doc sessions) never freeze (Freeze → Warn with a trace line); root unchanged"
  ) {
    val freeze = LoopGuard.Verdict.Freeze("loop guard suspected a loop (2012-12-03 shape)")
    SessionStructure.ProtectedKinds.foreach { k =>
      val (v, note) = SessionStructure.clampVerdict(k, freeze)
      assert(v.isInstanceOf[LoopGuard.Verdict.Warn], s"$k must not freeze, got $v")
      assert(note.exists(_.contains("freeze → warn")), s"$k clamp must leave a trace, got $note")
      assert(v.asInstanceOf[LoopGuard.Verdict.Warn].msg.contains("never frozen"))
    }
    // 负控：树根与子会话照旧可以冻结（冻结不是罪，对 bot/temp 才是）。
    val (rootV, rootNote) = SessionStructure.clampVerdict(SessionStructure.Kind.Root, freeze)
    assertEquals(rootV, freeze)
    assertEquals(rootNote, None)
    // Terminate 不降级：终止本轮不制造「消息排门外」的等待。
    val term = LoopGuard.Verdict.Terminate("loop-detected: identical failure ×3", "fp-1")
    SessionStructure.ProtectedKinds.foreach { k =>
      assertEquals(SessionStructure.clampVerdict(k, term)._1, term)
    }
  }

end SessionStructureSpec
