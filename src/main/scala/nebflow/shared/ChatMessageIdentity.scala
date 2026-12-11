package nebflow.shared

/**
 * 聊天消息身份 `mid`——聊天检索统一批1（2026-12-12）的**单点配方**。
 *
 * == 它是什么 ==
 * `mid = <ts>:<role>:<fingerprint>`，其中
 *   - `ts`   = 消息在回放面（`<sid>.ui.json`）里的**自身**时间戳（旧行无戳 ⇒ 0）；
 *   - `role` = `user` | `assistant`（recall 库角色词汇；前端 `type==='user'` ⇒ user，
 *     其余消息行 ⇒ assistant——`ai`/`agent`/`ask` 三类同属 assistant 面）；
 *   - `fingerprint` = `fnv1a64Hex(normalizeForFingerprint(text))`，见下。
 *
 * 它替代不了磁盘格式，也不改磁盘格式：`mid` 只在内存/线上流转（索引行 extra →
 * REST 命中 → 定位符 → DOM `data-mid`），`.ui.json` 一个字节都不动。
 *
 * == 为什么是这个配方 ==
 * 批0 修掉的病根是「居无定所的身份」：搜索结果用 80 字压平片段当身份，前后端各自
 * 用不同口径比对，于是「搜得到、跳不到」。此处把身份做成**可从同一真源两侧独立
 * 算出**的量：后端从 `.ui.json` 行算、前端从它渲染的同一条消息对象算——同一份
 * 文本、同一套归一化，算出来必须逐字节相同。
 *
 * 指纹用 FNV-1a 64（而非 SHA-256）的理由：前端在同步路径上要算它（DOM 行打标、
 * 定位符构造），`crypto.subtle` 是异步 API，异步化会把渲染腿全部改写；FNV-1a
 * 是十行纯算术，双端可逐字节复刻，碰撞在「同会话 + 同 ts + 同角色」的复合键上
 * 已无实际风险（指纹只是第三段，不单独承担唯一性）。
 *
 * == 契约纪律（MUST）==
 * 本对象与 `web/js/messageIdentity.js` 必须**逐字节互逆**。任何一侧改口径，另一侧
 * 同批改，并由两侧各一组**相同测试向量**钉住：
 *   - Scala: `src/test/scala/nebflow/shared/ChatMessageIdentitySpec.scala`
 *   - Node:  `tests/message-identity.test.mjs`（向量与 Scala 侧逐字相同）
 *
 * 归一化口径（两侧共同定义，不得各自发挥）：
 *   1. 只保留 Unicode 类别 **L*（字母）** 与 **Nd（十进制数字）** 的码点；
 *   2. 其余码点（空白/标点/markdown 符号/emoji/符号类）全部丢弃；
 *   3. 结果整体做 full case mapping 小写（JS `toLowerCase()` / Java
 *      `Locale.ROOT`），**先过滤**再小写，顺序不可换。
 * 这样 `**粗体**`、`` `代码` ``、列表符号、换行、缩进在指纹面前等价于其正文，
 * 而「换行被压平」这类改写（批0 的实测根因）不再影响身份。
 */
object ChatMessageIdentity:

  /** 合法角色词汇（与 recall 库 `messages.role` 同词汇）。 */
  val Roles: Set[String] = Set("user", "assistant")

  /** 身份串长度上界（ts:role:fingerprint 的粗上界，供定位符校验用）。 */
  val MaxLength = 96

  private val FnvOffsetBasis = 0xcbf29ce484222325L
  private val FnvPrime = 0x100000001b3L

  /**
   * 指纹前归一化：只留字母与十进制数字，再整体小写。
   * 逐字节协议见类注（两侧同向量测试钉住）。
   */
  def normalizeForFingerprint(text: String): String =
    val sb = new StringBuilder(if text == null then 0 else text.length)
    val s = if text == null then "" else text
    var i = 0
    while i < s.length do
      val cp = s.codePointAt(i)
      if Character.isLetter(cp) || Character.getType(cp) == Character.DECIMAL_DIGIT_NUMBER then
        sb.appendAll(Character.toChars(cp))
      i += Character.charCount(cp)
    sb.toString.toLowerCase(java.util.Locale.ROOT)

  /** FNV-1a 64（UTF-8 字节流），输出 16 位小写十六进制（zero-padded）。 */
  def fnv1a64Hex(normalized: String): String =
    var h = FnvOffsetBasis
    val bytes = normalized.getBytes(java.nio.charset.StandardCharsets.UTF_8)
    var i = 0
    while i < bytes.length do
      h = (h ^ (bytes(i) & 0xffL)) * FnvPrime
      i += 1
    f"$h%016x"

  /** 正文指纹（`normalizeForFingerprint` + FNV-1a 64 的十六进制）。 */
  def fingerprint(text: String): String = fnv1a64Hex(normalizeForFingerprint(text))

  /**
   * 构造 `mid`。`role` 不在 [[Roles]] 内时按 `assistant` 收口（向后兼容的宽进：
   * 索引里可能残留 `ai`/`agent` 等旧词汇，它们同属 assistant 面）。
   */
  def mid(ts: Long, role: String, text: String): String =
    val r = if Roles.contains(role) then role else "assistant"
    s"${math.max(0L, ts)}:$r:${fingerprint(text)}"

  /** 拆解 `mid`；形状/角色不合法 ⇒ None（调用方据此回落到旧定位腿）。 */
  def split(mid: String): Option[(Long, String, String)] =
    if mid == null || mid.isEmpty || mid.length > MaxLength then None
    else
      val parts = mid.split(":", -1)
      if parts.length != 3 then None
      else
        val (tsPart, role, fp) = (parts(0), parts(1), parts(2))
        if !Roles.contains(role) || fp.isEmpty || fp.length > 32 then None
        else tsPart.toLongOption.filter(_ >= 0L).map(ts => (ts, role, fp))

  /** 是否为合法 `mid` 形状（供定位符/定位帧入参校验）。 */
  def isMid(mid: String): Boolean = split(mid).isDefined

  /**
   * 回放面消息行 → `(ts, role, text)`；**不可承载 `mid` 的行 ⇒ None**。
   *
   * 单点桥（后端唯一）：索引行、定位腿、`data-mid` 打标必须用同一份取值口径，
   * 否则两侧指纹必然不等。承载面刻意只有 `user` / `ai` / `agent` 三类——它们正是
   * 检索 `kinds=message` 能命中的消息行；`tool`/`ask`/`askUser`/`system` 等行的
   * 正文在两侧投影不同（label/summary/question 拼接），强行纳入只会制造幽灵
   * fingerprint，故走旧 `textPrefix` 兼容腿。
   *
   * `text` 取**原始正文单字段**（不含 attachments 名、不含 thinking）——前端
   * `messageIdentity.js#midOfMessage` 读的也是 `m.text` 单字段，逐字节对齐。
   */
  def partsOf(m: UiMessage): Option[(Long, String, String)] = m match
    case u: UiMessage.User => Some((u.timestamp, "user", u.text))
    case a: UiMessage.Ai => Some((a.timestamp, "assistant", a.text))
    case ag: UiMessage.Agent => Some((ag.timestamp, "assistant", ag.text))
    case _ => None

  /** 回放面消息行 → `mid`（不可承载 ⇒ None）。 */
  def midOf(m: UiMessage): Option[String] = partsOf(m).map((ts, r, t) => mid(ts, r, t))
end ChatMessageIdentity
