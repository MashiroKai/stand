package nebflow.core

import munit.FunSuite

import java.io.File

import java.nio.file.Files

/**
 * 安装形态识别（D-2，2026-12-23）定向验收：
 *   · `desktop-install.marker` 判定本体（纯函数）在场/不在场两态；
 *   · 测试运行环境（classes 目录）绝不自认「桌面应用安装形态」——
 *     `runningJarDir` 只认 jar 文件形态的 code source，`isDesktopAppInstall`
 *     在 sbt/test 下必须为 false（否则测试进程会被安装形态守卫误拒）。
 *
 * msi 形态（`isMsiInstall`）依赖 `-Dapp.dir` + 真实载荷文件，无法在单测里
 * 无副作用伪造，此处不覆盖（msi 守卫行为由 RemoteUpdateAction 的纯函数
 * 判定面 `installFormRefusalFor` 与既有安装链验收覆盖）。
 */
class InstallLayoutSpec extends FunSuite:

  test("marker 常量即文件名 desktop-install.marker（与桌面打包面同字面，禁漂移）") {
    assertEquals(InstallLayout.DesktopInstallMarker, "desktop-install.marker")
  }

  test("desktopMarkerPresentIn: 标记在场 ⇒ true") {
    val dir = Files.createTempDirectory("d2-appform-with").toFile
    try
      assert(new File(dir, InstallLayout.DesktopInstallMarker).createNewFile())
      assert(InstallLayout.desktopMarkerPresentIn(dir), s"marker should be detected in ${dir}")
    finally dir.delete()
  }

  test("desktopMarkerPresentIn: 无标记（脚本/jar 安装布局）⇒ false") {
    val dir = Files.createTempDirectory("d2-appform-without").toFile
    try assert(!InstallLayout.desktopMarkerPresentIn(dir))
    finally dir.delete()
  }

  test("desktopMarkerPresentIn: 目录不存在 ⇒ false（不抛异常）") {
    assert(!InstallLayout.desktopMarkerPresentIn(File("Z:/definitely/not/here")))
  }

  test("测试进程（classes 目录）不自认应用安装形态：runningJarDir 为 None") {
    // sbt/test 的 code source 是 classes 目录而非 jar 文件 ⇒ runningJarDir 必为 None。
    // 若未来本断言翻车（runningJarDir != None），先核对是不是测试打包形态变了，
    // 再决定 isDesktopAppInstall 的测试期口径——不许简单删断言了事。
    assertEquals(InstallLayout.runningJarDir, None)
  }

  test("测试进程（classes 目录）不自认应用安装形态：isDesktopAppInstall 为 false") {
    assert(!InstallLayout.isDesktopAppInstall)
  }
end InstallLayoutSpec
