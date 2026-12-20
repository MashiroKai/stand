package nebflow.gateway

import cats.effect.IO
import nebflow.core.secrets.SecretsHealth
import nebflow.shared.NebflowLogger

import scala.concurrent.duration.*

/**
 * boot 补配腿（台账 #5492，2026-12-20）。
 *
 * boot 自检发现配置密钥引用悬空时：等账号云同步传输就绪（有界 60s × 2s 步进——
 * boot 早期 relay client 尚未接线，`setRelayClient` 在 neblink 装配点才调），
 * 就绪即触发一次 [[AccountCloudSyncService.syncNow]]（云端拉回缺失密钥的既有
 * 合并腿，本件不新增任何写路径），完成后复核并记录补回结果；传输一直不可用
 * ⇒ 一条 INFO 交棒给「登录同步腿 + 周期巡检」兜底，不重试轰炸。
 *
 * 纪律：日志零值（只报个数与引用名，与 SecretsHealth 同一条凭据红线）；
 * fiber 挂 cats-effect 调度器（`.start.void` 由 GatewayMain 触发），不新起常驻线程。
 */
private[gateway] object SecretsSyncRepair:

  private val logger = NebflowLogger.forName("stand.secrets-health")

  private val WaitStep: FiniteDuration = 2.seconds
  private val WaitSteps: Int = 30 // 2s × 30 = 60s 有界等待

  /**
   * boot 补配腿（fire-and-forget；调用方 `.start.void`）。
   * `waitSteps`/`waitStep` 仅 spec 收紧等待窗用（生产默认 2s×30=60s 不变）。
   */
  def launch(
    root: os.Path,
    svc: () => AccountCloudSyncService,
    waitSteps: Int = WaitSteps,
    waitStep: FiniteDuration = WaitStep
  ): IO[Unit] =
    def waitTransport(n: Int): IO[Boolean] =
      if n <= 0 then IO.pure(false)
      else
        svc()
          .status()
          .flatMap { s =>
            if s.connected then IO.pure(true) else IO.sleep(waitStep) *> waitTransport(n - 1)
          }
          .handleError(_ => false)
    for
      _ <- IO.unit
      // boot 自检可能尚未跑（腿序无关紧要）：补配前先看快照，无快照就现查。
      snap0 <- SecretsHealth.currentSnapshot match
        case Some(s) => IO.pure(s)
        case None => IO.blocking(SecretsHealth.check(root))
      _ <-
        if snap0.missingCount == 0 then IO.unit
        else
          waitTransport(waitSteps).flatMap {
            case false =>
              logger.info(
                s"[secrets-health] boot 补配跳过：60s 内账号云同步传输未就绪（缺失 ${snap0.missingCount} 个引用）" +
                  "——登录后由登录同步腿拉回，或控制台横幅手动补配"
              )
            case true =>
              logger.warn(
                s"[secrets-health] boot 补配开始：${snap0.missingCount} 个配置密钥缺失（${snap0.missingRefs.mkString(", ")}），触发一次账号云同步…"
              ) *>
                svc().syncNow().attempt.flatMap {
                  case Left(err) =>
                    logger.warn(s"[secrets-health] boot 补配失败：账号云同步未完成（$err）——可稍后在控制台横幅手动补配")
                  case Right(_) =>
                    IO.blocking(SecretsHealth.check(root)).flatMap { after =>
                      val restored = snap0.missingCount - after.missingCount
                      if after.missingCount == 0 then
                        logger.info(
                          s"[secrets-health] boot 补配完成：${restored} 个缺失引用已全部补回（共 ${after.refs.length} 个引用）"
                        )
                      else if restored > 0 then
                        logger.warn(
                          s"[secrets-health] boot 补配部分完成：补回 ${restored} 个，仍缺 ${after.missingCount} 个" +
                            s"（${after.missingRefs.mkString(", ")}）——云端没有对应条目，请在控制台横幅查看详情"
                        )
                      else
                        logger.warn(
                          s"[secrets-health] boot 补配未补回任何引用（仍缺 ${after.missingCount} 个）——" +
                            "云端没有对应条目，请从持有密钥的设备同步或在设置中重新填写"
                        )
                    }
                }
          }
    yield ()
