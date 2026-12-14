package nebflow.gateway

import munit.FunSuite

/**
 * 文稿 Markdown 生成（recording-panel 批 1）：带说话人和时间戳的文稿形状
 * （示意 v2 画面 2 / 设计稿「交给智能体」）；改名映射应用；无时间戳省略
 * (MM:SS)；无说话人统一「未知说话人」不编造。
 */
class TranscriptMarkdownSpec extends FunSuite:

  private def record(
    segments: List[TranscriptSegment],
    names: Map[String, String] = Map("S01" -> "张老师"),
    auto: Map[String, String] = Map.empty,
    caps: RecordingCapabilities = RecordingCapabilities(true, true, true, true),
    duration: Option[Double] = Some(2292.0)
  ): RecordingRecord =
    RecordingRecord(
      id = "rec-1",
      title = "组会 · 项目进展",
      createdAtMs = 0L,
      updatedAtMs = 0L,
      status = RecordingStatus.Completed,
      progress = 100,
      etaS = None,
      engineId = Some("reng-1"),
      engineName = Some("自建转写服务"),
      usedBackupEngine = false,
      audioPath = None,
      sourceUrl = None,
      mimeType = None,
      sizeBytes = None,
      durationS = duration,
      error = None,
      capabilities = caps,
      truncated = false,
      hotwords = Nil,
      projectId = None,
      segments = segments,
      speakerNames = names,
      speakerProfiles = Nil,
      autoNamedBy = auto,
      remoteTaskId = None,
      lastProbeOkMs = None
    )

  test("完整形态：标题、时长、说话人与引擎元信息行、每段说话人+(MM:SS)+正文") {
    val rec = record(
      List(
        TranscriptSegment(Some(12.0), Some(15.4), Some("S01"), "今天先把暗噪声测试过一下。"),
        TranscriptSegment(Some(130.0), Some(135.0), Some("S02"), "碲锌镉那一块，逃逸峰看清了吗？")
      )
    )
    val md = TranscriptMarkdown.generate(rec, _ => None, rec.engineName)
    assert(md.startsWith("# 组会 · 项目进展\n"), md.take(40))
    assert(md.contains("时长：38:12"), md)
    assert(md.contains("说话人：张老师、S02"), md)
    assert(md.contains("转写引擎：自建转写服务"), md)
    assert(md.contains("**张老师**（00:12）今天先把暗噪声测试过一下。"), md)
    assert(md.contains("**S02**（02:10）碲锌镉那一块，逃逸峰看清了吗？"), md)
  }

  test("无时间戳引擎：省略 (MM:SS)；无说话人引擎：统一「未知说话人」") {
    val rec = record(
      List(TranscriptSegment(None, None, None, "只有文字。")),
      names = Map.empty,
      caps = RecordingCapabilities(false, false, true, false),
      duration = None
    )
    val md = TranscriptMarkdown.generate(rec, _ => None, None)
    assert(!md.contains("时长："), md)
    assert(!md.contains("说话人："), md)
    assert(md.contains("**未知说话人** 只有文字。"), md)
    assert(!md.contains("(0"), md)
  }

  test("自动认人命中 ⇒ 显示名单名字；未命中 ⇒ 原始标签") {
    val rec = record(
      List(
        TranscriptSegment(Some(0.0), Some(2.0), Some("S01"), "甲说。"),
        TranscriptSegment(Some(3.0), Some(4.0), Some("S03"), "丙说。")
      ),
      auto = Map("S01" -> "vp-a"),
      names = Map.empty // 改名映射优先级高于自动认人（displaySpeaker 契约）；此例只测自动认人。
    )
    val md = TranscriptMarkdown.generate(rec, id => if id == "vp-a" then Some("老张") else None, None)
    assert(md.contains("**老张**（00:00）甲说。"), md)
    assert(md.contains("**S03**（00:03）丙说。"), md)
  }

  test("formatClock：38:12 与 00:05 形态") {
    assertEquals(TranscriptMarkdown.formatClock(2292.0), "38:12")
    assertEquals(TranscriptMarkdown.formatClock(5.4), "00:05")
  }
end TranscriptMarkdownSpec
