package nebflow.core

import io.circe.Json
import munit.FunSuite

/**
 * 控制台消息检索提速批（2026-12-17）性能与增量正确性回归。
 *
 * 背景：生产活跃会话每次落盘通知 / 按需同步都会重读全部压缩快照（实测 347 份 697MB）
 * + 整份 `.ui.json`（57MB–513MB）+ 每次 update 全量重建 FTS，导致 `/api/search/chat`
 * 在活跃写入期出现 6.5–7.7s。本 spec 用合成大会话钉住：
 *   1. 冷/热检索本身（FTS 查询）< 1s；
 *   2. 有大量旧压缩快照 + 大 `.ui.json` 时，增量追加消息后的按需同步 < 1s；
 *   3. 已处理的旧压缩快照不再重读（篡改哨兵不入索引）；
 *   4. 新 UI append 流分片里的附件帧可被增量发现并检索；
 *   5. 增量写入后 messages 与 messages_fts 行数一致（FTS 不漂移）；
 *   6. 未变更数据上的再次 update（水位增量抽取）< 1s。
 */
class MessageSearchPerfSpec extends FunSuite:

  override def munitTimeout: scala.concurrent.duration.FiniteDuration =
    scala.concurrent.duration.Duration(180, "s")

  private val Sid = "main-perf-0001"
  private val T0 = 1764568800000L
  private val Pad = "性能基线检索语料填充" * 30 // ≈ 300 字符

  private def msgJson(role: String, text: String, ts: Long): String =
    s"""{"role":"$role","content":${Json.fromString(text).noSpaces},"timestamp":$ts}"""

  private def uiFrame(ts: Long, text: String, att: Option[(String, String)] = None): Json =
    val base = Json.obj(
      "type" -> Json.fromString("user"),
      "role" -> Json.fromString("user"),
      "content" -> Json.fromString(text),
      "timestamp" -> Json.fromLong(ts)
    )
    att match
      case None => base
      case Some((path, name)) =>
        base.deepMerge(
          Json.obj(
            "attachments" -> Json.arr(
              Json.obj(
                "type" -> Json.fromString("file"),
                "path" -> Json.fromString(path),
                "name" -> Json.fromString(name)
              )
            )
          )
        )

  private def envelope(seq: Long, ts: Long, payload: Json): String =
    Json
      .obj(
        "seq" -> Json.fromLong(seq),
        "ts" -> Json.fromLong(ts),
        "sessionId" -> Json.fromString(Sid),
        "stream" -> Json.fromString("ui"),
        "kind" -> Json.fromString("message.append"),
        "payload" -> payload
      )
      .noSpaces

  private def seedLargeRoot(root: os.Path): Unit =
    val sessions = root / "sessions"
    os.makeDir.all(sessions)

    // 主转录：4000 条（≈1.7MB），少量消息带检索关键词
    val mainLines = (0 until 4000).map { i =>
      val kw = if i == 3990 then " 性能基线关键词" else ""
      msgJson("user", s"主转录消息 $i $Pad$kw", T0 + i)
    }
    os.write(sessions / s"$Sid.json", "[" + mainLines.mkString(",") + "]")

    // 压缩快照：240 份旧快照（≈5MB）——已处理过的不应再被重读
    val comp = sessions / Sid / "compaction"
    os.makeDir.all(comp)
    (0 until 240).foreach { i =>
      val lines = (0 until 50).map { k =>
        val kw = if i == 0 && k == 0 then " 早期压缩快照锚点" else ""
        msgJson("user", s"压缩历史 $i-$k $Pad$kw", T0 - 86400000L - i * 1000L + k)
      }
      os.write(comp / s"${1700000000000L + i * 1000L}-before.json", "[" + lines.mkString(",") + "]")
    }

    // 大 .ui.json：3000 帧（≈0.9MB），含一张历史附件卡片
    val uiFrames = (0 until 3000).map { i =>
      val att =
        if i == 10 then Some(("D:/docs/初始界面卡片.pdf", "初始界面卡片.pdf"))
        else None
      uiFrame(T0 + 500000L + i, s"界面帧 $i $Pad", att)
    }
    os.write(sessions / s"$Sid.ui.json", Json.arr(uiFrames*).noSpaces)

    // UI append 流分片：游标初始化时落在流尾，之后新增帧才被增量消费
    val streamDir = root / "db" / "sessions" / Sid
    os.makeDir.all(streamDir)
    val seedLines = (0 until 5).map(i => envelope(i + 1L, T0 + 500000L + i, uiFrame(T0 + 500000L + i, s"流帧 $i")))
    os.write(streamDir / "ui.1.jsonl", seedLines.mkString("", "\n", "\n"))

    os.write(
      sessions / "_index.json",
      s"""{"activeId":"$Sid","sessions":[{"id":"$Sid","name":"性能会话","agentName":"Nebula","createdAt":$T0,"updatedAt":$T0}],"folders":[]}"""
    )

  private def elapsedMs[A](f: => A): (A, Long) =
    val t = System.nanoTime()
    val a = f
    (a, (System.nanoTime() - t) / 1000000L)

  private def ftsCounts(root: os.Path): (Long, Long) =
    val cfg = new org.sqlite.SQLiteConfig()
    cfg.setReadOnly(true)
    val conn =
      java.sql.DriverManager
        .getConnection("jdbc:sqlite:" + (root / "memory-db" / "memory.db").toString, cfg.toProperties)
    try
      val st = conn.createStatement()
      try
        def one(sql: String): Long =
          val rs = st.executeQuery(sql)
          try
            rs.next()
            rs.getLong(1)
          finally rs.close()
        (one("SELECT COUNT(*) FROM messages"), one("SELECT COUNT(*) FROM messages_fts"))
      finally st.close()
    finally conn.close()

  private def seedMigrationRoot(root: os.Path): Unit =
    val sessions = root / "sessions"
    os.makeDir.all(sessions)
    val mainLines = (0 until 600).map { i =>
      val kw = if i == 590 then " 迁移基线关键词" else ""
      msgJson("user", s"迁移主消息 $i ${Pad.take(200)}$kw", T0 + i)
    }
    os.write(sessions / s"$Sid.json", "[" + mainLines.mkString(",") + "]")
    val comp = sessions / Sid / "compaction"
    os.makeDir.all(comp)
    (0 until 120).foreach { i =>
      val lines = (0 until 10).map { k =>
        val kw = if i == 0 && k == 0 then " 旧快照历史锚点" else ""
        msgJson("user", s"迁移压缩 $i-$k ${Pad.take(200)}$kw", T0 - 86400000L - i * 1000L + k)
      }
      os.write(comp / s"${1700000000000L + i * 1000L}-before.json", "[" + lines.mkString(",") + "]")
    }
    val uiFrames = (0 until 800).map(i => uiFrame(T0 + 500000L + i, s"迁移界面帧 $i ${Pad.take(200)}"))
    os.write(sessions / s"$Sid.ui.json", Json.arr(uiFrames*).noSpaces)
    val streamDir = root / "db" / "sessions" / Sid
    os.makeDir.all(streamDir)
    os.write(streamDir / "ui.1.jsonl", envelope(1L, T0 + 500000L, uiFrame(T0 + 500000L, "迁移流帧 0")) + "\n")
    os.write(
      sessions / "_index.json",
      s"""{"activeId":"$Sid","sessions":[{"id":"$Sid","name":"迁移会话","agentName":"Nebula","createdAt":$T0,"updatedAt":$T0}],"folders":[]}"""
    )

  test("旧库迁移：缺 session_ingest 表时按 sessions.updated_at 水位增量，不重读旧压缩/ui") {
    val root = os.temp.dir(prefix = "nb-search-perf-migrate-")
    try
      seedMigrationRoot(root)
      RecallEngine.update(root, source = "perf-spec")
      // 模拟升级前旧库：删掉新增的水位表（sessions 行与 updated_at 保留）
      val cfg = new org.sqlite.SQLiteConfig()
      val conn = java.sql.DriverManager.getConnection(
        "jdbc:sqlite:" + (root / "memory-db" / "memory.db").toString
      )
      try conn.createStatement().execute("DROP TABLE session_ingest")
      finally conn.close()

      // 篡改旧压缩快照（哨兵）+ 追加主转录新消息 + UI 流新分片附件
      val oldSnap = root / "sessions" / Sid / "compaction" / s"${1700000000000L}-before.json"
      os.write.over(oldSnap, "[" + msgJson("user", "旧库迁移篡改哨兵", T0 - 88888888L) + "]")
      val newTs = T0 + 999999L
      val mainPath = root / "sessions" / s"$Sid.json"
      val trimmed = os.read(mainPath).trim.stripSuffix("]")
      os.write.over(mainPath, s"$trimmed,${msgJson("user", "迁移后新增消息：拓扑绝缘体", newTs)}]")
      val attTs = T0 + 1000500L
      val newFrame = envelope(
        2L,
        attTs,
        uiFrame(attTs, "迁移新帧", Some(("D:/docs/迁移附件-v3.pdf", "迁移附件-v3.pdf")))
      )
      os.write.over(root / "db" / "sessions" / Sid / "ui.2.jsonl", newFrame + "\n")

      val (res, ms) = elapsedMs(
        RecallEngine.queryChatSearch(root, q = "拓扑绝缘体", kinds = List("message"), sid = Some(Sid))
      )
      assert(res.toOption.get.hits.exists(h => h.sid == Sid && h.ts == newTs), s"migration hit missing: $res")
      println(s"[search-perf] legacyMigrationSync=${ms}ms")
      assert(ms < 1000L, s"legacy migration sync ${ms}ms >= 1000ms")
      val sentinel = RecallEngine.queryChatSearch(root, q = "旧库迁移篡改哨兵", kinds = List("message")).toOption.get
      assertEquals(sentinel.hits, Nil, "迁移水位不应重读旧压缩快照")
      val att = RecallEngine.queryChatSearch(root, q = "迁移附件-v3", kinds = List("file"), sid = Some(Sid)).toOption.get
      assert(
        att.hits.exists(h => h.sid == Sid && h.extra.contains("迁移附件-v3.pdf")),
        s"stream attachment missing: ${att.hits}"
      )
    finally os.remove.all(root)
  }

  test("大语料下检索 <1s、增量同步不重读旧快照/整份 ui.json、UI 流增量附件可查") {
    val root = os.temp.dir(prefix = "nb-search-perf-")
    try
      seedLargeRoot(root)
      val (_, updMs) = elapsedMs(RecallEngine.update(root, source = "perf-spec"))
      println(s"[search-perf] initial update=${updMs}ms")
      assert(ftsCounts(root) == (16000L, 16000L), s"initial fts drift: ${ftsCounts(root)}")

      // 1) 冷/热检索（纯 FTS 查询）< 1s
      val (coldRes, coldMs) = elapsedMs(
        RecallEngine.queryChatSearch(root, q = "性能基线关键词", kinds = List("message"))
      )
      assert(coldRes.toOption.get.hits.exists(_.sid == Sid), s"cold hit missing: $coldRes")
      val (hotRes, hotMs) = elapsedMs(
        RecallEngine.queryChatSearch(root, q = "性能基线关键词", kinds = List("message"))
      )
      assert(hotRes.toOption.get.hits.exists(_.sid == Sid))
      println(s"[search-perf] cold=${coldMs}ms hot=${hotMs}ms")
      assert(coldMs < 1000L, s"cold queryChatSearch ${coldMs}ms >= 1000ms")
      assert(hotMs < 1000L, s"hot queryChatSearch ${hotMs}ms >= 1000ms")

      // 2) 篡改一份已处理的旧压缩快照：哨兵不得因后续增量同步进入索引
      val oldSnap = root / "sessions" / Sid / "compaction" / s"${1700000000000L}-before.json"
      os.write.over(
        oldSnap,
        "[" + msgJson("user", "旧快照被篡改哨兵XYZ", T0 - 99999999L) + "]"
      )

      // 3) 主转录追加一条新消息（磁盘 mtime 前进）→ 按需同步 < 1s
      val newTs = T0 + 999999L
      val mainPath = root / "sessions" / s"$Sid.json"
      val mainTrim = os.read(mainPath).trim.stripSuffix("]")
      os.write.over(
        mainPath,
        s"$mainTrim,${msgJson("user", "增量新消息关键词：超导磁体", newTs)}]"
      )
      val (incRes, incMs) = elapsedMs(
        RecallEngine.queryChatSearch(root, q = "超导磁体", kinds = List("message"), sid = Some(Sid))
      )
      assert(incRes.toOption.get.hits.exists(h => h.sid == Sid && h.ts == newTs), s"incremental hit missing: $incRes")
      println(s"[search-perf] incrementalSync=${incMs}ms")
      assert(incMs < 1000L, s"incremental queryChatSearch(sid) ${incMs}ms >= 1000ms")

      // 旧压缩快照的哨兵不在索引（水位跳过已处理快照）
      val sentinel = RecallEngine.queryChatSearch(root, q = "被篡改哨兵", kinds = List("message")).toOption.get
      assertEquals(sentinel.hits, Nil, "已处理的旧压缩快照不应被重读")

      // 4) UI append 流新分片写入一帧附件 → 增量发现并可按文件检索
      val streamDir = root / "db" / "sessions" / Sid
      val attTs = T0 + 1000500L
      val newFrame = envelope(
        6L,
        attTs,
        uiFrame(attTs, "新界面帧：交付蓝图", Some(("D:/docs/增量蓝图-v2.pdf", "增量蓝图-v2.pdf")))
      )
      os.write(streamDir / "ui.2.jsonl", newFrame + "\n")
      val (attRes, attMs) = elapsedMs(
        RecallEngine.queryChatSearch(root, q = "增量蓝图", kinds = List("file"), sid = Some(Sid))
      )
      val attHits = attRes.toOption.get.hits
      assert(
        attHits.exists(h => h.sid == Sid && h.extra.contains("增量蓝图-v2.pdf")),
        s"UI stream attachment not indexed: $attHits"
      )
      println(s"[search-perf] uiStreamDelta=${attMs}ms")
      assert(attMs < 1000L, s"UI stream delta sync ${attMs}ms >= 1000ms")

      // 5) FTS 与消息表行数一致（增量写入不漂移）
      val (msgCnt, ftsCnt) = ftsCounts(root)
      assertEquals(ftsCnt, msgCnt, s"messages=$msgCnt messages_fts=$ftsCnt")

      // 6) 数据未变时再次 update：水位增量跳过旧来源，< 1s
      val (_, upd2Ms) = elapsedMs(RecallEngine.update(root, source = "perf-spec-2"))
      println(s"[search-perf] second update=${upd2Ms}ms")
      assert(upd2Ms < 1000L, s"no-op incremental update ${upd2Ms}ms >= 1000ms")
      assertEquals(msgCnt, 16001L, "one incremental message must be indexed exactly once")
      assertEquals(ftsCounts(root), (16001L, 16001L))
    finally os.remove.all(root)
  }

end MessageSearchPerfSpec
