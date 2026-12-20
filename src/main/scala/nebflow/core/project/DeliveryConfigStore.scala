package nebflow.core.project

import io.circe.Json
import io.circe.parser.decode
import io.circe.syntax.*
import nebflow.shared.NebflowLogger

import java.nio.charset.StandardCharsets
import java.nio.file.{Files, Path, StandardCopyOption}

import scala.util.Try

/**
 * 交付配置面板的读写单点（#4801 批 2026-12-14）：`branch-policy.json` 的读 / 写 /
 * 切换校验都在这里，面板（REST）与派发座位解析（P0）读**同一份文件、同一套字段**。
 *
 *  - 字段语义与 [[DeliveryMergeCoordinator.BranchPolicy]] 解码同源：mode 归一 =
 *    [[DeliveryMergeCoordinator.BranchPolicy.normalizeMode]]（P0 口径：缺省 / 未知一律 A）；
 *  - 策略文件定位与 P0「从主检出解析」同锚：`git rev-parse --git-common-dir` 的上一级
 *    （非 git 目录 ⇒ 工作区原地——旧行为等价）；
 *  - 写 = expectedVersion CAS + A→B 校验 + 原子落盘；版本号只增不减（防覆盖）。
 */
object DeliveryConfigStore:

  private val logger = NebflowLogger.forName("stand.delivery.config")

  final case class DeliveryConfig(
    version: Int,
    mode: String,
    developmentLine: String,
    integrationLine: String,
    protectedTargets: List[String],
    gateTier: String,
    acceptCheck: Option[String],
    mergeOnComplete: Boolean,
    fileExists: Boolean,
    policyFileMissing: Boolean = false,
    policySearchedPaths: List[String] = Nil,
    /** 门禁档位来源（台账 #5608 2026-12-20）：manual / derived-verified / derived-unverified；
      * 缺省 manual，老配置缺字段不报错。 */
    gateSource: String = "manual",
    /** 平时档预算（毫秒；0 = 不限）。缺省 15 分钟（作者裁定 2026-12-20 11:01）。 */
    gateBudgetMs: Long = 15L * 60L * 1000L,
    /** 各档实测耗时（毫秒，fast/standard/full；缺档 = 无实测）。 */
    gateDurationMs: Option[Map[String, Long]] = None
  )

  /** 面板可写字段；`acceptCheck` 的 Option[Option] = 不改 / 清空 / 设值。
    * 台账 #5608 扩展：gateTier（生效档位 auto/fast/standard/full）/ gateSource（三态）/
    * gateBudgetMs（预算毫秒，0 = 不限）——三态写校验见 [[DeliveryConfigStore.write]]。 */
  final case class WritePatch(
    mode: Option[String] = None,
    developmentLine: Option[String] = None,
    integrationLine: Option[String] = None,
    acceptCheck: Option[Option[String]] = None,
    /** 缺省 / 未带 = 保持原值不动；Some = 整组覆盖（去空白、去重由 normalizeProtectedTargets 完成）。 */
    protectedTargets: Option[List[String]] = None,
    gateTier: Option[String] = None,
    gateSource: Option[String] = None,
    gateBudgetMs: Option[Long] = None
  )

  /** gateTier 写值域：auto（不固定，执行链自动分档）+ 三个具体档位（作者裁定 2026-12-20 11:01）。 */
  val WritableGateTierIds: Set[String] = Set("auto") ++ GateTiering.Tier.EffectiveIds
  /** gateSource 三态（台账 #5608：manual / derived-verified / derived-unverified）。 */
  val GateSources: Set[String] = Set("manual", "derived-verified", "derived-unverified")
  /** 预算缺省：15 分钟（作者裁定 2026-12-20 11:01：预算默认 15 分钟、可改）。 */
  val DefaultGateBudgetMs: Long = 15L * 60L * 1000L

  /** 保护目标单条最长字符数（分支名或通配；超长整笔拒绝，不静默丢弃）。 */
  private val MaxProtectedTargetLength = 120

  /** 两处守卫（Scala matchesProtected / Python _matches_protected）的受支持写法：
    * 精确分支名（不含 *，可含 /），或单个 * 结尾、不含 / 的非空前缀（如 release*、hotfix-*）。 */
  private def protectedPatternSupported(v: String): Boolean =
    if !v.contains('*') then true
    else
      val prefix = v.dropRight(1)
      v.endsWith("*") && v.count(_ == '*') == 1 && prefix.nonEmpty && !prefix.contains('/')

  /** 保护目标归一：去首尾空白、非空校验、长度上限、写法校验、按原顺序去重；非法项 Left（人话）。 */
  def normalizeProtectedTargets(raw: List[String]): Either[String, List[String]] =
    val trimmed = raw.zipWithIndex.map { case (v, i) => (v.trim, i + 1) }
    trimmed.find { case (v, _) => v.isEmpty } match
      case Some((_, idx)) =>
        Left(s"保护目标第 $idx 项为空，请填写分支名或通配（如 release*、hotfix-*）")
      case None =>
        trimmed.find { case (v, _) => v.length > MaxProtectedTargetLength } match
          case Some((v, idx)) =>
            Left(s"保护目标第 $idx 项太长（超过 $MaxProtectedTargetLength 字符）：${v.take(24)}…")
          case None =>
            trimmed.find { case (v, _) => !protectedPatternSupported(v) } match
              case Some((v, idx)) =>
                Left(
                  s"保护目标第 $idx 项「${v.take(40)}」写法不支持：只支持精确分支名，或以单个 * 结尾的前缀（前缀不含 /，如 release*、hotfix-*）"
                )
              case None =>
                val seen = scala.collection.mutable.LinkedHashSet.empty[String]
                trimmed.foreach { case (v, _) => seen += v }
                Right(seen.toList)

  /** 策略锚点：仓库主检出根（P0 裁定 d 同款判据）。 */
  def primaryRoot(workspace: Path): Path =
    val ws = workspace.toAbsolutePath.normalize
    Try {
      val proc = new ProcessBuilder("git", "-C", ws.toString, "rev-parse", "--git-common-dir")
        .redirectErrorStream(true).start()
      val out = new String(proc.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
      if proc.waitFor() != 0 || out.isEmpty then ws
      else
        val p = Path.of(out)
        val dir = if p.isAbsolute then p else ws.resolve(p).normalize
        dir.getParent match { case parent if parent != null => parent; case _ => ws }
    }.getOrElse(ws)

  private def policyCandidates(workspace: Path): (Path, Path) =
    val root = primaryRoot(workspace)
    (root.resolve(".stand/branch-policy.json"), root.resolve(".nebflow/branch-policy.json"))

  private def canonicalPolicyPath(workspace: Path): Path = policyCandidates(workspace)._1
  private def legacyPolicyPath(workspace: Path): Path = policyCandidates(workspace)._2

  private def policyFile(workspace: Path): Path =
    val (canonical, legacy) = policyCandidates(workspace)
    if Files.isRegularFile(canonical) then canonical
    else if Files.isRegularFile(legacy) then legacy
    else canonical

  private def normalizeMode(raw: Option[String]): String =
    DeliveryMergeCoordinator.BranchPolicy.normalizeMode(raw)

  private def str(j: Json, field: String): Option[String] =
    j.hcursor.downField(field).as[Option[String]].toOption.flatten.map(_.trim).filter(_.nonEmpty)

  /** 读（宽容）：文件缺失 = 缺省配置（mode A / version 1 / 目标线 main），但必须可见
    * （WARN 日志写清找过的两个路径 + 面板数据 policyFileMissing=true）；坏 JSON = Left（人话）。
    * 台账 #5608：gateTier 缺省 auto（生效档位不固定，执行链自动分档）；gateSource 缺省 manual；
    * gateBudgetMs 缺省 15 分钟；老配置缺字段零迁移。 */
  def read(workspace: Path): Either[String, DeliveryConfig] =
    val (canonical, legacy) = policyCandidates(workspace)
    val searched = List(
      canonical.toAbsolutePath.normalize.toString,
      legacy.toAbsolutePath.normalize.toString
    )
    val file =
      if Files.isRegularFile(canonical) then canonical
      else if Files.isRegularFile(legacy) then legacy
      else canonical
    if !Files.isRegularFile(file) then
      logger.warnSync(
        s"branch-policy.json missing: searched ${searched.head} and ${searched.last} " +
          "— delivery config falls back to defaults (mode=A, integrationLine=main)"
      )
      Right(
        DeliveryConfig(
          1, "A", "", "main", Nil, "auto", None, true,
          fileExists = false,
          policyFileMissing = true,
          policySearchedPaths = searched
        )
      )
    else
      decode[Json](Files.readString(file, StandardCharsets.UTF_8)) match
        case Left(err) => Left(s"策略文件不是合法 JSON：${err.getMessage}")
        case Right(j) =>
          val integration = str(j, "integrationLine").getOrElse("main")
          Right(
            DeliveryConfig(
              version = j.hcursor.downField("version").as[Option[Int]].toOption.flatten.getOrElse(1),
              mode = normalizeMode(j.hcursor.downField("mode").as[Option[String]].toOption.flatten),
              developmentLine = str(j, "developmentLine").getOrElse(integration),
              integrationLine = integration,
              protectedTargets =
                j.hcursor.downField("protectedTargets").as[Option[List[String]]].toOption.flatten.getOrElse(Nil),
              gateTier = str(j, "gateTier").getOrElse("auto"),
              acceptCheck = str(j, "acceptCheck"),
              mergeOnComplete = j.hcursor.downField("mergeOnComplete").as[Option[Boolean]].toOption.flatten.getOrElse(true),
              fileExists = true,
              policyFileMissing = false,
              policySearchedPaths = searched,
              gateSource = str(j, "gateSource").getOrElse("manual"),
              gateBudgetMs = j.hcursor.downField("gateBudgetMs").as[Option[Long]].toOption.flatten.getOrElse(DefaultGateBudgetMs),
              gateDurationMs = j.hcursor.downField("gateDurationMs").as[Option[Map[String, Long]]].toOption.flatten
            )
          )

  /** B 模式的门禁齐备口径（台账 #5608 统一）：手填 acceptCheck，**或** derived-verified
    * 登记档（gateTier 为具体档位）——推导且实测跑绿的登记本身就是有效门禁登记；
    * derived-unverified 不算（未实测的不参与自动合入）。 */
  private def gateRegistered(next: DeliveryConfig): Boolean =
    next.acceptCheck.exists(_.trim.nonEmpty) ||
      (next.gateSource == "derived-verified" && GateTiering.Tier.EffectiveIds.contains(next.gateTier))

  private def humanReason(current: DeliveryConfig, next: DeliveryConfig): Option[String] =
    if next.mode != "B" || current.mode == "B" then None
    else if next.integrationLine.trim.isEmpty then Some("目标线（integrationLine）还没设，B 模式没有可自动合入的目标分支")
    else if next.developmentLine.trim.isEmpty then Some("基线（developmentLine）还没设，B 模式不知道从哪条线起树")
    else if !gateRegistered(next) then
      Some("门禁还没配，B 模式的自动合入用不了；先填一条 acceptCheck 门禁命令，或在推导结果卡实测采用一档")
    else None

  /**
   * 写（CAS + 校验 + 原子落盘）。返回落盘后的新配置；拒绝 = Left（人话，面板逐字呈现）。
   */
  def write(workspace: Path, expectedVersion: Int, patch: WritePatch): Either[String, DeliveryConfig] =
    read(workspace).flatMap { current =>
      if expectedVersion != current.version then
        Left("配置刚被其他人更新过，请刷新面板拿到最新版本后再保存")
      else
        val file = policyFile(workspace)
        val existing: Json =
          if current.fileExists then decode[Json](Files.readString(file, StandardCharsets.UTF_8)).getOrElse(Json.fromJsonObject(io.circe.JsonObject.empty))
          else Json.fromJsonObject(io.circe.JsonObject.empty)

        val normalizedMode = patch.mode.map { m => if m.trim.equalsIgnoreCase("B") then "B" else if m.trim.equalsIgnoreCase("A") then "A" else "" }
        normalizedMode match
          case Some("") => Left("模式只能是 A（手动开发）或 B（Auto FIFO Merge）")
          case _ =>
            val normalizedProtected: Either[String, Option[List[String]]] = patch.protectedTargets match
              case None => Right(None)
              case Some(raw) => normalizeProtectedTargets(raw).map(Some(_))

            // 台账 #5608 写校验：gateSource 三态 / gateTier 生效档位值域 / 预算非负。
            val sourceCheck: Either[String, Unit] = patch.gateSource match
              case None => Right(())
              case Some(s) =>
                if GateSources.contains(s.trim) then Right(())
                else Left("档位来源只能是 manual（人工登记）、derived-verified（推导已实测）或 derived-unverified（推导未实测）")
            val tierCheck: Either[String, Unit] = patch.gateTier match
              case None => Right(())
              case Some(t) =>
                val v = t.trim
                if WritableGateTierIds.contains(v) then Right(())
                else Left("固定档只能是 auto（自动分档）、快速门、标准门或全量门")
            val budgetCheck: Either[String, Unit] = patch.gateBudgetMs match
              case None => Right(())
              case Some(ms) => if ms >= 0 then Right(()) else Left("预算不能是负数（0 = 不限）")

            sourceCheck.flatMap { _ =>
              tierCheck.flatMap { _ =>
                budgetCheck.flatMap { _ =>
                  normalizedProtected.flatMap { protectedOpt =>
                    def setOrDrop(obj: io.circe.JsonObject, key: String, value: Option[Json]): io.circe.JsonObject =
                      value match { case Some(v) => obj.add(key, v); case None => obj.remove(key) }

                    var obj = existing.asObject.getOrElse(io.circe.JsonObject.empty)
                    obj = obj.add("version", (current.version + 1).asJson)
                    obj = normalizedMode.map(m => obj.add("mode", m.asJson)).getOrElse(obj)
                    obj = patch.developmentLine.map { v => setOrDrop(obj, "developmentLine", Some(v.trim).filter(_.nonEmpty).map(_.asJson)) }.getOrElse(obj)
                    obj = patch.integrationLine.map { v => obj.add("integrationLine", v.trim.asJson) }.getOrElse(obj)
                    obj = patch.acceptCheck match
                      case Some(set) => setOrDrop(obj, "acceptCheck", set.map(_.trim).filter(_.nonEmpty).map(_.asJson))
                      case None => obj
                    obj = protectedOpt match
                      case Some(list) => obj.add("protectedTargets", list.asJson)
                      case None => obj
                    // 台账 #5608：档位三元组（gateTier / gateSource / gateBudgetMs）——未带保持原值。
                    obj = patch.gateTier.map { v => obj.add("gateTier", v.trim.asJson) }.getOrElse(obj)
                    obj = patch.gateSource.map { v => obj.add("gateSource", v.trim.asJson) }.getOrElse(obj)
                    obj = patch.gateBudgetMs.map { ms => obj.add("gateBudgetMs", ms.asJson) }.getOrElse(obj)

                    val patched = Json.fromJsonObject(obj)
                    // 回环校验：落盘前先过座位解析的解码（integrationLine 非空等不变量在这里兜底）。
                    val roundTrip = decode[DeliveryMergeCoordinator.BranchPolicy](patched.noSpaces) match
                      case Left(err) => Left(s"改出来的策略解析不过：${err.getMessage}")
                      case Right(p) if p.integrationLine.trim.isEmpty => Left("目标线（integrationLine）不能为空")
                      case Right(_) => Right(())

                    roundTrip.flatMap { _ =>
                      val next = decode[Json](patched.noSpaces).getOrElse(patched)
                      val nextConfig = DeliveryConfig(
                        version = current.version + 1,
                        mode = normalizeMode(next.hcursor.downField("mode").as[Option[String]].toOption.flatten),
                        developmentLine = str(next, "developmentLine").getOrElse(str(next, "integrationLine").getOrElse("")),
                        integrationLine = str(next, "integrationLine").getOrElse("main"),
                        protectedTargets = next.hcursor.downField("protectedTargets").as[Option[List[String]]].toOption.flatten.getOrElse(Nil),
                        gateTier = str(next, "gateTier").getOrElse("auto"),
                        acceptCheck = str(next, "acceptCheck"),
                        mergeOnComplete = next.hcursor.downField("mergeOnComplete").as[Option[Boolean]].toOption.flatten.getOrElse(true),
                        fileExists = true,
                        policyFileMissing = false,
                        policySearchedPaths =
                          List(
                            canonicalPolicyPath(workspace).toAbsolutePath.normalize.toString,
                            legacyPolicyPath(workspace).toAbsolutePath.normalize.toString
                          ),
                        gateSource = str(next, "gateSource").getOrElse("manual"),
                        gateBudgetMs = next.hcursor.downField("gateBudgetMs").as[Option[Long]].toOption.flatten.getOrElse(DefaultGateBudgetMs),
                        gateDurationMs = next.hcursor.downField("gateDurationMs").as[Option[Map[String, Long]]].toOption.flatten
                      )
                      humanReason(current, nextConfig) match
                        case Some(reason) => Left(reason)
                        case None =>
                          Try {
                            Files.createDirectories(file.getParent)
                            val tmp = Files.createTempFile(file.getParent, ".tmp-policy-", ".json")
                            Files.writeString(tmp, patched.spaces2 + "\n", StandardCharsets.UTF_8)
                            Try(Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING))
                              .getOrElse { Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING); () }
                          }.map(_ => nextConfig).toEither.left
                            .map(e => Option(e.getMessage).getOrElse(e.getClass.getSimpleName))
                    }
                  }
                }
              }
            }
    }

  /**
   * 耗时写回（台账 #5608 耗时记录点，2026-12-20）：门检真实跑完后把该档实测耗时原位更新进
   * `gateDurationMs`。**不 bump version**——这不是作者配置变更，制造版本递增只会让面板 CAS
   * 频繁冲突；其余字段一律原样保留。文件缺失 / 坏 JSON = 忽略并留 WARN（审计面尽力而为，
   * 绝不阻断合入流程，也绝不写死参照值）。
   */
  def recordGateDuration(workspace: Path, tierId: String, durationMs: Long): Unit =
    if durationMs > 0L && GateTiering.Tier.EffectiveIds.contains(tierId) then
      val file = policyFile(workspace)
      if Files.isRegularFile(file) then
        Try {
          val raw = Files.readString(file, StandardCharsets.UTF_8)
          decode[Json](raw) match
            case Left(err) =>
              logger.warnSync(s"[delivery-config] gateDurationMs write-back skipped (bad JSON): ${err.getMessage}")
            case Right(j) =>
              val obj = j.asObject.getOrElse(io.circe.JsonObject.empty)
              val current = j.hcursor.downField("gateDurationMs").as[Option[Map[String, Long]]].toOption.flatten
                .getOrElse(Map.empty)
              val updated = Json.fromJsonObject(obj.add("gateDurationMs", (current + (tierId -> durationMs)).asJson))
              val tmp = Files.createTempFile(file.getParent, ".tmp-policy-dur-", ".json")
              Files.writeString(tmp, updated.spaces2 + "\n", StandardCharsets.UTF_8)
              Try(Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING))
                .getOrElse { Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING); () }
              logger.info(s"[delivery-config] gateDurationMs[$tierId] = ${durationMs}ms written back")
        }.failed.foreach(e =>
          logger.warnSync(s"[delivery-config] gateDurationMs write-back failed: ${Option(e.getMessage).getOrElse(e.toString)}")
        )
      else logger.warnSync(s"[delivery-config] gateDurationMs write-back skipped: no policy file at $file")
    else ()
