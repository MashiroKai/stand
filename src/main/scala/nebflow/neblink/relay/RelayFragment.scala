package nebflow.neblink.relay

import io.circe.Json
import io.circe.parser.decode
import io.circe.syntax.*

import java.nio.charset.StandardCharsets.UTF_8
import java.util.Base64
import java.util.UUID

/**
 * 大帧应用层分片（NebLink 大数据断链审查 P0-1/P1-3，2026-12-16 批）。
 *
 * 背景：JDK 写一个 4 MiB 级整帧在慢上行上会长时间占住单发位，pong/ping 在整帧写完
 * 之前毫无插队机会；JDK 的 WS 分片（`sendText(part,false)…(part,true)`）又不能在未闭合
 * 分片间插入控制帧（插队会把控制帧拼进前一 TEXT 消息，见报告 §5）。因此本批改用
 * **应用层分片**：每个分片是独立完整 JSON 文本帧（`last=true`），片间释放单发位，
 * 控制帧（pong/ping/ack）可在片界让位。
 *
 * 跨仓协议（作者 2026-12-16 23:33 裁定，方案 A）：
 *   - 帧形逐字：`{"type":"relay_fragment","id":"<uuid>","seq":<0起整数>,"last":<bool>,"data":"<base64(该片原文的 UTF-8 字节)>"}`
 *   - 某片原文 UTF-8 字节 ≤ [[RawSliceBytes]]（48 KiB），绝不劈开多字节字符；
 *     `seq` 0..+1；同一 id 顺序发送；
 *   - 仅当原整帧 UTF-8 字节 > 阈值 **且** WS 握手回显了 [[Subprotocol]] 时启用；
 *     否则整帧原样发出（旧对端对未知帧类型只 warn 丢帧、隧道保持）。
 */
private[neblink] object RelayFragment:

  /** WS 握手 subprotocol 令牌（与 `neblink.portal.v2` 同通道 offer/echo）。 */
  val Subprotocol: String = "neblink.relay.frag.v1"

  /** 帧类型字面量（跨仓冻结）。 */
  val FrameType: String = "relay_fragment"

  /** 每片原文 UTF-8 字节上限 = 48 KiB。base64 后约 64 KiB 字符（+信封），落 bulk 车道。 */
  val RawSliceBytes: Int = 48 * 1024

  /**
   * 对端重组保险丝（与 link-server 侧约定同值，主机侧只做发送；常量在此登记供契约/测试）。
   * 单条消息重组上限 32 MiB；片间 idle 超时 60s；最多 64 条在飞。
   */
  val MaxAssembledBytes: Int = 32 * 1024 * 1024
  val IdleTimeoutMs: Long = 60_000L
  val MaxInFlight: Int = 64

  /** 一片解码后的形态（接收/测试用）。 */
  final case class Fragment(id: String, seq: Int, last: Boolean, data: Array[Byte])

  private val b64enc = Base64.getEncoder
  private val b64dec = Base64.getDecoder

  /** 原帧是否超过分片阈值（按 UTF-8 字节数；快路径避免大字符串重复编码）。 */
  def shouldFragment(text: String, rawSliceBytes: Int = RawSliceBytes): Boolean =
    if rawSliceBytes <= 0 then false
    else if text.length > rawSliceBytes then true // 每 char 至少 1 字节
    else if text.length * 3 <= rawSliceBytes then false // 每 char 至多 3 字节
    else text.getBytes(UTF_8).length > rawSliceBytes

  /**
   * 按 UTF-8 字节切片（不劈开多字节字符）：返回每片 ≤ `maxBytes` 的字节块。
   * 边界落在续字节（10xxxxxx）上时向前回退到字符起点；不会产生空片。
   */
  def sliceUtf8(bytes: Array[Byte], maxBytes: Int): Vector[Array[Byte]] =
    require(maxBytes > 0, "maxBytes must be positive")
    if bytes.isEmpty then Vector(Array.emptyByteArray)
    else
      val out = Vector.newBuilder[Array[Byte]]
      var start = 0
      while start < bytes.length do
        var end = math.min(start + maxBytes, bytes.length)
        if end < bytes.length then
          while end > start && (bytes(end) & 0xc0) == 0x80 do end -= 1
          if end == start then end = math.min(start + maxBytes, bytes.length) // 防御：不前进时硬推进
        out += java.util.Arrays.copyOfRange(bytes, start, end)
        start = end
      out.result()

  /** 原帧原文 → 完整 JSON 分片帧序列（`last=true` 每片独立完整帧）。空串不分片。 */
  def envelopes(
    text: String,
    id: String = UUID.randomUUID().toString,
    rawSliceBytes: Int = RawSliceBytes
  ): Vector[String] =
    val bytes = text.getBytes(UTF_8)
    val slices = sliceUtf8(bytes, math.max(1, rawSliceBytes))
    val n = slices.length
    Vector.tabulate(n) { i =>
      Json
        .obj(
          "type" -> FrameType.asJson,
          "id" -> id.asJson,
          "seq" -> i.asJson,
          "last" -> (i == n - 1).asJson,
          "data" -> b64enc.encodeToString(slices(i)).asJson
        )
        .noSpaces
    }

  /** 解析一条 `relay_fragment` JSON；非法返回 Left(reason)。 */
  def decodeText(text: String): Either[String, Fragment] =
    decode[Json](text).left.map(e => s"invalid json: ${e.getMessage}").flatMap(decodeJson)

  def decodeJson(json: Json): Either[String, Fragment] =
    val c = json.hcursor
    val typ = c.downField("type").as[String].getOrElse("")
    if typ != FrameType then Left(s"not a $FrameType frame (type=$typ)")
    else
      for
        id <- c.downField("id").as[String].left.map(_ => "missing id")
        seq <- c.downField("seq").as[Int].left.map(_ => "missing seq")
        last <- c.downField("last").as[Boolean].left.map(_ => "missing last")
        dataStr <- c.downField("data").as[String].left.map(_ => "missing data")
        data <-
          (try Right(b64dec.decode(dataStr))
          catch case e: IllegalArgumentException => Left(s"invalid base64 data: ${e.getMessage}"))
        _ <- (if id.isEmpty then Left("empty id") else if seq < 0 then Left(s"negative seq=$seq") else Right(()))
      yield Fragment(id, seq, last, data)

  /**
   * 接收侧重组器（与 link-server 语义同构的最小实现，主机侧单测/工具用）：
   * 按 id 槽位存储乱序片，重复 seq 忽略，到齐 0..last 后拼出原文；片间 idle
   * 超时丢弃；总在飞数/单条上限钳制。
   */
  final class Reassembler(
    maxBytes: Int = MaxAssembledBytes,
    idleTimeoutMs: Long = IdleTimeoutMs,
    maxInFlight: Int = MaxInFlight,
    nowMs: () => Long = () => System.currentTimeMillis()
  ):

    private final class Slot:
      val parts = new java.util.TreeMap[Int, Array[Byte]]()
      var lastSeq: Option[Int] = None
      var total: Int = 0
      var lastSeen: Long = 0L
      var lastTime: Long = 0L

    private val slots = new java.util.LinkedHashMap[String, Slot]()

    private def expire(now: Long): Unit =
      val it = slots.entrySet().iterator()
      while it.hasNext do
        val e = it.next()
        if now - e.getValue.lastSeen > idleTimeoutMs then it.remove()

    /** 喂入一片：Left = violation（超限等）；Right(None) 缓冲；Right(Some(bytes)) 完成。 */
    def accept(fr: Fragment): Either[String, Option[Array[Byte]]] =
      val now = nowMs()
      expire(now)
      if fr.data.length > maxBytes then Left(s"fragment over cap (max=$maxBytes bytes=${fr.data.length})")
      else
        var slot = slots.get(fr.id)
        if slot == null then
          if slots.size >= maxInFlight then
            val oldest = slots.keySet().iterator().next()
            slots.remove(oldest)
          slot = new Slot
          slot.lastSeen = now
          slot.lastTime = now
          slots.put(fr.id, slot)
        slot.lastSeen = now
        if slot.parts.containsKey(fr.seq) then Right(None) // duplicate seq dropped
        else
          slot.parts.put(fr.seq, fr.data)
          slot.total += fr.data.length
          if slot.total > maxBytes then
            slots.remove(fr.id)
            Left(s"reassembly over cap (max=$maxBytes)")
          else
            if fr.last then
              slot.lastSeq = Some(fr.seq)
              slot.lastTime = fr.seq.toLong
            slot.lastSeq match
              case Some(last)
                  if slot.parts.size == last + 1 && slot.parts.containsKey(0) && slot.parts.containsKey(last) =>
                val out = new java.io.ByteArrayOutputStream(slot.total)
                var ok = true
                var i = 0
                while i <= last && ok do
                  val b = slot.parts.get(i)
                  if b == null then ok = false else out.write(b)
                  i += 1
                if !ok then Left(s"missing fragment while completing id=${fr.id}")
                else
                  slots.remove(fr.id)
                  Right(Some(out.toByteArray))
              case Some(last) if fr.seq > last || (fr.last && fr.seq != last) =>
                slots.remove(fr.id)
                Left(s"seq violation (last=$last got=${fr.seq})")
              case _ => Right(None)

    def inFlight: Int = slots.size()

    def clear(): Unit = slots.clear()
  end Reassembler

end RelayFragment
