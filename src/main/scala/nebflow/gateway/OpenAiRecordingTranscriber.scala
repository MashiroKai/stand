package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.shared.NebflowLogger

import java.net.URI
import java.net.http.{HttpRequest, HttpResponse}
import java.nio.file.Files
import java.util.UUID

import scala.concurrent.duration.*

/**
 * OpenAI 兼容转写适配器（Kai 自托管走这一条，设计稿 §5「引擎」）：
 * `POST <endpoint>`，multipart `file` + `model?` + `response_format=verbose_json`
 * + `hotwords?`（逗号分隔术语表）+ `language?`。返回体解析出 `text` / `duration` /
 * `segments[{start,end,text,speaker}]` / 可选 `truncated` / 可选
 * `speaker_profiles[{speaker,speech_s,embedding,embedding_model}]`。
 *
 * 协议约定（Kai 服务）：超时长上限返回 413 ⇒ `AUDIO_TOO_LONG`（不自动重试换引擎，
 * 设计稿 §6）；`truncated=true` ⇒ `TRUNCATED` 按失败处理。
 */
object OpenAiRecordingTranscriber:

  private val logger = NebflowLogger.forName("nebflow.recording.openai")

  val DefaultBoundary: String = "----nebflow-recording-"

  /**
   * 纯函数：请求部件（含 hotwords 透传形态——逗号拼接，协议上限 500 个，
   * 设计稿「热词」节）。单测钉形。
   */
  def buildParts(req: TranscribeRequest, audioBytes: Array[Byte]): List[RecordingTranscriber.MultipartPart] =
    val filePart = RecordingTranscriber.MultipartPart(
      name = "file",
      filename = Some(req.uploadName),
      contentType = Some(req.mimeType),
      value = Right(audioBytes)
    )
    val modelPart = req.engine.model.filter(_.trim.nonEmpty).map { m =>
      RecordingTranscriber.MultipartPart("model", value = Left(m.trim))
    }
    val formatPart = Some(RecordingTranscriber.MultipartPart("response_format", value = Left("verbose_json")))
    val hotwordsPart =
      if req.hotwords.isEmpty then None
      else
        Some(
          RecordingTranscriber.MultipartPart("hotwords", value = Left(req.hotwords.take(500).mkString(",")))
        )
    val languagePart = req.language.filter(_.trim.nonEmpty).map { l =>
      RecordingTranscriber.MultipartPart("language", value = Left(l.trim))
    }
    List(Some(filePart), modelPart, formatPart, hotwordsPart, languagePart).flatten

  /**
   * 纯函数：verbose_json 返回体 ⇒ 统一结果。容忍三类服务端形态：
   * (a) 标准 verbose_json；(b) 带 speaker_profiles 扩展（声纹开）；(c) 纯文本
   * （非 JSON 体或无 segments）⇒ 全部说话人为 None（设计稿：不允许编造）。
   */
  def parseVerboseJson(body: String): Either[TranscribeError, TranscriptionOutcome] =
    val trimmed = Option(body).getOrElse("").trim
    if trimmed.isEmpty then Left(TranscribeError(TranscribeError.EngineError, "empty response body from engine"))
    else
      parse(trimmed) match
        case Right(json) =>
          val c = json.hcursor
          val segments =
            c.downField("segments").as[List[Json]].toOption.getOrElse(Nil).flatMap(TranscriptSegment.parse)
          val profiles =
            c.downField("speaker_profiles").as[List[Json]].toOption.getOrElse(Nil).flatMap(SpeakerProfileData.parse)
          val text = c.downField("text").as[String].toOption.map(_.trim).filter(_.nonEmpty).getOrElse {
            segments.map(_.text).mkString(" ").trim
          }
          val duration =
            c.downField("duration").as[Json].toOption.flatMap(_.asNumber).map(n => Option(n.toDouble)).flatten
          Right(
            TranscriptionOutcome(
              text = text,
              durationS = duration,
              segments = segments,
              speakerProfiles = profiles,
              remoteTaskId = None,
              raw = json
            )
          )
        case Left(_) =>
          // 纯文本返回（设计稿 §6「引擎只返回纯文本：全部标为未知说话人」）。
          Right(
            TranscriptionOutcome(
              text = trimmed,
              durationS = None,
              segments = List(TranscriptSegment(None, None, None, trimmed)),
              speakerProfiles = Nil,
              remoteTaskId = None,
              raw = Json.obj("text" -> trimmed.asJson)
            )
          )

  /** 非 200 ⇒ 错误映射（契约 §3 错误码枚举）。 */
  def mapHttpError(status: Int, body: String): TranscribeError =
    status match
      case 401 | 403 =>
        TranscribeError(
          TranscribeError.AuthFailed,
          s"engine rejected credentials (HTTP $status)",
          Some(status),
          fallbackEligible = true
        )
      case 413 =>
        TranscribeError(
          TranscribeError.AudioTooLong,
          "audio exceeds engine duration limit (HTTP 413); cut the recording shorter",
          Some(status)
        )
      case other =>
        val snippet = Option(body).getOrElse("").take(200)
        TranscribeError(TranscribeError.HttpError, s"engine HTTP $other: $snippet", Some(other))

  /** 端点 ⇒ 健康检查基址：去掉尾段 `/audio/transcriptions`（或 `/transcriptions`）。 */
  def healthBaseOf(endpoint: String): Option[String] =
    val trimmed = Option(endpoint).getOrElse("").trim.stripSuffix("/")
    if trimmed.isEmpty then None
    else
      val withoutFile = trimmed.stripSuffix("/audio/transcriptions").stripSuffix("/transcriptions").stripSuffix("/")
      if withoutFile.isEmpty then None else Some(withoutFile)

  /**
   * 端点 ⇒ 站点根（scheme://host:port）：健康检查的第二落点。
   *
   *  自建 OpenAI 兼容服务常把 `/health` 开在站点根、把转写开在 `/v1` 下
   *  （Kai 的 MOSS 服务即如此：`/health` 200、`/v1/health` 404）。只试
   *  `<base>/health` 会让这类引擎退化到短音频实测，能力读数因此失真。
   */
  def originOf(endpoint: String): Option[String] =
    val trimmed = Option(endpoint).getOrElse("").trim
    if trimmed.isEmpty then None
    else
      try
        val uri = URI.create(trimmed)
        (Option(uri.getScheme), Option(uri.getRawAuthority)) match
          case (Some(scheme), Some(authority)) if authority.nonEmpty => Some(s"$scheme://$authority")
          case _ => None
      catch case _: IllegalArgumentException => None

  /** 健康检查落点序列：`<base>/health` 在前，站点根 `/health` 兜底（去重）。 */
  def healthUrlsOf(endpoint: String): List[String] =
    healthBaseOf(endpoint) match
      case None => Nil
      case Some(base) =>
        val primary = s"$base/health"
        val origin = originOf(endpoint).map(o => s"$o/health").filter(_ != primary)
        primary :: origin.toList

  /** Kai 服务 /health 读数里与能力判定相关的字段。 */
  final case class HealthReadout(
    ok: Boolean,
    voiceprintModel: Option[String],
    maxDurationS: Option[Long]
  )

  def parseHealth(body: String): Option[HealthReadout] =
    parse(Option(body).getOrElse("").trim).toOption.map { json =>
      val c = json.hcursor
      val status = c.downField("status").as[String].toOption.getOrElse("")
      val vp = c.downField("voiceprint_model").as[Json].toOption.flatMap(j => j.asString.map(_.trim).filter(_.nonEmpty))
      val maxDur = c.downField("max_duration_s").as[Long].toOption
      HealthReadout(ok = status.equalsIgnoreCase("ok"), voiceprintModel = vp, maxDurationS = maxDur)
    }

end OpenAiRecordingTranscriber

/**
 * 可发起出站调用的 OpenAI 兼容适配器实例（每任务一只，超时按引擎配置）。
 * 探测腿（`probeHealth`）用于「测试连通」：先 `GET <base>/health`（查不到不算
 * 失败），不可达/无信号时发一次 0.3 秒静音短音频实测（设计稿 §5 健康检查口径）。
 */
final class OpenAiRecordingTranscriber(timeoutS: Int = 3600):

  import OpenAiRecordingTranscriber.*

  private val client = RecordingTranscriber.freshClient("recording-openai-outbound")

  private def requestTimeout: java.time.Duration = java.time.Duration.ofSeconds(timeoutS.toLong.max(30L))

  def transcribe(req: TranscribeRequest): IO[Either[TranscribeError, TranscriptionOutcome]] =
    IO.blocking(Files.readAllBytes(req.audioFile.get)).attempt.flatMap {
      case Left(e) =>
        IO.pure(Left(TranscribeError(TranscribeError.EngineError, s"audio file unreadable: ${e.getMessage}")))
      case Right(audioBytes) =>
        val boundary = DefaultBoundary + UUID.randomUUID().toString.take(8)
        val body = RecordingTranscriber.buildMultipart(boundary, buildParts(req, audioBytes))
        val builder = HttpRequest
          .newBuilder()
          .uri(URI.create(req.engine.endpoint.get.trim))
          .header("Content-Type", s"multipart/form-data; boundary=$boundary")
          .POST(HttpRequest.BodyPublishers.ofByteArray(body))
          .timeout(requestTimeout)
        req.resolvedKey.foreach(k => builder.header("Authorization", s"Bearer $k"))
        IO.blocking(client.send(builder.build(), HttpResponse.BodyHandlers.ofString())).attempt.map {
          case Left(e) =>
            Left(
              TranscribeError(
                TranscribeError.EngineUnreachable,
                s"engine unreachable: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}",
                fallbackEligible = true
              )
            )
          case Right(response) if response.statusCode() != 200 =>
            logger.warnSync(s"openai transcribe HTTP ${response.statusCode()}: ${response.body().take(200)}")
            Left(mapHttpError(response.statusCode(), response.body()))
          case Right(response) =>
            parseVerboseJson(response.body()) match
              case Right(outcome) if outcome.truncatedText =>
                // 设计稿 §6：truncated=true ⇒ 文稿残缺按失败处理，报告录音时长。
                Left(
                  TranscribeError(
                    TranscribeError.Truncated,
                    s"engine hit the generation limit and truncated the transcript " +
                      s"(durationS=${outcome.durationS.map(_.toInt).getOrElse(-1)})"
                  )
                )
              case other => other
        }
    }

  /**
   * 连通测试（契约 §3）。返回 `(能力, 原始读数)`；全失败 ⇒ Left
   * （ENGINE_UNREACHABLE / AUTH_FAILED / HTTP_ERROR）。
   *
   * 健康读数按 `healthUrlsOf` 逐个落点试（`<base>/health` → `<origin>/health`），
   * 任一处拿到 JSON 读数即用它定能力来源（`capabilitySource = "health"`）；
   * 全部拿不到才走 0.3 秒静音短探（来源 = `"probe"`）。
   */
  def probeHealth(req: TranscribeRequest): IO[Either[TranscribeError, RecordingTranscriber.ProbeResult]] =
    val started = System.currentTimeMillis()
    val urls = OpenAiRecordingTranscriber.healthUrlsOf(req.engine.endpoint.getOrElse(""))
    if urls.isEmpty then IO.pure(Left(TranscribeError(TranscribeError.EngineError, "engine endpoint missing")))
    else
      def loop(rest: List[String]): IO[Either[TranscribeError, Option[HealthReadout]]] =
        rest match
          case Nil => IO.pure(Right(None))
          case url :: tail =>
            fetchHealth(url).flatMap {
              case Left(err) => IO.pure(Left(err))
              case Right(Some(h)) => IO.pure(Right(Some(h)))
              case Right(None) => loop(tail)
            }
      loop(urls).flatMap {
        case Left(err) => IO.pure(Left(err))
        case Right(Some(h)) =>
          // 健康读数在手就不再发短音频探测（作者裁定 2026-12-15：两处 health 都
          // 拿不到读数才走短探）——表里给的是「能力来源 = health」。分说话人/时间戳
          // 这两项 /health 不报，用该引擎的协议默认能力（示意 v2 的默认能力表）；
          // 声纹与时长上限以健康读数为准。
          IO.pure(
            Right(
              RecordingTranscriber.ProbeResult(
                capabilities = req.engine.defaultCapabilities.copy(voiceprint = h.voiceprintModel.isDefined),
                latencyMs = System.currentTimeMillis() - started,
                detail = s"health ok; voiceprint_model=${h.voiceprintModel.getOrElse("-")}",
                maxDurationS = h.maxDurationS.orElse(req.engine.maxDurationS),
                capabilitySource = RecordingTranscriber.ProbeResult.SourceHealth
              )
            )
          )
        case Right(None) =>
          // 两处 health 都没有读数（404/5xx/连不上）⇒ 短音频实测裁决。
          shortAudioProbe(req)
      }

  /** 单个健康落点：200 + 可解析 ⇒ 读数；401/403 ⇒ 认证错；其余 ⇒ 该落点无读数。 */
  private def fetchHealth(url: String): IO[Either[TranscribeError, Option[HealthReadout]]] =
    val healthReq = HttpRequest
      .newBuilder()
      .uri(URI.create(url))
      .timeout(java.time.Duration.ofSeconds(8))
      .GET()
      .build()
    IO.blocking(client.send(healthReq, HttpResponse.BodyHandlers.ofString())).attempt.map {
      case Right(resp) if resp.statusCode() == 200 => Right(parseHealth(resp.body()))
      case Right(resp) if resp.statusCode() == 401 || resp.statusCode() == 403 =>
        Left(mapHttpError(resp.statusCode(), resp.body()))
      case Right(resp) =>
        logger.debugSync(s"health $url HTTP ${resp.statusCode()}（不算失败，试下一个落点）")
        Right(None)
      case Left(e) =>
        logger.debugSync(s"health $url 不可达: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}")
        Right(None)
    }

  /** 0.3 秒静音短音频实测：真实能力（分说话人/时间戳/声纹）以它为准。 */
  def shortAudioProbe(req: TranscribeRequest): IO[Either[TranscribeError, RecordingTranscriber.ProbeResult]] =
    val started = System.currentTimeMillis()
    val wav = AudioTranscode.silenceWav(0.3)
    val probeReq = req.copy(
      audioFile = None,
      uploadName = "probe.wav",
      mimeType = "audio/wav",
      hotwords = Nil
    )
    val boundary = DefaultBoundary + UUID.randomUUID().toString.take(8)
    val body = RecordingTranscriber.buildMultipart(boundary, buildParts(probeReq, wav))
    val builder = HttpRequest
      .newBuilder()
      .uri(URI.create(req.engine.endpoint.get.trim))
      .header("Content-Type", s"multipart/form-data; boundary=$boundary")
      .POST(HttpRequest.BodyPublishers.ofByteArray(body))
      .timeout(java.time.Duration.ofSeconds(30))
    req.resolvedKey.foreach(k => builder.header("Authorization", s"Bearer $k"))
    IO.blocking(client.send(builder.build(), HttpResponse.BodyHandlers.ofString())).attempt.map {
      case Left(e) =>
        Left(
          TranscribeError(
            TranscribeError.EngineUnreachable,
            s"engine unreachable: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}",
            fallbackEligible = true
          )
        )
      case Right(resp) if resp.statusCode() != 200 => Left(mapHttpError(resp.statusCode(), resp.body()))
      case Right(resp) =>
        parseVerboseJson(resp.body()) match
          case Right(outcome) =>
            // 0.3 秒静音短探测不出分说话人 / 时间戳 / 声纹（没有语音、没有说话人、
            // 没有向量）：这三项不覆盖引擎的协议默认能力（审计 G1 裁定「测不出的
            // 项不覆盖默认值」）；短探只采信它能真正读到的项（terms = 两条批 1
            // 协议都自带）。真实能力仍由每次转写结果的 RecordingCapabilities.detect
            // 按实际输出判定，不受此表影响。
            val measured = outcome.capabilities
            val caps = req.engine.defaultCapabilities.copy(terms = measured.terms)
            Right(
              RecordingTranscriber.ProbeResult(
                capabilities = caps,
                latencyMs = System.currentTimeMillis() - started,
                detail = "probed with short audio (diarization/timestamps/voiceprint not measurable by short probe; protocol defaults kept)",
                maxDurationS = None,
                capabilitySource = RecordingTranscriber.ProbeResult.SourceProbe
              )
            )
          case Left(err) => Left(err)
    }

end OpenAiRecordingTranscriber
