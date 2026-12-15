package nebflow.agent

import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import fs2.Stream
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.actor.{ActorSystem, AgentCommand, AgentDef}
import nebflow.shared.{
  ContentBlock,
  FallbackAttempt,
  LlmHandle,
  LlmRequest,
  LlmResponse,
  PathUtil,
  StreamChunk,
  UiMessage
}

import scala.concurrent.duration.*

/**
 * 自动任务（EventTask）双泡修复批（2026-12-15）真会话回归。
 *
 * 缺陷：`EventTaskService.injectAndBroadcast` 先经 `InjectionChannel.deliver` 落一条
 * `source=schedule` 的注入行，再路由 `ExternalEvent(source="event-task")`；而
 * `visibleExternalEventSource` 的 `SelfEmittingSources` 不含 `event-task`，于是
 * `AgentActor` 在气泡发射点又发一条同 payload 的注入泡 ⇒ 每次触发两行。
 *
 * 修后判据（真 AgentActor + 脚本化 LLM，零 spawn 零端口）：
 *   · 预置 EventTaskService 自己落的 `schedule` 行 → 喂 `source="event-task"` 事件
 *   · 会话 `.ui.json` 仍只有 1 行（且没有 source=event-task 的第二行）
 *   · 模型面仍收到同一 payload（呈现面收口不改模型注入）
 */
class EventTaskSingleBubbleSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val payload = "[事件任务 · scheduled] E2E_SINGLE_BUBBLE\n事件任务触发正文"

  private val scheduleMeta = Json.obj(
    "taskId" -> Json.fromString("single-bubble-task"),
    "kind" -> Json.fromString("scheduled"),
    "title" -> Json.fromString("E2E_SINGLE_BUBBLE"),
    "firedAt" -> Json.fromLong(1700000000000L)
  )

  private val tempRoot: os.Path = os.pwd / "target" / "test-event-task-single-bubble"
  private val originalRoot: os.Path = PathUtil.dataRoot

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  private final class ScriptedLlm extends LlmHandle[IO]:
    val requests = Ref.unsafe[IO, List[LlmRequest]](Nil)

    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.eval(requests.update(rs => rs :+ req)) >>
        Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))
  end ScriptedLlm

  private def requestText(req: LlmRequest): String =
    req.messages
      .map(_.content)
      .flatMap {
        case Right(blocks) => blocks.collect { case ContentBlock.Text(t) => t }
        case Left(t) => List(t)
      }
      .mkString("\n")

  private def userTexts(msgs: List[UiMessage]): List[String] =
    msgs.collect { case u: UiMessage.User => u.text }

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 25.millis)(cond: IO[Boolean]): IO[Unit] =
    def go(deadline: Long): IO[Boolean] =
      cond.flatMap {
        case true => IO.pure(true)
        case _ if System.currentTimeMillis() >= deadline => IO.pure(false)
        case false => IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis).void

  private final case class Readings(before: List[UiMessage], after: List[UiMessage], modelBody: String)

  private def probeEventTaskInbound(runName: String): IO[Readings] =
    val sid = s"event-task-single-bubble-$runName"
    val ws = tempRoot / runName
    val dataDir = tempRoot / s"data-$runName"
    os.remove.all(ws)
    os.remove.all(dataDir)
    os.makeDir.all(ws)
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(dataDir)
    val correlationId = s"event-task:single-bubble-task:$runName:${System.nanoTime()}"
    val system = ActorSystem(s"event-task-single-bubble-$runName")
    val llm = new ScriptedLlm
    val program = for
      resources <- SpecResources.mkResources(system, tempRoot / runName, llm).flatMap { r =>
        IO.blocking(
          os.write.over(
            PathUtil.configJsonWritePath(PathUtil.dataRoot),
            """{"safety":{"defaultMode":"auto-all"}}""",
            createFolders = true
          )
        ).as(r)
      }
      // ① 预置 EventTaskService.injectAndBroadcast 自己落的那行（source=schedule）
      _ <- resources.sessionStore.appendUiMessages(
        sid,
        List(
          UiMessage.User(
            payload,
            Nil,
            injected = true,
            timestamp = 1700000000000L,
            source = Some("schedule"),
            eventType = Some("trigger"),
            schedule = Some(scheduleMeta)
          )
        )
      )
      before <- resources.sessionStore.getUiMessages(sid, 0, 0).map(_._1)
      agent <- system.spawn(
        AgentActor(
          agentDef = AgentDef(
            name = "EventTaskBubbleProbe",
            description = "event-task single-bubble probe",
            tools = Nil,
            systemPrompt = ""
          ),
          resources = resources,
          wsSend = (_: Json) => IO.unit,
          depth = 0,
          parentRef = None,
          sessionId = Some(sid),
          sessionName = Some("EventTaskBubbleProbe"),
          safetyMode = "auto-all"
        ),
        sid
      )
      // ② 喂 EventTaskService 路由的同形 ExternalEvent
      _ <- agent ! AgentCommand.ExternalEvent(
        source = "event-task",
        eventType = "trigger",
        payload = payload,
        metadata = scheduleMeta.asObject.getOrElse(io.circe.JsonObject.empty),
        correlationId = Some(correlationId),
        blocks = None
      )
      _ <- waitUntil(30.seconds)(llm.requests.get.map(_.nonEmpty))
      _ <- IO.sleep(1.second)
      after <- resources.sessionStore.getUiMessages(sid, 0, 0).map(_._1)
      reqs <- llm.requests.get
    yield Readings(before, after, reqs.map(requestText).mkString("\n"))
    program.guarantee(
      system.stopAll.handleErrorWith(_ => IO.unit) *>
        IO(nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)) *>
        IO(PathUtil.setDataRoot(originalRoot))
    )

  end probeEventTaskInbound

  test("① 真会话：event-task 触发只留 1 条注入气泡（改前 2 行）"):
    probeEventTaskInbound("rows").map { r =>
      assertEquals(r.before.size, 1, "前置：EventTaskService 的 schedule 注入行必须在场")
      assertEquals(
        r.after.size,
        1,
        "event-task 触发不得再发第二条注入泡（改前此处为 2：多一条 source=event-task 的重复气泡）"
      )
      assertEquals(r.after.map(_.asInstanceOf[UiMessage.User].source), List(Some("schedule")))
      assertEquals(userTexts(r.after), List(payload), "唯一一行正文逐字等于注入 payload")
      assert(r.modelBody.contains(payload), "前置：事件必须真的被 Agent 消费（未被 intake 去重吞掉）")
    }

  test("② 模型面零改：event-task 事件仍进入模型请求正文"):
    probeEventTaskInbound("model").map { r =>
      assert(r.modelBody.contains(payload), s"模型面必须仍收到 payload，实际请求正文：${r.modelBody.take(500)}")
      assert(r.modelBody.contains("E2E_SINGLE_BUBBLE"), "模型面必须仍收到任务标题")
    }

end EventTaskSingleBubbleSpec
