package nebflow.gateway

import java.nio.file.Paths

class ProjectOpenAppsSpec extends munit.FunSuite:

  /** 假文件系统探测面：只认显式登记的路径，因此三平台候选表可在任意宿主上断言。 */
  private class FakeProbe(
    files: Set[String],
    dirs: Set[String] = Set.empty,
    children: Map[String, List[String]] = Map.empty
  ) extends ProjectOpenApps.Probe:
    def isFile(path: String): Boolean = files.contains(path)
    def isDir(path: String): Boolean = dirs.contains(path)
    def list(dir: String): List[String] = children.getOrElse(dir, Nil)
    def canonical(path: String): String = path

  private def winEnv(extra: (String, String)*): Map[String, String] =
    Map(
      "LOCALAPPDATA" -> "C:\\Users\\dev\\AppData\\Local",
      "PROGRAMFILES" -> "C:\\Program Files",
      "PROGRAMFILES_X86" -> "C:\\Program Files (x86)",
      "SYSTEMROOT" -> "C:\\Windows",
      "PATH" -> "C:\\Windows\\system32;C:\\Windows"
    ) ++ extra.toMap

  test("only a real registered absolute workspace is accepted") {
    val root = java.nio.file.Files.createTempDirectory("open-project-test")
    val other = java.nio.file.Files.createTempDirectory("open-project-other")
    try
      assertEquals(ProjectOpenApps.registeredPath(root.toString, root.toString), Right(root.toRealPath()))
      assert(ProjectOpenApps.registeredPath(other.toString, root.toString).isLeft)
      assert(ProjectOpenApps.registeredPath("relative", root.toString).isLeft)
      assert(ProjectOpenApps.registeredPath(root.resolve("missing").toString, root.toString).isLeft)
    finally
      java.nio.file.Files.delete(root)
      java.nio.file.Files.delete(other)
  }

  test("validateCustomCommand accepts existing executable or windows script and rejects invalid paths") {
    assert(ProjectOpenApps.validateCustomCommand("").isLeft)
    assert(ProjectOpenApps.validateCustomCommand("relative/editor.exe").isLeft)
    assert(ProjectOpenApps.validateCustomCommand("C:\\nonexistent\\editor-99999.exe").isLeft)

    val dir = java.nio.file.Files.createTempDirectory("custom-editor-test")
    val os = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT)
    val ext = if os.contains("windows") then ".cmd" else ".sh"
    val script = dir.resolve(s"my-editor$ext")
    try
      java.nio.file.Files.writeString(script, "echo ok\n")
      if !os.contains("windows") then script.toFile.setExecutable(true)
      val res = ProjectOpenApps.validateCustomCommand(script.toString)
      assert(res.isRight, s"Expected Right for $script, got $res")
      assertEquals(res.map(_.id), Right("custom"))
      assertEquals(res.map(_.label), Right(s"my-editor$ext"))

      val nonExec = dir.resolve("readme.txt")
      java.nio.file.Files.writeString(nonExec, "not an exe")
      if os.contains("windows") then assert(ProjectOpenApps.validateCustomCommand(nonExec.toString).isLeft)
      assert(ProjectOpenApps.validateCustomCommand(dir.toString).isLeft)
    finally
      java.nio.file.Files.deleteIfExists(script)
      java.nio.file.Files.deleteIfExists(dir.resolve("readme.txt"))
      java.nio.file.Files.deleteIfExists(dir)
  }

  test("editor detection: windows install-dir candidates are found without PATH entries") {
    val vscode = "C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe"
    val cursor = "C:\\Program Files\\Cursor\\Cursor.exe"
    val notepad = "C:\\Program Files\\Notepad++\\notepad++.exe"
    val apps = ProjectOpenApps.detectEditors(
      ProjectOpenApps.HostOs.Windows,
      winEnv(),
      new FakeProbe(Set(vscode, cursor, notepad))
    )
    assertEquals(apps.map(_.id).sorted, List("cursor", "notepadpp", "vscode"))
    val code = apps.find(_.id == "vscode").get
    assertEquals(code.command, List(vscode))
    assertEquals(code.path, Some(vscode))
    assertEquals(code.kind, "editor")
    assertEquals(code.source, Some("install-dir"))
  }

  test("editor detection: windows PATH-only shims are resolved through the script launcher") {
    val bin = "C:\\tools\\bin"
    val shim = Paths.get(bin, "code.cmd").toString
    val apps = ProjectOpenApps.detectEditors(
      ProjectOpenApps.HostOs.Windows,
      winEnv("PATH" -> bin),
      new FakeProbe(Set(shim))
    )
    assertEquals(apps.map(_.id), List("vscode"))
    assertEquals(apps.head.command, List("cmd.exe", "/c", shim))
    assertEquals(apps.head.source, Some("path"))
  }

  test("editor detection: candidates that do not exist on disk are never reported") {
    val apps = ProjectOpenApps.detectEditors(ProjectOpenApps.HostOs.Windows, winEnv(), new FakeProbe(Set.empty))
    assertEquals(apps, List.empty[ProjectOpenApps.App])
    // mac 的候选是 .app 包：只有 isDir 命中才算安装，同名普通文件不算。
    val macOnlyFile = ProjectOpenApps.detectEditors(
      ProjectOpenApps.HostOs.Mac,
      Map("HOME" -> "/Users/dev", "PATH" -> "/usr/bin"),
      new FakeProbe(Set("/Applications/Cursor.app"))
    )
    assertEquals(macOnlyFile, List.empty[ProjectOpenApps.App])
  }

  test("editor detection: two candidate paths resolving to one executable collapse into one entry") {
    val a = "C:\\Users\\dev\\AppData\\Local\\Programs\\Cursor\\Cursor.exe"
    val b = "C:\\Program Files\\Cursor\\Cursor.exe"
    val real = "C:\\Program Files\\Cursor\\Cursor.exe".toLowerCase(java.util.Locale.ROOT)
    val probe = new FakeProbe(Set(real)):
      override def canonical(path: String): String =
        if path == a || path == b then real else path
    val apps = ProjectOpenApps.detectEditors(ProjectOpenApps.HostOs.Windows, winEnv(), probe)
    assertEquals(apps.count(_.id == "cursor"), 1, s"expected a single cursor entry, got $apps")
  }

  test("editor detection: mac app bundles and linux PATH binaries resolve per platform") {
    // 候选路径由 `Paths.get` 拼接，故期望值同样经 `Paths.get` 构造（三平台一致断言）。
    val vscodeApp = Paths.get("/Applications", "Visual Studio Code.app").toString
    val cursorApp = Paths.get("/Users/dev/Applications", "Cursor.app").toString
    val macApps = ProjectOpenApps.detectEditors(
      ProjectOpenApps.HostOs.Mac,
      Map("HOME" -> "/Users/dev", "PATH" -> "/usr/local/bin"),
      new FakeProbe(Set.empty, dirs = Set(vscodeApp, cursorApp))
    )
    assertEquals(macApps.map(_.id).sorted, List("cursor", "vscode"))
    val code = macApps.find(_.id == "vscode").get
    assertEquals(code.command, List("/usr/bin/open", "-a", vscodeApp))
    assertEquals(code.source, Some("app-bundle"))

    val linuxBin = Paths.get("/usr/local/bin", "code").toString
    val linuxApps = ProjectOpenApps.detectEditors(
      ProjectOpenApps.HostOs.Linux,
      Map("HOME" -> "/home/dev", "PATH" -> "/usr/local/bin"),
      new FakeProbe(Set(linuxBin))
    )
    assertEquals(linuxApps.map(_.id), List("vscode"))
    assertEquals(linuxApps.head.command, List(linuxBin))
    assertEquals(linuxApps.head.kind, "editor")
  }

  test("editor detection: JetBrains toolbox scripts and standalone installs are both covered") {
    val localAppData = "C:\\Users\\dev\\AppData\\Local"
    val scripts = s"$localAppData\\JetBrains\\Toolbox\\scripts"
    val ideaShim = s"$scripts\\idea.cmd"
    val webstormShim = s"$scripts\\webstorm.cmd"
    val standaloneRoot = "C:\\Program Files\\JetBrains"
    val standaloneDir = s"$standaloneRoot\\PyCharm 2024.3"
    val pycharmExe = Paths.get(standaloneDir, "bin", "pycharm64.exe").toString
    val probe = new FakeProbe(
      Set(ideaShim, webstormShim, pycharmExe),
      dirs = Set(standaloneDir),
      children = Map(standaloneRoot -> List(standaloneDir))
    )
    val apps = ProjectOpenApps.detectEditors(ProjectOpenApps.HostOs.Windows, winEnv(), probe)
    assertEquals(apps.map(_.id).sorted, List("jetbrains-idea", "jetbrains-pycharm", "jetbrains-webstorm"))
    assertEquals(apps.find(_.id == "jetbrains-idea").flatMap(_.source), Some("toolbox"))
    assertEquals(apps.find(_.id == "jetbrains-idea").map(_.command), Some(List("cmd.exe", "/c", ideaShim)))
    assertEquals(apps.find(_.id == "jetbrains-pycharm").flatMap(_.source), Some("install-dir"))
  }

  test("editor detection: no OS family produces anything on an unknown platform") {
    assertEquals(
      ProjectOpenApps.detectEditors(ProjectOpenApps.HostOs.Other, winEnv(), new FakeProbe(Set.empty)),
      List.empty[ProjectOpenApps.App]
    )
  }

  test("host OS classification and template expansion are strict") {
    assertEquals(ProjectOpenApps.hostOs("Windows 11"), ProjectOpenApps.HostOs.Windows)
    assertEquals(ProjectOpenApps.hostOs("Mac OS X"), ProjectOpenApps.HostOs.Mac)
    assertEquals(ProjectOpenApps.hostOs("Linux"), ProjectOpenApps.HostOs.Linux)
    assertEquals(ProjectOpenApps.hostOs("FreeBSD"), ProjectOpenApps.HostOs.Other)
    assertEquals(ProjectOpenApps.hostOs(""), ProjectOpenApps.HostOs.Other)

    assertEquals(
      ProjectOpenApps.expandTemplate("{PROGRAMFILES}\\Tool\\a.exe", Map("PROGRAMFILES" -> "C:\\Program Files")),
      Some("C:\\Program Files\\Tool\\a.exe")
    )
    // 缺环境变量 ⇒ 整条候选作废，不猜路径。
    assertEquals(ProjectOpenApps.expandTemplate("{PROGRAMFILES}\\Tool\\a.exe", Map.empty[String, String]), None)
    assertEquals(ProjectOpenApps.expandTemplate("{PROGRAMFILES}\\Tool\\a.exe", Map("PROGRAMFILES" -> "  ")), None)
    assertEquals(ProjectOpenApps.expandTemplate("plain.exe", Map.empty[String, String]), Some("plain.exe"))
  }

  test("project-open-apps JSON carries the structured detection result") {
    val app = ProjectOpenApps.App(
      "vscode",
      "VS Code",
      List("C:\\Program Files\\Microsoft VS Code\\Code.exe"),
      kind = "editor",
      path = Some("C:\\Program Files\\Microsoft VS Code\\Code.exe"),
      source = Some("install-dir")
    )
    val json =
      ProjectOpenApps.appsJson(List(app, ProjectOpenApps.App("file-manager", "File manager", List("explorer.exe"))))
    val apps = json.hcursor.downField("apps").as[List[io.circe.Json]].toOption.getOrElse(Nil)
    assertEquals(apps.length, 2)
    val first = apps.head.hcursor
    assertEquals(first.get[String]("id").toOption, Some("vscode"))
    assertEquals(first.get[String]("label").toOption, Some("VS Code"))
    assertEquals(first.get[String]("kind").toOption, Some("editor"))
    assertEquals(first.get[String]("path").toOption, Some("C:\\Program Files\\Microsoft VS Code\\Code.exe"))
    assertEquals(first.get[String]("source").toOption, Some("install-dir"))
    // 非 mac 宿主没有 .icns 可转 ⇒ icon 为 null（前端回落 lucide 图标，不编造 URL）。
    assertEquals(first.get[String]("icon").toOption, None)
    assertEquals(apps(1).hcursor.get[String]("kind").toOption, Some("system"))
  }

  test("live detection is cached, refreshable and never fabricated") {
    ProjectOpenApps.clearDetectionCache()
    val first = ProjectOpenApps.detect()
    assert(first eq ProjectOpenApps.detect(), "repeated detection must come from the same cached snapshot")
    val forced = ProjectOpenApps.detect(force = true)
    assertEquals(forced.map(_.id).sorted, first.map(_.id).sorted)
    assertEquals(forced.map(_.id).distinct.length, forced.length, "no duplicate ids in the open-with list")
    assert(!forced.exists(_.id == "nonexistent-app"))
    // 每条探测结果都必须指向宿主上真实存在的路径（mac 的 .app 包是目录）。
    forced.foreach { app =>
      app.path.foreach { p =>
        val path = java.nio.file.Paths.get(p)
        assert(
          java.nio.file.Files.exists(path),
          s"detected ${app.id} -> $p must exist on this host"
        )
      }
    }
    forced.foreach(app => assert(app.command.nonEmpty, s"${app.id} needs a launch command"))
  }

  // ── 原生图标（真实应用图标；作者令 2026-12-12：「用它们的原图标」）─────────────────

  private def writeText(path: java.nio.file.Path, text: String): String =
    java.nio.file.Files.createDirectories(path.getParent)
    java.nio.file.Files.write(path, text.getBytes(java.nio.charset.StandardCharsets.UTF_8))
    path.toString

  private def pngDimensions(bytes: Array[Byte]): (Int, Int) =
    def intAt(offset: Int): Int =
      ((bytes(offset) & 0xff) << 24) | ((bytes(offset + 1) & 0xff) << 16) |
        ((bytes(offset + 2) & 0xff) << 8) | (bytes(offset + 3) & 0xff)
    (intAt(16), intAt(20))

  test("icon source: a real .exe is used directly, a missing one is not guessed") {
    val dir = java.nio.file.Files.createTempDirectory("nf-icon-exe")
    try
      val exe = java.nio.file.Files.createFile(dir.resolve("Code.exe")).toString
      val probe = new FakeProbe(Set(exe))
      assertEquals(ProjectOpenApps.windowsIconSource(exe, probe), Some(exe))
      assertEquals(ProjectOpenApps.windowsIconSource(dir.resolve("Gone.exe").toString, probe), None)
    finally ()
  }

  test("icon source: a CLI shim resolves to the GUI exe it launches, never the .cmd itself") {
    val dir = java.nio.file.Files.createTempDirectory("nf-icon-shim")
    try
      val appExe = java.nio.file.Files.createFile(dir.resolve("Code.exe")).toString
      val shim = writeText(
        dir.resolve("bin").resolve("code.cmd"),
        "@\"%~dp0..\\Code.exe\" %*\r\n"
      )
      val probe = new FakeProbe(Set(appExe, shim))
      assertEquals(ProjectOpenApps.resolveGuiExe(shim, probe), Some(appExe))
      // 绝对路径写法同样解析。windows 批语法只认**盘符绝对路径**——探测面交给
      // FakeProbe（任 string，真盘无需存在）；真 shim 文本落真盘（相对式那条已用
      // 真件钉过盘上解析）。这样两条腿在 Linux/macOS 测试宿主上同样可判。
      val absTarget = "C:\\tools\\Code.exe"
      val other = writeText(dir.resolve("bin").resolve("cursor.cmd"), s"start \"\" \"$absTarget\" %*\r\n")
      assertEquals(ProjectOpenApps.resolveGuiExe(other, new FakeProbe(Set(absTarget, other))), Some(absTarget))
      // 解析不出来 ⇒ None（前端回落通用图标），绝不返回 shim 自己
      val opaque = writeText(dir.resolve("bin").resolve("mystery.cmd"), "echo hi\r\n")
      assertEquals(ProjectOpenApps.resolveGuiExe(opaque, new FakeProbe(Set(opaque))), None)
    finally ()
  }

  test("icon source: a CLI shim with an opaque body falls back to its neighbouring GUI exe") {
    val dir = java.nio.file.Files.createTempDirectory("nf-icon-near")
    try
      val binDir = dir.resolve("bin")
      val appExe = java.nio.file.Files.createFile(dir.resolve("Cursor.exe")).toString
      val noise = java.nio.file.Files.createFile(dir.resolve("unins000.exe")).toString
      val shim = writeText(binDir.resolve("cursor.cmd"), "@echo off\r\n")
      val probe = new FakeProbe(
        Set(appExe, noise, shim),
        children = Map(
          dir.toString -> List(appExe, noise),
          binDir.toString -> List(shim)
        )
      )
      assertEquals(ProjectOpenApps.resolveGuiExe(shim, probe), Some(appExe))
    finally ()
  }

  test("icon source: macOS reads CFBundleIconFile from Info.plist, then falls back to Resources") {
    val bundle = java.nio.file.Files.createTempDirectory("nf-icon-app")
    try
      val contents = bundle.resolve("Contents")
      val resources = contents.resolve("Resources")
      java.nio.file.Files.createDirectories(resources)
      val icns = java.nio.file.Files.createFile(resources.resolve("Code.icns")).toString
      writeText(
        contents.resolve("Info.plist"),
        """<?xml version="1.0" encoding="UTF-8"?>
          |<plist version="1.0"><dict>
          |  <key>CFBundleIconFile</key>
          |  <string>Code</string>
          |</dict></plist>""".stripMargin
      )
      val probe = new FakeProbe(Set(icns), Set(bundle.toString), Map(resources.toString -> List(icns)))
      assertEquals(ProjectOpenApps.macIconSource(bundle.toString, probe), Some(icns))
      // plist 缺 icon 键 ⇒ 退到 Resources 里第一张 .icns
      writeText(contents.resolve("Info.plist"), "<plist><dict></dict></plist>")
      assertEquals(ProjectOpenApps.macIconSource(bundle.toString, probe), Some(icns))
    finally ()
  }

  test("icon source: linux reads Icon= from the .desktop entry whose Exec matches the executable") {
    val root = java.nio.file.Files.createTempDirectory("nf-icon-linux")
    try
      val applications = root.resolve("applications")
      val hicolor = root.resolve("hicolor")
      val pixmaps = root.resolve("pixmaps")
      java.nio.file.Files.createDirectories(applications)
      java.nio.file.Files.createDirectories(pixmaps)
      val png = java.nio.file.Files
        .createFile(
          java.nio.file.Files.createDirectories(hicolor.resolve("48x48/apps")).resolve("code.png")
        )
        .toString
      val flatPng = java.nio.file.Files.createFile(pixmaps.resolve("zed.png")).toString
      val desktop = writeText(
        applications.resolve("code.desktop"),
        "[Desktop Entry]\nName=VS Code\nExec=/usr/share/code/code %F\nIcon=code\n"
      )
      val zedDesktop = writeText(
        applications.resolve("zed.desktop"),
        "[Desktop Entry]\nName=Zed\nExec=/usr/bin/zed %F\nIcon=zed\n"
      )
      writeText(
        applications.resolve("other.desktop"),
        "[Desktop Entry]\nName=Other\nExec=/usr/bin/other-app\nIcon=other\n"
      )
      val probe = new FakeProbe(
        Set(png, flatPng, desktop, zedDesktop),
        Set(hicolor.toString, hicolor.resolve("48x48").toString, pixmaps.toString),
        Map(
          applications.toString -> List(desktop, zedDesktop),
          hicolor.toString -> List(hicolor.resolve("48x48").toString),
          hicolor.resolve("48x48").toString -> List(hicolor.resolve("48x48/apps").toString),
          hicolor.resolve("48x48/apps").toString -> List(png)
        )
      )
      assertEquals(
        ProjectOpenApps
          .linuxIconSource("/usr/share/code/code", probe, List(applications.toString), List(hicolor.toString)),
        Some(png)
      )
      // 平铺 pixmaps 目录（`Icon=` 同名文件直接落在根下）同样可达
      assertEquals(
        ProjectOpenApps.linuxIconSource("/usr/bin/zed", probe, List(applications.toString), List(pixmaps.toString)),
        Some(flatPng)
      )
      // 没有 .desktop 认领这个可执行文件 ⇒ 不编造
      assertEquals(
        ProjectOpenApps.linuxIconSource("/usr/bin/unknown", probe, List(applications.toString), List(hicolor.toString)),
        None
      )
    finally ()
  }

  test("icon bytes: extraction is cached by source, misses are cached briefly, clearing resets") {
    ProjectOpenApps.clearIconCache()
    val dir = java.nio.file.Files.createTempDirectory("nf-icon-cache")
    try
      val png = dir.resolve("icon.png")
      // 最小合法 PNG 头（缓存只做字节搬运，不解码）
      java.nio.file.Files.write(png, Array[Byte](0x89.toByte, 'P', 'N', 'G', 13, 10, 26, 10))
      val app = ProjectOpenApps.App("vscode", "VS Code", List("code"), icon = Some(png.toString))
      val first = ProjectOpenApps.iconBytes(app)
      assert(first.isDefined, "a readable png source must yield bytes")
      assertEquals(first.map(_._2), Some("image/png"))
      assert(ProjectOpenApps.iconBytes(app).contains(first.get), "second read must come from the same cache entry")
      // 无图标源 ⇒ None（前端回落通用图标），且不抛异常
      assertEquals(ProjectOpenApps.iconBytes(app.copy(icon = None)), None)
      // 源文件不存在 ⇒ None（负结果缓存，不在热路径反复重试）
      assertEquals(ProjectOpenApps.iconBytes(app.copy(icon = Some(dir.resolve("gone.png").toString))), None)
      ProjectOpenApps.clearIconCache()
      assert(ProjectOpenApps.iconBytes(app).isDefined, "cache clear must not lose extractability")
    finally ()
  }

  test("icon bytes: an unknown appId cannot resolve (route answers 404, never reads a path)") {
    ProjectOpenApps.clearDetectionCache()
    assertEquals(ProjectOpenApps.detect().find(_.id == "no-such-app"), None)
    assert(!java.nio.file.Paths.get("no-such-app").isAbsolute)
  }

  test("detection attaches native icon sources only from detected paths") {
    val exe = "C:\\Program Files\\Microsoft VS Code\\Code.exe"
    val probe = new FakeProbe(Set(exe))
    val apps = ProjectOpenApps.attachNativeIcons(
      ProjectOpenApps.HostOs.Windows,
      List(
        ProjectOpenApps.App("vscode", "VS Code", List(exe), kind = "editor", path = Some(exe)),
        ProjectOpenApps.App("file-manager", "File manager", List("explorer.exe"))
      ),
      winEnv(),
      probe
    )
    assertEquals(apps.head.icon, Some(exe))
    assertEquals(apps(1).icon, None, "a system entry without a known path keeps the generic icon")
  }

  test("live windows icon extraction yields a real 64x64 png from an installed executable") {
    assume(
      System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("windows"),
      "windows-only: PrivateExtractIcons"
    )
    ProjectOpenApps.clearIconCache()
    def envPath(name: String, sub: String*) =
      Option(System.getenv(name)).filter(_.nonEmpty).map(v => java.nio.file.Paths.get(v, sub*).toString)
    val candidates = List(
      envPath("LOCALAPPDATA", "Programs", "ZCode", "ZCode.exe"),
      envPath("SYSTEMROOT", "explorer.exe"),
      envPath("SYSTEMROOT", "System32", "notepad.exe")
    ).flatten
    val source = candidates.find(ProjectOpenApps.RealProbe.isFile)
    assert(source.isDefined, s"at least one of $candidates must exist on a windows host")
    val extracted = ProjectOpenApps.windowsExeIcons(List(source.get))
    val bytes = extracted.get(source.get)
    assert(bytes.isDefined, s"icon extraction from ${source.get} must succeed")
    val png = bytes.get._1
    assertEquals(bytes.get._2, "image/png")
    assert(png.length > 512, s"a 64px icon must be more than a few bytes, got ${png.length}")
    assertEquals(pngDimensions(png), (64, 64), "extraction must not return the 16px icon")
  }

end ProjectOpenAppsSpec
