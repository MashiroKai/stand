package nebflow.core.history

import io.circe.Json
import io.circe.parser.decode
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.shared.{ChatMessageIdentity, JsonArrayStream, UiMessage}

import java.io.{BufferedWriter, FileOutputStream, OutputStreamWriter}
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, StandardCopyOption}

import scala.collection.mutable.ListBuffer

/**
 * Segmented, append-only UI history archive (裁定 ⑥ / #5317 B2).
 *
 * Layout under `<sessionsDir>/<sid>/history/`:
 *   - `seg-<gen>.json` — JSON array of the same `UiMessage` JSON stored in `.ui.json`;
 *     written once atomically (temp + fsync + rename) and never modified afterwards;
 *   - `seg-<gen>.idx` — byte-offset sidecar reusing the `.ui.idx` format ([[UiSidecar]]);
 *   - `manifest.json` — `schemaVersion`, `segments[]`, `archivedCount`, `lostCount`,
 *     `lostUnknown`, `windowBaseOrdinal`, `windowHeadKey` (atomic temp + rename).
 *
 * Segments are sealed at the soft caps `SegmentMaxMessages` (2,000) or
 * `SegmentMaxBytes` (32 MB), whichever comes first. A large trim batch is split
 * across multiple generations in one transaction.
 *
 * Ordinal space: archive covers `[0, archivedCount)`; the active `.ui.json` window
 * covers `[windowBaseOrdinal, windowBaseOrdinal + windowLen)` (normally
 * `windowBaseOrdinal == archivedCount`). Head trims only advance the boundary —
 * existing messages keep their ordinal.
 *
 * Ordering on disk: segment(s) → manifest → `.ui.json`. A crash between those
 * steps leaves either an orphan segment (adopted by [[recoverOrphans]] /
 * [[loadManifest]]) or a window whose prefix is already archived (deduplicated by
 * the caller via `windowHeadKey` or archive-tail matching). Nothing is written twice
 * and nothing is lost.
 */
object HistorySegments:

  val SegmentMaxMessages: Int = 2000
  val SegmentMaxBytes: Long = 32L * 1024L * 1024L
  val SchemaVersion: Int = 1

  final case class SegmentMeta(
    gen: Int,
    startOrdinal: Int,
    count: Int,
    bytes: Long,
    firstTs: Long,
    lastTs: Long
  ):
    def endOrdinal: Int = startOrdinal + count
    def lastOrdinal: Int = startOrdinal + count - 1

  final case class Manifest(
    schemaVersion: Int = SchemaVersion,
    segments: List[SegmentMeta] = Nil,
    archivedCount: Int = 0,
    lostCount: Long = 0L,
    lostUnknown: Boolean = false,
    windowBaseOrdinal: Int = 0,
    windowHeadKey: Option[String] = None
  ):

    def nextGen: Int =
      if segments.isEmpty then 0 else segments.map(_.gen).max + 1

    def toJson: Json =
      Json.obj(
        "schemaVersion" -> schemaVersion.asJson,
        "segments" -> segments.map { s =>
          Json.obj(
            "gen" -> s.gen.asJson,
            "startOrdinal" -> s.startOrdinal.asJson,
            "count" -> s.count.asJson,
            "bytes" -> s.bytes.asJson,
            "firstTs" -> s.firstTs.asJson,
            "lastTs" -> s.lastTs.asJson
          )
        }.asJson,
        "archivedCount" -> archivedCount.asJson,
        "lostCount" -> lostCount.asJson,
        "lostUnknown" -> lostUnknown.asJson,
        "windowBaseOrdinal" -> windowBaseOrdinal.asJson,
        "windowHeadKey" -> windowHeadKey.fold(Json.Null)(k => Json.fromString(k))
      )

  object Manifest:

    def fromJson(j: Json): Option[Manifest] =
      val c = j.hcursor
      for
        version <- c.downField("schemaVersion").as[Int].toOption
        segs <- c.downField("segments").as[List[Json]].toOption
      yield
        val parsed = segs.flatMap { sj =>
          val sc = sj.hcursor
          for
            gen <- sc.downField("gen").as[Int].toOption
            start <- sc.downField("startOrdinal").as[Int].toOption
            count <- sc.downField("count").as[Int].toOption
          yield SegmentMeta(
            gen = gen,
            startOrdinal = start,
            count = count,
            bytes = sc.downField("bytes").as[Long].toOption.getOrElse(0L),
            firstTs = sc.downField("firstTs").as[Long].toOption.getOrElse(0L),
            lastTs = sc.downField("lastTs").as[Long].toOption.getOrElse(0L)
          )
        }
        val sorted = parsed.sortBy(_.gen)
        val archived = c.downField("archivedCount").as[Int].toOption.getOrElse(sorted.map(_.count).sum)
        Manifest(
          schemaVersion = version,
          segments = sorted,
          archivedCount = archived,
          lostCount = c.downField("lostCount").as[Long].toOption.getOrElse(0L),
          lostUnknown = c.downField("lostUnknown").as[Boolean].toOption.getOrElse(false),
          windowBaseOrdinal = c.downField("windowBaseOrdinal").as[Int].toOption.getOrElse(archived),
          windowHeadKey = c.downField("windowHeadKey").as[Option[String]].toOption.flatten.filter(_.nonEmpty)
        )

  def historyDir(sessionsDir: os.Path, id: String): os.Path = sessionsDir / id / "history"

  def segFile(sessionsDir: os.Path, id: String, gen: Int): os.Path =
    historyDir(sessionsDir, id) / s"seg-$gen.json"

  def segIdxFile(sessionsDir: os.Path, id: String, gen: Int): os.Path =
    historyDir(sessionsDir, id) / s"seg-$gen.idx"

  def manifestFile(sessionsDir: os.Path, id: String): os.Path =
    historyDir(sessionsDir, id) / "manifest.json"

  def messageTs(m: UiMessage): Long = m match
    case u: UiMessage.User => u.timestamp
    case a: UiMessage.Ai => a.timestamp
    case ag: UiMessage.Agent => ag.timestamp
    case a: UiMessage.Ask => a.timestamp
    case c: UiMessage.McpCard => c.createdAtMs
    case _ => 0L

  /** Stable identity key for crash-recovery window/archive overlap reconciliation. */
  def messageKey(m: UiMessage): String =
    ChatMessageIdentity.fnv1a64Hex(m.asJson.noSpaces)

  // ── Manifest load / recovery ──────────────────────────────────────────────

  def readManifest(sessionsDir: os.Path, id: String): Option[Manifest] =
    val f = manifestFile(sessionsDir, id)
    if !os.exists(f) then None
    else
      try io.circe.parser.parse(os.read(f)).toOption.flatMap(Manifest.fromJson)
      catch case _: Throwable => None

  def writeManifest(sessionsDir: os.Path, id: String, m: Manifest): Unit =
    AtomicJson.writeSyncDurable(manifestFile(sessionsDir, id), m.toJson.noSpaces)

  /**
   * Existing segment files on disk (for manifest rebuild after a crash that lost
   * the manifest, or after manifest corruption). Returns metadata built from the
   * sidecar ranges in generation order.
   */
  def scanExistingSegments(sessionsDir: os.Path, id: String): List[SegmentMeta] =
    val dir = historyDir(sessionsDir, id)
    if !os.isDir(dir) then Nil
    else
      val r = """seg-(\d+)\.json""".r
      val gens = ListBuffer.empty[(Int, os.Path)]
      val stream = Files.newDirectoryStream(dir.toNIO)
      try
        val it = stream.iterator()
        while it.hasNext do
          val p = it.next()
          p.getFileName.toString match
            case r(g) => gens += ((g.toInt, os.Path(p)))
            case _ => ()
      finally stream.close()
      val sorted = gens.toList.sortBy(_._1)
      var ordinal = 0
      sorted.flatMap { case (gen, path) =>
        segmentMetaOfFile(sessionsDir, id, gen, path, ordinal).map { meta =>
          ordinal += meta.count
          meta
        }
      }

  private def segmentMetaOfFile(
    sessionsDir: os.Path,
    id: String,
    gen: Int,
    path: os.Path,
    startOrdinal: Int
  ): Option[SegmentMeta] =
    val character = path.toNIO
    val idxPath = segIdxFile(sessionsDir, id, gen).toNIO
    UiSidecar.rangesFor(character, idxPath).flatMap { case (starts, ends, count) =>
      if count <= 0 then None
      else
        val firstTs = elementAt(character, starts, ends, 0).map(messageTs).getOrElse(0L)
        val lastTs = elementAt(character, starts, ends, count - 1).map(messageTs).getOrElse(0L)
        val bytes =
          try Files.size(character)
          catch case _: Throwable => 0L
        Some(SegmentMeta(gen, startOrdinal, count, bytes, firstTs, lastTs))
    }

  private def elementAt(
    path: java.nio.file.Path,
    starts: Array[Long],
    ends: Array[Long],
    index: Int
  ): Option[UiMessage] =
    if index < 0 || index >= starts.length then None
    else
      scala.util
        .Try {
          val len = (ends(index) - starts(index)).toInt
          if len <= 0 then None
          else
            val raw = new Array[Byte](len)
            val ch = java.nio.channels.FileChannel.open(path, java.nio.file.StandardOpenOption.READ)
            try
              val bb = java.nio.ByteBuffer.wrap(raw)
              var pos = starts(index)
              while bb.hasRemaining do
                val n = ch.read(bb, pos)
                if n < 0 then throw new java.io.EOFException("unexpected EOF")
                pos += n
            finally ch.close()
            decode[UiMessage](new String(raw, StandardCharsets.UTF_8)).toOption
        }
        .toOption
        .flatten

  /**
   * Load manifest, rebuilding from segment files when manifest is absent but
   * segments exist (crash between the first segment write and manifest write),
   * then adopt any orphan segment written beyond the manifest's last generation
   * (crash between segment write and manifest update).
   *
   * Returns `(manifest, recovered)` where `recovered` is true when orphan
   * segments were adopted — the caller must reconcile/dedup the active window.
   */
  def loadManifest(sessionsDir: os.Path, id: String): (Manifest, Boolean) =
    val existing = readManifest(sessionsDir, id)
    val rebuiltOpt =
      if existing.isDefined then existing
      else
        val scanned = scanExistingSegments(sessionsDir, id)
        if scanned.nonEmpty then
          val archived = scanned.map(_.count).sum
          Some(
            Manifest(
              segments = scanned,
              archivedCount = archived,
              lostCount = 0L,
              lostUnknown = false,
              windowBaseOrdinal = archived,
              windowHeadKey = None
            )
          )
        else None
    val base = rebuiltOpt.getOrElse(Manifest())
    val (adopted, changed) = adoptOrphans(sessionsDir, id, base, rebuilt = existing.isEmpty && rebuiltOpt.isDefined)
    if changed then
      try writeManifest(sessionsDir, id, adopted)
      catch case _: Throwable => ()
    (adopted, changed)

  private def adoptOrphans(
    sessionsDir: os.Path,
    id: String,
    base: Manifest,
    rebuilt: Boolean
  ): (Manifest, Boolean) =
    var m = base
    var changed = rebuilt
    var continue = true
    while continue do
      val next = m.nextGen
      val path = segFile(sessionsDir, id, next)
      if !os.exists(path) then continue = false
      else
        segmentMetaOfFile(sessionsDir, id, next, path, m.archivedCount) match
          case Some(meta) =>
            val total = m.archivedCount + meta.count
            m = m.copy(
              segments = m.segments :+ meta,
              archivedCount = total,
              windowBaseOrdinal = total,
              // The orphan segment consumed the old window prefix — force a
              // window/archive overlap reconciliation on the next read.
              windowHeadKey = None
            )
            changed = true
          case None =>
            continue = false
    (m, changed)

  // ── Segment writing ───────────────────────────────────────────────────────

  private val AtomicMoveRetries = 5

  private def moveAtomic(tmp: os.Path, target: os.Path): Unit =
    @scala.annotation.tailrec
    def attempt(n: Int, backoffMs: Long): Unit =
      try
        Files.move(
          tmp.toNIO,
          target.toNIO,
          StandardCopyOption.REPLACE_EXISTING,
          StandardCopyOption.ATOMIC_MOVE
        )
      catch
        case _: java.nio.file.AccessDeniedException if n > 0 =>
          Thread.sleep(backoffMs)
          attempt(n - 1, math.min(backoffMs * 2, 800L))
    attempt(AtomicMoveRetries, 50L)

  /**
   * Streaming segment batch writer: appends messages one at a time into the
   * current segment temp file, seals it (fsync + atomic rename + sidecar) when
   * the soft cap is reached, and writes the manifest after the last segment.
   * Heap stays bounded by one serialized message.
   */
  final class BatchWriter(sessionsDir: os.Path, id: String, base: Manifest):
    private var manifest = base
    private var nextGen = base.nextGen
    private var nextOrdinal = base.archivedCount
    private val metas = ListBuffer.empty[SegmentMeta]

    private var curGen = -1
    private var curStart = 0
    private var curCount = 0
    private var curApproxBytes = 0L
    private var curFirstTs = 0L
    private var curLastTs = 0L
    private var tmpPath: os.Path = null
    private var fos: FileOutputStream = null
    private var writer: BufferedWriter = null

    private def openSegment(): Unit =
      val dir = historyDir(sessionsDir, id)
      Files.createDirectories(dir.toNIO)
      curGen = nextGen
      curStart = nextOrdinal
      curCount = 0
      curApproxBytes = 0L
      curFirstTs = 0L
      curLastTs = 0L
      val target = segFile(sessionsDir, id, curGen)
      tmpPath = target / os.up / s"${target.last}.tmp.${java.util.UUID.randomUUID()}"
      fos = new FileOutputStream(tmpPath.toNIO.toFile)
      writer = new BufferedWriter(new OutputStreamWriter(fos, StandardCharsets.UTF_8), 64 * 1024)
      writer.write("[")
      curApproxBytes = 1L

    private def closeQuietly(): Unit =
      try if writer != null then writer.close()
      catch case _: Throwable => ()
      try if fos != null then fos.close()
      catch case _: Throwable => ()
      writer = null
      fos = null

    private def sealCurrent(): Unit =
      if curGen < 0 || curCount == 0 then
        closeQuietly()
        if tmpPath != null then
          try if os.exists(tmpPath) then os.remove(tmpPath)
          catch case _: Throwable => ()
        tmpPath = null
        curGen = -1
        curCount = 0
        ()
      else
        try
          writer.write("]")
          writer.flush()
          fos.getFD.sync()
          writer.close()
          fos.close()
          writer = null
          fos = null
          val target = segFile(sessionsDir, id, curGen)
          moveAtomic(tmpPath, target)
          tmpPath = null
          val character = target.toNIO
          val idxPath = segIdxFile(sessionsDir, id, curGen).toNIO
          UiSidecar.rangesFor(character, idxPath)
          val count =
            UiSidecar
              .readValidSidecar(
                idxPath,
                Files.size(character),
                Files.getLastModifiedTime(character).toMillis,
                UiSidecar.sampleHash(character)
              )
              .map(_._3)
              .getOrElse(curCount)
          val bytes =
            try Files.size(character)
            catch case _: Throwable => curApproxBytes
          metas += SegmentMeta(curGen, curStart, count, bytes, curFirstTs, curLastTs)
          nextOrdinal += count
          nextGen += 1
          curGen = -1
          curCount = 0
          curApproxBytes = 0L
          curFirstTs = 0L
          curLastTs = 0L
        catch
          case e: Throwable =>
            closeQuietly()
            if tmpPath != null then
              try if os.exists(tmpPath) then os.remove(tmpPath)
              catch case _: Throwable => ()
            tmpPath = null
            throw e

    private def ensureOpen(): Unit =
      if curGen < 0 then openSegment()

    def add(msg: UiMessage): Unit =
      val json = msg.asJson.noSpaces
      val jsonBytes = json.getBytes(StandardCharsets.UTF_8).length.toLong + (if curCount > 0 then 1L else 0L)
      if curCount > 0 && (curCount >= SegmentMaxMessages || curApproxBytes + jsonBytes > SegmentMaxBytes) then
        sealCurrent()
      ensureOpen()
      if curCount > 0 then writer.write(",")
      writer.write(json)
      if curCount == 0 then curFirstTs = messageTs(msg)
      curLastTs = messageTs(msg)
      curCount += 1
      curApproxBytes += jsonBytes

    /**
     * Seal the last segment and write the manifest atomically. Returns the
     * updated manifest. When no messages were added the base manifest is
     * returned untouched (no manifest write).
     */
    def finish(windowHead: Option[UiMessage]): Manifest =
      sealCurrent()
      if metas.isEmpty then base
      else
        manifest = manifest.copy(
          schemaVersion = SchemaVersion,
          segments = manifest.segments ++ metas.toList,
          archivedCount = nextOrdinal,
          windowBaseOrdinal = nextOrdinal,
          windowHeadKey = windowHead.map(messageKey)
        )
        writeManifest(sessionsDir, id, manifest)
        manifest

  def commitDropped(
    sessionsDir: os.Path,
    id: String,
    base: Manifest,
    dropped: List[UiMessage],
    windowHead: Option[UiMessage]
  ): Manifest =
    if dropped.isEmpty then base
    else
      val w = new BatchWriter(sessionsDir, id, base)
      dropped.foreach(w.add)
      w.finish(windowHead)

  // ── Segment reading ───────────────────────────────────────────────────────

  def readSegmentRange(
    sessionsDir: os.Path,
    id: String,
    meta: SegmentMeta,
    localFrom: Int,
    localTo: Int
  ): Either[String, List[UiMessage]] =
    val path = segFile(sessionsDir, id, meta.gen)
    if !os.exists(path) then Left(s"archive segment missing: ${path.last}")
    else
      val ioPath = path.toNIO
      val idxPath = segIdxFile(sessionsDir, id, meta.gen).toNIO
      UiSidecar.rangesFor(ioPath, idxPath) match
        case Some((starts, ends, total)) =>
          val from = math.max(0, math.min(localFrom, total))
          val to = math.max(from, math.min(localTo, total))
          if to <= from then Right(Nil)
          else
            scala.util
              .Try {
                val ch = java.nio.channels.FileChannel.open(ioPath, java.nio.file.StandardOpenOption.READ)
                try
                  val buf = ListBuffer.empty[UiMessage]
                  var i = from
                  while i < to do
                    val len = (ends(i) - starts(i)).toInt
                    if len <= 0 then throw new RuntimeException("empty element range")
                    val raw = new Array[Byte](len)
                    val bb = java.nio.ByteBuffer.wrap(raw)
                    var pos = starts(i)
                    while bb.hasRemaining do
                      val n = ch.read(bb, pos)
                      if n < 0 then throw new java.io.EOFException("unexpected EOF reading archive slice")
                      pos += n
                    decode[UiMessage](new String(raw, StandardCharsets.UTF_8)) match
                      case Right(msg) => buf += msg
                      case Left(err) => throw new RuntimeException(s"archive decode: ${err.getMessage}")
                    i += 1
                  buf.toList
                finally ch.close()
              }
              .toEither
              .left
              .map(_.getMessage)
        case None =>
          // Sidecar scan failed (should only happen on a malformed/corrupt segment):
          // stream-decode with bounded memory instead of loading the whole file.
          val buf = ListBuffer.empty[UiMessage]
          var idx = 0
          var err: String = null
          val ok =
            try
              JsonArrayStream.foreach(path) { j =>
                if idx >= localFrom && idx < localTo then
                  j.as[UiMessage] match
                    case Right(m) => buf += m
                    case Left(e) =>
                      err = e.getMessage
                      throw new RuntimeException(err)
                idx += 1
              }
            catch
              case e: Throwable =>
                if err == null then err = e.getMessage
                false
          if ok then Right(buf.toList) else Left(Option(err).getOrElse("archive segment decode failed"))

  def readArchiveRange(
    sessionsDir: os.Path,
    id: String,
    manifest: Manifest,
    fromOrdinal: Int,
    toOrdinal: Int
  ): Either[String, List[UiMessage]] =
    val from = math.max(0, math.min(fromOrdinal, manifest.archivedCount))
    val to = math.max(from, math.min(toOrdinal, manifest.archivedCount))
    if to <= from then Right(Nil)
    else
      val out = ListBuffer.empty[UiMessage]
      var failed: Option[String] = None
      val it = manifest.segments.iterator
      while it.hasNext && failed.isEmpty do
        val seg = it.next()
        if seg.endOrdinal > from && seg.startOrdinal < to then
          val localFrom = math.max(0, from - seg.startOrdinal)
          val localTo = math.min(seg.count, to - seg.startOrdinal)
          readSegmentRange(sessionsDir, id, seg, localFrom, localTo) match
            case Right(msgs) => out ++= msgs
            case Left(err) => failed = Some(err)
      failed match
        case Some(err) => Left(err)
        case None => Right(out.toList)

  /** Stream every archived message in global ordinal order (bounded memory). */
  def foreachArchivedMessage(
    sessionsDir: os.Path,
    id: String,
    manifest: Manifest
  )(f: (Int, UiMessage) => Unit): Unit =
    if manifest.segments.nonEmpty then
      manifest.segments.foreach { seg =>
        val path = segFile(sessionsDir, id, seg.gen)
        if os.exists(path) then
          var idx = 0
          val ok = JsonArrayStream.foreach(path) { j =>
            j.as[UiMessage] match
              case Right(m) =>
                f(seg.startOrdinal + idx, m)
                idx += 1
              case Left(err) =>
                throw new RuntimeException(s"archive decode: ${err.getMessage}")
          }
          if !ok then throw new RuntimeException(s"archive read failed for seg-${seg.gen}")
      }

  /**
   * Crash-recovery dedup: reconcile the active window against the archive so a
   * crash between the manifest update and the `.ui.json` rewrite (window still
   * starts with already-archived messages) never yields duplicate rows.
   *
   * Returns `(reconciledWindow, updatedManifest, droppedPrefixCount)`.
   */
  def reconcileWindow(
    sessionsDir: os.Path,
    id: String,
    manifest: Manifest,
    window: List[UiMessage]
  ): (List[UiMessage], Manifest, Int) =
    if window.isEmpty then (window, manifest.copy(windowHeadKey = None), 0)
    else if manifest.archivedCount <= 0 then (window, manifest, 0)
    else
      val headKey = messageKey(window.head)
      manifest.windowHeadKey match
        case Some(k) if k == headKey => (window, manifest, 0)
        case Some(k) =>
          val j = window.indexWhere(m => messageKey(m) == k)
          if j > 0 && j <= manifest.archivedCount then
            val kept = window.drop(j)
            val nextKey = kept.headOption.map(messageKey)
            (kept, manifest.copy(windowHeadKey = nextKey), j)
          else if j == 0 then (window, manifest, 0)
          else
            // Key not found (e.g. window was replaced/recalled): fall back to
            // archive-tail overlap detection.
            tailOverlap(sessionsDir, id, manifest, window)
        case None =>
          tailOverlap(sessionsDir, id, manifest, window)

  private def tailOverlap(
    sessionsDir: os.Path,
    id: String,
    manifest: Manifest,
    window: List[UiMessage]
  ): (List[UiMessage], Manifest, Int) =
    val a = manifest.archivedCount
    val maxK = math.min(window.size, a)
    if maxK <= 0 then (window, manifest, 0)
    else
      val tailMsgs = readArchiveRange(sessionsDir, id, manifest, a - maxK, a).toOption.getOrElse(Nil)
      if tailMsgs.isEmpty then (window, manifest, 0)
      else
        val tailKeys = tailMsgs.map(messageKey)
        val wkeys = window.take(maxK).map(messageKey)
        var best = 0
        var j = 1
        while j <= maxK do
          if wkeys(j - 1) == tailKeys(maxK - 1) &&
            wkeys.take(j) == tailKeys.drop(maxK - j)
          then best = j
          j += 1
        if best > 0 then
          val kept = window.drop(best)
          val nextKey = kept.headOption.map(messageKey)
          (kept, manifest.copy(windowHeadKey = nextKey), best)
        else
          // No overlap: record the current head as the expected window boundary.
          (window, manifest.copy(windowHeadKey = Some(messageKey(window.head))), 0)

end HistorySegments
