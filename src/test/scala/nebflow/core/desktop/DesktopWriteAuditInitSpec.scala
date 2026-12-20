package nebflow.core.desktop

import cats.effect.unsafe.implicits.global
import io.circe.JsonObject
import io.circe.syntax.*
import munit.FunSuite
import nebflow.shared.PathUtil

/**
 * 回归：DesktopWrite.Audit 的对象初始化顺序（2026-12-15）。
 *
 * 原缺陷：`currentSink` 的初始化表达式先于 `defaultSink` 的声明求值 ⇒ 首次初始化后
 * `currentSink` 为 null，任何写类/录制动词首次调用 audit 即空指针。
 *
 * 本用例用一个 child-first ClassLoader 重新加载 `DesktopWrite$Audit$`（模拟新 JVM
 * 首次类初始化；与已加载的 in-process Audit 对象隔离），在临时数据根上首次调用
 * `write` 必须不抛 NPE 且把审计行落到 `<dataRoot>/events/desktop-write.jsonl`。
 */
class DesktopWriteAuditInitSpec extends FunSuite:

  private val AuditClassName = "nebflow.core.desktop.DesktopWrite$Audit$"

  /** 重新定义一个全新的 DesktopWrite$Audit$（只隔离这一个类，其余委托父加载器）。 */
  private def loadFreshAuditClass(): Class[?] =
    val parent = getClass.getClassLoader
    val resource = "nebflow/core/desktop/DesktopWrite$Audit$.class"
    val bytes =
      val in = parent.getResourceAsStream(resource)
      assert(in != null, s"missing class resource $resource")
      try in.readAllBytes()
      finally in.close()
    val loader = new ClassLoader(parent):
      override def loadClass(name: String, resolve: Boolean): Class[?] =
        if name == AuditClassName then
          synchronized {
            val existing = findLoadedClass(name)
            if existing != null then existing
            else
              val defined = defineClass(name, bytes, 0, bytes.length)
              if resolve then resolveClass(defined)
              defined
          }
        else super.loadClass(name, resolve)
    Class.forName(AuditClassName, true, loader)

  test("新加载的 Audit 首次 write 不空指针，且按默认 sink 落盘到临时数据根") {
    val prevRoot = PathUtil.dataRoot
    val tmp = os.temp.dir(prefix = "cu-audit-init")
    try
      PathUtil.setDataRoot(tmp)
      val fresh = loadFreshAuditClass()
      assert(fresh.getName == AuditClassName)
      assert(fresh.getClassLoader != getClass.getClassLoader, "fresh classloader must define a distinct Audit class")
      val module = fresh.getField("MODULE$").get(null)
      // 首次调用（该新类的首次 audit 写入）——修前这里抛 NullPointerException。
      val auditIo = fresh
        .getMethod("write", classOf[JsonObject])
        .invoke(module, JsonObject("verb" -> "probe".asJson))
        .asInstanceOf[cats.effect.IO[Unit]]
      auditIo.unsafeRunSync()
      val auditFile = tmp / "events" / "desktop-write.jsonl"
      assert(os.exists(auditFile), s"audit file not written: $auditFile")
      val content = os.read(auditFile)
      assert(content.contains("\"verb\":\"probe\""), s"audit row missing: $content")
      // reset 之后仍走默认 sink（不是 null）。
      fresh.getMethod("reset").invoke(module)
      val auditIo2 = fresh
        .getMethod("write", classOf[JsonObject])
        .invoke(module, JsonObject("verb" -> "probe2".asJson))
        .asInstanceOf[cats.effect.IO[Unit]]
      auditIo2.unsafeRunSync()
      assert(os.read(auditFile).contains("\"verb\":\"probe2\""), "post-reset default sink must still work")
    finally
      PathUtil.setDataRoot(prevRoot)
      scala.util.Try(os.remove.all(tmp))
  }
end DesktopWriteAuditInitSpec
