package nebflow.gateway

import cats.effect.IO
import nebflow.net.{HttpFaces, HttpPolicy, HttpProxyFace}

import java.nio.charset.StandardCharsets
import java.nio.file.Path

import scala.concurrent.duration.*

/**
 * 录音转写适配器的公共形状（批 1：OpenAI 兼容 + 火山）。出站请求一律经
 * `nebflow.net` 网络层（设计稿 §5 约束「新增的出站请求必须走 nebflow.net」），
 * 与既有听写 [[SttService]] 同款构造但**不改其任何行为**。
 *
 * 凭据：`resolvedKey` 由任务层在调用前经 [[RecordingEngineStore.resolveCredential]]
 * 解出明文指针值，只存在于本次调用的内存里；适配器不落盘、不打日志、不回传。
 */
trait RecordingTranscriber:
  def transcribe(req: TranscribeRequest): IO[Either[TranscribeError, TranscriptionOutcome]]

/** 一次转写调用的入参（音频文件火山腿不用——它只收公网直链）。 */
final case class TranscribeRequest(
  engine: RecordingEngine,
  resolvedKey: Option[String],
  audioFile: Option[Path],
  uploadName: String,
  mimeType: String,
  hotwords: List[String],
  language: Option[String],
  sourceUrl: Option[String]
)

object RecordingTranscriber:

  /**
   * 连通测试结果（契约 §3）。
   *
   *  `capabilitySource` 说明这一组能力读数从哪来：`health` = 引擎健康检查
   *  （`<base>/health` 或站点根 `/health`）给了读数；`probe` = 健康检查拿不到，
   *  改由 0.3 秒静音短音频实测。界面据此决定要不要提示「短探实测」。
   */
  final case class ProbeResult(
    capabilities: RecordingCapabilities,
    latencyMs: Long,
    detail: String,
    maxDurationS: Option[Long],
    capabilitySource: String = ProbeResult.SourceProbe
  )

  object ProbeResult:
    val SourceHealth: String = "health"
    val SourceProbe: String = "probe"

  // ── multipart 构造（OpenAI 兼容腿；SttService.transcribeViaMultipart 同法泛化）──

  final case class MultipartPart(
    name: String,
    filename: Option[String] = None,
    contentType: Option[String] = None,
    value: Either[String, Array[Byte]]
  )

  /** 纯函数：拼 multipart/form-data 字节体（单测钉形，含 hotwords 透传断言用）。 */
  def buildMultipart(boundary: String, parts: List[MultipartPart]): Array[Byte] =
    val out = new java.io.ByteArrayOutputStream()
    def write(s: String): Unit = out.write(s.getBytes(StandardCharsets.UTF_8))
    parts.foreach { p =>
      write(s"--$boundary\r\n")
      p.filename match
        case Some(fn) =>
          write(s"""Content-Disposition: form-data; name="${p.name}"; filename="$fn"\r\n""")
          write(s"Content-Type: ${p.contentType.getOrElse("application/octet-stream")}\r\n\r\n")
        case None =>
          write(s"""Content-Disposition: form-data; name="${p.name}"\r\n\r\n""")
      p.value match
        case Left(s) => write(s)
        case Right(b) => out.write(b)
      write("\r\n")
    }
    write(s"--$boundary--\r\n")
    out.toByteArray

  /** 标准出站客户端（每适配器实例一只，SttService 先例）。 */
  def freshClient(name: String, connectTimeout: scala.concurrent.duration.FiniteDuration = 10.second) =
    HttpFaces.freshClient(HttpPolicy(name, connectTimeout, HttpProxyFace.JdkDefault, version = None))
