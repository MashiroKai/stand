package nebflow.llm

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import fs2.Stream
import io.circe.JsonObject
import munit.FunSuite
import nebflow.core.compact.CompactUtils
import nebflow.shared.*

/**
 * Task #5251 — request-level image-limit 400 recovery (author ruling
 * 2026-12-17 23:25: "遇到这种错误的时候 就剥离最早的那张图 然后自动重试就行").
 *
 *   R1  parse (N, M) from the upstream error text; unparseable → strip one per retry
 *   R2  stream main-loop request: oldest image stripped, retry succeeds, tool
 *       pair + text unchanged, original request objects untouched
 *   R3  compaction-request path (L1 compact turn with reminder) recovers the same way
 *   R4  learned M per provider/model pre-strips later requests to M−1
 *   R5  all images stripped and still rejected → normal failure path (bounded retries)
 *   R6  non-stream `send` path recovers identically
 */
class ImageLimitRetrySpec extends FunSuite:

  private val Provider = "utsc"
  private val Model = "deepseek-flash"
  private val RealError = "Invalid multimodal request: 5 image items, above limit of 2 (request id: req-1)"

  private def img(data: String): ContentBlock = ContentBlock.Image(data, "image/png")

  private def userText(t: String): Message = Message(MessageRole.User, Left(t))
  private def asstText(t: String): Message = Message(MessageRole.Assistant, Left(t))

  private def toolUse(id: String): Message =
    Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse(id, "Bash", JsonObject.empty))))

  private def toolResult(id: String, content: String): Message =
    Message(MessageRole.User, Right(List(ContentBlock.ToolResult(id, content, Some(false)))))

  private def imageMsg(data: String): Message =
    Message(MessageRole.User, Right(List(img(data))))

  private def userTextWithImages(text: String, images: String*): Message =
    Message(MessageRole.User, Right(ContentBlock.Text(text) :: images.toList.map(img)))

  private def attempt(message: String): FallbackAttempt =
    FallbackAttempt(
      providerId = Provider,
      model = Model,
      reason = Some(FailoverReason.Format),
      permanence = Some(ErrorPermanence.Permanent),
      durationMs = 1L,
      retriesUsed = 0,
      timestamp = "t",
      message = Some(message)
    )

  private def imageError(message: String): FallbackExhaustedError =
    new FallbackExhaustedError(List(attempt(message)))

  private def imageData(msgs: List[Message]): List[String] =
    msgs.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(d, _) => d }

  private def textOf(msgs: List[Message]): String =
    msgs.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Text(t) => t }.mkString("|")

  private class FakeHandle(
    maxImages: Int,
    unparseable: Boolean = false,
    rejectAlways: Boolean = false
  ) extends LlmHandle[IO]:
    val seen = scala.collection.mutable.ListBuffer.empty[List[Message]]
    val seenSend = scala.collection.mutable.ListBuffer.empty[List[Message]]

    private def shouldReject(msgs: List[Message]): Boolean =
      val n = ImageLimitRetry.countImages(msgs)
      rejectAlways || n > maxImages

    private def rejectMessage(msgs: List[Message]): String =
      val n = ImageLimitRetry.countImages(msgs)
      if unparseable then "Invalid multimodal request: too many images"
      else s"Invalid multimodal request: $n image items, above limit of $maxImages"

    def send(req: LlmRequest): IO[LlmResponse] =
      IO { seenSend += req.messages; req } *>
        IO.defer {
          if shouldReject(req.messages) then IO.raiseError(imageError(rejectMessage(req.messages)))
          else
            IO.pure(
              LlmResponse(
                "SEND-OK",
                Nil,
                None,
                LlmMeta(req.sessionId, req.agentId, Provider, Model, 1L)
              )
            )
        }

    def sendStream(
      req: LlmRequest,
      onAttempt: Option[FallbackAttempt => IO[Unit]] = None
    ): Stream[IO, StreamChunk] =
      Stream.eval(IO { seen += req.messages }).flatMap { _ =>
        if shouldReject(req.messages) then Stream.raiseError[IO](imageError(rejectMessage(req.messages)))
        else Stream(StreamChunk.TextDelta("STREAM-OK"), StreamChunk.Done(None, None))
      }

  private def mainLoopMessages(): List[Message] = List(
    userText("earlier text"),
    toolUse("t1"),
    toolResult("t1", "RESULT-1"),
    userTextWithImages("keep-this-text", "IMG1", "IMG2"),
    asstText("assistant text"),
    imageMsg("IMG3"),
    imageMsg("IMG4"),
    imageMsg("IMG5")
  )

  private def request(messages: List[Message], sessionId: String = "sess-r"): LlmRequest =
    LlmRequest(messages = messages, sessionId = sessionId, agentId = "agent")

  test("R1: parse (N, M) from the upstream error text; unparseable pieces give None") {
    assertEquals(ImageLimitRetry.parseImageCount(RealError), Some(5))
    assertEquals(ImageRequestLimit.parseLimitFromText(RealError), Some(2))
    assertEquals(ImageLimitRetry.parseCounts(RealError), Some(ImageLimitRetry.Counts(5, 2)))
    assertEquals(ImageLimitRetry.parseCounts("Invalid multimodal request: too many images"), None)
    assertEquals(ImageLimitRetry.parseImageCount("Invalid multimodal request: too many images"), None)
    assert(ImageRequestLimit.isMessage("Invalid multimodal request: too many images"))
  }

  test("R2: stream main-loop request strips oldest images (N-M at once), retries, keeps tool pair and text") {
    ImageLimitRetry.clearLearned()
    val fake = new FakeHandle(maxImages = 2)
    val handle = ImageLimitRetry.wrapHandle(fake)
    val original = mainLoopMessages()
    val beforePair = CompactUtils.toolPairViolations(original)
    assertEquals(beforePair, Nil)
    val chunks = handle.sendStream(request(original)).compile.toList.unsafeRunSync()
    val text = chunks.collect { case StreamChunk.TextDelta(t) => t }.mkString
    assertEquals(text, "STREAM-OK")
    assertEquals(fake.seen.size, 2, s"initial 400 + one retry expected, got ${fake.seen.size}")
    assert(imageData(fake.seen.head) == List("IMG1", "IMG2", "IMG3", "IMG4", "IMG5"))
    // N=5, M=2 ⇒ strip N-M=3 oldest images in ONE retry
    assertEquals(
      imageData(fake.seen(1)),
      List("IMG4", "IMG5"),
      s"oldest images must be stripped first: ${imageData(fake.seen(1))}"
    )
    assert(fake.seen(1).exists(_.textContent.contains("keep-this-text")), "text must be unchanged")
    assertEquals(CompactUtils.toolPairViolations(fake.seen(1)), Nil, "tool_use/tool_result pairing must stay legal")
    assert(
      fake
        .seen(1)
        .exists(_.content.toOption.exists(_.exists {
          case ContentBlock.ToolResult(_, c, _) => c == "RESULT-1"
          case _ => false
        })),
      "tool_result content must be unchanged"
    )
    // the caller's original message list is untouched (request-side only)
    assertEquals(imageData(original), List("IMG1", "IMG2", "IMG3", "IMG4", "IMG5"))
    // learned M is remembered for this provider/model
    assertEquals(ImageLimitRetry.learnedLimit(Provider, Model), Some(2))
  }

  test("R3: compaction request path (reminder + tool results + images) recovers at the same wrapped handle") {
    ImageLimitRetry.clearLearned()
    val reminder = Message(
      MessageRole.User,
      Left(s"${nebflow.prompts.PromptCatalog.Compact.ReminderSignature}\nsummarize the conversation")
    )
    val msgs = List(
      userText("task"),
      toolUse("c1"),
      toolResult("c1", "slimmed output"),
      userTextWithImages("compaction context text", "C-IMG1", "C-IMG2", "C-IMG3"),
      asstText("tail"),
      reminder
    )
    val fake = new FakeHandle(maxImages = 2)
    val handle = ImageLimitRetry.wrapHandle(fake)
    val chunks = handle.sendStream(request(msgs, "sess-compact")).compile.toList.unsafeRunSync()
    assertEquals(chunks.collect { case StreamChunk.TextDelta(t) => t }.mkString, "STREAM-OK")
    assertEquals(fake.seen.size, 2, "compaction request must also get the 400→strip→retry recovery")
    assertEquals(imageData(fake.seen.head), List("C-IMG1", "C-IMG2", "C-IMG3"))
    assertEquals(imageData(fake.seen(1)), List("C-IMG2", "C-IMG3"), "only the oldest image is dropped (N-M = 1)")
    assert(fake.seen(1).exists(_.textContent.contains("compaction context text")), "compaction text unchanged")
    assert(
      fake.seen(1).exists(_.content.fold(_.contains("summarize the conversation"), _ => false)),
      "compact reminder unchanged"
    )
    assert(
      fake
        .seen(1)
        .exists(_.content.toOption.exists(_.exists {
          case ContentBlock.ToolResult(_, c, _) => c == "slimmed output"
          case _ => false
        })),
      "tool_result unchanged"
    )
    assertEquals(CompactUtils.toolPairViolations(fake.seen(1)), Nil)
  }

  test("R4: unparseable N/M strips one image per retry; learned M pre-strips later requests to M-1") {
    ImageLimitRetry.clearLearned()
    val fake = new FakeHandle(maxImages = 1, unparseable = true)
    val handle = ImageLimitRetry.wrapHandle(fake)
    val msgs = List(userTextWithImages("txt", "A", "B", "C"))
    val chunks = handle.sendStream(request(msgs)).compile.toList.unsafeRunSync()
    assertEquals(chunks.collect { case StreamChunk.TextDelta(t) => t }.mkString, "STREAM-OK")
    assertEquals(fake.seen.size, 3, "3 images, cap 1: strip 1 per retry until 1 image remains")
    assertEquals(fake.seen.toList.map(m => imageData(m)), List(List("A", "B", "C"), List("B", "C"), List("C")))
    // no M learned from an unparseable error → pre-send leaves messages unchanged
    assertEquals(ImageLimitRetry.preSendMessages(msgs, Provider, Model), msgs)

    // learn M=2 explicitly from a parseable error, then preSend strips to M-1=1 (newest kept)
    ImageLimitRetry.clearLearned()
    val learnErr = imageError("Invalid multimodal request: 5 image items, above limit of 2")
    assertEquals(ImageLimitRetry.learnFromError(learnErr), List((Provider, Model, 2)))
    val pre = ImageLimitRetry.preSendMessages(msgs, Provider, Model)
    assertEquals(imageData(pre), List("C"), "pre-send keeps the newest M-1 images")
    assert(pre.exists(_.textContent.contains("txt")), "text unchanged by pre-send strip")
    assertEquals(CompactUtils.toolPairViolations(pre), Nil)
    // other provider/model untouched
    assertEquals(ImageLimitRetry.preSendMessages(msgs, "other", "model"), msgs)
  }

  test("R5: all images stripped and still rejected → normal failure path with bounded retries") {
    ImageLimitRetry.clearLearned()
    val fake = new FakeHandle(maxImages = 0, unparseable = true, rejectAlways = true)
    val handle = ImageLimitRetry.wrapHandle(fake)
    val msgs = List(userText("plain"), imageMsg("X1"), imageMsg("X2"))
    val result = scala.util.Try(handle.sendStream(request(msgs)).compile.toList.unsafeRunSync())
    assert(result.isFailure, "must surface the normal failure when nothing is left to strip")
    val failed = result.failed.get
    assert(failed.isInstanceOf[FallbackExhaustedError], s"normal error path expected: ${failed}")
    assert(
      failed.isInstanceOf[ImageLimitRetry.ImageLimitExhaustedError],
      s"exhausted image-limit error must be marked as generic-guard-handled (single handler rule): $failed"
    )
    val exhausted = failed.asInstanceOf[ImageLimitRetry.ImageLimitExhaustedError]
    assert(exhausted.originalError.isInstanceOf[FallbackExhaustedError], "original error preserved for diagnostics")
    assert(exhausted.attempts.nonEmpty, "attempts preserved for freeze/format classification")
    // initial (2 images) + retry with 1 + retry with 0 = 3 inner calls; the 0-image rejection propagates
    assertEquals(
      fake.seen.size,
      3,
      s"retries must be bounded by the remaining images: ${fake.seen.map(m => imageData(m))}"
    )
    assertEquals(fake.seen.toList.map(m => ImageLimitRetry.countImages(m)), List(2, 1, 0))
    // text and pair legality preserved through every attempt
    assert(fake.seen.forall(m => m.exists(_.textContent.contains("plain"))))
    assert(fake.seen.forall(m => CompactUtils.toolPairViolations(m) == Nil))
  }

  test("R6: non-stream send path recovers identically and preserves the original request") {
    ImageLimitRetry.clearLearned()
    val fake = new FakeHandle(maxImages = 2)
    val handle = ImageLimitRetry.wrapHandle(fake)
    val msgs = mainLoopMessages()
    val resp = handle.send(request(msgs)).unsafeRunSync()
    assertEquals(resp.reply, "SEND-OK")
    assertEquals(fake.seenSend.size, 2)
    assertEquals(imageData(fake.seenSend.head), List("IMG1", "IMG2", "IMG3", "IMG4", "IMG5"))
    assertEquals(imageData(fake.seenSend(1)), List("IMG4", "IMG5"))
    assert(fake.seenSend(1).exists(_.textContent.contains("keep-this-text")))
    assertEquals(CompactUtils.toolPairViolations(fake.seenSend(1)), Nil)
    assertEquals(imageData(msgs), List("IMG1", "IMG2", "IMG3", "IMG4", "IMG5"))
  }

  test("R7: direct-adapter kernel path (recoverSendParams) strips oldest, retries, then pre-strips learned M-1") {
    ImageLimitRetry.clearLearned()
    var calls = List.empty[List[Message]]
    val p0 = SendMessageParams(
      messages = List(userText("kernel"), userTextWithImages("ktext", "K1", "K2", "K3")),
      model = Model
    )
    val out = ImageLimitRetry
      .recoverSendParams(p0, Provider, Model) { p =>
        IO { calls = calls :+ p.messages } *>
          IO.defer {
            if ImageLimitRetry.countImages(p.messages) > 2 then
              IO.raiseError(imageError("Invalid multimodal request: 3 image items, above limit of 2"))
            else IO.pure(AdapterResponse("KERNEL-OK", Nil))
          }
      }
      .unsafeRunSync()
    assertEquals(out.reply, "KERNEL-OK")
    assertEquals(calls.size, 2)
    assertEquals(
      calls(1).flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(d, _) => d },
      List("K2", "K3")
    )
    assert(calls(1).exists(_.textContent.contains("ktext")))
    assertEquals(ImageLimitRetry.learnedLimit(Provider, Model), Some(2))
    // next request to the same provider/model is pre-stripped to M-1=1 before the call
    var nextSeen = List.empty[Message]
    val p1 = SendMessageParams(messages = List(userTextWithImages("next", "N1", "N2", "N3", "N4")), model = Model)
    ImageLimitRetry
      .recoverSendParams(p1, Provider, Model) { p =>
        IO { nextSeen = p.messages } *> IO.pure(AdapterResponse("NEXT-OK", Nil))
      }
      .unsafeRunSync()
    assertEquals(
      nextSeen.flatMap(_.content.toOption.toList.flatten).collect { case ContentBlock.Image(d, _) => d },
      List("N4")
    )
  }

  test("R8: kernel stream path (recoverSendParamsStream) strips oldest, retries and pre-strips learned M-1") {
    ImageLimitRetry.clearLearned()
    var seen = List.empty[List[Message]]
    val p0 = SendMessageParams(
      messages = List(userText("kernel-stream"), userTextWithImages("kstext", "S1", "S2", "S3", "S4")),
      model = Model
    )
    val chunks = ImageLimitRetry
      .recoverSendParamsStream(p0, Provider, Model) { p =>
        Stream.eval(IO { seen = seen :+ p.messages }).flatMap { _ =>
          if ImageLimitRetry.countImages(p.messages) > 2 then
            Stream.raiseError[IO](imageError("Invalid multimodal request: 4 image items, above limit of 2"))
          else Stream(StreamChunk.TextDelta("KSTREAM-OK"), StreamChunk.Done(None, None))
        }
      }
      .compile
      .toList
      .unsafeRunSync()
    assertEquals(chunks.collect { case StreamChunk.TextDelta(t) => t }.mkString, "KSTREAM-OK")
    assertEquals(seen.size, 2)
    assertEquals(imageData(seen.head), List("S1", "S2", "S3", "S4"))
    assertEquals(imageData(seen(1)), List("S3", "S4"), "N=4, M=2 strips the 2 oldest in one retry")
    assert(seen(1).exists(_.textContent.contains("kstext")))
    assertEquals(ImageLimitRetry.learnedLimit(Provider, Model), Some(2))
    // next call pre-strips to M-1=1 before reaching the adapter
    var nextSeen = List.empty[Message]
    ImageLimitRetry
      .recoverSendParamsStream(
        SendMessageParams(messages = List(userTextWithImages("next", "T1", "T2", "T3")), model = Model),
        Provider,
        Model
      ) { p =>
        Stream.eval(IO { nextSeen = p.messages }).flatMap { _ =>
          Stream(StreamChunk.TextDelta("OK2"), StreamChunk.Done(None, None))
        }
      }
      .compile
      .toList
      .unsafeRunSync()
    assertEquals(imageData(nextSeen), List("T3"))
  }

end ImageLimitRetrySpec
