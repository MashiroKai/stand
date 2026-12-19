package nebflow.llm

import cats.effect.IO
import fs2.Stream
import nebflow.core.compact.CompactUtils
import nebflow.shared.*

import java.util.concurrent.ConcurrentHashMap
import java.util.regex.Pattern

/**
 * Request-level image-limit 400 recovery (task #5251; author ruling 2026-12-17
 * 23:25: "遇到这种错误的时候 就剥离最早的那张图 然后自动重试就行").
 *
 * Wraps the single production [[LlmHandle]] (`LlmInterface.createLlm`) so EVERY
 * outbound LLM call — main loop, post-tool continuation, auto/manual
 * compaction, L1/L2 resends, subagents/kernels, side-band calls — recovers the
 * same way:
 *   1. the provider answers 400 with the image-limit class error
 *      (`Invalid multimodal request: N image items, above limit of M`);
 *   2. parse N and M from the error text; strip the OLDEST images — N−M images
 *      at once when N and M were parsed, otherwise exactly one per retry;
 *   3. retry the ORIGINAL request with the stripped request-side messages
 *      (never touching persisted history); retries are bounded by the number
 *      of remaining images; with no image left the error takes the normal
 *      failure path.
 *
 * Learned limit: the first time a `(provider, model)` returns the error with a
 * parsed M, M is remembered in-process (never persisted, no config, cleared on
 * restart). Later requests to that provider/model pre-strip the oldest images
 * down to M−1 BEFORE sending (`preSendMessages`, applied per candidate attempt
 * in [[LlmInterface]]).
 */
object ImageLimitRetry:

  /**
   * Marks an image-limit failure that the request-level guard could not
   * recover (all images stripped and the provider still rejected it, or no
   * image left to strip). Extends [[FallbackExhaustedError]] so every existing
   * error-classification / freeze path keeps the exact same attempts and
   * message, while the agent layer can tell this error was ALREADY handled by
   * the generic guard and must NOT enter the compaction ladder's image-limit
   * branch (single handler per error; no double stripping).
   */
  final class ImageLimitExhaustedError(
    val originalError: Throwable,
    attempts: List[FallbackAttempt],
    hadImage: Boolean,
    disposition: Option[CandidateDisposition]
  ) extends FallbackExhaustedError(attempts, hadImage, disposition)

  def isExhausted(err: Throwable): Boolean = err.isInstanceOf[ImageLimitExhaustedError]

  private def wrapExhausted(err: Throwable): Throwable =
    err match
      case e: ImageLimitExhaustedError => e
      case e: FallbackExhaustedError =>
        new ImageLimitExhaustedError(e, e.attempts, e.hadImage, e.disposition)
      case e => new ImageLimitExhaustedError(e, Nil, false, None)

  final case class Counts(n: Int, m: Int)

  /** Request-side strip decision: new messages, how many images were stripped, how many remain. */
  final case class StripPlan(messages: List[Message], stripped: Int, remaining: Int)

  private val logger = NebflowLogger.forName("stand.llm.imagelimit")

  private val ImageItemCountPattern = Pattern.compile("(?i)(\\d+)\\s+image\\s+items?")
  private val ImagePlainCountPattern = Pattern.compile("(?i)(\\d+)\\s+images?\\b")

  /** provider/model → learned M (in-process only; cleared on restart). */
  private val learnedLimits = new ConcurrentHashMap[String, Integer]()

  private def key(providerId: String, model: String): String = s"$providerId/$model"

  /** Count Image blocks in a request-side message list. */
  def countImages(messages: List[Message]): Int =
    messages.flatMap(_.content.toOption.toList.flatten).count(_.isInstanceOf[ContentBlock.Image])

  /** Parse the N from "N image items" / "N images" in an upstream error text. */
  def parseImageCount(text: String): Option[Int] =
    if text == null then None
    else
      val m = ImageItemCountPattern.matcher(text)
      if m.find() then m.group(1).toIntOption.filter(_ > 0)
      else
        val m2 = ImagePlainCountPattern.matcher(text)
        if m2.find() then m2.group(1).toIntOption.filter(_ > 0) else None

  /** Parse (N, M) from an image-limit error text; None when either is missing. */
  def parseCounts(text: String): Option[Counts] =
    for
      n <- parseImageCount(text)
      m <- ImageRequestLimit.parseLimitFromText(text)
    yield Counts(n, m)

  /** Matching error texts carried by the throwable (attempt messages + top message). */
  private def errorTexts(err: Throwable): List[String] =
    val fromAttempts = err match
      case e: FallbackExhaustedError =>
        e.attempts.flatMap(_.message).filter(m => ImageRequestLimit.isMessage(m))
      case _ => Nil
    val fromMessage =
      Option(err).flatMap(e => Option(e.getMessage)).filter(t => ImageRequestLimit.isMessage(t)).toList
    (fromAttempts ++ fromMessage).distinct

  /**
   * Learn M for every attempt whose message is an image-limit rejection.
   * Returns the (providerId, model, M) triples learned from this error.
   */
  def learnFromError(err: Throwable): List[(String, String, Int)] =
    err match
      case e: FallbackExhaustedError =>
        e.attempts.flatMap { a =>
          a.message
            .filter(ImageRequestLimit.isMessage)
            .flatMap(ImageRequestLimit.parseLimitFromText)
            .map { m =>
              learnedLimits.put(key(a.providerId, a.model), Integer.valueOf(m))
              (a.providerId, a.model, m)
            }
        }
      case _ => Nil

  /** In-process learned M for a provider/model (None = never hit in this process). */
  def learnedLimit(providerId: String, model: String): Option[Int] =
    Option(learnedLimits.get(key(providerId, model))).map(_.intValue()).filter(_ > 0)

  /** Test/seam hook: forget all learned limits (process-restart semantics). */
  def clearLearned(): Unit = learnedLimits.clear()

  /**
   * Decide the request-side strip after an image-limit error. When N and M are
   * both parseable, strip max(1, N−M) oldest images in one go; otherwise strip
   * exactly one. Returns None when the request has no image left (→ the error
   * takes the normal failure path).
   */
  def planRetry(messages: List[Message], err: Throwable): Option[StripPlan] =
    val total = countImages(messages)
    if total <= 0 then None
    else
      val parsed = errorTexts(err).flatMap(parseCounts).headOption
      val wanted = parsed match
        case Some(Counts(n, m)) => math.max(1, n - m)
        case None => 1
      val stripN = math.min(total, wanted)
      val res = CompactUtils.stripImagesToLimit(messages, total - stripN)
      if res.removedImages <= 0 then None
      else Some(StripPlan(res.messages, res.removedImages, res.remainingImages))

  /**
   * Pre-send strip for a learned limit: down to M−1 oldest images (keeps the
   * newest M−1). No learned limit or ≤ cap images → messages unchanged.
   */
  def preSendMessages(messages: List[Message], providerId: String, model: String): List[Message] =
    learnedLimit(providerId, model) match
      case None => messages
      case Some(m) =>
        val cap = math.max(0, m - 1)
        val total = countImages(messages)
        if total <= cap then messages
        else CompactUtils.stripImagesToLimit(messages, cap).messages

  /**
   * Direct-adapter (kernel / small-LLM / probe) non-stream recovery: pre-strip
   * to the learned cap, then on image-limit 400 strip the oldest image(s) and
   * retry the same adapter call with the modified request body only.
   */
  def recoverSendParams(params: SendMessageParams, providerId: String, model: String)(
    call: SendMessageParams => IO[AdapterResponse]
  ): IO[AdapterResponse] =
    val initial = params.copy(messages = preSendMessages(params.messages, providerId, model))
    val maxRetries = math.max(0, countImages(initial.messages))
    def loop(current: SendMessageParams, remaining: Int): IO[AdapterResponse] =
      call(current).handleErrorWith { err =>
        if !ImageRequestLimit.isError(err) then IO.raiseError(err)
        else
          val learned = learnFromError(err)
          if remaining > 0 then
            planRetry(current.messages, err) match
              case Some(plan) if plan.stripped > 0 =>
                logger.info(
                  s"image-limit 400 (kernel oneShot): stripped ${plan.stripped} oldest image(s), " +
                    s"remaining=${plan.remaining}, learned=${learned.map(l => s"${l._1}/${l._2}=${l._3}").mkString(",")} " +
                    s"provider=$providerId model=$model — retrying"
                ) *> loop(current.copy(messages = plan.messages), remaining - plan.stripped)
              case _ => IO.raiseError(wrapExhausted(err))
          else IO.raiseError(wrapExhausted(err))
      }
    loop(initial, maxRetries)

  /** Direct-adapter stream recovery (kernel probes / auxiliary streams): same rules as [[wrapHandle]]. */
  def recoverSendParamsStream(params: SendMessageParams, providerId: String, model: String)(
    call: SendMessageParams => Stream[IO, StreamChunk]
  ): Stream[IO, StreamChunk] =
    val initial = params.copy(messages = preSendMessages(params.messages, providerId, model))
    val maxRetries = math.max(0, countImages(initial.messages))
    def loop(current: SendMessageParams, remaining: Int): Stream[IO, StreamChunk] =
      call(current).handleErrorWith { err =>
        if !ImageRequestLimit.isError(err) then Stream.raiseError[IO](err)
        else
          val learned = learnFromError(err)
          if remaining > 0 then
            planRetry(current.messages, err) match
              case Some(plan) if plan.stripped > 0 =>
                Stream
                  .eval(
                    logger.info(
                      s"image-limit 400 (kernel stream): stripped ${plan.stripped} oldest image(s), " +
                        s"remaining=${plan.remaining}, learned=${learned.map(l => s"${l._1}/${l._2}=${l._3}").mkString(",")} " +
                        s"provider=$providerId model=$model — retrying"
                    )
                  )
                  .drain ++ loop(current.copy(messages = plan.messages), remaining - plan.stripped)
              case _ => Stream.raiseError[IO](wrapExhausted(err))
          else Stream.raiseError[IO](wrapExhausted(err))
      }
    loop(initial, maxRetries)

  /** Wrap the production handle so every stream/non-stream call recovers from image-limit 400s. */
  def wrapHandle(inner: LlmHandle[IO]): LlmHandle[IO] =
    new LlmHandle[IO]:
      def send(req: LlmRequest): IO[LlmResponse] =
        val maxRetries = math.max(0, countImages(req.messages))
        def loop(current: LlmRequest, remaining: Int): IO[LlmResponse] =
          inner.send(current).handleErrorWith { err =>
            if !ImageRequestLimit.isError(err) then IO.raiseError(err)
            else
              val learned = learnFromError(err)
              if remaining > 0 then
                planRetry(current.messages, err) match
                  case Some(plan) if plan.stripped > 0 =>
                    logger.info(
                      s"image-limit 400 (send): stripped ${plan.stripped} oldest image(s), " +
                        s"remaining=${plan.remaining}, learned=${learned.map(l => s"${l._1}/${l._2}=${l._3}").mkString(",")} " +
                        s"session=${current.sessionId} — retrying"
                    ) *> loop(current.copy(messages = plan.messages), remaining - plan.stripped)
                  case _ => IO.raiseError(wrapExhausted(err))
              else IO.raiseError(wrapExhausted(err))
          }
        loop(req, maxRetries)

      def sendStream(
        req: LlmRequest,
        onAttempt: Option[FallbackAttempt => IO[Unit]] = None
      ): Stream[IO, StreamChunk] =
        val maxRetries = math.max(0, countImages(req.messages))
        def loop(current: LlmRequest, remaining: Int): Stream[IO, StreamChunk] =
          inner.sendStream(current, onAttempt).handleErrorWith { err =>
            if !ImageRequestLimit.isError(err) then Stream.raiseError[IO](err)
            else
              val learned = learnFromError(err)
              if remaining > 0 then
                planRetry(current.messages, err) match
                  case Some(plan) if plan.stripped > 0 =>
                    Stream
                      .eval(
                        logger.info(
                          s"image-limit 400 (stream): stripped ${plan.stripped} oldest image(s), " +
                            s"remaining=${plan.remaining}, learned=${learned.map(l => s"${l._1}/${l._2}=${l._3}").mkString(",")} " +
                            s"session=${current.sessionId} — retrying"
                        )
                      )
                      .drain ++ loop(current.copy(messages = plan.messages), remaining - plan.stripped)
                  case _ => Stream.raiseError[IO](wrapExhausted(err))
              else Stream.raiseError[IO](wrapExhausted(err))
          }
        loop(req, maxRetries)

end ImageLimitRetry
