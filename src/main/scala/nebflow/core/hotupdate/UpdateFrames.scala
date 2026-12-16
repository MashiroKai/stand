package nebflow.core.hotupdate

import io.circe.Json
import io.circe.syntax.*

/**
 * 统一进度帧的**唯一构造点**（B1 抽取，行为逐字节不变）。
 *
 * 为什么必须有这一处：B1 起「下载/校验/待确认」这段进度由 [[UpdateCoordinator]] 发，
 * 「安装/重启/恢复」这段仍由 [[UpdateOrchestrator]] 发——两边必须是**同一种帧**，否则
 * 三端（控制台 / 命令行 / 官网）要按来源分两套解析。抽取方式 = 把编排器里那份私有
 * 构造原样搬到这里，编排器改为转调；字段名、字段顺序、null 语义一律不动。
 *
 * 🔴 字段名冻结（官网/控制台/link-server 三方同时消费）：
 *   `type phase messageKey state reason detail source channel beta idempotencyKey
 *    currentVersion latestVersion progress step stepIndex totalSteps downloadedBytes
 *    totalBytes percent speedBps startedAt stepStartedAt elapsedMs failedStep error`
 *
 * B1 新增的 additive 字段（缺失即省略/为 null，老消费者零感知）：
 *   `readyVersion readyAt readyLater` —— 待装区里那份包的身份与「用户选了稍后」标记。
 */
object UpdateFrames:

  /** 帧身份（编排器与协调器各自持有一份，字段全部来自各自的运行上下文）。 */
  final case class Context(
    source: UpdateSource,
    idempotencyKey: String,
    channel: UpdateChannel,
    startedAt: Long
  )

  /** 待装区快照（READY 状态在场时才有；缺失 ⇒ 三个字段为 null）。 */
  final case class ReadyInfo(version: String, downloadedAt: Long, later: Boolean)

  def frame(
    ctx: Context,
    phase: UpdatePhase,
    detail: String,
    latest: Option[String],
    currentVersion: String,
    progress: Option[Double],
    reason: Option[UpdateReason],
    sub: UpdateProgressDetail,
    stepStartMs: Long,
    nowMs: Long,
    ready: Option[ReadyInfo] = None
  ): Json =
    Json.obj(
      "type" -> "updateProgress".asJson,
      "phase" -> phase.wire.asJson,
      "messageKey" -> phase.messageKey.asJson,
      "state" -> phase.stateToken.asJson,
      // 原因字段（契约对齐点 ②：失败相位以原因承载，字面 = UpdateReason 冻结枚举；
      // 非失败相位为 null——不预设拼写、不用相位字段拼文案）
      "reason" -> reason.map(_.wire).asJson,
      "detail" -> detail.asJson,
      "source" -> ctx.source.wire.asJson,
      "channel" -> ctx.channel.wire.asJson,
      "beta" -> (ctx.channel == UpdateChannel.Beta).asJson,
      "idempotencyKey" -> ctx.idempotencyKey.asJson,
      "currentVersion" -> currentVersion.asJson,
      "latestVersion" -> latest.asJson,
      "progress" -> progress.asJson,
      "step" -> sub.step.wire.asJson,
      "stepIndex" -> sub.stepIndex.asJson,
      "totalSteps" -> sub.totalSteps.asJson,
      "downloadedBytes" -> sub.downloadedBytes.asJson,
      "totalBytes" -> sub.totalBytes.asJson,
      "percent" -> sub.percent.asJson,
      "speedBps" -> sub.speedBps.asJson,
      "startedAt" -> ctx.startedAt.asJson,
      "stepStartedAt" -> stepStartMs.asJson,
      "elapsedMs" -> math.max(0L, nowMs - ctx.startedAt).asJson,
      "failedStep" -> sub.failedStep.map(_.wire).asJson,
      "error" -> sub.error.asJson,
      // additive（B1）：待装区身份；无 READY 时三键均为 null（不省略，便于消费端统一取键）
      "readyVersion" -> ready.map(_.version).asJson,
      "readyAt" -> ready.map(_.downloadedAt).asJson,
      "readyLater" -> ready.map(_.later).asJson
    )

end UpdateFrames
