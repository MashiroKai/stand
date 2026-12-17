package nebflow.core.tools

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.shared.NebflowLogger

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.TimeUnit

class ScriptTool(config: ExternalToolConfig, val toolDir: os.Path) extends Tool:
  private val logger = NebflowLogger(getClass)

  val name = config.name
  val description = config.description
  val inputSchema = config.inputSchema

  private def drainThread(stream: java.io.InputStream, sink: ByteArrayOutputStream, label: String): Thread =
    val runnable: Runnable = () =>
      try
        val buf = new Array[Byte](8192)
        var n = stream.read(buf)
        while n >= 0 do
          if n > 0 then sink.write(buf, 0, n)
          n = stream.read(buf)
        stream.close()
      catch case _: Exception => ()
    val t = new Thread(runnable, label)
    t.setDaemon(true)
    t.start()
    t

  def call(input: JsonObject, ctx: ToolContext): IO[Either[ToolError, String]] =
    val jsonInput = Json.fromJsonObject(input).noSpaces
    logger.info(s"ScriptTool executing", "name" -> config.name, "command" -> config.command) *>
      IO.blocking {
        val pb = ProcessBuilder("sh", "-c", config.command)
        pb.directory(new java.io.File(ctx.projectRoot))
        // TOOL_DIR points at the directory holding this tool's config file,
        // so commands can reference relative resources, e.g.
        //   "command": "python3 $TOOL_DIR/analyze.py"
        pb.environment().put("TOOL_DIR", toolDir.toString)
        pb.redirectErrorStream(false)
        val process = pb.start()
        try
          // Write JSON input to stdin.
          // 子进程可能不读 stdin 就结束（`printf`/`exit` 这类即刻返回的命令）——此时
          // JDK 进程回收线程已关掉父侧 stdin 管道：写入抛 IOException("Stream closed")。
          // 这不是脚本失败：脚本的权威结局是退出码 + stdout/stderr。故写入失败只留痕
          // 不判败，真实结局一律由退出码分支给。
          val stdinNotWritable: Option[String] =
            try
              val stdin = process.getOutputStream
              stdin.write(jsonInput.getBytes(StandardCharsets.UTF_8))
              stdin.close()
              None
            catch
              case e: java.io.IOException =>
                logger.warn(
                  "script stdin not writable (child exited without reading it) — outcome taken from exit code/streams",
                  "name" -> config.name,
                  "reason" -> e.getMessage
                )
                Some(e.getMessage)
            finally
              try process.getOutputStream.close()
              catch case _: java.io.IOException => ()

          // 2026-12-17 修复：stdout/stderr 从启动起并发排空，不再等 waitFor 之后才读
          // （旧实现大输出可填满管道：子进程等 Java 读、Java 等子进程退，直到超时）。
          val outBuf = new ByteArrayOutputStream()
          val errBuf = new ByteArrayOutputStream()
          val outT = drainThread(process.getInputStream, outBuf, "script-stdout-reader")
          val errT = drainThread(process.getErrorStream, errBuf, "script-stderr-reader")

          val finished = process.waitFor(math.max(1, config.timeoutSeconds).toLong, TimeUnit.SECONDS)
          if !finished then
            // 超时真正生效：杀进程树（不只根进程）+ 收尾读线程。
            nebflow.core.util.ProcessTree.killProcessTreeNow(process)
            outT.join(1000L)
            errT.join(1000L)
            Left(
              ToolError(
                s"Script '${config.name}' timed out after ${config.timeoutSeconds}s — process tree terminated. " +
                  "Check the script for blocking reads/stdin waits or reduce the work per call."
              )
            )
          else
            val exitCode = process.exitValue()
            outT.join(2000L)
            errT.join(2000L)
            if exitCode == 0 then Right(outBuf.toString(StandardCharsets.UTF_8))
            else
              val stderr = errBuf.toString(StandardCharsets.UTF_8)
              // 空 stderr 时补一条可描述的结局（退出码 + stdin 不可写原因），不留空错误文本。
              val msg =
                if stderr.trim.nonEmpty then stderr
                else
                  val base = s"Script '${config.name}' exited with code $exitCode"
                  stdinNotWritable.fold(base)(r => s"$base (stdin not writable: $r)")
              Left(ToolError(msg))
        finally if process.isAlive then nebflow.core.util.ProcessTree.killProcessTreeNow(process)
      }.handleError(e => Left(ToolError(s"Script execution failed: ${e.getMessage}")))
  end call

  def summarize(input: JsonObject): String = s"${config.name}(...)"

  def summarizeResult(input: JsonObject, result: String): String = s"${config.name} completed"
end ScriptTool
