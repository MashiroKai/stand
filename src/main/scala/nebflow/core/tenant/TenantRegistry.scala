package nebflow.core.tenant

import io.circe.Json
import io.circe.generic.semiauto.deriveCodec
import io.circe.parser.parse as jsonParse
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.shared.{Branding, Defaults, InstanceScope, NebflowLogger, PathUtil}

/**
 * 租户登记表（多租户阶段 1 B2 批，2026-12-23；项 2/3/4，裁定 1/2/11）。
 *
 * 机器根 `tenants.json` 一份：除「活跃租户」（active-account 指针或默认根，保留
 * 6138、不写 `port` 键）之外的每一条并行租户实例一行
 * `{name, dir, root, port, host, autostart, slotDeviceId}`：
 *  - `root` = 租户根**任意绝对路径**（裁定 11：阶段 0 临时根原路径登记，不迁入
 *    `accounts/`；账号档租户 = `accounts/<dir>`，`dir` 记目录名）；
 *  - `port` = 网关口：`stand tenant add` 从 [6141, 6199] 取**最小空闲**（作者默认①），
 *    占用集合 = 登记表所有 `port` ∪ 各租户根 `stand.json` 现有 `port` 键 ∪ 两个品牌
 *    缺省口（6138 = 活跃租户保留、6140 = 另一品牌预留）；显式 `--port` 过同一冲突检查；
 *  - `host` = 网关绑定 host：add 默认写 `127.0.0.1`（B7 迁移写法：存量根零变化，
 *    新租户默认回环），`stand tenant set-host` 手工放开。
 *
 * 回滚口径：删 `tenants.json` 即回单实例行为；租户 `stand.json` 多出的 `port`/`host`
 * 键对单实例无副作用（`InstanceScope` 只读 `port` 键）。端口回收 = 删登记行即回收
 * （占用集合每次现场计算，无租约残留）。
 *
 * stage-0 临时根（任意绝对路径）启动后机器根 = 自身，读不到宿主登记表：
 * `stand tenant start` 给子进程带 `<PREFIX>_TENANT_HOST_ROOT` 显式提示
 * （[[hostMachineRoot]] 读它，缺省回落当前机器根；默认不启用 —— 只有 tenant start
 * 的子进程拿得到）。EnrollGuard 白名单（设计 §4.12 阶段 1）与一切「宿主根视角」
 * 的登记表读数都经这里取宿主机器根，禁各写一份。
 *
 * 损坏档（读不开）方向：**端口分配面拒绝**（fail-closed，绝不覆盖写）；白名单读数
 * 按「未登记」处理（fail-closed，宁拒不误放）。缺失 = 空表（首次使用零迁移）。
 */
final case class TenantEntry(
  name: String,
  dir: String,
  root: String,
  port: Int,
  host: String,
  autostart: Boolean,
  slotDeviceId: Option[String]
)

object TenantRegistry:
  private val logger = NebflowLogger.forName("stand.tenant.registry")

  val FileName: String = "tenants.json"
  private val FormatVersion: Int = 1

  /** 新租户自动分配端口区间（作者默认①）：[6141, 6199] 取最小空闲。 */
  val PortRangeStart: Int = 6141
  val PortRangeEnd: Int = 6199

  /** 新租户默认绑定 host（B7 迁移写法：默认回环；对外用 set-host / GATEWAY_HOST）。 */
  val DefaultHost: String = "127.0.0.1"

  /** 宿主登记表 env 提示名（`stand tenant start` 写给子进程；品牌双前缀同 [[Branding.env]]）。 */
  val HostRootEnvSuffix: String = "TENANT_HOST_ROOT"

  given io.circe.Codec[TenantEntry] = deriveCodec

  // ── 落点与宿主根 ─────────────────────────────────────────────────────────

  def path(machineRoot: os.Path): os.Path = machineRoot / FileName

  /**
   * 宿主机器根（子进程视角）：`<PREFIX>_TENANT_HOST_ROOT` 显式提示（tenant start
   * 注入）> 当前机器根。提示路径不存在时静默回落（提示失效不该放大成启动失败）。
   */
  def hostMachineRoot: os.Path =
    hostRootOverrideForTests
      .orElse(
        Branding
          .env(HostRootEnvSuffix)
          .map(_.trim)
          .filter(_.nonEmpty)
          .map(p => os.Path(p, os.pwd))
          .filter(os.isDir)
      )
      .getOrElse(PathUtil.machineRoot)

  /**
   * 测试缝（[[nebflow.neblink.identity.EnrollGuard.explicitAllowOverrideForTests]]
   * 同一纪律：读真实 env 会随本机 User/Machine 级漂移，判据必须确定；测试进程内
   * 串行 ⇒ var 缝安全）。`None` = 生产语义（env 提示）。
   */
  private[nebflow] var hostRootOverrideForTests: Option[os.Path] = None

  // ── 读（缺失 = 空表；损坏 = Left）────────────────────────────────────────

  private def readExact(machineRoot: os.Path): Either[String, List[TenantEntry]] =
    val p = path(machineRoot)
    if !os.exists(p) then Right(Nil)
    else
      jsonParse(os.read(p)).toOption
        .flatMap(_.hcursor.downField("tenants").as[List[TenantEntry]].toOption)
        .toRight(s"$p is unreadable (corrupt JSON or wrong shape)")

  /** 宽容读（list 等展示面）：缺失/损坏 = 空 + 一条 WARN（分配/白名单腿不走这里）。 */
  def list(machineRoot: os.Path): List[TenantEntry] =
    readExact(machineRoot) match
      case Right(list) => list
      case Left(err) =>
        logger.warnSync(s"[tenant] $err — serving as an empty registry (allocation/enroll legs refuse)")
        Nil

  def find(machineRoot: os.Path, name: String): Option[TenantEntry] =
    list(machineRoot).find(_.name == name)

  // ── 端口 ─────────────────────────────────────────────────────────────────

  /** 两个品牌缺省口 = 永久占用（6138 活跃租户保留；6140 另一品牌预留）。 */
  private val ReservedPorts: Set[Int] = Set(Defaults.GatewayPort, Defaults.NebflowBrandGatewayPort)

  /** 租户根 `stand.json` 现有 `port` 键（缺失/坏档 = 跳过；登记表 `port` 是权威）。 */
  private[tenant] def rootConfigPort(root: os.Path): Option[Int] =
    val cfg = PathUtil.configJsonReadPath(root)
    if !os.exists(cfg) then None
    else jsonParse(os.read(cfg)).toOption.flatMap(_.hcursor.get[Int]("port").toOption)

  /** 占用集合的登记表内贡献（各已登记租户根的 `stand.json` port 键，防手改漂移）。 */
  private def portsFromRootConfigs(tenants: List[TenantEntry]): Set[Int] =
    tenants.flatMap(t => rootConfigPort(os.Path(t.root, os.pwd))).toSet

  /** 占用集合（唯一口径）：登记表 port ∪ 各租户根 stand.json port ∪ 品牌缺省口。 */
  def occupiedPorts(machineRoot: os.Path): Either[String, Set[Int]] =
    readExact(machineRoot).map { tenants =>
      tenants.map(_.port).toSet ++ portsFromRootConfigs(tenants) ++ ReservedPorts
    }

  /**
   * 纯分配核（spec 直测）：`explicit` 给定 ⇒ 合法性 + 保留口 + 冲突三查；否则
   * [6141, 6199] 取最小空闲，耗尽 ⇒ Left。
   */
  def allocate(occupied: Set[Int], explicit: Option[Int]): Either[String, Int] =
    explicit match
      case Some(p) =>
        if p <= 0 || p > 65535 then Left(s"port $p is not a valid TCP port")
        else if ReservedPorts.contains(p) then
          Left(s"port $p is reserved (brand default gateway ports are never leased to tenants)")
        else if occupied.contains(p) then Left(s"port $p is already occupied")
        else Right(p)
      case None =>
        (PortRangeStart to PortRangeEnd).find(p => !occupied.contains(p)).toRight {
          s"no free port in [$PortRangeStart, $PortRangeEnd] — every port is leased or reserved"
        }

  // ── 写 ───────────────────────────────────────────────────────────────────

  private def write(machineRoot: os.Path, tenants: List[TenantEntry]): Unit =
    AtomicJson.writeSyncRestricted(
      path(machineRoot),
      Json.obj("version" -> Json.fromInt(FormatVersion), "tenants" -> tenants.asJson).spaces2
    )

  /**
   * 租户根 `stand.json` 顶层 `port`/`host` 键：读走 dual-read 惯例
   * （[[PathUtil.configJsonReadPath]]），写走品牌文件名 + 原子写
   * （[[PathUtil.configJsonWritePath]]）。其余键原样保留。
   */
  def writeRootPortAndHost(root: os.Path, port: Int, host: String): Either[String, Unit] =
    val readPath = PathUtil.configJsonReadPath(root)
    val writePath = PathUtil.configJsonWritePath(root)
    val base: io.circe.JsonObject =
      (if os.exists(readPath) then jsonParse(os.read(readPath)).toOption else None)
        .flatMap(_.asObject)
        .getOrElse(io.circe.JsonObject.empty)
    val updated = base.add("port", Json.fromInt(port)).add("host", Json.fromString(host))
    try
      AtomicJson.writeSyncRestricted(writePath, Json.fromJsonObject(updated).spaces2)
      Right(())
    catch case e: Exception => Left(s"failed to write $writePath: ${e.getMessage}")

  // ── 操作 ─────────────────────────────────────────────────────────────────

  /**
   * 登记一个租户：查重（name / 归一化 root）→ 分配端口（占用集合 = 登记表 port ∪
   * 已登记租户根配置 port ∪ **被登记根本身**现有 port 键（自占）∪ 品牌缺省口）→
   * 写租户根 `stand.json`（先于登记表：失败则整单中止，不产生半登记）→ 追加登记表。
   * 写序 ⇒ 可能留下「根有 port 键、登记表无行」的孤儿键（无害：InstanceScope 只读它；
   * 重登记时自占保证旧口不被再租，传同一个显式 `--port` 即收敛）。
   */
  def add(
    machineRoot: os.Path,
    name: String,
    dir: String,
    root: os.Path,
    autostart: Boolean,
    explicitPort: Option[Int]
  ): Either[String, TenantEntry] =
    for
      tenants <- readExact(machineRoot)
      _ <- if tenants.exists(_.name == name) then Left(s"tenant '$name' is already registered") else Right(())
      dup = tenants.find(e => InstanceScope.samePath(e.root, root.toString))
      _ <- dup match
        case Some(e) => Left(s"root $root is already registered as tenant '${e.name}'")
        case None => Right(())
      // 被登记根本身的 `stand.json` port 键也算占用（自占）：带旧口的既有根重登记时
      // 不得把旧口再租出去；登记为权威，writeRootPortAndHost 随后改写为新租的口。
      occupied = tenants.map(_.port).toSet ++ portsFromRootConfigs(tenants) ++ rootConfigPort(
        root
      ).toSet ++ ReservedPorts
      port <- allocate(occupied, explicitPort)
      entry = TenantEntry(name, dir, root.toString(), port, DefaultHost, autostart, None)
      _ <- writeRootPortAndHost(root, port, DefaultHost)
      _ <-
        try
          write(machineRoot, tenants :+ entry)
          Right(())
        catch case e: Exception => Left(s"failed to write ${path(machineRoot)}: ${e.getMessage}")
    yield entry

  /** 删登记行（端口即时回收；租户根数据与 `stand.json` 键原样保留）。 */
  def remove(machineRoot: os.Path, name: String): Either[String, Unit] =
    for
      tenants <- readExact(machineRoot)
      _ <- if !tenants.exists(_.name == name) then Left(s"tenant '$name' is not registered") else Right(())
      _ <-
        try
          write(machineRoot, tenants.filterNot(_.name == name))
          Right(())
        catch case e: Exception => Left(s"failed to write ${path(machineRoot)}: ${e.getMessage}")
    yield ()

  /** 切 host：登记表与租户根 `stand.json` 同步更新（`port` 键保持登记值）。 */
  def setHost(machineRoot: os.Path, name: String, host: String): Either[String, TenantEntry] =
    for
      tenants <- readExact(machineRoot)
      entry <- tenants
        .find(_.name == name)
        .toRight(s"tenant '$name' is not registered")
      _ <- writeRootPortAndHost(os.Path(entry.root, os.pwd), entry.port, host)
      updated = entry.copy(host = host)
      _ <-
        try
          write(machineRoot, tenants.map(t => if t.name == name then updated else t))
          Right(())
        catch case e: Exception => Left(s"failed to write ${path(machineRoot)}: ${e.getMessage}")
    yield updated

  // ── 白名单读数（EnrollGuard 消费）────────────────────────────────────────

  /** `root` 是否已登记（归一化路径比对；登记表缺失/损坏 = 未登记，fail-closed）。 */
  def isRegisteredRoot(root: os.Path, machineRoot: os.Path): Boolean =
    readExact(machineRoot) match
      case Right(tenants) => tenants.exists(e => InstanceScope.samePath(e.root, root.toString))
      case Left(_) => false

  /** 当前进程的有效根是否已登记（宿主根视角经 [[hostMachineRoot]]）。 */
  def isRegisteredHere: Boolean = isRegisteredRoot(PathUtil.dataRoot, hostMachineRoot)

end TenantRegistry
