package nebflow.gateway.session

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.core.SessionStore

import java.io.BufferedOutputStream
import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, StandardCopyOption}

/**
 * Synthetic cold-read benchmark for `SessionStore.getHistoryPage` on large `.ui.json`
 * fixtures. Uses only the public read API so the same spec can run unchanged against the
 * pre-change baseline (for the before/after readings in the batch-2 evidence doc).
 *
 * Fixtures live under `target/bench-coldread-fixtures` and are reused across runs.
 * Case directories use hardlinks where the filesystem allows, so switching branches does
 * not re-copy hundreds of MB.
 *
 * Output lines start with `BENCH_RESULT ` and carry one JSON object per (case, size).
 */
class UiHistoryColdReadBenchSpec extends FunSuite:

  private val fixturesDir: Path = Path.of(sys.props("user.dir")).resolve("target").resolve("bench-coldread-fixtures")
  private val runsDir: Path = Path.of(sys.props("user.dir")).resolve("target").resolve("bench-coldread-runs")

  private val defaultSizes: List[(String, Long, Int)] = List(
    ("5MB", 5L * 1024 * 1024, 800),
    ("50MB", 50L * 1024 * 1024, 1000),
    ("350MB", 350L * 1024 * 1024, 1600),
    ("680MB", 680L * 1024 * 1024, 1600)
  )

  private def selectedSizes: List[(String, Long, Int)] =
    sys.props.get("coldread.bench.sizes") match
      case None => defaultSizes
      case Some(raw) =>
        val wanted = raw.split(",").map(_.trim).filter(_.nonEmpty).toSet
        defaultSizes.filter { case (label, _, _) => wanted.contains(label) || wanted.contains(label.stripSuffix("MB")) }

  private def defaultSamples(label: String): Int =
    sys.props.get("coldread.bench.samples").flatMap(_.trim.toIntOption).getOrElse {
      if label == "350MB" || label == "680MB" then 7 else 21
    }

  private def ensureFixture(label: String, targetBytes: Long, count: Int): Path =
    Files.createDirectories(fixturesDir)
    val path = fixturesDir.resolve(s"fixture-$label-$count.ui.json")
    val reuse = Files.exists(path) && {
      val sz = Files.size(path)
      sz >= (targetBytes * 0.95).toLong && sz <= (targetBytes * 1.05).toLong
    }
    if !reuse then
      val msgOverhead = 78L // {"type":"user","text":"","attachments":[],"timestamp":1700000000000}
      val textLen = math.max(16L, (targetBytes - 2L - count.toLong * msgOverhead) / count.toLong).toInt
      val tmp = path.resolveSibling(path.getFileName.toString + ".tmp")
      val out = new BufferedOutputStream(Files.newOutputStream(tmp), 1024 * 1024)
      try
        out.write('['.toInt)
        val prefix = "msg-"
        val suffix =
          """","attachments":[],"timestamp":1700000000000}""".getBytes(StandardCharsets.UTF_8)
        var i = 0
        while i < count do
          if i > 0 then out.write(','.toInt)
          val head = s"""{"type":"user","text":"$prefix$i|"""
          val headBytes = head.getBytes(StandardCharsets.UTF_8)
          out.write(headBytes)
          val padLen = math.max(1, textLen - prefix.length - i.toString.length - 1)
          val pad = new Array[Byte](math.min(padLen, 65536))
          java.util.Arrays.fill(pad, 'x'.toByte)
          var remaining = padLen
          while remaining > 0 do
            val n = math.min(remaining, pad.length)
            out.write(pad, 0, n)
            remaining -= n
          out.write(suffix)
          i += 1
        out.write(']'.toInt)
        out.flush()
      finally out.close()
      Files.move(tmp, path, StandardCopyOption.REPLACE_EXISTING)
    end if
    path

  private def prepareCaseDir(label: String, fixture: Path): Path =
    val dir = runsDir.resolve(label)
    Files.createDirectories(dir)
    val sid = "bench-session"
    val target = dir.resolve(s"$sid.ui.json")
    val idx = dir.resolve(s"$sid.ui.idx")
    if Files.exists(idx) then Files.delete(idx)
    if Files.exists(target) then
      if Files.size(target) != Files.size(fixture) then
        Files.delete(target)
        linkOrCopy(fixture, target)
    else linkOrCopy(fixture, target)
    dir

  private def linkOrCopy(from: Path, to: Path): Unit =
    try Files.createLink(to, from)
    catch
      case _: Throwable =>
        Files.copy(from, to, StandardCopyOption.REPLACE_EXISTING)
        ()

  private def percentile(sorted: Vector[Double], p: Double): Double =
    if sorted.isEmpty then 0.0
    else
      val idx = math.min(sorted.size - 1, math.max(0, math.ceil(p * sorted.size).toInt - 1))
      sorted(idx)

  private def runCase(label: String, fixture: Path, count: Int, withSidecar: Boolean, samples: Int): Unit =
    val dir = prepareCaseDir(label, fixture)
    val sid = "bench-session"
    val idx = dir.resolve(s"$sid.ui.idx")
    val size = Files.size(dir.resolve(s"$sid.ui.json"))
    val sessionsDir = os.Path(dir.toAbsolutePath.toString)
    val tasksDir = os.Path(dir.toAbsolutePath.getParent.resolve(s"tasks-$label").toString)

    def coldReadOnce(): (Double, Boolean) =
      val store = SessionStore(sessionsDir, tasksDir)
      val t0 = System.nanoTime()
      val (page, total, offset, hasMore) =
        store.getHistoryPage(sid, limit = 20, beforeIndex = None, maxBytes = Some(512 * 1024)).unsafeRunSync()
      val dt = (System.nanoTime() - t0) / 1e6
      val ok = total == count && page.nonEmpty && offset >= 0 && offset <= count &&
        hasMore == (offset > 0) &&
        (page.last match
          case u: nebflow.shared.UiMessage.User => u.text.startsWith(s"msg-${count - 1}|")
          case _ => false)
      (dt, ok)

    // Prime a valid sidecar for the sidecar case (and give the JVM one warmup pass).
    if withSidecar then
      if Files.exists(idx) then Files.delete(idx)
      val (_, ok0) = coldReadOnce()
      assert(ok0, s"$label sidecar priming read must be correct")
    else if Files.exists(idx) then Files.delete(idx)

    // By default no-sidecar measurements delete the index before every sample so each
    // sample pays the cold scan path; sidecar measurements keep the primed index.
    val times = (1 to samples)
      .map { _ =>
        if !withSidecar && Files.exists(idx) then Files.delete(idx)
        else if withSidecar && !Files.exists(idx) then
          // Recreate if a run path removed it unexpectedly.
          coldReadOnce()
        val (dt, ok) = coldReadOnce()
        assert(ok, s"$label withSidecar=$withSidecar read returned wrong page/total")
        dt
      }
      .toVector
      .sorted
    val mode = if withSidecar then "sidecar" else "no-sidecar"
    println(
      "BENCH_RESULT " + io.circe.Json
        .obj(
          "size" -> io.circe.Json.fromString(label),
          "mode" -> io.circe.Json.fromString(mode),
          "fileBytes" -> io.circe.Json.fromLong(size),
          "messages" -> io.circe.Json.fromInt(count),
          "samples" -> io.circe.Json.fromInt(samples),
          "p50ms" -> io.circe.Json.fromDoubleOrNull(math.round(percentile(times, 0.50) * 1000.0) / 1000.0),
          "p95ms" -> io.circe.Json.fromDoubleOrNull(math.round(percentile(times, 0.95) * 1000.0) / 1000.0),
          "minMs" -> io.circe.Json.fromDoubleOrNull(math.round(times.head * 1000.0) / 1000.0),
          "maxMs" -> io.circe.Json.fromDoubleOrNull(math.round(times.last * 1000.0) / 1000.0)
        )
        .noSpaces
    )

  test("cold read benchmark: baseline/public getHistoryPage over synthetic big sessions"):
    selectedSizes.foreach { case (label, targetBytes, count) =>
      val fixture = ensureFixture(label, targetBytes, count)
      val samples = defaultSamples(label)
      runCase(label, fixture, count, withSidecar = false, samples = samples)
      runCase(label, fixture, count, withSidecar = true, samples = samples)
    }
