package nebflow.core.secrets

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import nebflow.shared.{NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.{Files, Path}

import scala.concurrent.duration.FiniteDuration

/**
 * 密钥缺失自检与巡检（台账 #5492，2026-12-20）。
 *
 * 背景：两台机的 `<dataRoot>/secrets/` 被同形态静默清空后，stand.json 里的
 * `secret:config-…` 引用全部悬空，每个模型调用抛 `Credential reference is missing`
 * （ConfigCredentialStore.scala:76-77），而引擎没有任何一处状态面能回答「缺了几个、
 * 缺哪些」。本模块补三件事：
 *
 *   ① boot 自检（[[bootCheck]]）：解析 stand.json 全部托管引用（值零读取——只做
 *      `Files.exists` 存在性检查，绝不打开密钥文件），缺失即打一条响亮 ERROR
 *      （个数 + 引用名清单）并把快照放进内存供读数面取用；
 *   ② 运行期巡检（[[launch]]）：周期复核，从「齐」变「缺」立刻响亮告警并把当时的
 *      目录清单（文件名/大小/创建/修改时间，不含内容）落到
 *      `<dataRoot>/logs/secrets-missing-<ts>.json` 取证件；「缺」变「齐」记补回。
 *      驱动形态与 EvidenceTempSweep 同款（IO fiber，不新起常驻线程）。
 *   ③ 读数快照（[[currentSnapshot]] / [[snapshotJson]]）：`GET /api/health/secrets`
 *      的载荷源（DiskWatermark 家族形态：零凭据 + no-store）。
 *
 * 🔴 凭据纪律（与 SecretsStore 红线①同一条）：本文件任何日志、快照、取证件文件
 * 都只含 引用名/文件名/大小/时间戳——值的唯一载体是密钥文件本体，永不读出。
 */
object SecretsHealth:

  private val logger = NebflowLogger.forName("stand.secrets-health")

  /** 一次检查的不可变快照（读数面与巡检状态迁移共用）。 */
  final case class Snapshot(checkedAt: Long, refs: List[String], missingRefs: List[String]):
    def missingCount: Int = missingRefs.length

  private val currentRef = new java.util.concurrent.atomic.AtomicReference[Option[Snapshot]](None)

  /** 最新一次检查的快照（boot 自检 / 巡检写入；从未跑过 = None）。 */
  def currentSnapshot: Option[Snapshot] = currentRef.get()

  // ── 引用扫描（stand.json 全树的托管引用形状，值零读取）────────────────────

  /**
   * 收集 stand.json 里全部 `secret:config-<32hex>` 形状的字符串值（去重、按出现序）。
   * 只读配置文件本身（stand.json 不是密钥文件；提取出的形状也只是引用指针），
   * 不触碰 secrets/ 下任何文件字节。
   */
  def configRefs(root: os.Path): List[String] =
    val cfg = PathUtil.configJsonReadPath(root)
    if !Files.isRegularFile(cfg.toNIO) then Nil
    else
      try
        val parsed = io.circe.parser.parse(os.read(cfg)).toOption.getOrElse(Json.Null)
        collectRefs(parsed).distinct
      catch case _: Throwable => Nil

  private def collectRefs(j: Json): List[String] =
    j match
      case s if s.isString =>
        val v = s.asString.getOrElse("")
        if ConfigCredentialStore.isManagedReference(v) then List(v) else Nil
      case o if o.isObject => o.asObject.fold(Nil)(_.values.toList.flatMap(collectRefs))
      case a if a.isArray => a.asArray.fold(Nil)(_.toList.flatMap(collectRefs))
      case _ => Nil

  /** 托管引用名（`secret:` 前缀剥离；形状已由 isManagedReference 保证）。 */
  private def refName(ref: String): String = ref.stripPrefix("secret:")

  // ── 检查 ───────────────────────────────────────────────────────────────

  /** 存在性检查：`<root>/secrets/<name>` 是否为常规文件（零字节读取）。 */
  def check(root: os.Path): Snapshot =
    val refs = configRefs(root)
    val missing = refs.filterNot(ref => Files.isRegularFile((root / "secrets" / refName(ref)).toNIO))
    val snap = Snapshot(System.currentTimeMillis(), refs, missing)
    currentRef.set(Some(snap))
    snap

  /**
   * boot 自检腿：检查 + 缺失响亮日志。绝不抛出（boot 不因自检失败而阻断——
   * 自检是观测面，不是闸）。
   */
  def bootCheck(root: os.Path): Snapshot =
    try
      val snap = check(root)
      if snap.missingCount > 0 then
        logger.errorSync(
          s"[secrets-health] boot self-check: ${snap.missingCount} 个配置密钥文件缺失" +
            s"（共 ${snap.refs.length} 个引用），相关模型调用将失败！" +
            s"缺失引用: ${snap.missingRefs.mkString(", ")}" +
            "——已登录账号云同步时将自动尝试补配，也可在控制台横幅点「立即补配」"
        )
      else if snap.refs.nonEmpty then
        logger.infoSync(s"[secrets-health] boot self-check: ${snap.refs.length} 个配置密钥引用全部在位")
      snap
    catch
      case e: Throwable =>
        logger.warnSync(s"[secrets-health] boot self-check failed: ${e.getClass.getSimpleName}")
        Snapshot(0L, Nil, Nil)

  // ── 巡检（周期腿；状态迁移 + 取证件）────────────────────────────────────

  /**
   * 周期巡检：首轮在一个 `interval` 之后（调用方 `.start`），与 EvidenceTempSweep
   * 同形。失败只 warn，绝不断链。
   */
  def launch(root: os.Path, interval: FiniteDuration): IO[Unit] =
    def loop: IO[Unit] =
      IO.sleep(interval) *>
        IO.blocking(patrolOnce(root))
          .handleErrorWith(e => logger.warn(s"[secrets-health] patrol failed: ${e.getClass.getSimpleName}")) *>
        IO.defer(loop)
    loop

  /** 一次巡检：读上次快照 → 检查 → 状态迁移各自响亮；齐→缺额外落取证件文件。 */
  def patrolOnce(root: os.Path): Snapshot =
    patrol(root, currentRef.get())

  /**
   * 巡检核心（prev 可注入 = spec 无全局状态面）：迁移判定只看 prev 与本次检查。
   * 首跑（prev = None）只对账不打迁移日志（boot 自检已报过一次）。
   */
  private[secrets] def patrol(root: os.Path, prev: Option[Snapshot]): Snapshot =
    val snap = check(root)
    val wasMissing = prev.map(_.missingRefs.toSet).getOrElse(Set.empty)
    val nowMissing = snap.missingRefs.toSet
    val healed = wasMissing.diff(nowMissing)
    val newlyMissing = nowMissing.diff(wasMissing)
    if prev.isEmpty then
      // 巡检首跑：不打迁移日志（boot 自检已报过一次），只对账。
      ()
    else if snap.missingCount == 0 && wasMissing.nonEmpty then
      logger.infoSync(
        s"[secrets-health] 密钥缺失已恢复：此前缺失 ${wasMissing.size} 个引用现已全部在位" +
          s"（共 ${snap.refs.length} 个引用）"
      )
    else if newlyMissing.nonEmpty then
      logger.errorSync(
        s"[secrets-health] 巡检发现密钥缺失！（${snap.missingCount}/${snap.refs.length} 个引用悬空，" +
          s"其中新缺 ${newlyMissing.size} 个）模型调用将失败！缺失引用: ${snap.missingRefs.mkString(", ")}"
      )
      writeEvidence(root, snap)
    else if healed.nonEmpty then
      logger.infoSync(
        s"[secrets-health] 部分密钥已补回 ${healed.size} 个（仍缺 ${snap.missingCount} 个）: " +
          snap.missingRefs.mkString(", ")
      )
    snap

  /**
   * 取证件文件（齐→缺 时立刻落）：`<root>/logs/secrets-missing-<ts>.json`，
   * 载荷 = 时刻 + 缺失引用 + secrets 目录顶层清单（文件名/大小/创建/修改时间）。
   * 🔴 不含任何文件内容；失败只 warn（取证绝不拖垮巡检）。
   */
  private[secrets] def writeEvidence(root: os.Path, snap: Snapshot): Unit =
    try
      val logsDir = root / "logs"
      Files.createDirectories(logsDir.toNIO)
      val ts = java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"))
      val target = logsDir / s"secrets-missing-$ts.json"
      val dirListings = listSecretsDir(root)
      val payload = Json.obj(
        "at" -> System.currentTimeMillis().asJson,
        "missingRefs" -> snap.missingRefs.asJson,
        "totalRefs" -> snap.refs.length.asJson,
        "dir" -> dirListings.asJson
      )
      Files.write(target.toNIO, payload.spaces2.getBytes(StandardCharsets.UTF_8))
      logger.warnSync(s"[secrets-health] 取证件已落盘: ${target.last}（secrets 目录清单 ${dirListings.length} 项，不含内容）")
    catch
      case e: Throwable =>
        logger.warnSync(s"[secrets-health] evidence write failed: ${e.getClass.getSimpleName}")

  /** secrets 目录顶层清单：文件名 + 大小 + ctime/mtime（epoch ms）——零内容。 */
  private[secrets] def listSecretsDir(root: os.Path): List[Json] =
    val dir = root / "secrets"
    if !Files.isDirectory(dir.toNIO) then Nil
    else
      try
        os.list(dir)
          .filter(p => Files.isRegularFile(p.toNIO))
          .toList
          .sortBy(_.last)
          .map { p =>
            val attrs = Files.readAttributes(p.toNIO, classOf[BasicFileAttributes])
            Json.obj(
              "name" -> p.last.asJson,
              "size" -> attrs.size().asJson,
              "ctime" -> attrs.creationTime().toMillis.asJson,
              "mtime" -> attrs.lastModifiedTime().toMillis.asJson
            )
          }
      catch case _: Throwable => Nil

  // ── 读数面（GET /api/health/secrets 的载荷源）────────────────────────────

  /**
   * 当前快照的载荷；从未跑过自检/巡检时现查一次（读数面自足，不依赖 boot 顺序）。
   * 失败兜底为空快照（零凭据面绝不 5xx——disk 家族同款口径）。
   */
  def snapshotOrCheck(root: os.Path): IO[Json] =
    currentRef.get() match
      case Some(s) => IO.pure(snapshotJson(s))
      case None => IO.blocking(check(root)).map(snapshotJson).handleError(_ => snapshotJson(Snapshot(0L, Nil, Nil)))

  def snapshotJson(s: Snapshot): Json = Json.obj(
    "ok" -> true.asJson,
    "checkedAt" -> (if s.checkedAt == 0L then Json.Null else s.checkedAt.asJson),
    "total" -> s.refs.length.asJson,
    "missing" -> Json.obj(
      "count" -> s.missingCount.asJson,
      "refs" -> s.missingRefs.asJson
    )
  )

end SecretsHealth
