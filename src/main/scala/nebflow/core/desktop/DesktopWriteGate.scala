package nebflow.core.desktop

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}

import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter

import scala.util.matching.Regex

/* ═══════════════════════════════════════════════════════════════════════════
 * cu-align-1（2026-12-14）· CU 写类动词门（zcode 对齐精简版：纯策略 + 单实例租约）
 *
 * 真源：设计稿 cu-zcode-align-singleton-watch__20261214_013300（作者裁定 R0-1
 * 「删配置全删、与 zcode 对齐」+ R1「编辑放行不豁免写类」+ R4「CU-BUSY 不带
 * 持锁方标识」）。前身 cu-write-gate（2026-12-02）的六层机制——全局开关
 * （desktop.write.enabled 默认关）、每会话上限 3、连败 2 次停 10 分钟熔断、
 * 确认卡专属 300s 超时、全局/会话急停、CU 专属全部放行——整体退役；
 * 管理面（DesktopWriteAdminRoutes）同批删除。配置键读到即忽略。
 *
 * 新判定顺序（设计稿 §2 图）：身份 → 静态禁区（宿主/管理面/凭据形状）→
 * CU 租约（他会话活跃持有 ⇒ CU-BUSY，先于出卡）→ 只读禁区探针（目标存在性/
 * 解析后标题复跑宿主名单/密码框 IsPassword）→ 全局权限档位（盾牌「全部放行」
 * safetyAutoAll ⇒ Allow(ALLOW-ALL)；确认编辑/编辑放行 ⇒ Ask——R1：编辑放行
 * 不豁免写类）。执行仍 UIA 语义优先 SendInput 兜底；JSONL 审计照记。
 *
 * 红线不退：宿主永拒（DesktopPolicy.isHostName 同名单）、凭据红线（键入内容
 * 永不落账/上卡，凭据形状整类拒绝）、插件分域授权（computer-use 挂载才授能）。
 * 写类无会话放行、无「总是允许」：卡面只有 允许/拒绝 两键（前端口径不变）。
 * ═══════════════════════════════════════════════════════════════════════════ */
object DesktopWriteGate:

  /**
   * 写类动词名单：4 写动词 + 1 前置动词（focus）+ desktop_record（写类同门：
   * 租约+确认卡+审计）。单点，测试与注册表共用。
   */
  val Verbs: Vector[String] =
    Vector("desktop_click", "desktop_type", "desktop_key", "desktop_scroll", "desktop_focus", "desktop_record")

  def isWriteVerb(name: String): Boolean = Verbs.contains(name)

  /**
   * 目标自由动词：不指名 app/window 的写类动词——key 走当前焦点，desktop_record
   * 全屏录制无目标窗。staticCheck 免目标形状校验；卡前判定跳过目标窗口探针。
   */
  val TargetFreeVerbs: Vector[String] = Vector("desktop_key", "desktop_record")

  // ── 判定码（审计与回执单点）─────────────────────────────────────────────
  val CodeCallerDenied: String = "PERMISSION"
  val CodeHost: String = DesktopPolicy.HostProtectedCode
  val CodeForbidden: String = "FORBIDDEN-TARGET"
  val CodeInvalidParam: String = "INVALID-PARAM"
  val CodeTargetMissing: String = "TARGET-NOT-FOUND"
  val CodeBusy: String = DesktopWriteLease.CodeBusy
  val CodeTimeout: String = "TIMEOUT"
  val CodeDenied: String = "DENIED"
  val CodeOk: String = "OK"
  val CodeFailed: String = "EXEC-FAILED"
  val CodePassword: String = "PASSWORD-FIELD"
  val CodeAllowAll: String = "ALLOW-ALL"

  /** B2 两层注入（协议批 #5320/#5767）：无聊天面会话（1/2 级）调交互性引擎动词——BotAuth 结构闸拒。 */
  val CodeLayerRefused: String = "LAYER-REFUSED"

  // ── 禁区清单（不变）────────────────────────────────────────────────────
  /** 系统管理面：进程/应用名**精确等值**（大小写不敏感）——不用子串，防误伤 ControlCenter 类普通应用。 */
  val AdminFaceNames: Vector[String] = Vector("systemsettings", "control", "taskmgr", "regedit", "mmc")

  def isAdminFace(app: String): Boolean =
    val t = app.trim
    t.nonEmpty && AdminFaceNames.exists(_.equalsIgnoreCase(t))

  /** `secret:` 引擎侧解析引用（值不进模型/卡/账）。 */
  def isSecretRef(text: String): Boolean =
    text.trim.toLowerCase.startsWith("secret:")

  /** 凭据形状（fail-closed）：显式标记类 + PEM 私钥头 + Bearer 独立词元。值本体永不出现在任何面。 */
  private val CredentialShapes: List[Regex] = List(
    """(?i)(password|passwd|pwd)\s*[:=]""".r,
    """(?i)(api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|client[-_]?secret|secret)\s*[:=]""".r,
    """(?i)\bbearer\b""".r,
    """-----BEGIN [A-Z ]*PRIVATE KEY-----""".r
  )

  def credentialShape(text: String): Boolean =
    CredentialShapes.exists(_.findFirstIn(text).isDefined)

  private def str(input: JsonObject, key: String): Option[String] =
    input(key).flatMap(_.asString).map(_.trim).filter(_.nonEmpty)

  // ── 静态预检（卡之前；无 IO、无探针，可全量单测）────────────────────────
  sealed trait StaticDecision

  object StaticDecision:
    /** 直接拒绝（不弹卡）。code ∈ 判定码；message 面向模型的回执。 */
    final case class Deny(code: String, message: String) extends StaticDecision

    /** 静态面全过 → CU 租约 → 运行时禁区探针（密码框 IsPassword，只读）→ 探针干净才出卡。 */
    case object NeedRuntimeProbe extends StaticDecision

  end StaticDecision

  /**
   * 静态预检。顺序 = 身份 → 宿主（app 与 window 都查，子串、大小写不敏感，
   * 宁拒不放——与观测面同款 fail-closed）→ 系统管理面（精确名）→ 参数形状 → 凭据形状。
   * （cu-align-1：全局开关层退役——写类跟随档位，不再有独立开关。）
   */
  def staticCheck(callerOk: Boolean, verb: String, input: JsonObject): StaticDecision =
    if !callerOk then
      StaticDecision.Deny(
        CodeCallerDenied,
        s"$verb: permission denied — desktop write verbs are exclusive to the Nebula root and delegate sessions."
      )
    else
      val app = str(input, "app")
      val window = str(input, "window")
      val hostHit = app.find(DesktopPolicy.isHostName).orElse(window.find(DesktopPolicy.isHostName))
      hostHit match
        case Some(name) =>
          StaticDecision.Deny(
            CodeHost,
            s"${DesktopPolicy.HostProtectedCode}: write target `$name` is a host target (Stand/engine/sbt/java) — refused before any confirmation card or system call. Not retried."
          )
        case None =>
          app.filter(isAdminFace) match
            case Some(a) =>
              StaticDecision.Deny(
                CodeForbidden,
                s"FORBIDDEN-TARGET: `$a` is a system administration surface (admin face) — write verbs are refused before any card."
              )
            case None =>
              // 目标形状：目标自由动词（key / desktop_record）免目标；其余必须指名 app 或 window。
              val needsTarget = !TargetFreeVerbs.contains(verb)
              val appValid = app.forall(DesktopPolicy.validAppName(_).isDefined)
              if needsTarget && app.isEmpty && window.isEmpty then
                StaticDecision.Deny(
                  CodeInvalidParam,
                  s"$verb: needs a target — give `app` (process name) and/or `window` (title)."
                )
              else if !appValid then
                StaticDecision.Deny(
                  CodeInvalidParam,
                  s"$verb: `app` must be a plain name (letters, digits, space . + _ -, 1-80 chars)"
                )
              else
                // 凭据形状（type 的 text / key 的 keys）：secret: 引用放行（引擎侧解析），
                // 其余命中形状整类拒绝（值本体不上卡不落账）。
                val payload = verb match
                  case "desktop_type" => str(input, "text")
                  case "desktop_key" => str(input, "keys")
                  case _ => None
                payload.filterNot(isSecretRef).find(credentialShape) match
                  case Some(_) =>
                    StaticDecision.Deny(
                      CodeForbidden,
                      s"FORBIDDEN-TARGET: $verb payload matches a credential shape (password/token/key) — refused, never entered. Pass a `secret:` reference instead (resolved engine-side, value never enters the model)."
                    )
                  case None => StaticDecision.NeedRuntimeProbe

  end staticCheck

  /** 运行时禁区探针命中（密码框 IsPassword 等；只读探针产出）。 */
  final case class ForbiddenHit(code: String, detail: String)

  /** 运行时禁区判定（纯）：探针命中 ⇒ 拒绝（code+message）；干净 ⇒ None（出卡）。 */
  def runtimeCheck(hit: Option[ForbiddenHit]): Option[(String, String)] =
    hit.map { h =>
      (CodeForbidden, s"FORBIDDEN-TARGET: ${h.detail} — refused before any card (probe was read-only).")
    }

  // ══════════ 卡前总判定（AgentSessionExecution 与单测共用单点）══════════

  enum PreCardOutcome:
    case Allow(code: String)
    case Ask
    case Deny(code: String, message: String)

  /**
   * CU 写类卡前总判定（cu-align-1 §2 判定流）：
   * 静态禁区 → CU 租约（他会话活跃持有 ⇒ CU-BUSY，先于卡——不出「批了也执行不了」
   * 的卡）→ 只读禁区探针 → 档位（盾牌全局「全部放行」safetyAutoAll ⇒ Allow；
   * 确认编辑/编辑放行 ⇒ Ask——R1：编辑放行不豁免写类）。
   */
  def preCardDecision(
    callerOk: Boolean,
    verb: String,
    input: JsonObject,
    sessionId: String,
    safetyAutoAll: Boolean = false
  ): IO[PreCardOutcome] =
    staticCheck(callerOk, verb, input) match
      case StaticDecision.Deny(code, message) =>
        IO.pure(PreCardOutcome.Deny(code, message))
      case StaticDecision.NeedRuntimeProbe =>
        DesktopWriteLease.blockedCode(sessionId) match
          case Some((code, message)) =>
            IO.pure(PreCardOutcome.Deny(code, message))
          case None =>
            def passOrAsk: PreCardOutcome =
              if safetyAutoAll then PreCardOutcome.Allow(CodeAllowAll)
              else PreCardOutcome.Ask

            if TargetFreeVerbs.contains(verb) then IO.pure(passOrAsk)
            else
              val spec = DesktopWrite.TargetSpec.fromInput(verb, input)
              DesktopWrite.executor.probeForbidden(spec).map {
                case None =>
                  PreCardOutcome.Deny(
                    CodeTargetMissing,
                    "目标窗口不存在（app/window 无法解析到可见窗口）——已落账。请核对目标后重试。"
                  )
                case Some((info, _)) if DesktopPolicy.isHostName(info.title) =>
                  PreCardOutcome.Deny(
                    DesktopPolicy.HostProtectedCode,
                    s"${DesktopPolicy.HostProtectedCode} — 解析后的窗口标题命中宿主名单（fail-closed），卡之前直接拒绝。"
                  )
                case Some((_, hit)) =>
                  runtimeCheck(hit) match
                    case Some((code, message)) => PreCardOutcome.Deny(code, message)
                    case None => passOrAsk
              }

  end preCardDecision

  // ══════════ 卡面派生（permissionCardDetail 的写类投影；全部纯函数）══════════

  /** 动词人话名（卡横幅/问句用）。 */
  def humanVerb(verb: String): String = verb match
    case "desktop_click" => "桌面点击"
    case "desktop_type" => "桌面键入"
    case "desktop_key" => "桌面按键"
    case "desktop_scroll" => "桌面滚动"
    case "desktop_focus" => "窗口聚焦"
    case "desktop_record" => "桌面录制"
    case other => other

  /** 卡首横幅标签（dangerLevel 2 ⇒ 「危险操作：桌面键入（desktop_type）」）。 */
  def levelLabel(verb: String): String = s"${humanVerb(verb)}（$verb）"

  private def show(s: String): String = s"\"$s\""

  /**
   * 动作摘要（卡面正文块）：参数经凭据遮蔽——键入/按键内容只给字符数与形状标记，
   * 值本体永不上卡（红线：内容不上卡、不落账）。secret: 引用如实标注为引用。
   */
  def actionSummary(verb: String, input: JsonObject): String =
    val app = str(input, "app")
    val window = str(input, "window")
    val lines = List.newBuilder[String]
    lines += verb
    app.foreach(a => lines += s"  app     = ${show(a)}")
    window.foreach(w => lines += s"  window  = ${show(w)}")
    verb match
      case "desktop_click" =>
        val coord =
          for
            x <- input("x").flatMap(_.asNumber).map(_.toInt)
            y <- input("y").flatMap(_.asNumber).map(_.toInt)
          yield s"  target  = 坐标 ($x, $y)"
        val ctl = str(input, "control").map(c => s"  target  = 控件 ${show(c)}")
        (coord orElse ctl).foreach(lines += _)
        val btn = str(input, "button").getOrElse("left")
        lines += s"  button  = $btn"
      case "desktop_type" =>
        str(input, "text") match
          case Some(t) if isSecretRef(t) => lines += "  text    = secret 引用（引擎侧解析，值不上卡）"
          case Some(t) => lines += s"  chars   = （${t.length} 字符 · 摘要脱敏）"
          case None => lines += "  chars   = （参数缺失）"
      case "desktop_key" =>
        str(input, "keys") match
          case Some(k) => lines += s"  keys    = （${k.length} 字符 · 序列脱敏）"
          case None => lines += "  keys    = （参数缺失）"
      case "desktop_scroll" =>
        val dir = str(input, "direction").getOrElse("down")
        val amount = input("amount").flatMap(_.asNumber).map(_.toInt).getOrElse(3)
        lines += s"  scroll  = $dir × $amount 格"
      case _ => ()
    if verb != "desktop_focus" then lines += "  focus   = 窗口内当前焦点控件"
    lines += "  audit   = events/desktop-write.jsonl"
    lines.result().mkString("\n")

  end actionSummary

  /** permDetail.write 扩展字段（cu-align-1：计数/上限/超时随熔断退役，仅留 scope 标注）。 */
  def cardExtra(sessionId: String): JsonObject = JsonObject(
    "scopeMode" -> "single-action".asJson
  )

  // ══════════ 审计行（JSONL 单行；内容永不落账）══════════

  /** 审计时间戳（ISO-8601 带时区）。 */
  def nowStamp: String =
    OffsetDateTime.now().format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)

  /**
   * 单行审计（events/desktop-write.jsonl）。字段 = 时间戳/会话与代理身份/动词/
   * 目标 app+窗口标题/坐标或键入字符数（内容永不落账，凭据形状标记）/执行级
   * （uia|sendinput|none）/结果/耗时 ms。（cu-align-1：熔断计数两字段退役。）
   */
  def auditJson(
    ts: String,
    verb: String,
    session: String,
    agent: String,
    app: String,
    pid: Option[Long],
    window: String,
    target: Json,
    execLevel: String,
    result: String,
    code: String,
    ms: Long
  ): JsonObject =
    JsonObject(
      "ts" -> ts.asJson,
      "verb" -> verb.asJson,
      "session" -> session.asJson,
      "agent" -> agent.asJson,
      "app" -> app.asJson,
      "pid" -> pid.asJson,
      "window" -> window.asJson,
      "target" -> target,
      "execLevel" -> execLevel.asJson,
      "result" -> result.asJson,
      "code" -> code.asJson,
      "ms" -> ms.asJson
    )

  /** 面向 nebflow.audit 的人读行（与 mcpGate auditLine 同族；JSONL 之外的日志面）。 */
  def auditLine(verb: String, session: String, result: String, code: String, ms: Long): String =
    s"event=desktopWrite verb=$verb session=$session result=$result code=$code ms=$ms"

  /**
   * 审计 target 形状（红线：内容永不落账——type/key 只落字符数与形状标记）。
   * deniedBeforeExec 无关形状本身，仅由调用方决定 result/code 字段。
   */
  def auditTarget(verb: String, input: JsonObject): Json =
    def num(key: String): Option[Int] = input(key).flatMap(_.asNumber).flatMap(_.toInt)
    verb match
      case "desktop_type" =>
        val t = str(input, "text").getOrElse("")
        Json.obj(
          "chars" -> t.length.asJson,
          "secretRef" -> isSecretRef(t).asJson,
          "credentialShape" -> (!isSecretRef(t) && credentialShape(t)).asJson
        )
      case "desktop_key" =>
        val k = str(input, "keys").getOrElse("")
        Json.obj("keys" -> k.length.asJson, "credentialShape" -> credentialShape(k).asJson)
      case "desktop_click" =>
        val xy =
          for x <- num("x"); y <- num("y")
          yield Json.obj("x" -> x.asJson, "y" -> y.asJson)
        val ctl = str(input, "control").map(c => Json.obj("control" -> c.asJson))
        val btn = Json.obj("button" -> str(input, "button").getOrElse("left").asJson)
        xy.orElse(ctl).getOrElse(Json.obj()).deepMerge(btn)
      case "desktop_scroll" =>
        Json.obj(
          "direction" -> str(input, "direction").getOrElse("down").asJson,
          "amount" -> num("amount").getOrElse(3).asJson
        )
      case _ => Json.obj()

  end auditTarget

end DesktopWriteGate
