package nebflow.core.desktop

import cats.effect.IO
import nebflow.shared.OsFamily

import java.io.{BufferedWriter, OutputStreamWriter}
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.Base64
import java.util.concurrent.{LinkedBlockingQueue, TimeUnit}

/* ═══════════════════════════════════════════════════════════════════════════
 * 电脑控制·实时桌面会话（2026-12-23 批）。
 *
 * 选型（MVP）：**JPEG 帧流（base64-JSON over WS）+ 请求-应答常驻 worker**。
 *  · Windows：PowerShell + GDI CopyFromScreen（虚拟屏）→ JPEG q60 → `OK w h b64`；
 *    输入回注同 worker（SendInput/SetCursorPos 行协议）——采集与注入同进程 ⇒
 *    同一 DPI 坐标系，点击必落点。与 WindowStreamWorker 同款常驻形态，零新依赖。
 *  · macOS：`screencapture -x -t jpg` 逐帧临时文件（MVP 1fps 节流）；输入回注
 *    未启用（System Events 需辅助功能授权，下一片）。
 *  · 传输：base64-JSON WS 帧（与 cu-watch/browser-watch 载荷同形
 *    {data, metadata:{width,height,timestampMs,format}}）。带宽取舍：q60 1080p
 *    ≈ 80-150KB/帧；泵 200ms + FNV 去重（静屏≈零流量）。升级位：binary-WS
 *    （-33%）→ WebRTC（-70%+，亚 100ms）。
 *  · 帧率/延迟读数见回执；`computerControl.allowInput=false` 时路由拒输入帧。
 * ═══════════════════════════════════════════════════════════════════════════ */
final class PcScreenSession private[desktop] (
  private val proc: Option[Process],
  private val writer: Option[BufferedWriter],
  private val replies: Option[LinkedBlockingQueue[String]],
  private val isWindows: Boolean,
  private val tmpDir: Option[Path]
):
  @volatile private var closed = false

  final case class Frame(width: Int, height: Int, jpegB64: String, timestampMs: Long)

  /** 采一帧（阻塞；泵线程调用方控制节流）。 */
  def shoot(): Either[String, Frame] =
    if closed then Left("screen-closed")
    else if isWindows then
      (writer, replies) match
        case (Some(w), Some(q)) =>
          try
            w.synchronized {
              w.write("SHOT\n")
              w.flush()
            }
            Option(q.poll(10, TimeUnit.SECONDS)) match
              case Some(line) if line.startsWith("OK ") =>
                line.split(" ", 4) match
                  case Array("OK", ws, hs, b64) if b64.nonEmpty && ws.toIntOption.exists(_ > 0) =>
                    Right(Frame(ws.toInt, hs.toInt, b64, System.currentTimeMillis()))
                  case _ => Left("screen-frame-bad")
              case Some(line) => Left(s"screen-error: $line")
              case None => Left("screen-timeout")
          catch case _: Throwable => Left("screen-io-error")
        case _ => Left("screen-worker-missing")
    else shootMac()

  private def shootMac(): Either[String, Frame] =
    tmpDir match
      case None => Left("screen-tmp-missing")
      case Some(dir) =>
        try
          val f = Files.createTempFile(dir, "pc-screen-", ".jpg")
          try
            val pb = new ProcessBuilder("screencapture", "-x", "-t", "jpg", f.toString)
            pb.redirectErrorStream(true)
            val p = pb.start()
            p.getInputStream.readAllBytes()
            if !p.waitFor(8, TimeUnit.SECONDS) then Left("screen-capture-timeout")
            else if !Files.exists(f) then Left("screen-capture-missing")
            else
              val bytes = Files.readAllBytes(f)
              if bytes.isEmpty then Left("screen-capture-empty")
              else Right(Frame(0, 0, Base64.getEncoder.encodeToString(bytes), System.currentTimeMillis()))
          finally Files.deleteIfExists(f)
        catch case _: Throwable => Left("screen-mac-error")

  /** 输入回注（Windows 腿；帧内坐标 → 本方法前已换算为屏幕坐标）。 */
  def inject(cmd: PcControl.InputCommand, screenOffset: (Int, Int)): Either[String, Unit] =
    if closed then Left("screen-closed")
    else if !isWindows then Left("input-disabled-mac")
    else
      writer match
        case Some(w) =>
          // 键盘腿：SendKeys managed 形（keydown 才有形；keyup/不支持键 → 静默丢）。
          val line: Option[String] = cmd match
            case PcControl.MouseInput(x, y, button, action) =>
              Some(s"MOUSE ${screenOffset._1 + x} ${screenOffset._2 + y} $button $action")
            case PcControl.WheelInput(d) => Some(s"WHEEL $d")
            case PcControl.KeyInput(code, down, shift, ctrl, alt) =>
              PcControl.sendKeysFromJs(code, down, shift, ctrl, alt).map { form =>
                "KEYS " + Base64.getEncoder.encodeToString(form.getBytes(StandardCharsets.UTF_8))
              }
          line match
            case Some(l) =>
              try
                w.synchronized {
                  w.write(l + "\n")
                  w.flush()
                }
                Right(())
              catch case _: Throwable => Left("input-io-error")
            case None => Right(())
        case None => Left("screen-worker-missing")

  def close(): Unit =
    if !closed then
      closed = true
      writer.foreach { w =>
        try
          w.synchronized {
            w.write("QUIT\n")
            w.flush()
          }
        catch case _: Throwable => ()
      }
      proc.foreach { p =>
        if !p.waitFor(2, TimeUnit.SECONDS) then p.destroyForcibly()
      }

  /** 虚拟屏原点（帧内坐标换算屏幕绝对坐标用；mac 返回 (0,0)）。 */
  def screenOffset: (Int, Int) = if isWindows then PcScreenSession.queryVirtualScreenOrigin() else (0, 0)

end PcScreenSession

object PcScreenSession:

  /** 采集/注入 worker 起动命令行（-EncodedCommand UTF-16LE，同 DesktopObserve 编码纪律）。 */
  private[desktop] def commandLineWindows(script: String): List[String] =
    List(
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Base64.getEncoder.encodeToString(script.getBytes(StandardCharsets.UTF_16LE))
    )

  def open(): IO[Either[String, PcScreenSession]] = IO.blocking {
    if OsFamily.isWindows then openWindows() else openMac()
  }

  private def openWindows(): Either[String, PcScreenSession] =
    val replies = new LinkedBlockingQueue[String]()
    val proc =
      val pb = new ProcessBuilder(commandLineWindows(ScreenWorkerScript)*)
      pb.redirectErrorStream(false)
      pb.start()
    val writer = new BufferedWriter(new OutputStreamWriter(proc.getOutputStream, StandardCharsets.UTF_8))
    // 就绪探测：首帧即握手（worker 起动 ~1s；SHOT 阻塞至首帧返回）。
    val session = new PcScreenSession(Some(proc), Some(writer), Some(replies), isWindows = true, tmpDir = None)
    Right(session)

  private def openMac(): Either[String, PcScreenSession] =
    val dir = Files.createTempDirectory("pc-screen-mac-")
    Right(new PcScreenSession(None, None, None, isWindows = false, tmpDir = Some(dir)))

  /** 虚拟屏原点查询（单次进程；结果会话内缓存由调用方处理）。 */
  def queryVirtualScreenOrigin(): (Int, Int) =
    try
      val pb = new ProcessBuilder(
        "powershell",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$vs=[System.Windows.Forms.SystemInformation]::VirtualScreen; Add-Type -AssemblyName System.Windows.Forms | Out-Null; $vs=[System.Windows.Forms.SystemInformation]::VirtualScreen; Write-Output ('ORIGIN ' + $vs.X + ' ' + $vs.Y)"
      )
      pb.redirectErrorStream(true)
      val p = pb.start()
      val out = new String(p.getInputStream.readAllBytes(), StandardCharsets.UTF_8)
      p.waitFor(10, TimeUnit.SECONDS)
      out.linesIterator.find(_.startsWith("ORIGIN ")) match
        case Some(line) =>
          line.split(" ") match
            case Array(_, xs, ys) => (xs.trim.toIntOption.getOrElse(0), ys.trim.toIntOption.getOrElse(0))
            case _ => (0, 0)
        case None => (0, 0)
    catch case _: Throwable => (0, 0)

  // ── Windows 采集+注入 worker 脚本（静态单源；单测做红线断言）──────────────

  val ScreenWorkerScript: String =
    """Add-Type -AssemblyName System.Drawing;
      |Add-Type -AssemblyName System.Windows.Forms;
      |$cs = @'
      |using System;
      |using System.Runtime.InteropServices;
      |public static class CUWinPc {
      |  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
      |  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint n, INPUT[] p, int size);
      |  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
      |  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public MOUSEINPUT mi; }
      |  public const uint MOVE = 0x0001; public const uint LEFTDOWN = 0x0002; public const uint LEFTUP = 0x0004;
      |  public const uint RIGHTDOWN = 0x0008; public const uint RIGHTUP = 0x0010; public const uint MIDDOWN = 0x0020; public const uint MIDUP = 0x0040;
      |  public const uint WHEEL = 0x0800;
      |  public static bool SendMouse(uint flags, uint data) {
      |    var inp = new INPUT[1]; inp[0].type = 0; inp[0].mi.dwFlags = flags; inp[0].mi.mouseData = data;
      |    return SendInput(1, inp, Marshal.SizeOf(typeof(INPUT))) == 1;
      |  }
      |}
      |'@;
      |Add-Type -TypeDefinition $cs | Out-Null;
      |function Get-JpegFrame {
      |  $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen;
      |  $bmp = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height);
      |  $g = [System.Drawing.Graphics]::FromImage($bmp);
      |  try {
      |    $g.CopyFromScreen($vs.X, $vs.Y, 0, 0, (New-Object System.Drawing.Size($vs.Width, $vs.Height)));
      |    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1;
      |    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1);
      |    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]60);
      |    $ms = New-Object System.IO.MemoryStream;
      |    try { $bmp.Save($ms, $codec, $ep); return ("OK {0} {1} {2}" -f $vs.Width, $vs.Height, [System.Convert]::ToBase64String($ms.ToArray())) }
      |    finally { $ms.Dispose() }
      |  } finally { $g.Dispose(); $bmp.Dispose() }
      |}
      |while ($true) {
      |  $line = [Console]::In.ReadLine();
      |  if ($null -eq $line) { break }
      |  $line = $line.Trim();
      |  if ($line.Length -eq 0) { continue }
      |  $sp = $line.IndexOf(' ');
      |  $verb = if ($sp -ge 0) { $line.Substring(0, $sp) } else { $line };
      |  $arg = if ($sp -ge 0) { $line.Substring($sp + 1) } else { '' };
      |  switch ($verb) {
      |    'SHOT'  { Write-Output (Get-JpegFrame); [Console]::Out.Flush() }
      |    'MOUSE' {
      |      $p = $arg.Split(' ');
      |      $x = [int]$p[0]; $y = [int]$p[1]; $btn = $p[2]; $act = $p[3];
      |      if ($act -eq 'move') { [CUWinPc]::SendMouse([CUWinPc]::MOVE, 0) | Out-Null }
      |      [CUWinPc]::SetCursorPos($x, $y) | Out-Null;
      |      if ($act -eq 'down' -and $btn -eq 'left')   { [CUWinPc]::SendMouse([CUWinPc]::LEFTDOWN, 0) | Out-Null }
      |      if ($act -eq 'up'   -and $btn -eq 'left')   { [CUWinPc]::SendMouse([CUWinPc]::LEFTUP, 0) | Out-Null }
      |      if ($act -eq 'down' -and $btn -eq 'right')  { [CUWinPc]::SendMouse([CUWinPc]::RIGHTDOWN, 0) | Out-Null }
      |      if ($act -eq 'up'   -and $btn -eq 'right')  { [CUWinPc]::SendMouse([CUWinPc]::RIGHTUP, 0) | Out-Null }
      |      if ($act -eq 'down' -and $btn -eq 'middle') { [CUWinPc]::SendMouse([CUWinPc]::MIDDOWN, 0) | Out-Null }
      |      if ($act -eq 'up'   -and $btn -eq 'middle') { [CUWinPc]::SendMouse([CUWinPc]::MIDUP, 0) | Out-Null }
      |    }
      |    'WHEEL' {
      |      $d = [int]$arg;
      |      $d = [Math]::Max(-2400, [Math]::Min(2400, $d));
      |      [CUWinPc]::SendMouse([CUWinPc]::WHEEL, [uint32]($d -band 0xFFFFFFFF)) | Out-Null;
      |    }
      |    'KEYS'  {
      |      $k = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($arg));
      |      [System.Windows.Forms.SendKeys]::SendWait($k) | Out-Null;
      |    }
      |    'QUIT'  { break }
      |  }
      |}""".stripMargin

end PcScreenSession
