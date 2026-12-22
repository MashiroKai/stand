package nebflow.core.daemon

import io.circe.parser.decode
import io.circe.syntax.*
import munit.FunSuite

/**
 * #5820（常驻进程面板按 Bot 分组）：`DaemonConfig.ownerBotId` 稀疏键契约。
 * None ⇒ 编码**省键**（既有 daemons.json 读入写出逐字节等价，与 `configPanel`
 * 同一条纪律）；Some ⇒ 加性出键。解码对缺席键 / 显式 null / 空白串全量容错
 * （daemons.json 是 AGENT-WRITABLE 面，解码必须不炸）。
 */
class DaemonOwnerBotSpec extends FunSuite:

  test("legacy entry without ownerBotId decodes to None") {
    val json = """{"id":"web","name":"Web Server","command":["npm","run","dev"],"autoStart":true}"""
    val decoded = decode[DaemonConfig](json)
    assert(decoded.isRight)
    assertEquals(decoded.map(_.ownerBotId), Right(None))
  }

  test("unassigned config encodes WITHOUT ownerBotId key (sparse-key pin)") {
    val cfg = DaemonConfig(id = "web", name = "Web Server", command = List("npm", "run", "dev"))
    val json = cfg.asJson.noSpaces
    assert(!json.contains("ownerBotId"), s"unassigned config must omit the key, got: $json")
    // round-trip stability：encode(None) 再解码回同一配置（零迁移）。
    assertEquals(decode[DaemonConfig](json), Right(cfg))
  }

  test("assigned config encodes WITH ownerBotId and round-trips") {
    val cfg =
      DaemonConfig(id = "web", name = "Web Server", command = List("npm"), ownerBotId = Some("bot-spider"))
    val json = cfg.asJson.noSpaces
    assert(json.contains("\"ownerBotId\":\"bot-spider\""), s"got: $json")
    assertEquals(decode[DaemonConfig](json), Right(cfg))
  }

  test("explicit null / blank ownerBotId normalize to None on decode") {
    val nullJson = """{"id":"a","name":"A","command":["x"],"ownerBotId":null}"""
    assertEquals(decode[DaemonConfig](nullJson).map(_.ownerBotId), Right(None))
    val blankJson = """{"id":"a","name":"A","command":["x"],"ownerBotId":"   "}"""
    assertEquals(decode[DaemonConfig](blankJson).map(_.ownerBotId), Right(None))
  }

  test("ownerBotId value is trimmed on decode") {
    val json = """{"id":"a","name":"A","command":["x"],"ownerBotId":" bot-7 "}"""
    assertEquals(decode[DaemonConfig](json).map(_.ownerBotId), Right(Some("bot-7")))
  }

  test("configPanel drop behavior unchanged alongside ownerBotId drop") {
    // 两个稀疏键互不干扰：既有 configPanel=None 省键语义不被本次改动架空。
    val cfg = DaemonConfig(id = "a", name = "A", command = List("x"), ownerBotId = Some("b"))
    val json = cfg.asJson.noSpaces
    assert(json.contains("\"ownerBotId\":\"b\""), s"got: $json")
    assert(!json.contains("configPanel"), s"got: $json")
  }
