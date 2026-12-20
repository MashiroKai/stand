package nebflow.core.media

/**
 * 媒体字节内存 LRU（方案 v3 §4 / 补记裁定 ①）：上限 64 MiB，无盘缓存。
 * 归档字节与 uploads 字节都只进内存 LRU，不物化第二份。
 */
object MediaByteCache:

  val MaxBytes: Long = 64L * 1024 * 1024

  private val map = new java.util.LinkedHashMap[String, Array[Byte]](64, 0.75f, true)
  private var currentBytes: Long = 0L

  def size: Int = map.synchronized(map.size())
  def bytes: Long = map.synchronized(currentBytes)

  def get(key: String): Option[Array[Byte]] =
    if key == null then None
    else map.synchronized { Option(map.get(key)) }

  def put(key: String, value: Array[Byte]): Unit =
    if key != null && value != null then
      map.synchronized {
        val existing = map.get(key)
        if existing != null then
          currentBytes -= existing.length
          map.remove(key)
        if value.length.toLong <= MaxBytes then
          map.put(key, value)
          currentBytes += value.length
          val it = map.entrySet().iterator()
          while currentBytes > MaxBytes && it.hasNext do
            val e = it.next()
            if e.getKey != key then
              currentBytes -= e.getValue.length
              it.remove()
      }

  def clearForTest(): Unit = map.synchronized {
    map.clear()
    currentBytes = 0L
  }
