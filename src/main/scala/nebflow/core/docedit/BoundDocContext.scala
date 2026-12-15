package nebflow.core.docedit

import io.circe.Json
import nebflow.shared.{BoundTarget, Message, MessageRole}

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}

import scala.util.control.NonFatal

/**
 * Context assembly for document-bound temporary sessions (standard §6 doc class,
 * author ruling 1):
 *   - short document (≤ `shortDocMaxChars`, default 8000 chars): the first
 *     question carries the whole document text;
 *   - long document (> 8000 chars): the first question carries only the
 *     heading outline + the snippet around the current selection (window
 *     capped at 2000 chars) and says the rest can be read on demand via
 *     Read/Grep — the full document is never injected;
 *   - subsequent turns in the same session never re-inject the whole document;
 *     when the selection/anchor changes, the next message carries the new
 *     selection snippet and `boundTarget.anchor` is updated.
 */
object BoundDocContext:

  val ContextMarker: String = "data-bound-doc=\"1\""
  val AnchorSigAttr: String = "data-anchor-sig"
  val MaxInjectedDocChars: Int = 8000
  val DefaultSelectionWindowChars: Int = 1000
  val MaxSelectionSnippetChars: Int = 2000

  final case class Injection(
    mode: String, // "full" | "structure" | "selection" | "pdf"
    block: String,
    anchorSig: String,
    paramsUpdate: Map[String, Json]
  )

  def anchorSignature(anchor: Option[Json]): String =
    anchor.map(_.noSpaces).getOrElse("")

  private def escapeAttr(s: String): String =
    s.replace("&", "&amp;").replace("\"", "&quot;").replace("<", "&lt;").replace(">", "&gt;")

  /** Extract a short human range description from an anchor (for context prompts). */
  def describeAnchor(anchor: Option[Json]): String =
    anchor match
      case None => "none"
      case Some(j) =>
        val c = j.hcursor
        val kind = c
          .downField("kind")
          .as[Option[String]]
          .toOption
          .flatten
          .orElse(
            c.downField("type").as[Option[String]].toOption.flatten
          )
        val parts = List(
          kind.map(k => s"kind=$k"),
          c.downField("startLine")
            .as[Option[Int]]
            .toOption
            .flatten
            .orElse(c.downField("line").as[Option[Int]].toOption.flatten)
            .map(l => s"line=$l"),
          c.downField("endLine").as[Option[Int]].toOption.flatten.map(l => s"endLine=$l"),
          c.downField("page")
            .as[Option[Int]]
            .toOption
            .flatten
            .orElse(c.downField("pageStart").as[Option[Int]].toOption.flatten)
            .map(p => s"page=$p")
        ).flatten
        if parts.nonEmpty then parts.mkString(", ") else j.noSpaces.take(160)

  /** Extract selection text from an anchor JSON, if present. */
  def selectionText(anchor: Option[Json]): Option[String] =
    anchor.flatMap { j =>
      val c = j.hcursor
      val keys = List("text", "selectedText", "quote", "snippet")
      keys.iterator
        .flatMap(k => c.downField(k).as[Option[String]].toOption.flatten)
        .map(_.trim)
        .find(_.nonEmpty)
    }

  private def selectionLineRange(anchor: Option[Json]): Option[(Int, Int)] =
    anchor.flatMap { j =>
      val c = j.hcursor
      val start = c
        .downField("startLine")
        .as[Option[Int]]
        .toOption
        .flatten
        .orElse(c.downField("lineStart").as[Option[Int]].toOption.flatten)
        .orElse(c.downField("line").as[Option[Int]].toOption.flatten)
      val end = c
        .downField("endLine")
        .as[Option[Int]]
        .toOption
        .flatten
        .orElse(c.downField("lineEnd").as[Option[Int]].toOption.flatten)
        .orElse(start)
      start.map(s => (s, end.getOrElse(s)))
    }

  /** Markdown/HTML heading outline with line numbers. */
  def headingOutline(text: String): List[String] =
    val lines = text.split("\\r?\\n", -1)
    val mdHeading = """^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$""".r
    val htmlHeading = """(?is)<h([1-6])[^>]*>(.*?)</h\1>""".r
    val md = lines.zipWithIndex.collect { case (mdHeading(hashes, title), idx) =>
      s"${idx + 1}: ${"  " * (hashes.length - 1)}${hashes.length} ${title.trim}"
    }.toList
    if md.nonEmpty then md
    else
      htmlHeading.findAllMatchIn(text).toList.zipWithIndex.map { case (m, idx) =>
        s"${idx + 1}: h${m.group(1)} ${m.group(2).replaceAll("(?s)<[^>]+>", "").trim}"
      }

  /** Window around the selection, capped at 2000 chars (2000-char window per scenario). */
  def selectionSnippet(
    text: String,
    anchor: Option[Json],
    windowChars: Int = DefaultSelectionWindowChars
  ): String =
    val window = math.max(1, math.min(windowChars, MaxSelectionSnippetChars))
    val sel = selectionText(anchor)
    val found: Option[(Int, Int)] = sel
      .flatMap { s =>
        val idx = text.indexOf(s)
        if idx >= 0 then Some((idx, idx + s.length)) else None
      }
      .orElse {
        selectionLineRange(anchor).flatMap { case (sLine, eLine) =>
          val lines = text.split("\\r?\\n", -1)
          val startLine = math.max(1, math.min(sLine, lines.length))
          val endLine = math.max(startLine, math.min(eLine, lines.length))
          val before = lines.take(startLine - 1).mkString("\n")
          val picked = lines.slice(startLine - 1, endLine).mkString("\n")
          val start = if startLine == 1 then 0 else before.length + 1
          Some((start, start + picked.length))
        }
      }
    found match
      case Some((s, e)) =>
        val center = (s + e) / 2
        val halfBudget = math.max(0, (MaxSelectionSnippetChars - (e - s)) / 2)
        val beforeTake = math.min(window, halfBudget)
        val afterTake = math.min(window, halfBudget)
        val from = math.max(0, s - beforeTake)
        val to = math.min(text.length, e + afterTake)
        val slice = text.substring(from, to)
        if slice.length <= MaxSelectionSnippetChars then slice
        else
          // Still oversized (huge selection): center around the selection midpoint.
          val start = math.max(0, center - MaxSelectionSnippetChars / 2)
          text.substring(start, math.min(text.length, start + MaxSelectionSnippetChars))
      case None =>
        // No resolvable selection: take the leading window (or empty for empty text).
        text.take(MaxSelectionSnippetChars)

  /**
   * Build the context injection for a document-bound temp session.
   *
   * @param bound       doc binding
   * @param diskText    current document text (None for PDF / unreadable binary)
   * @param injected    whether the session already received its first context
   * @param prevSig     the anchor signature recorded at last injection
   */
  def planInjection(
    bound: BoundTarget,
    diskText: Option[String],
    injected: Boolean,
    prevSig: Option[String]
  ): Option[Injection] =
    val sig = anchorSignature(bound.anchor)
    val shortMax = bound.shortDocMaxChars
    val win = bound.selectionWindowChars
    val headerBase = List(
      s"path: ${bound.ref}",
      s"name: ${bound.name}",
      s"device: ${bound.device.getOrElse("(local)")}",
      s"selection/anchor: ${describeAnchor(bound.anchor)}"
    ).mkString("\n")
    if !injected then
      val pdf = bound.ref.toLowerCase.endsWith(".pdf")
      diskText match
        case None if pdf =>
          val block =
            s"""<bound-document-context $ContextMarker $AnchorSigAttr="${escapeAttr(sig)}">
               |$headerBase
               |document-type: pdf
               |This is a PDF document. Use the PdfPage tool to read pages on demand; the full document is not injected.
               |</bound-document-context>""".stripMargin
          Some(
            Injection(
              "pdf",
              block,
              sig,
              Map(
                "contextInjected" -> Json.True,
                "contextMode" -> Json.fromString("pdf"),
                "lastAnchorSig" -> Json.fromString(sig)
              )
            )
          )
        case None =>
          val block =
            s"""<bound-document-context $ContextMarker $AnchorSigAttr="${escapeAttr(sig)}">
               |$headerBase
               |The document text is not available as text; use Read/Grep to read it on demand.
               |</bound-document-context>""".stripMargin
          Some(
            Injection(
              "structure",
              block,
              sig,
              Map(
                "contextInjected" -> Json.True,
                "contextMode" -> Json.fromString("structure"),
                "lastAnchorSig" -> Json.fromString(sig)
              )
            )
          )
        case Some(text) if text.length <= shortMax =>
          val block =
            s"""<bound-document-context $ContextMarker $AnchorSigAttr="${escapeAttr(sig)}">
               |$headerBase
               |document-chars: ${text.length} (short document ≤ $shortMax chars: full text included)
               |<document-content>
               |$text
               |</document-content>
               |Use the existing reference conventions when modifying or citing positions.
               |</bound-document-context>""".stripMargin
          Some(
            Injection(
              "full",
              block,
              sig,
              Map(
                "contextInjected" -> Json.True,
                "contextMode" -> Json.fromString("full"),
                "contextChars" -> Json.fromInt(text.length),
                "lastAnchorSig" -> Json.fromString(sig)
              )
            )
          )
        case Some(text) =>
          val headings = headingOutline(text)
          val outlineText =
            if headings.nonEmpty then headings.mkString("\n")
            else "(no headings found — use Grep/Read to locate sections)"
          val snippet = selectionSnippet(text, bound.anchor, win)
          val block =
            s"""<bound-document-context $ContextMarker $AnchorSigAttr="${escapeAttr(sig)}">
               |$headerBase
               |document-chars: ${text.length} (long document > $shortMax chars: the full text is NOT included)
               |<heading-structure>
               |$outlineText
               |</heading-structure>
               |<selection-snippet window-chars="$win">
               |$snippet
               |</selection-snippet>
               |The rest of the content is not injected — use Read or Grep to read it as needed.
               |</bound-document-context>""".stripMargin
          Some(
            Injection(
              "structure",
              block,
              sig,
              Map(
                "contextInjected" -> Json.True,
                "contextMode" -> Json.fromString("structure"),
                "contextChars" -> Json.fromInt(text.length),
                "lastAnchorSig" -> Json.fromString(sig)
              )
            )
          )
    else if sig != prevSig.getOrElse("") then
      val snippet =
        diskText match
          case Some(text) => selectionSnippet(text, bound.anchor, win)
          case None => "(no text selection available)"
      val block =
        s"""<bound-document-selection $ContextMarker $AnchorSigAttr="${escapeAttr(sig)}">
           |$headerBase
           |The selection/anchor changed since the last question. Updated selection snippet (the full document is not re-injected):
           |<selection-snippet window-chars="$win">
           |$snippet
           |</selection-snippet>
           |</bound-document-selection>""".stripMargin
      Some(
        Injection(
          "selection",
          block,
          sig,
          Map(
            "lastAnchorSig" -> Json.fromString(sig),
            "contextMode" -> Json.fromString("selection")
          )
        )
      )
    else None
  end planInjection

  /** Read a local text document (None for missing/binary/PDF). */
  def readDocText(path: String): Option[String] =
    try
      val p = Path.of(path)
      if !Files.isRegularFile(p) then None
      else if path.toLowerCase.endsWith(".pdf") then None
      else
        val bytes = Files.readAllBytes(p)
        if bytes.contains(0.toByte) then None
        else
          try Some(StandardCharsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(bytes)).toString)
          catch case NonFatal(_) => None
    catch case NonFatal(_) => None

  /**
   * Append the context block to the last real user message of a message list
   * (so the first question's user message carries the short document / long
   * outline+selection). Messages are copied; input list untouched.
   */
  def appendToLastUserMessage(messages: List[Message], block: String): List[Message] =
    val idx = messages.lastIndexWhere { m =>
      m.role == MessageRole.User && (m.content match
        case Left(t) => !t.trim.startsWith("<system-reminder>")
        case _ => false)
    }
    if idx < 0 then messages :+ Message(MessageRole.User, Left(block))
    else
      val msg = messages(idx)
      val updated = msg.content match
        case Left(t) => msg.copy(content = Left(t + "\n\n" + block))
        case other => msg
      messages.updated(idx, updated)

end BoundDocContext
