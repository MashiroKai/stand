package nebflow.core.tools

import cats.effect.IO
import cats.syntax.all.*
import nebflow.llm.decision.RuleJudgeLeg

import scala.util.control.NonFatal

/**
 * loop-guard v2 三期 · 规则守卫灰区小模型裁决的**装配面**（作者裁定 ⑤：只覆盖
 * 误判最多的灰区——`AgentInstructionWriteGate` / `BashTool` 警告级灰区；
 * `AskBashGuard` 灰区随 2026-12-13 作者裁定「ask Bash 退回通用路径」退役，
 * 2026-12-17 #5159 删）。
 *
 * == 分层纪律 ==
 * core 不 import agent（DelegateJudgePort 同款 M2 形态）：本对象就是那张端口——
 * 生产在 SharedResources 构造行安装 face（small-llm 候选链 + 5s fail-closed）；
 * 测试装 face 注 canned 判词。未安装（降级装配 / 极早期 boot）⇒ 全部灰区
 * 谓词恒 false——**守卫维持确定性原判**（fail-closed 的结构面）。
 *
 * == 装配开关 ==
 * `supervision.ruleGuard.llmAssistEnabled`（缺省 true）：false ⇒ face 拒装
 * （`install` 直接退回 None，等于开关关）。热读经 GatewayMain 装配时判定一次；
 * 存量安装优先（Ref 竞态不做双写——装配面一次性）。
 *
 * == 红线不进判定面（验收 7 / LGV-SCN-027）==
 * 本对象**不提供**任何红线谓词：凭据 / 数据根抹除 / `git reset --hard` 等红线
 * 在各自的确定性层（DangerVerdict critical / dataRootWipe / secrets 形）先拦，
 * 灰区裁决只接「ambiguous 但非红线」的形态。调用方纪律由各守卫的接线点保证。
 */
object RuleGuardJudge:

  // ── 端口（core 侧唯一入口；agent 侧安装） ────────────────────────

  /**
   * AGENTS.md 写入判定的灰度模式（作者 2026-12-19 裁定 E）：
   *   - `Off`     不接判定腿（纯硬卡）；
   *   - `Shadow`  影子模式（缺省）：照常调判定腿并记录「若生效会放行 / 拦截」，
   *               但**仍然出卡**（零行为变更；产出判定 vs 人工批准的对照统计）；
   *   - `Enforce` fail-closed 生效：仅 `Allow` 放行，`Deny`/`Unavailable` 一律出卡；
   *               红线（Soul.md/User.md、Memory.md、Custom、根会话）不接判定腿保持硬卡。
   */
  enum WriteGateJudgeMode:
    case Off, Shadow, Enforce

  object WriteGateJudgeMode:

    /** 配置值解析（`supervision.ruleGuard.writeGateJudgeMode`）；未知值按 Shadow 保守。 */
    def fromWire(raw: String): WriteGateJudgeMode =
      Option(raw).map(_.trim.toLowerCase(java.util.Locale.ROOT)) match
        case Some("off") => Off
        case Some("enforce") => Enforce
        case Some("shadow") => Shadow
        case _ => Shadow
    def wire(m: WriteGateJudgeMode): String = m.toString.toLowerCase(java.util.Locale.ROOT)

  final case class Face(judge: RuleJudgeLeg):

    /**
     * **三态复核**（P3，tasks.md「四处判定腿失败语义统一到转人工」）：返回判词原态
     * `Allow` / `Deny` / `Unavailable`——与 [[allows]] 的区别是**失败与拒绝可分**：
     * 调用方据此把「判官答不上来」如实记进审计行并转人工（出卡），而不是把它当成
     * 一次沉默的 deny。
     *
     * 任何异常折叠为 `Unavailable`（不是 `Deny`）：分类器故障 ≠ 命令有问题。
     */
    def review(
      gate: String,
      userIntent: String,
      toolName: String,
      toolInput: String,
      concern: String
    ): IO[RuleJudgeLeg.Verdict] =
      judge
        .judge(RuleJudgeLeg.Review(gate, userIntent, toolName, toolInput, concern))
        .handleErrorWith(_ => IO.pure(RuleJudgeLeg.Unavailable))

    /** 带失败事实的复核（F 项）：判官失败时回错误摘要/耗时/模型，供失败出卡。 */
    def reviewDetailed(
      gate: String,
      userIntent: String,
      toolName: String,
      toolInput: String,
      concern: String
    ): IO[(RuleJudgeLeg.Verdict, Option[nebflow.llm.decision.LegFailureInfo])] =
      judge
        .judgeDetailed(RuleJudgeLeg.Review(gate, userIntent, toolName, toolInput, concern))
        .handleErrorWith(e =>
          IO.pure(
            (
              RuleJudgeLeg.Unavailable,
              Some(nebflow.llm.decision.DecisionLegInfo.infoOf(e, 0L))
            )
          )
        )

    /** 便捷裁决（判词折叠：allow ⇒ true，deny/unavailable ⇒ false = 维持原判）。 */
    def allows(gate: String, userIntent: String, toolName: String, toolInput: String, concern: String): IO[Boolean] =
      review(gate, userIntent, toolName, toolInput, concern).map {
        case RuleJudgeLeg.Allow(_) => true
        case _ => false // deny 与 unavailable 都维持确定性原判（fail-closed）
      }

    /**
     * **灰区失败 ⇒ 转人工**（P3 的统一口径，供三处灰区调用方直接使用）：
     *  - `Allow` ⇒ `Right(true)`（放行）；
     *  - `Deny` ⇒ `Right(false)`（判官明确说不行）；
     *  - `Unavailable` ⇒ `None`（判官答不上来 ⇒ 调用方按自己的动作口径处理，
     *    但**必须**留痕/出卡，不许把它当成 deny 静默处理）。
     */
    def review3(
      gate: String,
      userIntent: String,
      toolName: String,
      toolInput: String,
      concern: String
    ): IO[Option[Boolean]] =
      review(gate, userIntent, toolName, toolInput, concern).map {
        case RuleJudgeLeg.Allow(_) => Some(true)
        case RuleJudgeLeg.Deny(_) => Some(false)
        case RuleJudgeLeg.Unavailable => None
      }

  private val ref = new java.util.concurrent.atomic.AtomicReference[Option[Face]](None)

  private val writeGateModeRef =
    new java.util.concurrent.atomic.AtomicReference[WriteGateJudgeMode](WriteGateJudgeMode.Off)

  /** 安装（SharedResources 构造行；幂等——后装覆盖前装）。缺省模式 Off（既有测试/调用零行为变化）。 */
  def install(face: Option[Face]): Unit = install(face, WriteGateJudgeMode.Off)

  /** 安装 face + AGENTS.md 写入判定模式（生产 = SharedResources 读配置后传入）。 */
  def install(face: Option[Face], writeGateMode: WriteGateJudgeMode): Unit =
    ref.set(face)
    writeGateModeRef.set(writeGateMode)

  /** 当前 face（None = 未装配 ⇒ 灰区谓词恒 false = 纯确定性守卫）。 */
  def current: Option[Face] = ref.get()

  /** 当前 AGENTS.md 写入判定模式（测试可 set）。 */
  def writeGateMode: WriteGateJudgeMode = writeGateModeRef.get()
  def setWriteGateMode(m: WriteGateJudgeMode): Unit = writeGateModeRef.set(m)

  // ── 三处灰区的确定性判据（可单测的纯函数；是否问模型由这些谓词决定） ──

  /**
   * ① `AgentInstructionWriteGate` 灰区：结构化决策是 RequireCard **且** 命令是
   * 「不透明形态」（变量拼接 / 嵌套引号 / 嵌套 sh -c / 不完整引号）——
   * 方案 §2.4 明记的假阳高发面。透明形态（直写 `AGENTS.md`）**不进灰区**，
   * 照常出卡（红线纪律）。
   */
  def writeGateAmbiguous(command: String): Boolean =
    val t = Option(command).getOrElse("")
    val opaque =
      t.contains("$(") || t.contains("${") || t.contains("`") ||
        """sh\s+-c""".r.findFirstIn(t).isDefined ||
        """bash\s+-c""".r.findFirstIn(t).isDefined ||
        // 嵌套引号：同一引号字符在引号内再次出现（'..'..'..'）——启发式面
        t.count(_ == '"') >= 4 || t.count(_ == '\'') >= 4
    opaque && t.trim.nonEmpty

  /**
   * ② `BashTool` 警告级灰区：`dangerVerdict` 落在 **warning 档（level 1）**且
   * 规则属于**误报噪声源**（git 切换分支 / rebase / merge / stash-drop——这些
   * 规则正则易被参数注释与字符串字面量触发；方案 §2.4）。档位事实：这五条
   * git 规则在 `BashTool.WarningRules`（level 1，id 形 `bash.level1.*`）；
   * `bash.gate.*` 是 gate 面（出卡）名单，不在 `dangerVerdict` 三档里。
   * dangerous（level 2：删除/杀进程）与 critical（level 3 红线：数据根抹除 /
   * 凭据 / fork 炸弹 / 混淆载荷）**永不进灰区**——谓词只认 level==1。
   */
  private val GreyZoneRuleIds: Set[String] =
    Set(
      "bash.level1.git-checkout",
      "bash.level1.git-switch",
      "bash.level1.git-rebase",
      "bash.level1.git-merge",
      "bash.level1.git-stash-drop"
    )

  def bashWarningGreyZone(verdict: nebflow.core.tools.BashTool.DangerVerdict): Boolean =
    verdict.level == 1 && GreyZoneRuleIds.contains(verdict.ruleId)

end RuleGuardJudge
