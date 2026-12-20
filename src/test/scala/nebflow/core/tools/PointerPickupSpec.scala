package nebflow.core.tools

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import java.nio.file.Files
import java.nio.file.attribute.FileTime

/**
 * PointerPickup（v2.1 阶段 1 §C.2 按需取件的本地落盘单点）承重断言：
 *   - 落位 = `<dataRoot>/uploads/pickups/<pointerHash>/<消毒名>`（uploads 白名单
 *     子树——/api/nf-file 二进制腿可取回的锚）；
 *   - pointerHash = sha256(device|path) 前 16 hex（幂等键：同指针重取覆盖 + 消毒
 *     名防穿越）；
 *   - TTL 清扫与 CapturePull 同族（7 天、逐件删、空目录回收）。
 *
 * 执行模型纪律：副作用 `unsafeRunSync` 落定后走纯断言（munit-cats-effect 只跑
 * 测试体返回值——体中段落 assertIO 静默丢弃，见 FileTransferActionListSpec 注）。
 */
class PointerPickupSpec extends CatsEffectSuite:

  private var savedRoot: os.Path = null
  private var tmp: os.Path = null

  override def beforeEach(context: munit.BeforeEach): Unit =
    savedRoot = PathUtil.dataRoot
    tmp = os.Path(Files.createTempDirectory("nb-pickup"))
    PathUtil.setDataRoot(tmp)

  override def afterEach(context: munit.AfterEach): Unit =
    PathUtil.setDataRoot(savedRoot)
    os.remove.all(tmp)

  test("pointerHash: 16 hex chars, stable per (device,path), distinct across devices and paths") {
    val h1 = PointerPickup.pointerHash("dev-1", "/ws/a.txt")
    assertEquals(h1, PointerPickup.pointerHash("dev-1", "/ws/a.txt"))
    assertEquals(h1.length, 16)
    assert(h1.forall(c => c.isDigit || (c >= 'a' && c <= 'f')))
    assert(h1 != PointerPickup.pointerHash("dev-2", "/ws/a.txt"))
    assert(h1 != PointerPickup.pointerHash("dev-1", "/ws/b.txt"))
  }

  test("save lands under uploads/pickups/<hash>/<sanitized name>; same pointer re-fetch overwrites") {
    val f = PointerPickup.save("dev-1", "/remote/ws/report final?.txt", "v1".getBytes("UTF-8"))
    // 落位在 uploads 白名单子树（父链含 uploads/pickups；分隔符无关比较）。
    assert(
      f.toString
        .replace('\\', '/')
        .contains(s"uploads/pickups/${PointerPickup.pointerHash("dev-1", "/remote/ws/report final?.txt")}"),
      s"under uploads/pickups, got: $f"
    )
    // 非法字符消毒、名字取远端路径末段。
    assertEquals(f.last, "report_final_.txt")
    assertEquals(os.read(f), "v1")
    // 同指针重取 = 覆盖（缓存语义：新字节胜出）。
    val f2 = PointerPickup.save("dev-1", "/remote/ws/report final?.txt", "v2-longer".getBytes("UTF-8"))
    assertEquals(f2, f)
    assertEquals(os.read(f2), "v2-longer")
    // 不同指针 = 不同桶，互不干扰。
    val other = PointerPickup.save("dev-2", "/remote/ws/report final?.txt", "x".getBytes("UTF-8"))
    assert(other != f)
  }

  test("save writes a pointer note; pointerOfBucket reads it back (nf-ticket refetch 批)") {
    val f = PointerPickup.save("dev-1", "/remote/ws/a.png", "bytes".getBytes("UTF-8"))
    val bucket = PointerPickup.pointerHash("dev-1", "/remote/ws/a.png")
    // 注记在桶内、文件名固定；读回 = 原指针。
    val note = f / os.up / PointerPickup.NoteName
    assertEquals(os.exists(note), true)
    assertEquals(PointerPickup.pointerOfBucket(bucket), Some(PointerPickup.Pointer("dev-1", "/remote/ws/a.png")))
    // 无注记 / 坏桶 ⇒ None（该桶不可自动重取，不猜）。
    assertEquals(PointerPickup.pointerOfBucket("0123456789abcdef"), None)
  }

  test("save refuses traversal shapes by sanitization (no path separators survive in the name)") {
    val f = PointerPickup.save("dev-1", "/a/../../etc/passwd", "p".getBytes("UTF-8"))
    assertEquals(f.last, "passwd")
    assert(f.startsWith(PointerPickup.pickupsRoot / PointerPickup.pointerHash("dev-1", "/a/../../etc/passwd")))
  }

  test("pickupPlacement: recognizes <root>/<16hex>/<file>, refuses the note itself and non-bucket shapes") {
    val f = PointerPickup.save("dev-1", "/remote/ws/b.png", "b".getBytes("UTF-8"))
    val placement = PointerPickup.pickupPlacement(f.toNIO)
    assert(placement.isDefined, s"pickup file must be a placement: $f")
    assertEquals(placement.map(_._1), Some(PointerPickup.pointerHash("dev-1", "/remote/ws/b.png")))
    // 注记自己不是可重取落位。
    assertEquals(PointerPickup.pickupPlacement((f / os.up / PointerPickup.NoteName).toNIO), None)
    // 根 / 一级桶 / 三层深 / 非十六进制桶 ⇒ 都不是落位。
    assertEquals(PointerPickup.pickupPlacement(PointerPickup.pickupsRoot.toNIO), None)
    assertEquals(PointerPickup.pickupPlacement((PointerPickup.pickupsRoot / "deadbeefdeadbeef").toNIO), None)
    assertEquals(
      PointerPickup.pickupPlacement((PointerPickup.pickupsRoot / "deadbeefdeadbeef" / "sub" / "x.png").toNIO),
      None
    )
    assertEquals(
      PointerPickup.pickupPlacement((PointerPickup.pickupsRoot / "nothexdeadbeef!" / "x.png").toNIO),
      None
    )
  }

  test("sweepExpired removes only over-TTL files and prunes emptied pointer dirs") {
    val fresh = PointerPickup.save("dev-1", "/ws/fresh.txt", "keep".getBytes("UTF-8"))
    val stale = PointerPickup.save("dev-1", "/ws/stale.txt", "drop".getBytes("UTF-8"))
    // 本测试钉的是**目录回收**腿：摘掉注记（模拟 pre-note 存量桶），让 stale 的
    // 桶在字节被删后真正变空；注记存活性由下方专测承担。
    os.remove(stale / os.up / PointerPickup.NoteName)
    // 回拨 mtime 越过 TTL（7 天 + 1 分钟）。
    Files.setLastModifiedTime(
      stale.toNIO,
      FileTime.fromMillis(System.currentTimeMillis() - PointerPickup.PickupTtlMs - 60_000L)
    )
    val removed = PointerPickup.sweepExpired().unsafeRunSync()
    assertEquals(removed, 1)
    assertEquals(os.exists(stale), false)
    assertEquals(os.read(fresh), "keep")
    // 空掉的指针目录被回收，根保留。
    assertEquals(os.exists(stale / os.up), false)
    assertEquals(os.exists(PointerPickup.pickupsRoot), true)
  }

  test("sweepExpired keeps the pointer note (bytes expire, the pointer registration survives)") {
    val f = PointerPickup.save("dev-1", "/ws/keep-note.txt", "gone".getBytes("UTF-8"))
    val note = f / os.up / PointerPickup.NoteName
    assertEquals(os.exists(note), true)
    // 字节回拨越过 TTL——要被扫的就是它；注记拨得更老也不删（它就是登记面）。
    Files.setLastModifiedTime(
      f.toNIO,
      FileTime.fromMillis(System.currentTimeMillis() - PointerPickup.PickupTtlMs - 60_000L)
    )
    Files.setLastModifiedTime(
      note.toNIO,
      FileTime.fromMillis(System.currentTimeMillis() - PointerPickup.PickupTtlMs - 120_000L)
    )
    val removed = PointerPickup.sweepExpired().unsafeRunSync()
    assertEquals(removed, 1)
    assertEquals(os.exists(f), false)
    // 注记与桶都在 ⇒ 指针仍可问回（重取腿的前提）。
    assertEquals(os.exists(note), true)
    assertEquals(
      PointerPickup.pointerOfBucket(PointerPickup.pointerHash("dev-1", "/ws/keep-note.txt")),
      Some(PointerPickup.Pointer("dev-1", "/ws/keep-note.txt"))
    )
  }

  test("singleFlight: same-key concurrent calls share ONE execution; distinct keys run theirs") {
    import cats.syntax.all.*
    import scala.concurrent.duration.DurationInt
    val runs = new java.util.concurrent.atomic.AtomicInteger(0)
    val task = (IO.sleep(200.millis) *> IO(runs.incrementAndGet()).void)
      .as(Right(os.root): Either[String, os.Path])
    // 并发双腿：parTupled 同时开跑，200ms sleep 头保证两腿都落在共享窗内。
    val (a, b) =
      (PointerPickup.singleFlight("k-same", task), PointerPickup.singleFlight("k-same", task)).parTupled
        .unsafeRunSync()
    assertEquals(a, Right(os.root))
    assertEquals(b, Right(os.root))
    assertEquals(runs.get(), 1, "same key must share one execution")
    // 不同 key 各跑各的（shared 已被摘键 ⇒ 再来一轮是真执行）。
    PointerPickup.singleFlight("k-other", task).unsafeRunSync()
    assertEquals(runs.get(), 2)
  }

end PointerPickupSpec
