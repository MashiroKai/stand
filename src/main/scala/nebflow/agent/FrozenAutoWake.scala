package nebflow.agent

import cats.effect.IO
import cats.syntax.all.*
import io.circe.Json
import io.circe.syntax.*
import nebflow.core.delegate.{ChainStore, DelegateFreeze, DelegateRegistry}
import nebflow.core.{AgentRuntimePort, ModelRoles}
import nebflow.shared.{Defaults, NebflowLogger, PathUtil}

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

import scala.concurrent.duration.*
import scala.jdk.CollectionConverters.*

/**
 * FrozenAutoWake —— **配置变更自动唤醒**（frozen-auto-wake 批 2026-12-01）。
 *
 * == 缺口（作者报障的原话事实）==
 * 引擎对 `model-unavailable`（配置失效）冻结**不自动重试**——这是 model-404-freeze
 * 批的正确设计（重试不会自己好；`FreezeAlertSweep.automaticRecoveryAllowed` 只放行
 * Upstream5xx / ConnectTimeout / RateLimited 三个临时族）。但配置**真正修好之后**
 * 也没人唤醒它：作者两次改槽位 `agents/<槽>/agent.json` 的 `model.preferred`，冻结批
 * 一个都没自动恢复，全靠派发席手动 Mail 逐个唤醒（15+）。「冻结即停，唤醒才是重试」
 * ——本件把「唤醒」的触发从人手里接到配置变更上：**配置一变，因配置失效冻结的会话
 * 就地自动唤醒一次**。
 *
 * == 触发源（一个配置指纹的三张脸）==
 *   ① 任一槽位 `agents/<槽>/agent.json` 内容变化（含 model.preferred / provider 切换）
 *      ——槽集合 = [[ModelRoles.Slots]] 的槽目录名全集；
 *   ② 提供方条目增删改 / 启用停用；
 *   ③ 提供方凭据更新（apiKey 与 ② 同在 nebflow.json 的 `llm` 段）。
 * 三者合成**一个** sha256 指纹（[[computeFingerprint]]）：任一字节变化 ⇒ 指纹必变。
 * 指纹只落 hash，绝不落原文（`llm` 段内含 apiKey）。
 *
 * == 防循环语义（作者令「每个会话对同一次配置变更只叫一次」）==
 * 会话**冻结时（首观测）**记录当时的配置指纹（锚）；只有「当前指纹 ≠ 锚」才唤醒，
 * 且唤醒尝试（无论成败）把锚翻到当前指纹——同一指纹下再冻结不重复唤醒。首次观测
 * 只记锚不唤醒（部署/重启后首见不追溯引爆存量；存量由面板「唤醒全部（模型不可用）」
 * 人工一键清账）。附加闸：同会话两次唤醒尝试最短间隔（[[Defaults.FrozenAutoWakeSameSessionGapMs]]）、
 * 单事件唤醒上限（[[Defaults.FrozenAutoWakeMaxPerEvent]]）、配置防抖
 * （[[Defaults.FrozenAutoWakeDebounceMs]]）、唤醒队列错峰
 * （[[Defaults.FrozenAutoWakeMinIntervalMs]]，中转并发差，>4 易失败）。
 *
 * == 只动 model-unavailable 与 llm-failure（route-refresh wake 批 2026-12-14）∪
 *    cancelled-by-quota（frozen-wake follow-up 批同日 · 作者裁定③）==
 * 候选判据 = [[DelegateFreeze.parse]] == `Some(Reason.ModelUnavailable)` 或
 * `Some(Reason.LlmFailure)`（单源，与冻结落盘同一张表）。llm-failure 的加入依据
 * （作者 2026-12-14 01:37 报障）：面板对这一族承诺「供应商恢复后自动续跑」，但其
 * 唯一的自动恢复腿（FreezeAlertSweep.autoResumeTick 的健康探针路径）被
 * `automaticRecoveryAllowed` 的故障族闸挡住——llm-silent-recovery 批把冻结详情换成
 * 中性包装句（原始错误进卡片）后 `ProviderFault.familyOf` 对它判 None，健康表恢复
 * 了也永不出手；路由刷新（切 provider / 模型槽 / fallback / 配置重载）是作者的
 * 显式「我改好了」信号，此刻就该试一次。
 *
 * **cancelled-by-quota 加入路由刷新候选集（作者裁定③ 2026-12-14 逐字：「因额度耗尽
 * 被「取消」的任务，换 provider 后要不要也自动续跑？→ 换 provider 后自动续跑」）**：
 * 额度不会自己长回来，但切 provider / 保存配置 / 会话模型胶囊就是「换到有额度的
 * 路由」的显式信号 ⇒ 按路由指纹自动续跑一次。边界（同裁定 + 2026-09-15「作者手动
 * 取消的节点重启后被自动续跑」红线）：
 *   - **只续「系统因额度耗尽取消」的任务**：取消判词两形态机械可分——系统额度取消 =
 *     冻结记录（`delegate-frozen:cancelled-by-quota`，frozenSince 在场）；作者手动
 *     cancel / 项目卸载 / 孤儿收殓 = 终态 `cancelled` + 取消墓碑
 *     （`DelegateRegistry.cancelRequestedAt`）——后者不在冻结候选读数里，且带墓碑的
 *     记录被显式滤除（[[isRouteRefreshCandidate]] 的调用面），**永不自动续跑**；
 *   - **触发口径 = 配置变化入口**（切 provider / 保存配置 / 会话模型胶囊，含 30s
 *     指纹轮询兜底腿）；**不扩到定时探针**（autoResumeTick 对 cancelled-by-quota
 *     整族关闭）、**不扩到引擎重启**（复活腿的墓碑闸不变）；
 *   - 防环：指纹锚语义原样生效——同一路由指纹至多自动续跑一次；续跑后再次因额度
 *     被取消，同指纹下绝不重复（只有下一次真正的配置变更才再试一次）。
 * tool-failure / engine-fault / 非 delegate 冻结族一律不动。
 *
 * == 立即触发（进程内刷新事件）==
 * 手改磁盘文件没有进程内事件，只能靠 30s 拍轮询指纹；而设置页 / 面板的刷新操作
 * （槽位模型切换、会话模型胶囊、fallback 链、配置保存+热重载）都有明确的进程内
 * 成功点——[[routeRefreshKick]] 供这些写入点在成功后**立即**计划并排水一轮（绕过
 * 防抖等待窗，锚 / 同会话间隔 / 单事件上限 / 错峰全部保留：连点合并为一次唤醒，
 * 再冻结同指纹绝不重复）。30s 轮询腿保留为兜底（手改文件 / 钩点遗漏）。
 *
 * == 模型真源（补充点②的机制依据）==
 * 唤醒**不携带任何模型信息**：`SchemePolicy.ownChainOf` 每次调用现读槽位 agent.json，
 * `ModelRoles.slotChainOf` 是每 turn 现读的请求面单点——「跟随类别（默认）」（无自链）
 * 的会话唤醒后的下一回合自然解析槽位**当前**模型。自动唤醒不可能拿失效旧模型再撞
 * 一次；唤醒横幅照常由 [[DelegateWakeLeg]] 注入。
 *
 * == 挂载与可观测 ==
 * 挂 `FreezeAlertSweep.run` 的第⑤腿（FreezeScheduler 既有 30s 拍，零新增定时器；
 * 手改 agent.json 没有进程内事件，磁盘指纹轮询是唯一可靠检测面）。每次自动唤醒：
 * logger.info（sessionId / 触发源 / 前后指纹 / 结果）＋ 任务台账 note 一行
 * （`subAgentTaskStore.setDiagnostic`）＋ ChainStore `delegate-auto-wake` 审计行。
 *
 * == 分层 ==
 * agent 层：只用 `AgentRuntimePort`、core.delegate 单例与 shared——与
 * FreezeAlertSweep 同纪律。唤醒复用 [[DelegateWakeLeg]]（不花 supervisor 重启预算，
 * live=幂等 UserInput 注入 / 不 live=同 id 复活），杜绝「恢复路径两套」。
 */
object FrozenAutoWake:

  private val logger = NebflowLogger.forName("stand.agent.frozen-auto-wake")

  /** 面板批量钮 / 自动唤醒的 via 标记（审计行与唤醒横幅来源）。 */
  val ViaAuto: String = "auto-config-wake"
  val ViaWakeAll: String = "panel-wake-all"

  // ════════════════════════════════════════════════════════════════════════
  // 纯函数判据面（FrozenAutoWakeSpec 判红锚；零 IO、零进程态）
  // ════════════════════════════════════════════════════════════════════════

  private def sha256Hex(bytes: Array[Byte]): String =
    val d = MessageDigest.getInstance("SHA-256")
    d.update(bytes)
    d.digest().map(b => f"${b & 0xff}%02x").mkString

  private val AbsentMarker: Array[Byte] = Array[Byte]('<', 'a', 'b', 's', 'e', 'n', 't', '>')

  /**
   * 配置指纹（纯函数）：条目 = (名字, 文件字节或 None=缺席) + llm 段 canonical JSON。
   * 名字序不敏感（内部排序）；缺席 ≠ 空内容（缺席用独立标记字节）；同输入恒同 hash。
   */
  def computeFingerprint(entries: List[(String, Option[Array[Byte]])], llmSectionJson: Option[String]): String =
    val canonical = new StringBuilder("frozen-auto-wake-fp:v1")
    entries.sortBy(_._1).foreach { case (name, content) =>
      val digest = sha256Hex(content.getOrElse(AbsentMarker))
      val flag = if content.isEmpty then ";absent=1" else ""
      canonical.append(s"|slot=$name;sha256=$digest$flag")
    }
    llmSectionJson match
      case Some(section) => canonical.append(s"|llm=sha256:${sha256Hex(section.getBytes(StandardCharsets.UTF_8))}")
      case None => canonical.append("|llm=absent")
    sha256Hex(canonical.toString.getBytes(StandardCharsets.UTF_8))

  /**
   * 从 nebflow.json 原文提取 `llm` 段并 **canonical 化**（键递归排序、无空白）——
   * 键序/空白不敏感，内容敏感（provider 增删改 / enabled / apiKey 变化都变 hash）。
   * 解析失败 / 无 llm 段 = None（fail-soft：指纹退化为只看槽位文件）。
   */
  def llmSectionOf(raw: String): Option[String] =
    Option(raw)
      .flatMap(r => io.circe.parser.parse(r).toOption)
      .flatMap(json => json.hcursor.downField("llm").focus)
      .map(sortKeys)
      .map(_.noSpaces)

  private def sortKeys(json: Json): Json =
    json.arrayOrObject(
      json,
      arr => Json.fromValues(arr.map(sortKeys)),
      obj =>
        Json.fromJsonObject(
          io.circe.JsonObject.fromIterable(
            obj.toVector.map { case (k, v) => k -> sortKeys(v) }.sortBy(_._1)
          )
        )
    )

  /**
   * 候选判据（单源 = [[DelegateFreeze.parse]]）：model-unavailable（配置失效，
   * 2026-12-01 批）∪ llm-failure（模型层故障，route-refresh wake 批 2026-12-14
   * ——面板承诺「供应商恢复后自动续跑」的这一族，路由刷新就是它等得到的恢复信号）。
   * 其余原因（tool-failure / engine-fault / cancelled-by-quota / 非 delegate 冻结族）
   * 一律不入列。
   */
  def isWakeCandidate(frozenReasonWire: String): Boolean =
    DelegateFreeze.parse(Option(frozenReasonWire).getOrElse("")) match
      case Some(DelegateFreeze.Reason.ModelUnavailable) => true
      case Some(DelegateFreeze.Reason.LlmFailure) => true
      case _ => false

  /**
   * **路由刷新候选判据**（frozen-wake follow-up 批 2026-12-14 · 作者裁定③）：
   * [[isWakeCandidate]] ∪ `cancelled-by-quota`——额度耗尽被系统取消的任务，作者换
   * provider / 保存配置（路由变更）后自动续跑一次。只服务配置变化入口
   * （[[routeRefreshKick]] / 30s 指纹轮询兜底腿 / 会话模型胶囊
   * [[wakeOneIfCandidate]]）；健康探针（autoResumeTick）与面板「唤醒全部」
   * （[[wakeAllNow]]，人工显式一键，口径不变）不读本判据。
   *
   * 取消墓碑（`cancelRequestedAt`）的滤除在调用面（[[planAndEnqueue]]）：墓碑 = 作者
   * 手动 cancel / 项目卸载 / 孤儿收殓的持久意图，压过一切自动续跑
   * （2026-09-15 红线：作者已取消的任务永不自动续跑）。
   */
  def isRouteRefreshCandidate(frozenReasonWire: String): Boolean =
    val wire = Option(frozenReasonWire).getOrElse("")
    DelegateFreeze.parse(wire) match
      case Some(DelegateFreeze.Reason.CancelledByQuota) => true
      case _ => isWakeCandidate(wire)

  /** 防抖判据（纯函数）：指纹首变起算，窗满才算事件。 */
  def debounceDue(firstChangeAt: Long, now: Long, debounceMs: Long): Boolean =
    firstChangeAt > 0L && now - firstChangeAt >= debounceMs

  /** 单候选的计划判词。 */
  sealed trait Verdict
  case object RecordOnly extends Verdict // 首观测：只记锚，不唤醒（不追溯引爆存量）
  case object SkipSameFp extends Verdict // 同指纹：防循环，绝不重复唤醒
  case object SkipGap extends Verdict // 同会话最短间隔内：本轮跳过，锚不动
  final case class WakeOnce(fpBefore: String) extends Verdict

  /**
   * 一次配置变更事件的**唤醒计划**（纯函数）。输入 = 在冻记录（sid, 冻结原因线值,
   * 调用方读到的锚（可缺席——以 `recordedFp` 图为权威，缺席时回落行内值））、当前
   * 指纹、上次尝试时刻、闸参数。输出 = 唤醒计划（有序、cap 截断）+ 锚更新表
   * （只有被计划唤醒与首观测的会话翻锚；跳过者锚原样——间隔闸过后的下一拍仍可
   * 为同一指纹唤醒）。
   *
   * `candidateOf` = 候选判据（frozen-wake follow-up 批 2026-12-14 起参数化）：缺省
   * [[isWakeCandidate]]（面板批量钮口径不变）；配置变化入口传 [[isRouteRefreshCandidate]]
   * （裁定③：额度取消的任务换 provider 后自动续跑一次）。
   */
  def planEvent(
    candidates: List[(String, String, Option[String])],
    recordedFp: Map[String, String],
    currentFp: String,
    lastAttemptAtMs: Map[String, Long],
    now: Long,
    sameSessionGapMs: Long,
    maxPerEvent: Int,
    candidateOf: String => Boolean = isWakeCandidate
  ): (List[WakePlan], Map[String, String]) =
    val updates = scala.collection.mutable.LinkedHashMap.empty[String, String]
    val plans = scala.collection.mutable.ListBuffer.empty[WakePlan]
    candidates.foreach { case (sid, wire, fromRecord) =>
      if candidateOf(wire) then
        val recorded = recordedFp.get(sid).orElse(fromRecord)
        recorded match
          case None => updates(sid) = currentFp // RecordOnly：首观测只记锚
          case Some(fp) if fp == currentFp => () // SkipSameFp：同指纹防循环
          case Some(_) if now - lastAttemptAtMs.getOrElse(sid, 0L) < sameSessionGapMs => () // SkipGap：锚不动
          case Some(fpBefore) =>
            if plans.size < math.max(0, maxPerEvent) then
              plans += WakePlan(sid, fpBefore, currentFp, wire)
              updates(sid) = currentFp // WakeOnce：唤醒并翻锚（同一次配置变更只叫一次）
            // 超 cap：既不计划也不翻锚（留给下一次配置变更或人工批量钮）
    // 候选集外（tool-failure / engine-fault / 其它冻结族）：一律不动（负控①）
    }
    (plans.toList, updates.toMap)

  /**
   * 一条唤醒计划（fpBefore→fpAfter 进日志与审计行；_sid 为主键；冻结原因线值随行——
   * 续跑留痕文案按原因分型，额度取消的续跑可读出「因切换 provider 自动续跑」）。
   */
  final case class WakePlan(sessionId: String, fpBefore: String, fpAfter: String, frozenReason: String = ""):
    def sid: String = sessionId

  // ════════════════════════════════════════════════════════════════════════
  // IO 面（磁盘指纹 + 扫描 + 错峰排水；全链 fail-soft）
  // ════════════════════════════════════════════════════════════════════════

  /** 进程内状态（锚 / 尝试时刻 / 防抖锚 / 待唤醒队列）。重启即失 ⇒ 首观测重建锚。 */
  private val frozenAtFp = new java.util.concurrent.ConcurrentHashMap[String, String]()
  private val lastAttemptAt = new java.util.concurrent.ConcurrentHashMap[String, java.lang.Long]()
  private val confirmedFp = new java.util.concurrent.atomic.AtomicReference[String]("")

  private val firstChangeAt = new java.util.concurrent.atomic.AtomicLong(0L)
  private val pendingPlans = new java.util.concurrent.ConcurrentLinkedQueue[WakePlan]()
  private val draining = new java.util.concurrent.atomic.AtomicBoolean(false)

  /** 配置指纹的 IO 面（槽位 agent.json 全集 ∪ nebflow.json `llm` 段；只落 hash）。 */
  def fingerprintIO(): IO[String] =
    IO.blocking {
      val slots = ModelRoles.Slots.map(_._3).distinct.sorted
      val entries = slots.map { slot =>
        val p = PathUtil.dataRoot / "agents" / slot / "agent.json"
        slot -> (if os.exists(p) then Some(os.read.bytes(p)) else None)
      }
      val cfg = PathUtil.configJsonReadPath(PathUtil.dataRoot)
      val llmSection = if os.exists(cfg) then llmSectionOf(os.read(cfg)) else None
      computeFingerprint(entries, llmSection)
    }

  /** 在冻记录读数（blocking；失败 = 空表，本拍跳过）。 */
  private def frozenRecords(): IO[List[DelegateRegistry.Record]] =
    IO
      .blocking(DelegateRegistry.list())
      .map(_.filter(_.frozenSince.isDefined))
      .handleErrorWith { e =>
        logger.warn(s"[frozen-auto-wake] registry read failed: ${e.getMessage}").as(Nil)
      }

  /**
   * 一拍（挂 [[FreezeAlertSweep.run]] 第⑤腿，FreezeScheduler 既有 30s 拍）：
   * 算指纹 → 防抖成事件 → 计划 → 入队 → 排水。fp 未变时清防抖锚。
   */
  def tickAndDrain(resources: AgentRuntimePort, wsSend: Option[Json => IO[Unit]]): IO[Unit] =
    if !Defaults.FrozenAutoWakeEnabled then IO.unit
    else
      fingerprintIO()
        .flatMap { fp =>
          val prev = confirmedFp.get
          if fp == prev then
            firstChangeAt.set(0L) // 指纹回落/稳定：防抖窗作废
            drain(resources, wsSend)
          else
            val now = System.currentTimeMillis()
            val first = firstChangeAt.get
            if first == 0L then
              firstChangeAt.set(now) // 防抖窗开窗：本拍不成事件（连续保存算一次）
              drain(resources, wsSend)
            else if debounceDue(first, now, Defaults.FrozenAutoWakeDebounceMs) then
              confirmedFp.set(fp)
              firstChangeAt.set(0L)
              planAndEnqueue(currentFp = fp, now = now).flatMap(_ => drain(resources, wsSend))
            else IO.unit
          end if
        }
        .handleErrorWith(e => logger.warn(s"[frozen-auto-wake] tick failed: ${e.getMessage}"))

  /**
   * 扫在冻记录 → [[planEvent]] → 锚更新 + 入队（供排水腿错峰执行）。
   * 配置变化入口口径（frozen-wake follow-up 批 2026-12-14）：候选判据 =
   * [[isRouteRefreshCandidate]]（model-unavailable ∪ llm-failure ∪ cancelled-by-quota）；
   * 取消墓碑（`cancelRequestedAt` 在场）的额度取消记录显式滤除——作者手动取消的
   * 永不自动续跑（2026-09-15 红线），墓碑压过一切自动面。
   */
  private def planAndEnqueue(currentFp: String, now: Long, trigger: String = "config-change"): IO[Int] =
    frozenRecords().flatMap { recs =>
      val snapshot = frozenAtFp.asScala.toMap
      val attempts = lastAttemptAt.asScala.toMap.map { case (k, v) => k -> v.longValue() }
      val candidates = recs
        .filterNot { r =>
          DelegateFreeze.parse(r.frozenReason.getOrElse("")).contains(DelegateFreeze.Reason.CancelledByQuota) &&
          r.cancelRequestedAt.isDefined
        }
        .map(r => (r.id, r.frozenReason.getOrElse(""), snapshot.get(r.id)))
      val (plans, updates) = planEvent(
        candidates,
        snapshot,
        currentFp,
        attempts,
        now,
        Defaults.FrozenAutoWakeSameSessionGapMs,
        Defaults.FrozenAutoWakeMaxPerEvent,
        candidateOf = isRouteRefreshCandidate
      )
      updates.foreach { case (sid, fp) => frozenAtFp.put(sid, fp) }
      plans.foreach(p => pendingPlans.add(p))
      logger
        .info(
          s"[frozen-auto-wake] $trigger event (fp=${shortFp(currentFp)}): ${plans.size} frozen " +
            "model-unavailable/llm-failure/quota-cancelled session(s) queued for wake"
        )
        .whenA(plans.nonEmpty)
        .as(plans.size)
    }

  /** 错峰排水（单飞）：逐个走 [[DelegateWakeLeg]]，间隔 [[Defaults.FrozenAutoWakeMinIntervalMs]]。 */
  private def drain(resources: AgentRuntimePort, wsSend: Option[Json => IO[Unit]]): IO[Unit] =
    IO(draining.compareAndSet(false, true)).bracket { acquired =>
      if !acquired then IO.unit
      else
        def loop(): IO[Unit] =
          Option(pendingPlans.poll()) match
            case None => IO.unit
            case Some(plan) =>
              val now = System.currentTimeMillis()
              lastAttemptAt.put(plan.sid, now)
              wakeOne(resources, wsSend, plan).flatMap { outcome =>
                logger.info(
                  s"[frozen-auto-wake] wake ${plan.sid} (trigger=config-change, fp ${shortFp(plan.fpBefore)}→${shortFp(plan.fpAfter)}): $outcome"
                )
                // 错峰：中转并发差（>4 易失败），相邻两个唤醒至少隔 minIntervalMs。
                IO.sleep(math.max(0L, Defaults.FrozenAutoWakeMinIntervalMs).millis) *> loop()
              }
        loop()
    } { acquired => if acquired then IO(draining.set(false)) else IO.unit }

  /**
   * 单个自动唤醒：[[DelegateWakeLeg.wake]] + 结果落任务台账 note 一行 + ChainStore
   * 审计行。note 走 [[nebflow.core.SubAgentTaskStorePort.noteLedgerRow]] 覆盖写
   * （updateRun 首错为准会把后到注记丢掉——**不改行状态**，翻 running 归 onWoken），
   * 挪到唤醒**之后**写，note 里带唤醒结果（诚实留痕：拒了也写拒因）。
   */
  private def wakeOne(resources: AgentRuntimePort, wsSend: Option[Json => IO[Unit]], plan: WakePlan): IO[String] =
    DelegateWakeLeg
      .wake(resources, wsSend, plan.sid, instruction = "", via = ViaAuto)
      .flatMap { result =>
        val outcome = result.fold(r => s"refused ($r)", m => s"resumed ($m)")
        // 续跑留痕按冻结原因分型（frozen-wake follow-up 批 2026-12-14 裁定③的
        // 「续跑要留痕」）：额度取消的任务读得出「因切换 provider 自动续跑」。
        val what = DelegateFreeze.parse(plan.frozenReason) match
          case Some(DelegateFreeze.Reason.CancelledByQuota) =>
            "auto-resume the quota-cancelled task after the route change (one attempt per route fingerprint)"
          case Some(DelegateFreeze.Reason.ModelUnavailable) =>
            "wake the model-unavailable freeze (auto, one attempt per config change)"
          case _ => "wake the llm-failure freeze (auto, one attempt per route change)"
        val note =
          s"[auto-wake:config-change] config fingerprint ${shortFp(plan.fpBefore)}→${shortFp(plan.fpAfter)} — $what: " +
            outcome
        val noteWrite = resources.subAgentTaskStore.findByTaskId(plan.sid).flatMap {
          case Some(task) if task.parentSessionId.trim.nonEmpty =>
            // 覆盖写（noteLedgerRow）：updateRun 首错为准会把本注记 orElse 丢掉
            // （park 先写了 `[frozen:…]`）——留痕必须后到后写；行状态零改动。
            resources.subAgentTaskStore.noteLedgerRow(task.parentSessionId, task.taskId, note)
          case _ => IO.unit
        }
        noteWrite *>
          IO.blocking(
            ChainStore.appendSync(
              ChainStore.keyFor(None, plan.sid),
              "delegate-auto-wake",
              Json.obj(
                "action" -> "autoWake".asJson,
                "delegateId" -> plan.sid.asJson,
                "trigger" -> "config-change".asJson,
                "frozenReason" -> plan.frozenReason.asJson,
                "fpBefore" -> plan.fpBefore.asJson,
                "fpAfter" -> plan.fpAfter.asJson,
                "via" -> ViaAuto.asJson,
                "ok" -> result.isRight.asJson,
                "result" -> outcome.asJson
              )
            )
          ).handleErrorWith(e => logger.warn(s"[frozen-auto-wake] audit row failed for ${plan.sid}: ${e.getMessage}"))
            .as(outcome)
      }
      .handleErrorWith(e => IO.pure(s"error (${Option(e.getMessage).getOrElse(e.toString)})"))

  /**
   * 面板「唤醒全部（模型不可用）」的后端入口（**人工显式动作**）：对当前全部
   * model-unavailable 在冻记录直接入错峰队列——**免指纹闸与首观测锚**（含本批部署前
   * 就冻结、自动面从未见过的存量：人工清账必须能清干净），也免同会话间隔闸（人已
   * 明示）；保留错峰与 DelegateWakeLeg 的幂等/exclusive 闸。逐会话结果走既有
   * `delegateWoken` / `delegateWakeResult` 帧；返回入队数供回帧。显式唤醒同样翻锚
   * （同指纹下再冻结不自动重叫——与自动路径同一防循环语义）。
   */
  def wakeAllNow(resources: AgentRuntimePort, wsSend: Option[Json => IO[Unit]]): IO[Int] =
    if !Defaults.FrozenAutoWakeEnabled then IO.pure(0)
    else
      for
        fp <- fingerprintIO().handleError(_ => "unknown")
        recs <- frozenRecords()
        plans = recs
          .filter(r => isWakeCandidate(r.frozenReason.getOrElse("")))
          .map(r => WakePlan(r.id, frozenAtFp.asScala.getOrElse(r.id, "(none)"), fp))
        _ = plans.foreach(p => pendingPlans.add(p))
        _ = plans.foreach(p => frozenAtFp.put(p.sid, fp))
        _ <- drain(resources, wsSend).start.void
        _ <- logger
          .info(
            s"[frozen-auto-wake] panel wake-all (model-unavailable): ${plans.size} session(s) queued (fp=${shortFp(fp)})"
          )
          .whenA(plans.nonEmpty)
      yield plans.size

  /**
   * **路由刷新立即唤醒**（route-refresh wake 批 2026-12-14）——供刷新类写入点
   * （槽位模型切换 / 会话模型胶囊 / fallback 链 / 配置保存+热重载）在**成功落盘后**
   * 调用的进程内触发面。与 30s 轮询腿同一套锚 / 间隔 / 上限 / 错峰闸（防风暴语义
   * 不变：同一次刷新对每个候选各尝试一次；再冻结同指纹绝不重复），只省掉防抖等待
   * 窗——进程内成功点本身就是「刷新已完成」的可靠信号，无需等指纹轮询确认。
   *
   * 排水语义：**内联**排空至多 [[InlineDrainMax]] 条计划（逐条唤醒、相邻错峰
   * [[Defaults.FrozenAutoWakeMinIntervalMs]]、末条不尾睡），调用方同步等到这几条
   * 真正落地——「立即」是行为承诺不是投递期望；超出内联窗的剩余计划留给 30s 拍的
   * 既有排水腿（单飞错峰不变）。返回入队数（含内联窗之外的部分，调用方可回显）。
   * 与 [[wakeAllNow]]（人工一键清账）的分工：本口**保留**锚与首观测闸——刷新唤醒
   * 是自动面，不追溯引爆从未见过的存量。
   */
  def routeRefreshKick(resources: AgentRuntimePort, wsSend: Option[Json => IO[Unit]]): IO[Int] =
    if !Defaults.FrozenAutoWakeEnabled then IO.pure(0)
    else
      fingerprintIO()
        .flatMap { fp =>
          val now = System.currentTimeMillis()
          confirmedFp.set(fp) // 本口已确认该指纹：后续 30s 拍不再把它当新事件
          planAndEnqueue(currentFp = fp, now = now, trigger = "route-refresh").flatMap { queued =>
            if queued <= 0 then IO.pure(queued)
            else drainSome(resources, wsSend, InlineDrainMax).as(queued)
          }
        }
        .handleErrorWith { e =>
          logger.warn(s"[frozen-auto-wake] route-refresh kick failed: ${e.getMessage}").as(0)
        }

  /** 内联排水窗（条数）：kick 同步唤醒的上限，其余留给 30s 拍既有排水腿。 */
  private val InlineDrainMax: Int = 4

  /**
   * 内联排水（至多 `max` 条，**同步**执行；相邻两条之间错峰，最后一条后不尾睡）。
   * 与 [[drain]] 单飞腿共用 [[wakeOne]] 与 `pendingPlans` 队列；不抢单飞闸——单飞腿
   * 在跑时本口照常逐条出队消费（队列线程安全；两条腿可能同并发唤醒不同会话，
   * per-session 幂等/独占由 [[DelegateWakeLeg.exclusiveWake]] 兜底）。
   */
  private def drainSome(resources: AgentRuntimePort, wsSend: Option[Json => IO[Unit]], max: Int): IO[Unit] =
    def loop(n: Int): IO[Unit] =
      if n <= 0 then IO.unit
      else
        Option(pendingPlans.poll()) match
          case None => IO.unit
          case Some(plan) =>
            val now = System.currentTimeMillis()
            lastAttemptAt.put(plan.sid, now)
            val interlude =
              if n > 1 then IO.sleep(math.max(0L, Defaults.FrozenAutoWakeMinIntervalMs).millis) else IO.unit
            wakeOne(resources, wsSend, plan).flatMap { outcome =>
              logger
                .info(
                  s"[frozen-auto-wake] wake ${plan.sid} (trigger=route-refresh, fp ${shortFp(plan.fpBefore)}→${shortFp(plan.fpAfter)}): $outcome"
                )
                .as(interlude)
            }.flatten *> loop(n - 1)
    loop(math.max(0, max))

  /**
   * 定向唤醒（会话模型胶囊切换面，route-refresh wake 批 2026-12-14）：会话级模型
   * 覆盖是内存 ref + 会话元数据，**不进配置指纹**——指纹腿对它无从感知。胶囊切换是
   * 作者对**这一个会话**的显式路由信号 ⇒ 只动该会话本身、且冻结原因属路由刷新候选集
   * （model-unavailable / llm-failure / cancelled-by-quota——裁定③ 2026-12-14：额度
   * 取消的任务随胶囊换模型同权续跑一次），走 [[DelegateWakeLeg]]（幂等键
   * `frozen-wake:<id>:<frozenSince>`：同一次冻结连点只产生一个回合；拒绝静默）。
   * 返回是否真正发起了唤醒。
   */
  def wakeOneIfCandidate(
    resources: AgentRuntimePort,
    wsSend: Option[Json => IO[Unit]],
    sessionId: String
  ): IO[Boolean] =
    IO
      .blocking(DelegateRegistry.find(sessionId))
      .flatMap {
        case Some(rec) if rec.frozenSince.isDefined && isRouteRefreshCandidate(rec.frozenReason.getOrElse("")) =>
          DelegateWakeLeg.wake(resources, wsSend, sessionId, instruction = "", via = ViaAuto).map(_.isRight)
        case _ => IO.pure(false)
      }
      .handleError(_ => false)

  /** 测试复位（进程内锚 / 尝试时刻 / 防抖 / 队列——spec 隔离用，生产零调用）。 */
  def resetForTest(): Unit =
    frozenAtFp.clear()
    lastAttemptAt.clear()
    confirmedFp.set("")
    firstChangeAt.set(0L)
    pendingPlans.clear()

  /** 指纹缩略（日志/审计可读；sha256 前 12 位）。 */
  private def shortFp(fp: String): String =
    if fp == null || fp.isEmpty then "(none)" else if fp.length <= 12 then fp else fp.take(12)

end FrozenAutoWake
