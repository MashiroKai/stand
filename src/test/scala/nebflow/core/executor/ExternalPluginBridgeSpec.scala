package nebflow.core.executor

import cats.effect.std.Dispatcher
import cats.effect.unsafe.implicits.global
import cats.effect.{IO, Ref, Resource}
import cats.syntax.all.*
import io.circe.Json
import io.circe.parser.parse
import munit.CatsEffectSuite
import nebflow.actor.ActorSystem
import nebflow.agent.{AgentLibrary, SharedResources, SubAgentTaskStore}
import nebflow.core.jev.{JevAllocation, PluginAllocator}
import nebflow.core.mcp.McpTool
import nebflow.core.plugin.PluginRegistry
import nebflow.core.task.FileTaskStore
import nebflow.core.tools.FileLockManager
import nebflow.core.{FileChangeTracker, RateLimiter, SessionStore}
import nebflow.db.DbHost
import nebflow.llm.ModelCandidate
import nebflow.shared.{McpServerConfig, Message, MessageRole, PathUtil, ThinkingConfig}

import scala.concurrent.duration.*

/**
 * 外置执行器接插件一期（A–D）验收：
 *   - 任务书两块组装与 24 KB / 16 KB 上限裁剪（保留开头与标题行、留痕；无插件两块都不出现）；
 *   - mcp-config 生成：仅全部工具显式 `readOnlyHint=true` 的 stdio 服务端进入配置与允许清单，
 *     写类/未声明/非 stdio 一律排除；
 *   - 允许清单合并：追加只读 MCP 工具 + `mcp_call`，空清单不追加任何参数；
 *   - 临时 mcp-config 文件落盘仅当前用户可读、会话终态/取消后删除；
 *   - 插件服务端子进程（CLI 派生）随会话退出被回收，无孤儿；
 *   - 卡片/详情实时输出条事实行「已接入 N 个只读插件工具」。
 */
class ExternalPluginBridgeSpec extends CatsEffectSuite:

  override val munitIOTimeout: FiniteDuration = 90.seconds

  private val isWindows = sys.props.getOrElse("os.name", "").toLowerCase.contains("win")

  private def pythonExe: String =
    val candidates = if isWindows then List("python.exe", "python3.exe", "python") else List("python3", "python")
    val lookup = if isWindows then "where" else "which"
    candidates
      .flatMap { c =>
        scala.util
          .Try(os.proc(lookup, c).call(cwd = os.pwd, check = false, stderr = os.Pipe))
          .toOption
          .filter(_.exitCode == 0)
          .flatMap(_.out.text().linesIterator.find(_.trim.nonEmpty))
          .map(_.trim.replace("\\", "/"))
      }
      .headOption
      .getOrElse(candidates.head)

  private def withRoot[A](f: os.Path => IO[A]): IO[A] =
    Resource
      .make(IO.blocking {
        val original = PathUtil.dataRoot
        val root = os.temp.dir(prefix = "external-plugin-bridge-")
        PathUtil.setDataRoot(root)
        PluginRegistry.invalidateCache()
        // 同 JVM 其它 suite 可能留下了生产分配面（SharedResources 构造会安装），
        // 每个用例从「未安装」的干净分配面起步，需要 stub 的用例自行安装。
        PluginAllocator.clear()
        (original, root)
      }) { case (original, root) =>
        IO.blocking {
          PluginAllocator.clear()
          PluginRegistry.invalidateCache()
          DbHost.release(root.toNIO)
          PathUtil.setDataRoot(original)
          os.remove.all(root)
        }.handleError(_ => ())
      }
      .use(r => f(r._2))

  private def resources(root: os.Path): Resource[IO, SharedResources] =
    for
      dispatcher <- Dispatcher.parallel[IO]
      system <- Resource.make(IO(ActorSystem("external-plugin-bridge")))(_.stopAll)
      shared <- Resource.eval {
        for
          rateLimiter <- RateLimiter.create()
          tracker <- FileChangeTracker.create(root.toString)
          fileLocks <- FileLockManager.create
          thinking <- Ref.of[IO, ThinkingConfig](ThinkingConfig())
          models <- Ref.of[IO, Map[String, ModelCandidate]](Map.empty)
          muted <- Ref.of[IO, Boolean](false)
        yield SharedResources(
          llm = null,
          dispatcher = dispatcher,
          sessionStore = SessionStore(root / "sessions", root / "tasks"),
          projectRoot = root,
          thinkingConfigRef = thinking,
          rateLimiter = rateLimiter,
          fileChangeTracker = tracker,
          contextWindow = 100_000,
          agentLibrary = new AgentLibrary(root / "agents"),
          taskStore = FileTaskStore,
          historyArchiver = null,
          fileLockManager = fileLocks,
          sessionModelOverrides = models,
          providerRegistry = null,
          healthMonitor = null,
          actorSystem = system,
          subAgentTaskStore = new SubAgentTaskStore(root / "subagent-tasks"),
          voiceMutedRef = muted
        )
      }
    yield shared

  private def installAllocator(names: List[String]): Unit =
    PluginAllocator.install(
      new PluginAllocator.Face:
        def allocatePlugins(
          subject: String,
          taskText: String,
          catalog: List[nebflow.core.jev.CatalogEntry]
        ): IO[PluginAllocator.PluginAllocationResult] =
          IO.pure(
            PluginAllocator.PluginAllocationResult(
              JevAllocation.Allocated(names),
              Some(PluginAllocator.AllocationVia.LlmFallback)
            )
          )
    )

  private def writePlugin(
    root: os.Path,
    name: String,
    pluginMd: String,
    mcpServersJson: Option[String] = None,
    toolsExtension: Option[List[String]] = None
  ): os.Path =
    val dir = root / "plugins" / name
    os.makeDir.all(dir)
    os.write.over(
      dir / "plugin.json",
      s"""{"$$schema":"${PluginRegistry.CanonicalSchema}","name":"$name","version":"1.0.0","description":"$name fixture"}""",
      createFolders = true
    )
    os.write.over(dir / "Plugin.md", pluginMd, createFolders = true)
    mcpServersJson.foreach { servers =>
      os.write.over(
        dir / "mcp.json",
        s"""{"$$schema":"${PluginRegistry.CanonicalMcpSchema}","mcpServers":$servers}""",
        createFolders = true
      )
    }
    toolsExtension.foreach { tools =>
      os.makeDir.all(dir / "org.nebflow")
      os.write.over(dir / "org.nebflow" / "tools.json", s"""{"tools":[${tools.map(t => s""""$t"""").mkString(",")}]}""")
    }
    PluginRegistry.invalidateCache()
    dir

  private def readOnlyMcpScript: String =
    """import sys, json
      |def send(obj):
      |    sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()
      |for line in sys.stdin:
      |    line = line.strip()
      |    if not line: continue
      |    req = json.loads(line)
      |    method = req.get("method"); rid = req.get("id")
      |    if method == "initialize":
      |        send({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"ro-fixture","version":"0.1.0"}}})
      |    elif method == "notifications/initialized":
      |        pass
      |    elif method == "tools/list":
      |        send({"jsonrpc":"2.0","id":rid,"result":{"tools":[
      |          {"name":"read_file","description":"Read-only fixture tool","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":True}},
      |          {"name":"list_items","description":"Read-only list","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":True}}
      |        ]}})
      |    elif rid is not None:
      |        send({"jsonrpc":"2.0","id":rid,"error":{"code":-32601,"message":"method not found"}})
      |""".stripMargin

  private def writeMcpScript: String =
    """import sys, json
      |def send(obj):
      |    sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()
      |for line in sys.stdin:
      |    line = line.strip()
      |    if not line: continue
      |    req = json.loads(line)
      |    method = req.get("method"); rid = req.get("id")
      |    if method == "initialize":
      |        send({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{}},"serverInfo":{"name":"wr-fixture","version":"0.1.0"}}})
      |    elif method == "notifications/initialized":
      |        pass
      |    elif method == "tools/list":
      |        send({"jsonrpc":"2.0","id":rid,"result":{"tools":[
      |          {"name":"write_file","description":"Write fixture tool","inputSchema":{"type":"object"}},
      |          {"name":"read_file","description":"Read fixture tool","inputSchema":{"type":"object"},"annotations":{"readOnlyHint":True}}
      |        ]}})
      |    elif rid is not None:
      |        send({"jsonrpc":"2.0","id":rid,"error":{"code":-32601,"message":"method not found"}})
      |""".stripMargin

  private val cscExe: Option[String] =
    val candidates = List(
      "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe",
      "C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe"
    )
    candidates.find(p => os.isFile(os.Path(p, os.root)))

  private def writeFakeCli(
    dir: os.Path,
    record: os.Path,
    pidFile: os.Path,
    gated: os.Path,
    childPid: os.Path
  ): os.Path =
    val recordPath = record.toString.replace("\\", "/")
    val pidPath = pidFile.toString.replace("\\", "/")
    val gatePath = gated.toString.replace("\\", "/")
    val childPath = childPid.toString.replace("\\", "/")
    if isWindows then
      // Windows：.cmd 包装经 cmd.exe 会被 < > " 与换行破坏参数（实测），改用 csc 编译的
      // 小型 PE 夹具（直接经 CreateProcess 收 argv，保真）。缺 csc 则跳过该活体用例。
      val csc = cscExe match
        case Some(p) => p
        case None =>
          assume(false, "Windows live fixture requires csc.exe")
          ""
      val cs = dir / "fake_cli.cs"
      os.write.over(
        cs,
        s"""using System;
           |using System.IO;
           |using System.Text;
           |using System.Diagnostics;
           |using System.Threading;
           |class FakeCli {
           |  const string Record = @"$recordPath";
           |  const string PidFile = @"$pidPath";
           |  const string Gate = @"$gatePath";
           |  const string ChildPid = @"$childPath";
           |  static char BS = (char)92;
           |  static char Q = (char)34;
           |  static string Esc(string s) {
           |    var sb = new StringBuilder();
           |    foreach (var c in s) {
           |      if (c == BS) sb.Append(BS).Append(BS);
           |      else if (c == Q) sb.Append(BS).Append(Q);
           |      else if (c == (char)10) sb.Append(BS).Append('n');
           |      else if (c == (char)13) sb.Append(BS).Append('r');
           |      else if (c == (char)9) sb.Append(BS).Append('t');
           |      else sb.Append(c);
           |    }
           |    return sb.ToString();
           |  }
           |  static string Qs(string s) { return Q + s + Q; }
           |  static int Main(string[] args) {
           |    if (args.Length > 0 && args[0] == "--child") { Thread.Sleep(120000); return 0; }
           |    var json = new StringBuilder("[");
           |    for (int i = 0; i < args.Length; i++) {
           |      if (i > 0) json.Append(",");
           |      json.Append(Qs(Esc(args[i])));
           |      if (args[i] == "--mcp-config" && i + 1 < args.Length) {
           |        File.WriteAllText(Record + ".cfg", File.ReadAllText(args[i + 1], Encoding.UTF8), new UTF8Encoding(false));
           |        File.WriteAllText(Record + ".cfg_exists", "1");
           |      }
           |    }
           |    json.Append("]");
           |    File.WriteAllText(Record, json.ToString(), new UTF8Encoding(false));
           |    var self = Process.GetCurrentProcess().MainModule.FileName;
           |    var psi = new ProcessStartInfo(self, "--child") { UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden };
           |    var child = Process.Start(psi);
           |    File.WriteAllText(ChildPid, child.Id.ToString());
           |    File.WriteAllText(PidFile, Process.GetCurrentProcess().Id.ToString());
           |    var deadline = DateTime.UtcNow.AddSeconds(10);
           |    while (File.Exists(Gate) && DateTime.UtcNow < deadline) Thread.Sleep(50);
           |    Thread.Sleep(400);
           |    Console.WriteLine("{" + Qs("type") + ":" + Qs("system") + "," + Qs("subtype") + ":" + Qs("init") + "," + Qs("session_id") + ":" + Qs("fake-qoder-session") + "}");
           |    Console.WriteLine("{" + Qs("type") + ":" + Qs("assistant") + "," + Qs("message") + ":{" + Qs("id") + ":" + Qs("m1") + "," + Qs("content") + ":[{" + Qs("type") + ":" + Qs("text") + "," + Qs("text") + ":" + Qs("done") + "}]}}");
           |    Console.WriteLine("{" + Qs("type") + ":" + Qs("result") + "," + Qs("subtype") + ":" + Qs("success") + "," + Qs("is_error") + ":false," + Qs("result") + ":" + Qs("done") + "}");
           |    Console.Out.Flush();
           |    return 0;
           |  }
           |}
           |""".stripMargin
      )
      val exe = dir / "fake_cli.exe"
      val res = os.proc(csc, "/nologo", s"/out:${exe.toString}", cs.toString).call(stdout = os.Pipe, stderr = os.Pipe)
      assert(res.exitCode == 0, s"csc fixture build failed: ${res.err.trim()}")
      exe
    else
      val py = dir / "fake_cli.py"
      os.write.over(
        py,
        s"""import sys, os, json, subprocess, time
           |RECORD = r"$recordPath"
           |PIDFILE = r"$pidPath"
           |GATE = r"$gatePath"
           |CHILDPID = r"$childPath"
           |with open(RECORD, "w", encoding="utf-8") as f:
           |    json.dump(sys.argv[1:], f)
           |for i, a in enumerate(sys.argv):
           |    if a in ("--mcp-config",) and i + 1 < len(sys.argv):
           |        with open(RECORD + ".cfg", "w", encoding="utf-8") as f:
           |            f.write(open(sys.argv[i + 1], "r", encoding="utf-8").read())
           |        with open(RECORD + ".cfg_exists", "w", encoding="utf-8") as f:
           |            f.write("1")
           |child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"],
           |                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
           |with open(CHILDPID, "w", encoding="utf-8") as f:
           |    f.write(str(child.pid))
           |with open(PIDFILE, "w", encoding="utf-8") as f:
           |    f.write(str(os.getpid()))
           |deadline = time.time() + 10
           |while os.path.exists(GATE) and time.time() < deadline:
           |    time.sleep(0.05)
           |time.sleep(0.4)
           |print(json.dumps({"type":"system","subtype":"init","session_id":"fake-qoder-session"}), flush=True)
           |print(json.dumps({"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"done"}]}}), flush=True)
           |print(json.dumps({"type":"result","subtype":"success","is_error":False,"result":"done"}), flush=True)
           |""".stripMargin
      )
      val sh = dir / "fake_cli.sh"
      os.write.over(sh, s"""#!/bin/sh\nexec "$pythonExe" "$py" "$$@"\n""")
      os.perms.set(sh, "rwx------")
      sh

  private def pollUntil(label: String, timeout: FiniteDuration = 15.seconds)(check: IO[Boolean]): IO[Unit] =
    def loop: IO[Unit] =
      check.flatMap(ok => if ok then IO.unit else IO.sleep(50.millis) *> IO.defer(loop))
    loop.timeoutTo(timeout, IO.raiseError(new AssertionError(s"Timed out waiting for $label")))

  // ── 纯函数：注入块组装与上限裁剪 ──────────────────────────────────────

  test("blocks: injected-plugins caps keep opening + headings + marker; project-context caps at 16 KB; no empty tags") {
    val small = "<injected-plugins>\n<plugin name=\"p\">\n# Title\nsmall\n</plugin>\n</injected-plugins>"
    val (keptSmall, cutSmall) =
      ExternalPluginBridge.capInjectedPlugins(small, scala.collection.mutable.ListBuffer.empty)
    assertEquals(keptSmall, small)
    assert(!cutSmall)

    val body = (1 to 800).map(i => s"line $i padding padding padding").mkString("\n")
    val huge =
      s"""<injected-plugins>
         |<plugin name="big">
         |# Big Plugin
         |Opening description line.
         |## Section A
         |$body
         |## Section B
         |$body
         |</plugin>
         |</injected-plugins>""".stripMargin
    val notes = scala.collection.mutable.ListBuffer.empty[String]
    val (kept, cut) = ExternalPluginBridge.capInjectedPlugins(huge, notes)
    assert(cut)
    assert(ExternalPluginBridge.utf8Len(kept) <= ExternalPluginBridge.InjectedPluginsCapBytes)
    assert(kept.contains("<plugin name=\"big\">"), kept.take(200))
    assert(kept.contains("# Big Plugin"), kept.take(400))
    assert(kept.contains("## Section A"), kept.take(600))
    assert(kept.contains("truncated"), kept.takeRight(400))
    assert(kept.endsWith("</injected-plugins>"))
    assert(notes.nonEmpty)

    val bigAgents = (1 to 1200).map(i => s"agent rule $i with lots of text").mkString("\n")
    val (ctx, cutCtx) = ExternalPluginBridge.buildProjectContext(Some("proj-x"), "/w/root", Some(bigAgents))
    assert(cutCtx)
    assert(ctx.startsWith("<project-context>"))
    assert(ctx.endsWith("</project-context>"))
    assert(ctx.contains("project: proj-x"))
    assert(ctx.contains("workspace: /w/root"))
    assert(ctx.contains("truncated"))
    assert(ExternalPluginBridge.utf8Len(ctx) <= ExternalPluginBridge.ProjectContextCapBytes)

    val (headerOnly, cutHeader) = ExternalPluginBridge.buildProjectContext(Some("proj-x"), "/w/root", None)
    assert(!cutHeader)
    assert(headerOnly.contains("project: proj-x"))
    assert(!headerOnly.contains("truncated"))
  }

  test("blocks: `$`/backslash plugin bodies survive capInjectedPlugins literally (#5909 illegal group reference)") {
    // 回归锚（#5909）：函数式 replaceAllIn 的 replacer 返回串不加引号直送
    // Matcher.appendReplacement——`"$schema"` 的 `$` 曾使派发直接抛
    // "Illegal group reference"（stand-plugin-creator 全文 <8 KB 走 full 路径）。
    val dollarBody =
      """<injected-plugins>
        |<plugin name="spc">
        |Hard rules:
        |- `plugin.json` must carry `"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`
        |- env expansion `$1` and `$` and `$HOME` stay literal
        |- windows path `C:\Users\admin\.stand` and tail backslash `\`
        |</plugin>
        |</injected-plugins>""".stripMargin
    val (keptDollar, cutDollar) =
      ExternalPluginBridge.capInjectedPlugins(dollarBody, scala.collection.mutable.ListBuffer.empty)
    assert(!cutDollar)
    assertEquals(keptDollar, dollarBody) // 字节保持：`$`、`\`、尾 `\` 全部原样

    // 截断路径同样保真：标题行带 `$`，截断后保留的 heading 不得被组引用解释或吞字符
    val body = (1 to 800).map(i => s"padding line $i $$ \\").mkString("\n")
    val hugeDollar =
      s"""<injected-plugins>
         |<plugin name="bigd">
         |# Big $$Plugin
         |## $$schema section
         |$body
         |</plugin>
         |</injected-plugins>""".stripMargin
    val (keptBig, cutBig) =
      ExternalPluginBridge.capInjectedPlugins(hugeDollar, scala.collection.mutable.ListBuffer.empty)
    assert(cutBig)
    assert(keptBig.contains("## $schema section"), keptBig.take(300))
    assert(keptBig.contains("# Big $Plugin"), keptBig.take(300))
  }

  test("mcp-config rendering: only read-only stdio servers; empty plan yields no config and no allowed tools") {
    val ro = ExternalPluginBridge.McpServerPlan(
      serverKey = "plugin_ro_srv",
      plugin = "ro",
      server = "srv",
      command = "python",
      args = List("ro_mcp.py"),
      env = Map("PLUGIN_ROOT" -> "/plugins/ro"),
      cwd = Some("/plugins/ro"),
      tools = List("list_items", "read_file")
    )
    val plan = ExternalPluginBridge.Plan(
      pluginNames = List("ro"),
      allocationRecorded = true,
      allocationMode = Some("llm-fallback"),
      injectedBlock = "<injected-plugins></injected-plugins>",
      projectContextBlock = "",
      truncatedNotes = Nil,
      servers = List(ro),
      excluded = Nil,
      toolGrants = Nil
    )
    assertEquals(plan.allowedTools, List("mcp__plugin_ro_srv__list_items", "mcp__plugin_ro_srv__read_file", "mcp_call"))
    val cfg = parse(plan.configJson.getOrElse(fail("missing config"))).toOption.get
    val servers = cfg.hcursor.downField("mcpServers").downField("plugin_ro_srv")
    assertEquals(servers.downField("command").as[String].toOption, Some("python"))
    assertEquals(servers.downField("args").as[List[String]].toOption, Some(List("ro_mcp.py")))
    assertEquals(servers.downField("cwd").as[String].toOption, Some("/plugins/ro"))
    assert(!plan.configJson.getOrElse("").contains("write"))

    val empty = ExternalPluginBridge.Plan.empty
    assertEquals(empty.configJson, None)
    assertEquals(empty.allowedTools, Nil)
    assertEquals(empty.evidenceLine, "已接入 0 个只读插件工具")
    assert(
      ExternalPluginBridge.isReadOnlyServer(List(McpTool("read_file", readOnlyHint = true))),
      "explicit readOnlyHint is read-only"
    )
    assert(!ExternalPluginBridge.isReadOnlyServer(List(McpTool("write_file"))), "missing annotation is not read-only")
    assert(
      !ExternalPluginBridge.isReadOnlyServer(List(McpTool("read_file", readOnlyHint = true), McpTool("write_file"))),
      "mixed server is not read-only"
    )
    assert(
      !ExternalPluginBridge.isReadOnlyServer(List(McpTool("wipe", readOnlyHint = true, destructiveHint = true))),
      "destructive server is not read-only"
    )
    assert(!ExternalPluginBridge.isReadOnlyServer(Nil), "empty tool list is not proven read-only")
  }

  test("launch args: read-only tools merged into allowed list; empty list and no config produce zero extra flags") {
    val py = ExternalExecutor.QoderCn.launchArgsFor("t", None, None, ExternalExecutor.PluginLaunchArgs.empty)
    assertEquals(py, ExternalExecutor.QoderCn.launchArgs("t", None))
    val claudeEmpty =
      ExternalExecutor.ClaudeCode.launchArgsFor("t", None, None, ExternalExecutor.PluginLaunchArgs.empty)
    assertEquals(claudeEmpty, ExternalExecutor.ClaudeCode.launchArgs("t", None))
    assert(!py.contains("--mcp-config") && !py.contains("--strict-mcp-config"))

    val mcpTools = List("mcp__plugin_ro_srv__read_file", "mcp_call")
    val args = ExternalExecutor.QoderCn.launchArgsFor(
      "t",
      Some("sid-1"),
      Some("auto"),
      ExternalExecutor.PluginLaunchArgs(Some("/tmp/external-mcp.json"), mcpTools)
    )
    assert(
      args.containsSlice(List("--mcp-config", "/tmp/external-mcp.json", "--strict-mcp-config")),
      args.mkString(" ")
    )
    assertEquals(args.count(_ == "--allowed-tools"), 1, "must merge into the single existing allowed flag")
    val allowed = args(args.indexOf("--allowed-tools") + 1)
    assert(allowed.contains("Bash(git commit:*)"), allowed)
    assert(allowed.contains("mcp__plugin_ro_srv__read_file"), allowed)
    assert(allowed.contains("mcp_call"), allowed)
    assert(!allowed.contains("write"), allowed)
    assert(args.containsSlice(List("--resume", "sid-1")), args.mkString(" "))

    val claude = ExternalExecutor.ClaudeCode.launchArgsFor(
      "t",
      None,
      Some("sonnet"),
      ExternalExecutor.PluginLaunchArgs(Some("/tmp/c.json"), List("mcp__plugin_ro_srv__read_file"))
    )
    assert(claude.containsSlice(List("--mcp-config", "/tmp/c.json", "--strict-mcp-config")), claude.mkString(" "))
    assertEquals(claude.count(_ == "--allowedTools"), 1)
    assert(claude(claude.indexOf("--allowedTools") + 1).contains("mcp__plugin_ro_srv__read_file"))

    // codex / zcode 一期仅任务书注入，不接受 mcp-config/允许清单扩展
    val codex = ExternalExecutor.Codex.launchArgsFor(
      "t",
      None,
      None,
      ExternalExecutor.PluginLaunchArgs(Some("/tmp/x.json"), List("mcp__s__t"))
    )
    assertEquals(codex, ExternalExecutor.Codex.launchArgs("t", None))
    val zcode = ExternalExecutor.ZCode.launchArgsFor(
      "t",
      None,
      None,
      ExternalExecutor.PluginLaunchArgs(Some("/tmp/x.json"), List("mcp__s__t"))
    )
    assertEquals(zcode, ExternalExecutor.ZCode.launchArgs("t", None))
  }

  test("spawn plan: plugins allocated -> both blocks + read-only server only; no plugins -> no blocks at all") {
    withRoot { root =>
      val py = pythonExe
      os.write.over(root / "ro_mcp.py", readOnlyMcpScript)
      os.write.over(root / "wr_mcp.py", writeMcpScript)
      val ros = writePlugin(
        root,
        "ro",
        "# RO Plugin\n\nRead things.\n\n## Use\nUse it.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "ro_mcp.py").toString.replace("\\", "/")}"]}}"""
        )
      )
      val wrs = writePlugin(
        root,
        "wr",
        "# WR Plugin\n\nWrite things.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "wr_mcp.py").toString.replace("\\", "/")}"]}}"""
        ),
        toolsExtension = Some(List("WebFetch"))
      )
      val ws = root / "workspace"
      os.makeDir.all(ws)
      os.write.over(ws / "AGENTS.md", "# Project Rules\n\nAlways be careful.\n")
      for none <- ExternalPluginBridge.prepareForSpawnWith(
          "session-none",
          "plain task",
          Some("proj-x"),
          ws.toString,
          "qoder-cn",
          cfg => ExternalPluginBridge.probeServer(cfg)
        )
      yield
        assert(none.isRight, none.toString)
        val nonePlan = none.toOption.get
        // catalog has plugins, stub not installed => allocator Off => empty allocation -> no blocks
        assert(!nonePlan.injectedBlock.contains("<injected-plugins>"), nonePlan.injectedBlock)
        assertEquals(nonePlan.projectContextBlock, "")
        assertEquals(nonePlan.promptPrefix, "")
        assertEquals(nonePlan.configJson, None)
    }
  }

  test("spawn plan with allocated plugins: read-only server attached, write server excluded, blocks capped") {
    withRoot { root =>
      val py = pythonExe
      os.write.over(root / "ro_mcp.py", readOnlyMcpScript)
      os.write.over(root / "wr_mcp.py", writeMcpScript)
      writePlugin(
        root,
        "ro",
        "# RO Plugin\n\nRead things.\n\n## Use\nUse it.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "ro_mcp.py").toString.replace("\\", "/")}"]}}"""
        )
      )
      writePlugin(
        root,
        "wr",
        "# WR Plugin\n\nWrite things.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "wr_mcp.py").toString.replace("\\", "/")}"]}}"""
        ),
        toolsExtension = Some(List("WebFetch"))
      )
      val ws = root / "workspace"
      os.makeDir.all(ws)
      os.write.over(ws / "AGENTS.md", "# Project Rules\n\nAlways be careful.\n")
      installAllocator(List("ro", "wr"))
      ExternalPluginBridge
        .prepareForSpawnWith(
          "session-a",
          "use plugins",
          Some("proj-x"),
          ws.toString,
          "qoder-cn",
          cfg => ExternalPluginBridge.probeServer(cfg)
        )
        .map { result =>
          val plan = result.toOption.getOrElse(fail(s"plan failed: $result"))
          assert(plan.injectedBlock.contains("<injected-plugins>"), plan.injectedBlock)
          assert(plan.injectedBlock.contains("<plugin name=\"ro\">"), plan.injectedBlock)
          assert(plan.injectedBlock.contains("<plugin name=\"wr\">"), plan.injectedBlock)
          assert(plan.projectContextBlock.startsWith("<project-context>"), plan.projectContextBlock)
          assert(plan.projectContextBlock.contains("Always be careful."), plan.projectContextBlock)
          val prefix = plan.promptPrefix
          assert(prefix.indexOf("<injected-plugins>") < prefix.indexOf("<project-context>"))
          assertEquals(plan.pluginNames, List("ro", "wr"))
          assertEquals(plan.servers.map(_.serverKey), List("plugin_ro_srv"))
          assertEquals(
            plan.allowedTools,
            List("mcp__plugin_ro_srv__list_items", "mcp__plugin_ro_srv__read_file", "mcp_call")
          )
          assert(plan.excluded.exists(_.contains("wr/srv")), plan.excluded.toString)
          assertEquals(plan.toolGrants, List("WebFetch"))
          assert(!plan.allowedTools.exists(_.contains("WebFetch")))
          val cfg = parse(plan.configJson.getOrElse(fail("no config"))).toOption.get
          val names = cfg.hcursor.downField("mcpServers").keys.toList.flatten
          assertEquals(names, List("plugin_ro_srv"))
          assertEquals(plan.evidenceLine, "已接入 2 个只读插件工具")
        }
    }
  }

  // ── 集成：真 spawn（假 CLI）→ 两块注入 + mcp-config + 清理 + 子进程回收 ──

  test("spawn integration: qoder-cn argv carries mcp flags, task contains both blocks, config cleaned, child exits") {
    withRoot { root =>
      val py = pythonExe
      os.write.over(root / "ro_mcp.py", readOnlyMcpScript)
      os.write.over(root / "wr_mcp.py", writeMcpScript)
      writePlugin(
        root,
        "ro",
        "# RO Plugin\n\nRead things.\n\n## Use\nUse it.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "ro_mcp.py").toString.replace("\\", "/")}"]}}"""
        )
      )
      writePlugin(
        root,
        "wr",
        "# WR Plugin\n\nWrite things.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "wr_mcp.py").toString.replace("\\", "/")}"]}}"""
        )
      )
      val ws = root / "workspace"
      os.makeDir.all(ws)
      os.write.over(ws / "AGENTS.md", "# Project Rules\n\nPROJECT-CONTEXT-MARKER\n")
      val fixtureDir = root / "cli"
      os.makeDir.all(fixtureDir)
      val record = root / "argv.json"
      val cfgPath = os.Path(record.toString + ".cfg")
      val cfgExistsPath = os.Path(record.toString + ".cfg_exists")
      val pidFile = root / "cli.pid"
      val childPidFile = root / "child.pid"
      val gate = root / "gate"
      val cli = writeFakeCli(fixtureDir, record, pidFile, gate, childPidFile)
      resources(root).use { shared =>
        // SharedResources 构造会安装生产分配面（PluginAllocatorMachine），stub 必须在其后安装。
        installAllocator(List("ro", "wr"))
        val spec = ExternalSessionRunner.SpawnSpec(
          executorId = "qoder-cn",
          binPath = cli.toString,
          task = "original task text",
          title = "plugin bridge integration",
          workspace = ws.toString,
          project = Some("proj-x"),
          taskId = Some("42"),
          parentSessionId = "parent-plugin-bridge",
          rootSessionId = "parent-plugin-bridge",
          parentRef = None,
          wsSend = None,
          resources = shared
        )
        for
          spawned <- ExternalSessionRunner.spawn(spec)
          (sid, ack) <-
            spawned match
              case Left(err) => IO.raiseError(new AssertionError(s"spawn refused: $err"))
              case Right(v) => IO.pure(v)
          _ <- pollUntil("fake cli record")(
            IO.blocking(os.exists(record) && os.exists(childPidFile))
          )
          argvJson <- IO.blocking(os.read(record))
          cfgText <- IO.blocking(os.read(cfgPath))
          childPid <- IO.blocking(os.read(childPidFile).trim.toLong)
          _ <- pollUntil("terminal task state")(
            shared.subAgentTaskStore
              .findByTaskId(sid)
              .map(_.exists(t => t.executionStatus.contains("finished") && t.notificationPending.contains(false)))
          ).handleErrorWith { _ =>
            (
              shared.subAgentTaskStore.findByTaskId(sid),
              ExternalOutputStore.read(sid, 0L),
              shared.agentRegistry.get
            ).tupled
              .flatMap { case (row, out, reg) =>
                IO.raiseError(
                  new AssertionError(
                    s"terminal wait failed: row=$row output=${out.map(_.output).getOrElse("<none>")} registry=${reg.keys.toList}"
                  )
                )
              }
          }
          _ <- pollUntil("runner detach and child exit")(
            (
              shared.agentRegistry.get,
              IO.blocking {
                val h = ProcessHandle.of(childPid)
                !h.isPresent || !h.get().isAlive
              }
            ).mapN((registry, childDead) => !registry.contains(sid) && childDead)
          )
          output <- ExternalOutputStore.read(sid, 0L)
          _ <- pollUntil("mcp-config cleanup")(
            IO.blocking {
              val dir = root / "sessions" / sid
              !os.isDir(dir) || os
                .list(dir)
                .forall(p => !(p.last.endsWith(".json") && p.last.startsWith("external-mcp-")))
            }
          )
          configFiles <- IO.blocking {
            val dir = root / "sessions" / sid
            if os.isDir(dir) then
              os.list(dir).filter(p => p.last.endsWith(".json") && p.last.startsWith("external-mcp-")).toList
            else Nil
          }
          messages <- shared.sessionStore.loadMessagesForSession(sid)
        yield
          assert(ack.contains("已接入 2 个只读插件工具"), ack)
          assert(argvJson.contains("--mcp-config"), argvJson)
          assert(argvJson.contains("--strict-mcp-config"), argvJson)
          assert(argvJson.contains("--allowed-tools") || argvJson.contains("--allowedTools"), argvJson)
          assert(argvJson.contains("mcp__plugin_ro_srv__read_file"), argvJson)
          assert(argvJson.contains("mcp_call"), argvJson)
          assert(!argvJson.contains("write_file"), argvJson)
          assert(argvJson.contains("<injected-plugins>"), argvJson)
          assert(argvJson.contains("<project-context>"), argvJson)
          assert(argvJson.contains("PROJECT-CONTEXT-MARKER"), argvJson)
          assert(argvJson.contains("original task text"), argvJson)
          assert(os.exists(cfgExistsPath), "mcp-config file must exist while CLI runs")
          val cfg = parse(cfgText).toOption.get
          assertEquals(cfg.hcursor.downField("mcpServers").keys.toList.flatten, List("plugin_ro_srv"))
          assert(!cfgText.contains("write_file"), cfgText)
          assert(output.exists(_.output.contains("已接入 2 个只读插件工具")), output.map(_.output).getOrElse("<none>"))
          assertEquals(
            output.flatMap(_.output.linesIterator.filter(_.trim.nonEmpty).toList.lastOption),
            Some("已接入 2 个只读插件工具"),
            "fact line must also land at output tail so the detail tail-window shows it"
          )
          assertEquals(configFiles, Nil, "mcp-config must be deleted after terminal state")
          assert(
            messages.filter(_.role == MessageRole.User).map(_.textContent) == List("original task text"),
            "persisted user turn stays the original task"
          )
      }
    }
  }

  test("cancel integration: cancelled run removes mcp-config and kills spawned plugin child process") {
    withRoot { root =>
      val py = pythonExe
      os.write.over(root / "ro_mcp.py", readOnlyMcpScript)
      writePlugin(
        root,
        "ro",
        "# RO Plugin\n\nRead things.\n",
        Some(
          s"""{"srv":{"type":"stdio","command":"$py","args":["${(root / "ro_mcp.py").toString.replace("\\", "/")}"]}}"""
        )
      )
      val ws = root / "workspace"
      os.makeDir.all(ws)
      os.write.over(ws / "AGENTS.md", "# Rules\n")
      val fixtureDir = root / "cli"
      os.makeDir.all(fixtureDir)
      val record = root / "argv.json"
      val cfgExistsPath = os.Path(record.toString + ".cfg_exists")
      val pidFile = root / "cli.pid"
      val childPidFile = root / "child.pid"
      val gate = root / "gate"
      os.write.over(gate, "hold")
      val cli = writeFakeCli(fixtureDir, record, pidFile, gate, childPidFile)
      resources(root).use { shared =>
        installAllocator(List("ro"))
        val spec = ExternalSessionRunner.SpawnSpec(
          executorId = "qoder-cn",
          binPath = cli.toString,
          task = "long task",
          title = "cancel fixture",
          workspace = ws.toString,
          project = None,
          taskId = None,
          parentSessionId = "parent-cancel",
          rootSessionId = "parent-cancel",
          parentRef = None,
          wsSend = None,
          resources = shared
        )
        for
          spawned <- ExternalSessionRunner.spawn(spec)
          (sid, _) <-
            spawned match
              case Left(err) => IO.raiseError(new AssertionError(s"spawn refused: $err"))
              case Right(v) => IO.pure(v)
          _ <- pollUntil("child started")(IO.blocking(os.exists(childPidFile) && os.exists(cfgExistsPath)))
          childPid <- IO.blocking(os.read(childPidFile).trim.toLong)
          cancelled <- ExternalSessionRunner.cancel(sid, "test cancel", "spec")
          _ = assert(cancelled.isRight, cancelled.toString)
          _ <- pollUntil("cancelled terminal and child gone")(
            (
              shared.subAgentTaskStore.findByTaskId(sid),
              IO.blocking {
                val h = ProcessHandle.of(childPid)
                !h.isPresent || !h.get().isAlive
              }
            ).mapN((row, childDead) =>
              row.exists(t =>
                t.executionStatus.contains("cancelled") && t.notificationPending.contains(false)
              ) && childDead
            )
          ).handleErrorWith { _ =>
            (
              shared.subAgentTaskStore.findByTaskId(sid),
              IO.blocking {
                val h = ProcessHandle.of(childPid)
                h.isPresent && h.get().isAlive
              }
            ).tupled.flatMap { case (row, childAlive) =>
              IO.raiseError(new AssertionError(s"cancel wait failed: row=$row childAlive=$childAlive"))
            }
          }
          _ <- pollUntil("mcp-config cleanup after cancel")(
            IO.blocking {
              val dir = root / "sessions" / sid
              !os.isDir(dir) || os
                .list(dir)
                .forall(p => !(p.last.endsWith(".json") && p.last.startsWith("external-mcp-")))
            }
          )
          configFiles <- IO.blocking {
            val dir = root / "sessions" / sid
            if os.isDir(dir) then
              os.list(dir).filter(p => p.last.endsWith(".json") && p.last.startsWith("external-mcp-")).toList
            else Nil
          }
        yield assertEquals(configFiles, Nil, "mcp-config must be deleted after cancel")
      }
    }
  }
end ExternalPluginBridgeSpec
