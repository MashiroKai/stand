package nebflow.gateway.nf

import munit.FunSuite
import nebflow.gateway.NfThumb

import java.nio.file.Files
import java.nio.file.attribute.FileTime

/**
 * `NfThumb` 缩略缓存的**淘汰面真跑读数**（媒体加载慢批 2026-11-19 · 作者令
 * 「GC / 联动 cid 布局的真跑读数补上（别只留静态说明）」）。
 *
 * 形态：纯文件系统面 —— 临时目录里造真文件、用 NIO 设真 mtime，走**产品真路径**
 * （`NfThumb.store` 落盘后顺手 `sweep`；`cached` 命中面），零 HTTP 零实例。
 *
 * 钉死的合同：
 *   T1 年龄腿：mtime > 30 天的条目被删；新的（含本次落盘的）保留。
 *   T2 容量腿：条目数超上限 `SweepCap=200` ⇒ 保留**最新 200**（不多删、不少留）。
 *   T3 内容寻址联动：文件名 = `thumbCid(cid,w)`；同 (cid,w) 幂等落盘（不重复）；
 *      异 w 分立；过期 cid 的条目被年龄腿清掉而当前 cid 保留；未命中 ⇒ `cached` 空。
 *   T4 布局：默认缓存目录 = `<dataRoot>/cache/nf-thumb`（与既有 cid 布局同根）。
 */
class NfThumbSweepSpec extends FunSuite:

  private val Day: Long = 24L * 60 * 60 * 1000
  private val Hour: Long = 60 * 60 * 1000
  private val Cid = "a" * 32

  private def freshDir(): os.Path = os.Path(Files.createTempDirectory("nf-thumb-sweep"))

  private def mk(dir: os.Path, name: String, size: Int, mtimeMs: Long): os.Path =
    val p = dir / name
    os.write.over(p, Array.fill[Byte](size)(0x41))
    Files.setLastModifiedTime(p.toNIO, FileTime.fromMillis(mtimeMs))
    p

  private def names(dir: os.Path): List[String] = os.list(dir).map(_.last).toList.sorted
  private def thumb(cid: String, w: Int): String = NfThumb.thumbCid(cid, w)

  test("T1 年龄腿（>30 天清扫）：真读数") {
    val dir = freshDir()
    val now = System.currentTimeMillis()
    mk(dir, thumb("1" * 32, 480) + ".jpg", 100, now - 31 * Day)
    mk(dir, thumb("2" * 32, 480) + ".jpg", 100, now - 31 * Day)
    mk(dir, thumb("3" * 32, 480) + ".jpg", 100, now - 31 * Day)
    mk(dir, thumb("4" * 32, 480) + ".jpg", 100, now - 1 * Day)
    mk(dir, thumb("5" * 32, 480) + ".jpg", 100, now - 2 * Hour)
    val before = names(dir)
    NfThumb.store(dir, thumb(Cid, 1280), Array.fill[Byte](50)(0x42), "jpg") // 落盘 + 顺手清扫
    val after = names(dir)
    println(s"[T1] 年龄腿 before=${before.size} after=${after.size}（3 过期 + 2 新 + 本次 1）")
    assertEquals(after.size, 3, s"过期件应删净，新件与本次落盘应留：$after")
    assert(!after.contains(thumb("1" * 32, 480) + ".jpg"), "31 天前的条目必须被清")
    assert(after.contains(thumb(Cid, 1280) + ".jpg"), "本次落盘的条目必须在")
  }

  test("T2 容量腿（字节型 LRU 上限 256 MiB + 30 天）：真读数") {
    // 默认常量：256 MiB 字节型上限（Q5），不是旧的 200 条。
    assertEquals(NfThumb.SweepMaxBytes, 256L * 1024 * 1024, "默认上限必须是 256 MiB")
    val dir = freshDir()
    val now = System.currentTimeMillis()
    // 5 个 1000 字节条目，mtime 从旧到新；maxBytes=3000 ⇒ 只留最新 3 个。
    for i <- 0 until 5 do
      mk(dir, thumb(f"$i%032x", 480) + ".jpg", 1000, now - (5 - i) * 1000L)
    val before = names(dir).size
    NfThumb.sweepWith(dir, 3000L, 30 * Day)
    val after = names(dir)
    println(s"[T2] 字节 LRU before=$before after=${after.size}（上限 3000B / 每条 1000B ⇒ 留最新 3 条）")
    assertEquals(after.size, 3, s"字节上限内只保留最新 3 条：$after")
    assert(!after.contains(thumb(f"${0}%032x", 480) + ".jpg"), "最旧条目必须被清")
    assert(!after.contains(thumb(f"${1}%032x", 480) + ".jpg"), "次旧条目必须被清")
    assert(after.contains(thumb(f"${4}%032x", 480) + ".jpg"), "最新条目必须保留")
    // 触达面（LRU）：cached 命中刷新 mtime ⇒ 原先最旧的 2 变成「最近用过」，淘汰换成 3/4。
    assert(NfThumb.cached(dir, thumb(f"${2}%032x", 480)).isDefined, "命中 2")
    mk(dir, thumb(f"${5}%032x", 480) + ".jpg", 1000, now - 1000L)
    NfThumb.sweepWith(dir, 3000L, 30 * Day)
    val after2 = names(dir)
    assert(after2.contains(thumb(f"${2}%032x", 480) + ".jpg"), "刚命中的条目不得被清（LRU 触达）")
    assert(after2.size <= 3, s"总量不得超过字节上限：${after2.size}")
  }

  test("T3 内容寻址联动：文件名 = thumbCid(cid,w)，同键幂等、异 w 分立、过期 cid 被清") {
    val dir = freshDir()
    val a = NfThumb.store(dir, thumb(Cid, 480), Array.fill[Byte](20)(1), "jpg")
    val b = NfThumb.store(dir, thumb(Cid, 480), Array.fill[Byte](20)(1), "jpg")
    val c = NfThumb.store(dir, thumb(Cid, 1280), Array.fill[Byte](20)(1), "jpg")
    println(s"[T3] 文件名 a=${a.last} c=${c.last} 同键再落盘后目录条目=${names(dir).size}")
    assertEquals(a.last, thumb(Cid, 480) + ".jpg")
    assertEquals(b.last, a.last, "同 (cid,w) 必须同文件（幂等，不另起一份）")
    assertEquals(c.last, thumb(Cid, 1280) + ".jpg")
    assert(thumb(Cid, 480) != thumb(Cid, 1280), "异 w 必须异身份")
    assertEquals(names(dir).size, 2, s"(cid,480) 与 (cid,1280) 各一份：${names(dir)}")
    assert(NfThumb.cached(dir, thumb(Cid, 480)).isDefined, "命中面必须找得到")
    assert(NfThumb.cached(dir, thumb("f" * 32, 480)).isEmpty, "未落过盘的 cid 必须未命中")
    // cid 联动：源件内容变 ⇒ cid 变 ⇒ 旧 thumbCid 条目成为过期件，被年龄腿清掉，
    // 而「当前 cid」的条目（刚落盘）保留 —— 淘汰面按内容身份自然收口。
    Files.setLastModifiedTime(
      (dir / (thumb(Cid, 480) + ".jpg")).toNIO,
      FileTime.fromMillis(System.currentTimeMillis() - 40 * Day)
    )
    NfThumb.store(dir, thumb(Cid, 1280), Array.fill[Byte](20)(1), "jpg")
    assert(!names(dir).contains(thumb(Cid, 480) + ".jpg"), "过期 cid 的缩略必须被清")
    assert(names(dir).contains(thumb(Cid, 1280) + ".jpg"), "当前 cid 的缩略必须保留")
  }

  test("T4 布局：默认缓存目录 = <dataRoot>/cache/nf-thumb") {
    val p = NfThumb.defaultCacheDir
    println(s"[T4] defaultCacheDir=$p")
    assertEquals(p.last, "nf-thumb")
    assertEquals((p / os.up).last, "cache")
  }

  test("T5 年龄 + 字节两腿组合：过期件先清，再按字节上限保最新（边界真读数）") {
    val dir = freshDir()
    val now = System.currentTimeMillis()
    // 2 条 31 天前（过期）+ 3 条新件（各 1000B）；maxBytes=2500 ⇒ 过期清掉，再留最新 2 条。
    mk(dir, thumb("a" * 32, 480) + ".jpg", 1000, now - 31 * Day)
    mk(dir, thumb("b" * 32, 480) + ".jpg", 1000, now - 31 * Day)
    for i <- 0 until 3 do mk(dir, thumb(f"$i%032x", 480) + ".jpg", 1000, now - (3 - i) * 1000L)
    NfThumb.sweepWith(dir, 2500L, 30 * Day)
    val after = names(dir)
    println(s"[T5] 组合腿 after=${after.size}（2 过期清掉 + 字节上限留最新 2 条）")
    assertEquals(after.size, 2, s"过期件清净且字节上限内保留最新 2 条：$after")
    assert(!after.contains(thumb("a" * 32, 480) + ".jpg"), "过期 a 必须被清")
    assert(after.contains(thumb(f"${2}%032x", 480) + ".jpg"), "最新条目必须保留")
    // store 到达路径仍会顺手清扫（真路径）：落盘后目录总字节 ≤ 默认上限且新件在。
    val stored = NfThumb.store(dir, thumb(Cid, 1280), Array.fill[Byte](64)(0x55), "jpg")
    assert(os.exists(stored), "store 落盘路径可用")
    assert(NfThumb.cached(dir, thumb(Cid, 1280)).isDefined, "落盘后可命中")
  }
end NfThumbSweepSpec
