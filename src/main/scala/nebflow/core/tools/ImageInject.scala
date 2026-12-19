package nebflow.core.tools

import cats.effect.IO
import cats.syntax.all.*
import nebflow.shared.ContentBlock

import java.nio.file.{Files, Paths}
import java.util.Base64

/**
 * Shared image-preparation pipeline for LLM injection.
 *
 * Two consumers:
 *  - ReadTool — image files read via Read (G6 compression lives here since G3)
 *  - Mail/Delegate/SubTask `images` attachment channel (G3) — send-time
 *    validation + queue-drain re-resolution
 *
 * All path guards mirror ReadTool exactly: absolute path, exists, not a
 * directory, extension whitelist, 10MB pre-compress cap. Compression matches
 * the frontend upload policy (input.js compressImage).
 */
object ImageInject:

  val MAX_IMAGE_BYTES = 10 * 1024 * 1024 // 10MB — images can be larger than text files

  // Image compression — mirrors the frontend policy (input.js compressImage):
  // long edge <= 1920, JPEG quality 0.8. Applied when the long edge exceeds
  // 1920px OR the raw bytes exceed 2MB (covers small-but-heavy images).
  val COMPRESS_MAX_EDGE = 1920
  val COMPRESS_TRIGGER_BYTES = 2 * 1024 * 1024
  // Post-compression hard cap (GLM single-image limit). Above this even after
  // downsampling, reading is rejected with guidance instead of sending a
  // request the provider will refuse.
  val POST_COMPRESS_MAX_BYTES = 5 * 1024 * 1024

  /** Max images per Mail/Delegate/SubTask call (token budget: 5 × ~1500 tok). */
  val MAX_ATTACHMENTS = 5

  /** Supported image extensions → MIME type mapping. */
  val imageExtensions: Map[String, String] = Map(
    ".png" -> "image/png",
    ".jpg" -> "image/jpeg",
    ".jpeg" -> "image/jpeg",
    ".gif" -> "image/gif",
    ".webp" -> "image/webp",
    ".bmp" -> "image/bmp"
  )

  /** Canonical extension (no leading dot) for each recognised image MIME (#5432). */
  val canonicalExtension: Map[String, String] = Map(
    "image/png" -> "png",
    "image/jpeg" -> "jpg",
    "image/gif" -> "gif",
    "image/webp" -> "webp",
    "image/bmp" -> "bmp"
  )

  /** Check if a file path has a supported image extension. Returns the MIME type if so. */
  def imageMimeType(fileName: String): Option[String] =
    val lower = fileName.toLowerCase
    imageExtensions.collectFirst {
      case (ext, mime) if lower.endsWith(ext) => mime
    }

  /** True when `ext` (with or without leading dot) is an accepted extension for `mime`. */
  def extensionMatchesMime(ext: String, mime: String): Boolean =
    val normalized = Option(ext).getOrElse("").trim.stripPrefix(".").toLowerCase(java.util.Locale.ROOT)
    normalized.nonEmpty && imageExtensions.get(s".$normalized").contains(mime)

  /** Result of preparing an image for LLM injection. */
  sealed trait ImagePrep

  /** Bytes ready to send — either the originals or a compressed JPEG re-encode. */
  final case class Prepared(
    bytes: Array[Byte],
    mediaType: String,
    note: Option[String]
  ) extends ImagePrep

  /** Still above the post-compression cap — caller must surface an error. */
  final case class TooLarge(detail: String) extends ImagePrep

  /**
   * Image bytes are invalid, truncated, or mislabeled (e.g. WebP carrying a
   * .jpg extension, JPEG missing EOI, PNG missing IEND). Callers must NOT
   * inject these bytes into an LLM request — surface a readable error or a
   * text placeholder instead (author ruling 2026-12-16 00:32/00:40).
   */
  final case class Invalid(detail: String) extends ImagePrep

  /** Recognise the canonical MIME type from magic bytes (None = unknown/non-image). */
  def sniffMime(bytes: Array[Byte]): Option[String] =
    if bytes == null || bytes.length < 3 then None
    else if bytes.length >= 8 &&
      bytes(0) == 0x89.toByte && bytes(1) == 0x50.toByte && bytes(2) == 0x4e.toByte && bytes(3) == 0x47.toByte &&
      bytes(4) == 0x0d.toByte && bytes(5) == 0x0a.toByte && bytes(6) == 0x1a.toByte && bytes(7) == 0x0a.toByte
    then Some("image/png")
    else if bytes(0) == 0xff.toByte && bytes(1) == 0xd8.toByte && bytes(2) == 0xff.toByte then Some("image/jpeg")
    else if bytes.length >= 6 && bytes(0) == 'G' && bytes(1) == 'I' && bytes(2) == 'F' && bytes(3) == '8' &&
      (bytes(4) == '7' || bytes(4) == '9') && bytes(5) == 'a'
    then Some("image/gif")
    else if bytes.length >= 12 &&
      bytes(0) == 'R' && bytes(1) == 'I' && bytes(2) == 'F' && bytes(3) == 'F' &&
      bytes(8) == 'W' && bytes(9) == 'E' && bytes(10) == 'B' && bytes(11) == 'P'
    then Some("image/webp")
    else if bytes(0) == 'B' && bytes(1) == 'M' then Some("image/bmp")
    else None

  /** Sniff the canonical MIME from a file's leading bytes (up to 16). None = unknown/unreadable. */
  def sniffMimeFile(path: java.nio.file.Path): Option[String] =
    if path == null || !Files.isRegularFile(path) then None
    else
      try
        val in = Files.newInputStream(path)
        try sniffMime(in.readNBytes(16))
        finally in.close()
      catch case _: Exception => None

  private def ascii(bytes: Array[Byte], off: Int, len: Int): String =
    new String(bytes, off, len, java.nio.charset.StandardCharsets.US_ASCII)

  private def u32le(bytes: Array[Byte], off: Int): Long =
    (bytes(off).toLong & 0xffL) | ((bytes(off + 1).toLong & 0xffL) << 8) |
      ((bytes(off + 2).toLong & 0xffL) << 16) | ((bytes(off + 3).toLong & 0xffL) << 24)

  /** Structural completeness checks (EOF markers / declared length) per format. */
  private def structuralError(bytes: Array[Byte], actualMime: String): Option[String] =
    actualMime match
      case "image/jpeg" =>
        if bytes.length >= 4 && bytes(bytes.length - 2) == 0xff.toByte && bytes(bytes.length - 1) == 0xd9.toByte then
          None
        else Some("JPEG is missing its EOI marker (FFD9) — truncated file")
      case "image/png" =>
        if bytes.length < 33 then Some("PNG is shorter than a minimal image")
        else
          val off = bytes.length - 12
          val iend = off >= 0 &&
            bytes(off) == 0 && bytes(off + 1) == 0 && bytes(off + 2) == 0 && bytes(off + 3) == 0 &&
            ascii(bytes, off + 4, 4) == "IEND"
          if iend then None else Some("PNG is missing its IEND chunk — truncated file")
      case "image/gif" =>
        if bytes(bytes.length - 1) == 0x3b.toByte then None
        else Some("GIF is missing its trailer byte (0x3B) — truncated file")
      case "image/webp" =>
        if bytes.length < 20 then Some("WebP is shorter than a minimal RIFF/WEBP container")
        else
          val declared = u32le(bytes, 4) + 8L
          if declared > bytes.length.toLong then
            Some(s"WebP RIFF size declares $declared bytes but only ${bytes.length} are present — truncated file")
          else None
      case "image/bmp" =>
        if bytes.length < 26 then Some("BMP is shorter than a minimal header")
        else
          val declared = u32le(bytes, 2)
          if declared > 0 && declared > bytes.length.toLong then
            Some(s"BMP header declares $declared bytes but only ${bytes.length} are present — truncated file")
          else None
      case _ => Some(s"unsupported image type $actualMime")

  /**
   * Validate image bytes: magic sniff, mime match, structural completeness,
   * and (for formats with a JDK ImageIO reader) actual decode. Returns the
   * canonical MIME type (== claimed when valid) or a readable rejection reason.
   */
  def validateImageBytes(
    bytes: Array[Byte],
    claimedMediaType: String,
    fileName: String = "image"
  ): Either[String, String] =
    if bytes == null || bytes.isEmpty then Left(s"$fileName is empty (0 bytes)")
    else
      sniffMime(bytes) match
        case None =>
          Left(s"$fileName has no recognised image signature (PNG/JPEG/GIF/WebP/BMP required)")
        case Some(actual) =>
          val claimed = Option(claimedMediaType).map(_.trim.toLowerCase(java.util.Locale.ROOT)).getOrElse("")
          if claimed.nonEmpty && claimed != actual then
            Left(s"$fileName declares $claimed but its content is $actual (mime mismatch)")
          else
            structuralError(bytes, actual) match
              case Some(err) => Left(s"$fileName is invalid: $err")
              case None =>
                if actual == "image/webp" then
                  // JDK ImageIO ships no WebP reader — structural RIFF check is authoritative.
                  Right(actual)
                else
                  try
                    val img = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(bytes))
                    if img == null then Left(s"$fileName cannot be decoded by ImageIO")
                    else if img.getWidth <= 0 || img.getHeight <= 0 then
                      Left(s"$fileName decoded to an invalid size (${img.getWidth}x${img.getHeight})")
                    else Right(actual)
                  catch
                    case e: Exception =>
                      Left(s"$fileName cannot be decoded: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}")

  /**
   * Wire-side validation for a ContentBlock.Image before it is serialised
   * into an LLM request: base64 decode + [[validateImageBytes]]. Any bad
   * historical image (truncated / mime-mismatched / corrupt) fails here so
   * adapters can degrade it to a text placeholder instead of sending a
   * request the provider rejects (400 image decode error). Returns the
   * canonical MIME on success.
   */
  def validateWireImage(dataB64: String, mediaType: String): Either[String, String] =
    if dataB64 == null || dataB64.isEmpty then Left("empty image data")
    else
      try
        val bytes = Base64.getDecoder.decode(dataB64)
        validateImageBytes(bytes, mediaType)
      catch case _: IllegalArgumentException => Left("invalid base64 image data")

  /** Text placeholder that replaces an unusable image block on the wire. */
  def omittedImageText(reason: String): String =
    s"[image omitted: ${Option(reason).getOrElse("unusable image")}]"

  /**
   * Validate an image for request assembly and build the block to emit.
   * Returns the usable Image block (canonical MIME) or a text placeholder plus
   * the degradation reason so callers can log one observation.
   */
  def wireImageBlock(dataB64: String, mediaType: String, label: String = "image"): (ContentBlock, Option[String]) =
    validateWireImage(dataB64, mediaType) match
      case Right(mime) => (ContentBlock.Image(dataB64, mime), None)
      case Left(reason) =>
        (ContentBlock.Text(s"[图片不可用: $label — $reason]"), Some(reason))

  /**
   * Compress an image for LLM injection when oversized (long edge > 1920 or
   * bytes > 2MB), matching the frontend upload policy. Validates first —
   * undecodable, truncated, or mime-mismatched bytes are rejected as
   * [[Invalid]] instead of being injected verbatim (root fix for the
   * `image decode error` 400 and session poisoning, 2026-12-16). GIF is
   * exempt from re-encode (would drop animation); PNG transparency is
   * flattened onto white (JPEG has no alpha).
   */
  def prepareImage(bytes: Array[Byte], mediaType: String, fileName: String): ImagePrep =
    // #5432 old-file compatibility: when the declared type (usually derived from
    // the filename extension) disagrees with the magic bytes, read the file as
    // its real sniffed type instead of rejecting it — historical files are not
    // rewritten. Wire-side validation stays strict (validateImageBytes /
    // validateWireImage unchanged).
    val declared = Option(mediaType).map(_.trim).getOrElse("")
    val effectiveMediaType =
      sniffMime(bytes) match
        case Some(actual) if declared.nonEmpty && !declared.equalsIgnoreCase(actual) => actual
        case _ => mediaType
    validateImageBytes(bytes, effectiveMediaType, fileName) match
      case Left(reason) => Invalid(reason)
      case Right(validatedMime) =>
        if validatedMime == "image/gif" then Prepared(bytes, validatedMime, None)
        else if validatedMime == "image/webp" then
          // No JDK ImageIO reader: validated structurally, inject original bytes.
          Prepared(bytes, validatedMime, None)
        else
          try
            val src = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(bytes))
            if src == null then Invalid(s"$fileName cannot be decoded by ImageIO")
            else
              val longSide = math.max(src.getWidth, src.getHeight)
              val needByDim = longSide > COMPRESS_MAX_EDGE
              val needByBytes = bytes.length > COMPRESS_TRIGGER_BYTES
              if !needByDim && !needByBytes then Prepared(bytes, validatedMime, None)
              else
                // Never upscale: a small-but-heavy image only needs the JPEG re-encode
                val scale = math.min(1.0, COMPRESS_MAX_EDGE.toDouble / longSide)
                val w = math.max(1, (src.getWidth * scale).round.toInt)
                val h = math.max(1, (src.getHeight * scale).round.toInt)
                // TYPE_INT_RGB + white fill: JPEG has no alpha channel; a PNG with
                // transparency would otherwise render its transparent pixels black
                val out = new java.awt.image.BufferedImage(w, h, java.awt.image.BufferedImage.TYPE_INT_RGB)
                val g = out.createGraphics()
                try
                  g.setColor(java.awt.Color.WHITE)
                  g.fillRect(0, 0, w, h)
                  g.setRenderingHint(
                    java.awt.RenderingHints.KEY_INTERPOLATION,
                    java.awt.RenderingHints.VALUE_INTERPOLATION_BILINEAR
                  )
                  g.drawImage(src, 0, 0, w, h, null)
                finally g.dispose()
                val encoded = encodeJpeg(out, 0.8f)
                if encoded.length > POST_COMPRESS_MAX_BYTES then
                  TooLarge(
                    s"$fileName is still ${f"${encoded.length / 1024.0 / 1024.0}%.1f"}MB after compression " +
                      s"(${longSide}px → ${math.max(w, h)}px JPEG). Limit is ${POST_COMPRESS_MAX_BYTES / 1024 / 1024}MB. " +
                      s"Please downscale or re-save the image manually, then Read it again."
                  )
                else
                  val note =
                    s"compressed ${bytes.length / 1024}KB→${encoded.length / 1024}KB, ${longSide}px→${math.max(w, h)}px"
                  Prepared(encoded, "image/jpeg", Some(note))
          catch
            case e: Exception =>
              Invalid(s"$fileName cannot be decoded: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}")

  /** Encode a BufferedImage as JPEG at the given quality (0..1). */
  private def encodeJpeg(img: java.awt.image.BufferedImage, quality: Float): Array[Byte] =
    val baos = new java.io.ByteArrayOutputStream()
    val writer = javax.imageio.ImageIO.getImageWritersByFormatName("jpeg").next()
    try
      val param = writer.getDefaultWriteParam()
      param.setCompressionMode(javax.imageio.ImageWriteParam.MODE_EXPLICIT)
      param.setCompressionQuality(quality)
      writer.setOutput(new javax.imageio.stream.MemoryCacheImageOutputStream(baos))
      writer.write(null, new javax.imageio.IIOImage(img, null, null), param)
    finally writer.dispose()
    baos.toByteArray

  // ============================================================
  // G3: Mail/Delegate/SubTask attachment pipeline
  // ============================================================

  /** Dual-channel path label — aligned with the frontend's [用户附加图片: ...] convention. */
  def attachmentLabel(path: String): String = s"[Mail 附件图片: $path]"

  /** Windows drive-letter path (C:\... or C:/...) — a remote-device file, never local-absolute on the sender side. */
  private val WindowsDrivePath = "^[A-Za-z]:[\\\\/]".r

  /**
   * Path that references another machine's filesystem (Windows drive letter,
   * UNC share, or device URL). On a Windows sender such paths may be local —
   * the flag only enriches the not-found error with guidance, never blocks.
   */
  private def looksRemote(path: String): Boolean =
    WindowsDrivePath.findFirstIn(path).isDefined || path.startsWith("\\\\") || path.contains("://")

  /**
   * Parse and sanity-check the `images` parameter shared by Mail/Delegate/SubTask.
   * Fails fast on >MAX_ATTACHMENTS entries before any file IO. Entries must be
   * strings; blank entries are dropped.
   */
  def parseImagesParam(input: io.circe.JsonObject): Either[ToolError, List[String]] =
    val raw = input("images") match
      case Some(arr) =>
        arr.asArray match
          case Some(items) =>
            items.flatMap(_.asString) match
              case strings if strings.size == items.size => Right(strings.filter(_.nonEmpty).toList)
              case _ => Left(ToolError("images must be an array of file path strings."))
          case None => Left(ToolError("images must be an array of file path strings."))
      case None => Right(Nil)
    raw.flatMap(paths =>
      if paths.size > MAX_ATTACHMENTS then
        Left(ToolError(s"Too many image attachments: ${paths.size} (max $MAX_ATTACHMENTS per message)."))
      else Right(paths)
    )

  end parseImagesParam

  /**
   * Resolve image attachment paths at send time. Fail-fast: any invalid path
   * aborts the whole call (nothing is sent), mirroring ReadTool's guards.
   */
  def resolveImages(paths: List[String]): IO[Either[ToolError, List[ContentBlock]]] =
    IO.blocking(
      paths.traverse(loadOne).map(_.flatten)
    )

  /** Load one attachment into dual-channel blocks, or a descriptive error. */
  private def loadOne(path: String): Either[ToolError, List[ContentBlock]] =
    if !nebflow.shared.PathUtil.isAbsolute(path) then
      Left(ToolError(s"Attachment path must be absolute, got: '$path'."))
    else
      val filePath = Paths.get(path)
      // Existence/directory first — a missing or wrong-kind path is the more
      // fundamental error than its extension. A remote-looking path that does
      // not resolve locally gets D2's explicit guidance.
      if !Files.exists(filePath) then
        val hint =
          if looksRemote(path) then
            " — remote device paths are not supported as attachments. Copy the file to this machine first (e.g. SendMessage with a `device:` target and `attachments`), or reference the path in your message text."
          else ""
        Left(ToolError(s"Attachment does not exist: $path$hint"))
      else if Files.isDirectory(filePath) then Left(ToolError(s"Attachment is a directory, not a file: $path"))
      else
        val fileName = filePath.getFileName.toString
        imageMimeType(fileName) match
          case None =>
            Left(
              ToolError(
                s"Unsupported attachment type for '$fileName' — images only (PNG/JPG/JPEG/GIF/WEBP/BMP). " +
                  "For other files, reference the path in your message text."
              )
            )
          case Some(mediaType) =>
            if Files.size(filePath) > MAX_IMAGE_BYTES then
              val sizeMb = Files.size(filePath).toDouble / 1024 / 1024
              Left(
                ToolError(
                  s"Attachment too large: $fileName (${f"$sizeMb%.1f"}MB, limit ${MAX_IMAGE_BYTES / 1024 / 1024}MB)."
                )
              )
            else
              try
                val bytes = Files.readAllBytes(filePath)
                prepareImage(bytes, mediaType, fileName) match
                  case TooLarge(detail) => Left(ToolError(detail))
                  case Invalid(detail) => Left(ToolError(detail))
                  case Prepared(prepared, preparedMime, _) =>
                    Right(
                      List(
                        ContentBlock.Text(attachmentLabel(path)),
                        ContentBlock.Image(Base64.getEncoder.encodeToString(prepared), preparedMime)
                      )
                    )
              catch
                case e: Exception =>
                  Left(ToolError(s"Failed to read attachment '$path': ${e.getMessage}"))

        end match

      end if

  /**
   * Re-resolve persisted attachment paths at queue drain time (D6: the queue
   * persists paths, not base64). Failures degrade to a placeholder — the mail
   * itself must still be delivered (send-time validation already ran).
   */
  def drainImagePaths(paths: List[String]): IO[List[ContentBlock]] =
    IO.blocking(paths.flatMap(p => loadOne(p).getOrElse(List(ContentBlock.Text(s"[attachment lost: $p]")))))

  /**
   * Build the blocks for a message with attachments. CRITICAL: UserInput drops
   * the `text` parameter when blocks are present (AgentActor builds
   * Message(User, Right(blocks))) — the message text MUST be the first Text
   * block or it is silently lost. Returns None when there are no attachments
   * (plain string message, zero behavior change).
   */
  def messageBlocks(message: String, attachments: List[ContentBlock]): Option[List[ContentBlock]] =
    if attachments.isEmpty then None else Some(ContentBlock.Text(message) :: attachments)

end ImageInject
