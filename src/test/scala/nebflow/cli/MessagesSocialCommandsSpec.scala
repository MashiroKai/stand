package nebflow.cli

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.parser.parse
import io.circe.syntax.*
import nebflow.core.{AgentRuntimePort, DropboxServicePort, FriendServicePort, SocialSearchScanOutcome}
import nebflow.core.tools.SocialReadCore
import nebflow.core.tools.ToolContext
import nebflow.neblink.core.{MessageSummary, SenderBotIdentity}
import nebflow.neblink.social.{SocialConversationProjection, SocialHistoryStore}
import nebflow.shared.*

import java.lang.reflect.{InvocationHandler, Method, Proxy}
import java.sql.DriverManager

/**
 * 群聊 Bot 批0（2026-12-14）验收：`stand messages` 只读子命令（convs/read/search/mentions）。
 *
 * 对应 Scenario：
 *   - `GBP-SCN-023` 子命令输出与 SocialRead 同形（同一 DTO、同一字段名；裸命令不变）
 *   - `GBP-SCN-024` 只读打开 + `SocialReadAudit(source=cli)` 落盘（不争写租约、不改行）
 *   - schema 3 加性迁移：旧库升级旧数据不丢、重复启动幂等；`mentions` 查询容忍 schema 2
 */
final class MessagesSocialCommandsSpec extends munit.FunSuite:

  private def withTempRoot[A](f: os.Path => A): A =
    val dir = os.temp.dir(prefix = "messages-social-spec-")
    try f(dir)
    finally os.remove.all(dir)

  /** 经既有写路径（runDdl）建 schema 3 库并落数据 —— 与引擎升级路径同一条。 */
  private def seedStore(root: os.Path): SocialHistoryStore =
    val store = new SocialHistoryStore(() => root)
    val friendMsgs = (1L to 7L).map { i =>
      MessageSummary(
        id = i,
        senderId = if i % 2 == 0 then "u-alice" else "u-kai",
        kind = "text",
        body = s"friend message #$i ${if i == 4 then "needle-alpha" else ""}".trim,
        createdAt = 1000L * i
      )
    }.toList
    val groupMsgs = List(
      MessageSummary(id = 10L, senderId = "u-bob", kind = "text", body = "group needle-alpha", createdAt = 9000L),
      MessageSummary(id = 11L, senderId = "u-bob", kind = "text", body = "group plain line", createdAt = 9100L)
    )
    assert(store.upsertMessages("conv-alice", "friend", "u-alice", "Alice", friendMsgs).unsafeRunSync().isRight)
    assert(store.upsertMessages("grp-dev", "group", "grp-dev", "Dev Group", groupMsgs).unsafeRunSync().isRight)
    store

  /** 直接以 SQL 落 mentions_json 与名册缓存行（写入方本体在批2 引擎，本批只有查询面）。 */
  private def seedMentions(root: os.Path): Unit =
    val conn = DriverManager.getConnection("jdbc:sqlite:" + (root / "social-db" / "social.db").toString)
    try
      val st = conn.createStatement()
      st.execute(
        "UPDATE messages SET mentions_json = '[{\"ownerUserId\":\"u-kai\",\"botId\":\"bot-1a2b3c4d\"}]' " +
          "WHERE conversation_id = 'conv-alice' AND message_id IN (4, 6)"
      )
      st.execute(
        "UPDATE messages SET mentions_json = '[{\"ownerUserId\":\"u-kai\",\"botId\":\"bot-1a2b3c4d\"},{\"ownerUserId\":\"u-zoe\",\"botId\":\"bot-9f8e7d6c\"}]' " +
          "WHERE conversation_id = 'grp-dev' AND message_id = 10"
      )
      // zoe 的 Bot 已被移出（state=removed）—— 单 ref 行，供 --state 过滤区分
      st.execute(
        "UPDATE messages SET mentions_json = '[{\"ownerUserId\":\"u-zoe\",\"botId\":\"bot-9f8e7d6c\"}]' " +
          "WHERE conversation_id = 'grp-dev' AND message_id = 11"
      )
      val now = System.currentTimeMillis()
      st.execute(
        s"INSERT INTO roster_group_bots(conversation_id, owner_user_id, bot_id, display_name, state, host_device_id, created_ms, synced_at) " +
          s"VALUES('grp-dev','u-kai','bot-1a2b3c4d','小红薯','active','dev-1',$now,$now)"
      )
      st.execute(
        s"INSERT INTO roster_group_bots(conversation_id, owner_user_id, bot_id, display_name, state, host_device_id, created_ms, synced_at) " +
          s"VALUES('grp-dev','u-zoe','bot-9f8e7d6c','别的Bot','removed','dev-2',$now,$now)"
      )
      st.close()
    finally conn.close()

  private def runSub(
    name: String,
    args: Map[String, String] = Map.empty,
    pos: List[String] = Nil,
    json: Boolean = true
  )(root: os.Path): CliResult =
    MessagesCommand.subcommands
      .find(_.name == name)
      .getOrElse(fail(s"subcommand '$name' not registered"))
      .run(CliContext(args, pos, json, quiet = false, client = None, configDir = root))
      .unsafeRunSync()

  private def jsonOf(res: CliResult): Json = res match
    case CliResult.Json(j) => j
    case other => fail(s"expected CliResult.Json, got $other")

  /** 全库逻辑快照（schema 3 每张表逐行），用于只读性断言（GBP-SCN-024）。 */
  private def snapshot(root: os.Path): Map[String, List[String]] =
    val cfg = new org.sqlite.SQLiteConfig()
    cfg.setReadOnly(true)
    val conn =
      DriverManager.getConnection("jdbc:sqlite:" + (root / "social-db" / "social.db").toString, cfg.toProperties)
    try
      val st = conn.createStatement()
      try
        val tables =
          val rs = st.executeQuery("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          try
            val b = List.newBuilder[String]
            while rs.next() do b += rs.getString(1)
            b.result()
          finally rs.close()
        tables.map { t =>
          val rs = st.executeQuery(s"SELECT * FROM $t ORDER BY rowid")
          try
            val md = rs.getMetaData
            val cols = (1 to md.getColumnCount).map(md.getColumnName).mkString("|")
            val b = List.newBuilder[String]
            while rs.next() do
              b += (1 to md.getColumnCount).map(i => Option(rs.getString(i)).getOrElse("<null>")).mkString("|")
            t -> (cols +: b.result())
          finally rs.close()
        }.toMap
      finally st.close()
    finally conn.close()

  private def auditLines(root: os.Path): List[Json] =
    val f = root / "social-read-audit.jsonl"
    if !os.exists(f) then Nil
    else os.read.lines(f).filter(_.trim.nonEmpty).flatMap(l => parse(l).toOption).toList

  test("批0 CLI: query stays head+default, four subcommands registered, messages stays offline"):
    assertEquals(MessagesCommand.subcommands.map(_.name), List("query", "convs", "read", "search", "mentions"))
    assertEquals(MessagesCommand.defaultSubcommand, Some("query"))
    assertEquals(CliRouter.isOfflineCommand("messages"), true)
    for sub <- List("convs", "read", "search", "mentions") do
      assert(CliRouter.isOffline("messages", sub), s"messages $sub must be offline (no gateway)")

  test("GBP-SCN-023: bare `stand messages --window …` (query default) behavior unchanged"):
    withTempRoot { root =>
      val sessions = root / "sessions"
      os.makeDir.all(sessions)
      os.write(
        sessions / "_index.json",
        """{"sessions":[{"id":"w1","name":"Nebula","meta":{"bridges":{"wechat":{}}}}]}"""
      )
      os.write(
        sessions / "w1.ui.json",
        """[{"role":"user","sender":"kai","timestamp":1700000001000,"text":"planning meeting at 3pm"}]"""
      )
      runSub("query", args = Map("window" -> "Nebula", "keyword" -> "planning"), json = true)(root) match
        case CliResult.Json(j) =>
          val arr = j.asArray.getOrElse(fail("expected JSON array"))
          assertEquals(arr.size, 1)
          assertEquals(arr.head.hcursor.get[String]("sender").toOption, Some("kai"))
        case other => fail(s"unexpected result: $other")
    }

  test("GBP-SCN-023: read --conv --json is byte-shape equal to SocialRead read_messages over the same store"):
    withTempRoot { root =>
      // `SocialReadCore.call` 的审计根取全局 dataRoot —— 测试缝隔离到临时根
      // （private[nebflow] seam，SocialReadAudit 自带），不触碰真实数据根。
      nebflow.core.tools.SocialReadAudit.setAuditRootForSpec(root)
      val store = seedStore(root)
      val fs = new FriendServicePort:
        override def searchUser(q: String): IO[Either[String, Json]] = IO.pure(Right(Json.Null))
        override def sendAsAgent(
          friendUserId: String,
          body: String,
          attachments: List[os.Path],
          senderBot: Option[SenderBotIdentity]
        ): IO[Either[String, String]] = IO.pure(Right("ok"))
        override def refreshFriends(): IO[FriendListResponse] = IO.pure(FriendListResponse(Nil, Nil, Nil))
        override def listGroups: IO[Either[String, List[GroupSummary]]] = IO.pure(Right(Nil))
        override def sendGroupAsAgent(
          groupId: String,
          body: String,
          senderBot: Option[SenderBotIdentity]
        ): IO[Either[String, String]] = IO.pure(Right("ok"))
        override def listFriends: IO[Either[String, FriendListResponse]] =
          IO.pure(Right(FriendListResponse(Nil, Nil, Nil)))
        override def listConversationEntries: IO[Either[String, List[SocialConversationEntry]]] =
          store.listOfflineConversations().map(_.map(_.map(SocialConversationProjection.entryOf)).left.map(_.message))
        override def listMessagesWindow(
          conversationId: String,
          around: Option[Long],
          before: Option[Long],
          after: Option[Long],
          limit: Int
        ): IO[Either[String, SocialMessageWindow]] =
          store
            .listMessagesWindow(conversationId, around = around, before = before, after = after, limit = limit)
            .map(_.left.map(_.message))
        override def searchSocialByScope(
          query: String,
          scope: String,
          targetId: Option[String],
          targetName: Option[String]
        ): IO[Either[String, SocialSearchScanOutcome]] =
          store.searchMessages(query, scope = scope, targetId = targetId, targetName = targetName, limit = 20).map {
            case Left(err) => Left(err.message)
            case Right(hits) => Right(SocialSearchScanOutcome(hits, pages = 1, truncated = false, failed = false))
          }
      // 设备腿在场但历史为空 ⇒ list_conversations 的 deviceNote 缺席（与 CLI 信封同形）
      val dbx = new DropboxServicePort[Unit]:
        override def sendText(
          deviceId: String,
          text: String,
          origin: String,
          senderBot: Option[nebflow.neblink.core.SenderBotIdentity]
        ): IO[Boolean] = IO.pure(true)
        override def sendLocalFiles(
          deviceId: String,
          files: List[os.Path],
          targetDir: Option[String],
          transportOverride: Option[Unit],
          acceptWait: scala.concurrent.duration.FiniteDuration,
          uploadWait: scala.concurrent.duration.FiniteDuration,
          origin: String,
          senderBot: Option[nebflow.neblink.core.SenderBotIdentity]
        ): IO[Either[AttachContract.AttachError, List[LocalFileOutcome]]] = IO.pure(Right(Nil))
        override def getHistory(deviceId: String): IO[List[DropboxMessage]] = IO.pure(Nil)
        override def listDeviceIds: IO[List[String]] = IO.pure(Nil)
      val runtime = Proxy
        .newProxyInstance(
          classOf[AgentRuntimePort].getClassLoader,
          Array(classOf[AgentRuntimePort]),
          new InvocationHandler:
            override def invoke(proxy: Any, method: Method, args: Array[AnyRef]): AnyRef =
              method.getName match
                case "friendService" => Some(fs)
                case "neblinkService" => None
                case "dropboxService" => Some(dbx)
                case _ => None
        )
        .asInstanceOf[AgentRuntimePort]
      val toolCtx = ToolContext(
        projectRoot = root.toString,
        sessionId = Some("main-session-01"),
        sharedResources = Some(runtime)
      )

      def toolJson(input: io.circe.JsonObject): Json =
        // 公共入口 `call`（executeCall 是 private[tools]）；dataRoot 已隔离 ⇒ 审计
        // 落在临时根，不触碰真实数据根。
        SocialReadCore.call(input, toolCtx).unsafeRunSync() match
          case Right(s) => parse(s).toOption.get
          case Left(err) => fail(s"SocialRead failed: ${err.message}")

      // read_messages：around / before / after / 缺省四种游标 —— CLI 与工具逐字节同形
      for cursor <- List(
          io.circe.JsonObject("around" -> "4".asJson),
          io.circe.JsonObject("before" -> "3".asJson),
          io.circe.JsonObject("after" -> "5".asJson),
          io.circe.JsonObject.empty
        )
      do
        val tool = toolJson(
          io.circe.JsonObject.fromIterable(
            List(
              "action" -> "read_messages".asJson,
              "conversationId" -> "conv-alice".asJson,
              "limit" -> 3.asJson
            ) ++ cursor.toList
          )
        )
        val cliArgs = cursor.toList.map { case (k, v) => k -> v.asString.getOrElse("?") }.toMap ++
          Map("conv" -> "conv-alice", "limit" -> "3")
        assertEquals(jsonOf(runSub("read", args = cliArgs)(root)), tool)

      // list_conversations / search_messages 同形
      val toolConvs =
        toolJson(io.circe.JsonObject("action" -> "list_conversations".asJson))
      assertEquals(jsonOf(runSub("convs")(root)), toolConvs)

      val toolSearch =
        toolJson(io.circe.JsonObject("action" -> "search_messages".asJson, "query" -> "needle-alpha".asJson))
      assertEquals(jsonOf(runSub("search", pos = List("needle-alpha"))(root)), toolSearch)
      nebflow.core.tools.SocialReadAudit.resetAuditRootForSpec()
    }

  test("GBP-SCN-023: convs --kind filters; read/search honor scope, name and since/until"):
    withTempRoot { root =>
      seedStore(root)
      val convs = jsonOf(runSub("convs", args = Map("kind" -> "group"))(root))
      val rows = convs.hcursor.downField("conversations").as[List[Json]].toOption.get
      assertEquals(rows.size, 1)
      assertEquals(rows.head.hcursor.get[String]("conversationId").toOption, Some("grp-dev"))

      val search = jsonOf(runSub("search", pos = List("needle"), args = Map("scope" -> "group"))(root))
      assertEquals(
        search.hcursor.downField("results").as[List[Json]].toOption.get.map(_.hcursor.get[String]("kind").toOption),
        List(Some("group"))
      )
      // since/until 收窄到 friend conv 时间窗内 ⇒ 只剩 friend 命中
      val bounded = jsonOf(
        runSub("search", pos = List("needle-alpha"), args = Map("since" -> "500", "until" -> "5000"))(root)
      )
      assertEquals(
        bounded.hcursor.downField("results").as[List[Json]].toOption.get.map(_.hcursor.get[String]("kind").toOption),
        List(Some("friend"))
      )
      // 非法 kind / scope / 空词 / 坏游标 = 明确错误（exit 1）
      runSub("convs", args = Map("kind" -> "bogus"))(root) match
        case CliResult.Error(msg, code) => assert(msg.contains("--kind")); assertEquals(code, 1)
        case other => fail(s"unexpected: $other")
      runSub("read", args = Map("conv" -> "conv-alice", "around" -> "3", "before" -> "2"))(root) match
        case CliResult.Error(msg, _) => assert(msg.contains("mutually exclusive"))
        case other => fail(s"unexpected: $other")
      runSub("search", pos = Nil)(root) match
        case CliResult.Error(msg, _) => assert(msg.contains("query"))
        case other => fail(s"unexpected: $other")
    }

  test("mentions query: filters by bot/owner/state and renders mentions + botState (shared implementation)"):
    withTempRoot { root =>
      seedStore(root)
      seedMentions(root)

      val all = jsonOf(runSub("mentions")(root))
      assertEquals(all.hcursor.get[String]("action").toOption, Some("mentions"))
      assertEquals(all.hcursor.get[Int]("total").toOption, Some(4))
      val refs = all.hcursor
        .downField("results")
        .as[List[Json]]
        .toOption
        .get
        .flatMap(
          _.hcursor.downField("mentions").as[List[Json]].toOption.get
        )
      assert(refs.size == 5)
      assert(
        refs.forall(r => r.hcursor.get[String]("ownerUserId").isRight && r.hcursor.get[String]("botId").isRight)
      )

      // --bot 按 botId 或 ownerUserId 精确匹配（复合身份两侧任一命名即可过滤）
      val byBot = jsonOf(runSub("mentions", args = Map("bot" -> "bot-1a2b3c4d"))(root))
      assertEquals(byBot.hcursor.get[Int]("total").toOption, Some(3))
      assertEquals(byBot.hcursor.get[String]("bot").toOption, Some("bot-1a2b3c4d"))
      val byOwner = jsonOf(runSub("mentions", args = Map("bot" -> "u-zoe"))(root))
      assertEquals(byOwner.hcursor.get[Int]("total").toOption, Some(2))

      // --state 按首个提及目标的名册 state 过滤：kai 的 Bot active（grp-dev#10），
      // zoe 的 Bot removed（grp-dev#11，单 ref 行）；conv-alice 两行无名册缓存 ⇒ 两态皆排除
      val active = jsonOf(runSub("mentions", args = Map("state" -> "active"))(root))
      assertEquals(active.hcursor.get[Int]("total").toOption, Some(1))
      assert(
        active.hcursor
          .downField("results")
          .as[List[Json]]
          .toOption
          .get
          .forall(
            _.hcursor.get[String]("botState").toOption.contains("active")
          )
      )
      val removed = jsonOf(runSub("mentions", args = Map("state" -> "removed"))(root))
      assertEquals(removed.hcursor.get[Int]("total").toOption, Some(1))
      assertEquals(
        removed.hcursor.downField("results").downArray.downField("messageId").as[String].toOption,
        Some("11")
      )
      // 非法 state 拒绝
      runSub("mentions", args = Map("state" -> "bogus"))(root) match
        case CliResult.Error(msg, _) => assert(msg.contains("--state"))
        case other => fail(s"unexpected: $other")
    }

  test("GBP-SCN-024: read-only open (zero row change), audit SocialReadAudit(source=cli) per subcommand"):
    withTempRoot { root =>
      seedStore(root)
      seedMentions(root)
      val dbFile = root / "social-db" / "social.db"
      val before = snapshot(root)
      val mtimeBefore = os.mtime(dbFile)

      runSub("convs")(root)
      runSub("read", args = Map("conv" -> "conv-alice", "around" -> "4"))(root)
      runSub("search", pos = List("needle"))(root)
      runSub("mentions")(root)

      assertEquals(snapshot(root), before, "CLI path must not change any row in social.db")
      assertEquals(os.mtime(dbFile), mtimeBefore, "CLI path must not touch the db file")

      val lines = auditLines(root)
      assertEquals(lines.map(_.hcursor.get[String]("source").toOption.get), List.fill(4)("cli"))
      assertEquals(
        lines.map(_.hcursor.get[String]("action").toOption.get),
        List("list_conversations", "read_messages", "search_messages", "mentions")
      )
      assert(lines.forall(_.hcursor.get[String]("caller").toOption.contains("cli")))
      assert(lines.forall(_.hcursor.get[String]("status").toOption.contains("ok")))
      assert(lines.forall(_.hcursor.get[Int]("hitCount").toOption.exists(_ > 0)))

      // 校验失败也落审计（status=error, hitCount=0）
      runSub("read", args = Map("conv" -> "conv-alice", "around" -> "3", "before" -> "2"))(root)
      val errLine = auditLines(root).last
      assertEquals(errLine.hcursor.get[String]("status").toOption, Some("error"))
      assertEquals(errLine.hcursor.get[Int]("hitCount").toOption, Some(0))
    }

  test("schema migration: legacy schema-2 db upgrades additively (old data intact) and re-open is idempotent"):
    withTempRoot { root =>
      val db = root / "social-db" / "social.db"
      os.makeDir.all(db / os.up)
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString)
      val legacyMessages =
        """CREATE TABLE IF NOT EXISTS messages (
          |  conversation_id TEXT NOT NULL,
          |  message_id INTEGER NOT NULL,
          |  sender_id TEXT NOT NULL,
          |  kind TEXT NOT NULL,
          |  body TEXT NOT NULL,
          |  created_at INTEGER NOT NULL,
          |  origin TEXT,
          |  sender_device_id TEXT,
          |  sender_bot TEXT,
          |  attachments_json TEXT,
          |  media_path TEXT,
          |  PRIMARY KEY(conversation_id, message_id)
          |)""".stripMargin
      try
        val st = conn.createStatement()
        st.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        st.execute(
          "CREATE TABLE IF NOT EXISTS conversations (conversation_id TEXT PRIMARY KEY, kind TEXT NOT NULL, peer_id TEXT NOT NULL, title TEXT NOT NULL, last_message_id INTEGER, last_message_at INTEGER, updated_at INTEGER NOT NULL)"
        )
        st.execute(legacyMessages)
        st.execute(
          "CREATE TABLE IF NOT EXISTS roster_group_members (group_id TEXT NOT NULL, user_id TEXT NOT NULL, synced_at INTEGER NOT NULL, PRIMARY KEY(group_id, user_id))"
        )
        st.execute("INSERT INTO meta VALUES('schema_version','2')")
        st.execute(
          "INSERT INTO conversations VALUES('conv-old','friend','u-old','Old Pal',1,1000,1000)"
        )
        st.execute(
          "INSERT INTO messages(conversation_id,message_id,sender_id,kind,body,created_at,origin) VALUES('conv-old',1,'u-old','text','legacy line',1000,'user')"
        )
        st.close()
      finally conn.close()

      val store = new SocialHistoryStore(() => root)
      // 引擎写路径打开 ⇒ runDdl 应用 schema 3（加性：mentions_json 列 + roster_group_bots 表）。
      // markGlobalHarvestDone = 无条件写 meta 的最小写入口（upsertMessages 对空列表会短路跳过写路径）。
      assert(store.markGlobalHarvestDone().unsafeRunSync().isRight)

      val check = DriverManager.getConnection("jdbc:sqlite:" + db.toString)
      try
        val st = check.createStatement()
        def columnNames(table: String): List[String] =
          val rs = st.executeQuery(s"PRAGMA table_info($table)")
          try
            val b = List.newBuilder[String]
            while rs.next() do b += rs.getString("name")
            b.result()
          finally rs.close()
        assert(columnNames("messages").contains("mentions_json"), "mentions_json column must be added")
        assert(columnNames("messages").contains("sender_bot"), "sender_bot column must survive the migration")
        assert(
          columnNames("roster_group_bots").contains("state"),
          "roster_group_bots table must exist with state column"
        )
        assert(
          columnNames("bot_group_context_cursor").contains("last_message_id"),
          "bot_group_context_cursor table must exist with cursor column (schema 5 additive)"
        )
        val rs = st.executeQuery("SELECT conversation_id, message_id, body FROM messages ORDER BY message_id")
        try
          assert(rs.next())
          assertEquals(rs.getString(1), "conv-old")
          assertEquals(rs.getLong(2), 1L)
          assertEquals(rs.getString(3), "legacy line")
          assert(!rs.next(), "legacy rows must not be duplicated by migration")
        finally rs.close()
        val ver = st.executeQuery("SELECT value FROM meta WHERE key='schema_version'")
        try
          assert(ver.next())
          // 当前版本钉 = SocialHistoryStore.SchemaVersion（群 Bot 上下文游标批升 5）
          assertEquals(ver.getString(1), "5")
        finally ver.close()
        st.close()
      finally check.close()

      // 第二次打开（幂等）：无报错、行数不变、版本仍 5
      assert(store.markGlobalHarvestDone().unsafeRunSync().isRight)
      val check2 = DriverManager.getConnection("jdbc:sqlite:" + db.toString)
      try
        val st = check2.createStatement()
        val cnt = st.executeQuery("SELECT COUNT(*) FROM messages")
        try assertEquals(cnt.getLong(1), 1L)
        finally cnt.close()
        val ver = st.executeQuery("SELECT value FROM meta WHERE key='schema_version'")
        try assertEquals(ver.getString(1), "5")
        finally ver.close()
        st.close()
      finally check2.close()
    }

  test("mentions query tolerates a schema-2 db (no mentions_json column): empty result, no crash, no migration"):
    withTempRoot { root =>
      val db = root / "social-db" / "social.db"
      os.makeDir.all(db / os.up)
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString)
      try
        val st = conn.createStatement()
        st.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        st.execute(
          "CREATE TABLE conversations (conversation_id TEXT PRIMARY KEY, kind TEXT NOT NULL, peer_id TEXT NOT NULL, title TEXT NOT NULL, last_message_id INTEGER, last_message_at INTEGER, updated_at INTEGER NOT NULL)"
        )
        st.execute(
          "CREATE TABLE messages (conversation_id TEXT NOT NULL, message_id INTEGER NOT NULL, sender_id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(conversation_id, message_id))"
        )
        st.execute("INSERT INTO meta VALUES('schema_version','2')")
        st.execute(
          "INSERT INTO messages(conversation_id,message_id,sender_id,kind,body,created_at) VALUES('c',1,'u','text','hello',1)"
        )
        st.close()
      finally conn.close()
      val mtimeBefore = os.mtime(db)

      runSub("mentions")(root) match
        case CliResult.Json(j) =>
          assertEquals(j.hcursor.get[Int]("total").toOption, Some(0))
          assertEquals(j.hcursor.downField("results").as[List[Json]].toOption, Some(Nil))
        case other => fail(s"unexpected: $other")

      assertEquals(os.mtime(db), mtimeBefore, "read-only CLI must not migrate the schema-2 db on its own")
    }

end MessagesSocialCommandsSpec
