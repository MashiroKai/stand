/* 群聊 Bot 批4 项5（入群链路收口，GBP-SCN-031 / GBP-SCN-032）：引擎侧群 Bot 名册/激活 REST 域。
 *
 *   - `GET  /api/group-bots/mine`     → 本账号名下全部群 Bot 名册行（三态 + 7 天失效本地相位 + 激活错误/重试面）
 *   - `POST /api/group-bots/activate` → 手动重试激活（body `{conversationId, botId}`）；失败 409 带可读原因
 *
 * 鉴权沿用既有 `ctx.withAuth`（与其余域同一道门）；未装配同步循环（旧装配 / 测试）⇒ 404。
 * 这两个端点由前端（另一批 `feat/group-settings-panel-20261218`）读取/触发；服务端入群
 * 两阶段 API 仍由 link-server 同源提供（`POST /api/groups/{gid}/bots` 等，本域不代理）。
 */
package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.neblink.social.{GroupBotActivationEngine, GroupBotSyncCycle}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

private[gateway] object GroupBotRoutes:

  def routes(ctx: RestApiCtx, sync: Option[GroupBotSyncCycle]): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {
      case req @ GET -> Root / "group-bots" / "mine" =>
        withAuth(req) {
          sync match
            case None => NotFound(Json.obj("error" -> "group-bot sync is not wired".asJson))
            case Some(s) =>
              s.readMine().flatMap {
                case Right(json) => Ok(json)
                case Left(err) => InternalServerError(Json.obj("error" -> err.asJson))
              }
        }
      case req @ POST -> Root / "group-bots" / "activate" =>
        withAuth(req) {
          req.as[Json].handleErrorWith(_ => IO.pure(Json.obj())).flatMap { body =>
            val conversationId =
              body.hcursor.downField("conversationId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
            val botId = body.hcursor.downField("botId").as[String].toOption.map(_.trim).filter(_.nonEmpty)
            (conversationId, botId, sync) match
              case (Some(c), Some(b), Some(s)) =>
                s.retry(c, b).flatMap {
                  case Right(st) =>
                    Ok(Json.obj("ok" -> true.asJson, "activation" -> GroupBotActivationEngine.stateJson(st)))
                  case Left(reason) =>
                    Conflict(Json.obj("ok" -> false.asJson, "error" -> reason.asJson))
                }
              case (None, _, _) | (_, None, _) =>
                BadRequest(Json.obj("error" -> "conversationId and botId are required".asJson))
              case (_, _, None) => NotFound(Json.obj("error" -> "group-bot sync is not wired".asJson))
          }
        }
    }

end GroupBotRoutes
