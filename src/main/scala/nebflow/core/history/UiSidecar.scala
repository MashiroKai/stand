package nebflow.core.history

/**
 * Byte-offset sidecar (`.idx`) shared by `.ui.json` and `history/seg-<gen>.json`.
 *
 * Format is the historic `.ui.idx` layout (magic 0x4e464958, version 1, file size,
 * file mtime, element count, then count × (start, end) byte ranges) so the existing
 * sidecar read path serves both the active window and every sealed archive segment.
 */
object UiSidecar:

  val Magic: Int = 0x4e464958
  val Version: Int = 1

  /** 台账 #5566 合入：批2 侧车版本（头部长 36，多 8 字节首尾采样 hash）。 */
  val VersionV2: Int = 2
  private val SampleBytes: Int = 256

  private def readFullyAt(ch: java.nio.channels.FileChannel, buf: Array[Byte], pos: Long): Unit =
    val bb = java.nio.ByteBuffer.wrap(buf)
    var p = pos
    while bb.hasRemaining do
      val n = ch.read(bb, p)
      if n < 0 then throw new java.io.EOFException("unexpected EOF while sampling sidecar hash")
      p += n

  /** #5566 采样 hash 单源：CRC32(前 min(256,size) 字节 ++ 后 min(256,size) 字节 ++ size 高/低位)。 */
  def sampleHashOfChannel(ch: java.nio.channels.FileChannel, fileSize: Long): Long =
    if fileSize <= 0L then 0L
    else
      val n = math.min(SampleBytes.toLong, fileSize).toInt
      val crc = new java.util.zip.CRC32()
      val head = new Array[Byte](n)
      readFullyAt(ch, head, 0L)
      crc.update(head)
      if fileSize > n.toLong then
        val tail = new Array[Byte](n)
        readFullyAt(ch, tail, fileSize - n.toLong)
        crc.update(tail)
      crc.update((fileSize >>> 32).toInt)
      crc.update(fileSize.toInt)
      crc.getValue

  /** [[sampleHashOfChannel]] 的按路径封装（文件缺失/不可读时返回 0，由读侧校验兜底）。 */
  def sampleHash(dataPath: java.nio.file.Path): Long =
    scala.util
      .Try {
        val ch = java.nio.channels.FileChannel.open(dataPath, java.nio.file.StandardOpenOption.READ)
        try sampleHashOfChannel(ch, ch.size())
        finally ch.close()
      }
      .getOrElse(0L)

  /**
   * Streaming JSON array element-offset scanner: reads `path` in 64KB chunks
   * without loading the entire file into a single byte array.
   */
  def scanJsonArrayAllRangesStream(
    path: java.nio.file.Path
  ): Option[(Array[Long], Array[Long], Int)] =
    val in = new java.io.BufferedInputStream(java.nio.file.Files.newInputStream(path), 65536)
    try
      val buf = new Array[Byte](65536)
      var bufLen = 0
      var bufPos = 0
      var fileOffset = 0L

      def refill(): Boolean =
        bufLen = in.read(buf)
        bufPos = 0
        bufLen > 0

      def nextByte(): Int =
        if bufPos >= bufLen && !refill() then -1
        else
          val b = buf(bufPos) & 0xff
          bufPos += 1
          fileOffset += 1L
          b

      inline def isWs(b: Int): Boolean = b == ' ' || b == '\n' || b == '\r' || b == '\t'

      var cap = 256
      var starts = new Array[Long](cap)
      var ends = new Array[Long](cap)
      var total = 0

      def appendRange(s: Long, e: Long): Unit =
        if total == cap then
          cap *= 2
          starts = java.util.Arrays.copyOf(starts, cap)
          ends = java.util.Arrays.copyOf(ends, cap)
        starts(total) = s
        ends(total) = e
        total += 1

      var b = nextByte()
      while b >= 0 && isWs(b) do b = nextByte()
      if b != '[' then None
      else
        b = nextByte()
        while b >= 0 && isWs(b) do b = nextByte()
        if b < 0 then None
        else if b == ']' then
          b = nextByte()
          while b >= 0 && isWs(b) do b = nextByte()
          if b < 0 then Some((starts, ends, 0)) else None
        else
          var invalid = false
          var done = false
          while !done && !invalid do
            while b >= 0 && isWs(b) do b = nextByte()
            if b < 0 then invalid = true
            else
              val elemStart = fileOffset - 1L
              var depth = 0
              var inString = false
              var escaped = false
              var elemDone = false
              var lastNonWs = elemStart
              if !isWs(b) then lastNonWs = fileOffset
              while b >= 0 && !elemDone && !invalid do
                if inString then
                  if escaped then escaped = false
                  else if b == '\\' then escaped = true
                  else if b == '"' then inString = false
                  lastNonWs = fileOffset
                  b = nextByte()
                else if b == '"' then
                  inString = true
                  lastNonWs = fileOffset
                  b = nextByte()
                else if b == '{' || b == '[' then
                  depth += 1
                  lastNonWs = fileOffset
                  b = nextByte()
                else if b == '}' || b == ']' then
                  if depth == 0 then
                    if b == ']' then elemDone = true
                    else invalid = true
                  else
                    depth -= 1
                    lastNonWs = fileOffset
                    b = nextByte()
                else if b == ',' && depth == 0 then elemDone = true
                else
                  if !isWs(b) then lastNonWs = fileOffset
                  b = nextByte()
              if !elemDone then invalid = true
              else
                val elemEnd = lastNonWs
                if elemEnd <= elemStart then invalid = true
                else
                  appendRange(elemStart, elemEnd)
                  if b == ',' then b = nextByte()
                  else if b == ']' then
                    b = nextByte()
                    while b >= 0 && isWs(b) do b = nextByte()
                    if b < 0 then done = true
                    else invalid = true
                  else invalid = true
          if invalid then None else Some((starts, ends, total))
    finally in.close()

  def readValidSidecar(
    idxPath: java.nio.file.Path,
    expectedSize: Long,
    expectedMtime: Long,
    expectedHash: Long
  ): Option[(Array[Long], Array[Long], Int)] =
    if !java.nio.file.Files.isRegularFile(idxPath) then None
    else
      scala.util
        .Try {
          val raw = java.nio.file.Files.readAllBytes(idxPath)
          if raw.length < 28 then None
          else
            val bb = java.nio.ByteBuffer.wrap(raw)
            val magic = bb.getInt()
            val ver = bb.getInt()
            val fSize = bb.getLong()
            val fMtime = bb.getLong()
            val count = bb.getInt()
            // 台账 #5566 合入：v2 侧车（批2，36 字节头含 8 字节采样 hash）也可读，
            // 且 storedHash 必须等于数据文件当前采样 hash —— 拒绝同 size/mtime 换装；
            // v1 为历史格式无 hash，仅按 size/mtime 判（与 #5566 readUiSidecar 同语义）。
            val hasHash = ver == VersionV2
            val headerLen = if hasHash then 36 else 28
            if magic != Magic || (ver != Version && !hasHash) ||
              fSize != expectedSize || fMtime != expectedMtime ||
              count < 0 || raw.length != headerLen + count * 16
            then None
            else
              val storedHash = if hasHash then bb.getLong() else -1L
              if hasHash && storedHash != expectedHash then None
              else
                val starts = new Array[Long](count)
                val ends = new Array[Long](count)
                var i = 0
                while i < count do
                  starts(i) = bb.getLong()
                  ends(i) = bb.getLong()
                  i += 1
                Some((starts, ends, count))
        }
        .toOption
        .flatten

  def writeSidecarBestEffort(
    idxPath: java.nio.file.Path,
    dataPath: java.nio.file.Path,
    fileSize: Long,
    fileMtime: Long,
    starts: Array[Long],
    ends: Array[Long],
    count: Int
  ): Unit =
    scala.util
      .Try {
        // 台账 #5566 合入：重建一律写 v2（含数据文件采样 hash），读侧（含 #5566 的
        // readUiSidecar）即可强校验；不再有 v1 降级覆写面。
        val bb = java.nio.ByteBuffer.allocate(36 + count * 16)
        bb.putInt(Magic)
        bb.putInt(VersionV2)
        bb.putLong(fileSize)
        bb.putLong(fileMtime)
        bb.putInt(count)
        bb.putLong(sampleHash(dataPath))
        var i = 0
        while i < count do
          bb.putLong(starts(i))
          bb.putLong(ends(i))
          i += 1
        val tmp =
          idxPath.resolveSibling(idxPath.getFileName.toString + s".tmp-${java.util.UUID.randomUUID().toString.take(8)}")
        java.nio.file.Files.write(tmp, bb.array())
        java.nio.file.Files.move(
          tmp,
          idxPath,
          java.nio.file.StandardCopyOption.REPLACE_EXISTING,
          java.nio.file.StandardCopyOption.ATOMIC_MOVE
        )
      }
      .recover { case _ => () }

  /** Read or (re)build the sidecar for `dataPath`/`idxPath`; returns the ranges. */
  def rangesFor(
    dataPath: java.nio.file.Path,
    idxPath: java.nio.file.Path
  ): Option[(Array[Long], Array[Long], Int)] =
    scala.util
      .Try {
        val attrs = java.nio.file.Files.readAttributes(
          dataPath,
          classOf[java.nio.file.attribute.BasicFileAttributes]
        )
        val fSize = attrs.size()
        val fMtime = attrs.lastModifiedTime().toMillis
        val expectedHash = sampleHash(dataPath)
        readValidSidecar(idxPath, fSize, fMtime, expectedHash).orElse {
          scanJsonArrayAllRangesStream(dataPath).map { case (starts, ends, count) =>
            writeSidecarBestEffort(idxPath, dataPath, fSize, fMtime, starts, ends, count)
            (starts, ends, count)
          }
        }
      }
      .toOption
      .flatten

end UiSidecar
