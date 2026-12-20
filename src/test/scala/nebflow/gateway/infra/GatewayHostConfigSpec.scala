package nebflow.gateway.infra

import com.comcast.ip4s.Host
import munit.FunSuite
import nebflow.gateway.*

/**
 * 网关绑定主机解析链钉（多租户阶段 1 B7 批，2026-12-20；计划 §二 B7 / 冲突 2b）。
 *
 * 口径：全局缺省**不改**（[[GatewayConfig.DefaultHost]] = 0.0.0.0，存量安装零变化、
 * 零迁移）；新增配置顶层 `host` 键一腿，链序 =
 *
 *    `GATEWAY_HOST` env ＞ config `host` 键 ＞ 0.0.0.0
 *
 * 任一腿非法（ip4s `Host.fromString` 不过）即跳过该腿落下一腿（与 resolvePort 同
 * 纪律）。回退红线（冲突 2b）：存量根无 `host` 键 ⇒ 解析结果与旧链**逐字相同**——
 * 本 spec 的「无 host 键仍 0.0.0.0」与「非法值回落」两组用例就是那条红线的钉子。
 * 新租户的键由 B2 `stand tenant add` 显式写 `127.0.0.1`（本批不写任何键）；
 * 暴露面收敛 = 新租户默认回环 + 隧道/门户转发。
 */
class GatewayHostConfigSpec extends FunSuite:

  private val loopback: Host = Host.fromString("127.0.0.1").get
  private val anyV4: Host = Host.fromString("0.0.0.0").get

  test("DefaultHost stays 0.0.0.0 — the existing-install default is untouched (conflict 2b)"):
    assertEquals(GatewayConfig.resolveHost(None, None), anyV4)

  test("resolveHost chain: GATEWAY_HOST env beats config host beats default"):
    assertEquals(GatewayConfig.resolveHost(Some("127.0.0.1"), Some("10.0.0.5")), loopback)
    assertEquals(GatewayConfig.resolveHost(None, Some("10.0.0.5")), Host.fromString("10.0.0.5").get)
    assertEquals(GatewayConfig.resolveHost(None, None), anyV4)

  test("resolveHost skips illegal legs to the next leg (same discipline as resolvePort)"):
    assertEquals(
      GatewayConfig.resolveHost(Some("not a host!!"), Some("10.0.0.5")),
      Host.fromString("10.0.0.5").get,
      "illegal env skips to the config host key"
    )
    assertEquals(
      GatewayConfig.resolveHost(Some("not a host!!"), None),
      anyV4,
      "illegal env with no config key falls to the default"
    )
    assertEquals(
      GatewayConfig.resolveHost(None, Some("!!!")),
      anyV4,
      "illegal config host falls to the default"
    )
    assertEquals(
      GatewayConfig.resolveHost(Some("!!!"), Some("???")),
      anyV4,
      "both legs illegal falls to the default"
    )

  test("resolveHost accepts IPv6 literals and hostnames on either leg"):
    val v6 = Host.fromString("::1").get
    assertEquals(GatewayConfig.resolveHost(Some("::1"), None), v6)
    assertEquals(GatewayConfig.resolveHost(None, Some("::1")), v6)
    assertEquals(
      GatewayConfig.resolveHost(None, Some("gateway.lan")),
      Host.fromString("gateway.lan").get
    )

  test("configFileHost reads the explicit 'host' key and tolerates missing/empty/garbage"):
    val tmp = os.temp.dir(prefix = "gw-host-spec")
    val savedRoot = nebflow.shared.PathUtil.dataRoot
    try
      nebflow.shared.PathUtil.setDataRoot(tmp)
      // 无配置文件 → None
      assertEquals(GatewayConfig.configFileHost(), None)
      // 空对象 → None
      os.write.over(tmp / nebflow.shared.Branding.configFileName, "{}")
      assertEquals(GatewayConfig.configFileHost(), None)
      // 显式 host 键（字符串）→ 命中原文
      os.write.over(tmp / nebflow.shared.Branding.configFileName, """{"host": "127.0.0.1", "port": 6199}""")
      assertEquals(GatewayConfig.configFileHost(), Some("127.0.0.1"))
      // 非法 JSON → None（绝不抛错）
      os.write.over(tmp / nebflow.shared.Branding.configFileName, "{not json")
      assertEquals(GatewayConfig.configFileHost(), None)
      // 非字符串 host（数字/布尔）→ None（合法性由 Host.fromString 判，读面只认字符串）
      os.write.over(tmp / nebflow.shared.Branding.configFileName, """{"host": 127}""")
      assertEquals(GatewayConfig.configFileHost(), None)
      os.write.over(tmp / nebflow.shared.Branding.configFileName, """{"host": true}""")
      assertEquals(GatewayConfig.configFileHost(), None)
    finally
      nebflow.shared.PathUtil.setDataRoot(savedRoot)
      os.remove.all(tmp)
    end try

  test("no 'host' key on disk resolves to 0.0.0.0 — the existing-install regression pin"):
    // 回退口径（冲突 2b）的端到端钉：存量根（无 host 键）+ 无 env ⇒ 绑定主机与
    // 旧链逐字相同。configFileHost 的 None 与 resolveHost 的兜底在同一断言里合流。
    val tmp = os.temp.dir(prefix = "gw-host-regression")
    val savedRoot = nebflow.shared.PathUtil.dataRoot
    try
      nebflow.shared.PathUtil.setDataRoot(tmp)
      os.write.over(tmp / nebflow.shared.Branding.configFileName, """{"port": 6199}""")
      assertEquals(GatewayConfig.configFileHost(), None)
      assertEquals(GatewayConfig.resolveHost(None, GatewayConfig.configFileHost()), anyV4)
    finally
      nebflow.shared.PathUtil.setDataRoot(savedRoot)
      os.remove.all(tmp)
    end try

end GatewayHostConfigSpec
