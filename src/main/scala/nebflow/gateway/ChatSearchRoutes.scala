package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.RecallEngine
import nebflow.core.search.SearchIndexService
import nebflow.core.search.chat.ChatSearchSurface
import nebflow.shared.PathUtil
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

/**
 * ChatSearchRoutes —— 聊天检索查询 API（datalayer-spec 批 2026-10-30，C2）。
 *
 * `GET /api/search/chat` —— 与旧全扫路径**并行存在**（设计稿 §4.6 R4：
 * 新端点并行、旧路径保底可回退；前端特性开关切换，见 chatSearch.js）。
 *
 * 参数面的唯一构造点是 [[nebflow.core.search.chat.ChatSearchSurface.fromParamMap]]：
 * q/kinds/sid/since/until/limit/cursor。谓词纪律：kinds/sid/since/until 至少一个；
 * 无谓词 ⇒ 503 + 前端回落旧全扫。应答形状由 [[ChatSearchSurface.payloadJson]] 统一投影。
 *
 * 凭证（§4.4 / C6 服务端半边）：结果带 ETag（Σ命中会话 version 结构键），
 * `If-None-Match` 命中 ⇒ 304 零重搜零重发（HttpCache.conditionalOk 复用）。
 */
private[gateway] object ChatSearchRoutes:

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] { case req @ GET -> Root / "search" / "chat" =>
      withAuth(req) {
        ChatSearchSurface.fromParamMap(req.params) match
          case Left(invalid) =>
            BadRequest(Json.obj("error" -> invalid.message.asJson))
          case Right(params) =>
            val queryIo: IO[Either[String, SearchIndexService.QueryResult]] =
              val root = PathUtil.dataRoot
              if os.isFile(RecallEngine.dbPathOf(root)) then
                IO.blocking(
                  RecallEngine.queryChatSearch(
                    root,
                    params.q,
                    params.kinds,
                    params.sid,
                    params.since,
                    params.until,
                    params.limit,
                    params.cursor
                  )
                )
              else
                // chat.db 已退役（GatewayMain 不再注册 "chat" face）：
                // 生产下 memory.db 未就绪时 SearchIndexService.query 直接返回 Left("face 'chat' not registered") ⇒ 503，
                // 零创建/零写入旧库，前端收到 503 自动回落旧全扫；仅显式注册了内存/测试 face 的路由契约单测可命中此分支。
                SearchIndexService.query(
                  "chat",
                  SearchIndexService.Query(
                    params.q,
                    params.kinds,
                    params.sid,
                    params.since,
                    params.until,
                    params.limit,
                    0,
                    params.cursor
                  )
                )
            queryIo
              .flatMap {
                case Left(reason) =>
                  // 降级面：索引未就绪/谓词缺失/查询失败 ⇒ 503 + 理由，
                  // 前端回落旧全扫路径（行为与未接入索引前逐字一致）。
                  ServiceUnavailable(Json.obj("error" -> "search-index unavailable".asJson, "reason" -> reason.asJson))
                case Right(result) =>
                  val payload = ChatSearchSurface.payloadJson(result)
                  if result.generationChanged then Ok(payload)
                  else HttpCache.conditionalOk(req, payload, result.etag)
              }
        end match
      }
    }

  end routes

end ChatSearchRoutes
