package nebflow.core.desktop

import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

/* 电脑控制纯函数面单测（零真实 spawn/输入/捕获；PS worker 脚本走静态红线断言，
 * 同 DesktopWrite 批「PowerShell 腿只做静态断言」纪律）。 */
class PcControlSpec extends FunSuite:

  // ── 配置解析 ─────────────────────────────────────────────────────────────

  test("settings: 空/无段 → Default"):
    assertEquals(PcControl.settingsFromJson(Json.obj()), PcControl.Settings.Default)
    assertEquals(
      PcControl.settingsFromJson(Json.obj("other" -> Json.True)),
      PcControl.Settings.Default
    )

  test("settings: 显式段生效"):
    val j = parse("""{"computerControl":{"enabled":false,"allowInput":false,"maxSessions":5}}""").toOption.get
    assertEquals(
      PcControl.settingsFromJson(j),
      PcControl.Settings(enabled = false, allowInput = false, maxSessions = 5)
    )

  test("settings: 坏类型逐字段回退 Default；maxSessions 越界拒绝回退默认"):
    val j = parse("""{"computerControl":{"enabled":"yes","allowInput":1,"maxSessions":99}}""").toOption.get
    val s = PcControl.settingsFromJson(j)
    assertEquals(s.enabled, PcControl.Settings.Default.enabled)
    assertEquals(s.allowInput, PcControl.Settings.Default.allowInput)
    assertEquals(s.maxSessions, PcControl.Settings.Default.maxSessions)
    val j0 = parse("""{"computerControl":{"maxSessions":0}}""").toOption.get
    assertEquals(PcControl.settingsFromJson(j0).maxSessions, PcControl.Settings.Default.maxSessions)

  // ── shell 白名单（平台相关；按宿主平台断言）────────────────────────────

  test("normalizeShell: 平台白名单 + 缺省首选项"):
    val allowed = if nebflow.shared.OsFamily.isWindows then List("powershell", "cmd") else List("bash", "zsh")
    assertEquals(PcControl.normalizeShell(None), Right(allowed.head))
    allowed.foreach(sh => assertEquals(PcControl.normalizeShell(Some(sh)), Right(sh)))
    assertEquals(PcControl.normalizeShell(Some("  POWERSHELL ")), Right("powershell"))
    assert(PcControl.normalizeShell(Some("wsl")).isLeft)
    // 空串按缺省处理（宽容语义）。
    assertEquals(PcControl.normalizeShell(Some("")), Right(allowed.head))
    assertEquals(PcControl.normalizeShell(Some("   ")), Right(allowed.head))

  // ── 输入帧解析 ───────────────────────────────────────────────────────────

  test("parseInput: mouse 合法帧 + 坐标夹取"):
    val j = parse("""{"type":"input","mouse":{"x":12.6,"y":-3,"button":"right","action":"down"}}""").toOption.get
    j.asObject match
      case Some(o) =>
        assertEquals(PcControl.parseInput(o), Right(PcControl.MouseInput(13, 0, "right", "down")))
      case None => fail("not object")

  test("parseInput: mouse 非白名单 button/action 拒"):
    val j = parse("""{"type":"input","mouse":{"x":1,"y":2,"button":"middle","action":"drag"}}""").toOption.get
    val o = j.asObject.get
    assert(PcControl.parseInput(o).isLeft)

  test("parseInput: wheel 与 key（keydown 携修饰键；keyup 原样透传由会话层丢弃）"):
    val w = parse("""{"type":"input","wheel":{"delta":-240.4}}""").toOption.get.asObject.get
    assertEquals(PcControl.parseInput(w), Right(PcControl.WheelInput(-240)))
    val k1 =
      parse("""{"type":"input","key":{"code":"KeyA","down":true,"shift":true,"ctrl":true}}""").toOption.get.asObject.get
    assertEquals(
      PcControl.parseInput(k1),
      Right(PcControl.KeyInput("KeyA", down = true, shift = true, ctrl = true, alt = false))
    )
    val k2 = parse("""{"type":"input","key":{"code":"Enter","down":false}}""").toOption.get.asObject.get
    assertEquals(
      PcControl.parseInput(k2),
      Right(PcControl.KeyInput("Enter", down = false, shift = false, ctrl = false, alt = false))
    )
    val k3 = parse("""{"type":"input","key":{}}""").toOption.get.asObject.get
    assert(PcControl.parseInput(k3).isLeft)

  test("parseInput: 非 input 类型拒"):
    val j = parse("""{"type":"elements"}""").toOption.get.asObject.get
    assert(PcControl.parseInput(j).isLeft)

  // ── JS code → VK 表 ─────────────────────────────────────────────────────

  test("vkFromJsCode: 字母/数字/命名键/F 键/Numpad"):
    assertEquals(PcControl.vkFromJsCode("KeyZ"), Some(90))
    assertEquals(PcControl.vkFromJsCode("Digit0"), Some(48))
    assertEquals(PcControl.vkFromJsCode("Escape"), Some(0x1b))
    assertEquals(PcControl.vkFromJsCode("ArrowLeft"), Some(0x25))
    assertEquals(PcControl.vkFromJsCode("F12"), Some(0x7b))
    assertEquals(PcControl.vkFromJsCode("Numpad5"), Some(0x65))
    assertEquals(PcControl.vkFromJsCode("ControlLeft"), Some(0x11))
    assertEquals(PcControl.vkFromJsCode("Semicolon"), Some(0xba))
    assertEquals(PcControl.vkFromJsCode("Mystery"), None)

  // ── 会话腿静态断言（脚本/命令行单源；零真实 spawn）──────────────────────

  test("Windows PTY 桥命令：conhost --headless + 开窗尺寸 + shell"):
    val cl = PcTerminalSession.windowsCommand("powershell", 120, 30)
    assertEquals(
      cl,
      List("conhost.exe", "--headless", "--width", "120", "--height", "30", "--", "powershell.exe -NoLogo")
    )
    assertEquals(PcTerminalSession.windowsCommand("cmd", 80, 24).last, "cmd.exe")

  test("mac 终端命令：script(1) 桥 PTY"):
    assertEquals(PcTerminalSession.macCommand("bash"), List("/usr/bin/script", "-q", "-F", "/dev/null", "/bin/bash"))
    assertEquals(PcTerminalSession.macCommand("zsh"), List("/usr/bin/script", "-q", "-F", "/dev/null", "/bin/zsh"))

  test("shellCommandLine：powershell/cmd 映射"):
    assertEquals(PcTerminalSession.shellCommandLine("powershell"), "powershell.exe -NoLogo")
    assertEquals(PcTerminalSession.shellCommandLine("cmd"), "cmd.exe")

  test("Screen worker 脚本红线：GDI 采集 + SendInput 注入 + 行协议"):
    val s = PcScreenSession.ScreenWorkerScript
    assert(s.contains("CopyFromScreen"))
    assert(s.contains("SystemInformation]::VirtualScreen"))
    assert(s.contains("SendInput"))
    assert(s.contains("SetCursorPos"))
    assert(s.contains("image/jpeg"))
    assert(
      s.contains("'SHOT'") && s.contains("'MOUSE'") && s.contains("'WHEEL'") && s.contains("'KEYS'") && s.contains(
        "'QUIT'"
      )
    )
    // 键盘腿 = managed SendKeys（无 P/Invoke 键盘面）。
    assert(s.contains("SendKeys]::SendWait"))
    assert(!s.contains("KEYBDINPUT"))
    // 轮步幅钳制（±2400）
    assert(s.contains("2400"))

  test("mac 终端命令：script(1) 桥 PTY"):
    assertEquals(PcTerminalSession.macCommand("bash"), List("/usr/bin/script", "-q", "-F", "/dev/null", "/bin/bash"))
    assertEquals(PcTerminalSession.macCommand("zsh"), List("/usr/bin/script", "-q", "-F", "/dev/null", "/bin/zsh"))

end PcControlSpec
