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
    policySearchedPaths: List[String] = Nil
  )

  /** 面板可写的五个字段；`acceptCheck` 的 Option[Option] = 不改 / 清空 / 设值。 */
  final case class WritePatch(
    mode: Option[String] = None,
    developmentLine: Option[String] = None,
    integrationLine: Option[String] = None,
    acceptCheck: Option[Option[String]] = None,
    /** 缺省 / 未带 = 保持原值不动；Some = 整组覆盖（去空白、去重由 normalizeProtectedTargets 完成）。 */
    protectedTargets: Option[List[String]] = None
  )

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
    * （WARN 日志写清找过的两个路径 + 面板数据 policyFileMissing=true）；坏 JSON = Left（人话）。 */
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
          1, "A", "", "main", Nil, "two-tier-format-affected-tests", None, true,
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
              gateTier = str(j, "gateTier").getOrElse("two-tier-format-affected-tests"),
              acceptCheck = str(j, "acceptCheck"),
              mergeOnComplete = j.hcursor.downField("mergeOnComplete").as[Option[Boolean]].toOption.flatten.getOrElse(true),
              fileExists = true,
              policyFileMissing = false,
              policySearchedPaths = searched
            )
          )

  private def humanReason(current: DeliveryConfig, next: DeliveryConfig): Option[String] =
    if next.mode != "B" || current.mode == "B" then None
    else if next.integrationLine.trim.isEmpty then Some("目标线（integrationLine）还没设，B 模式没有可自动合入的目标分支")
    else if next.developmentLine.trim.isEmpty then Some("基线（developmentLine）还没设，B 模式不知道从哪条线起树")
    else if next.acceptCheck.forall(_.trim.isEmpty) then
      Some("门禁还没配，B 模式的自动合入用不了；先填一条 acceptCheck 门禁命令")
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
                  gateTier = str(next, "gateTier").getOrElse("two-tier-format-affected-tests"),
                  acceptCheck = str(next, "acceptCheck"),
                  mergeOnComplete = next.hcursor.downField("mergeOnComplete").as[Option[Boolean]].toOption.flatten.getOrElse(true),
                  fileExists = true,
                  policyFileMissing = false,
                  policySearchedPaths =
                    List(
                      canonicalPolicyPath(workspace).toAbsolutePath.normalize.toString,
                      legacyPolicyPath(workspace).toAbsolutePath.normalize.toString
                    )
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
