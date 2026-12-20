package nebflow.core.project

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import munit.CatsEffectSuite
import nebflow.core.delegate.{ChainStore, DelegateRegistry}
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * #5213 性能预算防回归（作者 2026-12-17 22:23 现场：/api/delegates 33–42s、
 * /api/chain-digests 29–43s，浏览器同源 6 连接被后台轮询占满 → 用户点击无反馈）。
 *
 * 判据（N=200 个 delegate/chain 的稳态读面）：
 *   · rowsJson（/api/delegates 投影）：预热后 5 次采样 P95 ≤ 1000ms；
 *   · chainDigestsJson（/api/chain-digests）：预热后 5 次采样 P95 ≤ 500ms；
 *   · 写入可见性不被缓存吞掉：appendSync 后同拍摘要必须变化（写入代数失效）。
 *
 * 修前形态：每次请求逐条 readOf 二次读盘 + 每请求重读重哈希全部 chain 文件，
 * 生产盘（663 delegates / 5006 chains）重压时到 30s+；修后：record/parent 任务档
 * 复用、轮次台账与判词按 (mtime,size) 记忆、摘要按文件戳缓存 + 短 TTL 快照。
 */
class ChainsReadFacePerfBudgetSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 180.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-chains-readface-perf"
  private val originalRoot = PathUtil.dataRoot
  private val N = 200
  private val DelegatesP95BudgetMs = 1000L
  private val DigestsP95BudgetMs = 500L

  PathUtil.setDataRoot(tempRoot)

  override def beforeAll(): Unit =
    nebflow.ForceRemove.removeAll(tempRoot)
    os.makeDir.all(tempRoot / "delegates")
    os.makeDir.all(tempRoot / "chains")
    os.makeDir.all(tempRoot / "sessions")
    (0 until N).foreach { i =>
      val id = f"delegate-perf-$i%04d"
      val taskId = s"${9100 + i}"
      DelegateRegistry.put(
        DelegateRegistry.Record(
          id = id,
          executor = "nebflow",
          cwd = (tempRoot / "general").toString,
          project = None,
          taskId = Some(taskId),
          parentSessionId = "nebula-root",
          title = s"perf row $i",
          createdAt = 1_000_000L + i,
          projectWorkspace = Some(tempRoot.toString)
        )
      )
      ChainStore.appendSync(taskId, "delegate-spawn", Json.obj("delegateId" -> id.asJson))
      ChainStore.appendSync(taskId, "terminal-verdict", Json.obj("verdict" -> "completed".asJson))
    }

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)

  private def p95(samples: List[Long]): Long =
    val sorted = samples.sorted
    val idx = math.min(sorted.length - 1, math.max(0, math.ceil(sorted.length * 0.95).toInt - 1))
    sorted(idx)

  test("perf budget: N=200 delegates/rows warm P95 within budget") {
    val loop = for
      _ <- ChainsReadFace.rowsJson(Map.empty) // warm (lazy caches / file stamps)
      samples <- (1 to 5).toList.traverse { _ =>
        val t0 = System.nanoTime()
        ChainsReadFace.rowsJson(Map.empty).map { body =>
          val count = body.hcursor.downField("rows").as[List[Json]].toOption.map(_.size).getOrElse(-1)
          assertEquals(count, N, "all active rows must be projected")
          (System.nanoTime() - t0) / 1000000L
        }
      }
    yield
      val p = p95(samples)
      assert(
        p <= DelegatesP95BudgetMs,
        s"/api/delegates rowsJson P95=${p}ms (samples=$samples) exceeds budget ${DelegatesP95BudgetMs}ms"
      )
    loop
  }

  test("perf budget: N=200 chain digests warm P95 within budget + write invalidates snapshot") {
    val loop = for
      _ <- ChainsReadFace.chainDigestsJson() // warm
      samples <- (1 to 5).toList.traverse { _ =>
        val t0 = System.nanoTime()
        ChainsReadFace.chainDigestsJson().map { body =>
          val count = body.hcursor.get[Int]("count").toOption.getOrElse(-1)
          assertEquals(count, N, "every chain key is summarised in one payload")
          (System.nanoTime() - t0) / 1000000L
        }
      }
      before <- ChainsReadFace.chainDigestsJson()
      fpBefore = before.hcursor.get[String]("fingerprint").toOption.getOrElse("")
      _ <- IO(ChainStore.appendSync("9100", "terminal-verdict", Json.obj("verdict" -> "ready-to-merge".asJson)))
      after <- ChainsReadFace.chainDigestsJson(Some(fpBefore))
    yield
      val p = p95(samples)
      assert(
        p <= DigestsP95BudgetMs,
        s"/api/chain-digests P95=${p}ms (samples=$samples) exceeds budget ${DigestsP95BudgetMs}ms"
      )
      assertNotEquals(
        after.hcursor.get[String]("fingerprint").toOption.getOrElse(""),
        fpBefore,
        "appendSync must advance the digest snapshot (no stale cache)"
      )
      assert(
        after.hcursor.downField("digests").focus.isDefined,
        "after a write the `since` fingerprint changes ⇒ full digest body"
      )
    loop
  }

end ChainsReadFacePerfBudgetSpec
