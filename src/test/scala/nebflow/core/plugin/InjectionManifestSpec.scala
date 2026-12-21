package nebflow.core.plugin

import cats.effect.IO
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * B3 两层注入·清单字段验收（协议批 #5320/#5767；设计稿《插件两层注入协议_现状
 * 对比__20261218_120114》B3 行，依赖 B2）。
 *
 * 验收判据：**旧插件快照逐字节一致 spec；缺键 / 越界告警 spec**。
 *
 * 负控口径（两步红法）：`InjectionDecl` / `InjectionSegment` /
 * `PluginDef.injection` / `parseInjectionDecl` 在本批基点 `ea7848318`（B2）上
 * **不存在**——同一断言在基点上编译期红（符号缺失）。
 *
 * 覆盖面：
 *   1. 缺键 = 旧行为逐字节不变：无 `org.nebflow/injection` 的包 ⇒ injection =
 *      None、零新增告警、装载照旧；
 *   2. 全块解析：forBot / forDelegate 段（prompt/capabilities/knowledge/tools）
 *      + 工具级交互性标记精确落字段；
 *   3. 越界告警：未知顶层键 / 未知段键 ⇒ 告警（装载不受扰——增量键永不拒载）；
 *   4. 类型错告警：prompt 非字符串 / tools 值非布尔 ⇒ 告警 + 忽略该值；
 *   5. 工具名越界告警：引擎动词不属本插件 / builtin 不在本包授予内 ⇒ 告警
 *      （授予面仍由 B1/B2 行为判定把守，声明不扩权）；
 *   6. 旧包快照零误伤：真实在库包（repo `plugins/email`，type=bot、无新键）
 *      resolve Right + injection = None + 零新增告警。
 */
class InjectionManifestSpec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 60.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-plugin-injection-manifest"
  private val originalRoot = PathUtil.dataRoot

  PathUtil.setDataRoot(tempRoot)
  os.remove.all(tempRoot)
  os.makeDir.all(tempRoot)

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  private def pluginDir(name: String): os.Path =
    val d = tempRoot / "plugins" / name
    os.makeDir.all(d)
    d

  private def writeManifest(dir: os.Path, name: String, extra: String = ""): Unit =
    os.write.over(
      dir / "plugin.json",
      s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"$name","version":"1.0.0","description":"$name fixture plugin"$extra}"""
    )

  private def writeSkill(dir: os.Path, skill: String, body: String): Unit =
    os.makeDir.all(dir / "skills" / skill)
    os.write.over(
      dir / "skills" / skill / "SKILL.md",
      s"""---
         |name: $skill
         |description: $skill test skill
         |---
         |# $skill
         |$body""".stripMargin
    )

  // ── fixtures ─────────────────────────────────────────────────────────

  // plain：无 injection 块（缺键 = 旧行为逐字节不变）
  private val plain = pluginDir("plain")
  writeManifest(plain, "plain")
  writeSkill(plain, "howto", "body")

  // full-decl：全块两段 + 工具级交互性标记（MCP 工具名装载层不猜——如实记录）
  private val fullDecl = pluginDir("full-decl")

  writeManifest(
    fullDecl,
    "full-decl",
    extra = ""","extensions":{"org.nebflow/injection":{
         |"forBot":{"prompt":"bot 沟通要求","capabilities":["mail-read"],"knowledge":"知识段文本","tools":["WebSearch"]},
         |"forDelegate":{"prompt":"派发沟通要求","tools":["WebSearch","WebFetch"]},
         |"tools":{"send_email":true,"check_new_emails":false}
        |}}""".stripMargin.replace("\n", "")
  )
  writeSkill(fullDecl, "usage", "body")

  // messy-keys：越界键（顶层 + 段内）
  private val messyKeys = pluginDir("messy-keys")

  writeManifest(
    messyKeys,
    "messy-keys",
    extra = ""","extensions":{"org.nebflow/injection":{
         |"forBot":{"prompt":"p","bogusSeg":"x"},
         |"bogusTop":1
        |}}""".stripMargin.replace("\n", "")
  )
  writeSkill(messyKeys, "usage", "body")

  // bad-types：prompt 非字符串 + tools 值非布尔
  private val badTypes = pluginDir("bad-types")

  writeManifest(
    badTypes,
    "bad-types",
    extra = ""","extensions":{"org.nebflow/injection":{
         |"forBot":{"prompt":123},
         |"tools":{"send_email":"yes"}
        |}}""".stripMargin.replace("\n", "")
  )
  writeSkill(badTypes, "usage", "body")

  // out-of-scope-tools：引擎动词不属本插件 + builtin 未授予
  private val outOfScope = pluginDir("out-of-scope-tools")

  writeManifest(
    outOfScope,
    "out-of-scope-tools",
    extra =
      ""","extensions":{"org.nebflow/injection":{"tools":{"desktop_click":true,"WebSearch":false,"send_email":true}}}"""
  )
  writeSkill(outOfScope, "usage", "body")

  // ── 1. 缺键 = 旧行为逐字节不变 ───────────────────────────────────────

  test("缺键：injection = None、零新增告警、装载照旧"):
    for
      p <- PluginRegistry.resolve("plain")
      _ = assert(p.isRight, s"plain 应正常装载，得 $p")
      defn = p.fold(err => fail(s"应装载成功: $err"), identity)
      _ = assertEquals(defn.injection, None)
      _ = assertEquals(
        defn.warnings.filter(_.contains("org.nebflow/injection")),
        Nil,
        "缺键不得产生任何 injection 告警"
      )
    yield ()

  // ── 2. 全块解析 ──────────────────────────────────────────────────────

  test("全块：forBot/forDelegate 两段 + 工具级交互性标记精确落字段"):
    for
      p <- PluginRegistry.resolve("full-decl")
      defn = p.fold(err => fail(s"应装载成功: $err"), identity)
      decl = defn.injection.getOrElse(fail("injection 声明应存在"))
      forBot = decl.forBot.getOrElse(fail("forBot 段应存在"))
      forDelegate = decl.forDelegate.getOrElse(fail("forDelegate 段应存在"))
      _ = assertEquals(forBot.prompt, Some("bot 沟通要求"))
      _ = assertEquals(forBot.capabilities, List("mail-read"))
      _ = assertEquals(forBot.knowledge, Some("知识段文本"))
      _ = assertEquals(forBot.tools, List("WebSearch"))
      _ = assertEquals(forDelegate.prompt, Some("派发沟通要求"))
      _ = assertEquals(forDelegate.tools, List("WebSearch", "WebFetch"))
      _ = assertEquals(decl.interactiveTools, Map("send_email" -> true, "check_new_emails" -> false))
      // 声明不扩权：MCP 工具名照实记录，零越界告警（MCP 名握手后才可验）
      _ = assertEquals(defn.warnings.filter(_.contains("org.nebflow/injection")), Nil)
    yield ()

  // ── 3. 越界键告警（装载不受扰）────────────────────────────────────────

  test("越界键：未知顶层键与段键 ⇒ 告警，装载照旧"):
    for
      p <- PluginRegistry.resolve("messy-keys")
      defn = p.fold(err => fail(s"应装载成功: $err"), identity)
      _ = assert(defn.injection.isDefined, "越界键不拒载，声明面照常解析")
      hits = defn.warnings.filter(_.contains("org.nebflow/injection"))
      _ = assert(hits.exists(_.contains("bogusTop")), s"未知顶层键应告警，得 $hits")
      _ = assert(hits.exists(_.contains("bogusSeg")), s"未知段键应告警，得 $hits")
      _ = assert(hits.forall(_.contains("ignored")), "越界告警必须写明 ignored（不拒载语义）")
    yield ()

  // ── 4. 类型错告警（告警 + 忽略该值）──────────────────────────────────

  test("类型错：prompt 非字符串 / tools 值非布尔 ⇒ 告警 + 忽略，装载照旧"):
    for
      p <- PluginRegistry.resolve("bad-types")
      defn = p.fold(err => fail(s"应装载成功: $err"), identity)
      decl = defn.injection.getOrElse(fail("声明块存在（含合法骨架）时应解析"))
      forBot = decl.forBot.getOrElse(fail("forBot 段应存在"))
      _ = assertEquals(forBot.prompt, None, "非字符串 prompt 忽略")
      _ = assertEquals(decl.interactiveTools, Map.empty, "非布尔工具标记条目忽略")
      hits = defn.warnings.filter(_.contains("org.nebflow/injection"))
      _ = assert(hits.exists(_.contains("prompt must be a string")), s"应告警 prompt 类型错，得 $hits")
      _ = assert(hits.exists(_.contains("must be a boolean")), s"应告警 tools 值类型错，得 $hits")
    yield ()

  // ── 5. 工具名越界告警（引擎动词不属本插件 / builtin 未授予）──────────

  test("工具名越界：非本插件引擎动词与本包未授予 builtin ⇒ 告警（声明不扩权）"):
    for
      p <- PluginRegistry.resolve("out-of-scope-tools")
      defn = p.fold(err => fail(s"应装载成功: $err"), identity)
      decl = defn.injection.getOrElse(fail("声明应存在"))
      _ = assertEquals(decl.interactiveTools.keys.toSet, Set("desktop_click", "WebSearch", "send_email"))
      hits = defn.warnings.filter(_.contains("org.nebflow/injection"))
      _ = assert(hits.exists(_.contains("desktop_click")), s"引擎动词不属本插件应告警，得 $hits")
      _ = assert(hits.exists(_.contains("WebSearch")), s"未授予 builtin 应告警，得 $hits")
      _ = assert(!hits.exists(_.contains("send_email")), "MCP 工具名装载层不猜，不应告警")
      // 授予面不因声明扩权：engineTools 仍为 Nil（B2 行为判定把守授予）
      _ = assertEquals(defn.engineTools, Nil)
      _ = assertEquals(defn.toolsExtension, Nil)
    yield ()

  // ── 6. 旧包快照零误伤 ────────────────────────────────────────────────

  test("旧包快照：repo plugins/email（type=bot、无新键）⇒ resolve Right + injection None + 零新增告警"):
    // 只搬清单正字三件（判据 = **真实 plugin.json 原文**解析零误伤：type=bot、
    // extensions[org.nebflow/bot]、无 injection 新键）
    val repoEmail = os.pwd / "plugins" / "email"
    assert(os.isDir(repoEmail), s"repo email 包应存在: $repoEmail")
    val target = tempRoot / "plugins" / "email"
    if !os.exists(target) then
      os.makeDir.all(target / "skills" / "mail-usage")
      os.copy(repoEmail / "plugin.json", target / "plugin.json")
      os.copy(repoEmail / "Plugin.md", target / "Plugin.md")
      os.copy(repoEmail / "skills" / "mail-usage" / "SKILL.md", target / "skills" / "mail-usage" / "SKILL.md")
    for
      p <- PluginRegistry.resolve("email")
      defn = p.fold(err => fail(s"应装载成功: $err"), identity)
      _ = assertEquals(defn.pluginType, PluginRegistry.PluginType.Bot)
      _ = assertEquals(defn.injection, None, "无新键 ⇒ None（缺键逐字节不变）")
      _ = assertEquals(
        defn.warnings.filter(_.contains("org.nebflow/injection")),
        Nil,
        "旧包零新增告警"
      )
    yield ()

end InjectionManifestSpec
