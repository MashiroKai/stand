package nebflow.agent

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.core.plugin.PluginRegistry
import nebflow.core.project.PluginInjection
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * B4 两层注入·Bot 0 级装配验收（协议批 #5320/#5767；设计稿《插件两层注入协议_
 * 现状对比__20261218_120114》B4 行，依赖 B3）。
 *
 * 验收判据：**0 级注入段渲染 spec（按 for bot 取值）**。
 *
 * 负控口径（两步红法）：`toolInteractiveForRender` / `botPluginEntry` 的 forBot
 * 分支 / `PluginInjection` 的 Bot 型 forDelegate 腿在本批基点 `a2508b81a`（B3）
 * 上**不存在或行为不同**——同一断言在基点上红。
 *
 * 覆盖面：
 *   1. 有 forBot 声明 ⇒ 0 级段按 for bot 取值渲染（沟通要求 / 能力 / 知识段 /
 *      skills / 非交互工具 / 交互面），旧 bot 字段（org.nebflow/bot）不再上段；
 *   2. 无声明（B7 迁移面）⇒ 旧渲染**逐字节不变**（bot 型旧包 = for bot 全量）；
 *   3. 交互性拆分（裁定③声明为主 + 引擎行为复核）：声明 true ⇒ 交互面；未声明
 *      builtin ⇒ 行为面（现白名单三件皆非交互 ⇒ 非交互 Tools 行）；
 *   4. 1 级 `<injected-plugins>` 对 Bot 型插件只取 for delegate 段（Plugin.md 与
 *      forBot 段不上执行侧）；无 forDelegate 段 ⇒ 零注入面（空块过滤）；
 *   5. 混合分配（project 型 + bot 型）⇒ project 型 Plugin.md 照旧、bot 型空块被
 *      过滤，块面干净。
 */
class BotZeroLevelInjectionSpec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 60.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-bot-zero-level-injection"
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

  private def writeManifest(dir: os.Path, name: String, description: String, extra: String = ""): Unit =
    os.write.over(
      dir / "plugin.json",
      s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"$name","version":"1.0.0","description":"$description","type":"bot"$extra}"""
    )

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

  private def writePluginMd(dir: os.Path, marker: String): Unit =
    os.write.over(dir / "Plugin.md", s"# Plugin.md for $marker\n\nBODY-$marker\n")

  // ── fixtures ─────────────────────────────────────────────────────────

  // bot-legacy：旧包形态（org.nebflow/bot 有 prompt/capabilities，无 injection 声明）
  private val botLegacy = pluginDir("bot-legacy")
  writeManifest(
    botLegacy,
    "bot-legacy",
    "legacy bot fixture plugin",
    extra = ""","extensions":{"org.nebflow/bot":{"prompt":"legacy bot prompt","capabilities":["mail-read","mail-send"]}}"""
  )
  writeSkill(botLegacy, "usage")
  writePluginMd(botLegacy, "bot-legacy")

  // bot-decl：新声明形态（forBot + forDelegate + 工具级交互性标记；org.nebflow/bot 旧字段并存——
  // 声明存在 ⇒ forBot 段权威，旧字段不上 0 级段）
  private val botDecl = pluginDir("bot-decl")
  writeManifest(
    botDecl,
    "bot-decl",
    "two-layer bot fixture plugin",
    extra =
      ""","extensions":{"org.nebflow/bot":{"prompt":"legacy bot prompt","capabilities":["legacy-cap"]},""" +
        """"org.nebflow/injection":{"forBot":{"prompt":"for-bot 沟通要求","capabilities":["cap-x"],""" +
        """"knowledge":"0 级知识段","tools":["WebSearch","send_email"]},""" +
        """"forDelegate":{"prompt":"delegate 沟通要求","tools":["WebFetch"]},""" +
        """"tools":{"send_email":true}}}"""
  )
  writeSkill(botDecl, "usage")
  writePluginMd(botDecl, "bot-decl")

  // project-plain：非 bot 型对照臂（1 级 Plugin.md 照旧；带 skill 满足装载面内容判据）
  private val projectPlain = pluginDir("project-plain")
  os.write.over(
    projectPlain / "plugin.json",
    s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"project-plain","version":"1.0.0","description":"plain project fixture plugin"}"""
  )
  writeSkill(projectPlain, "usage")
  writePluginMd(projectPlain, "project-plain")

  private def resolveDef(name: String): IO[PluginRegistry.PluginDef] =
    PluginRegistry.resolve(name).map {
      case Left(err)      => fail(s"'$name' 应装载成功: $err")
      case Right(defn)    => defn
    }

  // ── 1. 有 forBot 声明 ⇒ 按 for bot 取值渲染 ──────────────────────────

  test("forBot 声明：0 级段按 for bot 取值（沟通要求/能力/知识/非交互工具/交互面），旧字段不上段"):
    for
      defn <- resolveDef("bot-decl")
      section = BotIdentityResolver.buildBotPluginContextSection(List(defn))
      _ = assert(section.contains("## Bot Plugins"), s"段头应在，得:\n$section")
      _ = assert(section.contains("  - Instructions: for-bot 沟通要求"), s"forBot.prompt 应上段，得:\n$section")
      _ = assert(section.contains("  - Capabilities: cap-x"), s"forBot.capabilities 应上段，得:\n$section")
      _ = assert(section.contains("  - Knowledge: 0 级知识段"), s"forBot.knowledge 应上段，得:\n$section")
      _ = assert(section.contains("  - Tools: WebSearch"), s"非交互工具行应只含 WebSearch，得:\n$section")
      _ = assert(
        section.contains("  - Interactive tools (chat face: confirmation cards / user asks): send_email"),
        s"声明交互性工具应上交互面行，得:\n$section"
      )
      _ = assert(section.contains("  - Skills: bot-decl/usage (usage test skill)"), s"skills 清单应保留，得:\n$section")
      _ = assert(!section.contains("legacy bot prompt"), s"旧 botPrompt 不得上段，得:\n$section")
      _ = assert(!section.contains("legacy-cap"), s"旧 botCapabilities 不得上段，得:\n$section")
    yield ()

  // ── 2. 无声明 ⇒ 旧渲染逐字节不变（B7 迁移面）──────────────────────────

  test("无声明：旧渲染逐字节不变（bot 型旧包 = for bot 全量映射的渲染等效）"):
    for
      defn <- resolveDef("bot-legacy")
      section = BotIdentityResolver.buildBotPluginContextSection(List(defn))
      expected =
        """## Bot Plugins
          |- bot-legacy (type: bot): legacy bot fixture plugin
          |  - Capabilities: mail-read, mail-send
          |  - Instructions: legacy bot prompt
          |  - Skills: bot-legacy/usage (usage test skill)""".stripMargin
      _ = assertEquals(section, expected, s"旧渲染必须逐字节不变")
    yield ()

  // ── 3. 交互性拆分（声明为主 + 行为复核）──────────────────────────────

  test("toolInteractiveForRender：声明 true ⇒ 交互；未声明 builtin ⇒ 行为面（非交互）"):
    for
      defn <- resolveDef("bot-decl")
      _ = assert(
        PluginRegistry.toolInteractiveForRender(defn, "send_email"),
        "声明 true 的工具判交互"
      )
      _ = assert(
        !PluginRegistry.toolInteractiveForRender(defn, "WebSearch"),
        "未声明的 builtin 走行为面——现行白名单三件皆非交互"
      )
      declBot = defn.injection.flatMap(_.forBot).getOrElse(fail("forBot 段应存在"))
      _ = assert(
        !PluginRegistry.toolInteractiveForRender(defn.copy(injection = None), "WebSearch"),
        "无声明 ⇒ 行为面判定不抛错"
      )
      _ = assert(declBot.tools.contains("send_email"), "forBot.tools 照实记录声明")
    yield ()

  // ── 4. 1 级 `<injected-plugins>` 对 Bot 型只取 for delegate 段 ────────

  test("1 级块：Bot 型插件只取 forDelegate 段（Plugin.md 与 forBot 段不上执行侧）"):
    for
      prep <- PluginInjection.resolvePreparation(List("bot-decl")).map(_.fold(err => fail(s"应注入成功: $err"), identity))
      block = prep.injectedBlock
      _ = assert(block.contains("<injected-plugins>"), s"包裹应在，得:\n$block")
      _ = assert(block.contains("Communication: delegate 沟通要求"), s"forDelegate.prompt 应上块，得:\n$block")
      _ = assert(block.contains("Tools: WebFetch"), s"forDelegate.tools 应上块，得:\n$block")
      _ = assert(!block.contains("BODY-bot-decl"), s"Bot 型 Plugin.md 不得上 1 级，得:\n$block")
      _ = assert(!block.contains("for-bot 沟通要求"), s"forBot 段不得上 1 级，得:\n$block")
      _ = assert(!block.contains("legacy bot prompt"), s"旧 bot 字段不得上 1 级，得:\n$block")
    yield ()

  test("1 级块：无 forDelegate 段的 Bot 型插件 ⇒ 零注入面（空块过滤）"):
    for
      prep <- PluginInjection.resolvePreparation(List("bot-legacy")).map(_.fold(err => fail(s"应注入成功: $err"), identity))
      _ = assertEquals(prep.injectedBlock, "", "bot 型旧包无 forDelegate 段 ⇒ 1 级零注入面")
    yield ()

  // ── 5. 混合分配：project 型照旧、bot 型空块被过滤 ─────────────────────

  test("混合分配：project 型 Plugin.md 照旧注入，bot 型空块过滤不污染块面"):
    for
      prep <- PluginInjection
        .resolvePreparation(List("project-plain", "bot-legacy"))
        .map(_.fold(err => fail(s"应注入成功: $err"), identity))
      block = prep.injectedBlock
      _ = assert(block.contains("BODY-project-plain"), s"project 型照旧，得:\n$block")
      _ = assert(!block.contains("bot-legacy"), s"bot 型空块不得留名，得:\n$block")
    yield ()

end BotZeroLevelInjectionSpec
