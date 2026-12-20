package nebflow.social.outbound

/**
 * Mermaid 围栏拆解（feishu-mermaid 批，作者令 2026-12-12）：把出站正文里的
 * ` ```mermaid ` 围栏**定位并切出来**，交付给渲染腿；正文里非 mermaid 的代码块
 * 一个字节都不动。
 *
 * 本对象是**纯函数**（零 IO、零网络、零凭据）：拆分判据与降级判据都在这里，因此
 * 离线可判。渲染与发图不在这里（见 [[MermaidRender]] 与飞书桥的投递腿）。
 *
 * 三条硬边界（对应任务书「绝不得吞消息」）：
 *
 *  1. **切得出来 ≠ 消费得掉。** [[split]] 只负责切；某一块要不要从正文里摘掉，
 *     由 [[render]] 的接受方按「图真的发出去了」逐块决定（[[textWith]] 的
 *     `delivered` 集合）。渲染失败 / 上传失败 / 超时的块 ⇒ 原围栏字面留在正文里
 *     ——**降级 = 现状裸文本**，一个字不丢。
 *  2. **未闭合的围栏不是图。** 流式中间态里 ` ```mermaid ` 可能还没有收尾围栏，
 *     此刻把它当图切走就是丢内容；未闭合 ⇒ 整段按原文留在正文里。
 *  3. **只认 mermaid。** 其它 info string（` ```scala `/` ``` ` 等）与缩进代码块
 *     一概不动：本批不改变任何既有代码块的出站形态。
 */
object MermaidDiagram:

  /** 一行的原始内容（含行尾换行），用于逐字保留未消费的文本。 */
  sealed trait Part

  /** 原样保留的正文片段（含非 mermaid 围栏的整块）。 */
  final case class Text(body: String) extends Part

  /**
   * 切出来的一块 mermaid。
   *
   * @param source 围栏内部的源码（首尾空白已 trim —— 渲染器不需要缩进；
   *               未消费时用的是 `fence`，不是本字段，所以 trim 不影响降级保真）
   * @param fence  围栏原文（含开闭两行与中间所有字节）：未消费时逐字回填正文
   */
  final case class Diagram(source: String, fence: String) extends Part

  /** 围栏开标记（GFM 反引号围栏；`~~~` 不在本批范围）。 */
  val Fence: String = "```"

  /** mermaid 的 info string（忽略大小写与首尾空白）。 */
  val InfoString: String = "mermaid"

  /**
   * 按行切分正文。返回顺序 = 原文顺序；`Text` 片段拼接后与原文逐字相同
   * （零消费时 `parts.map(...)` 回拼 == 输入）。
   */
  def split(text: String): List[Part] =
    val lines = text.linesWithSeparators.toVector
    val out = scala.collection.mutable.ListBuffer.empty[Part]
    val buffer = new StringBuilder
    def flush(): Unit =
      if buffer.nonEmpty then
        out += Text(buffer.toString)
        buffer.setLength(0)
    var i = 0
    while i < lines.size do
      val line = lines(i)
      if isMermaidOpen(line) then
        var j = i + 1
        while j < lines.size && !isClose(lines(j)) do j += 1
        if j < lines.size then
          flush()
          out += Diagram(
            source = lines.slice(i + 1, j).mkString.trim,
            fence = lines.slice(i, j + 1).mkString
          )
          i = j + 1
        else
          // 未闭合（流式中间态）：不切，按原文留在正文里。
          buffer.append(line)
          i += 1
      else
        buffer.append(line)
        i += 1
    flush()
    out.toList

  /**
   * 回拼正文：`delivered` = 图真的送达了的 [[Diagram]] 的序号（按 [[split]] 结果里
   * Diagram 出现的先后，从 0 起）。不在集合里的图 ⇒ 其围栏原文逐字保留。
   */
  def textWith(parts: List[Part], delivered: Set[Int]): String =
    val sb = new StringBuilder
    var idx = 0
    parts.foreach {
      case Text(body) => sb.append(body)
      case d: Diagram =>
        if !delivered.contains(idx) then sb.append(d.fence)
        idx += 1
    }
    sb.toString

  /** 正文里出现的每一块图，带其在 Diagram 序列里的序号。 */
  def diagrams(parts: List[Part]): List[(Int, Diagram)] =
    parts
      .foldLeft((List.empty[(Int, Diagram)], 0)) { case ((acc, idx), part) =>
        part match
          case d: Diagram => (acc :+ (idx -> d), idx + 1)
          case _ => (acc, idx)
      }
      ._1

  private def isMermaidOpen(line: String): Boolean =
    val t = line.trim
    if !t.startsWith(Fence) then false
    else t.stripPrefix(Fence).trim.equalsIgnoreCase(InfoString)

  private def isClose(candidate: String): Boolean =
    val t = candidate.trim
    t.startsWith(Fence) && t.stripPrefix(Fence).trim.isEmpty

end MermaidDiagram
