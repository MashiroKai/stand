package nebflow.net

import nebflow.shared.{Defaults, DirectProxyFallback}

import java.io.ByteArrayOutputStream
import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.nio.charset.StandardCharsets
import java.time.Duration

import scala.concurrent.duration.*
import scala.util.control.NonFatal

/** 短超时 GET 的预算与上限（B2 模型目录按需刷新用）。 */
final case class FetchConfig(timeoutMs: Long, channel: String, maxBytes: Long = 32L * 1024 * 1024)

/** 一次成功 GET 的结果（`leg` = direct | proxy，供调用方打一行结果日志）。 */
final case class FetchOk(body: String, leg: String, bytes: Int, elapsedMs: Long)

/** 出站失败分类（仅日志 / 内部用，不进 UI）。 */
sealed trait FetchError:
  def stage: String
  def leg: String

object FetchError:

  final case class InvalidUrl(reason: String) extends FetchError:
    def stage: String = "invalid-url"
    def leg: String = "-"

  final case class Transport(cause: Throwable, leg: String) extends FetchError:
    def stage: String = s"transport:${cause.getClass.getSimpleName}"

  final case class HttpStatus(code: Int, leg: String) extends FetchError:
    def stage: String = s"http-status:$code"

  final case class BodyTooLarge(limit: Long, leg: String) extends FetchError:
    def stage: String = "body-too-large"

  final case class BodyEmpty(leg: String) extends FetchError:
    def stage: String = "body-empty"

/** 一次传输的原始响应（默认传输已按 maxBytes 有界读取；测试注入桩）。 */
final case class RawResponse(status: Int, body: Array[Byte])

/** 可注入的 HTTP 传输面（spec 注入假实现，不触碰真网）。 */
trait HttpTransport:
  def send(policy: HttpPolicy, request: HttpRequest, maxBytes: Long): RawResponse

/**
 * 统一出站网络层内的短超时 GET（provider-model-autofill 批 B2，models.dev 目录刷新）。
 *
 * 口径（方案 v2 §9.6）：
 *   - 只在 `nebflow/net/` 内构造 JDK client（`HttpFaces.httpClient(policy)`），
 *     `check-outbound-net --strict-empty` 零豁免；
 *   - 直连优先（`HttpProxyFace.Bypass`）；直连**连接类失败**且系统代理可用才在同一次
 *     调用内走代理腿一次（两腿共享总预算 `timeoutMs`，直连腿 ≤ 一半）；
 *   - `DirectProxyFallback` 记账：回退激活期代理优先，成功即退出回退；
 *   - HTTP 非 2xx 归 `http-status`（已连上服务器，不重试代理）；
 *   - 响应体有界读取（`maxBytes`）；空体 / 非法 URL / 传输异常全部返回 `Left`，绝不抛出；
 *   - 代理端点只含 host/port，日志里只出现 `direct` / `proxy` 词，零凭据。
 */
object FallbackHttpGet:

  private val logger = nebflow.shared.NebflowLogger.forName("stand.net")

  /** 单次响应体超限（默认传输提前中止读取）。 */
  final class BodyTooLargeException(val limit: Long) extends RuntimeException(s"response body exceeded $limit bytes")

  object DefaultTransport extends HttpTransport:

    def send(policy: HttpPolicy, request: HttpRequest, maxBytes: Long): RawResponse =
      val client = HttpFaces.httpClient(policy)
      val response = client.send(request, HttpResponse.BodyHandlers.ofInputStream())
      val in = response.body()
      try
        val out = new ByteArrayOutputStream()
        val buf = new Array[Byte](8192)
        var total = 0L
        var n = in.read(buf)
        while n >= 0 do
          total += n
          if total > maxBytes then throw new BodyTooLargeException(maxBytes)
          out.write(buf, 0, n)
          n = in.read(buf)
        RawResponse(response.statusCode(), out.toByteArray)
      finally
        try in.close()
        catch case _: Exception => ()

  /**
   * 进程级默认回退状态机（channel = `model-catalog-refresh`）：
   * 直连连接类失败连败达阈值（默认 2）且代理可用 ⇒ 回退代理 cooldownSec（默认 300s）。
   */
  lazy val defaultFallback: DirectProxyFallback = new DirectProxyFallback(
    channel = "model-catalog-refresh",
    thresholdFn = () => Defaults.ProxyFallbackThreshold,
    cooldownMsFn = () => Defaults.ProxyFallbackCooldownSec.toLong * 1000L,
    enabledFn = () => ProxyResolver.enabled
  )

  def get(
    url: String,
    cfg: FetchConfig,
    resolver: ProxyResolver = ProxyResolver.shared,
    clockMs: () => Long = () => System.currentTimeMillis(),
    fallback: DirectProxyFallback = defaultFallback,
    transport: HttpTransport = DefaultTransport
  ): Either[FetchError, FetchOk] =
    val started = clockMs()
    val timeoutMs = math.max(500L, cfg.timeoutMs)
    val maxBytes = math.max(1L, cfg.maxBytes)
    def elapsedMs: Long = math.max(0L, clockMs() - started)
    def remainingMs: Long = timeoutMs - elapsedMs

    val uriEither: Either[FetchError, URI] =
      try
        val uri = URI.create(url)
        val scheme = Option(uri.getScheme).map(_.toLowerCase)
        val host = Option(uri.getHost).filter(_.nonEmpty)
        if !scheme.exists(s => s == "http" || s == "https") then Left(FetchError.InvalidUrl("unsupported-scheme"))
        else if host.isEmpty then Left(FetchError.InvalidUrl("missing-host"))
        else Right(uri)
      catch case NonFatal(e) => Left(FetchError.InvalidUrl(e.getClass.getSimpleName))

    uriEither match
      case Left(err) => Left(err)
      case Right(uri) =>
        val proxy: Option[ProxyEndpoint] =
          try resolver.resolveFor(uri.getHost)
          catch case NonFatal(_) => None
        val usableProxy = proxy.filter(_.port > 0)
        val hasProxy = usableProxy.isDefined
        val fallbackActive =
          try fallback.isFallbackActive
          catch case NonFatal(_) => false
        val legBudgetMs = math.max(500L, timeoutMs / 2)

        def runLeg(leg: String): Either[FetchError, FetchOk] =
          val allowed = math.min(if leg == "proxy" then remainingMs else legBudgetMs, remainingMs)
          if allowed <= 0L then
            Left(FetchError.Transport(new java.net.http.HttpTimeoutException("budget exhausted"), leg))
          else
            try
              val face =
                if leg == "proxy" then HttpProxyFace.Explicit(usableProxy.get.host, usableProxy.get.port)
                else HttpProxyFace.Bypass
              val policy = HttpPolicy(
                name = s"${cfg.channel}-$leg",
                connectTimeout = allowed.millis,
                proxyFace = face,
                version = Some(HttpClient.Version.HTTP_1_1),
                followRedirects = Some(HttpClient.Redirect.NORMAL)
              )
              val request = HttpRequest
                .newBuilder(uri)
                .timeout(Duration.ofMillis(allowed))
                .GET()
                .build()
              val resp = transport.send(policy, request, maxBytes)
              if resp.status >= 200 && resp.status < 300 then
                if resp.body.length > maxBytes then Left(FetchError.BodyTooLarge(maxBytes, leg))
                else if resp.body.isEmpty then Left(FetchError.BodyEmpty(leg))
                else Right(FetchOk(new String(resp.body, StandardCharsets.UTF_8), leg, resp.body.length, elapsedMs))
              else Left(FetchError.HttpStatus(resp.status, leg))
            catch
              case e: BodyTooLargeException => Left(FetchError.BodyTooLarge(maxBytes, leg))
              case e: Exception => Left(FetchError.Transport(e, leg))

        def recordSuccessQuietly(): Unit =
          try fallback.recordSuccess()
          catch case NonFatal(_) => ()

        def recordFailureQuietly(cause: Throwable): Unit =
          try
            fallback.recordFailure(cause, hasProxy).foreach { activated =>
              logger.infoSync(
                s"[net-layer] channel=${activated.channel} switched=proxy streak=${activated.streak} cooldownSec=${activated.cooldownSec} reason=${activated.reason}"
              )
            }
          catch case NonFatal(_) => ()

        def tryProxy(): Either[FetchError, FetchOk] =
          runLeg("proxy") match
            case ok @ Right(_) =>
              recordSuccessQuietly()
              ok
            case err => err

        def tryDirect(): Either[FetchError, FetchOk] =
          runLeg("direct") match
            case ok @ Right(_) =>
              recordSuccessQuietly()
              ok
            case err @ Left(FetchError.HttpStatus(_, _)) =>
              // 已连上服务器（非 2xx 是状态码失败，不换代理重试；网络可达 ⇒ 记成功）。
              recordSuccessQuietly()
              err
            case err @ Left(FetchError.BodyTooLarge(_, _)) =>
              recordSuccessQuietly()
              err
            case err @ Left(FetchError.BodyEmpty(_)) =>
              recordSuccessQuietly()
              err
            case Left(FetchError.Transport(cause, _)) =>
              recordFailureQuietly(cause)
              if DirectProxyFallback.isConnectOrUnreachable(cause) && hasProxy && remainingMs >= 500L then tryProxy()
              else Left(FetchError.Transport(cause, "direct"))
            case err => err

        if fallbackActive && hasProxy then
          tryProxy() match
            case ok @ Right(_) => ok
            case Left(proxyErr) =>
              // 回退期代理腿也失败：若仍有预算，试一次直连（回到直连探测语义）。
              if remainingMs >= 500L then
                tryDirect() match
                  case ok @ Right(_) => ok
                  case Left(_) => Left(proxyErr)
              else Left(proxyErr)
        else
          // 默认直连；回退期但代理已不可用同样走直连（无代理可重试）。
          tryDirect()

end FallbackHttpGet
