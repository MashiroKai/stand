package nebflow.core

import io.circe.parser.decode
import munit.FunSuite

import java.sql.DriverManager

/**
 * 历史消息检索图片修复批（2026-12-21 作者报障「图片都是碎片」）——image part 在
 * 检索索引里的重复登记对销回归。
 *
 * 根因：`RecallEngine.extractOneMessage` 对每张转录图片块写 `image-inline` 占位行
 * （name=path=`<inline image/jpeg>`，无字节引用），而同一条消息 `[用户附加图片:
 * <路径>]` 文本又由 `attachmentsOfText` 登记了**带真实字节路径**的 image 行 ⇒
 * 同一张图双登记，媒体网格出现「真图卡 + 无字节黑占位卡」并存（碎片）。
 *
 * 验证面：
 *   1. 写侧对销：同消息内图片块与 `[用户附加图片: …]` 真实登记并存 ⇒ 只写真行，
 *      不再写占位行（增量停止）；
 *   2. 转录独存图：没有任何真实路径登记的图片块（如无附件落盘的渠道入站图）保留
 *      占位行——不把转录里独存的图从索引里抹掉；
 *   3. 查询侧对销：存量库里占位行与真行（同会话、同 ts ±2s）并存 ⇒ 查询结果只剩
 *      真行（COUNT 与取数同谓词，total 口径一致）；
 *   4. 跨会话隔离：对销谓词按 session_id 关联——另一会话同 ts 的占位行不受牵连。
 */
class ChatSearchImageDedupeSpec extends FunSuite:

  private val MainId = "main-chat-dedupe-0001"
  private val OtherId = "main-chat-dedupe-0002"
  private val T0 = 1764568800000L

  private def seedRoot(root: os.Path, mainMessages: String, otherMessages: String): Unit =
    val sessions = root / "sessions"
    os.makeDir.all(sessions)
    os.write(sessions / s"$MainId.json", mainMessages)
    os.write(sessions / s"$OtherId.json", otherMessages)
    val indexJson =
      s"""{
         |  "activeId": "$MainId",
         |  "sessions": [
         |    {"id":"$MainId","name":"主会话甲","agentName":"Nebula","createdAt":$T0,"updatedAt":${T0 + 1000L}},
         |    {"id":"$OtherId","name":"主会话乙","agentName":"Nebula","createdAt":$T0,"updatedAt":${T0 + 1000L}}
         |  ],
         |  "folders": []
         |}""".stripMargin
    os.write(sessions / "_index.json", indexJson)

  private def withTempRoot(mainMessages: String, otherMessages: String)(test: os.Path => Unit): Unit =
    val tmp = os.temp.dir(prefix = "nb-chat-img-dedupe-")
    try
      seedRoot(tmp, mainMessages, otherMessages)
      RecallEngine.update(tmp, source = "test")
      test(tmp)
    finally os.remove.all(tmp)

  /** 媒体查询命中解析面：(kind, name, ref) 列表（extra 即 popMediaIndex 条目形状）。 */
  private def mediaHits(root: os.Path, sid: Option[String] = None): List[(String, String, String)] =
    RecallEngine
      .queryChatSearch(root, q = "", kinds = List("media"), sid = sid, limit = 200)
      .toOption
      .get
      .hits
      .map { h =>
        val extra = decode[io.circe.Json](h.extra).toOption.getOrElse(io.circe.Json.Null)
        val name = extra.hcursor.downField("name").as[String].getOrElse("")
        val ref = extra.hcursor.downField("ref").as[String].getOrElse("")
        (h.kind, name, ref)
      }

  private def attRowCount(root: os.Path, sql: String, params: Seq[Any]): Int = {
    val conn = DriverManager.getConnection(s"jdbc:sqlite:${RecallEngine.dbPathOf(root)}")
    try {
      val st = conn.prepareStatement(sql)
      try {
        params.zipWithIndex.foreach { case (p, i) =>
          p match {
            case s: String => st.setString(i + 1, s)
            case l: Long   => st.setLong(i + 1, l)
            case n: Int    => st.setInt(i + 1, n)
          }
        }
        val rs = st.executeQuery()
        try {
          rs.next()
          rs.getInt(1)
        } finally rs.close()
      } finally st.close()
    } finally conn.close()
  }

  test("写侧对销：图片块与 [用户附加图片: …] 真实登记并存 ⇒ 只写真行，占位行零增量") {
    // 同一条消息：一个真实登记文本 + 一个图片块（作者报障截图里的典型形态——
    // 网页控制台上传，转录同时带块与登记行）。
    val msgs =
      "[" +
        s"""{"role":"user","content":[{"type":"text","text":"[用户附加图片: /tmp/pic-real-1.jpg]"},{"type":"image","mediaType":"image/jpeg","data":"aGVsbG8="}],"timestamp":$T0}""" +
        "]"
    withTempRoot(msgs, s"""[{"role":"user","content":"无关文本","timestamp":$T0}]""") { root =>
      val hits = mediaHits(root, sid = Some(MainId))
      // 恰一条媒体命中 = 真实路径行；占位行不再产出
      assertEquals(hits.length, 1, s"expected single real hit, got $hits")
      assertEquals(hits.head._1, "media")
      assertEquals(hits.head._2, "pic-real-1.jpg")
      assertEquals(hits.head._3, "/tmp/pic-real-1.jpg")
      // 底账断言：该会话 image-inline 行为 0（写侧停增量，不是查询侧遮蔽）
      assertEquals(
        attRowCount(root, "SELECT COUNT(*) FROM attachments WHERE session_id=? AND kind='image-inline'", Seq(MainId)),
        0,
        "image-inline placeholder rows must not be written when a real registration exists"
      )
      assertEquals(
        attRowCount(root, "SELECT COUNT(*) FROM attachments WHERE session_id=? AND kind='image'", Seq(MainId)),
        1
      )
    }
  }

  test("转录独存图：无真实路径登记的图片块保留占位行（不从索引抹掉）") {
    val msgs =
      "[" +
        s"""{"role":"user","content":[{"type":"image","mediaType":"image/png","data":"aGVsbG8="}],"timestamp":$T0}""" +
        "]"
    withTempRoot(msgs, s"""[{"role":"user","content":"无关文本","timestamp":$T0}]""") { root =>
      val hits = mediaHits(root, sid = Some(MainId))
      assertEquals(hits.length, 1, s"transcript-only image must stay indexed, got $hits")
      assertEquals(hits.head._2, "<inline image/png>")
    }
  }

  test("查询侧对销：存量占位行 + 真行（同会话同 ts）并存 ⇒ 查询只见真行，total 一致") {
    val msgs = s"""[{"role":"user","content":"文本消息","timestamp":$T0}]"""
    withTempRoot(msgs, s"""[{"role":"user","content":"无关文本","timestamp":$T0}]""") { root =>
      // 手工铸出生产存量形态：同一消息（同会话同 ts）被双登记——真行 + 占位行。
      val conn = DriverManager.getConnection(s"jdbc:sqlite:${RecallEngine.dbPathOf(root)}")
      try {
        val st = conn.prepareStatement(
          "INSERT INTO attachments(session_id, ts, kind, path, source, name) VALUES (?,?,?,?,?,?)"
        )
        try {
          st.setString(1, MainId); st.setLong(2, T0); st.setString(3, "image")
          st.setString(4, "/tmp/legacy-real-2.jpg"); st.setString(5, "user"); st.setString(6, "legacy-real-2.jpg")
          st.executeUpdate()
          st.setString(1, MainId); st.setLong(2, T0); st.setString(3, "image-inline")
          st.setString(4, "<inline image/jpeg>"); st.setString(5, "user"); st.setString(6, "<inline image/jpeg>")
          st.executeUpdate()
        } finally st.close()
      } finally conn.close()

      val hits = mediaHits(root, sid = Some(MainId))
      assertEquals(hits.map(_._2), List("legacy-real-2.jpg"), s"placeholder must be deduped at query time, got $hits")
      // total 与取数同谓词（COUNT 共用 where）：total=1 而不是 2
      val res = RecallEngine.queryChatSearch(root, q = "", kinds = List("media"), sid = Some(MainId)).toOption.get
      assertEquals(res.total, 1)
    }
  }

  test("对销按会话隔离：另一会话同 ts 的占位行不受牵连") {
    val mainMsgs = s"""[{"role":"user","content":"文本消息","timestamp":$T0}]"""
    val otherMsgs =
      "[" +
        s"""{"role":"user","content":[{"type":"image","mediaType":"image/jpeg","data":"aGVsbG8="}],"timestamp":$T0}""" +
        "]"
    withTempRoot(mainMsgs, otherMsgs) { root =>
      // 主会话甲铸真行（无占位）；会话乙只有占位行
      val conn = DriverManager.getConnection(s"jdbc:sqlite:${RecallEngine.dbPathOf(root)}")
      try {
        val st = conn.prepareStatement(
          "INSERT INTO attachments(session_id, ts, kind, path, source, name) VALUES (?,?,?,?,?,?)"
        )
        try {
          st.setString(1, MainId); st.setLong(2, T0); st.setString(3, "image")
          st.setString(4, "/tmp/only-real-3.jpg"); st.setString(5, "user"); st.setString(6, "only-real-3.jpg")
          st.executeUpdate()
        } finally st.close()
      } finally conn.close()

      // 甲：真行可见
      assertEquals(mediaHits(root, sid = Some(MainId)).map(_._2), List("only-real-3.jpg"))
      // 乙：同 ts 的占位行不被甲的真行牵连，照常在册
      val otherHits = mediaHits(root, sid = Some(OtherId))
      assertEquals(otherHits.map(_._2), List("<inline image/jpeg>"))
    }
  }

end ChatSearchImageDedupeSpec
