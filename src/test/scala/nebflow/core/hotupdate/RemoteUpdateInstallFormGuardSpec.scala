package nebflow.core.hotupdate

import munit.FunSuite

/**
 * 安装形态守卫判定面（D-2，2026-12-23）定向验收：`RemoteUpdateAction.installFormRefusalFor`
 * 是 msi 守卫（2026-08-28 先例）与桌面应用守卫共用的唯一判定（禁第二套措辞/语义）。
 *
 * 覆盖：
 *   · msi 形态 ⇒ 拒装文案指向下载页（既有语义逐字保留）；
 *   · 桌面应用形态 ⇒ 拒装文案指向壳内托盘更新入口（`not_remote_updatable` 语义）；
 *   · 两者同场（理论不可能，防御性）⇒ msi 优先；
 *   · 普通脚本安装 ⇒ None，既有链路零改动。
 *
 * 端到端拒装行为（真实 app.dir / marker 布局）由安装版实测承担（单测无法无副作用
 * 伪造 code source）；协调器早期闸的注入面验收见 UpdateCoordinatorSpec。
 */
class RemoteUpdateInstallFormGuardSpec extends FunSuite:

  test("msi 形态 ⇒ 拒装，文案指向下载页（既有语义逐字保留）") {
    val refusal = RemoteUpdateAction.installFormRefusalFor(isMsiInstall = true, isDesktopAppInstall = false)
    assert(refusal.isDefined, "msi install must be refused")
    val text = refusal.getOrElse("")
    assert(text.contains("msi"), text)
    assert(text.contains("download page"), text)
    assert(!text.contains("desktop app"), s"msi wording must stay msi-only: $text")
  }

  test("桌面应用形态 ⇒ 拒装，文案指向壳内托盘更新入口") {
    val refusal = RemoteUpdateAction.installFormRefusalFor(isMsiInstall = false, isDesktopAppInstall = true)
    assert(refusal.isDefined, "desktop-app install must be refused")
    val text = refusal.getOrElse("")
    assert(text.contains("desktop app"), text)
    assert(text.contains("tray menu"), text)
    assert(!text.contains("msi"), s"app wording must stay app-only: $text")
  }

  test("msi 与应用形态同场（防御性）⇒ msi 优先，两分支互斥不叠加") {
    val refusal = RemoteUpdateAction.installFormRefusalFor(isMsiInstall = true, isDesktopAppInstall = true)
    assert(refusal.exists(_.contains("msi")), refusal)
  }

  test("普通脚本安装（两种形态都不在场）⇒ None，既有链路零改动") {
    assertEquals(RemoteUpdateAction.installFormRefusalFor(isMsiInstall = false, isDesktopAppInstall = false), None)
  }
end RemoteUpdateInstallFormGuardSpec
