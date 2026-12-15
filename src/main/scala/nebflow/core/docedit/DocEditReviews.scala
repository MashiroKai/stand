package nebflow.core.docedit

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.{BoundTarget, NebflowLogger}

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, StandardCopyOption}
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

import scala.jdk.CollectionConverters.*
import scala.util.control.NonFatal

/**
 * Pending-review ledger for the generic `diff_edit` tool.
 *
 * Model (author ruling 2, design §3): the tool call itself NEVER writes the
 * document. It validates the requested replacement blocks against the current
 * disk content and returns diff blocks + a review id. The user then decides
 * per block (accept / reject), or accepts/rejects all in the Canvas document
 * page. Accepted blocks are merged into the document and audited; rejected
 * blocks are dropped without writing. If the document changed on disk while
 * the review was pending, actions are refused with an explicit regenerate
 * prompt rather than silently overwriting external changes.
 *
 * The ledger is in-memory per process (like AskEditReviews): pending reviews
 * are session-scoped interaction state.
 */
final case class DocEditBlock(
  id: String,
  label: Option[String],
  oldText: String,
  newText: String,
  anchor: Option[Json],
  oldStartLine: Int,
  oldLineCount: Int,
  newStartLine: Int,
  newLineCount: Int,
  removedLines: List[String],
  addedLines: List[String]
):

  def toJson: Json = Json.obj(
    "id" -> id.asJson,
    "label" -> label.asJson,
    "oldText" -> oldText.asJson,
    "newText" -> newText.asJson,
    "anchor" -> anchor.getOrElse(Json.Null),
    "oldStartLine" -> oldStartLine.asJson,
    "oldLineCount" -> oldLineCount.asJson,
    "newStartLine" -> newStartLine.asJson,
    "newLineCount" -> newLineCount.asJson,
    "removedLines" -> removedLines.asJson,
    "addedLines" -> addedLines.asJson
  )

final case class DocEditReview(
  reviewId: String,
  sessionId: String,
  path: String,
  fileName: String,
  device: Option[String],
  acceptedText: String,
  blocks: List[DocEditBlock],
  createdAt: Long,
  updatedAt: Long
):
  def count: Int = blocks.length

  def toJson: Json = Json.obj(
    "reviewId" -> reviewId.asJson,
    "sessionId" -> sessionId.asJson,
    "path" -> path.asJson,
    "fileName" -> fileName.asJson,
    "device" -> device.asJson,
    "baseText" -> acceptedText.asJson,
    "blocks" -> blocks.map(_.toJson).asJson,
    "count" -> count.asJson,
    "updatedAt" -> updatedAt.asJson
  )

/** One requested replacement block (`oldText` → `newText`). */
final case class DocEditSpec(
  oldText: String,
  newText: String,
  label: Option[String] = None,
  anchor: Option[Json] = None
)

object DocEditReviews:

  val MaxFileChars: Int = 512 * 1024

  private val logger = NebflowLogger.forName("nebflow.docedit")
  private val seq = new AtomicLong(0L)
  private val store = new ConcurrentHashMap[String, DocEditReview]().asScala
  private val locks = new ConcurrentHashMap[String, AnyRef]().asScala
  private def lockOf(sid: String): AnyRef = locks.getOrElseUpdate(sid, new Object)

  sealed trait ResolveResult

  object ResolveResult:
    final case class Kept(review: DocEditReview) extends ResolveResult
    final case class Cleared(path: String, reviewId: String) extends ResolveResult

  private def splitLines(content: String): List[String] =
    content.split("\\r?\\n", -1).toList

  private def detectLineSep(content: String): String =
    if content.contains("\r\n") then "\r\n" else "\n"

  private def writeAtomic(path: Path, content: String): Unit =
    val tmp = Files.createTempFile(path.getParent, "docedit-", ".tmp")
    Files.write(tmp, content.getBytes(StandardCharsets.UTF_8))
    Files.move(
      tmp,
      path,
      StandardCopyOption.REPLACE_EXISTING,
      StandardCopyOption.ATOMIC_MOVE
    )

  private def readDisk(path: String): String =
    new String(Files.readAllBytes(Path.of(path)), StandardCharsets.UTF_8)

  private def occurrences(haystack: String, needle: String): Int =
    var count = 0
    var i = haystack.indexOf(needle)
    while i >= 0 do
      count += 1
      i = haystack.indexOf(needle, i + needle.length)
    count

  private def lineOf(content: String, offset: Int): Int =
    var line = 1
    var i = 0
    while i < offset && i < content.length do
      if content.charAt(i) == '\n' then line += 1
      i += 1
    line

  private def applyBlockToText(text: String, block: DocEditBlock): Either[String, String] =
    val count = occurrences(text, block.oldText)
    if count == 0 then Left(s"block ${block.id}: oldText no longer found in the document")
    else if count > 1 then Left(s"block ${block.id}: oldText matches $count locations — add surrounding context")
    else
      val i = text.indexOf(block.oldText)
      Right(text.substring(0, i) + block.newText + text.substring(i + block.oldText.length))

  private def normalizedDevice(raw: Option[String]): Option[String] =
    raw
      .flatMap(d => Option(d.trim).filter(_.nonEmpty))
      .map(d => if d.equalsIgnoreCase("local") then "" else d)
      .flatMap {
        case "" => None
        case d => Some(d)
      }

  /**
   * Create a pending review (no disk write).
   *
   * Permission + target validation: the target document must resolve to the
   * session's bound document (identity-normalized path) and the target device
   * must equal the bound device. `bound` must be a doc binding.
   */
  def propose(
    sessionId: String,
    bound: BoundTarget,
    requestedPath: String,
    requestedDevice: Option[String],
    edits: List[DocEditSpec]
  ): IO[Either[String, DocEditReview]] =
    IO.blocking {
      def deny(reason: String): Left[String, DocEditReview] =
        DocEditAudit.record(sessionId, "propose", requestedPath, "", "deny", reason)
        Left(reason)

      if sessionId.trim.isEmpty then deny("diff_edit requires a temporary session identity")
      else if !bound.isDoc then deny("diff_edit is available only to document-bound temporary sessions")
      else if normalizedDevice(requestedDevice) != bound.device.map(_.trim).filter(_.nonEmpty) then
        deny(
          s"diff_edit target device ${requestedDevice.getOrElse("(local)")} does not match the bound document device " +
            s"${bound.device.getOrElse("(local)")}"
        )
      else if bound.device.exists(_.trim.nonEmpty) then
        deny("remote document diff edit is not available on this build; no local copy was changed")
      else
        DocPathBoundary.decideSync(bound.ref, requestedPath) match
          case d if d.refused => deny(d.reason)
          case d =>
            if edits.isEmpty then deny("diff_edit requires at least one {oldText, newText} change block")
            else
              try
                val p = Path.of(d.canonical)
                if !Files.isRegularFile(p) then deny(s"the bound document is not a regular file (${d.canonical})")
                else
                  val bytes = Files.readAllBytes(p)
                  if bytes.length > MaxFileChars then
                    deny(s"the document is larger than $MaxFileChars chars (diff edit cap)")
                  else if bytes.contains(0.toByte) then deny("binary content (NUL byte) is not editable")
                  else
                    val decoded =
                      try
                        Right(
                          StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString
                        )
                      catch case NonFatal(_) => Left("binary content (not valid UTF-8) is not editable")
                    decoded match
                      case Left(why) => deny(why)
                      case Right(text) =>
                        proposeUnlocked(sessionId, bound, d.canonical, text, edits, deny)
              catch
                case NonFatal(e) =>
                  deny(
                    s"diff_edit failed to read the bound document (${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)})"
                  )
    }

  private def proposeUnlocked(
    sessionId: String,
    bound: BoundTarget,
    canonical: String,
    text: String,
    edits: List[DocEditSpec],
    deny: String => Left[String, DocEditReview]
  ): Either[String, DocEditReview] =
    val bad = edits.zipWithIndex.collectFirst {
      case (e, i) if e.oldText.isEmpty =>
        s"block #$i: oldText must be non-empty (diff edit never creates files)"
      case (e, i) if e.oldText == e.newText =>
        s"block #$i: oldText and newText are identical — no change to propose"
      case (e, i) if occurrences(text, e.oldText) == 0 =>
        s"block #$i: oldText not found in the bound document — read the file and match exactly"
      case (e, i) if occurrences(text, e.oldText) > 1 =>
        s"block #$i: oldText matches ${occurrences(text, e.oldText)} locations — add surrounding context to make it unique"
    }
    bad match
      case Some(reason) => deny(reason)
      case None =>
        val spans = edits.map(e => (text.indexOf(e.oldText), text.indexOf(e.oldText) + e.oldText.length))
        val sortedSpans = spans.sortBy(_._1)
        val overlap = sortedSpans.zip(sortedSpans.drop(1)).exists { case ((_, e1), (s2, _)) => s2 < e1 }
        if overlap then deny("diff_edit change blocks overlap — split or reorder them so each targets distinct text")
        else
          lockOf(sessionId).synchronized {
            store.get(sessionId) match
              case Some(prev) if prev.blocks.nonEmpty =>
                deny(
                  s"a diff_edit review (${prev.reviewId}) is already pending for this session — " +
                    "accept/reject its blocks before proposing another change"
                )
              case _ =>
                val now = System.currentTimeMillis()
                val rid = s"dr-${seq.incrementAndGet()}"
                val blocks = edits.zipWithIndex
                  .zip(spans)
                  .map { case ((e, i), (start, _)) =>
                    val oldStart = lineOf(text, start)
                    val removed = e.oldText.split("\n", -1).toList
                    val added = e.newText.split("\n", -1).toList
                    DocEditBlock(
                      id = s"b$i",
                      label = e.label,
                      oldText = e.oldText,
                      newText = e.newText,
                      anchor = e.anchor,
                      oldStartLine = oldStart,
                      oldLineCount = removed.length,
                      newStartLine = oldStart,
                      newLineCount = added.length,
                      removedLines = removed,
                      addedLines = added
                    )
                  }
                  .toList
                val review = DocEditReview(
                  reviewId = rid,
                  sessionId = sessionId,
                  path = canonical,
                  fileName = bound.name,
                  device = bound.device,
                  acceptedText = text,
                  blocks = blocks,
                  createdAt = now,
                  updatedAt = now
                )
                store.update(sessionId, review)
                DocEditAudit.record(sessionId, "propose", canonical, blocks.map(_.id).mkString(","), "allow")
                logger.info(s"diff edit proposed: $rid -> $canonical (${blocks.length} block(s))")
                Right(review)
          }

  /** Current pending review for a session (replay face). */
  def reviewFor(sessionId: String): Option[DocEditReview] = store.get(sessionId)

  /** Remove a pending review without touching disk (test/cleanup face). */
  def resetForTest(sessionId: String): Unit = store.remove(sessionId)

  private def staleCheck(review: DocEditReview): Either[String, Unit] =
    try
      val disk = readDisk(review.path)
      if disk == review.acceptedText then Right(())
      else
        Left(
          "the document was modified externally after the diff was generated — " +
            "regenerate the diff (call diff_edit again) before accepting or rejecting blocks"
        )
    catch
      case NonFatal(e) =>
        Left(s"could not read ${review.path} (${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)})")

  /**
   * Accept one block (`Some(blockId)`) or all remaining blocks (`None`).
   * Accepted blocks are merged into the document and written atomically, then
   * removed from the pending review; when no blocks remain the review closes.
   */
  def accept(sessionId: String, blockId: Option[String]): IO[Either[String, ResolveResult]] =
    IO.blocking {
      lockOf(sessionId).synchronized {
        store.get(sessionId) match
          case None => Left("accept failed: no pending diff edit review for this session")
          case Some(review) =>
            staleCheck(review) match
              case Left(why) =>
                DocEditAudit.record(sessionId, "accept", review.path, blockId.getOrElse("*"), "deny", why)
                Left(why)
              case Right(()) =>
                val selected: Either[String, (List[DocEditBlock], List[DocEditBlock])] = blockId match
                  case None => Right((review.blocks, Nil))
                  case Some(id) =>
                    review.blocks.find(_.id == id) match
                      case None => Left(s"accept failed: no such block '$id' in the pending review")
                      case Some(b) => Right((List(b), review.blocks.filterNot(_.id == id)))
                selected match
                  case Left(why) => Left(why)
                  case Right((toAccept, remaining)) if toAccept.isEmpty =>
                    Left("accept failed: no pending blocks to accept")
                  case Right((toAccept, remaining)) =>
                    val mergedEither = toAccept.foldLeft[Either[String, String]](Right(review.acceptedText)) {
                      case (acc, b) => acc.flatMap(t => applyBlockToText(t, b))
                    }
                    mergedEither match
                      case Left(why) =>
                        DocEditAudit.record(sessionId, "accept", review.path, blockId.getOrElse("*"), "deny", why)
                        Left(why)
                      case Right(newText) =>
                        try
                          writeAtomic(Path.of(review.path), newText)
                          toAccept.foreach(b =>
                            DocEditAudit.record(sessionId, "accept", review.path, b.id, "allow", "written")
                          )
                          if remaining.isEmpty then
                            store.remove(sessionId)
                            Right(ResolveResult.Cleared(review.path, review.reviewId))
                          else
                            val updated = review.copy(
                              acceptedText = newText,
                              blocks = remaining,
                              updatedAt = System.currentTimeMillis()
                            )
                            store.update(sessionId, updated)
                            Right(ResolveResult.Kept(updated))
                        catch
                          case NonFatal(e) =>
                            val why =
                              s"accept failed: could not write ${review.path} (${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)})"
                            DocEditAudit.record(sessionId, "accept", review.path, blockId.getOrElse("*"), "deny", why)
                            Left(why)
      }
    }

  /**
   * Reject one block (`Some(blockId)`) or all blocks (`None`). Rejected blocks
   * are dropped and the document is NOT written.
   */
  def reject(sessionId: String, blockId: Option[String]): IO[Either[String, ResolveResult]] =
    IO.blocking {
      lockOf(sessionId).synchronized {
        store.get(sessionId) match
          case None => Left("reject failed: no pending diff edit review for this session")
          case Some(review) =>
            blockId match
              case Some(id) if !review.blocks.exists(_.id == id) =>
                Left(s"reject failed: no such block '$id' in the pending review")
              case _ =>
                val (toReject, remaining) = blockId match
                  case None => (review.blocks, Nil)
                  case Some(id) => (review.blocks.filter(_.id == id), review.blocks.filterNot(_.id == id))
                toReject.foreach(b =>
                  DocEditAudit.record(sessionId, "reject", review.path, b.id, "dropped", "rejected by user")
                )
                if remaining.isEmpty then
                  store.remove(sessionId)
                  Right(ResolveResult.Cleared(review.path, review.reviewId))
                else
                  val updated = review.copy(blocks = remaining, updatedAt = System.currentTimeMillis())
                  store.update(sessionId, updated)
                  Right(ResolveResult.Kept(updated))
      }
    }

  /** Discard a pending review without writing (both accepted and remaining are left as-is on disk). */
  def dismiss(sessionId: String): IO[Either[String, ResolveResult]] =
    IO.blocking {
      lockOf(sessionId).synchronized {
        store.get(sessionId) match
          case None => Left("dismiss failed: no pending diff edit review for this session")
          case Some(review) =>
            store.remove(sessionId)
            DocEditAudit.record(sessionId, "dismiss", review.path, "", "dropped", "review dismissed")
            Right(ResolveResult.Cleared(review.path, review.reviewId))
      }
    }

end DocEditReviews
