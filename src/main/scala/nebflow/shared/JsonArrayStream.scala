package nebflow.shared

import io.circe.Json

import java.io.{InputStream, InputStreamReader, Reader}
import java.nio.charset.StandardCharsets
import java.nio.file.Files

/**
 * 会话历史文件（`sessions/<sid>.json` / `sessions/<sid>.ui.json`——顶层是 JSON 数组）的
 * 有界内存读取原语。
 *
 * 为什么存在（2026-12-16 启动 OOM 事故）：这些文件不少是几十到几百 MB 的单行 JSON
 * （最大 284MB）。`os.read` + `circe.parse` 整份读进内存，一个文件就能把 4GB 堆顶到
 * OOM；旧启动迁移还把命中文件的整份重写串攒在列表里，放大到 3GB+。本对象按「一个
 * 数组元素（一行消息）」流式解析：峰值只与**最大单行**有关，与文件总大小无关。
 *
 * 口径：`foreach` 只在文件是**完整合法**的 JSON 数组时返回 true；任何语法错误 /
 * 非数组 / IO 失败均返回 false（调用方按原 `parse(...).getOrElse(Json.Null)` 语义
 * 视为「0 命中、不改写」）。回调自身抛出的异常原样向上抛，不吞。
 */
object JsonArrayStream:

  private val BufChars = 64 * 1024

  private final class Malformed extends RuntimeException(null, null, false, false)

  private final class Cursor(reader: Reader):
    private val buf = new Array[Char](BufChars)
    private var pos = 0
    private var len = 0
    private var pushed = -2

    def read(): Int =
      if pushed != -2 then
        val c = pushed
        pushed = -2
        c
      else if pos >= len then
        len = reader.read(buf)
        pos = 0
        if len <= 0 then -1
        else
          val c = buf(pos); pos += 1; c.toInt
      else
        val c = buf(pos)
        pos += 1
        c.toInt

    def unread(c: Int): Unit = pushed = c

  private def isWs(c: Int): Boolean =
    c == ' ' || c == '\n' || c == '\r' || c == '\t'

  private def skipWs(cur: Cursor): Unit =
    var c = cur.read()
    while isWs(c) do c = cur.read()
    if c != -1 then cur.unread(c)

  private def readStringInto(cur: Cursor, sb: StringBuilder): Unit =
    // 进入时已消费开头的 '"'（并已 append）；消费到闭合的未转义 '"'。
    var esc = false
    var done = false
    while !done do
      val c = cur.read()
      if c == -1 then throw new Malformed
      sb.append(c.toChar)
      if esc then esc = false
      else if c == '\\' then esc = true
      else if c == '"' then done = true

  private def readElement(cur: Cursor): String =
    val c0 = cur.read()
    if c0 == -1 then throw new Malformed
    val sb = new StringBuilder
    c0 match
      case '"' =>
        sb.append('"')
        readStringInto(cur, sb)
      case '{' | '[' =>
        var depth = 1
        sb.append(c0.toChar)
        while depth > 0 do
          val c = cur.read()
          if c == -1 then throw new Malformed
          if c == '"' then
            sb.append('"')
            readStringInto(cur, sb)
          else
            sb.append(c.toChar)
            if c == '{' || c == '[' then depth += 1
            else if c == '}' || c == ']' then depth -= 1
      case _ =>
        // 原始值（number / true / false / null）：读到分隔符为止并回推分隔符。
        var c = c0
        while c != -1 && !isWs(c) && c != ',' && c != ']' do
          sb.append(c.toChar)
          c = cur.read()
        if c != -1 then cur.unread(c)
    sb.toString

  /**
   * 流式遍历顶层 JSON 数组的每个元素（每个元素独立 circe parse）。
   * 返回 true = 完整合法数组且所有元素均已回调；false = 非数组 / 语法错误 / IO 失败
   * （此时可能已回调过前缀元素，调用方必须丢弃已累积状态）。
   */
  def foreach(path: os.Path)(f: Json => Unit): Boolean =
    val maybeIn =
      try Some(Files.newInputStream(path.toNIO))
      catch case scala.util.control.NonFatal(_) => None
    maybeIn match
      case None => false
      case Some(in) =>
        val reader = new InputStreamReader(in, StandardCharsets.UTF_8)
        val cur = new Cursor(reader)
        var inCallback = false
        try
          try
            var c = cur.read()
            if c == 0xfeff then c = cur.read() // 容忍 UTF-8 BOM
            while isWs(c) do c = cur.read()
            if c != '[' then false
            else
              var done = false
              var allowClose = true // 空数组 `[]` 合法；逗号后的 `]` 非法（尾逗号）
              while !done do
                skipWs(cur)
                val nxt = cur.read()
                if nxt == -1 then throw new Malformed
                if nxt == ']' then
                  if !allowClose then throw new Malformed
                  done = true
                else
                  if nxt == ',' then throw new Malformed
                  cur.unread(nxt)
                  val raw = readElement(cur)
                  val json = io.circe.parser.parse(raw) match
                    case Right(j) => j
                    case Left(_) => throw new Malformed
                  inCallback = true
                  f(json)
                  inCallback = false
                  skipWs(cur)
                  val sep = cur.read()
                  if sep == ',' then allowClose = false
                  else if sep == ']' then done = true
                  else throw new Malformed
              end while
              // 闭合 ']' 之后只允许空白（与 circe parse 一致）。
              skipWs(cur)
              cur.read() == -1
          catch
            case scala.util.control.NonFatal(t) => if inCallback then throw t else false
            case t: Throwable => throw t // 致命错误（OOM 等）绝不吞
        finally
          try reader.close()
          catch case _: Throwable => ()

  /**
   * 字节级（不解码、不整份读入）查找文件里是否出现 ASCII needle。用于大文件预筛：
   * 不命中 `report`（覆盖 JSON 里转义成 `\u003ereport` 的写法）的会话历史可整份
   * 跳过 JSON 解析。IO 失败返回 false。
   */
  def containsBytes(path: os.Path, needle: Array[Byte]): Boolean =
    if needle.isEmpty then true
    else
      val maybeIn =
        try Some(Files.newInputStream(path.toNIO))
        catch case scala.util.control.NonFatal(_) => None
      maybeIn match
        case None => false
        case Some(in) =>
          try
            val keep = needle.length - 1
            val needleStr = new String(needle, StandardCharsets.ISO_8859_1)
            val buf = new Array[Byte](64 * 1024 + keep)
            var carryLen = 0
            var n = in.read(buf, carryLen, 64 * 1024)
            var found = false
            while n > 0 && !found do
              val total = carryLen + n
              // ISO-8859-1 逐字节 1:1 映射成 char：indexOf 走 Java 字符串快路径，跨块尾部由 carry 前缀覆盖。
              val s = new String(buf, 0, total, StandardCharsets.ISO_8859_1)
              if s.indexOf(needleStr) >= 0 then found = true
              else
                val nextCarry = math.min(keep, total)
                if nextCarry > 0 then System.arraycopy(buf, total - nextCarry, buf, 0, nextCarry)
                carryLen = nextCarry
                n = in.read(buf, carryLen, 64 * 1024)
            found
          catch case scala.util.control.NonFatal(_) => false
          finally
            try in.close()
            catch case _: Throwable => ()
end JsonArrayStream
