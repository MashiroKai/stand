package nebflow.core.desktop

import cats.effect.IO
import nebflow.shared.OsFamily

import java.io.{InputStream, OutputStream}
import java.nio.charset.StandardCharsets

/* ═══════════════════════════════════════════════════════════════════════════
 * 电脑控制·终端 PTY 会话（2026-12-23 批）。
 *
 * 选型（MVP，本机实测后定案——证据见 .stand/tmp/wt-computer-control/evidence/）：
 *  · Windows：**`conhost.exe --headless -- <shell>`**——conhost 自带 ConPTY 桥，
 *    stdio 进、VT 流出（实测 echo 回显/prompt/VT 序列全真， exit 0）。零 C#、
 *    零新依赖；开窗尺寸走 `--width/--height`。本机实机的 CreatePseudoConsole
 *    C# worker 路线（Add-Type P/Invoke）已试做并在子进程附着腿搁浅，按
 *    「删优先」整体退役。升级位：JNA 进程内 ConPTY（带 ResizePseudoConsole）。
 *  · macOS：`script -q -F /dev/null <shell>` 桥 PTY（零依赖，raw 字节泵同构）。
 *  · 远端 resize：MVP=仅开窗尺寸；开会后 resize 为 no-op（前后端仍协商尺寸，
 *    视觉自适应；真·远端 resize 并入上述升级位）。
 *  · 会话生命周期：一个 WS 连接 = 一个会话；断开即 destroyForcibly；重连 = 新会话
 *    （无 attach 恢复，升级位：滚动缓冲回放）。
 *  · 单测零真实 spawn：命令行构造/协议常量为纯函数 + 静态断言。
 * ═══════════════════════════════════════════════════════════════════════════ */
final class PcTerminalSession private[desktop] (
  val shell: String,
  onOutput: Array[Byte] => Unit,
  onExit: Int => Unit,
  private val proc: Process
):
  @volatile private var closed = false

  /** 写入用户键入（原始字节；PTY 负责回显/行 discipline）。 */
  def write(bytes: Array[Byte]): Either[String, Unit] =
    if closed then Left("terminal-closed")
    else
      try
        synchronized {
          val os: OutputStream = proc.getOutputStream
          os.write(bytes)
          os.flush()
        }
        Right(())
      catch case _: Throwable => Left("terminal-write-failed")

  /** 远端 resize（MVP no-op；开窗尺寸见 windowsCommand）。 */
  def resize(cols: Int, rows: Int): Either[String, Unit] = Right(())

  /** 幂等关闭：直接强杀进程树根（conhost/script 桥；子 shell 随 pty 断开终止）。 */
  def close(): Unit =
    if !closed then
      closed = true
      try proc.destroyForcibly()
      catch case _: Throwable => ()

end PcTerminalSession

object PcTerminalSession:

  /** shell → 命令行（Windows 腿，经 conhost --headless 桥）。 */
  def shellCommandLine(shell: String): String = shell match
    case "powershell" => "powershell.exe -NoLogo"
    case "cmd" => "cmd.exe"
    case other => other // 白名单已在 PcControl.normalizeShell 收口

  /** Windows PTY 桥：conhost --headless + 开窗尺寸。 */
  def windowsCommand(shell: String, cols: Int, rows: Int): List[String] =
    List(
      "conhost.exe",
      "--headless",
      "--width",
      cols.toString,
      "--height",
      rows.toString,
      "--",
      shellCommandLine(shell)
    )

  /** macOS 腿：script(1) 桥 PTY；`-F /dev/null` 流式直通不落盘。 */
  def macCommand(shell: String): List[String] =
    val sh = if shell == "zsh" then "/bin/zsh" else "/bin/bash"
    List("/usr/bin/script", "-q", "-F", "/dev/null", sh)

  /**
   * 打开会话（开窗尺寸 cols×rows）。输出从 onOutput 流入（读线程回调）；EOF/退出
   * 回调 onExit。调用方（路由）自行转 IO 队列。
   */
  def open(
    shell: String,
    cols: Int,
    rows: Int,
    onOutput: Array[Byte] => Unit,
    onExit: Int => Unit
  ): IO[Either[String, PcTerminalSession]] = IO.blocking {
    try
      val cmd = if OsFamily.isWindows then windowsCommand(shell, cols, rows) else macCommand(shell)
      val pb = new ProcessBuilder(cmd*)
      pb.redirectErrorStream(false)
      val proc = pb.start()
      // stderr 泄流防堵（丢弃；诊断需求见下一片）。
      val errT = new Thread(() =>
        try
          val buf = new Array[Byte](4096)
          val es: InputStream = proc.getErrorStream
          while es.read(buf) >= 0 do ()
        catch case _: Throwable => ()
      )
      errT.setDaemon(true)
      errT.setName("pc-terminal-stderr")
      errT.start()
      val t = new Thread(() =>
        try
          val in: InputStream = proc.getInputStream
          val buf = new Array[Byte](65536)
          var n = in.read(buf)
          while n >= 0 do
            if n > 0 then onOutput(java.util.Arrays.copyOf(buf, n))
            n = in.read(buf)
          onExit(0)
        catch case _: Throwable => onExit(-1)
      )
      t.setDaemon(true)
      t.setName("pc-terminal-reader")
      t.start()
      if OsFamily.isWindows then Right(new PcTerminalSession(shell, onOutput, onExit, proc))
      else
        Thread.sleep(150) // script(1) 就绪窗口
        if proc.isAlive then Right(new PcTerminalSession(shell, onOutput, onExit, proc))
        else Left("script-bridge-exited")
    catch case e: Throwable => Left(s"terminal-spawn-failed: ${e.getMessage}")
  }

end PcTerminalSession
