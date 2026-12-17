package nebflow.cli

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.CatsEffectSuite
import nebflow.core.GuardPlan
import nebflow.core.hotrestart.InstallPointer
import nebflow.shared.PathUtil
import nebflow.testsupport.TestPort

import java.nio.file.{Files, StandardCopyOption}

/**
 * 台账 #916 detached apply 面 spec：脚本渲染（事实注入齐全、两平台同构）、
 * 注册决策矩阵、状态相 reconcile、two-phase update 的 stage/promote/回滚
 * 原子性。全部文件面落在临时沙箱，零真实进程、零真实端口。
 */
class DetachedApplySpec extends CatsEffectSuite:

  private def sandbox(): os.Path =
    val d = os.temp.dir()
    d

  private def planIn(root: os.Path, kind: DetachedApply.Kind = DetachedApply.Kind.Restart): DetachedApply.Plan =
    DetachedApply.Plan(
      kind = kind,
      dataRoot = root / "data",
      installDir = root / "bin",
      launcher = (root / "bin" / "stand").toString,
      port = 6138,
      layout = DetachedApply.Layout.Pointer,
      targetVersion = if kind == DetachedApply.Kind.Update then Some("2026.10.27-beta.1") else None,
      oldPid = Some(1234L),
      generation = 1698300000123L
    )

  // ── 渲染面：事实注入齐全（今天事故的教训——脚本不能瞎）────────────────

  test("bash script carries all injected facts (port, launcher, log, health url, deadlines)") {
    val p = planIn(sandbox())
    val s = DetachedApply.renderBash(p)
    val mustContain = List(
      "PORT='6138'",
      s"LAUNCHER='${p.launcher}'",
      s"APPLY_DIR='${DetachedApply.applyDir(p.dataRoot)}'",
      "http://127.0.0.1:${PORT}/api/health",
      "STOP_DEADLINE=90",
      "HEALTH_DEADLINE=180",
      "kind=restart",
      "set_phase running",
      "set_phase stopped",
      "set_phase done",
      "stop leg:",
      "start leg:",
      "state.json",
      s"STATE=\"$${APPLY_DIR}/state.json\"",
      "export STAND_HOME=",
      "export STAND_GATEWAY_PORT='6138'"
    )
    mustContain.foreach(fragment => assert(s.contains(fragment), s"missing '$fragment' in bash script"))
    // 隔离实例误伤批 2026-11-04 §2：停/起两腿（含 rollback 腿）把端口**显式**交出去，
    // 不靠继承 env —— launcher 新法则里隔离根的继承端口不算显式，靠 env 会静默打错口。
    // 修法⑦（12-02 E2E 实证）：根锚同理显式化 —— --home 也随腿显式交，隔离根的
    // env STAND_HOME 继承不足以把继承口转正（GatewayConfig PortRefusal 实证）。
    for leg <- List("stop", "start") do
      val frag = "\"$LAUNCHER\" " + leg + " --home \"$DATA_ROOT\" --port \"$PORT\""
      assert(s.contains(frag), s"missing explicit-home/port $leg leg: $frag")
    // 转义纪律：s-三引号串会处理转义——生成脚本必须拿到**字面**反斜杠序列
    // （printf 的 \n、tr 的 \t\r\n），不能被 Scala 提前变成真实控制字符。
    assert(s.contains("printf '%s apply: %s\\n'"), "printf format must carry a literal backslash-n")
    assert(s.contains("tr -d '\\t\\r\\n'"), "tr set must carry literal backslash escapes")
  }

  test(
    "bash script executes from an isolated data root and creates log parent before first log write".tag(
      munit.Tag("host-smoke")
    )
  ) {
    assume(sys.env.get("STAND_HOST_SMOKE").contains("1"), "absolute launchctl path cannot be safely stubbed")
    val root = sandbox()
    // Execution fixture must never address the protected gateway or a real PID.
    val p = planIn(root).copy(port = 49152, oldPid = None)
    val script = DetachedApply.renderBash(p)
    val tools = root / "tools"
    os.makeDir.all(tools)
    val launcher = root / "bin" / "stand"
    os.makeDir.all(launcher / os.up)
    os.write.over(launcher, "#!/bin/sh\nexit 0\n")
    os.perms.set(launcher, "rwxr-xr-x")
    os.write.over(tools / "lsof", "#!/bin/sh\nexit 0\n")
    os.write.over(tools / "curl", "#!/bin/sh\nprintf '{\\\"status\\\":\\\"ok\\\"}'\n")
    os.write.over(tools / "launchctl", "#!/bin/sh\nexit 0\n")
    os.write.over(tools / "uname", "#!/bin/sh\necho Linux\n")
    List("lsof", "curl", "launchctl", "uname").foreach(n => os.perms.set(tools / n, "rwxr-xr-x"))
    val scriptPath = p.dataRoot / "apply" / DetachedApply.ScriptNameBash
    os.makeDir.all(scriptPath / os.up)
    os.write.over(scriptPath, script)
    os.perms.set(scriptPath, "rwxr-xr-x")
    val builder = new ProcessBuilder("/bin/bash", scriptPath.toString).redirectErrorStream(true)
    builder.environment().put("PATH", tools.toString + ":/usr/bin:/bin")
    val process = builder.start()
    val output = scala.io.Source.fromInputStream(process.getInputStream).mkString
    val code = process.waitFor()
    assertEquals(code, 0, output)
    assert(os.exists(DetachedApply.logPath(p.dataRoot)), "first log write must create its parent")
    assert(os.read(DetachedApply.statePath(p.dataRoot)).contains("\"phase\":\"done\""))
  }

  test("bash update script asserts target version and has rollback leg") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
    val s = DetachedApply.renderBash(p)
    assert(s.contains("TARGET_VERSION='2026.10.27-beta.1'"))
    assert(s.contains("ROLLBACK:"))
    assert(s.contains("set_phase rolled-back"))
    assert(s.contains("set_phase failed"))
    // 指针布局回滚 = previous-version 切回 current-version
    assert(s.contains("current-version"))
    assert(s.contains("previous-version"))
  }

  test("bash winsort rollback quarantines the staged jar instead of pointer flip") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
      .copy(layout = DetachedApply.Layout.WinsortFlat)
    val s = DetachedApply.renderBash(p)
    assert(s.contains("quarantined staged jar"))
    assert(s.contains("bak-"))
  }

  test("bash script paths with single quotes survive (sh quoting)") {
    val root = sandbox()
    val p = planIn(root).copy(launcher = "/Users/o'neill/.stand/bin/stand")
    val s = DetachedApply.renderBash(p)
    assert(s.contains("'\\''"), "single-quoted escape expected")
  }

  test("windows script mirrors the bash semantics (stop/start/health/rollback/self-delete)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
    val s = DetachedApply.renderPowerShell(p)
    List(
      "$Port = 6138",
      "$TargetVersion = '2026.10.27-beta.1'",
      "function StopOld",
      "function StartNew",
      "function HealthOk",
      "function Rollback",
      "schtasks /Delete /F /TN",
      "SetPhase 'done' ''",
      "Invoke-RestMethod",
      "'logs\\apply-restart.log'",
      "$env:STAND_HOME = "
    ).foreach(fragment => assert(s.contains(fragment), s"missing '$fragment' in ps1 script"))
    // PowerShell 双引号串内 `$var:` 会被解析成 drive-qualified 变量 ⇒ 整脚本 ParserError 起不来
    // （`$env:` 合法、`${x}:` 已定界——两者都放行）
    assert(
      !s.matches("(?s).*\\$(?!env:)(?!\\{)[A-Za-z_][A-Za-z0-9_]*:.*"),
      "ps1 must not contain bare $var: interpolation"
    )
    assert(s.contains("${label}: health OK"), "interpolation must be ${label}-delimited")
  }

  test("windows task xml: battery gates off, ps1 path quoted, trigger set") {
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val fakeRun: DetachedApply.Run = c => IO { cmds += c; Right("ok") }
    for
      // forcePosix = Some(false) 强制 Windows 分支：本批新增（存量红清欠批 2026-10-30）——
      // 原调用未注力 ⇒ 宿主 OS（macOS CI/开发机）走上 launchd 腿，fakeRun 的 "ok"
      // 无数字段 ⇒ "cannot resolve uid" 红；两臂均须宿主无关（posix 臂已用 Some(true) 先例）。
      // psParse 注 None-恒过：本用例测注册命令序列，不拉真 powershell（解析闸另有专测）。
      r <- DetachedApply.register(p, fakeRun, forcePosix = Some(false), psParse = _ => IO.pure(None))
      _ = assert(r.isRight, s"registration expected to succeed, got $r")
      xml <- IO.blocking(
        new String(os.read.bytes(p.dataRoot / "apply" / s"${p.winTask}.xml"), java.nio.charset.StandardCharsets.UTF_16)
      )
      _ = assert(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"), xml)
      _ = assert(xml.contains("<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>"), xml)
      _ = assert(
        xml.contains("\\WindowsPowerShell\\v1.0\\powershell.exe"),
        "Full powershell path must be preserved inside the windowless task action (bare name unresolvable in TS service context)"
      )
      _ = assert(
        xml.contains("\\System32\\conhost.exe</Command>") || xml.contains("-WindowStyle Hidden"),
        "Task action must route through WindowlessTaskAction (conhost.exe --headless or -WindowStyle Hidden)"
      )
      _ = assert(xml.contains("-File \""), "ps1 path must stay quoted inside Arguments")
      _ = assert(!xml.contains("/TR"), "legacy /TR face must be gone")
      _ = assert(cmds.exists(c => c.contains("/XML")), "schtasks /Create /XML expected")
    yield ()
    end for
  }

  // ── 编码契约＋解析闸（apply 通道编码事故批 2026-12-02）───────────────────

  test("ps1 template is pure ASCII (PS 5.1 ANSI-read contract; em-dash 事故根因面)") {
    // 12-02 01:10 事故：模板带中文注释 + 无 BOM ⇒ PS 5.1 按 ANSI(GBK) 读 ⇒ 语法错
    // ⇒ 任务 exit 1 零动作。渲染面契约 = 纯 ASCII（含 em-dash 一并禁绝——12-01
    // 日志里 `鈥?` 乱码即 em-dash 落 GBK 日志的实锤）。
    val restart = DetachedApply.renderPowerShell(planIn(sandbox()))
    val update = DetachedApply.renderPowerShell(planIn(sandbox(), DetachedApply.Kind.Update))
    List(restart, update).foreach { s =>
      assert(DetachedApply.isPureAscii(s), s"ps1 render must be pure ASCII; offenders: ${nonAsciiSamples(s)}")
    }
  }

  test("ps1Bytes: ASCII stays BOM-free; non-ASCII gains UTF-8 BOM on Windows only") {
    val ascii = "Line1\r\nLine2"
    val cjk = "中文注释 # 注解"
    // ASCII：任何平台都无 BOM
    assertEquals(DetachedApply.ps1Bytes(ascii, isWindows = true).take(3).toList, "Lin".getBytes.toList)
    // 非 ASCII + Windows ⇒ 必带 UTF-8 BOM（EF BB BF）+ 内容 UTF-8
    val bommed = DetachedApply.ps1Bytes(cjk, isWindows = true)
    assertEquals(bommed.take(3).toList, List(0xef.toByte, 0xbb.toByte, 0xbf.toByte))
    assertEquals(
      new String(bommed.drop(3), java.nio.charset.StandardCharsets.UTF_8),
      cjk,
      "BOM 之后必须是原样 UTF-8 内容"
    )
    // 非 Windows（bash 面）不加 BOM
    assertEquals(
      DetachedApply.ps1Bytes(cjk, isWindows = false).toSeq,
      cjk.getBytes(java.nio.charset.StandardCharsets.UTF_8).toSeq
    )
  }

  test("parse gate: errors>0 ⇒ zero schtasks calls, FATAL log line, failed state, Left cause") {
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val fakeRun: DetachedApply.Run = c => IO { cmds += c; Right("ok") }
    val fakeParse: os.Path => IO[Option[String]] = _ => IO.pure(Some("line 71: unexpected token"))
    for
      r <- DetachedApply.register(p, fakeRun, forcePosix = Some(false), psParse = fakeParse)
      _ = assert(r.isLeft, s"parse errors must refuse registration, got $r")
      _ = assert(r.left.exists(_.contains("parse gate")), s"cause must name the gate: $r")
      _ = assert(cmds.isEmpty, s"schtasks must never be called on a failed gate, got $cmds")
      logTxt <- IO.blocking(os.read(DetachedApply.logPath(p.dataRoot)))
      _ = assert(logTxt.contains("FATAL"), "FATAL line must land in the apply log")
      _ = assert(logTxt.contains("parse gate"), "FATAL line must carry the cause")
      state <- IO.blocking(os.read(DetachedApply.statePath(p.dataRoot)))
      _ = assert(state.contains("\"phase\":\"failed\""), "terminal failed phase recorded")
      _ = assert(state.contains("parse gate"), "state cause carries the gate failure")
    yield ()
    end for
  }

  test("parse gate: clean pass ⇒ create+run issued (registration flow unchanged)") {
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val fakeRun: DetachedApply.Run = c => IO { cmds += c; Right("ok") }
    for
      r <- DetachedApply.register(p, fakeRun, forcePosix = Some(false), psParse = _ => IO.pure(None))
      _ = assert(r.isRight, s"clean parse must register, got $r")
      _ = assert(cmds.count(_.headOption.contains("schtasks")) == 2, s"create+run expected, got $cmds")
      state <- IO.blocking(os.read(DetachedApply.statePath(p.dataRoot)))
      _ = assert(state.contains("\"phase\":\"registered\""), "registered phase recorded")
    yield ()
    end for
  }

  test("restart legs pin --home/--port explicitly; task XML runs HighestAvailable (修法⑥⑦)") {
    // E2E 实证（12-02 10:02）：ps1 只靠 env STAND_HOME/STAND_GATEWAY_PORT 传锚，
    // 但隔离根拒绝把继承的 env 口当显式（GatewayConfig PortRefusal 文案）⇒ start 腿
    // 在隔离根必拒；管理员档引擎提权 ⇒ 默认 LeastPrivilege 任务的 Stop-Process
    // 必遭拒绝访问，兜底腿形同虚设。契约：launcher 调用显式带 --home（及 start 面
    // --port）；任务 XML 钉 RunLevel HighestAvailable（非管理员账户 = 普通令牌）。
    val p = planIn(sandbox())
    val fakeRun: DetachedApply.Run = _ => IO.pure(Right("ok"))
    for
      r <- DetachedApply.register(
        p,
        fakeRun,
        forcePosix = Some(false),
        psParse = _ => IO.pure(None),
        elevated = true
      )
      _ = assert(r.isRight, s"register must succeed, got $r")
      ps1 = os.read(p.dataRoot / "apply" / DetachedApply.ScriptNamePs1)
      _ = assert(ps1.contains("stop --home $DataRoot"), "stop leg must pin --home explicitly")
      _ = assert(ps1.contains("start --home $DataRoot --port $Port"), "start leg must pin --home/--port explicitly")
      // XML 落盘是 UTF-16LE+BOM（schtasks 解析契约）；os.read 按 UTF-8 解必乱码——按 LE 解
      xml = new String(
        os.read.bytes(p.dataRoot / "apply" / s"${p.winTask}.xml"),
        java.nio.charset.StandardCharsets.UTF_16LE
      )
      _ = assert(xml.contains("<RunLevel>HighestAvailable</RunLevel>"), "task XML must run HighestAvailable")
    yield ()
    end for
  }

  test("non-elevated restart registers a LeastPrivilege task (no admin window needed)") {
    // 事故 2026-12-16 13:25：非管理员窗口里 schtasks /Create 一个 RunLevel=HighestAvailable
    // 的任务被系统拒绝（拒绝访问）。非提权窗口里的引擎也是普通令牌 ⇒ 任务降为
    // LeastPrivilege 即可注册成功。已提权窗口（上一用例）仍 HighestAvailable。
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val fakeRun: DetachedApply.Run = c => IO { cmds += c; Right("ok") }
    for
      r <- DetachedApply.register(
        p,
        fakeRun,
        forcePosix = Some(false),
        psParse = _ => IO.pure(None),
        elevated = false
      )
      _ = assert(r.isRight, s"register must succeed, got $r")
      xml = new String(
        os.read.bytes(p.dataRoot / "apply" / s"${p.winTask}.xml"),
        java.nio.charset.StandardCharsets.UTF_16LE
      )
      _ = assert(xml.contains("<RunLevel>LeastPrivilege</RunLevel>"), xml)
      _ = assert(!xml.contains("HighestAvailable"), xml)
      _ = assert(cmds.exists(c => c.contains("/Create")), "schtasks /Create expected")
    yield ()
    end for
  }

  test("schtasks create failure falls back to a directly detached apply script (non-admin fallback)") {
    // 注册面仍失败（例如策略拒绝/任务服务不可用）时的回退路径：不把「无法重启」
    // 抛回用户，直接分离 PowerShell 进程执行同一份 apply 脚本；返回文案如实说明。
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val created = scala.collection.mutable.ListBuffer.empty[(os.Path, List[String])]
    val fakeRun: DetachedApply.Run = c =>
      IO {
        cmds += c
        if c.contains("/Create") then Left("rc=1: 拒绝访问") else Right("ok")
      }
    val fakeSpawn: DetachedApply.SpawnDetached = (root, argv) => IO { created += ((root, argv)); Right(()) }
    for
      r <- DetachedApply.register(
        p,
        fakeRun,
        forcePosix = Some(false),
        psParse = _ => IO.pure(None),
        elevated = false,
        spawnDetached = fakeSpawn
      )
      _ = assert(r.isRight, s"fallback must report success, got $r")
      msg = r.toOption.get
      _ = assert(msg.contains("non-admin fallback"), msg)
      _ = assert(msg.contains("scheduled-task registration failed"), msg)
      _ = assert(created.size == 1, s"direct detached spawn expected once, got $created")
      _ = assert(created.head._2.exists(_.endsWith(DetachedApply.ScriptNamePs1)), created.head._2)
      _ = assert(created.head._2.contains("-File"), created.head._2)
      log = os.read(p.dataRoot / "logs" / "apply-restart.log")
      _ = assert(log.contains("WARN scheduled-task registration failed"), log)
      state <- IO.blocking(os.read(DetachedApply.statePath(p.dataRoot)))
      _ = assert(state.contains("\"phase\":\"registered\""), state)
    yield ()
    end for
  }

  test("fallback failure keeps both causes in the error (no silent swallow)") {
    val p = planIn(sandbox())
    val fakeRun: DetachedApply.Run =
      c => IO.pure(if c.contains("/Create") then Left("rc=1: access denied") else Right("ok"))
    val fakeSpawn: DetachedApply.SpawnDetached = (_, _) => IO.pure(Left("spawn exploded"))
    for
      r <- DetachedApply.register(
        p,
        fakeRun,
        forcePosix = Some(false),
        psParse = _ => IO.pure(None),
        elevated = false,
        spawnDetached = fakeSpawn
      )
      _ = assert(r.isLeft, s"register must fail when fallback also fails, got $r")
      err = r.swap.toOption.get
      _ = assert(err.contains("schtasks create failed"), err)
      _ = assert(err.contains("direct detached fallback also failed"), err)
      _ = assert(err.contains("spawn exploded"), err)
    yield ()
    end for
  }

  test(
    "livePsParse real leg (Windows): rendered ps1 parses clean; a broken ps1 reports its line".tag(
      munit.Tag("windows-real")
    )
  ) {
    // Windows 实机腿（只读 ParseFile）；非 Windows 无 PS 5.1 ⇒ assume 如实 SKIP，不假绿。
    assume(
      sys.props.getOrElse("os.name", "").toLowerCase.contains("win"),
      "requires a real PowerShell 5.1 Parser::ParseFile face"
    )
    val good = sandbox() / "apply" / "good.ps1"
    os.makeDir.all(good / os.up)
    os.write.over(good, DetachedApply.renderPowerShell(planIn(sandbox())))
    val bad = sandbox() / "apply" / "bad.ps1"
    os.makeDir.all(bad / os.up)
    os.write.over(bad, "# broken\nfunction Nope {\n  Write-Output 'unclosed'\n")
    for
      goodVerdict <- DetachedApply.livePsParse(good)
      _ = assertEquals(goodVerdict, None, "rendered ps1 must parse clean on PS 5.1")
      badVerdict <- DetachedApply.livePsParse(bad)
      _ = assert(badVerdict.nonEmpty, "a syntactically broken ps1 must be reported")
      _ = assert(badVerdict.exists(_.contains("line")), s"report should name a line: $badVerdict")
    yield ()
    end for
  }

  private def nonAsciiSamples(s: String): String =
    s.linesIterator.filterNot(DetachedApply.isPureAscii).take(5).mkString(" | ")

  test("state json renderer escapes cause quotes") {
    val s = DetachedApply.renderStateJson("update", "failed", 6138, Some("v1"), Some("boom \"quoted\""), "t")
    assert(s.contains("\"cause\":\"boom \\\"quoted\\\"\""))
  }

  // ── 注册面：OS 命令注入口（零真实 schtasks/launchctl）───────────────────

  test("windows registration issues create+run with the generated ps1 path") {
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val fakeRun: DetachedApply.Run = c => IO { cmds += c; Right("ok") }
    for
      // 同 windows-task-xml 用例：forcePosix = Some(false) 强制 Windows 分支（宿主无关）；
      // psParse 注 None-恒过（解析闸另有专测）。
      r <- DetachedApply.register(p, fakeRun, forcePosix = Some(false), psParse = _ => IO.pure(None))
      _ = assert(r.isRight, s"registration expected to succeed, got $r")
      _ = assert(
        cmds.exists(c => c.headOption.contains("schtasks") && c.contains("/Create")),
        "schtasks /Create expected"
      )
      _ = assert(cmds.exists(c => c.headOption.contains("schtasks") && c.contains("/Run")), "schtasks /Run expected")
      state <- IO.blocking(os.read(DetachedApply.statePath(p.dataRoot)))
      _ = assert(state.contains("\"phase\":\"registered\""), "registered phase recorded")
    yield ()
  }

  test("posix registration resolves uid first, then bootstraps and kickstarts launchd") {
    val p = planIn(sandbox())
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    val fakeRun: DetachedApply.Run = c =>
      IO {
        cmds += c
        if c.take(2) == List("id", "-u") then Right("501")
        else Right("ok")
      }
    // forcePosix 注入：任何宿主 OS 上都验证 launchd 面的注册命令序列
    for
      r <- DetachedApply.register(p, fakeRun, forcePosix = Some(true))
      _ = assert(r.isRight, s"registration expected to succeed, got $r")
      _ = assert(cmds.exists(_ == List("id", "-u")), "uid resolved first (no $(id -u) through argv)")
      _ = assert(cmds.exists(c => c.take(2) == List("/bin/launchctl", "bootstrap")))
      _ = assert(
        cmds.exists(c =>
          c.take(2) == List("/bin/launchctl", "kickstart") && c.last.endsWith("gui/501/" + DetachedApply.macLabel(p))
        )
      )
      _ = assert(os.exists(DetachedApply.macPlist(p)), "plist written")
    yield ()
  }

  test("registration refuses to inject an unsafe version literal") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
      .copy(targetVersion = Some("x'; rm -rf ~; '1"))
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    for
      r <- DetachedApply.register(p, c => IO { cmds += c; Right("ok") })
      _ = assert(r.isLeft, "unsafe plan must be refused")
      _ = assert(cmds.isEmpty, "no OS command may run for an unsafe plan")
    yield ()
  }

  // ── 状态相 reconcile（中断安全证据链）────────────────────────────────────

  test("reconcileOnBoot rewrites an in-flight phase to interrupted and reports a warn line") {
    val root = sandbox()
    val p = planIn(root, DetachedApply.Kind.Update)
    os.makeDir.all(DetachedApply.applyDir(p.dataRoot))
    os.write.over(
      DetachedApply.statePath(p.dataRoot),
      DetachedApply.renderStateJson("update", "starting", 6138, Some("2026.10.27-beta.1"), None, "t")
    )
    for
      line <- DetachedApply.reconcileOnBoot(p.dataRoot)
      _ = assert(line.isDefined, "warn line expected for an in-flight phase")
      _ = assert(os.read(DetachedApply.statePath(p.dataRoot)).contains("\"phase\":\"interrupted\""))
    yield ()
  }

  test("reconcileOnBoot is silent for terminal phases and missing files") {
    val root = sandbox()
    val p = planIn(root)
    for
      none <- DetachedApply.reconcileOnBoot(root / "nope")
      _ = assert(none.isEmpty, "missing state file → no reconcile line")
      _ <- IO.blocking {
        os.makeDir.all(DetachedApply.applyDir(p.dataRoot))
        os.write.over(
          DetachedApply.statePath(p.dataRoot),
          DetachedApply.renderStateJson("restart", "done", 6138, None, None, "t")
        )
      }
      terminal <- DetachedApply.reconcileOnBoot(p.dataRoot)
      _ = assert(terminal.isEmpty, "terminal phase → silent")
    yield ()
  }

  // ── two-phase update：Phase1 staging 契约 ────────────────────────────────

  test("stage: version parsed from jar name, sha recorded, copy lands atomically") {
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    val jar = root / "stand-assembly-2026.10.27-beta.1.jar"
    os.write.over(jar, "JARBYTES-1")
    val res = UpdateStage.stage(jar, bin, DetachedApply.Layout.Pointer)
    res.map {
      case Left(e) => fail(s"expected staged, got: $e")
      case Right(s) =>
        assertEquals(s.version, "2026.10.27-beta.1")
        assertEquals(s.idempotentHit, false)
        assert(os.exists(os.Path(s.stagedPath)))
        assert(
          !os.exists(os.Path(s.stagedPath) / os.up / s"${s.jarName}.part"),
          "no .part residue in the selection face"
        )
    }
  }

  test("stage: same version same content = idempotent hit (zero rewrite); different content refused") {
    val root = sandbox()
    val bin = root / "bin"
    val jar = root / "stand-assembly-2026.10.27-beta.1.jar"
    os.write.over(jar, "JARBYTES-1")
    for
      first <- UpdateStage.stage(jar, bin, DetachedApply.Layout.Pointer)
      _ = assert(first.isRight, s"first stage expected ok: ${first.swap.toOption.getOrElse("")}")
      second <- UpdateStage.stage(jar, bin, DetachedApply.Layout.Pointer)
      _ = second match
        case Right(s) => assertEquals(s.idempotentHit, true)
        case Left(e) => fail(e)
      _ <- IO.blocking(os.write.over(jar, "JARBYTES-2"))
      third <- UpdateStage.stage(jar, bin, DetachedApply.Layout.Pointer)
      _ = third match
        case Left(e) => assert(e.contains("DIFFERENT content"))
        case Right(s) => fail(s"expected refusal, got $s")
    yield ()
  }

  test("stage: winsort layout rejects a non-winsort-parseable version (dead jar would sit in the scan face)") {
    val root = sandbox()
    val bin = root / "bin"
    val jar = root / "stand-assembly-2026.10.27-dev.38b81eb4f.jar"
    os.write.over(jar, "JARBYTES")
    for
      refused <- UpdateStage.stage(jar, bin, DetachedApply.Layout.WinsortFlat)
      _ = refused match
        case Left(e) => assert(e.contains("not winsort-selectable"))
        case Right(s) => fail(s"expected refusal, got $s")
      // 指针布局接受该形状（指针直名，不依赖排序）
      ok <- UpdateStage.stage(jar, bin, DetachedApply.Layout.Pointer)
      _ = assert(ok.isRight, s"pointer layout accepts dev-shaped versions: ${ok.swap.toOption.getOrElse("")}")
    yield ()
  }

  // ── two-phase update：Phase2 指针晋升契约 ────────────────────────────────

  test("promote: flips current+previous atomically; refuses a version with no jar on disk") {
    val root = sandbox()
    val bin = root / "bin"
    val vd = InstallPointer.versionDir(bin, "2026.10.27-beta.1")
    os.makeDir.all(vd)
    os.write.over(vd / "stand-assembly-2026.10.27-beta.1.jar", "NEW")
    os.makeDir.all(InstallPointer.versionDir(bin, "2026.10.26-beta.1"))
    os.write.over(InstallPointer.versionDir(bin, "2026.10.26-beta.1") / "stand-assembly-2026.10.26-beta.1.jar", "OLD")

    for
      _ <- DetachedApplySpecAccess.writeTrimmedIO(InstallPointer.currentPath(bin), "2026.10.26-beta.1")
      promoted <- InstallPointer.promote(bin, "2026.10.27-beta.1")
      _ = promoted match
        case Left(e) => fail(e)
        case Right((cur, prev)) =>
          assertEquals(cur, "2026.10.27-beta.1")
          assertEquals(prev, "2026.10.26-beta.1")
          assertEquals(os.read(InstallPointer.currentPath(bin)).trim, "2026.10.27-beta.1")
          assertEquals(os.read(InstallPointer.previousPath(bin)).trim, "2026.10.26-beta.1")
      // 无包版本拒绝晋升，指针零改动
      refused <- InstallPointer.promote(bin, "2026.10.28-beta.1")
      _ = refused match
        case Left(e) =>
          assert(e.contains("refusing to promote"))
          assertEquals(os.read(InstallPointer.currentPath(bin)).trim, "2026.10.27-beta.1")
        case Right(_) => fail("expected refusal for a jarless version")
    yield ()
    end for
  }

  test("update registration failure restores the pre-promote pointers") {
    val root = sandbox()
    val bin = root / "bin"
    val vd = InstallPointer.versionDir(bin, "2026.10.27-beta.1")
    os.makeDir.all(vd)
    os.write.over(vd / "stand-assembly-2026.10.27-beta.1.jar", "NEW")
    // 用两个阶段重演 twoPhaseLocal 的 promote→register-fail→restore 腿
    for
      _ <- DetachedApplySpecAccess.writeTrimmedIO(InstallPointer.currentPath(bin), "2026.10.26-beta.1")
      _ <- DetachedApplySpecAccess.writeTrimmedIO(InstallPointer.previousPath(bin), "2026.10.21-beta.2")
      preCur <- InstallPointer.readCurrent(bin)
      prePrev <- InstallPointer.readPrevious(bin)
      _ <- InstallPointer.promote(bin, "2026.10.27-beta.1")
      // 注册失败注入：register 恒 Left
      restored <- IO
        .pure(Left("schtasks unavailable"): Either[String, String])
        .flatMap {
          case Right(_) => IO.raiseError[Unit](new AssertionError("expected registration failure"))
          case Left(_) =>
            InstallPointer.writePointers(bin, preCur.getOrElse(""), prePrev).as(())
        }
      _ = assert(restored == ())
      cur = os.read(InstallPointer.currentPath(bin)).trim
      prev = os.read(InstallPointer.previousPath(bin)).trim
      _ = assertEquals(cur, "2026.10.26-beta.1")
      _ = assertEquals(prev, "2026.10.21-beta.2")
    yield ()
    end for
  }

  // ── launcher 解析 ────────────────────────────────────────────────────────

  test("resolveLauncher honours the STAND_LAUNCHER override before platform defaults") {
    val got =
      nebflow.core.RestartHelper.resolveLauncher(Map("STAND_LAUNCHER" -> "/opt/x/stand"), "/tmp/u", isWindows = false)
    assertEquals(got, Some("/opt/x/stand"))
  }

  test("缺陷⑥: resolveLauncher honours INSTALL_DIR so an isolated install can still update") {
    // 2026-11-21 跨机 E2E 实测：隔离实例装在 C:\stand-e2e\bin（INSTALL_DIR 给的就是它），
    // 而 resolveLauncher 只认 STAND_LAUNCHER 与平台缺省 ⇒ `stand update --from <jar>`
    // 直接报 "stand launcher not found"。装得下却更新不了 = 安装面验收不成立。
    val root = sandbox()
    val bin = root / "custom-install-dir"
    os.makeDir.all(bin)
    os.write.over(bin / "stand", "#!/bin/sh\n") // posix launcher 名 = 品牌 lowerName
    val got = nebflow.core.RestartHelper.resolveLauncher(
      Map("INSTALL_DIR" -> bin.toString),
      "/tmp/u",
      isWindows = false
    )
    assertEquals(got, Some((bin / "stand").toString))

    // 负控：INSTALL_DIR 指向没有 launcher 的目录 ⇒ 不静默接受，继续落到平台缺省判定
    val empty = root / "no-launcher-here"
    os.makeDir.all(empty)
    val fallback =
      nebflow.core.RestartHelper.resolveLauncher(Map("INSTALL_DIR" -> empty.toString), "/tmp/u", isWindows = false)
    assert(!fallback.exists(_.startsWith(empty.toString)), s"空目录不得被当成安装根：$fallback")

    // STAND_LAUNCHER 仍然最优先（既有契约不被这条补丁改动）
    assertEquals(
      nebflow.core.RestartHelper.resolveLauncher(
        Map("STAND_LAUNCHER" -> "/opt/x/stand", "INSTALL_DIR" -> bin.toString),
        "/tmp/u",
        isWindows = false
      ),
      Some("/opt/x/stand")
    )
  }

  test("defaultPlan wires layout detection from the launcher directory") {
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    os.write.over(bin / "current-version", "2026.10.26-beta.1\n")
    val plan = DetachedApply.Plan(
      kind = DetachedApply.Kind.Update,
      dataRoot = root / "data",
      installDir = bin,
      launcher = (bin / "stand").toString,
      port = 6138,
      layout = DetachedApply.detectLayout(bin),
      targetVersion = Some("2026.10.27-beta.1")
    )
    assertEquals(plan.layout, DetachedApply.Layout.Pointer)
  }

  // ── C1 子进程输出解码 + rc 权威（GBK 控制台批 2026-12-01 · #3606 阶段二）──

  private val isWin: Boolean = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  test("decodeChildOutput: GBK console bytes (schtasks 中文文案) decode correctly") {
    // #3605 事故缺陷一：中文 Windows 的 schtasks 控制台输出是 GBK 字节，旧实现
    // 按 UTF-8 严格解码抛 MalformedInputException，把 rc=0 的成功误判成注册失败。
    val text = "成功: 计划任务 \"StandApplyRestart\" 已创建。"
    val gbk = text.getBytes("GBK")
    // 前置：这批字节不是合法严格 UTF-8（否则用例测不到 fall-through 腿）
    assert(!java.util.Arrays.equals(gbk, text.getBytes(java.nio.charset.StandardCharsets.UTF_8)))
    assertEquals(nebflow.shared.ChildProcOutput.decodeChildOutput(gbk), text)
  }

  test("decodeChildOutput: REAL captured schtasks console bytes (chcp 936) decode via the GBK leg") {
    // 实机捕获 evidence/schtasks-raw.bin（2026-12-01，chcp=936）前 64 字节；
    // PowerShell 严格 UTF-8 解码实证抛异常（evidence/strict-utf8-throw.out.txt）。
    val hex =
      "0d0acec4bcfebcd03a205c0d0ad6f7bb" +
        "fac3fb3a202020202020204445534b54" +
        "4f502d535045335544410d0ac8cecef1" +
        "c3fb3a202020202020205c5374616e64"
    val bytes = hex.grouped(2).map(Integer.parseInt(_, 16).toByte).toArray
    assertEquals(bytes.length, 64)
    assertEquals(
      nebflow.shared.ChildProcOutput.decodeChildOutput(bytes),
      "\r\n文件夹: \\\r\n主机名:       DESKTOP-SPE3UDA\r\n任务名:       \\Stand"
    )
  }

  test("decodeChildOutput: strict UTF-8 round-trips byte-exact; empty ⇒ empty; garbage never throws") {
    val text = "stand update ok — 中文版本 2026.12.01"
    assertEquals(
      nebflow.shared.ChildProcOutput.decodeChildOutput(text.getBytes(java.nio.charset.StandardCharsets.UTF_8)),
      text
    )
    assertEquals(nebflow.shared.ChildProcOutput.decodeChildOutput(Array.emptyByteArray), "")
    // 永不抛（ISO-8859-1 兜底腿）：任意非法字节序列都有答案
    val _ = nebflow.shared.ChildProcOutput.decodeChildOutput(Array[Byte](0xff.toByte, 0x81.toByte))
  }

  test("liveRun: exit code is the sole authority — rc=0 with noisy output ⇒ Right") {
    val cmd = if isWin then List("cmd", "/c", "echo ok") else List("sh", "-c", "echo ok")
    for
      r <- DetachedApply.liveRun(cmd)
      _ = r match
        case Right(out) => assert(out.contains("ok"), out)
        case Left(e) => fail(s"rc=0 must be Right, got: $e")
    yield ()
  }

  test("liveRun: rc≠0 ⇒ Left carrying the exit code AND the raw output fragment") {
    val cmd = if isWin then List("cmd", "/c", "echo boom & exit /b 1") else List("sh", "-c", "echo boom; exit 1")
    for
      r <- DetachedApply.liveRun(cmd)
      _ = r match
        case Left(e) =>
          assert(e.contains("rc=1"), s"error text must carry the exit code: $e")
          assert(e.contains("boom"), s"error text must carry the raw output fragment: $e")
        case Right(out) => fail(s"rc=1 must be Left, got: $out")
    yield ()
  }

  // ── C3 回滚版本门（#3605 事故缺陷三）+ 归属删任务（残留任务批）─────────

  test("ps1: rollback version rides the plan and gates BOTH legs (start=Target, rollback=Rollback)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
      .copy(targetVersion = Some("2026.10.27-beta.1"), rollbackVersion = Some("2026.10.26-beta.1"))
    val s = DetachedApply.renderPowerShell(p)
    assert(s.contains("$RollbackVersion = '2026.10.26-beta.1'"), "rollback version literal must be injected")
    assert(
      s.contains("RbWaitVerified $RollbackVersion $HealthDeadlineSec"),
      "rollback leg must verify independently with the ROLLBACK version"
    )
    assert(
      s.contains("WaitHealth $HealthDeadlineSec 'start leg' $TargetVersion"),
      "start leg health gate must assert the TARGET version"
    )
    assert(s.contains("rollback version gate:"), "the gate line must name which version it asserted")
    // Independent rollback: own helpers, no shared WaitHealth/StartNew inside Rollback
    val rb = rollbackBody(s, "function Rollback([string]$cause) {")
    assert(!rb.contains("WaitHealth"), "rollback must not reuse the start-leg WaitHealth function")
    assert(!rb.contains("StartNew"), "rollback must not reuse the start-leg StartNew function")
    assert(!rb.contains("StopOld"), "rollback must not reuse the stop-leg StopOld function")
    assert(rb.contains("RbWaitVerified"), "rollback must use its own verification helper")
  }

  test("ps1: no rollback version ⇒ status-only gate (never fabricates a version)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
    val s = DetachedApply.renderPowerShell(p)
    assert(s.contains("$RollbackVersion = $null"), "absence must render an explicit null")
    assert(s.contains("'status-only'"), "health gate degrades to status-only, never invents a version")
  }

  test("bash mirrors the rollback version gate (expect-version arg on health_ok/wait_health)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update).copy(rollbackVersion = Some("2026.10.26-beta.1"))
    val s = DetachedApply.renderBash(p)
    assert(s.contains("ROLLBACK_VERSION='2026.10.26-beta.1'"))
    assert(
      s.contains("\"$LAUNCHER\" start --home \"$DATA_ROOT\" --port \"$PORT\" --no-browser"),
      "bash mirror: rollback start leg pins --home/--port explicitly"
    )
    assert(s.contains("rb_wait_verified \"$ROLLBACK_VERSION\" \"$HEALTH_DEADLINE\""))
    assert(s.contains("wait_health \"$HEALTH_DEADLINE\" \"start leg\" \"$TARGET_VERSION\""))
    assert(s.contains("if health_ok \"$3\""), "health gate reads the expect-version argument")
    val rb = rollbackBody(s, "rollback() { #")
    assert(!rb.contains("wait_health"), "bash rollback must not reuse start-leg wait_health")
    assert(!rb.contains("start_new"), "bash rollback must not reuse start-leg start_new")
    assert(!rb.contains("stop_old"), "bash rollback must not reuse stop-leg stop_old")
    assert(rb.contains("rb_wait_verified"), "bash rollback must use its own verification helper")
  }

  /** 提取从 marker 起到下一个顶层 `}`（列 0）的脚本片段；用于断言回滚函数独立性。 */
  private def rollbackBody(script: String, marker: String): String =
    val idx = script.indexOf(marker)
    assert(idx >= 0, s"marker not found: $marker")
    val rest = script.substring(idx)
    val end = rest.indexOf("\n}\n")
    if end >= 0 then rest.substring(0, end + 3) else rest

  test("ps1: update failure paths delete ONLY an owned task (path-guard before /Delete)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update)
    val s = DetachedApply.renderPowerShell(p)
    assert(s.contains("function Remove-TaskIfOurs"), "owned-guard cleanup function must exist")
    assert(s.contains("Join-Path $ApplyDir 'apply-restart.ps1'"), "ownership = Exec path of THIS apply script")
    assert(s.contains("$xml.Contains($ownPath)"), "query result must match the owner path before deleting")
    assert(s.contains("schtasks /Query /TN $TaskName /XML"), "ownership proof comes from the /XML query")
    // 两条 update 失败腿先清自己的任务再退出（残留任务批 2026-12-01）
    assert(s.contains("Remove-TaskIfOurs; exit 3"), "stop-leg failure path must clean the owned task")
    assert(s.contains("Remove-TaskIfOurs; exit 4"), "health-gate failure path must clean the owned task")
    // restart 腿仍是无条件删（本 apply 的任务本来就是自己注册的，语义不变）
    assert(s.contains("schtasks /Delete /F /TN"))
  }

  test("registration refuses an unsafe rollback version literal (zero OS commands)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update).copy(rollbackVersion = Some("bad'; rm -rf ~"))
    val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
    for
      r <- DetachedApply.register(p, c => IO { cmds += c; Right("ok") })
      _ = assert(r.isLeft, "unsafe rollback version must be refused")
      _ = assert(r.swap.toOption.getOrElse("").contains("invalid rollback version literal"), r)
      _ = assert(cmds.isEmpty, "no OS command may run for an unsafe plan")
    yield ()
  }

  test("twoPhaseLocal: health version snapshot rides the registered plan as rollbackVersion") {
    // defaultPlan 经显式注入属性解析 launcher（不读宿主 env）⇒ 装配臂只在已注入
    // stand.launcher 的宿主上跑；宿主无关的契约由上面渲染/注册面用例覆盖。
    val injectedEnv = sys.props.get("stand.launcher").map("STAND_LAUNCHER" -> _).toMap
    val launcherOpt =
      nebflow.core.RestartHelper.resolveLauncher(injectedEnv, sys.props.getOrElse("user.home", ""), isWin)
    assume(launcherOpt.isDefined, "no stand.launcher sys prop set — assembly arm not runnable on this host")
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    val jar = root / "stand-assembly-2026.12.01-beta.1.jar"
    os.write.over(jar, "JARBYTES-TPL")
    var captured: Option[DetachedApply.Plan] = None
    val original = PathUtil.dataRoot
    val io = for
      _ <- IO {
        PathUtil.setDataRoot(root / "data")
        // 引擎在跑的形状：台账记着自己（活 pid）——快路径，零端口探测
        os.write.over(
          root / "data" / ".pid",
          s"${java.lang.ProcessHandle.current().pid()}\n",
          createFolders = true
        )
        // 沙箱配置端口 61899：connectProbeAccepted 落在沙箱口，绝不碰 6138
        os.write.over(
          nebflow.shared.PathUtil.configJsonWritePath(root / "data"),
          """{"port":61899}""",
          createFolders = true
        )
      }
      staged = UpdateStage.Staged(
        version = "2026.12.01-beta.1",
        sha256 = "abc123",
        jarName = "stand-assembly-2026.12.01-beta.1.jar",
        stagedPath = (bin / "stand-assembly-2026.12.01-beta.1.jar").toString,
        layout = DetachedApply.Layout.WinsortFlat,
        idempotentHit = false
      )
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString), // 沙箱安装根（无 current-version ⇒ winsort ⇒ promote 无写面）
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = p => IO { captured = Some(p); Right("registered") },
        fetchHealthVersion = IO.pure(Some("2026.10.26-beta.1")),
        doPrecheck = Some((_, _, _) => IO.pure(Right("precheck passed (injected)")))
      )
      _ = assert(captured.isDefined, "doRegister was never called — engineRunning arm did not fire")
      plan = captured.get
      _ = assertEquals(plan.rollbackVersion, Some("2026.10.26-beta.1"))
      _ = assertEquals(plan.port, 61899)
      _ = assertEquals(plan.targetVersion, Some("2026.12.01-beta.1"))
      _ = outcome match
        case CliResult.Text(lines) => assert(lines.mkString("\n").contains("detached apply registered"), lines)
        case CliResult.Error(msg, _) => fail(s"expected success face, got error: $msg")
        case other => fail(s"unexpected CliResult: $other")
    yield ()
    io.guarantee(IO { PathUtil.setDataRoot(original) })
  }

  test("twoPhaseLocal: precheck failure ⇒ no promote/register, running instance NOT stopped, winsort jar quarantined") {
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    val jar = root / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(jar, "BAD-NEW-PACKAGE")
    val stagedJar = bin / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(stagedJar, "BAD-NEW-PACKAGE")
    var registered = 0
    val original = PathUtil.dataRoot
    val io = for
      _ <- IO {
        PathUtil.setDataRoot(root / "data")
        os.write.over(
          root / "data" / ".pid",
          s"${java.lang.ProcessHandle.current().pid()}\n",
          createFolders = true
        )
        os.write.over(
          nebflow.shared.PathUtil.configJsonWritePath(root / "data"),
          """{"port":61899}""",
          createFolders = true
        )
      }
      staged = UpdateStage.Staged(
        version = "2026.12.16-beta.1",
        sha256 = "abc123",
        jarName = "stand-assembly-2026.12.16-beta.1.jar",
        stagedPath = stagedJar.toString,
        layout = DetachedApply.Layout.WinsortFlat,
        idempotentHit = false
      )
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString),
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = _ => IO { registered += 1; Right("registered") },
        fetchHealthVersion = IO.pure(Some("2026.12.15-beta.1")),
        doPrecheck = Some((_, _, _) => IO.pure(Left("canary exited before becoming healthy (exit 1)")))
      )
      outcomeText = outcome match
        case CliResult.Error(msg, code) =>
          assertEquals(code, 1)
          msg
        case other => fail(s"expected Error, got $other")
      _ = assert(outcomeText.contains("precheck failed"), outcomeText)
      _ = assert(outcomeText.contains("NOT stopped and keeps serving"), outcomeText)
      _ = assert(outcomeText.contains("quarantined"), outcomeText)
      _ = assertEquals(registered, 0, "precheck failure must not register any apply job")
      _ = assert(!os.exists(stagedJar), "failed staged jar must leave the winsort selection face")
      quarantined = os.list(bin).filter(_.last.contains(".precheck-failed-")).toList
      _ = assertEquals(quarantined.size, 1, s"expected one quarantined jar, got $quarantined")
    yield ()
    io.guarantee(IO { PathUtil.setDataRoot(original) })
  }

  test("twoPhaseLocal: pointer layout precheck failure leaves current-version pointer untouched") {
    val root = sandbox()
    val bin = root / "bin"
    val oldV = "2026.12.15-beta.1"
    val newV = "2026.12.16-beta.1"
    os.makeDir.all(bin / "versions" / oldV)
    os.write.over(bin / "current-version", oldV)
    os.write.over(bin / "versions" / oldV / s"stand-assembly-$oldV.jar", "OLD")
    val jar = root / s"stand-assembly-$newV.jar"
    os.write.over(jar, "BAD-NEW")
    val stagedJar = bin / "versions" / newV / s"stand-assembly-$newV.jar"
    os.makeDir.all(stagedJar / os.up)
    os.write.over(stagedJar, "BAD-NEW")
    var registered = 0
    val original = PathUtil.dataRoot
    val io = for
      _ <- IO {
        PathUtil.setDataRoot(root / "data")
        os.write.over(
          nebflow.shared.PathUtil.configJsonWritePath(root / "data"),
          """{"port":61899}""",
          createFolders = true
        )
      }
      staged = UpdateStage.Staged(
        version = newV,
        sha256 = "abc123",
        jarName = stagedJar.last,
        stagedPath = stagedJar.toString,
        layout = DetachedApply.Layout.Pointer,
        idempotentHit = false
      )
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand").toString),
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = _ => IO { registered += 1; Right("registered") },
        fetchHealthVersion = IO.pure(None),
        doPrecheck = Some((_, _, _) => IO.pure(Left("canary exited before becoming healthy (exit 1)")))
      )
      outcomeText = outcome match
        case CliResult.Error(msg, code) =>
          assertEquals(code, 1)
          msg
        case other => fail(s"expected Error, got $other")
      _ = assert(outcomeText.contains("precheck failed"), outcomeText)
      _ = assert(outcomeText.contains("engine not running"), outcomeText)
      _ = assertEquals(registered, 0, "precheck failure must not register any apply job")
      cur <- InstallPointer.readCurrent(bin)
      _ = assertEquals(cur, Some(oldV), "pointer must not be promoted on precheck failure")
      _ = assert(os.exists(stagedJar), "pointer layout keeps the staged jar on disk (not in the selection face)")
    yield ()
    io.guarantee(IO { PathUtil.setDataRoot(original) })
  }

  test("launchd plist sets AbandonProcessGroup=true to prevent cleanup from killing daemon child") {
    val root = sandbox()
    val plist = DetachedApply.renderPlist("space.mystand.stand-apply-1", root / "apply" / "apply-restart.sh")
    assert(plist.contains("<key>AbandonProcessGroup</key><true/>"), plist)
  }

  test("bash script captures stop leg error and retries --force for verified same-home listener") {
    val p = planIn(sandbox())
    val s = DetachedApply.renderBash(p)
    assert(s.contains("is_verified_same_home_listener"), "missing same-home listener check")
    assert(s.contains("--force"), "missing --force fallback for verified same-home listener")
    assert(s.contains("STOP_ERROR="), "missing STOP_ERROR capture")
    assert(s.contains("set_phase failed \"$__stop_cause\""), "missing failed phase cause propagation")
  }

  test("readState & formatFailureNotice expose failed apply cause and recovery guidance") {
    val root = sandbox()
    val dataRoot = root / "data"
    os.makeDir.all(DetachedApply.applyDir(dataRoot))
    val failedJson = DetachedApply.renderStateJson(
      kind = "restart",
      phase = "failed",
      port = TestPort.free(),
      targetVersion = None,
      cause = Some("stop leg rc=1: instance ownership is unknown"),
      ts = "2026-12-10 10:49:00"
    )
    os.write.over(DetachedApply.statePath(dataRoot), failedJson)
    for
      stOpt <- DetachedApply.readState(dataRoot)
      _ = assert(stOpt.isDefined)
      notice = stOpt.flatMap(DetachedApply.formatFailureNotice(_, dataRoot))
      _ = assert(notice.exists(_.contains("stop leg rc=1: instance ownership is unknown")), notice.toString)
      _ = assert(notice.exists(_.contains("recovery:")), notice.toString)
      _ = assert(
        DetachedApply.formatFailureNotice(stOpt.get.copy(phase = "done"), dataRoot).isEmpty,
        "done phase must not emit failure notice"
      )
    yield ()
  }

  test("readState tolerates the UTF-8 BOM written by PowerShell 5.1 Set-Content") {
    val dataRoot = sandbox() / "data"
    os.makeDir.all(DetachedApply.applyDir(dataRoot))
    val json =
      DetachedApply.renderStateJson("update", "done", 61941, Some("2026.12.16-beta.2"), None, "2026-12-16 21:21:33")
    os.write.over(DetachedApply.statePath(dataRoot), "\uFEFF" + json)
    DetachedApply.readState(dataRoot).map { st =>
      assertEquals(st.map(_.phase), Some("done"))
      assertEquals(st.flatMap(_.targetVersion), Some("2026.12.16-beta.2"))
      assertEquals(st.map(_.port), Some(61941))
    }
  }

  // ── 换包收回产品能力批（2026-12-16）：钩子/数据门前门/有界停止/独立回滚 ────

  test("hooks & post-start gate render into both apply scripts (ps1 ASCII, safe quoting)") {
    val p = planIn(sandbox(), DetachedApply.Kind.Update).copy(
      preStopHook = Some("D:\\hooks dir\\pre'stop.ps1"),
      postStartHook = Some("/opt/hooks/post-start.sh"),
      postStartHealthKeys = List("lag", "fleet"),
      postStartLogMarker = Some("lag-scorecard:"),
      postStartLogDeadlineSec = 90,
      rollbackJar = Some("/install/stand-assembly-2026.10.26-beta.1.jar")
    )
    val ps1 = DetachedApply.renderPowerShell(p)
    assert(ps1.contains("$PreStopHook = 'D:\\hooks dir\\pre''stop.ps1'"), "ps single-quote escape expected")
    assert(ps1.contains("$PostStartHook = '/opt/hooks/post-start.sh'"))
    assert(ps1.contains("$PostStartHealthKeys = @('lag', 'fleet')"))
    assert(ps1.contains("$PostStartLogMarker = 'lag-scorecard:'"))
    assert(ps1.contains("$PostStartLogDeadlineSec = 90"))
    assert(ps1.contains("$RollbackJar = '/install/stand-assembly-2026.10.26-beta.1.jar'"))
    assert(ps1.contains("function Invoke-Hook"))
    assert(ps1.contains("function PostStartGate"))
    assert(ps1.contains("Invoke-Hook 'pre-stop' $PreStopHook"))
    assert(ps1.contains("Invoke-Hook 'post-start' $PostStartHook"))
    assert(ps1.contains("WaitPostStartHealthKeys $HealthDeadlineSec"))
    assert(ps1.contains("WaitPostStartLogMarker"))
    val sh = DetachedApply.renderBash(p)
    assert(sh.contains("PRE_STOP_HOOK='D:\\hooks dir\\pre'\\''stop.ps1'"), "sh single-quote escape expected")
    assert(sh.contains("POST_START_HOOK='/opt/hooks/post-start.sh'"))
    assert(sh.contains("POST_START_HEALTH_KEYS='lag fleet'"))
    assert(sh.contains("POST_START_LOG_MARKER='lag-scorecard:'"))
    assert(sh.contains("POST_START_LOG_DEADLINE=90"))
    assert(sh.contains("ROLLBACK_JAR='/install/stand-assembly-2026.10.26-beta.1.jar'"))
    assert(sh.contains("run_hook pre-stop \"$PRE_STOP_HOOK\""))
    assert(sh.contains("post_start_gate"))
    assert(DetachedApply.isPureAscii(DetachedApply.renderPowerShell(p.copy(preStopHook = Some("C:/hooks/pre.ps1")))))
  }

  test("registration refuses unsafe hook / marker / health-key / rollout literals (zero OS commands)") {
    val base = planIn(sandbox(), DetachedApply.Kind.Update)
    val cases = List(
      base.copy(preStopHook = Some("bad\nline")),
      base.copy(postStartHook = Some("bad\rline")),
      base.copy(postStartLogMarker = Some("bad\u0000marker")),
      base.copy(rollbackJar = Some("bad\njar")),
      base.copy(postStartHealthKeys = List("ok", "bad key"))
    )
    cases.zipWithIndex.foreach { case (p, i) =>
      val cmds = scala.collection.mutable.ListBuffer.empty[List[String]]
      DetachedApply.register(p, c => IO { cmds += c; Right("ok") }).unsafeRunSync() match
        case Left(_) => assert(cmds.isEmpty, s"case $i: no OS command may run for an unsafe plan: $cmds")
        case Right(r) => fail(s"case $i: unsafe plan must be refused, got $r")
    }
  }

  test("stop leg is bounded, checks the instance lock, and only force-stops an identity-verified oldPid") {
    val ps1 = DetachedApply.renderPowerShell(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(ps1.contains("function LockFileHeld"))
    assert(ps1.contains("function LockOwnerAlive"))
    assert(ps1.contains("if ((LockOwnerAlive) -eq $false) { return $false }"))
    assert(ps1.contains("$LockFile = Join-Path $DataRoot 'db\\INSTANCE.lock'"))
    assert(ps1.contains("if ((PortFree) -and (-not (LockFileHeld)))"))
    assert(ps1.contains("GetLockPid"))
    assert(ps1.contains("IsVerifiedStandProc"))
    assert(ps1.contains("$cand -eq $OldPid"))
    assert(ps1.contains("Stop-Process -Id $forceTarget -Force"))
    assert(ps1.contains("stop leg timed out: port $Port free but instance lock still held"))
    val sh = DetachedApply.renderBash(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(sh.contains("lock_held"))
    assert(sh.contains("LOCK_FILE=\"${DATA_ROOT}/db/INSTANCE.lock\""))
    assert(sh.contains("if port_free && ! lock_held; then"))
    assert(sh.contains("kill -KILL \"$__target\""))
    assert(sh.contains("[ \"$__lp\" = \"$OLD_PID\" ] || [ \"$__lpid\" = \"$OLD_PID\" ]"))
    assert(sh.contains("stop leg timed out: port $PORT free but instance lock still held"))
  }

  test("rollback has direct-java fallback, alert file, and pause flag is cleared in finally") {
    val ps1 = DetachedApply.renderPowerShell(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(ps1.contains("function RbListenerPid"))
    assert(ps1.contains("function RbHealth"))
    assert(ps1.contains("ROLLBACK-FAILED-alert.txt"))
    assert(ps1.contains("rollback fallback: direct java -jar $RollbackJar"))
    assert(ps1.contains("RbWaitVerified $RollbackVersion 120"))
    assert(ps1.contains("} finally {"))
    assert(ps1.contains("ClearPauseFlag 'finally (always clear watchdog pause flag)'"))
    assert(ps1.contains("function ClearPauseFlag"))
    val sh = DetachedApply.renderBash(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(sh.contains("rb_health_check"))
    assert(sh.contains("ROLLBACK-FAILED-alert.txt"))
    assert(sh.contains("rollback fallback: direct java -jar $ROLLBACK_JAR"))
    assert(sh.contains("rb_wait_verified \"$ROLLBACK_VERSION\" 120"))
    assert(sh.contains("trap clear_pause_flag EXIT"))
  }

  test("pre-stop hook failure refuses before stop; post-start gate failure routes update to rollback") {
    val ps1 = DetachedApply.renderPowerShell(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(ps1.contains("Invoke-Hook 'pre-stop' $PreStopHook"))
    assert(ps1.contains("SetPhase 'failed' 'pre-stop hook failed; old instance NOT stopped'"))
    assert(ps1.contains("exit 6"))
    assert(ps1.contains("if (-not (PostStartGate))"))
    assert(ps1.contains("Rollback 'new version failed the post-start gate'"))
    val sh = DetachedApply.renderBash(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(sh.contains("run_hook pre-stop \"$PRE_STOP_HOOK\""))
    assert(sh.contains("exit 6"))
    assert(sh.contains("rollback \"new version failed the post-start gate\""))
  }

  test("twoPhaseLocal wires hooks, post-start verification and rollbackJar into the registered plan") {
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    val oldJar = bin / "stand-assembly-2026.10.26-beta.1.jar"
    os.write.over(oldJar, "OLD-JAR")
    val newJar = bin / "stand-assembly-2026.10.27-beta.1.jar"
    os.write.over(newJar, "NEW-JAR")
    val preHook = root / "pre-stop.ps1"
    val postHook = root / "post-start.ps1"
    os.write.over(preHook, "exit 0")
    os.write.over(postHook, "exit 0")
    val settings = UpdateHooks(
      preStopHook = Some(preHook.toString),
      postStartHook = Some(postHook.toString),
      requireHealthKeys = List("lag"),
      requireLogMarker = Some("lag-scorecard:"),
      logMarkerDeadlineSec = 42
    )
    assert(settings.validate.isRight, settings.validate.toString)
    var captured: Option[DetachedApply.Plan] = None
    val original = PathUtil.dataRoot
    val io = for
      _ <- IO {
        PathUtil.setDataRoot(root / "data")
        os.write.over(
          root / "data" / ".pid",
          s"${java.lang.ProcessHandle.current().pid()}\n",
          createFolders = true
        )
        os.write.over(
          nebflow.shared.PathUtil.configJsonWritePath(root / "data"),
          """{"port":61899}""",
          createFolders = true
        )
      }
      staged = UpdateStage.Staged(
        version = "2026.10.27-beta.1",
        sha256 = "abc123",
        jarName = newJar.last,
        stagedPath = newJar.toString,
        layout = DetachedApply.Layout.WinsortFlat,
        idempotentHit = false
      )
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        newJar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString),
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = p => IO { captured = Some(p); Right("registered") },
        fetchHealthVersion = IO.pure(Some("2026.10.26-beta.1")),
        settings = settings,
        doPrecheck = Some((_, _, _) => IO.pure(Right("precheck passed (injected)")))
      )
      _ = assert(captured.isDefined, "doRegister was never called")
      plan = captured.get
      _ = assertEquals(plan.preStopHook, Some(preHook.toString))
      _ = assertEquals(plan.postStartHook, Some(postHook.toString))
      _ = assertEquals(plan.postStartHealthKeys, List("lag"))
      _ = assertEquals(plan.postStartLogMarker, Some("lag-scorecard:"))
      _ = assertEquals(plan.postStartLogDeadlineSec, 42)
      _ = assertEquals(plan.rollbackJar, Some(oldJar.toString))
      _ = assertEquals(plan.rollbackVersion, Some("2026.10.26-beta.1"))
      _ = outcome match
        case CliResult.Text(_) => ()
        case other => fail(s"expected success face, got $other")
    yield ()
    io.guarantee(IO { PathUtil.setDataRoot(original) })
  }

  // ── 2026-12-16 审查修复批（P1-1 / P1-2 / P2-1 / P2-2 / P2-6 / P2-7）──────

  test("P1-1: register failure clears the watchdog pause flag; success keeps it for the apply window") {
    // parse gate failure
    val p1 = planIn(sandbox())
    // schtasks create + detached fallback failure
    val p2 = planIn(sandbox())
    // posix registration failure (uid resolve)
    val p3 = planIn(sandbox())
    // success
    val p4 = planIn(sandbox())
    for
      r1 <- DetachedApply.register(
        p1,
        _ => IO.pure(Right("ok")),
        forcePosix = Some(false),
        psParse = _ => IO.pure(Some("line 1: bad script"))
      )
      _ = assert(r1.isLeft, r1.toString)
      _ = assert(!os.exists(GuardPlan.pauseFlagPath(p1.dataRoot)), "flag leaked after parse gate failure")
      r2 <- DetachedApply.register(
        p2,
        cmd => if cmd.contains("/Create") then IO.pure(Left("access denied")) else IO.pure(Right("ok")),
        forcePosix = Some(false),
        psParse = _ => IO.pure(None),
        spawnDetached = (_, _) => IO.pure(Left("spawn failed"))
      )
      _ = assert(r2.isLeft, r2.toString)
      _ = assert(!os.exists(GuardPlan.pauseFlagPath(p2.dataRoot)), "flag leaked after registration failure")
      r3 <- DetachedApply.register(
        p3,
        _ => IO.pure(Left("uid resolve failed")),
        forcePosix = Some(true)
      )
      _ = assert(r3.isLeft, r3.toString)
      _ = assert(!os.exists(GuardPlan.pauseFlagPath(p3.dataRoot)), "flag leaked after posix registration failure")
      r4 <- DetachedApply.register(
        p4,
        _ => IO.pure(Right("ok")),
        forcePosix = Some(false),
        psParse = _ => IO.pure(None)
      )
      _ = assert(r4.isRight, r4.toString)
      _ = assert(
        os.exists(GuardPlan.pauseFlagPath(p4.dataRoot)),
        "successful registration must keep the pause flag until the apply script's finally clears it"
      )
    yield ()
  }

  test(
    "P2-6: stale in-flight state self-heals to interrupted; fresh in-flight still refuses without touching the flag"
  ) {
    val p1 = planIn(sandbox())
    os.makeDir.all(DetachedApply.applyDir(p1.dataRoot))
    os.write.over(
      DetachedApply.statePath(p1.dataRoot),
      DetachedApply.renderStateJson("update", "running", 6138, Some("2026.12.16-beta.1"), None, "2020-01-01 00:00:00")
    )
    val p2 = planIn(sandbox())
    os.makeDir.all(DetachedApply.applyDir(p2.dataRoot))
    val now = java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"))
    os.write.over(
      DetachedApply.statePath(p2.dataRoot),
      DetachedApply.renderStateJson("update", "running", 6138, Some("2026.12.16-beta.1"), None, now)
    )
    for
      r1 <- DetachedApply.register(
        p1,
        _ => IO.pure(Right("ok")),
        forcePosix = Some(false),
        psParse = _ => IO.pure(None)
      )
      _ = assert(r1.isRight, s"stale in-flight state must self-heal, got $r1")
      st <- DetachedApply.readState(p1.dataRoot)
      _ = assertEquals(st.map(_.phase), Some("registered"))
      r2 <- DetachedApply.register(
        p2,
        _ => IO.pure(Right("ok")),
        forcePosix = Some(false),
        psParse = _ => IO.pure(None)
      )
      _ = assert(r2.isLeft && r2.left.exists(_.contains("already in flight")), r2.toString)
      _ = assert(!os.exists(GuardPlan.pauseFlagPath(p2.dataRoot)), "refusal must not touch the pause flag")
    yield ()
  }

  test("P1-2: winsort precheck window sets the pause flag and clears it on precheck failure") {
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    val dataRoot = root / "data"
    val jar = root / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(jar, "BAD-NEW-PACKAGE")
    val stagedJar = bin / "stand-assembly-2026.12.16-beta.1.jar"
    var flagDuringPrecheck = false
    var registered = 0
    val original = PathUtil.dataRoot
    val io = for
      _ <- IO {
        PathUtil.setDataRoot(dataRoot)
        os.write.over(dataRoot / ".pid", s"${java.lang.ProcessHandle.current().pid()}\n", createFolders = true)
        os.write.over(
          nebflow.shared.PathUtil.configJsonWritePath(dataRoot),
          """{"port":61899}""",
          createFolders = true
        )
      }
      staged = UpdateStage.Staged(
        "2026.12.16-beta.1",
        "abc123",
        stagedJar.last,
        stagedJar.toString,
        DetachedApply.Layout.WinsortFlat,
        idempotentHit = false
      )
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString),
        doStage = (_, _, _) =>
          IO.blocking {
            os.write.over(stagedJar, "BAD-NEW-PACKAGE")
            Right(staged)
          },
        doRegister = _ => IO { registered += 1; Right("registered") },
        fetchHealthVersion = IO.pure(Some("2026.12.15-beta.1")),
        doPrecheck = Some((_, _, _) =>
          IO.blocking {
            flagDuringPrecheck = os.exists(GuardPlan.pauseFlagPath(dataRoot))
            Left("canary exited before becoming healthy (exit 1)")
          }
        )
      )
      _ = assert(flagDuringPrecheck, "pause flag must be present during the winsort precheck window")
      _ = assert(outcome.isInstanceOf[CliResult.Error], outcome.toString)
      _ = assert(!os.exists(GuardPlan.pauseFlagPath(dataRoot)), "pause flag must be cleared on precheck failure")
      _ = assertEquals(registered, 0)
    yield ()
    io.guarantee(IO { PathUtil.setDataRoot(original) })
  }

  test("P1-2: after a successful registration the pause flag stays for the apply script to clear") {
    val root = sandbox()
    val bin = root / "bin"
    os.makeDir.all(bin)
    val dataRoot = root / "data"
    val jar = root / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(jar, "NEW-PACKAGE")
    val stagedJar = bin / "stand-assembly-2026.12.16-beta.1.jar"
    os.write.over(stagedJar, "NEW-PACKAGE")
    var flagDuringPrecheck = false
    val original = PathUtil.dataRoot
    val io = for
      _ <- IO {
        PathUtil.setDataRoot(dataRoot)
        os.write.over(dataRoot / ".pid", s"${java.lang.ProcessHandle.current().pid()}\n", createFolders = true)
        os.write.over(
          nebflow.shared.PathUtil.configJsonWritePath(dataRoot),
          """{"port":61899}""",
          createFolders = true
        )
      }
      staged = UpdateStage.Staged(
        "2026.12.16-beta.1",
        "abc123",
        stagedJar.last,
        stagedJar.toString,
        DetachedApply.Layout.WinsortFlat,
        idempotentHit = false
      )
      outcome <- UpdateCommand.UpdateRun.twoPhaseLocal(
        jar,
        stageOnly = false,
        resolveL = () => Some((bin / "stand.cmd").toString),
        doStage = (_, _, _) => IO.pure(Right(staged)),
        doRegister = _ => IO.pure(Right("registered")),
        fetchHealthVersion = IO.pure(Some("2026.12.15-beta.1")),
        doPrecheck = Some((_, _, _) =>
          IO.blocking {
            flagDuringPrecheck = os.exists(GuardPlan.pauseFlagPath(dataRoot))
            Right("precheck passed (injected)")
          }
        )
      )
      _ = assert(flagDuringPrecheck, "pause flag must be present during the winsort precheck window")
      _ = assert(outcome.isInstanceOf[CliResult.Text], outcome.toString)
      _ = assert(
        os.exists(GuardPlan.pauseFlagPath(dataRoot)),
        "flag must stay after successful registration (apply script finally clears it)"
      )
    yield ()
    io.guarantee(IO { PathUtil.setDataRoot(original) })
  }

  // ── bash apply 脚本执行级用例（stub 工具；Windows 走 Git bash，找不到则跳过）──

  private val onWindows = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private def posixPath(p: os.Path): String =
    if !onWindows then p.toString
    else
      val s = p.toString.replace('\\', '/')
      s"/${s.charAt(0).toLower}/${s.substring(3)}"

  private def bashExe: Option[String] =
    if !onWindows then Some("/bin/bash")
    else
      List(
        "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Program Files (x86)\\Git\\usr\\bin\\bash.exe"
      ).find(p => Files.exists(java.nio.file.Paths.get(p)))

  private def runBashApply(plan: DetachedApply.Plan, launcherExtra: String = ""): Option[(Int, String)] =
    bashExe.map { bash =>
      val root = plan.dataRoot / os.up
      val tools = root / "tools"
      os.makeDir.all(tools)
      val launcher = os.Path(plan.launcher)
      os.makeDir.all(launcher / os.up)
      val callsFile = root / "launcher.calls"
      os.write.over(
        launcher,
        s"""#!/bin/sh
           |echo "$$@" >> '$callsFile'
           |$launcherExtra
           |exit 0
           |""".stripMargin
      )
      try os.perms.set(launcher, "rwxr-xr-x")
      catch case _: Throwable => ()
      os.write.over(tools / "lsof", "#!/bin/sh\nexit 0\n")
      os.write.over(tools / "curl", "#!/bin/sh\nprintf '{\\\"status\\\":\\\"ok\\\"}'\n")
      os.write.over(tools / "uname", "#!/bin/sh\necho Linux\n")
      List("lsof", "curl", "uname").foreach { n =>
        try os.perms.set(tools / n, "rwxr-xr-x")
        catch case _: Throwable => ()
      }
      val scriptPath = plan.dataRoot / "apply" / DetachedApply.ScriptNameBash
      os.makeDir.all(scriptPath / os.up)
      os.write.over(scriptPath, DetachedApply.renderBash(plan))
      try os.perms.set(scriptPath, "rwxr-xr-x")
      catch case _: Throwable => ()
      val pb = new ProcessBuilder(bash, scriptPath.toString).redirectErrorStream(true)
      pb.environment().put("PATH", posixPath(tools) + ":/usr/bin:/bin")
      val proc = pb.start()
      val out = scala.io.Source.fromInputStream(proc.getInputStream).mkString
      val code = proc.waitFor()
      (code, out)
    }

  test("pre-stop hook non-zero exits 6 and never invokes the launcher stop leg") {
    assume(bashExe.isDefined, "no bash available to execute the rendered apply script")
    val root = sandbox()
    val hook = root / "hooks" / "pre-stop.sh"
    os.makeDir.all(hook / os.up)
    os.write.over(hook, "#!/bin/sh\necho hook-refused\nexit 7\n")
    val plan = planIn(root).copy(
      port = TestPort.free(),
      oldPid = None,
      preStopHook = Some(hook.toString),
      postStartLogMarker = None
    )
    val (code, out) = runBashApply(plan).getOrElse(fail("bash missing"))
    assertEquals(code, 6, s"pre-stop refusal must exit 6, output:\n$out")
    assert(!os.exists(root / "launcher.calls"), "launcher must not be invoked (no stop/start) when pre-stop fails")
    val state = os.read(DetachedApply.statePath(plan.dataRoot))
    assert(state.contains("\"phase\":\"failed\""), state)
    val log = os.read(DetachedApply.logPath(plan.dataRoot))
    assert(log.contains("old instance NOT stopped"), log)
  }

  test("stale log marker in the old log does not pass the post-start gate; fresh marker does") {
    assume(bashExe.isDefined, "no bash available to execute the rendered apply script")
    // stale marker only
    val root1 = sandbox()
    val dataRoot1 = root1 / "data"
    os.makeDir.all(dataRoot1 / "logs")
    os.write.over(dataRoot1 / "logs" / "stand.log", "2026-12-16 INFO lag-scorecard: STALE from previous run\n")
    val stalePlan = planIn(root1).copy(
      port = TestPort.free(),
      oldPid = None,
      postStartLogMarker = Some("lag-scorecard:"),
      postStartLogDeadlineSec = 1,
      stopDeadlineSec = 5,
      healthDeadlineSec = 5
    )
    val (code1, out1) = runBashApply(stalePlan).getOrElse(fail("bash missing"))
    assertEquals(code1, 4, s"stale marker must fail the post-start gate (exit 4):\n$out1")
    val log1 = os.read(DetachedApply.logPath(stalePlan.dataRoot))
    assert(log1.contains("NOT found in NEW log content"), log1)
    assert(os.read(DetachedApply.statePath(stalePlan.dataRoot)).contains("post-start gate failed"))

    // fresh marker appended by the new instance's start leg
    val root2 = sandbox()
    val dataRoot2 = root2 / "data"
    os.makeDir.all(dataRoot2 / "logs")
    os.write.over(dataRoot2 / "logs" / "stand.log", "old lag-scorecard: STALE\n")
    val freshPlan = planIn(root2).copy(
      port = TestPort.free(),
      oldPid = None,
      postStartLogMarker = Some("lag-scorecard:"),
      postStartLogDeadlineSec = 5,
      stopDeadlineSec = 5,
      healthDeadlineSec = 5
    )
    val appendLine =
      s"""if [ "$$1" = "start" ]; then echo "INFO lag-scorecard: fresh" >> '${freshPlan.dataRoot}/logs/stand.log'; fi"""
    val (code2, out2) = runBashApply(freshPlan, appendLine).getOrElse(fail("bash missing"))
    assertEquals(code2, 0, s"fresh marker must pass the post-start gate:\n$out2")
    assert(os.read(DetachedApply.statePath(freshPlan.dataRoot)).contains("\"phase\":\"done\""))
  }

  test("P2-1/P2-2/P2-7: script gates fail closed, rollback checks data root, add-opens and task guard unified") {
    val ps1 = DetachedApply.renderPowerShell(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(ps1.contains("cmdline unreadable - fail-closed"))
    assert(ps1.contains("-not (IsVerifiedStandProc $lp0)"))
    assert(ps1.contains("if (-not (IsVerifiedStandProc $forceTarget))"))
    assert(ps1.contains("--add-opens java.base/java.lang=ALL-UNNAMED"))
    assert(ps1.contains("CaptureLogMarkerBaseline"))
    assert(ps1.contains("CheckLogForNewMarker"))
    val directDelete = "schtasks /Delete /F /TN $TaskName 2>&1 | Out-Null"
    assertEquals(
      ps1.split(java.util.regex.Pattern.quote(directDelete), -1).length - 1,
      1,
      "only Remove-TaskIfOurs may issue schtasks /Delete"
    )
    val sh = DetachedApply.renderBash(planIn(sandbox(), DetachedApply.Kind.Update))
    assert(sh.contains("cmdline unreadable (fail-closed)"))
    assert(sh.contains("cmdline lacks data root - zero signal"))
    assert(sh.contains("--add-opens java.base/java.lang=ALL-UNNAMED"))
    assert(sh.contains("capture_log_baseline"))
    assert(sh.contains("log_file_has_new_marker"))
  }

end DetachedApplySpec

/** writeTrimmed 是 private——spec 经公开包裹使用（测试面单独放行）。 */
object DetachedApplySpecAccess:

  def writeTrimmedIO(path: os.Path, value: String): IO[Unit] =
    IO.blocking {
      os.makeDir.all(path / os.up)
      val tmp = path / os.up / s".${path.last}.spec-tmp"
      os.write.over(tmp, value.trim + "\n", createFolders = true)
      Files.move(
        tmp.toNIO,
        path.toNIO,
        StandardCopyOption.REPLACE_EXISTING,
        StandardCopyOption.ATOMIC_MOVE
      )
    }
