/* 「本机控制台」单点判据与能力标记（作者 2026-12-16 01:27 令）。
 *
 * 作者令逐字：「我们的项目现在不是可以在其他编辑器打开吗？这个功能应该只有在本机时才会显示。
 * 因为如果在其他电脑上打开控制台，在本地编辑器打开是没有意义的，只能使用内置浏览器打开」
 *
 * 判据定义（唯一机械可信来源，客户端不可伪造，禁前端自判 hostname/protocol）：
 *   本机控制台 ⟺ 请求经真实环回 socket 到达（[[LoopbackLeg.isLoopback]]：socket 对端
 *   地址归一后 ∈ {127.0.0.1, ::1}，含 v4-mapped）**且**不带中继隧道标记
 *   （`!TunnelOriginMark.isMarked`）。
 *   - 直连本机浏览器（http://127.0.0.1:<port> / localhost / ::1）：环回 ✓ + 无标记 ✓ ⇒ 本机。
 *   - link-server 中继的 HTTP 腿：隧道桥进程内造 Request，remoteAddr=None ⇒ 非本机；
 *   - link-server 中继的 WS 升级腿：桥真拨环回 socket（remoteAddr=127.0.0.1），但进程自签
 *     隧道标记头由桥注入 ⇒ isMarked ✓ ⇒ 非本机。两条腿都不会误判成本机。
 *   - 局域网/公网直连（另一台电脑或手机访问 http://<局域网IP>:<port>）：remoteAddr 为对端
 *     地址 ⇒ 非环回 ⇒ 非本机。
 *   - 保守边界：本机浏览器经中继打开控制台（未经近路切回环回直连）也判非本机——中继来源
 *     无法区分「本机经中继」与「远端经中继」，宁可隐藏本地应用入口（内置浏览器入口仍在）。
 *
 * 消费方：
 *   - 前端能力标记 `GET /api/console-origin` → `{ local: bool }`（前端只读这一标记）；
 *   - 服务端动作门：`LoopbackLeg + TunnelOriginMark` 同一判据挡在本地应用探测/启动接口前
 *     （`project-open-apps`、`projects/<name>/open-in-app`、`office-open-apps`、
 *     `office/open-in-app`），非本机来源 403 拒绝且不执行任何本机进程/编辑器启动。
 */
package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.TunnelOriginMark
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.{HttpRoutes, Request, Response}
import org.http4s.dsl.io.*

private[gateway] object LocalConsole:

  /** 本机控制台判据（单点）。remoteAddr=None（隧道桥进程内请求 / 测试构造）⇒ 非本机。 */
  def isLocal(req: Request[?]): Boolean =
    LoopbackLeg.isLoopback(req) && !TunnelOriginMark.isMarked(req)

  /** 非本机拒绝的稳定错误码与人读文案（HTTP 403 JSON 载荷）。 */
  val RefusedCode: String = "local-console-only"
  val RefusedError: String = "Only available from the local console"

  def refusal: Json =
    Json.obj("error" -> RefusedError.asJson, "code" -> RefusedCode.asJson)

  /** 动作面门：本机放行；非本机直接 403 + 明确错误，不执行被包住的任何动作。 */
  def refuseUnlessLocal(req: Request[?])(f: => IO[Response[IO]]): IO[Response[IO]] =
    if isLocal(req) then f else Forbidden(refusal)

  private[gateway] def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    HttpRoutes.of[IO] {
      // 能力标记：前端据此决定是否显示「用其他编辑器打开」入口（只读、无副作用）。
      case req @ GET -> Root / "console-origin" =>
        ctx.withAuth(req) {
          Ok(Json.obj("local" -> isLocal(req).asJson))
        }
    }

end LocalConsole
