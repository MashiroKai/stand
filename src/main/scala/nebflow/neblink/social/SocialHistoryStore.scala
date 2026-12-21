package nebflow.neblink.social

import cats.effect.IO
import io.circe.*
import io.circe.parser.*
import io.circe.syntax.*
import nebflow.core.{SocialMentionHit, SocialMentionRef, SocialSearchMessageHit}
import nebflow.neblink.core.*
import nebflow.neblink.core.FriendCodecs.MyGroupBotRow
import nebflow.neblink.core.FriendCodecs.given
import nebflow.shared.{FriendSummary, GroupSummary, PathUtil, SocialMessageEntry, SocialMessageWindow}
import org.slf4j.LoggerFactory
import org.sqlite.SQLiteConfig

import java.sql.{Connection, DriverManager, PreparedStatement, ResultSet, SQLException}
import java.util.Locale

final case class SocialStoreError(
  code: String,
  message: String,
  quarantinedPath: Option[String] = None
):

  def asStructuredJson: Json =
    Json.obj(
      "error" -> Json.fromString(code),
      "message" -> Json.fromString(message),
      "quarantinedPath" -> quarantinedPath.fold(Json.Null)(Json.fromString)
    )

final case class DeliveryState(
  conversationId: String,
  lastDeliveredId: Long,
  harvestedUpto: Long,
  harvestDone: Boolean,
  updatedAt: Long
)

final case class StoredMessageRecord(
  conversationId: String,
  message: MessageSummary,
  mediaPath: Option[String]
)

object SocialHistoryStore:
  // 2 = 批5（2026-12-12）加性列 sender_bot（幂等 ALTER 补列）
  // 3 = group-bot 批0（2026-12-14）加性：messages.mentions_json 列 + roster_group_bots
  //     名册缓存表（幂等 columnExists 补列套路；schema 2 旧库升级后旧数据零丢失）
  // 4 = group-bot 批2（2026-12-14）加性：bot_group_triggers 触发幂等台账表
  //     （message_id 主键，state ∈ injected|missed|failed，design §7）。
  //     🔴 更正（2026-12-20）：本行旧注还声称 schema 4 加了「messages sender_name
  //     补列」——查无此列（messages 全部 ALTER 只有 sender_bot / mentions_json 两行，
  //     全仓 grep `sender_name` 零命中），系旧注笔误；显示名走 roster_people_names
  //     缓存表，不加列。
  // 5 = 群 Bot 会话缺陷修复批（2026-12-20）加性：bot_group_context_cursor 上下文
  //     增量游标表（(conversation_id, bot_id) 主键，last_message_id = 已注入到哪，
  //     GBP 增量注入裁定：只增不回退）。
  val SchemaVersion: Int = 5
  val CodeCorrupt: String = "SOCIAL_STORE_CORRUPT"
  val CodeUnavailable: String = "SOCIAL_STORE_UNAVAILABLE"

  val DefaultBudgetBytes: Long = 512L * 1024L * 1024L // 512 MiB conservative default
  val DefaultBackupKeepCount: Int = 5

  def dbDirOf(dataRoot: os.Path): os.Path = dataRoot / "social-db"
  def dbPathOf(dataRoot: os.Path): os.Path = dbDirOf(dataRoot) / "social.db"
  def mediaDirOf(dataRoot: os.Path): os.Path = dataRoot / "social-media"
  def backupDirOf(dataRoot: os.Path): os.Path = dataRoot / "social-backups"

  private val DdlStatements: List[String] = List(
    """CREATE TABLE IF NOT EXISTS meta (
      |  key TEXT PRIMARY KEY,
      |  value TEXT NOT NULL
      |)""".stripMargin,
    """CREATE TABLE IF NOT EXISTS conversations (
      |  conversation_id TEXT PRIMARY KEY,
      |  kind TEXT NOT NULL CHECK(kind IN ('friend','group','device')),
      |  peer_id TEXT NOT NULL,
      |  title TEXT NOT NULL,
      |  last_message_id INTEGER,
      |  last_message_at INTEGER,
      |  updated_at INTEGER NOT NULL
      |)""".stripMargin,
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
      |)""".stripMargin,
    "CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at, message_id)",
    "CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC, message_id DESC)",
    """CREATE TABLE IF NOT EXISTS delivery_state (
      |  conversation_id TEXT PRIMARY KEY,
      |  last_delivered_id INTEGER NOT NULL DEFAULT 0,
      |  harvested_upto INTEGER NOT NULL DEFAULT 0,
      |  harvest_done INTEGER NOT NULL DEFAULT 0,
      |  updated_at INTEGER NOT NULL
      |)""".stripMargin,
    """CREATE TABLE IF NOT EXISTS roster_friends (
      |  user_id TEXT PRIMARY KEY,
      |  username TEXT NOT NULL,
      |  display_name TEXT NOT NULL,
      |  blocked INTEGER NOT NULL DEFAULT 0,
      |  synced_at INTEGER NOT NULL
      |)""".stripMargin,
    """CREATE TABLE IF NOT EXISTS roster_groups (
      |  group_id TEXT PRIMARY KEY,
      |  title TEXT NOT NULL,
      |  synced_at INTEGER NOT NULL
      |)""".stripMargin,
    """CREATE TABLE IF NOT EXISTS roster_group_members (
      |  group_id TEXT NOT NULL,
      |  user_id TEXT NOT NULL,
      |  synced_at INTEGER NOT NULL,
      |  PRIMARY KEY(group_id, user_id)
      |)""".stripMargin,
    // group-bot 批0（2026-12-14，design §2.3/D7）：群内 Bot 名册的**本地缓存**表 ——
    // 镜像服务端 `GET /api/my-group-bots` 对账行（`MyGroupBotEntry`：全部 state 的行
    // 都进缓存，`removed` 行正是清桥绑定的信号）+ `synced_at`。主键 = 复合身份
    // `(conversation_id, owner_user_id, bot_id)`（`bot-<8hex>` 非全局唯一，design D10）。
    // 服务端 `group_bots` 的 `intro/avatar_json/expires_ms` 不进缓存（对账面不携带；
    // 后续批次按需走同款 columnExists 加列）。本批只做加性 DDL，写入方在批2 引擎。
    """CREATE TABLE IF NOT EXISTS roster_group_bots (
      |  conversation_id TEXT NOT NULL,
      |  owner_user_id   TEXT NOT NULL,
      |  bot_id          TEXT NOT NULL,
      |  display_name    TEXT NOT NULL,
      |  state           TEXT NOT NULL,
      |  host_device_id  TEXT,
      |  created_ms      INTEGER NOT NULL,
      |  approved_ms     INTEGER,
      |  activated_ms    INTEGER,
      |  removed_ms      INTEGER,
      |  removed_by      TEXT,
      |  synced_at       INTEGER NOT NULL,
      |  PRIMARY KEY (conversation_id, owner_user_id, bot_id)
      |)""".stripMargin,
    "CREATE INDEX IF NOT EXISTS idx_roster_group_bots_owner ON roster_group_bots(owner_user_id, bot_id)",
    // group-bot 批2（2026-12-14，design §7）：触发幂等台账 —— 同 `message_id` 只注入
    // 一次（GBP-SCN-017：实时推送与补拉两条路径先后到达，第二次仅更新/跳过）。
    // `state` 值域 = `injected | missed | failed`（GBP-SCN-019：30 分钟窗口外的 `@`
    // 只记 missed，不注入；注入写失败落 failed）。每设备本地一份（social.db 按设备
    // 隔离，跨设备防双注入主闸 = BotRecord 匹配），reserve-then-inject：
    // INSERT OR IGNORE 先记账，注入失败 UPDATE state='failed'。
    """CREATE TABLE IF NOT EXISTS bot_group_triggers (
      |  message_id      TEXT PRIMARY KEY,
      |  conversation_id TEXT NOT NULL,
      |  bot_id          TEXT NOT NULL,
      |  state           TEXT NOT NULL,
      |  injected_ms     INTEGER
      |)""".stripMargin,
    // group-bot 批2（2026-12-14，design §6.1）：群成员**显示名缓存** —— 群上下文块
    // `<发言人显示名> · <时间>` 行的渲染源。历史接口行**不带名字卡**（服务端
    // `MessageDto` 无 sender 名，`8-key`/历史字段红线禁扩）；写面 = ①群成员名册
    // 拉取（`NeblinkClient.listGroupMembers`，2026-12-20 批接入，触发路径按需
    // fetch-on-miss）+ ②`roster_friends` 好友名（查询侧并集回退）。加性覆盖写
    // （同一 user 新行覆盖旧名），零协议改动。
    """CREATE TABLE IF NOT EXISTS roster_people_names (
      |  user_id      TEXT PRIMARY KEY,
      |  display_name TEXT NOT NULL,
      |  updated_at   INTEGER NOT NULL
      |)""".stripMargin,
    // 群 Bot 会话缺陷修复批（2026-12-20）：上下文**增量注入游标** —— 每个
    // (群会话, Bot) 记「已注入到哪」（last_message_id，取已投递的最大消息 id =
    // 上一条触发消息 id）。注入侧据此只取游标之后的新群消息（冷启动 = 无行 ⇒
    // 仍带最近 N 条）；`saveGroupContextCursor` 用 MAX 守恒（旧消息补投不得把
    // 游标拉回）。
    """CREATE TABLE IF NOT EXISTS bot_group_context_cursor (
      |  conversation_id TEXT NOT NULL,
      |  bot_id          TEXT NOT NULL,
      |  last_message_id INTEGER NOT NULL,
      |  updated_at      INTEGER NOT NULL,
      |  PRIMARY KEY(conversation_id, bot_id)
      |)""".stripMargin
  )

  def parseMediaPaths(raw: Option[String]): Map[String, String] =
    raw.map(_.trim).filter(_.nonEmpty) match
      case None => Map.empty
      case Some(s) if s.startsWith("{") =>
        decode[Map[String, String]](s).getOrElse(Map.empty)
      case Some(single) =>
        Map("default" -> single)

  def encodeMediaPaths(paths: Map[String, String]): Option[String] =
    val clean = paths.filter { case (k, v) => k.trim.nonEmpty && v.trim.nonEmpty }
    if clean.isEmpty then None
    else if clean.size == 1 && clean.contains("default") then Some(clean("default"))
    else Some(clean.asJson.noSpaces)

  private def isCorruptionException(t: Throwable): Boolean =
    val msg = Option(t.getMessage).getOrElse("").toLowerCase(Locale.ROOT)
    t match
      case _: SQLException =>
        msg.contains("corrupt") ||
        msg.contains("not a database") ||
        msg.contains("file is not a database") ||
        msg.contains("malformed") ||
        msg.contains("sqlite_corrupt") ||
        msg.contains("sqlite_notadb") ||
        msg.contains("disk image is malformed")
      case _ =>
        msg.contains("corrupt") || msg.contains("not a database") || msg.contains("malformed")

  private def escapeLike(input: String): String =
    input
      .replace("\\", "\\\\")
      .replace("%", "\\%")
      .replace("_", "\\_")

final class SocialHistoryStore(dataRootProvider: () => os.Path = () => PathUtil.dataRoot):
  import SocialHistoryStore.*

  private val logger = LoggerFactory.getLogger(getClass)
  private val writeLock = new Object()
  private val lastCorruptionRef = new java.util.concurrent.atomic.AtomicReference[Option[SocialStoreError]](None)

  def currentDataRoot: os.Path = dataRootProvider()
  def currentDbPath: os.Path = dbPathOf(currentDataRoot)
  def currentMediaDir: os.Path = mediaDirOf(currentDataRoot)
  def currentBackupDir: os.Path = backupDirOf(currentDataRoot)

  def lastCorruptionNotice: Option[SocialStoreError] = lastCorruptionRef.get()

  private def openReadOnly(db: os.Path): Connection =
    val cfg = new SQLiteConfig()
    cfg.setReadOnly(true)
    val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString, cfg.toProperties)
    setBusyTimeout(conn)
    conn

  private def openReadWrite(db: os.Path): Connection =
    os.makeDir.all(db / os.up)
    val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString)
    setJournalWal(conn)
    setBusyTimeout(conn)
    runDdl(conn)
    conn

  private def setJournalWal(conn: Connection): Unit =
    val st = conn.createStatement()
    try
      st.execute("PRAGMA journal_mode=WAL")
      st.execute("PRAGMA synchronous=NORMAL")
    finally st.close()

  private def setBusyTimeout(conn: Connection): Unit =
    val st = conn.createStatement()
    try st.execute("PRAGMA busy_timeout=10000")
    finally st.close()

  private def runDdl(conn: Connection): Unit =
    val st = conn.createStatement()
    try
      DdlStatements.foreach(st.execute)
      // 加性列（批5 2026-12-12）：既有库的 messages 表没有 `sender_bot` —— CREATE TABLE
      // IF NOT EXISTS 不会补列 ⇒ 这里幂等补一次（PRAGMA table_info 先判，缺才 ALTER）。
      // 旧库补列后既有行的值为 NULL ⇒ 反序列化为 None（= 无身份的普通消息，零迁移）。
      if !columnExists(st, "messages", "sender_bot") then st.execute("ALTER TABLE messages ADD COLUMN sender_bot TEXT")
      // 加性列（group-bot 批0 2026-12-14）：服务端批1 的 `mentions_json` 本地镜像 ——
      // wire 形态 `[{"ownerUserId":…,"botId":…}]`（服务端裁决后的提及集）。旧库补列后
      // 既有行值为 NULL ⇒ 查询侧按「无提及」处理（零迁移）。只读 CLI 路径不跑本段
      // DDL（openReadOnly 不进 runDdl）—— schema 2 旧库上由引擎的写路径按需升级。
      if !columnExists(st, "messages", "mentions_json") then
        st.execute("ALTER TABLE messages ADD COLUMN mentions_json TEXT")
    finally st.close()
    val ps = conn.prepareStatement("INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)")
    try
      ps.setString(1, SchemaVersion.toString)
      ps.executeUpdate()
    finally ps.close()

  private def columnExists(st: java.sql.Statement, table: String, column: String): Boolean =
    val rs = st.executeQuery(s"PRAGMA table_info($table)")
    try
      var found = false
      while rs.next() && !found do found = rs.getString("name") == column
      found
    finally rs.close()

  private def withRead[A](f: Connection => A): IO[Either[SocialStoreError, Option[A]]] =
    IO.blocking {
      val db = currentDbPath
      if !os.isFile(db) then Right(None)
      else
        try
          val conn = openReadOnly(db)
          try Right(Some(f(conn)))
          finally conn.close()
        catch
          case t: Throwable =>
            val code = if isCorruptionException(t) then CodeCorrupt else CodeUnavailable
            Left(SocialStoreError(code, s"Failed to read social history store ($db): ${t.getMessage}"))
    }

  private def withWrite[A](f: Connection => A): IO[Either[SocialStoreError, A]] =
    IO.blocking {
      writeLock.synchronized {
        val db = currentDbPath
        try
          val conn = openReadWrite(db)
          try
            conn.setAutoCommit(false)
            val res = f(conn)
            conn.commit()
            Right(res)
          catch
            case t: Throwable =>
              try conn.rollback()
              catch case _: Throwable => ()
              throw t
          finally
            try conn.close()
            catch case _: Throwable => ()
        catch
          case t: Throwable =>
            val quarantined =
              if isCorruptionException(t) && os.exists(db) then quarantineCorruptLocked(db, t.getMessage)
              else None
            val code = if isCorruptionException(t) || quarantined.isDefined then CodeCorrupt else CodeUnavailable
            val err = SocialStoreError(
              code,
              s"Failed to write social history store ($db): ${t.getMessage}",
              quarantined
            )
            if quarantined.isDefined then lastCorruptionRef.set(Some(err))
            Left(err)
      }
    }

  private def quarantineCorruptLocked(db: os.Path, reason: String): Option[String] =
    try
      if !os.exists(db) then None
      else
        val ts = System.currentTimeMillis()
        val target = db / os.up / s"${db.last}.corrupt-$ts"
        os.move(db, target, replaceExisting = true)
        List("-wal", "-shm", "-journal").foreach { suffix =>
          val sidecar = db / os.up / s"${db.last}$suffix"
          if os.exists(sidecar) then
            try os.remove(sidecar)
            catch case _: Throwable => ()
        }
        logger.error(
          s"social_store_quarantined code=$CodeCorrupt path=$db quarantinedPath=$target reason=$reason"
        )
        Some(target.toString)
    catch
      case e: Throwable =>
        logger.error(s"social_store_quarantine_failed path=$db err=${e.getMessage}")
        None

  /**
   * Boot health check: if social.db exists and is corrupt/unreadable, quarantine it,
   * record the notice, and rebuild an empty database so live delivery continues working.
   */
  def initOrRecover(): IO[Either[SocialStoreError, Unit]] =
    IO.blocking {
      writeLock.synchronized {
        val db = currentDbPath
        if !os.isFile(db) then Right(())
        else
          val checkErr =
            try
              val conn = openReadOnly(db)
              try
                val st = conn.createStatement()
                try
                  val rs = st.executeQuery("PRAGMA quick_check(1)")
                  try
                    if rs.next() && rs.getString(1).equalsIgnoreCase("ok") then None
                    else Some("PRAGMA quick_check failed")
                  finally rs.close()
                finally st.close()
              finally conn.close()
            catch case t: Throwable => Some(Option(t.getMessage).getOrElse(t.getClass.getSimpleName))

          checkErr match
            case None => Right(())
            case Some(reason) =>
              val quarantined = quarantineCorruptLocked(db, reason)
              val err = SocialStoreError(
                CodeCorrupt,
                s"Corrupt social history store quarantined at boot: $reason",
                quarantined
              )
              lastCorruptionRef.set(Some(err))
              try
                val fresh = openReadWrite(db)
                fresh.close()
              catch case _: Throwable => ()
              Left(err)
      }
    }

  def upsertMessages(
    conversationId: String,
    kind: String,
    peerId: String,
    title: String,
    messages: List[MessageSummary],
    mediaPathsByMsgId: Map[Long, Map[String, String]] = Map.empty,
    advanceDeliveryWatermark: Boolean = true
  ): IO[Either[SocialStoreError, Int]] =
    if conversationId.trim.isEmpty || messages.isEmpty then IO.pure(Right(0))
    else
      val normKind = kind match
        case "group" | "device" | "friend" => kind
        case _ => "friend"
      val now = System.currentTimeMillis()
      withWrite { conn =>
        val validMsgs = messages.filter(_.id > 0L)
        if validMsgs.isEmpty then 0
        else
          val upsertMsgSql =
            """INSERT INTO messages(
              |  conversation_id, message_id, sender_id, kind, body, created_at,
              |  origin, sender_device_id, sender_bot, attachments_json, media_path, mentions_json
              |) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              |ON CONFLICT(conversation_id, message_id) DO UPDATE SET
              |  sender_id = excluded.sender_id,
              |  kind = excluded.kind,
              |  body = excluded.body,
              |  created_at = excluded.created_at,
              |  origin = COALESCE(excluded.origin, messages.origin),
              |  sender_device_id = COALESCE(excluded.sender_device_id, messages.sender_device_id),
              |  sender_bot = COALESCE(excluded.sender_bot, messages.sender_bot),
              |  attachments_json = COALESCE(excluded.attachments_json, messages.attachments_json),
              |  media_path = COALESCE(excluded.media_path, messages.media_path),
              |  mentions_json = COALESCE(excluded.mentions_json, messages.mentions_json)
              |""".stripMargin
          val ps = conn.prepareStatement(upsertMsgSql)
          try
            validMsgs.foreach { m =>
              ps.setString(1, conversationId)
              ps.setLong(2, m.id)
              ps.setString(3, m.senderId)
              ps.setString(4, m.kind)
              ps.setString(5, m.body)
              ps.setLong(6, m.createdAt)
              m.origin match
                case Some(o) => ps.setString(7, o)
                case None => ps.setNull(7, java.sql.Types.VARCHAR)
              m.senderDeviceId match
                case Some(sd) => ps.setString(8, sd)
                case None => ps.setNull(8, java.sql.Types.VARCHAR)
              m.senderBot match
                case Some(sb) => ps.setString(9, encodeSenderBotJson(sb))
                case None => ps.setNull(9, java.sql.Types.VARCHAR)
              m.attachments.filter(_.nonEmpty) match
                case Some(atts) => ps.setString(10, atts.asJson.noSpaces)
                case None => ps.setNull(10, java.sql.Types.VARCHAR)
              mediaPathsByMsgId.get(m.id).flatMap(encodeMediaPaths) match
                case Some(mp) => ps.setString(11, mp)
                case None => ps.setNull(11, java.sql.Types.VARCHAR)
              // 群聊 Bot 批2：`mentions_json` 本地镜像补写 —— 服务端裁决提及集
              // `[{ownerUserId,botId}]` 逐字落列（批0 只建列不写入；queryMentions
              // 与批2 触发判定的数据源）。None ⇒ NULL（= 无提及，零迁移）。
              m.mentions.filter(_.nonEmpty) match
                case Some(refs) => ps.setString(12, refs.asJson.noSpaces)
                case None => ps.setNull(12, java.sql.Types.VARCHAR)
              ps.addBatch()
            }
            ps.executeBatch()
          finally ps.close()

          val latest = validMsgs.maxBy(_.id)
          val upsertConvSql =
            """INSERT INTO conversations(
              |  conversation_id, kind, peer_id, title, last_message_id, last_message_at, updated_at
              |) VALUES(?, ?, ?, ?, ?, ?, ?)
              |ON CONFLICT(conversation_id) DO UPDATE SET
              |  kind = excluded.kind,
              |  peer_id = CASE WHEN excluded.peer_id <> '' THEN excluded.peer_id ELSE conversations.peer_id END,
              |  title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE conversations.title END,
              |  last_message_id = CASE
              |    WHEN conversations.last_message_id IS NULL OR excluded.last_message_id >= conversations.last_message_id
              |    THEN excluded.last_message_id ELSE conversations.last_message_id END,
              |  last_message_at = CASE
              |    WHEN conversations.last_message_id IS NULL OR excluded.last_message_id >= conversations.last_message_id
              |    THEN excluded.last_message_at ELSE conversations.last_message_at END,
              |  updated_at = excluded.updated_at
              |""".stripMargin
          val cps = conn.prepareStatement(upsertConvSql)
          try
            cps.setString(1, conversationId)
            cps.setString(2, normKind)
            cps.setString(3, peerId)
            cps.setString(4, title)
            cps.setLong(5, latest.id)
            cps.setLong(6, latest.createdAt)
            cps.setLong(7, now)
            cps.executeUpdate()
          finally cps.close()

          if advanceDeliveryWatermark then
            val maxId = validMsgs.map(_.id).max
            val dsSql =
              """INSERT INTO delivery_state(conversation_id, last_delivered_id, harvested_upto, harvest_done, updated_at)
                |VALUES(?, ?, 0, 0, ?)
                |ON CONFLICT(conversation_id) DO UPDATE SET
                |  last_delivered_id = MAX(delivery_state.last_delivered_id, excluded.last_delivered_id),
                |  updated_at = excluded.updated_at
                |""".stripMargin
            val dps = conn.prepareStatement(dsSql)
            try
              dps.setString(1, conversationId)
              dps.setLong(2, maxId)
              dps.setLong(3, now)
              dps.executeUpdate()
            finally dps.close()

          validMsgs.size
      }

  def listMessages(
    conversationId: String,
    after: Long = 0L,
    limit: Int = 50
  ): IO[Either[SocialStoreError, List[MessageSummary]]] =
    listMessagesWithMedia(conversationId, after, limit).map(_.map(_.map(_.message)))

  /**
   * `sender_bot` 列编解码（单点）：列里存 `{"id":..,"name":..}` —— 与 wire codec 的
   *  `senderBot` 形状同源（`name` 缺席即省键）。损坏/空值 ⇒ None（不抛，历史行零风险）。
   */
  private def encodeSenderBotJson(sb: SenderBotIdentity): String =
    Json.fromFields(List("id" -> sb.id.asJson) ++ sb.name.map(n => "name" -> n.asJson)).noSpaces

  private def decodeSenderBotJson(raw: String): Option[SenderBotIdentity] =
    io.circe.parser.parse(raw).toOption.flatMap(_.asObject).flatMap { o =>
      o("id").flatMap(_.asString).map(_.trim).filter(_.nonEmpty).map { id =>
        SenderBotIdentity(id, o("name").flatMap(_.asString).map(_.trim).filter(_.nonEmpty))
      }
    }

  private def readStoredMessageRecord(conversationId: String, rs: java.sql.ResultSet): StoredMessageRecord =
    val atts = Option(rs.getString("attachments_json"))
      .filter(_.trim.nonEmpty)
      .flatMap(raw => decode[List[AttachmentSummary]](raw).toOption)
    val msg = MessageSummary(
      id = rs.getLong("message_id"),
      senderId = rs.getString("sender_id"),
      kind = rs.getString("kind"),
      body = rs.getString("body"),
      createdAt = rs.getLong("created_at"),
      attachments = atts,
      origin = Option(rs.getString("origin")).filter(_.nonEmpty),
      senderDeviceId = Option(rs.getString("sender_device_id")).filter(_.nonEmpty),
      senderBot = Option(rs.getString("sender_bot")).filter(_.trim.nonEmpty).flatMap(decodeSenderBotJson),
      // 群聊 Bot 批2：`mentions_json` 镜像列读回（空/损坏 ⇒ None，零风险）。
      // 列形态 `[{ownerUserId,botId}]` = SocialMentionRef.decodeJson 的直接输入。
      mentions = Option(rs.getString("mentions_json"))
        .filter(_.trim.nonEmpty)
        .map(raw => SocialMentionRef.decodeJson(raw))
        .filter(_.nonEmpty)
    )
    StoredMessageRecord(
      conversationId = conversationId,
      message = msg,
      mediaPath = Option(rs.getString("media_path")).filter(_.nonEmpty)
    )

  def listMessagesWithMedia(
    conversationId: String,
    after: Long = 0L,
    limit: Int = 50
  ): IO[Either[SocialStoreError, List[StoredMessageRecord]]] =
    val boundedLimit = math.max(1, math.min(limit, 500))
    withRead { conn =>
      val ps = conn.prepareStatement(
        """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json, media_path, mentions_json
          |FROM messages
          |WHERE conversation_id = ? AND message_id > ?
          |ORDER BY message_id ASC
          |LIMIT ?
          |""".stripMargin
      )
      try
        ps.setString(1, conversationId)
        ps.setLong(2, after)
        ps.setInt(3, boundedLimit)
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[StoredMessageRecord]
          while rs.next() do buf += readStoredMessageRecord(conversationId, rs)
          buf.result()
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  def listMessagesBeforeWithMedia(
    conversationId: String,
    before: Long,
    limit: Int = 50
  ): IO[Either[SocialStoreError, (List[StoredMessageRecord], Boolean)]] =
    val boundedLimit = math.max(1, math.min(limit, 500))
    withRead { conn =>
      val ps = conn.prepareStatement(
        """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json, media_path, mentions_json
          |FROM messages
          |WHERE conversation_id = ? AND message_id < ?
          |ORDER BY message_id DESC
          |LIMIT ?
          |""".stripMargin
      )
      try
        ps.setString(1, conversationId)
        ps.setLong(2, before)
        ps.setInt(3, boundedLimit + 1)
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[StoredMessageRecord]
          while rs.next() do buf += readStoredMessageRecord(conversationId, rs)
          val descRows = buf.result()
          val hasMore = descRows.size > boundedLimit
          val pageAsc = descRows.take(boundedLimit).reverse
          (pageAsc, hasMore)
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse((Nil, false))))

  /**
   * Keyset-paginated message window (`around` | `before` | `after` | latest).
   * Strictly uses `message_id` keyset predicates — zero `OFFSET`.
   */
  def listMessagesWindow(
    conversationId: String,
    around: Option[Long] = None,
    before: Option[Long] = None,
    after: Option[Long] = None,
    limit: Int = 50
  ): IO[Either[SocialStoreError, SocialMessageWindow]] =
    val boundedLimit = math.max(1, math.min(limit, 200))

    def readRow(rs: java.sql.ResultSet): SocialMessageEntry =
      SocialMessageEntry(
        id = rs.getLong("message_id"),
        senderId = rs.getString("sender_id"),
        kind = rs.getString("kind"),
        body = rs.getString("body"),
        createdAt = rs.getLong("created_at")
      )

    def queryDesc(
      conn: java.sql.Connection,
      sql: String,
      setup: java.sql.PreparedStatement => Unit
    ): List[SocialMessageEntry] =
      val ps = conn.prepareStatement(sql)
      try
        setup(ps)
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[SocialMessageEntry]
          while rs.next() do buf += readRow(rs)
          buf.result()
        finally rs.close()
      finally ps.close()

    def existsMsg(conn: java.sql.Connection, sql: String, setup: java.sql.PreparedStatement => Unit): Boolean =
      val ps = conn.prepareStatement(sql)
      try
        setup(ps)
        val rs = ps.executeQuery()
        try rs.next()
        finally rs.close()
      finally ps.close()

    withRead { conn =>
      (around, before, after) match
        case (Some(anchorId), _, _) =>
          val beforeTarget = boundedLimit / 2
          val rawBefore =
            if beforeTarget > 0 then
              queryDesc(
                conn,
                """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json
                  |FROM messages
                  |WHERE conversation_id = ? AND message_id < ?
                  |ORDER BY message_id DESC
                  |LIMIT ?
                  |""".stripMargin,
                ps =>
                  ps.setString(1, conversationId)
                  ps.setLong(2, anchorId)
                  ps.setInt(3, beforeTarget + 1)
              )
            else Nil
          val hasBefore =
            if beforeTarget > 0 then rawBefore.size > beforeTarget
            else
              existsMsg(
                conn,
                "SELECT 1 FROM messages WHERE conversation_id = ? AND message_id < ? LIMIT 1",
                ps =>
                  ps.setString(1, conversationId)
                  ps.setLong(2, anchorId)
              )
          val beforeMsgs = rawBefore.take(beforeTarget).reverse

          val anchorMsgs = queryDesc(
            conn,
            """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json
              |FROM messages
              |WHERE conversation_id = ? AND message_id = ?
              |LIMIT 1
              |""".stripMargin,
            ps =>
              ps.setString(1, conversationId)
              ps.setLong(2, anchorId)
          )

          val afterTarget = math.max(0, boundedLimit - beforeMsgs.size - anchorMsgs.size)
          val rawAfter =
            if afterTarget > 0 then
              queryDesc(
                conn,
                """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json
                  |FROM messages
                  |WHERE conversation_id = ? AND message_id > ?
                  |ORDER BY message_id ASC
                  |LIMIT ?
                  |""".stripMargin,
                ps =>
                  ps.setString(1, conversationId)
                  ps.setLong(2, anchorId)
                  ps.setInt(3, afterTarget + 1)
              )
            else Nil
          val hasAfter =
            if afterTarget > 0 then rawAfter.size > afterTarget
            else
              existsMsg(
                conn,
                "SELECT 1 FROM messages WHERE conversation_id = ? AND message_id > ? LIMIT 1",
                ps =>
                  ps.setString(1, conversationId)
                  ps.setLong(2, anchorId)
              )
          val afterMsgs = rawAfter.take(afterTarget)
          SocialMessageWindow(beforeMsgs ++ anchorMsgs ++ afterMsgs, hasBefore = hasBefore, hasAfter = hasAfter)

        case (None, Some(beforeId), _) =>
          val raw = queryDesc(
            conn,
            """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json
              |FROM messages
              |WHERE conversation_id = ? AND message_id < ?
              |ORDER BY message_id DESC
              |LIMIT ?
              |""".stripMargin,
            ps =>
              ps.setString(1, conversationId)
              ps.setLong(2, beforeId)
              ps.setInt(3, boundedLimit + 1)
          )
          val hasBefore = raw.size > boundedLimit
          val hasAfter = existsMsg(
            conn,
            "SELECT 1 FROM messages WHERE conversation_id = ? AND message_id >= ? LIMIT 1",
            ps =>
              ps.setString(1, conversationId)
              ps.setLong(2, beforeId)
          )
          SocialMessageWindow(raw.take(boundedLimit).reverse, hasBefore = hasBefore, hasAfter = hasAfter)

        case (None, None, Some(afterId)) =>
          val raw = queryDesc(
            conn,
            """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json
              |FROM messages
              |WHERE conversation_id = ? AND message_id > ?
              |ORDER BY message_id ASC
              |LIMIT ?
              |""".stripMargin,
            ps =>
              ps.setString(1, conversationId)
              ps.setLong(2, afterId)
              ps.setInt(3, boundedLimit + 1)
          )
          val hasAfter = raw.size > boundedLimit
          val hasBefore = existsMsg(
            conn,
            "SELECT 1 FROM messages WHERE conversation_id = ? AND message_id <= ? LIMIT 1",
            ps =>
              ps.setString(1, conversationId)
              ps.setLong(2, afterId)
          )
          SocialMessageWindow(raw.take(boundedLimit), hasBefore = hasBefore, hasAfter = hasAfter)

        case (None, None, None) =>
          val raw = queryDesc(
            conn,
            """SELECT message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json
              |FROM messages
              |WHERE conversation_id = ?
              |ORDER BY message_id DESC
              |LIMIT ?
              |""".stripMargin,
            ps =>
              ps.setString(1, conversationId)
              ps.setInt(2, boundedLimit + 1)
          )
          val hasBefore = raw.size > boundedLimit
          SocialMessageWindow(raw.take(boundedLimit).reverse, hasBefore = hasBefore, hasAfter = false)
    }.map(_.map(_.getOrElse(SocialMessageWindow(Nil, hasBefore = false, hasAfter = false))))

  /**
   * 媒体查看器统一索引批 P5（定稿 §5.4）：`around=<messageId>&before=25&after=25`
   * 本地 keyset 窗口（带完整附件载荷）——一次请求到位，绕过前端逐页翻。
   * 返回 (记录, 前有更多, 后有更多, 目标是否存在)。
   */
  def listMessagesAroundWithMedia(
    conversationId: String,
    aroundId: Long,
    beforeCount: Int = 25,
    afterCount: Int = 25
  ): IO[Either[SocialStoreError, (List[StoredMessageRecord], Boolean, Boolean, Boolean)]] =
    val bCount = math.max(0, math.min(beforeCount, 200))
    val aCount = math.max(0, math.min(afterCount, 200))
    val cols =
      "message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json, media_path, mentions_json"
    withRead { conn =>
      def query(sql: String, setup: PreparedStatement => Unit): List[StoredMessageRecord] =
        val ps = conn.prepareStatement(sql)
        try
          setup(ps)
          val rs = ps.executeQuery()
          try
            val buf = List.newBuilder[StoredMessageRecord]
            while rs.next() do buf += readStoredMessageRecord(conversationId, rs)
            buf.result()
          finally rs.close()
        finally ps.close()

      val anchor = query(
        s"SELECT $cols FROM messages WHERE conversation_id = ? AND message_id = ? LIMIT 1",
        ps =>
          ps.setString(1, conversationId); ps.setLong(2, aroundId)
      )
      if anchor.isEmpty then (Nil, false, false, false)
      else
        val beforeRows = query(
          s"SELECT $cols FROM messages WHERE conversation_id = ? AND message_id < ? ORDER BY message_id DESC LIMIT ?",
          ps =>
            ps.setString(1, conversationId); ps.setLong(2, aroundId); ps.setInt(3, bCount + 1)
        )
        val hasBefore = beforeRows.size > bCount
        val beforeMsgs = beforeRows.take(bCount).reverse
        val afterRows = query(
          s"SELECT $cols FROM messages WHERE conversation_id = ? AND message_id > ? ORDER BY message_id ASC LIMIT ?",
          ps =>
            ps.setString(1, conversationId); ps.setLong(2, aroundId); ps.setInt(3, aCount + 1)
        )
        val hasAfter = afterRows.size > aCount
        val afterMsgs = afterRows.take(aCount)
        (beforeMsgs ++ anchor ++ afterMsgs, hasBefore, hasAfter, true)
    }.map(_.map(_.getOrElse((Nil, false, false, false))))

  def searchMessages(
    query: String,
    scope: String = "all",
    targetId: Option[String] = None,
    targetName: Option[String] = None,
    sinceMs: Option[Long] = None,
    untilMs: Option[Long] = None,
    limit: Int = 200
  ): IO[Either[SocialStoreError, List[SocialSearchMessageHit]]] =
    val q = query.trim.toLowerCase(Locale.ROOT)
    if q.isEmpty then IO.pure(Right(Nil))
    else
      val normScope = scope.trim.toLowerCase(Locale.ROOT)
      val tid = targetId.map(_.trim).filter(_.nonEmpty)
      val tname = targetName.map(_.trim.toLowerCase(Locale.ROOT)).filter(_.nonEmpty)
      val boundedLimit = if limit <= 0 then 500 else math.min(limit, 5000)

      withRead { conn =>
        val where = scala.collection.mutable.ListBuffer[String](
          "LOWER(m.body) LIKE ? ESCAPE '\\'"
        )
        val params = scala.collection.mutable.ListBuffer[Any](s"%${escapeLike(q)}%")

        normScope match
          case "friend" =>
            where += "COALESCE(c.kind, 'friend') = 'friend'"
          case "group" =>
            where += "COALESCE(c.kind, 'friend') = 'group'"
          case "device" =>
            where += "COALESCE(c.kind, 'friend') = 'device'"
          case _ => ()

        tid.foreach { id =>
          where += "(m.conversation_id = ? OR COALESCE(c.peer_id, '') = ?)"
          params += id
          params += id
        }
        sinceMs.foreach { s =>
          where += "m.created_at >= ?"
          params += s
        }
        untilMs.foreach { u =>
          where += "m.created_at <= ?"
          params += u
        }

        val sql =
          s"""SELECT m.conversation_id, m.message_id, m.sender_id, m.kind AS msg_kind, m.body, m.created_at,
             |       COALESCE(c.kind, 'friend') AS conv_kind,
             |       COALESCE(c.peer_id, '') AS peer_id,
             |       COALESCE(NULLIF(rg.title, ''), NULLIF(rf.display_name, ''), NULLIF(rf.username, ''), NULLIF(c.title, ''), m.conversation_id) AS source_name,
             |       COALESCE(rf.username, '') AS rf_username,
             |       COALESCE(rf.display_name, '') AS rf_display_name
             |FROM messages m
             |LEFT JOIN conversations c ON m.conversation_id = c.conversation_id
             |LEFT JOIN roster_friends rf ON c.peer_id = rf.user_id
             |LEFT JOIN roster_groups rg ON m.conversation_id = rg.group_id
             |WHERE ${where.mkString(" AND ")}
             |ORDER BY m.created_at DESC, m.message_id DESC
             |LIMIT ?
             |""".stripMargin

        val ps = conn.prepareStatement(sql)
        try
          params.zipWithIndex.foreach {
            case (s: String, idx) => ps.setString(idx + 1, s)
            case (l: Long, idx) => ps.setLong(idx + 1, l)
            case (other, idx) => ps.setString(idx + 1, other.toString)
          }
          ps.setInt(params.size + 1, boundedLimit)

          val rs = ps.executeQuery()
          try
            val buf = List.newBuilder[SocialSearchMessageHit]
            while rs.next() do
              val convId = rs.getString("conversation_id")
              val convKind = rs.getString("conv_kind")
              val srcName = rs.getString("source_name")
              val rfUser = rs.getString("rf_username")
              val rfDisp = rs.getString("rf_display_name")
              val nameOk = tname.forall { needle =>
                srcName.toLowerCase(Locale.ROOT).contains(needle) ||
                rfUser.toLowerCase(Locale.ROOT).contains(needle) ||
                rfDisp.toLowerCase(Locale.ROOT).contains(needle) ||
                convId.toLowerCase(Locale.ROOT).contains(needle)
              }
              if nameOk then
                buf += SocialSearchMessageHit(
                  conversationId = convId,
                  messageId = rs.getLong("message_id"),
                  senderId = rs.getString("sender_id"),
                  kind = rs.getString("msg_kind"),
                  body = rs.getString("body"),
                  createdAt = rs.getLong("created_at"),
                  scope = convKind,
                  sourceName = srcName,
                  peerId = Option(rs.getString("peer_id")).getOrElse("")
                )
            buf.result()
          finally rs.close()
        finally ps.close()
      }.map(_.map(_.getOrElse(Nil)))

  // ─────────── group-bot 批2（2026-12-14，design §6/§7）：触发幂等台账 + 群上下文 + 人名缓存 ───────────

  /**
   * 群聊 Bot 批2（design §6.1）：人名缓存批量读面（上下文块一次查齐 ≤N 个名字）。
   * 未命中 id 不在返回 Map 中（渲染侧回退 `sender_id`）。
   */
  /**
   * 发言人显示名（群 Bot 上下文块渲染源）。双源并集，优先级 = `roster_people_names`
   * 缓存（群成员名册拉取的覆盖写面）→ `roster_friends` 好友名（`display_name` →
   * `username`）；两源皆缺 ⇒ 键缺席，渲染侧回退 senderId。单次读连接两次查询，
   * 零网络。
   */
  def personNames(userIds: List[String]): IO[Map[String, String]] =
    val ids = userIds.map(_.trim).filter(_.nonEmpty).distinct
    if ids.isEmpty then IO.pure(Map.empty)
    else
      withRead { conn =>
        val placeholders = ids.map(_ => "?").mkString(", ")
        val ps = conn.prepareStatement(
          s"SELECT user_id, display_name FROM roster_people_names WHERE user_id IN ($placeholders)"
        )
        val fromCache: Map[String, String] =
          try
            ids.zipWithIndex.foreach { (id, i) => ps.setString(i + 1, id) }
            val rs = ps.executeQuery()
            try
              val b = Map.newBuilder[String, String]
              while rs.next() do b += (rs.getString("user_id") -> rs.getString("display_name"))
              b.result()
            finally rs.close()
          finally ps.close()
        // 好友名册回退腿（2026-12-20）：1:1 好友的 display_name / username 本地已有
        // （saveRosterFriends 同步写），零网络补齐「群成员 = 我好友」这一大类的名字。
        val ps2 = conn.prepareStatement(
          s"SELECT user_id, username, display_name FROM roster_friends WHERE user_id IN ($placeholders)"
        )
        val fromFriends: Map[String, String] =
          try
            ids.zipWithIndex.foreach { (id, i) => ps2.setString(i + 1, id) }
            val rs = ps2.executeQuery()
            try
              val b = Map.newBuilder[String, String]
              while rs.next() do
                val uid = rs.getString("user_id")
                val display = Option(rs.getString("display_name")).map(_.trim).filter(_.nonEmpty)
                val uname = Option(rs.getString("username")).map(_.trim).filter(_.nonEmpty)
                display.orElse(uname).foreach(n => b += (uid -> n))
              b.result()
            finally rs.close()
          finally ps2.close()
        fromFriends ++ fromCache // 缓存优先（后者覆盖同键）
      }.map {
        case Right(Some(names)) => names
        case _ => Map.empty[String, String]
      }

  /**
   * 群成员名册显示名的**覆盖写面**（2026-12-20）：`NeblinkClient.listGroupMembers`
   * 拉到的成员行按 显示名 → 备注 → 用户名 链解析后整批 upsert（同一 user 新行
   * 覆盖旧名 —— 名册晚到/改名后下一拍收敛）。触发路径 fetch-on-miss 的写半程。
   */
  def upsertPersonNames(rows: List[(String, String)]): IO[Either[SocialStoreError, Int]] =
    val clean = rows
      .map { case (id, name) => (id.trim, name.trim) }
      .filter { case (id, name) => id.nonEmpty && name.nonEmpty }
      .distinct
    if clean.isEmpty then IO.pure(Right(0))
    else
      withWrite { conn =>
        val ps = conn.prepareStatement(
          """INSERT OR REPLACE INTO roster_people_names(user_id, display_name, updated_at)
            |VALUES(?, ?, ?)
            |""".stripMargin
        )
        try
          var written = 0
          clean.foreach { case (id, name) =>
            ps.setString(1, id)
            ps.setString(2, name)
            ps.setLong(3, System.currentTimeMillis())
            written += ps.executeUpdate()
          }
          written
        finally ps.close()
      }

  /**
   * 群聊 Bot 批2（design §6）：`roster_group_bots` 缓存的**对账写面** —— 服务端
   * 名册页（`GET /api/my-group-bots`，全部 state）为真源，本地整表替换（同一
   * 写事务先清后插，缓存与服务端逐行一致）。本表唯一写者 = [[nebflow.neblink.social.GroupBotReconciler]]。
   */
  def upsertRosterGroupBots(rows: List[MyGroupBotRow]): IO[Either[SocialStoreError, Int]] =
    withWrite { conn =>
      val del = conn.createStatement()
      try del.executeUpdate("DELETE FROM roster_group_bots")
      finally del.close()
      val ps = conn.prepareStatement(
        """INSERT INTO roster_group_bots(
          |  conversation_id, owner_user_id, bot_id, display_name, state,
          |  host_device_id, created_ms, approved_ms, activated_ms, removed_ms, removed_by, synced_at
          |) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          |""".stripMargin
      )
      try
        val now = System.currentTimeMillis()
        rows.foreach { r =>
          ps.setString(1, r.conversationId)
          ps.setString(2, r.ownerUserId)
          ps.setString(3, r.botId)
          ps.setString(4, r.displayName)
          ps.setString(5, r.state)
          r.hostDeviceId.map(_.trim).filter(_.nonEmpty) match
            case Some(h) => ps.setString(6, h)
            case None => ps.setNull(6, java.sql.Types.VARCHAR)
          ps.setLong(7, r.createdAtMs)
          ps.setNull(8, java.sql.Types.INTEGER)
          ps.setNull(9, java.sql.Types.INTEGER)
          ps.setNull(10, java.sql.Types.INTEGER)
          r.removedBy match
            case Some(b) => ps.setString(11, b)
            case None => ps.setNull(11, java.sql.Types.VARCHAR)
          ps.setLong(12, now)
          ps.addBatch()
        }
        ps.executeBatch()
        rows.size
      finally ps.close()
    }

  /**
   * 群聊 Bot 批4 项5（GBP-SCN-031/032）：`roster_group_bots` 缓存的**读面** —— 本地同步
   * 引擎（[[nebflow.neblink.social.GroupBotActivationEngine]]）从缓存读到本账号名下的
   * 全部 state 行，用于（a）决定哪些 `approved` 行可激活、（b）向前端输出三态名册。
   * 只读 SELECT，排序按 `created_ms ASC, conversation_id ASC, bot_id ASC`（确定性输出）。
   */
  def listRosterGroupBots(): IO[Either[SocialStoreError, List[MyGroupBotRow]]] =
    withRead { conn =>
      val ps = conn.prepareStatement(
        """SELECT conversation_id, owner_user_id, bot_id, display_name, state,
          |       host_device_id, created_ms, removed_by
          |FROM roster_group_bots
          |ORDER BY created_ms ASC, conversation_id ASC, bot_id ASC
          |""".stripMargin
      )
      try
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[MyGroupBotRow]
          while rs.next() do
            buf += MyGroupBotRow(
              conversationId = rs.getString("conversation_id"),
              ownerUserId = rs.getString("owner_user_id"),
              botId = rs.getString("bot_id"),
              displayName = rs.getString("display_name"),
              state = rs.getString("state"),
              hostDeviceId = Option(rs.getString("host_device_id")).map(_.trim).filter(_.nonEmpty),
              createdAtMs = rs.getLong("created_ms"),
              removedBy = Option(rs.getString("removed_by")).map(_.trim).filter(_.nonEmpty)
            )
          buf.result()
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  /**
   * 群聊 Bot 批2（design §7，GBP-SCN-017/019）：触发幂等台账的**记账面**。
   * reserve-then-inject：`INSERT OR IGNORE` 先记账（同 `message_id` 第二次到达
   * changes=0 ⇒ 返回 false，调用方跳过不注入）；`state` 直接落终态
   * `injected | missed`（注入写失败再由 [[markGroupTriggerFailed]] 翻 failed）。
   */
  def reserveGroupTrigger(
    messageId: Long,
    conversationId: String,
    botId: String,
    state: String
  ): IO[Either[SocialStoreError, Boolean]] =
    val normState = state match
      case "injected" | "missed" => state
      case _ => "missed"
    withWrite { conn =>
      val ps = conn.prepareStatement(
        """INSERT OR IGNORE INTO bot_group_triggers(message_id, conversation_id, bot_id, state, injected_ms)
          |VALUES(?, ?, ?, ?, ?)
          |""".stripMargin
      )
      try
        ps.setString(1, messageId.toString)
        ps.setString(2, conversationId)
        ps.setString(3, botId)
        ps.setString(4, normState)
        if normState == "injected" then ps.setLong(5, System.currentTimeMillis())
        else ps.setNull(5, java.sql.Types.INTEGER)
        ps.executeUpdate() > 0
      finally ps.close()
    }

  /** 群聊 Bot 批2（design §7）：注入写失败翻 `state='failed'`（reserve-then-inject 的收尾腿）。 */
  def markGroupTriggerFailed(messageId: Long): IO[Unit] =
    withWrite { conn =>
      val ps = conn.prepareStatement(
        "UPDATE bot_group_triggers SET state = 'failed' WHERE message_id = ? AND state = 'injected'"
      )
      try
        ps.setString(1, messageId.toString)
        ps.executeUpdate()
        ()
      finally ps.close()
    }.void

  /** 群聊 Bot 批2：台账读面（测试与排障用）—— `(botId, state)` 或 None。 */
  def groupTriggerState(messageId: Long): IO[Option[(String, String)]] =
    withRead { conn =>
      val ps = conn.prepareStatement(
        "SELECT bot_id, state FROM bot_group_triggers WHERE message_id = ?"
      )
      try
        ps.setString(1, messageId.toString)
        val rs = ps.executeQuery()
        try if rs.next() then Some((rs.getString("bot_id"), rs.getString("state"))) else None
        finally rs.close()
      finally ps.close()
    }.map(_.fold(_ => None, _.flatten))

  /**
   * 群聊 Bot 批2（design §6.1，GBP-SCN-026/027）：群上下文取数 —— **同群**、
   * `created_at` 早于触发消息、排除触发消息自身 / 带 `senderBot` 的 Bot 行 /
   * 系统类事件行（非 `text` kind）/ 空正文行；按时间倒序回退 `limit` 条（调用方
   * 正序输出）。只读一次，服务端无感。
   */
  /**
   * 群上下文两条查询（`groupContextBefore` / `groupContextAfterId`）共用的行投影，
   *  禁第二份映射。
   */
  private def groupContextRowOf(rs: java.sql.ResultSet): MessageSummary =
    val atts = Option(rs.getString("attachments_json"))
      .filter(_.trim.nonEmpty)
      .flatMap(raw => decode[List[AttachmentSummary]](raw).toOption)
    MessageSummary(
      id = rs.getLong("message_id"),
      senderId = rs.getString("sender_id"),
      kind = rs.getString("kind"),
      body = rs.getString("body"),
      createdAt = rs.getLong("created_at"),
      attachments = atts,
      origin = Option(rs.getString("origin")).filter(_.nonEmpty),
      senderDeviceId = Option(rs.getString("sender_device_id")).filter(_.nonEmpty),
      senderBot = Option(rs.getString("sender_bot"))
        .filter(_.trim.nonEmpty)
        .flatMap(decodeSenderBotJson),
      mentions = Option(rs.getString("mentions_json"))
        .filter(_.trim.nonEmpty)
        .map(raw => SocialMentionRef.decodeJson(raw))
        .filter(_.nonEmpty)
    )

  private val GroupContextColumns =
    "message_id, sender_id, kind, body, created_at, origin, sender_device_id, sender_bot, attachments_json, mentions_json"

  /** 群上下文两条查询共用的行过滤（排除 Bot 行 / 系统行 / 空正文）。 */
  private val GroupContextFilter =
    "sender_bot IS NULL AND kind = 'text' AND TRIM(COALESCE(body, '')) <> ''"

  def groupContextBefore(
    conversationId: String,
    beforeMs: Long,
    excludeMessageId: Long,
    limit: Int
  ): IO[Either[SocialStoreError, List[MessageSummary]]] =
    val boundedLimit = math.max(0, math.min(limit, 50))
    if boundedLimit == 0 then IO.pure(Right(Nil))
    else
      withRead { conn =>
        val ps = conn.prepareStatement(
          s"""SELECT $GroupContextColumns
            |FROM messages
            |WHERE conversation_id = ? AND created_at < ? AND message_id <> ?
            |  AND $GroupContextFilter
            |ORDER BY created_at DESC, message_id DESC
            |LIMIT ?
            |""".stripMargin
        )
        try
          ps.setString(1, conversationId)
          ps.setLong(2, beforeMs)
          ps.setLong(3, excludeMessageId)
          ps.setInt(4, boundedLimit)
          readGroupContextRows(ps).getOrElse(Nil)
        finally ps.close()
      }.map(_.map(_.getOrElse(Nil)))

  /**
   * 上下文**增量**查询（群 Bot 会话缺陷修复批 2026-12-20）：取游标（已注入到哪的
   * last_message_id）**之后**、早于排除 id（本次触发消息）的有效行，最多 `limit`
   * 条（取**最新**的 limit 条 —— 与冷启动「最近 N 条」同语义），按时间正序交回。
   * 判序键 = `message_id`（服务端单调序），不再比 `created_at`（补拉乱序落库时
   * 时间戳不可靠）。过滤与 `groupContextBefore` 同一条谓词。
   */
  def groupContextAfterId(
    conversationId: String,
    afterMessageId: Long,
    excludeMessageId: Long,
    limit: Int
  ): IO[Either[SocialStoreError, List[MessageSummary]]] =
    val boundedLimit = math.max(0, math.min(limit, 50))
    if boundedLimit == 0 then IO.pure(Right(Nil))
    else
      withRead { conn =>
        val ps = conn.prepareStatement(
          s"""SELECT $GroupContextColumns
            |FROM messages
            |WHERE conversation_id = ? AND message_id > ? AND message_id <> ?
            |  AND $GroupContextFilter
            |ORDER BY message_id DESC
            |LIMIT ?
            |""".stripMargin
        )
        try
          ps.setString(1, conversationId)
          ps.setLong(2, afterMessageId)
          ps.setLong(3, excludeMessageId)
          ps.setInt(4, boundedLimit)
          readGroupContextRows(ps).getOrElse(Nil)
        finally ps.close()
      }.map(_.map(_.getOrElse(Nil)))

  /**
   * 行集读取（两条群上下文查询共用）：按查询序读出后反转为时间正序。SQLException
   *  交回 `withRead` 的统一捕获面（同原 groupContextBefore 内联形态）。
   */
  private def readGroupContextRows(ps: java.sql.PreparedStatement): Option[List[MessageSummary]] =
    val rs = ps.executeQuery()
    try
      val buf = List.newBuilder[MessageSummary]
      while rs.next() do buf += groupContextRowOf(rs)
      Some(buf.result().reverse)
    finally rs.close()

  // ─────────── 上下文增量游标（群 Bot 会话缺陷修复批 2026-12-20）───────────

  /** 该 (群会话, Bot) 的「已注入到哪」游标；无行 = 冷启动（尚未注入过）。 */
  def groupContextCursor(conversationId: String, botId: String): IO[Option[Long]] =
    withRead { conn =>
      val ps = conn.prepareStatement(
        "SELECT last_message_id FROM bot_group_context_cursor WHERE conversation_id = ? AND bot_id = ?"
      )
      try
        ps.setString(1, conversationId)
        ps.setString(2, botId)
        val rs = ps.executeQuery()
        try if rs.next() then Some(rs.getLong("last_message_id")) else None
        finally rs.close()
      finally ps.close()
    }.map {
      case Right(inner) => inner.getOrElse(None)
      case Left(_) => None
    }

  /**
   * 游标推进（**MAX 守恒**）：注入成功后把游标推到本次触发消息 id；同键旧值更大
   * （旧消息补投等乱序面）时不回退 —— 游标只增，保「不重复注入」不变式。
   */
  def saveGroupContextCursor(
    conversationId: String,
    botId: String,
    lastMessageId: Long
  ): IO[Either[SocialStoreError, Unit]] =
    withWrite { conn =>
      val ps = conn.prepareStatement(
        """INSERT INTO bot_group_context_cursor(conversation_id, bot_id, last_message_id, updated_at)
          |VALUES(?, ?, ?, ?)
          |ON CONFLICT(conversation_id, bot_id) DO UPDATE SET
          |  last_message_id = MAX(bot_group_context_cursor.last_message_id, excluded.last_message_id),
          |  updated_at = excluded.updated_at
          |""".stripMargin
      )
      try
        ps.setString(1, conversationId)
        ps.setString(2, botId)
        ps.setLong(3, lastMessageId)
        ps.setLong(4, System.currentTimeMillis())
        ps.executeUpdate()
        ()
      finally ps.close()
    }

  /**
   * 群聊 Bot 批0（2026-12-14，design §10）：本地 `mentions` 查询的**唯一实现**
   * （工具与 CLI 共用一份，今天本地库此前无此查询）。读 `messages.mentions_json`
   * （schema 3 加性列）；schema 2 旧库无此列 ⇒ 提及行必不存在，直接空表返回（不报错、
   * 不迁移 —— 只读调用方零写）。行按 `created_at` 倒序，`limit` 上限 5000。
   *
   * 过滤语义（复用 `searchMessages` 同源的投影列）：
   *   - `bot`：命中行 refs 中任一 `ownerUserId` **或** `botId` 精确匹配；
   *   - `state`：该行首个提及目标在 `roster_group_bots` 名册缓存的当前 state
   *     （`pending|approved|active|removed`；无缓存行 ⇒ 不匹配带 state 的查询）。
   */
  def queryMentions(
    bot: Option[String] = None,
    state: Option[String] = None,
    limit: Int = 200
  ): IO[Either[SocialStoreError, List[SocialMentionHit]]] =
    val boundedLimit = if limit <= 0 then 200 else math.min(limit, 5000)
    val botNeedle = bot.map(_.trim).filter(_.nonEmpty)
    val stateNeedle = state.map(_.trim.toLowerCase(Locale.ROOT)).filter(_.nonEmpty)

    def rosterStateMap(conn: java.sql.Connection): Map[(String, String, String), String] =
      try
        val st = conn.createStatement()
        val rs = st.executeQuery("SELECT conversation_id, owner_user_id, bot_id, state FROM roster_group_bots")
        try
          val b = Map.newBuilder[(String, String, String), String]
          while rs.next() do b += ((rs.getString(1), rs.getString(2), rs.getString(3)) -> rs.getString(4))
          b.result()
        finally
          rs.close()
          st.close()
      catch case _: SQLException => Map.empty // schema 2 旧库无此表 ⇒ 无名册可过滤

    withRead { conn =>
      val colSt = conn.createStatement()
      val hasMentionsColumn =
        try columnExists(colSt, "messages", "mentions_json")
        finally colSt.close()
      if !hasMentionsColumn then Nil
      else
        val roster = rosterStateMap(conn)
        val sql =
          """SELECT m.conversation_id, m.message_id, m.sender_id, m.kind AS msg_kind, m.body, m.created_at,
            |       m.mentions_json,
            |       COALESCE(c.kind, 'friend') AS conv_kind,
            |       COALESCE(c.peer_id, '') AS peer_id,
            |       COALESCE(NULLIF(rg.title, ''), NULLIF(rf.display_name, ''), NULLIF(rf.username, ''), NULLIF(c.title, ''), m.conversation_id) AS source_name
            |FROM messages m
            |LEFT JOIN conversations c ON m.conversation_id = c.conversation_id
            |LEFT JOIN roster_friends rf ON c.peer_id = rf.user_id
            |LEFT JOIN roster_groups rg ON m.conversation_id = rg.group_id
            |WHERE TRIM(COALESCE(m.mentions_json, '')) <> ''
            |ORDER BY m.created_at DESC, m.message_id DESC
            |LIMIT ?
            |""".stripMargin
        val ps = conn.prepareStatement(sql)
        try
          ps.setInt(1, boundedLimit)
          val rs = ps.executeQuery()
          try
            val buf = List.newBuilder[SocialMentionHit]
            while rs.next() do
              val convId = rs.getString("conversation_id")
              val refs = SocialMentionRef.decodeJson(Option(rs.getString("mentions_json")).getOrElse(""))
              val botOk = botNeedle.forall(n => refs.exists(r => r.ownerUserId == n || r.botId == n))
              if refs.nonEmpty && botOk then
                val firstState = refs.headOption.flatMap(r => roster.get((convId, r.ownerUserId, r.botId)))
                val stateOk = stateNeedle.forall(s => firstState.exists(_.toLowerCase(Locale.ROOT) == s))
                if stateOk then
                  buf += SocialMentionHit(
                    hit = SocialSearchMessageHit(
                      conversationId = convId,
                      messageId = rs.getLong("message_id"),
                      senderId = rs.getString("sender_id"),
                      kind = rs.getString("msg_kind"),
                      body = rs.getString("body"),
                      createdAt = rs.getLong("created_at"),
                      scope = rs.getString("conv_kind"),
                      sourceName = Option(rs.getString("source_name")).getOrElse(""),
                      peerId = Option(rs.getString("peer_id")).getOrElse("")
                    ),
                    mentions = refs,
                    botState = firstState
                  )
            buf.result()
          finally rs.close()
        finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  def getDeliveryState(conversationId: String): IO[Either[SocialStoreError, Option[DeliveryState]]] =
    withRead { conn =>
      val ps = conn.prepareStatement(
        "SELECT conversation_id, last_delivered_id, harvested_upto, harvest_done, updated_at FROM delivery_state WHERE conversation_id = ?"
      )
      try
        ps.setString(1, conversationId)
        val rs = ps.executeQuery()
        try
          if rs.next() then
            Some(
              DeliveryState(
                conversationId = rs.getString("conversation_id"),
                lastDeliveredId = rs.getLong("last_delivered_id"),
                harvestedUpto = rs.getLong("harvested_upto"),
                harvestDone = rs.getInt("harvest_done") != 0,
                updatedAt = rs.getLong("updated_at")
              )
            )
          else None
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.flatten))

  def updateHarvestProgress(
    conversationId: String,
    harvestedUpto: Long,
    harvestDone: Boolean
  ): IO[Either[SocialStoreError, Unit]] =
    val now = System.currentTimeMillis()
    withWrite { conn =>
      val ps = conn.prepareStatement(
        """INSERT INTO delivery_state(conversation_id, last_delivered_id, harvested_upto, harvest_done, updated_at)
          |VALUES(?, 0, ?, ?, ?)
          |ON CONFLICT(conversation_id) DO UPDATE SET
          |  harvested_upto = MAX(delivery_state.harvested_upto, excluded.harvested_upto),
          |  harvest_done = MAX(delivery_state.harvest_done, excluded.harvest_done),
          |  updated_at = excluded.updated_at
          |""".stripMargin
      )
      try
        ps.setString(1, conversationId)
        ps.setLong(2, harvestedUpto)
        ps.setInt(3, if harvestDone then 1 else 0)
        ps.setLong(4, now)
        ps.executeUpdate()
        ()
      finally ps.close()
    }

  def isGlobalHarvestDone: IO[Either[SocialStoreError, Boolean]] =
    withRead { conn =>
      val ps = conn.prepareStatement("SELECT value FROM meta WHERE key = 'global_harvest_done'")
      try
        val rs = ps.executeQuery()
        try rs.next() && rs.getString(1) == "1"
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(false)))

  def markGlobalHarvestDone(): IO[Either[SocialStoreError, Unit]] =
    withWrite { conn =>
      val ps = conn.prepareStatement("INSERT OR REPLACE INTO meta(key, value) VALUES('global_harvest_done', '1')")
      try
        ps.executeUpdate()
        ()
      finally ps.close()
    }

  def saveRosterFriends(
    friends: List[FriendSummary],
    syncedAt: Long = System.currentTimeMillis()
  ): IO[Either[SocialStoreError, Unit]] =
    withWrite { conn =>
      val del = conn.createStatement()
      try del.executeUpdate("DELETE FROM roster_friends")
      finally del.close()

      val ps = conn.prepareStatement(
        "INSERT INTO roster_friends(user_id, username, display_name, blocked, synced_at) VALUES(?, ?, ?, ?, ?)"
      )
      try
        friends.foreach { f =>
          ps.setString(1, f.userId)
          ps.setString(2, f.username)
          ps.setString(3, f.displayName)
          ps.setInt(4, if f.blocked.contains(true) then 1 else 0)
          ps.setLong(5, syncedAt)
          ps.addBatch()
        }
        ps.executeBatch()
        ()
      finally ps.close()
    }

  def listRosterFriends(): IO[Either[SocialStoreError, List[FriendSummary]]] =
    withRead { conn =>
      val ps = conn.prepareStatement(
        "SELECT user_id, username, display_name, blocked FROM roster_friends ORDER BY display_name ASC, username ASC"
      )
      try
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[FriendSummary]
          while rs.next() do
            buf += FriendSummary(
              userId = rs.getString("user_id"),
              username = rs.getString("username"),
              displayName = rs.getString("display_name"),
              blocked = if rs.getInt("blocked") != 0 then Some(true) else None
            )
          buf.result()
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  def saveRosterGroups(
    groups: List[GroupSummary],
    syncedAt: Long = System.currentTimeMillis()
  ): IO[Either[SocialStoreError, Unit]] =
    withWrite { conn =>
      val del = conn.createStatement()
      try del.executeUpdate("DELETE FROM roster_groups")
      finally del.close()

      val ps = conn.prepareStatement("INSERT INTO roster_groups(group_id, title, synced_at) VALUES(?, ?, ?)")
      try
        groups.foreach { g =>
          ps.setString(1, g.groupId)
          ps.setString(2, g.title)
          ps.setLong(3, syncedAt)
          ps.addBatch()
        }
        ps.executeBatch()
        ()
      finally ps.close()
    }

  def listRosterGroups(): IO[Either[SocialStoreError, List[GroupSummary]]] =
    withRead { conn =>
      val ps = conn.prepareStatement("SELECT group_id, title FROM roster_groups ORDER BY title ASC")
      try
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[GroupSummary]
          while rs.next() do
            buf += GroupSummary(
              groupId = rs.getString("group_id"),
              title = rs.getString("title")
            )
          buf.result()
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  def saveRosterGroupMembers(
    groupId: String,
    memberUserIds: List[String],
    syncedAt: Long = System.currentTimeMillis()
  ): IO[Either[SocialStoreError, Unit]] =
    withWrite { conn =>
      val del = conn.prepareStatement("DELETE FROM roster_group_members WHERE group_id = ?")
      try
        del.setString(1, groupId)
        del.executeUpdate()
      finally del.close()

      val ps = conn.prepareStatement(
        "INSERT OR REPLACE INTO roster_group_members(group_id, user_id, synced_at) VALUES(?, ?, ?)"
      )
      try
        memberUserIds.distinct.foreach { uid =>
          ps.setString(1, groupId)
          ps.setString(2, uid)
          ps.setLong(3, syncedAt)
          ps.addBatch()
        }
        ps.executeBatch()
        ()
      finally ps.close()
    }

  def listRosterGroupMembers(groupId: String): IO[Either[SocialStoreError, List[String]]] =
    withRead { conn =>
      val ps = conn.prepareStatement("SELECT user_id FROM roster_group_members WHERE group_id = ? ORDER BY user_id ASC")
      try
        ps.setString(1, groupId)
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[String]
          while rs.next() do buf += rs.getString("user_id")
          buf.result()
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  def listOfflineConversations(): IO[Either[SocialStoreError, List[ConversationSummary]]] =
    withRead { conn =>
      val sql =
        """SELECT c.conversation_id, c.kind, c.peer_id, c.title, c.last_message_id, c.last_message_at,
          |       rf.username AS rf_username, rf.display_name AS rf_display_name, COALESCE(rf.blocked, 0) AS rf_blocked,
          |       rg.title AS rg_title,
          |       m.sender_id AS m_sender_id, m.kind AS m_kind, m.body AS m_body, m.created_at AS m_created_at,
          |       m.origin AS m_origin, m.sender_device_id AS m_sender_device_id
          |FROM conversations c
          |LEFT JOIN roster_friends rf ON c.peer_id = rf.user_id
          |LEFT JOIN roster_groups rg ON c.conversation_id = rg.group_id
          |LEFT JOIN messages m ON c.conversation_id = m.conversation_id AND c.last_message_id = m.message_id
          |ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC
          |""".stripMargin
      val ps = conn.prepareStatement(sql)
      try
        val rs = ps.executeQuery()
        try
          val buf = List.newBuilder[ConversationSummary]
          while rs.next() do
            val convId = rs.getString("conversation_id")
            val convKind = rs.getString("kind")
            val peerId = rs.getString("peer_id")
            val convTitle = rs.getString("title")
            val rfUsername = Option(rs.getString("rf_username")).filter(_.nonEmpty).getOrElse(peerId)
            val rfDisp = Option(rs.getString("rf_display_name"))
              .filter(_.nonEmpty)
              .orElse(Option(rs.getString("rg_title")).filter(_.nonEmpty))
              .getOrElse(if convTitle.nonEmpty then convTitle else convId)
            val lastMsgId = rs.getLong("last_message_id")
            val lastMsg =
              if rs.wasNull() || lastMsgId <= 0L || Option(rs.getString("m_body")).isEmpty then None
              else
                Some(
                  MessageSummary(
                    id = lastMsgId,
                    senderId = Option(rs.getString("m_sender_id")).getOrElse(""),
                    kind = Option(rs.getString("m_kind")).getOrElse("text"),
                    body = Option(rs.getString("m_body")).getOrElse(""),
                    createdAt = rs.getLong("m_created_at"),
                    attachments = None,
                    origin = Option(rs.getString("m_origin")).filter(_.nonEmpty),
                    senderDeviceId = Option(rs.getString("m_sender_device_id")).filter(_.nonEmpty)
                  )
                )
            buf += ConversationSummary(
              conversationId = convId,
              friend = FriendSummary(
                userId = if peerId.nonEmpty then peerId else convId,
                username = rfUsername,
                displayName = rfDisp,
                blocked = if rs.getInt("rf_blocked") != 0 then Some(true) else None
              ),
              lastMessage = lastMsg,
              unreadCount = 0,
              kind = Some(convKind),
              deviceId = if convKind == "device" then Some(peerId).filter(_.nonEmpty) else None
            )
          buf.result()
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.getOrElse(Nil)))

  /**
   * 会话列表对账的**本地快照写入**（会话列表本地优先批 2026-12-14）。
   *
   * 与 `upsertMessages` 里那段会话 upsert 的分工：消息侧 ingest 是 `messages` 表的
   * 属主（顺带推进会话水位），本函数只写**会话元数据**（kind / peer / title），消息
   * 水位沿用同一「只进不退」语义（`excluded.last_message_id >= 既有` 才换）——
   * 因此上游列表比本地消息旧时不会把水位写回去。
   *
   * `kind` 收口到 DDL CHECK 允许的三值（`friend|group|device`）：上游行可能缺 `kind`
   * 或用 `grp-` 前缀裸行，直接落值会撞 CHECK 约束（整批 rollback）。
   */
  def upsertConversationSummaries(
    convs: List[ConversationSummary],
    now: Long = System.currentTimeMillis()
  ): IO[Either[SocialStoreError, Unit]] =
    if convs.isEmpty then IO.pure(Right(()))
    else
      withWrite { conn =>
        val sql =
          """INSERT INTO conversations(
            |  conversation_id, kind, peer_id, title, last_message_id, last_message_at, updated_at
            |) VALUES(?, ?, ?, ?, ?, ?, ?)
            |ON CONFLICT(conversation_id) DO UPDATE SET
            |  kind = excluded.kind,
            |  peer_id = CASE WHEN excluded.peer_id <> '' THEN excluded.peer_id ELSE conversations.peer_id END,
            |  title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE conversations.title END,
            |  last_message_id = CASE
            |    WHEN excluded.last_message_id IS NULL THEN conversations.last_message_id
            |    WHEN conversations.last_message_id IS NULL OR excluded.last_message_id >= conversations.last_message_id
            |    THEN excluded.last_message_id ELSE conversations.last_message_id END,
            |  last_message_at = CASE
            |    WHEN excluded.last_message_id IS NULL THEN conversations.last_message_at
            |    WHEN conversations.last_message_id IS NULL OR excluded.last_message_id >= conversations.last_message_id
            |    THEN excluded.last_message_at ELSE conversations.last_message_at END,
            |  updated_at = excluded.updated_at
            |""".stripMargin
        val ps = conn.prepareStatement(sql)
        try
          convs.foreach { c =>
            val kind = c.kind
              .filter(k => k == "friend" || k == "group" || k == "device")
              .getOrElse {
                if c.conversationId.startsWith("grp-") then "group"
                else if c.deviceId.exists(_.nonEmpty) then "device"
                else "friend"
              }
            val peerId = kind match
              case "group" => c.conversationId
              case "device" => c.deviceId.getOrElse(c.friend.userId)
              case _ => c.friend.userId
            val title =
              if c.friend.displayName.trim.nonEmpty then c.friend.displayName
              else if c.friend.username.trim.nonEmpty then c.friend.username
              else ""
            ps.setString(1, c.conversationId)
            ps.setString(2, kind)
            ps.setString(3, peerId)
            ps.setString(4, title)
            c.lastMessage match
              case Some(m) =>
                ps.setLong(5, m.id)
                ps.setLong(6, m.createdAt)
              case None =>
                ps.setNull(5, java.sql.Types.INTEGER)
                ps.setNull(6, java.sql.Types.INTEGER)
            ps.setLong(7, now)
            ps.addBatch()
          }
          ps.executeBatch()
          ()
        finally ps.close()
      }

  /**
   * 上次**成功**从上游取到会话列表的时刻（epoch ms；`None` = 本机从未同步成功）。
   * 存 `meta` 表 ⇒ 跨重启仍可如实回答「这份本地列表有多旧」。
   */
  def conversationSyncedAt: IO[Either[SocialStoreError, Option[Long]]] =
    withRead { conn =>
      val ps = conn.prepareStatement("SELECT value FROM meta WHERE key = 'conversations_synced_at'")
      try
        val rs = ps.executeQuery()
        try if rs.next() then rs.getString(1).toLongOption else None
        finally rs.close()
      finally ps.close()
    }.map(_.map(_.flatten))

  /** 记上次成功同步时刻（唯一写点；只在上游答复 `Right` 时调用）。 */
  def markConversationSyncedAt(at: Long = System.currentTimeMillis()): IO[Either[SocialStoreError, Unit]] =
    withWrite { conn =>
      val ps =
        conn.prepareStatement("INSERT OR REPLACE INTO meta(key, value) VALUES('conversations_synced_at', ?)")
      try
        ps.setString(1, at.toString)
        ps.executeUpdate()
        ()
      finally ps.close()
    }

  /**
   * Local-authoritative deletion: clears conversation messages and conversation metadata
   * without any server round-trip. Keeps delivery_state watermark so already-acked messages
   * are not re-ingested on reconnect against an era-1 server.
   */
  def deleteConversationHistory(conversationId: String): IO[Either[SocialStoreError, Int]] =
    withWrite { conn =>
      val delMsgs = conn.prepareStatement("DELETE FROM messages WHERE conversation_id = ?")
      val deleted =
        try
          delMsgs.setString(1, conversationId)
          delMsgs.executeUpdate()
        finally delMsgs.close()

      val delConv = conn.prepareStatement("DELETE FROM conversations WHERE conversation_id = ?")
      try
        delConv.setString(1, conversationId)
        delConv.executeUpdate()
      finally delConv.close()

      deleted
    }

  def evictToBudget(
    budgetBytes: Long = DefaultBudgetBytes,
    unackedFloorByConv: Map[String, Long] = Map.empty,
    batchSizePerConv: Int = 50
  ): IO[Either[SocialStoreError, Int]] =
    if budgetBytes <= 0L then IO.pure(Right(0))
    else
      withWrite { conn =>
        val db = currentDbPath
        var totalDeleted = 0
        def currentSizeBytes: Long =
          val st = conn.createStatement()
          try
            val rs = st.executeQuery("PRAGMA page_count")
            val pages = if rs.next() then rs.getLong(1) else 0L
            rs.close()
            val rs2 = st.executeQuery("PRAGMA page_size")
            val pageSize = if rs2.next() then rs2.getLong(1) else 4096L
            rs2.close()
            math.max(if os.isFile(db) then os.size(db) else 0L, pages * pageSize)
          finally st.close()

        var continue = currentSizeBytes > budgetBytes
        while continue do
          val convIds = scala.collection.mutable.ListBuffer.empty[String]
          val st = conn.createStatement()
          try
            val rs = st.executeQuery("SELECT DISTINCT conversation_id FROM messages")
            try while rs.next() do convIds += rs.getString(1)
            finally rs.close()
          finally st.close()

          var deletedThisRound = 0
          convIds.foreach { cid =>
            val floor = unackedFloorByConv.get(cid)
            val delSql = floor match
              case Some(f) =>
                """DELETE FROM messages
                  |WHERE conversation_id = ?
                  |  AND message_id IN (
                  |    SELECT message_id FROM messages
                  |    WHERE conversation_id = ? AND message_id < ?
                  |    ORDER BY created_at ASC, message_id ASC
                  |    LIMIT ?
                  |  )""".stripMargin
              case None =>
                """DELETE FROM messages
                  |WHERE conversation_id = ?
                  |  AND message_id IN (
                  |    SELECT message_id FROM messages
                  |    WHERE conversation_id = ?
                  |    ORDER BY created_at ASC, message_id ASC
                  |    LIMIT ?
                  |  )""".stripMargin
            val ps = conn.prepareStatement(delSql)
            try
              ps.setString(1, cid)
              ps.setString(2, cid)
              floor match
                case Some(f) =>
                  ps.setLong(3, f)
                  ps.setInt(4, batchSizePerConv)
                case None =>
                  ps.setInt(3, batchSizePerConv)
              deletedThisRound += ps.executeUpdate()
            finally ps.close()
          }
          totalDeleted += deletedThisRound
          if deletedThisRound == 0 then continue = false
          else
            conn.commit()
            conn.setAutoCommit(false)
            // Re-check size after vacuuming freed pages when needed
            val vac = conn.createStatement()
            try
              conn.setAutoCommit(true)
              vac.execute("VACUUM")
              conn.setAutoCommit(false)
            finally vac.close()
            continue = currentSizeBytes > budgetBytes

        totalDeleted
      }

  def vacuum(): IO[Either[SocialStoreError, Unit]] =
    IO.blocking {
      writeLock.synchronized {
        val db = currentDbPath
        if !os.isFile(db) then Right(())
        else
          try
            val conn = openReadWrite(db)
            try
              val st = conn.createStatement()
              try st.execute("VACUUM")
              finally st.close()
              Right(())
            finally conn.close()
          catch
            case t: Throwable =>
              Left(SocialStoreError(CodeUnavailable, s"VACUUM failed: ${t.getMessage}"))
      }
    }

  def backupVacuumInto(
    targetDir: os.Path = currentBackupDir,
    keepCount: Int = DefaultBackupKeepCount
  ): IO[Either[SocialStoreError, os.Path]] =
    IO.blocking {
      writeLock.synchronized {
        val db = currentDbPath
        if !os.isFile(db) then Left(SocialStoreError(CodeUnavailable, "social.db does not exist yet"))
        else
          try
            os.makeDir.all(targetDir)
            val ts = java.time.format.DateTimeFormatter
              .ofPattern("yyyyMMdd-HHmmss-SSS")
              .withZone(java.time.ZoneOffset.UTC)
              .format(java.time.Instant.now())
            val tmpTarget = targetDir / s".social-$ts.db.tmp"
            val finalTarget = targetDir / s"social-$ts.db"
            if os.exists(tmpTarget) then os.remove(tmpTarget)
            val conn = openReadOnly(db)
            try
              val escaped = tmpTarget.toString.replace("'", "''")
              val st = conn.createStatement()
              try st.execute(s"VACUUM INTO '$escaped'")
              finally st.close()
            finally conn.close()
            os.move(tmpTarget, finalTarget, replaceExisting = true)

            val existing = os
              .list(targetDir)
              .filter(p => os.isFile(p) && p.last.startsWith("social-") && p.last.endsWith(".db"))
              .sortBy(_.last)
            if existing.size > keepCount then
              existing.dropRight(keepCount).foreach { old =>
                try os.remove(old)
                catch case _: Throwable => ()
              }
            Right(finalTarget)
          catch
            case t: Throwable =>
              Left(SocialStoreError(CodeUnavailable, s"Backup VACUUM INTO failed: ${t.getMessage}"))
      }
    }
end SocialHistoryStore
