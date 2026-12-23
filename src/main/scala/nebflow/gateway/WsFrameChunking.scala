/* ws-frame-chunking 批（2026-12-23 作者报障「长消息尾接 … [truncated for WebSocket
 * frame size] 占位符」）：应用层分帧协议核心 —— 纯函数 + 有界重组器，零 IO。
 *
 * 根因与裁法（对应报障单【要做】①②）：
 *  - 截断单点 = `WsSessionChatHandlers.compactOversizedMessageJson`（单条 >cap 时把
 *    文本字段掐头加占位符）。cap 是**单帧载入预算**（弱网隧道/单帧爆炸保护），不是
 *    内容上限；此前把两者焊死 ⇒ 长回复/长文在控制台静默缺尾。
 *  - 修法 = 「长负载分片/分帧发送」：帧超触发线时按 WS 文本帧逐片发
 *    `frameChunk`（自定义分片协议；WS continuation frame 无法穿越既有收流管
 *    —— 接收侧按完整 Text 帧分派，应用层分片保持逐帧语义与既有闸门）。
 *    重组 = 逐片字符串拼接，字节恒等（split 在码点边界，见 [[splitForSend]]）。
 *  - 方向覆盖：服务端→浏览器（出向分片，[[chunkFrameJson]]）与浏览器→服务端
 *    （入向重组，[[Reassembler]]）同一协议同一语义。
 *  - 能力闸：握手 query `?caps=frameChunk`（[[capsAdvertised]]）。未申报客户端
 *    （中继/移动/老前端）走既有压缩腿逐字节不变 —— 占位符只对「真正不可恢复」的
 *    旧客户端存在，控制台（同仓同发）修复后永远不会再看到。
 */
package nebflow.gateway

import io.circe.Json
import io.circe.syntax.*

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.{AtomicInteger, AtomicLong}
import scala.jdk.CollectionConverters.*

private[gateway] object WsFrameChunking:

  /** 分片帧型（出向/入向同名同形）。 */
  val FrameType: String = "frameChunk"

  /** 协议版本（预留演进读数；重组器当前不校验）。 */
  val ProtocolVersion: Int = 1

  /** 握手 query 参数值（`?caps=frameChunk`），与 `clientId=` 并列携带。 */
  val CapsParam: String = "frameChunk"

  /**
   * 出向分片触发线（序列化帧 UTF-8 字节数）。1 MiB = 既有单帧载入预算
   * （`MaxHistoryPageFrameBytes`）同量级：低线之下逐字节走原路，越线才分片。
   * 分片后每片仍远低于 PortalTunnelBridge 4 MiB 装配墙（中继若日后申报能力
   * 也装得下）。
   */
  val ChunkTriggerBytes: Int = 1024 * 1024

  /**
   * 单片字符预算。192K 字符 × 最坏 4 字节/字符 = 768 KiB UTF-8 —— 按字符切但按
   * 字节约束，保证任何内容形态下单片都装得进 1 MiB 触发线之下的传输跳。
   */
  val ChunkPartChars: Int = 192 * 1024

  /** 入向重组单组字符上限（≈96 MiB —— 远超 64MB 入帧硬墙，只作失控熔断）。 */
  val MaxGroupChars: Long = 48L * 1024 * 1024

  /** 入向重组单组片数上限（192K/片 ⇒ 48MiB 组 ≈ 256 片封顶）。 */
  val MaxGroupParts: Int = 256

  /** 并发在途组上限（单连接语义：正常只有 1；多组并存按最旧淘汰）。 */
  val MaxGroups: Int = 8

  /** 残组回收：孤片等不到同伴的宽限（重发换新 cid，旧组到点即弃）。 */
  val GroupTtlMs: Long = 120_000L

  /** 单个分片：组 id + 片号（0 基）+ 总片数 + 载体（原帧序列化文本的一片）。 */
  final case class ChunkPart(cid: String, i: Int, n: Int, body: String)

  /** 能力申报解析：`caps` query 值按逗号拆，含 [[CapsParam]] 即申报成立。 */
  def capsAdvertised(raw: Option[String]): Boolean =
    raw.exists(v => v.split(',').exists(_.trim == CapsParam))

  /** 序列化帧的 UTF-8 字节数（触发线度量口径 = 帧大小语义）。 */
  def frameBytes(text: String): Int =
    text.getBytes(java.nio.charset.StandardCharsets.UTF_8).length

  def needsChunking(text: String): Boolean = frameBytes(text) > ChunkTriggerBytes

  /**
   * 把序列化文本按 [[ChunkPartChars]] 切片，拼接恒等于原文（`parts.mkString == text`）。
   * 切点避开 UTF-16 代理对（非 BMP 字符成对随行），单片永不劈开一个码点。
   * 空文本 ⇒ 空向量（调用方不该走到：空帧永不超触发线）。
   */
  def splitForSend(text: String): Vector[String] =
    if text.isEmpty then Vector.empty
    else
      val out = Vector.newBuilder[String]
      val len = text.length
      var start = 0
      while start < len do
        var end = math.min(start + ChunkPartChars, len)
        // 尾边界劈代理对 ⇒ 回退一格（start+1 < end 保证不会退空片）
        if end < len && end - start > 1
          && Character.isHighSurrogate(text.charAt(end - 1))
          && Character.isLowSurrogate(text.charAt(end))
        then end -= 1
        out += text.substring(start, end)
        start = end
      out.result()

  /**
   * 出向分片帧构造。键序钉死 type 在首 —— 客户端/服务端都以
   * `{"type":"frameChunk"` 前缀做零解析快判（[[FrameTextPrefix]]），两侧单一
   * 构造点保证前缀契约。
   */
  def chunkFrameJson(cid: String, i: Int, n: Int, body: String): Json =
    Json.obj(
      "type" -> FrameType.asJson,
      "cx" -> ProtocolVersion.asJson,
      "cid" -> cid.asJson,
      "i" -> i.asJson,
      "n" -> n.asJson,
      "body" -> body.asJson
    )

  /** 分片帧序列化文本的固定前缀（快判契约，与 [[chunkFrameJson]] 键序同源）。 */
  val FrameTextPrefix: String = "{\"type\":\"" + FrameType + "\""

  /** 零解析快判：只看前缀，不付 JSON.parse 代价（入向热路径每帧都要过）。 */
  def isChunkFrameText(text: String): Boolean = text.startsWith(FrameTextPrefix)

  /** 解析一片；键缺/型错/序号越界/组 id 非法 ⇒ None（调用方丢弃）。 */
  def parseChunkJson(j: Json): Option[ChunkPart] =
    val c = j.hcursor
    for
      t <- c.get[String]("type").toOption if t == FrameType
      cid <- c.get[String]("cid").toOption
      i <- c.get[Int]("i").toOption
      n <- c.get[Int]("n").toOption
      body <- c.get[String]("body").toOption
      if i >= 0 && n > 0 && i < n
      if cid.nonEmpty && cid.length <= 128
    yield ChunkPart(cid, i, n, body)

  def parseChunkFrameText(text: String): Option[ChunkPart] =
    io.circe.parser.parse(text).toOption.flatMap(parseChunkJson)

  /**
   * 入向重组器（每连接一个；有界：组数/片数/字符/TTL 四闸）。
   *
   * `ingest` 返回 `Some(完整文本)` 当且仅当该片补齐了所在组 —— 完整文本 =
   * 各片按序拼接 = 原帧序列化文本（字节恒等，见 [[splitForSend]]）；未齐 ⇒ None。
   * 重复片幂等忽略；换 n 重置组（客户端重发换新 cid，正常不会撞）；超限/过期
   * 组整组丢弃（None，调用侧留一行 warn —— 有声降级，不静默造占位符）。
   */
  final class Reassembler(
    maxGroups: Int = MaxGroups,
    maxGroupParts: Int = MaxGroupParts,
    maxGroupChars: Long = MaxGroupChars,
    groupTtlMs: Long = GroupTtlMs
  ):

    private final case class Group(
      n: Int,
      parts: Array[AnyRef],
      filled: AtomicInteger,
      chars: AtomicLong,
      createdAt: Long
    )

    private val groups = new ConcurrentHashMap[String, Group]()

    def ingest(part: ChunkPart): Option[String] =
      sweep()
      if part.n <= 0 || part.n > maxGroupParts then None
      else
        val grp = groups.compute(
          part.cid,
          (_, existing) =>
            if existing == null || existing.n != part.n then
              Group(
                part.n,
                new Array[AnyRef](part.n),
                new AtomicInteger(0),
                new AtomicLong(0),
                System.currentTimeMillis()
              )
            else existing
        )
        // 组数硬顶在插入后立即收口（与客户端重组器同判）：不入队时短暂超顶。
        evictOverflow()
        grp.synchronized {
          if grp.parts(part.i) != null then None // 重复片：幂等忽略
          else
            val joined = grp.chars.addAndGet(part.body.length.toLong)
            if joined > maxGroupChars then
              groups.remove(part.cid)
              None
            else
              grp.parts(part.i) = part.body
              if grp.filled.incrementAndGet() == part.n then
                groups.remove(part.cid)
                val sb = new java.lang.StringBuilder(math.min(joined, Int.MaxValue.toLong).toInt)
                var k = 0
                while k < grp.n do
                  sb.append(grp.parts(k).asInstanceOf[String])
                  k += 1
                Some(sb.toString)
              else None
        }

    /** 诊断读数：在途组数（验收/观察面）。 */
    def pendingGroups: Int = groups.size

    /** TTL 过期回收 + 超量淘汰（最旧优先）；ingest 入口与建组后触发。 */
    private def sweep(): Unit =
      if !groups.isEmpty then
        val now = System.currentTimeMillis()
        groups.entrySet().asScala.foreach { e =>
          if now - e.getValue.createdAt > groupTtlMs then groups.remove(e.getKey)
        }
        evictOverflow()

    /** 组数硬顶：超限逐出最旧（线性扫，组数有界，一次扫便宜）。 */
    private def evictOverflow(): Unit =
      while groups.size() > maxGroups do
        var oldestKey: String = null
        var oldestAt = Long.MaxValue
        groups.entrySet().asScala.foreach { e =>
          val c = e.getValue.createdAt
          if c < oldestAt then
            oldestAt = c
            oldestKey = e.getKey
        }
        if oldestKey == null then () // 并发竞态兜底：扫空即停
        else groups.remove(oldestKey)
  end Reassembler
end WsFrameChunking
