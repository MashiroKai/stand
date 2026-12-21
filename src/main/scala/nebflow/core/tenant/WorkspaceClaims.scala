package nebflow.core.tenant

import io.circe.Json
import io.circe.generic.semiauto.deriveCodec
import io.circe.parser.parse as jsonParse
import io.circe.syntax.*
import nebflow.core.AtomicJson
import nebflow.core.root.{IsolationGuards, RootLadder, RootLayer}
import nebflow.shared.NebflowLogger

/**
 * 工作区跨租户占用声明（多租户阶段 1 B8 批，2026-12-20；阶段 1 项 10 / C17 / 裁定 8）。
 *
 * 一台机器跑多个租户实例（B2 的账号根租户 + 平铺主实例）时，同一 workspace 目录
 * 可能被两个租户同时登记为项目工作区 —— flow-map / task-board / worktrees 全按
 * workspace 键控，并行挂载即互写（同根内部早有占用扫描：`ProjectCreateService`
 * 的 reverse guard；跨根此前零闸）。本对象把占用声明放**机器根**一份新文件
 * `workspace-claims.json`（不放各根账本 —— `workspaces/ledger.json` 已随托管工作区
 * 机制退役为只读史档，本批不改其结构），默认禁止共享：
 *
 *   - 登记：项目定义落盘成功后写一行 `{归一化路径: {accountSub, project, updatedAt}}`；
 *   - 检查：项目定义落盘**之前**查 —— 声明存在且属**其他**占用者 ⇒ 拒绝并点名占用者；
 *   - 回滚：删 `workspace-claims.json` 即失效（计划 B8 回退口径），文件缺失 = 全放行。
 *
 * 裁定 8 明示本期**不提供放行开关**（不做共享）。
 *
 * 路径归一化复用 `AccountStatus.IsolationGuards.normalizeString`（计划钦定单源，
 * 禁另抄）：反斜杠转正斜杠、折叠重复分隔符、去尾斜杠、Windows 盘符大写。
 * 键取自**原始 workspace 字符串**（不经 `os.Path(_, dataRoot)` 重解析 —— 设备项目的
 * workspace 是远端本盘路径，本机重解析即 G.12 假名路径事故原形）。
 *
 * 占用者身份 = `RootLadder.current` 的账号层 `accountSub` 原文；平铺/未登录档没有
 * 账号层，记 `""`（同一声明文件只有同根实例会写，`""` vs `""` 不会跨根相撞）。
 * 声明文件**读不开（损坏）= fail-closed**：检查腿拒绝（宁误拒不误建的守卫文化，
 * 与 `WorkspaceLedger.snapshot` 的 fail-closed 同向），声明腿不覆盖写（绝不拿一行
 * 新声明冲掉整个损坏档）。
 *
 * 已知小窗：check 与 claim 两腿之间无跨进程锁（阶段 1 的人工建项目节奏下 TOCTOU
 * 窗可忽略；跨进程声明互斥若需要，属后续批次）。
 */
final case class WorkspaceClaim(accountSub: String, project: String, updatedAt: Long)

object WorkspaceClaims:
  private val logger = NebflowLogger.forName("stand.tenant.workspace-claims")

  val FileName: String = "workspace-claims.json"
  private val FormatVersion = 1

  /** 平铺/未登录档（无账号层）在声明行里的属主标记 —— 见类头。 */
  val FlatClaimantKey: String = ""

  given io.circe.Codec[WorkspaceClaim] = deriveCodec

  /** 声明文件落点：**机器根**一份（全机租户共享视角，非各根账本）。 */
  def path(machineRoot: os.Path): os.Path = machineRoot / FileName

  /** 路径归一化唯一实现点（计划钦定 = `IsolationGuards.normalizeString`，禁另抄）。 */
  def normalizeKey(rawWorkspace: String): String =
    IsolationGuards.normalizeString(rawWorkspace)

  /** 当前进程的占用者身份：账号档 = `accountSub` 原文；平铺/未登录档 = None。 */
  def currentClaimant: Option[String] =
    RootLadder.current match
      case a: RootLayer.Account => Some(a.accountSub)
      case _ => None

  private def claimantKey(claimant: Option[String]): String = claimant.getOrElse(FlatClaimantKey)

  /** 占用者的人读标签（拒绝文案点名占用账号用）。 */
  def claimantLabel(accountSub: String): String =
    if accountSub == FlatClaimantKey then "the default root (no account layer)"
    else s"account '$accountSub'"

  /**
   * 读声明表（缺失 = 空表；**损坏 = Left** —— 调用方按腿定 fail-closed 方向）。
   * 未知字段忽略；`claims` 缺席按空表（空对象等价无声明）。
   */
  private def readClaims(machineRoot: os.Path): Either[String, Map[String, WorkspaceClaim]] =
    val p = path(machineRoot)
    if !os.exists(p) then Right(Map.empty)
    else
      jsonParse(os.read(p)).toOption
        .flatMap(_.hcursor.downField("claims").as[Map[String, WorkspaceClaim]].toOption)
        .toRight(s"$p is unreadable (corrupt JSON or wrong shape)")

  /**
   * 检查腿（项目定义落盘**之前**调用 —— 拒绝路径零写入）：`rawWorkspace` 已被
   * **其他**占用者声明 ⇒ Left 点名占用账号/根与其项目；无声明或同占用者 ⇒ Right。
   * 声明文件读不开 ⇒ Left（fail-closed，见类头）。
   */
  def check(
    machineRoot: os.Path,
    rawWorkspace: String,
    claimant: Option[String],
    projectName: String
  ): Either[String, Unit] =
    readClaims(machineRoot).flatMap { claims =>
      claims.get(normalizeKey(rawWorkspace)) match
        case None => Right(())
        case Some(existing) if existing.accountSub == claimantKey(claimant) => Right(())
        case Some(existing) =>
          val norm = normalizeKey(rawWorkspace)
          Left(
            s"Workspace '$norm' is occupied by ${claimantLabel(existing.accountSub)} " +
              s"(project '${existing.project}', claimed ${java.time.Instant
                  .ofEpochMilli(existing.updatedAt)}). Cross-tenant workspace sharing is denied by " +
              "default (tenant stage 1, ruling 8 — no sharing override this phase): use a different " +
              s"workspace directory for '$projectName', or work in the occupying tenant. " +
              s"Declaration file: ${path(machineRoot)}"
          )
    }

  /**
   * 声明腿（定义落盘成功后调用）：读-改-写原子落一行（同占用者重登记 = 刷新行）。
   * 声明文件读不开 ⇒ Left 且**不覆盖写**；写盘异常 ⇒ Left（目标文件未被半态污染 ——
   * AtomicJson tmp+rename 保证）。
   */
  def claim(
    machineRoot: os.Path,
    rawWorkspace: String,
    claimant: Option[String],
    projectName: String
  ): Either[String, Unit] =
    readClaims(machineRoot).flatMap { existing =>
      val key = normalizeKey(rawWorkspace)
      val updated =
        existing.updated(key, WorkspaceClaim(claimantKey(claimant), projectName, System.currentTimeMillis()))
      val json = Json.obj("version" -> Json.fromInt(FormatVersion), "claims" -> updated.asJson)
      try
        AtomicJson.writeSync(path(machineRoot), json.noSpaces)
        Right(())
      catch case e: Exception => Left(s"failed to write ${path(machineRoot)}: ${e.getMessage}")
    }

  /**
   * 声明腿的软化包装（创建面用）：声明是安全加固面，不是写前置 —— 失败只 WARN，
   * 绝不把已成功的项目创建翻转成失败（检查腿已在定义落盘前把过闸）。
   */
  def claimSoft(
    machineRoot: os.Path,
    rawWorkspace: String,
    claimant: Option[String],
    projectName: String
  ): Unit =
    claim(machineRoot, rawWorkspace, claimant, projectName) match
      case Right(()) => ()
      case Left(err) =>
        logger.warnSync(
          s"workspace claim not recorded for '$projectName' ($FileName at $machineRoot): $err"
        )

end WorkspaceClaims
