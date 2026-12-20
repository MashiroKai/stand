package nebflow.core

import cats.effect.{Deferred, IO}
import munit.CatsEffectSuite

import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.{AtomicBoolean, AtomicInteger}
import java.util.concurrent.CountDownLatch

import scala.concurrent.duration.*

class ShutdownWatchdogSpec extends CatsEffectSuite:

  test("arm fires the force-exit hook once at the deadline and is idempotent") {
    IO(ShutdownWatchdog.resetForTest()) *>
      IO.blocking {
        val latch = new CountDownLatch(1)
        val code = new AtomicInteger(-1)
        val first = ShutdownWatchdog.arm(
          deadline = 60.millis,
          forceExitCode = 7,
          onForceExit = c =>
            code.set(c)
            latch.countDown()
        )
        val second = ShutdownWatchdog.arm(
          deadline = 60.millis,
          forceExitCode = 9,
          onForceExit = _ => latch.countDown()
        )
        assert(first, "first arm must start the watchdog")
        assert(!second, "second arm must be a no-op (one-shot)")
        assert(latch.await(3, TimeUnit.SECONDS), "watchdog must invoke the force-exit hook at the deadline")
        assertEquals(code.get(), 7, "the first arm's force-exit code wins")
      }.guarantee(IO(ShutdownWatchdog.resetForTest()))
  }

  test("bounded returns at the limit while the blocked step is still running") {
    val started = new AtomicBoolean(false)
    for
      release <- Deferred[IO, Unit]
      t0 <- IO.monotonic
      _ <- ShutdownWatchdog.bounded("blocked-step", 120.millis)(
        IO(started.set(true)) *> release.get
      )
      elapsed <- IO.monotonic.map(_ - t0)
      released <- IO(started.get())
      _ <- release.complete(()).void
    yield
      assert(released, "the step must have started in its own fiber")
      assert(elapsed >= 100.millis, s"must wait for the bound before continuing (elapsed=${elapsed})")
      assert(elapsed < 2.seconds, s"must not wait for the blocked step to finish (elapsed=${elapsed})")
  }

  test("bounded contains a failing step and continues") {
    for
      t0 <- IO.monotonic
      result <- ShutdownWatchdog
        .bounded("failing-step", 1.second)(
          IO.raiseError[Unit](new IllegalStateException("boom"))
        )
        .attempt
      elapsed <- IO.monotonic.map(_ - t0)
    yield
      assertEquals(result, Right(()), "a failing shutdown step is logged, not propagated")
      assert(elapsed < 500.millis, s"a failing step returns promptly (elapsed=${elapsed})")
  }

  test("bounded returns immediately for a fast step") {
    for
      t0 <- IO.monotonic
      _ <- ShutdownWatchdog.bounded("fast-step", 5.seconds)(IO.unit)
      elapsed <- IO.monotonic.map(_ - t0)
    yield assert(elapsed < 500.millis, s"fast step must not incur the timeout (elapsed=${elapsed})")
  }

end ShutdownWatchdogSpec
