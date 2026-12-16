package nebflow.cli

import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite

/**
 * 更新钩子配置解析（换包收回产品能力批 · 2026-12-16）spec：缺省值、脚本约定、
 * config json、环境变量、CLI 覆盖的优先级，以及 validate 的边界/存在性检查。
 */
class UpdateHooksSpec extends FunSuite:

  private def root(): os.Path = os.temp.dir(prefix = "update-hooks-spec-")

  private def json(s: String): Option[Json] = parse(s).toOption

  test("defaults: lag + lag-scorecard gate on, data precheck off with bounded defaults") {
    val h = UpdateHooks.resolve(root(), configJson = None, env = Map.empty, cli = Map.empty, isWindowsOs = true)
    assertEquals(h.preStopHook, None)
    assertEquals(h.postStartHook, None)
    assertEquals(h.requireHealthKeys, List("lag"))
    assertEquals(h.requireLogMarker, Some("lag-scorecard:"))
    // 大数据根实测 81.5s → 150s 余量偏紧，默认放宽到 240s（P2-8）
    assertEquals(h.logMarkerDeadlineSec, 240)
    assertEquals(h.dataPrecheck.enabled, false)
    assert(h.dataPrecheck.maxBytes > 0 && h.dataPrecheck.maxBytes <= DataPrecheckSettings.HardMaxBytes)
    assert(h.dataPrecheck.maxFiles >= 1 && h.dataPrecheck.maxFiles <= DataPrecheckSettings.HardMaxFiles)
  }

  test("script convention: <dataRoot>/hooks/update-pre-stop.{ps1,cmd,sh} auto-discovered as the lowest layer") {
    val r = root()
    val hooks = r / "hooks"
    os.makeDir.all(hooks)
    val prePs1 = hooks / "update-pre-stop.ps1"
    os.write.over(prePs1, "exit 0")
    val postCmd = hooks / "update-post-start.cmd"
    os.write.over(postCmd, "exit /b 0")
    val win = UpdateHooks.resolve(r, configJson = None, env = Map.empty, cli = Map.empty, isWindowsOs = true)
    assertEquals(win.preStopHook, Some(prePs1.toString))
    assertEquals(win.postStartHook, Some(postCmd.toString))
    // POSIX convention name is .sh
    val sh = hooks / "update-pre-stop.sh"
    os.write.over(sh, "exit 0")
    val posix = UpdateHooks.resolve(r, configJson = None, env = Map.empty, cli = Map.empty, isWindowsOs = false)
    assertEquals(posix.preStopHook, Some(sh.toString))
    assertEquals(posix.postStartHook, None)
  }

  test("config json update section is parsed (keys, marker, deadline, dataPrecheck object)") {
    val cfg = json(
      """{"update":{"preStopHook":"C:/hooks/pre.ps1","postStartHook":"C:/hooks/post.ps1",
        |"requireHealthKeys":["lag","fleet"],"requireLogMarker":"lag-scorecard:",
        |"logMarkerDeadlineSec":60,"dataPrecheck":{"enabled":true,"sourceDir":"C:/data-copy",
        |"maxBytes":1048576,"maxFiles":3}}}""".stripMargin
    )
    val h = UpdateHooks.resolve(root(), configJson = cfg, env = Map.empty, cli = Map.empty, isWindowsOs = true)
    assertEquals(h.preStopHook, Some("C:/hooks/pre.ps1"))
    assertEquals(h.postStartHook, Some("C:/hooks/post.ps1"))
    assertEquals(h.requireHealthKeys, List("lag", "fleet"))
    assertEquals(h.requireLogMarker, Some("lag-scorecard:"))
    assertEquals(h.logMarkerDeadlineSec, 60)
    assertEquals(h.dataPrecheck.enabled, true)
    assertEquals(h.dataPrecheck.sourceDir, Some("C:/data-copy"))
    assertEquals(h.dataPrecheck.maxBytes, 1048576L)
    assertEquals(h.dataPrecheck.maxFiles, 3)
    // empty array / empty string explicitly disable the assertions
    val off = json("""{"update":{"requireHealthKeys":[],"requireLogMarker":""}}""")
    val h2 = UpdateHooks.resolve(root(), configJson = off, env = Map.empty, cli = Map.empty, isWindowsOs = true)
    assertEquals(h2.requireHealthKeys, Nil)
    assertEquals(h2.requireLogMarker, None)
  }

  test("precedence: cli > env > config > convention") {
    val r = root()
    os.makeDir.all(r / "hooks")
    val conv = r / "hooks" / "update-pre-stop.ps1"
    os.write.over(conv, "exit 0")
    val cfg = json("""{"update":{"preStopHook":"C:/cfg/pre.ps1"}}""")
    val env = Map("STAND_UPDATE_PRE_STOP_HOOK" -> "C:/env/pre.ps1", "STAND_UPDATE_REQUIRE_HEALTH_KEYS" -> "lag")
    val h = UpdateHooks.resolve(
      r,
      configJson = cfg,
      env = env,
      cli = Map("pre-stop-hook" -> "C:/cli/pre.ps1"),
      isWindowsOs = true
    )
    assertEquals(h.preStopHook, Some("C:/cli/pre.ps1"))
    val h2 = UpdateHooks.resolve(r, configJson = cfg, env = env, cli = Map.empty, isWindowsOs = true)
    assertEquals(h2.preStopHook, Some("C:/env/pre.ps1"))
    val h3 = UpdateHooks.resolve(r, configJson = cfg, env = Map.empty, cli = Map.empty, isWindowsOs = true)
    assertEquals(h3.preStopHook, Some("C:/cfg/pre.ps1"))
    val h4 = UpdateHooks.resolve(r, configJson = None, env = Map.empty, cli = Map.empty, isWindowsOs = true)
    assertEquals(h4.preStopHook, Some(conv.toString))
  }

  test("env data-precheck knobs: enable, dir, size in MB/bytes, max files") {
    val env = Map(
      "STAND_UPDATE_DATA_PRECHECK" -> "1",
      "STAND_UPDATE_DATA_PRECHECK_DIR" -> "C:/copy",
      "STAND_UPDATE_DATA_PRECHECK_MAX_MB" -> "64",
      "STAND_UPDATE_DATA_PRECHECK_MAX_FILES" -> "4"
    )
    val h = UpdateHooks.resolve(root(), configJson = None, env = env, cli = Map.empty, isWindowsOs = true)
    assertEquals(h.dataPrecheck.enabled, true)
    assertEquals(h.dataPrecheck.sourceDir, Some("C:/copy"))
    assertEquals(h.dataPrecheck.maxBytes, 64L * 1024L * 1024L)
    assertEquals(h.dataPrecheck.maxFiles, 4)
    val disabled = UpdateHooks.resolve(
      root(),
      configJson = None,
      env = Map("STAND_UPDATE_DATA_PRECHECK" -> "0"),
      cli = Map.empty,
      isWindowsOs = true
    )
    assertEquals(disabled.dataPrecheck.enabled, false)
  }

  test("cli --data-precheck / --data-precheck-dir override") {
    val h = UpdateHooks.resolve(
      root(),
      configJson = None,
      env = Map.empty,
      cli = Map("data-precheck" -> "true", "data-precheck-dir" -> "D:/copy"),
      isWindowsOs = true
    )
    assertEquals(h.dataPrecheck.enabled, true)
    assertEquals(h.dataPrecheck.sourceDir, Some("D:/copy"))
  }

  test("validate accepts a complete config with existing hook scripts and copy dir") {
    val r = root()
    val pre = r / "pre.ps1"
    os.write.over(pre, "exit 0")
    val copyDir = r / "copy"
    os.makeDir.all(copyDir)
    val h = UpdateHooks(
      preStopHook = Some(pre.toString),
      postStartHook = Some(pre.toString),
      requireHealthKeys = List("lag"),
      requireLogMarker = Some("lag-scorecard:"),
      logMarkerDeadlineSec = 120,
      dataPrecheck = DataPrecheckSettings(enabled = true, sourceDir = Some(copyDir.toString))
    )
    assertEquals(h.validate, Right(()))
  }

  test("validate refuses missing hooks, unsafe literals, bad health keys, out-of-range bounds") {
    val r = root()
    val pre = r / "pre.ps1"
    os.write.over(pre, "exit 0")
    val missing = r / "missing.ps1"
    assert(UpdateHooks(preStopHook = Some(missing.toString)).validate.left.exists(_.contains("not found")))
    assert(UpdateHooks(preStopHook = Some("bad\nline")).validate.isLeft)
    assert(UpdateHooks(postStartHook = Some("bad\nline")).validate.isLeft)
    assert(UpdateHooks(requireLogMarker = Some("bad\nmarker")).validate.isLeft)
    assert(UpdateHooks(requireHealthKeys = List("lag", "bad key")).validate.isLeft)
    assert(UpdateHooks(logMarkerDeadlineSec = 0).validate.isLeft)
    assert(UpdateHooks(dataPrecheck = DataPrecheckSettings(enabled = true, maxFiles = 0)).validate.isLeft)
    assert(
      UpdateHooks(dataPrecheck =
        DataPrecheckSettings(enabled = true, maxBytes = DataPrecheckSettings.HardMaxBytes + 1)
      ).validate.isLeft
    )
    assert(
      UpdateHooks(dataPrecheck =
        DataPrecheckSettings(enabled = true, sourceDir = Some((r / "nope").toString))
      ).validate.isLeft
    )
  }

  test("P2-3: relative hook/sourceDir paths resolve against dataRoot (validate and resolveBase share the base)") {
    val r = root()
    val hooks = r / "hooks"
    os.makeDir.all(hooks)
    val hook = hooks / "pre-stop.sh"
    os.write.over(hook, "exit 0")
    val copyDir = r / "copy"
    os.makeDir.all(copyDir)
    val h = UpdateHooks(
      preStopHook = Some("hooks/pre-stop.sh"),
      postStartHook = Some("hooks/pre-stop.sh"),
      dataPrecheck = DataPrecheckSettings(enabled = true, sourceDir = Some("copy"))
    )
    // 旧行为以 os.pwd 为基准找不到；现统一 dataRoot 基准。
    assertEquals(h.validate(r), Right(()))
    val resolved = h.resolveBase(r)
    assertEquals(resolved.preStopHook, Some(hook.toString))
    assertEquals(resolved.postStartHook, Some(hook.toString))
    assertEquals(resolved.dataPrecheck.sourceDir, Some(copyDir.toString))
    assertEquals(resolved.validate(r), Right(()))
    // 相对路径在 dataRoot 下不存在 ⇒ 拒绝（不会误按 os.pwd 通过）
    assert(UpdateHooks(preStopHook = Some("hooks/missing.sh")).validate(r).isLeft)
  }

  test("P2-4: validate returns Left instead of throwing on paths with illegal characters") {
    val r = root()
    // NUL 在 Windows/POSIX 的 Paths.get 都是非法字符
    val badHook = UpdateHooks(preStopHook = Some("bad\u0000hook.ps1"))
    assert(badHook.validate(r).isLeft)
    val badDir = UpdateHooks(dataPrecheck = DataPrecheckSettings(enabled = true, sourceDir = Some("bad\u0000dir")))
    assert(badDir.validate(r).isLeft)
  }

end UpdateHooksSpec
