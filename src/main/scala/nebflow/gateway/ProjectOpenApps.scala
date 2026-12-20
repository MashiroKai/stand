package nebflow.gateway

import io.circe.Json
import io.circe.syntax.*

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, Paths}
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

import scala.jdk.CollectionConverters.*
import scala.util.Try

/** Host-local application discovery and shell-free project opening. */
private[gateway] object ProjectOpenApps:

  /**
   * `kind` 三值（下拉排序单源，见 [[orderApps]]）：
   *   · `file-manager` —— 宿主文件管理器。**恒在**（Windows explorer.exe / macOS open；
   *     Linux 探测常见文件管理器，找不到才空态），不参与任何探测失败连带。
   *   · `editor` —— 探测到的本机编辑器（自动探测 + 原生图标）。
   *   · `terminal` —— 可选入口（任务 #3884 裁定「终端可选」）。
   */
  final case class App(
    id: String,
    label: String,
    command: List[String],
    icon: Option[String] = None,
    kind: String = "editor",
    path: Option[String] = None,
    source: Option[String] = None
  )

  // 图标一律从**本机已安装的应用本身**提取（见下方「原生图标」段）；不再有任何手写品牌图形，
  // 也不再有 `id -> 图标文件` 的硬编码映射表。

  private def executable(path: String): Boolean = Files.isExecutable(Paths.get(path))
  private def exists(path: String): Boolean = Files.exists(Paths.get(path))

  /**
   * 环境变量取值（**名字大小写不敏感 + 别名**）。
   *
   * 事故形态（作者 2026-12-14 报障「连最基本的 Windows 资源管理器都没有」）：`sys.env`
   * 在 Windows 上是 `System.getenv().asScala.toMap` —— JDK 的 env 视图本身大小写不敏感，
   * 一旦转成 Scala 不可变 Map 就只剩**存进去时的字面键名**。同一台机器上不同的启动链
   * 给出 `SystemRoot` / `SYSTEMROOT` 两种写法（实测本机 bash 面是 `SYSTEMROOT`，而
   * daemon 面不是），`PATH` 也常年以 `Path` 存储 ⇒ `env.get("SYSTEMROOT")`、
   * `env.get("PATH")` 静默 miss，文件管理器与 PATH 上的编辑器整批消失，且**没有任何
   * 报错**（探测面返回空 = 前端静默）。这里按别名集合 + 忽略大小写取值。
   */
  private[gateway] def envValue(env: Map[String, String], names: String*): Option[String] =
    val wanted = names.iterator.map(_.toLowerCase(Locale.ROOT)).toSet
    env.iterator
      .collectFirst {
        case (key, value) if value != null && value.trim.nonEmpty && wanted.contains(key.toLowerCase(Locale.ROOT)) =>
          value.trim
      }

  private def onPath(name: String): Option[String] =
    pathDirectories(sys.env.toMap, hostOs(System.getProperty("os.name", ""))).iterator
      .map(p => Paths.get(p, name).toString)
      .find(executable)

  private def windowsCommand(execPath: String): List[String] =
    val lower = execPath.toLowerCase(java.util.Locale.ROOT)
    if lower.endsWith(".cmd") || lower.endsWith(".bat") then List("cmd.exe", "/c", execPath)
    else List(execPath)

  def normalizeOfficeExt(rawExt: String): String =
    Option(rawExt).map(_.trim.toLowerCase(java.util.Locale.ROOT).stripPrefix(".")).getOrElse("") match
      case "doc" | "docx" => "docx"
      case "ppt" | "pptx" => "pptx"
      case "xls" | "xlsx" | "xlsm" => "xlsx"
      case other => other

  private def firstExistingFile(candidates: Seq[String]): Option[String] =
    candidates.iterator.filter(p => p.nonEmpty && Files.isRegularFile(Paths.get(p))).toSeq.headOption

  private def windowsOfficeExe(exeName: String): Option[String] =
    val pf = sys.env.getOrElse("ProgramFiles", "C:\\Program Files")
    val pf86 = sys.env.getOrElse("ProgramFiles(x86)", "C:\\Program Files (x86)")
    val candidates = List(
      Paths.get(pf, "Microsoft Office", "root", "Office16", exeName).toString,
      Paths.get(pf86, "Microsoft Office", "root", "Office16", exeName).toString,
      Paths.get(pf, "Microsoft Office", "Office16", exeName).toString,
      Paths.get(pf86, "Microsoft Office", "Office16", exeName).toString,
      Paths.get(pf, "Microsoft Office", "Office15", exeName).toString,
      Paths.get(pf86, "Microsoft Office", "Office15", exeName).toString
    )
    firstExistingFile(candidates).orElse(onPath(exeName))

  private def windowsWpsExe(exeName: String): Option[String] =
    val localAppData = sys.env.getOrElse("LOCALAPPDATA", "")
    val pf = sys.env.getOrElse("ProgramFiles", "C:\\Program Files")
    val pf86 = sys.env.getOrElse("ProgramFiles(x86)", "C:\\Program Files (x86)")
    val baseDirs = List(
      if localAppData.nonEmpty then Paths.get(localAppData, "Kingsoft", "WPS Office") else null,
      Paths.get(pf, "Kingsoft", "WPS Office"),
      Paths.get(pf86, "Kingsoft", "WPS Office")
    ).filter(p => p != null && Files.isDirectory(p))

    val scanned = baseDirs.flatMap { base =>
      Try {
        val stream = Files.list(base)
        try
          stream
            .iterator()
            .asScala
            .flatMap { sub =>
              List(
                sub.resolve("office6").resolve(exeName).toString,
                sub.resolve(exeName).toString
              )
            }
            .toList
        finally stream.close()
      }.getOrElse(Nil)
    }
    firstExistingFile(scanned).orElse(onPath(exeName))

  private def windowsLibreOfficeExe(): Option[String] =
    val pf = sys.env.getOrElse("ProgramFiles", "C:\\Program Files")
    val pf86 = sys.env.getOrElse("ProgramFiles(x86)", "C:\\Program Files (x86)")
    val candidates = List(
      Paths.get(pf, "LibreOffice", "program", "soffice.exe").toString,
      Paths.get(pf86, "LibreOffice", "program", "soffice.exe").toString
    )
    firstExistingFile(candidates).orElse(onPath("soffice.exe"))

  private def detectOfficeAppsRaw(rawExt: String): List[App] =
    val ext = normalizeOfficeExt(rawExt)
    val os = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT)
    if os.contains("mac") && executable("/usr/bin/open") then
      val open = "/usr/bin/open"
      val specific = ext match
        case "docx" =>
          List(
            Option.when(exists("/Applications/Microsoft Word.app"))(
              App("ms-word", "Microsoft Word", List(open, "-a", "Microsoft Word"))
            ),
            Option.when(exists("/Applications/wpsoffice.app"))(
              App("wps-writer", "WPS 文字", List(open, "-a", "wpsoffice"))
            ),
            Option.when(exists("/Applications/LibreOffice.app"))(
              App("libre-writer", "LibreOffice Writer", List(open, "-a", "LibreOffice"))
            )
          ).flatten
        case "pptx" =>
          List(
            Option.when(exists("/Applications/Microsoft PowerPoint.app"))(
              App("ms-ppt", "Microsoft PowerPoint", List(open, "-a", "Microsoft PowerPoint"))
            ),
            Option.when(exists("/Applications/wpsoffice.app"))(
              App("wps-pres", "WPS 演示", List(open, "-a", "wpsoffice"))
            ),
            Option.when(exists("/Applications/LibreOffice.app"))(
              App("libre-impress", "LibreOffice Impress", List(open, "-a", "LibreOffice"))
            )
          ).flatten
        case "xlsx" =>
          List(
            Option.when(exists("/Applications/Microsoft Excel.app"))(
              App("ms-excel", "Microsoft Excel", List(open, "-a", "Microsoft Excel"))
            ),
            Option.when(exists("/Applications/wpsoffice.app"))(
              App("wps-et", "WPS 表格", List(open, "-a", "wpsoffice"))
            ),
            Option.when(exists("/Applications/LibreOffice.app"))(
              App("libre-calc", "LibreOffice Calc", List(open, "-a", "LibreOffice"))
            )
          ).flatten
        case _ => Nil
      specific :+ App("system", "系统默认应用", List(open))
    else if os.contains("windows") then
      val specific = ext match
        case "docx" =>
          List(
            windowsOfficeExe("WINWORD.EXE").map(p => App("ms-word", "Microsoft Word", List(p))),
            windowsWpsExe("wps.exe").map(p => App("wps-writer", "WPS 文字", List(p))),
            windowsLibreOfficeExe().map(p => App("libre-writer", "LibreOffice Writer", List(p, "--writer")))
          ).flatten
        case "pptx" =>
          List(
            windowsOfficeExe("POWERPNT.EXE").map(p => App("ms-ppt", "Microsoft PowerPoint", List(p))),
            windowsWpsExe("wpp.exe").map(p => App("wps-pres", "WPS 演示", List(p))),
            windowsLibreOfficeExe().map(p => App("libre-impress", "LibreOffice Impress", List(p, "--impress")))
          ).flatten
        case "xlsx" =>
          List(
            windowsOfficeExe("EXCEL.EXE").map(p => App("ms-excel", "Microsoft Excel", List(p))),
            windowsWpsExe("et.exe").map(p => App("wps-et", "WPS 表格", List(p))),
            windowsLibreOfficeExe().map(p => App("libre-calc", "LibreOffice Calc", List(p, "--calc")))
          ).flatten
        case _ => Nil
      specific :+ App("system", "系统默认应用", List("cmd.exe", "/c", "start", ""))
    else if os.contains("linux") then
      val loBin = onPath("libreoffice").orElse(onPath("soffice"))
      val specific = ext match
        case "docx" =>
          List(
            onPath("wps").map(p => App("wps-writer", "WPS 文字", List(p))),
            loBin.map(p => App("libre-writer", "LibreOffice Writer", List(p, "--writer")))
          ).flatten
        case "pptx" =>
          List(
            onPath("wpp").map(p => App("wps-pres", "WPS 演示", List(p))),
            loBin.map(p => App("libre-impress", "LibreOffice Impress", List(p, "--impress")))
          ).flatten
        case "xlsx" =>
          List(
            onPath("et").map(p => App("wps-et", "WPS 表格", List(p))),
            loBin.map(p => App("libre-calc", "LibreOffice Calc", List(p, "--calc")))
          ).flatten
        case _ => Nil
      // 系统默认应用 = 与 Windows / macOS 两腿同口径的**无条件**收尾项（契约：
      // "always includes system default on supported OS"——Linux 是受支持宿主，
      // deb/appimage 同版发布）。有 xdg-open ⇒ 沿用解析出的绝对路径（行为逐字节
      // 不变）；无桌面宿主（headless CI 等）⇒ 落裸名 `xdg-open`，点开时得到显式
      // opener-failed——禁静默，但菜单项不缺席。
      specific :+ onPath("xdg-open")
        .map(p => App("system", "系统默认应用", List(p)))
        .getOrElse(App("system", "系统默认应用", List("xdg-open")))
    else Nil

  /** Office 入口探测（对外唯一入口）：结果同样补上本机原生图标源。 */
  def detectOfficeApps(rawExt: String): List[App] =
    val found = detectOfficeAppsRaw(rawExt)
    if found.isEmpty then found
    else
      val os = hostOs(System.getProperty("os.name", ""))
      attachNativeIcons(os, found, sys.env.toMap, RealProbe)

  // ── 本机编辑器自动探测（editor-auto-detect 批 2026-12-12）───────────────────
  //
  // 事故形态（作者报障：「这个选择编辑器打开应该自动检测而不是用户指定」）：旧
  // `detect()` 在 Windows 上**只查 PATH**（`onPath("code.cmd")` / `onPath("cursor.cmd")`），
  // 而 VS Code / Cursor / Sublime / Notepad++ / JetBrains 的安装器默认**不写 PATH**，
  // 于是下拉只剩「内置」，用户被迫手输可执行文件全路径。
  //
  // 现口径：每个已知编辑器家族给出「安装目录候选 + PATH 名 + .app 名」三张表，逐条
  // 按**实际存在且是常规文件**校验后返回；同一真实路径（`toRealPath` 归一）只出一次。
  // 探测面经 `Probe` 注入，因此候选表可在任意宿主上跨平台断言（spec 里用假文件系统
  // 跑 mac/linux/windows 三张表）。零子进程：不调 `reg.exe`/`where.exe`，无控制台窗口
  // 闪烁；结果按 `cacheTtlMs` 缓存，`detect(force = true)` 供前端「重新检测」绕过缓存。

  /** 探测出来的候选身份：只有 existence/归一化两种事实，不含任何猜测。 */
  private[gateway] trait Probe:
    def isFile(path: String): Boolean
    def isDir(path: String): Boolean
    def list(dir: String): List[String]
    def canonical(path: String): String

  private[gateway] object RealProbe extends Probe:
    def isFile(path: String): Boolean = Try(Files.isRegularFile(Paths.get(path))).getOrElse(false)
    def isDir(path: String): Boolean = Try(Files.isDirectory(Paths.get(path))).getOrElse(false)

    def list(dir: String): List[String] = Try {
      val stream = Files.list(Paths.get(dir))
      try stream.iterator().asScala.map(_.toString).toList
      finally stream.close()
    }.getOrElse(Nil)
    def canonical(path: String): String = Try(Paths.get(path).toRealPath().toString).getOrElse(path)

  private[gateway] enum HostOs:
    case Windows, Mac, Linux, Other

  private[gateway] def hostOs(osName: String): HostOs =
    val name = Option(osName).getOrElse("").toLowerCase(Locale.ROOT)
    if name.contains("windows") then HostOs.Windows
    else if name.contains("mac") || name.contains("darwin") then HostOs.Mac
    else if name.contains("linux") then HostOs.Linux
    else HostOs.Other

  /** 一个已知编辑器家族：三平台各自的可执行文件名/安装目录模板。 */
  private[gateway] final case class EditorSpec(
    id: String,
    label: String,
    windowsExe: List[String] = Nil,
    windowsBin: List[String] = Nil,
    macApps: List[String] = Nil,
    unixBin: List[String] = Nil,
    unixAbs: List[String] = Nil
  )

  /**
   * 安装目录模板 → 环境变量别名表。
   *
   * `{PROGRAMFILES_X86}` 是**模板占位符**，不是一个真实的环境变量名：Windows 上真实的
   * 变量名是 `ProgramFiles(x86)`（括号不能进占位符，故历史上写成下划线）。旧实现直接
   * `env.get("PROGRAMFILES_X86")` ⇒ **永远解析不出来**，64 位系统上 32 位安装的编辑器
   * （VS Code x86 / Notepad++ x86 / Office x86）整批隐形。别名表把它接回真名。
   */
  private val templateAliases: List[(String, List[String])] = List(
    "PROGRAMFILES" -> List("PROGRAMFILES"),
    "PROGRAMFILES_X86" -> List("ProgramFiles(x86)", "PROGRAMFILES_X86", "PROGRAMFILESX86"),
    "LOCALAPPDATA" -> List("LOCALAPPDATA"),
    "SYSTEMROOT" -> List("SYSTEMROOT", "WINDIR"),
    "USERPROFILE" -> List("USERPROFILE"),
    "HOME" -> List("HOME", "USERPROFILE")
  )

  /** 安装目录模板展开：占位符按别名表解析（大小写不敏感）；解析不出的候选整条作废（不猜路径）。 */
  private[gateway] def expandTemplate(template: String, env: Map[String, String]): Option[String] =
    templateAliases.foldLeft(Option(template)) { case (acc, (placeholder, aliases)) =>
      acc.flatMap { text =>
        val token = s"{$placeholder}"
        if !text.contains(token) then Some(text)
        else envValue(env, aliases*).map(value => text.replace(token, value))
      }
    }

  /**
   * PATH 目录表。**分隔符跟随被检 OS**（不是宿主）：windows 腿 `;`，POSIX 腿 `:`。
   *
   * 旧实现用 `java.io.File.pathSeparator`（宿主分隔符）⇒ Windows 测试宿主上
   * `C:\tools\bin` 被盘符冒号劈开、而 Linux 腿的 `/usr/bin:/bin` 又劈不开（2026-12-15
   * 实证：`Paths.get("/usr/bin:/bin", "nautilus")` 直接 InvalidPathException）。
   * 被检 OS 才是唯一事实源，候选表因此三平台可在任意宿主上断言。
   */
  private[gateway] def pathDirectories(env: Map[String, String], os: HostOs): List[String] =
    envValue(env, "PATH")
      .getOrElse("")
      .split(if os == HostOs.Windows then ";" else ":")
      .iterator
      .map(_.trim)
      .filter(_.nonEmpty)
      .toList

  private def homeDirectory(env: Map[String, String]): Option[String] = envValue(env, "USERPROFILE", "HOME")

  /** 已知编辑器家族表（产品名/候选路径均按官方安装器默认位置；无证据不列）。 */
  private[gateway] val editors: List[EditorSpec] = List(
    EditorSpec(
      "vscode",
      "VS Code",
      windowsExe = List(
        "{LOCALAPPDATA}\\Programs\\Microsoft VS Code\\Code.exe",
        "{PROGRAMFILES}\\Microsoft VS Code\\Code.exe",
        "{PROGRAMFILES_X86}\\Microsoft VS Code\\Code.exe"
      ),
      windowsBin = List("code.exe", "code.cmd"),
      macApps = List("Visual Studio Code.app"),
      unixBin = List("code"),
      unixAbs = List("/usr/share/code/code", "/snap/bin/code", "/opt/visual-studio-code/code")
    ),
    EditorSpec(
      "vscode-insiders",
      "VS Code Insiders",
      windowsExe = List(
        "{LOCALAPPDATA}\\Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe",
        "{PROGRAMFILES}\\Microsoft VS Code Insiders\\Code - Insiders.exe"
      ),
      windowsBin = List("code-insiders.cmd"),
      macApps = List("Visual Studio Code - Insiders.app"),
      unixBin = List("code-insiders")
    ),
    EditorSpec(
      "cursor",
      "Cursor",
      windowsExe = List(
        "{LOCALAPPDATA}\\Programs\\cursor\\Cursor.exe",
        "{LOCALAPPDATA}\\Programs\\Cursor\\Cursor.exe",
        "{PROGRAMFILES}\\Cursor\\Cursor.exe"
      ),
      windowsBin = List("cursor.exe", "cursor.cmd"),
      macApps = List("Cursor.app"),
      unixBin = List("cursor"),
      unixAbs = List("/opt/Cursor/cursor.AppImage")
    ),
    EditorSpec(
      "windsurf",
      "Windsurf",
      windowsExe = List(
        "{LOCALAPPDATA}\\Programs\\Windsurf\\Windsurf.exe",
        "{PROGRAMFILES}\\Windsurf\\Windsurf.exe"
      ),
      windowsBin = List("windsurf.exe", "windsurf.cmd"),
      macApps = List("Windsurf.app"),
      unixBin = List("windsurf")
    ),
    EditorSpec(
      "trae",
      "Trae",
      windowsExe = List(
        "{LOCALAPPDATA}\\Programs\\Trae\\Trae.exe",
        "{LOCALAPPDATA}\\Programs\\Trae CN\\Trae CN.exe",
        "{PROGRAMFILES}\\Trae\\Trae.exe"
      ),
      windowsBin = List("trae.exe", "trae.cmd"),
      macApps = List("Trae.app"),
      unixBin = List("trae")
    ),
    EditorSpec(
      "antigravity",
      "Antigravity",
      windowsExe = List(
        "{LOCALAPPDATA}\\Programs\\Antigravity\\Antigravity.exe",
        "{PROGRAMFILES}\\Antigravity\\Antigravity.exe"
      ),
      windowsBin = List("antigravity.exe", "antigravity.cmd"),
      macApps = List("Antigravity.app"),
      unixBin = List("antigravity")
    ),
    EditorSpec(
      "zed",
      "Zed",
      windowsExe = List("{LOCALAPPDATA}\\Programs\\Zed\\Zed.exe", "{PROGRAMFILES}\\Zed\\Zed.exe"),
      windowsBin = List("zed.exe", "zed.cmd"),
      macApps = List("Zed.app"),
      unixBin = List("zed")
    ),
    EditorSpec(
      "zcode",
      "ZCode",
      windowsExe = List("{LOCALAPPDATA}\\Programs\\ZCode\\ZCode.exe", "{PROGRAMFILES}\\ZCode\\ZCode.exe"),
      windowsBin = List("zcode.exe", "zcode.cmd"),
      macApps = List("ZCode.app"),
      unixBin = List("zcode")
    ),
    EditorSpec(
      "sublime",
      "Sublime Text",
      windowsExe = List(
        "{PROGRAMFILES}\\Sublime Text\\sublime_text.exe",
        "{PROGRAMFILES}\\Sublime Text 3\\sublime_text.exe",
        "{LOCALAPPDATA}\\Programs\\Sublime Text\\sublime_text.exe"
      ),
      windowsBin = List("subl.exe", "sublime_text.exe"),
      macApps = List("Sublime Text.app"),
      unixBin = List("subl", "sublime_text")
    ),
    EditorSpec(
      "notepadpp",
      "Notepad++",
      windowsExe = List(
        "{PROGRAMFILES}\\Notepad++\\notepad++.exe",
        "{PROGRAMFILES_X86}\\Notepad++\\notepad++.exe",
        "{LOCALAPPDATA}\\Programs\\Notepad++\\notepad++.exe"
      ),
      windowsBin = List("notepad++.exe", "notepad++.cmd")
    )
  )

  /** JetBrains 家族：Toolbox 生成的 `scripts/<base>.cmd` 包装器 + 独立安装器的 `bin/<base>64.exe`。 */
  private[gateway] val jetbrainsProducts: List[(String, String)] = List(
    ("idea", "IntelliJ IDEA"),
    ("pycharm", "PyCharm"),
    ("webstorm", "WebStorm"),
    ("goland", "GoLand"),
    ("clion", "CLion"),
    ("phpstorm", "PhpStorm"),
    ("rubymine", "RubyMine"),
    ("rider", "Rider"),
    ("datagrip", "DataGrip"),
    ("rustrover", "RustRover")
  )

  /**
   * PATH 目录 × 文件名的笛卡尔积里第一个真实存在的文件。
   *
   *  逐条 `Try`：被检 OS 与宿主不同时 `Paths.get` 可能直接抛 InvalidPathException
   *  （例：Windows 宿主上拼 POSIX 路径）——一条坏几何不得炸掉整条探测腿。
   */
  private def onPathName(names: List[String], pathDirs: List[String], probe: Probe): Option[String] =
    pathDirs.iterator
      .flatMap(dir => names.iterator.map(name => Try(Paths.get(dir, name).toString).toOption))
      .flatten
      .find(probe.isFile)

  private def dedupe(apps: List[App], os: HostOs): List[App] =
    val seen = scala.collection.mutable.LinkedHashMap.empty[String, App]
    apps.foreach { app =>
      val key = app.path
        .map(p => if os == HostOs.Windows then p.toLowerCase(Locale.ROOT) else p)
        .getOrElse(app.id)
      if !seen.contains(key) then seen.put(key, app)
    }
    seen.values.toList

  private def windowsEditor(
    spec: EditorSpec,
    env: Map[String, String],
    pathDirs: List[String],
    probe: Probe
  ): Option[App] =
    val fromInstallDir =
      spec.windowsExe.iterator.flatMap(t => expandTemplate(t, env)).map(probe.canonical).find(probe.isFile)
    val fromPath = onPathName(spec.windowsBin, pathDirs, probe).map(probe.canonical)
    fromInstallDir.orElse(fromPath).map { exe =>
      App(
        spec.id,
        spec.label,
        windowsCommand(exe),
        kind = "editor",
        path = Some(exe),
        source = Some(if fromInstallDir.isDefined then "install-dir" else "path")
      )
    }

  private def macEditor(spec: EditorSpec, env: Map[String, String], pathDirs: List[String], probe: Probe): Option[App] =
    val appDirs = List("/Applications") ++ homeDirectory(env).map(h => Paths.get(h, "Applications").toString)
    val fromApp = appDirs.iterator
      .flatMap(dir => spec.macApps.iterator.map(name => Paths.get(dir, name).toString))
      .find(probe.isDir)
      .map(probe.canonical)
    val fromPath = onPathName(spec.unixBin, pathDirs, probe).map(probe.canonical)
    fromApp.orElse(fromPath).map { target =>
      val command = if fromApp.isDefined then List("/usr/bin/open", "-a", target) else List(target)
      App(
        spec.id,
        spec.label,
        command,
        kind = "editor",
        path = Some(target),
        source = Some(if fromApp.isDefined then "app-bundle" else "path")
      )
    }

  private def linuxEditor(
    spec: EditorSpec,
    env: Map[String, String],
    pathDirs: List[String],
    probe: Probe
  ): Option[App] =
    val fromPath = onPathName(spec.unixBin, pathDirs, probe).map(probe.canonical)
    val fromAbs = spec.unixAbs.iterator.map(probe.canonical).find(probe.isFile)
    fromPath.orElse(fromAbs).map { exe =>
      App(
        spec.id,
        spec.label,
        List(exe),
        kind = "editor",
        path = Some(exe),
        source = Some(if fromPath.isDefined then "path" else "install-dir")
      )
    }

  private def jetbrainsWindows(env: Map[String, String], probe: Probe): List[App] =
    val toolboxScripts = expandTemplate("{LOCALAPPDATA}\\JetBrains\\Toolbox\\scripts", env).toList
    val standalone = expandTemplate("{PROGRAMFILES}\\JetBrains", env).toList.flatMap(probe.list).filter(probe.isDir)
    jetbrainsProducts.flatMap { case (base, label) =>
      val fromToolbox = toolboxScripts.iterator
        .flatMap(dir => List(s"$dir\\$base.cmd", s"$dir\\$base.bat", s"$dir\\$base.exe"))
        .find(probe.isFile)
        .map(p => (p, "toolbox"))
      val fromStandalone = standalone.iterator
        .flatMap(dir =>
          List(Paths.get(dir, "bin", s"${base}64.exe").toString, Paths.get(dir, "bin", s"$base.exe").toString)
        )
        .find(probe.isFile)
        .map(p => (p, "install-dir"))
      fromToolbox.orElse(fromStandalone).map { case (rawPath, source) =>
        val exe = probe.canonical(rawPath)
        App(s"jetbrains-$base", label, windowsCommand(exe), kind = "editor", path = Some(exe), source = Some(source))
      }
    }

  // ── 宿主文件管理器（恒在；作者 2026-12-14 报障「连最基本的 Windows 资源管理器都没有」）──
  //
  // 旧实现把它当**探测结果**：Windows 腿要 `{SYSTEMROOT}\explorer.exe` 或 PATH 上的
  // `explorer.exe` 命中才出项。生产实例（PID 65780，2026.12.14-beta.1）实测该端点只返回
  // `zcode` —— 文件管理器整条缺席，而同一份代码在隔离实例里恒出。根因是两个环境依赖
  // （env 键名大小写、PATH 是否含 Windows 目录）都不是产品可以拿捏的事实。
  //
  // 现口径：**入口恒定、探测只用于取图标源**。Windows 启动命令用裸 `explorer.exe`
  // （CreateProcess 的搜索顺序从 System32 起，与 env 无关）；macOS 用 `/usr/bin/open`
  // （系统盘上恒在）。Linux 无单一事实源，仍按常见文件管理器探测，找不到就**不给条目**
  // ——由前端出显式空态「未找到本机文件管理器」（禁静默）。

  private val linuxFileManagers =
    List("nautilus", "dolphin", "thunar", "pcmanfm", "pcmanfm-qt", "nemo", "caja", "xdg-open")

  private[gateway] def fileManagerEntry(os: HostOs, env: Map[String, String], probe: Probe): Option[App] =
    os match
      case HostOs.Windows =>
        // 图标源只在**探测到** explorer.exe 时才给（SYSTEMROOT/WINDIR 或 PATH 命中）；
        // 给不出来就留空 —— 前端回落通用文件夹面。这里不猜 `C:\Windows` 之类的固定路径。
        val iconSource = List(
          expandTemplate("{SYSTEMROOT}\\explorer.exe", env),
          onPathName(List("explorer.exe"), pathDirectories(env, os), probe)
        ).flatten.map(probe.canonical).find(probe.isFile)
        Some(
          App(
            "file-manager",
            "Windows 资源管理器",
            List("explorer.exe"),
            kind = "file-manager",
            path = iconSource,
            source = Some("system")
          )
        )
      case HostOs.Mac =>
        val finder = "/System/Library/CoreServices/Finder.app"
        Some(
          App(
            "file-manager",
            "访达",
            List("/usr/bin/open"),
            kind = "file-manager",
            path = Option.when(probe.isDir(finder))(finder),
            source = Some("system")
          )
        )
      case HostOs.Linux =>
        onPathName(linuxFileManagers, pathDirectories(env, os), probe)
          .map(probe.canonical)
          .map { bin =>
            App(
              "file-manager",
              "文件管理器",
              List(bin),
              kind = "file-manager",
              path = Some(bin),
              source = Some("path")
            )
          }
      case HostOs.Other => None

  /** 终端入口（任务 #3884 裁定「终端可选」）：探测到才出项，探测不到整条不发生。 */
  private[gateway] def terminalEntry(os: HostOs, env: Map[String, String], probe: Probe): Option[App] =
    val pathDirs = pathDirectories(env, os)
    os match
      case HostOs.Windows =>
        onPathName(List("wt.exe"), pathDirs, probe)
          .map(probe.canonical)
          .orElse(expandTemplate("{LOCALAPPDATA}\\Microsoft\\WindowsApps\\wt.exe", env).filter(probe.isFile))
          .map(p => App("terminal", "Windows 终端", List(p, "-d"), kind = "terminal", path = Some(p)))
      case HostOs.Mac =>
        List(
          Option.when(probe.isDir("/Applications/iTerm.app"))(
            App(
              "terminal",
              "iTerm",
              List("/usr/bin/open", "-a", "iTerm"),
              kind = "terminal",
              path = Some("/Applications/iTerm.app")
            )
          ),
          Option.when(probe.isDir("/System/Applications/Utilities/Terminal.app"))(
            App(
              "terminal",
              "终端",
              List("/usr/bin/open", "-a", "Terminal"),
              kind = "terminal",
              path = Some("/System/Applications/Utilities/Terminal.app")
            )
          )
        ).flatten.headOption
      case HostOs.Linux =>
        onPathName(List("x-terminal-emulator", "gnome-terminal", "konsole", "xterm"), pathDirs, probe)
          .map(probe.canonical)
          .map(p => App("terminal", "终端", List(p), kind = "terminal", path = Some(p)))
      case HostOs.Other => None

  /** 下拉排序单源：文件管理器 → 编辑器 → 终端（前端只按后端顺序渲染，不自行重排）。 */
  private[gateway] def orderApps(apps: List[App]): List[App] =
    def rank(app: App): Int = app.kind match
      case "file-manager" => 0
      case "editor" => 1
      case "terminal" => 2
      case _ => 3
    apps.zipWithIndex.sortBy { case (app, index) => (rank(app), index) }.map(_._1)

  /** 本机编辑器探测（纯函数面：OS/环境/探测面全部注入，测试可跨平台断言）。 */
  private[gateway] def detectEditors(os: HostOs, env: Map[String, String], probe: Probe): List[App] =
    val pathDirs = pathDirectories(env, os)
    val found = os match
      case HostOs.Windows =>
        editors.flatMap(windowsEditor(_, env, pathDirs, probe)) ++ jetbrainsWindows(env, probe)
      case HostOs.Mac => editors.flatMap(macEditor(_, env, pathDirs, probe))
      case HostOs.Linux => editors.flatMap(linuxEditor(_, env, pathDirs, probe))
      case HostOs.Other => Nil
    dedupe(found, os)

  // ── 原生图标（真实应用图标；作者令 2026-12-12：「为什么要自己绘制，我是说用它们的原图标」）──
  //
  // 口径：图标一律从**本机已安装的应用本身**取，不手绘任何品牌图形。
  //  · Windows：`PrivateExtractIcons` 从真实 GUI .exe 的图标资源提 64×64（经单次
  //    PowerShell/.NET 批量调用，一次进程覆盖整张菜单；结果按源文件 mtime+size 进进程内
  //    缓存）。**关键坑**：PATH/Toolbox 命中的常是 `code.cmd`/`cursor.cmd` 这类 CLI shim，
  //    批处理文件没有自己的图标资源 ⇒ 必须先把 shim 解析回它启动的真实 exe
  //    （`resolveGuiExe`：读 shim 文本里的 `%~dp0..\Code.exe` / 绝对路径，再退到同级与上级
  //    目录里同名 exe 的启发式），否则拿到的是 cmd.exe 的默认图标。
  //  · macOS：`.app/Contents/Info.plist` 的 `CFBundleIconFile` → `Contents/Resources/*.icns`
  //    → `sips` 转 64×64 png（无 plist 时退到 Resources 里第一张 .icns）。
  //  · Linux：`*.desktop` 的 `Icon=`（绝对路径或 XDG 图标目录内的 png/svg）。
  //
  // 安全红线：图标只按**已探测到的 appId** 查表（路由不接收任何路径参数），源路径全部来自
  // 探测结果本身，因此不存在路径穿越面。

  /** CLI shim（.cmd/.bat）→ 它启动的真实 GUI exe；解析不出来就不猜（返回 None ⇒ 前端回落通用图标）。 */
  private[gateway] def resolveGuiExe(execPath: String, probe: Probe): Option[String] =
    val lower = execPath.toLowerCase(Locale.ROOT)
    if lower.endsWith(".exe") then Option.when(probe.isFile(execPath))(execPath)
    else if lower.endsWith(".cmd") || lower.endsWith(".bat") then
      fromShimScript(execPath, probe).orElse(fromShimNeighbours(execPath, probe))
    else None

  /** 从 shim 文本里找它 exec 的 exe（VS Code/Cursor 写 `"%~dp0..\Code.exe"`，Toolbox 写绝对路径）。 */
  private def fromShimScript(shimPath: String, probe: Probe): Option[String] =
    val text = Try(new String(Files.readAllBytes(Paths.get(shimPath)), StandardCharsets.UTF_8)).getOrElse("")
    val shimDir = Option(Paths.get(shimPath).getParent).map(_.toString).getOrElse("")
    val relativeTokens = "%~dp0([^\"\\r\\n]*?\\.exe)".r.findAllMatchIn(text).map(m => (m.group(1), true)).toList
    val absoluteTokens =
      "([A-Za-z]:\\\\[^\"\\r\\n]*?\\.exe)".r.findAllMatchIn(text).map(m => (m.group(1), false)).toList
    (relativeTokens ++ absoluteTokens).iterator
      .map { case (raw, isRelative) =>
        val candidate =
          if isRelative then
            // `%~dp0` 相对式是 **Windows 批几何**（`..\Code.exe`）：分隔符统一到宿主
            // 分隔符再走 Paths.get/normalize，windows 腿因此在 Linux/macOS 测试宿主
            // 上同样可解析（shim 文本落在真盘，测试宿主只是借用文件系统存文本；
            // 生产面仅在 Windows host 走到本腿，行为逐字节不变）。
            Try(
              Paths.get(shimDir, raw.replace('\\', java.io.File.separatorChar)).normalize().toString
            ).getOrElse(raw)
          else raw
        candidate
      }
      .filter(probe.isFile)
      .toSeq
      .headOption

  /** shim 同级/上级目录里同名 GUI exe 的启发式（shim 内容不透明时的兜底）。 */
  private def fromShimNeighbours(shimPath: String, probe: Probe): Option[String] =
    val shim = Paths.get(shimPath)
    val base = Option(shim.getFileName)
      .map(_.toString.toLowerCase(Locale.ROOT).replaceAll("\\.(cmd|bat)$", ""))
      .getOrElse("")
    if base.isEmpty then None
    else
      val dirs = Iterator
        .iterate(Option(shim.getParent))(_.flatMap(p => Option(p.getParent)))
        .take(4)
        .flatten
        .map(_.toString)
        .toList
      val candidates = dirs.flatMap(dir => probe.list(dir).filter(_.toLowerCase(Locale.ROOT).endsWith(".exe")))
      val usable = candidates.filterNot { path =>
        val name = Paths.get(path).getFileName.toString.toLowerCase(Locale.ROOT)
        shimNoise.contains(name) || name.startsWith("unins")
      }
      def baseName(path: String): String =
        Paths.get(path).getFileName.toString.toLowerCase(Locale.ROOT).stripSuffix(".exe")
      usable
        .filter(p => baseName(p) == base || baseName(p).startsWith(base) || baseName(p).startsWith("electron"))
        .sortBy(p => (if baseName(p) == base then 0 else 1, p.length))
        .headOption

  private val shimNoise = Set(
    "unins000.exe",
    "uninstall.exe",
    "elevate.exe",
    "update.exe",
    "squirrel.exe",
    "crashpad_handler.exe",
    "notification_helper.exe",
    "chrome_proxy.exe",
    "node.exe",
    "ffmpeg.exe",
    "7za.exe",
    "git.exe"
  )

  /** Windows 图标源 = 真实 GUI exe（把 shim 解析回 exe 后仍须实际存在）。 */
  private[gateway] def windowsIconSource(execPath: String, probe: Probe): Option[String] =
    resolveGuiExe(execPath, probe)

  /** macOS 图标源 = `.app` 内 Info.plist 指定的 `.icns`（无 plist 时退到 Resources 首张 .icns）。 */
  private[gateway] def macIconSource(appBundle: String, probe: Probe): Option[String] =
    val contents = Paths.get(appBundle, "Contents").toString
    val resources = Paths.get(contents, "Resources").toString
    val plistIcon =
      Try(new String(Files.readAllBytes(Paths.get(contents, "Info.plist")), StandardCharsets.UTF_8)).toOption
        .flatMap { text =>
          List("CFBundleIconFile", "CFBundleIconName").iterator
            .map(key => s"(?s)<key>$key</key>\\s*<string>([^<]+)</string>".r.findFirstMatchIn(text))
            .collectFirst { case Some(m) => m.group(1).trim }
        }
        .flatMap { name =>
          val withExt = if name.toLowerCase(Locale.ROOT).endsWith(".icns") then name else s"$name.icns"
          val candidate = Paths.get(resources, withExt).toString
          Option.when(probe.isFile(candidate))(candidate)
        }
    plistIcon.orElse(
      probe.list(resources).filter(_.toLowerCase(Locale.ROOT).endsWith(".icns")).sorted.headOption
    )

  private val linuxIconRoots = List(
    "/usr/share/icons/hicolor",
    "/usr/local/share/icons/hicolor",
    "/usr/share/pixmaps",
    "/usr/local/share/pixmaps",
    "/var/lib/flatpak/exports/share/icons/hicolor"
  )

  /** Linux 图标源 = `.desktop` 的 `Icon=` 绝对路径，或 XDG 图标目录里的同名 png/svg。 */
  private[gateway] def linuxIconSource(
    execPath: String,
    probe: Probe,
    desktopDirs: List[String] = List(
      "/usr/share/applications",
      "/usr/local/share/applications",
      s"${sys.env.getOrElse("HOME", "")}/.local/share/applications"
    ),
    iconRoots: List[String] = linuxIconRoots
  ): Option[String] =
    val exeName = Try(Paths.get(execPath).getFileName.toString).getOrElse("")
    if exeName.isEmpty then None
    else
      val iconNames = desktopDirs
        .flatMap(dir => probe.list(dir))
        .filter(_.toLowerCase(Locale.ROOT).endsWith(".desktop"))
        .iterator
        .flatMap { desktop =>
          val text = Try(new String(Files.readAllBytes(Paths.get(desktop)), StandardCharsets.UTF_8)).getOrElse("")
          val execMatches = "(?m)^Exec=.*(?:^|[/\\s\"])".r.findFirstMatchIn(text).isDefined
          val usesExe = execMatches && text.linesIterator.find(_.startsWith("Exec=")).exists(_.contains(exeName))
          if !usesExe then Nil
          else
            text.linesIterator
              .find(_.startsWith("Icon="))
              .map(_.stripPrefix("Icon=").trim)
              .filter(_.nonEmpty)
              .toList
        }
        .toList
      iconNames.headOption.flatMap { icon =>
        if icon.startsWith("/") then Option.when(probe.isFile(icon))(icon)
        else
          // 平铺图标目录（`/usr/share/pixmaps` 这类）优先：<root>/<icon>.png|svg
          val flat = iconRoots.iterator
            .flatMap(root => List("png", "svg").iterator.map(ext => Paths.get(root, s"$icon.$ext").toString))
            .find(probe.isFile)
          // 主题目录：<root>/<size>/apps/<icon>.png|svg（hicolor 布局）
          flat.orElse {
            iconRoots.iterator
              .flatMap(root => probe.list(root).filter(d => probe.isDir(d)).take(24))
              .flatMap(dir => probe.list(Paths.get(dir, "apps").toString))
              .filter(p =>
                val lower = p.toLowerCase(Locale.ROOT)
                (lower.endsWith(".png") || lower.endsWith(".svg")) &&
                Paths
                  .get(p)
                  .getFileName
                  .toString
                  .toLowerCase(Locale.ROOT)
                  .startsWith(icon.toLowerCase(Locale.ROOT) + ".")
              )
              .toSeq
              .sortBy(_.length)
              .headOption
          }
      }

  /** 平台分派：只从探测结果（app.path）推图标源，绝不接受外部传入的路径。 */
  private[gateway] def iconSourceOf(os: HostOs, app: App, probe: Probe): Option[String] =
    app.path.flatMap { path =>
      os match
        case HostOs.Windows => windowsIconSource(path, probe)
        case HostOs.Mac => if path.toLowerCase(Locale.ROOT).endsWith(".app") then macIconSource(path, probe) else None
        case HostOs.Linux => linuxIconSource(path, probe)
        case HostOs.Other => None
    }

  /** 探测结果里没有 `path`（如 Office 入口只暴露启动命令）时，退回从命令本身定位应用本体。 */
  private def commandIconSource(
    os: HostOs,
    command: List[String],
    env: Map[String, String],
    probe: Probe
  ): Option[String] =
    def lower(p: String) = p.toLowerCase(Locale.ROOT)
    os match
      case HostOs.Windows =>
        command.iterator
          .filter(p => lower(p).endsWith(".exe") || lower(p).endsWith(".cmd") || lower(p).endsWith(".bat"))
          .flatMap(p => windowsIconSource(p, probe))
          .toSeq
          .headOption
      case HostOs.Mac =>
        def fromBundle(bundle: String): Option[String] =
          Option.when(probe.isDir(bundle))(bundle).flatMap(macIconSource(_, probe))
        command
          .filter(p => lower(p).endsWith(".app"))
          .flatMap(fromBundle)
          .headOption
          .orElse {
            // `/usr/bin/open -a <Name>` / `/usr/bin/open -b <bundleid>` → <Name>.app 包
            command.sliding(2).collectFirst { case List("-a", name) => name }.flatMap { name =>
              val home = homeDirectory(env).toList
              (List("/Applications", "/Applications/Utilities") ++ home
                .map(h => Paths.get(h, "Applications").toString)).iterator
                .map(dir => Paths.get(dir, s"$name.app").toString)
                .flatMap(fromBundle)
                .toSeq
                .headOption
            }
          }
      case HostOs.Linux =>
        command.iterator.filter(probe.isFile).flatMap(p => linuxIconSource(p, probe)).toSeq.headOption
      case HostOs.Other => None

  /**
   * 给探测结果补上原生图标源：`app.path` 优先，其次从启动命令定位本体；仍无源则留空（前端回落通用图标）。
   *
   *  单条图标源解析失败**不得**连累整张列表（旧实现里任何一条抛异常都会让
   *  `GET /api/project-open-apps` 500 ⇒ 下拉整条消失，前端只能静默）——逐条 `Try` 兜住。
   */
  private[gateway] def attachNativeIcons(
    os: HostOs,
    apps: List[App],
    env: Map[String, String],
    probe: Probe
  ): List[App] =
    apps.map { app =>
      if app.icon.isDefined then app
      else
        val source = Try(iconSourceOf(os, app, probe).orElse(commandIconSource(os, app.command, env, probe)))
          .getOrElse(None)
        app.copy(icon = source)
    }

  private final case class IconCacheEntry(
    source: String,
    mtime: Long,
    size: Long,
    bytes: Option[(Array[Byte], String)],
    stampMs: Long
  )

  private val iconCache = new AtomicReference[Map[String, IconCacheEntry]](Map.empty)
  private[gateway] def clearIconCache(): Unit = iconCache.set(Map.empty)
  private[gateway] val iconNegativeTtlMs: Long = 300_000L

  /** 图标字节（PNG/SVG）+ 内容类型；按源文件 mtime+size 缓存，提取失败也缓存 5 分钟。 */
  def iconBytes(app: App): Option[(Array[Byte], String)] =
    app.icon.flatMap { source =>
      val target = Try(Paths.get(source)).toOption
      val mtime = target.flatMap(p => Try(Files.getLastModifiedTime(p).toMillis).toOption).getOrElse(0L)
      val size = target.flatMap(p => Try(Files.size(p)).toOption).getOrElse(0L)
      val key = app.id
      val now = System.currentTimeMillis()
      val cached = iconCache.get().get(key).filter { entry =>
        entry.source == source && entry.mtime == mtime && entry.size == size &&
        (entry.bytes.isDefined || now - entry.stampMs < iconNegativeTtlMs)
      }
      cached.map(_.bytes).getOrElse {
        val extracted = extractIcon(source)
        iconCache.synchronized {
          iconCache.set(iconCache.get() + (key -> IconCacheEntry(source, mtime, size, extracted, now)))
        }
        extracted
      }
    }

  private def extractIcon(source: String): Option[(Array[Byte], String)] =
    val lower = source.toLowerCase(Locale.ROOT)
    if lower.endsWith(".png") then readImageBytes(source, "image/png")
    else if lower.endsWith(".svg") then readImageBytes(source, "image/svg+xml")
    else if lower.endsWith(".icns") then icnsToPng(source)
    else if lower.endsWith(".exe") then windowsExeIcons(List(source)).get(source)
    else None

  private def readImageBytes(path: String, contentType: String): Option[(Array[Byte], String)] =
    Try(Files.readAllBytes(Paths.get(path))).toOption.filter(_.nonEmpty).map(_ -> contentType)

  /** `.icns` → 64×64 png（mac 自带 `sips`，与既有 mac 图标缓存同款路线）。 */
  private def icnsToPng(source: String): Option[(Array[Byte], String)] =
    Try {
      val temporary = Files.createTempFile("nf-icon", ".png")
      try
        val process = new ProcessBuilder(
          "/usr/bin/sips",
          "-s",
          "format",
          "png",
          "-z",
          "64",
          "64",
          source,
          "--out",
          temporary.toString
        )
          .redirectErrorStream(true)
          .redirectOutput(ProcessBuilder.Redirect.DISCARD)
          .start()
        require(process.waitFor() == 0, "sips failed")
        Files.readAllBytes(temporary)
      finally Files.deleteIfExists(temporary)
    }.toOption.filter(_.nonEmpty).map(_ -> "image/png")

  /** Windows：单次 PowerShell/.NET 调用，用 `PrivateExtractIcons` 批量取 64×64 png。 */
  private[gateway] def windowsExeIcons(exePaths: List[String]): Map[String, (Array[Byte], String)] =
    val distinct = exePaths.distinct
    if distinct.isEmpty || !System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("windows") then
      Map.empty
    else
      val work = Try(Files.createTempDirectory("nf-app-icons")).toOption
      work match
        case None => Map.empty
        case Some(dir) =>
          try
            val listFile = dir.resolve("paths.txt")
            Files.write(listFile, distinct.mkString("\n").getBytes(StandardCharsets.UTF_8))
            val outDir = dir.resolve("out")
            Files.createDirectories(outDir)
            val script = windowsIconScript(listFile.toString, outDir.toString)
            val encoded = java.util.Base64.getEncoder.encodeToString(script.getBytes(StandardCharsets.UTF_16LE))
            val process = new ProcessBuilder(
              windowsPowerShell,
              "-NoProfile",
              "-NonInteractive",
              "-ExecutionPolicy",
              "Bypass",
              "-WindowStyle",
              "Hidden",
              "-EncodedCommand",
              encoded
            ).redirectErrorStream(true).start()
            val output = Try(new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8)).getOrElse("")
            if !process.waitFor(20, TimeUnit.SECONDS) then process.destroyForcibly()
            output.linesIterator
              .filter(_.startsWith("OK\t"))
              .flatMap { line =>
                line.split("\t").toList match
                  case _ :: source :: png :: Nil =>
                    readImageBytes(png, "image/png").map(source -> _)
                  case _ => None
              }
              .toMap
          finally Try(deleteRecursively(dir))

  private def windowsPowerShell: String =
    val windir = sys.env.getOrElse("SYSTEMROOT", "C:\\Windows")
    Paths.get(windir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe").toString

  private def windowsIconScript(listPath: String, outDir: String): String =
    val quote = (p: String) => "'" + p.replace("'", "''") + "'"
    s"""$$ErrorActionPreference = 'Stop'
       |Add-Type -AssemblyName System.Drawing
       |Add-Type -TypeDefinition @"
       |using System;
       |using System.Runtime.InteropServices;
       |public class NfIconExtract {
       |  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
       |  public static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] hicon, int[] iconid, uint count, uint flags);
       |  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr hIcon);
       |}
       |"@
       |$$out = ${quote(outDir)}
       |New-Item -ItemType Directory -Force -Path $$out | Out-Null
       |$$size = 64
       |foreach ($$path in (Get-Content -LiteralPath ${quote(listPath)} -Encoding UTF8)) {
       |  if (-not $$path) { continue }
       |  try {
       |    $$handles = New-Object IntPtr[] 1
       |    $$ids = New-Object int[] 1
       |    $$count = [NfIconExtract]::PrivateExtractIcons($$path, 0, $$size, $$size, $$handles, $$ids, 1, 0)
       |    if (($$count -gt 0) -and ($$handles[0] -ne [IntPtr]::Zero)) {
       |      $$icon = [System.Drawing.Icon]::FromHandle($$handles[0])
       |      $$bitmap = $$icon.ToBitmap()
       |      $$target = Join-Path $$out ([System.IO.Path]::GetFileNameWithoutExtension($$path) + '_' + $$size + '.png')
       |      $$bitmap.Save($$target, [System.Drawing.Imaging.ImageFormat]::Png)
       |      Write-Output ("OK`t" + $$path + "`t" + $$target)
       |      $$bitmap.Dispose(); $$icon.Dispose(); [void][NfIconExtract]::DestroyIcon($$handles[0])
       |    }
       |  } catch { }
       |}
       |""".stripMargin

  private def deleteRecursively(dir: Path): Unit =
    Try {
      val stream = Files.walk(dir)
      try
        stream
          .sorted(java.util.Comparator.reverseOrder())
          .forEach(p => Try(Files.deleteIfExists(p)))
      finally stream.close()
    }

  private[gateway] val cacheTtlMs: Long = 60_000L
  private val detectionCache = new AtomicReference[Option[(Long, List[App])]](None)

  private[gateway] def clearDetectionCache(): Unit = detectionCache.set(None)

  /**
   * 检测结果按 TTL 缓存；`force` 绕过缓存（前端每次打开下拉都带 `?refresh=1` 静默重探）。
   *
   * 排序 = [[orderApps]]（文件管理器恒在第一）。**探测绝不整体失败**：文件管理器先独立
   * 求值（不依赖任何其他探测），编辑器/终端各自 `Try` 兜底 —— 单腿失败只会少那一腿，
   * 不会让端点 500 把整张下拉打成空白。
   */
  def detect(force: Boolean = false): List[App] =
    def cached: Option[List[App]] =
      val now = System.currentTimeMillis()
      detectionCache
        .get()
        .filter { case (stamp, _) => !force && now >= stamp && now - stamp < cacheTtlMs }
        .map(_._2)
    cached.getOrElse {
      detectionCache.synchronized {
        cached.getOrElse {
          val os = hostOs(System.getProperty("os.name", ""))
          val env = sys.env.toMap
          def attempt(leg: => List[App]): List[App] = Try(leg).getOrElse(Nil)
          val entries =
            attempt(fileManagerEntry(os, env, RealProbe).toList) ++
              attempt(detectEditors(os, env, RealProbe)) ++
              attempt(terminalEntry(os, env, RealProbe).toList)
          val computed = attachNativeIcons(os, orderApps(entries), env, RealProbe)
          detectionCache.set(Some((System.currentTimeMillis(), computed)))
          computed
        }
      }
    }

  /** `GET /api/project-open-apps` 的返回结构（单源：路由与 spec 共用）。 */
  def appsJson(apps: List[App]): Json =
    Json.obj(
      "apps" -> apps.map { app =>
        Json.obj(
          "id" -> app.id.asJson,
          "label" -> app.label.asJson,
          "kind" -> app.kind.asJson,
          "path" -> app.path.asJson,
          "source" -> app.source.asJson,
          "icon" -> app.icon.map(_ => s"/api/project-open-apps/${app.id}/icon").asJson
        )
      }.asJson
    )

  /** Validates a user-supplied custom editor executable (or macOS .app bundle) without shell expansion. */
  def validateCustomCommand(rawPath: String): Either[String, App] =
    val trimmed = Option(rawPath).map(_.trim).getOrElse("")
    if trimmed.isEmpty || trimmed.exists(ch => ch == '\u0000' || ch == '\n' || ch == '\r') then
      Left("Custom editor path is required")
    else
      Try {
        val candidate = Paths.get(trimmed)
        require(candidate.isAbsolute, "Custom editor path must be absolute")
        val real = candidate.toRealPath()
        val os = System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT)
        val fileName = Option(real.getFileName).map(_.toString).filter(_.nonEmpty).getOrElse("Custom editor")
        if os.contains("mac") && fileName.endsWith(".app") && Files.isDirectory(real) then
          App("custom", fileName.stripSuffix(".app"), List("/usr/bin/open", "-a", real.toString))
        else
          require(Files.isRegularFile(real), "Custom editor must be an existing executable file")
          val lower = fileName.toLowerCase(java.util.Locale.ROOT)
          val okWin =
            lower.endsWith(".exe") || lower.endsWith(".cmd") || lower.endsWith(".bat") || lower.endsWith(".com")
          if os.contains("windows") then require(okWin, "Custom editor must be an .exe, .cmd, .bat, or .com file")
          else require(Files.isExecutable(real), "Custom editor file is not executable")
          val cmd = if os.contains("windows") then windowsCommand(real.toString) else List(real.toString)
          // 手输的编辑器同样渲染它自己的原生图标（源仍只来自这条已验证的绝对路径）。
          attachNativeIcons(hostOs(os), List(App("custom", fileName, cmd)), sys.env.toMap, RealProbe).head
      }.toEither.left.map(e => Option(e.getMessage).filter(_.nonEmpty).getOrElse("Invalid custom editor path"))

  /** Both paths must independently resolve to the same existing directory. */
  def registeredPath(requested: String, registered: String): Either[String, Path] =
    Try {
      val candidate = Paths.get(requested)
      val workspace = Paths.get(registered)
      require(candidate.isAbsolute && workspace.isAbsolute, "Workspace must be absolute")
      val real = candidate.toRealPath()
      require(real == workspace.toRealPath() && Files.isDirectory(real), "Path is not the registered project workspace")
      real
    }.toEither.left.map(_ => "Path is not the registered project workspace")

  /**
   * 启动参数唯一构造点（单测直接钉 argv：工作区路径必须是**最后一个参数**）。
   *
   *   explorer.exe            + <workspace>                 (Windows 文件管理器)
   *   /usr/bin/open -a <app>  + <workspace>                 (macOS .app 包)
   *   cmd.exe /c <shim>       + <workspace>                 (Windows .cmd/.bat shim)
   *   <editor.exe>            + <workspace>                 (Windows/Linux 直接 exe)
   */
  private[gateway] def launchArgv(app: App, path: Path): List[String] = app.command :+ path.toString

  /** 一次启动的结果：`started=false` 才是真失败（进程都起不来），退出码只作诊断读数。 */
  final case class Launch(started: Boolean, exitCode: Option[Int], error: Option[String])

  /**
   * 打开应用。
   *
   * 旧实现把「3 秒内退出且退出码非 0」当作失败（路由 500「opener exited with code N」），
   * 但 GUI 启动器**本来就会立刻返回**：`explorer.exe <dir>` 在 Windows 上常态返回 1，
   * 于是「真的打开了窗口」被报成失败——又一枚「点了没反应/报错」的来源。现口径：
   * 进程起来就算成功（`started=true`），退出码原样回报给调用方做诊断；只有连进程都
   * 起不来（IOException / 找不到可执行文件）才是失败。
   */
  def launch(app: App, path: Path): Launch =
    Try {
      val process = new ProcessBuilder(launchArgv(app, path)*).start()
      val exited = process.waitFor(3, TimeUnit.SECONDS)
      Launch(started = true, exitCode = Option.when(exited)(process.exitValue()), error = None)
    }.toOption
      .getOrElse(Launch(started = false, exitCode = None, error = Some("Could not start the application")))

end ProjectOpenApps
