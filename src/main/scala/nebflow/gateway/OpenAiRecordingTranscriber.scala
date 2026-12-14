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
   */
  def probeHealth(req: TranscribeRequest): IO[Either[TranscribeError, RecordingTranscriber.ProbeResult]] =
    val started = System.currentTimeMillis()
    OpenAiRecordingTranscriber.healthBaseOf(req.engine.endpoint.getOrElse("")) match
      case None =>
        IO.pure(Left(TranscribeError(TranscribeError.EngineError, "engine endpoint missing")))
      case Some(base) =>
        val healthReq = HttpRequest
          .newBuilder()
          .uri(URI.create(s"$base/health"))
          .timeout(java.time.Duration.ofSeconds(8))
          .GET()
          .build()
        IO.blocking(client.send(healthReq, HttpResponse.BodyHandlers.ofString())).attempt.flatMap {
          case Right(resp) if resp.statusCode() == 200 =>
            parseHealth(resp.body()) match
              case Some(h) =>
                // /health 只给声纹信号；分说话人/时间戳发短音频实测补齐。
                shortAudioProbe(req).map {
                  case Right(probe) =>
                    Right(
                      RecordingTranscriber.ProbeResult(
                        capabilities = probe.capabilities.copy(voiceprint = h.voiceprintModel.isDefined),
                        latencyMs = System.currentTimeMillis() - started,
                        detail = s"health ok; voiceprint_model=${h.voiceprintModel.getOrElse("-")}",
                        maxDurationS = h.maxDurationS.orElse(probe.maxDurationS)
                      )
                    )
                  case Left(err) if err.code == TranscribeError.EngineUnreachable =>
                    // health 通但转写腿连不上：矛盾态，如实报转写腿错误。
                    Left(err)
                  case Left(err) => Left(err)
                }
              case None =>
                // health 200 但不是 JSON：不判失败，走短音频实测。
                shortAudioProbe(req)
          case Right(resp) if resp.statusCode() == 401 || resp.statusCode() == 403 =>
            IO.pure(Left(mapHttpError(resp.statusCode(), resp.body())))
          case Right(_) =>
            // health 404/5xx 都不算失败——直接短音频实测（设计稿口径）。
            shortAudioProbe(req)
          case Left(_) =>
            // health 连不上（Kai 没开机）⇒ 短音频实测裁决（那时才会报 UNREACHABLE）。
            shortAudioProbe(req)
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
            Right(
              RecordingTranscriber.ProbeResult(
                capabilities = outcome.capabilities,
                latencyMs = System.currentTimeMillis() - started,
                detail = "probed with short audio",
                maxDurationS = None
              )
            )
          case Left(err) => Left(err)
    }

end OpenAiRecordingTranscriber
