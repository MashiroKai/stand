package nebflow.core.plugin

import cats.effect.IO
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.tools.{BrowserVerbNames, DesktopVerbNames, DesktopRecordVerbNames, DesktopWriteVerbNames}

/**
 * B2 两层注入·交互性标注 + 过滤验收（协议批 #5320/#5767；设计稿《插件两层注入协议
 * _现状对比__20261218_120114》B2 行，依赖 B1）。
 *
 * 验收判据：**引擎动词表与 BotAuth 复核 spec：写类动词对 1 / 2 级零授予**。
 *
 * 负控口径（两步红法）：`InteractiveEngineTools` / `InteractiveBuiltinTools` /
 * `engineGrantFor(…, chatFace)` / `BotAuth.interactiveEngineRefusal` /
 * 写类动词的 BotAuth 调用点前检在本批基点 `6e0b6d2ef`（B1）上**不存在**——同一
 * 断言在基点上编译期红（符号缺失）。
 *
 * 覆盖面：
 *   1. 交互性属性面单点：写类五动词 + 录制两动词（写类同门：同租约+确认卡）；
 *      builtin 白名单三件皆非交互；
 *   2. 装配面零授予：computer-use 引擎授权在无聊天面（1/2 级）下**写类与录制
 *      零授予**、观测动词照旧；browser-use 九动词（非交互）两种层级同量；
 *   3. Bot 腿（0 级有聊天面）照旧全量：buildBotAllowedToolSet 经全量形态，
 *      挂载 computer-use 的 Bot 会话仍得写类动词；
 *   4. 调用点前检：写类工具在 1/2 级 ctx 下 BotAuth 拒（LAYER-REFUSED，先于
 *      租约/探针/执行器——零执行），0 级层级判定放行（refusal = None）。
 */
class EngineVerbInteractivityGateSpec extends CatsEffectSuite:

  private val cuServerIds = List("plugin_computer-use_engine")
  private val buServerIds = List("plugin_browser-use_engine")
  private val writeVerbs = DesktopWriteVerbNames.All.toSet
  private val recordVerbs = DesktopRecordVerbNames.All.toSet
  private val interactiveAll = writeVerbs ++ recordVerbs

  // ── 1. 属性面单点 ────────────────────────────────────────────────────

  test("InteractiveEngineTools = 写类五动词 + 录制两动词（写类同门），且都在引擎白名单内"):
    assertEquals(PluginRegistry.InteractiveEngineTools, interactiveAll)
    assert(interactiveAll.subsetOf(PluginRegistry.EngineToolWhitelist), "交互性动词必须 ⊆ 引擎白名单")
    List("desktop_click", "desktop_type", "desktop_key", "desktop_scroll", "desktop_focus").foreach { v =>
      assertEquals(PluginRegistry.engineToolInteractive(v), true, s"$v 必须标交互性")
    }
    // 非交互动词：观测与浏览器动词
    val nonInteractive = (BrowserVerbNames.All.toSet ++ DesktopVerbNames.All.toSet) -- interactiveAll
    assert(nonInteractive.nonEmpty, "观测/浏览器动词应存在")
    nonInteractive.foreach(v => assertEquals(PluginRegistry.engineToolInteractive(v), false, s"$v 不应标交互性"))

  test("InteractiveBuiltinTools：与 builtin 白名单不相交（现三件皆非交互——属性面先行）"):
    assertEquals(
      PluginRegistry.InteractiveBuiltinTools.intersect(PluginRegistry.BuiltinToolWhitelist),
      Set.empty[String]
    )
    PluginRegistry.BuiltinToolWhitelist.foreach(v =>
      assertEquals(PluginRegistry.builtinToolInteractive(v), false, s"$v 不应标交互性")
    )

  // ── 2. 装配面：写类动词对 1 / 2 级零授予 ─────────────────────────────

  test("engineGrantFor 层级变体：computer-use 无聊天面 → 写类/录制零授予，观测动词照旧"):
    val full = PluginRegistry.engineGrantFor(cuServerIds)
    assertEquals(full.intersect(interactiveAll), interactiveAll, "chat-face 缺省全量形态应含写类+录制")
    val executorGrant = PluginRegistry.engineGrantFor(cuServerIds, chatFace = false)
    assertEquals(executorGrant.intersect(interactiveAll), Set.empty[String], "1/2 级写类/录制必须零授予")
    val observeOnly = DesktopVerbNames.All.toSet -- interactiveAll
    assert(observeOnly.nonEmpty)
    assertEquals(executorGrant, observeOnly, "观测动词（非交互）照旧授予")
    // 0 级有聊天面：全量照旧
    assertEquals(PluginRegistry.engineGrantFor(cuServerIds, chatFace = true), full)

  test("engineGrantFor 层级变体：browser-use 九动词非交互——两种层级同量（零变化）"):
    assertEquals(PluginRegistry.engineGrantFor(buServerIds, chatFace = false), BrowserVerbNames.All.toSet)
    assertEquals(PluginRegistry.engineGrantFor(buServerIds, chatFace = true), BrowserVerbNames.All.toSet)

  // ── 3. Bot 腿（0 级）照旧全量 ────────────────────────────────────────

  test("Bot 会话挂载 computer-use → buildBotAllowedToolSet 仍含写类动词（0 级全量不收窄）"):
    val sid = "sess-b2-bot-leg"
    val rec = SessionPluginMounts.MountRecord(
      sessionId = sid,
      pluginName = "computer-use",
      serverIds = cuServerIds,
      engineTools = PluginRegistry.EngineToolsByPlugin("computer-use").toList,
      builtinTools = Nil,
      skills = Nil,
      mountedAt = 0L
    )
    try
      SessionPluginMounts.record(rec)
      val granted = nebflow.agent.BotIdentityResolver.buildBotAllowedToolSet(Some(sid), Set("computer-use"))
      assert(writeVerbs.subsetOf(granted), s"Bot（0 级有聊天面）写类动词不得被收窄，得 $granted")
    finally SessionPluginMounts.closeSession(sid)

  // ── 4. 调用点前检（BotAuth 复核腿）────────────────────────────────────

  test("interactiveEngineRefusal：Executor/None 拒，BotChat/TempChat 放行"):
    assertEquals(BotAuth.interactiveEngineRefusal(Some(BotAuth.Layer.Executor), "desktop_click").isDefined, true)
    assertEquals(BotAuth.interactiveEngineRefusal(None, "desktop_click").isDefined, true, "层级缺省 fail-closed 拒")
    assertEquals(BotAuth.interactiveEngineRefusal(Some(BotAuth.Layer.BotChat), "desktop_click"), None)
    assertEquals(BotAuth.interactiveEngineRefusal(Some(BotAuth.Layer.TempChat), "desktop_click"), None)

  test("工具面：Executor 层调写类动词 → LAYER-REFUSED 先于租约/执行器（零执行）"):
    var executed = 0
    var auditRows = Vector.empty[io.circe.JsonObject]
    nebflow.core.desktop.DesktopWriteLease.reset()
    nebflow.core.desktop.DesktopWrite.reset()
    nebflow.core.desktop.DesktopWrite.Audit.install { row =>
      IO { auditRows = auditRows :+ row }
    }
    nebflow.core.desktop.DesktopWrite.install(new nebflow.core.desktop.DesktopWrite.Executor:
      def focus(t: nebflow.core.desktop.DesktopWrite.TargetSpec) =
        IO { executed += 1; Right(nebflow.core.desktop.DesktopWrite.ExecOutcome("uia", "")) }
      def click(
        t: nebflow.core.desktop.DesktopWrite.TargetSpec,
        x: Option[Int],
        y: Option[Int],
        c: Option[String],
        b: String
      ) =
        IO.pure(Left("unreachable"))
      def typeText(t: nebflow.core.desktop.DesktopWrite.TargetSpec, r: String) = IO.pure(Left("unreachable"))
      def keySequence(s: String) = IO.pure(Left("unreachable"))
      def scroll(t: nebflow.core.desktop.DesktopWrite.TargetSpec, d: String, a: Int) = IO.pure(Left("unreachable"))
      def probeForbidden(spec: nebflow.core.desktop.DesktopWrite.TargetSpec) = IO.pure(None))
    val execCtx = nebflow.core.tools.ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("sess-b2-executor"),
      sessionLayer = Some(BotAuth.Layer.Executor)
    )
    nebflow.core.tools.DesktopClickTool
      .call(JsonObject("app" -> "notepad".asJson), execCtx)
      .map { r =>
        val msg = r.left.toOption.getOrElse(fail("Executor 层写类动词必须被拒")).message
        assert(msg.contains("BotAuth structure gate"), s"拒因应带结构闸标识，得: $msg")
        assert(msg.contains("no chat face"), s"拒因应说明无聊天面，得: $msg")
        assertEquals(executed, 0, "拒卡必须发生在租约/执行器之前（零执行）")
        val row = auditRows.lastOption.getOrElse(fail("审计 denied 行必须落账"))
        assertEquals(row("result").flatMap(_.asString), Some("denied"))
        assertEquals(row("code").flatMap(_.asString), Some(nebflow.core.desktop.DesktopWriteGate.CodeLayerRefused))
      }

end EngineVerbInteractivityGateSpec
