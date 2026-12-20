package nebflow.neblink

import io.circe.parser.*
import munit.FunSuite
import nebflow.neblink.core.*
import nebflow.neblink.core.NeblinkCodecs.{*, given}

/**
 * 统一更新系统 M3 ③ 线格式定向验收：心跳响应 `update.target` 解码 + 心跳请求
 * `build`/`channel` 字段名对齐（与 link-server M2 收侧逐字对齐，防漂移）。
 *
 * 对齐锚 = link-server `model.rs`：`HeartbeatRequest{build,channel}`（serde
 * camelCase，单词不变形）/ `HeartbeatResponse{update:{target:{version,build,
 * channel,manifestUrl,publishedAt}}}`（`UpdateTargetView` 逐字）。
 */
class NeblinkHeartbeatUpdateWireSpec extends FunSuite:

  test("心跳响应 update.target 全字段解码（serde camelCase 键名逐字）") {
    val body = """{"peers": [],
      "update": {"target": {
        "version": "2026.10.20", "build": "71452cd2", "channel": "stable",
        "manifestUrl": "https://mystand.space/updates/manifest.json",
        "publishedAt": "2026-10-20T12:00:00Z"
      }}}"""
    val decoded = decode[HeartbeatResponse](body)
    assert(decoded.isRight, decoded)
    val hb = decoded.toOption.get
    val target = hb.update
    assert(target.isDefined, "update.target must decode")
    val t = target.get
    assertEquals(t.version, "2026.10.20")
    assertEquals(t.build, Some("71452cd2"))
    assertEquals(t.channel, "stable")
    assertEquals(t.manifestUrl, Some("https://mystand.space/updates/manifest.json"))
    assertEquals(t.publishedAt, Some("2026-10-20T12:00:00Z"))
  }

  test("已收敛设备（无 update 键）⇒ None —— wire 对 insync 多数保持字节稳定") {
    val body = """{"peers": [{"deviceId": "d1", "deviceName": "A", "platform": "mac",
      "endpoints": [], "online": true}]}"""
    val decoded = decode[HeartbeatResponse](body)
    assert(decoded.isRight, decoded)
    assertEquals(decoded.toOption.get.update, None)
    assertEquals(decoded.toOption.get.peers.map(_.deviceId), List("d1"))
  }

  test("update 键在但 target 缺失 ⇒ None（宽容解码，不炸心跳）") {
    val body = """{"peers": [], "update": {}}"""
    val decoded = decode[HeartbeatResponse](body)
    assert(decoded.isRight, decoded)
    assertEquals(decoded.toOption.get.update, None)
  }

  test("target build 可缺（旧 server 记账形态）⇒ None 字段，version 恒在") {
    val body = """{"peers": [], "update": {"target": {"version": "2026.10.20", "channel": "beta"}}}"""
    val decoded = decode[HeartbeatResponse](body)
    assert(decoded.isRight, decoded)
    val t = decoded.toOption.get.update
    assert(t.isDefined)
    assertEquals(t.get.build, None)
    assertEquals(t.get.channel, "beta")
  }

  test("target version 缺失（服务端记账违约）⇒ 整个 target 不可用（不猜）") {
    val body = """{"peers": [], "update": {"target": {"channel": "stable"}}}"""
    val decoded = decode[HeartbeatResponse](body)
    assert(decoded.isRight, decoded)
    assertEquals(decoded.toOption.get.update, None)
  }

  // ── #5540 三车道契约：clients 快照 + peers.kind（link-server 最终形状）─────────

  private val clientsJson = """[
    {"deviceId":"c-win","deviceName":"Office-Desktop","kind":"desktop-client","platform":"windows",
     "version":"2026.12.18","channel":"stable","online":true,"lastSeen":1766000000},
    {"deviceId":"c-ios","deviceName":"Mashiro-iPhone","kind":"mobile-client","platform":"ios",
     "version":null,"channel":null,"online":false,"lastSeen":1765999999}
  ]"""

  test("心跳响应 clients 全量快照解码（8 字段；version/channel 可 null；lastSeen 秒级原值）") {
    val body = s"""{"peers":[{"deviceId":"e1","deviceName":"Engine","platform":"darwin",
      "endpoints":[],"online":true,"kind":"engine"}],"clients":$clientsJson}"""
    val decoded = decode[HeartbeatResponse](body)
    assert(decoded.isRight, decoded)
    val hb = decoded.toOption.get
    assertEquals(hb.clients.map(_.deviceId), List("c-win", "c-ios"))
    val win = hb.clients.head
    assertEquals(win.kind, "desktop-client")
    assertEquals(win.version, "2026.12.18")
    assertEquals(win.channel, "stable")
    assertEquals(win.online, true)
    assertEquals(win.lastSeen, 1766000000L, "秒级时间戳原样透传")
    assertEquals(hb.clients(1).version, "")
    assertEquals(hb.clients(1).channel, "")
    assertEquals(hb.peers.head.kind, "engine")
  }

  test("登录响应（login/session 共用模型）clients 解码，缺键 ⇒ 空数组，畸形项丢弃不崩") {
    val withClients = s"""{"token":"t","networkId":"n","deviceId":"d",
      "peers":[{"deviceId":"e1","deviceName":"Engine","platform":"darwin","endpoints":[],"online":true}],
      "clients":$clientsJson}"""
    val ok = decode[LoginResponse](withClients)
    assert(ok.isRight, ok)
    assertEquals(ok.toOption.get.clients.size, 2)
    assertEquals(ok.toOption.get.peers.head.kind, "engine", "缺 kind 默认 engine")

    val noClients = """{"token":"t","networkId":"n","deviceId":"d","peers":[]}"""
    val absent = decode[LoginResponse](noClients)
    assert(absent.isRight, absent)
    assertEquals(absent.toOption.get.clients, Nil)

    val malformed = """{"peers":[],"clients":"not-an-array","someFutureField":{"a":1}}"""
    val bad = decode[HeartbeatResponse](malformed)
    assert(bad.isRight, bad)
    assertEquals(bad.toOption.get.clients, Nil, "非数组 clients 宽容折空，不拖垮心跳")

    val mixed = """{"peers":[],"clients":[{"deviceId":"ok"},"bad",{"deviceId":"ok2","kind":"unknown-kind"}]}"""
    val m = decode[HeartbeatResponse](mixed)
    assert(m.isRight, m)
    assertEquals(m.toOption.get.clients.map(_.deviceId), List("ok", "ok2"))
    assertEquals(m.toOption.get.clients.last.kind, "engine", "未知 kind 归一为 engine")
  }
end NeblinkHeartbeatUpdateWireSpec
