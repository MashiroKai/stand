package nebflow.neblink.misc

import cats.effect.IO
import io.circe.syntax.*
import io.circe.{Json, JsonObject}
import nebflow.core.tools.RemoteExecCancelRegistry

/**
 * Handler for the read-only "BgStatus" action (graceful-restart-resume B4 · GRR-12).
 *
 * Host-side boot reattach probe: after the host engine restarts, it asks the peer
 * whether the remote-exec job with the given `jobId` is still live, so the host can
 * either re-attach the output leg (alive) or mark the row broken (peer ended).
 *
 * 与 [[BgCancelAction]] 同表分发（relay 腿 `NeblinkRelayTunnel.handleRelayRequestLive`
 * / P2P 腿 `NeblinkRoutes` `/neblink/remote-exec`）、同一已鉴权通道、零新权限口子。
 * **只读**：只查 `RemoteExecCancelRegistry.isLive(jobId)`（进程在册且可验证存活），
 * 绝不取消/杀进程、不改登记表——与 cancel 取走式语义正交。
 */
object BgStatusAction:

  def handle(params: JsonObject): IO[Either[String, Json]] =
    val jobId = params("jobId").flatMap(_.asString).getOrElse("")
    if jobId.trim.isEmpty then
      IO.pure(Left("BgStatus requires a non-empty 'jobId' parameter (host-issued bgJobId)"))
    else
      RemoteExecCancelRegistry.isLive(jobId).map { alive =>
        Right(
          Json.obj(
            "jobId" -> jobId.asJson,
            "alive" -> alive.asJson
          )
        )
      }
  end handle
end BgStatusAction
