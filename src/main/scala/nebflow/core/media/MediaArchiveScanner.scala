package nebflow.core.media

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.charset.StandardCharsets
import java.nio.file.{Path, StandardOpenOption}
import java.security.MessageDigest

/**
 * 归档历史图字节区间扫描器（方案 v3 §2.3 / §4，补记裁定 ① 方案 i）。
 *
 * 对 `sessions/<sid>/compaction/<时间戳>-before.json`（以及主转录 `sessions/<sid>.json`）
 * 做流式 JSON 扫描：定位每个 `{"type":"image","data":"<base64>","mediaType":...}`
 * 中 base64 原始字节在文件内的 `[byteOffset, byteLength)`，同时流式解码算
 * sha256（不把整张图常驻内存）。JSON 字符串转义按 UTF-8 字节边界正确跳过。
 */
object MediaArchiveScanner:

  final case class ImageRef(byteOffset: Long, byteLength: Long, mediaType: String)
  final case class MessageScan(role: String, ts: Long, text: String, messageId: String, images: List[ImageRef])

  private final class Source(path: Path):
    private val ch: FileChannel = FileChannel.open(path, StandardOpenOption.READ)
    private val chunk = ByteBuffer.allocate(64 * 1024)
    private var buf = Array.emptyByteArray
    private var idx = 0
    private var pos: Long = 0L
    private var eof = false

    private def fill(): Boolean =
      if idx < buf.length then true
      else if eof then false
      else
        chunk.clear()
        val n = ch.read(chunk)
        if n <= 0 then
          eof = true
          buf = Array.emptyByteArray
          idx = 0
          false
        else
          buf = new Array[Byte](n)
          chunk.flip()
          chunk.get(buf)
          idx = 0
          true

    def peek(): Int = if fill() then buf(idx) & 0xff else -1
    def next(): Int =
      if fill() then
        val b = buf(idx) & 0xff
        idx += 1
        pos += 1
        b
      else -1
    def position: Long = pos
    def expect(c: Int): Unit =
      val b = next()
      if b != c then throw new IllegalArgumentException(s"expected '$c' got '$b' at $pos")
    def close(): Unit = ch.close()

  private val Base64Alphabet: Array[Boolean] =
    val a = new Array[Boolean](128)
    val chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    chars.foreach(ch => a(ch.toInt) = true)
    a

  private def skipWs(src: Source): Unit =
    var c = src.peek()
    while c == ' ' || c == '\n' || c == '\r' || c == '\t' do
      src.next()
      c = src.peek()

  private def skipString(src: Source): Unit =
    src.expect('"')
    var done = false
    while !done do
      val b = src.next()
      if b < 0 then throw new IllegalArgumentException("unterminated string")
      else if b == '\\' then
        val esc = src.next()
        if esc == 'u' then
          // \uXXXX
          var i = 0
          while i < 4 do
            src.next(); i += 1
      else if b == '"' then done = true

  private def readString(src: Source, maxChars: Int = 1 << 20): String =
    src.expect('"')
    val sb = new StringBuilder
    var done = false
    while !done do
      val b = src.next()
      if b < 0 then throw new IllegalArgumentException("unterminated string")
      else if b == '"' then done = true
      else if b == '\\' then
        val esc = src.next()
        esc match
          case '"' => sb.append('"')
          case '\\' => sb.append('\\')
          case '/' => sb.append('/')
          case 'b' => sb.append('\b')
          case 'f' => sb.append('\f')
          case 'n' => sb.append('\n')
          case 'r' => sb.append('\r')
          case 't' => sb.append('\t')
          case 'u' =>
            var cp = 0
            var i = 0
            while i < 4 do
              val h = hexVal(src.next())
              cp = (cp << 4) | h
              i += 1
            sb.append(cp.toChar)
          case other => sb.append(other.toChar)
      else
        // UTF-8 multibyte sequence: re-add bytes decoded later is hard; read raw
        // continuation bytes directly (strings in this scanner are JSON text in
        // UTF-8; decode contiguous byte runs as UTF-8).
        sb.append(b.toChar)
    if sb.length > maxChars then sb.toString.substring(0, maxChars) else sb.toString

  /** UTF-8 aware small string reader for keys/values (byte-accurate). */
  private def readStringUtf8(src: Source): String =
    src.expect('"')
    val out = new ByteArrayOutputStream()
    var done = false
    while !done do
      val b = src.next()
      if b < 0 then throw new IllegalArgumentException("unterminated string")
      else if b == '"' then done = true
      else if b == '\\' then
        val esc = src.next()
        esc match
          case '"' => out.write('"'.toInt)
          case '\\' => out.write('\\'.toInt)
          case '/' => out.write('/'.toInt)
          case 'b' => out.write(8)
          case 'f' => out.write(12)
          case 'n' => out.write('\n'.toInt)
          case 'r' => out.write('\r'.toInt)
          case 't' => out.write('\t'.toInt)
          case 'u' =>
            var cp = 0
            var i = 0
            while i < 4 do
              cp = (cp << 4) | hexVal(src.next())
              i += 1
            val bytes = new String(Array(cp.toChar)).getBytes(StandardCharsets.UTF_8)
            out.write(bytes, 0, bytes.length)
          case other => out.write(other)
      else out.write(b)
    new String(out.toByteArray, StandardCharsets.UTF_8)

  private def hexVal(b: Int): Int =
    if b >= '0' && b <= '9' then b - '0'
    else if b >= 'a' && b <= 'f' then b - 'a' + 10
    else if b >= 'A' && b <= 'F' then b - 'A' + 10
    else 0

  private def readStringRange(src: Source): (Long, Long) =
    src.expect('"')
    val start = src.position
    var done = false
    while !done do
      val b = src.next()
      if b < 0 then throw new IllegalArgumentException("unterminated string")
      else if b == '\\' then
        val esc = src.next()
        if esc == 'u' then
          var i = 0
          while i < 4 do
            src.next(); i += 1
      else if b == '"' then done = true
    val end = src.position - 1L
    (start, end - start)

  private def skipPrimitive(src: Source): String =
    val sb = new StringBuilder
    var c = src.peek()
    while c >= 0 && c != ',' && c != '}' && c != ']' && c != ' ' && c != '\n' && c != '\r' && c != '\t' do
      sb.append(src.next().toChar)
      c = src.peek()
    sb.toString

  private final class MsgCollector:
    var role: String = ""
    var ts: Long = 0L
    var messageId: String = ""
    val textParts = List.newBuilder[String]
    val images = List.newBuilder[ImageRef]

  private final class ObjCtx:
    var typ: String = ""
    var mediaType: String = ""
    var dataRange: Option[(Long, Long)] = None

  private def parseMessage(src: Source, onMessage: MessageScan => Unit): Unit =
    skipWs(src)
    val msg = new MsgCollector
    val top = new ObjCtx
    parseObjectInto(src, msg, top, isRoot = true)
    val text = msg.textParts.result().mkString("\n")
    onMessage(MessageScan(msg.role, msg.ts, text, msg.messageId, msg.images.result()))

  private def parseObjectInto(src: Source, msg: MsgCollector, ctx: ObjCtx, isRoot: Boolean): Unit =
    src.expect('{')
    skipWs(src)
    if src.peek() == '}' then
      src.next()
    else
      var done = false
      while !done do
        skipWs(src)
        val key = readStringUtf8(src)
        skipWs(src)
        src.expect(':')
        skipWs(src)
        val c = src.peek()
        key match
          case "type" if c == '"' => ctx.typ = readStringUtf8(src)
          case "mediaType" | "media_type" if c == '"' => ctx.mediaType = readStringUtf8(src)
          case "data" if c == '"' =>
            val (off, len) = readStringRange(src)
            ctx.dataRange = Some((off, len))
          case "role" if isRoot && c == '"' => msg.role = readStringUtf8(src)
          case "messageId" if isRoot && c == '"' => msg.messageId = readStringUtf8(src)
          case "timestamp" if isRoot && c != '"' && c != '{' && c != '[' =>
            val tok = skipPrimitive(src)
            msg.ts = tok.toLongOption.getOrElse(0L)
          case "text" if c == '"' =>
            msg.textParts += readStringUtf8(src)
          case _ =>
            parseValue(src, msg, isRoot = false)
        skipWs(src)
        val sep = src.peek()
        if sep == ',' then src.next()
        else
          src.expect('}')
          done = true
      // object closed
    if ctx.typ == "image" && ctx.dataRange.nonEmpty then
      val (off, len) = ctx.dataRange.get
      val mt = if ctx.mediaType.nonEmpty then ctx.mediaType else guessMediaType(off, len)
      msg.images += ImageRef(off, len, mt)
    end if

  private def guessMediaType(off: Long, len: Long): String = "image/png"

  private def parseValue(src: Source, msg: MsgCollector, isRoot: Boolean): Unit =
    val c = src.peek()
    if c < 0 then ()
    else if c == '{' then
      val child = new ObjCtx
      parseObjectInto(src, msg, child, isRoot)
    else if c == '[' then
      src.next()
      skipWs(src)
      if src.peek() == ']' then src.next()
      else
        var done = false
        while !done do
          skipWs(src)
          parseValue(src, msg, isRoot = false)
          skipWs(src)
          val sep = src.peek()
          if sep == ',' then src.next()
          else
            src.expect(']')
            done = true
    else if c == '"' then
      skipString(src)
    else
      skipPrimitive(src)

  /**
   * 扫描一份 JSON 消息数组（主转录 / compaction before 快照）。
   * 返回 false = 文件不可读或 JSON 结构损坏（已产出消息可能不完整）。
   */
  def scan(file: os.Path)(onMessage: MessageScan => Unit): Boolean =
    val path = file.toNIO
    if !java.nio.file.Files.isRegularFile(path) then false
    else
      val src = new Source(path)
      try
        skipWs(src)
        val c = src.peek()
        if c == '[' then
          src.next()
          skipWs(src)
          if src.peek() == ']' then
            src.next()
            true
          else
            var done = false
            while !done do
              skipWs(src)
              if src.peek() == '{' then parseMessage(src, onMessage)
              else parseValue(src, new MsgCollector, isRoot = false)
              skipWs(src)
              val sep = src.peek()
              if sep == ',' then src.next()
              else
                src.expect(']')
                done = true
            true
        else if c == '{' then
          parseMessage(src, onMessage)
          true
        else if c < 0 then true
        else
          parseValue(src, new MsgCollector, isRoot = false)
          true
      catch
        case _: Throwable => false
      finally src.close()

  // ── base64 字节区间流式解码 ──────────────────────────────────────────────

  private def withChannel[A](path: Path)(body: FileChannel => A): A =
    val ch = FileChannel.open(path, StandardOpenOption.READ)
    try body(ch)
    finally ch.close()

  /**
   * 流式读取 `[offset, offset+length)` 区间并解码 base64；consumer 收到解码后的
   * 字节块；返回解码后总字节数（失败 None）。区间内的 JSON 转义按字符还原。
   */
  def decodeBase64Range(
    path: Path,
    offset: Long,
    length: Long,
    maxDecoded: Long = 32L * 1024 * 1024
  )(consumer: (Array[Byte], Int) => Unit): Option[Long] =
    if offset < 0L || length <= 0L then Some(0L)
    else
      try
        Some(withChannel(path) { ch =>
          val buf = ByteBuffer.allocate(64 * 1024)
          var remaining = length
          var filePos = offset
          val quad = new Array[Int](4)
          var qn = 0
          var decodedTotal = 0L
          val out3 = new Array[Byte](3)
          var done = false
          var escaped = false
          while !done do
            buf.clear()
            val want = math.min(buf.capacity().toLong, remaining).toInt
            if want <= 0 then done = true
            else
              buf.limit(want)
              ch.position(filePos)
              val n = ch.read(buf)
              if n <= 0 then throw new java.io.EOFException(s"range [$offset, ${offset + length}) past EOF")
              else
                filePos += n
                remaining -= n
                val arr = buf.array()
                var i = 0
                while i < n && !done do
                  val b = arr(i) & 0xff
                  i += 1
                  if escaped then
                    escaped = false
                    // escaped JSON char: only base64-safe chars matter
                    if b == '\\' || b == '"' || b == '/' then
                      // '/' isn't base64; '\\' '"' aren't either — skip
                      ()
                  else if b == '\\' then escaped = true
                  else if b == '=' then
                    // padding: flush at end
                    ()
                  else if b < 128 && Base64Alphabet(b) then
                    quad(qn) = base64Val(b)
                    qn += 1
                    if qn == 4 then
                      val v = (quad(0) << 18) | (quad(1) << 12) | (quad(2) << 6) | quad(3)
                      out3(0) = ((v >> 16) & 0xff).toByte
                      out3(1) = ((v >> 8) & 0xff).toByte
                      out3(2) = (v & 0xff).toByte
                      consumer(out3, 3)
                      decodedTotal += 3
                      if decodedTotal > maxDecoded then
                        done = true
                      qn = 0
                  // else ignore whitespace / stray
                end while
          // flush remaining quad (missing padding → 1 or 2 bytes)
          if qn == 2 then
            val v = (quad(0) << 18) | (quad(1) << 12)
            out3(0) = ((v >> 16) & 0xff).toByte
            consumer(out3, 1)
            decodedTotal += 1
          else if qn == 3 then
            val v = (quad(0) << 18) | (quad(1) << 12) | (quad(2) << 6)
            out3(0) = ((v >> 16) & 0xff).toByte
            out3(1) = ((v >> 8) & 0xff).toByte
            consumer(out3, 2)
            decodedTotal += 2
          decodedTotal
        })
      catch case _: Throwable => None

  private def base64Val(b: Int): Int =
    if b >= 'A' && b <= 'Z' then b - 'A'
    else if b >= 'a' && b <= 'z' then b - 'a' + 26
    else if b >= '0' && b <= '9' then b - '0' + 52
    else if b == '+' then 62
    else 63

  /** 流式 sha256 + 解码字节数（归档扫描一遍过，不常驻整图）。 */
  def sha256OfRange(path: Path, offset: Long, length: Long): Option[(String, Long)] =
    val md = MessageDigest.getInstance("SHA-256")
    decodeBase64Range(path, offset, length) { (arr, n) =>
      md.update(arr, 0, n)
    }.map { n =>
      val hex = md.digest().map(b => f"${b & 0xff}%02x").mkString
      (hex, n)
    }

  /** 解码整个区间为字节数组（/api/media/{itemId} 归档读面用；上限 32MB）。 */
  def decodeRangeToBytes(path: Path, offset: Long, length: Long): Option[Array[Byte]] =
    val out = new ByteArrayOutputStream()
    val ok = decodeBase64Range(path, offset, length) { (arr, n) => out.write(arr, 0, n) }.isDefined
    if ok then Some(out.toByteArray) else None
