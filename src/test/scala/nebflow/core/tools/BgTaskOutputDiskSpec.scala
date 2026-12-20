package nebflow.core.tools

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import munit.FunSuite

import java.nio.file.Files

/**
 * 后台任务输出查看补全批（作者令 2026-10-25 需求④「本地任务输出落盘 + 记录
 * 路径」）· [[BgTaskOutputDisk]] 纯文件面 spec（temp dir 注入，零全局态）。
 *
 * 中心契约：
 *   - 行追加写（cap 超限停写 + truncated 记账；写失败静默降级）；
 *   - meta 原子落盘（temp+move）与读回（缺文件/损坏 = None）；
 *   - log 切片读与内存读同协议（字节游标 + 行对齐 + nextOffset + 到尾旗标）；
 *   - sweep 成对保留最近 N 对（观测面 pairCount 可断言）。
 */
class BgTaskOutputDiskSpec extends FunSuite:

  private def tmpDir(): os.Path =
    os.Path(Files.createTempDirectory("bg-output-disk-spec").toRealPath().toString)

  // ── LogWriter：行追加 + cap 停写 ─────────────────────────────────────

  test("LogWriter appends lines; bytesWritten counts line bytes (+newline)") {
    val dir = tmpDir()
    try
      val w = new BgTaskOutputDisk.LogWriter(BgTaskOutputDisk.logPath(dir, "j1"), capBytes = 1024 * 1024)
      w.writeLine("hello")
      w.writeLine("world 二") // 多字节行同口径（UTF-8 长度 + 1）
      w.flushClose()
      val content = os.read(BgTaskOutputDisk.logPath(dir, "j1"))
      assertEquals(content, "hello\nworld 二\n")
      val expect = "hello".getBytes.length + 1 + "world 二".getBytes.length + 1
      assertEquals(w.bytesWritten, expect.toLong)
      assert(!w.persistTruncated)
    finally os.remove.all(dir)
  }

  test("LogWriter cap: stops writing past the cap and marks persistTruncated") {
    val dir = tmpDir()
    try
      val w = new BgTaskOutputDisk.LogWriter(BgTaskOutputDisk.logPath(dir, "j2"), capBytes = 10)
      w.writeLine("line-1") // 7 bytes ≤ 10
      w.writeLine("line-2") // 越限 → 停写 + truncated
      val stopped = w.persistTruncated
      w.writeLine("line-3") // 停写后 no-op
      w.flushClose()
      assert(stopped, "cap 超限必须置 truncated")
      assert(w.persistTruncated)
      val content = os.read(BgTaskOutputDisk.logPath(dir, "j2"))
      assert(!content.contains("line-3"), "停写后不得再落行")
    finally os.remove.all(dir)
  }

  // ── meta：原子写 + 读回 ──────────────────────────────────────────────

  test("meta round-trips (writeMeta/readMeta); missing = None") {
    val dir = tmpDir()
    try
      assertEquals(BgTaskOutputDisk.readMeta(dir, "nope"), None)
      val meta = BgTaskOutputDisk.Meta(
        jobId = "j3",
        status = "completed",
        exitCode = Some(3),
        errorHint = Some("boom"),
        startedAtMs = Some(111L),
        finishedAtMs = Some(222L),
        description = Some("desc"),
        totalBytes = 456L,
        totalLines = 12L,
        headDropped = true,
        persistTruncated = false,
        kind = Some("local"),
        deviceName = None,
        outputPath = Some("/data/bg-task-logs/j3.log")
      )
      BgTaskOutputDisk.writeMeta(dir, meta)
      val back = BgTaskOutputDisk.readMeta(dir, "j3")
      assertEquals(back, Some(meta))
      // 无残留 temp 文件（原子 move 收口）
      assertEquals(os.list(dir).filter(_.last.endsWith(".tmp")).size, 0)
    finally os.remove.all(dir)
    end try
  }

  // ── readSlice：字节游标 + 行对齐 ─────────────────────────────────────

  test("readSlice: offset semantics mirror the in-memory buffer (line-aligned, nextOffset, eof flag)") {
    val dir = tmpDir()
    try
      val w = new BgTaskOutputDisk.LogWriter(BgTaskOutputDisk.logPath(dir, "j4"))
      w.writeLine("alpha")
      w.writeLine("beta")
      w.writeLine("gamma")
      w.flushClose()
      // offset=0 全量
      val all = BgTaskOutputDisk.readSlice(dir, "j4", 0L).get
      assertEquals(all._1, "alpha\nbeta\ngamma\n")
      assertEquals(all._2, ("alpha\nbeta\ngamma\n".getBytes.length).toLong)
      assertEquals(all._3, true)
      // offset 落在行中（跳过 "al"）→ 对齐到下一行首
      val mid = BgTaskOutputDisk.readSlice(dir, "j4", 2L).get
      assertEquals(mid._1, "beta\ngamma\n")
      // offset 越过末尾 = 空且到尾
      val past = BgTaskOutputDisk.readSlice(dir, "j4", 10_000L).get
      assertEquals(past._1, "")
      assertEquals(past._3, true)
    finally os.remove.all(dir)
    end try
  }

  test("readSlice: missing log = None (meta-only tasks serve empty output at the store layer)") {
    val dir = tmpDir()
    try assertEquals(BgTaskOutputDisk.readSlice(dir, "nope", 0L), None)
    finally os.remove.all(dir)
  }

  // ── sweep：成对保留最近 N 对 ────────────────────────────────────────

  test("sweep keeps the newest N pairs (log+meta deleted together)") {
    val dir = tmpDir()
    try
      // 造 5 对 + 1 孤儿 log；保留 3 对 ⇒ 最旧 2 对（log+meta）与孤儿一起消亡。
      for i <- 1 to 5 do
        val id = s"sw-$i"
        os.write.over(BgTaskOutputDisk.logPath(dir, id), s"content-$i\n", createFolders = true)
        // 错开 mtime（同秒内 fs 时间戳粒度可能相同）
        Thread.sleep(5)
        BgTaskOutputDisk.writeMeta(dir, BgTaskOutputDisk.Meta(jobId = id, status = "completed"))
      os.write.over(BgTaskOutputDisk.logPath(dir, "orphan"), "orphan\n")
      Thread.sleep(5)
      BgTaskOutputDisk.writeMeta(dir, BgTaskOutputDisk.Meta(jobId = "orphan", status = "failed"))
      assertEquals(BgTaskOutputDisk.pairCount(dir), 6)

      BgTaskOutputDisk.sweep(dir, keep = 3)
      assertEquals(BgTaskOutputDisk.pairCount(dir), 3)
      // 最新的 3 对在（orphan 最后写 = 最新）
      assert(os.exists(BgTaskOutputDisk.metaPath(dir, "orphan")))
      assert(os.exists(BgTaskOutputDisk.logPath(dir, "orphan")))
      assert(os.exists(BgTaskOutputDisk.metaPath(dir, "sw-5")))
      assert(os.exists(BgTaskOutputDisk.logPath(dir, "sw-4")))
      // 最旧的消亡（成对）
      assert(!os.exists(BgTaskOutputDisk.metaPath(dir, "sw-1")))
      assert(!os.exists(BgTaskOutputDisk.logPath(dir, "sw-1")))
      assert(!os.exists(BgTaskOutputDisk.metaPath(dir, "sw-2")))
    finally os.remove.all(dir)
    end try
  }

  // ── Store 集成：落盘开启后的 round-trip（fillRemote + 落盘兜底读）──────

  test(
    "store round-trip with persistence on: fillRemote lands in memory AND on disk; read falls back to disk after retention miss"
  ) {
    val root = tmpDir()
    val dir = BgTaskOutputDisk.dir(root) // store 落在 <root>/bg-task-logs/
    try
      BgTaskOutputStore.enablePersistence(root)
      val id = s"store-disk-${System.nanoTime().toString.take(8)}"
      val origin =
        BgTaskOutputStore.Origin("remote", "KAI", "/c/Users/Kai/stand-win-test5.log", "[KAI] full test", 1234L)
      BgTaskOutputStore
        .fillRemote(id, "line A\nline B\n", "completed", Some(2), None, origin)
        .unsafeRunSync()
      // 内存读（留存区命中）：origin 面随读回
      val mem = BgTaskOutputStore.read(id, 0L).unsafeRunSync().get
      assertEquals(mem.status, "completed")
      assertEquals(mem.output, "line A\nline B\n")
      assertEquals(mem.exitCode, Some(2))
      assertEquals(mem.kind, Some("remote"))
      assertEquals(mem.deviceName, Some("KAI"))
      assertEquals(mem.outputPath, Some("/c/Users/Kai/stand-win-test5.log"))
      // 盘上面在（meta + log 成对）
      assert(os.exists(BgTaskOutputDisk.metaPath(dir, id)))
      assert(os.exists(BgTaskOutputDisk.logPath(dir, id)))
      // 直接构造「留存 miss」面：读一个只存在盘上的 jobId（meta 手工落，模拟
      // 引擎重启后的旧任务——内存表空，落盘兜底可回看）
      val orphanId = s"store-orphan-${System.nanoTime().toString.take(8)}"
      BgTaskOutputDisk.writeMeta(
        dir,
        BgTaskOutputDisk.Meta(
          jobId = orphanId,
          status = "failed",
          exitCode = None,
          errorHint = Some("old crash"),
          totalBytes = 5L,
          totalLines = 1L,
          kind = Some("local"),
          outputPath = Some(s"$dir/$orphanId.log")
        )
      )
      os.write.over(BgTaskOutputDisk.logPath(dir, orphanId), "oops\n", createFolders = true)
      val disk = BgTaskOutputStore.read(orphanId, 0L).unsafeRunSync().get
      assertEquals(disk.status, "failed")
      assertEquals(disk.output, "oops\n")
      assertEquals(disk.errorHint, Some("old crash"))
      assertEquals(disk.kind, Some("local"))
    finally os.remove.all(root)
    end try
  }

  // ── B·全链路脱敏（Bash 溢写治理批 · 作者拍板 2026-12-14）──────────────
  //
  // lineSink / fillRemote 入口单点过 SecretKeys.redactText：内存缓冲（面板回看）
  // 与 bg-task-logs 盘面同源脱敏——明文密钥不落盘、不进回看面。

  test("B: lineSink redacts memory buffer AND bg-task-logs disk log (no plaintext secret)") {
    val root = tmpDir()
    try
      // 套件内既有用例（store round-trip 等）可能已占住 persistDir 且未复位——先复位
      // 再开启，保证本用例的落盘目录确定性。
      BgTaskOutputStore.disablePersistenceForTest()
      BgTaskOutputStore.enablePersistence(root)
      val id = s"redact-sink-${System.nanoTime().toString.take(8)}"
      val buf = BgTaskOutputStore.open(id, None).unsafeRunSync()
      val sink = BgTaskOutputStore.lineSink(id, buf)
      sink("""{"apiKey" : "sk-SINK-SECRET-123456"}""")
      sink("refresh_token = sinktoken9876543210")
      sink("plain line stays")
      BgTaskOutputStore.finalizeTask(id, "completed", Some(0), None).unsafeRunSync()

      val mem = BgTaskOutputStore.read(id, 0L).unsafeRunSync().get
      assert(mem.output.contains("<redacted>"), s"内存缓冲必须脱敏: ${mem.output}")
      assert(!mem.output.contains("sk-SINK-SECRET"), "apiKey 明文进面板缓冲")
      assert(!mem.output.contains("sinktoken9876543210"), "refresh_token 明文进面板缓冲")
      assert(mem.output.contains("plain line stays"), "非敏感行不误伤")

      val disk = os.read(BgTaskOutputDisk.logPath(BgTaskOutputDisk.dir(root), id))
      assert(disk.contains("<redacted>"), s"bg-task-logs 盘面必须脱敏: ${disk.take(300)}")
      assert(!disk.contains("sk-SINK-SECRET"), "apiKey 明文落盘")
      assert(!disk.contains("sinktoken9876543210"), "refresh_token 明文落盘")
    finally
      BgTaskOutputStore.disablePersistenceForTest()
      os.remove.all(root)
    end try
  }

  test("B: fillRemote redacts the whole remote payload (memory AND disk)") {
    val root = tmpDir()
    try
      BgTaskOutputStore.disablePersistenceForTest() // 同上：先复位再开启
      BgTaskOutputStore.enablePersistence(root)
      val id = s"redact-fill-${System.nanoTime().toString.take(8)}"
      val origin = BgTaskOutputStore.Origin("remote", "KAI", "/c/remote/log", "[KAI] redact", 1234L)
      val payload = """{"apiKey" : "sk-FILL-SECRET-987654"}""" + "\nplain tail\n"
      BgTaskOutputStore.fillRemote(id, payload, "completed", Some(0), None, origin).unsafeRunSync()

      val mem = BgTaskOutputStore.read(id, 0L).unsafeRunSync().get
      assert(!mem.output.contains("sk-FILL-SECRET"), "远端全量灌账的明文进留存区")
      assert(mem.output.contains("<redacted>"))
      assert(mem.output.contains("plain tail"), "非敏感行不误伤")

      val disk = os.read(BgTaskOutputDisk.logPath(BgTaskOutputDisk.dir(root), id))
      assert(!disk.contains("sk-FILL-SECRET"), "远端全量灌账的明文落盘")
      assert(disk.contains("<redacted>"))
    finally
      BgTaskOutputStore.disablePersistenceForTest()
      os.remove.all(root)
    end try
  }

  // ── A1（bash overhaul T5，分发器裁定 2026-11-04）：通知面必须回可读绝对路径 ──
  //
  // 旧形态：`full output: background-tasks panel, job <id>` —— agent 在面板里翻不到，
  // 「全文在哪」这一格是空的。新形态：`BgTaskOutputStore.readableOutputPath(jobId)`
  // 给出该任务输出留存文件的**绝对路径**（存在才给）。本用例钉三件事：
  //   ① 路径是绝对路径；② 文件**确实存在**（不许给空地址）；③ 文件里真有全文。

  test("A1: the truncation marker names the job's output-retention file — absolute, existing, and readable") {
    val root = tmpDir()
    BgTaskOutputStore.enablePersistence(root) // 幂等：先到者赢（生产 Main.scala:157 同一调用点）
    val id = s"a1-pointer-${System.nanoTime().toString.take(8)}"
    val lines = (1 to 30).map(i => s"line-$i")
    val buf = BgTaskOutputStore.open(id, None).unsafeRunSync()
    val sink = BgTaskOutputStore.lineSink(id, buf)
    lines.foreach(sink)
    // 生产顺序：终态先落盘（flush + meta），通知负载在后。
    BgTaskOutputStore.finalizeTask(id, "completed", Some(0), None).unsafeRunSync()
    val built = BgNotifyPayload.completed("a1 pointer job", Some(0), Some(1234L), lines.mkString("\n"), "", id)
    val marker = built.payload.linesIterator
      .find(_.startsWith("[truncated:"))
      .getOrElse(fail(s"the payload must carry the truncation marker: ${built.payload.take(200)}"))
    val path = """full output: (.+)\]$""".r
      .findFirstMatchIn(marker)
      .map(_.group(1))
      .getOrElse(fail(s"the marker must name the full output (A1): $marker"))
    assert(java.nio.file.Paths.get(path).isAbsolute, s"the pointer must be an ABSOLUTE path, got: $path")
    assert(Files.isRegularFile(java.nio.file.Paths.get(path)), s"the pointer must name an EXISTING file, got: $path")
    assert(path.endsWith(s"$id.log"), s"the pointer must be this job's retention file, got: $path")
    val onDisk = os.read(os.Path(path))
    assert(
      onDisk.contains("line-1") && onDisk.contains("line-30"),
      s"the named file must hold the output, got: ${onDisk.take(120)}"
    )
  }

  test("meta pid/sessionId roundtrip + backward compatibility (old metas without the new keys decode fine)") {
    val dir = os.temp.dir()
    // 新字段 round-trip
    BgTaskOutputDisk.writeMeta(
      dir,
      BgTaskOutputDisk.Meta(jobId = "job-np", status = "running", pid = Some(777L), sessionId = Some("sess-np"))
    )
    val m = BgTaskOutputDisk.readMeta(dir, "job-np")
    assertEquals(m.flatMap(_.pid), Some(777L))
    assertEquals(m.flatMap(_.sessionId), Some("sess-np"))
    // 旧形态（新键缺席——历史 writer 以「全键 + null」落盘，缺新键即 None）不炸
    os.write.over(
      dir / "job-old.meta.json",
      """{"jobId":"job-old","status":"completed","exitCode":0,"errorHint":null,"startedAtMs":null,"finishedAtMs":null,"description":null,"totalBytes":0,"totalLines":0,"headDropped":false,"persistTruncated":false,"kind":null,"deviceName":null,"outputPath":null}"""
    )
    val old = BgTaskOutputDisk.readMeta(dir, "job-old")
    assertEquals(old.map(_.status), Some("completed"))
    assertEquals(old.flatMap(_.pid), None)
    assertEquals(old.flatMap(_.sessionId), None)
    // readTail：尾段截取 + 缺文件 None
    os.write.over(BgTaskOutputDisk.logPath(dir, "job-tail"), "head-1\nhead-2\ntail-line\n")
    assertEquals(BgTaskOutputDisk.readTail(dir, "job-tail").map(_.endsWith("tail-line")), Some(true))
    assertEquals(BgTaskOutputDisk.readTail(dir, "job-missing"), None)
  }
end BgTaskOutputDiskSpec
