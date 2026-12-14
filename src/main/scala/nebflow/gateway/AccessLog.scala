package nebflow.gateway

import cats.data.Kleisli
import cats.effect.IO
import cats.syntax.all.*
import nebflow.shared.{LogRateLimiter, NebflowLogger}
import org.http4s.{HttpApp, Request, Response}

/**
 * HTTP 访问日志（作者 2026-12-14 20:15 令「补访问日志」）。
 *
 * 修前现状（当天实测 stand.log / daemon.out）：普通 HTTP 请求**一条都不记**——
 * 状态码与耗时只存在于浏览器侧，服务端在「面板连不上 / 永远加载中」这类故障里
 * 拿不出任何逐请求证据（今天全部结论都得从 WS 拒绝行与 tunnel 日志反推）。
 *
 * 每条一行，字段固定：`method` / `path` / `status` / `ms` / `peer` / `coalesced`。
 *
 * == 红线（照作者令逐条落）==
 *
 *  - **只留路径**：`req.uri.path`，查询串整段不取（`?ticket=` / `?token=` 这类
 *    令牌类参数因此**在源头就不存在**，不是靠黑名单过滤——黑名单永远漏一个）。
 *    `?` 之后若被某个自定义解码器塞进 path（异形客户端），[[pathOf]] 再按 `?`
 *    截断一次，双保险。
 *  - **绝不记凭据、Cookie、请求体**：本中间件只读 `method` / `path` / 状态码 /
 *    耗时 / 对端地址，不触 headers、不触 body（连长度都不读）。
 *  - **限速上限**：同 `method path status` 一秒内最多 [[LinesPerKeyPerWindow]] 行，
 *    其余只计数（`coalesced=N` 落在下一行上）——刷屏的往往是同一个失败请求，
 *    保留首条 + 计数即可诊断，不必保留每一发。
 *  - **不改语义**：`tap` 原样透传响应与异常（异常照旧抛给服务器渲染 500），
 *    日志失败（理论上只有限频表）绝不阻断请求。
 *
 * 挂载点：[[GatewayMain]] 最外层（`ConnGuard.requestTap` 之外），因此环回直连腿、
 * 隧道进程内腿、静态面全部同口径落一行。
 */
object AccessLog:

  /** 日志器名（`grep nebflow.gateway.access` 即全部访问日志）。 */
  val LoggerName: String = "nebflow.gateway.access"

  /** 同 key 单窗放行上限（窗口 1s）——同一失败请求的洪峰只留首条 + 计数。 */
  val LinesPerKeyPerWindow: Int = 20

  /** 窗口长度（毫秒）。 */
  val WindowMs: Long = 1000L

  /** 路径截断上限（畸形超长 URI 不撑爆日志行）。 */
  val MaxPathChars: Int = 160

  /** 生产用限频器（进程单例；spec 自建假时钟实例）。 */
  def newLimiter(now: () => Long = () => System.currentTimeMillis()): LogRateLimiter =
    new LogRateLimiter(LinesPerKeyPerWindow, WindowMs, now = now)

  /** 只留路径部分：丢查询串与片段，再按 `?` 截断 + 长度封顶。 */
  def pathOf(req: Request[IO]): String =
    val rendered = req.uri.path.renderString
    val head = rendered.takeWhile(_ != '?')
    if head.isEmpty then "/" else if head.length > MaxPathChars then head.take(MaxPathChars) else head

  /** 状态面渲染：正常 = 数字；处理器抛异常 = `ERR:<异常类名>`（服务器将渲染 500）。 */
  private def statusOf(outcome: Either[Throwable, Response[IO]]): String =
    outcome match
      case Right(resp) => resp.status.code.toString
      case Left(t)     => s"ERR:${t.getClass.getSimpleName}"

  /** 一行访问日志（纯函数；spec 钉格式与脱敏）。 */
  def render(method: String, path: String, status: String, ms: Long, peer: String, coalesced: Int): String =
    s"http request: method=$method path=$path status=$status ms=$ms peer=$peer coalesced=$coalesced"

  /**
   * 最外层 tap：原样透传，旁路记一行。`emit` = 唯一输出口（生产传日志器，
   * spec 传收集器——本文件因此不依赖任何 slf4j 桩）。
   *
   * 顺序纪律：先跑应用再记（`attempt` + `flatTap`），因此「请求卡住 = 没有这一行」，
   * 而卡住的请求在别的面（隧道路径 / 连接层）有它自己的读数；这一面只负责
   * 「谁进来、谁被答了什么、花了多久」。
   */
  def tap(
    emit: String => Unit,
    limiter: LogRateLimiter,
    nowMs: () => Long = () => System.currentTimeMillis()
  ): HttpApp[IO] => HttpApp[IO] =
    app =>
      Kleisli { req =>
        val startedMs = nowMs()
        val method = req.method.name
        val path = pathOf(req)
        app(req).attempt
          .flatTap { outcome =>
            IO {
              val status = statusOf(outcome)
              val ms = math.max(0L, nowMs() - startedMs)
              val peer = req.remoteAddr.map(_.toString).getOrElse("-")
              limiter
                .admit(s"$method $path $status")
                .foreach(coalesced => emit(render(method, path, status, ms, peer, coalesced)))
            }.handleError(_ => ())
          }
          .flatMap(outcome => IO.fromEither(outcome))
      }

  /** 生产便捷入口：绑 [[LoggerName]] 日志器。 */
  def tapLogger(
    limiter: LogRateLimiter,
    nowMs: () => Long = () => System.currentTimeMillis()
  ): HttpApp[IO] => HttpApp[IO] =
    tap(NebflowLogger.forName(LoggerName).infoSync, limiter, nowMs)

end AccessLog
