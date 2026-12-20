package nebflow.core.desktop

import cats.effect.IO
import munit.CatsEffectSuite

import nebflow.testsupport.TestWait

import java.util.concurrent.{ConcurrentLinkedQueue, CountDownLatch, TimeUnit}
import scala.collection.mutable

/*
 * cu-align-1（2026-12-14）· CuWatchHub 节流单测（假采集会话；零真实窗口/进程）。
 *
 * 钉死（设计稿 §5，作者裁定 R0-4 自适应降频+跳帧）：
 *  1. 帧哈希跳帧：相同帧不重复扇出（订阅端 latest-frame 不置位）；内容变化即扇出。
 *  2. poke 提升：pokeAllActive 触发即刻采集（切片睡眠 ≤50ms 粒度）。
 *  3. 终态照旧：TARGET_GONE 触发 invalidate + 订阅端终端标记（回归保护）。
 *
 * 假会话语义：队列有帧则弹出一个 tag 作为本帧内容；队列空则**重复上一帧**——
 * 空转期恒为同帧（跳帧必须吞掉它们），末帧断言因此有强语义。
 */
class CuWatchHubSpec extends CatsEffectSuite:

  override def munitIOTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(1, "min")

  private def frameOf(tag: String): DesktopObserveWindows.CapturedWindowFrame =
    DesktopObserveWindows.CapturedWindowFrame(10, 10, s"$tag-$tag-$tag", System.currentTimeMillis())

  private def hubWith(
    frames: ConcurrentLinkedQueue[String],
    invalidate: mutable.ListBuffer[String],
    onFrame: String => Unit = _ => (),
    onPoll: () => Unit = () => ()
  ): CuWatchHub =
    new CuWatchHub(
      openCaptureSession = () =>
        new DesktopObserveWindows.WindowCaptureSession:
          @volatile var lastTag: String = "A"
          def capture(hwnd: Long, pid: Long, startMs: Long): Either[String, DesktopObserveWindows.CapturedWindowFrame] =
            val next = frames.poll()
            if next != null then lastTag = next
            Right(frameOf(lastTag))
          def close(): Unit = ()
      ,
      pollIntervalMs = 10L,
      onInvalidate = (sid, dev, key, reason) => invalidate.synchronized(invalidate += reason),
      onFrame = onFrame,
      onPoll = onPoll
    )

  test("帧哈希跳帧：A A A B 序列只扇出 A 与 B；末帧为 B；poke 后仍不吐重复帧") {
    IO {
      val frames = new ConcurrentLinkedQueue[String]()
      val invalidate = mutable.ListBuffer[String]()
      val bFanned = new CountDownLatch(1)
      val polls = new java.util.concurrent.atomic.AtomicInteger(0)
      val hub = hubWith(
        frames,
        invalidate,
        onFrame = payload => if payload.contains("B-B-B") then bFanned.countDown(),
        onPoll = () => polls.incrementAndGet()
      )
      val sub = hub.subscribe("sid", "local", "win-1", 1L, 1L, 2L, 3L)
      List("A", "A", "A", "B").foreach(frames.add)
      assert(bFanned.await(10, TimeUnit.SECONDS), "B 帧没有扇出（A A A B 序列没采完）")
      val base = polls.get()
      hub.pokeAllActive()
      // 真信号：poke 之后至少再完整采 3 轮（泵频 10ms，B 重复帧必须被跳帧吞掉）。
      assert(TestWait.until(5_000L, 5L)(polls.get() >= base + 3), "poke 后泵没有继续轮询")
      val pokedAt = polls.get()
      assert(TestWait.until(5_000L, 5L)(polls.get() >= pokedAt + 2), "poke 后空转轮次不足")
      sub.close()
      hub.closeAll()
      val payload = sub.takeFrame()
      assert(payload.isDefined, "at least one frame must have fanned out")
      val text = payload.getOrElse("")
      assert(text.contains("B-B-B"), s"last fanned frame must be B (dedup swallowed A repeats): $text")
      assert(!text.contains("A-A-A"), s"A repeats must not be the last frame: $text")
      assertEquals(invalidate.toList, Nil, "no invalidation expected in the happy path")
    }
  }

  test("终态回归：TARGET_GONE → invalidate + 订阅端终端标记") {
    IO {
      val invalidate = mutable.ListBuffer[String]()
      val goneSignalled = new CountDownLatch(1)
      val hub = new CuWatchHub(
        openCaptureSession = () =>
          new DesktopObserveWindows.WindowCaptureSession:
            def capture(
              hwnd: Long,
              pid: Long,
              startMs: Long
            ): Either[String, DesktopObserveWindows.CapturedWindowFrame] =
              Left("TARGET_GONE")
            def close(): Unit = ()
        ,
        pollIntervalMs = 10L,
        onInvalidate = (sid, dev, key, reason) =>
          invalidate.synchronized(invalidate += reason)
          goneSignalled.countDown()
      )
      val sub = hub.subscribe("sid", "local", "win-gone", 1L, 1L, 2L, 3L)
      assert(goneSignalled.await(10, TimeUnit.SECONDS), "TARGET_GONE 没有触发 invalidate")
      sub.close()
      hub.closeAll()
      assertEquals(invalidate.distinct.toList, List("TARGET_GONE"))
      assertEquals(sub.terminalState, Some("TARGET_GONE"))
    }
  }

end CuWatchHubSpec
