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
    expectedMtime: Long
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
            // 台账 #5566 合入：v2 侧车（批2，36 字节头含 8 字节采样 hash）也可读。
            // 这里不校验 hash 值本身——归档窗口路径随后会用 manifest.windowHeadKey /
            // archivedCount 复核窗口头；hash 校验归 #5566 的 readUiSidecar 读路径。
            val hasHash = ver == VersionV2
            val headerLen = if hasHash then 36 else 28
            if magic != Magic || (ver != Version && !hasHash) ||
              fSize != expectedSize || fMtime != expectedMtime ||
              count < 0 || raw.length != headerLen + count * 16
            then None
            else
              if hasHash then
                val _ = bb.getLong() // 跳过采样 hash 字段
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
    fileSize: Long,
    fileMtime: Long,
    starts: Array[Long],
    ends: Array[Long],
    count: Int
  ): Unit =
    scala.util
      .Try {
        // 台账 #5566 合入：v2 侧车（采样 hash）归 #5566 的写路径/heal 机制管理，
        // 这里只在文件不存在或现有侧车不是 v2 时才落 v1，避免把 v2 打回 v1
        // （#5566 读路径需要 hash 校验，v1 会被判弱有效触发无谓重建）。
        val existingIsV2 =
          java.nio.file.Files.isRegularFile(idxPath) &&
            scala.util.Try {
              val raw = java.nio.file.Files.readAllBytes(idxPath)
              raw.length >= 8 && {
                val bb = java.nio.ByteBuffer.wrap(raw)
                bb.getInt() == Magic && bb.getInt() == VersionV2
              }
            }.getOrElse(false)
        if !existingIsV2 then
          val bb = java.nio.ByteBuffer.allocate(28 + count * 16)
          bb.putInt(Magic)
          bb.putInt(Version)
          bb.putLong(fileSize)
          bb.putLong(fileMtime)
          bb.putInt(count)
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
        readValidSidecar(idxPath, fSize, fMtime).orElse {
          scanJsonArrayAllRangesStream(dataPath).map { case (starts, ends, count) =>
            writeSidecarBestEffort(idxPath, fSize, fMtime, starts, ends, count)
            (starts, ends, count)
          }
        }
      }
      .toOption
      .flatten

end UiSidecar
