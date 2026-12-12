package nebflow.gateway

import java.nio.file.{Files, Path, Paths}
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

import io.circe.Json
import io.circe.syntax.*

import scala.jdk.CollectionConverters.*
import scala.util.Try

/** Host-local application discovery and shell-free project opening. */
private[gateway] object ProjectOpenApps:

  /** `kind` = system（宿主自带入口：文件管理器/终端）或 editor（探测到的本机编辑器）。 */
  final case class App(
    id: String,
    label: String,
    command: List[String],
    icon: Option[String] = None,
    kind: String = "system",
    path: Option[String] = None,
    source: Option[String] = None
  )

  private val macIcons = Map(
    "finder" -> "/System/Library/CoreServices/Finder.app/Contents/Resources/Finder.icns",
    "vscode" -> "/Applications/Visual Studio Code.app/Contents/Resources/Code.icns",
    "terminal" -> "/Applications/Utilities/Terminal.app/Contents/Resources/Terminal.icns",
    "iterm" -> "/Applications/iTerm.app/Contents/Resources/iTerm2 App Icon for Release.icns",
    "ms-word" -> "/Applications/Microsoft Word.app/Contents/Resources/MSWD.icns",
    "ms-ppt" -> "/Applications/Microsoft PowerPoint.app/Contents/Resources/PPT3.icns",
    "ms-excel" -> "/Applications/Microsoft Excel.app/Contents/Resources/XCEL.icns",
    "wps-writer" -> "/Applications/wpsoffice.app/Contents/Resources/wpsoffice.icns",
    "wps-pres" -> "/Applications/wpsoffice.app/Contents/Resources/wpsoffice.icns",
    "wps-et" -> "/Applications/wpsoffice.app/Contents/Resources/wpsoffice.icns",
    "libre-writer" -> "/Applications/LibreOffice.app/Contents/Resources/writer.icns",
    "libre-impress" -> "/Applications/LibreOffice.app/Contents/Resources/impress.icns",
    "libre-calc" -> "/Applications/LibreOffice.app/Contents/Resources/calc.icns"
  )

  def iconPath(app: App): Option[Path] =
    macIcons.get(app.id).filter(exists).flatMap { source =>
      Try {
        val dir = nebflow.shared.PathUtil.dataRoot.toNIO.resolve("cache/app-icons")
        Files.createDirectories(dir)
        val target = dir.resolve(app.id + ".png")
        if !Files.exists(target) || Files
            .getLastModifiedTime(target)
            .compareTo(Files.getLastModifiedTime(Paths.get(source))) < 0
        then
          val temporary = Files.createTempFile(dir, app.id, ".png")
          try
            val process =
              new ProcessBuilder("/usr/bin/sips", "-s", "format", "png", source, "--out", temporary.toString)
                .redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .start()
            require(process.waitFor() == 0, "Icon conversion failed")
            Files.move(temporary, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
          finally Files.deleteIfExists(temporary)
        target
      }.toOption
    }

  private def executable(path: String): Boolean = Files.isExecutable(Paths.get(path))
  private def exists(path: String): Boolean = Files.exists(Paths.get(path))

  private def onPath(name: String): Option[String] =
    sys.env
      .getOrElse("PATH", "")
      .split(java.io.File.pathSeparator)
      .iterator
      .filter(_.nonEmpty)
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

  def detectOfficeApps(rawExt: String): List[App] =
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
      specific ++ onPath("xdg-open").map(p => App("system", "系统默认应用", List(p))).toList
    else Nil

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

  private val templateKeys = List("PROGRAMFILES_X86", "PROGRAMFILES", "LOCALAPPDATA", "SYSTEMROOT", "USERPROFILE")

  /** 安装目录模板展开：`{LOCALAPPDATA}` 等占位符缺环境变量时该候选整条作废（不猜路径）。 */
  private[gateway] def expandTemplate(template: String, env: Map[String, String]): Option[String] =
    templateKeys.foldLeft(Option(template)) { (acc, key) =>
      acc.flatMap { text =>
        val token = s"{$key}"
        if !text.contains(token) then Some(text)
        else env.get(key).map(_.trim).filter(_.nonEmpty).map(value => text.replace(token, value))
      }
    }

  private[gateway] def pathDirectories(env: Map[String, String]): List[String] =
    env
      .getOrElse("PATH", "")
      .split(java.io.File.pathSeparator)
      .iterator
      .map(_.trim)
      .filter(_.nonEmpty)
      .toList

  private def homeDirectory(env: Map[String, String]): Option[String] =
    List("USERPROFILE", "HOME").iterator.flatMap(env.get).map(_.trim).find(_.nonEmpty)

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

  private def onPathName(names: List[String], pathDirs: List[String], probe: Probe): Option[String] =
    pathDirs.iterator.flatMap(dir => names.iterator.map(name => Paths.get(dir, name).toString)).find(probe.isFile)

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

  /** 宿主自带入口（文件管理器/终端）：不再是唯一下拉内容，但仍是任何主机都有的可用项。 */
  private[gateway] def systemEntries(os: HostOs, env: Map[String, String], probe: Probe): List[App] =
    val pathDirs = pathDirectories(env)
    os match
      case HostOs.Mac =>
        val open = "/usr/bin/open"
        List(
          Option.when(probe.isDir("/System/Library/CoreServices/Finder.app"))(
            App("finder", "Finder", List(open), path = Some("/System/Library/CoreServices/Finder.app"))
          ),
          Option.when(probe.isDir("/System/Applications/Utilities/Terminal.app"))(
            App(
              "terminal",
              "Terminal",
              List(open, "-a", "Terminal"),
              path = Some("/System/Applications/Utilities/Terminal.app")
            )
          ),
          Option.when(probe.isDir("/Applications/iTerm.app"))(
            App("iterm", "iTerm", List(open, "-a", "iTerm"), path = Some("/Applications/iTerm.app"))
          )
        ).flatten
      case HostOs.Linux =>
        onPathName(List("xdg-open"), pathDirs, probe)
          .map(p => App("file-manager", "File manager", List(p), path = Some(p)))
          .toList
      case HostOs.Windows =>
        val explorer = List(
          expandTemplate("{SYSTEMROOT}\\explorer.exe", env),
          onPathName(List("explorer.exe"), pathDirs, probe)
        ).flatten
          .map(probe.canonical)
          .find(probe.isFile)
        val terminal = onPathName(List("wt.exe"), pathDirs, probe)
          .map(probe.canonical)
          .orElse(expandTemplate("{LOCALAPPDATA}\\Microsoft\\WindowsApps\\wt.exe", env).filter(probe.isFile))
        List(
          explorer.map(p => App("file-manager", "File manager", List(p), path = Some(p))),
          terminal.map(p => App("terminal", "Windows Terminal", List(p, "-d"), path = Some(p)))
        ).flatten
      case HostOs.Other => Nil

  /** 本机编辑器探测（纯函数面：OS/环境/探测面全部注入，测试可跨平台断言）。 */
  private[gateway] def detectEditors(os: HostOs, env: Map[String, String], probe: Probe): List[App] =
    val pathDirs = pathDirectories(env)
    val found = os match
      case HostOs.Windows =>
        editors.flatMap(windowsEditor(_, env, pathDirs, probe)) ++ jetbrainsWindows(env, probe)
      case HostOs.Mac => editors.flatMap(macEditor(_, env, pathDirs, probe))
      case HostOs.Linux => editors.flatMap(linuxEditor(_, env, pathDirs, probe))
      case HostOs.Other => Nil
    dedupe(found, os)

  private[gateway] val cacheTtlMs: Long = 60_000L
  private val detectionCache = new AtomicReference[Option[(Long, List[App])]](None)

  private[gateway] def clearDetectionCache(): Unit = detectionCache.set(None)

  /** 检测结果（含 system 入口）按 TTL 缓存；`force` = 前端「重新检测」绕过缓存。 */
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
          val computed = systemEntries(os, env, RealProbe) ++ detectEditors(os, env, RealProbe)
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
          "icon" -> iconPath(app).map(_ => s"/api/project-open-apps/${app.id}/icon").asJson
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
          App("custom", fileName, cmd)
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

  def launch(app: App, path: Path): Int =
    val process = new ProcessBuilder((app.command :+ path.toString)*).start()
    if process.waitFor(3, TimeUnit.SECONDS) then process.exitValue()
    else 0
end ProjectOpenApps
