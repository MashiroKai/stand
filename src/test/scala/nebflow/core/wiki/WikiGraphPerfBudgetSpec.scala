package nebflow.core.wiki

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import munit.CatsEffectSuite
import nebflow.shared.PathUtil

import scala.concurrent.duration.*

/**
 * Perf budget + stale-while-revalidate spec for GET /api/wiki/graph
 * (perf batch 2026-12-19).
 *
 * Production reading before the fix: /api/wiki/graph slow=41/44, p50=6.6s,
 * p95=74.8s, max=86.4s — every request arrived after the 30s TTL had expired
 * (median interval 129.5s), so each one synchronously re-walked every vault
 * (local + remote peers).  Fix: expired snapshots are served immediately and
 * refreshed by a single-flight background fiber; no snapshot yet still builds
 * synchronously; force=1 still builds synchronously.
 *
 * Budget (N=250 docs):
 *   · warm in-memory snapshot call P95 ≤ 50ms;
 *   · expired-snapshot call returns the stale graph in ≤ 500ms while the
 *     background refresh runs;
 *   · background refresh eventually surfaces a newly written doc.
 */
class WikiGraphPerfBudgetSpec extends CatsEffectSuite:

  override def munitIOTimeout: FiniteDuration = 180.seconds

  private val tempRoot: os.Path = os.pwd / "target" / "test-wiki-graph-perf"
  private val originalRoot = PathUtil.dataRoot
  private val N = 250
  private val WarmP95BudgetMs = 50L
  private val StaleReturnBudgetMs = 500L

  private def writeProject(name: String, ws: os.Path): Unit =
    os.makeDir.all(tempRoot / "projects" / name)
    val w = ws.toString.replace("\\", "\\\\")
    os.write.over(
      tempRoot / "projects" / name / "project.json",
      s"""{"name":"$name","workspace":"$w","agentFile":"$w/AGENTS.md","createdAt":1}"""
    )

  private def docBody(i: Int): String =
    val next = (i + 1) % N
    val filler = ("知识图谱性能基线文档段落。" * 12)
    s"""---
       |type: audit
       |status: current
       |---
       |
       |# Doc $i
       |
       |Links to [[doc-${f"$next%03d"}]] and [[doc-${f"${(i + 7) % N}%03d"}]].
       |
       |$filler
       |""".stripMargin

  override def beforeAll(): Unit =
    PathUtil.setDataRoot(tempRoot)
    nebflow.ForceRemove.removeAll(tempRoot)
    val ws = tempRoot / "perf-ws"
    os.makeDir.all(ws / "docs")
    (0 until N).foreach { i =>
      os.write.over(ws / "docs" / f"doc-$i%03d.md", docBody(i))
    }
    writeProject("perf", ws)

  override def afterAll(): Unit =
    // Let any in-flight background refresh observe the reset root as late as possible.
    PathUtil.setDataRoot(originalRoot)

  private def rels(json: Json): List[String] =
    json.hcursor
      .downField("nodes")
      .as[List[Json]]
      .getOrElse(Nil)
      .filterNot(n => n.hcursor.get[Boolean]("stub").toOption.contains(true))
      .flatMap(n => n.hcursor.downField("rel").as[String].toOption)
      .sorted

  private def p95(samples: List[Long]): Long =
    val sorted = samples.sorted
    val idx = math.min(sorted.length - 1, math.max(0, math.ceil(sorted.length * 0.95).toInt - 1))
    sorted(idx)

  private def ms[A](io: IO[A]): IO[(A, Long)] =
    for
      t0 <- IO(System.nanoTime())
      a <- io
      t1 <- IO(System.nanoTime())
    yield (a, (t1 - t0) / 1000000L)

  test("perf budget: warm graph snapshot (N=250 docs) P95 within budget") {
    for
      svc <- IO(new WikiService())
      first <- svc.graph(Some("perf"))
      _ = assertEquals(rels(first).size, N, "first build must include every doc")
      samples <- (1 to 5).toList.traverse { _ =>
        ms(svc.graph(Some("perf")).map(g => assertEquals(rels(g).size, N)))
      }
    yield
      val p = p95(samples.map(_._2))
      assert(p <= WarmP95BudgetMs, s"warm P95=${p}ms exceeded budget ${WarmP95BudgetMs}ms: ${samples.map(_._2)}")
  }

  test("stale-while-revalidate: expired snapshot returns fast, background refresh publishes new doc") {
    val wsDocs = tempRoot / "perf-ws" / "docs"
    // TTL=0 makes every subsequent call observe an expired snapshot.
    val svc = new WikiService(cacheTtlMs = 0L)
    for
      first <- svc.graph(Some("perf"))
      _ = assertEquals(rels(first).size, N)
      // Add a doc; with stale-while-revalidate the next call must NOT block on
      // the full rescan — it serves the stale snapshot and refreshes behind it.
      _ <- IO(os.write.over(wsDocs / "doc-new.md", "# New\n\nSee [[doc-000]].\n"))
      staleResp <- ms(svc.graph(Some("perf")))
      staleJson = staleResp._1
      staleMs = staleResp._2
      _ = assert(
        staleMs <= StaleReturnBudgetMs,
        s"expired snapshot took ${staleMs}ms (> ${StaleReturnBudgetMs}ms) — stale-while-revalidate not effective"
      )
      _ = assert(rels(staleJson).nonEmpty, "stale snapshot must remain a valid graph")
      // Poll until the background refresh has published the new document.
      refreshed <- pollUntil(10.seconds) {
        svc.graph(Some("perf")).map(g => rels(g).contains("doc-new.md"))
      }
      _ = assert(refreshed, "background refresh never surfaced doc-new.md")
      // force=1 stays synchronous: a fresh doc is visible immediately on force.
      _ <- IO(os.write.over(wsDocs / "doc-forced.md", "# Forced\n\nSee [[doc-000]].\n"))
      forced <- svc.graph(Some("perf"), force = true)
      _ = assert(rels(forced).contains("doc-forced.md"), "force=1 must rebuild synchronously")
    yield ()
  }

  private def pollUntil(timeout: FiniteDuration)(cond: IO[Boolean]): IO[Boolean] =
    val deadline = IO.monotonic.map(_ + timeout)
    deadline.flatMap { end =>
      def loop: IO[Boolean] =
        for
          ok <- cond
          now <- IO.monotonic
          res <-
            if ok then IO.pure(true)
            else if now >= end then IO.pure(false)
            else IO.sleep(100.millis) *> loop
        yield res
      loop
    }
end WikiGraphPerfBudgetSpec
