package nebflow.service

import cats.effect.unsafe.implicits.global
import io.circe.Json
import io.circe.parser.parse
import munit.FunSuite
import nebflow.shared.PathUtil

import scala.compiletime.uninitialized

/**
 * cu-bu-gaps-20261213（作者 2026-12-13 拍板 P2 方案 A）：`PUT /api/desktop-write/settings`
 * 的持久化半身 —— [[ConfigService.setDesktopWrite]] 的定向写语义。
 *
 * 钉死：
 *  ① 只写 `desktop.write` 的指定键：`enabled` / `sessionLimit` 各自可单独更新，
 *     同级另一键与**其余顶层键**原样保留（避免「翻开关顺手抹掉别人刚写的配置」）；
 *  ② 落盘即生效：写完由 [[nebflow.core.desktop.DesktopWriteGate]] 的读法直接读到
 *     （引擎每次读盘，无缓存、无需重启）；
 *  ③ 无配置文件时新建最小节（不产出空对象垃圾）。
 */
class ConfigDesktopWriteSpec extends FunSuite:

  private var originalRoot: os.Path = uninitialized
  private var tmpRoot: os.Path = uninitialized

  override def beforeAll(): Unit =
    originalRoot = PathUtil.dataRoot
    tmpRoot = os.pwd / "target" / "desktop-write-config-test" / s"data-${System.nanoTime()}"
    os.makeDir.all(tmpRoot)
    PathUtil.setDataRoot(tmpRoot)

  override def afterAll(): Unit =
    PathUtil.setDataRoot(originalRoot)
    try os.remove.all(tmpRoot)
    catch case _: Exception => ()

  private def configFile: os.Path = PathUtil.configJsonWritePath(PathUtil.dataRoot)

  /** 直写夹具配置：父目录先建、已存在则覆盖（`os.write` 的 createFolders 在已存在文件上会抛）。 */
  private def writeConfig(text: String): Unit =
    os.makeDir.all(configFile / os.up)
    os.write.over(configFile, text)

  private def read: Json =
    parse(os.read(configFile)).getOrElse(fail(s"config unreadable: ${os.read(configFile)}"))

  private def field(path: String*): Option[Json] =
    path.tail.foldLeft(read.hcursor.downField(path.head))((c, k) => c.downField(k)).focus

  override def beforeEach(context: munit.BeforeEach): Unit =
    if os.exists(configFile) then os.remove(configFile)
    nebflow.core.desktop.DesktopWriteGate.sessionLimitOverride = None
    nebflow.core.desktop.DesktopWriteGate.switchOverride = None

  test("写入 enabled + sessionLimit：落盘，且引擎读法（writeEnabled/sessionLimit）立刻读到") {
    writeConfig("""{"safety":{"defaultMode":"auto-edits"},"llm":{"providers":{}}}""")
    ConfigService.setDesktopWrite(Some(true), Some(7)).unsafeRunSync()

    assertEquals(field("desktop", "write", "enabled").flatMap(_.asBoolean), Some(true))
    assertEquals(field("desktop", "write", "sessionLimit").flatMap(_.asNumber).flatMap(_.toInt), Some(7))
    // 其余顶层键原样保留（定向写不得整档覆盖）。
    assertEquals(field("safety", "defaultMode").flatMap(_.asString), Some("auto-edits"))

    assertEquals(nebflow.core.desktop.DesktopWriteGate.writeEnabled.unsafeRunSync(), true)
    assertEquals(nebflow.core.desktop.DesktopWriteGate.sessionLimit.unsafeRunSync(), 7)
  }

  test("单向更新：只翻开关不动上限；只改上限不动开关（同级其它键保留）") {
    writeConfig("""{"desktop":{"write":{"enabled":true,"sessionLimit":9}}}""")

    ConfigService.setDesktopWrite(Some(false), None).unsafeRunSync()
    assertEquals(field("desktop", "write", "enabled").flatMap(_.asBoolean), Some(false))
    assertEquals(field("desktop", "write", "sessionLimit").flatMap(_.asNumber).flatMap(_.toInt), Some(9))

    ConfigService.setDesktopWrite(None, Some(4)).unsafeRunSync()
    assertEquals(field("desktop", "write", "enabled").flatMap(_.asBoolean), Some(false))
    assertEquals(field("desktop", "write", "sessionLimit").flatMap(_.asNumber).flatMap(_.toInt), Some(4))
  }

  test("缺配置文件时新建最小节（其余键不凭空生成）") {
    ConfigService.setDesktopWrite(Some(true), Some(3)).unsafeRunSync()
    val j = read
    assertEquals(field("desktop", "write", "enabled").flatMap(_.asBoolean), Some(true))
    assertEquals(field("desktop", "write", "sessionLimit").flatMap(_.asNumber).flatMap(_.toInt), Some(3))
    assertEquals(j.asObject.map(_.keys.toList), Some(List("desktop")))
  }

  test("落盘值可被读法钳位兜住：即使配置被外部改成越界值，读法仍落在 1–50") {
    writeConfig("""{"desktop":{"write":{"sessionLimit":777}}}""")
    assertEquals(nebflow.core.desktop.DesktopWriteGate.sessionLimit.unsafeRunSync(), 50)
    writeConfig("""{"desktop":{"write":{"sessionLimit":0}}}""")
    assertEquals(nebflow.core.desktop.DesktopWriteGate.sessionLimit.unsafeRunSync(), 1)
  }

  test("enabled 缺省关：没有 desktop 节时读法 fail-closed") {
    writeConfig("""{"llm":{}}""")
    assertEquals(nebflow.core.desktop.DesktopWriteGate.writeEnabled.unsafeRunSync(), false)
    assertEquals(nebflow.core.desktop.DesktopWriteGate.sessionLimit.unsafeRunSync(), 3)
  }

end ConfigDesktopWriteSpec
