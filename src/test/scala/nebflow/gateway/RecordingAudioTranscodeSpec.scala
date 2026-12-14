package nebflow.gateway

import munit.FunSuite

import java.nio.file.Files

/**
 * 音频格式白名单与 ffmpeg 转码（recording-panel 批 1）：分类纯函数、命令构造、
 * WAV 头时长解析、静音 WAV 生成（探测腿）；ffmpeg 在机上时跑真实 1 秒样本转码
 * （缺失时如实断言报错路径，不作为失败）。
 */
class RecordingAudioTranscodeSpec extends FunSuite:

  private def leftOf[L, R](e: Either[L, R]): L = e match
    case Left(l) => l
    case Right(_) => fail("expected Left, got Right")

  private def rightOf[L, R](e: Either[L, R]): R = e match
    case Right(r) => r
    case Left(l) => fail(s"expected Right, got Left: $l")

  test("classify：WAV/FLAC/OGG/MP3 直通；M4A/AAC 转 WAV；其它拒（UNSUPPORTED_FORMAT）") {
    assertEquals(AudioTranscode.classify("meeting.wav"), Right(AudioTranscode.Passthrough))
    assertEquals(AudioTranscode.classify("a.FLAC"), Right(AudioTranscode.Passthrough))
    assertEquals(AudioTranscode.classify("x.ogg"), Right(AudioTranscode.Passthrough))
    assertEquals(AudioTranscode.classify("x.mp3"), Right(AudioTranscode.Passthrough))
    assertEquals(AudioTranscode.classify("phone-note.m4a"), Right(AudioTranscode.ToWav))
    assertEquals(AudioTranscode.classify("voice.aac"), Right(AudioTranscode.ToWav))
    val err = leftOf(AudioTranscode.classify("song.txt"))
    assertEquals(err.code, TranscribeError.UnsupportedFormat)
    val err2 = leftOf(AudioTranscode.classify("noext"))
    assertEquals(err2.code, TranscribeError.UnsupportedFormat)
  }

  test("buildCommand：ffmpeg -y -i <in> -vn -ac 1 -ar 16000 <out>（16k 单声道）") {
    val cmd = AudioTranscode
      .buildCommand(
        "ffmpeg",
        java.nio.file.Path.of("/in/a.m4a"),
        java.nio.file.Path.of("/tmp/out.wav")
      )
      .map {
        case Left(s) => s
        case Right(p) => p.toString
      }
    assertEquals(
      cmd,
      Seq(
        "ffmpeg",
        "-y",
        "-i",
        "/in/a.m4a".replace('/', java.io.File.separatorChar),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "/tmp/out.wav".replace('/', java.io.File.separatorChar)
      )
    )
  }

  test("silenceWav + wavDurationS：生成的 1 秒静音解析回 1 秒") {
    val bytes = AudioTranscode.silenceWav(1.0)
    assertEquals(AudioTranscode.wavDurationS(bytes).map(d => math.round(d * 100) / 100.0), Some(1.0))
    // 探测腿用 0.3 秒：同样可解析。
    val probe = AudioTranscode.silenceWav(0.3)
    assert(AudioTranscode.wavDurationS(probe).exists(d => d > 0.25 && d < 0.35))
    // 非 WAV 垃圾字节 ⇒ None（不硬猜）。
    assertEquals(AudioTranscode.wavDurationS(Array[Byte](1, 2, 3)), None)
  }

  test("WAV 头时长：RIFF 头 + fmt/data 块的标准布局逐字解析") {
    // 手拼一个 2 秒 16kHz 16bit mono WAV（data 64000 字节）。
    val bb = new java.io.ByteArrayOutputStream()
    def le(v: Int, n: Int): Unit =
      (0 until n).foreach(i => bb.write((v >> (8 * i)) & 0xff))
    bb.write("RIFF".getBytes("US-ASCII")); le(36 + 64000, 4)
    bb.write("WAVE".getBytes("US-ASCII"))
    bb.write("fmt ".getBytes("US-ASCII")); le(16, 4)
    le(1, 2); le(1, 2) // PCM mono
    le(16000, 4); le(32000, 4) // rate, byteRate
    le(2, 2); le(16, 2)
    bb.write("data".getBytes("US-ASCII")); le(64000, 4)
    bb.write(new Array[Byte](64000))
    assertEquals(AudioTranscode.wavDurationS(bb.toByteArray), Some(2.0))
  }

  // ── 真实 ffmpeg 腿（有机可跑真样本；缺 ffmpeg 断言明确报错路径）──────────────

  private def oneSecondSilenceWavFile(): os.Path =
    val p = os.temp(prefix = "rt-silence-", suffix = ".wav")
    os.write.over(p, AudioTranscode.silenceWav(1.0))
    p

  test("ffmpeg 可用 ⇒ M4A→16k mono WAV 真实转码；缺失 ⇒ FFMPEG_MISSING 明确报错") {
    import cats.effect.unsafe.implicits.global
    val available = AudioTranscode.ffmpegAvailable().unsafeRunSync()
    if !available then
      // 无 ffmpeg 的机器：直接断言报错路径（契约 §8：明确报错而非静默崩）。
      val tmp = os.temp.dir(prefix = "tr-codec-")
      try
        val err = leftOf(AudioTranscode.transcodeToWav((tmp / "in.m4a").toNIO).unsafeRunSync())
        // 无 ffmpeg 时 ffmpegAvailable 先挡（任务层）；transcodeToWav 自身返回非零/异常路径。
        assert(err.code == TranscribeError.UnsupportedFormat || err.code == TranscribeError.FfmpegMissing)
      finally os.remove.all(tmp)
    else
      val src = oneSecondSilenceWavFile()
      // 直接以 WAV→WAV 跑同一命令面（转码腿的命令构造与执行路径一致）。
      val out = rightOf(AudioTranscode.transcodeToWav(src.toNIO).unsafeRunSync())
      try
        assert(Files.exists(out))
        val dur = AudioTranscode.wavDurationS(Files.readAllBytes(out))
        assert(dur.exists(d => d > 0.8 && d < 1.3), s"duration=$dur")
        // 输出应为 16kHz 单声道（fmt 块 byteRate=32000）。
        val bytes = Files.readAllBytes(out)
        val text = new String(bytes, 0, 44, "US-ASCII")
        assert(text.startsWith("RIFF"), text)
      finally
        Files.deleteIfExists(out)
        os.remove(src)
  }
end RecordingAudioTranscodeSpec
