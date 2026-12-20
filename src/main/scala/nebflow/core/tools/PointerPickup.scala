package nebflow.core.tools

import cats.effect.IO
import cats.effect.kernel.Outcome
import nebflow.shared.{NebflowLogger, PathUtil}

/**
 * PointerPickup —— 浏览面单件取件的本地落盘（v2.1 阶段 1 §C.2「按需取件」的
 * 落位单点；产物指针登记不迁移语义的本地读数端）。
 *
 * WS 文件浏览器 `device` 腿（handleReadFile）把对端单件经 scope=browse 通道
 * （RemoteExecutor.transferGetScoped——出口白名单在对端闸）取回字节后落在这里，
 * 帧回 `absPath` = 落盘件：文本腿内联 content；二进制腿由前端经 `/api/nf-file`
 * 取回本地落盘件。
 *
 * **落位 = `<dataRoot>/uploads/pickups/<pointerHash>/<name>`**（作者裁定记录）：
 * `uploads` 既是 NfDataRootAllowlist 既有成员（/api/nf-file 对二进制腿放行——
 * 取件本来就是用户点击要看的面），也是 EgressWhitelist 既有固定根——零策略表
 * 改动。子目录 `pickups/` 与网页上传件隔离；被上传清扫误删也无害（指针可重取，
 * 见下）。
 *
 * `pointerHash` = sha256(`<deviceId>|<remotePath>`) 前 16 hex——指针幂等键：
 * 同一 (device, path) 重取**覆盖**落盘件（缓存语义：新字节胜出，mtime 刷新 =
 * TTL 滑窗）。**字节不迁移**：登记面（TaskLedger 注记 / ExternalEvent
 * artifactPointers）只记 (device, path) 指针，落盘件是按需取件的临时可读副本。
 *
 * **指针注记（2026-12-20 nf-ticket refetch 批）**：`save` 同桶落一枚
 * `<hash>/pointer.json`（`{"device":…,"path":…}`）——把「登记面只记指针」的
 * 那份指针**就地**留给落位桶自己一份。缘由：pickup **路径**里的 hash 是单向
 * 哈希，字节被 TTL 清扫后，端点面（/api/nf-ticket / /api/nf-file）拿着路径
 * 无法反解出 (device, path)，设计承诺的「指针可重取」（本头注上行）在
 * 「指着已清扫 pickup 的指针」这一面断链。注记让**任何**持有 pickup 路径的
 * 消费面都能问回指针并从来源设备重取（[[refetch]]——既有 scope=browse 通道，
 * 对端 EgressWhitelist 照闸，零新传输、零扩权）。注记体量 = 百字节级，与
 * artifactPointers 永久登记同类 ⇒ **不参与 TTL 清扫**（字节照扫，见下）。
 *
 * TTL 清扫 = [[CapturePull]] 同族（7 天、逐件 INFO `[pickups-ttl]` 留痕、
 * 🔴 禁静默删；空目录回收，根保留）。清扫 fiber 挂在 RemoteExecutor.initialize
 * （与 captures 清扫同一条 6h 周期）。**注记豁免**：`pointer.json` 不按字节
 * TTL 删——它就是登记面本身；持注记的桶不回收目录。
 */
object PointerPickup:

  private val logger = NebflowLogger.forName("stand.core.tools.pointer-pickup")

  /** TTL：7 天（与 CapturePull.CaptureTtlMs 同值同族；单点对齐禁两处漂移——引用它）。 */
  val PickupTtlMs: Long = CapturePull.CaptureTtlMs

  /** 指针注记文件名（桶内常驻；不参与字节 TTL 清扫——见头注「指针注记」）。 */
  val NoteName: String = "pointer.json"

  /** 一枚 pickup 桶的来源指针（注记的解析形态）。 */
  final case class Pointer(deviceId: String, remotePath: String):
    /** 单飞键 = 指针幂等键（与桶名同源）。 */
    def key: String = pointerHash(deviceId, remotePath)

  /** 单件大小闸的对端（发送侧）口径 = RemoteExecutor.MaxScopedFetchBytes；本侧不再设闸。 */

  /** 落盘根（def 非 val：dataRoot 可重定向——f1cd3709 规则）。 */
  def pickupsRoot: os.Path = PathUtil.dataRoot / "uploads" / "pickups"

  /** 指针幂等键：sha256(`<deviceId>|<remotePath>`) 前 16 hex。 */
  def pointerHash(deviceId: String, remotePath: String): String =
    val d = java.security.MessageDigest.getInstance("SHA-256")
    d.digest(s"$deviceId|$remotePath".getBytes("UTF-8")).map(b => f"${b & 0xff}%02x").mkString.take(16)

  /**
   * 落盘路径单点：`pickups/<pointerHash>/<消毒后 basename>`（消毒序与 [[save]] 同款）。
   *
   * 2026-10-20（M2 分块取件腿）：从 `save` 提出为独立入口——分块拉取腿（BrowseGetCursor）
   * 要在**首块之前**就知道落点（对既有部分件做续传对齐），不能再等整件到齐才算名。
   * 与 `save` 同一消毒序（同一条 basename 正则），禁第二份实现。
   */
  def pickupPath(deviceId: String, remotePath: String): os.Path =
    val dir = pickupsRoot / pointerHash(deviceId, remotePath)
    val base = remotePath.replaceAll("""[/\\]""", "/").split("/").lastOption.getOrElse("pickup")
    val safe = base.replaceAll("""[^A-Za-z0-9._\-]""", "_").take(80)
    dir / safe

  /**
   * 落盘：`pickups/<pointerHash>/<消毒后 basename>` + 同桶**指针注记**
   * `pointer.json`（见头注；幂等覆盖——同桶同一指针，重写零害）。同名重取覆盖
   * （缓存语义）；basename 消毒防穿越/非法字符（消毒序单点 = [[pickupPath]]）。
   */
  def save(deviceId: String, remotePath: String, content: Array[Byte]): os.Path =
    val dir = pickupsRoot / pointerHash(deviceId, remotePath)
    os.makeDir.all(dir)
    val f = pickupPath(deviceId, remotePath)
    os.write.over(f, content)
    writeNote(deviceId, remotePath, dir)
    logger.info(s"[pickup] saved remote pointer $deviceId:$remotePath -> $f (${content.length} bytes)")
    f

  /**
   * 指针注记落盘（best-effort：注记写失败只 WARN——字节落位是主产物，注记缺失
   * 只退化「该桶不可自动重取」，绝不反噬取件本身）。已存在即跳过（幂等：桶 =
   * 指针哈希，注记同源；省掉每次取件的无谓重写）。
   */
  def note(deviceId: String, remotePath: String): Unit =
    try
      val dir = pickupsRoot / pointerHash(deviceId, remotePath)
      if os.exists(dir / NoteName) then ()
      else writeNote(deviceId, remotePath, dir)
    catch
      case e: Throwable =>
        logger.warn(s"[pickup] pointer note write failed for $deviceId:$remotePath: ${e.getMessage}")

  private def writeNote(deviceId: String, remotePath: String, dir: os.Path): Unit =
    try
      val note = dir / NoteName
      val json = io.circe.Json.obj(
        "device" -> io.circe.Json.fromString(deviceId),
        "path" -> io.circe.Json.fromString(remotePath)
      )
      os.write.over(note, json.noSpaces.getBytes("UTF-8"))
    catch
      case e: Throwable =>
        logger.warn(s"[pickup] pointer note write failed for $deviceId:$remotePath: ${e.getMessage}")

  /** 读一枚桶的指针注记（缺文件 / 坏 JSON / 字段缺失 ⇒ None——该桶不可自动重取）。 */
  def pointerOfBucket(hash: String): Option[Pointer] =
    try
      val note = pickupsRoot / hash / NoteName
      if !os.exists(note) then None
      else
        io.circe.parser.parse(os.read(note)).toOption.flatMap { json =>
          for
            device <- json.hcursor.downField("device").as[String].toOption.map(_.trim).filter(_.nonEmpty)
            path <- json.hcursor.downField("path").as[String].toOption.map(_.trim).filter(_.nonEmpty)
          yield Pointer(device, path)
        }
    catch case _: Throwable => None

  /**
   * 一个绝对路径是否是 pickup 落位：`<pickupsRoot>/<16hex>/<file>`，且**不是**
   * 注记自己。返回 `(桶名, 归一路径)`。纯词法判定（零 IO）——存在性判据归调用方。
   */
  def pickupPlacement(abs: java.nio.file.Path): Option[(String, java.nio.file.Path)] =
    try
      val root = pickupsRoot.toNIO.normalize()
      val norm = abs.normalize()
      if !norm.startsWith(root) then None
      else
        val rel = root.relativize(norm)
        if rel.getNameCount != 2 then None
        else
          val bucket = rel.getName(0).toString
          val name = rel.getName(1).toString
          val hexOk = bucket.length == 16 && bucket.forall(c => c.isDigit || (c >= 'a' && c <= 'f'))
          if hexOk && name != NoteName then Some((bucket, norm)) else None
    catch case _: Throwable => None

  // ── 从设备重取（nf-ticket refetch 批 2026-12-20）──────────────────────────
  //
  // 既有 scope=browse 链的原样复用（零新传输）：RemoteExecutor.resolveBrowseDevice
  // （self 指针 = 本机腿并显式读本机文件）→ [[RemotePickupFetch.fetch]]（对端
  // EgressWhitelist 照闸 + 分块校验 + 指纹探测近端缓存优先）→ [[save]] 幂等落盘
  // （mtime 刷新 = TTL 滑窗重开 ⇒ 被反复读取的 pickup 事实上获得「按引用保护」）。
  // 任何失败 = Left(可读原因)，绝不静默；single-flight 按指针幂等键去重——同一
  // 桶并发 N 个铸票/取件请求只发一次设备拉取。

  /** in-flight 表（指针幂等键 → 共享完成值）；owner 落键、完成（含失败/取消）即摘键。 */
  private val inFlight =
    new java.util.concurrent.ConcurrentHashMap[String, IO[Either[String, os.Path]]]()

  /**
   * single-flight 原语（nf-ticket refetch 批 2026-12-20）：同 key 并发调用共享
   * **一次**执行——owner 独跑 task，结果经 [[IO.deferred]] 广播（`get` 可被任意
   * 多个 fiber 重跑 ⇒ 共享值幂等，这是关键：CE `memoize` 的外层重跑会**再启动**
   * 一次执行，不能当共享值复用——2026-12-20 spec 并发读数钉死的事实）。owner
   * 成功/失败/取消都会 complete deferred 并摘键，绝不吊死 join 方。抽成显式入口
   * = spec 可直测（并发读数），refetch 只是它的一个键域。
   */
  private[tools] def singleFlight(
    key: String,
    task: IO[Either[String, os.Path]]
  ): IO[Either[String, os.Path]] =
    IO.defer {
      Option(inFlight.get(key)) match
        case Some(running) => running
        case None =>
          IO.deferred[Either[Throwable, Either[String, os.Path]]].flatMap { dfr =>
            val shared: IO[Either[String, os.Path]] = dfr.get.flatMap(IO.fromEither)
            val owner: IO[Either[String, os.Path]] = task
              .guaranteeCase {
                case Outcome.Succeeded(fa) => fa.attempt.flatMap(dfr.complete).void
                case Outcome.Errored(e) => dfr.complete(Left(e)).void
                case Outcome.Canceled() =>
                  dfr
                    .complete(Left(new java.util.concurrent.CancellationException(s"single-flight $key canceled")))
                    .void
              }
              .guarantee(IO(inFlight.remove(key)))
            IO(inFlight.putIfAbsent(key, shared)).flatMap {
              case null => owner
              case existing => existing
            }
          }
    }

  /** 从来源设备重取一枚指针的字节并幂等落盘。绝不抛（失败 = Left）。 */
  def refetch(pointer: Pointer): IO[Either[String, os.Path]] =
    singleFlight(pointer.key, doRefetch(pointer))

  private def doRefetch(pointer: Pointer): IO[Either[String, os.Path]] =
    RemoteExecutor.current match
      case None => IO.pure(Left("remote executor not initialized (NebLink disabled?)"))
      case Some(re) =>
        re.resolveBrowseDevice(pointer.deviceId).flatMap {
          case Left(err) => IO.pure(Left(err))
          case Right(None) =>
            // self 指针：来源就是本引擎——从本机源件重取（与 PopTool self 腿同判）。
            IO.blocking {
              val src = os.Path(pointer.remotePath, os.pwd)
              if os.exists(src) && os.isFile(src) then
                Right(save(pointer.deviceId, pointer.remotePath, os.read.bytes(src)))
              else Left(s"source file no longer exists locally: ${pointer.remotePath}")
            }.handleErrorWith(e => IO.pure(Left(Option(e.getMessage).getOrElse(e.getClass.getSimpleName))))
          case Right(Some(peer)) =>
            RemotePickupFetch.fetch(re, peer, pointer.remotePath).map(_.map(_.pickup))
        }

  /**
   * [[nebflow.gateway.NfFilePolicy]] `nfFileVerdict` 的**默认重取腿**（nf-ticket
   * refetch 批 2026-12-20）：给一条缺失路径——
   *   - 不是 pickup 落位 ⇒ `None`（调用方维持原 not-found，逐字节不变）；
   *   - 是落位但无注记 / 重取失败 ⇒ `None`（调用方给 `pickup-expired` 判决）；
   *   - 重取成功 ⇒ `Some(新落位)`（mtime 已刷新 = TTL 滑窗重开）。
   * 每一步都 INFO/WARN 留痕（🔴 禁静默）。
   */
  def verdictRefetch(missing: java.nio.file.Path): IO[Option[java.nio.file.Path]] =
    pickupPlacement(missing) match
      case None => IO.pure(None)
      case Some((bucket, _)) =>
        pointerOfBucket(bucket) match
          case None =>
            logger
              .warn(s"[pickup-refetch] no pointer note in bucket $bucket — cannot re-fetch (pre-note pickup)")
              .as(None)
          case Some(pointer) =>
            refetch(pointer).flatMap {
              case Right(p) =>
                logger
                  .info(s"[pickup-refetch] re-fetched $bucket from ${pointer.deviceId}:${pointer.remotePath} -> $p")
                  .as(Some(p.toNIO))
              case Left(err) =>
                logger
                  .warn(
                    s"[pickup-refetch] device re-fetch failed for $bucket (${pointer.deviceId}:${pointer.remotePath}): $err"
                  )
                  .as(None)
            }

  /**
   * TTL 清扫（CapturePull.sweepExpired 同族）：逐件按 mtime 判过期即删，每删一件
   * INFO 一行（`[pickups-ttl]`）；空目录回收（根保留）。返回删除件数。
   * 🔴 指针注记（[[NoteName]]）**豁免**：注记 = 登记面本身（artifactPointers 同类，
   * 永久登记），删了「指针可重取」就断链；持注记的桶因非空也不被目录回收。
   */
  def sweepExpired(now: Long = System.currentTimeMillis()): IO[Int] = IO
    .blocking {
      val root = pickupsRoot
      if !os.exists(root) then 0
      else
        var removed = 0
        os.walk(root).filter(os.isFile(_)).foreach { f =>
          if f.last == NoteName then () // 注记豁免（见头注/方法注）
          else
            val age = now - os.mtime(f)
            if age > PickupTtlMs then
              val bucket = f.relativeTo(root).segments.headOption.getOrElse("?")
              os.remove(f)
              removed += 1
              logger.info(s"[pickups-ttl] removed ${f.last} (age=${age / 86400000L}d > 7d TTL, pointer=$bucket)")
        }
        // 清掉空掉的指针目录（根目录保留；带注记的桶非空 = 自然保留）
        os.walk(root).foreach(d => if os.isDir(d) && d != root && os.list(d).isEmpty then os.remove(d))
        removed
    }
    .handleErrorWith { e =>
      logger.warn(s"[pickups-ttl] sweep failed: ${e.getMessage}").as(0)
    }

end PointerPickup
