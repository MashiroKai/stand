package nebflow.core

import munit.FunSuite
import nebflow.core.root.{AccountRoot, ActiveAccount}

import java.io.File

class AutoStartServiceSpec extends FunSuite:

  test("isBundledApp detects jpackage app-bundle jar layout") {
    assert(AutoStartService.isBundledApp("/Applications/Nebflow.app/Contents/app/Nebflow.jar"))
    assert(AutoStartService.isBundledApp("/Users/x/Applications/Nebflow.app/Contents/app/Nebflow.jar"))
    assert(!AutoStartService.isBundledApp("/opt/nebflow/Nebflow.jar"))
    assert(!AutoStartService.isBundledApp("~/Downloads/nebflow.jar"))
  }

  test("bundleExecutable derives Contents/MacOS path from .app root") {
    assertEquals(
      AutoStartService.bundleExecutable("/Applications/Nebflow.app/Contents/app/Nebflow.jar"),
      Some("/Applications/Nebflow.app/Contents/MacOS/Nebflow")
    )
    assertEquals(
      AutoStartService.bundleExecutable("/Users/x/Apps/My Flow.app/Contents/app/My Flow.jar"),
      Some("/Users/x/Apps/My Flow.app/Contents/MacOS/My Flow")
    )
    assertEquals(AutoStartService.bundleExecutable("/opt/nebflow/Nebflow.jar"), None)
  }

  test("programArguments uses bundle executable without java -jar wrapper for bundled apps") {
    val args = AutoStartService.programArguments("/usr/bin/java", "/Applications/Nebflow.app/Contents/app/Nebflow.jar")
    assertEquals(args, List("/Applications/Nebflow.app/Contents/MacOS/Nebflow", "start", "--no-browser"))
  }

  test("programArguments keeps classic java -jar template for plain jar form") {
    val args = AutoStartService.programArguments("/usr/bin/java", "/opt/nebflow/Nebflow.jar")
    assertEquals(
      args,
      List(
        "/usr/bin/java",
        "--add-opens",
        "java.base/java.lang=ALL-UNNAMED",
        "-jar",
        "/opt/nebflow/Nebflow.jar",
        "start",
        "--no-browser"
      )
    )
  }

  test("renderPlist embeds label, all program arguments and paths") {
    val args = List("/usr/bin/java", "-jar", "/opt/neb flow/Nebflow.jar")
    val plist = AutoStartService.renderPlist("com.nebflow.gateway", args, "/tmp/auto.log", "/Users/x")
    assert(plist.contains("<string>com.nebflow.gateway</string>"))
    assert(plist.contains("<string>/usr/bin/java</string>"))
    // path with a space is embedded verbatim inside one <string> element
    assert(plist.contains("<string>/opt/neb flow/Nebflow.jar</string>"))
    assert(plist.contains("<string>/tmp/auto.log</string>"))
    assert(plist.contains("<string>/Users/x</string>"))
    assert(plist.contains("<key>RunAtLoad</key>"))
  }

  test("renderPlist escapes XML special characters") {
    val plist = AutoStartService.renderPlist("a&b<c>", List("\"quoted\""), "/tmp/x", "/tmp")
    assert(plist.contains("<string>a&amp;b&lt;c&gt;</string>"))
    assert(plist.contains("<string>&quot;quoted&quot;</string>"))
  }

  test("renderDesktopEntry quotes java and jar paths in Exec") {
    val entry = AutoStartService.renderDesktopEntry("/usr/bin/java", "/opt/neb flow/Nebflow.jar")
    assert(
      entry.contains(
        "Exec='/usr/bin/java' --add-opens java.base/java.lang=ALL-UNNAMED -jar '/opt/neb flow/Nebflow.jar' start --no-browser"
      )
    )
    assert(entry.contains("X-GNOME-Autostart-enabled=true"))
  }

  // ── 打包态判定（重启窗热修批 2026-10-18：jar 名品牌派生）─────────────

  test("isDistributionJar accepts current-brand and legacy spellings, rejects foreign jars") {
    // 现行品牌产物（stand-assembly-<v>.jar）——热修前 contains("nebflow") 恒 miss
    assert(AutoStartService.isDistributionJar("/opt/stand/stand-assembly-2026.9.20.jar"))
    assert(AutoStartService.isDistributionJar("/opt/stand/STAND-ASSEMBLY-2026.9.20.JAR")) // case-insensitive
    // 上一代拼写的存量 checkout 仍然合法（installer dual-glob 同判据）
    assert(AutoStartService.isDistributionJar("/opt/nebflow/nebflow-assembly-1.4.1.jar"))
    // jpackage app bundle 内的 jar 恒可（布局判据，与名字无关）
    assert(AutoStartService.isDistributionJar("/Applications/stand.app/Contents/app/stand.jar"))
    // 非 distribution jar（sbt run 的 scala-library 等）必须被滤掉
    assert(!AutoStartService.isDistributionJar("/repo/target/scala-3.5.2/scala-library.jar"))
    assert(!AutoStartService.isDistributionJar("/tmp/random-thing.jar"))
  }

  test("RestartHelper.resolveJarPathFrom prefers the brand jar over a generic classpath jar") {
    // 现行品牌 fat jar 在场 ⇒ 选它（而非首个 .jar）
    assertEquals(
      RestartHelper.resolveJarPathFrom(
        s"/repo/lib/scala-library.jar${File.pathSeparator}/opt/stand/stand-assembly-2026.9.20.jar"
      ),
      Some("/opt/stand/stand-assembly-2026.9.20.jar")
    )
    // legacy 拼写同样被识别（双读）
    assertEquals(
      RestartHelper.resolveJarPathFrom(
        s"/repo/lib/scala-library.jar${File.pathSeparator}/opt/nebflow/nebflow-assembly-1.4.1.jar"
      ),
      Some("/opt/nebflow/nebflow-assembly-1.4.1.jar")
    )
    // 无品牌 jar ⇒ generic 回落（首个 .jar）——resolveRunJar 的过滤层兜底
    assertEquals(
      RestartHelper.resolveJarPathFrom("/repo/lib/scala-library.jar"),
      Some("/repo/lib/scala-library.jar")
    )
    // 空 classpath ⇒ None
    assertEquals(RestartHelper.resolveJarPathFrom(""), None)
  }

  test("boot 对账改写权闸门 ownsRegistration: 同实例（home 大小写/尾杠不敏感 + port 相等）才归属") {
    import AutoStartService.{ownsRegistration, sameHome}
    // 同实例：launcher 形态登记的 --home/--port 与本进程身份一致（大小写、尾杠不敏感）
    val isWin = scala.util.Properties.isWin
    val p1 = if isWin then "D:\\Stand-Tmp\\guard-iso-home" else "/stand-tmp/guard-iso-home"
    val p2 = if isWin then "D:/stand-tmp/stand-guard-iso-home" else "/stand-tmp/stand-guard-iso-home"
    val p3 = if isWin then "D:\\stand-tmp\\guard-iso-home\\" else "/stand-tmp/guard-iso-home/"
    val p4 = if isWin then "D:\\stand-tmp\\guard-iso-home" else "/stand-tmp/guard-iso-home"
    val hPath = if isWin then "C:\\h" else "/h"
    assert(
      ownsRegistration(
        Some(p1),
        Some(39152),
        Some(os.Path(p2)),
        Some(39152)
      ) == false
    ) // 段名不同不是同一目录：只有大小写/尾杠差才算同 home
    assert(
      ownsRegistration(
        Some(p3),
        Some(39152),
        Some(os.Path(p4)),
        Some(39152)
      )
    )
    assert(sameHome("C:\\Users\\A\\.stand\\", "c:\\users\\a\\.stand"))
    assert(!sameHome("C:\\Users\\A\\.stand", "C:\\Users\\A\\other"))
    // 端口不同 = 不同实例（同机器多实例场景）
    assert(!ownsRegistration(Some(hPath), Some(6138), Some(os.Path(hPath)), Some(39152)))
    // 解析不出 home/port（老形态/外形登记）⇒ 无法证明归属 ⇒ 不改写
    assert(!ownsRegistration(None, Some(6138), Some(os.Path(hPath)), Some(6138)))
    assert(!ownsRegistration(Some(hPath), None, Some(os.Path(hPath)), Some(6138)))
    // 本进程身份残缺（隔离实例拿不到合法口）⇒ 不改写
    assert(!ownsRegistration(Some(hPath), Some(6138), Some(os.Path(hPath)), None))
  }

  // ── B3 自启分槽（多租户阶段 1 项 5）────────────────────────────────────

  /** 根纪律：临时根 + 结束复原（BearerRootBindingSpec 同一纪律；串行保证）。 */
  private def withPinnedRoot(f: os.Path => Unit): Unit =
    val root = os.Path(java.nio.file.Files.createTempDirectory("b3-autostart-spec").toRealPath().toString, os.pwd)
    val previous = nebflow.shared.PathUtil.dataRoot
    try
      nebflow.shared.PathUtil.setDataRoot(root)
      f(root)
    finally
      nebflow.shared.PathUtil.setDataRoot(previous)
      try os.remove.all(root)
      catch case _: Throwable => ()
    end try
  end withPinnedRoot

  test("B3 槽名矩阵：活跃租户（None）= 基础名；额外租户 = 按账号目录名加后缀"):
    val brand = nebflow.shared.Branding.lowerName
    val brandCap = brand.headOption.map(_.toUpper).getOrElse('S').toString + brand.drop(1)
    // 活跃租户 / 平铺档：基础名（存量零迁移）
    assertEquals(RestartHelper.launchAgentLabelFor(None), s"com.$brand.gateway")
    assertEquals(RestartHelper.winTaskNameFor(None), s"${brandCap}AutoStart")
    assertEquals(RestartHelper.linuxDesktopNameFor(None), s"$brand.desktop")
    // 额外租户：计划口径 mac `com.<brand>.gateway.<dir>` / win `<BrandCap>AutoStart-<dir>` / linux `<brand>-<dir>.desktop`
    assertEquals(RestartHelper.launchAgentLabelFor(Some("tenant-b")), s"com.$brand.gateway.tenant-b")
    assertEquals(RestartHelper.winTaskNameFor(Some("tenant-b")), s"${brandCap}AutoStart-tenant-b")
    assertEquals(RestartHelper.linuxDesktopNameFor(Some("tenant-b")), s"$brand-tenant-b.desktop")

  test("B3 ownSlotDir：活跃指针目标 = None（基础槽）；他号/无指针账号根 = Some(目录名)；平铺档 = None"):
    withPinnedRoot { root =>
      // 平铺档：基础槽
      assertEquals(AutoStartService.ownSlotDir, None, "flat tier keeps the base slot")
      // 账号档 + 活跃指针指向本根 ⇒ 活跃租户，基础槽
      os.makeDir.all(root / "accounts" / "acct-a")
      nebflow.shared.PathUtil.setMachineRootAndAccount(root, root / "accounts" / "acct-a", "acct-a")
      AccountRoot.writePointer(root, ActiveAccount("acct-a", "a@example.com", "2026-12-23T20:25:00"))
      assertEquals(AutoStartService.ownSlotDir, None, "the pointer's own account keeps the base slot")
      // 活跃指针指向**另一**账号 ⇒ 本根是额外租户，槽名带目录名后缀
      os.makeDir.all(root / "accounts" / "acct-b")
      AccountRoot.writePointer(root, ActiveAccount("acct-b", "b@example.com", "2026-12-23T20:25:00"))
      assertEquals(AutoStartService.ownSlotDir, Some("acct-a"), "a non-active account root gets a suffixed slot")
      // 指针缺席（parallel tenant 常态）⇒ 仍判额外租户
      os.remove(root / AccountRoot.PointerFileName)
      assertEquals(AutoStartService.ownSlotDir, Some("acct-a"), "no pointer ⇒ non-active account root stays suffixed")
    }

  test("B3 programArguments 携带自启钉根与端口（账号档 = 账号根进 --home）"):
    val home = os.Path("/tmp/acct-root", os.pwd)
    val args =
      AutoStartService.programArguments("/usr/bin/java", "/opt/stand/stand-assembly-1.0.jar", Some(home), Some(6141))
    val joined = args.mkString(" ")
    assert(joined.contains("--home"), s"args must carry --home: $joined")
    assert(joined.contains(home.toString), s"args must carry the effective root: $joined")
    assert(joined.contains("--port 6141"), s"args must carry the resolved port: $joined")

  test("B3 任务 XML 红线：IgnoreNew 占位符在位、命令与参数逐字面保存"):
    val xml = AutoStartService.renderWindowsTaskXml("C:\\Program Files\\java.exe", "start --no-browser --port 6141")
    assert(xml.contains("<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>"), "IgnoreNew stays")
    assert(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"), "battery gate stays open")
    assert(xml.contains("<Enabled>true</Enabled>"), "logon trigger enabled")
    assert(
      xml.contains("C:\\Program Files\\java.exe".replace("\\", "")) || xml.contains("java.exe"),
      "command embedded"
    )
    assert(xml.contains("--port 6141"), "arguments embedded verbatim")

end AutoStartServiceSpec
