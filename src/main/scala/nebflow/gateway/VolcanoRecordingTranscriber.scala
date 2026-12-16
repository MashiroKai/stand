package nebflow.gateway

import cats.effect.IO
import io.circe.parser.parse
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.shared.NebflowLogger

import java.net.URI
import java.net.http.{HttpRequest, HttpResponse}
import java.util.UUID

/**
 * 火山引擎录音文件识别适配器（豆包 2.0 大模型，标准版 submit+query，带说话人
 * 分离）。协议以 2026-12-14 实测脚本（stand-bench `run_volc.py` std 模式）为
 * 权威形状：
 *
 *  - 提交：`POST {base}/submit`，header `X-Api-App-Key`+`X-Api-Access-Key`
 *    （老控制台 AppID|Token 形态）或 `X-Api-Key`（新控制台），再加
 *    `X-Api-Resource-Id: volc.seedasr.auc` 与 `X-Api-Request-Id: <rid>`。
 *  - body：`{"user":{"uid":...},"audio":{"url":<公网直链>,"format":<ext>},
 *    "request":{"model_name":"bigmodel","enable_punc":true,"enable_speaker_info":
 *    true,"show_utterances":true,"ssd_version":200|"300"[,"corpus":{"context":…}]}}`。
 *    **只收公网链接**（设计稿：标准版必须对象存储/直链；无链接 ⇒
 *    `PUBLIC_URL_REQUIRED`）。
 *  - 轮询：`POST {base}/query`，body `{}`，**同一个 `X-Api-Request-Id`**；
 *    状态看响应头 `X-Api-Status-Code`：`20000000` 完成、`20000001/20000002`
 *    处理中（继续轮）；`45000030` 服务未开通（Key 有效，项目未开通——不能当
 *    Key 错，设计稿 §6）；`55001010` 远端取流超时（火山取不到该链接/境外地址）。
 *  - 结果体：`result.text`、`result.utterances[{start_time,end_time,text,
 *    additions.speaker|speaker_id}]`（毫秒）、`audio_info.duration`（毫秒）。
 *
 * 批 1 只做标准版；极速版（`auc_turbo` 直传 base64，无需公网链接）留契约扩展位。
 */
object VolcanoRecordingTranscriber:

  private val logger = NebflowLogger.forName("nebflow.recording.volcano")

  val DefaultBase: String = "https://openspeech.bytedance.com/api/v3/auc/bigmodel"
  val ResourceId: String = "volc.seedasr.auc"

  val CodeDone: String = "20000000"
  val ProcessingCodes: Set[String] = Set("20000001", "20000002")
  val CodeServiceNotGranted: String = "45000030"
  val CodeRemoteFetchTimeout: String = "55001010"

  def baseOf(engine: RecordingEngine): String =
    engine.endpoint.map(_.trim.stripSuffix("/")).filter(_.nonEmpty).getOrElse(DefaultBase)

  /** 新任务号（request id）；持久进录音记录，重启后凭它续轮（设计稿「后台任务」）。 */
  def newRequestId(): String = UUID.randomUUID().toString

  def authHeaders(engine: RecordingEngine, resolvedToken: Option[String], rid: String): Map[String, String] =
    val base = scala.collection.mutable.LinkedHashMap[String, String](
      "X-Api-Resource-Id" -> ResourceId,
      "X-Api-Request-Id" -> rid
    )
    engine.appId.filter(_.trim.nonEmpty).foreach(app => base("X-Api-App-Key") = app.trim)
    resolvedToken.filter(_.trim.nonEmpty).foreach { t =>
      if engine.appId.exists(_.trim.nonEmpty) then base("X-Api-Access-Key") = t.trim
      else base("X-Api-Key") = t.trim
    }
    base.toMap

  /** 纯函数：submit 请求体（单测钉形：ssd_version=200 对话版默认）。 */
  def buildSubmitBody(req: TranscribeRequest): Json =
    val audio = Json.obj(
      "url" -> req.sourceUrl.getOrElse("").asJson,
      "format" -> extOf(req.uploadName).asJson
    )
    val requestFields = List(
      "model_name" -> "bigmodel".asJson,
      "enable_itn" -> false.asJson,
      "enable_punc" -> true.asJson,
      "enable_ddc" -> false.asJson,
      "enable_speaker_info" -> true.asJson,
      "show_utterances" -> true.asJson,
      "ssd_version" -> req.engine.ssdVersion.asJson
    ) ++ (if req.hotwords.isEmpty then Nil
          else List("corpus" -> Json.obj("context" -> req.hotwords.take(5000).mkString("\n").asJson)))
    Json.obj(
      "user" -> Json.obj("uid" -> "stand".asJson),
      "audio" -> audio,
      "request" -> Json.fromJsonObject(JsonObject.fromIterable(requestFields))
    )

  def extOf(name: String): String =
    val n = Option(name).getOrElse("")
    val dot = n.lastIndexOf('.')
    if dot >= 0 && dot < n.length - 1 then n.substring(dot + 1).toLowerCase.take(16) else "mp3"

  /** 状态头 ⇒ 错误映射（契约 §9.2）。 */
  def mapStatusError(code: String, message: String, httpStatus: Int): TranscribeError =
    code match
      case CodeServiceNotGranted =>
        TranscribeError(
          TranscribeError.ServiceNotGranted,
          "volcano key is valid but the project has not enabled this service (45000030); " +
            "enable it in the Doubao voice console",
          Some(httpStatus)
        )
      case CodeRemoteFetchTimeout =>
        TranscribeError(
          TranscribeError.RemoteFetchTimeout,
          s"volcano could not fetch the audio URL (55001010): $message",
          Some(httpStatus)
        )
      case _ =>
        TranscribeError(TranscribeError.EngineError, s"volcano status $code: $message", Some(httpStatus))

  /** 轮询一步的三态结果。 */
  sealed trait QueryStep
  case object Pending extends QueryStep
  final case class Done(outcome: TranscriptionOutcome) extends QueryStep
  final case class Failed(error: TranscribeError) extends QueryStep

  /** 纯函数：query 返回体 ⇒ 统一结果（毫秒 ⇒ 秒；说话人标签按首次出现归一 S01…）。 */
  def parseResult(body: String, rid: String): Either[TranscribeError, TranscriptionOutcome] =
    parse(Option(body).getOrElse("").trim) match
      case Left(_) =>
        Left(TranscribeError(TranscribeError.EngineError, "volcano query returned non-JSON body"))
      case Right(json) =>
        val c = json.hcursor
        val result = c.downField("result")
        val text = result.downField("text").as[String].toOption.getOrElse("")
        val utterances = result.downField("utterances").as[List[Json]].toOption.getOrElse(Nil)
        // 说话人编号按首次出现顺序归一为 S01、S02…（自托管引擎/OpenAI 腿同形状）。
        var order: List[String] = Nil
        val segments = utterances.flatMap { u =>
          val uc = u.hcursor
          val rawSpk = uc
            .downField("additions")
            .downField("speaker")
            .as[String]
            .toOption
            .orElse(uc.downField("speaker_id").as[String].toOption)
            .orElse(uc.downField("speaker").as[String].toOption)
            .map(_.trim)
            .filter(_.nonEmpty)
          val text0 = uc.downField("text").as[String].toOption.getOrElse("")
          def num(name: String): Option[Double] =
            uc.downField(name).as[Json].toOption.flatMap(_.asNumber).flatMap(n => Option(n.toDouble)).map(_ / 1000.0)
          rawSpk.foreach { spk => if !order.contains(spk) then order = order :+ spk }
          val norm = rawSpk.map(spk => s"S%02d".format(order.indexOf(spk) + 1))
          Some(TranscriptSegment(num("start_time"), num("end_time"), norm, text0))
        }
        val duration = c
          .downField("audio_info")
          .downField("duration")
          .as[Json]
          .toOption
          .flatMap(_.asNumber)
          .flatMap(n => Option(n.toDouble))
          .map(_ / 1000.0)
        Right(
          TranscriptionOutcome(
            text = text,
            durationS = duration,
            segments = segments,
            speakerProfiles = Nil, // 火山不返回声纹向量：自动认人降级关闭（有则用无则降级）
            remoteTaskId = Some(rid),
            raw = json
          )
        )

end VolcanoRecordingTranscriber

/** 火山适配器实例（submit + query 两步；轮询节奏由任务层控制）。 */
final class VolcanoRecordingTranscriber:

  import VolcanoRecordingTranscriber.*

  private val client = RecordingTranscriber.freshClient("recording-volcano-outbound")

  private def post(url: String, headers: Map[String, String], body: String): HttpRequest =
    val b = HttpRequest
      .newBuilder()
      .uri(URI.create(url))
      .POST(HttpRequest.BodyPublishers.ofString(body, java.nio.charset.StandardCharsets.UTF_8))
      .timeout(java.time.Duration.ofSeconds(120))
    headers.foreach { case (k, v) => b.header(k, v) }
    b.build()

  final case class StatusResponse(statusCode: Int, apiStatus: String, apiMessage: String, body: String)

  private def send(req: HttpRequest): IO[Either[TranscribeError, StatusResponse]] =
    IO.blocking(client.send(req, HttpResponse.BodyHandlers.ofString())).attempt.map {
      case Left(e) =>
        Left(
          TranscribeError(
            TranscribeError.EngineUnreachable,
            s"volcano unreachable: ${Option(e.getMessage).getOrElse(e.getClass.getSimpleName)}",
            fallbackEligible = true
          )
        )
      case Right(resp) =>
        val apiStatus = Option(resp.headers().firstValue("X-Api-Status-Code").orElse(null)).map(_.trim).getOrElse("")
        val apiMessage = Option(resp.headers().firstValue("X-Api-Message").orElse(null)).getOrElse("")
        Right(StatusResponse(resp.statusCode(), apiStatus, apiMessage, resp.body()))
    }

  private def classify(resp: StatusResponse): Either[TranscribeError, Unit] =
    val s = resp.statusCode
    val api = Option(resp.apiStatus).getOrElse("").trim
    if s == 401 || s == 403 then
      Left(
        TranscribeError(
          TranscribeError.AuthFailed,
          s"volcano rejected credentials (HTTP $s)",
          Some(s),
          fallbackEligible = true
        )
      )
    else if api == CodeServiceNotGranted then Left(mapStatusError(api, resp.apiMessage, s))
    else if api == CodeRemoteFetchTimeout then Left(mapStatusError(api, resp.apiMessage, s))
    else if s >= 200 && s < 300 && (api.isEmpty || api == CodeDone || ProcessingCodes.contains(api)) then Right(())
    else Left(mapStatusError(if api.isEmpty then s"HTTP$s" else api, resp.apiMessage, s))

  /** 提交任务；成功返回 rid（任务层持久化）。 */
  def submit(req: TranscribeRequest, rid: String): IO[Either[TranscribeError, String]] =
    req.sourceUrl.map(_.trim).filter(_.nonEmpty) match
      case None =>
        // 设计稿 §6：标准版只收公网链接；入参无公网链接 ⇒ 清晰错误码。
        IO.pure(
          Left(
            TranscribeError(
              TranscribeError.PublicUrlRequired,
              "volcano standard mode requires a publicly reachable audio URL; " +
                "host the recording (e.g. an object store) or pick another engine"
            )
          )
        )
      case Some(_) =>
        val headers = authHeaders(req.engine, req.resolvedKey, rid) +
          ("Content-Type" -> "application/json")
        send(post(s"${baseOf(req.engine)}/submit", headers, buildSubmitBody(req).noSpaces)).map {
          case Left(err) => Left(err)
          case Right(resp) =>
            classify(resp).map(_ => rid)
        }

  /** 轮询一步：Done / Pending / Failed。 */
  def query(
    engine: RecordingEngine,
    resolvedToken: Option[String],
    rid: String
  ): IO[VolcanoRecordingTranscriber.QueryStep] =
    val headers = authHeaders(engine, resolvedToken, rid) + ("Content-Type" -> "application/json")
    send(post(s"${baseOf(engine)}/query", headers, "{}")).map {
      case Left(err) => VolcanoRecordingTranscriber.Failed(err)
      case Right(resp) =>
        val api = Option(resp.apiStatus).getOrElse("").trim
        if resp.statusCode == 401 || resp.statusCode == 403 then
          VolcanoRecordingTranscriber.Failed(
            TranscribeError(
              TranscribeError.AuthFailed,
              s"volcano rejected credentials (HTTP ${resp.statusCode})",
              Some(resp.statusCode),
              fallbackEligible = true
            )
          )
        else if api == CodeDone then
          parseResult(resp.body, rid) match
            case Right(outcome) =>
              if outcome.truncatedText then
                VolcanoRecordingTranscriber.Failed(
                  TranscribeError(TranscribeError.Truncated, "volcano result flagged truncated")
                )
              else VolcanoRecordingTranscriber.Done(outcome)
            case Left(err) => VolcanoRecordingTranscriber.Failed(err)
        else if ProcessingCodes.contains(api) then VolcanoRecordingTranscriber.Pending
        else
          classify(resp) match
            case Right(_) => VolcanoRecordingTranscriber.Pending // 2xx 但无结果体：继续轮
            case Left(err) => VolcanoRecordingTranscriber.Failed(err)
    }

end VolcanoRecordingTranscriber
