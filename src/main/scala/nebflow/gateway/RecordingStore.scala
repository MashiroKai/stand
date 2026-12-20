package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.AtomicJson
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.file.{Files, Path}
import java.util.UUID

/**
 * 录音/转写任务记录（`<dataRoot>/recordings/<recordingId>.json`，一任务一文件，
 * 原子写——SubAgentTaskStore / ImageGenJobs 同族形态）。
 *
 * 设计稿 §5「后台任务」：每次转写是一条**持久化**的任务记录（排队、提交中、
 * 运行中、成功、失败）；录音和结果都保留，失败可重试或换引擎。记录含原始转写
 * 分段、说话人改名映射、能力标记、所用引擎与热词——重新导出时改名结果保留。
 * 记录里没有凭据（指针也不进），普通原子写即可。
 */
final case class RecordingRecord(
  id: String,
  title: String,
  createdAtMs: Long,
  updatedAtMs: Long,
  status: RecordingStatus,
  progress: Int,
  etaS: Option[Int],
  engineId: Option[String],
  engineName: Option[String],
  usedBackupEngine: Boolean,
  /** uploads scope 内相对路径（`recordings/<file>`）；火山直链导入时 None。 */
  audioPath: Option[String],
  /** 火山公网直链导入时非空。 */
  sourceUrl: Option[String],
  mimeType: Option[String],
  sizeBytes: Option[Long],
  durationS: Option[Double],
  error: Option[RecordingErrorInfo],
  capabilities: RecordingCapabilities,
  truncated: Boolean,
  hotwords: List[String],
  projectId: Option[String],
  segments: List[TranscriptSegment],
  /** 说话人改名映射（原始标签 → 显示名），导出时应用。 */
  speakerNames: Map[String, String],
  /** 引擎返回的声纹向量（含 embedding——只落盘，响应体剥掉）。 */
  speakerProfiles: List[SpeakerProfileData],
  /** 自动认人结果（标签 → 声纹条目 id），与名单比对发生在转写完成时。 */
  autoNamedBy: Map[String, String],
  /** 火山远端任务号；OpenAI 兼容腿为 None。 */
  remoteTaskId: Option[String],
  /** 最近一次探测/连通成功的时间戳（引擎胶囊在线点的缓存读数）。 */
  lastProbeOkMs: Option[Long],
  /** 「整理」成稿（Markdown）；与原文 segments 并存，永不改写原文。 */
  summaryMarkdown: Option[String] = None,
  /** 整理状态：`ready` = 已有成稿；尚无成稿/失败回落时缺席（在飞去重只在内存）。 */
  summaryStatus: Option[String] = None,
  /** 成稿生成时间戳（毫秒）。 */
  summaryAtMs: Option[Long] = None,
  /** 生成成稿的模型名（用量/追溯读数，不在界面展示技术参数）。 */
  summaryModel: Option[String] = None
):

  /** 列表投影（契约 §4）：不含分段与向量。 */
  def asSummary: Json =
    Json.obj(
      "id" -> id.asJson,
      "title" -> title.asJson,
      "createdAtMs" -> createdAtMs.asJson,
      "updatedAtMs" -> updatedAtMs.asJson,
      "status" -> status.value.asJson,
      "progress" -> progress.asJson,
      "etaS" -> etaS.asJson,
      "engineId" -> engineId.asJson,
      "engineName" -> engineName.asJson,
      "usedBackupEngine" -> usedBackupEngine.asJson,
      "audioPath" -> audioPath.asJson,
      "sourceUrl" -> sourceUrl.asJson,
      "mimeType" -> mimeType.asJson,
      "sizeBytes" -> sizeBytes.asJson,
      "durationS" -> durationS.map(_.round).asJson,
      "error" -> error.map(_.asJson).getOrElse(Json.Null),
      "capabilities" -> capabilities.asJson,
      "truncated" -> truncated.asJson,
      "hotwords" -> hotwords.asJson,
      "projectId" -> projectId.asJson,
      "speakerCount" -> speakerLabels.size.asJson,
      "segmentCount" -> segments.size.asJson
    )

  /** 详情投影（契约 §4）：列表投影 + 分段与改名映射；**向量不出网**。 */
  def asDetail: Json =
    asSummary.deepMerge(
      Json.obj(
        "segments" -> segments.map(_.asJson).asJson,
        "speakerNames" -> speakerNames.map { case (k, v) => k -> v.asJson }.asJson,
        "autoNamedBy" -> autoNamedBy.map { case (k, v) => k -> v.asJson }.asJson,
        "speakerProfiles" -> speakerProfiles
          .map(p =>
            Json.obj(
              "speaker" -> p.speaker.asJson,
              "speechS" -> p.speechS.map(_.round).asJson,
              "embeddingModel" -> p.embeddingModel.asJson,
              "dims" -> p.embedding.length.asJson
            )
          )
          .asJson,
        "remoteTaskId" -> remoteTaskId.asJson,
        "lastProbeOkMs" -> lastProbeOkMs.asJson,
        "summaryMarkdown" -> summaryMarkdown.asJson,
        "summaryStatus" -> summaryStatus.asJson,
        "summaryAtMs" -> summaryAtMs.asJson,
        "summaryModel" -> summaryModel.asJson
      )
    )

  /** 该录音里出现过的说话人标签（去重，按首次出现）。 */
  def speakerLabels: List[String] =
    segments.flatMap(_.speaker).filter(_.trim.nonEmpty).distinct

  /** 显示名：改名映射优先，其次自动认人的名字，否则原始标签。 */
  def displaySpeaker(label: String, voiceprintNameOf: String => Option[String]): String =
    speakerNames
      .get(label)
      .orElse(autoNamedBy.get(label).flatMap(voiceprintNameOf))
      .getOrElse(label)

object RecordingRecord:

  /** 标题长度上限（创建时 `fresh` 与改名 PATCH 同一口径，UTF-16 字符计）。 */
  val TitleMaxLength: Int = 120

  def newId(): String = s"rec-${UUID.randomUUID().toString.take(8)}"

  def fresh(
    title: String,
    audioPath: Option[String],
    sourceUrl: Option[String],
    mimeType: Option[String],
    sizeBytes: Option[Long],
    hotwords: List[String],
    projectId: Option[String],
    nowMs: Long
  ): RecordingRecord =
    RecordingRecord(
      id = newId(),
      title = title.trim.take(TitleMaxLength),
      createdAtMs = nowMs,
      updatedAtMs = nowMs,
      status = RecordingStatus.Queued,
      progress = 0,
      etaS = None,
      engineId = None,
      engineName = None,
      usedBackupEngine = false,
      audioPath = audioPath,
      sourceUrl = sourceUrl,
      mimeType = mimeType,
      sizeBytes = sizeBytes,
      durationS = None,
      error = None,
      capabilities = RecordingCapabilities.none,
      truncated = false,
      hotwords = hotwords,
      projectId = projectId,
      segments = Nil,
      speakerNames = Map.empty,
      speakerProfiles = Nil,
      autoNamedBy = Map.empty,
      remoteTaskId = None,
      lastProbeOkMs = None,
      summaryMarkdown = None,
      summaryStatus = None,
      summaryAtMs = None,
      summaryModel = None
    )

  def toJson(r: RecordingRecord): Json =
    r.asDetail.deepMerge(
      Json.obj(
        "speakerProfilesVectors" -> r.speakerProfiles
          .map(p =>
            Json.obj(
              "speaker" -> p.speaker.asJson,
              "speechS" -> p.speechS.asJson,
              "embedding" -> p.embedding.toList.asJson,
              "embeddingModel" -> p.embeddingModel.asJson
            )
          )
          .asJson
      )
    )

  def parse(j: Json): Option[RecordingRecord] =
    val c = j.hcursor
    for
      id <- c.downField("id").as[String].toOption
      title <- c.downField("title").as[String].toOption
      statusRaw <- c.downField("status").as[String].toOption
      status <- RecordingStatus.parse(statusRaw)
      caps <- c.downField("capabilities").as[Json].toOption
    yield
      def optStr(name: String): Option[String] =
        c.downField(name).as[String].toOption.map(_.trim).filter(_.nonEmpty)
      def optNum(name: String): Option[Double] =
        c.downField(name).as[Json].toOption.flatMap(_.asNumber).flatMap(n => Option(n.toDouble))
      val capsC = caps.hcursor
      RecordingRecord(
        id = id,
        title = title,
        createdAtMs = c.downField("createdAtMs").as[Long].toOption.getOrElse(0L),
        updatedAtMs = c.downField("updatedAtMs").as[Long].toOption.getOrElse(0L),
        status = status,
        progress = c.downField("progress").as[Int].toOption.getOrElse(0),
        etaS = c.downField("etaS").as[Option[Int]].toOption.flatten,
        engineId = optStr("engineId"),
        engineName = optStr("engineName"),
        usedBackupEngine = c.downField("usedBackupEngine").as[Boolean].toOption.getOrElse(false),
        audioPath = optStr("audioPath"),
        sourceUrl = optStr("sourceUrl"),
        mimeType = optStr("mimeType"),
        sizeBytes = c.downField("sizeBytes").as[Long].toOption,
        durationS = optNum("durationS"),
        error = c.downField("error").as[Json].toOption.filter(!_.isNull).flatMap(RecordingErrorInfo.parse),
        capabilities = RecordingCapabilities(
          diarization = capsC.downField("diarization").as[Boolean].toOption.getOrElse(false),
          timestamps = capsC.downField("timestamps").as[Boolean].toOption.getOrElse(false),
          terms = capsC.downField("terms").as[Boolean].toOption.getOrElse(false),
          voiceprint = capsC.downField("voiceprint").as[Boolean].toOption.getOrElse(false)
        ),
        truncated = c.downField("truncated").as[Boolean].toOption.getOrElse(false),
        hotwords = c.downField("hotwords").as[List[String]].toOption.getOrElse(Nil),
        projectId = optStr("projectId"),
        segments = c.downField("segments").as[List[Json]].toOption.getOrElse(Nil).flatMap(TranscriptSegment.parse),
        speakerNames = mapOf(c.downField("speakerNames").as[Json].toOption),
        speakerProfiles =
          // 盘上形状：向量在 speakerProfilesVectors（toJson 拆两层——响应层不带向量）。
          c.downField("speakerProfilesVectors").as[List[Json]].toOption.getOrElse(Nil).flatMap { p =>
            val pc = p.hcursor
            for
              spk <- pc.downField("speaker").as[String].toOption
              model <- pc.downField("embeddingModel").as[String].toOption
              vec <- pc.downField("embedding").as[List[Double]].toOption
              if vec.nonEmpty
            yield SpeakerProfileData(spk, pc.downField("speechS").as[Double].toOption, vec.toVector, model)
          },
        autoNamedBy = mapOf(c.downField("autoNamedBy").as[Json].toOption),
        remoteTaskId = optStr("remoteTaskId"),
        lastProbeOkMs = c.downField("lastProbeOkMs").as[Long].toOption,
        summaryMarkdown = optStr("summaryMarkdown"),
        summaryStatus = optStr("summaryStatus"),
        summaryAtMs = c.downField("summaryAtMs").as[Long].toOption,
        summaryModel = optStr("summaryModel")
      )

  private def mapOf(j: Option[Json]): Map[String, String] =
    j.flatMap(_.as[Map[String, String]].toOption).getOrElse(Map.empty)

/** 录音记录的盘上存取（一任务一 JSON；AtomicJson 原子写）。 */
object RecordingStore:

  private val logger = NebflowLogger.forName("stand.recording.store")

  def dir: os.Path = PathUtil.dataRoot / "recordings"

  def pathOf(id: String): os.Path = dir / s"$id.json"

  def read(id: String): IO[Option[RecordingRecord]] =
    IO.blocking {
      val p = pathOf(id)
      if !os.exists(p) then None
      else parse(os.read(p)).toOption.flatMap(RecordingRecord.parse)
    }.handleError(_ => None)

  def list(): IO[List[RecordingRecord]] =
    IO.blocking {
      if !os.isDir(dir) then Nil
      else
        os.list(dir)
          .filter(p => os.isFile(p) && p.last.endsWith(".json"))
          .flatMap { p =>
            scala.util.Try(parse(os.read(p)).toOption.flatMap(RecordingRecord.parse)).toOption.flatten
          }
          .toList
          .sortBy(-_.createdAtMs)
    }.handleError(_ => Nil)

  def save(r: RecordingRecord): IO[RecordingRecord] =
    AtomicJson.write(pathOf(r.id), RecordingRecord.toJson(r).noSpaces).as(r)

  /** 保存并广播状态帧（任务层的统一出口）。 */
  def saveAndBroadcast(r: RecordingRecord, wsHub: WsHub): IO[RecordingRecord] =
    save(r) *> wsHub.broadcast(
      Json.obj("type" -> "recordingUpdated".asJson, "recording" -> r.asSummary)
    ) *> IO.pure(r)

  def delete(id: String): IO[Boolean] =
    IO.blocking {
      val p = pathOf(id)
      if os.exists(p) then
        os.remove(p); true
      else false
    }.handleError(_ => false)

  /** 记录指向的 uploads 音频与导出 md 是否存在。 */
  def uploadsPathOf(scopePath: String): Path =
    PathUtil.dataRoot.toNIO.resolve("uploads").resolve(scopePath)

end RecordingStore
