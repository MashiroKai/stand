package nebflow.gateway

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.{FileChangesOffload, SessionStore}
import nebflow.shared.{JsonArrayStream, UiMessage}

import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.{AtomicBoolean, AtomicLong}

/**
 * Ledger #5496 Top1-session evidence runner (streaming, bounded memory).
 *
 * Operates ONLY on a copied `.ui.json` under the worktree scratch tmp dir. Measures:
 *  - wall time and peak used heap of the real startup shrink offload migration;
 *  - main file size before/after, sidecar count/bytes;
 *  - same historyPage outbound bytes before/after (byte identity).
 *
 * Invoke with:
 *   sbt -no-server --batch "Test / runMain nebflow.gateway.UiFileOffloadTop1Main \
 *     --sessions-dir <copySessionsDir> --sid <sid> --out <jsonPath>"
 */
object UiFileOffloadTop1Main:

  private def sha256File(path: os.Path): String =
    val md = MessageDigest.getInstance("SHA-256")
    val in = Files.newInputStream(path.toNIO)
    try
      val buf = new Array[Byte](1024 * 1024)
      var n = in.read(buf)
      while n >= 0 do
        if n > 0 then md.update(buf, 0, n)
        n = in.read(buf)
    finally in.close()
    md.digest().map(b => f"${b & 0xff}%02x").mkString

  private def sha256(s: String): String =
    MessageDigest
      .getInstance("SHA-256")
      .digest(s.getBytes(java.nio.charset.StandardCharsets.UTF_8))
      .map(b => f"${b & 0xff}%02x")
      .mkString

  private def usedHeapMB(): Double =
    java.lang.management.ManagementFactory.getMemoryMXBean.getHeapMemoryUsage.getUsed / (1024.0 * 1024.0)

  private def ms(sinceNanos: Long): Double = (System.nanoTime() - sinceNanos) / 1000000.0

  private def liveHeapMB(): Double =
    System.gc()
    // GC 落定等待：轮询堆读数至连续两次一致或 2s 截止（信号 + 截止，替代盲睡）
    val deadline = System.nanoTime() + 2_000_000_000L
    var prev = usedHeapMB()
    var cur = usedHeapMB()
    while cur != prev && System.nanoTime() < deadline do
      java.util.concurrent.locks.LockSupport.parkNanos(25_000_000L)
      prev = cur
      cur = usedHeapMB()
    cur

  private def maxHeapMB(): Double = Runtime.getRuntime.maxMemory() / (1024.0 * 1024.0)

  def main(args: Array[String]): Unit =
    val opts = args.grouped(2).collect { case Array(k, v) if k.startsWith("--") => k.stripPrefix("--") -> v }.toMap
    val sessionsDir = os.Path(opts("sessions-dir"))
    val sid = opts("sid")
    val outPath = os.Path(opts("out"))
    val ui = sessionsDir / s"$sid.ui.json"

    val totalStart = System.nanoTime()
    val initialSize = os.size(ui)
    val initialMtime = os.mtime(ui)
    val initialHash = sha256File(ui)

    // ── 1. pristine streaming scan (legacy inline form) ──────────────────────
    val scanStart = System.nanoTime()
    var total = 0
    var heavyRows = 0
    var sampleIdx = -1
    var sampleTs = Option.empty[Long]
    var sampleNode = Option.empty[String]
    var sampleGen = Option.empty[Long]
    val okScan = JsonArrayStream.foreach(ui) { j =>
      val idx = total
      total += 1
      if j.hcursor.get[String]("type").toOption.contains("user") then
        j.hcursor.downField("fileChanges").focus.foreach { fc =>
          if FileChangesOffload.hasHeavyFileChanges(fc) then
            heavyRows += 1
            if sampleIdx < 0 then
              sampleIdx = idx
              sampleTs = j.hcursor.get[Long]("timestamp").toOption
              sampleNode = fc.hcursor.get[String]("nodeId").toOption
              sampleGen = fc.hcursor.get[Long]("generatedAt").toOption
        }
    }
    assert(okScan, "pristine copy must be a valid JSON array")
    assert(sampleIdx >= 0, "copy must contain at least one heavy fileChanges row")

    val pageSize = 20
    val windowStart = math.max(0, sampleIdx - 5)
    val windowEnd = math.min(total, windowStart + pageSize)
    val windowLimit = windowEnd - windowStart
    var i2 = 0
    val pageRows = scala.collection.mutable.ListBuffer.empty[UiMessage]
    val okPage = JsonArrayStream.foreach(ui) { j =>
      val idx = i2
      i2 += 1
      if idx >= windowStart && idx < windowEnd then j.as[UiMessage].toOption.foreach(pageRows += _)
    }
    assert(okPage && pageRows.size == windowLimit, s"page extract failed: ${pageRows.size}/$windowLimit")
    val beforePageBytes =
      WsSessionChatHandlers.compactHistoryMessagesForWs(pageRows.toList, windowStart)._1.map(_.noSpaces)
    val beforePageSha = sha256(beforePageBytes.mkString("\n"))
    pageRows.clear()
    val scanMs = ms(scanStart)
    println(s"[top1] scan done rows=$total heavy=$heavyRows scanMs=${f"$scanMs%.0f"}")
    val untouchedAfterScan =
      os.size(ui) == initialSize && os.mtime(ui) == initialMtime && sha256File(ui) == initialHash
    assert(untouchedAfterScan, "pristine scan must not mutate the copied main file")

    // ── 2. real startup shrink migration on the copy ─────────────────────────
    val heapBefore = usedHeapMB()
    val peakCentiMB = new AtomicLong((heapBefore * 100).toLong)
    val sampling = new AtomicBoolean(true)
    val sampler = new Thread(() =>
      while sampling.get() do
        val cur = (usedHeapMB() * 100).toLong
        peakCentiMB.updateAndGet(p => math.max(p, cur))
        // 采样节流：parkNanos 可中断停等（sampling 标志 / interrupt = 真实信号），替代盲睡
        java.util.concurrent.locks.LockSupport.parkNanos(25_000_000L)
    )
    sampler.setDaemon(true)
    sampler.start()

    val shrinkStart = System.nanoTime()
    val store = SessionStore(sessionsDir, sessionsDir / os.up / "tasks")
    store.shrinkOversizedUiFilesForTest.unsafeRunSync()
    val shrinkMs = ms(shrinkStart)
    val peakHeapMB = peakCentiMB.get() / 100.0
    val heapAfterShrink = usedHeapMB()
    val liveAfterShrinkMB = liveHeapMB()
    println(s"[top1] shrink done shrinkMs=${f"$shrinkMs%.0f"} heapAfter=$heapAfterShrink liveAfter=$liveAfterShrinkMB")

    val afterSize = os.size(ui)
    val sidecarDir = FileChangesOffload.sidecarDir(sessionsDir, sid)
    val sidecarFiles =
      if os.exists(sidecarDir) then os.list(sidecarDir).filter(_.last.endsWith(".json")).toList else Nil
    val sidecarBytes = sidecarFiles.foldLeft(0L)((acc, p) => acc + os.size(p))
    var heavyAfter = 0
    val okAfterScan = JsonArrayStream.foreach(ui) { j =>
      if j.hcursor.get[String]("type").toOption.contains("user") then
        j.hcursor.downField("fileChanges").focus.foreach { fc =>
          if FileChangesOffload.hasHeavyFileChanges(fc) then heavyAfter += 1
        }
    }
    assert(okAfterScan && heavyAfter == 0, s"migration must remove inline heavy diff fields (heavyAfter=$heavyAfter)")

    // ── 3. same historyPage outbound after migration ─────────────────────────
    val afterPageStart = System.nanoTime()
    val store2 = SessionStore(sessionsDir, sessionsDir / os.up / "tasks2")
    val (pageAfter, totalAfter, offsetAfter, _) =
      store2.getHistoryPage(sid, windowLimit, Some(windowEnd)).unsafeRunSync()
    val afterPageMs = ms(afterPageStart)
    println(s"[top1] after page done ms=${f"$afterPageMs%.0f"}")
    val afterPageBytes = WsSessionChatHandlers.compactHistoryMessagesForWs(pageAfter, offsetAfter)._1.map(_.noSpaces)
    val afterPageSha = sha256(afterPageBytes.mkString("\n"))
    val pageIdentical = afterPageBytes == beforePageBytes
    assert(totalAfter == total, s"row count changed: $totalAfter != $total")
    assert(offsetAfter == windowStart, s"page offset changed: $offsetAfter != $windowStart")
    assert(pageIdentical, "historyPage outbound bytes diverged after migration")

    sampling.set(false)
    sampler.interrupt()
    val totalMs = ms(totalStart)
    val heapAfterPage = usedHeapMB()
    val liveAfterPageMB = liveHeapMB()

    val summary = Json.obj(
      "sessionId" -> sid.asJson,
      "initialSizeBytes" -> initialSize.asJson,
      "initialSizeMB" -> f"${initialSize / 1024.0 / 1024.0}%.2f".asJson,
      "afterSizeBytes" -> afterSize.asJson,
      "afterSizeMB" -> f"${afterSize / 1024.0 / 1024.0}%.2f".asJson,
      "totalRows" -> total.asJson,
      "heavyFileChangesRows" -> heavyRows.asJson,
      "sampleReceiptIndex" -> sampleIdx.asJson,
      "sampleReceiptTimestamp" -> sampleTs.asJson,
      "sampleNodeId" -> sampleNode.asJson,
      "sidecarFiles" -> sidecarFiles.size.asJson,
      "sidecarBytes" -> sidecarBytes.asJson,
      "sidecarMB" -> f"${sidecarBytes / 1024.0 / 1024.0}%.2f".asJson,
      "scanMs" -> f"$scanMs%.1f".asJson,
      "shrinkMs" -> f"$shrinkMs%.1f".asJson,
      "afterPageMs" -> f"$afterPageMs%.1f".asJson,
      "totalMs" -> f"$totalMs%.1f".asJson,
      "maxHeapMB" -> f"${maxHeapMB()}%.1f".asJson,
      "heapBeforeMB" -> f"$heapBefore%.1f".asJson,
      "heapAfterShrinkMB" -> f"$heapAfterShrink%.1f".asJson,
      "liveAfterShrinkMB" -> f"$liveAfterShrinkMB%.1f".asJson,
      "heapAfterPageMB" -> f"$heapAfterPage%.1f".asJson,
      "liveAfterPageMB" -> f"$liveAfterPageMB%.1f".asJson,
      "peakHeapUsedMB" -> f"$peakHeapMB%.1f".asJson,
      "mainUntouchedAfterScan" -> untouchedAfterScan.asJson,
      "page" -> Json.obj(
        "offset" -> windowStart.asJson,
        "limit" -> windowLimit.asJson,
        "beforeSha256" -> beforePageSha.asJson,
        "afterSha256" -> afterPageSha.asJson,
        "byteIdentical" -> pageIdentical.asJson
      )
    )
    os.makeDir.all(outPath / os.up)
    os.write.over(outPath, summary.spaces2)
    println(summary.spaces2)

  end main

end UiFileOffloadTop1Main
