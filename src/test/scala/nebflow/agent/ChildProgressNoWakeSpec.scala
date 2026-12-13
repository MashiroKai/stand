package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.actor.{ActorSystem, AgentCommand, AgentDef}
import nebflow.core.mail.SessionMailbox
import nebflow.shared.{ContentBlock, FallbackAttempt, LlmHandle, LlmRequest, LlmResponse, PathUtil, StreamChunk}

import scala.concurrent.duration.*

/**
 * 过程件不得唤醒父会话（2026-12-13 作者实机打回 P0，本批根治）。
 *
 * 病历（作者逐字）：「后台 Delegate 中间过程文本串流进根会话，强行触发根会话新 turn」
 * —— 热更到 `feat/base@48026bbfb` 重启后 11:36:27~11:44:25，在飞的三条后台 Delegate
 * 的工具间隙叙述（「Now let me implement …」「Now the helpers …」等 8 条）逐条落进根
 * 会话，且**每条都让根会话跑了一轮**，根会话因此连续回了 8 句
 * 「Noted (intermediate output from in-flight delegate; staying silent)」。
 *
 * 根因链（两件同批）：
 *   ① `ChildReport.body`（2026-12-11 块纪律等级修复批）把「无 `<report>` 块」从
 *      「不产进度件」翻成「**全文**产进度件」——后台产出形态本来就是纯叙述，于是
 *      每一个工具间隙都产出一件 `source="child-report" × eventType="progress"`；
 *   ② `AgentIdle` 的 ExternalEvent 分派链里，`child-report` 既不满足
 *      [[TurnBoundaryDrains.isSubagentResult]]（只认 `subtask|delegate`），也没有
 *      任何「过程件」判据 ⇒ 它掉进最后那条「immediate result」腿，走
 *      `pipeLlmCall(…, withNextLoopTurn)`：**每条过程叙述 = 一个完整 LLM turn**。
 *      `eventType="progress"` 自落地起只被生产、从无消费者据它分流。
 *
 * 契约（本 spec 钉死）：过程件 = 进上下文 + 上气泡，**不唤醒**；结局件照旧唤醒。
 * 负控：去掉 `AgentIdle` 的 `isProgressNotice` 分支 ⇒ 用例 ② 的 LLM 请求数 0 → 1。
 */
class ChildProgressNoWakeSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 120.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-child-progress-nowake"
  private val originalRoot: os.Path = PathUtil.dataRoot

  override def afterAll(): Unit = PathUtil.setDataRoot(originalRoot)

  private final class ScriptedLlm extends LlmHandle[IO]:
    val requests = cats.effect.Ref.unsafe[IO, List[LlmRequest]](Nil)

    def send(req: LlmRequest): IO[LlmResponse] =
      IO.raiseError(new RuntimeException("send not expected"))

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.eval(requests.update(rs => rs :+ req)) >>
        Stream(StreamChunk.TextDelta("ok"), StreamChunk.Done(None, None))
  end ScriptedLlm

  private def waitUntil(timeout: FiniteDuration, every: FiniteDuration = 25.millis)(cond: IO[Boolean]): IO[Unit] =
    def go(deadline: Long): IO[Boolean] =
      cond.flatMap {
        case true => IO.pure(true)
        case _ if System.currentTimeMillis() >= deadline => IO.pure(false)
        case false => IO.sleep(every) >> go(deadline)
      }
    go(System.currentTimeMillis() + timeout.toMillis).void

  private def progressEvent(body: String): AgentCommand.ExternalEvent =
    ChildReport.event("child-report:probe:1", body, "delegate-probe")

  // ═══════════════ 判据层：过程件与结局件的分界（纯函数） ═══════════════

  test("① 判据：child-report × progress = 过程件；结局件/冻结回执不是"):
    assert(
      TurnBoundaryDrains.isProgressNotice(progressEvent("Now let me implement the hardened section.")),
      "child-report × progress 必须是过程件（只进上下文 + 上气泡，不唤醒父会话）"
    )
    assert(
      !TurnBoundaryDrains.isSubagentResult(progressEvent("中间叙述")),
      "过程件绝不能被当成子代理结局件（否则会扣屏障槽、改变批次语义）"
    )
    val result = AgentCommand.ExternalEvent("delegate", "completed", "终态结果")
    assert(!TurnBoundaryDrains.isProgressNotice(result), "结局件不是过程件（照旧唤醒父会话）")
    assert(TurnBoundaryDrains.isSubagentResult(result), "结局件仍走子代理结果腿")
    val frozen = AgentCommand.ExternalEvent("delegate", "frozen", "冻结回执")
    assert(!TurnBoundaryDrains.isProgressNotice(frozen), "冻结回执不是过程件")
    assert(!TurnBoundaryDrains.isSubagentResult(frozen), "冻结回执仍不是结局件（错误冻结批口径不变）")

  test("② 真会话层：过程件不产生 LLM turn，但确实进了上下文"):
    // 每次运行一个全新数据根（同 sid + 残留 data 根会让上一轮的转录混进本轮请求，
    // 判据就不再是可复现读数——负控那次正是这样才假红）。
    val runName = s"progress-nowake-${System.nanoTime()}"
    val sid = s"child-progress-nowake-$runName"
    val ws = tempRoot / runName
    os.remove.all(ws)
    os.makeDir.all(ws)
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tempRoot / s"data-$runName")
    val system = ActorSystem(s"child-progress-nowake-$runName")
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
      agent <- system.spawn(
        AgentActor(
          agentDef = AgentDef(
            name = "ProgressProbe",
            description = "child progress no-wake probe",
            tools = Nil,
            systemPrompt = ""
          ),
          resources = resources,
          wsSend = (_: Json) => IO.unit,
          depth = 0,
          parentRef = None,
          sessionId = Some(sid),
          sessionName = Some("ProgressProbe"),
          safetyMode = "auto-all"
        ),
        sid
      )
      // ① 喂一条与真机同形的过程件（后台工具间隙叙述）
      _ <- agent ! progressEvent("Now let me implement the hardened S5-mobile section with real hit-testing.")
      _ <- IO.sleep(1200.millis)
      afterProgress <- llm.requests.get
      // ② 再喂一条结局件：唤醒腿零改动（同一会话的下一个 turn 照常发生）
      _ <- agent ! AgentCommand.ExternalEvent("delegate", "completed", "终态结果：任务完成")
      _ <- waitUntil(30.seconds)(llm.requests.get.map(_.length >= 1))
      afterResult <- llm.requests.get
      contextBody = afterResult.headOption
        .map { req =>
          req.messages
            .map(_.content)
            .flatMap {
              case Right(blocks) => blocks.collect { case ContentBlock.Text(t) => t }
              case Left(t) => List(t)
            }
            .mkString("\n")
        }
        .getOrElse("")
    yield (afterProgress.size, afterResult.size, contextBody)
    program.attempt
      .flatMap(outcome => IO(nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)).as(outcome))
      .flatMap(outcome => IO.fromEither(outcome))
      .map { case (progressTurns, resultTurns, contextBody) =>
        assertEquals(
          progressTurns,
          0,
          "过程件不得产生 LLM turn（负控：撤掉 AgentIdle 的 isProgressNotice 分支 ⇒ 此读数 0 → 1，根会话被迫回一句「Noted (…)」）"
        )
        assert(
          resultTurns >= 1,
          s"结局件必须照旧唤醒父会话（读数 $resultTurns）——本批只削过程件，不动终态腿"
        )
        assert(
          contextBody.contains("hardened S5-mobile section"),
          "过程正文必须留在模型上下文里（过程件是「进上下文 + 上气泡」，不是丢弃）"
        )
      }

  // ═══════════════ 邮箱腿（2026-12-13 二批 · 真机复发路径）═══════════════
  // 一批只在 **直投腿**（`agent ! ExternalEvent`）上封了过程件；真机的过程件走的却是
  // **磁盘邮箱腿**（P3 邮箱化批：`mailOnce` 入箱 → 门铃 `MailboxArrived` → W5 扫箱 →
  // `MailboxDrain.injectIdleTurn` 无条件 pipeLlmCall）。实证 = 2026-12-13 14:28:45.428
  // 日志 `Nebula-d7c3cb54 … event=mailbox-drained detail=events=1 takenSub=0
  // outstanding=0 sources=child-report/progress`，紧接 `.440 pilogic-run-started`。
  // 本用例钉的正是这条腿：入箱 + 门铃 ⇒ 0 次 LLM 请求，且正文进了上下文（不丢）。
  // 负控：撤掉 `MailboxDrain.injectIdleTurn` 的 splitProgressNotices 分流 ⇒ 读数 0 → 1。
  test("③ 邮箱腿：过程件经磁盘邮箱 + 门铃到达也不产生 LLM turn（正文仍进上下文）"):
    val runName = s"mailbox-progress-nowake-${System.nanoTime()}"
    val sid = s"child-progress-mailbox-$runName"
    val ws = tempRoot / runName
    os.remove.all(ws)
    os.makeDir.all(ws)
    val prevLlmLog = nebflow.core.LlmLogWriter.isEnabled
    nebflow.core.LlmLogWriter.setEnabled(false)
    PathUtil.setDataRoot(tempRoot / s"data-$runName")
    val system = ActorSystem(s"child-progress-mailbox-$runName")
    val llm = new ScriptedLlm
    val body = "Our worktree HEAD is 1264 commits behind feat/base — I'll branch off the mandated base first."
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
      agent <- system.spawn(
        AgentActor(
          agentDef = AgentDef(
            name = "ProgressMailboxProbe",
            description = "child progress mailbox no-wake probe",
            tools = Nil,
            systemPrompt = ""
          ),
          resources = resources,
          wsSend = (_: Json) => IO.unit,
          depth = 0,
          parentRef = None,
          sessionId = Some(sid),
          sessionName = Some("ProgressMailboxProbe"),
          safetyMode = "auto-all"
        ),
        sid
      )
      // ① 真机形态：过程件不入直投面，投进**磁盘邮箱**（mailOnce = 唯一入队口）
      enqueued <- SessionMailbox.mailOnce(sid, progressEvent(body), "progress", s"child-report:probe:$runName")
      _ = assert(
        enqueued.isInstanceOf[SessionMailbox.MailResult.Enqueued],
        s"过程件必须真的入了箱（读数 $enqueued；Failed/AlreadyPresent 会让本用例失去判据面）"
      )
      // ② 门铃 = W5 唤醒点（真机由 MailboxProducer 打）
      _ <- agent ! AgentCommand.MailboxArrived
      _ <- IO.sleep(1200.millis)
      afterNotice <- llm.requests.get
      // ③ 再喂一条结局件：唤醒腿零改动，且其上下文必须含已吸收的过程正文
      _ <- agent ! AgentCommand.ExternalEvent("delegate", "completed", "终态结果：任务完成")
      _ <- waitUntil(30.seconds)(llm.requests.get.map(_.length >= 1))
      afterResult <- llm.requests.get
      contextBody = afterResult.headOption
        .map { req =>
          req.messages
            .map(_.content)
            .flatMap {
              case Right(blocks) => blocks.collect { case ContentBlock.Text(t) => t }
              case Left(t) => List(t)
            }
            .mkString("\n")
        }
        .getOrElse("")
    yield (afterNotice.size, afterResult.size, contextBody)
    program.attempt
      .flatMap(outcome => IO(nebflow.core.LlmLogWriter.setEnabled(prevLlmLog)).as(outcome))
      .flatMap(outcome => IO.fromEither(outcome))
      .map { case (noticeTurns, resultTurns, contextBody) =>
        assertEquals(
          noticeTurns,
          0,
          "邮箱腿的过程件不得产生 LLM turn（负控：撤掉 injectIdleTurn 的分流 ⇒ 此读数 0 → 1，父会话被强行开轮）"
        )
        assert(resultTurns >= 1, s"结局件必须照旧唤醒父会话（读数 $resultTurns）——本批只削过程件")
        assert(
          contextBody.contains("1264 commits behind"),
          "过程正文必须留在模型上下文里（吸收 ≠ 丢弃：物理入箱件已被 unlink，状态必须接住）"
        )
      }
end ChildProgressNoWakeSpec
