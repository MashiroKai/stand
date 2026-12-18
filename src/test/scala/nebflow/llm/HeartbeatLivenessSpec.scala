package nebflow.llm

import cats.effect.IO
import cats.effect.kernel.Outcome
import cats.effect.syntax.all.*
import cats.effect.unsafe.implicits.global
import cats.effect.Ref
import cats.syntax.all.*
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import munit.CatsEffectSuite
import nebflow.shared.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.concurrent.{CountDownLatch, TimeUnit}

import scala.concurrent.duration.*
import scala.util.Try

/**
 * End-to-end heartbeat liveness through the real LlmInterface pipeline
 * (mock upstream = Anthropic protocol, streaming SSE):
 *
 *   T1  heartbeats keep a first-token wait longer than the first-token window
 *       alive; the real body arrives intact.
 *   T2  a heartbeat never triggers markUp (the winner/health reset only fires
 *       on real content chunks).
 *   T3  a heartbeat-only stream (no content chunk, no Done) still fails as
 *       "Stream completed with no content" — no empty assistant completion.
 *
 * No real network: 127.0.0.1 mock HttpServer; all waits are scaled to
 * hundreds of milliseconds.
 */
class HeartbeatLivenessSpec extends CatsEffectSuite:

  override val munitIOTimeout = 60.seconds

  private val messageStart =
    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_mock\",\"usage\":{\"input_tokens\":10,\"output_tokens\":0}}}\n\n"
  private val keepAlive = ": keep-alive\n\n"
  private def textDelta(t: String): String =
    s"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"$t\"}}\n\n"
  private val okTail =
    Seq(
      "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
      "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n",
      "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
      "data: [DONE]\n\n"
    ).mkString

  private def startServer(handler: HttpExchange => Unit): IO[HttpServer] =
    IO.blocking {
      val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
      server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool())
      server.createContext(
        "/v1/messages",
        (exchange: HttpExchange) =>
          try
            val _ = exchange.getRequestBody.readAllBytes()
            handler(exchange)
          finally exchange.close()
      )
      server.start()
      server
    }

  private def openSse(exchange: HttpExchange): java.io.OutputStream =
    exchange.getResponseHeaders.add("Content-Type", "text/event-stream")
    exchange.sendResponseHeaders(200, 0)
    exchange.getResponseBody

  private def write(os: java.io.OutputStream, s: String): Unit =
    os.write(s.getBytes(StandardCharsets.UTF_8))
    os.flush()

  private def mkConfig(port: Int): NebflowServiceConfig =
    NebflowServiceConfig(
      llm = ServiceLlmConfig(
        providers = Map(
          "b" -> ProviderConfig(
            baseUrl = s"http://127.0.0.1:$port",
            apiKey = "test",
            protocol = LlmProtocol.Anthropic,
            models = List(ModelConfig("m1"))
          )
        )
      )
    )

  private def isDown(states: Map[String, HealthState], ref: String): Boolean =
    states.get(ref).exists {
      case HealthState.Down(_, _) => true
      case _ => false
    }

  private def withOverrides[A](
    firstToken: FiniteDuration,
    subsequent: FiniteDuration,
    noProgress: FiniteDuration
  )(f: => IO[A]): IO[A] =
    val prevStream = LlmInterface.streamInactivityOverride
    val prevNoProgress = LlmInterface.noProgressTimeoutOverride
    val prevCap = LlmInterface.firstTokenWallClockCapOverride
    LlmInterface.streamInactivityOverride = Some((firstToken, subsequent))
    LlmInterface.noProgressTimeoutOverride = Some(noProgress)
    LlmInterface.firstTokenWallClockCapOverride = Some(noProgress + 5.seconds)
    f.guarantee(
      IO {
        LlmInterface.streamInactivityOverride = prevStream
        LlmInterface.noProgressTimeoutOverride = prevNoProgress
        LlmInterface.firstTokenWallClockCapOverride = prevCap
      }
    )

  private def runTurn(server: HttpServer): IO[Either[Throwable, List[StreamChunk]]] =
    for
      configRef <- Ref.of[IO, NebflowServiceConfig](mkConfig(server.getAddress.getPort))
      sessionOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
      result <- LlmInterface
        .createLlm(sessionOverrides, None, Some(configRef))
        .flatMap { case (handle, _, _, release) =>
          val req = LlmRequest(
            messages = List(Message(MessageRole.User, Left("hi"))),
            sessionId = "heartbeat-liveness-spec",
            agentId = "heartbeat-liveness-spec",
            agentModel = Some(AgentModelConfig(preferred = Some("b/m1")))
          )
          handle.sendStream(req).compile.toList.attempt.guarantee(release)
        }
    yield result

  // ── T1 ────────────────────────────────────────────────────────────────

  test("T1: heartbeat every 100ms keeps first-token wait > window alive; body arrives intact") {
    val heartbeatCount = 14 // ~1.4s > firstToken window (800ms)
    var server: HttpServer = null
    try
      val program = withOverrides(800.millis, 800.millis, 10.seconds) {
        for
          s <- startServer { exchange =>
            val os = openSse(exchange)
            write(os, messageStart)
            // 心跳由调度器按 100ms 节奏发射，handler 等 CountDownLatch 这个真实信号
            // （有界 10s 期限），不再在测试线程里盲睡。
            val pump = java.util.concurrent.Executors.newSingleThreadScheduledExecutor()
            val done = new CountDownLatch(heartbeatCount)
            try
              pump.scheduleAtFixedRate(
                () => {
                  write(os, keepAlive)
                  done.countDown()
                },
                100L,
                100L,
                TimeUnit.MILLISECONDS
              )
              assert(done.await(10, TimeUnit.SECONDS), "heartbeat pump must emit every scheduled beat")
            finally
              pump.shutdownNow()
              Try(pump.awaitTermination(10, TimeUnit.SECONDS))
            write(os, textDelta("body") + okTail)
            os.close()
          }
          _ = server = s
          result <- runTurn(s)
          _ <- IO.blocking(s.stop(0)).attempt.void
        yield result
      }
      val result = program.unsafeRunSync()
      result match
        case Right(chunks) =>
          val text = chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString
          assertEquals(text, "body")
          assert(chunks.count(_ == StreamChunk.Heartbeat) >= heartbeatCount - 1, s"heartbeats missing: $chunks")
          assert(chunks.exists(_.isInstanceOf[StreamChunk.Done]), s"stream must finish with Done: $chunks")
        case Left(e) => fail(s"heartbeats must keep the stream alive past firstToken window: $e")
    finally if server != null then server.stop(0)
    end try
  }

  // ── T2 ────────────────────────────────────────────────────────────────

  test("T2: heartbeat does not trigger markUp; the first real content chunk still does") {
    val allowHeartbeat = new CountDownLatch(1)
    val heartbeatFlushed = new CountDownLatch(1)
    val releaseContent = new CountDownLatch(1)
    var server: HttpServer = null
    try
      val program = withOverrides(5.seconds, 5.seconds, 15.seconds) {
        for
          s <- startServer { exchange =>
            val os = openSse(exchange)
            write(os, messageStart)
            // Wait until the test marks the provider Down mid-flight.
            allowHeartbeat.await(10, TimeUnit.SECONDS)
            write(os, keepAlive)
            heartbeatFlushed.countDown()
            releaseContent.await(10, TimeUnit.SECONDS)
            write(os, textDelta("ok") + okTail)
            os.close()
          }
          _ = server = s
          configRef <- Ref.of[IO, NebflowServiceConfig](mkConfig(s.getAddress.getPort))
          sessionOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
          triple <- LlmInterface.createLlm(sessionOverrides, None, Some(configRef))
          (handle, _, monitor, release) = triple
          req = LlmRequest(
            messages = List(Message(MessageRole.User, Left("hi"))),
            sessionId = "heartbeat-markup-spec",
            agentId = "heartbeat-markup-spec",
            agentModel = Some(AgentModelConfig(preferred = Some("b/m1")))
          )
          fib <- handle.sendStream(req).compile.toList.attempt.start
          _ <- IO.sleep(200.millis)
          _ <- monitor.markDown("b", "m1", "mid-flight failure verdict")
          afterMark <- monitor.getStates
          _ <- IO.blocking(allowHeartbeat.countDown())
          _ <- IO.blocking(heartbeatFlushed.await(10, TimeUnit.SECONDS))
          // Give the client time to parse the heartbeat through the winner evalTap.
          _ <- IO.sleep(300.millis)
          afterHeartbeat <- monitor.getStates
          _ <- IO.blocking(releaseContent.countDown())
          chunksEither <- fib.join.flatMap {
            case Outcome.Succeeded(fo) => fo
            case Outcome.Errored(e) => IO.raiseError[Either[Throwable, List[StreamChunk]]](e)
            case Outcome.Canceled() => IO.raiseError(new IllegalStateException("request fiber canceled"))
          }
          afterContent <- monitor.getStates
          _ <- release
          _ <- IO.blocking(s.synchronized { s.stop(0) })
        yield (afterMark, afterHeartbeat, afterContent, chunksEither)
      }
      val (afterMark, afterHeartbeat, afterContent, chunksEither) = program.unsafeRunSync()
      assert(isDown(afterMark, "b/m1"), s"setup: b/m1 must be Down after markDown, got ${afterMark.get("b/m1")}")
      assert(
        isDown(afterHeartbeat, "b/m1"),
        s"a heartbeat must NOT markUp the provider, got ${afterHeartbeat.get("b/m1")}"
      )
      chunksEither match
        case Right(chunks) =>
          assertEquals(chunks.collect { case StreamChunk.TextDelta(d) => d }.mkString, "ok")
          assert(chunks.exists(_ == StreamChunk.Heartbeat), s"heartbeat chunk missing: $chunks")
        case Left(e) => fail(s"stream must complete after content chunk: $e")
      assert(
        !isDown(afterContent, "b/m1"),
        s"the first real content chunk must markUp (clear Down), got ${afterContent.get("b/m1")}"
      )
    finally if server != null then server.stop(0)
    end try
  }

  // ── T3 ────────────────────────────────────────────────────────────────

  test("T3: heartbeat-only stream never completes as content; first attempt fails EmptyStream(no content)") {
    var server: HttpServer = null
    try
      val program = withOverrides(5.seconds, 5.seconds, 15.seconds) {
        for
          s <- startServer { exchange =>
            val os = openSse(exchange)
            write(os, messageStart)
            write(os, keepAlive)
            write(os, keepAlive)
            os.close()
          }
          _ = server = s
          configRef <- Ref.of[IO, NebflowServiceConfig](mkConfig(s.getAddress.getPort))
          sessionOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
          triple <- LlmInterface.createLlm(sessionOverrides, None, Some(configRef))
          (handle, _, monitor, release) = triple
          req = LlmRequest(
            messages = List(Message(MessageRole.User, Left("hi"))),
            sessionId = "heartbeat-only-spec",
            agentId = "heartbeat-only-spec",
            agentModel = Some(AgentModelConfig(preferred = Some("b/m1")))
          )
          firstAttempt <- cats.effect.Deferred[IO, FallbackAttempt]
          seenChunks <- Ref.of[IO, List[StreamChunk]](Nil)
          fib <- handle
            .sendStream(req, onAttempt = Some(fa => firstAttempt.complete(fa).void))
            .evalTap(c => seenChunks.update(_ :+ c))
            .compile
            .toList
            .attempt
            .guarantee(release)
            .start
          // The first attempt fails immediately with EmptyStream; retries/backoff
          // are irrelevant to "no empty completion" — cancel right after the verdict.
          attempt <- firstAttempt.get.timeout(10.seconds)
          _ <- fib.cancel
          chunks <- seenChunks.get
          _ <- IO.blocking(s.stop(0)).attempt.void
        yield (attempt, chunks)
      }
      val (attempt, chunks) = program.unsafeRunSync()
      assertEquals(attempt.reason, Some(FailoverReason.EmptyStream))
      assert(
        attempt.message.exists(_.contains("no content")),
        s"expected no-content failure message, got ${attempt.message}"
      )
      assert(chunks.forall(_ == StreamChunk.Heartbeat), s"only Heartbeat frames may surface, got $chunks")
      assert(!chunks.exists(_.isInstanceOf[StreamChunk.Done]), s"no Done may be synthesized: $chunks")
    finally if server != null then server.stop(0)
    end try
  }

end HeartbeatLivenessSpec
