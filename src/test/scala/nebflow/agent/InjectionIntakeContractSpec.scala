package nebflow.agent

import io.circe.Json
import io.circe.parser.decode
import io.circe.syntax.*
import munit.FunSuite
import nebflow.actor.{AgentCommand, InjectionAttribution}
import nebflow.core.mail.InputPayload
import nebflow.shared.{Message, UiMessage}

import scala.io.Source

/**
 * mailbadge 批（2026-09-13，作者裁定「必须显示 MAIL」⇒ 选项 C）：
 * **收件判别字段两侧同源**契约门（与 `InjectionSourceContractSpec` 同族）。
 *
 * 契约：`Mail(address="project:<name>")` 的收件气泡标签显示 `Mail`，而
 * `source` 恒为 `"task"`（桥的消费计数口径——`ProjectActor.DispatcherInjectedSources`
 * / `:622` 计数单点 / `idleSince` 30 min 空闲窗**逐行不动**，改 `source` 会静默
 * 打坏 D5）。判别走**新增可选字段** `intake`：
 *
 *   置位侧  `MailTool#mailAttribution(…, intake = Some(IntakeMail))`（**仅腿①**）
 *     ↓ `ProjectActor.TriggerDispatcher(attribution)` → `UserInput(intake = …)`
 *   帧字段  `AgentActor#emitInjectedUserEvent` 的 `deepMerge`（与 senderTeam/delivery 同款）
 *   落盘    `UiMessage.User.intake` 编码器/解码器（历史恢复面）
 *   消费侧  `web/js/chat/injectedRows.js#injectedSourceLabel`（`intake || source` 优先 + 回落表）
 *           （2026-09-28 FE 组件化批次三拆分：该族原在 `web/js/chat.js`，拆出后 chat.js 只留
 *           转发 export；本 spec 随迁到真实实现落点，先例 1c4cbb0）
 *           `main.js#onMessage('user')` / `persistence.js` 两条 restore 路径读该字段
 *
 * 本 spec 是纯文本契约门 + 一处**编解码行为断言**（不起服务、不读运行时状态）：
 * 任一侧漂移（字段改名 / 置位点越界到腿②③ / 消费侧漏读 / `source` 被动过）
 * ⇒ 此处红。批量行为门（正例 + 负控 + 变异验红）= `tests/injected-intake-label.mjs`。
 */
class InjectionIntakeContractSpec extends FunSuite:

  private val repoRoot = os.pwd

  private def read(rel: String): String =
    val p = repoRoot / os.RelPath(rel).segments
    assert(os.exists(p), s"源码不存在：$p（本 spec 必须在仓根运行）")
    val src = Source.fromFile(p.toIO, "UTF-8")
    try src.mkString
    finally src.close()

  private lazy val mailTool: String = read("src/main/scala/nebflow/core/tools/MailTool.scala")
  private lazy val projectActor: String = read("src/main/scala/nebflow/core/project/ProjectActor.scala")
  private lazy val agentActor: String = read("src/main/scala/nebflow/agent/AgentActor.scala")

  /**
   * 注入帧组装单点（外部注入统一通道批 2026-11-05）：`intake` / `header` /
   *  `fileChanges` 等可选帧键的 deepMerge 面从 `AgentActor#emitInjectedUserEvent`
   *  **整体迁入**本件（`InjectionChannel.frame`）。判据不变（同一批名字、缺席即不落键），
   *  只是 pin 跟着单点走——先例 = 2026-09-28 FE 拆分时 pin 随迁注入行族。
   */
  private lazy val injectionChannel: String = read("src/main/scala/nebflow/core/InjectionChannel.scala")
  private lazy val sharedProtocol: String = read("src/main/scala/nebflow/shared/protocol.scala")
  // 2026-09-28 FE 组件化批次三拆分：注入行族（含 injectedSourceLabel）迁到
  // js/chat/injectedRows.js，chat.js 只留转发 export；消费侧 pin 随迁（先例 1c4cbb0）。
  private lazy val injectedRowsJs: String = read("src/main/resources/web/js/chat/injectedRows.js")
  private lazy val mainJs: String = read("src/main/resources/web/js/main.js")
  private lazy val persistenceJs: String = read("src/main/resources/web/js/persistence.js")

  private val WireField = "intake"

  test("① 定名 pin：收件通道取值域 = {mail}，且 ∈ 后端自定名 source 词表（前端登记面因而覆盖它）"):
    assertEquals(
      InjectionAttribution.IntakeMarkers,
      Set("mail"),
      "IntakeMarkers 变更 ⇒ 同步检查 web/js/chat.js#INJECTED_SOURCE_LABELS 并更新本 pin"
    )
    assertEquals(InjectionAttribution.IntakeMail, "mail", "IntakeMail 定名 = 'mail'")
    assert(
      InjectionAttribution.BackendNamedSources.contains(InjectionAttribution.IntakeMail),
      s"IntakeMail='${InjectionAttribution.IntakeMail}' 必须在 BackendNamedSources 内" +
        "（intake 经同一张 INJECTED_SOURCE_LABELS 解析 ⇒ 必须被既有登记门覆盖）"
    )

  /** 字面子串出现次数（不当作正则——调用形态含括号/点号）。 */
  private def countLiteral(hay: String, needle: String): Int =
    if needle.isEmpty then 0 else hay.sliding(needle.length).count(_ == needle)

  test("② 置位侧不变量：intake 在 MailTool 面零置位点（腿① project-trigger 拆除；node 腿随 #5195 节点引擎退役 ⇒ mailAttribution 零调用点）"):
    // mailmodel batch (2026-09-25): the `type` key is retired => mailAttribution's
    // first argument changed from `mailType` to eventType; leg 1 was pinned to "info".
    //
    // 🔴 #5195（4b429a8a9 / c473725e2）节点引擎 / 分发器整面退役：腿①（routeToProject →
    //    分发器收件面）与腿②（→node 面）均已拆除 ⇒ mailAttribution 在 MailTool 面**零调用点**
    //    （定义本身保留 `intake: Option[String] = None` 默认参数 = 存量历史行渲染 + 透传面
    //    契约不变，见 ③④⑤）。置位面因此比「裸构造 ≥1」更收紧：任何位置出现 IntakeMail
    //    置位都算越界扩面；新增调用点必须沿用裸构造（默认 intake=None）并在评审中更新本 pin。
    val leg1Call = "mailAttribution(\"info\", ctx, Some(InjectionAttribution.IntakeMail))"
    val intakeSet = "Some(InjectionAttribution.IntakeMail)"
    assertEquals(
      countLiteral(mailTool, leg1Call),
      0,
      s"`$leg1Call` 必须**零处**（腿① 随 project-trigger 拆除退役）——intake 置位面已收口，" +
        "任何 IntakeMail 重载回潮 = 越界扩面"
    )
    assertEquals(
      countLiteral(mailTool, intakeSet),
      0,
      s"`$intakeSet` 在 MailTool 面必须**零处**——intake 置位面已收口（腿① 拆除 + #5195 node 腿退役）"
    )
    assertEquals(
      countLiteral(mailTool, "mailAttribution("),
      1,
      "mailAttribution 只应剩定义本身（#5195 后零调用点）——新腿调用必须保持裸构造/默认 intake=None，" +
        "并在评审中更新本 pin"
    )
    assert(
      // 2026-09-30 (mailmodel batch): the first parameter is renamed mailType -> eventType
      // (the `type` key retired). The pin keeps the file's own 4-space continuation style
      // (PR-side form; byte-level scalafmt re-flow is out of this batch's face).
      mailTool.contains(
        "private def mailAttribution(\n    eventType: String,\n    ctx: ToolContext,\n    intake: Option[String] = None\n  )"
      ),
      "mailAttribution 必须保留 `intake: Option[String] = None` 默认参数（默认 None ⇒ 未置位腿零行为变化）"
    )
    // 腿③（sendMail → ImmediateInput，source='mail'）不得被本批碰：仍无 intake 键。
    val sendMailBody = mailTool.substring(
      mailTool.indexOf("private def sendMail("),
      mailTool.indexOf("end sendMail")
    )
    assert(
      !sendMailBody.contains("intake"),
      "腿③ sendMail 被塞入 intake —— 非 project 面呈现零漂移（作者验收反向第 3 例：仍 Mail）"
    )

  test("③ 透传侧：intake 随 UserInput → InputPayload（磁盘邮箱）透传，且与 `source` 语义分离（D-5 词表未改名）"):
    // #5195（4b429a8a9 / c473725e2）：ProjectActor 的分发器注入/透传腿随节点引擎整面退役，
    // 透传面改钉**仍存活**的那条链：AgentCommand.UserInput → InputPayload（磁盘邮箱载荷）
    // → UiMessage/InjectionChannel（④）。intake 是纯呈现判别字段，source 语义不变。
    assert(
      !projectActor.contains("intake = attribution.flatMap(_.intake)"),
      "ProjectActor 的分发器注入腿已随 #5195 退役 —— 不得回潮"
    )
    assert(
      projectActor.contains("""val SourceTask: String = "task""""),
      "SourceTask 取值被改动 —— source 语义必须保持（D-5：值不改名）"
    )
    assert(
      projectActor.contains("""val SourceDispatch: String = "dispatch""""),
      "SourceDispatch 取值被改动 —— source 语义必须保持（D-5：值不改名）"
    )
    assert(
      agentActor.contains("intake = ui.intake"),
      "AgentActor 注入帧发射点未把 UserInput.intake 同源转发（含 safety/handoff 调用点）"
    )
    // 行为断言：intake 经磁盘邮箱载荷往返保留；source 逐字不动（D-5）。
    val ui = AgentCommand.UserInput(text = "t", source = Some("task"), intake = Some("mail"))
    val payload = InputPayload.ofUser(ui)
    val encoded = payload.asJson
    assertEquals(
      encoded.hcursor.downField(WireField).as[String],
      Right("mail"),
      "InputPayload 编码漏 intake —— 磁盘邮箱重放面会丢该字段"
    )
    assertEquals(
      encoded.hcursor.downField("source").as[String],
      Right("task"),
      "source 语义必须保持不变（D-5：值不改名）"
    )
    val decoded = decode[InputPayload](encoded.noSpaces)
    assertEquals(decoded.map(_.intake), Right(Some("mail")), "InputPayload 解码丢 intake")
    assertEquals(decoded.map(_.source), Right(Some("task")), "InputPayload 解码改动了 source")
    val replayed = for
      p <- decoded.toOption
      cmd <- InputPayload.toCommand(p)
      u <- cmd match
        case u: AgentCommand.UserInput => Some(u)
        case _ => None
    yield u
    assertEquals(replayed.map(_.intake), Some(Some("mail")), "toCommand 重放 UserInput 时 intake 丢失")
    assertEquals(replayed.map(_.source), Some(Some("task")), "toCommand 重放 UserInput 时 source 漂移")
    // 负控：缺席即不落键（旧载荷字节形态逐字不变）。
    val plain = InputPayload.ofUser(AgentCommand.UserInput(text = "t", source = Some("task"))).asJson
    assert(
      plain.hcursor.downField(WireField).failed,
      "intake 缺席时不得落键（旧载荷字节形态与旧读法必须逐字不变）"
    )

  test("④ 帧字段 / 落盘字段同源：发射点 deepMerge + 编码器 + 解码器 + 前端两侧读取面"):
    assert(
      injectionChannel.contains("""deepMerge(Json.obj("intake" -> i.asJson))"""),
      "InjectionChannel.frame 缺 intake 的 deepMerge 帧字段（与 senderTeam/delivery 同款）——" +
        "该 deepMerge 面已随外部注入统一通道批从 AgentActor#emitInjectedUserEvent 整体迁入本件"
    )
    assert(
      !agentActor.contains("""deepMerge(Json.obj("intake" -> i.asJson))"""),
      "AgentActor 又出现第二份 intake 帧 deepMerge —— 帧组装必须单点（InjectionChannel.frame）"
    )
    assert(
      sharedProtocol.contains("""deepMerge(Json.obj("intake" -> i.asJson))"""),
      "UiMessage.User 编码器未落盘 intake —— 历史恢复面拿不到该字段？"
    )
    assert(
      sharedProtocol.contains("""cursor.downField("intake").as[Option[String]]"""),
      "UiMessage 解码器未读 intake —— 落盘行读不回？"
    )
    // 消费侧同源（live 帧 + 两条历史恢复路径）。
    assert(mainJs.contains(s"msg.$WireField"), s"main.js 注入帧消费点未读 msg.$WireField")
    assert(persistenceJs.contains(s"m.$WireField"), s"persistence.js 注入行恢复路径未读 m.$WireField")
    assertEquals(
      s"m.$WireField".r.findAllMatchIn(persistenceJs).length >= 2,
      true,
      "persistence.js 两条 restore 路径（restoreFromStorage / batch restore）都必须读 m.intake"
    )
    assert(
      injectedRowsJs.contains("const key = intake || source;"),
      "js/chat/injectedRows.js#injectedSourceLabel 缺 intake 优先判据（`intake || source`）—— 呈现侧未接该字段"
    )
    assert(
      injectedRowsJs.contains("INJECTED_SOURCE_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1)"),
      "js/chat/injectedRows.js 标签解析表达式被改写 —— 缺席回落路径必须逐字保持（回落表语义不改）"
    )

  test("⑤ 编解码行为：置位 ⇒ 落 `intake:mail`；缺席 ⇒ 不落键且解码回落 None（向后兼容 / 负控）"):
    val withIntake: UiMessage = UiMessage.User("t", injected = true, source = Some("task"), intake = Some("mail"))
    val encoded = withIntake.asJson
    assertEquals(
      encoded.hcursor.downField(WireField).as[String],
      Right("mail"),
      "置位侧落盘缺 intake 键"
    )
    assertEquals(
      decode[UiMessage](encoded.noSpaces),
      Right(withIntake),
      "intake 编码/解码不成对（历史恢复面会丢字段）"
    )
    val withoutIntake: UiMessage = UiMessage.User("t", injected = true, source = Some("task"))
    val oldRow = withoutIntake.asJson
    assert(
      oldRow.hcursor.downField(WireField).failed,
      "intake 缺席时不得落键（旧 .ui.json 行的字节形态与旧读法必须逐字不变）"
    )
    assertEquals(
      decode[UiMessage](oldRow.noSpaces),
      Right(withoutIntake),
      "旧行（无 intake 键）必须解码为 None ⇒ 前端走回落路径（负控）"
    )
    // 旧历史行（真实 .ui.json 形态：无 intake 键）解码不失败。
    val legacyRow =
      """{"type":"user","text":"x","injected":true,"source":"task","sender":"Nebula","eventType":"info"}"""
    decode[UiMessage](legacyRow) match
      case Right(u: UiMessage.User) =>
        assertEquals(u.intake, None, "旧行默认必须为 None（回落）")
        assertEquals(u.source, Some("task"), "旧行 source 语义不变")
      case other => fail(s"旧 .ui.json 注入行解码失败：$other")

  test("⑥ 字段中文档面：intake 不得进入任何会计/去重判据（只做呈现判别）"):
    // 计数/生命周期面不得出现 intake（禁动面在代码上可 grep 验证）。
    val accountingFaces = List(
      "src/main/scala/nebflow/core/project/ProjectActor.scala" -> projectActor,
      // 严格DAG第④步裁定(2026-09-26):源文件下移,测试路径钉串随迁(先例 1c4cbb0)
      "src/main/scala/nebflow/core/SessionStore.scala" -> read("src/main/scala/nebflow/core/SessionStore.scala"),
      "src/main/scala/nebflow/core/flow/MailQueueStore.scala" ->
        read("src/main/scala/nebflow/core/flow/MailQueueStore.scala")
    )
    accountingFaces.foreach { case (path, src) =>
      val offenders = src.linesIterator.zipWithIndex
        .filter { case (l, _) =>
          l.contains(WireField) && (l.contains("DispatcherInjectedSources") || l.contains("pendingInjected"))
        }
        .map { case (l, i) => s"$path:${i + 1}: ${l.trim}" }
        .toList
      assert(offenders.isEmpty, s"intake 混入会计/生命周期判据（必须只做呈现判别）：\n${offenders.mkString("\n")}")
    }
    // Message（转录）层不得携带 intake —— 它不参与会计，转录侧零改动。
    val msgFields = classOf[Message].getDeclaredFields.map(_.getName).toSet
    assert(!msgFields.contains(WireField), "Message（转录层）被塞入 intake —— 会计面污染，本批禁")
    val uiFields = classOf[UiMessage.User].getDeclaredFields.map(_.getName).toSet
    assert(uiFields.contains(WireField), "UiMessage.User 缺 intake 字段（落盘面未接）")

end InjectionIntakeContractSpec
