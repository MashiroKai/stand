package nebflow.neblink

import munit.FunSuite
import nebflow.core.tenant.TenantRegistry
import nebflow.neblink.identity.EnrollGuard
import nebflow.shared.PathUtil

import java.nio.file.Files

/**
 * 入网闸的登记表白名单（多租户阶段 1 B2，2026-12-23；设计 §4.12 阶段 1）：
 * 宿主登记表里**已登记**的租户根放行自动入网；非登记根的既有闸语义**逐字不变**
 * （隔离根仍拒、显式开关/显式用户动作语义不动）。登记表缺失/损坏 = 未登记
 * （fail-closed，宁拒不误放）。
 *
 * stage-0 形态（租户根机器根 = 自身，读不到宿主登记表）经
 * `<PREFIX>_TENANT_HOST_ROOT` 提示（[[TenantRegistry.hostMachineRoot]]），
 * spec 用 `hostRootOverrideForTests` 缝（读真实 env 会随本机漂移，判据必须确定）。
 */
class EnrollGuardTenantWhitelistSpec extends FunSuite:

  private def withRoot[A](root: os.Path)(f: => A): A =
    val saved = PathUtil.dataRoot
    PathUtil.setDataRoot(root)
    try f
    finally PathUtil.setDataRoot(saved)

  private def withExplicitAllow[A](v: Boolean)(f: => A): A =
    val saved = EnrollGuard.explicitAllowOverrideForTests
    EnrollGuard.explicitAllowOverrideForTests = Some(v)
    try f
    finally EnrollGuard.explicitAllowOverrideForTests = saved

  private def withHostRootOverride[A](v: Option[os.Path])(f: => A): A =
    val saved = TenantRegistry.hostRootOverrideForTests
    TenantRegistry.hostRootOverrideForTests = v
    try f
    finally TenantRegistry.hostRootOverrideForTests = saved

  private def isolatedRoot(): os.Path =
    os.Path(Files.createTempDirectory("nb-enroll-tenant-wl"), os.pwd)

  private val ProdUrl = "https://relay.mystand.space"

  test("纯决策核：registeredRoot=true 放行；false 仍拒（腿序在 explicitAllow 后、isProdHost 前）"):
    assertEquals(
      EnrollGuard.enrollRefusal(ProdUrl, nonDefaultHome = true, explicitAllow = false, registeredRoot = true),
      None,
      "registered tenant root auto-enrolls"
    )
    assert(
      EnrollGuard.enrollRefusal(ProdUrl, nonDefaultHome = true, explicitAllow = false, registeredRoot = false).nonEmpty,
      "unregistered isolated root still refuses (既有闸零松动)"
    )
    // 显式用户动作语义不动：无论如何都放行（案 C 原样）
    assertEquals(
      EnrollGuard.enrollRefusal(ProdUrl, nonDefaultHome = true, explicitAllow = false, explicitUserAction = true),
      None
    )

  test("live：未登记隔离根自动入网仍拒（回归：白名单不放松既有闸）"):
    withExplicitAllow(false) {
      withHostRootOverride(None) {
        withRoot(isolatedRoot()) {
          assert(EnrollGuard.enrollRefusal(ProdUrl).nonEmpty, "no registry entry ⇒ the gate stays closed")
        }
      }
    }

  test("live：已登记租户根（stage-0 形态 + 宿主登记表提示）自动入网放行"):
    val host = isolatedRoot()
    val t1 = host / "roots" / "t1"
    os.makeDir.all(t1)
    TenantRegistry.add(host, "t1", "", t1, autostart = false, explicitPort = None)
    withExplicitAllow(false) {
      withHostRootOverride(Some(host)) {
        withRoot(t1) {
          // t1 被平铺钉死后机器根 = 自身，读不到宿主登记表 —— 提示把它带回宿主根。
          assertEquals(
            EnrollGuard.enrollRefusal(ProdUrl),
            None,
            "registered tenant root auto-enrolls via the host-registry hint"
          )
        }
      }
    }

  test("live：宿主登记表损坏 ⇒ 白名单 fail-closed 不放行"):
    val host = isolatedRoot()
    os.write.over(host / "tenants.json", "{corrupt")
    withExplicitAllow(false) {
      withHostRootOverride(Some(host)) {
        withRoot(isolatedRoot()) {
          assert(EnrollGuard.enrollRefusal(ProdUrl).nonEmpty, "corrupt registry = not registered (fail-closed)")
        }
      }
    }

end EnrollGuardTenantWhitelistSpec
