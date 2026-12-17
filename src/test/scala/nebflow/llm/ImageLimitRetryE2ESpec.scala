package nebflow.llm

import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref}
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import io.circe.Json
import io.circe.parser.parse
import munit.CatsEffectSuite
import nebflow.shared.*

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.ConcurrentLinkedQueue
import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/** Task #5251 production-path E2E (stub HTTP provider, Anthropic protocol):
 *  (a) real 400 → parse N/M → strip oldest → auto-retry succeeds on the SAME
 *      request through the production `LlmInterface` handle wrapper;
 *  (d) after learning M, the next request is pre-stripped to M−1 BEFORE sending
 *      and succeeds on the first HTTP hit (no 400 round-trip).
 */
class ImageLimitRetryE2ESpec extends CatsEffectSuite:

  override val munitIOTimeout = 60.seconds

  private var activePort: Int = 0
  private val MaxImages = 2

  private var logTmp: java.nio.file.Path = null

  override def beforeAll(): Unit =
    logTmp = java.nio.file.Files.createTempDirectory("imagelimit-retry-log-")
    nebflow.core.LlmLogWriter.setLogDirForTest(logTmp)

  override def afterAll(): Unit =
    nebflow.core.LlmLogWriter.resetLogDirForTest()
    if logTmp != null && java.nio.file.Files.exists(logTmp) then
      java.nio.file.Files
        .walk(logTmp)
        .sorted(java.util.Comparator.reverseOrder())
        .iterator()
        .asScala
        .foreach(java.nio.file.Files.deleteIfExists)

  private val messageStart =
    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_mock\",\"usage\":{\"input_tokens\":10,\"output_tokens\":0}}}\n\n"

  private def textDelta(t: String) =
    s"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"$t\"}}\n\n"

  private val okTail =
    Seq(
      "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
      "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n",
      "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
      "data: [DONE]\n\n"
    ).mkString

  // Valid distinct 1x1 PNG payloads (Anthropic wire validation rejects non-image bytes).
  private val imgsB64: Map[String, String] = Map(
    "IMG1" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "IMG2" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC",
    "IMG3" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
    "IMG4" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4/58BAAT/Af9dfQKHAAAAAElFTkSuQmCC",
    "NEW1" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z/AfAAQAAf8iCjrwAAAAAElFTkSuQmCC",
    "NEW2" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+P8fAAMBAf+2EqLVAAAAAElFTkSuQmCC",
    "NEW3" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoaGgAAAMEAYFL09IQAAAAAElFTkSuQmCC",
    "NEW4" -> "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC"
  )
  private val labelOf: Map[String, String] = imgsB64.map { case (k, v) => v -> k }

  private def imagesIn(json: Json): List[String] =
    def walk(j: Json): List[String] =
      j.asArray match
        case Some(arr) => arr.toList.flatMap(walk)
        case None =>
          j.asObject match
            case None => Nil
            case Some(o) =>
              val isImage = o("type").flatMap(_.asString).contains("image")
              if isImage then
                o("source").flatMap(_.hcursor.get[String]("data").toOption).toList
              else o.values.toList.flatMap(walk)
    walk(json)

  private final case class Hit(images: List[String], status: Int)

  private def startMock(hits: java.util.concurrent.ConcurrentLinkedQueue[Hit]): IO[HttpServer] =
    IO.blocking {
      val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
      server.setExecutor(java.util.concurrent.Executors.newCachedThreadPool())
      server.createContext(
        "/v1/messages",
        (exchange: HttpExchange) =>
          val raw = new String(exchange.getRequestBody.readAllBytes(), StandardCharsets.UTF_8)
          val imgs = parse(raw).toOption.map(imagesIn).getOrElse(Nil).map(d => labelOf.getOrElse(d, d))
          if imgs.size > MaxImages then
            hits.add(Hit(imgs, 400))
            val msg = s"Invalid multimodal request: ${imgs.size} image items, above limit of $MaxImages"
            val body =
              s"""{"type":"error","error":{"type":"invalid_request_error","message":"$msg"}}"""
                .getBytes(StandardCharsets.UTF_8)
            exchange.getResponseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(400, body.length.toLong)
            exchange.getResponseBody.write(body)
            exchange.close()
          else
            hits.add(Hit(imgs, 200))
            val body = (messageStart + textDelta("IMG-OK") + okTail).getBytes(StandardCharsets.UTF_8)
            exchange.getResponseHeaders.add("Content-Type", "text/event-stream")
            exchange.sendResponseHeaders(200, 0)
            val os = exchange.getResponseBody
            os.write(body)
            os.flush()
            os.close()
            exchange.close()
      )
      server.start()
      activePort = server.getAddress.getPort
      server
    }

  private def mkConfig: NebflowServiceConfig =
    NebflowServiceConfig(
      llm = ServiceLlmConfig(
        providers = Map(
          "a" -> ProviderConfig(
            baseUrl = s"http://127.0.0.1:$activePort",
            apiKey = "<redacted>",
            protocol = LlmProtocol.Anthropic,
            models = List(ModelConfig("m1"))
          )
        )
      )
    )

  private def imgMsg(prefix: String, n: Int): Message =
    Message(
      MessageRole.User,
      Right(
        ContentBlock.Text(s"$prefix look") ::
          (1 to n).toList.map(i => ContentBlock.Image(imgsB64(s"$prefix$i"), "image/png"))
      )
    )

  test("E1/E2: production handle strips oldest images on 400, retries; learned M pre-strips next request (no 400)") {
    ImageLimitRetry.clearLearned()
    val hits = new ConcurrentLinkedQueue[Hit]()
    var server: HttpServer = null
    try
      val program = for
        s <- startMock(hits)
        _ = server = s
        configRef <- Ref.of[IO, NebflowServiceConfig](mkConfig)
        sessionOverrides <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
        triple <- LlmInterface.createLlm(sessionOverrides, None, Some(configRef))
        (handle, _, _, release) = triple
        req1 = LlmRequest(
          messages = List(Message(MessageRole.User, Left("hi")), imgMsg("IMG", 4)),
          sessionId = "img-retry-e2e-1",
          agentId = "spec-agent",
          agentModel = Some(AgentModelConfig(preferred = Some("a/m1")))
        )
        chunks1 <- handle.sendStream(req1).compile.toList
        hitsAfterFirst = hits.asScala.toList
        learned = ImageLimitRetry.learnedLimit("a", "m1")
        req2 = LlmRequest(
          messages = List(Message(MessageRole.User, Left("hi")), imgMsg("NEW", 4)),
          sessionId = "img-retry-e2e-2",
          agentId = "spec-agent",
          agentModel = Some(AgentModelConfig(preferred = Some("a/m1")))
        )
        hitCountBefore2 = hits.size()
        chunks2 <- handle.sendStream(req2).compile.toList
        hitsAfterSecond = hits.asScala.toList.drop(hitCountBefore2)
        _ <- release
      yield
        val text1 = chunks1.collect { case StreamChunk.TextDelta(t) => t }.mkString
        assertEquals(text1, "IMG-OK", s"first request retries after stripping and succeeds; hits=${hitsAfterFirst}")
        assert(hitsAfterFirst.exists(h => h.status == 400 && h.images.size == 4), s"must hit the 400 with 4 images: $hitsAfterFirst")
        val okHits = hitsAfterFirst.filter(_.status == 200)
        assert(okHits.nonEmpty, s"retry must succeed: $hitsAfterFirst")
        assertEquals(
          okHits.last.images,
          List("IMG4"),
          s"after learning M=2 the retry is pre-stripped to M-1=1 newest image (strip-oldest invariant holds): $hitsAfterFirst"
        )
        // request-side only: caller's message list still holds all 4 images
        assertEquals(
          req1.messages.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(d, _) => d },
          (1 to 4).toList.map(i => imgsB64(s"IMG$i"))
        )
        assertEquals(learned, Some(2), "M learned in-process per provider/model")

        // (d) second request with 4 images: pre-stripped to M−1=1 BEFORE sending; ONE 200 hit, no 400 round-trip
        val text2 = chunks2.collect { case StreamChunk.TextDelta(t) => t }.mkString
        assertEquals(text2, "IMG-OK")
        assertEquals(hitsAfterSecond.size, 1, s"learned M must pre-strip before send (no 400 round-trip): $hitsAfterSecond")
        assertEquals(hitsAfterSecond.head.status, 200)
        assertEquals(
          hitsAfterSecond.head.images,
          List("NEW4"),
          s"pre-send keeps newest M-1=1 image: ${hitsAfterSecond.head.images}"
        )
      program.guarantee(IO.blocking { if server != null then server.stop(0) }).unsafeRunSync()
    finally if server != null then server.stop(0)
    end try
  }

end ImageLimitRetryE2ESpec
