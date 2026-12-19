package nebflow.neblink

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.neblink.identity.DeviceIdentityConflict as DIC
import nebflow.shared.PathUtil

/**
 * 同机多实例「同一 NebLink 设备身份」冲突判据矩阵（台账 #5401 ①②，2026-12-19 批）。
 *
 * 现场事故（relay 风暴 ~50 分钟）：`--home <copy-of-prod>` 复制了生产 `device.json` +
 * `neblink/device.json` ⇒ 两个进程共用同一 deviceId `5c5118fd…` ⇒ 中继单设备单活互踢
 * （403 → 重登 → 连上 ~3s → 1006）。
 *
 * 判据矩阵（每条一行 test）：
 *   D1  默认根永不阻塞（自身 id 在默认根身份文件 + 活着的外来声明也不拒）
 *   D2  V7EUCHT 租户形态（独立 home、独立 deviceId、无生产凭据）⇒ 放行
 *   D3  非默认根复制生产身份（默认根进程未运行，静态比对）⇒ CopiedProductionIdentity
 *   D3b 复制 id 只出现在 `<默认根>/neblink/device.json` ⇒ 同样判定
 *   D4  同 deviceId 的另一活实例（盘上声明 pid 存活、home 不同）⇒ DuplicateLiveDevice
 *   D4b 纯函数多声明：取 startedAtMs 最早的持有者
 *   D5  陈旧声明（pid 已死）⇒ 放行
 *   D6  同 home successor（热重启，pid 不同）⇒ 放行
 *   D7  两个不同租户 id ⇒ 放行
 *   D8  账号档 `acct|<sub>` 形态不误伤（且声明文件名 sanitize 安全）
 *   D9  声明发布 best-effort：成功可读；目录不可写 ⇒ false + 不抛（静态判据降级）
 *   D10 deviceIdsAt 读两种 device.json 且容忍坏件
 *   D11 接入面读数（测试缝覆盖默认根）：check / refusalJson / 冲突态不发布声明
 */
class DeviceIdentityConflictSpec extends FunSuite:

  private def withRoot[A](root: os.Path)(f: => A): A =
    val saved = PathUtil.dataRoot
    PathUtil.setDataRoot(root)
    try f
    finally PathUtil.setDataRoot(saved)

  private def withDefaultRoot[A](root: os.Path)(f: => A): A =
    val saved = DIC.defaultRootOverrideForTests
    DIC.defaultRootOverrideForTests = Some(root)
    try f
    finally DIC.defaultRootOverrideForTests = saved

  private def flatDeviceJson(id: String): String =
    s"""{"deviceId":"$id","deviceName":"nb-host","platform":"windows","deviceSecret":"not-a-real-secret"}"""

  private def regsDeviceJson(slotToId: (String, String)*): String =
    val entries = slotToId
      .map { case (slot, id) =>
        s"""    "$slot": {"deviceId":"$id","deviceName":"nb-$slot","platform":"windows","deviceSecret":"not-a-real-secret"}"""
      }
      .mkString(",\n")
    s"""{"registrations":{\n$entries\n},"activeSlot":"${slotToId.headOption.map(_._1).getOrElse("default")}"}"""

  private def claimJson(id: String, home: String, pid: Long, startedAtMs: Long): String =
    s"""{"deviceId":"$id","home":"$home","pid":$pid,"startedAtMs":$startedAtMs}"""

  private def writeDefaultRootIdentity(root: os.Path, hostId: String): Unit =
    os.write.over(root / "device.json", regsDeviceJson("default" -> hostId), createFolders = true)

  private def writeNeblinkDeviceId(root: os.Path, id: String): Unit =
    os.write.over(root / "neblink" / "device.json", s"""{"deviceId":"$id"}""", createFolders = true)

  private def inputs(
    currentHome: os.Path,
    defaultRoot: os.Path,
    deviceId: String,
    selfPid: Long = 9000L,
    pidAlive: Long => Boolean = _ => true
  ): DIC.Inputs =
    DIC.Inputs(
      currentHome = currentHome.toString,
      defaultRoot = defaultRoot.toString,
      deviceId = deviceId,
      defaultRootDeviceIds = DIC.deviceIdsAt(defaultRoot),
      claims = DIC.readClaims(defaultRoot),
      selfPid = selfPid,
      pidAlive = pidAlive
    )

  private def claimOf(deviceId: String, home: os.Path, pid: Long, startedAtMs: Long): DIC.Claim =
    DIC.Claim(deviceId, DIC.normalizePath(home.toString), pid, startedAtMs)

  // ── D1 默认根永不阻塞 ────────────────────────────────────────────────────────

  test("D1 默认根永不阻塞：自身 id 在默认根身份文件 + 活着的外来声明也放行") {
    val root = os.temp.dir(prefix = "nb-dic-d1-")
    try
      writeDefaultRootIdentity(root, "5c5118fd-prod")
      writeNeblinkDeviceId(root, "5c5118fd-prod")
      // 即便盘上有一条同 id、外 home、pid 存活的声明（例如被别的实例污染过）
      assert(
        DIC.publishClaimBestEffort("5c5118fd-prod", root / "somewhere-else", root, pid = 4242L, nowMs = 1000L)
      )
      val same = DIC.refusal(inputs(root, root, "5c5118fd-prod"))
      assertEquals(same, None, "当前根 == 默认根 ⇒ 任何情况都不得阻塞（生产 :6138 永不被阻塞）")
      // 尾斜杠 / 反斜杠形态同一根
      val alias = DIC.Inputs(
        currentHome = root.toString.replace('\\', '/') + "/",
        defaultRoot = root.toString,
        deviceId = "5c5118fd-prod",
        defaultRootDeviceIds = DIC.deviceIdsAt(root),
        claims = DIC.readClaims(root),
        selfPid = 9000L,
        pidAlive = _ => true
      )
      assertEquals(DIC.refusal(alias), None, "同一根的不同书写形态仍是默认根")
    finally os.remove.all(root)
  }

  test("D1b 默认根永不抢占：默认根不发布冲突声明也不被声明覆盖") {
    val root = os.temp.dir(prefix = "nb-dic-d1b-")
    try
      withRoot(root) {
        withDefaultRoot(root) {
          writeDefaultRootIdentity(root, "5c5118fd-prod")
          assertEquals(DIC.currentRefusal("5c5118fd-prod"), None)
          assertEquals(DIC.refusalJson("5c5118fd-prod").isNull, true, "默认根状态面恒 null")
          assert(DIC.publishCurrentClaim("5c5118fd-prod"), "默认根发布声明 best-effort 成功")
          val claims = DIC.readClaims(root)
          assertEquals(claims.map(_.deviceId), List("5c5118fd-prod"))
        }
      }
    finally os.remove.all(root)
  }

  // ── D2 V7EUCHT 租户形态放行 ──────────────────────────────────────────────────

  test("D2 V7EUCHT 租户（独立 home、独立 deviceId、无生产凭据）⇒ 放行") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d2-root-")
    try
      // 生产/主机身份 id（form 5c5118fd；这里用同形假 id）
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      writeNeblinkDeviceId(defaultRoot, "c8cb88f3-host")
      // 默认根进程活着并已发布声明
      assert(
        DIC.publishClaimBestEffort("c8cb88f3-host", defaultRoot, defaultRoot, pid = 7777L, nowMs = 1000L)
      )
      // 租户：独立 home（在默认根子目录下的 stand-mt/v7eucht，与默认根不同路径）、独立 deviceId
      val tenantHome = defaultRoot / "stand-mt" / "v7eucht"
      os.makeDir.all(tenantHome / "logs")
      os.write.over(tenantHome / "device.json", flatDeviceJson("56285cdb-iso-tenant-v7"), createFolders = true)
      val conflict = DIC.refusal(inputs(tenantHome, defaultRoot, "56285cdb-iso-tenant-v7"))
      assertEquals(conflict, None, "V7EUCHT 租户不是复制身份也不是重复活实例 ⇒ 必须放行")
    finally os.remove.all(defaultRoot)
  }

  // ── D3 复制来的生产身份 ───────────────────────────────────────────────────────

  test("D3 非默认根复制生产身份（默认根进程未运行，静态比对）⇒ CopiedProductionIdentity") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d3-root-")
    val copyHome = os.temp.dir(prefix = "nb-dic-d3-copy-")
    try
      writeDefaultRootIdentity(defaultRoot, "5c5118fd-prod")
      os.write.over(copyHome / "device.json", flatDeviceJson("5c5118fd-prod"), createFolders = true)
      val got = DIC.refusal(inputs(copyHome, defaultRoot, "5c5118fd-prod"))
      assertEquals(got.map(_.kind), Some(DIC.Kind.CopiedProductionIdentity))
      assertEquals(got.map(_.deviceId), Some("5c5118fd-prod"))
      assertEquals(got.map(_.holderHome), Some(DIC.normalizePath(defaultRoot.toString)))
      assertEquals(got.map(_.holderPid), Some(None))
      // 即便默认根进程不在、盘上没有任何声明，静态判据照样拒绝
      assertEquals(DIC.readClaims(defaultRoot), Nil)
    finally
      os.remove.all(defaultRoot)
      os.remove.all(copyHome)
  }

  test("D3b 复制 id 只出现在 <默认根>/neblink/device.json ⇒ 同样判定") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d3b-root-")
    val copyHome = os.temp.dir(prefix = "nb-dic-d3b-copy-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      writeNeblinkDeviceId(defaultRoot, "5c5118fd-prod")
      val got = DIC.refusal(inputs(copyHome, defaultRoot, "5c5118fd-prod"))
      assertEquals(got.map(_.kind), Some(DIC.Kind.CopiedProductionIdentity))
    finally
      os.remove.all(defaultRoot)
      os.remove.all(copyHome)
  }

  // ── D4 同 deviceId 的另一活实例 ───────────────────────────────────────────────

  test("D4 同 deviceId 的另一活实例（盘上声明 pid 存活、home 不同）⇒ DuplicateLiveDevice") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d4-root-")
    val holderHome = os.temp.dir(prefix = "nb-dic-d4-holder-")
    val joinerHome = os.temp.dir(prefix = "nb-dic-d4-joiner-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      // 先起的租户 A 持有 id 并发布声明
      assert(DIC.publishClaimBestEffort("tenant-shared-id", holderHome, defaultRoot, pid = 4242L, nowMs = 1000L))
      // 后起的租户 B 用同一 id，pid 4242 存活 ⇒ 拒
      val got = DIC.refusal(inputs(joinerHome, defaultRoot, "tenant-shared-id", selfPid = 9000L, pidAlive = _ == 4242L))
      assertEquals(got.map(_.kind), Some(DIC.Kind.DuplicateLiveDevice))
      assertEquals(got.map(_.holderPid), Some(Some(4242L)))
      assertEquals(got.map(_.holderHome), Some(DIC.normalizePath(holderHome.toString)))
    finally
      os.remove.all(defaultRoot)
      os.remove.all(holderHome)
      os.remove.all(joinerHome)
  }

  test("D4b 纯函数多声明：取 startedAtMs 最早的活持有者") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d4b-root-")
    val h1 = os.temp.dir(prefix = "nb-dic-d4b-h1-")
    val h2 = os.temp.dir(prefix = "nb-dic-d4b-h2-")
    val me = os.temp.dir(prefix = "nb-dic-d4b-me-")
    try
      val i = DIC.Inputs(
        currentHome = me.toString,
        defaultRoot = defaultRoot.toString,
        deviceId = "shared-id",
        defaultRootDeviceIds = Set("c8cb88f3-host"),
        claims = List(
          claimOf("shared-id", h2, 2002L, 5000L),
          claimOf("shared-id", h1, 1001L, 1000L),
          claimOf("other-id", h1, 3003L, 500L)
        ),
        selfPid = 9000L,
        pidAlive = p => p == 1001L || p == 2002L
      )
      val got = DIC.refusal(i)
      assertEquals(got.map(_.kind), Some(DIC.Kind.DuplicateLiveDevice))
      assertEquals(got.map(_.holderPid), Some(Some(1001L)), "最早 startedAtMs 的持有者")
    finally
      os.remove.all(defaultRoot)
      os.remove.all(h1)
      os.remove.all(h2)
      os.remove.all(me)
  }

  test("D4c 冲突态不发布声明：被拒实例不得覆盖持有者声明（防判据反转）") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d4c-root-")
    val holderHome = os.temp.dir(prefix = "nb-dic-d4c-holder-")
    val joinerHome = os.temp.dir(prefix = "nb-dic-d4c-joiner-")
    // 持有者用**真实存活**的外部进程 pid（不能是测试进程自己 —— 同 pid 会被判成
    // 「同一实例」）。用子进程走真实 pidAlive 判据与 publishCurrentClaim 全链。
    val child = new ProcessBuilder("cmd", "/c", "ping", "-n", "30", "127.0.0.1").redirectErrorStream(true).start()
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      val holderPid = child.pid()
      assert(child.isAlive, "子进程须在运行")
      assert(DIC.publishClaimBestEffort("tenant-shared-id", holderHome, defaultRoot, pid = holderPid, nowMs = 1000L))
      val before = os.read(DIC.claimPath(defaultRoot, "tenant-shared-id"))
      withRoot(joinerHome) {
        withDefaultRoot(defaultRoot) {
          assertEquals(
            DIC.currentRefusal("tenant-shared-id").map(_.kind),
            Some(DIC.Kind.DuplicateLiveDevice),
            "前提：另一活进程持同 id 声明 ⇒ 本实例处于冲突态"
          )
          assertEquals(DIC.publishCurrentClaim("tenant-shared-id"), false, "冲突态实例不写声明")
        }
      }
      assertEquals(os.read(DIC.claimPath(defaultRoot, "tenant-shared-id")), before, "持有者声明逐字节未动")
    finally
      try child.destroyForcibly()
      catch case _: Throwable => ()
      os.remove.all(defaultRoot)
      os.remove.all(holderHome)
      os.remove.all(joinerHome)
  }

  // ── D5 陈旧声明放行 ───────────────────────────────────────────────────────────

  test("D5 陈旧声明（pid 已死）⇒ 放行") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d5-root-")
    val deadHome = os.temp.dir(prefix = "nb-dic-d5-dead-")
    val newHome = os.temp.dir(prefix = "nb-dic-d5-new-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      assert(DIC.publishClaimBestEffort("tenant-id", deadHome, defaultRoot, pid = 4242L, nowMs = 1000L))
      val got = DIC.refusal(inputs(newHome, defaultRoot, "tenant-id", selfPid = 9000L, pidAlive = _ => false))
      assertEquals(got, None, "pid 已死的声明是陈旧声明，不得阻塞后继实例")
    finally
      os.remove.all(defaultRoot)
      os.remove.all(deadHome)
      os.remove.all(newHome)
  }

  // ── D6 同 home successor 放行 ─────────────────────────────────────────────────

  test("D6 同 home successor（热重启，pid 不同）⇒ 放行") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d6-root-")
    val sameHome = os.temp.dir(prefix = "nb-dic-d6-home-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      assert(DIC.publishClaimBestEffort("tenant-id", sameHome, defaultRoot, pid = 4242L, nowMs = 1000L))
      // 同 home 的另一种书写形态（尾部分隔符 / 反斜杠）
      val aliasHome = sameHome.toString.replace('\\', '/') + "/"
      val i = DIC.Inputs(
        currentHome = aliasHome,
        defaultRoot = defaultRoot.toString,
        deviceId = "tenant-id",
        defaultRootDeviceIds = DIC.deviceIdsAt(defaultRoot),
        claims = DIC.readClaims(defaultRoot),
        selfPid = 9000L,
        pidAlive = _ => true
      )
      assertEquals(DIC.refusal(i), None, "同 home successor 接替放行（热重启不误拒）")
    finally
      os.remove.all(defaultRoot)
      os.remove.all(sameHome)
  }

  // ── D7 不同租户 id 放行 ───────────────────────────────────────────────────────

  test("D7 两个不同租户 id ⇒ 放行") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d7-root-")
    val aHome = os.temp.dir(prefix = "nb-dic-d7-a-")
    val bHome = os.temp.dir(prefix = "nb-dic-d7-b-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      assert(DIC.publishClaimBestEffort("tenant-a-id", aHome, defaultRoot, pid = 1001L, nowMs = 1000L))
      val got = DIC.refusal(inputs(bHome, defaultRoot, "tenant-b-id", selfPid = 9000L, pidAlive = _ => true))
      assertEquals(got, None, "不同 deviceId 的租户互不干扰")
    finally
      os.remove.all(defaultRoot)
      os.remove.all(aHome)
      os.remove.all(bHome)
  }

  // ── D8 账号档 acct|<sub> 不误伤 ───────────────────────────────────────────────

  test("D8 账号档 acct|<sub> 形态不误伤，且声明文件名 sanitize 安全") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d8-root-")
    val acctHome = os.temp.dir(prefix = "nb-dic-d8-acct-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      val acctId = "acct|user-sub-12345"
      val got = DIC.refusal(inputs(acctHome, defaultRoot, acctId))
      assertEquals(got, None, "账号档 deviceId 与主机 id 不同 ⇒ 不误伤")
      val p = DIC.claimPath(defaultRoot, acctId)
      assertEquals(p.last.contains('|'), false, "文件名不得含 |")
      assert(DIC.publishClaimBestEffort(acctId, acctHome, defaultRoot, pid = 1001L, nowMs = 1000L))
      // 自己的声明（同 home）仍放行
      val self = DIC.refusal(inputs(acctHome, defaultRoot, acctId, selfPid = 1001L, pidAlive = _ => true))
      assertEquals(self, None)
    finally
      os.remove.all(defaultRoot)
      os.remove.all(acctHome)
  }

  // ── D9 声明发布 best-effort ───────────────────────────────────────────────────

  test("D9 声明发布 success 可读；目录占位为文件时降级 false 且不抛") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d9-root-")
    val h = os.temp.dir(prefix = "nb-dic-d9-home-")
    try
      writeDefaultRootIdentity(defaultRoot, "c8cb88f3-host")
      assertEquals(DIC.publishClaimBestEffort(" id-x ", h, defaultRoot, pid = 55L, nowMs = 1234L), true)
      val claims = DIC.readClaims(defaultRoot)
      assertEquals(claims.map(c => (c.deviceId, c.pid, c.startedAtMs)), List(("id-x", 55L, 1234L)))
      // 坏件容忍
      os.write.over(DIC.claimsDir(defaultRoot) / "broken.json", "{not json")
      assertEquals(DIC.readClaims(defaultRoot).map(_.deviceId), List("id-x"))

      // 目录不可写（同名普通文件占位）：降级 false + 不抛
      val blockedRoot = os.temp.dir(prefix = "nb-dic-d9-blocked-")
      try
        os.write.over(blockedRoot / DIC.ClaimsDirName, "i am a file")
        assertEquals(
          DIC.publishClaimBestEffort("id-y", h, blockedRoot, pid = 77L),
          false,
          "目录不可写 ⇒ 降级为静态判据（false），绝不抛"
        )
        // 静态判据仍生效：默认根 device.json 的 id 照样被拒
        writeDefaultRootIdentity(blockedRoot, "5c5118fd-prod")
        val got = DIC.refusal(inputs(h, blockedRoot, "5c5118fd-prod"))
        assertEquals(got.map(_.kind), Some(DIC.Kind.CopiedProductionIdentity))
      finally os.remove.all(blockedRoot)
    finally
      os.remove.all(defaultRoot)
      os.remove.all(h)
  }

  // ── D10 deviceIdsAt 读取与容错 ────────────────────────────────────────────────

  test("D10 deviceIdsAt 读 registrations/顶层/neblink 两种件并容忍坏件") {
    val root = os.temp.dir(prefix = "nb-dic-d10-")
    try
      assertEquals(DIC.deviceIdsAt(root), Set.empty[String], "缺件 ⇒ 空集")
      os.write.over(root / "device.json", "garbage {{{", createFolders = true)
      os.write.over(root / "neblink" / "device.json", "[]", createFolders = true)
      assertEquals(DIC.deviceIdsAt(root), Set.empty[String], "坏件 ⇒ 空集，不抛")

      os.write.over(root / "device.json", regsDeviceJson("a" -> "id-1", "b" -> "id-2"))
      os.write.over(root / "neblink" / "device.json", s"""{"deviceId":"id-3"}""")
      assertEquals(DIC.deviceIdsAt(root), Set("id-1", "id-2", "id-3"))

      // 老式平铺件（顶层 deviceId）
      os.write.over(root / "device.json", flatDeviceJson("id-top"))
      assertEquals(DIC.deviceIdsAt(root), Set("id-top", "id-3"))
    finally os.remove.all(root)
  }

  // ── D11 接入面读数（测试缝覆盖默认根） ───────────────────────────────────────

  test("D11 check / refusalJson：复制身份返回可见原因与结构化字段；默认根恒 null") {
    val defaultRoot = os.temp.dir(prefix = "nb-dic-d11-root-")
    val copyHome = os.temp.dir(prefix = "nb-dic-d11-copy-")
    try
      writeDefaultRootIdentity(defaultRoot, "5c5118fd-prod")
      os.write.over(copyHome / "device.json", flatDeviceJson("5c5118fd-prod"), createFolders = true)
      withRoot(copyHome) {
        withDefaultRoot(defaultRoot) {
          val reason = DIC.check("test:check", "5c5118fd-prod").unsafeRunSync()
          assert(reason.exists(_.contains(DIC.ConflictCode)), s"reason 须含稳定 code: $reason")
          assert(reason.exists(_.contains("设备身份冲突")), s"reason 须是可见中文文案: $reason")
          val j = DIC.refusalJson("5c5118fd-prod")
          assertEquals(j.hcursor.downField("code").as[String].toOption, Some(DIC.ConflictCode))
          assertEquals(j.hcursor.downField("kind").as[String].toOption, Some("copied-production-identity"))
          assert(j.hcursor.downField("message").as[String].toOption.exists(_.nonEmpty))
        }
      }
      // 同一台机器根若就是默认根 ⇒ null
      withRoot(defaultRoot) {
        withDefaultRoot(defaultRoot) {
          assertEquals(DIC.check("test:check", "5c5118fd-prod").unsafeRunSync(), None)
          assertEquals(DIC.refusalJson("5c5118fd-prod").isNull, true)
        }
      }
    finally
      os.remove.all(defaultRoot)
      os.remove.all(copyHome)
  }

  test("D11b 消息文案含稳定 code 与持有者信息") {
    val c1 = DIC.Conflict(DIC.Kind.CopiedProductionIdentity, "id", "C:/Users/x/.stand", None)
    val m1 = DIC.message(c1)
    assert(m1.contains(DIC.ConflictCode) && m1.contains("C:/Users/x/.stand"))
    val c2 = DIC.Conflict(DIC.Kind.DuplicateLiveDevice, "id", "C:/tenant", Some(4242L))
    val m2 = DIC.message(c2)
    assert(m2.contains("4242") && m2.contains("C:/tenant") && m2.contains(DIC.ConflictCode))
    assertEquals(DIC.Kind.CopiedProductionIdentity.wire, "copied-production-identity")
    assertEquals(DIC.Kind.DuplicateLiveDevice.wire, "duplicate-live-device")
  }

end DeviceIdentityConflictSpec
