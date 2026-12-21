package nebflow.neblink.social

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.{BotGroupInfo, BotRecord, BotStore}
import nebflow.neblink.core.{
  AgentMessagingConfig,
  MessageSummary,
  NeblinkClient,
  NeblinkEndpoint,
  NeblinkServerConfig,
  SenderBotIdentity
}
import nebflow.shared.PathUtil
import nebflow.social.{
  GroupAskAnswer,
  GroupAskBridge,
  GroupAskOption,
  GroupAskQuestion,
  GroupBotReplyBridge,
  PendingGroupAsk
}

import java.sql.DriverManager
import scala.concurrent.duration.*

/**
 * 群聊 Bot 批4 项2（定案 2，GBP-SCN-020 / GBP-SCN-022）引擎侧钉子：
 *   - `planFromItems` / `parseAnswerBody` / `answerPayload` 纯函数（卡体压缩、secret 整卡退回、
 *     不可达题丢弃保原槽位、多选题渲染、逐题带答者）；
 *   - `onAskUser` 出卡（`kind='ask'` + `senderBot`）与失败撤销待答；
 *   - `onGroupMessages` 先答先得、全题答完自动回灌并广播 `groupAskClosed(answered)`；
 *   - `earlySend` 提前送回（reason=`early`）与拒绝帧（`no_pending` / `no_answers`）；
 *   - `onAskUserClosed` / `onTurnInterrupted` 失效撤销；
 *   - `GroupBotReplyBridge` 事件路由（`askUser` / `askUserClosed` / `interrupted`）；
 *   - `FriendService.sendGroupAskCard`（`kind='ask'`、`clientMsgId=ask-…`、off 直拒、超长直拒）。
 */
class GroupAskBridgeSpec extends FunSuite:

  private def withTempRoot(test: os.Path => Unit): Unit =
    val tmp = os.temp.dir(prefix = "group-ask-spec-")
    try test(tmp)
    finally os.remove.all(tmp)

  private final case class Fixture(
    root: os.Path,
    store: SocialHistoryStore,
    bridge: GroupAskBridge,
    cards: Ref[IO, List[(String, String, Option[SenderBotIdentity])]],
    forwarded: Ref[IO, List[(String, String, Json)]],
    frames: Ref[IO, List[Json]],
    sendMode: Ref[IO, String]
  )

  private def withFixture(test: Fixture => Unit): Unit =
    withTempRoot { root =>
      val store = new SocialHistoryStore(() => root)
      store.upsertRosterGroupBots(Nil).unsafeRunSync()
      val cards = Ref.unsafe[IO, List[(String, String, Option[SenderBotIdentity])]](Nil)
      val forwarded = Ref.unsafe[IO, List[(String, String, Json)]](Nil)
      val frames = Ref.unsafe[IO, List[Json]](Nil)
      val sendMode = Ref.unsafe[IO, String]("ok")
      val bridge = new GroupAskBridge(
        historyStore = store,
        sendGroupCard = (conv, body, sb) =>
          cards.update(_ :+ ((conv, body, sb))) *>
            sendMode.get.map(m => if m == "fail" then Left("rate limited: test") else Right(())),
        forwardAnswer = (rid, sid, payload) => forwarded.update(_ :+ ((rid, sid, payload))),
        broadcast = json => frames.update(_ :+ json),
        nowMs = () => 1700000000000L
      )
      test(Fixture(root, store, bridge, cards, forwarded, frames, sendMode))
    }

  private def insertName(root: os.Path, userId: String, name: String): Unit =
    val conn = DriverManager.getConnection("jdbc:sqlite:" + SocialHistoryStore.dbPathOf(root).toString)
    try
      val ps = conn.prepareStatement(
        "INSERT OR REPLACE INTO roster_people_names(user_id, display_name, updated_at) VALUES(?, ?, ?)"
      )
      try
        ps.setString(1, userId)
        ps.setString(2, name)
        ps.setLong(3, 1L)
        ps.executeUpdate()
      finally ps.close()
    finally conn.close()

  private def botInGroup(conv: Option[String] = Some("conv-1")): BotRecord =
    BotRecord("bot-1", "群Bot", createdAt = 0L, updatedAt = 0L)
      .copy(sessionId = "sid-1", group = conv.map(c => BotGroupInfo(c, "群A", "群Bot", 0L, None)))

  private def askUserEvent(requestId: String, items: List[Json]): Json =
    Json.obj(
      "type" -> "askUser".asJson,
      "sessionId" -> "sid-1".asJson,
      "requestId" -> requestId.asJson,
      "items" -> Json.fromValues(items)
    )

  private def question(id: String, q: String, options: List[String] = Nil, multiple: Boolean = false): Json =
    Json.obj(
      "id" -> id.asJson,
      "question" -> q.asJson,
      "options" -> Json.fromValues(options.map(l => Json.obj("label" -> l.asJson))),
      "multiple" -> multiple.asJson
    )

  private def answerMsg(
    id: Long,
    sender: String,
    requestId: String,
    questionId: String,
    answer: Json,
    createdAt: Long
  ): MessageSummary =
    MessageSummary(
      id = id,
      senderId = sender,
      kind = "ask_answer",
      body = Json
        .obj("requestId" -> requestId.asJson, "questionId" -> questionId.asJson, "answer" -> answer)
        .noSpaces,
      createdAt = createdAt
    )

  // ═══════════ 纯函数面 ═══════════

  test("GBP-SCN-020a：planFromItems 压卡体；secret 整卡退回；不可达题丢弃且保留原槽位；qid 去重") {
    val items = List(
      question("pick", "选哪个方案？", List("甲", "乙")),
      Json.obj(
        "id" -> "dep".asJson,
        "question" -> "依赖题".asJson,
        "dependsOn" -> Json.obj("ref" -> "missing-id".asJson)
      ),
      Json.obj("question" -> "自由题".asJson)
    )
    val plan = GroupAskBridge.planFromItems("req-1", items).getOrElse(fail("应产出卡计划"))
    assertEquals(plan.requestId, "req-1")
    assertEquals(plan.originalSize, 3)
    assertEquals(plan.questions.map(_.qid), List("pick", "q3"), "无 id 题按原槽位 q<slot+1> 命名")
    assertEquals(plan.questions.map(_.slot), List(0, 2), "丢弃第 2 题但保留原槽位")
    assertEquals(plan.questions.head.options.map(_.label), List("甲", "乙"))
    val body = plan.cardBody.hcursor
    assertEquals(body.downField("requestId").as[String].toOption, Some("req-1"))
    val qs = body.downField("questions").as[List[Json]].getOrElse(Nil)
    assertEquals(qs.size, 2)
    assertEquals(qs.head.hcursor.downField("id").as[String].toOption, Some("pick"))
    // 批2（台账 #5768）：卡体选项 = 对象 `{label,…}`；无 description/preview ⇒ 键缺席
    // （无值即无键纪律）。
    assertEquals(
      qs.head.hcursor
        .downField("options")
        .as[List[Json]]
        .toOption
        .map(_.map(_.hcursor.downField("label").as[String].toOption)),
      Some(List(Some("甲"), Some("乙")))
    )
    assertEquals(
      qs.head.hcursor
        .downField("options")
        .as[List[Json]]
        .toOption
        .exists(_.exists(o => o.asObject.exists(obj => !obj.contains("description") && !obj.contains("preview")))),
      true
    )
    assertEquals(qs.head.hcursor.downField("multiple").as[Boolean].toOption, Some(false))

    // secret 任一题 ⇒ 整卡不进群
    assertEquals(
      GroupAskBridge.planFromItems(
        "req-s",
        List(question("q1", "随便"), Json.obj("question" -> "密码".asJson, "secret" -> true.asJson))
      ),
      None
    )
    // 空题 / 无有效题 ⇒ None
    assertEquals(GroupAskBridge.planFromItems("req-e", Nil), None)
    assertEquals(GroupAskBridge.planFromItems("req-e2", List(Json.obj("options" -> Json.arr()))), None)

    // 重复 id ⇒ 第二题加 -2 后缀
    val dup = GroupAskBridge
      .planFromItems("req-d", List(question("q1", "一"), question("q1", "二")))
      .getOrElse(fail("重复 id 应仍出卡"))
    assertEquals(dup.questions.map(_.qid), List("q1", "q1-2"))
  }

  test("GBP-SCN-020i（批2 #5768）：选项 description/preview 逐字出卡；无值键缺席；纯 label 题不受影响") {
    val preview = Json.obj("type" -> "swatch".asJson, "colors" -> Json.arr("#ff0000".asJson, "#00ff00".asJson))
    val items = List(
      Json.obj(
        "id" -> "rich".asJson,
        "question" -> "带细节的题".asJson,
        "options" -> Json.fromValues(
          List(
            Json.obj("label" -> "红".asJson, "description" -> "暖色调".asJson, "preview" -> preview),
            Json.obj("label" -> "绿".asJson, "description" -> "  ".asJson, "preview" -> Json.Null),
            Json.obj("label" -> "素".asJson)
          )
        ),
        "multiple" -> false.asJson
      ),
      question("plain", "纯 label 题", List("甲"))
    )
    val plan = GroupAskBridge.planFromItems("req-2", items).getOrElse(fail("应产出卡计划"))
    assertEquals(plan.questions.map(_.qid), List("rich", "plain"))

    val qs = plan.cardBody.hcursor.downField("questions").as[List[Json]].getOrElse(Nil)
    val opts = qs.head.hcursor.downField("options").as[List[Json]].toOption.getOrElse(Nil)
    assertEquals(opts.size, 3)

    val o0 = opts.head.hcursor
    assertEquals(o0.downField("label").as[String].toOption, Some("红"))
    assertEquals(o0.downField("description").as[String].toOption, Some("暖色调"))
    assertEquals(o0.downField("preview").as[Json].toOption, Some(preview), "preview 原始 JSON 逐字透传")

    val o1 = opts(1).hcursor
    assertEquals(o1.downField("label").as[String].toOption, Some("绿"))
    assertEquals(o1.downField("description").as[Json].toOption, None, "空白 description ⇒ 键缺席")
    assertEquals(o1.downField("preview").as[Json].toOption, None, "null preview ⇒ 键缺席")

    val o2 = opts(2).hcursor
    assertEquals(o2.downField("label").as[String].toOption, Some("素"))
    assertEquals(o2.value.asObject.exists(obj => obj.contains("description") || obj.contains("preview")), false)

    // 纯 label 题回退对齐：label-only 对象，键缺席
    val pOpts = qs(1).hcursor.downField("options").as[List[Json]].toOption.getOrElse(Nil)
    assertEquals(pOpts.map(_.hcursor.downField("label").as[String].toOption), List(Some("甲")))
    assertEquals(pOpts.head.asObject.exists(obj => obj.contains("preview")), false)

    // 引擎侧行模型同样携带（前端解析源）
    assertEquals(plan.questions.head.options.map(_.label), List("红", "绿", "素"))
    assertEquals(plan.questions.head.options.head.description, Some("暖色调"))
    assertEquals(plan.questions.head.options(1).description, None)
    assertEquals(plan.questions.head.options.head.preview, Some(preview))
  }

  test("GBP-SCN-020b：parseAnswerBody 容忍字符串/数字 id，缺字段或畸形 ⇒ None") {
    assertEquals(
      GroupAskBridge.parseAnswerBody("""{"requestId":"req-1","questionId":"q1","answer":"甲"}"""),
      Some(("req-1", "q1", "甲"))
    )
    assertEquals(
      GroupAskBridge.parseAnswerBody("""{"requestId":12,"questionId":3,"answer":7}"""),
      Some(("12", "3", "7"))
    )
    assertEquals(GroupAskBridge.parseAnswerBody("""{"requestId":"r","questionId":"q"}"""), None)
    assertEquals(GroupAskBridge.parseAnswerBody("""{"requestId":"","questionId":"q","answer":"a"}"""), None)
    assertEquals(GroupAskBridge.parseAnswerBody("not-json"), None)
  }

  test("GBP-SCN-020c：answerPayload 定长槽位 + 逐题带答者 + answeredBy + source=group；多选以 、 连接") {
    val qs = List(
      GroupAskQuestion("q1", 0, "一", List(GroupAskOption("甲"), GroupAskOption("乙")), multiple = false),
      GroupAskQuestion("q2", 2, "二", List(GroupAskOption("A"), GroupAskOption("B")), multiple = true)
    )
    val entry = PendingGroupAsk(
      requestId = "req-1",
      conversationId = "conv-1",
      botId = "bot-1",
      rootSessionId = "sid-1",
      questions = qs,
      originalSize = 3,
      answers = Map(
        "q1" -> GroupAskAnswer("q1", "甲", "u-alice", "林晓", 1000L, 11L),
        "q2" -> GroupAskAnswer("q2", """["A","B"]""", "u-bob", "", 1002L, 12L)
      )
    )
    val payload = GroupAskBridge.answerPayload(entry).hcursor
    assertEquals(
      payload.downField("answers").as[List[String]].toOption,
      Some(List("甲（答者：林晓）", "", "A、B"))
    )
    assertEquals(payload.downField("source").as[String].toOption, Some("group"))
    val by = payload.downField("answeredBy").as[List[Json]].getOrElse(Nil)
    assertEquals(by.size, 2)
    assertEquals(by.head.hcursor.downField("questionId").as[String].toOption, Some("q1"))
    assertEquals(by.head.hcursor.downField("userId").as[String].toOption, Some("u-alice"))
    assertEquals(by.head.hcursor.downField("name").as[String].toOption, Some("林晓"))
    assertEquals(by(1).hcursor.downField("idx").as[Int].toOption, Some(2))
  }

  // ═══════════ 出卡 ═══════════

  test("GBP-SCN-020d：onAskUser 发群卡（senderBot=Bot 身份）；secret 整卡不发；发送失败撤销待答") {
    withFixture { f =>
      val ev = askUserEvent("req-1", List(question("q1", "选哪个？", List("甲", "乙"))))
      f.bridge.onAskUser(botInGroup(), "sid-1", ev).unsafeRunSync()

      val sent = f.cards.get.unsafeRunSync()
      assertEquals(sent.size, 1)
      val (conv, body, senderBot) = sent.head
      assertEquals(conv, "conv-1")
      assertEquals(senderBot, Some(SenderBotIdentity("bot-1", Some("群Bot"))))
      val parsed = io.circe.parser.parse(body).getOrElse(fail(s"卡体非 JSON: $body")).hcursor
      assertEquals(parsed.downField("requestId").as[String].toOption, Some("req-1"))
      assertEquals(
        parsed.downField("questions").as[List[Json]].toOption.map(_.size),
        Some(1)
      )
      val pending = f.bridge.pending("req-1").unsafeRunSync()
      assert(pending.isDefined, "出卡成功应登记待答")
      assertEquals(pending.get.rootSessionId, "sid-1")
      assertEquals(pending.get.questions.map(_.qid), List("q1"))

      // secret 整卡不发（连发送调用都不发生）
      val secretEv = askUserEvent(
        "req-secret",
        List(question("q1", "普通"), Json.obj("id" -> "q2".asJson, "question" -> "密码".asJson, "secret" -> true.asJson))
      )
      f.bridge.onAskUser(botInGroup(), "sid-1", secretEv).unsafeRunSync()
      assertEquals(f.cards.get.unsafeRunSync().size, 1, "secret 卡不得进群")
      assertEquals(f.bridge.pending("req-secret").unsafeRunSync(), None)

      // 发送失败 ⇒ 撤销待答（避免幽灵卡）
      f.sendMode.set("fail").unsafeRunSync()
      f.bridge.onAskUser(botInGroup(), "sid-1", askUserEvent("req-fail", List(question("q1", "问")))).unsafeRunSync()
      assertEquals(f.cards.get.unsafeRunSync().size, 2, "失败尝试也计入发送调用")
      assertEquals(f.bridge.pending("req-fail").unsafeRunSync(), None, "发送失败必须撤销待答")
      assertEquals(f.bridge.pending("req-1").unsafeRunSync().map(_.requestId), Some("req-1"))

      // 非群 Bot ⇒ 不出卡
      f.sendMode.set("ok").unsafeRunSync()
      f.bridge
        .onAskUser(botInGroup(None), "sid-1", askUserEvent("req-nogroup", List(question("q1", "问"))))
        .unsafeRunSync()
      assertEquals(f.cards.get.unsafeRunSync().size, 2)
    }
  }

  // ═══════════ 收答 + 自动送回 ═══════════

  test("GBP-SCN-020e：onGroupMessages 同题先答先得（按时间+消息 id，同批乱序也不覆盖），全题答完自动回灌并广播 answered") {
    withFixture { f =>
      insertName(f.root, "u-alice", "林晓")
      insertName(f.root, "u-bob", "鲍勃")
      f.bridge
        .onAskUser(botInGroup(), "sid-1", askUserEvent("req-1", List(question("q1", "一"), question("q2", "二"))))
        .unsafeRunSync()

      // 同批乱序且同题两人作答：先到的（createdAt 较小）胜出
      val m1 = answerMsg(21L, "u-bob", "req-1", "q1", "乙".asJson, 1001L)
      val m0 = answerMsg(20L, "u-alice", "req-1", "q1", "甲".asJson, 1000L)
      f.bridge.onGroupMessages("conv-1", List(m1, m0)).unsafeRunSync()
      val afterQ1 = f.bridge.pending("req-1").unsafeRunSync().getOrElse(fail("仅答一题不应移除待答"))
      assertEquals(afterQ1.answers("q1").senderId, "u-alice", "先答先得：较早者胜")
      assertEquals(afterQ1.answers("q1").senderName, "林晓", "人名从 roster_people_names 解析")
      assert(f.forwarded.get.unsafeRunSync().isEmpty, "未答完不得回灌")

      // 同一题的更晚/更早重发：早者仍胜（先答先得 lock）
      f.bridge
        .onGroupMessages("conv-1", List(answerMsg(19L, "u-carol", "req-1", "q1", "丙".asJson, 999L)))
        .unsafeRunSync()
      assertEquals(
        f.bridge.pending("req-1").unsafeRunSync().get.answers("q1").senderId,
        "u-carol",
        "更早到达的记录应替换（最小 (createdAt,id) 胜）"
      )
      // 后到更晚 ⇒ 不覆盖
      f.bridge
        .onGroupMessages("conv-1", List(answerMsg(22L, "u-dave", "req-1", "q1", "丁".asJson, 1005L)))
        .unsafeRunSync()
      assertEquals(
        f.bridge.pending("req-1").unsafeRunSync().get.answers("q1").senderId,
        "u-carol"
      )

      // 剩余题作答 ⇒ 自动回灌 + 广播 groupAskClosed(answered)
      val m2 = answerMsg(23L, "u-bob", "req-1", "q2", "二答案".asJson, 1010L)
      f.bridge.onGroupMessages("conv-1", List(m2)).unsafeRunSync()

      assertEquals(f.bridge.pending("req-1").unsafeRunSync(), None, "全题答完应移除待答")
      val forwarded = f.forwarded.get.unsafeRunSync()
      assertEquals(forwarded.size, 1)
      val (rid, sid, payload) = forwarded.head
      assertEquals(rid, "req-1")
      assertEquals(sid, "sid-1")
      assertEquals(
        payload.hcursor.downField("answers").as[List[String]].toOption,
        Some(List("丙（答者：u-carol）", "二答案（答者：鲍勃）")),
        "未命中人名回退 senderId；已答文本带答者"
      )
      assertEquals(payload.hcursor.downField("answeredBy").as[List[Json]].toOption.map(_.size), Some(2))
      assertEquals(payload.hcursor.downField("source").as[String].toOption, Some("group"))
      val frames = f.frames.get.unsafeRunSync()
      assertEquals(frames.size, 1)
      val fc = frames.head.hcursor
      assertEquals(fc.downField("type").as[String].toOption, Some("groupAskClosed"))
      assertEquals(fc.downField("requestId").as[String].toOption, Some("req-1"))
      assertEquals(fc.downField("reason").as[String].toOption, Some("answered"))
    }
  }

  test("GBP-SCN-020f：非 ask_answer / Bot 自发 / 错群 / 错 requestId 的消息一律不计入作答") {
    withFixture { f =>
      f.bridge
        .onAskUser(botInGroup(), "sid-1", askUserEvent("req-1", List(question("q1", "一"))))
        .unsafeRunSync()
      val botMsg = MessageSummary(
        id = 1L,
        senderId = "bot-1",
        kind = "ask_answer",
        body = """{"requestId":"req-1","questionId":"q1","answer":"串台"}""",
        createdAt = 100L,
        senderBot = Some(SenderBotIdentity("bot-1"))
      )
      val textMsg = MessageSummary(2L, "u-a", "text", """{"requestId":"req-1","questionId":"q1","answer":"x"}""", 101L)
      f.bridge.onGroupMessages("conv-1", List(botMsg, textMsg)).unsafeRunSync()
      f.bridge.onGroupMessages("conv-2", List(answerMsg(3L, "u-a", "req-1", "q1", "错群".asJson, 102L))).unsafeRunSync()
      f.bridge
        .onGroupMessages("conv-1", List(answerMsg(4L, "u-a", "req-1", "q-unknown", "错题".asJson, 103L)))
        .unsafeRunSync()
      f.bridge.onGroupMessages("conv-1", List(answerMsg(5L, "u-a", "req-x", "q1", "错卡".asJson, 104L))).unsafeRunSync()
      assert(f.bridge.pending("req-1").unsafeRunSync().isDefined, "待答应仍在")
      assert(f.forwarded.get.unsafeRunSync().isEmpty)
      assert(f.frames.get.unsafeRunSync().isEmpty)
    }
  }

  // ═══════════ 提前送回 + 失效 ═══════════

  test("GBP-SCN-022a：earlySend 部分已答 ⇒ 回灌已答子集（reason=early）并广播结果帧+closed；无卡/无答拒绝") {
    withFixture { f =>
      f.bridge
        .onAskUser(botInGroup(), "sid-1", askUserEvent("req-1", List(question("q1", "一"), question("q2", "二"))))
        .unsafeRunSync()

      // 一题未答 ⇒ no_answers（保留待答）
      f.bridge.earlySend("conv-1", "req-1").unsafeRunSync()
      assert(f.bridge.pending("req-1").unsafeRunSync().isDefined, "no_answers 不得移除待答")
      assert(f.forwarded.get.unsafeRunSync().isEmpty)
      val rejectFrames = f.frames.get.unsafeRunSync()
      assertEquals(rejectFrames.size, 1)
      val rf = rejectFrames.head.hcursor
      assertEquals(rf.downField("type").as[String].toOption, Some("groupAskEarlySendResult"))
      assertEquals(rf.downField("ok").as[Boolean].toOption, Some(false))
      assertEquals(rf.downField("reason").as[String].toOption, Some("no_answers"))

      // 答一题后提前送回
      f.frames.set(Nil).unsafeRunSync()
      f.bridge
        .onGroupMessages("conv-1", List(answerMsg(30L, "u-alice", "req-1", "q1", "甲".asJson, 200L)))
        .unsafeRunSync()
      f.bridge.earlySend("conv-1", "req-1").unsafeRunSync()
      assertEquals(f.bridge.pending("req-1").unsafeRunSync(), None, "提前送回后移除待答")
      val forwarded = f.forwarded.get.unsafeRunSync()
      assertEquals(forwarded.size, 1)
      val payload = forwarded.head._3
      assertEquals(
        payload.hcursor.downField("answers").as[List[String]].toOption,
        Some(List("甲（答者：u-alice）", "")),
        "未答槽位补空串（定长）"
      )
      val frames = f.frames.get.unsafeRunSync()
      assertEquals(frames.size, 2, "先结果帧后 closed 帧")
      assertEquals(frames.head.hcursor.downField("type").as[String].toOption, Some("groupAskEarlySendResult"))
      assertEquals(frames.head.hcursor.downField("ok").as[Boolean].toOption, Some(true))
      assertEquals(frames(1).hcursor.downField("type").as[String].toOption, Some("groupAskClosed"))
      assertEquals(frames(1).hcursor.downField("reason").as[String].toOption, Some("early"))

      // 再点一次 ⇒ no_pending
      f.frames.set(Nil).unsafeRunSync()
      f.bridge.earlySend("conv-1", "req-1").unsafeRunSync()
      val again = f.frames.get.unsafeRunSync()
      assertEquals(again.size, 1)
      assertEquals(again.head.hcursor.downField("reason").as[String].toOption, Some("no_pending"))
      assertEquals(f.forwarded.get.unsafeRunSync().size, 1, "拒绝不得二次回灌")
    }
  }

  test("GBP-SCN-022b：onAskUserClosed 按 rootSessionId 匹配撤销并广播；onTurnInterrupted 只清该会话待答") {
    withFixture { f =>
      f.bridge
        .onAskUser(botInGroup(), "sid-1", askUserEvent("req-1", List(question("q1", "一"))))
        .unsafeRunSync()
      f.bridge
        .onAskUser(botInGroup(), "sid-2", askUserEvent("req-2", List(question("q1", "一"))))
        .unsafeRunSync()

      // 错会话号 ⇒ 不动
      f.bridge
        .onAskUserClosed("sid-other", Json.obj("requestId" -> "req-1".asJson, "reason" -> "answered".asJson))
        .unsafeRunSync()
      assert(f.bridge.pending("req-1").unsafeRunSync().isDefined)
      assert(f.frames.get.unsafeRunSync().isEmpty)

      // 正确会话号 ⇒ 撤销 + closed 帧
      f.bridge
        .onAskUserClosed("sid-1", Json.obj("requestId" -> "req-1".asJson, "reason" -> "answered".asJson))
        .unsafeRunSync()
      assertEquals(f.bridge.pending("req-1").unsafeRunSync(), None)
      assert(f.bridge.pending("req-2").unsafeRunSync().isDefined, "别的会话卡不受影响")
      val closed = f.frames.get.unsafeRunSync()
      assertEquals(closed.size, 1)
      assertEquals(closed.head.hcursor.downField("reason").as[String].toOption, Some("answered"))

      // turn 中断 ⇒ 只清 sid-2
      f.frames.set(Nil).unsafeRunSync()
      f.bridge.onTurnInterrupted("sid-2").unsafeRunSync()
      assertEquals(f.bridge.pending("req-2").unsafeRunSync(), None)
      val interrupted = f.frames.get.unsafeRunSync()
      assertEquals(interrupted.size, 1)
      assertEquals(interrupted.head.hcursor.downField("type").as[String].toOption, Some("groupAskClosed"))
      assertEquals(interrupted.head.hcursor.downField("reason").as[String].toOption, Some("interrupted"))
      assertEquals(f.forwarded.get.unsafeRunSync(), Nil, "失效不得回灌")
    }
  }

  // ═══════════ GroupBotReplyBridge 路由 ═══════════

  test("GBP-SCN-020g：GroupBotReplyBridge 把 askUser / askUserClosed / interrupted 事件路由到 GroupAskBridge；未绑定会话不触发") {
    withFixture { f =>
      val bots = new BotStore(f.root / "bots" / "bots.json")
      val created = bots.create("群Bot", sessionId = Some("sid-1")).unsafeRunSync().getOrElse(fail("create failed"))
      bots
        .setGroupBinding(created.id, Some(BotGroupInfo("conv-1", "群A", "群Bot", 0L, None)))
        .unsafeRunSync()
      val bridge = new GroupBotReplyBridge(
        botStore = bots,
        localDeviceId = Some("dev-A"),
        sendReply = (_, _, _) => IO.pure(Right(())),
        askBridge = Some(f.bridge)
      )

      // 未绑定会话：askUser 不触发
      bridge
        .onAgentEvent("sid-unknown", askUserEvent("req-ghost", List(question("q1", "问"))))
        .unsafeRunSync()
      assertEquals(f.cards.get.unsafeRunSync(), Nil)

      // askUser ⇒ 出卡
      bridge
        .onAgentEvent(
          "sid-1",
          askUserEvent("req-9", List(question("q1", "选哪个？", List("甲", "乙"))))
        )
        .unsafeRunSync()
      assertEquals(f.cards.get.unsafeRunSync().size, 1)
      assertEquals(f.bridge.pending("req-9").unsafeRunSync().map(_.botId), Some(created.id))

      // askUserClosed ⇒ 撤销 + 广播
      bridge
        .onAgentEvent(
          "sid-1",
          Json.obj(
            "type" -> "askUserClosed".asJson,
            "sessionId" -> "sid-1".asJson,
            "requestId" -> "req-9".asJson,
            "reason" -> "answered".asJson
          )
        )
        .unsafeRunSync()
      assertEquals(f.bridge.pending("req-9").unsafeRunSync(), None)
      val closed = f.frames.get.unsafeRunSync().last
      assertEquals(closed.hcursor.downField("reason").as[String].toOption, Some("answered"))

      // 再出卡后 interrupted ⇒ 撤销 + closed(interrupted)
      bridge
        .onAgentEvent("sid-1", askUserEvent("req-10", List(question("q1", "问"))))
        .unsafeRunSync()
      assert(f.bridge.pending("req-10").unsafeRunSync().isDefined)
      bridge.onAgentEvent("sid-1", Json.obj("type" -> "interrupted".asJson)).unsafeRunSync()
      assertEquals(f.bridge.pending("req-10").unsafeRunSync(), None)
      val last = f.frames.get.unsafeRunSync().last
      assertEquals(last.hcursor.downField("reason").as[String].toOption, Some("interrupted"))
    }
  }

  // ═══════════ FriendService.sendGroupAskCard（kind=ask） ═══════════

  private class GroupSendStubClient:
    val sends = scala.collection.mutable.ListBuffer.empty[(String, String)]

    val client = new NeblinkClient(
      NeblinkServerConfig(url = "http://stub.local", networkId = "n1", secret = "s"),
      serverPort = 1
    ):
      override protected def sendRequest(
        method: String,
        url: String,
        body: String,
        token: Option[String]
      ): IO[Either[String, String]] =
        if url.endsWith("/api/device/login") then
          IO.pure(Right("""{"token":"tok-1","networkId":"n1","deviceId":"d1","peers":[]}"""))
        else if url.contains("/api/conversations/") && url.contains("/messages") then IO.pure(Right("[]"))
        else IO.pure(Left(s"unexpected request: $method $url"))

      override protected def sendRequestJsonWithStatus(
        method: String,
        url: String,
        body: String,
        token: Option[String],
        timeout: FiniteDuration
      ): IO[Either[String, (Int, String)]] =
        IO { sends += ((url, body)) } *>
          IO.pure(Right((201, """{"messageId":5,"conversationId":"conv-1","createdAt":1}""")))

    def login(): Unit =
      client
        .login("dev-1", "TestMac", "macos", List(NeblinkEndpoint("10.0.0.5", 1, "lan")))
        .unsafeRunSync()

  private def withAskFs[A](mode: String)(use: (FriendService, GroupSendStubClient) => A): A =
    val prevRoot = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "group-ask-fs-")
    try
      PathUtil.setDataRoot(tmp)
      val stub = GroupSendStubClient()
      stub.login()
      val fs = new FriendService(
        IO.pure(Some(stub.client)),
        AgentMessagingConfig(mode = mode),
        guard = new FriendMessagingGuard()
      )
      use(fs, stub)
    finally
      PathUtil.setDataRoot(prevRoot)
      os.remove.all(tmp)

  test("GBP-SCN-020h：sendGroupAskCard 走 kind=ask + senderBot + clientMsgId=ask-…；off 档/超长直拒零上游") {
    val card = """{"requestId":"req-1","questions":[{"id":"q1","question":"选哪个？","options":["甲"],"multiple":false}]}"""
    val identity = SenderBotIdentity("bot-1", Some("群Bot"))
    withAskFs("auto") { (fs, stub) =>
      val res = fs.sendGroupAskCard("conv-1", card, Some(identity)).unsafeRunSync()
      assertEquals(res, Right(()))
      assertEquals(stub.sends.size, 1)
      val (url, raw) = stub.sends.head
      assert(url.endsWith("/api/groups/conv-1/messages"), s"群发端点不符：$url")
      val body = io.circe.parser.parse(raw).getOrElse(fail(s"上游请求体非 JSON: $raw")).hcursor
      assertEquals(body.downField("kind").as[String].toOption, Some("ask"))
      assertEquals(body.downField("body").as[String].toOption, Some(card))
      assertEquals(body.downField("origin").as[String].toOption, Some("agent"))
      assertEquals(body.downField("senderBot").downField("id").as[String].toOption, Some("bot-1"))
      assertEquals(body.downField("senderBot").downField("name").as[String].toOption, Some("群Bot"))
      val cid = body.downField("clientMsgId").as[String].toOption.getOrElse("")
      assert(cid.startsWith("ask-"), s"clientMsgId 应以 ask- 开头：$cid")

      // 超 4000 字直拒（零上游）
      val huge = "x" * 4001
      val tooLong = fs.sendGroupAskCard("conv-1", huge, Some(identity)).unsafeRunSync()
      assert(tooLong.isLeft && tooLong.left.toOption.get.contains("too long"), s"超长应直拒：$tooLong")
      assertEquals(stub.sends.size, 1)
    }
    withAskFs("off") { (fs, stub) =>
      val res = fs.sendGroupAskCard("conv-1", card, Some(identity)).unsafeRunSync()
      assert(res.isLeft, s"off 档应直拒：$res")
      assert(res.left.toOption.get.toLowerCase.contains("disabled"))
      assertEquals(stub.sends.size, 0)
    }
  }
