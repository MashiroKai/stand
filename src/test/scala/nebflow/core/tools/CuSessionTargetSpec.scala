package nebflow.core.tools

import cats.effect.IO
import io.circe.JsonObject
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.actor.AgentDef
import nebflow.core.desktop.DesktopPolicy
import nebflow.core.livesession.{LiveKind, LiveSessionRegistry, LiveSessions, TakeoverRejectReason}
import nebflow.shared.PathUtil

/**
 * bot / temp 现场可视批（2026-12-15 · D3）· CU target 会话化自动登记：
 *   - 窗口身份选取（app 精确名 / window 标题子串 / 前台窗口兜底 / 宿主剔除）；
 *   - registerTarget 形态（ownerKey 公式同 WS 门 / taskSessionId = 会话 id / kind=Cu /
 *     deviceId="local" / targetKey=hwnd:<hex>:pid:<n>:start:<ms> / canObserve=true /
 *     canTakeover=false），并能被 listForOwner(owner, Some(Set(sessionId))) 与
 *     authorizeObserver / cuWatchTicket 同口径命中；
 *   - 同 target 重复登记命中同槽（generation 不变）；root / subagent / 匿名 / 非 Windows 不登记；
 *   - agentNameOf：bot 会话查 bots 表名字；temp / 未知会话 None（locale 标签由前端给）。
 */
class CuSessionTargetSpec extends CatsEffectSuite:

  private def row(app: String, title: String, hwnd: Long, pid: Long, startMs: Long) =
    DesktopPolicy.WindowIdentityRow(app, title, hwnd, pid, startMs, 0, 0, 100, 100)

  private def botCtx(sid: String = "bot-session-1"): ToolContext =
    val defn = AgentDef(name = "custom-bot", description = "", tools = Nil)
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some(sid),
      depth = 0,
      agentDef = Some(defn),
      executionIdentity = Some(ToolExecutionIdentity.issue("custom-bot", "bot"))
    )

  private def tempCtx(sid: String = "temp-live-1a2b"): ToolContext =
    val defn = AgentDef(name = "temp", description = "", tools = Nil)
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some(sid),
      depth = 0,
      agentDef = Some(defn),
      executionIdentity = Some(ToolExecutionIdentity.issue("temp", "temp"))
    )

  private def rootCtx: ToolContext =
    val defn = AgentDef(name = nebflow.actor.RootAgentIdentity.Name, description = "", tools = Nil)
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("root-session-1"),
      depth = 0,
      agentDef = Some(defn),
      executionIdentity = Some(ToolExecutionIdentity.issue(defn.name, "root"))
    )

  private def subCtx: ToolContext =
    val defn = AgentDef(name = "subagent-worker", description = "", tools = Nil)
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("subagent-1"),
      depth = 1,
      agentDef = Some(defn),
      executionIdentity = Some(ToolExecutionIdentity.issue("subagent-worker", "subagent"))
    )

  private def anonCtx: ToolContext =
    ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("bot-session-1"),
      agentDef = Some(AgentDef(name = "custom-bot", description = "", tools = Nil))
    )

  test("hintsFromInput + selectWindow：app 精确名 / window 标题子串；宿主窗口剔除；无提示 None") {
    val input = JsonObject("app" -> " Notepad ".asJson, "window" -> "  Draft ".asJson)
    assertEquals(CuSessionTarget.hintsFromInput(input), CuSessionTarget.WindowHints(Some("Notepad"), Some("Draft")))
    assertEquals(CuSessionTarget.hintsFromInput(JsonObject.empty), CuSessionTarget.WindowHints(None, None))

    val rows = List(
      row("notepad", "Draft.txt - Notepad", 0x10L, 7L, 1L),
      row("chrome", "Notepad docs", 0x20L, 8L, 2L),
      row("java", "Draft host", 0x30L, 9L, 3L)
    )
    assertEquals(
      CuSessionTarget.selectWindow(rows, CuSessionTarget.WindowHints(Some("Notepad"), None)).map(_.hwnd),
      Some(0x10L)
    )
    assertEquals(
      CuSessionTarget.selectWindow(rows, CuSessionTarget.WindowHints(None, Some("DRAFT"))).map(_.hwnd),
      Some(0x10L)
    )
    assertEquals(
      CuSessionTarget.selectWindow(rows, CuSessionTarget.WindowHints(Some("notepad"), Some("draft"))).map(_.hwnd),
      Some(0x10L)
    )
    // 宿主窗口（java）即使命中标题也被剔除。
    assertEquals(
      CuSessionTarget.selectWindow(rows, CuSessionTarget.WindowHints(Some("java"), None)),
      None
    )
    assertEquals(CuSessionTarget.selectWindow(rows, CuSessionTarget.WindowHints(Some("chrome"), Some("draft"))), None)
    assertEquals(CuSessionTarget.selectWindow(rows, CuSessionTarget.WindowHints(None, None)), None)
  }

  test("bot 会话：registerFor 登记 CU live target（owner/session/targetKey/只读）并可被 listForOwner + authorizeObserver 命中") {
    val reg = new LiveSessionRegistry()
    val rowA = row("notepad", "Draft.txt - Notepad", 0x1234L, 4242L, 1700000000123L)
    for
      _ <- CuSessionTarget.registerFor(
        botCtx("bot-session-1"),
        CuSessionTarget.WindowHints(Some("notepad"), None),
        listWindows = IO.pure(Right(List(rowA))),
        foreground = IO.pure(None),
        ownerKey = IO.pure("owner-fixture"),
        agentNameOf = (_, _) => IO.pure(Some("My Bot")),
        registry = reg,
        isWindows = true
      )
      list = reg.listForOwner("owner-fixture", Some(Set("bot-session-1")))
      _ = assertEquals(list.size, 1, s"expected one CU target, got $list")
      s = list.head
      _ = assertEquals(s.identity.kind, LiveKind.Cu)
      _ = assertEquals(s.identity.taskSessionId, "bot-session-1")
      _ = assertEquals(s.identity.deviceId, "local")
      _ = assertEquals(s.identity.owner, "owner-fixture")
      _ = assertEquals(s.identity.targetKey, "hwnd:1234:pid:4242:start:1700000000123")
      _ = assertEquals(s.agentName, Some("My Bot"))
      _ = assertEquals(s.title, "Draft.txt - Notepad")
      _ = assertEquals(s.canObserve, true)
      _ = assertEquals(s.canTakeover, false)
      _ = assertEquals(s.connection.wire, "live")
      _ = assert(
        reg
          .authorizeObserver(
            "owner-fixture",
            LiveKind.Cu,
            "bot-session-1",
            "local",
            s.identity.targetKey,
            Some(s.identity.generation)
          )
          .isRight
      )
      _ = assertEquals(
        reg
          .authorizeObserver("other-owner", LiveKind.Cu, "bot-session-1", "local", s.identity.targetKey)
          .left
          .toOption
          .map(_.code),
        Some(TakeoverRejectReason.Unauthorized.code)
      )
      // targetKey 与 WS cuWatchTicket 的 parseTargetKey 同格式：hwnd:<hex>:pid:<n>:start:<ms>。
      parts = s.identity.targetKey.split(":", -1).toList
      _ = assertEquals(parts.length, 6)
      _ = assertEquals(parts.head, "hwnd")
      _ = assertEquals(java.lang.Long.parseUnsignedLong(parts(1), 16), 0x1234L)
      _ = assertEquals(parts(2), "pid")
      _ = assertEquals(parts(3), "4242")
      _ = assertEquals(parts(4), "start")
      _ = assertEquals(parts(5), "1700000000123")
    yield ()
  }

  test("temp 会话：提示不匹配 / 无提示 ⇒ 退回前台窗口；同 target 重复登记命中同槽（generation 不变）") {
    val reg = new LiveSessionRegistry()
    val listed = row("chrome", "Chrome", 0x20L, 8L, 200L)
    val fg = row("notepad", "Note", 0x30L, 9L, 300L)
    for
      _ <- CuSessionTarget.registerFor(
        tempCtx(),
        CuSessionTarget.WindowHints(Some("notepad"), None),
        listWindows = IO.pure(Right(List(listed))),
        foreground = IO.pure(Some(fg)),
        ownerKey = IO.pure("owner-x"),
        agentNameOf = (_, _) => IO.pure(None),
        registry = reg,
        isWindows = true
      )
      l1 = reg.listForOwner("owner-x", Some(Set("temp-live-1a2b")))
      _ = assertEquals(l1.map(_.identity.targetKey), List("hwnd:30:pid:9:start:300"))
      _ = assertEquals(l1.head.agentName, None)
      _ <- CuSessionTarget.registerFor(
        tempCtx(),
        CuSessionTarget.WindowHints(None, None),
        listWindows = IO.pure(Left("boom")),
        foreground = IO.pure(Some(fg)),
        ownerKey = IO.pure("owner-x"),
        agentNameOf = (_, _) => IO.pure(None),
        registry = reg,
        isWindows = true
      )
      l2 = reg.listForOwner("owner-x", Some(Set("temp-live-1a2b")))
      _ = assertEquals(l2.size, 1)
      _ = assertEquals(l2.head.identity.generation, l1.head.identity.generation)
    yield ()
  }

  test("边界：root / subagent / 匿名 / 非 Windows / 无 sessionId 均不登记") {
    val reg = new LiveSessionRegistry()
    val fg = row("notepad", "Note", 0x30L, 9L, 300L)
    def run(ctx: ToolContext, win: Boolean): IO[Unit] =
      CuSessionTarget.registerFor(
        ctx,
        CuSessionTarget.WindowHints(None, None),
        listWindows = IO.pure(Right(Nil)),
        foreground = IO.pure(Some(fg)),
        ownerKey = IO.pure("owner-x"),
        agentNameOf = (_, _) => IO.pure(None),
        registry = reg,
        isWindows = win
      )
    for
      _ <- run(rootCtx, win = true)
      _ <- run(subCtx, win = true)
      _ <- run(anonCtx, win = true)
      _ <- run(botCtx("bot-session-1"), win = false)
      _ <- run(botCtx("   "), win = true)
      _ = assertEquals(reg.listForOwner("owner-x"), Nil)
    yield ()
  }

  test("bot 会话 live 形态（agentDef=Nebula / role=root + botId）：登记；无 botId 的 root 与带 botId 的 subagent 不登记") {
    val reg = new LiveSessionRegistry()
    val fg = row("notepad", "Note", 0x30L, 9L, 300L)
    val nebula = AgentDef(name = nebflow.actor.RootAgentIdentity.Name, description = "", tools = Nil)
    val liveBot = ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("bot-sess-live-1"),
      depth = 0,
      agentDef = Some(nebula),
      executionIdentity = Some(ToolExecutionIdentity.issue(nebula.name, "root")),
      botId = Some("bot-123")
    )
    val subWithBot = ToolContext(
      projectRoot = "/tmp",
      sessionId = Some("sub-with-bot"),
      depth = 1,
      agentDef = Some(nebula),
      executionIdentity = Some(ToolExecutionIdentity.issue(nebula.name, "subagent")),
      botId = Some("bot-123")
    )
    def run(ctx: ToolContext): IO[Unit] =
      CuSessionTarget.registerFor(
        ctx,
        CuSessionTarget.WindowHints(None, None),
        listWindows = IO.pure(Right(Nil)),
        foreground = IO.pure(Some(fg)),
        ownerKey = IO.pure("owner-live"),
        agentNameOf = (_, _) => IO.pure(Some("Live Bot")),
        registry = reg,
        isWindows = true
      )
    for
      _ <- run(liveBot)
      _ <- run(rootCtx)
      _ <- run(subWithBot)
      _ = assertEquals(reg.listForOwner("owner-live").map(_.identity.taskSessionId), List("bot-sess-live-1"))
      _ = assertEquals(reg.listForOwner("owner-live").head.agentName, Some("Live Bot"))
    yield ()
  }

  test("LiveSessions.ownerKey 单公式（anchor sub → session accountSub → local）与 engineOwnerKey 装配缝") {
    assertEquals(LiveSessions.ownerKey(Some("anchor-1"), Some("acct-1")), "anchor-1")
    assertEquals(LiveSessions.ownerKey(None, Some("acct-1")), "acct-1")
    assertEquals(LiveSessions.ownerKey(None, None), "local")
    val previous = LiveSessions.localAnchorSub
    (for
      _ <- IO { LiveSessions.localAnchorSub = () => IO.pure(Some("anchor-1")) }
      k1 <- LiveSessions.engineOwnerKey
      _ <- IO { LiveSessions.localAnchorSub = () => IO.pure(None) }
      k2 <- LiveSessions.engineOwnerKey
      _ = assertEquals(k1, "anchor-1")
      _ = assertEquals(k2, "local")
    yield ()).guarantee(IO { LiveSessions.localAnchorSub = previous })
  }

  test("agentNameOf：bot 会话查 bots 表名字；未知 / temp / 空会话返回 None") {
    val root = os.temp.dir(prefix = "cu-target-name-")
    val previous = PathUtil.dataRoot
    PathUtil.setDataRoot(root)
    (for
      created <- nebflow.core.BotStore.default.create(name = "My Bot", sessionId = Some("bot-session-1"))
      rec = created.getOrElse(fail(s"bot create failed: $created"))
      bySession <- LiveSessions.agentNameOf("bot-session-1")
      byBotId <- LiveSessions.agentNameOf("some-other-sid", Some(rec.id))
      temp <- LiveSessions.agentNameOf("temp-live-1a2b")
      blank <- LiveSessions.agentNameOf("")
    yield
      assertEquals(bySession, Some("My Bot"))
      assertEquals(byBotId, Some("My Bot"))
      assertEquals(temp, None)
      assertEquals(blank, None)
    ).guarantee(IO {
      PathUtil.setDataRoot(previous)
      os.remove.all(root)
    })
  }
end CuSessionTargetSpec
