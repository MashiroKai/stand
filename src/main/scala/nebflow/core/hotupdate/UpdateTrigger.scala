package nebflow.core.hotupdate

import cats.effect.IO
import cats.syntax.all.*
import io.circe.syntax.*
import io.circe.{HCursor, Json}

/**
 * 更新触发报的共享词汇与纯映射（更新包 OSS 直拉 + 两段式，2026-12-18）。
 *
 * ## 为什么存在
 *
 * 设备间通道实测总均 86 KB/s（170 MB 要走 33 分钟）；更新包改为上传 OSS 后，触发报
 * 只带通道与动作：对端自己读官网清单 → 从清单里的 OSS 地址 HTTPS 下载 → 校 sha256 与
 * sizeBytes → 落现有待装区（`UpdateReadyStore`，停在 READY）。**应用（重启）永远是
 * 显式第二步**（action=confirm），触发报与准备路径绝不自动装、绝不自动重启。
 *
 * ## 动作词汇（与中继隧道 `RemoteUpdate` 逐字一致）
 *
 *   · `prepare` —— 下载校验并落待装区（`UpdateCoordinator.prepare`，不装不重启）；
 *   · `confirm` —— 显式第二步：装已就位件 + 交出重启（`UpdateCoordinator.confirm`）；
 *   · `later`   —— 保留包，只翻「稍后」标记。
 *
 * ## 兼容性纪律（加法字段）
 *
 * P2P 载荷里 `action` 与 `clientRequestId` 都是加法字段：缺席时载荷与改前逐字节相同
 * （老对端只读 `beta` → 旧编排器路径）。对端收到缺席 `action` 也走旧编排器路径逐字
 * 不变；只有带 `action` 才进入协调器两段式（与中继隧道 `case None` 同纪律）。
 */
object UpdateTrigger:

  val ActionPrepare = "prepare"
  val ActionConfirm = "confirm"
  val ActionLater = "later"

  private val KnownActions = Set(ActionPrepare, ActionConfirm, ActionLater)

  /** 解析 channel/beta：`channel`（beta|stable）优先，其次 `beta` 布尔，缺省 stable。 */
  def parseBeta(hc: HCursor): Boolean =
    hc.downField("channel").as[String].toOption.map(_.trim.toLowerCase) match
      case Some("beta") => true
      case Some("stable") => false
      case _ => hc.downField("beta").as[Boolean].getOrElse(false)

  /** 解析可选 `action`（trim + lowercase；空串 / 缺席 = None）。 */
  def parseAction(hc: HCursor): Option[String] =
    hc.downField("action").as[String].toOption.map(_.trim.toLowerCase).filter(_.nonEmpty)

  /**
   * P2P `/api/neblink/update` 载荷：`beta` 恒在；`clientRequestId` 与 `action` 是加法
   * 字段。两者都缺席时与既有载荷逐字节相同（键序：beta, clientRequestId?）。
   */
  def p2pPayload(beta: Boolean, clientRequestId: Option[String], action: Option[String]): Json =
    val base = List("beta" -> beta.asJson) ++
      clientRequestId.map(id => "clientRequestId" -> id.asJson)
    Json.obj((base ++ action.map(a => "action" -> a.asJson))*)

  /**
   * 200 回执解释（设备明确回答，**不回落中继**）：
   *   · `ok:false` ⇒ Left(设备给的原因)；
   *   · 否则按 action/status 生成调用方看到的一句人话。
   */
  def interpretOkResponse(body: String, action: Option[String], deviceName: String): Either[String, String] =
    val bodyOpt = io.circe.parser.parse(body).toOption
    val refused = bodyOpt.flatMap { j =>
      val c = j.hcursor
      if c.downField("ok").as[Boolean].toOption.contains(false) then
        Some(
          c.downField("error")
            .as[String]
            .toOption
            .orElse(c.downField("message").as[String].toOption)
            .getOrElse("device refused the update")
        )
      else None
    }
    refused match
      case Some(err) => Left(err)
      case None =>
        val hc = bodyOpt.map(_.hcursor)
        val status = hc.flatMap(_.downField("status").as[String].toOption)
        val version = hc.flatMap(_.downField("version").as[String].toOption)
        val latest = hc.flatMap(_.downField("latestVersion").as[String].toOption)
        action match
          case Some(`ActionPrepare`) =>
            status match
              case Some("ready") =>
                Right(
                  s"Update staged on $deviceName${version.map(" " + _).getOrElse("")}: downloaded and verified, waiting for explicit confirm (nothing restarted)"
                )
              case Some("up-to-date") =>
                Right(
                  s"Device $deviceName is already up to date${latest.map(" (" + _ + ")").getOrElse("")} (nothing staged, nothing restarted)"
                )
              case _ => Right(s"Update staged on $deviceName; waiting for explicit confirm (nothing restarted)")
          case Some(other) if other != ActionConfirm =>
            Right(s"Update action '$other' accepted by $deviceName")
          case _ => Right("Update installed, device is restarting...")

  /**
   * 带 `action` 的远端更新请求的路由（P2P `/api/neblink/update` 用）。
   * 全部回 200，语义在 `ok` / `status` / `reason` / `error` 键里。
   *
   * 未装配协调器：显式报错，**不回退旧编排器**（带 action 的请求不得走会自动装+重启的旧路径）。
   */
  def routeAction(
    coordinator: Option[UpdateCoordinator],
    action: String,
    req: UpdateRequest,
    onProgress: Json => IO[Unit] = _ => IO.unit
  ): IO[Json] =
    if !KnownActions.contains(action) then
      IO.pure(
        Json.obj("ok" -> false.asJson, "status" -> "failed".asJson, "error" -> s"Unknown update action: $action".asJson)
      )
    else
      coordinator match
        case None =>
          IO.pure(
            Json.obj(
              "ok" -> false.asJson,
              "status" -> "failed".asJson,
              "action" -> action.asJson,
              "error" -> "Update coordinator is unavailable in this instance".asJson
            )
          )
        case Some(c) =>
          val source = req.source.wire
          val channel = req.channel.wire
          val key = req.effectiveKey
          action match
            case `ActionPrepare` =>
              c.prepare(req, onProgress = onProgress).map {
                case UpdateCoordinator.PrepareOutcome.Ready(p) =>
                  Json.obj(
                    "ok" -> true.asJson,
                    "accepted" -> true.asJson,
                    "status" -> "ready".asJson,
                    "action" -> ActionPrepare.asJson,
                    "version" -> p.version.asJson,
                    "sha256" -> p.sha256.asJson,
                    "sizeBytes" -> p.sizeBytes.asJson,
                    "downloadedAt" -> p.downloadedAt.asJson,
                    "later" -> p.later.asJson,
                    "source" -> source.asJson,
                    "channel" -> channel.asJson,
                    "idempotencyKey" -> key.asJson
                  )
                case UpdateCoordinator.PrepareOutcome.UpToDate(current, latest) =>
                  Json.obj(
                    "ok" -> true.asJson,
                    "accepted" -> true.asJson,
                    "status" -> "up-to-date".asJson,
                    "action" -> ActionPrepare.asJson,
                    "currentVersion" -> current.asJson,
                    "latestVersion" -> latest.asJson,
                    "reason" -> UpdateReason.AlreadyUpToDate.wire.asJson,
                    "source" -> source.asJson,
                    "channel" -> channel.asJson,
                    "idempotencyKey" -> key.asJson
                  )
                case UpdateCoordinator.PrepareOutcome.Failed(reason, detail) =>
                  Json.obj(
                    "ok" -> false.asJson,
                    "status" -> "failed".asJson,
                    "action" -> ActionPrepare.asJson,
                    "reason" -> reason.wire.asJson,
                    "error" -> s"${reason.wire}: $detail".asJson
                  )
              }
            case `ActionConfirm` =>
              c.confirm(req, onProgress = onProgress).map {
                case UpdateCoordinator.ConfirmOutcome.Installed =>
                  Json.obj(
                    "ok" -> true.asJson,
                    "accepted" -> true.asJson,
                    "status" -> "installed".asJson,
                    "action" -> ActionConfirm.asJson,
                    "source" -> source.asJson,
                    "channel" -> channel.asJson,
                    "idempotencyKey" -> key.asJson
                  )
                case UpdateCoordinator.ConfirmOutcome.InstallFailed(detail) =>
                  Json.obj(
                    "ok" -> false.asJson,
                    "status" -> "install-failed".asJson,
                    "action" -> ActionConfirm.asJson,
                    "reason" -> UpdateReason.InstallFailed.wire.asJson,
                    "error" -> s"${UpdateReason.InstallFailed.wire}: $detail".asJson
                  )
                case UpdateCoordinator.ConfirmOutcome.RestartNotTriggered(kind, detail) =>
                  Json.obj(
                    "ok" -> false.asJson,
                    "status" -> "restart-not-triggered".asJson,
                    "action" -> ActionConfirm.asJson,
                    "reason" -> UpdateReason.RestartRefused.wire.asJson,
                    "error" -> s"${UpdateReason.RestartRefused.wire}: restart not triggered [$kind]: $detail".asJson
                  )
                case UpdateCoordinator.ConfirmOutcome.Refused(reason, detail) =>
                  Json.obj(
                    "ok" -> false.asJson,
                    "status" -> "refused".asJson,
                    "action" -> ActionConfirm.asJson,
                    "reason" -> reason.wire.asJson,
                    "error" -> s"${reason.wire}: $detail".asJson
                  )
              }
            case _ =>
              c.later(Some(req), onProgress).map {
                case Some(p) =>
                  Json.obj(
                    "ok" -> true.asJson,
                    "accepted" -> true.asJson,
                    "status" -> "later".asJson,
                    "action" -> ActionLater.asJson,
                    "version" -> p.version.asJson,
                    "later" -> p.later.asJson,
                    "source" -> source.asJson,
                    "channel" -> channel.asJson,
                    "idempotencyKey" -> key.asJson
                  )
                case None =>
                  Json.obj(
                    "ok" -> false.asJson,
                    "status" -> "refused".asJson,
                    "action" -> ActionLater.asJson,
                    "reason" -> UpdateReason.NoPreparedUpdate.wire.asJson,
                    "error" -> s"${UpdateReason.NoPreparedUpdate.wire}: nothing is waiting in the pending-update area".asJson
                  )
              }

end UpdateTrigger
