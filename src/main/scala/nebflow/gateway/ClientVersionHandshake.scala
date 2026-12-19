package nebflow.gateway

import cats.effect.IO
import cats.effect.syntax.all.*
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.Version as EngineVersion
import nebflow.core.hotupdate.{FleetUpdate, ReleaseManifest, VersionCheck}
import org.http4s.*
import org.typelevel.ci.CIString

import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}

/**
 * 客户端版本握手面（去主机化与设备级控制台设计稿 §6.1「老客户端兼容 + 提示升级」，
 * 作者 2026-12-05 17:36 裁定逐字：「加版本握手，能提示升级」；段 1 ①「协议版本与
 * 兼容窗口」，作者 2026-12-18 裁定⑤「兼容窗口 = 最近 2 个次版本」）。
 *
 * 为什么需要它：设计稿要求老客户端**不硬拦、不给 401 裸错**，只给一句可读的
 * 「请升级」；引擎侧的一切版本判定因此只在这一个读点给出。
 *
 * 四条铁律（本文件的存在边界，逐条对应验收）：
 *  1. **缺头即老客户端**：不带 [[HeaderName]] 的请求 ⇒ 按老客户端处理（`reported:null`
 *     ∧ `upgrade:true`，**只加不删**：老客户端不认识 `clientCompat` 就忽略），HTTP 仍 200
 *     —— 旧壳（无版本头）连新引擎能启动并收到升级提示，绝不 401 / 4xx。
 *  2. **只加不删**：带头的请求在 `/api/health` 载荷里**并一个键** [[Key]]，既有键名/
 *     字段语义一字不改；`clientCompat` 原有 `{min, latest, reported, upgrade}` 四键
 *     保留，段 1 加法并 `protocolVersion` / `minCompatibleEngine` / `window`。
 *  3. **判定不猜**：客户端版本与服务端窗口下界的比较走
 *     [[nebflow.Version.compareVersions]]，任一侧不可解析（`dev` 构建回退串、
 *     未来换形态）⇒ 不提示（`upgrade=false`）。假阳（把正常客户端报成老版本）比漏报更糟。
 *  4. **窗口由发布清单声明、不在客户端硬编码**：窗口下界 = 统一发布清单的
 *     `minClientVersion`（与 `minCompatibleEngine` / `protocolVersion` 同一份）；
 *     引擎从既有清单读取路径（[[VersionCheck.fetchManifest]]）取，**读不到时缺省 =
 *     引擎自身版本**并只记一行 INFO。客户端只读握手回包，不写死窗口常量。
 *
 * 缓存：`/api/health` 是高频读点，清单网络读不得每拍一次。[[fetchWindow]] 是唯一
 * 网络刷新点（GatewayMain 启动 prewarm + 缓存过期后台刷新），[[currentWindow]] 只读
 * 内存快照；缓存未命中 ⇒ 直接用缺省窗口（= 旧行为），绝不阻塞握手读点。
 */
object ClientVersionHandshake:

  /** 客户端自报版本请求头（缺头 = 老客户端腿）。 */
  val HeaderName: String = "X-Nf-Client-Version"

  /** 服务端在 `/api/health` 载荷里并出的读数组（仅带头的请求可见）。 */
  val Key: String = "clientCompat"

  /** 兼容窗口快照（发布清单声明；缺省窗口 = 引擎自身版本）。 */
  final case class CompatWindow(
    minClientVersion: String,
    protocolVersion: Int,
    minCompatibleEngine: String,
    minorVersions: Option[Int]
  )

  /** 缺省窗口：读不到发布清单（或清单缺字段）时的兜底 = 引擎自身版本（旧行为）。 */
  def fallbackWindow: CompatWindow =
    CompatWindow(
      minClientVersion = EngineVersion.string,
      protocolVersion = FleetUpdate.Protocol,
      minCompatibleEngine = EngineVersion.string,
      minorVersions = None
    )

  /**
   * 从发布清单解析窗口（纯函数）。清单缺字段逐项落回缺省：
   *  - `minClientVersion` 缺 ⇒ 引擎自身版本；
   *  - `protocolVersion` 缺 ⇒ `FleetUpdate.Protocol`（基线 1）；
   *  - `minCompatibleEngine` 缺 ⇒ 引擎自身版本；
   *  - `minorVersions` = 清单下界与当前引擎版本间跨过的次版本数（可解析才给值，
   *    体现「最近 2 个次版本」政策，不在代码里写死 2）。
   */
  def windowFromManifest(m: Option[ReleaseManifest]): CompatWindow =
    val minV = m.flatMap(_.minClientVersion).getOrElse(EngineVersion.string)
    CompatWindow(
      minClientVersion = minV,
      protocolVersion = m.map(_.protocolVersion).getOrElse(FleetUpdate.Protocol),
      minCompatibleEngine = m.flatMap(_.minCompatibleEngine).getOrElse(EngineVersion.string),
      minorVersions = minorSpan(minV, EngineVersion.string)
    )

  /** 版本串 `a` → `b` 的次版本跨度（同首段才可比；不可解析 ⇒ None）。 */
  private[gateway] def minorSpan(a: String, b: String): Option[Int] =
    def core(raw: String): Option[List[Long]] =
      val s = raw.trim.stripPrefix("v").takeWhile(_ != '-')
      val parts = s.split('.').toList
      if parts.length < 2 then None
      else
        val nums = parts.map(_.toLongOption)
        if nums.forall(_.isDefined) then Some(nums.flatten) else None
    for
      x <- core(a)
      y <- core(b)
      if x.head == y.head
    yield math.max(0, (y(1) - x(1)).toInt)

  /** 服务端声明的最低可接受客户端版本（缺省窗口口径，供旧调用方兼容）。 */
  def minClientVersion: String = fallbackWindow.minClientVersion

  private val log = nebflow.shared.NebflowLogger.forName("stand.gateway.ClientVersionHandshake")

  // ── 窗口缓存（清单声明；唯一网络刷新点 = fetchWindow）────────────────────
  private final case class CacheEntry(url: String, atMs: Long, window: CompatWindow)
  private val cacheRef = new AtomicReference[Option[CacheEntry]](None)
  private val refreshInFlight = new AtomicBoolean(false)
  private val loggedFallbackFor = new AtomicReference[String]("")
  private val CacheTtlMs: Long = 60_000L

  private def stripQuery(url: String): String = url.takeWhile(_ != '?')

  /** 仅测试用：清空窗口缓存与「已记兜底」闩，避免用例间串味。 */
  private[gateway] def resetCompatWindowCache(): Unit =
    cacheRef.set(None)
    loggedFallbackFor.set("")

  /**
   * 同步刷新窗口（唯一网络读点）：读统一发布清单 → 解析 → 写缓存。
   * 读不到（不可达 / schema 不认识 / 无 `minClientVersion`）⇒ 缺省窗口 + 只记一行 INFO
   * （同一 URL 只记一次，避免每次刷新都刷一行）。
   */
  def fetchWindow(beta: Boolean = false): IO[CompatWindow] =
    IO(VersionCheck.manifestUrl(beta)).flatMap { url =>
      VersionCheck.fetchManifest(beta).flatMap { maybe =>
        val fellBack = maybe.isEmpty || maybe.exists(_.minClientVersion.isEmpty)
        val w = windowFromManifest(maybe)
        val logFallback: IO[Unit] =
          if fellBack then
            val key = stripQuery(url)
            IO(loggedFallbackFor.getAndSet(key)).flatMap { prev =>
              if prev != key then
                log.info(
                  s"client compat window: release manifest unavailable/minClientVersion absent at $key — " +
                    s"falling back to engine version ${EngineVersion.string}"
                )
              else IO.unit
            }
          else IO.unit
        logFallback.as {
          cacheRef.set(Some(CacheEntry(url, System.currentTimeMillis(), w)))
          w
        }
      }
    }

  /** 后台刷新（缓存过期后触发；失败静默 = 继续用旧快照）。 */
  private def refreshInBackground(url: String): IO[Unit] =
    if !refreshInFlight.compareAndSet(false, true) then IO.unit
    else
      IO(VersionCheck.fetchRaw(url))
        .flatMap(raw => IO(raw.flatMap(ReleaseManifest.parse)))
        .flatMap { maybe =>
          val w = windowFromManifest(maybe)
          cacheRef.set(Some(CacheEntry(url, System.currentTimeMillis(), w)))
          val fellBack = maybe.isEmpty || maybe.exists(_.minClientVersion.isEmpty)
          if fellBack then
            val key = stripQuery(url)
            IO(loggedFallbackFor.getAndSet(key)).flatMap { prev =>
              if prev != key then
                log.info(
                  s"client compat window: release manifest unavailable/minClientVersion absent at $key — " +
                    s"falling back to engine version ${EngineVersion.string}"
                )
              else IO.unit
            }
          else IO.unit
        }
        .attempt
        .void
        .guarantee(IO(refreshInFlight.set(false)))

  /** 当前窗口快照（只读内存；未命中或过期 ⇒ 缺省窗口 + 过期触发后台刷新）。 */
  def currentWindow: IO[CompatWindow] =
    IO(VersionCheck.manifestUrl(false)).flatMap { url =>
      val now = System.currentTimeMillis()
      cacheRef.get() match
        case Some(e) if e.url == url && now - e.atMs < CacheTtlMs => IO.pure(e.window)
        case Some(e) if e.url == url =>
          refreshInBackground(url).start.as(e.window)
        case _ => IO.pure(fallbackWindow)
    }

  /** 启动预热（GatewayMain 调用；非阻塞，失败沿用缺省窗口）。 */
  def prewarm: IO[Unit] = fetchWindow(false).void.attempt.void

  /** 请求头读数（缺头 / 空白 / 超长 ⇒ None = 老客户端腿）。 */
  def reported(req: Request[IO]): Option[String] =
    req.headers.headers
      .find(_.name == CIString(HeaderName))
      .map(_.value.trim)
      .filter(v => v.nonEmpty && v.length <= 64)

  /**
   * 「客户端低于窗口下界（超窗）」判定单点（比较器 + 不可解析 ⇒ false）。
   * `upgrade = true` 只在「客户端版本可解析 ∧ 低于窗口下界」时成立；
   * 窗口内（≥ min）/ 相等 / 更高 / 任一侧不可解析 ⇒ false（前端窗口内静默）。
   */
  def isOutdated(reported: String, window: CompatWindow = fallbackWindow): Boolean =
    EngineVersion.compareVersions(reported, window.minClientVersion).exists(_ < 0)

  /**
   * 相容读数（纯函数）：`{min, latest, reported, upgrade, protocolVersion,
   * minCompatibleEngine, window}`。`latest` = 本引擎伺服的前端版本（升级目标）。
   * `reported = None`（缺头 = 老客户端）⇒ `reported:null` ∧ `upgrade:true`。
   */
  def compatJson(reported: Option[String], window: CompatWindow): Json =
    val outdated = reported match
      case None => true
      case Some(v) => isOutdated(v, window)
    Json.obj(
      "min" -> window.minClientVersion.asJson,
      "latest" -> EngineVersion.string.asJson,
      "reported" -> reported.fold(Json.Null)(_.asJson),
      "upgrade" -> outdated.asJson,
      "protocolVersion" -> window.protocolVersion.asJson,
      "minCompatibleEngine" -> window.minCompatibleEngine.asJson,
      "window" -> Json.obj(
        "min" -> window.minClientVersion.asJson,
        "latest" -> EngineVersion.string.asJson,
        "minorVersions" -> window.minorVersions.fold(Json.Null)(_.asJson)
      )
    )

  /** 旧签名保留（缺省窗口），调用方零改动。 */
  def compatJson(reported: String): Json = compatJson(Some(reported), fallbackWindow)

  /** 一行记录（INFO 级：老客户端是正常形态，不硬拦）。请求头已由 [[reported]] 裁剪。 */
  def record(reported: String, req: Request[IO], window: CompatWindow = fallbackWindow): IO[Unit] =
    val verdict = if isOutdated(reported, window) then "upgrade" else "ok"
    log.info(
      s"client version handshake: reported=$reported min=${window.minClientVersion} " +
        s"protocol=${window.protocolVersion} verdict=$verdict path=${req.uri.path.renderString}"
    )

  /**
   * 完整腿：读窗口快照 + 判定 + 返回待并键。
   * 缺头 ⇒ 老客户端（`upgrade:true`，不记握手行——不让每个无头健康探针刷日志）。
   */
  def readout(req: Request[IO]): IO[Json] =
    currentWindow.flatMap { w =>
      reported(req) match
        case None => IO.pure(Json.obj(Key -> compatJson(None, w)))
        case Some(v) =>
          record(v, req, w).as(Json.obj(Key -> compatJson(Some(v), w)))
    }
end ClientVersionHandshake
