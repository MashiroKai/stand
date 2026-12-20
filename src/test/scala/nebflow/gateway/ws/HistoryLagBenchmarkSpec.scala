package nebflow.gateway.ws

import cats.effect.IO
import cats.effect.unsafe.implicits.global
import cats.syntax.all.*
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.SessionStore
import nebflow.gateway.*
import nebflow.shared.UiMessage

import java.nio.file.Files

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * 卡顿防回归 C 面（性能预算基准，2026-12-16 批）——历史分页两条：
 *
 *  1. **大会话基准**：1600 条上限、约 12.8 MB 的合成会话（对齐生产大会话
 *     d7c3cb54… 的 `.ui.json` 12.8 MB / 1600 条上限）上，`getHistory` 一页：
 *     - 耗时预算 [[HistoryLagBenchmarkSpec.PageBudgetMs]]：3000ms/页（宽松 ~10×
 *       本机实测，防 CI 机器抖动；正常 warm/cold 读数远低于预算，evidence 行打印
 *       实际 ms）；
 *     - 响应字节上限 [[HistoryLagBenchmarkSpec.PageBytesCap]]：`DefaultHistoryMaxBytes
 *       + 64 KiB`（2,162,688 B）—— 服务端硬钳 = 2 MiB 消息预算 + 32 KiB 帧余量
 *       （`WsSessionChatHandlers.DefaultHistoryMaxBytes` / `effectiveWsCaps`）；超过
 *       说明钳制失效，正是要防的回归。
 *
 *  2. **并发追加 + 翻页**（#4962 头部裁移修复的并发场景，不覆盖既有断言）：
 *     1600 条顶格会话在持续追加（每次追加触发头部裁移 1 条）的同时，读者按上一页
 *     `offset` 连续上翻 12 页并携带首页 `trimVersion` 作 `expectedTrimVersion`：
 *     - 不得出现任何 `cursor_stale`（否则前端安静 reconcile 回尾页 = 死循环）；
 *     - 每页都是 `historyPage`/`ok`，offset 严格递减（真实向前翻页）；
 *     - `trimVersion` 不因头部裁移递增（#4962 的不变量）。
 */
class HistoryLagBenchmarkSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 300.seconds

  /** 1600 条 × ~7.9 KB/条 ≈ 12.7–12.9 MB。 */
  private val MessageCount = 1600
  private val PayloadChars = 7900

  /**
   * 单页耗时预算（宽松）：3000ms。依据：本机隔离实测 warm/older 页为个位数~几十 ms
   * （见 spec 输出 `LAG_BENCH` 行），12.8 MB 冷读也在数百 ms 量级；3000ms 给足
   * CI/满载抖动余量，同时仍能抓住「12.8 MB 会话单页退化到秒级以上」的回归。
   */
  private val PageBudgetMs: Long = 3000L

  /**
   * 单页响应字节上限：DefaultHistoryMaxBytes (2 MiB) + 64 KiB 帧/元数据余量。
   * 依据：`WsSessionChatHandlers.DefaultHistoryMaxBytes = 2 MiB`，`effectiveWsCaps`
   * 的 frameCap = min(3 MiB, maxBytes + 32 KiB)，再加 historyPage 信封字段。
   */
  private val PageBytesCap: Long = WsSessionChatHandlers.DefaultHistoryMaxBytes.toLong + 64L * 1024L

  private def withStore[A](body: SessionStore => IO[A]): A =
    val tmp = Files.createTempDirectory("lag-history-bench")
    val sessions = os.Path(tmp.resolve("sessions"))
    val tasks = os.Path(tmp.resolve("tasks"))
    try body(SessionStore(sessions, tasks)).unsafeRunSync()
    finally
      if Files.exists(tmp) then
        val walk = Files.walk(tmp)
        try walk.sorted(java.util.Comparator.reverseOrder()).iterator().asScala.foreach(Files.deleteIfExists)
        finally walk.close()

  private def frameBytes(frame: io.circe.Json): Long =
    frame.noSpaces.getBytes(java.nio.charset.StandardCharsets.UTF_8).length.toLong

  test("1600 条 / ~12.8 MB 合成会话：getHistory 一页耗时预算与响应字节上限"):
    withStore { store =>
      val text = "L" * PayloadChars
      val msgs: List[UiMessage] = (1 to MessageCount).map(i => UiMessage.Ai(s"$i:$text")).toList
      for
        sid <- store.createSession("lag-bench-big").map(_.id)
        _ <- store.appendUiMessages(sid, msgs)
        // 估算落成体量：确认夹具真的接近 12.8 MB（消息 JSON 字节）
        rawBytes = msgs.map(m => m.asJson.noSpaces.getBytes("UTF-8").length.toLong).sum
        _ <- IO(assert(rawBytes >= 12_000_000L, s"fixture must be ~12.8 MB, got $rawBytes bytes"))
        _ <- IO(println(f"LAG_BENCH fixture messages=$MessageCount rawBytes=$rawBytes%,d"))
        // tail page（首屏，未命中缓存路径）
        t0 = System.nanoTime()
        tail <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          sid,
          50,
          None,
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("bench-tail")
        )
        tailMs = (System.nanoTime() - t0) / 1000000L
        tailBytes = frameBytes(tail)
        _ <- IO(
          println(f"LAG_BENCH path=tail ms=$tailMs bytes=$tailBytes%,d")
        )
        _ = assertEquals(tail.hcursor.get[String]("type").toOption, Some("historyPage"))
        _ = assertEquals(tail.hcursor.get[String]("status").toOption, Some("ok"))
        _ = assert(tailMs <= PageBudgetMs, s"tail page ${tailMs}ms exceeded loose budget ${PageBudgetMs}ms")
        _ = assert(tailBytes <= PageBytesCap, s"tail page bytes $tailBytes exceeded cap $PageBytesCap")
        // 多页翻页（绕过 tail 缓存的 beforeIndex 路径）：5 个样本，逐个过预算
        samples <- (0 until 5).toList.traverse { i =>
          val before = 1500 - i * 100
          for
            t <- IO(System.nanoTime())
            f <- WsSessionChatHandlers.fetchHistoryPageFrame(
              store,
              sid,
              50,
              Some(before),
              WsSessionChatHandlers.DefaultHistoryMaxBytes,
              None,
              Some(s"bench-old-$i")
            )
            ms = (System.nanoTime() - t) / 1000000L
            bytes = frameBytes(f)
            _ <- IO(println(f"LAG_BENCH path=older beforeIndex=$before ms=$ms bytes=$bytes%,d"))
            _ <- IO {
              assertEquals(f.hcursor.get[String]("type").toOption, Some("historyPage"))
              assertEquals(f.hcursor.get[String]("status").toOption, Some("ok"))
              assert(ms <= PageBudgetMs, s"older page before=$before ${ms}ms exceeded budget ${PageBudgetMs}ms")
              assert(bytes <= PageBytesCap, s"older page bytes $bytes exceeded cap $PageBytesCap")
            }
          yield (ms, bytes)
        }
        // 请求上限 500 条（4 MB 原始消息）⇒ 必须被钳到字节预算内而非原样发出
        tBig <- IO(System.nanoTime())
        big <- WsSessionChatHandlers.fetchHistoryPageFrame(
          store,
          sid,
          500,
          Some(1500),
          WsSessionChatHandlers.DefaultHistoryMaxBytes,
          None,
          Some("bench-max-page")
        )
        bigMs = (System.nanoTime() - tBig) / 1000000L
        bigBytes = frameBytes(big)
        _ <- IO(println(f"LAG_BENCH path=max-page limit=500 ms=$bigMs bytes=$bigBytes%,d"))
        _ = assertEquals(big.hcursor.get[String]("type").toOption, Some("historyPage"))
        _ = assert(bigMs <= PageBudgetMs, s"max page ${bigMs}ms exceeded budget ${PageBudgetMs}ms")
        _ = assert(bigBytes <= PageBytesCap, s"max page bytes $bigBytes exceeded byte cap $PageBytesCap")
        _ = assert(samples.forall { case (ms, _) => ms >= 0L })
      yield ()
    }

  test("并发追加（头部裁移）与翻页：#4962 不变量下零 cursor_stale、offset 严格向前"):
    withStore { store =>
      val smallText = "s" * 200
      val seeded: List[UiMessage] = (1 to MessageCount).map(i => UiMessage.Ai(f"seed-$i%04d:$smallText")).toList
      val program: IO[Unit] =
        for
          sid <- store.createSession("lag-bench-concurrent").map(_.id)
          _ <- store.appendUiMessages(sid, seeded)
          init <- WsSessionChatHandlers.fetchHistoryPageFrame(
            store,
            sid,
            50,
            None,
            WsSessionChatHandlers.DefaultHistoryMaxBytes,
            None,
            Some("bench-init")
          )
          initOffset = init.hcursor.get[Int]("offset").toOption.getOrElse(-1)
          trimVersion = init.hcursor.get[Long]("trimVersion").toOption.getOrElse(-1L)
          _ = assertEquals(init.hcursor.get[String]("type").toOption, Some("historyPage"))
          _ = assertEquals(initOffset, 1550, "顶格 1600 条首页 offset=1550")
          _ = assert(trimVersion >= 0L)
          pagesRef <- cats.effect.Ref.of[IO, List[io.circe.Json]](Nil)
          cursorRef <- cats.effect.Ref.of[IO, Option[Int]](Some(initOffset))
          _ <- IO.both(readLoop(store, sid, trimVersion, pagesRef, cursorRef, 12, 0), writeLoop(store, sid, 30, 0))
          pages <- pagesRef.get
          _ <- IO {
            assertEquals(pages.size, 12, "12 次并发翻页全部有回包（无挂死）")
            val errorPages = pages.filter { f =>
              f.hcursor.get[String]("type").toOption.contains("historyPageError") ||
              f.hcursor.get[String]("errorCode").toOption.exists(_ == "cursor_stale")
            }
            assertEquals(
              errorPages,
              Nil,
              s"并发头部裁移下不得出现 cursor_stale：${errorPages.map(_.noSpaces.take(200))}"
            )
            pages.foreach { f =>
              assertEquals(f.hcursor.get[String]("type").toOption, Some("historyPage"))
              assertEquals(f.hcursor.get[String]("status").toOption, Some("ok"))
              assertEquals(
                f.hcursor.get[Long]("trimVersion").toOption,
                Some(trimVersion),
                "append 头部裁移不得 bump trimVersion（#4962 不变量）"
              )
            }
            val offsets = pages.flatMap(_.hcursor.get[Int]("offset").toOption)
            assertEquals(offsets.size, 12)
            assert(offsets.zip(offsets.drop(1)).forall { case (a, b) => a > b }, s"翻页必须严格向前：$offsets")
            assert(offsets.forall(_ >= 0))
          }
          finalTrim <- store.uiHistoryVersions(sid).map(_._2)
          _ <- IO(assertEquals(finalTrim, trimVersion, "并发追加后 trimVersion 仍不变"))
        yield ()
      program
    }

  private def readLoop(
    store: SessionStore,
    sid: String,
    trimVersion: Long,
    pagesRef: cats.effect.Ref[IO, List[io.circe.Json]],
    cursorRef: cats.effect.Ref[IO, Option[Int]],
    remaining: Int,
    seq: Int
  ): IO[Unit] =
    if remaining <= 0 then IO.unit
    else
      cursorRef.get.flatMap { cursor =>
        WsSessionChatHandlers
          .fetchHistoryPageFrame(
            store,
            sid,
            50,
            cursor,
            WsSessionChatHandlers.DefaultHistoryMaxBytes,
            None,
            Some(s"bench-page-$seq"),
            Some(trimVersion)
          )
          .flatMap { frame =>
            pagesRef.update(_ :+ frame) *>
              frame.hcursor.get[Int]("offset").toOption.fold(IO.unit)(off => cursorRef.set(Some(off))) *>
              IO.sleep(3.millis) *>
              readLoop(store, sid, trimVersion, pagesRef, cursorRef, remaining - 1, seq + 1)
          }
      }

  private def writeLoop(store: SessionStore, sid: String, remaining: Int, seq: Int): IO[Unit] =
    if remaining <= 0 then IO.unit
    else
      store.appendUiMessages(sid, List(UiMessage.Ai(s"live-$seq"))).flatMap { _ =>
        IO.sleep(2.millis) *> writeLoop(store, sid, remaining - 1, seq + 1)
      }

end HistoryLagBenchmarkSpec
