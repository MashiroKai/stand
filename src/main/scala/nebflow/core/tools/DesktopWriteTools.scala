package nebflow.core.tools

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.browser.BrowserSecretRef
import nebflow.core.desktop.{DesktopPolicy, DesktopWrite, DesktopWriteGate, DesktopWriteLease}

/* ═══════════════════════════════════════════════════════════════════════════
 * cu-align-1（2026-12-14）· CU 写类五动词一等工具面（zcode 对齐精简门）
 *
 * desktop_click / desktop_type / desktop_key / desktop_scroll（写）+ desktop_focus（写类前置）。
 * 执行体 = nebflow.core.desktop.DesktopWrite（PowerShell+UIA 语义优先，SendInput 兜底）。
 *
 * 门控两件（cu-align-1）：本面是**执行半边**——
 *  ① 验身（宿主永拒/管理面/凭据形状）与 ② 审批（确认卡/档位）在引擎判定链
 *     AgentSessionExecution.permissionDecision 的写类门前置（卡之前拒绝）；
 *  ③ 审计落账（events/desktop-write.jsonl，内容永不落账）在本面与判定链两侧记账；
 *  ④ CU 单实例租约（DesktopWriteLease）在卡前判定与执行半边双侧核验——执行半边
 *     再核一次是纵深防御：卡批准到执行之间租约可能已易主（fail-closed）。
 * 本面**再跑一遍静态门**（防绕过判定链的直调；纵深防御），通过后执行并落账。
 * （前身 cu-write-gate 的熔断/急停/CU 专属放行已退役——判定链口径见 DesktopWriteGate。）
 *
 * 授权面：同观测六动词——computer-use 插件 `org.nebflow/engine-tools` 声明
 * （PluginRegistry.EngineToolsByPlugin 分域），挂载即授权，不进默认工具面。
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 写类五动词共用基座：身份/静态门 → CU 租约 → 执行 → 审计 → 错误收口。 */
abstract class DesktopWriteVerbTool extends Tool:

  override def requiresTrustedExecutionIdentity: Boolean = true
  override def allowsTempSessionIdentity: Boolean = true
  // bot / temp 现场可视批（2026-12-15 · D1）：bot 层同样放行，与 BU（BrowserTools.scala:49-52）
  // 同一 opt-in 口径。`toolExecutionIdentityRole` 判据下 depth 0 的非 root / 非 temp 主会话
  // （bot 账号 / 分发器 / 用户可见 bot / Canvas Ask / GitViz / depth-0 delegate）role 都是
  // `bot`，放行面即该口径；subagent（depth>0，role=subagent）不放行，匿名 REST 照旧 fail-closed。
  override def allowsBotSessionIdentity: Boolean = true

  override def summarizeResult(input: JsonObject, result: String): String =
    if result.length > 160 then result.take(157) + "..." else result

  def verb: String

  protected def str(input: JsonObject, key: String): Option[String] =
    input(key).flatMap(_.asString).map(_.trim).filter(_.nonEmpty)

  protected def num(input: JsonObject, key: String): Option[Int] =
    input(key).flatMap(_.asNumber).flatMap(_.toInt)

  /** 密码框红线文案（执行时探针命中 IsPassword；统一口径不回显控件名）。 */
  protected def passwordRefusal: String =
    s"${DesktopWriteGate.CodePassword}: 目标控件是密码框（UIA IsPassword=true）——按凭据红线拒绝，未输入任何内容，已落账。"

  /** 拒绝收口：审计一行（result=denied）+ ToolError。 */
  protected def deny(
    code: String,
    message: String,
    input: JsonObject,
    ctx: ToolContext
  ): IO[Either[ToolError, String]] =
    audit(input, ctx, result = "denied", code = code, ms = 0L, execLevel = "none") *>
      IO.pure(Left(ToolError(s"$verb: $message")))

  /** 审计一行（JSONL + nebflow.audit 人读行，双面 best-effort）。 */
  protected def audit(
    input: JsonObject,
    ctx: ToolContext,
    result: String,
    code: String,
    ms: Long,
    execLevel: String
  ): IO[Unit] =
    val sid = ctx.sessionId.getOrElse("")
    val row = DesktopWriteGate.auditJson(
      ts = DesktopWriteGate.nowStamp,
      verb = verb,
      session = sid,
      agent = ctx.agentDef.map(_.name).getOrElse("unknown"),
      app = str(input, "app").getOrElse(""),
      pid = None,
      window = str(input, "window").getOrElse(""),
      target = DesktopWriteGate.auditTarget(verb, input),
      execLevel = execLevel,
      result = result,
      code = code,
      ms = ms
    )
    DesktopWrite.Audit.write(row) *>
      nebflow.shared.NebflowLogger
        .forName("stand.audit")
        .info(DesktopWriteGate.auditLine(verb, sid, result, code, ms))
        .handleErrorWith(_ => IO.unit)

  /** 共用骨架：身份 → 静态门（纵深防御）→ BotAuth 层检（B2）→ CU 租约（执行半边复验）→ 动词本体。 */
  protected def guarded(ctx: ToolContext)(input: JsonObject)(
    body: => IO[Either[ToolError, String]]
  ): IO[Either[ToolError, String]] =
    val callerOk = DesktopPolicy.callerAllowed(ctx.isMainBot, ctx.sessionId)
    DesktopWriteGate.staticCheck(callerOk, verb, input) match
      case DesktopWriteGate.StaticDecision.Deny(code, message) => deny(code, message, input, ctx)
      case DesktopWriteGate.StaticDecision.NeedRuntimeProbe =>
        // B2 两层注入·调用点前检（协议批 #5320/#5767，裁定③引擎按行为复核腿）：
        // 写类动词 = 交互性引擎动词——1/2 级（与判不出，fail-closed）一律拒，放在
        // 静态门之后：已被身份/禁区拒绝的路径错误文本零变化；装配面零授予
        // （PluginRegistry.engineGrantFor 层级变体）之外的第二道闸。
        nebflow.core.plugin.BotAuth.interactiveEngineRefusal(ctx.sessionLayer, verb) match
          case Some(refusal) => deny(DesktopWriteGate.CodeLayerRefused, refusal, input, ctx)
          case None =>
            DesktopWriteLease.blockedCode(ctx.sessionId.getOrElse("")) match
              case Some((code, message)) => deny(code, message, input, ctx)
              case None => body

  /** 执行 + 审计（执行收尾 touch 租约空闲钟；内容永不落账）。 */
  protected def execAndAudit(
    input: JsonObject,
    ctx: ToolContext
  )(run: IO[Either[String, DesktopWrite.ExecOutcome]]): IO[Either[ToolError, String]] =
    val sid = ctx.sessionId.getOrElse("")
    val started = System.currentTimeMillis()
    // cu-align-1：围观泵提升——执行前后各 poke 一次，观察端立即采帧并持 ACTIVE 窗。
    nebflow.core.desktop.CuWatchSignal.poke()
    // #5102：动词开始即登记 / 刷新 CU live target（活跃钟），使「查看」入口进行中可见。
    val hints = CuSessionTarget.hintsFromInput(input)
    CuSessionTarget.registerBestEffort(ctx, hints) *> run.flatMap {
      case Right(outcome) =>
        val ms = System.currentTimeMillis() - started
        DesktopWriteLease.touch(sid)
        // bot / temp 现场可视批（2026-12-15 · D3）：写类动词成功后顺手登记 / 刷新本会话的
        // CU live target（操作窗口身份取 app/window 提示匹配，取不到退回前台窗口），再 poke
        // 观测泵；best-effort 不影响动词结果。
        CuSessionTarget.registerBestEffort(ctx, hints) *>
          IO(nebflow.core.desktop.CuWatchSignal.poke()) *>
          audit(input, ctx, result = "ok", code = DesktopWriteGate.CodeOk, ms = ms, execLevel = outcome.level)
            .as(
              Right(
                s"$verb executed: execLevel=${outcome.level}${
                    if outcome.detail.nonEmpty then s" ($outcome.detail)" else ""
                  }, ${ms}ms — 审计=events/desktop-write.jsonl"
              )
            )
      case Left(err) =>
        val ms = System.currentTimeMillis() - started
        DesktopWriteLease.touch(sid)
        val realCode =
          if err.startsWith(DesktopWriteGate.CodePassword) then DesktopWriteGate.CodePassword
          else if err.startsWith(DesktopWriteGate.CodeTargetMissing) then DesktopWriteGate.CodeTargetMissing
          else DesktopWriteGate.CodeFailed
        audit(input, ctx, result = "failed", code = realCode, ms = ms, execLevel = "none").as(
          Left(
            if err.startsWith(DesktopWriteGate.CodePassword) then ToolError(s"$verb: $passwordRefusal")
            else ToolError(s"$verb: $err")
          )
        )
    }

  protected def obj(props: (String, Json)*)(required: String*): JsonObject =
    JsonObject(
      "type" -> "object".asJson,
      "properties" -> Json.fromFields(props),
      "required" -> required.toList.asJson
    )

  protected def prop(kind: String, desc: String): Json =
    Json.obj("type" -> kind.asJson, "description" -> desc.asJson)

end DesktopWriteVerbTool

object DesktopClickTool extends DesktopWriteVerbTool:
  val Name: String = "desktop_click"
  override def name: String = Name
  override def verb: String = Name

  override def description: String =
    """Click on the desktop (WRITE VERB — per-action confirmation card; host/forbidden targets are refused BEFORE the card). Target: `app` (process name) and/or `window` (title substring); position by coordinates `x`,`y` (screen points) or by `control` name (UIA semantic Invoke preferred, SendInput coordinate fallback). Focus precondition: the target window must accept foreground first — focus failure aborts the action. Password controls are refused (UIA IsPassword). One audit line per action; typed/clicked content is never logged. The desktop is single-instance: while another session is using it, the action is refused with CU-BUSY — retry later."""

  override def inputSchema: JsonObject =
    obj(
      "app" -> prop("string", "Target process name (exact, case-insensitive). Give `app` and/or `window`."),
      "window" -> prop("string", "Target window title (substring, case-insensitive)."),
      "x" -> prop("integer", "Screen point X (together with `y`; omit when `control` is given)."),
      "y" -> prop("integer", "Screen point Y."),
      "control" -> prop("string", "UIA control name to invoke (preferred over raw coordinates)."),
      "button" -> prop("string", "left (default) | right")
    )()

  override def summarize(input: JsonObject): String =
    s"desktop_click(${str(input, "app").getOrElse("?")} · ${str(input, "control").map(c => s"control=$c").getOrElse(s"${num(input, "x").getOrElse(0)},${num(input, "y").getOrElse(0)}")})"

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    guarded(ctx)(input) {
      val hasControl = str(input, "control").isDefined
      val hasXY = num(input, "x").isDefined && num(input, "y").isDefined
      if !hasControl && !hasXY then
        deny(DesktopWriteGate.CodeInvalidParam, "needs `control` (UIA name) or `x`,`y` (screen points)", input, ctx)
      else
        val target = DesktopWrite.TargetSpec.fromInput(Name, input)
        execAndAudit(input, ctx) {
          DesktopWrite.executor.click(
            target,
            num(input, "x"),
            num(input, "y"),
            str(input, "control"),
            str(input, "button").getOrElse("left")
          )
        }
    }

object DesktopTypeTool extends DesktopWriteVerbTool:
  val Name: String = "desktop_type"
  override def name: String = Name
  override def verb: String = Name

  override def description: String =
    """Type text into the focused control of a desktop window (WRITE VERB — per-action confirmation card; host/forbidden targets and credential-shaped text are refused BEFORE the card). Target: `app` and/or `window`; the window is brought to foreground first (focus failure aborts). Text lands in the CURRENTLY FOCUSED control (UIA ValuePattern preferred, escaped SendInput fallback). `text` may be a `secret:<name>` reference — resolved engine-side, the value never enters the model, the card (chars count only) or the audit log. Password controls are refused (UIA IsPassword). The desktop is single-instance: while another session is using it, the action is refused with CU-BUSY — retry later."""

  override def inputSchema: JsonObject =
    obj(
      "app" -> prop("string", "Target process name. Give `app` and/or `window`."),
      "window" -> prop("string", "Target window title (substring)."),
      "text" -> prop(
        "string",
        "Text to type, or a `secret:<name>` reference (resolved engine-side; prefer this for anything credential-shaped)."
      )
    )("text")

  override def summarize(input: JsonObject): String =
    s"desktop_type(${str(input, "app").getOrElse("?")} · ${str(input, "text").map(t => s"${t.length} chars").getOrElse("?")})"

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    guarded(ctx)(input) {
      str(input, "text") match
        case None => deny(DesktopWriteGate.CodeInvalidParam, "needs `text`", input, ctx)
        case Some(raw) =>
          val resolved: IO[Either[ToolError, String]] =
            if DesktopWriteGate.isSecretRef(raw) then
              val secretsDir = java.nio.file.Paths.get(nebflow.shared.PathUtil.dataRoot.toString, "secrets")
              BrowserSecretRef.resolve(secretsDir, raw) match
                case Right(plain) => IO.pure(Right(plain))
                case Left(refusal) => IO.pure(Left(ToolError(s"$Name: $refusal")))
            else IO.pure(Right(raw))
          resolved.flatMap {
            case Left(err) => IO.pure(err.asInstanceOf[Either[ToolError, String]])
            case Right(plain) =>
              val target = DesktopWrite.TargetSpec.fromInput(Name, input)
              execAndAudit(input, ctx)(DesktopWrite.executor.typeText(target, plain))
          }
    }

object DesktopKeyTool extends DesktopWriteVerbTool:
  val Name: String = "desktop_key"
  override def name: String = Name
  override def verb: String = Name

  override def description: String =
    """Send a key sequence to the current foreground window (WRITE VERB — per-action confirmation card). `keys` uses named tokens joined by `+`: Enter, Tab, Esc, Backspace, Delete, Insert, Home, End, PageUp, PageDown, Up/Down/Left/Right, F1-F12, Space; modifiers Ctrl/Alt/Shift combine with a key (Ctrl+C, Alt+F4, Shift+Tab). Unknown multi-char tokens are REFUSED — this verb cannot type free text (use desktop_type). Credential-shaped sequences are refused before the card. The desktop is single-instance: busy → CU-BUSY."""

  override def inputSchema: JsonObject =
    obj(
      "keys" -> prop(
        "string",
        "Named key tokens joined by `+`: Enter | Tab | Esc | F1-F12 | Ctrl+C | Alt+F4 | Shift+Tab …"
      )
    )("keys")

  override def summarize(input: JsonObject): String =
    s"desktop_key(${str(input, "keys").map(k => s"${k.length} chars").getOrElse("?")})"

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    guarded(ctx)(input) {
      str(input, "keys") match
        case None => deny(DesktopWriteGate.CodeInvalidParam, "needs `keys`", input, ctx)
        case Some(keys) =>
          // cu-stage2：语法校验用 translateKeys（两平台同词表单点）；翻译产物不再下发——
          // 原文进执行体，平台翻译各自完成（Windows=SendKeys 形；macOS=key code/keystroke 形）。
          DesktopWrite.translateKeys(keys) match
            case Left(why) => deny(DesktopWriteGate.CodeInvalidParam, why, input, ctx)
            case Right(_) =>
              execAndAudit(input, ctx)(DesktopWrite.executor.keySequence(keys))
    }

object DesktopScrollTool extends DesktopWriteVerbTool:
  val Name: String = "desktop_scroll"
  override def name: String = Name
  override def verb: String = Name

  override def description: String =
    """Scroll a desktop window (WRITE VERB — per-action confirmation card). Target: `app` and/or `window` (brought to foreground first — focus failure aborts). `direction` up|down (default down), `amount` wheel notches (default 3; UIA ScrollPattern small-increment preferred, SendInput wheel fallback). The desktop is single-instance: busy → CU-BUSY."""

  override def inputSchema: JsonObject =
    obj(
      "app" -> prop("string", "Target process name. Give `app` and/or `window`."),
      "window" -> prop("string", "Target window title (substring)."),
      "direction" -> prop("string", "up | down (default down)"),
      "amount" -> prop("integer", "Wheel notches (default 3)")
    )()

  override def summarize(input: JsonObject): String =
    s"desktop_scroll(${str(input, "app").getOrElse("?")} · ${str(input, "direction").getOrElse("down")}×${num(input, "amount").getOrElse(3)})"

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    guarded(ctx)(input) {
      val dir = str(input, "direction").getOrElse("down")
      if dir != "up" && dir != "down" then
        deny(DesktopWriteGate.CodeInvalidParam, "`direction` must be up|down", input, ctx)
      else
        val target = DesktopWrite.TargetSpec.fromInput(Name, input)
        execAndAudit(input, ctx)(DesktopWrite.executor.scroll(target, dir, num(input, "amount").getOrElse(3)))
    }

object DesktopFocusTool extends DesktopWriteVerbTool:
  val Name: String = "desktop_focus"
  override def name: String = Name
  override def verb: String = Name

  override def description: String =
    """Bring a target window to the foreground (WRITE-CLASS PRECONDITION VERB — per-action confirmation card; host/forbidden targets refused BEFORE the card). Target: `app` (process name) and/or `window` (title substring). UIA SetFocus + foreground process verification; failure is reported rather than retried. Use before typing/scrolling when you want to verify focusability as its own step. The desktop is single-instance: busy → CU-BUSY."""

  override def inputSchema: JsonObject =
    obj(
      "app" -> prop("string", "Target process name. Give `app` and/or `window`."),
      "window" -> prop("string", "Target window title (substring).")
    )()

  override def summarize(input: JsonObject): String =
    s"desktop_focus(${str(input, "app").getOrElse("?")} · ${str(input, "window").getOrElse("*")})"

  override def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    guarded(ctx)(input) {
      val target = DesktopWrite.TargetSpec.fromInput(Name, input)
      execAndAudit(input, ctx)(DesktopWrite.executor.focus(target))
    }

/** 写类工具登记（computer-use 插件挂载后可用；不进 builtins 默认面）。 */
object DesktopWritePluginTools:

  val All: Map[String, Tool] =
    List[Tool](
      DesktopClickTool,
      DesktopTypeTool,
      DesktopKeyTool,
      DesktopScrollTool,
      DesktopFocusTool
    ).map(t => t.name -> t).toMap

/** 写类动词名单（单点）：插件白名单（PluginRegistry.EngineToolsByPlugin）与测试共用。 */
object DesktopWriteVerbNames:

  val All: List[String] = List(
    DesktopClickTool.Name,
    DesktopTypeTool.Name,
    DesktopKeyTool.Name,
    DesktopScrollTool.Name,
    DesktopFocusTool.Name
  )

end DesktopWriteVerbNames
