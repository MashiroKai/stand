package nebflow.llm

import cats.effect.IO
import cats.effect.syntax.all.*
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.core.LlmLogWriter
import nebflow.shared.*

import scala.concurrent.duration.*

/**
 * SSE comment-line heartbeat liveness (2026-12-18, kimi first-token incident).
 *
 * Semantics pinned here:
 *   - a heartbeat renews the watchdog's silence timer but never marks the
 *     first real chunk as seen (phase 1 keeps the first-token window);
 *   - heartbeats cannot renew forever: the first-token wall-clock cap fails
 *     the attempt just like a first-token timeout;
 *   - without heartbeats the old first-token / inactivity behavior is
 *     unchanged;
 *   - heartbeats carry no content and never enter usage accounting or the
 *     per-event SSE log.
 *
 * Durations are scaled down (100×: 10s → 100ms, 90s → 900ms) — no long real
 * sleeps. NO real network here (the end-to-end mock-server leg lives in
 * HeartbeatLivenessSpec).
 */
class StreamWatchdogHeartbeatSpec extends CatsEffectSuite:

  override val munitIOTimeout = 30.seconds

  private def run(
    stream: fs2.Stream[IO, StreamChunk],
    firstToken: FiniteDuration,
    subsequent: FiniteDuration,
    wallCap: Option[FiniteDuration] = None
  ): Either[Throwable, List[StreamChunk]] =
    stream
      .through(
        LlmInterface.inactivityTimeout(
          firstToken,
          subsequent,
          isHeartbeat = (c: StreamChunk) => c == StreamChunk.Heartbeat,
          firstTokenWallClockCap = wallCap
        )
      )
      .compile
      .toList
      .attempt
      .timeoutTo(5.seconds, IO.pure(Left(new java.util.concurrent.TimeoutException("spec-guard"))))
      .unsafeRunSync()

  private def errMsg(e: Either[Throwable, ?]): String =
    e.fold(e => Option(e.getMessage).getOrElse(e.getClass.getName), _ => "")

  // ── Phase 1 + heartbeat ───────────────────────────────────────────────

  test("heartbeat every 100ms keeps phase 1 alive; first token at 1500ms arrives with intact content") {
    // Scaled 100×: heartbeat every 10s × 14, first token at 150s (1.5s),
    // firstToken window 90s → 900ms, subsequent 120s → 1200ms, wall cap 600s → 6s.
    val heartbeats = fs2.Stream.awakeEvery[IO](100.millis).take(14).as(StreamChunk.Heartbeat)
    val firstToken = fs2.Stream.eval(IO.sleep(100.millis)).as(StreamChunk.TextDelta("body"))
    val done = fs2.Stream.emit(StreamChunk.Done(None, None, None, None))
    val result = run(heartbeats ++ firstToken ++ done, 900.millis, 1200.millis, Some(6.seconds))
    result match
      case Right(chunks) =>
        assertEquals(chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString, "body")
        assertEquals(chunks.count(_ == StreamChunk.Heartbeat), 14)
        assert(chunks.last.isInstanceOf[StreamChunk.Done], s"expected Done last, got ${chunks.last}")
      case Left(e) => fail(s"heartbeat stream must not time out: $e")
  }

  test("no heartbeat: first-token timeout still fires (behavior unchanged)") {
    val stream = fs2.Stream.eval(IO.sleep(3.seconds)).as(StreamChunk.TextDelta("late"))
    val t0 = System.nanoTime()
    val result = run(stream, 400.millis, 2.seconds, Some(60.seconds))
    val elapsedMs = (System.nanoTime() - t0) / 1000000L
    assert(result.isLeft, "no-heartbeat stream must time out in phase 1")
    result match
      case Left(_: java.util.concurrent.TimeoutException) => ()
      case other => fail(s"expected TimeoutException, got $other")
    assert(errMsg(result).contains("no response"), s"first-token message expected, got: ${errMsg(result)}")
    assert(elapsedMs < 2000L, s"must fail at the first-token window, took ${elapsedMs}ms")
  }

  test("heartbeats forever but wall-clock cap exceeded → timeout (heartbeat cannot renew forever)") {
    val stream = fs2.Stream.awakeEvery[IO](100.millis).as(StreamChunk.Heartbeat)
    val t0 = System.nanoTime()
    val result = run(stream, 1.second, 2.seconds, Some(1200.millis))
    val elapsedMs = (System.nanoTime() - t0) / 1000000L
    assert(result.isLeft, "wall-clock cap must fail a heartbeat-only stream")
    result match
      case Left(_: java.util.concurrent.TimeoutException) => ()
      case other => fail(s"expected TimeoutException, got $other")
    assert(errMsg(result).contains("wall-clock cap"), s"wall-clock message expected, got: ${errMsg(result)}")
    assert(elapsedMs < 4000L, s"wall-clock cap fired late: ${elapsedMs}ms")
  }

  test("heartbeat does NOT flip gotFirst: first-token duration is not swapped for the inactivity window") {
    // firstToken = 700ms, subsequent = 10s. Two heartbeats then silence (no real
    // chunk). If a heartbeat wrongly set gotFirst, the guard would wait the 10s
    // phase-2 window; correct behavior fires the first-token timeout at ~1s.
    val stream =
      fs2.Stream.emit(StreamChunk.Heartbeat) ++
        fs2.Stream.eval(IO.sleep(100.millis)).as(StreamChunk.Heartbeat) ++
        fs2.Stream.never[IO]
    val t0 = System.nanoTime()
    val result = run(stream, 700.millis, 10.seconds, None)
    val elapsedMs = (System.nanoTime() - t0) / 1000000L
    assert(result.isLeft, "stream must time out in phase 1")
    assert(errMsg(result).contains("no response"), s"phase-1 message expected, got: ${errMsg(result)}")
    assert(!errMsg(result).contains("inactive"), s"phase-2 message leaked: ${errMsg(result)}")
    assert(!errMsg(result).contains("spec-guard"), s"test guard fired (phase-2 swap?): ${errMsg(result)}")
    assert(elapsedMs < 3000L, s"first-token window must apply, took ${elapsedMs}ms")
  }

  // ── Phase 2 + heartbeat ───────────────────────────────────────────────

  test("after first token, heartbeats keep a gap longer than the inactivity window alive") {
    // subsequent 300ms, heartbeats every 80ms for 10 beats (800ms gap) then "b".
    val stream =
      fs2.Stream.emit(StreamChunk.TextDelta("a")) ++
        fs2.Stream.awakeEvery[IO](80.millis).take(10).as(StreamChunk.Heartbeat) ++
        fs2.Stream.emit(StreamChunk.TextDelta("b"))
    val result = run(stream, 1.second, 300.millis, Some(10.seconds))
    result match
      case Right(chunks) =>
        assertEquals(chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString, "ab")
        assertEquals(chunks.count(_ == StreamChunk.Heartbeat), 10)
      case Left(e) => fail(s"phase-2 heartbeat gap must not time out: $e")
  }

  // ── Config + defaults ────────────────────────────────────────────────

  test("firstTokenWallClockCapSec: default 600s, config decodes, 0/absent → default") {
    assertEquals(Defaults.LlmFirstTokenWallClockCapSec, 600)
    io.circe.parser.decode[NebflowServiceConfig](
      """{"llm":{"providers":{},"streamTimeouts":{"firstTokenWallClockCapSec":120}}}"""
    ) match
      case Right(cfg) => assertEquals(cfg.llm.streamTimeouts.flatMap(_.firstTokenWallClockCapSec), Some(120))
      case Left(e) => fail(s"config parse failed: $e")
    io.circe.parser.decode[NebflowServiceConfig]("""{"llm":{"providers":{}}}""") match
      case Right(cfg) => assert(cfg.llm.streamTimeouts.isEmpty)
      case Left(e) => fail(s"config parse failed: $e")

    assertEquals(LlmInterface.resolveFirstTokenWallClockCap(None), 600.seconds)
    assertEquals(LlmInterface.resolveFirstTokenWallClockCap(Some(0)), 600.seconds)
    assertEquals(LlmInterface.resolveFirstTokenWallClockCap(Some(120)), 120.seconds)

    val prevCap = LlmInterface.firstTokenWallClockCapOverride
    val prevNoProgress = LlmInterface.noProgressTimeoutOverride
    val prevStream = LlmInterface.streamInactivityOverride
    try
      LlmInterface.applyStreamTimeouts(None, None, None, Some(0))
      assertEquals(LlmInterface.firstTokenWallClockCapOverride, Some(600.seconds))
      LlmInterface.applyStreamTimeouts(None, None, None, Some(120))
      assertEquals(LlmInterface.firstTokenWallClockCapOverride, Some(120.seconds))
      LlmInterface.applyStreamTimeouts(None, None, None, None)
      assertEquals(LlmInterface.firstTokenWallClockCapOverride, None)
    finally
      LlmInterface.firstTokenWallClockCapOverride = prevCap
      LlmInterface.noProgressTimeoutOverride = prevNoProgress
      LlmInterface.streamInactivityOverride = prevStream
    end try
  }

  // ── Downstream: usage + SSE log ──────────────────────────────────────

  test("Heartbeat does not enter usage accounting") {
    CacheAttribution.resetForTest()
    CacheAttribution.attributionLogSink = _ => ()
    val usage = TokenUsage(inputTokens = 10, outputTokens = 5)
    val input = List[StreamChunk](StreamChunk.Heartbeat, StreamChunk.Done(None, Some(usage), None, None))
    val output = CacheAttribution
      .accountStream(fs2.Stream.emits(input).covary[IO], "s", "p", "m", Some("hb-usage"))
      .compile
      .toList
      .unsafeRunSync()
    assertEquals(output, input)
    assertEquals(CacheAttribution.snapshot.business.requests, 1L)

    // Heartbeat-only stream (no Done) records no usage at all.
    CacheAttribution.resetForTest()
    CacheAttribution
      .accountStream(
        fs2.Stream.emits(List[StreamChunk](StreamChunk.Heartbeat)).covary[IO],
        "s",
        "p",
        "m",
        Some("hb-only")
      )
      .compile
      .drain
      .unsafeRunSync()
    assertEquals(CacheAttribution.snapshot.business.requests, 0L)
  }

  test("Heartbeat produces no per-event SSE log line") {
    val encoder = new LlmLogWriter.StreamEventEncoder("req-hb", "agent-hb")
    assertEquals(encoder.encode(StreamChunk.Heartbeat, None), Nil)
    val done = StreamChunk.Done(None, None, None, None)
    assertEquals(encoder.encode(done, None).size, 1)
  }

end StreamWatchdogHeartbeatSpec
