package nebflow.core.compact

import nebflow.shared.{ContentBlock, Message}

/**
 * Token estimation for compaction triggering heuristics.
 *
 * Uses `chars/4` base ratio with CJK weighting — inspired by OpenClaw's approach.
 * Latin text averages ~4 chars/token, CJK text averages ~1 char/token.
 * By weighting CJK chars 4×, the single `weightedChars / 4` formula works
 * accurately for any script mix.
 *
 * NOT for billing — only for compaction triggering estimates.
 */
object TokenEstimator:

  private val CharsPerToken = 4

  /**
   * Image token pricing (author ruling 2026-12-16 00:42 — the old fixed 1500
   * tokens/image underestimated a 9-image / 1.33 MB session at 13.5k tokens
   * while the real request was 2.2 MB and overflowed the upstream window).
   *
   * Conservative per-image estimate = max of three documented lower bounds:
   *   1. [[ImageBaseTokens]] = 85 — the OpenAI vision low-detail base cost
   *      (docs: "low detail 85 tokens per image").
   *   2. pixel cost = ceil(width × height / [[ImagePixelsPerToken]]) with
   *      divisor 750 (Anthropic vision docs: tokens ≈ width×height/750).
   *      Dimensions are read header-only via ImageIO (no full decode); an
   *      undecodable image contributes 0 to this term.
   *   3. transport cost = ceil(encodedBytes / 3) — the base64 data URI is
   *      4/3× the raw bytes, and at the [[CharsPerToken]] (4 chars/token)
   *      baseline used for text this is rawBytes/3 tokens. This is the
   *      conservative bound for providers/paths that tokenize the data URI
   *      rather than vision-tokenizing the decoded image (the UTSC/qwen
   *      overflow case: 1.33 MB raw → ~443k transport tokens).
   *
   * Taking the max means a missing usage report errs toward EARLY compaction
   * (author requirement: 宁可早压缩), never toward silently skipping it.
   */
  private val ImageBaseTokens = 85
  private val ImagePixelsPerToken = 750L

  /** Conservative token estimate for one image block (data = base64 payload). */
  def estimateImageTokens(dataB64: String, mediaType: String = ""): Int =
    val b64Chars = if dataB64 == null then 0 else dataB64.length
    val rawBytes = (b64Chars.toLong * 3L) / 4L
    val transportTokens = ((rawBytes + 2L) / 3L).max(if b64Chars > 0 then 1L else 0L).toInt
    var pixelTokens = 0
    if b64Chars > 0 then
      try
        val bytes = java.util.Base64.getDecoder.decode(dataB64)
        val iis = javax.imageio.ImageIO.createImageInputStream(new java.io.ByteArrayInputStream(bytes))
        if iis != null then
          try
            val readers = javax.imageio.ImageIO.getImageReaders(iis)
            if readers.hasNext then
              val reader = readers.next()
              try
                reader.setInput(iis, true, true)
                val w = reader.getWidth(0)
                val h = reader.getHeight(0)
                if w > 0 && h > 0 then
                  pixelTokens = ((w.toLong * h.toLong + ImagePixelsPerToken - 1L) / ImagePixelsPerToken).toInt
              finally reader.dispose()
          finally iis.close()
      catch case _: Exception => ()
    end if
    math.max(ImageBaseTokens, math.max(pixelTokens, transportTokens))
  end estimateImageTokens

  /** Code-point ranges of non-Latin scripts that take ~1 token/char. */
  private def isDenseChar(cp: Int): Boolean =
    (cp >= 0x2e80 && cp <= 0x9fff) || // CJK Unified, Hangul, etc.
      (cp >= 0xac00 && cp <= 0xd7af) || // Hangul Syllables
      (cp >= 0xf900 && cp <= 0xfaff) || // CJK Compatibility Ideographs
      (cp >= 0xfe30 && cp <= 0xfe6f) || // CJK Compatibility Forms
      (cp >= 0xff01 && cp <= 0xff60) || // Fullwidth Forms
      (cp >= 0x20000 && cp <= 0x2fa1f) // CJK Extension B+ (supplementary)

  /**
   * Compute an adjusted character length: each non-Latin dense character
   * counts as `CharsPerToken` chars so that `result / CharsPerToken` yields
   * an accurate token estimate for mixed-script text.
   */
  def estimateWeightedChars(text: String): Int =
    val n = text.length
    if n == 0 then 0
    else
      var weighted = 0
      var i = 0
      while i < n do
        val cp = text.codePointAt(i)
        if isDenseChar(cp) then weighted += CharsPerToken // CJK → 1 token each
        else weighted += 1 // Latin → ~1/4 token each
        i += (if Character.charCount(cp) == 2 then 2 else 1)
      weighted
  end estimateWeightedChars

  def estimate(messages: List[Message]): Int =
    val (textChars, imageTokens) = messages.foldLeft((0, 0)) { case ((tc, ic), msg) =>
      msg.content match
        case Left(text) => (tc + estimateWeightedChars(text), ic)
        case Right(blocks) =>
          blocks.foldLeft((tc, ic)) {
            case ((t, i), ContentBlock.Text(text)) => (t + estimateWeightedChars(text), i)
            case ((t, i), ContentBlock.ToolUse(_, _, input, _)) => (t + estimateWeightedChars(input.toString), i)
            case ((t, i), ContentBlock.ToolResult(_, content, _)) => (t + estimateWeightedChars(content), i)
            case ((t, i), ContentBlock.Image(data, mediaType)) => (t, i + estimateImageTokens(data, mediaType))
            case ((t, i), ContentBlock.Thinking(t2, _)) => (t + estimateWeightedChars(t2), i)
          }
    }
    (textChars / CharsPerToken) + imageTokens
  end estimate

end TokenEstimator
