package nebflow.gateway

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.desktop.DesktopWriteGate
import nebflow.service.ConfigService
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

/* ═══════════════════════════════════════════════════════════════════════════
 * cu-stage2（2026-12-02）· CU 写类管理面（P2 长尾：急停钮／解锁／会话计数面板）
 *
 * 选型真源：设计稿 §四④「急停面＝作者侧一键……面板会话行提供写类急停钮」＋
 * 「超限会话写类全停，需作者在面板解锁」＋第一阶段报告 §八未做项 1/2/4。
 * 判定单点在 DesktopWriteGate.KillSwitch（卡之前、熔断之前；两处判定点接入：
 * DesktopWriteTools.guarded 与 AgentSessionExecution.desktopWritePreCardDecision）。
 *
 * 四臂（全部 withAuth——作者侧管理面，与设置页同门）：
 *   GET  /api/desktop-write/status   → 开关态＋生效上限＋急停态＋每会话熔断快照（面板数据源）
 *   PUT  /api/desktop-write/settings → {enabled?, sessionLimit?} 定向写持久配置
 *                                      （cu-bu-gaps-20261213：作者 12-13 拍板方案 A，
 *                                       面板整件落设置页；落盘即生效，见
 *                                       ConfigService.setDesktopWrite 与
 *                                       DesktopWriteGate.sessionLimit 的每次读盘口径）
 *   POST /api/desktop-write/kill     → {scope:"all"} | {scope:"session",session:"<id>"}
 *   POST /api/desktop-write/unlock   → {scope:"all"}（解除全局冻结）|
 *                                      {scope:"session",session:"<id>"}（解除会话停手＋清熔断计数）
 *   POST /api/desktop-write/allow-all→ {scope:"all"|"session", session?, enabled?}
 * 每次动作落 nebflow.audit 一行（event=desktopWriteAdmin）。
 *
 * 写盘面唯一 = `desktop.write` 节（`PUT settings`）；kill/unlock/allow-all 是**纯内存态**，
 * 零数据根写盘（急停/熔断/放行是会话现场动作，重启即失——这是既定语义，不是缺陷）。
 * ═══════════════════════════════════════════════════════════════════════════ */
private[gateway] object DesktopWriteAdminRoutes:

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {

      // 会话计数面板/急停钮的数据源（只读；含开关态、全局/会话急停态、每会话熔断快照）。
      case req @ GET -> Root / "desktop-write" / "status" =>
        withAuth(req) {
          DesktopWriteGate.writeEnabled.flatMap { enabled =>
            DesktopWriteGate.sessionLimit.flatMap(limit => Ok(statusJson(enabled, limit)))
          }
        }

      // 作者侧持久配置（cu-bu-gaps-20261213 · 方案 A：面板整件落设置页）。
      // 定向写：只改 `desktop.write` 节的 enabled / sessionLimit，其余键原样保留；
      // 落盘成功即生效（引擎每次读盘），不碰急停/熔断/放行这些现场内存态。
      // 越界值一律 400 且不落盘（不静默钳位——作者看到的必须是他写下的那个数）。
      case req @ PUT -> Root / "desktop-write" / "settings" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            DesktopWriteAdminRoutes.parseSettings(body) match
              case Left(err) => BadRequest(Json.obj("error" -> err.asJson))
              case Right((enabled, limitOpt)) =>
                ConfigService.setDesktopWrite(enabled, limitOpt) *>
                  IO.delay(
                    audit(
                      "settings",
                      "all",
                      "",
                      s"enabled=${enabled.map(_.toString).getOrElse("-")} sessionLimit=${limitOpt.map(_.toString).getOrElse("-")}"
                    )
                  ) *>
                  (DesktopWriteGate.writeEnabled, DesktopWriteGate.sessionLimit).flatMapN { (e, l) =>
                    Ok(
                      Json.obj(
                        "ok" -> true.asJson,
                        "enabled" -> e.asJson,
                        "sessionLimit" -> l.asJson
                      )
                    )
                  }
          }
        }

      // 作者侧急停：全局一键冻结 / 会话行停手。幂等（重复 kill 同档无副作用）。
      case req @ POST -> Root / "desktop-write" / "kill" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val scope = body.hcursor.downField("scope").as[String].getOrElse("")
            val session = body.hcursor.downField("session").as[String].getOrElse("").trim
            scope match
              case "all" =>
                DesktopWriteGate.KillSwitch.stopAll()
                audit("kill", "all", "")
                Ok(resultJson("kill", "all"))
              case "session" if session.nonEmpty =>
                DesktopWriteGate.KillSwitch.stopSession(session)
                audit("kill", "session", session)
                Ok(resultJson("kill", "session"))
              case _ =>
                BadRequest(Json.obj("error" -> "`scope` must be `all` or `session` (with `session` id)".asJson))
          }
        }

      // 作者侧解锁：解除全局冻结 / 解除会话停手（顺带清该会话熔断计数——「超限会话
      // 写类全停，需作者在面板解锁」语义）。幂等。
      case req @ POST -> Root / "desktop-write" / "unlock" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val scope = body.hcursor.downField("scope").as[String].getOrElse("")
            val session = body.hcursor.downField("session").as[String].getOrElse("").trim
            scope match
              case "all" =>
                DesktopWriteGate.KillSwitch.resumeAll()
                audit("unlock", "all", "")
                Ok(resultJson("unlock", "all"))
              case "session" if session.nonEmpty =>
                DesktopWriteGate.KillSwitch.resumeSession(session)
                DesktopWriteGate.DesktopWriteBreaker.clear(session)
                audit("unlock", "session", session)
                Ok(resultJson("unlock", "session"))
              case _ =>
                BadRequest(Json.obj("error" -> "`scope` must be `all` or `session` (with `session` id)".asJson))
          }
        }

      // 作者侧全部放行模式（默认关）：显式开启/关闭全局或会话级全部放行。幂等。
      case req @ POST -> Root / "desktop-write" / "allow-all" =>
        withAuth(req) {
          req.as[Json].flatMap { body =>
            val scope = body.hcursor.downField("scope").as[String].getOrElse("")
            val session = body.hcursor.downField("session").as[String].getOrElse("").trim
            val enabled = body.hcursor.downField("enabled").as[Boolean].getOrElse(true)
            val action = if enabled then "allow-all" else "disallow-all"
            scope match
              case "all" =>
                if enabled then DesktopWriteGate.AllowAll.enableAll() else DesktopWriteGate.AllowAll.disableAll()
                audit(action, "all", "")
                Ok(resultJson(action, "all"))
              case "session" if session.nonEmpty =>
                if enabled then DesktopWriteGate.AllowAll.enableSession(session)
                else DesktopWriteGate.AllowAll.disableSession(session)
                audit(action, "session", session)
                Ok(resultJson(action, "session"))
              case _ =>
                BadRequest(Json.obj("error" -> "`scope` must be `all` or `session` (with `session` id)".asJson))
          }
        }

    }
  end routes

  /**
   * 状态载荷（纯函数，spec 直读）：含开关态、生效上限（可配，cu-bu-gaps-20261213）、
   * 急停态、全部放行态、每会话熔断快照。
   *
   * `sessionLimit` 由调用方按当前配置传入；缺省参只服务纯函数直调与单测（= 缺省 3）。
   * 上限三键（default/min/max）一并给前端，使面板能自己校验输入而不是靠服务端 400 猜。
   */
  private[gateway] def statusJson(enabled: Boolean, sessionLimit: Int = DesktopWriteGate.DefaultSessionLimit): Json =
    val sessions = DesktopWriteGate.DesktopWriteBreaker.snapshotAll.map { (id, s) =>
      Json.obj(
        "session" -> id.asJson,
        "approved" -> s.approved.asJson,
        "limit" -> sessionLimit.asJson,
        "consecFail" -> s.consecFail.asJson,
        "consecFailLimit" -> DesktopWriteGate.ConsecutiveFailureLimit.asJson,
        "pausedForSec" -> DesktopWriteGate.DesktopWriteBreaker.pauseRemainingSec(id).asJson,
        "stopped" -> DesktopWriteGate.KillSwitch.isStopped(id).asJson,
        "allowAll" -> DesktopWriteGate.AllowAll.isSessionAllowed(id).asJson
      )
    }
    Json.obj(
      "enabled" -> enabled.asJson,
      "sessionLimit" -> sessionLimit.asJson,
      "sessionLimitDefault" -> DesktopWriteGate.DefaultSessionLimit.asJson,
      "sessionLimitMin" -> DesktopWriteGate.SessionLimitMin.asJson,
      "sessionLimitMax" -> DesktopWriteGate.SessionLimitMax.asJson,
      "cardTimeoutSec" -> (DesktopWriteGate.ConfirmTimeoutMs / 1000L).asJson,
      "killAll" -> DesktopWriteGate.KillSwitch.isAll.asJson,
      "allowAll" -> DesktopWriteGate.AllowAll.isAll.asJson,
      "stoppedSessions" -> DesktopWriteGate.KillSwitch.stoppedSessions.asJson,
      "allowedSessions" -> DesktopWriteGate.AllowAll.allowedSessionIds.asJson,
      "sessions" -> sessions.asJson
    )

  /**
   * `PUT settings` 的入参解析（纯函数，spec 直读）：`{enabled?, sessionLimit?}` → 生效意图。
   *
   * 三条拒收口径（都是 400 且**不落盘**，服务端不替作者猜）：
   *   ① 两个键都没给；② 类型不符（`enabled` 非布尔 / `sessionLimit` 非整数，circe 的
   *   Decoder 对字符串数字是宽松的，故此处先收窄再判）；③ 上限越界 1–50。
   */
  private[gateway] def parseSettings(body: Json): Either[String, (Option[Boolean], Option[Int])] =
    val h = body.hcursor
    val enabled = h.downField("enabled").focus.flatMap(_.asBoolean)
    // 只认 JSON 数字（与 DesktopWriteGate.sessionLimitFromConfigText 同口径）：circe 的
    // as[Int] 会把 "5" 这类字符串数字收下，写入口不跟着宽松。
    val limitOpt = h.downField("sessionLimit").focus.flatMap(_.asNumber).flatMap(_.toInt)
    val limitBad =
      limitOpt.exists(l => l < DesktopWriteGate.SessionLimitMin || l > DesktopWriteGate.SessionLimitMax)
    if enabled.isEmpty && limitOpt.isEmpty then Left("give `enabled` (boolean) and/or `sessionLimit` (int)")
    else if limitBad then
      Left(s"`sessionLimit` must be ${DesktopWriteGate.SessionLimitMin}..${DesktopWriteGate.SessionLimitMax}")
    else Right((enabled, limitOpt))

  private def resultJson(action: String, scope: String): Json =
    Json.obj("ok" -> true.asJson, "action" -> action.asJson, "scope" -> scope.asJson)

  /** 管理动作审计行（nebflow.audit 单点；作者动作也要留痕；`extra` 只放结构化的非敏感读数）。 */
  private def audit(action: String, scope: String, session: String, extra: String = ""): Unit =
    nebflow.shared.NebflowLogger
      .forName("nebflow.audit")
      .info(
        s"event=desktopWriteAdmin action=$action scope=$scope${if session.isEmpty then "" else s" session=$session"} " +
          s"killAll=${DesktopWriteGate.KillSwitch.isAll} stoppedCount=${DesktopWriteGate.KillSwitch.stoppedSessions.size} " +
          s"allowAll=${DesktopWriteGate.AllowAll.isAll} allowedCount=${DesktopWriteGate.AllowAll.allowedSessionIds.size}" +
          (if extra.isEmpty then "" else s" $extra")
      )

end DesktopWriteAdminRoutes
