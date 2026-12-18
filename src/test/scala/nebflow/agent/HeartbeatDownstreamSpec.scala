package nebflow.agent

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.actor.ConsumeResult
import nebflow.shared.*

/**
 * Heartbeat (`StreamChunk.Heartbeat`, the proxy's SSE comment line) is
 * liveness-only: downstream aggregation and WS framing must be byte-identical
 * to a stream where the beat never happened.
 */
class HeartbeatDownstreamSpec extends CatsEffectSuite:

  private object Aggregator extends AgentStreamPipelines:
    def agg(chunks: List[StreamChunk]): ConsumeResult = aggregateChunks(chunks)

  private val heartbeatOnly = List[StreamChunk](StreamChunk.Heartbeat, StreamChunk.Heartbeat)

  test("aggregateChunks: heartbeat-only yields empty result (no text/thinking/tool/usage/stop/model)") {
    val cr = Aggregator.agg(heartbeatOnly)
    assertEquals(cr.text, "")
    assertEquals(cr.thinking, None)
    assertEquals(cr.toolCalls, Nil)
    assertEquals(cr.usage, None)
    assertEquals(cr.stopReason, None)
    assertEquals(cr.model, None)
    assertEquals(cr.contextWindow, None)
  }

  test("aggregateChunks: interleaved heartbeats leave content and usage untouched") {
    val usage = TokenUsage(inputTokens = 10, outputTokens = 4)
    val meta = LlmMeta("s", "a", "p", "m", 1)
    val chunks = List(
      StreamChunk.Heartbeat,
      StreamChunk.TextDelta("Hel"),
      StreamChunk.Heartbeat,
      StreamChunk.ThinkingDelta("th"),
      StreamChunk.Heartbeat,
      StreamChunk.Done(Some("end_turn"), Some(usage), Some(meta), Some(4096))
    )
    val cr = Aggregator.agg(chunks)
    assertEquals(cr.text, "Hel")
    assertEquals(cr.thinking, Some("th"))
    assertEquals(cr.usage, Some(usage))
    assertEquals(cr.stopReason, Some("end_turn"))
    assertEquals(cr.model, Some("p/m"))
    assertEquals(cr.contextWindow, Some(4096))
  }

  private def pipe(sink: io.circe.Json => IO[Unit]): fs2.Pipe[IO, StreamChunk, StreamChunk] =
    StreamBatching.pipe(
      sink,
      isSubagent = false,
      sessionId = Some("s-hb"),
      isAskMode = false,
      isCompactTurn = false,
      agentPath = "agent-hb"
    )

  test("StreamBatching: heartbeat-only stream emits zero WS frames") {
    for
      frames <- IO.ref(Vector.empty[Json])
      _ <- Stream.emits(heartbeatOnly).through(pipe(j => frames.update(_ :+ j))).compile.drain
      out <- frames.get
    yield assertEquals(out, Vector.empty[Json])
  }

  test("StreamBatching: heartbeat frames neither emit nor alter the text frame") {
    val stream = Stream(
      StreamChunk.Heartbeat,
      StreamChunk.TextDelta("x"),
      StreamChunk.Heartbeat,
      StreamChunk.Done(None, None, None, None)
    )
    for
      frames <- IO.ref(Vector.empty[Json])
      _ <- stream.through(pipe(j => frames.update(_ :+ j))).compile.drain
      out <- frames.get
    yield
      assertEquals(out.size, 1, s"only the text frame may be emitted, got $out")
      assertEquals(out.head.hcursor.downField("type").as[String].toOption, Some("textDelta"))
      assertEquals(out.head.hcursor.downField("delta").as[String].toOption, Some("x"))
  }

end HeartbeatDownstreamSpec
