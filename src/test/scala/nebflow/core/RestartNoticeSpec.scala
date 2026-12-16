package nebflow.core

import cats.effect.IO
import munit.CatsEffectSuite
import nebflow.core.project.BootDispatcherWake
import nebflow.shared.{ContentBlock, Message, MessageRole}
import io.circe.JsonObject

class RestartNoticeSpec extends CatsEffectSuite:

  test("determineCause covers all branches in strict priority order") {
    val tActive = 1_700_000_000_000L
    val tBootAfter = tActive + 60_000L
    val tBootBefore = tActive - 60_000L

    val mkMarker =
      (cause: String) => BootDispatcherWake.ShutdownMarker(1, "graceful", tActive + 1000L, "old-boot", cause)
    val watchdog = WatchdogRestartNotice.Record(
      schemaVersion = 1,
      triggeredAt = "2026-12-04T18:00:00+08:00",
      stage = "Stage1",
      failCount = 3,
      oldPid = Some(1234L),
      newPid = None,
      exitClue = Some("FATAL"),
      crashLogPath = None,
      engineHome = None,
      port = Some(6138)
    )

    // 1. hotRestartActive -> Upgrade
    val cHot =
      RestartNotice.determineCause(None, Some(watchdog), Some(tBootAfter), Some(tActive), 999L, hotRestartActive = true)
    assert(cHot.isInstanceOf[RestartNotice.RestartCause.Upgrade])

    // 2. graceful shutdown markers
    assert(
      RestartNotice
        .determineCause(Some(mkMarker("upgrade:api")), Some(watchdog), Some(tBootAfter), Some(tActive), 999L)
        .isInstanceOf[RestartNotice.RestartCause.Upgrade]
    )
    assert(
      RestartNotice
        .determineCause(Some(mkMarker("manual-restart")), Some(watchdog), Some(tBootAfter), Some(tActive), 999L)
        .isInstanceOf[RestartNotice.RestartCause.ManualRestart]
    )
    assert(
      RestartNotice
        .determineCause(Some(mkMarker("manual-stop")), Some(watchdog), Some(tBootAfter), Some(tActive), 999L)
        .isInstanceOf[RestartNotice.RestartCause.ManualStop]
    )
    assert(
      RestartNotice
        .determineCause(Some(mkMarker("SIGINT/SIGTERM")), None, None, None, 999L)
        .isInstanceOf[RestartNotice.RestartCause.ManualStop]
    )
    assert(
      RestartNotice
        .determineCause(Some(mkMarker("other-clean")), None, None, None, 999L)
        .isInstanceOf[RestartNotice.RestartCause.Graceful]
    )

    // 3. no marker + watchdog -> Watchdog
    val cWd = RestartNotice.determineCause(None, Some(watchdog), Some(tBootAfter), Some(tActive), 999L)
    assert(cWd.isInstanceOf[RestartNotice.RestartCause.Watchdog])

    // 4. no marker + no watchdog + osBoot > lastActive -> PostBoot
    val cPost = RestartNotice.determineCause(None, None, Some(tBootAfter), Some(tActive), 999L)
    assert(cPost.isInstanceOf[RestartNotice.RestartCause.PostBoot])

    // 5. osBoot <= lastActive or missing -> Unknown
    val cUnk1 = RestartNotice.determineCause(None, None, Some(tBootBefore), Some(tActive), 999L)
    assert(cUnk1.isInstanceOf[RestartNotice.RestartCause.Unknown])
    val cUnk2 = RestartNotice.determineCause(None, None, None, Some(tActive), 999L)
    assert(cUnk2.isInstanceOf[RestartNotice.RestartCause.Unknown])
  }

  test("writeShutdownMarker & consumeShutdownMarker archive marker once and preserve recent specific cause") {
    val home = os.temp.dir(prefix = "restart-notice-marker")
    try
      RestartNotice.writeShutdownMarker(home, "old-boot", "manual-stop", at = 1_700_000_000_000L)
      // 10s 内不允许 SIGINT/SIGTERM 覆盖更具体的 manual-stop
      RestartNotice.writeShutdownMarker(
        home,
        "old-boot",
        "SIGINT/SIGTERM",
        at = 1_700_000_002_000L,
        overwriteIfRecent = false
      )
      val program = for
        first <- RestartNotice.consumeShutdownMarker(home, currentBootId = "new-boot")
        second <- RestartNotice.consumeShutdownMarker(home, currentBootId = "new-boot")
      yield (first, second)
      val (first, second) = program.unsafeRunSync()
      assertEquals(first.map(_.cause), Some("manual-stop"))
      assertEquals(second, None)
      assert(!os.exists(home / BootDispatcherWake.ShutdownMarkerFileName))
      assert(os.exists(RestartNotice.shutdownArchivePath(home)))
    finally os.remove.all(home)
  }

  test("shutdown marker carries parked/unparked lists; old-format marker (missing keys) decodes with empty lists") {
    val home = os.temp.dir(prefix = "restart-notice-parked")
    try
      RestartNotice.writeShutdownMarker(
        home,
        "old-boot",
        "hot-restart",
        at = 1_700_000_000_000L,
        parked = List("s-parked"),
        unparked = List("s-unparked")
      )
      val peeked = RestartNotice.peekShutdownMarker(home).unsafeRunSync()
      assertEquals(peeked.map(_.parked), Some(List("s-parked")))
      assertEquals(peeked.map(_.unparked), Some(List("s-unparked")))
      assert(os.exists(home / BootDispatcherWake.ShutdownMarkerFileName), "peek must not consume the marker")
      // 旧格式（无 parked/unparked 键）兼容：withDefaults 解码为 Nil
      os.write.over(
        home / BootDispatcherWake.ShutdownMarkerFileName,
        """{"v":1,"kind":"graceful","at":1700000000000,"bootId":"old-boot","cause":"manual-stop"}"""
      )
      val legacy = RestartNotice.consumeShutdownMarker(home, currentBootId = "new-boot").unsafeRunSync()
      assertEquals(legacy.map(_.cause), Some("manual-stop"))
      assertEquals(legacy.map(_.parked), Some(Nil))
      assertEquals(legacy.map(_.unparked), Some(Nil))
    finally os.remove.all(home)
  }

  test("BgTaskSnapshotEntry decodes the legacy 8-field snapshot with defaults; peek keeps the file for consume") {
    val home = os.temp.dir(prefix = "restart-notice-bgpeek")
    try
      os.write.over(
        RestartNotice.bgTasksInFlightPath(home),
        """[{"jobId":"job-legacy","sessionId":"s1","rootSessionId":"r1","description":"old","kind":"local","startedAtMs":1000,"persistent":false,"originLabel":"Nebula"}]"""
      )
      val program = for
        peeked <- RestartNotice.peekBgTasksInFlight(home, 5000L)
        stillThere <- IO(os.exists(RestartNotice.bgTasksInFlightPath(home)))
        consumed <- RestartNotice.consumeKilledBgTasks(home, 5000L)
      yield (peeked, stillThere, consumed)
      val (peeked, stillThere, consumed) = program.unsafeRunSync()
      assertEquals(peeked.map(_.jobId), List("job-legacy"))
      assertEquals(peeked.map(_.deviceName), List(""))
      assertEquals(peeked.map(_.origin), List("nebula"))
      assert(stillThere, "peek is read-only")
      assertEquals(consumed.map(_.jobId), List("job-legacy"))
    finally os.remove.all(home)
  }

  test("consumeKilledBgTasks filters out tasks from current boot and clears snapshot") {
    val home = os.temp.dir(prefix = "restart-notice-bg")
    try
      val entries = List(
        RestartNotice
          .BgTaskSnapshotEntry("job-old", "root-1", "root-1", "old build", "local", 1000L, persistent = false),
        RestartNotice.BgTaskSnapshotEntry(
          "job-new",
          "root-1",
          "root-1",
          "new build",
          "local",
          5000L,
          persistent = false
        )
      )
      RestartNotice.writeBgTasksInFlight(home, entries)
      val res = RestartNotice.consumeKilledBgTasks(home, currentStartedAtMs = 3000L).unsafeRunSync()
      assertEquals(res.map(_.jobId), List("job-old"))
      assert(!os.exists(RestartNotice.bgTasksInFlightPath(home)))
    finally os.remove.all(home)
  }

  test("isPlausibleOsBootTimeMs rejects null/boot≈now degenerate values and accepts a real boot time") {
    val now = 1_800_000_000_000L
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(0L, now), false)
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(-5L, now), false)
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(now, now), false) // calcBoot = now（TickCount64 空值退化）
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(now - 1_000L, now), false)
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(now - 59_000L, now), false)
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(now + 10_000L, now), false) // 未来钟差也不可信
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(now - 60_000L, now), true)
    assertEquals(RestartNotice.isPlausibleOsBootTimeMs(now - 10L * 24 * 3600_000L, now), true)
  }

  test(
    "boot=null / boot≈now never yields PostBoot; sane boot < lastActive stays Unknown; sane boot > lastActive keeps PostBoot"
  ) {
    val now = 1_800_000_000_000L
    val prevActive = now - 3_600_000L
    val bootAfterPrev = prevActive + 60_000L // now - 3_540_000：真实开机时间晚于上一实例活动
    val bootBeforePrev = prevActive - 60_000L

    // boot = null -> Unknown（不判 PostBoot）
    val cNull = RestartNotice.determineCause(None, None, None, Some(prevActive), 999L, nowMs = now)
    assert(cNull.isInstanceOf[RestartNotice.RestartCause.Unknown], cNull.toString)
    // boot ≈ now（Windows PowerShell 5.1 TickCount64=$null 的退化值）-> None -> Unknown
    for bad <- List(now, now - 5_000L, now + 10_000L) do
      val c = RestartNotice.determineCause(None, None, Some(bad), Some(prevActive), 999L, nowMs = now)
      assert(!c.isInstanceOf[RestartNotice.RestartCause.PostBoot], s"boot=$bad must not be PostBoot: $c")
      assert(c.isInstanceOf[RestartNotice.RestartCause.Unknown], c.toString)
    // 正常 boot < lastActive -> 维持原判 Unknown（进程被强杀/JVM 崩溃）
    val cBefore = RestartNotice.determineCause(None, None, Some(bootBeforePrev), Some(prevActive), 999L, nowMs = now)
    assert(cBefore.isInstanceOf[RestartNotice.RestartCause.Unknown], cBefore.toString)
    assert(cBefore.evidence.contains("不晚于上一实例最后活动"), cBefore.evidence)
    // 正常 boot > lastActive 且无崩溃旁证 -> 维持原判 PostBoot
    val cAfter = RestartNotice.determineCause(None, None, Some(bootAfterPrev), Some(prevActive), 999L, nowMs = now)
    assert(cAfter.isInstanceOf[RestartNotice.RestartCause.PostBoot], cAfter.toString)
  }

  test("watchdog relaunch record / JVM crash evidence outranks PostBoot when watchdog notice file is missing") {
    val now = 1_800_000_000_000L
    val prevActive = now - 3_600_000L
    val bootAfterPrev = prevActive + 60_000L // 旧逻辑会落 PostBoot

    val wdEv = RestartNotice.RelaunchEvidence(watchdogRelaunchAtMs = Some(now - 120_000L))
    val cWd = RestartNotice
      .determineCause(None, None, Some(bootAfterPrev), Some(prevActive), 999L, relaunchEvidence = wdEv, nowMs = now)
    assert(cWd.isInstanceOf[RestartNotice.RestartCause.WatchdogRelaunch], cWd.toString)
    assert(!cWd.label.contains("蓝屏"), cWd.label)

    val crashEv = RestartNotice.RelaunchEvidence(
      jvmCrashDetail = Some("daemon.out.old: Terminating due to java.lang.OutOfMemoryError: Java heap space")
    )
    val cCrash = RestartNotice.determineCause(
      None,
      None,
      Some(bootAfterPrev),
      Some(prevActive),
      999L,
      relaunchEvidence = crashEv,
      nowMs = now
    )
    assert(cCrash.isInstanceOf[RestartNotice.RestartCause.JvmCrashRelaunch], cCrash.toString)
    assert(!cCrash.label.contains("蓝屏"), cCrash.label)
    assert(cCrash.evidence.contains("OutOfMemoryError"), cCrash.evidence)

    // 即使 boot 不可信（None/≈now），崩溃旁证仍可定性为非整机重启
    val cCrashBadBoot = RestartNotice.determineCause(
      None,
      None,
      Some(now),
      Some(prevActive),
      999L,
      relaunchEvidence = crashEv,
      nowMs = now
    )
    assert(cCrashBadBoot.isInstanceOf[RestartNotice.RestartCause.JvmCrashRelaunch], cCrashBadBoot.toString)
  }

  test("collectRelaunchEvidence reads watchdog stage1 history and JVM OOM markers; clean root stays empty") {
    val home = os.temp.dir(prefix = "restart-notice-evidence")
    try
      // 用真实时钟：hs_err 文件 mtime 是实际写盘时间，需落进证据窗
      val nowReal = System.currentTimeMillis()
      val prevActive = nowReal - 30_000L
      val started = nowReal + 30_000L
      os.makeDir.all(home / "logs" / "guard")

      // 干净数据根 -> 无旁证
      val clean = RestartNotice.collectRelaunchEvidence(home, Some(prevActive), started).unsafeRunSync()
      assertEquals(clean, RestartNotice.RelaunchEvidence.empty)

      // 看门狗 Stage1 拉起历史（epoch 秒）落在窗内 -> WatchdogRelaunch 旁证
      val wdSec = (prevActive + 30_000L) / 1000L
      os.write.over(RestartNotice.watchdogStage1HistoryPath(home), s"$wdSec\n")
      val wd = RestartNotice.collectRelaunchEvidence(home, Some(prevActive), started).unsafeRunSync()
      assertEquals(wd.watchdogRelaunchAtMs, Some(wdSec * 1000L))
      assertEquals(wd.jvmCrashDetail, None)
      // 窗外的陈旧拉起记录不算
      val staleSec = (prevActive - 3_600_000L) / 1000L
      os.write.over(RestartNotice.watchdogStage1HistoryPath(home), s"$staleSec\n")
      assertEquals(
        RestartNotice.collectRelaunchEvidence(home, Some(prevActive), started).unsafeRunSync(),
        RestartNotice.RelaunchEvidence.empty
      )
      os.remove(RestartNotice.watchdogStage1HistoryPath(home))

      // daemon.out.old 的 JVM OOM 终止行 -> JVM 崩溃旁证
      os.write.over(
        home / "logs" / "daemon.out.old",
        "some info line\njava.lang.OutOfMemoryError: Java heap space\n" +
          "Dumping heap to C:\\tmp\\java_pid1.hprof ...\n" +
          "Terminating due to java.lang.OutOfMemoryError: Java heap space\n"
      )
      val crash = RestartNotice.collectRelaunchEvidence(home, Some(prevActive), started).unsafeRunSync()
      assert(crash.watchdogRelaunchAtMs.isEmpty, crash.toString)
      assert(
        crash.jvmCrashDetail.exists(d =>
          d.contains("daemon.out.old") && (d.contains("OutOfMemoryError") || d.contains("Dumping heap"))
        ),
        crash.toString
      )

      // 日志无标记但窗口内有 hs_err_pid*.log -> 也算 JVM 崩溃旁证
      os.write.over(home / "logs" / "daemon.out.old", "normal line\n")
      os.makeDir.all(home / "logs" / "jvm")
      os.write.over(
        home / "logs" / "jvm" / "hs_err_pid123.log",
        "# A fatal error has been detected by the Java Runtime Environment:\n"
      )
      val hsErr = RestartNotice.collectRelaunchEvidence(home, Some(prevActive), started).unsafeRunSync()
      assert(hsErr.jvmCrashDetail.exists(_.contains("hs_err_pid123.log")), hsErr.toString)
    finally os.remove.all(home)
  }

  test(
    "ResumeHandoff.rollbackToCheckpoint handles clean history, single crash, consecutive crashes, and unrecoverable prefix"
  ) {
    val u1 = Message(MessageRole.User, Left("step 1"))
    val a1 = Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("c1", "Read", JsonObject.empty))))
    val r1 = Message(MessageRole.User, Right(List(ContentBlock.ToolResult("c1", "ok"))))
    val a1Done = Message(MessageRole.Assistant, Left("step 1 done"))

    // clean
    val cleanRb = ResumeHandoff.rollbackToCheckpoint(List(u1, a1, r1, a1Done))
    assertEquals(cleanRb.rolledBack, false)
    assertEquals(cleanRb.verifiedMessages.size, 4)

    // crash 1: dangling Bash call
    val a2Dangling = Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("c2", "Bash", JsonObject.empty))))
    val rb1 = ResumeHandoff.rollbackToCheckpoint(List(u1, a1, r1, a1Done, a2Dangling))
    assertEquals(rb1.rolledBack, true)
    assertEquals(rb1.verifiedMessages, List(u1, a1, r1, a1Done))
    assertEquals(rb1.droppedCount, 1)
    assertEquals(rb1.unresolvedTools, List(("Bash", "c2")))
    val notice1 = ResumeHandoff.formatCheckpointRollbackNotice(rb1)
    assert(notice1.contains("Bash"))
    assert(notice1.contains("c2"))

    // consecutive crash 2: resumed from rb1.verifiedMessages, completed c2, then crashed on Edit c3
    val u2 = Message(MessageRole.User, Left(notice1))
    val a2Ok = Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("c2b", "Bash", JsonObject.empty))))
    val r2Ok = Message(MessageRole.User, Right(List(ContentBlock.ToolResult("c2b", "ok"))))
    val a3Dangling = Message(MessageRole.Assistant, Right(List(ContentBlock.ToolUse("c3", "Edit", JsonObject.empty))))
    val rb2 = ResumeHandoff.rollbackToCheckpoint(rb1.verifiedMessages ++ List(u2, a2Ok, r2Ok, a3Dangling))
    assertEquals(rb2.rolledBack, true)
    assertEquals(rb2.verifiedMessages, rb1.verifiedMessages ++ List(u2, a2Ok, r2Ok))
    assertEquals(rb2.unresolvedTools, List(("Edit", "c3")))

    // unrecoverable: first message itself is dangling
    val rbUnrec = ResumeHandoff.rollbackToCheckpoint(List(a2Dangling))
    assertEquals(rbUnrec.rolledBack, true)
    assertEquals(rbUnrec.verifiedMessages, Nil)
  }

end RestartNoticeSpec
