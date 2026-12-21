package nebflow.llm.kernel

import cats.effect.IO
import cats.syntax.all.*
import nebflow.core.LlmUsageRecord
import nebflow.llm.*
import nebflow.shared.*

import java.util.concurrent.atomic.AtomicReference

import scala.concurrent.duration.*

/**
 * **统一 LLM 内核**（kernel-spec 批 2026-11-19；依据档
 * `cache-hit-spec-coverage-and-unified-llm-kernel__20261119_111124.md` B1–B4 / K1–K7）。
 *
 * == 为什么 ==
 * 批前实测：spec 的 C1–C4 只断言「`AgentSessionExecution` 装配的持久历史」这一条腿；
 * `LlmAllocator`（插件分配）、`DelegateJudgeMachine`（决策卡判官）、`HealthMonitor`
 * （健康探针）三条辅腿**直连适配器**，各自拼提示词、各自写候选链遍历、**零计量零归因**
 * ——同一常量前缀每次重发（实测 `cache_creation=897 / cache_read=0`，两发皆然），
 * 且面板/`/api/usage/aggregate`/成本当量**看不见辅腿**（V1/V2）。
 *
 * == 本内核提供的四件事（逐条对 K 契约）==
 *   1. **装配单点**（[[assemble]]）——全仓**唯一**构造 `SendMessageParams` 的生产点；
 *      稳定 system / 请求级临时段 / 工具面 / 断点策略 / 钳制位全部在一处落位（K2/K3/K4）；
 *   2. **候选解析单点**（[[candidates]]）——[[CandidateSource]] 枚举显式声明来源，
 *      禁止隐式回退全局链（K7）；
 *   3. **整链遍历单点**（[[chainCall]] / [[run]]）——候选链遍历 + 单调用预算 + 超时后
 *      同候选重试一次，模板只有一个（K5）；
 *   4. **计量单点**（[[meter]] / [[stream]]）——`CacheStats.record` +
 *      `CacheAttribution.observeUsage` + `LlmUsageRecord` 三账一入口；**计量与过闸解耦**
 *      （[[Gating.Ungated]] 仍过计量，探针恢复路径不受 429 闸拖累）（K6）。
 *
 * == 零行为变化纪律 ==
 * [[assemble]] 是**纯字段映射**：`CacheBreakpoints.Conversation`（缺省）下主腿 wire
 * 与本批前逐字节相同；辅腿的前缀提位（B2）是唯一的 wire 变化，且由 `CachePrefixAssemblySpec`
 * 的新判据钉住。
 */
object LlmKernel:

  // ── 声明类型（编译期闸：无缺省值 ⇒ 少声明一条编译不过）────────────────────

  /**
   * system 段声明（K2）。**必需字段、无缺省**：每条腿都得说清楚自己的稳定前缀是
   * 什么，或者说清楚为什么没有（理由串必须来自 [[KernelCallSites]] 白名单）。
   */
  enum SystemPrefix:
    case Stable(text: String)
    case Absent(reason: String)

    /** 上线到 `SendMessageParams.systemStable` 的文本（[[Absent]] ⇒ None）。 */
    def wireText: Option[String] = this match
      case Stable(t) => Some(t)
      case Absent(_) => None

  /**
   * 模型候选来源（K7）。**必需字段、无缺省**：禁止「没写就回落全局链」的隐式行为——
   * 审计 §6.1 逐条点名的正是「模型与参数来源各自拼」。
   */
  enum CandidateSource:
    case SmallLlmModel
    case DecisionRoute(name: String)
    case NebulaChain
    case Slot(agentModel: Option[AgentModelConfig])

    /** 调用方已解析好的候选（健康探针逐候选——它手里只有一个候选，不是一条链）。 */
    case Explicit(candidates: List[ModelCandidate])

  /** 过闸面（K6「计量与过闸解耦」）。 */
  enum Gating:
    case Throttled
    case Ungated

  /** 计量归因域。 */
  enum MeterKind:
    case Business
    case Probe

  /** 一次辅助腿调用的返回（回文 + 计费面 + 真实生效域）。 */
  final case class KernelReply(reply: String, usage: Option[TokenUsage], providerId: String, model: String)

  /**
   * 内核调用描述（设计稿 §6.3 `KernelCall` 的落码形态）。
   *
   * `site` / `systemPrefix` / `messages` / `source` **无缺省值**——四条声明缺失即编译不过。
   */
  final case class KernelCall(
    site: KernelCallSites.Site,
    systemPrefix: SystemPrefix,
    messages: List[Message],
    source: CandidateSource,
    requestOnlyContext: List[Message] = Nil,
    systemDynamic: Option[String] = None,
    tools: Option[List[ToolDefinition]] = None,
    thinking: Option[io.circe.Json] = None,
    thinkingResolved: Option[ResolvedThinking] = None,
    providerSearch: Option[ProviderSearchKind] = None,
    contextWindow: Option[Int] = None,
    maxTokensOverride: Option[Int] = None,
    sessionId: Option[String] = None,
    agentId: Option[String] = None,
    gating: Gating = Gating.Throttled,
    meterKind: MeterKind = MeterKind.Business,
    cacheBreakpoints: CacheBreakpoints = CacheBreakpoints.Conversation,
    /** K5：单调用预算（None = 零超时，与作者「不做超时控制」的既有裁定一致）。 */
    timeout: Option[FiniteDuration] = None,
    /** K5：超时/传输类失败先重试**同一候选**一次（缺陷① 2026-11-02 的语义）。 */
    retrySameCandidateOnTransportError: Boolean = false,
    attemptBackend: Option[sttp.client4.StreamBackend[IO, sttp.capabilities.fs2.Fs2Streams[IO]]] = None
  ):
    def purpose: String = site.id
    def logTag: String = site.logTag
  end KernelCall

  // ── K6：usage 落账点（进程内单点；生产由 GatewayMain 装 store，测试可装 recording sink）──

  /**
   * `LlmUsageRecord` 落账口。生产在 boot 时装 `SharedResources.usageRecordStore`；
   * 未装（测试夹具 / 降级装配）= 只落 `CacheStats` + `CacheAttribution` 两账，
   * 行为与「本对象不存在」时一致（零回归兜底，同 `LlmRuntimePort` 先例）。
   */
  object UsageSink:
    private val ref = new AtomicReference[Option[LlmUsageRecord => IO[Unit]]](None)

    def install(sink: LlmUsageRecord => IO[Unit]): Unit =
      ref.set(Some(sink)); ()

    def clear(): Unit =
      ref.set(None); ()

    def emit(record: LlmUsageRecord): IO[Unit] =
      ref.get() match
        case None => IO.unit
        case Some(sink) => sink(record).handleErrorWith(_ => IO.unit)

  /**
   * 用量归属解析口（按 Bot 拆分批，2026-12-11 拍板）。
   *
   * 内核是纯装配腿、手里没有 `SessionStore`，所以归属解析经此**注入式**钩子：
   * 生产在 boot 时装 `BotIdentityResolver.resolveBotIdForUsageRecord`（会话 →
   * Bot 的权威解析），未装（测试夹具）= 恒 None（行上不带 botId，聚合侧按 agent/
   * session 推断，零回归）。返回的 IO 失败也只降级为 None——计量面绝不因归属失败
   * 而丢行。
   */
  object UsageBotResolver:
    private val ref = new AtomicReference[Option[Option[String] => IO[Option[String]]]](None)

    def install(resolver: Option[String] => IO[Option[String]]): Unit =
      ref.set(Some(resolver)); ()

    def clear(): Unit =
      ref.set(None); ()

    def resolve(sessionId: Option[String]): IO[Option[String]] =
      ref.get() match
        case None => IO.pure(None)
        case Some(f) => f(sessionId).handleErrorWith(_ => IO.pure(None))

  // ── K2 前缀门（主腿用：把「本请求没有稳定前缀」变成登记过的白名单理由）──────

  /** 主腿前缀门：有稳定串 ⇒ `Stable`；无 ⇒ `Absent(登记理由)`。 */
  def declaredPrefix(stable: Option[String]): SystemPrefix =
    stable.filter(_.nonEmpty) match
      case Some(text) => SystemPrefix.Stable(text)
      case None => SystemPrefix.Absent(KernelCallSites.MainLegAbsence)

  // ── 装配单点（B1–B4）─────────────────────────────────────────────────────

  /**
   * **装配单点**：`KernelCall` × 候选 ⇒ wire 参数。全仓唯一的生产构造点
   * （K1 闸：`SendMessageParams(` 只允许出现在本文件）。
   *
   * 三条不变量在此一次性保证：
   *   - 稳定 system（[[SystemPrefix.wireText]]）与临时段（`requestOnlyContext` /
   *     `systemDynamic`）**分列**——临时段永不进 `messages`（K4 / C1 / C4）；
   *   - 断点预算由 [[CacheBreakpoints]] 声明（K3）；
   *   - `contextWindow` 随候选（主腿原有语义）；辅腿恒带 `maxTokensOverride`，
   *     适配器侧 `maxTokensFor` 以 override 短路窗口钳制 ⇒ 对辅腿是零行为变化。
   */
  def assemble(call: KernelCall, candidate: ModelCandidate): SendMessageParams =
    SendMessageParams(
      messages = call.messages,
      model = candidate.model,
      tools = call.tools,
      thinking = call.thinking,
      systemStable = call.systemPrefix.wireText,
      systemDynamic = call.systemDynamic,
      sessionId = call.sessionId.orElse(Some(call.purpose)),
      agentId = call.agentId.orElse(Some(call.purpose)),
      providerSearch = call.providerSearch,
      contextWindow = call.contextWindow.orElse(Some(candidate.contextWindow)),
      maxTokensOverride = call.maxTokensOverride,
      attemptBackend = call.attemptBackend,
      thinkingResolved = call.thinkingResolved,
      requestOnlyContext = call.requestOnlyContext,
      cacheBreakpoints = call.cacheBreakpoints
    )

  // ── K7 候选解析单点 ──────────────────────────────────────────────────────

  /** 候选解析单点：`CandidateSource` ⇒ 有序候选链（禁隐式回退）。 */
  // 统一模型层（P1）：唯一实现在 ModelDecision.resolveSource，本文件不再自组合。
  def candidates(registry: ProviderRegistry, source: CandidateSource): IO[List[ModelCandidate]] =
    nebflow.llm.ModelDecision.resolveSource(registry, source)

  // ── K5 整链遍历单点 ──────────────────────────────────────────────────────

  private def loggerOf(site: KernelCallSites.Site) = NebflowLogger.forName(site.logName)

  /**
   * 小 LLM 腿思考注入（thinking-mode-gap 阶段 2 批，2026-12-14）：small-llm 槽
   * 思考的**内核单点**——`SchemePolicy.smallLlmThinking()` 热读（槽未配置/关态 =
   * None ⇒ 原样透传，不发任何思考键 = **默认关**，行为与既往逐字节一致）。显式
   * 配置且开启时补思考载体 + ResolvedThinking（kind 随候选解析，与主腿
   * `prepareThinkingFor` 的 kind 链同形）。调用点显式带的 `call.thinking` 永不覆盖。
   * 预算钳 [[nebflow.shared.Defaults.MaxThinkingBudget]]（32768 上限不动）。
   */
  private def withSmallLlmThinking(call: KernelCall, cand: ModelCandidate): KernelCall =
    if call.source != CandidateSource.SmallLlmModel || call.thinking.isDefined then call
    else
      nebflow.core.SchemePolicy.smallLlmThinking() match
        case None => call
        case Some(tc) =>
          val kind = cand.thinkingKind
            .orElse(cand.provider.thinkingKind)
            .getOrElse(nebflow.shared.ThinkingFamily.forModel(cand.model))
          val capped = tc.copy(budgetTokens = math.min(tc.budgetTokens, nebflow.shared.Defaults.MaxThinkingBudget))
          call.copy(
            thinking = Some(nebflow.shared.ThinkingConfig.toLlmJson(capped)),
            thinkingResolved =
              Some(ResolvedThinking(kind, enabled = true, effort = capped.effort, clearThinking = capped.clearThinking))
          )

  private def adapterFor(registry: ProviderRegistry, call: KernelCall, providerId: String): IO[ProviderAdapter[IO]] =
    call.gating match
      case Gating.Throttled => registry.getAdapter(providerId)
      case Gating.Ungated => registry.getAdapterRaw(providerId)

  private def oneShot(
    call: KernelCall,
    adapter: ProviderAdapter[IO],
    cand: ModelCandidate
  ): IO[Either[Throwable, KernelReply]] =
    val send: IO[Either[Throwable, KernelReply]] =
      // task #5251: direct adapter call (small-LLM / auxiliary one-shot) — same
      // image-limit 400 recovery (pre-strip learned cap + strip-oldest retry).
      ImageLimitRetry
        .recoverSendParams(assemble(withSmallLlmThinking(call, cand), cand), cand.providerId, cand.model) { p =>
          adapter.sendMessage(p)
        }
        .attempt
        .map {
          // 空回文（HTTP 200 但 body 空）= provider 侧故障，与传输错同侧处理：试下一
          // 候选，不落 parse-fail（parse-fail 只收「有回文但不可用」的模型行为面）。
          case Right(resp) if resp.reply.trim.isEmpty =>
            Left(new RuntimeException("empty reply (HTTP 200, empty body)"))
          case Right(resp) => Right(KernelReply(resp.reply, resp.usage, cand.providerId, cand.model))
          case Left(e) => Left(e)
        }
    call.timeout.fold(send)(d => send.timeout(d))

  end oneShot

  /**
   * **整链遍历单点**（K5）：逐候选 `sendMessage`——某候选传输/适配层失败 ⇒ WARN 落
   * 真因（provider/model/异常类）＋试下一候选；**全链败才 None**（None 语义 = 「候选链
   * 耗尽」，不再被 `case Left(_) => None` 吞成「no reply」）。
   *
   * `retrySameCandidateOnTransportError = true` 时，超时/传输类失败先在同候选重试一次
   * （缺陷① 2026-11-02；单候选部署下「换下一候选」等于没有重试），重试仍败才落下一候选。
   *
   * 每次尝试都过 [[meter]]（K6：任何响应，含失败）。
   */
  def chainCall(
    registry: ProviderRegistry,
    candidates: List[ModelCandidate],
    call: KernelCall
  ): IO[Option[KernelReply]] =
    val log = loggerOf(call.site)
    val traversal = candidates.foldLeft[IO[Option[KernelReply]]](IO.pure(None)) { (acc, cand) =>
      acc.flatMap {
        case s @ Some(_) => IO.pure(s)
        case None =>
          adapterFor(registry, call, cand.providerId).attempt.flatMap {
            case Left(e) =>
              IO(
                log.warnSync(
                  s"${call.logTag}: candidate ${cand.providerId}/${cand.model} adapter unavailable " +
                    s"(${e.getClass.getSimpleName}) — trying next candidate"
                )
              ).as(None)
            case Right(adapter) =>
              oneShot(call, adapter, cand).flatMap {
                case Right(reply) => IO.pure(Some(reply))
                case Left(e) if call.retrySameCandidateOnTransportError && LlmKernel.isTimeoutOrTransport(e) =>
                  IO(
                    log.warnSync(
                      s"${call.logTag}: candidate ${cand.providerId}/${cand.model} failed on a timeout/transport " +
                        s"error (${LlmKernel.describe(e)}) — retrying the same candidate once"
                    )
                  ) *> oneShot(call, adapter, cand).flatMap {
                    case Right(reply) => IO.pure(Some(reply))
                    case Left(e2) =>
                      IO(
                        log.warnSync(
                          s"${call.logTag}: candidate ${cand.providerId}/${cand.model} failed again after retry " +
                            s"(${LlmKernel.describe(e2)}) — trying next candidate"
                        )
                      ).as(None)
                  }
                case Left(e) =>
                  IO(
                    log.warnSync(
                      s"${call.logTag}: candidate ${cand.providerId}/${cand.model} errored " +
                        s"(${LlmKernel.describe(e)}) — trying next candidate"
                    )
                  ).as(None)
              }
          }
      }
    }
    traversal.flatTap(outcome => meter(call, outcome, candidates.lastOption.map(c => (c.providerId, c.model))))

  end chainCall

  /** 解析候选（K7）后整链遍历（K5）——辅腿的常规入口。 */
  def run(registry: ProviderRegistry, call: KernelCall): IO[Option[KernelReply]] =
    // worker-executor-only 批（作者令 2026-11-29 20:38：从机禁 LLM）：辅腿常规
    // 入口与流式入口同门——拒绝先于候选解析（不触供应商、不触健康表）。
    nebflow.core.ExecutorRoleGate
      .check(s"llm.kernel.run:${call.sessionId.orElse(Some(call.site)).getOrElse(call.site)}")
      .flatMap(_ => candidates(registry, call.source).flatMap(cs => chainCall(registry, cs, call)))

  /** (worker-executor-only 批) `run` 的门前置形态：供 boot 保温/探针等站点复用同一判据。 */
  def gateGuard(call: KernelCall): IO[Unit] =
    nebflow.core.ExecutorRoleGate.check(s"llm.kernel:${call.sessionId.orElse(Some(call.site)).getOrElse(call.site)}")

  // ── K6 计量单点 ──────────────────────────────────────────────────────────

  /**
   * **计量单点**：任何响应（含失败）都过这里。三账各自成列、互不双算：
   *   - `CacheStats.record`——供应商侧命中率聚合（read/write/input）；
   *   - `CacheAttribution.observeUsage`——miss 归因与业务/保温分列；
   *   - [[UsageSink]]——`usage-records.jsonl`（token 面板 / 成本当量的输入行）。
   *
   * `MeterKind.Probe` 走 `kind = "warmup"`：探针是恢复机制的微量探测，不进业务归因
   * （否则每 2 分钟一轮的探针会把 miss 归因面刷成噪音），但**通道是同一条**——
   * 「探针有没有过统一路径」自此可断言（K6）。
   */
  def meter(
    call: KernelCall,
    outcome: Option[KernelReply],
    fallbackDomain: Option[(String, String)]
  ): IO[Unit] =
    val domain = outcome.map(r => (r.providerId, r.model)).orElse(fallbackDomain).getOrElse(("unknown", "unknown"))
    val (providerId, model) = domain
    val usage = outcome.flatMap(_.usage)
    val kind = call.meterKind match
      case MeterKind.Probe => "warmup"
      case MeterKind.Business => "business"
    val sessionId = call.sessionId.orElse(Some(call.purpose)).getOrElse(call.purpose)
    val accounts = IO {
      CacheStats.record(providerId, model, usage)
      CacheAttribution.observeUsage(sessionId, providerId, model, usage, kind = kind)
      // cache-keepwarm 批（2026-11-28）：保活登记的**唯一**生产点。纯内存登记、
      // 零网络（只有 active 模式的调度 tick 才会发请求）；未安装运行时 ⇒ 零动作。
      KeepWarmRuntime.observeBusinessCall(call, outcome)
    }.void
    val storeRow: IO[Unit] =
      outcome match
        case None => IO.unit
        case Some(reply) =>
          val isAuxSite = call.site != KernelCallSites.MainAgent
          val usageClassOpt =
            if isAuxSite || call.source == CandidateSource.SmallLlmModel then Some(nebflow.core.ModelRoles.SmallLlmWire)
            else None
          val siteIdOpt = if isAuxSite then Some(call.site.id) else None
          val (inTok, outTok, crTok, cwTok, rzTok, src) = usage match
            case Some(u) =>
              (
                u.inputTokens,
                u.outputTokens,
                u.cacheReadTokens.getOrElse(0),
                u.cacheWriteTokens.map(_.toLong),
                u.reasoningTokens.map(_.toLong),
                LlmUsageRecord.UsageSourceProvider
              )
            case None =>
              // 辅腿无 usage 但拿到了回文：Stand 侧估算入账（与主腿同口径）。
              (
                nebflow.core.UsageEstimator.estimateInputTokens(providerId, call.messages),
                nebflow.core.UsageEstimator.estimateOutputTokens(providerId, reply.reply),
                0,
                None,
                None,
                LlmUsageRecord.UsageSourceEstimated
              )
          // 辅助小 LLM 腿追得到会话就带 botId（追不到 = None，聚合侧按会话推断）。
          UsageBotResolver.resolve(call.sessionId).flatMap { botId =>
            UsageSink.emit(
              LlmUsageRecord(
                timestamp = System.currentTimeMillis(),
                provider = providerId,
                model = model,
                agent = call.agentId.map(_.trim).filter(_.nonEmpty).getOrElse(sessionId),
                sessionId = call.sessionId.orElse(Some(call.purpose)),
                inputTokens = inTok,
                outputTokens = outTok,
                cacheReadTokens = crTok,
                cacheWriteTokens = cwTok,
                reasoningTokens = rzTok,
                usageSource = src,
                status = LlmUsageRecord.StatusOk,
                usageClass = usageClassOpt,
                siteId = siteIdOpt,
                botId = botId
              )
            )
          }
    accounts *> storeRow

  end meter

  /**
   * 流式腿的单候选入口（健康探针）：解析候选 → 取**闸视图**（[[Gating.Ungated]] =
   * 不过闸裸视图，恢复机制专用）→ 装配 → 返回带终端计量的流。
   *
   * 探针在**首个服务事件**即取消流（见 `HealthMonitor.probe`），因此流的终端计量通常
   * 拿不到 usage——这是诚实读数，不是漏记：探针形态由构造决定没有可计费 usage。
   * 归因仍经 [[meter]] 的同一通道（`MeterKind.Probe`）。
   */
  def stream(registry: ProviderRegistry, call: KernelCall): IO[fs2.Stream[IO, StreamChunk]] =
    // worker-executor-only 批（作者令 2026-11-29 20:38：从机禁 LLM）：健康探针
    // 等直连内核的流式腿同一门——拒绝先于候选解析，从机上无探针流量出网。
    nebflow.core.ExecutorRoleGate
      .check(s"llm.kernel.stream:${call.sessionId.orElse(Some(call.site)).getOrElse(call.site)}")
      .flatMap { _ =>
        candidates(registry, call.source).flatMap {
          case Nil =>
            IO.raiseError(new RuntimeException(s"${call.purpose}: no candidate available for a streaming call"))
          case cand :: _ =>
            adapterFor(registry, call, cand.providerId).map { adapter =>
              val raw = CacheAttribution.accountStream(
                // task #5251: direct adapter stream (probe / auxiliary) — same
                // image-limit 400 recovery as the LlmHandle path.
                ImageLimitRetry.recoverSendParamsStream(assemble(call, cand), cand.providerId, cand.model) { p =>
                  adapter.sendMessageStream(p)
                },
                call.sessionId.orElse(Some(call.purpose)).getOrElse(call.purpose),
                cand.providerId,
                cand.model,
                None,
                if call.meterKind == MeterKind.Probe then "warmup" else "business"
              )
              // B 项（辅腿统一入账）：流式辅腿（记忆提炼等）在 `CacheStats.record` 的
              // 同一完结点补 `UsageSink.emit`——凡走 `CacheStats.record` 的路径必有一条
              // usage 记录（不变式，见 LlmKernelStreamUsageSpec）。失败/取消/超时的
              // 尝试（已到达上游）写 `status=failed` 估算记录；健康探针站点（首事件
              // 即取消、诚实 0）不写失败记录。
              meterStream(call, cand.providerId, cand.model, raw)
            }
        }
      }

  private final case class StreamMeterState(
    seen: Boolean = false,
    firstUsage: Option[TokenUsage] = None,
    positiveUsage: Option[TokenUsage] = None,
    outChars: Long = 0L
  )

  /**
   * 流式辅腿的 UsageSink 落账包装（B/C 项）。
   *
   *   - 正常完结（Succeeded 且见过 Done 帧）：写一条 `status=ok` 记录——有
   *     usage 用实测（provider），无 usage 用 `UsageEstimator` 估算（estimated，
   *     计入 total）；与 `CacheStats.record` 的完结判据一致（首个 input>0 的
   *     usage，否则首个 Done 的 usage）。
   *   - 失败 / 取消（Errored / Canceled，如记忆提炼 30s 超时）：写一条
   *     `status=failed` 估算记录（默认不计入 total）；健康探针站点不写。
   */
  private def meterStream(
    call: KernelCall,
    providerId: String,
    model: String,
    source: fs2.Stream[IO, StreamChunk]
  ): fs2.Stream[IO, StreamChunk] =
    import cats.effect.kernel.Resource.ExitCase
    fs2.Stream.eval(IO.ref(StreamMeterState())).flatMap { stateRef =>
      source
        .evalTap {
          case StreamChunk.Done(_, usage, _, _) =>
            stateRef.update { s =>
              s.copy(
                seen = true,
                firstUsage = if s.seen then s.firstUsage else usage,
                positiveUsage = s.positiveUsage.orElse(usage.filter(_.inputTokens > 0))
              )
            }
          case StreamChunk.TextDelta(d) => stateRef.update(s => s.copy(outChars = s.outChars + d.length))
          case StreamChunk.ThinkingDelta(d) => stateRef.update(s => s.copy(outChars = s.outChars + d.length))
          case StreamChunk.ToolArgDelta(_, d) => stateRef.update(s => s.copy(outChars = s.outChars + d.length))
          case _ => IO.unit
        }
        .onFinalizeCase {
          case ExitCase.Succeeded =>
            stateRef.get.flatMap { s =>
              if !s.seen then IO.unit
              else
                val usage = s.positiveUsage.orElse(s.firstUsage)
                emitKernelStreamRecord(call, providerId, model, usage, s.outChars, failed = false)
            }
          case ExitCase.Errored(_) | ExitCase.Canceled =>
            if call.site == KernelCallSites.HealthProbe then IO.unit
            else
              stateRef.get.flatMap { s =>
                emitKernelStreamRecord(call, providerId, model, None, s.outChars, failed = true)
              }
        }
    }

  private def emitKernelStreamRecord(
    call: KernelCall,
    providerId: String,
    model: String,
    usage: Option[TokenUsage],
    outChars: Long,
    failed: Boolean
  ): IO[Unit] =
    val isAuxSite = call.site != KernelCallSites.MainAgent
    val usageClassOpt =
      if isAuxSite || call.source == CandidateSource.SmallLlmModel then Some(nebflow.core.ModelRoles.SmallLlmWire)
      else None
    val siteIdOpt = if isAuxSite then Some(call.site.id) else None
    val sessionId = call.sessionId.orElse(Some(call.purpose)).getOrElse(call.purpose)
    val agent = call.agentId.map(_.trim).filter(_.nonEmpty).getOrElse(sessionId)
    val (inTok, outTok, crTok, cwTok, rzTok, src) =
      if failed then
        (
          nebflow.core.UsageEstimator.estimateInputTokens(providerId, call.messages),
          nebflow.core.UsageEstimator.estimateOutputTokensFromChars(providerId, outChars),
          0,
          None,
          None,
          LlmUsageRecord.UsageSourceEstimated
        )
      else
        usage match
          case Some(u) =>
            (
              u.inputTokens,
              u.outputTokens,
              u.cacheReadTokens.getOrElse(0),
              u.cacheWriteTokens.map(_.toLong),
              u.reasoningTokens.map(_.toLong),
              LlmUsageRecord.UsageSourceProvider
            )
          case None =>
            (
              nebflow.core.UsageEstimator.estimateInputTokens(providerId, call.messages),
              nebflow.core.UsageEstimator.estimateOutputTokensFromChars(providerId, outChars),
              0,
              None,
              None,
              LlmUsageRecord.UsageSourceEstimated
            )
    UsageBotResolver.resolve(call.sessionId).flatMap { botId =>
      UsageSink.emit(
        LlmUsageRecord(
          timestamp = System.currentTimeMillis(),
          provider = providerId,
          model = model,
          agent = agent,
          sessionId = Some(sessionId),
          inputTokens = inTok,
          outputTokens = outTok,
          cacheReadTokens = crTok,
          cacheWriteTokens = cwTok,
          reasoningTokens = rzTok,
          usageSource = src,
          status = if failed then LlmUsageRecord.StatusFailed else LlmUsageRecord.StatusOk,
          usageClass = usageClassOpt,
          siteId = siteIdOpt,
          botId = botId
        )
      )
    }

  // ── 超时/传输类异常判定（缺陷① 重试闸，2026-11-02；自 `LlmAllocator` 迁入单点）──

  /**
   * 只有「这次调用根本没拿到回文，且原因在传输层」才值得原样重试一次；解析类/鉴权类
   * 失败重试无益。沿 cause 链查（sttp 常把 `HttpTimeoutException` 包在 `IOException` 里）。
   */
  def isTimeoutOrTransport(e: Throwable): Boolean =
    def chain(t: Throwable, depth: Int): List[Throwable] =
      if t == null || depth > 8 then Nil
      else t :: Option(t.getCause).map(c => chain(c, depth + 1)).getOrElse(Nil)
    chain(e, 0).exists { t =>
      val cls = t.getClass.getName.toLowerCase
      val msg = Option(t.getMessage).getOrElse("").toLowerCase
      cls.contains("timeout") ||
      msg.contains("timed out") || msg.contains("timeout") ||
      t.isInstanceOf[java.io.IOException] ||
      t.isInstanceOf[java.net.SocketException] ||
      t.isInstanceOf[java.util.concurrent.TimeoutException]
    }

  /** 异常的一行可归因描述（类名 + 截断的 message）——WARN 行要能被 grep 到真因。 */
  def describe(e: Throwable): String =
    val msg = Option(e.getMessage).getOrElse("")
    val head = if msg.length > 180 then msg.take(180) + "…" else msg
    if head.isEmpty then e.getClass.getSimpleName else s"${e.getClass.getSimpleName}: $head"

end LlmKernel
