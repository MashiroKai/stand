package nebflow.net

import cats.effect.IO
import munit.{CatsEffectSuite, FunSuite}
import nebflow.shared.ConnectionEventLog

import java.util.concurrent.atomic.AtomicLong
import scala.concurrent.duration.*

/**
 * 通用系统代理发现（作者令 2026-12-13 20:36「做通用的代理识别，不要只针对我们特定场景」）
 * 的钉子。现场缺陷的基点：`ProxyEnable` 是 `REG_DWORD`，旧读法只认 `REG_SZ` ⇒ 解析链
 * 整条短路 ⇒ `no-proxy-resolved` 永久刷屏。
 *
 * 覆盖：Windows 注册表（单值/协议映射/`ProxyEnable=0`/`ProxyOverride`/`REG_DWORD` 读法）、
 * macOS `scutil --proxy`、Linux 桌面代理、环境变量与 `NO_PROXY` 优先级、JVM 属性、
 * 回环/局域网/P2P 绕过、凭据脱敏、以及 NebLink `proxy-failover` 实命中系统代理。
 */
class SystemProxyDiscoverySpec extends FunSuite:

  private val proxyPort: Int = scala.util.Using.resource(new java.net.ServerSocket(0))(_.getLocalPort)

  // —— 现场复现：真实 `reg query` 全键输出（本机实测文本，缺陷由此翻了绿） ——

  private val realRegistryOutput =
    """
      |HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings
      |    ProxyEnable    REG_DWORD    0x1
      |    ProxyServer    REG_SZ    proxy.corp.test:7897
      |    ProxyOverride    REG_SZ    localhost;127.*;192.168.*;10.*;<local>
      |""".stripMargin

  test("缺陷回归：`reg query` 全键输出里 REG_DWORD 的 ProxyEnable 必须读得出（旧实现只认 REG_SZ ⇒ 恒 None）") {
    val snapshot = SystemProxyDiscovery.parseWindowsRegistryQuery(realRegistryOutput)
    assertEquals(
      snapshot.get("ProxyEnable"),
      Some("0x1"),
      "ProxyEnable 是 REG_DWORD——只认 REG_SZ 的旧读法就是现场 `no-proxy-resolved` 的根因"
    )
    assertEquals(snapshot.get("ProxyServer"), Some("proxy.corp.test:7897"))
    assertEquals(snapshot.get("ProxyOverride"), Some("localhost;127.*;192.168.*;10.*;<local>"))
  }

  test("注册表腿正控：ProxyEnable=0x1 + ProxyServer 在场 ⇒ 可用，来源=windows-registry，ProxyOverride 转绕过表") {
    val snapshot = SystemProxyDiscovery.parseWindowsRegistryQuery(realRegistryOutput)
    val binding = SystemProxyDiscovery.fromWindowsRegistry(k => snapshot.get(k))
    assertEquals(
      binding.map(_.endpoint),
      Some(ProxyEndpoint("proxy.corp.test", 7897)),
      "单值 host:port 直取"
    )
    assertEquals(binding.map(_.source), Some(SystemProxyDiscovery.Source.WindowsRegistry))
    assert(binding.exists(_.bypass.contains("localhost")), s"ProxyOverride 应转成绕过表：$binding")
  }

  test("注册表腿：ProxyServer 协议映射按目标 scheme 取段（wss ⇒ https= 优先，ws ⇒ http= 优先）") {
    def reg(server: String): String => Option[String] =
      case "ProxyEnable" => Some("0x1")
      case "ProxyServer" => Some(server)
      case _ => None
    val mapped = "ftp=10.0.0.9:2121;http=10.0.0.7:8080;https=10.0.0.8:8443"
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(reg(mapped), "wss").map(_.endpoint),
      Some(ProxyEndpoint("10.0.0.8", 8443))
    )
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(reg(mapped), "ws").map(_.endpoint),
      Some(ProxyEndpoint("10.0.0.7", 8080))
    )
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(reg("http=10.0.0.7:8080"), "wss").map(_.endpoint),
      Some(ProxyEndpoint("10.0.0.7", 8080)),
      "无 https= 段 ⇒ 互退 http="
    )
  }

  test("注册表腿：ProxyEnable=0 ⇒ 不可用；ProxyEnable 或 ProxyServer 缺席 ⇒ 不可用；PAC 在场 ⇒ 不可用") {
    def reg(pairs: (String, String)*): String => Option[String] = pairs.toMap.get
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(reg("ProxyEnable" -> "0x0", "ProxyServer" -> "1.2.3.4:80")),
      None,
      "开关关 ⇒ 系统代理未开"
    )
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(reg("ProxyServer" -> "1.2.3.4:80")),
      None,
      "开关键缺席 ⇒ 不猜"
    )
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(reg("ProxyEnable" -> "0x1")),
      None,
      "服务器缺席 ⇒ 直连"
    )
    assertEquals(
      SystemProxyDiscovery.fromWindowsRegistry(
        reg("ProxyEnable" -> "0x1", "ProxyServer" -> "1.2.3.4:80", "AutoConfigURL" -> "http://wpad/wpad.dat")
      ),
      None,
      "PAC 模式静态不可判定"
    )
  }

  test("Windows WinHTTP 兜底：只认 host:port 词形（本地化文案不影响判据），直接访问 ⇒ None") {
    assertEquals(
      SystemProxyDiscovery.parseWinHttpProxy("Proxy Server(s) : proxy.corp.example:8080\nBypass List : <local>"),
      Some(ProxyEndpoint("proxy.corp.example", 8080))
    )
    assertEquals(
      SystemProxyDiscovery.parseWinHttpProxy("Direct access (no proxy server)."),
      None,
      "英文『直接访问』无 host:port"
    )
    assertEquals(
      SystemProxyDiscovery.parseWinHttpProxy("直接访问(没有代理服务器)。"),
      None,
      "中文『直接访问』同样无 host:port"
    )
  }

  test("OS 探测·Windows：用户级注册表缺席时咨询 WinHTTP 兜底（来源=windows-winhttp）") {
    val runnerOut =
      SystemProxyDiscovery.detectOs(
        Platform.Windows,
        _ => None,
        cmd => if cmd.headOption.contains("netsh") then Some("Proxy Server(s) : 10.20.30.40:3128") else None
      )
    assertEquals(runnerOut.map(_.endpoint), Some(ProxyEndpoint("10.20.30.40", 3128)))
    assertEquals(runnerOut.map(_.source), Some(SystemProxyDiscovery.Source.WindowsWinHttp))
  }

  test("OS 探测·macOS：scutil --proxy 的 HTTPS/HTTP/SOCKS 开关与 ExceptionsList 解析") {
    val scutil =
      """<dictionary> {
        |  ExceptionsList : <array> {
        |    0 : *.local
        |    1 : 169.254/16
        |  }
        |  HTTPEnable : 1
        |  HTTPPort : 6152
        |  HTTPProxy : 127.0.0.1
        |  HTTPSEnable : 1
        |  HTTPSPort : 6153
        |  HTTPSProxy : proxy.mac.example
        |  SOCKSEnable : 0
        |  SOCKSPort : 0
        |  SOCKSProxy : 127.0.0.1
        |}""".stripMargin
    val binding = SystemProxyDiscovery.parseMacOsScutil(scutil)
    assertEquals(binding.map(_.endpoint), Some(ProxyEndpoint("proxy.mac.example", 6153)), "HTTPS 腿优先")
    assertEquals(binding.map(_.source), Some(SystemProxyDiscovery.Source.MacOsScutil))
    assert(binding.exists(_.bypass.contains("*.local")), s"ExceptionsList 应转绕过表：$binding")
    assert(binding.exists(_.bypass.contains("169.254/16")))
    assertEquals(
      SystemProxyDiscovery.parseMacOsScutil(scutil, targetScheme = "http").map(_.endpoint),
      Some(ProxyEndpoint("127.0.0.1", 6152)),
      "明文目标 ⇒ HTTP 腿优先"
    )
    assertEquals(
      SystemProxyDiscovery.parseMacOsScutil("  HTTPEnable : 0\n  HTTPSEnable : 0\n  SOCKSEnable : 0\n"),
      None,
      "三条腿都关 ⇒ 直连"
    )
    // 生产探测腿走注入的命令缝（任何平台都能直测 macOS 格式）
    assertEquals(
      SystemProxyDiscovery
        .detectOs(Platform.Mac, _ => None, cmd => if cmd.headOption.contains("scutil") then Some(scutil) else None)
        .map(_.endpoint),
      Some(ProxyEndpoint("proxy.mac.example", 6153))
    )
  }

  test("OS 探测·Linux：gsettings 手动模式与 kreadconfig 两条桌面腿") {
    val gnome = Map(
      "mode" -> "manual",
      "https host" -> "'proxy.gnome.example'",
      "https port" -> "8888",
      "http host" -> "'proxy.gnome.example'",
      "http port" -> "8889",
      "ignore-hosts" -> "['localhost', '127.0.0.0/8', '*.internal']"
    )
    val binding = SystemProxyDiscovery.fromGnomeSettings(k => gnome.get(k))
    assertEquals(binding.map(_.endpoint), Some(ProxyEndpoint("proxy.gnome.example", 8888)))
    assert(binding.exists(_.bypass.contains("*.internal")), s"ignore-hosts 应转绕过表：$binding")
    assertEquals(
      SystemProxyDiscovery.fromGnomeSettings(k => if k == "mode" then Some("'none'") else gnome.get(k)),
      None,
      "非 manual 模式 ⇒ 直连"
    )
    assertEquals(
      SystemProxyDiscovery.fromKdeSettings(_ => Some("http://proxy.kde.example:3128")).map(_.endpoint),
      Some(ProxyEndpoint("proxy.kde.example", 3128))
    )
    assertEquals(SystemProxyDiscovery.fromKdeSettings(_ => Some("NoProxy")), None)
    assertEquals(
      SystemProxyDiscovery
        .detectOs(
          Platform.Linux,
          _ => None,
          cmd => if cmd.headOption.contains("gsettings") then Some("manual") else None
        ),
      None,
      "Linux 桌面命令缺失/不成形 ⇒ 静默 None（绝不抛）"
    )
  }

  test("环境变量优先级：HTTPS_PROXY > ALL_PROXY > HTTP_PROXY，大小写两式都认，NO_PROXY 转绕过表") {
    val b = SystemProxyDiscovery.fromEnvironment(
      Map(
        "HTTPS_PROXY" -> "http://10.1.1.1:1080",
        "ALL_PROXY" -> "http://10.1.1.2:1080",
        "HTTP_PROXY" -> "http://10.1.1.3:1080",
        "NO_PROXY" -> "localhost,127.0.0.1,.corp.example"
      )
    )
    assertEquals(b.map(_.endpoint), Some(ProxyEndpoint("10.1.1.1", 1080)), "HTTPS_PROXY 最优先")
    assertEquals(b.map(_.source), Some(SystemProxyDiscovery.Source.Environment))
    assert(b.exists(_.bypass.contains(".corp.example")), "NO_PROXY 应转绕过表")
    assertEquals(
      SystemProxyDiscovery.fromEnvironment(Map("all_proxy" -> "socks5://10.2.2.2:1080")).map(_.endpoint),
      Some(ProxyEndpoint("10.2.2.2", 1080)),
      "小写 ALL_PROXY + socks scheme 同样合法"
    )
    assertEquals(
      SystemProxyDiscovery.fromEnvironment(Map("http_proxy" -> "10.3.3.3:8080")).map(_.endpoint),
      Some(ProxyEndpoint("10.3.3.3", 8080))
    )
    assertEquals(SystemProxyDiscovery.fromEnvironment(Map.empty), None)
  }

  test("JVM 系统属性腿：https/http/socks 三族 + http.nonProxyHosts（`|` 分隔同构）") {
    assertEquals(
      SystemProxyDiscovery
        .fromJvmProperties(Map("https.proxyHost" -> "10.5.5.5", "https.proxyPort" -> "8443"))
        .map(_.endpoint),
      Some(ProxyEndpoint("10.5.5.5", 8443))
    )
    assertEquals(
      SystemProxyDiscovery
        .fromJvmProperties(Map("socksProxyHost" -> "10.6.6.6", "socksProxyPort" -> "1080"))
        .map(_.endpoint),
      Some(ProxyEndpoint("10.6.6.6", 1080))
    )
    val withNonProxy = SystemProxyDiscovery.fromJvmProperties(
      Map("http.proxyHost" -> "10.7.7.7", "http.proxyPort" -> "3128", "http.nonProxyHosts" -> "*.internal|localhost")
    )
    assert(withNonProxy.exists(_.bypass.contains("*.internal")), s"nonProxyHosts 应转绕过表：$withNonProxy")
    assertEquals(SystemProxyDiscovery.fromJvmProperties(Map.empty), None)
  }

  test("绕过表语义：回环/私网/Tailscale P2P 恒直连，公网主机不被误伤") {
    def bypassed(h: String) = SystemProxyDiscovery.isBypassed(h, Nil)
    List("localhost", "127.0.0.1", "127.9.9.9", "::1", "[::1]", "10.1.2.3", "172.20.0.1", "192.168.1.5")
      .foreach(h => assert(bypassed(h), s"$h 必须恒直连（本机/局域网）"))
    List("100.64.0.1", "100.127.255.254").foreach(h =>
      assert(bypassed(h), s"$h 在 Tailscale/CGNAT 100.64.0.0/10 内，P2P 必须直连")
    )
    List("100.128.0.1", "8.8.8.8", "172.32.0.1", "link.mystand.space").foreach(h => assert(!bypassed(h), s"$h 不在恒直连段内"))
  }

  test("绕过表语义：NO_PROXY/ProxyOverride 同构写法（精确/后缀/通配/CIDR/<local>/host:port/`*`）") {
    val patterns = List(".corp.example", "*.internal", "192.168.*", "10.0.0.0/8", "<local>", "exact.host:8080")
    assert(SystemProxyDiscovery.isBypassed("a.corp.example", patterns), "后缀写法匹配子域")
    assert(SystemProxyDiscovery.isBypassed("x.internal", patterns), "`*.` 通配匹配子域")
    assert(SystemProxyDiscovery.isBypassed("192.168.7.9", patterns), "前缀通配")
    assert(SystemProxyDiscovery.isBypassed("10.9.9.9", patterns), "CIDR")
    assert(SystemProxyDiscovery.isBypassed("intranet", patterns), "`<local>` 匹配无点主机名")
    assert(!SystemProxyDiscovery.isBypassed("a.b.c", patterns), "`<local>` 不匹配含点主机名")
    assert(SystemProxyDiscovery.isBypassed("exact.host", patterns), "host:port 写法按主机语义（剥端口）")
    assert(!SystemProxyDiscovery.isBypassed("other.host", patterns), "未命中的公网主机不绕过")
    assert(SystemProxyDiscovery.isBypassed("anything.example", List("*")), "`*` = 全绕过")
    assert(!SystemProxyDiscovery.isBypassed("link.mystand.space", Nil), "空绕过表不拦公网主机")
  }

  test("凭据脱敏：URL 里的 user:pass@ 在解析处剥离，端点/诊断串零凭据") {
    assertEquals(
      SystemProxyDiscovery.parseAuthority("http://user:s3cr3t@10.0.0.1:8080"),
      Some(ProxyEndpoint("10.0.0.1", 8080)),
      "带 scheme + 凭据 ⇒ 只留 host/port"
    )
    assertEquals(
      SystemProxyDiscovery.parseAuthority("user:s3cr3t@10.0.0.2:3128"),
      Some(ProxyEndpoint("10.0.0.2", 3128)),
      "bare 形凭据同样剥离（否则密码会被当成 host 前缀）"
    )
    val binding = ProxyBinding(ProxyEndpoint("10.0.0.1", 8080), SystemProxyDiscovery.Source.Environment)
    assert(!binding.display.contains("s3cr3t"), s"display 不得含密码：${binding.display}")
    val diag = ProxyResolutionDiagnostic(Some(ProxyEndpoint("10.0.0.1", 8080)), "environment", 2)
    assert(!diag.summary.contains("@"), s"诊断串不得含凭据：${diag.summary}")
  }

  test("生产解析器：系统代理开关在运行期变化后，TTL 到期重新探测即生效（无需重启）") {
    var enabledFlag = true
    val registry: String => Option[String] = k =>
      k match
        case "ProxyEnable" => Some(if enabledFlag then "0x1" else "0x0")
        case "ProxyServer" => Some(s"127.0.0.1:$proxyPort")
        case _ => None
    val resolver = ProxyResolver.production(
      ttlMs = 50L,
      configUrl = None,
      registryQuery = registry,
      platform = Platform.Windows,
      commandRunner = _ => None,
      jvmProps = Map.empty,
      env = Map.empty
    )
    assertEquals(
      resolver.resolve,
      Some(ProxyEndpoint("127.0.0.1", proxyPort)),
      "注册表开启 ⇒ 命中系统代理（现场缺陷修复后的正控）"
    )
    assertEquals(resolver.describe.source, SystemProxyDiscovery.Source.WindowsRegistry)
    enabledFlag = false
    java.util.concurrent.locks.LockSupport.parkNanos(80_000_000L)
    assertEquals(resolver.resolve, None, "用户关掉系统代理 ⇒ TTL 到期后重新探测为直连（无需重启）")
    enabledFlag = true
    java.util.concurrent.locks.LockSupport.parkNanos(80_000_000L)
    assertEquals(
      resolver.resolve,
      Some(ProxyEndpoint("127.0.0.1", proxyPort)),
      "再次开启 ⇒ 重新探测生效"
    )
  }

  test("生产解析器：系统代理不吞本机/局域网流量（resolveFor 命中绕过表 ⇒ 直连），显式配置不被绕过表推翻") {
    val registry: String => Option[String] =
      case "ProxyEnable" => Some("0x1")
      case "ProxyServer" => Some(s"127.0.0.1:$proxyPort")
      case _ => None
    val resolver = ProxyResolver.production(
      ttlMs = 60_000L,
      configUrl = None,
      registryQuery = registry,
      platform = Platform.Windows,
      commandRunner = _ => None,
      jvmProps = Map.empty,
      env = Map.empty
    )
    assertEquals(resolver.resolveFor("link.mystand.space"), Some(ProxyEndpoint("127.0.0.1", proxyPort)))
    assertEquals(resolver.resolveFor("127.0.0.1"), None, "回环绝不进代理（P2P/本机探测）")
    assertEquals(resolver.resolveFor("192.168.1.5"), None, "局域网绝不进代理")
    assertEquals(resolver.resolveFor("100.100.100.100"), None, "Tailscale P2P 绝不进代理")

    val explicit = ProxyResolver.production(
      ttlMs = 60_000L,
      configUrl = Some(s"http://127.0.0.1:$proxyPort"),
      registryQuery = _ => None,
      platform = Platform.Windows,
      commandRunner = _ => None,
      jvmProps = Map.empty,
      env = Map.empty
    )
    assertEquals(
      explicit.resolveFor("127.0.0.1"),
      Some(ProxyEndpoint("127.0.0.1", proxyPort)),
      "显式配置是显式用户意图，不被绕过表推翻"
    )
  }

/** NebLink `proxy-failover` 实命中系统代理（现场断连链路的端到端钉子）。 */
class SystemProxyFailoverSpec extends CatsEffectSuite:

  private val T0 = 1_000_000L

  private def systemProxyResolver(endpoint: ProxyEndpoint): ProxyResolver =
    val registry: String => Option[String] =
      case "ProxyEnable" => Some("0x1")
      case "ProxyServer" => Some(s"${endpoint.host}:${endpoint.port}")
      case _ => None
    ProxyResolver.production(
      ttlMs = 60_000L,
      configUrl = None,
      registryQuery = registry,
      platform = Platform.Windows,
      commandRunner = _ => None,
      jvmProps = Map.empty,
      env = Map.empty
    )

  test("直连连败 2 次 ⇒ proxy-failover 从系统代理发现链取到端点（不再 no-proxy-resolved）") {
    val clock = new AtomicLong(T0)
    val lines = new java.util.concurrent.CopyOnWriteArrayList[String]()
    val events = new ConnectionEventLog(() => clock.get, line => lines.add(line))
    val endpoint = ProxyEndpoint("127.0.0.1", 7897)
    val layer = DefaultNetLayer(systemProxyResolver(endpoint), events, () => clock.get)
    val policy = StreamPolicy(
      "relay",
      List(Leg("direct", LegKind.Ws, route = Route.Auto()), Leg("proxy", LegKind.Ws, route = Route.ProxyOnly))
    )
    (for
      s1 <- layer.stream(policy).allocated.map(_._1)
      _ <- s1.recordFailure(new java.net.ConnectException("black-hole"))
      s2 <- layer.stream(policy).allocated.map(_._1)
      _ <- s2.recordFailure(new java.net.ConnectException("black-hole"))
      s3 <- layer.stream(policy).allocated.map(_._1)
      _ <- IO {
        assertEquals(s3.viaProxy, Some(endpoint), "备腿应携带系统代理发现链解析出的端点")
        val text = String.join("\n", lines)
        assert(text.contains("event=retry reason=proxy-failover detail=via-proxy"), s"缺 via-proxy 行：$text")
        assert(text.contains("source=windows-registry"), s"日志应如实上报代理来源：$text")
        assert(!text.contains("no-proxy-resolved"), s"系统代理在场时不得报 no-proxy-resolved：$text")
      }
    yield ()).unsafeRunSync()
  }

  test("无系统代理时仍如实报 no-proxy-resolved（并带来源读数，不再只能靠猜）") {
    val clock = new AtomicLong(T0)
    val lines = new java.util.concurrent.CopyOnWriteArrayList[String]()
    val events = new ConnectionEventLog(() => clock.get, line => lines.add(line))
    val resolver = ProxyResolver.production(
      ttlMs = 60_000L,
      configUrl = None,
      registryQuery = _ => None,
      platform = Platform.Windows,
      commandRunner = _ => None,
      jvmProps = Map.empty,
      env = Map.empty
    )
    val layer = DefaultNetLayer(resolver, events, () => clock.get)
    val policy = StreamPolicy(
      "relay",
      List(Leg("direct", LegKind.Ws, route = Route.Auto()), Leg("proxy", LegKind.Ws, route = Route.ProxyOnly))
    )
    (for
      s1 <- layer.stream(policy).allocated.map(_._1)
      _ <- s1.recordFailure(new java.net.ConnectException("black-hole"))
      s2 <- layer.stream(policy).allocated.map(_._1)
      _ <- s2.recordFailure(new java.net.ConnectException("black-hole"))
      s3 <- layer.stream(policy).allocated.map(_._1)
      _ <- IO {
        assertEquals(s3.viaProxy, None)
        val text = String.join("\n", lines)
        assert(text.contains("detail=no-proxy-resolved"), s"缺解析缺席行：$text")
        assert(text.contains("source=none"), s"应如实标注来源为 none：$text")
      }
    yield ()).unsafeRunSync()
  }

end SystemProxyFailoverSpec
