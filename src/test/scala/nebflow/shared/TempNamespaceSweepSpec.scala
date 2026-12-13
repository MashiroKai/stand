package nebflow.shared

import munit.FunSuite

import java.nio.file.{Files, LinkOption, Path}
import java.util.concurrent.TimeUnit

/**
 * Bash 溢写日志治理批（作者拍板 2026-12-14）· [[TempNamespaceSweep]] +
 * [[EvidenceTemp.sweepOrphanProcessRoots]] spec。
 *
 * 中心契约（提案第 4 节验收 1–3 + Q3 口径）：
 *   - 命名空间隔离：只动 `stand-bash-` 前缀 + `.log` 后缀的**常规文件**与
 *     `stand-evidence-process-` 前缀目录；外来文件 / 异形名字 / 目录形态一律不碰；
 *   - 7 天 TTL：mtime 早于 TTL 前的回收，窗口内的保留；
 *   - 孤儿进程根：pid 已死 = 立即回收；pid 存活 / 无 pid 历史根 = 整树 7 天无人写
 *     才回收；**本进程自己的根无条件保留**（不误删本进程硬约束）；
 *   - 删除失败（Windows 文件占用）只告警不抛，不拖垮整轮清扫。
 *
 * 隔离纪律：与 EvidenceTempSpec 同款——beforeEach 把 `java.io.tmpdir` 系统属性换到
 * 隔离临时目录（sweep 经 tempRoot 动态读该属性），测试绝不触碰真实 D:\stand-tmp。
 */
class TempNamespaceSweepSpec extends FunSuite:

  private var originalTemp: String = ""
  private var isolatedTemp: Path = Path.of(".")

  override def beforeEach(context: BeforeEach): Unit =
    originalTemp = System.getProperty("java.io.tmpdir")
    isolatedTemp = Files.createTempDirectory("temp-namespace-sweep-spec-")
    System.setProperty("java.io.tmpdir", isolatedTemp.toString)

  override def afterEach(context: AfterEach): Unit =
    System.setProperty("java.io.tmpdir", originalTemp)
    deleteTree(isolatedTemp)

  private def backdateDays(p: Path, daysAgo: Double): Unit =
    val ms = System.currentTimeMillis() - (daysAgo * 24 * 3600 * 1000L).toLong
    Files.setLastModifiedTime(p, java.nio.file.attribute.FileTime.from(ms, TimeUnit.MILLISECONDS))

  private def backdateTree(root: Path, daysAgo: Double): Unit =
    val walk = Files.walk(root)
    try
      walk.forEach { p =>
        try backdateDays(p, daysAgo)
        catch case _: Throwable => ()
      }
    finally walk.close()

  private def deleteTree(root: Path): Unit =
    if Files.exists(root) then
      val walk = Files.walk(root)
      try walk.sorted(java.util.Comparator.reverseOrder[Path]()).forEach(p => Files.deleteIfExists(p))
      finally walk.close()

  private def exists(name: String): Boolean =
    Files.exists(isolatedTemp.resolve(name), LinkOption.NOFOLLOW_LINKS)

  // ── A1：stand-bash-*.log 的命名空间隔离 + 7 天 TTL ──────────────────────

  test("A1: expired stand-bash-*.log swept; fresh / foreign-named / wrong-suffix / directory entries untouched") {
    // 8 天前的溢写文件 → 回收
    val expired = isolatedTemp.resolve("stand-bash-1796208497563-abcd1234ef56.log")
    Files.writeString(expired, "stale build log")
    backdateDays(expired, 8.0)
    // 6 天前 → 窗口内，保留
    val fresh = isolatedTemp.resolve("stand-bash-1796948324048-abcd1234ef56.log")
    Files.writeString(fresh, "recent build log")
    backdateDays(fresh, 6.0)
    // 外来文件（同目录、同样旧）→ 命名空间外，一字节不动
    val foreign = isolatedTemp.resolve("someone-elses-tool-20200101.log")
    Files.writeString(foreign, "foreign")
    backdateDays(foreign, 8.0)
    // 异形名字（前缀对、后缀不对）→ 不动
    val wrongSuffix = isolatedTemp.resolve("stand-bash-1796208497563-abcd1234ef56.txt")
    Files.writeString(wrongSuffix, "not a spill file")
    backdateDays(wrongSuffix, 8.0)
    // 目录形态（名字像溢写文件但不是常规文件）→ 不动
    val dirLike = isolatedTemp.resolve("stand-bash-1796208497563-ffff0000aaaa.log")
    Files.createDirectories(dirLike)
    Files.writeString(dirLike.resolve("inner"), "not a regular file")
    backdateDays(dirLike, 8.0)
    // 外来子目录树 → 顶层扫描不进入、不递归
    val foreignTree = isolatedTemp.resolve("unrelated-dir")
    Files.createDirectories(foreignTree)
    Files.writeString(foreignTree.resolve("old.txt"), "foreign tree")
    backdateDays(foreignTree.resolve("old.txt"), 8.0)

    val report = TempNamespaceSweep.sweep()

    assertEquals(report.bashSpillFiles, 1, "恰好回收 1 个过期溢写文件")
    assert(!exists("stand-bash-1796208497563-abcd1234ef56.log"), "过期溢写文件应被回收")
    assert(exists("stand-bash-1796948324048-abcd1234ef56.log"), "TTL 窗口内的文件必须保留")
    assert(exists("someone-elses-tool-20200101.log"), "外来文件绝不回收（命名空间纪律）")
    assert(exists("stand-bash-1796208497563-abcd1234ef56.txt"), "非 .log 后缀不是溢写文件，不动")
    assert(
      exists("stand-bash-1796208497563-ffff0000aaaa.log") && Files.isDirectory(dirLike, LinkOption.NOFOLLOW_LINKS),
      "目录形态（非常规文件）不动"
    )
    assert(exists("unrelated-dir/old.txt"), "外来子目录树不进入、不递归")
  }

  test("A2 (Q2 口径保持): 全文落盘口径不受清扫影响——刚写完的镜像 mtime 新鲜，不回收且内容原样") {
    val justWritten = isolatedTemp.resolve("stand-bash-1796948999999-cafe12345678.log")
    Files.writeString(justWritten, "x" * (1024 * 1024)) // 1MB 全文镜像
    val report = TempNamespaceSweep.sweep()
    assertEquals(report.bashSpillFiles, 0, "正在写 / 刚写完的文件 mtime 新鲜，绝不被清扫")
    assert(exists("stand-bash-1796948999999-cafe12345678.log"))
    assertEquals(Files.size(justWritten), (1024 * 1024).toLong, "全文落盘口径：文件内容一字节不动")
  }

  // ── 孤儿 evidence 进程根 ─────────────────────────────────────────────

  test(
    "orphan roots: dead-pid root swept immediately; live-pid / legacy fresh roots and shared legacy namespace kept"
  ) {
    // ① pid 已死（探测一个几乎不可能存活的 pid）→ 不限 mtime 立即回收
    val deadPid = 999_999_999L
    assume(ProcessHandle.of(deadPid).isEmpty, "test requires the probe pid to be unused on this host")
    val deadRoot = isolatedTemp.resolve(s"stand-evidence-process-$deadPid-deadbeef01")
    Files.createDirectories(deadRoot.resolve("someproj").resolve("batch-1").resolve("20261206"))
    Files.writeString(
      deadRoot.resolve("someproj/batch-1/20261206/manifest.json"),
      """{"createdAt":"2026-12-06T00:00:00Z"}"""
    )
    // git pack 工件形态（plugin-install 证据树实测形态）：只读文件——Windows 删除
    // 必须走「清只读位重试」路径（deleteTree），否则孤儿根永远清不动。
    val packFile = deadRoot.resolve("someproj/batch-1/20261206/repo/.git/objects/pack/pack-abc.idx")
    Files.createDirectories(packFile.getParent)
    Files.writeString(packFile, "pack data")
    packFile.toFile.setReadOnly()
    // 注意：内容 mtime 保持新鲜（故意不回拨）——死 pid 腿不依赖 mtime

    // ② pid 存活（当前进程）+ 内容新鲜 → 保留（不误删存活 Stand 进程的活跃根）
    val liveRoot = isolatedTemp.resolve(s"stand-evidence-process-${ProcessHandle.current.pid()}-cafe12345678")
    Files.createDirectories(liveRoot.resolve("proj").resolve("batch").resolve("20261213"))
    Files.writeString(liveRoot.resolve("proj/batch/20261213/manifest.json"), """{"createdAt":"2026-12-13T00:00:00Z"}""")

    // ③ 无 pid 的历史根 + 内容新鲜 → 保留（mtime 腿未到）
    val legacyFresh = isolatedTemp.resolve("stand-evidence-process-legacyfresh")
    Files.createDirectories(legacyFresh)
    Files.writeString(legacyFresh.resolve("payload"), "recent")
    backdateDays(legacyFresh.resolve("payload"), 1.0)
    backdateDays(legacyFresh, 1.0)

    // ③b 历史根的纯数字随机尾（无短横线、数值落在 Long 有界区）+ 内容新鲜 →
    //    必须按历史根走 mtime 腿保留——若误按 pid 解析（1149801001418468168 查无
    //    此进程）会整树误删活进程的根（本用例就是这颗回归钉）。
    val legacyDigitFresh = isolatedTemp.resolve("stand-evidence-process-1149801001418468168")
    Files.createDirectories(legacyDigitFresh)
    Files.writeString(legacyDigitFresh.resolve("payload"), "live process root")
    backdateDays(legacyDigitFresh.resolve("payload"), 1.0)
    backdateDays(legacyDigitFresh, 1.0)

    // ④ 无 pid 的历史根 + 整树 8 天无人写 → 回收（mtime 腿）
    val legacyStale = isolatedTemp.resolve("stand-evidence-process-legacystale")
    Files.createDirectories(legacyStale.resolve("proj").resolve("batch").resolve("20200101"))
    Files.writeString(
      legacyStale.resolve("proj/batch/20200101/manifest.json"),
      """{"createdAt":"2020-01-01T00:00:00Z"}"""
    )
    backdateTree(legacyStale, 8.0)

    // ⑤ 共享遗留命名空间（非 process 根）→ 命名空间外，一字节不动
    val sharedLegacy = isolatedTemp.resolve("stand-evidence")
    Files.createDirectories(sharedLegacy)
    Files.writeString(sharedLegacy.resolve("old"), "shared legacy namespace")
    backdateDays(sharedLegacy.resolve("old"), 8.0)

    val report = TempNamespaceSweep.sweep()

    assertEquals(report.evidenceOrphanRoots, 2, "死 pid 根 + 整树过期的历史根被回收")
    assert(!exists(s"stand-evidence-process-$deadPid-deadbeef01"), "pid 已死 ⇒ 孤儿根立即回收（不限 mtime）")
    assert(exists(s"stand-evidence-process-${ProcessHandle.current.pid()}-cafe12345678"), "存活 pid 的根绝不误删")
    assert(exists("stand-evidence-process-legacyfresh"), "历史根内容新鲜（<7 天）保留")
    assert(exists("stand-evidence-process-1149801001418468168"), "纯数字历史根不按 pid 解析（误判会误删活根）")
    assert(!exists("stand-evidence-process-legacystale"), "历史根整树 7 天无人写 ⇒ 回收")
    assert(exists("stand-evidence/old"), "共享遗留命名空间不是 process 根，绝不触碰")
  }

  test("own process root is NEVER swept even when fully stale (不误删本进程硬约束)") {
    // 本进程真实建根 + 批次，然后把整树回拨 8 天——孤儿清扫必须无条件跳过自己的根
    // （批次级过期回收是 EvidenceTemp.sweep 的既有语义，不在本批范围）。
    val batch = EvidenceTemp.createBatch("temp-namespace-sweep-spec", "own-root-probe")
    // createBatch 返回 <root>/<project>/<batch>/<date>；root = 再上三层
    val rootPath = batch.getParent.getParent.getParent
    backdateTree(rootPath, 8.0)

    val report = TempNamespaceSweep.sweep()
    assertEquals(report.evidenceOrphanRoots, 0, "本进程自己的根无条件保留（哪怕整树 8 天无人写）")
    assert(Files.exists(rootPath, LinkOption.NOFOLLOW_LINKS), "本进程根必须原样存活")
    assert(Files.exists(batch.resolve("manifest.json"), LinkOption.NOFOLLOW_LINKS), "批次内容不被孤儿清扫触碰")
  }

  // ── 删除失败只告警不抛（提案验收 3）─────────────────────────────────

  test("delete failure (Windows file lock) is absorbed: sweep completes, file kept, no throw") {
    val lockedName = isolatedTemp.resolve("stand-bash-1796208497563-locked0aa.log")
    Files.writeString(lockedName, "held open by another handle")
    backdateDays(lockedName, 8.0)
    // 随机访问句柄（Windows 下 CreateFile 不带 FILE_SHARE_DELETE）⇒ 删除真正被占用；
    // NIO FileChannel 默认带 FILE_SHARE_DELETE，占用不住——所以必须走 RandomAccessFile。
    val held = new java.io.RandomAccessFile(lockedName.toFile, "rw")
    try
      val report = TempNamespaceSweep.sweep() // Windows 上删除被占用文件 → AccessDenied → 必须被吸收
      if sys.props.getOrElse("os.name", "").toLowerCase.contains("windows") then
        assertEquals(report.bashSpillFiles, 0, "Windows 文件被占用 ⇒ 回收失败计数为 0（不谎报）")
        assert(exists("stand-bash-1796208497563-locked0aa.log"), "删除失败的文件保留到下一轮")
      else assert(report.bashSpillFiles <= 1, "非 Windows 平台 unlink 可能成功——只要求不抛")
    finally
      held.close()
      ()
  }
end TempNamespaceSweepSpec
