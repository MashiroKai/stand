package nebflow.core

import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import munit.{BeforeEach, FunSuite}

/**
 * #5151 安全回归：**每个权限模式 × 每类工具** 的闸门判定矩阵。
 *
 * 作者口径（2026-12-17 报障）：
 *   「我们的权限系统现在好像是虚假的 显示是逐条确认 但是实际在全部放行」
 * 期望语义（作者历史三档定义 3c351604）：
 *   1. confirm-edits：Write / Edit（含 Ask 归一化后的 ask_edit / ask_write）/ Bash
 *      每次都要人工放行；Read / Grep / 普通只读工具直接放行。
 *   2. auto-edits：Write / Edit / ask_edit / ask_write 自动放行；Bash 仍需人工放行；
 *      Curl 非只读方法仍需放行。
 *   3. auto-all：工具闸门全部直接放行（MCP L3 宿主动作仍由 McpToolGate 拦）。
 *
 * 改前故障：confirm-edits / auto-edits 下 `bashReason` 只拦命中 danger/injection
 * 规则的 Bash，普通 Bash（ls/git/echo/...）静默放行；ask_edit / ask_write 不在
 * EditTools 集合里静默放行 ⇒ 「逐次确认」实际近乎全部放行。
 */
class PermissionEnforcementMatrixSpec extends FunSuite:

  private val C = SafetyMode.ConfirmEdits
  private val AE = SafetyMode.AutoEdits
  private val AA = SafetyMode.AutoAll
  private val BashToolName = "Bash"
  private val PluginMount = ToolReversibility.SessionPluginMountToolName

  private val safeBash = JsonObject("command" -> "ls -la".asJson)
  private val echoBash = JsonObject("command" -> "echo hello".asJson)
  private val dangerousBash = JsonObject("command" -> "rm -rf /tmp/5151-probe".asJson)
  private val injectionBash = JsonObject("command" -> """echo '\x00'""".asJson)
  private val curlGet = JsonObject("url" -> "https://example.com".asJson, "method" -> "GET".asJson)
  private val curlPost = JsonObject("url" -> "https://example.com".asJson, "method" -> "POST".asJson)

  private val writeInput =
    JsonObject("file_path" -> "/tmp/5151.txt".asJson, "content" -> "x".asJson)

  private val L2Tool = "mcp__plugin_acme_browser__navigate"
  private val L3Tool = "mcp__plugin_nebflow-computer-use_mac__click"

  override def beforeEach(context: BeforeEach): Unit =
    SessionApprovals.reset()
    DeclarationSource.reset()
    ExecForm.reset()

  private def ask(tool: String, input: JsonObject, mode: SafetyMode): Option[ToolReversibility.AskReason] =
    ToolReversibility.askReason(tool, input, mode)

  private def requiresConfirm(tool: String, input: JsonObject, mode: SafetyMode): Boolean =
    !ToolReversibility.isReversible(tool, input, mode)

  private def mcpNeedApproval(tool: String, mode: SafetyMode): Boolean =
    val ref = McpToolGate
      .surfaceOf(tool)
      .getOrElse(fail(s"$tool 应在 McpToolGate 面内"))
    McpToolGate.decide(ref, JsonObject.empty, mode, "sess-5151").needApproval

  // ============================================================
  // confirm-edits：写类 + Bash 全拦；只读放行
  // ============================================================

  test("confirm-edits: Write / Edit / ask_edit / ask_write 全部需要确认（且带写类规则理由）") {
    List("Write", "Edit", "ask_edit", "ask_write").foreach { tool =>
      assert(requiresConfirm(tool, writeInput, C), s"confirm-edits: $tool 必须需要确认")
      assertEquals(ask(tool, writeInput, C).map(_.ruleId), Some("tool.write-needs-confirm"), s"$tool reason")
    }
  }

  test("confirm-edits: 任何带非空 command 的 Bash 都需要确认（含安全命令 ls/echo）") {
    List(safeBash, echoBash).foreach { input =>
      assert(requiresConfirm(BashToolName, input, C), "confirm-edits: safe Bash 必须出卡")
      val r = ask(BashToolName, input, C)
      assert(r.isDefined)
      assertEquals(r.get.gate, "ToolReversibility.checkBash")
      assertEquals(r.get.ruleId, "bash.requires-confirm")
    }
    // 危险 / 注入命令仍优先给具体规则标签（不丢失风险说明）
    assertEquals(ask(BashToolName, dangerousBash, C).map(_.ruleId), Some("bash.gate.rm-rf"))
    assertEquals(ask(BashToolName, injectionBash, C).map(_.ruleId), Some("bash.gate.injection-null-byte"))
  }

  test("confirm-edits: Bash 无 command / 空白 command（非真实调用）不误拦（A1-8 兼容）") {
    assert(ToolReversibility.isReversible(BashToolName, JsonObject.empty, C))
    assert(ToolReversibility.isReversible(BashToolName, JsonObject("command" -> "   ".asJson), C))
  }

  test("confirm-edits: Curl 非只读方法需确认、GET 放行") {
    assert(requiresConfirm("Curl", curlPost, C))
    assertEquals(ask("Curl", curlPost, C).map(_.ruleId), Some("curl.non-safe-method"))
    assert(!requiresConfirm("Curl", curlGet, C))
  }

  test("confirm-edits: 只读/其它内置工具直接放行（Read/Glob/Grep）") {
    List("Read", "Glob", "Grep").foreach { tool =>
      assert(!requiresConfirm(tool, JsonObject.empty, C), s"confirm-edits: $tool 应放行")
    }
  }

  test("confirm-edits: 插件挂载伪工具需要确认；MCP 未声明工具由 McpToolGate 拦") {
    assert(requiresConfirm(PluginMount, JsonObject.empty, C))
    assertEquals(
      ask(PluginMount, JsonObject.empty, C).map(_.ruleId),
      Some("tool.session-action-needs-confirm")
    )
    assert(mcpNeedApproval(L2Tool, C), "未声明 MCP 在 confirm-edits 必须出卡")
    assert(mcpNeedApproval(L3Tool, C), "L3 恒拦")
  }

  // ============================================================
  // auto-edits：写类放行；Bash / Curl POST / 插件挂载 / MCP 仍拦
  // ============================================================

  test("auto-edits: Write / Edit / ask_edit / ask_write 自动放行") {
    List("Write", "Edit", "ask_edit", "ask_write").foreach { tool =>
      assert(!requiresConfirm(tool, writeInput, AE), s"auto-edits: $tool 应自动放行")
    }
  }

  test("auto-edits: Bash 仍需确认（安全命令同样出卡；危险命令带具体规则）") {
    List(safeBash, echoBash).foreach { input =>
      assert(requiresConfirm(BashToolName, input, AE), "auto-edits: safe Bash 仍需出卡")
      assertEquals(ask(BashToolName, input, AE).map(_.ruleId), Some("bash.requires-confirm"))
    }
    assertEquals(ask(BashToolName, dangerousBash, AE).map(_.ruleId), Some("bash.gate.rm-rf"))
  }

  test("auto-edits: Curl POST 仍需确认、GET 放行；Read/Grep 放行") {
    assert(requiresConfirm("Curl", curlPost, AE))
    assert(!requiresConfirm("Curl", curlGet, AE))
    assert(!requiresConfirm("Read", JsonObject.empty, AE))
    assert(!requiresConfirm("Grep", JsonObject.empty, AE))
  }

  test("auto-edits: 插件挂载伪工具仍需确认；MCP 未声明需确认、L3 恒拦") {
    assert(requiresConfirm(PluginMount, JsonObject.empty, AE))
    assert(mcpNeedApproval(L2Tool, AE))
    assert(mcpNeedApproval(L3Tool, AE))
  }

  // ============================================================
  // auto-all：工具闸门全放行；MCP L3 宿主动作仍拦（McpToolGate 红线）
  // ============================================================

  test("auto-all: Write / Edit / ask_edit / ask_write / Bash / Curl POST / 只读 / 插件挂载 全部直接放行") {
    List("Write", "Edit", "ask_edit", "ask_write").foreach { tool =>
      assert(!requiresConfirm(tool, writeInput, AA), s"auto-all: $tool 应放行")
    }
    assert(!requiresConfirm(BashToolName, safeBash, AA))
    assert(!requiresConfirm(BashToolName, dangerousBash, AA))
    assert(!requiresConfirm(BashToolName, injectionBash, AA))
    assert(!requiresConfirm("Curl", curlPost, AA))
    assert(!requiresConfirm("Read", JsonObject.empty, AA))
    assert(!requiresConfirm("Grep", JsonObject.empty, AA))
    assert(!requiresConfirm(PluginMount, JsonObject.empty, AA))
    assert(ask(PluginMount, JsonObject.empty, AA).isEmpty)
  }

  test("auto-all: MCP 未声明 L2 放行；L3 宿主动作仍出卡（全表唯一恒审行）") {
    assert(!mcpNeedApproval(L2Tool, AA), "auto-all: 未声明 L2 应放行")
    assert(mcpNeedApproval(L3Tool, AA), "auto-all: MCP L3 仍必须出卡")
  }

  // ============================================================
  // 全矩阵汇总（模式 × 工具类）
  // ============================================================

  test("全矩阵：3 模式 × 12 工具类 逐格断言（需要确认 = true）") {
    val cases: List[(String, String, JsonObject, List[Boolean])] = List(
      // (类别, 工具名, 输入, [C, AE, AA] 是否需要确认)
      ("Write", "Write", writeInput, List(true, false, false)),
      ("Edit", "Edit", writeInput, List(true, false, false)),
      ("ask_edit", "ask_edit", writeInput, List(true, false, false)),
      ("ask_write", "ask_write", writeInput, List(true, false, false)),
      ("Bash(safe)", BashToolName, safeBash, List(true, true, false)),
      ("Bash(danger)", BashToolName, dangerousBash, List(true, true, false)),
      ("Bash(injection)", BashToolName, injectionBash, List(true, true, false)),
      ("Curl GET", "Curl", curlGet, List(false, false, false)),
      ("Curl POST", "Curl", curlPost, List(true, true, false)),
      ("Read", "Read", JsonObject.empty, List(false, false, false)),
      ("Grep", "Grep", JsonObject.empty, List(false, false, false)),
      ("plugin mount", PluginMount, JsonObject.empty, List(true, true, false))
    )
    val modes = List(C, AE, AA)
    cases.foreach { case (label, tool, input, expected) =>
      modes.zip(expected).foreach { case (mode, exp) =>
        assertEquals(
          requiresConfirm(tool, input, mode),
          exp,
          s"$label × ${SafetyMode.toString(mode)}"
        )
      }
    }
  }

  // ============================================================
  // 未知名工具维持既有口径（作者令：新工具默认白名单）
  // ============================================================

  test("未知名新工具三档均放行（作者令：后面添加的工具先默认白名单）") {
    List(C, AE, AA).foreach { mode =>
      assert(!requiresConfirm("SomeNewTool", JsonObject.empty, mode))
    }
  }

end PermissionEnforcementMatrixSpec
