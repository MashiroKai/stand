package nebflow.cli

import munit.FunSuite

/**
 * CLI `stand update --device <name>` 触发报（更新包 OSS 直拉 + 两段式，2026-12-18）：
 * 默认 action=prepare（只让设备读官网清单 → 从 OSS HTTPS 下载 → 校 sha256/sizeBytes
 * → 落待装区，不自动应用/重启）；`--apply` 才是显式第二步 action=confirm。
 */
class UpdateDeviceTriggerSpec extends FunSuite:

  test("默认 action=prepare，带 beta 通道标识 + clientRequestId") {
    val prep = UpdateCommand.UpdateRun.remoteUpdatePayload("DEV-A", beta = true, apply = false, "cid")
    assertEquals(prep.hcursor.downField("device").as[String].toOption, Some("DEV-A"))
    assertEquals(prep.hcursor.downField("channel").as[String].toOption, Some("beta"))
    assertEquals(prep.hcursor.downField("beta").as[Boolean].toOption, Some(true))
    assertEquals(prep.hcursor.downField("action").as[String].toOption, Some("prepare"))
    assertEquals(prep.hcursor.downField("clientRequestId").as[String].toOption, Some("cid"))
  }

  test("--apply 才是 action=confirm；stable 通道标识正确") {
    val apply = UpdateCommand.UpdateRun.remoteUpdatePayload("DEV-A", beta = false, apply = true, "cid")
    assertEquals(apply.hcursor.downField("channel").as[String].toOption, Some("stable"))
    assertEquals(apply.hcursor.downField("beta").as[Boolean].toOption, Some(false))
    assertEquals(apply.hcursor.downField("action").as[String].toOption, Some("confirm"))
  }

  test("UpdateRun.params 暴露 --device 与 --apply（--apply 为旗标）") {
    val names = UpdateCommand.UpdateRun.params.map(_.name)
    assert(names.contains("device"), s"params=$names")
    assert(names.contains("apply"), s"params=$names")
    val applyParam = UpdateCommand.UpdateRun.params.find(_.name == "apply").get
    assertEquals(applyParam.isFlag, true)
  }
