package nebflow.core.project

import cats.effect.IO
import io.circe.{Json, Printer}
import nebflow.Version
import nebflow.core.AtomicJson

import java.security.MessageDigest
import java.time.Instant

import scala.collection.mutable

/**
 * `.nebflow/tools/` 工作区卫生脚本**自动装配**（nebflow-tools-autoprovision 批，
 * 作者 2026-12-14 11:27 裁定「引擎自动装配」——不靠插件带、不靠手工拷）。
 *
 * 装配对象 = 三个卫生检查脚本（stand-dev 插件文档 workspace-artifacts.md 的调用约定
 * `node .nebflow/tools/<script>.mjs` 即本装配的目标布局）：
 *   - `check-root-hygiene.mjs`（根目录只读巡检，CONVENTIONS §6.5）
 *   - `gen-root-index.mjs`（根层索引生成/校验，CONVENTIONS §6.2(b)）
 *   - `gen-root-whitelist.mjs`（根目录白名单生成/校验，CONVENTIONS §6.2(a)）
 *
 * **单一源**（硬约束）：脚本唯一源 = 仓内 `scripts/nebflow-tools/`，构建期经
 * build.sbt `Compile / unmanagedResources` 打进 jar/classpath 根（与 VERSION /
 * brand.conf 同款松散资源，无 `-D` 开关条件）——[[ClasspathToolsSource]] 运行期从
 * classpath 读，仓内与 jar 内永不出现第二份可漂移拷贝。
 *
 * **只写 `.nebflow/tools/`**（硬约束）：装配面 = `<ws>/.nebflow/tools/` 下的三个
 * 脚本 + 一个清单件（[[ManifestName]]，记录已装版本与逐件内容 sha256），绝不触碰
 * 工作区任何其它路径。
 *
 * **幂等 + 不覆盖用户改动**（硬约束），逐件四态：
 *   1. 盘上缺件 ⇒ 装入（installed）；
 *   2. 盘上内容哈希 == 源哈希 ⇒ 不重写（连 mtime 都不动；清单未在案则回填收编）；
 *   3. 盘上内容 == 上次装配哈希（清单在案，用户没碰过）⇒ 版本前进时原位替换
 *      （updated；`--force` 同路，标注 force）；
 *   4. 盘上内容既非源哈希也非上次装配哈希（用户改过 / 清单缺席的来历不明件）⇒
 *      **保留不覆盖**（kept），报告与日志落 WARN 并指路强制刷新
 *      （`stand projects tools-refresh --force`）；清单条目保持不动（若在案）——
 *      绝不把用户字节误记为引擎已装基线，否则下一轮版本前进就会覆盖用户改动。
 *
 * **时机**（三入口共用本单点）：
 *   ① 项目创建 / 同工作区挂载 —— `ProjectStore.ensureScaffoldSync`（脚手架单点，
 *     作者 2026-09-17 12:09 裁定「缺件即补、既有永不覆盖」的同一形态）；
 *   ② 引擎启动对全部本机项目补齐一次 —— GatewayMain `nebflowToolsBackfill`；
 *   ③ 显式刷新 —— CLI `stand projects tools-refresh [--project <name>] [--force]`。
 *   设备项目（workspace 为远端本盘路径）不在本批 —— 本机落笔即 G.12 路径错觉，
 *   留作后续（远端腿经设备通道做同样幂等装配）。
 *
 * **可观测**：每件装配落逐件读数（[[ProjectStore.ScaffoldItem]] 形，与脚手架报告
 * 同形同面），调用方（脚手架摘要 / 启动腿 / CLI）原样透传。装配整体 fail-soft——
 * 任何异常折算成一条 `created=false` 读数，绝不拖垮创建/挂载/启动链。
 *
 * Windows / macOS：路径全程 os-lib（两侧同语义）；内容按 `Array[Byte]` 原样落盘
 * （不换行归一），哈希跨平台字节级稳定。
 */
object NebflowToolsProvision:

  /** 装配的三个卫生脚本（单一源 scripts/nebflow-tools/，构建期装入 classpath 根）。 */
  val ScriptNames: List[String] =
    List("check-root-hygiene.mjs", "gen-root-index.mjs", "gen-root-whitelist.mjs")

  /** 清单件名（落 `<ws>/.nebflow/tools/` 下，记录已装版本与逐件内容哈希）。 */
  val ManifestName: String = "nebflow-tools-manifest.json"

  private val ManifestSchema = "nebflow-tools-manifest/1"

  /** 脚本内容源：生产 = jar 内 classpath（单一源，构建期打包）；测试 = 显式字节。 */
  trait ToolsSource:
    /** 引擎版本串（进清单；版本前进即触发第 3 态幂等替换的观察面）。 */
    def version: String
    /** 脚本字节；None = 装配源缺件（打包缺陷面，报告披露、绝不静默）。 */
    def content(name: String): Option[Array[Byte]]

  /** classpath 根读取（`Version.string` 读 VERSION 的同款松散资源面）。 */
  object ClasspathToolsSource extends ToolsSource:
    def version: String = Version.string
    def content(name: String): Option[Array[Byte]] =
      Option(getClass.getClassLoader.getResourceAsStream(name)).map { is =>
        try is.readAllBytes()
        finally is.close()
      }

  /**
   * 一次装配的读数：逐件 [[ProjectStore.ScaffoldItem]]（created = 本次写盘）+ 引擎
   * 版本 + 被保留的用户改动件清单（调用方 WARN 面数据源）。
   */
  final case class ToolsProvisionReport(
    items: List[ProjectStore.ScaffoldItem],
    version: String,
    userModified: List[String]
  )

  /** Effectful 装配（阻塞池）；三入口（脚手架 / 启动腿 / CLI）共用。 */
  def provision(
    ws: os.Path,
    source: ToolsSource = ClasspathToolsSource,
    force: Boolean = false
  ): IO[ToolsProvisionReport] =
    IO.blocking(provisionSync(ws, source, force))

  /**
   * 同步装配本体。整体 fail-soft：异常折算一条读数返回，绝不抛给调用方
   * （创建/挂载/启动链永不被装配拖垮；脚本盘上状态原样不动）。
   */
  def provisionSync(
    ws: os.Path,
    source: ToolsSource = ClasspathToolsSource,
    force: Boolean = false
  ): ToolsProvisionReport =
    try provisionSyncInner(ws, source, force)
    catch case e: Throwable =>
      ToolsProvisionReport(
        List(ProjectStore.ScaffoldItem(
          ".nebflow/tools/",
          created = false,
          detail = s"provision failed: ${describe(e)} (scripts left as-is)"
        )),
        source.version,
        Nil
      )

  private def provisionSyncInner(
    ws: os.Path,
    source: ToolsSource,
    force: Boolean
  ): ToolsProvisionReport =
    // 工作区不存在 ⇒ 跳过（启动补齐腿 / CLI 的护栏：绝不借此复活已删工作区）。
    if !os.exists(ws) then
      ToolsProvisionReport(
        List(ProjectStore.ScaffoldItem(
          ".nebflow/tools/",
          created = false,
          detail = "workspace missing; skipped (provisioning never resurrects a deleted workspace)"
        )),
        source.version,
        Nil
      )
    else
      val tools = ws / ".nebflow" / "tools"
      os.makeDir.all(tools)
      val manifestPath = tools / ManifestName
      val baseManifest = readManifest(manifestPath)
      var files = baseManifest.files
      var dirty = false
      val userModified = mutable.ListBuffer.empty[String]

      val items = ScriptNames.map { name =>
        source.content(name) match
          case None =>
            ProjectStore.ScaffoldItem(
              name, created = false,
              detail = "embedded resource missing (packaging bug); nothing written"
            )
          case Some(bytes) =>
            val res = provisionOne(name, bytes, tools, files, source, force, userModified)
            if res.manifestDirty then dirty = true
            files = res.files
            res.item
      }

      // 只有确实发生了写盘 / 清单回填才落清单（哈希相同的复跑连清单 mtime 都不动）。
      if dirty then writeManifest(manifestPath, source.version, files)
      ToolsProvisionReport(items, source.version, userModified.toList)
    end if
  end provisionSyncInner

  /** 单件装配结果（读数 + 清单是否需重落 + 更新后的清单条目表）。 */
  private final case class OneResult(
    item: ProjectStore.ScaffoldItem,
    manifestDirty: Boolean,
    files: Map[String, ManifestEntry]
  )

  /**
   * 单件装配决策（幂等四态，见对象头注释）。
   * 「kept」态返回 `manifestDirty=false` 且条目表原样 —— 清单绝不记录用户字节。
   */
  private def provisionOne(
    name: String,
    bytes: Array[Byte],
    tools: os.Path,
    files: Map[String, ManifestEntry],
    source: ToolsSource,
    force: Boolean,
    userModified: mutable.ListBuffer[String]
  ): OneResult =
    val wantSha = sha256(bytes)
    val wantEntry = ManifestEntry(
      sha256 = wantSha, size = bytes.length.toLong,
      version = source.version, installedAt = nowIso()
    )
    val target = tools / name

    if !os.exists(target) then
      // ① 缺件 ⇒ 装入
      os.write.over(target, bytes)
      OneResult(ProjectStore.ScaffoldItem(name, created = true, detail = s"installed (${source.version})"), manifestDirty = true, files = files + (name -> wantEntry))
    else
      val curSha = sha256(os.read.bytes(target))
      if curSha == wantSha then
        // ② 内容哈希相同：绝不重写；清单未在案/在案哈希漂移则回填收编（installedAt 沿用旧案）。
        files.get(name) match
          case Some(e) if e.sha256 == wantSha =>
            OneResult(ProjectStore.ScaffoldItem(name, created = false, detail = "content hash unchanged; not rewritten"), manifestDirty = false, files)
          case maybeOld =>
            val adopt = wantEntry.copy(installedAt = maybeOld.fold(nowIso())(_.installedAt))
            OneResult(ProjectStore.ScaffoldItem(name, created = false, detail = "content hash unchanged; not rewritten"), manifestDirty = true, files + (name -> adopt))
      else if force then
        // ③ --force：用户改动也覆盖（显式刷新的接管语义）。
        os.write.over(target, bytes)
        OneResult(ProjectStore.ScaffoldItem(name, created = true, detail = s"force refresh overwrote user-modified file (${source.version})"), manifestDirty = true, files + (name -> wantEntry))
      else if files.get(name).exists(_.sha256 == curSha) then
        // ③ 上次装配后无人动过 ⇒ 版本前进原位替换。
        os.write.over(target, bytes)
        OneResult(ProjectStore.ScaffoldItem(name, created = true, detail = s"updated to ${source.version} (unchanged since last install)"), manifestDirty = true, files + (name -> wantEntry))
      else
        // ④ 用户改过（或清单缺席的来历不明件）：保留 + WARN；清单条目原样不动。
        userModified += name
        OneResult(
          ProjectStore.ScaffoldItem(
            name, created = false,
            detail = "user-modified since last install; kept — force refresh: stand projects tools-refresh --force"
          ),
          manifestDirty = false,
          files
        )
    end if
  end provisionOne

  // ── 清单（版本 + 逐件内容哈希）───────────────────────────────────────────

  private final case class ManifestEntry(sha256: String, size: Long, version: String, installedAt: String)

  private final case class Manifest(version: String, files: Map[String, ManifestEntry])

  private def nowIso(): String = Instant.now().toString

  /**
   * 读清单：缺席 / 不可解析 ⇒ 按无清单保守重建（下轮 dirty 写修复）。损坏件不静默
   * 的证据面由装配报告承载（kept/WARN 会暴露字节差异），清单本体无历史可保 ——
   * 不做改名留证（多一份机器件，零读面）。
   */
  private def readManifest(path: os.Path): Manifest =
    if !os.exists(path) then Manifest(version = "", files = Map.empty)
    else
      try
        io.circe.parser.parse(os.read(path)) match
          case Right(json) =>
            val files = json.hcursor.get[Map[String, Json]]("files").toOption
              .getOrElse(Map.empty)
              .flatMap { case (name, j) => parseEntry(j).map(name -> _) }
            Manifest(json.hcursor.get[String]("version").toOption.getOrElse(""), files)
          case Left(_) => Manifest(version = "", files = Map.empty)
      catch case _: Throwable => Manifest(version = "", files = Map.empty)

  private def parseEntry(j: Json): Option[ManifestEntry] =
    val c = j.hcursor
    for
      sha <- c.get[String]("sha256").toOption
      size <- c.get[Long]("size").toOption
      ver <- c.get[String]("version").toOption
      at <- c.get[String]("installedAt").toOption
    yield ManifestEntry(sha, size, ver, at)

  /** 落清单（原子写）；序列化结果与盘上逐字节一致则不写（幂等面连 mtime 都不动）。 */
  private def writeManifest(path: os.Path, version: String, files: Map[String, ManifestEntry]): Unit =
    val doc = Json.obj(
      "schema" -> Json.fromString(ManifestSchema),
      "version" -> Json.fromString(version),
      "updatedAt" -> Json.fromString(nowIso()),
      "files" -> Json.fromFields(files.map { (name, e) =>
        name -> Json.obj(
          "sha256" -> Json.fromString(e.sha256),
          "size" -> Json.fromLong(e.size),
          "version" -> Json.fromString(e.version),
          "installedAt" -> Json.fromString(e.installedAt)
        )
      }.toSeq)
    )
    val serialized = Printer.spaces2.print(doc) + "\n"
    if !os.exists(path) || os.read(path) != serialized then
      AtomicJson.writeSync(path, serialized)

  private def sha256(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  private def describe(e: Throwable): String =
    Option(e.getMessage).getOrElse(e.toString)

end NebflowToolsProvision
