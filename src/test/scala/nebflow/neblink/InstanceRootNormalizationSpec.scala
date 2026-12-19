package nebflow.neblink

import cats.effect.unsafe.implicits.global
import munit.FunSuite
import nebflow.Main
import nebflow.cli.ProcessManager
import nebflow.core.root.{AccountProfile, AccountRoot, ActiveAccount, RootLadder, RootLayer}
import nebflow.neblink.core.DeviceIdentity
import nebflow.shared.{Branding, PathUtil}

import java.nio.file.Files

/**
 * P0 根归一化（2026-12-19）验收 spec：`--home accounts/<sub>` 启动的实例把「机器根」认对。
 *
 * 判据（阶段 1 实施计划 §二 P0 / §四 brief 不变量）：
 *   N1 `--home accounts/<sub>` ⇒ `PathUtil.machineRoot` = 宿主根、`dataRoot` = 账号根、层 = Account；
 *      显式账号根入口优先于宿主 `active-account` 指针（阶梯第 0 档语义）。
 *   N2 设备注册件 `device.json` 落宿主根（不进账号根）、账号资料落账号根；设备标识作用域
 *      按宿主根算（默认宿主根 ⇒ 精确 `acct|<sub>`；非默认宿主根 ⇒ `acct|<sub>|iso|<宿主根摘要>`）。
 *   N3 每根 pid 台账：账号档落账号根、宿主根不落；平铺档落机器根（逐字节不变）；两账号互不覆盖。
 *   N4 平铺档回归：`--home <普通目录>` 层 = Flat、有效根 == 机器根、隔离 scope 逐字不变。
 *   N5 测试面换根搬手：`setDataRoot` / `setMachineRoot` 清掉账号根钉定。
 *
 * 隔离纪律：样本根一律 `Files.createTempDirectory("p0-rootnorm-")`；用完即删；
 * 绝不读写生产根 `~/.stand`（N2 的默认宿主根用例只用 `setMachineRootAndAccount` 钉路径，
 * 零盘 I/O）。
 */
class InstanceRootNormalizationSpec extends FunSuite:

  private val Ts = "2026-12-19T00:00:00Z"

  private def tempRoot(): os.Path = os.Path(Files.createTempDirectory("p0-rootnorm-"))

  private def accountFixture(host: os.Path, sub: String): os.Path =
    val acct = AccountRoot.ensureAccountDir(host, sub)
    AccountRoot.writeProfile(acct, AccountProfile(sub, s"$sub@example.com", Ts, None))
    acct

  /** 定根样本：宿主根 + 账号 A/B + 指针（默认指向 B，以验证显式账号根入口优先）。 */
  private def withPinnedHost[T](f: (os.Path, os.Path, os.Path) => T): T =
    val prevMachine = PathUtil.machineRoot
    val host = tempRoot()
    try
      AccountRoot.writeLayoutMarker(host)
      val acctA = accountFixture(host, "acct-a")
      val acctB = accountFixture(host, "acct-b")
      AccountRoot.writePointer(host, ActiveAccount("acct-b", "acct-b@example.com", Ts))
      f(host, acctA, acctB)
    finally
      PathUtil.setMachineRoot(prevMachine)
      PathUtil.setDataRoot(prevMachine)
      os.remove.all(host)
    end try

  // ── N1 · 机器根归一化与分档 ────────────────────────────────────────────────

  test("N1: --home accounts/<sub> ⇒ machineRoot=宿主根、dataRoot=账号根、层=Account（第 0 档：入口账号根优先于指针）") {
    withPinnedHost { (host, acctA, _) =>
      val normalized = Main.pinHomeRoot(acctA)
      assertEquals(normalized, host, "pinHomeRoot 返回归一化后的机器层根（宿主根）")
      assertEquals(PathUtil.machineRoot, host, "machineRoot 必须上提到宿主根（accounts/<dir> 的 parents(2)）")
      assertEquals(PathUtil.dataRoot, acctA, "有效根 = 入口账号根")
      assertEquals(
        RootLadder.current,
        RootLayer.Account(host, "acct-a", acctA),
        "层必须是 Account 且 machineRoot=宿主根 / accountSub=profile 原文"
      )
    }
  }

  test("N1: 临时根（非 accounts/ 下）`--home` 仍把自己当机器根（阶段 0 原路径登记，不上提）") {
    val prevMachine = PathUtil.machineRoot
    val temp = tempRoot()
    try
      val prof = AccountProfile("acct-temp", "t@example.com", Ts, None)
      AccountRoot.writeProfile(temp, prof)
      val normalized = Main.pinHomeRoot(temp)
      assertEquals(normalized, temp, "非 accounts/ 下的账号根：machineRootOf 原样返回自身")
      assertEquals(PathUtil.machineRoot, temp)
      assertEquals(PathUtil.dataRoot, temp)
      assertEquals(RootLadder.current, RootLayer.Account(temp, "acct-temp", temp))
    finally
      PathUtil.setMachineRoot(prevMachine)
      PathUtil.setDataRoot(prevMachine)
      os.remove.all(temp)
    end try
  }

  // ── N2 · 设备注册件与设备标识作用域 ────────────────────────────────────────

  test("N2: --home accounts/<sub> ⇒ device.json 落宿主根（不进账号根）、账号资料落账号根、scope 按宿主根") {
    withPinnedHost { (host, acctA, _) =>
      Main.pinHomeRoot(acctA)
      val id = DeviceIdentity(
        deviceId = "dev-p0",
        deviceName = "box",
        platform = "windows",
        deviceSecret = "s3cret",
        userDescription = "我是A",
        githubLogin = Some("Mashiro")
      )
      DeviceIdentity.save(id).unsafeRunSync()
      assert(os.exists(host / "device.json"), s"设备注册件必须落宿主根 $host/device.json")
      assert(!os.exists(acctA / "device.json"), "设备注册件不得落进账号根")
      assert(
        os.exists(acctA / DeviceIdentity.AccountProfileFileName),
        "账号资料仍落有效根（账号根）"
      )
      // 非默认宿主根 ⇒ 保留隔离保持后缀，但摘要取宿主根（不是账号根）——修复前摘要取账号根
      val scope = DeviceIdentity.deviceIdScope
      assertEquals(
        scope,
        s"acct|acct-a|iso|${DeviceIdentity.machineScopeFingerprint(host)}",
        "设备标识作用域必须以宿主根算隔离摘要"
      )
      assertNotEquals(
        scope,
        s"acct|acct-a|iso|${DeviceIdentity.machineScopeFingerprint(acctA)}",
        "修复前（机器根=账号根）的 scope 不得复现"
      )
    }
  }

  test("N2: 默认宿主根 ~/.stand 下 --home accounts/<sub> ⇒ 作用域精确 acct|<sub>（无 iso 后缀，零盘 I/O）") {
    val prevMachine = PathUtil.machineRoot
    val defaultHost = os.home / Branding.homeDirName
    val acct = defaultHost / "accounts" / "acct-a"
    try
      // 纯路径钉定（不探盘、零写入）：等价于 Main.pinHomeRoot 对默认宿主根下账号根的产出
      PathUtil.setMachineRootAndAccount(defaultHost, acct, "acct-a")
      assertEquals(PathUtil.machineRoot, defaultHost)
      assertEquals(PathUtil.dataRoot, acct)
      assertEquals(RootLadder.current, RootLayer.Account(defaultHost, "acct-a", acct))
      assertEquals(DeviceIdentity.deviceIdScope, "acct|acct-a", "默认宿主根下作用域 = acct|<sub>")
    finally
      PathUtil.setMachineRoot(prevMachine)
      PathUtil.setDataRoot(prevMachine)
    end try
  }

  // ── N3 · 每根 pid 台账 ────────────────────────────────────────────────────

  test("N3: 每根 .pid/.pid.meta 台账：账号档落账号根、两账号互不覆盖、宿主根不留；平铺档落机器根") {
    withPinnedHost { (host, acctA, acctB) =>
      // 账号 A（显式账号根入口）
      Main.pinHomeRoot(acctA)
      assertEquals(PathUtil.dataRoot, acctA)
      ProcessManager.writePid(111L)
      assert(os.exists(acctA / ".pid"), s"账号 A 的台账必须在 ${acctA / ".pid"}")
      assert(!os.exists(host / ".pid"), "宿主根不得再落（共享）终态台账")
      assert(!os.exists(acctB / ".pid"), "B 的账号根此时不得出现台账")

      // 账号 B（并行实例的另一份台账）
      Main.pinHomeRoot(acctB)
      assertEquals(PathUtil.dataRoot, acctB)
      ProcessManager.writePid(222L)
      assertEquals(ProcessManager.readPid(), Some(222L), "当前有效根（B）读回自己的 pid")
      assert(os.exists(acctB / ".pid"), "账号 B 的台账必须在账号根 B")
      assertEquals(os.read(acctA / ".pid").trim, "111", "B 写台账不得覆盖 A 的台账")
      assert(!os.exists(host / ".pid"), "宿主根仍无共享台账")

      // 仍被单实例闸拒（同有效根第二个进程），但另一账号的有效根互不阻塞
      val foreign = 333L
      assert(ProcessManager.claimDeviceInstance(foreign, _ == 222L).isLeft, "同有效根被活 pid 占着必须拒")
      Main.pinHomeRoot(acctA)
      assertEquals(ProcessManager.readPid(), Some(111L), "切回 A 读回 A 自己的台账（未被 B 覆盖）")
      assert(ProcessManager.claimDeviceInstance(foreign, _ == 111L).isLeft, "A 的有效根同样按台账判忙")

      // 平铺档：机器根 == 有效根，`.pid` 落机器根（逐字节不变）
      val flat = tempRoot()
      try
        PathUtil.setDataRoot(flat)
        ProcessManager.writePid(444L)
        assert(os.exists(flat / ".pid"), "平铺档台账仍落机器根（== 有效根）")
        assertEquals(ProcessManager.pidPath, flat / ".pid", "平铺档 pidPath 逐字节不变")
        assertEquals(ProcessManager.readPid(), Some(444L))
      finally os.remove.all(flat)
    }
  }

  // ── N4 · 平铺档回归 ────────────────────────────────────────────────────────

  test("N4: 平铺档回归：--home 普通目录 ⇒ Flat、有效根==机器根、隔离 home scope 逐字不变") {
    val prevMachine = PathUtil.machineRoot
    val flat = tempRoot()
    try
      val normalized = Main.pinHomeRoot(flat)
      assertEquals(normalized, flat, "无 profile.json ⇒ 原样 setMachineRoot（零归一化）")
      assertEquals(PathUtil.machineRoot, flat)
      assertEquals(PathUtil.dataRoot, flat, "平铺档有效根 == 机器根（逐字节不变）")
      assertEquals(RootLadder.current, RootLayer.Flat(flat, flat))
      assertEquals(DeviceIdentity.deviceIdScope, DeviceIdentity.isolatedHomeScope(flat), "隔离 scope 逐字不变")
    finally
      PathUtil.setMachineRoot(prevMachine)
      PathUtil.setDataRoot(prevMachine)
      os.remove.all(flat)
    end try
  }

  test("N4: 指针档（--home 宿主根，带 layout + active-account）行为不变：阶梯判 Account(指针目标)") {
    withPinnedHost { (host, acctA, acctB) =>
      val normalized = Main.pinHomeRoot(host)
      assertEquals(normalized, host, "宿主根无 profile.json ⇒ 不触发账号根归一化")
      assertEquals(PathUtil.machineRoot, host)
      assertEquals(PathUtil.dataRoot, acctB, "有效根 = 指针指向的账号根")
      assertEquals(RootLadder.current, RootLayer.Account(host, "acct-b", acctB))
      assert(PathUtil.dataRoot != acctA)
    }
  }

  // ── N5 · 换根搬手清钉定 ───────────────────────────────────────────────────

  test("N5: setDataRoot / setMachineRoot 清掉账号根钉定（测试面换根搬手语义不变）") {
    withPinnedHost { (host, acctA, acctB) =>
      Main.pinHomeRoot(acctA)
      assertEquals(PathUtil.dataRoot, acctA)

      val flat = tempRoot()
      try
        PathUtil.setDataRoot(flat)
        assertEquals(PathUtil.machineRoot, flat)
        assertEquals(PathUtil.dataRoot, flat)
        assertEquals(RootLadder.current, RootLayer.Flat(flat, flat), "setDataRoot 仍平铺钉死")
      finally os.remove.all(flat)

      Main.pinHomeRoot(acctA)
      PathUtil.setMachineRoot(host)
      assertEquals(RootLadder.current, RootLayer.Account(host, "acct-b", acctB), "setMachineRoot 清钉定后走阶梯（指针→B）")
    }
  }

end InstanceRootNormalizationSpec
