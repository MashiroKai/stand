package nebflow.shared

import java.util.Locale

/**
 * Per-request image count limit (2026-12-17 fix batch, incident
 * delegate-nebflow-1d3a0008): strict providers reject a request carrying more
 * images than they allow with HTTP 400 —
 * `Invalid multimodal request: 11 image items, above limit of 10`
 * (UTSC / deepseek-flash). The compaction ladder must react to that error by
 * stripping the OLDEST images (and image-carrying tool results) down to the
 * limit instead of retrying the same oversized request.
 *
 * The limit is configurable, never hard-coded to one provider's number:
 *   1. model config `maxImagesPerRequest` ([[ModelConfig]])
 *   2. provider config `maxImagesPerRequest` ([[ProviderConfig]])
 *   3. env `NEBFLOW_MAX_IMAGES_PER_REQUEST`
 *   4. system property `nebflow.maxImagesPerRequest`
 *   5. the limit stated in the upstream error (`above limit of N`)
 *   6. conservative default [[DefaultMaxImages]]
 *
 * Pure predicates / resolvers (zero IO) so they are unit-testable.
 */
object ImageRequestLimit:

  /** Conservative default when nothing is configured (strict providers observed at 10). */
  val DefaultMaxImages: Int = 8

  val EnvVar: String = "NEBFLOW_MAX_IMAGES_PER_REQUEST"
  val PropKey: String = "nebflow.maxImagesPerRequest"

  private val LimitOfPattern = """(?i)limit\s+of\s+(\d+)""".r

  /** True when the upstream error text names a too-many-images request rejection. */
  def isMessage(message: String): Boolean =
    if message == null || message.isBlank then false
    else
      val low = message.toLowerCase(Locale.ROOT)
      val mentionsImage =
        low.contains("image") || low.contains("图片") || low.contains("multimodal")
      val limitShape =
        low.contains("above limit") || low.contains("limit of") || low.contains("exceed") ||
          low.contains("too many") || low.contains("maximum")
      val named =
        low.contains("image items") || low.contains("too many images") || low.contains("number of images") ||
          low.contains("image count") || low.contains("image limit") || low.contains("images")
      mentionsImage && limitShape && named
  end isMessage

  /** True when the throwable (or any FallbackAttempt in the chain) is an image-limit rejection. */
  def isError(error: Throwable): Boolean =
    if error == null then false
    else
      error match
        case e: FallbackExhaustedError =>
          e.attempts.exists(a => a.message.exists(isMessage)) || isMessage(e.getMessage)
        case _ =>
          var cur: Throwable = error
          var depth = 0
          var found = false
          while cur != null && depth < 8 && !found do
            if isMessage(cur.getMessage) then found = true
            else
              val next = cur.getCause
              cur = if next eq cur then null else next
              depth += 1
          found

  /** Parse a positive integer limit from raw config/env text. */
  def parseLimit(raw: Option[String]): Option[Int] =
    raw.map(_.trim).filter(_.nonEmpty).flatMap(_.toIntOption).filter(_ > 0)

  /** Parse the `limit of N` number stated in an upstream error text, if any. */
  def parseLimitFromText(text: String): Option[Int] =
    if text == null then None
    else
      LimitOfPattern
        .findFirstMatchIn(text)
        .flatMap(m => m.group(1).toIntOption)
        .filter(_ > 0)

  /**
   * Effective image cap given the config layers + error hint. Env / prop are
   * explicit parameters (defaulting to the live process values) so tests can
   * exercise every precedence step without mutating globals.
   */
  def effectiveLimit(
    modelLimit: Option[Int],
    providerLimit: Option[Int],
    errorLimit: Option[Int] = None,
    envRaw: Option[String] = sys.env.get(EnvVar),
    propRaw: Option[String] = sys.props.get(PropKey)
  ): Int =
    modelLimit.filter(_ > 0)
      .orElse(providerLimit.filter(_ > 0))
      .orElse(parseLimit(envRaw))
      .orElse(parseLimit(propRaw))
      .orElse(errorLimit.filter(_ > 0))
      .getOrElse(DefaultMaxImages)

  /** Resolve the effective cap for a provider/model against the live service config. */
  def fromConfig(
    config: NebflowServiceConfig,
    providerId: Option[String],
    modelId: Option[String],
    errorLimit: Option[Int] = None,
    envRaw: Option[String] = sys.env.get(EnvVar),
    propRaw: Option[String] = sys.props.get(PropKey)
  ): Int =
    val providerOpt = providerId.flatMap(config.llm.providers.get).orElse {
      modelId.flatMap(id => config.llm.providers.values.find(_.models.exists(_.id == id)))
    }
    val modelLimit = for
      p <- providerOpt
      id <- modelId
      mc <- p.models.find(_.id == id)
      v <- mc.maxImagesPerRequest
    yield v
    effectiveLimit(modelLimit, providerOpt.flatMap(_.maxImagesPerRequest), errorLimit, envRaw, propRaw)
  end fromConfig

end ImageRequestLimit
