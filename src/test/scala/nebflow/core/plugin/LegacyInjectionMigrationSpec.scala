package nebflow.core.plugin

import cats.effect.IO
import cats.syntax.all.*
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * B7 两层注入·老插件迁移兼容验收（协议批 #5320/#5767；设计稿《插件两层注入协议_
 * 现状对比__20261218_120114》B7 行，依赖 B3）。
 *
 * 验收判据：**24 个已装包 dry-run 0 误伤**。
 *
 * 负控口径（两步红法）：`legacyInjectionOf` 在本批基点 `d47feae70`（B6）上
 * **不存在**——同一断言在基点上编译期红。
 *
 * 覆盖面：
 *   1. bot 型旧包（无新键）⇒ 映射 for bot 全量（prompt=botPrompt、capabilities=
 *      botCapabilities、tools=builtin 授予＋引擎动词），forDelegate 无段；
 *   2. 项目型旧包带引擎动词 ⇒ for delegate 全量，**交互性动词先收紧**（写类/
 *      录制动词不进 1 / 2 级段——今日已装项目中仅 computer-use 命中）；
 *   3. 有显式声明 ⇒ None（声明权威，无映射）；
 *   4. 已装形态合成集 dry-run（24 包形状代表）⇒ 逐包 Right + 零 injection 告警 +
 *      映射与今日行为一致；
 *   5. repo 在库六包（bot-creator / email / imagegen / pet-creator / ptc-javascript /
 *      ptc-python，email 为唯一 bot 型）整包拷贝 dry-run ⇒ 全部 Right + 零误伤。
 *
 * 生产数据根（C:\Users\admin\.stand\plugins 等 25 包）的真 dry-run 走只读脚本
 * （证据目录），不进 CI——本 spec 是其可复现夹具面。
 */
class LegacyInjectionMigrationSpec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 60.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-legacy-injection-migration"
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

  private def writeToolsGrant(dir: os.Path, tools: List[String]): Unit =
    val ns = dir / "org.nebflow"
    os.makeDir.all(ns)
    os.write.over(ns / "tools.json", s"""{"tools":[${tools.map(t => s""""$t"""").mkString(",")}]}""")

  private def writeSkill(dir: os.Path, skill: String): Unit =
    os.makeDir.all(dir / "skills" / skill)
    os.write.over(
      dir / "skills" / skill / "SKILL.md",
      s"""---
         |name: $skill
         |description: $skill test skill
         |---
         |# $skill
         |body""".stripMargin
    )

  private val clickVerb = nebflow.core.tools.DesktopClickTool.Name
  private val shotVerb = nebflow.core.tools.DesktopScreenshotTool.Name

  // ── fixtures ─────────────────────────────────────────────────────────

  // bot-legacy：bot 型旧包（type=bot + org.nebflow/bot 有 prompt/capabilities + tools 授予，无 injection 键）
  private val botLegacy = pluginDir("bot-legacy")
  writeManifest(
    botLegacy,
    "bot-legacy",
    extra =
      ""","type":"bot","extensions":{"org.nebflow/bot":{"prompt":"legacy bot prompt","capabilities":["mail-read","mail-send"]}}"""
  )
  writeToolsGrant(botLegacy, List("WebSearch"))
  writeSkill(botLegacy, "usage")

  // computer-use：项目型旧包带引擎动词（分域表按包名 computer-use 放行——设计稿
  // 「今日已装项目中仅 computer-use 命中」的对位夹具；写类交互动词 + 观测非交互动词
  // 各一 + builtin 授予）
  private val projEngine = pluginDir("computer-use")
  writeManifest(
    projEngine,
    "computer-use",
    extra = s""","extensions":{"org.nebflow/engine-tools":["$clickVerb","$shotVerb"]}"""
  )
  writeToolsGrant(projEngine, List("Curl"))
  writeSkill(projEngine, "usage")

  // proj-decl：项目型带显式声明（映射让位）
  private val projDecl = pluginDir("proj-decl")
  writeManifest(
    projDecl,
    "proj-decl",
    extra = ""","extensions":{"org.nebflow/injection":{"forDelegate":{"tools":["Curl"]}}}"""
  )
  writeSkill(projDecl, "usage")

  private def resolveDef(name: String): IO[PluginRegistry.PluginDef] =
    PluginRegistry.resolve(name).map {
      case Left(err)   => fail(s"'$name' 应装载成功: $err")
      case Right(defn) => defn
    }

  private def assertZeroInjectionWarnings(defn: PluginRegistry.PluginDef): Unit =
    assertEquals(
      defn.warnings.filter(_.contains("org.nebflow/injection")),
      Nil,
      s"旧包 ${defn.name} 不得产生 injection 告警（0 误伤）"
    )

  // ── 1. bot 型旧包 ⇒ for bot 全量 ─────────────────────────────────────

  test("bot 型旧包：映射 for bot 全量（prompt/capabilities/tools），forDelegate 无段"):
    for
      defn <- resolveDef("bot-legacy")
      _ = assertZeroInjectionWarnings(defn)
      mapped = PluginRegistry.legacyInjectionOf(defn).getOrElse(fail("旧包应有迁移映射"))
      forBot = mapped.forBot.getOrElse(fail("bot 型应映射出 forBot 段"))
      _ = assertEquals(forBot.prompt, Some("legacy bot prompt"), "prompt = botPrompt")
      _ = assertEquals(forBot.capabilities, List("mail-read", "mail-send"), "capabilities = botCapabilities")
      _ = assertEquals(forBot.tools, List("WebSearch"), "tools = builtin 授予（无引擎动词）")
      _ = assertEquals(mapped.forDelegate, None, "bot 型旧包不映射 forDelegate 段")
    yield ()

  // ── 2. 项目型带引擎动词 ⇒ for delegate 全量 + 交互性收紧 ─────────────

  test("项目型旧包带引擎动词：for delegate 全量，交互性动词先收紧（不进 1/2 级段）"):
    for
      defn <- resolveDef("computer-use")
      _ = assertZeroInjectionWarnings(defn)
      mapped = PluginRegistry.legacyInjectionOf(defn).getOrElse(fail("旧包应有迁移映射"))
      forDelegate = mapped.forDelegate.getOrElse(fail("项目型应映射出 forDelegate 段"))
      _ = assertEquals(mapped.forBot, None, "项目型旧包不映射 forBot 段")
      _ = assert(forDelegate.tools.contains("Curl"), s"builtin 授予应保留，得 ${forDelegate.tools}")
      _ = assert(forDelegate.tools.contains(shotVerb), s"非交互观测动词应保留，得 ${forDelegate.tools}")
      _ = assert(!forDelegate.tools.contains(clickVerb), s"写类交互动词必须收紧（不进 1/2 级段），得 ${forDelegate.tools}")
    yield ()

  // ── 3. 有显式声明 ⇒ None ─────────────────────────────────────────────

  test("有显式 injection 声明 ⇒ 无映射（声明权威）"):
    for
      defn <- resolveDef("proj-decl")
      _ = assertEquals(PluginRegistry.legacyInjectionOf(defn), None, "声明在场 ⇒ 映射让位")
    yield ()

  // ── 4. 已装形态合成集 dry-run ────────────────────────────────────────

  test("已装形态合成集 dry-run：逐包 Right + 零 injection 告警 + 映射与今日行为一致"):
    // 生产数据根 25 包的真实构成（B1–B3 落地报告核对）：22 个缺省 Project +
    // 3 个显式 type=project（comic-story-theater / pscube-sim / tokenworks-dev），
    // type=bot = 0；此处按形状合成（名称对位，manifest 键缺省同构）。
    val explicitProject = List("comic-story-theater", "pscube-sim", "tokenworks-dev")
    val defaultProject = List(
      "academic-research",
      "article-illustrator",
      "browser-use",
      "computer-use",
      "copy-writing",
      "data-viz",
      "doc-writer",
      "git-viz",
      "imagegen-workflow",
      "knowledge-base",
      "market-scan",
      "meeting-notes",
      "mindmap",
      "ppt-builder",
      "project-template",
      "repocard",
      "sheet-tools",
      "stand-plugins",
      "web-clipper",
      "web-search-pro",
      "webpage-reader",
      "website"
    )
    val shapes = explicitProject.map(_ -> true) ++ defaultProject.map(_ -> false)
    assert(shapes.size == 25, s"合成集应对位 25 包，得 ${shapes.size}")
    val results = shapes.traverse { case (name, explicit) =>
      val dir = pluginDir(s"shape-$name")
      writeManifest(dir, s"shape-$name", extra = if explicit then ""","type":"project"""" else "")
      writeSkill(dir, "usage")
      PluginRegistry.resolve(s"shape-$name").map {
        case Left(err) => fail(s"shape-$name 应装载成功: $err")
        case Right(defn) =>
          assertZeroInjectionWarnings(defn)
          val mapped = PluginRegistry.legacyInjectionOf(defn).getOrElse(fail(s"shape-$name 应有映射"))
          assert(mapped.forBot.isEmpty, "项目型不映射 forBot 段")
          assert(mapped.forDelegate.isDefined, "项目型映射 forDelegate 全量")
          assertEquals(defn.pluginType, PluginRegistry.PluginType.Project, "形状对位：全部 Project 型")
      }
    }
    results.map(_ => ())

  // ── 5. repo 在库六包整包 dry-run ─────────────────────────────────────

  test("repo 在库六包 dry-run：整包拷贝全部 Right + 零误伤 + email(bot 型) 映射 for bot 全量"):
    val repoPlugins = os.pwd / "plugins"
    assert(os.isDir(repoPlugins), s"repo plugins 目录应存在: $repoPlugins")
    val names = os.list(repoPlugins).filter(os.isDir).map(_.last).toList.sorted
    assert(names.contains("email"), s"repo 应含 email 包，得 $names")
    val loadResults = names.traverse { name =>
      val target = tempRoot / "plugins" / name
      if !os.exists(target) then os.copy(repoPlugins / name, target)
      PluginRegistry.resolve(name).map {
        case Left(err) => fail(s"repo 包 '$name' 应装载成功: $err")
        case Right(defn) =>
          assertZeroInjectionWarnings(defn)
          val mapped = PluginRegistry.legacyInjectionOf(defn).getOrElse(fail(s"'$name' 应有迁移映射"))
          if defn.pluginType == PluginRegistry.PluginType.Bot then
            assert(mapped.forBot.isDefined, s"bot 型包 '$name' 应映射 for bot 全量")
            assert(mapped.forDelegate.isEmpty, s"bot 型包 '$name' 不映射 forDelegate 段")
          else
            assert(mapped.forDelegate.isDefined, s"项目型包 '$name' 应映射 for delegate 全量")
            assert(mapped.forBot.isEmpty, s"项目型包 '$name' 不映射 forBot 段")
      }
    }
    loadResults.flatMap { _ =>
      // email 是 repo 六包中唯一 type=bot（B3 报告核对）——映射面按 bot 型收口。
      PluginRegistry.resolve("email").map {
        case Left(err)   => fail(s"email 应装载: $err")
        case Right(defn) => assertEquals(defn.pluginType, PluginRegistry.PluginType.Bot, "repo email 包 = bot 型")
      }
    }

end LegacyInjectionMigrationSpec
