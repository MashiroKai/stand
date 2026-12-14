package nebflow.gateway

import nebflow.shared.NebflowLogger

/**
 * 带说话人和时间戳的 Markdown 文稿生成（设计稿 §5「交给智能体」：文稿存成
 * Markdown；示意 v2 画面 2 文稿页同形状）。
 *
 * 改名映射持久在记录里，重新导出时保留；无时间戳引擎省略 `(MM:SS)`；无说话人
 * 引擎统一「未知说话人」（设计稿 §6：不允许编造）。
 */
object TranscriptMarkdown:

  private val logger = NebflowLogger.forName("nebflow.recording.markdown")

  def UnknownSpeakerLabel: String = "未知说话人"

  def formatClock(seconds: Double): String =
    val s = math.max(0, seconds.toInt)
    f"${s / 60}%02d:${s % 60}%02d"

  /**
   * 生成完整文稿。`voiceprintNameOf`：自动认人命中时给显示名（名单查名）。
   * 纯函数（单测钉形）。
   */
  def generate(
    rec: RecordingRecord,
    voiceprintNameOf: String => Option[String],
    engineLabel: Option[String]
  ): String =
    val sb = new StringBuilder
    sb.append(s"# ${rec.title}\n\n")
    val meta = scala.collection.mutable.ListBuffer.empty[String]
    rec.durationS.foreach(d => meta += s"时长：${formatClock(d)}")
    val speakers = rec.speakerLabels.map(l => rec.displaySpeaker(l, voiceprintNameOf)).distinct
    if rec.capabilities.diarization && speakers.nonEmpty then meta += s"说话人：${speakers.mkString("、")}"
    engineLabel.foreach(e => meta += s"转写引擎：$e")
    if meta.nonEmpty then sb.append(meta.mkString(" · ") + "\n\n")
    sb.append("---\n\n")
    rec.segments.foreach { seg =>
      val name = seg.speaker.map(rec.displaySpeaker(_, voiceprintNameOf)).getOrElse(UnknownSpeakerLabel)
      val stamp = seg.start.map(t => s"（${formatClock(t)}）").getOrElse("")
      // 有时间戳：`**名字**（MM:SS）正文`；无时间戳：`**名字** 正文`（契约 §6 形状）。
      val line =
        if stamp.isEmpty then s"**$name** ${seg.text.trim}"
        else s"**$name**$stamp${seg.text.trim}"
      sb.append(line + "\n\n")
    }
    sb.result()
  end generate
