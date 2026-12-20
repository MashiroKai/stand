package nebflow.core.compact

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import nebflow.shared.{NebflowLogger, *}

/**
 * Single source of truth for the "re-runnable tool" scope (author ruling
 * 2026-12-16 00:32): FastMicroCompact, ToolResultTtl and the L1 compaction
 * ladder slim pass all share this set. Mail / SubTask / user text are NEVER
 * in this set and must never be slimmed.
 */
object CompactableTools:

  val names: Set[String] = Set(
    "Read",
    "Bash",
    "Grep",
    "Glob",
    "WebSearch",
    "WebFetch",
    "Curl",
    "Edit",
    "Write"
  )

object CompactUtils:

  private val logger = NebflowLogger.forName("stand.compact")

  /** L1 slim result: rewritten messages (request-side copy), replaced count, freed chars. */
  final case class SlimResult(messages: List[Message], replaced: Int, freedChars: Int)

  /**
   * Budget-driven emergency clean outcome (P0-2 hard guard). `belowTarget`
   * is true iff `estimateAfter <= targetTokens`; when false the clean has
   * already reduced the history as far as it can (at least one message stays)
   * and `desc` says so explicitly — the caller reports the unsatisfiable
   * state and must not re-enter the hard guard on the same estimate.
   */
  final case class EmergencyCleanReport(
    messages: List[Message],
    desc: String,
    beforeMessages: Int,
    afterMessages: Int,
    estimateBefore: Int,
    estimateAfter: Int,
    targetTokens: Int,
    belowTarget: Boolean
  )

  /**
   * L1 compaction ladder leg (author ruling 2026-12-16 00:32): slim the OLDEST
   * re-runnable tool results ([[CompactableTools]] scope, keeping the newest
   * `keepRecent` results untouched) to a short placeholder. Request-side only —
   * callers must NOT write the result back to persisted history.
   *
   * Messages are never removed or reordered, only ToolResult content is
   * replaced ⇒ no orphan tool_result can be produced. Mail / SubTask / user
   * text and non-compactable tool results are left verbatim.
   */
  def slimCompactableToolResults(
    messages: List[Message],
    keepRecent: Int = 5
  ): Option[SlimResult] =
    val ids = messages.flatMap {
      case Message(MessageRole.Assistant, Right(blocks), _, _, _, _) =>
        blocks.collect {
          case ContentBlock.ToolUse(id, name, _, _) if CompactableTools.names.contains(name) => id
        }
      case _ => Nil
    }.distinct
    if ids.size <= keepRecent then None
    else
      val keepSet = ids.takeRight(keepRecent).toSet
      val clearSet = ids.filterNot(keepSet.contains).toSet
      var replaced = 0
      var freed = 0
      val out = messages.map {
        case msg @ Message(_, Right(blocks), _, _, _, _) =>
          val newBlocks = blocks.map {
            case tr: ContentBlock.ToolResult if clearSet.contains(tr.toolUseId) =>
              val marker = "[Tool output slimmed to free context space — re-run the tool if you need it again"
              if tr.content.startsWith(marker) then tr
              else
                replaced += 1
                freed += math.max(0, tr.content.length - marker.length - 20)
                tr.copy(
                  content = s"$marker; ${tr.content.length} chars removed]"
                )
            case other => other
          }
          msg.copy(content = Right(newBlocks))
        case other => other
      }
      if replaced > 0 then Some(SlimResult(out, replaced, freed)) else None
  end slimCompactableToolResults

  // ============================================================
  // Request-facing trigger projection + compaction no-progress escape
  // (2026-12-18 auto-compaction livelock fix)
  // ============================================================

  /**
   * Trigger-time estimate must reflect what actually rides the wire, not the raw
   * persisted history: the request-side passes (FastMicroCompact / ToolResultTtl /
   * the L1 slim rung all share [[CompactableTools]] + keep-newest-5) replace old
   * re-runnable tool results with placeholders before a request is sent. This pure
   * projection applies the same slim so a history whose oversized tool results are
   * trimmed on the wire no longer trips the estimate gate at full original size.
   */
  def requestProjection(messages: List[Message], keepRecent: Int = 5): List[Message] =
    slimCompactableToolResults(messages, keepRecent).map(_.messages).getOrElse(messages)

  /** Token estimate of the request-facing projection of `messages`. */
  def estimateRequestTokens(messages: List[Message]): Int =
    TokenEstimator.estimate(requestProjection(messages))

  /** Material progress = at least a 10% drop in estimated context tokens. */
  def compactionMadeMaterialProgress(beforeTokens: Int, afterTokens: Int): Boolean =
    beforeTokens > 0 && afterTokens <= (beforeTokens * 9) / 10

  /** Prefix of the tool-result placeholder written by [[shrinkVolumeHog]] (idempotence guard). */
  private val ShrunkToolResultPrefix = "[Tool output removed by auto-compaction to free context space —"

  /** Outcome of the targeted volume-hog shrink (see [[shrinkVolumeHog]]). */
  final case class ShrinkOutcome(messages: List[Message], shrunk: Int, freedTokens: Int, detail: String)

  /**
   * Targeted shrink of the context-volume hogs when a completed compaction made
   * no progress (estimate still over threshold). Removes the heaviest shrinkable
   * blocks — oversized Image payloads and oversized ToolResult bodies — until the
   * estimate falls at or below `targetTokens` or no shrinkable hog remains.
   *
   * Structure-preserving: ToolResult blocks stay in place (pairing stays legal),
   * Image blocks degrade to a text placeholder (same spirit as the OpenAI wire
   * self-heal / emergencyClean image strip). User prose is never truncated.
   */
  def shrinkVolumeHog(messages: List[Message], targetTokens: Int, minBlockTokens: Int = 512): ShrinkOutcome =
    def blockTokens(b: ContentBlock): Int = b match
      case ContentBlock.Image(data, mt) => TokenEstimator.estimateImageTokens(data, mt)
      case ContentBlock.ToolResult(_, content, _) => TokenEstimator.estimateWeightedChars(content) / 4
      case _ => 0

    def isShrinkable(b: ContentBlock): Boolean = b match
      case ContentBlock.Image(_, _) => true
      case tr: ContentBlock.ToolResult =>
        !tr.content.startsWith(ToolResultPlaceholder) && !tr.content.startsWith(ShrunkToolResultPrefix)
      case _ => false

    def replace(b: ContentBlock, tokens: Int): ContentBlock = b match
      case ContentBlock.Image(_, mt) =>
        ContentBlock.Text(s"[image removed by auto-compaction to free context space — $mt, ~$tokens tokens]")
      case tr: ContentBlock.ToolResult =>
        tr.copy(
          content = s"$ShrunkToolResultPrefix ${tr.content.length} chars saved; re-run the tool if you need it again]"
        )
      case other => other

    @scala.annotation.tailrec
    def loop(msgs: List[Message], shrunk: Int, freed: Int, guard: Int): (List[Message], Int, Int) =
      val current = TokenEstimator.estimate(msgs)
      if current <= targetTokens || guard <= 0 then (msgs, shrunk, freed)
      else
        val candidates = msgs.zipWithIndex.flatMap { case (m, mi) =>
          m.content.toOption.toList.flatten.zipWithIndex.collect {
            case (b, bi) if isShrinkable(b) && blockTokens(b) > minBlockTokens => (mi, bi, blockTokens(b))
          }
        }
        candidates.maxByOption(_._3) match
          case None => (msgs, shrunk, freed)
          case Some((mi, bi, tokens)) =>
            val msg = msgs(mi)
            val blocks = msg.content.getOrElse(Nil)
            val msgs2 = msgs.updated(mi, msg.copy(content = Right(blocks.updated(bi, replace(blocks(bi), tokens)))))
            val delta = math.max(0, current - TokenEstimator.estimate(msgs2))
            loop(msgs2, shrunk + 1, freed + delta, guard - 1)

    val before = TokenEstimator.estimate(messages)
    val (result, shrunk, freed) = loop(messages, 0, 0, guard = 64)
    val after = TokenEstimator.estimate(result)
    val detail =
      if shrunk == 0 then "no shrinkable hogs"
      else s"shrunk=$shrunk tokens $before→$after"
    ShrinkOutcome(result, shrunk, freed, detail)
  end shrinkVolumeHog

  // Placeholder for stripped tool results
  private val ToolResultPlaceholder = "[Output removed to free context space]"

  /**
   * Stateful-receipt tools (2026-12-17 fix batch): their ToolResult carries
   * pending request identity (requestId / correlationId) or an answer whose
   * loss makes the model re-ask / re-Pop the same question. `stripToolResults`
   * leaves their result content VERBATIM while every other tool result is
   * replaced by [[ToolResultPlaceholder]].
   */
  private val StatefulReceiptToolNameFragments: List[String] =
    List("askuser", "askhost", "permission")

  /**
   * Content-level receipt markers — fallback when the declaring ToolUse is not
   * in the list (or the tool name is not one of the known ask tools). A
   * non-blocking AskUser ack starts with `requestId=`; AskHost requests carry
   * `[AskHost request` / late replies `[ASKHOST-LATE-REPLY]`.
   */
  private val StatefulReceiptContentMarkers: List[String] = List(
    "non-blocking: the answer will arrive later",
    "[AskHost request",
    "[ASKHOST-LATE-REPLY]"
  )

  /** Log/desc label for the image-strip pass (no placeholder block is emitted). */
  private val ImageStripLabel = "image payloads"

  /**
   * Persisted-output marker — mirrors ToolResultGuard's tag so previews that
   * were already persisted by the write-path guard are recognized as such
   * (they are small and must NOT be re-persisted or re-stripped).
   */
  private val PersistedTag = "<persisted-output>"

  /**
   * Emergency context cleanup — progressive, non-destructive approach.
   * Does NOT require LLM. Applied when compaction fails repeatedly.
   *
   * Priority (each step only runs if previous was insufficient):
   *   1. Strip large ToolResult content (keep tool_use/tool_result structure) and
   *      drop Image payloads (#5110: base64 screenshots are the dominant token
   *      weight — leaving them made the 0.95 hard guard re-fire every dispatch
   *      with the same message count, 22→22/23→23/30→30/40→40, never shrinking
   *      the context). Image-only messages disappear entirely; mixed
   *      text+image messages keep their text.
   *   2. Remove oldest tool-result message pairs entirely
   *   3. Keep only last N messages
   *
   * @param messages   current message history
   * @param keepAtEnd  minimum messages to keep at the tail (default 20)
   * @return cleaned messages + description of what was done
   */
  def emergencyClean(
    messages: List[Message],
    keepAtEnd: Int = 20
  ): (List[Message], String) =

    // Phase 1: Replace ToolResult content with placeholder (stateful receipts kept) + drop Image payloads
    val (strippedTools, _) = stripToolResults(messages)
    val (stripped, imagesRemoved, imageMessagesDropped) = stripImages(strippedTools)
    val phase1 = stripped
    val p1Freed = estimateChars(messages) - estimateChars(phase1)
    if p1Freed > 0 || imagesRemoved > 0 then
      logger.info(
        s"Emergency clean phase 1: stripped tool result content${
            if imagesRemoved > 0 then
              s", removed $imagesRemoved $ImageStripLabel" +
                s" ($imageMessagesDropped image-only messages dropped)"
            else ""
          }, freed ~${p1Freed / 1024}k chars"
      )
    end if

    // If we removed enough, stop here
    if phase1.size <= keepAtEnd * 2 then
      val imageNote =
        if imagesRemoved > 0 then
          s", removed $imagesRemoved $ImageStripLabel ($imageMessagesDropped image-only messages dropped)"
        else ""
      val desc =
        if p1Freed > 0 || imagesRemoved > 0
        then s"Stripped ${countToolResults(phase1)} tool results$imageNote, kept all ${phase1.size} messages"
        else s"No tool results or images to strip, ${phase1.size} messages kept"
      (seal(phase1, messages.size), desc)
    else
      // Phase 2: Remove oldest tool-result message pairs (user messages containing ToolResult blocks)
      val phase2 = removeOldToolResultMessages(phase1, keepAtEnd)
      val p2Removed = phase1.size - phase2.size
      if p2Removed > 0 then
        logger.info(
          s"Emergency clean phase 2: removed $p2Removed oldest tool-result messages, ${phase2.size} remaining"
        )
      end if

      if phase2.size <= keepAtEnd * 2 then
        val desc = s"Stripped tool results + removed $p2Removed oldest tool-result messages, ${phase2.size} remaining"
        (seal(phase2, messages.size), desc)
      else
        // Phase 3: Keep only last N messages
        val phase3 = phase2.takeRight(keepAtEnd)
        logger.info(s"Emergency clean phase 3: truncated to last $keepAtEnd messages")
        val desc = s"Stripped tool results + removed old messages, kept last $keepAtEnd of ${messages.size}"
        // Orphan guard (2026-08-23 deepseek 422): a bare takeRight can cut
        // between an assistant(tool_use) and its user(tool_result), leaving
        // the result as the HEAD message with no preceding tool_use — Anthropic
        // protocol rejects it ("Each tool_result block must have a
        // corresponding tool_use block"). ensureHeadUser alone misses this
        // because tool_result messages ARE User role. Drop orphaned head
        // results (their tool_use was truncated away, the result is dangling).
        (seal(phase3, messages.size), desc)
      end if
    end if
  end emergencyClean

  /**
   * Budget-driven emergency clean for the P0-2 hard guard (2026-12-17 fix
   * batch). Same progressive steps as [[emergencyClean]] but every phase is
   * checked against the token budget (`TokenEstimator.estimate <= targetTokens`)
   * instead of the old message-count shortcut (`size <= keepAtEnd * 2`), and
   * when phases 1–3 still exceed the budget it progressively shrinks the tail
   * (phase 4) until the estimate fits or only ONE message remains.
   *
   * Guarantee: the returned report either has `belowTarget = true` (estimate
   * at or below target) or `belowTarget = false` with an explicit
   * "CANNOT reduce below target" description — never a silent no-op that lets
   * the hard guard re-fire on the same estimate.
   */
  def emergencyCleanToBudget(
    messages: List[Message],
    targetTokens: Int,
    keepAtEnd: Int = 20
  ): EmergencyCleanReport =
    val estBefore = TokenEstimator.estimate(messages)
    def finish(cleaned: List[Message], desc: String, below: Boolean): EmergencyCleanReport =
      EmergencyCleanReport(
        messages = cleaned,
        desc = desc,
        beforeMessages = messages.size,
        afterMessages = cleaned.size,
        estimateBefore = estBefore,
        estimateAfter = TokenEstimator.estimate(cleaned),
        targetTokens = targetTokens,
        belowTarget = below
      )
    def fits(msgs: List[Message]): Boolean = TokenEstimator.estimate(msgs) <= targetTokens

    // Phase 1: strip non-stateful tool results (stateful receipts verbatim) + drop images
    val (strippedTools, keptReceipts) = stripToolResults(messages)
    val (stripped, imagesRemoved, imageMessagesDropped) = stripImages(strippedTools)
    val p1 = seal(stripped, messages.size)
    val imageNote =
      if imagesRemoved > 0 then
        s", removed $imagesRemoved $ImageStripLabel ($imageMessagesDropped image-only messages dropped)"
      else ""
    if fits(p1) then
      finish(
        p1,
        s"budget phase1: stripped tool results (kept $keptReceipts stateful receipts)$imageNote, " +
          s"kept all ${p1.size} messages, est=${TokenEstimator.estimate(p1)} <= target=$targetTokens",
        below = true
      )
    else
      // Phase 2: remove oldest tool-result messages
      val p2 = seal(removeOldToolResultMessages(p1, keepAtEnd), messages.size)
      if fits(p2) then
        finish(
          p2,
          s"budget phase2: stripped tool results$imageNote + removed ${p1.size - p2.size} oldest tool-result messages, " +
            s"${p2.size} remaining, est=${TokenEstimator.estimate(p2)} <= target=$targetTokens",
          below = true
        )
      else
        // Phase 3: keep only the last keepAtEnd messages
        val p3 = seal(p2.takeRight(keepAtEnd), messages.size)
        if fits(p3) then
          finish(
            p3,
            s"budget phase3: stripped tool results$imageNote + kept last $keepAtEnd messages (${p3.size}), " +
              s"est=${TokenEstimator.estimate(p3)} <= target=$targetTokens",
            below = true
          )
        else
          // Phase 4: progressively shrink the tail until the estimate fits or only 1 message remains.
          var cur = p3
          var curEst = TokenEstimator.estimate(cur)
          var k = math.max(1, p3.size - 1)
          while k >= 1 && curEst > targetTokens do
            cur = seal(p3.takeRight(k), messages.size)
            curEst = TokenEstimator.estimate(cur)
            k -= 1
          if curEst <= targetTokens then
            finish(
              cur,
              s"budget phase4: stripped tool results$imageNote + progressively truncated to ${cur.size} messages, " +
                s"est=$curEst <= target=$targetTokens",
              below = true
            )
          else
            finish(
              cur,
              s"budget exhausted: CANNOT reduce below target — est=$curEst > target=$targetTokens after " +
                s"reducing ${messages.size} -> ${cur.size} messages; cannot reduce further",
              below = false
            )
    end if
  end emergencyCleanToBudget

  /** Drop orphan head tool_results, repair unpaired tool blocks, then ensure a user head. */
  private def seal(messages: List[Message], originalSize: Int): List[Message] =
    ensureHeadUser(repairToolPairs(dropOrphanHeadToolResults(messages)), originalSize)

  /** Map tool_use id → declared tool name across the list (for stateful-receipt detection). */
  private def collectToolNames(messages: List[Message]): Map[String, String] =
    val names = scala.collection.mutable.HashMap.empty[String, String]
    messages.foreach {
      case Message(_, Right(blocks), _, _, _, _) =>
        blocks.foreach {
          case ContentBlock.ToolUse(id, name, _, _) if id.nonEmpty => names.update(id, name)
          case _ => ()
        }
      case _ => ()
    }
    names.toMap

  /**
   * A stateful receipt is kept verbatim by [[stripToolResults]]: its declaring
   * tool is an ask/permission tool, or its content carries receipt markers
   * (`requestId=` prefix / `requestId=asknb-` / `requestId=perm-` / the
   * non-blocking ack / AskHost markers).
   */
  private def isStatefulReceipt(toolUseId: String, content: String, toolNames: Map[String, String]): Boolean =
    val byName = toolNames.get(toolUseId).exists { name =>
      val lower = name.toLowerCase
      StatefulReceiptToolNameFragments.exists(lower.contains)
    }
    val c = if content == null then "" else content.trim
    byName ||
    c.startsWith("requestId=") ||
    c.contains("requestId=asknb-") ||
    c.contains("requestId=perm-") ||
    StatefulReceiptContentMarkers.exists(c.contains)

  /**
   * Replace ToolResult block content with a short placeholder, EXCEPT stateful
   * receipts (AskUser / AskHost / permission class), which are preserved
   * verbatim so pending requestIds and answers survive an emergency clean.
   * Returns (cleaned, keptStatefulReceipts).
   */
  private def stripToolResults(messages: List[Message]): (List[Message], Int) =
    val toolNames = collectToolNames(messages)
    var kept = 0
    val out = messages.map {
      case msg @ Message(_, Right(blocks), _, _, _, _) =>
        val stripped = blocks.map {
          case tr: ContentBlock.ToolResult =>
            if isStatefulReceipt(tr.toolUseId, tr.content, toolNames) then
              kept += 1
              tr
            else tr.copy(content = ToolResultPlaceholder)
          case other => other
        }
        msg.copy(content = Right(stripped))
      case other => other
    }
    (out, kept)

  /** Outcome of the image-cap strip: messages + counts for logs/tests. */
  final case class ImageLimitStripResult(
    messages: List[Message],
    removedImages: Int,
    remainingImages: Int,
    placeholderMessages: Int
  )

  /** Placeholder text kept when a message's only blocks were stripped images (author ruling 2026-12-17 23:25: never silently drop a user's image message). */
  private def imageRemovedPlaceholder(count: Int): String =
    s"[Image removed to fit the model's image limit — $count image payload(s) removed from this message]"

  /**
   * Strip the OLDEST Image blocks until at most `maxImages` remain (image-limit
   * fix, 2026-12-17). Images are dropped in message order (oldest first; the
   * newest images are the most relevant context). A message that also carries
   * ToolResult / Text blocks keeps them (the image side of a tool result is the
   * first thing stripped, the tool_result block stays paired). A message whose
   * blocks were ALL stripped images is NOT dropped silently — it is replaced by
   * a one-line placeholder Text block (author ruling: a user-sent image message
   * must leave a visible placeholder row instead of vanishing).
   * Legal input with ≤ cap images is returned unchanged (zero drift).
   */
  def stripImagesToLimit(messages: List[Message], maxImages: Int): ImageLimitStripResult =
    val cap = math.max(0, maxImages)
    val total = messages.flatMap(_.content.toOption.toList.flatten).count(_.isInstanceOf[ContentBlock.Image])
    if total <= cap then ImageLimitStripResult(messages, 0, total, 0)
    else
      var toRemove = total - cap
      var removed = 0
      var placeholderMessages = 0
      val out = messages.flatMap { msg =>
        msg.content match
          case Right(blocks) if toRemove > 0 && blocks.exists(_.isInstanceOf[ContentBlock.Image]) =>
            val kept = scala.collection.mutable.ListBuffer.empty[ContentBlock]
            var removedHere = 0
            blocks.foreach { b =>
              b match
                case _: ContentBlock.Image if toRemove > 0 =>
                  toRemove -= 1
                  removed += 1
                  removedHere += 1
                case other => kept += other
            }
            if kept.isEmpty then
              placeholderMessages += 1
              List(
                msg.copy(content = Right(List(ContentBlock.Text(imageRemovedPlaceholder(removedHere)))))
              )
            else List(msg.copy(content = Right(kept.toList)))
          case _ => List(msg)
      }
      ImageLimitStripResult(out, removed, total - removed, placeholderMessages)
  end stripImagesToLimit

  /**
   * Drop Image blocks from every message (#5110 hard-guard effectiveness):
   * base64 image payloads dominate TokenEstimator (transport tokens ≈
   * rawBytes/3 — a single 1.3 MB screenshot ≈ 326k tokens), so leaving them
   * meant emergencyClean freed almost nothing and the hard guard re-fired on
   * every dispatch. Returns (cleaned, imagesRemoved, messagesDropped): a
   * message whose only blocks were images is dropped entirely; a message with
   * text keeps its text (and other non-image blocks untouched).
   */
  private def stripImages(messages: List[Message]): (List[Message], Int, Int) =
    var imagesRemoved = 0
    var messagesDropped = 0
    val out = messages.flatMap { msg =>
      msg.content match
        case Right(blocks) if blocks.exists(_.isInstanceOf[ContentBlock.Image]) =>
          val remaining = blocks.filterNot(_.isInstanceOf[ContentBlock.Image])
          imagesRemoved += blocks.count(_.isInstanceOf[ContentBlock.Image])
          if remaining.isEmpty then
            messagesDropped += 1
            Nil
          else List(msg.copy(content = Right(remaining)))
        case _ => List(msg)
    }
    (out, imagesRemoved, messagesDropped)

  /**
   * Remove the oldest user messages that contain ToolResult blocks,
   * and their corresponding assistant messages (the ones with matching ToolUse).
   * Preserves recent conversation and non-tool messages.
   */
  private def removeOldToolResultMessages(messages: List[Message], keepAtEnd: Int): List[Message] =
    // Identify indices of user messages containing ToolResult blocks
    val toolResultIndices = messages.zipWithIndex.collect {
      case (msg, idx) if msg.role == MessageRole.User && hasToolResults(msg) => idx
    }

    // We want to remove the OLDEST tool-result messages, keeping at least `keepAtEnd` messages at the end
    val safeEnd = messages.size - keepAtEnd
    val removableIndices = toolResultIndices.filter(_ < safeEnd).toSet

    // Build a set of tool_use IDs being removed so we can also remove the corresponding ToolUse blocks
    val removedToolUseIds = messages.zipWithIndex
      .collect {
        case (msg, idx) if removableIndices.contains(idx) =>
          msg.content.toOption.toList.flatten.collect { case ContentBlock.ToolResult(id, _, _) =>
            id
          }
      }
      .flatten
      .toSet

    // Filter: remove tool-result messages, and strip matching ToolUse blocks from assistant messages
    messages.zipWithIndex.flatMap { case (msg, idx) =>
      if removableIndices.contains(idx) then Nil
      else if msg.role == MessageRole.Assistant && removedToolUseIds.nonEmpty then
        msg.content match
          case Right(blocks) =>
            val filtered = blocks.filter {
              case ContentBlock.ToolUse(id, _, _, _) => !removedToolUseIds.contains(id)
              case _ => true
            }
            // Drop the assistant message only when stripping the removed ToolUse blocks left
            // it with nothing. A SURVIVING ToolUse is content (#5110: treating it as empty
            // dropped the assistant while its paired ToolResult stayed behind → orphan tool
            // message in the middle of the list → OpenAI-wire 400 messages.[10].tool_call_id).
            val hasContent = filtered.exists {
              case ContentBlock.ToolUse(_, _, _, _) => true
              case ContentBlock.Text(t) if t.trim.isEmpty => false
              case ContentBlock.Thinking(t, _) if t.trim.isEmpty => false
              case _ => true
            }
            if hasContent then List(msg.copy(content = Right(filtered)))
            else Nil
          case _ => List(msg)
      else List(msg)
    }
  end removeOldToolResultMessages

  /**
   * Drop head user messages that contain ONLY orphaned tool_result blocks
   * (their assistant(tool_use) was truncated away by the phase-3 tail cut).
   * Keeps dropping while the head is such a message. A user message that
   * mixes text with tool results is KEPT as-is (it has content beyond the
   * dangling result). Returns the cleaned list.
   */
  def dropOrphanHeadToolResults(messages: List[Message]): List[Message] =
    def headIsOrphanResult(msgs: List[Message]): Boolean =
      msgs.headOption match
        case Some(Message(MessageRole.User, Right(blocks), _, _, _, _)) =>
          blocks.nonEmpty && blocks.forall(_.isInstanceOf[ContentBlock.ToolResult])
        case _ => false
    def go(msgs: List[Message]): List[Message] =
      if headIsOrphanResult(msgs) then go(msgs.tail) else msgs
    go(messages)

  /** Output of the reusable tool-pair repair: repaired messages + repair list. */
  final case class ToolPairRepairResult(messages: List[Message], repairs: List[String])

  /**
   * Reusable pure full-scan tool-pair repair (2026-12-17 fix batch, incident
   * delegate-nebflow-1d3a0008): input message list → repaired message list +
   * repair ledger. Every ToolResult must have a corresponding ToolUse in an
   * EARLIER assistant message; every ToolUse must have a corresponding
   * ToolResult LATER. Unpaired blocks are dropped (a message left with no
   * blocks is dropped); Text / Image / Thinking and Left(text) are untouched.
   *
   * Two consumers: (1) compaction self-check (every ladder rung / final
   * compacted history), (2) the freeze-recovery batch calling it on existing
   * history before resume. Idempotent; legal input returns (input, Nil).
   */
  def repairToolPairsWithReport(messages: List[Message]): ToolPairRepairResult =
    // Gather ToolUse / ToolResult occurrences by id, then pair result→latest
    // unmatched preceding use. Anything unmatched is orphan/dangling.
    val usesById = scala.collection.mutable.HashMap.empty[String, scala.collection.mutable.ArrayBuffer[(Int, Int)]]
    val results = scala.collection.mutable.ArrayBuffer.empty[(Int, Int, String)]
    messages.zipWithIndex.foreach { case (msg, idx) =>
      msg.content.toOption.foreach { blocks =>
        msg.role match
          case MessageRole.Assistant =>
            blocks.zipWithIndex.foreach {
              case (ContentBlock.ToolUse(id, _, _, _), bIdx) if id.nonEmpty =>
                usesById.getOrElseUpdate(id, scala.collection.mutable.ArrayBuffer.empty) += ((idx, bIdx))
              case _ => ()
            }
          case MessageRole.User =>
            blocks.zipWithIndex.foreach {
              case (ContentBlock.ToolResult(id, _, _), bIdx) =>
                results += ((idx, bIdx, id))
              case _ => ()
            }
          case _ => ()
      }
    }
    val matchedUses = scala.collection.mutable.HashSet.empty[(Int, Int)]
    val matchedResults = scala.collection.mutable.HashSet.empty[(Int, Int)]
    results.foreach { case (resMsgIdx, resBlockIdx, id) =>
      val candidates = usesById.getOrElse(id, scala.collection.mutable.ArrayBuffer.empty)
      var found = -1
      var i = candidates.length - 1
      while i >= 0 && found < 0 do
        val key = candidates(i)
        if key._1 < resMsgIdx && !matchedUses.contains(key) then found = i
        i -= 1
      if found >= 0 then
        matchedUses += candidates(found)
        matchedResults += ((resMsgIdx, resBlockIdx))
    }
    val repairs = scala.collection.mutable.ListBuffer.empty[String]
    val out = scala.collection.mutable.ListBuffer.empty[Message]
    messages.zipWithIndex.foreach { case (msg, idx) =>
      msg.content match
        case Right(blocks) =>
          val filtered = blocks.zipWithIndex.flatMap { case (b, bIdx) =>
            b match
              case ContentBlock.ToolUse(id, _, _, _) =>
                if matchedUses.contains((idx, bIdx)) then List(b)
                else
                  repairs += s"m$idx: dropped dangling tool_use id=$id (no later tool_result)"
                  Nil
              case ContentBlock.ToolResult(id, _, _) =>
                if matchedResults.contains((idx, bIdx)) then List(b)
                else
                  repairs += s"m$idx: dropped orphan tool_result id=$id (no preceding tool_use)"
                  Nil
              case other => List(other)
          }
          if filtered.isEmpty && blocks.nonEmpty then
            repairs += s"m$idx: dropped message (all blocks were unpaired tool blocks)"
          else out += msg.copy(content = Right(filtered))
        case Left(_) => out += msg
    }
    ToolPairRepairResult(out.toList, repairs.toList)
  end repairToolPairsWithReport

  /**
   * #5110 tool-pair repair (list-only compatibility wrapper). Applied at every
   * emergencyClean exit AND on the OpenAI wire (requestMessages) as last-line
   * defense; new callers that need the repair ledger use
   * [[repairToolPairsWithReport]].
   */
  def repairToolPairs(messages: List[Message]): List[Message] =
    repairToolPairsWithReport(messages).messages

  /** Pure invariant check: violations of the tool_use/tool_result pairing invariant (empty = legal). */
  def toolPairViolations(messages: List[Message]): List[String] =
    repairToolPairsWithReport(messages).repairs

  private def hasToolResults(msg: Message): Boolean =
    msg.content match
      case Right(blocks) => blocks.exists(_.isInstanceOf[ContentBlock.ToolResult])
      case _ => false

  private def countToolResults(messages: List[Message]): Int =
    messages
      .flatMap(_.content.toOption.toList.flatten)
      .count(_.isInstanceOf[ContentBlock.ToolResult])

  /** Rough char estimate of message list. */
  private def estimateChars(messages: List[Message]): Int =
    messages.map { msg =>
      msg.content match
        case Left(text) => text.length
        case Right(blocks) =>
          blocks.map {
            case ContentBlock.Text(t) => t.length
            case ContentBlock.ToolResult(_, content, _) => content.length
            case ContentBlock.ToolUse(_, _, input, _) => input.asJson.noSpaces.length
            case ContentBlock.Thinking(t, _) => t.length
            // 2026-12-18: keep the char proxy consistent with TokenEstimator's
            // image cost (a 1.3 MB base64 image ≈ 325k tokens, not 100 chars).
            case ContentBlock.Image(data, mt) => TokenEstimator.estimateImageTokens(data, mt) * 4
          }.sum
    }.sum

  /**
   * Ensure the message list starts with a user message (required by most LLM APIs).
   * If the first message is not user role, prepend a system marker.
   */
  private def ensureHeadUser(messages: List[Message], originalSize: Int): List[Message] =
    messages.headOption match
      case Some(head) if head.role == MessageRole.User => messages
      case _ =>
        val marker = Message(
          MessageRole.User,
          Left(
            s"[System: Context was cleaned to free space. Reduced from $originalSize to ${messages.size} messages.]"
          )
        )
        marker +: messages

  // ============================================================
  // #38 Layer B — compact 轮输入的大结果精准剔除（2026-09-01）
  // 单级压缩的 compact turn 之前跳过 FastMicroCompact/ToolResultTtl
  // （"需要全量历史"）→ 大 ToolResult 在压缩路径上零剔除 → 历史 >1M
  // 时 provider 拒绝 compact 请求 → 失败冷却刷新 → 永久死锁。
  // 修复：喂给压缩轮的输入先剔除 >maxChars 的 ToolResult（占位符+落盘
  // 路径），压缩轮只需全文概貌 + 路径引用，不需要大结果本体。
  // 小结果（≤maxChars）与结构原样保留；已落盘预览（<persisted-output>）
  // 本身体积小，不重复处理。产物形态（summary 替换历史）不动。
  // ============================================================

  /**
   * 扫描 messages 中 >maxChars 且未落盘的 ToolResult 全文（写路径守卫
   * 上线前的存量，或任何漏网）。返回 (toolUseId, content) 列表。
   */
  private def collectOversized(
    messages: List[Message],
    maxChars: Int
  ): List[(String, String)] =
    messages
      .flatMap(_.content.toOption.toList.flatten)
      .collect {
        case ContentBlock.ToolResult(toolUseId, content, _)
            if content.length > maxChars && !content.startsWith(PersistedTag) =>
          (toolUseId, content)
      }

  /**
   * 确保所有 >maxChars 且未落盘的 ToolResult 全文已写盘。落盘目录与
   * ToolResultGuard 一致：~/.nebflow/tool-results/{sessionId}/{toolUseId}.txt。
   * 写路径已拦住的（<persisted-output> 预览）跳过。
   */
  def persistOversizedToolResults(
    messages: List[Message],
    sessionId: String,
    maxChars: Int = Defaults.DefaultMaxResultSizeChars
  ): IO[Unit] =
    collectOversized(messages, maxChars).traverse_ { case (toolUseId, content) =>
      IO.blocking {
        val dir = PathUtil.dataRoot / "tool-results" / sessionId
        os.makeDir.all(dir)
        val path = dir / s"$toolUseId.txt"
        if !os.exists(path) then os.write.over(path, content)
        logger.info(
          s"Compaction pre-pass: persisted oversized ToolResult $toolUseId (${content.length} chars) to $path"
        )
      }
    }

  /**
   * 纯函数：把 >maxChars 且未落盘的 ToolResult content 替换为占位符+落盘
   * 路径提示。小结果、已落盘预览、非 ToolResult 块全部原样保留。
   */
  def stripOversizedToolResults(
    messages: List[Message],
    sessionId: String,
    maxChars: Int = Defaults.DefaultMaxResultSizeChars
  ): List[Message] =
    messages.map {
      case msg @ Message(_, Right(blocks), _, _, _, _) =>
        val stripped = blocks.map {
          case tr @ ContentBlock.ToolResult(toolUseId, content, _)
              if content.length > maxChars && !content.startsWith(PersistedTag) =>
            // 模型可见文案统一正斜杠：os.Path.toString 在 Windows 出反斜杠形态，
            // 占位符断言/展示面按 `/` 段比对（NIO 两种分隔符等价，落盘不变）。
            val path = s"${PathUtil.dataRoot / "tool-results" / sessionId / s"$toolUseId.txt"}".replace('\\', '/')
            tr.copy(
              content = s"""$PersistedTag
                   |Output too large (${content.length} chars). Full output saved to: $path
                   |</persisted-output>""".stripMargin
            )
          case other => other
        }
        msg.copy(content = Right(stripped))
      case other => other
    }

  /** 压缩轮输入预处理：先补落盘（IO），再纯函数剔除。供 AgentCore 调用。 */
  def prepareCompactionInput(
    messages: List[Message],
    sessionId: String,
    maxChars: Int = Defaults.DefaultMaxResultSizeChars
  ): IO[List[Message]] =
    persistOversizedToolResults(messages, sessionId, maxChars)
      .map(_ => stripOversizedToolResults(messages, sessionId, maxChars))

end CompactUtils
