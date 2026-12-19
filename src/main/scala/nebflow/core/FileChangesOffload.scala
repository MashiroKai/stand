package nebflow.core

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.{FileChangesProjection, UiMessage}

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * On-disk externalization of heavy `fileChanges` payloads (ledger #5496).
 *
 * A delegate receipt row in `.ui.json` carries a `fileChanges` object whose
 * `files[].diffText` bodies can be multi-megabyte. The WebSocket projection
 * ([[FileChangesProjection]]) only strips those fields on the wire; on disk the
 * full payload made one session's `.ui.json` 122 MB, so every debounced flush
 * rewrote the whole file and every cold read parsed it.
 *
 * This object moves the full payload to a content-addressed sidecar file
 * `sessions/<sid>.fc/<key>.json` (durable atomic write, fsynced before rename)
 * BEFORE the main `.ui.json` is rewritten. The `.ui.json` row keeps the same
 * lightweight summary shape the wire uses plus `fcRef {key, files, bytes}`.
 *
 * Trigger rule: any `files[]` element carrying one of
 * [[FileChangesProjection.HeavyDiffFields]] is offloaded. Summary-only receipts
 * (no diff bodies) stay inline untouched. This rule is deterministic and needs
 * no row serialization/size measurement; once offloaded the summary contains no
 * heavy field, so repeated writes are a no-op (idempotent).
 *
 * Key: first 32 hex chars of SHA-256 over the full payload (which includes
 * `nodeId` / `generatedAt`), content-addressed and deterministic across
 * processes. Writing the same payload twice reuses the existing sidecar.
 *
 * Crash safety: callers always invoke [[normalize]] and wait for the sidecar
 * write to finish before touching the main file. A crash after the sidecar is
 * durable but before the main rewrite leaves the old inline row intact; a later
 * read/write/shrink pass sees the heavy payload again, reuses the same sidecar
 * (same key), and only then rewrites the main file.
 */
object FileChangesOffload:

  /** Row-level reference key written next to the lightweight `fileChanges`. */
  val FcRefKey: String = "fcRef"

  /** Sidecar directory suffix (`sessions/<sid>.fc/`). */
  val SidecarDirSuffix: String = ".fc"

  /** Sidecar file suffix (`<key>.json`). */
  val SidecarFileSuffix: String = ".json"

  def sidecarDir(sessionsDir: os.Path, sessionId: String): os.Path =
    sessionsDir / s"$sessionId$SidecarDirSuffix"

  def sidecarFile(sessionsDir: os.Path, sessionId: String, key: String): os.Path =
    sidecarDir(sessionsDir, sessionId) / s"$key$SidecarFileSuffix"

  /** True when `fileChanges.files[]` contains any heavy diff body field. */
  def hasHeavyFileChanges(fc: Json): Boolean =
    fc.asObject
      .flatMap(_("files"))
      .flatMap(_.asArray)
      .exists(_.exists { item =>
        item.asObject.exists(fObj => FileChangesProjection.HeavyDiffFields.exists(fObj.contains))
      })

  /** True when this message still needs its `fileChanges` payload externalized. */
  def needsOffload(msg: UiMessage): Boolean =
    msg match
      case u: UiMessage.User => u.fileChanges.exists(hasHeavyFileChanges)
      case _ => false

  /** Number of `files[]` entries in a payload (0 when absent/malformed). */
  def fileCount(fc: Json): Int =
    fc.hcursor.downField("files").focus.flatMap(_.asArray).map(_.size).getOrElse(0)

  /** Deterministic content-addressed sidecar key. */
  def keyOf(payload: String): String =
    val digest = MessageDigest.getInstance("SHA-256").digest(payload.getBytes(StandardCharsets.UTF_8))
    val sb = new StringBuilder(64)
    digest.foreach(b => sb.append(f"${b & 0xff}%02x"))
    sb.result().take(32)

  /** The lightweight reference stored on the `.ui.json` row. */
  def fcRefFor(fc: Json, key: String, bytes: Int): Json =
    Json.obj(
      "key" -> key.asJson,
      "files" -> fileCount(fc).asJson,
      "bytes" -> bytes.asJson
    )

  /** Extract the sidecar key from a row's `fcRef` (None when absent/unsafe). */
  def refKey(ref: Json): Option[String] =
    ref.hcursor
      .get[String]("key")
      .toOption
      .filter(k => k.nonEmpty && k.forall(c => c.isLetterOrDigit || c == '-' || c == '_'))

  /**
   * Offload one message if needed (synchronous form; used by the streaming
   * shrink migration so only one row is held at a time). Writes the sidecar
   * durably first, then returns the lightweight row. Already-lightweight rows
   * pass through untouched. Returns (row, changed).
   */
  def prepareOneSync(sessionsDir: os.Path, sessionId: String, msg: UiMessage): (UiMessage, Boolean) =
    msg match
      case u: UiMessage.User =>
        u.fileChanges match
          case Some(fc) if hasHeavyFileChanges(fc) =>
            val payload = fc.noSpaces
            val bytes = payload.getBytes(StandardCharsets.UTF_8)
            val key = keyOf(payload)
            val path = sidecarFile(sessionsDir, sessionId, key)
            if !sidecarMatches(path, bytes.length) then AtomicJson.writeSyncDurable(path, payload)
            (
              u.copy(
                fileChanges = Some(FileChangesProjection.toLightweightSummary(fc)),
                fcRef = Some(fcRefFor(fc, key, bytes.length))
              ),
              true
            )
          case _ => (u, false)
      case other => (other, false)

  /**
   * Offload one message if needed. Writes the sidecar durably first, then
   * returns the lightweight row. Already-lightweight rows pass through
   * untouched. Returns (row, changed).
   */
  def prepareOne(sessionsDir: os.Path, sessionId: String, msg: UiMessage): IO[(UiMessage, Boolean)] =
    IO.blocking(prepareOneSync(sessionsDir, sessionId, msg))

  /** Offload one message (convenience wrapper). */
  def offloadOne(sessionsDir: os.Path, sessionId: String, msg: UiMessage): IO[UiMessage] =
    prepareOne(sessionsDir, sessionId, msg).map(_._1)

  /**
   * Map every message to its storage form (sidecars durable first). Returns
   * (normalizedMessages, anyChanged). Sidecar write failures propagate — callers
   * must abort the main rewrite so no payload is lost.
   */
  def normalize(
    sessionsDir: os.Path,
    sessionId: String,
    msgs: List[UiMessage]
  ): IO[(List[UiMessage], Boolean)] =
    // Fast path: the common write path (plain text/assistant rows) allocates no
    // per-message IO when nothing is heavy.
    if !msgs.exists(needsOffload) then IO.pure((msgs, false))
    else
      msgs
        .traverse(m => prepareOne(sessionsDir, sessionId, m))
        .map { pairs =>
          (pairs.map(_._1), pairs.exists(_._2))
        }

  private def sidecarMatches(path: os.Path, expectedBytes: Long): Boolean =
    try os.exists(path) && os.isFile(path) && java.nio.file.Files.size(path.toNIO) == expectedBytes
    catch case _: Throwable => false

  /** Read a sidecar payload (None when missing or unreadable/invalid). */
  def readSidecar(sessionsDir: os.Path, sessionId: String, key: String): IO[Option[Json]] =
    if !key.nonEmpty || !key.forall(c => c.isLetterOrDigit || c == '-' || c == '_') then IO.pure(None)
    else
      IO.blocking {
        val p = sidecarFile(sessionsDir, sessionId, key)
        if !os.exists(p) then None
        else io.circe.parser.parse(os.read(p)).toOption
      }.handleErrorWith(_ => IO.pure(None))

  /**
   * Copy every sidecar referenced by `msgs` from `sourceId` to `targetId` (fork
   * copies the rendering history, sidecars included). A referenced-but-missing
   * source sidecar is an error — fail loudly rather than create a fork whose
   * rows point at nothing.
   */
  def copyReferencedSidecars(
    sessionsDir: os.Path,
    sourceId: String,
    targetId: String,
    msgs: List[UiMessage]
  ): IO[Unit] =
    if sourceId == targetId then IO.unit
    else
      val keys = msgs.collect { case u: UiMessage.User => u.fcRef.flatMap(refKey) }.flatten.distinct
      if keys.isEmpty then IO.unit
      else
        IO.blocking {
          val targetDir = sidecarDir(sessionsDir, targetId)
          keys.foreach { key =>
            val src = sidecarFile(sessionsDir, sourceId, key)
            if !os.exists(src) then
              throw new java.io.FileNotFoundException(s"fileChanges sidecar missing for fork: ${src.last}")
            val dst = sidecarFile(sessionsDir, targetId, key)
            val already =
              try os.exists(dst) && java.nio.file.Files.size(dst.toNIO) == java.nio.file.Files.size(src.toNIO)
              catch case _: Throwable => false
            if !already then
              os.makeDir.all(targetDir)
              val tmp = targetDir / s"${key}.json.tmp.${java.util.UUID.randomUUID()}"
              try
                java.nio.file.Files.copy(src.toNIO, tmp.toNIO, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
                try
                  java.nio.file.Files.move(
                    tmp.toNIO,
                    dst.toNIO,
                    java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                    java.nio.file.StandardCopyOption.ATOMIC_MOVE
                  )
                catch
                  case _: java.nio.file.AtomicMoveNotSupportedException =>
                    java.nio.file.Files.move(
                      tmp.toNIO,
                      dst.toNIO,
                      java.nio.file.StandardCopyOption.REPLACE_EXISTING
                    )
              finally
                try if os.exists(tmp) then os.remove(tmp)
                catch case _: Throwable => ()
          }
        }

  /** Remove the whole sidecar directory for a deleted/cleared session. */
  def deleteSidecars(sessionsDir: os.Path, sessionId: String): Unit =
    val dir = sidecarDir(sessionsDir, sessionId)
    if os.exists(dir) then os.remove.all(dir)

end FileChangesOffload
