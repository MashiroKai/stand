package nebflow.net

import java.util.concurrent.atomic.{AtomicLong, AtomicReference}

import scala.util.Try

/**
 * 代理解析（单一来源在层内）——替代 `OutboundHttpClients.scala:99` 那条
 * 「`ProxySelector.getDefault()` 恒 NO_PROXY」的死路（部署 JVM 未开
 * `java.net.useSystemProxies` ⇒ 默认选择器永远看不到系统代理）。
 *
 * 解析链优先级（通用多源，**不硬编码任何端口或代理软件**）：
 *
 *   ① 显式配置（[[ProxyResolver.ConfigKey]]）；
 *   ② 标准环境变量（`HTTPS_PROXY`/`ALL_PROXY`/`HTTP_PROXY` 大小写两式 + `NO_PROXY`）；
 *   ③ 操作系统级系统代理（Windows 注册表 → WinHTTP 兜底；macOS `scutil --proxy`；
 *      Linux `gsettings`/`kreadconfig`）——实现见 [[SystemProxyDiscovery]]；
 *   ④ JVM 系统属性（`https.proxyHost`/`http.proxyHost`/`socksProxyHost` + `http.nonProxyHosts`）；
 *   ⑤ 全无 ⇒ 直连（`None`）。
 *
 * 语义红线：
 *   · 本机／局域网／P2P（Tailscale `100.64.0.0/10`）**恒直连**——绕过表判定见
 *     [[ProxyResolver.isBypassed]]；显式配置是显式用户意图，不被绕过表推翻；
 *   · 系统级探测有界超时、失败静默 `None`、绝不因系统命令缺失/权限问题炸主流程；
 *   · 探测结果 TTL 缓存（默认 30s），系统代理开关/端口变更后再次触发
 *     `proxy-failover` 会重新探测生效，无需重启；
 *   · 端点只含 host/port（URL 的 `user:pass@` 在解析处剥离）⇒ 日志/状态面零凭据；
 *   · 总闸（`nebflow.net.proxyFallback.enabled=false`）关闭时恒直连。
 */
final case class ProxyEndpoint(host: String, port: Int)

/** 解析面诊断读数（来源 + 端点 + 绕过表规模；端点永不含凭据）。 */
final case class ProxyResolutionDiagnostic(
  endpoint: Option[ProxyEndpoint],
  source: String,
  bypassEntries: Int,
  notes: List[String] = Nil
):
  def endpointDisplay: String = endpoint.fold("-")(ep => s"${ep.host}:${ep.port}")

  def summary: String =
    val base = s"source=$source endpoint=$endpointDisplay bypass=$bypassEntries"
    if notes.isEmpty then base else s"$base notes=${notes.mkString("|")}"

trait ProxyResolver:
  /** `None` = 无可用代理 ⇒ 直连。有 TTL 缓存；调用方只在备腿选择时咨询。 */
  def resolve: Option[ProxyEndpoint]

  /**
   * 目标主机感知的解析：命中绕过表（`NO_PROXY`/`ProxyOverride`/`ExceptionsList`/
   * `ignore-hosts`/`http.nonProxyHosts`）或恒直连类（回环/私网/P2P）⇒ `None`（走直连）。
   * 缺省实现 = [[resolve]]（无绕过语义的桩保持原样）。
   */
  def resolveFor(host: String): Option[ProxyEndpoint] = resolve

  /**
   * 最近一次解析的来源读数（诊断/`/api/neblink/status`）。缺省实现**不咨询**
   * [[resolve]]（保持「直连健康时解析器零咨询」的可观测性承诺）；生产解析器覆写为
   * 读自身缓存绑定。
   */
  def describe: ProxyResolutionDiagnostic =
    ProxyResolutionDiagnostic(None, SystemProxyDiscovery.Source.None, 0)

object ProxyResolver:

  /** 外部源读取缝：变量名 → 原始值。生产 = `reg query`；spec = 注入桩。 */
  type RegistryQuery = SystemProxyDiscovery.RegistryQuery

  /** 外部命令读面（macOS/Linux/WinHTTP 腿；spec 注入桩）。 */
  type CommandRunner = SystemProxyDiscovery.CommandRunner

  /**
   * 显式配置键（裁定 2026-12-01 验收更名：同族现有键都带 `nebflow.` 前缀——
   * `nebflow.neblink.directConnect` / `nebflow.neblink.proxyFallback` / 本层总闸
   * `nebflow.net.proxyFallback.enabled`）。未上线，不留旧键别名。
   */
  val ConfigKey: String = "nebflow.neblink.relay.proxyUrl"

  /** 总闸（作者令「配置项可整体关闭」）。 */
  def enabled: Boolean =
    sys.props.getOrElse("nebflow.net.proxyFallback.enabled", "true").toBoolean

  /** 代理地址解析（凭据剥离后只剩 host/port）。 */
  def parseProxyAuthority(s: String): Option[ProxyEndpoint] = SystemProxyDiscovery.parseAuthority(s)

  /** Windows `ProxyServer` 值解析（单值 + 协议映射段，按目标 scheme 取段）。 */
  def parseRegistryProxyServer(raw: String, targetScheme: String = "wss"): Option[ProxyEndpoint] =
    SystemProxyDiscovery.parseWindowsProxyServer(raw, targetScheme)

  /** `ProxyEnable` 取值判定（`0x1`/`1` = 开）。 */
  def parseRegistryEnabled(raw: String): Boolean = SystemProxyDiscovery.parseWindowsEnabled(raw)

  /** 绕过表判定（恒直连类 + 绕过表同构语义）。 */
  def isBypassed(host: String, bypass: Iterable[String]): Boolean =
    SystemProxyDiscovery.isBypassed(host, bypass)

  /**
   * 纯解析链（spec 直测）：显式配置 → 环境变量 → Windows 注册表 → JVM 系统属性 → None。
   *
   * 注册表腿：`ProxyEnable=1` 且 `ProxyServer` 在场才可用；`AutoConfigURL`（PAC）在场
   * ⇒ 静态不可判定 ⇒ 不可用（既有裁定 2026-12-01 23:18，spec 钉死）。
   * 任何一段解析失败降级到下一段，绝不抛出。
   *
   * @param targetHost
   *   `Some` ⇒ 追加绕过表过滤（回环/私网/P2P 与绕过表命中一律直连）。
   * @param jvmProps
   *   缺省空（既有 spec 的纯解析链行为不变）；生产腿注入真实系统属性。
   */
  def resolveChain(
    configUrl: Option[String],
    env: Map[String, String],
    registry: RegistryQuery,
    targetScheme: String = "wss",
    targetHost: Option[String] = None,
    jvmProps: Map[String, String] = Map.empty
  ): Option[ProxyEndpoint] =
    val binding: Option[ProxyBinding] =
      configUrl
        .flatMap(SystemProxyDiscovery.parseAuthority)
        .map(ep => ProxyBinding(ep, SystemProxyDiscovery.Source.ExplicitConfig))
        .orElse(SystemProxyDiscovery.fromEnvironment(env))
        .orElse(SystemProxyDiscovery.fromWindowsRegistry(registry, targetScheme))
        .orElse(SystemProxyDiscovery.fromJvmProperties(jvmProps))
    filterForHost(binding, targetHost).map(_.endpoint)

  /** 跨平台全链（含 OS 探测与 WinHTTP/桌面代理腿）——生产面与 spec 共用的唯一实现。 */
  def discover(
    configUrl: Option[String],
    env: Map[String, String],
    registry: RegistryQuery,
    run: CommandRunner,
    platform: Platform = Platform.current,
    targetScheme: String = "wss",
    jvmProps: => Map[String, String] = Map.empty
  ): Option[ProxyBinding] =
    configUrl
      .flatMap(SystemProxyDiscovery.parseAuthority)
      .map(ep => ProxyBinding(ep, SystemProxyDiscovery.Source.ExplicitConfig))
      .orElse(SystemProxyDiscovery.fromEnvironment(env))
      .orElse(SystemProxyDiscovery.detectOs(platform, registry, run, targetScheme))
      .orElse(SystemProxyDiscovery.fromJvmProperties(jvmProps))

  private def filterForHost(binding: Option[ProxyBinding], targetHost: Option[String]): Option[ProxyBinding] =
    (binding, targetHost) match
      case (Some(b), Some(h)) =>
        // 显式配置是显式用户意图，不被绕过表推翻；系统级发现（环境/OS/JVM）必须尊重绕过表。
        if b.source == SystemProxyDiscovery.Source.ExplicitConfig then Some(b)
        else if SystemProxyDiscovery.isBypassed(h, b.bypass) then None
        else Some(b)
      case _ => binding

  /**
   * 进程级共享解析器（生产装配点）：显式配置/环境变量**每次现读**（零成本、改配置
   * 即生效），OS 级探测按 TTL 缓存（避免每次拨号都起子进程）。
   *
   * 注入面与既有 spec 兼容：`configUrl` / `registryQuery` 语义不变；新增
   * `platform` / `commandRunner` / `jvmProps` 端点（缺省 = 真实平台与真实系统属性）。
   */
  def production(
    ttlMs: Long = 30_000L,
    configUrl: => Option[String] = sys.props.get(ConfigKey),
    registryQuery: RegistryQuery = SystemProxyDiscovery.liveRegistryQuery,
    platform: Platform = Platform.current,
    commandRunner: CommandRunner = SystemProxyDiscovery.productionRunner,
    jvmProps: => Map[String, String] = sys.props.toMap,
    env: Map[String, String] = sys.env
  ): ProxyResolver = new ProxyResolver:
    private val cacheStamp = new AtomicLong(0L)
    private val cachedOs = new AtomicReference[Option[ProxyBinding]](None)

    /** OS 级探测（TTL 缓存；探测失败静默 `None`，绝不抛出）。 */
    private def osDiscovery(): Option[ProxyBinding] =
      val now = System.currentTimeMillis()
      val stamp = cacheStamp.get()
      if stamp != 0L && now - stamp < ttlMs then cachedOs.get()
      else
        val fresh = Try(SystemProxyDiscovery.detectOs(platform, registryQuery, commandRunner)).toOption.flatten
        // 并发刷新的良性竞态：多探测一次而已（TTL 窗口内收敛）。
        cachedOs.set(fresh)
        cacheStamp.set(now)
        fresh

    /** 完整绑定：显式配置 → 环境变量 → OS 探测（缓存）→ JVM 属性。 */
    private def binding: Option[ProxyBinding] =
      if !enabled then None
      else
        configUrl
          .flatMap(SystemProxyDiscovery.parseAuthority)
          .map(ep => ProxyBinding(ep, SystemProxyDiscovery.Source.ExplicitConfig))
          .orElse(SystemProxyDiscovery.fromEnvironment(env))
          .orElse(osDiscovery())
          .orElse(Try(SystemProxyDiscovery.fromJvmProperties(jvmProps)).toOption.flatten)

    def resolve: Option[ProxyEndpoint] = binding.map(_.endpoint)

    override def resolveFor(host: String): Option[ProxyEndpoint] =
      filterForHost(binding, Some(host)).map(_.endpoint)

    override def describe: ProxyResolutionDiagnostic =
      val b = binding
      ProxyResolutionDiagnostic(
        b.map(_.endpoint),
        b.map(_.source).getOrElse(SystemProxyDiscovery.Source.None),
        b.map(_.bypass.size).getOrElse(0),
        if b.isEmpty && platform == Platform.Windows && registryQuery("AutoConfigURL").exists(_.trim.nonEmpty)
        then List("pac-unresolved")
        else Nil
      )

  /** 进程级单例（生产唯一实例：避免每次 REST 拨号都起一次系统探测子进程）。 */
  lazy val shared: ProxyResolver = production()

end ProxyResolver
