package nebflow.core

import munit.FunSuite

import java.util.concurrent.{Callable, CountDownLatch, Executors, ThreadFactory, TimeUnit}
import java.util.concurrent.atomic.AtomicInteger
import nebflow.testsupport.TestWait
import scala.jdk.CollectionConverters.*

/**
 * 召回写锁争用回归（2026-12-14 作者裁定批：修 Stand「什么都加载不出来」）。
 *
 * == 病（生产线程快照 task-4831 证据）==
 *
 * `RecallEngine.writeLock` 是全进程唯一一把写锁，改前 `update` / `upsertSession` 把
 * **磁盘读**（`readSessionFile`：会话 JSON + 压缩快照，`RecallEngine.scala:284`）放在锁内，
 * 且每个会话的通知各换一次锁。实测：持锁者正在 `update` 的读盘段里时，48 个
 * `io-compute-blocker` 线程 BLOCKED 在 `upsertSession` 同一把锁上；而 UI 的历史加载腿
 * `queryChatSearch` 也同步走 `upsertSession`（改前 :1149）⇒ 一次慢读或一阵落盘高峰就把
 * 会话链路的通知与加载一起卡住。
 *
 * == 三道钉子 ==
 *
 *   1. 锁内无磁盘读：一个大会话的慢抽取在跑时，另一会话的**单条**通知不得等它（改前等满
 *      整段抽取，改后只付自己的锁内段）；
 *   2. 一阵落盘合批：24 个会话的增量入库合成一批 = 一次加锁 + 一次开库，而不是 24 次；
 *   3. 生产入口真的走合批：`MemoryRecallDaemon` 的通知工作纤维把待办 sid 一次性交出。
 *
 * 隔离纪律：每用例独立临时数据根，绝不触真实用户数据根。
 */
class RecallEngineLockContentionSpec extends FunSuite:

  override def munitTimeout: scala.concurrent.duration.FiniteDuration =
    scala.concurrent.duration.Duration(180, "s")

  private val T0: Long = 1764568800000L
  private val BigId = "nbtest-lock-big-0001"
  private val TinyCount = 24

  private def tinyId(i: Int): String = f"nbtest-lock-tiny-$i%04d"

  private def msgJson(role: String, text: String, ts: Long): String =
    s"""{"role":"$role","content":${io.circe.Json.fromString(text).noSpaces},"timestamp":$ts}"""

  private def sessionFile(root: os.Path, sid: String, lines: Seq[String]): Unit =
    os.write.over(root / "sessions" / s"$sid.json", "[" + lines.mkString(",") + "]", createFolders = true)

  private def seed(root: os.Path): Unit =
    val sessions = root / "sessions"
    os.makeDir.all(sessions)
    val ids = BigId +: (0 until TinyCount).map(tinyId)
    val entries = ids.map { id =>
      s"""{"agentName":"Nebula","id":"$id","name":"$id","createdAt":$T0,"updatedAt":$T0,"hasUnread":false}"""
    }
    os.write(sessions / "_index.json", s"""{"activeId":"$BigId","sessions":[${entries.mkString(",")}],"folders":[]}""")
    // 先给小文件建库（大会话内容随后放大，避免建库时就先吃一次慢读）
    sessionFile(root, BigId, Seq(msgJson("user", "大会话起点", T0)))
    (0 until TinyCount).foreach(i => sessionFile(root, tinyId(i), Seq(msgJson("user", s"小会话 $i 正文", T0))))
    val _ = RecallEngine.update(root, source = "spec")

  /**
   * 把大会话放大成「慢读」：主文件 12MB（真生产里大会话 JSON 就是这个量级）+ 400 个压缩
   * 快照（`iterSessionSources` 逐个读解析，内存占用小、耗时可控）。
   */
  private def inflateBig(root: os.Path, n: Int, textLen: Int, snapshots: Int): Unit =
    val unit = "聚变堆第一壁材料检索样本"
    val pad = unit * ((textLen / unit.length) + 1)
    sessionFile(root, BigId, (0 until n).map(i => msgJson("user", s"$i:${pad.take(textLen)}", T0 + 1000L + i)))
    val comp = root / "sessions" / BigId / "compaction"
    os.makeDir.all(comp)
    (0 until snapshots).foreach { i =>
      os.write(
        comp / f"2025113$i%02dT000000-before.json",
        "[" + (0 until 3).map(k => msgJson("user", s"快照 $i-$k 正文", T0 - 86400000L - i)).mkString(",") + "]"
      )
    }

  private def appendMessage(root: os.Path, sid: String, text: String, ts: Long): Unit =
    val p = root / "sessions" / s"$sid.json"
    val trimmed = os.read(p).trim.stripSuffix("]")
    os.write.over(p, s"$trimmed,${msgJson("user", text, ts)}]")

  /**
   * 给大会话制造新的待抽取工作量（2026-12-17 检索提速批：增量水位后，未变的
   * 旧主文件/旧压缩快照不再重读，所以用例必须先落一份新主消息 + 新压缩快照，
   * 「慢抽取」场景才真实存在——语义仍是「大文件解析在跑时别人不等锁」）。
   */
  private def touchBigWork(root: os.Path, tag: String): Unit =
    val unit = "聚变堆第一壁材料检索样本"
    val pad = unit * 400
    appendMessage(root, BigId, s"大会话慢读触发 $tag", T0 + 4000L)
    val comp = root / "sessions" / BigId / "compaction"
    os.makeDir.all(comp)
    os.write(
      comp / s"2025121700000$tag-before.json",
      "[" + (0 until 5000).map(k => msgJson("user", s"慢读快照 $tag-$k $pad", T0 + 500L + k)).mkString(",") + "]"
    )

  private def elapsedMs(f: => Unit): Long =
    val t = System.nanoTime()
    f
    (System.nanoTime() - t) / 1000000L

  private def withBigRoot(n: Int = 3000, textLen: Int = 4000, snapshots: Int = 100)(f: os.Path => Unit): Unit =
    val root = os.temp.dir(prefix = "nb-recall-lock-")
    try
      seed(root)
      inflateBig(root, n, textLen, snapshots)
      // 预热（JIT + 大会话这批消息先入库；此后该会话的 upsert 只剩「抽取」这一段）
      RecallEngine.upsertSession(root, BigId)
      RecallEngine.upsertSession(root, tinyId(0))
      f(root)
    finally os.remove.all(root)

  test("锁内无磁盘读：大会话慢抽取在跑时，另一会话的单条通知不等它") {
    withBigRoot() { root =>
      appendMessage(root, tinyId(1), "慢读期间的新消息", T0 + 5000L)
      touchBigWork(root, "1")
      val bigMs = elapsedMs(RecallEngine.upsertSession(root, BigId))
      val tinyAloneMs = elapsedMs(RecallEngine.upsertSession(root, tinyId(1)))
      appendMessage(root, tinyId(1), "慢读期间的第二条新消息", T0 + 6000L)
      touchBigWork(root, "2")

      val workers = new java.util.concurrent.CopyOnWriteArrayList[Thread]()
      val factory = new ThreadFactory:
        def newThread(r: Runnable): Thread =
          val t = new Thread(r, "recall-lock-worker")
          workers.add(t)
          t
      val pool = Executors.newFixedThreadPool(2, factory)
      try
        val bigTask = pool.submit(
          new Callable[Unit]:
            def call(): Unit = RecallEngine.upsertSession(root, BigId)
        )
        // 真信号：等大会话线程实际进入慢抽取（栈帧 extractPayload），而非固定睡 150ms。
        val enteredSlowRead = TestWait.until(15_000L, 5L) {
          var found = false
          val it = workers.iterator()
          while it.hasNext && !found do
            val t = it.next()
            found =
              try t.getStackTrace.exists(_.getMethodName == "extractPayload")
              catch case _: Throwable => false
          found
        }
        assert(enteredSlowRead, "大会话没有进入慢抽取段（planUpserts/extractPayload）")
        val tinyMs = pool
          .submit(
            new Callable[Long]:
              def call(): Long = elapsedMs(RecallEngine.upsertSession(root, tinyId(1)))
          )
          .get(180, TimeUnit.SECONDS)
        bigTask.get(180, TimeUnit.SECONDS)
        println(s"[recall-lock] bigExtract=${bigMs}ms tinyAlone=${tinyAloneMs}ms tinyDuringBigRead=${tinyMs}ms")
        assert(bigMs >= 100L, s"标定失败：大会话抽取只有 ${bigMs}ms，本用例的慢读场景没搭起来")
        assert(
          tinyMs * 3 <= bigMs,
          s"慢读把别的会话的通知卡住了：tinyDuringBigRead=${tinyMs}ms vs bigExtract=${bigMs}ms（锁内又有磁盘读？）"
        )
        // 召回结果不变：慢读期间那条消息必须已可检索
        RecallEngine.queryChatSearch(root, "慢读期间的第二条新消息") match
          case Left(e) => fail(s"queryChatSearch failed: $e")
          case Right(res) => assert(res.hits.exists(_.sid == tinyId(1)), "合批/慢读改动后该会话新消息必须已入库")
      finally pool.shutdownNow()
    }
  }

  test("一阵落盘合批：24 个会话一批 = 一次加锁 + 一次开库（不是 24 次）") {
    withBigRoot(n = 200, textLen = 200, snapshots = 0) { root =>
      val ids = (0 until TinyCount).map(tinyId)
      (0 until TinyCount).foreach(i => appendMessage(root, tinyId(i), s"合批新消息 $i", T0 + 7000L + i))
      // 逐个（改前生产形态）：24 次换锁
      val seqMs = elapsedMs(ids.foreach(sid => RecallEngine.upsertSession(root, sid)))
      // 合批（改后生产形态）：整批一次换锁
      (0 until TinyCount).foreach(i => appendMessage(root, tinyId(i), s"合批第二批 $i", T0 + 9000L + i))
      val batchMs = elapsedMs(RecallEngine.upsertSessions(root, ids))
      println(s"[recall-lock] burst(n=$TinyCount) sequential=${seqMs}ms batch=${batchMs}ms")
      assert(batchMs * 2 <= seqMs, s"合批没省下锁排队：batch=${batchMs}ms vs sequential=${seqMs}ms")
      // 一批里每条都得真落库（不许整批吞掉）
      RecallEngine.queryChatSearch(root, "合批第二批 7") match
        case Left(e) => fail(s"queryChatSearch failed: $e")
        case Right(res) => assert(res.hits.exists(_.sid == tinyId(7)), "合批内该会话新消息必须已入库")
    }
  }

  test("生产入口走合批：通知工作纤维把待办 sid 一次性交给入库函数") {
    import cats.effect.unsafe.implicits.global
    val calls = new AtomicInteger(0)
    val seen = java.util.concurrent.ConcurrentLinkedQueue[String]()
    val debounce = scala.concurrent.duration.FiniteDuration(120, TimeUnit.MILLISECONDS)
    val drained = new CountDownLatch(1)
    val sids = (0 until TinyCount).map(tinyId)
    sids.foreach { sid =>
      MemoryRecallDaemon
        .notifySessionChangedWith(sid, debounce) { batch =>
          calls.incrementAndGet()
          batch.foreach(seen.add)
          drained.countDown()
        }
        .unsafeRunSync()
    }
    assert(drained.await(10, TimeUnit.SECONDS), "防抖工作纤维没有交出整批待办")
    val delivered = seen.iterator().asScala.toSet
    println(s"[recall-lock] notify burst: upsertCalls=${calls.get()} sidsDelivered=${delivered.size}/${sids.size}")
    assertEquals(calls.get(), 1, "一阵落盘只该换一次锁：入库函数被调用超过一次")
    assertEquals(delivered, sids.toSet)
  }
end RecallEngineLockContentionSpec
