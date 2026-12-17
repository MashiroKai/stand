/* 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1):本文件承载 core←agent 依赖倒置的三件套——
 * (1) AgentRuntimePort:agent.SharedResources 的窄视图(M1,先例 DeviceIdentityView/SessionStorePort):
 *     成员面 = core 全部消费点实读实调的签名镜像(含 R-A 的 agentRegistry,经继承
 *     AgentRegistryPort;含 R-C 的三工厂镜像 agentActorBehavior/spawnAgentActor/
 *     spawnSupervisedAdapter);签名零 agent 符号(全为 core/actor/shared 与既有 core 端口)。
 *     agent 的 SharedResources 原地 extends(方法体 = core 原内联逻辑逐字迁移,零行为差),
 *     既有构造/传参点经子类型继续编译。
 * (2) SubAgentTaskStorePort:agent.SubAgentTaskStore 的窄口(M1,四成员签名镜像;模型
 *     SubAgentTask 已下沉 shared);agent 实现类原地 extends。
 * (3) AgentLibraryView:agent.AgentLibrary 的窄视图(M3,消费面仅 get);agent 实现类原地 extends。
 * 另含三个 M2 注册器(先例 LlmRuntimePort/FriendRosterPort):DelegateBudgetPort /
 * SendConfirmPort / AskUserAnswerPort——core 侧 object 静态调用面经注册器倒置,agent 侧
 * 实现原地,注册点 = SharedResources 构造行(生产 boot 与测试装配共用,见各注册器注释)。
 * core 自此不再 import 或 FQN 引用 nebflow.agent(scripts/check-scala-layers.mjs 门禁锚定)。 */
package nebflow.core

import cats.effect.{IO, Ref}
import io.circe.{Json, JsonObject}
import nebflow.actor.*
import nebflow.core.node.NodeRunner
import nebflow.core.plugin.PluginMcpManager
import nebflow.core.tools.ToolContext
import nebflow.shared.{FileHistory, ReadTracker, *}

import java.util.concurrent.atomic.AtomicReference

// ── M1:SharedResources 窄视图 ───────────────────────────────────────────────

// 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,R-A/R-C):窄视图倒置,成员=core 消费点
// 实读实调面,签名镜像现实现(类型窄化仅限裁定明示),行为保持。

/**
 * 唤醒前路由预检三态（frozen-wake follow-up 批 2026-12-14 · 作者裁定①「冻结的任务
 * 被唤醒时一律用当前生效路由重试」的推论面）。签名零 llm/agent 符号（core 层判据面，
 * 生产实现 = agent.SharedResources 读 providerRegistry 的热读 configRef——与下次
 * dispatch 的候选解析同一真相）。
 */
enum RouteProbe:

  /** 端口未接线（测试 / 简化装配 / 非槽会话）⇒ 闸旁路，行为与改前逐字一致。 */
  case NotEquipped

  /**
   * 会话**当前**生效路由解析不出任何已配置候选（候选全 not-configured）⇒ 保持冻结
   * 不唤醒，原因如实落面板 / lastError；**绝不回退旧绑定**（旧绑定正是裁定①废除的
   * 形态——唤醒后按冻结时刻的运行快照重试）。
   */
  case Unresolvable

  /** 至少一个已配置候选可用（chain = 可读的 provider/model 序，日志与拒绝文案用）。 */
  case Resolved(chain: String)

end RouteProbe

/**
 * `agent.SharedResources` 的窄视图(严格DAG第⑥步第三批A)。core 侧(flow/entity/node/
 * processor/project/tools 家族)经本视图消费:会话存储(core.SessionStore)、统一注册表
 * (actor.AgentRecord 的 Ref,继承自 AgentRegistryPort)、actor 系统、上下文窗口、有效
 * 档位、sub-agent 任务库、插件 MCP、计划任务两件、neblink/dropbox/friend 三服务(窄化为
 * 既有 core 端口)、健康监视(窄化 ProviderHealthPort)、交互 hub 引用(命令 ADT 已下沉
 * actor)、以及三个 agent 构造工厂(R-C 镜像)。agent 的 `SharedResources` 原地 extends 本
 * 视图;既有构造/传参/字段点经子类型继续编译,接线零改动。
 */
trait AgentRuntimePort extends AgentRegistryPort:

  def wakeDelegateByMail(
    wsSend: Option[Json => IO[Unit]],
    delegateId: String,
    instruction: String
  ): IO[Either[String, String]] = IO.pure(Left("Delegate wake unavailable"))

  /**
   * Revive a dead/unsupervised Delegate session from its persisted transcript
   * checkpoint (used by AgentControl restart when the actor/supervisor handle
   * is gone).
   */
  def reviveDeadDelegate(
    wsSend: Option[Json => IO[Unit]],
    sessionId: String,
    reason: String
  ): IO[Either[String, String]] = IO.pure(Left("Delegate revival unavailable"))

  def externalThinkingConfig: IO[ThinkingConfig] = IO.pure(ThinkingConfig())

  /**
   * 思考解析链（thinking-mode-gap 阶段 2 批，2026-12-14）：会话手选 > Bot 面
   * （Bot 主会话 mainThinking / 子智能体 owner bot subagentThinking）> 槽位面
   * （temp / subagent / bot-default 槽 sidecar）> 全局。外部执行器腿同链跟进
   * （ExternalSessionRunner 单点消费）。缺省实现 = 全局（既有测试夹具零改动）。
   */
  def effectiveThinkingForSession(sessionId: Option[String]): IO[ThinkingConfig] = externalThinkingConfig

  /**
   * 唤醒前路由预检（frozen-wake follow-up 批 2026-12-14 · 作者裁定①推论：解析不出
   * 有效路由 ⇒ 保持冻结不唤醒，不回退旧绑定）。缺省 NotEquipped = 端口未接线的既有
   * 调用方/测试装配零改动；生产实现 = SharedResources（providerRegistry 热读 configRef
   * ∪ 会话模型胶囊，与下次 dispatch 的候选解析同源）。
   */
  def probeWakeRoute(sessionId: String): IO[RouteProbe] = IO.pure(RouteProbe.NotEquipped)

  def executionCommitPort: ExecutionCommitPort = ExecutionCommitPort.unsupported
  def delegateRecoveryMode: Option[String] = None
  def isProtectedExecution(sessionId: String): Boolean = false
  def executionProtection(sessionId: String): IO[ExecutionProtection] = executionCommitPort.protection(sessionId)

  def cancelProtectedExecution(sessionId: String, reason: String): IO[Either[String, String]] =
    IO.pure(Left("Protected runner unavailable; cancellation not committed"))

  /** Bind an exact observed commit, install a new attempt and continue the real Agent. */
  def resumeProtectedExecution(request: ProtectedRecoveryRequest): IO[Either[String, ProtectedRecoveryResult]] =
    IO.pure(Left("protected-recovery-unsupported"))

  /** 镜像 `SharedResources.sessionStore`(core.SessionStore,a315825 已下沉 core)。 */
  def sessionStore: SessionStore

  /** 镜像 `SharedResources.actorSystem`(actor.ActorSystem,底层包)。 */
  def actorSystem: ActorSystem

  /** 镜像 `SharedResources.contextWindow`。 */
  def contextWindow: Int

  /** 镜像 `SharedResources.effectiveSafetyMode`(全局默认入口). */
  def effectiveSafetyMode: IO[SafetyMode]

  /** Per-session effective safety mode: Session override -> Bot default -> Delegate parent/owner -> Global default. */
  def effectiveSafetyModeFor(sessionId: Option[String]): IO[SafetyMode] =
    effectiveSafetyMode

  /** 镜像 `SharedResources.subAgentTaskStore`(窄化为下方 SubAgentTaskStorePort)。 */
  def subAgentTaskStore: SubAgentTaskStorePort

  /** 镜像 `SharedResources.pluginMcp`(core.plugin.PluginMcpManager)。 */
  def pluginMcp: PluginMcpManager

  /**
   * 镜像 `SharedResources.msgTokens`（消息身份牌注册表，msgtokens 批 2026-10-31）：
   * 铸牌 / 投递前消解 / 牌 reminder 反查 / 启动对账的会话级 JSONL 存储。
   * 默认 = 全局单例（匿名窄视图实现零改动；生产装配 = SharedResources 字段，同实例）。
   */
  def msgTokens: nebflow.core.msgtokens.MsgTokenRegistry = nebflow.core.msgtokens.MsgTokenRegistry.global

  def eventTaskStore: nebflow.core.eventtask.EventTaskStore = new nebflow.core.eventtask.EventTaskStore()
  def eventTaskService: Option[nebflow.core.eventtask.EventTaskService] = None

  /** 镜像 `SharedResources.neblinkService`(窄化批二 NeblinkServicePort)。 */
  def neblinkService: Option[NeblinkServicePort]

  /** 镜像 `SharedResources.dropboxService`(窄化批二 DropboxServicePort[?])。 */
  def dropboxService: Option[DropboxServicePort[?]]

  /** 镜像 `SharedResources.friendService`(窄化批二 FriendServicePort)。 */
  def friendService: Option[FriendServicePort]

  /** 镜像 `SharedResources.healthMonitor`(窄化批一 ProviderHealthPort,R-D 扩面)。 */
  def healthMonitor: ProviderHealthPort

  /** 镜像 `SharedResources.interactionHubRef`(命令 ADT 已按 B1 下沉 actor)。 */
  def interactionHubRef: Ref[IO, Option[ActorRef[InteractionHubCommand]]]

  /**
   * fix3618 根会话确定性清除面（缺省 None = 未接线，既有实现零改动）：对
   * 「内存无槽、持久层仍有未闭条目」的 pending-ask id（perm- 与 ask- 前缀卡 id——
   * D-8 重装孤儿；不是 AskHost correlationId）清除持久条目并给回执依据。
   * `Some(summary)` = 曾有未闭条目且已清除（台账删行 + db 闭单 + 卡/待办收口由
   * 接线方完成）；`None` = 查无条目（调用方回落原 unknown 语义）。
   * 生产装配 = GatewayMain（pendingAskLedger + askTodoBridge + hub tell）。
   */
  def pendingAskClear: IO[Option[String => IO[Option[String]]]] = IO.pure(None)

  /**
   * #5247：该会话是否**已有挂起的待裁决卡 / pending ask**（人裁决卡 / 权限卡 /
   * AskUser 等由 InteractionHub + pending-asks 台账登记的未闭条目）。
   *
   * 消费点 = TaskStuckWatcher 的「无卡自动出口」：判官回 escalate_human 但本次
   * 卡面未返回卡号时，先问本方法——有卡在场 ⇒ 维持现状（继续等人，不越过人工
   * 裁决）；无卡 ⇒ 才允许自动重启/通知。缺省 `false`（测试/未接线实现零改动）。
   * 生产装配 = GatewayMain（读 PendingAskLedger.load：sourceSession 或 rootSessionId
   * 命中即视为该会话有挂起裁决）。
   */
  def hasPendingAdjudicationCard(sessionId: String): IO[Boolean] = IO.pure(false)

  /**
   * #5175 持久化主会话（Nebula root / 自定义 Bot / temp / ask）的**规范唤醒面**：
   * 生产装配 = `SharedResources.ensureSessionActorRef`（GatewayMain 接
   * `WebSocketRoutes.ensureSessionActor` ⇒ 单一 depth-0 root spawn 点
   * `doSpawnRootAgent`）——自根（rootSessionId = sessionId）、录制 wsSend 落本会话
   * `.ui.json`、并向 InteractionHub `RegisterRoot`。
   *
   * 缺省 `None` = 未接线（测试 / 早期 boot）⇒ Mail 冷激活腿回落 MailTool.activateAgent
   * 的 legacy spawn 腿。接线在位时以本入口为准（不回落 legacy 腿，避免绕过规范
   * 归属/注册语义）。
   */
  def mainSessionEnsurer: IO[Option[String => IO[Option[ActorRef[AgentCommand]]]]] = IO.pure(None)

  /**
   * 共享 spawn(R-C 镜像):readTracker/fileHistory 创建 + AgentActor spawn。
   * 方法体 = core.node.NodeRunner.spawnAgentActor 原体逐字迁 SharedResources
   * (resources 以 this 代入——委托式保证 receiver == p.resources,零行为差);
   * NodeRunner 侧改为一行委托。
   */
  def spawnAgentActor(system: ActorSystem, p: NodeRunner.SpawnParams): IO[ActorRef[AgentCommand]]

  /**
   * Role-aware agent definition for an existing/revived session (#5138).
   *
   * A stored session's `sessionKind` fixes its role: a temp session (`sessionKind =
   * "temp"`) must be revived with the temp role definition (temp prompt + `temp`
   * agent name), never with the root Nebula definition. Default = identity (`fallback`)
   * so ports/fakes without role knowledge keep their previous behaviour; the production
   * implementation lives in `agent.SharedResources` (core cannot import the agent layer).
   */
  def resolveSessionRoleAgentDef(session: nebflow.shared.SessionMeta, fallback: AgentDef): IO[AgentDef] =
    IO.pure(fallback)

  /**
   * 共享 BackoffSupervisor adapter spawn(R-C 镜像):delegate/subtask 的崩溃自动重启
   * + AgentEvent.Cancelled 处理。方法体 = core.node.NodeRunner.spawnSupervisedAdapter
   * 原体逐字迁 SharedResources(resources 以 this 代入);NodeRunner 侧改为一行委托。
   */
  def spawnSupervisedAdapter(
    system: ActorSystem,
    params: NodeRunner.SpawnParams,
    childRef: ActorRef[AgentCommand],
    childName: String,
    description: String,
    agentName: String,
    subagentId: String,
    parentSessionId: String,
    initialPrompt: String,
    source: String,
    extraMetadata: JsonObject = JsonObject.empty,
    wsSend: Option[Json => IO[Unit]] = None
  ): IO[ActorRef[AgentEvent]]

  /**
   * `agent.AgentActor.apply` 的工厂镜像(R-C):参数表与现 apply 逐字一致,唯去掉
   * `resources` 形参(agent 侧实现以 `resources = this` 代入——core 内联构造点
   * MailTool 以 resources 为 receiver 调用,receiver == 原 resources 实参,零行为差。
   * 历史构造点 EphemeralAgentRunner（R4 卫生批 2026-10-29 删）与
   * 团队树的 resumeInterruptedAgent（同批随崩溃恢复假链路删除）已不在)。
   * 默认值逐字镜像。
   */
  def agentActorBehavior(
    agentDef: AgentDef,
    wsSend: io.circe.Json => IO[Unit],
    depth: Int,
    parentRef: Option[ActorRef[AgentCommand]] = None,
    sessionId: Option[String] = None,
    sessionName: Option[String] = None,
    initialMessages: List[Message] = Nil,
    readTracker: Option[ReadTracker] = None,
    fileHistory: Option[FileHistory] = None,
    contextWindow: Int = Defaults.ContextWindow,
    projectRoot: Option[String] = None,
    rulesMd: Option[String] = None,
    agentsMd: Option[String] = None,
    folderId: Option[String] = None,
    safetyMode: String = "confirm-edits",
    gitBranch: Option[String] = None,
    expectsMail: Boolean = false,
    rootSessionId: String = "",
    freezeExempt: Boolean = false,
    isFlowNode: Boolean = false,
    userFacingNode: Boolean = false,
    flowNodeId: Option[String] = None,
    isDispatcher: Boolean = false,
    flowNodeRole: Option[String] = None,
    projectName: Option[String] = None,
    flowNodeName: Option[String] = None,
    flowChainId: Option[String] = None,
    sandboxEnabled: Boolean = false,
    sandboxRoot: Option[String] = None,
    sessionCwd: Option[String] = None,
    projectSession: Boolean = false,
    compactThresholdRatio: Option[Double] = None,
    sessionDevice: Option[String] = None,
    sessionDeviceWorkspace: Option[String] = None,
    /**
     * 可信项目绑定（delegate 项目绑定 + S1 批，2026-11-29）：镜像 `AgentActor.apply`
     * 的同名形参，默认 None = 无绑定（现状零变化）。**必须**与实现侧逐字一致——
     * 少一个形参就退化成「重载 + 双重默认值」（`SharedResources` 编译报错的那条纪律）。
     */
    projectBinding: Option[nebflow.shared.project.ProjectBinding] = None
  ): Behavior[AgentCommand]
  end agentActorBehavior
end AgentRuntimePort

// ── M1:SubAgentTaskStore 窄口 ───────────────────────────────────────────────

// 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,R-A/M1):窄口倒置,四成员签名镜像现实现
// (模型 SubAgentTask 已按 M4 下沉 shared),removeTask 无 core 消费点不入端口,行为保持。
/**
 * `agent.SubAgentTaskStore` 的窄投影。core 消费面(AgentControlTool/DelegateTool/
 * SubTaskTool)= 记录(recordTask)、状态更新(updateStatus)、在飞清单(findRunningTasks)、
 * 按任务号反查(findByTaskId)。签名与 agent.SubAgentTaskStore 对应成员逐字一致;
 * agent 的 `SubAgentTaskStore` 原地 extends 本端口。
 */
trait SubAgentTaskStorePort:

  def beginRun(
    task: SubAgentTask,
    runId: String,
    rootSessionId: String,
    executor: String
  ): IO[Either[String, SubAgentTask]] =
    IO.pure(Left("run-lifecycle-unsupported"))

  /**
   * 台账行注记（frozen-wake follow-up 批 2026-12-14）：**覆盖**写行面 diagnostic +
   * lastError，行状态零改动。`updateRun` 的「首错为准」（orElse）会把唤醒腿的后到注记
   * （`[wake-refused:…]` 拒绝原因 / `[auto-wake:…]` 续跑留痕）丢掉——park 永远先写
   * `[frozen:…]`，而裁定①要求「为什么没醒」必须落面板 / lastError：注记必须后到后写。
   * 行不存在 = no-op（与 setDiagnostic 同纪律）。缺省 no-op = 简化装配零改动。
   */
  def noteLedgerRow(parentSessionId: String, taskId: String, note: String): IO[Unit] = IO.unit

  def findAllTasks(): IO[List[SubAgentTask]] = IO.pure(Nil)

  def updateRun(
    parentSessionId: String,
    taskId: String,
    runId: String,
    executionStatus: Option[String] = None,
    activityAt: Option[Long] = None,
    activityKind: Option[String] = None,
    activityLabel: Option[String] = None,
    diagnostic: Option[String] = None,
    lastError: Option[String] = None
  ): IO[Either[String, SubAgentTask]] = IO.pure(Left("run-lifecycle-unsupported"))

  def completeRun(
    parentSessionId: String,
    taskId: String,
    runId: String,
    executionStatus: String,
    reason: Option[String] = None,
    resultRef: Option[String] = None,
    incomplete: Boolean = false,
    diagnostic: Option[String] = None,
    notificationId: Option[String] = None,
    notifyParent: Boolean = true
  ): IO[Either[String, SubAgentTask]] = IO.pure(Left("run-lifecycle-unsupported"))

  def acknowledgeNotification(
    parentSessionId: String,
    taskId: String,
    runId: String,
    notificationId: String
  ): IO[Either[String, SubAgentTask]] = IO.pure(Left("run-lifecycle-unsupported"))

  /**
   * 陈旧待投递旗清除（押闸释放专用）：仅当行已终态（failed / cancelled）且 `notificationPending=true`
   * 时清旗；非终态或非该 run 一律拒绝（Left），不碰行。依据：终态行的挂起通知等不到投递
   * （看门狗强终已按零通知令没收），清旗是收拾残留，不是伪造投递。
   */
  def clearStalePendingNotification(
    parentSessionId: String,
    taskId: String,
    runId: String
  ): IO[Either[String, SubAgentTask]] = IO.pure(Left("run-lifecycle-unsupported"))

  def recordTask(task: SubAgentTask): IO[Unit]

  def updateStatus(
    parentSessionId: String,
    taskId: String,
    status: String,
    retryCount: Option[Int] = None,
    lastError: Option[String] = None,
    completedAt: Option[Long] = None
  ): IO[Unit]

  /** 将项目绑定已失效的运行中/待恢复/冻结任务转为明确可见的 failed 状态。 */
  def markBindingInvalid(observed: SubAgentTask, reason: String): IO[Boolean] = IO.pure(false)

  /** 待达失败账：source ∈ {delegate, subagent} ∧ 终态 ∈ {failed, interrupted} ∧ 未注入消费（lossDeliveredAt 为空）。 */
  def findPendingLossTasks(parentSessionId: String): IO[List[SubAgentTask]] = IO.pure(Nil)

  /** 标记指定 taskId 列表的失败账已被调用者下回合消费（幂等：仅更新 lossDeliveredAt 为空的行）。 */
  def markLossDelivered(parentSessionId: String, taskIds: List[String], deliveredAtMs: Long): IO[Int] = IO.pure(0)

  /** 从 delegate 子台账只读实查 failed/interrupted 成员，缺失/不可读/无损耗一律返回 None。 */
  def readChainLoss(delegateSessionId: String): IO[Option[ChainLossSummary]] = IO.pure(None)

  /** Explicit continuation admits a new execution without replacing an undelivered result. */
  def resumeObserved(task: SubAgentTask): IO[Unit] =
    val closePrevious =
      if task.runId.nonEmpty &&
        !task.executionStatus.exists(Set("finished", "failed", "cancelled", "interrupted").contains)
      then
        completeRun(
          task.parentSessionId,
          task.taskId,
          task.runId.get,
          "interrupted",
          reason = Some("Superseded by an explicit continuation")
        ).flatMap(_.fold(reason => IO.raiseError(new IllegalStateException(reason)), _ => IO.unit))
      else IO.unit
    val preflight = findByTaskId(task.taskId).flatMap {
      case Some(current) if current.runId != task.runId =>
        IO.raiseError(new IllegalStateException("stale-run"))
      case Some(current) if current.notificationPending.contains(true) =>
        IO.raiseError(new IllegalStateException("notification-pending"))
      case _ => IO.unit
    }
    preflight *> closePrevious *> IO
      .blocking {
        nebflow.core.delegate.DelegateRegistry.find(task.taskId) match
          case Some(record) if record.roundId.exists(id => !task.runId.contains(id)) => record.roundId.get
          case Some(record) =>
            nebflow.core.delegate.DelegateRoundLedger
              .openNewRound(record)
              .fold(reason => throw new IllegalStateException(reason), _.roundId)
          case None => java.util.UUID.randomUUID().toString
      }
      .flatMap { runId =>
        beginRun(task, runId, task.rootSessionId.getOrElse(task.parentSessionId), task.executor.getOrElse(nebflow.core.executor.ExecutorRegistry.DefaultId))
          .flatMap(_.fold(reason => IO.raiseError(new IllegalStateException(reason)), _ => IO.unit))
      }

  end resumeObserved

  /** Administrative transitions use an observed row and never bypass execution fencing. */
  def transitionObserved(
    task: SubAgentTask,
    status: String,
    lastError: Option[String] = None
  ): IO[Unit] = task.runId match
    case None =>
      updateStatus(
        task.parentSessionId,
        task.taskId,
        status,
        lastError = lastError,
        completedAt = Option.when(Set("completed", "failed", "cancelled").contains(status))(System.currentTimeMillis())
      )
    case Some(run) =>
      val result = if Set("completed", "failed", "cancelled", "pending-recovery").contains(status) then
        val terminal = status match
          case "completed" => "finished"
          case "pending-recovery" => "interrupted"
          case other => other
        completeRun(
          task.parentSessionId,
          task.taskId,
          run,
          terminal,
          reason = lastError,
          incomplete = terminal == "interrupted"
        )
      else updateRun(task.parentSessionId, task.taskId, run, Some(status), diagnostic = lastError)
      result.flatMap(_.fold(reason => IO.raiseError(new IllegalStateException(reason)), _ => IO.unit))

  def findRunningTasks: IO[List[SubAgentTask]]
  def findByTaskId(taskId: String): IO[Option[SubAgentTask]]

  /**
   * boot 复活记账（监督链自动恢复批 2026-10-22；窄口补位 = 错误冻结批 2026-11-01）：
   * 行翻 running + 复活预算 +1 + 复活时刻 + 清旧错。`DelegateRevival` 的
   * `Deps.resources` 收窄为 [[AgentRuntimePort]] 后（Mail/面板唤醒腿需要 core 侧可
   * 构造），本成员必须上端口——语义与 `agent.SubAgentTaskStore.markRevived` 逐字一致
   * （后者原地 satisfies 本抽象）。默认实现 = 退化为 updateStatus（端口外实现零破坏，
   * 但预算记账缺席；生产实现恒为 store 本体）。
   */
  def markRevived(
    parentSessionId: String,
    taskId: String,
    revivalCount: Int,
    revivedAt: Long
  ): IO[Unit] =
    updateStatus(parentSessionId, taskId, "running", retryCount = Some(revivalCount))
end SubAgentTaskStorePort

// ── M3:AgentLibrary 窄视图 ─────────────────────────────────────────────────

// 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M3):窄视图,成员面=core 消费点实调用
// (唯 get;先例 DeviceIdentityView),只窄不宽,行为保持。
/**
 * `agent.AgentLibrary` 的窄视图:core 消费面(DelegateTool 经 ToolContext.agentLibrary
 * 解析内置 kernel def)只调用 `get(name)`。agent 的 `AgentLibrary` 原地 extends 本视图,
 * 既有构造点经子类型继续编译。
 */
trait AgentLibraryView:
  def get(name: String): IO[Option[AgentDef]]
end AgentLibraryView

// ── M2:注册器(先例 LlmRuntimePort/FriendRosterPort)──────────────────────────

// 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M2):注册器倒置,签名镜像现实现,行为保持。
/**
 * `agent.DelegateBudget.resume` 的窄投影(严格DAG第⑥步第三批A):core 消费面 =
 * AskUserQuestionTool.restoreRegistryAfterAnswer 的答复单点恢复信号(R11 第 4 层/
 * U1=C-a + U8=(ii))。agent 的 `DelegateBudget` 实现本 Face(注册点 = SharedResources
 * 构造行,生产 boot 与测试装配共用);pause/register/release 仍由 agent 侧直用,不入本面。
 *
 * 🔴 2026-10-09 作者裁定:wall-clock 预算已整体拆除——`resume` 现为结构性 no-op,
 * 本面仅为调用点兼容保留(拆除后 delegate 治理 = TaskStuckWatcher 无进展判据,见
 * DelegateBudget.scala 墓碑壳文档)。
 */
object DelegateBudgetPort:

  /** 注册器持有的答复恢复面(resume)。 */
  trait Face:
    def resume(sessionId: String): IO[Unit]
  end Face

  private val face = new AtomicReference[Option[Face]](None)

  def install(f: Face): Unit = face.set(Some(f))

  def clear(): Unit = face.set(None)

  // 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M2):未注册兜底 = IO.unit——与
  // DelegateBudget「未 register 会话的 resume 是无害 no-op」同型空语义。唯一 core
  // 调用点必经 ctx.sharedResources=Some(即 SharedResources 已构造 ⇒ 已注册),该
  // 分支只在「agent 整包未装配」的不可达窗口存在,不产生新的失败面。
  def resume(sessionId: String): IO[Unit] =
    face.get match
      case Some(f) => f.resume(sessionId)
      case None => IO.unit
end DelegateBudgetPort

// 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M2):注册器倒置,组合面签名镜像,行为保持。
/**
 * `agent.SendConfirm` 的窄投影(严格DAG第⑥步第三批A):core 消费面 =
 * FriendMessageTool 好友支/群支的 fiber-local 挂靶(locally(targetFor(ctx, label))(io)
 * 的合并镜像——AskTarget 是 agent 私有类型不入 core 签名,组合语义逐字等值)。
 * 注册点 = SharedResources 构造行。
 */
object SendConfirmPort:

  /** 注册器持有的挂靶面(locally+targetFor 合并镜像)。 */
  trait Face:
    def locally[A](ctx: ToolContext, recipientLabel: String)(io: IO[A]): IO[A]
  end Face

  private val face = new AtomicReference[Option[Face]](None)

  def install(f: Face): Unit = face.set(Some(f))

  def clear(): Unit = face.set(None)

  // 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M2):未注册兜底 = fail-cloud 显式异常
  // (对齐 FriendRosterPort;确认链**禁静默直发**——静默放行比失败更坏)。FriendMessageTool
  // 调用点生产必经 SharedResources 装配,该分支只在「agent 整包未装配」的不可达窗口存在。
  def locally[A](ctx: ToolContext, recipientLabel: String)(io: IO[A]): IO[A] =
    face.get match
      case Some(f) => f.locally(ctx, recipientLabel)(io)
      case None =>
        throw new IllegalStateException(
          "SendConfirmPort 未注册(SharedResources 构造行应注册 SendConfirm 挂靶面)— confirmation chain unavailable"
        )
end SendConfirmPort

/**
 * Phase 3: HandoffToBot delivery port (core -> gateway bridge).
 * Delivers structured tasks from Temp / Canvas Ask / Bot sessions into a target Bot's session.
 *
 * 转交通道统一（作者 2026-12-12 裁定）：本端口是**唯一**的交办投递面。此前的
 * 「文件问答 → 主会话」第二条原语（旧 `AskHandoff*` 端口 + ask 专属自由文本转交
 * 工具 + ask 专属回执帧）已随本裁定整体退役——ask 与 gitviz 的交办一律经本端口
 * 投递，回执帧统一为 `handoffReceipt`（工具侧 BotHandoff 单点发出）。
 */
object HandoffToBotPort:

  final case class Request(
    sourceSessionId: String,
    targetBotId: String,
    targetBotName: String,
    targetSessionId: String,
    taskTitle: String,
    taskDetail: String,
    contextRefs: List[io.circe.Json] = Nil
  ):
    def replyTo: String = sourceSessionId
  end Request

  trait Face:
    def deliver(req: Request): IO[Either[nebflow.core.tools.ToolError, String]]
  end Face

  private val face = new AtomicReference[Option[Face]](None)

  def install(f: Face): Unit = face.set(Some(f))

  def clear(): Unit = face.set(None)

  def deliver(req: Request): IO[Either[nebflow.core.tools.ToolError, String]] =
    face.get match
      case Some(f) => f.deliver(req)
      case None =>
        IO.pure(Left(nebflow.core.tools.ToolError("Bot handoff channel unavailable (HandoffToBotPort not installed).")))
end HandoffToBotPort

// 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M2):注册器倒置,签名镜像现实现,行为保持。
/**
 * `agent.AskUserAnswerBridge.ref` 的窄投影(严格DAG第⑥步第三批A):core 消费面 =
 * AskUserQuestionTool.askUserNonBlocking 的一次性回投桥构造(签名零 agent 符号:
 * ActorRef[AgentCommand]/AskItem/ToolContext 皆 actor/shared/core)。注册点 =
 * SharedResources 构造行。
 */
object AskUserAnswerPort:

  /** 注册器持有的桥构造面(ref)。 */
  trait Face:

    def ref(
      target: ActorRef[AgentCommand],
      items: List[AskItem],
      requestId: String,
      ctx: ToolContext
    ): ActorRef[List[String]]
  end Face

  private val face = new AtomicReference[Option[Face]](None)

  def install(f: Face): Unit = face.set(Some(f))

  def clear(): Unit = face.set(None)

  // 严格DAG第⑥步第三批A裁定(dwfq-5c7a31ea-1,M2):未注册兜底 = fail-cloud 显式异常
  // (对齐 FriendRosterPort;桥不可伪造,禁静默空引用)。调用点必经 ctx.agentActorRef=Some
  // 的 agent 会话(SharedResources 已构造 ⇒ 已注册),该分支只在不可达窗口存在。
  def ref(
    target: ActorRef[AgentCommand],
    items: List[AskItem],
    requestId: String,
    ctx: ToolContext
  ): ActorRef[List[String]] =
    face.get match
      case Some(f) => f.ref(target, items, requestId, ctx)
      case None =>
        throw new IllegalStateException(
          "AskUserAnswerPort 未注册(SharedResources 构造行应注册 AskUserAnswerBridge 面)— answer bridge unavailable"
        )
end AskUserAnswerPort
