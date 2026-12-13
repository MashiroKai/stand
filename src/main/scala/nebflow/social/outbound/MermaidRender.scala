package nebflow.social.outbound

import cats.effect.IO
import nebflow.shared.{NebflowLogger, PathUtil}
import sttp.client4.*

import java.nio.file.{Files, Path}
import java.util.Base64

import scala.concurrent.duration.*

/**
 * Mermaid → PNG 渲染腿（feishu-mermaid 批，作者令 2026-12-12）。
 *
 * ## 选型（依赖最少优先，任务书要求先核查仓内既有面）
 *
 * 仓内既有两条渲染面都不合本批：[[RichRenderer.ChromeRenderer]] 是"HTML 页面 →
 * 截图"，渲 mermaid 要先套一层 HTML 再等 Chrome（Chrome 154 在本机渲完不退出的
 * 实测见那个文件的注释）；`mmdc` 是本地依赖，本机**没有**装（`which mmdc` 空）。所以
 * 走**在线渲染**：`mermaid.ink` 的 `GET /img/<源码的 URL-safe base64>?type=png`，
 * 实测本机可达且返回真 PNG（`\x89PNG` magic，12.7 KB）。
 *
 * 依赖面：只用仓内已有的 sttp（经统一出站网络层 [[nebflow.net.HttpFaces]]）——
 * 零新增依赖、零本地二进制。
 *
 * ## 失败面（硬要求）
 *
 * 渲染器**永不抛**：任何异常 / 超时 / 非 200 / 非 PNG 内容都变成
 * `Left(原因)`。调用方（飞书桥的投递腿）据此把该块的围栏原文逐字留在正文里 ⇒
 * 降级 = 现状裸文本，绝不吞消息、绝不打断发送。
 *
 * ## 测试面
 *
 * [[Render]] 是构造注入的函数（生产 = [[live]]），离线 spec 注假实现 ⇒ 测试零网络。
 */
object MermaidRender:

  /** 渲染结果：`Right(png 绝对路径)` | `Left(机器可读的原因)`。 */
  type Render = String => IO[Either[String, os.Path]]

  /** 生产端点。`/img/` + URL-safe base64，`type=png` 要 PNG 不要默认的 JPEG。 */
  val DefaultEndpoint: String = "https://mermaid.ink"

  /** 单块渲染的墙钟预算：实测本地到 mermaid.ink 约 1–3 s，10 s 是宽裕上界。 */
  val DefaultTimeoutMillis: Long = 10000L

  /** PNG magic（`\x89PNG\r\n\x1a\n`）——"拿到 200 但其实是错误页"的判据。 */
  private val PngMagic: Array[Byte] =
    Array[Byte](0x89.toByte, 'P'.toByte, 'N'.toByte, 'G'.toByte, 0x0d, 0x0a, 0x1a, 0x0a)

  /** 小于这个字节数的"PNG"当失败（空图 / 占位图）。 */
  private val MinPngBytes: Int = 100

  private val logger = NebflowLogger.forName("nebflow.social.outbound.mermaid")

  /** 渲染器缺席（宿主/配置不允许联网时的显式载具；绝不假装画出来）。 */
  val unavailable: Render = _ => IO.pure(Left("mermaid renderer unavailable"))

  /**
   * 一次 HTTP GET 的读数缝：`Right((状态码, 响应体))` | `Left(机器可读原因)`。
   *
   * 缝出来是为了让**超时 / 非 200 / 非 PNG** 三条降级分支都能离线判（离线 spec
   * 注假 exchange，零网络）；生产实现是 [[sttpExchange]]。异常不在这里抛，一律
   * 收成 `Left`。
   */
  type Exchange = String => IO[Either[String, (Int, Array[Byte])]]

  /**
   * 生产交换：仓内 sttp，经统一出站网络层 [[nebflow.net.HttpFaces]]（零新增依赖）。
   * 任何异常（含连接失败 / DNS / TLS）都变成 `Left(原因)` —— 只有异常类别名进原因，
   * 不带 URL、不带源码、不带凭据。
   */
  def sttpExchange(timeoutMillis: Long = DefaultTimeoutMillis): Exchange = url =>
    IO.blocking {
      val request = basicRequest
        .get(uri"$url")
        .readTimeout(timeoutMillis.millis)
        .response(asByteArrayAlways)
      val resp = request.send(nebflow.net.HttpFaces.sttpSync(nebflow.net.HttpFaces.sharedToolsSync))
      Right((resp.code.code, resp.body))
    }.handleErrorWith(e => IO.pure(Left(failureReason(e))))

  /**
   * 生产渲染器。输出落在**数据根的临时面**（HC-4：绝不进仓库），与既有出站渲染
   * 产物同一个目录。`outputDir` 是 thunk：`--home` 变更后仍按当前数据根解析。
   */
  def live(
    endpoint: String = DefaultEndpoint,
    timeoutMillis: Long = DefaultTimeoutMillis,
    outputDir: () => os.Path = () => PathUtil.dataRoot / "tmp" / "outbound-render"
  ): Render =
    renderer(endpoint, sttpExchange(timeoutMillis), outputDir, timeoutMillis)

  /**
   * 渲染器本体：编译一次 exchange，逐块判 `200 + PNG magic + 字节下限`，通过才落盘。
   * 墙钟由 `.timeout` 兜底（exchange 自己不保证守时），超时也是 `Left`。
   */
  def renderer(
    endpoint: String,
    exchange: Exchange,
    outputDir: () => os.Path,
    timeoutMillis: Long = DefaultTimeoutMillis
  ): Render =
    source =>
      IO.blocking(source.trim.isEmpty)
        .flatMap { empty =>
          if empty then IO.pure(Left("empty mermaid source"))
          else
            exchange(urlFor(source, endpoint))
              .timeout(timeoutMillis.millis)
              .map {
                case Left(reason) =>
                  logger.warnSync(s"mermaid render: $reason")
                  Left(reason)
                case Right((code, bytes)) =>
                  if code != 200 then
                    logger.warnSync(s"mermaid render: HTTP $code from ${endpoint.stripSuffix("/")}")
                    Left(s"mermaid render HTTP $code")
                  else if bytes.length < MinPngBytes || !startsWithPng(bytes) then
                    logger.warnSync(s"mermaid render: response is not a PNG (${bytes.length} bytes)")
                    Left("mermaid render returned no PNG")
                  else
                    Right(write(bytes, outputDir() / s"mermaid-${java.util.UUID.randomUUID().toString.take(12)}.png"))
              }
        }
        .handleErrorWith(e => IO.pure(Left(failureReason(e))))

  /**
   * mermaid.ink 的路径形状：`/img/<base64url(源码)>?type=png`。
   *
   * 🔴 必须是 **URL-safe** base64（`+`→`-`、`/`→`_`、去 `=`）：标准 base64 里的
   * `/` 会被当成路径分隔符，源码一长就 404。实测 URL-safe 形态返回 200 + PNG。
   */
  def encode(source: String): String =
    Base64.getUrlEncoder.withoutPadding.encodeToString(source.getBytes("UTF-8"))

  /** 请求 URL（独立出来便于离线判据断言编码与参数）。 */
  def urlFor(source: String, endpoint: String = DefaultEndpoint): String =
    s"${endpoint.stripSuffix("/")}/img/${encode(source)}?type=png"

  private def startsWithPng(bytes: Array[Byte]): Boolean =
    bytes.length >= PngMagic.length && PngMagic.indices.forall(i => bytes(i) == PngMagic(i))

  /**
   * 产物落盘：只建**父目录**（对产物路径本身 createDirectories 会在 PNG 的位置
   * 造出一个目录，之后写入必然失败——既有出站渲染腿踩过的同一个坑）。
   */
  private def write(bytes: Array[Byte], out: os.Path): os.Path =
    val parent: Path = out.toNIO.getParent
    if parent != null then Files.createDirectories(parent)
    Files.write(out.toNIO, bytes)
    out

  /** 机器可读的失败原因：只写异常类别（不带 URL、不带源码、不带任何凭据）。 */
  private def failureReason(e: Throwable): String =
    e match
      case _: java.util.concurrent.TimeoutException => "mermaid render timed out"
      case other => s"mermaid render failed (${other.getClass.getSimpleName})"

end MermaidRender
