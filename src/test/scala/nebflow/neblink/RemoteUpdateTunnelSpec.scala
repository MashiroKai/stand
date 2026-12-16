package nebflow.neblink

import cats.effect.{IO, Ref}
import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.syntax.*
import munit.FunSuite
import nebflow.core.hotrestart.RestartMode
import nebflow.core.hotupdate.*
import nebflow.neblink.relay.{NeblinkRelayTunnel, RelayWsListener}

import java.util.UUID

class RemoteUpdateTunnelSpec extends FunSuite:

  test("NeblinkRelayTunnel.remoteUpdateStatusFrame: 封装完整状态回执帧供中继/官网消费") {
    val framesRef = Ref.unsafe[IO, List[Json]](Nil)
    val orch = new UpdateOrchestrator(
      hotRestart = None,
      broadcast = _ => IO.unit,
      currentVersion = () => "2026.12.1",
      latestVersion = () => IO.pure(Some("2026.12.2")),
      install = _ => IO.pure(Right("ok"))
    )
    val req = UpdateRequest(
      source = UpdateSource.Website,
      confirm = true,
      channel = UpdateChannel.Stable,
      mode = RestartMode.RejectIfBusy,
      idempotencyKey = Some(s"site-${UUID.randomUUID()}")
    )
    val program = for
      adm <- orch.request(
        req,
        onProgress = f => framesRef.update(_ :+ NeblinkRelayTunnel.remoteUpdateStatusFrame("req-website-01", f))
      )
      _ <- waitUntilSettled(orch)
      receipts <- framesRef.get
    yield (adm, receipts)

    val (adm, receipts) = program.unsafeRunSync()
    assert(adm.isInstanceOf[UpdateAdmission.Accepted])
    assert(receipts.nonEmpty)
    assert(receipts.forall(_.hcursor.downField("type").as[String].toOption.contains("remote_update_status")))
    assert(receipts.forall(_.hcursor.downField("requestId").as[String].toOption.contains("req-website-01")))
    assert(receipts.forall(_.hcursor.downField("source").as[String].toOption.contains("website")))
    val last = receipts.last.hcursor
    // 契约 §B.2：出中继的相位是契约十值（aborted → failed），不再是引擎内部 wire
    assertEquals(last.downField("phase").as[String].toOption, Some("failed"))
    assertEquals(last.downField("state").as[String].toOption, Some("failed"))
    assertEquals(last.downField("reason").as[String].toOption, Some("freeze-busy"))
    assertEquals(last.downField("currentVersion").as[String].toOption, Some("2026.12.1"))
    assertEquals(last.downField("latestVersion").as[String].toOption, Some("2026.12.2"))
  }

  /**
   * #4841 钉住用例：**发往中继的相位值必须全部落在契约 §B.2 十字表内**
   * （逐字小写，区分大小写；表外值 link-server WARN + 丢弃 ⇒ 相位恒 NULL 的旧缺陷）。
   */
  test("remote_update_status: 每个引擎相位的出中继值都在契约 §B.2 十值表内") {
    val contract = Set(
      "idle",
      "check",
      "prepare",
      "freeze",
      "update",
      "restart",
      "recover",
      "done",
      "failed",
      "rolledback"
    )
    // 逐个引擎相位：映射必须存在且落在契约表内（新增相位忘了进表 ⇒ 这里红）
    UpdatePhase.values.foreach { phase =>
      NeblinkRelayTunnel.contractPhaseOf(phase.wire) match
        case Some(mapped) =>
          assert(
            contract.contains(mapped),
            s"engine phase ${phase.wire} mapped to '$mapped' which is outside the frozen §B.2 wordlist"
          )
        case None =>
          fail(s"engine phase ${phase.wire} has no §B.2 mapping — link-server would drop it (phase stays NULL)")
    }
    // 端到端：帧里的 phase 也必须是契约字面
    UpdatePhase.values.foreach { phase =>
      val frame = Json.obj("phase" -> phase.wire.asJson, "state" -> phase.stateToken.asJson)
      val out = NeblinkRelayTunnel.remoteUpdateStatusFrame("req-pin", frame)
      val wire = out.hcursor.downField("phase").as[String].toOption
      assert(wire.exists(contract.contains), s"frame phase for ${phase.wire} was $wire")
    }
    // 表外/缺失 ⇒ null（不发明值）
    assertEquals(NeblinkRelayTunnel.contractPhaseOf("updating-v2"), None)
    assertEquals(
      NeblinkRelayTunnel
        .remoteUpdateStatusFrame("req-pin", Json.obj())
        .hcursor
        .downField("phase")
        .as[String]
        .toOption,
      None
    )
  }

  test("RelayWsListener.BenignUnknownFrameTypes 包含 remote_update_status（回授降噪）") {
    assert(RelayWsListener.BenignUnknownFrameTypes.contains("remote_update_status"))
  }

  // 预算 3 s（原 50×20ms=1 s）：满载跑整套时编排器的 freeze→abort 收口实测 ~1.5 s，
  // 1 s 预算会偶发 "orchestrator did not settle"（B1 合并后整套门禁实测一次）。
  // 断言的是「最终收敛」，不是延迟 ⇒ 放宽预算不改语义。
  private def waitUntilSettled(orch: UpdateOrchestrator, attempts: Int = 150): IO[Unit] =
    orch.status.flatMap {
      case Some(active) if active.phase == UpdatePhase.Aborted || active.phase == UpdatePhase.Completed => IO.unit
      case None => IO.unit
      case _ if attempts <= 0 => IO.raiseError(new AssertionError("orchestrator did not settle"))
      case _ => IO.sleep(scala.concurrent.duration.DurationInt(20).millis) *> waitUntilSettled(orch, attempts - 1)
    }
