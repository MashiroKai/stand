package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.shared.{NebflowLogger, PathUtil}

import java.io.{BufferedInputStream, BufferedOutputStream}
import java.nio.file.{Files, Path, StandardCopyOption}
import java.nio.{ByteBuffer, ByteOrder}
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.locks.ReentrantLock

import scala.jdk.CollectionConverters.*
import scala.util.Try
import scala.util.control.NonFatal

/**
 * 电脑端应用内直录（设计稿 §7 第 2 批）的后端草稿存储：`<dataRoot>/recordings/captures/<captureId>/`。
 *
 * 目录布局：`meta.json`（创建时的元数据 + 最近写入时间）+ `chunk-<seq>.pcm`
 * （16k 单声道 PCM16 裸样本，顺序拼接即可）。草稿是**过程态**：finalize 后拼 WAV
 * 落入 `uploads/recordings/` 并删除草稿目录；丢弃同样整目录删除。
 *
 * 纪律：
 *   · captureId 只认 `[A-Za-z0-9_-]{1,64}`；resolve 后必须落在 captures 根目录下。
 *   · 块写入按 seq 严格连续（`seq-1` 必先存在）；同 seq 同内容幂等成功、不同内容 409。
 *   · 同一草稿的写/删/finalize 通过按 id 分桶的进程内锁串行化。
 *   · 草稿 TTL = 7 天（作者 2026-12-17 08:26 裁定），按 `lastChunkAtMs` 计。
 */
final case class CaptureMeta(
  captureId: String,
  createdAtMs: Long,
  lastChunkAtMs: Long,
  sampleRate: Int,
  channels: Int,
  mimeType: String,
  title: Option[String],
  projectId: Option[String],
  hotwords: List[String],
  engineId: Option[String]
):

  def asJson: Json =
    Json.obj(
      "captureId" -> captureId.asJson,
      "createdAtMs" -> createdAtMs.asJson,
      "lastChunkAtMs" -> lastChunkAtMs.asJson,
      "sampleRate" -> sampleRate.asJson,
      "channels" -> channels.asJson,
      "mimeType" -> mimeType.asJson,
      "title" -> title.asJson,
      "projectId" -> projectId.asJson,
      "hotwords" -> hotwords.asJson,
      "engineId" -> engineId.asJson
    )

object CaptureMeta:

  def parse(j: Json): Option[CaptureMeta] =
    val c = j.hcursor
    for captureId <- c.downField("captureId").as[String].toOption.filter(_.nonEmpty)
    yield
      def optStr(name: String): Option[String] =
        c.downField(name).as[String].toOption.map(_.trim).filter(_.nonEmpty)
      CaptureMeta(
        captureId = captureId,
        createdAtMs = c.downField("createdAtMs").as[Long].toOption.getOrElse(0L),
        lastChunkAtMs = c.downField("lastChunkAtMs").as[Long].toOption.getOrElse(0L),
        sampleRate = c.downField("sampleRate").as[Int].toOption.getOrElse(RecordingCaptureStore.DefaultSampleRate),
        channels = c.downField("channels").as[Int].toOption.getOrElse(RecordingCaptureStore.DefaultChannels),
        mimeType = c.downField("mimeType").as[String].toOption.getOrElse("audio/pcm"),
        title = optStr("title"),
        projectId = optStr("projectId"),
        hotwords = c.downField("hotwords").as[List[String]].toOption.getOrElse(Nil),
        engineId = optStr("engineId")
      )

/** 草稿的块盘点读数（从磁盘派生，不信任 meta 缓存）。 */
final case class CaptureStats(chunkCount: Int, totalBytes: Long, continuous: Boolean)

/** 草稿列表投影（GET /api/recordings/captures）。 */
final case class CaptureSummary(meta: CaptureMeta, stats: CaptureStats):

  def durationMs: Long = RecordingCaptureStore.durationMsOf(stats.totalBytes, meta.sampleRate, meta.channels)

  def asJson: Json =
    Json.obj(
      "captureId" -> meta.captureId.asJson,
      "createdAtMs" -> meta.createdAtMs.asJson,
      "lastChunkAtMs" -> meta.lastChunkAtMs.asJson,
      "durationMs" -> durationMs.asJson,
      "bytes" -> stats.totalBytes.asJson,
      "chunkCount" -> stats.chunkCount.asJson,
      "sampleRate" -> meta.sampleRate.asJson,
      "channels" -> meta.channels.asJson
    )

/** 失败种类（路由层据此映射 HTTP 状态）。 */
enum CaptureFailureKind:
  case BadRequest
  case NotFound
  case Conflict
  case TooLarge
  case Internal

final case class CaptureFailure(kind: CaptureFailureKind, code: String, message: String)

object CaptureFailure:

  def badRequest(code: String, message: String): CaptureFailure =
    CaptureFailure(CaptureFailureKind.BadRequest, code, message)

  def notFound(code: String, message: String): CaptureFailure =
    CaptureFailure(CaptureFailureKind.NotFound, code, message)

  def conflict(code: String, message: String): CaptureFailure =
    CaptureFailure(CaptureFailureKind.Conflict, code, message)

  def tooLarge(code: String, message: String): CaptureFailure =
    CaptureFailure(CaptureFailureKind.TooLarge, code, message)

  def internal(code: String, message: String): CaptureFailure =
    CaptureFailure(CaptureFailureKind.Internal, code, message)

/** PUT 块成功回执。 */
final case class PutChunkResult(
  seq: Int,
  bytes: Int,
  durationMs: Long,
  totalBytes: Long,
  totalDurationMs: Long,
  duplicate: Boolean
):

  def asJson: Json =
    Json.obj(
      "ok" -> true.asJson,
      "seq" -> seq.asJson,
      "bytes" -> bytes.asJson,
      "durationMs" -> durationMs.asJson,
      "totalBytes" -> totalBytes.asJson,
      "totalDurationMs" -> totalDurationMs.asJson,
      "duplicate" -> duplicate.asJson
    )

/** finalize 前在草稿目录内拼好的 WAV 临时件（尚未提交进 uploads）。 */
final case class PreparedCaptureWav(
  tempPath: Path,
  fileName: String,
  sizeBytes: Long,
  dataBytes: Long,
  durationS: Double,
  meta: CaptureMeta
)

object RecordingCaptureStore:

  private val logger = NebflowLogger.forName("nebflow.recording.capture")

  val DefaultSampleRate: Int = 16000
  val DefaultChannels: Int = 1
  val MinSampleRate: Int = 8000
  val MaxSampleRate: Int = 48000
  val MaxChunkBytes: Int = 1024 * 1024

  /** 草稿 TTL = 7 天（作者 2026-12-17 08:26 裁定；按 lastChunkAtMs 计）。 */
  val TtlMs: Long = 7L * 24L * 3600L * 1000L

  private val IdPattern = "^[A-Za-z0-9_-]{1,64}$".r
  private val locks = new ConcurrentHashMap[String, ReentrantLock]()

  private def withLock[A](id: String)(f: => A): A =
    val lock = locks.computeIfAbsent(id, _ => new ReentrantLock())
    lock.lock()
    try f
    finally lock.unlock()

  def root: Path =
    PathUtil.dataRoot.toNIO.resolve("recordings").resolve("captures").toAbsolutePath.normalize()

  def isSafeId(id: String): Boolean =
    id != null && IdPattern.matches(id) && !id.contains("..")

  /** captureId → 草稿目录；非法 id 或越界一律 None（路径安全单点）。 */
  def dirOf(id: String): Option[Path] =
    if !isSafeId(id) then None
    else
      val base = root
      val dir = base.resolve(id).normalize()
      if dir.startsWith(base) && dir.getParent == base then Some(dir) else None

  def newId(): String = s"cap-${UUID.randomUUID().toString.take(8)}"

  private def metaPath(dir: Path): Path = dir.resolve("meta.json")

  private def chunkPath(dir: Path, seq: Int): Path = dir.resolve(s"chunk-$seq.pcm")

  private def readMetaOf(dir: Path): Option[CaptureMeta] =
    val p = metaPath(dir)
    if !Files.isRegularFile(p) then None
    else Try(parse(Files.readString(p)).toOption.flatMap(CaptureMeta.parse)).toOption.flatten

  private def writeMetaSync(dir: Path, meta: CaptureMeta): Unit =
    Files.createDirectories(dir)
    AtomicJson.writeSync(os.Path(metaPath(dir)), meta.asJson.noSpaces)

  /** 字节数（PCM16）⇒ 毫秒（按 sampleRate * channels * 2 字节/秒）。 */
  def durationMsOf(bytes: Long, sampleRate: Int, channels: Int): Long =
    val bytesPerSecond = math.max(1L, sampleRate.toLong * math.max(1, channels).toLong * 2L)
    bytes / bytesPerSecond * 1000L + (bytes % bytesPerSecond) * 1000L / bytesPerSecond

  private def listChunkSeqs(dir: Path): List[Int] =
    if !Files.isDirectory(dir) then Nil
    else
      val stream = Files.list(dir)
      try
        stream
          .iterator()
          .asScala
          .flatMap { p =>
            val name = p.getFileName.toString
            if name.startsWith("chunk-") && name.endsWith(".pcm") && Files.isRegularFile(p) then
              name.stripPrefix("chunk-").stripSuffix(".pcm").toIntOption.filter(_ >= 0)
            else None
          }
          .toList
          .sorted
      finally stream.close()

  private def statsOf(dir: Path): CaptureStats =
    val seqs = listChunkSeqs(dir)
    val total = seqs.map(s => Try(Files.size(chunkPath(dir, s))).getOrElse(0L)).sum
    val continuous = seqs.zipWithIndex.forall { case (s, i) => s == i }
    CaptureStats(seqs.size, total, continuous)

  private def sha256(bytes: Array[Byte]): Array[Byte] =
    MessageDigest.getInstance("SHA-256").digest(bytes)

  private def deleteRecursively(dir: Path): Unit =
    if Files.exists(dir) then
      val stream = Files.walk(dir)
      val all =
        try stream.iterator().asScala.toList.sortBy(-_.toString.length)
        finally stream.close()
      all.foreach { p =>
        try Files.deleteIfExists(p)
        catch case NonFatal(e) => logger.warnSync(s"capture delete failed: ${p.getFileName}: ${e.getMessage}")
      }
    end if

  /** 创建草稿：建目录 + 写 meta.json。 */
  def create(meta: CaptureMeta): IO[Either[CaptureFailure, CaptureMeta]] = IO.blocking {
    dirOf(meta.captureId) match
      case None => Left(CaptureFailure.badRequest("INVALID_CAPTURE_ID", s"invalid capture id: ${meta.captureId}"))
      case Some(dir) =>
        if Files.exists(metaPath(dir)) then
          Left(
            CaptureFailure.conflict("CAPTURE_EXISTS", s"capture ${meta.captureId} already exists")
          )
        else
          try
            Files.createDirectories(dir)
            writeMetaSync(dir, meta)
            Right(meta)
          catch
            case NonFatal(e) =>
              logger.warnSync(s"create capture ${meta.captureId} failed: ${e.getMessage}")
              Left(CaptureFailure.internal("CAPTURE_WRITE_FAILED", s"failed to create capture: ${e.getMessage}"))
  }

  /** 写入第 seq 块；连续/幂等/冲突校验见文件头。 */
  def putChunk(
    captureId: String,
    seq: Int,
    data: Array[Byte],
    nowMs: Long = System.currentTimeMillis()
  ): IO[Either[CaptureFailure, PutChunkResult]] = IO.blocking {
    dirOf(captureId) match
      case None => Left(CaptureFailure.badRequest("INVALID_CAPTURE_ID", s"invalid capture id: $captureId"))
      case Some(dir) if seq < 0 =>
        Left(CaptureFailure.badRequest("INVALID_SEQ", s"chunk seq must be a non-negative integer: $seq"))
      case Some(_) if data.isEmpty =>
        Left(CaptureFailure.badRequest("EMPTY_CHUNK", "chunk body is empty"))
      case Some(_) if data.length > MaxChunkBytes =>
        Left(
          CaptureFailure.tooLarge(
            "CHUNK_TOO_LARGE",
            s"chunk exceeds ${MaxChunkBytes} bytes"
          )
        )
      case Some(dir) =>
        withLock(captureId) {
          readMetaOf(dir) match
            case None => Left(CaptureFailure.notFound("CAPTURE_NOT_FOUND", s"unknown capture $captureId"))
            case Some(meta) =>
              val target = chunkPath(dir, seq)
              val existing = Files.isRegularFile(target)
              if existing then
                val old =
                  try Files.readAllBytes(target)
                  catch case NonFatal(_) => Array.emptyByteArray
                if old.length == data.length && MessageDigest.isEqual(sha256(old), sha256(data)) then
                  val st = statsOf(dir)
                  Right(
                    PutChunkResult(
                      seq = seq,
                      bytes = data.length,
                      durationMs = durationMsOf(data.length.toLong, meta.sampleRate, meta.channels),
                      totalBytes = st.totalBytes,
                      totalDurationMs = durationMsOf(st.totalBytes, meta.sampleRate, meta.channels),
                      duplicate = true
                    )
                  )
                else
                  Left(CaptureFailure.conflict("CHUNK_CONFLICT", s"chunk $seq already exists with different content"))
              else if seq > 0 && !Files.isRegularFile(chunkPath(dir, seq - 1)) then
                Left(
                  CaptureFailure.conflict(
                    "OUT_OF_ORDER",
                    s"chunk $seq requires chunk ${seq - 1} to be written first"
                  )
                )
              else
                val tmp = dir.resolve(s".chunk-$seq-${UUID.randomUUID().toString.take(8)}.tmp")
                try
                  Files.write(tmp, data)
                  try Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
                  catch
                    case _: UnsupportedOperationException | _: java.nio.file.AtomicMoveNotSupportedException =>
                      Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING)
                  val nextMeta = meta.copy(lastChunkAtMs = math.max(meta.createdAtMs, nowMs))
                  writeMetaSync(dir, nextMeta)
                  val st = statsOf(dir)
                  Right(
                    PutChunkResult(
                      seq = seq,
                      bytes = data.length,
                      durationMs = durationMsOf(data.length.toLong, nextMeta.sampleRate, nextMeta.channels),
                      totalBytes = st.totalBytes,
                      totalDurationMs = durationMsOf(st.totalBytes, nextMeta.sampleRate, nextMeta.channels),
                      duplicate = false
                    )
                  )
                catch
                  case NonFatal(e) =>
                    Try(Files.deleteIfExists(tmp))
                    logger.warnSync(s"write chunk $captureId/$seq failed: ${e.getMessage}")
                    Left(CaptureFailure.internal("CAPTURE_WRITE_FAILED", s"failed to write chunk: ${e.getMessage}"))
        }
  }

  /** 44 字节 RIFF/WAVE 头（PCM16）。 */
  def wavHeader(dataSize: Long, sampleRate: Int, channels: Int): Array[Byte] =
    val out = new Array[Byte](44)
    val bb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
    def ascii(off: Int, text: String): Unit =
      var i = 0
      while i < text.length do
        out(off + i) = text.charAt(i).toByte
        i += 1
    ascii(0, "RIFF")
    bb.putInt(4, (36L + dataSize).toInt)
    ascii(8, "WAVE")
    ascii(12, "fmt ")
    bb.putInt(16, 16)
    bb.putShort(20, 1.toShort)
    bb.putShort(22, channels.toShort)
    bb.putInt(24, sampleRate)
    bb.putInt(28, sampleRate * channels * 2)
    bb.putShort(32, (channels * 2).toShort)
    bb.putShort(34, 16.toShort)
    ascii(36, "data")
    bb.putInt(40, dataSize.toInt)
    out

  /**
   * finalize 第一步：校验块连续并把所有块顺序拼成临时 WAV（落草稿目录内 `.final-*.wav`）。
   * 提交进 uploads 与删草稿由路由层完成（提交走 AttachmentCommitService 的归属/原子发布）。
   */
  def prepareWav(captureId: String): IO[Either[CaptureFailure, PreparedCaptureWav]] = IO.blocking {
    dirOf(captureId) match
      case None => Left(CaptureFailure.badRequest("INVALID_CAPTURE_ID", s"invalid capture id: $captureId"))
      case Some(dir) =>
        withLock(captureId) {
          readMetaOf(dir) match
            case None => Left(CaptureFailure.notFound("CAPTURE_NOT_FOUND", s"unknown capture $captureId"))
            case Some(meta) =>
              val st = statsOf(dir)
              if st.chunkCount == 0 then Left(CaptureFailure.conflict("NO_CHUNKS", "capture has no chunks to finalize"))
              else if !st.continuous then
                Left(CaptureFailure.conflict("CHUNKS_INCOMPLETE", "capture chunks are not contiguous from 0"))
              else if 36L + st.totalBytes > Int.MaxValue.toLong then
                Left(CaptureFailure.tooLarge("CAPTURE_TOO_LARGE", "capture exceeds the WAV 32-bit size limit"))
              else
                val bytesPerSecond = meta.sampleRate.toLong * math.max(1, meta.channels) * 2L
                val durationS = st.totalBytes.toDouble / bytesPerSecond
                val fileName = s"$captureId.wav"
                val temp = dir.resolve(s".final-${UUID.randomUUID().toString.take(8)}.wav")
                try
                  val out = new BufferedOutputStream(Files.newOutputStream(temp))
                  try
                    out.write(wavHeader(st.totalBytes, meta.sampleRate, meta.channels))
                    var seq = 0
                    while seq < st.chunkCount do
                      val in = new BufferedInputStream(Files.newInputStream(chunkPath(dir, seq)))
                      try
                        val buf = new Array[Byte](64 * 1024)
                        var n = in.read(buf)
                        while n > 0 do
                          out.write(buf, 0, n)
                          n = in.read(buf)
                      finally in.close()
                      seq += 1
                  finally out.close()
                  Right(
                    PreparedCaptureWav(
                      tempPath = temp,
                      fileName = fileName,
                      sizeBytes = 44L + st.totalBytes,
                      dataBytes = st.totalBytes,
                      durationS = durationS,
                      meta = meta
                    )
                  )
                catch
                  case NonFatal(e) =>
                    Try(Files.deleteIfExists(temp))
                    logger.warnSync(s"assemble wav for $captureId failed: ${e.getMessage}")
                    Left(CaptureFailure.internal("CAPTURE_FINALIZE_FAILED", s"failed to assemble wav: ${e.getMessage}"))
        }
  }

  /** 丢弃草稿（整目录删）；目录不存在 ⇒ false。 */
  def remove(captureId: String): IO[Boolean] = IO.blocking {
    dirOf(captureId) match
      case None => false
      case Some(dir) =>
        withLock(captureId) {
          if !Files.exists(dir) then false
          else
            deleteRecursively(dir)
            locks.remove(captureId)
            !Files.exists(dir)
        }
  }

  /** 全部草稿（含可能已越 TTL 的；调用方决定是否先 sweepExpired）。 */
  def listAll(): IO[List[CaptureSummary]] = IO
    .blocking {
      val base = root
      if !Files.isDirectory(base) then Nil
      else
        val stream = Files.list(base)
        try
          stream
            .iterator()
            .asScala
            .filter(p => Files.isDirectory(p) && isSafeId(p.getFileName.toString))
            .toList
            .flatMap { dir =>
              readMetaOf(dir).map(meta => CaptureSummary(meta, statsOf(dir)))
            }
            .sortBy(-_.meta.lastChunkAtMs)
        finally stream.close()
    }
    .handleError(_ => Nil)

  /** 清理超过 TTL（按 lastChunkAtMs，缺 meta 时按目录 mtime）的草稿目录。 */
  def sweepExpired(
    nowMs: Long = System.currentTimeMillis(),
    ttlMs: Long = TtlMs
  ): IO[Int] = IO
    .blocking {
      val base = root
      if !Files.isDirectory(base) then 0
      else
        val stream = Files.list(base)
        try
          var removed = 0
          stream
            .iterator()
            .asScala
            .filter(p => Files.isDirectory(p) && isSafeId(p.getFileName.toString))
            .toList
            .foreach { dir =>
              val id = dir.getFileName.toString
              val last = readMetaOf(dir)
                .map(_.lastChunkAtMs)
                .getOrElse(Try(Files.getLastModifiedTime(dir).toMillis).getOrElse(nowMs))
              if nowMs - last > ttlMs then
                withLock(id) {
                  try
                    deleteRecursively(dir)
                    locks.remove(id)
                    removed += 1
                  catch case NonFatal(e) => logger.warnSync(s"sweep capture $id failed: ${e.getMessage}")
                }
            }
          removed
        finally stream.close()
    }
    .handleError(_ => 0)
