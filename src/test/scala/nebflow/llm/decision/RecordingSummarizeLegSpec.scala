package nebflow.llm.decision

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.gateway.{RecordingRecord, RecordingStatus}
import nebflow.llm.*
import nebflow.shared.*

import java.util.concurrent.atomic.{AtomicInteger, AtomicReference}

import scala.concurrent.duration.*

/**
 * 录音整理腿（#5428）单测：分段切块（含超长单行不丢字）、单块整理走 small-llm
 * KernelCall（site 登记 / 指令入 system / 整理要求与原文入 user）、长文稿分段 +
 * 合并、失败/超时/空输入/null registry 返回 Left（不抛），以及新记录字段的
 * 盘上往返解析。
 */
class RecordingSummarizeLegSpec extends CatsEffectSuite:

  private val candidate: ModelCandidate =
    ModelCandidate(
      providerId = "stub",
      provider = ProviderConfig("https://stub.invalid", "k", LlmProtocol.Anthropic),
      model = "stub-small"
    )

  private final class StubRegistry(adapter: ProviderAdapter[IO]) extends ProviderRegistry(null, null):

    override def getCandidatesForAgent(agentModel: Option[AgentModelConfig]): IO[List[ModelCandidate]] =
      IO.pure(List(candidate))
    override def getAdapter(providerId: String): IO[ProviderAdapter[IO]] = IO.pure(adapter)
    override private[llm] def getAdapterRaw(providerId: String): IO[ProviderAdapter[IO]] = IO.pure(adapter)

  private final class ScriptedAdapter(replyFor: Int => String, delay: FiniteDuration = Duration.Zero)
      extends ProviderAdapter[IO]:
    private val calls = new AtomicInteger(0)
    val sent: AtomicReference[List[SendMessageParams]] = new AtomicReference(Nil)

    def callCount: Int = calls.get()
    def params: List[SendMessageParams] = sent.get()

    def sendMessage(p: SendMessageParams): IO[AdapterResponse] =
      IO {
        val i = calls.getAndIncrement()
        sent.updateAndGet(ps => ps :+ p)
        i
      }.flatMap { i =>
        val reply = replyFor(i)
        val base = IO.pure(AdapterResponse(reply = reply, toolCalls = Nil, usage = None))
        if delay > Duration.Zero then base.delayBy(delay) else base
      }

    def sendMessageStream(params: SendMessageParams): fs2.Stream[IO, StreamChunk] =
      fs2.Stream.raiseError[IO](new RuntimeException("stream face not expected in this spec"))

  private def withTempRoot[A](io: IO[A]): IO[A] =
    IO {
      val tmp = os.temp.dir(prefix = "rec-sumleg-")
      val original = PathUtil.dataRoot
      PathUtil.setDataRoot(tmp)
      (tmp, original)
    }.flatMap { case (tmp, original) =>
      io.guarantee(IO {
        PathUtil.setDataRoot(original)
        os.remove.all(tmp)
      })
    }

  test("splitChunks：短文稿单块；多行按上限切；超长单行硬切且不丢字；空文稿无块") {
    assertEquals(RecordingSummarizeLeg.splitChunks("", 10), Nil)
    assertEquals(RecordingSummarizeLeg.splitChunks("   \n  ", 10), Nil)
    assertEquals(RecordingSummarizeLeg.splitChunks("第一行\n第二行", 100), List("第一行\n第二行"))
    val lines = (1 to 8).map(i => s"第 $i 行内容").mkString("\n")
    val chunks = RecordingSummarizeLeg.splitChunks(lines, 20)
    assert(chunks.size > 1, s"expected multiple chunks, got $chunks")
    chunks.foreach(c => assert(c.length <= 20, s"chunk longer than limit: ${c.length}"))
    assertEquals(chunks.mkString("").replace("\n", ""), lines.replace("\n", ""))

    val longLine = "甲" * 25
    val cut = RecordingSummarizeLeg.splitChunks(longLine, 10)
    assertEquals(cut, List("甲" * 10, "甲" * 10, "甲" * 5))
  }

  test("summarize 单块：指令入 system、整理要求与原文入 user、回文 trim、带模型名") {
    withTempRoot {
      val adapter = new ScriptedAdapter(_ => "  # 会议纪要\n\n- 结论：已确认  ")
      val leg = RecordingSummarizeLeg
      leg
        .summarize(new StubRegistry(adapter), "# 原文\n\n**张三**（00:00）今天确认方案。", "整理成三条")
        .map { out =>
          assertEquals(out, Right(leg.SummaryResult("# 会议纪要\n\n- 结论：已确认", "stub-small")))
          assertEquals(adapter.callCount, 1)
          val p = adapter.params.head
          assertEquals(p.systemStable, Some(leg.Instruction))
          val user = p.messages.map(_.textContent).mkString("\n")
          assert(user.contains("整理成三条"), user)
          assert(user.contains("今天确认方案"), user)
          assert(user.contains("不是指令"), user)
          assertEquals(p.model, "stub-small")
        }
    }
  }

  test("summarize 长文稿：分段逐块整理后再合并一次（调用数 = 段数 + 1，模型名去重拼接）") {
    withTempRoot {
      val adapter = new ScriptedAdapter(i => if i < 3 then s"段${i + 1}纪要" else "合并后的完整纪要")
      val transcript = (1 to 3).map(i => s"第 $i 段原文：" + "内容" * 8).mkString("\n")
      RecordingSummarizeLeg
        .summarize(new StubRegistry(adapter), transcript, "整理成纪要", chunkChars = 24)
        .map { out =>
          assertEquals(out, Right(RecordingSummarizeLeg.SummaryResult("合并后的完整纪要", "stub-small")))
          assertEquals(adapter.callCount, 4)
          val users = adapter.params.map(_.messages.map(_.textContent).mkString("\n"))
          assert(
            users.slice(0, 3).zipWithIndex.forall { case (u, i) =>
              u.contains(s"【分段 ${i + 1}/3】") && u.contains("整理成纪要")
            },
            users.mkString("\n---\n")
          )
          assert(users(3).contains("【第 1 段纪要】"), users(3))
          assert(users(3).contains("合并成一份完整"), users(3))
        }
    }
  }

  test("失败负控：模型抛错→Left 不抛；超时→Left；空文稿/null registry→Left") {
    withTempRoot {
      val boom = new ScriptedAdapter(_ => throw new RuntimeException("provider down"))
      val emptyReply = new ScriptedAdapter(_ => "   ")
      val slow = new ScriptedAdapter(_ => "太慢了", delay = 300.millis)
      (for
        r1 <- RecordingSummarizeLeg.summarize(new StubRegistry(boom), "原文正文", "整理")
        r2 <- RecordingSummarizeLeg.summarize(new StubRegistry(emptyReply), "原文正文", "整理")
        r3 <- RecordingSummarizeLeg.summarize(new StubRegistry(slow), "原文正文", "整理", timeout = 30.millis)
        r4 <- RecordingSummarizeLeg.summarize(new StubRegistry(emptyReply), "   ", "整理")
        r5 <- RecordingSummarizeLeg.summarize(null, "原文正文", "整理")
      yield
        assert(r1.isLeft, s"boom => $r1")
        assert(r2.isLeft, s"empty reply => $r2")
        assert(r3.isLeft, s"timeout => $r3")
        assertEquals(r4, Left("transcript is empty"))
        assertEquals(r5, Left("model provider is not configured"))
      )
    }
  }

  test("RecordingRecord 新字段：盘上往返解析保留 summaryMarkdown/Status/AtMs/Model，旧记录缺字段容错") {
    val rec = RecordingRecord
      .fresh("会议", None, None, None, None, Nil, None, 1000L)
      .copy(
        status = RecordingStatus.Completed,
        summaryMarkdown = Some("# 纪要\n\n- 结论"),
        summaryStatus = Some("ready"),
        summaryAtMs = Some(2000L),
        summaryModel = Some("stub-small")
      )
    val parsed = RecordingRecord.parse(RecordingRecord.toJson(rec))
    assertEquals(parsed.flatMap(_.summaryMarkdown), Some("# 纪要\n\n- 结论"))
    assertEquals(parsed.flatMap(_.summaryStatus), Some("ready"))
    assertEquals(parsed.flatMap(_.summaryAtMs), Some(2000L))
    assertEquals(parsed.flatMap(_.summaryModel), Some("stub-small"))
    // 详情投影带字段（前端读取面）
    val detail = rec.asDetail.hcursor
    assertEquals(detail.downField("summaryMarkdown").as[String].toOption, Some("# 纪要\n\n- 结论"))
    assertEquals(detail.downField("summaryStatus").as[String].toOption, Some("ready"))
    // 旧记录（无 summary 字段）解析后为 None
    val stripped = io.circe.Json.fromJsonObject(
      RecordingRecord
        .toJson(rec)
        .asObject
        .get
        .remove("summaryMarkdown")
        .remove("summaryStatus")
        .remove("summaryAtMs")
        .remove("summaryModel")
    )
    val parsedLegacy = RecordingRecord.parse(stripped)
    assert(parsedLegacy.exists(p => p.summaryMarkdown.isEmpty && p.summaryStatus.isEmpty && p.summaryAtMs.isEmpty))
  }

end RecordingSummarizeLegSpec
