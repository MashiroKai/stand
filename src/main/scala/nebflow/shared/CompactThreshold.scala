package nebflow.shared

// ═══════════════════════════════════════════════
// CompactThreshold — hardcoded, globally unified, non-configurable
// ═══════════════════════════════════════════════

object CompactThreshold:
  /** Fixed upper cap for compaction trigger (256k tokens). */
  private val MaxThreshold = 256000

  /** Trigger ratio of the context window (90%). */
  private val TriggerRatio = 0.9

  /**
   * Unified compaction trigger threshold. Hardcoded, global, role-independent.
   *
   * `threshold(cw) = min(256000, floor(cw × 0.9))`
   *
   * Design rationale (author ruling 2026-12-16 00:19):
   * 1. Large-window models (e.g. 1M tokens) compact too late at 80%/90%
   *    (800k/900k trigger), so the trigger is capped at 256k.
   * 2. Small-window models (e.g. 32k/128k) compact at 90% of their window,
   *    using more of the available context while leaving 10% headroom.
   * 3. Integer arithmetic avoids floating-point rounding drift at boundaries.
   */
  def threshold(contextWindow: Int): Int =
    if contextWindow <= 0 then 0
    else math.min(MaxThreshold, ((contextWindow.toLong * 9L) / 10L).toInt)

  /** Threshold as a fraction of contextWindow (for UI progress display). */
  def thresholdRatio(contextWindow: Int): Double =
    if contextWindow <= 0 then 0.0
    else threshold(contextWindow).toDouble / contextWindow
end CompactThreshold
