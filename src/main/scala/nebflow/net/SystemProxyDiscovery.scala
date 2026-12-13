package nebflow.net

import java.util.concurrent.TimeUnit

import scala.jdk.CollectionConverters.*
import scala.util.Try

/**
 * 通用系统代理发现（跨平台、多源、零硬编码端口／代理软件）。
 *
 * 作者令（2026-12-13 20:36）：「再加上做通用的代理识别，不要是只针对于我们特定场景的」。
 * 现场缺陷（已实测，本支红转绿的基点）：`ProxyResolver.windowsRegistryQuery` 只认
 * `REG_SZ` 行，而本机 `ProxyEnable` 是 `REG_DWORD 0x1` ⇒ 开关键恒读成 `None` ⇒
 * 解析链整条短路 ⇒ `conn-event … detail=no-proxy-resolved` 永久刷屏，
 * `restNetwork.leg` 卡在 `direct`、`viaProxy` 恒 `-` ⇒ NebLink/Relay 长期断连。
 *
 * 本文件把这套「从哪找代理」的知识从单一 Windows 分支提升为**跨平台多源发现链**，
 * 供 `ProxyResolver` 与其余出站面共用（不再每处各写一套）：
 *
 *   ① 显式配置（`nebflow.neblink.relay.proxyUrl` 等，由 `ProxyResolver` 前置）；
 *   ② 标准环境变量（`HTTPS_PROXY`/`https_proxy`/`ALL_PROXY`/`all_proxy`/`HTTP_PROXY`/
 *      `http_proxy`，并解析 `NO_PROXY`/`no_proxy` 绕过表）；
 *   ③ 操作系统级系统代理：
 *      · Windows：`HKCU\…\Internet Settings`（`ProxyEnable` 认 `REG_DWORD`/`REG_SZ`
 *        两式；`ProxyServer` 认 `host:port` 单值与 `http=…;https=…;socks=…` 协议映射；
 *        `ProxyOverride` 作绕过表；`AutoConfigURL`＝PAC，静态不可判定 ⇒ 如实上报）；
 *      · Windows WinHTTP 兜底：`netsh winhttp show proxy`（注册表项缺席时才咨询；
 *        只认 `host:port` 词形，输出本地化不影响判据）；
 *      · macOS：`scutil --proxy`（`HTTPEnable`/`HTTPSEnable`/`SOCKSEnable` +
 *        `ExceptionsList`）；
 *      · Linux：`gsettings`（GNOME）/`kreadconfig5|6`（KDE），命令缺席静默降级；
 *   ④ JVM 系统属性（`https.proxyHost`/`https.proxyPort`、`http.proxyHost`/`http.proxyPort`、
 *      `socksProxyHost`/`socksProxyPort`、`http.nonProxyHosts`）。
 *
 * 红线（全部由 spec 钉死）：
 *   · 探测有界（每次外部命令 `CommandTimeoutMs` 上限）、失败静默 `None`、绝不抛；
 *   · 回环／局域网／P2P（Tailscale `100.64.0.0/10`）**恒定直连**——绝不误送进代理；
 *   · 端点只保留 host/port，URL 里的 `user:pass@` 在解析处剥离 ⇒ 日志与状态面天然无凭据；
 *   · 探测函数全为纯函数（外部读面以注入参数给予），可在任意平台直测别平台的格式。
 */
final case class ProxyBinding(
  endpoint: ProxyEndpoint,
  source: String,
  bypass: List[String] = Nil
):
  /** 状态/日志用的无凭据读数：`host:port (source)`。 */
  def display: String = s"${endpoint.host}:${endpoint.port} ($source)"

object SystemProxyDiscovery:

  /** 一条发现腿的来源标识（写进日志与 `/api/neblink/status`，不改解析行为）。 */
  object Source:
    val ExplicitConfig = "explicit-config"
    val Environment = "environment"
    val WindowsRegistry = "windows-registry"
    val WindowsWinHttp = "windows-winhttp"
    val MacOsScutil = "macos-scutil"
    val LinuxGsettings = "linux-gsettings"
    val LinuxKreadconfig = "linux-kreadconfig"
    val JvmProperties = "jvm-properties"
    val None = "none"

  /** 外部读面：变量名 → 原始值（生产 = 一次 `reg query` 全键快照；spec = 注入桩）。 */
  type RegistryQuery = String => Option[String]

  /** 外部命令读面：命令 → 标准输出（有界、失败 `None`；spec 注入桩）。 */
  type CommandRunner = Seq[String] => Option[String]

  /** 单条外部命令的有界等待上限（探测绝不阻塞主流程）。 */
  def commandTimeoutMs: Long = if Platform.current == Platform.Windows then 4000L else 2000L

  /** 历史常量：`100.64.0.0/10` 等 P2P/CGNAT 段恒直连（见 [[isBypassed]]）。 */
  private val PrivateCidrs: List[(Array[Int], Int)] = List(
    (Array(127, 0, 0, 0), 8),
    (Array(10, 0, 0, 0), 8),
    (Array(172, 16, 0, 0), 12),
    (Array(192, 168, 0, 0), 16),
    (Array(169, 254, 0, 0), 16),
    (Array(100, 64, 0, 0), 10) // Tailscale / CGNAT：P2P 直连，绝不进代理
  )

  // —— 1) 代理地址解析（凭据剥离在这里，之后全链只见 host/port） ——

  /**
   * 代理地址解析：`http(s)://`/`socks(4|5)://` 等带 scheme 形式与 bare `host:port`。
   * URL 里的 `user:pass@` 一律剥离（返回值只有 host/port ⇒ 日志与状态面零凭据）。
   * 缺端口 ⇒ `None`（代理无端口不可用，宁可直连也不猜）。
   */
  def parseAuthority(raw: String): Option[ProxyEndpoint] =
    Option(raw).map(_.trim).filter(_.nonEmpty).flatMap { trimmed =>
      Try {
        val noUser = stripUserInfo(trimmed)
        if noUser.contains("://") then
          val uri = new java.net.URI(noUser)
          for
            h <- Option(uri.getHost).filter(_.nonEmpty)
            p <- if uri.getPort > 0 then Some(uri.getPort) else None
          yield ProxyEndpoint(h, p)
        else
          noUser.lastIndexOf(':') match
            case -1 => None
            case i =>
              val host = noUser.substring(0, i).trim
              val port = noUser.substring(i + 1).trim
              if host.isEmpty || port.isEmpty || !port.forall(_.isDigit) then None
              else Some(ProxyEndpoint(host, port.toInt))
      }.toOption.flatten
    }

  /** `user:pass@host:port` ⇒ `host:port`（无 `@` 原样返回；只截最后一段，IPv6 方括号不受影响）。 */
  private def stripUserInfo(s: String): String =
    val schemeEnd = s.indexOf("://")
    val at = s.lastIndexOf('@')
    if at < 0 then s
    else if schemeEnd >= 0 && at < schemeEnd then s
    else s.substring(at + 1)

  /**
   * Windows `ProxyServer` 值：bare `host:port` 原样解析；IE 式分段 `ftp=…;http=…;https=…`
   * 按目标 scheme 取段（wss/https ⇒ `https=` 优先；ws/http ⇒ `http=` 优先；再退 `socks=`）。
   */
  def parseWindowsProxyServer(raw: String, targetScheme: String = "wss"): Option[ProxyEndpoint] =
    val v = Option(raw).getOrElse("").trim
    if v.isEmpty then None
    else if !v.contains('=') then parseAuthority(v)
    else
      val segments = v
        .split(';')
        .map(_.trim)
        .filter(_.nonEmpty)
        .flatMap { seg =>
          val i = seg.indexOf('=')
          if i <= 0 then None else Some(seg.substring(0, i).toLowerCase -> seg.substring(i + 1))
        }
        .toMap
      val preference = targetScheme.toLowerCase match
        case "wss" | "https" => Seq("https", "http", "socks", "socks5")
        case _ => Seq("http", "https", "socks", "socks5")
      preference.flatMap(segments.get).flatMap(parseAuthority).headOption

  /** `ProxyEnable`：`0x1`/`1`（REG_DWORD 十进制或十六进制）＝开启；其余/缺席＝未开。 */
  def parseWindowsEnabled(raw: String): Boolean =
    val v = Option(raw).getOrElse("").trim.toLowerCase
    v == "0x1" || v == "1"

  /**
   * `reg query <key>` 全键快照解析：`    ProxyServer    REG_SZ    127.0.0.1:7897`
   * ⇒ `Map("ProxyServer" -> "127.0.0.1:7897")`。**类型不限**（`REG_SZ`/`REG_EXPAND_SZ`/
   * `REG_DWORD`/`REG_BINARY`/`REG_MULTI_SZ` 全收）——这正是现场缺陷的修复点：
   * 旧实现只认 `REG_SZ`，把 `REG_DWORD 0x1` 的 `ProxyEnable` 读成 `None`。
   * `REG_EXPAND_SZ` 的 `%NAME%` 按环境变量展开。
   */
  def parseWindowsRegistryQuery(out: String, env: Map[String, String] = Map.empty): Map[String, String] =
    Option(out).toList
      .flatMap(_.split("\r?\n").toList)
      .flatMap { line =>
        val m = WindowsValuePattern.findFirstMatchIn(line)
        m.flatMap { mm =>
          val name = mm.group(1)
          val kind = mm.group(2).toUpperCase
          val value = mm.group(3).trim
          if name.equalsIgnoreCase("HKEY_CURRENT_USER") || name.isEmpty then None
          else
            val resolved = if kind == "REG_EXPAND_SZ" then expandVars(value, env) else value
            Some(name -> resolved)
        }
      }
      .toMap

  private val WindowsValuePattern =
    """^\s+(\S+)\s+REG_(SZ|EXPAND_SZ|DWORD|BINARY|MULTI_SZ|QWORD)\s+(.*)$""".r

  private def expandVars(value: String, env: Map[String, String]): String =
    val m = """%([A-Za-z_][A-Za-z0-9_]*)%""".r
    m.replaceAllIn(
      value,
      mm => java.util.regex.Matcher.quoteReplacement(env.getOrElse(mm.group(1), mm.matched))
    )

  /** Windows 注册表腿：`ProxyEnable` 开 + `ProxyServer` 在场才可用；PAC（`AutoConfigURL`）在场 ⇒ 静态不可判定。 */
  def fromWindowsRegistry(
    registry: RegistryQuery,
    targetScheme: String = "wss"
  ): Option[ProxyBinding] =
    val pac = registry("AutoConfigURL").exists(_.trim.nonEmpty)
    if pac then None
    else
      for
        enableRaw <- registry("ProxyEnable")
        if parseWindowsEnabled(enableRaw)
        serverRaw <- registry("ProxyServer")
        ep <- parseWindowsProxyServer(serverRaw, targetScheme)
      yield ProxyBinding(
        ep,
        Source.WindowsRegistry,
        splitBypassList(registry("ProxyOverride").getOrElse(""))
      )

  /**
   * Windows WinHTTP 兜底：`netsh winhttp show proxy` 输出（各国语言不一）。判据只认
   * `host:port` 词形：找不到任何 `host:port` ⇒ 直连（"直接访问"/"Direct access" 等
   * 本地化文案因此不影响判定）。**注册表项缺席时才咨询**（注册表是浏览器面真源）。
   */
  def parseWinHttpProxy(out: String): Option[ProxyEndpoint] =
    val token = """([A-Za-z0-9][A-Za-z0-9._-]*(\.[A-Za-z0-9._-]+)*):([0-9]{2,5})""".r
    Option(out).toList
      .flatMap(_.split("\r?\n").toList)
      .filterNot(_.toLowerCase.contains("bypass"))
      .flatMap(l => token.findAllMatchIn(l).map(m => (m.group(1), m.group(3))).toList)
      .collectFirst {
        case (h, p) if !h.equalsIgnoreCase("version") && p.toInt > 0 && p.toInt < 65536 =>
          ProxyEndpoint(h, p.toInt)
      }

  // —— 2) macOS `scutil --proxy` ——

  /**
   * `scutil --proxy` 输出解析：`HTTPSEnable`/`HTTPEnable`/`SOCKSEnable` 为 1 时取对应
   * `*Proxy`/`*Port`（HTTPS 优先）；`ExceptionsList` 的数组项汇总成绕过表。
   * 未开或端口缺失 ⇒ `None`。纯文本解析 ⇒ 可直接在 Windows/Linux CI 上直测。
   */
  def parseMacOsScutil(out: String, targetScheme: String = "wss"): Option[ProxyBinding] =
    val fields = scala.collection.mutable.Map.empty[String, String]
    val exceptions = scala.collection.mutable.ListBuffer.empty[String]
    var inExceptions = false
    var depth = 0
    Option(out).toList.flatMap(_.split("\r?\n").toList).foreach { line =>
      val t = line.trim
      if t.startsWith("ExceptionsList") then
        inExceptions = true
        depth = 0
      else if inExceptions && t == "}" then if depth <= 0 then inExceptions = false else depth -= 1
      else if inExceptions && t.contains(" : ") then
        val i = t.indexOf(" : ")
        val k = t.substring(0, i).trim
        val v = t.substring(i + 3).trim
        if k.forall(_.isDigit) then exceptions += v
        else if k == "<array>" then depth += 1
      else if t.contains(" : ") && !inExceptions then
        val i = t.indexOf(" : ")
        fields.put(t.substring(0, i).trim, t.substring(i + 3).trim)
    }
    def on(k: String) = fields.get(k).exists(v => v == "1" || v.equalsIgnoreCase("true"))
    def port(k: String) = fields.get(k).flatMap(v => Try(v.toInt).toOption).filter(_ > 0)
    val httpsLeg =
      if on("HTTPSEnable") then for p <- port("HTTPSPort"); h <- fields.get("HTTPSProxy") yield ProxyEndpoint(h, p)
      else None
    val httpLeg =
      if on("HTTPEnable") then for p <- port("HTTPPort"); h <- fields.get("HTTPProxy") yield ProxyEndpoint(h, p)
      else None
    val socksLeg =
      if on("SOCKSEnable") then for p <- port("SOCKSPort"); h <- fields.get("SOCKSProxy") yield ProxyEndpoint(h, p)
      else None
    val ordered = targetScheme.toLowerCase match
      case "wss" | "https" => List(httpsLeg, httpLeg, socksLeg)
      case _ => List(httpLeg, httpsLeg, socksLeg)
    ordered.flatten.headOption.map(ep => ProxyBinding(ep, Source.MacOsScutil, exceptions.toList))

  // —— 3) Linux 桌面代理（gsettings / kreadconfig） ——

  /** GNOME `org.gnome.system.proxy*` 读数（`mode`=`manual` 时才取 host/port；`ignore-hosts` 作绕过表）。 */
  def fromGnomeSettings(read: String => Option[String], targetScheme: String = "wss"): Option[ProxyBinding] =
    val mode = read("mode").map(_.trim.stripPrefix("'").stripSuffix("'")).getOrElse("none")
    if mode != "manual" then None
    else
      def host(k: String) = read(k).map(_.trim.stripPrefix("'").stripSuffix("'")).filter(v => v.nonEmpty && v != "''")
      def port(k: String) = read(k).flatMap(v => Try(v.trim.toInt).toOption).filter(_ > 0)
      val httpsLeg = for h <- host("https host"); p <- port("https port") yield ProxyEndpoint(h, p)
      val httpLeg = for h <- host("http host"); p <- port("http port") yield ProxyEndpoint(h, p)
      val socksLeg = for h <- host("socks host"); p <- port("socks port") yield ProxyEndpoint(h, p)
      val ordered = targetScheme.toLowerCase match
        case "wss" | "https" => List(httpsLeg, httpLeg, socksLeg)
        case _ => List(httpLeg, httpsLeg, socksLeg)
      ordered.flatten.headOption.map { ep =>
        // gsettings 的 ignore-hosts 形如 `['localhost', '127.0.0.0/8']`：剥方括号与引号。
        val ignore = read("ignore-hosts").getOrElse("").replace("[", "").replace("]", "").replace("'", "")
        ProxyBinding(ep, Source.LinuxGsettings, splitBypassList(ignore))
      }

  /** KDE `kreadconfig --file kioslaverc --group "Proxy Settings" --key <k>` 的 `httpProxy` 读数。 */
  def fromKdeSettings(read: String => Option[String]): Option[ProxyBinding] =
    read("httpProxy")
      .map(_.trim)
      .filter(v => v.nonEmpty && !v.equalsIgnoreCase("NoProxy"))
      .flatMap(parseAuthority)
      .map(ep => ProxyBinding(ep, Source.LinuxKreadconfig, Nil))

  // —— 4) 环境变量 / JVM 系统属性 ——

  /** 环境变量腿：HTTPS_PROXY > ALL_PROXY > HTTP_PROXY（大小写两式）；`NO_PROXY` 作绕过表。 */
  def fromEnvironment(env: Map[String, String]): Option[ProxyBinding] =
    val candidates =
      Seq("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy")
    candidates.view
      .flatMap(k => env.get(k).flatMap(parseAuthority))
      .headOption
      .map { ep =>
        val noProxy = env.get("NO_PROXY").orElse(env.get("no_proxy")).getOrElse("")
        ProxyBinding(ep, Source.Environment, splitBypassList(noProxy))
      }

  /** JVM 系统属性腿：`https.`/`http.`/`socks` 三族；`http.nonProxyHosts` 作绕过表。 */
  def fromJvmProperties(props: Map[String, String]): Option[ProxyBinding] =
    def leg(hostKey: String, portKey: String): Option[ProxyEndpoint] =
      for
        h <- props.get(hostKey).map(_.trim).filter(_.nonEmpty)
        p <- props.get(portKey).flatMap(v => Try(v.trim.toInt).toOption).filter(_ > 0)
      yield ProxyEndpoint(h, p)
    List(
      leg("https.proxyHost", "https.proxyPort"),
      leg("http.proxyHost", "http.proxyPort"),
      leg("socksProxyHost", "socksProxyPort")
    ).flatten.headOption.map { ep =>
      ProxyBinding(
        ep,
        Source.JvmProperties,
        splitBypassList(props.getOrElse("http.nonProxyHosts", "").replace('|', ','))
      )
    }

  // —— 5) 绕过表语义（NO_PROXY / ProxyOverride / nonProxyHosts 同构） ——

  /** 绕过表切分：逗号/分号/空白都作分隔（三族系统代理的书写习惯各异）。 */
  def splitBypassList(raw: String): List[String] =
    Option(raw)
      .getOrElse("")
      .split("[,;\\s]+")
      .toList
      .map(_.trim)
      .filter(_.nonEmpty)
      .distinct

  /**
   * 目标主机是否应**绕过代理直连**。两类判据按序生效：
   *
   *   ① 恒直连（与绕过表无关）：`localhost`、`127.0.0.0/8`、`::1`、`0.0.0.0`；
   *      RFC1918 私网（`10/8`、`172.16/12`、`192.168/16`）、link-local（`169.254/16`、
   *      `fe80::/10`）、IPv6 ULA（`fc00::/7`）、Tailscale/CGNAT `100.64.0.0/10`
   *      ——**P2P 与局域网流量绝不进代理**；
   *   ② 绕过表：`*`（全绕过）、`<local>`（无点主机名）、`host`、`.suffix`、`*.suffix`
   *      （含子域后缀语义）、`192.168.*`（通配）、`a.b.c.d/n`（CIDR）、`host:port`（剥端口）。
   *
   * 任何输入异常按「不绕过」处理（宁可走代理也不错杀直连语义；恒直连类不受影响）。
   */
  def isBypassed(host: String, bypass: Iterable[String]): Boolean =
    val h = normalizeHost(host)
    if h.isEmpty then false
    else if alwaysDirect(h) then true
    else bypass.iterator.filter(_.nonEmpty).exists(p => patternMatches(h, p.toLowerCase))

  private def normalizeHost(raw: String): String =
    Option(raw).getOrElse("").trim.toLowerCase.stripPrefix("[").stripSuffix("]").stripSuffix(".")

  private def alwaysDirect(h: String): Boolean =
    h == "localhost" ||
      h.endsWith(".localhost") ||
      h == "0.0.0.0" ||
      h == "::1" ||
      h == "::" ||
      h == "<local>" ||
      ipv4Octets(h).exists(o => PrivateCidrs.exists { case (net, bits) => inCidr(o, net, bits) }) ||
      h.startsWith("fe80:") ||
      h.startsWith("fc") ||
      h.startsWith("fd")

  private def ipv4Octets(h: String): Option[Array[Int]] =
    val parts = h.split('.')
    if parts.length != 4 then None
    else
      val ints = parts.map(p => Try(p.toInt).toOption.filter(i => i >= 0 && i <= 255))
      if ints.forall(_.isDefined) then Some(ints.flatten) else None

  private def inCidr(octets: Array[Int], net: Array[Int], bits: Int): Boolean =
    if octets.length != 4 then false
    else
      val ip = (octets(0) << 24) | (octets(1) << 16) | (octets(2) << 8) | octets(3)
      val base = (net(0) << 24) | (net(1) << 16) | (net(2) << 8) | net(3)
      val mask = if bits == 0 then 0 else (-1 << (32 - bits))
      (ip & mask) == (base & mask)

  private def patternMatches(h: String, rawPattern: String): Boolean =
    // `host:port` 形态剥掉端口（目标端口不参与判据——绕过表按主机语义）
    val p0 = rawPattern.trim
    val p =
      if p0.matches("""[^/:]+:[0-9]{1,5}""") then p0.substring(0, p0.lastIndexOf(':'))
      else p0
    if p.isEmpty then false
    else if p == "*" then true
    else if p == "<local>" then !h.contains('.')
    else if p.contains('/') then
      ipv4Octets(h).exists { o =>
        val parts = p.split('/')
        Try(parts(1).toInt).toOption.filter(b => b >= 0 && b <= 32).exists { bits =>
          ipv4Octets(parts(0)).exists(net => inCidr(o, net, bits))
        }
      }
    else if p.contains('*') then
      // 通配：每段精确引用后再以 `.*` 连接（避免正则元字符被误解释）
      val alt = "^" + p.split("\\*", -1).map(java.util.regex.Pattern.quote).mkString(".*") + "$"
      h.matches(alt)
    else
      val bare = p.stripPrefix("*.").stripPrefix(".")
      h == bare || h.endsWith("." + bare)

  // —— 6) 有界命令执行（零阻塞启动、失败静默） ——

  /** 有界执行外部命令并取标准输出；超时/命令缺席/非零退出/任何异常 ⇒ `None`。 */
  def runBounded(cmd: Seq[String], timeoutMs: Long = -1L): Option[String] =
    if cmd.isEmpty then None
    else
      val budget = if timeoutMs > 0 then timeoutMs else commandTimeoutMs
      Try {
        val pb = new java.lang.ProcessBuilder(cmd.asJava)
        pb.redirectErrorStream(true)
        val proc = pb.start()
        val buffer = new java.io.ByteArrayOutputStream()
        val pump = new Thread(
          () =>
            Try(proc.getInputStream.transferTo(buffer))
            ()
          ,
          "sysproxy-probe"
        )
        pump.setDaemon(true)
        pump.start()
        val done = proc.waitFor(budget, TimeUnit.MILLISECONDS)
        if !done then
          Try(proc.destroyForcibly())
          None
        else
          Try(pump.join(200))
          if proc.exitValue() != 0 then None else Some(buffer.toString("UTF-8"))
      }.toOption.flatten

  // —— 7) 平台探测（生产腿；外部读面全部可注入） ——

  /**
   * OS 级探测（`platform` 可注入 ⇒ 任何平台都能直测别平台格式）：
   * Windows = 注册表 → WinHTTP 兜底；macOS = `scutil --proxy`；Linux = gsettings → kreadconfig。
   * 任何一步失败/缺席 ⇒ `None`，绝不抛出。
   */
  def detectOs(
    platform: Platform,
    registry: RegistryQuery,
    run: CommandRunner,
    targetScheme: String = "wss"
  ): Option[ProxyBinding] =
    platform match
      case Platform.Windows =>
        fromWindowsRegistry(registry, targetScheme).orElse {
          // 用户级注册表项整体缺席（ProxyEnable 与 ProxyServer 都没有）⇒ 咨询 WinHTTP
          // 机器级配置（作者要求的兜底腿）；任一项在场则以注册表为准（浏览器面真源）。
          val userAgentAbsent = registry("ProxyEnable").isEmpty && registry("ProxyServer").isEmpty
          if userAgentAbsent then
            run(Seq("netsh", "winhttp", "show", "proxy"))
              .flatMap(parseWinHttpProxy)
              .map(ep => ProxyBinding(ep, Source.WindowsWinHttp))
          else None
        }
      case Platform.Mac =>
        run(Seq("scutil", "--proxy")).flatMap(parseMacOsScutil(_, targetScheme))
      case Platform.Linux =>
        val gnomePrefix = "org.gnome.system.proxy"
        fromGnomeSettings(
          key => run(Seq("gsettings", "get", s"$gnomePrefix.$key")),
          targetScheme
        ).orElse {
          fromKdeSettings { key =>
            run(Seq("kreadconfig5", "--file", "kioslaverc", "--group", "Proxy Settings", "--key", key))
              .orElse(run(Seq("kreadconfig6", "--file", "kioslaverc", "--group", "Proxy Settings", "--key", key)))
          }
        }
      case Platform.Other => None

  /**
   * 生产注册表读面：`reg query … /v <key>`（只读）。解析**类型不限**——`REG_DWORD`
   * 的 `ProxyEnable` 与 `REG_SZ` 的 `ProxyServer` 都读得出（现场缺陷的直接修复点：
   * 旧实现只认 `REG_SZ` 行，把 `REG_DWORD 0x1` 读成 `None`）。
   *
   * 内部 2s 快照窗：一次 `detectOs` 要查 4 个键，同一窗口内合并成一次子进程；
   * 跨 TTL（30s）后自然重查 ⇒ 用户开关系统代理后无需重启即可再次生效。
   */
  val liveRegistryQuery: RegistryQuery =
    var snapshot: Map[String, String] = Map.empty
    var stamp: Long = 0L
    val windowMs = 2000L
    (key: String) =>
      val now = System.currentTimeMillis()
      if stamp == 0L || now - stamp >= windowMs then
        snapshot = runBounded(Seq("reg", "query", InternetSettingsKey))
          .map(out => parseWindowsRegistryQuery(out, sys.env))
          .getOrElse(Map.empty)
        stamp = now
      snapshot.get(key)

  private val InternetSettingsKey =
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"

  /** 生产命令执行面。 */
  val productionRunner: CommandRunner = cmd => runBounded(cmd)

end SystemProxyDiscovery

/** 平台判定（只读 `os.name`，与 [[nebflow.shared.OsFamily]] 同口径；本层不引 shared 之外依赖）。 */
enum Platform:
  case Windows, Mac, Linux, Other

object Platform:

  def detect(osName: String = sys.props.getOrElse("os.name", "")): Platform =
    val n = Option(osName).getOrElse("").toLowerCase
    if n.contains("win") then Platform.Windows
    else if n.contains("mac") || n.contains("darwin") then Platform.Mac
    else if n.contains("linux") || n.contains("nux") then Platform.Linux
    else Platform.Other

  /** 当前进程平台（lazy 一次求值：`os.name` 在 JVM 内不变）。 */
  lazy val current: Platform = detect()
