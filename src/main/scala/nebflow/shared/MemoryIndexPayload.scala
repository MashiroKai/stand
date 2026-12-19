package nebflow.shared

import io.circe.Json
import io.circe.syntax.*

/**
 * M1a memory-index payload helpers shared by REST/WS save + read responses.
 *
 * Author ruling 2026-12-19 14:30: bytes > 4096 hard-refuse; line count (> 25)
 * is advisory only and never blocks a write. These JSON shapes give the UI the
 * actual bytes, hard limit, case count, count guideline and whether the flag is
 * advisory-only.
 */
object MemoryIndexPayload:

  /** Nested object placed under `memoryMeta` on successful profile/memory reads/saves. */
  def metaJson(content: String): Json =
    val m = MemoryBudget.indexMeta(content)
    Json.obj(
      "bytes" -> m.bytes.asJson,
      "limitBytes" -> m.limitBytes.asJson,
      "softLimitBytes" -> m.softLimitBytes.asJson,
      "caseCount" -> m.caseCount.asJson,
      "caseLimit" -> m.caseLimit.asJson,
      "advisoryOnly" -> m.advisoryOnly.asJson,
      "advisoryReasons" -> m.advisoryReasons.asJson
    )

  /**
   * Flat fields merged into a rejected save response (`advisoryOnly=false` because
   * the write was actually refused — by byte hard cap or index format validation).
   */
  def rejectedFields(content: String, code: String, detail: String): Json =
    val m = MemoryBudget.indexMeta(content)
    Json.obj(
      "error" -> detail.asJson,
      "code" -> code.asJson,
      "bytes" -> m.bytes.asJson,
      "limitBytes" -> m.limitBytes.asJson,
      "softLimitBytes" -> m.softLimitBytes.asJson,
      "caseCount" -> m.caseCount.asJson,
      "caseLimit" -> m.caseLimit.asJson,
      "advisoryOnly" -> false.asJson,
      "advisoryReasons" -> m.advisoryReasons.asJson
    )

end MemoryIndexPayload
