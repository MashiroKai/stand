package nebflow.core.media

import munit.FunSuite

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path}
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{CountDownLatch, Executors, TimeUnit}
import nebflow.testsupport.TestWait
import java.util.zip.{GZIPOutputStream, ZipEntry, ZipOutputStream}
import scala.jdk.CollectionConverters.*

/**
 * 720p 视频预览 ffmpeg 按需下载器（[[FfmpegOnDemand]]）单测：本地 `file://` 与 stub HTTP 夹具，
 * 零真实网络、零真实数据根写入；覆盖成功下载→校验→解压→解析、SHA 不符清理、并发单飞、
 * 离线/失败冷却与重试、只提取 ffmpeg、zip 路径穿越防护、解析链优先级。
 */
class FfmpegOnDemandSpec extends FunSuite:

  import FfmpegOnDemand.*
  import FfmpegOnDemand.Availability.*

  private val BinBytes = "FAKE-FFMPEG-BINARY-CONTENT".getBytes(StandardCharsets.UTF_8)
  private val SyncRunner: (=> Unit) => Unit = thunk => thunk

  private def gzFixture(path: Path, bytes: Array[Byte] = BinBytes): Path =
    val out = new GZIPOutputStream(Files.newOutputStream(path))
    try out.write(bytes)
    finally out.close()
    path

  private def zipFixture(path: Path, entries: List[(String, Array[Byte])]): Path =
    val zos = new ZipOutputStream(Files.newOutputStream(path))
    try
      entries.foreach { case (name, bytes) =>
        zos.putNextEntry(new ZipEntry(name))
        zos.write(bytes)
        zos.closeEntry()
      }
    finally zos.close()
    path

  private def fixtureBuild(
    urlPath: Path,
    format: ArchiveFormat,
    sha: Option[String] = None,
    version: String = "test-1.0"
  ): Build =
    Build(
      platform = "test-platform",
      url = urlPath.toUri.toString,
      sha256 = sha.getOrElse(sha256Hex(urlPath)),
      format = format,
      sizeBytes = Files.size(urlPath),
      version = version
    )

  private def newCacheDir(): os.Path =
    os.Path(Files.createTempDirectory("ffmpeg-ondemand-cache"))

  private def cacheFiles(cacheDir: os.Path): List[String] =
    val p = cacheDir.toNIO
    if !Files.isDirectory(p) then Nil
    else Files.list(p).iterator().asScala.map(_.getFileName.toString).toList.sorted

  // ── 固定构建表 / 平台键 ────────────────────────────────────────────────

  test("platformKey / DefaultBuilds：win/linux/mac × x64/arm64 全配固定版本 URL + 64 位 SHA，绝不指向 latest") {
    assertEquals(platformKey("Windows 11", "amd64"), Some("windows-x64"))
    assertEquals(platformKey("Windows 11", "aarch64"), Some("windows-arm64"))
    assertEquals(platformKey("Linux", "amd64"), Some("linux-x64"))
    assertEquals(platformKey("Linux", "aarch64"), Some("linux-arm64"))
    assertEquals(platformKey("Mac OS X", "x86_64"), Some("macos-x64"))
    assertEquals(platformKey("Mac OS X", "aarch64"), Some("macos-arm64"))
    assertEquals(platformKey("Plan 9", "amd64"), None)
    assertEquals(buildFor("Linux", "ia32"), None)

    val required = Set("windows-x64", "windows-arm64", "linux-x64", "linux-arm64", "macos-x64", "macos-arm64")
    assertEquals(DefaultBuilds.keySet, required)
    DefaultBuilds.foreach { case (platform, b) =>
      assertEquals(b.platform, platform)
      assert(b.sha256.matches("^[0-9a-f]{64}$"), s"$platform sha256 must be 64 lowercase hex: ${b.sha256}")
      assert(!b.url.contains("/latest/"), s"$platform URL must be a fixed version, not latest: ${b.url}")
      assert(b.url.startsWith("https://github.com/"), s"$platform URL host: ${b.url}")
      assert(b.version.nonEmpty)
    }
    assertEquals(binaryFileName("Windows 11"), "ffmpeg.exe")
    assertEquals(binaryFileName("Linux"), "ffmpeg")
    assertEquals(binaryFileName("Mac OS X"), "ffmpeg")
  }

  test("parseDownloadConfig / resolveTarget：配置与 env 覆盖 URL / 镜像 / SHA，不支持的平台无覆盖 ⇒ Left") {
    val cfgJson =
      """{"media":{"ffmpegDownloadUrl":"https://mirror.example/ff.zip","ffmpegDownloadMirror":"https://backup.example/ff.zip","ffmpegDownloadSha256":"AA"}}"""
    val cfg = parseDownloadConfig(cfgJson)
    assertEquals(cfg.url, Some("https://mirror.example/ff.zip"))
    assertEquals(cfg.mirror, Some("https://backup.example/ff.zip"))
    assertEquals(cfg.sha256, Some("aa"))
    assertEquals(parseDownloadConfig("not-json"), EndpointConfig())
    assertEquals(parseDownloadConfig("""{"media":{"ffmpegDownloadUrl":"  "}}"""), EndpointConfig())

    val build = DefaultBuilds("windows-x64")
    // 无覆盖 ⇒ 固定构建原样
    val rBase = resolveTarget(Some(build), EndpointConfig(), _ => None, "Windows 11")
    assertEquals(rBase.map(_.urls), Right(List(build.url)))
    assertEquals(rBase.map(_.sha256), Right(build.sha256))
    assertEquals(rBase.map(_.format), Right(ArchiveFormat.Gzip))
    assertEquals(rBase.map(_.binaryName), Right("ffmpeg.exe"))

    // 配置覆盖 URL（.zip 推断 Zip）+ 镜像
    val rCfg = resolveTarget(Some(build), cfg, _ => None, "Windows 11")
    assertEquals(rCfg.map(_.urls), Right(List("https://mirror.example/ff.zip", "https://backup.example/ff.zip")))
    assertEquals(rCfg.map(_.sha256), Right("aa"))
    assertEquals(rCfg.map(_.format), Right(ArchiveFormat.Zip))

    // env 优先于配置
    val envMap = Map(
      "NEBFLOW_FFMPEG_DOWNLOAD_URL" -> "https://env.example/ff.gz",
      "NEBFLOW_FFMPEG_DOWNLOAD_MIRROR" -> "https://envmirror.example/ff.gz",
      "NEBFLOW_FFMPEG_DOWNLOAD_SHA256" -> "BB"
    )
    val rEnv = resolveTarget(Some(build), cfg, envMap.get, "Windows 11")
    assertEquals(rEnv.map(_.urls), Right(List("https://env.example/ff.gz", "https://envmirror.example/ff.gz")))
    assertEquals(rEnv.map(_.sha256), Right("bb"))
    assertEquals(rEnv.map(_.format), Right(ArchiveFormat.Gzip))

    // 不支持的平台且无覆盖 ⇒ Left(platform-unsupported)
    assertEquals(
      resolveTarget(buildFor("Plan 9", "amd64"), EndpointConfig(), _ => None, "Plan 9"),
      Left("platform-unsupported")
    )
    // 不支持的平台但显式配置 URL + SHA ⇒ 允许（离线和自建镜像）
    val custom =
      resolveTarget(None, EndpointConfig(Some("https://x.example/ff.exe.gz"), None, Some("cc")), _ => None, "Plan 9")
    assertEquals(custom.map(_.sha256), Right("cc"))
    assertEquals(custom.map(_.version), Right("custom"))
  }

  // ── 成功下载 → 校验 → 解压 → 解析 ─────────────────────────────────────

  test("成功（gzip + file:// 夹具）：下载→SHA 校验→解压→原子落位→元数据→解析到路径；再次 ensure 不再下载") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-success")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val build = fixtureBuild(gz, ArchiveFormat.Gzip)
    val fetchCalls = new AtomicInteger(0)
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Linux",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (url, dest, _, _) =>
        fetchCalls.incrementAndGet()
        FfmpegOnDemand.defaultFetch(url, dest, 30_000L, 10L * 1024 * 1024)
      ,
      probe = _ => true,
      nowMs = () => 1234567890L,
      runner = SyncRunner
    )
    assertEquals(d.availability, Unavailable("not-downloaded"))

    val first = d.ensure()
    println(s"[ondemand-success] ensure=$first fetchCalls=${fetchCalls.get}")
    assertEquals(first, Ready(cacheDir.toNIO.resolve("ffmpeg")))
    assertEquals(fetchCalls.get, 1)
    val installed = cacheDir.toNIO.resolve("ffmpeg")
    assert(Files.isRegularFile(installed))
    assert(java.util.Arrays.equals(Files.readAllBytes(installed), BinBytes))
    assertEquals(FfmpegOnDemand.installedBinary(cacheDir, "Linux"), Some(installed))

    // 元数据写小 JSON（版本 / 来源 / sha256 / 时间）
    val metaPath = cacheDir.toNIO.resolve(MetadataFileName)
    assert(Files.isRegularFile(metaPath), "元数据 ffmpeg.json 必须写出")
    val meta = io.circe.parser.parse(Files.readString(metaPath)).toOption.get
    assertEquals(meta.hcursor.downField("version").as[String].toOption, Some("test-1.0"))
    assertEquals(meta.hcursor.downField("source").as[String].toOption, Some(build.url))
    assertEquals(meta.hcursor.downField("sha256").as[String].toOption, Some(build.sha256))
    assertEquals(meta.hcursor.downField("downloadedAt").as[Long].toOption, Some(1234567890L))
    assertEquals(cacheFiles(cacheDir), List("ffmpeg", "ffmpeg.json"))

    // 再次 ensure：已就位 ⇒ Ready，不再下载
    assertEquals(d.ensure(), Ready(installed))
    assertEquals(fetchCalls.get, 1)
    assertEquals(d.availability, Ready(installed))
  }

  // ── SHA 不匹配拒绝并清理 ───────────────────────────────────────────────

  test("SHA 不匹配：拒绝并清理临时件与目标位，元数据不写，冷却内不重下、过期后可重试") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-sha-bad")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val build = fixtureBuild(gz, ArchiveFormat.Gzip, sha = Some("0" * 64))
    val fetchCalls = new AtomicInteger(0)
    var clock = 5000L
    // 用自定义 fetch 复制夹具（模拟已下载内容）
    val d2 = new Downloader(
      cacheDir = cacheDir,
      osName = "Linux",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (_, dest, _, _) =>
        fetchCalls.incrementAndGet()
        Files.copy(gz, dest, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        Right(())
      ,
      probe = _ => true,
      nowMs = () => clock,
      cooldownMs = 60_000L,
      runner = SyncRunner
    )

    val r1 = d2.ensure()
    println(s"[ondemand-sha] ensure=$r1 fetchCalls=${fetchCalls.get}")
    assertEquals(r1, Unavailable("sha256-mismatch"))
    assertEquals(fetchCalls.get, 1)
    assertEquals(cacheFiles(cacheDir), Nil, "SHA 不符必须清理临时下载件，不留目标/元数据")
    assert(!Files.exists(work.resolve("evil-outside")), "无越界写")

    // 冷却内：不重试风暴
    clock += 1000L
    assertEquals(d2.ensure(), Unavailable("sha256-mismatch"))
    assertEquals(fetchCalls.get, 1, "冷却内不得再次触发下载")

    // 冷却过期：允许再次尝试（不会永久卡死）
    clock += 60_000L
    assertEquals(d2.ensure(), Unavailable("sha256-mismatch"))
    assertEquals(fetchCalls.get, 2, "冷却过期后允许重试")
    assertEquals(cacheFiles(cacheDir), Nil)
  }

  // ── 并发单飞 ───────────────────────────────────────────────────────────

  test("并发单飞：多个 ensure 同时到达只下载一次（真实线程 + 阻塞 fetch 夹具）") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-singleflight")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val build = fixtureBuild(gz, ArchiveFormat.Gzip)
    val fetchCalls = new AtomicInteger(0)
    val fetchStarted = new CountDownLatch(1)
    val releaseFetch = new CountDownLatch(1)
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Linux",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (_, dest, _, _) =>
        fetchCalls.incrementAndGet()
        fetchStarted.countDown()
        releaseFetch.await(15, TimeUnit.SECONDS)
        Files.copy(gz, dest, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        Right(())
      ,
      probe = _ => true,
      runner = defaultRunner
    )
    val n = 8
    val startGate = new CountDownLatch(1)
    val pool = Executors.newFixedThreadPool(n)
    try
      val futures = (1 to n).map { _ =>
        pool.submit(() =>
          startGate.await(10, TimeUnit.SECONDS)
          d.ensure()
        )
      }
      startGate.countDown()
      assert(fetchStarted.await(10, TimeUnit.SECONDS), "下载线程应启动")
      val results = futures.map(_.get(10, TimeUnit.SECONDS))
      println(s"[ondemand-singleflight] results=$results fetchCalls=${fetchCalls.get}")
      assert(results.forall(_ == Downloading), s"所有并发请求都应看到 Downloading（只起一次）: $results")
      assertEquals(fetchCalls.get, 1, "并发 ensure 只能触发一次 fetch")
      releaseFetch.countDown()

      val readyInTime = TestWait.until(10_000L, 20L) {
        FfmpegOnDemand.installedBinary(cacheDir, "Linux").isDefined
      }
      assert(readyInTime, "下载完成后缓存目录里应出现 ffmpeg 二进制")
      val ready = d.ensure()
      assertEquals(ready, Ready(cacheDir.toNIO.resolve("ffmpeg")))
      assertEquals(fetchCalls.get, 1)
    finally
      releaseFetch.countDown()
      pool.shutdownNow()
  }

  // ── 离线失败回退 + 冷却 ────────────────────────────────────────────────

  test("离线失败：Unavailable 带原因；冷却内不重试；冷却过期重试成功后恢复 Ready") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-offline")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val build = fixtureBuild(gz, ArchiveFormat.Gzip)
    var fail = true
    val fetchCalls = new AtomicInteger(0)
    var clock = 100_000L
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Linux",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (_, dest, _, _) =>
        fetchCalls.incrementAndGet()
        if fail then Left("offline")
        else
          Files.copy(gz, dest, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
          Right(())
      ,
      probe = _ => true,
      nowMs = () => clock,
      cooldownMs = 30_000L,
      runner = SyncRunner
    )
    val r1 = d.ensure()
    println(s"[ondemand-offline] ensure=$r1 fetchCalls=${fetchCalls.get}")
    assertEquals(r1, Unavailable("offline"))
    assertEquals(fetchCalls.get, 1)
    assertEquals(cacheFiles(cacheDir), Nil, "离线失败不留临时件")

    clock += 10_000L
    assertEquals(d.ensure(), Unavailable("offline"))
    assertEquals(fetchCalls.get, 1, "冷却内不得重试风暴")
    assertEquals(d.availability, Unavailable("offline"))

    fail = false
    clock += 30_000L
    val r2 = d.ensure()
    assertEquals(r2, Ready(cacheDir.toNIO.resolve("ffmpeg")))
    assertEquals(fetchCalls.get, 2)
    assert(Files.isRegularFile(cacheDir.toNIO.resolve("ffmpeg")))
  }

  test("镜像回退：主 URL 失败后尝试 mirror，元数据记录实际来源") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-mirror")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val primary = "https://primary.invalid/ffmpeg.gz"
    val mirror = "https://mirror.example/ffmpeg.gz"
    val build = Build("linux-x64", primary, sha256Hex(gz), ArchiveFormat.Gzip, Files.size(gz), "v1")
    val tried = scala.collection.mutable.ArrayBuffer.empty[String]
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Linux",
      buildOverride = Some(build),
      configJson = () => "",
      env = k => if k == "NEBFLOW_FFMPEG_DOWNLOAD_MIRROR" then Some(mirror) else None,
      fetch = (url, dest, _, _) =>
        tried += url
        if url == primary then Left("http-503")
        else
          Files.copy(gz, dest, java.nio.file.StandardCopyOption.REPLACE_EXISTING)
          Right(())
      ,
      probe = _ => true,
      runner = SyncRunner
    )
    assertEquals(d.ensure(), Ready(cacheDir.toNIO.resolve("ffmpeg")))
    assertEquals(tried.toList, List(primary, mirror))
    val meta = io.circe.parser.parse(Files.readString(cacheDir.toNIO.resolve(MetadataFileName))).toOption.get
    assertEquals(meta.hcursor.downField("source").as[String].toOption, Some(mirror))
  }

  test("平台不支持：无固定构建且无显式覆盖 ⇒ Unavailable(platform-unsupported)，不发起 fetch") {
    val cacheDir = newCacheDir()
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Plan 9",
      osArch = "amd64",
      configJson = () => "",
      env = _ => None,
      fetch = (_, _, _, _) => fail("must not fetch"),
      runner = SyncRunner
    )
    assertEquals(d.ensure(), Unavailable("platform-unsupported"))
    assertEquals(d.availability, Unavailable("platform-unsupported"))
  }

  // ── zip 只提取 ffmpeg + 路径穿越防护 ────────────────────────────────────

  test("zip 只提取 ffmpeg 单文件：忽略目录/ffprobe/ffplay/README，落位内容正确") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-zip")
    val zip = zipFixture(
      work.resolve("ffmpeg.zip"),
      List(
        "ffmpeg-fake/" -> Array.emptyByteArray,
        "ffmpeg-fake/bin/ffprobe.exe" -> "PROBE-FAKE".getBytes(StandardCharsets.UTF_8),
        "ffmpeg-fake/bin/ffplay.exe" -> "PLAY-FAKE".getBytes(StandardCharsets.UTF_8),
        "ffmpeg-fake/bin/ffmpeg.exe" -> "FFMPEG-FAKE-ZIP".getBytes(StandardCharsets.UTF_8),
        "ffmpeg-fake/README.txt" -> "README-FAKE".getBytes(StandardCharsets.UTF_8)
      )
    )
    val build = fixtureBuild(zip, ArchiveFormat.Zip, version = "N-130073-test")
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Windows 11",
      osArch = "arm64",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (url, dest, _, _) => FfmpegOnDemand.defaultFetch(url, dest, 30_000L, 10L * 1024 * 1024),
      probe = _ => true,
      runner = SyncRunner
    )
    val r = d.ensure()
    assertEquals(r, Ready(cacheDir.toNIO.resolve("ffmpeg.exe")))
    val target = cacheDir.toNIO.resolve("ffmpeg.exe")
    assertEquals(Files.readString(target), "FFMPEG-FAKE-ZIP")
    assertEquals(cacheFiles(cacheDir), List("ffmpeg.exe", MetadataFileName))
    val meta = io.circe.parser.parse(Files.readString(cacheDir.toNIO.resolve(MetadataFileName))).toOption.get
    assertEquals(meta.hcursor.downField("version").as[String].toOption, Some("N-130073-test"))
    assertEquals(meta.hcursor.downField("platform").as[String].toOption, Some("test-platform"))
  }

  test("zip 路径穿越防护：不安全条目名整包拒绝；isUnsafeArchiveEntry 判据表") {
    assert(isUnsafeArchiveEntry("../evil.exe"))
    assert(isUnsafeArchiveEntry("..\\evil.exe"))
    assert(isUnsafeArchiveEntry("ffmpeg/bin/../../evil.exe"))
    assert(isUnsafeArchiveEntry("/etc/passwd"))
    assert(isUnsafeArchiveEntry("C:\\Windows\\evil.exe"))
    assert(isUnsafeArchiveEntry("C:evil.exe"))
    assert(isUnsafeArchiveEntry(null))
    assert(!isUnsafeArchiveEntry("ffmpeg-fake/bin/ffmpeg.exe"))
    assert(!isUnsafeArchiveEntry("./ffmpeg.exe"))
    assert(!isUnsafeArchiveEntry("a..b/ffmpeg.exe"))

    val work = Files.createTempDirectory("ffmpeg-traversal")
    val zip = zipFixture(
      work.resolve("evil.zip"),
      List(
        "../evil.exe" -> "EVIL".getBytes(StandardCharsets.UTF_8),
        "ffmpeg-fake/bin/ffmpeg.exe" -> "OK".getBytes(StandardCharsets.UTF_8)
      )
    )
    val destDir = Files.createDirectory(work.resolve("out"))
    val dest = destDir.resolve("ffmpeg.exe")
    val res = FfmpegOnDemand.extractArchive(zip, ArchiveFormat.Zip, dest, "ffmpeg.exe", 1024L * 1024)
    assertEquals(res, Left("unsafe-archive-entry"))
    assert(!Files.exists(dest), "拒绝时不落目标文件")
    assert(!Files.exists(work.getParent.resolve("evil.exe")), "不发生路径穿越写")

    // 下载器层面同样拒绝并清理
    val cacheDir = newCacheDir()
    val build = fixtureBuild(zip, ArchiveFormat.Zip)
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Windows 11",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (url, dst, _, _) => FfmpegOnDemand.defaultFetch(url, dst, 30_000L, 10L * 1024 * 1024),
      probe = _ => true,
      runner = SyncRunner
    )
    assertEquals(d.ensure(), Unavailable("unsafe-archive-entry"))
    assertEquals(cacheFiles(cacheDir), Nil)
  }

  test("zip 不含 ffmpeg 条目 ⇒ ffmpeg-not-found-in-archive；解压体积上限 ⇒ extracted-too-large 且清理") {
    val work = Files.createTempDirectory("ffmpeg-zip-misc")
    val zip = zipFixture(
      work.resolve("no-ffmpeg.zip"),
      List("bin/ffprobe.exe" -> "P".getBytes(StandardCharsets.UTF_8))
    )
    val dest = work.resolve("out-ffmpeg.exe")
    assertEquals(
      FfmpegOnDemand.extractArchive(zip, ArchiveFormat.Zip, dest, "ffmpeg.exe", 1024L * 1024),
      Left("ffmpeg-not-found-in-archive")
    )
    assert(!Files.exists(dest))

    val gz = gzFixture(work.resolve("big.gz"), ("X" * 5000).getBytes(StandardCharsets.UTF_8))
    val dest2 = work.resolve("out-big")
    assertEquals(
      FfmpegOnDemand.extractArchive(gz, ArchiveFormat.Gzip, dest2, "ffmpeg", 1000L),
      Left("extracted-too-large")
    )
    assert(!Files.exists(dest2), "超限解压必须清理半成品")

    // defaultFetch 体积上限（file:// 夹具 > maxBytes）
    val dst3 = work.resolve("dl-big")
    assertEquals(
      FfmpegOnDemand.defaultFetch(gz.toUri.toString, dst3, 30_000L, 10L),
      Left("download-too-large")
    )
    assert(!Files.exists(dst3))
  }

  test("下载完成能力探测不通过 ⇒ capability-missing 且不落位") {
    val cacheDir = newCacheDir()
    val work = Files.createTempDirectory("ffmpeg-incapable")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val build = fixtureBuild(gz, ArchiveFormat.Gzip)
    val d = new Downloader(
      cacheDir = cacheDir,
      osName = "Linux",
      buildOverride = Some(build),
      configJson = () => "",
      env = _ => None,
      fetch = (url, dest, _, _) => FfmpegOnDemand.defaultFetch(url, dest, 30_000L, 10L * 1024 * 1024),
      probe = _ => false,
      runner = SyncRunner
    )
    assertEquals(d.ensure(), Unavailable("capability-missing"))
    assertEquals(cacheFiles(cacheDir), Nil)
  }

  // ── stub HTTP 夹具 ─────────────────────────────────────────────────────

  test("stub HTTP：200 下载 gzip 夹具成功；404 ⇒ http-404；超时 ⇒ download-timeout") {
    val work = Files.createTempDirectory("ffmpeg-http")
    val gz = gzFixture(work.resolve("ffmpeg.gz"))
    val gzBytes = Files.readAllBytes(gz)
    val server = com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0)
    server.createContext(
      "/ffmpeg.gz",
      ex =>
        ex.sendResponseHeaders(200, gzBytes.length.toLong)
        val out = ex.getResponseBody
        out.write(gzBytes)
        out.close()
    )
    server.createContext(
      "/missing",
      ex =>
        ex.sendResponseHeaders(404, -1L); ex.close()
    )
    val slowGate = new CountDownLatch(1)
    server.createContext(
      "/slow",
      ex =>
        // 有界等待一个真实信号（测试 finally 释放），让客户端 300ms 读超时先到。
        slowGate.await(2, TimeUnit.SECONDS)
        ex.sendResponseHeaders(200, -1L)
        ex.close()
    )
    server.start()
    try
      val base = s"http://127.0.0.1:${server.getAddress.getPort}"
      val dst = work.resolve("dl.gz")
      assertEquals(
        FfmpegOnDemand.defaultFetch(s"$base/ffmpeg.gz", dst, 10_000L, 10L * 1024 * 1024),
        Right(())
      )
      assert(java.util.Arrays.equals(Files.readAllBytes(dst), gzBytes))
      assertEquals(
        FfmpegOnDemand.defaultFetch(s"$base/missing", work.resolve("dl404.gz"), 10_000L, 10L * 1024 * 1024),
        Left("http-404")
      )
      // 短超时 + 慢响应 ⇒ download-timeout（连接超时/读超时映射）
      val slowRes =
        FfmpegOnDemand.defaultFetch(s"$base/slow", work.resolve("dl-slow.gz"), 300L, 10L * 1024 * 1024)
      println(s"[ondemand-http] slowRes=$slowRes")
      assert(
        slowRes == Left("download-timeout") || slowRes == Left("download-failed"),
        s"slow endpoint must fail honestly: $slowRes"
      )
    finally
      slowGate.countDown()
      server.stop(0)
  }

end FfmpegOnDemandSpec
