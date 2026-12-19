package nebflow.core.secrets

import io.circe.parser.parse
import munit.FunSuite
import nebflow.shared.PathUtil

import java.nio.charset.StandardCharsets
import java.nio.file.Files

import scala.jdk.CollectionConverters.*

/**
 * 密钥缺失自检/巡检（台账 #5492）— 判定与取证件纪律的验收网。
 *
 * 全部用例跑在一次性数据根上（`<tmp>/data/`），配置里的引用用**假 hex**
 * （固定测试形状，绝不使用任何真实密钥值；目录里也只写假值文件）。
 * Pins:
 *   - 引用扫描：配置 JSON 全树（configJsonWritePath；llm.providers / search / 任意嵌套）的
 *     `secret:config-<32hex>` 形状都被收集；非托管形状（明文、其他前缀）不收；
 *   - 缺失判定：只做存在性检查；secrets 目录整体缺席 = 全部引用缺失；
 *   - 巡检状态迁移：齐→缺（新缺）响亮 + 取证件文件落地（载荷只含
 *     名字/大小/时间戳——结构上没有值槽位）；缺→齐记恢复；首跑对账不打迁移；
 *   - 读数快照形状：checkedAt/total/missing.{count,refs}。
 */
class SecretsHealthSpec extends FunSuite:

  private val FakeRef1 = "secret:config-0123456789abcdef0123456789abcdef"
  private val FakeRef2 = "secret:config-ffffffffffffffffffffffffffffffff"
  private val Name1 = FakeRef1.stripPrefix("secret:")
  private val Name2 = FakeRef2.stripPrefix("secret:")

  private def newRoot(): os.Path =
    val root = os.temp.dir(prefix = "secrets-health-spec")
    PathUtil.setDataRoot(root) // SecretsAudit 写日志面按 dataRoot 取根（本 spec 不触发审计，只是隔离卫生）
    root

  private def writeConfig(root: os.Path, json: String): Unit =
    os.makeDir.all(root)
    os.write.over(PathUtil.configJsonWritePath(root), json, createFolders = true)

  // ── 引用扫描 ─────────────────────────────────────────────────────────────

  test("config scan collects managed refs from every nested section, ignores non-managed shapes"):
    val root = newRoot()
    writeConfig(
      root,
      s"""{
         |  "llm": {"providers": {"zhipu": {"apiKey": "$FakeRef1"}, "openai": {"apiKey": "sk-plaintext-not-managed"}}},
         |  "search": {"apiKey": "$FakeRef2", "fetchApiKey": "", "providers": {"bing": {"apiKey": "secret:config-nothex"}}},
         |  "misc": {"note": "secret:config-0123456789abcdef0123456789abcdef"}
         |}
         |""".stripMargin
    )
    val refs = SecretsHealth.configRefs(root)
    // 命中三处（llm + search + misc 重复），去重后 = 两枚托管引用；
    // 明文（sk-…）与形状不合规（secret:config-nothex）都不收。
    assertEquals(refs, List(FakeRef1, FakeRef2))

  test("missing check reports only refs whose backing file is absent; missing dir = all missing"):
    val root = newRoot()
    writeConfig(root, s"""{"llm": {"providers": {"a": {"apiKey": "$FakeRef1"}, "b": {"apiKey": "$FakeRef2"}}}}""")
    os.makeDir.all(root / "secrets")
    os.write(root / "secrets" / Name1, "test-fake-value-1")
    val snap = SecretsHealth.check(root)
    assertEquals(snap.refs, List(FakeRef1, FakeRef2))
    assertEquals(snap.missingRefs, List(FakeRef2), "only the file-less ref is missing")

    val emptyRoot = newRoot()
    writeConfig(emptyRoot, s"""{"llm": {"providers": {"a": {"apiKey": "$FakeRef1"}}}}""")
    val noDir = SecretsHealth.check(emptyRoot)
    assertEquals(noDir.missingRefs, List(FakeRef1), "absent secrets dir = every ref missing")

  // ── 巡检状态迁移 + 取证件 ────────────────────────────────────────────────

  test("patrol healthy→missing transitions loud and writes evidence with names/sizes/timestamps only"):
    val root = newRoot()
    writeConfig(root, s"""{"llm": {"providers": {"a": {"apiKey": "$FakeRef1"}, "b": {"apiKey": "$FakeRef2"}}}}""")
    os.makeDir.all(root / "secrets")
    os.write(root / "secrets" / Name1, "test-fake-value-1")
    os.write(root / "secrets" / Name2, "test-fake-value-2")
    val healthy = SecretsHealth.check(root)
    assertEquals(healthy.missingCount, 0, "both backing files present = healthy baseline")

    // 模拟静默清空：删光两枚引用的在位文件（取证现场的整目录清空形状），
    // 并留一个「非引用」文件——目录清单必须有东西可断言。
    os.remove(root / "secrets" / Name1)
    os.remove(root / "secrets" / Name2)
    os.write(root / "secrets" / "weixin-token-fake", "test-fake-value-3")
    val after = SecretsHealth.patrol(root, Some(healthy))
    assertEquals(after.missingRefs, List(FakeRef1, FakeRef2), "healthy→missing must be detected")

    val logs = os.list(root / "logs").filter(_.last.startsWith("secrets-missing-")).toList
    assertEquals(logs.length, 1, "exactly one evidence file per transition")
    val payload = parse(os.read(logs.head)).getOrElse(fail("evidence file must be valid JSON"))
    val missing = payload.hcursor.downField("missingRefs").as[List[String]].getOrElse(Nil)
    assertEquals(missing, List(FakeRef1, FakeRef2))
    val dir = payload.hcursor.downField("dir").as[List[io.circe.Json]].getOrElse(Nil)
    // 清单是文件名/大小/时间戳（两枚引用文件已清空，只剩非引用的残留件），
    // 绝无内容槽位。
    assertEquals(dir.map(_.hcursor.downField("name").as[String].getOrElse("")), List("weixin-token-fake"))
    assert(dir.forall(_.hcursor.downField("size").as[Long].isRight), "listing carries size")
    assert(dir.forall(_.hcursor.downField("ctime").as[Long].isRight), "listing carries ctime")
    assert(dir.forall(_.hcursor.downField("mtime").as[Long].isRight), "listing carries mtime")
    val text = os.read(logs.head)
    assert(!text.contains("test-fake-value"), "evidence payload must never carry a file content")

  test("patrol missing→healthy logs recovery and writes no new evidence"):
    val root = newRoot()
    writeConfig(root, s"""{"llm": {"providers": {"a": {"apiKey": "$FakeRef1"}}}}""")
    val missing = SecretsHealth.Snapshot(1L, List(FakeRef1), List(FakeRef1))
    os.makeDir.all(root / "secrets")
    os.write(root / "secrets" / Name1, "test-fake-value-1")
    val after = SecretsHealth.patrol(root, Some(missing))
    assertEquals(after.missingCount, 0)
    assert(!os.exists(root / "logs"), "recovery transition must not create logs/ (no evidence file)")

  // ── 读数快照 ─────────────────────────────────────────────────────────────

  test("snapshot JSON shape: checkedAt/total/missing.count/missing.refs"):
    val s = SecretsHealth.Snapshot(1234L, List(FakeRef1, FakeRef2), List(FakeRef2))
    val j = SecretsHealth.snapshotJson(s)
    assertEquals(j.hcursor.downField("total").as[Int].getOrElse(-1), 2)
    assertEquals(j.hcursor.downField("missing").downField("count").as[Int].getOrElse(-1), 1)
    assertEquals(j.hcursor.downField("missing").downField("refs").as[List[String]].getOrElse(Nil), List(FakeRef2))
    assertEquals(j.hcursor.downField("checkedAt").as[Long].getOrElse(0L), 1234L)

end SecretsHealthSpec
