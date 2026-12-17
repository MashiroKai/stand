package nebflow.core.livesession

import munit.FunSuite

final class LiveSessionRegistrySpec extends FunSuite:

  test("R1 & A5: owner isolation — unrelated owner cannot list, observe, or take over") {
    val reg = new LiveSessionRegistry()
    val id = reg.registerTarget(
      owner = "owner-a",
      taskSessionId = "sess-1",
      kind = LiveKind.Bu,
      deviceId = "local",
      targetKey = "b1:tab-1",
      agentName = Some("Spider"),
      title = "Test Page A",
      redactedUrl = Some("http://127.0.0.1/test")
    )

    assertEquals(reg.listForOwner("owner-a").map(_.identity), List(id))
    assertEquals(reg.listForOwner("owner-b"), Nil)
    assertEquals(
      reg.authorizeObserver("owner-b", LiveKind.Bu, "sess-1", "local", "b1:tab-1"),
      Left(TakeoverRejectReason.Unauthorized)
    )
    assertEquals(
      reg.requestTakeover(
        "owner-b",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id.generation,
        TakeoverOrigin.AskHost,
        "ask-1"
      ),
      Left(TakeoverRejectReason.Unauthorized)
    )
  }

  test("R2 & R7: generation bump on close/re-register prevents stale target follow") {
    val reg = new LiveSessionRegistry()
    val gen1 = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Cu,
      "local",
      "hwnd:1001",
      None,
      "Window A",
      pendingAskHostId = Some("ask-2")
    )
    reg.invalidateTarget(LiveKind.Cu, "sess-1", "local", "hwnd:1001")
    val gen2 = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Cu,
      "local",
      "hwnd:1001",
      None,
      "Window A (reused)",
      pendingAskHostId = Some("ask-2")
    )

    assert(gen2.generation > gen1.generation)
    assertEquals(
      reg.authorizeObserver("owner-a", LiveKind.Cu, "sess-1", "local", "hwnd:1001", Some(gen1.generation)),
      Left(TakeoverRejectReason.GenerationMismatch)
    )
    assertEquals(
      reg.requestTakeover(
        "owner-a",
        LiveKind.Cu,
        "sess-1",
        "local",
        "hwnd:1001",
        gen1.generation,
        TakeoverOrigin.AskHost,
        "ask-2"
      ),
      Left(TakeoverRejectReason.GenerationMismatch)
    )
  }

  test("R3: read-only observation does not pause agent and cannot send input") {
    val reg = new LiveSessionRegistry()
    val id = reg.registerTarget("owner-a", "sess-1", LiveKind.Bu, "local", "b1:tab-1", None, "Page A")

    assert(reg.authorizeObserver("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", Some(id.generation)).isRight)
    assert(reg.enterAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1").isRight)
    reg.exitAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1")

    assertEquals(
      reg.authorizeInput("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", id.generation, "no-lease"),
      Left(TakeoverRejectReason.Unauthorized)
    )
  }

  test("R4: takeover requires active AskHost request; unrequested or mismatched takeover is rejected") {
    val reg = new LiveSessionRegistry()
    val id1 = reg.registerTarget("owner-a", "sess-1", LiveKind.Bu, "local", "b1:tab-1", None, "Page A")
    // Without pendingAskHostId, takeover is rejected as Unauthorized and canTakeover is false
    assertEquals(reg.listForOwner("owner-a").head.canTakeover, false)
    assertEquals(
      reg.requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id1.generation,
        TakeoverOrigin.AskHost,
        "unrequested-1"
      ),
      Left(TakeoverRejectReason.Unauthorized)
    )

    // With pending AskHost request on the same target, matching AskHost ID succeeds
    val id2 = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Bu,
      "local",
      "b1:tab-1",
      None,
      "Page A",
      pendingAskHostId = Some("ask-99")
    )
    assertEquals(reg.listForOwner("owner-a").head.canTakeover, true)
    // Mismatched AskHost ID is rejected
    assertEquals(
      reg.requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id2.generation,
        TakeoverOrigin.AskHost,
        "ask-other"
      ),
      Left(TakeoverRejectReason.Unauthorized)
    )

    val grant2 = reg.requestTakeover(
      "owner-a",
      LiveKind.Bu,
      "sess-1",
      "local",
      "b1:tab-1",
      id2.generation,
      TakeoverOrigin.AskHost,
      "ask-99"
    )
    assert(grant2.isRight)
    assertEquals(grant2.toOption.get.origin, TakeoverOrigin.AskHost)
    assertEquals(grant2.toOption.get.requestId, "ask-99")
    assertEquals(grant2.toOption.get.boundExistingAskHost, true)
    assertEquals(
      reg.handback("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", grant2.toOption.get.leaseId, true, true),
      Right(HandbackOutcome.Resumed(TakeoverOrigin.AskHost, "ask-99"))
    )
  }

  test("R5 & A4: in-flight agent write blocks takeover; active lease blocks agent write and dual-client race") {
    val reg = new LiveSessionRegistry()
    val id = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Bu,
      "local",
      "b1:tab-1",
      None,
      "Page A",
      pendingAskHostId = Some("ask-5")
    )

    assert(reg.enterAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1").isRight)
    assertEquals(
      reg.requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id.generation,
        TakeoverOrigin.AskHost,
        "ask-5"
      ),
      Left(TakeoverRejectReason.InFlightAgentWrite)
    )
    reg.exitAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1")

    val grant = reg
      .requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id.generation,
        TakeoverOrigin.AskHost,
        "ask-5"
      )
      .toOption
      .get

    assert(reg.enterAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1").isLeft)
    assertEquals(
      reg.requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id.generation,
        TakeoverOrigin.AskHost,
        "ask-5"
      ),
      Left(TakeoverRejectReason.TargetBusy)
    )
    assert(
      reg.authorizeInput("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", id.generation, grant.leaseId).isRight
    )
  }

  test("R6: handback is idempotent, closes finished tasks without reviving, and pauses unrecoverable targets") {
    val reg = new LiveSessionRegistry()
    val id = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Bu,
      "local",
      "b1:tab-1",
      None,
      "Page A",
      pendingAskHostId = Some("ask-6")
    )
    val g1 = reg
      .requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        id.generation,
        TakeoverOrigin.AskHost,
        "ask-6"
      )
      .toOption
      .get

    // Unrecoverable target keeps Paused
    assert(
      reg
        .handback(
          "owner-a",
          LiveKind.Bu,
          "sess-1",
          "local",
          "b1:tab-1",
          g1.leaseId,
          targetRecoverable = false,
          taskAlive = true
        )
        .exists(_.isInstanceOf[HandbackOutcome.KeptPaused])
    )
    assert(reg.enterAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1").isLeft)

    // Finished task closes scene without reviving
    assertEquals(
      reg.handback(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        g1.leaseId,
        targetRecoverable = true,
        taskAlive = false
      ),
      Right(HandbackOutcome.ClosedFinishedTask(TakeoverOrigin.AskHost, "ask-6"))
    )
    // Idempotent repeat
    assertEquals(
      reg.handback(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        g1.leaseId,
        targetRecoverable = true,
        taskAlive = false
      ),
      Right(HandbackOutcome.AlreadySettled)
    )
  }

  test("R7 & R8: disconnect revokes input and pauses; reconnect restores; revokeAllTakeovers clears kind") {
    val reg = new LiveSessionRegistry()
    val bu = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Bu,
      "local",
      "b1:tab-1",
      None,
      "Page A",
      pendingAskHostId = Some("ask-bu")
    )
    val cu = reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Cu,
      "local",
      "hwnd:2",
      None,
      "Win B",
      pendingAskHostId = Some("ask-cu")
    )

    val gBu = reg
      .requestTakeover(
        "owner-a",
        LiveKind.Bu,
        "sess-1",
        "local",
        "b1:tab-1",
        bu.generation,
        TakeoverOrigin.AskHost,
        "ask-bu"
      )
      .toOption
      .get
    val gCu = reg
      .requestTakeover(
        "owner-a",
        LiveKind.Cu,
        "sess-1",
        "local",
        "hwnd:2",
        cu.generation,
        TakeoverOrigin.AskHost,
        "ask-cu"
      )
      .toOption
      .get

    reg.onDisconnect(LiveKind.Bu, "sess-1", "local", "b1:tab-1", lastFrameAvailable = true)
    assertEquals(
      reg.authorizeInput("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", bu.generation, gBu.leaseId),
      Left(TakeoverRejectReason.Disconnected)
    )
    assert(reg.enterAgentWrite(LiveKind.Bu, "sess-1", "local", "b1:tab-1").isLeft)
    assertEquals(
      reg.reconnectTakeover("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", bu.generation, gBu.leaseId),
      Right(())
    )
    assert(
      reg.authorizeInput("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", bu.generation, gBu.leaseId).isRight
    )

    // Rollback CU only
    assertEquals(reg.revokeAllTakeovers(Some(LiveKind.Cu)), 1)
    assertEquals(
      reg.authorizeInput("owner-a", LiveKind.Cu, "sess-1", "local", "hwnd:2", cu.generation, gCu.leaseId),
      Left(TakeoverRejectReason.Unauthorized)
    )
    assert(
      reg.authorizeInput("owner-a", LiveKind.Bu, "sess-1", "local", "b1:tab-1", bu.generation, gBu.leaseId).isRight
    )
    assert(reg.recentAuditEvents().nonEmpty)
  }

  test(
    "CU M2: only observe (canTakeover=false), auditInputRejected records sanitized event, invalidate bumps generation"
  ) {
    val reg = new LiveSessionRegistry()
    val cu1 = reg.registerTarget(
      owner = "owner-a",
      taskSessionId = "sess-cu",
      kind = LiveKind.Cu,
      deviceId = "local",
      targetKey = "hwnd:100:pid:200:start:300",
      agentName = Some("WinAgent"),
      title = "Window A",
      canObserve = true,
      canTakeover = false
    )
    val summary = reg
      .authorizeObserver("owner-a", LiveKind.Cu, "sess-cu", "local", "hwnd:100:pid:200:start:300", Some(cu1.generation))
      .toOption
      .get
    assertEquals(summary.canObserve, true)
    assertEquals(summary.canTakeover, false)
    assertEquals(
      reg.authorizeObserver(
        "owner-b",
        LiveKind.Cu,
        "sess-cu",
        "local",
        "hwnd:100:pid:200:start:300",
        Some(cu1.generation)
      ),
      Left(TakeoverRejectReason.Unauthorized)
    )
    assertEquals(
      reg.authorizeInput(
        "owner-a",
        LiveKind.Cu,
        "sess-cu",
        "local",
        "hwnd:100:pid:200:start:300",
        cu1.generation,
        "fake-lease"
      ),
      Left(TakeoverRejectReason.Unauthorized)
    )

    reg.auditInputRejected(LiveKind.Cu, "sess-cu", "local", "hwnd:100:pid:200:start:300")
    val rejectedEv = reg.recentAuditEvents().find(_.action == "input_rejected")
    assert(rejectedEv.isDefined)
    assertEquals(rejectedEv.get.reasonCode, Some("READONLY_OBSERVER"))

    reg.invalidateTarget(LiveKind.Cu, "sess-cu", "local", "hwnd:100:pid:200:start:300", "TARGET_GONE")
    assertEquals(
      reg.authorizeObserver(
        "owner-a",
        LiveKind.Cu,
        "sess-cu",
        "local",
        "hwnd:100:pid:200:start:300",
        Some(cu1.generation)
      ),
      Left(TakeoverRejectReason.TargetGone)
    )
    val cu2 = reg.registerTarget(
      "owner-a",
      "sess-cu",
      LiveKind.Cu,
      "local",
      "hwnd:100:pid:200:start:300",
      None,
      "Window A",
      canTakeover = false
    )
    assert(cu2.generation > cu1.generation)
    assertEquals(
      reg.authorizeObserver(
        "owner-a",
        LiveKind.Cu,
        "sess-cu",
        "local",
        "hwnd:100:pid:200:start:300",
        Some(cu1.generation)
      ),
      Left(TakeoverRejectReason.GenerationMismatch)
    )
  }

  test("#5102 liveView: 轮询登记不刷活跃钟；touchActive 出现、TTL 到期消失、invalidate 立即清空") {
    var clock = 1_000_000L
    val reg = new LiveSessionRegistry(now = () => clock)
    reg.registerTarget(
      owner = "owner-a",
      taskSessionId = "sess-1",
      kind = LiveKind.Cu,
      deviceId = "local",
      targetKey = "hwnd:1:pid:2:start:3",
      agentName = Some("Bot"),
      title = "Notepad",
      canObserve = true,
      canTakeover = false,
      touchActive = false
    )
    val idle = reg.liveViewForOwner("owner-a", Some(Set("sess-1")))
    assert(!idle.visible)
    assertEquals(idle.count, 0)
    assertEquals(idle.targets.map(t => (t.active, t.viewable)), List((false, true)))

    assert(reg.touchActive(LiveKind.Cu, "sess-1", "local", "hwnd:1:pid:2:start:3"))
    val active = reg.liveViewForOwner("owner-a", Some(Set("sess-1")))
    assert(active.visible)
    assertEquals(active.count, 1)
    assertEquals(active.kinds, List("cu"))
    assertEquals(active.targets.head.label, "Notepad")

    // CU TTL 90s：到期后降 active=false，按钮自然回落 S0。
    clock += 90_000L
    assert(reg.liveViewForOwner("owner-a").visible)
    clock += 1L
    assert(!reg.liveViewForOwner("owner-a").visible)

    // 再次 touch ⇒ 恢复；invalidateTarget ⇒ 投影不再返回该目标（无残留）。
    assert(reg.touchActive(LiveKind.Cu, "sess-1", "local", "hwnd:1:pid:2:start:3"))
    assert(reg.liveViewForOwner("owner-a").visible)
    reg.invalidateTarget(LiveKind.Cu, "sess-1", "local", "hwnd:1:pid:2:start:3", "TARGET_GONE")
    val gone = reg.liveViewForOwner("owner-a")
    assert(!gone.visible)
    assertEquals(gone.targets, Nil)
  }

  test("#5102 BU: 浏览器页签聚合去重 + 在途接管请求算活跃 + 关闭路径按 targetKey/前缀失效") {
    val reg = new LiveSessionRegistry(now = () => 2_000_000L)
    val pageA = "b1:tab-a"
    val pageB = "b1:tab-b"
    for (k <- List(pageA, pageB)) {
      reg.registerTarget(
        "owner-a",
        "sess-1",
        LiveKind.Bu,
        "local",
        k,
        Some("Agent"),
        s"Page $k",
        canObserve = true,
        canTakeover = false,
        touchActive = false
      )
    }
    // 浏览器动词开始：按前缀刷新该浏览器会话的所有页签（一次调用命中 2 槽，不新增条目）
    assertEquals(reg.touchByPrefix(LiveKind.Bu, "sess-1", "local", "b1:"), 2)
    val view = reg.liveViewForOwner("owner-a", Some(Set("sess-1")))
    assertEquals(view.count, 2)
    assertEquals(view.kinds, List("bu"))
    assertEquals(view.targets.map(_.session).distinct, List(Some("b1")))
    assertEquals(view.targets.map(_.tabId).toSet, Set[Option[String]](Some("tab-a"), Some("tab-b")))

    // 同一目标再次刷新：原地命中同槽，条目数不变（聚合不新增入口）
    assertEquals(reg.touchByPrefix(LiveKind.Bu, "sess-1", "local", "b1:"), 2)
    assertEquals(reg.liveViewForOwner("owner-a").count, 2)

    // 按页签失效（browser_tabs_close / closeCanvasTab）：只少一条，另一条保留
    reg.invalidateByTargetKey(LiveKind.Bu, pageA, "TAB_CLOSED")
    val afterOne = reg.liveViewForOwner("owner-a")
    assertEquals(afterOne.count, 1)
    assertEquals(afterOne.targets.map(_.targetKey), List(pageB))

    // 浏览器关闭按前缀失效：全部清空（A11 无残留）
    reg.invalidateByTargetPrefix(LiveKind.Bu, "b1:", "BROWSER_CLOSED")
    val empty = reg.liveViewForOwner("owner-a")
    assert(!empty.visible)
    assertEquals(empty.targets, Nil)

    // 在途接管请求在场 ⇒ 即使未 touch 也判 active
    reg.registerTarget(
      "owner-a",
      "sess-1",
      LiveKind.Bu,
      "local",
      pageB,
      Some("Agent"),
      "Page B",
      pendingAskHostId = Some("ask-1"),
      canObserve = true,
      canTakeover = true,
      touchActive = false
    )
    assert(reg.liveViewForOwner("owner-a", Some(Set("sess-1"))).visible)

    // 会话终态批量失效
    assertEquals(reg.invalidateForTaskSession("sess-1", "SESSION_ENDED"), 1)
    assert(!reg.liveViewForOwner("owner-a").visible)
  }
