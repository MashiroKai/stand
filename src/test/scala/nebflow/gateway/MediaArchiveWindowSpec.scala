package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.media.{MediaArchiveWindow, MediaIndexStore}
import nebflow.service.ConfigService
import nebflow.shared.{ChatMessageIdentity, NebflowLogger, PathUtil}

/**
 * 媒体查看器 P6（方案 v3 §7.4）只读归档窗口：
 *  WS `getArchivedMessageWindow` → `archivedMessageWindow`（目标 ± before/after，
 *  mid 精确 / ts+role 容差定位，tool 行，media 数组走 itemsByMsgKeys，found=false）。
 */
class MediaArchiveWindowSpec extends FunSuite:

  private val originalRoot = PathUtil.dataRoot

  private def withRoot[A](f: os.Path => A): A =
    val root = os.temp.dir(prefix = "media-archive-window-spec-")
    PathUtil.setDataRoot(root)
    try f(root)
    finally
      PathUtil.setDataRoot(originalRoot)
      try os.remove.all(root)
      catch case _: Throwable => ()

  private def mkCtx(): WsDispatchCtx =
    WsDispatchCtx(
      logger = NebflowLogger.forName("media.archive.window.spec"),
      sessionService = null,
      agentService = null,
      configService = ConfigService,
      configRef = null,
      sessionStore = null,
      sharedResources = null,
      mcpManager = null,
      sttServiceRef = null,
      textSearch = null,
      sessionTextBuffers = null,
      sessionThinkingBuffers = null,
      sessionTurnStarts = null,
      replayPendingAsksImpl = (_, _) => IO.unit,
      listAllPendingAsksImpl = _ => IO.unit,
      applyPermissionUpgradeImpl = (_, _) => IO.unit,
      persistGlobalSafetyModeImpl = _ => IO.unit,
      removeRootAgentImpl = _ => IO.unit,
      stopChildDelegateActorsImpl = _ => IO.unit,
      forwardInteractionAnswerImpl = (_, _, _) => IO.unit,
      isRootScopeSessionImpl = _ => IO.pure(false),
      compactThresholdInfoImpl = _ => IO.pure(Json.obj()),
      ensureAgentImpl = _ => _ => IO.unit,
      maybeSessionKickImpl = (_, _) => IO.unit,
      broadcastServerConfigImpl = () => IO.unit,
      persistThinkingConfigImpl = _ => IO.unit,
      persistWorkScheduleImpl = _ => IO.unit,
      persistMcpServerEnabledImpl = (_, _) => IO.unit,
      broadcastMcpServersUpdateImpl = () => IO.unit,
      sendAgentSessionListImpl = (_, _) => IO.unit,
      sendAgentSessionListByNameImpl = (_, _) => IO.unit,
      sendMemoryStatusImpl = (_, _) => IO.unit,
      sendToolsListImpl = _ => IO.unit,
      expandTildeImpl = identity,
      wsBrowseEventImpl = (_, _, _, _, _) => Json.obj(),
      browseResultFrameImpl = (_, _, _, _) => Json.obj(),
      browseErrorFrameImpl = (_, _, _, _) => Json.obj(),
      browseEntryCapImpl = 0,
      resolveExplorerBaseRootImpl = (_, _) => IO.pure(""),
      admitWorkOrRefuseImpl = _ => (io: IO[Unit]) => io,
      handleUserTextImpl = (_, _, _, _, _, _, _) => IO.unit,
      deviceProvenanceImpl = _ => IO.pure(None),
      skipCurrentFreezeWindowImpl = () => IO.unit,
      executeAskImpl = (_, _, _) => IO.unit,
      executeSkillImpl = (_, _, _, _) => IO.unit,
      resolveRootSessionIdImpl = s => IO.pure(s),
      projectCreateBroadcastImpl = _ => IO.unit
    )

  private def send(payload: Json): List[Json] =
    val log = NebflowLogger.forName("media.archive.window.spec")
    val watch = new ExplorerWatchSession(_ => IO.unit, log, live = false)
    val handler = WsDispatch.handlers("getArchivedMessageWindow")
    val buf = scala.collection.mutable.ListBuffer.empty[Json]
    handler(mkCtx(), payload.noSpaces, j => IO { buf += j; () }, watch).unsafeRunSync()
    buf.toList

  private val BaseTs = 1766000000000L

  /** 7 条文本消息（spacing 10000ms）+ 1 条 tool_use 行；返回 (sid, targetMid, toolMid)。 */
  private def seedArchive(root: os.Path): (String, String, String) =
    val sid = "sess-arch-1"
    val comp = root / "sessions" / sid / "compaction"
    os.makeDir.all(comp)
    val entries = scala.collection.mutable.ListBuffer.empty[Json]
    var targetMid = ""
    var toolMid = ""
    for i <- 0 until 7 do
      val role = if i % 2 == 0 then "user" else "assistant"
      val ts = BaseTs + i * 10000L
      val text = s"归档消息 $i"
      if i == 4 then targetMid = ChatMessageIdentity.mid(ts, role, text)
      entries += Json.obj(
        "role" -> role.asJson,
        "content" -> text.asJson,
        "timestamp" -> ts.asJson
      )
    val toolTs = BaseTs + 7 * 10000L
    toolMid = s"tool:$toolTs:Pop:0"
    entries += Json.obj(
      "role" -> "assistant".asJson,
      "content" -> Json.arr(
        Json.obj("type" -> "tool_use".asJson, "name" -> "Pop".asJson, "input" -> Json.obj())
      ),
      "timestamp" -> toolTs.asJson
    )
    os.write.over(comp / "20261218-120000-before.json", Json.arr(entries.toList*).noSpaces)
    // 目标消息挂一条媒体索引项（ready）
    val item = MediaIndexStore.ItemRow(
      itemId = "mi_arch_media_1",
      sessionKey = sid,
      scope = "bot",
      origin = "archive",
      msgKey = targetMid,
      ts = BaseTs + 40000L,
      ord = 0,
      role = "user",
      name = "arch.png",
      mediaKind = "image",
      sha256 = MediaIndexStore.sha256Hex("arch-image".getBytes),
      state = "ready",
      missingReason = ""
    )
    MediaIndexStore.withWriteTx(root) { c => MediaIndexStore.writeOccurrence(c, item) }
    (sid, targetMid, toolMid)
  end seedArchive

  test("readArchiveRows derives mid/role/text and tool rows; snapshotTimeMs/parseTarget parse shapes"):
    withRoot { root =>
      val (sid, targetMid, toolMid) = seedArchive(root)
      val file = root / "sessions" / sid / "compaction" / "20261218-120000-before.json"
      val rows = MediaArchiveWindow.readArchiveRows(file)
      assertEquals(rows.size, 8)
      assertEquals(rows.map(_.role).toSet, Set("user", "ai"))
      assert(rows.exists(_.mid == targetMid), s"target mid must match ChatMessageIdentity: $targetMid")
      val tool = rows.last
      assertEquals(tool.kind, "tool")
      assertEquals(tool.toolName, "Pop")
      assertEquals(tool.mid, toolMid)
      assertEquals(MediaArchiveWindow.snapshotTimeMs("20261218-120000-before.json").isDefined, true)
      assertEquals(MediaArchiveWindow.snapshotTimeMs("bad-name.json"), None)
      assertEquals(
        MediaArchiveWindow.parseTarget(targetMid).map(t => (t._1, t._2, t._3)),
        Some((BaseTs + 40000L, "user", 2000L))
      )
      assertEquals(MediaArchiveWindow.parseTarget(toolMid).map(t => (t._1, t._3)), Some((BaseTs + 70000L, 0L)))
      assertEquals(MediaArchiveWindow.parseTarget("not-a-mid"), None)
    }

  test("getArchivedMessageWindow returns target +/- window, media array, requestId echo, hasMore"):
    withRoot { root =>
      val (sid, targetMid, _) = seedArchive(root)
      val frames = send(
        Json.obj(
          "type" -> "getArchivedMessageWindow".asJson,
          "sessionId" -> sid.asJson,
          "requestId" -> "req-arch-1".asJson,
          "mid" -> targetMid.asJson,
          "before" -> 1.asJson,
          "after" -> 1.asJson
        )
      )
      assertEquals(frames.size, 1)
      val f = frames.head
      assertEquals(f.hcursor.get[String]("type").toOption, Some("archivedMessageWindow"))
      assertEquals(f.hcursor.get[String]("sessionId").toOption, Some(sid))
      assertEquals(f.hcursor.get[String]("requestId").toOption, Some("req-arch-1"))
      assertEquals(f.hcursor.get[Boolean]("found").toOption, Some(true))
      assertEquals(f.hcursor.get[Boolean]("archived").toOption, Some(true))
      assertEquals(f.hcursor.get[Boolean]("hasMore").toOption, Some(true))
      val msgs = f.hcursor.downField("messages").as[List[Json]].toOption.get
      assertEquals(
        msgs.map(_.hcursor.get[Long]("ts").toOption.get),
        List(BaseTs + 30000L, BaseTs + 40000L, BaseTs + 50000L)
      )
      val target = msgs(1)
      assertEquals(target.hcursor.get[String]("mid").toOption, Some(targetMid))
      assertEquals(target.hcursor.get[String]("role").toOption, Some("user"))
      val media = target.hcursor.downField("media").as[List[Json]].toOption.get
      assertEquals(media.size, 1)
      assertEquals(media.head.hcursor.get[String]("itemId").toOption, Some("mi_arch_media_1"))
      assertEquals(media.head.hcursor.get[String]("kind").toOption, Some("image"))
      assertEquals(media.head.hcursor.get[String]("name").toOption, Some("arch.png"))
      // requestId absent -> no requestId key
      val frames2 = send(
        Json.obj(
          "type" -> "getArchivedMessageWindow".asJson,
          "sessionId" -> sid.asJson,
          "mid" -> targetMid.asJson,
          "before" -> 25.asJson,
          "after" -> 25.asJson
        )
      )
      assertEquals(frames2.size, 1)
      assertEquals(frames2.head.hcursor.downField("requestId").focus, None)
      assertEquals(
        frames2.head.hcursor.get[Boolean]("hasMore").toOption,
        Some(false),
        "whole small archive fits the window"
      )
      assertEquals(frames2.head.hcursor.downField("messages").as[List[Json]].toOption.get.size, 8)
    }

  test("getArchivedMessageWindow supports ts+role fallback, tool mid and found=false"):
    withRoot { root =>
      val (sid, _, toolMid) = seedArchive(root)
      // ts+role tolerance (no mid): ts shifted +500ms, role user -> target row (ts+30000)
      val f1 = send(
        Json.obj(
          "type" -> "getArchivedMessageWindow".asJson,
          "sessionId" -> sid.asJson,
          "ts" -> (BaseTs + 40500L).asJson,
          "role" -> "user".asJson,
          "before" -> 0.asJson,
          "after" -> 0.asJson
        )
      ).head
      assertEquals(f1.hcursor.get[Boolean]("found").toOption, Some(true))
      val m1 = f1.hcursor.downField("messages").as[List[Json]].toOption.get
      assertEquals(m1.size, 1)
      assertEquals(m1.head.hcursor.get[Long]("ts").toOption, Some(BaseTs + 40000L))
      // tool mid -> kind=tool + toolName
      val f2 = send(
        Json.obj(
          "type" -> "getArchivedMessageWindow".asJson,
          "sessionId" -> sid.asJson,
          "mid" -> toolMid.asJson,
          "before" -> 1.asJson,
          "after" -> 0.asJson
        )
      ).head
      assertEquals(f2.hcursor.get[Boolean]("found").toOption, Some(true))
      val m2 = f2.hcursor.downField("messages").as[List[Json]].toOption.get
      assertEquals(m2.last.hcursor.get[String]("kind").toOption, Some("tool"))
      assertEquals(m2.last.hcursor.get[String]("toolName").toOption, Some("Pop"))
      // unknown mid (far ts) -> found=false
      val f3 = send(
        Json.obj(
          "type" -> "getArchivedMessageWindow".asJson,
          "sessionId" -> sid.asJson,
          "mid" -> ChatMessageIdentity.mid(123456L, "user", "does not exist").asJson
        )
      ).head
      assertEquals(f3.hcursor.get[Boolean]("found").toOption, Some(false))
      assertEquals(f3.hcursor.get[Boolean]("hasMore").toOption, Some(false))
      assertEquals(f3.hcursor.downField("messages").as[List[Json]].toOption, Some(Nil))
      // session without compaction dir -> found=false
      val f4 = send(
        Json.obj(
          "type" -> "getArchivedMessageWindow".asJson,
          "sessionId" -> "no-such-session".asJson,
          "ts" -> BaseTs.asJson
        )
      ).head
      assertEquals(f4.hcursor.get[Boolean]("found").toOption, Some(false))
      // missing sessionId -> no frame at all
      val f5 = send(Json.obj("type" -> "getArchivedMessageWindow".asJson))
      assertEquals(f5, Nil)
    }
