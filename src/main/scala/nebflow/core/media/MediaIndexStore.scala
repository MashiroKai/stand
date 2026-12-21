package nebflow.core.media

import io.circe.syntax.*
import io.circe.{Json, parser}

import java.security.MessageDigest
import java.sql.{Connection, DriverManager, PreparedStatement, ResultSet}
import java.util.Base64

/**
 * 媒体查看器统一索引（#5276 / 方案 v3 final）——同一个 `memory-db/memory.db` 内的
 * 四张媒体表（`media_items` / `media_assets` / `media_locations` / `media_sources`）
 * 的存储层。独立于 `RecallEngine` 的 `messages / attachments` 表与 `--rebuild`
 * DROP 列表：版本号存 `meta.media_schema_version`，升级只重建媒体四表。
 *
 * 接口只认 `itemId`；`item_id` 由 (session_key, msg_key, ord, sha256) 确定性派生
 * （重复索引同一条目得到同一 id）。`sha256` 未知时存空串（SQLite UNIQUE 里 NULL
 * 互不相等，空串才能守住出现键的唯一性）。
 */
object MediaIndexStore:

  val SchemaVersion: Int = 1

  val Scopes: Set[String] = Set("bot", "temp", "ask", "friend", "group", "device")
  val Origins: Set[String] = Set("user", "archive", "agent-pop", "generated", "card", "body", "social")
  val Storages: Set[String] = Set("upload", "archive", "social_mirror", "external")

  final case class ItemRow(
    itemId: String,
    sessionKey: String,
    scope: String,
    origin: String,
    msgKey: String,
    ts: Long,
    ord: Int,
    role: String,
    name: String,
    mediaKind: String,
    sha256: String,
    state: String,
    missingReason: String
  )

  final case class LocationRow(
    sha256: String,
    storage: String,
    ref: String,
    refHash: String,
    sessionKey: String
  )

  final case class AssetRow(
    sha256: String,
    mediaKind: String,
    mime: String,
    bytes: Long,
    state: String,
    missingReason: String
  )

  final case class PageResult(items: List[ItemRow], hasMore: Boolean, nextCursor: String)

  def dbPathOf(dataRoot: os.Path): os.Path = dataRoot / "memory-db" / "memory.db"
  def uploadsDirOf(dataRoot: os.Path): os.Path = dataRoot / "uploads"
  def socialMediaDirOf(dataRoot: os.Path): os.Path = dataRoot / "social-media"

  private val WriteLock = new Object

  def withWriteLock[A](body: => A): A = WriteLock.synchronized(body)

  def sha256Hex(bytes: Array[Byte]): String =
    val md = MessageDigest.getInstance("SHA-256")
    md.update(bytes)
    md.digest().map(b => f"${b & 0xff}%02x").mkString

  def sha256Hex(s: String): String =
    sha256Hex(s.getBytes(java.nio.charset.StandardCharsets.UTF_8))

  def normalizePath(p: String): String =
    val s = p.trim.replace('\\', '/')
    if s.startsWith("file:///") then s.stripPrefix("file:///")
    else s

  /** 确定性 itemId（稳定、可重复：同一出现键重逢时身份不变）。 */
  def itemIdFor(sessionKey: String, msgKey: String, ord: Int, sha256: String): String =
    val key = s"${sessionKey}\u0000${msgKey}\u0000${ord}\u0000${sha256}"
    "mi_" + sha256Hex(key).substring(0, 16)

  // ── 连接与 schema ────────────────────────────────────────────────────────

  private def setBusyTimeout(conn: Connection): Unit =
    val st = conn.createStatement()
    try st.execute("PRAGMA busy_timeout=10000")
    finally st.close()

  private val MediaDdl: Seq[String] = Seq(
    "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)",
    """CREATE TABLE IF NOT EXISTS media_items(
      |  item_id TEXT PRIMARY KEY,
      |  session_key TEXT NOT NULL,
      |  scope TEXT NOT NULL,
      |  origin TEXT NOT NULL,
      |  msg_key TEXT NOT NULL,
      |  ts INTEGER NOT NULL,
      |  ord INTEGER NOT NULL DEFAULT 0,
      |  role TEXT NOT NULL DEFAULT '',
      |  name TEXT NOT NULL DEFAULT '',
      |  media_kind TEXT NOT NULL DEFAULT 'image',
      |  sha256 TEXT NOT NULL DEFAULT '',
      |  state TEXT NOT NULL DEFAULT 'ready',
      |  missing_reason TEXT,
      |  UNIQUE(session_key, msg_key, ord, sha256)
      |)""".stripMargin,
    "CREATE INDEX IF NOT EXISTS idx_items_session ON media_items(session_key, ts, ord)",
    "CREATE INDEX IF NOT EXISTS idx_items_scope_origin ON media_items(scope, origin, ts)",
    "CREATE INDEX IF NOT EXISTS idx_items_kind ON media_items(media_kind, ts)",
    "CREATE INDEX IF NOT EXISTS idx_items_sha ON media_items(sha256)",
    "CREATE INDEX IF NOT EXISTS idx_items_ready ON media_items(session_key, ts, ord) WHERE state='ready'",
    """CREATE TABLE IF NOT EXISTS media_assets(
      |  sha256 TEXT PRIMARY KEY,
      |  media_kind TEXT NOT NULL DEFAULT 'image',
      |  mime TEXT NOT NULL DEFAULT '',
      |  bytes INTEGER NOT NULL DEFAULT 0,
      |  state TEXT NOT NULL DEFAULT 'ready',
      |  missing_reason TEXT,
      |  updated_at INTEGER NOT NULL DEFAULT 0
      |)""".stripMargin,
    """CREATE TABLE IF NOT EXISTS media_locations(
      |  sha256 TEXT NOT NULL,
      |  storage TEXT NOT NULL,
      |  ref TEXT NOT NULL,
      |  ref_hash TEXT NOT NULL,
      |  session_key TEXT NOT NULL DEFAULT '',
      |  updated_at INTEGER NOT NULL DEFAULT 0,
      |  UNIQUE(sha256, storage, ref_hash)
      |)""".stripMargin,
    "CREATE INDEX IF NOT EXISTS idx_locations_sha ON media_locations(sha256)",
    """CREATE TABLE IF NOT EXISTS media_sources(
      |  source_key TEXT PRIMARY KEY,
      |  fp TEXT NOT NULL DEFAULT '',
      |  updated_at INTEGER NOT NULL DEFAULT 0
      |)""".stripMargin
  )

  private val MediaTables = List("media_items", "media_assets", "media_locations", "media_sources")

  private def currentVersion(conn: Connection): Option[Int] =
    var ps: PreparedStatement = null
    try
      ps = conn.prepareStatement("SELECT value FROM meta WHERE key='media_schema_version'")
      val rs = ps.executeQuery()
      try if rs.next() then rs.getString(1).toIntOption else None
      finally rs.close()
    catch case _: Throwable => None
    finally
      try if ps != null then ps.close()
      catch case _: Throwable => ()

  private def applySchema(conn: Connection): Unit =
    val st = conn.createStatement()
    try
      val existing = currentVersion(conn)
      if existing.exists(_ != SchemaVersion) then MediaTables.foreach(t => st.execute(s"DROP TABLE IF EXISTS $t"))
      MediaDdl.foreach(s => st.execute(s))
      if !existing.contains(SchemaVersion) then
        st.execute(s"INSERT OR REPLACE INTO meta(key, value) VALUES('media_schema_version', '$SchemaVersion')")
    finally st.close()

  /** 确保 `memory.db` 存在且媒体四表就绪（`stand recall --rebuild` 不触碰它们）。 */
  def ensureSchema(dataRoot: os.Path): Unit =
    withWriteLock {
      val conn = openWritable(dataRoot)
      try applySchema(conn)
      finally conn.close()
    }

  private def openWritable(dataRoot: os.Path): Connection =
    os.makeDir.all(dataRoot / "memory-db")
    val conn = DriverManager.getConnection("jdbc:sqlite:" + dbPathOf(dataRoot).toString)
    val st = conn.createStatement()
    try
      val rs = st.executeQuery("PRAGMA journal_mode=WAL")
      try rs.next()
      finally rs.close()
    finally st.close()
    setBusyTimeout(conn)
    applySchema(conn)
    conn

  private def openReadOnly(dataRoot: os.Path): Option[Connection] =
    val db = dbPathOf(dataRoot)
    if !os.isFile(db) then None
    else
      val cfg = new org.sqlite.SQLiteConfig()
      cfg.setReadOnly(true)
      val conn = DriverManager.getConnection("jdbc:sqlite:" + db.toString, cfg.toProperties)
      setBusyTimeout(conn)
      Some(conn)

  /** 读连接（只读）；库不存在时返回 None（空库）。 */
  def withRead[A](dataRoot: os.Path)(body: Connection => A): Option[A] =
    openReadOnly(dataRoot).map { conn =>
      try body(conn)
      finally conn.close()
    }

  /** 写事务（全局写锁内）：单连接 + 自动提交关闭，异常回滚。 */
  def withWriteTx[A](dataRoot: os.Path)(body: Connection => A): A =
    withWriteLock {
      val conn = openWritable(dataRoot)
      conn.setAutoCommit(false)
      try
        val out = body(conn)
        conn.commit()
        out
      catch
        case e: Throwable =>
          try conn.rollback()
          catch case _: Throwable => ()
          throw e
      finally conn.close()
    }

  // ── 基础 SQL 助手 ────────────────────────────────────────────────────────

  def setParam(ps: PreparedStatement, idx: Int, v: Any): Unit = v match
    case null => ps.setObject(idx, null)
    case s: String => ps.setString(idx, s)
    case l: Long => ps.setLong(idx, l)
    case i: Int => ps.setLong(idx, i.toLong)
    case d: Double => ps.setDouble(idx, d)
    case other => ps.setObject(idx, other)

  def execUpdate(conn: Connection, sql: String, params: Seq[Any] = Nil): Int =
    val ps = conn.prepareStatement(sql)
    try
      params.zipWithIndex.foreach((p, i) => setParam(ps, i + 1, p))
      ps.executeUpdate()
    finally ps.close()

  def queryOne[A](conn: Connection, sql: String, params: Seq[Any] = Nil)(f: ResultSet => A): Option[A] =
    val ps = conn.prepareStatement(sql)
    try
      params.zipWithIndex.foreach((p, i) => setParam(ps, i + 1, p))
      val rs = ps.executeQuery()
      try if rs.next() then Some(f(rs)) else None
      finally rs.close()
    finally ps.close()

  def queryAll[A](conn: Connection, sql: String, params: Seq[Any] = Nil)(f: ResultSet => A): List[A] =
    val ps = conn.prepareStatement(sql)
    try
      params.zipWithIndex.foreach((p, i) => setParam(ps, i + 1, p))
      val rs = ps.executeQuery()
      val b = List.newBuilder[A]
      try while rs.next() do b += f(rs)
      finally rs.close()
      b.result()
    finally ps.close()

  // ── 行映射 ───────────────────────────────────────────────────────────────

  private val ItemCols =
    "item_id, session_key, scope, origin, msg_key, ts, ord, role, name, media_kind, sha256, state, missing_reason"

  private def readItem(rs: ResultSet): ItemRow =
    ItemRow(
      itemId = rs.getString("item_id"),
      sessionKey = rs.getString("session_key"),
      scope = rs.getString("scope"),
      origin = rs.getString("origin"),
      msgKey = rs.getString("msg_key"),
      ts = rs.getLong("ts"),
      ord = rs.getInt("ord"),
      role = Option(rs.getString("role")).getOrElse(""),
      name = Option(rs.getString("name")).getOrElse(""),
      mediaKind = Option(rs.getString("media_kind")).getOrElse("image"),
      sha256 = Option(rs.getString("sha256")).getOrElse(""),
      state = Option(rs.getString("state")).getOrElse("ready"),
      missingReason = Option(rs.getString("missing_reason")).getOrElse("")
    )

  // ── 写入 ─────────────────────────────────────────────────────────────────

  def upsertAsset(
    conn: Connection,
    sha256: String,
    mediaKind: String,
    mime: String,
    bytes: Long,
    state: String = "ready",
    missingReason: String = ""
  ): Unit =
    if sha256.nonEmpty then
      execUpdate(
        conn,
        """INSERT INTO media_assets(sha256, media_kind, mime, bytes, state, missing_reason, updated_at)
          |VALUES(?,?,?,?,?,?,?)
          |ON CONFLICT(sha256) DO UPDATE SET
          |  media_kind = CASE WHEN media_assets.media_kind='' THEN excluded.media_kind ELSE media_assets.media_kind END,
          |  mime = CASE WHEN media_assets.mime='' THEN excluded.mime ELSE media_assets.mime END,
          |  bytes = MAX(media_assets.bytes, excluded.bytes),
          |  state = CASE
          |    WHEN media_assets.state='missing' AND COALESCE(media_assets.missing_reason,'') IN ('expired','not_found') THEN 'missing'
          |    WHEN excluded.state='ready' THEN 'ready' ELSE media_assets.state END,
          |  missing_reason = CASE
          |    WHEN media_assets.state='missing' AND COALESCE(media_assets.missing_reason,'') IN ('expired','not_found') THEN media_assets.missing_reason
          |    WHEN excluded.state='ready' THEN NULL ELSE COALESCE(media_assets.missing_reason, excluded.missing_reason) END,
          |  updated_at = excluded.updated_at
          |""".stripMargin,
        Seq(
          sha256,
          mediaKind,
          mime,
          bytes,
          state,
          if missingReason.isEmpty then null else missingReason,
          System.currentTimeMillis()
        )
      )

  def upsertLocation(
    conn: Connection,
    sha256: String,
    storage: String,
    ref: String,
    sessionKey: String
  ): Unit =
    if sha256.nonEmpty && ref.nonEmpty then
      val refHash = sha256Hex(storage + "\u0000" + ref)
      execUpdate(
        conn,
        """INSERT INTO media_locations(sha256, storage, ref, ref_hash, session_key, updated_at)
          |VALUES(?,?,?,?,?,?)
          |ON CONFLICT(sha256, storage, ref_hash) DO UPDATE SET
          |  ref = excluded.ref,
          |  session_key = CASE WHEN media_locations.session_key='' THEN excluded.session_key ELSE media_locations.session_key END,
          |  updated_at = excluded.updated_at
          |""".stripMargin,
        Seq(sha256, storage, ref, refHash, sessionKey, System.currentTimeMillis())
      )

  /** 跨来源合并候选：同会话 + 同 role + 同 sha256 + |Δts| ≤ 2000ms（且不是同一条出现键）。 */
  def findMergeCandidate(
    conn: Connection,
    sessionKey: String,
    role: String,
    sha256: String,
    ts: Long,
    msgKey: String,
    ord: Int
  ): Option[(String, String, Int)] =
    if sha256.isEmpty then None
    else
      queryAll(
        conn,
        """SELECT item_id, msg_key, ord, ts FROM media_items
          |WHERE session_key=? AND role=? AND sha256=? AND msg_key<>? AND ABS(ts - ?) <= 2000
          |ORDER BY ABS(ts - ?) ASC, ts ASC LIMIT 5""".stripMargin,
        Seq(sessionKey, role, sha256, msgKey, ts, ts)
      ) { rs =>
        (rs.getString("item_id"), rs.getString("msg_key"), rs.getInt("ord"))
      }.find { case (_, candMsgKey, candOrd) =>
        // 同 ts 同消息多图（ts:...:<ord>）：块序不同不许折叠。
        val bothTsKeys = candMsgKey.startsWith("ts:") && msgKey.startsWith("ts:")
        !bothTsKeys || candOrd == ord
      }.map { case (id, _, _) => (id, "", 0) }

  /**
   * 工具展示时入库（P4）与转录回扫（P2）的同一出现折叠：同会话 + 同 origin + 同 role +
   * 同 sha256 + 同工具名 + |Δts| ≤ 60s（入库 ts 与转录消息 ts 相差一个工具往返）。
   * 仅用于 card/generated（Pop 由 payload.mediaId 直接给出 itemId，无需折叠）。
   */
  def findToolMergeCandidate(
    conn: Connection,
    sessionKey: String,
    origin: String,
    role: String,
    sha256: String,
    ts: Long,
    msgKey: String
  ): Option[(String, String, Int)] =
    def toolNameOf(k: String): String =
      val parts = Option(k).getOrElse("").split(":")
      if parts.length >= 4 && parts(0) == "tool" then parts(2) else ""
    val tn = toolNameOf(msgKey)
    if sha256.isEmpty || tn.isEmpty then None
    else
      queryAll(
        conn,
        """SELECT item_id, msg_key, ord, ts FROM media_items
          |WHERE session_key=? AND origin=? AND role=? AND sha256=? AND msg_key<>? AND msg_key LIKE 'tool:%'
          |  AND ABS(ts - ?) <= 60000
          |ORDER BY ABS(ts - ?) ASC, ts ASC LIMIT 5""".stripMargin,
        Seq(sessionKey, origin, role, sha256, msgKey, ts, ts)
      ) { rs =>
        (rs.getString("item_id"), rs.getString("msg_key"), rs.getInt("ord"))
      }.find { case (_, candMsgKey, _) => toolNameOf(candMsgKey) == tn }.map { case (id, _, _) =>
        (id, "", 0)
      }

  /** 落一条出现行（确定性 itemId；命中跨来源合并时并到已有行）。返回最终 itemId。 */
  def upsertItem(conn: Connection, item: ItemRow): String =
    val shaKey = item.sha256
    val mergeTarget =
      if item.origin == "archive" || item.origin == "user" then
        findMergeCandidate(conn, item.sessionKey, item.role, shaKey, item.ts, item.msgKey, item.ord)
      else if item.origin == "card" || item.origin == "generated" then
        findToolMergeCandidate(conn, item.sessionKey, item.origin, item.role, shaKey, item.ts, item.msgKey)
      else None
    val (finalId, finalMsgKey, finalOrd) = mergeTarget match
      case Some((existingId, _, _)) => (existingId, item.msgKey, item.ord)
      case None =>
        val id =
          if item.itemId.nonEmpty then item.itemId else itemIdFor(item.sessionKey, item.msgKey, item.ord, item.sha256)
        (id, item.msgKey, item.ord)
    if mergeTarget.isEmpty then
      execUpdate(
        conn,
        """INSERT INTO media_items(item_id, session_key, scope, origin, msg_key, ts, ord, role, name, media_kind, sha256, state, missing_reason)
          |VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
          |ON CONFLICT(item_id) DO UPDATE SET
          |  scope = excluded.scope,
          |  origin = CASE WHEN media_items.origin='' THEN excluded.origin ELSE media_items.origin END,
          |  msg_key = excluded.msg_key,
          |  ts = excluded.ts,
          |  ord = excluded.ord,
          |  role = CASE WHEN excluded.role<>'' THEN excluded.role ELSE media_items.role END,
          |  name = CASE WHEN media_items.name='' THEN excluded.name ELSE media_items.name END,
          |  media_kind = excluded.media_kind,
          |  sha256 = CASE WHEN excluded.sha256<>'' THEN excluded.sha256 ELSE media_items.sha256 END,
          |  state = CASE
          |    WHEN media_items.state='missing' AND COALESCE(media_items.missing_reason,'') IN ('expired','not_found') THEN 'missing'
          |    WHEN excluded.state='ready' THEN 'ready' ELSE media_items.state END,
          |  missing_reason = CASE
          |    WHEN media_items.state='missing' AND COALESCE(media_items.missing_reason,'') IN ('expired','not_found') THEN media_items.missing_reason
          |    WHEN excluded.state='ready' THEN NULL ELSE COALESCE(media_items.missing_reason, excluded.missing_reason) END
          |""".stripMargin,
        Seq(
          finalId,
          item.sessionKey,
          item.scope,
          item.origin,
          finalMsgKey,
          item.ts,
          finalOrd,
          item.role,
          item.name,
          item.mediaKind,
          item.sha256,
          item.state,
          if item.missingReason.isEmpty then null else item.missingReason
        )
      )
    else
      // 合并到已有行：补名 + 状态升级为 ready。
      execUpdate(
        conn,
        """UPDATE media_items SET
          |  state = CASE WHEN ?='ready' THEN 'ready' ELSE state END,
          |  missing_reason = CASE WHEN ?='ready' THEN NULL ELSE missing_reason END,
          |  name = CASE WHEN name='' THEN ? ELSE name END
          |WHERE item_id=?""".stripMargin,
        Seq(item.state, item.state, item.name, finalId)
      )
    finalId

  /** 整条出现（item + asset + locations）一次写入。返回最终 itemId。 */
  def writeOccurrence(
    conn: Connection,
    item: ItemRow,
    mime: String = "",
    bytes: Long = 0L,
    locations: List[(String, String)] = Nil
  ): String =
    if item.sha256.nonEmpty then
      upsertAsset(conn, item.sha256, item.mediaKind, mime, bytes, item.state, item.missingReason)
      locations.foreach { case (storage, ref) =>
        upsertLocation(conn, item.sha256, storage, ref, item.sessionKey)
      }
    upsertItem(conn, item)

  /**
   * 外观行唯一化（社交索引自愈，上滑循环修复批 2026-12-20）：同一
   * (session_key, msg_key, ord) 只保留本次扫描产出的那一行。背景：好友/群聊/设备
   * 未镜像附件先以 `psha:` 占位 sha 落行（state=ready、按需取回）；取回落盘后重扫
   * 改以真实 sha 重键 —— 旧行不删则同一张图在 media_items 里有两行（不同 itemId、
   * 同 msg_key/ord），/api/media 各出一行，查看器上滑即见「同一组图片重复出现」，
   * 且看过的图越多累积越多。社交扫描里 (msg_key, ord) 唯一确定一个附件出现位，
   * 删除其余行即自愈历史存量。返回删除行数。
   */
  def deleteSupersededAppearance(conn: Connection, item: ItemRow): Int =
    execUpdate(
      conn,
      "DELETE FROM media_items WHERE session_key=? AND msg_key=? AND ord=? AND item_id<>?",
      Seq(item.sessionKey, item.msgKey, item.ord, item.itemId)
    )

  // ── 读取 ─────────────────────────────────────────────────────────────────

  def getItem(conn: Connection, itemId: String): Option[ItemRow] =
    queryOne(conn, s"SELECT $ItemCols FROM media_items WHERE item_id=?", Seq(itemId))(readItem)

  def locationsFor(conn: Connection, sha256: String): List[LocationRow] =
    if sha256.isEmpty then Nil
    else
      queryAll(
        conn,
        """SELECT sha256, storage, ref, ref_hash, session_key FROM media_locations
          |WHERE sha256=?
          |ORDER BY CASE storage WHEN 'upload' THEN 0 WHEN 'archive' THEN 1 WHEN 'social_mirror' THEN 2 ELSE 3 END, updated_at ASC
          |""".stripMargin,
        Seq(sha256)
      ) { rs =>
        LocationRow(
          sha256 = rs.getString("sha256"),
          storage = rs.getString("storage"),
          ref = rs.getString("ref"),
          refHash = rs.getString("ref_hash"),
          sessionKey = Option(rs.getString("session_key")).getOrElse("")
        )
      }

  def assetFor(conn: Connection, sha256: String): Option[AssetRow] =
    if sha256.isEmpty then None
    else
      queryOne(
        conn,
        "SELECT sha256, media_kind, mime, bytes, state, missing_reason FROM media_assets WHERE sha256=?",
        Seq(sha256)
      ) { rs =>
        AssetRow(
          sha256 = rs.getString("sha256"),
          mediaKind = rs.getString("media_kind"),
          mime = Option(rs.getString("mime")).getOrElse(""),
          bytes = rs.getLong("bytes"),
          state = rs.getString("state"),
          missingReason = Option(rs.getString("missing_reason")).getOrElse("")
        )
      }

  def markItemMissing(conn: Connection, itemId: String, reason: String): Unit =
    execUpdate(conn, "UPDATE media_items SET state='missing', missing_reason=? WHERE item_id=?", Seq(reason, itemId))
    val shaOpt = getItem(conn, itemId).map(_.sha256).filter(_.nonEmpty)
    shaOpt.foreach { sha =>
      execUpdate(
        conn,
        "UPDATE media_assets SET state='missing', missing_reason=?, updated_at=? WHERE sha256=?",
        Seq(reason, System.currentTimeMillis(), sha)
      )
    }

  def markAssetMissing(conn: Connection, sha256: String, reason: String): Unit =
    if sha256.nonEmpty then
      execUpdate(
        conn,
        "UPDATE media_assets SET state='missing', missing_reason=?, updated_at=? WHERE sha256=?",
        Seq(reason, System.currentTimeMillis(), sha256)
      )
      execUpdate(
        conn,
        "UPDATE media_items SET state='missing', missing_reason=? WHERE sha256=?",
        Seq(reason, sha256)
      )

  def encodeCursor(ts: Long, ord: Int, itemId: String = ""): String =
    val raw = Json
      .obj("ts" -> Json.fromLong(ts), "ord" -> Json.fromInt(ord), "id" -> Json.fromString(itemId))
      .noSpaces
    Base64.getUrlEncoder.withoutPadding().encodeToString(raw.getBytes(java.nio.charset.StandardCharsets.UTF_8))

  /** (ts, ord, item_id) 三元游标；旧两元游标（无 id 字段）解码为 id=""（listPage 回落旧语义）。 */
  def decodeCursor(s: String): Option[(Long, Int, String)] =
    if s == null || s.isEmpty then None
    else
      scala.util
        .Try(new String(Base64.getUrlDecoder.decode(s), java.nio.charset.StandardCharsets.UTF_8))
        .toOption
        .flatMap(parser.parse(_).toOption)
        .flatMap { j =>
          for
            ts <- j.hcursor.downField("ts").as[Long].toOption
            ord <- j.hcursor.downField("ord").as[Int].toOption
          yield (ts, ord, j.hcursor.downField("id").as[String].getOrElse(""))
        }

  /**
   * 查看器分页：按 (ts, ord, item_id) 倒序（最新→最早），游标 keyset；只出 ready 项。
   *  游标带 item_id（上滑循环修复批 2026-12-20）：(ts, ord) 在同秒消息/同消息多副本
   *  （如社交 psha→真实 sha 换键的先后两行）下不唯一，两元 keyset 的严格 `<` 会把
   *  并列行整块跳过（上滑永远到不了最早一张）；第三键 item_id 全序唯一 ⇒ 每行恰好
   *  可达一次。id 为空（旧游标）回落两元语义。
   */
  def listPage(
    conn: Connection,
    sessionKey: String,
    scope: String,
    before: Option[(Long, Int, String)],
    limit: Int
  ): PageResult =
    val lim = math.max(1, math.min(limit, 500))
    val (whereCursor, params) = before match
      case Some((ts, ord, id)) if id.nonEmpty =>
        (
          " AND (ts < ? OR (ts = ? AND (ord < ? OR (ord = ? AND item_id < ?))))",
          Seq(sessionKey, scope, ts, ts, ord, ord, id)
        )
      case Some((ts, ord, _)) =>
        (" AND (ts < ? OR (ts = ? AND ord < ?))", Seq(sessionKey, scope, ts, ts, ord))
      case None =>
        ("", Seq(sessionKey, scope))
    val rows = queryAll(
      conn,
      s"""SELECT $ItemCols FROM media_items
         |WHERE session_key=? AND scope=? AND state='ready' $whereCursor
         |ORDER BY ts DESC, ord DESC, item_id DESC
         |LIMIT ?""".stripMargin,
      params :+ (lim + 1)
    )(readItem)
    val page = rows.take(lim)
    val hasMore = rows.size > lim
    val nextCursor =
      if hasMore && page.nonEmpty then encodeCursor(page.last.ts, page.last.ord, page.last.itemId) else ""
    PageResult(page, hasMore, nextCursor)

  /** 归档窗口媒体：按会话 + msg_key 列表取出现行（ready）。 */
  def itemsByMsgKeys(conn: Connection, sessionKey: String, msgKeys: List[String]): List[ItemRow] =
    val distinct = msgKeys.filter(_.nonEmpty).distinct
    if distinct.isEmpty then Nil
    else
      val placeholders = distinct.map(_ => "?").mkString(",")
      queryAll(
        conn,
        s"""SELECT $ItemCols FROM media_items
           |WHERE session_key=? AND msg_key IN ($placeholders) AND state='ready'
           |ORDER BY ts ASC, ord ASC""".stripMargin,
        sessionKey :: distinct
      )(readItem)

  def getSourceFp(conn: Connection, key: String): Option[String] =
    queryOne(conn, "SELECT fp FROM media_sources WHERE source_key=?", Seq(key))(_.getString("fp"))

  def putSourceFp(conn: Connection, key: String, fp: String): Unit =
    execUpdate(
      conn,
      """INSERT INTO media_sources(source_key, fp, updated_at) VALUES(?,?,?)
        |ON CONFLICT(source_key) DO UPDATE SET fp=excluded.fp, updated_at=excluded.updated_at""".stripMargin,
      Seq(key, fp, System.currentTimeMillis())
    )

  /** 删除会话的全部媒体行（P7：会话删除/清空历史同步）。返回删除的 items 数。 */
  def deleteSessionMedia(conn: Connection, sessionKey: String): Int =
    val shas =
      queryAll(conn, "SELECT DISTINCT sha256 FROM media_items WHERE session_key=?", Seq(sessionKey))(_.getString(1))
        .filter(s => s != null && s.nonEmpty)
    val n = execUpdate(conn, "DELETE FROM media_items WHERE session_key=?", Seq(sessionKey))
    execUpdate(conn, "DELETE FROM media_locations WHERE session_key=?", Seq(sessionKey))
    execUpdate(conn, "DELETE FROM media_sources WHERE source_key=?", Seq("session:" + sessionKey))
    execUpdate(conn, "DELETE FROM media_sources WHERE source_key=?", Seq(sessionKey))
    // 孤儿清理：无 item 也无 location 的 asset。
    shas.foreach { sha =>
      val stillItem =
        queryOne(conn, "SELECT 1 FROM media_items WHERE sha256=? LIMIT 1", Seq(sha))(_.getInt(1)).isDefined
      val stillLoc =
        queryOne(conn, "SELECT 1 FROM media_locations WHERE sha256=? LIMIT 1", Seq(sha))(_.getInt(1)).isDefined
      if !stillItem && !stillLoc then execUpdate(conn, "DELETE FROM media_assets WHERE sha256=?", Seq(sha))
    }
    n

  /**
   * 删除侧媒体行清理（P7 会话删除/清空历史的对账半边）：media.db 尚未存在时
   * **纯 no-op**——绝不因删除而物化一个只有媒体四表的 memory.db。该半成品库会把
   * `/api/search/chat` 的引擎分支（ChatSearchRoutes 按 `os.isFile(dbPathOf)` 选边）
   * 翻到 RecallEngine 半边，而其 `sessions` 表未初始化（只读连接不建表）⇒ 全量 503，
   * 直到 recall 侧可写初始化为止。删除一个无媒体的会话不该留下任何副作用。
   */
  def deleteSessionMediaIfPresent(dataRoot: os.Path, sessionKey: String): Int =
    if os.isFile(dbPathOf(dataRoot)) then withWriteTx(dataRoot)(deleteSessionMedia(_, sessionKey))
    else 0

  /** 孤儿 asset/location 清理（P7）：返回清理行数。 */
  def cleanupOrphans(conn: Connection): Int =
    val locs = execUpdate(
      conn,
      "DELETE FROM media_locations WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM media_items WHERE sha256<>'')"
    )
    val assets = execUpdate(
      conn,
      "DELETE FROM media_assets WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM media_items WHERE sha256<>'')"
    )
    locs + assets
