package nebflow.llm

import cats.effect.{Deferred, IO}
import nebflow.core.{AtomicJson, ExecutorRoleGate}
import nebflow.net.{FallbackHttpGet, FetchConfig, FetchError, FetchOk}
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.{LocalDate, ZoneOffset}
import java.util.concurrent.atomic.{AtomicLong, AtomicReference}

import scala.concurrent.duration.*
import scala.util.control.NonFatal

/** 按需刷新配置（默认从 `sys.props` 现场读取；测试经构造器注入）。 */
final case class ModelCatalogRefreshConfig(
  enabled: Boolean = true,
  ttlSec: Long = ModelCatalogRefreshConfig.DefaultTtlSec,
  timeoutMs: Long = ModelCatalogRefreshConfig.DefaultTimeoutMs,
  sourceUrl: String = ModelCatalog.DefaultSourceUrl,
  minEntries: Int = ModelCatalog.MinCatalogEntries
)

object ModelCatalogRefreshConfig:

  val EnabledKey = "nebflow.modelCatalog.refresh.enabled"
  val TtlSecKey = "nebflow.modelCatalog.refresh.ttlSec"
  val TimeoutMsKey = "nebflow.modelCatalog.refresh.timeoutMs"
  val SourceUrlKey = "nebflow.modelCatalog.refresh.sourceUrl"

  val DefaultTtlSec: Long = 600L
  val DefaultTimeoutMs: Long = 4000L

  /** 现场读取 4 个 `sys.props` 配置键（命名遵循 `nebflow.<域>.<键>`）。 */
  def fromSystem: ModelCatalogRefreshConfig =
    val enabled = sys.props.getOrElse(EnabledKey, "true").trim.equalsIgnoreCase("true")
    val ttlSec = sys.props.get(TtlSecKey).flatMap(_.trim.toLongOption).getOrElse(DefaultTtlSec).max(1L)
    val timeoutMs = sys.props.get(TimeoutMsKey).flatMap(_.trim.toLongOption).getOrElse(DefaultTimeoutMs).max(500L)
    val sourceUrl =
      sys.props.get(SourceUrlKey).map(_.trim).filter(_.nonEmpty).getOrElse(ModelCatalog.DefaultSourceUrl)
    ModelCatalogRefreshConfig(enabled, ttlSec, timeoutMs, sourceUrl, ModelCatalog.MinCatalogEntries)

/**
 * 模型能力目录的按需刷新编排器（provider-model-autofill 批 B2，方案 v2 §9）。
 *
 * 触发面：**仅** `POST /api/provider/model-info` 请求内、存在未命中 id 时调用
 * [[refreshIfAllowed]]。无定时器、后台轮询、启动预热或手动刷新按钮。
 *
 * 时序：总闸 `enabled` → 服务端角色门 `ExecutorRoleGate.allowed`（关闭只记
 * `noteSkipped`，本地查询照常）→ TTL（成功与失败都计入）→ 进程级 single-flight
 * （胜者 double-check 后出站一次：短超时 GET → 投影 + 数量阈值校验 → `AtomicJson`
 * 原子写 `<dataRoot>/model-catalog.json` → 热切换内存快照；失败只 warn 一行、不改
 * 缓存、不换快照、不抛给路由）。撞闸者有界等待（`timeoutMs + 2s`）后读本地。
 *
 * 刷新成功后前端透明（响应形状不变，未命中 id 仍不出现在 map 中）。
 */
object ModelCatalogRefresh:

  type Fetcher = (String, Long) => Either[FetchError, FetchOk]
  type CacheWriter = (os.Path, String) => Unit

  final case class Hooks(
    config: () => ModelCatalogRefreshConfig,
    fetch: Fetcher,
    writeCache: CacheWriter,
    clockMs: () => Long,
    gateAllowed: () => Boolean
  )

  private val logger = NebflowLogger.forName("stand.llm.model-catalog")

  private val lastAttemptAtMs = new AtomicLong(0L)
  private val ride = new AtomicReference[Deferred[IO, Unit]](null)

  @volatile private var hooksOverride: Option[Hooks] = None

  private val defaultHooks: Hooks = Hooks(
    config = () => ModelCatalogRefreshConfig.fromSystem,
    fetch = (url, timeoutMs) =>
      FallbackHttpGet.get(url, FetchConfig(timeoutMs = timeoutMs, channel = "model-catalog-refresh")),
    writeCache = (path, content) => AtomicJson.writeSync(path, content),
    clockMs = () => System.currentTimeMillis(),
    gateAllowed = () => ExecutorRoleGate.allowed
  )

  private def hooks: Hooks = hooksOverride.getOrElse(defaultHooks)

  /** 测试注入面：替换配置 / 拉取器 / 写缓存 / 时钟 / 角色门，并清空 TTL 与单飞状态。 */
  def installForTest(
    config: ModelCatalogRefreshConfig,
    fetch: Fetcher,
    clockMs: () => Long = () => System.currentTimeMillis(),
    writeCache: CacheWriter = (p, c) => AtomicJson.writeSync(p, c),
    gateAllowed: () => Boolean = () => true
  ): Unit = synchronized {
    hooksOverride = Some(Hooks(() => config, fetch, writeCache, clockMs, gateAllowed))
    lastAttemptAtMs.set(0L)
    ride.set(null)
  }

  /** 恢复生产 hooks 并清空进程内状态。 */
  def resetForTest(): Unit = synchronized {
    hooksOverride = None
    lastAttemptAtMs.set(0L)
    ride.set(null)
  }

  /** TTL 判定：未尝试（0）或距上次尝试完成 ≥ ttl 秒才允许刷新；成败皆计。 */
  def withinTtl(nowMs: Long, lastAttemptMs: Long, ttlSec: Long): Boolean =
    lastAttemptMs != 0L && nowMs - lastAttemptMs < ttlSec.max(1L) * 1000L

  /** 最近一次刷新尝试完成时刻（读数 / 测试观测缝）。 */
  def lastAttemptAt: Long = lastAttemptAtMs.get()

  /**
   * 路由入口：存在未命中 id 时调用。所有闸 / TTL / 单飞都在这里收口；任何失败都
   * 静默降级（不抛给路由）。
   */
  def refreshIfAllowed(): IO[Unit] =
    IO.defer {
      val h = hooks
      val cfg = h.config()
      if !cfg.enabled then IO.unit
      else if !h.gateAllowed() then IO.delay(ExecutorRoleGate.noteSkipped("route.provider.model-info.refresh"))
      else if withinTtl(h.clockMs(), lastAttemptAtMs.get(), cfg.ttlSec) then IO.unit
      else singleFlight(h, cfg, attempts = 0)
    }.handleErrorWith(e =>
      IO.delay(logger.warnSync(s"[model-catalog] refresh failed stage=internal exc=${e.getClass.getSimpleName}"))
    )

  private def singleFlight(h: Hooks, cfg: ModelCatalogRefreshConfig, attempts: Int): IO[Unit] =
    val cur = ride.get()
    if cur != null then
      // 撞闸者：有界等待共享结果，超时按本地结果返回（不报错）。
      cur.get.timeout((cfg.timeoutMs + 2000L).millis).attempt.void
    else
      val ticket = Deferred.unsafe[IO, Unit]
      if ride.compareAndSet(null, ticket) then
        runRefresh(h, cfg)
          .handleErrorWith(e =>
            IO.delay(logger.warnSync(s"[model-catalog] refresh failed stage=internal exc=${e.getClass.getSimpleName}"))
          )
          .guarantee(
            IO.delay(lastAttemptAtMs.set(h.clockMs())) *>
              ticket.complete(()).attempt.void *>
              IO.delay {
                ride.compareAndSet(ticket, null)
                ()
              }
          )
      else if attempts < 8 then singleFlight(h, cfg, attempts + 1)
      else IO.unit

  private def runRefresh(h: Hooks, cfg: ModelCatalogRefreshConfig): IO[Unit] =
    IO.defer {
      val now = h.clockMs()
      // double-check：胜者复核总闸 / 角色门 / TTL（防 CAS 间隙重复出站）。
      if !cfg.enabled || !h.gateAllowed() || withinTtl(now, lastAttemptAtMs.get(), cfg.ttlSec) then IO.unit
      else
        val started = now
        val host = hostOf(cfg.sourceUrl)
        IO.blocking {
          try h.fetch(cfg.sourceUrl, cfg.timeoutMs)
          catch case NonFatal(e) => Left(FetchError.Transport(e, "-"))
        }.flatMap {
          case Left(err) =>
            IO.delay(
              logger.warnSync(
                s"[model-catalog] refresh failed stage=${err.stage} host=$host elapsedMs=${elapsedSince(h, started)}"
              )
            )
          case Right(ok) => applyFetched(h, cfg, ok, host, started)
        }
    }

  private def applyFetched(
    h: Hooks,
    cfg: ModelCatalogRefreshConfig,
    ok: FetchOk,
    host: String,
    started: Long
  ): IO[Unit] =
    IO.defer {
      val body = ok.body
      val sha = sha256Hex(body)
      val fetchedAt = LocalDate.now(ZoneOffset.UTC).toString
      val projected = for
        json <- io.circe.parser.parse(body).left.map(e => s"parse:${e.message.take(80)}")
        doc <- ModelCatalog.projectRaw(json, cfg.sourceUrl, fetchedAt, sha)
      yield doc
      projected match
        case Left(reason) =>
          IO.delay(
            logger.warnSync(
              s"[model-catalog] refresh failed stage=project-invalid host=$host reason=$reason elapsedMs=${elapsedSince(h, started)}"
            )
          )
        case Right(doc) if doc.entries.size < cfg.minEntries =>
          IO.delay(
            logger.warnSync(
              s"[model-catalog] refresh failed stage=project-invalid host=$host reason=too-few-entries:${doc.entries.size}<${cfg.minEntries} elapsedMs=${elapsedSince(h, started)}"
            )
          )
        case Right(doc) =>
          val cachePath = PathUtil.dataRoot / ModelCatalog.CacheFileName
          IO.blocking {
            try h.writeCache(cachePath, doc.jsonText)
            catch
              case NonFatal(e) =>
                logger.warnSync(
                  s"[model-catalog] cache write failed path=${cachePath.last} exc=${e.getClass.getSimpleName}"
                )
          } *> IO.delay {
            ModelCatalog.installSnapshot(new ModelCatalog(doc.entries))
            logger.infoSync(
              s"[model-catalog] refreshed ids=${doc.entries.size} bytes=${ok.bytes} sha256=${sha.take(12)} leg=${ok.leg} elapsedMs=${elapsedSince(h, started)}"
            )
          }
    }

  private def elapsedSince(h: Hooks, started: Long): Long = math.max(0L, h.clockMs() - started)

  private def hostOf(url: String): String =
    try Option(java.net.URI.create(url).getHost).filter(_.nonEmpty).getOrElse("-")
    catch case NonFatal(_) => "-"

  private[llm] def sha256Hex(text: String): String =
    val md = MessageDigest.getInstance("SHA-256")
    md.digest(text.getBytes(StandardCharsets.UTF_8)).map(b => f"${b & 0xff}%02x").mkString

end ModelCatalogRefresh
