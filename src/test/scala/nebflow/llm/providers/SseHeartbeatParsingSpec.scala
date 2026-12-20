package nebflow.llm.providers

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.llm.SendMessageParams
import nebflow.shared.*
import sttp.capabilities.fs2.Fs2Streams
import sttp.client4.{GenericRequest, Response, StreamBackend}

import scala.jdk.CollectionConverters.*

/**
 * SSE comment-line heartbeat parsing (2026-12-18, kimi first-token incident):
 * the local proxy writes `: keep-alive\n\n` (SSE spec comment line) while the
 * upstream is silent. Both protocol adapters must parse it as a content-less
 * `StreamChunk.Heartbeat`, keep the relative order with data frames intact,
 * and never log per-heartbeat INFO/WARN lines.
 */
class SseHeartbeatParsingSpec extends CatsEffectSuite:

  /** Minimal in-memory StreamBackend serving a canned SSE body. */
  private class CannedSseBackend(body: fs2.Stream[IO, Byte]) extends StreamBackend[IO, Fs2Streams[IO]]:

    def send[T](
      request: GenericRequest[T, Fs2Streams[IO] & sttp.capabilities.Effect[IO]]
    ): IO[Response[T]] =
      IO.pure(
        Response(
          Right(body).asInstanceOf[T],
          sttp.model.StatusCode.Ok,
          "",
          Nil
        )
      )

    def monad: sttp.monad.MonadError[IO] =
      new sttp.client4.impl.cats.CatsMonadError[IO](using IO.asyncForIO)
    def close(): IO[Unit] = IO.unit

  end CannedSseBackend

  private def bytes(s: String): fs2.Stream[IO, Byte] =
    fs2.Stream.emit[IO, String](s).through(fs2.text.utf8.encode)

  private def openAiAdapter(body: fs2.Stream[IO, Byte]): OpenAiAdapter =
    new OpenAiAdapter("https://api.example.com/v1", "k", new CannedSseBackend(body))

  private def anthropicAdapter(body: fs2.Stream[IO, Byte]): AnthropicAdapter =
    new AnthropicAdapter("https://api.example.com", "k", new CannedSseBackend(body))

  private val params = SendMessageParams(
    List(Message(MessageRole.User, Left("hello"))),
    "m1",
    sessionId = Some("s-heartbeat-parse"),
    agentId = Some("a-heartbeat-parse")
  )

  private def openAiData(content: String): String =
    s"""data: {"choices":[{"delta":{"content":"$content"}}]}"""

  private def anthropicText(text: String): String =
    s"""event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"$text"}}"""

  private def captureInfoPlusLogs[A](f: => IO[A]): IO[(A, List[String])] =
    val loggers = List("stand.llm.openai", "stand.llm.anthropic").map(n =>
      org.slf4j.LoggerFactory.getLogger(n).asInstanceOf[ch.qos.logback.classic.Logger]
    )
    val appender = new ch.qos.logback.core.read.ListAppender[ch.qos.logback.classic.spi.ILoggingEvent]
    IO.delay {
      appender.start()
      loggers.foreach(_.addAppender(appender))
    }.bracket { _ =>
      f.map(a =>
        a -> appender.list.asScala.toList
          .filter(_.getLevel.isGreaterOrEqual(ch.qos.logback.classic.Level.INFO))
          .map(_.getFormattedMessage)
      )
    } { _ => IO.delay(loggers.foreach(_.detachAppender(appender))) }

  private def frameLines(frames: List[String]): String =
    frames.map(f => s"$f\n\n").mkString

  test("OpenAI SSE: comment lines interleaved with data lines yield Heartbeat in order, content intact") {
    val body = frameLines(
      List(
        ": keep-alive",
        openAiData("Hel"),
        ": keep-alive",
        ":",
        openAiData("lo"),
        "data: [DONE]"
      )
    )
    val expected = List[StreamChunk](
      StreamChunk.Heartbeat,
      StreamChunk.TextDelta("Hel"),
      StreamChunk.Heartbeat,
      StreamChunk.Heartbeat,
      StreamChunk.TextDelta("lo")
    )
    openAiAdapter(bytes(body)).sendMessageStream(params).compile.toList.map { chunks =>
      assertEquals(chunks, expected)
      val text = chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString
      assertEquals(text, "Hello")
      assert(!text.contains("keep-alive"), s"comment text leaked into content: $text")
    }
  }

  test("OpenAI SSE: comment-only input yields Heartbeat frames and no content chunks") {
    val body = frameLines(List(": keep-alive", ":", ": keep-alive"))
    openAiAdapter(bytes(body)).sendMessageStream(params).compile.toList.map { chunks =>
      assertEquals(chunks, List(StreamChunk.Heartbeat, StreamChunk.Heartbeat, StreamChunk.Heartbeat))
      assert(chunks.forall(_ == StreamChunk.Heartbeat), s"expected only Heartbeat, got $chunks")
      val text = chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString
      val thinking = chunks.collect { case StreamChunk.ThinkingDelta(d) => d }.mkString
      assertEquals(text, "")
      assertEquals(thinking, "")
      assert(!chunks.exists(_.isInstanceOf[StreamChunk.Done]), s"comment-only stream must not synthesize Done: $chunks")
    }
  }

  test("Anthropic SSE: comment lines interleaved with event/data frames yield Heartbeat in order, content intact") {
    val body = frameLines(
      List(
        ": keep-alive",
        """event: message_start""" + "\n" + """data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":0}}}""",
        anthropicText("Hel"),
        ": keep-alive",
        anthropicText("lo"),
        ":",
        """event: message_delta""" + "\n" + """data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}"""
      )
    )
    anthropicAdapter(bytes(body)).sendMessageStream(params).compile.toList.map { chunks =>
      assertEquals(
        chunks.take(5),
        List[StreamChunk](
          StreamChunk.Heartbeat,
          StreamChunk.TextDelta("Hel"),
          StreamChunk.Heartbeat,
          StreamChunk.TextDelta("lo"),
          StreamChunk.Heartbeat
        )
      )
      chunks.last match
        case StreamChunk.Done(stopReason, usage, _, _) =>
          assertEquals(stopReason, Some("end_turn"))
          assertEquals(usage.map(_.outputTokens), Some(2))
        case other => fail(s"expected terminal Done, got $other")
      val text = chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString
      assertEquals(text, "Hello")
    }
  }

  test("Anthropic SSE: comment-only input yields only Heartbeat frames") {
    val body = frameLines(List(": keep-alive", ":"))
    anthropicAdapter(bytes(body)).sendMessageStream(params).compile.toList.map { chunks =>
      assertEquals(chunks, List(StreamChunk.Heartbeat, StreamChunk.Heartbeat))
      assertEquals(chunks.collect { case StreamChunk.TextDelta(d) => d }, Nil)
      assert(!chunks.exists(_.isInstanceOf[StreamChunk.Done]), s"comment-only stream must not synthesize Done: $chunks")
    }
  }

  test("comment-line heartbeats never log at INFO or above (both adapters)") {
    val onlyComments = bytes(frameLines(List(": keep-alive", ": keep-alive", ": keep-alive")))
    val program = for
      _ <- openAiAdapter(onlyComments).sendMessageStream(params).compile.toList
      _ <- anthropicAdapter(onlyComments).sendMessageStream(params).compile.toList
    yield ()
    captureInfoPlusLogs(program).map { case (_, logs) =>
      assertEquals(logs, Nil, s"heartbeats must not log at INFO+: $logs")
    }
  }

end SseHeartbeatParsingSpec
