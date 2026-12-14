package nebflow.gateway

import io.circe.syntax.*
import io.circe.{Json, JsonObject}

import scala.util.control.NonFatal

/**
 * 录音面板批 1（2026-12-14）的领域模型：引擎配置、录音/转写任务记录、统一转写
 * 结果与错误码。权威输入 = 设计稿 §5「界面与功能设计 / 引擎 / 热词 / 后台任务 /
 * 交给智能体」与 §6「失败情况」、示意 v2 七画面、作者五项裁定（2026-12-14
 * 12:31）、Kai 引擎 speaker_profiles 补充事实（同日）。契约文档 =
 * `.stand/tmp/task-recording-p1/api-contract.md`（不进 git）。
 *
 * 凭据铁律：引擎的 apiKey / accessToken 在配置文件与一切响应体里只能是
 * secrets store 指针（`secret:config-…`）或 `hasKey` 布尔——明文只存在于
 * 适配器调用瞬间的内存里，绝不落本文件的任何 `asJson` 输出。
 */

/** 转写引擎协议。批 1 内置两种；tencent / tianguo 等留枚举位（示意 v2 画面 7）。 */
enum RecordingEngineProtocol:
  case OpenAICompat
  case Volcano

  def value: String = this match
    case RecordingEngineProtocol.OpenAICompat => "openai"
    case RecordingEngineProtocol.Volcano      => "volcano"

object RecordingEngineProtocol:
  def parse(raw: String): Option[RecordingEngineProtocol] = raw.trim.toLowerCase match
    case "openai"  => Some(RecordingEngineProtocol.OpenAICompat)
    case "volcano" => Some(RecordingEngineProtocol.Volcano)
    case _         => None

/** 引擎用途（示意 v2 画面 7「用途：默认 / 备用」）。 */
enum RecordingEngineRole:
  case None
  case Default
  case Backup

/** 录音/转写任务状态机（契约 §5）：queued → submitting → running → completed | failed | cancelled。 */
enum RecordingStatus:
  case Queued
  case Submitting
  case Running
  case Completed
  case Failed
  case Cancelled

  def value: String = this match
    case RecordingStatus.Queued     => "queued"
    case RecordingStatus.Submitting => "submitting"
    case RecordingStatus.Running    => "running"
    case RecordingStatus.Completed  => "completed"
    case RecordingStatus.Failed     => "failed"
    case RecordingStatus.Cancelled  => "cancelled"

  def isTerminal: Boolean = this match
    case RecordingStatus.Completed | RecordingStatus.Failed | RecordingStatus.Cancelled => true
    case _                                                                              => false

object RecordingStatus:
  def parse(raw: String): Option[RecordingStatus] = raw.trim.toLowerCase match
    case "queued"     => Some(RecordingStatus.Queued)
    case "submitting" => Some(RecordingStatus.Submitting)
    case "running"    => Some(RecordingStatus.Running)
    case "completed"  => Some(RecordingStatus.Completed)
    case "failed"     => Some(RecordingStatus.Failed)
    case "cancelled"  => Some(RecordingStatus.Cancelled)
    case _            => None

/** 引擎能力标记（示意 v2「每种带一份默认能力表；点测试连通时用实测结果覆盖」）。 */
final case class RecordingCapabilities(
  diarization: Boolean,
  timestamps: Boolean,
  terms: Boolean,
  voiceprint: Boolean
):
  def asJson: Json = Json.obj(
    "diarization" -> diarization.asJson,
    "timestamps" -> timestamps.asJson,
    "terms" -> terms.asJson,
    "voiceprint" -> voiceprint.asJson
  )

object RecordingCapabilities:
  def none: RecordingCapabilities = RecordingCapabilities(false, false, false, false)

  /**
   * 统一转写结果 ⇒ 能力判定（契约 §3 实测口径）：`segments[].speaker` 非空 ⇒
   * 支持分说话人；`start`/`end` 为数字 ⇒ 支持时间戳；返回带非空
   * `speaker_profiles` ⇒ 支持声纹（**空数组一律判 false 降级**——Kai 补充事实
   * 第 4 条：`voiceprint_model=null` 时返回里就是空数组）。
   */
  def detect(segments: List[TranscriptSegment], profiles: List[SpeakerProfileData]): RecordingCapabilities =
    RecordingCapabilities(
      diarization = segments.exists(s => s.speaker.exists(_.trim.nonEmpty)),
      timestamps = segments.exists(s => s.start.isDefined && s.end.isDefined),
      terms = true, // hotwords / corpus.context 两条批 1 协议都自带
      voiceprint = profiles.nonEmpty
    )

/** 统一转写分段（设计稿「统一的转写结果格式」；引擎给不出就 None，不编造）。 */
final case class TranscriptSegment(
  start: Option[Double],
  end: Option[Double],
  speaker: Option[String],
  text: String
):
  def asJson: Json = Json.obj(
    "start" -> start.map(_.round).asJson,
    "end" -> end.map(_.round).asJson,
    "speaker" -> speaker.map(_.trim).filter(_.nonEmpty).asJson,
    "text" -> text.asJson
  )

object TranscriptSegment:
  def parse(j: Json): Option[TranscriptSegment] =
    val c = j.hcursor
    for
      text <- c.downField("text").as[String].toOption
    yield
      def num(name: String): Option[Double] =
        c.downField(name).as[Json].toOption.flatMap(_.asNumber).flatMap(n => Option(n.toDouble))
      TranscriptSegment(num("start"), num("end"), c.downField("speaker").as[String].toOption, text)

/**
 * 引擎返回的声纹向量（OpenAI 兼容可选扩展 `speaker_profiles[]`，契约 §7）。
 * `embedding` 是原始向量（Kai 实测为单位向量，点积即余弦；实现仍写通用余弦，
 * 不假设归一化——「有则用、无则降级」）。`embeddingModel` 不同就不参与比对。
 */
final case class SpeakerProfileData(
  speaker: String,
  speechS: Option[Double],
  embedding: Vector[Double],
  embeddingModel: String
)

object SpeakerProfileData:
  def parse(j: Json): Option[SpeakerProfileData] =
    val c = j.hcursor
    for
      speaker <- c.downField("speaker").as[String].toOption.filter(_.trim.nonEmpty)
      model <- c.downField("embedding_model").as[String].toOption.filter(_.trim.nonEmpty)
      vec <- c.downField("embedding").as[List[Double]].toOption
      if vec.nonEmpty
    yield SpeakerProfileData(
      speaker.trim,
      c.downField("speech_s").as[Double].toOption,
      vec.toVector,
      model.trim
    )

/** 转写任务失败信息（契约 §4 `error` 字段；示意 v2 卡片「失败写明原因」）。 */
final case class RecordingErrorInfo(code: String, message: String):
  def asJson: Json = Json.obj("code" -> code.asJson, "message" -> message.asJson)

object RecordingErrorInfo:
  def parse(j: Json): Option[RecordingErrorInfo] =
    for
      code <- j.hcursor.downField("code").as[String].toOption
      msg <- j.hcursor.downField("message").as[String].toOption
    yield RecordingErrorInfo(code, msg)

/**
 * 引擎配置条目。`apiKey` / `accessToken` 落盘值是 secrets 指针（明文进
 * [[nebflow.core.secrets.ConfigCredentialStore]] 后即忘）；`asJson`（响应体）
 * 只回 `hasKey` / `hasToken` 布尔，指针与明文都不出网。
 */
final case class RecordingEngine(
  id: String,
  name: String,
  protocol: RecordingEngineProtocol,
  endpoint: Option[String],
  model: Option[String],
  apiKeyPointer: Option[String],
  appId: Option[String],
  accessTokenPointer: Option[String],
  maxDurationS: Option[Long] = None,
  timeoutS: Int = 3600,
  ssdVersion: Int = 200,
  createdAtMs: Long
):
  /** 响应体形状（契约 §2）：凭据只见布尔。 */
  def asJson: Json =
    Json.obj(
      "id" -> id.asJson,
      "name" -> name.asJson,
      "protocol" -> protocol.value.asJson,
      "endpoint" -> endpoint.asJson,
      "model" -> model.asJson,
      "hasKey" -> hasKey.asJson,
      "appId" -> appId.asJson,
      "hasToken" -> hasToken.asJson,
      "maxDurationS" -> maxDurationS.asJson,
      "timeoutS" -> timeoutS.asJson,
      "ssdVersion" -> ssdVersion.asJson,
      "createdAtMs" -> createdAtMs.asJson
    )

  def hasKey: Boolean = apiKeyPointer.exists(_.trim.nonEmpty)
  def hasToken: Boolean = accessTokenPointer.exists(_.trim.nonEmpty)

  /** 协议默认能力表（示意 v2「每种带一份默认能力表」，测试连通可用实测覆盖）。 */
  def defaultCapabilities: RecordingCapabilities = protocol match
    case RecordingEngineProtocol.OpenAICompat =>
      // OpenAI 兼容（含 Kai）：verbose_json 通常带说话人分段与时间戳；声纹只有
      // 服务端实现了 speaker_profiles 才有——默认保守 false，实测/转写时覆盖。
      RecordingCapabilities(diarization = true, timestamps = true, terms = true, voiceprint = false)
    case RecordingEngineProtocol.Volcano =>
      RecordingCapabilities(diarization = true, timestamps = true, terms = true, voiceprint = false)

/** 引擎配置文件整体（`<dataRoot>/recordings-config.json`）。 */
final case class RecordingEngineConfig(
  engines: List[RecordingEngine],
  defaultEngineId: Option[String],
  backupEngineId: Option[String],
  voiceprintThreshold: Double,
  voiceprintMinSpeechS: Int
):
  def engine(id: String): Option[RecordingEngine] = engines.find(_.id == id)

  /** 用途角色（默认 ≠ 备用，互斥；示意 v2 画面 7）。 */
  def roleOf(id: String): RecordingEngineRole =
    if defaultEngineId.contains(id) then RecordingEngineRole.Default
    else if backupEngineId.contains(id) then RecordingEngineRole.Backup
    else RecordingEngineRole.None

  def defaultEngine: Option[RecordingEngine] = defaultEngineId.flatMap(engine)
  def backupEngine: Option[RecordingEngine] = backupEngineId.flatMap(engine)

object RecordingEngineConfig:
  val DefaultVoiceprintThreshold: Double = 0.6d
  val DefaultVoiceprintMinSpeechS: Int = 30

  val empty: RecordingEngineConfig =
    RecordingEngineConfig(Nil, None, None, DefaultVoiceprintThreshold, DefaultVoiceprintMinSpeechS)

/** 转写完成后适配器交给任务层的结果（统一形状，设计稿「统一的转写结果格式」）。 */
final case class TranscriptionOutcome(
  text: String,
  durationS: Option[Double],
  segments: List[TranscriptSegment],
  speakerProfiles: List[SpeakerProfileData],
  /** 火山远端任务号（request id）；OpenAI 兼容为 None。 */
  remoteTaskId: Option[String],
  /** 引擎原始返回（原样入库，重解析不丢真值）。 */
  raw: Json
):
  def capabilities: RecordingCapabilities = RecordingCapabilities.detect(segments, speakerProfiles)
  def truncatedText: Boolean =
    raw.hcursor.downField("truncated").as[Boolean].toOption.getOrElse(false)

/** 适配器错误：code 与契约错误码枚举一一对齐；`fallbackEligible` = 允许自动换备用引擎重跑。 */
final case class TranscribeError(
  code: String,
  message: String,
  httpStatus: Option[Int] = None,
  fallbackEligible: Boolean = false
)

object TranscribeError:
  // 契约 §3/§4/§9 错误码枚举（前端可行动语义见 api-contract.md）。
  val EngineUnreachable = "ENGINE_UNREACHABLE"     // 连不上/超时 —— 自动换备用
  val AuthFailed = "AUTH_FAILED"                  // 401/403 —— 自动换备用
  val HttpError = "HTTP_ERROR"                    // 其它非 200
  val AudioTooLong = "AUDIO_TOO_LONG"             // 413 / 超时长上限 —— 不自动换（切短后分次提交）
  val Truncated = "TRUNCATED"                     // truncated=true，文稿残缺按失败（设计稿 §6）
  val CredentialsMissing = "CREDENTIALS_MISSING"  // 凭据缺失，该引擎不可选
  val PublicUrlRequired = "PUBLIC_URL_REQUIRED"   // 火山：无公网直链
  val ServiceNotGranted = "SERVICE_NOT_GRANTED"   // 火山 45000030：控制台未开通
  val RemoteFetchTimeout = "REMOTE_FETCH_TIMEOUT" // 火山 55001010：取不到该链接
  val EngineError = "ENGINE_ERROR"                // 火山其它业务错误
  val FfmpegMissing = "FFMPEG_MISSING"            // 本机无 ffmpeg，M4A/AAC 转不了
  val UnsupportedFormat = "UNSUPPORTED_FORMAT"    // 白名单外格式
  val Cancelled = "CANCELLED"
  val Interrupted = "INTERRUPTED"                 // 进程重启打断（可重试）
