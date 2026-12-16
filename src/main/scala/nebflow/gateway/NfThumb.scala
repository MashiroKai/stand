package nebflow.gateway

import cats.effect.IO

import java.awt.RenderingHints
import java.awt.geom.AffineTransform
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.nio.file.attribute.FileTime
import java.nio.file.{Files, Path}
import java.security.MessageDigest
import javax.imageio.stream.MemoryCacheImageOutputStream
import javax.imageio.{IIOImage, ImageIO, ImageWriteParam}

/**
 * Image thumbnail leg for the content-addressed byte exit
 * (`GET /api/nf-obj/<cid>/<name>?w=<px>`).
 *
 * 作者裁定 2026-11-19 10:2x（D5 候选 A）：媒体首屏按显示尺寸取图 —— 列表 / 叠卡 /
 * 消息图只取**预览**，点开才取原图。原图出口 [[NfFileRoutes.nfObjRoutes]] 已是内容
 * 寻址（`cid` = 整件 sha256 前 32 hex）；缩略图是 cid 与目标宽度的**纯函数**，因此
 * 也按内容寻址：`thumbCid = sha256("<cid>:<w>")` 前 [[NfThumb.ThumbCidHexChars]] hex。
 * 同 (cid, w) 的第二条腿命中浏览器缓存（immutable + 强 ETag = `"<thumbCid>"`），
 * 与「列表腿 / 点开腿」两条腿的字节互不串味（两个不同的不可变 URL）。
 *
 * 实现取 **JDK 内置 ImageIO**（作者令：优先 ImageIO，不引入 libvips / 无原生依赖）。
 * 能力边界（诚实降级，绝不硬失败）：ImageIO 读不出（SVG / 非位图 / 损坏件）或源宽
 * 已达目标宽 ⇒ `render` 回 `None`，路由原样服务**原图**（`/api/nf-file` 与
 * 无 `?w=` 的 `/api/nf-obj` 行为逐字不变）。
 *
 * 媒体压缩批 P0（2026-12-16 · 作者拍板 Q2/Q7）缺陷修复：
 *   · JPEG 质量从「死常量 0.85 / 实际默认 0.75」改为**显式写进 ImageWriteParam**
 *     （[[JpegQuality]] = 0.82）；
 *   · 补 **EXIF Orientation** 解析与旋转/镜像（手机竖拍 JPEG 缩略不再横躺；解析
 *     失败按原样，不阻断）；
 *   · `MaxWidth` 4096 → **1600**（缩略腿不再出 >1600 的宽；超限回退原图）；
 *   · 源像素上限 **40 MP**（先读头取尺寸，超限直接回退原件，防 OOM）；
 *   · 并发闸 **2**（同时最多两张在缩；其余排队，防高载把堆打爆）；
 *   · GIF 只取**首帧**生成静态缩略（ImageIO 默认行为；前端 ≤2 MiB 的 GIF 不走
 *     `?w=` 直出动图，>2 MiB 才用这里的首帧静态缩略，点开再取原 GIF）。
 *
 * 缓存/淘汰（与既有 office-preview 缓存同一条纪律，单源复用其形状）：产物落
 * `<dataRoot>/cache/nf-thumb/<thumbCid>.<ext>`；每次落盘顺手 `sweep` —— 超过
 * [[NfThumb.SweepAge]] 的条目 + 超出 [[NfThumb.SweepCap]] 的最旧条目删掉。TTL/容量
 * 都只管**服务端重算**的节省；浏览器的 immutable 副本与 cid 同寿（内容变 ⇒ cid 变 ⇒
 * URL 变 ⇒ 旧副本自然不再被引用）。
 */
object NfThumb:

  /** 目标宽上限（媒体压缩批 P0：4096 → 1600 —— 缩略腿不再服务超过 1600 的宽度）。 */
  val MaxWidth: Int = 1600

  /** 缩略源像素上限 40 MP：超过即不缩（回退原件，防整件解码把堆打爆）。 */
  val MaxPixels: Long = 40_000_000L

  /** 同时进行缩略解码/编码的上限（并发闸；排队而不是拒绝）。 */
  val MaxConcurrentRenders: Int = 2

  /** thumbCid 位数（与 [[NfObjStore.CidHexChars]] 同族）。 */
  val ThumbCidHexChars: Int = 32

  /** thumbCid 形态（与 [[NfObjStore.CidPattern]] 同族）。 */
  val ThumbCidPattern: String = "^[0-9a-f]{32}$"

  /**
   * JPEG 编码质量（媒体压缩批 P0 · Q7：死常量 `0.85f` 修成显式生效的 **0.82**）。
   * 只走 `ImageWriteParam.setCompressionQuality`（ImageIO.write 默认 0.75 的旧行为
   * 不再发生）；原图腿不受影响，点开仍是原件。
   */
  val JpegQuality: Float = 0.82f

  /**
   * 缓存清扫（媒体压缩批 P2 · Q5）：**30 天 TTL + 字节型 LRU 上限 256 MiB**。
   * 旧的「200 条」上限是条数型，单条目大小差异（几十 KiB 对几百 KiB）下容量不可控；
   * 改按总字节数淘汰最久未用（mtime 触达面见 `cached`）。
   */
  private val SweepAgeMs: Long = 30L * 24 * 60 * 60 * 1000
  private[gateway] val SweepMaxBytes: Long = 256L * 1024 * 1024

  /** 缩略图缓存根（可由测试注入）。 */
  def defaultCacheDir: os.Path = nebflow.shared.PathUtil.dataRoot / "cache" / "nf-thumb"

  /** 进程级并发闸（[[MaxConcurrentRenders]]）：一次只放两张做解码/缩放/编码。 */
  private val renderGate = new java.util.concurrent.Semaphore(MaxConcurrentRenders)

  /**
   * 缩略图的内容身份：`(cid, w)` 的确定性函数。
   * 源件内容变 ⇒ cid 变 ⇒ thumbCid 变 ⇒ URL 变 ⇒ immutable 安全。
   */
  def thumbCid(cid: String, w: Int): String =
    val md = MessageDigest.getInstance("SHA-256")
    md.update(s"$cid:$w".getBytes("UTF-8"))
    md.digest().take(ThumbCidHexChars / 2).map(b => "%02x".format(b & 0xff)).mkString

  /**
   * 位图缩略（`None` = 该源不可缩，请按原图服务）：
   *   · ImageIO 读不出（SVG / 非位图 / 损坏件）；
   *   · 源像素 > [[MaxPixels]]（防 OOM，先读头取尺寸）；
   *   · 源宽 ≤ `w`（不放大）；
   *   · 编码失败。
   * EXIF Orientation 在缩放前应用（[[applyExifOrientation]]）；保留 alpha 的源出 PNG，
   * 其余出显式质量 [[JpegQuality]] 的 JPEG。GIF 只取首帧（静态缩略，见 [[renderSync]]）。
   */
  def render(src: Path, w: Int): IO[Option[(Array[Byte], String)]] =
    IO.blocking {
      if w < 1 || w > MaxWidth then None
      else
        renderGate.acquire()
        try renderSync(src, w)
        finally renderGate.release()
    }.handleError(_ => None)

  /** 缩略本体（调用方已持闸；异常由外层 handleError 统一回 None）。 */
  private def renderSync(src: Path, w: Int): Option[(Array[Byte], String)] =
    val iis = ImageIO.createImageInputStream(src.toFile)
    if iis == null then None
    else
      try
        val readers = ImageIO.getImageReaders(iis)
        if !readers.hasNext then None
        else
          val reader = readers.next()
          try
            reader.setInput(iis, true, true)
            val rawW = reader.getWidth(0)
            val rawH = reader.getHeight(0)
            if rawW <= 0 || rawH <= 0 || rawW.toLong * rawH.toLong > MaxPixels then None
            else
              // GIF（多帧位图）只读第 0 帧 ⇒ 静态首帧缩略（前端 ≤2 MiB GIF 不走 ?w=，
              // 保持动图；>2 MiB 才由这枚静态缩略做气泡封面，点开取原 GIF）。
              val decoded = reader.read(0)
              if decoded == null then None
              else
                // EXIF Orientation（仅 JPEG 有意义；非 JPEG / 解析失败 ⇒ 1 = 原样）。
                val orientation = readExifOrientation(reader, src)
                val img = if orientation == 1 then decoded else applyExifOrientation(decoded, orientation)
                if img.getWidth <= w then None
                else
                  // 宽高先按 EXIF 方向校正再缩放（竖拍 90° 旋转后宽高互换）。
                  val outH = math.max(1, math.round(img.getHeight.toDouble * w / img.getWidth).toInt)
                  val alpha = img.getColorModel.hasAlpha
                  val kind = if alpha then BufferedImage.TYPE_INT_ARGB else BufferedImage.TYPE_INT_RGB
                  val out = new BufferedImage(w, outH, kind)
                  val g = out.createGraphics()
                  try
                    g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR)
                    g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY)
                    g.drawImage(img, 0, 0, w, outH, null)
                  finally g.dispose()
                  encode(out, if alpha then "png" else "jpg")
          finally reader.dispose()
      finally iis.close()

  /** 编码产物：JPEG 显式写压缩质量 [[JpegQuality]]；PNG 走默认无损编码。 */
  private def encode(img: BufferedImage, ext: String): Option[(Array[Byte], String)] =
    val bos = new ByteArrayOutputStream()
    try
      if ext == "jpg" then
        val writers = ImageIO.getImageWritersByFormatName("jpeg")
        if !writers.hasNext then None
        else
          val writer = writers.next()
          val ios = new MemoryCacheImageOutputStream(bos)
          try
            writer.setOutput(ios)
            val param = writer.getDefaultWriteParam
            if param.canWriteCompressed then
              param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT)
              param.setCompressionQuality(JpegQuality)
            writer.write(null, new IIOImage(img, null, null), param)
            ios.flush()
          finally
            writer.dispose()
            ios.close()
          if bos.size() == 0 then None else Some((bos.toByteArray, "jpg"))
      else
        val written =
          try ImageIO.write(img, ext, bos)
          catch case _: Throwable => false
        if !written || bos.size() == 0 then None else Some((bos.toByteArray, ext))
    catch case _: Throwable => None

  // ── EXIF Orientation（JPEG APP1 / IFD0 tag 0x0112）────────────────────────

  /**
   * 读 JPEG EXIF Orientation（1..8；非 JPEG / 无 EXIF / 解析失败 ⇒ 1 = 原样）。
   * 优先用 ImageIO 的 JPEG 元数据（reader.getImageMetadata 的 IIOMetadata 树），
   * 失败再直接解析文件头 APP1 —— 两条路都不阻断缩略生成本体。
   */
  private[gateway] def readExifOrientation(reader: javax.imageio.ImageReader, src: Path): Int =
    if !isJpegFile(src) then 1
    else
      val viaMeta =
        try
          val md = reader.getImageMetadata(0)
          val root = md.getAsTree("javax_imageio_jpeg_image_1.0")
          var result = 1
          def walk(node: org.w3c.dom.Node): Unit =
            if node == null then ()
            else
              if node.getNodeType == org.w3c.dom.Node.ELEMENT_NODE then
                val el = node.asInstanceOf[org.w3c.dom.Element]
                val name = el.getTagName
                // 标准树：app1/Exif/markerSequence/unknown → TIFF 字段以
                // markerTag=0x0112 出现在 unknown 段里；部分 JDK 直接暴露 tag 属性。
                if name == "unknown" && el.getAttribute("markerTag") == "0x0112" then
                  val v = el.getAttribute("value").trim.toIntOption.getOrElse(1)
                  if v >= 1 && v <= 8 then result = v
                else if el.hasAttribute("Orientation") then
                  val v = el.getAttribute("Orientation").trim.toIntOption.getOrElse(1)
                  if v >= 1 && v <= 8 then result = v
              var c = node.getFirstChild
              while c != null do
                walk(c)
                c = c.getNextSibling
          walk(root)
          result
        catch case _: Throwable => 1
      if viaMeta != 1 then viaMeta
      else
        try parseExifOrientationFromHeader(readHeaderBytes(src))
        catch case _: Throwable => 1

  private def isJpegFile(src: Path): Boolean =
    try
      val in = Files.newInputStream(src)
      try
        val b0 = in.read()
        val b1 = in.read()
        b0 == 0xff && b1 == 0xd8
      finally in.close()
    catch case _: Throwable => false

  /** 只读文件头（最多 256 KiB；EXIF APP1 段恒在头部，不整件读入内存）。 */
  private def readHeaderBytes(src: Path): Array[Byte] =
    val in = Files.newInputStream(src)
    try
      val buf = new Array[Byte](256 * 1024)
      var off = 0
      var n = in.read(buf, off, buf.length - off)
      while n > 0 && off + n < buf.length do
        off += n
        n = in.read(buf, off, buf.length - off)
      if off + math.max(n, 0) < buf.length then java.util.Arrays.copyOf(buf, off + math.max(n, 0)) else buf
    finally in.close()

  /** 源像素是否在上限内（纯函数，单测钉边界）。 */
  private[gateway] def withinPixelCap(w: Int, h: Int): Boolean =
    w > 0 && h > 0 && w.toLong * h.toLong <= MaxPixels

  /** 直接解析 JPEG 字节：找 APP1 `Exif\0\0` → TIFF IFD0 → tag 0x0112。 */
  private[gateway] def parseExifOrientationFromHeader(bytes: Array[Byte]): Int =
    if bytes.length < 4 || (bytes(0) & 0xff) != 0xff || (bytes(1) & 0xff) != 0xd8 then 1
    else
      var pos = 2
      var result = 1
      var done = false
      while !done && pos + 4 <= bytes.length do
        if (bytes(pos) & 0xff) != 0xff then done = true
        else
          // 跳过填充 0xFF
          var p = pos + 1
          while p < bytes.length && (bytes(p) & 0xff) == 0xff do p += 1
          if p >= bytes.length then done = true
          else
            val marker = bytes(p) & 0xff
            if marker == 0xd9 || marker == 0xda then done = true // EOI / SOS
            else if marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7) then pos = p + 1
            else if p + 2 >= bytes.length then done = true
            else
              val len = ((bytes(p + 1) & 0xff) << 8) | (bytes(p + 2) & 0xff)
              if len < 2 || p + 1 + len > bytes.length then done = true
              else
                // APP1 = 0xE1；段内以 "Exif\0\0" 开头
                if marker == 0xe1 && len >= 8 &&
                  bytes(p + 3) == 'E' && bytes(p + 4) == 'x' && bytes(p + 5) == 'i' && bytes(p + 6) == 'f' &&
                  bytes(p + 7) == 0 && bytes(p + 8) == 0
                then
                  val tiffStart = p + 9
                  result = parseTiffOrientation(bytes, tiffStart)
                  done = true
                else pos = p + 1 + len
      result

  private def parseTiffOrientation(bytes: Array[Byte], base: Int): Int =
    if base + 8 > bytes.length then 1
    else
      val little = bytes(base) == 'I' && bytes(base + 1) == 'I'
      val big = bytes(base) == 'M' && bytes(base + 1) == 'M'
      if !little && !big then 1
      else
        def u16(off: Int): Int =
          if off + 2 > bytes.length then -1
          else if little then (bytes(off) & 0xff) | ((bytes(off + 1) & 0xff) << 8)
          else ((bytes(off) & 0xff) << 8) | (bytes(off + 1) & 0xff)
        def u32(off: Int): Long =
          if off + 4 > bytes.length then -1L
          else
            val b0 = bytes(off) & 0xffL
            val b1 = bytes(off + 1) & 0xffL
            val b2 = bytes(off + 2) & 0xffL
            val b3 = bytes(off + 3) & 0xffL
            if little then b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)
            else (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
        val magic = u16(base + 2)
        if magic != 42 then 1
        else
          val ifdOff = u32(base + 4)
          if ifdOff < 0 || base + ifdOff + 2 > bytes.length then 1
          else
            val ifd = base + ifdOff.toInt
            val count = u16(ifd)
            if count < 0 then 1
            else
              var i = 0
              var found = 1
              while found == 1 && i < count do
                val entry = ifd + 2 + i * 12
                if entry + 12 > bytes.length then i = count
                else
                  val tag = u16(entry)
                  if tag == 0x0112 then
                    val v = u16(entry + 8)
                    if v >= 1 && v <= 8 then found = v
                  i += 1
              found

  /**
   * 按 EXIF Orientation（1..8）把像素转到「肉眼正确方向」。
   *   1 正常；2 水平镜像；3 旋转 180°；4 垂直镜像；
   *   5 转置（镜像 + 90°）；6 顺时针 90°；7 反向转置；8 逆时针 90°。
   */
  private[gateway] def applyExifOrientation(src: BufferedImage, orientation: Int): BufferedImage =
    val w = src.getWidth
    val h = src.getHeight
    if orientation < 2 || orientation > 8 then src
    else
      val swap = orientation >= 5
      val dstW = if swap then h else w
      val dstH = if swap then w else h
      val dst = new BufferedImage(
        dstW,
        dstH,
        src.getType match
          case BufferedImage.TYPE_CUSTOM =>
            if src.getColorModel.hasAlpha then BufferedImage.TYPE_INT_ARGB else BufferedImage.TYPE_INT_RGB
          case t
              if t == BufferedImage.TYPE_INT_ARGB || t == BufferedImage.TYPE_INT_ARGB_PRE || t == BufferedImage.TYPE_4BYTE_ABGR || t == BufferedImage.TYPE_4BYTE_ABGR_PRE =>
            BufferedImage.TYPE_INT_ARGB
          case _ => BufferedImage.TYPE_INT_RGB
      )
      val g = dst.createGraphics()
      try
        val tx = new AffineTransform()
        orientation match
          case 2 => tx.translate(w, 0); tx.scale(-1, 1)
          case 3 => tx.translate(w, h); tx.rotate(math.Pi)
          case 4 => tx.translate(0, h); tx.scale(1, -1)
          case 5 => tx.rotate(math.Pi / 2); tx.scale(1, -1)
          case 6 => tx.translate(h, 0); tx.rotate(math.Pi / 2)
          case 7 => tx.translate(h, w); tx.rotate(math.Pi / 2); tx.scale(-1, 1)
          case 8 => tx.translate(0, w); tx.rotate(-math.Pi / 2)
          case _ => ()
        g.drawImage(src, tx, null)
      finally g.dispose()
      dst

  /** 缓存命中：`<cacheDir>/<thumbCid>.<ext>`（返回文件与 ext）；命中即触达 mtime（LRU）。 */
  def cached(cacheDir: os.Path, thumbCidValue: String): Option[(os.Path, String)] =
    try
      if !os.exists(cacheDir) then None
      else
        os.list(cacheDir).collectFirst {
          case p if p.last.startsWith(thumbCidValue + ".") =>
            try Files.setLastModifiedTime(p.toNIO, FileTime.fromMillis(System.currentTimeMillis()))
            catch case _: Throwable => ()
            (p, p.last.drop(thumbCidValue.length + 1))
        }
    catch case _: Throwable => None

  /** 落盘 + 顺手清扫（清理面永不拖垮主腿）。 */
  def store(cacheDir: os.Path, thumbCidValue: String, bytes: Array[Byte], ext: String): os.Path =
    os.makeDir.all(cacheDir)
    val target = cacheDir / s"$thumbCidValue.$ext"
    os.write.over(target, bytes)
    sweepWith(cacheDir, SweepMaxBytes, SweepAgeMs)
    target

  /**
   * 淘汰：先按 30 天 TTL 删过期件，再按**总字节**上限删最久未用（mtime 最旧）的条目，
   * 直到总量 ≤ `maxBytes`（本次刚落的/刚触达的总能保留，除非单个超过上限）。
   */
  private[gateway] def sweepWith(cacheDir: os.Path, maxBytes: Long, maxAgeMs: Long): Unit =
    try
      if os.exists(cacheDir) then
        val now = System.currentTimeMillis()
        val entries = os.list(cacheDir).filter(f => os.isFile(f))
        entries.filter(f => os.mtime(f) < now - maxAgeMs).foreach(os.remove.all)
        val remaining = entries.filter(f => os.exists(f)).sortBy(f => os.mtime(f)) // 最旧在前
        var total = remaining.foldLeft(0L)((acc, f) => acc + os.size(f))
        val it = remaining.iterator
        while total > maxBytes && it.hasNext do
          val oldest = it.next()
          total -= os.size(oldest)
          os.remove.all(oldest)
    catch case _: Throwable => () // 清理面永不拖垮主腿

end NfThumb
