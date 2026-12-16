package nebflow.gateway

import cats.effect.IO
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.ByteBuffer
import java.nio.file.{Files, Path}

import scala.util.control.NonFatal

/**
 * 音频格式白名单与预处理（设计稿 §5「录音文件格式」/ §6）：常见格式直通；
 * 引擎不认的 M4A / AAC 由 Stand 先转成 16kHz 单声道 WAV（本机 ffmpeg；
 * ffmpeg 缺失 ⇒ 明确报错 `FFMPEG_MISSING`，不静默崩）。临时文件生命周期由
 * 任务层保证（成功/失败/取消后必删；启动时清理孤儿）。
 */
object AudioTranscode:

  private val logger = NebflowLogger.forName("nebflow.recording")

  /** OpenAI 兼容（含 自托管引擎 实测）可直接收的格式。 */
  val PassthroughExts: Set[String] = Set("wav", "flac", "ogg", "mp3")

  /** 引擎不收、必须先转码的格式（webm 来自浏览器直录降级路径）。 */
  val TranscodeExts: Set[String] = Set("m4a", "aac", "webm")

  val TranscodeSampleRate: Int = 16000
  val TranscodeChannels: Int = 1

  /** ffmpeg 可执行名（PATH 查找；`recording-settings.ffmpegPath` 可覆盖）。 */
  val FfmpegBin: String = "ffmpeg"

  sealed trait Plan
  case object Passthrough extends Plan
  case object ToWav extends Plan

  /** 扩展名 → 处置计划（纯函数，单测钉形）。 */
  def classify(fileName: String): Either[TranscribeError, Plan] =
    val ext = Option(fileName).getOrElse("").trim.toLowerCase
    val dot = ext.lastIndexOf('.')
    val raw = if dot >= 0 then ext.substring(dot + 1) else ext
    if PassthroughExts.contains(raw) then Right(Passthrough)
    else if TranscodeExts.contains(raw) then Right(ToWav)
    else
      Left(
        TranscribeError(
          TranscribeError.UnsupportedFormat,
          s"unsupported audio format: .$raw (supported: ${PassthroughExts.toSeq.sorted.mkString(", ")}; " +
            s"${TranscodeExts.toSeq.sorted.mkString(", ")} via ffmpeg)"
        )
      )

  /**
   * 转码命令构造（纯函数）：`ffmpeg -y -i <in> -vn -ac 1 -ar 16000 <out>`。
   * `-vn` 丢掉封面流（手机录音常带封面，不丢会进 WAV 报错）。
   */
  def buildCommand(bin: String, input: Path, output: Path): Seq[Either[String, Path]] =
    Seq(
      Left(bin),
      Left("-y"),
      Left("-i"),
      Right(input),
      Left("-vn"),
      Left("-ac"),
      Left(TranscodeChannels.toString),
      Left("-ar"),
      Left(TranscodeSampleRate.toString),
      Right(output)
    )

  private def runProc(cmd: Seq[Either[String, Path]]): os.CommandResult =
    val args = cmd.map {
      case Left(s) => s
      case Right(p) => p.toString
    }
    os.proc(args).call(check = false)

  def ffmpegAvailable(bin: String = FfmpegBin): IO[Boolean] =
    IO.blocking {
      val r = os.proc(bin, "-version").call(check = false)
      r.exitCode == 0
    }.handleError(_ => false)

  /**
   * 转码到 16k 单声道 WAV。输出落在 `<dataRoot>/recordings/.tmp/` 下的唯一
   * 文件；调用方用完（含失败路径）必须 delete。ffmpeg 缺失/失败 ⇒ Left。
   */
  def transcodeToWav(input: Path, bin: String = FfmpegBin): IO[Either[TranscribeError, Path]] =
    tmpDir *>
      IO.blocking {
        val output = tmpDirPath.resolve(
          s"recordings-transcode-${java.util.UUID.randomUUID().toString.take(8)}.wav"
        )
        // ffmpeg 可执行缺失 ⇒ os.proc.call 直接抛 IOException——映射为明确错误码
        // （契约 §8：明确报错而非静默崩）。
        val r =
          try Right(runProc(buildCommand(bin, input, output)))
          catch case NonFatal(_) => Left(())
        r match
          case Left(_) =>
            logger.warnSync(s"ffmpeg not runnable (bin=$bin)")
            Left(
              TranscribeError(
                TranscribeError.FfmpegMissing,
                "ffmpeg is not available on this machine; cannot convert audio to WAV"
              )
            )
          case Right(r) =>
            if r.exitCode != 0 || !Files.exists(output) || Files.size(output) == 0L then
              val tail =
                try r.err.text().linesIterator.toList.takeRight(6).mkString(" ")
                catch case NonFatal(_) => ""
              logger.warnSync(s"ffmpeg transcode failed rc=${r.exitCode}: $tail")
              Left(
                TranscribeError(
                  TranscribeError.UnsupportedFormat,
                  s"ffmpeg transcode failed (rc=${r.exitCode}); audio may be corrupt or ffmpeg cannot read it"
                )
              )
            else Right(output)
      }

  def tmpDir: IO[Path] = IO.blocking {
    Files.createDirectories(tmpDirPath)
    tmpDirPath
  }

  def tmpDirPath: Path = PathUtil.dataRoot.toNIO.resolve("recordings").resolve(".tmp")

  /** 删除任务临时文件（best-effort，永不抛）。 */
  def deleteQuietly(p: Path): IO[Unit] =
    IO.blocking(Files.deleteIfExists(p)).void.handleError(_ => ())

  /** 启动/任务前清理孤儿转码临时件（超过 1 小时的都算孤儿）。 */
  def sweepOrphanTmp(maxAgeMs: Long = 3600000L, nowMs: Long = System.currentTimeMillis()): IO[Int] =
    IO.blocking {
      val dir = tmpDirPath
      if !Files.isDirectory(dir) then 0
      else
        var removed = 0
        val stream = Files.list(dir)
        try
          stream.forEach { p =>
            try
              if Files.isRegularFile(p) && (nowMs - Files.getLastModifiedTime(p).toMillis) > maxAgeMs then
                if Files.deleteIfExists(p) then removed += 1
            catch case NonFatal(_) => ()
          }
        finally stream.close()
        removed
    }.handleError(_ => 0)

  // ── WAV 工具（导入前时长预检 + 短音频探测）────────────────────────────────

  /**
   * 从 WAV 头解析时长秒（PCM/IEEE-float 常见块布局；解析不出 ⇒ None——
   * 调用方退回「让引擎 413 报 AUDIO_TOO_LONG」的路径，不硬猜）。
   */
  def wavDurationS(bytes: Array[Byte]): Option[Double] =
    try
      if bytes.length < 44 || bytes.take(4).map(b => b.toChar).mkString != "RIFF" then None
      else
        val bb = ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN)
        bb.position(12)
        var found = false
        var byteRate = 0
        var dataSize = 0L
        while !found && bb.limit() - bb.position() >= 8 do
          val id = s"${bb.get.toChar}${bb.get.toChar}${bb.get.toChar}${bb.get.toChar}"
          val size = Integer.toUnsignedLong(bb.getInt)
          id match
            case "fmt " =>
              byteRate = bb.getInt(bb.position() + 8)
              bb.position(bb.position() + size.toInt)
            case "data" =>
              dataSize = size
              found = true
            case _ => bb.position((bb.position() + size + (size % 2)).toInt)
        if found && byteRate > 0 && dataSize > 0 then Some(dataSize.toDouble / byteRate)
        else None
    catch case NonFatal(_) => None

  /**
   * 从磁盘**流式读取** WAV 头解析时长（只读块头与 fmt 块，不把音频读进内存——
   * 4 小时 16k 单声道约 460MB，整文件读入会吃爆堆）。块扫描按 RIFF chunk 跳转，
   * 解析不出 ⇒ None（调用方退回「让引擎 413 报 AUDIO_TOO_LONG」，不硬猜）。
   */
  def wavDurationOfFile(p: Path): Option[Double] =
    try
      val ch = java.nio.channels.FileChannel.open(p, java.nio.file.StandardOpenOption.READ)
      try
        val total = ch.size()
        if total < 44L then None
        else
          def readAt(offset: Long, n: Int): Option[Array[Byte]] =
            if offset < 0 || offset + n > total then None
            else
              val buf = ByteBuffer.allocate(n)
              var pos = offset
              var ok = true
              while ok && buf.hasRemaining do
                val r = ch.read(buf, pos)
                if r <= 0 then ok = false else pos += r
              if ok then Some(buf.array()) else None
          readAt(0L, 12).flatMap { head =>
            if new String(head, 0, 4, "US-ASCII") != "RIFF" then None
            else
              var pos = 12L
              var byteRate = 0
              var dataSize = 0L
              var found = false
              var invalid = false
              while !found && !invalid && pos + 8L <= total do
                readAt(pos, 8) match
                  case None => invalid = true
                  case Some(chunkHead) =>
                    val id = new String(chunkHead, 0, 4, "US-ASCII")
                    val size = Integer.toUnsignedLong(
                      ByteBuffer.wrap(chunkHead, 4, 4).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt
                    )
                    if id == "fmt " then
                      if size < 12L then invalid = true
                      else
                        readAt(pos + 8L, 12) match
                          case Some(fmt) =>
                            byteRate = ByteBuffer.wrap(fmt, 8, 4).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt
                          case None => invalid = true
                        pos += 8L + size + (size % 2L)
                    else if id == "data" then
                      dataSize = size
                      found = true
                    else pos += 8L + size + (size % 2L)
              if found && byteRate > 0 && dataSize > 0 then Some(dataSize.toDouble / byteRate)
              else None
          }
      finally ch.close()
    catch case NonFatal(_) => None

  /**
   * 生成 N 秒 16kHz 单声道 16-bit 静音 WAV（连通测试的短音频探测腿——设计稿
   * 「/health 查不到也不算失败，直接发一次短音频试」）。
   */
  def silenceWav(seconds: Double): Array[Byte] =
    val sampleRate = 16000
    val samples = math.max(1, (seconds * sampleRate).toInt)
    val dataSize = samples * 2
    val out = new java.io.ByteArrayOutputStream(dataSize + 44)
    def le32(v: Int): Array[Byte] =
      Array((v & 0xff).toByte, ((v >> 8) & 0xff).toByte, ((v >> 16) & 0xff).toByte, ((v >> 24) & 0xff).toByte)
    def le16(v: Int): Array[Byte] = Array((v & 0xff).toByte, ((v >> 8) & 0xff).toByte)
    def ascii(s: String): Array[Byte] = s.getBytes("US-ASCII")
    out.write(ascii("RIFF")); out.write(le32(36 + dataSize))
    out.write(ascii("WAVE"))
    out.write(ascii("fmt ")); out.write(le32(16))
    out.write(le16(1)) // PCM
    out.write(le16(1)) // mono
    out.write(le32(sampleRate))
    out.write(le32(sampleRate * 2)) // byte rate
    out.write(le16(2)) // block align
    out.write(le16(16)) // bits
    out.write(ascii("data")); out.write(le32(dataSize))
    out.write(new Array[Byte](dataSize))
    out.toByteArray

end AudioTranscode
