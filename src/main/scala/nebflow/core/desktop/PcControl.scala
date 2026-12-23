package nebflow.core.desktop

import io.circe.{Json, JsonObject}
import nebflow.shared.{OsFamily, PathUtil}

import scala.util.Try

/* ═══════════════════════════════════════════════════════════════════════════
 * 电脑控制（console「电脑控制」页，2026-12-23 批）· 配置闸 + 入参解析纯函数面。
 *
 * 能力面：终端 PTY 会话（WS /ws/pc-terminal）+ 实时桌面流与输入回注
 * （WS /ws/pc-screen）。仅网关本机；不提供 device 参数的跨机面。
 *
 * 安全模型（任务纪律 §4）：
 *  · 闸 1 会话鉴权：所有 WS 面走 GatewayAuth.Rails.WsAuth（cookie 会话/文件令牌）。
 *  · 闸 2 可信 Origin：BrowserTakeoverAuth.validRequestOrigin（同款判定，零新面）。
 *  · 闸 3 配置开关：<dataRoot>/stand.json `computerControl.enabled`（热读，写盘即生效；
 *    默认 true=「默认仅本机/已登录控制台」姿态——关停 = 置 false 或停用页面）。
 *  · 闸 4 输入独立开关：`computerControl.allowInput`（默认 true；false=只看不动）。
 *  · 前端开页需显式「启动」确认（人点才开）；WS 断开即回收会话/子进程。
 *  · 本文件 = 纯函数面（设置解析、shell 白名单、输入帧解析、JS code→VK 表）；
 *    进程/PTY 腿在 [[PcTerminalSession]] / [[PcScreenSession]]，路由闸在
 *    gateway/ComputerControlRoutes.scala。单测零真实输入/零真实捕获。
 * ═══════════════════════════════════════════════════════════════════════════ */
object PcControl:

  /** shell 选项全集（前端下拉单源；平台白名单见 [[normalizeShell]]）。 */
  val Shells: List[String] = List("powershell", "cmd", "bash", "zsh")

  final case class Settings(enabled: Boolean, allowInput: Boolean, maxSessions: Int)

  object Settings:
    val Default: Settings = Settings(enabled = true, allowInput = true, maxSessions = 3)

  /** 热读 `<dataRoot>/stand.json` 的 `computerControl` 段（同 WebSearchConfigReload「写盘即生效」口径）。 */
  def loadSettings(): Settings =
    Try(PathUtil.configJsonPath(PathUtil.dataRoot)).toOption
      .flatMap { path =>
        Try(scala.io.Source.fromFile(path.toIO)(scala.io.Codec.UTF8)).toOption.flatMap { src =>
          try
            io.circe.parser.parse(src.mkString).toOption.flatMap(_.asObject).map(settingsFromObj)
          finally src.close()
        }
      }
      .getOrElse(Settings.Default)

  /** 逐字段 fail-safe：缺省/坏类型/坏区间都回退 Default 对应字段。 */
  def settingsFromObj(obj: JsonObject): Settings =
    val cc = obj("computerControl").flatMap(_.asObject)
    def boolOf(k: String, default: Boolean): Boolean =
      cc.flatMap(_(k)).flatMap(_.asBoolean).getOrElse(default)
    def intOf(k: String, default: Int, lo: Int, hi: Int): Int =
      cc.flatMap(_(k)).flatMap(_.asNumber).flatMap(_.toInt).filter(n => n >= lo && n <= hi).getOrElse(default)
    Settings(
      enabled = boolOf("enabled", Settings.Default.enabled),
      allowInput = boolOf("allowInput", Settings.Default.allowInput),
      maxSessions = intOf("maxSessions", Settings.Default.maxSessions, 1, 8)
    )

  /** 测试面：从顶层 Json 解析（等价 loadSettings 的数据腿）。 */
  def settingsFromJson(json: Json): Settings =
    json.asObject.map(settingsFromObj).getOrElse(Settings.Default)

  /** 平台 shell 白名单：windows=powershell/cmd，mac=bash/zsh；缺省=平台默认。 */
  def normalizeShell(raw: Option[String]): Either[String, String] =
    val allowed = if OsFamily.isWindows then List("powershell", "cmd") else List("bash", "zsh")
    val fallback = allowed.head
    raw.map(_.trim.toLowerCase).filter(_.nonEmpty) match
      case None => Right(fallback)
      case Some(s) if allowed.contains(s) => Right(s)
      case Some(other) => Left(s"shell `$other` 不在本平台白名单（${allowed.mkString("/")}）")

  // ── 输入帧解析（screen 面入站 text 帧）────────────────────────────────

  sealed trait InputCommand
  final case class MouseInput(x: Int, y: Int, button: String, action: String) extends InputCommand
  final case class WheelInput(delta: Int) extends InputCommand

  /** 键盘帧（JS 侧原始数据；SendKeys 形换算在 [[sendKeysFromJs]]，keyup 丢弃）。 */
  final case class KeyInput(code: String, down: Boolean, shift: Boolean, ctrl: Boolean, alt: Boolean)
      extends InputCommand

  private val MouseButtons = Set("left", "right", "middle")
  private val MouseActions = Set("down", "up", "move")

  /** `{type:"input", mouse:{x,y,button,action}}` → 坐标已按帧尺寸换算（0..frame 上限内夹取）。 */
  def parseInput(msg: JsonObject): Either[String, InputCommand] =
    msg("type").flatMap(_.asString).getOrElse("") match
      case "input" =>
        msg("mouse").flatMap(_.asObject) match
          case Some(m) => parseMouse(m)
          case None =>
            msg("wheel").flatMap(_.asObject) match
              case Some(w) =>
                val d = w("delta").flatMap(_.asNumber).map(_.toDouble).getOrElse(0.0)
                Right(WheelInput(math.round(d).toInt))
              case None =>
                msg("key").flatMap(_.asObject) match
                  case Some(k) => parseKey(k)
                  case None => Left("input 帧缺少 mouse/wheel/key 之一")
      case other => Left(s"未知帧类型 `$other`（仅接受 input）")

  private def clampCoord(n: Double, hi: Int): Int = math.round(n).toInt.max(0).min(hi)

  private def parseMouse(m: JsonObject): Either[String, InputCommand] =
    def num(k: String): Either[String, Double] =
      m(k).flatMap(_.asNumber).map(_.toDouble) match
        case Some(d) if !d.isNaN && !d.isInfinite => Right(d)
        case _ => Left(s"mouse.$k 缺失或非法")
    for
      x <- num("x")
      y <- num("y")
      button = m("button").flatMap(_.asString).getOrElse("left").toLowerCase
      action = m("action").flatMap(_.asString).getOrElse("move").toLowerCase
      _ <- Either.cond(MouseButtons.contains(button), (), s"mouse.button=`$button` 非白名单")
      _ <- Either.cond(MouseActions.contains(action), (), s"mouse.action=`$action` 非白名单")
    // 坐标上限由路由按帧尺寸传入前夹取；此处只做 0..上限哨兵（16384 足够任意屏）。
    yield MouseInput(clampCoord(x, 16384), clampCoord(y, 16384), button, action)

  private def parseKey(k: JsonObject): Either[String, InputCommand] =
    val down = k("down").flatMap(_.asBoolean).getOrElse(true)
    val code = k("code").flatMap(_.asString).getOrElse("")
    if code.isEmpty then Left("key 帧缺少 code")
    else
      def b(field: String) = k(field).flatMap(_.asBoolean).getOrElse(false)
      Right(KeyInput(code, down, b("shift"), b("ctrl"), b("alt")))

  // ── JS code → SendKeys 形（managed 键盘注入；AV 友好，无 P/Invoke 键盘腿）──

  private val NamedSendKeys: Map[String, String] = Map(
    "Enter" -> "{ENTER}",
    "NumpadEnter" -> "{ENTER}",
    "Backspace" -> "{BS}",
    "Tab" -> "{TAB}",
    "Escape" -> "{ESC}",
    "Space" -> " ",
    "ArrowLeft" -> "{LEFT}",
    "ArrowUp" -> "{UP}",
    "ArrowRight" -> "{RIGHT}",
    "ArrowDown" -> "{DOWN}",
    "Delete" -> "{DEL}",
    "Home" -> "{HOME}",
    "End" -> "{END}",
    "PageUp" -> "{PGUP}",
    "PageDown" -> "{PGDN}",
    "Insert" -> "{INS}"
  ) ++
    (1 to 12).map(f => s"F$f" -> s"{F$f}")

  private val PunctCode: Map[String, String] = Map(
    "Semicolon" -> ";",
    "Equal" -> "=",
    "Comma" -> ",",
    "Minus" -> "-",
    "Period" -> ".",
    "Slash" -> "/",
    "Backquote" -> "`",
    "BracketLeft" -> "[",
    "Backslash" -> "\\",
    "BracketRight" -> "]",
    "Quote" -> "'"
  )

  /** SendKeys 特殊字符（+^%~(){}）需 {x} 转义。 */
  private def escapeSendKeys(c: Char): String =
    if "+^%~(){}".contains(c) then s"{$c}" else c.toString

  /**
   * JS 键盘帧 → SendKeys 形（仅 keydown；keyup → None 丢弃）。
   * 修饰键前缀：Shift=+ Ctrl=^ Alt=%（多修复合并）；Meta/Win 不支持 → None。
   */
  def sendKeysFromJs(code: String, down: Boolean, shift: Boolean, ctrl: Boolean, alt: Boolean): Option[String] =
    if !down then None
    else
      val body: Option[String] =
        if code.startsWith("Meta") then None
        else if NamedSendKeys.contains(code) then NamedSendKeys.get(code)
        else if code.startsWith("Key") && code.length == 4 then
          code.charAt(3) match
            case c if c.isLetter => Some(escapeSendKeys(c))
            case _ => None
        else if code.startsWith("Digit") && code.length == 6 && code.charAt(5).isDigit then
          Some(escapeSendKeys(code.charAt(5)))
        else PunctCode.get(code)
      body.map { b =>
        val mods = (if ctrl then "^" else "") + (if alt then "%" else "") + (if shift then "+" else "")
        mods + b
      }

  // ── JS KeyboardEvent.code → Win32 VK（够用白名单；未知 → None 丢弃）────

  private val NamedVk: Map[String, Int] = Map(
    "Enter" -> 0x0d,
    "NumpadEnter" -> 0x0d,
    "Backspace" -> 0x08,
    "Tab" -> 0x09,
    "Escape" -> 0x1b,
    "Space" -> 0x20,
    "ArrowLeft" -> 0x25,
    "ArrowUp" -> 0x26,
    "ArrowRight" -> 0x27,
    "ArrowDown" -> 0x28,
    "Delete" -> 0x2e,
    "Home" -> 0x24,
    "End" -> 0x23,
    "PageUp" -> 0x21,
    "PageDown" -> 0x22,
    "Insert" -> 0x2d,
    "Backspace2" -> 0x08,
    "ShiftLeft" -> 0x10,
    "ShiftRight" -> 0x10,
    "ControlLeft" -> 0x11,
    "ControlRight" -> 0x11,
    "AltLeft" -> 0x12,
    "AltRight" -> 0x12,
    "MetaLeft" -> 0x5b,
    "MetaRight" -> 0x5c,
    "CapsLock" -> 0x14,
    "NumLock" -> 0x90,
    "ScrollLock" -> 0x91,
    "Pause" -> 0x13,
    "ContextMenu" -> 0x5d,
    "PrintScreen" -> 0x2c,
    "Semicolon" -> 0xba,
    "Equal" -> 0xbb,
    "Comma" -> 0xbc,
    "Minus" -> 0xbd,
    "Period" -> 0xbe,
    "Slash" -> 0xbf,
    "Backquote" -> 0xc0,
    "BracketLeft" -> 0xdb,
    "Backslash" -> 0xdc,
    "BracketRight" -> 0xdd,
    "Quote" -> 0xde,
    "NumpadMultiply" -> 0x6a,
    "NumpadAdd" -> 0x6b,
    "NumpadSubtract" -> 0x6d,
    "NumpadDecimal" -> 0x6e,
    "NumpadDivide" -> 0x6f
  ) ++
    (1 to 12).map(f => s"F$f" -> (0x6f + f)) ++
    (0 to 9).map(d => s"Numpad$d" -> (0x60 + d))

  /** `KeyA`→0x41、`Digit3`→0x33、命名键查表；其余 None。 */
  def vkFromJsCode(code: String): Option[Int] =
    NamedVk.get(code).orElse {
      if code.startsWith("Key") && code.length == 4 then
        val c = code.charAt(3).toUpper
        if c.isLetter then Some(c.toInt) else None
      else if code.startsWith("Digit") && code.length == 6 then
        val c = code.charAt(5)
        if c.isDigit then Some(c.toInt) else None
      else None
    }

end PcControl
