package nebflow.gateway

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.hotupdate.{ManifestArtifact, ReleaseManifest, VersionCheck}
import org.http4s.*
import org.http4s.circe.CirceEntityCodec.*
import org.http4s.dsl.io.*

/**
 * 壳内检查更新接口（段 1 ②，stand 仓引擎侧；壳工程在段 2 消费）。
 *
 * 契约（三条车道之间共用，见交付文档）：
 *  - `POST /api/update/client-check`，鉴权口径同既有网关接口（`ctx.withAuth`：
 *    会话 Cookie / Bearer，含 `X-Nf-Reason: credential-required` 拒绝头）。
 *  - 入参 JSON：`{ kind, version, webFingerprint?, platform }`
 *    - `kind`: `desktop-client` | `mobile-client`（`engine` 不服务 ⇒ 400 invalid-request）
 *    - `version`: 壳当前版本
 *    - `webFingerprint`: 当前界面包指纹（可选，缺省 = 不比对界面指纹）
 *    - `platform`: 桌面 `win`/`mac`（别名 windows/win32/macos/darwin）；手机 `ios`/`android`
 *  - 读统一发布清单（`VersionCheck.fetchManifest(false)`，基址走既有
 *    `nebflow.updates.manifestUrl` / `nebflow.updates.manifestBaseUrl` 配置面）的
 *    `ui` 与 `artifacts.desktop.<platform>` / `artifacts.mobile.<platform>`。
 *  - 判定四值：
 *    - `up-to-date`          已是最新（版本不低于清单版且界面包指纹一致）
 *    - `update-available`    有新版本（版本落后或界面指纹不同）
 *    - `manifest-incomplete` 清单不完整（清单不可达 / 缺平台条目 / 缺必填字段；不崩）
 *    - `verify-failed`       校验失败（字段在场但不合法，如 sha256 非 64 位小写十六进制、
 *                            URL 非 https、sizeBytes 非法）
 *  - 回包目标条目 `target{url, sha256, sizeBytes, version, webFingerprint}`；**不代下载**。
 *  - 清单不可达 / 字段缺失 = HTTP 200 + 判定（不 5xx、不抛错）。
 */
private[gateway] object UpdateCheckRoutes:

  val Path: String = "/api/update/client-check"

  private val Sha256Re = "^[0-9a-f]{64}$".r

  private def trimStr(c: io.circe.HCursor, field: String): Option[String] =
    c.downField(field).as[String].toOption.map(_.trim).filter(_.nonEmpty)

  private def normalizeKind(raw: String): Option[String] =
    raw.trim.toLowerCase match
      case "desktop-client" | "mobile-client" => Some(raw.trim.toLowerCase)
      case _ => None

  private def normalizePlatform(kind: String, raw: String): String =
    val p = raw.trim.toLowerCase
    kind match
      case "desktop-client" =>
        p match
          case "windows" | "win32" | "win" => "win"
          case "macos" | "darwin" | "osx" | "mac" => "mac"
          case other => other
      case "mobile-client" =>
        p match
          // #5540: iPad 别名补入（官网手机端平台面 ios/android）。
          case "iphone" | "ipad" | "ipados" | "ios" => "ios"
          case other => other
      case _ => p

  private def validHttpsUrl(raw: String): Boolean =
    try
      val u = java.net.URI.create(raw)
      u.getScheme == "https" && u.getHost != null && u.getHost.nonEmpty
    catch case _: Exception => false

  private def lookupArtifact(m: ReleaseManifest, kind: String, platform: String): Option[ManifestArtifact] =
    if kind == "desktop-client" then m.desktopArtifacts.get(platform)
    else m.mobileArtifacts.get(platform)

  // private[gateway]（列车合入适配）：evaluate 非私有且返回本类型，private 会触发
  // 「非私有方法引用私有类」编译错；测试/网关域内可见即可。
  private[gateway] final case class Evaluation(verdict: String, json: Json)

  private def targetJson(
    m: ReleaseManifest,
    artifact: ManifestArtifact,
    platform: String
  ): Json =
    Json.obj(
      "version" -> m.version.asJson,
      "webFingerprint" -> m.ui.flatMap(_.webFingerprint).fold(Json.Null)(_.asJson),
      "url" -> artifact.url.fold(Json.Null)(_.asJson),
      "sha256" -> artifact.sha256.fold(Json.Null)(_.asJson),
      "sizeBytes" -> artifact.sizeBytes.fold(Json.Null)(_.asJson),
      "channel" -> artifact.channel.orElse(Option(m.channel)).fold(Json.Null)(_.asJson),
      "platform" -> platform.asJson
    )

  /**
   * 纯判定（便于测试直接驱动）：`manifest` 为 None 表示清单不可用。
   */
  def evaluate(
    manifest: Option[ReleaseManifest],
    kind: String,
    version: String,
    webFingerprint: Option[String],
    platform: String
  ): Evaluation =
    val base = Json.obj(
      "ok" -> true.asJson,
      "kind" -> kind.asJson,
      "platform" -> platform.asJson,
      "current" -> Json.obj(
        "version" -> version.asJson,
        "webFingerprint" -> webFingerprint.fold(Json.Null)(_.asJson)
      )
    )
    manifest match
      case None =>
        Evaluation(
          "manifest-incomplete",
          base.deepMerge(
            Json.obj(
              "verdict" -> "manifest-incomplete".asJson,
              "target" -> Json.Null,
              "missing" -> List("manifest").asJson,
              "error" -> "release manifest unavailable".asJson
            )
          )
        )
      case Some(m) =>
        val ui = m.ui
        val artifact = lookupArtifact(m, kind, platform)
        val missing = List.newBuilder[String]
        // #5540：sizeBytes 必填面与官网 schema 对齐——desktop（win/mac）与 android 必填；
        // ios 官网不校验 sizeBytes（缺失不算不完整）。
        val sizeRequired = kind == "desktop-client" || platform == "android"
        if artifact.isEmpty then missing += s"artifacts.${if kind == "desktop-client" then "desktop" else "mobile"}.$platform"
        artifact.foreach { a =>
          if a.url.isEmpty then missing += "url"
          if a.sha256.isEmpty then missing += "sha256"
          // 缺失 ⇒ manifest-incomplete；在场非法（sizeBytesInvalid）走下方 verify-failed。
          if sizeRequired && a.sizeBytes.isEmpty && !a.sizeBytesInvalid then missing += "sizeBytes"
        }
        if ui.isEmpty then missing += "ui"
        ui.foreach { u =>
          if u.webFingerprint.isEmpty then missing += "ui.webFingerprint"
          if u.manifestUrl.isEmpty then missing += "ui.manifestUrl"
          // #5540：ui.sha256 纳入 missing（缺 ⇒ 不完整，不静默放过）。
          if u.sha256.isEmpty then missing += "ui.sha256"
        }
        val miss = missing.result()
        val manifestJson = Json.obj(
          "version" -> m.version.asJson,
          "protocolVersion" -> m.protocolVersion.asJson,
          "minClientVersion" -> m.minClientVersion.fold(Json.Null)(_.asJson),
          "minCompatibleEngine" -> m.minCompatibleEngine.fold(Json.Null)(_.asJson),
          "channel" -> m.channel.asJson
        )
        val uiJson = ui.fold(Json.Null) { u =>
          Json.obj(
            "webFingerprint" -> u.webFingerprint.fold(Json.Null)(_.asJson),
            "manifestUrl" -> u.manifestUrl.fold(Json.Null)(_.asJson),
            "sha256" -> u.sha256.fold(Json.Null)(_.asJson)
          )
        }
        val target = artifact.map(a => targetJson(m, a, platform)).getOrElse(Json.Null)
        val common = base.deepMerge(
          Json.obj(
            "target" -> target,
            "manifest" -> manifestJson,
            "ui" -> uiJson
          )
        )
        if miss.nonEmpty then
          Evaluation(
            "manifest-incomplete",
            common.deepMerge(
              Json.obj(
                "verdict" -> "manifest-incomplete".asJson,
                "missing" -> miss.asJson,
                "error" -> "release manifest is incomplete".asJson
              )
            )
          )
        else
          val a = artifact.get
          val invalidReasons = List.newBuilder[String]
          if !validHttpsUrl(a.url.getOrElse("")) then invalidReasons += "artifact.url"
          if !Sha256Re.matches(a.sha256.getOrElse("")) then invalidReasons += "artifact.sha256"
          if sizeRequired && a.sizeBytesInvalid then invalidReasons += "artifact.sizeBytes"
          val u = ui.get
          if !validHttpsUrl(u.manifestUrl.getOrElse("")) then invalidReasons += "ui.manifestUrl"
          u.sha256.foreach { s => if !Sha256Re.matches(s) then invalidReasons += "ui.sha256" }
          val bad = invalidReasons.result()
          if bad.nonEmpty then
            Evaluation(
              "verify-failed",
              common.deepMerge(
                Json.obj(
                  "verdict" -> "verify-failed".asJson,
                  "invalid" -> bad.asJson,
                  "error" -> "release manifest failed validation".asJson
                )
              )
            )
          else
            val targetVersion = m.version.stripPrefix("v")
            val curVersion = version.stripPrefix("v")
            val versionCmp = VersionCheck.compareVersions(curVersion, targetVersion)
            val fpMismatch =
              webFingerprint.exists(wf => u.webFingerprint.exists(mf => wf != mf))
            // #15 合入适配：compareVersions 现返回 Int（<0 = 有更新），非 Option。
            val hasUpdate = versionCmp < 0 || fpMismatch
            val verdict = if hasUpdate then "update-available" else "up-to-date"
            Evaluation(verdict, common.deepMerge(Json.obj("verdict" -> verdict.asJson)))

  def routes(ctx: RestApiCtx): HttpRoutes[IO] =
    import ctx.*
    HttpRoutes.of[IO] {
      case req @ POST -> Root / "update" / "client-check" =>
        withAuth(req) {
          req.as[Json].attempt.flatMap {
            case Left(_) =>
              BadRequest(
                Json.obj(
                  "ok" -> false.asJson,
                  "verdict" -> "invalid-request".asJson,
                  "error" -> "request body must be JSON".asJson
                )
              )
            case Right(body) =>
              val hc = body.hcursor
              val kindRaw = trimStr(hc, "kind").getOrElse("")
              val version = trimStr(hc, "version").getOrElse("")
              val webFingerprint = trimStr(hc, "webFingerprint")
              val platformRaw = trimStr(hc, "platform").getOrElse("")
              val kindOpt = normalizeKind(kindRaw)
              if kindOpt.isEmpty || version.isEmpty || platformRaw.isEmpty then
                BadRequest(
                  Json.obj(
                    "ok" -> false.asJson,
                    "verdict" -> "invalid-request".asJson,
                    "error" -> "kind (desktop-client|mobile-client), version and platform are required".asJson
                  )
                )
              else
                val kind = kindOpt.get
                val platform = normalizePlatform(kind, platformRaw)
                VersionCheck.fetchManifest(false).map { manifest =>
                  val ev = evaluate(manifest, kind, version, webFingerprint, platform)
                  Response[IO](Status.Ok).withEntity(ev.json)
                }
          }
        }
    }
end UpdateCheckRoutes
